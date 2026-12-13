//! «Pósits»: the sticky notes' copy in the database, kept so they travel with the backup.
//!
//! The main window keeps the notes in its own `localStorage` and works from there. This is a mirror
//! of the same JSON, one row, written each time the window writes. It exists for one reason: the
//! backup is a copy of the database, and notes that only lived in a webview's storage were left out
//! of every backup, so a restored or new computer arrived without them.
//!
//! Still nothing a model can read. The row is not in `app_settings` (the chat's app gateway reads any
//! key there with `get_setting`), these two commands are blocked from `app_call`
//! (`scripts/app-catalog.mjs`), the phone cannot call them (`remotectl::dispatch::ALLOWED`), and no
//! context handed to a model reads this table.

use rusqlite::{params, Connection, OptionalExtension};
use tauri::State;

use crate::db::Db;

/// Larger than any board a person writes by hand; a guard against a runaway write, not a quota.
const MAX_BYTES: usize = 2 * 1024 * 1024;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS postits (
            id         INTEGER PRIMARY KEY CHECK (id = 1),
            data       TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
}

fn save(conn: &Connection, data: &str) -> Result<(), String> {
    if data.len() > MAX_BYTES {
        return Err("postits: board too large to keep".into());
    }
    serde_json::from_str::<serde_json::Value>(data).map_err(|e| format!("postits: not JSON ({e})"))?;
    conn.execute(
        "INSERT INTO postits (id, data, updated_at) VALUES (1, ?1, ?2)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
        params![data, chrono::Utc::now().to_rfc3339()],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

fn load(conn: &Connection) -> Result<Option<String>, String> {
    conn.query_row("SELECT data FROM postits WHERE id = 1", [], |row| row.get(0))
        .optional()
        .map_err(|e| e.to_string())
}

/// Keeps the board's copy for the backup. The window's own storage stays the one it works from.
#[tauri::command]
pub fn postits_save(db: State<'_, Db>, data: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    save(&conn, &data)
}

/// The board as the database holds it — after a restore, the notes the backup brought back.
#[tauri::command]
pub fn postits_load(db: State<'_, Db>) -> Result<Option<String>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    load(&conn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_board_and_refuses_what_is_not_json() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        assert_eq!(load(&conn).unwrap(), None);
        save(&conn, r#"{"notes":[],"colorSeq":0}"#).unwrap();
        save(&conn, r#"{"notes":[{"id":"p1","text":"hola"}],"colorSeq":1}"#).unwrap();
        assert!(load(&conn).unwrap().unwrap().contains("hola"));
        let rows: i64 = conn.query_row("SELECT COUNT(*) FROM postits", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 1);
        assert!(save(&conn, "not json").is_err());
    }
}
