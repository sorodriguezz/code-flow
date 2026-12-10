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
const SUSPENDED_LABEL: &str = "Suspended after review, not an obligation now;";
const REPOSITORY_ARG: &str = "repository";
const QUERY_ARG: &str = "query";
const IDS_ARG: &str = "ids";
const AGAIN_ARG: &str = "again";
const REFERENCES_ARG: &str = "references";
const SKILL_PREFIX: &str = "repo:";
const DEPTH_ARG: &str = "depth";
const RULE_PREFIX: &str = "HDP-";
const DEFAULT_DEPTH: u64 = 2;
const MAX_DEPTH: u64 = 3;
const MIN_DEPTH: u64 = 1;
const MAX_DELIVERY_SCOPES: usize = 512;
const MAX_GET_IDS: usize = 8;
const MAX_SEARCH_RESULTS: usize = 5;
const MAX_EXCERPT_CHARS: usize = 700;
const SECTION_PREFIX: &str = "## ";
const RESULT_SEPARATOR: &str = "\n\n---\n\n";
const EXCERPT_SEPARATOR: &str = "\n\n";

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
            "description": "HDP's applicable standards, rules and repository skills (repo:<name>). The obligations that apply already come with the turn; this gives their depth. With ids, opens a standard's full text or a rule (HDP-SEC-001) at a depth. With no ids, shows the index, rules and layout. Use again=true to reopen a result from this turn.",
            "inputSchema": object(json!({
                "ids": { "type": "array", "items": { "type": "string" }, "description": "Standard or rule ids, e.g. [\"error-handling\", \"HDP-SEC-001\"]. Leave out for the index." },
                "depth": { "type": "integer", "minimum": 1, "maximum": 3, "description": "For a rule: 1 why and exceptions, 2 also when it applies and how it is verified (default), 3 also sources and the standard's procedure." },
                "again": { "type": "boolean", "description": "Give them again even if already given in this turn." },
                "repository": repository,
                "references": { "type": "boolean", "description": "With one unit id, find implementation passages in permitted reference repositories." }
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
    pub generation: Option<String>,
    pub excluded_projects: Vec<String>,
    pub cloud: bool,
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
    let home = place.project;
    let disabled = home.as_ref().is_some_and(|project| !enabled.iter().any(|enabled_project| enabled_project.id == project.id));
    if disabled {
        return None;
    }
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
    let wanted = text(args, REPOSITORY_ARG);
    if let Some(home) = &place.home {
        let matches_home = wanted.as_deref().is_none_or(|name| crate::harness::find(std::slice::from_ref(home), name).is_some());
        if !matches_home {
            return Err(format!("this run is scoped to {}", home.name));
        }
        let mut project = home.clone();
        project.local_path = place.root.clone();
        return Ok((project, PathBuf::from(&place.root)));
    }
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

type Delivery = (String, String, String);
type Given = HashMap<Delivery, HashMap<String, String>>;

static GIVEN: LazyLock<Mutex<Given>> = LazyLock::new(Default::default);
static REVIEWED: LazyLock<Mutex<HashMap<(String, String), String>>> = LazyLock::new(Default::default);

pub async fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    let mut place = place(&caller.root, &caller.session).ok_or("HDP is unavailable in this repository")?;
    place.enabled.retain(|project| !caller.excluded_projects.contains(&project.id));
    let home_excluded = place.home.as_ref().is_some_and(|project| caller.excluded_projects.contains(&project.id));
    if home_excluded || place.enabled.is_empty() {
        return Err("standards are not on for any repository here\na person turns them on in Ajustes › Herramientas de IA › HDP".into());
    }
    let generation = caller.generation.as_ref().map(|generation| {
        (caller.conversation.clone().unwrap_or_default(), caller.session.clone(), generation.clone())
    });
    match name {
        STANDARDS_GET => {
            let wants_references = args.get(REFERENCES_ARG).and_then(Value::as_bool).unwrap_or_default();
            let references = if wants_references {
                let (project, root) = target(&place, args)?;
                let ids = args.get(IDS_ARG).and_then(Value::as_array);
                let id = ids.filter(|ids| ids.len() == 1).and_then(|ids| ids.first()).and_then(Value::as_str);
                let standards = applicable(&project);
                let query = id.and_then(|id| standards.iter().find(|standard| standard.id == id)).and_then(|standard| {
                    let unit = standard.unit.as_ref()?;
                    unit.reference_query.as_deref()
                });
                let query = query.ok_or("reference lookup needs one applicable unit with a reference query")?;
                let root = root.to_string_lossy();
                Some(crate::knowledge::reference_answer(&root, query, caller.cloud).await?)
            } else {
                None
            };
            let mut result = get(&place, generation.as_ref(), args)?;
            if let Some(references) = references {
                result.push_str(RESULT_SEPARATOR);
                result.push_str(&references);
            }
            Ok(result)
        }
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
            let review_scope = caller.generation.as_deref().unwrap_or(&caller.session);
            review(&project, &root, review_scope).await
        }
        VERIFY_CHANGES if caller.acts => {
            let (project, root) = target(&place, args)?;
            let report = crate::harness::evidence::verify_root(&project, &root).await?;
            Ok(serde_json::to_string_pretty(&crate::harness::evidence::summarize(&report)).unwrap_or_default())
        }
        _ => Err(format!("{name} is not available to this run")),
    }
}

fn applicable(project: &Project) -> Vec<crate::standards::Standard> {
    crate::ai_usage::with_conn(|conn| crate::standards::for_repository(conn, project)).unwrap_or_default()
}

fn get(place: &Place, generation: Option<&Delivery>, args: &Value) -> Result<String, String> {
    let ids = args.get(IDS_ARG).and_then(Value::as_array).map(|items| {
        items.iter().filter_map(Value::as_str).map(str::trim).collect::<Vec<_>>()
    }).unwrap_or_default();
    let target_named = text(args, REPOSITORY_ARG).is_some();
    if ids.is_empty() && !target_named {
        return Ok(index(place));
    }
    let (project, root) = target(place, args)?;
    if ids.is_empty() {
        let scoped = Place { root: project.local_path.clone(), home: Some(project), enabled: Vec::new() };
        return Ok(index(&scoped));
    }
    let again = args.get(AGAIN_ARG).and_then(Value::as_bool).unwrap_or_default();
    let standards = applicable(&project);
    let skills = crate::standards::repo_skills(&root);
    let mut out = Vec::new();
    let mut already = Vec::new();
    for id in ids.into_iter().take(MAX_GET_IDS) {
        let depth = args.get(DEPTH_ARG).and_then(Value::as_u64).unwrap_or(DEFAULT_DEPTH).clamp(MIN_DEPTH, MAX_DEPTH);
        let item = if id.starts_with(RULE_PREFIX) {
            standards.iter().find_map(|standard| standard.rules.iter().find(|rule| rule.id == id).map(|rule| (standard, rule)))
                .map(|(standard, rule)| (format!("{}@{depth}", rule.content_hash()), rule_text(standard, rule, depth)))
                .ok_or_else(|| format!("«{id}» is not a rule of the standards that apply in {}.", project.name))
        } else if let Some(name) = id.strip_prefix(SKILL_PREFIX) {
            let found = skills.iter().find(|skill| skill.id == id);
            found.and_then(|skill| std::fs::read_to_string(root.join(&skill.path)).ok())
                .map(|text| {
                    let hash = crate::harness::sha256(text.as_bytes());
                    (hash, format!("# {id} (repository skill, takes precedence)\n{text}"))
                })
                .ok_or_else(|| format!("The repository has no readable skill «{name}»."))
        } else {
            standards.iter().find(|standard| standard.id == id)
                .map(|standard| {
                    let mut body = format!("# {} — {}\n{}", standard.id, standard.title, standard.body);
                    if let Some(unit) = &standard.unit {
                        let sources = unit.sources.join("\n");
                        let related = unit.related.join(", ");
                        let verification = unit.verification.join(", ");
                        body.push_str(&format!("\n\nVersion {} · reviewed {}\nRelated: {related}\nVerification candidates: {verification}\nSources:\n{sources}", unit.version, unit.reviewed_at));
                    }
                    (standard.hash.clone(), body)
                })
                .ok_or_else(|| format!("«{id}» is not available in {}. Use the catalogue for this repository.", project.name))
        };
        let (digest, body) = match item {
            Ok(item) => item,
            Err(message) => {
                out.push(message);
                continue;
            }
        };
        let key = format!("{}\0{}\0{id}", project.id, root.display());
        if already_given(generation, key, digest, again) {
            already.push(id);
        } else {
            out.push(body);
        }
    }
    if !already.is_empty() {
        let ids = already.join(", ");
        out.push(format!("Already given in this turn: {ids}. Use again=true to reopen."));
    }
    Ok(out.join(RESULT_SEPARATOR))
}

fn label_of<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_value(value).ok().and_then(|value| value.as_str().map(str::to_string)).unwrap_or_default()
}

/// One rule at a depth: 1 the why and its exceptions, 2 also when it applies, its relations and
/// how it is verified, 3 also its sources and the procedure of the standard it belongs to.
fn rule_text(standard: &crate::standards::Standard, rule: &crate::standards::rules::Rule, depth: u64) -> String {
    let mut out = vec![
        format!("# {} {} [{}] v{} — {} ({})", rule.id, rule.severity.label(), rule.authority.label(), rule.version, standard.title, standard.id),
        rule.statement.clone(),
        format!("Why: {}", rule.rationale),
    ];
    if let Some(review) = rule.review.as_ref().filter(|_| rule.suspended()) {
        out.insert(1, format!("{SUSPENDED_LABEL} {}: {}", review.reviewed_at, review.note));
    }
    for exception in &rule.exceptions {
        out.push(format!("Exception {}: when {} → requires {}", exception.id, exception.when, exception.requires));
    }
    if depth >= DEFAULT_DEPTH {
        let conditions = |label: &str, items: &[String]| (!items.is_empty()).then(|| format!("{label}: {}", items.join(", ")));
        out.extend(conditions("Applies when all of", &rule.applies.all));
        out.extend(conditions("Applies when any of", &rule.applies.any));
        out.extend(conditions("Not when any of", &rule.applies.none));
        out.extend(conditions("Related", &rule.related));
        out.extend(conditions("Supersedes", &rule.supersedes));
        out.extend(conditions("Conflicts with", &rule.conflicts));
        let verifiers = if rule.verification.verifiers.is_empty() { "none automated".to_string() } else { rule.verification.verifiers.join(", ") };
        out.push(format!("Verified: {} ({} coverage) by {verifiers}", label_of(&rule.verification.mode), label_of(&rule.verification.coverage)));
    }
    if depth >= MAX_DEPTH {
        if let Some(review) = &rule.review {
            out.push(format!("Reviewed {} ({}, {}): {}", review.reviewed_at, label_of(&review.basis), label_of(&review.outcome), review.note));
        }
        for source in &rule.sources {
            let url = source.url.as_deref().unwrap_or_default();
            let reviewed = source.reviewed_at.as_deref().unwrap_or_default();
            out.push(format!("Source ({}, {} {reviewed}): {} {url} — {}", label_of(&source.kind), label_of(&source.status), source.title, source.claim));
        }
        out.push(format!("\n## {} — {}\n{}", standard.id, standard.title, standard.body));
    }
    out.join("\n")
}

fn already_given(scope: Option<&Delivery>, key: String, digest: String, again: bool) -> bool {
    let (Some(scope), Ok(mut given)) = (scope, GIVEN.lock()) else { return false };
    let missing = !given.contains_key(scope);
    if missing && given.len() >= MAX_DELIVERY_SCOPES {
        given.clear();
    }
    let units = given.entry(scope.clone()).or_default();
    let matches = units.get(&key) == Some(&digest);
    units.insert(key, digest);
    matches && !again
}

fn search(place: &Place, args: &Value) -> Result<String, String> {
    let (project, _) = target(place, args)?;
    let query = text(args, QUERY_ARG).ok_or("query is required")?;
    let terms = crate::knowledge::index::query_terms(&query);
    if terms.is_empty() {
        return Err("query needs a searchable term".into());
    }
    let mut hits = Vec::new();
    let standards = applicable(&project);
    for standard in &standards {
        let intro = format!("{} {}", standard.title, standard.description);
        let titled = crate::knowledge::index::matched_in(&terms, &intro, false).len();
        let mut heading = standard.title.as_str();
        let mut section = String::new();
        let mut flush = |heading: &str, section: &str| {
            let excerpt = section.trim();
            if excerpt.is_empty() {
                return;
            }
            let evidence = format!("{heading} {excerpt}");
            let matched = crate::knowledge::index::matched_in(&terms, &evidence, true);
            let sufficient = matched.len() >= terms.len().min(2) || matched.iter().any(|term| term.code_like);
            if sufficient {
                let score = (matched.len(), titled, standard.unit.is_some());
                let excerpt: String = excerpt.chars().take(MAX_EXCERPT_CHARS).collect();
                hits.push((score, format!("[{}] {} › {heading}\n{excerpt}", standard.id, standard.title)));
            }
        };
        for line in standard.body.lines() {
            let title = line.strip_prefix(SECTION_PREFIX);
            if let Some(title) = title {
                flush(heading, &section);
                heading = title;
                section.clear();
            } else {
                section.push_str(line);
                section.push('\n');
            }
        }
        flush(heading, &section);
    }
    hits.sort_by(|a, b| b.0.cmp(&a.0));
    if hits.is_empty() {
        return Ok(format!("No applicable standard matched «{query}»."));
    }
    let results: Vec<_> = hits.into_iter().take(MAX_SEARCH_RESULTS).map(|(_, excerpt)| excerpt).collect();
    Ok(results.join(EXCERPT_SEPARATOR))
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
        let standards = applicable(&project);
        let revisions = standards.iter().map(|standard| standard.hash.as_str()).collect::<Vec<_>>().join(RESULT_SEPARATOR);
        let root_identity = format!("{}\0{}", project.id, root.display());
        let key = (conversation, root_identity);
        let digest = crate::harness::candidate::digest(&root);
        if let (Ok(digest), Ok(mut reviewed)) = (digest, REVIEWED.lock()) {
            let state = format!("{digest}\0{revisions}");
            if reviewed.get(&key) == Some(&state) {
                return Ok("No file changed since your last standards_review: nothing new to review. Finish, or say what is left.".into());
            }
            let missing = !reviewed.contains_key(&key);
            if missing && reviewed.len() >= MAX_DELIVERY_SCOPES {
                reviewed.clear();
            }
            reviewed.insert(key, state);
        }
        let findings = crate::standards::structure::findings(&root);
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
    let (_, base) = hdp_project(root, file, "project-structure")?;
    crate::standards::structure::placement_warning(&base, file)
}

/// The repository with standards on that `file` (absolute) belongs to, and its root — `None` when
/// standards are off there, or the person turned `standard` off for it.
fn hdp_project(root: &str, file: &Path, standard: &str) -> Option<(Project, PathBuf)> {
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
    if off.contains(standard) {
        return None;
    }
    Some((project, base))
}

// ───────────────────────────── content, before a write ─────────────────────────────
//
// What the new lines of a write break, judged before the write happens, where CodeFlow sees the
// call first: Claude's permission prompt (`codemap::mcp::hdp_refusal`), an ACP engine's permission
// request (`acp::hdp_refusal`) and the local agent's own `write_file`/`edit_file`.
//
// **Demonstrated, or only possible.** A detector's match is a *demonstrated* violation only when the
// text by itself is the forbidden thing, whatever surrounds it (see `CONTENT_CHECKS`), it sits in
// code that is not a test, the rule naming the detector is mandatory and applies to the
// repository, and no approved exception covers the file. That is refused once, as a misplaced new
// file is: written again to the same place with the same line, it goes through and the override is
// recorded (`content_events`). Every other match is *possible*: a syntactic coincidence the context
// may make legitimate, so it is a warning and never a refusal.
//
// **Where the warning goes.** Claude's permission prompt answers a yes or a no and carries no text
// with a yes, so there the warning is kept here (in memory, shown nowhere) and the same detectors
// report it after the turn, in the verification of the candidate. ACP's answer carries no text with
// a no either, and opencode ends the whole turn on one, so over ACP even a demonstrated violation is
// only a warning (`write_refusal`'s `refuse_content`). The local agent's tools answer with text: the warning
// rides the tool's result.
//
// **What this does not control.** It is not prevention: only the calls above are seen before they
// write. Not seen, and so only verified after the turn: the shell (`cat >`, `sed -i`, `tee`, a
// script, a code generator, a package manager), Codex's `apply_patch`, writes on a turn that asks no
// permission (acceptEdits, «Completo»), an editor outside CodeFlow, git itself (checkout, stash,
// merge, rebase), the user's own MCP servers, subagents the engine starts, and every write of the
// engines with no interception at all (codex, grok, cline, custom).

const CONTENT_CODE_FILES: &[&str] = &["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.py", "*.java", "*.kt", "*.cs", "*.go", "*.rs", "*.php", "*.rb", "*.vue", "*.svelte"];
const CONTENT_SCRIPT_FILES: &[&str] = &["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.vue", "*.svelte"];
const CONTENT_TS_FILES: &[&str] = &["*.ts", "*.tsx", "*.mts", "*.cts"];
const CONTENT_RUST_FILES: &[&str] = &["*.rs"];
const CONTENT_TEST_FILES: &[&str] = &["*.test.*", "*.spec.*", "*_test.*", "test_*.py", "**/tests/**", "**/test/**", "**/__tests__/**", "*Test.java", "*Tests.cs"];
const CONTENT_RUST_DETECTOR: &str = "structural:rust-blocking-in-async";
const CONTENT_SQL_DETECTOR: &str = "structural:sql-concatenation";
const CONTENT_RUST_FN: &str = r#"^\s*(pub(\([^)]*\))?\s+)?(async\s+)?(unsafe\s+)?fn\s+\w+"#;
const CONTENT_RUST_ASYNC: &str = r#"\basync\s+(unsafe\s+)?fn\b"#;
const CONTENT_INTERPOLATION: &str = r#"\$\{([^}]*)\}"#;
const CONTENT_ALLOWLIST_LOOKUP: &str = r#"^\s*[A-Z][A-Z0-9_]*\s*(\[[^\]]*\]|\.[A-Za-z_]\w*)\s*$"#;
const CONTENT_QUOTED_CONCATENATION: &str = r#"["'`]\s*\+|\+\s*["'`]"#;
const CONTENT_MAX_EXCERPT: usize = 160;
const CONTENT_MAX_EVENTS: usize = 256;
const CONTENT_MAX_BYTES: usize = 512 * 1024;
const CONTENT_MAX_SAID: usize = 5;

/// One detector, as the verification after the turn has it (`verifiers::DETECTORS`, whose patterns
/// these copy: that table is private to the verifier), plus — only where the text alone is the
/// violation — the narrower pattern that demonstrates it before a write.
struct ContentCheck {
    detector: &'static str,
    files: &'static [&'static str],
    possible: &'static str,
    /// `None`: this detector can only suggest. Why, for each, below.
    demonstrated: Option<&'static str>,
    skip_tests: bool,
}

const CONTENT_CHECKS: &[ContentCheck] = &[
    // Possible: a constant, or an identifier from an allowlist, concatenated into a query is safe;
    // only where the value comes from says it is not.
    ContentCheck { detector: CONTENT_SQL_DETECTOR, files: CONTENT_CODE_FILES, possible: r#"(?i)(["'][^"'\n]*\b(select|insert|update|delete)\b[^"'\n]*["']\s*\+|`[^`\n]*\b(select|insert|update|delete)\b[^`\n]*\$\{|\bf["'][^"'\n]*\b(select|insert|update|delete)\b[^"'\n]*\{|format!\s*\(\s*"[^"\n]*\b(select|insert|update|delete)\b[^"\n]*\{)"#, demonstrated: None, skip_tests: false },
    // Possible: a placeholder, a fixture or a documented example looks the same as a real secret.
    ContentCheck { detector: "structural:hardcoded-secret", files: CONTENT_CODE_FILES, possible: r#"(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s$<{]{8,}["']"#, demonstrated: None, skip_tests: false },
    // Possible: constant or sanitised HTML through the same sink is not an injection.
    ContentCheck { detector: "structural:html-injection-sink", files: CONTENT_SCRIPT_FILES, possible: r#"dangerouslySetInnerHTML|\.innerHTML\s*=|\bv-html\b|\.outerHTML\s*="#, demonstrated: None, skip_tests: false },
    // Demonstrable: these settings, written so, switch certificate validation off — nothing around
    // them changes what they do. The bare name of the Node variable (read, or set to 1) is not.
    ContentCheck {
        detector: "structural:tls-verification-off",
        files: CONTENT_CODE_FILES,
        possible: r#"rejectUnauthorized\s*:\s*false|verify\s*=\s*False\b|danger_accept_invalid_certs\s*\(\s*true|NODE_TLS_REJECT_UNAUTHORIZED|InsecureSkipVerify\s*:\s*true"#,
        // Python's `verify=False` and the Node variable are only possible: `verify` is a keyword of
        // many calls that are not TLS (`jwt.decode`), and the variable may be read or documented.
        // A demonstrated match must also be code — not in a comment or a string (`in_code`).
        demonstrated: Some(r#"\brejectUnauthorized\s*:\s*false\b|danger_accept_invalid_certs\s*\(\s*true\s*\)|\bInsecureSkipVerify\s*:\s*true\b"#),
        skip_tests: false,
    },
    // Possible: evaluating a constant is not evaluating data (the rule's own review says so).
    ContentCheck { detector: "structural:dynamic-eval", files: CONTENT_SCRIPT_FILES, possible: r#"\beval\s*\(|\bnew\s+Function\s*\("#, demonstrated: None, skip_tests: false },
    // Possible: whether ignoring the error is right depends on what the block guards.
    ContentCheck { detector: "structural:empty-catch", files: CONTENT_CODE_FILES, possible: r#"catch\s*(\([^)]*\))?\s*\{\s*\}|except[^:\n]*:\s*pass\b"#, demonstrated: None, skip_tests: false },
    // Possible: `any` at an untyped boundary, or a cast the rule allows, reads the same.
    ContentCheck { detector: "structural:ts-any", files: CONTENT_TS_FILES, possible: r#":\s*any\b|\bas\s+any\b|<any>|\bas\s+unknown\s+as\b"#, demonstrated: None, skip_tests: true },
    // Demonstrable: a `@ts-ignore`/`@ts-nocheck` directive comment suppresses the compiler, which
    // the rule forbids outright (`@ts-expect-error` is its allowed form). In a string it is not one.
    ContentCheck { detector: "structural:ts-suppression", files: CONTENT_TS_FILES, possible: r#"@ts-ignore|@ts-nocheck"#, demonstrated: Some(r#"^\s*(//|/\*+|\*)\s*@ts-(ignore|nocheck)\b"#), skip_tests: false },
    // Possible: the call may run inside `spawn_blocking` or a closure handed to another thread.
    ContentCheck { detector: CONTENT_RUST_DETECTOR, files: CONTENT_RUST_FILES, possible: r#"\bstd::fs::|\bstd::thread::sleep\b|\bthread::sleep\s*\(|\bstd::net::TcpStream\b|\.read_to_string\s*\(|\bFile::open\s*\("#, demonstrated: None, skip_tests: true },
    // Possible: a skipped or trivial test may be a deliberate, explained one; tests are where it lives.
    ContentCheck { detector: "structural:skipped-test", files: CONTENT_CODE_FILES, possible: r#"\b(it|test|describe)\.(skip|only)\s*\(|\bx(it|describe)\s*\(|#\[ignore\]|@Disabled\b|@Ignore\b|@pytest\.mark\.skip|\[Ignore\]"#, demonstrated: None, skip_tests: false },
    ContentCheck { detector: "structural:trivial-assertion", files: CONTENT_CODE_FILES, possible: r#"expect\s*\(\s*true\s*\)\s*\.\s*toBe\s*\(\s*true\s*\)|assert!\s*\(\s*true\s*\)|\bassert\s+True\b|assertTrue\s*\(\s*true\s*\)|assert_eq!\s*\(\s*1\s*,\s*1\s*\)"#, demonstrated: None, skip_tests: false },
];

struct CompiledCheck {
    check: &'static ContentCheck,
    possible: regex::Regex,
    demonstrated: Option<regex::Regex>,
}

static COMPILED_CHECKS: LazyLock<Vec<CompiledCheck>> = LazyLock::new(|| {
    CONTENT_CHECKS
        .iter()
        .map(|check| CompiledCheck {
            check,
            possible: regex::Regex::new(check.possible).expect("a content pattern is a valid regex"),
            demonstrated: check.demonstrated.map(|pattern| regex::Regex::new(pattern).expect("a content pattern is a valid regex")),
        })
        .collect()
});
static CONTENT_PATTERNS: LazyLock<[regex::Regex; 5]> = LazyLock::new(|| {
    [CONTENT_RUST_FN, CONTENT_RUST_ASYNC, CONTENT_INTERPOLATION, CONTENT_ALLOWLIST_LOOKUP, CONTENT_QUOTED_CONCATENATION].map(|p| regex::Regex::new(p).expect("valid regex"))
});

/// Whether a detector's match is the violation itself, or only a sign of one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Certainty {
    Demonstrated,
    Possible,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentHit {
    pub rule: String,
    pub severity: &'static str,
    pub statement: String,
    pub detector: &'static str,
    pub certainty: Certainty,
    pub line: usize,
    pub excerpt: String,
}

/// What happened to a write the content check saw.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentEvent {
    pub root: String,
    pub file: String,
    /// `refused`, `written-after-refusal` (the second attempt, recorded) or `warned`.
    pub outcome: &'static str,
    pub hit: ContentHit,
    pub at: String,
}

/// The answer to one write: a refusal (only for a demonstrated violation, once), and the warnings
/// for what is only possible.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ContentVerdict {
    pub refusal: Option<String>,
    pub warnings: Vec<String>,
}

impl ContentVerdict {
    /// The warnings as one note to append to a tool's result; empty when there are none.
    pub fn note(&self) -> String {
        if self.warnings.is_empty() {
            return String::new();
        }
        format!("\n{}", self.warnings.join("\n"))
    }
}

static CONTENT_REFUSED: LazyLock<Mutex<BTreeSet<String>>> = LazyLock::new(Default::default);
static CONTENT_EVENTS: LazyLock<Mutex<Vec<ContentEvent>>> = LazyLock::new(Default::default);

/// What the content check refused, let through after a refusal, or warned of in `root`, oldest
/// first. In memory only, and nothing shows it yet (tests read it): a restart forgets it, and what
/// the person sees is the verification of the candidate, which reports the same detectors.
#[cfg(test)]
pub fn content_events(root: &str) -> Vec<ContentEvent> {
    CONTENT_EVENTS.lock().map(|events| events.iter().filter(|event| event.root == root).cloned().collect()).unwrap_or_default()
}

fn record_content(root: &str, file: &str, outcome: &'static str, hit: &ContentHit) {
    if let Ok(mut events) = CONTENT_EVENTS.lock() {
        if events.len() >= CONTENT_MAX_EVENTS {
            events.remove(0);
        }
        events.push(ContentEvent { root: root.to_string(), file: file.to_string(), outcome, hit: hit.clone(), at: crate::harness::now() });
    }
}

fn content_globs(globs: &[&str]) -> Vec<String> {
    globs.iter().map(|glob| glob.to_string()).collect()
}

/// Test folders the verifier's globs do not name, which a refusal must not mistake for product code.
const CONTENT_EXTRA_TEST_DIRS: &[&str] = &["e2e/", "cypress/", "playwright/", "fixtures/", "testdata/"];

fn content_is_test(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    let globs = content_globs(CONTENT_TEST_FILES);
    crate::harness::matches_any(file, &globs)
        || crate::harness::matches_any(name, &globs)
        || CONTENT_EXTRA_TEST_DIRS.iter().any(|dir| file.starts_with(dir) || file.contains(&format!("/{dir}")))
}

/// Whether the match at `start` of `line` is code: the line is not a comment, and the match is not
/// inside a string literal opened earlier on the line. Only a match in code can be demonstrated.
fn in_code(line: &str, start: usize) -> bool {
    let trimmed = line.trim_start();
    if ["//", "#", "/*", "*", "<!--", "--"].iter().any(|mark| trimmed.starts_with(mark)) {
        return false;
    }
    let before = &line[..start];
    if before.contains("//") || before.contains(" #") || before.contains("/*") {
        return false;
    }
    ['"', '\'', '`'].iter().all(|quote| before.chars().filter(|c| c == quote).count() % 2 == 0)
}

fn content_applies(check: &ContentCheck, file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    let globs = content_globs(check.files);
    let matched = crate::harness::matches_any(name, &globs) || crate::harness::matches_any(file, &globs);
    matched && !(check.skip_tests && content_is_test(file))
}

/// The line numbers (1-based) of `after` that `before` did not have: a multiset of lines, so a
/// moved line is not new and a duplicated one is.
fn added_lines(before: Option<&str>, after: &str) -> BTreeSet<usize> {
    let mut old: HashMap<&str, usize> = HashMap::new();
    for line in before.unwrap_or_default().lines() {
        *old.entry(line.trim()).or_default() += 1;
    }
    let mut added = BTreeSet::new();
    for (index, line) in after.lines().enumerate() {
        match old.get_mut(line.trim()) {
            Some(count) if *count > 0 => *count -= 1,
            _ => {
                added.insert(index + 1);
            }
        }
    }
    added
}

fn only_allowlisted_identifiers(line: &str) -> bool {
    let [_, _, interpolation, allowlist, concatenation] = &*CONTENT_PATTERNS;
    let expressions: Vec<&str> = interpolation.captures_iter(line).filter_map(|found| found.get(1)).map(|found| found.as_str()).collect();
    !expressions.is_empty() && !concatenation.is_match(line) && expressions.iter().all(|expression| allowlist.is_match(expression))
}

/// Each new line's matches, with how sure each is. `rules`: the applicable rules of the
/// repository and whether each applies for sure; a detector no rule names says nothing.
fn content_hits(relative: &str, before: Option<&str>, after: &str, standards: &[crate::standards::Standard], stack: &BTreeSet<String>, exceptions: &[crate::standards::exceptions::Exception]) -> Vec<ContentHit> {
    use crate::standards::applicability::{self, Applies, Evidence, Phase};
    if after.len() > CONTENT_MAX_BYTES {
        return Vec::new();
    }
    let added = added_lines(before, after);
    if added.is_empty() {
        return Vec::new();
    }
    let files = BTreeSet::from([relative.to_string()]);
    let code: Vec<String> = after.lines().enumerate().filter(|(index, _)| added.contains(&(index + 1))).map(|(_, line)| line.to_string()).collect();
    let operations = crate::standards::operations::detect(&crate::standards::operations::Material { question: "", files: &files, code: &code });
    let evidence = Evidence { stack: stack.clone(), files, operations, ..Evidence::default() };
    let is_test = content_is_test(relative);
    let [rust_fn, rust_async, ..] = &*CONTENT_PATTERNS;
    let mut hits = Vec::new();
    for compiled in COMPILED_CHECKS.iter() {
        let check = compiled.check;
        if !content_applies(check, relative) {
            continue;
        }
        let rules: Vec<(&crate::standards::rules::Rule, Applies)> = standards
            .iter()
            .flat_map(|standard| standard.rules.iter().map(move |rule| (standard, rule)))
            .filter(|(_, rule)| !rule.suspended() && rule.verification.verifiers.iter().any(|verifier| verifier == check.detector))
            .map(|(standard, rule)| (rule, applicability::classify(rule, standard, &evidence, Phase::Verification).applies))
            .filter(|(_, applies)| *applies != Applies::NotApplicable)
            .filter(|(rule, _)| !exceptions.iter().any(|exception| exception.rule_id == rule.id && exception.covers(relative)))
            .collect();
        if rules.is_empty() {
            continue;
        }
        let mut in_async = false;
        // A Rust test module inside a source file: what follows `#[cfg(test)]` is test code.
        let mut in_test_module = false;
        for (index, line) in after.lines().enumerate() {
            if line.trim_start().starts_with("#[cfg(test)]") {
                in_test_module = true;
            }
            if check.detector == CONTENT_RUST_DETECTOR && rust_fn.is_match(line) {
                in_async = rust_async.is_match(line);
            }
            if !added.contains(&(index + 1)) || !compiled.possible.is_match(line) {
                continue;
            }
            if check.detector == CONTENT_RUST_DETECTOR && !in_async {
                continue;
            }
            if check.detector == CONTENT_SQL_DETECTOR && only_allowlisted_identifiers(line) {
                continue;
            }
            let literal = !in_test_module && compiled.demonstrated.as_ref().and_then(|pattern| pattern.find(line)).is_some_and(|found| check.detector == "structural:ts-suppression" || in_code(line, found.start()));
            let excerpt: String = line.trim().chars().take(CONTENT_MAX_EXCERPT).collect();
            for (rule, applies) in &rules {
                let demonstrated = literal && !is_test && rule.severity.mandatory() && *applies == Applies::Applicable;
                hits.push(ContentHit {
                    rule: rule.id.clone(),
                    severity: rule.severity.label(),
                    statement: rule.statement.clone(),
                    detector: check.detector,
                    certainty: if demonstrated { Certainty::Demonstrated } else { Certainty::Possible },
                    line: index + 1,
                    excerpt: excerpt.clone(),
                });
            }
        }
    }
    hits
}

/// The verdict on a write of `after` over `before` to `relative` in the repository at `root`:
/// demonstrated violations refused the first time and let through (recorded) the second; possible
/// ones turned into warnings.
fn content_verdict(root: &str, relative: &str, hits: Vec<ContentHit>) -> ContentVerdict {
    let mut verdict = ContentVerdict::default();
    let mut refused = Vec::new();
    for hit in hits {
        match hit.certainty {
            Certainty::Demonstrated => {
                let normalized: String = hit.excerpt.split_whitespace().collect::<Vec<_>>().join(" ");
                let key = format!("{root}\u{0}{relative}\u{0}{}\u{0}{normalized}", hit.rule);
                let first = CONTENT_REFUSED.lock().map(|mut seen| seen.insert(key)).unwrap_or(false);
                if first {
                    record_content(root, relative, "refused", &hit);
                    refused.push(hit);
                } else {
                    record_content(root, relative, "written-after-refusal", &hit);
                }
            }
            Certainty::Possible => {
                record_content(root, relative, "warned", &hit);
                if verdict.warnings.len() < CONTENT_MAX_SAID {
                    verdict.warnings.push(format!(
                        "HDP: possible violation of {} {} at {relative}:{} (`{}`), a syntactic match and not a verdict: read it, it may be what the rule allows.",
                        hit.rule, hit.severity, hit.line, hit.excerpt
                    ));
                }
            }
        }
    }
    if !refused.is_empty() {
        let lines: Vec<String> = refused.iter().take(CONTENT_MAX_SAID).map(|hit| format!("- line {}: `{}` breaks {} {}: {}", hit.line, hit.excerpt, hit.rule, hit.severity, hit.statement)).collect();
        verdict.refusal = Some(format!(
            "Not written yet: {relative} would break a mandatory rule, and the line itself is the violation (HDP, Estándares de CodeFlow):\n{}\nChange it. If an exception really applies here, write the same again and it goes through — and say why in your answer.",
            lines.join("\n")
        ));
    }
    verdict
}

/// What HDP says of a write of `after` over `before` to `file` (absolute) in the repository at
/// `root`, before the write. Nothing where standards are off, or the file is not in a repository
/// with them on. Blocking: it reads the database and the file's repository.
pub fn content_check(root: &str, file: &Path, before: Option<&str>, after: &str) -> ContentVerdict {
    content_judged(root, file, before, after, true)
}

/// [`content_check`] where no refusal can be delivered: every hit, demonstrated or not, is a warning.
fn content_warnings(root: &str, file: &Path, before: Option<&str>, after: &str) -> ContentVerdict {
    content_judged(root, file, before, after, false)
}

fn content_judged(root: &str, file: &Path, before: Option<&str>, after: &str, may_refuse: bool) -> ContentVerdict {
    let Some((project, base)) = hdp_project(root, file, "") else { return ContentVerdict::default() };
    let file = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    let file = match file.parent().and_then(|dir| dir.canonicalize().ok()) {
        Some(dir) if !file.exists() => dir.join(file.file_name().unwrap_or_default()),
        _ => file,
    };
    let Some(relative) = file.strip_prefix(&base).ok().map(|rel| rel.to_string_lossy().replace('\\', "/")) else { return ContentVerdict::default() };
    let loaded = crate::ai_usage::with_conn(|conn| (crate::standards::for_repository(conn, &project), crate::standards::exceptions::active(conn, &project.id)));
    let Some((standards, exceptions)) = loaded else { return ContentVerdict::default() };
    let stack = crate::standards::stack_tags(&base);
    let mut hits = content_hits(&relative, before, after, &standards, &stack, &exceptions);
    if !may_refuse {
        for hit in &mut hits {
            hit.certainty = Certainty::Possible;
        }
    }
    content_verdict(&base.to_string_lossy(), &relative, hits)
}

/// What a CLI's file tool call is refused before it writes `file` (absolute), once each: a new file
/// out of the layout, then a demonstrated violation in the lines it adds. A possible violation is
/// not refused: it is recorded (`content_events`), and reported again after the turn. `diffs`: an
/// ACP tool call's `content`. Blocking.
///
/// `refuse_content`: whether a demonstrated violation may be refused here. ACP passes `false`: its
/// answer is a bare no that carries no text for the model, and opencode ends the whole turn on one
/// (measured on 2.4.3) — so there a demonstrated violation is a warning too, recorded and verified
/// after the turn, and it does not use up the «once».
pub fn write_refusal(root: &str, file: &Path, input: &Value, diffs: Option<&Value>, refuse_content: bool) -> Option<String> {
    if let Some(refusal) = placement_refusal(root, file) {
        return Some(refusal);
    }
    let current = std::fs::read_to_string(file).ok();
    // An ACP call that edits several files carries one `diff` per file: judge this file's own, and
    // say nothing before the write when it cannot be told which one that is.
    let own_diff = diffs.and_then(Value::as_array).map(|items| {
        let diff_items: Vec<&Value> = items.iter().filter(|item| item["type"] == "diff").collect();
        let mine: Vec<Value> = diff_items
            .iter()
            .filter(|item| item["path"].as_str().is_none_or(|path| Path::new(path) == file || file.ends_with(path.trim_start_matches("./"))))
            .map(|item| (*item).clone())
            .collect();
        if diff_items.len() > 1 && mine.len() != 1 { None } else { Some(Value::Array(mine)) }
    });
    let own_diff = match own_diff {
        Some(None) => return None,
        Some(Some(items)) => Some(items),
        None => None,
    };
    let after = proposed_text(input, own_diff.as_ref(), current.as_deref())?;
    if !refuse_content {
        let _ = content_warnings(root, file, current.as_deref(), &after);
        return None;
    }
    content_check(root, file, current.as_deref(), &after).refusal
}

/// The text a file tool call would leave in `current` (the file as it is, `None` when it does not
/// exist): Claude's `Write`/`Edit`/`MultiEdit`, and the shapes ACP agents send in `rawInput` or in a
/// `diff` content item. `None` when the call's text cannot be read from it (a notebook, a shape not
/// known): then nothing is said before the write, and the verification after the turn still is.
pub fn proposed_text(input: &Value, diffs: Option<&Value>, current: Option<&str>) -> Option<String> {
    let text = |keys: &[&str]| keys.iter().find_map(|key| input.get(*key).and_then(Value::as_str)).map(str::to_string);
    let replace = |base: &str, old: &str, new: &str, all: bool| -> Option<String> {
        if old.is_empty() || !base.contains(old) {
            return None;
        }
        Some(if all { base.replace(old, new) } else { base.replacen(old, new, 1) })
    };
    if let Some(diff) = diffs.and_then(Value::as_array).and_then(|items| items.iter().find(|item| item["type"] == "diff")) {
        let new = diff["newText"].as_str()?;
        return match diff["oldText"].as_str() {
            None => Some(new.to_string()),
            Some(old) if current.is_none_or(|current| current == old) => Some(new.to_string()),
            Some(old) => replace(current?, old, new, false),
        };
    }
    if let Some(edits) = input.get("edits").and_then(Value::as_array) {
        let mut text = current?.to_string();
        for edit in edits {
            let old = edit.get("old_string").or_else(|| edit.get("oldString")).and_then(Value::as_str)?;
            let new = edit.get("new_string").or_else(|| edit.get("newString")).and_then(Value::as_str)?;
            let all = edit.get("replace_all").and_then(Value::as_bool).unwrap_or(false);
            text = replace(&text, old, new, all)?;
        }
        return Some(text);
    }
    if let (Some(old), Some(new)) = (text(&["old_string", "oldString", "old_text", "oldText"]), text(&["new_string", "newString", "new_text", "newText"])) {
        let all = input.get("replace_all").or_else(|| input.get("replaceAll")).and_then(Value::as_bool).unwrap_or(false);
        return replace(current?, &old, &new, all);
    }
    text(&["content", "contents", "text"])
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

    /// The check before a write says what the verification after the turn says: same detectors, same
    /// patterns, same files, same treatment of tests — a copy that drifted would warn about one thing
    /// and verify another.
    #[test]
    fn the_checks_before_a_write_are_the_verifiers_own_detectors() {
        for check in CONTENT_CHECKS {
            let (files, pattern, skip_tests) = crate::standards::verifiers::detector_spec(check.detector).unwrap_or_else(|| panic!("{}: no such detector", check.detector));
            assert_eq!(check.possible, pattern, "{}", check.detector);
            assert_eq!(check.files, files, "{}", check.detector);
            assert_eq!(check.skip_tests, skip_tests, "{}", check.detector);
        }
        assert_eq!(CONTENT_CHECKS.len(), 11, "every detector is checked before a write");
    }

    #[test]
    fn successful_delivery_is_replayed_when_scope_or_content_changes() {
        const CONVERSATION: &str = "hdp-dedup-test";
        const FIRST_GENERATION: &str = "first";
        const NEW_GENERATION: &str = "new";
        const ONE_REPO: &str = "one-repo/unit";
        const OTHER_REPO: &str = "other-repo/unit";
        const HASH: &str = "hash";
        const UPDATED: &str = "updated";
        let first = (CONVERSATION.into(), CONVERSATION.into(), FIRST_GENERATION.into());
        let next = (CONVERSATION.into(), CONVERSATION.into(), NEW_GENERATION.into());
        assert!(!already_given(Some(&first), ONE_REPO.into(), HASH.into(), false));
        assert!(already_given(Some(&first), ONE_REPO.into(), HASH.into(), false));
        assert!(!already_given(Some(&first), ONE_REPO.into(), UPDATED.into(), false));
        assert!(!already_given(Some(&first), OTHER_REPO.into(), HASH.into(), false));
        assert!(!already_given(Some(&next), ONE_REPO.into(), UPDATED.into(), false));
        assert!(!already_given(None, ONE_REPO.into(), UPDATED.into(), false));
    }

    #[test]
    fn the_pointer_names_hdp_and_stays_short() {
        // It rides the code map server's instructions, which Claude Code cuts at 4096 characters
        // together with everything else said there.
        assert!(POINTER.contains("HDP") && POINTER.contains("standards_get with no ids"), "{POINTER}");
        assert!(POINTER.chars().count() < 700, "{} chars", POINTER.chars().count());
    }

    #[test]
    fn a_rule_opens_deeper_at_each_depth_and_the_obligation_is_always_there() {
        let standard = crate::standards::parse(crate::standards::builtin_text("security").unwrap()).unwrap();
        let rule = standard.rules.iter().find(|rule| rule.id == "HDP-SEC-002").unwrap();
        let shallow = rule_text(&standard, rule, 1);
        let middle = rule_text(&standard, rule, 2);
        let deep = rule_text(&standard, rule, 3);
        for text in [&shallow, &middle, &deep] {
            assert!(text.contains(&rule.statement) && text.contains("obvious-placeholder"), "{text}");
        }
        assert!(!shallow.contains("Verified:") && middle.contains("Verified: static (partial coverage) by structural:hardcoded-secret"), "{middle}");
        assert!(!middle.contains("CWE-798") && deep.contains("CWE-798") && deep.contains("verified 2026-12-08"), "{deep}");
        assert!(shallow.len() < middle.len() && middle.len() < deep.len());
    }

    fn content_standards() -> Vec<crate::standards::Standard> {
        ["security", "typescript-types"].iter().map(|id| crate::standards::parse(crate::standards::builtin_text(id).unwrap()).unwrap()).collect()
    }

    fn typescript() -> BTreeSet<String> {
        BTreeSet::from(["typescript".to_string()])
    }

    fn judge(root: &str, file: &str, before: Option<&str>, after: &str, standards: &[crate::standards::Standard], exceptions: &[crate::standards::exceptions::Exception]) -> ContentVerdict {
        content_verdict(root, file, content_hits(file, before, after, standards, &typescript(), exceptions))
    }

    const TLS_OFF: &str = "const agent = new https.Agent({ rejectUnauthorized: false });\n";

    #[test]
    fn a_demonstrated_violation_is_refused_once_and_the_second_write_goes_through_recorded() {
        let root = "/hdp-content/demonstrated";
        let standards = content_standards();
        let first = judge(root, "src/client.ts", None, TLS_OFF, &standards, &[]);
        let refusal = first.refusal.expect("refused");
        assert!(refusal.contains("HDP-SEC-006") && refusal.contains("line 1"), "{refusal}");
        let second = judge(root, "src/client.ts", None, TLS_OFF, &standards, &[]);
        assert_eq!(second.refusal, None, "the second attempt goes through");
        let outcomes: Vec<&str> = content_events(root).iter().map(|event| event.outcome).collect();
        assert_eq!(outcomes, ["refused", "written-after-refusal"]);
    }

    #[test]
    fn a_syntactic_match_without_context_is_a_warning_and_never_a_refusal() {
        let root = "/hdp-content/possible";
        let standards = content_standards();
        for after in ["el.innerHTML = html;\n", "const out = eval(source);\n", "const note = \"use @ts-ignore\";\n"] {
            let verdict = judge(root, "src/view.ts", None, after, &standards, &[]);
            assert_eq!(verdict.refusal, None, "{after}");
            assert!(!verdict.warnings.is_empty() && verdict.note().contains("possible violation"), "{after}: {verdict:?}");
        }
        // The bare name of Node's variable is not switching validation off.
        let read = judge(root, "src/env.ts", None, "if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '1') {}\n", &standards, &[]);
        assert_eq!(read.refusal, None);
    }

    #[test]
    fn a_ts_ignore_directive_is_demonstrated() {
        let verdict = judge("/hdp-content/ts", "src/a.ts", None, "// @ts-ignore\nconst x: number = y;\n", &content_standards(), &[]);
        assert!(verdict.refusal.is_some_and(|refusal| refusal.contains("HDP-TS-003")));
    }

    /// The independent review's cases: a match that is a comment, a string, a `verify=` of something
    /// that is not TLS, or code under `#[cfg(test)]` or in an e2e folder warns and is never refused.
    #[test]
    fn a_match_that_is_not_product_code_is_a_warning_not_a_refusal() {
        let cases = [
            ("src/a.ts", "// Never pass rejectUnauthorized: false\n"),
            ("src/a.ts", "throw new Error(\"rejectUnauthorized: false is not allowed\");\n"),
            ("src/a.py", "claims = jwt.decode(raw, verify=False)\n"),
            ("src/a.py", "# requests.get(url, verify=False) is forbidden\n"),
            ("src/net.rs", "#[cfg(test)]\nmod tests {\n    fn client() { reqwest::Client::builder().danger_accept_invalid_certs(true); }\n}\n"),
            ("e2e/login.ts", "const agent = new https.Agent({ rejectUnauthorized: false });\n"),
        ];
        for (index, (file, text)) in cases.iter().enumerate() {
            let verdict = judge(&format!("/hdp-content/not-code-{index}"), file, None, text, &content_standards(), &[]);
            assert_eq!(verdict.refusal, None, "{file}: {text}");
        }
        // And the real thing still is refused.
        let verdict = judge("/hdp-content/real-tls", "src/client.ts", None, "const agent = new https.Agent({ rejectUnauthorized: false });\n", &content_standards(), &[]);
        assert!(verdict.refusal.is_some());
    }

    #[test]
    fn a_test_file_is_warned_and_not_refused() {
        let verdict = judge("/hdp-content/test", "src/client.test.ts", None, TLS_OFF, &content_standards(), &[]);
        assert_eq!(verdict.refusal, None);
        assert!(!verdict.warnings.is_empty());
    }

    #[test]
    fn an_exception_in_force_covers_the_file_and_nothing_is_said() {
        let exception: crate::standards::exceptions::Exception = serde_json::from_value(json!({
            "id": "e1", "projectId": "p", "ruleId": "HDP-SEC-006", "scope": "src/dev/**", "reason": "local proxy", "approvedBy": "person", "createdAt": "2026-12-09"
        }))
        .unwrap();
        let verdict = judge("/hdp-content/exception", "src/dev/proxy.ts", None, TLS_OFF, &content_standards(), &[exception]);
        assert_eq!(verdict, ContentVerdict::default());
    }

    #[test]
    fn a_standard_turned_off_says_nothing() {
        let without_security: Vec<_> = content_standards().into_iter().filter(|standard| standard.id != "security").collect();
        assert_eq!(judge("/hdp-content/off", "src/client.ts", None, TLS_OFF, &without_security, &[]), ContentVerdict::default());
    }

    #[test]
    fn only_the_new_lines_are_judged() {
        let verdict = judge("/hdp-content/old", "src/client.ts", Some(TLS_OFF), &format!("{TLS_OFF}const other = 1;\n"), &content_standards(), &[]);
        assert_eq!(verdict, ContentVerdict::default());
    }

    #[test]
    fn the_proposed_text_is_read_from_each_tool_shape() {
        let current = "a\nb\n";
        assert_eq!(proposed_text(&json!({"file_path": "x", "content": "z"}), None, Some(current)).as_deref(), Some("z"));
        assert_eq!(proposed_text(&json!({"file_path": "x", "old_string": "b", "new_string": "c"}), None, Some(current)).as_deref(), Some("a\nc\n"));
        assert_eq!(proposed_text(&json!({"filePath": "x", "oldString": "a", "newString": "q"}), None, Some(current)).as_deref(), Some("q\nb\n"));
        let multi = json!({"file_path": "x", "edits": [{"old_string": "a", "new_string": "1"}, {"old_string": "b", "new_string": "2"}]});
        assert_eq!(proposed_text(&multi, None, Some(current)).as_deref(), Some("1\n2\n"));
        let diff = json!([{"type": "diff", "path": "x", "oldText": current, "newText": "n\n"}]);
        assert_eq!(proposed_text(&json!({}), Some(&diff), Some(current)).as_deref(), Some("n\n"));
        let fragment = json!([{"type": "diff", "path": "x", "oldText": "b", "newText": "B"}]);
        assert_eq!(proposed_text(&json!({}), Some(&fragment), Some(current)).as_deref(), Some("a\nB\n"));
        assert_eq!(proposed_text(&json!({"notebook_path": "x", "new_source": "s"}), None, Some(current)), None);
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
