//! An accessibility review that needs no model: WCAG 2.1 AA contrast in both modes, touch targets,
//! small text, inputs without a label, images without alt text, icon-only buttons and screens
//! without a heading. A value it cannot measure (a gradient, a color it does not parse) is left
//! out, not guessed.

use serde::Serialize;
use serde_json::{Map, Value};

use super::doc::{resolve, DesignDoc, Node};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    /// error (fails AA), warning or info.
    pub severity: String,
    pub rule: String,
    pub screen: String,
    pub node: Option<String>,
    pub message: String,
}

/// The review of every screen (or one, when `screen` is set).
pub fn review(doc: &DesignDoc, screen: Option<&str>) -> Vec<Finding> {
    let mut out = Vec::new();
    for s in doc.screens().filter(|s| screen.map_or(true, |id| s.id == id)) {
        let mut ctx = Walk { doc, screen: &s.id, out: &mut out, headings: 0 };
        for dark in [false, true] {
            ctx.node(&s.root, &Inherited::default(), dark);
        }
        if ctx.headings == 0 {
            out.push(Finding {
                severity: "info".into(),
                rule: "heading".into(),
                screen: s.id.clone(),
                node: None,
                message: format!("«{}» no tiene un título (h1): ayuda a lectores de pantalla a orientarse", s.name),
            });
        }
    }
    out.dedup();
    out
}

#[derive(Clone, Default)]
struct Inherited {
    color: Option<Value>,
    background: Option<Value>,
    font_size: Option<Value>,
    font_weight: Option<Value>,
}

struct Walk<'a> {
    doc: &'a DesignDoc,
    screen: &'a str,
    out: &'a mut Vec<Finding>,
    headings: usize,
}

impl Walk<'_> {
    fn push(&mut self, severity: &str, rule: &str, node: &Node, message: String) {
        self.out.push(Finding { severity: severity.into(), rule: rule.into(), screen: self.screen.into(), node: Some(node.id.clone()), message });
    }

    fn label(n: &Node) -> String {
        n.name.clone().or_else(|| n.text().map(|t| t.chars().take(30).collect())).unwrap_or_else(|| n.id.clone())
    }

    fn node(&mut self, n: &Node, parent: &Inherited, dark: bool) {
        let mut here = parent.clone();
        let style = &n.style;
        let set = |slot: &mut Option<Value>, key: &str, style: &Map<String, Value>| {
            if let Some(v) = style.get(key).filter(|v| !v.is_null()) {
                *slot = Some(v.clone());
            }
        };
        set(&mut here.color, "color", style);
        set(&mut here.font_size, "fontSize", style);
        set(&mut here.font_weight, "fontWeight", style);
        if let Some(bg) = style.get("background").or_else(|| style.get("backgroundColor")) {
            here.background = Some(bg.clone());
        }
        let mode = if dark { "oscuro" } else { "claro" };
        let tag = n.props.get("as").and_then(Value::as_str).unwrap_or_default();

        if !dark {
            if matches!(tag, "h1") {
                self.headings += 1;
            }
            match n.kind.as_str() {
                "image" if n.props.get("alt").and_then(Value::as_str).map_or(true, |a| a.trim().is_empty()) => {
                    self.push("error", "alt", n, format!("La imagen «{}» no tiene texto alternativo", Self::label(n)));
                }
                "input" => {
                    let labelled = n.props.get("label").and_then(Value::as_str).is_some_and(|l| !l.trim().is_empty())
                        || n.name.as_deref().is_some_and(|l| !l.trim().is_empty());
                    if !labelled {
                        self.push("error", "label", n, "Un campo no tiene etiqueta; el placeholder no la reemplaza".into());
                    }
                }
                _ => {}
            }
            let interactive = matches!(tag, "button" | "a") || !n.interactions.is_empty() || n.kind == "input";
            if interactive {
                for key in ["width", "height"] {
                    if let Some(px) = n.layout.get(key).and_then(|v| px(self.doc, v)) {
                        if px < 44.0 {
                            self.push("warning", "target", n, format!("«{}» mide {px}px de {}; un objetivo táctil necesita 44px", Self::label(n), if key == "width" { "ancho" } else { "alto" }));
                        }
                    }
                }
                if n.kind == "frame" && n.name.is_none() && !n.children.is_empty() && n.children.iter().all(|c| c.kind == "icon" || c.kind == "vector") {
                    self.push("error", "name", n, "Un botón solo con ícono necesita un nombre (aria-label)".into());
                }
            }
        }

        if n.kind == "text" {
            let size = here.font_size.as_ref().and_then(|v| px(self.doc, v)).unwrap_or(16.0);
            if !dark && size < 12.0 {
                self.push("warning", "size", n, format!("«{}» tiene {size}px; bajo 12px cuesta leer", Self::label(n)));
            }
            let bold = here.font_weight.as_ref().and_then(|v| resolve(self.doc, v, dark)).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).unwrap_or(400.0) >= 700.0;
            let large = size >= 24.0 || (bold && size >= 18.66);
            let fg = here.color.as_ref().and_then(|v| resolve(self.doc, v, dark)).and_then(|v| v.as_str()).and_then(parse_color);
            let bg = here.background.as_ref().and_then(|v| resolve(self.doc, v, dark)).and_then(|v| v.as_str()).and_then(parse_color);
            if let (Some(fg), Some(bg)) = (fg, bg) {
                let fg = blend(fg, bg);
                let ratio = contrast(fg, bg);
                let needed = if large { 3.0 } else { 4.5 };
                if ratio < needed {
                    self.push(
                        "error",
                        "contrast",
                        n,
                        format!("«{}» tiene contraste {:.2}:1 en modo {mode}; AA pide {needed}:1", Self::label(n), ratio),
                    );
                }
            }
        }
        for c in &n.children {
            self.node(c, &here, dark);
        }
    }
}

fn px(doc: &DesignDoc, v: &Value) -> Option<f64> {
    let v = resolve(doc, v, false)?;
    if let Some(n) = v.as_f64() {
        return Some(n);
    }
    let s = v.as_str()?.trim();
    if let Some(n) = s.strip_suffix("px") {
        return n.trim().parse().ok();
    }
    if let Some(n) = s.strip_suffix("rem") {
        return n.trim().parse::<f64>().ok().map(|r| r * 16.0);
    }
    None
}

type Rgba = (f64, f64, f64, f64);

/// `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()`, and a few names.
pub fn parse_color(s: &str) -> Option<Rgba> {
    let s = s.trim().to_lowercase();
    match s.as_str() {
        "white" => return Some((255.0, 255.0, 255.0, 1.0)),
        "black" => return Some((0.0, 0.0, 0.0, 1.0)),
        "transparent" => return Some((0.0, 0.0, 0.0, 0.0)),
        _ => {}
    }
    if let Some(hex) = s.strip_prefix('#') {
        let h = |i: usize, n: usize| u8::from_str_radix(&hex[i..i + n], 16).ok().map(|v| if n == 1 { (v * 17) as f64 } else { v as f64 });
        return match hex.len() {
            3 => Some((h(0, 1)?, h(1, 1)?, h(2, 1)?, 1.0)),
            4 => Some((h(0, 1)?, h(1, 1)?, h(2, 1)?, h(3, 1)? / 255.0)),
            6 => Some((h(0, 2)?, h(2, 2)?, h(4, 2)?, 1.0)),
            8 => Some((h(0, 2)?, h(2, 2)?, h(4, 2)?, h(6, 2)? / 255.0)),
            _ => None,
        };
    }
    let inner = s.strip_prefix("rgba(").or_else(|| s.strip_prefix("rgb("))?.strip_suffix(')')?;
    let parts: Vec<f64> = inner
        .split(|c| c == ',' || c == '/' || c == ' ')
        .filter(|p| !p.is_empty())
        .map(|p| if let Some(pc) = p.strip_suffix('%') { pc.parse::<f64>().map(|v| v / 100.0) } else { p.parse() })
        .collect::<Result<_, _>>()
        .ok()?;
    match parts.as_slice() {
        [r, g, b] => Some((*r, *g, *b, 1.0)),
        [r, g, b, a] => Some((*r, *g, *b, *a)),
        _ => None,
    }
}

fn blend(fg: Rgba, bg: Rgba) -> Rgba {
    let a = fg.3;
    (fg.0 * a + bg.0 * (1.0 - a), fg.1 * a + bg.1 * (1.0 - a), fg.2 * a + bg.2 * (1.0 - a), 1.0)
}

fn luminance(c: Rgba) -> f64 {
    let ch = |v: f64| {
        let v = v / 255.0;
        if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    0.2126 * ch(c.0) + 0.7152 * ch(c.1) + 0.0722 * ch(c.2)
}

pub fn contrast(a: Rgba, b: Rgba) -> f64 {
    let (x, y) = (luminance(a), luminance(b));
    let (hi, lo) = if x > y { (x, y) } else { (y, x) };
    (hi + 0.05) / (lo + 0.05)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::doc::Op;
    use serde_json::json;

    #[test]
    fn contrast_matches_wcag() {
        let w = parse_color("#fff").unwrap();
        let b = parse_color("rgb(0, 0, 0)").unwrap();
        assert!((contrast(w, b) - 21.0).abs() < 0.01);
        let grey = parse_color("#777777").unwrap();
        assert!((contrast(grey, w) - 4.48).abs() < 0.01);
    }

    #[test]
    fn a_screen_is_reviewed_in_both_modes() {
        let mut d = DesignDoc::starter("Login");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "set_token", "group": "color", "name": "faint", "value": "#555555", "dark": "#333333" },
            { "op": "add_node", "parent": root, "node": { "id": "t", "type": "text", "props": { "text": "Hola", "as": "h1" }, "style": { "color": "{color.faint}" } } },
            { "op": "add_node", "parent": root, "node": { "id": "big", "type": "text", "props": { "text": "Grande" }, "style": { "color": "#949494", "fontSize": 28 } } },
            { "op": "add_node", "parent": root, "node": { "id": "tiny", "type": "text", "props": { "text": "letra chica" }, "style": { "fontSize": "10px" } } },
            { "op": "add_node", "parent": root, "node": { "id": "img", "type": "image", "props": { "src": "a.png" } } },
            { "op": "add_node", "parent": root, "node": { "id": "in", "type": "input", "props": { "placeholder": "Correo" } } },
            { "op": "add_node", "parent": root, "node": { "id": "ib", "type": "frame", "props": { "as": "button" }, "layout": { "width": 32, "height": 32 }, "children": [{ "type": "icon", "props": { "icon": "x" } }] } },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let f = review(&d, None);
        let has = |rule: &str, node: &str| f.iter().any(|x| x.rule == rule && x.node.as_deref() == Some(node));
        // #555 on white passes; #333 on the dark background fails, and only in the dark mode.
        let contrast_t: Vec<_> = f.iter().filter(|x| x.rule == "contrast" && x.node.as_deref() == Some("t")).collect();
        assert_eq!(contrast_t.len(), 1, "{f:?}");
        assert!(contrast_t[0].message.contains("oscuro"));
        // Large text needs 3:1: #949494 on white is about 3.03.
        assert!(!f.iter().any(|x| x.rule == "contrast" && x.node.as_deref() == Some("big") && x.message.contains("claro")), "{f:?}");
        assert!(has("size", "tiny"));
        assert!(has("alt", "img"));
        assert!(has("label", "in"));
        assert!(has("target", "ib") && has("name", "ib"));
        assert!(!f.iter().any(|x| x.rule == "heading"));
    }
}
