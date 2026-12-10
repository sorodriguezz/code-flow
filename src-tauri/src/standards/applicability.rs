use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use super::rules::{Condition, Rule};
use super::Standard;

const STACK_REASON: &str = "stack";
const PACKAGE_REASON: &str = "package";
const FILE_REASON: &str = "file";
const OPERATION_REASON: &str = "operation";
const SIGNALS_REASON: &str = "the request matches this standard's signals";
const EXCLUDED_REASON: &str = "excluded by";
const UNRESOLVED_VERSION: &str = "declared without a resolved version";
const NOT_DECLARED: &str = "not declared";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
    Work,
    Verification,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Applies {
    Applicable,
    Uncertain,
    NotApplicable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Truth {
    Yes,
    No,
    Unknown,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub stack: BTreeSet<String>,
    pub packages: BTreeMap<String, Vec<Option<String>>>,
    pub files: BTreeSet<String>,
    pub operations: BTreeMap<String, Vec<String>>,
    pub signal_hits: BTreeSet<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Classified {
    pub applies: Applies,
    pub reasons: Vec<String>,
    pub pending: Vec<String>,
}

pub fn classify(rule: &Rule, standard: &Standard, evidence: &Evidence, phase: Phase) -> Classified {
    let (all, any, none) = rule.conditions();
    let mut reasons = Vec::new();
    let mut pending = Vec::new();
    let mut verdicts = Vec::new();
    let judged_all: Vec<(Truth, String)> = all.iter().map(|condition| judge(condition, standard, evidence, phase)).collect();
    verdicts.push(conjunction(&judged_all));
    let judged_any: Vec<(Truth, String)> = any.iter().map(|condition| judge(condition, standard, evidence, phase)).collect();
    verdicts.push(disjunction(&judged_any));
    for (truth, reason) in judged_all.iter().chain(judged_any.iter()) {
        match truth {
            Truth::Yes => reasons.push(reason.clone()),
            Truth::Unknown => pending.push(reason.clone()),
            Truth::No => {}
        }
    }
    for condition in &none {
        let (truth, reason) = judge(condition, standard, evidence, phase);
        if truth == Truth::Yes {
            reasons.push(format!("{EXCLUDED_REASON} {reason}"));
            verdicts.push(Truth::No);
        }
    }
    let applies = if verdicts.contains(&Truth::No) {
        Applies::NotApplicable
    } else if verdicts.contains(&Truth::Unknown) {
        Applies::Uncertain
    } else {
        Applies::Applicable
    };
    Classified { applies, reasons, pending }
}

fn conjunction(judged: &[(Truth, String)]) -> Truth {
    if judged.iter().any(|(truth, _)| *truth == Truth::No) {
        return Truth::No;
    }
    if judged.iter().any(|(truth, _)| *truth == Truth::Unknown) {
        return Truth::Unknown;
    }
    Truth::Yes
}

fn disjunction(judged: &[(Truth, String)]) -> Truth {
    if judged.is_empty() || judged.iter().any(|(truth, _)| *truth == Truth::Yes) {
        return Truth::Yes;
    }
    if judged.iter().any(|(truth, _)| *truth == Truth::Unknown) {
        return Truth::Unknown;
    }
    Truth::No
}

fn absent(phase: Phase) -> Truth {
    match phase {
        Phase::Work => Truth::Unknown,
        Phase::Verification => Truth::No,
    }
}

fn judge(condition: &Condition, standard: &Standard, evidence: &Evidence, phase: Phase) -> (Truth, String) {
    match condition {
        Condition::Stack(tag) => {
            let present = evidence.stack.contains(tag);
            (if present { Truth::Yes } else { Truth::No }, format!("{STACK_REASON} {tag}"))
        }
        Condition::Package { name, requirement } => package_truth(name, requirement, evidence),
        Condition::File(glob) => {
            let globs = std::slice::from_ref(glob);
            let matched = evidence.files.iter().find(|file| crate::harness::matches_any(file, globs) || name_matches(file, glob));
            match matched {
                Some(file) => (Truth::Yes, format!("{FILE_REASON} {file}")),
                None => (absent(phase), format!("{FILE_REASON} {glob}")),
            }
        }
        Condition::Operation(id) => match evidence.operations.get(id) {
            Some(found) => {
                let first = found.first().cloned().unwrap_or_default();
                (Truth::Yes, format!("{OPERATION_REASON} {id}: {first}"))
            }
            None => (absent(phase), super::operations::label(id)),
        },
        Condition::Signals => {
            let hit = evidence.signal_hits.contains(&standard.id);
            if hit {
                (Truth::Yes, SIGNALS_REASON.to_string())
            } else {
                (absent(phase), standard.title.clone())
            }
        }
    }
}

fn name_matches(file: &str, glob: &str) -> bool {
    if glob.contains('/') {
        return false;
    }
    let name = file.rsplit('/').next().unwrap_or(file);
    crate::harness::matches_any(name, &[glob.to_string()])
}

fn package_truth(name: &str, requirement: &str, evidence: &Evidence) -> (Truth, String) {
    let label = format!("{PACKAGE_REASON} {name} {requirement}");
    let Some(versions) = evidence.packages.get(name) else {
        return (Truth::No, format!("{label}: {NOT_DECLARED}"));
    };
    let Ok(required) = semver::VersionReq::parse(requirement) else { return (Truth::No, label) };
    let resolved: Vec<semver::Version> = versions.iter().flatten().filter_map(|version| semver::Version::parse(version).ok()).collect();
    let matching = resolved.iter().find(|version| required.matches(version));
    if let Some(version) = matching {
        return (Truth::Yes, format!("{label} (resolved {version})"));
    }
    if resolved.is_empty() {
        return (Truth::Unknown, format!("{label}: {UNRESOLVED_VERSION}"));
    }
    (Truth::No, label)
}

pub fn referenced_packages(standards: &[Standard]) -> BTreeSet<String> {
    let mut names = BTreeSet::new();
    for rule in standards.iter().flat_map(|standard| standard.rules.iter()) {
        let (all, any, none) = rule.conditions();
        for condition in all.into_iter().chain(any).chain(none) {
            if let Condition::Package { name, .. } = condition {
                names.insert(name);
            }
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    fn standard_with(rule_json: &str) -> Standard {
        let mut standard = super::super::parse("---\nid: sample\ntitle: Sample\ndescription: d\ndomain: testing\n---\nbody\n").unwrap();
        standard.rules = vec![serde_json::from_str(rule_json).unwrap()];
        standard
    }

    const RULE: &str = r#"{
        "id": "HDP-TOKIO-900", "version": "1.0.0", "severity": "MUST_NOT", "authority": "invariant",
        "statement": "s", "rationale": "r",
        "applies": { "all": ["stack:rust", "package:tokio@>=1.0.0, <2.0.0"], "any": ["operation:async-blocking", "signals"], "none": ["file:*.md"] },
        "verification": { "mode": "static", "verifiers": [], "coverage": "partial" },
        "sources": [{ "title": "t", "kind": "codeflow", "claim": "c", "status": "policy" }]
    }"#;

    fn evidence() -> Evidence {
        let mut evidence = Evidence::default();
        evidence.stack.insert("rust".into());
        evidence.packages.insert("tokio".into(), vec![Some("1.41.1".into())]);
        evidence
    }

    #[test]
    fn a_rule_applies_when_every_condition_is_seen_and_is_uncertain_while_its_operation_may_still_come() {
        let standard = standard_with(RULE);
        let rule = &standard.rules[0];
        let mut seen = evidence();
        let before = classify(rule, &standard, &seen, Phase::Work);
        assert_eq!(before.applies, Applies::Uncertain, "{before:?}");
        assert!(before.pending.iter().any(|label| label.contains("blocking")), "{before:?}");
        let finished = classify(rule, &standard, &seen, Phase::Verification);
        assert_eq!(finished.applies, Applies::NotApplicable, "nothing blocking in the finished candidate");
        seen.operations.insert("async-blocking".into(), vec!["the code in play contains std::fs".into()]);
        let during = classify(rule, &standard, &seen, Phase::Work);
        assert_eq!(during.applies, Applies::Applicable, "{during:?}");
        assert!(during.reasons.iter().any(|reason| reason.contains("resolved 1.41.1")), "{during:?}");
    }

    #[test]
    fn versions_and_exclusions_decide_against_the_rule() {
        let standard = standard_with(RULE);
        let rule = &standard.rules[0];
        let mut old = evidence();
        old.operations.insert("async-blocking".into(), vec![String::new()]);
        old.packages.insert("tokio".into(), vec![Some("0.2.25".into())]);
        assert_eq!(classify(rule, &standard, &old, Phase::Work).applies, Applies::NotApplicable);
        old.packages.insert("tokio".into(), vec![None]);
        assert_eq!(classify(rule, &standard, &old, Phase::Work).applies, Applies::Uncertain, "an unresolved version is not a no");
        let mut docs = evidence();
        docs.operations.insert("async-blocking".into(), vec![String::new()]);
        docs.files.insert("docs/README.md".into());
        assert_eq!(classify(rule, &standard, &docs, Phase::Work).applies, Applies::NotApplicable);
        let mut other_stack = evidence();
        other_stack.stack.clear();
        assert_eq!(classify(rule, &standard, &other_stack, Phase::Work).applies, Applies::NotApplicable);
    }
}
