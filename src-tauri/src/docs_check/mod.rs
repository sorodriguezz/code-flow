//! «Documentación»: what the documents say of a repository that is no longer true — a link to a
//! file that is gone, a path in backticks that was renamed, a name of code that left the code, an
//! image that is missing.
//!
//! No model reads anything here. A document is scanned as text ([`scan`]), each citation is held
//! against the repository and git's own history ([`repo`]), and what is found is kept as a run of
//! the quality layer (`quality::model::source::DOCS`), one finding per citation with the document
//! and its line.
//!
//! Three kinds of document are read: the repository's Markdown, the workspace's notes, and the
//! architecture documents tied to the repository. The last two live outside it, so they are held
//! to less: a path is reported only when git knows it **was** in this repository. A finding about
//! a note carries `note:<id>` as its path — which is what lets `note_reach` keep the findings of a
//! note in a local-only book away from a cloud engine that asks for a run's findings.
//!
//! Addresses on the web are collected and never fetched from here: that is [`external`], and it
//! runs only when a person asks.

pub mod external;
pub mod repo;
pub mod scan;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::quality::adapt::Verdict;
use crate::quality::model::{Finding, Severity};
use repo::{Home, RepoIndex, Symbols};
use scan::{Kind, Scan};

/// A document larger than this is generated, not written: it is not read.
const MAX_DOC_BYTES: u64 = 512 * 1024;
/// Findings of one run; the rest is counted.
const MAX_FINDINGS: usize = 400;
/// Names of code remembered per repository.
const MAX_REMEMBERED: usize = 5_000;
/// How long a repository's index is reused by the Notes app, which asks once per note opened.
const INDEX_TTL: Duration = Duration::from_secs(20);

/// The path a finding about a note carries.
pub const NOTE_PREFIX: &str = "note:";
/// The path a finding about an architecture document carries.
pub const ARCH_PREFIX: &str = "arch:";

/// A document that lives outside the repository: a note, an architecture document.
#[derive(Debug, Clone)]
pub struct OutsideDoc {
    /// `note:<id>` or `arch:<id>`.
    pub path: String,
    /// Said before each of its findings: «Nota «Plan de cobros»».
    pub label: String,
    pub scan: Scan,
    /// A note in a local-only book. Checked like the rest; nothing of it is ever fetched.
    pub private: bool,
}

/// An address on the web a document cites.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebLink {
    pub doc: String,
    pub line: u32,
    pub url: String,
    pub private: bool,
}

#[derive(Debug, Default)]
pub struct Outcome {
    pub findings: Vec<Finding>,
    /// Findings beyond [`MAX_FINDINGS`], left out.
    pub more: usize,
    /// Markdown files of the repository that were read.
    pub documents: usize,
    /// Notes and architecture documents read.
    pub outside: usize,
    pub citations: usize,
    pub web: Vec<WebLink>,
    pub millis: u64,
}

/// The citations of an outside document that are another repository's: a path that is not in this
/// one and is in one of `siblings` is that one's to check.
fn without_siblings(index: &RepoIndex, mut scan: Scan, siblings: &[PathBuf]) -> Scan {
    if siblings.is_empty() {
        return scan;
    }
    scan.citations.retain(|citation| {
        if !matches!(citation.kind, Kind::Path | Kind::Link | Kind::Image) || citation.target.is_empty() {
            return true;
        }
        let path = citation.target.trim_start_matches("./").trim_start_matches('/');
        index.exists(path) || !siblings.iter().any(|root| root.join(path).exists())
    });
    scan
}

fn memory_file(base: &Path, root: &Path) -> PathBuf {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(root.to_string_lossy().as_bytes());
    let name: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    base.join(format!("{name}.json"))
}

fn remembered(file: &Path) -> HashSet<String> {
    std::fs::read(file).ok().and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok()).map(|names| names.into_iter().collect()).unwrap_or_default()
}

/// The names of code the repository's documents cite that the code map found declared — kept
/// between runs, so that a name which later leaves the code is known to have been in it. Only
/// names still cited are kept: this is not a second index of the code.
fn remember(file: &Path, before: &HashSet<String>, now: HashSet<String>) {
    if *before == now {
        return;
    }
    let mut names: Vec<&String> = now.iter().collect();
    names.sort();
    names.truncate(MAX_REMEMBERED);
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(text) = serde_json::to_vec(&names) {
        let _ = std::fs::write(file, text);
    }
}

fn as_finding(found: repo::Finding, path: &str, label: Option<&str>) -> Finding {
    let title = match label {
        Some(label) => format!("{label}: {}", found.title),
        None => found.title,
    };
    Finding::new(found.severity, title).rule(found.rule).at(path, (found.line > 0).then_some(found.line)).detail(found.detail).fix(found.fix)
}

/// Checks the repository at `root`: its own Markdown, and `outside` — the notes and architecture
/// documents that may cite it. `siblings` are the other repositories of the workspace, `memory`
/// the folder where the names of code seen are remembered (`None`: names are held only against
/// the last commit). Blocking: it reads files and asks git.
pub fn check(root: &Path, outside: &[OutsideDoc], siblings: &[PathBuf], memory: Option<&Path>) -> Outcome {
    let started = Instant::now();
    let index = RepoIndex::load(root);
    let mut out = Outcome::default();

    let mut scans: Vec<(String, Scan)> = Vec::new();
    for doc in index.documents() {
        let full = index.root.join(&doc);
        if std::fs::metadata(&full).map(|m| m.len() > MAX_DOC_BYTES).unwrap_or(true) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&full) else { continue };
        scans.push((doc, scan::scan(&text)));
    }
    out.documents = scans.len();
    let outside: Vec<(&OutsideDoc, Scan)> = outside.iter().map(|doc| (doc, without_siblings(&index, doc.scan.clone(), siblings))).collect();
    out.outside = outside.len();

    // One question to git for every path that is gone, whichever document cites it.
    let mut asked: Vec<String> = Vec::new();
    for (doc, scanned) in &scans {
        asked.extend(repo::wanted(&index, Home::File(doc), scanned));
    }
    for (_, scanned) in &outside {
        asked.extend(repo::wanted(&index, Home::Outside, scanned));
    }
    asked.sort();
    asked.dedup();
    index.learn(&asked);

    // Names of code are checked in the repository's own documents only: a note may well speak of
    // another system's.
    let cited: HashSet<String> = scans.iter().flat_map(|(_, scanned)| scanned.citations.iter()).filter(|c| c.kind == Kind::Symbol).map(|c| c.target.clone()).collect();
    let map = if cited.is_empty() { None } else { crate::codemap::snapshot_now(&index.root.to_string_lossy()).ok().map(|(map, _)| map) };
    let memory = memory.map(|base| memory_file(base, &index.root));
    let known = memory.as_deref().map(remembered).unwrap_or_default();
    let mut last_commit = None;
    if let Some(map) = &map {
        let missing = cited.iter().any(|name| !map.declares(name) && !map.mentioned(name) && !known.contains(name));
        // The last commit's map is only worth building for a name nothing else explains.
        if missing && index.git {
            last_commit = crate::codemap::snapshot_at(&index.root.to_string_lossy(), "HEAD").ok();
        }
        if let Some(file) = &memory {
            let now: HashSet<String> =
                cited.iter().filter(|name| map.declares(name) || known.contains(*name) || last_commit.as_ref().is_some_and(|before| before.declares(name))).cloned().collect();
            remember(file, &known, now);
        }
    }
    let symbols = map.as_ref().map(|map| Symbols { now: map, before: last_commit.as_deref(), remembered: &known });

    let anchors: HashMap<&str, &Vec<String>> = scans.iter().map(|(doc, scanned)| (doc.as_str(), &scanned.anchors)).collect();
    let sections = |path: &str| -> Option<Vec<String>> {
        if let Some(known) = anchors.get(path) {
            return Some((*known).clone());
        }
        let lower = path.to_ascii_lowercase();
        if ![".md", ".mdx", ".markdown"].iter().any(|ext| lower.ends_with(ext)) {
            return None;
        }
        std::fs::read_to_string(index.root.join(path)).ok().map(|text| scan::scan(&text).anchors)
    };

    let dead = external::known_dead(&index.root);
    let mut findings: Vec<Finding> = Vec::new();
    for (doc, scanned) in &scans {
        out.citations += scanned.citations.len();
        findings.extend(repo::judge(&index, Home::File(doc), scanned, &sections, symbols.as_ref()).into_iter().map(|found| as_finding(found, doc, None)));
        for citation in scanned.citations.iter().filter(|c| c.kind == Kind::External) {
            out.web.push(WebLink { doc: doc.clone(), line: citation.line, url: citation.target.clone(), private: false });
        }
    }
    for (doc, scanned) in &outside {
        out.citations += scanned.citations.len();
        findings.extend(repo::judge(&index, Home::Outside, scanned, &sections, None).into_iter().map(|found| as_finding(found, &doc.path, Some(&doc.label))));
        for citation in scanned.citations.iter().filter(|c| c.kind == Kind::External) {
            out.web.push(WebLink { doc: doc.path.clone(), line: citation.line, url: citation.target.clone(), private: doc.private });
        }
    }
    // What the last «Comprobar también enlaces externos» found, while the documents still cite it.
    for link in out.web.iter().filter(|link| !link.private) {
        if let Some(why) = dead.get(&link.url) {
            let label = outside.iter().find(|(doc, _)| doc.path == link.doc).map(|(doc, _)| doc.label.as_str());
            let title = format!("`{}` {why}", link.url);
            findings.push(
                Finding::new(Severity::Low, match label {
                    Some(label) => format!("{label}: {title}"),
                    None => title,
                })
                .rule("docs:external")
                .at(link.doc.clone(), (link.line > 0).then_some(link.line))
                .fix("Abre la dirección: si la página se mudó, cita la nueva; si ya no existe, quita el enlace."),
            );
        }
    }
    findings.sort_by(|a, b| (a.path.starts_with(NOTE_PREFIX) || a.path.starts_with(ARCH_PREFIX), &a.path, a.line).cmp(&(b.path.starts_with(NOTE_PREFIX) || b.path.starts_with(ARCH_PREFIX), &b.path, b.line)));
    out.more = findings.len().saturating_sub(MAX_FINDINGS);
    findings.truncate(MAX_FINDINGS);
    out.findings = findings;
    out.millis = started.elapsed().as_millis() as u64;
    out
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// The outcome as the quality layer keeps it. The summary counts and names nothing: it is shown
/// where the findings of a local-only note are not.
pub fn verdict(outcome: &Outcome) -> Verdict {
    let mut summary = plural(outcome.documents, "documento", "documentos");
    if outcome.outside > 0 {
        summary.push_str(&format!(" y {}", plural(outcome.outside, "nota o documento de arquitectura", "notas y documentos de arquitectura")));
    }
    summary.push_str(&format!(" · {}", plural(outcome.citations, "cita", "citas")));
    if outcome.more > 0 {
        summary.push_str(&format!(" · {} más sin listar", outcome.more));
    }
    Verdict { status: None, summary, findings: outcome.findings.clone() }
}

/// What a workspace keeps outside `project`'s folder that may cite it: the notes it reaches, and
/// the architecture documents made from this repository or naming it as a source.
pub fn outside_docs(conn: &Connection, project: &crate::db::models::Project) -> Vec<OutsideDoc> {
    let mut out = Vec::new();
    let notes: Vec<(String, String, String)> = conn
        .prepare(
            "SELECT id, title, content FROM notes
             WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1)))
               AND deleted_at = '' AND (content LIKE '%`%' OR content LIKE '%](%')",
        )
        .and_then(|mut stmt| stmt.query_map(params![project.workspace_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?.collect())
        .unwrap_or_default();
    for (id, title, content) in notes {
        if content.len() as u64 > MAX_DOC_BYTES {
            continue;
        }
        let scan = scan::scan(&content);
        if scan.citations.is_empty() {
            continue;
        }
        // A lookup that fails must not be what lets a note's addresses out.
        let private = crate::db::meeting_queries::note_is_local_only(conn, &id).unwrap_or(true);
        let title = if title.trim().is_empty() { "sin título".to_string() } else { title.trim().to_string() };
        out.push(OutsideDoc { path: format!("{NOTE_PREFIX}{id}"), label: format!("Nota «{title}»"), scan, private });
    }
    let documents: Vec<(String, String, String, String)> = conn
        .prepare("SELECT id, title, doc, origin_project_id FROM diagrams WHERE workspace_id = ?1 AND format = ?2")
        .and_then(|mut stmt| stmt.query_map(params![project.workspace_id, crate::db::diagram_queries::FORMAT_ARCH], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?.collect())
        .unwrap_or_default();
    let folder = project.local_path.trim_end_matches(['/', '\\']);
    for (id, title, doc, origin) in documents {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&crate::db::diagram_queries::jsonc_to_json(&doc)) else { continue };
        let names_it = value.get("sources").and_then(|s| s.as_array()).into_iter().flatten().any(|source| {
            source.get("kind").and_then(|k| k.as_str()) == Some("repo") && source.get("ref").and_then(|r| r.as_str()).is_some_and(|r| !folder.is_empty() && r.trim_end_matches(['/', '\\']) == folder)
        });
        if origin != project.id && !names_it {
            continue;
        }
        let citations = scan::evidence(&value);
        if citations.is_empty() {
            continue;
        }
        let title = if title.trim().is_empty() { "sin título".to_string() } else { title.trim().to_string() };
        out.push(OutsideDoc { path: format!("{ARCH_PREFIX}{id}"), label: format!("Arquitectura «{title}»"), scan: Scan { citations, anchors: Vec::new() }, private: false });
    }
    out
}

/// The other repositories of `project`'s workspace, by folder.
pub fn siblings(conn: &Connection, project: &crate::db::models::Project) -> Vec<PathBuf> {
    crate::db::queries::list_projects(conn, &project.workspace_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|other| other.id != project.id && !other.local_path.trim().is_empty())
        .map(|other| PathBuf::from(other.local_path))
        .collect()
}

/// Where the names of code seen are remembered.
pub fn memory_dir() -> PathBuf {
    crate::paths::state_dir().join("docs-check")
}

// ------------------------------------------------------------------------------------ one note

/// One citation of a note that points at something gone, for the Notes app to mark.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMark {
    pub line: u32,
    /// As written in the note.
    pub cited: String,
    pub title: String,
    pub detail: String,
    pub fix: String,
    /// The repository that had it.
    pub repository: String,
}

type Indexes = HashMap<PathBuf, (Instant, Arc<RepoIndex>)>;
static INDEXES: LazyLock<Mutex<Indexes>> = LazyLock::new(Default::default);

fn index_for(root: &Path) -> Arc<RepoIndex> {
    if let Some((at, index)) = INDEXES.lock().ok().and_then(|map| map.get(root).cloned()) {
        if at.elapsed() < INDEX_TTL {
            return index;
        }
    }
    let index = Arc::new(RepoIndex::load(root));
    if let Ok(mut map) = INDEXES.lock() {
        map.retain(|_, (at, _)| at.elapsed() < INDEX_TTL);
        map.insert(root.to_path_buf(), (Instant::now(), index.clone()));
    }
    index
}

/// What a note's text cites that is gone from any of `repositories` (name, folder). Blocking.
pub fn check_note(content: &str, repositories: &[(String, PathBuf)]) -> Vec<NoteMark> {
    let scanned = scan::scan(content);
    if !scanned.citations.iter().any(|c| matches!(c.kind, Kind::Path | Kind::Link | Kind::Image)) {
        return Vec::new();
    }
    let mut out: Vec<NoteMark> = Vec::new();
    for (name, root) in repositories {
        if !root.is_dir() {
            continue;
        }
        let index = index_for(root);
        let others: Vec<PathBuf> = repositories.iter().filter(|(_, other)| other != root).map(|(_, other)| other.clone()).collect();
        let scanned = without_siblings(&index, scanned.clone(), &others);
        index.learn(&repo::wanted(&index, Home::Outside, &scanned));
        for found in repo::judge(&index, Home::Outside, &scanned, &|_| None, None) {
            if out.iter().any(|mark| mark.line == found.line && mark.cited == found.cited) {
                continue;
            }
            out.push(NoteMark { line: found.line, cited: found.cited, title: found.title, detail: found.detail, fix: found.fix, repository: name.clone() });
        }
    }
    out.sort_by(|a, b| (a.line, &a.cited).cmp(&(b.line, &b.cited)));
    out
}

#[cfg(test)]
mod tests {
    use super::repo::tests::shop;
    use super::*;
    use crate::harness::candidate::tests::commit_all;

    fn mv(root: &Path, from: &str, to: &str) {
        std::fs::create_dir_all(root.join(to).parent().unwrap()).unwrap();
        std::fs::rename(root.join(from), root.join(to)).unwrap();
    }

    fn said(outcome: &Outcome) -> Vec<(String, Option<u32>, String)> {
        outcome.findings.iter().map(|f| (f.path.clone(), f.line, f.rule.clone())).collect()
    }

    fn note(id: &str, title: &str, text: &str, private: bool) -> OutsideDoc {
        OutsideDoc { path: format!("{NOTE_PREFIX}{id}"), label: format!("Nota «{title}»"), scan: scan::scan(text), private }
    }

    #[test]
    fn a_repository_whose_documents_are_true_has_nothing_to_say() {
        let repo = shop(&[("docs/guide.md", "# Guía\n\nMira [el flujo](flow.md#cobro), `orders/api.ts:1` y `placeOrder()`.\n\n![d](img/flow.png)\n\nhttps://example.com/docs\n")]);
        let outcome = check(repo.path(), &[], &[], None);
        assert!(outcome.findings.is_empty(), "{:?}", outcome.findings);
        assert_eq!(outcome.documents, 3);
        assert_eq!(outcome.web.len(), 1, "a web address is collected, not fetched");
        assert_eq!(verdict(&outcome).status, None);
    }

    #[test]
    fn what_was_renamed_is_found_in_the_repository_a_note_and_an_architecture_document() {
        let repo = shop(&[("docs/guide.md", "# Guía\n\nEl alta está en `orders/api.ts` y el modelo en [model](../orders/model.ts).\n")]);
        let root = repo.path();
        mv(root, "orders/api.ts", "orders/place.ts");
        commit_all(root);
        std::fs::remove_file(root.join("orders/model.ts")).unwrap();
        commit_all(root);

        let plan = note("n1", "Plan de cobros", "Revisar `orders/api.ts` antes del viernes.\n\nY `payments/gateway.ts`, que es de otro sistema.\n", false);
        let evidence = serde_json::json!({ "components": { "api": { "evidence": ["repo:orders/api.ts:1 — alta de pedido", "repo:billing/invoice.ts — totales"] } } });
        let arch = OutsideDoc { path: format!("{ARCH_PREFIX}d1"), label: "Arquitectura «Tienda»".into(), scan: Scan { citations: scan::evidence(&evidence), anchors: vec![] }, private: false };
        let outcome = check(root, &[plan, arch], &[], None);
        assert_eq!(
            said(&outcome),
            [
                ("docs/guide.md".to_string(), Some(3), "docs:path".to_string()),
                ("docs/guide.md".to_string(), Some(3), "docs:link".to_string()),
                ("arch:d1".to_string(), None, "docs:path".to_string()),
                ("note:n1".to_string(), Some(1), "docs:path".to_string()),
            ],
            "{:#?}",
            outcome.findings
        );
        let renamed = &outcome.findings[0];
        assert!(renamed.fix.starts_with("Cambia `orders/api.ts` por `orders/place.ts`: git registra que se renombró en el commit "), "{}", renamed.fix);
        assert!(outcome.findings[3].title.starts_with("Nota «Plan de cobros»: "), "{}", outcome.findings[3].title);
        // Advisory: stale documents never fail a commit.
        let run = crate::quality::NewRun::new(crate::quality::model::source::DOCS, "w", "p").findings(verdict(&outcome).findings);
        assert_eq!(run.verdict(), crate::quality::model::Status::Passed);
        // The summary counts; it names no note.
        assert!(!verdict(&outcome).summary.contains("Plan"), "{}", verdict(&outcome).summary);
    }

    #[test]
    fn a_path_that_is_another_repository_s_is_not_this_one_s_to_report() {
        let repo = shop(&[]);
        let root = repo.path();
        std::fs::remove_file(root.join("orders/model.ts")).unwrap();
        commit_all(root);
        let other = crate::harness::candidate::tests::repo(&[("orders/model.ts", "export const other = 1;\n")]);
        let text = "El modelo: `orders/model.ts`.\n";
        let alone = check(root, &[note("n1", "Modelo", text, false)], &[], None);
        assert_eq!(alone.findings.len(), 1);
        let beside = check(root, &[note("n1", "Modelo", text, false)], &[other.path().to_path_buf()], None);
        assert!(beside.findings.is_empty(), "{:?}", beside.findings);

        let marks = check_note(text, &[("tienda".into(), root.to_path_buf())]);
        assert_eq!(marks.iter().map(|m| (m.line, m.cited.as_str(), m.repository.as_str())).collect::<Vec<_>>(), [(1, "orders/model.ts", "tienda")]);
        assert!(check_note(text, &[("tienda".into(), root.to_path_buf()), ("otra".into(), other.path().to_path_buf())]).is_empty());
        assert!(check_note("Nada que citar.\n", &[("tienda".into(), root.to_path_buf())]).is_empty());
    }

    #[test]
    fn a_name_of_code_is_reported_only_once_it_was_seen_in_the_code() {
        let repo = shop(&[("docs/guide.md", "# Guía\n\nLlama a `placeOrder()` y luego a `invoiceTotal`. Nunca existió `chargeCustomer`.\n")]);
        let root = repo.path();
        let memory = crate::harness::candidate::Scratch::new("docs-check-memory").unwrap();
        let first = check(root, &[], &[], Some(memory.path()));
        assert!(first.findings.is_empty(), "{:?}", first.findings);

        // Removed and committed: the last commit no longer has it — the memory of the first look does.
        std::fs::write(root.join("orders/api.ts"), "export function submitOrder() {}\n").unwrap();
        commit_all(root);
        let second = check(root, &[], &[], Some(memory.path()));
        assert_eq!(second.findings.iter().map(|f| (f.rule.as_str(), f.line, f.title.as_str())).collect::<Vec<_>>(), [("docs:symbol", Some(3), "`placeOrder()` ya no está en el código")]);
        // Still said on the next look, and never of a name that was never there.
        let third = check(root, &[], &[], Some(memory.path()));
        assert_eq!(third.findings.len(), 1);

        // Without a memory, only what the last commit had is known to have been there.
        let blind = check(root, &[], &[], None);
        assert!(blind.findings.is_empty(), "{:?}", blind.findings);
        std::fs::write(root.join("billing/invoice.ts"), "export const total = () => 1;\n").unwrap();
        let uncommitted = check(root, &[], &[], None);
        assert_eq!(uncommitted.findings.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["`invoiceTotal` ya no está en el código"]);
    }

    #[test]
    fn notes_and_architecture_documents_are_read_from_the_workspace() {
        let repo = shop(&[]);
        let root = repo.path().to_string_lossy().to_string();
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x');
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w2', 'Otro', 'book', '#111', 1, 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b1', 'w1', NULL, 'Cuaderno', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, local_only, created_at, updated_at) VALUES ('secret', 'w1', NULL, 'Privado', '', 1, 1, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b2', 'w2', NULL, 'Otro', '', 0, 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('open', 'w1', 'b1', 'Plan', 'Ver `orders/api.ts`.', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('private', 'w1', 'secret', 'Sueldos', 'Ver `billing/invoice.ts` y https://example.com/x', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('plain', 'w1', 'b1', 'Lista', 'Sin citas.', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, deleted_at, created_at, updated_at) VALUES ('gone', 'w1', 'b1', 'Vieja', 'Ver `orders/api.ts`.', 'x', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('theirs', 'w2', 'b2', 'De otro', 'Ver `orders/api.ts`.', 'x', 'x');",
        )
        .unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'tienda', ?1, 'x')", params![root]).unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p2', 'w1', 'otra', '/tmp/docs-check-other', 'x')", []).unwrap();
        let tied = serde_json::json!({ "sources": [{ "kind": "repo", "ref": root }], "components": { "a": { "evidence": ["repo:orders/api.ts — alta"] } } }).to_string();
        let loose = serde_json::json!({ "sources": [{ "kind": "repo", "ref": "/tmp/docs-check-other" }], "components": { "a": { "evidence": ["repo:orders/api.ts — alta"] } } }).to_string();
        for (id, doc, origin) in [("d-tied", &tied, ""), ("d-loose", &loose, ""), ("d-made", &loose, "p1")] {
            conn.execute(
                "INSERT INTO diagrams (id, workspace_id, title, doc, format, origin_project_id, created_at, updated_at) VALUES (?1, 'w1', 'Tienda', ?2, 'arch', ?3, 'x', 'x')",
                params![id, doc, origin],
            )
            .unwrap();
        }
        let project = crate::db::queries::get_project(&conn, "p1").unwrap().unwrap();
        let docs = outside_docs(&conn, &project);
        let mut seen: Vec<(&str, bool)> = docs.iter().map(|d| (d.path.as_str(), d.private)).collect();
        seen.sort();
        assert_eq!(seen, [("arch:d-made", false), ("arch:d-tied", false), ("note:open", false), ("note:private", true)]);
        assert_eq!(siblings(&conn, &project), [PathBuf::from("/tmp/docs-check-other")]);

        // A local-only note is checked like the rest; its web addresses are marked as never to fetch.
        let outcome = check(repo.path(), &docs, &[], None);
        assert!(outcome.web.iter().all(|link| link.private), "{:?}", outcome.web);
    }

    /// `cargo test --lib -- --ignored docs_check::tests::measures_this_repository --nocapture`
    #[test]
    #[ignore]
    fn measures_this_repository() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let memory = crate::harness::candidate::Scratch::new("docs-check-memory").unwrap();
        for round in ["first", "second"] {
            let outcome = check(root, &[], &[], Some(memory.path()));
            println!("{round}: {} ms · {} documents · {} citations · {} findings (+{}) · {} web addresses", outcome.millis, outcome.documents, outcome.citations, outcome.findings.len(), outcome.more, outcome.web.len());
            if round == "second" {
                for finding in outcome.findings.iter().take(40) {
                    println!("  {} {}:{} — {} | {}", finding.rule, finding.path, finding.line.unwrap_or(0), finding.title, finding.fix);
                }
            }
        }
    }
}
