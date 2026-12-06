//! «De la historia a la prueba»: the test cases of a user story, each tied to the acceptance
//! criterion it proves, the test file it became, and how it last ended.
//!
//! A story's verification against the code (`verify_stories`) is a model's reading of the
//! repository. This is the other half: something that ran. The pieces:
//!
//! * [`store`] — the cases, kept with their story;
//! * [`propose`] — what an engine is asked for, and its answer read into proposals a person
//!   accepts, edits or discards one by one;
//! * [`detect`] — which runner a repository has (Playwright, Vitest, Jest — and what it has
//!   instead when it has none of them), the command for a few files, and the file a case's test
//!   was written to;
//! * [`coverage`] — cases against criteria: which criterion has none, which passes on the commit
//!   in view, which fails;
//! * [`evidence`] — a run, or a person's mark, as a kept check (`quality`) about the story, and a
//!   failure as the text of a defect.
//!
//! A result is written by what ran the test or by the person who marked it — never by a model
//! (`scripts/app-catalog.mjs`) — and it speaks for the commit it ran on only.

pub mod coverage;
pub mod detect;
pub mod evidence;
pub mod propose;
pub mod store;

use serde::Serialize;

pub fn migrate(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    store::migrate(conn)
}

/// What a case exercises. The first three are run by a runner; the last by a person.
pub mod kind {
    pub const UNIT: &str = "unit";
    pub const INTEGRATION: &str = "integration";
    pub const E2E: &str = "e2e";
    pub const MANUAL: &str = "manual";

    /// A kind as a model or a form wrote it. One nobody knows is manual: a person can always run
    /// a case by hand, and nothing is promised that a runner would have to keep.
    pub fn read(text: &str) -> &'static str {
        match text.trim().to_lowercase().replace(['_', ' '], "-").as_str() {
            "unit" | "unitaria" | "unitario" | "unidad" => UNIT,
            "integration" | "integracion" | "integración" | "api" | "component" | "componente" => INTEGRATION,
            "e2e" | "end-to-end" | "extremo-a-extremo" | "ui" | "playwright" | "browser" => E2E,
            _ => MANUAL,
        }
    }

    pub fn automated(kind: &str) -> bool {
        kind != MANUAL
    }
}

/// Where a case stands with the person: proposed by an engine and waiting, or theirs.
pub mod status {
    pub const PROPOSED: &str = "proposed";
    pub const ACCEPTED: &str = "accepted";
}

/// How a case last ended.
pub mod outcome {
    pub const PASSED: &str = "passed";
    pub const FAILED: &str = "failed";
    /// The runner could not finish (stopped, timed out): it says nothing about the code.
    pub const ERROR: &str = "error";
}

/// Who says how it ended.
pub mod by {
    pub const RUNNER: &str = "runner";
    pub const PERSON: &str = "person";
}

/// One test case of a story.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestCase {
    pub id: String,
    pub story_id: String,
    pub seq: i64,
    /// The criterion it proves: its place among the story's criteria when the case was written
    /// (0-based), and that criterion's text then. Criteria have no ids — they are a list a person
    /// edits — so both are kept, and [`coverage::tie`] reads them against the list as it is now.
    pub criterion_index: i64,
    pub criterion_text: String,
    pub title: String,
    /// Given / when / then, or numbered steps: what is done and what must be seen.
    pub steps: String,
    /// One of [`kind`].
    pub kind: String,
    /// One of [`status`].
    pub status: String,
    /// `ai` when an engine proposed it, `person` when it was written by hand.
    pub origin: String,
    /// The repository its test lives in, once there is one; empty before, and for a manual case
    /// of a story with no repository.
    pub project_id: String,
    /// The test file, relative to the repository. Empty until it is written and found.
    pub test_path: String,
    /// When «Escribir la prueba» handed the case to the repository's chat.
    pub write_requested_at: String,
    /// One of [`outcome`], or empty while it never ran.
    pub result: String,
    /// One of [`by`].
    pub result_by: String,
    /// What the person wrote when marking it.
    pub result_note: String,
    /// The end of what the runner printed.
    pub result_output: String,
    pub result_command: String,
    pub result_branch: String,
    /// The commit the repository was on. Empty for a mark on a story with no repository.
    pub result_sha: String,
    /// The working copy had changes that were not committed: the result is about that commit
    /// plus those changes.
    pub result_dirty: bool,
    pub result_at: String,
    /// The kept check (`quality_runs.id`) this result is part of.
    pub result_run_id: String,
    /// The defect reported from a failure: its uid on the board, what the board calls it, its page.
    pub defect_uid: String,
    pub defect_key: String,
    pub defect_url: String,
    pub defect_at: String,
    pub created_at: String,
    pub updated_at: String,
}

impl TestCase {
    pub fn accepted(&self) -> bool {
        self.status == status::ACCEPTED
    }

    pub fn automated(&self) -> bool {
        kind::automated(&self.kind)
    }

    /// The short mark its test file carries (`codeflow:case=1a2b3c4d`), which is how the file is
    /// found after a chat wrote it wherever the repository keeps its tests.
    pub fn marker(&self) -> String {
        detect::marker(&self.id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_is_read_however_it_was_written() {
        for (written, read) in [("unit", kind::UNIT), ("Unitaria", kind::UNIT), ("Integración", kind::INTEGRATION), ("end to end", kind::E2E), ("E2E", kind::E2E), ("end_to_end", kind::E2E), ("manual", kind::MANUAL), ("exploratoria", kind::MANUAL), ("", kind::MANUAL)] {
            assert_eq!(kind::read(written), read, "{written}");
        }
        assert!(kind::automated(kind::E2E) && !kind::automated(kind::MANUAL));
    }
}
