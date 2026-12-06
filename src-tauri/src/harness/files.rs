//! HDP's files in a repository, read and written exactly as HDP reads and writes them
//! (`apiVersion: hdp.io/v1`): the quality profile (`.harness/quality.yaml`), a task specification,
//! and the parts of `harness.yaml` this module implements. A file of another `apiVersion`, or of
//! the right one with a field of the wrong shape, is refused with what is wrong — never guessed at,
//! because a repository prepared for HDP has to mean the same thing here. `COMPAT.md` lists them.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{Refusal, Result};

pub const API_VERSION: &str = "hdp.io/v1";
pub const PROFILE_PATH: &str = ".harness/quality.yaml";

pub const RISKS: [&str; 4] = ["low", "medium", "high", "critical"];

/// Where `risk` sits in HDP's order; an unknown word sorts as `low`.
pub fn risk_rank(risk: &str) -> usize {
    RISKS.iter().position(|r| *r == risk).unwrap_or(0)
}

// --------------------------------------------------------------------------------------- profile

fn default_gate() -> String {
    "G1".into()
}
fn default_severity() -> String {
    "blocking".into()
}
fn default_required_from() -> String {
    "low".into()
}
fn default_timeout() -> u64 {
    300
}
fn default_max_mutants() -> usize {
    50
}
fn default_minimum_score() -> f64 {
    100.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ratchet {
    pub pattern: String,
}

/// One check of a profile. `kind` is `command` (the default) or `mutation`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualityCheck {
    pub id: String,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default = "default_gate")]
    pub gate: String,
    /// `blocking` checks are mandatory; `warning` and `advisory` never block.
    #[serde(default = "default_severity")]
    pub severity: String,
    /// Lowest task risk at which the check applies.
    #[serde(default = "default_required_from")]
    pub required_from: String,
    /// Verification capabilities this check gives evidence for (`unit`, `boundary`, …).
    #[serde(default)]
    pub provides: Vec<String>,
    #[serde(default = "default_timeout")]
    pub timeout_seconds: u64,
    // command
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub ratchet: Option<Ratchet>,
    // mutation
    #[serde(default)]
    pub targets: Vec<String>,
    #[serde(default)]
    pub test_command: Option<String>,
    #[serde(default = "default_max_mutants")]
    pub max_mutants: usize,
    #[serde(default = "default_minimum_score")]
    pub minimum_score: f64,
}

impl QualityCheck {
    pub fn is_mutation(&self) -> bool {
        self.kind.as_deref() == Some("mutation")
    }

    pub fn mandatory(&self) -> bool {
        self.severity == "blocking"
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Environment {
    /// Ignored paths of the working tree linked into the candidate copy, e.g. `node_modules`.
    #[serde(default)]
    pub link: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QualityProfile {
    #[serde(default)]
    pub api_version: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
    #[serde(default)]
    pub environment: Environment,
    pub checks: Vec<QualityCheck>,
}

/// A profile from its YAML text, checked as HDP checks it.
pub fn parse_profile(text: &str) -> Result<QualityProfile> {
    let value = yaml_value(text, PROFILE_PATH)?;
    expect_header(&value, "QualityProfile", PROFILE_PATH)?;
    let profile: QualityProfile = serde_json::from_value(value)
        .map_err(|e| Refusal::new(format!("invalid quality profile ({PROFILE_PATH}): {e}")))?;
    let mut issues = Vec::new();
    if profile.checks.is_empty() {
        issues.push("checks: at least one check is needed".to_string());
    }
    let mut seen = std::collections::HashSet::new();
    for check in &profile.checks {
        if !seen.insert(check.id.as_str()) {
            issues.push(format!("duplicate check id \"{}\"", check.id));
        }
        if !["G1", "G2", "G3", "G4", "G5"].contains(&check.gate.as_str()) {
            issues.push(format!("check \"{}\": gate must be G1–G5", check.id));
        }
        if !["blocking", "warning", "advisory"].contains(&check.severity.as_str()) {
            issues.push(format!("check \"{}\": severity must be blocking, warning or advisory", check.id));
        }
        if !RISKS.contains(&check.required_from.as_str()) {
            issues.push(format!("check \"{}\": requiredFrom must be low, medium, high or critical", check.id));
        }
        match check.kind.as_deref() {
            None | Some("command") => {
                if check.command.as_deref().is_none_or(|c| c.trim().is_empty()) {
                    issues.push(format!("check \"{}\": command is required", check.id));
                }
                if let Some(ratchet) = &check.ratchet {
                    match regex::Regex::new(&ratchet.pattern) {
                        Ok(re) if re.captures_len() < 2 => {
                            issues.push(format!("check \"{}\": invalid ratchet pattern: it needs one capture group for the number", check.id))
                        }
                        Ok(_) => {}
                        Err(e) => issues.push(format!("check \"{}\": invalid ratchet pattern: {e}", check.id)),
                    }
                }
            }
            Some("mutation") => {
                if check.targets.is_empty() {
                    issues.push(format!("check \"{}\": targets are required", check.id));
                }
                if check.test_command.as_deref().is_none_or(|c| c.trim().is_empty()) {
                    issues.push(format!("check \"{}\": testCommand is required", check.id));
                }
            }
            Some(other) => issues.push(format!("check \"{}\": unknown kind \"{other}\"", check.id)),
        }
    }
    if issues.is_empty() {
        Ok(profile)
    } else {
        Err(Refusal::new(format!("invalid quality profile ({PROFILE_PATH}):\n- {}", issues.join("\n- "))))
    }
}

/// Where a repository's quality profile is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ProfileWhere {
    /// `.harness/quality.yaml` in the working copy, as HDP on its own keeps it: a team that
    /// committed one has it read as it is.
    Repository,
    /// In CodeFlow's own data, out of the working copy: never committed, never pushed.
    Codeflow,
}

/// The file CodeFlow keeps `root`'s profile in, under `base`. Keyed by the repository's shared git
/// directory, so a team's worktrees of the repository read the same profile as its checkout; a
/// folder without git is keyed by itself.
pub fn local_profile_path_in(base: &Path, root: &Path) -> PathBuf {
    let key_dir = crate::git_exclude::common_git_dir(root).or_else(|| root.canonicalize().ok()).unwrap_or_else(|| root.to_path_buf());
    let key = super::sha256(key_dir.to_string_lossy().as_bytes());
    base.join(format!("{}.yaml", &key[..32]))
}

/// Where `root`'s profile is read from: the repository's own file when it has one, otherwise the
/// one CodeFlow keeps (which may not exist yet).
pub fn profile_location_in(base: &Path, root: &Path) -> (PathBuf, ProfileWhere) {
    let in_repo = root.join(PROFILE_PATH);
    if in_repo.is_file() {
        (in_repo, ProfileWhere::Repository)
    } else {
        (local_profile_path_in(base, root), ProfileWhere::Codeflow)
    }
}

pub fn profile_location(root: &Path) -> (PathBuf, ProfileWhere) {
    profile_location_in(&crate::paths::harness_profiles_dir(), root)
}

/// The quality profile of a repository: its text, its digest and the parsed profile. `None` when
/// it has none, neither in the repository nor in CodeFlow.
pub fn read_profile(root: &Path) -> Result<Option<(String, String, QualityProfile)>> {
    read_profile_at(&profile_location(root).0)
}

fn read_profile_at(path: &Path) -> Result<Option<(String, String, QualityProfile)>> {
    let Ok(text) = std::fs::read_to_string(path) else { return Ok(None) };
    let profile = parse_profile(&text)?;
    Ok(Some((super::sha256(text.as_bytes()), text, profile)))
}

/// A profile as HDP writes one: commands on one line, for a person to read and approve.
pub fn write_profile_yaml(link: &[String], checks: &[QualityCheck]) -> String {
    let mut out = format!("apiVersion: {API_VERSION}\nkind: QualityProfile\nprofile: professional\n");
    if link.is_empty() {
        out.push_str("environment:\n  link: []\n");
    } else {
        out.push_str("environment:\n  link:\n");
        for l in link {
            out.push_str(&format!("    - {}\n", yaml_scalar(l)));
        }
    }
    out.push_str("checks:\n");
    for check in checks {
        out.push_str(&format!("  - id: {}\n", yaml_scalar(&check.id)));
        if check.is_mutation() {
            out.push_str("    kind: mutation\n");
        }
        out.push_str(&format!("    gate: {}\n", check.gate));
        if let Some(command) = &check.command {
            out.push_str(&format!("    command: {}\n", yaml_scalar(command)));
        }
        if !check.provides.is_empty() {
            let provides: Vec<String> = check.provides.iter().map(|p| yaml_scalar(p)).collect();
            out.push_str(&format!("    provides: [{}]\n", provides.join(", ")));
        }
        if check.required_from != "low" {
            out.push_str(&format!("    requiredFrom: {}\n", check.required_from));
        }
        if check.severity != "blocking" {
            out.push_str(&format!("    severity: {}\n", check.severity));
        }
        out.push_str(&format!("    timeoutSeconds: {}\n", check.timeout_seconds));
    }
    out
}

/// A YAML scalar: plain when that reads back as the same string, single-quoted otherwise.
pub(crate) fn yaml_scalar(text: &str) -> String {
    let plain = !text.is_empty()
        && !text.starts_with(|c: char| "-?:,[]{}#&*!|>'\"%@`~ ".contains(c))
        && !text.contains(": ")
        && !text.contains(" #")
        && !text.ends_with(' ')
        && !matches!(text, "true" | "false" | "null" | "yes" | "no" | "on" | "off" | "~")
        && text.parse::<f64>().is_err();
    if plain { text.to_string() } else { format!("'{}'", text.replace('\'', "''")) }
}

// ------------------------------------------------------------------------- task specification

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Criterion {
    pub id: String,
    pub behavior: String,
    /// Verification capabilities that must give evidence.
    pub verification: Vec<String>,
    #[serde(default = "yes")]
    pub mandatory: bool,
}

fn yes() -> bool {
    true
}

fn expect_header(value: &Value, kind: &str, source: &str) -> Result<()> {
    if let Some(api) = value.get("apiVersion") {
        if api.as_str() != Some(API_VERSION) {
            return Err(Refusal::new(format!("{source}: apiVersion {api} is not {API_VERSION}; this version of CodeFlow does not read it")));
        }
    }
    if let Some(found) = value.get("kind") {
        if found.as_str() != Some(kind) {
            return Err(Refusal::new(format!("{source}: kind {found} is not {kind}")));
        }
    }
    Ok(())
}

/// YAML text as a JSON value, for serde to read with the same rules as any JSON.
pub fn yaml_value(text: &str, source: &str) -> Result<Value> {
    let docs = yaml_rust2::YamlLoader::load_from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| Refusal::new(format!("cannot parse {source}: {e}")))?;
    let Some(doc) = docs.into_iter().next() else { return Err(Refusal::new(format!("{source} is empty"))) };
    Ok(yaml_to_json(&doc))
}

fn yaml_to_json(yaml: &yaml_rust2::Yaml) -> Value {
    use yaml_rust2::Yaml;
    match yaml {
        Yaml::Real(text) => text.parse::<f64>().ok().and_then(serde_json::Number::from_f64).map_or(Value::String(text.clone()), Value::Number),
        Yaml::Integer(n) => Value::from(*n),
        Yaml::String(text) => Value::String(text.clone()),
        Yaml::Boolean(b) => Value::Bool(*b),
        Yaml::Array(list) => Value::Array(list.iter().map(yaml_to_json).collect()),
        Yaml::Hash(hash) => Value::Object(
            hash.iter()
                .map(|(key, value)| {
                    let key = match key {
                        Yaml::String(text) | Yaml::Real(text) => text.clone(),
                        Yaml::Integer(n) => n.to_string(),
                        Yaml::Boolean(b) => b.to_string(),
                        other => format!("{other:?}"),
                    };
                    (key, yaml_to_json(value))
                })
                .collect(),
        ),
        Yaml::Alias(_) | Yaml::Null | Yaml::BadValue => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// HDP's own example profile (`fixtures/scheduling/.harness/quality.yaml`), as it is.
    pub const SCHEDULING_PROFILE: &str = r#"apiVersion: hdp.io/v1
kind: QualityProfile
profile: professional
checks:
  - id: unit
    gate: G1
    command: node --test "tests/**/*.spec.ts"
    provides: [unit, boundary]
    timeoutSeconds: 60
  - id: architecture
    gate: G2
    command: node scripts/architecture.ts
    provides: [architecture]
    timeoutSeconds: 30
  - id: lint-debt
    gate: G2
    command: node scripts/lint.ts
    ratchet:
      pattern: '(\d+) problems'
    timeoutSeconds: 30
  - id: mutation
    kind: mutation
    gate: G4
    targets: [src/domain/**]
    testCommand: node --test "tests/**/*.spec.ts"
    requiredFrom: high
    provides: [mutation]
    timeoutSeconds: 60
"#;

    #[test]
    fn reads_hdps_example_profile() {
        let profile = parse_profile(SCHEDULING_PROFILE).unwrap();
        assert_eq!(profile.checks.len(), 4);
        let mutation = profile.checks.iter().find(|c| c.id == "mutation").unwrap();
        assert!(mutation.is_mutation());
        assert_eq!(mutation.required_from, "high");
        assert_eq!(mutation.targets, vec!["src/domain/**"]);
        let lint = profile.checks.iter().find(|c| c.id == "lint-debt").unwrap();
        assert_eq!(lint.ratchet.as_ref().unwrap().pattern, r"(\d+) problems");
        assert_eq!(lint.timeout_seconds, 30);
    }

    #[test]
    fn refuses_what_hdp_refuses() {
        assert!(parse_profile("apiVersion: hdp.io/v2\nkind: QualityProfile\nchecks: [{id: a, command: x}]").is_err());
        assert!(parse_profile("checks: [{id: a, command: x}, {id: a, command: y}]").unwrap_err().message.contains("duplicate"));
        assert!(parse_profile("checks: [{id: a, command: x, ratchet: {pattern: 'no group'}}]").unwrap_err().message.contains("capture group"));
        assert!(parse_profile("checks: [{id: a, command: x, colour: red}]").is_err());
    }

    #[test]
    fn a_written_profile_reads_back_the_same() {
        let checks = vec![QualityCheck {
            id: "unit".into(),
            kind: None,
            gate: "G1".into(),
            severity: "blocking".into(),
            required_from: "low".into(),
            provides: vec!["unit".into()],
            timeout_seconds: 300,
            command: Some("node --test \"tests/**/*.spec.ts\"".into()),
            ratchet: None,
            targets: vec![],
            test_command: None,
            max_mutants: 50,
            minimum_score: 100.0,
        }];
        let text = write_profile_yaml(&["node_modules".into()], &checks);
        let back = parse_profile(&text).unwrap();
        assert_eq!(back.checks, checks);
        assert_eq!(back.environment.link, vec!["node_modules"]);
    }
}
