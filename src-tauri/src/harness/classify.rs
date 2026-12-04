//! Deterministic task classification, without any model, so a T0 task really costs zero inferences.
//! Complexity (T0–T6), repository scope (R0–R5) and risk are independent: many repositories do not
//! make a task complex, and a small change can be critical. A port of HDP's
//! `economics/classification/classifier.ts` with its rules in the same order, so the same objective
//! lands in the same tier in both.

use serde::Serialize;

use super::files::max_risk;

/// Ordered: the first rule that matches wins, so specific intents precede generic ones.
const CATEGORY_RULES: &[(&str, &str)] = &[
    ("incident-analysis", r"(?i)\b(incident|outage|postmortem|incidente|ca[ií]da en producci[oó]n)\b"),
    ("security", r"(?i)\b(vulnerab\w*|cve-\d+|security|seguridad|authn?|authoriz\w*|autoriz\w*|autentic\w*|permission|permiso|secret|xss|injection|inyecci[oó]n)\b"),
    ("migration", r"(?i)\b(migrat\w*|migra\w*|upgrade|actualiz\w* (la |el )?(dependenc|librer|framework|versi)\w*|bump)\b"),
    ("maintenance-batch", r"(?i)\b(all|every|todos los|cada uno de los|across) (the )?(repos|repositor\w+)\b"),
    ("database", r"(?i)\b(schema|esquema|index|[ií]ndice|sql|query|consulta|tabla|table|database|base de datos)\b"),
    ("performance", r"(?i)\b(performance|rendimiento|latenc\w+|optimi[sz]\w*|slow|lent[oa]|throughput)\b"),
    ("infrastructure", r"(?i)\b(ci/cd|pipeline|docker\w*|kubernetes|helm|terraform|deploy\w*|desplieg\w*|infra\w*)\b"),
    ("architecture", r"(?i)\b(architect\w*|arquitect\w*|design the|dise[nñ]a(r)? (la|el|una?)|adr)\b"),
    ("integration", r"(?i)\b(integrat\w*|integra\w*|webhook|api externa|external api|event(o)?s?|kafka|contract|contrato|endpoint)\b"),
    ("debugging", r"(?i)\b(debug\w*|depur\w*|investiga\w*|investigat\w*|why does|por qu[eé]|root cause|causa ra[ií]z|flaky|race condition|condici[oó]n de carrera)\b"),
    ("bugfix", r"(?i)\b(fix\w*|bug|corrig\w*|correg\w*|arregl\w*|error|fall[ao]|defect\w*|regression|regresi[oó]n)\b"),
    ("refactoring", r"(?i)\b(refactor\w*|restructur\w*|reestructur\w*|extract\w*|extra(e|er)|clean ?up|simplif\w*|dedupl\w*)\b"),
    ("testing", r"(?i)\b(tests?|testing|prueba(s)?|coverage|cobertura|spec)\b"),
    ("code-review", r"(?i)\b(review\w*|revisa\w*|audit\w*)\b"),
    ("documentation", r"(?i)\b(document\w*|readme|docs?|changelog|comentario)\b"),
    ("project-generation", r"(?i)\b(new project|nuevo proyecto|scaffold\w*|bootstrap|from scratch|desde cero)\b"),
    ("code-explanation", r"(?i)\b(explain\w*|explica\w*|what does|qu[eé] hace|c[oó]mo funciona|how does)\b"),
    ("repository-navigation", r"(?i)\b(find|where is|d[oó]nde est[aá]|encuentra|locate|who (calls|uses)|qui[eé]n (llama|usa)|consumers? of|consumidores de)\b"),
    ("micro-edit", r"(?i)\b(rename\w*|renombr\w*|typo|constant\w*|change the (name|value)|cambia(r)? el (nombre|valor))\b"),
    ("feature-development", r"(?i)\b(add\w*|agreg\w*|a[nñ]ad\w*|implement\w*|support\w*|soport\w*|feature|funcionalidad|permit\w*|allow\w*)\b"),
    ("code-generation", r"(?i)\b(create\w*|crea\w*|generate\w*|genera\w*|write\w*|escrib\w*)\b"),
];

pub const CATEGORIES: &[&str] = &[
    "deterministic-operation",
    "code-explanation",
    "repository-navigation",
    "micro-edit",
    "code-generation",
    "bugfix",
    "testing",
    "code-review",
    "documentation",
    "maintenance-batch",
    "debugging",
    "feature-development",
    "refactoring",
    "database",
    "integration",
    "performance",
    "infrastructure",
    "harness-development",
    "security",
    "architecture",
    "incident-analysis",
    "migration",
    "project-generation",
];

fn base_tier(category: &str) -> i64 {
    match category {
        "deterministic-operation" => 0,
        "code-explanation" | "repository-navigation" | "micro-edit" => 1,
        "code-generation" | "bugfix" | "testing" | "code-review" | "documentation" | "maintenance-batch" => 2,
        "architecture" | "incident-analysis" => 4,
        "migration" | "project-generation" => 5,
        _ => 3,
    }
}

fn base_risk(category: &str) -> &'static str {
    match category {
        "security" | "migration" => "high",
        "database" | "integration" | "infrastructure" | "incident-analysis" | "architecture" | "feature-development" => "medium",
        _ => "low",
    }
}

const HIGH_RISK: &str = r"(?i)\b(auth\w*|autoriz\w*|autentic\w*|payment|pago|billing|facturaci[oó]n|production|producci[oó]n|delete|drop|borra\w*|elimina\w*|breaking|incompatible|public (api|contract)|contrato p[uú]blico|migraci[oó]n de datos|data migration|secret|credential\w*)\b";
const TECHNOLOGY: &str = r"(?i)\b(dependenc\w*|librar\w*|librer\w*|package|paquete|version|versi[oó]n|upgrade|framework|sdk)\b";

/// Per tier: the tokens a task starts with and the most it may spend (HDP's §13.3 starting values).
pub const TIER_BUDGETS: [(i64, i64); 6] = [(0, 0), (5_000, 15_000), (15_000, 60_000), (50_000, 180_000), (150_000, 500_000), (300_000, 1_200_000)];

#[derive(Debug, Clone, Default)]
pub struct Input<'a> {
    pub objective: &'a str,
    pub read: Vec<String>,
    pub write: Vec<String>,
    pub verify: Vec<String>,
    /// How many systems (workspaces) the scope spans.
    pub systems: usize,
    pub repetitive: Option<bool>,
    pub category: Option<&'a str>,
    pub risk: Option<&'a str>,
    /// A deterministic tool solves it: no model at all, not even to classify.
    pub deterministic: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub category: String,
    pub tier: i64,
    pub scope_tier: i64,
    pub risk: String,
    pub confidence: f64,
    pub required_verification: Vec<String>,
    pub unknown_dependencies: Vec<String>,
    /// `local-only` or `fresh-before-execution` (the task is about a dependency or a version).
    pub freshness: String,
    pub initial_tokens: i64,
    pub max_tokens: i64,
}

/// The R tier from the independent read / write / verify sets.
pub fn scope_tier(read: &[String], write: &[String], verify: &[String], systems: usize, repetitive: bool) -> i64 {
    let writes: std::collections::HashSet<&String> = write.iter().collect();
    let touched: std::collections::HashSet<&String> = read.iter().chain(write).chain(verify).collect();
    if touched.is_empty() {
        0
    } else if systems > 1 {
        5
    } else if repetitive && writes.len() > 1 {
        4
    } else if writes.len() > 1 {
        3
    } else if touched.len() > 1 {
        2
    } else {
        1
    }
}

/// A pattern written for JavaScript, read the way JavaScript reads it: `\b` and `\w` are ASCII
/// there, so `índice` has no word boundary before its `í` and does not match `\b[ií]ndice`. Rust's
/// are Unicode; rewritten, both engines agree on every objective.
fn js(pattern: &str) -> Option<regex::Regex> {
    regex::Regex::new(&pattern.replace(r"\b", r"(?-u:\b)").replace(r"\w", "[0-9A-Za-z_]")).ok()
}

fn matches(pattern: &str, text: &str) -> bool {
    js(pattern).is_some_and(|re| re.is_match(text))
}

pub fn classify(input: &Input<'_>) -> Assessment {
    let matched = CATEGORY_RULES.iter().find(|(_, pattern)| matches(pattern, input.objective)).map(|(category, _)| *category);
    let (category, confidence) = if input.deterministic {
        (input.category.unwrap_or("deterministic-operation"), 0.95)
    } else if let Some(category) = input.category {
        (category, 0.9)
    } else if let Some(category) = matched {
        (category, 0.7)
    } else {
        ("feature-development", 0.3)
    };
    let repetitive = input.repetitive.unwrap_or(category == "maintenance-batch");
    let r = scope_tier(&input.read, &input.write, &input.verify, input.systems, repetitive);
    let tier = if input.deterministic { 0 } else { base_tier(category) };

    let mut risk = base_risk(category);
    if matches(HIGH_RISK, input.objective) {
        risk = max_risk(risk, "high");
    }
    // A provider change that others consume is risky even when it is technically small.
    if r == 2 && !input.write.is_empty() && (category == "integration" || category == "migration") {
        risk = max_risk(risk, "high");
    }
    if r == 5 {
        risk = max_risk(risk, "high");
    }
    let risk = input.risk.unwrap_or(risk).to_string();

    let mut required = Vec::new();
    if !input.write.is_empty() {
        required.push("repository-checks".to_string());
    }
    if r >= 2 && !input.write.is_empty() {
        required.push("contract-checks".to_string());
    }
    if r >= 3 {
        required.push("integration-checks".to_string());
    }
    let unknown = if input.write.is_empty() { Vec::new() } else { vec!["consumers outside the declared scope that the system graph does not know".to_string()] };
    let freshness = if category == "migration" || matches(TECHNOLOGY, input.objective) {
        "fresh-before-execution"
    } else {
        "local-only"
    };
    let (initial, max) = TIER_BUDGETS[tier.clamp(0, 5) as usize];
    Assessment {
        category: category.to_string(),
        tier,
        scope_tier: r,
        risk,
        confidence,
        required_verification: required,
        unknown_dependencies: unknown,
        freshness: freshness.into(),
        initial_tokens: initial,
        max_tokens: max,
    }
}

/// HDP's run profiles: how much care a task gets. They only raise the risk HDP found, never lower it.
pub fn apply_profile(risk: &str, profile: &str) -> String {
    match profile {
        "thorough" => max_risk(risk, "medium").to_string(),
        "critical" => max_risk(risk, "high").to_string(),
        _ => risk.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one(objective: &str) -> Assessment {
        classify(&Input { objective, write: vec!["a".into()], ..Default::default() })
    }

    /// The cases of HDP's `classifier.test.ts`, in the same words.
    #[test]
    fn classifies_like_hdp() {
        assert_eq!(one("Corrige esta validación").category, "bugfix");
        assert_eq!(one("Explica qué hace esta función").category, "code-explanation");
        assert_eq!(one("Add support for rescheduling a reservation").category, "feature-development");
        assert_eq!(one("Refactor the mapper to remove duplication").category, "refactoring");
        let explicit = classify(&Input { objective: "do the thing", category: Some("architecture"), ..Default::default() });
        assert_eq!((explicit.category.as_str(), explicit.tier, explicit.confidence), ("architecture", 4, 0.9));
        let unknown = classify(&Input { objective: "do the thing", ..Default::default() });
        assert_eq!(unknown.confidence, 0.3);
        let auth = one("rename the constant used by the authorization check");
        assert_eq!(auth.risk, "high");
        assert!(auth.tier <= 3);
        assert_eq!(one("bump zod").freshness, "fresh-before-execution");
        // JavaScript's ASCII word boundary: «índice» does not start a word there, nor here.
        assert_ne!(one("índice").category, "database");
    }

    #[test]
    fn scope_tiers() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(scope_tier(&[], &[], &[], 1, false), 0);
        assert_eq!(scope_tier(&s(&["a"]), &s(&["a"]), &s(&["a"]), 1, false), 1);
        assert_eq!(scope_tier(&s(&["a", "b"]), &s(&["a"]), &s(&["a", "b"]), 1, false), 2);
        assert_eq!(scope_tier(&[], &s(&["a", "b"]), &[], 1, false), 3);
        assert_eq!(scope_tier(&[], &s(&["a", "b"]), &[], 1, true), 4);
        assert_eq!(scope_tier(&s(&["a"]), &[], &[], 2, false), 5);
        // A provider change others read is high risk even when small.
        let a = classify(&Input { objective: "change the reservation endpoint contract", write: s(&["core"]), verify: s(&["bff"]), ..Default::default() });
        assert_eq!((a.scope_tier, a.risk.as_str()), (2, "high"));
        assert_eq!(a.required_verification, vec!["repository-checks", "contract-checks"]);
        let one = classify(&Input { objective: "fix the validation bug", write: s(&["core"]), ..Default::default() });
        let five = classify(&Input { objective: "fix the validation bug", write: s(&["a", "b", "c", "d", "e"]), ..Default::default() });
        assert_eq!(one.tier, five.tier);
        assert_eq!((one.scope_tier, five.scope_tier), (1, 3));
        let many: Vec<String> = (0..100).map(|i| format!("repo-{i}")).collect();
        let batch = classify(&Input { objective: "apply the formatter", deterministic: true, repetitive: Some(true), write: many, ..Default::default() });
        assert_eq!((batch.tier, batch.scope_tier), (0, 4));
    }

    #[test]
    fn deterministic_is_t0_and_profiles_only_raise() {
        let a = classify(&Input { objective: "format", deterministic: true, ..Default::default() });
        assert_eq!((a.tier, a.max_tokens), (0, 0));
        assert_eq!(apply_profile("low", "thorough"), "medium");
        assert_eq!(apply_profile("high", "thorough"), "high");
        assert_eq!(apply_profile("medium", "critical"), "high");
        assert_eq!(apply_profile("critical", "economical"), "critical");
    }
}
