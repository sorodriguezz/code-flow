//! The verification engine: the trusted supervisor of a change. It freezes the exact candidate,
//! runs the checks a person approved on a disposable copy, and derives the verdict from exit codes
//! and digests. Nothing here asks a model, and nothing the candidate or an agent says about itself
//! is taken as evidence. A port of HDP's `engineering/verification/engine.ts`, with the same policy
//! ids, gates and rules, so a repository gets the same verdict from either:
//!
//! | Policy | Gate | What |
//! |---|---|---|
//! | `G0-PROFILE` | G0 | the checks that run are the ones approved: approval exists and matches the file |
//! | `SCOPE-001` | G0 | changes stay in the repositories and paths the task may write |
//! | `TECH-DEPS` | G0 | every dependency the change adds was admitted ([`super::admission`]) |
//! | `TEST-004` | G0 | the protected acceptance files are exactly the ones fixed when the task opened |
//! | *profile ids* | G1–G5 | the profile's checks: exit code, legacy ratchet, boundary mutation |
//! | `ARCH-RULES` | G2 | no import breaks the repository's architecture rules ([`super::architecture`]) |
//! | `DONE-001` | G6 | every mandatory acceptance criterion has a passing check providing what it needs |
//!
//! A failed mandatory result fails the verification; one that could not be evaluated (a timeout,
//! a command that did not start) makes it `error`: nothing is verified, which is not the same as
//! failing. The verdict is bound to the candidate's digest ([`super::candidate::digest`]).

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::candidate::{self, Scratch};
use super::files::{self, Criterion, QualityCheck, QualityProfile};

pub const POLICY_VERSION: &str = "1";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub policy: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actual: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub acceptance: Vec<String>,
}

impl Finding {
    fn new(policy: &str, repository: Option<&str>, message: impl Into<String>) -> Self {
        Self { policy: policy.into(), repository: repository.map(str::to_string), message: message.into(), ..Default::default() }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyResult {
    pub policy: String,
    pub gate: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repository: Option<String>,
    /// `passed`, `failed`, `error`, `not-applicable`.
    pub status: String,
    pub mandatory: bool,
    pub provides: Vec<String>,
    pub findings: Vec<Finding>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub metrics: BTreeMap<String, f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The end of what the check printed, kept with the evidence.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// `os` (macOS sandbox), `process`, or empty for results that ran nothing.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub isolation: String,
}

impl PolicyResult {
    pub fn new(policy: &str, gate: &str, repository: Option<&str>, status: &str) -> Self {
        Self {
            policy: policy.into(),
            gate: gate.into(),
            repository: repository.map(str::to_string),
            status: status.into(),
            mandatory: true,
            provides: Vec::new(),
            findings: Vec::new(),
            metrics: BTreeMap::new(),
            reason: None,
            output: String::new(),
            duration_ms: 0,
            isolation: String::new(),
        }
    }

    fn with_findings(mut self, findings: Vec<Finding>) -> Self {
        self.findings = findings;
        self
    }

    fn not_applicable(policy: &str, gate: &str, repository: Option<&str>, reason: impl Into<String>) -> Self {
        let mut result = Self::new(policy, gate, repository, "not-applicable");
        result.reason = Some(reason.into());
        result
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CriterionResult {
    pub id: String,
    pub mandatory: bool,
    /// `verified`, `failed`, `unverifiable`.
    pub status: String,
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    /// `passed`, `failed` or `error`.
    pub status: String,
    pub risk: String,
    pub policy_version: String,
    /// Per repository id: the candidate's digest.
    pub candidates: BTreeMap<String, String>,
    pub results: Vec<PolicyResult>,
    pub criteria: Vec<CriterionResult>,
    pub started_at: String,
    pub finished_at: String,
}

/// What the engine needs to know about one repository of the task.
#[derive(Debug, Clone)]
pub struct RepositoryInput {
    pub id: String,
    pub project_id: String,
    pub root: PathBuf,
    /// The task may modify it.
    pub writable: bool,
    /// The task verifies it (runs its checks). A repository only read is held to scope alone.
    pub verified: bool,
    /// Globs changes must stay within; `None`: anywhere in a writable repository.
    pub allowed_paths: Option<Vec<String>>,
    /// The approved profile: its digest and the approved text. `None`: never approved.
    pub approved: Option<(String, String)>,
    /// The digest of the profile file as it is in the repository now.
    pub current_profile_digest: Option<String>,
    pub protected_globs: Vec<String>,
    /// `{ file: sha256 }` fixed when the task opened.
    pub oracle: BTreeMap<String, String>,
    /// The commit the task started from.
    pub baseline_commit: String,
}

pub struct Input {
    pub risk: String,
    pub acceptance: Vec<Criterion>,
    pub repositories: Vec<RepositoryInput>,
    /// Where the checks run. `None`: on this machine, under the macOS sandbox ([`execute`]). A team
    /// whose checks run isolated hands its container here, so HDP's checks run where its own do.
    pub runner: Option<Runner>,
}

/// Runs one check command in a folder: `(command, folder, environment, time limit)`.
pub type Runner = std::sync::Arc<
    dyn Fn(String, std::path::PathBuf, BTreeMap<String, String>, Duration) -> std::pin::Pin<Box<dyn std::future::Future<Output = Run> + Send>> + Send + Sync,
>;

/// Where the engine keeps the ratchet's baseline numbers, and the dependency gate it asks.
pub trait Support: Send + Sync {
    fn baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str) -> Option<f64>;
    fn set_baseline(&self, project_id: &str, commit: &str, check: &str, digest: &str, metric: f64);
    /// `TECH-DEPS` for a repository whose manifests changed: `None` when no manifest changed.
    fn dependencies(&self, repository: &RepositoryInput, changed: &[String], candidate: &Path) -> Option<PolicyResult>;
    /// The repository's architecture rules ([`super::architecture`]), judged on its files as they
    /// are: `ARCH-RULES` for the rules that fail a change, `ARCH-ADVISORY` for the ones that only
    /// report. Nothing for a repository without rules.
    fn architecture(&self, _repository: &RepositoryInput) -> Vec<PolicyResult> {
        Vec::new()
    }
}

pub async fn verify(input: &Input, support: &dyn Support) -> Report {
    let started_at = super::now();
    let mut results = Vec::new();
    let mut candidates = BTreeMap::new();
    for repository in &input.repositories {
        let (mut found, digest) = verify_repository(repository, input, support).await;
        results.append(&mut found);
        if let Some(digest) = digest {
            candidates.insert(repository.id.clone(), digest);
        }
    }
    let criteria = evaluate_criteria(&input.acceptance, &results);
    results.push(done_result(&criteria));
    Report {
        status: overall_status(&results).into(),
        risk: input.risk.clone(),
        policy_version: POLICY_VERSION.into(),
        candidates,
        results,
        criteria,
        started_at,
        finished_at: super::now(),
    }
}

async fn verify_repository(repository: &RepositoryInput, input: &Input, support: &dyn Support) -> (Vec<PolicyResult>, Option<String>) {
    let id = repository.id.as_str();
    let repo = Some(id);
    let mut results = Vec::new();
    let root = repository.root.as_path();

    let digest = match candidate::digest(root) {
        Ok(digest) => digest,
        Err(e) => {
            results.push(PolicyResult::new("G0-CANDIDATE", "G0", repo, "error").with_findings(vec![Finding::new("G0-CANDIDATE", repo, e.message)]));
            return (results, None);
        }
    };
    let changed = match candidate::changed_files(root, &repository.baseline_commit) {
        Ok(changed) => changed,
        Err(e) => {
            results.push(PolicyResult::new("G0-CANDIDATE", "G0", repo, "error").with_findings(vec![Finding::new("G0-CANDIDATE", repo, e.message)]));
            return (results, Some(digest));
        }
    };
    // HDP reports the profile first and the scope after it.
    let scope = scope_result(repository, &changed);
    if !repository.verified {
        results.push(scope);
        return (results, Some(digest));
    }

    // G0 — the checks that will run must be the ones a person approved.
    let Some((approved_digest, approved_text)) = &repository.approved else {
        results.push(PolicyResult::new("G0-PROFILE", "G0", repo, "error").with_findings(vec![Finding {
            action: Some(format!("a person approves the quality profile of {id} in CodeFlow (Ajustes › Herramientas de IA › HDP)")),
            ..Finding::new("G0-PROFILE", repo, "no approved quality profile: nothing can be verified")
        }]));
        results.push(scope);
        return (results, Some(digest));
    };
    if repository.current_profile_digest.as_deref() != Some(approved_digest.as_str()) {
        let message = if repository.current_profile_digest.is_some() {
            "the quality profile in the repository differs from the approved one"
        } else {
            "the approved quality profile was removed from the repository"
        };
        results.push(PolicyResult::new("G0-PROFILE", "G0", repo, "failed").with_findings(vec![Finding {
            action: Some("a person reviews the quality profile and approves it again in CodeFlow (Ajustes › Herramientas de IA › HDP)".into()),
            ..Finding::new("G0-PROFILE", repo, message)
        }]));
        results.push(scope);
        return (results, Some(digest));
    }
    let profile = match files::parse_profile(approved_text) {
        Ok(profile) => profile,
        Err(e) => {
            results.push(PolicyResult::new("G0-PROFILE", "G0", repo, "error").with_findings(vec![Finding::new("G0-PROFILE", repo, e.message)]));
            results.push(scope);
            return (results, Some(digest));
        }
    };
    results.push(PolicyResult::new("G0-PROFILE", "G0", repo, "passed"));
    results.push(scope);

    let work = match Scratch::new("hdp-verify") {
        Ok(work) => work,
        Err(e) => {
            results.push(PolicyResult::new("G0-CANDIDATE", "G0", repo, "error").with_findings(vec![Finding::new("G0-CANDIDATE", repo, e.message)]));
            return (results, Some(digest));
        }
    };
    let candidate_dir = work.path().join("candidate");
    let files = match candidate::materialize(root, &candidate_dir) {
        Ok(files) => files,
        Err(e) => {
            results.push(PolicyResult::new("G0-CANDIDATE", "G0", repo, "error").with_findings(vec![Finding::new("G0-CANDIDATE", repo, e.message)]));
            return (results, Some(digest));
        }
    };
    results.push(support.dependencies(repository, &changed, &candidate_dir).unwrap_or_else(|| {
        PolicyResult::not_applicable("TECH-DEPS", "G0", repo, "no dependency manifest or lockfile changed")
    }));
    results.push(protected_result(repository, &candidate_dir, &files));
    // A container installs its own: links to this machine's folders would point nowhere there.
    if input.runner.is_none() {
        candidate::link_environment(root, &candidate_dir, &profile.environment.link);
    }

    let context = Context { runner: input.runner.as_ref(), repository, profile: &profile, profile_digest: approved_digest, work: work.path(), candidate: &candidate_dir };
    for check in &profile.checks {
        if files::risk_rank(&input.risk) < files::risk_rank(&check.required_from) {
            let mut result = PolicyResult::not_applicable(
                &check.id,
                &check.gate,
                repo,
                format!("task risk is {}; the profile requires this check from {}", input.risk, check.required_from),
            );
            result.mandatory = check.mandatory();
            result.provides = check.provides.clone();
            results.push(result);
            continue;
        }
        let mut result = if check.is_mutation() { run_mutation(check, &context).await } else { run_command(check, &context, support).await };
        result.mandatory = check.mandatory();
        result.provides = check.provides.clone();
        results.push(result);
    }

    results.extend(support.architecture(repository));

    // The files changed while their checks ran: what was verified is not what is there now.
    if candidate::digest(root).ok().as_deref() != Some(digest.as_str()) {
        results.push(PolicyResult::new("G0-CANDIDATE", "G0", repo, "error").with_findings(vec![Finding {
            action: Some("verify again once nothing is editing the files".into()),
            ..Finding::new("G0-CANDIDATE", repo, "the files changed while they were being verified")
        }]));
    }
    (results, Some(digest))
}

struct Context<'a> {
    runner: Option<&'a Runner>,
    repository: &'a RepositoryInput,
    profile: &'a QualityProfile,
    profile_digest: &'a str,
    work: &'a Path,
    candidate: &'a Path,
}

impl Context<'_> {
    /// One check command, where this verification runs them — see [`Input::runner`].
    async fn exec(&self, command: &str, dir: &Path, env: &BTreeMap<String, String>, timeout: Duration) -> Run {
        match self.runner {
            Some(runner) => runner(command.to_string(), dir.to_path_buf(), env.clone(), timeout).await,
            None => execute(command, dir, env, timeout).await,
        }
    }
}

/// `SCOPE-001`: changes stay inside the repositories and paths the task may touch.
fn scope_result(repository: &RepositoryInput, changed: &[String]) -> PolicyResult {
    let repo = Some(repository.id.as_str());
    let mut findings = Vec::new();
    if !changed.is_empty() && !repository.writable {
        findings.push(Finding {
            actual: Some(changed.iter().take(10).cloned().collect::<Vec<_>>().join(", ")),
            ..Finding::new("SCOPE-001", repo, format!("repository is not in the task's write scope but {} file(s) changed", changed.len()))
        });
    } else if let Some(allowed) = &repository.allowed_paths {
        for file in changed.iter().filter(|f| !super::matches_any(f, allowed)) {
            findings.push(Finding {
                file: Some(file.clone()),
                expected: Some(allowed.join(", ")),
                ..Finding::new("SCOPE-001", repo, "file changed outside the allowed paths of the task")
            });
        }
    }
    let mut result = PolicyResult::new("SCOPE-001", "G0", repo, if findings.is_empty() { "passed" } else { "failed" }).with_findings(findings);
    result.metrics.insert("changedFiles".into(), changed.len() as f64);
    result
}

/// `TEST-004`: the acceptance oracle is exactly what was fixed when the task opened.
fn protected_result(repository: &RepositoryInput, candidate_dir: &Path, files: &[String]) -> PolicyResult {
    let repo = Some(repository.id.as_str());
    if repository.protected_globs.is_empty() {
        return PolicyResult::not_applicable("TEST-004", "G0", repo, "the task declares no protected paths for this repository");
    }
    let now = candidate::oracle(candidate_dir, files, &repository.protected_globs);
    let mut findings = Vec::new();
    for (file, hash) in &repository.oracle {
        match now.get(file) {
            Some(current) if current == hash => {}
            Some(_) => findings.push(("protected acceptance file was modified", file.clone())),
            None => findings.push(("protected acceptance file was deleted", file.clone())),
        }
    }
    for file in now.keys().filter(|f| !repository.oracle.contains_key(*f)) {
        findings.push(("file added under a protected path without approval", file.clone()));
    }
    let findings: Vec<Finding> = findings
        .into_iter()
        .map(|(message, file)| Finding {
            file: Some(file),
            action: Some("restore it; a protected file changes only when a person opens a task with the new oracle".into()),
            ..Finding::new("TEST-004", repo, message)
        })
        .collect();
    PolicyResult::new("TEST-004", "G0", repo, if findings.is_empty() { "passed" } else { "failed" }).with_findings(findings)
}

/// What running one command gave.
pub struct Run {
    pub exit: Option<i32>,
    pub output: String,
    pub timed_out: bool,
    pub start_failure: Option<String>,
    pub duration_ms: u64,
    pub isolation: &'static str,
}

impl Run {
    fn unavailable(&self) -> Option<String> {
        if let Some(failure) = &self.start_failure {
            return Some(format!("the check could not run: {failure}"));
        }
        if self.timed_out {
            return Some("the check timed out; it was not evaluated".into());
        }
        if self.exit.is_none() {
            return Some("the check was terminated before finishing".into());
        }
        None
    }
}

/// Runs `command` in `dir`: under the macOS sandbox where there is one (writes only in the copy and
/// the temporary folders, no network but this machine), with the profile's environment, the user's
/// secrets removed, and a time limit.
pub async fn execute(command: &str, dir: &Path, env: &BTreeMap<String, String>, timeout: Duration) -> Run {
    let started = Instant::now();
    let sandboxed = crate::tool_gateway::sandbox_available();
    let mut cmd = crate::tool_gateway::shell_command(command, dir, true);
    cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
    crate::ai::apply_command_path(&mut cmd);
    crate::proc::hide_console(&mut cmd);
    crate::proc::own_process_group(&mut cmd);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.env("CI", "1");
    let isolation = if sandboxed { "os" } else { "process" };
    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            return Run { exit: None, output: String::new(), timed_out: false, start_failure: Some(e.to_string()), duration_ms: 0, isolation };
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    const CEILING: usize = 256 * 1024;
    let out = tokio::spawn(async move {
        match stdout {
            Some(pipe) => crate::tool_gateway::read_tail(pipe, CEILING).await,
            None => Vec::new(),
        }
    });
    let err = tokio::spawn(async move {
        match stderr {
            Some(pipe) => crate::tool_gateway::read_tail(pipe, CEILING).await,
            None => Vec::new(),
        }
    });
    let (status, timed_out) = tokio::select! {
        status = child.wait() => (status.ok(), false),
        _ = tokio::time::sleep(timeout) => {
            crate::ai_runs::kill_tree(&mut child).await;
            (None, true)
        }
    };
    let mut output = String::from_utf8_lossy(&out.await.unwrap_or_default()).into_owned();
    let err = String::from_utf8_lossy(&err.await.unwrap_or_default()).into_owned();
    if !err.trim().is_empty() {
        if !output.is_empty() && !output.ends_with('\n') {
            output.push('\n');
        }
        output.push_str(&err);
    }
    Run {
        exit: status.and_then(|s| s.code()),
        output: crate::ai::strip_ansi(&output),
        timed_out,
        start_failure: None,
        duration_ms: started.elapsed().as_millis() as u64,
        isolation,
    }
}

async fn run_command(check: &QualityCheck, context: &Context<'_>, support: &dyn Support) -> PolicyResult {
    let repo = Some(context.repository.id.as_str());
    let command = check.command.clone().unwrap_or_default();
    let run = context.exec(&command, context.candidate, &context.profile.environment.env, Duration::from_secs(check.timeout_seconds)).await;
    let mut result = PolicyResult::new(&check.id, &check.gate, repo, "passed");
    result.output = tail(&run.output, 40);
    result.duration_ms = run.duration_ms;
    result.isolation = run.isolation.into();
    if let Some(reason) = run.unavailable() {
        result.status = "error".into();
        result.findings = vec![Finding::new(&check.id, repo, reason)];
        return result;
    }
    let Some(ratchet) = &check.ratchet else {
        if run.exit != Some(0) {
            result.status = "failed".into();
            result.findings = vec![Finding {
                actual: Some(tail(&run.output, 40)),
                ..Finding::new(&check.id, repo, format!("command exited with code {}", run.exit.unwrap_or(-1)))
            }];
        }
        return result;
    };
    // Legacy ratchet: pre-existing debt does not block; making it worse does.
    let Ok(pattern) = regex::Regex::new(&ratchet.pattern) else {
        result.status = "error".into();
        result.findings = vec![Finding::new(&check.id, repo, "invalid ratchet pattern")];
        return result;
    };
    let Some(candidate_metric) = metric_of(&pattern, &run.output) else {
        result.status = "error".into();
        result.findings = vec![Finding { actual: Some(tail(&run.output, 40)), ..Finding::new(&check.id, repo, "ratchet metric not found in the command output") }];
        return result;
    };
    let Some(baseline) = baseline_metric(check, &pattern, context, support).await else {
        result.status = "error".into();
        result.findings = vec![Finding::new(&check.id, repo, "ratchet metric could not be measured on the baseline")];
        return result;
    };
    result.metrics.insert("candidate".into(), candidate_metric);
    result.metrics.insert("baseline".into(), baseline);
    if candidate_metric > baseline {
        result.status = "failed".into();
        result.findings = vec![Finding {
            expected: Some(format!("<= {baseline}")),
            actual: Some(candidate_metric.to_string()),
            ..Finding::new(&check.id, repo, format!("the candidate increases the measured debt from {baseline} to {candidate_metric}"))
        }];
    }
    result
}

async fn baseline_metric(check: &QualityCheck, pattern: &regex::Regex, context: &Context<'_>, support: &dyn Support) -> Option<f64> {
    let repository = context.repository;
    if let Some(cached) = support.baseline(&repository.project_id, &repository.baseline_commit, &check.id, context.profile_digest) {
        return Some(cached);
    }
    let dir = context.work.join(format!("baseline-{}", check.id));
    candidate::export_commit(&repository.root, &repository.baseline_commit, &dir).ok()?;
    if context.runner.is_none() {
        candidate::link_environment(&repository.root, &dir, &context.profile.environment.link);
    }
    let run = context.exec(check.command.as_deref()?, &dir, &context.profile.environment.env, Duration::from_secs(check.timeout_seconds)).await;
    if run.unavailable().is_some() {
        return None;
    }
    let metric = metric_of(pattern, &run.output)?;
    support.set_baseline(&repository.project_id, &repository.baseline_commit, &check.id, context.profile_digest, metric);
    Some(metric)
}

fn metric_of(pattern: &regex::Regex, output: &str) -> Option<f64> {
    pattern.captures(output)?.get(1)?.as_str().trim().parse::<f64>().ok().filter(|n| n.is_finite())
}

async fn run_mutation(check: &QualityCheck, context: &Context<'_>) -> PolicyResult {
    let started = Instant::now();
    let repo = Some(context.repository.id.as_str());
    let test_command = check.test_command.clone().unwrap_or_default();
    let timeout = Duration::from_secs(check.timeout_seconds);
    let env = &context.profile.environment.env;
    let error = |message: String| {
        let mut result = PolicyResult::new(&check.id, &check.gate, repo, "error").with_findings(vec![Finding::new(&check.id, repo, message)]);
        result.duration_ms = started.elapsed().as_millis() as u64;
        result
    };
    // Tests must pass on the unmodified candidate, or a "killed" mutant means nothing.
    let clean = context.exec(&test_command, context.candidate, env, timeout).await;
    if let Some(reason) = clean.unavailable() {
        return error(reason);
    }
    if clean.exit != Some(0) {
        return error(format!("the test command fails without any mutation:\n{}", tail(&clean.output, 20)));
    }
    let files = candidate::list_files(&context.repository.root).unwrap_or_default();
    let mut mutants = Vec::new();
    for file in files.iter().filter(|f| super::matches_any(f, &check.targets)) {
        if let Ok(source) = std::fs::read_to_string(context.candidate.join(file)) {
            mutants.extend(find_mutants(file, &source));
        }
    }
    if mutants.is_empty() {
        return error(format!("no boundary operator found in {}: nothing to mutate", check.targets.join(", ")));
    }
    if mutants.len() > check.max_mutants {
        return error(format!("{} mutants exceed maxMutants ({}); narrow the targets or raise the limit", mutants.len(), check.max_mutants));
    }
    let mut survivors = Vec::new();
    for (index, mutant) in mutants.iter().enumerate() {
        let dir = context.work.join(format!("mutant-{}-{index}", check.id));
        if copy_tree(context.candidate, &dir).is_err() {
            return error("could not copy the candidate for a mutant".into());
        }
        let path = dir.join(&mutant.file);
        let Ok(source) = std::fs::read_to_string(&path) else { return error(format!("could not read {}", mutant.file)) };
        let _ = std::fs::write(&path, apply_mutant(&source, mutant));
        let run = context.exec(&test_command, &dir, env, timeout).await;
        let _ = std::fs::remove_dir_all(&dir);
        if let Some(failure) = run.start_failure {
            return error(format!("the check could not run: {failure}"));
        }
        // A mutant that makes the tests hang is detected: it counts as killed.
        if run.exit == Some(0) && !run.timed_out {
            survivors.push(Finding {
                file: Some(mutant.file.clone()),
                line: Some(mutant.line),
                expected: Some("a test fails".into()),
                actual: Some("all tests pass".into()),
                action: Some("add a test for the boundary this operator decides".into()),
                ..Finding::new(&check.id, repo, format!("tests still pass when `{}` becomes `{}`", mutant.original, mutant.replacement))
            });
        }
    }
    let total = mutants.len() as f64;
    let killed = total - survivors.len() as f64;
    let score = ((killed / total) * 1000.0).round() / 10.0;
    let mut result = PolicyResult::new(&check.id, &check.gate, repo, if score >= check.minimum_score { "passed" } else { "failed" }).with_findings(survivors);
    result.duration_ms = started.elapsed().as_millis() as u64;
    result.isolation = clean.isolation.into();
    result.metrics.insert("mutants".into(), total);
    result.metrics.insert("killed".into(), killed);
    result.metrics.insert("score".into(), score);
    result
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            let link = std::fs::read_link(entry.path())?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(link, target)?;
            #[cfg(windows)]
            std::os::windows::fs::symlink_dir(link, target)?;
        } else if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// One boundary-operator mutant: `<` ↔ `<=`, `>` ↔ `>=`, the mutations off-by-one and half-open
/// interval bugs are made of. As in HDP: C-like source, outside strings and comments, only where the
/// operator has whitespace on both sides — which leaves generics, arrows and tags alone.
#[derive(Debug, Clone, PartialEq)]
pub struct Mutant {
    pub file: String,
    pub line: usize,
    pub original: &'static str,
    pub replacement: &'static str,
    pub offset: usize,
}

pub fn find_mutants(file: &str, source: &str) -> Vec<Mutant> {
    let code = mask_non_code(source);
    let bytes = code.as_bytes();
    let mut out = Vec::new();
    let mut i = 1;
    while i + 1 < bytes.len() {
        let two = bytes.get(i..i + 2);
        let (op, len): (&'static str, usize) = match (bytes[i], two) {
            (b'<', Some(b"<=")) => ("<=", 2),
            (b'>', Some(b">=")) => (">=", 2),
            (b'<', _) => ("<", 1),
            (b'>', _) => (">", 1),
            _ => {
                i += 1;
                continue;
            }
        };
        let before = bytes[i - 1];
        let after = bytes.get(i + len).copied().unwrap_or(b'x');
        if before.is_ascii_whitespace() && after.is_ascii_whitespace() {
            let replacement = match op {
                "<" => "<=",
                "<=" => "<",
                ">" => ">=",
                _ => ">",
            };
            out.push(Mutant { file: file.into(), line: code[..i].matches('\n').count() + 1, original: op, replacement, offset: i });
        }
        i += len;
    }
    out
}

pub fn apply_mutant(source: &str, mutant: &Mutant) -> String {
    format!("{}{}{}", &source[..mutant.offset], mutant.replacement, &source[mutant.offset + mutant.original.len()..])
}

/// `source` with strings and comments blanked (same length, newlines kept), so an operator inside
/// them is never mutated.
fn mask_non_code(source: &str) -> String {
    let chars: Vec<char> = source.chars().collect();
    let mut out = String::with_capacity(source.len());
    let blank = |c: char| if c == '\n' { '\n' } else if c.is_ascii() { ' ' } else { c };
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '/' && next == Some('/') {
            while i < chars.len() && chars[i] != '\n' {
                out.push(blank(chars[i]));
                i += 1;
            }
        } else if c == '/' && next == Some('*') {
            out.push_str("  ");
            i += 2;
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                out.push(blank(chars[i]));
                i += 1;
            }
            if i < chars.len() {
                out.push_str("  ");
                i += 2;
            }
        } else if c == '"' || c == '\'' || c == '`' {
            out.push(c);
            i += 1;
            while i < chars.len() && chars[i] != c {
                if chars[i] == '\\' && i + 1 < chars.len() {
                    out.push(' ');
                    out.push(blank(chars[i + 1]));
                    i += 2;
                    continue;
                }
                out.push(blank(chars[i]));
                i += 1;
            }
            if i < chars.len() {
                out.push(c);
                i += 1;
            }
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

/// `DONE-001`'s input: whether each criterion has a passing check for every capability it needs.
/// With several repositories, a capability that passes in one and fails in another is not met.
pub fn evaluate_criteria(acceptance: &[Criterion], results: &[PolicyResult]) -> Vec<CriterionResult> {
    let provided = |statuses: &[&str]| -> HashSet<String> {
        results.iter().filter(|r| statuses.contains(&r.status.as_str())).flat_map(|r| r.provides.iter().cloned()).collect()
    };
    let passed = provided(&["passed"]);
    let failed = provided(&["failed"]);
    let unevaluated = provided(&["error", "skipped"]);
    acceptance
        .iter()
        .map(|criterion| {
            let broken: Vec<String> = criterion.verification.iter().filter(|c| failed.contains(*c)).cloned().collect();
            if !broken.is_empty() {
                return CriterionResult { id: criterion.id.clone(), mandatory: criterion.mandatory, status: "failed".into(), missing: broken };
            }
            let missing: Vec<String> = criterion.verification.iter().filter(|c| !passed.contains(*c) || unevaluated.contains(*c)).cloned().collect();
            CriterionResult {
                id: criterion.id.clone(),
                mandatory: criterion.mandatory,
                status: if missing.is_empty() { "verified" } else { "unverifiable" }.into(),
                missing,
            }
        })
        .collect()
}

fn done_result(criteria: &[CriterionResult]) -> PolicyResult {
    if criteria.is_empty() {
        return PolicyResult::not_applicable("DONE-001", "G6", None, "the task defines no acceptance criteria; only profile checks were evaluated");
    }
    let mandatory: Vec<&CriterionResult> = criteria.iter().filter(|c| c.mandatory).collect();
    let describe = |c: &CriterionResult, message: &str| Finding {
        acceptance: vec![c.id.clone()],
        ..Finding::new("DONE-001", None, format!("{}: {message} ({})", c.id, c.missing.join(", ")))
    };
    let mut findings: Vec<Finding> = mandatory.iter().filter(|c| c.status == "failed").map(|c| describe(c, "the checks that verify it failed")).collect();
    findings.extend(mandatory.iter().filter(|c| c.status == "unverifiable").map(|c| describe(c, "no applicable check provides the required verification")));
    let status = if mandatory.iter().any(|c| c.status == "failed") {
        "failed"
    } else if mandatory.iter().any(|c| c.status == "unverifiable") {
        "error"
    } else {
        "passed"
    };
    PolicyResult::new("DONE-001", "G6", None, status).with_findings(findings)
}

/// A failed mandatory result means failed; one that could not be evaluated means not verified.
pub fn overall_status(results: &[PolicyResult]) -> &'static str {
    let mandatory: Vec<&PolicyResult> = results.iter().filter(|r| r.mandatory).collect();
    if mandatory.iter().any(|r| r.status == "failed") {
        "failed"
    } else if mandatory.iter().any(|r| r.status == "error" || r.status == "skipped") {
        "error"
    } else {
        "passed"
    }
}

/// The last `lines` lines of `text`; with more above, the lines that name a failure come first.
pub fn tail(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.trim().lines().collect();
    if all.len() <= lines {
        return all.join("\n");
    }
    let end = &all[all.len() - lines..];
    let shown: HashSet<&str> = end.iter().map(|l| l.trim()).collect();
    let named: Vec<&str> = all[..all.len() - lines]
        .iter()
        .map(|l| l.trim())
        .filter(|l| !shown.contains(l))
        .filter(|l| {
            let lower = l.to_ascii_lowercase();
            lower.starts_with("not ok") || lower.contains("fail") || lower.contains("error") || l.starts_with('✗') || l.starts_with('✕') || l.starts_with('×')
        })
        .collect();
    if named.is_empty() {
        return end.join("\n");
    }
    let mut out: Vec<String> = named.iter().take(20).map(|s| s.to_string()).collect();
    if named.len() > 20 {
        out.push(format!("… and {} more failure(s)", named.len() - 20));
    }
    out.push("…".into());
    out.extend(end.iter().map(|s| s.to_string()));
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::candidate::tests::repo;
    use std::sync::Mutex;

    #[derive(Default)]
    struct Memory {
        baselines: Mutex<BTreeMap<String, f64>>,
    }

    impl Support for Memory {
        fn baseline(&self, p: &str, c: &str, k: &str, d: &str) -> Option<f64> {
            self.baselines.lock().unwrap().get(&format!("{p}{c}{k}{d}")).copied()
        }
        fn set_baseline(&self, p: &str, c: &str, k: &str, d: &str, m: f64) {
            self.baselines.lock().unwrap().insert(format!("{p}{c}{k}{d}"), m);
        }
        fn dependencies(&self, _: &RepositoryInput, _: &[String], _: &Path) -> Option<PolicyResult> {
            None
        }
    }

    const PROFILE: &str = "apiVersion: hdp.io/v1\nkind: QualityProfile\nchecks:\n  - id: unit\n    command: sh check.sh\n    provides: [unit]\n  - id: debt\n    gate: G2\n    command: grep -c TODO src/a.txt || true\n    ratchet:\n      pattern: '(\\d+)'\n";

    fn input(root: &Path, approved: bool, risk: &str) -> Input {
        let digest = crate::harness::sha256(PROFILE.as_bytes());
        let base = candidate::head(root).unwrap();
        let files = candidate::list_files(root).unwrap();
        Input {
            risk: risk.into(),
            acceptance: vec![Criterion { id: "AC-1".into(), behavior: "works".into(), verification: vec!["unit".into()], mandatory: true }],
            runner: None,
            repositories: vec![RepositoryInput {
                id: "app".into(),
                project_id: "p".into(),
                root: root.to_path_buf(),
                writable: true,
                verified: true,
                allowed_paths: Some(vec!["src/**".into(), "check.sh".into()]),
                approved: approved.then(|| (digest.clone(), PROFILE.to_string())),
                current_profile_digest: Some(digest),
                protected_globs: vec!["tests/**".into()],
                oracle: candidate::oracle(root, &files, &["tests/**".into()]),
                baseline_commit: base,
            }],
        }
    }

    fn result<'a>(report: &'a Report, policy: &str) -> &'a PolicyResult {
        report.results.iter().find(|r| r.policy == policy).unwrap_or_else(|| panic!("no {policy} in {:#?}", report.results))
    }

    fn fixture() -> Scratch {
        repo(&[
            (".harness/quality.yaml", PROFILE),
            ("check.sh", "test \"$(cat src/a.txt | head -1)\" != broken\n"),
            ("src/a.txt", "ok\nTODO one\n"),
            ("tests/accept.txt", "the oracle"),
        ])
    }

    #[tokio::test]
    async fn the_verdict_comes_from_exit_codes() {
        let dir = fixture();
        let root = dir.path();
        let support = Memory::default();
        let report = verify(&input(root, true, "low"), &support).await;
        assert_eq!(report.status, "passed", "{:#?}", report.results);
        assert_eq!(result(&report, "DONE-001").status, "passed");
        assert!(report.candidates.contains_key("app"));

        std::fs::write(root.join("src/a.txt"), "broken\n").unwrap();
        let report = verify(&input(root, true, "low"), &support).await;
        assert_eq!(report.status, "failed");
        assert_eq!(result(&report, "unit").status, "failed");
        assert_eq!(report.criteria[0].status, "failed");
    }

    #[tokio::test]
    async fn no_approval_means_nothing_is_verified() {
        let dir = fixture();
        let report = verify(&input(dir.path(), false, "low"), &Memory::default()).await;
        assert_eq!(report.status, "error");
        assert_eq!(result(&report, "G0-PROFILE").status, "error");
    }

    #[tokio::test]
    async fn an_edited_profile_is_not_the_approved_one() {
        let dir = fixture();
        let mut input = input(dir.path(), true, "low");
        input.repositories[0].current_profile_digest = Some("other".into());
        let report = verify(&input, &Memory::default()).await;
        assert_eq!(report.status, "failed");
        assert_eq!(result(&report, "G0-PROFILE").status, "failed");
    }

    #[tokio::test]
    async fn protected_files_and_scope_are_held() {
        let dir = fixture();
        let root = dir.path();
        let input = input(root, true, "low");
        std::fs::write(root.join("tests/accept.txt"), "weakened").unwrap();
        std::fs::write(root.join("tests/new.txt"), "extra").unwrap();
        std::fs::write(root.join("README.md"), "outside").unwrap();
        let report = verify(&input, &Memory::default()).await;
        assert_eq!(report.status, "failed");
        let protected = result(&report, "TEST-004");
        assert_eq!(protected.status, "failed");
        assert_eq!(protected.findings.len(), 2);
        let scope = result(&report, "SCOPE-001");
        assert!(scope.findings.iter().any(|f| f.file.as_deref() == Some("README.md")));
    }

    #[tokio::test]
    async fn the_ratchet_allows_old_debt_and_refuses_new() {
        let dir = fixture();
        let root = dir.path();
        let support = Memory::default();
        let report = verify(&input(root, true, "low"), &support).await;
        assert_eq!(result(&report, "debt").status, "passed");
        assert_eq!(result(&report, "debt").metrics["baseline"], 1.0);
        std::fs::write(root.join("src/a.txt"), "ok\nTODO one\nTODO two\n").unwrap();
        let report = verify(&input(root, true, "low"), &support).await;
        assert_eq!(result(&report, "debt").status, "failed");
    }

    #[test]
    fn mutants_skip_strings_comments_and_generics() {
        let source = "if (a < b) return x >= y; // a < b\nconst s = \"a < b\"; let v: Array<T> = [];\n";
        let found = find_mutants("f.ts", source);
        assert_eq!(found.iter().map(|m| (m.original, m.line)).collect::<Vec<_>>(), vec![("<", 1), (">=", 1)]);
        assert_eq!(apply_mutant(source, &found[0]).lines().next().unwrap(), "if (a <= b) return x >= y; // a < b");
    }

    #[test]
    fn criteria_need_every_capability_passing() {
        let mut unit = PolicyResult::new("unit", "G1", Some("a"), "passed");
        unit.provides = vec!["unit".into()];
        let mut boundary = PolicyResult::new("mut", "G4", Some("a"), "error");
        boundary.provides = vec!["boundary".into()];
        let acceptance = vec![
            Criterion { id: "A".into(), behavior: String::new(), verification: vec!["unit".into()], mandatory: true },
            Criterion { id: "B".into(), behavior: String::new(), verification: vec!["unit".into(), "boundary".into()], mandatory: true },
        ];
        let criteria = evaluate_criteria(&acceptance, &[unit, boundary]);
        assert_eq!(criteria[0].status, "verified");
        assert_eq!(criteria[1].status, "unverifiable");
        assert_eq!(criteria[1].missing, vec!["boundary"]);
        assert_eq!(done_result(&criteria).status, "error");
    }
}
