//! What a linked worktree changed, laid over its project's index (2026-12-08).
//!
//! A task's worktree is searched through its project's index — one index per project, not a second
//! copy for every checkout a task makes ([`super::scope_for_repo`]). Through 3.0.4 that was all: an
//! agent working in a worktree got the main checkout's passages, told "a file this worktree changed
//! may read differently", and could be handed a function it had just rewritten, or a file it had
//! deleted.
//!
//! Now the files where the worktree and the main checkout differ are **masked** in the project's
//! index and read **from the worktree** into a collection of its own (`wt:<project>:<id>`):
//! a file the worktree changed is found as the worktree has it, one it deleted is not found, one it
//! added is found, and two worktrees never see each other's changes. "Differ" is measured against
//! what the project's index holds — the main checkout's working tree: every path where the worktree
//! differs from the main checkout's `HEAD`, and every path the main checkout itself has changed
//! since its `HEAD` (whose passages are the main checkout's edits, not the worktree's files).
//!
//! **Words only.** The overlay gets no vectors of its own: a worktree lives for a task, and
//! embedding its changes would make the embedder compete with the agent for the minutes it lives.
//! A passage whose text the index already has a vector for (an unchanged function in a changed
//! file) is found by meaning anyway — vectors are kept by text (`super::index`). The answer says
//! how many files were read from the worktree ([`super::Answer::worktree_files`]).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::{fresh, index, Found};

/// How long a worktree's measured changes are trusted before a search measures them again: a git
/// status of the worktree and of the main checkout, a few hundred milliseconds on a large one.
const STALE: Duration = Duration::from_secs(5);

/// A worktree laid over its project's index.
#[derive(Clone, Debug, PartialEq)]
pub struct Overlay {
    /// The project's collection (`repo:<project>`), whose passages the overlay masks.
    pub base: String,
    /// The overlay's own collection (`wt:<project>:<id>`).
    pub key: String,
    /// The project's main checkout.
    pub main: PathBuf,
    /// The worktree.
    pub root: PathBuf,
    /// The project's name, for the label.
    pub name: String,
}

impl Overlay {
    pub fn new(project_id: &str, name: &str, main: &Path, root: &Path) -> Self {
        Self { base: super::repo_key(project_id), key: key_for(project_id, root), main: main.to_path_buf(), root: root.to_path_buf(), name: name.to_string() }
    }
}

/// A worktree's collection key: the project, and a digest of the worktree's real path.
pub fn key_for(project_id: &str, root: &Path) -> String {
    let real = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let digest = format!("{:x}", Sha256::digest(real.to_string_lossy().as_bytes()));
    format!("wt:{project_id}:{}", &digest[..12])
}

struct State {
    masked: Arc<HashSet<String>>,
    /// The masked files that exist in the worktree: what is read into the overlay's collection.
    files: Arc<Vec<String>>,
    at: Instant,
}

static STATES: LazyLock<Mutex<HashMap<String, State>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// The paths the overlay `key` masks in its project's index, once a refresh has measured them.
pub fn masked(key: &str) -> Option<Arc<HashSet<String>>> {
    STATES.lock().ok()?.get(key).map(|state| state.masked.clone())
}

fn paths_of(diff: &git2::Diff<'_>, into: &mut HashSet<String>) {
    for delta in diff.deltas() {
        for file in [delta.old_file(), delta.new_file()] {
            if let Some(path) = file.path() {
                into.insert(path.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

/// Every path where the worktree at `root` may read differently from the project's index — the
/// main checkout's working tree at `main`: see the module's doc. `None` when either is not a
/// repository git can read.
pub fn changes(main: &Path, root: &Path) -> Option<HashSet<String>> {
    let main_repo = git2::Repository::open(main).ok()?;
    let worktree = git2::Repository::open(root).ok()?;
    let options = || {
        let mut o = git2::DiffOptions::new();
        o.include_untracked(true).recurse_untracked_dirs(true).include_typechange(true);
        o
    };
    let base = main_repo.head().ok()?.peel_to_commit().ok()?.id();
    let mut out = HashSet::new();
    // The worktree against the main checkout's commit — one object store, so the worktree reads it.
    let base_tree = worktree.find_commit(base).ok()?.tree().ok()?;
    paths_of(&worktree.diff_tree_to_workdir_with_index(Some(&base_tree), Some(&mut options())).ok()?, &mut out);
    // The main checkout's own edits since its commit: the index holds those, not the worktree's files.
    let main_tree = main_repo.find_commit(base).ok()?.tree().ok()?;
    paths_of(&main_repo.diff_tree_to_workdir_with_index(Some(&main_tree), Some(&mut options())).ok()?, &mut out);
    Some(out)
}

/// Measures the worktree's changes and indexes the changed files that exist in it into the
/// overlay's collection (the rest of the collection — files no longer different — goes).
pub fn refresh(overlay: &Overlay, force: bool) -> Result<Option<index::Refreshed>, String> {
    if !overlay.root.is_dir() {
        return Ok(None);
    }
    let Some(_claim) = fresh::claim(&overlay.key) else { return Ok(None) };
    let trusted = STATES.lock().ok().and_then(|states| states.get(&overlay.key).map(|s| (s.at.elapsed() < STALE, s.files.clone())));
    if let (Some((true, files)), false) = (&trusted, force) {
        // The set of changed files is trusted for [`STALE`] — measuring it is a git status of two
        // checkouts — but the files in it are read again whenever they changed: a stat each, so a
        // second edit of the same file a moment after the first is never answered as it was.
        let head = super::sources::head_of(&overlay.root);
        index::refresh_files(&mut index::Global, &overlay.key, &overlay.root, files, Some(head.as_deref().unwrap_or_default()))?;
        return Ok(None);
    }
    let Some(masked) = changes(&overlay.main, &overlay.root) else { return Ok(None) };
    let mut files: Vec<String> = masked.iter().filter(|rel| overlay.root.join(rel).is_file()).cloned().collect();
    files.sort();
    let head = super::sources::head_of(&overlay.root);
    let done = index::refresh_files(&mut index::Global, &overlay.key, &overlay.root, &files, Some(head.as_deref().unwrap_or_default()))?;
    if let Ok(mut states) = STATES.lock() {
        states.insert(overlay.key.clone(), State { masked: Arc::new(masked), files: Arc::new(files), at: Instant::now() });
    }
    Ok(Some(done))
}

/// `found` without the project's passages the overlay masks — the files the worktree changed or
/// deleted, as the main checkout has them.
///
/// **While the worktree's changes are not measured** (the first measure has not finished, or git
/// could not compute them) the project's passages are left out altogether: without the list of what
/// the worktree changed they are the main checkout's files, which a worktree may have rewritten or
/// deleted, and handing them over as the worktree's was the 3.0.5 behaviour this replaces. The answer
/// says it is partial ([`measured`]); the passages the overlay itself holds are still found.
pub fn mask(overlay: Option<&Overlay>, found: Vec<Found>) -> Vec<Found> {
    let Some(overlay) = overlay else { return found };
    let Some(masked) = masked(&overlay.key) else {
        return found.into_iter().filter(|f| f.collection != overlay.base).collect();
    };
    found.into_iter().filter(|f| !(f.collection == overlay.base && masked.contains(&f.path))).collect()
}

/// Whether the worktree's changes have been measured — what lets the project's passages stand for it.
pub fn measured(overlay: &Overlay) -> bool {
    masked(&overlay.key).is_some()
}

/// What a search must leave out of the project's collection before it ranks: the paths the overlay
/// masks.
pub fn hidden(overlay: Option<&Overlay>) -> Option<(String, Arc<HashSet<String>>)> {
    let overlay = overlay?;
    masked(&overlay.key).map(|paths| (overlay.base.clone(), paths))
}

/// Whether a passage of the project's index that the overlay does **not** mask is nevertheless not
/// what the worktree holds now: the worktree changed that file after its changes were last measured
/// ([`STALE`] trusts them for a few seconds), so the project's passage would be answered for a file
/// that reads differently here. Compared by content, for the few files a search found — the overlay's
/// own collection is checked like any file collection (`super::stale_hits`).
pub fn diverged(overlay: &Overlay, found: &[Found]) -> bool {
    let Some(masked) = masked(&overlay.key) else { return false };
    let mut seen: HashSet<&str> = HashSet::new();
    found.iter().filter(|f| f.collection == overlay.base && !masked.contains(&f.path) && seen.insert(f.path.as_str())).any(|f| {
        let (mine, theirs) = (std::fs::read(overlay.root.join(&f.path)), std::fs::read(overlay.main.join(&f.path)));
        match (mine, theirs) {
            (Ok(a), Ok(b)) => a != b,
            (Err(a), Err(b)) => a.kind() != b.kind(),
            _ => true,
        }
    })
}

/// How many files the overlay reads from the worktree, once measured.
pub fn changed_files(overlay: &Overlay) -> Option<usize> {
    masked(&overlay.key).map(|m| m.iter().filter(|rel| overlay.root.join(rel).is_file()).count())
}
