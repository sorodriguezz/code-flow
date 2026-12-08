//! How current the index is — what the repository watcher saw change, and which refreshes are
//! running now.
//!
//! The index used to learn about a change only by walking: any search more than a minute after the
//! last one re-listed and re-stat'ed every file of every repository in scope. The code map already
//! has a watcher feed (`crate::watcher` → `codemap::changed_paths`), and it forwards it here
//! ([`changed`], [`invalidated`], [`watched`]): a watched repository is brought up to date file by
//! file, only the files that changed, and trusted for longer in between. The minute-old lazy walk
//! stays as the fallback for what nothing watches (a document folder, a repository not open in a
//! window) and for a watcher that lost track.
//!
//! **A watched repository catches up by itself** ([`changed`] → the sweeper, 2026-12-08): the index
//! used to learn of a change only when someone searched, so after a branch switch the changed
//! code's vectors were not even started until the first question — which then answered by words
//! alone for the files the user was working on, and leaned on the unchanged ones that still had
//! vectors. Once a watched repository has been quiet for [`QUIET`] — or has owed changes for
//! [`MAX_WAIT`] while edits keep coming — its changed files are indexed
//! and their passages embedded in the background (`super::refresh_watched`) — battery saving holds
//! the embedding like any pass nobody asked for.
//!
//! **One refresh per collection at a time** ([`claim`]): two searches arriving together used to
//! index the same repository twice over, one after the other on the index's lock. A collection being
//! refreshed is skipped by the second caller, which answers from what is there and says the results
//! are partial ([`in_progress`]).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

#[derive(Default)]
struct State {
    /// Roots a watcher is reporting for.
    watched: HashSet<PathBuf>,
    /// Paths (relative to the root) seen changing since the last refresh.
    dirty: HashMap<PathBuf, HashSet<String>>,
    /// Roots where something changed that a path list cannot describe: walk next time.
    dirty_all: HashSet<PathBuf>,
    /// Collections a refresh is working on now.
    running: HashSet<String>,
}

static STATE: LazyLock<Mutex<State>> = LazyLock::new(|| Mutex::new(State::default()));

/// How long a watched repository has to be quiet before the sweeper brings its index up to date: a
/// checkout or a save-all arrives as a burst of events, and one refresh after it is the point.
pub const QUIET: Duration = Duration::from_secs(15);

/// The longest a watched repository waits for its catch-up while it never goes quiet: an agent
/// editing for five minutes straight would otherwise put it off for five minutes — each event
/// restarted the wait ([`QUIET`]) and nothing capped it (review, 2026-12-08). A search never waits
/// for the sweeper: it refreshes what is owed itself, before it searches.
pub const MAX_WAIT: Duration = Duration::from_secs(60);

/// When each root first reported a change still owed, and when it last did, until the sweeper
/// takes it.
static LAST_EVENT: LazyLock<Mutex<HashMap<PathBuf, (Instant, Instant)>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Whether a root whose owed changes began at `first` and last arrived at `last` is due now: quiet
/// for [`QUIET`], or owed for [`MAX_WAIT`] whatever is still arriving.
fn due_at(first: Instant, last: Instant, now: Instant) -> bool {
    now.duration_since(last) >= QUIET || now.duration_since(first) >= MAX_WAIT
}
static SWEEPING: AtomicBool = AtomicBool::new(false);

fn noted(root: &Path) {
    if let Ok(mut last) = LAST_EVENT.lock() {
        let now = Instant::now();
        last.entry(root.to_path_buf()).and_modify(|(_, at)| *at = now).or_insert((now, now));
    }
    if SWEEPING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(3));
        let due: Vec<PathBuf> = {
            let Ok(mut last) = LAST_EVENT.lock() else { break };
            let now = Instant::now();
            let due: Vec<PathBuf> = last.iter().filter(|(_, (first, at))| due_at(*first, *at, now)).map(|(root, _)| root.clone()).collect();
            for root in &due {
                last.remove(root);
            }
            due
        };
        for root in due {
            // A search may have taken the changes meanwhile: then there is nothing owed.
            let owed = STATE.lock().map(|state| state.dirty_all.contains(&root) || state.dirty.get(&root).is_some_and(|paths| !paths.is_empty())).unwrap_or(false);
            if owed {
                super::refresh_watched(&root);
            }
        }
        let idle = LAST_EVENT.lock().map(|last| last.is_empty()).unwrap_or(true);
        if idle {
            SWEEPING.store(false, Ordering::SeqCst);
            // An event that arrived between the check and the flag starts a new sweeper itself.
            if LAST_EVENT.lock().map(|last| last.is_empty()).unwrap_or(true) || SWEEPING.swap(true, Ordering::SeqCst) {
                break;
            }
        }
    });
}

fn canonical(root: &Path) -> PathBuf {
    root.canonicalize().unwrap_or_else(|_| root.to_path_buf())
}

/// The watcher saw `paths` (absolute) change under `root`.
pub fn changed(root: &Path, paths: &[PathBuf]) {
    let given = root.to_path_buf();
    let root = canonical(root);
    let Ok(mut state) = STATE.lock() else { return };
    for path in paths {
        // The watcher reports real paths; a caller may hand the root as the user spelled it.
        let Ok(rel) = path.strip_prefix(&root).or_else(|_| path.strip_prefix(&given)) else {
            // A path outside the root the watcher was given (a symlinked tree, another spelling):
            // nothing itemisable, so walk.
            state.dirty_all.insert(root.clone());
            continue;
        };
        let rel = rel.to_string_lossy().replace('\\', "/");
        if rel.is_empty() || rel == ".git" || rel.starts_with(".git/") {
            continue;
        }
        if path.is_dir() {
            // A folder appeared or moved: its files are not in the event.
            state.dirty_all.insert(root.clone());
        } else {
            state.dirty.entry(root.clone()).or_default().insert(rel);
        }
    }
    let owed = state.dirty_all.contains(&root) || state.dirty.contains_key(&root);
    let watched = state.watched.contains(&root);
    drop(state);
    if owed && watched {
        noted(&root);
    }
}

/// The watcher lost track (an overflowed buffer): walk `root` next time.
pub fn invalidated(root: &Path) {
    if let Ok(mut state) = STATE.lock() {
        state.dirty_all.insert(canonical(root));
    }
}

/// Whether a watcher reports `root`'s changes. One that stops is walked next time: what happened
/// while nothing watched is unknown.
pub fn watched(root: &Path, on: bool) {
    let root = canonical(root);
    if let Ok(mut state) = STATE.lock() {
        if on {
            state.watched.insert(root);
        } else {
            state.watched.remove(&root);
            state.dirty_all.insert(root);
        }
    }
}

/// What the watcher says about `root` since the last call: whether it is watched, whether it must
/// be walked, and the paths that changed. Taking clears it — a change that arrives afterwards is for
/// the next refresh.
pub fn take(root: &Path) -> (bool, bool, Vec<String>) {
    let root = canonical(root);
    let Ok(mut state) = STATE.lock() else { return (false, true, Vec::new()) };
    let watched = state.watched.contains(&root);
    let all = state.dirty_all.remove(&root);
    let mut paths: Vec<String> = state.dirty.remove(&root).map(|set| set.into_iter().collect()).unwrap_or_default();
    paths.sort();
    (watched, all, paths)
}

/// Puts back what [`take`] handed out, for a refresh that failed before using it.
pub fn restore(root: &Path, all: bool, paths: Vec<String>) {
    let root = canonical(root);
    if let Ok(mut state) = STATE.lock() {
        if all {
            state.dirty_all.insert(root.clone());
        }
        if !paths.is_empty() {
            state.dirty.entry(root).or_default().extend(paths);
        }
    }
}

/// Held while a collection is being refreshed; released on drop.
pub struct Claim(String);

impl Drop for Claim {
    fn drop(&mut self) {
        if let Ok(mut state) = STATE.lock() {
            state.running.remove(&self.0);
        }
    }
}

/// The right to refresh `key`, or `None` while another refresh has it.
pub fn claim(key: &str) -> Option<Claim> {
    let mut state = STATE.lock().ok()?;
    state.running.insert(key.to_string()).then(|| Claim(key.to_string()))
}

/// Which of `keys` a refresh is working on now.
pub fn in_progress(keys: &[String]) -> Vec<String> {
    let Ok(state) = STATE.lock() else { return Vec::new() };
    keys.iter().filter(|k| state.running.contains(*k)).cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Quiet for a moment, or owed long enough while edits keep coming: an agent editing for five
    /// minutes straight still gets its catch-up every minute.
    #[test]
    fn a_root_is_swept_once_quiet_or_once_it_waited_long_enough() {
        let t0 = Instant::now();
        let s = Duration::from_secs;
        assert!(!due_at(t0, t0 + s(10), t0 + s(12)), "still busy, and not owed long");
        assert!(due_at(t0, t0 + s(10), t0 + s(25)), "quiet for the whole wait");
        assert!(due_at(t0, t0 + s(59), t0 + s(60)), "never quiet, but owed for the longest wait");
    }

    #[test]
    fn the_watcher_feed_itemises_files_and_walks_for_folders_and_lost_tracks() {
        let root = std::env::temp_dir().join(format!("codeflow-fresh-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("docs")).unwrap();
        watched(&root, true);
        changed(&root, &[root.join("docs/a.md"), root.join(".git/index"), root.join("src/b.ts")]);
        let (watching, all, paths) = take(&root);
        assert!(watching && !all);
        assert_eq!(paths, vec!["docs/a.md", "src/b.ts"], "git's own files are not knowledge");
        assert_eq!(take(&root).2, Vec::<String>::new(), "taken once");
        changed(&root, &[root.join("docs")]);
        assert!(take(&root).1, "a folder changed: walk");
        invalidated(&root);
        assert!(take(&root).1);
        watched(&root, false);
        let (watching, all, _) = take(&root);
        assert!(!watching && all, "what happened unwatched is unknown");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn one_refresh_per_collection_at_a_time() {
        let key = format!("repo:{}", uuid::Uuid::new_v4());
        let first = claim(&key).unwrap();
        assert!(claim(&key).is_none());
        assert_eq!(in_progress(&[key.clone(), "other".into()]), vec![key.clone()]);
        drop(first);
        assert!(claim(&key).is_some());
        assert!(in_progress(&[key]).is_empty());
    }
}
