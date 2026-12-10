use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

pub const KEEP_REVISIONS: i64 = 20;
#[cfg(test)]
pub const KEEP_DELIVERY_DAYS: i64 = 90;
pub const ATTEMPTED: &str = "attempted";
pub const CONFIRMED: &str = "confirmed";
pub const LOST: &str = "lost";

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS hdp_exceptions (
            id          TEXT PRIMARY KEY,
            project_id  TEXT NOT NULL,
            rule_id     TEXT NOT NULL,
            scope       TEXT NOT NULL,
            reason      TEXT NOT NULL,
            approved_by TEXT NOT NULL,
            created_at  TEXT NOT NULL,
            revoked_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS hdp_exceptions_project ON hdp_exceptions (project_id, revoked_at);
        CREATE TABLE IF NOT EXISTS hdp_profile_revisions (
            conversation_id TEXT NOT NULL,
            scope_key       TEXT NOT NULL,
            revision        INTEGER NOT NULL,
            content_hash    TEXT NOT NULL,
            evidence_hash   TEXT NOT NULL,
            refs            TEXT NOT NULL,
            coverage        TEXT NOT NULL,
            created_at      TEXT NOT NULL,
            PRIMARY KEY (conversation_id, scope_key, revision)
        );
        CREATE TABLE IF NOT EXISTS hdp_deliveries (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            workspace_id    TEXT NOT NULL,
            conversation_id TEXT NOT NULL,
            scope_key       TEXT NOT NULL,
            provider        TEXT NOT NULL,
            account_id      TEXT NOT NULL,
            session_id      TEXT NOT NULL,
            generation      INTEGER NOT NULL,
            revision        INTEGER NOT NULL,
            kind            TEXT NOT NULL,
            status          TEXT NOT NULL,
            rules           INTEGER NOT NULL,
            chars           INTEGER NOT NULL,
            missing         TEXT NOT NULL,
            created_at      TEXT NOT NULL,
            confirmed_at    TEXT
        );
        CREATE INDEX IF NOT EXISTS hdp_deliveries_conversation ON hdp_deliveries (conversation_id, created_at);
        CREATE TABLE IF NOT EXISTS hdp_decisions (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            conversation_id TEXT NOT NULL,
            decision        TEXT NOT NULL,
            missing         TEXT NOT NULL,
            decided_by      TEXT NOT NULL,
            created_at      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS hdp_decisions_conversation ON hdp_decisions (conversation_id, id);
        "#,
    )?;
    // Added after the table shipped: an exception may end on a date (`None`: until revoked).
    let has_expiry = conn.prepare("SELECT expires_at FROM hdp_exceptions LIMIT 0").is_ok();
    if !has_expiry {
        conn.execute_batch("ALTER TABLE hdp_exceptions ADD COLUMN expires_at TEXT;")?;
    }
    Ok(())
}

pub struct NewRevision<'a> {
    pub conversation: &'a str,
    pub scope: &'a str,
    pub content_hash: &'a str,
    pub evidence_hash: &'a str,
    pub refs: &'a str,
    pub coverage: &'a str,
    pub keep_hashes: &'a [String],
}

pub fn record_revision(conn: &Connection, new: &NewRevision) -> rusqlite::Result<i64> {
    let transaction = conn.unchecked_transaction()?;
    let latest: Option<(i64, String)> = transaction
        .query_row(
            "SELECT revision, content_hash FROM hdp_profile_revisions WHERE conversation_id = ?1 AND scope_key = ?2 ORDER BY revision DESC LIMIT 1",
            params![new.conversation, new.scope],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let unchanged = latest.as_ref().filter(|(_, hash)| hash == new.content_hash).map(|(revision, _)| *revision);
    if let Some(revision) = unchanged {
        transaction.commit()?;
        return Ok(revision);
    }
    let next = latest.map_or(1, |(revision, _)| revision + 1);
    transaction.execute(
        "INSERT INTO hdp_profile_revisions (conversation_id, scope_key, revision, content_hash, evidence_hash, refs, coverage, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![new.conversation, new.scope, next, new.content_hash, new.evidence_hash, new.refs, new.coverage, crate::harness::now()],
    )?;
    let kept = serde_json::to_string(new.keep_hashes).unwrap_or_default();
    transaction.execute(
        "DELETE FROM hdp_profile_revisions WHERE conversation_id = ?1 AND scope_key = ?2 AND revision <= ?3
           AND content_hash NOT IN (SELECT value FROM json_each(?4))
           AND revision NOT IN (SELECT revision FROM hdp_deliveries WHERE id IN (
               SELECT MAX(id) FROM hdp_deliveries WHERE conversation_id = ?1 AND scope_key = ?2 AND status = 'confirmed'))",
        params![new.conversation, new.scope, next - KEEP_REVISIONS, kept],
    )?;
    transaction.commit()?;
    Ok(next)
}

pub struct DeliveryRow<'a> {
    pub workspace: &'a str,
    pub conversation: &'a str,
    pub scope: &'a str,
    pub provider: &'a str,
    pub account: &'a str,
    pub session: &'a str,
    pub generation: i64,
    pub revision: i64,
    pub kind: &'a str,
    pub rules: usize,
    pub chars: usize,
    pub missing: &'a [String],
}

pub fn record_attempt(conn: &Connection, row: &DeliveryRow) -> rusqlite::Result<i64> {
    let missing = serde_json::to_string(row.missing).unwrap_or_default();
    conn.execute(
        "INSERT INTO hdp_deliveries (workspace_id, conversation_id, scope_key, provider, account_id, session_id, generation, revision, kind, status, rules, chars, missing, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
        params![row.workspace, row.conversation, row.scope, row.provider, row.account, row.session, row.generation, row.revision, row.kind, ATTEMPTED, row.rules as i64, row.chars as i64, missing, crate::harness::now()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn settle_attempt(conn: &Connection, id: i64, session: Option<&str>, status: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE hdp_deliveries SET status = ?2, session_id = COALESCE(?3, session_id), confirmed_at = CASE WHEN ?2 = 'confirmed' THEN ?4 ELSE NULL END WHERE id = ?1 AND status = 'attempted'",
        params![id, status, session, crate::harness::now()],
    )?;
    Ok(())
}

/// Old deliveries go, but never the last one of a conversation and scope, nor its last confirmed
/// one: they are what says what the session was given.
#[cfg(test)]
pub fn purge_deliveries(conn: &Connection) -> rusqlite::Result<usize> {
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(KEEP_DELIVERY_DAYS)).to_rfc3339();
    conn.execute(
        "DELETE FROM hdp_deliveries WHERE created_at < ?1
           AND id NOT IN (SELECT MAX(id) FROM hdp_deliveries WHERE status = 'confirmed' GROUP BY conversation_id, scope_key)
           AND id NOT IN (SELECT MAX(id) FROM hdp_deliveries GROUP BY conversation_id, scope_key)",
        params![cutoff],
    )
}

pub const ACCEPT_INCOMPLETE: &str = "accept-incomplete";
pub const REVOKE_INCOMPLETE: &str = "revoke-incomplete";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub decision: String,
    pub missing: Vec<String>,
    pub decided_by: String,
    pub created_at: String,
}

/// A person's decision about HDP coverage, kept as it was taken: which obligations were missing,
/// who chose and when. Never edited, never purged with the deliveries.
pub fn record_decision(conn: &Connection, conversation: &str, decision: &str, missing: &[String], decided_by: &str) -> rusqlite::Result<()> {
    let missing = serde_json::to_string(missing).unwrap_or_default();
    conn.execute(
        "INSERT INTO hdp_decisions (conversation_id, decision, missing, decided_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![conversation, decision, missing, decided_by, crate::harness::now()],
    )?;
    Ok(())
}

pub fn decisions(conn: &Connection, conversation: &str) -> rusqlite::Result<Vec<Decision>> {
    let mut statement = conn.prepare("SELECT decision, missing, decided_by, created_at FROM hdp_decisions WHERE conversation_id = ?1 ORDER BY id DESC")?;
    let rows = statement.query_map(params![conversation], |row| {
        let missing: String = row.get(1)?;
        Ok(Decision { decision: row.get(0)?, missing: serde_json::from_str(&missing).unwrap_or_default(), decided_by: row.get(2)?, created_at: row.get(3)? })
    })?;
    rows.collect()
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delivered {
    pub provider: String,
    pub account_id: String,
    pub session_id: String,
    pub generation: i64,
    pub revision: i64,
    pub kind: String,
    pub status: String,
    pub rules: i64,
    pub chars: i64,
    pub missing: Vec<String>,
    pub created_at: String,
}

#[cfg(test)]
pub fn deliveries(conn: &Connection, conversation: &str, limit: i64) -> rusqlite::Result<Vec<Delivered>> {
    let mut statement = conn.prepare(
        "SELECT provider, account_id, session_id, generation, revision, kind, status, rules, chars, missing, created_at FROM hdp_deliveries WHERE conversation_id = ?1 ORDER BY id DESC LIMIT ?2",
    )?;
    let rows = statement.query_map(params![conversation, limit], |row| {
        let missing: String = row.get(9)?;
        Ok(Delivered {
            provider: row.get(0)?,
            account_id: row.get(1)?,
            session_id: row.get(2)?,
            generation: row.get(3)?,
            revision: row.get(4)?,
            kind: row.get(5)?,
            status: row.get(6)?,
            rules: row.get(7)?,
            chars: row.get(8)?,
            missing: serde_json::from_str(&missing).unwrap_or_default(),
            created_at: row.get(10)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
pub fn test_conn() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    migrate(&conn).unwrap();
    conn
}

#[cfg(test)]
mod tests {
    use super::*;

    fn revision<'a>(hash: &'a str, keep: &'a [String]) -> NewRevision<'a> {
        NewRevision { conversation: "c", scope: "p", content_hash: hash, evidence_hash: "e", refs: "[]", coverage: "complete", keep_hashes: keep }
    }

    #[test]
    fn a_revision_is_reused_while_the_content_is_the_same_and_old_ones_are_purged_unless_evidence_needs_them() {
        let conn = test_conn();
        assert_eq!(record_revision(&conn, &revision("h1", &[])).unwrap(), 1);
        assert_eq!(record_revision(&conn, &revision("h1", &[])).unwrap(), 1, "same content, same revision");
        let keep = vec!["h2".to_string()];
        assert_eq!(record_revision(&conn, &revision("h2", &keep)).unwrap(), 2);
        for n in 3..=(KEEP_REVISIONS + 3) {
            let hash = format!("h{n}");
            record_revision(&conn, &revision(&hash, &keep)).unwrap();
        }
        let kept: Vec<String> = conn.prepare("SELECT content_hash FROM hdp_profile_revisions ORDER BY revision").unwrap().query_map([], |row| row.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        assert!(!kept.contains(&"h1".to_string()), "{kept:?}");
        assert!(kept.contains(&"h2".to_string()), "a revision live evidence names stays: {kept:?}");
        assert!(kept.len() as i64 <= KEEP_REVISIONS + 1, "{}", kept.len());
    }

    #[test]
    fn retention_never_removes_the_only_evidence_of_what_a_session_was_given() {
        let conn = test_conn();
        assert_eq!(record_revision(&conn, &revision("given", &[])).unwrap(), 1);
        let row = DeliveryRow { workspace: "w", conversation: "c", scope: "p", provider: "claude", account: "a", session: "s", generation: 0, revision: 1, kind: "full", rules: 3, chars: 400, missing: &[] };
        let confirmed = record_attempt(&conn, &row).unwrap();
        settle_attempt(&conn, confirmed, Some("s"), CONFIRMED).unwrap();
        let lost = record_attempt(&conn, &DeliveryRow { revision: 2, ..row }).unwrap();
        settle_attempt(&conn, lost, None, LOST).unwrap();
        for n in 2..=(KEEP_REVISIONS + 5) {
            let hash = format!("later-{n}");
            record_revision(&conn, &revision(&hash, &[])).unwrap();
        }
        let given: i64 = conn.query_row("SELECT COUNT(*) FROM hdp_profile_revisions WHERE revision = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(given, 1, "the revision the last confirmed delivery names outlives the window, even after a restart forgot it");
        let old = (chrono::Utc::now() - chrono::Duration::days(KEEP_DELIVERY_DAYS + 1)).to_rfc3339();
        conn.execute("UPDATE hdp_deliveries SET created_at = ?1", params![old]).unwrap();
        purge_deliveries(&conn).unwrap();
        let kept: Vec<String> = conn.prepare("SELECT status FROM hdp_deliveries ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(kept, vec![CONFIRMED.to_string(), LOST.to_string()], "the last confirmed and the last delivery stay however old");
        record_decision(&conn, "c", ACCEPT_INCOMPLETE, &["HDP-SEC-001".to_string()], "person").unwrap();
        purge_deliveries(&conn).unwrap();
        let decided = decisions(&conn, "c").unwrap();
        assert_eq!(decided.len(), 1);
        assert_eq!(decided[0].missing, vec!["HDP-SEC-001".to_string()]);
    }

    #[test]
    fn an_attempt_is_confirmed_only_once_and_never_after_it_was_lost() {
        let conn = test_conn();
        let row = DeliveryRow { workspace: "w", conversation: "c", scope: "p", provider: "claude", account: "a", session: "", generation: 7, revision: 1, kind: "full", rules: 3, chars: 400, missing: &[] };
        let id = record_attempt(&conn, &row).unwrap();
        settle_attempt(&conn, id, Some("s1"), CONFIRMED).unwrap();
        settle_attempt(&conn, id, Some("s2"), LOST).unwrap();
        let rows = deliveries(&conn, "c", 10).unwrap();
        assert_eq!(rows[0].status, CONFIRMED);
        assert_eq!(rows[0].session_id, "s1");
        let lost = record_attempt(&conn, &row).unwrap();
        settle_attempt(&conn, lost, None, LOST).unwrap();
        assert_eq!(deliveries(&conn, "c", 1).unwrap()[0].status, LOST);
    }
}
