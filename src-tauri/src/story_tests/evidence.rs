//! A story's test results as kept checks («Estado del commit»), about the story.
//!
//! A run of the repository's own runner is the check «Pruebas» (`quality::model::source::TESTS`),
//! like a file run from the editor: the same thing happened. A case a person marked by hand is
//! kept apart, as «Pruebas manuales» (`MANUAL_TESTS`): nothing ran, somebody looked — and a click
//! must never read as the repository's tests having passed on a commit.

use crate::quality::adapt::Verdict;
use crate::quality::model::{Finding, Severity, Status};

use super::outcome;

/// The rule a finding of these checks carries: which case it was.
pub const RULE_CASE: &str = "story_case";
pub const RULE_MANUAL: &str = "manual_case";

/// How one case ended in a run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaseOutcome {
    pub title: String,
    /// The criterion it proves, as its first line.
    pub criterion: String,
    pub test_path: String,
    /// One of [`outcome`].
    pub result: String,
    pub output: String,
}

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut: String = text.chars().take(limit).collect();
    format!("{cut}…")
}

fn tail(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.trim().to_string();
    }
    let cut: String = text.chars().skip(count - limit).collect();
    format!("…{}", cut.trim())
}

/// The first line of a criterion: what a row has room for.
pub fn headline(text: &str) -> String {
    clip(text.lines().find(|line| !line.trim().is_empty()).unwrap_or_default().trim(), 160)
}

/// A run of some of a story's cases with the repository's runner. Every case is listed — the ones
/// that passed as information — so the kept check says what it covered, not only that it passed.
/// `dirty`: the working copy had uncommitted changes, which the summary says, because the commit
/// alone is then not all that ran.
pub fn story_run(story_title: &str, runners: &[&str], cases: &[CaseOutcome], dirty: bool) -> Verdict {
    let passed = cases.iter().filter(|case| case.result == outcome::PASSED).count();
    let mut summary = format!("«{}» · {passed}/{}", clip(story_title.trim(), 80), cases.len());
    if !runners.is_empty() {
        summary.push_str(&format!(" · {}", runners.join(", ")));
    }
    if dirty {
        summary.push_str(" · uncommitted changes");
    }
    let findings = cases
        .iter()
        .map(|case| {
            let finding = match case.result.as_str() {
                outcome::PASSED => Finding::new(Severity::Info, clip(case.title.trim(), 200)).detail(case.criterion.clone()),
                _ => Finding::new(Severity::High, clip(case.title.trim(), 200)).detail(format!("{}\n\n{}", case.criterion, tail(&case.output, 2_000)).trim().to_string()),
            };
            finding.rule(RULE_CASE).at(case.test_path.clone(), None)
        })
        .collect();
    let status = if cases.iter().any(|case| case.result == outcome::FAILED) {
        Status::Failed
    } else if cases.iter().any(|case| case.result != outcome::PASSED) {
        Status::Error
    } else {
        Status::Passed
    };
    Verdict { status: Some(status), summary, findings }
}

/// A case a person marked by hand, with what they wrote.
pub fn manual_mark(story_title: &str, case_title: &str, criterion: &str, passed: bool, note: &str) -> Verdict {
    let summary = format!("«{}» · {}", clip(story_title.trim(), 80), clip(case_title.trim(), 120));
    let detail = [criterion.trim(), note.trim()].iter().filter(|part| !part.is_empty()).cloned().collect::<Vec<_>>().join("\n\n");
    let finding = Finding::new(if passed { Severity::Info } else { Severity::High }, clip(case_title.trim(), 200)).rule(RULE_MANUAL).detail(clip(&detail, 2_000));
    Verdict { status: Some(if passed { Status::Passed } else { Status::Failed }), summary, findings: vec![finding] }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn case(title: &str, result: &str, output: &str) -> CaseOutcome {
        CaseOutcome { title: title.into(), criterion: "Dado un cliente con pedidos".into(), test_path: "e2e/pedidos.spec.ts".into(), result: result.into(), output: output.into() }
    }

    #[test]
    fn a_run_lists_every_case_and_fails_on_the_one_that_failed() {
        let verdict = story_run("Ver mis pedidos", &["Playwright"], &[case("La lista sale ordenada", outcome::PASSED, "ok"), case("Mensaje sin pedidos", outcome::FAILED, "Error: expected «Aún no tienes pedidos»")], false);
        assert_eq!((verdict.status, verdict.summary.as_str()), (Some(Status::Failed), "«Ver mis pedidos» · 1/2 · Playwright"));
        assert_eq!(verdict.findings.iter().map(|f| (f.severity, f.rule.as_str(), f.path.as_str())).collect::<Vec<_>>(), [(Severity::Info, RULE_CASE, "e2e/pedidos.spec.ts"), (Severity::High, RULE_CASE, "e2e/pedidos.spec.ts")]);
        assert!(verdict.findings[1].detail.contains("Dado un cliente con pedidos") && verdict.findings[1].detail.contains("expected «Aún no tienes pedidos»"));
    }

    #[test]
    fn a_run_that_could_not_finish_is_not_a_pass_and_uncommitted_changes_are_said() {
        let stopped = story_run("Ver mis pedidos", &["Vitest"], &[case("La lista sale ordenada", outcome::PASSED, ""), case("Mensaje sin pedidos", outcome::ERROR, "Stopped")], true);
        assert_eq!((stopped.status, stopped.summary.as_str()), (Some(Status::Error), "«Ver mis pedidos» · 1/2 · Vitest · uncommitted changes"));
        let clean = story_run("Ver mis pedidos", &["Vitest", "Jest"], &[case("La lista sale ordenada", outcome::PASSED, "")], false);
        assert_eq!((clean.status, clean.summary.as_str()), (Some(Status::Passed), "«Ver mis pedidos» · 1/1 · Vitest, Jest"));
    }

    #[test]
    fn a_mark_by_hand_carries_what_the_person_wrote() {
        let failed = manual_mark("Ver mis pedidos", "El detalle muestra el seguimiento", "Dado un pedido enviado", false, "No aparece el número en móvil");
        assert_eq!((failed.status, failed.findings[0].severity, failed.findings[0].rule.as_str()), (Some(Status::Failed), Severity::High, RULE_MANUAL));
        assert_eq!(failed.findings[0].detail, "Dado un pedido enviado\n\nNo aparece el número en móvil");
        let passed = manual_mark("Ver mis pedidos", "El detalle muestra el seguimiento", "", true, "");
        assert_eq!((passed.status, passed.findings[0].severity, passed.summary.as_str()), (Some(Status::Passed), Severity::Info, "«Ver mis pedidos» · El detalle muestra el seguimiento"));
    }
}
