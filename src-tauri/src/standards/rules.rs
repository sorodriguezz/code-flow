use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::Standard;

pub const RULES_FIELD: &str = "rules";
const CONTRACT_JSON: &str = include_str!("unit-contract.json");
const DATE_FORMAT: &str = "%Y-%m-%d";
const HTTP_PREFIX: &str = "http://";
const HTTPS_PREFIX: &str = "https://";
const PACKAGE_SEPARATOR: char = '@';
const SIGNALS_CONDITION: &str = "signals";
const STACK_PREFIX: &str = "stack:";
const PACKAGE_PREFIX: &str = "package:";
const FILE_PREFIX: &str = "file:";
const OPERATION_PREFIX: &str = "operation:";
const STATUS_FIELD: &str = "status";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ContractFile {
    rules: RuleContract,
    verifiers: BTreeMap<String, Verifier>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RuleContract {
    pub id_pattern: String,
    pub statement_advised_chars: usize,
    pub statement_max_chars: usize,
    pub rationale_max_chars: usize,
    pub max_rules_per_standard: usize,
    pub review_note_max_chars: usize,
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Verifier {
    pub kind: VerifierKind,
    pub scope: VerifierScope,
    pub demonstrates: bool,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VerifierKind {
    Check,
    Policy,
    Diagnostic,
    Structural,
    Contextual,
}

#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum VerifierScope {
    Symbol,
    File,
    Module,
    Repository,
    System,
}

struct Loaded {
    contract: RuleContract,
    verifiers: BTreeMap<String, Verifier>,
    id_pattern: regex::Regex,
}

static LOADED: LazyLock<Loaded> = LazyLock::new(|| {
    let file: ContractFile = serde_json::from_str(CONTRACT_JSON).expect("unit-contract.json is valid");
    let id_pattern = regex::Regex::new(&file.rules.id_pattern).expect("the rule id pattern is a valid regex");
    Loaded { contract: file.rules, verifiers: file.verifiers, id_pattern }
});

pub fn contract() -> &'static RuleContract {
    &LOADED.contract
}

pub fn verifier(id: &str) -> Option<&'static Verifier> {
    LOADED.verifiers.get(id)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Severity {
    Must,
    MustNot,
    Should,
    ShouldNot,
    May,
}

impl Severity {
    pub fn mandatory(self) -> bool {
        matches!(self, Severity::Must | Severity::MustNot)
    }

    pub fn label(self) -> &'static str {
        match self {
            Severity::Must => "MUST",
            Severity::MustNot => "MUST NOT",
            Severity::Should => "SHOULD",
            Severity::ShouldNot => "SHOULD NOT",
            Severity::May => "MAY",
        }
    }

    pub fn opposes(self, other: Severity) -> bool {
        matches!((self, other), (Severity::Must, Severity::MustNot) | (Severity::MustNot, Severity::Must))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Authority {
    Invariant,
    Policy,
    Convention,
    Recommendation,
    Preference,
}

impl Authority {
    pub fn rank(self) -> u8 {
        match self {
            Authority::Invariant => 4,
            Authority::Policy => 3,
            Authority::Convention => 2,
            Authority::Recommendation => 1,
            Authority::Preference => 0,
        }
    }

    #[cfg(test)]
    pub fn repository_may_relax(self) -> bool {
        matches!(self, Authority::Convention | Authority::Recommendation | Authority::Preference)
    }

    pub fn label(self) -> &'static str {
        match self {
            Authority::Invariant => "invariant",
            Authority::Policy => "policy",
            Authority::Convention => "convention",
            Authority::Recommendation => "recommendation",
            Authority::Preference => "preference",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VerificationMode {
    Static,
    Dynamic,
    Test,
    Architecture,
    Contextual,
    Manual,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Coverage {
    Full,
    Partial,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Specification,
    Official,
    Rfc,
    Standard,
    Paper,
    Repository,
    Literature,
    Codeflow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceStatus {
    Verified,
    Unverified,
    Policy,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Applicability {
    #[serde(default)]
    pub all: Vec<String>,
    #[serde(default)]
    pub any: Vec<String>,
    #[serde(default)]
    pub none: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuleException {
    pub id: String,
    pub when: String,
    pub requires: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Verification {
    pub mode: VerificationMode,
    #[serde(default)]
    pub verifiers: Vec<String>,
    pub coverage: Coverage,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    #[serde(default)]
    pub url: Option<String>,
    pub title: String,
    pub kind: SourceKind,
    pub claim: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub reviewed_at: Option<String>,
    pub status: SourceStatus,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RuleStatus {
    #[default]
    Active,
    Suspended,
}

impl RuleStatus {
    pub fn is_active(&self) -> bool {
        *self == RuleStatus::Active
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ReviewBasis {
    VerifiedSource,
    CodeflowConvention,
    ProjectPolicy,
    JustifiedRecommendation,
    PendingVerification,
    Incorrect,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReviewOutcome {
    Confirmed,
    Corrected,
    Downgraded,
    Suspended,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Review {
    pub reviewed_at: String,
    pub basis: ReviewBasis,
    pub outcome: ReviewOutcome,
    pub note: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub version: String,
    pub severity: Severity,
    pub authority: Authority,
    pub statement: String,
    pub rationale: String,
    #[serde(default)]
    pub applies: Applicability,
    #[serde(default)]
    pub exceptions: Vec<RuleException>,
    #[serde(default)]
    pub related: Vec<String>,
    #[serde(default)]
    pub supersedes: Vec<String>,
    #[serde(default)]
    pub conflicts: Vec<String>,
    pub verification: Verification,
    pub sources: Vec<Source>,
    #[serde(default, skip_serializing_if = "RuleStatus::is_active")]
    pub status: RuleStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<Review>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub enum Condition {
    Stack(String),
    Package { name: String, requirement: String },
    File(String),
    Operation(String),
    Signals,
}

impl Condition {
    pub fn parse(text: &str) -> Result<Condition, String> {
        let text = text.trim();
        if text == SIGNALS_CONDITION {
            return Ok(Condition::Signals);
        }
        if let Some(tag) = text.strip_prefix(STACK_PREFIX).filter(|tag| !tag.trim().is_empty()) {
            return Ok(Condition::Stack(tag.trim().to_lowercase()));
        }
        if let Some(glob) = text.strip_prefix(FILE_PREFIX).filter(|glob| !glob.trim().is_empty()) {
            let compiled = globset::Glob::new(glob.trim());
            return compiled.map(|_| Condition::File(glob.trim().to_string())).map_err(|error| format!("condition «{text}»: {error}"));
        }
        if let Some(operation) = text.strip_prefix(OPERATION_PREFIX) {
            let known = super::operations::known(operation.trim());
            return if known { Ok(Condition::Operation(operation.trim().to_string())) } else { Err(format!("condition «{text}» names an unknown operation")) };
        }
        if let Some(package) = text.strip_prefix(PACKAGE_PREFIX) {
            let (name, requirement) = package.split_once(PACKAGE_SEPARATOR).ok_or_else(|| format!("condition «{text}» needs package:<name>@<semver range>"))?;
            let parsed = semver::VersionReq::parse(requirement.trim());
            let valid_name = !name.trim().is_empty();
            return match (valid_name, parsed) {
                (true, Ok(_)) => Ok(Condition::Package { name: name.trim().to_string(), requirement: requirement.trim().to_string() }),
                _ => Err(format!("condition «{text}» needs a package name and a valid SemVer range")),
            };
        }
        Err(format!("condition «{text}» is not one of stack:, package:, file:, operation: or signals"))
    }
}

impl Rule {
    pub fn conditions(&self) -> (Vec<Condition>, Vec<Condition>, Vec<Condition>) {
        let parse_all = |items: &[String]| items.iter().filter_map(|item| Condition::parse(item).ok()).collect::<Vec<_>>();
        (parse_all(&self.applies.all), parse_all(&self.applies.any), parse_all(&self.applies.none))
    }

    pub fn content_hash(&self) -> String {
        let mut normative = json!({
            "id": self.id,
            "version": self.version,
            "severity": self.severity,
            "authority": self.authority,
            "statement": self.statement,
            "applies": self.applies,
            "exceptions": self.exceptions,
            "supersedes": self.supersedes,
            "conflicts": self.conflicts,
        });
        let suspended = !self.status.is_active();
        if suspended {
            normative[STATUS_FIELD] = json!(self.status);
        }
        let canonical = canonical_json(&normative);
        crate::harness::sha256(canonical.as_bytes())
    }

    pub fn suspended(&self) -> bool {
        !self.status.is_active()
    }

    fn review_problems(&self) -> Vec<String> {
        let mut problems = Vec::new();
        let suspended = self.suspended();
        let Some(review) = &self.review else {
            if suspended {
                problems.push(format!("{}: a suspended rule needs a review that says why", self.id));
            }
            return problems;
        };
        let date_valid = chrono::NaiveDate::parse_from_str(&review.reviewed_at, DATE_FORMAT).is_ok();
        if !date_valid {
            problems.push(format!("{}: review reviewed_at must be YYYY-MM-DD", self.id));
        }
        let note_chars = review.note.trim().chars().count();
        if note_chars == 0 || note_chars > contract().review_note_max_chars {
            problems.push(format!("{}: review note is {note_chars} chars (1..{})", self.id, contract().review_note_max_chars));
        }
        let suspended_outcome = review.outcome == ReviewOutcome::Suspended;
        if suspended != suspended_outcome {
            problems.push(format!("{}: status suspended and review outcome suspended go together", self.id));
        }
        if review.basis == ReviewBasis::Incorrect && !suspended {
            problems.push(format!("{}: a rule reviewed as incorrect must be suspended", self.id));
        }
        let critical = self.severity.mandatory() && matches!(self.authority, Authority::Invariant | Authority::Policy);
        if review.basis == ReviewBasis::PendingVerification && critical && !suspended {
            problems.push(format!("{}: an unverified technical claim cannot be a {} of {} authority", self.id, self.severity.label(), self.authority.label()));
        }
        let has_verified = self.sources.iter().any(|source| source.status == SourceStatus::Verified);
        if review.basis == ReviewBasis::VerifiedSource && !has_verified {
            problems.push(format!("{}: review basis verified-source needs a verified source", self.id));
        }
        problems
    }

    pub fn problems(&self) -> Vec<String> {
        let contract = contract();
        let mut problems = Vec::new();
        let id_valid = LOADED.id_pattern.is_match(&self.id);
        if !id_valid {
            problems.push(format!("rule id «{}» must match {}", self.id, contract.id_pattern));
        }
        let version = semver::Version::parse(&self.version);
        if version.is_err() {
            problems.push(format!("{}: version «{}» is not SemVer", self.id, self.version));
        }
        let statement_chars = self.statement.trim().chars().count();
        if statement_chars == 0 || statement_chars > contract.statement_max_chars {
            problems.push(format!("{}: statement is {statement_chars} chars (1..{})", self.id, contract.statement_max_chars));
        }
        let rationale_chars = self.rationale.trim().chars().count();
        if rationale_chars == 0 || rationale_chars > contract.rationale_max_chars {
            problems.push(format!("{}: rationale is {rationale_chars} chars (1..{})", self.id, contract.rationale_max_chars));
        }
        let authority_fits = if self.severity.mandatory() {
            !matches!(self.authority, Authority::Recommendation | Authority::Preference)
        } else {
            !matches!(self.authority, Authority::Invariant | Authority::Policy)
        };
        if !authority_fits {
            problems.push(format!("{}: a {} rule cannot have {} authority", self.id, self.severity.label(), self.authority.label()));
        }
        let conditions = self.applies.all.iter().chain(&self.applies.any).chain(&self.applies.none);
        for condition in conditions {
            if let Err(problem) = Condition::parse(condition) {
                problems.push(format!("{}: {problem}", self.id));
            }
        }
        let mut exception_ids = BTreeSet::new();
        for exception in &self.exceptions {
            let complete = !exception.id.trim().is_empty() && !exception.when.trim().is_empty() && !exception.requires.trim().is_empty();
            if !complete {
                problems.push(format!("{}: an exception needs id, when and requires", self.id));
            }
            if !exception_ids.insert(exception.id.as_str()) {
                problems.push(format!("{}: exception «{}» repeats", self.id, exception.id));
            }
        }
        for verifier_id in &self.verification.verifiers {
            if verifier(verifier_id).is_none() {
                problems.push(format!("{}: verifier «{verifier_id}» is not in the contract", self.id));
            }
        }
        if self.sources.is_empty() {
            problems.push(format!("{}: at least one source", self.id));
        }
        for source in &self.sources {
            problems.extend(source_problems(&self.id, source));
        }
        if self.supersedes.contains(&self.id) || self.related.contains(&self.id) || self.conflicts.contains(&self.id) {
            problems.push(format!("{}: a rule cannot relate to itself", self.id));
        }
        problems.extend(self.review_problems());
        problems
    }

    pub fn advisories(&self) -> Vec<String> {
        let advised = contract().statement_advised_chars;
        let chars = self.statement.trim().chars().count();
        if chars > advised {
            vec![format!("{}: statement is {chars} chars, above the advised {advised}", self.id)]
        } else {
            Vec::new()
        }
    }
}

fn source_problems(rule: &str, source: &Source) -> Vec<String> {
    let mut problems = Vec::new();
    if source.title.trim().is_empty() || source.claim.trim().is_empty() {
        problems.push(format!("{rule}: a source needs a title and the claim it supports"));
    }
    let own = source.kind == SourceKind::Codeflow;
    let url = source.url.as_deref().unwrap_or_default();
    let has_url = url.starts_with(HTTPS_PREFIX) || url.starts_with(HTTP_PREFIX);
    if !own && !has_url {
        problems.push(format!("{rule}: an external source needs an http(s) url"));
    }
    if own && source.status != SourceStatus::Policy {
        problems.push(format!("{rule}: a CodeFlow source is policy, not a verified reference"));
    }
    if !own && source.status == SourceStatus::Policy {
        problems.push(format!("{rule}: only a CodeFlow source has policy status"));
    }
    let reviewed = source.reviewed_at.as_deref().map(|date| chrono::NaiveDate::parse_from_str(date, DATE_FORMAT));
    let reviewed_valid = reviewed.as_ref().is_some_and(Result::is_ok);
    if source.status == SourceStatus::Verified && !reviewed_valid {
        problems.push(format!("{rule}: a verified source needs reviewed_at as YYYY-MM-DD"));
    }
    problems
}

pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<&String, &Value> = map.iter().collect();
            let fields: Vec<String> = sorted.into_iter().map(|(key, value)| {
                let key_text = Value::String(key.clone()).to_string();
                let value_text = canonical_json(value);
                format!("{key_text}:{value_text}")
            }).collect();
            format!("{{{}}}", fields.join(","))
        }
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(canonical_json).collect();
            format!("[{}]", parts.join(","))
        }
        other => other.to_string(),
    }
}

pub fn parse_rules(meta: &Value) -> Result<Vec<Rule>, String> {
    let Some(raw) = meta.get(RULES_FIELD) else { return Ok(Vec::new()) };
    let rules: Vec<Rule> = serde_json::from_value(raw.clone()).map_err(|error| format!("rules: {error}"))?;
    let limit = contract().max_rules_per_standard;
    if rules.len() > limit {
        return Err(format!("a standard holds at most {limit} rules"));
    }
    let mut problems: Vec<String> = rules.iter().flat_map(Rule::problems).collect();
    let mut ids = BTreeSet::new();
    for rule in &rules {
        if !ids.insert(rule.id.as_str()) {
            problems.push(format!("rule id «{}» repeats in this standard", rule.id));
        }
    }
    if problems.is_empty() {
        Ok(rules)
    } else {
        Err(problems.join("; "))
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryProblems {
    pub errors: Vec<String>,
    pub advisories: Vec<String>,
    pub excluded: BTreeSet<String>,
}

pub fn library_problems(standards: &[Standard]) -> LibraryProblems {
    let mut out = LibraryProblems::default();
    let mut owners: BTreeMap<&str, &str> = BTreeMap::new();
    for standard in standards {
        for rule in &standard.rules {
            if let Some(first) = owners.insert(rule.id.as_str(), standard.id.as_str()) {
                out.errors.push(format!("rule id «{}» is declared by both {first} and {}", rule.id, standard.id));
                out.excluded.insert(rule.id.clone());
            }
            out.advisories.extend(rule.advisories());
        }
        let has_rules = !standard.rules.is_empty();
        let domain_missing = standard.domain.trim().is_empty();
        if has_rules && domain_missing {
            out.errors.push(format!("{} declares rules without a domain", standard.id));
        }
    }
    let rules: Vec<&Rule> = standards.iter().flat_map(|standard| standard.rules.iter()).collect();
    for rule in &rules {
        let references = rule.related.iter().map(|id| ("related", id)).chain(rule.supersedes.iter().map(|id| ("supersedes", id))).chain(rule.conflicts.iter().map(|id| ("conflicts", id)));
        for (relation, target) in references {
            if !owners.contains_key(target.as_str()) {
                out.errors.push(format!("{} {relation} «{target}», which no standard declares", rule.id));
                out.excluded.insert(rule.id.clone());
            }
        }
    }
    let graph: BTreeMap<&str, Vec<&str>> = rules.iter().map(|rule| (rule.id.as_str(), rule.supersedes.iter().map(String::as_str).collect())).collect();
    for rule in &rules {
        let cycle = supersession_cycle(&graph, rule.id.as_str());
        if cycle {
            out.errors.push(format!("{} is part of a supersession cycle", rule.id));
            out.excluded.insert(rule.id.clone());
        }
    }
    out
}

fn supersession_cycle(graph: &BTreeMap<&str, Vec<&str>>, start: &str) -> bool {
    let mut stack: Vec<&str> = graph.get(start).cloned().unwrap_or_default();
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    while let Some(next) = stack.pop() {
        if next == start {
            return true;
        }
        if seen.insert(next) {
            let further = graph.get(next).cloned().unwrap_or_default();
            stack.extend(further);
        }
    }
    false
}

pub fn library_hash(standards: &[Standard]) -> String {
    let mut hashes: Vec<String> = standards.iter().flat_map(|standard| standard.rules.iter().map(Rule::content_hash)).collect();
    hashes.sort();
    let joined = hashes.join("\n");
    crate::harness::sha256(joined.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &str = r#"{
        "id": "HDP-TEST-900", "version": "1.0.0", "severity": "MUST_NOT", "authority": "invariant",
        "statement": "No borres una prueba para que el cambio pase.", "rationale": "Borrar la prueba oculta la regresión.",
        "applies": { "any": ["operation:tests"] },
        "exceptions": [{ "id": "obsolete", "when": "la prueba cubre código eliminado a pedido", "requires": "la petición lo dice" }],
        "verification": { "mode": "static", "verifiers": ["policy:TEST-004"], "coverage": "partial" },
        "sources": [{ "title": "Política de CodeFlow", "kind": "codeflow", "claim": "regla propia", "status": "policy" }]
    }"#;

    fn rule(text: &str) -> Rule {
        serde_json::from_str(text).unwrap()
    }

    #[test]
    fn a_complete_rule_has_no_problems_and_a_stable_hash() {
        let first = rule(VALID);
        assert!(first.problems().is_empty(), "{:?}", first.problems());
        let mut reordered: Value = serde_json::from_str(VALID).unwrap();
        let object = reordered.as_object_mut().unwrap();
        let statement = object.remove("statement").unwrap();
        object.insert("statement".into(), statement);
        let second: Rule = serde_json::from_value(reordered).unwrap();
        assert_eq!(first.content_hash(), second.content_hash(), "field order does not change the hash");
        let mut reworded = first.clone();
        reworded.rationale = "Otra justificación.".into();
        assert_eq!(first.content_hash(), reworded.content_hash(), "the rationale is not what the model is given");
        let mut spaced = first.clone();
        spaced.statement = "No borres  una prueba para que el cambio pase.".into();
        assert_ne!(first.content_hash(), spaced.content_hash(), "whitespace inside the statement is content");
    }

    #[test]
    fn a_rule_that_breaks_the_contract_says_how() {
        let mut broken = rule(VALID);
        broken.id = "TEST-1".into();
        broken.version = "1".into();
        broken.authority = Authority::Recommendation;
        broken.applies.all = vec!["operation:teleport".into(), "package:tokio@>>1".into()];
        broken.verification.verifiers = vec!["structural:nothing".into()];
        broken.sources[0].kind = SourceKind::Official;
        let problems = broken.problems().join("\n");
        for expected in ["must match", "not SemVer", "cannot have recommendation authority", "unknown operation", "valid SemVer range", "not in the contract", "needs an http(s) url", "only a CodeFlow source"] {
            assert!(problems.contains(expected), "{expected} missing in:\n{problems}");
        }
    }

    fn reviewed(basis: ReviewBasis, outcome: ReviewOutcome) -> Rule {
        let mut reviewed = rule(VALID);
        reviewed.review = Some(Review { reviewed_at: "2026-12-09".into(), basis, outcome, note: "Revisada.".into() });
        reviewed
    }

    #[test]
    fn a_review_is_held_to_what_its_basis_claims() {
        assert!(reviewed(ReviewBasis::ProjectPolicy, ReviewOutcome::Confirmed).problems().is_empty());
        let mut unreviewed = rule(VALID);
        unreviewed.status = RuleStatus::Suspended;
        assert!(unreviewed.problems().join("\n").contains("needs a review that says why"));
        let incorrect = reviewed(ReviewBasis::Incorrect, ReviewOutcome::Corrected);
        assert!(incorrect.problems().join("\n").contains("must be suspended"));
        let unproven = reviewed(ReviewBasis::PendingVerification, ReviewOutcome::Corrected);
        assert!(unproven.problems().join("\n").contains("unverified technical claim cannot be a MUST NOT"), "{:?}", unproven.problems());
        let mut parked = reviewed(ReviewBasis::PendingVerification, ReviewOutcome::Suspended);
        parked.status = RuleStatus::Suspended;
        assert!(parked.problems().is_empty(), "{:?}", parked.problems());
        let mut advisory = reviewed(ReviewBasis::PendingVerification, ReviewOutcome::Downgraded);
        advisory.severity = Severity::Should;
        advisory.authority = Authority::Recommendation;
        assert!(advisory.problems().is_empty(), "a SHOULD may wait for its source: {:?}", advisory.problems());
        let half = reviewed(ReviewBasis::ProjectPolicy, ReviewOutcome::Suspended);
        assert!(half.problems().join("\n").contains("go together"));
        let unsourced = reviewed(ReviewBasis::VerifiedSource, ReviewOutcome::Confirmed);
        assert!(unsourced.problems().join("\n").contains("needs a verified source"));
        let mut long = reviewed(ReviewBasis::ProjectPolicy, ReviewOutcome::Confirmed);
        if let Some(review) = long.review.as_mut() {
            review.note = "n".repeat(contract().review_note_max_chars + 1);
            review.reviewed_at = "ayer".into();
        }
        let problems = long.problems().join("\n");
        assert!(problems.contains("review note is") && problems.contains("YYYY-MM-DD"), "{problems}");
        assert_ne!(parked.content_hash(), rule(VALID).content_hash(), "suspending is a change of what is delivered");
        assert_eq!(reviewed(ReviewBasis::ProjectPolicy, ReviewOutcome::Confirmed).content_hash(), rule(VALID).content_hash(), "a review is not an obligation");
    }

    #[test]
    fn every_shipped_rule_was_reviewed_and_no_critical_one_rests_on_an_unverified_claim() {
        let library = super::super::catalog_in(std::path::Path::new("/nonexistent"));
        let rules: Vec<&Rule> = library.iter().flat_map(|standard| standard.rules.iter()).collect();
        assert!(!rules.is_empty());
        for rule in &rules {
            assert!(rule.review.is_some(), "{} has no review", rule.id);
            assert!(rule.problems().is_empty(), "{}: {:?}", rule.id, rule.problems());
        }
        let found = library_problems(&library);
        assert!(found.errors.is_empty(), "{:?}", found.errors);
    }

    #[test]
    fn a_long_statement_is_advised_against_and_one_past_the_cap_is_refused() {
        let contract = contract();
        let mut advised = rule(VALID);
        advised.statement = "a".repeat(contract.statement_advised_chars + 1);
        assert!(advised.problems().is_empty(), "{:?}", advised.problems());
        assert_eq!(advised.advisories().len(), 1);
        let mut capped = rule(VALID);
        capped.statement = "a".repeat(contract.statement_max_chars + 1);
        assert!(capped.problems().iter().any(|problem| problem.contains("statement is")), "{:?}", capped.problems());
        assert!(rule(VALID).advisories().is_empty());
    }

    #[test]
    fn the_library_check_finds_duplicates_dangling_references_and_supersession_cycles() {
        let mut first = rule(VALID);
        first.id = "HDP-TEST-901".into();
        first.supersedes = vec!["HDP-TEST-902".into()];
        let mut second = rule(VALID);
        second.id = "HDP-TEST-902".into();
        second.supersedes = vec!["HDP-TEST-901".into()];
        second.related = vec!["HDP-TEST-999".into()];
        let duplicate = first.clone();
        let standard = |id: &str, rules: Vec<Rule>| {
            let mut standard = super::super::parse("---\nid: placeholder\ntitle: t\ndescription: d\n---\nbody\n").unwrap();
            standard.id = id.into();
            standard.domain = "testing".into();
            standard.rules = rules;
            standard
        };
        let library = vec![standard("one", vec![first, second]), standard("two", vec![duplicate])];
        let found = library_problems(&library);
        let errors = found.errors.join("\n");
        assert!(errors.contains("declared by both one and two"), "{errors}");
        assert!(errors.contains("related «HDP-TEST-999»"), "{errors}");
        assert!(errors.contains("HDP-TEST-901 is part of a supersession cycle"), "{errors}");
        assert!(found.excluded.contains("HDP-TEST-902"));
    }
}
