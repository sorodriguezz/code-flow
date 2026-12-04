//! Tokens read from a repository without a model: CSS custom properties (`:root`, a dark selector),
//! Tailwind 4's `@theme`, and the literal colors of a `tailwind.config`. Each token says the file it
//! came from. What cannot be read this way is left for the person or the AI, never guessed.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use super::doc::Op;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub group: String,
    pub name: String,
    pub value: String,
    pub dark: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Extraction {
    pub tokens: Vec<Found>,
    pub files: Vec<String>,
    /// Files that hold design values this reader does not understand (a JS theme with logic).
    pub skipped: Vec<String>,
}

impl Extraction {
    pub fn ops(&self) -> Vec<Op> {
        self.tokens
            .iter()
            .map(|t| Op::SetToken {
                group: t.group.clone(),
                name: t.name.clone(),
                value: Value::String(t.value.clone()),
                dark: t.dark.clone().map(Value::String),
            })
            .collect()
    }
}

const SKIP_DIRS: [&str; 10] = ["node_modules", ".git", "dist", "build", "target", ".next", "out", "coverage", "vendor", ".turbo"];

/// Reads the repository at `root`.
pub fn extract(root: &Path) -> Extraction {
    let mut files = Vec::new();
    collect(root, root, 0, &mut files);
    let mut found: BTreeMap<(String, String), Found> = BTreeMap::new();
    let mut used = Vec::new();
    let mut skipped = Vec::new();
    for file in files {
        let rel = file.strip_prefix(root).unwrap_or(&file).to_string_lossy().replace('\\', "/");
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let before = found.len();
        let name = file.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if name.starts_with("tailwind.config") {
            let n = tailwind_config(&text, &rel, &mut found);
            if n == 0 && text.contains("theme") {
                skipped.push(rel.clone());
            }
        } else {
            css(&text, &rel, &mut found);
        }
        if found.len() != before {
            used.push(rel);
        }
    }
    Extraction { tokens: found.into_values().collect(), files: used, skipped }
}

fn collect(root: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 6 || out.len() > 400 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let path = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if !SKIP_DIRS.contains(&name.as_str()) && !name.starts_with('.') {
                collect(root, &path, depth + 1, out);
            }
        } else if (name.ends_with(".css") || name.ends_with(".scss")) && !name.ends_with(".min.css")
            || name.starts_with("tailwind.config")
        {
            if e.metadata().map(|m| m.len() < 512 * 1024).unwrap_or(false) {
                out.push(path);
            }
        }
    }
}

/// Custom properties, by the block they are in.
fn css(text: &str, source: &str, found: &mut BTreeMap<(String, String), Found>) {
    let text = strip_comments(text);
    let mut stack: Vec<String> = Vec::new();
    let mut buf = String::new();
    for ch in text.chars() {
        match ch {
            '{' => {
                stack.push(buf.trim().to_string());
                buf.clear();
            }
            '}' => {
                declaration(&buf, &stack, source, found);
                buf.clear();
                stack.pop();
            }
            ';' => {
                declaration(&buf, &stack, source, found);
                buf.clear();
            }
            _ => buf.push(ch),
        }
    }
}

fn declaration(decl: &str, stack: &[String], source: &str, found: &mut BTreeMap<(String, String), Found>) {
    let decl = decl.trim();
    let Some(rest) = decl.strip_prefix("--") else { return };
    let Some((name, value)) = rest.split_once(':') else { return };
    let (name, value) = (name.trim(), value.trim().trim_end_matches("!important").trim());
    if name.is_empty() || value.is_empty() || value.len() > 200 {
        return;
    }
    let selector = stack.join(" ");
    let theme = selector.contains("@theme");
    let global = theme || selector.contains(":root") || selector.split(|c: char| c == ',' || c.is_whitespace()).any(|s| s == "html" || s == ":host");
    let dark = selector.contains("dark");
    if !global && !dark {
        return;
    }
    let Some((group, token)) = classify(name, value) else { return };
    let value = var_to_ref(value);
    let key = (group.to_string(), token.clone());
    let entry = found.entry(key).or_insert_with(|| Found {
        group: group.into(),
        name: token,
        value: value.clone(),
        dark: None,
        source: source.into(),
    });
    if dark && !theme {
        entry.dark = Some(value);
    } else if entry.source == source || entry.value.is_empty() {
        entry.value = value;
    }
}

/// The group and the token's name: by Tailwind's prefixes first, then by what the value is.
fn classify(name: &str, value: &str) -> Option<(&'static str, String)> {
    let clean = |s: &str| -> String {
        let mut out = String::new();
        let mut upper = false;
        for c in s.chars() {
            if c == '-' || c == '_' || c == '.' {
                upper = !out.is_empty();
            } else if upper {
                out.extend(c.to_uppercase());
                upper = false;
            } else {
                out.push(c);
            }
        }
        out
    };
    for (prefix, group) in [
        ("color-", "color"),
        ("font-", "font"),
        ("text-", "size"),
        ("font-size-", "size"),
        ("spacing-", "spacing"),
        ("space-", "spacing"),
        ("radius-", "radius"),
        ("rounded-", "radius"),
        ("shadow-", "shadow"),
    ] {
        if let Some(rest) = name.strip_prefix(prefix) {
            if group == "font" && !looks_like_family(value) {
                if looks_like_size(value) {
                    return Some(("size", clean(rest)));
                }
                return None;
            }
            if group == "size" && !looks_like_size(value) {
                return None;
            }
            return Some((group, clean(rest)));
        }
    }
    if name == "spacing" || name == "radius" {
        return Some((if name == "spacing" { "spacing" } else { "radius" }, "base".into()));
    }
    let lower = name.to_lowercase();
    if looks_like_color(value) {
        return Some(("color", clean(name)));
    }
    if lower.contains("shadow") {
        return Some(("shadow", clean(name)));
    }
    if lower.contains("radius") || lower.contains("rounded") {
        let rest = clean(&lower.replace("radius", "").replace("rounded", ""));
        return Some(("radius", if rest.is_empty() { "base".into() } else { rest }));
    }
    if lower.contains("font") && looks_like_family(value) {
        return Some(("font", clean(name)));
    }
    if (lower.contains("space") || lower.contains("gap") || lower.contains("pad")) && looks_like_size(value) {
        return Some(("spacing", clean(name)));
    }
    None
}

fn looks_like_color(v: &str) -> bool {
    let v = v.trim().to_lowercase();
    (v.starts_with('#') && matches!(v.len(), 4 | 5 | 7 | 9) && v[1..].chars().all(|c| c.is_ascii_hexdigit()))
        || ["rgb(", "rgba(", "hsl(", "hsla(", "oklch(", "oklab(", "lab(", "lch(", "color("].iter().any(|p| v.starts_with(p))
        // shadcn's bare HSL triplets: `222.2 84% 4.9%`.
        || (v.split_whitespace().count() == 3 && v.split_whitespace().nth(1).is_some_and(|p| p.ends_with('%')) && v.chars().next().is_some_and(|c| c.is_ascii_digit()))
}

fn looks_like_size(v: &str) -> bool {
    let v = v.trim();
    ["px", "rem", "em"].iter().any(|u| v.strip_suffix(u).is_some_and(|n| n.trim().parse::<f64>().is_ok())) || v.starts_with("calc(") || v.starts_with("clamp(")
}

fn looks_like_family(v: &str) -> bool {
    v.contains(',') || v.contains("sans") || v.contains("serif") || v.contains("mono") || v.starts_with('"') || v.starts_with('\'')
}

/// `var(--color-primary)` → `{color.primary}` when it names a token.
fn var_to_ref(value: &str) -> String {
    let v = value.trim();
    if let Some(inner) = v.strip_prefix("var(--").and_then(|s| s.strip_suffix(')')) {
        let name = inner.split(',').next().unwrap_or_default().trim();
        if let Some((g, n)) = classify(name, "#000").or_else(|| classify(name, "1px")) {
            return format!("{{{g}.{n}}}");
        }
    }
    // shadcn's bare HSL triplet becomes a color the canvas can draw.
    if looks_like_color(v) && !v.contains('(') && !v.starts_with('#') {
        return format!("hsl({v})");
    }
    v.to_string()
}

/// Literal colors of a JS/TS Tailwind config: `primary: '#3b5bfd'` and `primary: { 500: '#…' }`.
fn tailwind_config(text: &str, source: &str, found: &mut BTreeMap<(String, String), Found>) -> usize {
    let text = strip_comments(text);
    let Some(start) = text.find("colors") else { return 0 };
    let re = regex::Regex::new(r#"['"]?([A-Za-z0-9][\w-]*)['"]?\s*:\s*(\{|['"]([^'"]+)['"])"#).expect("static regex");
    let mut parent: Vec<String> = Vec::new();
    let mut depth = 0i32;
    let mut n = 0;
    let body = &text[start..];
    let mut i = 0;
    while i < body.len() {
        let rest = &body[i..];
        if rest.starts_with('}') {
            depth -= 1;
            parent.pop();
            if depth <= 0 {
                break;
            }
            i += 1;
            continue;
        }
        if let Some(m) = re.captures(rest).filter(|c| c.get(0).map(|m| m.start()) == Some(0)) {
            let key = m[1].to_string();
            if &m[2] == "{" {
                depth += 1;
                if key != "colors" {
                    parent.push(key);
                }
            } else if let Some(v) = m.get(3) {
                if looks_like_color(v.as_str()) {
                    let mut name = parent.clone();
                    if key != "DEFAULT" {
                        name.push(key);
                    }
                    let token = name.join("-").replace("--", "-");
                    if !token.is_empty() {
                        found.entry(("color".into(), token.clone())).or_insert_with(|| {
                            n += 1;
                            Found { group: "color".into(), name: token, value: v.as_str().into(), dark: None, source: source.into() }
                        });
                    }
                }
            }
            i += m.get(0).map(|m| m.end()).unwrap_or(1);
            continue;
        }
        i += rest.chars().next().map(char::len_utf8).unwrap_or(1);
    }
    n
}

fn strip_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("/*") {
        out.push_str(&rest[..i]);
        rest = rest[i + 2..].find("*/").map(|j| &rest[i + 2 + j + 2..]).unwrap_or("");
    }
    out.push_str(rest);
    out.lines().map(|l| if l.trim_start().starts_with("//") { "" } else { l }).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tokens(text: &str) -> BTreeMap<(String, String), Found> {
        let mut f = BTreeMap::new();
        css(text, "a.css", &mut f);
        f
    }

    #[test]
    fn root_and_dark_custom_properties_become_tokens() {
        let f = tokens(
            r##"
            /* app */
            :root { --primary: #3b5bfd; --radius-md: 12px; --space-4: 16px; --shadow-card: 0 1px 2px #0002; --font-body: Inter, sans-serif; --ignored: auto; }
            .dark, [data-theme="dark"] { --primary: #6f8bff; }
            .button { --local: #fff; }
            "##,
        );
        let p = &f[&("color".into(), "primary".into())];
        assert_eq!(p.value, "#3b5bfd");
        assert_eq!(p.dark.as_deref(), Some("#6f8bff"));
        assert_eq!(f[&("radius".into(), "md".into())].value, "12px");
        assert_eq!(f[&("spacing".into(), "4".into())].value, "16px");
        assert!(f.contains_key(&("shadow".into(), "card".into())));
        assert!(f.contains_key(&("font".into(), "body".into())));
        assert!(!f.values().any(|t| t.name == "local" || t.name == "ignored"));
    }

    #[test]
    fn tailwind_4_theme_and_shadcn_triplets() {
        let f = tokens(
            r##"
            @import "tailwindcss";
            @theme { --color-brand-500: oklch(0.6 0.2 260); --font-sans: "Inter", sans-serif; --text-lg: 1.125rem; --radius-lg: 0.75rem; --color-accent: var(--color-brand-500); }
            :root { --background: 0 0% 100%; }
            "##,
        );
        assert_eq!(f[&("color".into(), "brand500".into())].value, "oklch(0.6 0.2 260)");
        assert_eq!(f[&("font".into(), "sans".into())].value, "\"Inter\", sans-serif");
        assert_eq!(f[&("size".into(), "lg".into())].value, "1.125rem");
        assert_eq!(f[&("radius".into(), "lg".into())].value, "0.75rem");
        assert_eq!(f[&("color".into(), "accent".into())].value, "{color.brand500}");
        assert_eq!(f[&("color".into(), "background".into())].value, "hsl(0 0% 100%)");
    }

    #[test]
    fn literal_colors_of_a_tailwind_config() {
        let mut f = BTreeMap::new();
        let n = tailwind_config(
            r##"
            module.exports = { theme: { extend: { colors: {
              // brand
              primary: { DEFAULT: '#3b5bfd', 600: "#2f49d0" },
              danger: '#e5484d',
              fromVar: 'var(--x)',
            } } } }
            "##,
            "tailwind.config.js",
            &mut f,
        );
        assert_eq!(n, 3);
        assert_eq!(f[&("color".into(), "primary".into())].value, "#3b5bfd");
        assert_eq!(f[&("color".into(), "primary-600".into())].value, "#2f49d0");
        assert_eq!(f[&("color".into(), "danger".into())].value, "#e5484d");
    }

    #[test]
    fn a_repository_is_walked_without_its_dependencies() {
        let dir = std::env::temp_dir().join(format!("cftokens-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        std::fs::write(dir.join("src/index.css"), ":root { --cf-accent: #ff6a3d; }").unwrap();
        std::fs::write(dir.join("node_modules/x/a.css"), ":root { --nope: #000; }").unwrap();
        let e = extract(&dir);
        assert_eq!(e.files, ["src/index.css"]);
        assert_eq!(e.tokens.len(), 1);
        assert_eq!(e.tokens[0].name, "cfAccent");
        assert_eq!(e.ops().len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
