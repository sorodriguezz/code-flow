use git2::{BranchType, ConfigLevel, ErrorCode, ObjectType, Repository};
use serde::{Deserialize, Serialize};

use super::lock_rules;
use super::repo::{open, unborn_head_branch};

/// Marks the one checkout failure the UI can offer a way out of: uncommitted work that the
/// switch would clobber. The frontend keys off this prefix to propose stashing instead of
/// dead-ending on the error — sniffing libgit2's English text ("N conflicts prevent
/// checkout") would break on its singular form and on any upstream rewording.
pub const CHECKOUT_CONFLICT_PREFIX: &str = "CHECKOUT_CONFLICT: ";

fn checkout_error(e: git2::Error) -> String {
    if e.code() == ErrorCode::Conflict {
        format!("{}{}", CHECKOUT_CONFLICT_PREFIX, e.message())
    } else {
        e.message().to_string()
    }
}

/// Marks a refusal that came from a locked local branch rather than from git itself. The frontend
/// keys off this prefix to say "this branch is locked" instead of surfacing a bare error — same
/// contract as `CHECKOUT_CONFLICT_PREFIX` above.
pub const BRANCH_LOCKED_PREFIX: &str = "BRANCH_LOCKED: ";

/// A branch lock lives in the repository's own config, alongside the `branch.<name>.remote` and
/// `.merge` entries git keeps there itself. That, rather than a row in codeflow.db, because it
/// means the guards below can run inside the git layer — where a repo path is all that's known,
/// with no project id to look a lock up by — and because the lock then survives a wiped database
/// and follows the repo into any other workspace it's added to.
///
/// libgit2 splits a config key on its first and last dot, so the branch name lands in the
/// (case-sensitive) subsection intact even when it contains dots or slashes: `feature/a.b`
/// becomes section `branch`, subsection `feature/a.b`, name `codeflowlocked`.
fn lock_key(branch: &str) -> String {
    format!("branch.{branch}.codeflowLocked")
}

/// The branch's own entry, if it has one. Three states, not two:
///
/// * absent — the branch has never been decided on, so [`lock_rules`] answers for it;
/// * `true`  — locked here, whatever the rules say;
/// * `false` — deliberately *unlocked* here, whatever the rules say.
///
/// The third state is what keeps the global list from being a cage: a rule covering `release/*`
/// still leaves you able to open the one release branch you're actually cutting today, without
/// editing a setting that applies to every repository you own.
fn read_override(config: &git2::Config, branch: &str) -> Option<bool> {
    config.get_bool(&lock_key(branch)).ok()
}

/// Whether the branch is locked right now, and whether it's the rule list saying so rather than
/// an entry in this repository. The second half is only for the UI — a padlock that can say
/// "this one comes from your settings" is the difference between a lock you understand and a lock
/// that appeared on its own.
fn resolve_lock(config: &git2::Config, branch: &str) -> (bool, bool) {
    match read_override(config, branch) {
        Some(explicit) => (explicit, false),
        None => {
            let by_rule = lock_rules::matches(branch);
            (by_rule, by_rule)
        }
    }
}

/// Writes the branch's own entry without checking that the branch exists — `delete_branch` needs
/// to clear one for a branch that has just stopped existing.
///
/// `Some(v)` pins the branch at `v`; `None` drops the entry so the rules answer for it again.
fn write_override(repo: &Repository, branch: &str, value: Option<bool>) -> Result<(), String> {
    // Write to the repository's own config explicitly — the multi-level config a repo hands back
    // would otherwise be free to land this in ~/.gitconfig, where it would leak across repos.
    let mut config = repo
        .config()
        .and_then(|c| c.open_level(ConfigLevel::Local))
        .map_err(|e| e.message().to_string())?;

    match value {
        Some(v) => config.set_bool(&lock_key(branch), v).map_err(|e| e.message().to_string())?,
        None => {
            if let Err(e) = config.remove(&lock_key(branch)) {
                // Clearing something that was never written is the requested end state, not a
                // failure.
                if e.code() != ErrorCode::NotFound {
                    return Err(e.message().to_string());
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchInfo {
    pub name: String,
    pub is_head: bool,
    pub is_remote: bool,
    pub upstream: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub target: Option<String>,
    /// Tip commit time, Unix seconds UTC — what "newest branch" means, and what the sidebar orders on.
    /// `None` only when the ref cannot be peeled to a commit (symbolic or broken); every ordinary
    /// branch, local or remote, has one.
    pub tip_time: Option<i64>,
    /// Locked to keep merges and pushes off it, by whichever of the two routes got there first:
    /// this branch's own padlock, or the app-wide rule list. Always false for remote-tracking
    /// branches — the lock is a local guard rail, not a server-side protected branch.
    pub is_locked: bool,
    /// True only when `is_locked` comes from the rule list rather than from a padlock clicked on
    /// this branch. Lets the UI say where a lock came from, and offer "stop locking every branch
    /// like this one" next to "unlock just this one".
    pub locked_by_rule: bool,
}

pub fn list_branches(path: &str) -> Result<Vec<BranchInfo>, String> {
    let repo = open(path)?;
    let mut result = Vec::new();
    let config = repo.config().map_err(|e| e.message().to_string())?;

    let branches = repo.branches(None).map_err(|e| e.message().to_string())?;
    for item in branches {
        let (branch, kind) = item.map_err(|e| e.message().to_string())?;
        let Some(name) = branch.name().map_err(|e| e.message().to_string())?.map(|s| s.to_string()) else {
            continue;
        };

        let is_remote = kind == BranchType::Remote;
        let target = branch.get().target().map(|oid| oid.to_string());
        // One ODB read of the tip commit per ref — cheaper than what this loop already pays for
        // `graph_ahead_behind` below, and it is what the sort at the end orders on. Remote-tracking
        // refs peel identically, so they get it for free.
        let tip_time = branch.get().peel_to_commit().ok().map(|c| c.time().seconds());

        let (mut ahead, mut behind) = (0, 0);
        let mut upstream = None;
        if !is_remote {
            if let Ok(up) = branch.upstream() {
                upstream = up.name().ok().flatten().map(|s| s.to_string());
                if let (Some(local_oid), Some(up_oid)) = (branch.get().target(), up.get().target()) {
                    if let Ok((a, b)) = repo.graph_ahead_behind(local_oid, up_oid) {
                        ahead = a;
                        behind = b;
                    }
                }
            }
        }

        let (is_locked, locked_by_rule) = if is_remote {
            (false, false)
        } else {
            resolve_lock(&config, &name)
        };

        result.push(BranchInfo {
            is_locked,
            locked_by_rule,
            name,
            is_head: branch.is_head(),
            is_remote,
            upstream,
            ahead,
            behind,
            target,
            tip_time,
        });
    }

    // The branch HEAD is on before the first commit exists.
    //
    // The loop above cannot produce it: `repo.branches()` iterates `refs/heads/`, and until
    // something is committed there is no ref there to iterate — which is why `git branch` prints
    // nothing in a fresh repository either.
    //
    // Listed anyway, because this sidebar is not `git branch`. It sits under a status bar that
    // names that branch, and a list that omits the one branch you are on — and are about to make
    // the first commit to — reads as a bug rather than as fidelity to the CLI. The asymmetry the
    // CLI lives with is one a GUI has no reason to inherit.
    //
    // Nothing downstream needs a special case: merge and delete are already hidden on the head row,
    // and `target: None` is the existing marker for "this ref has no commit to act on".
    if repo.head().is_err() {
        if let Some(name) = unborn_head_branch(&repo) {
            let (is_locked, locked_by_rule) = resolve_lock(&config, &name);
            result.push(BranchInfo {
                is_locked,
                locked_by_rule,
                name,
                is_head: true,
                is_remote: false,
                // No commit, so: nothing to track, nothing to be ahead or behind of, and no tip to
                // date the row by. `tip_time: None` sorts last, but `is_head` sorts first and wins.
                upstream: None,
                ahead: 0,
                behind: 0,
                target: None,
                tip_time: None,
            });
        }
    }

    // Newest first, so a capped list in the sidebar shows the branches actually in play rather than
    // whichever ten libgit2's ref iterator happened to yield first.
    //
    // HEAD is pinned ahead of the date, and that is not cosmetic: it is the one row the sidebar draws
    // in the accent colour, the answer to "which branch am I on", and a fifty-branch repository must
    // not be able to hide it behind a "show more". A `None` tip time sorts last and then by name, so a
    // ref that cannot be peeled at least has a fixed place instead of moving between calls.
    //
    // One global sort even though the vec interleaves locals and remotes: the callers that split them
    // filter, which preserves relative order on both sides.
    result.sort_by(|a, b| {
        b.is_head
            .cmp(&a.is_head)
            .then(b.tip_time.cmp(&a.tip_time))
            .then(a.name.cmp(&b.name))
    });

    Ok(result)
}

/// Locks or unlocks one local branch, overriding whatever the rule list says about it.
///
/// Asking for the state the rules already produce drops the entry instead of writing it, so the
/// branch goes back to following the list: unlocking a `release/*` branch that nothing else covers
/// leaves nothing behind in `.git/config`, and re-locking a rule-locked `main` doesn't pin it
/// against a rule the user might later remove.
pub fn set_branch_locked(path: &str, name: &str, locked: bool) -> Result<(), String> {
    let repo = open(path)?;
    // Refuse a name that isn't a local branch: the key would sit in the config forever with
    // nothing to apply to, and `list_branches` would never surface it again. The one exception is
    // the branch HEAD names in a repository with no commits yet — `main` right after `git init`
    // exists in every sense the user sees, and becomes a real ref with the first commit.
    if repo.find_branch(name, BranchType::Local).is_err() && !unborn_head_is(&repo, name) {
        return Err(format!("La rama «{name}» no existe."));
    }
    let value = if locked == lock_rules::matches(name) { None } else { Some(locked) };
    write_override(&repo, name, value)
}

/// The checked-out branch's name if it's locked. `None` on a detached HEAD or an unborn branch —
/// there's no branch there to protect.
/// Whether HEAD is an unborn branch called `name` — a repository with no commits yet.
fn unborn_head_is(repo: &Repository, name: &str) -> bool {
    repo.head().is_err()
        && repo.find_reference("HEAD").ok().and_then(|h| h.symbolic_target().ok().flatten().map(|t| t == format!("refs/heads/{name}"))).unwrap_or(false)
}

pub fn locked_head_branch(repo: &Repository) -> Option<String> {
    let head = repo.head().ok()?;
    if !head.is_branch() {
        return None;
    }
    let name = head.shorthand().ok()?;
    let config = repo.config().ok()?;
    resolve_lock(&config, name).0.then(|| name.to_string())
}

/// Gate for anything that would move or publish the current branch. Lives here, in the git layer,
/// so every route to a merge or a push goes through it — a disabled button in the sidebar only
/// covers the one the user can see.
pub fn guard_head_unlocked(repo: &Repository) -> Result<(), String> {
    match locked_head_branch(repo) {
        Some(name) => Err(format!("{BRANCH_LOCKED_PREFIX}{name}")),
        None => Ok(()),
    }
}

/// Same guard for the callers that only hold a path (the async remote operations).
pub fn guard_head_unlocked_at(path: &str) -> Result<(), String> {
    guard_head_unlocked(&open(path)?)
}

/// The same gate, aimed at a **named** branch rather than at HEAD.
///
/// `guard_head_unlocked_at` is right for `git push` because that publishes whatever is checked out.
/// Publishing one branch by name does not go anywhere near HEAD, so asking about HEAD would both
/// refuse the wrong thing (standing on a locked `main` while publishing `feature/x`) and let the
/// wrong thing through (publishing a locked `release/1.0` from an unlocked branch).
pub fn guard_branch_unlocked_at(path: &str, name: &str) -> Result<(), String> {
    let repo = open(path)?;
    let config = repo.config().map_err(|e| e.message().to_string())?;
    if resolve_lock(&config, name).0 {
        return Err(format!("{BRANCH_LOCKED_PREFIX}{name}"));
    }
    Ok(())
}

/// Marks the one refusal a per-branch fetch/pull can hit that isn't git failing: the branch
/// tracks nothing, so there is no remote ref to bring down. Same contract as the two prefixes
/// above — the frontend turns it into "this branch has no upstream" instead of surfacing a
/// refspec the user never wrote.
pub const NO_UPSTREAM_PREFIX: &str = "NO_UPSTREAM: ";

/// The remote a local branch tracks and the ref it merges from, as `("origin",
/// "refs/heads/feature/x")`.
///
/// Read out of `branch.<name>.remote` / `.merge` rather than off `Branch::upstream`, because the
/// pair is spliced straight into a refspec and `merge` is already the *remote-side* name. The
/// upstream branch's shorthand is `origin/feature/x`, and recovering the remote-side name from
/// that means guessing where the remote's name ends — which is exactly wrong for a remote called
/// `origin` that also has a branch called `origin/thing`.
pub fn upstream_of(path: &str, name: &str) -> Result<(String, String), String> {
    let repo = open(path)?;
    // Refuse an unknown name here rather than letting git answer with a refspec error: this is
    // reached from a row in a list, so the branch existing is the caller's claim to check.
    repo.find_branch(name, BranchType::Local)
        .map_err(|e| e.message().to_string())?;
    let config = repo.config().map_err(|e| e.message().to_string())?;
    let remote = config
        .get_string(&format!("branch.{name}.remote"))
        .map_err(|_| format!("{NO_UPSTREAM_PREFIX}{name}"))?;
    let merge = config
        .get_string(&format!("branch.{name}.merge"))
        .map_err(|_| format!("{NO_UPSTREAM_PREFIX}{name}"))?;
    // `remote = .` is git's way of saying the branch tracks another *local* branch (`git branch
    // --track a b`). There is nothing to ask a remote for, and the tracking refspec built from it
    // would name `refs/remotes/./…`, which is not a legal ref — so it is the same answer as
    // tracking nothing at all.
    if merge.is_empty() || remote == "." {
        return Err(format!("{NO_UPSTREAM_PREFIX}{name}"));
    }
    // A hand-written config may hold the short name. Everything this is spliced in beside is
    // fully qualified, so normalise instead of emitting `main:refs/heads/main`.
    let merge = if merge.starts_with("refs/") { merge } else { format!("refs/heads/{merge}") };
    Ok((remote, merge))
}

/// Whether a local branch of this name exists. The claim a caller holding a name off a list makes,
/// checked before it is spliced into a git command.
pub fn local_branch_exists(path: &str, name: &str) -> Result<bool, String> {
    let repo = open(path)?;
    // Bound rather than returned inline: the `Branch` borrows `repo`, and as the tail expression
    // its temporary would outlive the `repo` it points into.
    let found = repo.find_branch(name, BranchType::Local).is_ok();
    Ok(found)
}

/// Whether `name` is the branch checked out right now. False on a detached HEAD and on an unborn
/// one — neither is "standing on `name`", which is the only thing callers ask this to decide.
pub fn is_head_branch(path: &str, name: &str) -> Result<bool, String> {
    let repo = open(path)?;
    let Ok(head) = repo.head() else { return Ok(false) };
    Ok(head.is_branch() && head.shorthand().ok() == Some(name))
}

pub fn create_branch(path: &str, name: &str, start_point: Option<String>) -> Result<(), String> {
    let repo = open(path)?;
    let target = match start_point {
        Some(refname) => repo
            .revparse_single(&refname)
            .map_err(|e| e.message().to_string())?
            .peel_to_commit()
            .map_err(|e| e.message().to_string())?,
        None => repo
            .head()
            .map_err(|e| e.message().to_string())?
            .peel_to_commit()
            .map_err(|e| e.message().to_string())?,
    };
    repo.branch(name, &target, false).map_err(|e| e.message().to_string())?;
    Ok(())
}

/// How many commits deleting a local branch would leave unreachable: the ones on it that are
/// neither on HEAD nor on the branch's own upstream.
///
/// That is `git branch -d`'s test for "not fully merged". The app always deletes with the force of
/// `-D` once the user confirms, so this is what the confirmation has to say out loud instead — "3
/// commits will be lost" is a different question from "delete this branch?", and the old dialog
/// asked the second one about both. Zero for a branch whose tip cannot be read, which has nothing
/// countable to lose.
pub fn unmerged_commit_count(path: &str, name: &str) -> Result<usize, String> {
    let repo = open(path)?;
    let branch = repo
        .find_branch(name, BranchType::Local)
        .map_err(|e| e.message().to_string())?;
    let Some(tip) = branch.get().target() else { return Ok(0) };

    let mut walk = repo.revwalk().map_err(|e| e.message().to_string())?;
    walk.push(tip).map_err(|e| e.message().to_string())?;
    if let Some(head) = repo.head().ok().and_then(|h| h.target()) {
        walk.hide(head).map_err(|e| e.message().to_string())?;
    }
    if let Some(upstream) = branch.upstream().ok().and_then(|u| u.get().target()) {
        walk.hide(upstream).map_err(|e| e.message().to_string())?;
    }
    let mut count = 0;
    for oid in walk {
        oid.map_err(|e| e.message().to_string())?;
        count += 1;
    }
    Ok(count)
}

pub fn delete_branch(path: &str, name: &str, is_remote: bool) -> Result<(), String> {
    let repo = open(path)?;
    let kind = if is_remote { BranchType::Remote } else { BranchType::Local };
    let mut branch = repo
        .find_branch(name, kind)
        .map_err(|e| e.message().to_string())?;
    branch.delete().map_err(|e| e.message().to_string())?;
    // Take the branch's own entry down with it, so re-creating the name later doesn't come back
    // pinned by a config entry nothing on screen accounts for. A rule still applies to the
    // re-created branch, which is the point of a rule — that isn't leftover state.
    if !is_remote {
        write_override(&repo, name, None)?;
    }
    Ok(())
}

/// Renames a local branch. Its upstream comes along (git keeps `branch.<name>.*` with it), and so
/// does its padlock: a branch locked here stays locked under its new name.
pub fn rename_branch(path: &str, name: &str, new_name: &str) -> Result<(), String> {
    let repo = open(path)?;
    let new_name = new_name.trim();
    if new_name.is_empty() {
        return Err("The branch needs a name".to_string());
    }
    let config = repo.config().map_err(|e| e.message().to_string())?;
    let pinned = read_override(&config, name);
    let mut branch = repo
        .find_branch(name, BranchType::Local)
        .map_err(|e| e.message().to_string())?;
    branch.rename(new_name, false).map_err(|e| e.message().to_string())?;
    if pinned.is_some() {
        write_override(&repo, new_name, pinned)?;
    }
    Ok(())
}

/// Checks out an existing local branch (fast-forward-free "switch").
pub fn checkout_local_branch(path: &str, name: &str) -> Result<(), String> {
    let repo = open(path)?;
    let branch = repo
        .find_branch(name, BranchType::Local)
        .map_err(|e| e.message().to_string())?;
    let refname = branch
        .get()
        .name()
        .map_err(|_| "branch has no ref name")?
        .to_string();

    let object = repo
        .revparse_single(&refname)
        .map_err(|e| e.message().to_string())?;
    repo.checkout_tree(&object, None).map_err(checkout_error)?;
    repo.set_head(&refname).map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Detached checkout at any ref/commit (local branch, remote branch, tag, or raw SHA) —
/// mirrors `git checkout --detach <ref>`, never moves a branch pointer.
pub fn checkout_detached(path: &str, refname: &str) -> Result<(), String> {
    let repo = open(path)?;
    let object = repo
        .revparse_single(refname)
        .map_err(|e| e.message().to_string())?;
    let commit = object.peel(ObjectType::Commit).map_err(|e| e.message().to_string())?;
    repo.checkout_tree(&commit, None).map_err(checkout_error)?;
    repo.set_head_detached(commit.id()).map_err(|e| e.message().to_string())?;
    Ok(())
}

/// Gives a remote branch a local one that tracks it, without switching to it — the "bring it
/// down" half of [`checkout_remote_tracking`]. Returns the local branch's name.
///
/// Split out because the two halves are wanted separately: the branch list offers "bring this to
/// local" on a remote row so the branch joins the local list and can be fetched, pulled and
/// merged from where you already are, which is a different intent from leaving the branch you are
/// on. Reuses a local branch of that name rather than failing, so the button is idempotent.
pub fn track_remote_branch(path: &str, remote_branch: &str) -> Result<String, String> {
    let (_remote_name, short_name) = remote_branch
        .split_once('/')
        .ok_or("expected a name like 'origin/feature-x'")?;

    let repo = open(path)?;
    if repo.find_branch(short_name, BranchType::Local).is_ok() {
        return Ok(short_name.to_string());
    }

    let remote_ref = repo
        .find_branch(remote_branch, BranchType::Remote)
        .map_err(|e| e.message().to_string())?;
    let commit = remote_ref
        .get()
        .peel_to_commit()
        .map_err(|e| e.message().to_string())?;
    let mut local_branch = repo
        .branch(short_name, &commit, false)
        .map_err(|e| e.message().to_string())?;
    local_branch
        .set_upstream(Some(remote_branch))
        .map_err(|e| e.message().to_string())?;
    Ok(short_name.to_string())
}

/// "Connect" to a remote branch like VS Code does: creates a local branch tracking it
/// (or reuses one that already exists) and switches to it. Returns the local branch name.
pub fn checkout_remote_tracking(path: &str, remote_branch: &str) -> Result<String, String> {
    let short_name = track_remote_branch(path, remote_branch)?;
    checkout_local_branch(path, &short_name)?;
    Ok(short_name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::Path;

    /// A repo on `base` with one committed file, plus a `feature` branch that changed it —
    /// so switching between them touches the same path and can conflict with local edits.
    fn fixture() -> (std::path::PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("cf-branch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let repo = git2::Repository::init(&dir).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        // Keep checked-out content byte-identical to what was committed, whatever
        // core.autocrlf the machine running the tests happens to have set globally.
        config.set_bool("core.autocrlf", false).unwrap();

        let commit = |content: &str, message: &str| {
            fs::write(dir.join("a.txt"), content).unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("a.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let sig = repo.signature().unwrap();
            let parents = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
            let parents: Vec<_> = parents.iter().collect();
            repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &parents).unwrap();
        };

        commit("one\n", "initial");
        let base = repo.head().unwrap().shorthand().unwrap().to_string();
        let path = dir.to_str().unwrap();

        create_branch(path, "feature", None).unwrap();
        checkout_local_branch(path, "feature").unwrap();
        commit("feature\n", "feature edit");
        checkout_local_branch(path, &base).unwrap();

        (dir, base)
    }

    /// Detaching has to do three things at once — move the working tree, leave HEAD unattached, and
    /// leave no branch claiming to be head — and the sidebar/graph read all three back. Pinned
    /// together because a detach that only did two of them looked, on screen, like nothing happened.
    #[test]
    fn detaching_moves_the_tree_and_leaves_head_unattached() {
        let (dir, base) = fixture();
        let path = dir.to_str().unwrap();

        checkout_detached(path, "feature").unwrap();

        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "feature\n");
        let repo = git2::Repository::open(path).unwrap();
        assert!(repo.head_detached().unwrap());
        // Nothing shows as modified: the index moved with the tree.
        assert_eq!(repo.statuses(None).unwrap().len(), 0);
        drop(repo);

        let listed = list_branches(path).unwrap();
        assert!(listed.iter().all(|b| !b.is_head), "no branch is head while detached");
        // `get_status` is what tells the UI where the detached HEAD landed.
        let status = super::super::repo::get_status(path).unwrap();
        assert!(status.is_detached);
        assert_eq!(status.current_branch, None);
        assert!(status.head_oid.is_some());

        // And re-attaching to a branch puts everything back.
        checkout_local_branch(path, &base).unwrap();
        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n");
        let status = super::super::repo::get_status(path).unwrap();
        assert!(!status.is_detached);
        assert_eq!(status.current_branch.as_deref(), Some(base.as_str()));

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_lock_blocks_merging_into_the_locked_branch_but_not_out_of_it() {
        // `base` is whatever `git init` called it — `main` or `master`, both of which the shipped
        // rules cover. Pin an empty list so this test is about the padlock alone; the rules get
        // their own tests below.
        let _pinned = lock_rules::pin_for_test(&[]);
        let (dir, base) = fixture();
        let path = dir.to_str().unwrap();

        set_branch_locked(path, &base, true).unwrap();
        assert!(list_branches(path)
            .unwrap()
            .iter()
            .any(|b| b.name == base && b.is_locked));

        // On the locked branch: merging anything in is refused, and tagged for the UI.
        let err = super::super::merge::merge_branch(path, "feature").unwrap_err();
        assert!(err.starts_with(BRANCH_LOCKED_PREFIX), "unexpected error: {err}");

        // From an unlocked branch, merging *from* the locked one is fine — it doesn't move it.
        checkout_local_branch(path, "feature").unwrap();
        super::super::merge::merge_branch(path, &base).unwrap();

        // Unlocking clears the entry rather than storing `false`.
        set_branch_locked(path, &base, false).unwrap();
        assert!(list_branches(path).unwrap().iter().all(|b| !b.is_locked));
        checkout_local_branch(path, &base).unwrap();
        super::super::merge::merge_branch(path, "feature").unwrap();

        fs::remove_dir_all(&dir).ok();
    }

    /// Branch names carrying slashes and dots are exactly where a config key built by string
    /// formatting goes wrong, so the round-trip is pinned on one.
    #[test]
    fn a_lock_survives_a_branch_name_with_dots_and_slashes() {
        let _pinned = lock_rules::pin_for_test(&[]);
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();
        let name = "release/1.2.x";

        create_branch(path, name, None).unwrap();
        set_branch_locked(path, name, true).unwrap();
        assert!(list_branches(path).unwrap().iter().any(|b| b.name == name && b.is_locked));

        // Deleting the branch takes its lock with it, so re-creating the name comes back unlocked.
        delete_branch(path, name, false).unwrap();
        create_branch(path, name, None).unwrap();
        assert!(list_branches(path).unwrap().iter().any(|b| b.name == name && !b.is_locked));

        fs::remove_dir_all(&dir).ok();
    }

    /// A rename keeps the branch's padlock under its new name.
    #[test]
    fn a_renamed_branch_keeps_its_lock() {
        let _pinned = lock_rules::pin_for_test(&[]);
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();
        set_branch_locked(path, "feature", true).unwrap();
        rename_branch(path, "feature", "feature/renamed").unwrap();
        let listed = list_branches(path).unwrap();
        assert!(listed.iter().all(|b| b.name != "feature"));
        assert!(listed.iter().any(|b| b.name == "feature/renamed" && b.is_locked));
        assert!(rename_branch(path, "feature/renamed", "  ").is_err());
        fs::remove_dir_all(&dir).ok();
    }

    /// The app-wide list locks branches nobody has ever clicked a padlock on, in a repository that
    /// has never been opened before — which is the entire point of it existing.
    #[test]
    fn a_rule_locks_a_branch_with_no_entry_of_its_own() {
        let _pinned = lock_rules::pin_for_test(&["develop", "release/*"]);
        let (dir, base) = fixture();
        let path = dir.to_str().unwrap();

        create_branch(path, "develop", None).unwrap();
        create_branch(path, "release/1.2", None).unwrap();

        let listed = list_branches(path).unwrap();
        let of = |n: &str| listed.iter().find(|b| b.name == n).unwrap().clone();
        // Locked, and reported as the rules' doing so the UI can say so.
        assert!(of("develop").is_locked && of("develop").locked_by_rule);
        assert!(of("release/1.2").is_locked && of("release/1.2").locked_by_rule);
        // Nothing else is touched, `base` included — it isn't in the pinned list.
        assert!(!of("feature").is_locked && !of("feature").locked_by_rule);
        assert!(!of(&base).is_locked);

        // And the guard honours it: merging into a rule-locked branch is refused exactly like
        // merging into a hand-locked one.
        checkout_local_branch(path, "develop").unwrap();
        let err = super::super::merge::merge_branch(path, "feature").unwrap_err();
        assert!(err.starts_with(BRANCH_LOCKED_PREFIX), "unexpected error: {err}");

        fs::remove_dir_all(&dir).ok();
    }

    /// The per-branch padlock still wins, in both directions — that's what keeps a list that
    /// applies to every repository from being something you have to edit to get work done.
    #[test]
    fn a_branchs_own_padlock_overrides_the_rules_both_ways() {
        let _pinned = lock_rules::pin_for_test(&["develop"]);
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();
        create_branch(path, "develop", None).unwrap();

        let locked_state = |name: &str| {
            let listed = list_branches(path).unwrap();
            let b = listed.iter().find(|b| b.name == name).unwrap();
            (b.is_locked, b.locked_by_rule)
        };

        // Unlocking a rule-locked branch pins it open, and the merge that was refused goes through.
        set_branch_locked(path, "develop", false).unwrap();
        assert_eq!(locked_state("develop"), (false, false));
        checkout_local_branch(path, "develop").unwrap();
        super::super::merge::merge_branch(path, "feature").unwrap();

        // Locking a branch no rule covers pins it shut, and isn't attributed to the rules.
        set_branch_locked(path, "feature", true).unwrap();
        assert_eq!(locked_state("feature"), (true, false));

        // Asking for the state the rules already give drops the entry rather than pinning it, so
        // the branch follows the list again afterwards.
        set_branch_locked(path, "develop", true).unwrap();
        assert_eq!(locked_state("develop"), (true, true));
        set_branch_locked(path, "feature", false).unwrap();
        assert_eq!(locked_state("feature"), (false, false));
        let config = git2::Repository::open(path).unwrap().config().unwrap();
        assert!(config.get_bool("branch.develop.codeflowLocked").is_err());
        assert!(config.get_bool("branch.feature.codeflowLocked").is_err());

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn checkout_blocked_by_local_changes_is_tagged_for_the_ui() {
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();

        fs::write(dir.join("a.txt"), "uncommitted work\n").unwrap();
        let err = checkout_local_branch(path, "feature").unwrap_err();

        // The frontend keys off this prefix to offer stashing instead of just reporting
        // the failure — if libgit2 ever stops reporting a conflict code here, that
        // recovery path silently disappears, so pin it.
        assert!(err.starts_with(CHECKOUT_CONFLICT_PREFIX), "unexpected error: {err}");

        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn stashing_the_local_changes_unblocks_the_same_checkout() {
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();

        fs::write(dir.join("a.txt"), "uncommitted work\n").unwrap();
        assert!(checkout_local_branch(path, "feature").is_err());

        super::super::stash::stash_save(path, Some("auto stash".into()), true).unwrap();
        checkout_local_branch(path, "feature").unwrap();

        assert_eq!(fs::read_to_string(dir.join("a.txt")).unwrap(), "feature\n");
        assert_eq!(super::super::stash::list_stashes(path).unwrap().len(), 1);

        fs::remove_dir_all(&dir).ok();
    }

    /// The branch a fresh repository is on, before anything has been committed.
    ///
    /// `repo.branches()` cannot yield it — there is no `refs/heads/` entry until the first commit —
    /// so without the explicit pass in `list_branches` the sidebar showed an empty branch list, or
    /// one holding only somebody else's leftover branch, while the status bar named a branch that
    /// appeared nowhere in it.
    #[test]
    fn the_unborn_branch_is_listed_and_is_head() {
        let dir = std::env::temp_dir().join(format!("cf-branch-unborn-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let repo = git2::Repository::init(&dir).unwrap();
        // Whatever `init.defaultBranch` this machine has, pin the one the assertion names.
        repo.set_head("refs/heads/master").unwrap();
        drop(repo);
        let path = dir.to_str().unwrap();

        let listed = list_branches(path).unwrap();
        assert_eq!(listed.len(), 1);
        let head = &listed[0];
        assert_eq!(head.name, "master");
        assert!(head.is_head);
        assert!(!head.is_remote);
        // No commit: nothing to peel to, nothing to compare against.
        assert_eq!(head.target, None);
        assert_eq!(head.tip_time, None);
        assert_eq!(head.upstream, None);
        assert_eq!((head.ahead, head.behind), (0, 0));

        // And it agrees with what the status bar is told, which is the whole point.
        let status = super::super::repo::get_status(path).unwrap();
        assert_eq!(status.current_branch.as_deref(), Some("master"));

        fs::remove_dir_all(&dir).ok();
    }

    /// What the per-branch fetch and pull are built out of. The pair has to come back as the
    /// *remote-side* ref (`refs/heads/feature`, not `origin/feature`), because it is spliced into
    /// a refspec — and a branch that tracks nothing has to be refused with the tagged error rather
    /// than by letting git fail on a refspec the user never wrote.
    #[test]
    fn upstream_of_reads_the_remote_side_ref_and_names_a_branch_that_tracks_nothing() {
        let (dir, base) = fixture();
        let path = dir.to_str().unwrap();

        let err = upstream_of(path, "feature").unwrap_err();
        assert!(err.starts_with(NO_UPSTREAM_PREFIX), "unexpected error: {err}");

        {
            let repo = git2::Repository::open(path).unwrap();
            let mut config = repo.config().unwrap();
            config.set_str("branch.feature.remote", "origin").unwrap();
            // Deliberately the short form: a hand-written config is allowed to hold one, and the
            // refspec built from it must still be fully qualified.
            config.set_str("branch.feature.merge", "feature").unwrap();
        }

        assert_eq!(
            upstream_of(path, "feature").unwrap(),
            ("origin".to_string(), "refs/heads/feature".to_string())
        );

        // The routing decision `pull_branch` makes: `git fetch` cannot write the ref of the branch
        // that is checked out, so only that one goes through `git pull`.
        assert!(is_head_branch(path, &base).unwrap());
        assert!(!is_head_branch(path, "feature").unwrap());

        fs::remove_dir_all(&dir).ok();
    }

    /// The count behind the delete confirmation: commits only this branch has. Merged into HEAD, or
    /// pushed to its upstream, they are not lost — and they stop being counted.
    #[test]
    fn unmerged_commits_are_the_ones_neither_head_nor_the_upstream_has() {
        let _pinned = lock_rules::pin_for_test(&[]);
        let (dir, _base) = fixture();
        let path = dir.to_str().unwrap();

        // `feature` has one commit HEAD lacks.
        assert_eq!(unmerged_commit_count(path, "feature").unwrap(), 1);
        // A branch at HEAD's own commit has nothing to lose.
        create_branch(path, "same", None).unwrap();
        assert_eq!(unmerged_commit_count(path, "same").unwrap(), 0);

        // Once its upstream holds the commit, deleting the local branch loses nothing either.
        {
            let repo = git2::Repository::open(path).unwrap();
            repo.remote("origin", "https://example.invalid/repo.git").unwrap();
            let tip = repo.find_branch("feature", BranchType::Local).unwrap().get().target().unwrap();
            repo.reference("refs/remotes/origin/feature", tip, false, "test").unwrap();
            repo.find_branch("feature", BranchType::Local)
                .unwrap()
                .set_upstream(Some("origin/feature"))
                .unwrap();
        }
        assert_eq!(unmerged_commit_count(path, "feature").unwrap(), 0);

        // And merged into HEAD, likewise — checked on a branch with no upstream of its own.
        create_branch(path, "gone", Some("feature".into())).unwrap();
        assert_eq!(unmerged_commit_count(path, "gone").unwrap(), 1);
        checkout_local_branch(path, "same").unwrap();
        super::super::merge::merge_branch(path, "feature").unwrap();
        assert_eq!(unmerged_commit_count(path, "gone").unwrap(), 0);

        fs::remove_dir_all(&dir).ok();
    }

    /// "Bring it to local" is the half of a remote checkout that does not move you: the local
    /// branch exists and tracks the remote one, and HEAD has not budged. Pressing it twice is the
    /// same as pressing it once.
    #[test]
    fn tracking_a_remote_branch_leaves_head_where_it_was() {
        let (dir, base) = fixture();
        let path = dir.to_str().unwrap();

        // A remote-tracking ref with no local branch of its own — what the remote group in the
        // branch list is made of after a fetch.
        {
            let repo = git2::Repository::open(path).unwrap();
            // `set_upstream` writes `branch.other.remote = origin`, and libgit2 refuses to name a
            // remote the repository does not have — so the remote is part of the fixture, not
            // decoration.
            repo.remote("origin", "https://example.invalid/repo.git").unwrap();
            let commit = repo.find_branch("feature", BranchType::Local).unwrap().get().peel_to_commit().unwrap();
            repo.reference("refs/remotes/origin/other", commit.id(), false, "test").unwrap();
            repo.find_branch("feature", BranchType::Local).unwrap().delete().unwrap();
        }

        assert_eq!(track_remote_branch(path, "origin/other").unwrap(), "other");
        // Idempotent: the row stays pressable and the second press is not an error.
        assert_eq!(track_remote_branch(path, "origin/other").unwrap(), "other");

        let listed = list_branches(path).unwrap();
        let local = listed.iter().find(|b| b.name == "other" && !b.is_remote).expect("local branch created");
        assert_eq!(local.upstream.as_deref(), Some("origin/other"));
        assert!(!local.is_head, "bringing a branch down must not switch to it");
        assert!(listed.iter().any(|b| b.name == base && b.is_head), "still on {base}");

        fs::remove_dir_all(&dir).ok();
    }
}
