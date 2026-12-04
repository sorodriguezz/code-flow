//! «HDP» — the Harness Development Platform, absorbed: governed engineering for the repositories
//! where the user turns it on (user, 2026-12-03: «quiero que HDP sea un opcional dentro de codeflow y
//! que se pueda activar por repo o por workspace … pero a la vez también seguir con hdp en paralelo
//! para gente que no quiera usar codeflow»).
//!
//! What it adds on top of what CodeFlow already does:
//!
//! - [`profile`]: the repository's quality profile (`.harness/quality.yaml`), proposed from what
//!   the repository declares and **approved by a person**, the approval bound to the file's digest;
//! - [`verify`]: the verdict on a change, from exit codes on an exact copy of the candidate and
//!   never from what an agent says — with scope, protected acceptance files, dependency admission,
//!   a legacy ratchet and boundary mutation — and [`evidence`] bound to the candidate's digest, which
//!   goes stale the moment a file changes;
//! - [`classify`] and [`tasks`]: tasks classified without a model (complexity T0–T6, repository
//!   scope R0–R5, risk), with a write scope and a token budget of their tier, kept in [`ledger`];
//! - [`admission`] and [`docs`]: a package checked before it is added, and the documentation of the
//!   exact version a repository resolves;
//! - [`system`], [`contracts`] and [`changeset`]: the workspace as a system — a graph across
//!   repositories, OpenAPI contracts with a compatibility diff, and coordinated change sets.
//!
//! **Compatibility with HDP on its own.** The files in a repository are HDP's (`apiVersion:
//! hdp.io/v1`), and the tools a chat gets carry HDP's names and answers (`task_open`,
//! `task_verify`, … — [`tools`]), so a repository prepared with one works with the other. What is
//! private stays private: approvals, evidence and budgets live in CodeFlow's database, as HDP keeps
//! its own under `~/.local/state/hdp`. An approval made in one does not count in the other, on
//! purpose — it is a person's act on a digest. `COMPAT.md` next to this file is the contract.
//!
//! **Off by default.** Nothing here runs, and no chat sees a tool of it, until the user turns it on
//! for a workspace or a repository (Settings › Herramientas de IA › HDP). A repository's own setting
//! wins over its workspace's.
//!
//! Nothing in this module approves, applies, grants or raises a budget on an agent's behalf: those
//! are the person's, and they are buttons in the window.

pub mod admission;
pub mod candidate;
pub mod changeset;
pub mod classify;
mod conformance;
pub mod contracts;
pub mod docs;
pub mod evidence;
pub mod files;
pub mod ledger;
pub mod profile;
pub mod store;
pub mod system;
pub mod tasks;
pub mod tools;
pub mod verify;

use rusqlite::Connection;

use crate::db::models::Project;

/// The setting that turns HDP on for a whole workspace: `on`, or anything else for off.
pub fn workspace_key(workspace_id: &str) -> String {
    format!("harness.ws.{workspace_id}")
}

/// A repository's own setting: `on`, `off`, or absent to follow its workspace.
pub fn repository_key(project_id: &str) -> String {
    format!("harness.repo.{project_id}")
}

/// How a repository stands, with where the answer came from — for the settings pane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Repository,
    Workspace,
    Default,
}

/// Whether HDP is on for `project`, and which setting said so.
pub fn state_for(conn: &Connection, project: &Project) -> (bool, Source) {
    let read = |key: String| crate::db::queries::get_setting(conn, &key).ok().flatten();
    match read(repository_key(&project.id)).as_deref() {
        Some("on") => return (true, Source::Repository),
        Some("off") => return (false, Source::Repository),
        _ => {}
    }
    match read(workspace_key(&project.workspace_id)).as_deref() {
        Some("on") => (true, Source::Workspace),
        Some(_) => (false, Source::Workspace),
        None => (false, Source::Default),
    }
}

pub fn enabled_for(conn: &Connection, project: &Project) -> bool {
    state_for(conn, project).0
}

/// The repositories of a workspace HDP is on for.
pub fn enabled_projects(conn: &Connection, workspace_id: &str) -> Vec<Project> {
    crate::db::queries::list_projects(conn, workspace_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|project| enabled_for(conn, project))
        .collect()
}

/// The repository id HDP's files and tools use: the project's name as the user sees it, which is
/// what a task specification names under `scope` and `protectedPaths`.
pub fn repository_id(project: &Project) -> String {
    project.name.clone()
}

/// The project of `wanted` among `projects`: by id, or by name (any case).
pub fn find<'a>(projects: &'a [Project], wanted: &str) -> Option<&'a Project> {
    let wanted = wanted.trim();
    projects
        .iter()
        .find(|p| p.id == wanted)
        .or_else(|| projects.iter().find(|p| p.name.eq_ignore_ascii_case(wanted)))
}

/// A refusal an agent can read: what is wrong and, when there is one, what to do about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refusal {
    pub message: String,
    pub action: Option<String>,
}

impl Refusal {
    pub fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), action: None }
    }

    pub fn with_action(mut self, action: impl Into<String>) -> Self {
        self.action = Some(action.into());
        self
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.action {
            Some(action) => write!(f, "{}\n{}", self.message, action),
            None => f.write_str(&self.message),
        }
    }
}

impl From<rusqlite::Error> for Refusal {
    fn from(error: rusqlite::Error) -> Self {
        Refusal::new(format!("internal: {error}"))
    }
}

impl From<Refusal> for String {
    fn from(refusal: Refusal) -> Self {
        refusal.to_string()
    }
}

pub type Result<T> = std::result::Result<T, Refusal>;

/// Now, as the timestamps of the tables are written.
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

/// The hex SHA-256 of `bytes`.
pub fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// `file` matches one of `globs`, with HDP's glob rules (`**` crosses folders, `*` does not).
pub fn matches_any(file: &str, globs: &[String]) -> bool {
    globs.iter().any(|glob| {
        globset::GlobBuilder::new(glob)
            .literal_separator(true)
            .build()
            .map(|g| g.compile_matcher().is_match(file))
            .unwrap_or(false)
    })
}

/// Tables of this module (`store`).
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    store::migrate(conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(id: &str, ws: &str) -> Project {
        Project {
            id: id.into(),
            workspace_id: ws.into(),
            name: id.into(),
            local_path: String::new(),
            remote_url: None,
            color: String::new(),
            icon: String::new(),
            ado_org: None,
            ado_project: None,
            ado_repo_id: None,
            github_owner: None,
            github_repo: None,
            github_host: None,
            gitlab_project: None,
            gitlab_host: None,
            sort_order: 0,
            created_at: String::new(),
            bitbucket_workspace: None,
            bitbucket_repo: None,
        }
    }

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
        conn
    }

    #[test]
    fn off_by_default_on_by_workspace_and_the_repository_wins() {
        let conn = conn();
        let p = project("p1", "w1");
        assert_eq!(state_for(&conn, &p), (false, Source::Default));
        crate::db::queries::set_setting(&conn, &workspace_key("w1"), "on").unwrap();
        assert_eq!(state_for(&conn, &p), (true, Source::Workspace));
        crate::db::queries::set_setting(&conn, &repository_key("p1"), "off").unwrap();
        assert_eq!(state_for(&conn, &p), (false, Source::Repository));
        crate::db::queries::set_setting(&conn, &workspace_key("w1"), "off").unwrap();
        crate::db::queries::set_setting(&conn, &repository_key("p1"), "on").unwrap();
        assert_eq!(state_for(&conn, &p), (true, Source::Repository));
    }

    #[test]
    fn globs_follow_hdp() {
        let globs = vec!["src/**".to_string(), "tests/unit/*.ts".to_string()];
        assert!(matches_any("src/a/b.ts", &globs));
        assert!(matches_any("tests/unit/x.ts", &globs));
        assert!(!matches_any("tests/unit/deep/x.ts", &globs));
        assert!(!matches_any("tests/acceptance/x.ts", &globs));
    }
}
