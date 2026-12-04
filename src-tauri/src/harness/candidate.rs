//! The candidate: the working tree exactly as it is, frozen and identified by its content.
//!
//! Its digest is the id of a git tree written from a private index — every tracked file as it is on
//! disk and every untracked file that is not ignored — so it names the *content*: committing the
//! change does not alter it, and touching any file does. Writing it costs what `git add -A` costs
//! (the real index is copied first, so unchanged files are not hashed again) and leaves only loose
//! objects behind, which git collects as it collects any other.

use std::path::{Path, PathBuf};

use super::{Refusal, Result};

fn git(root: &Path, args: &[&str], env: &[(&str, &str)]) -> Result<String> {
    let mut cmd = crate::proc::std_command("git");
    cmd.current_dir(root).args(args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    let out = cmd.output().map_err(|e| Refusal::new(format!("git could not run: {e}")))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(Refusal::new(format!("git {}: {}", args.first().unwrap_or(&""), String::from_utf8_lossy(&out.stderr).trim())))
    }
}

/// The commit `root` is on, or `None` for a repository with no commits.
pub fn head(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--verify", "HEAD"], &[]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// The content digest of the working tree of `root` (see the module's doc).
pub fn digest(root: &Path) -> Result<String> {
    let index = git(root, &["rev-parse", "--git-path", "index"], &[])?;
    let index = root.join(index.trim());
    let scratch = tempfile_path("hdp-index");
    if index.is_file() {
        let _ = std::fs::copy(&index, &scratch);
    }
    let scratch_str = scratch.to_string_lossy().to_string();
    let env = [("GIT_INDEX_FILE", scratch_str.as_str())];
    let outcome = (|| {
        if !scratch.is_file() && head(root).is_some() {
            git(root, &["read-tree", "HEAD"], &env)?;
        }
        git(root, &["add", "-A", "--", "."], &env)?;
        git(root, &["write-tree"], &env)
    })();
    let _ = std::fs::remove_file(&scratch);
    Ok(outcome?.trim().to_string())
}

/// The files of the working tree: tracked and present, and untracked but not ignored, sorted.
pub fn list_files(root: &Path) -> Result<Vec<String>> {
    let text = git(root, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"], &[])?;
    let mut files: Vec<String> = text
        .split('\0')
        .filter(|f| !f.is_empty())
        .filter(|f| root.join(f).symlink_metadata().is_ok())
        .map(str::to_string)
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// The files that differ between commit `base` and the working tree, untracked included.
pub fn changed_files(root: &Path, base: &str) -> Result<Vec<String>> {
    let changed = git(root, &["diff", "--no-renames", "--name-only", "-z", base, "--"], &[])?;
    let untracked = git(root, &["ls-files", "-z", "--others", "--exclude-standard"], &[])?;
    let mut files: Vec<String> = changed.split('\0').chain(untracked.split('\0')).filter(|f| !f.is_empty()).map(str::to_string).collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// Copies the working tree's files into `dest`, links kept as links. Returns the files copied.
pub fn materialize(root: &Path, dest: &Path) -> Result<Vec<String>> {
    let files = list_files(root)?;
    for file in &files {
        copy_entry(&root.join(file), &dest.join(file))?;
    }
    Ok(files)
}

/// The tree of commit `commit` in `dest`, as `git archive` writes it.
pub fn export_commit(root: &Path, commit: &str, dest: &Path) -> Result<()> {
    std::fs::create_dir_all(dest).map_err(|e| Refusal::new(e.to_string()))?;
    let archive = crate::proc::std_command("git")
        .current_dir(root)
        .args(["archive", "--format=tar", commit])
        .output()
        .map_err(|e| Refusal::new(format!("git archive could not run: {e}")))?;
    if !archive.status.success() {
        return Err(Refusal::new(format!("git archive {commit}: {}", String::from_utf8_lossy(&archive.stderr).trim())));
    }
    let mut tar = tar::Archive::new(std::io::Cursor::new(archive.stdout));
    tar.unpack(dest).map_err(|e| Refusal::new(format!("could not unpack {commit}: {e}")))
}

/// The content of `file` at `commit`, or `None` when it is not there.
pub fn show(root: &Path, commit: &str, file: &str) -> Option<Vec<u8>> {
    let out = crate::proc::std_command("git").current_dir(root).args(["show", &format!("{commit}:{file}")]).output().ok()?;
    out.status.success().then_some(out.stdout)
}

/// Links each of `links` (ignored folders such as `node_modules`) from `root` into `target`, so a
/// check in a copy finds the installed dependencies without copying them.
pub fn link_environment(root: &Path, target: &Path, links: &[String]) {
    for link in links {
        let source = root.join(link);
        let destination = target.join(link);
        if source.exists() && destination.symlink_metadata().is_err() {
            if let Some(parent) = destination.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            #[cfg(unix)]
            let _ = std::os::unix::fs::symlink(&source, &destination);
            #[cfg(windows)]
            let _ = std::os::windows::fs::symlink_dir(&source, &destination);
        }
    }
}

/// `{ file: sha256 }` of every file of `files` under `base` that matches `globs` — the oracle a task
/// fixes when it opens. A link is hashed as its target's path, as HDP does.
pub fn oracle(base: &Path, files: &[String], globs: &[String]) -> std::collections::BTreeMap<String, String> {
    files
        .iter()
        .filter(|f| super::matches_any(f, globs))
        .filter_map(|f| {
            let path = base.join(f);
            let meta = path.symlink_metadata().ok()?;
            let bytes = if meta.file_type().is_symlink() {
                format!("link:{}", std::fs::read_link(&path).ok()?.to_string_lossy()).into_bytes()
            } else {
                std::fs::read(&path).ok()?
            };
            Some((f.clone(), super::sha256(&bytes)))
        })
        .collect()
}

fn copy_entry(from: &Path, to: &Path) -> Result<()> {
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Refusal::new(e.to_string()))?;
    }
    let meta = from.symlink_metadata().map_err(|e| Refusal::new(e.to_string()))?;
    if meta.file_type().is_symlink() {
        let target = std::fs::read_link(from).map_err(|e| Refusal::new(e.to_string()))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, to).map_err(|e| Refusal::new(e.to_string()))?;
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&target, to).map_err(|e| Refusal::new(e.to_string()))?;
    } else if meta.is_file() {
        std::fs::copy(from, to).map_err(|e| Refusal::new(format!("{}: {e}", from.display())))?;
    }
    Ok(())
}

/// A fresh path in the temporary folder.
pub fn tempfile_path(prefix: &str) -> PathBuf {
    std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4().simple()))
}

/// A temporary folder removed when dropped.
pub struct Scratch(pub PathBuf);

impl Scratch {
    pub fn new(prefix: &str) -> Result<Self> {
        let path = tempfile_path(prefix);
        std::fs::create_dir_all(&path).map_err(|e| Refusal::new(e.to_string()))?;
        // Canonical, so a sandbox profile written for it matches the paths the kernel sees
        // (`/var` is `/private/var` on macOS).
        Ok(Self(path.canonicalize().unwrap_or(path)))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// A git repository in a scratch folder, with `files` committed.
    pub fn repo(files: &[(&str, &str)]) -> Scratch {
        let dir = Scratch::new("hdp-test-repo").unwrap();
        let root = dir.path();
        for (name, content) in files {
            let path = root.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, content).unwrap();
        }
        let run = |args: &[&str]| {
            let out = std::process::Command::new("git").current_dir(root).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        run(&["init", "-q", "-b", "main"]);
        run(&["-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"]);
        run(&["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "base", "--no-gpg-sign"]);
        dir
    }

    /// `git init` and a first commit of whatever `root` holds.
    pub fn commit_all_initial(root: &Path) {
        let out = std::process::Command::new("git").current_dir(root).args(["init", "-q", "-b", "main"]).output().unwrap();
        assert!(out.status.success());
        commit_all(root);
    }

    pub fn commit_all(root: &Path) {
        for args in [&["add", "-A"][..], &["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", "next", "--no-gpg-sign"][..]] {
            let mut full = vec!["-c", "user.email=t@t", "-c", "user.name=t"];
            full.extend_from_slice(args);
            let out = std::process::Command::new("git").current_dir(root).args(&full).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
    }

    #[test]
    fn the_digest_names_the_content_not_the_commit() {
        let dir = repo(&[("a.txt", "one"), (".gitignore", "ignored/\n")]);
        let root = dir.path();
        let clean = digest(root).unwrap();
        std::fs::write(root.join("a.txt"), "two").unwrap();
        let edited = digest(root).unwrap();
        assert_ne!(clean, edited, "an edit changes the digest");
        std::fs::create_dir_all(root.join("ignored")).unwrap();
        std::fs::write(root.join("ignored/x"), "noise").unwrap();
        assert_eq!(digest(root).unwrap(), edited, "an ignored file does not");
        std::fs::write(root.join("new.txt"), "n").unwrap();
        let added = digest(root).unwrap();
        assert_ne!(added, edited, "an untracked file does");
        commit_all(root);
        assert_eq!(digest(root).unwrap(), added, "committing the same content does not");
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap(), "two");
    }

    #[test]
    fn materialize_and_export_give_the_exact_trees() {
        let dir = repo(&[("src/a.ts", "a"), ("tests/b.ts", "b")]);
        let root = dir.path();
        let base = head(root).unwrap();
        std::fs::write(root.join("src/a.ts"), "changed").unwrap();
        std::fs::write(root.join("src/c.ts"), "new").unwrap();
        assert_eq!(changed_files(root, &base).unwrap(), vec!["src/a.ts", "src/c.ts"]);

        let copy = Scratch::new("hdp-test-copy").unwrap();
        let files = materialize(root, copy.path()).unwrap();
        assert_eq!(files, vec!["src/a.ts", "src/c.ts", "tests/b.ts"]);
        assert_eq!(std::fs::read_to_string(copy.path().join("src/a.ts")).unwrap(), "changed");

        let old = Scratch::new("hdp-test-old").unwrap();
        export_commit(root, &base, old.path()).unwrap();
        assert_eq!(std::fs::read_to_string(old.path().join("src/a.ts")).unwrap(), "a");
        assert!(!old.path().join("src/c.ts").exists());
    }
}
