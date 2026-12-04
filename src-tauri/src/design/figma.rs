//! Import from Figma through its REST API, with the person's own access token (kept in CodeFlow's
//! secret store, never in the design). A frame with auto layout becomes a flex frame, text keeps its
//! font and color, fills, strokes, radii and shadows become style, components become components and
//! their instances instances. Color styles become tokens; the file's variables too, when the plan
//! lets the API read them. What has no equivalent (a vector drawing, a blend) comes in as an image
//! and is listed, never silently dropped.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::doc::{new_id, Component, Node, Op, Page, Screen};

pub const SECRET_KEY: &str = "design_figma_token";
const API: &str = "https://api.figma.com/v1";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Import {
    pub ops: Vec<Op>,
    pub screens: usize,
    pub components: usize,
    pub tokens: usize,
    /// What came in approximately or not at all, in words.
    pub notes: Vec<String>,
}

/// `https://www.figma.com/design/KEY/Name?node-id=12-34` → (KEY, Some("12:34")).
pub fn parse_url(url: &str) -> Result<(String, Option<String>), String> {
    let url = url.trim();
    let after = url
        .split("figma.com/")
        .nth(1)
        .ok_or("Pega el enlace de un archivo de Figma (figma.com/design/… o figma.com/file/…)")?;
    let mut parts = after.split('/');
    let kind = parts.next().unwrap_or_default();
    if !matches!(kind, "file" | "design" | "proto") {
        return Err("Ese enlace no es de un archivo de diseño de Figma".into());
    }
    let key: String = parts.next().unwrap_or_default().chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    if key.is_empty() {
        return Err("No encontré la clave del archivo en el enlace".into());
    }
    let node = url.split(['?', '&']).find_map(|p| p.strip_prefix("node-id=")).map(|n| {
        let n = n.split('#').next().unwrap_or(n);
        n.replace("%3A", ":").replace('-', ":")
    });
    Ok((key, node.filter(|n| !n.is_empty())))
}

/// Fetches the file (or the frame of the link) and converts it.
pub async fn import(token: &str, url: &str, page_name: &str) -> Result<Import, String> {
    let (key, node) = parse_url(url)?;
    let client = crate::http_clients::plain();
    let get = |path: String| {
        let client = client.clone();
        async move {
            let r = client
                .get(format!("{API}{path}"))
                .header("X-Figma-Token", token)
                .timeout(std::time::Duration::from_secs(60))
                .send()
                .await
                .map_err(|e| format!("No se pudo hablar con Figma: {e}"))?;
            let status = r.status();
            let body: Value = r.json().await.unwrap_or(Value::Null);
            if status.as_u16() == 403 || status.as_u16() == 401 {
                return Err(format!("Figma rechazó el token ({status}): revisa que tenga acceso de lectura al archivo"));
            }
            if !status.is_success() {
                let why = body.get("err").or_else(|| body.get("message")).and_then(Value::as_str).unwrap_or("");
                return Err(format!("Figma respondió {status} {why}"));
            }
            Ok::<Value, String>(body)
        }
    };
    let file = match &node {
        Some(id) => get(format!("/files/{key}/nodes?ids={}", urlencode(id))).await?,
        None => get(format!("/files/{key}?depth=3")).await?,
    };
    let mut conv = Converter::default();
    let mut notes = Vec::new();

    // Image fills: their URLs, by reference.
    if let Ok(images) = get(format!("/files/{key}/images")).await {
        if let Some(map) = images.pointer("/meta/images").and_then(Value::as_object) {
            for (k, v) in map {
                if let Some(u) = v.as_str() {
                    conv.image_fills.insert(k.clone(), u.to_string());
                }
            }
        }
    }
    // Variables need a plan that exposes them; without it, the styles still give colors.
    match get(format!("/files/{key}/variables/local")).await {
        Ok(v) => conv.variables(&v),
        Err(_) => notes.push("Las variables de Figma no se pudieron leer (la API las da solo en planes Enterprise); los colores vienen de los estilos".into()),
    }
    conv.read_styles(&file);

    let frames = conv.frames_of(&file, node.is_some());
    if frames.is_empty() {
        return Err("No encontré frames en ese archivo o nodo".into());
    }
    // Drawings Figma can render: one SVG/PNG each.
    let rasters: Vec<String> = conv.rasterize.keys().cloned().collect();
    if !rasters.is_empty() {
        for chunk in rasters.chunks(50) {
            let ids = chunk.join(",");
            if let Ok(r) = get(format!("/images/{key}?ids={}&format=svg", urlencode(&ids))).await {
                if let Some(map) = r.get("images").and_then(Value::as_object) {
                    for (id, u) in map {
                        if let Some(u) = u.as_str() {
                            conv.rendered.insert(id.clone(), u.to_string());
                        }
                    }
                }
            }
        }
    }
    let mut out = conv.finish(frames, page_name);
    out.notes.splice(0..0, notes);
    Ok(out)
}

fn urlencode(s: &str) -> String {
    s.replace(':', "%3A").replace(',', "%2C").replace(' ', "%20")
}

#[derive(Default)]
struct Converter {
    /// Figma style id → token name.
    styles: HashMap<String, String>,
    tokens: BTreeMap<(String, String), (Value, Option<Value>)>,
    image_fills: HashMap<String, String>,
    /// Figma node ids drawn as images; filled with their rendered URL before `finish`.
    rasterize: BTreeMap<String, String>,
    rendered: HashMap<String, String>,
    components: Vec<Component>,
    component_ids: HashMap<String, String>,
    notes: Vec<String>,
}

impl Converter {
    fn variables(&mut self, v: &Value) {
        let Some(meta) = v.get("meta") else { return };
        let collections = meta.get("variableCollections").and_then(Value::as_object);
        let Some(vars) = meta.get("variables").and_then(Value::as_object) else { return };
        for var in vars.values() {
            let name = var.get("name").and_then(Value::as_str).unwrap_or_default();
            let ty = var.get("resolvedType").and_then(Value::as_str).unwrap_or_default();
            let coll = var.get("variableCollectionId").and_then(Value::as_str).unwrap_or_default();
            let modes = collections.and_then(|c| c.get(coll)).and_then(|c| c.get("modes")).and_then(Value::as_array).cloned().unwrap_or_default();
            let mode_name = |id: &str| modes.iter().find(|m| m.get("modeId").and_then(Value::as_str) == Some(id)).and_then(|m| m.get("name")).and_then(Value::as_str).unwrap_or("").to_lowercase();
            let Some(values) = var.get("valuesByMode").and_then(Value::as_object) else { continue };
            let mut light = None;
            let mut dark = None;
            for (mode, val) in values {
                let converted = match ty {
                    "COLOR" => color(val),
                    "FLOAT" => val.as_f64().map(|n| format!("{n}px")),
                    _ => None,
                };
                if mode_name(mode).contains("dark") {
                    dark = converted;
                } else if light.is_none() {
                    light = converted;
                }
            }
            let Some(light) = light else { continue };
            let lower = name.to_lowercase();
            let group = match ty {
                "COLOR" => "color",
                _ if lower.contains("radius") || lower.contains("corner") => "radius",
                _ if lower.contains("space") || lower.contains("spacing") || lower.contains("gap") || lower.contains("padding") => "spacing",
                _ if lower.contains("font") || lower.contains("text") => "size",
                _ => continue,
            };
            self.tokens.insert((group.into(), token_name(name)), (Value::String(light), dark.map(Value::String)));
        }
    }

    /// The file's styles: names now, values when a node using them is read.
    fn read_styles(&mut self, file: &Value) {
        let mut all = Map::new();
        if let Some(s) = file.get("styles").and_then(Value::as_object) {
            all.extend(s.clone());
        }
        if let Some(nodes) = file.get("nodes").and_then(Value::as_object) {
            for n in nodes.values() {
                if let Some(s) = n.get("styles").and_then(Value::as_object) {
                    all.extend(s.clone());
                }
            }
        }
        for (id, s) in all {
            if s.get("styleType").and_then(Value::as_str) == Some("FILL") {
                if let Some(name) = s.get("name").and_then(Value::as_str) {
                    self.styles.insert(id, token_name(name));
                }
            }
        }
    }

    /// The frames to import with the components the file defines.
    fn frames_of(&mut self, file: &Value, from_node: bool) -> Vec<Value> {
        let mut roots: Vec<Value> = Vec::new();
        if from_node {
            if let Some(nodes) = file.get("nodes").and_then(Value::as_object) {
                for n in nodes.values() {
                    if let Some(d) = n.get("document") {
                        roots.push(d.clone());
                    }
                }
            }
        } else if let Some(pages) = file.pointer("/document/children").and_then(Value::as_array) {
            // The first page only: a whole file can be hundreds of frames.
            if let Some(p) = pages.first() {
                roots.extend(p.get("children").and_then(Value::as_array).cloned().unwrap_or_default());
            }
            if pages.len() > 1 {
                self.notes.push(format!("Se importó la primera página de {}; pega el enlace de un frame para traer otro", pages.len()));
            }
        }
        // A link to a page (CANVAS) or section imports its frames.
        let mut frames = Vec::new();
        for r in roots {
            match r.get("type").and_then(Value::as_str) {
                Some("CANVAS" | "SECTION") => frames.extend(r.get("children").and_then(Value::as_array).cloned().unwrap_or_default()),
                _ => frames.push(r),
            }
        }
        frames.retain(|f| matches!(f.get("type").and_then(Value::as_str), Some("FRAME" | "COMPONENT" | "COMPONENT_SET" | "INSTANCE" | "GROUP")));
        // Mark what must be drawn as an image before converting, so `finish` knows.
        for f in &frames {
            self.mark_rasters(f);
        }
        frames
    }

    fn mark_rasters(&mut self, n: &Value) {
        let ty = n.get("type").and_then(Value::as_str).unwrap_or_default();
        if matches!(ty, "VECTOR" | "STAR" | "LINE" | "POLYGON" | "BOOLEAN_OPERATION" | "REGULAR_POLYGON") {
            if let Some(id) = n.get("id").and_then(Value::as_str) {
                self.rasterize.insert(id.to_string(), n.get("name").and_then(Value::as_str).unwrap_or("dibujo").to_string());
            }
            return;
        }
        for c in children(n) {
            self.mark_rasters(c);
        }
    }

    fn finish(mut self, frames: Vec<Value>, page_name: &str) -> Import {
        // Components first, so instances can point at them.
        for f in &frames {
            self.collect_components(f);
        }
        let mut screens = Vec::new();
        let mut x = 0.0;
        for f in &frames {
            if f.get("type").and_then(Value::as_str) == Some("COMPONENT") || f.get("type").and_then(Value::as_str) == Some("COMPONENT_SET") {
                continue;
            }
            let bounds = bbox(f);
            let root = self.node(f, None, true);
            let width = bounds.map(|b| b.2.round() as u32).unwrap_or(390).max(1);
            screens.push(Screen {
                id: new_id("screen"),
                name: f.get("name").and_then(Value::as_str).unwrap_or("Pantalla").to_string(),
                width,
                height: bounds.map(|b| b.3.round() as u32),
                breakpoints: Vec::new(),
                x,
                y: 0.0,
                root,
            });
            x += width as f64 + 80.0;
        }
        let mut ops: Vec<Op> = Vec::new();
        for ((group, name), (value, dark)) in &self.tokens {
            ops.push(Op::SetToken { group: group.clone(), name: name.clone(), value: value.clone(), dark: dark.clone() });
        }
        let components = self.components.len();
        for c in std::mem::take(&mut self.components) {
            ops.push(Op::AddComponent { component: c });
        }
        let screens_n = screens.len();
        ops.push(Op::AddPage { page: Page { id: new_id("page"), name: page_name.to_string(), screens }, index: None });
        let unrendered: Vec<&String> = self.rasterize.iter().filter(|(id, _)| !self.rendered.contains_key(*id)).map(|(_, n)| n).collect();
        if !self.rasterize.is_empty() {
            self.notes.push(format!("{} dibujos vectoriales vienen como imagen SVG (Figma los dibuja; no se editan punto a punto)", self.rasterize.len()));
        }
        if !unrendered.is_empty() {
            self.notes.push(format!("Figma no devolvió la imagen de {} dibujos; quedaron como marcos vacíos", unrendered.len()));
        }
        Import { ops, screens: screens_n, components, tokens: self.tokens.len(), notes: self.notes }
    }

    fn collect_components(&mut self, n: &Value) {
        let ty = n.get("type").and_then(Value::as_str).unwrap_or_default();
        if ty == "COMPONENT_SET" {
            // Variants: the first is the component; the others are listed by name.
            let variants: Vec<&Value> = children(n).collect();
            if let Some(first) = variants.first() {
                let cid = new_id("comp");
                for v in &variants {
                    if let Some(id) = v.get("id").and_then(Value::as_str) {
                        self.component_ids.insert(id.to_string(), cid.clone());
                    }
                }
                let root = self.node(first, None, true);
                let names: Vec<String> = variants.iter().skip(1).filter_map(|v| v.get("name").and_then(Value::as_str).map(String::from)).collect();
                if !names.is_empty() {
                    self.notes.push(format!("«{}»: sus variantes ({}) vienen como una sola; sus diferencias se rehacen en Diseño", name_of(n), names.join(", ")));
                }
                self.components.push(Component { id: cid, name: name_of(n), root, ..Component::default() });
            }
            return;
        }
        if ty == "COMPONENT" {
            let cid = new_id("comp");
            if let Some(id) = n.get("id").and_then(Value::as_str) {
                self.component_ids.insert(id.to_string(), cid.clone());
            }
            let root = self.node(n, None, true);
            self.components.push(Component { id: cid, name: name_of(n), root, ..Component::default() });
            return;
        }
        for c in children(n) {
            self.collect_components(c);
        }
    }

    /// One Figma node. `parent` is the parent's auto-layout mode and box, for sizes and positions.
    fn node(&mut self, n: &Value, parent: Option<(&str, (f64, f64, f64, f64))>, root: bool) -> Node {
        let ty = n.get("type").and_then(Value::as_str).unwrap_or_default();
        let name = name_of(n);
        let fid = n.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let mut node = Node { id: new_id("n"), name: Some(name.clone()), ..Node::default() };
        let b = bbox(n);

        // Instances of a component we imported.
        if !root && ty == "INSTANCE" {
            if let Some(cid) = n.get("componentId").and_then(Value::as_str).and_then(|c| self.component_ids.get(c)).cloned() {
                node.kind = "instance".into();
                node.component = Some(cid);
                self.sizing(n, &mut node, parent, b);
                return node;
            }
        }
        match ty {
            "TEXT" => {
                node.kind = "text".into();
                node.props.insert("text".into(), n.get("characters").cloned().unwrap_or(json!("")));
                if let Some(s) = n.get("style") {
                    for (from, to) in [("fontSize", "fontSize"), ("fontWeight", "fontWeight"), ("lineHeightPx", "lineHeight"), ("letterSpacing", "letterSpacing")] {
                        if let Some(v) = s.get(from).and_then(Value::as_f64) {
                            if to == "lineHeight" {
                                node.style.insert(to.into(), json!(format!("{}px", v.round())));
                            } else if to == "letterSpacing" {
                                if v != 0.0 {
                                    node.style.insert(to.into(), json!(format!("{v}px")));
                                }
                            } else {
                                node.style.insert(to.into(), json!(v));
                            }
                        }
                    }
                    if let Some(f) = s.get("fontFamily").and_then(Value::as_str) {
                        node.style.insert("fontFamily".into(), json!(format!("{f}, system-ui, sans-serif")));
                    }
                    if let Some(a) = s.get("textAlignHorizontal").and_then(Value::as_str) {
                        let a = match a { "CENTER" => "center", "RIGHT" => "right", "JUSTIFIED" => "justify", _ => "left" };
                        if a != "left" {
                            node.style.insert("textAlign".into(), json!(a));
                        }
                    }
                }
                if let Some(c) = self.fill(n) {
                    node.style.insert("color".into(), c);
                }
            }
            "VECTOR" | "STAR" | "LINE" | "POLYGON" | "BOOLEAN_OPERATION" | "REGULAR_POLYGON" => {
                match self.rendered.get(&fid) {
                    Some(url) => {
                        node.kind = "image".into();
                        node.props.insert("src".into(), json!(url));
                        node.props.insert("alt".into(), json!(""));
                    }
                    None => node.kind = "frame".into(),
                }
            }
            _ => {
                node.kind = "frame".into();
                let image = n.get("fills").and_then(Value::as_array).and_then(|f| {
                    f.iter().find(|f| f.get("type").and_then(Value::as_str) == Some("IMAGE") && f.get("visible") != Some(&json!(false)))
                });
                if let (Some(img), true) = (image, children(n).next().is_none()) {
                    node.kind = "image".into();
                    let src = img.get("imageRef").and_then(Value::as_str).and_then(|r| self.image_fills.get(r)).cloned().unwrap_or_default();
                    node.props.insert("src".into(), json!(src));
                    node.props.insert("alt".into(), json!(name));
                    if img.get("scaleMode").and_then(Value::as_str) == Some("FILL") {
                        node.style.insert("objectFit".into(), json!("cover"));
                    }
                } else if let Some(c) = self.fill(n) {
                    node.style.insert("background".into(), c);
                }
                if ty == "ELLIPSE" {
                    node.style.insert("borderRadius".into(), json!("50%"));
                }
                if let Some(r) = n.get("cornerRadius").and_then(Value::as_f64).filter(|r| *r > 0.0) {
                    node.style.insert("borderRadius".into(), json!(format!("{r}px")));
                } else if let Some(rs) = n.get("rectangleCornerRadii").and_then(Value::as_array) {
                    let v: Vec<String> = rs.iter().map(|r| format!("{}px", r.as_f64().unwrap_or(0.0))).collect();
                    if v.len() == 4 {
                        node.style.insert("borderRadius".into(), json!(v.join(" ")));
                    }
                }
                // Auto layout.
                let mode = n.get("layoutMode").and_then(Value::as_str).unwrap_or("NONE");
                if mode == "HORIZONTAL" || mode == "VERTICAL" {
                    node.layout.insert("display".into(), json!("flex"));
                    node.layout.insert("direction".into(), json!(if mode == "HORIZONTAL" { "row" } else { "column" }));
                    if n.get("layoutWrap").and_then(Value::as_str) == Some("WRAP") {
                        node.layout.insert("wrap".into(), json!(true));
                    }
                    if let Some(g) = n.get("itemSpacing").and_then(Value::as_f64).filter(|g| *g > 0.0) {
                        node.layout.insert("gap".into(), json!(g));
                    }
                    let p = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"].map(|k| n.get(k).and_then(Value::as_f64).unwrap_or(0.0));
                    if p.iter().any(|v| *v > 0.0) {
                        let pad = if p.iter().all(|v| *v == p[0]) { format!("{}px", p[0]) } else { p.iter().map(|v| format!("{v}px")).collect::<Vec<_>>().join(" ") };
                        node.layout.insert("padding".into(), json!(pad));
                    }
                    let axis = |k: &str| match n.get(k).and_then(Value::as_str) {
                        Some("CENTER") => Some("center"),
                        Some("MAX") => Some("end"),
                        Some("SPACE_BETWEEN") => Some("between"),
                        Some("BASELINE") => Some("baseline"),
                        _ => None,
                    };
                    if let Some(j) = axis("primaryAxisAlignItems") {
                        node.layout.insert("justify".into(), json!(j));
                    }
                    if let Some(a) = axis("counterAxisAlignItems") {
                        node.layout.insert("align".into(), json!(a));
                    }
                } else if children(n).next().is_some() {
                    node.layout.insert("display".into(), json!("absolute"));
                }
                // Strokes and shadows.
                if let Some(c) = n.get("strokes").and_then(Value::as_array).and_then(|s| s.iter().find(|s| s.get("visible") != Some(&json!(false)))).and_then(|s| s.get("color")).and_then(color) {
                    let w = n.get("strokeWeight").and_then(Value::as_f64).unwrap_or(1.0);
                    node.style.insert("border".into(), json!(format!("{w}px solid {c}")));
                }
                let shadows: Vec<String> = n
                    .get("effects")
                    .and_then(Value::as_array)
                    .map(|e| {
                        e.iter()
                            .filter(|e| e.get("visible") != Some(&json!(false)))
                            .filter_map(|e| {
                                let inner = match e.get("type").and_then(Value::as_str) {
                                    Some("DROP_SHADOW") => "",
                                    Some("INNER_SHADOW") => "inset ",
                                    _ => return None,
                                };
                                let c = e.get("color").and_then(color)?;
                                let ox = e.pointer("/offset/x").and_then(Value::as_f64).unwrap_or(0.0);
                                let oy = e.pointer("/offset/y").and_then(Value::as_f64).unwrap_or(0.0);
                                let r = e.get("radius").and_then(Value::as_f64).unwrap_or(0.0);
                                let s = e.get("spread").and_then(Value::as_f64).unwrap_or(0.0);
                                Some(format!("{inner}{ox}px {oy}px {r}px {s}px {c}"))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if !shadows.is_empty() {
                    node.style.insert("boxShadow".into(), json!(shadows.join(", ")));
                }
                if n.get("clipsContent") == Some(&json!(true)) {
                    node.style.insert("overflow".into(), json!("hidden"));
                }
                if node.kind == "frame" {
                    let me = (mode, b.unwrap_or_default());
                    let kids: Vec<Value> = children(n).filter(|c| c.get("visible") != Some(&json!(false))).cloned().collect();
                    for c in &kids {
                        let child = self.node(c, Some((me.0, me.1)), false);
                        node.children.push(child);
                    }
                }
                let tag = name.to_lowercase();
                if tag.contains("button") || tag.contains("botón") || tag.contains("boton") {
                    node.props.insert("as".into(), json!("button"));
                }
            }
        }
        if let Some(o) = n.get("opacity").and_then(Value::as_f64).filter(|o| *o < 1.0) {
            node.style.insert("opacity".into(), json!((o * 100.0).round() / 100.0));
        }
        if !root {
            self.sizing(n, &mut node, parent, b);
        }
        node
    }

    /// Width and height as Figma sizes them, and the position when the parent has no auto layout.
    fn sizing(&self, n: &Value, node: &mut Node, parent: Option<(&str, (f64, f64, f64, f64))>, b: Option<(f64, f64, f64, f64)>) {
        let Some(b) = b else { return };
        for (key, sizing, value) in [("width", "layoutSizingHorizontal", b.2), ("height", "layoutSizingVertical", b.3)] {
            let v = match n.get(sizing).and_then(Value::as_str) {
                Some("FILL") => json!("fill"),
                Some("HUG") => json!("hug"),
                _ if node.kind == "text" && key == "height" => continue,
                _ => json!(value.round()),
            };
            node.layout.insert(key.into(), v);
        }
        if let Some((mode, pb)) = parent {
            let absolute = n.get("layoutPositioning").and_then(Value::as_str) == Some("ABSOLUTE");
            if mode == "NONE" || absolute {
                node.layout.insert("position".into(), json!("absolute"));
                node.layout.insert("x".into(), json!((b.0 - pb.0).round()));
                node.layout.insert("y".into(), json!((b.1 - pb.1).round()));
            }
        }
    }

    /// The first visible solid fill, as a token reference when it uses a color style.
    fn fill(&mut self, n: &Value) -> Option<Value> {
        let fills = n.get("fills").and_then(Value::as_array)?;
        let f = fills.iter().rev().find(|f| f.get("visible") != Some(&json!(false)) && f.get("type").and_then(Value::as_str) == Some("SOLID"))?;
        let mut c = f.get("color").cloned()?;
        if let Some(o) = f.get("opacity").and_then(Value::as_f64) {
            if let Some(a) = c.get_mut("a") {
                *a = json!(a.as_f64().unwrap_or(1.0) * o);
            }
        }
        let value = color(&c)?;
        if let Some(name) = n.pointer("/styles/fill").or_else(|| n.pointer("/styles/fills")).and_then(Value::as_str).and_then(|id| self.styles.get(id)).cloned() {
            self.tokens.entry(("color".into(), name.clone())).or_insert((json!(value), None));
            return Some(json!(format!("{{color.{name}}}")));
        }
        Some(json!(value))
    }
}

fn children(n: &Value) -> impl Iterator<Item = &Value> {
    n.get("children").and_then(Value::as_array).into_iter().flatten()
}

fn name_of(n: &Value) -> String {
    n.get("name").and_then(Value::as_str).unwrap_or("Capa").to_string()
}

fn bbox(n: &Value) -> Option<(f64, f64, f64, f64)> {
    let b = n.get("absoluteBoundingBox")?;
    Some((b.get("x")?.as_f64()?, b.get("y")?.as_f64()?, b.get("width")?.as_f64()?, b.get("height")?.as_f64()?))
}

/// Figma's `{r,g,b,a}` in 0–1 → `#rrggbb` or `rgba()`.
fn color(c: &Value) -> Option<String> {
    let ch = |k: &str| c.get(k).and_then(Value::as_f64);
    let (r, g, b) = (ch("r")?, ch("g")?, ch("b")?);
    let a = ch("a").unwrap_or(1.0);
    let to = |v: f64| (v * 255.0).round().clamp(0.0, 255.0) as u8;
    if a >= 0.999 {
        Some(format!("#{:02x}{:02x}{:02x}", to(r), to(g), to(b)))
    } else {
        Some(format!("rgba({}, {}, {}, {})", to(r), to(g), to(b), (a * 100.0).round() / 100.0))
    }
}

/// `Brand/Primary 500` → `brandPrimary500`.
fn token_name(name: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            if upper && !out.is_empty() {
                out.extend(c.to_uppercase());
            } else if out.is_empty() {
                out.extend(c.to_lowercase());
            } else {
                out.push(c);
            }
            upper = false;
        } else {
            upper = true;
        }
    }
    if out.is_empty() { "token".into() } else { out }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::doc::DesignDoc;

    #[test]
    fn links_are_parsed() {
        assert_eq!(parse_url("https://www.figma.com/design/AbC123/App?node-id=12-34&t=x").unwrap(), ("AbC123".into(), Some("12:34".into())));
        assert_eq!(parse_url("https://figma.com/file/Key9/Name").unwrap(), ("Key9".into(), None));
        assert!(parse_url("https://example.com/x").is_err());
        assert!(parse_url("https://www.figma.com/board/K/x").is_err());
    }

    /// The shape of `GET /v1/files/:key/nodes`, cut down from a real answer.
    fn recorded() -> Value {
        json!({
          "nodes": { "1:2": {
            "styles": { "S:prim": { "name": "Brand/Primary", "styleType": "FILL" } },
            "document": {
              "id": "1:2", "name": "Login", "type": "FRAME",
              "absoluteBoundingBox": { "x": 100, "y": 50, "width": 390, "height": 844 },
              "layoutMode": "VERTICAL", "itemSpacing": 16, "paddingTop": 24, "paddingRight": 24, "paddingBottom": 24, "paddingLeft": 24,
              "fills": [{ "type": "SOLID", "color": { "r": 1, "g": 1, "b": 1, "a": 1 } }],
              "children": [
                { "id": "1:3", "name": "Title", "type": "TEXT", "characters": "Bienvenido",
                  "absoluteBoundingBox": { "x": 124, "y": 74, "width": 342, "height": 34 },
                  "layoutSizingHorizontal": "FILL",
                  "style": { "fontFamily": "Inter", "fontWeight": 700, "fontSize": 28, "lineHeightPx": 33.9, "textAlignHorizontal": "CENTER" },
                  "fills": [{ "type": "SOLID", "color": { "r": 0.08, "g": 0.09, "b": 0.1, "a": 1 } }] },
                { "id": "1:4", "name": "Button", "type": "INSTANCE", "componentId": "9:1",
                  "absoluteBoundingBox": { "x": 124, "y": 130, "width": 342, "height": 48 }, "layoutSizingHorizontal": "FILL" },
                { "id": "1:5", "name": "Logo", "type": "VECTOR", "absoluteBoundingBox": { "x": 124, "y": 200, "width": 24, "height": 24 } },
                { "id": "1:6", "name": "Hidden", "type": "TEXT", "visible": false, "characters": "x" }
              ]
            }
          },
          "9:0": { "document": {
              "id": "9:1", "name": "Button", "type": "COMPONENT", "cornerRadius": 12,
              "absoluteBoundingBox": { "x": 0, "y": 0, "width": 200, "height": 48 },
              "layoutMode": "HORIZONTAL", "primaryAxisAlignItems": "CENTER", "counterAxisAlignItems": "CENTER",
              "fills": [{ "type": "SOLID", "color": { "r": 0.23, "g": 0.36, "b": 0.99, "a": 1 } }], "styles": { "fill": "S:prim" },
              "effects": [{ "type": "DROP_SHADOW", "visible": true, "color": { "r": 0, "g": 0, "b": 0, "a": 0.2 }, "offset": { "x": 0, "y": 2 }, "radius": 6 }],
              "children": [{ "id": "9:2", "name": "Label", "type": "TEXT", "characters": "Entrar", "absoluteBoundingBox": { "x": 70, "y": 14, "width": 60, "height": 20 },
                "style": { "fontSize": 16, "fontWeight": 600 }, "fills": [{ "type": "SOLID", "color": { "r": 1, "g": 1, "b": 1, "a": 1 } }] }]
          } } }
        })
    }

    #[test]
    fn a_recorded_answer_becomes_a_design() {
        let file = recorded();
        let mut conv = Converter::default();
        conv.read_styles(&file);
        let frames = conv.frames_of(&file, true);
        assert_eq!(frames.len(), 2);
        conv.rendered.insert("1:5".into(), "https://figma-alpha/1-5.svg".into());
        let import = conv.finish(frames, "Figma");
        assert_eq!((import.screens, import.components, import.tokens), (1, 1, 1));

        let mut doc = DesignDoc::starter("x");
        let out = doc.apply(&import.ops);
        assert!(out.iter().all(|o| o.ok), "{out:?}");
        doc.validate().unwrap();
        assert_eq!(doc.tokens["color"]["brandPrimary"].value, json!("#3b5cfc"));

        let screen = doc.pages.last().unwrap().screens[0].clone();
        assert_eq!(screen.name, "Login");
        assert_eq!(screen.width, 390);
        let root = &screen.root;
        assert_eq!(root.layout["direction"], json!("column"));
        assert_eq!(root.layout["gap"], json!(16.0));
        assert_eq!(root.layout["padding"], json!("24px"));
        assert_eq!(root.children.len(), 3, "the hidden layer is left out");
        let title = &root.children[0];
        assert_eq!((title.kind.as_str(), title.text()), ("text", Some("Bienvenido")));
        assert_eq!(title.style["fontSize"], json!(28.0));
        assert_eq!(title.style["textAlign"], json!("center"));
        assert_eq!(title.layout["width"], json!("fill"));
        let button = &root.children[1];
        assert_eq!(button.kind, "instance");
        assert_eq!(button.component.as_deref(), Some(doc.components[0].id.as_str()));
        assert_eq!(root.children[2].kind, "image");

        let comp = &doc.components[0].root;
        assert_eq!(comp.style["background"], json!("{color.brandPrimary}"));
        assert_eq!(comp.style["borderRadius"], json!("12px"));
        assert_eq!(comp.style["boxShadow"], json!("0px 2px 6px 0px rgba(0, 0, 0, 0.2)"));
        assert_eq!(comp.layout["justify"], json!("center"));
        assert_eq!(comp.props["as"], json!("button"));
        assert!(import.notes.iter().any(|n| n.contains("SVG")));
    }

    #[test]
    fn variables_with_a_dark_mode() {
        let mut conv = Converter::default();
        conv.variables(&json!({ "meta": {
            "variableCollections": { "c": { "modes": [{ "modeId": "m1", "name": "Light" }, { "modeId": "m2", "name": "Dark" }] } },
            "variables": {
                "v1": { "name": "bg/surface", "resolvedType": "COLOR", "variableCollectionId": "c",
                        "valuesByMode": { "m1": { "r": 1, "g": 1, "b": 1, "a": 1 }, "m2": { "r": 0, "g": 0, "b": 0, "a": 1 } } },
                "v2": { "name": "radius/md", "resolvedType": "FLOAT", "variableCollectionId": "c", "valuesByMode": { "m1": 12 } },
                "v3": { "name": "flag", "resolvedType": "BOOLEAN", "variableCollectionId": "c", "valuesByMode": { "m1": true } }
            }
        }}));
        assert_eq!(conv.tokens[&("color".into(), "bgSurface".into())], (json!("#ffffff"), Some(json!("#000000"))));
        assert_eq!(conv.tokens[&("radius".into(), "radiusMd".into())].0, json!("12px"));
        assert_eq!(conv.tokens.len(), 2);
    }
}
