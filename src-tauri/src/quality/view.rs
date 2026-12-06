//! What «Estado del commit» shows for a repository: the last run of each source, read against where the
//! repository stands now — the branch it is on and the commit at its tip.

use rusqlite::Connection;
use serde::Serialize;

use super::model::Run;
use super::store;

/// A kept run, and how it stands against the commit being looked at.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunView {
    #[serde(flatten)]
    pub run: Run,
    /// It ran on this branch, but on a commit that is no longer its tip: what it says may be about
    /// code that has changed since.
    pub stale: bool,
    /// The source never ran on this branch: this is its last run on another one.
    pub elsewhere: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub branch: String,
    pub sha: String,
    /// Newest first within the order of the sources (`model::source::ALL`).
    pub runs: Vec<RunView>,
}

/// One repository of a workspace, with what was verified on the branch it is on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOverview {
    pub project_id: String,
    #[serde(flatten)]
    pub overview: Overview,
}

/// «Estado del commit» across a workspace: every repository that has a kept run, and the checks that belong
/// to no repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceOverview {
    pub projects: Vec<ProjectOverview>,
    pub loose: Vec<Run>,
}

/// How many loose checks the workspace's view is given.
pub const LOOSE: usize = 12;

/// The workspace's repositories as `(project, branch, sha)` — where each one stands — read against
/// what was kept. A repository nothing ever ran on is left out: it has nothing to show.
pub fn workspace(conn: &Connection, workspace_id: &str, places: &[(String, String, String)]) -> rusqlite::Result<WorkspaceOverview> {
    let mut projects = Vec::new();
    for (project_id, branch, sha) in places {
        let overview = overview(conn, project_id, branch, sha)?;
        if !overview.runs.is_empty() {
            projects.push(ProjectOverview { project_id: project_id.clone(), overview });
        }
    }
    Ok(WorkspaceOverview { projects, loose: store::loose(conn, workspace_id, LOOSE)? })
}

/// Whether two hashes name the same commit, one of them possibly short.
fn same_commit(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && (a.starts_with(b) || b.starts_with(a))
}

/// The last run of each source for `project_id`, as seen from `branch` at `sha`. A run with no
/// commit of its own (a reviewer agent's verdict) is never called stale: it does not say which
/// commit it read.
pub fn overview(conn: &Connection, project_id: &str, branch: &str, sha: &str) -> rusqlite::Result<Overview> {
    let runs = store::latest(conn, project_id, branch)?
        .into_iter()
        .map(|run| {
            let elsewhere = !branch.is_empty() && !run.branch.is_empty() && run.branch != branch;
            let stale = !elsewhere && !run.sha.is_empty() && !sha.is_empty() && !same_commit(&run.sha, sha);
            RunView { run, stale, elsewhere }
        })
        .collect();
    Ok(Overview { branch: branch.to_string(), sha: sha.to_string(), runs })
}

#[cfg(test)]
mod tests {
    use super::super::model::{source, Finding, NewRun, Severity};
    use super::*;

    #[test]
    fn a_workspace_shows_its_repositories_and_what_belongs_to_none() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "INSERT OR IGNORE INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x'), ('w2', 'Other', 'book', '#111', 1, 'x');
             INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'web', '/tmp/quality-ws-1', 'x'), ('p2', 'w1', 'api', '/tmp/quality-ws-2', 'x');",
        )
        .unwrap();
        store::record(&conn, NewRun::new(source::TESTS, "w1", "p1").on("main", "aaa1111")).unwrap();
        store::record(&conn, NewRun::new(source::API_TESTS, "w1", "").about("api_collection:Orders")).unwrap();
        store::record(&conn, NewRun::new(source::API_TESTS, "w1", "").about("api_collection:Orders").findings(vec![Finding::new(Severity::High, "x")])).unwrap();
        store::record(&conn, NewRun::new(source::IMAGES, "w2", "").about("image:nginx")).unwrap();

        let places = vec![("p1".to_string(), "main".to_string(), "aaa1111".to_string()), ("p2".to_string(), "main".to_string(), "bbb".to_string())];
        let seen = workspace(&conn, "w1", &places).unwrap();
        assert_eq!(seen.projects.len(), 1, "a repository nothing ran on is left out");
        assert_eq!(seen.projects[0].project_id, "p1");
        assert!(!seen.projects[0].overview.runs[0].stale);
        assert_eq!(seen.loose.len(), 1, "one row per thing checked, and only this workspace's");
        assert_eq!(seen.loose[0].counts.high, 1, "the newest run of the collection");
    }

    #[test]
    fn a_run_is_read_against_the_commit_in_view() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "INSERT OR IGNORE INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x');
             INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'web', '/tmp/quality-view', 'x');",
        )
        .unwrap();
        let run = |source: &'static str, branch: &str, sha: &str| NewRun::new(source, "w1", "p1").on(branch, sha);
        store::record(&conn, run(source::TESTS, "feature", "aaa1111")).unwrap();
        store::record(&conn, run(source::REVIEWER, "feature", "bbb2222")).unwrap();
        store::record(&conn, run(source::DEPS, "main", "ccc3333").findings(vec![Finding::new(Severity::High, "x")])).unwrap();
        store::record(&conn, run(source::AGENTS, "feature", "")).unwrap();
        let seen = overview(&conn, "p1", "feature", "bbb2222ffff").unwrap();
        let by = |source: &str| seen.runs.iter().find(|r| r.run.source == source).unwrap();
        // Ran on an older commit of this branch; on this very commit (by its short hash); only ever
        // on another branch; and with no commit of its own.
        assert_eq!((by(source::TESTS).stale, by(source::TESTS).elsewhere), (true, false));
        assert_eq!((by(source::REVIEWER).stale, by(source::REVIEWER).elsewhere), (false, false));
        assert_eq!((by(source::DEPS).stale, by(source::DEPS).elsewhere), (false, true));
        assert_eq!((by(source::AGENTS).stale, by(source::AGENTS).elsewhere), (false, false));
        assert_eq!(seen.runs.len(), 4);
        // Sources come in their fixed order, so the view does not shuffle as runs arrive.
        let order: Vec<&str> = seen.runs.iter().map(|r| r.run.source.as_str()).collect();
        assert_eq!(order, [source::REVIEWER, source::TESTS, source::DEPS, source::AGENTS]);
    }
}
