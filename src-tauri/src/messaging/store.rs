//! The saved connections to brokers. The password is never here: it is in the keychain, under
//! [`super::secret_key`].

use rusqlite::{params, Connection as Db, OptionalExtension};

use super::{Connection, Kind, Spec};

pub fn migrate(conn: &Db) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS messaging_connections (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name         TEXT NOT NULL,
            -- kafka | eventhubs | rabbitmq | nats
            kind         TEXT NOT NULL,
            -- JSON (`messaging::Spec`): the address, how to sign in, what a model may do.
            spec         TEXT NOT NULL DEFAULT '{}',
            sort_order   INTEGER NOT NULL DEFAULT 0,
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messaging_connections_ws ON messaging_connections(workspace_id);",
    )
}

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Connection> {
    let kind: String = row.get(3)?;
    let spec: String = row.get(4)?;
    Ok(Connection {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        name: row.get(2)?,
        // A kind this version does not know is shown as Kafka rather than lost; it cannot be opened.
        kind: Kind::parse(&kind).unwrap_or(Kind::Kafka),
        spec: serde_json::from_str::<Spec>(&spec).unwrap_or_default(),
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

const COLUMNS: &str = "id, workspace_id, name, kind, spec, created_at, updated_at";

pub fn list(conn: &Db, workspace_id: &str) -> rusqlite::Result<Vec<Connection>> {
    let mut statement = conn.prepare(&format!("SELECT {COLUMNS} FROM messaging_connections WHERE workspace_id = ?1 ORDER BY sort_order, lower(name)"))?;
    let rows = statement.query_map(params![workspace_id], row)?;
    rows.collect()
}

pub fn get(conn: &Db, id: &str) -> rusqlite::Result<Option<Connection>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM messaging_connections WHERE id = ?1"), params![id], row).optional()
}

/// Saves a connection: a new row, or the name, the kind and the address of the one with its id.
/// The workspace of a saved connection does not change.
pub fn save(conn: &Db, connection: &Connection) -> rusqlite::Result<Connection> {
    let now = crate::db::queries::now();
    let spec = serde_json::to_string(&connection.spec).unwrap_or_else(|_| "{}".into());
    conn.execute(
        "INSERT INTO messaging_connections (id, workspace_id, name, kind, spec, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, spec = excluded.spec, updated_at = excluded.updated_at",
        params![connection.id, connection.workspace_id, connection.name.trim(), connection.kind.as_str(), spec, now],
    )?;
    get(conn, &connection.id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

pub fn delete(conn: &Db, id: &str) -> rusqlite::Result<bool> {
    Ok(conn.execute("DELETE FROM messaging_connections WHERE id = ?1", params![id])? > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Db {
        let conn = Db::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        for ws in ["w1", "w2"] {
            conn.execute("INSERT INTO workspaces (id, name, color, icon, sort_order, created_at) VALUES (?1, ?1, '', '', 0, '')", params![ws]).unwrap();
        }
        conn
    }

    fn connection(id: &str, ws: &str, name: &str) -> Connection {
        Connection { id: id.into(), workspace_id: ws.into(), name: name.into(), kind: Kind::RabbitMq, spec: Spec { url: "http://localhost:15672".into(), user: "guest".into(), ai_access: "read".into(), ..Default::default() }, created_at: String::new(), updated_at: String::new() }
    }

    #[test]
    fn a_connection_is_saved_changed_listed_in_its_workspace_and_removed() {
        let conn = db();
        let kept = save(&conn, &connection("c1", "w1", "  Local  ")).unwrap();
        assert_eq!((kept.name.as_str(), kept.kind, kept.spec.url.as_str(), kept.spec.access()), ("Local", Kind::RabbitMq, "http://localhost:15672", crate::messaging::AiAccess::Read));
        save(&conn, &connection("c2", "w2", "Other")).unwrap();

        // Saving it again changes it, and never moves it to another workspace.
        let mut changed = connection("c1", "w2", "Renamed");
        changed.kind = Kind::Nats;
        changed.spec.url = "nats://localhost:4222".into();
        let kept = save(&conn, &changed).unwrap();
        assert_eq!((kept.workspace_id.as_str(), kept.name.as_str(), kept.kind), ("w1", "Renamed", Kind::Nats));

        assert_eq!(list(&conn, "w1").unwrap().iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), vec!["c1"]);
        assert_eq!(list(&conn, "w2").unwrap().len(), 1);
        assert!(delete(&conn, "c1").unwrap() && !delete(&conn, "c1").unwrap());
        assert!(get(&conn, "c1").unwrap().is_none());
    }

    #[test]
    fn a_workspace_that_goes_takes_its_connections_and_migrating_twice_changes_nothing() {
        let conn = db();
        save(&conn, &connection("c1", "w1", "Local")).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(list(&conn, "w1").unwrap().len(), 1);
        conn.execute("DELETE FROM workspaces WHERE id = 'w1'", []).unwrap();
        assert!(get(&conn, "c1").unwrap().is_none());
    }
}
