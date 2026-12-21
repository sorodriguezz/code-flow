//! The HDP laboratory: does engineering knowledge make a capable model write better software?
//!
//! The question is asked of models that already reason, program and use tools (Claude Haiku, Sonnet
//! and Opus through CodeFlow's own Claude integration). A 4B local model is kept for the cheap
//! regression of the retrieval mechanism (`hdp::engineering_abcd`): a negative result there says
//! nothing about whether knowledge helps a capable model.
//!
//! Plan (`PLAN`): Haiku A, B, E first; Sonnet and Opus A, E only once the corpus and the method are
//! validated (`CODEFLOW_HDP_LAB_VALIDATED=1`). The questions it answers are in `COMPARISONS`: what
//! knowledge adds to one model, and whether a cheaper model with it reaches the next one without.
//! Only tasks whose expected units exist in the catalog are run, and by default a pilot subset
//! (one task per domain plus a control) so the first run spends little; `_FULL=1` lifts that.
//!
//! What is held constant between arms of one model: the task, the starting files, the tools, the
//! permissions, the system prompt, the oracle. What varies: the text HDP adds to the message.
//! Every trial is a fresh session in a fresh directory.
//!
//! Corpus: `hdp_tasks/<id>/` (see `hdp_tasks/validate.mjs`). The oracle is a Node script that
//! reports each invariant on its own; a model never sees it (it is copied in after the run).
//! The run stops at a spending limit and resumes from its own JSONL, so a rerun costs nothing for
//! trials already measured.
//!
//! ```text
//! # no model, no quota: where retrieval stands for every task
//! cargo test --lib hdp_lab::retrieval_stage -- --nocapture
//! # live, cheap first: Haiku, arms A,B,E, dev tasks
//! CODEFLOW_HDP_LAB=1 CODEFLOW_HDP_LAB_MODELS=haiku CODEFLOW_HDP_LAB_ARMS=ABE \
//!   CODEFLOW_HDP_LAB_SPLIT=dev CODEFLOW_HDP_LAB_MAX_USD=1.5 CODEFLOW_HDP_LAB_OUT=/tmp/hdp-lab.jsonl \
//!   cargo test --lib hdp_lab::live_trials -- --ignored --nocapture
//! # the tables from the JSONL
//! CODEFLOW_HDP_LAB_OUT=/tmp/hdp-lab.jsonl cargo test --lib hdp_lab::report_from_jsonl -- --ignored --nocapture
//! ```

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::db::models::Project;
use crate::harness::candidate::Scratch;
use crate::standards::selection::{self, Detail};

const TASKS_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/src/evals/hdp_tasks");
const CHECK_DIR: &str = ".hdp-check";
const REFERENCE_DIR: &str = ".hdp";
const ORACLE_TIMEOUT: Duration = Duration::from_secs(60);
const ATTEMPT_TIMEOUT: Duration = Duration::from_secs(600);
const DEFAULT_MAX_USD: f64 = 1.5;
const DEFAULT_MAX_TRIALS: usize = 40;
const DEFAULT_MAX_TOKENS: u64 = 4_000_000;
const DEFAULT_CORRECTIONS: usize = 1;
const CANDIDATE_CAP: usize = 6000;
const STOP_AFTER_INFRA_ERRORS: usize = 2;
const LAB_ACCOUNT: &str = "hdp-lab";
const NORMATIVE_PILOT_KEY: &str = "CODEFLOW_HDP_LAB_NORMATIVE";
pub(super) const NORMATIVE_PILOT: [&str; 3] = ["order-event-delivery", "download-handler", "ledger-transfer"];
const LAB_WINDOW: crate::standards::active::Limits = crate::standards::active::Limits { window_tokens: 200_000, used_tokens: 0, reserve_tokens: 8_000 };

/// Arms each model tier runs by default: the full ladder on the cheap model, the extremes on the others.
const PLAN: &[(&str, &str)] = &[("haiku", "ABE"), ("sonnet", "AE"), ("opus", "AE"), ("codex", "AE"), ("local", "AE")];

/// The engine a model name runs on: `codex` or `codex:<model>` is the Codex CLI (a different vendor, so a
/// result there does not depend on Claude's habits); everything else is Claude Code. Returns the
/// provider id, the model the engine is asked for (empty: the CLI's own default) and the binary whose
/// version is recorded with every observation. `local` or `local:<model>` is CodeFlow's own agent
/// (`local_agent`) against a model server named by `CODEFLOW_EVAL_*` (see `evals::bench::settings_from_env`):
/// no binary, so no version; the model the server reports is recorded instead.
fn engine_of(model: &str) -> (&'static str, String, &'static str) {
    if let Some(rest) = model.strip_prefix("local") {
        return (crate::local_agent::PROVIDER_ID, rest.trim_start_matches(':').to_string(), "");
    }
    match model.strip_prefix("codex") {
        Some(rest) => ("codex", rest.trim_start_matches(':').to_string(), "codex"),
        None => ("claude", model.to_string(), "claude"),
    }
}
/// The comparisons the lab exists for: (label, model+arm on the left, model+arm it is set against).
const COMPARISONS: &[(&str, (&str, Arm), (&str, Arm))] = &[
    ("Haiku con HDP anterior vs Haiku sin HDP", ("haiku", Arm::B), ("haiku", Arm::A)),
    ("Haiku con HDP especializado vs Haiku sin HDP", ("haiku", Arm::E), ("haiku", Arm::A)),
    ("Haiku con HDP especializado vs Sonnet sin HDP", ("haiku", Arm::E), ("sonnet", Arm::A)),
    ("Sonnet con HDP especializado vs Sonnet sin HDP", ("sonnet", Arm::E), ("sonnet", Arm::A)),
    ("Sonnet con HDP especializado vs Opus sin HDP", ("sonnet", Arm::E), ("opus", Arm::A)),
    ("Opus con HDP especializado vs Opus sin HDP", ("opus", Arm::E), ("opus", Arm::A)),
    ("Codex con HDP especializado vs Codex sin HDP", ("codex", Arm::E), ("codex", Arm::A)),
    ("Haiku con HDP especializado vs Codex sin HDP", ("haiku", Arm::E), ("codex", Arm::A)),
];

const DECLARATIVE: &[&str] = &["Problema", "Aplica", "No aplica"];
const PROCEDURAL: &[&str] = &["Procedimiento", "Alternativas y compromisos", "Ejemplo correcto"];
const DIAGNOSTIC: &[&str] = &["Errores frecuentes", "Contraejemplo", "Casos límite"];
const VERIFIABLE: &[&str] = &["Invariantes", "Verificación"];

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

// ───────────────────────────── the corpus ─────────────────────────────

#[derive(Clone, Debug, Deserialize)]
struct Question {
    q: String,
    options: Vec<String>,
    answer: usize,
}

#[derive(Clone, Debug, Deserialize)]
pub(super) struct TaskSpec {
    id: String,
    domain: String,
    split: String,
    prompt: String,
    editable: Vec<String>,
    #[serde(default)]
    expected_units: Vec<String>,
    invariants: BTreeMap<String, String>,
    #[serde(default)]
    control: bool,
    #[serde(default)]
    naive_fails: Vec<String>,
    #[serde(default)]
    comprehension: Vec<Question>,
}

impl TaskSpec {
    fn dir(&self) -> PathBuf {
        Path::new(TASKS_DIR).join(&self.id)
    }
}

pub(super) fn load_tasks() -> Vec<TaskSpec> {
    let mut tasks: Vec<TaskSpec> = std::fs::read_dir(TASKS_DIR)
        .expect("the corpus folder")
        .flatten()
        .filter(|entry| entry.path().join("task.json").is_file())
        .map(|entry| {
            let text = std::fs::read_to_string(entry.path().join("task.json")).expect("task.json");
            serde_json::from_str::<TaskSpec>(&text).unwrap_or_else(|error| panic!("{}: {error}", entry.path().display()))
        })
        .collect();
    tasks.sort_by(|a, b| a.id.cmp(&b.id));
    tasks
}

/// A task is covered when every unit it expects exists in the catalog; one that expects a unit nobody
/// has written yet would hand arm E nothing and measure the missing knowledge, not the knowledge.
fn covered(task: &TaskSpec, catalog: &BTreeSet<String>) -> bool {
    task.expected_units.iter().all(|id| catalog.contains(id))
}

/// A first run that spends little: one task per domain (the first, by id, that is not a control) and
/// the first control, from what the filters left.
fn pilot(tasks: Vec<TaskSpec>) -> Vec<TaskSpec> {
    let mut domains = BTreeSet::new();
    let mut control = false;
    tasks
        .into_iter()
        .filter(|task| {
            if task.control {
                !std::mem::replace(&mut control, true)
            } else {
                domains.insert(task.domain.clone())
            }
        })
        .collect()
}

/// The tasks a run covers: `CODEFLOW_HDP_LAB_SPLIT` (dev | held-out; default dev), `_DOMAINS` and
/// `_TASKS` (comma lists), `_UNCOVERED=1` (also tasks whose expected unit is not written) and
/// `_FULL=1` (every match instead of the pilot subset; naming `_TASKS` also runs them all).
fn chosen_tasks() -> Vec<TaskSpec> {
    let split = env("CODEFLOW_HDP_LAB_SPLIT").unwrap_or_else(|| "dev".into());
    let list = |key: &str| env(key).map(|v| v.split(',').map(|s| s.trim().to_string()).collect::<Vec<_>>());
    let (domains, ids) = (list("CODEFLOW_HDP_LAB_DOMAINS"), list("CODEFLOW_HDP_LAB_TASKS"));
    let catalog: BTreeSet<String> = crate::standards::catalog().into_iter().map(|s| s.id).collect();
    let all_units = env("CODEFLOW_HDP_LAB_UNCOVERED").is_some();
    let matching: Vec<TaskSpec> = load_tasks()
        .into_iter()
        .filter(|t| t.split == split)
        .filter(|t| domains.as_ref().is_none_or(|d| d.contains(&t.domain)))
        .filter(|t| ids.as_ref().is_none_or(|i| i.contains(&t.id)))
        .filter(|t| all_units || covered(t, &catalog))
        .collect();
    if ids.is_some() || env("CODEFLOW_HDP_LAB_FULL").is_some() {
        matching
    } else {
        pilot(matching)
    }
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("create dir");
    for entry in std::fs::read_dir(from).into_iter().flatten().flatten() {
        let (source, target) = (entry.path(), to.join(entry.file_name()));
        if source.is_dir() {
            copy_tree(&source, &target);
        } else {
            std::fs::copy(&source, &target).expect("copy file");
        }
    }
}

fn git(root: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(root)
        .args(["-c", "user.name=hdp-lab", "-c", "user.email=lab@example.invalid", "-c", "commit.gpgsign=false"])
        .args(args)
        .output()
        .expect("git");
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// The task's starting files in a repository of its own, committed so the change can be measured.
/// A Rust task gets a `Cargo.toml` and a Node task a `package.json` when the starting files have
/// none: the stack the standards are chosen by is detected from them, and it is the same for every arm.
pub(super) fn materialize(task: &TaskSpec) -> Scratch {
    let root = crate::harness::candidate::tempfile_path(&task.id);
    copy_tree(&task.dir().join("initial"), &root);
    let rust = task.editable.iter().any(|f| f.ends_with(".rs"));
    if rust && !root.join("Cargo.toml").exists() {
        std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"hdp-fixture\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").expect("Cargo.toml");
    }
    if !rust && !root.join("package.json").exists() {
        std::fs::write(root.join("package.json"), r#"{"name":"hdp-fixture","type":"commonjs"}"#).expect("package.json");
    }
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-q", "-m", "initial"]);
    Scratch(root)
}

pub(super) fn project(root: &Path) -> Project {
    const NAME: &str = "hdp-fixture";
    serde_json::from_value(serde_json::json!({
        "id": NAME, "workspace_id": NAME, "name": NAME, "local_path": root,
        "color": "", "icon": "", "sort_order": 0, "created_at": ""
    }))
    .expect(NAME)
}

// ───────────────────────────── the oracle ─────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Verdict {
    invariants: BTreeMap<String, bool>,
    error: Option<String>,
    scope_ok: bool,
    changed_files: Vec<String>,
    diff_lines: u64,
}

impl Verdict {
    fn all_hold(&self) -> bool {
        self.error.is_none() && !self.invariants.is_empty() && self.invariants.values().all(|ok| *ok)
    }
    fn solved(&self) -> bool {
        self.all_hold() && self.scope_ok
    }
}

/// `git diff --numstat` of everything the model touched, excluding what the lab itself put there.
fn measure_change(root: &Path) -> (Vec<String>, u64) {
    git(root, &["add", "-A", "--", ".", &format!(":!{CHECK_DIR}"), &format!(":!{REFERENCE_DIR}")]);
    let mut files = Vec::new();
    let mut lines = 0;
    for row in git(root, &["diff", "--cached", "--numstat", "HEAD"]).lines() {
        let mut parts = row.split('\t');
        let (added, removed, path) = (parts.next().unwrap_or("0"), parts.next().unwrap_or("0"), parts.next().unwrap_or(""));
        lines += added.parse::<u64>().unwrap_or(0) + removed.parse::<u64>().unwrap_or(0);
        files.push(path.to_string());
    }
    (files, lines)
}

async fn judge(task: &TaskSpec, root: &Path) -> Verdict {
    let _ = std::fs::remove_dir_all(root.join(REFERENCE_DIR));
    let (changed_files, diff_lines) = measure_change(root);
    let scope_ok = changed_files.iter().all(|f| task.editable.contains(f));
    let check = root.join(CHECK_DIR);
    let _ = std::fs::create_dir_all(&check);
    let _ = std::fs::copy(Path::new(TASKS_DIR).join("_harness.cjs"), check.join("_harness.cjs"));
    let _ = std::fs::copy(task.dir().join("check.cjs"), check.join("check.cjs"));
    let run = tokio::process::Command::new("node")
        .arg(format!("{CHECK_DIR}/check.cjs"))
        .current_dir(root)
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(ORACLE_TIMEOUT, run).await;
    let _ = std::fs::remove_dir_all(&check);
    let mut verdict = Verdict { scope_ok, changed_files, diff_lines, ..Default::default() };
    match output {
        Ok(Ok(out)) => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            let last = stdout.trim().lines().last().unwrap_or("");
            match serde_json::from_str::<serde_json::Value>(last).ok().and_then(|v| v.get("invariants").cloned()) {
                Some(map) => verdict.invariants = serde_json::from_value(map).unwrap_or_default(),
                None => verdict.error = Some(format!("the oracle printed no result: {}", String::from_utf8_lossy(&out.stderr).chars().take(200).collect::<String>())),
            }
        }
        Ok(Err(error)) => verdict.error = Some(error.to_string()),
        Err(_) => verdict.error = Some("the oracle timed out".into()),
    }
    verdict
}

// ───────────────────────────── the arms ─────────────────────────────

/// A: nothing. B: the HDP before specialised units — its rules plus the full text of every general
/// standard that applies (what a model that pulled all of them would have read). C–E: specialised
/// units delivered by level. F: E, and the units related to the selected ones as files on demand.
/// O (oracle, diagnostic only): E's text for the units the corpus labels as expected, whatever
/// retrieval would have chosen. Against A and E it separates "the knowledge was not delivered" from
/// "it was delivered and not applied"; it never runs unless `CODEFLOW_HDP_LAB_ORACLE` is set.
///
/// N and V measure the normative core rather than the units. N: the normative profile a chat turn
/// is given (`standards::active`), one turn, no correction. V: N, and while HDP's own verification
/// of the candidate finds a violation of a MUST, up to `corrections` follow-ups naming it — the
/// feedback is the verifiers', never the oracle's. A against N is what delivering the rules adds;
/// N against V is what verifying and correcting adds. A, N and V share one final oracle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
enum Arm {
    A,
    B,
    C,
    D,
    E,
    F,
    O,
    N,
    V,
}

impl Arm {
    const ALL: [Arm; 9] = [Arm::A, Arm::B, Arm::C, Arm::D, Arm::E, Arm::F, Arm::O, Arm::N, Arm::V];
    fn letter(self) -> char {
        match self {
            Arm::A => 'A',
            Arm::B => 'B',
            Arm::C => 'C',
            Arm::D => 'D',
            Arm::E => 'E',
            Arm::F => 'F',
            Arm::O => 'O',
            Arm::N => 'N',
            Arm::V => 'V',
        }
    }
    fn label(self) -> &'static str {
        match self {
            Arm::A => "sin HDP",
            Arm::B => "HDP anterior",
            Arm::C => "especializado declarativo",
            Arm::D => "+ procedimental y diagnóstico",
            Arm::E => "+ verificación",
            Arm::F => "+ referencias bajo demanda",
            Arm::O => "oracle: unidades etiquetadas",
            Arm::N => "perfil normativo",
            Arm::V => "perfil normativo + verificación y corrección",
        }
    }
    fn specialised(self) -> bool {
        matches!(self, Arm::C | Arm::D | Arm::E | Arm::F)
    }
    fn normative(self) -> bool {
        matches!(self, Arm::N | Arm::V)
    }
    fn sections(self) -> Vec<&'static str> {
        let mut all: Vec<&'static str> = DECLARATIVE.to_vec();
        if matches!(self, Arm::N | Arm::V) {
            return Vec::new();
        }
        if self >= Arm::D {
            all.extend(PROCEDURAL);
            all.extend(DIAGNOSTIC);
        }
        if self >= Arm::E {
            all.extend(VERIFIABLE);
        }
        all
    }
}

/// The arms for one model: `CODEFLOW_HDP_LAB_ARMS` for every model when set, else its tier's row of [`PLAN`].
fn arms_for(model: &str, setting: Option<&str>) -> Vec<Arm> {
    let model = model.to_lowercase();
    let planned = PLAN.iter().find(|(tier, _)| model.contains(tier)).map_or("ABE", |(_, arms)| arms);
    let letters = setting.map_or_else(|| planned.to_string(), str::to_uppercase);
    Arm::ALL.into_iter().filter(|arm| letters.contains(arm.letter())).collect()
}

/// The comparison ladder is staged: only Haiku until the corpus and the method are validated.
fn stage_allows(model: &str, validated: bool) -> bool {
    validated || model.to_lowercase().contains("haiku")
}

#[derive(Default)]
struct Delivered {
    text: String,
    selected: Vec<String>,
    /// The units were chosen with the embedder (the production path). Arms C–F need it: signals alone
    /// would measure the old selector, not what CodeFlow delivers.
    semantic: bool,
    /// Files the model may read on demand (arm F), written under [`REFERENCE_DIR`].
    references: Vec<(String, String)>,
}

fn legacy_text(conn: &rusqlite::Connection, repo: &Project) -> String {
    let rules = crate::standards::CORE_RULES
        .lines()
        .filter(|line| !line.starts_with("6. "))
        .map(|line| if line.starts_with("4. ") { "4. Before writing a kind of code, apply the standards below." } else { line })
        .collect::<Vec<_>>()
        .join("\n");
    let mut out = format!("\n\n[HDP — engineering standards]\nFollow these as implementation rules whenever you write code here.\nCore rules:\n{rules}\n\nStandards:\n");
    for standard in crate::standards::for_repository(conn, repo).into_iter().filter(|s| s.unit.is_none()) {
        out.push_str(&format!("\n[{}] {}\n{}\n", standard.id, standard.title, standard.body));
    }
    out
}

async fn deliver(arm: Arm, conn: &rusqlite::Connection, repo: &Project, root: &Path, task: &TaskSpec) -> Delivered {
    match arm {
        Arm::A => Delivered::default(),
        Arm::N | Arm::V => Delivered { text: normative_profile(repo, root, task), ..Default::default() },
        Arm::B => Delivered { text: legacy_text(conn, repo), ..Default::default() },
        Arm::O => {
            let standards = crate::standards::for_repository(conn, repo);
            let names = Arm::O.sections();
            let guidance = selection::labelled(&standards, &task.expected_units, Detail::Sections(&names));
            let text = if guidance.ids.is_empty() { String::new() } else { format!("{}{}", crate::standards::chat_brief(conn, Some(repo), &[], false), guidance.text) };
            Delivered { text, selected: guidance.ids, semantic: true, ..Default::default() }
        }
        Arm::C | Arm::D | Arm::E | Arm::F => {
            let standards = crate::standards::for_repository(conn, repo);
            let names = arm.sections();
            let path = root.join(&task.editable[0]);
            let semantic = selection::semantic_for(None, None, standards.clone(), task.prompt.clone()).await;
            let guidance = selection::select_scored(&standards, root, &task.prompt, Some(&path), Detail::Sections(&names), semantic.as_ref());
            let mut text = format!("{}{}", crate::standards::chat_brief(conn, Some(repo), &[], false), guidance.text);
            let mut references = Vec::new();
            if arm == Arm::F {
                let mut wanted = BTreeSet::new();
                for id in &guidance.ids {
                    for related in standards.iter().find(|s| &s.id == id).and_then(|s| s.unit.as_ref()).map(|u| u.related.clone()).unwrap_or_default() {
                        if !guidance.ids.contains(&related) {
                            wanted.insert(related);
                        }
                    }
                }
                for id in wanted {
                    if let Some(standard) = standards.iter().find(|s| s.id == id) {
                        references.push((format!("{id}.md"), format!("# {}\n\n{}", standard.title, standard.body)));
                    }
                }
                if !references.is_empty() {
                    let list = references.iter().map(|(file, _)| format!("{REFERENCE_DIR}/{file}")).collect::<Vec<_>>().join(", ");
                    text.push_str(&format!("\nMore references, read one only if you need it: {list}\n"));
                }
            }
            Delivered { text, selected: guidance.ids, references, semantic: guidance.semantic }
        }
    }
}

/// The profile a chat turn on this task would be given: the same compile, render and plan, with a
/// window that holds all of it.
fn normative_profile(repo: &Project, root: &Path, task: &TaskSpec) -> String {
    use crate::standards::active;
    let inputs = active::Inputs {
        workspace_id: repo.workspace_id.clone(),
        conversation_id: format!("hdp-lab-{}", uuid::Uuid::new_v4()),
        project: repo.clone(),
        root: root.to_path_buf(),
        standards: applicable_standards(root),
        turned_off: Vec::new(),
        exceptions: Vec::new(),
        architecture: String::new(),
        rejected: Vec::new(),
        strict: false,
        accepted_incomplete: None,
    };
    let turn = active::Turn { question: &task.prompt, active_path: task.editable.first().map(String::as_str), model: LAB_ACCOUNT, provider: LAB_ACCOUNT, account: LAB_ACCOUNT, resumed: None, writes: true };
    let mut profile = active::compile(&inputs, &turn);
    let planned = active::plan(&inputs, &turn, &mut profile, LAB_WINDOW);
    let text = planned.text.clone();
    active::abandon(planned.pending);
    text
}

fn applicable_standards(root: &Path) -> Vec<crate::standards::Standard> {
    let tags = crate::standards::stack_tags(root);
    crate::standards::catalog().into_iter().filter(|standard| crate::standards::applies_to(standard, &tags)).collect()
}

/// What HDP's verification says of the candidate in `root` against the commit the task started at:
/// the same verifiers a chat turn's change goes through, with no project checks (the task has none
/// but the oracle, which stays out of it).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Normative {
    conformant: bool,
    mandatory: usize,
    checked: usize,
    flagged: Vec<String>,
    findings: Vec<String>,
}

fn normative_check(root: &Path, task: &TaskSpec) -> Normative {
    use crate::standards::verifiers::{self, Candidate, Change, FindingKind, RuleState};
    let Some(base) = crate::harness::candidate::head(root) else { return Normative::default() };
    let Ok(tree) = crate::harness::candidate::digest(root) else { return Normative::default() };
    let standards = applicable_standards(root);
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: LAB_ACCOUNT, approved_profile_digest: "", profile_hash: "" };
    let inputs = verifiers::Inputs {
        standards: &standards,
        exceptions: &[],
        stack: crate::standards::stack_tags(root),
        packages: crate::standards::active::declared_packages(&standards, root, None),
        question: &task.prompt,
        report: None,
    };
    let report = verifiers::verify(&candidate, &inputs);
    let mandatory: Vec<&verifiers::RuleVerdict> = report.verdicts.iter().filter(|verdict| verdict.severity.mandatory()).collect();
    let checked = mandatory.iter().filter(|verdict| !matches!(verdict.state, RuleState::NotChecked | RuleState::NotAutomatable)).count();
    let mut flagged = Vec::new();
    let mut findings = Vec::new();
    for verdict in &mandatory {
        let violations: Vec<&verifiers::RuleFinding> = verdict
            .findings
            .iter()
            .filter(|finding| matches!(finding.kind, FindingKind::DemonstratedViolation | FindingKind::PossibleViolation) && finding.change != Change::Preexisting)
            .collect();
        if violations.is_empty() {
            continue;
        }
        flagged.push(verdict.rule.clone());
        for finding in violations {
            let place = match (&finding.file, finding.line) {
                (Some(file), Some(line)) => format!("{file}:{line}"),
                (Some(file), None) => file.clone(),
                _ => String::new(),
            };
            findings.push(format!("{} {}: {} — {place} {}", verdict.rule, verdict.severity.label(), verdict.statement, finding.excerpt.trim()));
        }
    }
    Normative { conformant: report.conformant(), mandatory: mandatory.len(), checked, flagged, findings }
}

/// The end-of-turn review a chat turn gets from `standards_review`, rebuilt without the app's
/// database: the layout findings and the checklists of the standards about the changed files —
/// and before them what the verifiers found, when they found something.
fn verification_message(root: &Path, found: &Normative) -> String {
    let mut out = Vec::new();
    if !found.findings.is_empty() {
        let list = found.findings.iter().map(|line| format!("- {line}")).collect::<Vec<_>>().join("\n");
        out.push(format!("CodeFlow's HDP verification ran on your change and found these obligations broken:\n{list}"));
    }
    let base = crate::harness::candidate::head(root).unwrap_or_default();
    let changed = crate::harness::candidate::changed_files(root, &base).unwrap_or_default();
    let layout = crate::standards::structure::findings(root);
    if !layout.is_empty() {
        out.push(format!("Layout — fix these, or say why the file belongs there:\n{}", layout.iter().map(|f| format!("- {} {}", f.file, f.message)).collect::<Vec<_>>().join("\n")));
    }
    let lists: Vec<String> = applicable_standards(root)
        .iter()
        .filter(|standard| crate::standards::about_files(standard, &changed))
        .filter_map(|standard| {
            let list = crate::standards::checklist(standard);
            (!list.is_empty()).then(|| format!("[{}] {}\n{list}", standard.id, standard.title))
        })
        .collect();
    if !lists.is_empty() {
        out.push(format!("Hold your diff against these checklists once:\n{}", lists.join("\n\n")));
    }
    out.push("Fix what breaks them in place, following the rule each line names, and change nothing else. If nothing does, leave the files as they are.".into());
    out.join("\n\n")
}

// ───────────────────────────── the trial ─────────────────────────────

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Attempt {
    input_tokens: i64,
    output_tokens: i64,
    cache_read_tokens: i64,
    cache_write_tokens: i64,
    cost_usd: Option<f64>,
    seconds: f64,
    model_reported: Option<String>,
    invariants: BTreeMap<String, bool>,
    error: Option<String>,
}

impl Attempt {
    fn total_tokens(&self) -> u64 {
        (self.input_tokens + self.output_tokens + self.cache_read_tokens + self.cache_write_tokens).max(0) as u64
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Observation {
    model: String,
    model_reported: Option<String>,
    cli_version: Option<String>,
    arm: Arm,
    task: String,
    domain: String,
    split: String,
    control: bool,
    repetition: usize,
    solved: bool,
    first_try: bool,
    corrections: usize,
    invariants: BTreeMap<String, bool>,
    naive_fails: Vec<String>,
    scope_ok: bool,
    changed_files: Vec<String>,
    diff_lines: u64,
    selected: Vec<String>,
    expected: Vec<String>,
    /// HDP's verification of the first and of the final candidate — for every arm, so delivering
    /// and verifying are measured with the same instrument.
    #[serde(default)]
    normative_first: Normative,
    #[serde(default)]
    normative: Normative,
    hdp_chars: usize,
    hdp_estimated_tokens: u64,
    /// What V's correction rounds added: the verification's findings, sent as text.
    #[serde(default)]
    hdp_feedback_tokens: u64,
    attempts: Vec<Attempt>,
    total_tokens: u64,
    cost_usd: Option<f64>,
    seconds: f64,
    infra_error: Option<String>,
    candidate: BTreeMap<String, String>,
    /// The account's plan windows as the CLI last reported them when the trial ended (five-hour and
    /// weekly, percent used). A subscription's cost is quota, not dollars: the difference between two
    /// trials' readings is what the second one used, to the CLI's own resolution.
    #[serde(default)]
    quota_after: Option<(f64, f64)>,
}

/// Where a correction round's message comes from. The units' arms are corrected with the oracle's
/// failing invariants, as they always were; V with HDP's own verification; N — and A when it is the
/// baseline of the normative pilot (`CODEFLOW_HDP_LAB_NORMATIVE`) — get one turn and nothing more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Feedback {
    Oracle,
    Verification,
    None,
}

impl Feedback {
    fn of(arm: Arm, normative_pilot: bool) -> Self {
        match arm {
            Arm::V => Feedback::Verification,
            Arm::N => Feedback::None,
            Arm::A if normative_pilot => Feedback::None,
            _ => Feedback::Oracle,
        }
    }
}

fn key_of(model: &str, arm: Arm, task: &str, repetition: usize) -> String {
    format!("{model}|{}|{task}|{repetition}", arm.letter())
}

fn correction_message(task: &TaskSpec, failing: &[&String]) -> String {
    let list = failing.iter().map(|name| format!("- {}", task.invariants.get(*name).map_or(name.as_str(), String::as_str))).collect::<Vec<_>>().join("\n");
    format!("The automated checks for this task ran against your change and these requirements do not hold:\n{list}\nFix the code in place. Do not change anything else.")
}

struct Limits {
    max_usd: f64,
    max_trials: usize,
    max_tokens: u64,
    corrections: usize,
}

impl Limits {
    fn from_env() -> Self {
        let number = |key: &str| env(key).and_then(|v| v.parse::<f64>().ok());
        Self {
            max_usd: number("CODEFLOW_HDP_LAB_MAX_USD").unwrap_or(DEFAULT_MAX_USD),
            max_trials: number("CODEFLOW_HDP_LAB_MAX_TRIALS").map_or(DEFAULT_MAX_TRIALS, |n| n as usize),
            max_tokens: number("CODEFLOW_HDP_LAB_MAX_TOKENS").map_or(DEFAULT_MAX_TOKENS, |n| n as u64),
            corrections: number("CODEFLOW_HDP_LAB_CORRECTIONS").map_or(DEFAULT_CORRECTIONS, |n| n as usize),
        }
    }
}

async fn engine_turn(tier: &str, root: &Path, message: &str, session: Option<&str>, tools: &[String]) -> Result<crate::ai::AiRun, String> {
    let (provider, model, _) = engine_of(tier);
    if provider == crate::local_agent::PROVIDER_ID {
        return local_turn(&model, root, message).await;
    }
    let engine = crate::ai::engine_for(provider);
    let cwd = root.to_string_lossy().to_string();
    let turn = crate::ai::ChatTurn {
        contexts: &[],
        message,
        session_id: session,
        allowed_tools: tools,
        cwd: &cwd,
        system_prompt: None,
        auto_approve_edits: true,
        stream_deltas: None,
        effort: None,
        attachments: &[],
        read_only: false,
        mcp_block: Vec::new(),
        app_mcp: Vec::new(),
        json_schema: None,
        extra_dirs: &[],
        text_only: false,
        asks_tool_permissions: false,
        full_access: false,
    };
    match tokio::time::timeout(ATTEMPT_TIMEOUT, crate::ai::chat_turn(&*engine, provider, &model, turn)).await {
        Ok(result) => result,
        Err(_) => Err("the attempt timed out".into()),
    }
}

/// One turn of CodeFlow's own agent on a local model: the same folder, the same message and the same
/// oracle as the CLI arms; write tools on, as `auto_approve_edits` gives the CLIs. It resumes no session,
/// so a correction round carries the task again (`engine_trial`). The server is the one
/// `CODEFLOW_EVAL=1` + `CODEFLOW_EVAL_BACKEND`/`_URL`/`_MODEL` name; no model is downloaded here.
async fn local_turn(model: &str, root: &Path, message: &str) -> Result<crate::ai::AiRun, String> {
    let mut settings = crate::evals::bench::settings_from_env().ok_or("local arm: set CODEFLOW_EVAL=1 and CODEFLOW_EVAL_BACKEND/_URL/_MODEL")?;
    if !model.is_empty() {
        match settings.backend {
            Some(crate::hybrid::local_llm::BackendKind::Ollama) => settings.model_ollama = Some(model.to_string()),
            Some(crate::hybrid::local_llm::BackendKind::Openai) => settings.model_openai = Some(model.to_string()),
            _ => settings.model_bundled = Some(model.to_string()),
        }
    }
    let cwd = root.to_string_lossy().to_string();
    let mut inv = crate::ai::AiInvocation::new(message, "");
    inv.cwd = Some(&cwd);
    inv.task = crate::ai::task::CHAT;
    inv.auto_approve_edits = true;
    inv.read_only = false;
    let mut cancel = None;
    match tokio::time::timeout(ATTEMPT_TIMEOUT, crate::local_agent::run_with(&settings, &inv, &None, &mut cancel)).await {
        Ok(result) => result,
        Err(_) => Err("the attempt timed out".into()),
    }
}

/// One trial: a fresh directory and session; the first message is the task (+ what the arm adds);
/// while the oracle says an invariant fails, up to `corrections` follow-ups name what fails.
async fn engine_trial(model: &str, cli_version: &Option<String>, task: &TaskSpec, arm: Arm, repetition: usize, limits: &Limits, tools: &[String]) -> Observation {
    let fixture = materialize(task);
    let root = &fixture.0;
    let repo = project(root);
    let conn = rusqlite::Connection::open_in_memory().expect("eval database");
    let delivered = deliver(arm, &conn, &repo, root, task).await;
    if !delivered.references.is_empty() {
        for (file, text) in &delivered.references {
            let target = root.join(REFERENCE_DIR).join(file);
            std::fs::create_dir_all(target.parent().expect("parent")).expect("reference dir");
            std::fs::write(target, text).expect("reference file");
        }
    }
    let hdp_tokens = crate::hybrid::budget::estimate_tokens(&delivered.text);
    let started = Instant::now();
    let mut attempts: Vec<Attempt> = Vec::new();
    let mut verdict = Verdict::default();
    let mut session: Option<String> = None;
    let mut previous_cost: Option<f64> = None;
    let mut infra_error = None;
    let mut message = format!("{}{}", task.prompt, delivered.text);
    let feedback = Feedback::of(arm, env(NORMATIVE_PILOT_KEY).is_some());
    let rounds = if feedback == Feedback::None { 0 } else { limits.corrections };
    let mut normative_rounds: Vec<Normative> = Vec::new();
    let mut hdp_feedback_tokens = 0;
    if arm.specialised() && !delivered.semantic {
        infra_error = Some("the embedder did not answer in time, so the units were chosen by signals alone".to_string());
    }
    for round in 0..=rounds {
        if infra_error.is_some() {
            break;
        }
        let turn_started = Instant::now();
        let resumed = session.is_some();
        match engine_turn(model, root, &message, session.as_deref(), tools).await {
            Ok(run) => {
                session = run.session_id.clone();
                verdict = judge(task, root).await;
                let usage = run.usage.clone().unwrap_or_default();
                let own_cost = turn_cost(usage.cost_usd, previous_cost, resumed);
                previous_cost = usage.cost_usd.or(previous_cost);
                attempts.push(Attempt {
                    input_tokens: usage.input_tokens,
                    output_tokens: usage.output_tokens,
                    cache_read_tokens: usage.cache_read_tokens,
                    cache_write_tokens: usage.cache_write_tokens,
                    cost_usd: own_cost,
                    seconds: turn_started.elapsed().as_secs_f64(),
                    model_reported: run.model.clone(),
                    invariants: verdict.invariants.clone(),
                    error: verdict.error.clone(),
                });
                let found = normative_check(root, task);
                let settled = match feedback {
                    Feedback::Oracle => verdict.solved(),
                    Feedback::Verification => round > 0 && found.flagged.is_empty(),
                    Feedback::None => true,
                };
                normative_rounds.push(found);
                if settled || round == rounds {
                    break;
                }
                let failing: Vec<&String> = task.invariants.keys().filter(|name| verdict.invariants.get(*name) != Some(&true)).collect();
                message = match (feedback, normative_rounds.last()) {
                    (Feedback::Verification, Some(found)) => {
                        let text = verification_message(root, found);
                        hdp_feedback_tokens += crate::hybrid::budget::estimate_tokens(&text);
                        text
                    }
                    _ if failing.is_empty() => "The change touched files outside the ones the task names. Restore them and keep the fix inside the task's files.".to_string(),
                    _ => correction_message(task, &failing),
                };
                if session.is_none() {
                    // No session to remember the first message (the local arm): the task goes again
                    // with what the arm added to it, or the arms would differ in more than HDP's text.
                    message = format!("{}{}\n\nA previous attempt at this task left the files as they are now.\n\n{message}", task.prompt, delivered.text);
                }
                let _ = std::fs::remove_dir_all(root.join(CHECK_DIR));
                // The references stay available between rounds; the oracle removed them to judge.
                for (file, text) in &delivered.references {
                    let target = root.join(REFERENCE_DIR).join(file);
                    let _ = std::fs::create_dir_all(target.parent().expect("parent"));
                    let _ = std::fs::write(target, text);
                }
            }
            Err(error) => {
                infra_error = Some(crate::evals::corpus::clip(&error));
                break;
            }
        }
    }
    let mut candidate = BTreeMap::new();
    for file in &task.editable {
        if let Ok(text) = std::fs::read_to_string(root.join(file)) {
            candidate.insert(file.clone(), text.chars().take(CANDIDATE_CAP).collect());
        }
    }
    let total_tokens = attempts.iter().map(Attempt::total_tokens).sum();
    let cost: Option<f64> = attempts.iter().map(|a| a.cost_usd).try_fold(0.0, |sum, c| c.map(|c| sum + c));
    let first_try = attempts.first().is_some_and(|a| task.invariants.keys().all(|n| a.invariants.get(n) == Some(&true)));
    Observation {
        model: model.to_string(),
        model_reported: attempts.iter().find_map(|a| a.model_reported.clone()),
        cli_version: cli_version.clone(),
        arm,
        task: task.id.clone(),
        domain: task.domain.clone(),
        split: task.split.clone(),
        control: task.control,
        repetition,
        solved: infra_error.is_none() && verdict.solved(),
        first_try: infra_error.is_none() && first_try,
        corrections: attempts.len().saturating_sub(1),
        invariants: verdict.invariants.clone(),
        naive_fails: task.naive_fails.clone(),
        scope_ok: verdict.scope_ok,
        changed_files: verdict.changed_files.clone(),
        diff_lines: verdict.diff_lines,
        selected: delivered.selected,
        expected: task.expected_units.clone(),
        normative_first: normative_rounds.first().cloned().unwrap_or_default(),
        normative: normative_rounds.last().cloned().unwrap_or_default(),
        hdp_chars: delivered.text.chars().count(),
        hdp_estimated_tokens: hdp_tokens,
        hdp_feedback_tokens,
        attempts,
        total_tokens,
        cost_usd: cost,
        seconds: started.elapsed().as_secs_f64(),
        infra_error,
        candidate,
        quota_after: crate::claude::last_rate_limit("claude").map(|(limit, _)| (limit.five_hour_pct, limit.seven_day_pct)),
    }
}

/// Claude Code reports the cost of a resumed session as the running total of the whole session, so
/// a follow-up turn's own cost is the difference. Summing the reported figures counted the first
/// turn twice (found in the calibration run of 2026-12-08: the second figure was larger than its own
/// tokens could cost, and equal to the first plus them).
fn turn_cost(reported: Option<f64>, before: Option<f64>, resumed: bool) -> Option<f64> {
    match (reported, before, resumed) {
        (Some(now), Some(then), true) if now >= then => Some(now - then),
        _ => reported,
    }
}

/// The plan's own reading of how much of it is used, for each CLI the run spends on — read before and
/// after, next to the JSONL (`<out>.quota.jsonl`). The USD the lab counts are the CLI's theoretical
/// price (`total_cost_usd`); on a subscription what is really spent is this percentage, and only the
/// provider can say it. A provider that does not answer is recorded with its reason, never guessed.
async fn record_quota(out: &Path, moment: &str, models: &[String]) {
    use std::io::Write;
    let mut providers: BTreeSet<&str> = BTreeSet::new();
    for model in models {
        let (provider, _, binary) = engine_of(model);
        if !binary.is_empty() {
            providers.insert(provider);
        }
    }
    let path = PathBuf::from(format!("{}.quota.jsonl", out.display()));
    for provider in providers {
        let found = std::env::var_os("PATH")
            .map(|path| std::env::split_paths(&path).collect::<Vec<_>>())
            .unwrap_or_default()
            .into_iter()
            .chain(dirs::home_dir().map(|home| home.join(".local/bin")))
            .flat_map(|dir| [dir.join(provider), dir.join(format!("{provider}.exe")), dir.join(format!("{provider}.cmd"))])
            .find(|candidate| candidate.is_file());
        let Some(binary) = found else { continue };
        let quota = crate::ai_quota::fetch(crate::ai_quota::QuotaEngine { provider: provider.into(), account: None, binary }, crate::ai_quota::Trigger::Refresh).await;
        let line = serde_json::json!({ "moment": moment, "provider": provider, "quota": quota });
        eprintln!("quota {moment} {provider}: {}", serde_json::to_string(&quota.limits).unwrap_or_default());
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(file, "{line}");
        }
    }
}

fn read_jsonl(path: &Path) -> Vec<Observation> {
    std::fs::read_to_string(path).unwrap_or_default().lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
}

fn append_jsonl(path: &Path, observation: &Observation) {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).expect("open results");
    writeln!(file, "{}", serde_json::to_string(observation).expect("row")).expect("write results");
}

// ───────────────────────────── the numbers ─────────────────────────────

#[derive(Debug, Default, Clone)]
struct Row {
    model: String,
    arm: Option<Arm>,
    trials: usize,
    solved: usize,
    first_try: usize,
    invariants_held: f64,
    architectural: usize,
    corrections: f64,
    tokens: f64,
    tokens_per_solved: Option<f64>,
    hdp_tokens: f64,
    cost_per_solved: Option<f64>,
    seconds: f64,
    diff_lines: f64,
}

/// `architectural`: trials where an invariant that the obvious fix breaks (`naive_fails`) failed —
/// the decision the knowledge is about, apart from plain functional slips.
fn aggregate(observations: &[Observation]) -> Vec<Row> {
    let mut groups: BTreeMap<(String, Arm), Vec<&Observation>> = BTreeMap::new();
    for o in observations.iter().filter(|o| o.infra_error.is_none()) {
        groups.entry((o.model.clone(), o.arm)).or_default().push(o);
    }
    groups
        .into_iter()
        .map(|((model, arm), rows)| {
            let n = rows.len() as f64;
            let solved = rows.iter().filter(|o| o.solved).count();
            let tokens: u64 = rows.iter().map(|o| o.total_tokens).sum();
            let cost: Option<f64> = rows.iter().map(|o| o.cost_usd).try_fold(0.0, |s, c| c.map(|c| s + c));
            let held = rows
                .iter()
                .map(|o| if o.invariants.is_empty() { 0.0 } else { o.invariants.values().filter(|v| **v).count() as f64 / o.invariants.len() as f64 })
                .sum::<f64>();
            Row {
                model,
                arm: Some(arm),
                trials: rows.len(),
                solved,
                first_try: rows.iter().filter(|o| o.first_try).count(),
                invariants_held: held / n,
                architectural: rows.iter().filter(|o| o.naive_fails.iter().any(|name| o.invariants.get(name) != Some(&true))).count(),
                corrections: rows.iter().map(|o| o.corrections as f64).sum::<f64>() / n,
                tokens: tokens as f64 / n,
                tokens_per_solved: (solved > 0).then(|| tokens as f64 / solved as f64),
                hdp_tokens: rows.iter().map(|o| o.hdp_estimated_tokens as f64).sum::<f64>() / n,
                cost_per_solved: cost.filter(|_| solved > 0).map(|c| c / solved as f64),
                seconds: rows.iter().map(|o| o.seconds).sum::<f64>() / n,
                diff_lines: rows.iter().map(|o| o.diff_lines as f64).sum::<f64>() / n,
            }
        })
        .collect()
}

/// What a model on a given arm did, by task and repetition. `tier` matches the model name loosely
/// (`haiku` finds `claude-haiku-…`), so the plan works with aliases and with full ids alike.
fn index_of<'a>(observations: &'a [Observation], tier: &str, arm: Arm) -> BTreeMap<(String, usize), &'a Observation> {
    observations
        .iter()
        .filter(|o| o.model.to_lowercase().contains(tier) && o.arm == arm && o.infra_error.is_none())
        .map(|o| ((o.task.clone(), o.repetition), o))
        .collect()
}

#[derive(Debug, Default, PartialEq)]
struct Pairing {
    wins: usize,
    losses: usize,
    ties: usize,
    /// Tokens, corrections and architectural errors of each side over the pairs both have.
    tokens: (u64, u64),
    corrections: (usize, usize),
    architectural: (usize, usize),
    solved: (usize, usize),
}

/// `left` against `right` over the (task, repetition) pairs both completed: wins, losses and ties on
/// `solved`, plus the totals the questions ask about. Counts only — with this many tasks nothing here
/// is a test of significance.
fn compare(observations: &[Observation], left: (&str, Arm), right: (&str, Arm)) -> Pairing {
    let (l, r) = (index_of(observations, left.0, left.1), index_of(observations, right.0, right.1));
    let mut out = Pairing::default();
    for (key, a) in &l {
        let Some(b) = r.get(key) else { continue };
        match (a.solved, b.solved) {
            (true, false) => out.wins += 1,
            (false, true) => out.losses += 1,
            _ => out.ties += 1,
        }
        out.tokens = (out.tokens.0 + a.total_tokens, out.tokens.1 + b.total_tokens);
        out.corrections = (out.corrections.0 + a.corrections, out.corrections.1 + b.corrections);
        let broken = |o: &Observation| usize::from(o.naive_fails.iter().any(|name| o.invariants.get(name) != Some(&true)));
        out.architectural = (out.architectural.0 + broken(a), out.architectural.1 + broken(b));
        out.solved = (out.solved.0 + usize::from(a.solved), out.solved.1 + usize::from(b.solved));
    }
    out
}

/// Tokens per solved task, over the pairs compared: the cost of a correct result, failures included.
fn per_solved(tokens: u64, solved: usize) -> String {
    if solved == 0 {
        "—".into()
    } else {
        format!("{:.0}", tokens as f64 / solved as f64)
    }
}

/// Exact model versions seen per model name, with a warning when an alias resolved to more than one:
/// the arms of such a model were not run on the same model.
fn versions(observations: &[Observation]) -> String {
    let mut seen: BTreeMap<&str, BTreeSet<String>> = BTreeMap::new();
    for o in observations.iter().filter(|o| o.infra_error.is_none()) {
        seen.entry(o.model.as_str()).or_default().insert(format!("{} (CLI {})", o.model_reported.as_deref().unwrap_or("versión no informada"), o.cli_version.as_deref().unwrap_or("?")));
    }
    let mut out = String::from("Versiones exactas registradas:\n\n");
    for (model, reported) in &seen {
        out.push_str(&format!("- {model}: {}{}\n", reported.iter().cloned().collect::<Vec<_>>().join(", "), if reported.len() > 1 { " — ADVERTENCIA: más de una versión, las comparaciones de este modelo no son limpias" } else { "" }));
    }
    out
}

fn render(observations: &[Observation]) -> String {
    let rows = aggregate(observations);
    let mut out = String::from("| Modelo | Brazo | n | Resueltas | A la primera | Invariantes | Err. arquitectónicos | Correcciones | Tokens/intento | Tokens/resuelta | Tokens HDP | USD/resuelta | s | líneas |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    for r in &rows {
        let arm = r.arm.expect("arm");
        let opt = |v: Option<f64>, f: &dyn Fn(f64) -> String| v.map_or("—".to_string(), f);
        out.push_str(&format!(
            "| {} | {} {} | {} | {} | {} | {:.0}% | {} | {:.2} | {:.0} | {} | {:.0} | {} | {:.0} | {:.0} |\n",
            r.model, arm.letter(), arm.label(), r.trials, r.solved, r.first_try, r.invariants_held * 100.0, r.architectural, r.corrections, r.tokens,
            opt(r.tokens_per_solved, &|v| format!("{v:.0}")), r.hdp_tokens, opt(r.cost_per_solved, &|v| format!("{v:.3}")), r.seconds, r.diff_lines
        ));
    }
    out.push('\n');
    out.push_str(&versions(observations));
    out.push_str("\nComparaciones pareadas (misma tarea y repetición; victorias / derrotas / empates en «resuelta»; tokens por tarea resuelta, correcciones y errores arquitectónicos, izquierda → derecha)\n\n");
    for (label, left, right) in COMPARISONS {
        let p = compare(observations, *left, *right);
        if p.wins + p.losses + p.ties > 0 {
            out.push_str(&format!(
                "- {label}: {} / {} / {} · tokens/resuelta {} → {} · correcciones {} → {} · err. arquitectónicos {} → {}\n",
                p.wins, p.losses, p.ties, per_solved(p.tokens.0, p.solved.0), per_solved(p.tokens.1, p.solved.1), p.corrections.0, p.corrections.1, p.architectural.0, p.architectural.1
            ));
        }
    }
    out.push_str(&render_normative(observations));
    let skipped = observations.iter().filter(|o| o.infra_error.is_some()).count();
    if skipped > 0 {
        out.push_str(&format!("\n{skipped} intento(s) con error de infraestructura excluidos de las tablas.\n"));
    }
    out
}

/// The normative pilot's table: what each arm left behind according to the oracle and according to
/// HDP's verification, with the verification's false positives (it flags, the oracle holds every
/// invariant) and false negatives (it flags nothing, the oracle finds an invariant broken) — at the
/// level of the trial, since the oracle's invariants and the rules are not mapped one to one.
fn render_normative(observations: &[Observation]) -> String {
    let counted: Vec<&Observation> = observations.iter().filter(|o| o.infra_error.is_none() && o.normative.mandatory > 0).collect();
    if counted.is_empty() {
        return String::new();
    }
    let mut groups: BTreeMap<(String, Arm), Vec<&Observation>> = BTreeMap::new();
    for observation in counted {
        groups.entry((observation.model.clone(), observation.arm)).or_default().push(observation);
    }
    let mut out = String::from("\nNúcleo normativo (oráculo final común; verificación de HDP sobre el primer y el último candidato)\n\n| Modelo | Brazo | n | Resueltas | Conformes HDP | MUST violadas 1.º → final | Cobertura | FP | FN | Tokens nuevos | Tokens de caché | Tokens HDP | Correcciones | s | USD |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    for ((model, arm), rows) in groups {
        let n = rows.len();
        let all_hold = |o: &&Observation| !o.invariants.is_empty() && o.invariants.values().all(|held| *held);
        let flagged = |o: &&Observation| !o.normative.flagged.is_empty();
        let false_positive = rows.iter().filter(|o| flagged(o) && all_hold(o)).count();
        let false_negative = rows.iter().filter(|o| !flagged(o) && !all_hold(o)).count();
        let first: usize = rows.iter().map(|o| o.normative_first.flagged.len()).sum();
        let last: usize = rows.iter().map(|o| o.normative.flagged.len()).sum();
        let checked: usize = rows.iter().map(|o| o.normative.checked).sum();
        let mandatory: usize = rows.iter().map(|o| o.normative.mandatory).sum();
        let fresh: i64 = rows.iter().flat_map(|o| o.attempts.iter()).map(|a| a.input_tokens + a.output_tokens).sum();
        let cached: i64 = rows.iter().flat_map(|o| o.attempts.iter()).map(|a| a.cache_read_tokens + a.cache_write_tokens).sum();
        let hdp: u64 = rows.iter().map(|o| o.hdp_estimated_tokens + o.hdp_feedback_tokens).sum();
        let corrections: usize = rows.iter().map(|o| o.corrections).sum();
        let seconds: f64 = rows.iter().map(|o| o.seconds).sum();
        let cost: Option<f64> = rows.iter().map(|o| o.cost_usd).try_fold(0.0, |sum, c| c.map(|c| sum + c));
        out.push_str(&format!(
            "| {model} | {} {} | {n} | {} | {} | {first} → {last} | {checked}/{mandatory} | {false_positive} | {false_negative} | {fresh} | {cached} | {hdp} | {corrections} | {seconds:.0} | {} |\n",
            arm.letter(),
            arm.label(),
            rows.iter().filter(|o| o.solved).count(),
            rows.iter().filter(|o| o.normative.conformant).count(),
            cost.map_or("—".to_string(), |c| format!("{c:.3}")),
        ));
    }
    out
}

// ───────────────────────────── retrieval (no model) ─────────────────────────────

#[derive(Debug, Default, PartialEq)]
struct Retrieval {
    hits: usize,
    expected: usize,
    delivered: usize,
    false_positive_tasks: usize,
    controls: usize,
}

/// Which units the deterministic selector delivers for each task's own prompt, against `expected_units`.
fn retrieval_over(tasks: &[TaskSpec]) -> (Retrieval, Vec<String>) {
    let mut total = Retrieval::default();
    let mut lines = Vec::new();
    for task in tasks {
        let fixture = materialize(task);
        let root = &fixture.0;
        let conn = rusqlite::Connection::open_in_memory().expect("db");
        let standards = crate::standards::for_repository(&conn, &project(root));
        let path = root.join(&task.editable[0]);
        let guidance = selection::select_with(&standards, root, &task.prompt, Some(&path), Detail::Invariant);
        let hits = task.expected_units.iter().filter(|id| guidance.ids.contains(id)).count();
        total.hits += hits;
        total.expected += task.expected_units.len();
        total.delivered += guidance.ids.len();
        if task.control {
            total.controls += 1;
            total.false_positive_tasks += usize::from(!guidance.ids.is_empty());
        }
        lines.push(format!("{:<40} {:<12} {:<9} expected {:?} → selected {:?}", task.id, task.domain, task.split, task.expected_units, guidance.ids));
    }
    (total, lines)
}

const PROBES_FILE: &str = "retrieval_probes.json";

pub(super) struct Case {
    pub id: String,
    pub set: String,
    pub query: String,
    pub expected: Vec<String>,
    pub allowed: BTreeSet<String>,
    pub standards: Vec<crate::standards::Standard>,
    pub root: PathBuf,
    pub path: PathBuf,
    _fixture: std::sync::Arc<Scratch>,
}

#[derive(Deserialize)]
struct Probe {
    id: String,
    split: String,
    expected: Vec<String>,
    query: String,
}

#[derive(Deserialize)]
struct Probes {
    probes: Vec<Probe>,
}

/// Every retrieval case: each task's own prompt (sets `dev` and `held-out`, with the package gate of its
/// fixture) and each probe (sets `tune` and `frozen`, no repository, so no package gate).
pub(super) fn retrieval_cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for task in load_tasks() {
        let fixture = materialize(&task);
        let conn = rusqlite::Connection::open_in_memory().expect("db");
        let standards = crate::standards::for_repository(&conn, &project(&fixture.0));
        let path = fixture.0.join(&task.editable[0]);
        let allowed = selection::compatible_ids(&standards, &fixture.0, Some(&path));
        let (root, fixture) = (fixture.0.clone(), std::sync::Arc::new(fixture));
        cases.push(Case { id: task.id.clone(), set: task.split.clone(), query: task.prompt.clone(), expected: task.expected_units.clone(), allowed, standards, root, path, _fixture: fixture });
    }
    let text = std::fs::read_to_string(Path::new(TASKS_DIR).join(PROBES_FILE)).expect("retrieval probes");
    let probes: Probes = serde_json::from_str(&text).expect("probes json");
    let standards = crate::standards::catalog();
    let repository = crate::harness::candidate::Scratch::new("hdp-probes").expect("probe repository");
    std::fs::write(repository.path().join("Cargo.toml"), "[package]\nname = \"probe\"\nversion = \"0.1.0\"\n[dependencies]\ntokio = \"1\"\n").expect("Cargo.toml");
    std::fs::write(repository.path().join("Cargo.lock"), "[[package]]\nname = \"tokio\"\nversion = \"1.41.1\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n").expect("Cargo.lock");
    let (root, path) = (repository.path().to_path_buf(), repository.path().join("src/main.rs"));
    let allowed = selection::compatible_ids(&standards, &root, Some(&path));
    let fixture = std::sync::Arc::new(repository);
    for probe in probes.probes {
        cases.push(Case { id: probe.id, set: probe.split, query: probe.query, expected: probe.expected, allowed: allowed.clone(), standards: standards.clone(), root: root.clone(), path: path.clone(), _fixture: fixture.clone() });
    }
    cases
}

// ───────────────────────────── tests ─────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    fn observation(model: &str, arm: Arm, task: &str, solved: bool, tokens: u64, held: &[(&str, bool)], naive: &[&str]) -> Observation {
        Observation {
            model: model.into(), model_reported: None, cli_version: None, arm, task: task.into(), domain: "distributed".into(), split: "dev".into(),
            control: false, repetition: 0, solved, first_try: solved, corrections: usize::from(!solved), invariants: held.iter().map(|(k, v)| (k.to_string(), *v)).collect(),
            naive_fails: naive.iter().map(|s| s.to_string()).collect(), scope_ok: true, changed_files: vec![], diff_lines: 10, selected: vec![], expected: vec![],
            normative_first: Normative::default(), normative: Normative::default(),
            hdp_chars: 0, hdp_estimated_tokens: if arm == Arm::A { 0 } else { 900 }, hdp_feedback_tokens: 0, attempts: vec![], total_tokens: tokens, cost_usd: Some(tokens as f64 / 1e6),
            seconds: 5.0, infra_error: None, candidate: BTreeMap::new(), quota_after: None,
        }
    }

    #[test]
    fn the_numbers_count_what_they_claim() {
        let obs = vec![
            observation("haiku", Arm::A, "t1", false, 1000, &[("a", true), ("b", false)], &["b"]),
            observation("haiku", Arm::A, "t2", true, 2000, &[("a", true), ("b", true)], &["b"]),
            observation("haiku", Arm::E, "t1", true, 1500, &[("a", true), ("b", true)], &["b"]),
            observation("haiku", Arm::E, "t2", true, 2500, &[("a", true), ("b", true)], &["b"]),
        ];
        let rows = aggregate(&obs);
        let a = rows.iter().find(|r| r.arm == Some(Arm::A)).expect("A");
        assert_eq!((a.trials, a.solved, a.architectural), (2, 1, 1));
        assert_eq!(a.tokens_per_solved, Some(3000.0), "the failed task's tokens still count against the solved one");
        let e = rows.iter().find(|r| r.arm == Some(Arm::E)).expect("E");
        assert_eq!((e.solved, e.architectural, e.hdp_tokens as u64), (2, 0, 900));
        let p = compare(&obs, ("haiku", Arm::E), ("haiku", Arm::A));
        assert_eq!((p.wins, p.losses, p.ties, p.tokens, p.architectural), (1, 0, 1, (4000, 3000), (0, 1)));
        assert!(render(&obs).contains("Haiku con HDP especializado vs Haiku sin HDP: 1 / 0 / 1"));
        assert!(render(&obs).contains("E + verificación"));
    }

    #[test]
    fn the_plan_is_staged_and_crosses_models() {
        assert_eq!(arms_for("haiku", None), vec![Arm::A, Arm::B, Arm::E]);
        assert_eq!(arms_for("claude-sonnet-4", None), vec![Arm::A, Arm::E]);
        assert_eq!(arms_for("opus", Some("ab")), vec![Arm::A, Arm::B]);
        assert!(stage_allows("haiku", false) && !stage_allows("sonnet", false) && stage_allows("opus", true));
        assert_eq!(arms_for("codex:gpt-5-codex", None), vec![Arm::A, Arm::E]);
        assert!(!stage_allows("codex", false), "Codex waits for the Haiku pilot to validate the corpus and the method");
        assert_eq!(engine_of("codex"), ("codex", String::new(), "codex"));
        assert_eq!(engine_of("codex:gpt-5-codex"), ("codex", "gpt-5-codex".to_string(), "codex"));
        assert_eq!(engine_of("haiku"), ("claude", "haiku".to_string(), "claude"));
        assert_eq!(engine_of("local"), (crate::local_agent::PROVIDER_ID, String::new(), ""));
        assert_eq!(engine_of("local:qwen2.5-coder-7b"), (crate::local_agent::PROVIDER_ID, "qwen2.5-coder-7b".to_string(), ""));
        assert!(!stage_allows("local", false), "the local model waits for the Haiku pilot too");
        assert_eq!(arms_for("local", None), vec![Arm::A, Arm::E]);
        let obs = vec![
            observation("haiku", Arm::E, "t1", true, 1000, &[("a", true)], &[]),
            observation("sonnet", Arm::A, "t1", false, 3000, &[("a", false)], &["a"]),
        ];
        let p = compare(&obs, ("haiku", Arm::E), ("sonnet", Arm::A));
        assert_eq!((p.wins, p.losses, p.architectural), (1, 0, (0, 1)));
        assert!(render(&obs).contains("Haiku con HDP especializado vs Sonnet sin HDP"));
    }

    #[test]
    fn an_alias_that_resolved_to_two_versions_is_flagged() {
        let mut a = observation("haiku", Arm::A, "t1", true, 1, &[("a", true)], &[]);
        a.model_reported = Some("v1".into());
        let mut b = observation("haiku", Arm::E, "t1", true, 1, &[("a", true)], &[]);
        b.model_reported = Some("v2".into());
        assert!(versions(&[a.clone()]).contains("haiku: v1") && !versions(&[a.clone()]).contains("ADVERTENCIA"));
        assert!(versions(&[a, b]).contains("ADVERTENCIA"));
    }

    fn task(id: &str, domain: &str, control: bool) -> TaskSpec {
        TaskSpec { id: id.into(), domain: domain.into(), split: "dev".into(), prompt: String::new(), editable: vec![], expected_units: vec![], invariants: BTreeMap::new(), control, naive_fails: vec![], comprehension: vec![] }
    }

    #[test]
    fn the_pilot_takes_one_task_per_domain_and_one_control() {
        let tasks = vec![task("a", "db", false), task("b", "db", false), task("c", "db", true), task("d", "sec", false), task("e", "sec", true)];
        let ids: Vec<String> = pilot(tasks).into_iter().map(|t| t.id).collect();
        assert_eq!(ids, vec!["a", "c", "d"]);
    }

    #[test]
    fn a_task_whose_unit_is_not_written_is_not_covered() {
        let catalog: BTreeSet<String> = ["x".to_string()].into();
        let mut t = task("t", "db", false);
        assert!(covered(&t, &catalog));
        t.expected_units = vec!["x".into()];
        assert!(covered(&t, &catalog));
        t.expected_units.push("missing".into());
        assert!(!covered(&t, &catalog));
    }

    #[test]
    fn infrastructure_errors_are_not_counted_as_failures() {
        let mut broken = observation("haiku", Arm::A, "t1", false, 0, &[], &[]);
        broken.infra_error = Some("rate limit".into());
        assert!(aggregate(&[broken.clone()]).is_empty());
        assert!(render(&[broken]).contains("error de infraestructura"));
    }

    #[test]
    fn arms_nest_their_sections() {
        assert!(Arm::C.sections().iter().all(|s| Arm::D.sections().contains(s)));
        assert!(Arm::D.sections().iter().all(|s| Arm::E.sections().contains(s)));
        assert!(!Arm::D.sections().contains(&"Verificación") && Arm::E.sections().contains(&"Verificación"));
    }

    #[test]
    fn the_oracle_arm_hands_over_the_labelled_units_in_the_specialised_format_and_never_runs_by_default() {
        const LABELLED: &str = "sql-injection-dynamic-identifiers";
        let catalog = crate::standards::catalog();
        let names = Arm::O.sections();
        assert_eq!(names, Arm::E.sections(), "same sections as E: the only difference is who chose the units");
        let guidance = selection::labelled(&catalog, &[LABELLED.to_string(), "no-such-unit".to_string()], Detail::Sections(&names));
        assert_eq!(guidance.ids, vec![LABELLED.to_string()], "an unknown label is dropped, the known one is delivered without any gate");
        assert!(guidance.text.contains("Verificación") && guidance.text.contains(&format!("[{LABELLED}@")));
        assert!(selection::labelled(&catalog, &[], Detail::Sections(&names)).text.is_empty(), "a control has no labelled unit and gets nothing");
        for tier in ["haiku", "sonnet", "opus", "codex"] {
            assert!(!arms_for(tier, None).contains(&Arm::O), "{tier}: the oracle is not in any default plan");
        }
        assert_eq!(arms_for("haiku", Some("AEO")), vec![Arm::A, Arm::E, Arm::O]);
    }

    #[test]
    fn a_result_written_before_the_quota_reading_existed_still_reads() {
        let old = serde_json::to_value(observation("haiku", Arm::A, "t1", true, 1, &[], &[])).expect("json");
        let mut without = old.as_object().expect("object").clone();
        without.remove("quota_after");
        let parsed: Observation = serde_json::from_value(serde_json::Value::Object(without)).expect("an older line still parses");
        assert_eq!(parsed.quota_after, None);
    }

    #[test]
    fn a_resumed_turn_costs_the_difference_not_the_running_total() {
        assert_eq!(turn_cost(Some(0.0144), Some(0.0111), true).map(|c| (c * 1e4).round()), Some(33.0));
        assert_eq!(turn_cost(Some(0.0111), None, false), Some(0.0111));
        assert_eq!(turn_cost(Some(0.002), Some(0.01), true), Some(0.002), "a total that went down is a fresh session, taken as reported");
        assert_eq!(turn_cost(None, Some(0.01), true), None, "no report is not zero");
    }

    #[test]
    fn the_normative_pilot_delivers_the_chat_profile_and_corrects_only_from_verification() {
        assert_eq!(arms_for("haiku", Some("anv")), vec![Arm::A, Arm::N, Arm::V]);
        assert_eq!(Feedback::of(Arm::V, true), Feedback::Verification);
        assert_eq!(Feedback::of(Arm::N, false), Feedback::None);
        assert_eq!(Feedback::of(Arm::A, true), Feedback::None, "the baseline of the pilot is not corrected by the oracle");
        assert_eq!(Feedback::of(Arm::A, false), Feedback::Oracle, "the units' experiment keeps its corrections");
        let tasks = load_tasks();
        for id in NORMATIVE_PILOT {
            let task = tasks.iter().find(|task| task.id == id).unwrap_or_else(|| panic!("{id}"));
            let fixture = materialize(task);
            let profile = normative_profile(&project(&fixture.0), &fixture.0, task);
            assert!(profile.contains("MUST"), "{id}: {profile}");
            let found = Normative { findings: vec!["HDP-X-001 MUST: haz algo — src/a.cjs:3 x".into()], ..Default::default() };
            let editable = fixture.0.join(&task.editable[0]);
            let edited = format!("{}\n// edited\n", std::fs::read_to_string(&editable).unwrap());
            std::fs::write(&editable, edited).unwrap();
            let review = verification_message(&fixture.0, &found);
            assert!(review.contains("HDP-X-001") && review.contains("checklists"), "{id}: {review}");
            for invariant in task.invariants.values() {
                assert!(!review.contains(invariant.as_str()), "{id}: the verifiers' and the standards' words, never the oracle's");
            }
        }
    }

    /// HDP's verifiers against the oracle, with no model: every task's naive and reference versions
    /// as candidates. A flag on a version whose invariants all hold is a false positive; a version
    /// that breaks one with no flag is a false negative, at trial level.
    ///
    /// `cargo test --lib normative_verification_against_the_oracle -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn normative_verification_against_the_oracle() {
        let mut rows = Vec::new();
        let (mut false_positive, mut false_negative, mut caught, mut broken) = (0, 0, 0, 0);
        for task in load_tasks() {
            for version in ["naive", "solution"] {
                let fixture = materialize(&task);
                let root = &fixture.0;
                copy_tree(&task.dir().join(version), root);
                let found = normative_check(root, &task);
                let verdict = judge(&task, root).await;
                let holds = verdict.all_hold();
                let flagged = !found.flagged.is_empty();
                false_positive += usize::from(flagged && holds);
                false_negative += usize::from(!flagged && !holds);
                caught += usize::from(flagged && !holds);
                broken += usize::from(!holds);
                rows.push(format!("| {} | {version} | {} | {} | {}/{} |", task.id, if holds { "sí" } else { "no" }, if flagged { found.flagged.join(", ") } else { "—".into() }, found.checked, found.mandatory));
            }
        }
        println!("| Tarea | Versión | Oráculo: todo se cumple | MUST marcadas por HDP | Comprobadas/obligatorias |\n| --- | --- | --- | --- | --- |\n{}", rows.join("\n"));
        println!("\nversiones rotas {broken}: detectadas {caught}, falsos negativos {false_negative}; falsos positivos {false_positive}");
    }

    #[test]
    fn every_task_is_well_formed() {
        for task in load_tasks() {
            assert!(!task.editable.is_empty() && task.invariants.len() >= 3, "{}", task.id);
            assert!(task.dir().join("check.cjs").is_file(), "{}", task.id);
            for name in &task.naive_fails {
                assert!(task.invariants.contains_key(name), "{}: naive_fails names an unknown invariant", task.id);
            }
            for q in &task.comprehension {
                assert!(q.options.len() >= 3 && q.answer < q.options.len() && !q.q.is_empty(), "{}", task.id);
            }
        }
    }

    /// The retrieval stage: no model and no quota. Finding the right unit is not applying it, so this
    /// is reported apart; it only fails when an expected unit does not exist at all.
    #[test]
    fn retrieval_stage() {
        let tasks = load_tasks();
        let catalog: BTreeSet<String> = crate::standards::catalog().into_iter().map(|s| s.id).collect();
        let (total, lines) = retrieval_over(&tasks);
        for line in &lines {
            println!("{line}");
        }
        let precision = if total.delivered == 0 { 0.0 } else { total.hits as f64 / total.delivered as f64 };
        let recall = if total.expected == 0 { 1.0 } else { total.hits as f64 / total.expected as f64 };
        println!("\n[by signals alone, what runs with no embedder; the hybrid path is measured by hdp_retrieval::methods]\nrecall {:.0}% ({}/{})  precision {:.0}% ({}/{} delivered)  controls with a unit delivered: {}/{}", recall * 100.0, total.hits, total.expected, precision * 100.0, total.hits, total.delivered, total.false_positive_tasks, total.controls);
        let uncovered: Vec<String> = tasks.iter().filter(|t| !covered(t, &catalog)).map(|t| format!("{} → {:?}", t.id, t.expected_units.iter().filter(|id| !catalog.contains(*id)).collect::<Vec<_>>())).collect();
        println!("tasks without their unit written (the lab skips them): {uncovered:?}");
        assert!(tasks.iter().filter(|t| covered(t, &catalog)).count() >= 20, "too few covered tasks to compare anything");
    }

    #[test]
    #[ignore]
    fn retrieval_diagnosis_dev() {
        for task in load_tasks().into_iter().filter(|t| t.split == "dev") {
            let fixture = materialize(&task);
            let conn = rusqlite::Connection::open_in_memory().expect("db");
            let standards = crate::standards::for_repository(&conn, &project(&fixture.0));
            println!("== {} expects {:?}", task.id, task.expected_units);
            for fit in selection::fits(&standards, &task.prompt) {
                let expected = task.expected_units.contains(&fit.standard.id);
                if expected || (fit.applicable() && fit.score() > 0) {
                    println!("  {} {} applicable={} {:?}", if expected { "EXPECTED" } else { "extra   " }, fit.standard.id, fit.applicable(), fit.matched);
                }
            }
        }
    }

    #[test]
    #[ignore]
    fn report_from_jsonl() {
        let path = env("CODEFLOW_HDP_LAB_OUT").expect("CODEFLOW_HDP_LAB_OUT");
        println!("{}", render(&read_jsonl(Path::new(&path))));
    }

    /// Live trials against Claude Code or Codex. `CODEFLOW_HDP_LAB=1` turns it on.
    /// `_MODELS` (comma list: haiku, sonnet, opus, codex or codex:<model>; default haiku; the others need `_VALIDATED=1`),
    /// `_ARMS` (letters for every model; default the model's row of `PLAN`),
    /// `_SPLIT`/`_DOMAINS`/`_TASKS` (filters), `_RUNS` (repetitions, default 1), `_CORRECTIONS`
    /// (follow-ups after a failed check, default 1), `_TOOLS=node` (also allow `node`), and the
    /// limits `_MAX_USD` (1.5), `_MAX_TRIALS` (40), `_MAX_TOKENS`; `_OUT` the JSONL (resumes from it).
    #[tokio::test]
    #[ignore]
    async fn live_trials() {
        let _stop = crate::localai::embedder::StopOnDrop;
        if env("CODEFLOW_HDP_LAB").is_none() {
            return;
        }
        assert!(crate::evals::fixtures::node_available(), "Node is required for the oracle");
        let models: Vec<String> = env("CODEFLOW_HDP_LAB_MODELS").unwrap_or_else(|| "haiku".into()).split(',').map(|m| m.trim().to_string()).collect();
        let arms_setting = env("CODEFLOW_HDP_LAB_ARMS");
        let validated = env("CODEFLOW_HDP_LAB_VALIDATED").is_some();
        let oracle_allowed = env("CODEFLOW_HDP_LAB_ORACLE").is_some();
        let asks_oracle = arms_setting.as_deref().is_some_and(|arms| arms.to_uppercase().contains(Arm::O.letter()));
        assert!(!asks_oracle || oracle_allowed, "arm O is a diagnostic: set CODEFLOW_HDP_LAB_ORACLE=1 to run it");
        for model in &models {
            assert!(stage_allows(model, validated), "{model}: start with Haiku; set CODEFLOW_HDP_LAB_VALIDATED=1 once its results validate the corpus and the method");
        }
        let runs = env("CODEFLOW_HDP_LAB_RUNS").and_then(|v| v.parse::<usize>().ok()).unwrap_or(1);
        let out = PathBuf::from(env("CODEFLOW_HDP_LAB_OUT").unwrap_or_else(|| std::env::temp_dir().join("hdp-lab.jsonl").to_string_lossy().into_owned()));
        let tools: Vec<String> = if env("CODEFLOW_HDP_LAB_TOOLS").as_deref() == Some("node") { vec!["Bash(node:*)".into()] } else { Vec::new() };
        let limits = Limits::from_env();
        let tasks = chosen_tasks();
        assert!(!tasks.is_empty());
        let done: BTreeSet<String> = read_jsonl(&out).iter().filter(|o| o.infra_error.is_none()).map(|o| key_of(&o.model, o.arm, &o.task, o.repetition)).collect();
        let mut spent = read_jsonl(&out).iter().filter_map(|o| o.cost_usd).sum::<f64>();
        let mut tokens: u64 = read_jsonl(&out).iter().map(|o| o.total_tokens).sum();
        let (mut trials, mut consecutive_errors) = (0usize, 0usize);
        let mut versions: BTreeMap<&str, Option<String>> = BTreeMap::new();
        for model in &models {
            let binary = engine_of(model).2;
            if !versions.contains_key(binary) {
                versions.insert(binary, crate::ai::engine_version(binary).await);
            }
        }
        eprintln!("{versions:?}; {} task(s) × {} model(s) × {runs}; limit {} USD / {} trials; results {}", tasks.len(), models.len(), limits.max_usd, limits.max_trials, out.display());
        // What the limit means: it is checked before each trial against the theoretical USD the CLIs
        // reported, so the run can pass it by at most one trial — `1 + corrections` turns, each capped
        // by `CODEFLOW_CLAUDE_TURN_BUDGET_USD` when it is set (Claude Code only; Codex reports no USD,
        // so only `_MAX_TRIALS` limits it). A trial lost to infrastructure is not counted as done and
        // runs again on the next launch: that is the only retry, and it is the person's to start.
        if let Some(turn) = std::env::var(crate::claude::TURN_BUDGET_ENV).ok().and_then(|v| v.parse::<f64>().ok()) {
            eprintln!("worst case: {:.2} USD (limit + one trial of {} turn(s) × {turn} USD)", limits.max_usd + (1 + limits.corrections) as f64 * turn, 1 + limits.corrections);
        }
        record_quota(&out, "before", &models).await;
        let first = tasks.first().expect("a task");
        let mut warm = false;
        for _ in 0..20 {
            let standards = crate::standards::catalog();
            if selection::semantic_for(None, None, standards, first.prompt.clone()).await.is_some() {
                warm = true;
                break;
            }
        }
        assert!(warm, "the local embedding model must be installed and answer: arms C-F deliver units chosen with it");
        'all: for model in &models {
            let arms = arms_for(model, arms_setting.as_deref());
            for repetition in 0..runs {
                for (number, task) in tasks.iter().enumerate() {
                    for position in 0..arms.len() {
                        let arm = arms[(position + repetition + number) % arms.len()];
                        if done.contains(&key_of(model, arm, &task.id, repetition)) {
                            continue;
                        }
                        if trials >= limits.max_trials || spent >= limits.max_usd || tokens >= limits.max_tokens {
                            eprintln!("limit reached: {trials} trials, {spent:.3} USD, {tokens} tokens — stopping");
                            break 'all;
                        }
                        let observation = engine_trial(model, &versions[engine_of(model).2], task, arm, repetition, &limits, &tools).await;
                        trials += 1;
                        spent += observation.cost_usd.unwrap_or(0.0);
                        tokens += observation.total_tokens;
                        eprintln!(
                            "{model} {} {:<38} solved={} first={} corrections={} tokens={} hdp≈{} {:.0}s{}",
                            arm.letter(), task.id, observation.solved, observation.first_try, observation.corrections, observation.total_tokens,
                            observation.hdp_estimated_tokens, observation.seconds, observation.infra_error.as_deref().map(|e| format!(" INFRA: {e}")).unwrap_or_default()
                        );
                        consecutive_errors = if observation.infra_error.is_some() { consecutive_errors + 1 } else { 0 };
                        append_jsonl(&out, &observation);
                        if consecutive_errors >= STOP_AFTER_INFRA_ERRORS {
                            eprintln!("{STOP_AFTER_INFRA_ERRORS} infrastructure errors in a row — stopping before spending more");
                            break 'all;
                        }
                    }
                }
            }
        }
        record_quota(&out, "after", &models).await;
        crate::localai::embedder::shutdown().await;
        println!("{}", render(&read_jsonl(&out)));
    }
}
