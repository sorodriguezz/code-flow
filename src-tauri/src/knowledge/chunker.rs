//! Cutting documents into what the index stores: pieces small enough to put in front of a model,
//! each with the lines it came from, so an answer can cite `path:12-40` and the editor can open it.
//!
//! By structure, not by character count alone: Markdown at its headings (a section is what a
//! question is usually about), code in windows that close at a blank line, plain text at paragraphs.
//!
//! **A code file's meaning is one card, not its chunks** ([`card_of`], 2026-12-08). Its chunks are
//! found by their words and the code map's symbols; the vector that finds it by what it does is
//! made of a card: its path, its leading doc, and each top-level declaration with the first
//! sentence of its doc. Measured on 195 files and 43 described questions (`code_bench::
//! code_cuts_and_cards`, qwen3-embedding-0.6b): hit@5 95% (Spanish) and 98% (English) with cards,
//! 88% and 93% with a vector per chunk — with 192 vectors instead of 2,435, embedded in 44 s
//! instead of 707 s. A changed file is one vector to make again, not dozens, so meaning search
//! keeps up with a branch switch. A file with no declarations (CSS, YAML) has no card and keeps a
//! vector per chunk.
//!
//! Cutting code at its declarations ([`Cut::Symbols`]) was measured too and not kept: it moved
//! 4–9% fewer chunks per edit over this repository's history (`code_bench::churn_of_the_history`),
//! cost 14–30 times the cut, made 9% more chunks, and found slightly less (86% and 91% hit@5).
//!
//! **What is indexed, and what gets vectors** ([`indexable`], [`vector_worthy`]): lockfiles, source
//! maps and minified bundles are not knowledge at all — they were 1,700 passages of one user's index
//! and outranked real files for any package name. Diffs, JSON, SVG, CSV and other data stay
//! searchable by their words but get no vectors: 63,000 `.patch` and 29,000 `.json` passages of
//! one reference repository were 60% of that user's vectors (2026-12-08) and five hours of
//! embedder, for text whose meaning is the code it copies or a value nobody asks about in words.

/// The most characters one chunk holds.
pub const MAX_CHARS: usize = 1_600;
/// The most lines one code chunk holds.
const MAX_CODE_LINES: usize = 80;
/// A declaration's piece smaller than this is merged with its small neighbours ([`Cut::Symbols`]):
/// a file of forty one-line constants is not forty vectors.
const MERGE_BELOW: usize = MAX_CHARS / 4;

/// Files that are not knowledge at all: generated lockfiles, source maps, minified bundles. Their
/// words are package names and hashes; a search for a package found them before the code that uses
/// it.
pub fn indexable(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    const LOCKFILES: &[&str] = &[
        "package-lock.json",
        "npm-shrinkwrap.json",
        "pnpm-lock.yaml",
        "yarn.lock",
        "bun.lock",
        "cargo.lock",
        "poetry.lock",
        "pipfile.lock",
        "gemfile.lock",
        "composer.lock",
        "go.sum",
        "packages.lock.json",
        "flake.lock",
        "pubspec.lock",
        "podfile.lock",
        "mix.lock",
    ];
    if LOCKFILES.contains(&name.as_str()) {
        return false;
    }
    !(name.ends_with(".min.js") || name.ends_with(".min.css") || name.ends_with(".map") || name.ends_with(".lock"))
}

/// Whether a file's passages get vectors at all (the kind's own rule — prose always, code when the
/// policy allows — applies on top: `super::index::embeddable`). Data and diffs do not: their words
/// are searched, their "meaning" is noise next to the code and documents a question is about.
pub fn vector_worthy(path: &str) -> bool {
    if !indexable(path) {
        return false;
    }
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    let ext = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or_default();
    !matches!(
        ext,
        "patch" | "diff" | "json" | "jsonc" | "json5" | "jsonl" | "ndjson" | "geojson" | "har" | "ipynb" | "svg" | "csv" | "tsv" | "snap" | "xml" | "plist" | "resx" | "xlf" | "pem" | "crt"
    )
}

/// How code is cut. [`Cut::Lines`] is what the index does; [`Cut::Symbols`], at declarations, was
/// measured against it and not kept (see the module's doc) — here for the bench that compares them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cut {
    Lines,
    // Only the tests and the bench cut this way.
    #[cfg_attr(not(test), allow(dead_code))]
    Symbols,
}

/// One piece of a document.
#[derive(Clone, Debug, PartialEq)]
pub struct Chunk {
    /// 1-based, inclusive.
    pub start_line: u32,
    pub end_line: u32,
    /// The section it belongs to (Markdown), or its first line (code) — what a result is titled by.
    pub heading: String,
    pub text: String,
}

/// What a file is, for chunking and for whether it gets vectors (prose always, code when
/// `super::KEY_CODE_VECTORS` allows it — see `super::index::embeddable`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Markdown,
    Text,
    Code,
}

pub fn kind_of(path: &str) -> Kind {
    match path.rsplit('.').next().unwrap_or_default().to_ascii_lowercase().as_str() {
        "md" | "mdx" | "markdown" | "rst" | "adoc" => Kind::Markdown,
        "txt" | "text" | "dbml" | "log" => Kind::Text,
        _ => Kind::Code,
    }
}

/// `text` as chunks, by `path`'s kind.
pub fn chunk(path: &str, text: &str) -> Vec<Chunk> {
    chunk_with(path, text, Cut::Lines)
}

/// The card a code file's vector is made of ([`file_card`]) — `None` for a file that gets no vectors
/// ([`vector_worthy`]), is not code, or has no declarations to tell.
pub fn card_of(path: &str, text: &str) -> Option<String> {
    (kind_of(path) == Kind::Code && vector_worthy(path)).then(|| file_card(path, text)).flatten()
}

/// [`chunk`] with code cut as `cut` says.
pub fn chunk_with(path: &str, text: &str, cut: Cut) -> Vec<Chunk> {
    let kind = kind_of(path);
    if kind != Kind::Code || cut == Cut::Lines {
        return chunk_as(kind, text);
    }
    let decls = declarations(path, text);
    if decls.is_empty() {
        return chunk_as(kind, text);
    }
    let lines: Vec<&str> = text.lines().collect();
    by_symbols(&lines, &decls)
}

/// One declaration, as the code map reads it: 1-based inclusive lines, its first line, and the
/// declaration it sits in (a method's class), by index in the same list.
#[derive(Clone, Debug, PartialEq)]
pub struct Decl {
    pub start: usize,
    pub end: usize,
    pub label: String,
    pub parent: Option<usize>,
}

/// The declarations of a file: tree-sitter's exact ranges and nesting for the languages it parses,
/// the review outline's patterns for the rest — those run to the next declaration and know no
/// nesting, so a member is told by its indentation under a container's line (a Rust `impl`).
pub fn declarations(path: &str, text: &str) -> Vec<Decl> {
    use crate::codemap::extract::{language_of, Lang};
    match language_of(path) {
        None => Vec::new(),
        Some(Lang::Other) => {
            let lines: Vec<&str> = text.lines().collect();
            let mut out: Vec<Decl> = Vec::new();
            // (indent, index) of the declarations still open above the current line.
            let mut open: Vec<(usize, usize)> = Vec::new();
            for symbol in crate::review::outline::declarations(path, text) {
                let indent = lines.get(symbol.start.saturating_sub(1)).map_or(0, |line| line.len() - line.trim_start().len());
                while open.last().is_some_and(|(at, _)| *at >= indent) {
                    open.pop();
                }
                let parent = open.last().map(|(_, index)| *index);
                open.push((indent, out.len()));
                out.push(Decl { start: symbol.start, end: symbol.end, label: symbol.label, parent });
            }
            out
        }
        Some(_) => {
            let facts = crate::codemap::extract::extract(path, text);
            facts.symbols.into_iter().map(|s| Decl { start: s.start as usize, end: s.end as usize, label: s.label, parent: s.parent.map(|p| p as usize) }).collect()
        }
    }
}

/// The comment text of a run of comment lines: markers stripped, attributes and decorators left out.
fn comment_text(lines: &[&str]) -> String {
    lines
        .iter()
        .map(|l| l.trim())
        .filter(|l| !(l.starts_with("#[") || l.starts_with("#!") || l.starts_with('@')))
        .map(|l| l.trim_start_matches(['/', '*', '#', '!', '-', '"']).trim_end_matches(['/', '*']).trim())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// A file told in a few lines, from what the code map reads — no model: its path, its leading
/// comment (a module's doc), and each top-level declaration with the first sentence of its doc
/// comment. One vector per file instead of one per chunk (see the module's doc). `None` for a file
/// with no declarations.
pub fn file_card(path: &str, text: &str) -> Option<String> {
    let decls = declarations(path, text);
    if decls.is_empty() {
        return None;
    }
    let lines: Vec<&str> = text.lines().collect();
    let mut out = String::from(path);
    let head: Vec<&str> = lines.iter().take_while(|l| l.trim().is_empty() || leads(l)).copied().collect();
    let doc = comment_text(&head);
    if !doc.is_empty() {
        out.push('\n');
        out.extend(doc.chars().take(600));
    }
    for decl in decls.iter().filter(|d| d.parent.is_none()) {
        let at = decl.start.saturating_sub(1);
        let mut from = at;
        while from > 0 && leads(lines[from - 1]) {
            from -= 1;
        }
        let doc = comment_text(&lines[from..at]);
        let first = doc.split_inclusive(". ").next().unwrap_or_default().trim();
        out.push('\n');
        out.push_str(decl.label.trim());
        if !first.is_empty() {
            out.push_str(" — ");
            out.extend(first.chars().take(160));
        }
        if out.chars().count() > MAX_CHARS * 3 / 2 {
            break;
        }
    }
    Some(out)
}

/// A comment, doc comment, attribute or decorator line — what belongs to the declaration below it.
fn leads(line: &str) -> bool {
    let t = line.trim_start();
    !t.is_empty() && (t.starts_with("//") || t.starts_with("/*") || t.starts_with('*') || t.starts_with("#[") || t.starts_with("#!") || t.starts_with('@') || t.starts_with('#') || t.starts_with("--") || t.starts_with("\"\"\""))
}

/// A piece in the making: 0-based lines `[from, to)` and its heading.
struct Piece {
    from: usize,
    to: usize,
    heading: String,
}

fn size_of(lines: &[&str], from: usize, to: usize) -> usize {
    lines[from..to].iter().map(|l| l.chars().count() + 1).sum()
}

fn fits(lines: &[&str], from: usize, to: usize) -> bool {
    to - from <= MAX_CODE_LINES && size_of(lines, from, to) <= MAX_CHARS
}

fn heading_of(label: &str, context: &str) -> String {
    let label = label.trim();
    let full = if context.is_empty() { label.to_string() } else { format!("{context} › {label}") };
    full.chars().take(120).collect()
}

/// Code cut at its declarations: see the module's doc.
fn by_symbols(lines: &[&str], decls: &[Decl]) -> Vec<Chunk> {
    let mut pieces = Vec::new();
    cut_range(lines, decls, None, 0, lines.len(), "", &mut pieces);
    // Declarations side by side are grouped into chunks of the window's size — one vector per
    // method would be more vectors than the window made. Where a group closes is decided by the
    // declaration that opens the next one ([`anchors`]), not by how much came before it, so an edit
    // that grows one declaration moves the grouping only up to the next anchor.
    let mut out: Vec<Chunk> = Vec::new();
    let mut group: Option<Piece> = None;
    for piece in pieces {
        let size = size_of(lines, piece.from, piece.to);
        let close = match &group {
            None => false,
            Some(open) => {
                let held = size_of(lines, open.from, open.to);
                open.to != piece.from || held + size > MAX_CHARS || (held >= MERGE_BELOW && (size >= MAX_CHARS / 2 || anchors(&piece.heading)))
            }
        };
        match group.as_mut() {
            Some(open) if !close => open.to = piece.to,
            _ => {
                if let Some(done) = group.take() {
                    push(&mut out, lines, done.from, done.to, 0, &done.heading);
                }
                group = Some(piece);
            }
        }
    }
    if let Some(done) = group {
        push(&mut out, lines, done.from, done.to, 0, &done.heading);
    }
    out
}

/// Whether a declaration opens a new group — a third of them, by their own title: the same
/// declaration always decides the same way wherever it moves in the file.
fn anchors(heading: &str) -> bool {
    let hash = heading.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0100_0000_01b3));
    hash % 3 == 0
}

/// Cuts 0-based lines `[from, to)` at the declarations whose parent is `parent`, each piece's
/// heading under `context` (the container's label).
fn cut_range(lines: &[&str], decls: &[Decl], parent: Option<usize>, from: usize, to: usize, context: &str, out: &mut Vec<Piece>) {
    // The starts of this level's declarations inside the range, each moved up over the comments and
    // attributes right above it.
    let mut starts: Vec<(usize, usize)> = Vec::new();
    for (index, decl) in decls.iter().enumerate() {
        let at = decl.start.saturating_sub(1);
        if decl.parent != parent || at < from || at >= to {
            continue;
        }
        let floor = starts.last().map_or(from, |(start, _)| start + 1);
        let mut start = at;
        while start > floor && leads(lines[start - 1]) {
            start -= 1;
        }
        if starts.last().is_some_and(|(prev, _)| *prev >= start) {
            continue;
        }
        starts.push((start, index));
    }
    let Some(&(first, _)) = starts.first() else {
        window(lines, from, to, context, out);
        return;
    };
    // What comes before the first declaration: imports, a module's doc, a class's fields.
    if first > from {
        let head = lines[from..first].iter().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or_default().to_string();
        let heading = if context.is_empty() { head.chars().take(120).collect() } else { context.chars().take(120).collect() };
        if fits(lines, from, first) {
            out.push(Piece { from, to: first, heading });
        } else {
            window(lines, from, first, context, out);
        }
    }
    for (n, &(start, index)) in starts.iter().enumerate() {
        let end = starts.get(n + 1).map_or(to, |(next, _)| *next);
        let decl = &decls[index];
        let heading = heading_of(&decl.label, context);
        if fits(lines, start, end) {
            out.push(Piece { from: start, to: end, heading });
            continue;
        }
        // Too big: its members (a class's methods) cut it, its own lines first; with none, the
        // window inside it, every piece titled by the declaration.
        let has_members = decls.iter().any(|d| d.parent == Some(index) && d.start.saturating_sub(1) >= start && d.start.saturating_sub(1) < end);
        if has_members {
            cut_range(lines, decls, Some(index), start, end, &heading, out);
        } else {
            window(lines, start, end, &heading, out);
        }
    }
}

/// The window cut ([`Cut::Lines`]) over `[from, to)`, as pieces titled `heading` (or by their first
/// line when there is none).
fn window(lines: &[&str], from: usize, to: usize, heading: &str, out: &mut Vec<Piece>) {
    for chunk in code(&lines[from..to]) {
        let from_line = from + chunk.start_line as usize - 1;
        let to_line = from + chunk.end_line as usize;
        let heading = if heading.is_empty() { chunk.heading } else { heading.to_string() };
        out.push(Piece { from: from_line, to: to_line, heading });
    }
}

/// `text` as chunks of `kind` — for a document that has no file name to tell (a note, a meeting).
pub fn chunk_as(kind: Kind, text: &str) -> Vec<Chunk> {
    let lines: Vec<&str> = text.lines().collect();
    match kind {
        Kind::Markdown => markdown(&lines),
        Kind::Text => paragraphs(&lines, 0, ""),
        Kind::Code => code(&lines),
    }
}

fn joined(lines: &[&str]) -> String {
    lines.join("\n").trim().to_string()
}

fn markdown(lines: &[&str]) -> Vec<Chunk> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut heading = String::new();
    let mut in_fence = false;
    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
        }
        let is_heading = !in_fence && trimmed.starts_with('#') && trimmed.trim_start_matches('#').starts_with(' ');
        if is_heading && index > start {
            out.extend(paragraphs(&lines[start..index], start, &heading));
            start = index;
        }
        if is_heading {
            heading = trimmed.trim_start_matches('#').trim().to_string();
        }
    }
    out.extend(paragraphs(&lines[start..], start, &heading));
    out
}

/// Paragraph-sized pieces of `lines` (which start at line `offset`), none over [`MAX_CHARS`].
fn paragraphs(lines: &[&str], offset: usize, heading: &str) -> Vec<Chunk> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut size = 0;
    for (index, line) in lines.iter().enumerate() {
        let next = size + line.chars().count() + 1;
        let blank = line.trim().is_empty();
        if next > MAX_CHARS && index > start {
            push(&mut out, lines, start, index, offset, heading);
            start = index;
            size = 0;
        } else if blank && size > MAX_CHARS / 2 {
            push(&mut out, lines, start, index, offset, heading);
            start = index + 1;
            size = 0;
            continue;
        }
        size += line.chars().count() + 1;
    }
    push(&mut out, lines, start, lines.len(), offset, heading);
    out
}

fn push(out: &mut Vec<Chunk>, lines: &[&str], from: usize, to: usize, offset: usize, heading: &str) {
    if from >= to {
        return;
    }
    let text = joined(&lines[from..to]);
    if text.is_empty() {
        return;
    }
    // A single line longer than the limit is cut, not dropped.
    let text = if text.chars().count() > MAX_CHARS * 2 { text.chars().take(MAX_CHARS * 2).collect() } else { text };
    out.push(Chunk { start_line: (offset + from + 1) as u32, end_line: (offset + to) as u32, heading: heading.to_string(), text });
}

fn code(lines: &[&str]) -> Vec<Chunk> {
    let mut out = Vec::new();
    let mut start = 0;
    let mut size = 0;
    for (index, line) in lines.iter().enumerate() {
        size += line.chars().count() + 1;
        let span = index + 1 - start;
        let full = size >= MAX_CHARS || span >= MAX_CODE_LINES;
        let gap = line.trim().is_empty() && (size >= MAX_CHARS / 2 || span >= MAX_CODE_LINES / 2);
        if full || gap {
            let heading = lines[start..=index].iter().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or_default();
            let heading: String = heading.chars().take(120).collect();
            push(&mut out, lines, start, index + 1, 0, &heading);
            start = index + 1;
            size = 0;
        }
    }
    if start < lines.len() {
        let heading: String = lines[start..].iter().map(|l| l.trim()).find(|l| !l.is_empty()).unwrap_or_default().chars().take(120).collect();
        push(&mut out, lines, start, lines.len(), 0, &heading);
    }
    out
}

/// A text cut into pieces of about `size` characters, overlapping by `overlap`, each ending where a
/// paragraph, line, sentence or word does when one is near — what retrieval stores, one vector each.
pub fn chunks(text: &str, size: usize, overlap: usize) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    if size == 0 || chars.len() <= size {
        return if text.trim().is_empty() { Vec::new() } else { vec![text.trim().to_string()] };
    }
    let overlap = overlap.min(size / 2);
    let mut out = Vec::new();
    let mut start = 0;
    while start < chars.len() {
        let hard_end = (start + size).min(chars.len());
        let mut end = hard_end;
        if hard_end < chars.len() {
            let window: String = chars[start..hard_end].iter().collect();
            let floor = size / 2;
            for breaker in ["\n\n", "\n", ". ", " "] {
                if let Some(at) = window.rfind(breaker) {
                    let at_chars = window[..at].chars().count() + breaker.chars().count();
                    if at_chars >= floor {
                        end = start + at_chars;
                        break;
                    }
                }
            }
        }
        let piece: String = chars[start..end].iter().collect();
        if !piece.trim().is_empty() {
            out.push(piece.trim().to_string());
        }
        if end >= chars.len() {
            break;
        }
        start = end.saturating_sub(overlap).max(start + 1);
    }
    out
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_is_cut_at_headings_with_their_lines() {
        let text = "# Inventory\n\nIntro line.\n\n## Storage\n\nWe chose SQLite.\n\n## Retention\n\n90 days.\n";
        let chunks = chunk("docs/adr.md", text);
        assert_eq!(chunks.len(), 3);
        assert_eq!(chunks[1].heading, "Storage");
        assert_eq!((chunks[1].start_line, chunks[1].end_line), (5, 8));
        assert!(chunks[1].text.contains("SQLite"));
        assert_eq!(chunks[2].heading, "Retention");
    }

    #[test]
    fn a_heading_inside_a_fence_is_code_not_a_section() {
        let text = "# Doc\n\n```sh\n# not a heading\necho hi\n```\n";
        assert_eq!(chunk("a.md", text).len(), 1);
    }

    #[test]
    fn code_is_cut_into_bounded_windows_that_cover_every_line() {
        let text: String = (1..=301).map(|i| if i % 20 == 0 { String::new() } else { format!("let v{i} = {i};") }).collect::<Vec<_>>().join("\n");
        let chunks = chunk_with("src/a.ts", &text, Cut::Lines);
        assert!(chunks.len() >= 4);
        assert!(chunks.iter().all(|c| c.text.chars().count() <= MAX_CHARS * 2));
        assert!(chunks.iter().all(|c| c.end_line - c.start_line < MAX_CODE_LINES as u32));
        assert_eq!(chunks.last().unwrap().end_line, 301);
        assert_eq!(chunks[0].heading, "let v1 = 1;");
    }

    #[test]
    fn kinds() {
        assert_eq!(kind_of("README.md"), Kind::Markdown);
        assert_eq!(kind_of("notes.txt"), Kind::Text);
        assert_eq!(kind_of("src/main.rs"), Kind::Code);
    }

    /// A TypeScript service of a few methods, each body long enough to stand alone.
    fn service(extra_top: &str, middle_edit: &str) -> String {
        let body = |name: &str| {
            let lines: String = (0..14).map(|i| format!("    const {name}{i} = await this.repository.find{name}({i}, input);\n")).collect();
            format!("  /** Does {name}. */\n  async {name}(input: Input) {{\n{lines}    return input;\n  }}\n\n")
        };
        format!(
            "import {{ Injectable }} from '@nestjs/common';\n{extra_top}\n@Injectable()\nexport class AppointmentService {{\n  constructor(private repository: Repo) {{}}\n\n{}{}{}{}}}\n\nexport function helper(a: number) {{\n  return a{middle_edit} + 1;\n}}\n",
            body("schedule"),
            body("validate"),
            body("ensureIdempotency"),
            body("cancel"),
        )
    }

    fn chunk_with_symbols(path: &str, text: &str) -> Vec<Chunk> {
        chunk_with(path, text, Cut::Symbols)
    }

    fn texts(chunks: &[Chunk]) -> Vec<String> {
        chunks.iter().map(|c| format!("{}\n{}", c.heading, c.text)).collect()
    }

    #[test]
    fn code_is_cut_at_its_declarations_with_their_doc_comments() {
        let chunks = chunk_with("src/appointment.service.ts", &service("", ""), Cut::Symbols);
        let ensure = chunks.iter().find(|c| c.text.contains("async ensureIdempotency")).expect("a piece for the method");
        assert!(ensure.text.starts_with("/** Does ensureIdempotency. */"), "the doc comment rides with its method: {:?}", ensure.text);
        assert!(!ensure.text.contains("async cancel"), "one method per piece when each is big enough");
        assert!(ensure.heading.contains("AppointmentService") && ensure.heading.contains("ensureIdempotency"), "titled by the class and the method: {}", ensure.heading);
        assert_eq!(chunks.last().unwrap().end_line as usize, service("", "").lines().count());
        assert!(chunks.windows(2).all(|w| w[0].end_line < w[1].start_line), "pieces in order, none overlapping");
    }

    /// What the cut is for: lines added above, or one method edited, leave the other pieces' text —
    /// their vectors' key — as it was. The window cut moves them.
    #[test]
    fn an_edit_changes_only_the_pieces_it_touches() {
        let before = texts(&chunk_with_symbols("src/s.ts", &service("", "")));
        let added = texts(&chunk_with_symbols("src/s.ts", &service("import { Other } from './other';\nimport { More } from './more';", "")));
        let new: Vec<&String> = added.iter().filter(|t| !before.contains(t)).collect();
        assert!(new.len() <= 1, "two imports added re-embed the imports' piece alone: {new:#?}");
        let edited = texts(&chunk_with_symbols("src/s.ts", &service("", " * 2")));
        assert_eq!(edited.iter().filter(|t| !before.contains(t)).count(), 1, "an edited function is one new piece");
        // How it compares with the window cut on real edits is measured on a repository's history,
        // not on a fixture: `code_bench::churn_of_the_history`.
    }

    #[test]
    fn a_rust_impl_is_cut_at_its_methods_by_indentation() {
        let method = |name: &str| format!("    /// {name} it.\n    pub fn {name}(&self) -> usize {{\n{}        0\n    }}\n\n", "        let x = self.items.len() + self.other.len() + 1;\n".repeat(20));
        let text = format!("use std::fmt;\n\npub struct Cart {{ items: Vec<u8>, other: Vec<u8> }}\n\nimpl Cart {{\n{}{}}}\n", method("total"), method("count"));
        let chunks = chunk_with("src/cart.rs", &text, Cut::Symbols);
        // The small head of the file (its `use`, the struct) is merged into the first method's piece;
        // the second method is a piece of its own, titled by the `impl` it is in.
        let total = chunks.iter().find(|c| c.text.contains("fn total")).unwrap();
        assert!(!total.text.contains("fn count"));
        let count = chunks.iter().find(|c| c.text.contains("fn count")).unwrap();
        assert!(count.heading.starts_with("impl Cart › pub fn count"), "{}", count.heading);
        assert!(count.text.starts_with("/// count it."), "{}", count.text);
    }

    #[test]
    fn a_file_no_extractor_reads_keeps_the_window() {
        let css = (1..=200).map(|i| format!(".c{i} {{ color: red; }}")).collect::<Vec<_>>().join("\n");
        assert_eq!(chunk_with("a.css", &css, Cut::Symbols), chunk_with("a.css", &css, Cut::Lines));
    }

    /// A code file's vector is made of its card: the path and its top-level declarations — not of
    /// its chunks. A file with nothing to tell, or that gets no vectors, has none.
    #[test]
    fn a_code_file_is_told_by_one_card() {
        let card = card_of("src/appointment.service.ts", &service("", "")).unwrap();
        let lines: Vec<&str> = card.lines().collect();
        assert_eq!(lines[0], "src/appointment.service.ts");
        assert!(lines.iter().any(|l| l.contains("class AppointmentService")), "{card}");
        assert!(lines.iter().any(|l| l.contains("function helper")), "{card}");
        assert!(!card.contains("findschedule"), "a card tells the declarations, not their bodies:\n{card}");
        for (path, text) in [("a.css", ".a { color: red; }\n"), ("docs/adr.md", "# Decision\n\nWe chose X.\n"), ("data/rows.json", "{\"a\": 1}\n")] {
            assert_eq!(card_of(path, text), None, "{path}");
        }
    }

    #[test]
    fn lockfiles_are_not_indexed_and_data_gets_no_vectors() {
        for path in ["pnpm-lock.yaml", "web/package-lock.json", "Cargo.lock", "dist/app.min.js", "dist/app.js.map", "go.sum"] {
            assert!(!indexable(path), "{path}");
            assert!(!vector_worthy(path), "{path}");
        }
        for path in ["reviews/1234/diff.patch", "reviews/1234/findings.json", "icons/logo.svg", "data/rows.csv", "pom.xml"] {
            assert!(indexable(path) && !vector_worthy(path), "{path}: searched by words, no vectors");
        }
        for path in ["src/main.rs", "docs/adr.md", "api/openapi.yaml", "Dockerfile", "src/App.tsx"] {
            assert!(indexable(path) && vector_worthy(path), "{path}");
        }
    }
}
