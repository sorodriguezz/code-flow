//! Starting `duckdb` for one run and reading it line by line.
//!
//! A run is a process of its own: nothing stays loaded between queries, a query that goes wrong
//! takes nothing else with it, and stopping one is killing it. The shell prints rows as it
//! produces them, so reading stops — and the process with it — at the row limit, without the
//! result ever being held whole on either side.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio_util::sync::CancellationToken;

use super::output::Flow;

/// Errors the window words itself — see `sql::refusal` for the shape.
pub const CANCELLED: &str = "datafiles:cancelled\nThe run was stopped.";
pub const TIMED_OUT: &str = "datafiles:timeout\nThe run took too long and was stopped.";

/// The most of stderr that is kept: an error is a few lines, and a run that prints one per row
/// should not fill memory with them.
const MAX_STDERR: usize = 64 * 1024;

/// How a run ended, when it was neither stopped nor timed out.
#[derive(Debug)]
pub struct Finished {
    pub stderr: String,
    /// The process ran to its end and said it succeeded. `false` too when reading stopped early,
    /// which is not a failure — see `stopped`.
    pub success: bool,
    /// Reading was stopped on purpose (`Flow::Stop`) and the process was ended.
    pub stopped: bool,
}

/// The runs in flight, by the id the window gave them, so one can be stopped.
static RUNS: LazyLock<Mutex<HashMap<String, CancellationToken>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// A run's place in [`RUNS`], given up when it ends however it ends.
pub struct Registered {
    id: String,
    pub cancel: CancellationToken,
}

impl Drop for Registered {
    fn drop(&mut self) {
        if let Ok(mut runs) = RUNS.lock() {
            runs.remove(&self.id);
        }
    }
}

pub fn register(run_id: &str) -> Registered {
    let cancel = CancellationToken::new();
    if let Ok(mut runs) = RUNS.lock() {
        runs.insert(run_id.to_string(), cancel.clone());
    }
    Registered { id: run_id.to_string(), cancel }
}

/// Stops a run. An id that is not running is fine: a stop legitimately races the run's end.
pub fn cancel(run_id: &str) {
    if let Ok(runs) = RUNS.lock() {
        if let Some(token) = runs.get(run_id) {
            token.cancel();
        }
    }
}

/// Where runs are started from, and the empty file they are told to read instead of the user's
/// `~/.duckdbrc`. In the temp folder: a run that spills to disk does it in `.tmp` beside it.
pub fn work_dir() -> Result<(PathBuf, PathBuf), String> {
    let dir = std::env::temp_dir().join("codeflow-duckdb");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't create {}: {e}", dir.display()))?;
    let init = dir.join("init.sql");
    if !init.is_file() {
        std::fs::write(&init, "").map_err(|e| format!("Couldn't write {}: {e}", init.display()))?;
    }
    Ok((dir, init))
}

/// How many threads a run may use: all but one, so the window stays quick while a large file is
/// being read. `0` leaves DuckDB's own choice.
pub fn threads() -> usize {
    match std::thread::available_parallelism().map(usize::from).unwrap_or(0) {
        0..=2 => 0,
        cores => cores - 1,
    }
}

/// Runs `engine` with `args` and hands each line of its output to `on_line`.
pub async fn lines(
    engine: &Path,
    args: &[String],
    cancel: &CancellationToken,
    timeout: Duration,
    mut on_line: impl FnMut(&str) -> Flow,
) -> Result<Finished, String> {
    let (dir, _) = work_dir()?;
    let mut command = crate::proc::command(engine);
    command
        .args(args)
        .current_dir(&dir)
        // 2.0 answers in another format when it finds an agent's environment (the app may have
        // been started from one); older releases do not know the variable.
        .env("DUCKDB_AGENT_MODE", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("Couldn't start {}: {e}", engine.display()))?;
    let stdout = child.stdout.take().ok_or("duckdb started without an output to read")?;
    let stderr = child.stderr.take().ok_or("duckdb started without an error output to read")?;
    let errors = tokio::spawn(async move {
        let mut stderr = stderr;
        let mut text = Vec::new();
        let mut chunk = [0u8; 8192];
        // Read to the end even past what is kept: a pipe nobody reads fills, and the process
        // writing to it stops for good.
        while let Ok(n) = stderr.read(&mut chunk).await {
            if n == 0 {
                break;
            }
            let room = MAX_STDERR.saturating_sub(text.len());
            text.extend_from_slice(&chunk[..n.min(room)]);
        }
        String::from_utf8_lossy(&text).into_owned()
    });

    let deadline = tokio::time::sleep(timeout);
    tokio::pin!(deadline);
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    let mut stopped = false;
    loop {
        line.clear();
        let read = tokio::select! {
            biased;
            () = cancel.cancelled() => {
                let _ = child.kill().await;
                return Err(CANCELLED.to_string());
            }
            () = &mut deadline => {
                let _ = child.kill().await;
                return Err(TIMED_OUT.to_string());
            }
            read = reader.read_until(b'\n', &mut line) => read,
        };
        match read {
            Ok(0) => break,
            Ok(_) => {
                if on_line(&String::from_utf8_lossy(&line)) == Flow::Stop {
                    stopped = true;
                    break;
                }
            }
            Err(e) => return Err(format!("Couldn't read what duckdb printed: {e}")),
        }
    }
    if stopped {
        let _ = child.kill().await;
        errors.abort();
        return Ok(Finished { stderr: String::new(), success: false, stopped: true });
    }
    // Output has ended; the process is about to. Still under the stop and the clock: a statement
    // that prints nothing (an export) spends its whole life here.
    let status = tokio::select! {
        biased;
        () = cancel.cancelled() => {
            let _ = child.kill().await;
            return Err(CANCELLED.to_string());
        }
        () = &mut deadline => {
            let _ = child.kill().await;
            return Err(TIMED_OUT.to_string());
        }
        status = child.wait() => status.map_err(|e| format!("duckdb ended unexpectedly: {e}"))?,
    };
    let stderr = errors.await.unwrap_or_default();
    Ok(Finished { stderr, success: status.success(), stopped: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_is_registered_while_it_lasts_and_stopping_reaches_it() {
        let run = register("run-1");
        assert!(!run.cancel.is_cancelled());
        cancel("run-1");
        assert!(run.cancel.is_cancelled());
        drop(run);
        // Gone with the run: a late stop finds nothing, and says nothing.
        cancel("run-1");
        assert!(RUNS.lock().unwrap().get("run-1").is_none());
    }

    #[test]
    fn the_work_folder_holds_an_empty_init_file() {
        let (dir, init) = work_dir().unwrap();
        assert!(dir.is_dir());
        assert_eq!(std::fs::read_to_string(init).unwrap(), "");
    }
}
