//! The scheduled backup, and the one taken on the way out.
//!
//! Two things make this cheap enough to leave switched on:
//!
//! - **It is time-driven, not change-driven.** The panel it replaces rewrote the file ten seconds
//!   after any edit, which on a renamed request meant one full export per keystroke. This looks at
//!   the clock instead, so a busy hour costs the same as an idle one.
//! - **An unchanged configuration costs a hash.** Rows are read under the database lock and
//!   repository files are read afterwards; if the digest matches, nothing is encrypted, written or
//!   uploaded. Argon2 is deliberately expensive, and skipping it is most of the saving.
//!
//! The lock is never held while reading repository files, sealing or uploading.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager};

use crate::db::Db;

use super::{destination, BackupContents, BackupSettings};

/// How often the scheduler wakes to look at the clock. Not the backup interval — that is the
/// user's, and is measured in tens of minutes; this is just the resolution it is honoured at.
const TICK: Duration = Duration::from_secs(60);

/// A backup on the way out has to finish before the process does, but it must not be able to hold
/// a quit open. Local writes take milliseconds; the bound exists for the Drive upload and for the
/// synchronous steps a timer cannot interrupt — the database lock, the keychain, the key derivation.
/// A backup cut short loses nothing: the local file is written to a temporary name and renamed, and
/// the next scheduled run catches up.
const EXIT_BUDGET: Duration = Duration::from_secs(10);

/// The outcome of one run. `wrote = false` with no error is the good, common case: nothing had
/// changed, so nothing needed writing.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutcome {
    pub wrote: bool,
    /// The file's path, or its name in Drive.
    pub path: String,
    pub at: String,
    pub contents: BackupContents,
    /// Set when the run was skipped rather than performed: `unchanged`, `disabled`,
    /// `no-destination`, `no-password`, `busy`.
    pub skipped: String,
}

fn skipped(reason: &str) -> RunOutcome {
    RunOutcome { skipped: reason.to_string(), ..Default::default() }
}

/// Whether a run is in flight, from either the ticker or the button.
///
/// One at a time, and for two reasons. The cheap one is correctness: both paths finish by writing
/// `last_backup_at` and `last_hash` into the same settings blob, so two overlapping runs mean the
/// slower one's digest lands last and describes a file the faster one has already replaced. The
/// expensive one is Argon2 — deliberately costly, and paying for it twice at once to produce two
/// copies of the same payload is the worst moment this app can pick to be busy.
///
/// It is also what the panel reads. A backup started by the scheduler while settings are open used
/// to be invisible: the button stayed pressable, the timestamp stayed stale, and the only sign
/// anything had happened was the next time the section was reopened.
static RUNNING: AtomicBool = AtomicBool::new(false);

pub fn is_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}

/// The event the panel follows. Emitted `true` when a run takes the flag and `false` when it lets
/// it go, whichever way the run ended — so the frontend can go and re-read what it wrote.
pub const RUNNING_EVENT: &str = "backup:running";

/// Held for the length of a run. A guard rather than a pair of calls because the run has a dozen
/// `?` in it, and every one of them is a way to leave the flag stuck at `true` for the lifetime of
/// the process — which would be a button that never comes back.
pub struct RunGuard(AppHandle);

impl Drop for RunGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
        let _ = self.0.emit(RUNNING_EVENT, false);
    }
}

/// Shared by scheduled runs and manual file exports, including their repository reads.
pub fn begin(app: &AppHandle) -> Option<RunGuard> {
    if RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return None;
    }
    let _ = app.emit(RUNNING_EVENT, true);
    Some(RunGuard(app.clone()))
}

/// Whether a destination is configured well enough to write to — what greys out the switch.
///
/// Each target is asked only about the piece it actually uses: a folder for the two that write to
/// one, and a client id for the two that sign in. Checking the wrong one is how a destination ends
/// up looking ready and failing on the first run.
pub fn destination_ready(
    settings: &BackupSettings,
    drive_client_id: &str,
    onedrive_client_id: &str,
) -> bool {
    match settings.target.as_str() {
        "gdrive" => !drive_client_id.trim().is_empty(),
        "onedrive" => !onedrive_client_id.trim().is_empty(),
        _ => !settings.folder.trim().is_empty(),
    }
}

/// Runs a backup to the configured destination.
///
/// `force` is the "Back up now" button: it writes even when nothing changed, because a user who
/// pressed a button and was told "nothing to do" has no way to tell that from a failure.
pub async fn run(app: &AppHandle, force: bool) -> Result<RunOutcome, String> {
    // Compare-and-swap rather than a read then a write: the ticker and the button are on different
    // tasks, and two of them reading "not running" before either had written it is exactly the race
    // this is here to lose.
    let Some(_guard) = begin(app) else { return Ok(skipped("busy")); };

    let version = app.package_info().version.to_string();
    let started = std::time::Instant::now();

    // ---- under the lock: the settings, and nothing that takes time ----
    stage(Stage::Rows);
    let (mut settings, drive, onedrive, last_glance, database) = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let settings = super::load_settings(&conn);
        let drive = super::load_drive(&conn);
        let onedrive = super::load_onedrive(&conn);
        if !force && !settings.enabled {
            return Ok(skipped("disabled"));
        }
        if !destination_ready(&settings, &drive.client_id, &onedrive.client_id) {
            return Ok(skipped("no-destination"));
        }
        let last_glance = super::last_glance(&conn, &settings.last_hash);
        (settings, drive, onedrive, last_glance, conn.path().map(str::to_string))
    };
    let Some(passphrase) = super::passphrase()? else {
        return Ok(skipped("no-password"));
    };

    // ---- the rows and credentials: read through a connection of the run's own ----
    // Every table and every keychain entry were read with the app's one connection held, which
    // kept every other command waiting a quarter to a third of a second each half hour.
    let snapshot = match reader(database.as_deref()) {
        Some(conn) => super::collect_snapshot(&conn)?,
        None => {
            let db = app.state::<Db>();
            let conn = db.0.lock().map_err(|e| e.to_string())?;
            super::collect_snapshot(&conn)?
        }
    };
    let rows_ms = started.elapsed().as_millis();

    // ---- nothing changed? Known by looking at the folders, without packing them ----
    stage(Stage::Looking);
    let glance = super::glance(&snapshot)?;
    if !force && !last_glance.is_empty() && glance.digest == last_glance {
        return Ok(skipped("unchanged"));
    }
    let looking_ms = started.elapsed().as_millis() - rows_ms;

    stage(Stage::Packing);
    let packing = std::time::Instant::now();
    let payload = super::build_payload_with(snapshot, Some(&glance.prints))?;
    let packing_ms = packing.elapsed().as_millis();

    if !force && payload.hash == settings.last_hash {
        // Looked different and packs the same — a file touched, a timestamp: remembered, so the
        // next run stops at the glance.
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        super::save_glance(&conn, &glance.digest, &settings.last_hash)?;
        return Ok(skipped("unchanged"));
    }

    let hash = payload.hash.clone();
    let reused = payload.reused;
    stage(Stage::Sealing);
    let sealing = std::time::Instant::now();
    let (sealed, contents) = super::seal_payload(payload, &passphrase, &version)?;
    let sealing_ms = sealing.elapsed().as_millis();

    // ---- outside the lock: encrypt-and-send ----
    stage(Stage::Writing);
    let writing = std::time::Instant::now();
    let at = chrono::Utc::now().to_rfc3339();
    let written = match settings.target.as_str() {
        "gdrive" => {
            let name = destination::current_file_name();
            // No id yet means either the first upload from this install or a second machine that
            // has just connected: ask Drive before creating anything, or each machine ends up
            // maintaining a backup of its own.
            let existing = match settings.drive_file_id.trim() {
                "" => crate::gdrive::find_file(drive.client_id.clone(), name.clone()).await?,
                id => Some(id.to_string()),
            };
            let id = crate::gdrive::upload_bytes(
                drive.client_id.clone(),
                existing,
                name.clone(),
                "application/octet-stream",
                sealed,
            )
            .await?;
            settings.drive_file_id = id;
            name
        }
        // No lookup step and no id to remember: the app folder is addressed by path, so the name
        // alone already means "the backup", on this machine and on the next one.
        "onedrive" => {
            let name = destination::current_file_name();
            crate::onedrive::upload_bytes(onedrive.client_id.clone(), name.clone(), sealed).await?;
            name
        }
        _ => {
            let folder = std::path::PathBuf::from(&settings.folder);
            destination::write_into_folder(&folder, &sealed, settings.keep_copies as usize)?
                .to_string_lossy()
                .into_owned()
        }
    };

    settings.last_backup_at = at.clone();
    settings.last_backup_path = written.clone();
    settings.last_error = String::new();
    settings.last_hash = hash;
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        super::save_settings(&conn, &settings)?;
        super::save_glance(&conn, &glance.digest, &settings.last_hash)?;
    }
    // One line per backup written, with where the time went: a backup that takes minutes, or a
    // closing one that does not fit its budget, is then read off the log instead of guessed at.
    crate::applog::info(&format!(
        "backup: wrote {:.1} MB in {} ms (rows {rows_ms} ms, looking at folders {looking_ms} ms, repositories {packing_ms} ms with {reused} of {} reused, sealing {sealing_ms} ms, writing {} ms)",
        contents.bytes as f64 / 1_000_000.0,
        started.elapsed().as_millis(),
        contents.repositories,
        writing.elapsed().as_millis(),
    ));

    Ok(RunOutcome { wrote: true, path: written, at, contents, skipped: String::new() })
}

/// What a run is doing, for the closing backup to say where it was when its time ran out.
#[derive(Clone, Copy)]
enum Stage {
    Rows,
    Looking,
    Packing,
    Sealing,
    Writing,
}

static STAGE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

fn stage(now: Stage) {
    STAGE.store(now as u8, Ordering::Relaxed);
}

fn stage_name() -> &'static str {
    match STAGE.load(Ordering::Relaxed) {
        0 => "reading the database",
        1 => "looking at the repository folders",
        2 => "packing the repository folders",
        3 => "sealing the file",
        _ => "writing to the destination",
    }
}

/// A read-only connection to the database file the app has open, for a run to read every table
/// without holding the app's own connection. The database is in WAL mode, so a reader waits for no
/// writer and makes none wait; `snapshot::export` reads the tables in one transaction, which keeps
/// them consistent with each other as holding the app's connection did. `None` for a database with
/// no file (a test's), or one that will not open twice: the caller then reads under the lock, as
/// before.
fn reader(path: Option<&str>) -> Option<rusqlite::Connection> {
    let path = path.filter(|path| !path.is_empty() && *path != ":memory:")?;
    let conn = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX).ok()?;
    conn.busy_timeout(Duration::from_secs(5)).ok()?;
    // A database that cannot be read this way says so here, not halfway through the export.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |row| row.get::<_, i64>(0)).ok()?;
    Some(conn)
}

/// The scheduled backup failed with an error it had not failed with before — the frontend files one
/// warning per distinct cause (`backupFailing`), not one every half hour for the same offline folder.
pub const FAILING_EVENT: &str = "backup:failing";
/// A scheduled backup was written after one or more that failed: the warning has run its course.
pub const RECOVERED_EVENT: &str = "backup:recovered";

/// Records a failed automatic run so it is visible in settings rather than only in a toast that
/// nobody was there to see. Answers whether it is a new cause — not the one already recorded.
fn remember_error(app: &AppHandle, message: &str) -> bool {
    let db = app.state::<Db>();
    let Ok(conn) = db.0.lock() else { return false };
    let mut settings = super::load_settings(&conn);
    let new_cause = settings.last_error != message;
    settings.last_error = message.to_string();
    let _ = super::save_settings(&conn, &settings);
    new_cause
}

/// The error the last automatic run left, or empty.
fn last_error(app: &AppHandle) -> String {
    let Some(db) = app.try_state::<Db>() else { return String::new() };
    let Ok(conn) = db.0.lock() else { return String::new() };
    super::load_settings(&conn).last_error
}

/// Whether enough time has passed since the last successful run.
fn due(settings: &BackupSettings) -> bool {
    if !settings.enabled {
        return false;
    }
    if settings.last_backup_at.is_empty() {
        return true;
    }
    let Ok(last) = chrono::DateTime::parse_from_rfc3339(&settings.last_backup_at) else {
        // An unparseable timestamp means the setting was hand-edited or written by a build that
        // spelled it differently; backing up now is the safe reading of "we don't know".
        return true;
    };
    let minutes = settings.interval_minutes.max(1) as i64;
    chrono::Utc::now().signed_duration_since(last.with_timezone(&chrono::Utc))
        >= chrono::Duration::minutes(minutes)
}

/// Starts the ticker. Idempotent in practice — called once from `setup`.
pub fn spawn(app: AppHandle) {
    // One-off, at startup: persist the Drive client under the backup's own key before anything can
    // rewrite the `api_settings` blob it was read out of. `load_drive` falls back to that blob, but
    // the fallback only survives until the API settings are next saved — by which point the user
    // would have silently lost a client id they created a Google Cloud project for.
    if let Some(db) = app.try_state::<Db>() {
        if let Ok(conn) = db.0.lock() {
            let drive = super::load_drive(&conn);
            if !drive.client_id.trim().is_empty() {
                let _ = super::save_drive(&conn, &drive);
            }
        }
    }

    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(TICK).await;
            let is_due = {
                let Some(db) = app.try_state::<Db>() else { continue };
                let Ok(conn) = db.0.lock() else { continue };
                due(&super::load_settings(&conn))
            };
            if !is_due {
                continue;
            }
            // A failed scheduled backup is not a toast every half hour because a synced folder went
            // offline: `last_error` in settings records it, and the frontend is told once per
            // distinct cause (a warning in the notification centre) and once when it recovers.
            let failing_before = !last_error(&app).is_empty();
            match run(&app, false).await {
                Err(message) => {
                    if remember_error(&app, &message) {
                        let _ = app.emit(FAILING_EVENT, serde_json::json!({ "error": message }));
                    }
                }
                Ok(outcome) if outcome.wrote && failing_before => {
                    let _ = app.emit(RECOVERED_EVENT, serde_json::json!({ "path": outcome.path }));
                }
                Ok(_) => {}
            }
        }
    });
}

/// The backup taken as the app quits, from the three places that actually terminate the process.
///
/// Synchronous by necessity — the tray and menu handlers that call it are — and bounded, so a
/// destination that has stopped answering delays the quit by seconds rather than preventing it.
pub fn flush_on_exit(app: &AppHandle) {
    let wanted = {
        let Some(db) = app.try_state::<Db>() else { return };
        let Ok(conn) = db.0.lock() else { return };
        let settings = super::load_settings(&conn);
        settings.enabled && settings.on_exit
    };
    if !wanted {
        return;
    }
    // On a thread of its own, waited for with a deadline: `tokio::time::timeout` only fires at an
    // await, and the slow parts of `run` are not awaits — a quit waited 25 s on a 20 s budget.
    let app = app.clone();
    let (done, finished) = std::sync::mpsc::channel();
    let started = std::time::Instant::now();
    let spawned = std::thread::Builder::new().name("backup-on-exit".into()).spawn(move || {
        let _ = tauri::async_runtime::block_on(run(&app, false));
        let _ = done.send(());
    });
    if spawned.is_ok() && finished.recv_timeout(EXIT_BUDGET).is_err() {
        crate::applog::warn(&format!("backup: the closing backup did not finish in {} ms (it was {}); quitting without it", started.elapsed().as_millis(), stage_name()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minutes_ago: i64) -> String {
        (chrono::Utc::now() - chrono::Duration::minutes(minutes_ago)).to_rfc3339()
    }

    /// The run's own reader sees what the app's connection wrote, and the app's connection keeps
    /// writing while the reader is in the middle of its read — neither waits for the other.
    #[test]
    fn the_reader_reads_beside_the_apps_connection_without_holding_it() {
        let dir = std::env::temp_dir().join(format!("cf-backup-reader-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("app.db");
        let app = rusqlite::Connection::open(&path).unwrap();
        app.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE notes (title TEXT); INSERT INTO notes VALUES ('one');").unwrap();

        let reader = reader(app.path()).expect("a file database opens twice");
        let count = |conn: &rusqlite::Connection| conn.query_row("SELECT count(*) FROM notes", [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count(&reader), 1);
        // The app writes while the reader is in the middle of a read of its own: it does not
        // wait, and the reader keeps the picture that read started with.
        let read = reader.unchecked_transaction().unwrap();
        assert_eq!(count(&read), 1);
        app.execute("INSERT INTO notes VALUES ('two')", []).unwrap();
        assert_eq!(count(&app), 2);
        assert_eq!(count(&read), 1);
        drop(read);
        assert_eq!(count(&reader), 2);
        assert!(reader.execute("INSERT INTO notes VALUES ('three')", []).is_err(), "the reader must not write");

        // A database with no file is read under the lock, as before.
        assert!(super::reader(None).is_none());
        assert!(super::reader(Some("")).is_none());
        drop((reader, app));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_disabled_backup_is_never_due() {
        let settings = BackupSettings { enabled: false, ..Default::default() };
        assert!(!due(&settings));
    }

    #[test]
    fn the_first_run_is_due_immediately() {
        let settings = BackupSettings { enabled: true, ..Default::default() };
        assert!(due(&settings));
    }

    #[test]
    fn the_interval_is_honoured() {
        let recent = BackupSettings {
            enabled: true,
            interval_minutes: 30,
            last_backup_at: at(5),
            ..Default::default()
        };
        assert!(!due(&recent));

        let stale = BackupSettings { last_backup_at: at(31), ..recent.clone() };
        assert!(due(&stale));
    }

    /// A timestamp nothing can parse must not wedge the scheduler into never running again.
    #[test]
    fn an_unreadable_timestamp_means_back_up_now() {
        let settings = BackupSettings {
            enabled: true,
            last_backup_at: "last tuesday".into(),
            ..Default::default()
        };
        assert!(due(&settings));
    }

    #[test]
    fn a_destination_needs_the_piece_its_target_actually_uses() {
        const GOOGLE: &str = "1234.apps.googleusercontent.com";
        const ENTRA: &str = "8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8";

        let folder = BackupSettings { target: "folder".into(), folder: "D:/b".into(), ..Default::default() };
        assert!(destination_ready(&folder, "", ""));

        let no_folder = BackupSettings { target: "icloud".into(), folder: String::new(), ..Default::default() };
        assert!(!destination_ready(&no_folder, GOOGLE, ENTRA));

        let drive = BackupSettings { target: "gdrive".into(), folder: String::new(), ..Default::default() };
        assert!(!destination_ready(&drive, "", ""));
        assert!(destination_ready(&drive, GOOGLE, ""));

        let onedrive = BackupSettings { target: "onedrive".into(), folder: String::new(), ..Default::default() };
        assert!(!destination_ready(&onedrive, "", ""));
        assert!(destination_ready(&onedrive, "", ENTRA));
        // Neither cloud may be satisfied by the other one's credential.
        assert!(!destination_ready(&onedrive, GOOGLE, ""));
        assert!(!destination_ready(&drive, "", ENTRA));
    }
}
