//! «Relacionado» and «Hilo», for the window: what a thing is tied to, the walk from it, finding a
//! thing to link, and linking or unlinking two. The rules are in [`crate::links`].
//!
//! These are a person's commands — they read as the person at the app, local-only books included —
//! so none of them is a model's to call (`scripts/app-catalog.mjs`). A model has `related`, which
//! reads the same links under the rules for what leaves the computer.

use serde::Deserialize;
use tauri::{AppHandle, Emitter, State};

use crate::db::Db;
use crate::links::resolve::{describe, Card, Viewer};
use crate::links::store::{self, StoredLink};
use crate::links::thread::{self, Neighbor, Thread};
use crate::links::{search, EntityRef, Kind};

/// The links of some things changed: `{ refs: ["kind:id", …] }`.
pub const CHANGED_EVENT: &str = "links:changed";

fn db_err<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

fn announce(app: &AppHandle, refs: &[&EntityRef]) {
    let refs: Vec<String> = refs.iter().map(|r| r.to_string()).collect();
    let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "refs": refs }));
}

/// What `target` is tied to, one step out, as the person in `workspace_id` sees it.
#[tauri::command]
pub fn links_list(db: State<Db>, target: String, workspace_id: Option<String>) -> Result<Vec<Neighbor>, String> {
    let target = EntityRef::parse(&target)?;
    let conn = db.0.lock().map_err(db_err)?;
    Ok(thread::neighbors(&conn, &target, Viewer::person(workspace_id.as_deref())))
}

/// The walk from `target`: where it came from and what came of it. `None` when it is not there.
#[tauri::command]
pub fn links_thread_view(db: State<Db>, target: String, workspace_id: Option<String>) -> Result<Option<Thread>, String> {
    let target = EntityRef::parse(&target)?;
    let conn = db.0.lock().map_err(db_err)?;
    Ok(thread::thread(&conn, &target, Viewer::person(workspace_id.as_deref())))
}

/// The cards of `targets`, in that order. One that is not there, or is not a reference, is left out.
#[tauri::command]
pub fn links_describe(db: State<Db>, targets: Vec<String>, workspace_id: Option<String>) -> Result<Vec<Card>, String> {
    let conn = db.0.lock().map_err(db_err)?;
    let viewer = Viewer::person(workspace_id.as_deref());
    Ok(targets.iter().filter_map(|text| EntityRef::parse(text).ok()).filter_map(|r| describe(&conn, &r, viewer)).collect())
}

/// `target` wherever it is among this person's workspaces — what a `codeflow://open` link opens.
/// `None` when it is nowhere.
#[tauri::command]
pub fn links_locate(db: State<Db>, target: String) -> Result<Option<Card>, String> {
    let target = EntityRef::parse(&target)?;
    let conn = db.0.lock().map_err(db_err)?;
    Ok(crate::links::resolve::locate(&conn, &target))
}

/// The things of the workspace whose name contains `query` — every kind, or only `kinds`. An empty
/// query lists what was touched last.
#[tauri::command]
pub fn links_search(db: State<Db>, query: String, kinds: Option<Vec<String>>, workspace_id: Option<String>) -> Result<Vec<Card>, String> {
    let kinds: Vec<Kind> = kinds.unwrap_or_default().iter().filter_map(|k| Kind::parse(k)).collect();
    let conn = db.0.lock().map_err(db_err)?;
    Ok(search::search(&conn, Viewer::person(workspace_id.as_deref()), &query, &kinds))
}

/// What a ticket, a branch or a pull request is called, from the screen that is linking it: those
/// live on a board or a host, so the link keeps the name the app could not otherwise draw.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Hint {
    pub title: String,
    pub url: String,
}

/// Links `a` and `b` by hand. Both must be there for the person in `workspace_id`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn links_add(
    app: AppHandle,
    db: State<Db>,
    a: String,
    b: String,
    workspace_id: String,
    note: Option<String>,
    a_hint: Option<Hint>,
    b_hint: Option<Hint>,
) -> Result<StoredLink, String> {
    let (a, b) = (EntityRef::parse(&a)?, EntityRef::parse(&b)?);
    let link = {
        let conn = db.0.lock().map_err(db_err)?;
        let viewer = Viewer::person(Some(&workspace_id));
        for (end, hint) in [(&a, a_hint), (&b, b_hint)] {
            if let Some(hint) = hint {
                store::remember(&conn, &workspace_id, end, &hint.title, &hint.url).map_err(db_err)?;
            }
            if describe(&conn, end, viewer).is_none() {
                return Err(format!("There is no {end} in this workspace."));
            }
        }
        store::add(&conn, &workspace_id, &a, &b, store::REL_RELATED, store::ORIGIN_MANUAL, note.as_deref().unwrap_or_default())?
    };
    announce(&app, &[&link.a, &link.b]);
    Ok(link)
}

/// Hides a link the app made on its own — a chat that cited something — and keeps it from coming
/// back the next time the same thing is cited.
#[tauri::command]
pub fn links_dismiss(app: AppHandle, db: State<Db>, id: String) -> Result<(), String> {
    let link = {
        let conn = db.0.lock().map_err(db_err)?;
        store::dismiss(&conn, &id).map_err(db_err)?
    };
    if let Some(link) = link {
        announce(&app, &[&link.a, &link.b]);
    }
    Ok(())
}

/// Takes away a link someone made.
#[tauri::command]
pub fn links_remove(app: AppHandle, db: State<Db>, id: String) -> Result<(), String> {
    let link = {
        let conn = db.0.lock().map_err(db_err)?;
        store::remove(&conn, &id).map_err(db_err)?
    };
    if let Some(link) = link {
        announce(&app, &[&link.a, &link.b]);
    }
    Ok(())
}

/// A `codeflow://open?ref=…` link opened from outside — pasted in a ticket, a chat or a document —
/// waiting for the main window to take it. Held here because a link that *launched* the app
/// arrives before the window is listening.
static PENDING_OPEN: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The reference a `codeflow://open?ref=…` address names, when it is one and names one.
fn ref_of_link(url: &str) -> Option<EntityRef> {
    let rest = url.strip_prefix("codeflow://open")?;
    let query = rest.strip_prefix('/').unwrap_or(rest).strip_prefix('?')?;
    let raw = query.split('&').find_map(|pair| pair.strip_prefix("ref="))?;
    let text = percent_encoding::percent_decode_str(raw).decode_utf8().ok()?;
    EntityRef::parse(&text).ok()
}

/// Takes a `codeflow://open` link opened by the OS: keeps what it names for the main window, tells
/// the window, and brings it forward. `false` for any other link, which is someone else's.
///
/// Anything on the machine can open one (a web page included), so it does nothing but ask the
/// window to show a thing — and the window shows it only if the person may see it.
pub fn handle_open_link(app: &AppHandle, url: &str) -> bool {
    let ours = url.strip_prefix("codeflow://open").is_some_and(|rest| rest.is_empty() || rest.starts_with(['?', '/']));
    if !ours {
        return false;
    }
    match ref_of_link(url) {
        Some(target) => {
            *PENDING_OPEN.lock().unwrap_or_else(|e| e.into_inner()) = Some(target.to_string());
            let _ = app.emit("links:open", ());
            crate::tray::show_main_window(app);
        }
        None => crate::applog::warn("links: a codeflow://open link did not name a thing"),
    }
    true
}

/// The reference opened from outside, once — `None` when there is none waiting.
#[tauri::command]
pub fn links_take_open_link() -> Option<String> {
    PENDING_OPEN.lock().unwrap_or_else(|e| e.into_inner()).take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_names_the_thing_to_open() {
        let of = |url: &str| ref_of_link(url).map(|r| r.to_string());
        assert_eq!(of("codeflow://open?ref=note%3A8f3a").as_deref(), Some("note:8f3a"));
        assert_eq!(of("codeflow://open/?x=1&ref=pr%3Ap1%3A42").as_deref(), Some("pr:p1:42"));
        // A Jira ticket's id carries an address of its own.
        assert_eq!(
            of("codeflow://open?ref=ticket%3Ajira%3Ahttps%3A%2F%2Facme.atlassian.net%3AABC-5").as_deref(),
            Some("ticket:jira:https://acme.atlassian.net:ABC-5")
        );
        for bad in ["codeflow://open", "codeflow://open?ref=", "codeflow://open?ref=nope%3A1", "codeflow://flow/x?ref=note%3A1", "codeflow://openx?ref=note%3A1"] {
            assert_eq!(of(bad), None, "{bad}");
        }
    }
}
