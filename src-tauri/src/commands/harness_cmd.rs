//! «HDP» in CodeFlow — the engineering standards and the checks — as the settings pane and the chat
//! see it. The rules are in [`crate::standards`] and [`crate::harness`]; this file loads projects,
//! holds the database lock only while it reads or writes, and tells every window when something
//! changed (`harness:changed`).
//!
//! Everything a person decides lives here and nowhere an agent can reach: turning standards on or
//! off, which standards a repository uses, editing them, and approving the checks' profile.

use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::db::models::Project;
use crate::db::{queries, Db};
use crate::harness::{self, evidence, profile, store};
use crate::standards;

const ON_VALUE: &str = "on";
const OFF_VALUE: &str = "off";
const APPROVED_BY_PERSON: &str = "person";

fn conn_of<'a>(db: &'a State<'_, Db>) -> Result<crate::db::DbGuard<'a>, String> {
    db.0.lock().map_err(|e| e.to_string())
}

fn projects(db: &State<'_, Db>, workspace_id: &str) -> Result<Vec<Project>, String> {
    queries::list_projects(&*conn_of(db)?, workspace_id).map_err(|e| e.to_string())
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

/// Writes the proposed profile into CodeFlow's own data for the repository, never into the
/// repository (and not when it brings its own `.harness/quality.yaml`). Returns its digest, which
/// the person then approves.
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

/// One standard as a repository's card lists it: whether it applies to the stack and whether it is on.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStandard {
    pub id: String,
    pub title: String,
    pub description: String,
    pub origin: String,
    pub on: bool,
}

/// What a repository's card shows of its standards: its stack, the standards for it, its own
/// skills and rule files, and its layout as an agent is told it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoStandards {
    pub stack: Vec<String>,
    pub standards: Vec<RepoStandard>,
    pub repo_skills: Vec<standards::RepoSkill>,
    pub rule_files: Vec<String>,
    pub structure: String,
}

#[tauri::command]
pub async fn harness_get_repo_standards(db: State<'_, Db>, project_id: String) -> Result<RepoStandards, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let off = standards::turned_off(&*conn_of(&db)?, &project.id);
    let root = project.local_path.clone();
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&root);
        let tags = standards::stack_tags(path);
        let list = standards::catalog()
            .into_iter()
            .filter(|s| standards::applies_to(s, &tags))
            .map(|s| RepoStandard { on: !off.contains(&s.id), id: s.id, title: s.title, description: s.description, origin: s.origin })
            .collect();
        RepoStandards {
            stack: standards::stack_labels(path),
            standards: list,
            repo_skills: standards::repo_skills(path),
            rule_files: standards::rule_files(path).into_iter().map(str::to_string).collect(),
            structure: standards::structure::layout_of(path).map(|l| standards::structure::summary(&l)).unwrap_or_default(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Turns one standard on or off for a repository.
#[tauri::command]
pub fn harness_set_repo_standard(app: AppHandle, db: State<'_, Db>, project_id: String, id: String, on: bool) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    standards::set_turned_off(&*conn_of(&db)?, &project.id, &id, !on).map_err(|e| e.to_string())?;
    changed(&app, &project.workspace_id);
    Ok(())
}

/// Every standard, CodeFlow's (with the person's edits) and the person's own.
#[tauri::command]
pub fn harness_list_standards() -> Vec<standards::Standard> {
    standards::catalog()
}

/// Saves a standard the person wrote or edited. `replacing`: the id it had, when editing.
#[tauri::command]
pub fn harness_save_standard(app: AppHandle, text: String, replacing: Option<String>) -> Result<standards::Standard, String> {
    let saved = standards::save_in(&standards::user_dir(), &text, replacing.as_deref())?;
    let _ = app.emit("harness:changed", json!({}));
    Ok(saved)
}

/// A built-in standard back to CodeFlow's text, or the person's own one deleted.
#[tauri::command]
pub fn harness_reset_standard(app: AppHandle, id: String) -> Result<(), String> {
    standards::reset_in(&standards::user_dir(), &id)?;
    let _ = app.emit("harness:changed", json!({}));
    Ok(())
}

/// A starting text for a new standard of the person's own.
#[tauri::command]
pub fn harness_get_standard_template() -> String {
    "---\nid: mi-estandar\ntitle: Mi estándar\ndescription: Una línea que diga cuándo aplicarlo; es lo que la IA ve en el índice.\napplies: [all]\n---\n# Mi estándar\n\nPropósito: qué problema evita.\n\n## Haz\n\n- \n\n## No hagas\n\n- \n\n## Verifica\n\n- \n".to_string()
}

/// A repository's architecture rules: the file, where it is kept, and whether it is the one a
/// person approved.
#[tauri::command]
pub fn harness_get_architecture(db: State<'_, Db>, project_id: String) -> Result<harness::architecture::Status, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    Ok(harness::architecture::status(&*conn_of(&db)?, &project))
}

/// «Probar»: runs architecture rules on the repository's files as they are and says what breaks,
/// without saving anything. `rules` are the ones being edited; without them, the saved ones.
#[tauri::command]
pub async fn harness_check_architecture(db: State<'_, Db>, project_id: String, rules: Option<standards::architecture::RuleSet>) -> Result<standards::architecture::Outcome, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let set = match rules {
        Some(set) => set,
        None => {
            let status = harness::architecture::status(&*conn_of(&db)?, &project);
            if let Some(error) = status.error {
                return Err(error);
            }
            status.rules
        }
    };
    standards::architecture::validate(&set)?;
    let root = std::path::PathBuf::from(&project.local_path);
    tokio::task::spawn_blocking(move || harness::architecture::run(&set, &root)).await.map_err(|e| e.to_string())?
}

/// «Proponer desde el código»: a starting set of rules read off the repository's imports as they
/// are today. Nothing is saved.
#[tauri::command]
pub async fn harness_propose_architecture(db: State<'_, Db>, project_id: String) -> Result<standards::architecture::Proposal, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let root = project.local_path.clone();
    tokio::task::spawn_blocking(move || crate::codemap::snapshot(&root).map(|(map, _)| standards::architecture::propose(&map))).await.map_err(|e| e.to_string())?
}

/// Saves the rules a person edited, and approves them as saved. `place` moves the file into the
/// repository (`repository`) or out of it (`codeflow`); saving no rules removes it.
#[tauri::command]
pub fn harness_save_architecture(app: AppHandle, db: State<'_, Db>, project_id: String, rules: standards::architecture::RuleSet, place: Option<String>) -> Result<harness::architecture::Status, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let conn = conn_of(&db)?;
    harness::architecture::save(&conn, &project, &rules, place.as_deref(), &whoami()).map_err(String::from)?;
    let status = harness::architecture::status(&conn, &project);
    drop(conn);
    changed(&app, &project.workspace_id);
    Ok(status)
}

/// Approves the rules file as it is — one a pull brought, or one edited by hand: refused when it
/// changed since the person read it (`digest`).
#[tauri::command]
pub fn harness_approve_architecture(app: AppHandle, db: State<'_, Db>, project_id: String, digest: String) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    harness::architecture::approve(&*conn_of(&db)?, &project, &digest, &whoami()).map_err(String::from)?;
    changed(&app, &project.workspace_id);
    Ok(())
}

/// What CodeFlow found after a conversation's last turn that changed files, when it found something.
#[tauri::command]
pub fn harness_turn_check(conversation_id: String) -> Option<evidence::TurnCheck> {
    evidence::last_problem(&conversation_id)
}

#[tauri::command]
pub fn harness_dismiss_turn_check(conversation_id: String) {
    evidence::dismiss(&conversation_id);
}

/// How the HDP normative profile reached a conversation's last turn: complete or not, and whether
/// strict mode held its writes.
#[tauri::command]
pub fn harness_profile_status(conversation_id: String) -> Option<standards::active::TurnCoverage> {
    standards::active::last_turn(&conversation_id)
}

/// The person chooses to continue a conversation with incomplete normative coverage: its turns may
/// write again, and nothing they do is presented as HDP-conformant.
#[tauri::command]
pub fn harness_accept_incomplete(app: AppHandle, db: State<'_, Db>, conversation_id: String, accepted: bool) -> Result<Vec<String>, String> {
    let missing = standards::active::decide_incomplete(&*conn_of(&db)?, &conversation_id, accepted, APPROVED_BY_PERSON)?;
    let _ = app.emit("harness:changed", json!({ "conversationId": conversation_id }));
    Ok(missing)
}

/// The decisions a person took about this conversation's HDP coverage, newest first.
#[tauri::command]
pub fn harness_coverage_decisions(db: State<'_, Db>, conversation_id: String) -> Result<Vec<standards::store::Decision>, String> {
    standards::store::decisions(&*conn_of(&db)?, &conversation_id).map_err(|e| e.to_string())
}

/// Strict mode for a repository: on (the default), a turn whose obligations do not all fit runs
/// read-only; off, it writes and says its coverage is incomplete.
#[tauri::command]
pub fn harness_set_strict(app: AppHandle, db: State<'_, Db>, project_id: String, strict: bool) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let value = if strict { ON_VALUE } else { OFF_VALUE };
    queries::set_setting(&*conn_of(&db)?, &standards::active::strict_key(&project_id), value).map_err(|e| e.to_string())?;
    changed(&app, &project.workspace_id);
    Ok(())
}

#[tauri::command]
pub fn harness_get_strict(db: State<'_, Db>, project_id: String) -> Result<bool, String> {
    let value = queries::get_setting(&*conn_of(&db)?, &standards::active::strict_key(&project_id)).map_err(|e| e.to_string())?;
    Ok(value.as_deref() != Some(OFF_VALUE))
}

/// What HDP can promise on each engine, and how sure CodeFlow is of it.
#[tauri::command]
pub fn harness_capabilities() -> Vec<standards::capabilities::ProviderCapabilities> {
    standards::capabilities::matrix()
}

#[tauri::command]
pub fn harness_list_exceptions(db: State<'_, Db>, project_id: String) -> Result<Vec<standards::exceptions::Listed>, String> {
    Ok(standards::exceptions::listed(&*conn_of(&db)?, &project_id))
}

/// A person approves an exception to one rule, for a scope of files and with a reason.
#[tauri::command]
pub fn harness_approve_exception(app: AppHandle, db: State<'_, Db>, project_id: String, rule_id: String, scope: String, reason: String, expires_at: Option<String>) -> Result<standards::exceptions::Exception, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let known: Vec<String> = standards::for_repository(&*conn_of(&db)?, &project).into_iter().flat_map(|standard| standard.rules.into_iter().map(|rule| rule.id)).collect();
    let request = standards::exceptions::Request { project_id: &project_id, rule_id: &rule_id, scope: &scope, reason: &reason, approved_by: APPROVED_BY_PERSON, expires_at: expires_at.as_deref() };
    let exception = standards::exceptions::approve(&*conn_of(&db)?, &request, &known)?;
    changed(&app, &project.workspace_id);
    Ok(exception)
}

#[tauri::command]
pub fn harness_revoke_exception(app: AppHandle, db: State<'_, Db>, project_id: String, exception_id: String) -> Result<(), String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    standards::exceptions::revoke_in(&*conn_of(&db)?, &project.id, &exception_id)?;
    changed(&app, &project.workspace_id);
    Ok(())
}

/// Runs a repository's approved checks on its files as they are now, from the settings pane.
#[tauri::command]
pub async fn harness_run_checks(db: State<'_, Db>, project_id: String) -> Result<Value, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let root = std::path::PathBuf::from(&project.local_path);
    let report = evidence::verify_root(&project, &root).await?;
    Ok(evidence::summarize(&report))
}
