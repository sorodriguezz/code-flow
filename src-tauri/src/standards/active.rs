use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde::Serialize;

use super::applicability::{self, Applies, Evidence, Phase};
use super::exceptions::{self, Exception};
use super::precedence::{self, Conflict, Resolution};
use super::rules::{self, Authority, LibraryProblems, Rule, Severity};
use super::Standard;
use crate::db::models::Project;

pub const PROFILE_BLOCK: &str = "hdp-profile";
const STRICT_PREFIX: &str = "hdp.strict.";
const ACCEPT_PREFIX: &str = "hdp.incomplete-ok.";
const REBUILD_PREFIX: &str = "hdp.rebuild.";
const OFF: &str = "off";
const ON: &str = "on";
const MENTION_RANGE: &str = " (líneas ";
const MAX_FILE_BYTES: usize = 64 * 1024;
const MAX_CODE_BYTES: usize = 256 * 1024;
const MAX_WORK_ADDED_BYTES: usize = 128 * 1024;
const MAX_WORK_FILES: usize = 400;
const MAX_SYMBOLS: usize = 64;
const MAX_CACHED_PROFILES: usize = 64;
const MAX_HELD: usize = 1024;
const DEFAULT_WINDOW_TOKENS: i64 = 32_000;
/// The local agent's window when its pane sets none (as `context::compiler::Budget::for_engine`).
const LOCAL_DEFAULT_CTX: u32 = 8_192;
const OUTPUT_RESERVE_TOKENS: i64 = 8_000;
const HDP_SHARE_NUMERATOR: i64 = 1;
const HDP_SHARE_DENOMINATOR: i64 = 8;
const CHARS_PER_TOKEN: i64 = 3;
const DELTA_MAX_SHARE_PERCENT: usize = 60;
const HASH_SHOWN: usize = 8;
const KEY_SEPARATOR: char = '\u{1}';
const SIGNAL_TEXT_BYTES: usize = 16 * 1024;
const FULL_HEADER: &str = "\n\n[HDP · normative profile";
const UPDATE_HEADER: &str = "\n\n[HDP · profile update";
const COMPACT_MARK: &str = " · compact";
const MANDATORY_HEADING: &str = "These rules apply to this work now and are not optional reading: follow them while you work.\nMUST / MUST NOT:";
const CONDITIONAL_HEADING: &str = "Also mandatory as soon as your work comes to it:";
const RECOMMENDED_HEADING: &str = "Recommended (SHOULD / SHOULD NOT / MAY: say why when you depart from one):";
const MAX_RECOMMENDED_LINES: usize = 8;
const MAX_CONDITIONAL_CHARS: usize = 6_000;
const RECOMMENDED_BY_ID: &str = "standards_get with an id gives the statement";
const CONDITIONAL_BY_ID: &str = "open each with standards_get before your work comes to it; the next turn states the ones your work reached";
const REPLACES_ALL: &str = "This profile replaces every earlier HDP profile of this conversation: where they differ, this one holds.";
const DEPTH_POINTER: &str = "standards_get with a rule id gives its rationale, procedure, exceptions and sources; the obligations themselves are the ones above.";
const COMPACT_PRECEDENCE: &str = "Only an exception the rule names or one approved in CodeFlow relaxes a MUST of invariant or policy authority; say so when two collide.";
const INCOMPLETE_NOTE: &str = "Coverage incomplete: these obligations apply but did not fit this model's context";
const HOLD_NOTE: &str = "Because HDP could not hand over every obligation that applies, this turn runs read-only: explain what you would change and stop. The user can choose to continue with incomplete coverage from the HDP banner; until then nothing here is HDP-conformant.";
const NO_LONGER_HEADING: &str = "No longer applies to this work:";
const NOW_HEADING: &str = "Now applies:";
const BUCKET_MANDATORY: &str = "applies now";
const BUCKET_CONDITIONAL: &str = "mandatory once the work comes to it";
const BUCKET_RECOMMENDED: &str = "recommended";
const BUCKET_UNCERTAIN: &str = "uncertain";
const CHANGED_HEADING: &str = "Changed:";
const RETIRED_HEADING: &str = "Retired from the library:";
const SUSPENDED_HEADING: &str = "Suspended after review (no longer an obligation):";
const SUPERSEDED_HEADING: &str = "Superseded:";
const STILL_HOLDS: &str = "everything else of";
const EXCEPTIONS_LABEL: &str = "Exceptions";
const APPROVED_LABEL: &str = "Approved here";
const SET_ASIDE_LABEL: &str = "Set aside";
const UNRESOLVED_LABEL: &str = "Unresolved conflicts (tell the user before acting on either)";
const TURNED_OFF_LABEL: &str = "Turned off for this repository by its HDP settings";
const LIBRARY_LABEL: &str = "Rules CodeFlow refused to load, so they are not part of this profile";

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Bucket {
    Mandatory,
    Conditional,
    Recommended,
    Uncertain,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleRef {
    pub id: String,
    pub version: String,
    pub hash: String,
    pub standard: String,
    pub domain: String,
    pub severity: Severity,
    pub authority: Authority,
    pub statement: String,
    pub bucket: Bucket,
    pub reasons: Vec<String>,
    pub pending: Vec<String>,
    pub exceptions: Vec<String>,
    pub approved: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub scope_key: String,
    pub project_id: String,
    pub project_name: String,
    pub revision: i64,
    pub content_hash: String,
    pub evidence_hash: String,
    pub rules: Vec<RuleRef>,
    pub superseded: Vec<(String, String)>,
    pub resolved: Vec<Resolution>,
    pub unresolved: Vec<Conflict>,
    pub turned_off: Vec<String>,
    pub suspended: Vec<String>,
    pub library: LibraryProblems,
    pub rejected: Vec<String>,
    pub evidence: Evidence,
    pub symbols: Vec<String>,
    pub known: BTreeSet<String>,
}

impl Profile {
    pub fn in_bucket(&self, bucket: Bucket) -> impl Iterator<Item = &RuleRef> {
        self.rules.iter().filter(move |rule| rule.bucket == bucket)
    }

    #[cfg(test)]
    pub fn mandatory_ids(&self) -> Vec<String> {
        self.in_bucket(Bucket::Mandatory).map(|rule| rule.id.clone()).collect()
    }
}

pub struct Inputs {
    pub workspace_id: String,
    pub conversation_id: String,
    pub project: Project,
    pub root: PathBuf,
    pub standards: Vec<Standard>,
    pub turned_off: Vec<Standard>,
    pub exceptions: Vec<Exception>,
    pub architecture: String,
    pub rejected: Vec<String>,
    pub strict: bool,
    pub accepted_incomplete: Option<BTreeSet<String>>,
}

pub fn strict_key(project_id: &str) -> String {
    format!("{STRICT_PREFIX}{project_id}")
}

/// A conversation whose last turn flipped a rule (MUST ↔ MUST NOT): its next turn opens a fresh
/// session with the conversation replayed, so no earlier, opposite obligation stays in the
/// session's memory. Persisted: a restart does not forget it.
pub fn rebuild_key(conversation_id: &str) -> String {
    format!("{REBUILD_PREFIX}{conversation_id}")
}

pub fn mark_rebuild(conn: &rusqlite::Connection, conversation_id: &str) -> rusqlite::Result<()> {
    crate::db::queries::set_setting(conn, &rebuild_key(conversation_id), ON)
}

/// Whether the next turn must open a fresh session, clearing the mark: it is taken once.
pub fn take_rebuild(conn: &rusqlite::Connection, conversation_id: &str) -> bool {
    let key = rebuild_key(conversation_id);
    let pending = crate::db::queries::get_setting(conn, &key).ok().flatten().as_deref() == Some(ON);
    if pending {
        let _ = crate::db::queries::set_setting(conn, &key, OFF);
    }
    pending
}

pub fn accept_key(conversation_id: &str) -> String {
    format!("{ACCEPT_PREFIX}{conversation_id}")
}

/// What the person accepted to work without: the obligations that were missing when they chose to
/// continue. A later turn that misses one more is held again, and needs a new decision.
pub fn accepted_from_setting(value: &str) -> Option<BTreeSet<String>> {
    serde_json::from_str(value).ok()
}

pub fn accepted_setting(missing: &[String]) -> String {
    let set: BTreeSet<&String> = missing.iter().collect();
    serde_json::to_string(&set).unwrap_or_default()
}

pub const NOTHING_TO_ACCEPT: &str = "Esta conversación aún no tiene un turno con perfil HDP sobre el que decidir.";
pub const COVERAGE_COMPLETE: &str = "La cobertura del último turno está completa: no hay nada que aceptar.";

/// The person's choice about a conversation whose last turn did not carry every obligation, kept
/// with who chose: accepting covers exactly the obligations missing then, and returns them;
/// revoking holds the conversation's writes again.
pub fn decide_incomplete(conn: &rusqlite::Connection, conversation_id: &str, accepted: bool, decided_by: &str) -> Result<Vec<String>, String> {
    let key = accept_key(conversation_id);
    if !accepted {
        crate::db::queries::set_setting(conn, &key, OFF).map_err(|e| e.to_string())?;
        super::store::record_decision(conn, conversation_id, super::store::REVOKE_INCOMPLETE, &[], decided_by).map_err(|e| e.to_string())?;
        return Ok(Vec::new());
    }
    let last = last_turn(conversation_id).ok_or_else(|| NOTHING_TO_ACCEPT.to_string())?;
    let Coverage::Incomplete { missing } = last.coverage else { return Err(COVERAGE_COMPLETE.to_string()) };
    crate::db::queries::set_setting(conn, &key, &accepted_setting(&missing)).map_err(|e| e.to_string())?;
    super::store::record_decision(conn, conversation_id, super::store::ACCEPT_INCOMPLETE, &missing, decided_by).map_err(|e| e.to_string())?;
    Ok(missing)
}

impl Inputs {
    pub fn load(conn: &rusqlite::Connection, workspace_id: &str, conversation_id: &str, project: &Project, root: Option<&str>) -> Option<Self> {
        let enabled = crate::harness::enabled_for(conn, project);
        if !enabled {
            return None;
        }
        let root = PathBuf::from(root.unwrap_or(&project.local_path));
        let tags = super::stack_tags(&root);
        let off = super::turned_off(conn, &project.id);
        let catalog = super::catalog();
        let (turned_off, standards): (Vec<Standard>, Vec<Standard>) = catalog.into_iter().filter(|standard| super::applies_to(standard, &tags)).partition(|standard| off.contains(&standard.id));
        let architecture = crate::harness::store::architecture_approval(conn, &project.id).ok().flatten().map(|approval| approval.digest).unwrap_or_default();
        let rejected = super::rejected_in(&super::user_dir()).into_iter().map(|rejected| format!("{} ({})", rejected.file, rejected.reason)).collect();
        let strict_setting = crate::db::queries::get_setting(conn, &strict_key(&project.id)).ok().flatten();
        let accepted_setting = crate::db::queries::get_setting(conn, &accept_key(conversation_id)).ok().flatten();
        Some(Self {
            workspace_id: workspace_id.to_string(),
            conversation_id: conversation_id.to_string(),
            project: project.clone(),
            root,
            standards,
            turned_off,
            exceptions: exceptions::active(conn, &project.id),
            architecture,
            rejected,
            strict: strict_setting.as_deref() != Some(OFF),
            accepted_incomplete: accepted_setting.as_deref().and_then(accepted_from_setting),
        })
    }

    fn scope_key(&self) -> String {
        format!("{}{KEY_SEPARATOR}{}", self.project.id, self.root.display())
    }
}

#[derive(Clone, Debug, Default)]
struct Work {
    root: String,
    files: BTreeSet<String>,
    added: Vec<String>,
    added_bytes: usize,
}

static WORK: LazyLock<Mutex<HashMap<String, Work>>> = LazyLock::new(Default::default);
static PROFILES: LazyLock<Mutex<HashMap<String, Profile>>> = LazyLock::new(Default::default);

/// The profile of a run in `root` that is not a chat (a flow's node, a routine): planned when the
/// repository there has HDP on, `None` otherwise. Blocking: it reads files and the database.
pub fn plan_for_root(conversation: &str, root: &str, turn: &Turn) -> Option<Planned> {
    let project = crate::harness::evidence::project_for(root)?;
    let inputs = crate::ai_usage::with_conn(|conn| Inputs::load(conn, &project.workspace_id, conversation, &project, Some(root))).flatten()?;
    let mut profile = compile(&inputs, turn);
    let limits = Limits::for_turn(turn.provider, turn.model, conversation, turn.resumed);
    Some(plan(&inputs, turn, &mut profile, limits))
}

pub fn record_change(conversation: &str, root: &Path, before: &str, after: &str) {
    let Ok(change) = crate::harness::candidate::tree_change(root, before, after, MAX_WORK_ADDED_BYTES) else { return };
    let Ok(mut work) = WORK.lock() else { return };
    let root_text = root.to_string_lossy().to_string();
    let entry = work.entry(conversation.to_string()).or_default();
    if entry.root != root_text {
        *entry = Work { root: root_text, ..Work::default() };
    }
    for file in change.files {
        if entry.files.len() < MAX_WORK_FILES {
            entry.files.insert(file);
        }
    }
    for line in change.added {
        if entry.added_bytes + line.len() > MAX_WORK_ADDED_BYTES {
            break;
        }
        entry.added_bytes += line.len();
        entry.added.push(line);
    }
}

#[cfg(test)]
pub fn forget_work(conversation: &str) {
    if let Ok(mut work) = WORK.lock() {
        work.remove(conversation);
    }
}

pub struct Turn<'a> {
    pub question: &'a str,
    pub active_path: Option<&'a str>,
    pub model: &'a str,
    pub provider: &'a str,
    pub account: &'a str,
    pub resumed: Option<&'a str>,
    pub writes: bool,
}

struct Material {
    files: BTreeSet<String>,
    code: Vec<String>,
    symbols: Vec<String>,
}

fn read_capped(root: &Path, file: &str, budget: &mut usize) -> Option<String> {
    let bytes = std::fs::read(root.join(file)).ok()?;
    let take = bytes.len().min(MAX_FILE_BYTES).min(*budget);
    *budget -= take;
    let text = String::from_utf8_lossy(&bytes[..take]).into_owned();
    Some(text)
}

fn material(inputs: &Inputs, turn: &Turn) -> Material {
    let root = &inputs.root;
    let root_text = root.to_string_lossy();
    let mut files = BTreeSet::new();
    let active = turn.active_path.and_then(|path| crate::context::inside(root, path));
    files.extend(active);
    let mentioned = crate::ai::mentioned_paths(turn.question, &root_text);
    for path in mentioned {
        let bare = path.split_once(MENTION_RANGE).map_or(path.as_str(), |(bare, _)| bare).to_string();
        let inside = crate::context::inside(root, &bare);
        files.extend(inside);
    }
    let work = WORK.lock().ok().and_then(|work| work.get(&inputs.conversation_id).cloned()).filter(|work| work.root == root_text);
    let mut code = Vec::new();
    let mut budget = MAX_CODE_BYTES;
    let read_files: Vec<String> = files.iter().cloned().collect();
    for file in &read_files {
        let text = read_capped(root, file, &mut budget);
        code.extend(text);
    }
    if let Some(work) = work {
        files.extend(work.files);
        code.extend(work.added);
    }
    let snapshot = crate::codemap::snapshot_if_built(&root_text);
    let mut symbols = Vec::new();
    if let Some(snapshot) = snapshot {
        for file in &files {
            let outline = snapshot.outline(file);
            let names = outline.map(|outline| outline.symbols.into_iter().map(|symbol| symbol.name)).into_iter().flatten();
            symbols.extend(names);
            if symbols.len() >= MAX_SYMBOLS {
                break;
            }
        }
    }
    symbols.truncate(MAX_SYMBOLS);
    Material { files, code, symbols }
}

fn evidence_for(inputs: &Inputs, turn: &Turn, material: &Material) -> Evidence {
    let active = turn.active_path.map(|path| inputs.root.join(path));
    let packages = declared_packages(&inputs.standards, &inputs.root, active.as_deref());
    let mut evidence = Evidence { stack: super::stack_tags(&inputs.root), files: material.files.clone(), packages, ..Evidence::default() };
    let detected = super::operations::detect(&super::operations::Material { question: turn.question, files: &material.files, code: &material.code });
    evidence.operations = detected;
    let mut signal_text = turn.question.to_string();
    for code in &material.code {
        if signal_text.len() + code.len() > SIGNAL_TEXT_BYTES {
            break;
        }
        signal_text.push('\n');
        signal_text.push_str(code);
    }
    let fitted = super::selection::fits(&inputs.standards, &signal_text);
    evidence.signal_hits = fitted.into_iter().filter(|fit| fit.applicable()).map(|fit| fit.standard.id.clone()).collect();
    evidence
}

/// The packages the rules name that `root` declares, with their resolved versions: the same
/// evidence for the profile and for the verification of a candidate.
pub fn declared_packages(standards: &[Standard], root: &Path, active: Option<&Path>) -> BTreeMap<String, Vec<Option<String>>> {
    let mut packages: BTreeMap<String, Vec<Option<String>>> = BTreeMap::new();
    let referenced = applicability::referenced_packages(standards);
    if referenced.is_empty() {
        return packages;
    }
    let scan = crate::deps::manifests::scan_for_path(root, active);
    let declared_here: Vec<_> = scan.declared.into_iter().filter(|declared| referenced.contains(&declared.name)).collect();
    for declared in declared_here {
        packages.entry(declared.name).or_default().push(declared.resolved);
    }
    packages
}

fn evidence_hash(inputs: &Inputs, evidence: &Evidence) -> String {
    let library = rules::library_hash(&inputs.standards);
    let off: Vec<&str> = inputs.turned_off.iter().map(|standard| standard.id.as_str()).collect();
    let fingerprint = serde_json::json!({
        "evidence": evidence,
        "library": library,
        "exceptions": exceptions::fingerprint(&inputs.exceptions),
        "off": off,
        "architecture": inputs.architecture,
        "rejected": inputs.rejected,
        "scope": inputs.scope_key(),
    });
    let canonical = rules::canonical_json(&fingerprint);
    crate::harness::sha256(canonical.as_bytes())
}

fn exception_lines(rule: &Rule) -> Vec<String> {
    rule.exceptions.iter().map(|exception| format!("{} → {}", exception.when, exception.requires)).collect()
}

pub fn compile(inputs: &Inputs, turn: &Turn) -> Profile {
    let material = material(inputs, turn);
    let evidence = evidence_for(inputs, turn, &material);
    let evidence_hash = evidence_hash(inputs, &evidence);
    let cached = PROFILES.lock().ok().and_then(|profiles| profiles.get(&evidence_hash).cloned());
    if let Some(profile) = cached {
        return profile;
    }
    let profile = build(inputs, evidence, evidence_hash.clone(), material.symbols);
    if let Ok(mut profiles) = PROFILES.lock() {
        if profiles.len() >= MAX_CACHED_PROFILES {
            profiles.clear();
        }
        profiles.insert(evidence_hash, profile.clone());
    }
    profile
}

fn build(inputs: &Inputs, evidence: Evidence, evidence_hash: String, symbols: Vec<String>) -> Profile {
    let library = rules::library_problems(&inputs.standards);
    let mut classified: Vec<(&Standard, &Rule, applicability::Classified)> = Vec::new();
    for standard in &inputs.standards {
        for rule in &standard.rules {
            if library.excluded.contains(&rule.id) || rule.suspended() {
                continue;
            }
            let verdict = applicability::classify(rule, standard, &evidence, Phase::Work);
            if verdict.applies != Applies::NotApplicable {
                classified.push((standard, rule, verdict));
            }
        }
    }
    let applicable_ids: BTreeSet<&str> = classified.iter().filter(|(_, _, verdict)| verdict.applies == Applies::Applicable).map(|(_, rule, _)| rule.id.as_str()).collect();
    let mut superseded = Vec::new();
    for (_, rule, verdict) in &classified {
        if verdict.applies != Applies::Applicable {
            continue;
        }
        for old in &rule.supersedes {
            superseded.push((old.clone(), rule.id.clone()));
        }
    }
    let superseded_ids: BTreeSet<&str> = superseded.iter().map(|(old, _)| old.as_str()).collect();
    let mut resolved = Vec::new();
    let mut unresolved = Vec::new();
    let mut set_aside: BTreeSet<String> = BTreeSet::new();
    let applicable: Vec<&Rule> = classified.iter().filter(|(_, rule, _)| applicable_ids.contains(rule.id.as_str())).map(|(_, rule, _)| *rule).collect();
    let pairs: Vec<(&Rule, &Rule)> = applicable.iter().enumerate().flat_map(|(index, first)| applicable.iter().skip(index + 1).map(move |second| (*first, *second))).collect();
    for (first, second) in pairs {
        let conflicting = precedence::conflicting(first, second);
        if !conflicting {
            continue;
        }
        match precedence::resolve(first, second) {
            Ok(resolution) => {
                set_aside.insert(resolution.set_aside.clone());
                resolved.push(resolution);
            }
            Err(conflict) => unresolved.push(conflict),
        }
    }
    let mut refs = Vec::new();
    for (standard, rule, verdict) in classified {
        let aside = superseded_ids.contains(rule.id.as_str()) || set_aside.contains(&rule.id);
        if aside {
            continue;
        }
        let mandatory = rule.severity.mandatory();
        let bucket = match (verdict.applies, mandatory) {
            (Applies::Applicable, true) => Bucket::Mandatory,
            (Applies::Applicable, false) => Bucket::Recommended,
            (_, true) => Bucket::Conditional,
            (_, false) => Bucket::Uncertain,
        };
        let approved = inputs.exceptions.iter().filter(|exception| exception.rule_id == rule.id).map(|exception| format!("{}: {}", exception.scope, exception.reason)).collect();
        refs.push(RuleRef {
            id: rule.id.clone(),
            version: rule.version.clone(),
            hash: rule.content_hash(),
            standard: standard.id.clone(),
            domain: standard.domain.clone(),
            severity: rule.severity,
            authority: rule.authority,
            statement: rule.statement.trim().to_string(),
            bucket,
            reasons: verdict.reasons,
            pending: verdict.pending,
            exceptions: exception_lines(rule),
            approved,
        });
    }
    refs.sort_by(|a, b| a.bucket.cmp(&b.bucket).then_with(|| b.authority.rank().cmp(&a.authority.rank())).then_with(|| a.id.cmp(&b.id)));
    let turned_off: Vec<String> = inputs.turned_off.iter().flat_map(|standard| standard.rules.iter().filter(|rule| rule.severity.mandatory()).map(|rule| rule.id.clone())).collect();
    let suspended: Vec<String> = inputs.standards.iter().flat_map(|standard| standard.rules.iter().filter(|rule| rule.suspended()).map(|rule| rule.id.clone())).collect();
    let content = serde_json::json!({
        "rules": refs.iter().map(|rule| serde_json::json!([rule.id, rule.hash, rule.bucket, rule.approved])).collect::<Vec<_>>(),
        "superseded": superseded,
        "resolved": resolved,
        "unresolved": unresolved,
        "off": turned_off,
        "suspended": suspended,
        "library": library.errors,
        "rejected": inputs.rejected,
    });
    let content_hash = crate::harness::sha256(rules::canonical_json(&content).as_bytes());
    Profile {
        scope_key: inputs.scope_key(),
        project_id: inputs.project.id.clone(),
        project_name: inputs.project.name.clone(),
        revision: 0,
        content_hash,
        evidence_hash,
        rules: refs,
        superseded,
        resolved,
        unresolved,
        turned_off,
        suspended,
        library,
        rejected: inputs.rejected.clone(),
        evidence,
        symbols,
        known: inputs.standards.iter().flat_map(|standard| standard.rules.iter().map(|rule| rule.id.clone())).collect(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub window_tokens: i64,
    pub used_tokens: i64,
    /// What the answer is kept: [`OUTPUT_RESERVE_TOKENS`] for the CLIs, the local agent's own reserve
    /// for it (`hybrid::budget::budget_for`).
    pub reserve_tokens: i64,
}

impl Limits {
    /// `provider`: the local agent runs with the window its pane sets (8 192 tokens unless changed),
    /// which no model name tells (`ai::context_window_for` answers `None` for it on purpose) — so it
    /// was planned as a 32 000-token CLI: 12 000 characters of profile and 8 000 tokens kept for an
    /// answer, in a window of 8 192.
    pub fn for_turn(provider: &str, model: &str, conversation: &str, resumed: Option<&str>) -> Self {
        let used_tokens = resumed.and_then(|session| crate::context::said::last_context(conversation, session)).unwrap_or_default();
        if provider == crate::local_agent::PROVIDER_ID {
            let ctx = crate::ai_usage::with_conn(|conn| crate::hybrid::config::read(conn).ok().and_then(|s| s.ctx)).flatten();
            return Self::local(ctx.unwrap_or(LOCAL_DEFAULT_CTX), used_tokens);
        }
        let window_tokens = crate::ai::context_window_for(model).unwrap_or(DEFAULT_WINDOW_TOKENS);
        Self { window_tokens, used_tokens, reserve_tokens: OUTPUT_RESERVE_TOKENS }
    }

    /// The local agent's, with a window of `ctx` tokens.
    pub fn local(ctx: u32, used_tokens: i64) -> Self {
        let budget = crate::hybrid::budget::budget_for(ctx);
        Self { window_tokens: i64::from(ctx), used_tokens, reserve_tokens: i64::from(budget.output) }
    }

    pub fn chars(&self) -> usize {
        let share = self.window_tokens * HDP_SHARE_NUMERATOR / HDP_SHARE_DENOMINATOR;
        let free = self.window_tokens - self.used_tokens - self.reserve_tokens;
        let tokens = share.min(free).max(0);
        (tokens * CHARS_PER_TOKEN) as usize
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum Coverage {
    Complete,
    Incomplete { missing: Vec<String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Tier {
    Full,
    Compact,
    Partial,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Rendered {
    pub text: String,
    pub tier: Tier,
    pub coverage: Coverage,
    pub delivered: Vec<String>,
    pub optional_left_out: usize,
}

fn header(profile: &Profile, compact: bool) -> String {
    let short: String = profile.content_hash.chars().take(HASH_SHOWN).collect();
    let mark = if compact { COMPACT_MARK } else { "" };
    format!("{FULL_HEADER} · {} · r{} · {short}{mark}]\n", profile.project_name, profile.revision)
}

fn full_line(rule: &RuleRef) -> String {
    let mut line = format!("- {} {} [{}] — {}", rule.id, rule.severity.label(), rule.authority.label(), rule.statement);
    if !rule.exceptions.is_empty() {
        line.push_str(&format!(" ({EXCEPTIONS_LABEL}: {})", rule.exceptions.join("; ")));
    }
    if !rule.approved.is_empty() {
        line.push_str(&format!(" ({APPROVED_LABEL}: {})", rule.approved.join("; ")));
    }
    line
}

fn compact_line(rule: &RuleRef) -> String {
    format!("- {} {} — {}", rule.id, rule.severity.label(), rule.statement)
}

fn footer(profile: &Profile) -> String {
    let mut out = String::new();
    for resolution in &profile.resolved {
        out.push_str(&format!("{SET_ASIDE_LABEL}: {} in favour of {} ({}).\n", resolution.set_aside, resolution.kept, resolution.reason));
    }
    if !profile.unresolved.is_empty() {
        let pairs: Vec<String> = profile.unresolved.iter().map(|conflict| format!("{} vs {}", conflict.rules.0, conflict.rules.1)).collect();
        out.push_str(&format!("{UNRESOLVED_LABEL}: {}.\n", pairs.join(", ")));
    }
    if !profile.turned_off.is_empty() {
        out.push_str(&format!("{TURNED_OFF_LABEL}: {}.\n", profile.turned_off.join(", ")));
    }
    let refused: Vec<String> = profile.library.errors.iter().cloned().chain(profile.rejected.iter().cloned()).collect();
    if !refused.is_empty() {
        out.push_str(&format!("{LIBRARY_LABEL}: {}.\n", refused.join("; ")));
    }
    out
}

fn render_full(profile: &Profile) -> String {
    let mut out = header(profile, false);
    let mandatory: Vec<String> = profile.in_bucket(Bucket::Mandatory).map(full_line).collect();
    if !mandatory.is_empty() {
        out.push_str(MANDATORY_HEADING);
        out.push('\n');
        out.push_str(&mandatory.join("\n"));
        out.push('\n');
    }
    let mut conditional: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let conditional_rules: Vec<&RuleRef> = profile.in_bucket(Bucket::Conditional).collect();
    for rule in conditional_rules {
        let when = rule.pending.join(", ");
        conditional.entry(when).or_default().push(full_line(rule));
    }
    let conditional_chars: usize = conditional.values().flatten().map(|line| line.chars().count()).sum();
    if conditional_chars > MAX_CONDITIONAL_CHARS {
        out.push_str(&conditional_ids(profile));
    } else if !conditional.is_empty() {
        out.push_str(CONDITIONAL_HEADING);
        out.push('\n');
        for (when, lines) in conditional {
            out.push_str(&format!("When it involves {when}:\n{}\n", lines.join("\n")));
        }
    }
    let recommended: Vec<&RuleRef> = profile.in_bucket(Bucket::Recommended).collect();
    if recommended.len() > MAX_RECOMMENDED_LINES {
        let ids: Vec<&str> = recommended.iter().map(|rule| rule.id.as_str()).collect();
        out.push_str(&format!("{RECOMMENDED_HEADING}\n{}. {RECOMMENDED_BY_ID}\n", ids.join(", ")));
    } else if !recommended.is_empty() {
        let lines: Vec<String> = recommended.iter().map(|rule| full_line(rule)).collect();
        out.push_str(RECOMMENDED_HEADING);
        out.push('\n');
        out.push_str(&lines.join("\n"));
        out.push('\n');
    }
    out.push_str(&footer(profile));
    out.push_str(precedence::POLICY);
    out.push('\n');
    out.push_str(DEPTH_POINTER);
    out.push('\n');
    out
}

fn conditional_ids(profile: &Profile) -> String {
    let mut groups: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    let conditional_rules: Vec<&RuleRef> = profile.in_bucket(Bucket::Conditional).collect();
    for rule in conditional_rules {
        let when = rule.pending.join(", ");
        groups.entry(when).or_default().push(rule.id.as_str());
    }
    let lines: Vec<String> = groups.into_iter().map(|(when, ids)| format!("- when it involves {when}: {}", ids.join(", "))).collect();
    if lines.is_empty() {
        return String::new();
    }
    format!("{CONDITIONAL_HEADING} ({CONDITIONAL_BY_ID})\n{}\n", lines.join("\n"))
}

fn render_compact(profile: &Profile, lines: &[String], conditional: bool) -> String {
    let mut out = header(profile, true);
    out.push_str("MUST / MUST NOT:\n");
    out.push_str(&lines.join("\n"));
    out.push('\n');
    if conditional {
        out.push_str(&conditional_ids(profile));
    }
    out.push_str(COMPACT_PRECEDENCE);
    out.push('\n');
    out
}

pub fn render(profile: &Profile, limits: Limits) -> Rendered {
    let budget = limits.chars();
    let mandatory: Vec<&RuleRef> = profile.in_bucket(Bucket::Mandatory).collect();
    let ids: Vec<String> = mandatory.iter().map(|rule| rule.id.clone()).collect();
    let optional = profile.in_bucket(Bucket::Conditional).count() + profile.in_bucket(Bucket::Recommended).count();
    let full = render_full(profile);
    if full.chars().count() <= budget {
        return Rendered { text: full, tier: Tier::Full, coverage: Coverage::Complete, delivered: ids, optional_left_out: 0 };
    }
    let lines: Vec<String> = mandatory.iter().map(|rule| compact_line(rule)).collect();
    let compact = render_compact(profile, &lines, true);
    if compact.chars().count() <= budget {
        let left_out = profile.in_bucket(Bucket::Recommended).count();
        return Rendered { text: compact, tier: Tier::Compact, coverage: Coverage::Complete, delivered: ids, optional_left_out: left_out };
    }
    let bare = render_compact(profile, &lines, false);
    if bare.chars().count() <= budget {
        return Rendered { text: bare, tier: Tier::Compact, coverage: Coverage::Complete, delivered: ids, optional_left_out: optional };
    }
    let mut kept_lines = Vec::new();
    let mut delivered = Vec::new();
    let mut missing = Vec::new();
    let skeleton = render_compact(profile, &[], false).chars().count() + INCOMPLETE_NOTE.len() + ids.iter().map(|id| id.len() + 2).sum::<usize>();
    let mut used = skeleton;
    let paired: Vec<(&&RuleRef, String)> = mandatory.iter().zip(lines).collect();
    for (rule, line) in paired {
        let size = line.chars().count() + 1;
        if used + size <= budget {
            used += size;
            kept_lines.push(line);
            delivered.push(rule.id.clone());
        } else {
            missing.push(rule.id.clone());
        }
    }
    let mut text = render_compact(profile, &kept_lines, false);
    text.push_str(&format!("{INCOMPLETE_NOTE}: {}. Do not present this work as HDP-conformant.\n", missing.join(", ")));
    Rendered { text, tier: Tier::Partial, coverage: Coverage::Incomplete { missing }, delivered, optional_left_out: optional }
}

#[derive(Clone, Debug, PartialEq)]
struct HeldRule {
    version: String,
    hash: String,
    severity: Severity,
    statement: String,
    bucket: Bucket,
}

#[derive(Clone, Debug, PartialEq)]
struct Held {
    generation: i64,
    revision: i64,
    content_hash: String,
    complete: bool,
    rules: BTreeMap<String, HeldRule>,
}

static HELD: LazyLock<Mutex<HashMap<String, Held>>> = LazyLock::new(Default::default);
static LAST_TURN: LazyLock<Mutex<HashMap<String, TurnCoverage>>> = LazyLock::new(Default::default);

fn held_key(conversation: &str, scope: &str, provider: &str, account: &str, session: &str) -> String {
    [conversation, scope, provider, account, session].join(&KEY_SEPARATOR.to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    Full,
    Delta,
    Held,
    Rebuild,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Kind::Full => "full",
            Kind::Delta => "delta",
            Kind::Held => "held",
            Kind::Rebuild => "rebuild",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnCoverage {
    pub project: String,
    pub revision: i64,
    pub content_hash: String,
    pub kind: Kind,
    pub coverage: Coverage,
    pub tier: Tier,
    pub mandatory: usize,
    pub conditional: usize,
    pub recommended: usize,
    pub chars: usize,
    pub writes_held: bool,
    pub hold: Option<HoldEnforcement>,
    pub breached: Vec<String>,
    pub accepted_incomplete: bool,
    pub compacted: bool,
    pub confirmed: bool,
    pub at: String,
}

/// How a held turn was kept from writing. `Engine`: the CLI's own read-only mode, which it
/// enforces (tools left out, a sandbox). `TextOnly`: the provider only *asks* to stay read-only,
/// so the turn ran without the repository at all — no tools, an empty folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum HoldEnforcement {
    Engine,
    TextOnly,
}

pub const TEXT_ONLY_HOLD_NOTE: &str = "This provider cannot be held to read-only, so this turn runs without the repository: answer from what this message carries.";

/// What a held turn may use: the engine's read-only tools, or nothing of the repository when the
/// engine cannot be held to read-only.
pub struct HeldAccess {
    pub allowed_tools: Vec<String>,
    pub text_only: bool,
}

pub fn held_access(planned: &mut Planned, engine: &dyn crate::ai::AiEngine) -> Option<HeldAccess> {
    let how = planned.enforce_hold(engine.enforces_read_only())?;
    let text_only = how == HoldEnforcement::TextOnly;
    let allowed_tools = if text_only { Vec::new() } else { engine.read_only_tools() };
    Some(HeldAccess { allowed_tools, text_only })
}

pub struct Planned {
    pub text: String,
    #[cfg_attr(not(test), allow(dead_code))]
    pub kind: Kind,
    pub hold_writes: bool,
    pub rebuild_session: bool,
    pub pending: Pending,
}

impl Planned {
    /// Says how the hold is enforced on an engine that does (`enforces`) or does not enforce a
    /// read-only run, and returns it: the caller runs the turn so.
    pub fn enforce_hold(&mut self, enforces: bool) -> Option<HoldEnforcement> {
        let how = self.hold_writes.then_some(if enforces { HoldEnforcement::Engine } else { HoldEnforcement::TextOnly });
        if how == Some(HoldEnforcement::TextOnly) {
            self.text.push_str(TEXT_ONLY_HOLD_NOTE);
            self.text.push('\n');
        }
        self.pending.coverage.hold = how;
        how
    }

    /// Files a held turn changed anyway: the hold did not hold, and the person is told.
    pub fn note_breach(&mut self, files: Vec<String>) {
        let held = self.hold_writes;
        if held {
            self.pending.coverage.breached = files;
        }
    }
}

struct DeliveryIdentity {
    provider: String,
    account: String,
}

pub struct Pending {
    conversation: String,
    scope: String,
    identity: DeliveryIdentity,
    resumed: Option<String>,
    kind: Kind,
    held: Held,
    attempt: Option<i64>,
    coverage: TurnCoverage,
}

fn held_from(profile: &Profile, rendered: &Rendered, generation: i64) -> Held {
    let delivered: BTreeSet<&str> = rendered.delivered.iter().map(String::as_str).collect();
    let rules = profile
        .rules
        .iter()
        .filter(|rule| delivered.contains(rule.id.as_str()))
        .map(|rule| (rule.id.clone(), HeldRule { version: rule.version.clone(), hash: rule.hash.clone(), severity: rule.severity, statement: rule.statement.clone(), bucket: rule.bucket }))
        .collect();
    Held { generation, revision: profile.revision, content_hash: profile.content_hash.clone(), complete: rendered.coverage == Coverage::Complete, rules }
}

fn retired_rule(profile: &Profile, id: &str) -> bool {
    let unknown = !profile.known.contains(id);
    let excluded = profile.library.excluded.contains(id);
    let off = profile.turned_off.iter().any(|turned| turned == id);
    unknown || excluded || off
}

fn bucket_label(bucket: Bucket) -> &'static str {
    match bucket {
        Bucket::Mandatory => BUCKET_MANDATORY,
        Bucket::Conditional => BUCKET_CONDITIONAL,
        Bucket::Recommended => BUCKET_RECOMMENDED,
        Bucket::Uncertain => BUCKET_UNCERTAIN,
    }
}

struct Delta {
    text: String,
    opposed: bool,
}

fn delta(profile: &Profile, rendered: &Rendered, held: &Held) -> Delta {
    let now: BTreeMap<&str, &RuleRef> = profile.rules.iter().filter(|rule| rendered.delivered.contains(&rule.id)).map(|rule| (rule.id.as_str(), rule)).collect();
    let mut added = Vec::new();
    let mut changed = Vec::new();
    let mut opposed = false;
    for (id, rule) in &now {
        match held.rules.get(*id) {
            None => added.push(compact_line(rule)),
            Some(before) if before.hash != rule.hash => {
                opposed |= before.severity.opposes(rule.severity);
                changed.push(format!("{} (was {} v{})", compact_line(rule), before.severity.label(), before.version));
            }
            Some(before) if before.bucket != rule.bucket && rule.bucket == Bucket::Mandatory => added.push(compact_line(rule)),
            Some(before) if before.bucket != rule.bucket => changed.push(format!("{} (was {}, now {})", compact_line(rule), bucket_label(before.bucket), bucket_label(rule.bucket))),
            Some(_) => {}
        }
    }
    let superseded: BTreeMap<&str, &str> = profile.superseded.iter().map(|(old, new)| (old.as_str(), new.as_str())).collect();
    let mut replaced = Vec::new();
    let mut retired = Vec::new();
    let mut suspended = Vec::new();
    let mut gone = Vec::new();
    let held_ids: Vec<&String> = held.rules.keys().collect();
    for id in held_ids {
        let still_now = now.contains_key(id.as_str());
        if still_now {
            continue;
        }
        let still_in_profile = profile.rules.iter().find(|rule| &rule.id == id);
        if let Some(by) = superseded.get(id.as_str()) {
            replaced.push(format!("{id} → {by}"));
        } else if let Some(rule) = still_in_profile.filter(|rule| rule.bucket != Bucket::Uncertain) {
            let was = held.rules.get(id).map_or(BUCKET_MANDATORY, |before| bucket_label(before.bucket));
            changed.push(format!("{} (was {was}, now {})", compact_line(rule), bucket_label(rule.bucket)));
        } else if profile.suspended.contains(id) {
            suspended.push(id.clone());
        } else if retired_rule(profile, id) {
            retired.push(id.clone());
        } else {
            gone.push(id.clone());
        }
    }
    let short: String = profile.content_hash.chars().take(HASH_SHOWN).collect();
    let mut text = format!("{UPDATE_HEADER} · {} · r{} replaces r{} · {short}]\n", profile.project_name, profile.revision, held.revision);
    let sections = [(NOW_HEADING, added), (CHANGED_HEADING, changed), (SUPERSEDED_HEADING, replaced), (RETIRED_HEADING, retired), (SUSPENDED_HEADING, suspended), (NO_LONGER_HEADING, gone)];
    for (heading, lines) in sections {
        if lines.is_empty() {
            continue;
        }
        let bullet = lines.iter().map(|line| if line.starts_with("- ") { line.clone() } else { format!("- {line}") }).collect::<Vec<_>>().join("\n");
        text.push_str(&format!("{heading}\n{bullet}\n"));
    }
    if let Coverage::Incomplete { missing } = &rendered.coverage {
        text.push_str(&format!("{INCOMPLETE_NOTE}: {}.\n", missing.join(", ")));
    }
    text.push_str(&format!("Not listed here: {STILL_HOLDS} r{} still holds.\n", held.revision));
    Delta { text, opposed }
}

pub fn plan(inputs: &Inputs, turn: &Turn, profile: &mut Profile, limits: Limits) -> Planned {
    record_revision(inputs, profile);
    let rendered = render(profile, limits);
    let scope = profile.scope_key.clone();
    let conversation = inputs.conversation_id.clone();
    let held = turn.resumed.and_then(|session| {
        let generation = crate::context::said::generation(&conversation, session);
        let key = held_key(&conversation, &scope, turn.provider, turn.account, session);
        HELD.lock().ok().and_then(|held| held.get(&key).cloned()).filter(|held| held.generation == generation)
    });
    let full_size = rendered.text.chars().count();
    let (kind, mut text) = match &held {
        None => (Kind::Full, rendered.text.clone()),
        Some(before) if before.content_hash == profile.content_hash && before.complete == (rendered.coverage == Coverage::Complete) => (Kind::Held, String::new()),
        Some(before) => {
            let change = delta(profile, &rendered, before);
            let too_big = change.text.chars().count() * 100 > full_size * DELTA_MAX_SHARE_PERCENT;
            if change.opposed {
                (Kind::Rebuild, format!("{}{REPLACES_ALL}\n", rendered.text))
            } else if too_big {
                (Kind::Full, format!("{}{REPLACES_ALL}\n", rendered.text))
            } else {
                (Kind::Delta, change.text)
            }
        }
    };
    let missing = match &rendered.coverage {
        Coverage::Incomplete { missing } => missing.clone(),
        Coverage::Complete => Vec::new(),
    };
    let incomplete = !missing.is_empty();
    let accepted = inputs.accepted_incomplete.as_ref().is_some_and(|accepted| missing.iter().all(|id| accepted.contains(id)));
    let hold_writes = incomplete && inputs.strict && turn.writes && !accepted;
    if hold_writes {
        text.push_str(HOLD_NOTE);
        text.push('\n');
    }
    let generation = turn.resumed.map_or(0, |session| crate::context::said::generation(&conversation, session));
    let new_held = match (&held, kind) {
        (Some(before), Kind::Held) => before.clone(),
        _ => held_from(profile, &rendered, generation),
    };
    let attempt = (kind != Kind::Held).then(|| {
        crate::ai_usage::with_conn(|conn| {
            let row = super::store::DeliveryRow {
                workspace: &inputs.workspace_id,
                conversation: &conversation,
                scope: &scope,
                provider: turn.provider,
                account: turn.account,
                session: turn.resumed.unwrap_or_default(),
                generation,
                revision: profile.revision,
                kind: kind.label(),
                rules: rendered.delivered.len(),
                chars: text.chars().count(),
                missing: &missing,
            };
            super::store::record_attempt(conn, &row).ok()
        })
        .flatten()
    });
    let coverage = TurnCoverage {
        project: profile.project_name.clone(),
        revision: profile.revision,
        content_hash: profile.content_hash.clone(),
        kind,
        coverage: rendered.coverage.clone(),
        tier: rendered.tier,
        mandatory: profile.in_bucket(Bucket::Mandatory).count(),
        conditional: profile.in_bucket(Bucket::Conditional).count(),
        recommended: profile.in_bucket(Bucket::Recommended).count(),
        chars: text.chars().count(),
        writes_held: hold_writes,
        hold: None,
        breached: Vec::new(),
        accepted_incomplete: incomplete && accepted && turn.writes,
        compacted: false,
        confirmed: false,
        at: crate::harness::now(),
    };
    let rebuild_session = kind == Kind::Rebuild;
    let identity = DeliveryIdentity { provider: turn.provider.to_string(), account: turn.account.to_string() };
    let pending = Pending { conversation, scope, identity, resumed: turn.resumed.map(str::to_string), kind, held: new_held, attempt: attempt.flatten(), coverage };
    Planned { text, kind, hold_writes, rebuild_session, pending }
}

fn record_revision(inputs: &Inputs, profile: &mut Profile) {
    let refs: Vec<serde_json::Value> = profile.rules.iter().map(|rule| serde_json::json!({ "id": rule.id, "version": rule.version, "hash": rule.hash, "bucket": rule.bucket })).collect();
    let refs_text = serde_json::to_string(&refs).unwrap_or_default();
    let keep: Vec<String> = last_turn(&inputs.conversation_id).map(|turn| turn.content_hash).into_iter().collect();
    let recorded = crate::ai_usage::with_conn(|conn| {
        let new = super::store::NewRevision {
            conversation: &inputs.conversation_id,
            scope: &profile.scope_key,
            content_hash: &profile.content_hash,
            evidence_hash: &profile.evidence_hash,
            refs: &refs_text,
            coverage: "",
            keep_hashes: &keep,
        };
        super::store::record_revision(conn, &new).ok()
    })
    .flatten();
    profile.revision = recorded.unwrap_or(profile.revision);
}

pub fn settle(pending: Pending, answered: Option<&str>, settled: crate::context::said::Settled) {
    let Pending { conversation, scope, identity, resumed, kind, mut held, attempt, mut coverage } = pending;
    let answered = answered.filter(|session| !session.trim().is_empty());
    let same_session = answered.is_some() && answered == resumed.as_deref();
    let needs_same = matches!(kind, Kind::Delta | Kind::Held);
    let lost = settled.compacted || (needs_same && answered.is_some() && !same_session);
    let status = if lost { super::store::LOST } else { super::store::CONFIRMED };
    if let Some(session) = answered {
        let key = held_key(&conversation, &scope, &identity.provider, &identity.account, session);
        if let Ok(mut map) = HELD.lock() {
            if map.len() >= MAX_HELD {
                map.clear();
            }
            if lost {
                map.remove(&key);
            } else {
                held.generation = crate::context::said::generation(&conversation, session);
                map.insert(key, held);
            }
        }
    }
    if let Some(id) = attempt {
        let _ = crate::ai_usage::with_conn(|conn| super::store::settle_attempt(conn, id, answered, status));
    }
    coverage.compacted = settled.compacted;
    coverage.confirmed = !lost;
    remember_last(conversation, coverage);
}

/// A turn that stopped, failed or ran out of quota: its delivery is lost (nothing is held), and
/// what it was given and whether its hold held stay visible as the conversation's last turn.
pub fn abandon(pending: Pending) {
    if let Some(id) = pending.attempt {
        let _ = crate::ai_usage::with_conn(|conn| super::store::settle_attempt(conn, id, None, super::store::LOST));
    }
    remember_last(pending.conversation, pending.coverage);
}

fn remember_last(conversation: String, coverage: TurnCoverage) {
    if let Ok(mut last) = LAST_TURN.lock() {
        if last.len() >= MAX_HELD {
            last.clear();
        }
        last.insert(conversation, coverage);
    }
}

pub fn last_turn(conversation: &str) -> Option<TurnCoverage> {
    LAST_TURN.lock().ok()?.get(conversation).cloned()
}

pub fn handoff_note(conversation: &str) -> Option<String> {
    let turn = last_turn(conversation)?;
    let coverage = match &turn.coverage {
        Coverage::Complete => "complete".to_string(),
        Coverage::Incomplete { missing } => format!("incomplete (missing {})", missing.join(", ")),
    };
    let short: String = turn.content_hash.chars().take(HASH_SHOWN).collect();
    Some(format!(
        "HDP normative profile of {} r{} ({short}): {} mandatory, {} conditional, {} recommended; coverage {coverage}{}. A new session receives the profile again on its first turn.",
        turn.project,
        turn.revision,
        turn.mandatory,
        turn.conditional,
        turn.recommended,
        if turn.compacted { "; the last session was compacted after it was delivered" } else { "" }
    ))
}

/// What a restart leaves of this conversation's sessions: nothing, since what each session was
/// given is kept in the process alone.
#[cfg(test)]
fn restart_forgets(conversation: &str) {
    let prefix = format!("{conversation}{KEY_SEPARATOR}");
    if let Ok(mut map) = HELD.lock() {
        map.retain(|key, _| !key.starts_with(&prefix));
    }
}

#[cfg(test)]
mod tests;
