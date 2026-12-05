//! The composition half of «Revisión» that the tree can tell without drawing it: spacing off the
//! scale, colours written as loose values instead of tokens, too many radii, and typefaces nobody
//! will see. What only the drawn screen shows (text that does not fit, overlaps, a flat type
//! scale) is `src/lib/design/layoutCheck.ts`. Same findings as `a11y`, so both go together.

use std::collections::BTreeSet;

use serde_json::Value;

use super::a11y::Finding;
use super::doc::{DesignDoc, Node};
use super::fonts;

const GENERIC: [&str; 8] = ["serif", "sans-serif", "monospace", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "cursive"];

fn finding(severity: &str, rule: &str, screen: &str, node: Option<&str>, message: String) -> Finding {
    Finding { severity: severity.into(), rule: rule.into(), screen: screen.into(), node: node.map(str::to_string), message }
}

/// A font stack that names a family the design cannot load, before any it can.
fn unseen_family(stack: &str) -> Option<String> {
    // Only the first family decides what is seen; a token or a variable is resolved elsewhere.
    let f = stack.split(',').next()?.trim().trim_matches(|c| c == '"' || c == '\'');
    if f.is_empty() || f.starts_with('{') || f.starts_with("var(") || !fonts::families_in(f).is_empty() || GENERIC.contains(&f) {
        return None;
    }
    // A system face (Georgia, Helvetica…) shows only where it is installed: say so.
    Some(f.to_string())
}

pub fn review(doc: &DesignDoc, screen: Option<&str>) -> Vec<Finding> {
    let mut out = Vec::new();
    for (name, t) in doc.tokens.get("font").into_iter().flatten() {
        if let Some(f) = t.value.as_str().and_then(unseen_family) {
            out.push(finding("warning", "font", "", None, format!("El token font.{name} usa «{f}», que no está en las fuentes disponibles: se verá con la del sistema.")));
        }
    }
    for s in doc.screens().filter(|s| screen.is_none_or(|id| s.id == id)) {
        let mut radii = BTreeSet::new();
        let mut loose_colors = 0usize;
        let mut first_loose: Option<String> = None;
        s.root.walk(&mut |n: &Node| {
            for key in ["gap", "padding"] {
                if let Some(Value::Number(v)) = n.layout.get(key) {
                    if v.as_f64().is_some_and(|x| x != 0.0 && (x % 4.0).abs() > f64::EPSILON) {
                        out.push(finding("info", "spacing", &s.id, Some(&n.id), format!("{key} de {v}px fuera del ritmo de 4: usa un token de espaciado.")));
                    }
                }
            }
            for key in ["background", "color", "borderColor"] {
                if n.style.get(key).and_then(Value::as_str).is_some_and(|v| v.trim_start().starts_with('#') || v.trim_start().starts_with("rgb")) {
                    loose_colors += 1;
                    first_loose.get_or_insert_with(|| n.id.clone());
                }
            }
            if let Some(r) = n.style.get("borderRadius").filter(|v| !v.is_null()) {
                radii.insert(r.to_string());
            }
            if let Some(f) = n.style.get("fontFamily").and_then(Value::as_str).and_then(unseen_family) {
                out.push(finding("warning", "font", &s.id, Some(&n.id), format!("«{f}» no está en las fuentes disponibles: se verá con la del sistema.")));
            }
        });
        if loose_colors >= 3 {
            out.push(finding("info", "color-token", &s.id, first_loose.as_deref(), format!("{loose_colors} colores escritos sueltos en vez de tokens: el modo oscuro y los cambios de marca no los alcanzan.")));
        }
        if radii.len() > 4 {
            out.push(finding("info", "radius", &s.id, None, format!("{} radios distintos: una geometría coherente usa dos o tres.", radii.len())));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::doc::Op;
    use serde_json::json;

    #[test]
    fn it_points_at_what_the_tree_gets_wrong() {
        let mut d = DesignDoc::starter("Prueba");
        let root = d.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "set_token", "group": "font", "name": "display", "value": "Gotham, sans-serif" },
            { "op": "add_node", "parent": root, "node": { "id": "a", "type": "frame", "layout": { "gap": 10 }, "style": { "background": "#fff", "color": "#111" } } },
            { "op": "add_node", "parent": root, "node": { "id": "b", "type": "text", "props": { "text": "x" }, "style": { "color": "#333", "fontFamily": "\"Fraunces\", serif" } } },
        ]))
        .unwrap();
        assert!(d.apply(&ops).iter().all(|o| o.ok));
        let rules: Vec<String> = review(&d, None).into_iter().map(|f| format!("{}:{}", f.rule, f.node.unwrap_or_default())).collect();
        assert!(rules.contains(&"font:".to_string()), "{rules:?}");
        assert!(rules.contains(&"spacing:a".to_string()), "{rules:?}");
        assert!(rules.contains(&"color-token:a".to_string()), "{rules:?}");
        assert!(!rules.iter().any(|r| r == "font:b"), "Fraunces se carga: {rules:?}");
    }
}
