//! What macOS wrote down when the app crashed.
//!
//! A crash in native code — WebKit, libgit2 — kills the process before anything of ours runs: the
//! panic hook never fires, and `codeflow.log` only learns of it on the next launch, as «previous
//! session did not shut down cleanly». macOS does keep a report (`~/Library/Logs/DiagnosticReports/
//! codeflow-<time>.ips`, JSON), and it is where both crashes of 2026-12 were found. So the report the
//! user copies («Copiar diagnóstico») carries a summary of the last few, and a launch that follows an
//! unclean exit writes the newest into the log.
//!
//! The summary is the exception, the faulting thread and its top frames: function names, never
//! paths, never memory. `ExcUserFault_*` reports are left out: they are WebKit's own diagnostics,
//! written while the app keeps running.
//!
//! Elsewhere than macOS there is nothing to read, and every function answers with nothing.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// How many frames of the faulting thread a summary keeps: enough to see where it fell and from
/// which of our functions, few enough to paste.
const FRAMES: usize = 12;

/// One crash report, reduced to what says where the app fell.
#[derive(Debug, Clone, PartialEq)]
pub struct CrashSummary {
    pub file: String,
    pub when: String,
    pub version: String,
    pub os: String,
    pub exception: String,
    pub thread: String,
    pub frames: Vec<String>,
}

impl CrashSummary {
    pub fn one_line(&self) -> String {
        let at = self.frames.first().map(String::as_str).unwrap_or("?");
        format!("{} {} — {} on «{}» at {}", self.version, self.when, self.exception, self.thread, at)
    }
}

fn reports_dir() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    dirs::home_dir().map(|home| home.join("Library/Logs/DiagnosticReports"))
}

/// The app's own crash reports in `dir`, newest first, with when each was written.
fn reports_in(dir: &Path) -> Vec<(PathBuf, SystemTime)> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut found: Vec<(PathBuf, SystemTime)> = entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            name.starts_with("codeflow-") && name.ends_with(".ips")
        })
        .filter_map(|entry| Some((entry.path(), entry.metadata().ok()?.modified().ok()?)))
        .collect();
    found.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    found
}

/// A report's text taken apart: a header line of JSON, then the body as one JSON document.
pub fn parse(file: &str, text: &str) -> Option<CrashSummary> {
    let (header, body) = text.split_once('\n')?;
    let header: serde_json::Value = serde_json::from_str(header).ok()?;
    let body: serde_json::Value = serde_json::from_str(body).ok()?;
    let str_of = |value: &serde_json::Value, key: &str| value.get(key).and_then(|v| v.as_str()).unwrap_or("").to_string();

    let exception = body.get("exception").map(|e| {
        let kind = str_of(e, "type");
        let signal = str_of(e, "signal");
        let subtype = str_of(e, "subtype");
        [kind, signal, subtype.trim().to_string()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" / ")
    });
    let exception = exception.filter(|e| !e.is_empty()).unwrap_or_else(|| {
        body.get("termination").map(|t| str_of(t, "indicator")).unwrap_or_default()
    });

    let images = body.get("usedImages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let threads = body.get("threads").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let faulting = body.get("faultingThread").and_then(|v| v.as_u64()).map(|i| i as usize);
    let thread = faulting
        .and_then(|i| threads.get(i))
        .or_else(|| threads.iter().find(|t| t.get("triggered").and_then(|v| v.as_bool()) == Some(true)));
    let (thread_name, frames) = match thread {
        Some(thread) => {
            let name = thread
                .get("name")
                .or_else(|| thread.get("queue"))
                .and_then(|v| v.as_str())
                .unwrap_or("?")
                .to_string();
            let frames = thread
                .get("frames")
                .and_then(|v| v.as_array())
                .map(|frames| {
                    frames
                        .iter()
                        .take(FRAMES)
                        .map(|frame| {
                            let image = frame
                                .get("imageIndex")
                                .and_then(|v| v.as_u64())
                                .and_then(|i| images.get(i as usize))
                                .and_then(|img| img.get("name"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("?");
                            let symbol = frame.get("symbol").and_then(|v| v.as_str()).unwrap_or("???");
                            format!("{image}  {symbol}")
                        })
                        .collect()
                })
                .unwrap_or_default();
            (name, frames)
        }
        None => ("?".to_string(), Vec::new()),
    };

    Some(CrashSummary {
        file: file.to_string(),
        when: str_of(&header, "timestamp"),
        version: str_of(&header, "app_version"),
        os: str_of(&header, "os_version"),
        exception: if exception.is_empty() { "?".into() } else { exception },
        thread: thread_name,
        frames,
    })
}

fn summarise(path: &Path) -> Option<CrashSummary> {
    let text = std::fs::read_to_string(path).ok()?;
    let file = path.file_name()?.to_string_lossy().into_owned();
    parse(&file, &text)
}

/// The last `n` crashes, newest first, from at most `within` ago.
pub fn recent(n: usize, within: Duration) -> Vec<CrashSummary> {
    let Some(dir) = reports_dir() else { return Vec::new() };
    let since = SystemTime::now().checked_sub(within).unwrap_or(SystemTime::UNIX_EPOCH);
    reports_in(&dir)
        .into_iter()
        .filter(|(_, at)| *at >= since)
        .take(n)
        .filter_map(|(path, _)| summarise(&path))
        .collect()
}

/// After a launch that followed an unclean exit: the crash report macOS wrote for it, if it wrote
/// one, into the log. Waits a little first — macOS writes the report a few seconds after the process
/// dies, and the user may well have reopened the app before then.
pub fn log_last_crash_soon() {
    if reports_dir().is_none() {
        return;
    }
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(20));
        match recent(1, Duration::from_secs(30 * 60)).into_iter().next() {
            Some(crash) => crate::applog::error(&format!("crash report: {} ({})", crash.one_line(), crash.file)),
            None => crate::applog::info("crash report: macOS wrote none for the previous session (force-quit, hang or power loss)"),
        }
    });
}

/// The section the copied diagnosis carries.
pub fn report_section() -> String {
    if reports_dir().is_none() {
        return String::new();
    }
    let crashes = recent(3, Duration::from_secs(14 * 24 * 3600));
    let mut out = format!("\n--- last {} crash reports from macOS (14 days) ---\n", crashes.len());
    for crash in crashes {
        out.push_str(&format!("{} · CodeFlow {} · {} · {}\n", crash.when, crash.version, crash.os, crash.file));
        out.push_str(&format!("  {} — thread «{}»\n", crash.exception, crash.thread));
        for frame in &crash.frames {
            out.push_str(&format!("    {frame}\n"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report() -> String {
        let header = r#"{"app_name":"codeflow","timestamp":"2026-12-03 09:31:38.00 -0300","app_version":"2.9.23","os_version":"macOS 27.2.1 (26B131)","bug_type":"309"}"#;
        let body = serde_json::json!({
            "exception": {"type": "EXC_BAD_ACCESS", "signal": "SIGSEGV", "subtype": "KERN_INVALID_ADDRESS at 0x0000000000000122"},
            "faultingThread": 0,
            "usedImages": [{"name": "WebCore", "path": "/System/Library/Frameworks/WebCore"}, {"name": "codeflow", "path": "/Users/someone/Applications/CodeFlow.app"}],
            "threads": [
                {"name": "main", "triggered": true, "frames": [
                    {"imageIndex": 0, "symbol": "WebCore::ScrollingTree::takePendingScrollUpdates()"},
                    {"imageIndex": 1, "imageOffset": 1234}
                ]},
                {"name": "tokio-rt-worker", "frames": []}
            ]
        });
        format!("{header}\n{body}")
    }

    #[test]
    fn a_report_comes_down_to_where_it_fell() {
        let crash = parse("codeflow-2026-12-03-093138.ips", &report()).unwrap();
        assert_eq!(crash.version, "2.9.23");
        assert_eq!(crash.exception, "EXC_BAD_ACCESS / SIGSEGV / KERN_INVALID_ADDRESS at 0x0000000000000122");
        assert_eq!(crash.thread, "main");
        assert_eq!(
            crash.frames,
            vec!["WebCore  WebCore::ScrollingTree::takePendingScrollUpdates()".to_string(), "codeflow  ???".to_string()]
        );
        // Names, never the paths the report also holds.
        assert!(!format!("{crash:?}").contains("/Users/"));
        assert!(crash.one_line().contains("takePendingScrollUpdates"));
    }

    #[test]
    fn what_is_not_a_report_is_nothing() {
        assert_eq!(parse("x.ips", "not json"), None);
        assert_eq!(parse("x.ips", ""), None);
    }

    #[test]
    fn only_the_apps_own_reports_newest_first() {
        let dir = std::env::temp_dir().join(format!("codeflow-crash-reports-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("codeflow-2026-12-01-190551.ips"), report()).unwrap();
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(dir.join("codeflow-2026-12-03-093138.ips"), report()).unwrap();
        std::fs::write(dir.join("ExcUserFault_codeflow-2026-12-01-112654.ips"), report()).unwrap();
        std::fs::write(dir.join("node-2026-12-02-085337.ips"), report()).unwrap();
        let names: Vec<String> =
            reports_in(&dir).into_iter().map(|(p, _)| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, vec!["codeflow-2026-12-03-093138.ips", "codeflow-2026-12-01-190551.ips"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
