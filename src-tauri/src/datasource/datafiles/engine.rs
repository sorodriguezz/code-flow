//! The `duckdb` program: the one on this machine, or the one fetched for it.
//!
//! DuckDB is not linked into the app. Bundled, it is a long C++ build on every platform and tens
//! of megabytes in every install, for a feature most installs will never open. Instead the files
//! are read by DuckDB's own command-line program, started for one query and gone when it answers:
//!
//! - **the one on `PATH`**, when there is one recent enough ([`MINIMUM`] — the first release that
//!   can be confined to a list of files);
//! - otherwise **the official release**, downloaded when the user asks for it and kept only if it
//!   is the archive pinned below. The same rule as the JDBC drivers (`datasource::drivers`) and the
//!   Reviewer (`reviewer::install`): a file that exists is a file that was verified.
//!
//! The download is the only thing here that touches the network: one URL on GitHub's release
//! host, nothing about the user or their files in it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::SystemTime;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio_util::sync::CancellationToken;

use crate::reviewer::download::{self, FetchError};

/// The release that is downloaded. Moving it is a change to what the user runs, so it arrives in
/// a release of CodeFlow, with new hashes below.
pub const VERSION: &str = "2.0.1";

/// The oldest `duckdb` this drives: `allowed_paths` / `allowed_directories` appeared in 1.2.0, and
/// without them a query cannot be held to the files it was given.
pub const MINIMUM: (u32, u32, u32) = (1, 2, 0);

/// The event a download reports progress on.
pub const EVENT: &str = "datafiles:install";

/// One platform's archive of the pinned release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Asset {
    /// `std::env::consts::OS`.
    pub os: &'static str,
    /// `std::env::consts::ARCH`.
    pub arch: &'static str,
    pub file: &'static str,
    pub sha256: &'static str,
    pub size: u64,
    /// The program inside the archive, which holds nothing else.
    pub binary: &'static str,
}

/// DuckDB 2.0.1's command-line archives. Sizes and digests are the ones GitHub's release API
/// lists for each asset, confirmed by downloading and hashing all six (2026-12-05).
///
/// The Linux ones are the glibc builds, like the app itself; Windows gets the `.zip`.
pub const ASSETS: &[Asset] = &[
    Asset {
        os: "macos",
        arch: "aarch64",
        file: "duckdb-cli-osx-arm64.tar.gz",
        sha256: "7809dc1ea9215db53f76bdd539e38186c2310b6a3b5800581bf65876048556aa",
        size: 19_349_951,
        binary: "duckdb",
    },
    Asset {
        os: "macos",
        arch: "x86_64",
        file: "duckdb-cli-osx-amd64.tar.gz",
        sha256: "f63131b6e1e69ded1a55e0b96f2f1d77658e4cf5b666346487c927820a4d53c5",
        size: 21_684_907,
        binary: "duckdb",
    },
    Asset {
        os: "linux",
        arch: "x86_64",
        file: "duckdb-cli-linux-amd64.tar.gz",
        sha256: "b676268be4d39e4e41a904442c9796c9914e645cc085c7505f048f2c992b5eca",
        size: 24_797_496,
        binary: "duckdb",
    },
    Asset {
        os: "linux",
        arch: "aarch64",
        file: "duckdb-cli-linux-arm64.tar.gz",
        sha256: "84e37891fcc45c887e30220f51a4914995cd8174139e87f8efd311ac83c956a7",
        size: 22_648_356,
        binary: "duckdb",
    },
    Asset {
        os: "windows",
        arch: "x86_64",
        file: "duckdb-cli-windows-amd64.zip",
        sha256: "9df372514a06e9edbdca294cc43fdfbfc4e80799c8292d0964239cfcbb8718cf",
        size: 19_890_817,
        binary: "duckdb.exe",
    },
    Asset {
        os: "windows",
        arch: "aarch64",
        file: "duckdb-cli-windows-arm64.zip",
        sha256: "484f1c0df9949f33c30dd81288ac28bbf751a01c61045e8ad2c03527d33e3634",
        size: 18_511_260,
        binary: "duckdb.exe",
    },
];

/// The archive for a system and a processor, as `std::env::consts` name them.
pub fn asset_for(os: &str, arch: &str) -> Option<&'static Asset> {
    ASSETS.iter().find(|asset| asset.os == os && asset.arch == arch)
}

fn this_platform() -> Option<&'static Asset> {
    asset_for(std::env::consts::OS, std::env::consts::ARCH)
}

pub fn url(asset: &Asset) -> String {
    format!("https://github.com/duckdb/duckdb/releases/download/v{VERSION}/{}", asset.file)
}

/// `1.4.0` out of `v1.4.0 (Andium) b8a06e4a22` — what `duckdb --version` prints.
pub fn parse_version(text: &str) -> Option<(u32, u32, u32)> {
    let word = text.split_whitespace().next()?.trim_start_matches('v');
    let mut parts = word.split('.').map(|part| {
        // `1.5.0-dev123` is 1.5.0 for what it can do.
        let digits = part.find(|c: char| !c.is_ascii_digit()).unwrap_or(part.len());
        part[..digits].parse::<u32>().ok()
    });
    Some((parts.next()??, parts.next()??, parts.next().flatten().unwrap_or(0)))
}

fn display(version: (u32, u32, u32)) -> String {
    format!("{}.{}.{}", version.0, version.1, version.2)
}

pub fn root() -> PathBuf {
    crate::paths::state_dir().join("duckdb")
}

fn installed_binary() -> Option<PathBuf> {
    let asset = this_platform()?;
    let dir = root().join(VERSION);
    // The marker is written last, so a folder without it is an install that did not finish.
    let binary = dir.join(asset.binary);
    (dir.join("installed.json").is_file() && binary.is_file()).then_some(binary)
}

/// Where the program in use came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// Found on `PATH`: the user's own.
    Path,
    Downloaded,
}

/// A `duckdb` that can be run.
#[derive(Debug, Clone)]
pub struct Engine {
    pub path: PathBuf,
    pub version: (u32, u32, u32),
    pub origin: Origin,
}

impl Engine {
    /// The program at `path`, if it starts and says which DuckDB it is.
    #[cfg(test)]
    pub fn at(path: &Path) -> Option<Engine> {
        Some(Engine { path: path.to_path_buf(), version: version_of(path)?, origin: Origin::Path })
    }
}

/// Versions already asked for, by the file they were read from — its size and date say when to
/// ask again. Asking is starting the program, which is not worth doing before every query.
static VERSIONS: LazyLock<Mutex<HashMap<PathBuf, (u64, Option<SystemTime>, Option<(u32, u32, u32)>)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn version_of(path: &Path) -> Option<(u32, u32, u32)> {
    let meta = std::fs::metadata(path).ok()?;
    let stamp = (meta.len(), meta.modified().ok());
    if let Ok(known) = VERSIONS.lock() {
        if let Some((len, modified, version)) = known.get(path) {
            if (*len, *modified) == stamp {
                return *version;
            }
        }
    }
    let output = crate::proc::std_command(path)
        .arg("--version")
        // Its "agent mode" answers in another format when it finds an agent's environment.
        .env("DUCKDB_AGENT_MODE", "0")
        .stdin(std::process::Stdio::null())
        .output()
        .ok();
    let version = output.filter(|out| out.status.success()).and_then(|out| parse_version(&String::from_utf8_lossy(&out.stdout)));
    if let Ok(mut known) = VERSIONS.lock() {
        known.insert(path.to_path_buf(), (stamp.0, stamp.1, version));
    }
    version
}

/// The `duckdb` on `PATH` and its version, whether or not it is recent enough.
fn on_path() -> Option<(PathBuf, (u32, u32, u32))> {
    let path = crate::ai::find_on_path("duckdb")?;
    Some((path.clone(), version_of(&path)?))
}

/// The program to run: the user's own when it will do, else the downloaded one.
pub fn resolve() -> Option<Engine> {
    if let Some((path, version)) = on_path() {
        if version >= MINIMUM {
            return Some(Engine { path, version, origin: Origin::Path });
        }
    }
    let path = installed_binary()?;
    let version = version_of(&path)?;
    Some(Engine { path, version, origin: Origin::Downloaded })
}

/// What a download would fetch, said before it is asked for.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub version: String,
    pub file: String,
    pub url: String,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    pub origin: Option<Origin>,
    /// The version of a `duckdb` on `PATH` that is too old to be used.
    pub outdated: Option<String>,
    pub minimum: String,
    /// `None` on a system DuckDB publishes no build for.
    pub download: Option<Download>,
    /// A downloaded copy is on disk — whether or not it is the one in use.
    pub downloaded: bool,
}

pub fn status() -> Status {
    let engine = resolve();
    let outdated = on_path().filter(|(_, version)| *version < MINIMUM).map(|(_, version)| display(version));
    Status {
        available: engine.is_some(),
        path: engine.as_ref().map(|e| e.path.display().to_string()),
        version: engine.as_ref().map(|e| display(e.version)),
        origin: engine.as_ref().map(|e| e.origin),
        outdated,
        minimum: display(MINIMUM),
        download: this_platform().map(|asset| Download {
            version: VERSION.to_string(),
            file: asset.file.to_string(),
            url: url(asset),
            size: asset.size,
        }),
        downloaded: installed_binary().is_some(),
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Downloading,
    Extracting,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub done: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn emit(app: Option<&AppHandle>, phase: Phase, done: u64, total: u64, error: Option<String>) {
    if let Some(app) = app {
        let _ = app.emit(EVENT, Progress { phase, done, total, error });
    }
}

/// One install at a time: two would write the same `.part`.
static INSTALLING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The download in flight, for [`cancel_install`].
static CANCEL: LazyLock<Mutex<Option<CancellationToken>>> = LazyLock::new(|| Mutex::new(None));

pub fn cancel_install() {
    if let Ok(current) = CANCEL.lock() {
        if let Some(token) = current.as_ref() {
            token.cancel();
        }
    }
}

/// Downloads the pinned release for this machine, checks it, unpacks it and proves it runs.
///
/// `app` is optional so a test can drive it without a window to report to.
pub async fn install(app: Option<&AppHandle>) -> Result<Status, String> {
    let _one = INSTALLING.lock().await;
    if installed_binary().is_some() {
        return Ok(status());
    }
    let asset = this_platform().ok_or_else(|| "DuckDB publishes no command-line build for this system.".to_string())?;
    let cancel = CancellationToken::new();
    if let Ok(mut current) = CANCEL.lock() {
        *current = Some(cancel.clone());
    }
    let result = install_asset(app, asset, &root(), &cancel).await;
    if let Ok(mut current) = CANCEL.lock() {
        *current = None;
    }
    result.map(|()| status())
}

async fn install_asset(app: Option<&AppHandle>, asset: &Asset, root: &Path, cancel: &CancellationToken) -> Result<(), String> {
    let archive = root.join("downloads").join(asset.file);
    let mut last = (0u64, asset.size);
    let fetched = download::fetch(&url(asset), asset.size, asset.sha256, &archive, cancel, |done, total| {
        last = (done, total);
        emit(app, Phase::Downloading, done, total, None);
    })
    .await;
    match fetched {
        Ok(()) => {}
        Err(FetchError::Cancelled) => {
            emit(app, Phase::Cancelled, last.0, last.1, None);
            return Err("cancelled".to_string());
        }
        Err(FetchError::Failed(message)) => {
            emit(app, Phase::Failed, last.0, last.1, Some(message.clone()));
            return Err(message);
        }
    }

    emit(app, Phase::Extracting, asset.size, asset.size, None);
    let target = root.join(VERSION);
    let unpacking = root.join(".unpacking");
    let binary = asset.binary;
    let (archive_path, unpacked, placed) = (archive.clone(), unpacking.clone(), target.clone());
    let installed = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _ = std::fs::remove_dir_all(&unpacked);
        std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
        crate::datasource::drivers::extract(&archive_path, &unpacked)?;
        let program = unpacked.join(binary);
        if !program.is_file() {
            return Err(format!("The archive doesn't contain {binary}."));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::remove_dir_all(&placed);
        std::fs::rename(&unpacked, &placed).map_err(|e| e.to_string())?;
        // Run once before it is called installed: an archive for the wrong processor unpacks
        // perfectly and then cannot start.
        match version_of(&placed.join(binary)) {
            Some(version) if display(version) == VERSION => Ok(()),
            Some(version) => Err(format!("The program says it is DuckDB {}, not {VERSION}.", display(version))),
            None => Err("The downloaded program did not start on this machine.".to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|result| result);
    if let Err(error) = installed {
        let _ = std::fs::remove_dir_all(&target);
        let _ = std::fs::remove_dir_all(&unpacking);
        let message = format!("Couldn't install DuckDB: {error}");
        emit(app, Phase::Failed, asset.size, asset.size, Some(message.clone()));
        return Err(message);
    }
    std::fs::write(target.join("installed.json"), serde_json::json!({ "version": VERSION }).to_string())
        .map_err(|e| format!("Couldn't record the install of DuckDB: {e}"))?;
    let _ = std::fs::remove_file(&archive);
    // Older releases this one replaced; only folders, so a download in flight stays.
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() && path != target && path.file_name().is_some_and(|name| name != "downloads") {
                let _ = std::fs::remove_dir_all(path);
            }
        }
    }
    emit(app, Phase::Done, asset.size, asset.size, None);
    Ok(())
}

/// Deletes the downloaded copy. A `duckdb` on `PATH` is the user's and is not touched.
pub fn uninstall() -> Result<Status, String> {
    let root = root();
    if root.exists() {
        std::fs::remove_dir_all(&root).map_err(|e| format!("Couldn't delete {}: {e}", root.display()))?;
    }
    if let Ok(mut known) = VERSIONS.lock() {
        known.clear();
    }
    Ok(status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_platform_the_app_ships_on_has_its_archive() {
        for (os, arch, file) in [
            ("macos", "aarch64", "duckdb-cli-osx-arm64.tar.gz"),
            ("macos", "x86_64", "duckdb-cli-osx-amd64.tar.gz"),
            ("linux", "x86_64", "duckdb-cli-linux-amd64.tar.gz"),
            ("linux", "aarch64", "duckdb-cli-linux-arm64.tar.gz"),
            ("windows", "x86_64", "duckdb-cli-windows-amd64.zip"),
            ("windows", "aarch64", "duckdb-cli-windows-arm64.zip"),
        ] {
            let asset = asset_for(os, arch).unwrap_or_else(|| panic!("no archive for {os}/{arch}"));
            assert_eq!(asset.file, file);
            assert_eq!(asset.binary, if os == "windows" { "duckdb.exe" } else { "duckdb" });
        }
        assert_eq!(asset_for("freebsd", "x86_64"), None);
        assert_eq!(asset_for("linux", "riscv64"), None);
        assert!(this_platform().is_some(), "the machine this is built on has no archive");
    }

    #[test]
    fn every_archive_is_pinned_and_fetched_from_the_release() {
        let mut seen = std::collections::HashSet::new();
        for asset in ASSETS {
            assert_eq!(asset.sha256.len(), 64, "{}", asset.file);
            assert!(asset.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}", asset.file);
            assert!(asset.size > 10_000_000, "{}", asset.file);
            assert!(seen.insert(asset.sha256), "{} shares a hash with another archive", asset.file);
            assert_eq!(url(asset), format!("https://github.com/duckdb/duckdb/releases/download/v{VERSION}/{}", asset.file));
            // `drivers::extract` tells the two archive kinds apart by this.
            assert!(asset.file.ends_with(".zip") || asset.file.ends_with(".tar.gz"));
        }
    }

    #[test]
    fn a_version_is_read_from_what_the_program_prints() {
        assert_eq!(parse_version("v2.0.1 (Cyanoptera) 8d78114e90\n"), Some((2, 0, 1)));
        assert_eq!(parse_version("v1.2.0 5f5512b827"), Some((1, 2, 0)));
        assert_eq!(parse_version("v1.5.0-dev123 abc"), Some((1, 5, 0)));
        assert_eq!(parse_version("v1.4"), Some((1, 4, 0)));
        assert_eq!(parse_version("duckdb: command not found"), None);
        assert_eq!(parse_version(""), None);
        assert!((1, 1, 3) < MINIMUM && (1, 2, 0) >= MINIMUM && (2, 0, 1) >= MINIMUM);
        assert_eq!(parse_version(&format!("v{VERSION}")).map(display), Some(VERSION.to_string()));
    }

    /// The whole install against the real release: the network, the pin, the archive and the
    /// program's first run — into a folder of its own, never the app's.
    ///
    /// `CODEFLOW_DUCKDB_DOWNLOAD=1 cargo test --lib -- --ignored datafiles::engine`
    #[tokio::test]
    #[ignore = "downloads DuckDB (about 20 MB) from its release page: CODEFLOW_DUCKDB_DOWNLOAD=1"]
    async fn the_pinned_release_installs_and_runs_on_this_machine() {
        if std::env::var_os("CODEFLOW_DUCKDB_DOWNLOAD").is_none() {
            return;
        }
        let asset = this_platform().expect("an archive for this machine");
        let root = std::env::temp_dir().join(format!("codeflow-duckdb-install-{}", uuid::Uuid::new_v4().simple()));
        install_asset(None, asset, &root, &CancellationToken::new()).await.expect("the install");

        let program = root.join(VERSION).join(asset.binary);
        assert!(program.is_file());
        assert_eq!(version_of(&program).map(display), Some(VERSION.to_string()));
        assert!(root.join(VERSION).join("installed.json").is_file());
        // The archive is not kept once it is unpacked, and nothing half-done is left behind.
        assert!(!root.join("downloads").join(asset.file).exists());
        assert!(!root.join(".unpacking").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
