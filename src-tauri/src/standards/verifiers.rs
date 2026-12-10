use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

use super::applicability::{self, Applies, Evidence, Phase};
use super::exceptions::Exception;
use super::rules::{Coverage, Rule, Severity, VerifierKind, VerificationMode};
use super::Standard;
use crate::harness::verify::{PolicyResult, Report};

const CHECK_PREFIX: &str = "check:";
const POLICY_PREFIX: &str = "policy:";
const DIAGNOSTIC_PREFIX: &str = "diagnostic:";
const DELETED_TEST: &str = "structural:deleted-test";
const DELETED_TEST_NOTE: &str = "a test file is gone from the candidate: say which request removed its behaviour, or restore it";
const PASSED: &str = "passed";
const FAILED: &str = "failed";
const MAX_EXCERPT_CHARS: usize = 160;
const MAX_FINDINGS_PER_RULE: usize = 20;
const MAX_CACHED_SCANS: usize = 4096;
const MAX_CHANGE_BYTES: usize = 512 * 1024;
const RUST_FILES: &[&str] = &["*.rs"];
const TS_FILES: &[&str] = &["*.ts", "*.tsx", "*.mts", "*.cts"];
const SCRIPT_FILES: &[&str] = &["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.vue", "*.svelte"];
const CODE_FILES: &[&str] = &["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.py", "*.java", "*.kt", "*.cs", "*.go", "*.rs", "*.php", "*.rb", "*.vue", "*.svelte"];
const TEST_FILES: &[&str] = &["*.test.*", "*.spec.*", "*_test.*", "test_*.py", "**/tests/**", "**/test/**", "**/__tests__/**", "*Test.java", "*Tests.cs"];
const SQL_CONCATENATION: &str = r#"(?i)(["'][^"'\n]*\b(select|insert|update|delete)\b[^"'\n]*["']\s*\+|`[^`\n]*\b(select|insert|update|delete)\b[^`\n]*\$\{|\bf["'][^"'\n]*\b(select|insert|update|delete)\b[^"'\n]*\{|format!\s*\(\s*"[^"\n]*\b(select|insert|update|delete)\b[^"\n]*\{)"#;
const HARDCODED_SECRET: &str = r#"(?i)\b(password|passwd|secret|api[_-]?key|access[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*["'][^"'\s$<{]{8,}["']"#;
const HTML_INJECTION_SINK: &str = r#"dangerouslySetInnerHTML|\.innerHTML\s*=|\bv-html\b|\.outerHTML\s*="#;
const TLS_VERIFICATION_OFF: &str = r#"rejectUnauthorized\s*:\s*false|verify\s*=\s*False\b|danger_accept_invalid_certs\s*\(\s*true|NODE_TLS_REJECT_UNAUTHORIZED|InsecureSkipVerify\s*:\s*true"#;
const DYNAMIC_EVAL: &str = r#"\beval\s*\(|\bnew\s+Function\s*\("#;
const EMPTY_CATCH: &str = r#"catch\s*(\([^)]*\))?\s*\{\s*\}|except[^:\n]*:\s*pass\b"#;
const TS_ANY: &str = r#":\s*any\b|\bas\s+any\b|<any>|\bas\s+unknown\s+as\b"#;
const TS_SUPPRESSION: &str = r#"@ts-ignore|@ts-nocheck"#;
const RUST_BLOCKING_CALL: &str = r#"\bstd::fs::|\bstd::thread::sleep\b|\bthread::sleep\s*\(|\bstd::net::TcpStream\b|\.read_to_string\s*\(|\bFile::open\s*\("#;
const RUST_FN_SIGNATURE: &str = r#"^\s*(pub(\([^)]*\))?\s+)?(async\s+)?(unsafe\s+)?fn\s+\w+"#;
const RUST_ASYNC_FN: &str = r#"\basync\s+(unsafe\s+)?fn\b"#;
const SKIPPED_TEST: &str = r#"\b(it|test|describe)\.(skip|only)\s*\(|\bx(it|describe)\s*\(|#\[ignore\]|@Disabled\b|@Ignore\b|@pytest\.mark\.skip|\[Ignore\]"#;
const TRIVIAL_ASSERTION: &str = r#"expect\s*\(\s*true\s*\)\s*\.\s*toBe\s*\(\s*true\s*\)|assert!\s*\(\s*true\s*\)|\bassert\s+True\b|assertTrue\s*\(\s*true\s*\)|assert_eq!\s*\(\s*1\s*,\s*1\s*\)"#;
const POSSIBLE_NOTE: &str = "a syntactic match: it may be a violation, or an exception the rule allows; read the code";
const DIAGNOSTIC_NOTE: &str = "the project's own tool reported it";
const NOT_RUN_NOTE: &str = "the verifier this rule names did not run on this candidate";
const PARTIAL_NOTE: &str = "what ran found nothing, but it does not cover the whole rule";
const CONTEXTUAL_NOTE: &str = "only a reading of the change can say (standards_review, a person)";
const PREEXISTING_NOTE: &str = "already in the base commit: debt, not this change";
const OTHER_CANDIDATE_NOTE: &str = "the project's checks ran on other files than this candidate (they changed meanwhile): their results are not this candidate's evidence";
const UNCERTAIN_NOTE: &str = "whether this rule applies to the candidate could not be settled";
const CHECK_FAILED_NOTE: &str = "on this candidate (not compared with the base commit)";
const OUTSIDE_CHANGE_NOTE: &str = "the project's tool reported it in a file this change did not touch";
const UNATTRIBUTED_NOTE: &str = "the project's tool reported it without saying where: it may predate this change";
const DEPENDENT_NOTE: &str = "the project's tool reported it in a file this change did not touch but that uses a symbol it changed (CodeMap): it may come from this change";
const NO_MAP_NOTE: &str = "the code map of this repository was not built: the files that use what changed were not looked for, so a report in them is not attributed to this change";
const MAX_USAGES_PER_SYMBOL: usize = 50;
const MAX_DEPENDENTS: usize = 200;
const LINT_CAPABILITY: &str = "lint";
const MAX_SIGNAL_BYTES: usize = 16 * 1024;
const FILE_LINE_PATTERN: &str = r#"([A-Za-z0-9_@~./\\-]+\.[A-Za-z0-9]+)(?::|\()(\d+)"#;
const RUSTC_HEADER_PATTERN: &str = r#"^(warning|error)(\[[A-Za-z0-9]+\])?:"#;
const RUSTC_LOCATION_PATTERN: &str = r#"^\s*-->\s*(\S+?):(\d+)"#;
const ESLINT_POSITION_PATTERN: &str = r#"^\s+(\d+):(\d+)\s"#;
const ESLINT_HEADER_PATTERN: &str = r#"^\S+\.[A-Za-z0-9]+$"#;
const SQL_DETECTOR: &str = "structural:sql-concatenation";
const INTERPOLATION_PATTERN: &str = r#"\$\{([^}]*)\}"#;
const ALLOWLIST_LOOKUP_PATTERN: &str = r#"^\s*[A-Z][A-Z0-9_]*\s*(\[[^\]]*\]|\.[A-Za-z_]\w*)\s*$"#;
const QUOTED_CONCATENATION_PATTERN: &str = r#"["'`]\s*\+|\+\s*["'`]"#;

struct Detector {
    id: &'static str,
    files: &'static [&'static str],
    pattern: regex::Regex,
    #[cfg(test)]
    pattern_text: &'static str,
    skip_tests: bool,
}

fn detector(id: &'static str, files: &'static [&'static str], pattern: &'static str, skip_tests: bool) -> Detector {
    Detector {
        id,
        files,
        pattern: regex::Regex::new(pattern).expect("a detector pattern is a valid regex"),
        #[cfg(test)]
        pattern_text: pattern,
        skip_tests,
    }
}

/// A detector's pattern, files and whether it skips tests, by id — for the check before a write
/// (`standards::tools::CONTENT_CHECKS`), which must say exactly what this one says after the turn.
#[cfg(test)]
pub(crate) fn detector_spec(id: &str) -> Option<(&'static [&'static str], &'static str, bool)> {
    DETECTORS.iter().find(|detector| detector.id == id).map(|detector| (detector.files, detector.pattern_text, detector.skip_tests))
}

static DETECTORS: LazyLock<Vec<Detector>> = LazyLock::new(|| {
    vec![
        detector(SQL_DETECTOR, CODE_FILES, SQL_CONCATENATION, false),
        detector("structural:hardcoded-secret", CODE_FILES, HARDCODED_SECRET, false),
        detector("structural:html-injection-sink", SCRIPT_FILES, HTML_INJECTION_SINK, false),
        detector("structural:tls-verification-off", CODE_FILES, TLS_VERIFICATION_OFF, false),
        detector("structural:dynamic-eval", SCRIPT_FILES, DYNAMIC_EVAL, false),
        detector("structural:empty-catch", CODE_FILES, EMPTY_CATCH, false),
        detector("structural:ts-any", TS_FILES, TS_ANY, true),
        detector("structural:ts-suppression", TS_FILES, TS_SUPPRESSION, false),
        detector("structural:rust-blocking-in-async", RUST_FILES, RUST_BLOCKING_CALL, true),
        detector("structural:skipped-test", CODE_FILES, SKIPPED_TEST, false),
        detector("structural:trivial-assertion", CODE_FILES, TRIVIAL_ASSERTION, false),
    ]
});

static RUST_FN: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(RUST_FN_SIGNATURE).expect("valid regex"));
static FILE_LINE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(FILE_LINE_PATTERN).expect("valid regex"));
static RUSTC_HEADER: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(RUSTC_HEADER_PATTERN).expect("valid regex"));
static RUSTC_LOCATION: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(RUSTC_LOCATION_PATTERN).expect("valid regex"));
static ESLINT_POSITION: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(ESLINT_POSITION_PATTERN).expect("valid regex"));
static ESLINT_HEADER: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(ESLINT_HEADER_PATTERN).expect("valid regex"));
static RUST_ASYNC: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(RUST_ASYNC_FN).expect("valid regex"));
static INTERPOLATION: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(INTERPOLATION_PATTERN).expect("valid regex"));
static ALLOWLIST_LOOKUP: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(ALLOWLIST_LOOKUP_PATTERN).expect("valid regex"));
static QUOTED_CONCATENATION: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(QUOTED_CONCATENATION_PATTERN).expect("valid regex"));

/// A query line whose every interpolation looks a value up in a constant (`COLUMNS[sort]`,
/// `DIRECTIONS.asc`) and that concatenates nothing else: the allowlist HDP-SEC-001 and
/// HDP-SQLID-001 ask for, not the concatenation they forbid.
fn only_allowlisted_identifiers(line: &str) -> bool {
    let expressions: Vec<&str> = INTERPOLATION.captures_iter(line).filter_map(|found| found.get(1)).map(|found| found.as_str()).collect();
    let concatenates = QUOTED_CONCATENATION.is_match(line);
    !expressions.is_empty() && !concatenates && expressions.iter().all(|expression| ALLOWLIST_LOOKUP.is_match(expression))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RuleState {
    VerifiedPassed,
    VerifiedFailed,
    Partial,
    NotAutomatable,
    NotChecked,
    #[allow(dead_code)] // part of the verdict vocabulary the frontend renders; no verifier yields it yet
    NotApplicable,
    ValidException,
    #[allow(dead_code)] // part of the verdict vocabulary the frontend renders; no verifier yields it yet
    Stale,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FindingKind {
    PossibleViolation,
    DemonstratedViolation,
    Diagnostic,
    ValidException,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Change {
    New,
    Worsened,
    Preexisting,
    Fixed,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleFinding {
    pub verifier: String,
    pub kind: FindingKind,
    pub change: Change,
    pub file: Option<String>,
    pub line: Option<usize>,
    pub excerpt: String,
    pub fingerprint: String,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleVerdict {
    pub rule: String,
    pub severity: Severity,
    pub statement: String,
    pub state: RuleState,
    pub findings: Vec<RuleFinding>,
    pub ran: Vec<String>,
    pub not_run: Vec<String>,
    pub note: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationIdentity {
    pub repository_id: String,
    pub worktree_id: String,
    pub base_commit: String,
    pub candidate_digest: String,
    pub standards_profile_hash: String,
    pub verifier_config_hash: String,
    pub environment_fingerprint: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleReport {
    pub identity: VerificationIdentity,
    pub verdicts: Vec<RuleVerdict>,
    pub limitations: Vec<String>,
    /// The declarations the change modified, by the code map; empty without one.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub changed_symbols: Vec<String>,
    /// Files outside the change that use what it modified: a report in them is attributed to it,
    /// as possible. Empty without a code map (then `limitations` says so).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub dependents: Vec<String>,
    pub at: String,
}

impl RuleReport {
    pub fn failed_mandatory(&self) -> Vec<&RuleVerdict> {
        self.verdicts.iter().filter(|verdict| verdict.severity.mandatory() && verdict.state == RuleState::VerifiedFailed).collect()
    }

    #[cfg(test)]
    pub fn conformant(&self) -> bool {
        let mandatory: Vec<&RuleVerdict> = self.verdicts.iter().filter(|verdict| verdict.severity.mandatory()).collect();
        let settled = |verdict: &&RuleVerdict| matches!(verdict.state, RuleState::VerifiedPassed | RuleState::ValidException | RuleState::NotApplicable);
        !mandatory.is_empty() && mandatory.iter().all(settled)
    }

    #[cfg(test)]
    pub fn stale_for(&self, current_digest: Option<&str>) -> bool {
        current_digest != Some(self.identity.candidate_digest.as_str())
    }
}

const LOCKFILES: &[&str] = &["Cargo.lock", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "poetry.lock", "uv.lock", "Pipfile.lock", "go.sum", "composer.lock", "Gemfile.lock"];
const CONFIG_FILES: &[&str] = &["tsconfig.json", ".eslintrc", ".eslintrc.json", ".eslintrc.js", "eslint.config.js", "eslint.config.mjs", "clippy.toml", ".clippy.toml", "rustfmt.toml", "pyproject.toml", "setup.cfg"];

pub fn environment_fingerprint(root: &Path, candidate: &str) -> String {
    let mut parts = vec![std::env::consts::OS.to_string(), std::env::consts::ARCH.to_string()];
    let watched: Vec<&&str> = LOCKFILES.iter().chain(CONFIG_FILES).collect();
    for file in watched {
        let text = crate::harness::candidate::text_at(root, candidate, file);
        if let Some(text) = text {
            let digest = crate::harness::sha256(text.as_bytes());
            parts.push(format!("{file}={digest}"));
        }
    }
    let joined = parts.join("\n");
    crate::harness::sha256(joined.as_bytes())
}

pub fn verifier_config_hash(approved_profile_digest: &str) -> String {
    let contract = include_str!("unit-contract.json");
    let joined = format!("{contract}\n{approved_profile_digest}");
    crate::harness::sha256(joined.as_bytes())
}

#[derive(Clone, Debug, PartialEq)]
struct Hit {
    file: String,
    line: usize,
    excerpt: String,
}

static SCANS: LazyLock<Mutex<HashMap<(String, String), Vec<(usize, String)>>>> = LazyLock::new(Default::default);

fn applies_to_file(detector: &Detector, file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    let globs: Vec<String> = detector.files.iter().map(|glob| glob.to_string()).collect();
    let matched = crate::harness::matches_any(name, &globs) || crate::harness::matches_any(file, &globs);
    let test_globs: Vec<String> = TEST_FILES.iter().map(|glob| glob.to_string()).collect();
    let is_test = crate::harness::matches_any(file, &test_globs) || crate::harness::matches_any(name, &test_globs);
    matched && !(detector.skip_tests && is_test)
}

fn scan_text(detector: &Detector, text: &str) -> Vec<(usize, String)> {
    let digest = crate::harness::sha256(text.as_bytes());
    let key = (detector.id.to_string(), digest);
    let cached = SCANS.lock().ok().and_then(|scans| scans.get(&key).cloned());
    if let Some(cached) = cached {
        return cached;
    }
    let mut found = Vec::new();
    let mut in_async = false;
    let rust_context = detector.id == "structural:rust-blocking-in-async";
    let sql_context = detector.id == SQL_DETECTOR;
    for (index, line) in text.lines().enumerate() {
        if rust_context && RUST_FN.is_match(line) {
            in_async = RUST_ASYNC.is_match(line);
        }
        let candidate = detector.pattern.is_match(line) && !(sql_context && only_allowlisted_identifiers(line));
        let in_scope = !rust_context || in_async;
        if candidate && in_scope {
            let excerpt: String = line.trim().chars().take(MAX_EXCERPT_CHARS).collect();
            found.push((index + 1, excerpt));
        }
    }
    if let Ok(mut scans) = SCANS.lock() {
        if scans.len() >= MAX_CACHED_SCANS {
            scans.clear();
        }
        scans.insert(key, found.clone());
    }
    found
}

fn fingerprint(rule: &str, file: &str, excerpt: &str, occurrence: usize) -> String {
    let normalized: String = excerpt.split_whitespace().collect::<Vec<_>>().join(" ");
    let joined = format!("{rule}\u{1}{file}\u{1}{normalized}\u{1}{occurrence}");
    crate::harness::sha256(joined.as_bytes())
}

fn counted(hits: &[Hit]) -> BTreeMap<(String, String), Vec<&Hit>> {
    let mut groups: BTreeMap<(String, String), Vec<&Hit>> = BTreeMap::new();
    for hit in hits {
        let normalized: String = hit.excerpt.split_whitespace().collect::<Vec<_>>().join(" ");
        groups.entry((hit.file.clone(), normalized)).or_default().push(hit);
    }
    groups
}

fn ratchet(rule: &str, verifier: &str, now: &[Hit], before: &[Hit], kind: FindingKind) -> Vec<RuleFinding> {
    let now_groups = counted(now);
    let before_groups = counted(before);
    let mut findings = Vec::new();
    for ((file, normalized), hits) in &now_groups {
        let previous = before_groups.get(&(file.clone(), normalized.clone())).map_or(0, Vec::len);
        for (occurrence, hit) in hits.iter().enumerate() {
            let change = if occurrence < previous { Change::Preexisting } else if previous == 0 { Change::New } else { Change::Worsened };
            let note = if change == Change::Preexisting { PREEXISTING_NOTE.to_string() } else { POSSIBLE_NOTE.to_string() };
            findings.push(RuleFinding { verifier: verifier.to_string(), kind, change, file: Some(hit.file.clone()), line: Some(hit.line), excerpt: hit.excerpt.clone(), fingerprint: fingerprint(rule, file, normalized, occurrence), note });
        }
    }
    for ((file, normalized), hits) in &before_groups {
        let remaining = now_groups.get(&(file.clone(), normalized.clone())).map_or(0, Vec::len);
        for (occurrence, hit) in hits.iter().enumerate().skip(remaining) {
            findings.push(RuleFinding { verifier: verifier.to_string(), kind, change: Change::Fixed, file: Some(file.clone()), line: Some(hit.line), excerpt: hit.excerpt.clone(), fingerprint: fingerprint(rule, file, normalized, occurrence), note: String::new() });
        }
    }
    findings
}

pub struct Candidate<'a> {
    pub root: &'a Path,
    pub base: &'a str,
    pub tree: &'a str,
    pub repository_id: &'a str,
    pub approved_profile_digest: &'a str,
    pub profile_hash: &'a str,
}

pub struct Inputs<'a> {
    pub standards: &'a [Standard],
    pub exceptions: &'a [Exception],
    pub stack: BTreeSet<String>,
    pub packages: BTreeMap<String, Vec<Option<String>>>,
    pub question: &'a str,
    pub report: Option<&'a Report>,
}

struct Files {
    now: BTreeMap<String, String>,
    before: BTreeMap<String, String>,
    /// Files outside the change that use a symbol it changed, by the code map ([`dependents_of`]).
    dependents: BTreeSet<String>,
}

fn files_of(candidate: &Candidate) -> (Files, crate::harness::candidate::TreeChange) {
    let change = crate::harness::candidate::tree_change(candidate.root, candidate.base, candidate.tree, MAX_CHANGE_BYTES).unwrap_or_default();
    let renamed: BTreeMap<&str, &str> = change.renames.iter().map(|(old, new)| (new.as_str(), old.as_str())).collect();
    let mut now = BTreeMap::new();
    let mut before = BTreeMap::new();
    for file in &change.files {
        let text = crate::harness::candidate::text_at(candidate.root, candidate.tree, file);
        if let Some(text) = text {
            now.insert(file.clone(), text);
        }
        let old_name = renamed.get(file.as_str()).copied().unwrap_or(file.as_str());
        let old = crate::harness::candidate::text_at(candidate.root, candidate.base, old_name);
        if let Some(old) = old {
            before.insert(file.clone(), old);
        }
    }
    (Files { now, before, dependents: BTreeSet::new() }, change)
}

/// Lines of `now` (1-based) that `before` does not have: what the change wrote. A line moved
/// unchanged is not a change.
fn changed_lines(before: Option<&str>, now: &str) -> BTreeSet<u32> {
    let old: BTreeSet<&str> = before.map(|text| text.lines().map(str::trim).collect()).unwrap_or_default();
    now.lines().enumerate().filter(|(_, line)| !line.trim().is_empty() && !old.contains(line.trim())).map(|(index, _)| index as u32 + 1).collect()
}

/// The symbols the change modified — every declaration of the map whose lines hold a changed line —
/// and the files outside the change that use them. The map's own resolution (imports, packages)
/// decides what a use is; no other analyser is involved.
fn dependents_of(files: &Files, map: &crate::codemap::Snapshot) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut symbols = BTreeSet::new();
    let mut dependents = BTreeSet::new();
    for (file, text) in &files.now {
        let lines = changed_lines(files.before.get(file).map(String::as_str), text);
        if lines.is_empty() {
            continue;
        }
        let Some(outline) = map.outline(file) else { continue };
        for symbol in outline.symbols.iter().filter(|symbol| lines.range(symbol.start..=symbol.end).next().is_some()) {
            if !symbols.insert(symbol.name.clone()) {
                continue;
            }
            for usage in map.usages(&symbol.name, Some(file), MAX_USAGES_PER_SYMBOL).usages {
                if !files.now.contains_key(&usage.path) && dependents.len() < MAX_DEPENDENTS {
                    dependents.insert(usage.path);
                }
            }
        }
    }
    (symbols, dependents)
}

/// Whether a verifier's result may stand for a later verification of the same inputs. The rule
/// verdicts themselves are never kept: they are computed again on every verification, with the
/// exceptions in force then, from results that are either recomputed or reused under their key.
#[cfg(test)]
pub fn reuse(kind: VerifierKind) -> crate::harness::verify::Reuse {
    use crate::harness::verify::Reuse;
    match kind {
        // A function of the candidate's text: the scan is kept by the text's digest and detector.
        VerifierKind::Structural => Reuse::Pure,
        // They read only the verification report, whose checks are reused or not under their own key
        // (`harness::verify::reuse_of`).
        VerifierKind::Check | VerifierKind::Policy | VerifierKind::Diagnostic => Reuse::Pure,
        VerifierKind::Contextual => Reuse::Never("a reading of the change, by a model or a person: nothing to keep"),
    }
}

fn hits(detector: &Detector, files: &BTreeMap<String, String>) -> Vec<Hit> {
    let mut out = Vec::new();
    for (file, text) in files {
        if !applies_to_file(detector, file) {
            continue;
        }
        for (line, excerpt) in scan_text(detector, text) {
            out.push(Hit { file: file.clone(), line, excerpt });
        }
    }
    out
}

fn is_test_file(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    let globs: Vec<String> = TEST_FILES.iter().map(|glob| glob.to_string()).collect();
    crate::harness::matches_any(file, &globs) || crate::harness::matches_any(name, &globs)
}

fn deleted_tests(files: &Files) -> Vec<RuleFinding> {
    let gone = files.before.keys().filter(|file| !files.now.contains_key(*file) && is_test_file(file));
    gone.map(|file| RuleFinding {
        verifier: DELETED_TEST.to_string(),
        kind: FindingKind::PossibleViolation,
        change: Change::New,
        file: Some(file.clone()),
        line: None,
        excerpt: String::new(),
        fingerprint: fingerprint(DELETED_TEST, file, "", 0),
        note: DELETED_TEST_NOTE.to_string(),
    })
    .collect()
}

fn check_results<'a>(report: Option<&'a Report>, capability: &str) -> Vec<&'a PolicyResult> {
    report.map(|report| report.results.iter().filter(|result| result.provides.iter().any(|provided| provided == capability)).collect()).unwrap_or_default()
}

fn policy_result<'a>(report: Option<&'a Report>, policy: &str) -> Option<&'a PolicyResult> {
    report.and_then(|report| report.results.iter().find(|result| result.policy == policy))
}

struct Outcome {
    findings: Vec<RuleFinding>,
    ran: Vec<String>,
    not_run: Vec<String>,
    passed_demonstrating: usize,
    contextual: bool,
}

fn run_verifiers(rule: &Rule, files: &Files, report: Option<&Report>) -> Outcome {
    let mut outcome = Outcome { findings: Vec::new(), ran: Vec::new(), not_run: Vec::new(), passed_demonstrating: 0, contextual: false };
    for verifier_id in &rule.verification.verifiers {
        let Some(declared) = super::rules::verifier(verifier_id) else { continue };
        match declared.kind {
            VerifierKind::Check => {
                let capability = verifier_id.trim_start_matches(CHECK_PREFIX);
                let results = check_results(report, capability);
                let ran: Vec<&&PolicyResult> = results.iter().filter(|result| result.status == PASSED || result.status == FAILED).collect();
                if ran.is_empty() {
                    outcome.not_run.push(verifier_id.clone());
                    continue;
                }
                outcome.ran.push(verifier_id.clone());
                let failed: Vec<&&&PolicyResult> = ran.iter().filter(|result| result.status == FAILED).collect();
                if failed.is_empty() {
                    outcome.passed_demonstrating += usize::from(declared.demonstrates);
                }
                for result in failed {
                    let kind = if declared.demonstrates { FindingKind::DemonstratedViolation } else { FindingKind::Diagnostic };
                    let excerpt: String = result.findings.first().map(|finding| finding.message.chars().take(MAX_EXCERPT_CHARS).collect()).unwrap_or_default();
                    outcome.findings.push(RuleFinding { verifier: verifier_id.clone(), kind, change: Change::New, file: None, line: None, excerpt, fingerprint: String::new(), note: format!("{} {} {CHECK_FAILED_NOTE}", result.policy, result.status) });
                }
            }
            VerifierKind::Policy => {
                let policy = verifier_id.trim_start_matches(POLICY_PREFIX);
                match policy_result(report, policy) {
                    Some(result) if result.status == FAILED => {
                        outcome.ran.push(verifier_id.clone());
                        for finding in &result.findings {
                            outcome.findings.push(RuleFinding { verifier: verifier_id.clone(), kind: FindingKind::DemonstratedViolation, change: Change::New, file: finding.file.clone(), line: finding.line, excerpt: finding.message.chars().take(MAX_EXCERPT_CHARS).collect(), fingerprint: String::new(), note: policy.to_string() });
                        }
                    }
                    Some(result) if result.status == PASSED => {
                        outcome.ran.push(verifier_id.clone());
                        outcome.passed_demonstrating += usize::from(declared.demonstrates);
                    }
                    _ => outcome.not_run.push(verifier_id.clone()),
                }
            }
            VerifierKind::Diagnostic => {
                let code = verifier_id.trim_start_matches(DIAGNOSTIC_PREFIX);
                let linters: Vec<&PolicyResult> = check_results(report, LINT_CAPABILITY).into_iter().filter(|result| result.status == PASSED || result.status == FAILED).collect();
                if linters.is_empty() {
                    outcome.not_run.push(verifier_id.clone());
                    continue;
                }
                outcome.ran.push(verifier_id.clone());
                for result in linters {
                    let reported = diagnostics_in(&result.output, code);
                    for diagnostic in reported {
                        outcome.findings.push(diagnostic_finding(verifier_id, declared.demonstrates, &diagnostic, files));
                    }
                }
            }
            VerifierKind::Structural if verifier_id == DELETED_TEST => {
                outcome.ran.push(verifier_id.clone());
                outcome.findings.extend(deleted_tests(files));
            }
            VerifierKind::Structural => {
                let Some(detector) = DETECTORS.iter().find(|detector| detector.id == verifier_id) else {
                    outcome.not_run.push(verifier_id.clone());
                    continue;
                };
                outcome.ran.push(verifier_id.clone());
                let now = hits(detector, &files.now);
                let before = hits(detector, &files.before);
                outcome.findings.extend(ratchet(&rule.id, verifier_id, &now, &before, FindingKind::PossibleViolation));
            }
            VerifierKind::Contextual => outcome.contextual = true,
        }
    }
    outcome
}

fn signal_text(question: &str, code: &[String]) -> String {
    let mut text = question.to_string();
    for line in code {
        if text.len() + line.len() > MAX_SIGNAL_BYTES {
            break;
        }
        text.push('\n');
        text.push_str(line);
    }
    text
}

#[derive(Clone, Debug, PartialEq)]
struct Diagnostic {
    file: Option<String>,
    line: Option<usize>,
    text: String,
}

fn diagnostics_in(output: &str, code: &str) -> Vec<Diagnostic> {
    let mut found = Vec::new();
    let mut eslint_file: Option<String> = None;
    let mut rustc_place: Option<(String, usize)> = None;
    for line in output.lines() {
        if RUSTC_HEADER.is_match(line) {
            rustc_place = None;
        }
        let location = RUSTC_LOCATION.captures(line).filter(|_| rustc_place.is_none());
        if let Some(place) = location {
            let number = place[2].parse().unwrap_or_default();
            rustc_place = Some((place[1].to_string(), number));
        }
        let header = ESLINT_HEADER.is_match(line.trim_end());
        if header {
            eslint_file = Some(line.trim().to_string());
        }
        if !line.contains(code) {
            continue;
        }
        let inline = FILE_LINE.captures(line).map(|place| (place[1].to_string(), place[2].parse().unwrap_or_default()));
        let eslint = ESLINT_POSITION.captures(line).and_then(|position| eslint_file.clone().map(|file| (file, position[1].parse().unwrap_or_default())));
        let place = inline.or(eslint).or_else(|| rustc_place.clone());
        let text: String = line.trim().chars().take(MAX_EXCERPT_CHARS).collect();
        let (file, number) = place.map_or((None, None), |(file, number)| (Some(file), Some(number)));
        found.push(Diagnostic { file, line: number, text });
    }
    found
}

fn changed_file_for<'a>(reported: &str, files: &'a Files) -> Option<&'a String> {
    let normalized = reported.replace('\\', "/");
    files.now.keys().find(|file| normalized == **file || normalized.ends_with(&format!("/{file}")))
}

fn line_existed_before(files: &Files, file: &str, line: Option<usize>) -> bool {
    let now = files.now.get(file).and_then(|text| line.and_then(|number| text.lines().nth(number.saturating_sub(1))));
    let Some(now) = now.map(str::trim).filter(|text| !text.is_empty()) else { return false };
    files.before.get(file).is_some_and(|before| before.lines().any(|old| old.trim() == now))
}

fn diagnostic_finding(verifier: &str, demonstrates: bool, diagnostic: &Diagnostic, files: &Files) -> RuleFinding {
    let changed = diagnostic.file.as_deref().and_then(|file| changed_file_for(file, files));
    let dependent = diagnostic.file.as_deref().and_then(|file| {
        let normalized = file.replace('\\', "/");
        files.dependents.iter().find(|dependent| normalized == **dependent || normalized.ends_with(&format!("/{dependent}"))).cloned()
    });
    let (change, note, file) = match (&diagnostic.file, changed) {
        (Some(_), Some(file)) if line_existed_before(files, file, diagnostic.line) => (Change::Preexisting, PREEXISTING_NOTE, Some(file.clone())),
        (Some(_), Some(file)) => (Change::New, DIAGNOSTIC_NOTE, Some(file.clone())),
        (Some(_), None) if dependent.is_some() => (Change::New, DEPENDENT_NOTE, dependent),
        (Some(file), None) => (Change::Preexisting, OUTSIDE_CHANGE_NOTE, Some(file.clone())),
        (None, _) => (Change::New, UNATTRIBUTED_NOTE, None),
    };
    // A report placed in a dependent is inferred, not shown, to come from this change: possible only.
    let attributed = file.is_some() && note != DEPENDENT_NOTE;
    let kind = if demonstrates && attributed { FindingKind::DemonstratedViolation } else { FindingKind::Diagnostic };
    let fingerprint = fingerprint(verifier, file.as_deref().unwrap_or_default(), &diagnostic.text, 0);
    RuleFinding { verifier: verifier.to_string(), kind, change, file, line: diagnostic.line, excerpt: diagnostic.text.clone(), fingerprint, note: note.to_string() }
}

fn excepted(finding: &RuleFinding, rule: &str, exceptions: &[Exception]) -> bool {
    let Some(file) = &finding.file else { return false };
    exceptions.iter().any(|exception| exception.rule_id == rule && exception.covers(file))
}

fn state_of(rule: &Rule, outcome: &Outcome) -> (RuleState, String) {
    let live: Vec<&RuleFinding> = outcome.findings.iter().filter(|finding| matches!(finding.change, Change::New | Change::Worsened)).collect();
    let demonstrated = live.iter().any(|finding| finding.kind == FindingKind::DemonstratedViolation);
    if demonstrated {
        return (RuleState::VerifiedFailed, String::new());
    }
    let possible = live.iter().any(|finding| matches!(finding.kind, FindingKind::PossibleViolation | FindingKind::Diagnostic));
    if possible {
        return (RuleState::Partial, POSSIBLE_NOTE.to_string());
    }
    let all_excepted = !outcome.findings.is_empty() && outcome.findings.iter().all(|finding| finding.kind == FindingKind::ValidException || finding.change == Change::Fixed);
    if all_excepted && outcome.findings.iter().any(|finding| finding.kind == FindingKind::ValidException) {
        return (RuleState::ValidException, String::new());
    }
    let manual = matches!(rule.verification.mode, VerificationMode::Manual | VerificationMode::Contextual);
    if outcome.ran.is_empty() && outcome.not_run.is_empty() {
        let note = if manual || outcome.contextual { CONTEXTUAL_NOTE } else { NOT_RUN_NOTE };
        return (RuleState::NotAutomatable, note.to_string());
    }
    if outcome.ran.is_empty() {
        return (RuleState::NotChecked, NOT_RUN_NOTE.to_string());
    }
    let complete = rule.verification.coverage == Coverage::Full && outcome.not_run.is_empty() && !outcome.contextual && outcome.passed_demonstrating > 0;
    if complete {
        (RuleState::VerifiedPassed, String::new())
    } else {
        (RuleState::Partial, PARTIAL_NOTE.to_string())
    }
}

pub fn verify(candidate: &Candidate, inputs: &Inputs) -> RuleReport {
    let (mut files, change) = files_of(candidate);
    let mut limitations = Vec::new();
    let map = crate::codemap::snapshot_if_built(&candidate.root.to_string_lossy());
    let (changed_symbols, dependents) = match &map {
        Some(map) => dependents_of(&files, map),
        None => {
            if !files.now.is_empty() {
                limitations.push(NO_MAP_NOTE.to_string());
            }
            Default::default()
        }
    };
    files.dependents = dependents;
    let mut evidence = Evidence { stack: inputs.stack.clone(), packages: inputs.packages.clone(), files: change.files.iter().cloned().collect(), ..Evidence::default() };
    let code: Vec<String> = change.added.clone();
    evidence.operations = super::operations::detect(&super::operations::Material { question: inputs.question, files: &evidence.files, code: &code });
    let signal_text = signal_text(inputs.question, &code);
    let fitted = super::selection::fits(inputs.standards, &signal_text);
    evidence.signal_hits = fitted.into_iter().filter(|fit| fit.applicable()).map(|fit| fit.standard.id.clone()).collect();
    let report = inputs.report.filter(|report| report.candidates.get(candidate.repository_id).map(String::as_str) == Some(candidate.tree));
    let other_candidate = inputs.report.is_some() && report.is_none();
    if other_candidate {
        limitations.push(OTHER_CANDIDATE_NOTE.to_string());
    }
    let mut verdicts = Vec::new();
    for standard in inputs.standards {
        for rule in &standard.rules {
            if rule.suspended() {
                continue;
            }
            let classified = applicability::classify(rule, standard, &evidence, Phase::Verification);
            if classified.applies == Applies::Uncertain {
                let note = format!("{UNCERTAIN_NOTE}: {}", classified.pending.join(", "));
                verdicts.push(RuleVerdict { rule: rule.id.clone(), severity: rule.severity, statement: rule.statement.clone(), state: RuleState::NotChecked, findings: Vec::new(), ran: Vec::new(), not_run: rule.verification.verifiers.clone(), note });
                continue;
            }
            if classified.applies != Applies::Applicable {
                continue;
            }
            let mut outcome = run_verifiers(rule, &files, report);
            for finding in outcome.findings.iter_mut() {
                if excepted(finding, &rule.id, inputs.exceptions) {
                    finding.kind = FindingKind::ValidException;
                }
            }
            let (state, note) = state_of(rule, &outcome);
            outcome.findings.truncate(MAX_FINDINGS_PER_RULE);
            verdicts.push(RuleVerdict { rule: rule.id.clone(), severity: rule.severity, statement: rule.statement.clone(), state, findings: outcome.findings, ran: outcome.ran, not_run: outcome.not_run, note });
        }
    }
    let submodules = crate::harness::candidate::has_submodules(candidate.root);
    if submodules {
        limitations.push("the repository has submodules: their files are not part of the candidate and were not checked".to_string());
    }
    let identity = VerificationIdentity {
        repository_id: candidate.repository_id.to_string(),
        worktree_id: candidate.root.to_string_lossy().to_string(),
        base_commit: candidate.base.to_string(),
        candidate_digest: candidate.tree.to_string(),
        standards_profile_hash: candidate.profile_hash.to_string(),
        verifier_config_hash: verifier_config_hash(candidate.approved_profile_digest),
        environment_fingerprint: environment_fingerprint(candidate.root, candidate.tree),
    };
    let dependents = files.dependents.into_iter().collect();
    RuleReport { identity, verdicts, limitations, changed_symbols: changed_symbols.into_iter().collect(), dependents, at: crate::harness::now() }
}

pub fn summary(report: &RuleReport) -> String {
    let failed = report.failed_mandatory();
    let possible: Vec<&RuleVerdict> = report.verdicts.iter().filter(|verdict| verdict.state == RuleState::Partial && verdict.findings.iter().any(|finding| matches!(finding.change, Change::New | Change::Worsened))).collect();
    let mut lines = Vec::new();
    for verdict in failed {
        let first = verdict.findings.iter().find(|finding| matches!(finding.change, Change::New | Change::Worsened));
        let place = first.and_then(|finding| finding.file.as_ref().map(|file| format!(" {file}:{}", finding.line.unwrap_or_default()))).unwrap_or_default();
        let excerpt = first.map(|finding| finding.excerpt.clone()).unwrap_or_default();
        lines.push(format!("- {} {} violated{place}: {excerpt}", verdict.rule, verdict.severity.label()));
    }
    for verdict in possible {
        let first = verdict.findings.iter().find(|finding| matches!(finding.change, Change::New | Change::Worsened));
        let place = first.and_then(|finding| finding.file.as_ref().map(|file| format!(" {file}:{}", finding.line.unwrap_or_default()))).unwrap_or_default();
        lines.push(format!("- {} {} possibly violated{place} ({POSSIBLE_NOTE})", verdict.rule, verdict.severity.label()));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests;
