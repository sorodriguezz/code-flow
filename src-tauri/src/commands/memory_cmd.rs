//! Settings › Local intelligence › Memory — see `crate::ai_memory`.

use serde::Serialize;
use tauri::State;

use crate::ai_memory::{self, Filter, Kind, Memory, NewMemory, Page, Patch, Remembered, Revision};
use crate::db::Db;

fn changed<T>(result: Result<T, String>) -> Result<T, String> {
    if result.is_ok() { ai_memory::notify_changed(); }
    result
}

/// One page of memories for the pane, filtered and paged in SQL — the pane used to load 500 rows of
/// every workspace and filter them itself, which both hid the 501st and cost a full table read on
/// every keystroke of its search.
#[tauri::command]
pub fn ai_memory_list(db: State<'_, Db>, filter: Option<Filter>) -> Result<Page, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    ai_memory::page(&conn, &filter.unwrap_or_default()).map_err(|e| e.to_string())
}

/// What a create did: the memory, and whether it is new, an existing proposal just approved, an
/// approved one whose body changed, or already there — so the pane can say which.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub memory: Memory,
    pub outcome: Remembered,
}

/// A memory written in the pane is approved (`input.approved`): the user's own word, through
/// `ai_memory::remember`. Anything else is a proposal, through `ai_memory::propose`.
#[tauri::command]
pub fn ai_memory_create(db: State<'_, Db>, input: NewMemory) -> Result<Created, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let (memory, outcome) = if input.approved { ai_memory::remember(&conn, input)? } else { ai_memory::propose(&conn, input)? };
    changed(Ok(Created { memory, outcome }))
}

/// The workspaces a global or workspace memory holds in: one or several, the first its own. Empty
/// `workspaces` makes it global again.
#[tauri::command]
pub fn ai_memory_set_workspaces(db: State<'_, Db>, id: String, workspaces: Vec<String>) -> Result<Memory, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(if workspaces.is_empty() {
        ai_memory::set_global(&conn, &id, ai_memory::By::USER)
    } else {
        ai_memory::set_workspaces(&conn, &id, &workspaces, ai_memory::By::USER)
    })
}

/// Makes a global or workspace memory hold in every workspace of `group` («Trabajo», «Personal»).
#[tauri::command]
pub fn ai_memory_set_group(db: State<'_, Db>, id: String, group: String) -> Result<Memory, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::set_group(&conn, &id, &group, ai_memory::By::USER))
}

/// Every workspace and the group of memories it is in.
#[tauri::command]
pub fn ai_memory_workspace_groups(db: State<'_, Db>) -> Result<Vec<ai_memory::WorkspaceGroup>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    ai_memory::workspace_groups(&conn).map_err(|e| e.to_string())
}

/// Puts a workspace in a group of memories; empty `group` takes it out of any.
#[tauri::command]
pub fn ai_memory_set_workspace_group(db: State<'_, Db>, workspace_id: String, group: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::set_workspace_group(&conn, &workspace_id, &group))
}

#[tauri::command]
pub fn ai_memory_edit(db: State<'_, Db>, id: String, patch: Patch) -> Result<Memory, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::edit(&conn, &id, patch, ai_memory::By::USER))
}

/// `approved` | `revoked` | `candidate`. `kind`, with `approved`: what the user approves it as — an
/// agent's proposal arrives as a fact, and only the user makes it an always-on preference.
#[tauri::command]
pub fn ai_memory_set_status(db: State<'_, Db>, id: String, status: String, kind: Option<Kind>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(if status == "approved" {
        ai_memory::approve(&conn, &id, kind, ai_memory::By::USER)
    } else {
        ai_memory::set_status(&conn, &id, &status, ai_memory::By::USER)
    })
}

#[tauri::command]
pub fn ai_memory_delete(db: State<'_, Db>, id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::delete(&conn, &id).map_err(|e| e.to_string()))
}

#[tauri::command]
pub fn ai_memory_revisions(db: State<'_, Db>, id: String) -> Result<Vec<Revision>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    ai_memory::revisions(&conn, &id).map_err(|e| e.to_string())
}

/// Looks at the workspace's recent experiences and proposes candidates from them (repeated reverts).
/// Returns only the new proposals; the ones already there gain the new evidence.
#[tauri::command]
pub fn ai_memory_propose(db: State<'_, Db>, workspace_id: String) -> Result<Vec<Memory>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::propose_from_experiences(&conn, &workspace_id))
}

/// One pass over the workspace's approved memories (`ai_memory::review::run`): anchors the new ones
/// to the files and symbols they name, and sends to review the ones whose code is gone. Run when the
/// Memory pane opens. Returns how many memories changed state.
#[tauri::command]
pub async fn ai_memory_review(workspace_id: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || ai_memory::review::run(&workspace_id)).await.map_err(|e| e.to_string())?
}

/// «Mantener»: the user keeps a memory waiting for review as it is.
#[tauri::command]
pub fn ai_memory_confirm(db: State<'_, Db>, id: String) -> Result<Memory, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::confirm(&conn, &id))
}

/// A clash settled: `replaces` — this memory replaces the one it clashes with; otherwise they are
/// about different things.
#[tauri::command]
pub fn ai_memory_settle_clash(db: State<'_, Db>, id: String, replaces: bool) -> Result<Memory, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    changed(ai_memory::settle_clash(&conn, &id, replaces))
}
