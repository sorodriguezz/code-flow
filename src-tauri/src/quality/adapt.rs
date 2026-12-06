//! Each source's result, read as the one kind of finding. The sources are not rewritten: what they
//! report is translated here, where their scales meet — SonarQube's five words, OSV's four and an
//! unknown, a reviewer's `must | should | nit`, a secret scan's `critical | warning`, HDP's
//! «mandatory or not», an accessibility check's `error | warning | info`.
//!
//! Every function is pure: it takes what the source produced and gives back a [`Verdict`]. Where
//! the result is kept, and against which commit, is the caller's (`quality::keep`).

use super::model::{Finding, Severity, Status};

/// What a source said, in the common shape, before it is tied to a repository and a commit.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Verdict {
    /// The source's own verdict; `None` leaves it to the findings (`NewRun::verdict`).
    pub status: Option<Status>,
    pub summary: String,
    pub findings: Vec<Finding>,
}

/// The first line of `text`, cut to what a row shows.
fn headline(text: &str) -> String {
    clip(text.lines().find(|line| !line.trim().is_empty()).unwrap_or_default().trim(), 240)
}

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut: String = text.chars().take(limit).collect();
    format!("{cut}…")
}

/// The end of what a command printed: where a failure says what failed.
fn tail(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.trim().to_string();
    }
    let cut: String = text.chars().skip(count - limit).collect();
    format!("…{}", cut.trim())
}

// ------------------------------------------------------------------------------------------ HDP

/// A repository's approved checks (`harness::verify`). A check that did not pass is high when the
/// profile makes it mandatory and medium when it only advises; each of its findings carries the
/// check's name as the rule. A check that failed without saying why still leaves a finding, with
/// the end of what it printed.
pub fn hdp(report: &crate::harness::verify::Report) -> Verdict {
    let mut findings = Vec::new();
    let mut not_passed = Vec::new();
    let mut ran = 0;
    for result in &report.results {
        if result.status == "not-applicable" || result.status == "skipped" {
            continue;
        }
        ran += 1;
        if result.status != "failed" && result.status != "error" {
            continue;
        }
        not_passed.push(result.policy.clone());
        let severity = if result.mandatory { Severity::High } else { Severity::Medium };
        if result.findings.is_empty() {
            let why = result.reason.clone().filter(|r| !r.trim().is_empty()).unwrap_or_else(|| tail(&result.output, 1_500));
            findings.push(Finding::new(severity, format!("{} ({})", result.policy, result.status)).rule(result.policy.clone()).detail(why));
            continue;
        }
        for found in &result.findings {
            let mut detail = Vec::new();
            if let Some(expected) = &found.expected {
                detail.push(format!("expected: {expected}"));
            }
            if let Some(actual) = &found.actual {
                detail.push(format!("actual: {actual}"));
            }
            if found.message.lines().count() > 1 {
                detail.push(clip(&found.message, 1_500));
            }
            findings.push(
                Finding::new(severity, headline(&found.message))
                    .rule(found.policy.clone())
                    .at(found.file.clone().unwrap_or_default(), found.line.and_then(|l| u32::try_from(l).ok()))
                    .detail(detail.join("\n"))
                    .fix(found.action.clone().unwrap_or_default()),
            );
        }
    }
    for criterion in report.criteria.iter().filter(|c| c.status != "verified") {
        let severity = if criterion.mandatory && criterion.status == "failed" { Severity::High } else { Severity::Medium };
        findings.push(Finding::new(severity, format!("{} ({})", criterion.id, criterion.status)).rule("acceptance").detail(criterion.missing.join(", ")));
    }
    let summary = if not_passed.is_empty() { format!("{ran}/{ran}") } else { format!("{}/{ran} · {}", ran - not_passed.len(), not_passed.join(", ")) };
    Verdict { status: Some(Status::parse(&report.status)), summary, findings }
}

/// New files out of the repository's layout, found after a chat's turn (`standards::structure`).
pub fn layout(found: &[crate::standards::structure::Finding]) -> Vec<Finding> {
    found.iter().map(|f| Finding::new(Severity::Medium, headline(&f.message)).rule("layout").at(f.file.clone(), None)).collect()
}

// ------------------------------------------------------------------------------------- Revisor

/// A run of the code reviewer (`reviewer::analysis`): SonarQube's issues on its own scale, the
/// hotspots still to review by how likely they are, the conditions of the gate that failed and the
/// tests that did. `None` for a run that was cancelled — it is not a verdict on anything.
pub fn reviewer(run: &crate::reviewer::analysis::RunSummary) -> Option<Verdict> {
    if run.status == "cancelled" {
        return None;
    }
    let mut findings = Vec::new();
    if let Some(gate) = &run.gate {
        for condition in gate.conditions.iter().filter(|c| c.status == "ERROR") {
            let actual = condition.actual.clone().unwrap_or_default();
            findings.push(Finding::new(Severity::High, format!("Quality Gate · {}: {actual} ({} {})", condition.metric, condition.comparator, condition.threshold)).rule("quality-gate"));
        }
    }
    if let Some(tests) = &run.tests {
        for failure in &tests.failures {
            let title = if failure.suite.is_empty() { failure.name.clone() } else { format!("{} › {}", failure.suite, failure.name) };
            let detail = if failure.detail.trim().is_empty() { failure.message.clone() } else { format!("{}\n{}", failure.message, failure.detail) };
            findings.push(Finding::new(Severity::High, title).rule("test").at(failure.file.clone().unwrap_or_default(), failure.line).detail(clip(detail.trim(), 1_500)));
        }
    }
    for issue in &run.issues {
        findings.push(Finding::new(Severity::read(&issue.severity), headline(&issue.message)).rule(issue.rule.clone()).at(issue.path.clone(), issue.line).detail(issue.quality.clone()));
    }
    for hotspot in run.hotspots.iter().filter(|h| h.status == "TO_REVIEW") {
        let severity = match hotspot.probability.as_str() {
            "HIGH" => Severity::High,
            "LOW" => Severity::Low,
            _ => Severity::Medium,
        };
        findings.push(Finding::new(severity, headline(&hotspot.message)).rule(hotspot.rule.clone()).at(hotspot.path.clone(), hotspot.line).detail(format!("security hotspot · {}", hotspot.category)));
    }
    let mut summary = Vec::new();
    if let Some(gate) = &run.gate {
        summary.push(format!("Quality Gate {}", gate.status));
    }
    if let Some(coverage) = run.measures.coverage {
        summary.push(format!("coverage {coverage:.1}%"));
    }
    if let Some(tests) = &run.tests {
        if tests.total > 0 {
            summary.push(format!("tests {}/{}", tests.passed, tests.total));
        }
    }
    if run.issues_total > run.issues.len() as u64 {
        summary.push(format!("{} issues", run.issues_total));
    }
    if let Some(error) = run.error.as_deref().filter(|e| !e.trim().is_empty()) {
        summary.push(headline(error));
    }
    Some(Verdict { status: Some(Status::parse(&run.status)), summary: summary.join(" · "), findings })
}

/// The tests a review ran, as the check «Pruebas»: the review's own stage runs the repository's
/// test command (under coverage), so a commit it reviewed has had its tests run — and running them
/// again to say so would cost the same minutes twice. `None` when the review read no report file:
/// its numbers came from nowhere, and nothing is known about the tests.
pub fn review_tests(report: &crate::reviewer::reports::TestReport) -> Option<Verdict> {
    if report.files == 0 || report.total == 0 {
        return None;
    }
    let seconds = report.duration_ms as f64 / 1000.0;
    let mut summary = format!("review · {}/{} · {seconds:.1}s", report.passed, report.total);
    if report.skipped > 0 {
        summary.push_str(&format!(" · {} skipped", report.skipped));
    }
    let findings = report
        .failures
        .iter()
        .map(|failure| {
            let title = if failure.suite.is_empty() { failure.name.clone() } else { format!("{} › {}", failure.suite, failure.name) };
            let detail = if failure.detail.trim().is_empty() { failure.message.clone() } else { format!("{}\n{}", failure.message, failure.detail) };
            Finding::new(Severity::High, title).rule("test").at(failure.file.clone().unwrap_or_default(), failure.line).detail(clip(detail.trim(), 1_500))
        })
        .collect();
    Some(Verdict { status: Some(if report.failed > 0 { Status::Failed } else { Status::Passed }), summary, findings })
}

// ---------------------------------------------------------------------------------- Dependencias

fn advisory_severity(severity: crate::deps::osv::Severity) -> Severity {
    use crate::deps::osv::Severity as Osv;
    match severity {
        Osv::Critical => Severity::Blocker,
        Osv::High => Severity::High,
        Osv::Low => Severity::Low,
        // Unknown is not harmless: OSV had no score for it.
        Osv::Medium | Osv::Unknown => Severity::Medium,
    }
}

fn advisory(advisory: &crate::deps::osv::Advisory, package: &str, version: &str, file: &str) -> Finding {
    let title = if advisory.summary.trim().is_empty() { format!("{package} {version}") } else { format!("{package} {version}: {}", headline(&advisory.summary)) };
    Finding::new(advisory_severity(advisory.severity), title)
        .rule(advisory.id.clone())
        .at(file.to_string(), None)
        .detail(advisory.url.clone())
        .fix(advisory.fixed.as_ref().map(|fixed| format!("{package} ≥ {fixed}")).unwrap_or_default())
}

/// A repository's dependency report (`deps::analysis`): one finding per advisory on a package it
/// declares or one it pulls in. A report that could not ask OSV is an error, not a clean bill.
pub fn deps(report: &crate::deps::analysis::RepoReport) -> Verdict {
    let mut findings = Vec::new();
    let mut packages = 0;
    for row in report.rows.iter().filter(|r| !r.advisories.is_empty()) {
        packages += 1;
        let version = row.current.clone().unwrap_or_else(|| row.requirement.clone());
        findings.extend(row.advisories.iter().map(|a| advisory(a, &row.name, &version, &row.manifest)));
    }
    for vuln in report.transitive.iter().filter(|t| !t.advisories.is_empty()) {
        packages += 1;
        findings.extend(vuln.advisories.iter().map(|a| advisory(a, &vuln.name, &vuln.version, &vuln.lockfile)));
    }
    match report.osv_error.as_deref().filter(|e| !e.trim().is_empty()) {
        Some(error) => Verdict { status: Some(Status::Error), summary: headline(error), findings },
        None => Verdict { status: None, summary: format!("{} / {}", packages, report.rows.len() + report.transitive.len()), findings },
    }
}

// -------------------------------------------------------------------------------------- Secretos

/// What the secret scan found in the staged changes (`secret_scan::scan_diff`). The preview is
/// already masked by the scanner, and the store redacts every text again.
pub fn secrets(hits: &[crate::secret_scan::SecretHit]) -> Verdict {
    let findings: Vec<Finding> = hits
        .iter()
        .map(|hit| {
            let severity = if hit.severity == "critical" { Severity::Blocker } else { Severity::Medium };
            Finding::new(severity, hit.rule_name.clone()).rule(hit.rule.clone()).at(hit.file.clone(), (hit.line > 0).then_some(hit.line)).detail(hit.preview.clone())
        })
        .collect();
    // A credential about to be committed fails the check whatever its rule's weight.
    Verdict { status: Some(if findings.is_empty() { Status::Passed } else { Status::Failed }), summary: String::new(), findings }
}

// -------------------------------------------------------------------------------------- Imágenes

/// A container image's scan (`containers::scan`).
pub fn image(result: &crate::containers::scan::ScanResult) -> Verdict {
    let findings = result
        .findings
        .iter()
        .map(|f| {
            let severity = match f.severity.as_str() {
                "critical" => Severity::Blocker,
                "high" => Severity::High,
                "low" => Severity::Low,
                _ => Severity::Medium,
            };
            let title = if f.title.trim().is_empty() { format!("{} {}", f.package, f.installed) } else { format!("{} {}: {}", f.package, f.installed, headline(&f.title)) };
            Finding::new(severity, title)
                .rule(f.id.clone())
                .at(f.package.clone(), None)
                .detail(f.url.clone())
                .fix(if f.fixed.is_empty() { String::new() } else { format!("{} ≥ {}", f.package, f.fixed) })
        })
        .collect();
    Verdict { status: None, summary: result.scanner.clone(), findings }
}

// ------------------------------------------------------------------------------- Revisión de PR

/// The first line a `lineas` label names (`12`, `12-18`, `L12`).
fn first_line(label: &str) -> Option<u32> {
    let digits: String = label.chars().skip_while(|c| !c.is_ascii_digit()).take_while(char::is_ascii_digit).collect();
    digits.parse().ok().filter(|n| *n > 0)
}

/// A pull request's review (`review_memory`), as it stood when it finished: what is still open.
/// What was resolved, dismissed as a false positive or ignored is not a finding any more. The fine
/// label (`Blocker`, `Crítico`, `Mayor`, `Menor`, `Info`) decides; the three-colour one is the
/// fallback for reviews saved before it existed.
pub fn pr_review(found: &[crate::review_memory::MemoryFinding], gate_passed: bool) -> Verdict {
    let findings: Vec<Finding> = found
        .iter()
        .filter(|f| !matches!(f.estado.as_str(), "resuelto" | "falso_positivo" | "ignorado"))
        .map(|f| {
            // The review's own five words, which are not the common scale's: its «Crítico» sits
            // under its «Blocker», and its «Mayor» is what everyone else calls medium.
            let severity = match f.severidad.trim().to_lowercase().as_str() {
                "blocker" | "bloqueante" => Severity::Blocker,
                "crítico" | "critico" | "critical" => Severity::High,
                "mayor" | "major" => Severity::Medium,
                "menor" | "minor" => Severity::Low,
                "info" => Severity::Info,
                _ => match f.severity.as_str() {
                    "critical" => Severity::High,
                    "info" => Severity::Info,
                    _ => Severity::Medium,
                },
            };
            let rule = [f.tipo.as_str(), f.categoria.as_str()].iter().filter(|part| !part.trim().is_empty()).copied().collect::<Vec<_>>().join(" · ");
            Finding::new(severity, headline(&f.subtitulo)).rule(rule).at(f.archivo.clone().unwrap_or_default(), f.lineas.as_deref().and_then(first_line)).detail(if f.estado == "deuda_tecnica" {
                "technical debt".to_string()
            } else {
                String::new()
            })
        })
        .collect();
    Verdict { status: Some(if gate_passed { Status::Passed } else { Status::Failed }), summary: String::new(), findings }
}

// ----------------------------------------------------------------------------- Revisión de agentes

/// A reviewer agent's verdict on another agent's work (`chain_review`), in a chain or in a team:
/// `must` is high, `should` medium, a `nit` low. `blocking` is how many of them sent the work back.
pub fn agent_review(found: &[crate::chain_review::Finding], blocking: usize) -> Verdict {
    use crate::chain_review::Severity as Asked;
    let findings = found
        .iter()
        .map(|f| {
            let severity = match f.severity {
                Asked::Must => Severity::High,
                Asked::Should => Severity::Medium,
                Asked::Nit => Severity::Low,
            };
            Finding::new(severity, headline(&f.problem)).rule(format!("{:?}", f.severity).to_lowercase()).at(f.file.clone(), f.line).fix(f.check.clone())
        })
        .collect();
    Verdict { status: Some(if blocking == 0 { Status::Passed } else { Status::Failed }), summary: String::new(), findings }
}

// ---------------------------------------------------------------------------------------- Diseño

/// «Revisión» of a design (`design::a11y` and `design::composition`): an `error` fails AA.
pub fn design(found: &[crate::design::a11y::Finding]) -> Verdict {
    let findings = found
        .iter()
        .map(|f| {
            let severity = match f.severity.as_str() {
                "error" => Severity::High,
                "info" => Severity::Info,
                _ => Severity::Medium,
            };
            Finding::new(severity, headline(&f.message)).rule(f.rule.clone()).at(f.screen.clone(), None).detail(f.node.clone().unwrap_or_default())
        })
        .collect();
    Verdict { status: None, summary: String::new(), findings }
}

// --------------------------------------------------------------------------------------- Pruebas

/// A run of the repository's own tests from the editor (`tests_cmd`): the command, how it ended,
/// and — when it did not pass — the end of what it printed.
pub fn tests(command: &str, code: Option<i32>, output: &str, millis: u64) -> Verdict {
    let seconds = millis as f64 / 1000.0;
    let how = match code {
        Some(0) => format!("{seconds:.1}s"),
        Some(code) => format!("exit {code} · {seconds:.1}s"),
        None => format!("stopped · {seconds:.1}s"),
    };
    let summary = format!("{} · {how}", clip(command.trim(), 120));
    match code {
        Some(0) => Verdict { status: Some(Status::Passed), summary, findings: Vec::new() },
        Some(_) => Verdict { status: Some(Status::Failed), summary, findings: vec![Finding::new(Severity::High, clip(command.trim(), 200)).rule("test").detail(tail(output, 2_000))] },
        None => Verdict { status: Some(Status::Error), summary, findings: vec![Finding::new(Severity::High, clip(command.trim(), 200)).rule("test").detail(tail(output, 2_000))] },
    }
}

/// One request of an API client run and the tests it carried.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiCase {
    pub request: String,
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub error: String,
    #[serde(default)]
    pub tests: Vec<ApiTest>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiTest {
    pub name: String,
    pub passed: bool,
    #[serde(default)]
    pub error: String,
}

/// A collection run of the API client: a request that could not be sent and a test that did not
/// hold are findings; the summary counts the tests.
pub fn api_tests(collection: &str, cases: &[ApiCase]) -> Verdict {
    let mut findings = Vec::new();
    let (mut total, mut passed) = (0, 0);
    for case in cases {
        let name = if case.method.is_empty() { case.request.clone() } else { format!("{} {}", case.method, case.request) };
        if !case.error.trim().is_empty() {
            findings.push(Finding::new(Severity::High, name.clone()).rule("request").at(case.request.clone(), None).detail(clip(case.error.trim(), 800)));
        }
        for test in &case.tests {
            total += 1;
            if test.passed {
                passed += 1;
                continue;
            }
            let status = case.status.map(|s| format!("HTTP {s}\n")).unwrap_or_default();
            findings.push(Finding::new(Severity::High, format!("{name} › {}", test.name)).rule("test").at(case.request.clone(), None).detail(format!("{status}{}", clip(test.error.trim(), 800))));
        }
    }
    let summary = format!("{} · {passed}/{total}", clip(collection.trim(), 120));
    Verdict { status: Some(if findings.is_empty() { Status::Passed } else { Status::Failed }), summary, findings }
}

#[cfg(test)]
mod tests_of_adapters {
    use super::*;
    use crate::harness::verify::{CriterionResult, PolicyResult, Report};

    fn severities(verdict: &Verdict) -> Vec<Severity> {
        verdict.findings.iter().map(|f| f.severity).collect()
    }

    #[test]
    fn hdp_weighs_a_check_by_whether_the_profile_makes_it_mandatory() {
        let mut lint = PolicyResult::new("lint", "static", None, "failed");
        lint.findings = vec![crate::harness::verify::Finding { policy: "lint".into(), message: "Unexpected any\nsecond line".into(), file: Some("src/a.ts".into()), line: Some(12), expected: Some("0".into()), actual: Some("3".into()), action: Some("Type it".into()), ..Default::default() }];
        let mut advice = PolicyResult::new("size", "static", None, "failed");
        advice.mandatory = false;
        advice.output = "bundle grew 12%".into();
        let passed = PolicyResult::new("tests", "dynamic", None, "passed");
        let skipped = PolicyResult::new("e2e", "dynamic", None, "not-applicable");
        let report = Report {
            status: "failed".into(),
            risk: "medium".into(),
            policy_version: "1".into(),
            candidates: Default::default(),
            results: vec![lint, advice, passed, skipped],
            criteria: vec![CriterionResult { id: "AC-1".into(), mandatory: true, status: "failed".into(), missing: vec!["tests".into()] }],
            started_at: "x".into(),
            finished_at: "y".into(),
        };
        let verdict = hdp(&report);
        assert_eq!(verdict.status, Some(Status::Failed));
        assert_eq!(severities(&verdict), [Severity::High, Severity::Medium, Severity::High]);
        assert_eq!(verdict.summary, "1/3 · lint, size");
        let first = &verdict.findings[0];
        assert_eq!((first.title.as_str(), first.rule.as_str(), first.path.as_str(), first.line, first.fix.as_str()), ("Unexpected any", "lint", "src/a.ts", Some(12), "Type it"));
        assert!(first.detail.contains("expected: 0") && first.detail.contains("second line"), "{}", first.detail);
        // A check that failed without a finding still says what it printed.
        assert_eq!(verdict.findings[1].detail, "bundle grew 12%");
        assert_eq!(verdict.findings[2].rule, "acceptance");
    }

    #[test]
    fn a_clean_hdp_report_passes_and_counts_only_what_ran() {
        let report = Report {
            status: "passed".into(),
            risk: "low".into(),
            policy_version: "1".into(),
            candidates: Default::default(),
            results: vec![PolicyResult::new("lint", "static", None, "passed"), PolicyResult::new("e2e", "dynamic", None, "not-applicable")],
            criteria: vec![],
            started_at: "x".into(),
            finished_at: "y".into(),
        };
        let verdict = hdp(&report);
        assert_eq!((verdict.status, verdict.summary.as_str(), verdict.findings.len()), (Some(Status::Passed), "1/1", 0));
    }

    #[test]
    fn dependencies_read_osv_and_an_unreachable_osv_is_an_error() {
        use crate::deps::osv::{Advisory, Severity as Osv};
        let advisory = |id: &str, severity: Osv, fixed: Option<&str>| Advisory { id: id.into(), aliases: vec![], summary: "Prototype pollution".into(), severity, score: None, url: "https://osv.dev/x".into(), fixed: fixed.map(str::to_string), published: None };
        let found = advisory_finding_set(&[advisory("GHSA-1", Osv::Critical, Some("4.17.21")), advisory("GHSA-2", Osv::Unknown, None)]);
        assert_eq!(found.iter().map(|f| f.severity).collect::<Vec<_>>(), [Severity::Blocker, Severity::Medium]);
        assert_eq!((found[0].title.as_str(), found[0].fix.as_str(), found[0].rule.as_str()), ("lodash 4.17.20: Prototype pollution", "lodash ≥ 4.17.21", "GHSA-1"));
        assert_eq!(found[1].fix, "");
    }

    fn advisory_finding_set(advisories: &[crate::deps::osv::Advisory]) -> Vec<Finding> {
        advisories.iter().map(|a| advisory(a, "lodash", "4.17.20", "package.json")).collect()
    }

    #[test]
    fn a_secret_about_to_be_committed_fails_whatever_its_weight() {
        let hit = |severity: &str, line: u32| crate::secret_scan::SecretHit { file: ".env".into(), line, rule: "generic".into(), rule_name: "Generic API key".into(), severity: severity.into(), preview: "KEY=••••".into() };
        assert_eq!(secrets(&[]).status, Some(Status::Passed));
        let verdict = secrets(&[hit("warning", 0), hit("critical", 3)]);
        assert_eq!(verdict.status, Some(Status::Failed));
        assert_eq!(severities(&verdict), [Severity::Medium, Severity::Blocker]);
        assert_eq!((verdict.findings[0].line, verdict.findings[1].line), (None, Some(3)));
    }

    #[test]
    fn a_pull_requests_review_keeps_what_is_still_open() {
        let finding = |severidad: &str, severity: &str, estado: &str, lineas: Option<&str>| -> crate::review_memory::MemoryFinding {
            serde_json::from_value(serde_json::json!({
                "id": "f", "severity": severity, "severidad": severidad, "tipo": "Bug", "categoria": "Lógica", "subtitulo": "Divide entre cero\nmás", "archivo": "src/a.rs", "lineas": lineas, "confianza": 90, "estado": estado
            }))
            .unwrap()
        };
        let verdict = pr_review(&[finding("Crítico", "critical", "abierto", Some("L12-18")), finding("", "warning", "posteado", None), finding("Blocker", "critical", "resuelto", None), finding("Menor", "info", "falso_positivo", None)], false);
        assert_eq!(verdict.status, Some(Status::Failed));
        assert_eq!(severities(&verdict), [Severity::High, Severity::Medium]);
        assert_eq!((verdict.findings[0].title.as_str(), verdict.findings[0].line, verdict.findings[0].rule.as_str()), ("Divide entre cero", Some(12), "Bug · Lógica"));
        assert_eq!(pr_review(&[], true).status, Some(Status::Passed));
    }

    #[test]
    fn a_reviewer_agents_must_is_high_and_what_blocks_fails() {
        use crate::chain_review::{Finding as Asked, Severity as Weight};
        let found = [Asked { severity: Weight::Must, file: "a.rs".into(), line: Some(3), problem: "unwrap on user input".into(), check: "cargo test".into() }, Asked { severity: Weight::Nit, file: "b.rs".into(), line: None, problem: "name".into(), check: String::new() }];
        let verdict = agent_review(&found, 1);
        assert_eq!((verdict.status, severities(&verdict)), (Some(Status::Failed), vec![Severity::High, Severity::Low]));
        assert_eq!((verdict.findings[0].rule.as_str(), verdict.findings[0].fix.as_str()), ("must", "cargo test"));
        assert_eq!(agent_review(&found[1..], 0).status, Some(Status::Passed));
    }

    #[test]
    fn the_tests_a_review_ran_count_as_the_repositorys_tests() {
        use crate::reviewer::reports::TestReport;
        let ran = TestReport { total: 12, passed: 11, skipped: 1, duration_ms: 2_400, files: 2, ..Default::default() };
        let verdict = review_tests(&ran).unwrap();
        assert_eq!((verdict.status, verdict.summary.as_str()), (Some(Status::Passed), "review · 11/12 · 2.4s · 1 skipped"));
        let failed = review_tests(&TestReport { total: 3, passed: 2, failed: 1, files: 1, ..Default::default() }).unwrap();
        assert_eq!(failed.status, Some(Status::Failed));
        // No report file read, or no test in them: nothing is known, so nothing is kept.
        assert!(review_tests(&TestReport { total: 5, passed: 5, ..Default::default() }).is_none());
        assert!(review_tests(&TestReport { files: 1, ..Default::default() }).is_none());
    }

    #[test]
    fn a_test_run_says_how_it_ended() {
        assert_eq!(tests("npx vitest run", Some(0), "ok", 1_250), Verdict { status: Some(Status::Passed), summary: "npx vitest run · 1.2s".into(), findings: vec![] });
        let failed = tests("npx vitest run", Some(1), &format!("{}FAIL src/a.test.ts", "x".repeat(3_000)), 900);
        assert_eq!((failed.status, failed.summary.as_str()), (Some(Status::Failed), "npx vitest run · exit 1 · 0.9s"));
        assert!(failed.findings[0].detail.ends_with("FAIL src/a.test.ts") && failed.findings[0].detail.starts_with('…'));
        assert_eq!(tests("x", None, "", 0).status, Some(Status::Error));
    }

    #[test]
    fn an_api_run_counts_its_tests_and_keeps_what_did_not_hold() {
        let cases: Vec<ApiCase> = serde_json::from_value(serde_json::json!([
            { "request": "Crear cita", "method": "POST", "status": 201, "tests": [{ "name": "status is 201", "passed": true }, { "name": "has id", "passed": false, "error": "expected undefined to exist" }] },
            { "request": "Listar citas", "method": "GET", "error": "connect ECONNREFUSED" }
        ]))
        .unwrap();
        let verdict = api_tests("Citas", &cases);
        assert_eq!((verdict.status, verdict.summary.as_str()), (Some(Status::Failed), "Citas · 1/2"));
        assert_eq!(verdict.findings.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["POST Crear cita › has id", "GET Listar citas"]);
        assert!(verdict.findings[0].detail.starts_with("HTTP 201"));
        assert_eq!(api_tests("Citas", &cases[..0]).status, Some(Status::Passed));
    }

    #[test]
    fn a_designs_review_and_an_images_scan_leave_the_verdict_to_what_they_found() {
        let a11y = crate::design::a11y::Finding { severity: "error".into(), rule: "contrast".into(), screen: "Inicio".into(), node: Some("n1".into()), message: "Contraste 2.1:1".into() };
        let verdict = design(&[a11y]);
        assert_eq!((verdict.status, severities(&verdict)), (None, vec![Severity::High]));
        let scan = crate::containers::scan::ScanResult {
            scanner: "trivy".into(),
            findings: vec![crate::containers::scan::Finding { id: "CVE-1".into(), severity: "critical".into(), package: "openssl".into(), installed: "3.0.1".into(), fixed: "3.0.9".into(), title: "Overflow".into(), url: String::new() }],
            id: String::new(),
            scanned_at: String::new(),
            image_id: String::new(),
        };
        let verdict = image(&scan);
        assert_eq!((verdict.findings[0].severity, verdict.findings[0].fix.as_str(), verdict.summary.as_str()), (Severity::Blocker, "openssl ≥ 3.0.9", "trivy"));
    }
}
