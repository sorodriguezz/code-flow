//! A screen or component as code a person can read and own: React TSX with CSS Modules, or with
//! Tailwind when the repository uses it. No model: the same design gives the same files. Tokens
//! become CSS variables in `tokens.css` (light in `:root`, dark under `[data-theme="dark"]`), and
//! the classes refer to them, so changing a token later changes the app.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::doc::{token_ref, Component, DesignDoc, Node, Screen};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Styling {
    CssModules,
    Tailwind,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub path: String,
    pub content: String,
    /// `true`: `content` is base64 of a binary file (an image the design holds as a `data:` URL),
    /// decoded when written.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binary: bool,
}

impl File {
    fn text(path: impl Into<String>, content: impl Into<String>) -> File {
        File { path: path.into(), content: content.into(), binary: false }
    }
}

/// An image held as `data:image/…;base64,…`: its extension and its base64.
fn data_image(src: &str) -> Option<(&'static str, &str)> {
    let rest = src.strip_prefix("data:image/")?;
    let (head, body) = rest.split_once(',')?;
    if !head.ends_with(";base64") {
        return None;
    }
    let ext = match head.trim_end_matches(";base64") {
        "jpeg" | "jpg" => "jpg",
        "webp" => "webp",
        "gif" => "gif",
        "svg+xml" => "svg",
        _ => "png",
    };
    Some((ext, body))
}

/// What a repository uses, read from its `package.json`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stack {
    pub styling: Styling,
    pub react: bool,
    pub lucide: bool,
    pub typescript: bool,
}

pub fn detect(root: &Path) -> Stack {
    let text = std::fs::read_to_string(root.join("package.json")).unwrap_or_default();
    let has = |name: &str| text.contains(&format!("\"{name}\""));
    Stack {
        styling: if has("tailwindcss") { Styling::Tailwind } else { Styling::CssModules },
        react: has("react"),
        lucide: has("lucide-react"),
        typescript: has("typescript") || root.join("tsconfig.json").exists(),
    }
}

/// The files for the chosen screens (all, when empty) and the components they use.
pub fn export(doc: &DesignDoc, screens: &[String], styling: Styling) -> Result<Vec<File>, String> {
    let chosen: Vec<&Screen> = if screens.is_empty() {
        doc.screens().collect()
    } else {
        screens.iter().map(|id| doc.screen(id).ok_or_else(|| format!("No existe la pantalla {id}"))).collect::<Result<_, _>>()?
    };
    if chosen.is_empty() {
        return Err("El diseño no tiene pantallas".into());
    }
    let mut names = Namer::default();
    let screen_names: HashMap<String, String> = doc.screens().map(|s| (s.id.clone(), names.pascal(&s.name, "Screen"))).collect();
    let component_names: HashMap<String, String> = doc.components.iter().map(|c| (c.id.clone(), names.pascal(&c.name, "Component"))).collect();

    // The components the chosen screens use, and the ones those use.
    let mut needed: Vec<&Component> = Vec::new();
    let mut seen = HashSet::new();
    let mut queue: Vec<String> = chosen.iter().flat_map(|s| instances(&s.root)).collect();
    while let Some(id) = queue.pop() {
        if seen.insert(id.clone()) {
            if let Some(c) = doc.components.iter().find(|c| c.id == id) {
                queue.extend(instances(&c.root));
                needed.push(c);
            }
        }
    }
    needed.sort_by_key(|c| component_names[&c.id].clone());

    let ctx = Ctx { doc, styling, screen_names: &screen_names, component_names: &component_names };
    let mut files = vec![File::text("tokens.css", tokens_css(doc))];
    let mut assets: Vec<File> = Vec::new();
    let mut take = |found: Vec<(String, String)>| {
        for (path, content) in found {
            if !assets.iter().any(|a| a.path == path) {
                assets.push(File { path, content, binary: true });
            }
        }
    };
    for c in needed {
        let name = &component_names[&c.id];
        let (tsx, css, found) = ctx.component(c, name);
        files.push(File::text(format!("components/{name}.tsx"), tsx));
        if let Some(css) = css {
            files.push(File::text(format!("components/{name}.module.css"), css));
        }
        take(found);
    }
    for s in chosen {
        let name = &screen_names[&s.id];
        let (tsx, css, found) = ctx.screen(s, name);
        files.push(File::text(format!("{name}.tsx"), tsx));
        if let Some(css) = css {
            files.push(File::text(format!("{name}.module.css"), css));
        }
        take(found);
    }
    files.extend(assets);
    Ok(files)
}

fn instances(node: &Node) -> Vec<String> {
    let mut out = Vec::new();
    node.walk(&mut |n| {
        if let Some(c) = &n.component {
            out.push(c.clone());
        }
    });
    out
}

pub fn tokens_css(doc: &DesignDoc) -> String {
    let mut light = String::new();
    let mut dark = String::new();
    for (group, tokens) in &doc.tokens {
        for (name, t) in tokens {
            let var = var_name(group, name);
            light.push_str(&format!("  {var}: {};\n", css_value("", &t.value)));
            if let Some(d) = &t.dark {
                dark.push_str(&format!("  {var}: {};\n", css_value("", d)));
            }
        }
    }
    // The typefaces the design uses, loaded as on the canvas: an `@import` has to come first.
    let mut families: Vec<&str> = Vec::new();
    for t in doc.tokens.get("font").map(|g| g.values().collect::<Vec<_>>()).unwrap_or_default() {
        for f in super::fonts::families_in(t.value.as_str().unwrap_or_default()) {
            if !families.contains(&f) {
                families.push(f);
            }
        }
    }
    let import = super::fonts::url(&families).map(|u| format!("@import url(\"{u}\");\n")).unwrap_or_default();
    let mut out = format!("{import}/* Generated by CodeFlow Design: the design's tokens. */\n:root {{\n{light}}}\n");
    if !dark.is_empty() {
        out.push_str(&format!("\n[data-theme=\"dark\"] {{\n{dark}}}\n\n@media (prefers-color-scheme: dark) {{\n  :root:not([data-theme=\"light\"]) {{\n{}  }}\n}}\n", indent(&dark)));
    }
    out
}

fn indent(s: &str) -> String {
    s.lines().map(|l| format!("  {l}\n")).collect()
}

fn var_name(group: &str, name: &str) -> String {
    format!("--{group}-{}", kebab(name))
}

fn kebab(s: &str) -> String {
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if c.is_uppercase() {
            if i > 0 {
                out.push('-');
            }
            out.extend(c.to_lowercase());
        } else if c.is_alphanumeric() || c == '-' {
            out.push(c);
        } else {
            out.push('-');
        }
    }
    out
}

/// A style or layout value in CSS: token references become variables, bare numbers get `px` where
/// the property takes a length.
fn css_value(prop: &str, v: &Value) -> String {
    match v {
        Value::Number(n) => {
            let unitless = ["opacity", "font-weight", "line-height", "z-index", "flex-grow", "flex-shrink", "flex", "order", "aspect-ratio"];
            if unitless.contains(&prop) || n.as_f64() == Some(0.0) {
                n.to_string()
            } else {
                format!("{n}px")
            }
        }
        Value::String(s) => {
            let re = regex_tokens();
            re.replace_all(s, |c: &regex::Captures| match token_ref(&c[0]) {
                Some((g, n)) => format!("var({})", var_name(g, n)),
                None => c[0].to_string(),
            })
            .into_owned()
        }
        other => other.to_string(),
    }
}

fn regex_tokens() -> &'static regex::Regex {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"\{[A-Za-z]+\.[A-Za-z0-9_-]+\}").expect("static regex"))
}

/// The layout a node sits in: «fill» means stretching across in a column and sharing the row in a
/// row (the canvas's `nodeCss` does the same).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Parent {
    Block,
    Column,
    Row,
}

impl Parent {
    fn of(layout: &serde_json::Map<String, Value>) -> Parent {
        match (layout.get("display").and_then(Value::as_str), layout.get("direction").and_then(Value::as_str)) {
            (Some("flex"), Some("row")) => Parent::Row,
            (Some("flex"), _) => Parent::Column,
            _ => Parent::Block,
        }
    }
}

/// The CSS declarations of a node's layout and style, in order.
fn declarations(layout: &serde_json::Map<String, Value>, style: &serde_json::Map<String, Value>, parent: Parent) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut put = |k: &str, v: String| {
        if let Some(e) = out.iter_mut().find(|(p, _)| p == k) {
            e.1 = v;
        } else {
            out.push((k.to_string(), v));
        }
    };
    let get = |k: &str| layout.get(k).filter(|v| !v.is_null());
    match get("display").and_then(Value::as_str) {
        Some("flex") => {
            put("display", "flex".into());
            put("flex-direction", get("direction").and_then(Value::as_str).unwrap_or("column").into());
        }
        Some("grid") => {
            put("display", "grid".into());
            if let Some(c) = get("columns") {
                let cols = match c {
                    Value::Number(n) => format!("repeat({n}, minmax(0, 1fr))"),
                    other => css_value("", other),
                };
                put("grid-template-columns", cols);
            }
        }
        Some("absolute") => put("position", "relative".into()),
        _ => {}
    }
    if layout.get("display").is_none() && get("direction").is_some() {
        put("flex-direction", css_value("", get("direction").unwrap()));
    }
    for (key, prop) in [("gap", "gap"), ("padding", "padding"), ("align", "align-items"), ("justify", "justify-content"), ("wrap", "flex-wrap")] {
        if let Some(v) = get(key) {
            let v = match (key, v) {
                ("wrap", Value::Bool(b)) => if *b { "wrap".into() } else { "nowrap".into() },
                ("align" | "justify", Value::String(s)) => align_value(s),
                _ => css_value(prop, v),
            };
            put(prop, v);
        }
    }
    for (key, prop) in [("width", "width"), ("height", "height")] {
        match get(key) {
            Some(Value::String(s)) if s == "fill" => {
                if parent == Parent::Row {
                    // Along the row it takes its share; across it, the row's height. `align-self`
                    // only for the height: on the width it would undo the row's `align`.
                    if key == "width" {
                        put("flex", "1 1 0".into());
                        put("min-width", "0".into());
                    } else {
                        put("align-self", "stretch".into());
                    }
                } else if parent == Parent::Column {
                    put("align-self", "stretch".into());
                    if key == "width" {
                        put("width", "100%".into());
                    } else {
                        put("flex-grow", "1".into());
                    }
                } else {
                    put(prop, "100%".into());
                }
            }
            Some(Value::String(s)) if s == "hug" => put(prop, "fit-content".into()),
            Some(v) => put(prop, css_value(prop, v)),
            None => {}
        }
    }
    for key in ["minWidth", "maxWidth", "minHeight", "maxHeight"] {
        if let Some(v) = get(key) {
            put(&kebab(key), css_value(&kebab(key), v));
        }
    }
    if let Some(v) = get("grow") {
        put("flex-grow", css_value("flex-grow", v));
    }
    if layout.get("position").and_then(Value::as_str) == Some("absolute") {
        put("position", "absolute".into());
        for (key, prop) in [("x", "left"), ("y", "top")] {
            if let Some(v) = get(key) {
                put(prop, css_value(prop, v));
            }
        }
    }
    for (k, v) in style {
        if v.is_null() {
            continue;
        }
        let prop = kebab(k);
        put(&prop, css_value(&prop, v));
    }
    out
}

/// Whether a CSS property of an input paints its field rather than the labelled block: as
/// `isFieldProp` on the canvas.
fn is_field_prop(prop: &str) -> bool {
    prop == "color" || prop == "box-shadow" || ["background", "border", "padding", "outline"].iter().any(|p| prop.starts_with(p))
}

/// Declarations split between a labelled input's block and its field.
fn split_field(decls: Vec<(String, String)>) -> (Vec<(String, String)>, Vec<(String, String)>) {
    decls.into_iter().partition(|(p, _)| !is_field_prop(p))
}

fn align_value(s: &str) -> String {
    match s {
        "start" => "flex-start".into(),
        "end" => "flex-end".into(),
        "between" => "space-between".into(),
        "around" => "space-around".into(),
        other => other.into(),
    }
}

#[derive(Default)]
struct Namer {
    used: HashSet<String>,
}

impl Namer {
    fn pascal(&mut self, name: &str, fallback: &str) -> String {
        let mut base: String = name
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(|w| {
                let w = deaccent(w);
                let mut cs = w.chars();
                cs.next().map(|f| f.to_uppercase().collect::<String>() + cs.as_str()).unwrap_or_default()
            })
            .collect();
        if base.is_empty() || base.chars().next().is_some_and(|c| c.is_ascii_digit()) {
            base = format!("{fallback}{base}");
        }
        self.unique(base)
    }

    fn camel(&mut self, name: &str) -> String {
        let p = self.pascal_free(name);
        let mut cs = p.chars();
        let s = cs.next().map(|f| f.to_lowercase().collect::<String>() + cs.as_str()).unwrap_or_else(|| "node".into());
        self.unique(s)
    }

    fn pascal_free(&self, name: &str) -> String {
        let s: String = name
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(|w| {
                let w = deaccent(w);
                let mut cs = w.chars();
                cs.next().map(|f| f.to_uppercase().collect::<String>() + cs.as_str()).unwrap_or_default()
            })
            .collect();
        if s.chars().next().is_some_and(|c| c.is_ascii_digit()) { format!("N{s}") } else { s }
    }

    fn unique(&mut self, base: String) -> String {
        let mut name = base.clone();
        let mut i = 2;
        while !self.used.insert(name.clone()) {
            name = format!("{base}{i}");
            i += 1;
        }
        name
    }
}

fn deaccent(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'Á' => 'A',
            'É' => 'E',
            'Í' => 'I',
            'Ó' => 'O',
            'Ú' => 'U',
            'Ñ' => 'N',
            c if c.is_ascii_alphanumeric() => c,
            _ => '_',
        })
        .filter(|c| *c != '_')
        .collect()
}

struct Ctx<'a> {
    doc: &'a DesignDoc,
    styling: Styling,
    screen_names: &'a HashMap<String, String>,
    component_names: &'a HashMap<String, String>,
}

/// One file being written: its JSX, its CSS rules and its imports.
struct Out {
    jsx: String,
    rules: Vec<(String, Vec<(String, String)>, BTreeMap<String, Vec<(String, String)>>)>,
    classes: Namer,
    imports: BTreeMap<String, Vec<String>>,
    /// Images the design holds as `data:` URLs: the variable, the file under `assets/`, its base64.
    assets: Vec<(String, String, String)>,
    /// A component's file sits in `components/`, one folder below the screens and `assets/`.
    nested: bool,
    base: u32,
    uses_state: bool,
    navigates: bool,
    variants: bool,
}

impl Out {
    fn new(base: u32) -> Out {
        Out { jsx: String::new(), rules: Vec::new(), classes: Namer::default(), imports: BTreeMap::new(), assets: Vec::new(), nested: false, base, uses_state: false, navigates: false, variants: false }
    }
}

const SELF_CLOSING: [&str; 4] = ["img", "input", "hr", "br"];

impl Ctx<'_> {
    fn screen(&self, s: &Screen, name: &str) -> (String, Option<String>, Vec<(String, String)>) {
        let mut out = Out::new(s.width);
        self.node(&s.root, &mut out, 2, Parent::Block, None);
        let props = if out.navigates { "{ onNavigate }: { onNavigate?: (screen: string) => void }" } else { "" };
        let body = out.jsx.clone();
        self.file(name, props, &body, out, None)
    }

    fn component(&self, c: &Component, name: &str) -> (String, Option<String>, Vec<(String, String)>) {
        let mut out = Out::new(0);
        out.nested = true;
        // Where the component sits is each instance's; its root keeps no place of its own (older designs kept it).
        let mut root = c.root.clone();
        for k in ["position", "x", "y"] {
            root.layout.remove(k);
        }
        self.node(&root, &mut out, 2, Parent::Block, Some(c));
        let mut fields: Vec<String> = c.props.iter().map(|(k, v)| {
            let ty = match v {
                Value::Bool(_) => "boolean",
                Value::Number(_) => "number",
                _ => "string",
            };
            format!("{k}?: {ty}")
        }).collect();
        let mut names: Vec<String> = c.props.iter().map(|(k, v)| format!("{k} = {}", serde_json::to_string(v).unwrap_or_default())).collect();
        if !c.variants.is_empty() {
            let vs: Vec<String> = c.variants.keys().map(|v| format!("{:?}", v)).collect();
            fields.push(format!("variant?: {}", vs.join(" | ")));
            names.push("variant".into());
        }
        if out.navigates {
            fields.push("onNavigate?: (screen: string) => void".into());
            names.push("onNavigate".into());
        }
        let props = if fields.is_empty() { String::new() } else { format!("{{ {} }}: {{ {} }}", names.join(", "), fields.join("; ")) };
        let body = out.jsx.clone();
        let doc = (!c.description.is_empty()).then(|| c.description.clone());
        self.file(name, &props, &body, out, doc)
    }

    fn file(&self, name: &str, props: &str, body: &str, out: Out, doc: Option<String>) -> (String, Option<String>, Vec<(String, String)>) {
        let mut tsx = String::new();
        if out.uses_state {
            tsx.push_str("import { useState } from \"react\";\n");
        }
        for (from, names) in &out.imports {
            tsx.push_str(&format!("import {{ {} }} from \"{from}\";\n", names.join(", ")));
        }
        let up = if out.nested { "../" } else { "./" };
        for (var, path, _) in &out.assets {
            tsx.push_str(&format!("import {var} from \"{up}{path}\";\n"));
        }
        let found: Vec<(String, String)> = out.assets.iter().map(|(_, path, data)| (path.clone(), data.clone())).collect();
        let css = match self.styling {
            Styling::CssModules => {
                tsx.push_str(&format!("import styles from \"./{name}.module.css\";\n"));
                Some(self.module_css(&out))
            }
            Styling::Tailwind => None,
        };
        if out.variants && self.styling == Styling::CssModules {
            tsx.push_str("\nconst cx = (...names: Array<string | false | undefined>) => names.filter(Boolean).join(\" \");\n");
        }
        tsx.push('\n');
        if let Some(d) = doc {
            tsx.push_str(&format!("/** {d} */\n"));
        }
        tsx.push_str(&format!("export function {name}({props}) {{\n"));
        if out.uses_state {
            tsx.push_str("  const [open, setOpen] = useState(false);\n");
        }
        tsx.push_str(&format!("  return (\n{body}  );\n}}\n"));
        (tsx, css, found)
    }

    fn module_css(&self, out: &Out) -> String {
        let mut css = String::new();
        let mut media: BTreeMap<String, String> = BTreeMap::new();
        for (class, decls, overrides) in &out.rules {
            if !decls.is_empty() {
                css.push_str(&format!(".{class} {{\n"));
                for (p, v) in decls {
                    css.push_str(&format!("  {p}: {v};\n"));
                }
                css.push_str("}\n\n");
            }
            for (query, decls) in overrides {
                let block = media.entry(query.clone()).or_default();
                block.push_str(&format!("  .{class} {{\n"));
                for (p, v) in decls {
                    block.push_str(&format!("    {p}: {v};\n"));
                }
                block.push_str("  }\n");
            }
        }
        for (query, block) in media {
            css.push_str(&format!("{query} {{\n{block}}}\n\n"));
        }
        css.trim_end().to_string() + "\n"
    }

    /// The `className` of one styled element, recording its CSS rules (CSS Modules) on the way.
    /// `variants`: the declarations each component variant adds to it.
    fn class_attr(
        &self,
        out: &mut Out,
        class: &str,
        decls: Vec<(String, String)>,
        overrides: BTreeMap<String, Vec<(String, String)>>,
        variants: Vec<(String, Vec<(String, String)>)>,
    ) -> String {
        let attr = match self.styling {
            Styling::CssModules => {
                let has_rules = !decls.is_empty() || !overrides.is_empty();
                if variants.is_empty() {
                    has_rules.then(|| format!(" className={{styles.{class}}}"))
                } else {
                    out.variants = true;
                    let mut parts = vec![format!("styles.{class}")];
                    for (v, _) in &variants {
                        parts.push(format!("variant === {v:?} && styles.{class}_{}", kebab(v).replace('-', "_")));
                    }
                    Some(format!(" className={{cx({})}}", parts.join(", ")))
                }
            }
            Styling::Tailwind => {
                let mut classes: Vec<String> = decls.iter().map(|(p, v)| tw(p, v)).collect();
                for (q, d) in &overrides {
                    let prefix = q.replace("@media (min-width: ", "min-[").replace("@media (max-width: ", "max-[").replace(")", "]:");
                    classes.extend(d.iter().map(|(p, v)| format!("{prefix}{}", tw(p, v))));
                }
                if variants.is_empty() {
                    (!classes.is_empty()).then(|| format!(" className=\"{}\"", classes.join(" ")))
                } else {
                    let mut parts = vec![format!("{:?}", classes.join(" "))];
                    for (v, d) in &variants {
                        let vc: Vec<String> = d.iter().map(|(p, val)| tw(p, val)).collect();
                        parts.push(format!("variant === {v:?} ? {:?} : \"\"", vc.join(" ")));
                    }
                    Some(format!(" className={{[{}].join(\" \")}}", parts.join(", ")))
                }
            }
        };
        if self.styling == Styling::CssModules {
            for (v, d) in &variants {
                out.rules.push((format!("{class}_{}", kebab(v).replace('-', "_")), d.clone(), BTreeMap::new()));
            }
            out.rules.insert(out.rules.len() - variants.len(), (class.to_string(), decls, overrides));
        }
        attr.unwrap_or_default()
    }

    fn query(&self, base: u32, bp: &str) -> Option<String> {
        let bp: u32 = bp.parse().ok()?;
        Some(if base == 0 || bp >= base { format!("@media (min-width: {bp}px)") } else { format!("@media (max-width: {bp}px)") })
    }

    /// Writes one node's JSX. `component`: the component being written, whose variants and props
    /// this node may use.
    fn node(&self, n: &Node, out: &mut Out, depth: usize, parent: Parent, component: Option<&Component>) {
        let pad = "  ".repeat(depth);
        let mut overrides: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
        let mut hidden_at: Vec<String> = Vec::new();
        for (bp, o) in &n.overrides {
            if let Some(q) = self.query(out.base, bp) {
                let mut d = declarations(&o.layout, &o.style, parent);
                if o.hidden == Some(true) {
                    d.push(("display".into(), "none".into()));
                    hidden_at.push(bp.clone());
                }
                if !d.is_empty() {
                    overrides.insert(q, d);
                }
            }
        }
        let mut decls = declarations(&n.layout, &n.style, parent);
        // A frame whose children are placed freely (drawn or moved on the canvas) is what they are
        // placed in, as on the canvas.
        if n.children.iter().any(|c| c.layout.get("position").and_then(Value::as_str) == Some("absolute")) && !decls.iter().any(|(p, _)| p == "position") {
            decls.push(("position".into(), "relative".into()));
        }
        // A screen's root is the whole screen, as on the canvas: its background fills the page.
        if depth == 2 && component.is_none() && !out.nested && !decls.iter().any(|(p, _)| p == "min-height" || p == "height") {
            decls.push(("min-height".into(), "100vh".into()));
        }
        // A button or a link drops the browser's own chrome, as on the canvas (`BUTTON_RESET`).
        let as_tag = n.props.get("as").and_then(Value::as_str).unwrap_or("");
        if (as_tag == "button" || as_tag == "a") && n.kind != "instance" {
            let reset = [("border", "none"), ("background", "transparent"), ("font", "inherit"), ("color", "inherit"), ("cursor", "pointer"), ("text-align", "inherit"), ("padding", "0"), ("text-decoration", "none")];
            let missing: Vec<(String, String)> = reset
                .iter()
                .filter(|(p, _)| !decls.iter().any(|(d, _)| d == p || d.starts_with(&format!("{p}-"))))
                .map(|(p, v)| (p.to_string(), v.to_string()))
                .collect();
            decls.splice(0..0, missing);
        }
        let label = n.name.clone().unwrap_or_else(|| n.kind.clone());
        let class = out.classes.camel(&label);

        // Variants of the component that change this node.
        let mut variants: Vec<(String, Vec<(String, String)>)> = component
            .map(|c| c.variants.iter().filter_map(|(v, nodes)| nodes.get(&n.id).map(|o| (v.clone(), declarations(&o.layout, &o.style, parent)))).collect())
            .unwrap_or_default();

        // A labelled input is a block around a field: fill, border, radius and padding paint the
        // field, with a class of its own, as on the canvas.
        let labelled = n.kind == "input" && n.props.get("label").and_then(Value::as_str).is_some_and(|l| !l.is_empty());
        let field_attr = if labelled {
            let (block, field) = split_field(decls);
            decls = block;
            let mut field_overrides = BTreeMap::new();
            for (q, d) in overrides.iter_mut() {
                let (block, field) = split_field(std::mem::take(d));
                *d = block;
                if !field.is_empty() {
                    field_overrides.insert(q.clone(), field);
                }
            }
            overrides.retain(|_, d| !d.is_empty());
            let mut field_variants = Vec::new();
            for (v, d) in variants.iter_mut() {
                let (block, field) = split_field(std::mem::take(d));
                *d = block;
                if !field.is_empty() {
                    field_variants.push((v.clone(), field));
                }
            }
            let field_class = out.classes.camel(&format!("{label} field"));
            self.class_attr(out, &field_class, field, field_overrides, field_variants)
        } else {
            String::new()
        };
        let class_attr = self.class_attr(out, &class, decls, overrides, variants);
        let events = self.events(n, out);
        let text = |n: &Node| -> String {
            match (component, n.props.get("bind").and_then(Value::as_str)) {
                (Some(c), Some(b)) if c.props.contains_key(b) => format!("{{{b}}}"),
                _ => escape(n.text().unwrap_or_default()),
            }
        };
        let tag_of = |default: &str| n.props.get("as").and_then(Value::as_str).filter(|t| is_tag(t)).unwrap_or(default).to_string();
        match n.kind.as_str() {
            "text" => {
                let tag = tag_of("p");
                out.jsx.push_str(&format!("{pad}<{tag}{class_attr}{events}>{}</{tag}>\n", text(n)));
            }
            "image" => {
                let src = n.props.get("src").and_then(Value::as_str).unwrap_or("");
                let alt = n.props.get("alt").and_then(Value::as_str).unwrap_or("");
                // An image the design holds inside itself goes out as a file the component imports,
                // not as a data URL pasted into the code.
                let src_attr = match data_image(src) {
                    Some((ext, data)) => {
                        let file = format!("assets/{}.{ext}", kebab(&n.id));
                        let var = match out.assets.iter().find(|(_, p, _)| *p == file) {
                            Some((v, _, _)) => v.clone(),
                            None => {
                                let v = format!("image{}", out.assets.len() + 1);
                                out.assets.push((v.clone(), file, data.to_string()));
                                v
                            }
                        };
                        format!("{{{var}}}")
                    }
                    None => attr(src),
                };
                out.jsx.push_str(&format!("{pad}<img{class_attr} src={src_attr} alt={}{events} />\n", attr(alt)));
            }
            "icon" => {
                let icon = n.props.get("icon").and_then(Value::as_str).map(|s| out.classes.pascal_free(s)).filter(|s| !s.is_empty()).unwrap_or_else(|| "Circle".into());
                let entry = out.imports.entry("lucide-react".into()).or_default();
                if !entry.contains(&icon) {
                    entry.push(icon.clone());
                }
                out.jsx.push_str(&format!("{pad}<{icon}{class_attr} aria-hidden{events} />\n"));
            }
            "input" => {
                let ty = n.props.get("inputType").and_then(Value::as_str).unwrap_or("text");
                let placeholder = n.props.get("placeholder").and_then(Value::as_str).unwrap_or("");
                let label = n.props.get("label").and_then(Value::as_str).unwrap_or("");
                if label.is_empty() {
                    let aria = n.name.as_deref().map(|l| format!(" aria-label={}", attr(l))).unwrap_or_default();
                    out.jsx.push_str(&format!("{pad}<input{class_attr} type={} placeholder={}{aria}{events} />\n", attr(ty), attr(placeholder)));
                } else {
                    out.jsx.push_str(&format!(
                        "{pad}<label{class_attr}>\n{pad}  <span>{}</span>\n{pad}  <input{field_attr} type={} placeholder={}{events} />\n{pad}</label>\n",
                        escape(label),
                        attr(ty),
                        attr(placeholder)
                    ));
                }
            }
            "vector" => {
                let d = n.props.get("path").and_then(Value::as_str).unwrap_or("");
                let vb = n.props.get("viewBox").and_then(Value::as_str).unwrap_or("0 0 24 24");
                out.jsx.push_str(&format!("{pad}<svg{class_attr} viewBox={} aria-hidden{events}>\n{pad}  <path d={} fill=\"currentColor\" />\n{pad}</svg>\n", attr(vb), attr(d)));
            }
            "instance" => {
                let cid = n.component.as_deref().unwrap_or_default();
                let name = self.component_names.get(cid).cloned().unwrap_or_else(|| "Missing".into());
                if component.is_some() {
                    out.imports.entry(format!("./{name}")).or_default().push(name.clone());
                } else {
                    out.imports.entry(format!("./components/{name}")).or_default().push(name.clone());
                }
                let mut attrs = String::new();
                for (k, v) in &n.props {
                    if k == "as" {
                        continue;
                    }
                    attrs.push_str(&match v {
                        Value::String(s) => format!(" {k}={}", attr(s)),
                        other => format!(" {k}={{{other}}}"),
                    });
                }
                if let Some(v) = &n.variant {
                    attrs.push_str(&format!(" variant={}", attr(v)));
                }
                if self.doc.components.iter().find(|c| c.id == cid).is_some_and(|c| needs_navigate(c)) {
                    attrs.push_str(" onNavigate={onNavigate}");
                    out.navigates = true;
                }
                // A wrapper keeps the instance's own place and size in this layout.
                if class_attr.is_empty() && events.is_empty() {
                    out.jsx.push_str(&format!("{pad}<{name}{attrs} />\n"));
                } else {
                    out.jsx.push_str(&format!("{pad}<div{class_attr}{events}>\n{pad}  <{name}{attrs} />\n{pad}</div>\n"));
                }
            }
            _ => {
                let tag = tag_of("div");
                if SELF_CLOSING.contains(&tag.as_str()) {
                    out.jsx.push_str(&format!("{pad}<{tag}{class_attr}{events} />\n"));
                } else if n.children.is_empty() && n.text().is_none() {
                    out.jsx.push_str(&format!("{pad}<{tag}{class_attr}{events} />\n"));
                } else {
                    out.jsx.push_str(&format!("{pad}<{tag}{class_attr}{events}>\n"));
                    if n.text().is_some() {
                        out.jsx.push_str(&format!("{pad}  {}\n", text(n)));
                    }
                    for c in &n.children {
                        self.node(c, out, depth + 1, Parent::of(&n.layout), component);
                    }
                    out.jsx.push_str(&format!("{pad}</{tag}>\n"));
                }
            }
        }
    }

    fn events(&self, n: &Node, out: &mut Out) -> String {
        let mut s = String::new();
        for i in &n.interactions {
            let handler = match i.on.as_str() {
                "hover" => "onMouseEnter",
                "submit" => "onSubmit",
                _ => "onClick",
            };
            let body = match i.action.as_str() {
                "navigate" | "overlay" => {
                    out.navigates = true;
                    let target = i.target.as_deref().and_then(|t| self.screen_names.get(t)).cloned().unwrap_or_default();
                    format!("() => onNavigate?.({target:?})")
                }
                "back" => "() => window.history.back()".into(),
                "toggle" => {
                    out.uses_state = true;
                    "() => setOpen((v) => !v)".into()
                }
                "url" => format!("() => window.open({:?}, \"_blank\")", i.target.as_deref().unwrap_or("")),
                _ => continue,
            };
            s.push_str(&format!(" {handler}={{{body}}}"));
        }
        s
    }
}

fn needs_navigate(c: &Component) -> bool {
    let mut found = false;
    c.root.walk(&mut |n| found |= n.interactions.iter().any(|i| matches!(i.action.as_str(), "navigate" | "overlay")));
    found
}

fn is_tag(t: &str) -> bool {
    [
        "div", "section", "header", "footer", "main", "nav", "aside", "article", "ul", "ol", "li", "button", "a", "form", "label",
        "h1", "h2", "h3", "h4", "h5", "h6", "p", "span", "strong", "em", "small", "hr", "figure", "figcaption",
    ]
    .contains(&t)
}

/// A Tailwind arbitrary property: `[gap:16px]`. Spaces become underscores, as Tailwind reads them.
fn tw(prop: &str, value: &str) -> String {
    format!("[{prop}:{}]", value.replace(' ', "_"))
}

fn escape(s: &str) -> String {
    s.replace('{', "&#123;").replace('}', "&#125;").replace('<', "&lt;").replace('>', "&gt;")
}

fn attr(s: &str) -> String {
    if s.contains('"') || s.contains('\\') {
        format!("{{{}}}", serde_json::to_string(s).unwrap_or_default())
    } else {
        format!("\"{s}\"")
    }
}

/// Writes the files under `folder` of the repository. Returns the paths written.
pub fn write(root: &Path, folder: &str, files: &[File]) -> Result<Vec<String>, String> {
    let folder = super::store::clean_relative(if folder.trim().is_empty() { "src/design" } else { folder })?;
    let base = root.join(&folder);
    let mut written = Vec::new();
    for f in files {
        let rel = super::store::clean_relative(&f.path)?;
        let path = base.join(&rel);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let bytes = if f.binary {
            use base64::Engine;
            base64::engine::general_purpose::STANDARD.decode(f.content.trim()).map_err(|e| format!("{}: {e}", f.path))?
        } else {
            f.content.as_bytes().to_vec()
        };
        std::fs::write(&path, bytes).map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))?;
        written.push(format!("{folder}/{rel}"));
    }
    Ok(written)
}

/// The paths of `files` that already exist under `folder`, so the person sees what is replaced.
pub fn existing(root: &Path, folder: &str, files: &[File]) -> Vec<String> {
    let folder = if folder.trim().is_empty() { "src/design" } else { folder.trim() };
    files.iter().filter(|f| root.join(folder).join(&f.path).exists()).map(|f| format!("{folder}/{}", f.path)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::doc::Op;
    use serde_json::json;

    fn sample() -> DesignDoc {
        let mut d = DesignDoc::starter("Inicio de sesión");
        let root = d.pages[0].screens[0].root.id.clone();
        let screen = d.pages[0].screens[0].id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_screen", "page": d.pages[0].id, "screen": { "id": "home", "name": "Home", "width": 390, "root": { "id": "hr", "type": "frame" } } },
            { "op": "add_node", "parent": root, "node": { "id": "title", "name": "Título", "type": "text", "props": { "text": "Hola {nombre}", "as": "h1" }, "style": { "fontSize": "{size.xl}", "fontWeight": 700 } } },
            { "op": "add_node", "parent": root, "node": { "id": "email", "name": "Correo", "type": "input", "props": { "label": "Correo", "inputType": "email", "placeholder": "tu@correo.cl" } } },
            { "op": "add_node", "parent": root, "node": { "id": "btn", "name": "Entrar", "type": "frame", "props": { "as": "button" }, "layout": { "display": "flex", "direction": "row", "gap": 8, "padding": "12px 16px", "align": "center", "width": "fill" }, "style": { "background": "{color.primary}", "color": "{color.onPrimary}", "borderRadius": "{radius.md}" }, "children": [
                { "id": "bi", "type": "icon", "props": { "icon": "log-in" } },
                { "id": "bt", "type": "text", "props": { "text": "Entrar", "as": "span", "bind": "label" } }
            ]}},
            { "op": "update_node", "id": "title", "breakpoint": 1024, "style": { "fontSize": "40px" } },
            { "op": "set_interactions", "id": "btn", "interactions": [{ "on": "click", "action": "navigate", "target": "home" }] },
            { "op": "make_component", "node": "btn", "name": "Botón primario", "id": "button" },
            { "op": "update_component", "id": "button", "props": { "label": "Entrar" }, "variants": { "ghost": {} } },
        ]))
        .unwrap();
        let out = d.apply(&ops);
        assert!(out.iter().all(|o| o.ok), "{out:?}");
        // The variant changes the component's root.
        let comp_root = d.components[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "update_component", "id": "button", "variants": { "ghost": { comp_root: { "style": { "background": "transparent" } } } } },
        ]))
        .unwrap();
        d.apply(&ops);
        let _ = screen;
        d
    }

    #[test]
    fn a_screen_exports_to_tsx_with_css_modules() {
        let d = sample();
        let files = export(&d, &[d.pages[0].screens[0].id.clone()], Styling::CssModules).unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["tokens.css", "components/BotonPrimario.tsx", "components/BotonPrimario.module.css", "InicioDeSesion.tsx", "InicioDeSesion.module.css"]);
        let tokens = &files[0].content;
        assert!(tokens.contains("--color-primary: #3b5bfd;"));
        assert!(tokens.contains("[data-theme=\"dark\"]") && tokens.contains("--color-primary: #6f8bff;"));
        assert!(tokens.contains("--color-on-primary: #ffffff;"));

        let screen = &files[3].content;
        assert!(screen.contains("import { BotonPrimario } from \"./components/BotonPrimario\";"), "{screen}");
        assert!(screen.contains("export function InicioDeSesion({ onNavigate }: { onNavigate?: (screen: string) => void })"), "{screen}");
        assert!(screen.contains("<h1 className={styles.titulo}>Hola &#123;nombre&#125;</h1>"), "{screen}");
        assert!(screen.contains("<span>Correo</span>") && screen.contains("type=\"email\""), "{screen}");
        // The instance keeps the node's place and its interaction; the component itself does not navigate.
        assert!(screen.contains("<div className={styles.botonPrimario} onClick={() => onNavigate?.(\"Home\")}>\n        <BotonPrimario />"), "{screen}");

        let css = &files[4].content;
        assert!(css.contains("font-size: var(--size-xl);") && css.contains("font-weight: 700;"), "{css}");
        assert!(css.contains("@media (min-width: 1024px)") && css.contains("font-size: 40px;"), "{css}");

        let comp = &files[1].content;
        assert!(comp.contains("import { LogIn } from \"lucide-react\";"), "{comp}");
        assert!(comp.contains("label = \"Entrar\""), "{comp}");
        assert!(comp.contains("variant?: \"ghost\""), "{comp}");
        assert!(comp.contains("<span className") || comp.contains("<span>{label}</span>") || comp.contains("{label}</span>"), "{comp}");
        assert!(!comp.contains("onNavigate"), "{comp}");
        assert!(comp.contains("<button className={cx(styles.entrar, variant === \"ghost\" && styles.entrar_ghost)}"), "{comp}");
        let comp_css = &files[2].content;
        assert!(comp_css.contains("background: var(--color-primary);") && comp_css.contains(".entrar_ghost {\n  background: transparent;"), "{comp_css}");
        assert!(comp_css.contains("gap: 8px;") && comp_css.contains("align-items: center;"), "{comp_css}");
    }

    #[test]
    fn with_tailwind_the_classes_are_arbitrary_properties() {
        let d = sample();
        let files = export(&d, &[], Styling::Tailwind).unwrap();
        assert!(files.iter().all(|f| !f.path.ends_with(".module.css")));
        let screen = files.iter().find(|f| f.path == "InicioDeSesion.tsx").unwrap();
        assert!(screen.content.contains("[font-size:var(--size-xl)]"), "{}", screen.content);
        assert!(screen.content.contains("min-[1024px]:[font-size:40px]"), "{}", screen.content);
        let comp = files.iter().find(|f| f.path == "components/BotonPrimario.tsx").unwrap();
        assert!(comp.content.contains("[padding:12px_16px]"), "{}", comp.content);
        assert!(comp.content.contains("variant === \"ghost\" ? \"[background:transparent]\""), "{}", comp.content);
        assert!(files.iter().any(|f| f.path == "Home.tsx"));
    }

    /// A text or frame that is a button drops the browser's chrome, as on the canvas, and keeps what
    /// the design sets.
    #[test]
    fn a_button_drops_the_browsers_chrome() {
        let mut d = DesignDoc::starter("Botones");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "day", "type": "text", "name": "Dia", "props": { "text": "4", "as": "button" } } },
            { "op": "add_node", "parent": root, "node": { "id": "go", "type": "frame", "name": "Ir", "props": { "as": "button" }, "style": { "background": "{color.primary}" } } },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let files = export(&d, &[], Styling::CssModules).unwrap();
        let css = files.iter().find(|f| f.path == "Botones.module.css").unwrap();
        let block = |class: &str| css.content.split(&format!(".{class} {{")).nth(1).and_then(|b| b.split('}').next()).unwrap_or_default().to_string();
        let day = block("dia");
        assert!(day.contains("border: none;") && day.contains("background: transparent;"), "{}", css.content);
        let go = block("ir");
        assert!(go.contains("background: var(--color-primary);") && !go.contains("background: transparent;"), "{}", css.content);
    }

    /// «Fill» in a row shares the row and keeps the row's `align` (bars of a chart standing on the
    /// baseline); in a column it stretches across, as before.
    #[test]
    fn fill_in_a_row_shares_it_and_keeps_its_alignment() {
        let mut d = DesignDoc::starter("Barras");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "chart", "type": "frame", "name": "Grafico", "layout": { "display": "flex", "direction": "row", "align": "end", "height": 120 }, "children": [
                { "id": "b1", "type": "frame", "name": "Barra", "layout": { "width": "fill", "height": 40 } },
                { "id": "b2", "type": "frame", "name": "Alta", "layout": { "width": "fill", "height": "fill" } }
            ]}},
            { "op": "add_node", "parent": root, "node": { "id": "col", "type": "frame", "name": "Fila", "layout": { "width": "fill" } } },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let files = export(&d, &[], Styling::CssModules).unwrap();
        let css = files.iter().find(|f| f.path == "Barras.module.css").unwrap();
        let block = |class: &str| css.content.split(&format!(".{class} {{")).nth(1).and_then(|b| b.split('}').next()).unwrap_or_default().to_string();
        let bar = block("barra");
        assert!(bar.contains("flex: 1 1 0;") && !bar.contains("align-self"), "{}", css.content);
        assert!(block("alta").contains("align-self: stretch;") && !block("alta").contains("flex-grow"), "{}", css.content);
        let col = block("fila");
        assert!(col.contains("align-self: stretch;") && col.contains("width: 100%;"), "{}", css.content);
    }

    #[test]
    fn an_image_held_in_the_design_goes_out_as_a_file_it_imports() {
        let mut d = DesignDoc::starter("Galería");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "hero", "type": "image", "props": { "src": "data:image/jpeg;base64,AAEC", "alt": "Portada" } } },
            { "op": "add_node", "parent": root, "node": { "id": "logo", "type": "image", "props": { "src": "https://x.cl/a.png", "alt": "" } } },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let files = export(&d, &[], Styling::CssModules).unwrap();
        let screen = files.iter().find(|f| f.path == "Galeria.tsx").unwrap();
        assert!(screen.content.contains("import image1 from \"./assets/hero.jpg\";"), "{}", screen.content);
        assert!(screen.content.contains("src={image1}"), "{}", screen.content);
        assert!(screen.content.contains("src=\"https://x.cl/a.png\""), "{}", screen.content);
        let asset = files.iter().find(|f| f.path == "assets/hero.jpg").unwrap();
        assert!(asset.binary && asset.content == "AAEC");

        let dir = std::env::temp_dir().join(format!("cf-design-asset-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        write(&dir, "src/ui", &files).unwrap();
        assert_eq!(std::fs::read(dir.join("src/ui/assets/hero.jpg")).unwrap(), [0u8, 1, 2]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_frame_holding_free_nodes_is_what_they_are_placed_in() {
        let mut d = DesignDoc::starter("Libre");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "box", "name": "Caja", "type": "frame", "layout": { "width": 300, "height": 200 }, "children": [
                { "id": "dot", "name": "Punto", "type": "frame", "layout": { "position": "absolute", "x": 40, "y": 24, "width": 10, "height": 10 } }
            ]}},
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let files = export(&d, &[], Styling::CssModules).unwrap();
        let css = &files.iter().find(|f| f.path == "Libre.module.css").unwrap().content;
        let rule = |class: &str| css.split(&format!(".{class} {{")).nth(1).and_then(|r| r.split('}').next()).unwrap_or_default().to_string();
        assert!(rule("caja").contains("position: relative;"), "{css}");
        assert!(rule("punto").contains("position: absolute;") && rule("punto").contains("left: 40px;") && rule("punto").contains("top: 24px;"), "{css}");
    }

    #[test]
    fn a_labelled_input_paints_its_field_and_a_component_root_keeps_no_place() {
        let mut d = DesignDoc::starter("Campo");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "in", "name": "Correo", "type": "input", "props": { "label": "Correo" }, "layout": { "position": "absolute", "x": 10, "y": 20, "width": 240 }, "style": { "background": "#8ad", "borderRadius": "8px", "fontSize": "14px" } } },
            { "op": "add_node", "parent": root, "node": { "id": "b", "name": "Botón", "type": "frame", "layout": { "position": "absolute", "x": 190, "y": 80, "width": 189 } } },
            { "op": "make_component", "node": "b", "name": "Botón", "id": "btn" },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        // An older design whose component root kept its place still exports without it.
        d.components[0].root.layout.insert("x".into(), json!(190));
        let files = export(&d, &[], Styling::CssModules).unwrap();
        let css = &files.iter().find(|f| f.path == "Campo.module.css").unwrap().content;
        let tsx = &files.iter().find(|f| f.path == "Campo.tsx").unwrap().content;
        let rule = |css: &str, class: &str| css.split(&format!(".{class} {{")).nth(1).and_then(|r| r.split('}').next()).unwrap_or_default().to_string();
        assert!(tsx.contains("<input className={styles.correoField}"), "{tsx}");
        let (block, field) = (rule(css, "correo"), rule(css, "correoField"));
        assert!(block.contains("left: 10px;") && block.contains("width: 240px;") && block.contains("font-size: 14px;") && !block.contains("background"), "{css}");
        assert!(field.contains("background: #8ad;") && field.contains("border-radius: 8px;") && !field.contains("left"), "{css}");
        let comp = &files.iter().find(|f| f.path == "components/Boton.module.css").unwrap().content;
        assert!(comp.contains("width: 189px;") && !comp.contains("left:") && !comp.contains("position: absolute"), "{comp}");
    }

    #[test]
    fn the_stack_is_read_from_package_json() {
        let dir = std::env::temp_dir().join(format!("cfexport-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("package.json"), r#"{"dependencies":{"react":"19","tailwindcss":"4","lucide-react":"1"}}"#).unwrap();
        let s = detect(&dir);
        assert_eq!(s.styling, Styling::Tailwind);
        assert!(s.react && s.lucide);
        let files = vec![File::text("A.tsx", "x")];
        assert!(write(&dir, "../x", &files).is_err());
        assert_eq!(write(&dir, "src/ui", &files).unwrap(), ["src/ui/A.tsx"]);
        assert_eq!(existing(&dir, "src/ui", &files), ["src/ui/A.tsx"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
