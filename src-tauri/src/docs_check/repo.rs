//! A document's citations held against a repository: what is on disk, what its last commit had,
//! and what git's history says became of a file that is gone.
//!
//! Two kinds of claim, judged differently. A relative link or an image in a Markdown file of the
//! repository either resolves or is broken — there is nothing to interpret. A path in backticks,
//! and anything a note or an architecture document cites, could as well be an example or another
//! repository's file: it is reported only when git knows that path **was** in this repository and
//! is not any more. That costs the ones git never saw (a typo) and buys silence about examples.
//!
//! Everything asked of git only reads: `ls-tree`, `log`, `show`, `rev-parse`, `hash-object`
//! without `-w`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};

use super::scan::{reduce, Citation, Kind, Scan};
use crate::codemap::resolve::{dir_of, join};
use crate::harness::candidate::git;
use crate::quality::model::Severity;

/// Paths handed to one `git log`: well under any argument limit.
const LOG_CHUNK: usize = 150;
/// New files whose content is compared with a file that left the last commit, to see a move that
/// was not committed yet.
const MAX_MOVED: usize = 400;
/// A file is read to count its lines only below this size.
const MAX_LINES_BYTES: u64 = 2 * 1024 * 1024;

/// What git's history says of a path that is gone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Past {
    /// The commit that removed it, short; empty when it is in the last commit and gone from disk.
    pub commit: String,
    /// Where it went, when the removal was a rename and that file is still there.
    pub now: Option<String>,
}

type History = HashMap<(String, String), (String, Option<Past>)>;
/// What was asked of git, by repository and path. A path found removed stays removed whatever is
/// committed next; one git never saw is asked again once the repository moves on.
static HISTORY: LazyLock<Mutex<History>> = LazyLock::new(Default::default);

pub struct RepoIndex {
    pub root: PathBuf,
    key: String,
    pub git: bool,
    pub head: String,
    /// The files on disk git would track, and their folders.
    files: HashSet<String>,
    dirs: HashSet<String>,
    head_files: HashSet<String>,
    /// First-level names, now or in the last commit: what makes a backticked path read as this
    /// repository's.
    top: HashSet<String>,
    by_name: HashMap<String, Vec<String>>,
    moved: OnceLock<HashMap<String, String>>,
}

fn folders_of<'a>(files: impl Iterator<Item = &'a String>) -> HashSet<String> {
    let mut dirs = HashSet::new();
    for file in files {
        let mut dir = dir_of(file);
        while !dir.is_empty() && dirs.insert(dir.to_string()) {
            dir = dir_of(dir);
        }
    }
    dirs
}

impl RepoIndex {
    /// Reads the repository at `root`: its files, and what its last commit held. Blocking.
    pub fn load(root: &Path) -> RepoIndex {
        let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let root_text = root.to_string_lossy().to_string();
        let head = crate::harness::candidate::head(&root).unwrap_or_default();
        let listed = crate::search::list_files(&root_text).ok();
        let git = listed.is_some() && !head.is_empty();
        let files: HashSet<String> = listed.unwrap_or_else(|| crate::local_agent::tools::plain_walk(&root, 20_000)).into_iter().collect();
        let head_files: HashSet<String> = if git {
            git_read(&root, &["ls-tree", "-r", "-z", "--name-only", "HEAD"]).map(|text| text.split('\0').filter(|f| !f.is_empty()).map(str::to_string).collect()).unwrap_or_default()
        } else {
            HashSet::new()
        };
        let dirs = folders_of(files.iter());
        let top = files.iter().chain(head_files.iter()).filter_map(|f| f.split_once('/').map(|(first, _)| first.to_string())).collect();
        let mut by_name: HashMap<String, Vec<String>> = HashMap::new();
        for file in &files {
            by_name.entry(file.rsplit('/').next().unwrap_or(file).to_string()).or_default().push(file.clone());
        }
        RepoIndex { key: root_text, root, git, head, files, dirs, head_files, top, by_name, moved: OnceLock::new() }
    }

    /// The Markdown files of the repository, sorted. A changelog is left out: its whole job is to
    /// name what is no longer there.
    pub fn documents(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .files
            .iter()
            .filter(|file| {
                let name = file.rsplit('/').next().unwrap_or(file).to_ascii_lowercase();
                let markdown = [".md", ".mdx", ".markdown"].iter().any(|ext| name.ends_with(ext));
                let history = ["changelog", "history", "releases", "release-notes", "release_notes", "news"].iter().any(|stem| name.starts_with(stem));
                markdown && !history
            })
            .cloned()
            .collect();
        out.sort();
        out
    }

    pub fn exists(&self, path: &str) -> bool {
        let path = path.trim_end_matches('/');
        path.is_empty() || self.files.contains(path) || self.dirs.contains(path) || self.root.join(path).exists()
    }

    fn is_file(&self, path: &str) -> bool {
        self.files.contains(path) || self.root.join(path).is_file()
    }

    /// Whether some file of the repository ends in `path`: people write `orders/api.ts` for
    /// `src/orders/api.ts`.
    fn ends_some_file(&self, path: &str) -> bool {
        let name = path.trim_end_matches('/').rsplit('/').next().unwrap_or(path);
        let suffix = format!("/{}", path.trim_end_matches('/'));
        if path.ends_with('/') {
            return self.dirs.iter().any(|dir| dir.ends_with(&suffix));
        }
        self.by_name.get(name).is_some_and(|files| files.iter().any(|file| file.ends_with(&suffix)))
    }

    /// New files by the id git gives their content: a file that left the last commit and whose
    /// bytes are now under another name was moved, committed or not.
    fn moved(&self) -> &HashMap<String, String> {
        self.moved.get_or_init(|| {
            let mut fresh: Vec<&String> = self.files.iter().filter(|f| !self.head_files.contains(*f)).collect();
            fresh.sort();
            fresh.truncate(MAX_MOVED);
            let mut out = HashMap::new();
            if !self.git {
                return out;
            }
            for chunk in fresh.chunks(LOG_CHUNK) {
                let mut args = vec!["hash-object", "--"];
                args.extend(chunk.iter().map(|f| f.as_str()));
                let Ok(text) = git_read(&self.root, &args) else { continue };
                for (file, oid) in chunk.iter().zip(text.lines()) {
                    out.entry(oid.trim().to_string()).or_insert_with(|| (*file).clone());
                }
            }
            out
        })
    }

    /// Asks git, once, what became of each of `paths` (repository-relative; a folder ends in `/`).
    /// Afterwards [`Self::past`] answers from memory.
    pub fn learn(&self, paths: &[String]) {
        if !self.git {
            return;
        }
        let mut unknown: Vec<String> = {
            let Ok(known) = HISTORY.lock() else { return };
            paths.iter().filter(|p| !known.get(&(self.key.clone(), (*p).clone())).is_some_and(|(head, past)| past.is_some() || *head == self.head)).cloned().collect()
        };
        unknown.sort();
        unknown.dedup();
        let mut found: HashMap<String, Option<Past>> = HashMap::new();
        // In the last commit and gone from disk: removed or moved, and not committed yet.
        let mut ask: Vec<String> = Vec::new();
        for path in unknown {
            let folder = path.ends_with('/');
            let in_head = if folder { self.head_files.iter().any(|f| f.starts_with(&path)) } else { self.head_files.contains(&path) };
            if !in_head {
                ask.push(path);
                continue;
            }
            let now = if folder {
                None
            } else {
                git_read(&self.root, &["rev-parse", &format!("HEAD:./{path}")]).ok().and_then(|oid| self.moved().get(oid.trim()).cloned())
            };
            found.insert(path, Some(Past { commit: String::new(), now }));
        }
        let mut renames: HashMap<String, HashMap<String, String>> = HashMap::new();
        for chunk in ask.chunks(LOG_CHUNK) {
            let mut args = vec!["--literal-pathspecs", "-c", "core.quotepath=off", "log", "--diff-filter=D", "--name-only", "--relative", "--format=%x01%h", "--"];
            args.extend(chunk.iter().map(|p| p.trim_end_matches('/')));
            let mut removed: Vec<(String, String)> = Vec::new();
            if let Ok(text) = git_read(&self.root, &args) {
                let mut commit = String::new();
                for line in text.lines() {
                    match line.strip_prefix('\u{1}') {
                        Some(hash) => commit = hash.trim().to_string(),
                        None if !line.trim().is_empty() => removed.push((line.trim().to_string(), commit.clone())),
                        None => {}
                    }
                }
            }
            for path in chunk {
                // The log is newest first: the first removal seen is the last one that happened.
                let hit = if path.ends_with('/') { removed.iter().find(|(file, _)| file.starts_with(path.as_str())) } else { removed.iter().find(|(file, _)| file == path) };
                let Some((_, commit)) = hit else {
                    found.insert(path.clone(), None);
                    continue;
                };
                let renamed = renames.entry(commit.clone()).or_insert_with(|| {
                    git_read(&self.root, &["-c", "core.quotepath=off", "show", "-M", "--name-status", "--diff-filter=R", "--relative", "--format=", commit])
                        .map(|text| {
                            text.lines()
                                .filter_map(|line| {
                                    let mut parts = line.split('\t');
                                    parts.next().filter(|status| status.starts_with('R'))?;
                                    Some((parts.next()?.to_string(), parts.next()?.to_string()))
                                })
                                .collect()
                        })
                        .unwrap_or_default()
                });
                let now = renamed.get(path.as_str()).cloned();
                found.insert(path.clone(), Some(Past { commit: commit.clone(), now }));
            }
        }
        // A file renamed and then renamed again: follow it while git keeps saying where it went.
        for _ in 0..4 {
            let onward: Vec<String> = found.values().flatten().filter_map(|past| past.now.clone()).filter(|now| !self.exists(now) && !found.contains_key(now)).collect();
            if onward.is_empty() {
                break;
            }
            for path in onward {
                let next = git_read(&self.root, &["--literal-pathspecs", "log", "-1", "--diff-filter=D", "--format=%h", "--", &path]).ok().map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
                let now = next.as_ref().and_then(|commit| {
                    let text = git_read(&self.root, &["-c", "core.quotepath=off", "show", "-M", "--name-status", "--diff-filter=R", "--relative", "--format=", commit]).ok()?;
                    text.lines().find_map(|line| {
                        let mut parts = line.split('\t');
                        parts.next().filter(|status| status.starts_with('R'))?;
                        (parts.next()? == path).then(|| parts.next().map(str::to_string)).flatten()
                    })
                });
                found.insert(path, next.map(|commit| Past { commit, now }));
            }
        }
        let resolved: HashMap<String, Option<Past>> = found
            .iter()
            .map(|(path, past)| {
                let mut past = past.clone();
                if let Some(past) = past.as_mut() {
                    let mut now = past.now.clone();
                    for _ in 0..4 {
                        match now.as_ref().filter(|n| !self.exists(n)).and_then(|n| found.get(n)) {
                            Some(Some(next)) => now = next.now.clone(),
                            Some(None) => now = None,
                            None => break,
                        }
                    }
                    past.now = now.filter(|n| self.exists(n));
                }
                (path.clone(), past)
            })
            .collect();
        if let Ok(mut known) = HISTORY.lock() {
            if known.len() > 20_000 {
                known.clear();
            }
            for (path, past) in resolved {
                known.insert((self.key.clone(), path), (self.head.clone(), past));
            }
        }
    }

    /// What [`Self::learn`] found out about `path`.
    pub fn past(&self, path: &str) -> Option<Past> {
        HISTORY.lock().ok()?.get(&(self.key.clone(), path.to_string())).and_then(|(_, past)| past.clone())
    }

    /// The only file of the repository called like `path`'s, when there is exactly one.
    fn namesake(&self, path: &str) -> Option<&str> {
        let name = path.rsplit('/').next().unwrap_or(path);
        match self.by_name.get(name).map(Vec::as_slice) {
            Some([only]) => Some(only.as_str()),
            _ => None,
        }
    }

    fn lines_of(&self, path: &str) -> Option<u32> {
        let full = self.root.join(path);
        let meta = std::fs::metadata(&full).ok()?;
        if !meta.is_file() || meta.len() > MAX_LINES_BYTES {
            return None;
        }
        let bytes = std::fs::read(&full).ok()?;
        if crate::search::looks_binary(&bytes) {
            return None;
        }
        Some(bytes.split(|b| *b == b'\n').count() as u32 - u32::from(bytes.ends_with(b"\n")))
    }
}

fn git_read(root: &Path, args: &[&str]) -> Result<String, String> {
    git(root, args, &[]).map_err(|e| e.message)
}

/// Where a document is, which decides how its citations are read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Home<'a> {
    /// A Markdown file of the repository: its relative links start at its own folder.
    File(&'a str),
    /// A note or an architecture document: it lives outside, so every path starts at the root —
    /// and nothing it cites is a claim about this repository until git says the path was in it.
    Outside,
}

/// One citation that points at something gone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Finding {
    /// `docs:link`, `docs:image`, `docs:path`, `docs:line`, `docs:anchor` or `docs:symbol`.
    pub rule: &'static str,
    pub severity: Severity,
    pub line: u32,
    /// As written in the document.
    pub cited: String,
    pub title: String,
    pub detail: String,
    /// «Qué hacer».
    pub fix: String,
    /// `(from, to)` as they are and would be written in the document, when git knows where the
    /// file went.
    pub replace: Option<(String, String)>,
}

/// How a citation's path reads against the repository.
enum Reading {
    /// It is there, as this repository-relative path.
    There(String),
    /// It is not, read as each of these. `certain`: it can only mean a file of this repository.
    Gone { asked: Vec<String>, certain: bool },
    /// Not this repository's to judge.
    Skip,
}

fn read(index: &RepoIndex, home: Home, citation: &Citation) -> Reading {
    let target = citation.target.as_str();
    let from_root = |path: &str| join("", path.trim_start_matches('/'));
    let from_doc = |path: &str| match home {
        Home::File(doc) => join(dir_of(doc), path),
        Home::Outside => None,
    };
    let mut readings: Vec<String> = Vec::new();
    let certain = match citation.kind {
        Kind::Link | Kind::Image => {
            // A link is relative to its document; `/x` starts at the root, as hosts render it.
            let read = if target.starts_with('/') || home == Home::Outside { from_root(target) } else { from_doc(target) };
            let Some(read) = read else { return Reading::Skip };
            readings.push(read);
            matches!(home, Home::File(_))
        }
        Kind::Path => {
            if target.starts_with("../") {
                let Some(read) = from_doc(target) else { return Reading::Skip };
                readings.push(read);
            } else {
                readings.extend(from_root(target));
                readings.extend(from_doc(target));
            }
            false
        }
        _ => return Reading::Skip,
    };
    let folder = target.ends_with('/');
    let mut asked = Vec::new();
    for read in readings {
        if read.is_empty() {
            return Reading::Skip;
        }
        if index.exists(&read) {
            return Reading::There(read);
        }
        let read = if folder { format!("{read}/") } else { read };
        if !asked.contains(&read) {
            asked.push(read);
        }
    }
    if asked.is_empty() {
        return Reading::Skip;
    }
    if !certain {
        if index.ends_some_file(target.trim_start_matches("./")) {
            return Reading::Skip;
        }
        // Only a path whose first folder is this repository's reads as one of its files.
        asked.retain(|path| path.split('/').next().is_some_and(|first| index.top.contains(first)));
        if asked.is_empty() {
            return Reading::Skip;
        }
    }
    Reading::Gone { asked, certain }
}

/// The paths of `scan` git has to be asked about before [`judge`] can say anything of them.
pub fn wanted(index: &RepoIndex, home: Home, scan: &Scan) -> Vec<String> {
    scan.citations
        .iter()
        .filter_map(|citation| match read(index, home, citation) {
            Reading::Gone { asked, .. } => Some(asked),
            _ => None,
        })
        .flatten()
        .collect()
}

/// `to` (repository-relative) written the way `from` was in a document at `home`: from its own
/// folder when the citation was, from the root otherwise.
fn written_like(home: Home, from: &str, read_as: &str, to: &str) -> String {
    let relative_to_doc = match home {
        Home::File(doc) => !from.starts_with('/') && join(dir_of(doc), from).as_deref() == Some(read_as.trim_end_matches('/')) && join("", from).as_deref() != Some(read_as.trim_end_matches('/')),
        Home::Outside => false,
    };
    if !relative_to_doc {
        let lead = if from.starts_with('/') { "/" } else if from.starts_with("./") { "./" } else { "" };
        return format!("{lead}{to}");
    }
    let Home::File(doc) = home else { return to.to_string() };
    let base: Vec<&str> = dir_of(doc).split('/').filter(|s| !s.is_empty()).collect();
    let target: Vec<&str> = to.split('/').collect();
    let shared = base.iter().zip(&target).take_while(|(a, b)| a == b).count();
    let mut parts: Vec<&str> = vec![".."; base.len() - shared];
    parts.extend(&target[shared..]);
    let path = parts.join("/");
    if from.starts_with("./") && !path.starts_with("..") { format!("./{path}") } else { path }
}

/// Names of code the documents cite, and whether each is still in the code.
pub struct Symbols<'a> {
    pub now: &'a crate::codemap::Snapshot,
    /// The map of the last commit, when it could be read.
    pub before: Option<&'a crate::codemap::Snapshot>,
    /// Names seen declared in this repository while a document cited them, on earlier runs.
    pub remembered: &'a HashSet<String>,
}

impl Symbols<'_> {
    /// Whether `name` was declared in this repository and is nowhere in it now.
    pub fn gone(&self, name: &str) -> bool {
        !self.now.declares(name) && !self.now.mentioned(name) && (self.remembered.contains(name) || self.before.is_some_and(|map| map.declares(name)))
    }
}

/// What `scan` cites that is gone. `sections` gives the anchors of another Markdown file of the
/// repository; `symbols` is absent where names of code are not checked. Call [`RepoIndex::learn`]
/// with [`wanted`] first: a path git was not asked about is not reported.
pub fn judge(index: &RepoIndex, home: Home, scan: &Scan, sections: &dyn Fn(&str) -> Option<Vec<String>>, symbols: Option<&Symbols>) -> Vec<Finding> {
    let mut out: Vec<Finding> = Vec::new();
    for citation in &scan.citations {
        let quoted = format!("`{}`", citation.text);
        match citation.kind {
            Kind::External => continue,
            Kind::Symbol => {
                if symbols.is_some_and(|s| s.gone(&citation.target)) {
                    out.push(Finding {
                        rule: "docs:symbol",
                        severity: Severity::Low,
                        line: citation.line,
                        cited: citation.text.clone(),
                        title: format!("{quoted} ya no está en el código"),
                        detail: format!("El mapa de código tenía «{}» declarado en este repositorio y ya no lo encuentra, ni declarado ni usado.", citation.target),
                        fix: "Si se renombró, escribe el nombre nuevo; si se quitó, quita la mención.".into(),
                        replace: None,
                    });
                }
                continue;
            }
            _ => {}
        }
        // `[x](#section)`: a section of this same document.
        if citation.target.is_empty() {
            if let Some(anchor) = citation.anchor.as_deref().filter(|a| citation.at_line.is_none() && !a.is_empty()) {
                if !scan.anchors.contains(&reduce(anchor)) {
                    out.push(Finding {
                        rule: "docs:anchor",
                        severity: Severity::Low,
                        line: citation.line,
                        cited: citation.text.clone(),
                        title: format!("No hay ninguna sección `#{anchor}` en este documento"),
                        detail: String::new(),
                        fix: "Apunta al título que la reemplazó o quita el enlace.".into(),
                        replace: None,
                    });
                }
            }
            continue;
        }
        match read(index, home, citation) {
            Reading::Skip => {}
            Reading::There(path) => {
                if let Some(wanted) = citation.at_line {
                    if let Some(lines) = index.lines_of(&path).filter(|lines| wanted > *lines) {
                        out.push(Finding {
                            rule: "docs:line",
                            severity: Severity::Low,
                            line: citation.line,
                            cited: citation.text.clone(),
                            title: format!("{quoted} apunta más allá del final del archivo"),
                            detail: format!("{path} tiene {lines} {}.", if lines == 1 { "línea" } else { "líneas" }),
                            fix: "Abre el archivo y cita la línea donde está ahora lo que nombras.".into(),
                            replace: None,
                        });
                    }
                } else if let Some(anchor) = citation.anchor.as_deref().filter(|_| index.is_file(&path)) {
                    if let Some(known) = sections(&path) {
                        if !known.contains(&reduce(anchor)) {
                            out.push(Finding {
                                rule: "docs:anchor",
                                severity: Severity::Low,
                                line: citation.line,
                                cited: citation.text.clone(),
                                title: format!("No hay ninguna sección `#{anchor}` en {path}"),
                                detail: String::new(),
                                fix: "Apunta al título que la reemplazó o quita el ancla.".into(),
                                replace: None,
                            });
                        }
                    }
                }
            }
            Reading::Gone { asked, certain } => {
                let past = asked.iter().find_map(|path| index.past(path).map(|past| (path.clone(), past)));
                if past.is_none() && !certain {
                    continue;
                }
                let read_as = past.as_ref().map(|(path, _)| path.clone()).unwrap_or_else(|| asked[0].clone());
                let (rule, title) = match citation.kind {
                    Kind::Image => ("docs:image", format!("Falta la imagen {quoted}")),
                    Kind::Link => ("docs:link", format!("El enlace a {quoted} no lleva a ningún archivo")),
                    _ => ("docs:path", format!("{quoted} ya no existe en el repositorio")),
                };
                let mut finding = Finding { rule, severity: Severity::Medium, line: citation.line, cited: citation.text.clone(), title, detail: String::new(), fix: String::new(), replace: None };
                match past {
                    Some((_, Past { commit, now: Some(now) })) => {
                        let to = written_like(home, &citation.target, &read_as, &now);
                        let how = if commit.is_empty() { "el mismo contenido está ahora ahí, en un cambio sin commit".to_string() } else { format!("git registra que se renombró en el commit {commit}") };
                        finding.detail = format!("{read_as} → {now}");
                        finding.fix = format!("Cambia `{}` por `{to}`: {how}.", citation.target);
                        finding.replace = Some((citation.target.clone(), to));
                    }
                    Some((_, Past { commit, now: None })) => {
                        finding.detail = if commit.is_empty() { format!("{read_as} estaba en el último commit y ya no está en disco.") } else { format!("{read_as} se quitó en el commit {commit}.") };
                        finding.fix = match index.namesake(&read_as) {
                            Some(only) => format!("Puede que ahora sea `{only}`: es el único archivo con ese nombre. Compruébalo antes de cambiar la cita."),
                            None => "Cita el archivo que lo reemplazó o quita la mención.".into(),
                        };
                    }
                    None => {
                        finding.detail = format!("No hay nada en {read_as}.");
                        finding.fix = match index.namesake(&read_as) {
                            Some(only) => format!("Puede que sea `{only}`: es el único archivo con ese nombre. Compruébalo antes de cambiar el enlace."),
                            None => "Corrige la ruta o quita el enlace.".into(),
                        };
                    }
                }
                out.push(finding);
            }
        }
    }
    out
}

/// «Aplicar»: writes `to` where line `line` of the repository's document `doc` says `from`.
/// Refused unless that is still what the line says and `to` is a file that exists — the fix is
/// checked again when it is applied, not trusted from when it was offered.
pub fn apply(root: &Path, doc: &str, line: u32, from: &str, to: &str) -> Result<(), String> {
    let index = RepoIndex::load(root);
    let doc = join("", doc).filter(|d| index.files.contains(d)).ok_or("ese documento no es un archivo de este repositorio")?;
    if ![".md", ".mdx", ".markdown"].iter().any(|ext| doc.to_ascii_lowercase().ends_with(ext)) {
        return Err("solo se corrigen documentos Markdown".into());
    }
    let reads = [join("", to.trim_start_matches('/')), join(dir_of(&doc), to)];
    if from.is_empty() || !reads.iter().flatten().any(|path| !path.is_empty() && index.exists(path)) {
        return Err(format!("{to} no existe en el repositorio: la cita se deja como está"));
    }
    let full = index.root.join(&doc);
    let text = std::fs::read_to_string(&full).map_err(|e| e.to_string())?;
    let mut changed = false;
    let lines: Vec<String> = text
        .split('\n')
        .enumerate()
        .map(|(number, content)| {
            if number as u32 + 1 == line && content.contains(from) {
                changed = true;
                content.replace(from, to)
            } else {
                content.to_string()
            }
        })
        .collect();
    if !changed {
        return Err("el documento cambió: esa línea ya no dice lo mismo. Vuelve a comprobar la documentación.".into());
    }
    std::fs::write(&full, lines.join("\n")).map_err(|e| e.to_string())
}

#[cfg(test)]
pub mod tests {
    use super::super::scan::scan;
    use super::*;
    use crate::harness::candidate::tests::{commit_all, repo};
    use crate::harness::candidate::Scratch;

    /// A small invented repository, committed.
    pub fn shop(extra: &[(&str, &str)]) -> Scratch {
        let mut files = vec![
            ("README.md", "# Tienda\n\n## Alta de pedido\n\nTexto.\n"),
            ("docs/flow.md", "# Flujo\n\n## Cobro\n"),
            ("docs/img/flow.png", "png"),
            ("orders/api.ts", "export function placeOrder() {}\n"),
            ("orders/model.ts", "export interface OrderLine { id: string }\n"),
            ("billing/invoice.ts", "export const invoiceTotal = () => 1;\n"),
            ("shared/money.ts", "export const money = 1;\n"),
        ];
        files.extend_from_slice(extra);
        repo(&files)
    }

    fn mv(root: &Path, from: &str, to: &str) {
        std::fs::create_dir_all(root.join(to).parent().unwrap()).unwrap();
        std::fs::rename(root.join(from), root.join(to)).unwrap();
    }

    fn found(root: &Path, home: Home, text: &str) -> Vec<Finding> {
        let index = RepoIndex::load(root);
        let scanned = scan(text);
        index.learn(&wanted(&index, home, &scanned));
        let sections = |path: &str| std::fs::read_to_string(index.root.join(path)).ok().map(|text| scan(&text).anchors);
        judge(&index, home, &scanned, &sections, None)
    }

    #[test]
    fn a_broken_link_an_image_and_a_section_are_found_where_the_document_is() {
        let repo = shop(&[]);
        let text = "[flujo](flow.md#cobro) [mal](flow.md#pago) [nada](missing.md) ![d](img/flow.png) ![x](img/gone.png)\n[arriba](../README.md#alta-de-pedido) [raíz](/orders/api.ts) [fuera](../../other/x.md) [aquí](#no-existe)\n";
        let got = found(repo.path(), Home::File("docs/guide.md"), text);
        let said: Vec<(&str, u32, &str)> = got.iter().map(|f| (f.rule, f.line, f.cited.as_str())).collect();
        assert_eq!(said, [("docs:anchor", 1, "flow.md#pago"), ("docs:link", 1, "missing.md"), ("docs:image", 1, "img/gone.png"), ("docs:anchor", 2, "#no-existe")]);
        assert_eq!(got[1].title, "El enlace a `missing.md` no lleva a ningún archivo");
        assert_eq!(got[1].detail, "No hay nada en docs/missing.md.");
        assert!(got[1].replace.is_none());
    }

    #[test]
    fn a_renamed_file_is_offered_as_the_fix_written_the_way_the_citation_was() {
        let repo = shop(&[]);
        let root = repo.path();
        mv(root, "orders/api.ts", "orders/http/routes.ts");
        commit_all(root);
        let got = found(root, Home::File("docs/guide.md"), "Ver [la API](../orders/api.ts) y `orders/api.ts:1`.\n");
        assert_eq!(got.len(), 2, "{got:?}");
        // What is in backticks is read first, then the links.
        assert_eq!((got[0].rule, got[0].replace.clone()), ("docs:path", Some(("orders/api.ts".into(), "orders/http/routes.ts".into()))));
        assert_eq!((got[1].rule, got[1].replace.clone()), ("docs:link", Some(("../orders/api.ts".into(), "../orders/http/routes.ts".into()))));
        assert!(got[1].fix.starts_with("Cambia `../orders/api.ts` por `../orders/http/routes.ts`: git registra que se renombró en el commit "), "{}", got[1].fix);
        assert_eq!(got[1].detail, "orders/api.ts → orders/http/routes.ts");

        // Applying it rewrites that line only, and only while it still says what was found.
        std::fs::write(root.join("docs/guide.md"), "Ver [la API](../orders/api.ts).\nOtra línea con ../orders/api.ts.\n").unwrap();
        assert!(apply(root, "docs/guide.md", 1, "../orders/api.ts", "../orders/nowhere.ts").is_err());
        assert!(apply(root, "../outside.md", 1, "a", "b").is_err());
        apply(root, "docs/guide.md", 1, "../orders/api.ts", "../orders/http/routes.ts").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("docs/guide.md")).unwrap(), "Ver [la API](../orders/http/routes.ts).\nOtra línea con ../orders/api.ts.\n");
        assert!(apply(root, "docs/guide.md", 1, "../orders/api.ts", "../orders/http/routes.ts").unwrap_err().contains("ya no dice lo mismo"));
    }

    #[test]
    fn a_move_that_is_not_committed_yet_is_seen_by_its_content() {
        let repo = shop(&[]);
        let root = repo.path();
        mv(root, "billing/invoice.ts", "billing/documents/invoice.ts");
        let got = found(root, Home::File("README.md"), "La factura está en `billing/invoice.ts`.\n");
        assert_eq!(got.len(), 1, "{got:?}");
        assert_eq!(got[0].replace, Some(("billing/invoice.ts".into(), "billing/documents/invoice.ts".into())));
        assert!(got[0].fix.contains("en un cambio sin commit"), "{}", got[0].fix);
        // Deleted outright, with a namesake nowhere: said, with nothing to offer.
        std::fs::remove_file(root.join("shared/money.ts")).unwrap();
        let got = found(root, Home::File("README.md"), "`shared/money.ts`\n");
        assert_eq!((got[0].detail.as_str(), got[0].replace.clone()), ("shared/money.ts estaba en el último commit y ya no está en disco.", None));
    }

    #[test]
    fn a_backticked_path_git_never_saw_is_an_example_and_is_left_alone() {
        let repo = shop(&[]);
        let got = found(repo.path(), Home::File("README.md"), "Por ejemplo `orders/handlers/create.ts`, `src/app/main.ts`, `api.ts`, `orders/api.ts` y `money.ts:900`. Parcial: `invoice.ts` y `billing/invoice.ts:99`.\n");
        assert_eq!(got.iter().map(|f| (f.rule, f.cited.as_str())).collect::<Vec<_>>(), [("docs:line", "billing/invoice.ts:99")], "{got:?}");
        assert_eq!(got[0].detail, "billing/invoice.ts tiene 1 línea.");
    }

    #[test]
    fn a_note_is_held_only_to_what_git_knows_was_here() {
        let repo = shop(&[]);
        let root = repo.path();
        mv(root, "orders/model.ts", "orders/domain/model.ts");
        commit_all(root);
        // A note's link is not relative to anything here, and its other paths may be another repository's.
        let got = found(root, Home::Outside, "Reunión: revisar `orders/model.ts`, [esto](orders/model.ts), [otro repo](web/src/app.tsx) y `infra/main.tf`.\n");
        assert_eq!(got.iter().map(|f| (f.rule, f.replace.clone())).collect::<Vec<_>>(), [
            ("docs:path", Some(("orders/model.ts".to_string(), "orders/domain/model.ts".to_string()))),
            ("docs:link", Some(("orders/model.ts".to_string(), "orders/domain/model.ts".to_string()))),
        ]);
    }

    #[test]
    fn a_folder_without_git_checks_its_links_and_nothing_it_would_have_to_guess() {
        let dir = Scratch::new("docs-plain").unwrap();
        std::fs::create_dir_all(dir.path().join("docs")).unwrap();
        std::fs::write(dir.path().join("docs/a.md"), "# A\n").unwrap();
        let got = found(dir.path(), Home::File("README.md"), "[a](docs/a.md) [b](docs/b.md) `docs/c.md`\n");
        assert_eq!(got.iter().map(|f| f.cited.as_str()).collect::<Vec<_>>(), ["docs/b.md"]);
    }
}
