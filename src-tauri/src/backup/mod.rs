//! The whole-install backup: one encrypted file that turns another computer into this one.
//!
//! What it is for, in the user's own words: import the file on a different machine and pick up
//! where the first one left off, including repositories and their Git history, without generated
//! dependencies or build caches. This moves the whole database and every stored credential:
//! configuration, authored content, history, conversations and agent work alike. The only fields
//! held back are the ones naming *this* computer — see [`snapshot`] for that list and its reasoning.
//!
//! Four modules, one job each:
//!
//! - [`snapshot`] — what travels, and how it is copied out of and back into SQLite.
//! - [`vault`] — the credentials, reconstructed from a store that cannot be listed.
//! - [`envelope`] — Argon2id + AES-256-GCM over the compressed whole, and the file's frame.
//! - [`destination`] — a folder, iCloud Drive, or the user's own Google Drive or OneDrive, plus
//!   rotation.
//!
//! All of it runs in Rust rather than in the webview. The payload is every credential the user has
//! in one buffer; handing that to JavaScript to be encrypted would mean a JSON round trip, a base64
//! copy and a second copy of every secret living in the renderer's heap, in exchange for nothing.
//! Sealed here it is one pass: read, compress, encrypt, write — a few hundred milliseconds for a
//! configuration of any realistic size, which is what makes a scheduled backup unnoticeable.

pub mod auto;
pub mod destination;
pub mod envelope;
pub mod repositories;
pub mod snapshot;
pub mod vault;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};

use crate::db::queries;
use crate::secrets;

use snapshot::{RestoreMode, RestoreSummary, Snapshot};

/// Where the schedule, the destination and the last run's outcome live. Machine-local, and
/// excluded from the backup itself — see `snapshot::MACHINE_LOCAL_SETTINGS`.
const SETTINGS_KEY: &str = "backup_settings";

/// The half of the Google Drive setup that *is* portable: the id of the user's own OAuth client,
/// and the account it was granted by. Its own key so it rides along in the backup while the
/// destination and schedule stay behind.
const DRIVE_KEY: &str = "backup_drive";

/// The same for OneDrive, and for the same reason: the Entra application id is a one-time setup in
/// the Azure portal, and a restored machine should not have to repeat it.
const ONEDRIVE_KEY: &str = "backup_onedrive";

/// Below this a passphrase isn't protecting anything an offline attack couldn't walk through, and
/// this file is meant to sit in someone's cloud storage.
pub const MIN_PASSPHRASE_LENGTH: usize = 8;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BackupSettings {
    /// Whether the scheduled backup runs at all.
    pub enabled: bool,
    /// `folder` | `icloud` | `gdrive` | `onedrive`.
    pub target: String,
    /// The destination directory for `folder` and `icloud`. Empty means "not chosen yet", which is
    /// the only reason `enabled` can't be turned on.
    pub folder: String,
    /// How often the scheduler considers writing. Not how often it *writes* — an unchanged
    /// configuration is skipped, see [`run`].
    pub interval_minutes: u32,
    /// Also back up when the app is quit, so the last session's work is never the one missing.
    pub on_exit: bool,
    /// Dated copies kept beside the current file. The backup you need is often not the newest one.
    pub keep_copies: u32,
    /// The Drive file being kept up to date. Learned on the first upload, or found on a second
    /// machine — and machine-local, because it names a file this install has permission to write.
    ///
    /// Google Drive only. OneDrive has no counterpart because its app folder is addressed by path:
    /// the same file name resolves to the same file on every machine, so there is no id to learn.
    pub drive_file_id: String,
    pub last_backup_at: String,
    pub last_backup_path: String,
    /// The last failure, kept so an automatic backup that has been quietly failing for a week is
    /// visible in settings rather than only in a toast nobody was there to see.
    pub last_error: String,
    /// What goes into the file. A preference, so it travels with the backup like the schedule does.
    pub include: snapshot::Selection,
    /// Digest of the last payload written. What makes a scheduled run cost nothing when nothing
    /// changed — no encryption, no write, no upload.
    pub last_hash: String,
    /// Whether the step-by-step setup has been finished. What settings shows the summary instead of
    /// the wizard, and the reason it is stored rather than worked out from the other fields:
    /// [`load_settings`] fills in a default folder, so "has somewhere to write" is already true on
    /// an install that has never been asked anything.
    pub setup_done: bool,
}

impl Default for BackupSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            target: "folder".into(),
            folder: String::new(),
            // Half-hourly: often enough that losing work means losing minutes, rare enough that the
            // scheduled run is never something the user notices happening.
            interval_minutes: 30,
            on_exit: true,
            keep_copies: 5,
            drive_file_id: String::new(),
            last_backup_at: String::new(),
            last_backup_path: String::new(),
            last_error: String::new(),
            include: snapshot::Selection::default(),
            last_hash: String::new(),
            setup_done: false,
        }
    }
}

/// Forgets the scheduled backup: the schedule stops, both cloud destinations are signed out and
/// forgotten, and the step-by-step setup asks again from the top.
///
/// What survives is deliberate, and it is the two ends of the thing. The **files already written**
/// are untouched — this stops writing new ones, it does not delete anything, and a reset that took
/// the backups with it would be the opposite of a backup feature. `include` survives too: it
/// belongs to "What to include", which is a different question in a different tab.
///
/// Everything in between goes, connections included. Leaving a live Google or Microsoft grant
/// behind after the user asked to forget the setup means this app still holds a token to their
/// drive for a backup it is no longer taking — which is not a convenience, it is a credential
/// nobody remembers granting.
///
/// What is revoked is *this app's* access and nothing else: the refresh token it was issued, and
/// the registration it used to ask for one. The machine's own Google Drive or OneDrive sign-in —
/// the desktop client, the browser session, the system account — is not ours to touch and is not
/// touched.
///
/// The settings are written first: a credential store that refuses is worth reporting, but it must
/// not be what leaves the schedule running.
pub fn reset_auto(conn: &Connection) -> Result<(), String> {
    let include = load_settings(conn).include;
    save_settings(conn, &BackupSettings { include, ..Default::default() })?;
    save_drive(conn, &DriveSettings::default())?;
    save_onedrive(conn, &OneDriveSettings::default())?;

    crate::gdrive::disconnect()?;
    secrets::delete_secret(&secrets::gdrive_client_secret_key())?;
    crate::onedrive::disconnect()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DriveSettings {
    pub client_id: String,
    pub account: String,
}

/// The portable half of the OneDrive setup. Same shape as [`DriveSettings`], one field short of it
/// in spirit: an Entra public client has no secret, so this really is the whole configuration.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct OneDriveSettings {
    /// The "Application (client) ID" from the app registration.
    pub client_id: String,
    pub account: String,
}

/// Whether a target writes into a directory on this machine.
///
/// `folder` and `icloud` do — iCloud Drive *is* a directory, which is the whole reason it needs no
/// credentials. `gdrive` and `onedrive` go over the network instead, and for them `folder` means
/// nothing and must not be the thing that decides whether a destination is usable.
pub fn writes_to_folder(target: &str) -> bool {
    !matches!(target, "gdrive" | "onedrive")
}

fn read_json<T: Default + serde::de::DeserializeOwned>(conn: &Connection, key: &str) -> T {
    queries::get_setting(conn, key)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn write_json<T: Serialize>(conn: &Connection, key: &str, value: &T) -> Result<(), String> {
    let json = serde_json::to_string(value).map_err(|e| e.to_string())?;
    queries::set_setting(conn, key, &json).map_err(|e| e.to_string())
}

pub fn load_settings(conn: &Connection) -> BackupSettings {
    let mut settings: BackupSettings = read_json(conn, SETTINGS_KEY);
    // A destination has to have *some* answer before the first run, or "back up now" is a button
    // that reports success and leaves the file somewhere the user was never told about.
    if settings.folder.trim().is_empty() && writes_to_folder(&settings.target) {
        settings.folder = destination::default_folder().to_string_lossy().into_owned();
    }
    settings
}

pub fn save_settings(conn: &Connection, settings: &BackupSettings) -> Result<(), String> {
    write_json(conn, SETTINGS_KEY, settings)
}

/// The Drive client, carried forward from the API client's own backup settings the first time this
/// is read. The old panel stored it inside the `api_settings` blob; a user who had already set up
/// Drive there should not have to create a Google Cloud project a second time.
pub fn load_drive(conn: &Connection) -> DriveSettings {
    let drive: DriveSettings = read_json(conn, DRIVE_KEY);
    if !drive.client_id.trim().is_empty() {
        return drive;
    }
    let legacy: serde_json::Value = queries::get_setting(conn, "api_settings")
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(serde_json::Value::Null);
    let field = |name: &str| {
        legacy
            .get(name)
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    DriveSettings { client_id: field("driveClientId"), account: field("driveAccount") }
}

pub fn save_drive(conn: &Connection, drive: &DriveSettings) -> Result<(), String> {
    write_json(conn, DRIVE_KEY, drive)
}

/// The OneDrive client. No legacy fallback of its own — this destination never lived in the API
/// client's settings, so there is nothing to carry forward from.
pub fn load_onedrive(conn: &Connection) -> OneDriveSettings {
    read_json(conn, ONEDRIVE_KEY)
}

pub fn save_onedrive(conn: &Connection, onedrive: &OneDriveSettings) -> Result<(), String> {
    write_json(conn, ONEDRIVE_KEY, onedrive)
}

// ---------------------------------------------------------------------------
// The passphrase
// ---------------------------------------------------------------------------

/// The stored passphrase, migrating the API client's one across the first time it is asked for.
pub fn passphrase() -> Result<Option<String>, String> {
    if let Some(stored) = secrets::get_secret(&secrets::backup_passphrase_key())? {
        if !stored.is_empty() {
            return Ok(Some(stored));
        }
    }
    let Some(legacy) = secrets::get_secret(&secrets::api_backup_passphrase_key())? else {
        return Ok(None);
    };
    if legacy.is_empty() {
        return Ok(None);
    }
    // Copied, not moved: an install rolled back to the previous version would otherwise find its
    // API backups unreadable.
    secrets::set_secret(&secrets::backup_passphrase_key(), &legacy)?;
    Ok(Some(legacy))
}

pub fn set_passphrase(value: &str) -> Result<(), String> {
    if value.chars().count() < MIN_PASSPHRASE_LENGTH {
        return Err(format!(
            "the password must be at least {MIN_PASSPHRASE_LENGTH} characters"
        ));
    }
    secrets::set_secret(&secrets::backup_passphrase_key(), value)
}

pub fn clear_passphrase() -> Result<(), String> {
    secrets::delete_secret(&secrets::backup_passphrase_key())
}

// ---------------------------------------------------------------------------
// Building and opening
// ---------------------------------------------------------------------------

/// What went into a file, for the line the UI shows after writing one.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupContents {
    pub rows: i64,
    pub secrets: i64,
    pub tables: i64,
    pub repositories: usize,
    /// Projects whose folder was left out by choice — they restore as a pointer to clone again.
    pub skipped_repositories: usize,
    /// Size of the sealed file, so "1.2 MB in Drive" is answerable without stat-ing it.
    pub bytes: u64,
}

/// The payload before it is sealed, plus the digest that lets an unchanged configuration skip the
/// whole rest of the pipeline.
///
/// Database rows are collected first; reading repositories, digesting and sealing happen after
/// releasing the database lock.
pub struct Payload {
    pub bytes: Vec<u8>,
    pub hash: String,
    pub contents: BackupContents,
    /// How many repository folders came from the pack cache instead of being compressed again.
    pub reused: usize,
}

/// What a run looks like before any file is read: the rows and credentials it collected, and each
/// repository folder's fingerprint.
pub struct Glance {
    /// One digest of all of it. The same as the last run's means nothing changed.
    pub digest: String,
    /// The fingerprints it was taken from, for [`build_payload_with`] not to take them again.
    pub prints: repositories::Fingerprints,
}

/// The run's [`Glance`]. Cheap where [`build_payload`] is not: it reads no file contents but the
/// small ones Git keeps about a checkout, so a run that finds nothing changed ends here, without
/// packing, serialising and hashing hundreds of megabytes to learn the same.
pub fn glance(snapshot: &Snapshot) -> Result<Glance, String> {
    let prints = repositories::fingerprints(&snapshot.tables, &snapshot.selection)?;
    let mut hasher = Sha256::new();
    for part in [
        serde_json::to_vec(&snapshot.tables),
        serde_json::to_vec(&snapshot.secrets),
        serde_json::to_vec(&snapshot.selection),
        serde_json::to_vec(&prints),
    ] {
        let part = part.map_err(|e| e.to_string())?;
        hasher.update((part.len() as u64).to_le_bytes());
        hasher.update(&part);
    }
    Ok(Glance { digest: format!("{:x}", hasher.finalize()), prints })
}

/// The [`Glance::digest`] of the last backup written, kept beside the settings rather than in them:
/// the settings are saved whole by the window, which would drop a field it does not know. Never
/// exported (`snapshot::dump_table`).
pub(crate) const GLANCE_KEY: &str = "backup_last_glance";

/// The glance of the backup whose content hash is `last_hash`, or nothing. Tied to the hash so that
/// whatever makes the settings forget their last backup — a new destination clears `lastHash`,
/// because it is empty — makes the glance forgotten too.
pub fn last_glance(conn: &Connection, last_hash: &str) -> String {
    let kept: String = read_json(conn, GLANCE_KEY);
    match kept.split_once('|') {
        Some((digest, hash)) if !last_hash.is_empty() && hash == last_hash => digest.to_string(),
        _ => String::new(),
    }
}

pub fn save_glance(conn: &Connection, digest: &str, hash: &str) -> Result<(), String> {
    write_json(conn, GLANCE_KEY, &format!("{digest}|{hash}"))
}

/// Collects database rows and credentials from what the user chose to include.
///
/// The selection is read here rather than passed in, so the scheduled run and the manual export
/// cannot disagree about it: there is one persisted answer and both go through this function.
pub fn collect_snapshot(conn: &Connection) -> Result<Snapshot, String> {
    let selection = load_settings(conn).include;
    let tables = snapshot::export(conn, &selection).map_err(|e| e.to_string())?;
    // `?`, unlike the rest of this function's tolerance for a credential that would not read: a
    // collection that produced *nothing* is not a thin backup, it is a backup that will restore a
    // machine unable to authenticate anywhere — and it looks identical to an install that had no
    // credentials to begin with. Better to fail the run and say so.
    let secrets = if selection.credentials { vault::collect(conn)? } else { Vec::new() };
    Ok(Snapshot { tables, secrets, repositories: Vec::new(), skipped_repositories: Vec::new(), selection })
}

/// Reads repository files after the database lock has been released. Both manual and automatic
/// backups use the same collector and include repository changes in their unchanged-data digest.
/// Which folders go in is the persisted selection's call (`include.repositories` and its per-project
/// exclusions); the ones left out travel as a [`repositories::RepositoryRef`] instead.
pub fn build_payload(snapshot: Snapshot) -> Result<Payload, String> {
    build_payload_with(snapshot, None)
}

/// [`build_payload`], with the fingerprints a [`glance`] already took.
pub fn build_payload_with(mut snapshot: Snapshot, prints: Option<&repositories::Fingerprints>) -> Result<Payload, String> {
    let collected = repositories::collect_with(&snapshot.tables, &snapshot.selection, prints)?;
    let reused = collected.reused;
    snapshot.repositories = collected.archives;
    snapshot.skipped_repositories = collected.skipped;
    let contents = BackupContents {
        rows: snapshot.tables.iter().map(|t| t.rows.len() as i64).sum(),
        secrets: snapshot.secrets.len() as i64,
        tables: snapshot.tables.len() as i64,
        repositories: snapshot.repositories.len(),
        skipped_repositories: snapshot.skipped_repositories.len(),
        bytes: 0,
    };
    let bytes = serde_json::to_vec(&snapshot).map_err(|e| e.to_string())?;
    // Over the plaintext, not the file: two seals of identical data differ by design (fresh salt
    // and nonce every time), so hashing the file would make every run look like a change.
    let hash = format!("{:x}", Sha256::digest(&bytes));
    Ok(Payload { bytes, hash, contents, reused })
}

/// Seals an already-built payload. Split out so a caller holding the database lock can drop it
/// before paying for the key derivation.
pub fn seal_payload(
    payload: Payload,
    passphrase: &str,
    app_version: &str,
) -> Result<(Vec<u8>, BackupContents), String> {
    if passphrase.chars().count() < MIN_PASSPHRASE_LENGTH {
        return Err(format!(
            "the password must be at least {MIN_PASSPHRASE_LENGTH} characters"
        ));
    }
    let mut contents = payload.contents;
    let sealed = envelope::seal(payload.bytes, passphrase, app_version)?;
    contents.bytes = sealed.len() as u64;
    Ok((sealed, contents))
}

/// What a restore did, and what still needs a human afterwards.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub rows: i64,
    pub secrets: i64,
    pub tables: Vec<TableCount>,
    pub repositories: usize,
    /// Projects whose folder isn't on this machine and that cannot be cloned back (no remote URL).
    pub missing_project_paths: Vec<String>,
    /// Projects whose folder was left out of the file but which have a remote: offered to clone,
    /// each into the folder its project now points at.
    pub clonable_repositories: Vec<CloneCandidate>,
    /// Credentials the OS store refused. On macOS this is usually a dismissed Keychain prompt.
    pub failed_secrets: Vec<String>,
    pub dangling_rows: i64,
    pub created_at: String,
    pub from_os: String,
    pub app_version: String,
}

/// A repository a restore can bring back by cloning, rather than from the file.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloneCandidate {
    pub name: String,
    /// Where the project now points, and so where the clone goes.
    pub path: String,
    pub remote_url: String,
    /// The branch it was on when backed up; empty when unknown or detached.
    pub branch: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableCount {
    pub name: String,
    pub rows: i64,
}

fn report(summary: RestoreSummary, header: &envelope::BackupHeader) -> RestoreReport {
    RestoreReport {
        rows: summary.rows,
        secrets: 0,
        tables: summary
            .tables
            .into_iter()
            .map(|(name, rows)| TableCount { name, rows })
            .collect(),
        missing_project_paths: summary.missing_project_paths,
        clonable_repositories: Vec::new(),
        repositories: 0,
        failed_secrets: Vec::new(),
        dangling_rows: summary.dangling_rows,
        created_at: header.created_at.clone(),
        from_os: header.os.clone(),
        app_version: header.app_version.clone(),
    }
}

/// Opens a backup and applies it: tables first, then credentials.
///
/// That order is deliberate. The tables are what a failure can be diagnosed from, and writing the
/// credentials first would leave a machine holding tokens for repositories it has no rows for.
pub fn restore(
    conn: &mut Connection,
    file: &[u8],
    passphrase: &str,
    mode: RestoreMode,
) -> Result<RestoreReport, String> {
    let header = envelope::read_header(file)?;
    let plain = envelope::open(file, passphrase)?;
    let mut snapshot: Snapshot =
        serde_json::from_slice(&plain).map_err(|_| "the backup's contents could not be read")?;

    let clone_root = queries::get_setting(conn, "clone_root").ok().flatten()
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(crate::paths::clone_root);
    let restored = repositories::restore(&snapshot.repositories, &clone_root)?;
    // Folders the user left out of the file: each project is pointed at where its folder would
    // have been extracted, so cloning it there afterwards lands it exactly where a full backup
    // would have. Empty for files written before the choice existed — they carry every folder.
    let extracted: Vec<std::path::PathBuf> =
        restored.mappings.iter().map(|(_, destination)| destination.clone()).collect();
    let placed = repositories::place_skipped(&snapshot.skipped_repositories, &clone_root, &extracted);
    let mut mappings = restored.mappings.clone();
    mappings.extend(
        placed
            .iter()
            .filter(|placement| placement.moved)
            .map(|placement| (placement.reference.source_path.clone(), placement.destination.clone())),
    );
    mappings.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    repositories::remap_tables(&mut snapshot.tables, &mappings, &clone_root);
    let summary = snapshot::apply(conn, &snapshot.tables, mode).map_err(|e| e.to_string())?;
    let repository_count = restored.commit();

    // The backup carries live state — a task mid-turn, a chain mid-step, a batch mid-generation —
    // because the alternative was leaving the user's work behind. Restored here, none of it has a
    // process behind it, which is the same situation as a machine that was killed mid-run. So the
    // same reconciliation runs: `running` demotes to `idle`, `running`/`queued` chains park as
    // interrupted, and anything caught generating goes back to `draft`. Without this the restored
    // install shows spinners that would never resolve until the next restart.
    //
    // A failure here is reported, not raised: the tables are already committed, and refusing the
    // whole restore over a reconciliation would leave the user with no way to retry the rest.
    if let Err(error) = queries::recover_after_restart(conn) {
        eprintln!("restore: reconciling live state failed: {error}");
    }

    // The rows that just landed came from another install and can be as old as that install was —
    // including `projects.ado_org` written before the spelling was aligned with the connected
    // organisation. That alignment normally runs at open, which has already happened by now, so
    // without this a restore is the one way to put the mismatch back and have nobody notice until
    // a pull-request list reports a missing token. Reported rather than raised, for the same reason
    // as the reconciliation above.
    if let Err(error) = crate::db::migrations::align_project_ado_org_with_connections(conn) {
        eprintln!("restore: aligning Azure DevOps organisations failed: {error}");
    }

    let mut report = report(summary, &header);
    report.repositories = repository_count;
    report.clonable_repositories = clone_candidates(&placed);
    report
        .missing_project_paths
        .retain(|path| !report.clonable_repositories.iter().any(|candidate| candidate.path == *path));

    // The cookie jar's key, as it was before the credentials land — only when the file carries one,
    // so a backup without credentials costs no credential-store read. See `reseal_cookie_jar`.
    let jar_key_before = snapshot
        .secrets
        .iter()
        .any(|entry| entry.key == crate::secrets::api_cookie_key())
        .then(|| crate::db::api_cookie_seal::existing_key(&crate::db::api_secrets::os_store()).ok().flatten())
        .flatten();

    let (written, failed) = vault::restore(&snapshot.secrets);
    report.secrets = written;
    report.failed_secrets = failed;
    reseal_cookie_jar(conn, jar_key_before);
    Ok(report)
}

/// The left-out repositories that are not here and can be cloned back. One without a remote stays
/// in `missing_project_paths`, which is where a folder nobody can fetch belongs.
fn clone_candidates(placed: &[repositories::Placement]) -> Vec<CloneCandidate> {
    placed
        .iter()
        .filter(|placement| {
            !placement.destination.exists() && !placement.reference.remote_url.trim().is_empty()
        })
        .map(|placement| CloneCandidate {
            name: placement.reference.name.clone(),
            path: placement.destination.to_string_lossy().into_owned(),
            remote_url: placement.reference.remote_url.clone(),
            branch: placement.reference.branch.clone(),
        })
        .collect()
}

/// Moves the cookies this machine already had onto the key the backup brought, when it brought a
/// different one.
///
/// The jar is stored sealed (`db::api_cookie_seal`) and the backup carries its key with the other
/// credentials, so the rows that came from the file open under the new key. The rows that were here
/// before — every one of them in a merge, and all of them when the file left the jar out — were
/// sealed under the key that has just been overwritten, and would never open again. Best-effort
/// like the reconciliations above: the restore itself has already succeeded.
fn reseal_cookie_jar(conn: &Connection, before: Option<crate::db::api_cookie_seal::JarKey>) {
    let Some(before) = before else { return };
    let store = crate::db::api_secrets::os_store();
    let Ok(Some(after)) = crate::db::api_cookie_seal::existing_key(&store) else { return };
    if after.same_as(&before) {
        return;
    }
    if let Err(error) = crate::db::api_cookie_seal::reseal(conn, &before, &after) {
        eprintln!("restore: moving the cookie jar to the restored key failed: {error}");
    }
}

/// What a file says about itself before anyone types a password.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub created_at: String,
    pub app_version: String,
    pub os: String,
    pub bytes: u64,
    pub path: String,
}

pub fn inspect(bytes: &[u8], path: &str) -> Result<BackupInfo, String> {
    let header = envelope::read_header(bytes)?;
    Ok(BackupInfo {
        created_at: header.created_at,
        app_version: header.app_version,
        os: header.os,
        bytes: bytes.len() as u64,
        path: path.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD as B64, Engine as _};

    /// The glance says «nothing changed» for the same rows and «something did» for different ones,
    /// and what it remembers survives beside the settings.
    #[test]
    fn a_glance_tells_a_changed_run_from_an_unchanged_one() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        let first = glance(&collect_snapshot(&conn).unwrap()).unwrap();
        assert_eq!(first.digest, glance(&collect_snapshot(&conn).unwrap()).unwrap().digest);

        // Remembered for the backup it belongs to — and not itself something that changes a run.
        assert_eq!(last_glance(&conn, "hash-1"), "");
        save_glance(&conn, &first.digest, "hash-1").unwrap();
        assert_eq!(last_glance(&conn, "hash-1"), first.digest);
        assert_eq!(last_glance(&conn, ""), "", "a destination that forgot its last backup");
        assert_eq!(last_glance(&conn, "hash-2"), "");
        assert_eq!(first.digest, glance(&collect_snapshot(&conn).unwrap()).unwrap().digest);

        queries::set_setting(&conn, "theme", "dark").unwrap();
        assert_ne!(first.digest, glance(&collect_snapshot(&conn).unwrap()).unwrap().digest);
    }

    fn create(
        conn: &Connection,
        passphrase: &str,
        app_version: &str,
    ) -> Result<(Vec<u8>, BackupContents, String), String> {
        let payload = build_payload(collect_snapshot(conn)?)?;
        let hash = payload.hash.clone();
        let (sealed, contents) = seal_payload(payload, passphrase, app_version)?;
        Ok((sealed, contents, hash))
    }

    fn seeded() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            r#"
            DELETE FROM workspaces;
            INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                VALUES ('w1', 'Flow', 'folder', '#111', 0, '2026-01-01T00:00:00+00:00');
            INSERT INTO api_collections (id, workspace_id, name, created_at, updated_at)
                VALUES ('c1', 'w1', 'My API', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');
            "#,
        )
        .unwrap();
        conn
    }

    /// The end-to-end promise: seal here, open there, and the second machine has the first one's
    /// configuration.
    #[test]
    fn a_backup_moves_a_configuration_between_two_databases() {
        let source = seeded();
        let (file, contents, _) = create(&source, "a-long-enough-password", "1.10.2").unwrap();
        assert!(contents.rows > 0);
        assert!(contents.bytes > 0);

        let mut target = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&target).unwrap();
        target.execute_batch("DELETE FROM workspaces;").unwrap();

        let report = restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert!(report.rows > 0);
        assert_eq!(report.app_version, "1.10.2");
        let count: i64 = target
            .query_row("SELECT COUNT(*) FROM api_collections WHERE id = 'c1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn a_short_password_is_refused_before_anything_is_written() {
        assert!(create(&seeded(), "short", "1.0.0").is_err());
        assert!(set_passphrase("short").is_err());
    }

    #[test]
    fn an_encrypted_backup_restores_working_copies_statistics_and_local_project_paths() {
        let temp = std::env::temp_dir().join(format!("codeflow-backup-roundtrip-{}", uuid::Uuid::new_v4()));
        let folder = temp.join("original/RulesEngine");
        let original = git2::Repository::init(&folder).unwrap();
        std::fs::write(folder.join("README.md"), "work in progress").unwrap();
        let source = seeded();
        source.execute(
            "INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p1', 'w1', 'RulesEngine', ?1, 0, '2026-11-06')",
            [folder.to_string_lossy().as_ref()],
        ).unwrap();
        source.execute_batch(
            "INSERT INTO usage_daily (day, workspace_id, repo, kind, key, count) VALUES ('2026-11-06', 'w1', 'p1', 'git', 'commit', 7);
             INSERT INTO usage_hourly (day, hour, workspace_id, seconds) VALUES ('2026-11-06', 10, 'w1', 120);",
        ).unwrap();
        let (file, contents, _) = create(&source, "a-long-enough-password", "2.8.2").unwrap();
        assert_eq!(contents.repositories, 1);
        let mut target = seeded();
        let destination = temp.join("destination");
        queries::set_setting(&target, "clone_root", destination.to_string_lossy().as_ref()).unwrap();
        let report = restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert_eq!(report.repositories, 1);
        assert!(report.missing_project_paths.is_empty());
        let restored_path: String = target.query_row("SELECT local_path FROM projects WHERE id = 'p1'", [], |r| r.get(0)).unwrap();
        assert_eq!(std::path::Path::new(&restored_path), destination.join("RulesEngine"));
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&restored_path).join("README.md")).unwrap(), "work in progress");
        let repo = git2::Repository::open(&restored_path).unwrap();
        let count: i64 = target.query_row("SELECT count FROM usage_daily WHERE repo = 'p1'", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 7);
        let seconds: i64 = target.query_row("SELECT seconds FROM usage_hourly", [], |r| r.get(0)).unwrap();
        assert_eq!(seconds, 120);
        drop(repo);
        drop(original);
        std::fs::remove_dir_all(temp).unwrap();
    }

    fn committed_repo(folder: &std::path::Path, remote: Option<&str>) -> git2::Repository {
        let repo = git2::Repository::init(folder).unwrap();
        std::fs::write(folder.join("README.md"), "work").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(std::path::Path::new("README.md")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let signature = git2::Signature::now("Backup", "backup@example.com").unwrap();
            repo.commit(Some("HEAD"), &signature, &signature, "one", &tree, &[]).unwrap();
        }
        if let Some(remote) = remote {
            repo.remote("origin", remote).unwrap();
        }
        repo
    }

    /// The light backup: no folders in the file, every project still restored — pointing where its
    /// folder would have been extracted, offered for cloning when it has a remote and reported
    /// missing when it does not.
    #[test]
    fn a_backup_without_repository_folders_restores_projects_ready_to_clone() {
        let temp = std::env::temp_dir().join(format!("codeflow-backup-light-{}", uuid::Uuid::new_v4()));
        let with_remote = temp.join("original/RulesEngine");
        let _a = committed_repo(&with_remote, Some("https://example.com/team/rules-engine.git"));
        let local_only = temp.join("original/Scratch");
        let _b = committed_repo(&local_only, None);
        let source = seeded();
        source.execute(
            "INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p1', 'w1', 'RulesEngine', ?1, 0, '2026-11-06'), ('p2', 'w1', 'Scratch', ?2, 1, '2026-11-06')",
            [with_remote.to_string_lossy().as_ref(), local_only.to_string_lossy().as_ref()],
        ).unwrap();
        save_settings(
            &source,
            &BackupSettings {
                include: snapshot::Selection { repositories: false, ..Default::default() },
                ..Default::default()
            },
        )
        .unwrap();
        let (file, contents, _) = create(&source, "a-long-enough-password", "2.9.3").unwrap();
        assert_eq!(contents.repositories, 0);
        assert_eq!(contents.skipped_repositories, 2);

        let branch = _a.head().unwrap().shorthand().unwrap().to_string();
        // Restored as if onto another machine: the original folders are gone.
        std::fs::remove_dir_all(temp.join("original")).unwrap();
        let mut target = seeded();
        let destination = temp.join("destination");
        queries::set_setting(&target, "clone_root", destination.to_string_lossy().as_ref()).unwrap();
        let report = restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert_eq!(report.repositories, 0);
        let path_of = |id: &str| -> String {
            target.query_row("SELECT local_path FROM projects WHERE id = ?1", [id], |r| r.get(0)).unwrap()
        };
        assert_eq!(std::path::Path::new(&path_of("p1")), destination.join("RulesEngine"));
        assert_eq!(std::path::Path::new(&path_of("p2")), destination.join("Scratch"));
        assert!(!destination.join("RulesEngine").exists(), "nothing is extracted or cloned unasked");
        assert_eq!(
            report.clonable_repositories,
            vec![CloneCandidate {
                name: "RulesEngine".into(),
                path: path_of("p1"),
                remote_url: "https://example.com/team/rules-engine.git".into(),
                branch,
            }]
        );
        assert_eq!(report.missing_project_paths, vec![path_of("p2")]);
        std::fs::remove_dir_all(temp).unwrap();
    }

    /// Only some folders: the chosen one is extracted, the other is left to clone.
    #[test]
    fn a_partial_selection_carries_only_the_chosen_folders() {
        let temp = std::env::temp_dir().join(format!("codeflow-backup-partial-{}", uuid::Uuid::new_v4()));
        let kept = temp.join("original/Kept");
        let _a = committed_repo(&kept, Some("https://example.com/team/kept.git"));
        let left = temp.join("original/Left");
        let _b = committed_repo(&left, Some("https://example.com/team/left.git"));
        let source = seeded();
        source.execute(
            "INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p1', 'w1', 'Kept', ?1, 0, '2026-11-06'), ('p2', 'w1', 'Left', ?2, 1, '2026-11-06')",
            [kept.to_string_lossy().as_ref(), left.to_string_lossy().as_ref()],
        ).unwrap();
        save_settings(
            &source,
            &BackupSettings {
                include: snapshot::Selection { excluded_repositories: vec!["p2".into()], ..Default::default() },
                ..Default::default()
            },
        )
        .unwrap();
        let (file, contents, _) = create(&source, "a-long-enough-password", "2.9.3").unwrap();
        assert_eq!((contents.repositories, contents.skipped_repositories), (1, 1));
        std::fs::remove_dir_all(temp.join("original")).unwrap();
        let mut target = seeded();
        let destination = temp.join("destination");
        queries::set_setting(&target, "clone_root", destination.to_string_lossy().as_ref()).unwrap();
        let report = restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert_eq!(report.repositories, 1);
        assert!(destination.join("Kept/README.md").is_file());
        assert_eq!(report.clonable_repositories.len(), 1);
        assert_eq!(report.clonable_repositories[0].name, "Left");
        assert!(report.missing_project_paths.is_empty());
        std::fs::remove_dir_all(temp).unwrap();
    }

    /// A file written before folders were optional has no `skipped_repositories` and carries every
    /// folder — and restores exactly as it always did.
    #[test]
    fn an_old_format_backup_restores_its_repositories_as_before() {
        let temp = std::env::temp_dir().join(format!("codeflow-backup-old-{}", uuid::Uuid::new_v4()));
        let folder = temp.join("original/RulesEngine");
        let _repo = committed_repo(&folder, Some("https://example.com/team/rules-engine.git"));
        let source = seeded();
        source.execute(
            "INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p1', 'w1', 'RulesEngine', ?1, 0, '2026-11-06')",
            [folder.to_string_lossy().as_ref()],
        ).unwrap();
        let payload = build_payload(collect_snapshot(&source).unwrap()).unwrap();
        let mut json: serde_json::Value = serde_json::from_slice(&payload.bytes).unwrap();
        let object = json.as_object_mut().unwrap();
        assert!(object.remove("skipped_repositories").is_some());
        assert_eq!(object.keys().cloned().collect::<Vec<_>>().len(), 3, "tables, secrets, repositories");
        // Before compression a working copy was a bare tar, with no `compression` field at all.
        for repository in object["repositories"].as_array_mut().unwrap() {
            let repository = repository.as_object_mut().unwrap();
            assert_eq!(repository.remove("compression").unwrap(), repositories::BROTLI);
            let packed = B64.decode(repository["archive"].as_str().unwrap()).unwrap();
            let mut tar = Vec::new();
            std::io::Read::read_to_end(&mut brotli::Decompressor::new(&packed[..], 4096), &mut tar).unwrap();
            repository.insert("archive".into(), B64.encode(tar).into());
        }
        let file = envelope::seal(serde_json::to_vec(&json).unwrap(), "a-long-enough-password", "2.9.2").unwrap();

        let mut target = seeded();
        let destination = temp.join("destination");
        queries::set_setting(&target, "clone_root", destination.to_string_lossy().as_ref()).unwrap();
        let report = restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert_eq!(report.repositories, 1);
        assert!(report.clonable_repositories.is_empty());
        assert!(report.missing_project_paths.is_empty());
        let restored: String = target.query_row("SELECT local_path FROM projects WHERE id = 'p1'", [], |r| r.get(0)).unwrap();
        assert_eq!(std::path::Path::new(&restored), destination.join("RulesEngine"));
        assert_eq!(std::fs::read_to_string(destination.join("RulesEngine/README.md")).unwrap(), "work");
        std::fs::remove_dir_all(temp).unwrap();
    }

    /// The digest is over the data, so an unchanged configuration produces the same one twice —
    /// which is what lets the scheduler skip a run entirely.
    #[test]
    fn an_unchanged_configuration_hashes_the_same() {
        let conn = seeded();
        let (_, _, first) = create(&conn, "a-long-enough-password", "1.0.0").unwrap();
        let (_, _, second) = create(&conn, "a-long-enough-password", "1.0.0").unwrap();
        assert_eq!(first, second);

        conn.execute(
            "INSERT INTO api_collections (id, workspace_id, name, created_at, updated_at)
             VALUES ('c2', 'w1', 'Another', '2026-02-01T00:00:00+00:00', '2026-02-01T00:00:00+00:00')",
            [],
        )
        .unwrap();
        let (_, _, third) = create(&conn, "a-long-enough-password", "1.0.0").unwrap();
        assert_ne!(first, third);
    }

    #[test]
    fn the_header_is_readable_before_the_password_is() {
        let (file, _, _) = create(&seeded(), "a-long-enough-password", "9.9.9").unwrap();
        let info = inspect(&file, "C:/tmp/x.cfbackup").unwrap();
        assert_eq!(info.app_version, "9.9.9");
        assert_eq!(info.bytes, file.len() as u64);
        assert!(!info.created_at.is_empty());
    }

    #[test]
    fn a_wrong_password_restores_nothing() {
        let (file, _, _) = create(&seeded(), "a-long-enough-password", "1.0.0").unwrap();
        let mut target = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&target).unwrap();
        target.execute_batch("DELETE FROM workspaces;").unwrap();

        assert!(restore(&mut target, &file, "the-wrong-password", RestoreMode::Replace).is_err());
        let count: i64 = target
            .query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0, "a failed restore must not have touched the database");
    }

    /// The settings that describe *this* machine must survive a restore of another machine's
    /// backup — the destination folder in particular, which does not exist over there.
    #[test]
    fn the_destination_is_not_overwritten_by_someone_elses() {
        let source = seeded();
        save_settings(
            &source,
            &BackupSettings { folder: "/from/the/other/mac".into(), ..Default::default() },
        )
        .unwrap();
        let (file, _, _) = create(&source, "a-long-enough-password", "1.0.0").unwrap();

        let mut target = seeded();
        save_settings(
            &target,
            &BackupSettings { folder: "D:/mine".into(), ..Default::default() },
        )
        .unwrap();
        restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();

        assert_eq!(load_settings(&target).folder, "D:/mine");
    }

    /// Work in progress travels — and lands reconciled, not pretending to still be running.
    ///
    /// A backup written while a chain was mid-step restores saying so, and there is no process on
    /// the new machine behind it. That is the crash case, so the crash reconciliation runs.
    #[test]
    fn live_state_arrives_parked_rather_than_running() {
        let source = seeded();
        source
            .execute_batch(
                r#"
                INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at)
                    VALUES ('p1', 'w1', 'api', '/tmp/api', 0, '2026-01-01T00:00:00+00:00');
                INSERT INTO agent_tasks (id, workspace_id, project_id, conversation_id, status, created_at, updated_at)
                    VALUES ('t1', 'w1', 'p1', 'c-1', 'running', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');
                INSERT INTO agent_chains (id, project_id, status, created_at, updated_at)
                    VALUES ('ch1', 'p1', 'running', '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');
                "#,
            )
            .unwrap();
        let temp = std::env::temp_dir().join(format!("codeflow-backup-live-{}", uuid::Uuid::new_v4()));
        let repo = temp.join("source");
        std::fs::create_dir_all(&repo).unwrap();
        source.execute("UPDATE projects SET local_path = ?1", [repo.to_string_lossy().as_ref()]).unwrap();
        let (file, _, _) = create(&source, "a-long-enough-password", "1.0.0").unwrap();

        let mut target = seeded();
        queries::set_setting(&target, "clone_root", temp.join("destination").to_string_lossy().as_ref()).unwrap();
        restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();

        let status = |sql: &str| -> String { target.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(status("SELECT status FROM agent_tasks WHERE id = 't1'"), "idle");
        assert_eq!(status("SELECT status FROM agent_chains WHERE id = 'ch1'"), "paused");
        assert_eq!(
            status("SELECT last_reason FROM agent_chains WHERE id = 'ch1'"),
            "chain.interrupted"
        );
        std::fs::remove_dir_all(temp).unwrap();
    }

    /// The Drive client id, by contrast, is exactly the sort of thing that should travel.
    #[test]
    fn the_drive_client_travels_with_the_backup() {
        let source = seeded();
        save_drive(
            &source,
            &DriveSettings { client_id: "1234.apps.googleusercontent.com".into(), account: "me@example.com".into() },
        )
        .unwrap();
        let (file, _, _) = create(&source, "a-long-enough-password", "1.0.0").unwrap();

        let mut target = seeded();
        restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        assert_eq!(load_drive(&target).client_id, "1234.apps.googleusercontent.com");
    }

    /// And so does the OneDrive one — which is the entire setup for that destination, so a restored
    /// machine is one press of Connect away from backing itself up again.
    #[test]
    fn the_onedrive_client_travels_with_the_backup() {
        let source = seeded();
        save_onedrive(
            &source,
            &OneDriveSettings {
                client_id: "8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8".into(),
                account: "me@outlook.com".into(),
            },
        )
        .unwrap();
        let (file, _, _) = create(&source, "a-long-enough-password", "1.0.0").unwrap();

        let mut target = seeded();
        restore(&mut target, &file, "a-long-enough-password", RestoreMode::Replace).unwrap();
        let restored = load_onedrive(&target);
        assert_eq!(restored.client_id, "8f1a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8");
        assert_eq!(restored.account, "me@outlook.com");
    }

    /// The two network destinations must not be waiting on a folder that means nothing to them —
    /// and the two that *are* folders must still get one filled in.
    #[test]
    fn only_the_folder_targets_are_given_a_default_folder() {
        for target in ["folder", "icloud"] {
            let conn = seeded();
            save_settings(&conn, &BackupSettings { target: target.into(), ..Default::default() })
                .unwrap();
            assert!(!load_settings(&conn).folder.is_empty(), "{target} needs a folder");
        }
        for target in ["gdrive", "onedrive"] {
            let conn = seeded();
            save_settings(&conn, &BackupSettings { target: target.into(), ..Default::default() })
                .unwrap();
            assert!(load_settings(&conn).folder.is_empty(), "{target} has no folder to default");
        }
    }
}
