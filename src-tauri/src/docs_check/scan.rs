//! What a Markdown document cites: the links and images it points at, the paths and the names of
//! code it writes in backticks, and the sections it declares for others to link to.
//!
//! Pure text in, citations out — nothing here knows a repository. Read line by line rather than
//! with a Markdown parser: every finding has to name the line, and the few constructs that matter
//! (a link, an image, a code span, a heading, a fence) are told apart on one.
//!
//! What is inside a fenced block is not read: a code sample shows paths and names that are the
//! sample's, not claims about this repository.

use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// `[text](target)`, a reference definition, an `<a href>`.
    Link,
    /// `![alt](target)`, an `<img src>`.
    Image,
    /// A path in backticks, with or without `:line`.
    Path,
    /// A name in backticks that reads as a symbol of code.
    Symbol,
    /// An `http(s)` address. Collected, never fetched from here.
    External,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Citation {
    pub kind: Kind,
    /// 1-based; 0 for a citation that has no line (an architecture document's evidence).
    pub line: u32,
    /// As written: a link's whole target, the content of the backticks.
    pub text: String,
    /// The path as written, without its `#anchor`, `?query` or `:line` — or a symbol's own name,
    /// without its owner and its `()`.
    pub target: String,
    pub anchor: Option<String>,
    /// The line of the cited file the citation names (`path:120`, `path#L120`).
    pub at_line: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Scan {
    pub citations: Vec<Citation>,
    /// The sections a link may land on, reduced ([`reduce`]).
    pub anchors: Vec<String>,
}

/// An anchor or a heading down to its letters and digits, lower case. Renderers disagree on what
/// they do with punctuation, accents and emoji when they make a heading's anchor; none of them
/// invents or drops a letter, so two that agree here are the same section.
pub fn reduce(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn percent_decode(text: &str) -> String {
    percent_encoding::percent_decode_str(text).decode_utf8().map(|s| s.into_owned()).unwrap_or_else(|_| text.to_string())
}

/// `#L120` or `#L120-L130` as a line number.
fn line_anchor(anchor: &str) -> Option<u32> {
    let rest = anchor.strip_prefix('L').or_else(|| anchor.strip_prefix('l'))?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok().filter(|n| *n > 0)
}

/// A link's or an image's target as a citation, or `None` for what is not a file of anything: a
/// `mailto:`, another scheme, a template placeholder.
fn target_citation(raw: &str, line: u32, image: bool) -> Option<Citation> {
    let text = raw.trim().trim_start_matches('<').trim_end_matches('>').trim();
    if text.is_empty() || text.starts_with("//") {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(Citation { kind: Kind::External, line, text: text.to_string(), target: text.to_string(), anchor: None, at_line: None });
    }
    static SCHEME: OnceLock<Regex> = OnceLock::new();
    if SCHEME.get_or_init(|| Regex::new(r"^[A-Za-z][A-Za-z0-9+.\-]*:").unwrap()).is_match(text) {
        return None;
    }
    if text.contains(['{', '}', '<', '>', '$', '*', '|']) {
        return None;
    }
    let (path, anchor) = match text.split_once('#') {
        Some((path, anchor)) => (path, Some(percent_decode(anchor)).filter(|a| !a.is_empty())),
        None => (text, None),
    };
    let path = percent_decode(path.split('?').next().unwrap_or(path));
    let at_line = anchor.as_deref().and_then(line_anchor);
    Some(Citation { kind: if image { Kind::Image } else { Kind::Link }, line, text: text.to_string(), target: path, anchor, at_line })
}

/// `path:120`, `path:120-130` and `path#L120` split into the path and the line.
fn split_line(text: &str) -> (&str, Option<u32>) {
    if let Some((path, anchor)) = text.split_once('#') {
        if let Some(line) = line_anchor(anchor) {
            return (path, Some(line));
        }
    }
    if let Some((path, rest)) = text.rsplit_once(':') {
        let first = rest.split(['-', ':']).next().unwrap_or(rest);
        if !first.is_empty() && first.chars().all(|c| c.is_ascii_digit()) && rest.chars().all(|c| c.is_ascii_digit() || c == '-' || c == ':') {
            return (path, first.parse().ok().filter(|n| *n > 0));
        }
    }
    (text, None)
}

/// Whether backticks hold a path of a repository: folders and a file with an extension, or a
/// folder that says it is one (`src/lib/`). An alias (`@/lib/x`), a home or absolute path, a glob,
/// a URL's route and `and/or` are not.
fn looks_like_path(text: &str) -> bool {
    let text = text.strip_prefix("./").unwrap_or(text);
    let body = text.trim_start_matches("../");
    if !body.contains('/') && !text.starts_with("../") {
        return false;
    }
    if body.is_empty() || body.starts_with(['/', '~', '-', '$', '@', '.', '#']) || body.contains("//") || body.contains("..") {
        return false;
    }
    if !body.chars().all(|c| c.is_alphanumeric() || "_-./+@()[]".contains(c)) {
        return false;
    }
    let segments: Vec<&str> = body.split('/').collect();
    if segments.iter().any(|s| *s == "node_modules") || !segments[0].chars().any(char::is_alphabetic) {
        return false;
    }
    let last = segments[segments.len() - 1];
    if last.is_empty() {
        return segments.len() >= 2 && segments[..segments.len() - 1].iter().all(|s| !s.is_empty());
    }
    match last.rsplit_once('.') {
        Some((stem, ext)) => !stem.is_empty() && (1..=10).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) && ext.chars().any(|c| c.is_ascii_alphabetic()),
        None => false,
    }
}

/// The name a backticked text cites when it reads as a symbol of code, or `None`. Deliberately
/// narrow: a compound name (`parseOrder`, `OrderService`, `max_retries`, `MAX_FILES`), alone or
/// behind its owner (`Order::total`, `orders.place()`), six letters or more. A plain word, a flag,
/// a file name and a dotted key are left alone — they are as often prose as code.
pub fn symbol_name(text: &str) -> Option<&str> {
    let (body, called) = match text.strip_suffix("()") {
        Some(body) => (body, true),
        None => (text, false),
    };
    let name = match body.rsplit_once("::") {
        Some((owner, name)) if is_identifier(owner.rsplit("::").next().unwrap_or(owner)) => name,
        Some(_) => return None,
        None => match body.rsplit_once('.') {
            // `orders.place()` is a call; `orders.place` could be a key of a configuration.
            Some((owner, name)) if called && owner.split('.').all(is_identifier) => name,
            Some(_) => return None,
            None => body,
        },
    };
    if !is_identifier(name) || name.chars().count() < 6 {
        return None;
    }
    let chars: Vec<char> = name.chars().collect();
    let hump = chars.windows(2).any(|pair| pair[0].is_lowercase() && pair[1].is_uppercase());
    let snake = chars.windows(3).any(|three| three[0].is_alphanumeric() && three[1] == '_' && three[2].is_alphanumeric());
    (hump || snake).then_some(name)
}

fn is_identifier(text: &str) -> bool {
    let mut chars = text.chars();
    chars.next().is_some_and(|c| c.is_alphabetic() || c == '_') && chars.all(|c| c.is_alphanumeric() || c == '_')
}

/// What backticks hold, as a citation.
fn code_citation(content: &str, line: u32) -> Option<Citation> {
    let text = content.trim();
    if text.is_empty() || text.len() > 200 || text.contains(char::is_whitespace) {
        return None;
    }
    let (path, at_line) = split_line(text);
    if looks_like_path(path) {
        return Some(Citation { kind: Kind::Path, line, text: text.to_string(), target: path.to_string(), anchor: None, at_line });
    }
    let name = symbol_name(text)?;
    Some(Citation { kind: Kind::Symbol, line, text: text.to_string(), target: name.to_string(), anchor: None, at_line: None })
}

/// The code spans of a line: `(start, end, content)` in bytes, the backticks included in the range.
fn code_spans(line: &str) -> Vec<(usize, usize, &str)> {
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] != b'`' {
            at += 1;
            continue;
        }
        let open = bytes[at..].iter().take_while(|b| **b == b'`').count();
        let from = at + open;
        // The closing run is one of exactly the same length.
        let mut scan = from;
        let mut close = None;
        while scan < bytes.len() {
            if bytes[scan] == b'`' {
                let run = bytes[scan..].iter().take_while(|b| **b == b'`').count();
                if run == open {
                    close = Some(scan);
                    break;
                }
                scan += run;
            } else {
                scan += 1;
            }
        }
        match close {
            Some(close) => {
                out.push((at, close + open, &line[from..close]));
                at = close + open;
            }
            None => at = from,
        }
    }
    out
}

/// The targets written as `](target)` on a line whose code spans were blanked: `(target, image)`.
/// Walked by hand so a target with parentheses (`Order_(disambiguation)`) is read whole and an
/// image inside a link gives both.
fn inline_targets(line: &str) -> Vec<(String, bool)> {
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(found) = line[at..].find("](") {
        let close = at + found;
        let mut end = close + 2;
        let mut depth = 0usize;
        let mut target_end = None;
        while end < bytes.len() {
            match bytes[end] {
                b'(' => depth += 1,
                b')' if depth == 0 => break,
                b')' => depth -= 1,
                b' ' | b'\t' if target_end.is_none() && !line[close + 2..end].trim().is_empty() && !line[close + 2..].trim_start().starts_with('<') => target_end = Some(end),
                _ => {}
            }
            end += 1;
        }
        if end >= bytes.len() {
            at = close + 2;
            continue;
        }
        let target = line[close + 2..target_end.unwrap_or(end)].trim();
        // The `[` this `]` closes, to see whether a `!` stands before it.
        let mut depth = 0usize;
        let mut open = None;
        for (index, byte) in bytes[..close].iter().enumerate().rev() {
            match byte {
                b']' => depth += 1,
                b'[' if depth == 0 => {
                    open = Some(index);
                    break;
                }
                b'[' => depth -= 1,
                _ => {}
            }
        }
        if let Some(open) = open {
            let image = open > 0 && bytes[open - 1] == b'!';
            let target = match target.strip_prefix('<') {
                Some(rest) => rest.split('>').next().unwrap_or(rest),
                None => target,
            };
            out.push((target.to_string(), image));
        }
        at = close + 2;
    }
    out
}

struct Patterns {
    heading: Regex,
    reference: Regex,
    img: Regex,
    href: Regex,
    id: Regex,
    url: Regex,
    heading_link: Regex,
    underline: Regex,
}

fn patterns() -> &'static Patterns {
    static PATTERNS: OnceLock<Patterns> = OnceLock::new();
    PATTERNS.get_or_init(|| Patterns {
        heading: Regex::new(r"^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$").unwrap(),
        reference: Regex::new(r"^\s{0,3}\[([^\]^][^\]]*)\]:\s*(\S+)").unwrap(),
        img: Regex::new(r#"(?i)<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']"#).unwrap(),
        href: Regex::new(r#"(?i)<a\b[^>]*?\shref\s*=\s*["']([^"']+)["']"#).unwrap(),
        id: Regex::new(r#"(?i)\s(?:id|name)\s*=\s*["']([^"']+)["']"#).unwrap(),
        url: Regex::new(r#"https?://[^\s<>()\[\]"'`]+"#).unwrap(),
        heading_link: Regex::new(r"\]\([^)]*\)").unwrap(),
        underline: Regex::new(r"^\s{0,3}(=+|-+)\s*$").unwrap(),
    })
}

pub fn scan(text: &str) -> Scan {
    let p = patterns();
    let mut out = Scan::default();
    let mut headings: Vec<String> = Vec::new();
    let mut fence: Option<(char, usize)> = None;
    let lines: Vec<&str> = text.lines().collect();
    for (index, raw) in lines.iter().enumerate() {
        let line_no = index as u32 + 1;
        let trimmed = raw.trim_start();
        let marker = trimmed.chars().next().filter(|c| *c == '`' || *c == '~');
        let run = marker.map(|m| trimmed.chars().take_while(|c| *c == m).count()).unwrap_or(0);
        match fence {
            Some((with, len)) => {
                if marker == Some(with) && run >= len && trimmed[run..].trim().is_empty() {
                    fence = None;
                }
                continue;
            }
            None if run >= 3 => {
                fence = marker.map(|m| (m, run));
                continue;
            }
            None => {}
        }
        if let Some(caps) = p.heading.captures(raw) {
            headings.push(p.heading_link.replace_all(&caps[1], "]").into_owned());
        } else if !raw.trim().is_empty() && lines.get(index + 1).is_some_and(|next| p.underline.is_match(next)) && !p.underline.is_match(raw) {
            headings.push(raw.trim().to_string());
        }
        for caps in p.id.captures_iter(raw) {
            out.anchors.push(reduce(&caps[1]));
        }

        // Backticks first: what they hold is literal, so a `](` inside them is not a link.
        let spans = code_spans(raw);
        let mut blanked = raw.to_string();
        for (start, end, content) in &spans {
            blanked.replace_range(*start..*end, &" ".repeat(end - start));
            out.citations.extend(code_citation(content, line_no));
        }
        // The targets of this line, each once however many ways it is written.
        let mut seen: Vec<String> = Vec::new();
        let mut found: Vec<Option<Citation>> = Vec::new();
        found.extend(inline_targets(&blanked).into_iter().map(|(target, image)| target_citation(&target, line_no, image)));
        found.extend(p.reference.captures(&blanked).map(|caps| target_citation(&caps[2], line_no, false)));
        found.extend(p.img.captures_iter(&blanked).map(|caps| target_citation(&caps[1], line_no, true)));
        found.extend(p.href.captures_iter(&blanked).map(|caps| target_citation(&caps[1], line_no, false)));
        for citation in found.into_iter().flatten() {
            if !seen.contains(&citation.text) {
                seen.push(citation.text.clone());
                out.citations.push(citation);
            }
        }
        for bare in p.url.find_iter(&blanked) {
            let url = bare.as_str().trim_end_matches(['.', ',', ';', ':', '!', '?', '*', '_']);
            // A target read above already carries this address, possibly with more of it.
            if seen.iter().any(|known| known.starts_with(url)) {
                continue;
            }
            if let Some(citation) = target_citation(url, line_no, false) {
                seen.push(citation.text.clone());
                out.citations.push(citation);
            }
        }
    }
    // A heading said twice gets a number after it, as renderers do.
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for heading in headings {
        let reduced = reduce(&heading);
        if reduced.is_empty() {
            continue;
        }
        let n = counts.entry(reduced.clone()).or_default();
        out.anchors.push(if *n == 0 { reduced.clone() } else { format!("{reduced}{n}") });
        *n += 1;
    }
    out
}

/// The repository files an architecture document's evidence names: `repo:<path>[:<line>] — what`
/// on any component, connection, decision or risk.
pub fn evidence(doc: &serde_json::Value) -> Vec<Citation> {
    fn walk(value: &serde_json::Value, out: &mut Vec<Citation>) {
        match value {
            serde_json::Value::Object(map) => {
                for (key, inner) in map {
                    if key == "evidence" {
                        for line in inner.as_array().into_iter().flatten().filter_map(serde_json::Value::as_str) {
                            let Some(rest) = line.trim().strip_prefix("repo:") else { continue };
                            let cited = rest.split(" — ").next().unwrap_or(rest).split(" - ").next().unwrap_or(rest).trim();
                            let (path, at_line) = split_line(cited);
                            let path = path.trim().trim_start_matches("./");
                            if path.is_empty() || path.contains(char::is_whitespace) {
                                continue;
                            }
                            out.push(Citation { kind: Kind::Path, line: 0, text: cited.to_string(), target: path.to_string(), anchor: None, at_line });
                        }
                    } else {
                        walk(inner, out);
                    }
                }
            }
            serde_json::Value::Array(items) => items.iter().for_each(|item| walk(item, out)),
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(doc, &mut out);
    out.dedup_by(|a, b| a.text == b.text);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cited(text: &str) -> Vec<(Kind, u32, String, Option<String>, Option<u32>)> {
        scan(text).citations.into_iter().map(|c| (c.kind, c.line, c.target, c.anchor, c.at_line)).collect()
    }

    #[test]
    fn links_images_and_references_are_read_with_their_line() {
        let found = cited("# Pedidos\n\nVer [el flujo](docs/flow.md#alta-de-pedido) y ![diagrama](img/flow.png \"El flujo\").\n[api]: ../api/README.md\n<img src=\"img/logo.svg\" width=\"20\"> <a href=\"docs/guide.md\">guía</a>\n[![estado](img/badge.svg)](docs/status.md)\n[wiki](<docs/with space.md>) [enc](docs/with%20space.md)\n");
        assert_eq!(
            found,
            vec![
                (Kind::Link, 3, "docs/flow.md".into(), Some("alta-de-pedido".into()), None),
                (Kind::Image, 3, "img/flow.png".into(), None, None),
                (Kind::Link, 4, "../api/README.md".into(), None, None),
                (Kind::Image, 5, "img/logo.svg".into(), None, None),
                (Kind::Link, 5, "docs/guide.md".into(), None, None),
                (Kind::Image, 6, "img/badge.svg".into(), None, None),
                (Kind::Link, 6, "docs/status.md".into(), None, None),
                (Kind::Link, 7, "docs/with space.md".into(), None, None),
                (Kind::Link, 7, "docs/with space.md".into(), None, None),
            ]
        );
    }

    #[test]
    fn what_is_not_a_file_is_not_a_citation() {
        assert!(cited("[correo](mailto:ana@example.com) [tel](tel:123) [x](vscode://file/a) [plantilla]({{base}}/x) [[Otra nota]] [^1]: nota al pie\n").is_empty());
        let found = cited("Mira https://example.com/a(b). y [aquí](https://example.com/docs_(v2)) y <https://example.org>.\n");
        assert_eq!(found.iter().map(|c| (c.0, c.2.as_str())).collect::<Vec<_>>(), [(Kind::External, "https://example.com/docs_(v2)"), (Kind::External, "https://example.com/a"), (Kind::External, "https://example.org")]);
    }

    #[test]
    fn backticks_hold_paths_and_compound_names_and_nothing_else() {
        let found = cited("En `src/orders/api.ts:42` y `billing/invoice.ts#L7-L9`, la carpeta `shared/money/` y `./docs/flow.md`.\n`parseOrder()`, `OrderService`, `max_retries`, `Order::totalAmount`, `orders.placeOrder()` y `MAX_FILES`.\n");
        assert_eq!(
            found,
            vec![
                (Kind::Path, 1, "src/orders/api.ts".into(), None, Some(42)),
                (Kind::Path, 1, "billing/invoice.ts".into(), None, Some(7)),
                (Kind::Path, 1, "shared/money/".into(), None, None),
                (Kind::Path, 1, "./docs/flow.md".into(), None, None),
                (Kind::Symbol, 2, "parseOrder".into(), None, None),
                (Kind::Symbol, 2, "OrderService".into(), None, None),
                (Kind::Symbol, 2, "max_retries".into(), None, None),
                (Kind::Symbol, 2, "totalAmount".into(), None, None),
                (Kind::Symbol, 2, "placeOrder".into(), None, None),
                (Kind::Symbol, 2, "MAX_FILES".into(), None, None),
            ]
        );
        // A name too short to tell apart from prose is left alone, with or without its owner.
        assert!(cited("`Order::total` `orders.place()` `total()`").is_empty());
        // Prose, flags, aliases, globs, routes, packages, placeholders and plain file names.
        for text in ["`and/or`", "`--no-verify`", "`@/lib/orders`", "`src/**/*.ts`", "`/api/orders`", "`~/.zshrc`", "`npm run build`", "`README.md`", "`application/json`", "`orders`", "`Orders`", "`config.orders.max`", "`<repo>/src/x.ts`", "`1/2`", "`node_modules/x/index.js`", "`package.json`", "`v1.2.3`"] {
            assert!(cited(text).is_empty(), "{text}: {:?}", cited(text));
        }
    }

    #[test]
    fn a_fenced_block_is_a_sample_and_is_not_read() {
        let found = cited("Antes `src/a/b.ts`.\n```ts\nimport x from 'src/gone/x.ts'; // [x](missing.md) `src/c/d.ts`\n```\n~~~\n`src/e/f.ts`\n~~~\nDespués ``src/g/h.ts``.\n");
        assert_eq!(found.iter().map(|c| (c.1, c.2.as_str())).collect::<Vec<_>>(), [(1, "src/a/b.ts"), (8, "src/g/h.ts")]);
        // Backticks make a link's look-alike literal.
        assert!(cited("Escribe `[texto](destino.md)` para enlazar.\n").is_empty());
    }

    #[test]
    fn sections_are_compared_by_their_letters() {
        let found = scan("# Alta de pedido\n## ¿Qué pasa si falla?\n## Alta de pedido\nInstalación\n===\n<a name=\"legacy-anchor\"></a>\n## Ver [la guía](guide.md)\n");
        assert_eq!(found.anchors, ["legacyanchor", "altadepedido", "quépasasifalla", "altadepedido1", "instalación", "verlaguía"]);
        assert_eq!(reduce("alta-de-pedido"), "altadepedido");
        assert_eq!(reduce("qué-pasa-si-falla"), "quépasasifalla");
        assert_eq!(reduce("alta-de-pedido-1"), "altadepedido1");
    }

    #[test]
    fn an_architecture_documents_evidence_names_repository_files() {
        let doc = serde_json::json!({
            "components": { "api": { "evidence": ["repo:src/orders/api.ts:12 — expone /orders", "brief — lo pidió el equipo"] } },
            "connections": [{ "from": "api", "to": "db", "evidence": ["repo:src/db/pool.ts", "azure:/subscriptions/x"] }],
            "decisions": [{ "evidence": ["repo:docs/adr/0001.md — decisión"] }]
        });
        let found: Vec<(String, Option<u32>)> = evidence(&doc).into_iter().map(|c| (c.target, c.at_line)).collect();
        assert_eq!(found, [("src/orders/api.ts".to_string(), Some(12)), ("src/db/pool.ts".to_string(), None), ("docs/adr/0001.md".to_string(), None)]);
    }
}
