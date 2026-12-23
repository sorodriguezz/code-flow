use std::cell::RefCell;
use std::path::Path;

use git2::{Delta, Diff, DiffDelta, DiffHunk, DiffOptions, IndexAddOption, Patch, Signature};
use serde::{Deserialize, Serialize};

use super::repo::open;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffLine {
    pub origin: String,
    pub content: String,
    pub old_lineno: Option<u32>,
    pub new_lineno: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffHunkInfo {
    pub header: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileDiffInfo {
    pub old_path: Option<String>,
    pub new_path: Option<String>,
    pub status: String,
    /// libgit2's own answer to "is either side of this delta binary".
    ///
    /// It exists because `status` cannot answer it: a changed PNG is `"modified"` exactly as a
    /// changed source file is, and both arrive with an empty `hunks` list. Without this flag the
    /// only honest thing a viewer could say about an empty diff was "there is no text to show",
    /// because naming the cause would have been a guess printed as a fact.
    pub binary: bool,
    pub hunks: Vec<DiffHunkInfo>,
}

/// `pub(super)` rather than private because `git::hunk` names the status it refuses in its
/// `HUNK_UNSUPPORTED` message, and it must be the *same* word the file lists already show for that
/// delta — two spellings of "typechange" would read as two different problems.
pub(super) fn diff_status_label(status: Delta) -> &'static str {
    match status {
        Delta::Added => "added",
        Delta::Deleted => "deleted",
        Delta::Modified => "modified",
        Delta::Renamed => "renamed",
        Delta::Copied => "copied",
        Delta::Typechange => "typechange",
        Delta::Conflicted => "conflicted",
        Delta::Untracked => "untracked",
        Delta::Ignored => "ignored",
        _ => "unmodified",
    }
}

fn collect_diff(diff: &Diff) -> Result<Vec<FileDiffInfo>, String> {
    let files: RefCell<Vec<FileDiffInfo>> = RefCell::new(Vec::new());

    diff.foreach(
        &mut |delta, _progress| {
            files.borrow_mut().push(file_info(&delta));
            true
        },
        None,
        Some(&mut |_delta, hunk| {
            if let Some(file) = files.borrow_mut().last_mut() {
                file.hunks.push(hunk_info(&hunk));
            }
            true
        }),
        Some(&mut |_delta, _hunk, line| {
            if let Some(file) = files.borrow_mut().last_mut() {
                if let Some(hunk) = file.hunks.last_mut() {
                    hunk.lines.push(line_info(&line));
                }
            }
            true
        }),
    )
    .map_err(|e| e.message().to_string())?;

    Ok(files.into_inner())
}

fn file_info(delta: &DiffDelta) -> FileDiffInfo {
    FileDiffInfo {
        old_path: delta.old_file().path().map(|p| p.display().to_string()),
        new_path: delta.new_file().path().map(|p| p.display().to_string()),
        status: diff_status_label(delta.status()).to_string(),
        binary: delta.flags().is_binary(),
        hunks: Vec::new(),
    }
}

fn hunk_info(hunk: &DiffHunk) -> DiffHunkInfo {
    DiffHunkInfo {
        header: String::from_utf8_lossy(hunk.header()).trim_end().to_string(),
        lines: Vec::new(),
    }
}

fn line_info(line: &git2::DiffLine) -> DiffLine {
    DiffLine {
        origin: (line.origin() as char).to_string(),
        content: String::from_utf8_lossy(line.content()).trim_end_matches('\n').to_string(),
        old_lineno: line.old_lineno(),
        new_lineno: line.new_lineno(),
    }
}

/// What libgit2 says when it reads a path as a file and finds a directory there.
const DIRECTORY_READ: &str = "requested file is a directory";

/// [`collect_diff`] for a diff that reads the working tree, where one entry that cannot be read must
/// not sink the rest.
///
/// With `core.symlinks` off — Git for Windows' default — libgit2 loads a link's content by reading
/// the link *as a file* (`diff_file_content_load_workdir_symlink_fake`), and on Windows it files every
/// reparse point it can read, junctions included, as a link. Reading one that points at a directory
/// fails with [`DIRECTORY_READ`], and `foreach` ends the whole diff there. pnpm on Windows fills
/// `node_modules` with exactly those — a junction per dependency — so a `node_modules` that was not
/// ignored turned every refresh of the Changes list into that error.
///
/// Only then is the same diff walked again one file at a time, and such an entry comes back as itself
/// with no lines. The common case pays for one walk, as before.
fn collect_working_diff(diff: &Diff) -> Result<Vec<FileDiffInfo>, String> {
    match collect_diff(diff) {
        Err(error) if error.contains(DIRECTORY_READ) => collect_diff_file_by_file(diff),
        other => other,
    }
}

/// [`collect_diff`] one delta at a time: the same entries, hunks and lines, except that an entry whose
/// content reads as a directory is kept without its lines instead of ending the walk.
fn collect_diff_file_by_file(diff: &Diff) -> Result<Vec<FileDiffInfo>, String> {
    let mut files = Vec::new();
    for (index, delta) in diff.deltas().enumerate() {
        let patch = match Patch::from_diff(diff, index) {
            Ok(Some(patch)) => patch,
            // A delta `foreach` skips too (unmodified, or a kind the options leave out).
            Ok(None) => continue,
            Err(error) if error.message().contains(DIRECTORY_READ) => {
                files.push(file_info(&delta));
                continue;
            }
            Err(error) => return Err(error.message().to_string()),
        };
        let mut file = file_info(&patch.delta());
        for h in 0..patch.num_hunks() {
            let (hunk, count) = patch.hunk(h).map_err(|e| e.message().to_string())?;
            let mut info = hunk_info(&hunk);
            for l in 0..count {
                let line = patch.line_in_hunk(h, l).map_err(|e| e.message().to_string())?;
                info.lines.push(line_info(&line));
            }
            file.hunks.push(info);
        }
        files.push(file);
    }
    Ok(files)
}

/// Large enough that every hunk effectively covers the whole file — the Changes tab
/// wants full-file context with the edited lines highlighted, not just the changed
/// lines with a few lines of context like a compact PR-review diff.
///
/// This is a **correctness** requirement, not a display preference: `src/lib/diffText.ts`
/// rebuilds both complete file texts out of the hunk list to feed Monaco's side-by-side
/// DiffEditor, and it can only do that because every context line of the file is in there.
/// Anything that shows a file split — the Changes screen's split mode, the editor's diff tab —
/// must be fed a diff produced at this context, or almost the whole file renders as deleted.
const FULL_FILE_CONTEXT_LINES: u32 = 1_000_000;

/// The working diff at a caller-chosen context. `None` means [`FULL_FILE_CONTEXT_LINES`].
///
/// The context is a parameter because full-file context is enormously expensive for a *list*: on
/// this repository 19 KB of real `git diff` expands to ~1.8 MB of JSON across ~16,700 line objects,
/// all of which cross the IPC boundary and are parsed, for a panel that only needs to know which
/// files changed and by how much. A caller that is going to render one file side-by-side asks for
/// full context — see [`get_file_diff`], which is the cheap way to get exactly that one file.
pub fn get_working_diff_with_context(
    path: &str,
    context_lines: Option<u32>,
) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let mut opts = DiffOptions::new();
    // `include_untracked` alone only makes a new file *appear* in the diff as a bare
    // "untracked" delta with no hunks — `show_untracked_content` is what actually makes
    // libgit2 diff it against empty content so every line shows up as added, and
    // `recurse_untracked_dirs` does the same for a file sitting inside a brand-new untracked
    // directory (otherwise only the directory itself is reported, not the file in it).
    opts.include_untracked(true)
        .show_untracked_content(true)
        .recurse_untracked_dirs(true)
        .context_lines(context_lines.unwrap_or(FULL_FILE_CONTEXT_LINES));
    let diff = repo
        .diff_index_to_workdir(None, Some(&mut opts))
        .map_err(|e| e.message().to_string())?;
    collect_working_diff(&diff)
}

/// The staged diff at a caller-chosen context. `None` means [`FULL_FILE_CONTEXT_LINES`].
pub fn get_staged_diff_with_context(
    path: &str,
    context_lines: Option<u32>,
) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut opts = DiffOptions::new();
    opts.context_lines(context_lines.unwrap_or(FULL_FILE_CONTEXT_LINES));
    let diff = repo
        .diff_tree_to_index(head_tree.as_ref(), None, Some(&mut opts))
        .map_err(|e| e.message().to_string())?;
    collect_diff(&diff)
}

/// The whole staged diff at full file context — what every existing caller has always got.
pub fn get_staged_diff(path: &str) -> Result<Vec<FileDiffInfo>, String> {
    get_staged_diff_with_context(path, None)
}

/// Everything not yet committed, as one diff: HEAD → working tree, through the index, untracked
/// files included (with their content, like [`get_working_diff_with_context`]). A file both staged
/// and edited again after staging appears once, as it now stands on disk — which is what
/// "what am I about to commit" means once the rest is staged too. A repository with no commits yet
/// is diffed against the empty tree, so everything in it reads as added.
pub fn get_uncommitted_diff(path: &str, context_lines: Option<u32>) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
    let mut opts = DiffOptions::new();
    opts.include_untracked(true)
        .show_untracked_content(true)
        .recurse_untracked_dirs(true)
        .context_lines(context_lines.unwrap_or(FULL_FILE_CONTEXT_LINES));
    let diff = repo
        .diff_tree_to_workdir_with_index(head_tree.as_ref(), Some(&mut opts))
        .map_err(|e| e.message().to_string())?;
    collect_working_diff(&diff)
}

/// One file's diff — the split view's and the editor diff tab's supply, and what an expanded row in
/// the Changes list asks for.
///
/// The point is that the *whole-file* context nobody can do without stays available without
/// paying for it across every changed file at once: libgit2 is told the pathspec up front, so it
/// never walks, reads or diffs the rest of the tree.
///
/// `context_lines` is `None` for [`FULL_FILE_CONTEXT_LINES`], which is what every desktop caller
/// wants and must keep getting: `src/lib/diffText.ts` rebuilds both complete file texts out of the
/// hunk list, and it can only do that when every context line is in there. A caller that renders a
/// *unified* diff and reconstructs nothing — the mobile client — passes a small number instead,
/// because at full context one file of a big repository is megabytes of JSON over wifi to draw a
/// screenful.
///
/// `Ok(None)` when that path has no diff on the requested side — the file was staged, discarded or
/// committed between the list being drawn and the row being opened, which is a race, not a failure.
#[cfg_attr(not(test), allow(dead_code))]
pub fn get_file_diff(
    path: &str,
    file_path: &str,
    staged: bool,
    context_lines: Option<u32>,
) -> Result<Option<FileDiffInfo>, String> {
    get_file_diff_with(path, file_path, staged, context_lines, false)
}

/// [`get_file_diff`], optionally blind to whitespace — `git diff -w`, the Changes view's switch. A
/// diff read that way is for looking at only: its hunks are not the change on disk, so nothing may
/// stage or discard lines from it.
pub fn get_file_diff_with(
    path: &str,
    file_path: &str,
    staged: bool,
    context_lines: Option<u32>,
    ignore_whitespace: bool,
) -> Result<Option<FileDiffInfo>, String> {
    let repo = open(path)?;
    let mut opts = DiffOptions::new();
    opts.context_lines(context_lines.unwrap_or(FULL_FILE_CONTEXT_LINES));
    opts.pathspec(file_path);
    if ignore_whitespace {
        opts.ignore_whitespace(true);
    }

    let diff = if staged {
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        repo.diff_tree_to_index(head_tree.as_ref(), None, Some(&mut opts))
    } else {
        // Same three untracked flags as the full working diff, for the same reason: without them a
        // brand-new file opens as an empty delta with no lines at all.
        opts.include_untracked(true)
            .show_untracked_content(true)
            .recurse_untracked_dirs(true);
        repo.diff_index_to_workdir(None, Some(&mut opts))
    }
    .map_err(|e| e.message().to_string())?;

    let files = collect_working_diff(&diff)?;
    // A pathspec can still match more than one delta (a rename reports both sides), so pick the one
    // that actually names the file rather than trusting the first entry. Falling back to index 0
    // covers a rename whose delta carries neither the old nor the new path verbatim; on an empty
    // result `nth(0)` is `None`, which is the "no diff on that side" answer.
    let wanted = files
        .iter()
        .position(|f| {
            f.new_path.as_deref() == Some(file_path) || f.old_path.as_deref() == Some(file_path)
        })
        .unwrap_or(0);
    Ok(files.into_iter().nth(wanted))
}

pub fn get_commit_diff(path: &str, oid: &str) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let commit_oid = git2::Oid::from_str(oid).map_err(|e| e.message().to_string())?;
    let commit = repo.find_commit(commit_oid).map_err(|e| e.message().to_string())?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());
    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| e.message().to_string())?;
    collect_diff(&diff)
}

/// One file's change *in one commit*, against that commit's first parent, at full file context —
/// what clicking a blame annotation opens.
///
/// [`get_commit_diff`] cannot serve that view, for two separate reasons that are both fatal rather
/// than merely wasteful. It has no pathspec, so it walks and returns every file the commit touched
/// in order to show one; and it passes `None` for `DiffOptions`, which means libgit2's default three
/// lines of context — and anything rendered side by side must be produced at
/// [`FULL_FILE_CONTEXT_LINES`] or `src/lib/diffText.ts`'s `reconstructSides` rebuilds the left-hand
/// side out of context lines it never received and shows almost the whole file as deleted.
///
/// The commit's first parent, like [`get_commit_diff`] and like `git show`: a merge commit is
/// therefore reported as what it changed relative to the branch it was merged *into*. For a root
/// commit `parent(0)` fails, `parent_tree` is `None`, and `diff_tree_to_tree` reports the whole file
/// as added — which is the correct reading of "this file was created here", so there is no special
/// case for it.
///
/// `Ok(None)` means that commit didn't touch this path — the same contract as [`get_file_diff`], but
/// unlike there it is not a race and is barely reachable at all from the one caller: blame attributes a
/// line to a commit that changed the file *at this path* (no `track_copies_*`, no rename following), so
/// a commit named by a blame annotation has a delta here by construction, root commits and merges
/// included. What it is **not** is a case the editor has a rendering for: `EditorPane` keeps `viewMode`
/// at `diff` while `OpenTab.compare` is set, so a `None` leaves the pane on its loading state until the
/// user presses the diff toggle. Anything that widens the ways a caller can reach this — following
/// renames in the blame, or a second call site that passes a commit it did not get from one — has to
/// give that pane an empty state first.
pub fn get_commit_file_diff(
    path: &str,
    oid: &str,
    file_path: &str,
) -> Result<Option<FileDiffInfo>, String> {
    let repo = open(path)?;
    let commit_oid = git2::Oid::from_str(oid).map_err(|e| e.message().to_string())?;
    let commit = repo.find_commit(commit_oid).map_err(|e| e.message().to_string())?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let parent_tree = commit.parent(0).ok().and_then(|p| p.tree().ok());

    let mut opts = DiffOptions::new();
    opts.context_lines(FULL_FILE_CONTEXT_LINES);
    opts.pathspec(file_path);

    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), Some(&mut opts))
        .map_err(|e| e.message().to_string())?;

    // Same rename-aware pick as `get_file_diff`: a pathspec can match both sides of a rename, so
    // choose the delta that actually names the path and fall back to the first one for a rename that
    // carries neither name verbatim. On an empty result `nth(0)` is `None`.
    let files = collect_diff(&diff)?;
    let wanted = files
        .iter()
        .position(|f| {
            f.new_path.as_deref() == Some(file_path) || f.old_path.as_deref() == Some(file_path)
        })
        .unwrap_or(0);
    Ok(files.into_iter().nth(wanted))
}

/// Two revisions compared directly, `from`'s tree to `to`'s — not from their merge base, which is
/// [`get_branch_diff`]'s question. What the graph's "compare these two commits" shows. With `file`,
/// only that path, at full context (the side-by-side view needs it — see [`get_commit_file_diff`]).
pub fn get_revisions_diff(path: &str, from: &str, to: &str, file: Option<&str>) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let tree_of = |rev: &str| -> Result<git2::Tree, String> {
        repo.revparse_single(rev)
            .and_then(|object| object.peel_to_tree())
            .map_err(|e| e.message().to_string())
    };
    let from_tree = tree_of(from)?;
    let to_tree = tree_of(to)?;
    let mut opts = DiffOptions::new();
    if let Some(file) = file {
        opts.context_lines(FULL_FILE_CONTEXT_LINES);
        opts.pathspec(file);
    }
    let diff = repo
        .diff_tree_to_tree(Some(&from_tree), Some(&to_tree), Some(&mut opts))
        .map_err(|e| e.message().to_string())?;
    let files = collect_diff(&diff)?;
    match file {
        // The pathspec can match both halves of a rename: keep the delta that names the path.
        Some(file) => Ok(files
            .into_iter()
            .filter(|f| f.new_path.as_deref() == Some(file) || f.old_path.as_deref() == Some(file))
            .take(1)
            .collect()),
        None => Ok(files),
    }
}

/// Resolves a PR's base/head to a commit. Since those are branch names as they exist on the
/// remote, the remote-tracking ref (`origin/<name>`) is preferred over a same-named local
/// branch that may be stale — a stale local branch is exactly what makes an up-to-date PR diff
/// come back empty. A caller may also pass a full ref path (e.g. a freshly-fetched
/// `refs/pull/<n>/head` PR ref), which is used verbatim.
pub(crate) fn resolve_branch_commit<'a>(repo: &'a git2::Repository, name: &str) -> Result<git2::Commit<'a>, String> {
    let candidates: Vec<String> = if name.starts_with("refs/") {
        vec![name.to_string()]
    } else {
        vec![format!("origin/{name}"), format!("refs/remotes/origin/{name}"), name.to_string()]
    };
    for candidate in candidates {
        if let Ok(obj) = repo.revparse_single(&candidate) {
            if let Ok(commit) = obj.peel_to_commit() {
                return Ok(commit);
            }
        }
    }
    Err(format!(
        "Could not find branch '{name}' locally or on origin — try fetching this repository first."
    ))
}

/// Diffs from the merge-base of `base`/`head` to `head`'s tip — the same "what would this
/// PR bring in" comparison Azure DevOps itself shows, computed locally via the repo's own
/// git data instead of Azure DevOps' diff/iterations API.
pub fn get_branch_diff(path: &str, base: &str, head: &str) -> Result<Vec<FileDiffInfo>, String> {
    let repo = open(path)?;
    let base_commit = resolve_branch_commit(&repo, base)?;
    let head_commit = resolve_branch_commit(&repo, head)?;
    let merge_base_oid = repo
        .merge_base(base_commit.id(), head_commit.id())
        .map_err(|e| e.message().to_string())?;
    let merge_base_commit = repo.find_commit(merge_base_oid).map_err(|e| e.message().to_string())?;
    let base_tree = merge_base_commit.tree().map_err(|e| e.message().to_string())?;
    let head_tree = head_commit.tree().map_err(|e| e.message().to_string())?;
    let diff = repo
        .diff_tree_to_tree(Some(&base_tree), Some(&head_tree), None)
        .map_err(|e| e.message().to_string())?;
    collect_diff(&diff)
}

/// Resolves a ref (branch, remote branch, tag, or raw SHA) to its full commit SHA. Used to record
/// which head commit a review ran against, so a re-review can tell whether anything changed.
pub fn resolve_sha(path: &str, refname: &str) -> Result<String, String> {
    let repo = open(path)?;
    let commit = resolve_branch_commit(&repo, refname)?;
    Ok(commit.id().to_string())
}

/// The files that changed between two refs (`from`..`to`), by path — the set a re-review needs so
/// findings on untouched files auto-persist instead of looking resolved.
pub fn changed_files_between(path: &str, from: &str, to: &str) -> Result<Vec<String>, String> {
    let files = get_branch_diff(path, from, to)?;
    Ok(files
        .iter()
        .filter_map(|f| f.new_path.clone().or_else(|| f.old_path.clone()))
        .collect())
}

/// What a branch gained between two commits — see [`changes_since`].
#[derive(Debug, Clone, Serialize)]
pub struct ChangesSince {
    /// Newest first, at most [`CHANGES_SINCE_COMMITS`]; `total_commits` counts them all.
    pub commits: Vec<CommitSince>,
    pub total_commits: usize,
    pub files: Vec<String>,
    /// `from` is no longer in the branch's history (a rebase, an amend, a force push), so commits
    /// that were already read come back under new ids.
    pub rewritten: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CommitSince {
    pub short_id: String,
    pub summary: String,
    pub author: String,
    /// Seconds since epoch, UTC.
    pub timestamp: i64,
}

const CHANGES_SINCE_COMMITS: usize = 50;

/// Whether this clone already has the commit `sha`.
pub fn has_commit(path: &str, sha: &str) -> bool {
    let Ok(repo) = open(path) else { return false };
    commit_by_sha(&repo, sha).is_some()
}

/// A commit by its id, whole or abbreviated (Bitbucket names a pull request's head by its first
/// twelve characters) — and by nothing else, so a branch name never passes for one.
fn commit_by_sha(repo: &git2::Repository, sha: &str) -> Option<git2::Oid> {
    if sha.len() < 7 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let commit = repo.revparse_single(sha).ok()?.peel_to_commit().ok()?;
    Some(commit.id())
}

/// The commits and files `to` has that `from` did not, leaving out what came from `base` (merging the
/// target branch into a pull request brings its commits along, and they are nobody's change to it).
pub fn changes_since(path: &str, from: &str, to: &str, base: &str) -> Result<ChangesSince, String> {
    let repo = open(path)?;
    let message = |e: git2::Error| e.message().to_string();
    let to_oid = commit_by_sha(&repo, to).ok_or_else(|| format!("The commit {to} is not in this clone."))?;
    // Gone from this clone after a force push and a `git gc`: then everything in the PR is new.
    let from_oid = commit_by_sha(&repo, from);
    let base_oid = resolve_branch_commit(&repo, base).ok().map(|c| c.id());

    let mut walk = repo.revwalk().map_err(message)?;
    walk.set_sorting(git2::Sort::TOPOLOGICAL | git2::Sort::TIME).map_err(message)?;
    walk.push(to_oid).map_err(message)?;
    for oid in [from_oid, base_oid].into_iter().flatten() {
        walk.hide(oid).map_err(message)?;
    }
    let mut commits = Vec::new();
    let mut total_commits = 0;
    for oid in walk {
        let oid = oid.map_err(message)?;
        total_commits += 1;
        if commits.len() < CHANGES_SINCE_COMMITS {
            let commit = repo.find_commit(oid).map_err(message)?;
            commits.push(CommitSince {
                short_id: oid.to_string()[..8].to_string(),
                summary: String::from_utf8_lossy(commit.summary_bytes().unwrap_or_default()).into_owned(),
                author: String::from_utf8_lossy(commit.author().name_bytes()).into_owned(),
                timestamp: commit.time().seconds(),
            });
        }
    }

    // Only the files the pull request itself changes: those are the ones a review reads.
    let in_pr = changed_files_between(path, base, to);
    let files = match (from_oid, in_pr) {
        (Some(_), Ok(in_pr)) => {
            let in_pr: std::collections::HashSet<String> = in_pr.into_iter().collect();
            changed_files_between(path, from, to)?.into_iter().filter(|f| in_pr.contains(f)).collect()
        }
        (Some(_), Err(_)) => changed_files_between(path, from, to)?,
        (None, in_pr) => in_pr?,
    };
    let rewritten = match from_oid {
        Some(from) => from != to_oid && !repo.graph_descendant_of(to_oid, from).map_err(message)?,
        None => true,
    };
    Ok(ChangesSince { commits, total_commits, files, rewritten })
}

/// One file's full content as of `refname` — the new side of a reviewed change, read straight out
/// of the object database.
///
/// The review's reading bundles need the whole method around a change, and a diff only carries its
/// three lines of context. Reading from the tree rather than from the working directory is what
/// makes that safe: the checkout is on whatever branch the user happens to have out, while the
/// review is about the pull request's head.
///
/// `Err` for anything that isn't text at that ref — a deletion, a binary blob, a path that does not
/// exist there. Callers treat that as "no content to show", never as a failed review.
pub fn file_at_ref(path: &str, refname: &str, file_path: &str) -> Result<String, String> {
    let repo = open(path)?;
    let commit = resolve_branch_commit(&repo, refname)?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let entry = tree
        .get_path(Path::new(file_path))
        .map_err(|e| e.message().to_string())?;
    let object = entry.to_object(&repo).map_err(|e| e.message().to_string())?;
    let blob = object.as_blob().ok_or_else(|| format!("'{file_path}' is not a file at {refname}"))?;
    if blob.is_binary() {
        return Err(format!("'{file_path}' is binary"));
    }
    Ok(String::from_utf8_lossy(blob.content()).into_owned())
}

/// A file as it is at `revision` — anything `git rev-parse` takes: `HEAD`, a branch, `origin/main`, a
/// commit. `Ok(None)` when the file is not there at that revision; `Err` for a revision that does not
/// exist, or a file there that is binary. The Changes view's «Comparar con…».
pub fn file_at_revision(path: &str, revision: &str, file_path: &str) -> Result<Option<String>, String> {
    let repo = open(path)?;
    let commit = repo
        .revparse_single(revision)
        .and_then(|object| object.peel_to_commit())
        .map_err(|e| e.message().to_string())?;
    let tree = commit.tree().map_err(|e| e.message().to_string())?;
    let Ok(entry) = tree.get_path(Path::new(file_path)) else { return Ok(None) };
    let object = entry.to_object(&repo).map_err(|e| e.message().to_string())?;
    let Some(blob) = object.as_blob() else { return Ok(None) };
    if blob.is_binary() {
        return Err(format!("'{file_path}' is binary at {revision}"));
    }
    Ok(Some(String::from_utf8_lossy(blob.content()).into_owned()))
}

/// What the editor's gutter compares the buffer against, as text — VS Code's "quick diff" base.
///
/// The index copy of the file, which is what `git diff` (index → working tree) measures from, or —
/// with `staged` — HEAD's copy, the old side of a staged-only change. Either way it is the old side
/// of the change the editor already draws from disk, so marks drawn live against the buffer agree
/// with the ones drawn after a save instead of jumping between two different bases.
///
/// `Ok(None)` for a file with no base at all — untracked, deleted from the index, binary, or not
/// UTF-8. The editor then keeps its marks from disk, which is what it did before there was a live
/// base to read.
pub fn quick_diff_base(path: &str, file_path: &str, staged: bool) -> Result<Option<String>, String> {
    let repo = open(path)?;
    let rel = Path::new(file_path);
    let blob_id = if staged {
        None
    } else {
        let index = repo.index().map_err(|e| e.message().to_string())?;
        super::index_entry(&index, rel).map(|entry| entry.id)
    };
    let blob_id = match blob_id {
        Some(id) => Some(id),
        // Staged, or not in the index: HEAD's tree. An unborn HEAD (a repository with no commits yet)
        // simply has no base.
        None => match repo.head().ok().and_then(|head| head.peel_to_tree().ok()) {
            Some(tree) => tree.get_path(rel).ok().map(|entry| entry.id()),
            None => None,
        },
    };
    let Some(blob_id) = blob_id else { return Ok(None) };
    let blob = repo.find_blob(blob_id).map_err(|e| e.message().to_string())?;
    if blob.is_binary() {
        return Ok(None);
    }
    Ok(std::str::from_utf8(blob.content()).ok().map(str::to_owned))
}

/// The branch work in this repository is measured against: what `origin/HEAD` points at, else the
/// first of `main`, `master`, `develop` that exists — locally or on `origin`. `None` when none does.
pub fn default_base_branch(path: &str) -> Option<String> {
    let repo = open(path).ok()?;
    if let Ok(reference) = repo.find_reference("refs/remotes/origin/HEAD") {
        if let Ok(Some(target)) = reference.symbolic_target() {
            if let Some(name) = target.strip_prefix("refs/remotes/origin/") {
                return Some(name.to_string());
            }
        }
    }
    ["main", "master", "develop"]
        .into_iter()
        .find(|name| resolve_branch_commit(&repo, name).is_ok())
        .map(str::to_string)
}

/// Flattens file diffs into plain unified-diff-ish text suitable for a Claude prompt.
pub fn render_diff_for_prompt(files: &[FileDiffInfo]) -> String {
    let mut out = String::new();
    for file in files {
        let path = file.new_path.as_deref().or(file.old_path.as_deref()).unwrap_or("?");
        out.push_str(&format!("--- {path} ({})\n", file.status));
        for hunk in &file.hunks {
            out.push_str(&hunk.header);
            out.push('\n');
            for line in &hunk.lines {
                out.push_str(&line.origin);
                out.push_str(&line.content);
                out.push('\n');
            }
        }
        out.push('\n');
    }
    out
}

pub fn stage_file(path: &str, file_path: &str) -> Result<(), String> {
    let repo = open(path)?;
    // An LFS path is staged by git, whose `clean` filter turns it into a pointer; libgit2 would stage
    // the whole binary — see `features.rs`.
    if super::features::stage_needs_cli(&repo, file_path) {
        return super::features::cli_add(path, &[file_path]);
    }
    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    let abs = Path::new(path).join(file_path);
    if abs.exists() {
        index.add_path(Path::new(file_path)).map_err(|e| e.message().to_string())?;
    } else {
        index.remove_path(Path::new(file_path)).map_err(|e| e.message().to_string())?;
    }
    index.write().map_err(|e| e.message().to_string())?;
    Ok(())
}

pub fn stage_all(path: &str) -> Result<(), String> {
    let repo = open(path)?;
    // Same reason as `stage_file`: with LFS in play, only git can stage the tree correctly.
    if super::features::stage_all_needs_cli(&repo) {
        return super::features::cli_add_all(path);
    }
    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    index
        .add_all(["*"].iter(), IndexAddOption::DEFAULT, None)
        .map_err(|e| e.message().to_string())?;
    index.write().map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Before the first commit there is no tree to reset the path back to, so unstaging is dropping it
/// from the index outright — what `git rm --cached` does. The file itself is left on disk, so it
/// lands back in "Cambios" as untracked, which is where it came from.
pub fn unstage_file(path: &str, file_path: &str) -> Result<(), String> {
    let repo = open(path)?;
    let Ok(head) = repo.head() else {
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        index.remove_path(Path::new(file_path)).map_err(|e| e.message().to_string())?;
        index.write().map_err(|e| e.message().to_string())?;
        return Ok(());
    };
    let head_commit = head.peel_to_commit().map_err(|e| e.message().to_string())?;
    repo.reset_default(Some(head_commit.as_object()), [file_path])
        .map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Same unborn-HEAD case as [`unstage_file`]: with no tree to read back, unstaging everything is
/// emptying the index.
pub fn unstage_all(path: &str) -> Result<(), String> {
    let repo = open(path)?;
    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    match repo.head() {
        Ok(head) => {
            let head_tree = head.peel_to_tree().map_err(|e| e.message().to_string())?;
            index.read_tree(&head_tree).map_err(|e| e.message().to_string())?;
        }
        Err(_) => index.clear().map_err(|e| e.message().to_string())?,
    }
    index.write().map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Removes an untracked file and any directories it leaves empty behind it.
///
/// Shared by the one-file and the whole-panel discard so the two cannot drift on what "discard an
/// untracked file" means. Git records no empty directories, so the folder an untracked file lived
/// in is usually untracked itself and would otherwise linger in the tree as a stray empty node.
/// `remove_dir` only ever succeeds on an already-empty directory, so walking up until it fails
/// cannot take anything with it.
fn remove_untracked(workdir: &Path, file_path: &str) -> Result<(), String> {
    let full = workdir.join(file_path);
    match std::fs::remove_file(&full) {
        Ok(()) => {}
        // Already gone is the outcome we wanted.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("{file_path}: {e}")),
    }
    let mut parent = full.parent().map(|p| p.to_path_buf());
    while let Some(dir) = parent {
        if dir == workdir || std::fs::remove_dir(&dir).is_err() {
            break;
        }
        parent = dir.parent().map(|p| p.to_path_buf());
    }
    Ok(())
}

/// Discards one row of the "Changes" section: a tracked file goes back to what the index holds, an
/// untracked file is deleted from disk.
///
/// **The path is classified before anything is done to it**, exactly as [`discard_all_changes`]
/// does, and that is the whole point of the function's shape. It used to be a single
/// `checkout_index` with the path as a pathspec, which is right for a tracked file and a **silent
/// no-op for an untracked one**: `checkout_index` writes what the index contains, an untracked file
/// is by definition not in the index, so there was nothing to write — and the call returned `Ok`.
/// The row stayed on screen, no error was raised, and "discard sometimes does nothing" is exactly
/// what that looks like from the outside.
///
/// A conflicted path is refused rather than silently skipped. `discard_all_changes` can skip one
/// quietly because it is clearing a whole list and the conflict banner is still on screen saying
/// what is left; here the user aimed at one specific row, so nothing happening needs a reason.
pub fn discard_file_changes(path: &str, file_path: &str) -> Result<(), String> {
    let repo = open(path)?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| "bare repository".to_string())?
        .to_path_buf();

    // The conflict check comes first, and out of the *index* rather than out of the status.
    //
    // `status_file` cannot answer for a conflicted path at all — it fails with "ambiguous path",
    // because the path is in the index three times, at stages 1, 2 and 3. Letting that error escape
    // would put a libgit2 internal in front of the user for a situation the app understands
    // perfectly well. `has_conflicts` is a flag on the index that is already loaded, so the common
    // case costs nothing.
    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    if index.has_conflicts() {
        let conflicts = index.conflicts().map_err(|e| e.message().to_string())?;
        for conflict in conflicts.flatten() {
            let named = [&conflict.our, &conflict.their, &conflict.ancestor]
                .iter()
                .filter_map(|entry| entry.as_ref())
                .any(|entry| entry.path == file_path.as_bytes());
            if named {
                return Err(format!("{file_path}: resolve the conflict first"));
            }
        }
    }

    // `status_file` rather than a filtered `statuses()`: it answers for one path without walking
    // the tree, which on a repo with a real `node_modules` is the difference between instant and
    // several seconds — and this runs on every click of a discard button.
    let status = repo
        .status_file(Path::new(file_path))
        .map_err(|e| format!("{file_path}: {}", e.message()))?;

    if status.is_wt_new() {
        return remove_untracked(&workdir, file_path);
    }

    // An LFS path's index copy is a pointer: libgit2's checkout would write the pointer text over the
    // file, where `git checkout` runs the smudge filter and puts the real content back.
    if super::features::stage_needs_cli(&repo, file_path) {
        let out = super::cli::run_in(path, &["checkout", "--", file_path], &[])?;
        return if out.success { Ok(()) } else { Err(format!("{file_path}: {}", out.detail())) };
    }

    // Everything else the panel can list under Changes — modified, deleted, typechanged, or the
    // working-tree half of a rename — is in the index and comes back from it.
    //
    // One path, and deliberately one: a *single* pathspec becomes the workdir iterator's start and
    // end bound (`git_pathspec_prefix`), so an ignored `node_modules` sorts outside the range and is
    // rejected at the root frame instead of being descended into. See the long note in
    // [`discard_all_changes`] for why batching paths is what breaks that on Windows.
    let mut cb = git2::build::CheckoutBuilder::new();
    cb.force().path(file_path);
    repo.checkout_index(Some(&mut index), Some(&mut cb))
        .map_err(|e| format!("{file_path}: {}", e.message()))?;
    Ok(())
}

/// Discards everything the "Changes" section lists: tracked files go back to what the index holds,
/// untracked files are deleted from disk. Staged content is deliberately left alone — this clears
/// exactly what that section shows, so a file staged *and* edited afterwards keeps its staged part.
/// Conflicted paths are skipped too: resolving a merge is the conflict banner's job, not this one.
pub fn discard_all_changes(path: &str) -> Result<(), String> {
    let repo = open(path)?;
    let workdir = repo
        .workdir()
        .ok_or_else(|| "bare repository".to_string())?
        .to_path_buf();

    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true).recurse_untracked_dirs(true);
    let statuses = repo.statuses(Some(&mut opts)).map_err(|e| e.message().to_string())?;

    let mut tracked: Vec<String> = vec![];
    let mut untracked: Vec<String> = vec![];
    let mut conflicted = false;
    for entry in statuses.iter() {
        let Ok(file_path) = entry.path() else { continue };
        let status = entry.status();
        if status.is_conflicted() {
            conflicted = true;
            continue;
        }
        if status.is_wt_new() {
            untracked.push(file_path.to_string());
        } else if status.is_wt_modified()
            || status.is_wt_deleted()
            || status.is_wt_renamed()
            || status.is_wt_typechange()
        {
            tracked.push(file_path.to_string());
        }
    }

    if !tracked.is_empty() {
        let mut index = repo.index().map_err(|e| e.message().to_string())?;

        // No pathspec, and that is the whole point: a *many-path* checkout is what breaks on
        // Windows.
        //
        // `checkout_action_wd_only` (libgit2 checkout.c:373-381) answers a working-directory
        // directory that matches no pathspec by calling `git_iterator_advance_into` on it, with no
        // ignore check in front — it cannot prove that nothing underneath will match, so it
        // descends into every non-matching directory, `node_modules` included. Each frame it
        // pushes then length-validates the *absolute* path of every dirent it reads
        // (iterator.c:1410) before any filtering, and on Windows that is a flat 260-character
        // count (fs_path.c:1657-1666). One pnpm path is over it and the whole discard dies with
        // "path too long".
        //
        // With no pathspec the match is vacuously true (pathspec.c:213-214), so the same walk goes
        // through `git_iterator_advance_over` instead (checkout.c:430) — and that one consults
        // `git_ignore__lookup` first and steps *over* an ignored directory without entering it.
        // Ignored trees are never opened, so the long path is never built; it is also dramatically
        // faster on a repo with a real `node_modules`.
        //
        // Nothing about what gets written changes: restoring "every tracked path whose working
        // tree differs from the index" is by definition the set `tracked` already holds, which is
        // still what decides whether there is anything to do at all. And FORCE on its own never
        // touches untracked or ignored files — removing those needs `REMOVE_UNTRACKED` /
        // `REMOVE_IGNORED` (checkout.c:437-442), which is exactly why the loop below deletes the
        // untracked ones by hand and stays confined to what the panel listed.
        if conflicted {
            // A merge is in progress, and a pathspec-free FORCE checkout would find each
            // conflicted path in the index at stages 1/2/3, delete the working file
            // (checkout.c:390-396) and rewrite it from those stages with fresh conflict markers —
            // throwing away whatever the user had already resolved by hand. That is the one
            // promise in this function's doc comment that an empty pathspec would break.
            //
            // So keep the paths here, but issue them *one at a time*. A single-path checkout makes
            // that path the pathspec's common prefix (`git_pathspec_prefix`, pathspec.c:21-45),
            // which libgit2 installs as the workdir iterator's start *and* end bound
            // (checkout.c:2584-2585); `node_modules` then sorts outside the range and is rejected
            // at the root frame (iterator.c:1201-1224) rather than descended. Batching the paths
            // is what collapses that prefix to nothing and removes the bound — which is the bug.
            //
            // Not `skip_unmerged(true)`: that disables only the *recreate* half (checkout.c:1228)
            // while the queued removal still fires, so it would delete the conflicted file outright.
            for file_path in &tracked {
                let mut cb = git2::build::CheckoutBuilder::new();
                cb.force().path(file_path);
                repo.checkout_index(Some(&mut index), Some(&mut cb))
                    .map_err(|e| format!("{file_path}: {}", e.message()))?;
            }
        } else {
            let mut cb = git2::build::CheckoutBuilder::new();
            cb.force();
            repo.checkout_index(Some(&mut index), Some(&mut cb))
                .map_err(|e| e.message().to_string())?;
        }
    }

    // Collected rather than returned on the first failure: a "discard everything" that stops at the
    // first file Windows has locked leaves the panel in a state nobody can reason about — some rows
    // gone, some not, and one error naming only the file it gave up on.
    let mut failures: Vec<String> = vec![];
    for file_path in &untracked {
        let full = workdir.join(file_path);
        match std::fs::remove_file(&full) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                failures.push(format!("{file_path}: {e}"));
                // The file is still there, so the empty-parent walk below has nothing to do.
                continue;
            }
        }
        // The directory a deleted untracked file lived in is often untracked itself (git records no
        // empty directories), so leaving it behind would show up as a stray empty folder in the
        // file tree. `remove_dir` only ever succeeds on an already-empty directory, so walking up
        // until it fails can't take anything with it.
        let mut parent = full.parent().map(|p| p.to_path_buf());
        while let Some(dir) = parent {
            if dir == workdir || std::fs::remove_dir(&dir).is_err() {
                break;
            }
            parent = dir.parent().map(|p| p.to_path_buf());
        }
    }

    if !failures.is_empty() {
        return Err(failures.join("; "));
    }

    Ok(())
}

pub fn commit(
    path: &str,
    message: &str,
    author_name: Option<String>,
    author_email: Option<String>,
) -> Result<String, String> {
    // Hooks or signing: the commit has to be git's own, or the hooks never run and nothing is
    // signed — see `features.rs`. `git commit` finishes a stopped merge, revert or cherry-pick on its
    // own terms, so this goes before the in-progress handling below rather than after it.
    if super::features::detect(path)?.commits_via_cli() {
        let author = author_name.zip(author_email);
        return super::features::commit_via_cli(path, Some(message), super::features::CliCommit::New, author);
    }
    // The in-process commit takes the write lock the other writes take; the CLI one above does not.
    // That one can run hooks for a minute, and git's own `index.lock` already turns a stage clicked
    // meanwhile into an error. This one is milliseconds, and without the lock a checkout or a
    // stage from another window could land between reading the index and finishing a merge's
    // state, which libgit2 does in several steps.
    let _write = super::write_lock(path);
    let repo = open(path)?;

    let sig = match (author_name, author_email) {
        (Some(name), Some(email)) => {
            Signature::now(&name, &email).map_err(|e| e.message().to_string())?
        }
        _ => super::identity::repo_signature(&repo)?,
    };

    let mut index = repo.index().map_err(|e| e.message().to_string())?;
    // libgit2's own words for this are "cannot create a tree from a not fully merged index", which
    // says nothing a person can act on.
    if index.has_conflicts() {
        return Err(format!("{}resolve the conflicts first", super::merge::UNRESOLVED_CONFLICTS_PREFIX));
    }

    // A merge, revert or cherry-pick that stopped for the user: the commit made now *is* that
    // operation's commit, which is what `git commit` does in the same state. Committing it as an
    // ordinary one-parent commit used to drop the merged branch from the history and leave
    // `MERGE_HEAD` behind, so the banner went on asking for a merge that had already been committed.
    // A rebase or a multi-commit sequence is git's own to walk, so a commit there stays ordinary.
    let state = repo.state();
    if let Some(kind) = super::merge::OperationKind::of(state) {
        if !super::merge::is_sequenced(state) {
            return super::merge::commit_in_progress(&repo, kind, Some(message), sig);
        }
    }

    let tree_oid = index.write_tree().map_err(|e| e.message().to_string())?;
    let tree = repo.find_tree(tree_oid).map_err(|e| e.message().to_string())?;

    let parent_commit = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
    let parents: Vec<&git2::Commit> = parent_commit.iter().collect();

    let oid = repo
        .commit(Some("HEAD"), &sig, &sig, message, &tree, &parents)
        .map_err(|e| e.message().to_string())?;

    Ok(oid.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use git2::Repository;
    use std::fs;

    /// A repo with one committed file, in a throwaway directory.
    fn fixture() -> (std::path::PathBuf, Repository) {
        let dir = std::env::temp_dir().join(format!("cf-diff-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let repo = Repository::init(&dir).unwrap();
        fs::write(dir.join("tracked.txt"), "original\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("tracked.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let sig = Signature::now("Test", "test@example.com").unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "initial", &tree, &[]).unwrap();
        }
        (dir, repo)
    }

    /// What a re-review would read: the PR's own new commits and files, not the ones a merge of the
    /// target branch brought along — and a rewritten history is said, not mistaken for new work.
    #[test]
    fn changes_since_a_reviewed_commit() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();
        let sig = Signature::now("Ana", "ana@example.com").unwrap();
        let root = repo.head().unwrap().peel_to_commit().unwrap();
        let commit = |msg: &str, file: &str, parents: &[&git2::Commit]| {
            let blob = repo.blob(msg.as_bytes()).unwrap();
            let mut tree = git2::build::TreeUpdateBuilder::new();
            tree.upsert(file, blob, git2::FileMode::Blob);
            let mut base = parents[0].tree().unwrap();
            for other in &parents[1..] {
                base = repo.find_tree(repo.merge_trees(&root.tree().unwrap(), &base, &other.tree().unwrap(), None).unwrap().write_tree_to(&repo).unwrap()).unwrap();
            }
            let tree = repo.find_tree(tree.create_updated(&repo, &base).unwrap()).unwrap();
            repo.find_commit(repo.commit(None, &sig, &sig, msg, &tree, parents).unwrap()).unwrap()
        };
        let reviewed = commit("feature", "a.txt", &[&root]);
        let fix = commit("fix", "b.txt", &[&reviewed]);
        let upstream = commit("someone else's", "main.txt", &[&root]);
        repo.branch("target", &upstream, false).unwrap();
        let merged = commit("merge target", "a.txt", &[&fix, &upstream]);
        let sha = |c: &git2::Commit| c.id().to_string();

        let since = changes_since(path, &sha(&reviewed), &sha(&merged), "target").unwrap();
        assert_eq!(since.commits.iter().map(|c| c.summary.as_str()).collect::<Vec<_>>(), ["merge target", "fix"]);
        assert_eq!((since.total_commits, since.commits[0].author.as_str()), (2, "Ana"));
        assert_eq!(since.files, ["a.txt", "b.txt"]);
        assert!(!since.rewritten);

        let amended = commit("feature, amended", "a.txt", &[&root]);
        let since = changes_since(path, &sha(&reviewed), &sha(&amended), "target").unwrap();
        assert!(since.rewritten);
        assert_eq!((since.total_commits, since.files.as_slice()), (1, &["a.txt".to_string()][..]));

        // The reviewed commit is no longer in the clone: the whole pull request is new.
        let gone = "1234567890123456789012345678901234567890";
        assert!(has_commit(path, &sha(&merged)) && !has_commit(path, gone) && !has_commit(path, "target"));
        assert!(has_commit(path, &sha(&merged)[..12]));
        let since = changes_since(path, gone, &sha(&fix), "target").unwrap();
        assert!(since.rewritten);
        assert_eq!((since.total_commits, since.files.len()), (2, 2));

        fs::remove_dir_all(&dir).ok();
    }

    /// `-w` sees no change in a file that only moved its whitespace, and the plain diff still does.
    #[test]
    fn a_whitespace_only_edit_vanishes_when_whitespace_is_ignored() {
        let (dir, _repo) = fixture();
        let root = dir.to_str().unwrap();
        fs::write(dir.join("tracked.txt"), "  original   \n").unwrap();
        let plain = get_file_diff_with(root, "tracked.txt", false, None, false).unwrap().expect("a change");
        assert!(plain.hunks.iter().any(|h| h.lines.iter().any(|l| l.origin == "+")));
        let blind = get_file_diff_with(root, "tracked.txt", false, None, true).unwrap();
        assert!(blind.map_or(true, |f| f.hunks.iter().all(|h| h.lines.iter().all(|l| l.origin == " "))));
        fs::remove_dir_all(&dir).ok();
    }

    /// A file at a revision: the committed text, `None` where it is not, an error for no such revision.
    #[test]
    fn a_file_is_read_at_a_revision() {
        let (dir, _repo) = fixture();
        let root = dir.to_str().unwrap();
        fs::write(dir.join("tracked.txt"), "edited\n").unwrap();
        assert_eq!(file_at_revision(root, "HEAD", "tracked.txt").unwrap().as_deref(), Some("original\n"));
        assert!(file_at_revision(root, "HEAD", "missing.txt").unwrap().is_none());
        assert!(file_at_revision(root, "no-such-branch", "tracked.txt").is_err());
        fs::remove_dir_all(&dir).ok();
    }

    /// Two commits compared tree to tree, whole or one path at a time.
    #[test]
    fn two_revisions_are_compared_directly() {
        let (dir, repo) = fixture();
        let root = dir.to_str().unwrap();
        let first = repo.head().unwrap().target().unwrap().to_string();
        fs::write(dir.join("tracked.txt"), "second\n").unwrap();
        fs::write(dir.join("new.txt"), "new\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("tracked.txt")).unwrap();
        index.add_path(Path::new("new.txt")).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = Signature::now("Test", "test@example.com").unwrap();
        let parent = repo.head().unwrap().peel_to_commit().unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "second", &tree, &[&parent]).unwrap();

        assert_eq!(get_revisions_diff(root, &first, "HEAD", None).unwrap().len(), 2);
        let one = get_revisions_diff(root, &first, "HEAD", Some("tracked.txt")).unwrap();
        assert_eq!(one.len(), 1);
        assert!(get_revisions_diff(root, "HEAD", "HEAD", None).unwrap().is_empty());
        fs::remove_dir_all(&dir).ok();
    }

    /// The gutter's base is the index copy: an unsaved or unstaged edit is measured from it, and
    /// staging moves the base with it — exactly what `git diff` shows.
    #[test]
    fn quick_diff_base_is_the_index_copy() {
        let (dir, repo) = fixture();
        let root = dir.to_str().unwrap();
        fs::write(dir.join("tracked.txt"), "staged\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("tracked.txt")).unwrap();
        index.write().unwrap();
        fs::write(dir.join("tracked.txt"), "working\n").unwrap();

        assert_eq!(quick_diff_base(root, "tracked.txt", false).unwrap().as_deref(), Some("staged\n"));
        // A staged-only change is drawn from HEAD, so that is its base.
        assert_eq!(quick_diff_base(root, "tracked.txt", true).unwrap().as_deref(), Some("original\n"));
    }

    /// No base at all for a file git does not track — the editor falls back to its marks from disk.
    #[test]
    fn quick_diff_base_is_none_for_an_untracked_file() {
        let (dir, _repo) = fixture();
        fs::write(dir.join("scratch.txt"), "new\n").unwrap();

        assert_eq!(quick_diff_base(dir.to_str().unwrap(), "scratch.txt", false).unwrap(), None);
    }

    /// "Stage all, then analyze before committing": the uncommitted diff holds the staged change, a
    /// file staged and edited again appears once as it stands on disk, and untracked files come with
    /// their content. The index → working tree diff sees none of the staged change.
    #[test]
    fn the_uncommitted_diff_includes_what_is_staged() {
        let (dir, repo) = fixture();
        let root = dir.to_str().unwrap();
        fs::write(dir.join("tracked.txt"), "staged\n").unwrap();
        fs::write(dir.join("added.txt"), "new file\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("tracked.txt")).unwrap();
        index.add_path(Path::new("added.txt")).unwrap();
        index.write().unwrap();

        assert!(get_working_diff_with_context(root, Some(3)).unwrap().is_empty(), "everything is staged");
        let staged_only = get_uncommitted_diff(root, Some(3)).unwrap();
        let paths: Vec<_> = staged_only.iter().filter_map(|f| f.new_path.clone()).collect();
        assert_eq!(paths, vec!["added.txt".to_string(), "tracked.txt".to_string()]);

        fs::write(dir.join("tracked.txt"), "edited after staging\n").unwrap();
        fs::write(dir.join("scratch.txt"), "untracked\n").unwrap();
        let all = get_uncommitted_diff(root, Some(3)).unwrap();
        let tracked: Vec<_> = all.iter().filter(|f| f.new_path.as_deref() == Some("tracked.txt")).collect();
        assert_eq!(tracked.len(), 1, "one entry per file, not one per side of the index");
        let added_lines: Vec<&str> = tracked[0].hunks.iter().flat_map(|h| &h.lines).filter(|l| l.origin == "+").map(|l| l.content.as_str()).collect();
        assert_eq!(added_lines, vec!["edited after staging"], "measured from HEAD to what is on disk");
        let scratch = all.iter().find(|f| f.new_path.as_deref() == Some("scratch.txt")).expect("untracked file listed");
        assert!(!scratch.hunks.is_empty(), "with its content");
    }

    /// Git for Windows turns `core.symlinks` off and pnpm fills `node_modules` with junctions — links
    /// to directories. libgit2 reads such a link *as a file* to diff it and, finding a directory,
    /// failed the whole list with "requested file is a directory". Now the link comes back as itself
    /// with no lines, and every other entry exactly as it would have without it.
    #[cfg(unix)]
    #[test]
    fn an_untracked_link_to_a_directory_does_not_sink_the_diff() {
        let (dir, repo) = fixture();
        let root = dir.to_str().unwrap();
        repo.config().unwrap().set_bool("core.symlinks", false).unwrap();
        fs::create_dir_all(dir.join("store/pkg")).unwrap();
        fs::write(dir.join("store/pkg/index.js"), "module.exports = 1;\n").unwrap();
        fs::write(dir.join("scratch.txt"), "untracked\n").unwrap();
        fs::write(dir.join("tracked.txt"), "edited\n").unwrap();
        let lists = || [get_working_diff_with_context(root, Some(3)).unwrap(), get_uncommitted_diff(root, Some(3)).unwrap()];
        let json = |files: &[FileDiffInfo]| serde_json::to_string(files).unwrap();
        let without_link = lists();

        fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::os::unix::fs::symlink(dir.join("store/pkg"), dir.join("node_modules/pkg")).unwrap();

        // The premise, on a handle opened after the config change (a repository caches it): libgit2
        // still trips over the link. The day this fails, the fallback can go.
        let fresh = Repository::open(&dir).unwrap();
        let mut opts = DiffOptions::new();
        opts.include_untracked(true).show_untracked_content(true).recurse_untracked_dirs(true);
        let raw = fresh
            .diff_index_to_workdir(None, Some(&mut opts))
            .map_err(|e| e.message().to_string())
            .and_then(|diff| collect_diff(&diff));
        assert!(raw.is_err_and(|e| e.contains(DIRECTORY_READ)), "libgit2 no longer fails on it");

        for (mut files, before) in lists().into_iter().zip(&without_link) {
            let at = files
                .iter()
                .position(|f| f.new_path.as_deref() == Some("node_modules/pkg"))
                .expect("the link is listed");
            let link = files.remove(at);
            assert!(link.hunks.is_empty() && !link.binary);
            assert_eq!(json(&files), json(before), "everything else exactly as without the link");
        }

        let link = get_file_diff(root, "node_modules/pkg", false, Some(3)).unwrap().expect("its row opens");
        assert!(link.hunks.is_empty());
    }

    /// The bug this function was rewritten for: an untracked file is not in the index, so the
    /// `checkout_index` this used to be had nothing to write and returned `Ok` having done nothing.
    #[test]
    fn discarding_an_untracked_file_deletes_it() {
        let (dir, _repo) = fixture();
        fs::write(dir.join("scratch.txt"), "never committed\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "scratch.txt").unwrap();

        assert!(!dir.join("scratch.txt").exists(), "the untracked file should be gone");
    }

    /// And the directory it lived in goes with it, since git records no empty directories and a
    /// stray empty folder in the tree is its own kind of "discard didn't work".
    #[test]
    fn discarding_an_untracked_file_takes_its_empty_parents() {
        let (dir, _repo) = fixture();
        fs::create_dir_all(dir.join("a/b")).unwrap();
        fs::write(dir.join("a/b/scratch.txt"), "x\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "a/b/scratch.txt").unwrap();

        assert!(!dir.join("a/b").exists(), "the empty parent should be gone");
        assert!(!dir.join("a").exists(), "and its empty parent too");
        // But never the working directory itself.
        assert!(dir.exists());
    }

    /// A directory that still holds something is left exactly where it is.
    #[test]
    fn discarding_an_untracked_file_keeps_a_parent_that_still_has_something_in_it() {
        let (dir, _repo) = fixture();
        fs::create_dir_all(dir.join("a")).unwrap();
        fs::write(dir.join("a/one.txt"), "x\n").unwrap();
        fs::write(dir.join("a/two.txt"), "keep me\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "a/one.txt").unwrap();

        assert!(!dir.join("a/one.txt").exists());
        assert_eq!(fs::read_to_string(dir.join("a/two.txt")).unwrap(), "keep me\n");
    }

    /// The ordinary case, unchanged by the rewrite.
    #[test]
    fn discarding_a_modified_file_restores_it_from_the_index() {
        let (dir, _repo) = fixture();
        fs::write(dir.join("tracked.txt"), "EDITED\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "tracked.txt").unwrap();

        assert_eq!(fs::read_to_string(dir.join("tracked.txt")).unwrap(), "original\n");
    }

    /// A deleted tracked file comes back.
    #[test]
    fn discarding_a_deleted_file_brings_it_back() {
        let (dir, _repo) = fixture();
        fs::remove_file(dir.join("tracked.txt")).unwrap();

        discard_file_changes(dir.to_str().unwrap(), "tracked.txt").unwrap();

        assert_eq!(fs::read_to_string(dir.join("tracked.txt")).unwrap(), "original\n");
    }

    /// Staged content is the floor, not HEAD — the same promise `discard_all_changes` makes. A file
    /// staged and then edited again keeps the staged version, because that is what the Changes row
    /// is showing a diff *against*.
    #[test]
    fn discarding_keeps_what_was_already_staged() {
        let (dir, repo) = fixture();
        fs::write(dir.join("tracked.txt"), "STAGED\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("tracked.txt")).unwrap();
            index.write().unwrap();
        }
        fs::write(dir.join("tracked.txt"), "EDITED AGAIN\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "tracked.txt").unwrap();

        assert_eq!(fs::read_to_string(dir.join("tracked.txt")).unwrap(), "STAGED\n");
    }

    /// One row means one file. The pathspec is a pattern, so a sibling whose name this one is a
    /// prefix of is the case worth pinning: losing an unrelated file to a discard would be the
    /// worst outcome this function has.
    #[test]
    fn discarding_one_file_leaves_a_prefix_named_sibling_alone() {
        let (dir, repo) = fixture();
        fs::write(dir.join("app.ts"), "a\n").unwrap();
        fs::write(dir.join("app.test.ts"), "b\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("app.ts")).unwrap();
            index.add_path(Path::new("app.test.ts")).unwrap();
            index.write().unwrap();
        }
        fs::write(dir.join("app.ts"), "EDITED\n").unwrap();
        fs::write(dir.join("app.test.ts"), "PRECIOUS\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), "app.ts").unwrap();

        assert_eq!(fs::read_to_string(dir.join("app.ts")).unwrap(), "a\n");
        assert_eq!(
            fs::read_to_string(dir.join("app.test.ts")).unwrap(),
            "PRECIOUS\n",
            "the sibling must not be touched"
        );
    }

    /// A filename that reads as a pathspec pattern still discards itself and nothing else.
    #[test]
    fn discarding_a_file_whose_name_looks_like_a_glob_still_works() {
        let (dir, repo) = fixture();
        let name = "report[2026].txt";
        fs::write(dir.join(name), "a\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new(name)).unwrap();
            index.write().unwrap();
        }
        fs::write(dir.join(name), "EDITED\n").unwrap();

        discard_file_changes(dir.to_str().unwrap(), name).unwrap();

        assert_eq!(fs::read_to_string(dir.join(name)).unwrap(), "a\n");
    }

    /// A conflicted path is refused out loud. `discard_all_changes` skips one quietly because the
    /// banner is still on screen explaining what is left; a click aimed at one row needs a reason.
    #[test]
    fn discarding_a_conflicted_file_says_why_it_will_not() {
        let (dir, repo) = fixture();
        // Stages 1/2/3 for one path is what a conflict is, written directly so the test does not
        // have to drive a whole merge to get there.
        let blob = repo.blob(b"theirs\n").unwrap();
        let mut index = repo.index().unwrap();
        for stage in 1..=3u16 {
            let entry = git2::IndexEntry {
                ctime: git2::IndexTime::new(0, 0),
                mtime: git2::IndexTime::new(0, 0),
                dev: 0,
                ino: 0,
                mode: 0o100644,
                uid: 0,
                gid: 0,
                file_size: 0,
                id: blob,
                flags: stage << 12,
                flags_extended: 0,
                path: b"tracked.txt".to_vec(),
            };
            index.add(&entry).unwrap();
        }
        index.write().unwrap();
        drop(index);

        let err = discard_file_changes(dir.to_str().unwrap(), "tracked.txt").unwrap_err();

        assert!(err.contains("conflict"), "got: {err}");
    }

    /// The invariant `src/lib/diffText.ts` leans on. `reconstructSides` rebuilds both complete file
    /// texts out of the hunk list for Monaco's side-by-side DiffEditor, which only works while the
    /// diff carries every context line of the file. The *list* is allowed to be narrow — that is
    /// what `context_lines` is for, and it is where the JSON bloat lives — but the single-file
    /// command that feeds the split view must never be. Lowering it there would not read as a
    /// performance trade-off, it would render almost the whole file as deleted.
    #[test]
    fn one_file_comes_back_whole_even_when_the_list_is_narrow() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();

        let mut lines: Vec<String> = (1..=30).map(|n| format!("line {n}")).collect();
        fs::write(dir.join("wide.txt"), format!("{}\n", lines.join("\n"))).unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("wide.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let sig = Signature::now("Test", "test@example.com").unwrap();
            let parent = repo.head().unwrap().peel_to_commit().unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, "wide", &tree, &[&parent]).unwrap();
        }

        // One line changed in the middle of thirty.
        lines[14] = "line 15 edited".to_string();
        fs::write(dir.join("wide.txt"), format!("{}\n", lines.join("\n"))).unwrap();

        let narrow = get_working_diff_with_context(path, Some(3)).unwrap();
        let narrow_lines: usize =
            narrow.iter().flat_map(|f| f.hunks.iter()).map(|h| h.lines.len()).sum();
        assert!(narrow_lines < 20, "a narrow list diff must not carry the whole file, got {narrow_lines}");

        let whole = get_file_diff(path, "wide.txt", false, None).unwrap().expect("the edited file");
        // Exactly what `reconstructSides` does for the left-hand side.
        let original: Vec<&str> = whole
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.origin != "+")
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(original.len(), 30, "the original side must be the whole file");
        assert_eq!(original[0], "line 1");
        assert_eq!(original[14], "line 15");

        fs::remove_dir_all(&dir).ok();
    }

    /// The same whole-file invariant as above, on the commit-vs-parent path — which is the reason
    /// `get_commit_file_diff` exists rather than the caller filtering `get_commit_diff`'s result:
    /// that one is produced at libgit2's default three lines of context, so the side-by-side view
    /// would render the rest of the file as deleted.
    #[test]
    fn one_file_in_one_commit_comes_back_whole_and_against_its_parent() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();
        let sig = Signature::now("Test", "test@example.com").unwrap();

        let lines: Vec<String> = (1..=30).map(|n| format!("line {n}")).collect();
        let commit_all = |message: &str| {
            let mut index = repo.index().unwrap();
            index.add_all(["*"].iter(), IndexAddOption::DEFAULT, None).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let parent = repo.head().unwrap().peel_to_commit().unwrap();
            repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &[&parent]).unwrap()
        };

        fs::write(dir.join("wide.txt"), format!("{}\n", lines.join("\n"))).unwrap();
        // A second file in the same commit: the pathspec is what keeps it out of the answer.
        fs::write(dir.join("other.txt"), "unrelated\n").unwrap();
        commit_all("add wide and other");

        let mut edited = lines.clone();
        edited[14] = "line 15 edited".to_string();
        fs::write(dir.join("wide.txt"), format!("{}\n", edited.join("\n"))).unwrap();
        let second = commit_all("edit the middle of wide");

        let file = get_commit_file_diff(path, &second.to_string(), "wide.txt")
            .unwrap()
            .expect("wide.txt changed in that commit");
        assert_eq!(file.new_path.as_deref(), Some("wide.txt"));
        // Exactly what `reconstructSides` does for the left-hand side: the parent's whole file.
        let original: Vec<&str> = file
            .hunks
            .iter()
            .flat_map(|h| h.lines.iter())
            .filter(|l| l.origin != "+")
            .map(|l| l.content.as_str())
            .collect();
        assert_eq!(original.len(), 30, "the parent side must be the whole file");
        assert_eq!(original[14], "line 15");

        // A path the commit didn't touch is `None`, not an error and not the wrong file.
        assert!(get_commit_file_diff(path, &second.to_string(), "other.txt").unwrap().is_none());

        fs::remove_dir_all(&dir).ok();
    }

    /// A root commit has no parent to diff against, and the honest answer is "created here" — the
    /// whole file as added. No special case in the code, so this pins that `parent_tree: None` keeps
    /// behaving that way.
    #[test]
    fn a_file_created_in_the_first_commit_is_all_additions() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();
        let root = repo.head().unwrap().peel_to_commit().unwrap().id().to_string();

        let file = get_commit_file_diff(path, &root, "tracked.txt").unwrap().expect("added there");
        assert_eq!(file.status, "added");
        let lines: Vec<&str> = file.hunks.iter().flat_map(|h| h.lines.iter()).map(|l| l.origin.as_str()).collect();
        assert!(!lines.is_empty());
        assert!(lines.iter().all(|origin| *origin == "+"), "every line is an addition");

        fs::remove_dir_all(&dir).ok();
    }

    /// A path with nothing to show on the requested side is a race, not an error — the row was
    /// opened just after the file was staged.
    #[test]
    fn a_file_with_no_diff_on_that_side_is_none() {
        let (dir, _repo) = fixture();
        let path = dir.to_str().unwrap();
        assert!(get_file_diff(path, "tracked.txt", false, None).unwrap().is_none());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn discard_all_reverts_tracked_edits_and_removes_untracked_files() {
        let (dir, _repo) = fixture();
        let path = dir.to_str().unwrap();

        fs::write(dir.join("tracked.txt"), "edited\n").unwrap();
        fs::create_dir_all(dir.join("nested")).unwrap();
        fs::write(dir.join("nested/new.txt"), "brand new\n").unwrap();

        discard_all_changes(path).unwrap();

        assert_eq!(fs::read_to_string(dir.join("tracked.txt")).unwrap(), "original\n");
        assert!(!dir.join("nested/new.txt").exists());
        assert!(!dir.join("nested").exists(), "the emptied untracked directory should go too");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn discard_all_keeps_staged_content() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();

        // Staged edit, then a further unstaged edit on top of it: discarding must roll back only
        // the second one, leaving the index exactly as the user staged it.
        fs::write(dir.join("tracked.txt"), "staged version\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("tracked.txt")).unwrap();
            index.write().unwrap();
        }
        fs::write(dir.join("tracked.txt"), "unstaged version\n").unwrap();

        discard_all_changes(path).unwrap();

        assert_eq!(fs::read_to_string(dir.join("tracked.txt")).unwrap(), "staged version\n");
        let status = repo.status_file(Path::new("tracked.txt")).unwrap();
        assert!(status.is_index_modified(), "the staged change must survive");
        assert!(!status.is_wt_modified(), "nothing unstaged should be left");

        fs::remove_dir_all(&dir).ok();
    }

    /// The reason `discard_all_changes` still issues a path per file while a merge is unresolved.
    ///
    /// The bulk path dropped its pathspec to stop libgit2 descending into ignored trees on Windows
    /// (see the comment there). A pathspec-free FORCE checkout would find a conflicted path at
    /// index stages 1/2/3, delete the working file and rewrite it from those stages with fresh
    /// conflict markers — silently destroying a resolution the user had already typed. This pins
    /// that the conflicted file is left exactly as it was found while the rest of the discard still
    /// happens.
    ///
    /// Platform-independent: the long-path failure itself is Windows-only and cannot be reproduced
    /// here, so what this test guards is the *contract* the fix had to preserve, not the crash.
    #[test]
    fn discard_all_leaves_a_conflicted_path_alone() {
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();

        // A conflict, built by hand: the same path at all three merge stages.
        let base = repo.blob(b"base\n").unwrap();
        let ours = repo.blob(b"ours\n").unwrap();
        let theirs = repo.blob(b"theirs\n").unwrap();
        {
            let mut index = repo.index().unwrap();
            index.remove_path(Path::new("tracked.txt")).unwrap();
            for (stage, oid) in [(1u16, base), (2, ours), (3, theirs)] {
                let entry = git2::IndexEntry {
                    ctime: git2::IndexTime::new(0, 0),
                    mtime: git2::IndexTime::new(0, 0),
                    dev: 0,
                    ino: 0,
                    mode: 0o100644,
                    uid: 0,
                    gid: 0,
                    file_size: 0,
                    id: oid,
                    // Stage lives in bits 12-13 of `flags`; anything else there is not a stage.
                    flags: stage << 12,
                    flags_extended: 0,
                    path: b"tracked.txt".to_vec(),
                };
                index.add(&entry).unwrap();
            }
            index.write().unwrap();
        }
        // What the user has typed while resolving. Nothing here may overwrite it.
        fs::write(dir.join("tracked.txt"), "my careful resolution\n").unwrap();
        fs::write(dir.join("other.txt"), "untracked\n").unwrap();

        discard_all_changes(path).unwrap();

        assert_eq!(
            fs::read_to_string(dir.join("tracked.txt")).unwrap(),
            "my careful resolution\n",
            "a conflicted path is the conflict banner's business, not this button's",
        );
        assert!(!dir.join("other.txt").exists(), "the rest of the discard still has to happen");

        fs::remove_dir_all(&dir).ok();
    }

    /// A repository whose first commit hasn't happened yet. `repo.head()` fails there, and treating
    /// that as an error broke the very first thing anyone does in a fresh project: stage a file,
    /// change their mind. With no tree to reset against, unstaging is a plain index removal.
    #[test]
    fn unstaging_before_the_first_commit_drops_the_path_instead_of_failing() {
        let dir = std::env::temp_dir().join(format!("cf-diff-empty-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Repository::init(&dir).unwrap();
        let path = dir.to_str().unwrap();
        fs::write(dir.join("a.txt"), "one\n").unwrap();
        fs::write(dir.join("b.txt"), "two\n").unwrap();

        // Read back through a fresh handle every time: the calls under test write `.git/index` from
        // their own `Repository`, and a handle opened here would keep serving its own snapshot.
        let staged = || -> Vec<String> {
            let repo = Repository::open(&dir).unwrap();
            let index = repo.index().unwrap();
            index.iter().map(|e| String::from_utf8_lossy(&e.path).into_owned()).collect()
        };

        stage_file(path, "a.txt").unwrap();
        stage_file(path, "b.txt").unwrap();
        assert_eq!(staged(), vec!["a.txt", "b.txt"]);

        unstage_file(path, "a.txt").unwrap();
        assert_eq!(staged(), vec!["b.txt"], "only the unstaged path leaves the index");
        assert!(dir.join("a.txt").exists(), "unstaging must not touch the working tree");

        unstage_all(path).unwrap();
        assert!(staged().is_empty(), "nothing may be left staged");
        assert!(dir.join("b.txt").exists());

        fs::remove_dir_all(&dir).ok();
    }

    /// A commit made from the ordinary commit box while a merge is stopped on conflicts is that
    /// merge's commit — two parents, state cleared — which is what `git commit` does there. It used
    /// to be a one-parent commit that left `MERGE_HEAD` behind.
    #[test]
    fn committing_during_a_merge_records_the_merge() {
        // The merge lands on the default branch, which the shipped lock rules cover.
        let _pinned = super::super::lock_rules::pin_for_test(&[]);
        let (dir, repo) = fixture();
        let path = dir.to_str().unwrap();
        {
            // The commit below signs with the repository's identity; pin one rather than depend on
            // whatever this machine has globally.
            let mut config = repo.config().unwrap().open_level(git2::ConfigLevel::Local).unwrap();
            config.set_str("user.name", "Test").unwrap();
            config.set_str("user.email", "test@example.com").unwrap();
        }
        let sig = Signature::now("Test", "test@example.com").unwrap();
        let base = repo.head().unwrap().peel_to_commit().unwrap();
        let base_branch = repo.head().unwrap().name().unwrap().to_string();

        // A side branch that rewrites the file, and a commit here that rewrites it differently.
        repo.branch("side", &base, false).unwrap();
        let blob_side = repo.blob(b"side\n").unwrap();
        let mut builder = repo.treebuilder(Some(&base.tree().unwrap())).unwrap();
        builder.insert("tracked.txt", blob_side, 0o100644).unwrap();
        let side_tree = repo.find_tree(builder.write().unwrap()).unwrap();
        repo.commit(Some("refs/heads/side"), &sig, &sig, "side", &side_tree, &[&base]).unwrap();
        fs::write(dir.join("tracked.txt"), "ours\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("tracked.txt")).unwrap();
        index.write().unwrap();
        let ours_tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let ours = repo.commit(Some(&base_branch), &sig, &sig, "ours", &ours_tree, &[&base]).unwrap();

        let outcome = super::super::merge::merge_branch(path, "side").unwrap();
        assert_eq!(outcome.status, "conflicts");

        let err = commit(path, "too early", None, None).unwrap_err();
        assert!(err.starts_with(super::super::merge::UNRESOLVED_CONFLICTS_PREFIX), "{err}");

        super::super::merge::resolve_conflict_side(path, "tracked.txt", "ours").unwrap();
        commit(path, "merged by hand", None, None).unwrap();

        let repo = Repository::open(&dir).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.parent_count(), 2, "the merged branch is recorded");
        assert_eq!(head.parent_id(0).unwrap(), ours);
        assert_eq!(head.message().unwrap(), "merged by hand");
        assert_eq!(repo.state(), git2::RepositoryState::Clean, "no MERGE_HEAD left behind");

        fs::remove_dir_all(&dir).ok();
    }

    /// No name to sign with is the one commit failure the UI answers with a form, so it has to be
    /// recognisable — tagged, instead of libgit2's sentence about a config value.
    #[test]
    fn a_commit_with_no_identity_is_tagged_for_the_form() {
        let (dir, repo) = fixture();
        {
            // An empty value at repository level beats whatever this machine has globally, which
            // is what makes the missing identity reproducible here.
            let mut config = repo.config().unwrap().open_level(git2::ConfigLevel::Local).unwrap();
            config.set_str("user.name", "").unwrap();
            config.set_str("user.email", "").unwrap();
        }
        fs::write(dir.join("tracked.txt"), "changed\n").unwrap();
        stage_file(dir.to_str().unwrap(), "tracked.txt").unwrap();

        let err = commit(dir.to_str().unwrap(), "message", None, None).unwrap_err();

        assert!(err.starts_with(super::super::identity::IDENTITY_MISSING_PREFIX), "got: {err}");

        // And the form's repository-level answer is what makes the retry go through.
        super::super::identity::set_repo_identity(dir.to_str().unwrap(), "Someone", "someone@example.com")
            .unwrap();
        commit(dir.to_str().unwrap(), "message", None, None).unwrap();
        let reopened = Repository::open(&dir).unwrap();
        let head = reopened.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.author().name().ok(), Some("Someone"));

        fs::remove_dir_all(&dir).ok();
    }
}
