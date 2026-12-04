//! HDP's private state in CodeFlow's database: approvals, tasks, verifications, ratchet baselines,
//! the token ledger, contract versions and change sets. Private as HDP's own state is: none of it is
//! written into a repository, where an agent with write access could edit it.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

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

/// A governed task: what was asked, how it was classified, what it may touch and what it is held to.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub id: String,
    pub workspace_id: String,
    /// `TASK-0001`, per workspace — what an agent and a person call it.
    pub r#ref: String,
    pub objective: String,
    pub category: String,
    pub tier: i64,
    pub scope_tier: i64,
    pub risk: String,
    /// The task's contract: its specification (scope, acceptance, protected paths), as JSON.
    pub contract: Value,
    /// Per repository id: the commit the task started from.
    pub baselines: Value,
    /// Per repository id: `{ file: sha256 }` of the protected files when the task opened.
    pub oracle: Value,
    pub budget_tokens: i64,
    /// `open`, `verified`, `delivered`, `cancelled`, `blocked`.
    pub status: String,
    /// `chat`, `team`, `person`.
    pub origin: String,
    /// The chat session or team item that opened it.
    pub session: String,
    pub created_at: String,
    pub updated_at: String,
}

const TASK_COLUMNS: &str =
    "id, workspace_id, ref, objective, category, tier, scope_tier, risk, contract, baselines, oracle, budget_tokens, status, origin, session, created_at, updated_at";

fn task_from(r: &rusqlite::Row<'_>) -> rusqlite::Result<TaskRow> {
    let json = |i: usize| -> rusqlite::Result<Value> { Ok(serde_json::from_str(&r.get::<_, String>(i)?).unwrap_or(Value::Null)) };
    Ok(TaskRow {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        r#ref: r.get(2)?,
        objective: r.get(3)?,
        category: r.get(4)?,
        tier: r.get(5)?,
        scope_tier: r.get(6)?,
        risk: r.get(7)?,
        contract: json(8)?,
        baselines: json(9)?,
        oracle: json(10)?,
        budget_tokens: r.get(11)?,
        status: r.get(12)?,
        origin: r.get(13)?,
        session: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
    })
}

/// The next `TASK-nnnn` of a workspace.
pub fn next_ref(conn: &Connection, workspace_id: &str, prefix: &str, table: &str) -> rusqlite::Result<String> {
    let sql = format!("SELECT ref FROM {table} WHERE workspace_id = ?1");
    let mut stmt = conn.prepare(&sql)?;
    let highest = stmt
        .query_map([workspace_id], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .filter_map(|r| r.strip_prefix(&format!("{prefix}-")).and_then(|n| n.parse::<u32>().ok()))
        .max()
        .unwrap_or(0);
    Ok(format!("{prefix}-{:04}", highest + 1))
}

pub fn insert_task(conn: &Connection, task: &TaskRow) -> rusqlite::Result<()> {
    conn.execute(
        &format!("INSERT INTO harness_tasks ({TASK_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)"),
        params![
            task.id,
            task.workspace_id,
            task.r#ref,
            task.objective,
            task.category,
            task.tier,
            task.scope_tier,
            task.risk,
            task.contract.to_string(),
            task.baselines.to_string(),
            task.oracle.to_string(),
            task.budget_tokens,
            task.status,
            task.origin,
            task.session,
            task.created_at,
            task.updated_at
        ],
    )?;
    Ok(())
}

pub fn task(conn: &Connection, id: &str) -> rusqlite::Result<Option<TaskRow>> {
    conn.query_row(&format!("SELECT {TASK_COLUMNS} FROM harness_tasks WHERE id = ?1"), [id], task_from).optional()
}

pub fn task_by_ref(conn: &Connection, workspace_id: &str, r#ref: &str) -> rusqlite::Result<Option<TaskRow>> {
    conn.query_row(
        &format!("SELECT {TASK_COLUMNS} FROM harness_tasks WHERE workspace_id = ?1 AND ref = ?2 COLLATE NOCASE"),
        params![workspace_id, r#ref.trim()],
        task_from,
    )
    .optional()
}

pub fn tasks(conn: &Connection, workspace_id: &str, limit: usize) -> rusqlite::Result<Vec<TaskRow>> {
    let mut stmt = conn.prepare(&format!("SELECT {TASK_COLUMNS} FROM harness_tasks WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT ?2"))?;
    let rows = stmt.query_map(params![workspace_id, limit as i64], task_from)?.collect();
    rows
}

pub fn tasks_of_session(conn: &Connection, session: &str) -> rusqlite::Result<Vec<TaskRow>> {
    let mut stmt = conn.prepare(&format!("SELECT {TASK_COLUMNS} FROM harness_tasks WHERE session = ?1 ORDER BY created_at DESC"))?;
    let rows = stmt.query_map([session], task_from)?.collect();
    rows
}

pub fn set_task_status(conn: &Connection, id: &str, status: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE harness_tasks SET status = ?2, updated_at = ?3 WHERE id = ?1", params![id, status, super::now()])?;
    Ok(())
}

pub fn set_task_budget(conn: &Connection, id: &str, tokens: i64) -> rusqlite::Result<()> {
    conn.execute("UPDATE harness_tasks SET budget_tokens = ?2, updated_at = ?3 WHERE id = ?1", params![id, tokens, super::now()])?;
    Ok(())
}

/// One verification of a task, kept whole.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationRow {
    pub id: String,
    pub task_id: String,
    /// `passed`, `failed` or `error`.
    pub status: String,
    /// Per repository id: the candidate's digest when it was verified.
    pub candidates: Value,
    pub report: Value,
    pub created_at: String,
}

fn verification_from(r: &rusqlite::Row<'_>) -> rusqlite::Result<VerificationRow> {
    Ok(VerificationRow {
        id: r.get(0)?,
        task_id: r.get(1)?,
        status: r.get(2)?,
        candidates: serde_json::from_str(&r.get::<_, String>(3)?).unwrap_or(Value::Null),
        report: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or(Value::Null),
        created_at: r.get(5)?,
    })
}

pub fn insert_verification(conn: &Connection, row: &VerificationRow) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO harness_verifications (id, task_id, status, candidates, report, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![row.id, row.task_id, row.status, row.candidates.to_string(), row.report.to_string(), row.created_at],
    )?;
    Ok(())
}

pub fn latest_verification(conn: &Connection, task_id: &str) -> rusqlite::Result<Option<VerificationRow>> {
    conn.query_row(
        "SELECT id, task_id, status, candidates, report, created_at FROM harness_verifications WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
        [task_id],
        verification_from,
    )
    .optional()
}

pub fn verifications(conn: &Connection, task_id: &str) -> rusqlite::Result<Vec<VerificationRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, task_id, status, candidates, report, created_at FROM harness_verifications WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC",
    )?;
    let rows = stmt.query_map([task_id], verification_from)?.collect();
    rows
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
    fn refs_count_per_workspace() {
        let conn = test_conn();
        assert_eq!(next_ref(&conn, "w", "TASK", "harness_tasks").unwrap(), "TASK-0001");
        let mut task = TaskRow {
            id: "a".into(),
            workspace_id: "w".into(),
            r#ref: "TASK-0001".into(),
            objective: "x".into(),
            category: "bugfix".into(),
            tier: 2,
            scope_tier: 1,
            risk: "low".into(),
            contract: Value::Null,
            baselines: Value::Null,
            oracle: Value::Null,
            budget_tokens: 0,
            status: "open".into(),
            origin: "chat".into(),
            session: "s".into(),
            created_at: "t".into(),
            updated_at: "t".into(),
        };
        insert_task(&conn, &task).unwrap();
        assert_eq!(next_ref(&conn, "w", "TASK", "harness_tasks").unwrap(), "TASK-0002");
        assert_eq!(next_ref(&conn, "other", "TASK", "harness_tasks").unwrap(), "TASK-0001");
        assert_eq!(task_by_ref(&conn, "w", "task-0001").unwrap().unwrap().id, "a");
        task.id = "b".into();
        assert!(insert_task(&conn, &task).is_err(), "a ref is unique in its workspace");
    }
}
