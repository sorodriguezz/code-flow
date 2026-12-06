use crate::git::diff;
use crate::secret_scan::{scan_diff, SecretHit};

/// Scans the repository's staged diff for hardcoded credentials. Returns an empty list when the
/// staged changes look clean. Errors only propagate from opening the repo / reading the diff —
/// the scan itself never fails.
#[tauri::command]
pub fn scan_staged_secrets(repo_path: String) -> Result<Vec<SecretHit>, String> {
    let files = diff::get_staged_diff(&repo_path)?;
    let hits = scan_diff(&files);
    // Kept with the rest of what was verified («Estado del commit»): that the staged changes were scanned,
    // and what was found — masked by the scanner, and redacted again where it is stored.
    let mut verdict = crate::quality::adapt::secrets(&hits);
    verdict.summary = format!("{} staged", files.len());
    std::thread::spawn(move || {
        let Some(project) = crate::ai_usage::with_conn(|conn| crate::quality::project_at(conn, &repo_path)).flatten() else { return };
        crate::quality::keep(crate::quality::run_in(crate::quality::model::source::SECRETS, &project, &repo_path, verdict));
    });
    Ok(hits)
}
