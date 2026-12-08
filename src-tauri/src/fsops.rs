use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    /// Repo-relative path, forward-slash normalized.
    pub path: String,
    pub is_dir: bool,
}

/// Resolves `rel_path` against `repo_path` and rejects anything that would escape it
/// (e.g. a crafted "../.." segment) — this app only ever reads/writes files the user
/// themselves picked from the tree, but it's a cheap guard to keep in place regardless.
///
/// Links are followed: this is what reading and saving go through, and a link to a file reads and
/// saves as that file — so it is where a link *leads* that has to be inside the repository. A path
/// with nothing at it yet, like the file a save is about to create, leads nowhere, and is the entry
/// itself as [`resolve_entry`] places it. Except a link to nothing, which is refused: the write
/// would follow it to wherever it points, and no check here has seen that.
fn resolve_within_repo(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    resolve_within_repo_inner(repo_path, rel_path)
}

/// The guard every save goes through, for a writer outside this module: the hybrid task's executor,
/// which writes files a model produced and must never be talked into writing outside the repository.
pub(crate) fn resolve_existing_for_write(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    resolve_within_repo_inner(repo_path, rel_path)
}

/// The guard every "new file" goes through — see [`resolve_new_path`] — for the same writer.
pub(crate) fn resolve_path_for_create(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    resolve_new_path(repo_path, rel_path)
}

fn resolve_within_repo_inner(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    let entry = resolve_entry(repo_path, rel_path)?;
    let Ok(resolved) = entry.canonicalize() else {
        if std::fs::symlink_metadata(&entry).is_ok() {
            return Err(format!("{rel_path} is a broken link"));
        }
        return Ok(entry);
    };
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    if !resolved.starts_with(&base) {
        return Err("path escapes the repository root".to_string());
    }
    Ok(resolved)
}

/// Resolves the entry `rel_path` names **itself**, for the operations that act on an entry rather
/// than on what it holds: trashing, moving and renaming it.
///
/// Only the folder it sits in is canonicalized — links on the way there followed, and that folder
/// required to be inside the repository — and the last name is joined on as it is. So a link is the
/// link: trashing one leaves what it points at alone, wherever that is, and moving or renaming one
/// moves the link. Canonicalizing the whole path acted on the target instead: it trashed a whole
/// folder through a link to it, refused outright to touch a link leading out of the repository, and
/// moved or renamed the file out from under a link, leaving it dangling.
///
/// **`..` is refused, not resolved** — and so are a root and a drive prefix — before anything is
/// looked up. No path the tree hands over has one, and a path with nothing at it yet cannot be
/// canonicalized to find out where the `..` goes, while `Path::starts_with` compares components
/// without resolving them: `/repo/../escaped.txt` "starts with" `/repo`. That is how a save could
/// once create a file outside the repository.
fn resolve_entry(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let mut rel = PathBuf::new();
    for component in Path::new(rel_path).components() {
        match component {
            Component::Normal(name) => rel.push(name),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("path escapes the repository root".to_string());
            }
        }
    }
    // `""` is the root itself, which each caller that must refuse it refuses in its own words.
    let (Some(parent), Some(name)) = (rel.parent(), rel.file_name()) else {
        return Ok(base);
    };
    let parent = base
        .join(parent)
        .canonicalize()
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("{rel_path} no longer exists"),
            _ => e.to_string(),
        })?;
    if !parent.starts_with(&base) {
        return Err("path escapes the repository root".to_string());
    }
    Ok(parent.join(name))
}

pub fn list_dir(repo_path: &str, sub_path: Option<String>) -> Result<Vec<FileEntry>, String> {
    let target = match &sub_path {
        Some(p) => resolve_within_repo(repo_path, p)?,
        None => Path::new(repo_path)
            .canonicalize()
            .map_err(|e| format!("invalid repo path: {e}"))?,
    };

    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&target).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".git" {
            continue;
        }
        let is_dir = entry.file_type().map_err(|e| e.to_string())?.is_dir();
        let rel = match &sub_path {
            Some(p) => format!("{p}/{name}"),
            None => name.clone(),
        };
        entries.push(FileEntry {
            name,
            path: rel.replace('\\', "/"),
            is_dir,
        });
    }

    entries.sort_by(|a, b| match (a.is_dir, b.is_dir) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });

    Ok(entries)
}

/// One line of a generated tree — see [`dir_tree`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TreeRow {
    /// Folders between this entry and the one the tree was generated on: `0` for its own contents.
    pub depth: usize,
    pub name: String,
    pub is_dir: bool,
    /// The last of its siblings — what draws `┗` rather than `┣` in front of it.
    pub last: bool,
}

/// A folder's structure, as the rows the explorer's "Generate Tree" prints.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DirTree {
    /// The folder's own name, or the repository's when the tree is of the root.
    pub name: String,
    /// Depth-first, each level in the order the explorer lists it: folders first, then files.
    pub rows: Vec<TreeRow>,
    /// The walk stopped at its entry cap, so the rows end before the folder does.
    pub truncated: bool,
}

/// How many levels a generated tree opens before it lists a folder without walking into it. Far
/// past any tree someone puts in a README; what it is actually for is a pathological chain of
/// nested folders, which would otherwise decide how deep this function recurses.
const TREE_MAX_DEPTH: usize = 64;

/// Walks `rel_dir` (repo-relative; `""` is the root) for the explorer's "Generate Tree": the text the
/// VS Code extension `file-tree-generator` prints, which the frontend renders from these rows.
///
/// It says what the explorer says, by construction. Every level is read with [`list_dir`], so `.git`
/// is skipped and the order is the tree's own, and `hidden` is the explorer's hidden-entries list
/// (`hiddenFilesStore`), taken out the way the tree takes them out. The extension does none of that —
/// it prints everything `readdirSync` returns, `.git` included — and the order is where the difference
/// would show: it lists folders first and then files, as this does, but each in `readdirSync`'s order,
/// which on macOS and Linux is byte order (`README.md` before `app.ts`), while the explorer sorts
/// without regard to case. A tree generated from a folder should read like the folder it came from.
///
/// **A folder git ignores is listed but not walked into.** `node_modules`, `target`, `dist` and a
/// virtualenv are in most repositories, hold more entries than the source does, and are never what a
/// tree of the project is meant to show — yet leaving them out altogether would draw a project that
/// does not match the explorer beside it. Asking git rather than keeping a list of names is what makes
/// this right for every ecosystem at once, the same way `search::walk` prunes. The folder the tree is
/// generated *on* is always walked, ignored or not — right-clicking `node_modules` is asking what is
/// in it — and since everything below it is ignored too, that tree is one level deep.
///
/// Flat rows rather than nested nodes: a nested structure is serialised by recursing once per level,
/// and so is every reader of it; a list of rows carries the same information at a constant depth.
pub fn dir_tree(
    repo_path: &str,
    rel_dir: &str,
    hidden: &[String],
    max_entries: usize,
) -> Result<DirTree, String> {
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let rel = rel_dir.trim().trim_end_matches('/');
    let root = if rel.is_empty() {
        base.clone()
    } else {
        resolve_within_repo(repo_path, rel)?
    };
    if !root.is_dir() {
        return Err(format!("{rel_dir} is not a folder"));
    }
    // The name as the tree shows it: the path's last segment, or the checkout's folder for the root.
    let name = match rel.rsplit('/').next() {
        Some(last) if !last.is_empty() => last.to_string(),
        _ => root
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_else(|| root.to_string_lossy().into_owned()),
    };

    let mut walk = TreeWalk {
        repo_path,
        // Not a repository at all (or one this cannot open) is not a failure: nothing is ignored then,
        // and the entry cap is what keeps the walk bounded.
        git: git2::Repository::open(repo_path).ok(),
        hidden: hidden.iter().map(String::as_str).collect(),
        max_entries,
        rows: Vec::new(),
        truncated: false,
    };
    // The root's own listing is the one failure that is reported: without it there is no tree.
    walk.walk(rel, 0)?;
    Ok(DirTree {
        name,
        rows: walk.rows,
        truncated: walk.truncated,
    })
}

struct TreeWalk<'a> {
    repo_path: &'a str,
    git: Option<git2::Repository>,
    hidden: HashSet<&'a str>,
    max_entries: usize,
    rows: Vec<TreeRow>,
    truncated: bool,
}

impl TreeWalk<'_> {
    /// Whether git ignores the directory at `rel`. The trailing slash is what lets a directory-only
    /// rule (`build/`) match at all — the same probe `search::walk` makes.
    fn ignored_dir(&self, rel: &str) -> bool {
        self.git.as_ref().is_some_and(|repo| {
            repo.is_path_ignored(Path::new(&format!("{rel}/")))
                .unwrap_or(false)
        })
    }

    fn walk(&mut self, rel: &str, depth: usize) -> Result<(), String> {
        let sub = (!rel.is_empty()).then(|| rel.to_string());
        let entries: Vec<FileEntry> = list_dir(self.repo_path, sub)?
            .into_iter()
            .filter(|entry| !self.hidden.contains(entry.path.as_str()))
            .collect();
        let count = entries.len();
        for (at, entry) in entries.into_iter().enumerate() {
            if self.rows.len() >= self.max_entries {
                self.truncated = true;
                return Ok(());
            }
            let open = entry.is_dir && depth + 1 < TREE_MAX_DEPTH && !self.ignored_dir(&entry.path);
            let path = entry.path;
            self.rows.push(TreeRow {
                depth,
                name: entry.name,
                is_dir: entry.is_dir,
                last: at + 1 == count,
            });
            if open {
                // A folder that cannot be read — permissions, or gone since its parent was listed —
                // is drawn empty rather than failing the whole tree over one branch.
                let _ = self.walk(&path, depth + 1);
                if self.truncated {
                    return Ok(());
                }
            }
        }
        Ok(())
    }
}

pub fn read_file_text(repo_path: &str, rel_path: &str) -> Result<String, String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    // Checked explicitly so a folder reaching this by mistake says so, instead of surfacing the
    // OS's "Is a directory (os error 21)" as the file's contents.
    if full.is_dir() {
        return Err(format!("{rel_path} is a folder, not a file"));
    }
    std::fs::read_to_string(&full).map_err(|e| e.to_string())
}

/// A file's bytes, or `None` when nothing is there — for a reader that compares it with another
/// copy (the chat's per-turn review) and has to tell "deleted" from "unreadable".
pub fn read_bytes_in_repo(repo_path: &str, rel_path: &str) -> Result<Option<Vec<u8>>, String> {
    let full = match resolve_within_repo(repo_path, rel_path) {
        Ok(full) => full,
        // Its folder is gone too — a turn that deleted a whole directory. Nothing is there, which is
        // the same answer as for a deleted file: the turn's review read it as "the checkpoint is
        // gone" and hid every file of the turn (2026-12-01). Only when the path is one a new file
        // could take (`resolve_new_path`: inside the repository, no link on the way).
        Err(error) => return if resolve_new_path(repo_path, rel_path).is_ok() { Ok(None) } else { Err(error) },
    };
    match std::fs::read(&full) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// At most `len` bytes of a file from `offset`, and the file's whole size — the editor's hex view,
/// which reads a binary a page at a time rather than all of it.
pub fn read_byte_range(repo_path: &str, rel_path: &str, offset: u64, len: usize) -> Result<(Vec<u8>, u64), String> {
    use std::io::{Read, Seek, SeekFrom};
    let full = resolve_within_repo(repo_path, rel_path)?;
    let mut file = std::fs::File::open(&full).map_err(|e| e.to_string())?;
    let total = file.metadata().map_err(|e| e.to_string())?.len();
    file.seek(SeekFrom::Start(offset.min(total))).map_err(|e| e.to_string())?;
    let mut bytes = Vec::with_capacity(len.min(total.saturating_sub(offset) as usize));
    file.take(len as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok((bytes, total))
}

pub fn write_file_text(repo_path: &str, rel_path: &str, content: &str) -> Result<(), String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    replace_file(&full, content.as_bytes())
}

pub(crate) fn write_bytes_in_repo(repo_path: &str, rel_path: &str, content: &[u8]) -> Result<(), String> {
    // A file whose folder is gone is written as a new one, its folders created: what a turn's review
    // puts back after the turn deleted the whole directory.
    let full = match resolve_within_repo(repo_path, rel_path) {
        Ok(full) => full,
        Err(error) => resolve_new_path(repo_path, rel_path).map_err(|_| error)?,
    };
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    replace_file(&full, content)
}

/// Writes `content` over `full` whole or not at all: into a sibling temporary file first, flushed to
/// disk, then renamed over the target. `std::fs::write` truncates first, so a full disk or a crash
/// half-way left the user's file cut short — and a save is exactly when the only other copy is the
/// editor's buffer. `full` is already canonical, so a link is followed to the file it names and the
/// link itself survives.
///
/// In place, as before, in the two cases a rename would break something the user relies on: a file
/// with several hard links (the rename would detach this name from the others), and a rename the OS
/// refuses — on Windows a file another program holds open, which an in-place write still gets
/// through. The permissions are copied onto the temporary file so an executable script stays one.
fn replace_file(full: &Path, content: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let existing = std::fs::metadata(full).ok();
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if existing.as_ref().is_some_and(|meta| meta.nlink() > 1) {
            return std::fs::write(full, content).map_err(|e| e.to_string());
        }
    }
    let (Some(parent), Some(name)) = (full.parent(), full.file_name()) else {
        return std::fs::write(full, content).map_err(|e| e.to_string());
    };
    let temp = parent.join(format!(
        ".{}.cf-save-{}",
        name.to_string_lossy(),
        uuid::Uuid::new_v4().simple()
    ));
    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&temp)?;
        file.write_all(content)?;
        file.sync_all()?;
        if let Some(meta) = &existing {
            std::fs::set_permissions(&temp, meta.permissions())?;
        }
        Ok(())
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&temp);
        return Err(e.to_string());
    }
    if std::fs::rename(&temp, full).is_err() {
        let _ = std::fs::remove_file(&temp);
        return std::fs::write(full, content).map_err(|e| e.to_string());
    }
    Ok(())
}

/// What the editor knew about a file's bytes when it last read or wrote them — what a save asks
/// before it writes: is what is on disk still what this buffer started from?
///
/// **The hash decides; the timestamp and the size only save work.** A timestamp alone misses two
/// writes inside one tick of a coarse clock, and it calls a file changed that was merely rewritten
/// with what it already held — a checkout of an identical blob, a formatter that found nothing to
/// do — which would put a "changed on disk" question in front of the user over no change at all. So
/// a size that differs is an answer on its own, and everything else is settled by the bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiskVersion {
    /// Modification time in milliseconds since the Unix epoch; `0` where the platform won't say.
    pub mtime_ms: u64,
    pub size: u64,
    /// SHA-256 of the bytes, as hex. Empty for a file past [`MAX_EDITOR_READ_BYTES`], which is not
    /// hashed: nothing of it is held as a buffer, so there is nothing for the hash to protect.
    pub hash: String,
}

/// The error a checked write refuses with when the file moved under the buffer. The editor matches
/// on it (`isChangedOnDisk` in `lib/editorFiles.ts`) to ask instead of reporting a failure, so the
/// two spellings have to stay in step.
pub const CHANGED_ON_DISK: &str = "changed-on-disk";

/// The most the editor reads without being asked twice. Past it a file is a log, a dump or a build
/// artifact far more often than something to edit, and Monaco — one model with a line index, tokens
/// and a minimap — is slow long before memory runs out. The tab says how large the file is and
/// offers to open it anyway, read-only.
pub const MAX_EDITOR_READ_BYTES: u64 = 20 * 1024 * 1024;

/// The ceiling on "open anyway". What is read crosses the IPC bridge as one JSON string and lands in
/// a webview as a JS string twice its size, so this is where "slow" becomes a frozen window.
pub const MAX_FORCED_READ_BYTES: u64 = 100 * 1024 * 1024;

/// A file as the editor opens it. Five things, and only the first is a buffer anyone types into
/// and saves — which is the point: every other kind used to open as an editable tab too, holding
/// either the read error's text or the file decoded lossily, one ⌘S away from replacing the real
/// file with that.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum EditorFile {
    /// UTF-8 text: the one kind the editor edits and writes back.
    Text { text: String, version: DiskVersion },
    /// Text in another encoding, decoded to be edited — and saved back in that same encoding
    /// ([`encode_as`]), so an accent stays the byte it was.
    Legacy {
        text: String,
        /// `windows-1252`, `utf-16le` or `utf-16be`.
        encoding: String,
        version: DiskVersion,
    },
    /// An image, recognised by its signature rather than its name — a `.png` holding a Git LFS
    /// pointer is text, and opens as text.
    Image {
        mime: String,
        base64: String,
        version: DiskVersion,
    },
    /// Anything else with a NUL in its first 8 KB.
    Binary { size: u64, version: DiskVersion },
    /// Over the read cap, so nothing was read. `can_force` is whether "open anyway" is on offer.
    TooLarge {
        size: u64,
        can_force: bool,
        version: DiskVersion,
    },
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_millis() as u64)
}

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(bytes))
}

/// The version of bytes that were just read (or written) — the size is theirs rather than the
/// metadata's, so a file that grew between the two calls is described by what was actually held.
fn version_of(meta: &std::fs::Metadata, bytes: &[u8]) -> DiskVersion {
    DiskVersion {
        mtime_ms: mtime_ms(meta),
        size: bytes.len() as u64,
        hash: sha256_hex(bytes),
    }
}

/// The version of a file that is not read: its stamp alone.
fn stamp_of(meta: &std::fs::Metadata) -> DiskVersion {
    DiskVersion {
        mtime_ms: mtime_ms(meta),
        size: meta.len(),
        hash: String::new(),
    }
}

/// Reads a file for an editor tab — see [`EditorFile`] for what can come back. `allow_large` is the
/// tab's "open anyway", which raises the cap to [`MAX_FORCED_READ_BYTES`].
pub fn read_editor_file(
    repo_path: &str,
    rel_path: &str,
    allow_large: bool,
) -> Result<EditorFile, String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    if full.is_dir() {
        return Err(format!("{rel_path} is a folder, not a file"));
    }
    let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
    let size = meta.len();
    let cap = if allow_large {
        MAX_FORCED_READ_BYTES
    } else {
        MAX_EDITOR_READ_BYTES
    };
    if size > cap {
        return Ok(EditorFile::TooLarge {
            size,
            can_force: size <= MAX_FORCED_READ_BYTES,
            version: stamp_of(&meta),
        });
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    let version = version_of(&meta, &bytes);
    Ok(classify(bytes, version))
}

/// Which of [`EditorFile`]'s kinds these bytes are. An image's signature is looked at first (most
/// have NULs in their headers and would otherwise be plain binary), then a UTF-16 byte-order mark
/// (UTF-16 text is full of NULs too), then the NUL test, then UTF-8.
fn classify(bytes: Vec<u8>, version: DiskVersion) -> EditorFile {
    if let Some(mime) = image_mime(&bytes) {
        use base64::Engine;
        return EditorFile::Image {
            mime: mime.to_string(),
            base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
            version,
        };
    }
    if let Some((encoding, text)) = decode_utf16(&bytes) {
        return EditorFile::Legacy {
            text,
            encoding: encoding.to_string(),
            version,
        };
    }
    if crate::search::looks_binary(&bytes) {
        return EditorFile::Binary {
            size: bytes.len() as u64,
            version,
        };
    }
    match String::from_utf8(bytes) {
        Ok(text) => EditorFile::Text { text, version },
        // Not UTF-8 and no NULs: almost always a Latin-1 / Windows-1252 file — an old source file,
        // a CSV out of a spreadsheet. Windows-1252 decodes every byte, so nothing is dropped.
        Err(e) => EditorFile::Legacy {
            text: decode_windows_1252(&e.into_bytes()),
            encoding: "windows-1252".to_string(),
            version,
        },
    }
}

/// The image formats a webview draws, by their opening bytes.
fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    // `BM` is two letters a text file can start with, so a bitmap also has to look binary — which
    // every real one does, its header being full of zeroed fields. An icon's signature starts with
    // two NULs, which no text file does.
    if bytes.starts_with(b"BM") && crate::search::looks_binary(bytes) {
        return Some("image/bmp");
    }
    if bytes.starts_with(&[0, 0, 1, 0]) {
        return Some("image/x-icon");
    }
    None
}

/// UTF-16 text, recognised by its byte-order mark — the one reliable sign of it, and what Windows
/// tools (PowerShell's `>`, `.reg` exports) write.
fn decode_utf16(bytes: &[u8]) -> Option<(&'static str, String)> {
    let (encoding, big_endian) = match bytes {
        [0xFF, 0xFE, ..] => ("utf-16le", false),
        [0xFE, 0xFF, ..] => ("utf-16be", true),
        _ => return None,
    };
    let units: Vec<u16> = bytes[2..]
        .chunks_exact(2)
        .map(|pair| {
            if big_endian {
                u16::from_be_bytes([pair[0], pair[1]])
            } else {
                u16::from_le_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    Some((encoding, String::from_utf16_lossy(&units)))
}

/// 0x80–0x9F in Windows-1252, as the WHATWG Encoding Standard maps them — the only range where it
/// differs from ISO-8859-1. The five unassigned bytes map to the C1 controls of the same value, as
/// WHATWG does, so every byte reads as something.
const WINDOWS_1252_HIGH: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

fn decode_windows_1252(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&byte| match byte {
            0x80..=0x9F => WINDOWS_1252_HIGH[usize::from(byte - 0x80)],
            _ => char::from(byte),
        })
        .collect()
}

/// The version of what is on disk now, for the editor's sweep over its open tabs; `None` when
/// nothing (or a folder) is there.
///
/// `known` is the version the tab holds. When the file's timestamp and size still match it, it is
/// handed back as it is and the file is not read: this runs for every open tab on every watcher
/// event, and the watcher fires for any file in the repository. Only a file whose stamp moved is
/// read and hashed, and the hash is what says whether it actually changed.
pub fn stat_editor_file(
    repo_path: &str,
    rel_path: &str,
    known: Option<DiskVersion>,
) -> Result<Option<DiskVersion>, String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    let meta = match std::fs::metadata(&full) {
        Ok(meta) if meta.is_file() => meta,
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if let Some(known) = known {
        if known.mtime_ms == mtime_ms(&meta) && known.size == meta.len() {
            return Ok(Some(known));
        }
    }
    if meta.len() > MAX_EDITOR_READ_BYTES {
        return Ok(Some(stamp_of(&meta)));
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    Ok(Some(version_of(&meta, &bytes)))
}

/// The editor's save: writes `content` unless the file changed on disk since `expected` was read,
/// and answers with the version it wrote, which is what the next save checks against.
///
/// Refused with [`CHANGED_ON_DISK`] when the file is no longer what the buffer started from — an AI
/// run, a `git pull`, a checkpoint restored, a project-wide replace, another editor: every one of
/// them writes under open tabs, and a save that did not look first put the buffer back over their
/// work without a word. A file deleted since counts as changed too; recreating it is the user's call.
/// `expected: None` is the answer "overwrite it", given once the user has said so.
pub fn write_file_text_checked(
    repo_path: &str,
    rel_path: &str,
    content: &str,
    expected: Option<&DiskVersion>,
) -> Result<DiskVersion, String> {
    write_bytes_checked(repo_path, rel_path, content.as_bytes(), expected)
}

/// [`write_file_text_checked`] for bytes already encoded — a file saved in its own encoding.
pub fn write_bytes_checked(
    repo_path: &str,
    rel_path: &str,
    content: &[u8],
    expected: Option<&DiskVersion>,
) -> Result<DiskVersion, String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    if let Some(expected) = expected {
        if changed_since(&full, expected)? {
            return Err(format!(
                "{CHANGED_ON_DISK}: {rel_path} changed on disk since it was opened"
            ));
        }
    }
    replace_file(&full, content)?;
    let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
    Ok(version_of(&meta, content))
}

/// The canonical lower-case name of an encoding label (`latin1` → `windows-1252`, `UTF8` →
/// `utf-8`), or an error naming the label nobody knows.
pub fn encoding_name(label: &str) -> Result<String, String> {
    encoding_rs::Encoding::for_label(label.trim().as_bytes())
        .map(|encoding| encoding.name().to_ascii_lowercase())
        .ok_or_else(|| format!("unknown encoding: {label}"))
}

/// `bytes` read as `encoding` — the editor's «Reopen with encoding». A byte-order mark is dropped;
/// a byte the encoding has no character for becomes U+FFFD, which the tab shows rather than hides.
pub fn decode_as(bytes: &[u8], encoding: &str) -> Result<String, String> {
    let name = encoding_name(encoding)?;
    let encoding = encoding_rs::Encoding::for_label(name.as_bytes()).ok_or_else(|| format!("unknown encoding: {name}"))?;
    let (text, _, _) = encoding.decode(bytes);
    Ok(text.into_owned())
}

/// `text` as the bytes of `encoding` — what a save writes for a file that is not UTF-8.
///
/// Refused, rather than written, when the text holds a character the encoding cannot represent:
/// `encoding_rs` would put an HTML numeric reference (`&#128512;`) in its place, which is a file
/// changed in a way nobody asked for. UTF-16 is encoded here with its byte-order mark — the WHATWG
/// encoders `encoding_rs` implements write UTF-8 for it.
pub fn encode_as(text: &str, encoding: &str) -> Result<Vec<u8>, String> {
    let name = encoding_name(encoding)?;
    match name.as_str() {
        "utf-8" => Ok(text.as_bytes().to_vec()),
        "utf-16le" | "utf-16be" => {
            let big_endian = name == "utf-16be";
            let mut out = if big_endian { vec![0xFE, 0xFF] } else { vec![0xFF, 0xFE] };
            for unit in text.encode_utf16() {
                out.extend_from_slice(&if big_endian { unit.to_be_bytes() } else { unit.to_le_bytes() });
            }
            Ok(out)
        }
        _ => {
            let encoding = encoding_rs::Encoding::for_label(name.as_bytes()).ok_or_else(|| format!("unknown encoding: {name}"))?;
            let (bytes, _, unmappable) = encoding.encode(text);
            if unmappable {
                return Err(format!("{UNMAPPABLE}: the text has characters {name} cannot hold"));
            }
            Ok(bytes.into_owned())
        }
    }
}

/// The error a save in another encoding refuses with when the text does not fit it. The editor
/// matches on it to offer saving as UTF-8 instead.
pub const UNMAPPABLE: &str = "unmappable-characters";

/// [`read_editor_file`], with the text read as `encoding` instead of whatever the bytes suggest.
/// Only text comes back this way: an image or a file past the read cap is what it is regardless.
pub fn read_editor_file_as(repo_path: &str, rel_path: &str, encoding: &str) -> Result<EditorFile, String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    let meta = std::fs::metadata(&full).map_err(|e| e.to_string())?;
    if meta.len() > MAX_EDITOR_READ_BYTES {
        return read_editor_file(repo_path, rel_path, false);
    }
    let bytes = std::fs::read(&full).map_err(|e| e.to_string())?;
    let version = version_of(&meta, &bytes);
    let name = encoding_name(encoding)?;
    let text = decode_as(&bytes, &name)?;
    Ok(if name == "utf-8" {
        EditorFile::Text { text, version }
    } else {
        EditorFile::Legacy { text, encoding: name, version }
    })
}

/// Whether the file at `full` is no longer the one `expected` describes. The check and the write
/// after it are not atomic — nothing on a plain filesystem makes them so — but the window between
/// them is one `write` call, where before this there was no check at all.
fn changed_since(full: &Path, expected: &DiskVersion) -> Result<bool, String> {
    let meta = match std::fs::metadata(full) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(true),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() || meta.len() != expected.size {
        return Ok(true);
    }
    if expected.hash.is_empty() {
        return Ok(mtime_ms(&meta) != expected.mtime_ms);
    }
    let bytes = std::fs::read(full).map_err(|e| e.to_string())?;
    Ok(sha256_hex(&bytes) != expected.hash)
}

/// Writes raw bytes to an **absolute** path chosen by the user in a native save dialog.
///
/// Deliberately not scoped to a repo like the rest of this module: the whole point of an export
/// is that it lands wherever the user pointed the dialog — Desktop, Downloads, a scratch folder.
/// The dialog *is* the authorisation here, which is why this takes a path rather than a
/// directory-plus-name the caller could have assembled from something else.
pub fn write_file_bytes(path: &str, contents: &[u8]) -> Result<(), String> {
    let target = Path::new(path);
    if !target.is_absolute() {
        return Err(format!("expected an absolute path, got: {path}"));
    }
    if let Some(parent) = target.parent() {
        if !parent.is_dir() {
            return Err(format!("no such folder: {}", parent.display()));
        }
    }
    std::fs::write(target, contents).map_err(|e| e.to_string())
}

/// Moves a file or directory into `dest_dir` (repo-relative; `""` is the repo root), keeping its
/// name. Returns the new repo-relative path.
///
/// This is what the explorer's drag-and-drop calls, so the guards matter more than usual — a
/// dragged row is a much easier thing to get wrong than a typed command:
/// - both ends are resolved inside the repo, so a drag can never write outside it;
/// - a link is moved as the link, never as the file or folder it points at — see `resolve_entry`;
/// - moving a directory into itself (or into its own descendant) is rejected, which the
///   filesystem would otherwise turn into a lost subtree;
/// - an existing name at the destination is refused rather than overwritten.
pub fn move_path(repo_path: &str, from_rel: &str, dest_dir: &str) -> Result<String, String> {
    let source = resolve_entry(repo_path, from_rel)?;
    let name = source
        .file_name()
        .ok_or_else(|| format!("cannot move {from_rel}"))?
        .to_owned();

    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let dest = if dest_dir.trim().is_empty() {
        base.clone()
    } else {
        resolve_within_repo(repo_path, dest_dir)?
    };
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder"));
    }

    // Comparing canonical paths, so a symlinked route into the subtree is caught too. A link to a
    // folder never matches — no canonical path runs through a link — so it may go anywhere, into
    // that folder included: only the link moves.
    if source.is_dir() && dest.starts_with(&source) {
        return Err("cannot move a folder into itself".to_string());
    }
    let target = dest.join(&name);
    if target == source {
        // Dropped back where it already lives — not an error, just nothing to do.
        return Ok(from_rel.to_string());
    }
    // `symlink_metadata` rather than `exists`, which asks about a link's target: a link to nothing
    // still holds its name, and `rename` would replace it without a word.
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(format!("{} already exists here", name.to_string_lossy()));
    }

    std::fs::rename(&source, &target).map_err(|e| e.to_string())?;
    Ok(target
        .strip_prefix(&base)
        .map_err(|_| "moved outside the repository".to_string())?
        .to_string_lossy()
        .replace('\\', "/"))
}

/// What a drop from the file manager actually did.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportOutcome {
    /// Repo-relative paths of everything that landed, in the order it was dropped.
    pub copied: Vec<String>,
    /// The names left alone because the destination already had one. Reported rather than
    /// overwritten, and rather than failing the other twenty files dropped alongside them.
    pub skipped: Vec<String>,
}

/// Copies files and folders **into** the repo from anywhere on disk — dragging a selection out of
/// Finder or Explorer and dropping it on the editor.
///
/// The sources are absolute paths handed over by the platform's own drag, and that drag is the
/// authorisation, the same way the save dialog is for `write_file_bytes`: nothing gets read that
/// the user didn't pick up themselves. The *destination* is this app's to guard, and it is:
/// - resolved inside the repo, so no drop can write outside the project;
/// - never overwritten — a name already taken is skipped and reported back, because a drop is one
///   flick of the wrist away from being the wrong folder and a replaced file has no trash to come
///   back from;
/// - never a folder's own descendant, which would copy the folder into itself until the disk
///   filled up.
pub fn copy_into(
    repo_path: &str,
    dest_dir: &str,
    sources: &[String],
) -> Result<ImportOutcome, String> {
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let dest = if dest_dir.trim().is_empty() {
        base.clone()
    } else {
        resolve_within_repo(repo_path, dest_dir)?
    };
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder"));
    }

    let mut outcome = ImportOutcome {
        copied: Vec::new(),
        skipped: Vec::new(),
    };
    for source in sources {
        let source = Path::new(source)
            .canonicalize()
            .map_err(|e| format!("{source}: {e}"))?;
        let name = source
            .file_name()
            .ok_or_else(|| format!("cannot copy {}", source.display()))?
            .to_owned();
        // Canonical at both ends, so a symlinked route into the subtree is caught too.
        if source.is_dir() && dest.starts_with(&source) {
            return Err(format!(
                "cannot copy {} into itself",
                name.to_string_lossy()
            ));
        }
        let target = dest.join(&name);
        if target.exists() {
            outcome.skipped.push(name.to_string_lossy().to_string());
            continue;
        }
        if source.is_dir() {
            copy_tree(&source, &target)?;
        } else {
            std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
        }
        outcome.copied.push(
            target
                .strip_prefix(&base)
                .map_err(|_| "copied outside the repository".to_string())?
                .to_string_lossy()
                .replace('\\', "/"),
        );
    }
    Ok(outcome)
}

/// Recursive copy of a directory, for `copy_into`.
///
/// Links are not followed as links. `file_type` reports what the entry *is* rather than what it
/// points at, so a link to a file is copied as the file it names — which is what dropping that
/// file directly would have done — and a link to a directory is left behind, since following one
/// can walk a cycle straight back into the folder being copied.
fn copy_tree(from: &Path, to: &Path) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(from).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        let source = entry.path();
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&source, &target)?;
        } else if kind.is_file() || source.is_file() {
            std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Copies a file or folder that is already in the repo into `dest_dir` (repo-relative; `""` is the
/// root) — the explorer's Copy then Paste. Returns the new repo-relative path.
///
/// **A name that is taken is never overwritten.** The copy lands under the next free name in VS
/// Code's own sequence — `a.ts`, `a copy.ts`, `a copy 2.ts` — which is also what makes pasting a file
/// back into its own folder a duplicate rather than an error. See [`next_copy_name`].
///
/// The rest of the guards are `copy_into`'s: both ends are resolved inside the repo, and a folder is
/// refused as its own destination, directly or through a descendant, which would otherwise copy it
/// into itself until the disk filled up.
pub fn copy_path(repo_path: &str, from_rel: &str, dest_dir: &str) -> Result<String, String> {
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let source = resolve_within_repo(repo_path, from_rel)?;
    if source == base {
        return Err("cannot copy the repository root".to_string());
    }
    if !source.exists() {
        return Err(format!("{from_rel} no longer exists"));
    }
    // The name the tree shows, i.e. the path's own last segment — not `source`'s, which has been
    // canonicalized and so, for a symlink, is its target's name.
    let name = Path::new(from_rel.trim_end_matches('/'))
        .file_name()
        .ok_or_else(|| format!("cannot copy {from_rel}"))?
        .to_string_lossy()
        .into_owned();

    let dest = if dest_dir.trim().is_empty() {
        base.clone()
    } else {
        resolve_within_repo(repo_path, dest_dir)?
    };
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder"));
    }
    let is_dir = source.is_dir();
    // Canonical at both ends, so a symlinked route into the subtree is caught too.
    if is_dir && dest.starts_with(&source) {
        return Err(format!("cannot copy {name} into itself"));
    }

    let target = reserve_copy_target(&dest, &name, is_dir)?;
    let copied = if is_dir {
        copy_tree(&source, &target)
    } else {
        // Over the empty placeholder `reserve_copy_target` created, which this call owns.
        std::fs::copy(&source, &target)
            .map(|_| ())
            .map_err(|e| e.to_string())
    };
    if let Err(e) = copied {
        // What was reserved is taken back: a half-copied folder, or an empty file with a real name,
        // is litter that looks like a result. It is only ever this call's own new entry.
        let _ = if is_dir {
            std::fs::remove_dir_all(&target)
        } else {
            std::fs::remove_file(&target)
        };
        return Err(e);
    }
    Ok(target
        .strip_prefix(&base)
        .map_err(|_| "copied outside the repository".to_string())?
        .to_string_lossy()
        .replace('\\', "/"))
}

/// Copies a file or folder from **anywhere on disk** — an absolute path — into `dest_dir` of this
/// repository (repo-relative; `""` is the root), under the next free name the way [`copy_path`]
/// names it (`a copy.ts`). Returns the new repo-relative path.
///
/// What a paste reaches when what was copied is not this repository's: a Copy in another project's
/// explorer (in this window or another one), a drag from another window's explorer, or files the
/// user copied in Finder/Explorer. As with `copy_into`, the source is something the user picked up
/// themselves; the destination is this app's to guard, and it gets every guard `copy_path` has:
/// - resolved inside the repository (`..` refused, links on the way followed and required to stay
///   inside), so nothing can be written outside it;
/// - never overwritten — a taken name gets the next ` copy` name, reserved atomically;
/// - a folder is refused as its own destination, directly or through a descendant.
///
/// The source must be absolute and must exist. It is canonicalized, so a link to a file copies the
/// file, under the name the link had; inside a folder, links to folders are left behind
/// (`copy_tree`), which is what keeps a link cycle from copying forever.
pub fn copy_external(repo_path: &str, source: &str, dest_dir: &str) -> Result<String, String> {
    let given = Path::new(source.trim_end_matches(['/', '\\']));
    if !given.is_absolute() {
        return Err(format!("{source} is not an absolute path"));
    }
    let name = given
        .file_name()
        .ok_or_else(|| format!("cannot copy {source}"))?
        .to_string_lossy()
        .into_owned();
    let canonical = given.canonicalize().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("{source} no longer exists"),
        _ => format!("{source}: {e}"),
    })?;

    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let dest = if dest_dir.trim().is_empty() {
        base.clone()
    } else {
        resolve_within_repo(repo_path, dest_dir)?
    };
    if !dest.is_dir() {
        return Err(format!("{dest_dir} is not a folder"));
    }
    if !dest.starts_with(&base) {
        return Err("path escapes the repository root".to_string());
    }
    let is_dir = canonical.is_dir();
    if !is_dir && !canonical.is_file() {
        return Err(format!("cannot copy {name}: not a file or folder"));
    }
    // Canonical at both ends, so a symlinked route into the subtree is caught too.
    if is_dir && dest.starts_with(&canonical) {
        return Err(format!("cannot copy {name} into itself"));
    }

    let target = reserve_copy_target(&dest, &name, is_dir)?;
    let copied = if is_dir {
        copy_tree(&canonical, &target)
    } else {
        std::fs::copy(&canonical, &target)
            .map(|_| ())
            .map_err(|e| e.to_string())
    };
    if let Err(e) = copied {
        let _ = if is_dir {
            std::fs::remove_dir_all(&target)
        } else {
            std::fs::remove_file(&target)
        };
        return Err(e);
    }
    Ok(target
        .strip_prefix(&base)
        .map_err(|_| "copied outside the repository".to_string())?
        .to_string_lossy()
        .replace('\\', "/"))
}

/// A ceiling on the names `reserve_copy_target` tries — only a folder already holding thousands of
/// copies of one file could reach it, and it keeps a filesystem that misreports "exists" from
/// turning the loop into a hang.
const MAX_COPY_NAME_TRIES: usize = 10_000;

/// Claims the first free name for a copy of `name` inside `dest`, by creating it.
///
/// Created rather than merely checked: `create_dir` and `create_new` fail when anything already
/// holds the name — a file, a folder, even a dangling symlink — so the name is taken atomically and
/// the copy can never land on something that appeared between a check and a write.
fn reserve_copy_target(dest: &Path, name: &str, is_dir: bool) -> Result<PathBuf, String> {
    let mut candidate = name.to_string();
    for _ in 0..MAX_COPY_NAME_TRIES {
        let target = dest.join(&candidate);
        let reserved = if is_dir {
            std::fs::create_dir(&target)
        } else {
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map(|_| ())
        };
        match reserved {
            Ok(()) => return Ok(target),
            // The second test is for the platforms that report a taken name as something other than
            // `AlreadyExists` — creating a file over a folder on Windows answers "access denied".
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    || std::fs::symlink_metadata(&target).is_ok() =>
            {
                candidate = next_copy_name(&candidate, is_dir);
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    Err(format!("no free name left for a copy of {name}"))
}

/// The name after `name` in VS Code's "simple" incremental naming (`explorer.incrementalNaming`), so a
/// copy pasted here is called what the same paste in VS Code would call it:
///
/// `a.ts` → `a copy.ts` → `a copy 2.ts` → `a copy 3.ts`, and `src` → `src copy` → `src copy 2`.
///
/// The counter goes before the extension, where people look for it. A folder has no extension —
/// `v1.2` becomes `v1.2 copy` — and neither does a dotfile: `.env` becomes `.env copy`, the way
/// Node's `extname` (which VS Code uses) reads a leading dot as part of the name.
pub fn next_copy_name(name: &str, is_dir: bool) -> String {
    let (stem, ext) = if is_dir { (name, "") } else { split_extension(name) };
    // `/^(.+ copy)( \d+)?$/` in VS Code, taken apart by hand: first `… copy`, then `… copy N`.
    if stem.strip_suffix(" copy").is_some_and(|before| !before.is_empty()) {
        return format!("{stem} 2{ext}");
    }
    if let Some((head, number)) = stem.rsplit_once(' ') {
        let counted = !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit());
        if counted && head.strip_suffix(" copy").is_some_and(|before| !before.is_empty()) {
            // VS Code's two corner cases, kept: `copy 0` steps back to plain `copy`, and a counter too
            // large to add one to starts a fresh ` copy` rather than overflowing.
            return match number.parse::<u64>() {
                Ok(0) => format!("{head}{ext}"),
                Ok(n) if n < (1 << 30) => format!("{head} {}{ext}", n + 1),
                _ => format!("{stem} copy{ext}"),
            };
        }
    }
    format!("{stem} copy{ext}")
}

/// `name` split before its extension, the way Node's `path.extname` splits it: at the last dot,
/// unless that dot is the first character.
fn split_extension(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        None | Some(0) => (name, ""),
        Some(dot) => name.split_at(dot),
    }
}

/// Resolves the target of a *creation*, which by definition doesn't exist yet — nor, for a nested
/// name, do the folders it goes in, so there may be no parent to canonicalize the way
/// [`resolve_entry`] does. Requiring every component to be a plain name is the guard against `..`
/// here, and it also rejects the empty/whitespace names the explorer's inline input can produce.
///
/// **The folders on the way that are there are resolved, though.** `create_dir_all` and
/// `create_new` follow a link among them wherever it leads, so with `out` a link to a folder outside
/// the repository, `out/new.txt` joined on as it is was created in that folder. The deepest folder
/// on the way that is there is canonicalized instead, and has to be inside the repository; the names
/// below it are joined onto where it leads, and none of them is there yet, so none is a link. A link
/// counts as there even when it leads nowhere, and is refused: passed over as a folder to create, it
/// would be followed the moment what it points at appeared.
///
/// The last name is joined on as it is, as in `resolve_entry`: whatever already holds it — a link
/// too, wherever it leads — makes it taken, and neither creation writes through a link there.
fn resolve_new_path(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    let rel = rel_path.trim();
    if rel.is_empty() {
        return Err("name cannot be empty".to_string());
    }
    let candidate = Path::new(rel);
    let plain = candidate
        .components()
        .all(|c| matches!(c, Component::Normal(_)));
    if candidate.is_absolute() || !plain {
        return Err(format!("invalid path: {rel_path}"));
    }
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    let target = base.join(candidate);
    // The folders the name goes in, innermost first, up to the repository root: that one is always
    // there, and nothing above it is looked at. `symlink_metadata`, so a link is there whatever it
    // leads to.
    let existing = target
        .ancestors()
        .skip(1)
        .find(|folder| *folder == base || std::fs::symlink_metadata(folder).is_ok())
        .unwrap_or(&base);
    let resolved = existing.canonicalize().map_err(|e| {
        if existing.is_symlink() {
            let name = existing.strip_prefix(&base).unwrap_or(existing);
            format!("{} is a broken link", name.display())
        } else {
            e.to_string()
        }
    })?;
    let rest = match target.strip_prefix(existing) {
        Ok(rest) if resolved.starts_with(&base) => rest,
        _ => return Err("path escapes the repository root".to_string()),
    };
    let mut full = resolved.join(rest);
    // `strip_prefix` drops a trailing slash — the one thing that makes `new.txt/` a folder's name,
    // which `create_new` refuses. Put back, so it still refuses it.
    if rel.ends_with(std::path::is_separator) {
        full.as_mut_os_string().push(std::path::MAIN_SEPARATOR_STR);
    }
    Ok(full)
}

/// Creates a directory (and any missing parents, so `a/b/c` works in one go, like typing a
/// nested name into VS Code's explorer).
pub fn create_dir(repo_path: &str, rel_path: &str) -> Result<(), String> {
    let full = resolve_new_path(repo_path, rel_path)?;
    if full.exists() {
        return Err(format!("{} already exists", rel_path.trim()));
    }
    std::fs::create_dir_all(&full).map_err(|e| e.to_string())
}

/// Creates an empty file, plus any missing parent directories. `create_new` so an existing
/// file is reported back instead of being silently truncated.
pub fn create_file(repo_path: &str, rel_path: &str) -> Result<(), String> {
    let full = resolve_new_path(repo_path, rel_path)?;
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&full)
        .map(|_| ())
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => format!("{} already exists", rel_path.trim()),
            _ => e.to_string(),
        })
}

/// Renames a file or directory in place, keeping it in the same parent. Returns the new
/// repo-relative path.
///
/// The new name must be a single plain name: renaming is for *naming*, and a slash typed into that
/// box would quietly turn it into a move, with the folder it lands in created on the way. Moving is
/// already a drag in the tree, where you can see the destination.
///
/// A link is renamed as the link, never as the file it points at — see `resolve_entry`.
pub fn rename_path(repo_path: &str, from_rel: &str, new_name: &str) -> Result<String, String> {
    let name = new_name.trim();
    if name.is_empty() {
        return Err("name cannot be empty".to_string());
    }
    if name.contains('/') || name.contains('\\') {
        return Err("a name cannot contain a path separator".to_string());
    }
    if name == "." || name == ".." {
        return Err(format!("invalid name: {name}"));
    }

    let source = resolve_entry(repo_path, from_rel)?;
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    if source == base {
        return Err("cannot rename the repository root".to_string());
    }
    let parent = source
        .parent()
        .ok_or_else(|| format!("cannot rename {from_rel}"))?;
    let target = parent.join(name);
    if target == source {
        // Confirmed without changing anything — not an error, just nothing to do.
        return Ok(from_rel.to_string());
    }
    // Case-only renames on a case-insensitive filesystem (`readme.md` → `README.md`) land here with
    // the new name already answering, for what is the *same* entry, so `rename` handles them rather
    // than being refused. Anything else keeping that name is a real collision — a link to nothing
    // included, which `exists()` would miss and `rename` would replace.
    if std::fs::symlink_metadata(&target).is_ok() && !same_entry(&target, &source) {
        return Err(format!("{name} already exists"));
    }

    std::fs::rename(&source, &target).map_err(|e| e.to_string())?;
    Ok(target
        .strip_prefix(&base)
        .map_err(|_| "renamed outside the repository".to_string())?
        .to_string_lossy()
        .replace('\\', "/"))
}

/// Whether two paths name the same entry on disk, which is how a case-only rename is told apart
/// from a collision on a case-insensitive filesystem.
///
/// A link is compared as itself, never by where it leads: a link and the file it names canonicalize
/// to one path, and taking them for one entry let a rename of either onto the other replace it. On
/// Unix a link has an inode of its own to compare; elsewhere nothing stable identifies one, so a
/// link never matches there, and a case-only rename of one is refused like a collision. Everything
/// else is still compared by canonical path, which — unlike an inode — keeps two hard links to one
/// file apart: `rename` between those succeeds by doing nothing.
fn same_entry(a: &Path, b: &Path) -> bool {
    let (Ok(meta_a), Ok(meta_b)) = (a.symlink_metadata(), b.symlink_metadata()) else {
        return false;
    };
    if meta_a.file_type().is_symlink() || meta_b.file_type().is_symlink() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            return meta_a.dev() == meta_b.dev() && meta_a.ino() == meta_b.ino();
        }
        #[cfg(not(unix))]
        return false;
    }
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Moves a file or directory to the OS trash.
///
/// Not `remove_dir_all`: this is reached by right-clicking a row in a tree, which is a much easier
/// thing to do by accident than typing `rm -rf`, and a folder of uncommitted work has nothing to
/// restore it from. The trash is the undo, and it is the one users already know how to open.
///
/// A link is trashed as the link, and what it points at stays where it is — see `trash_target`.
pub fn delete_path(repo_path: &str, rel_path: &str) -> Result<(), String> {
    trash::delete(trash_target(repo_path, rel_path)?).map_err(|e| e.to_string())
}

/// What [`delete_path`] hands the trash: the entry `rel_path` names, a link as the link. The
/// `trash` crate keeps it that way — it canonicalizes only the parent, and documents that a link is
/// removed and its target left intact. Split out so tests can check what would be trashed without
/// putting anything in the real trash.
fn trash_target(repo_path: &str, rel_path: &str) -> Result<PathBuf, String> {
    let target = resolve_entry(repo_path, rel_path)?;
    let base = Path::new(repo_path)
        .canonicalize()
        .map_err(|e| format!("invalid repo path: {e}"))?;
    if target == base {
        return Err("cannot delete the repository root".to_string());
    }
    // `symlink_metadata` rather than `exists`, which asks about a link's target: a link to nothing
    // is still a row in the tree, and still something to trash.
    if std::fs::symlink_metadata(&target).is_err() {
        return Err(format!("{rel_path} no longer exists"));
    }
    Ok(target)
}

/// Opens a repo-relative file with the OS's default application. Implemented directly
/// with the `open` crate (rather than the opener plugin's JS API) so path joining goes
/// through `Path::join` instead of naive string concatenation on the frontend, which was
/// producing mixed-separator paths on Windows that the plugin's scope check rejected.
pub fn open_in_default_app(repo_path: &str, rel_path: &str) -> Result<(), String> {
    let full = resolve_within_repo(repo_path, rel_path)?;
    open::that(full).map_err(|e| e.to_string())
}

/// Opens a directory in the OS's file manager (Explorer on Windows, Finder on macOS) —
/// `open::that` on a directory launches the platform's default handler for it, which is
/// the file manager rather than an "open with" prompt.
pub fn reveal_in_file_manager(path: &str) -> Result<(), String> {
    open::that(path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_file_round_trips_through_its_own_encoding() {
        let latin = encode_as("café — ñandú", "latin1").unwrap();
        assert_eq!(latin, b"caf\xe9 \x97 \xf1and\xfa".to_vec());
        assert_eq!(decode_as(&latin, "windows-1252").unwrap(), "café — ñandú");

        let utf16 = encode_as("añ", "utf-16le").unwrap();
        assert_eq!(utf16, vec![0xFF, 0xFE, b'a', 0, 0xF1, 0]);
        assert_eq!(decode_as(&utf16, "utf-16le").unwrap(), "añ");
        assert_eq!(encode_as("a", "utf-16be").unwrap(), vec![0xFE, 0xFF, 0, b'a']);

        assert_eq!(decode_as("é".as_bytes(), "utf8").unwrap(), "é");
        assert_eq!(encoding_name("Latin1").unwrap(), "windows-1252");
        assert!(encoding_name("klingon").is_err());
    }

    #[test]
    fn a_character_the_encoding_cannot_hold_refuses_the_save() {
        let error = encode_as("price: 😀", "windows-1252").unwrap_err();
        assert!(error.starts_with(UNMAPPABLE), "{error}");
    }

    #[test]
    fn a_file_reopens_as_the_encoding_asked_for() {
        let dir = temp_repo();
        let repo = dir.to_str().unwrap();
        std::fs::write(dir.join("a.txt"), "señal".as_bytes()).unwrap();
        // UTF-8 bytes read as Latin-1: the mojibake the user asked to see.
        match read_editor_file_as(repo, "a.txt", "windows-1252").unwrap() {
            EditorFile::Legacy { text, encoding, .. } => {
                assert_eq!(text, "seÃ±al");
                assert_eq!(encoding, "windows-1252");
            }
            other => panic!("expected legacy text, got {other:?}"),
        }
        assert!(matches!(read_editor_file_as(repo, "a.txt", "utf-8").unwrap(), EditorFile::Text { .. }));
    }

    use super::*;

    fn temp_repo() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cf-fsops-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A repository one level down in a folder of its own, as `(folder, repo)` — so what may appear
    /// *beside* the repository is a question about a directory the test owns, not the shared temp dir.
    fn repo_in_own_folder() -> (PathBuf, PathBuf) {
        let folder = temp_repo();
        let repo = folder.join("repo");
        std::fs::create_dir(&repo).unwrap();
        (folder, repo)
    }

    /// The names in `dir`, sorted: what a test compares to say nothing else appeared there.
    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// Whether `path` is a link itself, whatever it points at.
    #[cfg(unix)]
    fn is_link(path: &Path) -> bool {
        std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
    }

    #[test]
    fn creates_nested_file_and_dir() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();

        create_dir(&root, "src/nested").unwrap();
        assert!(repo.join("src/nested").is_dir());

        create_file(&root, "src/nested/new.ts").unwrap();
        assert_eq!(read_file_text(&root, "src/nested/new.ts").unwrap(), "");

        std::fs::remove_dir_all(&repo).ok();
    }

    /// The explorer's drag-and-drop calls this, so the guards are the test: a mis-aimed drop must
    /// fail loudly rather than overwrite a file or swallow a directory into itself.
    #[test]
    fn moves_within_the_repo_and_refuses_the_destructive_cases() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "src/nested").unwrap();
        create_dir(&root, "other").unwrap();
        create_file(&root, "src/a.ts").unwrap();
        create_file(&root, "other/a.ts").unwrap();

        // Into a sibling folder, then back out to the repo root.
        assert_eq!(move_path(&root, "src/a.ts", "src/nested").unwrap(), "src/nested/a.ts");
        assert!(repo.join("src/nested/a.ts").is_file());
        assert_eq!(move_path(&root, "src/nested/a.ts", "").unwrap(), "a.ts");
        assert!(repo.join("a.ts").is_file());

        // A name already taken at the destination is refused, not overwritten.
        assert!(move_path(&root, "other/a.ts", "").is_err());
        assert!(repo.join("other/a.ts").is_file());

        // A folder cannot swallow itself, directly or through a descendant.
        assert!(move_path(&root, "src", "src").is_err());
        assert!(move_path(&root, "src", "src/nested").is_err());
        assert!(repo.join("src/nested").is_dir());

        // Dropped back where it already lives: a no-op, not a failure.
        assert_eq!(move_path(&root, "other/a.ts", "other").unwrap(), "other/a.ts");

        // And nothing may leave the repository.
        assert!(move_path(&root, "a.ts", "..").is_err());

        std::fs::remove_dir_all(&repo).ok();
    }

    /// The editor's external drop. Same shape of risk as a move — one gesture, a whole folder —
    /// so the test is again mostly about what it refuses to do.
    #[test]
    fn copies_dropped_paths_in_and_never_overwrites() {
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "assets").unwrap();
        create_file(&root, "taken.txt").unwrap();

        // A folder of loose files, somewhere else entirely — what Finder hands over.
        let outside = temp_repo();
        std::fs::create_dir_all(outside.join("icons/svg")).unwrap();
        std::fs::write(outside.join("icons/logo.png"), b"png").unwrap();
        std::fs::write(outside.join("icons/svg/mark.svg"), b"svg").unwrap();
        std::fs::write(outside.join("taken.txt"), b"newer").unwrap();
        let dropped = |name: &str| outside.join(name).to_string_lossy().to_string();

        // A whole tree into a subfolder, contents and all.
        let outcome = copy_into(&root, "assets", &[dropped("icons")]).unwrap();
        assert_eq!(outcome.copied, vec!["assets/icons"]);
        assert!(outcome.skipped.is_empty());
        assert!(repo.join("assets/icons/logo.png").is_file());
        assert_eq!(read_file_text(&root, "assets/icons/svg/mark.svg").unwrap(), "svg");

        // A name already taken at the root is reported, not replaced — and the rest of the same
        // drop still lands.
        let outcome = copy_into(&root, "", &[dropped("taken.txt"), dropped("icons/logo.png")]).unwrap();
        assert_eq!(outcome.copied, vec!["logo.png"]);
        assert_eq!(outcome.skipped, vec!["taken.txt"]);
        assert_eq!(read_file_text(&root, "taken.txt").unwrap(), "");

        // Dropping a folder onto itself, or into something inside it, would recurse forever.
        let inside = repo.join("assets").to_string_lossy().to_string();
        assert!(copy_into(&root, "assets/icons", &[inside]).is_err());
        // And nothing may land outside the repository.
        assert!(copy_into(&root, "..", &[dropped("icons/logo.png")]).is_err());
        assert_eq!(names_in(&folder), ["repo"], "nothing landed beside the repository");

        std::fs::remove_dir_all(&folder).ok();
        std::fs::remove_dir_all(&outside).ok();
    }

    /// Renaming is deliberately narrower than moving, so the test is mostly about what it refuses.
    #[test]
    fn renames_in_place_and_refuses_to_move() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "src").unwrap();
        create_file(&root, "src/old.ts").unwrap();
        create_file(&root, "src/taken.ts").unwrap();

        assert_eq!(rename_path(&root, "src/old.ts", "new.ts").unwrap(), "src/new.ts");
        assert!(repo.join("src/new.ts").is_file());
        assert!(!repo.join("src/old.ts").exists());

        // A folder renames the same way.
        assert_eq!(rename_path(&root, "src", "lib").unwrap(), "lib");
        assert!(repo.join("lib/new.ts").is_file());

        // The name is a name, not a path: a separator would make this a move with folders created
        // on the way, which is what dragging is for.
        assert!(rename_path(&root, "lib/new.ts", "nested/new.ts").is_err());
        assert!(rename_path(&root, "lib/new.ts", "  ").is_err());
        assert!(rename_path(&root, "lib/new.ts", "..").is_err());
        // And an existing sibling is refused rather than clobbered.
        assert!(rename_path(&root, "lib/new.ts", "taken.ts").is_err());
        assert!(repo.join("lib/taken.ts").is_file());
        // Confirming the name unchanged is a no-op, not a collision with itself.
        assert_eq!(rename_path(&root, "lib/new.ts", "new.ts").unwrap(), "lib/new.ts");
        // The root itself is not a thing you can rename from inside the tree.
        assert!(rename_path(&root, "", "whatever").is_err());

        std::fs::remove_dir_all(&repo).ok();
    }

    #[test]
    fn rejects_duplicates_empty_names_and_traversal() {
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();

        create_file(&root, "dup.txt").unwrap();
        assert!(create_file(&root, "dup.txt").is_err());
        create_dir(&root, "dir").unwrap();
        assert!(create_dir(&root, "dir").is_err());
        assert!(create_file(&root, "   ").is_err());
        assert!(create_file(&root, "../escaped.txt").is_err());
        assert!(create_dir(&root, "../escaped").is_err());
        // Beside the repository is a folder this test owns: the shared temp dir is anyone's, and a
        // stray `escaped.txt` there failed this test for no fault of its own (2026-12-08).
        assert_eq!(names_in(&folder), ["repo"]);

        std::fs::remove_dir_all(&folder).ok();
    }

    /// A save lands where the path says or nowhere. `..` is refused before anything is resolved: a
    /// path with nothing at it yet cannot be canonicalized, and `Path::starts_with` does not resolve
    /// what it compares — `/repo/../escaped.txt` starts with `/repo` — which is how the first write
    /// here used to create a file beside the repository.
    #[test]
    fn never_writes_outside_the_repo_through_dot_dot() {
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "src").unwrap();

        assert!(write_file_text(&root, "../escaped.txt", "x").is_err());
        assert!(write_file_text(&root, "src/../../escaped.txt", "x").is_err());
        let absolute = folder.join("escaped.txt").to_string_lossy().to_string();
        assert!(write_file_text(&root, &absolute, "x").is_err());
        assert_eq!(names_in(&folder), ["repo"]);

        // Refused even where it would land inside: no path the tree hands over has a `..` in it.
        assert!(write_file_text(&root, "src/../inside.txt", "x").is_err());
        assert_eq!(names_in(&repo), ["src"]);
        // What a save does create — a file new to a folder that exists — still lands.
        write_file_text(&root, "src/new.txt", "x").unwrap();
        assert_eq!(read_file_text(&root, "src/new.txt").unwrap(), "x");

        std::fs::remove_dir_all(&folder).ok();
    }

    /// VS Code's own sequence, so a paste here is named what the same paste there would be.
    #[test]
    fn names_copies_the_way_vs_code_does() {
        assert_eq!(next_copy_name("a.ts", false), "a copy.ts");
        assert_eq!(next_copy_name("a copy.ts", false), "a copy 2.ts");
        assert_eq!(next_copy_name("a copy 2.ts", false), "a copy 3.ts");
        assert_eq!(next_copy_name("a copy 9.ts", false), "a copy 10.ts");
        // Before the last extension only.
        assert_eq!(next_copy_name("archive.tar.gz", false), "archive.tar copy.gz");
        // No extension, a dotfile, and a folder with a dot in its name: the suffix goes at the end.
        assert_eq!(next_copy_name("Makefile", false), "Makefile copy");
        assert_eq!(next_copy_name(".env", false), ".env copy");
        assert_eq!(next_copy_name(".env copy", false), ".env copy 2");
        assert_eq!(next_copy_name("src", true), "src copy");
        assert_eq!(next_copy_name("src copy", true), "src copy 2");
        assert_eq!(next_copy_name("v1.2", true), "v1.2 copy");
        // " copy" needs a name in front of it to be the suffix; `copy 5` is just what the file is called.
        assert_eq!(next_copy_name("copy 5.txt", false), "copy 5 copy.txt");
        // VS Code's two corner cases.
        assert_eq!(next_copy_name("a copy 0.ts", false), "a copy.ts");
        assert_eq!(
            next_copy_name("a copy 99999999999999999999999.ts", false),
            "a copy 99999999999999999999999 copy.ts"
        );
    }

    /// The explorer's Copy/Paste. A paste is one keystroke, so the test is mostly about the one thing
    /// it must never do — replace something — and the places it must never write.
    #[test]
    fn copies_within_the_repo_under_a_free_name() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "src/nested").unwrap();
        create_dir(&root, "lib").unwrap();
        std::fs::write(repo.join("src/a.ts"), "a").unwrap();
        std::fs::write(repo.join("src/nested/b.ts"), "b").unwrap();

        // Where the name is free, the copy keeps it.
        assert_eq!(copy_path(&root, "src/a.ts", "lib").unwrap(), "lib/a.ts");
        assert_eq!(read_file_text(&root, "lib/a.ts").unwrap(), "a");
        // Back into its own folder it is a duplicate, and every paste takes the next name.
        assert_eq!(copy_path(&root, "src/a.ts", "src").unwrap(), "src/a copy.ts");
        assert_eq!(copy_path(&root, "src/a.ts", "src").unwrap(), "src/a copy 2.ts");
        assert_eq!(read_file_text(&root, "src/a copy 2.ts").unwrap(), "a");
        // A file already holding the name is left exactly as it was.
        std::fs::write(repo.join("lib/a.ts"), "edited").unwrap();
        assert_eq!(copy_path(&root, "src/a.ts", "lib").unwrap(), "lib/a copy.ts");
        assert_eq!(read_file_text(&root, "lib/a.ts").unwrap(), "edited");

        // A folder copies whole — beside itself as `src copy`, elsewhere under its own name.
        assert_eq!(copy_path(&root, "src", "").unwrap(), "src copy");
        assert_eq!(read_file_text(&root, "src copy/nested/b.ts").unwrap(), "b");
        assert_eq!(read_file_text(&root, "src/nested/b.ts").unwrap(), "b");
        assert_eq!(copy_path(&root, "src/nested", "lib").unwrap(), "lib/nested");

        // Into itself, directly or through a descendant, is refused before anything is created.
        assert!(copy_path(&root, "src", "src").is_err());
        assert!(copy_path(&root, "src", "src/nested").is_err());
        assert!(!repo.join("src/src").exists());
        assert!(!repo.join("src/nested/src").exists());

        // Neither end may leave the repository, and the root is not a thing to copy.
        let outside = repo
            .parent()
            .unwrap()
            .join(format!("cf-fsops-outside-{}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&outside, "outside").unwrap();
        let outside_rel = format!("../{}", outside.file_name().unwrap().to_string_lossy());
        assert!(copy_path(&root, &outside_rel, "lib").is_err());
        assert!(copy_path(&root, "src/a.ts", "..").is_err());
        assert!(copy_path(&root, "", "lib").is_err());
        assert!(copy_path(&root, "src/missing.ts", "lib").is_err());
        assert!(copy_path(&root, "src/a.ts", "src/a.ts").is_err());

        std::fs::remove_file(&outside).ok();
        std::fs::remove_dir_all(&repo).ok();
    }

    /// A paste whose source is outside the repository — another project, another window, Finder.
    #[test]
    fn copies_from_outside_with_content_under_a_free_name() {
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "assets").unwrap();

        let other = folder.join("other");
        std::fs::create_dir_all(other.join("icons/svg")).unwrap();
        std::fs::write(other.join("icons/logo.png"), b"png").unwrap();
        std::fs::write(other.join("icons/svg/mark.svg"), b"svg").unwrap();
        std::fs::write(other.join("notes.txt"), b"hello").unwrap();
        let abs = |rel: &str| other.join(rel).to_string_lossy().to_string();

        // A folder copies whole, contents and all.
        assert_eq!(copy_external(&root, &abs("icons"), "assets").unwrap(), "assets/icons");
        assert_eq!(read_file_text(&root, "assets/icons/svg/mark.svg").unwrap(), "svg");
        assert!(repo.join("assets/icons/logo.png").is_file());
        // The source is left exactly as it was: this is a copy.
        assert!(other.join("icons/svg/mark.svg").is_file());

        // A taken name gets the next copy name — folder and file alike — never an overwrite.
        assert_eq!(copy_external(&root, &abs("icons"), "assets").unwrap(), "assets/icons copy");
        assert_eq!(copy_external(&root, &abs("notes.txt"), "").unwrap(), "notes.txt");
        std::fs::write(repo.join("notes.txt"), "edited").unwrap();
        assert_eq!(copy_external(&root, &abs("notes.txt"), "").unwrap(), "notes copy.txt");
        assert_eq!(copy_external(&root, &abs("notes.txt"), "").unwrap(), "notes copy 2.txt");
        assert_eq!(read_file_text(&root, "notes.txt").unwrap(), "edited");
        assert_eq!(read_file_text(&root, "notes copy 2.txt").unwrap(), "hello");
        // A trailing separator names the same folder.
        assert_eq!(
            copy_external(&root, &format!("{}/", abs("icons/svg")), "").unwrap(),
            "svg"
        );

        let before = names_in(&folder);
        // The destination never leaves the repository.
        assert!(copy_external(&root, &abs("notes.txt"), "..").is_err());
        assert!(copy_external(&root, &abs("notes.txt"), "../other").is_err());
        assert!(copy_external(&root, &abs("notes.txt"), "missing").is_err());
        assert_eq!(names_in(&folder), before);
        assert_eq!(names_in(&other), vec!["icons", "notes.txt"]);
        // A source that is relative, or gone, is refused.
        assert!(copy_external(&root, "notes.txt", "").is_err());
        assert!(copy_external(&root, &abs("gone.txt"), "").is_err());
        // A folder of the repository into itself, by its absolute path, is refused too.
        assert!(copy_external(&root, &repo.join("assets").to_string_lossy(), "assets/icons").is_err());
        assert!(!repo.join("assets/icons/assets").exists());

        std::fs::remove_dir_all(&folder).ok();
    }

    /// Through a link in the repository that leads out of it, no paste writes outside it.
    #[cfg(unix)]
    #[test]
    fn copies_from_outside_never_through_a_link_out_of_the_repo() {
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        let outside = folder.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::os::unix::fs::symlink(&outside, repo.join("out")).unwrap();
        let source = folder.join("a.txt");
        std::fs::write(&source, "a").unwrap();

        assert!(copy_external(&root, &source.to_string_lossy(), "out").is_err());
        assert!(names_in(&outside).is_empty());

        std::fs::remove_dir_all(&folder).ok();
    }

    /// A symlink is copied as the file it names but keeps the name the tree shows, and a dangling one
    /// holding a name is a taken name — never a route for the copy to write through.
    #[cfg(unix)]
    #[test]
    fn copies_links_by_their_own_name_and_never_writes_through_one() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        create_dir(&root, "lib").unwrap();
        std::fs::write(repo.join("real.ts"), "real").unwrap();
        std::os::unix::fs::symlink(repo.join("real.ts"), repo.join("link.ts")).unwrap();

        assert_eq!(copy_path(&root, "link.ts", "lib").unwrap(), "lib/link.ts");
        assert_eq!(read_file_text(&root, "lib/link.ts").unwrap(), "real");

        std::fs::write(repo.join("dangling.ts"), "mine").unwrap();
        std::os::unix::fs::symlink(repo.join("nowhere.ts"), repo.join("lib/dangling.ts")).unwrap();
        assert_eq!(copy_path(&root, "dangling.ts", "lib").unwrap(), "lib/dangling copy.ts");
        assert!(!repo.join("nowhere.ts").exists());

        std::fs::remove_dir_all(&repo).ok();
    }

    /// Reading and saving go through a link to the file it names — as long as that file is inside
    /// the repository. A link out of it is refused, so is a new file under a link to a folder out of
    /// it, and so is a link to nothing, which a save would follow to wherever it points.
    #[cfg(unix)]
    #[test]
    fn reads_and_writes_through_a_link_but_never_out_of_the_repo() {
        use std::os::unix::fs::symlink;
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        let outside = folder.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "outside").unwrap();
        std::fs::write(repo.join("real.ts"), "real").unwrap();
        symlink(repo.join("real.ts"), repo.join("link.ts")).unwrap();
        symlink(outside.join("secret.txt"), repo.join("out.txt")).unwrap();
        symlink(&outside, repo.join("out")).unwrap();
        symlink(outside.join("nowhere.txt"), repo.join("dangling.txt")).unwrap();

        assert_eq!(read_file_text(&root, "link.ts").unwrap(), "real");
        write_file_text(&root, "link.ts", "saved").unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("real.ts")).unwrap(), "saved");
        assert!(is_link(&repo.join("link.ts")));

        assert!(read_file_text(&root, "out.txt").is_err());
        assert!(write_file_text(&root, "out.txt", "x").is_err());
        assert!(write_file_text(&root, "out/new.txt", "x").is_err());
        assert!(write_file_text(&root, "dangling.txt", "x").is_err());
        assert_eq!(names_in(&outside), ["secret.txt"]);
        assert_eq!(std::fs::read_to_string(outside.join("secret.txt")).unwrap(), "outside");

        std::fs::remove_dir_all(&folder).ok();
    }

    /// New File and New Folder go through a link to a folder inside the repository, nested names and
    /// all — but never through one out of it, however deep the name goes, nor through a link to
    /// nothing. The folders on the way used to be joined on unresolved, and `create_dir_all` and
    /// `create_new` follow a link wherever it leads: `out/new.txt` was created beside the repository.
    #[cfg(unix)]
    #[test]
    fn creates_through_a_link_but_never_out_of_the_repo() {
        use std::os::unix::fs::symlink;
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        let outside = folder.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "outside").unwrap();
        create_dir(&root, "lib").unwrap();
        symlink(&outside, repo.join("out")).unwrap();
        symlink(repo.join("lib"), repo.join("lib-link")).unwrap();
        symlink(folder.join("nowhere"), repo.join("dangling")).unwrap();

        assert!(create_file(&root, "out/new.txt").is_err());
        assert!(create_dir(&root, "out/newdir").is_err());
        assert!(create_file(&root, "out/deeper/new.txt").is_err());
        assert!(create_dir(&root, "out/deeper/newdir").is_err());
        assert_eq!(names_in(&outside), ["secret.txt"]);
        // A link to nothing is not created as the folder it names, either.
        assert!(create_file(&root, "dangling/new.txt").is_err());
        assert!(create_dir(&root, "dangling/newdir").is_err());
        assert_eq!(names_in(&folder), ["outside", "repo"]);
        assert_eq!(names_in(&repo), ["dangling", "lib", "lib-link", "out"]);

        // Into the folder a link inside the repository names, with the folders on the way created
        // there — and the link left a link.
        create_file(&root, "lib-link/nested/new.ts").unwrap();
        create_dir(&root, "lib-link/nested/dir").unwrap();
        assert!(repo.join("lib/nested/new.ts").is_file());
        assert!(repo.join("lib/nested/dir").is_dir());
        assert!(is_link(&repo.join("lib-link")));
        // A name ending in a slash is still a folder's, not a file's, where the path is rebuilt too.
        assert!(create_file(&root, "lib-link/file.txt/").is_err());
        assert!(!repo.join("lib/file.txt").exists());

        std::fs::remove_dir_all(&folder).ok();
    }

    /// Trashing, moving and renaming act on a link itself, never on what it points at — which stays
    /// where it was, inside the repository or out of it, even when it is a folder. And a link is not
    /// the file it names: renaming either onto the other is a collision, though both canonicalize to
    /// one path.
    #[cfg(unix)]
    #[test]
    fn trashes_moves_and_renames_a_link_not_what_it_points_at() {
        use std::os::unix::fs::symlink;
        let (folder, repo) = repo_in_own_folder();
        let root = repo.to_string_lossy().to_string();
        let outside = folder.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "outside").unwrap();
        create_dir(&root, "lib").unwrap();
        std::fs::write(repo.join("real.ts"), "real").unwrap();
        symlink(repo.join("real.ts"), repo.join("link.ts")).unwrap();
        symlink(repo.join("lib"), repo.join("lib-link")).unwrap();
        symlink(outside.join("secret.txt"), repo.join("out.txt")).unwrap();
        symlink(&outside, repo.join("out")).unwrap();
        symlink(outside.join("nowhere.txt"), repo.join("dangling.txt")).unwrap();

        // The trash is handed the link — to a folder, out of the repository, to nothing — and never
        // anything reached through a link out of it.
        let base = repo.canonicalize().unwrap();
        for name in ["link.ts", "lib-link", "out.txt", "out", "dangling.txt"] {
            assert_eq!(trash_target(&root, name).unwrap(), base.join(name));
        }
        assert!(trash_target(&root, "out/secret.txt").is_err());
        assert!(trash_target(&root, "missing.txt").is_err());
        assert!(trash_target(&root, "").is_err());

        // Renamed, it is the link that takes the new name — one leading out of the repository too.
        assert_eq!(rename_path(&root, "link.ts", "alias.ts").unwrap(), "alias.ts");
        assert!(is_link(&repo.join("alias.ts")));
        assert_eq!(read_file_text(&root, "alias.ts").unwrap(), "real");
        assert_eq!(rename_path(&root, "out.txt", "secret.txt").unwrap(), "secret.txt");
        // Two entries, whichever is renamed onto the other; and a link to nothing holds its name.
        assert!(rename_path(&root, "alias.ts", "real.ts").is_err());
        assert!(rename_path(&root, "real.ts", "alias.ts").is_err());
        assert!(rename_path(&root, "real.ts", "dangling.txt").is_err());
        // A change of case alone still renames the link, on a case-insensitive disk too.
        assert_eq!(rename_path(&root, "alias.ts", "Alias.ts").unwrap(), "Alias.ts");
        assert!(names_in(&repo).iter().any(|name| name == "Alias.ts"));

        // Moved, it is the link that goes — a link to a folder into that very folder included — and
        // a link to nothing at the destination is a name taken, not one to replace.
        assert_eq!(move_path(&root, "Alias.ts", "lib").unwrap(), "lib/Alias.ts");
        assert_eq!(move_path(&root, "lib-link", "lib").unwrap(), "lib/lib-link");
        assert!(is_link(&repo.join("lib/Alias.ts")) && is_link(&repo.join("lib/lib-link")));
        std::fs::write(repo.join("taken.txt"), "mine").unwrap();
        symlink(outside.join("nowhere.txt"), repo.join("lib/taken.txt")).unwrap();
        assert!(move_path(&root, "taken.txt", "lib").is_err());
        assert!(is_link(&repo.join("lib/taken.txt")));

        // And nothing a link pointed at went anywhere.
        assert_eq!(
            names_in(&repo),
            ["dangling.txt", "lib", "out", "real.ts", "secret.txt", "taken.txt"]
        );
        assert_eq!(std::fs::read_to_string(repo.join("real.ts")).unwrap(), "real");
        assert_eq!(names_in(&outside), ["secret.txt"]);

        std::fs::remove_dir_all(&folder).ok();
    }

    /// "Generate Tree": the explorer's order, its hidden entries, folders git ignores drawn but not
    /// opened, and a cap that says when it was hit.
    #[test]
    fn walks_a_folder_the_way_the_explorer_lists_it() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        git2::Repository::init(&repo).unwrap();
        std::fs::write(repo.join(".gitignore"), "node_modules/\n").unwrap();
        create_dir(&root, "src/components").unwrap();
        create_file(&root, "src/components/App.tsx").unwrap();
        create_file(&root, "src/components/index.ts").unwrap();
        create_file(&root, "src/main.tsx").unwrap();
        create_file(&root, "src/Zeta.ts").unwrap();
        create_file(&root, "node_modules/react/index.js").unwrap();
        create_file(&root, "README.md").unwrap();
        create_file(&root, "notes.txt").unwrap();

        let rows = |tree: &DirTree| -> Vec<(usize, String, bool, bool)> {
            tree.rows
                .iter()
                .map(|row| (row.depth, row.name.clone(), row.is_dir, row.last))
                .collect()
        };
        let row = |depth: usize, name: &str, is_dir: bool, last: bool| (depth, name.to_string(), is_dir, last);

        // Folders first, then files, each without regard to case — the tree's own order.
        let tree = dir_tree(&root, "src", &[], 100).unwrap();
        assert_eq!(tree.name, "src");
        assert!(!tree.truncated);
        assert_eq!(
            rows(&tree),
            vec![
                row(0, "components", true, false),
                row(1, "App.tsx", false, false),
                row(1, "index.ts", false, true),
                row(0, "main.tsx", false, false),
                row(0, "Zeta.ts", false, true),
            ]
        );

        // The root: `.git` never appears, the ignored folder is listed and not opened, and an entry
        // hidden in the explorer is not in the tree either.
        let tree = dir_tree(&root, "", &["notes.txt".to_string()], 100).unwrap();
        assert_eq!(tree.name, repo.file_name().unwrap().to_string_lossy());
        assert_eq!(
            rows(&tree),
            vec![
                row(0, "node_modules", true, false),
                row(0, "src", true, false),
                row(1, "components", true, false),
                row(2, "App.tsx", false, false),
                row(2, "index.ts", false, true),
                row(1, "main.tsx", false, false),
                row(1, "Zeta.ts", false, true),
                row(0, ".gitignore", false, false),
                row(0, "README.md", false, true),
            ]
        );

        // Asked for directly, an ignored folder is walked — that is the question being asked — and one
        // level deep, since every folder below it is ignored too.
        let tree = dir_tree(&root, "node_modules", &[], 100).unwrap();
        assert_eq!(rows(&tree), vec![row(0, "react", true, true)]);

        // The cap stops the walk and says so; the last row kept is not drawn as the last one.
        let tree = dir_tree(&root, "src", &[], 2).unwrap();
        assert!(tree.truncated);
        assert_eq!(rows(&tree), vec![row(0, "components", true, false), row(1, "App.tsx", false, false)]);

        // A file is not a folder, and nothing outside the repository is walked.
        assert!(dir_tree(&root, "README.md", &[], 100).is_err());
        assert!(dir_tree(&root, "..", &[], 100).is_err());

        std::fs::remove_dir_all(&repo).ok();
    }

    fn read_text_version(root: &str, rel: &str) -> DiskVersion {
        match read_editor_file(root, rel, false).unwrap() {
            EditorFile::Text { version, .. } => version,
            other => panic!("expected text, got {other:?}"),
        }
    }

    /// The point of the version: a save over a file somebody else changed since it was read is
    /// refused, and the other writer's bytes are left exactly as they were. Overwriting is a
    /// separate answer, given without a version.
    #[test]
    fn refuses_a_save_over_a_file_that_changed_on_disk() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("a.ts"), "one").unwrap();
        let version = read_text_version(&root, "a.ts");

        // Same length, other bytes — the size cannot tell, the hash does.
        std::fs::write(repo.join("a.ts"), "two").unwrap();
        let error = write_file_text_checked(&root, "a.ts", "mine", Some(&version)).unwrap_err();
        assert!(error.starts_with(CHANGED_ON_DISK), "got {error}");
        assert_eq!(std::fs::read_to_string(repo.join("a.ts")).unwrap(), "two");
        // Another length is refused without reading anything.
        std::fs::write(repo.join("a.ts"), "twenty-two").unwrap();
        assert!(write_file_text_checked(&root, "a.ts", "mine", Some(&version)).is_err());

        let written = write_file_text_checked(&root, "a.ts", "mine", None).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("a.ts")).unwrap(), "mine");
        assert_eq!(written.hash, sha256_hex(b"mine"));
        // The version a save hands back is what the next one checks against — and only that one.
        let again = write_file_text_checked(&root, "a.ts", "mine again", Some(&written)).unwrap();
        assert_eq!(again.size, "mine again".len() as u64);
        assert!(write_file_text_checked(&root, "a.ts", "stale", Some(&written)).is_err());
        assert_eq!(std::fs::read_to_string(repo.join("a.ts")).unwrap(), "mine again");

        std::fs::remove_dir_all(&repo).ok();
    }

    /// A file rewritten with the bytes it already held has a new timestamp and is the same file — a
    /// save over it goes through. A file deleted since it was read is a change, and is not
    /// recreated behind the user's back.
    #[test]
    fn a_rewrite_with_the_same_bytes_is_no_change_but_a_deletion_is() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("a.ts"), "same").unwrap();
        let version = read_text_version(&root, "a.ts");
        std::thread::sleep(std::time::Duration::from_millis(15));
        std::fs::write(repo.join("a.ts"), "same").unwrap();
        write_file_text_checked(&root, "a.ts", "saved", Some(&version)).unwrap();

        let version = read_text_version(&root, "a.ts");
        std::fs::remove_file(repo.join("a.ts")).unwrap();
        let error = write_file_text_checked(&root, "a.ts", "x", Some(&version)).unwrap_err();
        assert!(error.starts_with(CHANGED_ON_DISK), "got {error}");
        assert!(!repo.join("a.ts").exists());

        std::fs::remove_dir_all(&repo).ok();
    }

    /// Every kind the editor tells apart, each by what the bytes are rather than by the name — an
    /// LFS pointer called `.png` is text.
    #[test]
    fn opens_each_kind_of_file_as_what_it_is() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("text.ts"), "const a = 1;\n").unwrap();
        std::fs::write(repo.join("latin.txt"), b"caf\xe9 \x80 \x93q\x94").unwrap();
        std::fs::write(repo.join("wide.txt"), [0xFF, 0xFE, b'h', 0, b'i', 0]).unwrap();
        std::fs::write(repo.join("pixel.png"), b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR").unwrap();
        std::fs::write(repo.join("pointer.png"), "version https://git-lfs.github.com/spec/v1\n").unwrap();
        std::fs::write(repo.join("icon.ico"), [0, 0, 1, 0, 1, 0]).unwrap();
        std::fs::write(repo.join("blob.bin"), [1, 2, 0, 3]).unwrap();
        std::fs::write(repo.join("BMW.txt"), "BMW, not a bitmap\n").unwrap();

        match read_editor_file(&root, "text.ts", false).unwrap() {
            EditorFile::Text { text, version } => {
                assert_eq!(text, "const a = 1;\n");
                assert_eq!(version.size, 13);
            }
            other => panic!("got {other:?}"),
        }
        match read_editor_file(&root, "latin.txt", false).unwrap() {
            EditorFile::Legacy { text, encoding, .. } => {
                assert_eq!(text, "caf\u{e9} \u{20ac} \u{201c}q\u{201d}");
                assert_eq!(encoding, "windows-1252");
            }
            other => panic!("got {other:?}"),
        }
        match read_editor_file(&root, "wide.txt", false).unwrap() {
            EditorFile::Legacy { text, encoding, .. } => {
                assert_eq!(text, "hi");
                assert_eq!(encoding, "utf-16le");
            }
            other => panic!("got {other:?}"),
        }
        match read_editor_file(&root, "pixel.png", false).unwrap() {
            EditorFile::Image { mime, base64, .. } => {
                assert_eq!(mime, "image/png");
                assert!(base64.starts_with("iVBORw0KGgo"), "got {base64}");
            }
            other => panic!("got {other:?}"),
        }
        assert!(matches!(read_editor_file(&root, "pointer.png", false).unwrap(), EditorFile::Text { .. }));
        assert!(matches!(
            read_editor_file(&root, "icon.ico", false).unwrap(),
            EditorFile::Image { mime, .. } if mime == "image/x-icon"
        ));
        assert!(matches!(read_editor_file(&root, "blob.bin", false).unwrap(), EditorFile::Binary { size: 4, .. }));
        assert!(matches!(read_editor_file(&root, "BMW.txt", false).unwrap(), EditorFile::Text { .. }));
        // A folder is refused in words, and nothing outside the repository is read.
        assert!(read_editor_file(&root, "", false).is_err());
        assert!(read_editor_file(&root, "../escaped.txt", false).is_err());

        std::fs::remove_dir_all(&repo).ok();
    }

    /// Past the cap nothing is read unless asked, and asked is still bounded.
    #[test]
    fn a_large_file_is_only_read_when_asked() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        // Sparse: set_len allocates nothing, so this costs the test no real disk.
        let big = std::fs::File::create(repo.join("big.log")).unwrap();
        big.set_len(MAX_EDITOR_READ_BYTES + 1).unwrap();
        drop(big);

        match read_editor_file(&root, "big.log", false).unwrap() {
            EditorFile::TooLarge { size, can_force, version } => {
                assert_eq!(size, MAX_EDITOR_READ_BYTES + 1);
                assert!(can_force);
                assert!(version.hash.is_empty());
            }
            other => panic!("got {other:?}"),
        }
        // Zeros all the way down: read, it is binary.
        assert!(matches!(read_editor_file(&root, "big.log", true).unwrap(), EditorFile::Binary { .. }));

        std::fs::remove_dir_all(&repo).ok();
    }

    /// The sweep's check: a stamp that still matches is taken at its word and the file is not read —
    /// so a hash that no longer describes the file comes straight back — and a moved one is hashed.
    #[test]
    fn a_sweep_reads_only_files_whose_stamp_moved() {
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("a.ts"), "one").unwrap();
        let fresh = stat_editor_file(&root, "a.ts", None).unwrap().unwrap();
        assert_eq!(fresh.hash, sha256_hex(b"one"));

        let vouched = DiskVersion {
            hash: "not-read".to_string(),
            ..fresh
        };
        let answer = stat_editor_file(&root, "a.ts", Some(vouched.clone())).unwrap().unwrap();
        assert_eq!(answer.hash, "not-read");

        std::fs::write(repo.join("a.ts"), "three").unwrap();
        let answer = stat_editor_file(&root, "a.ts", Some(vouched)).unwrap().unwrap();
        assert_eq!(answer.hash, sha256_hex(b"three"));
        assert_eq!(answer.size, 5);

        assert_eq!(stat_editor_file(&root, "gone.ts", None).unwrap(), None);
        create_dir(&root, "dir").unwrap();
        assert_eq!(stat_editor_file(&root, "dir", None).unwrap(), None);

        std::fs::remove_dir_all(&repo).ok();
    }

    /// A save replaces the file whole: no temporary file left beside it, an executable stays one, a
    /// link stays a link (the file it names is what changes), and hard links still share the content.
    #[cfg(unix)]
    #[test]
    fn a_save_replaces_the_file_whole_and_keeps_links_and_modes() {
        use std::os::unix::fs::PermissionsExt;
        let repo = temp_repo();
        let root = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("run.sh"), "old").unwrap();
        std::fs::set_permissions(repo.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
        std::os::unix::fs::symlink("run.sh", repo.join("link.sh")).unwrap();
        std::fs::write(repo.join("a.txt"), "one").unwrap();
        std::fs::hard_link(repo.join("a.txt"), repo.join("b.txt")).unwrap();

        write_file_text(&root, "link.sh", "new").unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("run.sh")).unwrap(), "new");
        assert!(std::fs::symlink_metadata(repo.join("link.sh")).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::metadata(repo.join("run.sh")).unwrap().permissions().mode() & 0o777, 0o755);

        let version = write_bytes_checked(&root, "a.txt", b"two", None).unwrap();
        assert_eq!(std::fs::read_to_string(repo.join("b.txt")).unwrap(), "two");
        assert!(write_bytes_checked(&root, "a.txt", b"three", Some(&version)).is_ok());

        let mut names: Vec<String> = std::fs::read_dir(&repo)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names, vec!["a.txt", "b.txt", "link.sh", "run.sh"]);

        std::fs::remove_dir_all(&repo).ok();
    }
}
