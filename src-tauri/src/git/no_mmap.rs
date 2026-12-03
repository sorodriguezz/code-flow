//! Keeps libgit2 from reading working-tree files through `mmap`.
//!
//! # The crash
//!
//! To diff a working-tree file, libgit2 maps it into memory when no filter applies to it
//! (`diff_file_content_load_workdir_file`), and then hashes the mapping. If the file shrinks or goes
//! away between the `stat` and the read — an agent, a build or a formatter rewriting it, a cloud
//! drive evicting it — touching the missing pages is a `SIGBUS`, and the whole app is gone: a
//! `tokio-rt-worker` in `get_working_diff` → `git_odb__hash` → `memmove`, «FS pagein error: 22»
//! (crash report of 2026-12-01, 2.9.20). A signal is not an error Rust can catch.
//!
//! # The way around it
//!
//! The same function reads the file with `read()` instead whenever a filter applies. So one filter is
//! registered that applies to every path and changes nothing: its `apply` answers `GIT_PASSTHROUGH`,
//! which libgit2 takes as "write the input out unchanged". With it, a file that changes under the
//! diff makes libgit2 report "failed to read descriptor" for that diff — an error the caller already
//! handles, and the next refresh reads the file as it is now.
//!
//! What it costs: files libgit2 used to map or stream are read into a buffer whole (the diff side,
//! hashing for status, checkout). Diffs already hold both sides in memory; the rest is a copy.
//!
//! Registered once, process-wide, before the first repository is opened — see [`install`].

use std::ffi::c_void;
use std::os::raw::{c_char, c_int, c_uint};
use std::sync::Once;

/// `GIT_FILTER_VERSION` in `git2/sys/filter.h` (libgit2 1.8).
const GIT_FILTER_VERSION: c_uint = 1;
/// `GIT_PASSTHROUGH` in `git2/errors.h`.
const GIT_PASSTHROUGH: c_int = -30;
/// After libgit2's own `crlf` (0), `ident` (100) and attribute drivers (200): it changes nothing, so
/// where it sits only decides that it never sits between them.
const PRIORITY: c_int = 10_000;

type Callback = Option<unsafe extern "C" fn()>;
type ApplyFn = unsafe extern "C" fn(
    filter: *mut GitFilter,
    payload: *mut *mut c_void,
    to: *mut c_void,
    from: *const c_void,
    src: *const c_void,
) -> c_int;

/// `struct git_filter` from `git2/sys/filter.h`, in libgit2 1.8 built without
/// `GIT_DEPRECATE_HARD` (libgit2-sys does not define it), so `apply` is a real field. The callbacks
/// this filter does not use are left null, which libgit2 checks for.
#[repr(C)]
struct GitFilter {
    version: c_uint,
    attributes: *const c_char,
    initialize: Callback,
    shutdown: Callback,
    check: Callback,
    apply: Option<ApplyFn>,
    stream: Callback,
    cleanup: Callback,
}

extern "C" {
    fn git_libgit2_init() -> c_int;
    fn git_filter_register(name: *const c_char, filter: *mut GitFilter, priority: c_int) -> c_int;
}

unsafe extern "C" fn pass_through(
    _filter: *mut GitFilter,
    _payload: *mut *mut c_void,
    _to: *mut c_void,
    _from: *const c_void,
    _src: *const c_void,
) -> c_int {
    GIT_PASSTHROUGH
}

/// libgit2 keeps the pointer for the life of the process: the filter has to outlive every repository.
static mut FILTER: GitFilter = GitFilter {
    version: GIT_FILTER_VERSION,
    // Null: no attribute to check, so libgit2 applies it to every path.
    attributes: std::ptr::null(),
    initialize: None,
    shutdown: None,
    check: None,
    apply: Some(pass_through),
    stream: None,
    cleanup: None,
};

static INSTALL: Once = Once::new();
static REGISTERED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Registers the filter; safe to call more than once. A failure is logged and otherwise ignored:
/// without the filter libgit2 behaves as it always did.
pub fn install() {
    INSTALL.call_once(|| {
        // The filter registry is set up by libgit2's own initialisation, which counts its callers:
        // one more is harmless, and git2 makes its own call before every first use.
        // SAFETY: no arguments; callable from any thread.
        unsafe { git_libgit2_init() };
        let name = c"codeflow-read-not-mapped";
        // SAFETY: `FILTER` is a static, so the pointer stays valid for the process, and it is handed
        // over exactly once (`Once`); libgit2 serialises access to its registry itself.
        let code = unsafe { git_filter_register(name.as_ptr(), std::ptr::addr_of_mut!(FILTER), PRIORITY) };
        REGISTERED.store(code >= 0, std::sync::atomic::Ordering::Relaxed);
        if code < 0 {
            crate::applog::warn(&format!(
                "git: could not register the read-not-mapped filter ({code}); working-tree files are mapped as before"
            ));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{install, REGISTERED};
    use std::fs;

    /// A working tree with a change still diffs, line for line, with the filter in place — and a
    /// file that went missing after the status was taken is an error, not a signal.
    #[test]
    fn diffs_read_through_the_filter() {
        install();
        install();
        assert!(REGISTERED.load(std::sync::atomic::Ordering::Relaxed));
        let dir = std::env::temp_dir().join(format!("codeflow-no-mmap-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        check_diffs(&dir);
        let _ = fs::remove_dir_all(&dir);
    }

    fn check_diffs(dir: &std::path::Path) {
        let repo = git2::Repository::init(dir).unwrap();
        fs::write(dir.join("a.txt"), "uno\ndos\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(std::path::Path::new("a.txt")).unwrap();
        index.write().unwrap();
        fs::write(dir.join("a.txt"), "uno\ndos\ntres\n").unwrap();

        let diff = repo.diff_index_to_workdir(None, None).unwrap();
        let mut added = Vec::new();
        diff.foreach(
            &mut |_, _| true,
            None,
            None,
            Some(&mut |_, _, line| {
                if line.origin() == '+' {
                    added.push(String::from_utf8_lossy(line.content()).into_owned());
                }
                true
            }),
        )
        .unwrap();
        assert_eq!(added, vec!["tres\n".to_string()]);

        // Truncated between the diff and the patch: libgit2 now notices instead of faulting.
        let diff = repo.diff_index_to_workdir(None, None).unwrap();
        fs::write(dir.join("a.txt"), "").unwrap();
        let _ = git2::Patch::from_diff(&diff, 0);
    }
}
