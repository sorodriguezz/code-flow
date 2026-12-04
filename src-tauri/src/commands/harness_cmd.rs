//! «HDP» in CodeFlow, as the settings pane, the task cards and the «Sistema» view see it. The rules
//! are in [`crate::harness`]; this file loads projects, holds the database lock only while it reads
//! or writes, and tells every window when something changed (`harness:changed`).
//!
//! Everything a person decides lives here and nowhere an agent can reach: turning HDP on or off,
//! approving a profile, raising a budget, releasing what is uncertain, approving and delivering a
//! change set.

use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::db::models::Project;
use crate::db::{queries, Db};
use crate::harness::{self, changeset, evidence, ledger, profile, store, system};

fn conn_of<'a>(db: &'a State<'_, Db>) -> Result<crate::db::DbGuard<'a>, String> {
    db.0.lock().map_err(|e| e.to_string())
}

fn projects(db: &State<'_, Db>, workspace_id: &str) -> Result<Vec<Project>, String> {
    queries::list_projects(&*conn_of(db)?, workspace_id).map_err(|e| e.to_string())
}

fn enabled(db: &State<'_, Db>, workspace_id: &str) -> Result<Vec<Project>, String> {
    Ok(harness::enabled_projects(&*conn_of(db)?, workspace_id))
}

fn task(db: &State<'_, Db>, task_id: &str) -> Result<store::TaskRow, String> {
    store::task(&*conn_of(db)?, task_id).map_err(|e| e.to_string())?.ok_or_else(|| "La tarea ya no existe".to_string())
}

fn changed(app: &AppHandle, workspace_id: &str) {
    let _ = app.emit("harness:changed", json!({ "workspaceId": workspace_id }));
}

/// The workspace's switch and each repository's state, profile and approval.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStatus {
    pub workspace_on: bool,
    pub repositories: Vec<profile::Status>,
}

#[tauri::command]
pub async fn harness_status(db: State<'_, Db>, workspace_id: String) -> Result<WorkspaceStatus, String> {
    let all = projects(&db, &workspace_id)?;
    let conn = conn_of(&db)?;
    let workspace_on = queries::get_setting(&conn, &harness::workspace_key(&workspace_id)).ok().flatten().as_deref() == Some("on");
    // Reading each profile touches the disk; small files, a handful of repositories.
    let repositories = all.iter().map(|p| profile::status(&conn, p)).collect();
    Ok(WorkspaceStatus { workspace_on, repositories })
}

/// Turns HDP on or off for a workspace (`project_id` empty) or one repository. A repository's
/// `state` is `on`, `off` or `inherit` (follow the workspace).
#[tauri::command]
pub fn harness_set_enabled(app: AppHandle, db: State<'_, Db>, workspace_id: String, project_id: Option<String>, state: String) -> Result<(), String> {
    let conn = conn_of(&db)?;
    match project_id.filter(|p| !p.is_empty()) {
        None => {
            let value = if state == "on" { "on" } else { "off" };
            queries::set_setting(&conn, &harness::workspace_key(&workspace_id), value).map_err(|e| e.to_string())?;
        }
        Some(project) => {
            let key = harness::repository_key(&project);
            match state.as_str() {
                "on" | "off" => queries::set_setting(&conn, &key, &state).map_err(|e| e.to_string())?,
                _ => {
                    conn.execute("DELETE FROM app_settings WHERE key = ?1", [&key]).map_err(|e| e.to_string())?;
                }
            }
        }
    }
    drop(conn);
    changed(&app, &workspace_id);
    Ok(())
}

/// Writes the proposed profile as the repository's `.harness/quality.yaml` (never over one that is
/// there). Returns its digest, which the person then approves.
#[tauri::command]
pub fn harness_write_profile(app: AppHandle, db: State<'_, Db>, project_id: String) -> Result<String, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let digest = profile::write(&project, None).map_err(String::from)?;
    changed(&app, &project.workspace_id);
    Ok(digest)
}

/// Approves the profile the person read: refused when the file changed since (`digest`).
#[tauri::command]
pub fn harness_approve_profile(app: AppHandle, db: State<'_, Db>, project_id: String, digest: String) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let by = whoami();
    profile::approve(&*conn_of(&db)?, &project, &digest, &by).map_err(String::from)?;
    changed(&app, &project.workspace_id);
    Ok(())
}

#[tauri::command]
pub fn harness_revoke_profile(app: AppHandle, db: State<'_, Db>, project_id: String) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    store::revoke(&*conn_of(&db)?, &project.id).map_err(|e| e.to_string())?;
    changed(&app, &project.workspace_id);
    Ok(())
}

fn whoami() -> String {
    std::env::var("USER").or_else(|_| std::env::var("USERNAME")).unwrap_or_else(|_| "person".into())
}

/// One task as its card shows it: the task, its budget, and how its evidence stands.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCard {
    pub task: store::TaskRow,
    pub budget: ledger::Standing,
    pub evidence: evidence::Standing,
    pub summary: Option<Value>,
}

fn card(conn: &rusqlite::Connection, task: store::TaskRow, projects: &[Project]) -> TaskCard {
    let budget = ledger::standing(conn, &task);
    let evidence = evidence::standing(conn, &task, projects);
    let summary = evidence.verification.as_ref().map(|row| evidence::summarize(&task, row));
    TaskCard { task, budget, evidence, summary }
}

/// The workspace's tasks, newest first — or one conversation's (`session`).
#[tauri::command]
pub async fn harness_tasks(db: State<'_, Db>, workspace_id: String, session: Option<String>) -> Result<Vec<TaskCard>, String> {
    let all = projects(&db, &workspace_id)?;
    let conn = conn_of(&db)?;
    let tasks = match session.filter(|s| !s.is_empty()) {
        Some(session) => store::tasks_of_session(&conn, &session),
        None => store::tasks(&conn, &workspace_id, 100),
    }
    .map_err(|e| e.to_string())?;
    Ok(tasks.into_iter().filter(|t| t.workspace_id == workspace_id).map(|t| card(&conn, t, &all)).collect())
}

/// A verification kept whole: every policy, every finding, each command's output.
#[tauri::command]
pub fn harness_verifications(db: State<'_, Db>, task_id: String) -> Result<Vec<store::VerificationRow>, String> {
    store::verifications(&*conn_of(&db)?, &task_id).map_err(|e| e.to_string())
}

/// Verifies a task now — runs its approved checks — as a person asks it from its card.
#[tauri::command]
pub async fn harness_run_checks(app: AppHandle, db: State<'_, Db>, task_id: String) -> Result<TaskCard, String> {
    let task = task(&db, &task_id)?;
    let on = enabled(&db, &task.workspace_id)?;
    evidence::verify_task(&task, &on).await.map_err(String::from)?;
    let all = projects(&db, &task.workspace_id)?;
    let fresh = self::task(&db, &task_id)?;
    let card = card(&*conn_of(&db)?, fresh, &all);
    changed(&app, &task.workspace_id);
    Ok(card)
}

#[tauri::command]
pub fn harness_raise_budget(app: AppHandle, db: State<'_, Db>, task_id: String, tokens: i64) -> Result<(), String> {
    let task = task(&db, &task_id)?;
    ledger::raise(&*conn_of(&db)?, &task, tokens).map_err(String::from)?;
    changed(&app, &task.workspace_id);
    Ok(())
}

/// Releases the reservations left `uncertain` (a turn that failed without saying what it used):
/// the person has looked and they count as nothing.
#[tauri::command]
pub fn harness_release_uncertain(app: AppHandle, db: State<'_, Db>, task_id: String) -> Result<usize, String> {
    let task = task(&db, &task_id)?;
    let released = ledger::release_uncertain(&*conn_of(&db)?, &task).map_err(String::from)?;
    changed(&app, &task.workspace_id);
    Ok(released)
}

#[tauri::command]
pub fn harness_set_task_status(app: AppHandle, db: State<'_, Db>, task_id: String, status: String) -> Result<(), String> {
    if !matches!(status.as_str(), "cancelled" | "open") {
        return Err("Solo se puede cancelar o reabrir una tarea".into());
    }
    let task = task(&db, &task_id)?;
    store::set_task_status(&*conn_of(&db)?, &task.id, &status).map_err(|e| e.to_string())?;
    changed(&app, &task.workspace_id);
    Ok(())
}

/// The workspace as a system: its repositories with HDP on, how they relate and the contracts
/// between them.
#[tauri::command]
pub async fn harness_system(db: State<'_, Db>, workspace_id: String) -> Result<Value, String> {
    let on = enabled(&db, &workspace_id)?;
    let graph = tokio::task::spawn_blocking(move || system::discover(&on)).await.map_err(|e| e.to_string())?;
    let order = graph.order(&graph.repositories).0;
    let conn = conn_of(&db)?;
    // Each contract as it is now joins its history: a new version is kept, the same one is not.
    for contract in &graph.contracts {
        let _ = harness::contracts::record(&conn, &workspace_id, contract);
    }
    let versions: Vec<Value> = graph
        .contracts
        .iter()
        .map(|c| json!({ "contract": c.id, "versions": harness::contracts::versions(&conn, &workspace_id, &c.id) }))
        .collect();
    Ok(json!({ "graph": graph, "order": order, "versions": versions }))
}

/// What a task would affect beyond what it declared: consumers it does not verify, contracts it
/// changes and whether the change breaks them.
#[tauri::command]
pub async fn harness_impact(db: State<'_, Db>, task_id: String) -> Result<system::Impact, String> {
    let task = task(&db, &task_id)?;
    let on = enabled(&db, &task.workspace_id)?;
    tokio::task::spawn_blocking(move || {
        let graph = system::discover(&on);
        system::impact(&graph, &task, &on)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn harness_changesets(db: State<'_, Db>, workspace_id: String) -> Result<Vec<changeset::ChangeSet>, String> {
    changeset::list(&*conn_of(&db)?, &workspace_id).map_err(|e| e.to_string())
}

/// One step of a change set, by the person: `prepare` (from a task), `verify`, `approve`, `deliver`
/// (patches into `folder`, in dependency order, nothing committed), `reconcile`, `abandon`.
#[tauri::command]
pub async fn harness_changeset_step(
    app: AppHandle,
    db: State<'_, Db>,
    workspace_id: String,
    step: String,
    task_id: Option<String>,
    set_id: Option<String>,
    folder: Option<String>,
) -> Result<Option<changeset::ChangeSet>, String> {
    let on = enabled(&db, &workspace_id)?;
    let need_set = || set_id.clone().filter(|s| !s.is_empty()).ok_or_else(|| "Falta el change set".to_string());
    let outcome = match step.as_str() {
        "prepare" => {
            let task = task(&db, task_id.as_deref().unwrap_or_default())?;
            Some(changeset::prepare(&*conn_of(&db)?, &task, &on).map_err(String::from)?)
        }
        "verify" => Some(changeset::verify(&need_set()?, &on).await.map_err(String::from)?),
        "approve" => Some(changeset::approve(&*conn_of(&db)?, &need_set()?, &on, &whoami()).map_err(String::from)?),
        "deliver" => {
            let folder = PathBuf::from(folder.filter(|f| !f.is_empty()).ok_or("Elige una carpeta para los parches")?);
            Some(changeset::deliver(&*conn_of(&db)?, &need_set()?, &on, &folder).map_err(String::from)?)
        }
        "reconcile" => Some(changeset::reconcile(&*conn_of(&db)?, &need_set()?, &on).map_err(String::from)?),
        "abandon" => {
            changeset::abandon(&*conn_of(&db)?, &need_set()?).map_err(String::from)?;
            None
        }
        other => return Err(format!("Paso desconocido: {other}")),
    };
    changed(&app, &workspace_id);
    Ok(outcome)
}

/// `dependency_check`, as a person asks it from the settings pane.
#[tauri::command]
pub async fn harness_dependency_check(package: String) -> Result<Value, String> {
    let (eco, name, version) = harness::admission::parse_spec(&package)?;
    Ok(harness::admission::evaluate(eco, &name, version.as_deref()).await.answer())
}

/// The task this conversation opened that may write and has no passing verification of the files as
/// they are now — what the chat's banner offers to verify.
#[tauri::command]
pub fn harness_unverified(db: State<'_, Db>, workspace_id: String, conversation_id: String) -> Result<Option<store::TaskRow>, String> {
    let all = projects(&db, &workspace_id)?;
    Ok(harness::tasks::unverified(&*conn_of(&db)?, &conversation_id, &all))
}

/// Opens a task from an HDP specification file (`apiVersion: hdp.io/v1`), as `hdp task create
/// --spec` does: its acceptance, protected paths and allowed paths become the task's contract.
#[tauri::command]
pub fn harness_open_from_spec(app: AppHandle, db: State<'_, Db>, workspace_id: String, path: String, profile: Option<String>) -> Result<store::TaskRow, String> {
    let text = std::fs::read_to_string(&path).map_err(|e| format!("No se pudo leer {path}: {e}"))?;
    let spec = harness::files::parse_spec(&text, &path).map_err(String::from)?;
    let on = enabled(&db, &workspace_id)?;
    let request = harness::tasks::Open { spec: Some(spec), profile, origin: "person".into(), session: format!("person:{workspace_id}"), ..Default::default() };
    let (task, _) = harness::tasks::open(&*conn_of(&db)?, &workspace_id, &on, &request).map_err(String::from)?;
    changed(&app, &workspace_id);
    Ok(task)
}
