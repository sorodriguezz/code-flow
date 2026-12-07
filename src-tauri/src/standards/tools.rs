//! The standards' tools in a chat, a team member or any run the code map server serves, offered
//! only where a person turned standards on for the repository (or, in a workspace chat, for one of
//! its repositories):
//!
//! | Tool | |
//! |---|---|
//! | `standards_get` | the full text of standards (or the repository's own skills), each once per conversation |
//! | `standards_search` | the sections of the standards that mention a topic |
//! | `standards_structure` | where each kind of file lives in a repository |
//! | `standards_review` | the change held against the checklists that apply and the layout — once per state of the files |
//! | `verify_changes` | the repository's approved checks run on the files as they are — only a run that may act |
//!
//! Token use is the point of the shape: the instructions carry an index, a standard is read when
//! it is needed and never twice, and a review of files that did not change answers in one line.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde_json::{json, Value};

use crate::db::models::Project;

pub const STANDARDS_GET: &str = "standards_get";
pub const STANDARDS_SEARCH: &str = "standards_search";
pub const STANDARDS_STRUCTURE: &str = "standards_structure";
pub const STANDARDS_REVIEW: &str = "standards_review";
pub const VERIFY_CHANGES: &str = "verify_changes";
pub const TOOLS: [&str; 5] = [STANDARDS_GET, STANDARDS_SEARCH, STANDARDS_STRUCTURE, STANDARDS_REVIEW, VERIFY_CHANGES];

pub fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "additionalProperties": false, "properties": properties, "required": required })
}

fn read_only() -> Value {
    json!({ "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false })
}

pub fn schemas(acts: bool) -> Vec<Value> {
    let repository = json!({ "type": "string", "description": "Repository name. Not needed in a repository's own chat." });
    let mut tools = vec![
        json!({
            "name": STANDARDS_GET,
            "description": "HDP's engineering standards. With ids: the full text of standards by id (from the index), or of the repository's own skills (repo:<name>); each one is given once per conversation, and asking again answers that you already have it, unless again is true (after your context was compacted). With no ids: the core rules, the index of the standards that apply here, the repository's own skills and rules and where each kind of file lives.",
            "inputSchema": object(json!({
                "ids": { "type": "array", "items": { "type": "string" }, "description": "Standard ids, e.g. [\"nestjs\", \"error-handling\"]. Leave out for the index." },
                "again": { "type": "boolean", "description": "Give them again even if already given in this conversation." }
            }), &[]),
            "annotations": read_only(),
        }),
        json!({
            "name": STANDARDS_SEARCH,
            "description": "The sections of the standards that apply here which mention a topic (e.g. \"transacción\", \"DTO\", \"tests\"). Short excerpts with their standard id.",
            "inputSchema": object(json!({ "query": { "type": "string" }, "repository": repository }), &["query"]),
            "annotations": read_only(),
        }),
        json!({
            "name": STANDARDS_STRUCTURE,
            "description": "Where each kind of file lives in a repository (controllers, services, tests, components…), learned from the files it tracks. Read it before creating files in a repository whose layout is not in your instructions.",
            "inputSchema": object(json!({ "repository": repository }), &[]),
            "annotations": read_only(),
        }),
        json!({
            "name": STANDARDS_REVIEW,
            "description": "Call once when your change is written, before saying you are done: lists the files you changed, which new files break the repository's layout, and the checklists of the standards that apply to them. Review your diff against it once and fix what breaks it. Calling it again with no file changed answers in one line.",
            "inputSchema": object(json!({ "repository": repository }), &[]),
            "annotations": read_only(),
        }),
    ];
    if acts {
        tools.push(json!({
            "name": VERIFY_CHANGES,
            "description": "Run the repository's approved checks (lint, types, tests) on the files as they are now, in an isolated copy. Answers PASSED, FAILED or ERROR with what failed. Needs a quality profile a person approved in CodeFlow.",
            "inputSchema": object(json!({ "repository": repository }), &[]),
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        }));
    }
    tools
}

/// Who is asking: the run's folder, its session, the chat it is a turn of, and whether it may act.
pub struct Caller {
    pub root: String,
    pub session: String,
    pub conversation: Option<String>,
    pub acts: bool,
}

/// Where a run stands: its folder, its own repository, and the repositories with standards on.
pub struct Place {
    /// The run's checkout: a worktree's root, the project's folder.
    pub root: String,
    pub home: Option<Project>,
    pub enabled: Vec<Project>,
}

pub fn place(root: &str, session: &str) -> Option<Place> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, session);
    let workspace_id = place.workspace_id?;
    let enabled = crate::ai_usage::with_conn(|conn| crate::harness::enabled_projects(conn, &workspace_id))?;
    let home = place.project.filter(|p| enabled.iter().any(|e| e.id == p.id));
    Some(Place { root: place.root, home, enabled })
}

/// Whether a run in `root` is offered the standards: its repository has them on, or — a workspace
/// chat, which has no repository of its own — one of the workspace's does.
pub fn offered(root: &str, session: &str) -> bool {
    let Some(app) = crate::ai_usage::app() else { return false };
    let p = crate::agentcli::place::of(app, root, session);
    let Some(ws) = p.workspace_id.as_deref() else { return false };
    crate::ai_usage::with_conn(|conn| match &p.project {
        Some(project) => crate::harness::enabled_for(conn, project),
        None => !crate::harness::enabled_projects(conn, ws).is_empty(),
    })
    .unwrap_or(false)
}

/// What the code map server's instructions say of the standards: that HDP is on, by the name the
/// person knows it by, and where the index is. Short on purpose — Claude Code keeps only the first
/// 4096 characters of a server's instructions (`CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`, checked
/// against 2.1.337), and the whole index there pushed itself and everything after it past the cut
/// (2026-12-07: a chat with HDP on answered that it did not know HDP). A chat's turn carries
/// [`crate::standards::brief`], once to a session; standards_get with no ids gives the whole index.
pub const POINTER: &str = "\n\nHDP is on here: CodeFlow's engineering standards, which the user turned on in Ajustes › Herramientas de IA › HDP (when they say HDP, this is it). Follow them as implementation rules when you write code, below the repository's own rules (AGENTS.md, CLAUDE.md, its skills). A chat brings the core rules with the conversation; if they are not there, call standards_get with no ids once for the rules, the standards that apply and where each kind of file lives. standards_get opens a standard; standards_review checks your change before you say you are done.";

/// The core rules, the index and — for a run in a repository — its skills, rules and layout.
fn index(place: &Place) -> String {
    crate::ai_usage::with_conn(|conn| {
        let mut home = place.home.clone();
        // A team member's worktree: the layout is read where it works, which is the same commit history.
        if let Some(h) = home.as_mut() {
            h.local_path = place.root.clone();
        }
        crate::standards::instructions(conn, home.as_ref(), if place.home.is_some() { &[] } else { &place.enabled })
    })
    .unwrap_or_default()
}

fn text(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The repository a call is about, and the folder to read it in.
fn target(place: &Place, args: &Value) -> Result<(Project, PathBuf), String> {
    if let Some(home) = &place.home {
        return Ok((home.clone(), PathBuf::from(&place.root)));
    }
    let wanted = text(args, "repository");
    let found = match wanted.as_deref() {
        Some(w) => crate::harness::find(&place.enabled, w).cloned(),
        None if place.enabled.len() == 1 => place.enabled.first().cloned(),
        None => None,
    };
    let names: Vec<&str> = place.enabled.iter().map(|p| p.name.as_str()).collect();
    let project = found.ok_or_else(|| format!("say which repository: {}", names.join(", ")))?;
    let root = PathBuf::from(&project.local_path);
    Ok((project, root))
}

/// Standards already given, by conversation.
static GIVEN: LazyLock<Mutex<HashMap<String, BTreeSet<String>>>> = LazyLock::new(Default::default);
/// The state of the files at the last review, by conversation and repository.
static REVIEWED: LazyLock<Mutex<HashMap<(String, String), String>>> = LazyLock::new(Default::default);

pub async fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    let place = place(&caller.root, &caller.session).ok_or("this run is not in a workspace of CodeFlow")?;
    if place.enabled.is_empty() {
        return Err("standards are not on for any repository here\na person turns them on in Ajustes › Herramientas de IA › HDP".into());
    }
    let conversation = caller.conversation.clone().unwrap_or_else(|| if caller.session.is_empty() { caller.root.clone() } else { caller.session.clone() });
    match name {
        STANDARDS_GET => get(&place, &conversation, args),
        STANDARDS_SEARCH => search(&place, args),
        STANDARDS_STRUCTURE => {
            let (project, root) = target(&place, args)?;
            let root2 = root.clone();
            let layout = tokio::task::spawn_blocking(move || crate::standards::structure::layout_of(&root2)).await.ok().flatten().ok_or("cannot read the repository's files")?;
            let summary = crate::standards::structure::summary(&layout);
            let rules = crate::standards::rule_files(&root);
            Ok(format!(
                "{}{}\n{}",
                project.name,
                if rules.is_empty() { String::new() } else { format!(" — its rules: {}", rules.join(", ")) },
                if summary.is_empty() { "No kind of file repeats enough to have a place yet: follow the folders of the nearest similar files.".into() } else { summary }
            ))
        }
        STANDARDS_REVIEW => {
            let (project, root) = target(&place, args)?;
            review(&project, &root, &conversation).await
        }
        VERIFY_CHANGES if caller.acts => {
            let (project, root) = target(&place, args)?;
            let report = crate::harness::evidence::verify_root(&project, &root).await?;
            Ok(serde_json::to_string_pretty(&crate::harness::evidence::summarize(&report)).unwrap_or_default())
        }
        _ => Err(format!("{name} is not available to this run")),
    }
}

/// The standards an id list names, among those that apply where the run works.
fn applicable(place: &Place) -> Vec<crate::standards::Standard> {
    crate::ai_usage::with_conn(|conn| {
        let mut seen = BTreeSet::new();
        let projects: Vec<&Project> = match &place.home {
            Some(h) => vec![h],
            None => place.enabled.iter().collect(),
        };
        projects.into_iter().flat_map(|p| crate::standards::for_repository(conn, p)).filter(|s| seen.insert(s.id.clone())).collect()
    })
    .unwrap_or_default()
}

fn get(place: &Place, conversation: &str, args: &Value) -> Result<String, String> {
    let ids: Vec<String> = args.get("ids").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(|s| s.trim().to_string()).collect()).unwrap_or_default();
    if ids.is_empty() {
        return Ok(index(place));
    }
    let again = args.get("again").and_then(Value::as_bool).unwrap_or(false);
    let all = crate::standards::catalog();
    let roots: Vec<PathBuf> = match &place.home {
        Some(_) => vec![PathBuf::from(&place.root)],
        None => place.enabled.iter().map(|p| PathBuf::from(&p.local_path)).collect(),
    };
    let mut given = GIVEN.lock().map_err(|_| "busy")?;
    let had = given.entry(conversation.to_string()).or_default();
    let mut out = Vec::new();
    let mut already = Vec::new();
    for id in ids.iter().take(8) {
        if !again && had.contains(id) {
            already.push(id.clone());
            continue;
        }
        let text = if let Some(name) = id.strip_prefix("repo:") {
            roots.iter().find_map(|root| {
                crate::standards::repo_skills(root).into_iter().find(|s| s.id == *id).and_then(|s| std::fs::read_to_string(root.join(&s.path)).ok()).map(|t| format!("# {id} (the repository's own skill: it wins over the standards)\n{t}"))
            }).unwrap_or_else(|| format!("# {id}\nThe repository has no skill «{name}»."))
        } else if let Some(s) = all.iter().find(|s| s.id == *id) {
            format!("# {} — {}\n{}", s.id, s.title, s.body)
        } else {
            let known: Vec<String> = applicable(place).into_iter().map(|s| s.id).collect();
            format!("# {id}\nThere is no standard «{id}». The ones here: {}.", known.join(", "))
        };
        had.insert(id.clone());
        out.push(text);
    }
    if !already.is_empty() {
        out.push(format!("Already given in this conversation, not repeated: {}. Use them from there (again: true only if your context lost them).", already.join(", ")));
    }
    Ok(out.join("\n\n---\n\n"))
}

fn search(place: &Place, args: &Value) -> Result<String, String> {
    let query = text(args, "query").ok_or("query is required")?.to_lowercase();
    let words: Vec<&str> = query.split_whitespace().filter(|w| w.chars().count() > 2).collect();
    if words.is_empty() {
        return Err("query needs a word of three letters or more".into());
    }
    let mut hits: Vec<(usize, String)> = Vec::new();
    for s in applicable(place) {
        let mut heading = s.title.clone();
        let mut section = String::new();
        let mut flush = |heading: &str, section: &str| {
            let lower = section.to_lowercase();
            let score = words.iter().filter(|w| lower.contains(*w)).count();
            if score > 0 && !section.trim().is_empty() {
                let excerpt: String = section.trim().chars().take(700).collect();
                hits.push((score, format!("[{}] {heading}\n{excerpt}", s.id)));
            }
        };
        for line in s.body.lines() {
            if let Some(h) = line.strip_prefix("## ") {
                flush(&heading, &section);
                heading = format!("{} › {}", s.title, h.trim());
                section.clear();
            } else {
                section.push_str(line);
                section.push('\n');
            }
        }
        flush(&heading, &section);
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0));
    if hits.is_empty() {
        return Ok(format!("Nothing in the standards here mentions «{query}»."));
    }
    Ok(hits.into_iter().take(5).map(|(_, t)| t).collect::<Vec<_>>().join("\n\n"))
}

/// The review of the change in `root`: what changed, what breaks the layout, and the checklists
/// of the standards about those files. Once per state of the files.
pub async fn review(project: &Project, root: &Path, conversation: &str) -> Result<String, String> {
    let root = root.to_path_buf();
    let project = project.clone();
    let conversation = conversation.to_string();
    tokio::task::spawn_blocking(move || {
        let base = crate::harness::candidate::head(&root).unwrap_or_default();
        let changed = if base.is_empty() { crate::harness::candidate::list_files(&root) } else { crate::harness::candidate::changed_files(&root, &base) }.map_err(|e| e.message)?;
        if changed.is_empty() {
            return Ok(format!("{}: no file differs from the last commit — nothing to review.", project.name));
        }
        let state = crate::harness::candidate::digest(&root).unwrap_or_default();
        let key = (conversation.clone(), project.id.clone());
        if let Ok(mut reviewed) = REVIEWED.lock() {
            if reviewed.get(&key) == Some(&state) {
                return Ok("No file changed since your last standards_review: nothing new to review. Finish, or say what is left.".into());
            }
            reviewed.insert(key, state);
        }
        let findings = crate::standards::structure::findings(&root);
        let standards = crate::ai_usage::with_conn(|conn| crate::standards::for_repository(conn, &project)).unwrap_or_default();
        let mut out = vec![format!("Review of {} — {} changed file(s): {}", project.name, changed.len(), changed.iter().take(40).cloned().collect::<Vec<_>>().join(", "))];
        if findings.is_empty() {
            out.push("Layout: every new file is where its peers live.".into());
        } else {
            out.push("Layout — fix these (move the file beside its peers), or say in your answer why it belongs there:".into());
            out.extend(findings.iter().map(|f| format!("- {} {}", f.file, f.message)));
        }
        let rules = crate::standards::rule_files(&root);
        if !rules.is_empty() {
            out.push(format!("The repository's rules ({}) win over the checklists below.", rules.join(", ")));
        }
        let mut lists = Vec::new();
        for s in standards.iter().filter(|s| crate::standards::about_files(s, &changed)) {
            let list = crate::standards::checklist(s);
            if !list.is_empty() {
                lists.push(format!("[{}] {}\n{}", s.id, s.title, list));
            }
        }
        if !lists.is_empty() {
            out.push("Hold your diff against these checklists once:".into());
            out.push(lists.join("\n\n"));
        }
        out.push("Fix what breaks them, then finish. Do not call standards_review again unless you change files; to run the repository's checks, verify_changes.".into());
        Ok(out.join("\n"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What CodeFlow refuses, once, before a run writes a new file where the repository's layout says
/// it does not go: the guidance of `project-structure`, enforced at the moment it matters. Only
/// where standards are on for the file's repository.
pub fn placement_refusal(root: &str, file: &Path) -> Option<String> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, "");
    let ws = place.workspace_id.clone()?;
    let (project, base) = crate::ai_usage::with_conn(|conn| {
        if let Some(project) = &place.project {
            let base = PathBuf::from(&place.root);
            let base = base.canonicalize().unwrap_or(base);
            if file.starts_with(&base) {
                return crate::harness::enabled_for(conn, project).then(|| (project.clone(), base));
            }
        }
        crate::harness::enabled_projects(conn, &ws).into_iter().find_map(|p| {
            let base = PathBuf::from(&p.local_path);
            let base = base.canonicalize().unwrap_or(base);
            file.starts_with(&base).then_some((p, base))
        })
    })
    .flatten()?;
    let off = crate::ai_usage::with_conn(|conn| crate::standards::turned_off(conn, &project.id)).unwrap_or_default();
    if off.contains("project-structure") {
        return None;
    }
    crate::standards::structure::placement_warning(&base, file)
}

/// Layout problems already reminded of, by folder: each set is said once.
static REMINDED: LazyLock<Mutex<BTreeSet<String>>> = LazyLock::new(Default::default);

/// What a terminal agent is told when it stops (`cf hook claude Stop`): the new files that break
/// the layout of a repository with standards on, once per set. `None`: nothing to say.
pub fn stop_reminder(cwd: &str) -> Option<String> {
    let place = place(cwd, "")?;
    place.home.as_ref()?;
    let root = PathBuf::from(&place.root);
    let findings = crate::standards::structure::findings(&root);
    if findings.is_empty() {
        return None;
    }
    let key = format!("{cwd}\u{0}{}", findings.iter().map(|f| f.file.as_str()).collect::<Vec<_>>().join("|"));
    if !REMINDED.lock().ok()?.insert(key) {
        return None;
    }
    Some(format!(
        "Estándares de CodeFlow: some new files are not where the repository keeps their kind:\n{}\nMove them beside their peers, or say why they belong there, before you finish.",
        findings.iter().map(|f| format!("- {} {}", f.file, f.message)).collect::<Vec<_>>().join("\n")
    ))
}

/// The MCP servers a chat turn keeps out, with the repository's own `hdp` server added when
/// standards are on here: the agent then sees CodeFlow's tools and not a second set from a
/// standalone HDP that answers from other state.
pub fn without_standalone(mut block: Vec<String>, cwd: &str) -> Vec<String> {
    if !block.iter().any(|s| s == "hdp") && crate::harness::profile::standalone_hdp(Path::new(cwd)) && offered(cwd, "") {
        block.push("hdp".to_string());
    }
    block
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pointer_names_hdp_and_stays_short() {
        // It rides the code map server's instructions, which Claude Code cuts at 4096 characters
        // together with everything else said there.
        assert!(POINTER.contains("HDP") && POINTER.contains("standards_get with no ids"), "{POINTER}");
        assert!(POINTER.chars().count() < 700, "{} chars", POINTER.chars().count());
    }

    #[test]
    fn standards_get_asks_for_no_ids() {
        let tools = schemas(false);
        let get = tools.iter().find(|t| t["name"] == STANDARDS_GET).unwrap();
        assert_eq!(get["inputSchema"]["required"], json!([]), "with no ids it gives the index");
    }

    #[test]
    fn verify_changes_is_only_offered_to_a_run_that_may_act() {
        let names = |acts| schemas(acts).into_iter().map(|t| t["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert!(!names(false).contains(&VERIFY_CHANGES.to_string()));
        assert!(names(true).contains(&VERIFY_CHANGES.to_string()));
        assert_eq!(names(true).len(), TOOLS.len());
    }
}
