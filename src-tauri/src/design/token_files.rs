//! Tokens from the JSON files designers hand over (user, 2026-12-04: «me interesa eso para los
//! diseñadores»), read without a model:
//!
//! - the W3C design tokens format (DTCG): `{"color": {"primary": {"$value": "#fff", "$type":
//!   "color"}}}`, `$type` inherited from the group — what Figma writes from Variables › Export, one
//!   file per mode, with colours as `{colorSpace, components, alpha, hex}` and dimensions as
//!   `{value, unit}`;
//! - Tokens Studio's: leaves with `value` and `type`, sets at the top (`global`, `light`, `dark`),
//!   `$themes` and `$metadata` beside them.
//!
//! A set, a path segment or a file named for dark («dark», «oscuro», «night») gives the dark value of
//! the same token; light and the rest give the value. An alias (`{color.brand.500}`) stays a
//! reference when the token it names comes in too, and is followed to its value when it does not.
//! What has no place in a design (opacity, durations, composite typography…) is counted and said,
//! never dropped silently.

use std::collections::BTreeMap;

use serde::Serialize;
use serde_json::{Map, Value};

use super::tokens::Found;

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FileTokens {
    pub tokens: Vec<Found>,
    pub files: Vec<String>,
    /// What was left out, in words.
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Light,
    Dark,
}

/// One leaf as read: where it sits, its type (declared or inherited) and its raw value.
struct Leaf {
    path: Vec<String>,
    kind: Option<String>,
    value: Value,
    mode: Mode,
    file: String,
}

const DARK: [&str; 4] = ["dark", "oscuro", "night", "noche"];
const LIGHT: [&str; 4] = ["light", "claro", "day", "dia"];

fn words(s: &str) -> Vec<String> {
    s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

fn mode_in(ws: &[String]) -> Option<Mode> {
    if ws.iter().any(|w| DARK.contains(&w.as_str())) {
        Some(Mode::Dark)
    } else if ws.iter().any(|w| LIGHT.contains(&w.as_str())) {
        Some(Mode::Light)
    } else {
        None
    }
}

/// A path segment that names a mode, and nothing else: `dark`, `Dark mode`, `Modo oscuro`,
/// `theme-dark`. Not `primary-dark`, which is a token of its own.
fn mode_word(segment: &str) -> Option<Mode> {
    let ws = words(segment);
    let rest = ws.iter().filter(|w| !DARK.contains(&w.as_str()) && !LIGHT.contains(&w.as_str()));
    if rest.clone().any(|w| !matches!(w.as_str(), "mode" | "modo" | "theme" | "tema")) {
        return None;
    }
    mode_in(&ws)
}

/// A file's name may say its mode among other words: `Dark.tokens.json`, `colores (oscuro).json`.
fn file_mode(name: &str) -> Option<Mode> {
    mode_in(&words(name))
}

/// Reads `files` (name, text). A file that is not JSON, or holds no token, is said in the notes.
pub fn read(files: &[(String, String)]) -> FileTokens {
    let mut out = FileTokens::default();
    let mut leaves = Vec::new();
    for (name, text) in files {
        let json: Value = match serde_json::from_str(text) {
            Ok(v) => v,
            Err(e) => {
                out.notes.push(format!("{name} no es JSON válido: {e}"));
                continue;
            }
        };
        out.files.push(name.clone());
        // Figma writes one file per mode; its name says which.
        let file_mode = file_mode(name).unwrap_or(Mode::Light);
        let before = leaves.len();
        if let Value::Object(map) = &json {
            walk(map, &mut Vec::new(), None, file_mode, name, &mut leaves);
        }
        if leaves.len() == before {
            out.notes.push(format!("{name} no tiene tokens en un formato conocido (W3C/DTCG o Tokens Studio)"));
        }
    }
    convert(leaves, &mut out);
    out
}

fn is_leaf(map: &Map<String, Value>) -> bool {
    map.contains_key("$value") || (map.contains_key("value") && (map.contains_key("type") || !map.get("value").is_some_and(Value::is_object)))
}

fn walk(map: &Map<String, Value>, path: &mut Vec<String>, kind: Option<String>, mode: Mode, file: &str, out: &mut Vec<Leaf>) {
    // A group's `$type` holds for everything under it (DTCG).
    let kind = map.get("$type").and_then(Value::as_str).map(str::to_string).or(kind);
    for (key, value) in map {
        if key.starts_with('$') {
            continue;
        }
        let Value::Object(child) = value else { continue };
        path.push(key.clone());
        if is_leaf(child) {
            let own = child.get("$type").or_else(|| child.get("type")).and_then(Value::as_str).map(str::to_string);
            let raw = child.get("$value").or_else(|| child.get("value")).cloned().unwrap_or(Value::Null);
            // A set or a segment named for a mode decides it; the file's otherwise.
            let leaf_mode = path.iter().find_map(|s| mode_word(s)).unwrap_or(mode);
            out.push(Leaf { path: path.clone(), kind: own.or_else(|| kind.clone()), value: raw, mode: leaf_mode, file: file.to_string() });
        } else {
            walk(child, path, kind.clone(), mode, file, out);
        }
        path.pop();
    }
}

/// The group of the design a token goes to, from its type and, for bare numbers, its name.
fn group_of(kind: Option<&str>, path: &[String], value: &Value) -> Option<&'static str> {
    let name = path.join("/").to_lowercase();
    let named = |words: &[&str]| words.iter().any(|w| name.contains(w));
    let sized = || {
        if named(&["radius", "rounded", "corner"]) {
            Some("radius")
        } else if named(&["spacing", "space", "gap", "padding", "margin", "inset"]) {
            Some("spacing")
        } else {
            Some("size")
        }
    };
    match kind.map(|k| k.to_lowercase()).as_deref() {
        Some("color") => Some("color"),
        Some("borderradius") => Some("radius"),
        Some("spacing") => Some("spacing"),
        Some("sizing" | "fontsize" | "fontsizes") => Some("size"),
        Some("fontfamily" | "fontfamilies") => Some("font"),
        Some("shadow" | "boxshadow") => Some("shadow"),
        Some("dimension" | "number" | "float") => sized(),
        Some(_) => None,
        None => match value {
            Value::String(s) if looks_like_color(s) => Some("color"),
            Value::String(s) if s.trim().ends_with("px") || s.trim().ends_with("rem") => sized(),
            _ => None,
        },
    }
}

fn looks_like_color(s: &str) -> bool {
    let s = s.trim().to_lowercase();
    s.starts_with('#') || s.starts_with("rgb") || s.starts_with("hsl") || s.starts_with("oklch")
}

/// The name it takes in the design: the path without its set, its mode and a leading word that only
/// repeats the group (`color/brand/500` in «color» → `brand-500`).
fn name_of(path: &[String], group: &str) -> String {
    let parts: Vec<&String> = path.iter().filter(|s| mode_word(s).is_none() && !is_set_name(s)).collect();
    let repeats_group = |first: &str| {
        matches!(
            (group, first.to_lowercase().as_str()),
            ("color", "color" | "colors" | "colour" | "colours" | "colores")
                | ("spacing", "spacing" | "space" | "espaciado")
                | ("radius", "radius" | "radii" | "borderradius" | "border-radius")
                | ("size", "size" | "sizes" | "sizing" | "fontsize" | "fontsizes" | "font-size")
                | ("font", "font" | "fonts" | "fontfamily" | "fontfamilies" | "font-family")
                | ("shadow", "shadow" | "shadows" | "boxshadow" | "elevation")
        )
    };
    let parts: Vec<&String> = if parts.len() > 1 && repeats_group(parts[0]) { parts[1..].to_vec() } else { parts };
    let joined = parts.iter().map(|s| s.as_str()).collect::<Vec<_>>().join("-");
    let mut clean = String::new();
    for c in joined.chars() {
        if c.is_ascii_alphanumeric() || c == '_' {
            clean.push(c);
        } else if !clean.ends_with('-') {
            clean.push('-');
        }
    }
    let clean = clean.trim_matches('-').to_string();
    if clean.is_empty() { "token".into() } else { clean }
}

/// Tokens Studio's usual top-level set names, which say nothing about the token.
fn is_set_name(s: &str) -> bool {
    matches!(s.to_lowercase().as_str(), "global" | "core" | "semantic" | "primitives" | "tokens")
}

fn px(n: f64) -> String {
    if n == 0.0 { "0".into() } else if n.fract() == 0.0 { format!("{}px", n as i64) } else { format!("{n}px") }
}

/// A DTCG dimension (`{value, unit}`), a number (px) or a string, as CSS.
fn dimension(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) => n.as_f64().map(px),
        Value::String(s) => {
            let s = s.trim();
            Some(match s.parse::<f64>() {
                Ok(n) => px(n),
                Err(_) => s.to_string(),
            })
        }
        Value::Object(o) => {
            let n = o.get("value")?.as_f64()?;
            let unit = o.get("unit").and_then(Value::as_str).unwrap_or("px");
            Some(if unit == "px" { px(n) } else { format!("{n}{unit}") })
        }
        _ => None,
    }
}

/// A colour as CSS: a string as written, or Figma's DTCG object by its `hex` (or its components).
fn color(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Object(o) => {
            let alpha = o.get("alpha").and_then(Value::as_f64).unwrap_or(1.0);
            if let Some(hex) = o.get("hex").and_then(Value::as_str) {
                if alpha >= 1.0 {
                    return Some(hex.to_lowercase());
                }
                let a = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
                return Some(format!("{}{a:02x}", hex.to_lowercase()));
            }
            let c = o.get("components")?.as_array()?;
            let ch = |i: usize| c.get(i).and_then(Value::as_f64).map(|x| (x * 255.0).round().clamp(0.0, 255.0) as u8);
            let (r, g, b) = (ch(0)?, ch(1)?, ch(2)?);
            Some(if alpha >= 1.0 { format!("#{r:02x}{g:02x}{b:02x}") } else { format!("rgba({r}, {g}, {b}, {alpha})") })
        }
        _ => None,
    }
}

/// One shadow or a list of them, DTCG (`offsetX`…) or Tokens Studio (`x`…), as CSS.
fn shadow(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Array(list) => {
            let parts: Vec<String> = list.iter().filter_map(shadow).collect();
            (!parts.is_empty()).then(|| parts.join(", "))
        }
        Value::Object(o) => {
            let d = |a: &str, b: &str| o.get(a).or_else(|| o.get(b)).and_then(dimension).unwrap_or_else(|| "0".into());
            let inset = o.get("inset").and_then(Value::as_bool).unwrap_or(false) || o.get("type").and_then(Value::as_str) == Some("innerShadow");
            let c = o.get("color").and_then(color).unwrap_or_else(|| "rgba(0, 0, 0, 0.2)".into());
            Some(format!("{}{} {} {} {} {c}", if inset { "inset " } else { "" }, d("offsetX", "x"), d("offsetY", "y"), d("blur", "blur"), d("spread", "spread")))
        }
        _ => None,
    }
}

/// `{a.b.c}` → `a.b.c`.
fn alias(v: &Value) -> Option<String> {
    let s = v.as_str()?.trim();
    s.strip_prefix('{')?.strip_suffix('}').map(|x| x.trim().to_string()).filter(|x| !x.is_empty() && !x.contains(['{', '}']))
}

fn convert(leaves: Vec<Leaf>, out: &mut FileTokens) {
    // Every leaf by its dotted path — with and without a leading set or mode, as an alias may name
    // either — so an alias can be found.
    let mut by_path: BTreeMap<String, usize> = BTreeMap::new();
    for (i, l) in leaves.iter().enumerate() {
        by_path.entry(l.path.join(".")).or_insert(i);
        let bare: Vec<&str> = l.path.iter().filter(|s| mode_word(s).is_none() && !is_set_name(s)).map(String::as_str).collect();
        by_path.entry(bare.join(".")).or_insert(i);
        if l.path.len() > 1 {
            by_path.entry(l.path[1..].join(".")).or_insert(i);
        }
    }
    // Where each leaf lands, when it lands anywhere.
    let placed: Vec<Option<(&'static str, String)>> = leaves
        .iter()
        .map(|l| {
            let mut probe = l;
            let mut hops = 0;
            while let Some(target) = alias(&probe.value).and_then(|a| by_path.get(&a)) {
                probe = &leaves[*target];
                hops += 1;
                if hops > 8 {
                    break;
                }
            }
            let kind = l.kind.as_deref().or(probe.kind.as_deref());
            group_of(kind, &l.path, &probe.value).map(|g| (g, name_of(&l.path, g)))
        })
        .collect();

    let mut skipped: BTreeMap<String, usize> = BTreeMap::new();
    let mut unresolved = 0usize;
    let mut found: BTreeMap<(String, String), Found> = BTreeMap::new();
    for (i, leaf) in leaves.iter().enumerate() {
        let Some((group, name)) = placed[i].clone() else {
            *skipped.entry(leaf.kind.clone().unwrap_or_else(|| "sin tipo".into())).or_default() += 1;
            continue;
        };
        // An alias to a token that comes in too stays a reference; otherwise its value.
        let value = match alias(&leaf.value) {
            Some(a) => match by_path.get(&a) {
                Some(&t) => match &placed[t] {
                    Some((g, n)) if t != i => Some(format!("{{{g}.{n}}}")),
                    _ => None,
                },
                None => {
                    unresolved += 1;
                    continue;
                }
            },
            None => match group {
                "color" => color(&leaf.value),
                "shadow" => shadow(&leaf.value),
                "font" => match &leaf.value {
                    Value::Array(list) => Some(list.iter().filter_map(Value::as_str).map(|f| if f.contains(' ') { format!("\"{f}\"") } else { f.to_string() }).collect::<Vec<_>>().join(", ")),
                    v => v.as_str().map(str::to_string),
                },
                _ => dimension(&leaf.value),
            },
        };
        let Some(value) = value.filter(|v| !v.is_empty()) else {
            *skipped.entry(leaf.kind.clone().unwrap_or_else(|| "sin tipo".into())).or_default() += 1;
            continue;
        };
        let source = format!("{} · {}", leaf.file, leaf.path.join("."));
        let entry = found.entry((group.to_string(), name.clone())).or_insert_with(|| Found { group: group.into(), name, value: String::new(), dark: None, source: source.clone() });
        match leaf.mode {
            Mode::Light if entry.value.is_empty() => entry.value = value,
            Mode::Light => {}
            Mode::Dark => entry.dark = Some(value),
        }
    }
    for f in found.values_mut() {
        // Only a dark value: it is the value.
        if f.value.is_empty() {
            f.value = f.dark.take().unwrap_or_default();
        }
        if f.dark.as_deref() == Some(f.value.as_str()) {
            f.dark = None;
        }
    }
    out.tokens = found.into_values().collect();
    for (kind, count) in skipped {
        out.notes.push(format!("{count} de tipo «{kind}» no tienen lugar en un diseño y quedaron fuera"));
    }
    if unresolved > 0 {
        out.notes.push(format!("{unresolved} remiten a tokens que no están en estos archivos"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(name: &str, json: &str) -> FileTokens {
        read(&[(name.to_string(), json.to_string())])
    }

    fn get<'a>(r: &'a FileTokens, group: &str, name: &str) -> &'a Found {
        r.tokens.iter().find(|t| t.group == group && t.name == name).unwrap_or_else(|| panic!("{group}.{name} in {:?}", r.tokens))
    }

    #[test]
    fn reads_the_w3c_format_with_inherited_types_and_aliases() {
        let r = one(
            "tokens.json",
            r##"{
              "color": { "$type": "color",
                "brand": { "500": { "$value": "#15803D" } },
                "primary": { "$value": "{color.brand.500}" } },
              "spacing": { "$type": "dimension", "md": { "$value": { "value": 16, "unit": "px" } } },
              "radius": { "card": { "$type": "dimension", "$value": "12px" } },
              "motion": { "fast": { "$type": "duration", "$value": "100ms" } }
            }"##,
        );
        assert_eq!(get(&r, "color", "brand-500").value, "#15803D");
        assert_eq!(get(&r, "color", "primary").value, "{color.brand-500}");
        assert_eq!(get(&r, "spacing", "md").value, "16px");
        assert_eq!(get(&r, "radius", "card").value, "12px");
        assert!(r.notes.iter().any(|n| n.contains("duration")), "{:?}", r.notes);
    }

    #[test]
    fn reads_figmas_export_one_file_per_mode() {
        let light = r##"{ "bg": { "$type": "color", "$value": { "colorSpace": "srgb", "components": [1, 1, 1], "alpha": 1, "hex": "#FFFFFF" } },
                         "gap": { "$type": "number", "$value": 8 } }"##;
        let dark = r##"{ "bg": { "$type": "color", "$value": { "colorSpace": "srgb", "components": [0.05, 0.05, 0.07], "alpha": 1 } } }"##;
        let r = read(&[("Light.tokens.json".into(), light.into()), ("Dark.tokens.json".into(), dark.into())]);
        let bg = get(&r, "color", "bg");
        assert_eq!(bg.value, "#ffffff");
        assert_eq!(bg.dark.as_deref(), Some("#0d0d12"));
        assert_eq!(get(&r, "spacing", "gap").value, "8px");
    }

    #[test]
    fn reads_tokens_studio_sets_and_modes() {
        let r = one(
            "tokens.json",
            r##"{
              "global": { "colors": { "green": { "value": "#16a34a", "type": "color" } },
                          "borderRadius": { "md": { "value": "8", "type": "borderRadius" } },
                          "fontFamilies": { "body": { "value": "Inter", "type": "fontFamilies" } },
                          "shadow": { "card": { "value": { "x": "0", "y": "2", "blur": "8", "spread": "0", "color": "#00000033", "type": "dropShadow" }, "type": "boxShadow" } } },
              "light": { "surface": { "value": "#ffffff", "type": "color" } },
              "dark": { "surface": { "value": "#111111", "type": "color" } },
              "$themes": [], "$metadata": { "tokenSetOrder": ["global", "light", "dark"] }
            }"##,
        );
        assert_eq!(get(&r, "color", "green").value, "#16a34a");
        assert_eq!(get(&r, "radius", "md").value, "8px");
        assert_eq!(get(&r, "font", "body").value, "Inter");
        assert_eq!(get(&r, "shadow", "card").value, "0 2px 8px 0 #00000033");
        let surface = get(&r, "color", "surface");
        assert_eq!((surface.value.as_str(), surface.dark.as_deref()), ("#ffffff", Some("#111111")));
    }

    #[test]
    fn a_token_named_dark_is_its_own_token() {
        let r = one("t.json", r##"{ "color": { "$type": "color", "primary": { "$value": "#111" }, "primary-dark": { "$value": "#000" }, "Modo oscuro": { "primary": { "$value": "#eee" } } } }"##);
        let p = get(&r, "color", "primary");
        assert_eq!((p.value.as_str(), p.dark.as_deref()), ("#111", Some("#eee")));
        assert_eq!(get(&r, "color", "primary-dark").value, "#000");
    }

    #[test]
    fn says_what_it_could_not_read() {
        let r = read(&[("roto.json".into(), "{ nope".into()), ("vacio.json".into(), "{\"a\": 1}".into())]);
        assert!(r.tokens.is_empty());
        assert_eq!(r.notes.len(), 2, "{:?}", r.notes);
    }
}
