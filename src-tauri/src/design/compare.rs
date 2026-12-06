//! A designed screen against the page that was built from it.
//!
//! Both are drawn in the same headless browser at the same width and measured by the same script
//! (`pageProfile` in `src/lib/design/pageProfile.ts`): the text that is on the page and how it is
//! set, the colours and how often each is used, the typefaces, the corner radii, the controls and
//! their sizes. [`compare`] reads one profile against the other and says where the built page
//! departs from the design, on the scale every check in the app is read on.
//!
//! It is geometry and arithmetic — no model, no pixel diff. A pixel diff of a design against a
//! real page is noise from the first antialiased glyph; what a person wants to know is «the button
//! is 32px tall and the design says 40», and that is a measure. What only eyes can tell — a wrong
//! icon, a photograph cropped badly — is the model's half, asked separately over the two pictures.
//!
//! Elements are paired by what they say: a heading that reads «Pedidos» in the design is the
//! heading that reads «Pedidos» on the page. A page whose text barely matches is told apart from a
//! page that departs in details — it is probably another screen, and listing forty missing texts
//! would bury that.

use std::collections::HashMap;

use serde::Deserialize;

use crate::quality::model::{Finding, Severity};

/// One piece of text on the page, and how it is set.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct TextRun {
    pub text: String,
    pub size: f64,
    pub weight: f64,
    pub color: String,
    pub font: String,
}

/// A button, a link or a field.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Control {
    pub text: String,
    pub kind: String,
    pub w: f64,
    pub h: f64,
    pub radius: f64,
    pub fill: String,
    pub color: String,
}

/// What `pageProfile` measured on a drawn page. Every map is `value → how many times it is used`.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Profile {
    pub width: f64,
    pub height: f64,
    pub scroll_width: f64,
    pub background: String,
    pub colors: HashMap<String, u32>,
    pub fills: HashMap<String, u32>,
    pub fonts: HashMap<String, u32>,
    pub sizes: HashMap<String, u32>,
    pub radii: HashMap<String, u32>,
    pub texts: Vec<TextRun>,
    pub controls: Vec<Control>,
}

/// How many findings of one kind are listed before the rest are counted in one line.
const PER_KIND: usize = 8;
/// Two colours closer than this (Euclidean, in sRGB bytes) read as the same colour.
const SAME_COLOR: f64 = 26.0;
/// Below this share of the design's texts found on the page, it is taken for another screen.
const SAME_SCREEN: f64 = 0.3;

fn rgb(hex: &str) -> Option<(f64, f64, f64)> {
    let h = hex.trim().trim_start_matches('#');
    if h.len() < 6 {
        return None;
    }
    let part = |i: usize| u8::from_str_radix(h.get(i..i + 2)?, 16).ok().map(f64::from);
    Some((part(0)?, part(2)?, part(4)?))
}

/// How far apart two colours are; `None` when either is not a colour (transparent, a gradient).
fn distance(a: &str, b: &str) -> Option<f64> {
    let (a, b) = (rgb(a)?, rgb(b)?);
    Some(((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2) + (a.2 - b.2).powi(2)).sqrt())
}

fn differs(a: &str, b: &str) -> bool {
    distance(a, b).is_some_and(|d| d > SAME_COLOR)
}

/// The colour of `palette` nearest to `color`, and how far it is.
fn nearest<'a>(color: &str, palette: impl Iterator<Item = &'a String>) -> Option<(&'a String, f64)> {
    palette.filter_map(|p| distance(color, p).map(|d| (p, d))).min_by(|a, b| a.1.total_cmp(&b.1))
}

/// Text as it is compared: case and spacing do not make two labels different.
fn norm(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn clip(text: &str) -> String {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.chars().count() > 48 {
        format!("{}…", text.chars().take(47).collect::<String>())
    } else {
        text
    }
}

/// The most used key of a usage map; ties go to the smaller key, so the answer does not depend on
/// the map's order.
fn dominant(map: &HashMap<String, u32>) -> Option<&String> {
    map.iter().max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0))).map(|(k, _)| k)
}

fn px(value: f64) -> String {
    if (value - value.round()).abs() < 0.05 {
        format!("{}px", value.round() as i64)
    } else {
        format!("{value:.1}px")
    }
}

/// Pushes at most [`PER_KIND`] of `found`, then one line for the rest.
fn capped(out: &mut Vec<Finding>, mut found: Vec<Finding>, rule: &str, more: impl Fn(usize) -> String) {
    let extra = found.len().saturating_sub(PER_KIND);
    found.truncate(PER_KIND);
    out.extend(found);
    if extra > 0 {
        out.push(Finding::new(Severity::Info, more(extra)).rule(rule));
    }
}

/// Where the built page departs from the design, worst first within each kind. `screen` names the
/// designed screen in each finding's place.
pub fn compare(design: &Profile, built: &Profile, screen: &str) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();
    let at = |finding: Finding| finding.at(screen, None);

    // ---- The page itself
    if built.scroll_width > built.width + 1.0 {
        out.push(at(Finding::new(Severity::High, "La página construida se desborda a lo ancho")
            .rule("page.overflow")
            .detail(format!("Su contenido mide {} en una ventana de {}.", px(built.scroll_width), px(built.width)))
            .fix("Busca el elemento más ancho que la ventana: un ancho fijo, un texto que no parte o un margen negativo.")));
    }
    if differs(&design.background, &built.background) {
        out.push(at(Finding::new(Severity::Medium, format!("Fondo de la página: {} en el diseño, {} construido", design.background, built.background)).rule("page.background")));
    }

    // ---- Texts, paired by what they say
    let mut pool: HashMap<String, Vec<&TextRun>> = HashMap::new();
    for run in &built.texts {
        pool.entry(norm(&run.text)).or_default().push(run);
    }
    let wanted: Vec<&TextRun> = design.texts.iter().filter(|run| norm(&run.text).chars().count() >= 2).collect();
    let mut pairs: Vec<(&TextRun, &TextRun)> = Vec::new();
    let mut missing: Vec<&TextRun> = Vec::new();
    for run in &wanted {
        match pool.get_mut(&norm(&run.text)).filter(|found| !found.is_empty()) {
            Some(found) => pairs.push((*run, found.remove(0))),
            None => missing.push(*run),
        }
    }
    let same_screen = wanted.is_empty() || pairs.len() as f64 / wanted.len() as f64 >= SAME_SCREEN;
    if !same_screen {
        out.push(at(Finding::new(Severity::High, format!("La página no parece ser esta pantalla: coinciden {} de {} textos", pairs.len(), wanted.len()))
            .rule("page.other")
            .detail("Se comparan igual los colores, la tipografía y los tamaños, pero no texto por texto.")
            .fix("Revisa la dirección: puede faltar una ruta, un inicio de sesión o datos de ejemplo.")));
    } else {
        capped(
            &mut out,
            missing.iter().map(|run| at(Finding::new(Severity::Medium, format!("Falta el texto «{}»", clip(&run.text))).rule("text.missing"))).collect(),
            "text.missing",
            |n| format!("Y {n} textos más del diseño que no están en la página"),
        );
        let mut sizes = Vec::new();
        let mut colors = Vec::new();
        let mut weights = Vec::new();
        for (want, got) in &pairs {
            let label = clip(&want.text);
            let gap = (want.size - got.size).abs();
            if gap >= 2.0 || (want.size > 0.0 && gap / want.size > 0.12) {
                sizes.push(at(Finding::new(Severity::Medium, format!("«{label}»: {} en el diseño, {} construido", px(want.size), px(got.size))).rule("text.size")));
            }
            if differs(&want.color, &got.color) {
                colors.push(at(Finding::new(Severity::Medium, format!("«{label}»: color {} en el diseño, {} construido", want.color, got.color)).rule("text.color")));
            }
            if (want.weight - got.weight).abs() >= 200.0 {
                weights.push(at(Finding::new(Severity::Low, format!("«{label}»: peso {} en el diseño, {} construido", want.weight.round() as i64, got.weight.round() as i64)).rule("text.weight")));
            }
        }
        capped(&mut out, sizes, "text.size", |n| format!("Y {n} textos más con otro tamaño"));
        capped(&mut out, colors, "text.color", |n| format!("Y {n} textos más con otro color"));
        capped(&mut out, weights, "text.weight", |n| format!("Y {n} textos más con otro peso"));
    }

    // ---- Typeface
    if let (Some(want), Some(got)) = (dominant(&design.fonts), dominant(&built.fonts)) {
        if want != got {
            out.push(at(Finding::new(Severity::High, format!("Tipografía distinta: {want} en el diseño, {got} construido"))
                .rule("font.family")
                .fix("Carga la tipografía del diseño en la página, o cambia el token de fuente si el diseño ya no la usa.")));
        }
    }

    // ---- Type scale: sizes the page uses that the design does not have
    let scale: Vec<f64> = design.sizes.keys().filter_map(|k| k.parse().ok()).collect();
    if !scale.is_empty() {
        let mut off: Vec<(f64, u32)> = built
            .sizes
            .iter()
            .filter_map(|(size, count)| size.parse::<f64>().ok().map(|size| (size, *count)))
            // Half a pixel is rounding; a whole one is another size.
            .filter(|(size, count)| *count >= 3 && !scale.iter().any(|s| (s - size).abs() <= 0.5))
            .collect();
        off.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.total_cmp(&b.0)));
        capped(
            &mut out,
            off.iter().map(|(size, count)| at(Finding::new(Severity::Low, format!("Tamaño de texto fuera de la escala: {} ({count} textos)", px(*size))).rule("font.scale"))).collect(),
            "font.scale",
            |n| format!("Y {n} tamaños más fuera de la escala"),
        );
    }

    // ---- Palette: colours the page uses that the design does not, and the reverse
    let palette: Vec<&String> = design.colors.keys().chain(design.fills.keys()).collect();
    if !palette.is_empty() {
        let mut used: HashMap<&String, u32> = HashMap::new();
        for (color, count) in built.colors.iter().chain(built.fills.iter()) {
            *used.entry(color).or_default() += count;
        }
        let mut foreign: Vec<(&String, u32, Option<(&String, f64)>)> = used
            .iter()
            .filter(|(_, count)| **count >= 3)
            .map(|(color, count)| (*color, *count, nearest(color, palette.iter().copied())))
            .filter(|(_, _, near)| near.is_some_and(|(_, d)| d > SAME_COLOR))
            .collect();
        foreign.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        capped(
            &mut out,
            foreign
                .iter()
                .map(|(color, count, near)| {
                    let finding = Finding::new(Severity::Low, format!("Color fuera de la paleta: {color} ({count} usos)")).rule("color.foreign");
                    at(match near {
                        Some((close, _)) => finding.detail(format!("El más cercano del diseño es {close}.")),
                        None => finding,
                    })
                })
                .collect(),
            "color.foreign",
            |n| format!("Y {n} colores más fuera de la paleta"),
        );
        let built_palette: Vec<&String> = built.colors.keys().chain(built.fills.keys()).collect();
        let mut unused: Vec<(&String, u32)> = design
            .colors
            .iter()
            .chain(design.fills.iter())
            .filter(|(_, count)| **count >= 2)
            .filter(|(color, _)| nearest(color, built_palette.iter().copied()).is_none_or(|(_, d)| d > SAME_COLOR))
            .map(|(color, count)| (color, *count))
            .collect();
        unused.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        unused.dedup_by(|a, b| a.0 == b.0);
        capped(
            &mut out,
            unused.iter().map(|(color, _)| at(Finding::new(Severity::Low, format!("Color del diseño que no aparece en la página: {color}")).rule("color.unused"))).collect(),
            "color.unused",
            |n| format!("Y {n} colores más del diseño que no aparecen"),
        );
    }

    // ---- Corners
    if let (Some(want), Some(got)) = (dominant(&design.radii).and_then(|r| r.parse::<f64>().ok()), dominant(&built.radii).and_then(|r| r.parse::<f64>().ok())) {
        if (want - got).abs() >= 3.0 {
            out.push(at(Finding::new(Severity::Low, format!("Esquinas: {} en el diseño, {} construido", px(want), px(got))).rule("shape.radius")));
        }
    }

    // ---- Controls, paired by their label
    if same_screen {
        let mut controls: HashMap<String, Vec<&Control>> = HashMap::new();
        for control in &built.controls {
            controls.entry(norm(&control.text)).or_default().push(control);
        }
        let mut found = Vec::new();
        for want in design.controls.iter().filter(|c| !norm(&c.text).is_empty()) {
            let Some(got) = controls.get_mut(&norm(&want.text)).filter(|c| !c.is_empty()).map(|c| c.remove(0)) else { continue };
            let label = clip(&want.text);
            if (want.h - got.h).abs() >= 4.0 {
                found.push(at(Finding::new(Severity::Medium, format!("Control «{label}»: {} de alto en el diseño, {} construido", px(want.h), px(got.h))).rule("control.height")));
            }
            if differs(&want.fill, &got.fill) {
                found.push(at(Finding::new(Severity::Medium, format!("Control «{label}»: fondo {} en el diseño, {} construido", want.fill, got.fill)).rule("control.fill")));
            }
            if (want.radius - got.radius).abs() >= 3.0 {
                found.push(at(Finding::new(Severity::Low, format!("Control «{label}»: esquinas de {} en el diseño, {} construido", px(want.radius), px(got.radius))).rule("control.radius")));
            }
        }
        capped(&mut out, found, "control", |n| format!("Y {n} diferencias más en controles"));
    }

    out.sort_by_key(|finding| finding.severity);
    out
}

/// One line for the run: how many differences, or that what was measured matches.
pub fn summary(findings: &[Finding], url: &str) -> String {
    let real = findings.iter().filter(|f| f.severity != Severity::Info).count();
    let place = url::Url::parse(url).ok().map(|u| format!("{}{}", u.host_str().unwrap_or_default(), u.path())).unwrap_or_else(|| url.to_string());
    format!("{place} · {real}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn usage(pairs: &[(&str, u32)]) -> HashMap<String, u32> {
        pairs.iter().map(|(k, n)| (k.to_string(), *n)).collect()
    }

    fn text(text: &str, size: f64, color: &str) -> TextRun {
        TextRun { text: text.into(), size, weight: 400.0, color: color.into(), font: "inter".into() }
    }

    fn designed() -> Profile {
        Profile {
            width: 1280.0,
            height: 900.0,
            scroll_width: 1280.0,
            background: "#ffffff".into(),
            colors: usage(&[("#111827", 12), ("#6b7280", 6)]),
            fills: usage(&[("#ffffff", 4), ("#2563eb", 3)]),
            fonts: usage(&[("inter", 18)]),
            sizes: usage(&[("14", 10), ("16", 5), ("28", 1)]),
            radii: usage(&[("8", 6)]),
            texts: vec![text("Pedidos", 28.0, "#111827"), text("Nuevo pedido", 14.0, "#ffffff"), text("Buscar por cliente", 14.0, "#6b7280"), text("Exportar", 14.0, "#111827")],
            controls: vec![Control { text: "Nuevo pedido".into(), kind: "button".into(), w: 140.0, h: 40.0, radius: 8.0, fill: "#2563eb".into(), color: "#ffffff".into() }],
        }
    }

    fn rules(findings: &[Finding]) -> Vec<&str> {
        findings.iter().map(|f| f.rule.as_str()).collect()
    }

    #[test]
    fn a_page_built_as_designed_has_nothing_to_say() {
        let design = designed();
        assert!(compare(&design, &design.clone(), "Pedidos").is_empty());
        // Case, spacing and a shade nobody sees are not differences.
        let mut built = designed();
        built.texts[0].text = "  PEDIDOS ".into();
        built.texts[0].color = "#121828".into();
        built.background = "#fefefe".into();
        assert!(compare(&design, &built, "Pedidos").is_empty(), "{:?}", compare(&design, &built, "Pedidos"));
    }

    #[test]
    fn what_departs_is_said_as_a_measure() {
        let design = designed();
        let mut built = designed();
        built.texts[0].size = 22.0; // the heading is smaller
        built.texts[2].color = "#ef4444".into(); // a helper text turned red
        built.texts.retain(|run| run.text != "Exportar"); // a label is gone
        built.controls[0].h = 32.0;
        built.controls[0].fill = "#16a34a".into();
        built.fonts = usage(&[("arial", 18)]);
        built.scroll_width = 1340.0;
        built.radii = usage(&[("2", 6)]);
        built.sizes = usage(&[("14", 10), ("15", 4), ("22", 1)]);
        built.fills = usage(&[("#ffffff", 4), ("#16a34a", 3)]);

        let found = compare(&design, &built, "Pedidos");
        let by = |rule: &str| found.iter().find(|f| f.rule == rule).unwrap_or_else(|| panic!("no {rule} in {:?}", rules(&found)));
        assert_eq!(by("page.overflow").severity, Severity::High);
        assert_eq!(by("font.family").title, "Tipografía distinta: inter en el diseño, arial construido");
        assert_eq!(by("text.size").title, "«Pedidos»: 28px en el diseño, 22px construido");
        assert_eq!(by("text.missing").title, "Falta el texto «Exportar»");
        assert!(by("text.color").title.contains("#ef4444"));
        assert_eq!(by("control.height").title, "Control «Nuevo pedido»: 40px de alto en el diseño, 32px construido");
        assert!(by("control.fill").title.contains("#16a34a"));
        assert_eq!(by("font.scale").title, "Tamaño de texto fuera de la escala: 15px (4 textos)");
        assert!(by("color.foreign").title.starts_with("Color fuera de la paleta: #16a34a"));
        assert_eq!(by("color.unused").title, "Color del diseño que no aparece en la página: #2563eb");
        assert_eq!(by("shape.radius").title, "Esquinas: 8px en el diseño, 2px construido");
        // Worst first, and every finding says which screen it is about.
        assert!(found.windows(2).all(|pair| pair[0].severity <= pair[1].severity));
        assert!(found.iter().all(|f| f.path == "Pedidos"));
        // A size used once is somebody's one-off, not a scale.
        assert!(!found.iter().any(|f| f.title.contains("22px (")));
    }

    #[test]
    fn another_screen_is_called_that_instead_of_forty_missing_texts() {
        let design = designed();
        let mut built = designed();
        built.texts = vec![text("Iniciar sesión", 24.0, "#111827"), text("Correo", 14.0, "#111827")];
        built.controls.clear();
        let found = compare(&design, &built, "Pedidos");
        assert_eq!(rules(&found), vec!["page.other"]);
        assert!(found[0].title.contains("0 de 4"));
    }

    #[test]
    fn a_long_list_of_one_kind_ends_in_a_count() {
        let mut design = designed();
        design.texts = (0..14).map(|i| text(&format!("Fila {i}"), 14.0, "#111827")).collect();
        let mut built = design.clone();
        // Five stay, so it is still this screen; nine are gone.
        built.texts.truncate(5);
        let found = compare(&design, &built, "Lista");
        assert_eq!(found.iter().filter(|f| f.rule == "text.missing" && f.severity == Severity::Medium).count(), PER_KIND);
        assert!(found.iter().any(|f| f.severity == Severity::Info && f.title == "Y 1 textos más del diseño que no están en la página"));
    }

    #[test]
    fn a_profile_is_read_from_what_the_page_script_returns() {
        let profile: Profile = serde_json::from_value(serde_json::json!({
            "width": 390, "height": 844, "scrollWidth": 390, "background": "#ffffff",
            "colors": {"#111827": 3}, "fonts": {"inter": 3}, "sizes": {"16": 3},
            "texts": [{"text": "Hola", "size": 16, "weight": 600, "color": "#111827", "font": "inter"}],
            "controls": [{"text": "Entrar", "kind": "button", "w": 120, "h": 44, "radius": 12, "fill": "#2563eb", "color": "#ffffff"}],
            "somethingNew": true
        }))
        .unwrap();
        assert_eq!(profile.scroll_width, 390.0);
        assert_eq!(profile.texts[0].weight, 600.0);
        assert_eq!(profile.controls[0].radius, 12.0);
        assert!(profile.fills.is_empty() && profile.radii.is_empty());
        // Nothing measured at all compares to nothing found, not to a crash.
        assert!(compare(&Profile::default(), &Profile::default(), "x").is_empty());
        assert_eq!(summary(&[], "http://localhost:5173/orders?tab=1"), "localhost/orders · 0");
    }
}
