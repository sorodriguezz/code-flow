//! Rows shared with *some* workspaces, not all of them.
//!
//! A note book, an API collection, a database connection, a connection group, a flow and a flow
//! variable or credential each carry
//! `scope`: `'workspace'` (only its home, `workspace_id`), `'global'` (every workspace, including
//! ones made later) and — this module — `'shared'`: the workspaces listed here.
//!
//! The list holds the home too. That is what lets a row made *inside* a shared one from another
//! workspace — a sub-book, a note, a connection filed in a shared group — simply copy its parent's
//! list: its own `workspace_id` is wherever it was made, and the parent's home must still see it.
//!
//! Its own value rather than `'global'` with a list beside it, so a read that was never taught about
//! the list can only under-share: a `'shared'` row it does not understand stays on its home shelf,
//! where it was before anyone shared it. An over-share — a database connection showing up in a
//! client's workspace it was kept out of — is the failure this design rules out by construction.
//!
//! One table for every kind, keyed by the row's id alone. Ids are UUIDs, so they do not collide
//! across tables, and a note is shared through its *book* (`notes.book_id`), the way `notes.scope`
//! already follows its book. A share to a workspace goes when the workspace does
//! (`ON DELETE CASCADE`); a share whose row was deleted is swept by [`sweep_orphans`] at startup —
//! until then it is a few bytes that no query can reach, because every read joins from the row.

use rusqlite::{params, Connection, OptionalExtension};

pub const SCOPE_WORKSPACE: &str = "workspace";
pub const SCOPE_GLOBAL: &str = "global";
pub const SCOPE_SHARED: &str = "shared";

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS scope_shares (
             row_id       TEXT NOT NULL,
             workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
             PRIMARY KEY (row_id, workspace_id)
         );
         CREATE INDEX IF NOT EXISTS idx_scope_shares_workspace ON scope_shares(workspace_id, row_id);",
    )?;
    sweep_orphans(conn)
}

/// The tables whose ids a share can name, with the column that holds that id.
const SHARED_KEYS: [(&str, &str); 7] = [
    ("note_books", "id"),
    ("api_collections", "id"),
    ("db_connections", "id"),
    ("db_groups", "id"),
    ("flows", "id"),
    ("flow_variables", "id"),
    ("flow_credentials", "id"),
];

/// Drops shares whose row is gone. Run once at startup; a stray share is unreachable anyway.
pub fn sweep_orphans(conn: &Connection) -> rusqlite::Result<()> {
    let mut known = Vec::new();
    for (table, column) in SHARED_KEYS {
        if super::migrations::table_exists(conn, table)? {
            known.push(format!("SELECT {column} FROM {table}"));
        }
    }
    if known.is_empty() {
        return Ok(());
    }
    conn.execute(&format!("DELETE FROM scope_shares WHERE row_id NOT IN ({})", known.join(" UNION ALL ")), [])?;
    Ok(())
}

/// The SQL that says whether a row is on workspace `param`'s shelf.
///
/// `alias` is the table's alias with its dot (`"n."`) or empty; `param` the workspace placeholder
/// (`"?1"`). For a table keyed by its own id — books, collections, connections, groups.
pub fn visible(alias: &str, param: &str) -> String {
    visible_by(alias, "id", param)
}

/// [`visible`], for a row shared through another one: a note through its book (`"book_id"`).
pub fn visible_by(alias: &str, key: &str, param: &str) -> String {
    format!(
        "({alias}workspace_id = {param} OR {alias}scope = 'global' OR ({alias}scope = 'shared' AND \
         {alias}{key} IN (SELECT row_id FROM scope_shares WHERE workspace_id = {param})))"
    )
}

/// The same rule as [`visible`], for a row already read: whether workspace `workspace` sees it.
pub fn reaches(conn: &Connection, scope: &str, home: &str, key: &str, workspace: &str) -> bool {
    match scope {
        SCOPE_GLOBAL => true,
        _ if home == workspace => true,
        SCOPE_SHARED => conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM scope_shares WHERE row_id = ?1 AND workspace_id = ?2)",
                params![key, workspace],
                |row| row.get::<_, bool>(0),
            )
            .unwrap_or(false),
        _ => false,
    }
}

/// [`reaches`] for a row whose list was read along with it (`FlowMeta::shared_with` and the
/// trigger hub built from it), where there is no connection at hand.
pub fn reaches_listed(scope: &str, home: &str, shared_with: &[String], workspace: &str) -> bool {
    scope == SCOPE_GLOBAL || home == workspace || (scope == SCOPE_SHARED && shared_with.iter().any(|w| w == workspace))
}

/// Splits a list read as `group_concat(workspace_id)` (`FlowMeta::shared_with`).
pub fn split_listed(text: &str) -> Vec<String> {
    text.split(',').map(str::trim).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// Changes the scope of one row of `table` (keyed by `id`, with `workspace_id` and `scope`) and
/// its list, in one transaction. `touch` also stamps `updated_at`. False when there is no such row.
pub fn set_row_scope(
    conn: &Connection,
    table: &str,
    id: &str,
    global: bool,
    workspaces: Option<&[String]>,
    touch: bool,
) -> rusqlite::Result<bool> {
    let Some(home) = conn
        .query_row(&format!("SELECT workspace_id FROM {table} WHERE id = ?1"), params![id], |row| row.get::<_, String>(0))
        .optional()?
    else {
        return Ok(false);
    };
    let (asked, list) = resolve(global, workspaces);
    let tx = conn.unchecked_transaction()?;
    let scope = write(&tx, id, &home, asked, &list)?;
    if touch {
        tx.execute(
            &format!("UPDATE {table} SET scope = ?2, updated_at = ?3 WHERE id = ?1"),
            params![id, scope, super::queries::now()],
        )?;
    } else {
        tx.execute(&format!("UPDATE {table} SET scope = ?2 WHERE id = ?1"), params![id, scope])?;
    }
    tx.commit()?;
    Ok(true)
}

/// The workspaces a row is shared with (its home included), for the picker to start from.
pub fn shares_of(conn: &Connection, row_ids: &[String]) -> rusqlite::Result<Vec<String>> {
    let mut out = Vec::new();
    let mut statement = conn.prepare("SELECT workspace_id FROM scope_shares WHERE row_id = ?1 ORDER BY workspace_id")?;
    for id in row_ids {
        for workspace in statement.query_map(params![id], |row| row.get::<_, String>(0))? {
            let workspace = workspace?;
            if !out.contains(&workspace) {
                out.push(workspace);
            }
        }
    }
    Ok(out)
}

/// What a scope change asks for, as the commands receive it: `global` off is «only here», on with
/// no list is «every workspace», on with a list is «these ones».
pub fn resolve(global: bool, workspaces: Option<&[String]>) -> (&'static str, Vec<String>) {
    match (global, workspaces) {
        (false, _) => (SCOPE_WORKSPACE, Vec::new()),
        (true, None) => (SCOPE_GLOBAL, Vec::new()),
        (true, Some(list)) => {
            let mut chosen: Vec<String> = Vec::new();
            for workspace in list {
                let workspace = workspace.trim();
                if !workspace.is_empty() && !chosen.iter().any(|known| known == workspace) {
                    chosen.push(workspace.to_string());
                }
            }
            (SCOPE_SHARED, chosen)
        }
    }
}

/// Replaces the shares of `row_id` (home `home`) with `workspaces` plus the home, and says which
/// scope the row ends up with: a list that names nobody but the home is just «only here».
///
/// Workspaces that no longer exist are dropped rather than failing the write — the picker may have
/// been opened before one was deleted.
pub fn write(conn: &Connection, row_id: &str, home: &str, scope: &str, workspaces: &[String]) -> rusqlite::Result<&'static str> {
    conn.execute("DELETE FROM scope_shares WHERE row_id = ?1", params![row_id])?;
    let scope = match scope {
        SCOPE_GLOBAL => return Ok(SCOPE_GLOBAL),
        SCOPE_SHARED => SCOPE_SHARED,
        _ => return Ok(SCOPE_WORKSPACE),
    };
    let mut others = 0;
    for workspace in workspaces.iter().filter(|workspace| workspace.as_str() != home) {
        others += conn.execute(
            "INSERT OR IGNORE INTO scope_shares (row_id, workspace_id) \
             SELECT ?1, id FROM workspaces WHERE id = ?2",
            params![row_id, workspace],
        )?;
    }
    if others == 0 {
        conn.execute("DELETE FROM scope_shares WHERE row_id = ?1", params![row_id])?;
        return Ok(SCOPE_WORKSPACE);
    }
    conn.execute(
        "INSERT OR IGNORE INTO scope_shares (row_id, workspace_id) SELECT ?1, id FROM workspaces WHERE id = ?2",
        params![row_id, home],
    )?;
    Ok(scope)
}

/// Gives a row made inside a shared one (a sub-book, a connection filed in a shared group) its
/// parent's list. Nothing to do for any other parent scope.
pub fn inherit(conn: &Connection, row_id: &str, parent_id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO scope_shares (row_id, workspace_id) \
         SELECT ?1, workspace_id FROM scope_shares WHERE row_id = ?2",
        params![row_id, parent_id],
    )?;
    Ok(())
}

/// Before workspace `from` is deleted: each shared row it is home to moves to the first other
/// workspace it is shared with. A row shared with nobody else is left to the cascade, like any row
/// of that workspace.
///
/// `notes` follow their book, so they are moved by the book's new home, not by a share of their own.
pub fn rehome_shared_rows(conn: &Connection, from: &str) -> rusqlite::Result<()> {
    const HEIR: &str = "(SELECT s.workspace_id FROM scope_shares s JOIN workspaces w ON w.id = s.workspace_id \
                         WHERE s.row_id = {table}.id AND s.workspace_id != ?1 ORDER BY w.sort_order, w.created_at LIMIT 1)";
    for table in ["note_books", "api_collections", "db_connections", "db_groups", "flows", "flow_variables", "flow_credentials"] {
        if !super::migrations::table_exists(conn, table)? {
            continue;
        }
        let heir = HEIR.replace("{table}", table);
        // `OR IGNORE` for the groups: `idx_db_groups_name` is unique per workspace, and a group
        // whose name the heir already uses is left to the cascade — its connections render their
        // own heading from `group_name` either way (see `queries::rehome_global_rows`).
        conn.execute(
            &format!(
                "UPDATE OR IGNORE {table} SET workspace_id = {heir} \
                 WHERE workspace_id = ?1 AND scope = 'shared' AND {heir} IS NOT NULL"
            ),
            params![from],
        )?;
    }
    if super::migrations::table_exists(conn, "notes")? {
        conn.execute(
            "UPDATE notes SET workspace_id = (SELECT b.workspace_id FROM note_books b WHERE b.id = notes.book_id) \
             WHERE workspace_id = ?1 AND scope = 'shared' \
               AND (SELECT b.workspace_id FROM note_books b WHERE b.id = notes.book_id) != ?1",
            params![from],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seeded() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        super::super::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES
                 ('a', 'A', '', '', 0, 't'), ('b', 'B', '', '', 1, 't'), ('c', 'C', '', '', 2, 't');
             INSERT INTO api_collections (id, workspace_id, name, created_at, updated_at, scope)
                 VALUES ('col', 'a', 'Billing', 't', 't', 'shared');",
        )
        .unwrap();
        conn
    }

    fn sees(conn: &Connection, workspace: &str) -> bool {
        conn.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM api_collections WHERE id = 'col' AND {})", visible("", "?1")),
            params![workspace],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn a_shared_row_reaches_its_home_and_the_workspaces_it_names_and_no_other() {
        let conn = seeded();
        let (scope, list) = resolve(true, Some(&["b".to_string(), "b".to_string(), "a".to_string()]));
        assert_eq!(write(&conn, "col", "a", scope, &list).unwrap(), SCOPE_SHARED);
        assert!(sees(&conn, "a") && sees(&conn, "b") && !sees(&conn, "c"));
        assert!(reaches(&conn, "shared", "a", "col", "b") && !reaches(&conn, "shared", "a", "col", "c"));
        assert_eq!(shares_of(&conn, &["col".to_string()]).unwrap(), vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn naming_only_the_home_or_unknown_workspaces_is_only_here() {
        let conn = seeded();
        assert_eq!(write(&conn, "col", "a", SCOPE_SHARED, &["a".into(), "gone".into()]).unwrap(), SCOPE_WORKSPACE);
        assert_eq!(shares_of(&conn, &["col".to_string()]).unwrap(), Vec::<String>::new());
        assert_eq!(resolve(false, Some(&["b".to_string()])), (SCOPE_WORKSPACE, vec![]));
        assert_eq!(resolve(true, None), (SCOPE_GLOBAL, vec![]));
    }

    #[test]
    fn deleting_the_home_hands_the_row_to_a_workspace_it_was_shared_with() {
        let conn = seeded();
        write(&conn, "col", "a", SCOPE_SHARED, &["c".into(), "b".into()]).unwrap();
        rehome_shared_rows(&conn, "a").unwrap();
        conn.execute("DELETE FROM workspaces WHERE id = 'a'", []).unwrap();
        let home: String = conn.query_row("SELECT workspace_id FROM api_collections WHERE id = 'col'", [], |r| r.get(0)).unwrap();
        assert_eq!(home, "b");
        assert_eq!(shares_of(&conn, &["col".to_string()]).unwrap(), vec!["b".to_string(), "c".to_string()]);
    }

    /// A book shared with B reaches B and not C, its sub-books and notes go with it — a sub-book
    /// made from B included, which the home must still see — and «only here» takes it back.
    #[test]
    fn a_shared_book_carries_its_sub_books_and_notes_to_the_workspaces_named() {
        use super::super::note_queries as notes;
        let conn = seeded();
        let book = notes::create_book(&conn, "a", None, "Runbooks", "").unwrap();
        notes::create_note(&conn, "a", &book.id, "Deploy", "", "").unwrap();
        notes::set_book_scope_with(&conn, &book.id, true, Some(&["b".to_string()])).unwrap();
        let from_b = notes::create_book(&conn, "b", Some(&book.id), "From B", "").unwrap();
        assert_eq!(from_b.scope, "shared");
        notes::create_note(&conn, "b", &from_b.id, "Written in B", "", "").unwrap();

        let titles = |ws: &str| -> (usize, Vec<String>) {
            let tree = notes::load_tree(&conn, ws).unwrap();
            let mut titles: Vec<String> = tree.notes.iter().map(|n| n.title.clone()).collect();
            titles.sort();
            (tree.books.len(), titles)
        };
        assert_eq!(titles("a"), (2, vec!["Deploy".to_string(), "Written in B".to_string()]));
        assert_eq!(titles("b"), (2, vec!["Deploy".to_string(), "Written in B".to_string()]));
        assert_eq!(titles("c"), (0, vec![]));

        notes::set_book_scope_with(&conn, &book.id, false, None).unwrap();
        assert_eq!(titles("b").0, 1, "only the sub-book made in B stays on B's shelf");
        assert_eq!(shares_of(&conn, &[book.id.clone(), from_b.id.clone()]).unwrap(), Vec::<String>::new());
    }

    #[test]
    fn a_shared_collection_and_a_shared_connection_group_reach_only_the_workspaces_named() {
        let conn = seeded();
        super::super::api_queries::set_collection_scope_with(&conn, "col", true, Some(&["c".to_string()])).unwrap();
        let names = |ws: &str| super::super::api_queries::load_tree(&conn, ws).unwrap().collections.len();
        assert_eq!((names("a"), names("b"), names("c")), (1, 0, 1));

        use super::super::datasource_queries as ds;
        ds::create_group(&conn, "a", "Prod").unwrap();
        ds::create_connection(&conn, "a", "Prod DB", "Prod", "postgres", "{}", "").unwrap();
        ds::set_group_scope_with(&conn, "a", "Prod", true, Some(&["b".to_string()])).unwrap();
        // Made inside the shared group, from B: it takes the group's list.
        ds::create_connection(&conn, "b", "Replica", "Prod", "postgres", "{}", "").unwrap();
        let seen = |ws: &str| {
            let mut names: Vec<String> = ds::load_tree(&conn, ws).unwrap().connections.into_iter().map(|c| c.name).collect();
            names.sort();
            names
        };
        assert_eq!(seen("a"), vec!["Prod DB".to_string(), "Replica".to_string()]);
        assert_eq!(seen("b"), vec!["Prod DB".to_string(), "Replica".to_string()]);
        assert!(seen("c").is_empty());
    }

    /// A flow, a flow variable and a credential shared with B reach B and not C — the flow also in
    /// memory (`FlowMeta::reaches`, what the trigger hub and sub-flows ask), and B's `$vars` read the
    /// shared variable.
    #[test]
    fn a_shared_flow_variable_and_credential_reach_only_the_workspaces_named() {
        use super::super::{flow_queries, flow_run_queries};
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO flows (id, workspace_id, name, spec, created_at, updated_at) VALUES ('f1', 'a', 'Deploy', '{}', 't', 't');",
        )
        .unwrap();
        let meta = flow_queries::set_scope(&conn, "f1", true, Some(&["b".to_string()])).unwrap().unwrap();
        assert_eq!(meta.scope, "shared");
        assert!(meta.reaches("a") && meta.reaches("b") && !meta.reaches("c"));
        let listed = |ws: &str| flow_queries::load_tree(&conn, ws).unwrap().flows.len();
        assert_eq!((listed("a"), listed("b"), listed("c")), (1, 1, 0));

        let variable = flow_run_queries::put_variable(&conn, "a", "API_BASE", "https://x", "t").unwrap();
        flow_run_queries::set_variable_scope(&conn, &variable.id, true, Some(&["b".to_string()])).unwrap();
        assert!(flow_run_queries::variables_map(&conn, "b").unwrap().contains_key("API_BASE"));
        assert!(!flow_run_queries::variables_map(&conn, "c").unwrap().contains_key("API_BASE"));
    }
}
