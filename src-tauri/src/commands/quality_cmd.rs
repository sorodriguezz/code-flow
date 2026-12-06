//! «Estado del commit», for the window: the last run of each check on a repository, what a run found, a
//! source's history, and what was verified about one thing. The rules are in [`crate::quality`].
//!
//! Every read names the repository or the workspace it reads in, and answers only within it — so
//! a model that calls these through `app_call` is held to its run's workspace by the gateway, like
//! with any other command. What a run found is stored already redacted (`quality::store::record`).
//! Keeping a run is not a model's to do at all (`scripts/app-catalog.mjs`): evidence is written by
//! what ran the check.

use tauri::State;

use crate::db::Db;
use crate::quality::model::{source, Finding, NewRun, Run};
use crate::quality::view::{self, Overview, WorkspaceOverview};
use crate::quality::{adapt, store};

fn db_err<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

/// The commit at the tip of `branch` in the repository at `root`, or of what is checked out there.
fn tip(root: &str, branch: Option<&str>) -> (String, String) {
    let (here, head) = crate::quality::place(root);
    match branch.map(str::trim).filter(|b| !b.is_empty() && *b != here) {
        Some(branch) => {
            let sha = git2::Repository::open(root)
                .ok()
                .and_then(|repo| repo.revparse_single(&format!("refs/heads/{branch}")).ok().map(|object| object.id().to_string()))
                .unwrap_or_default();
            (branch.to_string(), sha)
        }
        None => (here, head),
    }
}

/// The last run of each source on a repository, read against `branch` — or the branch that is
/// checked out — and the commit at its tip: which ran on this commit, which on an older one, and
/// which never ran on this branch.
#[tauri::command]
pub async fn quality_list_latest(db: State<'_, Db>, project_id: String, branch: Option<String>) -> Result<Overview, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let root = project.local_path.clone();
    let (branch, sha) = tokio::task::spawn_blocking(move || tip(&root, branch.as_deref())).await.map_err(db_err)?;
    let conn = db.0.lock().map_err(db_err)?;
    view::overview(&conn, &project_id, &branch, &sha).map_err(db_err)
}

/// What was verified across a workspace, for Revisor › «Estado del commit» › «Workspace»: each repository with a kept run, read against the
/// branch it is on, and the checks that belong to no repository.
#[tauri::command]
pub async fn quality_list_workspace(db: State<'_, Db>, workspace_id: String) -> Result<WorkspaceOverview, String> {
    let projects = {
        let conn = db.0.lock().map_err(db_err)?;
        // Only the repositories something ran on: asking git where the others stand would be work
        // for rows that are then left out.
        let checked = store::checked_projects(&conn, &workspace_id).map_err(db_err)?;
        crate::db::queries::list_projects(&conn, &workspace_id)
            .map_err(db_err)?
            .into_iter()
            .filter(|project| checked.contains(&project.id))
            .collect::<Vec<_>>()
    };
    // Where each repository stands is read off the disk, away from the database lock.
    let places = tokio::task::spawn_blocking(move || {
        projects
            .into_iter()
            .map(|project| {
                let (branch, sha) = crate::quality::place(&project.local_path);
                (project.id, branch, sha)
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(db_err)?;
    let conn = db.0.lock().map_err(db_err)?;
    view::workspace(&conn, &workspace_id, &places).map_err(db_err)
}

/// What one run found, worst first. The run must be one of `project_id`'s — or, for a check that
/// belongs to no repository (a design's review), one kept under `workspace_id`.
#[tauri::command]
pub fn quality_list_findings(db: State<Db>, run_id: String, project_id: Option<String>, workspace_id: Option<String>) -> Result<Vec<Finding>, String> {
    let conn = db.0.lock().map_err(db_err)?;
    let run = store::get(&conn, &run_id).map_err(db_err)?.ok_or("That run is no longer kept")?;
    let own = project_id.as_deref().is_some_and(|project| !project.is_empty() && project == run.project_id) || workspace_id.as_deref().is_some_and(|ws| !ws.is_empty() && ws == run.workspace_id);
    if !own {
        return Err("That run is no longer kept".into());
    }
    store::findings(&conn, &run_id).map_err(db_err)
}

/// A source's runs on a repository, newest first — the line its history draws.
#[tauri::command]
pub fn quality_list_history(db: State<Db>, project_id: String, source: String, limit: Option<usize>) -> Result<Vec<Run>, String> {
    let conn = db.0.lock().map_err(db_err)?;
    store::history(&conn, &project_id, &source, limit.unwrap_or(store::KEEP).min(store::KEEP)).map_err(db_err)
}

/// The last run of each source that was about one thing (`design:d1`, `pr:p1:42`, `chain:c1`) in a
/// workspace.
#[tauri::command]
pub fn quality_list_about(db: State<Db>, workspace_id: String, subject: String) -> Result<Vec<Run>, String> {
    let conn = db.0.lock().map_err(db_err)?;
    Ok(store::for_subject(&conn, &subject).map_err(db_err)?.into_iter().filter(|run| run.workspace_id == workspace_id).collect())
}

/// Keeps a collection run of the API client: until 3.0 its report lived in the runner's window and
/// was gone with it. Tied to `project_id`'s branch and commit when the collection belongs to a
/// repository; otherwise kept under the workspace, by the collection's name.
#[tauri::command]
pub async fn quality_record_api_run(db: State<'_, Db>, workspace_id: String, project_id: Option<String>, collection: String, cases: Vec<adapt::ApiCase>) -> Result<Option<Run>, String> {
    let verdict = adapt::api_tests(&collection, &cases);
    let project = match project_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => Some(crate::commands::ado_cmd::load_project(&db, id)?),
        None => None,
    };
    let run = match project {
        Some(project) => {
            let root = project.local_path.clone();
            tokio::task::spawn_blocking(move || crate::quality::run_in(source::API_TESTS, &project, &root, verdict)).await.map_err(db_err)?
        }
        None => {
            let mut run = NewRun::new(source::API_TESTS, workspace_id, "").about(format!("api_collection:{}", collection.trim())).summary(verdict.summary).findings(verdict.findings);
            run.status = verdict.status;
            run
        }
    };
    let conn = db.0.lock().map_err(db_err)?;
    Ok(crate::quality::keep_on(&conn, run))
}
