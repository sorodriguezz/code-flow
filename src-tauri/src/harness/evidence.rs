//! The verdict on a change: the repository's approved checks run by the engine ([`super::verify`])
//! on the files as they are — its architecture rules among them ([`super::architecture`]) — and
//! the layout of the new files ([`crate::standards::structure`]).
//! Three callers: a team item's worktree ([`verify_worktree`]), an agent asking (`verify_changes`,
//! [`verify_root`]), and CodeFlow itself after a chat turn that changed files ([`after_turn`]),
//! whose result the person sees above the composer and the next turn is told once ([`turn_note`]).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;
use serde_json::{json, Value};

use super::verify::{self, PolicyResult, RepositoryInput, Report};
use super::{files, store};
use crate::db::models::Project;

/// The engine's store, on the app's database. Dependency admission is no longer CodeFlow's: the
/// `dependencies` standard guides it, and the build and tests decide.
pub struct AppSupport;

impl verify::Support for AppSupport {
    fn baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str) -> Option<f64> {
        crate::ai_usage::with_conn(|conn| store::baseline(conn, project_id, commit, check, digest)).flatten()
    }

    fn set_baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str, metric: f64) {
        let _ = crate::ai_usage::with_conn(|conn| store::set_baseline(conn, project_id, commit, check, digest, metric));
    }

    fn dependencies(&self, _repository: &RepositoryInput, _changed: &[String], _candidate: &Path) -> Option<PolicyResult> {
        None
    }

    fn architecture(&self, repository: &RepositoryInput) -> Vec<PolicyResult> {
        let approval = crate::ai_usage::with_conn(|conn| store::architecture_approval(conn, &repository.project_id).ok().flatten()).flatten();
        super::architecture::results(approval, &repository.id, &repository.root)
    }
}

/// The verdict of the architecture rules alone, for a repository whose standards are on and that
/// has no approved profile to run — nothing of its own to run, or a profile still waiting — but
/// whose rules a person approved. `None` when it has no rules either. Blocking: it reads the map.
fn architecture_alone(project: &Project, root: &Path) -> Option<Report> {
    let approval = crate::ai_usage::with_conn(|conn| if super::enabled_for(conn, project) { store::architecture_approval(conn, &project.id).ok().flatten() } else { None }).flatten()?;
    let started_at = super::now();
    let results = super::architecture::results(Some(approval), &super::repository_id(project), root);
    let mut candidates = BTreeMap::new();
    if let Ok(digest) = super::candidate::digest(root) {
        candidates.insert(super::repository_id(project), digest);
    }
    Some(Report {
        status: verify::overall_status(&results).into(),
        risk: "medium".into(),
        policy_version: verify::POLICY_VERSION.into(),
        candidates,
        results,
        criteria: Vec::new(),
        started_at,
        finished_at: super::now(),
    })
}

/// The engine's input for the files of `root` (a project's folder or a worktree of it) against the
/// commit `base` (`""`: its HEAD), at the risk at which a profile's usual checks apply. `None` when
/// standards are off for `project` or its profile has no approval yet.
fn input_for(project: &Project, root: &Path, base: &str, runner: Option<verify::Runner>) -> Option<verify::Input> {
    let repository = crate::ai_usage::with_conn(|conn| {
        if !super::enabled_for(conn, project) {
            return None;
        }
        let approval = store::approval(conn, &project.id).ok().flatten()?;
        super::profile::restore_approved(root, &approval);
        let current = files::read_profile(root).ok().flatten().map(|(digest, _, _)| digest);
        Some(RepositoryInput {
            id: super::repository_id(project),
            project_id: project.id.clone(),
            root: root.to_path_buf(),
            writable: true,
            verified: true,
            allowed_paths: None,
            approved: Some((approval.digest, approval.body)),
            current_profile_digest: current,
            protected_globs: Vec::new(),
            oracle: BTreeMap::new(),
            baseline_commit: if base.is_empty() { super::candidate::head(root).unwrap_or_default() } else { base.to_string() },
        })
    })
    .flatten()?;
    Some(verify::Input { risk: "medium".into(), acceptance: Vec::new(), repositories: vec![repository], runner })
}

/// A team item's verdict: the worktree where a member made its change, judged against the commit
/// it started from. `None` when standards are off for `project`, or its profile has no approval
/// and it has no approved architecture rules either: then the team's own checks decide.
pub async fn verify_worktree(project: &Project, worktree: &Path, base: &str, runner: Option<verify::Runner>) -> Option<Report> {
    let Some(input) = input_for(project, worktree, base, runner) else {
        let (p2, w2) = (project.clone(), worktree.to_path_buf());
        let report = tokio::task::spawn_blocking(move || architecture_alone(&p2, &w2)).await.ok().flatten()?;
        keep(project, worktree, &report, &[]);
        return Some(report);
    };
    let report = verify::verify(&input, &AppSupport).await;
    keep(project, worktree, &report, &[]);
    Some(report)
}

/// Keeps a report with the rest of what was verified (`quality`): until 3.0 a report was shown —
/// to the agent, in the banner over the composer, in the settings pane — and then gone, so nobody
/// could say afterwards what had been checked on a commit. Off the async threads: it asks git for
/// the branch and the commit.
fn keep(project: &Project, root: &Path, report: &Report, layout: &[crate::standards::structure::Finding]) {
    let mut verdict = crate::quality::adapt::hdp(report);
    verdict.findings.extend(crate::quality::adapt::layout(layout));
    let (project, root) = (project.clone(), root.to_string_lossy().to_string());
    std::thread::spawn(move || {
        crate::quality::keep(crate::quality::run_in(crate::quality::model::source::HDP, &project, &root, verdict));
    });
}

/// The verdict on the files of `root` as they are now, for `verify_changes`.
pub async fn verify_root(project: &Project, root: &Path) -> std::result::Result<Report, String> {
    let Some(input) = input_for(project, root, "", None) else {
        let (p2, r2) = (project.clone(), root.to_path_buf());
        let alone = tokio::task::spawn_blocking(move || architecture_alone(&p2, &r2)).await.ok().flatten();
        let Some(report) = alone else {
            return Err(format!("{} has no approved quality profile, so there are no checks to run. A person writes and approves it in CodeFlow (Ajustes › Herramientas de IA › HDP); until then, run the repository's own lint and tests yourself.", project.name));
        };
        keep(project, root, &report, &[]);
        return Ok(report);
    };
    let report = verify::verify(&input, &AppSupport).await;
    keep(project, root, &report, &[]);
    Ok(report)
}

/// What a report says went wrong, one line per policy that did not pass — for an agent to fix.
/// The report stopped at the profile (`G0-PROFILE` failed or errored): nothing of the code ran.
fn profile_unusable(report: &Report) -> bool {
    report.results.iter().any(|result| result.policy == "G0-PROFILE" && matches!(result.status.as_str(), "failed" | "error"))
}

pub fn failures(report: &Report) -> String {
    report
        .results
        .iter()
        .filter(|r| r.mandatory && (r.status == "failed" || r.status == "error"))
        .map(|r| {
            // A broken architecture rule is one finding per import, and each is a thing to fix.
            if r.policy == super::architecture::POLICY && r.findings.len() > 1 {
                let imports: Vec<String> = r.findings.iter().take(8).map(|f| format!("  - {}", clip(f.message.lines().next().unwrap_or_default(), 300))).collect();
                let more = r.findings.len().saturating_sub(imports.len());
                return format!("- {} ({}), {} findings:\n{}{}", r.policy, r.status, r.findings.len(), imports.join("\n"), if more > 0 { format!("\n  - … and {more} more") } else { String::new() });
            }
            let first = r.findings.first().map(|f| format!(": {}", clip(&f.message, 600))).unwrap_or_default();
            format!("- {} ({}){first}", r.policy, r.status)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Findings shown to an agent; the rest stay in CodeFlow.
const MAX_FINDINGS: usize = 12;

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut: String = text.chars().take(limit).collect();
    format!("{cut}…")
}

/// What `verify_changes` answers: the verdict and what to fix, small enough to read.
pub fn summarize(report: &Report) -> Value {
    const PASSED: &str = "passed";
    const FAILED: &str = "failed";
    const NOT_APPLICABLE: &str = "not-applicable";
    const UNVERIFIED: &str = "unverified";
    let count = |status: &str| report.results.iter().filter(|r| r.status == status).count();
    let checks: Vec<_> = report.results.iter().map(|result| {
        let status = match result.status.as_str() {
            PASSED => PASSED,
            FAILED => FAILED,
            NOT_APPLICABLE => NOT_APPLICABLE,
            _ => UNVERIFIED,
        };
        json!({ "check": result.policy, "repository": result.repository, "status": status,
            "mandatory": result.mandatory, "reason": result.reason, "coverage": result.metrics })
    }).collect();
    let not_passed: Vec<Value> = report
        .results
        .iter()
        .filter(|r| r.status == "failed" || r.status == "error")
        .map(|r| json!({ "check": r.policy, "status": r.status, "mandatory": r.mandatory }))
        .collect();
    let findings: Vec<&verify::Finding> = report.results.iter().flat_map(|r| r.findings.iter()).collect();
    let shown: Vec<Value> = findings
        .iter()
        .take(MAX_FINDINGS)
        .map(|f| {
            let mut v = json!({ "check": f.policy, "message": clip(&f.message, 600) });
            if let Some(file) = &f.file {
                v["file"] = json!(f.line.map_or(file.clone(), |l| format!("{file}:{l}")));
            }
            if let Some(a) = &f.actual {
                v["actual"] = json!(clip(a, 1200));
            }
            if let Some(a) = &f.action {
                v["action"] = json!(clip(a, 300));
            }
            v
        })
        .collect();
    json!({
        "verdict": report.status.to_uppercase(),
        "checks": { "passed": count(PASSED), "failed": not_passed, "notApplicable": count(NOT_APPLICABLE), "results": checks },
        "candidates": report.candidates,
        "findings": shown,
        "next": match report.status.as_str() {
            "passed" => "the checks pass on the files as they are now",
            "failed" => "fix what the findings say and run verify_changes again; never weaken a test or a check to pass",
            _ => "a check could not run, so nothing is verified: read the findings and tell the person if it needs them",
        },
    })
}

// ---------------------------------------------------------------- a chat's turns

/// How a conversation's last change stands, as the person sees it above the composer.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurnCheck {
    pub repository: String,
    /// `passed`, `failed`, `error` or `none` (no approved checks to run).
    pub checks: String,
    /// What the checks reported, one line each.
    pub failures: String,
    /// New files out of the repository's layout.
    pub layout: Vec<crate::standards::structure::Finding>,
    pub at: String,
    /// The digest of the files the check ran on ([`super::candidate::digest`]): what the verdict is
    /// about, so a later edit is told apart from the files it judged. Not sent to the frontend.
    #[serde(skip)]
    pub digest: String,
    /// The HDP rules that applied to the change, each with what could be said of it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rules: Option<crate::standards::verifiers::RuleReport>,
}

impl TurnCheck {
    pub fn has_problems(&self) -> bool {
        let rules_found = self.rules.as_ref().is_some_and(|report| !crate::standards::verifiers::summary(report).is_empty());
        self.checks == "failed" || self.checks == "error" || !self.layout.is_empty() || rules_found
    }
}

/// The HDP rules of `project` held against the change of a turn: `before` is the state it started
/// from, `now` the frozen candidate. Its findings stay with that candidate.
fn rule_report(conversation: &str, project: &Project, root: &Path, before: &str, now: &str, report: Option<&Report>) -> Option<crate::standards::verifiers::RuleReport> {
    let inputs = crate::ai_usage::with_conn(|conn| crate::standards::active::Inputs::load(conn, &project.workspace_id, conversation, project, Some(&project.local_path))).flatten()?;
    let profile_hash = crate::standards::active::last_turn(conversation).map(|turn| turn.content_hash).unwrap_or_default();
    let approved = crate::ai_usage::with_conn(|conn| store::approval(conn, &project.id).ok().flatten().map(|approval| approval.digest)).flatten().unwrap_or_default();
    let repository = super::repository_id(project);
    let candidate = crate::standards::verifiers::Candidate { root, base: before, tree: now, repository_id: &repository, approved_profile_digest: &approved, profile_hash: &profile_hash };
    let stack = crate::standards::stack_tags(root);
    let packages = crate::standards::active::declared_packages(&inputs.standards, root, None);
    let verify_inputs = crate::standards::verifiers::Inputs { standards: &inputs.standards, exceptions: &inputs.exceptions, stack, packages, question: "", report };
    Some(crate::standards::verifiers::verify(&candidate, &verify_inputs))
}

/// The state of the files when a conversation's turn started, by conversation: a turn that ends
/// with the same state changed nothing, and nothing is checked.
static TURN_START: LazyLock<Mutex<HashMap<String, (String, String)>>> = LazyLock::new(Default::default);
/// The last check of each conversation's change.
static LAST: LazyLock<Mutex<HashMap<String, TurnCheck>>> = LazyLock::new(Default::default);
/// Checks already told to the agent, so each is said once.
static TOLD: LazyLock<Mutex<std::collections::HashSet<String>>> = LazyLock::new(Default::default);

pub(crate) fn project_for(root: &str) -> Option<Project> {
    let app = crate::ai_usage::app()?;
    let place = crate::agentcli::place::of(app, root, "");
    let project = place.project?;
    crate::ai_usage::with_conn(|conn| super::enabled_for(conn, &project)).unwrap_or(false).then_some(project)
}

/// A chat turn starts in `root`: the state of its files is noted, where standards are on. Awaited
/// before the run starts, so nothing the agent writes is mistaken for the starting state.
pub async fn turn_start(conversation: &str, root: &str) {
    let conversation = conversation.to_string();
    let root = root.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        if project_for(&root).is_none() {
            return;
        }
        if let Ok(digest) = super::candidate::digest(Path::new(&root)) {
            // The last verdict on record, when it was about other files, no longer stands.
            crate::ai_usage::with_conn(|conn| super::outcomes::files_now(conn, &conversation, &digest));
            if let Ok(mut starts) = TURN_START.lock() {
                starts.insert(conversation, (root, digest));
            }
        }
    })
    .await;
}

/// After a chat turn: when its files changed, CodeFlow checks them itself — the layout of the new
/// files and the approved checks, no model and no tokens — so the person sees it and the next turn
/// is told once ([`turn_note`]). In the background: checks can take minutes.
pub fn after_turn(conversation: &str) {
    let conversation = conversation.to_string();
    tauri::async_runtime::spawn(async move {
        let Some((root, before)) = TURN_START.lock().ok().and_then(|mut s| s.remove(&conversation)) else { return };
        let path = PathBuf::from(&root);
        let p2 = path.clone();
        let Some(now) = tokio::task::spawn_blocking(move || super::candidate::digest(&p2).ok()).await.ok().flatten() else { return };
        if now == before {
            return;
        }
        let Some(project) = project_for(&root) else { return };
        let p3 = path.clone();
        let layout = tokio::task::spawn_blocking(move || crate::standards::structure::findings(&p3)).await.unwrap_or_default();
        let report = match input_for(&project, &path, "", None) {
            Some(input) => Some(verify::verify(&input, &AppSupport).await),
            None => {
                let (p4, r4) = (project.clone(), path.clone());
                tokio::task::spawn_blocking(move || architecture_alone(&p4, &r4)).await.ok().flatten()
            }
        };
        let (c2, p5, r5, b5, n5, report5) = (conversation.clone(), project.clone(), path.clone(), before.clone(), now.clone(), report.clone());
        let rules = tokio::task::spawn_blocking(move || {
            crate::standards::active::record_change(&c2, &r5, &b5, &n5);
            rule_report(&c2, &p5, &r5, &b5, &n5, report5.as_ref())
        })
        .await
        .ok()
        .flatten();
        let (checks, failures_text) = match report {
            // No profile to check against — missing, or changed since it was approved — is the
            // person's to settle in Ajustes › HDP, not the code's: the code was not checked, so the
            // turn has no checks to report, and no alert (user, 2026-12-10: «es confuso»).
            Some(report) if profile_unusable(&report) => ("none".to_string(), String::new()),
            Some(report) => {
                keep(&project, &path, &report, &layout);
                let text = failures(&report);
                (report.status, text)
            }
            None => ("none".to_string(), String::new()),
        };
        let check = TurnCheck { repository: project.name.clone(), checks, failures: failures_text, layout, at: super::now(), digest: now, rules };
        // Kept as a state, not a text: the verdict, what it judged, and what the turn's context left
        // out (`harness::outcomes`).
        let cut = super::outcomes::Cut::of(crate::ai_sent::last(&conversation).and_then(|sent| sent.manifest).as_ref());
        crate::ai_usage::with_conn(|conn| super::outcomes::record(conn, &conversation, &root, &check.checks, &check.digest, chrono::Utc::now().timestamp_millis(), cut));
        if let Ok(mut last) = LAST.lock() {
            last.insert(conversation.clone(), check);
        }
        if let Some(app) = crate::ai_usage::app() {
            use tauri::Emitter;
            let _ = app.emit("harness:changed", json!({ "workspaceId": project.workspace_id, "conversationId": conversation }));
        }
    });
}

/// The last check of a conversation's change, whatever it found — for a session that takes the work
/// over (`context::handoff`). In memory: gone with the app, and then there is none on record.
pub fn last_check(conversation: &str) -> Option<TurnCheck> {
    LAST.lock().ok()?.get(conversation).cloned()
}

/// The conversation's last verdict as kept on disk (`outcomes::last_verdict`), for when the one in
/// memory is gone — the app restarted since. States only: the verdict, when, and the files it judged
/// (their digest), so a session taking the work over can still tell a verdict that stands from one
/// about other files. What the checks reported is not kept, so it is not told.
pub fn stored_check(conn: &rusqlite::Connection, conversation: &str, repository: &str) -> Option<TurnCheck> {
    let (checks, digest, at) = super::outcomes::last_verdict(conn, conversation)?;
    Some(TurnCheck {
        repository: repository.to_string(),
        checks,
        failures: String::new(),
        layout: Vec::new(),
        at: chrono::DateTime::from_timestamp_millis(at).map(|t| t.to_rfc3339()).unwrap_or_default(),
        digest,
        rules: None,
    })
}

/// The last check of a conversation's change, when it found something.
pub fn last_problem(conversation: &str) -> Option<TurnCheck> {
    LAST.lock().ok()?.get(conversation).filter(|c| c.has_problems()).cloned()
}

/// Forgets a conversation's last check: the person dismissed it.
pub fn dismiss(conversation: &str) {
    if let Ok(mut last) = LAST.lock() {
        last.remove(conversation);
    }
}

/// What the next turn of a chat is told about the last check of its change, when it found
/// something — once per check. `None` when there is nothing to say.
pub fn turn_note(conversation: &str) -> Option<String> {
    let check = last_problem(conversation)?;
    if !TOLD.lock().ok()?.insert(format!("{conversation}\u{0}{}", check.at)) {
        return None;
    }
    let mut parts = Vec::new();
    if !check.layout.is_empty() {
        parts.push(format!(
            "New files out of {}'s layout:\n{}",
            check.repository,
            check.layout.iter().map(|f| format!("- {} {}", f.file, f.message)).collect::<Vec<_>>().join("\n")
        ));
    }
    if check.checks == "failed" || check.checks == "error" {
        parts.push(format!("The repository's approved checks: {}.\n{}", check.checks.to_uppercase(), check.failures));
    }
    let rules = check.rules.as_ref().map(crate::standards::verifiers::summary).unwrap_or_default();
    if !rules.is_empty() {
        parts.push(format!("HDP rules this change may break (a possible violation is a match to read, not a verdict):\n{rules}"));
    }
    Some(format!(
        "\n\n[Estándares de CodeFlow] After your last turn CodeFlow checked the change:\n{}\nFix it if it is part of what was asked (or say why not); never weaken a test or a check to pass.",
        parts.join("\n")
    ))
}
