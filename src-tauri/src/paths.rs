use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// Where Tauri unpacked the app's bundled resources — today, the trimmed Java runtime and the
/// InterSystems JDBC driver the IRIS datasource needs.
///
/// Recorded at startup rather than resolved on demand because the layers that need it (the
/// `datasource` drivers) are deliberately free of Tauri types: they take a config and return rows,
/// and threading an `AppHandle` down to them just to find a directory would undo that.
static RESOURCE_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Records that directory in its plain form — never Windows' verbatim `\\?\C:\…`.
///
/// Tauri resolves its resource directory from a *canonicalized* `current_exe`, and on Windows
/// `std::fs::canonicalize` always answers with the verbatim prefix. Rust reads that form happily,
/// and so does `CreateProcess`, so it survives every hop inside the app — and then breaks the one
/// consumer that isn't Rust. The JVM in [`crate::datasource::jvm`] parses a leading `\\` as a UNC
/// share, so `\\?\C:\…\iris-bridge.jar` on its classpath names a server called `?`: it opens
/// neither jar, silently drops both entries, and dies with `Could not find or load main class`,
/// which reaches the user as "the bridge stopped running" and names nothing anyone can fix.
///
/// Undone here rather than at that call site because the fault is in the path and not in the JVM:
/// the next resource handed to any program that isn't Rust would hit the same wall.
pub fn set_resource_dir(dir: PathBuf) {
    let _ = RESOURCE_DIR.set(plain(&dir));
}

/// See [`set_resource_dir`]. Nothing at all off Windows, and on it nothing to a path that was
/// already plain.
///
/// `dunce` rather than stripping `\\?\` by hand because the prefix is not always removable: a
/// device path has no plain spelling and must be left alone, and `\\?\UNC\server\share` has one
/// that isn't a prefix strip (`\\server\share`). Getting either wrong would trade this bug for a
/// resource directory that names nothing.
fn plain(dir: &Path) -> PathBuf {
    dunce::simplified(dir).to_path_buf()
}

/// `None` outside a packaged app — a `cargo test` has no Tauri runtime to have set it. Callers
/// treat that as "look for a source checkout instead", not as an error.
pub fn resource_dir() -> Option<&'static Path> {
    RESOURCE_DIR.get().map(PathBuf::as_path)
}

// ---------------------------------------------------------------------------
// The three roots
// ---------------------------------------------------------------------------
//
// Until v1.19 there was one: `C:\CodeFlow` on Windows, `~/CodeFlow` everywhere else, holding the
// database, the user's cloned repositories, the encrypted backups, the caches and the markers all
// together. That was an explicit product requirement, and it bought three things worth naming
// before they are given up, because the reasons are not obvious in hindsight:
//
//   1. The NSIS uninstaller could name the directory. A `.nsh` script cannot ask this crate where
//      the data lives; it needs a string literal, and a fixed path is the easiest literal there is.
//      Given up cheaply: `$LOCALAPPDATA` is an NSIS built-in and `CodeFlow` is just as literal, so
//      the requirement was never really "fixed" — it was "expressible in NSIS", and both are.
//   2. The user could find it. `C:\CodeFlow` is typeable into an Explorer bar; a per-user app
//      directory is not. Replaced by something better: the `app_paths` command plus a "Show in
//      folder" button, which beats a memorised path — and which is *needed* regardless, because
//      the settings screen used to reproduce the platform branch below in TSX and guess.
//   3. It sat outside the user profile. This is the one that was never written down and the only
//      one that is a real loss: on non-persistent VDI, a mandatory profile, or an FSLogix setup
//      that excludes `AppData\Local`, the state root below is discarded at logoff while
//      `C:\CodeFlow` survives. That is what [`HOME_OVERRIDE`] exists for, and what the breadcrumb
//      in `migrate::BREADCRUMB` detects — a file left in the *old* root, which is outside the
//      profile and therefore the only place a "you already migrated" note can survive the night.
//
// What the split buys, which the single directory could not: on Windows the old root was
// machine-wide with no per-user component, so every local account shared one `codeflow.db` —
// including the vault's `kdf_salt` and `dek_wrapped`, readable by anyone with an account on the
// machine. A per-user state root ends that, and it is the actual reason this change exists.
//
// Three roots, and only the first one moved:
//
//   state — app-owned and wipeable. The database, workspaces, chain memory, logs, models, markers.
//   cache — regenerable. Nothing here is worth a byte of migration or backup.
//   user  — the user's own files. Cloned repositories and encrypted backups. Never wiped by a
//           reset, never moved by a migration, and on macOS it is *literally the old root*, which
//           is why `~/CodeFlow` does not disappear from a Mac user's home after upgrading.

/// The folder name every root ends in.
///
/// `CodeFlow`, and not the bundle identifier that Tauri's `app_local_data_dir()` would give
/// (`com.codeflow.app`). The trade is deliberate. This module cannot use Tauri's resolver at all —
/// `run()` migrates the layout before the Tauri builder exists, let alone an `AppHandle`, and the
/// database that `boot_guard::open` opens in `setup` has to be the file that migration wrote — so
/// the path is computed here from `dirs` either way. Given that, the name the
/// user reads when they press "Show in folder" should be the app's name and not its reverse-DNS id.
///
/// The cost is that nothing can assert these agree with what Tauri would answer. The tests at the
/// bottom of this file pin the expected spelling for each platform instead, which is the same
/// guarantee by a different route — and, unlike an assertion inside `.setup()`, one that fires
/// before a release rather than after the migration has already used the other answer.
const APP_DIR: &str = "CodeFlow";

/// Redirects all three roots under one directory, for the two cases the per-OS defaults cannot
/// serve.
///
/// The first is the profile that does not persist (reason 3 above): an administrator points this at
/// a volume that survives logoff and the whole fleet follows, without a per-machine install step.
/// The second is this crate's own tests, which must never be able to touch a developer's real
/// data — though note that the functions worth testing here take their roots as arguments for
/// exactly that reason, and do not read this at all.
///
/// Deliberately one variable and three subdirectories rather than three variables: an admin who
/// redirects the database and forgets the cache gets a layout no code in this app expects, and the
/// failure would surface weeks later as a cache that cannot be written.
const HOME_OVERRIDE: &str = "CODEFLOW_HOME";

/// Which per-OS convention the roots follow.
///
/// Named rather than left to `#[cfg]` at each call site so that [`resolve`] can be asked for a
/// layout it is not running on. That is not a nicety: this is developed on macOS and released for
/// Windows and macOS in parity, and the Windows-only rule below (the cache root *cannot* be
/// `dirs::cache_dir()`) is exactly the kind of thing that gets written once, never executed by its
/// author, and ships broken.
// Every variant is constructed on exactly one platform, and all three by the tests below — which
// is precisely the point, and also why `dead_code` sees only the host's and calls the other two
// unused. Suppressed here rather than per-variant so that adding a fourth platform does not need a
// fourth attribute.
#[allow(dead_code)]
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Layout {
    Windows,
    /// macOS. `~/Library/Application Support` and `~/Library/Caches`.
    Apple,
    /// Linux and the rest. XDG: `~/.local/share` and `~/.cache`. Not a release target today — the
    /// updater manifest names only `darwin-aarch64` and `windows-x86_64` — but it is what a
    /// `cargo test` on a CI runner resolves to, so it has to be a real answer and not a panic.
    Xdg,
}

impl Layout {
    /// The layout of the machine this build is running on.
    pub const fn host() -> Self {
        #[cfg(target_os = "windows")]
        {
            Layout::Windows
        }
        #[cfg(target_os = "macos")]
        {
            Layout::Apple
        }
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        {
            Layout::Xdg
        }
    }
}

/// The three directories, plus whether they were resolved or guessed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Roots {
    pub state: PathBuf,
    pub cache: PathBuf,
    pub user: PathBuf,
    /// `false` when the user's home directory could not be determined and the roots below are a
    /// fallback under the temp directory.
    ///
    /// This exists because of what the old code did in the same situation: `dirs::home_dir()`
    /// returning `None` produced `PathBuf::from(".").join("CodeFlow")` — a *relative* path, so the
    /// database landed in whatever the process working directory happened to be, silently, with a
    /// different answer every launch. The most plausible origin of the zero-byte
    /// `CodeFlowcodeflow.db` that sat in this repository's root since its first commit is exactly
    /// that path being concatenated rather than joined.
    ///
    /// A temp directory is at least absolute and consistent within a session. It is still wrong,
    /// which is why [`crate::requirements`] reports it as a failed check by name instead of letting
    /// the app come up and quietly lose the user's work at the next reboot.
    pub resolved: bool,
}

/// The OS-provided directories [`resolve`] builds on, injected rather than read.
struct Bases {
    /// `dirs::data_local_dir()` — `%LOCALAPPDATA%`, `~/Library/Application Support`,
    /// `~/.local/share`.
    data_local: Option<PathBuf>,
    /// `dirs::cache_dir()` — `%LOCALAPPDATA%`, `~/Library/Caches`, `~/.cache`.
    os_cache: Option<PathBuf>,
    /// `dirs::home_dir()` — on Windows this is `%USERPROFILE%`.
    home: Option<PathBuf>,
}

/// Builds the three roots from an override, the OS directories and a layout.
///
/// Pure, and every input is a parameter. That is the whole point: the rules below are per-platform
/// and one of them is counter-intuitive enough that reading the code is not sufficient assurance.
fn resolve(layout: Layout, override_home: Option<PathBuf>, bases: &Bases) -> Roots {
    if let Some(home) = override_home {
        // Subdirectories rather than the bare directory for all three, so that pointing the
        // override at an existing folder full of something else cannot merge the app's state into
        // it — and so that `state`, `cache` and `user` stay distinguishable when an admin looks.
        return Roots {
            state: home.join("state"),
            cache: home.join("cache"),
            user: home.join("user"),
            resolved: true,
        };
    }

    let state = bases.data_local.as_ref().map(|d| d.join(APP_DIR));

    // The Windows rule, and the reason `Layout` exists as a parameter: there,
    // `dirs::cache_dir()` and `dirs::data_local_dir()` are *the same directory* —
    // `%LOCALAPPDATA%`. Deriving the cache root from it would put `pr-link-reviews/` next to
    // `codeflow.db` and make "purge the cache" and "wipe the state" the same operation, silently,
    // on one platform only. So on Windows the cache is a subdirectory of the state root and says
    // so; on macOS and Linux the OS genuinely separates them and we use what it gives.
    let cache = match layout {
        Layout::Windows => state.as_ref().map(|s| s.join("cache")),
        Layout::Apple | Layout::Xdg => bases.os_cache.as_ref().map(|c| c.join(APP_DIR)),
    };

    // The same expression on every platform, and on macOS and Linux it is *the old root*: on
    // Windows `dirs::home_dir()` is `%USERPROFILE%`, so this is `%USERPROFILE%\CodeFlow` there and
    // `~/CodeFlow` elsewhere. Keeping the user's repositories and backups under a name they already
    // recognise is the point; a migration that made `~/CodeFlow` vanish would look like data loss
    // even though it was not.
    let user = bases.home.as_ref().map(|h| h.join(APP_DIR));

    match (state, cache, user) {
        (Some(state), Some(cache), Some(user)) => Roots { state, cache, user, resolved: true },
        _ => {
            // See `Roots::resolved`. Absolute and stable within the session, reported as a failure,
            // and never a relative path.
            let base = std::env::temp_dir().join(APP_DIR);
            Roots {
                state: base.join("state"),
                cache: base.join("cache"),
                user: base.join("user"),
                resolved: false,
            }
        }
    }
}

/// The roots for this process, resolved once.
///
/// Cached because the migration, the requirements probe and `boot_guard::open` all ask before the
/// window exists, and an environment variable that changed mid-session would give three different
/// answers to three callers that must agree.
fn roots() -> &'static Roots {
    static ROOTS: OnceLock<Roots> = OnceLock::new();
    ROOTS.get_or_init(|| {
        let override_home = std::env::var_os(HOME_OVERRIDE)
            .map(PathBuf::from)
            .filter(|p| !p.as_os_str().is_empty());
        resolve(
            Layout::host(),
            override_home,
            &Bases {
                data_local: dirs::data_local_dir(),
                os_cache: dirs::cache_dir(),
                home: dirs::home_dir(),
            },
        )
    })
}

/// App-owned and wipeable: the database, workspaces, chain memory, logs, models, markers.
///
/// `%LOCALAPPDATA%\CodeFlow` · `~/Library/Application Support/CodeFlow` · `~/.local/share/CodeFlow`
pub fn state_dir() -> PathBuf {
    roots().state.clone()
}

/// Regenerable. Nothing here is worth migrating or backing up, and deleting all of it while the app
/// is closed must be a no-op the user cannot notice.
///
/// `%LOCALAPPDATA%\CodeFlow\cache` · `~/Library/Caches/CodeFlow` · `~/.cache/CodeFlow`
pub fn cache_dir() -> PathBuf {
    roots().cache.clone()
}

/// The user's own files: cloned repositories and encrypted backups. Never wiped by a reset, never
/// moved by a migration.
///
/// `%USERPROFILE%\CodeFlow` · `~/CodeFlow`
pub fn user_dir() -> PathBuf {
    roots().user.clone()
}

/// `false` when the roots above are the temp-directory fallback. See [`Roots::resolved`].
pub fn roots_resolved() -> bool {
    roots().resolved
}

/// The single directory this app used before v1.19, and the source a migration reads.
///
/// Still hardcoded, and it has to be: its whole purpose is to name where the data used to be, so
/// it cannot be derived from anything that has since changed. On macOS and Linux this is the same
/// path as [`user_dir`] — the old root is not going anywhere, it is being *narrowed* to the
/// repositories and backups it already held.
pub fn legacy_base_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        PathBuf::from(r"C:\CodeFlow")
    }
    #[cfg(not(target_os = "windows"))]
    {
        // Deliberately not the `.` fallback the old code had — see `Roots::resolved`. A machine
        // with no resolvable home has no legacy directory worth finding either.
        dirs::home_dir()
            .map(|h| h.join(APP_DIR))
            .unwrap_or_else(|| std::env::temp_dir().join("CodeFlow-legacy-unresolved"))
    }
}

// --------------------------------------------------------------- state root

pub fn db_path() -> PathBuf {
    state_dir().join("codeflow.db")
}

/// The application log. Written by [`crate::applog`], and — unlike every previous version of this
/// directory — actually written to: for years `logs/` was created on every launch and had no writer
/// at all, which is why a failed storage migration on someone else's machine had to be diagnosed
/// from a screenshot.
pub fn logs_dir() -> PathBuf {
    state_dir().join("logs")
}

/// Downloaded model weights, for the local completion engine.
///
/// Nothing calls this yet: the engine is a later release, and this path is landed now so that
/// arriving with several gigabytes of weights does not mean reopening the layout, the reset plan
/// and the uninstaller a second time. The exclusion below is the part that had to exist today.
///
/// Under the state root because they are app data: the user did not author them and a redownload
/// reproduces them exactly. But they are also multi-gigabyte, so they are the one thing under this
/// root that a reset must NOT delete — see [`wipe_plan`], and the test that pins it. Deleting all
/// models is its own action with its own measured size in its own place.
pub fn models_dir() -> PathBuf {
    state_dir().join("models")
}

/// The knowledge index (`crate::knowledge::index`): passages, their full-text index and the vectors
/// the embedder made of them.
///
/// **State and not cache**, though everything in it can be rebuilt: rebuilding the vectors of a large
/// workspace is hours of embedder time, and a cache's contract is that deleting it is a no-op the
/// user cannot notice. It lived under [`cache_dir`] through 2.9.2, where «Liberar caché» and the OS's
/// own cleaners could take it — the user lost 46k vectors that way (2026-11-23). Never backed up (the
/// backup is the database and the repositories, not this root) and taken by a reset like the rest.
pub fn knowledge_dir() -> PathBuf {
    state_dir().join("knowledge")
}

/// The Reviewer's own corner: the JDK, SonarQube and its scanner it downloads on demand, the local
/// server's data and logs, and each project's last results. See `crate::reviewer`.
///
/// App data like the JDBC drivers beside it — nothing here was authored by the user, and a download
/// brings the binaries back exactly — so it lives under the state root and a reset may take it.
pub fn reviewer_dir() -> PathBuf {
    state_dir().join("reviewer")
}

/// The quality profiles CodeFlow keeps for repositories (`crate::harness::files`), one file per
/// repository: kept here, out of the working copy, so a profile never reaches a commit or a push.
///
/// State, not cache: a lost profile undoes a person's approval. A reset takes it with the database
/// that holds the approvals.
pub fn harness_profiles_dir() -> PathBuf {
    state_dir().join("harness").join("profiles")
}

/// The clones of the reference repositories (`crate::refrepos`), one folder per repository id.
///
/// Under the state root: the app made them and a clone brings any of them back, so a reset may take
/// them — the list of what to clone is in the database and survives it in a backup.
pub fn reference_repos_dir() -> PathBuf {
    state_dir().join("reference-repos")
}

/// Where a workspace's skills (installed via `npx skills add`) live before being synced
/// into whichever project is actually being reviewed — the canonical, workspace-scoped copy.
pub fn workspace_skills_dir(workspace_id: &str) -> PathBuf {
    state_dir().join("workspaces").join(workspace_id).join("skills")
}

/// Where one chain's memory notes actually live.
///
/// Consolidated here rather than in a repository for the same reason the skills are: a repository
/// can be deleted, moved or renamed, and a chain's record of what it did should not go with it.
/// What each repository gets is a *mirror* — see `chain_memory`.
pub fn chain_memory_dir(chain_id: &str) -> PathBuf {
    state_dir().join("chain-memory").join(chain_id)
}

/// One throwaway SQLite database per DBML diagram — the scratch data you type into the Datos
/// surface to find out whether the model you are drawing actually holds rows.
///
/// **State and not cache**, and the cache contract is what settles it: "regenerable; deleting it
/// with the app closed must be a no-op the user cannot notice" (see the roots above). Fixtures
/// typed by hand are neither. They are not backed up and not versioned either — a schema version
/// resurrecting rows written against a different schema is a data-loss bug wearing a recovery
/// button — so this sits under the state root and outside every sync path, and `wipe_plan` reaches
/// it for free because it removes every entry under `state_dir()`.
pub fn sandbox_dir() -> PathBuf {
    state_dir().join("dbml-sandbox")
}

/// One diagram's scratch database. Named by `diagrams.id`, which is what makes the sweep possible:
/// a file whose stem is not a row in `diagrams` has no owner and is deleted at launch.
pub fn sandbox_path(diagram_id: &str) -> PathBuf {
    sandbox_dir().join(format!("{diagram_id}.sqlite"))
}

/// What Flujos executions leave on disk: one folder per run, holding each node's input and output
/// (gzipped JSON), the run's log and the scratch folder its scripts are written to. The rows in
/// `flow_runs` are the index; this is the data.
///
/// **State and not cache**: an execution is a record somebody may be reading to find out why a
/// nightly job failed, and deleting it is retention's decision (`flows::runs::prune`), not a
/// cleaner's. Not backed up — see `NEVER_BACKED_UP`.
pub fn flow_runs_dir() -> PathBuf {
    state_dir().join("flow-runs")
}

/// Flujos' own vector store (the "Base vectorial" node's local store): one SQLite file, its rows
/// keyed by workspace and collection.
///
/// **State and not cache**: each vector is a paid embedding call to make again. Kept out of the
/// main database because it grows with every document a flow stores, and out of backups for the
/// same reason — it is rebuilt from the documents it was made from.
pub fn flow_vectors_path() -> PathBuf {
    state_dir().join("flow-vectors.sqlite")
}

/// The working directory a conversation that is about **no repository** runs its engine in.
///
/// Every CLI this app drives takes a `cwd`, and none of them takes "nowhere". Left unset the
/// process inherits CodeFlow's own working directory — which on a packaged macOS build is `/`, and
/// on a `cargo run` is this source checkout. Either is a real tree full of real files that a model
/// with `Read`, `Grep` and `Glob` will happily wander into, and the second one is the app's own
/// source. So a repo-less chat is given a directory that is deliberately, permanently empty: it is
/// not a sandbox (see [`crate::commands::chat_cmd`] on why nothing here can be), but it is at least
/// somewhere where "list the files around you" has a true and uninteresting answer.
///
/// **One directory per conversation**, which it did not used to be. The old shared `chat-scratch`
/// was right while the premise held — "the chat writes no files, so there is nothing to keep
/// apart" — and file generation is exactly the change that ends it. The moment a turn can produce
/// an `informe.xlsx`, one shared folder means every conversation sees every other conversation's
/// output, a follow-up question reads the wrong file, and "what did *this* chat make?" has no
/// answer. [`sandbox_dir`] is per-diagram for the same reason, one feature earlier.
///
/// **Stable across turns, deliberately.** Not a fresh directory per turn: "now add a column to
/// that spreadsheet" is the second half of the feature, and it only works if the file the previous
/// turn wrote is still in front of the engine.
///
/// **State and not cache**, for the same reason [`sandbox_dir`] is: `cache_dir`'s contract is that
/// deleting it with the app closed is a no-op nobody notices, and these are files the user was
/// shown and offered — a cleaner is not free to take them. `wipe_plan` reaches it for free, since
/// it removes every entry under the state root.
///
/// Created lazily by the caller — a folder that appears on first launch for a feature the user has
/// not opened is the app deciding what they are working on.
pub fn chat_outputs_dir() -> PathBuf {
    state_dir().join("chat-outputs")
}

/// One conversation's working directory. The id is a UUID this app minted, so it needs no
/// sanitising to be a safe path segment — and it is checked at the command boundary anyway, for the
/// reason [`chat_conversation_attachments_dir`] gives.
pub fn chat_conversation_outputs_dir(conversation_id: &str) -> PathBuf {
    chat_outputs_dir().join(conversation_id)
}

/// Where a conversation's attached files live, one directory per conversation.
///
/// **Copies, not references.** An attachment is copied in rather than pointed at, for two reasons
/// that both bite in practice: the user is free to move or delete the original the moment after
/// attaching it, and several of these CLIs are given a restricted view of the filesystem, so a path
/// in the user's Downloads folder is not necessarily a path the engine may read. A copy under the
/// app's own state root is reachable and cannot be pulled out from under a conversation.
///
/// **The lifetime is the conversation, not the turn**, which is the non-obvious part. Deleting the
/// file as soon as the model has read it is the tidier-sounding rule and it is wrong: the next turn
/// may well re-read it. On a resuming engine the earlier read is still in the session transcript so
/// it *often* does not need to — but "often" is not a guarantee, and Cline cannot resume at all, so
/// it re-sends the whole context every turn and a path that has since vanished fails outright.
/// A model asked to read a file that is no longer there produces either an error mid-answer or a
/// confident guess, and neither is worth the disk space saved.
///
/// So they are removed with the conversation ([`crate::db::chat_queries::delete_conversation`]'s
/// caller), and anything left behind by a crash or by a deletion that happened while the app was
/// closed is collected by the startup sweep. State and not cache, for the same reason
/// [`chat_outputs_dir`] is.
pub fn chat_attachments_dir() -> PathBuf {
    state_dir().join("chat-attachments")
}

/// One conversation's attachment directory. The id is a UUID minted by this app, so it needs no
/// sanitising to be a safe path segment — but it is checked anyway at the command boundary, because
/// "this id always comes from us" is exactly the kind of invariant that stops being true quietly.
pub fn chat_conversation_attachments_dir(conversation_id: &str) -> PathBuf {
    chat_attachments_dir().join(conversation_id)
}

/// Where the images attached in the **repository chat** (the assistant panel) live.
///
/// A sibling root rather than a share of [`chat_attachments_dir`], for the sweep's sake again: that
/// root's sweep keeps only the chat workspace's conversations, and a panel conversation is a row in
/// `activity_log`, which it does not read — so its folder would be collected on the next launch.
/// Files attached to a goal for agents, a team run or a board card — see `crew_attach_file`.
pub fn crew_attachments_dir() -> PathBuf {
    state_dir().join("crew-attachments")
}

pub fn repo_chat_attachments_dir() -> PathBuf {
    state_dir().join("repo-chat-attachments")
}

/// One repository conversation's images. Checked at the command boundary, like the others.
pub fn repo_chat_conversation_attachments_dir(conversation_id: &str) -> PathBuf {
    repo_chat_attachments_dir().join(conversation_id)
}

/// Where a *project's* shared context files live — the PDFs and documents attached to a group
/// rather than to one conversation.
///
/// A sibling root rather than a subfolder of [`chat_attachments_dir`], and the reason is the sweep:
/// that one deletes any directory whose name is not a live conversation id, and a group id sitting
/// among them would be collected on the first launch after it was created. Two roots, two sweeps,
/// neither able to mistake the other's folders for garbage.
pub fn chat_group_context_dir(group_id: &str) -> PathBuf {
    state_dir().join("chat-group-context").join(group_id)
}

/// The root of the above, for the orphan sweep.
pub fn chat_group_context_root() -> PathBuf {
    state_dir().join("chat-group-context")
}

/// Where a file attached **before the conversation exists** waits.
///
/// The empty state has a composer in it, so the first message is what mints the row — which left
/// the paperclip with nothing to copy into and a disabled button explaining that you had to send
/// something first. A document is very often the reason somebody starts a chat at all, so instead
/// of moving the row's creation earlier (an abandoned welcome screen would leave an empty
/// conversation in the sidebar every time) the file is staged here and *moved* into the
/// conversation the first message creates. See `commands::chat_attach::chat_adopt_pending_attachments`.
///
/// A sibling root rather than a folder among the conversations', for the reason
/// [`chat_group_context_dir`] gives and one more: that sweep deletes any directory whose name is
/// not a live conversation id, **every window runs it at startup**, and a staging folder is by
/// definition not a conversation yet — so a satellite opened while somebody was still typing their
/// first message would collect the file out from under them. Two roots, and this one is swept by
/// age instead of by owner, because it has no owner to ask about.
pub fn chat_pending_attachments_root() -> PathBuf {
    state_dir().join("chat-pending-attachments")
}

/// One staging directory. The id is a UUID this window minted for its own composer and is checked
/// at the command boundary like every other id that arrives over IPC.
pub fn chat_pending_attachments_dir(pending_id: &str) -> PathBuf {
    chat_pending_attachments_root().join(pending_id)
}

/// A "please wipe everything" request has to be handled on the *next* launch, before the
/// database is opened — deleting `codeflow.db` out from under this process's own open SQLite
/// connection would fail on Windows (can't remove a file that's still locked open). Requesting
/// a reset just drops this marker and quits; `run()` checks for it first thing on startup, when
/// nothing has touched the directory yet, and deletes it then.
pub fn reset_marker_path() -> PathBuf {
    state_dir().join(".reset-pending")
}

/// Records which on-disk layout the state root holds, and is the single authority on whether the
/// migration from [`legacy_base_dir`] has run.
///
/// A file rather than a row in `app_settings`, because it answers a question asked *about* the
/// database — including the case where the database is the thing that failed to arrive.
///
/// Dot-prefixed and named for what it is, deliberately not `layout.json`: the manifest's absence
/// means "copy the old database over whatever is here", so a name that another feature would
/// plausibly reach for (window layout is the obvious one, and `window_state` already persists
/// geometry) is a name that can get a user's data overwritten by a filename collision. For the
/// same reason [`crate::migrate`] requires a magic field inside and treats a file that parses
/// without one as an unknown occupant to abort on, not as an absent manifest to migrate over.
pub fn layout_manifest_path() -> PathBuf {
    state_dir().join(".codeflow-layout.json")
}

/// The phone server's TLS certificate and its private key (`remotectl::tls`).
///
/// State, not cache: losing it is not free — every paired phone has accepted *this* certificate,
/// and a new one means each of them showing the warning again. Not user data either, and a reset
/// taking it is right: a fresh certificate is minted on the next start, which is what "reset"
/// promises. Never in a backup — the key is this machine's identity, not configuration.
pub fn remote_tls_dir() -> PathBuf {
    state_dir().join("remote-tls")
}

// --------------------------------------------------------------- cache root

/// The cached login `PATH`.
///
/// Cache and not state: losing it costs one slow launch while `shell_env` re-probes a login shell,
/// which is the definition of regenerable. It moved out of the state root when the roots split, and
/// lost its leading dot on the way — inside a directory that exists only for caches there is
/// nothing to hide it from.
///
/// Not on Windows: `shell_env` probes no login shell there and keeps no cache, so its one caller is
/// configured out and this goes with it.
#[cfg(not(target_os = "windows"))]
pub fn shell_path_cache() -> PathBuf {
    cache_dir().join("shell-path")
}

/// Per-pull-request working copies of a review opened from a link: the rendered overview and the
/// diff, both re-fetched from the host on demand.
///
/// Cache, and the only genuinely unbounded thing under any of these roots — one directory per
/// (host, owner, repo, number) ever reviewed from a link, never swept. Being under the cache root
/// at least means "reclaim this" is now an operation that exists.
pub fn pr_link_review_dir(slug: &str) -> PathBuf {
    cache_dir().join("pr-link-reviews").join(slug)
}

// ---------------------------------------------------------------- user root

/// Default destination root for repositories cloned from within CodeFlow.
///
/// The *default*: `commands::repos::default_clone_dir` prefers an `app_settings.clone_root` row
/// when one exists, which is how a Windows user who already had clones under `C:\CodeFlow\repos`
/// keeps them exactly where they are. This module cannot read that row — it runs before the
/// database is open — so the split is deliberate rather than an oversight.
pub fn clone_root() -> PathBuf {
    user_dir().join("repos")
}

/// Where an agent task's own worktree goes: `<user dir>/worktrees/<repository>/<folder>`.
///
/// Under the user's root and not the state root, because a worktree holds work — uncommitted edits
/// an agent made and nobody has reviewed yet — and the state root is the one a reset wipes.
pub fn agent_worktree_dir(repo_name: &str, folder: &str) -> PathBuf {
    let safe = |s: &str| -> String {
        let out: String = s.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' }).collect();
        let out = out.trim_matches(|c| c == '.' || c == '-').to_string();
        if out.is_empty() { "repo".to_string() } else { out }
    };
    user_dir().join("worktrees").join(safe(repo_name)).join(safe(folder))
}

/// Default destination for encrypted backups.
///
/// Also only the default; `backup_settings.folder` overrides it. Note the asymmetry with
/// [`clone_root`] on a Windows machine upgrading from the shared `C:\CodeFlow`: an existing
/// `repos` directory is adopted where it stands, an existing `Backups` directory is *not*. Cloned
/// repositories may hold uncommitted work and moving or abandoning them would be the worse harm,
/// while a shared backup folder is one of the bugs this change exists to fix — every account wrote
/// the same `codeflow-backup.cfbackup` filename into it and the five-copy prune evicted whoever
/// wrote last, with each file sealed by a passphrase only its own author's credential store holds.
/// The old files are left alone; a new backup lands in the per-user folder within the interval.
pub fn backups_dir() -> PathBuf {
    user_dir().join("Backups")
}

// -------------------------------------------------------------- bookkeeping

/// Creates the directories that must exist before anything else runs.
///
/// Only these: the roots plus the two that something writes into unconditionally on a normal
/// launch. Everything else under the state root (`workspaces/`, `chain-memory/`, `models/`) is
/// created at its own call site when first needed, which is why a migration must enumerate what is
/// actually on disk rather than trusting this list — the previous version of this function created
/// three of seven directories and reading it was a good way to lose four of them.
pub fn ensure_dirs() -> std::io::Result<()> {
    std::fs::create_dir_all(state_dir())?;
    std::fs::create_dir_all(cache_dir())?;
    std::fs::create_dir_all(logs_dir())?;
    // The user root, but not `repos`/`Backups` inside it: those are created when the user first
    // clones or first backs up, and an empty `Backups` folder that the user never asked for reads
    // as the app having done something.
    std::fs::create_dir_all(user_dir())?;
    std::fs::create_dir_all(clone_root())?;
    Ok(())
}

/// What "Reset app data" deletes, and what it deliberately leaves.
///
/// Enumerated rather than expressed as `remove_dir_all(root)`, which is what it used to be and
/// which is the bug: the single old root held the user's cloned repositories and every encrypted
/// backup, so a reset destroyed working copies with uncommitted work and, in the same sweep, the
/// only artefacts that could have recovered from it — while the confirmation text listed neither.
///
/// Two rules, and both are enforced by tests below rather than by care:
///   * the user root is never a target, at any depth;
///   * `models/` survives, because a reset is not a reason to re-download several gigabytes.
pub struct WipePlan {
    /// Deleted recursively, in this order. Paths that do not exist are skipped by the caller.
    pub remove: Vec<PathBuf>,
    /// Named in the confirmation text as surviving, so the user can see what a reset is *not*.
    pub kept: Vec<PathBuf>,
}

/// Builds the plan for a given pair of roots.
///
/// Takes the roots as arguments so a test can point it at a directory tree it built, and reads the
/// state root because the exclusion of `models/` can only be expressed as "everything except", and
/// "everything" is a fact about the disk rather than about this file.
pub fn wipe_plan_for(state: &Path, cache: &Path) -> WipePlan {
    let models = state.join("models");
    let mut remove = Vec::new();

    match std::fs::read_dir(state) {
        Ok(entries) => {
            for entry in entries.flatten() {
                let path = entry.path();
                if path == models {
                    continue;
                }
                remove.push(path);
            }
        }
        // An unreadable state root means there is nothing here to delete. Reporting an empty plan
        // is right: the caller's next step is the requirements probe, which will say why.
        Err(_) => {}
    }
    remove.sort();

    // The whole cache root, not its entries: there is nothing inside it to preserve, and taking the
    // directory itself means a stale subdirectory from a previous version goes with it.
    //
    // Only if the loop above did not already name it, which on Windows it did: there the cache root
    // *is* a subdirectory of the state root (see `resolve`), so the two halves of this function
    // overlap on exactly one platform. Pushing it twice would be harmless — the caller skips paths
    // that no longer exist — but a plan that lists a directory twice is a plan that reads as a bug
    // to whoever prints it next to a size.
    if !remove.iter().any(|already| already == cache) {
        remove.push(cache.to_path_buf());
    }

    WipePlan { remove, kept: vec![models] }
}

/// The plan for this process's roots.
pub fn wipe_plan() -> WipePlan {
    wipe_plan_for(&state_dir(), &cache_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bases() -> Bases {
        Bases {
            data_local: Some(PathBuf::from("/LOCAL")),
            os_cache: Some(PathBuf::from("/CACHE")),
            home: Some(PathBuf::from("/HOME")),
        }
    }

    fn scratch(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cf-paths-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// The exact directory Tauri hands back from a packaged Windows install, and the exact reason
    /// IRIS could not connect from one: the prefix rode along into every jar on the JVM's
    /// classpath, which cannot carry it.
    #[test]
    #[cfg(windows)]
    fn a_verbatim_resource_dir_is_recorded_plainly() {
        let recorded = plain(Path::new(r"\\?\C:\Users\someone\AppData\Local\CodeFlow"));
        assert_eq!(
            recorded,
            Path::new(r"C:\Users\someone\AppData\Local\CodeFlow")
        );
        // What the IRIS driver actually builds from it, which is where the prefix did its damage.
        let jar = recorded.join("iris").join("iris-bridge.jar");
        assert!(!jar.to_string_lossy().starts_with(r"\\?\"), "{}", jar.display());
    }

    /// A path that never had the prefix is handed back untouched — every macOS and Linux resource
    /// directory, and a Windows one that already arrived plain.
    #[test]
    fn a_plain_path_is_left_alone() {
        let untouched = state_dir().join("resources");
        assert_eq!(plain(&untouched), untouched);
    }

    /// The Windows layout, asserted from whatever machine happens to be running the suite. This is
    /// the test that exists because the author develops on macOS: the rule it pins — that the cache
    /// root is a *subdirectory of the state root* and not `dirs::cache_dir()` — is only wrong on
    /// Windows, where `dirs::cache_dir()` is `%LOCALAPPDATA%` and would collapse the two roots into
    /// one.
    #[test]
    fn the_windows_cache_root_never_collapses_into_the_state_root() {
        let r = resolve(Layout::Windows, None, &bases());
        assert_eq!(r.state, Path::new("/LOCAL/CodeFlow"));
        assert_eq!(r.cache, Path::new("/LOCAL/CodeFlow/cache"));
        assert_ne!(r.state, r.cache, "the two roots must never be the same directory");
        assert!(r.resolved);
    }

    /// macOS, where the OS does separate the two and we take what it gives.
    #[test]
    fn the_apple_layout_uses_the_separate_caches_directory() {
        let r = resolve(Layout::Apple, None, &bases());
        assert_eq!(r.state, Path::new("/LOCAL/CodeFlow"));
        assert_eq!(r.cache, Path::new("/CACHE/CodeFlow"));
    }

    /// The user root is the same expression everywhere, and on macOS it is the pre-v1.19 directory
    /// unchanged — which is the promise that `~/CodeFlow` does not vanish from a Mac after
    /// upgrading.
    #[test]
    fn the_user_root_is_the_old_root_on_apple_and_xdg() {
        for layout in [Layout::Windows, Layout::Apple, Layout::Xdg] {
            assert_eq!(resolve(layout, None, &bases()).user, Path::new("/HOME/CodeFlow"));
        }
        #[cfg(not(target_os = "windows"))]
        assert_eq!(user_dir(), legacy_base_dir());
    }

    /// An unresolvable home never produces a relative path. The old code's answer here was
    /// `./CodeFlow`, which put the database wherever the process happened to be started from.
    #[test]
    fn an_unresolvable_home_is_absolute_and_reported() {
        let r = resolve(
            Layout::Apple,
            None,
            &Bases { data_local: None, os_cache: None, home: None },
        );
        assert!(!r.resolved, "the fallback must announce itself");
        for root in [&r.state, &r.cache, &r.user] {
            assert!(root.is_absolute(), "{} is relative", root.display());
        }
    }

    /// The override moves all three roots together, so an admin cannot end up with the database on
    /// a persisted volume and the cache on one that is discarded.
    #[test]
    fn the_override_moves_every_root() {
        let r = resolve(Layout::Windows, Some(PathBuf::from("/vol/persisted")), &bases());
        assert_eq!(r.state, Path::new("/vol/persisted/state"));
        assert_eq!(r.cache, Path::new("/vol/persisted/cache"));
        assert_eq!(r.user, Path::new("/vol/persisted/user"));
        for root in [&r.state, &r.cache, &r.user] {
            assert!(
                root.starts_with("/vol/persisted"),
                "{} escaped the override",
                root.display()
            );
        }
    }

    /// The reset must not delete downloaded weights. Several gigabytes, one confirmation dialog,
    /// and no way to tell from the dialog that it was about to happen.
    #[test]
    fn a_reset_keeps_the_models_directory() {
        let state = scratch("wipe-state");
        let cache = scratch("wipe-cache");
        for name in ["codeflow.db", "codeflow.db-wal"] {
            std::fs::write(state.join(name), b"").unwrap();
        }
        for name in ["models", "workspaces", "chain-memory", "logs"] {
            std::fs::create_dir_all(state.join(name)).unwrap();
        }

        let plan = wipe_plan_for(&state, &cache);

        assert!(
            !plan.remove.contains(&state.join("models")),
            "models were in the wipe set: {:?}",
            plan.remove
        );
        assert!(plan.kept.contains(&state.join("models")));
        for name in ["codeflow.db", "codeflow.db-wal", "workspaces", "chain-memory", "logs"] {
            assert!(
                plan.remove.contains(&state.join(name)),
                "{name} survived a reset"
            );
        }
        assert!(plan.remove.contains(&cache), "the cache root survived a reset");

        std::fs::remove_dir_all(&state).ok();
        std::fs::remove_dir_all(&cache).ok();
    }

    /// The bug this whole enumeration exists to fix: a reset used to be
    /// `remove_dir_all(base_dir())`, and the user's cloned repositories and every encrypted backup
    /// were inside it.
    #[test]
    fn a_reset_never_touches_the_user_root() {
        let roots = resolve(Layout::Apple, None, &bases());
        let plan = wipe_plan_for(&roots.state, &roots.cache);
        for target in &plan.remove {
            assert!(
                !target.starts_with(&roots.user),
                "{} is inside the user root",
                target.display()
            );
        }
        // And the two things it holds, named explicitly so that moving them later without moving
        // this test is not possible.
        for user_owned in [roots.user.join("repos"), roots.user.join("Backups")] {
            assert!(
                !plan.remove.iter().any(|t| user_owned.starts_with(t)),
                "{} was reachable from the wipe set",
                user_owned.display()
            );
        }
    }

    /// Every path this module hands out lands in the root it is documented to land in. Written as
    /// one test over the whole surface because the failure it guards against is a single
    /// copy-pasted `state_dir()` in a function whose doc comment says cache.
    #[test]
    fn every_path_sits_under_the_root_its_doc_comment_claims() {
        let state = state_dir();
        let cache = cache_dir();
        let user = user_dir();

        for p in [
            db_path(),
            logs_dir(),
            models_dir(),
            knowledge_dir(),
            reference_repos_dir(),
            workspace_skills_dir("w1"),
            chain_memory_dir("c1"),
            reset_marker_path(),
            layout_manifest_path(),
        ] {
            assert!(p.starts_with(&state), "{} is not under the state root", p.display());
        }
        #[cfg(not(target_os = "windows"))]
        assert!(shell_path_cache().starts_with(&cache), "the shell PATH cache is not under the cache root");
        let reviews = pr_link_review_dir("github-a-b-1");
        assert!(reviews.starts_with(&cache), "{} is not under the cache root", reviews.display());
        for p in [clone_root(), backups_dir()] {
            assert!(p.starts_with(&user), "{} is not under the user root", p.display());
        }
    }
}
