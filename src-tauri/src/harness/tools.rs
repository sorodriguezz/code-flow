//! HDP's tools in a chat: the same names, arguments and answers as `hdp mcp serve --session`, so an
//! agent (and a person's habits) carry over between the two. Offered only to a run in a repository
//! HDP is on for — or a workspace chat whose workspace has one — and never one that judges someone
//! else's material.
//!
//! | Tool | |
//! |---|---|
//! | `task_open` | opens a governed task: classification, scope, budget, what will be verified |
//! | `task_context` | the task's contract, the checks that judge it, the rules and the relevant code |
//! | `task_verify` | the verdict on the files as they are: PASSED, FAILED or ERROR — only a run that may act |
//! | `dependency_check` | a package before it is added: admitted, rejected or blocked |
//! | `docs_resolve` | the documentation of the exact version a repository resolves |
//!
//! HDP's sixth tool, `task_delegate`, is not offered: in CodeFlow handing a task to a governed
//! runtime is starting a team (Agentes), which the chat already does with its own tools.
//! Nothing here approves, applies, grants or raises a budget: those are buttons for the person.

use serde_json::{json, Value};

use super::{admission, docs, evidence, store, tasks};
use crate::db::models::Project;

pub const TASK_OPEN: &str = "task_open";
pub const TASK_CONTEXT: &str = "task_context";
pub const TASK_VERIFY: &str = "task_verify";
pub const DEPENDENCY_CHECK: &str = "dependency_check";
pub const DOCS_RESOLVE: &str = "docs_resolve";
pub const TOOLS: [&str; 5] = [TASK_OPEN, TASK_CONTEXT, TASK_VERIFY, DEPENDENCY_CHECK, DOCS_RESOLVE];

/// Told to the agent once, in the server's instructions, when the tools are offered.
pub const INSTRUCTIONS: &str = "HDP governs the engineering of this repository: it classifies each request, knows the rules and the code that matter to it, and decides from real checks whether a change is done. For a request that changes code: task_open first; task_context when you need the rules or the relevant code; make the change; then task_verify. The change is done only when task_verify answers PASSED — never say it is done otherwise, and never weaken a test or a check to pass. Do not edit files the task protects. Before adding or upgrading a dependency use dependency_check; for the API of a library, docs_resolve. Approving, delivering and raising budgets are decisions of the person, in CodeFlow.";

pub fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

fn object(properties: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "additionalProperties": false, "properties": properties, "required": required })
}

fn effects(read_only: bool, idempotent: bool, open_world: bool) -> Value {
    json!({ "readOnlyHint": read_only, "destructiveHint": false, "idempotentHint": idempotent, "openWorldHint": open_world })
}

/// The definitions, HDP's words. `task_verify` only for a run that may act: it is the step after a change.
pub fn schemas(acts: bool) -> Vec<Value> {
    let task = json!({ "type": "string", "description": "Task id, as task_open returned it." });
    let repository = json!({ "type": "string", "description": "Repository id. Not needed when there is one." });
    let mut tools = vec![
        json!({
            "name": TASK_OPEN,
            "description": "Open a governed task for a request that will change or analyse code. Returns the task id, how HDP classified it (complexity, risk), which repositories it may touch and what will be verified.",
            "inputSchema": object(json!({
                "objective": { "type": "string", "description": "What must be true when the work is done." },
                "repositories": { "type": "array", "items": { "type": "string" }, "description": "Repository ids the task works on. Not needed when there is one." },
                "readOnly": { "type": "boolean", "description": "True for analysis that changes no file." }
            }), &["objective"]),
            "annotations": effects(false, false, false),
        }),
        json!({
            "name": TASK_CONTEXT,
            "description": "The context HDP compiled for a task: the rules, the task contract, the checks that judge it and the code relevant to the query, within a token budget.",
            "inputSchema": object(json!({
                "task": task,
                "query": { "type": "string", "description": "What the next step is about." },
                "maxTokens": { "type": "integer", "minimum": 500 }
            }), &["task"]),
            "annotations": effects(true, true, false),
        }),
        json!({
            "name": DEPENDENCY_CHECK,
            "description": "Evaluate a package before adding or upgrading it: that it exists, known vulnerabilities, licence and support. Answers admitted, rejected or blocked, with the reasons.",
            "inputSchema": object(json!({
                "package": { "type": "string", "description": "ecosystem:name@version, for example npm:zod@4.1.0." },
                "repository": repository
            }), &["package"]),
            "annotations": effects(false, true, true),
        }),
        json!({
            "name": DOCS_RESOLVE,
            "description": "Documentation and API evidence of a package in the exact version a repository resolves. Says UNKNOWN instead of guessing.",
            "inputSchema": object(json!({
                "package": { "type": "string", "description": "ecosystem:name, with @version to ask for one." },
                "repository": repository,
                "symbols": { "type": "array", "items": { "type": "string" } }
            }), &["package"]),
            "annotations": effects(true, true, false),
        }),
    ];
    if acts {
        tools.insert(
            2,
            json!({
                "name": TASK_VERIFY,
                "description": "Verify the files as they are now against the task: scope, the checks of the repository, its tests and the acceptance criteria. Answers PASSED, FAILED or ERROR with what to fix. Only this decides whether the task is done.",
                "inputSchema": object(json!({ "task": task }), &["task"]),
                "annotations": effects(false, true, false),
            }),
        );
    }
    tools
}

/// Who is asking: the run's folder, the chat it is a turn of, and whether it may act.
pub struct Caller {
    pub root: String,
    pub session: String,
    pub conversation: Option<String>,
    pub acts: bool,
}

/// Where a run stands: its workspace, its own repository, and the repositories HDP is on for there.
struct Place {
    workspace_id: String,
    home: Option<String>,
    enabled: Vec<Project>,
}

fn place(root: &str, session: &str) -> Option<Place> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, session);
    let workspace_id = place.workspace_id?;
    let enabled = crate::ai_usage::with_conn(|conn| super::enabled_projects(conn, &workspace_id))?;
    Some(Place { workspace_id, home: place.project.map(|p| p.id), enabled })
}

/// Whether a run in `root` is offered these tools.
pub fn offered(root: &str, session: &str) -> bool {
    place(root, session).is_some_and(|p| !p.enabled.is_empty() && p.home.as_ref().is_none_or(|home| p.enabled.iter().any(|e| &e.id == home)))
}

/// A tool takes what it declares and nothing else: an agent cannot slip in a budget or a risk.
fn declared(name: &str, args: &Value) -> Result<(), String> {
    let Some(tool) = schemas(true).into_iter().find(|t| t["name"] == name) else { return Ok(()) };
    let known: Vec<String> = tool["inputSchema"]["properties"].as_object().map(|p| p.keys().cloned().collect()).unwrap_or_default();
    let unknown: Vec<&String> = args.as_object().map(|a| a.keys().filter(|k| !known.contains(k)).collect()).unwrap_or_default();
    if unknown.is_empty() {
        Ok(())
    } else {
        Err(format!("{name} does not take {}\nit takes: {}", unknown.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "), known.join(", ")))
    }
}

fn text(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

pub async fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    declared(name, args)?;
    let place = place(&caller.root, &caller.session).ok_or("this run is not in a workspace of CodeFlow")?;
    if place.enabled.is_empty() {
        return Err("HDP is not on for any repository here\na person turns it on in Ajustes › Herramientas de IA › HDP".into());
    }
    let session = caller.conversation.clone().unwrap_or_else(|| caller.root.clone());
    let task_of = |args: &Value| -> Result<store::TaskRow, String> {
        let wanted = text(args, "task").ok_or("task is required")?;
        crate::ai_usage::with_conn(|conn| store::task_by_ref(conn, &place.workspace_id, &wanted))
            .ok_or("CodeFlow is not ready yet")?
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("there is no task \"{wanted}\"\ntask is the id task_open returns (TASK-0001): call task_open with the objective first"))
    };
    let pretty = |value: Value| serde_json::to_string_pretty(&value).unwrap_or_default();
    match name {
        TASK_OPEN => {
            let objective = text(args, "objective").ok_or("objective is required")?;
            let repositories: Vec<String> = args.get("repositories").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
            let read_only = args.get("readOnly").and_then(Value::as_bool).unwrap_or(false) || !caller.acts;
            let request = tasks::Open { objective, repositories, read_only, origin: "chat".into(), session, home: place.home.clone(), ..Default::default() };
            let (task, notes) = crate::ai_usage::with_conn(|conn| tasks::open(conn, &place.workspace_id, &place.enabled, &request))
                .ok_or("CodeFlow is not ready yet")?
                .map_err(String::from)?;
            if let Some(app) = crate::ai_usage::app() {
                use tauri::Emitter;
                let _ = app.emit("harness:changed", json!({ "workspaceId": place.workspace_id, "task": task.r#ref }));
            }
            Ok(pretty(tasks::open_summary(&task, &notes)))
        }
        TASK_CONTEXT => {
            let task = task_of(args)?;
            let max = args.get("maxTokens").and_then(Value::as_u64).map(|n| n as usize);
            if max.is_some_and(|n| n < 500) {
                return Err("maxTokens must be an integer of at least 500".into());
            }
            let query = text(args, "query");
            let all = crate::ai_usage::with_conn(|conn| crate::db::queries::list_projects(conn, &place.workspace_id).unwrap_or_default()).unwrap_or_default();
            let root = place.enabled.clone();
            let answer = tokio::task::spawn_blocking(move || {
                crate::ai_usage::with_conn(|conn| tasks::context(conn, &task, if root.is_empty() { &all } else { &root }, query.as_deref(), max.unwrap_or(8_000)))
            })
            .await
            .ok()
            .flatten()
            .ok_or("CodeFlow is not ready yet")?;
            Ok(answer)
        }
        TASK_VERIFY => {
            if !caller.acts {
                return Err("task_verify is the step after a change; this turn does not change files".into());
            }
            let task = task_of(args)?;
            let row = evidence::verify_task(&task, &place.enabled).await.map_err(String::from)?;
            if let Some(app) = crate::ai_usage::app() {
                use tauri::Emitter;
                let _ = app.emit("harness:changed", json!({ "workspaceId": place.workspace_id, "task": task.r#ref }));
            }
            Ok(pretty(evidence::summarize(&task, &row)))
        }
        DEPENDENCY_CHECK => {
            let (eco, package, version) = admission::parse_spec(&text(args, "package").ok_or("package is required")?)?;
            let decision = admission::evaluate(eco, &package, version.as_deref()).await;
            Ok(pretty(decision.answer()))
        }
        DOCS_RESOLVE => {
            let (eco, package, version) = admission::parse_spec(&text(args, "package").ok_or("package is required")?)?;
            let symbols: Vec<String> = args.get("symbols").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
            let project = match text(args, "repository") {
                Some(name) => super::find(&place.enabled, &name).cloned().ok_or_else(|| format!("HDP is not on for a repository called \"{name}\""))?,
                None => tasks::resolve(&place.enabled, &[], place.home.as_deref()).map_err(String::from)?[0].clone(),
            };
            let root = std::path::PathBuf::from(&project.local_path);
            let answer = tokio::task::spawn_blocking(move || docs::resolve(&root, eco, &package, version.as_deref(), &symbols)).await.map_err(|e| e.to_string())?;
            Ok(pretty(answer))
        }
        other => Err(format!("unknown tool \"{other}\"\nthe tools are: {}", TOOLS.join(", "))),
    }
}

/// The MCP servers a chat turn keeps out, with the repository's own `hdp` server added when HDP is
/// on here in CodeFlow: the agent then sees one `task_verify`, CodeFlow's, and not two that answer
/// from different state. The settings pane says so where it happens (`profile::Status::standalone_hdp`).
pub fn without_standalone(mut block: Vec<String>, cwd: &str) -> Vec<String> {
    if !block.iter().any(|s| s == "hdp") && super::profile::standalone_hdp(std::path::Path::new(cwd)) && offered(cwd, "") {
        eprintln!("[hdp] on in CodeFlow for {cwd}: its standalone hdp server is off for this turn");
        block.push("hdp".to_string());
    }
    block
}

/// Tasks already reminded of, by folder and task: the reminder is said once.
static REMINDED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<(String, String)>>> = std::sync::LazyLock::new(Default::default);

/// What a terminal agent is told when it stops (`cf hook claude Stop`), when it opened a task in
/// `cwd` that may write and left it without a passing verification of the files as they are now —
/// once per task. `None`: nothing to say, and the agent stops.
pub fn stop_reminder(cwd: &str) -> Option<String> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, cwd, "");
    let workspace_id = place.workspace_id.clone()?;
    let task = crate::ai_usage::with_conn(|conn| {
        let projects = super::enabled_projects(conn, &workspace_id);
        if projects.is_empty() {
            return None;
        }
        [cwd.to_string(), place.root.clone()].iter().find_map(|session| tasks::unverified(conn, session, &projects))
    })
    .flatten()?;
    if !REMINDED.lock().ok()?.insert((cwd.to_string(), task.id.clone())) {
        return None;
    }
    Some(format!(
        "HDP: {} changed files and has no passing verification of them as they are now. Call task_verify with task \"{}\" before you finish, fix what it reports, and say it is done only when it answers PASSED.",
        task.r#ref, task.r#ref
    ))
}

/// The project of `place` a file belongs to: the run's own (its worktree or folder), else — a
/// workspace chat, which writes in several — the workspace's repository whose folder holds it.
fn project_of_file(conn: &rusqlite::Connection, place: &crate::agentcli::place::Place, file: &std::path::Path) -> Option<(Project, std::path::PathBuf)> {
    if let Some(project) = &place.project {
        let root = std::path::PathBuf::from(&place.root);
        let root = root.canonicalize().unwrap_or(root);
        if file.starts_with(&root) {
            return Some((project.clone(), root));
        }
    }
    let ws = place.workspace_id.as_deref()?;
    crate::db::queries::list_projects(conn, ws).ok()?.into_iter().find_map(|p| {
        let base = std::path::PathBuf::from(&p.local_path);
        let base = base.canonicalize().unwrap_or(base);
        file.starts_with(&base).then_some((p, base))
    })
}

/// The write a file tool is about to make, refused when an open task of this run protects the file
/// or keeps changes to other paths (`protectedPaths`, `scope.allowedPaths`). Asked before every
/// write of a run in a repository HDP is on for; «Completo» does not lift it — it is the task's
/// contract, not a question of how much the turn asks. `file` is absolute and canonical.
pub fn write_refusal(root: &str, conversation: Option<&str>, file: &std::path::Path) -> Option<String> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, "");
    let session = conversation.map(str::to_string).unwrap_or_else(|| root.to_string());
    crate::ai_usage::with_conn(|conn| {
        let (project, base) = project_of_file(conn, &place, file)?;
        if !super::enabled_for(conn, &project) {
            return None;
        }
        let repo = super::repository_id(&project);
        let relative = file.strip_prefix(&base).ok()?.to_string_lossy().replace('\\', "/");
        let open = store::tasks_of_session(conn, &session).ok()?.into_iter().filter(|t| t.status == "open" || t.status == "verified");
        for task in open {
            let spec = tasks::spec_of(&task);
            if let Some(globs) = spec.protected_paths.get(&repo) {
                if super::matches_any(&relative, globs) {
                    return Some(format!("Not written: {relative} holds the acceptance oracle of {} (protected: {}). It changes only when a person opens a task with a new one.", task.r#ref, globs.join(", ")));
                }
            }
            if spec.scope.write.contains(&repo) {
                if let Some(allowed) = spec.scope.allowed_paths.get(&repo) {
                    if !super::matches_any(&relative, allowed) {
                        return Some(format!("Not written: {relative} is outside the paths {} may change ({}).", task.r#ref, allowed.join(", ")));
                    }
                }
            } else if spec.scope.touched().contains(&repo) {
                return Some(format!("Not written: {} may read {repo} but not write it.", task.r#ref));
            }
        }
        None
    })
    .flatten()
}

/// A shell command that would add packages, refused when HDP is on here and any of them is not
/// admitted (`admission::evaluate`, which fails closed). `None` lets the command go on to the
/// chat's own rules. «Completo» does not lift it either.
pub async fn install_refusal(root: &str, command: &str) -> Option<String> {
    let targets = admission::install_targets(command);
    if targets.is_empty() {
        return None;
    }
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, "");
    let on = crate::ai_usage::with_conn(|conn| match &place.project {
        Some(project) => super::enabled_for(conn, project),
        None => place.workspace_id.as_deref().is_some_and(|ws| !super::enabled_projects(conn, ws).is_empty()),
    })?;
    if !on {
        return None;
    }
    let mut refused = Vec::new();
    for (eco, name, version) in targets {
        let decision = admission::evaluate(eco, &name, version.as_deref()).await;
        if !decision.admitted() {
            let better = decision.recommended.as_ref().map(|v| format!(" (admitted version: {v})")).unwrap_or_default();
            refused.push(format!("{} is {}: {}{better}", decision.package, decision.decision, decision.reasons.join("; ")));
        }
    }
    (!refused.is_empty()).then(|| {
        format!("Not run: HDP does not admit what this command adds.\n{}\nUse dependency_check to find an admissible version or package, or say so to the person.", refused.join("\n"))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_definitions_are_hdps() {
        let names: Vec<String> = schemas(true).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, vec!["task_open", "task_context", "task_verify", "dependency_check", "docs_resolve"]);
        assert!(!schemas(false).iter().any(|t| t["name"] == TASK_VERIFY), "a plan turn does not verify");
        assert!(declared(TASK_OPEN, &json!({"objective": "x", "budget": 1})).unwrap_err().contains("does not take budget"));
        assert!(declared(TASK_OPEN, &json!({"objective": "x", "readOnly": true})).is_ok());
    }
}
