//! The operating system's notifications, with buttons and a click that leads somewhere — and the
//! Dock's count of what is waiting on the user.
//!
//! The webview used to post notifications through the plugin's bare `notify` command: a title and a
//! body, and a click that did nothing but (maybe) activate the app. An approval reached macOS as a
//! sentence the user then had to go and find. Here every notification carries the notification
//! centre's row id; a click on it (`tap`) or on one of its buttons brings the main window forward and
//! is handed back to the webview (`native-notice:action`), which follows the row or runs the button.
//!
//! The plugin reports presses only while a handler exists, so one is installed at startup
//! ([`init`]) and kept for the life of the process.

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

/// What the webview is told about a press.
const ACTION_EVENT: &str = "native-notice:action";

/// How many shown notifications are remembered for their presses. A notification older than the
/// last few hundred has long left the screen; forgetting it costs a click that does nothing.
const REMEMBERED: usize = 256;

fn next_id() -> i32 {
    static NEXT: AtomicI32 = AtomicI32::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

/// The plugin's numeric id of each shown notification, mapped to the row id the webview gave it.
fn rows() -> &'static Mutex<Vec<(i32, String)>> {
    static ROWS: OnceLock<Mutex<Vec<(i32, String)>>> = OnceLock::new();
    ROWS.get_or_init(|| Mutex::new(Vec::new()))
}

/// The action types registered so far, by their button set — buttons are registered as a type, and
/// the same set (Permitir · Rechazar) is shared by every notification that shows it.
fn types() -> &'static Mutex<HashMap<String, String>> {
    static TYPES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    TYPES.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, serde::Serialize)]
struct Press {
    id: String,
    action: String,
}

/// Installs the press handler. Called once from `setup`.
pub fn init(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.notification().on_action(move |performed| {
        let Some(number) = performed.notification().map(|n| n.id()) else { return };
        let row = rows()
            .lock()
            .ok()
            .and_then(|held| held.iter().find(|(id, _)| *id == number).map(|(_, row)| row.clone()));
        let Some(row) = row else { return };
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = handle.emit_to("main", ACTION_EVENT, Press { id: row, action: performed.action_id().to_string() });
    });
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct NoticeButton {
    id: String,
    title: String,
}

/// The id of an action type holding exactly these buttons, registering it the first time.
fn action_type_for(app: &AppHandle, buttons: &[NoticeButton]) -> Option<String> {
    if buttons.is_empty() {
        return None;
    }
    let signature = buttons.iter().map(|b| format!("{}\u{1f}{}", b.id, b.title)).collect::<Vec<_>>().join("\u{1e}");
    let mut held = types().lock().ok()?;
    if let Some(existing) = held.get(&signature) {
        return Some(existing.clone());
    }
    let id = format!("cf-buttons-{}", held.len() + 1);
    let actions = buttons.iter().map(|b| Action::builder(b.id.clone(), b.title.clone()).build()).collect();
    app.notification()
        .register_action_types(vec![ActionType::builder(id.clone()).actions(actions).build()])
        .ok()?;
    held.insert(signature, id.clone());
    Some(id)
}

/// Shows one notification for a row of the notification centre. Errors are swallowed: a platform
/// without a notification service, or a user who said no, is silence — the bell has the row.
#[tauri::command]
pub fn native_notice_show(app: AppHandle, id: String, title: String, body: String, buttons: Vec<NoticeButton>) {
    let number = next_id();
    if let Ok(mut held) = rows().lock() {
        held.push((number, id));
        let excess = held.len().saturating_sub(REMEMBERED);
        if excess > 0 {
            held.drain(..excess);
        }
    }
    let buttons: Vec<NoticeButton> = buttons.into_iter().take(3).collect();
    let mut builder = app.notification().builder().id(number).title(title).body(body);
    if let Some(action_type) = action_type_for(&app, &buttons) {
        builder = builder.action_type_id(action_type);
    }
    if let Err(error) = builder.show() {
        crate::applog::info(&format!("native notice not shown: {error}"));
    }
}

/// The number on the Dock icon: how many things are waiting on the user. Zero clears it.
#[tauri::command]
pub fn attention_badge(app: AppHandle, count: u32) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.set_badge_count(if count == 0 { None } else { Some(i64::from(count)) });
}

/// One bounce of the Dock icon (a flash of the taskbar button on Windows), for a new wait that
/// arrived while the app was out of sight.
#[tauri::command]
pub fn attention_request(app: AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
}
