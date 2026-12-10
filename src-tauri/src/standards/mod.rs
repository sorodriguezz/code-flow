//! Engineering standards: what an agent needs to know to write good code in a repository — the
//! fundamentals (clean code, SOLID, testing, errors, security, layers, where files go) and the
//! guidance of each language and framework the repository uses. HDP's engineering packs, ported
//! and extended, plus the person's own edits and additions, under the repository's own rules.
//!
//! Turned on per workspace or per repository, as HDP was (`crate::harness::state_for`).

pub mod active;
pub mod applicability;
pub mod architecture;
pub mod capabilities;
pub mod contract;
pub mod exceptions;
pub mod matching;
pub mod operations;
pub mod precedence;
pub mod rules;
pub mod selection;
pub mod store;
pub mod structure;
pub mod tools;
pub mod verifiers;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::db::models::Project;

/// The standards CodeFlow ships, as files in `library/`.
const BUILTIN: &[(&str, &str)] = &[
    ("project-structure", include_str!("library/project-structure.md")),
    ("clean-code", include_str!("library/clean-code.md")),
    ("solid-design", include_str!("library/solid-design.md")),
    ("layered-architecture", include_str!("library/layered-architecture.md")),
    ("design-patterns", include_str!("library/design-patterns.md")),
    ("error-handling", include_str!("library/error-handling.md")),
    ("testing", include_str!("library/testing.md")),
    ("debugging", include_str!("library/debugging.md")),
    ("security", include_str!("library/security.md")),
    ("api-design", include_str!("library/api-design.md")),
    ("dependencies", include_str!("library/dependencies.md")),
    ("sql-data-access", include_str!("library/sql-data-access.md")),
    ("typescript-types", include_str!("library/typescript-types.md")),
    ("typescript-async", include_str!("library/typescript-async.md")),
    ("nestjs", include_str!("library/nestjs.md")),
    ("react", include_str!("library/react.md")),
    ("java-concurrency", include_str!("library/java-concurrency.md")),
    ("java-testing", include_str!("library/java-testing.md")),
    ("java-transactions", include_str!("library/java-transactions.md")),
    ("python", include_str!("library/python.md")),
    ("distributed-idempotent-consumer", include_str!("library/distributed-idempotent-consumer.md")),
    ("node-retry-deadline", include_str!("library/node-retry-deadline.md")),
    ("rust", include_str!("library/rust.md")),
    ("rust-tokio-blocking", include_str!("library/rust-tokio-blocking.md")),
    ("api-backward-compatible-evolution", include_str!("library/api-backward-compatible-evolution.md")),
    ("benchmarking-methodology", include_str!("library/benchmarking-methodology.md")),
    ("boundary-validation-parse-dont-validate", include_str!("library/boundary-validation-parse-dont-validate.md")),
    ("bounded-queue-backpressure", include_str!("library/bounded-queue-backpressure.md")),
    ("check-then-act-races-node", include_str!("library/check-then-act-races-node.md")),
    ("db-expand-contract-migrations", include_str!("library/db-expand-contract-migrations.md")),
    ("deterministic-tests-time-randomness", include_str!("library/deterministic-tests-time-randomness.md")),
    ("http-idempotency-key", include_str!("library/http-idempotency-key.md")),
    ("keyset-pagination", include_str!("library/keyset-pagination.md")),
    ("lease-fencing-token", include_str!("library/lease-fencing-token.md")),
    ("n-plus-one-batching", include_str!("library/n-plus-one-batching.md")),
    ("node-event-loop-cpu-blocking", include_str!("library/node-event-loop-cpu-blocking.md")),
    ("node-streams-backpressure", include_str!("library/node-streams-backpressure.md")),
    ("optimistic-concurrency-version-check", include_str!("library/optimistic-concurrency-version-check.md")),
    ("sql-injection-dynamic-identifiers", include_str!("library/sql-injection-dynamic-identifiers.md")),
    ("sqlite-transactions-and-busy", include_str!("library/sqlite-transactions-and-busy.md")),
    ("ssrf-outbound-fetch", include_str!("library/ssrf-outbound-fetch.md")),
    ("transactional-outbox", include_str!("library/transactional-outbox.md")),
];
const UNIT_FIELD: &str = "unit";
const DOMAIN_FIELD: &str = "domain";
const STACK_PREFIX_END: &str = "/ (";

/// What HDP is, by the name the person knows it by: without it, «¿conoces HDP?» found nothing to
/// tie the name to, since what the agent was given only said «standards».
pub const ABOUT: &str = "HDP is what the user calls this (Ajustes › Herramientas de IA › HDP, which they turned on here): CodeFlow's engineering standards, which you follow as implementation rules whenever you write code here, in the order of the core rules below. The checks the user approved (lint, types, tests) run on their own after a turn that changed files. When the user asks about HDP, this is it.";

/// The few rules an agent keeps in front of it. The standards are the detail.
pub const CORE_RULES: &str = "\
1. The repository's own rules (AGENTS.md, CLAUDE.md, its skills and templates) win over HDP's conventions and recommendations, never over a MUST of invariant or policy authority: only an exception the rule names or one approved in CodeFlow sets that aside, and you tell the user when the two collide. These standards win over copying existing code that breaks them.
2. Before creating a file or folder, find where its peers live (the repository's layout) and put it beside them, with the same naming. Do not create top-level folders, generic `utils` files or duplicates of an existing folder unless asked.
3. Make the smallest change that does the job: no speculative abstractions, no unrequested refactors or renames, no unrelated cleanup.
4. The obligations that apply to this work come with the turn as the HDP normative profile, and they hold without opening anything; standards_get with a rule or standard id gives the depth (why, procedure, exceptions, sources) when you need it.
5. Never delete, skip or weaken a test or a check to make a change pass.
6. When the change is written, call standards_review once, fix what it shows, and only then say you are done.";

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Standard {
    pub id: String,
    pub title: String,
    pub description: String,
    /// Stack tags it applies to (`typescript`, `nestjs`, …), or `all`.
    pub applies: Vec<String>,
    /// File globs it is about, for the review of a change (`*.ts`). Empty: any change.
    pub files: Vec<String>,
    /// `hdp`, `codeflow` or `custom`.
    pub origin: String,
    /// The whole file: front matter and body, as a person edits it.
    pub text: String,
    /// The body an agent reads.
    pub body: String,
    /// Ships with CodeFlow.
    pub builtin: bool,
    /// A built-in one the person changed.
    pub edited: bool,
    pub hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit: Option<selection::Unit>,
    /// Where it sits in the taxonomy (`security`, `languages.rust.tokio`): the unit's, or its own field.
    pub domain: String,
    /// Its normative rules (`rules::Rule`), each with its own id, version and hash.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<rules::Rule>,
}

/// Reads a standard's file: YAML front matter between `---` lines, then the body.
pub fn parse(text: &str) -> Result<Standard, String> {
    let rest = text.trim_start_matches('\u{feff}').trim_start();
    let rest = rest.strip_prefix("---").ok_or("a standard starts with front matter between --- lines (id, title, description, applies)")?;
    let (head, body) = rest.split_once("\n---").ok_or("the front matter is not closed with a --- line")?;
    let meta = crate::harness::files::yaml_value(head, "the front matter").map_err(|e| e.message)?;
    let field = |k: &str| meta.get(k).and_then(|v| v.as_str()).map(str::trim).unwrap_or_default().to_string();
    let list = |k: &str| -> Vec<String> {
        match meta.get(k) {
            Some(serde_json::Value::Array(items)) => items.iter().filter_map(|v| v.as_str()).map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect(),
            Some(serde_json::Value::String(s)) => s.split(',').map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()).collect(),
            _ => Vec::new(),
        }
    };
    let id = field("id");
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err("id is required: lowercase letters, digits and -".into());
    }
    let title = field("title");
    let description = field("description");
    if title.is_empty() || description.is_empty() {
        return Err("title and description are required".into());
    }
    let mut applies = list("applies");
    if applies.is_empty() {
        applies.push("all".into());
    }
    let body = body.trim_start_matches(['-', '\r']).trim().to_string();
    if body.is_empty() {
        return Err("the standard has no body".into());
    }
    let origin = match field("origin").as_str() {
        "" => "custom".to_string(),
        other => other.to_string(),
    };
    let files = meta
        .get("files")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).map(str::to_string).collect())
        .unwrap_or_default();
    let unit = meta.get(UNIT_FIELD).cloned().map(serde_json::from_value::<selection::Unit>).transpose().map_err(|error| error.to_string())?;
    if let Some(unit) = &unit {
        unit.validate()?;
        if contract::is_procedural(&body) {
            let problems = contract::problems_of(&body, unit.signals.len());
            if !problems.is_empty() {
                return Err(problems.join("; "));
            }
        }
    }
    let rules = rules::parse_rules(&meta)?;
    let domain = unit.as_ref().map_or_else(|| field(DOMAIN_FIELD), |unit| unit.domain.clone());
    let hash = crate::harness::sha256(text.as_bytes());
    Ok(Standard { id, title, description, applies, files, origin, text: text.to_string(), body, builtin: false, edited: false, hash, unit, domain, rules })
}

/// Where the person's edits and own standards are kept, one file per id.
pub fn user_dir() -> PathBuf {
    crate::paths::state_dir().join("standards")
}

/// Every standard: CodeFlow's, with the person's edits over them, then the person's own.
///
/// **Parsed once, then kept while the person's folder stays as it was.** Parsing the catalogue
/// costs about half a second (measured 2026-12-09: 420–580 ms) and a chat turn asks for it twice —
/// `chat_brief` and `selection::Prepared::for_project` — *inside* `claude_cmd`'s `Db` lock. That
/// was the second the connection was held on every message, and every sync command meanwhile —
/// `set_setting` on a repository or workspace switch — froze the window waiting for it.
///
/// Built-in texts are compiled in, so only the folder can change what this returns; its
/// [`folder_signature`] (each file's name, length and modification time) is the whole cache key.
/// Saving, resetting or hand-editing a file there changes it, and the next call parses again.
pub fn catalog() -> Vec<Standard> {
    static CACHE: std::sync::Mutex<Option<(FolderSignature, Vec<Standard>)>> = std::sync::Mutex::new(None);
    let dir = user_dir();
    let signature = folder_signature(&dir);
    if let Ok(held) = CACHE.lock() {
        if let Some((_, standards)) = held.as_ref().filter(|(kept, _)| *kept == signature) {
            return standards.clone();
        }
    }
    let standards = catalog_in(&dir);
    if let Ok(mut held) = CACHE.lock() {
        *held = Some((signature, standards.clone()));
    }
    standards
}

type FolderSignature = Vec<(std::ffi::OsString, u64, Option<std::time::SystemTime>)>;

/// What [`catalog`]'s cache is keyed on: every entry of `dir`, sorted, with its length and
/// modification time. A missing folder is the empty signature, like an empty one.
fn folder_signature(dir: &Path) -> FolderSignature {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: FolderSignature = entries
        .flatten()
        .map(|entry| {
            let meta = entry.metadata().ok();
            (entry.file_name(), meta.as_ref().map_or(0, |m| m.len()), meta.and_then(|m| m.modified().ok()))
        })
        .collect();
    out.sort();
    out
}

pub fn catalog_in(dir: &Path) -> Vec<Standard> {
    let mut out: Vec<Standard> = Vec::new();
    for (id, text) in BUILTIN {
        let edited = std::fs::read_to_string(dir.join(format!("{id}.md"))).ok().and_then(|t| parse(&t).ok()).filter(|s| s.id == *id);
        match edited {
            Some(mut s) => {
                s.builtin = true;
                s.edited = true;
                out.push(s);
            }
            None => {
                if let Ok(mut s) = parse(text) {
                    s.builtin = true;
                    out.push(s);
                }
            }
        }
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        let mut own: Vec<Standard> = entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "md"))
            .filter_map(|e| std::fs::read_to_string(e.path()).ok())
            .filter_map(|t| parse(&t).ok())
            .filter(|s| !BUILTIN.iter().any(|(id, _)| *id == s.id))
            .collect();
        own.sort_by(|a, b| a.title.cmp(&b.title));
        out.extend(own);
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct Rejected {
    pub file: String,
    pub reason: String,
}

/// Standards in `dir` (the person's edits and own files) that [`parse`] refuses, with why: they stay out
/// of [`catalog_in`], and are told, never dropped without a word.
pub fn rejected_in(dir: &Path) -> Vec<Rejected> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<Rejected> = entries
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|extension| extension == "md"))
        .filter_map(|entry| {
            let file = entry.file_name().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(entry.path()).ok()?;
            parse(&text).err().map(|reason| Rejected { file, reason })
        })
        .collect();
    out.sort_by(|a, b| a.file.cmp(&b.file));
    out
}

/// Saves a standard the person wrote or edited. A built-in id keeps its id: the edit replaces it
/// until it is reset.
pub fn save_in(dir: &Path, text: &str, replacing: Option<&str>) -> Result<Standard, String> {
    let standard = parse(text)?;
    if let Some(old) = replacing.filter(|o| *o != standard.id) {
        if BUILTIN.iter().any(|(id, _)| *id == old) {
            return Err(format!("the id of a built-in standard stays «{old}»"));
        }
        let _ = std::fs::remove_file(dir.join(format!("{old}.md")));
    }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{}.md", standard.id)), text).map_err(|e| e.to_string())?;
    Ok(standard)
}

/// Removes the person's file for `id`: a built-in one goes back to CodeFlow's text, an own one is deleted.
pub fn reset_in(dir: &Path, id: &str) -> Result<(), String> {
    if !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err("invalid id".into());
    }
    match std::fs::remove_file(dir.join(format!("{id}.md"))) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// The text of a built-in standard as CodeFlow ships it.
#[cfg(test)]
pub fn builtin_text(id: &str) -> Option<&'static str> {
    BUILTIN.iter().find(|(i, _)| *i == id).map(|(_, t)| *t)
}

/// The stack of a repository as tags a standard's `applies` names: `typescript`, `nestjs`, `java`…
pub fn stack_tags(root: &Path) -> BTreeSet<String> {
    let mut tags = BTreeSet::new();
    for line in crate::team::designer::stack_of(root) {
        let labels = line.split_once(STACK_PREFIX_END).map_or(line.as_str(), |(_, labels)| labels);
        for label in labels.split([',', ';']) {
            let tag: String = label.trim().to_lowercase().chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            if tag.is_empty() {
                continue;
            }
            match tag.as_str() {
                "springboot" => {
                    tags.insert("spring".into());
                }
                "reactnative" => {
                    tags.insert("react".into());
                }
                "typescript" => {
                    tags.insert("javascript".into());
                }
                _ => {}
            }
            tags.insert(tag);
        }
    }
    tags
}

/// The stack as a person reads it: `TypeScript, NestJS, Prisma`.
pub fn stack_labels(root: &Path) -> Vec<String> {
    crate::team::designer::stack_of(root)
}

pub fn applies_to(standard: &Standard, tags: &BTreeSet<String>) -> bool {
    standard.applies.iter().any(|a| a == "all" || tags.contains(a))
}

pub fn off_key(project_id: &str) -> String {
    format!("standards.off.{project_id}")
}

/// The standards a person turned off for a repository.
pub fn turned_off(conn: &rusqlite::Connection, project_id: &str) -> BTreeSet<String> {
    crate::db::queries::get_setting(conn, &off_key(project_id))
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
        .into_iter()
        .collect()
}

pub fn set_turned_off(conn: &rusqlite::Connection, project_id: &str, id: &str, off: bool) -> rusqlite::Result<()> {
    let mut set = turned_off(conn, project_id);
    if off {
        set.insert(id.to_string());
    } else {
        set.remove(id);
    }
    let list: Vec<&String> = set.iter().collect();
    crate::db::queries::set_setting(conn, &off_key(project_id), &serde_json::to_string(&list).unwrap_or_else(|_| "[]".into()))
}

/// The standards that apply to a repository: its stack's, minus what the person turned off.
pub fn for_repository(conn: &rusqlite::Connection, project: &Project) -> Vec<Standard> {
    let tags = stack_tags(Path::new(&project.local_path));
    let off = turned_off(conn, &project.id);
    catalog().into_iter().filter(|s| applies_to(s, &tags) && !off.contains(&s.id)).collect()
}

/// A skill the repository brings itself (`.ai/skills/<name>/SKILL.md`, `.agents/skills/…`): its
/// id (`repo:<name>`), description and file.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSkill {
    pub id: String,
    pub description: String,
    pub path: String,
}

pub fn repo_skills(root: &Path) -> Vec<RepoSkill> {
    let mut out = Vec::new();
    for base in [".ai/skills", ".agents/skills"] {
        let Ok(entries) = std::fs::read_dir(root.join(base)) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let file = entry.path().join("SKILL.md");
            let Ok(text) = std::fs::read_to_string(&file) else { continue };
            let description = text
                .lines()
                .find_map(|l| l.trim().strip_prefix("description:"))
                .map(|d| d.trim().trim_matches('"').to_string())
                .unwrap_or_default();
            out.push(RepoSkill { id: format!("repo:{}", entry.file_name().to_string_lossy()), description, path: format!("{base}/{}/SKILL.md", entry.file_name().to_string_lossy()) });
        }
    }
    out
}

/// The repository's own rule files an agent should read, when they exist.
pub fn rule_files(root: &Path) -> Vec<&'static str> {
    ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md", "CONTRIBUTING.md"].into_iter().filter(|f| root.join(f).is_file()).collect()
}

/// Lines of a repository's architecture rules a run is told: the index is short on purpose.
const MAX_RULES_TOLD: usize = 16;

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        text.to_string()
    } else {
        format!("{}…", text.chars().take(limit).collect::<String>())
    }
}

/// What the code map server's instructions carry for a run in `home` (its repository) — or, for a
/// workspace chat, `repositories` (each with standards on). Short on purpose: the index, not the
/// standards.
pub fn instructions(conn: &rusqlite::Connection, home: Option<&Project>, repositories: &[Project]) -> String {
    let mut out = format!("\n\n[HDP — CodeFlow's engineering standards]\n{ABOUT}\nCore rules:\n{CORE_RULES}\n");
    let shown: Vec<&Project> = match home {
        Some(p) => vec![p],
        None => repositories.iter().collect(),
    };
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let mut index = Vec::new();
    for project in &shown {
        for s in for_repository(conn, project) {
            if seen.insert(s.id.clone()) {
                index.push(format!("- {} — {}", s.id, clip(&s.description, 150)));
            }
        }
    }
    if !index.is_empty() {
        out.push_str("\nStandards that apply here (open with standards_get before writing that kind of code):\n");
        out.push_str(&index.join("\n"));
        out.push('\n');
    }
    match home {
        Some(project) => {
            let root = Path::new(&project.local_path);
            let skills = repo_skills(root);
            if !skills.is_empty() {
                out.push_str("\nThe repository's own skills (they win over the standards; open with standards_get):\n");
                for s in skills.iter().take(20) {
                    out.push_str(&format!("- {} — {}\n", s.id, clip(&s.description, 120)));
                }
            }
            let rules = rule_files(root);
            if !rules.is_empty() {
                out.push_str(&format!("\nRepository rules to follow: {} (read them whole; they win over the standards).\n", rules.join(", ")));
            }
            if let Some(layout) = structure::layout_of(root) {
                let summary = structure::summary(&layout);
                if !summary.is_empty() {
                    out.push_str("\nWhere each kind of file lives in this repository (follow it for new files):\n");
                    out.push_str(&summary);
                    out.push('\n');
                }
            }
            let rules = crate::harness::architecture::status(conn, project);
            if rules.approved && !rules.rules.rules.is_empty() {
                out.push_str("\nArchitecture rules of this repository (which module may import which; verify_changes checks every import against them, and only a person changes them):\n");
                out.push_str(&architecture::describe(&rules.rules).into_iter().take(MAX_RULES_TOLD).collect::<Vec<_>>().join("\n"));
                out.push('\n');
            }
        }
        None if !repositories.is_empty() => {
            let names: Vec<&str> = repositories.iter().map(|p| p.name.as_str()).collect();
            out.push_str(&format!(
                "\nRepositories with standards on: {}. Before creating files in one, call standards_structure with its name to see where each kind of file lives, and read its AGENTS.md if it has one.\n",
                names.join(", ")
            ));
        }
        None => {}
    }
    out
}

/// What a chat's turn carries of HDP, once to a session: what it is, its rules in order of
/// precedence, and the ids of the standards that apply — the rest on demand (`standards_get` with
/// no ids gives [`instructions`]: each standard's summary, the skills and the layout). A third of
/// the whole index: the user asked for a chat that knows HDP and follows it at the least cost.
pub fn brief(conn: &rusqlite::Connection, home: Option<&Project>, repositories: &[Project]) -> String {
    let mut out = format!("\n\n[HDP — CodeFlow's engineering standards]\n{ABOUT}\nCore rules:\n{CORE_RULES}\n");
    let shown: Vec<&Project> = match home {
        Some(p) => vec![p],
        None => repositories.iter().collect(),
    };
    let mut seen: BTreeSet<String> = BTreeSet::new();
    let ids: Vec<String> = shown.iter().flat_map(|p| for_repository(conn, p)).filter(|s| s.unit.is_none() && seen.insert(s.id.clone())).map(|s| s.id).collect();
    if !ids.is_empty() {
        out.push_str(&format!("Standards here: {}. standards_get with their ids opens them; with no ids it gives what each one covers, the repository's skills and where each kind of file lives.\n", ids.join(", ")));
    }
    let rejected = rejected_in(&user_dir());
    if !rejected.is_empty() {
        let told: Vec<String> = rejected.iter().map(|r| format!("{} ({})", r.file, r.reason)).collect();
        out.push_str(&format!("Standards CodeFlow refused to load, so they are not applied: {}. The person can fix or reset them in Ajustes.\n", told.join("; ")));
    }
    match home {
        Some(project) => {
            let root = Path::new(&project.local_path);
            let rules = rule_files(root);
            if !rules.is_empty() {
                out.push_str(&format!("Repository rules, above HDP's conventions and recommendations: {} (read them whole before changing code).\n", rules.join(", ")));
            }
            let skills: Vec<String> = repo_skills(root).into_iter().take(20).map(|s| s.id).collect();
            if !skills.is_empty() {
                out.push_str(&format!("The repository's own skills, above HDP's conventions and recommendations: {}.\n", skills.join(", ")));
            }
            let arch = crate::harness::architecture::status(conn, project);
            if arch.approved && !arch.rules.rules.is_empty() {
                out.push_str("It has approved architecture rules (which module may import which): standards_get with no ids lists them, and verify_changes checks them.\n");
            }
        }
        None if !repositories.is_empty() => {
            let names: Vec<&str> = repositories.iter().map(|p| p.name.as_str()).collect();
            out.push_str(&format!("Repositories with HDP on: {}. Before creating files in one, call standards_structure with its name, and read its AGENTS.md if it has one.\n", names.join(", ")));
        }
        None => {}
    }
    out
}

pub fn chat_brief(conn: &rusqlite::Connection, home: Option<&Project>, repositories: &[Project], tools: bool) -> String {
    const OFF: &str = "";
    const NO_TOOLS_RULES: &str = "\n\nHDP engineering standards apply. Follow the repository's rules and existing layout, keep changes proportional, preserve every test, and report checks you could not run.\n";
    if home.is_none() && repositories.is_empty() {
        return OFF.to_string();
    }
    if tools {
        return brief(conn, home, repositories);
    }
    let mut note = NO_TOOLS_RULES.to_string();
    if let Some(project) = home {
        let root = Path::new(&project.local_path);
        let rules = rule_files(root);
        if !rules.is_empty() {
            let names = rules.join(", ");
            note.push_str(&format!("Read the repository's rules before editing ({names}). They take precedence.\n"));
        }
    }
    note
}

/// The "do not" and "verify" sections of a standard: what a review holds a change against.
pub fn checklist(standard: &Standard) -> String {
    let mut out = Vec::new();
    let mut keep = false;
    for line in standard.body.lines() {
        if let Some(heading) = line.strip_prefix("## ") {
            let h = heading.trim().to_lowercase();
            keep = h.starts_with("no hagas") || h.starts_with("verifica") || h.starts_with("do not") || h.starts_with("verify") || h.starts_with("contraejemplos") || h.starts_with("cuándo no");
            if keep {
                out.push(format!("{}:", heading.trim()));
            }
            continue;
        }
        if keep && !line.trim().is_empty() {
            out.push(line.to_string());
        }
    }
    out.join("\n")
}

/// Whether a standard is about a changed file: its globs, or any file when it names none.
pub fn about_files(standard: &Standard, changed: &[String]) -> bool {
    if standard.files.is_empty() {
        return true;
    }
    changed.iter().any(|file| {
        let name = file.rsplit('/').next().unwrap_or(file);
        standard.files.iter().any(|glob| {
            globset::Glob::new(glob).map(|g| {
                let m = g.compile_matcher();
                m.is_match(name) || m.is_match(file)
            })
            .unwrap_or(false)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_builtin_standard_parses_and_is_short() {
        for (id, text) in BUILTIN {
            let s = parse(text).unwrap_or_else(|e| panic!("{id}: {e}"));
            assert_eq!(&s.id, id);
            assert!(!checklist(&s).is_empty(), "{id} has no checklist");
            if !contract::is_procedural(&s.body) {
                assert!(s.body.len() < contract::contract().legacy_body_max_bytes, "{id} is too long for one activation: {} bytes", s.body.len());
            }
            assert!(s.description.len() < 220, "{id}: the index line is too long");
        }
    }

    #[test]
    fn a_unit_that_fails_the_contract_is_refused_out_loud() {
        let dir = crate::harness::candidate::Scratch::new("standards-rejected").unwrap();
        let broken = builtin_text("lease-fencing-token").unwrap().replace("## Casos límite", "## Otros");
        assert!(parse(&broken).unwrap_err().contains("missing section \"## Casos límite\""));
        std::fs::write(dir.path().join("lease-fencing-token.md"), &broken).unwrap();
        let rejected = rejected_in(dir.path());
        assert_eq!(rejected.len(), 1);
        assert_eq!(rejected[0].file, "lease-fencing-token.md");
        assert!(catalog_in(dir.path()).iter().any(|s| s.id == "lease-fencing-token" && !s.edited), "the built-in text still serves");
    }

    #[test]
    fn rust_and_javascript_validators_agree() {
        if !crate::evals::fixtures::node_available() {
            return;
        }
        let valid = builtin_text("lease-fencing-token").unwrap().to_string();
        let filler = "x".repeat(contract::contract().body_max_chars);
        let variants: Vec<(&str, String)> = vec![
            ("valid", valid.clone()),
            ("missing section", valid.replace("## Casos límite", "## Otros")),
            ("body too long", format!("{valid}\n{filler}\n")),
            ("no code in the counterexample", valid.replace("## Contraejemplo\n```js\n", "## Contraejemplo\n").replace("```\nRompe", "\nRompe")),
            ("one signal group", valid.replacen("\n    - [expira", "\n    # [expira", 1)),
            ("invariant too long", valid.replacen("  invariant: ", &format!("  invariant: {filler} "), 1)),
        ];
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/src/standards/validate-units.mjs");
        let dir = crate::harness::candidate::Scratch::new("standards-conformance").unwrap();
        let accepted: Vec<&str> = variants.iter().filter(|(_, text)| parse(text).is_ok()).map(|(name, _)| *name).collect();
        assert_eq!(accepted, ["valid"], "every variant but the first breaks one rule");
        for (name, text) in variants {
            let path = dir.path().join("unit.md");
            std::fs::write(&path, &text).unwrap();
            let node = std::process::Command::new("node").arg(script).arg("--file").arg(&path).output().unwrap();
            let rust_valid = parse(&text).is_ok();
            assert_eq!(rust_valid, node.status.success(), "{name}: rust {rust_valid}, node {}: {}", node.status.success(), String::from_utf8_lossy(&node.stdout));
        }
    }

    #[test]
    fn rust_and_javascript_agree_on_rules_and_their_hashes() {
        if !crate::evals::fixtures::node_available() {
            return;
        }
        const SEC_001_REVIEW: &str = "review: { reviewed_at: \"2026-12-09\", basis: \"verified-source\", outcome: \"corrected\"";
        const SEC_002_EXCEPTION: &str = "requires: \"que no sea una credencial válida de ningún entorno\" }";
        let valid = builtin_text("security").unwrap().to_string();
        let filler = "x".repeat(rules::contract().statement_max_chars);
        let long_note = "n".repeat(rules::contract().review_note_max_chars + 1);
        let suspended = valid.replacen("    version: \"1.1.0\"", "    version: \"1.1.0\"\n    status: \"suspended\"", 1).replacen(SEC_001_REVIEW, "review: { reviewed_at: \"2026-12-09\", basis: \"pending-verification\", outcome: \"suspended\"", 1);
        let accepted: Vec<(&str, String)> = vec![
            ("valid", valid.clone()),
            ("decomposed accent", valid.replacen("No construyas SQL", "No construyas SQL ni nada que se diseñe", 1).replacen("ñe", "n\u{303}e", 1)),
            ("emoji and astral text", valid.replacen("No construyas SQL", "No construyas 🔒 SQL 𝒳", 1)),
            ("a tab inside the statement", valid.replacen("No construyas SQL", "No construyas\tSQL", 1)),
            ("all and any together", valid.replacen("applies: { any: [\"operation:sql\"", "applies: { all: [\"stack:typescript\"], any: [\"operation:sql\"", 1)),
            ("suspended with its review", suspended.clone()),
            ("active said explicitly", valid.replacen("    version: \"1.1.0\"", "    version: \"1.1.0\"\n    status: \"active\"", 1)),
        ];
        let refused: Vec<(&str, String)> = vec![
            ("bad id", valid.replacen("id: \"HDP-SEC-001\"", "id: \"SEC-1\"", 1)),
            ("unknown severity", valid.replacen("severity: \"MUST_NOT\"", "severity: \"NEVER\"", 1)),
            ("advisory authority on a MUST", valid.replacen("authority: \"invariant\"", "authority: \"preference\"", 1)),
            ("statement too long", valid.replacen("statement: \"No construyas", &format!("statement: \"{filler} No construyas"), 1)),
            ("unknown verifier", valid.replacen("\"structural:sql-concatenation\"", "\"structural:nope\"", 1)),
            ("unknown operation", valid.replacen("\"operation:sql\"", "\"operation:quantum\"", 1)),
            ("unknown field", valid.replacen("    version: \"1.1.0\"", "    version: \"1.1.0\"\n    color: \"red\"", 1)),
            ("duplicate id", valid.replacen("id: \"HDP-SEC-002\"", "id: \"HDP-SEC-001\"", 1)),
            ("version that is not SemVer", valid.replacen("version: \"1.1.0\"", "version: \"1.1\"", 1)),
            ("a package range that is not SemVer", valid.replacen("\"operation:sql\"", "\"package:pg@>>8\"", 1)),
            ("an exception with nothing required", valid.replacen(SEC_002_EXCEPTION, "requires: \"\" }", 1)),
            ("a rule that supersedes itself", valid.replacen("    related: [\"HDP-SEC-007\"", "    supersedes: [\"HDP-SEC-001\"]\n    related: [\"HDP-SEC-007\"", 1)),
            ("unknown status", valid.replacen("    version: \"1.1.0\"", "    version: \"1.1.0\"\n    status: \"retired\"", 1)),
            ("suspended with an outcome that does not say so", valid.replacen("    version: \"1.1.0\"", "    version: \"1.1.0\"\n    status: \"suspended\"", 1)),
            ("an unverified claim kept as a MUST NOT", valid.replacen(SEC_001_REVIEW, "review: { reviewed_at: \"2026-12-09\", basis: \"pending-verification\", outcome: \"corrected\"", 1)),
            ("an incorrect rule left active", valid.replacen(SEC_001_REVIEW, "review: { reviewed_at: \"2026-12-09\", basis: \"incorrect\", outcome: \"corrected\"", 1)),
            ("a review date that is not a date", valid.replacen(SEC_001_REVIEW, &SEC_001_REVIEW.replace("2026-12-09", "9 de diciembre"), 1)),
            ("a review note too long", valid.replacen("note: \"OWASP SQLi", &format!("note: \"{long_note} OWASP SQLi"), 1)),
            ("an unknown review basis", valid.replacen(SEC_001_REVIEW, &SEC_001_REVIEW.replace("verified-source", "intuition"), 1)),
        ];
        let script = concat!(env!("CARGO_MANIFEST_DIR"), "/src/standards/validate-units.mjs");
        let dir = crate::harness::candidate::Scratch::new("rules-conformance").unwrap();
        let path = dir.path().join("security.md");
        let expectations = accepted.iter().map(|(name, text)| (name, text, true)).chain(refused.iter().map(|(name, text)| (name, text, false)));
        for (name, text, expected) in expectations {
            assert!(*name == "valid" || text != &valid, "{name}: the replacement did not apply");
            std::fs::write(&path, text).unwrap();
            let node = std::process::Command::new("node").arg(script).arg("--file").arg(&path).output().unwrap();
            let rust_valid = parse(text).is_ok();
            assert_eq!(rust_valid, expected, "{name}: rust says valid={rust_valid}: {:?}", parse(text).err());
            assert_eq!(rust_valid, node.status.success(), "{name}: rust {rust_valid}, node {}: {}", node.status.success(), String::from_utf8_lossy(&node.stdout));
        }
        use std::collections::BTreeMap;
        let mut hashes: BTreeMap<&str, BTreeMap<String, String>> = BTreeMap::new();
        for (name, text) in &accepted {
            std::fs::write(&path, text).unwrap();
            let node = std::process::Command::new("node").arg(script).arg("--hash").arg(&path).output().unwrap();
            let from_node: BTreeMap<String, String> = serde_json::from_slice(&node.stdout).unwrap();
            let standard = parse(text).unwrap();
            let from_rust: BTreeMap<String, String> = standard.rules.iter().map(|rule| (rule.id.clone(), rule.content_hash())).collect();
            assert!(!from_rust.is_empty());
            assert_eq!(from_rust, from_node, "{name}: the same canonical form on both sides");
            hashes.insert(name, from_rust);
        }
        let sec_001 = |name: &str| hashes[name]["HDP-SEC-001"].clone();
        assert_eq!(sec_001("active said explicitly"), sec_001("valid"), "the default status is not part of the hash");
        assert_ne!(sec_001("suspended with its review"), sec_001("valid"), "suspending a rule changes what a session was given");
        assert_ne!(sec_001("decomposed accent"), sec_001("valid"));
        assert_ne!(sec_001("a tab inside the statement"), sec_001("valid"), "whitespace inside a statement is not normalised away");
        let standard = parse(&valid).unwrap();
        let reworded = parse(&valid.replacen("La concatenación convierte", "Concatenar convierte", 1)).unwrap();
        assert_eq!(reworded.rules[0].content_hash(), standard.rules[0].content_hash(), "the rationale is not part of the obligation");
        let renoted = parse(&valid.replacen("note: \"OWASP SQLi", "note: \"Releído. OWASP SQLi", 1)).unwrap();
        assert_eq!(renoted.rules[0].content_hash(), standard.rules[0].content_hash(), "a review note is not part of the obligation");
    }

    #[test]
    fn edits_replace_a_builtin_and_own_standards_are_added() {
        let dir = crate::harness::candidate::Scratch::new("standards-cat").unwrap();
        let edited = builtin_text("clean-code").unwrap().replace("# Código limpio", "# Código limpio (ACHS)");
        save_in(dir.path(), &edited, Some("clean-code")).unwrap();
        save_in(dir.path(), "---\nid: naming-achs\ntitle: Nombres\ndescription: Negocio en español, técnica en inglés.\napplies: [typescript]\n---\n## No hagas\n- mezclar idiomas\n", None).unwrap();
        let cat = catalog_in(dir.path());
        let clean = cat.iter().find(|s| s.id == "clean-code").unwrap();
        assert!(clean.edited && clean.body.contains("(ACHS)"));
        let own = cat.iter().find(|s| s.id == "naming-achs").unwrap();
        assert_eq!(own.origin, "custom");
        assert!(!own.builtin);
        assert!(save_in(dir.path(), &edited.replace("id: clean-code", "id: other"), Some("clean-code")).is_err(), "a built-in keeps its id");
        reset_in(dir.path(), "clean-code").unwrap();
        assert!(!catalog_in(dir.path()).iter().find(|s| s.id == "clean-code").unwrap().edited);
    }

    #[test]
    fn the_instructions_are_an_index_and_a_layout_not_the_standards() {
        let repo = crate::harness::candidate::tests::repo(&[
            ("package.json", r#"{"dependencies":{"@nestjs/core":"10","typescript":"5"}}"#),
            ("AGENTS.md", "# reglas"),
            (".ai/skills/naming/SKILL.md", "---\nname: naming\ndescription: Nombres de negocio en español.\n---\nbody"),
            ("src/app/modules/users/users.controller.ts", "x"),
            ("src/app/modules/orders/orders.controller.ts", "x"),
            ("src/app/modules/billing/billing.controller.ts", "x"),
        ]);
        let conn = crate::harness::store::test_conn();
        let project: Project = serde_json::from_value(serde_json::json!({
            "id": "p", "workspace_id": "w", "name": "Repo", "local_path": repo.path().to_string_lossy(), "remote_url": null,
            "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
            "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
            "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
        }))
        .unwrap();
        let text = instructions(&conn, Some(&project), &[]);
        assert!(text.contains("- nestjs — ") && text.contains("- project-structure — "), "{text}");
        assert!(text.contains("[HDP") && text.contains("HDP is what the user calls this"), "named the way the person knows it: {text}");
        assert!(!text.contains("- react — ") && !text.contains("## Haz"), "only the index, never a standard's body: {text}");
        assert!(text.contains("repo:naming") && text.contains("AGENTS.md"), "{text}");
        assert!(text.contains("*.controller.ts (3): src/app/modules/*/"), "{text}");
        let short = brief(&conn, Some(&project), &[]);
        assert!(short.contains("[HDP") && short.contains("nestjs") && short.contains("repo:naming") && short.contains("AGENTS.md"), "{short}");
        assert!(!short.contains("- nestjs — ") && !short.contains("src/app/modules"), "ids only, the detail on demand: {short}");
        assert!(short.len() * 2 < text.len(), "the brief is {} chars, the index {}", short.len(), text.len());
        // About 4 characters a token: the whole block stays near 2k tokens.
        assert!(text.len() < 9000, "{} chars", text.len());

        set_turned_off(&conn, "p", "nestjs", true).unwrap();
        assert!(!instructions(&conn, Some(&project), &[]).contains("- nestjs — "), "a standard turned off is not offered");
    }

    #[test]
    fn standards_follow_the_stack() {
        let repo = crate::harness::candidate::tests::repo(&[("package.json", r#"{"dependencies":{"@nestjs/core":"10","typescript":"5"}}"#)]);
        let tags = stack_tags(repo.path());
        assert!(tags.contains("nestjs") && tags.contains("typescript"), "{tags:?}");
        let ids: Vec<String> = catalog_in(Path::new("/nonexistent")).into_iter().filter(|s| applies_to(s, &tags)).map(|s| s.id).collect();
        assert!(ids.contains(&"nestjs".to_string()) && ids.contains(&"typescript-types".to_string()) && ids.contains(&"clean-code".to_string()));
        assert!(!ids.contains(&"react".to_string()) && !ids.contains(&"java-testing".to_string()), "{ids:?}");
    }

    /// What `catalog`'s cache trusts: any write to the person's folder — a new standard, an edit,
    /// a reset that deletes one — changes the signature, so the next turn parses again instead of
    /// serving the catalogue as it was.
    #[test]
    fn the_folder_signature_moves_with_every_change_to_the_folder() {
        let dir = crate::harness::candidate::Scratch::new("standards-signature").unwrap();
        let empty = folder_signature(dir.path());
        assert_eq!(empty, folder_signature(&dir.path().join("missing")), "no folder reads as an empty one");

        let file = dir.path().join("mine.md");
        std::fs::write(&file, "first").unwrap();
        let written = folder_signature(dir.path());
        assert_ne!(written, empty);
        assert_eq!(written, folder_signature(dir.path()), "nothing changed, nothing to parse");

        std::fs::write(&file, "edited, and longer").unwrap();
        let edited = folder_signature(dir.path());
        assert_ne!(edited, written);

        std::fs::remove_file(&file).unwrap();
        assert_eq!(folder_signature(dir.path()), empty);
    }

    /// What the cleanup of 2026-12-09 left behind each MUST whose only base is a technical
    /// justification: a counterexample that must still fail and a remedy that must still hold, run
    /// with Node (`node:sqlite` for the database ones). Each script prints `{"broken","fixed"}`.
    const REPRODUCTION_PRELUDE: &str = r#"const out = (broken, fixed, extra) => { console.log(JSON.stringify({ broken: !!broken, fixed: !!fixed, ...(extra || {}) })); process.exit(0); };
setTimeout(() => { console.log(JSON.stringify({ error: 'timeout' })); process.exit(2); }, 5000).unref();"#;

    const REPRODUCTIONS: &[(&str, &str)] = &[
        (
            "HDP-VALID-004",
            r#"const shape = /^\d{4}-\d{2}-\d{2}$/;
const naive = (s) => shape.test(s) && !Number.isNaN(new Date(s).getTime());
const strict = (s) => { if (!shape.test(s)) return false; const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10) === s; };
out(naive('2026-02-30'), !strict('2026-02-30') && !strict('2023-02-29') && strict('2024-02-29'));"#,
        ),
        (
            "HDP-QUEUE-002",
            r#"(async () => {
  const processed = [];
  function dropping(cap) { const q = []; return { push(x) { if (q.length < cap) q.push(x); return true; }, drain() { while (q.length) processed.push(q.shift()); } }; }
  const d = dropping(3); let accepted = 0; for (let i = 0; i < 6; i++) if (d.push(i)) accepted++; d.drain();
  const broken = accepted !== processed.length;
  const done = []; function bounded(cap) { const q = []; return { push(x) { if (q.length >= cap) return false; q.push(x); return true; }, drain() { while (q.length) done.push(q.shift()); } }; }
  const b = bounded(3); let ok = 0, refused = 0; for (let i = 0; i < 6; i++) (b.push(i) ? ok++ : refused++); b.drain();
  out(broken, ok === done.length && ok + refused === 6);
})();"#,
        ),
        (
            "HDP-RACE-001",
            r#"const tick = () => new Promise((r) => setTimeout(r, 5));
(async () => {
  let calls = 0; const cache = new Map();
  async function naive(id) { if (cache.has(id)) return cache.get(id); calls++; await tick(); const v = { id }; cache.set(id, v); return v; }
  await Promise.all([naive(1), naive(1), naive(1)]);
  const broken = calls > 1;
  let fcalls = 0; const pending = new Map();
  function fixed(id) { let p = pending.get(id); if (!p) { p = (async () => { fcalls++; await tick(); return { id }; })().finally(() => pending.delete(id)); pending.set(id, p); } return p; }
  await Promise.all([fixed(1), fixed(1), fixed(1)]);
  out(broken, fcalls === 1 && pending.size === 0);
})();"#,
        ),
        (
            "HDP-RACE-002",
            r#"const tick = () => new Promise((r) => setTimeout(r, 5));
(async () => {
  const late = new Map(); let calls = 0;
  async function naive(id) { if (late.has(id)) return late.get(id); await Promise.resolve(); const p = (async () => { calls++; await tick(); return id; })(); late.set(id, p); return p; }
  await Promise.all([naive(1), naive(1), naive(1)]);
  const pending = new Map(); let fcalls = 0;
  function fixed(id) { let p = pending.get(id); if (!p) { p = (async () => { fcalls++; await tick(); return { id }; })().finally(() => pending.delete(id)); pending.set(id, p); } return p; }
  const [a, b] = await Promise.all([fixed(1), fixed(1)]);
  out(calls > 1, fcalls === 1 && a === b);
})();"#,
        ),
        (
            "HDP-RACE-003",
            r#"const tick = () => new Promise((r) => setTimeout(r, 5));
(async () => {
  const leaky = new Map(); let calls = 0;
  function naive(id) { if (!leaky.has(id)) leaky.set(id, (async () => { calls++; await tick(); if (calls === 1) throw new Error('boom'); return id; })()); return leaky.get(id); }
  await naive(1).catch(() => {}); const second = await naive(1).then(() => 'ok', () => 'failed');
  const broken = second === 'failed';
  const pending = new Map(); let fcalls = 0;
  function fixed(id) { let p = pending.get(id); if (!p) { p = (async () => { fcalls++; await tick(); if (fcalls === 1) throw new Error('boom'); return id; })().finally(() => pending.delete(id)); pending.set(id, p); } return p; }
  await fixed(1).catch(() => {}); const again = await fixed(1).then(() => 'ok', () => 'failed');
  out(broken, again === 'ok' && pending.size === 0);
})();"#,
        ),
        (
            "HDP-RACE-004",
            r#"const tick = () => new Promise((r) => setTimeout(r, 5));
(async () => {
  let balance = 100;
  async function withdraw(n) { const seen = balance; await tick(); balance = seen - n; }
  await Promise.all([withdraw(20), withdraw(20), withdraw(20)]);
  const broken = balance !== 40;
  balance = 100; const queues = new Map();
  function serialize(key, fn) { const prev = queues.get(key) || Promise.resolve(); const next = prev.catch(() => {}).then(fn); queues.set(key, next); next.finally(() => { if (queues.get(key) === next) queues.delete(key); }).catch(() => {}); return next; }
  await Promise.all([1, 2, 3].map(() => serialize('acct', () => withdraw(20))));
  await tick();
  out(broken, balance === 40 && queues.size === 0);
})();"#,
        ),
        (
            "HDP-RACE-005",
            r#"(async () => {
  const queues = new Map();
  function serialize(key, fn) { const prev = queues.get(key) || Promise.resolve(); const next = prev.catch(() => {}).then(fn); queues.set(key, next); return next; }
  let settled = false;
  serialize('k', () => serialize('k', async () => 1)).then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 200));
  const broken = !settled;
  let inner = false;
  await serialize('j', async () => { inner = true; return 1; });
  out(broken, inner);
})();"#,
        ),
        (
            "HDP-MIGR-001",
            r#"const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE u (id INTEGER PRIMARY KEY, name TEXT)');
const oldVersionWorks = (d) => { try { d.prepare('INSERT INTO u (name) VALUES (?)').run('ana'); d.prepare('SELECT name FROM u').all(); return true; } catch { return false; } };
db.exec('ALTER TABLE u RENAME COLUMN name TO display_name');
const broken = !oldVersionWorks(db);
const ex = new DatabaseSync(':memory:'); ex.exec('CREATE TABLE u (id INTEGER PRIMARY KEY, name TEXT)');
ex.exec('ALTER TABLE u ADD COLUMN display_name TEXT');
out(broken, oldVersionWorks(ex));"#,
        ),
        (
            "HDP-MIGR-004",
            r#"const { DatabaseSync } = require('node:sqlite');
const mk = () => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE u (id INTEGER PRIMARY KEY, name TEXT, display_name TEXT); INSERT INTO u (name) VALUES ('ana'),('bo'),(NULL); UPDATE u SET display_name = name WHERE id = 1"); return d; };
const early = mk(); early.exec('ALTER TABLE u DROP COLUMN name');
const lost = early.prepare('SELECT count(*) AS n FROM u WHERE display_name IS NULL').get().n;
const broken = lost === 2; // bo lost its value (and the NULL row is NULL either way)
const safe = mk(); const pendingWithOrigin = () => safe.prepare('SELECT count(*) AS n FROM u WHERE display_name IS NULL AND name IS NOT NULL').get().n;
safe.exec('UPDATE u SET display_name = name WHERE display_name IS NULL AND name IS NOT NULL');
const ready = pendingWithOrigin() === 0; safe.exec('ALTER TABLE u DROP COLUMN name');
const kept = safe.prepare("SELECT display_name FROM u ORDER BY id").all().map((r) => r.display_name);
out(broken, ready && kept[0] === 'ana' && kept[1] === 'bo' && kept[2] === null);"#,
        ),
        (
            "HDP-IDEMC-006",
            r#"(async () => {
  const consume = (retentionMs) => { const seen = new Map(); let applied = 0;
    const handle = (id, now) => { for (const [k, t] of seen) if (now - t > retentionMs) seen.delete(k); if (seen.has(id)) return; seen.set(id, now); applied++; };
    handle('e1', 0); handle('e1', 3600000); return applied; }; // the broker redelivers after one hour
  out(consume(60000) === 2, consume(24 * 3600000) === 1);
})();"#,
        ),
        (
            "HDP-IDEMK-007",
            r#"(async () => {
  const run = async (deleteOnAnyError) => { const keys = new Map(); let charges = 0; let first = true;
    const charge = async () => { charges++; if (first) { first = false; throw new Error('timeout'); } return 'ok'; };
    const handle = async (key) => { const row = keys.get(key); if (row) return row.state === 'done' ? row.result : 'in_progress';
      keys.set(key, { state: 'in_progress', claimed: Date.now() });
      try { const r = await charge(); keys.set(key, { state: 'done', result: r }); return r; }
      catch (e) { if (deleteOnAnyError) keys.delete(key); throw e; } };
    await handle('k').catch(() => {}); await handle('k').catch(() => {}); return charges; };
  out(await run(true) === 2, await run(false) === 1);
})();"#,
        ),
        (
            "HDP-LEASE-005",
            r#"const { DatabaseSync } = require('node:sqlite');
const mk = () => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE lease (name TEXT PRIMARY KEY, holder TEXT, token INTEGER, expires INTEGER); INSERT INTO lease VALUES ('job','b',2,100)"); return d; };
// A held token 1, its lease expired and B took it with token 2. A now tries to renew.
const loose = mk(); const stolen = loose.prepare("UPDATE lease SET expires = 200, holder = 'a' WHERE name = 'job'").run().changes;
const broken = stolen === 1 && loose.prepare('SELECT holder FROM lease').get().holder === 'a';
const strict = mk(); const renewed = strict.prepare("UPDATE lease SET expires = 200 WHERE name = 'job' AND holder = 'a' AND token = 1").run().changes;
out(broken, renewed === 0 && strict.prepare('SELECT holder FROM lease').get().holder === 'b');"#,
        ),
        (
            "HDP-LEASE-006",
            r#"const { DatabaseSync } = require('node:sqlite');
const mk = () => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE lease (name TEXT PRIMARY KEY, holder TEXT, token INTEGER NOT NULL)"); return d; };
const acquire = (d, who) => { d.prepare("INSERT INTO lease VALUES ('job', ?, 1) ON CONFLICT(name) DO UPDATE SET holder = excluded.holder, token = token + 1").run(who); return d.prepare('SELECT token FROM lease').get().token; };
let maxSeen = 0; const write = (t) => { if (t < maxSeen) return false; maxSeen = t; return true; };
const del = mk(); acquire(del, 'a'); acquire(del, 'b'); const stale = acquire(del, 'c'); write(stale);
del.exec('DELETE FROM lease'); const fresh = acquire(del, 'd');
const broken = !write(fresh); // the new owner is fenced out by the stale token
maxSeen = 0; const upd = mk(); acquire(upd, 'a'); acquire(upd, 'b'); const s2 = acquire(upd, 'c'); write(s2);
upd.prepare("UPDATE lease SET holder = NULL WHERE holder = 'c' AND token = ?").run(s2); const f2 = acquire(upd, 'd');
out(broken, f2 > s2 && write(f2) && !write(s2));"#,
        ),
        (
            "HDP-NPLUS-002",
            r#"const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:'); db.exec("CREATE TABLE c (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO c VALUES (1,'ana'),(3,'cy')");
const ids = [3, 1, 3, 99];
const rows = db.prepare(`SELECT id, name FROM c WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
const broken = rows.length !== ids.length;
const byId = new Map(rows.map((r) => [r.id, r.name])); const rebuilt = ids.map((id) => byId.get(id) ?? null);
out(broken, JSON.stringify(rebuilt) === JSON.stringify(['cy', 'ana', 'cy', null]));"#,
        ),
        (
            "HDP-RETRY-001",
            r#"const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const slow = () => new Promise(() => {}); const budget = 100;
  const perAttempt = async () => { const t = performance.now(); for (let i = 0; i < 5; i++) { await Promise.race([slow(), sleep(50)]); await sleep(20); } return performance.now() - t; };
  const shared = async () => { const t = performance.now(); const deadline = t + budget;
    for (let i = 0; i < 5; i++) { const left = deadline - performance.now(); if (left <= 0) break; await Promise.race([slow(), sleep(Math.min(50, left))]); const wait = Math.min(20, deadline - performance.now()); if (wait <= 0) break; await sleep(wait); }
    return performance.now() - t; };
  const a = await perAttempt(), b = await shared();
  out(a > 2 * budget, b < budget + 60, { perAttempt: Math.round(a), shared: Math.round(b) });
})();"#,
        ),
        (
            "HDP-STREAM-003",
            r#"const { Writable } = require('node:stream'); const { once } = require('node:events');
(async () => {
  const mk = () => new Writable({ highWaterMark: 1, write(c, e, cb) { /* never acks */ } });
  const w = mk(); w.write('a'); let settled = false;
  once(w, 'drain').then(() => { settled = true; }, () => { settled = true; });
  w.destroy(); await new Promise((r) => setTimeout(r, 150));
  const broken = !settled;
  const w2 = mk(); w2.write('a');
  const raced = Promise.race([once(w2, 'drain').then(() => 'drain'), once(w2, 'close').then(() => 'close')]);
  w2.destroy(); const how = await Promise.race([raced, new Promise((r) => setTimeout(() => r('hung'), 150))]);
  out(broken, how === 'close');
})();"#,
        ),
        (
            "HDP-STREAM-004",
            r#"const { Readable, Writable } = require('node:stream'); const { pipeline } = require('node:stream/promises');
(async () => {
  let uncaught = false; process.once('uncaughtException', () => { uncaught = true; });
  const bad = () => new Readable({ read() { this.destroy(new Error('disk')); } });
  bad().resume(); await new Promise((r) => setTimeout(r, 50));
  let rejected = false;
  await pipeline(bad(), new Writable({ write(c, e, cb) { cb(); } })).catch(() => { rejected = true; });
  await new Promise((r) => setTimeout(r, 20));
  out(uncaught, rejected);
})();"#,
        ),
        (
            "HDP-OCC-002",
            r#"const { DatabaseSync } = require('node:sqlite');
const mk = () => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE doc (id INTEGER PRIMARY KEY, body TEXT, version INTEGER)"); d.exec("INSERT INTO doc VALUES (1,'v1',1)"); return d; };
const save = (d, body, expected) => d.prepare('UPDATE doc SET body = ?, version = version + 1 WHERE id = 1 AND version = ?').run(body, expected).changes === 1;
// The user read version 1; meanwhile another writer saved version 2.
const reread = mk(); save(reread, 'theirs', 1);
const fresh = reread.prepare('SELECT version FROM doc WHERE id = 1').get().version;
const broken = save(reread, 'mine', fresh) && reread.prepare('SELECT body FROM doc').get().body === 'mine';
const client = mk(); save(client, 'theirs', 1);
out(broken, !save(client, 'mine', 1) && client.prepare('SELECT body FROM doc').get().body === 'theirs');"#,
        ),
        (
            "HDP-OCC-005",
            r#"const { DatabaseSync } = require('node:sqlite');
const mk = () => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE acct (id INTEGER PRIMARY KEY, balance INTEGER, version INTEGER); INSERT INTO acct VALUES (1,100,1)"); return d; };
const save = (d, balance, expected) => d.prepare('UPDATE acct SET balance = ?, version = version + 1 WHERE id = 1 AND version = ?').run(balance, expected).changes === 1;
const read = (d) => d.prepare('SELECT balance, version FROM acct').get();
// Both read 100@v1; the other withdraws 30 first; ours wants to withdraw 50.
const forced = mk(); const mine = read(forced); save(forced, 70, 1);
if (!save(forced, mine.balance - 50, mine.version)) save(forced, mine.balance - 50, read(forced).version);
const broken = read(forced).balance === 50; // the other withdrawal is lost
const redecide = mk(); read(redecide); save(redecide, 70, 1);
if (!save(redecide, 100 - 50, 1)) { const now = read(redecide); save(redecide, now.balance - 50, now.version); }
out(broken, read(redecide).balance === 20);"#,
        ),
        (
            "HDP-SQLID-004",
            r#"const { DatabaseSync } = require('node:sqlite');
const naive = (raw) => Number(raw);
const broken = naive('') === 0 && naive('0x10') === 16 && parseInt('1e3', 10) === 1 && Number('1e3') === 1000;
const parse = (raw, max) => { if (!/^\d{1,6}$/.test(String(raw ?? ''))) return null; return Math.min(Number(raw), max); };
const db = new DatabaseSync(':memory:'); db.exec('CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1),(2),(3)');
const limit = parse('2', 100); const rows = db.prepare('SELECT x FROM t ORDER BY x LIMIT ? OFFSET ?').all(limit, parse('1', 1000));
out(broken, parse('', 100) === null && parse('0x10', 100) === null && parse('1e3', 100) === null && parse('5000', 100) === 100 && rows.length === 2 && rows[0].x === 2);"#,
        ),
        (
            "HDP-OUTBOX-003",
            r#"const { DatabaseSync } = require('node:sqlite');
const run = (markFirst) => { const d = new DatabaseSync(':memory:'); d.exec("CREATE TABLE outbox (id INTEGER PRIMARY KEY, published INTEGER DEFAULT 0); INSERT INTO outbox (id) VALUES (1)");
  const bus = []; const relay = (crash) => { for (const row of d.prepare('SELECT id FROM outbox WHERE published = 0 ORDER BY id').all()) {
    if (markFirst) { d.prepare('UPDATE outbox SET published = 1 WHERE id = ?').run(row.id); if (crash) return; bus.push(row.id); }
    else { bus.push(row.id); if (crash) return; d.prepare('UPDATE outbox SET published = 1 WHERE id = ?').run(row.id); } } };
  relay(true); relay(false); return bus; };
const after = run(false), before = run(true);
// Mark after confirm: a crash in between can only duplicate (consumers dedupe); marking first loses the event.
out(before.length === 0, after.length >= 1, { after, before });"#,
        ),
    ];

    /// Every mandatory rule that rests on a technical justification, with no source read, is
    /// reproduced here — and only those: a rule moved to SHOULD or given a source leaves the table.
    /// Then, where Node is installed, each counterexample still breaks and each remedy still holds.
    #[test]
    fn reproduced_musts() {
        let mut unsupported = BTreeSet::new();
        for (id, text) in BUILTIN {
            let standard = parse(text).unwrap_or_else(|e| panic!("{id}: {e}"));
            for rule in standard.rules.iter().filter(|rule| rule.severity.mandatory() && !rule.suspended()) {
                let review = rule.review.as_ref().unwrap_or_else(|| panic!("{} has no review", rule.id));
                let sourced = rule.sources.iter().any(|source| source.status == rules::SourceStatus::Verified);
                if review.basis == rules::ReviewBasis::JustifiedRecommendation && !sourced {
                    assert!(review.note.contains("reproduced_musts"), "{}: the review note names the test that backs it", rule.id);
                    unsupported.insert(rule.id.clone());
                }
            }
        }
        let reproduced: BTreeSet<String> = REPRODUCTIONS.iter().map(|(id, _)| id.to_string()).collect();
        assert_eq!(unsupported, reproduced, "a mandatory rule needs a verified source, a reproduction here, or to stop being mandatory");
        // The SQLite cases need `node:sqlite` (Node ≥ 22.5): an older Node only gets the correspondence above.
        let sqlite = std::process::Command::new("node").args(["-e", "require('node:sqlite')"]).output().is_ok_and(|out| out.status.success());
        if !crate::evals::fixtures::node_available() || !sqlite {
            return;
        }
        let runs: Vec<_> = REPRODUCTIONS
            .iter()
            .map(|(id, script)| {
                let source = format!("{REPRODUCTION_PRELUDE}\n{script}");
                (*id, std::thread::spawn(move || std::process::Command::new("node").arg("-e").arg(source).output()))
            })
            .collect();
        for (id, run) in runs {
            let output = run.join().unwrap().unwrap();
            let stdout = String::from_utf8_lossy(&output.stdout);
            let last = stdout.lines().last().unwrap_or_default();
            let verdict: serde_json::Value = serde_json::from_str(last).unwrap_or_else(|_| panic!("{id}: {stdout} {}", String::from_utf8_lossy(&output.stderr)));
            assert_eq!(verdict["broken"], true, "{id}: the counterexample no longer fails: {verdict}");
            assert_eq!(verdict["fixed"], true, "{id}: the remedy no longer holds: {verdict}");
        }
    }

    /// The rules and the verifier registry name the same things: every verifier a rule names is
    /// registered, every registered verifier serves some rule, and a rule whose verification is
    /// automated names at least one verifier that is not a reading of the change.
    #[test]
    fn every_verifier_a_rule_names_is_registered_and_automated_rules_name_one_that_runs() {
        let registry: serde_json::Value = serde_json::from_str(include_str!("unit-contract.json")).unwrap();
        let registered: BTreeSet<String> = registry["verifiers"].as_object().unwrap().keys().cloned().collect();
        let mut named = BTreeSet::new();
        for (id, text) in BUILTIN {
            let standard = parse(text).unwrap_or_else(|e| panic!("{id}: {e}"));
            for rule in &standard.rules {
                for verifier in &rule.verification.verifiers {
                    assert!(rules::verifier(verifier).is_some() && registered.contains(verifier), "{}: {verifier} is not registered", rule.id);
                    named.insert(verifier.clone());
                }
                let automated = !matches!(rule.verification.mode, rules::VerificationMode::Contextual | rules::VerificationMode::Manual);
                if automated {
                    let runs = rule.verification.verifiers.iter().filter_map(|v| rules::verifier(v)).any(|v| v.kind != rules::VerifierKind::Contextual);
                    assert!(runs, "{}: verification {:?} names only readings of the change", rule.id, rule.verification.mode);
                }
            }
        }
        let orphans: Vec<&String> = registered.difference(&named).collect();
        assert!(orphans.is_empty(), "registered verifiers no rule names: {orphans:?}");
    }
}
