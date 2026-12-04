//! Evidence: a task's verifications, each bound to the digests of the candidates it judged. A
//! verification is **current** only while every repository it judged still has that digest — one
//! edit anywhere and it is stale, whatever it said. Delivery and approval read this, never the
//! word of whoever made the change.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;
use serde_json::{json, Value};

use super::store::{self, TaskRow, VerificationRow};
use super::tasks::spec_of;
use super::verify::{self, PolicyResult, RepositoryInput, Report};
use super::{files, Refusal, Result};
use crate::db::models::Project;

/// The engine's input for `task`: one entry per repository the task names, with what was approved
/// and what was fixed when it opened.
pub fn inputs(conn: &Connection, task: &TaskRow, projects: &[Project]) -> Result<verify::Input> {
    let spec = spec_of(task);
    let mut repositories = Vec::new();
    for id in spec.scope.touched() {
        let project = super::find(projects, &id).ok_or_else(|| Refusal::new(format!("the task names {id}, which is not a repository of this workspace with HDP on")))?;
        let root = PathBuf::from(&project.local_path);
        let approval = store::approval(conn, &project.id)?;
        let current = files::read_profile(&root).ok().flatten().map(|(digest, _, _)| digest);
        let oracle: BTreeMap<String, String> = task.oracle.get(&id).and_then(|o| serde_json::from_value(o.clone()).ok()).unwrap_or_default();
        let baseline = task.baselines.get(&id).and_then(Value::as_str).map(str::to_string).or_else(|| super::candidate::head(&root)).unwrap_or_default();
        repositories.push(RepositoryInput {
            id: id.clone(),
            project_id: project.id.clone(),
            root,
            writable: spec.scope.write.contains(&id),
            verified: spec.scope.write.contains(&id) || spec.scope.verify.contains(&id),
            allowed_paths: spec.scope.allowed_paths.get(&id).cloned(),
            approved: approval.map(|a| (a.digest, a.body)),
            current_profile_digest: current,
            protected_globs: spec.protected_paths.get(&id).cloned().unwrap_or_default(),
            oracle,
            baseline_commit: baseline,
        });
    }
    Ok(verify::Input { risk: task.risk.clone(), acceptance: spec.acceptance, repositories, runner: None })
}

/// The engine's store and gates, on the app's database.
pub struct AppSupport;

impl verify::Support for AppSupport {
    fn baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str) -> Option<f64> {
        crate::ai_usage::with_conn(|conn| store::baseline(conn, project_id, commit, check, digest)).flatten()
    }

    fn set_baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str, metric: f64) {
        let _ = crate::ai_usage::with_conn(|conn| store::set_baseline(conn, project_id, commit, check, digest, metric));
    }

    fn dependencies(&self, repository: &RepositoryInput, changed: &[String], candidate: &Path) -> Option<PolicyResult> {
        super::admission::tech_deps(repository, changed, candidate)
    }
}

/// Verifies `task` as its files are now, keeps the verification and returns it.
pub async fn verify_task(task: &TaskRow, projects: &[Project]) -> Result<VerificationRow> {
    let input = crate::ai_usage::with_conn(|conn| inputs(conn, task, projects)).ok_or_else(|| Refusal::new("CodeFlow is not ready yet"))??;
    let report = verify::verify(&input, &AppSupport).await;
    let row = VerificationRow {
        id: uuid::Uuid::new_v4().to_string(),
        task_id: task.id.clone(),
        status: report.status.clone(),
        candidates: json!(report.candidates),
        report: serde_json::to_value(&report).unwrap_or(Value::Null),
        created_at: super::now(),
    };
    crate::ai_usage::with_conn(|conn| -> Result<()> {
        store::insert_verification(conn, &row)?;
        if row.status == "passed" && task.status == "open" {
            store::set_task_status(conn, &task.id, "verified")?;
        }
        Ok(())
    })
    .ok_or_else(|| Refusal::new("CodeFlow is not ready yet"))??;
    Ok(row)
}

/// A team item's verdict: the worktree where a member made its change, judged against the commit it
/// started from by the repository's approved profile. There is no task here — the item is the unit,
/// so there is no oracle nor allowed paths — and the risk is `medium`, the one at which a profile's
/// usual checks apply. `None` when HDP is off for `project` or its profile has no approval yet: then
/// the team's own checks decide, as without HDP.
pub async fn verify_worktree(project: &Project, worktree: &Path, base: &str, runner: Option<verify::Runner>) -> Option<Report> {
    let repository = crate::ai_usage::with_conn(|conn| {
        if !super::enabled_for(conn, project) {
            return None;
        }
        let approval = store::approval(conn, &project.id).ok().flatten()?;
        let current = files::read_profile(worktree).ok().flatten().map(|(digest, _, _)| digest);
        let id = super::repository_id(project);
        Some(RepositoryInput {
            id: id.clone(),
            project_id: project.id.clone(),
            root: worktree.to_path_buf(),
            writable: true,
            verified: true,
            allowed_paths: None,
            approved: Some((approval.digest, approval.body)),
            current_profile_digest: current,
            protected_globs: Vec::new(),
            oracle: BTreeMap::new(),
            baseline_commit: if base.is_empty() { super::candidate::head(worktree).unwrap_or_default() } else { base.to_string() },
        })
    })
    .flatten()?;
    let input = verify::Input { risk: "medium".into(), acceptance: Vec::new(), repositories: vec![repository], runner };
    Some(verify::verify(&input, &AppSupport).await)
}

/// What a report says went wrong, one line per policy that did not pass — for a member to fix.
pub fn failures(report: &Report) -> String {
    report
        .results
        .iter()
        .filter(|r| r.mandatory && (r.status == "failed" || r.status == "error"))
        .map(|r| {
            let first = r.findings.first().map(|f| format!(": {}", clip(&f.message, 600))).unwrap_or_default();
            format!("- {} ({}){first}", r.policy, r.status)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The task a chat is working under: its newest open or verified one that may write.
fn chat_task(conn: &Connection, session: &str) -> Option<TaskRow> {
    store::tasks_of_session(conn, session)
        .ok()?
        .into_iter()
        .filter(|t| (t.status == "open" || t.status == "verified") && !spec_of(t).scope.write.is_empty())
        .max_by(|a, b| a.created_at.cmp(&b.created_at))
}

/// After a chat turn: when its task's files changed since they were last verified, CodeFlow
/// verifies them itself — real checks, no model, no tokens — so the person sees the verdict and the
/// next turn is told it ([`turn_note`]). The agent was asked to call `task_verify`; this does not
/// trust that it did. In the background: checks can take minutes.
pub fn verify_after_turn(session: &str) {
    let session = session.to_string();
    tauri::async_runtime::spawn(async move {
        let found = crate::ai_usage::with_conn(|conn| {
            let task = chat_task(conn, &session)?;
            let projects = super::enabled_projects(conn, &task.workspace_id);
            let standing = standing(conn, &task, &projects);
            // Already judged as the files are now — by the agent's task_verify or an earlier pass.
            (!standing.current).then_some((task, projects))
        })
        .flatten();
        let Some((task, projects)) = found else { return };
        if verify_task(&task, &projects).await.is_ok() {
            if let Some(app) = crate::ai_usage::app() {
                use tauri::Emitter;
                let _ = app.emit("harness:changed", json!({ "workspaceId": task.workspace_id, "task": task.r#ref }));
            }
        }
    });
}

/// Verifications already told to the agent, so each is said once.
static TOLD: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::LazyLock::new(Default::default);

/// What the next turn of a chat is told about its task's last verification, when it did not pass:
/// the verdict and what failed, once per verification. `None` when there is nothing to say.
pub fn turn_note(conn: &Connection, session: &str) -> Option<String> {
    let task = chat_task(conn, session)?;
    let row = store::latest_verification(conn, &task.id).ok()??;
    if row.status == "passed" || !TOLD.lock().ok()?.insert(row.id.clone()) {
        return None;
    }
    let report: Report = serde_json::from_value(row.report.clone()).ok()?;
    Some(format!(
        "\n\n[HDP] CodeFlow verified {} after your last turn: {}. What did not pass:\n{}\nFix it and call task_verify again; the change is not done until it answers PASSED. Do not weaken a test or a check to pass.",
        task.r#ref,
        row.status.to_uppercase(),
        failures(&report)
    ))
}

/// How the evidence of a task stands.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub verification: Option<VerificationRow>,
    /// The last verification still describes the files: every digest it judged is the one now.
    pub current: bool,
    /// The repositories whose files changed since.
    pub stale: Vec<String>,
}

pub fn standing(conn: &Connection, task: &TaskRow, projects: &[Project]) -> Standing {
    let Some(verification) = store::latest_verification(conn, &task.id).ok().flatten() else {
        return Standing { verification: None, current: false, stale: Vec::new() };
    };
    let judged: BTreeMap<String, String> = serde_json::from_value(verification.candidates.clone()).unwrap_or_default();
    let mut stale = Vec::new();
    for (id, digest) in &judged {
        let now = super::find(projects, id).and_then(|p| super::candidate::digest(Path::new(&p.local_path)).ok());
        if now.as_deref() != Some(digest.as_str()) {
            stale.push(id.clone());
        }
    }
    let current = !judged.is_empty() && stale.is_empty();
    Standing { verification: Some(verification), current, stale }
}

/// The last verification passed and still describes the files.
pub fn current_pass(conn: &Connection, task: &TaskRow, projects: &[Project]) -> bool {
    let standing = standing(conn, task, projects);
    standing.current && standing.verification.is_some_and(|v| v.status == "passed")
}

/// Findings shown to an agent; the rest stay in the evidence.
const MAX_FINDINGS: usize = 12;

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut: String = text.chars().take(limit).collect();
    format!("{cut}… (more in the evidence)")
}

/// What `task_verify` answers: HDP's summary, small enough to read. The verdict is the engine's.
pub fn summarize(task: &TaskRow, row: &VerificationRow) -> Value {
    let report: Report = match serde_json::from_value(row.report.clone()) {
        Ok(report) => report,
        Err(_) => return json!({ "task": task.r#ref, "verdict": row.status.to_uppercase() }),
    };
    let count = |status: &str| report.results.iter().filter(|r| r.status == status).count();
    let not_passed: Vec<Value> = report
        .results
        .iter()
        .filter(|r| r.status == "failed" || r.status == "error")
        .map(|r| json!({ "check": r.policy, "repository": r.repository, "status": r.status, "mandatory": r.mandatory }))
        .collect();
    let mut findings: Vec<&verify::Finding> = report.results.iter().flat_map(|r| r.findings.iter()).collect();
    findings.sort_by_key(|f| f.policy.starts_with("DONE"));
    let shown: Vec<Value> = findings
        .iter()
        .take(MAX_FINDINGS)
        .map(|f| {
            let mut v = json!({ "check": f.policy, "message": clip(&f.message, 600) });
            if let Some(r) = &f.repository {
                v["repository"] = json!(r);
            }
            if let Some(file) = &f.file {
                v["file"] = json!(f.line.map_or(file.clone(), |l| format!("{file}:{l}")));
            }
            if let Some(e) = &f.expected {
                v["expected"] = json!(clip(e, 200));
            }
            if let Some(a) = &f.actual {
                v["actual"] = json!(clip(a, 1200));
            }
            if let Some(a) = &f.action {
                v["action"] = json!(clip(a, 300));
            }
            v
        })
        .collect();
    let pending: Vec<Value> = report.criteria.iter().filter(|c| c.status != "verified").map(|c| json!({ "id": c.id, "missing": c.missing })).collect();
    let mut out = json!({
        "task": task.r#ref,
        "verification": row.id,
        "verdict": report.status.to_uppercase(),
        "checks": { "passed": count("passed"), "failed": not_passed, "notApplicable": count("not-applicable") },
        "findings": shown,
        "next": match report.status.as_str() {
            "passed" => "the task is verified as the files are now; any further change needs task_verify again",
            "failed" => "fix what the findings say and call task_verify again; do not weaken a test or a check to pass",
            _ => "a mandatory check could not be evaluated, so nothing is verified: read the findings; if it needs a decision of the person, say so and stop",
        },
    });
    if findings.len() > MAX_FINDINGS {
        out["moreFindings"] = json!(format!("{} more, in the task's evidence in CodeFlow", findings.len() - MAX_FINDINGS));
    }
    if !report.criteria.is_empty() {
        out["criteria"] = json!({ "verified": report.criteria.len() - pending.len(), "pending": pending });
    }
    out
}
