//! The ledger of messages offered to a running turn (`steer.rs`): one row per queue message id.
//!
//! The states only move forward, so a repeated or late event never undoes a later one:
//! `offered` (written before the engine is handed anything) → `handed` (written to the engine; it
//! may or may not have read it) → `confirmed` (the engine said it took it). `retracted` is the user
//! taking it back before it was handed over. What the engine does with an instruction after reading
//! it is not something a protocol confirms, so `confirmed` means *received*, never *applied*.

use rusqlite::{params, Connection};

use super::queries::now;

pub const HANDED: &str = "handed";
pub const CONFIRMED: &str = "confirmed";

/// Rows older than this are of no use to any conversation anyone still carries on.
const KEEP_DAYS: i64 = 90;

const RANK: &str = "(CASE {c} WHEN 'offered' THEN 1 WHEN 'handed' THEN 2 WHEN 'confirmed' THEN 3 WHEN 'retracted' THEN 9 ELSE 0 END)";

fn rank(column: &str) -> String {
    RANK.replace("{c}", column)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SteerRow {
    pub id: String,
    pub conversation_id: String,
    pub run_id: String,
    pub text: String,
    pub state: String,
    pub created_at: String,
}

/// Files `id` as offered to `run_id`. Written again when the message is offered to a later turn
/// (the first one never took it); never moves a row that is further along back.
pub fn offer(conn: &Connection, id: &str, conversation_id: &str, run_id: &str, text: &str) -> rusqlite::Result<()> {
    let at = now();
    conn.execute(
        &format!(
            "INSERT INTO steer_ledger (id, conversation_id, run_id, text, state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, 'offered', ?5, ?5)
             ON CONFLICT(id) DO UPDATE SET run_id = excluded.run_id, text = excluded.text, updated_at = excluded.updated_at
             WHERE {} <= 1",
            rank("steer_ledger.state")
        ),
        params![id, conversation_id, run_id, text, at],
    )?;
    let cutoff = (chrono::Utc::now() - chrono::Duration::days(KEEP_DAYS)).to_rfc3339();
    conn.execute("DELETE FROM steer_ledger WHERE updated_at < ?1", params![cutoff])?;
    Ok(())
}

/// Moves `id` to `state` unless it is already at or past it. A message nobody offered is ignored.
pub fn advance(conn: &Connection, id: &str, state: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        &format!(
            "UPDATE steer_ledger SET state = ?2, updated_at = ?3 WHERE id = ?1 AND {} < (CASE ?2 WHEN 'handed' THEN 2 WHEN 'confirmed' THEN 3 WHEN 'retracted' THEN 9 ELSE 0 END)",
            rank("state")
        ),
        params![id, state, now()],
    )?;
    Ok(changed > 0)
}

/// Takes back an offer that was never handed over. `false` when it was already.
pub fn retract(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE steer_ledger SET state = 'retracted', updated_at = ?2 WHERE id = ?1 AND state = 'offered'",
        params![id, now()],
    )?;
    Ok(changed > 0)
}

/// What reached, or may have reached, an engine in `conversation_id`, in the order it was written.
pub fn delivered(conn: &Connection, conversation_id: &str) -> rusqlite::Result<Vec<SteerRow>> {
    let mut stmt = conn.prepare(
        "SELECT id, conversation_id, run_id, text, state, created_at FROM steer_ledger
         WHERE conversation_id = ?1 AND state IN ('handed', 'confirmed') ORDER BY created_at, rowid",
    )?;
    let rows = stmt.query_map(params![conversation_id], |r| {
        Ok(SteerRow { id: r.get(0)?, conversation_id: r.get(1)?, run_id: r.get(2)?, text: r.get(3)?, state: r.get(4)?, created_at: r.get(5)? })
    })?;
    rows.collect()
}

/// Whether `text` is a message that was handed to an engine whose confirmation never came — the
/// engine may already have it. Compared as the user wrote it, trimmed.
pub fn is_uncertain(conn: &Connection, conversation_id: &str, text: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM steer_ledger WHERE conversation_id = ?1 AND state = 'handed' AND TRIM(text) = TRIM(?2) LIMIT 1",
        params![conversation_id, text],
        |_| Ok(()),
    )
    .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE steer_ledger (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, text TEXT NOT NULL,
             state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
        )
        .unwrap();
        conn
    }

    fn state(conn: &Connection, id: &str) -> String {
        conn.query_row("SELECT state FROM steer_ledger WHERE id = ?1", params![id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_message_only_moves_forward_and_repeats_change_nothing() {
        let conn = conn();
        offer(&conn, "m1", "c", "r1", "no uses Redis").unwrap();
        assert!(advance(&conn, "m1", HANDED).unwrap());
        assert!(advance(&conn, "m1", CONFIRMED).unwrap());
        // A duplicate confirmation, a late hand-over and a re-offer leave it confirmed.
        assert!(!advance(&conn, "m1", CONFIRMED).unwrap());
        assert!(!advance(&conn, "m1", HANDED).unwrap());
        offer(&conn, "m1", "c", "r2", "no uses Redis").unwrap();
        assert_eq!(state(&conn, "m1"), CONFIRMED);
        assert_eq!(delivered(&conn, "c").unwrap().len(), 1);
    }

    #[test]
    fn a_message_offered_but_never_handed_is_not_told_as_delivered_and_a_late_confirmation_still_lands() {
        let conn = conn();
        offer(&conn, "a", "c", "r1", "usa Redis").unwrap();
        assert!(delivered(&conn, "c").unwrap().is_empty(), "the process died before it was handed: it is still only queued");
        assert!(!is_uncertain(&conn, "c", "usa Redis"));
        offer(&conn, "a", "c", "r2", "usa Redis").unwrap();
        advance(&conn, "a", HANDED).unwrap();
        assert!(is_uncertain(&conn, "c", "usa Redis"), "handed and never confirmed: the engine may have it");
        assert!(advance(&conn, "a", CONFIRMED).unwrap(), "the confirmation arrives after a restart");
        assert!(!is_uncertain(&conn, "c", "usa Redis"));
        assert_eq!(delivered(&conn, "c").unwrap()[0].state, CONFIRMED);
    }

    #[test]
    fn a_message_taken_back_before_it_was_handed_is_never_delivered_but_a_handed_one_cannot_be() {
        let conn = conn();
        offer(&conn, "a", "c", "r", "usa Redis").unwrap();
        assert!(retract(&conn, "a").unwrap());
        assert!(!advance(&conn, "a", HANDED).unwrap(), "a retracted message stays retracted");
        offer(&conn, "b", "c", "r", "usa SQLite").unwrap();
        advance(&conn, "b", HANDED).unwrap();
        assert!(!retract(&conn, "b").unwrap());
        let rows = delivered(&conn, "c").unwrap();
        assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["b"]);
    }

    #[test]
    fn what_was_handed_without_confirmation_is_uncertain_and_keeps_its_order() {
        let conn = conn();
        for (id, text) in [("1", "usa Redis"), ("2", "no uses Redis"), ("3", "usa SQLite")] {
            offer(&conn, id, "c", "r", text).unwrap();
            advance(&conn, id, HANDED).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        advance(&conn, "2", CONFIRMED).unwrap();
        assert!(is_uncertain(&conn, "c", "  usa SQLite "));
        assert!(!is_uncertain(&conn, "c", "no uses Redis"), "that one was confirmed");
        assert!(!is_uncertain(&conn, "other", "usa SQLite"));
        let order: Vec<String> = delivered(&conn, "c").unwrap().into_iter().map(|r| r.text).collect();
        assert_eq!(order, ["usa Redis", "no uses Redis", "usa SQLite"]);
    }

    #[test]
    fn an_event_for_a_message_nobody_offered_is_ignored() {
        let conn = conn();
        assert!(!advance(&conn, "ghost", CONFIRMED).unwrap());
        assert!(delivered(&conn, "c").unwrap().is_empty());
    }
}
