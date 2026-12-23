//! What «Deshacer» needs in Especificación: the rows of one thing as they are right now, and a way
//! to put them back.
//!
//! One pair of commands for every kind rather than a soft-delete column in each table: the copy is
//! held by the window for as long as the undo card is on screen, and a deletion nobody takes back
//! leaves nothing behind. Restoring only ever adds what is missing — a row that is still there is
//! newer than the copy, and keeps what it says.

use rusqlite::types::{Value as Sql, ValueRef};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::State;
use uuid::Uuid;

use crate::db::models::StoryBatch;
use crate::db::queries;
use crate::db::Db;

type Row = Map<String, Value>;

#[derive(Debug, Serialize, Deserialize)]
struct Snapshot {
    kind: String,
    id: String,
    /// The thing itself, then what hangs from it, in the order they have to be written back.
    tables: Vec<(String, Vec<Row>)>,
}

/// Which rows make up one thing: the table, and the condition that finds them by the thing's id.
/// Table names come only from here, never from the snapshot that is handed back.
fn parts(kind: &str) -> Result<&'static [(&'static str, &'static str)], String> {
    Ok(match kind {
        "batch" => &[
            ("story_batches", "id = ?1"),
            ("story_drafts", "batch_id = ?1"),
            ("story_test_cases", "story_id IN (SELECT id FROM story_drafts WHERE batch_id = ?1)"),
        ],
        "story" => &[("story_drafts", "id = ?1"), ("story_test_cases", "story_id = ?1")],
        "doc" => &[("doc_pages", "id = ?1")],
        "review" => &[("work_item_reviews", "id = ?1")],
        other => return Err(format!("No se puede guardar una copia de «{other}»")),
    })
}

fn read_rows(conn: &Connection, table: &str, condition: &str, id: &str) -> rusqlite::Result<Vec<Row>> {
    let mut stmt = conn.prepare(&format!("SELECT * FROM {table} WHERE {condition}"))?;
    let names: Vec<String> = stmt.column_names().into_iter().map(str::to_string).collect();
    let rows = stmt.query_map([id], |row| {
        let mut out = Row::new();
        for (at, name) in names.iter().enumerate() {
            let value = match row.get_ref(at)? {
                ValueRef::Null | ValueRef::Blob(_) => Value::Null,
                ValueRef::Integer(n) => Value::from(n),
                ValueRef::Real(n) => Value::from(n),
                ValueRef::Text(text) => Value::from(String::from_utf8_lossy(text).into_owned()),
            };
            out.insert(name.clone(), value);
        }
        Ok(out)
    })?;
    rows.collect()
}

fn insert_missing(conn: &Connection, table: &str, row: &Row) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?;
    let known: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    let columns: Vec<&String> = known.iter().filter(|name| row.contains_key(*name)).collect();
    if columns.is_empty() {
        return Ok(());
    }
    let values: Vec<Sql> = columns
        .iter()
        .map(|name| match &row[*name] {
            Value::Null | Value::Array(_) | Value::Object(_) => Sql::Null,
            Value::Bool(on) => Sql::Integer(i64::from(*on)),
            Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
            Value::String(text) => Sql::Text(text.clone()),
        })
        .collect();
    let names = columns.iter().map(|name| format!("\"{name}\"")).collect::<Vec<_>>().join(", ");
    let marks = (1..=columns.len()).map(|n| format!("?{n}")).collect::<Vec<_>>().join(", ");
    conn.execute(&format!("INSERT OR IGNORE INTO {table} ({names}) VALUES ({marks})"), params_from_iter(values))?;
    Ok(())
}

fn take(conn: &Connection, kind: &str, id: &str) -> Result<Snapshot, String> {
    let mut tables = Vec::new();
    for (table, condition) in parts(kind)? {
        tables.push((table.to_string(), read_rows(conn, table, condition, id).map_err(|e| e.to_string())?));
    }
    if tables.first().is_none_or(|(_, rows)| rows.is_empty()) {
        return Err("Ya no existe".to_string());
    }
    Ok(Snapshot { kind: kind.to_string(), id: id.to_string(), tables })
}

fn put_back(conn: &Connection, snapshot: &Snapshot) -> Result<(), String> {
    let allowed = parts(&snapshot.kind)?;
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    // A set that still exists is one whose stories were generated again: going back also takes away
    // what that generation proposed. What a person wrote since, or published, stays.
    if snapshot.kind == "batch" {
        let there: Option<String> = tx
            .query_row("SELECT id FROM story_batches WHERE id = ?1", [&snapshot.id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if there.is_some() {
            back_to(&tx, snapshot).map_err(|e| e.to_string())?;
        }
    }
    for (table, _) in allowed {
        for row in snapshot.tables.iter().filter(|(name, _)| name == table).flat_map(|(_, rows)| rows) {
            insert_missing(&tx, table, row).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

fn back_to(conn: &Connection, snapshot: &Snapshot) -> rusqlite::Result<()> {
    let rows = |table: &str| {
        snapshot.tables.iter().filter(move |(name, _)| name == table).flat_map(|(_, rows)| rows.iter()).collect::<Vec<_>>()
    };
    let before: Vec<&str> = rows("story_drafts").iter().filter_map(|row| row.get("id")?.as_str()).collect();
    let now: Vec<String> = conn
        .prepare("SELECT id FROM story_drafts WHERE batch_id = ?1 AND work_item_id = 0 AND origin <> 'hand'")?
        .query_map([&snapshot.id], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in now.iter().filter(|id| !before.contains(&id.as_str())) {
        conn.execute("DELETE FROM story_drafts WHERE id = ?1", [id])?;
    }
    if let Some(batch) = rows("story_batches").first() {
        let text = |name: &str| batch.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        conn.execute(
            "UPDATE story_batches SET open_questions = ?2, provider = ?3, model = ?4, prompt_template = ?5,
                prompt_instructions = ?6, generated_at = ?7, status = ?8, last_error = '', updated_at = ?9 WHERE id = ?1",
            params![
                snapshot.id, text("open_questions"), text("provider"), text("model"), text("prompt_template"),
                text("prompt_instructions"), text("generated_at"), settled(&text("status")), queries::now()
            ],
        )?;
    }
    Ok(())
}

/// A copy taken while a run was going must not come back saying it still is.
fn settled(status: &str) -> &str {
    if status == "generating" { "ready" } else { status }
}

fn copy_batch(conn: &Connection, id: &str, title: &str) -> Result<String, String> {
    let mut snapshot = take(conn, "batch", id)?;
    let new_id = Uuid::new_v4().to_string();
    let now = queries::now();
    // The tests stay with the original: they point at files and results of the story they were made
    // for. The copy starts unpublished, or its stories would claim items that are not theirs.
    snapshot.tables.retain(|(table, _)| table != "story_test_cases");
    for (table, rows) in &mut snapshot.tables {
        for row in rows {
            row.insert("created_at".into(), now.clone().into());
            row.insert("updated_at".into(), now.clone().into());
            row.insert("last_error".into(), "".into());
            if table == "story_batches" {
                row.insert("id".into(), new_id.clone().into());
                row.insert("title".into(), title.into());
                let status = row.get("status").and_then(Value::as_str).unwrap_or_default().to_string();
                row.insert("status".into(), settled(&status).into());
            } else {
                row.insert("id".into(), Uuid::new_v4().to_string().into());
                row.insert("batch_id".into(), new_id.clone().into());
                row.insert("work_item_id".into(), 0.into());
                row.insert("status".into(), "draft".into());
                for column in ["work_item_key", "work_item_url", "board_state", "board_state_at"] {
                    row.insert(column.into(), "".into());
                }
            }
        }
    }
    snapshot.id = new_id.clone();
    put_back(conn, &snapshot)?;
    Ok(new_id)
}

/// A copy of one set, story, document or review as it is now, for undoing what comes next.
/// `kind`: batch | story | doc | review.
#[tauri::command]
pub fn spec_snapshot(db: State<Db>, kind: String, id: String) -> Result<String, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    serde_json::to_string(&take(&conn, &kind, &id)?).map_err(|e| e.to_string())
}

/// Puts back what `spec_snapshot` copied. Only adds what is missing; a set generated again since
/// also goes back to its previous stories.
#[tauri::command]
pub fn spec_restore(db: State<Db>, snapshot: String) -> Result<(), String> {
    let snapshot: Snapshot = serde_json::from_str(&snapshot).map_err(|e| e.to_string())?;
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    put_back(&conn, &snapshot)
}

/// Copies a story set with its source, its settings and its stories, none of them published.
#[tauri::command]
pub fn duplicate_story_batch(db: State<Db>, id: String, title: String) -> Result<StoryBatch, String> {
    let title = title.trim();
    if title.is_empty() {
        return Err("El nombre no puede estar vacío".to_string());
    }
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let copy = copy_batch(&conn, &id, title)?;
    queries::get_story_batch(&conn, &copy)
        .map_err(|e| e.to_string())?
        .map(|detail| detail.batch)
        .ok_or_else(|| "Ese conjunto de historias ya no existe".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrations;
    use crate::db::queries::NewStoryDraft;

    fn proposal(title: &str) -> NewStoryDraft {
        NewStoryDraft {
            title: title.into(),
            narrative: String::new(),
            description: "it's «quoted»".into(),
            acceptance_criteria: r#"["Dado x\nCuando y"]"#.into(),
            priority: 2,
            story_points: 1.5,
            original_estimate: 0.0,
            tags: String::new(),
            notes: String::new(),
        }
    }

    fn fixture() -> (Connection, String) {
        let conn = Connection::open_in_memory().unwrap();
        migrations::run(&conn).unwrap();
        let ws = queries::create_workspace(&conn, "ws", "folder", "#fff").unwrap();
        let batch = queries::create_story_batch(&conn, &ws.id, None, "Reservas", "text", "", "texto", "").unwrap();
        queries::replace_story_drafts(&conn, &batch.id, &[proposal("A"), proposal("B")], &[]).unwrap();
        (conn, batch.id)
    }

    fn titles(conn: &Connection, batch: &str) -> Vec<String> {
        queries::list_story_drafts(conn, batch).unwrap().into_iter().map(|s| s.title).collect()
    }

    fn case(conn: &Connection, story: &str) {
        conn.execute(
            "INSERT INTO story_test_cases (id, story_id, title, created_at, updated_at) VALUES ('c1', ?1, 'Caso', 'x', 'x')",
            [story],
        )
        .unwrap();
    }

    fn cases(conn: &Connection) -> i64 {
        conn.query_row("SELECT COUNT(*) FROM story_test_cases", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_deleted_story_comes_back_whole_with_its_tests() {
        let (conn, batch) = fixture();
        let story = queries::list_story_drafts(&conn, &batch).unwrap().remove(0);
        case(&conn, &story.id);
        let copy = serde_json::to_string(&take(&conn, "story", &story.id).unwrap()).unwrap();
        queries::delete_story_draft(&conn, &story.id).unwrap();
        assert_eq!((titles(&conn, &batch), cases(&conn)), (vec!["B".to_string()], 0));

        put_back(&conn, &serde_json::from_str(&copy).unwrap()).unwrap();
        let back = queries::list_story_drafts(&conn, &batch).unwrap().remove(0);
        assert_eq!(serde_json::to_value(&back).unwrap(), serde_json::to_value(&story).unwrap());
        assert_eq!(cases(&conn), 1);
        // Pressing it twice changes nothing.
        put_back(&conn, &serde_json::from_str(&copy).unwrap()).unwrap();
        assert_eq!(titles(&conn, &batch), ["A", "B"]);
    }

    #[test]
    fn a_deleted_set_comes_back_with_everything_in_it() {
        let (conn, batch) = fixture();
        let copy = take(&conn, "batch", &batch).unwrap();
        queries::delete_story_batch(&conn, &batch).unwrap();
        put_back(&conn, &copy).unwrap();
        assert_eq!(titles(&conn, &batch), ["A", "B"]);
    }

    #[test]
    fn going_back_undoes_a_generation_but_not_what_a_person_did_since() {
        let (conn, batch) = fixture();
        let first = queries::list_story_drafts(&conn, &batch).unwrap();
        let copy = take(&conn, "batch", &batch).unwrap();
        queries::replace_story_drafts(&conn, &batch, &[proposal("C"), proposal("D")], &[first[1].id.clone()]).unwrap();
        assert_eq!(titles(&conn, &batch), ["B", "C", "D"]);
        queries::add_story_draft(&conn, &batch).unwrap();
        let published = queries::list_story_drafts(&conn, &batch).unwrap().into_iter().find(|s| s.title == "D").unwrap();
        queries::mark_story_published(&conn, &published.id, 7, "", "http://x").unwrap();

        put_back(&conn, &copy).unwrap();
        let mut now = titles(&conn, &batch);
        now.sort();
        assert_eq!(now, ["", "A", "B", "D"]);
    }

    #[test]
    fn a_copy_starts_unpublished_and_leaves_the_original_alone() {
        let (conn, batch) = fixture();
        let story = queries::list_story_drafts(&conn, &batch).unwrap().remove(0);
        queries::mark_story_published(&conn, &story.id, 7, "", "http://x").unwrap();
        let copy = copy_batch(&conn, &batch, "Otra").unwrap();
        assert_eq!(titles(&conn, &copy), ["A", "B"]);
        assert!(queries::list_story_drafts(&conn, &copy).unwrap().iter().all(|s| s.work_item_id == 0 && s.work_item_url.is_empty()));
        assert_eq!(queries::list_story_drafts(&conn, &batch).unwrap()[0].work_item_id, 7);
    }

    #[test]
    fn a_snapshot_cannot_name_another_table() {
        let (conn, _) = fixture();
        assert!(take(&conn, "settings", "x").is_err());
        let forged = Snapshot { kind: "doc".into(), id: "x".into(), tables: vec![("story_batches".into(), vec![Row::new()])] };
        put_back(&conn, &forged).unwrap();
    }
}
