//! «!» in the assistant's chats: one shell command run in a repository's folder, its output streamed
//! to the composer while it runs and handed back whole when it ends, for the chat to attach to the
//! next question. Also what `/diff`, `/status`, `/test` and `/run` run, and what a `/goal` with a
//! condition checks after each turn.
//!
//! The user typed it, so nothing here asks again — but what goes back is what a model will read, so
//! credentials in it are masked (`secret_scan::redact`) before it leaves this file.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncReadExt;

/// A command left running this long is stopped: «!» is for things that end. A server belongs in `&`.
const TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// What is kept of the output, from the end — where a build or a test runner says what went wrong.
const MAX_OUTPUT: usize = 200_000;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OutputChunk {
    run_id: String,
    chunk: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatShellResult {
    /// `None` when it was stopped (by the user or the timeout) or killed by a signal.
    pub code: Option<i32>,
    pub output: String,
    pub millis: u64,
    pub stopped: bool,
    /// How many credentials were masked in `output`.
    pub redacted: usize,
}

fn stoppers() -> &'static Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>> {
    static MAP: OnceLock<Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Through the platform's shell, as a terminal would run it: `sh -c` (with the user's `PATH`) here,
/// PowerShell on Windows.
fn shell(command: &str) -> tokio::process::Command {
    #[cfg(windows)]
    {
        let mut cmd = crate::proc::command("powershell.exe");
        cmd.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command]);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = crate::proc::command("/bin/sh");
        cmd.arg("-c").arg(command);
        cmd
    }
}

/// The end of `text`, at most `max` bytes, cut on a character boundary.
fn tail(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut cut = text.len() - max;
    while !text.is_char_boundary(cut) {
        cut += 1;
    }
    format!("…\n{}", &text[cut..])
}

/// Colour and cursor escapes out: the output is read by a model and shown as plain text.
fn plain(text: &str) -> String {
    static ANSI: OnceLock<regex::Regex> = OnceLock::new();
    let re = ANSI.get_or_init(|| regex::Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\r(?:\n)?").unwrap());
    re.replace_all(text, |caps: &regex::Captures| if caps[0].ends_with('\n') { "\n".to_string() } else { String::new() })
        .into_owned()
}

async fn pump(mut reader: impl tokio::io::AsyncRead + Unpin, sink: Arc<Mutex<String>>, app: AppHandle, run_id: String) {
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let chunk = plain(&String::from_utf8_lossy(&buf[..n]));
                if let Ok(mut all) = sink.lock() {
                    all.push_str(&chunk);
                    if all.len() > MAX_OUTPUT * 2 {
                        let kept = tail(&all, MAX_OUTPUT);
                        *all = kept;
                    }
                }
                let (masked, _) = crate::secret_scan::redact(&chunk);
                let _ = app.emit("chat-shell:output", OutputChunk { run_id: run_id.clone(), chunk: masked });
            }
        }
    }
}

/// Runs `command` in `repo_path` to the end. Output is streamed as `chat-shell:output` events
/// (`runId`, `chunk`) while it runs; `chat_shell_stop` with the same `run_id` ends it early.
#[tauri::command]
pub async fn chat_shell_run(app: AppHandle, run_id: String, repo_path: String, command: String) -> Result<ChatShellResult, String> {
    let dir = std::path::Path::new(&repo_path);
    if !dir.is_dir() {
        return Err(format!("{repo_path}: no es una carpeta"));
    }
    let path = tokio::task::spawn_blocking(crate::shell_env::fresh_path).await.ok().flatten();
    let mut cmd = shell(&command);
    cmd.current_dir(dir)
        // No terminal to answer a prompt: a command that asks for input gets end-of-file and says so.
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .env("TERM", "dumb")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        .kill_on_drop(true);
    crate::proc::own_process_group(&mut cmd);
    if let Some(path) = path {
        cmd.env("PATH", path);
    }
    let started = Instant::now();
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let sink = Arc::new(Mutex::new(String::new()));
    let out = child.stdout.take().map(|r| tokio::spawn(pump(r, sink.clone(), app.clone(), run_id.clone())));
    let err = child.stderr.take().map(|r| tokio::spawn(pump(r, sink.clone(), app.clone(), run_id.clone())));
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
    if let Ok(mut map) = stoppers().lock() {
        map.insert(run_id.clone(), stop_tx);
    }
    let mut stopped = false;
    let code = tokio::select! {
        status = child.wait() => status.ok().and_then(|s| s.code()),
        _ = stop_rx => { stopped = true; crate::ai_runs::kill_tree(&mut child).await; None }
        _ = tokio::time::sleep(TIMEOUT) => { stopped = true; crate::ai_runs::kill_tree(&mut child).await; None }
    };
    if let Ok(mut map) = stoppers().lock() {
        map.remove(&run_id);
    }
    // The pipes close once every process holding them is gone; a grandchild that outlived a stop
    // is not waited for longer than this.
    for task in [out, err].into_iter().flatten() {
        let _ = tokio::time::timeout(Duration::from_secs(2), task).await;
    }
    let text = sink.lock().map(|all| tail(&all, MAX_OUTPUT)).unwrap_or_default();
    let (output, redacted) = crate::secret_scan::redact(&text);
    Ok(ChatShellResult { code, output, millis: started.elapsed().as_millis() as u64, stopped, redacted })
}

/// Stops the run `run_id`, with everything it started. Nothing when it already ended.
#[tauri::command]
pub fn chat_shell_stop(run_id: String) {
    if let Some(tx) = stoppers().lock().ok().and_then(|mut map| map.remove(&run_id)) {
        let _ = tx.send(());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_drops_colour_and_carriage_returns() {
        assert_eq!(plain("\x1b[31mFAIL\x1b[0m x\r\nok\rdone"), "FAIL x\nokdone");
    }

    #[test]
    fn tail_keeps_the_end() {
        assert_eq!(tail("abcdef", 3), "…\ndef");
        assert_eq!(tail("abc", 3), "abc");
    }
}
