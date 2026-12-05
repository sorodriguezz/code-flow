//! The typefaces a design can use and actually show (the canvas, the prototype and the export load
//! them from Google Fonts). The same list as `src/lib/design/fonts.ts`; a test keeps them equal.

/// Family, kind, and the `wght` Google serves for it (the same as `DESIGN_FONTS` in `fonts.ts`).
pub const FONTS: [(&str, &str, &str); 24] = [
    ("Inter", "sans", "300..800"),
    ("Manrope", "sans", "300..800"),
    ("DM Sans", "sans", "300..800"),
    ("Plus Jakarta Sans", "sans", "300..800"),
    ("Outfit", "sans", "300..800"),
    ("Sora", "sans", "300..800"),
    ("Space Grotesk", "sans", "300..700"),
    ("IBM Plex Sans", "sans", "300;400;500;600;700"),
    ("Work Sans", "sans", "300..800"),
    ("Figtree", "sans", "300..800"),
    ("Onest", "sans", "300..800"),
    ("Fraunces", "serif", "300..800"),
    ("Playfair Display", "serif", "400..800"),
    ("Lora", "serif", "400..700"),
    ("Source Serif 4", "serif", "300..800"),
    ("Instrument Serif", "serif", "400"),
    ("Newsreader", "serif", "300..800"),
    ("DM Serif Display", "serif", "400"),
    ("JetBrains Mono", "mono", "300..800"),
    ("IBM Plex Mono", "mono", "300;400;500;600;700"),
    ("Space Mono", "mono", "400;700"),
    ("Bricolage Grotesque", "display", "300..800"),
    ("Syne", "display", "400..800"),
    ("Unbounded", "display", "300..800"),
];

/// The list as the prompt says it: by kind.
pub fn for_prompt() -> String {
    let mut out = String::new();
    for kind in ["sans", "serif", "mono", "display"] {
        let names: Vec<&str> = FONTS.iter().filter(|(_, k, _)| *k == kind).map(|(n, _, _)| *n).collect();
        out.push_str(&format!("- {kind}: {}\n", names.join(", ")));
    }
    out
}

/// The listed families a CSS `font-family` value names.
pub fn families_in(value: &str) -> Vec<&'static str> {
    value
        .split(',')
        .map(|f| f.trim().trim_matches(|c| c == '"' || c == '\''))
        .filter_map(|f| FONTS.iter().find(|(n, _, _)| *n == f).map(|(n, _, _)| *n))
        .collect()
}

/// The Google Fonts stylesheet for the listed families, or None when there are none.
pub fn url(families: &[&str]) -> Option<String> {
    let parts: Vec<String> = families
        .iter()
        .filter_map(|f| FONTS.iter().find(|(n, _, _)| n == f))
        .map(|(n, _, w)| format!("family={}:wght@{w}", n.replace(' ', "+")))
        .collect();
    (!parts.is_empty()).then(|| format!("https://fonts.googleapis.com/css2?{}&display=swap", parts.join("&")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_is_the_same_as_the_apps() {
        let ts = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/lib/design/fonts.ts")).unwrap();
        for (name, _, weights) in FONTS {
            let key = if name.contains(' ') { format!("\"{name}\": \"{weights}\"") } else { format!("  {name}: \"{weights}\"") };
            assert!(ts.contains(&key), "{name} ({weights}) no está igual en fonts.ts");
        }
        let entries = ts.lines().filter(|l| l.trim_start().starts_with(|c: char| c == '"' || c.is_ascii_uppercase()) && l.contains(": \"")).count();
        assert_eq!(entries, FONTS.len(), "fonts.ts tiene otras familias");
    }

    #[test]
    fn families_are_read_from_a_stack() {
        assert_eq!(families_in("'Fraunces', Georgia, serif"), ["Fraunces"]);
        assert!(families_in("system-ui, sans-serif").is_empty());
    }
}
