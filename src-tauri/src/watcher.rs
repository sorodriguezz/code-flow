use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::channel;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::remotectl::RemoteCtl;

/// The main window's claim on a repository, as one holder among several.
///
/// `src/App.tsx` watches whichever project is active and releases it when that changes. The main
/// window keeps this historical name; every other window claims under [`window_holder`].
pub const DESKTOP_HOLDER: &str = "desktop-window";

/// The claim a window makes, derived from its label so no window can make one for another.
///
/// Satellites got one when a detached repository window turned out never to watch its repository
/// at all: only the main window called `start_watching`, so Changes, the graph and the editor in a
/// repository window never saw an edit made anywhere else — an agent's, a terminal's, a phone's.
pub fn window_holder(label: &str) -> String {
    if label == "main" {
        DESKTOP_HOLDER.to_string()
    } else {
        format!("window:{label}")
    }
}

/// The window behind a holder, when the holder is a window's.
fn holder_window(holder: &str) -> Option<&str> {
    if holder == DESKTOP_HOLDER {
        Some("main")
    } else {
        holder.strip_prefix("window:")
    }
}

/// A paired device's claim, namespaced so it can never collide with [`DESKTOP_HOLDER`] and so
/// [`watched_by_a_device`] can tell the two apart by inspection.
pub fn device_holder(device_id: &str) -> String {
    format!("device:{device_id}")
}

fn is_device_holder(holder: &str) -> bool {
    holder.starts_with("device:")
}

/// One native watcher and everyone who currently depends on it.
struct Watched {
    /// Never read, and that is the whole of its job: dropping this value is what stops the native
    /// watcher, and dropping the channel sender it owns is what ends the thread below. Removing
    /// the entry from the map is therefore the teardown, with nothing to call.
    _watcher: RecommendedWatcher,
    /// [`DESKTOP_HOLDER`] and/or one [`device_holder`] per paired device looking at this repo.
    holders: HashSet<String>,
}

/// One native watcher per currently-open repo, **reference counted by holder**.
///
/// # Why holders and not a plain map
///
/// The desktop window is no longer the only thing that wants a repository watched. A paired phone
/// drives this same process and reads the same working copy, and until it could ask for a watcher
/// of its own it was watching whatever the desk happened to have open — so a phone on another
/// project saw no filesystem events at all.
///
/// Counting is what makes that safe to add. `src/App.tsx` releases its watcher on every project
/// change, unconditionally; without holders that teardown would silently stop the watcher a phone
/// on the same repository is depending on, which is a worse bug than the one being fixed. Each
/// party names itself, and the watcher goes away when the last of them lets go.
#[derive(Default)]
pub struct WatcherRegistry(Mutex<HashMap<String, Watched>>);

#[derive(Clone, Serialize)]
struct RepoChangedEvent {
    repo_path: String,
    /// Whether anything under `.git` changed since the last emit (or what changed is not known).
    /// A reader that only shows the working tree has nothing to reload when this is `false`: the
    /// commits, branches, stashes and remotes are where they were.
    git_meta: bool,
}

/// Whether `path` is inside the repository's `.git`.
fn is_git_meta(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).unwrap_or(path).components().any(|c| matches!(c, Component::Normal(s) if s == ".git"))
}

/// What the repository's own ignore rules say about a path that changed.
///
/// [`IGNORED_DIRS`] is seven names. A build that writes `bin/`, `obj/`, `out/`, `.gradle/` or
/// `coverage/` went straight past it, and each burst was a refresh of the repository views for
/// files git itself does not look at. The repository already says what it does not care about —
/// its `.gitignore` files and `.git/info/exclude` — so that is asked, through libgit2, which reads
/// only the rule files for it (no file under the working tree is opened or hashed).
///
/// Held by the emitter thread alone. Answers are remembered per directory, since a build writes
/// thousands of files into a handful of them, and forgotten when a rule file changes.
struct IgnoreRules {
    repo: Option<git2::Repository>,
    dirs: HashMap<PathBuf, bool>,
}

impl IgnoreRules {
    fn new(repo_path: &str) -> Self {
        Self { repo: crate::git::repo::open(repo_path).ok(), dirs: HashMap::new() }
    }

    /// Whether every path of a change is one git ignores. An empty list is "not known": no.
    fn covers(&mut self, root: &Path, paths: &[PathBuf]) -> bool {
        if paths.is_empty() {
            return false;
        }
        let rule_file = |p: &PathBuf| {
            p.file_name().is_some_and(|n| n == ".gitignore") || p.ends_with(Path::new("info").join("exclude"))
        };
        if paths.iter().any(rule_file) {
            self.dirs.clear();
            return false;
        }
        paths.iter().all(|p| self.ignored(root, p))
    }

    fn ignored(&mut self, root: &Path, path: &Path) -> bool {
        let Some(repo) = &self.repo else { return false };
        // A path the root does not prefix (FSEvents reporting `/private/var/…` for `/var/…`) is
        // simply not judged: it is refreshed for, as before.
        let Ok(relative) = path.strip_prefix(root) else { return false };
        if relative.as_os_str().is_empty() || is_git_meta(root, path) {
            return false;
        }
        if let Some(dir) = relative.parent().filter(|d| !d.as_os_str().is_empty()) {
            if self.dirs.len() > 4096 {
                self.dirs.clear();
            }
            let known = match self.dirs.get(dir) {
                Some(known) => *known,
                None => {
                    let ignored = repo.is_path_ignored(dir).unwrap_or(false);
                    self.dirs.insert(dir.to_path_buf(), ignored);
                    ignored
                }
            };
            if known {
                return true;
            }
        }
        repo.is_path_ignored(relative).unwrap_or(false)
    }
}

/// Directory names that are never part of what the repo view shows: dependency trees and
/// build output. These used to sail straight through the filter, which made the watcher the
/// app's biggest source of idle CPU — a single `npm install` or `cargo build` writes
/// thousands of files, and at one emission per 400ms each one costs the frontend a *full*
/// repo refresh (9 IPC invokes, 11 store writes, a whole-file-context working diff).
///
/// Yes, a repo could legitimately track a folder called `dist` or `build`; the trade is
/// deliberate. Losing live refresh on committed build output is far cheaper than freezing
/// the UI for the whole duration of every build. Anything the user does inside the app
/// (stage, commit, checkout) refreshes explicitly and does not depend on the watcher.
const IGNORED_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".venv",
    "__pycache__",
];

/// Paths *inside* `.git` that churn without changing anything the UI renders. Each entry is
/// the sequence of components that follows the `.git` component.
///
/// This is also how the app stops feeding itself: our own `git fetch` rewrites
/// `.git/objects/pack/*`, `.git/refs/remotes/*` and `.git/packed-refs`, so every fetch used
/// to trigger a second full refresh right after the one the fetch already does itself.
/// The cost is that a fetch run from an *external* terminal no longer updates ahead/behind
/// on its own — the next refresh (any other file change, or a user action) picks it up.
const IGNORED_GIT_PATHS: &[&[&str]] = &[
    &["objects"],           // loose objects + packs: written by every commit/fetch/gc
    &["logs"],              // reflog; the ref updates themselves are seen via refs/heads
    &["lfs"],               // git-lfs object cache
    &["packed-refs"],       // rewritten wholesale by fetch/gc
    &["refs", "remotes"],   // remote-tracking refs, rewritten by every fetch
];

/// Everything under `.git` that is NOT listed above stays watched, because those paths are
/// the only way an *external* `git checkout` / `git add` / `git stash` / merge is detected,
/// which is the entire reason the full refresh exists. Test-by-inspection of the five that
/// must keep returning `false` (= not noise), with `rest` = components after `.git`:
///
/// | path (relative to repo root) | file-name rule       | IGNORED_DIRS | rest              | IGNORED_GIT_PATHS match          | is_noise |
/// |------------------------------|----------------------|--------------|-------------------|----------------------------------|----------|
/// | `.git/HEAD`                  | not *.lock, != FETCH_HEAD | no      | ["HEAD"]          | no prefix matches                | false    |
/// | `.git/refs/heads/main`       | not *.lock           | no           | ["refs","heads",…]| ["refs","remotes"] fails at [1]  | false    |
/// | `.git/index`                 | not *.lock           | no           | ["index"]         | no prefix matches                | false    |
/// | `.git/MERGE_HEAD`            | != FETCH_HEAD        | no           | ["MERGE_HEAD"]    | no prefix matches                | false    |
/// | `.git/rebase-merge/done`     | not *.lock           | no           | ["rebase-merge",…]| no prefix matches                | false    |
///
/// Note the `refs` row: the rule is `["refs", "remotes"]`, compared component by component,
/// so it can never swallow `refs/heads`. `.git/index.lock` and `.git/HEAD.lock` are still
/// noise via the file-name rule — they are transient and the real write follows.
fn is_noise_path(root: &Path, p: &Path) -> bool {
    // File-name noise, unchanged from the original filter: git's lock files and the scratch
    // files it rewrites on every fetch/commit.
    if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
        if name.ends_with(".lock") || name == "FETCH_HEAD" || name == "COMMIT_EDITMSG" {
            return true;
        }
    }

    // Only the part of the path *below* the repo root is inspected. A repo that happens to
    // live in `~/dist/myapp` or `~/build/thing` must not have every single event classified
    // as noise, which would silently kill the watcher for that user. `strip_prefix` is the
    // normal path; when it fails (macOS FSEvents can report `/private/var/...` where the
    // root says `/var/...`) we fall back to dropping as many leading components as the root
    // has, which is close enough — the components we care about are all near the tail.
    let relative: Option<&Path> = p.strip_prefix(root).ok();
    let skip = if relative.is_some() { 0 } else { root.components().count() };
    // Matching is done on components, never on the rendered string: on Windows the
    // separator is `\`, so a `to_string_lossy().contains(".git/objects")` test would never
    // fire and every fetch would keep triggering a full refresh on the user's main platform.
    let comps: Vec<&str> = relative
        .unwrap_or(p)
        .components()
        .skip(skip)
        .filter_map(|c| match c {
            Component::Normal(s) => s.to_str(),
            _ => None,
        })
        .collect();
    for (i, comp) in comps.iter().enumerate() {
        if IGNORED_DIRS.contains(comp) {
            return true;
        }
        if *comp == ".git" {
            let rest = &comps[i + 1..];
            if IGNORED_GIT_PATHS.iter().any(|prefix| rest.starts_with(prefix)) {
                return true;
            }
        }
    }

    false
}

fn is_noise(root: &Path, event: &Event) -> bool {
    // `all`, not `any`: an event can carry two paths (a rename reports from *and* to), and
    // with the much broader filter above an `any` would drop the whole event whenever one
    // half happened to be ignorable — including git's own `.git/index.lock` -> `.git/index`
    // rename, i.e. exactly the `git add` we must never miss. An empty path list means "we
    // don't know what changed", so it is treated as a real change and refreshed.
    !event.paths.is_empty() && event.paths.iter().all(|p| is_noise_path(root, p))
}

/// Whether a window is on screen.
///
/// Both conditions, matching `window_state`: on Windows a minimised window still answers
/// `is_visible() == true`. A window that cannot be queried at all answers "seen" only for `main`,
/// which keeps the old behaviour on any path where there is no main window; a satellite that is
/// gone is simply not looking.
fn window_seen(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label)
        .map(|w| !(!w.is_visible().unwrap_or(true) || w.is_minimized().unwrap_or(false)))
        .unwrap_or(label == "main")
}

/// The decision [`watched`] makes, over plain values so it can be tested.
///
/// The main window stays a reader of every repository: stores there other than the repository
/// views listen too (a diagram opened from a repository file, for one). A repository window reads
/// its own, so its being on screen counts for the repository it holds — with the main window
/// minimised and a detached repository window in front, the old main-only test stopped every emit
/// that window was waiting for.
fn anyone_looking<'a>(
    holders: impl IntoIterator<Item = &'a String>,
    seen: impl Fn(&str) -> bool,
    phones: bool,
) -> bool {
    phones
        || seen("main")
        || holders
            .into_iter()
            .filter_map(|holder| holder_window(holder))
            .any(|label| label != "main" && seen(label))
}

/// Whether there is anyone to emit to at all.
///
/// # Why the window alone is not the question any more
///
/// Suppressing the emit while the window is hidden is right when the webview is the only reader —
/// there is nobody to redraw for, and a branch switch can produce hundreds of these. But a phone
/// driving this install reads the same event through `remotectl::bridge`, and *tray* is precisely
/// the state the machine is in while somebody drives it from the sofa. So a hidden window with a
/// connected device used to mean the phone waiting on the desktop being restored to find out that
/// a commit had landed.
///
/// `receiver_count` is the honest test: every live WebSocket subscribes to `events` for exactly as
/// long as it is open (see `server::events`), so this is a count of phones listening right now and
/// not of devices somebody once paired. `RemoteCtl` is managed unconditionally in `lib.rs`, so the
/// lookup cannot fail.
///
/// And which windows are looking: see [`anyone_looking`].
fn watched(app: &AppHandle, repo_path: &str) -> bool {
    let holders: Vec<String> = app
        .state::<WatcherRegistry>()
        .0
        .lock()
        .map(|watchers| {
            watchers.get(repo_path).map(|entry| entry.holders.iter().cloned().collect()).unwrap_or_default()
        })
        .unwrap_or_default();
    anyone_looking(
        &holders,
        |label| window_seen(app, label),
        app.state::<RemoteCtl>().events.receiver_count() > 0,
    )
}

/// Whether any *paired device* is depending on this repository being watched.
///
/// Read by the event bridge: a repository only the desk has open produces filesystem churn no
/// phone asked for and none can use, and forwarding it means a frame per burst per device for a
/// working copy nobody on the other end is looking at.
pub fn watched_by_a_device(registry: &WatcherRegistry, repo_path: &str) -> bool {
    registry
        .0
        .lock()
        .map(|watchers| {
            watchers
                .get(repo_path)
                .is_some_and(|entry| entry.holders.iter().any(|h| is_device_holder(h)))
        })
        .unwrap_or(false)
}

/// Records `holder`'s claim on `repo_path`, building the native watcher only when this is the
/// first one. Answers whether it built it — i.e. whether the caller still owes the emitter thread.
///
/// The bookkeeping is split out from [`start_watching`] because it is the whole of the reference
/// counting and the tests have to reach it: constructing an `AppHandle` outside a running Tauri app
/// is not possible, and a correctness rule nobody can test is a correctness rule that decays.
fn install<F>(
    registry: &WatcherRegistry,
    repo_path: &str,
    holder: &str,
    build: F,
) -> Result<bool, String>
where
    F: FnOnce() -> Result<RecommendedWatcher, String>,
{
    let mut watchers = registry.0.lock().map_err(|e| e.to_string())?;
    // Already watched: record the new holder and leave the running watcher exactly as it is.
    // Re-arming it here — which is what this used to do for every call — would drop the thread
    // mid-burst and lose whatever it had marked pending.
    if let Some(entry) = watchers.get_mut(repo_path) {
        entry.holders.insert(holder.to_string());
        return Ok(false);
    }
    watchers.insert(
        repo_path.to_string(),
        Watched {
            _watcher: build()?,
            holders: HashSet::from([holder.to_string()]),
        },
    );
    Ok(true)
}

/// Adds `holder` to the repository's watcher, starting one if this is the first claim on it.
pub fn start_watching(
    app: AppHandle,
    registry: &WatcherRegistry,
    repo_path: String,
    holder: &str,
) -> Result<(), String> {
    let (tx, rx) = channel::<notify::Result<Event>>();
    let started = install(registry, &repo_path, holder, || {
        let mut watcher = notify::recommended_watcher(move |res| {
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;
        watcher
            .watch(Path::new(&repo_path), RecursiveMode::Recursive)
            .map_err(|e| e.to_string())?;
        Ok(watcher)
    })?;
    // Somebody else's thread is already reading this repository. `rx` drops here, which is
    // harmless: its sender belongs to the watcher that was *not* built.
    if !started {
        return Ok(());
    }

    // Kept as a `PathBuf` so `is_noise_path` can strip the repo root off every event path
    // before looking for ignored directory names (see the comment there).
    let root = PathBuf::from(&repo_path);

    std::thread::spawn(move || {
        // Leading-edge-with-trailing-catchup throttle: the first event of a burst emits
        // immediately; anything else within 400ms just marks a change as pending instead of
        // being dropped outright. Once the burst goes quiet, the next poll tick (at most
        // ~200ms later, and only once 400ms has actually elapsed since the last emit) flushes
        // that pending change — a plain leading-edge throttle (emit-then-ignore-for-400ms,
        // nothing after) silently lost whatever event landed inside that window with no
        // later event to "wake it back up", which is exactly what happened when e.g. Claude's
        // Edit tool wrote several files in a row: everything but the first write vanished
        // until something unrelated (switching projects and back) forced a fresh reload.
        //
        // `Err` results (e.g. a `ReadDirectoryChangesW` buffer overflow on Windows when too
        // many changes land at once) are treated the same as a real change rather than
        // silently ignored — we don't know what changed, so the safe move is to refresh.
        let mut last_emit = Instant::now() - Duration::from_secs(10);
        let mut pending = false;
        // Whether what is pending touched `.git` — see `RepoChangedEvent::git_meta`.
        let mut pending_git = false;
        let mut ignore = IgnoreRules::new(&repo_path);
        // The repository map trusts this thread's reports while it runs — see `codemap`.
        crate::codemap::set_watched(&repo_path, true);

        loop {
            // Read here only to choose how long to wait. The emit below re-reads it, because this
            // answer can be minutes old by the time a blocking `recv` returns — the window may well
            // have been hidden or restored, and a phone may well have connected or gone, while the
            // thread sat in it.
            //
            // The same predicate as the emit, deliberately. When these two disagreed, a change made
            // while the window was hidden but a phone was connected took the "waiting on a person"
            // branch below and sat for up to a second before the emit it was already entitled to.
            let seen = watched(&app, &repo_path);

            // The timeout exists only to flush a *pending* change once its burst goes quiet, so
            // with nothing pending there is nothing a tick could do and the thread blocks on the
            // channel instead — rather than waking five times a second, per watched repository, for
            // as long as the app is open. A real event wakes it immediately either way; that is
            // what a channel is for.
            //
            // The third case is a change held back because the window is hidden (see below). That
            // one is waiting on a person, not on a burst, so it waits a second at a time: the emit
            // still lands on the first iteration after the window returns, and a second of latency
            // on a repository the user is only now looking at is not perceptible.
            let received = match (pending, seen) {
                (false, _) => rx.recv().map_err(|_| std::sync::mpsc::RecvTimeoutError::Disconnected),
                (true, true) => rx.recv_timeout(Duration::from_millis(200)),
                (true, false) => rx.recv_timeout(Duration::from_secs(1)),
            };
            match received {
                Ok(Ok(event)) => {
                    if !is_noise(&root, &event) && !ignore.covers(&root, &event.paths) {
                        pending = true;
                        pending_git |= event.paths.is_empty() || event.paths.iter().any(|p| is_git_meta(&root, p));
                        crate::codemap::changed_paths(&repo_path, &event.paths);
                    }
                }
                Ok(Err(_)) => {
                    pending = true;
                    pending_git = true;
                    crate::codemap::invalidate(&repo_path);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                    crate::codemap::set_watched(&repo_path, false);
                    break;
                }
            }
            // Nothing is emitted when nobody is reading. The webview's handler for this event
            // refreshes the repository — a git status walk and the panels that redraw from it —
            // and while the app is parked in the tray with no phone connected there is no reader
            // for any of it. A branch switch or a long build can produce hundreds of these.
            //
            // `pending` is deliberately left standing rather than cleared, and `last_emit` is not
            // touched: an arbitrary number of unread bursts therefore collapse into exactly one
            // change, which fires on the first loop iteration after somebody comes back — so
            // restoring the window lands on a fully refreshed repository rather than a stale one.
            if pending && watched(&app, &repo_path) && last_emit.elapsed() >= Duration::from_millis(400) {
                pending = false;
                last_emit = Instant::now();
                let _ = app.emit("repo:fs-changed", RepoChangedEvent { repo_path: repo_path.clone(), git_meta: pending_git });
                pending_git = false;
            }
        }
    });

    Ok(())
}

/// Drops `holder`'s claim, stopping the watcher only when it was the last one.
pub fn stop_watching(registry: &WatcherRegistry, repo_path: &str, holder: &str) {
    if let Ok(mut watchers) = registry.0.lock() {
        if let Some(entry) = watchers.get_mut(repo_path) {
            entry.holders.remove(holder);
            if entry.holders.is_empty() {
                watchers.remove(repo_path);
            }
        }
    }
}

/// Drops `holder`'s claim on every repository it holds.
///
/// The teardown for a party that goes away all at once rather than repository by repository — a
/// phone whose socket closed. Without it a device that browsed five projects during a session
/// would leave five native watchers running for a client that is no longer there.
pub fn release_holder(registry: &WatcherRegistry, holder: &str) {
    release_holder_except(registry, holder, "");
}

/// The same, sparing one path.
///
/// [`follow`] is the only caller with something to spare, and it needs this rather than a plain
/// release because the common case is re-claiming the repository it already holds: the mobile
/// client calls `watch_project` on *every* socket reopen, and a phone reconnects constantly — a
/// screen lock, a wifi handover, a tab evicted in the background. Releasing unconditionally would
/// empty the holder set, drop the `RecommendedWatcher` and end its emitter thread, and the
/// reinstall a line later would build a fresh one: a full recursive re-walk of the tree on every
/// reconnect, plus a window in which filesystem changes are silently missed. Precisely the case
/// `watch_project` exists for — a phone on a project the desk does not have open — is the case
/// where the phone is the sole holder and the teardown therefore actually happens.
fn release_holder_except(registry: &WatcherRegistry, holder: &str, keep: &str) {
    if let Ok(mut watchers) = registry.0.lock() {
        watchers.retain(|path, entry| {
            if path == keep {
                return true;
            }
            entry.holders.remove(holder);
            !entry.holders.is_empty()
        });
    }
}

/// Points `holder` at exactly one repository, releasing whatever else it was holding.
///
/// The shape a phone needs: the mobile client shows one project at a time, so its previous claim is
/// dead the moment it picks another. Written as replace-then-take rather than left to the caller
/// because forgetting the release is invisible — everything keeps working, and the machine simply
/// accumulates a native watcher per project the user ever tapped.
pub fn follow(
    app: AppHandle,
    registry: &WatcherRegistry,
    holder: &str,
    repo_path: String,
) -> Result<(), String> {
    // Everything *except* the one being claimed, so re-following the repository already followed is
    // a no-op instead of a teardown and rebuild. See `release_holder_except`; `install` already
    // handles "already watched, just add the holder" correctly, so the spared entry needs nothing
    // more than to survive to reach it.
    release_holder_except(registry, holder, &repo_path);
    start_watching(app, registry, repo_path, holder)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Built with `join` so the test itself is separator-agnostic and passes on Windows too.
    fn under_root(rel: &[&str]) -> PathBuf {
        let mut p = PathBuf::from("/home/dev/repo");
        for c in rel {
            p.push(c);
        }
        p
    }

    fn root() -> PathBuf {
        PathBuf::from("/home/dev/repo")
    }

    #[test]
    fn keeps_watching_the_paths_that_detect_external_git_commands() {
        // The five in the table above. If any of these ever becomes noise, an external
        // `git checkout` / `git add` / `git stash` / merge stops showing up in the UI.
        for rel in [
            vec![".git", "HEAD"],
            vec![".git", "refs", "heads", "main"],
            vec![".git", "index"],
            vec![".git", "MERGE_HEAD"],
            vec![".git", "rebase-merge", "done"],
        ] {
            let p = under_root(&rel);
            assert!(!is_noise_path(&root(), &p), "{:?} must stay watched", p);
        }
    }

    #[test]
    fn filters_dependency_and_build_trees() {
        for rel in [
            vec!["node_modules", "react", "index.js"],
            vec!["src-tauri", "target", "debug", "build", "x.rs"],
            vec!["dist", "assets", "app.js"],
            vec![".next", "cache", "x"],
            vec!["api", "__pycache__", "m.pyc"],
        ] {
            let p = under_root(&rel);
            assert!(is_noise_path(&root(), &p), "{:?} must be noise", p);
        }
    }

    #[test]
    fn filters_git_internals_that_only_the_app_itself_churns() {
        for rel in [
            vec![".git", "objects", "pack", "pack-abc.pack"],
            vec![".git", "logs", "HEAD"],
            vec![".git", "lfs", "objects", "aa"],
            vec![".git", "packed-refs"],
            vec![".git", "refs", "remotes", "origin", "main"],
            vec![".git", "index.lock"],
        ] {
            let p = under_root(&rel);
            assert!(is_noise_path(&root(), &p), "{:?} must be noise", p);
        }
    }

    #[test]
    fn repo_living_inside_an_ignored_directory_is_still_watched() {
        // Regression guard: matching the full absolute path would classify *every* event of
        // a repo cloned into `~/build/` as noise and silently kill the watcher for that user.
        let root = PathBuf::from("/home/dev/build/myapp");
        let p = root.join("src").join("main.rs");
        assert!(!is_noise_path(&root, &p));
    }

    #[test]
    fn ordinary_source_edits_are_never_noise() {
        assert!(!is_noise_path(&root(), &under_root(&["src", "App.tsx"])));
        assert!(!is_noise_path(&root(), &under_root(&["README.md"])));
    }

    /// [`install`] with the native half stubbed out.
    ///
    /// A `RecommendedWatcher` that watches nothing is enough for every claim below: the reference
    /// counting is pure bookkeeping over the map, and the only thing the watcher value contributes
    /// to it is being dropped when the last holder lets go. Building one avoids the test needing a
    /// directory on disk — and avoids it needing an `AppHandle`, which cannot be constructed outside
    /// a running Tauri app.
    fn claim(registry: &WatcherRegistry, repo_path: &str, holder: &str) {
        install(registry, repo_path, holder, || {
            notify::recommended_watcher(|_: notify::Result<Event>| {}).map_err(|e| e.to_string())
        })
        .unwrap();
    }

    /// **The regression the holder set exists to prevent.**
    ///
    /// `src/App.tsx` releases the active project's watcher on every project change, and it does so
    /// unconditionally — it has no way to know that a phone is looking at the same repository. Under
    /// the old map that teardown stopped the watcher outright, so switching projects at the desk
    /// silently froze the Repo tab of every phone on the repository just left.
    #[test]
    fn the_desktop_letting_go_does_not_stop_a_watcher_a_phone_is_holding() {
        let registry = WatcherRegistry::default();
        let phone = device_holder("phone-1");

        claim(&registry, "/repos/api", DESKTOP_HOLDER);
        claim(&registry, "/repos/api", &phone);

        stop_watching(&registry, "/repos/api", DESKTOP_HOLDER);
        assert!(
            watched_by_a_device(&registry, "/repos/api"),
            "the phone's claim must outlive the desktop's"
        );

        // And the last holder letting go is still what stops it — a refcount that never reaches
        // zero is a leak, not a fix.
        stop_watching(&registry, "/repos/api", &phone);
        assert!(registry.0.lock().unwrap().is_empty());
    }

    /// A phone shows one project at a time, so `follow` releases before it claims — otherwise a
    /// session spent browsing leaves one native watcher per project ever tapped. Tested through the
    /// release half, which is the half that has to happen.
    #[test]
    fn a_device_following_another_repo_lets_go_of_the_first() {
        let registry = WatcherRegistry::default();
        let phone = device_holder("phone-1");

        claim(&registry, "/repos/api", &phone);
        release_holder(&registry, &phone);
        claim(&registry, "/repos/web", &phone);

        assert!(!watched_by_a_device(&registry, "/repos/api"));
        assert!(watched_by_a_device(&registry, "/repos/web"));

        // The socket closing releases whatever is left, wherever it is.
        release_holder(&registry, &phone);
        assert!(registry.0.lock().unwrap().is_empty());
    }

    /// Releasing one device must leave the others alone — the same rule the revocation channel
    /// follows, for the same reason: one phone going away is not every phone going away.
    #[test]
    fn releasing_one_device_does_not_disturb_another() {
        let registry = WatcherRegistry::default();
        let first = device_holder("phone-1");
        let second = device_holder("phone-2");

        claim(&registry, "/repos/api", &first);
        claim(&registry, "/repos/api", &second);

        release_holder(&registry, &first);
        assert!(watched_by_a_device(&registry, "/repos/api"));
    }

    /// A detached repository window watches under a claim of its own, so the main window switching
    /// project cannot stop the watcher it depends on — and a satellite going away cannot stop main's.
    #[test]
    fn each_window_claims_under_its_own_label() {
        assert_eq!(window_holder("main"), DESKTOP_HOLDER);
        let satellite = window_holder("sat-repo-p1");
        assert_ne!(satellite, DESKTOP_HOLDER);
        assert_eq!(holder_window(&satellite), Some("sat-repo-p1"));
        assert_eq!(holder_window(DESKTOP_HOLDER), Some("main"));
        assert_eq!(holder_window(&device_holder("phone-1")), None);

        let registry = WatcherRegistry::default();
        claim(&registry, "/repos/api", DESKTOP_HOLDER);
        claim(&registry, "/repos/api", &satellite);
        stop_watching(&registry, "/repos/api", DESKTOP_HOLDER);
        assert!(!registry.0.lock().unwrap().is_empty(), "the satellite's claim keeps it running");
        release_holder(&registry, &satellite);
        assert!(registry.0.lock().unwrap().is_empty());
    }

    /// Main minimised, the repository's own window in front: that window is looking, so the emit
    /// must go out. It used to wait for main.
    #[test]
    fn the_satellite_holding_a_repo_counts_as_looking() {
        let holders = vec![window_holder("sat-repo-p1")];
        let only = |label: &'static str| move |l: &str| l == label;
        assert!(anyone_looking(&holders, only("sat-repo-p1"), false));
        assert!(anyone_looking(&holders, only("main"), false), "main still reads every repository");
        assert!(!anyone_looking(&holders, |_| false, false), "nobody on screen, nobody to emit to");
        assert!(anyone_looking(&holders, |_| false, true), "a connected phone is somebody");
        // Another satellite being on screen says nothing about a repository it does not hold.
        assert!(!anyone_looking(&holders, only("sat-repo-p2"), false));
    }

    /// The desktop's own hold must not read as a device's, or the bridge would forward filesystem
    /// churn for a repository only the person at the desk has open.
    #[test]
    fn the_desktop_window_is_not_a_device() {
        let registry = WatcherRegistry::default();
        claim(&registry, "/repos/api", DESKTOP_HOLDER);
        assert!(!watched_by_a_device(&registry, "/repos/api"));
    }
    /// A build writing into a folder the repository ignores is not a change to show; a source file,
    /// a rule file and anything under `.git` still are.
    #[test]
    fn what_git_ignores_is_not_a_change() {
        let dir = std::env::temp_dir().join(format!("cf-watch-ignore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("bin/Debug")).unwrap();
        std::fs::create_dir_all(dir.join("src")).unwrap();
        git2::Repository::init(&dir).unwrap();
        std::fs::write(dir.join(".gitignore"), "bin/\n*.log\n").unwrap();
        let root = dir.clone();
        let mut rules = IgnoreRules::new(root.to_str().unwrap());

        assert!(rules.covers(&root, &[root.join("bin/Debug/app.dll")]), "inside an ignored folder");
        assert!(rules.covers(&root, &[root.join("src/trace.log")]), "an ignored file by its name");
        assert!(!rules.covers(&root, &[root.join("src/main.rs")]), "a source file is a change");
        assert!(!rules.covers(&root, &[root.join("bin/Debug/app.dll"), root.join("src/main.rs")]), "one real change is enough");
        assert!(!rules.covers(&root, &[root.join(".git/HEAD")]), "git's own files are never judged");
        assert!(!rules.covers(&root, &[root.join(".gitignore")]), "a rule file is a change, and resets what was remembered");
        assert!(!rules.covers(&root, &[]), "an event without paths is not known to be ignorable");
        assert!(is_git_meta(&root, &root.join(".git/refs/heads/main")));
        assert!(!is_git_meta(&root, &root.join("src/main.rs")));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
