//! A story's cases read against its criteria as they are now, and against the commit in view.
//!
//! Two things move under a case after it is written. The criteria are a list a person edits —
//! one is reworded, another removed, the rest shift up — and the repository gets new commits. So
//! a case is tied to its criterion by the text it was written for ([`tie`]), and how it ended
//! counts only on the commit it ran on ([`standing`]): on a later one it is «en un commit
//! anterior», which proves nothing about the code as it stands.

use std::collections::HashMap;

use serde::Serialize;

use super::{outcome, TestCase};

/// How a case finds its criterion in the list as it is now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tie {
    /// The criterion reads as it did when the case was written — wherever it sits now.
    Exact,
    /// There is still a criterion at that place, but its text changed since: the case may no
    /// longer prove what it says.
    Drifted,
    /// The criterion is gone.
    Orphan,
}

fn same_text(a: &str, b: &str) -> bool {
    let fold = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
    fold(a) == fold(b)
}

/// Where a case written for criterion `index` (0-based), which then read `text`, belongs now.
/// Its own place first; then wherever that exact text moved to; then its place again, as drifted.
pub fn tie(criteria: &[String], index: i64, text: &str) -> (Tie, Option<usize>) {
    let at = usize::try_from(index).ok().filter(|i| *i < criteria.len());
    if let Some(i) = at.filter(|i| same_text(&criteria[*i], text)) {
        return (Tie::Exact, Some(i));
    }
    if !text.trim().is_empty() {
        if let Some(moved) = criteria.iter().position(|criterion| same_text(criterion, text)) {
            return (Tie::Exact, Some(moved));
        }
    }
    match at {
        Some(i) => (Tie::Drifted, Some(i)),
        None => (Tie::Orphan, None),
    }
}

/// How a case's last result stands against the commit its repository is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Standing {
    /// It never ran.
    None,
    /// It ran on the commit in view — or carries no commit at all (a mark on a story with no
    /// repository), which is never called old because it never said which code it was about.
    Current,
    /// It ran on another commit: «en un commit anterior».
    Stale,
}

/// Whether two hashes name the same commit, one of them possibly short.
fn same_commit(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && (a.starts_with(b) || b.starts_with(a))
}

/// `heads` is where each repository stands: project id → the commit checked out. A repository
/// that is not there (gone, or not a git folder) cannot vouch for a result that names a commit.
pub fn standing(case: &TestCase, heads: &HashMap<String, String>) -> Standing {
    if case.result.is_empty() {
        return Standing::None;
    }
    if case.result_sha.is_empty() {
        return Standing::Current;
    }
    match heads.get(&case.project_id) {
        Some(head) if same_commit(head, &case.result_sha) => Standing::Current,
        _ => Standing::Stale,
    }
}

/// What can be said of one criterion from its accepted cases.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CriterionState {
    /// No accepted case: «sin cubrir».
    Uncovered,
    /// It has cases, but not all of them passed on the commit in view: never run, run on an
    /// older commit, or written for a text the criterion no longer has.
    Unproven,
    /// Every case of it passed on the commit in view.
    Passing,
    /// A case of it failed, or could not finish, on the commit in view.
    Failing,
}

/// A case with where it belongs and how its result stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseView {
    #[serde(flatten)]
    pub case: TestCase,
    pub tie: Tie,
    /// The criterion it belongs to now (0-based), or `None` for an orphan.
    pub criterion: Option<usize>,
    pub standing: Standing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CriterionCoverage {
    pub index: usize,
    pub text: String,
    pub state: CriterionState,
    /// Accepted cases tied to it.
    pub cases: usize,
    /// Proposals for it that nobody decided on yet. They cover nothing until accepted.
    pub proposed: usize,
    /// One of its cases was written for a text it no longer has.
    pub drifted: bool,
}

/// A story's coverage in numbers: its criteria by state, and what is waiting for a person.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub criteria: usize,
    pub passing: usize,
    pub failing: usize,
    pub unproven: usize,
    pub uncovered: usize,
    /// Accepted cases, and proposals waiting.
    pub cases: usize,
    pub proposed: usize,
    /// Cases whose criterion is gone.
    pub orphans: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Coverage {
    pub cases: Vec<CaseView>,
    pub criteria: Vec<CriterionCoverage>,
    pub summary: Summary,
}

/// Reads `cases` against `criteria` and `heads` (see [`standing`]).
pub fn coverage(criteria: &[String], cases: Vec<TestCase>, heads: &HashMap<String, String>) -> Coverage {
    let cases: Vec<CaseView> = cases
        .into_iter()
        .map(|case| {
            let (tie, criterion) = tie(criteria, case.criterion_index, &case.criterion_text);
            let standing = standing(&case, heads);
            CaseView { case, tie, criterion, standing }
        })
        .collect();
    let rows: Vec<CriterionCoverage> = criteria
        .iter()
        .enumerate()
        .map(|(index, text)| {
            let own = || cases.iter().filter(move |view| view.criterion == Some(index));
            let accepted: Vec<&CaseView> = own().filter(|view| view.case.accepted()).collect();
            let now = |view: &&&CaseView| view.standing == Standing::Current;
            let state = if accepted.is_empty() {
                CriterionState::Uncovered
            } else if accepted.iter().filter(now).any(|view| view.case.result != outcome::PASSED) {
                CriterionState::Failing
            } else if accepted.iter().all(|view| view.standing == Standing::Current && view.tie == Tie::Exact && view.case.result == outcome::PASSED) {
                CriterionState::Passing
            } else {
                CriterionState::Unproven
            };
            CriterionCoverage { index, text: text.clone(), state, cases: accepted.len(), proposed: own().filter(|view| !view.case.accepted()).count(), drifted: accepted.iter().any(|view| view.tie == Tie::Drifted) }
        })
        .collect();
    let count = |state: CriterionState| rows.iter().filter(|row| row.state == state).count();
    let summary = Summary {
        criteria: rows.len(),
        passing: count(CriterionState::Passing),
        failing: count(CriterionState::Failing),
        unproven: count(CriterionState::Unproven),
        uncovered: count(CriterionState::Uncovered),
        cases: cases.iter().filter(|view| view.case.accepted()).count(),
        proposed: cases.iter().filter(|view| !view.case.accepted()).count(),
        orphans: cases.iter().filter(|view| view.tie == Tie::Orphan).count(),
    };
    Coverage { cases, criteria: rows, summary }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::story_tests::{by, kind, status};

    const LIST: &str = "Dado un cliente con pedidos\nCuando abre «Mis pedidos»\nEntonces ve la lista ordenada por fecha";
    const EMPTY: &str = "Dado un cliente sin pedidos\nCuando abre «Mis pedidos»\nEntonces ve un mensaje vacío";
    const TRACKING: &str = "Dado un pedido enviado\nCuando abre su detalle\nEntonces ve el número de seguimiento";

    fn criteria() -> Vec<String> {
        vec![LIST.into(), EMPTY.into(), TRACKING.into()]
    }

    fn case(id: &str, index: i64, text: &str) -> TestCase {
        TestCase {
            id: id.into(),
            story_id: "s1".into(),
            seq: 0,
            criterion_index: index,
            criterion_text: text.into(),
            title: id.into(),
            steps: String::new(),
            kind: kind::UNIT.into(),
            status: status::ACCEPTED.into(),
            origin: "ai".into(),
            project_id: "p1".into(),
            test_path: String::new(),
            write_requested_at: String::new(),
            result: String::new(),
            result_by: String::new(),
            result_note: String::new(),
            result_output: String::new(),
            result_command: String::new(),
            result_branch: String::new(),
            result_sha: String::new(),
            result_dirty: false,
            result_at: String::new(),
            result_run_id: String::new(),
            defect_uid: String::new(),
            defect_key: String::new(),
            defect_url: String::new(),
            defect_at: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    fn ran(mut case: TestCase, result: &str, sha: &str) -> TestCase {
        case.result = result.into();
        case.result_by = by::RUNNER.into();
        case.result_sha = sha.into();
        case
    }

    fn heads(sha: &str) -> HashMap<String, String> {
        HashMap::from([("p1".to_string(), sha.to_string())])
    }

    #[test]
    fn a_case_follows_its_criterion_when_the_list_is_edited() {
        let now = criteria();
        assert_eq!(tie(&now, 1, EMPTY), (Tie::Exact, Some(1)));
        // Spacing is not a rewording.
        assert_eq!(tie(&now, 1, &EMPTY.replace('\n', "  \n ")), (Tie::Exact, Some(1)));
        // The first criterion was removed: the others moved up, and the case goes with its text.
        let shorter: Vec<String> = now[1..].to_vec();
        assert_eq!(tie(&shorter, 2, TRACKING), (Tie::Exact, Some(1)));
        // Reworded in place: still there, no longer the same.
        let mut reworded = now.clone();
        reworded[1] = "Dado un cliente sin pedidos\nEntonces ve un botón «Comprar»".into();
        assert_eq!(tie(&reworded, 1, EMPTY), (Tie::Drifted, Some(1)));
        // Gone, and nothing reads like it.
        assert_eq!(tie(&shorter, 2, LIST), (Tie::Orphan, None));
        assert_eq!(tie(&now, -1, "otro"), (Tie::Orphan, None));
        // A case written with no text kept is its place's.
        assert_eq!(tie(&now, 0, ""), (Tie::Drifted, Some(0)));
    }

    #[test]
    fn a_result_speaks_only_for_the_commit_it_ran_on() {
        let passed = ran(case("a", 0, LIST), outcome::PASSED, "abc1234def");
        assert_eq!(standing(&case("a", 0, LIST), &heads("abc1234def")), Standing::None);
        assert_eq!(standing(&passed, &heads("abc1234def")), Standing::Current);
        assert_eq!(standing(&passed, &heads("abc1234")), Standing::Current, "a short hash of the same commit");
        assert_eq!(standing(&passed, &heads("fff0000")), Standing::Stale);
        assert_eq!(standing(&passed, &HashMap::new()), Standing::Stale, "no repository to vouch for it");
        // A person's mark on a story with no repository names no commit.
        let mut marked = ran(case("m", 0, LIST), outcome::PASSED, "");
        marked.result_by = by::PERSON.into();
        marked.project_id = String::new();
        assert_eq!(standing(&marked, &HashMap::new()), Standing::Current);
    }

    #[test]
    fn a_story_says_which_criteria_pass_fail_or_have_no_case() {
        let mut proposal = case("idea", 2, TRACKING);
        proposal.status = status::PROPOSED.into();
        let read = coverage(
            &criteria(),
            vec![ran(case("lista", 0, LIST), outcome::PASSED, "aaa1111"), ran(case("lista-2", 0, LIST), outcome::PASSED, "aaa1111"), ran(case("vacio", 1, EMPTY), outcome::FAILED, "aaa1111"), proposal],
            &heads("aaa1111"),
        );
        let states: Vec<CriterionState> = read.criteria.iter().map(|row| row.state).collect();
        // A proposal nobody accepted covers nothing.
        assert_eq!(states, [CriterionState::Passing, CriterionState::Failing, CriterionState::Uncovered]);
        assert_eq!((read.criteria[2].cases, read.criteria[2].proposed), (0, 1));
        assert_eq!(read.summary, Summary { criteria: 3, passing: 1, failing: 1, unproven: 0, uncovered: 1, cases: 3, proposed: 1, orphans: 0 });
    }

    #[test]
    fn a_later_commit_leaves_what_passed_unproven() {
        let cases = vec![ran(case("lista", 0, LIST), outcome::PASSED, "aaa1111"), ran(case("vacio", 1, EMPTY), outcome::FAILED, "aaa1111"), case("seguimiento", 2, TRACKING)];
        let later = coverage(&criteria(), cases, &heads("bbb2222"));
        let states: Vec<CriterionState> = later.criteria.iter().map(|row| row.state).collect();
        // Neither the pass nor the failure is about this commit; the third never ran.
        assert_eq!(states, [CriterionState::Unproven, CriterionState::Unproven, CriterionState::Unproven]);
        assert!(later.cases.iter().take(2).all(|view| view.standing == Standing::Stale));
    }

    #[test]
    fn one_case_that_did_not_run_keeps_its_criterion_from_passing() {
        let read = coverage(&criteria(), vec![ran(case("lista", 0, LIST), outcome::PASSED, "aaa1111"), case("lista-2", 0, LIST), ran(case("corte", 1, EMPTY), outcome::ERROR, "aaa1111")], &heads("aaa1111"));
        assert_eq!(read.criteria[0].state, CriterionState::Unproven);
        assert_eq!(read.criteria[1].state, CriterionState::Failing, "a run that could not finish is not a pass");
    }

    #[test]
    fn a_reworded_criterion_is_not_proved_by_a_case_written_for_the_old_text() {
        let mut now = criteria();
        now[0] = "Dado un cliente con pedidos\nEntonces ve la lista ordenada por estado".into();
        let read = coverage(&now, vec![ran(case("lista", 0, LIST), outcome::PASSED, "aaa1111"), ran(case("perdido", 7, "Un criterio que ya no está"), outcome::PASSED, "aaa1111")], &heads("aaa1111"));
        assert_eq!((read.criteria[0].state, read.criteria[0].drifted), (CriterionState::Unproven, true));
        assert_eq!(read.summary.orphans, 1);
        assert_eq!(read.cases[1].criterion, None);
        // A failure is still said, whatever the text.
        let failing = coverage(&now, vec![ran(case("lista", 0, LIST), outcome::FAILED, "aaa1111")], &heads("aaa1111"));
        assert_eq!(failing.criteria[0].state, CriterionState::Failing);
    }
}
