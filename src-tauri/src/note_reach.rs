//! What a model may touch among the notes and meetings when it calls the app's own commands
//! (`app_gateway`), which are the window's: written for a person at the app, they check nothing
//! about who is asking.
//!
//! `read_note` and `search_knowledge` have always kept three rules — a note of another workspace is
//! not there, and a cloud engine is never shown a note in a local-only book, nor anything when the
//! workspace's cloud switch is off. The commands did not: `notes_get_note` read any note by its id,
//! `notes_load_tree` and `notes_search` listed a local-only book with the rest, and
//! `meetings_detail` handed over a transcript recorded into one (found 2026-12-05, while giving
//! «Hilo» its own door). This is the same rules, at that door:
//!
//! * a note, a book or a meeting a call names must be one the run's workspace reaches — its own, a
//!   global one, or one shared with it. Said like a missing one otherwise: whether it exists
//!   somewhere else is not the caller's to learn;
//! * for a cloud engine, none of them may be in a local-only book, or under one;
//! * a call that lists a workspace's notes — the tree, a search, the trash, the graph — is refused
//!   to a cloud engine whose workspace keeps a local-only book or has its switch off. Its answer
//!   would carry those notes, and `search_knowledge` and `read_note` already leave them out.
//!
//! Whether a book is local-only is the person's to decide: `meetings_set_book_local_only` is not a
//! model's to call at all (`scripts/app-catalog.mjs`, `HANDS_OVER`).

use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Value};

/// The calls whose answer is a workspace's notes rather than one note.
const LISTS: [&str; 9] = [
    "notes_load_tree",
    "notes_search",
    "notes_list_trash",
    "notes_graph",
    "notes_backlinks",
    "notes_count_links",
    "notes_rewrite_links",
    "notes_empty_trash",
    "meetings_notes_with",
];

/// Whether this is a command the rules are about.
pub fn concerns(command: &str) -> bool {
    command.starts_with("notes_") || command.starts_with("meetings_")
}

enum Target {
    Note(String),
    Book(String),
    Meeting(String),
    Version(String),
}

/// What a call names: every id in its arguments, at any depth, as the kind of thing its key and
/// the command say it is. A bare `id` is a book's for the book commands, a note's otherwise — a
/// template's or a voice's is nobody's note, and names nothing here.
fn targets(command: &str, args: &Map<String, Value>, out: &mut Vec<Target>) {
    let about_books = command.contains("_book");
    let other = command.contains("template") || command.contains("voice") || command.contains("recipe");
    for (key, value) in args {
        let texts: Vec<&str> = match value {
            Value::String(text) => vec![text.as_str()],
            Value::Array(items) => {
                for item in items {
                    if let Value::Object(nested) = item {
                        targets(command, nested, out);
                    }
                }
                items.iter().filter_map(Value::as_str).collect()
            }
            Value::Object(nested) => {
                targets(command, nested, out);
                continue;
            }
            _ => continue,
        };
        for text in texts {
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            let target = match key.as_str() {
                "noteId" | "note_id" => Target::Note(text.to_string()),
                "bookId" | "book_id" | "parentId" | "parent_id" => Target::Book(text.to_string()),
                "meetingId" | "meeting_id" => Target::Meeting(text.to_string()),
                "versionId" | "version_id" => Target::Version(text.to_string()),
                "id" | "ids" if command.starts_with("notes_") && !other => {
                    if about_books { Target::Book(text.to_string()) } else { Target::Note(text.to_string()) }
                }
                _ => continue,
            };
            out.push(target);
        }
    }
}

/// Whether a book, or any book above it, is local-only.
fn book_is_local_only(conn: &Connection, book_id: &str) -> bool {
    conn.query_row(
        "WITH RECURSIVE chain(id, parent_id, local_only) AS (
             SELECT id, parent_id, local_only FROM note_books WHERE id = ?1
             UNION ALL
             SELECT b.id, b.parent_id, b.local_only FROM note_books b JOIN chain c ON b.id = c.parent_id
         )
         SELECT COALESCE(MAX(local_only), 0) FROM chain",
        params![book_id],
        |row| row.get::<_, i64>(0),
    )
    // A lookup that fails must not be what lets a book out.
    .map(|v| v != 0)
    .unwrap_or(true)
}

fn note_refusal(conn: &Connection, workspace: Option<&str>, cloud: bool, id: &str) -> Option<String> {
    let missing = || Some(format!("there is no note {id}"));
    let row: Option<(String, String, String)> = conn
        .query_row("SELECT workspace_id, scope, COALESCE(book_id, '') FROM notes WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()
        .ok()
        .flatten();
    let Some((owner, scope, book)) = row else { return missing() };
    let reached = scope == "global" || workspace.is_some_and(|ws| crate::db::scope_shares::reaches(conn, &scope, &owner, &book, ws));
    if !reached {
        return missing();
    }
    if cloud && crate::db::meeting_queries::note_is_local_only(conn, id).unwrap_or(true) {
        return Some(format!("note {id} is in a local-only book: it is never shared with cloud engines"));
    }
    None
}

fn book_refusal(conn: &Connection, workspace: Option<&str>, cloud: bool, id: &str) -> Option<String> {
    let missing = || Some(format!("there is no book {id}"));
    let row: Option<(String, String)> =
        conn.query_row("SELECT workspace_id, scope FROM note_books WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten();
    let Some((owner, scope)) = row else { return missing() };
    let reached = scope == "global" || workspace.is_some_and(|ws| crate::db::scope_shares::reaches(conn, &scope, &owner, id, ws));
    if !reached {
        return missing();
    }
    if cloud && book_is_local_only(conn, id) {
        return Some(format!("book {id} is local-only: it is never shared with cloud engines"));
    }
    None
}

/// Whether the workspace reaches any local-only book — its own, a global one, or one shared with it.
fn keeps_local_only(conn: &Connection, workspace: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM note_books b WHERE b.local_only = 1 AND
            (b.workspace_id = ?1 OR b.scope = 'global' OR (b.scope = 'shared' AND b.id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))))",
        params![workspace],
        |row| row.get::<_, bool>(0),
    )
    .unwrap_or(true)
}

/// Whether note `id` is one this run may not be shown: not its workspace's, or — for a cloud
/// engine — in a local-only book, or any note at all while the workspace's cloud switch is off.
pub fn note_hidden(conn: &Connection, workspace: Option<&str>, cloud: bool, id: &str) -> bool {
    note_refusal(conn, workspace, cloud, id).is_some() || (cloud && workspace.is_some_and(|ws| crate::knowledge::cloud_off(conn, ws)))
}

/// Takes out of a run's findings (`quality_list_findings`) the ones about a note this run may not
/// be shown. «Documentación» checks every note where it is and says what each cites that is gone,
/// with the note's title and the line: of a local-only note, that is the note's own text.
pub fn strip_findings(conn: &Connection, workspace: Option<&str>, cloud: bool, answer: &mut Value) {
    let Value::Array(findings) = answer else { return };
    findings.retain(|finding| match finding.get("path").and_then(Value::as_str).and_then(|path| path.strip_prefix(crate::docs_check::NOTE_PREFIX)) {
        Some(id) => !note_hidden(conn, workspace, cloud, id),
        None => true,
    });
}

/// Why a model's call of `command` is not made, or `None` when it may be. `workspace` is the run's;
/// `cloud` says the answer leaves for a cloud engine.
pub fn refusal(conn: &Connection, workspace: Option<&str>, cloud: bool, command: &str, args: &Map<String, Value>) -> Option<String> {
    if !concerns(command) {
        return None;
    }
    let mut named = Vec::new();
    targets(command, args, &mut named);
    for target in named {
        let why = match target {
            Target::Note(id) => note_refusal(conn, workspace, cloud, &id),
            Target::Book(id) => book_refusal(conn, workspace, cloud, &id),
            Target::Meeting(id) => {
                let note: Option<String> = conn.query_row("SELECT note_id FROM meetings WHERE id = ?1", params![id], |r| r.get(0)).optional().ok().flatten();
                match note {
                    Some(note) => note_refusal(conn, workspace, cloud, &note).map(|why| {
                        if why.starts_with("there is no") { format!("there is no meeting {id}") } else { format!("meeting {id} was recorded into a local-only book: it is never shared with cloud engines") }
                    }),
                    None => Some(format!("there is no meeting {id}")),
                }
            }
            Target::Version(id) => {
                let note: Option<String> = conn
                    .query_row("SELECT doc_id FROM doc_versions WHERE id = ?1 AND kind = 'note'", params![id], |r| r.get(0))
                    .optional()
                    .ok()
                    .flatten();
                // A version of something else (a diagram's) is not a note's, and not this module's.
                note.and_then(|note| note_refusal(conn, workspace, cloud, &note)).map(|why| if why.starts_with("there is no") { format!("there is no version {id}") } else { why })
            }
        };
        if why.is_some() {
            return why;
        }
    }
    if cloud && LISTS.contains(&command) {
        if let Some(ws) = workspace {
            if crate::knowledge::cloud_off(conn, ws) {
                return Some("this workspace's notes are switched off for cloud engines".to_string());
            }
            if keeps_local_only(conn, ws) {
                return Some(
                    "this workspace keeps a local-only book, and this command's answer would carry its notes: use search_knowledge to find a note and read_note to read it — they leave that book out"
                        .to_string(),
                );
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x');
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w2', 'Otro', 'book', '#111', 1, 'x');
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w3', 'Abierto', 'book', '#111', 2, 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b1', 'w1', NULL, 'Cuaderno', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b2', 'w2', NULL, 'Otro', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b3', 'w3', NULL, 'Abierto', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, local_only, created_at, updated_at) VALUES ('secret', 'w1', NULL, 'Privado', '', 1, 1, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('inner', 'w1', 'secret', 'Dentro', '', 0, 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('open', 'w1', 'b1', 'Plan', '', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('private', 'w1', 'inner', 'Sueldos', '', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('theirs', 'w2', 'b2', 'De otro', '', 'x', 'x');
             INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES ('n3', 'w3', 'b3', 'Libre', '', 'x', 'x');
             INSERT INTO meetings (id, workspace_id, note_id, started_at, created_at, updated_at) VALUES ('m-open', 'w1', 'open', 'x', 'x', 'x');
             INSERT INTO meetings (id, workspace_id, note_id, started_at, created_at, updated_at) VALUES ('m-private', 'w1', 'private', 'x', 'x', 'x');
             INSERT INTO doc_versions (id, kind, doc_id, content, title, created_at) VALUES ('v-private', 'note', 'private', 'x', 'Sueldos', 'x');
             INSERT INTO doc_versions (id, kind, doc_id, content, title, created_at) VALUES ('v-diagram', 'diagram', 'g1', 'x', 'Mapa', 'x');",
        )
        .unwrap();
        conn
    }

    fn ask(conn: &Connection, workspace: &str, cloud: bool, command: &str, args: Value) -> Option<String> {
        refusal(conn, Some(workspace), cloud, command, args.as_object().unwrap())
    }

    #[test]
    fn a_cloud_engine_is_not_handed_a_local_only_note_by_any_of_its_names() {
        let conn = db();
        for (command, args) in [
            ("notes_get_note", json!({ "id": "private" })),
            ("notes_list_versions", json!({ "id": "private" })),
            ("notes_version_content", json!({ "versionId": "v-private" })),
            ("notes_duplicate_note", json!({ "id": "private", "title": "copia" })),
            ("notes_save_to_repo", json!({ "id": "private", "projectId": "p1" })),
            ("meetings_detail", json!({ "meetingId": "m-private" })),
            ("meetings_for_note", json!({ "noteId": "private" })),
            ("meetings_ai", json!({ "request": { "meetingId": "m-private" } })),
            ("notes_reorder_notes", json!({ "ids": ["open", "private"] })),
            ("notes_create_note", json!({ "workspaceId": "w1", "bookId": "inner", "title": "x", "content": "", "tags": "" })),
            ("notes_move_note", json!({ "id": "open", "bookId": "secret" })),
            ("notes_rename_book", json!({ "id": "inner", "name": "x" })),
        ] {
            let why = ask(&conn, "w1", true, command, args.clone());
            assert!(why.as_deref().is_some_and(|w| w.contains("local-only")), "{command}: {why:?}");
            // A local model is the person's own machine: the book is theirs to read there.
            assert_eq!(ask(&conn, "w1", false, command, args), None, "{command}, local");
        }
    }

    #[test]
    fn what_is_open_is_still_called() {
        let conn = db();
        for (command, args) in [
            ("notes_get_note", json!({ "id": "open" })),
            ("meetings_detail", json!({ "meetingId": "m-open" })),
            ("notes_create_note", json!({ "workspaceId": "w1", "bookId": "b1", "title": "x", "content": "", "tags": "" })),
            ("notes_version_content", json!({ "versionId": "v-diagram" })),
            ("notes_delete_template", json!({ "id": "private" })),
            ("meetings_status", json!({})),
            ("design_list", json!({ "id": "private" })),
        ] {
            assert_eq!(ask(&conn, "w1", true, command, args), None, "{command}");
        }
    }

    #[test]
    fn another_workspaces_note_is_not_there_for_any_model() {
        let conn = db();
        for cloud in [true, false] {
            assert_eq!(ask(&conn, "w1", cloud, "notes_get_note", json!({ "id": "theirs" })).as_deref(), Some("there is no note theirs"));
            assert_eq!(ask(&conn, "w1", cloud, "notes_get_note", json!({ "id": "nope" })).as_deref(), Some("there is no note nope"));
            assert_eq!(ask(&conn, "w1", cloud, "notes_rename_book", json!({ "id": "b2", "name": "x" })).as_deref(), Some("there is no book b2"));
            assert_eq!(ask(&conn, "w1", cloud, "meetings_detail", json!({ "meetingId": "nope" })).as_deref(), Some("there is no meeting nope"));
        }
        // A global note is everybody's.
        conn.execute("UPDATE notes SET scope = 'global' WHERE id = 'theirs'", []).unwrap();
        assert_eq!(ask(&conn, "w1", true, "notes_get_note", json!({ "id": "theirs" })), None);
        // A run in no workspace reaches global notes only.
        assert!(refusal(&conn, None, true, "notes_get_note", json!({ "id": "open" }).as_object().unwrap()).is_some());
        assert_eq!(refusal(&conn, None, true, "notes_get_note", json!({ "id": "theirs" }).as_object().unwrap()), None);
    }

    #[test]
    fn a_list_of_the_workspace_is_refused_where_a_local_only_book_would_ride_in_it() {
        let conn = db();
        for command in LISTS {
            let why = ask(&conn, "w1", true, command, json!({ "workspaceId": "w1" }));
            assert!(why.as_deref().is_some_and(|w| w.contains("search_knowledge")), "{command}: {why:?}");
            assert_eq!(ask(&conn, "w1", false, command, json!({ "workspaceId": "w1" })), None, "{command}, local");
            assert_eq!(ask(&conn, "w3", true, command, json!({ "workspaceId": "w3" })), None, "{command}, where nothing is local-only");
        }
        // The workspace's switch refuses the same lists, whatever its books are.
        crate::db::queries::set_setting(&conn, &crate::knowledge::cloud_key("w3"), "0").unwrap();
        assert!(ask(&conn, "w3", true, "notes_search", json!({ "workspaceId": "w3", "query": "x" })).is_some());
        assert_eq!(ask(&conn, "w3", false, "notes_search", json!({ "workspaceId": "w3", "query": "x" })), None);
    }

    #[test]
    fn a_run_s_findings_about_a_note_follow_the_note() {
        let conn = db();
        let findings = || {
            json!([
                { "path": "docs/guide.md", "title": "`orders/api.ts` ya no existe en el repositorio" },
                { "path": "note:open", "title": "Nota «Plan»: `orders/api.ts` ya no existe en el repositorio" },
                { "path": "note:private", "title": "Nota «Sueldos»: `billing/pay.ts` ya no existe en el repositorio" },
                { "path": "note:theirs", "title": "Nota «De otro»: `orders/api.ts` ya no existe en el repositorio" },
                { "path": "", "title": "Sin lugar" }
            ])
        };
        let left = |workspace: Option<&str>, cloud: bool| {
            let mut answer = findings();
            strip_findings(&conn, workspace, cloud, &mut answer);
            answer.as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap().to_string()).collect::<Vec<_>>()
        };
        // A cloud engine is not told what a local-only note cites; a local one is.
        assert_eq!(left(Some("w1"), true), ["docs/guide.md", "note:open", ""]);
        assert_eq!(left(Some("w1"), false), ["docs/guide.md", "note:open", "note:private", ""]);
        // Another workspace's note is nobody's to see here, and without a workspace none is.
        assert_eq!(left(None, false), ["docs/guide.md", ""]);
        // With the workspace's cloud switch off, no note's findings leave.
        crate::db::queries::set_setting(&conn, &crate::knowledge::cloud_key("w1"), "0").unwrap();
        assert_eq!(left(Some("w1"), true), ["docs/guide.md", ""]);
        assert_eq!(left(Some("w1"), false), ["docs/guide.md", "note:open", "note:private", ""]);
        // The Notes app's own look at one note answers to the same rules as reading it.
        let args = json!({ "noteId": "private" });
        assert!(refusal(&conn, Some("w1"), true, "notes_check_citations", args.as_object().unwrap()).is_some());
        assert!(refusal(&conn, Some("w1"), false, "notes_check_citations", args.as_object().unwrap()).is_none());
        // Anything that is not a list of findings is left as it is.
        let mut other = json!({ "path": "note:private" });
        strip_findings(&conn, Some("w1"), true, &mut other);
        assert_eq!(other, json!({ "path": "note:private" }));
    }

    #[test]
    fn a_global_local_only_book_counts_for_every_workspace() {
        let conn = db();
        conn.execute("UPDATE note_books SET scope = 'global' WHERE id = 'secret'", []).unwrap();
        assert!(ask(&conn, "w3", true, "notes_load_tree", json!({ "workspaceId": "w3" })).is_some());
    }
}
