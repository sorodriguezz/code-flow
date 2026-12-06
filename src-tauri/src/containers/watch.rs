//! One `events` stream per engine on screen, in place of reading every list every few seconds.
//!
//! The panel used to learn that a container had started by asking: `ps`, `images`, `volume ls` and
//! `network ls` for the engine on screen, `ps` for every other one, every four seconds — four to
//! seven processes started, parsed and thrown away for an engine where, almost always, nothing had
//! happened. An engine already says when something happens. `docker events` (and Podman's, and
//! nerdctl's) is one process that stays quiet until then, so the panel reads its lists when a line
//! arrives and otherwise only on a slow safety pulse, in case a line was missed.
//!
//! Nothing here reads what an event *says* beyond telling the ones that change no list apart: the
//! panel's own listing stays the single source of what an engine holds. `ctr` has no usable stream
//! and Kubernetes is read per kind, on demand — both keep the pulse they had.

use std::collections::{HashMap, HashSet};
use std::process::Stdio;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};

use super::cli;
use super::engine::{EngineKind, Target};

/// What one event line is worth: at most one `containers:changed` per engine in this long.
const SETTLE: Duration = Duration::from_millis(400);

struct Watch {
    context: Option<String>,
    /// The windows following it. Contenedores can be on screen in more than one — the main window
    /// and an island — and the stream is theirs together: it ends when the last one leaves.
    windows: HashSet<String>,
    task: tauri::async_runtime::JoinHandle<()>,
    /// The stream's process, once started. Ending the task drops its child, which kills it — but
    /// only when the runtime gets round to dropping it, and on the way out of the app it does not.
    pid: Arc<Mutex<Option<u32>>>,
}

impl Watch {
    fn end(&self) {
        self.task.abort();
        if let Some(pid) = self.pid.lock().ok().and_then(|mut pid| pid.take()) {
            super::forward::kill_pid(pid);
        }
    }
}

/// The stream running for each engine, by its id.
fn watches() -> &'static Mutex<HashMap<String, Watch>> {
    static WATCHES: OnceLock<Mutex<HashMap<String, Watch>>> = OnceLock::new();
    WATCHES.get_or_init(Mutex::default)
}

/// The command line of an engine's event stream, or `None` for one that has none worth following.
pub fn events_args(engine: EngineKind) -> Option<Vec<String>> {
    match engine {
        // One JSON object a line. Podman's own spelling of the same thing is `json`.
        EngineKind::Docker | EngineKind::Nerdctl => Some(vec!["events".into(), "--format".into(), "{{json .}}".into()]),
        EngineKind::Podman => Some(vec!["events".into(), "--format".into(), "json".into()]),
        EngineKind::Ctr => None,
    }
}

/// Whether an event line may have changed a list the panel shows.
///
/// Everything does but `exec`: a container with a health check runs one every few seconds, and
/// each is three events (`exec_create`, `exec_start`, `exec_die`) that change nothing listed — the
/// health they arrive at is its own event, `health_status`. Followed blindly they would bring the
/// four-second reading back for exactly the engines with the most containers. A line that cannot
/// be read counts as a change: reading a list once too often is the cheaper mistake.
pub fn changes_a_list(line: &str) -> bool {
    let line = line.trim();
    if line.is_empty() {
        return false;
    }
    let Ok(event) = serde_json::from_str::<Value>(line) else { return true };
    let action = ["Action", "action", "status", "Status"].iter().find_map(|key| event.get(*key).and_then(Value::as_str)).unwrap_or("");
    !action.starts_with("exec")
}

/// Follows `target`'s events, telling the panel (`containers:changed`) when a list may have changed.
/// Answers whether a stream is running for it afterwards: `false` for an engine that has none.
///
/// Asked again for the stream already running, `window` joins those following it; asked for the
/// same engine in another context, the old stream ends and one starts there.
pub fn start(app: AppHandle, target: Target, window: &str) -> bool {
    let Ok(engine) = target.engine() else { return false };
    let Some(args) = events_args(engine) else { return false };
    let context = target.context.as_deref().map(str::trim).filter(|c| !c.is_empty()).map(str::to_string);
    let Ok(mut all) = watches().lock() else { return false };
    if let Some(existing) = all.get_mut(&target.runtime) {
        if existing.context == context {
            existing.windows.insert(window.to_string());
            return true;
        }
        existing.end();
        all.remove(&target.runtime);
    }
    let runtime = target.runtime.clone();
    let mut full = target.global_args();
    full.extend(args);
    let pid = Arc::new(Mutex::new(None));
    let task = tauri::async_runtime::spawn(follow(app, engine.program(), full, runtime.clone(), context.clone(), pid.clone()));
    all.insert(runtime, Watch { context, windows: HashSet::from([window.to_string()]), task, pid });
    true
}

/// `window` stops following: the panel left its screen. A stream nobody else follows ends.
pub fn leave(window: &str) {
    if let Ok(mut all) = watches().lock() {
        all.retain(|_, watch| {
            watch.windows.remove(window);
            if watch.windows.is_empty() {
                watch.end();
            }
            !watch.windows.is_empty()
        });
    }
}

/// Ends every stream — the app is closing.
pub fn stop_all() {
    if let Ok(mut all) = watches().lock() {
        for (_, watch) in all.drain() {
            watch.end();
        }
    }
}

async fn follow(
    app: AppHandle,
    program: String,
    args: Vec<String>,
    runtime: String,
    context: Option<String>,
    pid: Arc<Mutex<Option<u32>>>,
) {
    let mut cmd = crate::proc::command(&program);
    cmd.args(&args)
        .env("PATH", cli::search_path())
        .envs(cli::engine_env().await)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let payload = json!({ "runtime": runtime, "context": context });
    let ended = |app: &AppHandle| {
        // Gone, so there is nothing left for `Watch::end` to signal — and its number may be reused.
        if let Ok(mut pid) = pid.lock() {
            *pid = None;
        }
        // Only if this is still the stream on record: one replaced by another context's is not the
        // engine going away.
        let mine = watches().lock().ok().is_some_and(|mut all| {
            let same = all.get(&runtime).is_some_and(|watch| watch.context == context);
            if same {
                all.remove(&runtime);
            }
            same
        });
        if mine {
            let _ = app.emit("containers:watch-ended", payload.clone());
        }
    };
    let Ok(mut child) = cmd.spawn() else {
        ended(&app);
        return;
    };
    if let Ok(mut slot) = pid.lock() {
        *slot = child.id();
    }
    let Some(stdout) = child.stdout.take() else {
        ended(&app);
        return;
    };
    let mut lines = BufReader::new(stdout).lines();
    // A burst — `compose up` is dozens of lines — becomes one reading, once it has gone quiet.
    let mut dirty = false;
    loop {
        let next = if dirty { tokio::time::timeout(SETTLE, lines.next_line()).await } else { Ok(lines.next_line().await) };
        match next {
            Ok(Ok(Some(line))) => dirty |= changes_a_list(&line),
            // The stream closed: the engine stopped, or its tool was never able to follow it.
            Ok(Ok(None)) | Ok(Err(_)) => break,
            Err(_) => {
                dirty = false;
                let _ = app.emit("containers:changed", payload.clone());
            }
        }
    }
    if dirty {
        let _ = app.emit("containers:changed", payload.clone());
    }
    ended(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_health_check_running_is_not_a_change() {
        // Docker's shape, with the action spelled out after a colon.
        assert!(!changes_a_list(r#"{"status":"exec_create: /bin/sh -c pg_isready","id":"abc","Type":"container","Action":"exec_create: /bin/sh -c pg_isready"}"#));
        assert!(!changes_a_list(r#"{"Type":"container","Action":"exec_die","Actor":{"ID":"abc"}}"#));
        // Podman's.
        assert!(!changes_a_list(r#"{"Name":"db","Status":"exec_died","Type":"container"}"#));
        assert!(!changes_a_list("   "));
    }

    #[test]
    fn what_a_list_shows_is_a_change() {
        assert!(changes_a_list(r#"{"Type":"container","Action":"start","Actor":{"ID":"abc"}}"#));
        assert!(changes_a_list(r#"{"Type":"container","Action":"health_status: healthy"}"#));
        assert!(changes_a_list(r#"{"Type":"image","Action":"pull"}"#));
        assert!(changes_a_list(r#"{"Name":"db","Status":"died","Type":"container"}"#));
        // Not JSON — an older tool, a warning on the stream: read the lists rather than miss it.
        assert!(changes_a_list("2026-01-01T00:00:00 container start abc"));
    }

    #[test]
    fn only_engines_with_a_stream_are_followed() {
        assert_eq!(events_args(EngineKind::Docker).unwrap()[0], "events");
        assert_eq!(events_args(EngineKind::Podman).unwrap().last().unwrap(), "json");
        assert!(events_args(EngineKind::Nerdctl).is_some());
        assert!(events_args(EngineKind::Ctr).is_none());
    }
}
