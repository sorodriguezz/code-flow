//! One shape for what a check found, and one for the check.

use serde::{Deserialize, Serialize};

/// How bad a finding is, on the one scale every source is read into. Ordered worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    /// Must be fixed before this ships: a failed gate, a leaked secret, a critical vulnerability.
    Blocker,
    High,
    Medium,
    Low,
    /// Said for the record; nothing to do.
    Info,
}

impl Severity {
    pub const ALL: [Severity; 5] = [Severity::Blocker, Severity::High, Severity::Medium, Severity::Low, Severity::Info];

    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Blocker => "blocker",
            Severity::High => "high",
            Severity::Medium => "medium",
            Severity::Low => "low",
            Severity::Info => "info",
        }
    }

    pub fn parse(text: &str) -> Option<Severity> {
        Severity::ALL.into_iter().find(|s| s.as_str() == text)
    }

    /// A severity as some source wrote it — Sonar's, OSV's, a reviewer's, a model's — on this scale.
    /// The words are the ones the sources in this app use; one nobody knows is `Medium`, so an
    /// unfamiliar scale neither hides a finding nor raises an alarm.
    pub fn read(text: &str) -> Severity {
        match text.trim().to_ascii_lowercase().as_str() {
            "blocker" | "critical" | "crit" | "fatal" | "error" | "fail" | "failed" | "bloqueante" | "crítico" | "critico" | "must" => Severity::Blocker,
            "high" | "major" | "important" | "alta" | "alto" | "serious" | "should" => Severity::High,
            "medium" | "moderate" | "warning" | "warn" | "media" | "medio" | "minor_major" => Severity::Medium,
            "low" | "minor" | "baja" | "bajo" | "nit" | "suggestion" | "style" | "could" => Severity::Low,
            "info" | "informational" | "note" | "hint" | "none" | "pass" | "ok" => Severity::Info,
            _ => Severity::Medium,
        }
    }
}

/// How a run ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// It ran and nothing stands in the way.
    Passed,
    /// It ran and something does: a blocker or a high finding, or the source's own gate said no.
    Failed,
    /// It could not run to the end: a tool missing, a network refusal. Says nothing about the code.
    Error,
}

impl Status {
    pub fn as_str(self) -> &'static str {
        match self {
            Status::Passed => "passed",
            Status::Failed => "failed",
            Status::Error => "error",
        }
    }

    pub fn parse(text: &str) -> Status {
        match text {
            "passed" => Status::Passed,
            "failed" => Status::Failed,
            _ => Status::Error,
        }
    }
}

/// Who checked. A fixed list: the view draws one row per source, in this order.
pub mod source {
    /// HDP's verification of a change against the repository's standards.
    pub const HDP: &str = "hdp";
    /// The Revisor: build, tests and SonarQube's quality gate.
    pub const REVIEWER: &str = "reviewer";
    /// Vulnerable or outdated dependencies.
    pub const DEPS: &str = "deps";
    /// Secrets found in what is about to leave the computer.
    pub const SECRETS: &str = "secrets";
    /// Vulnerabilities in a container image.
    pub const IMAGES: &str = "images";
    /// An AI review of a pull request.
    pub const PR_REVIEW: &str = "pr_review";
    /// The review step of an agent chain, and a team's definition of done.
    pub const AGENTS: &str = "agents";
    /// «Revisión» in Diseño: accessibility and layout.
    pub const DESIGN: &str = "design";
    /// A design compared with the page that was built from it.
    pub const DESIGN_DIFF: &str = "design_diff";
    /// A run of the API client's tests.
    pub const API_TESTS: &str = "api_tests";
    /// A run of the repository's own tests: from the editor, or a story's cases (`story_tests`).
    pub const TESTS: &str = "tests";
    /// A story's test case a person ran by hand and marked. Apart from [`TESTS`] on purpose:
    /// nothing ran, so it must not read as the repository's tests having passed.
    pub const MANUAL_TESTS: &str = "manual_tests";
    /// Two versions of an API contract compared.
    pub const CONTRACT: &str = "contract";

    /// The repository's documents held against its files and its code (`docs_check`): what they
    /// cite that is gone.
    pub const DOCS: &str = "docs";

    pub const ALL: [&str; 14] = [HDP, REVIEWER, TESTS, MANUAL_TESTS, API_TESTS, DEPS, SECRETS, DOCS, IMAGES, PR_REVIEW, AGENTS, DESIGN, DESIGN_DIFF, CONTRACT];

    #[cfg(test)]
    pub fn known(source: &str) -> bool {
        ALL.contains(&source)
    }
}

/// One thing a check found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub severity: Severity,
    /// The source's own name for what was broken (`typescript:S1854`, `GHSA-…`, `contrast`), or empty.
    #[serde(default)]
    pub rule: String,
    pub title: String,
    /// Where: a file of the repository, a package, an image, a screen. Empty when it is about the whole.
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub line: Option<u32>,
    #[serde(default)]
    pub detail: String,
    /// What to do about it, when the source says.
    #[serde(default)]
    pub fix: String,
}

impl Finding {
    pub fn new(severity: Severity, title: impl Into<String>) -> Finding {
        Finding { severity, rule: String::new(), title: title.into(), path: String::new(), line: None, detail: String::new(), fix: String::new() }
    }

    pub fn rule(mut self, rule: impl Into<String>) -> Finding {
        self.rule = rule.into();
        self
    }

    pub fn at(mut self, path: impl Into<String>, line: Option<u32>) -> Finding {
        self.path = path.into();
        self.line = line;
        self
    }

    pub fn detail(mut self, detail: impl Into<String>) -> Finding {
        self.detail = detail.into();
        self
    }

    pub fn fix(mut self, fix: impl Into<String>) -> Finding {
        self.fix = fix.into();
        self
    }
}

/// How many findings of each severity a run left.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
    pub blocker: u32,
    pub high: u32,
    pub medium: u32,
    pub low: u32,
    pub info: u32,
}

impl Counts {
    pub fn of(findings: &[Finding]) -> Counts {
        let mut counts = Counts::default();
        for finding in findings {
            match finding.severity {
                Severity::Blocker => counts.blocker += 1,
                Severity::High => counts.high += 1,
                Severity::Medium => counts.medium += 1,
                Severity::Low => counts.low += 1,
                Severity::Info => counts.info += 1,
            }
        }
        counts
    }

    pub fn total(&self) -> u32 {
        self.blocker + self.high + self.medium + self.low + self.info
    }

    /// Whether anything found stands in the way.
    pub fn blocks(&self) -> bool {
        self.blocker > 0 || self.high > 0
    }
}

/// A check that is about to be kept: what ran, on what, and what it found.
#[derive(Debug, Clone)]
pub struct NewRun {
    pub workspace_id: String,
    /// The repository it ran on; empty for a check that belongs to none (a design's review).
    pub project_id: String,
    pub source: &'static str,
    /// What it was about, as a `links::EntityRef` (`pr:p1:42`, `design:d1`, `story:s1`), or empty.
    pub subject: String,
    pub branch: String,
    pub sha: String,
    /// The source's own verdict, when it has one; otherwise decided from the findings.
    pub status: Option<Status>,
    /// One line a person reads first: «Quality Gate: failed», «3 vulnerable packages».
    pub summary: String,
    pub findings: Vec<Finding>,
}

impl NewRun {
    pub fn new(source: &'static str, workspace_id: impl Into<String>, project_id: impl Into<String>) -> NewRun {
        NewRun {
            workspace_id: workspace_id.into(),
            project_id: project_id.into(),
            source,
            subject: String::new(),
            branch: String::new(),
            sha: String::new(),
            status: None,
            summary: String::new(),
            findings: Vec::new(),
        }
    }

    pub fn about(mut self, subject: impl Into<String>) -> NewRun {
        self.subject = subject.into();
        self
    }

    pub fn on(mut self, branch: impl Into<String>, sha: impl Into<String>) -> NewRun {
        self.branch = branch.into();
        self.sha = sha.into();
        self
    }

    /// Says the outcome outright, instead of leaving it to be read off the findings.
    #[cfg(test)]
    pub fn status(mut self, status: Status) -> NewRun {
        self.status = Some(status);
        self
    }

    pub fn summary(mut self, summary: impl Into<String>) -> NewRun {
        self.summary = summary.into();
        self
    }

    pub fn findings(mut self, findings: Vec<Finding>) -> NewRun {
        self.findings = findings;
        self
    }

    /// The verdict: the source's, or — when it gave none — failed if anything found blocks.
    pub fn verdict(&self) -> Status {
        self.status.unwrap_or(if Counts::of(&self.findings).blocks() { Status::Failed } else { Status::Passed })
    }
}

/// A check that was kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub workspace_id: String,
    pub project_id: String,
    pub source: String,
    pub subject: String,
    pub branch: String,
    pub sha: String,
    pub status: Status,
    pub counts: Counts,
    pub summary: String,
    pub created_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_scale_lands_on_the_one_scale() {
        for (theirs, ours) in [
            ("BLOCKER", Severity::Blocker),
            ("CRITICAL", Severity::Blocker),
            ("error", Severity::Blocker),
            ("MAJOR", Severity::High),
            ("high", Severity::High),
            ("MODERATE", Severity::Medium),
            ("warning", Severity::Medium),
            ("MINOR", Severity::Low),
            ("nit", Severity::Low),
            ("INFO", Severity::Info),
            ("something new", Severity::Medium),
        ] {
            assert_eq!(Severity::read(theirs), ours, "{theirs}");
        }
        for severity in Severity::ALL {
            assert_eq!(Severity::parse(severity.as_str()), Some(severity));
        }
        assert!(Severity::Blocker < Severity::Info, "worst first");
    }

    #[test]
    fn a_run_fails_on_what_blocks_unless_its_source_said_otherwise() {
        let run = NewRun::new(source::DEPS, "w1", "p1");
        assert_eq!(run.verdict(), Status::Passed);
        let low = run.clone().findings(vec![Finding::new(Severity::Low, "x"), Finding::new(Severity::Medium, "y")]);
        assert_eq!(low.verdict(), Status::Passed);
        let high = run.clone().findings(vec![Finding::new(Severity::High, "x")]);
        assert_eq!(high.verdict(), Status::Failed);
        // Sonar's gate can pass with a major issue open, and fail with none listed.
        assert_eq!(high.status(Status::Passed).verdict(), Status::Passed);
        assert_eq!(run.status(Status::Error).verdict(), Status::Error);
    }

    #[test]
    fn counts_add_up() {
        let counts = Counts::of(&[Finding::new(Severity::Blocker, "a"), Finding::new(Severity::Low, "b"), Finding::new(Severity::Low, "c")]);
        assert_eq!((counts.blocker, counts.low, counts.total(), counts.blocks()), (1, 2, 3, true));
        assert!(source::known("hdp") && !source::known("lint"));
    }
}
