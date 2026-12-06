//! The checks' private state in CodeFlow's database: profile approvals and ratchet baselines. None
//! of it is written into a repository, where an agent with write access could edit it.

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
        CREATE TABLE IF NOT EXISTS harness_architecture (
            project_id  TEXT PRIMARY KEY,
            digest      TEXT NOT NULL,
            body        TEXT NOT NULL,
            approved_by TEXT NOT NULL,
            approved_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS harness_baselines (
            project_id     TEXT NOT NULL,
            commit_oid     TEXT NOT NULL,
            check_id       TEXT NOT NULL,
            profile_digest TEXT NOT NULL,
            metric         REAL NOT NULL,
            PRIMARY KEY (project_id, commit_oid, check_id, profile_digest)
        );
        "#,
    )?;
    // HDP's governed tasks, their verifications, token ledger, contract versions and change sets
    // were taken out of the app; a database that still has their tables loses them here. The ones
    // that point at a task go first.
    conn.execute_batch(
        "DROP TABLE IF EXISTS harness_verifications;
         DROP TABLE IF EXISTS harness_ledger;
         DROP TABLE IF EXISTS harness_changesets;
         DROP TABLE IF EXISTS harness_tasks;
         DROP TABLE IF EXISTS harness_contract_versions;",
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

/// The architecture rules a person approved for a repository, bound to the digest of their file
/// like the profile's approval ([`crate::harness::architecture`]).
pub fn architecture_approval(conn: &Connection, project_id: &str) -> rusqlite::Result<Option<Approval>> {
    conn.query_row(
        "SELECT project_id, digest, body, approved_by, approved_at FROM harness_architecture WHERE project_id = ?1",
        [project_id],
        |r| Ok(Approval { project_id: r.get(0)?, digest: r.get(1)?, body: r.get(2)?, approved_by: r.get(3)?, approved_at: r.get(4)? }),
    )
    .optional()
}

pub fn approve_architecture(conn: &Connection, project_id: &str, digest: &str, body: &str, by: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO harness_architecture (project_id, digest, body, approved_by, approved_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(project_id) DO UPDATE SET digest = excluded.digest, body = excluded.body,
           approved_by = excluded.approved_by, approved_at = excluded.approved_at",
        params![project_id, digest, body, by, super::now()],
    )?;
    Ok(())
}

pub fn revoke_architecture(conn: &Connection, project_id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM harness_architecture WHERE project_id = ?1", [project_id])?;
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

    #[test]
    fn a_database_from_before_loses_the_tables_nothing_reads() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             CREATE TABLE harness_tasks (id TEXT PRIMARY KEY);
             CREATE TABLE harness_ledger (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES harness_tasks(id) ON DELETE CASCADE);
             CREATE TABLE harness_profiles (project_id TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL);
             INSERT INTO harness_tasks VALUES ('t');
             INSERT INTO harness_ledger VALUES ('l', 't');
             INSERT INTO harness_profiles VALUES ('p', 'd', 'body', 'me', '2026-12-01');",
        )
        .unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'harness_%' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(tables, ["harness_architecture", "harness_baselines", "harness_profiles"]);
        // What is still used keeps its rows.
        assert_eq!(approval(&conn, "p").unwrap().unwrap().digest, "d");
    }
}
