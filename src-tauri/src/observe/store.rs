//! The saved sources of telemetry. The password or token is never here: it is in the keychain,
//! under [`super::secret_key`].

use rusqlite::{params, Connection as Db, OptionalExtension};

use super::{Kind, Source, Spec};

pub fn migrate(conn: &Db) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS observe_sources (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            -- prometheus | loki | tempo | jaeger
            kind         TEXT NOT NULL,
            -- JSON (`observe::Spec`): the address, how to sign in, whether a model may ask.
            spec         TEXT NOT NULL DEFAULT '{}',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_observe_sources_ws ON observe_sources(workspace_id);",
    )
}

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Source> {
    let kind: String = row.get(3)?;
    let spec: String = row.get(4)?;
    Ok(Source {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        name: row.get(2)?,
        kind: Kind::parse(&kind).unwrap_or(Kind::Prometheus),
        spec: serde_json::from_str::<Spec>(&spec).unwrap_or_default(),
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

const COLUMNS: &str = "id, workspace_id, name, kind, spec, created_at, updated_at";

pub fn list(conn: &Db, workspace_id: &str) -> rusqlite::Result<Vec<Source>> {
    let mut statement = conn.prepare(&format!("SELECT {COLUMNS} FROM observe_sources WHERE workspace_id = ?1 ORDER BY sort_order, kind, lower(name)"))?;
    let rows = statement.query_map(params![workspace_id], row)?;
    rows.collect()
}

pub fn get(conn: &Db, id: &str) -> rusqlite::Result<Option<Source>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM observe_sources WHERE id = ?1"), params![id], row).optional()
}

/// Saves a source: a new row, or the name, the kind and the address of the one with its id. The
/// workspace of a saved source does not change.
pub fn save(conn: &Db, source: &Source) -> rusqlite::Result<Source> {
    let now = crate::db::queries::now();
    let spec = serde_json::to_string(&source.spec).unwrap_or_else(|_| "{}".into());
    conn.execute(
        "INSERT INTO observe_sources (id, workspace_id, name, kind, spec, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, spec = excluded.spec, updated_at = excluded.updated_at",
        params![source.id, source.workspace_id, source.name.trim(), source.kind.as_str(), spec, now],
    )?;
    get(conn, &source.id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

pub fn delete(conn: &Db, id: &str) -> rusqlite::Result<bool> {
    Ok(conn.execute("DELETE FROM observe_sources WHERE id = ?1", params![id])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_source_is_saved_changed_listed_in_its_workspace_and_removed() {
        let conn = Db::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        for ws in ["w1", "w2"] {
            conn.execute("INSERT INTO workspaces (id, name, color, icon, sort_order, created_at) VALUES (?1, ?1, '', '', 0, '')", params![ws]).unwrap();
        }
        let source = |id: &str, ws: &str, kind: Kind| Source { id: id.into(), workspace_id: ws.into(), name: format!(" {id} "), kind, spec: Spec { url: "http://localhost:9090".into(), ai_access: "read".into(), ..Default::default() }, created_at: String::new(), updated_at: String::new() };
        let kept = save(&conn, &source("s1", "w1", Kind::Prometheus)).unwrap();
        assert_eq!((kept.name.as_str(), kept.kind, kept.spec.open_to_models()), ("s1", Kind::Prometheus, true));
        save(&conn, &source("s2", "w1", Kind::Loki)).unwrap();
        save(&conn, &source("s3", "w2", Kind::Tempo)).unwrap();
        // Saving again changes it and never moves it to another workspace.
        let kept = save(&conn, &source("s1", "w2", Kind::Jaeger)).unwrap();
        assert_eq!((kept.workspace_id.as_str(), kept.kind), ("w1", Kind::Jaeger));
        assert_eq!(list(&conn, "w1").unwrap().len(), 2);
        assert!(delete(&conn, "s1").unwrap() && get(&conn, "s1").unwrap().is_none());
        // A workspace that goes takes its sources; migrating twice changes nothing.
        migrate(&conn).unwrap();
        conn.execute("DELETE FROM workspaces WHERE id = 'w2'", []).unwrap();
        assert!(get(&conn, "s3").unwrap().is_none());
    }
}
