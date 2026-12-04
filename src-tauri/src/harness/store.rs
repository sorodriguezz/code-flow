//! The checks' private state in CodeFlow's database: profile approvals and ratchet baselines. None
//! of it is written into a repository, where an agent with write access could edit it. The tables
//! of HDP's tasks, ledger, contracts and change sets are still created, so a database that has rows
//! in them opens as before; nothing reads or writes them any more.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS harness_profiles (
            project_id  TEXT PRIMARY KEY,
            digest      TEXT NOT NULL,
            body        TEXT NOT NULL,
            approved_by TEXT NOT NULL,
            approved_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS harness_tasks (
            id            TEXT PRIMARY KEY,
            workspace_id  TEXT NOT NULL,
            ref           TEXT NOT NULL,
            objective     TEXT NOT NULL,
            category      TEXT NOT NULL,
            tier          INTEGER NOT NULL,
            scope_tier    INTEGER NOT NULL,
            risk          TEXT NOT NULL,
            contract      TEXT NOT NULL DEFAULT '{}',
            baselines     TEXT NOT NULL DEFAULT '{}',
            oracle        TEXT NOT NULL DEFAULT '{}',
            budget_tokens INTEGER NOT NULL DEFAULT 0,
            status        TEXT NOT NULL DEFAULT 'open',
            origin        TEXT NOT NULL DEFAULT '',
            session       TEXT NOT NULL DEFAULT '',
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL,
            UNIQUE (workspace_id, ref)
        );
        CREATE INDEX IF NOT EXISTS harness_tasks_session ON harness_tasks(session);
        CREATE TABLE IF NOT EXISTS harness_verifications (
            id          TEXT PRIMARY KEY,
            task_id     TEXT NOT NULL REFERENCES harness_tasks(id) ON DELETE CASCADE,
            status      TEXT NOT NULL,
            candidates  TEXT NOT NULL DEFAULT '{}',
            report      TEXT NOT NULL,
            created_at  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS harness_verifications_task ON harness_verifications(task_id, created_at);
        CREATE TABLE IF NOT EXISTS harness_baselines (
            project_id     TEXT NOT NULL,
            commit_oid     TEXT NOT NULL,
            check_id       TEXT NOT NULL,
            profile_digest TEXT NOT NULL,
            metric         REAL NOT NULL,
            PRIMARY KEY (project_id, commit_oid, check_id, profile_digest)
        );
        CREATE TABLE IF NOT EXISTS harness_ledger (
            id          TEXT PRIMARY KEY,
            task_id     TEXT NOT NULL REFERENCES harness_tasks(id) ON DELETE CASCADE,
            reserved    INTEGER NOT NULL,
            used        INTEGER NOT NULL DEFAULT 0,
            state       TEXT NOT NULL,
            source      TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL,
            settled_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS harness_ledger_task ON harness_ledger(task_id);
        CREATE TABLE IF NOT EXISTS harness_contract_versions (
            workspace_id TEXT NOT NULL,
            contract_id  TEXT NOT NULL,
            provider     TEXT NOT NULL,
            version      TEXT NOT NULL,
            path         TEXT NOT NULL,
            body         TEXT NOT NULL,
            recorded_at  TEXT NOT NULL,
            PRIMARY KEY (workspace_id, contract_id, version)
        );
        CREATE TABLE IF NOT EXISTS harness_changesets (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL,
            ref          TEXT NOT NULL,
            task_id      TEXT NOT NULL REFERENCES harness_tasks(id) ON DELETE CASCADE,
            state        TEXT NOT NULL,
            repos        TEXT NOT NULL DEFAULT '[]',
            composition  TEXT NOT NULL DEFAULT '',
            report       TEXT NOT NULL DEFAULT '{}',
            approved_by  TEXT,
            approved_at  TEXT,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            UNIQUE (workspace_id, ref)
        );
        "#,
    )
}

/// A profile a person approved, bound to the digest of the file's bytes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub project_id: String,
    pub digest: String,
    pub body: String,
    pub approved_by: String,
    pub approved_at: String,
}

pub fn approval(conn: &Connection, project_id: &str) -> rusqlite::Result<Option<Approval>> {
    conn.query_row(
        "SELECT project_id, digest, body, approved_by, approved_at FROM harness_profiles WHERE project_id = ?1",
        [project_id],
        |r| Ok(Approval { project_id: r.get(0)?, digest: r.get(1)?, body: r.get(2)?, approved_by: r.get(3)?, approved_at: r.get(4)? }),
    )
    .optional()
}

pub fn approve(conn: &Connection, project_id: &str, digest: &str, body: &str, by: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO harness_profiles (project_id, digest, body, approved_by, approved_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(project_id) DO UPDATE SET digest = excluded.digest, body = excluded.body,
           approved_by = excluded.approved_by, approved_at = excluded.approved_at",
        params![project_id, digest, body, by, super::now()],
    )?;
    Ok(())
}

pub fn revoke(conn: &Connection, project_id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM harness_profiles WHERE project_id = ?1", [project_id])?;
    Ok(())
}

pub fn baseline(conn: &Connection, project_id: &str, commit: &str, check: &str, digest: &str) -> Option<f64> {
    conn.query_row(
        "SELECT metric FROM harness_baselines WHERE project_id = ?1 AND commit_oid = ?2 AND check_id = ?3 AND profile_digest = ?4",
        params![project_id, commit, check, digest],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn set_baseline(conn: &Connection, project_id: &str, commit: &str, check: &str, digest: &str, metric: f64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO harness_baselines (project_id, commit_oid, check_id, profile_digest, metric) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![project_id, commit, check, digest, metric],
    )?;
    Ok(())
}

#[cfg(test)]
pub fn test_conn() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON; CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);").unwrap();
    migrate(&conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_approval_is_kept_and_revoked() {
        let conn = test_conn();
        approve(&conn, "p", "d1", "body", "me").unwrap();
        assert_eq!(approval(&conn, "p").unwrap().unwrap().digest, "d1");
        revoke(&conn, "p").unwrap();
        assert!(approval(&conn, "p").unwrap().is_none());
    }
}
