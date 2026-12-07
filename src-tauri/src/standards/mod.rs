//! Engineering standards: what an agent needs to know to write good code in a repository — the
//! fundamentals (clean code, SOLID, testing, errors, security, layers, where files go) and the
//! guidance of each language and framework the repository uses. HDP's engineering packs, ported
//! and extended, plus the person's own edits and additions, under the repository's own rules.
//!
//! An agent is never handed all of it. It gets the core rules, a one-line index of the standards
//! that apply to the repository's stack and the repository's layout ([`structure`]) in the code
//! map server's instructions, and opens a standard with `standards_get` when it is about to write
//! that kind of code — each one once per conversation ([`tools`]). Before it finishes,
//! `standards_review` holds its change against the checklists that apply, once.
//!
//! Turned on per workspace or per repository, as HDP was (`crate::harness::state_for`).

pub mod architecture;
pub mod structure;
pub mod tools;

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
];

/// What HDP is, by the name the person knows it by: without it, «¿conoces HDP?» found nothing to
/// tie the name to, since what the agent was given only said «standards».
pub const ABOUT: &str = "HDP is what the user calls this (Ajustes › Herramientas de IA › HDP, which they turned on here): CodeFlow's engineering standards, which you follow as implementation rules whenever you write code here, in the order of the core rules below. The checks the user approved (lint, types, tests) run on their own after a turn that changed files. When the user asks about HDP, this is it.";

/// The few rules an agent keeps in front of it. The standards are the detail.
pub const CORE_RULES: &str = "\
1. The repository's own rules (AGENTS.md, CLAUDE.md, its skills and templates) win over these standards; these standards win over copying existing code that breaks them.
2. Before creating a file or folder, find where its peers live (the repository's layout) and put it beside them, with the same naming. Do not create top-level folders, generic `utils` files or duplicates of an existing folder unless asked.
3. Make the smallest change that does the job: no speculative abstractions, no unrequested refactors or renames, no unrelated cleanup.
4. Before writing a kind of code, open the standards for it with standards_get (each one once per conversation; it remembers what you already have).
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
    Ok(Standard { id, title, description, applies, files, origin, text: text.to_string(), body, builtin: false, edited: false })
}

/// Where the person's edits and own standards are kept, one file per id.
pub fn user_dir() -> PathBuf {
    crate::paths::state_dir().join("standards")
}

/// Every standard: CodeFlow's, with the person's edits over them, then the person's own.
pub fn catalog() -> Vec<Standard> {
    catalog_in(&user_dir())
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
        for label in line.split(',') {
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
    let ids: Vec<String> = shown.iter().flat_map(|p| for_repository(conn, p)).filter(|s| seen.insert(s.id.clone())).map(|s| s.id).collect();
    if !ids.is_empty() {
        out.push_str(&format!("Standards here: {}. standards_get with their ids opens them; with no ids it gives what each one covers, the repository's skills and where each kind of file lives.\n", ids.join(", ")));
    }
    match home {
        Some(project) => {
            let root = Path::new(&project.local_path);
            let rules = rule_files(root);
            if !rules.is_empty() {
                out.push_str(&format!("Repository rules, above the standards: {} (read them whole before changing code).\n", rules.join(", ")));
            }
            let skills: Vec<String> = repo_skills(root).into_iter().take(20).map(|s| s.id).collect();
            if !skills.is_empty() {
                out.push_str(&format!("The repository's own skills, above the standards: {}.\n", skills.join(", ")));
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
            // HDP's cap for an active skill is 800 tokens: about 4 characters each.
            assert!(s.body.len() < 800 * 5, "{id} is too long for one activation: {} chars", s.body.len());
            assert!(s.description.len() < 220, "{id}: the index line is too long");
        }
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
}
