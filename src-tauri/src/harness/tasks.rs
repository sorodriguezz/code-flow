//! Governed tasks: what was asked, classified without a model, the repositories it may read, write
//! and verify, the acceptance oracle fixed when it opened, and the budget of its tier. Nothing an
//! agent says sizes a task: it asks for an objective and gets the scope and budget the rules give.
//!
//! The answers of [`open_summary`] and [`context`] are HDP's (`task_open`, `task_context`), so an
//! agent used to one reads the other.

use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::Connection;
use serde_json::{json, Value};

use super::classify;
use super::files::{self, Scope, TaskSpec};
use super::store::{self, TaskRow};
use super::{Refusal, Result};
use crate::db::models::Project;

/// What opening a task takes.
#[derive(Debug, Clone, Default)]
pub struct Open {
    pub objective: String,
    /// Repositories named by the caller (id or name). Empty: the one the caller works in, or the
    /// only one HDP is on for in the workspace.
    pub repositories: Vec<String>,
    pub read_only: bool,
    /// A full specification (acceptance, protected paths, allowed paths), when there is one.
    pub spec: Option<TaskSpec>,
    /// `economical`, `balanced`, `thorough`, `critical`.
    pub profile: Option<String>,
    /// `chat`, `team`, `person`.
    pub origin: String,
    pub session: String,
    /// The repository the caller works in, when it is one.
    pub home: Option<String>,
}

/// The repositories of the workspace HDP is on for, and which of them a call is about.
pub fn resolve<'a>(enabled: &'a [Project], named: &[String], home: Option<&str>) -> Result<Vec<&'a Project>> {
    if !named.is_empty() {
        let mut out: Vec<&Project> = Vec::new();
        for name in named {
            let project = super::find(enabled, name).ok_or_else(|| {
                Refusal::new(format!("HDP is not on for a repository called \"{name}\" in this workspace")).with_action(format!(
                    "repositories with HDP: {}",
                    enabled.iter().map(super::repository_id).collect::<Vec<_>>().join(", ")
                ))
            })?;
            if !out.iter().any(|p| p.id == project.id) {
                out.push(project);
            }
        }
        return Ok(out);
    }
    if let Some(home) = home {
        if let Some(project) = enabled.iter().find(|p| p.id == home) {
            return Ok(vec![project]);
        }
    }
    match enabled {
        [one] => Ok(vec![one]),
        [] => Err(Refusal::new("HDP is not on for any repository here").with_action("a person turns it on in Ajustes › Herramientas de IA › HDP")),
        many => Err(Refusal::new(format!("HDP is on for {} repositories here: name the ones the task works on", many.len()))
            .with_action(format!("repositories: {}", many.iter().map(super::repository_id).collect::<Vec<_>>().join(", ")))),
    }
}

/// Opens a task in `workspace_id` over `enabled` (the repositories HDP is on for there).
pub fn open(conn: &Connection, workspace_id: &str, enabled: &[Project], request: &Open) -> Result<(TaskRow, Vec<String>)> {
    let objective = request.spec.as_ref().map_or(request.objective.as_str(), |s| s.objective.as_str()).trim().to_string();
    if objective.is_empty() {
        return Err(Refusal::new("objective is required"));
    }
    let mut notes = Vec::new();
    let (spec, chosen) = match &request.spec {
        Some(spec) => {
            let named = spec.scope.touched();
            let chosen = resolve(enabled, &named, request.home.as_deref())?;
            (spec.clone(), chosen)
        }
        None => {
            let chosen = resolve(enabled, &request.repositories, request.home.as_deref())?;
            let ids: Vec<String> = chosen.iter().map(|p| super::repository_id(p)).collect();
            let scope = Scope {
                read: ids.clone(),
                write: if request.read_only { Vec::new() } else { ids.clone() },
                verify: ids,
                allowed_paths: BTreeMap::new(),
            };
            (TaskSpec { id: None, objective: objective.clone(), category: None, requirements: vec![], invariants: vec![], acceptance: vec![], scope, risk: None, protected_paths: BTreeMap::new() }, chosen)
        }
    };
    let assessment = classify::classify(&classify::Input {
        objective: &objective,
        read: spec.scope.read.clone(),
        write: spec.scope.write.clone(),
        verify: spec.scope.verify.clone(),
        systems: 1,
        repetitive: None,
        category: spec.category.as_deref().filter(|c| classify::CATEGORIES.contains(c)),
        risk: spec.risk.as_deref(),
        deterministic: false,
    });
    let risk = classify::apply_profile(&assessment.risk, request.profile.as_deref().unwrap_or("balanced"));

    let mut baselines = serde_json::Map::new();
    let mut oracle = serde_json::Map::new();
    let mut max_tokens = assessment.max_tokens;
    for project in &chosen {
        let id = super::repository_id(project);
        let root = Path::new(&project.local_path);
        let head = super::candidate::head(root).ok_or_else(|| Refusal::new(format!("{id} has no commits: a task starts from a commit")))?;
        baselines.insert(id.clone(), json!(head));
        if let Some(globs) = spec.protected_paths.get(&id) {
            let files = super::candidate::list_files(root)?;
            let fixed = super::candidate::oracle(root, &files, globs);
            if fixed.is_empty() {
                notes.push(format!("no file of {id} matches the protected paths {}: nothing is protected there", globs.join(", ")));
            }
            oracle.insert(id.clone(), json!(fixed));
        }
        if let Ok(config) = files::read_harness(root) {
            if let Some(max) = config.tier_max_tokens.get(&format!("T{}", assessment.tier)) {
                max_tokens = max_tokens.min(*max).max(0);
            }
        }
        if !store::approval(conn, &project.id)?.is_some_and(|a| {
            files::read_profile(root).ok().flatten().is_some_and(|(digest, _, _)| digest == a.digest)
        }) {
            notes.push(format!("{id} has no approved quality profile: task_verify cannot pass until a person approves it in CodeFlow"));
        }
    }
    if assessment.tier == 0 {
        notes.push("T0: a deterministic tool does this; it needs no model".into());
    }
    let now = super::now();
    let task = TaskRow {
        id: uuid::Uuid::new_v4().to_string(),
        workspace_id: workspace_id.to_string(),
        r#ref: store::next_ref(conn, workspace_id, "TASK", "harness_tasks")?,
        objective,
        category: assessment.category.clone(),
        tier: assessment.tier,
        scope_tier: assessment.scope_tier,
        risk,
        contract: serde_json::to_value(&spec).unwrap_or(Value::Null),
        baselines: Value::Object(baselines),
        oracle: Value::Object(oracle),
        budget_tokens: max_tokens,
        status: "open".into(),
        origin: request.origin.clone(),
        session: request.session.clone(),
        created_at: now.clone(),
        updated_at: now,
    };
    store::insert_task(conn, &task)?;
    Ok((task, notes))
}

/// The task's specification, as stored.
pub fn spec_of(task: &TaskRow) -> TaskSpec {
    serde_json::from_value(task.contract.clone()).unwrap_or(TaskSpec {
        id: None,
        objective: task.objective.clone(),
        category: None,
        requirements: vec![],
        invariants: vec![],
        acceptance: vec![],
        scope: Scope::default(),
        risk: None,
        protected_paths: BTreeMap::new(),
    })
}

/// Whether the risk needs a person to approve the result before it is delivered.
pub fn approval_required(risk: &str) -> bool {
    files::risk_rank(risk) >= files::risk_rank("high")
}

/// What `task_open` answers.
pub fn open_summary(task: &TaskRow, notes: &[String]) -> Value {
    let spec = spec_of(task);
    let mut out = json!({
        "task": task.r#ref,
        "category": task.category,
        "complexity": format!("T{}", task.tier),
        "repositoryScope": format!("R{}", task.scope_tier),
        "risk": task.risk,
        "repositories": { "read": spec.scope.read, "write": spec.scope.write },
        "budget": { "tokens": task.budget_tokens },
        "next": if spec.scope.write.is_empty() {
            "call task_context for the rules and the relevant code"
        } else {
            "make the change (task_context gives the rules and the relevant code) and call task_verify; the change is done only when it answers PASSED"
        },
    });
    if !spec.protected_paths.is_empty() {
        out["protected"] = json!(spec.protected_paths);
    }
    if !spec.scope.allowed_paths.is_empty() {
        out["allowedPaths"] = json!(spec.scope.allowed_paths);
    }
    if approval_required(&task.risk) {
        out["approval"] = json!("this risk needs a person to approve the result before it is delivered");
    }
    if let Some(blocked) = notes.iter().find(|n| n.contains("no approved quality profile")) {
        out["blocked"] = json!(blocked);
    }
    let rest: Vec<&String> = notes.iter().filter(|n| !n.contains("no approved quality profile")).collect();
    if !rest.is_empty() {
        out["notes"] = json!(rest);
    }
    out
}

/// What `task_context` answers: the task's contract, the checks that will judge it, the rules the
/// repository writes down, and the code relevant to `query` — within `max_tokens` (4 characters a token).
pub fn context(conn: &Connection, task: &TaskRow, projects: &[Project], query: Option<&str>, max_tokens: usize) -> String {
    let spec = spec_of(task);
    let budget_chars = max_tokens.max(500) * 4;
    let mut parts: Vec<String> = Vec::new();
    // Protected first: the contract is never dropped for code.
    let mut contract = format!("# Task {} · T{} · R{} · risk {}\n\nObjective: {}\n", task.r#ref, task.tier, task.scope_tier, task.risk, task.objective);
    if !spec.invariants.is_empty() {
        contract.push_str(&format!("\nInvariants:\n{}\n", spec.invariants.iter().map(|i| format!("- {i}")).collect::<Vec<_>>().join("\n")));
    }
    if !spec.acceptance.is_empty() {
        contract.push_str("\nAcceptance (each needs a passing check that provides what it lists):\n");
        for c in &spec.acceptance {
            contract.push_str(&format!("- {}{}: {} [{}]\n", c.id, if c.mandatory { "" } else { " (optional)" }, c.behavior, c.verification.join(", ")));
        }
    }
    contract.push_str(&format!(
        "\nScope: write {}; verify {}; read {}\n",
        list(&spec.scope.write),
        list(&spec.scope.verify),
        list(&spec.scope.read)
    ));
    for (repo, globs) in &spec.scope.allowed_paths {
        contract.push_str(&format!("Allowed paths in {repo}: {}\n", globs.join(", ")));
    }
    for (repo, globs) in &spec.protected_paths {
        contract.push_str(&format!("Protected in {repo} (do not modify; task_verify fails if they change): {}\n", globs.join(", ")));
    }
    parts.push(contract);

    let touched = spec.scope.touched();
    for id in &touched {
        let Some(project) = super::find(projects, id) else { continue };
        let root = Path::new(&project.local_path);
        if let Some(approval) = store::approval(conn, &project.id).ok().flatten() {
            if let Ok(profile) = files::parse_profile(&approval.body) {
                let checks: Vec<String> = profile
                    .checks
                    .iter()
                    .filter(|c| files::risk_rank(&task.risk) >= files::risk_rank(&c.required_from))
                    .map(|c| format!("- {} ({}): {}", c.id, c.gate, c.command.as_deref().or(c.test_command.as_deref()).unwrap_or("mutation")))
                    .collect();
                parts.push(format!("## Checks that judge {id}\n{}", checks.join("\n")));
            }
        }
        for rules in ["AGENTS.md", "CLAUDE.md"] {
            if let Ok(text) = std::fs::read_to_string(root.join(rules)) {
                parts.push(format!("## Rules of {id} ({rules})\n{}", clip(&text, 4_000)));
                break;
            }
        }
    }

    // The code last: it is what degrades to fit.
    let used: usize = parts.iter().map(String::len).sum();
    let left = budget_chars.saturating_sub(used);
    if left > 400 {
        let per_repo = left / touched.len().max(1);
        for id in &touched {
            let Some(project) = super::find(projects, id) else { continue };
            let root = project.local_path.as_str();
            let code = match query.filter(|q| !q.trim().is_empty()) {
                Some(query) => crate::codemap::snapshot(root).ok().map(|(map, _)| {
                    let points = crate::codemap::summary::starting_points(&map, query, 12);
                    points.into_iter().map(|(file, names)| format!("- {file}: {}", names.join(", "))).collect::<Vec<_>>().join("\n")
                }),
                None => crate::codemap::orientation(root, per_repo),
            };
            if let Some(code) = code.filter(|c| !c.trim().is_empty()) {
                parts.push(format!("## Code of {id}{}\n{}", query.map(|q| format!(" relevant to «{q}»")).unwrap_or_default(), clip(&code, per_repo)));
            }
        }
    }
    let text = parts.join("\n\n");
    let tokens = text.len() / 4;
    format!("context of {} · about {tokens} tokens\n\n{}", task.r#ref, clip(&text, budget_chars))
}

fn list(ids: &[String]) -> String {
    if ids.is_empty() { "none".into() } else { ids.join(", ") }
}

fn clip(text: &str, limit: usize) -> String {
    if text.len() <= limit {
        return text.to_string();
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}… ({} more characters)", &text[..end], text.len() - end)
}

/// The task a session opened that may write and has no passing verification of the files as they
/// are now — the stop hook's single reminder.
pub fn unverified(conn: &Connection, session: &str, projects: &[Project]) -> Option<TaskRow> {
    let cutoff = chrono::Utc::now() - chrono::Duration::hours(12);
    store::tasks_of_session(conn, session).ok()?.into_iter().find(|task| {
        let recent = chrono::DateTime::parse_from_rfc3339(&task.created_at).is_ok_and(|t| t >= cutoff);
        recent && task.status == "open" && !spec_of(task).scope.write.is_empty() && !super::evidence::current_pass(conn, task, projects)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(id: &str, root: &Path) -> Project {
        let mut p: Project = serde_json::from_value(json!({
            "id": id, "workspace_id": "w", "name": id, "local_path": root.to_string_lossy(), "remote_url": null,
            "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
            "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
            "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
        }))
        .unwrap();
        p.name = id.into();
        p
    }

    #[test]
    fn opens_a_task_with_scope_oracle_and_budget() {
        let dir = super::super::candidate::tests::repo(&[("src/a.ts", "a"), ("tests/acceptance/x.spec.ts", "oracle")]);
        let conn = store::test_conn();
        let projects = vec![project("app", dir.path())];
        let spec = files::parse_spec(
            "objective: fix the overlap bug\nacceptance:\n  - {id: AC-1, behavior: no overlap, verification: [unit]}\nscope: {write: [app], verify: [app], allowedPaths: {app: ['src/**']}}\nprotectedPaths: {app: ['tests/acceptance/**']}\n",
            "spec",
        )
        .unwrap();
        let (task, notes) = open(&conn, "w", &projects, &Open { spec: Some(spec), origin: "chat".into(), session: "s1".into(), ..Default::default() }).unwrap();
        assert_eq!(task.r#ref, "TASK-0001");
        assert_eq!((task.category.as_str(), task.tier), ("bugfix", 2));
        assert_eq!(task.budget_tokens, 60_000);
        assert_eq!(task.oracle["app"].as_object().unwrap().len(), 1);
        assert!(notes.iter().any(|n| n.contains("no approved quality profile")));
        let summary = open_summary(&task, &notes);
        assert_eq!(summary["complexity"], "T2");
        assert!(summary["blocked"].is_string());
        assert!(unverified(&conn, "s1", &projects).is_some(), "a task that writes and was never verified");
        assert!(unverified(&conn, "other", &projects).is_none());
    }

    #[test]
    fn resolves_named_home_or_single_repository() {
        let a = project("a", Path::new("/x"));
        let b = project("b", Path::new("/y"));
        let both = vec![a.clone(), b.clone()];
        assert!(resolve(&both, &[], None).unwrap_err().message.contains("name the ones"));
        assert_eq!(resolve(&both, &[], Some("b")).unwrap()[0].id, "b");
        assert_eq!(resolve(&both, &["A".into()], None).unwrap()[0].id, "a");
        assert!(resolve(&both, &["c".into()], None).is_err());
        assert_eq!(resolve(&[a], &[], None).unwrap().len(), 1);
    }
}
