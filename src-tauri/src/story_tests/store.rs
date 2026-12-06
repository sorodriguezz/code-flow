//! A story's test cases, kept with it: deleting the story takes them along.

use rusqlite::{params, Connection, OptionalExtension};

use super::{kind, status, TestCase};
use crate::db::queries::now;

/// The end of a runner's output kept on a case — where it says what failed.
pub const MAX_OUTPUT: usize = 6_000;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS story_test_cases (
            id                 TEXT PRIMARY KEY,
            story_id           TEXT NOT NULL REFERENCES story_drafts(id) ON DELETE CASCADE,
            seq                INTEGER NOT NULL DEFAULT 0,
            criterion_index    INTEGER NOT NULL DEFAULT 0,
            criterion_text     TEXT NOT NULL DEFAULT '',
            title              TEXT NOT NULL DEFAULT '',
            steps              TEXT NOT NULL DEFAULT '',
            kind               TEXT NOT NULL DEFAULT 'manual',
            status             TEXT NOT NULL DEFAULT 'proposed',
            origin             TEXT NOT NULL DEFAULT 'ai',
            project_id         TEXT NOT NULL DEFAULT '',
            test_path          TEXT NOT NULL DEFAULT '',
            write_requested_at TEXT NOT NULL DEFAULT '',
            result             TEXT NOT NULL DEFAULT '',
            result_by          TEXT NOT NULL DEFAULT '',
            result_note        TEXT NOT NULL DEFAULT '',
            result_output      TEXT NOT NULL DEFAULT '',
            result_command     TEXT NOT NULL DEFAULT '',
            result_branch      TEXT NOT NULL DEFAULT '',
            result_sha         TEXT NOT NULL DEFAULT '',
            result_dirty       INTEGER NOT NULL DEFAULT 0,
            result_at          TEXT NOT NULL DEFAULT '',
            result_run_id      TEXT NOT NULL DEFAULT '',
            defect_uid         TEXT NOT NULL DEFAULT '',
            defect_key         TEXT NOT NULL DEFAULT '',
            defect_url         TEXT NOT NULL DEFAULT '',
            defect_at          TEXT NOT NULL DEFAULT '',
            created_at         TEXT NOT NULL,
            updated_at         TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_story_test_cases_story ON story_test_cases(story_id, seq);",
    )
}

const COLUMNS: &str = "id, story_id, seq, criterion_index, criterion_text, title, steps, kind, status, origin, project_id, test_path, write_requested_at, \
     result, result_by, result_note, result_output, result_command, result_branch, result_sha, result_dirty, result_at, result_run_id, \
     defect_uid, defect_key, defect_url, defect_at, created_at, updated_at";

fn read(row: &rusqlite::Row) -> rusqlite::Result<TestCase> {
    Ok(TestCase {
        id: row.get(0)?,
        story_id: row.get(1)?,
        seq: row.get(2)?,
        criterion_index: row.get(3)?,
        criterion_text: row.get(4)?,
        title: row.get(5)?,
        steps: row.get(6)?,
        kind: row.get(7)?,
        status: row.get(8)?,
        origin: row.get(9)?,
        project_id: row.get(10)?,
        test_path: row.get(11)?,
        write_requested_at: row.get(12)?,
        result: row.get(13)?,
        result_by: row.get(14)?,
        result_note: row.get(15)?,
        result_output: row.get(16)?,
        result_command: row.get(17)?,
        result_branch: row.get(18)?,
        result_sha: row.get(19)?,
        result_dirty: row.get::<_, i64>(20)? != 0,
        result_at: row.get(21)?,
        result_run_id: row.get(22)?,
        defect_uid: row.get(23)?,
        defect_key: row.get(24)?,
        defect_url: row.get(25)?,
        defect_at: row.get(26)?,
        created_at: row.get(27)?,
        updated_at: row.get(28)?,
    })
}

/// A story's cases, in the order of its criteria and then as they were added.
pub fn list(conn: &Connection, story_id: &str) -> rusqlite::Result<Vec<TestCase>> {
    conn.prepare(&format!("SELECT {COLUMNS} FROM story_test_cases WHERE story_id = ?1 ORDER BY criterion_index, seq, created_at"))?.query_map(params![story_id], read)?.collect()
}

/// The cases of every story of a set.
pub fn list_for_batch(conn: &Connection, batch_id: &str) -> rusqlite::Result<Vec<TestCase>> {
    conn.prepare(&format!(
        "SELECT {COLUMNS} FROM story_test_cases WHERE story_id IN (SELECT id FROM story_drafts WHERE batch_id = ?1) ORDER BY story_id, criterion_index, seq, created_at"
    ))?
    .query_map(params![batch_id], read)?
    .collect()
}

/// The workspace a story's cases belong to, by the story's id — or, with `by_batch`, by its set's.
/// `None` when there is no such story: the command then says so itself. What lets a chat's run be
/// held to its own workspace when it reads cases by an id that names none (`app_gateway`).
pub fn workspace_of(conn: &Connection, id: &str, by_batch: bool) -> Option<String> {
    let sql = if by_batch {
        "SELECT workspace_id FROM story_batches WHERE id = ?1"
    } else {
        "SELECT b.workspace_id FROM story_drafts s JOIN story_batches b ON b.id = s.batch_id WHERE s.id = ?1"
    };
    conn.query_row(sql, params![id], |row| row.get(0)).optional().ok().flatten()
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<TestCase>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM story_test_cases WHERE id = ?1"), params![id], read).optional()
}

/// What a case is when it is written: by an engine, or by a person's hand.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewCase {
    pub criterion_index: i64,
    pub criterion_text: String,
    pub title: String,
    pub steps: String,
    pub kind: String,
}

fn insert(conn: &Connection, story_id: &str, case: &NewCase, status: &str, origin: &str) -> rusqlite::Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let at = now();
    let seq: i64 = conn.query_row("SELECT COALESCE(MAX(seq), -1) + 1 FROM story_test_cases WHERE story_id = ?1", params![story_id], |row| row.get(0))?;
    conn.execute(
        "INSERT INTO story_test_cases (id, story_id, seq, criterion_index, criterion_text, title, steps, kind, status, origin, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
        params![id, story_id, seq, case.criterion_index, case.criterion_text.trim(), case.title.trim(), case.steps.trim(), kind::read(&case.kind), status, origin, at],
    )?;
    Ok(id)
}

/// Puts an engine's proposals in place of the ones nobody decided on yet. What a person accepted
/// or wrote stays: a second «Generar casos» must not take reviewed work with it.
pub fn replace_proposed(conn: &Connection, story_id: &str, cases: &[NewCase]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("DELETE FROM story_test_cases WHERE story_id = ?1 AND status = ?2", params![story_id, status::PROPOSED])?;
    for case in cases {
        insert(&tx, story_id, case, status::PROPOSED, "ai")?;
    }
    tx.commit()
}

/// A case a person wrote: theirs from the start, so it is not left waiting for their own yes.
pub fn add(conn: &Connection, story_id: &str, case: &NewCase) -> rusqlite::Result<TestCase> {
    let id = insert(conn, story_id, case, status::ACCEPTED, "person")?;
    get(conn, &id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// Rewrites a case. Changing what it does (its steps, its kind) or the criterion it proves lets
/// go of how it last ended: that was said about another case. A title is only a name.
pub fn update(conn: &Connection, id: &str, edit: &NewCase) -> rusqlite::Result<Option<TestCase>> {
    let Some(before) = get(conn, id)? else { return Ok(None) };
    let kind = kind::read(&edit.kind);
    let changed = before.steps != edit.steps.trim() || before.kind != kind || before.criterion_index != edit.criterion_index;
    conn.execute(
        "UPDATE story_test_cases SET criterion_index = ?2, criterion_text = ?3, title = ?4, steps = ?5, kind = ?6, updated_at = ?7 WHERE id = ?1",
        params![id, edit.criterion_index, edit.criterion_text.trim(), edit.title.trim(), edit.steps.trim(), kind, now()],
    )?;
    if changed {
        clear_result(conn, id)?;
    }
    // A case that became manual has no test file to run.
    if !kind::automated(kind) {
        conn.execute("UPDATE story_test_cases SET test_path = '', write_requested_at = '' WHERE id = ?1", params![id])?;
    }
    get(conn, id)
}

fn clear_result(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE story_test_cases SET result = '', result_by = '', result_note = '', result_output = '', result_command = '', result_branch = '', result_sha = '',
             result_dirty = 0, result_at = '', result_run_id = '' WHERE id = ?1",
        params![id],
    )?;
    Ok(())
}

pub fn set_status(conn: &Connection, id: &str, status: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE story_test_cases SET status = ?2, updated_at = ?3 WHERE id = ?1", params![id, status, now()])?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM story_test_cases WHERE id = ?1", params![id])?;
    Ok(())
}

/// Notes that the case was handed to a repository's chat to be written as a test there.
pub fn set_write_requested(conn: &Connection, id: &str, project_id: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE story_test_cases SET project_id = ?2, write_requested_at = ?3, updated_at = ?3 WHERE id = ?1", params![id, project_id, now()])?;
    Ok(())
}

/// Records the test file of a case. Another file is another test: how the old one ended goes.
pub fn set_test(conn: &Connection, id: &str, project_id: &str, test_path: &str) -> rusqlite::Result<()> {
    let Some(before) = get(conn, id)? else { return Ok(()) };
    let path = test_path.trim().replace('\\', "/");
    conn.execute("UPDATE story_test_cases SET project_id = ?2, test_path = ?3, updated_at = ?4 WHERE id = ?1", params![id, project_id, path, now()])?;
    if before.test_path != path || before.project_id != project_id {
        clear_result(conn, id)?;
    }
    Ok(())
}

/// How a case ended, as it is about to be kept.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct NewResult {
    pub result: String,
    pub by: String,
    pub note: String,
    pub output: String,
    pub command: String,
    pub branch: String,
    pub sha: String,
    pub dirty: bool,
    pub run_id: String,
}

/// The end of `text`, cut to [`MAX_OUTPUT`] characters.
pub fn output_tail(text: &str) -> String {
    let count = text.chars().count();
    if count <= MAX_OUTPUT {
        return text.trim().to_string();
    }
    let cut: String = text.chars().skip(count - MAX_OUTPUT).collect();
    format!("…{}", cut.trim())
}

/// Keeps how a case ended. What a runner printed and what a person wrote go through the secret
/// scanner: a test that prints a token would otherwise leave it here, where a model may read it.
pub fn set_result(conn: &Connection, id: &str, result: &NewResult) -> rusqlite::Result<()> {
    let clean = |text: &str| crate::secret_scan::redact(text).0;
    let at = now();
    conn.execute(
        "UPDATE story_test_cases SET result = ?2, result_by = ?3, result_note = ?4, result_output = ?5, result_command = ?6, result_branch = ?7, result_sha = ?8,
             result_dirty = ?9, result_at = ?10, result_run_id = ?11, updated_at = ?10 WHERE id = ?1",
        params![id, result.result, result.by, clean(result.note.trim()), clean(&output_tail(&result.output)), result.command, result.branch, result.sha, result.dirty as i64, at, result.run_id],
    )?;
    Ok(())
}

pub fn set_defect(conn: &Connection, id: &str, uid: &str, key: &str, url: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE story_test_cases SET defect_uid = ?2, defect_key = ?3, defect_url = ?4, defect_at = ?5, updated_at = ?5 WHERE id = ?1", params![id, uid, key, url, now()])?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;

    /// A workspace, a repository, a set and one story with three criteria.
    pub fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            r#"PRAGMA foreign_keys = ON;
               INSERT OR IGNORE INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x');
               INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'tienda-web', '/tmp/story-tests-web', 'x');
               INSERT INTO story_batches (id, workspace_id, title, verify_project_ids, created_at, updated_at) VALUES ('sb1', 'w1', 'Pedidos', '["p1"]', 'x', 'x');
               INSERT INTO story_drafts (id, batch_id, title, narrative, acceptance_criteria, created_at, updated_at)
                   VALUES ('s1', 'sb1', 'Ver mis pedidos', 'Como cliente quiero ver mis pedidos para saber cuándo llegan',
                           '["Dado un cliente con pedidos\nCuando abre «Mis pedidos»\nEntonces ve la lista ordenada por fecha","Dado un cliente sin pedidos\nCuando abre «Mis pedidos»\nEntonces ve un mensaje vacío","Dado un pedido enviado\nCuando abre su detalle\nEntonces ve el número de seguimiento"]', 'x', 'x');"#,
        )
        .unwrap();
        conn
    }

    pub fn case(index: i64, text: &str, title: &str, kind: &str) -> NewCase {
        NewCase { criterion_index: index, criterion_text: text.into(), title: title.into(), steps: "Dado…\nCuando…\nEntonces…".into(), kind: kind.into() }
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{case, db};
    use super::*;
    use crate::story_tests::{by, outcome};

    #[test]
    fn a_second_proposal_replaces_only_what_nobody_decided_on() {
        let conn = db();
        replace_proposed(&conn, "s1", &[case(0, "c1", "Lista ordenada", "e2e"), case(1, "c2", "Mensaje vacío", "unit")]).unwrap();
        let first = list(&conn, "s1").unwrap();
        assert_eq!(first.iter().map(|c| (c.status.as_str(), c.origin.as_str())).collect::<Vec<_>>(), [("proposed", "ai"), ("proposed", "ai")]);
        set_status(&conn, &first[0].id, status::ACCEPTED).unwrap();
        let mine = add(&conn, "s1", &case(2, "c3", "Número de seguimiento", "Manual")).unwrap();
        assert_eq!((mine.status.as_str(), mine.origin.as_str(), mine.kind.as_str()), ("accepted", "person", "manual"));

        replace_proposed(&conn, "s1", &[case(1, "c2", "Sin pedidos", "integration")]).unwrap();
        let titles: Vec<String> = list(&conn, "s1").unwrap().into_iter().map(|c| c.title).collect();
        assert_eq!(titles, ["Lista ordenada", "Sin pedidos", "Número de seguimiento"]);
    }

    #[test]
    fn a_result_goes_when_the_case_stops_being_the_one_that_ran() {
        let conn = db();
        let made = add(&conn, "s1", &case(0, "c1", "Lista ordenada", "e2e")).unwrap();
        set_test(&conn, &made.id, "p1", "e2e\\pedidos.spec.ts").unwrap();
        let passed = NewResult { result: outcome::PASSED.into(), by: by::RUNNER.into(), sha: "abc1234".into(), branch: "main".into(), command: "npx playwright test".into(), ..Default::default() };
        set_result(&conn, &made.id, &passed).unwrap();
        let ran = get(&conn, &made.id).unwrap().unwrap();
        assert_eq!((ran.test_path.as_str(), ran.result.as_str(), ran.result_sha.as_str()), ("e2e/pedidos.spec.ts", "passed", "abc1234"));

        // A new name is the same case.
        let renamed = update(&conn, &made.id, &NewCase { title: "La lista sale ordenada".into(), ..case(0, "c1", "", "e2e") }).unwrap().unwrap();
        assert_eq!(renamed.result, "passed");
        // The same file recorded again keeps its result; another file does not.
        set_test(&conn, &made.id, "p1", "e2e/pedidos.spec.ts").unwrap();
        assert_eq!(get(&conn, &made.id).unwrap().unwrap().result, "passed");
        set_test(&conn, &made.id, "p1", "e2e/otro.spec.ts").unwrap();
        assert_eq!(get(&conn, &made.id).unwrap().unwrap().result, "");

        set_result(&conn, &made.id, &passed).unwrap();
        // Other steps are another case; and a manual one has no file.
        let rewritten = update(&conn, &made.id, &NewCase { steps: "1. Abrir\n2. Mirar".into(), ..case(0, "c1", "x", "manual") }).unwrap().unwrap();
        assert_eq!((rewritten.result.as_str(), rewritten.test_path.as_str(), rewritten.kind.as_str()), ("", "", "manual"));
    }

    #[test]
    fn what_a_runner_printed_is_kept_from_its_end_and_without_secrets() {
        let conn = db();
        let made = add(&conn, "s1", &case(0, "c1", "Lista ordenada", "unit")).unwrap();
        let token = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
        let output = format!("{}\nAssertionError: expected 2 to be 3 (auth {token})", "x".repeat(MAX_OUTPUT + 50));
        set_result(&conn, &made.id, &NewResult { result: outcome::FAILED.into(), by: by::RUNNER.into(), output, note: format!("clave {token}"), ..Default::default() }).unwrap();
        let kept = get(&conn, &made.id).unwrap().unwrap();
        assert!(kept.result_output.starts_with('…') && kept.result_output.contains("AssertionError"));
        assert!(!kept.result_output.contains(&token) && !kept.result_note.contains(&token));
        assert!(kept.result_output.chars().count() <= MAX_OUTPUT + 1);
    }

    #[test]
    fn a_story_and_its_set_name_their_workspace() {
        let conn = db();
        assert_eq!(workspace_of(&conn, "s1", false).as_deref(), Some("w1"));
        assert_eq!(workspace_of(&conn, "sb1", true).as_deref(), Some("w1"));
        assert_eq!(workspace_of(&conn, "sb1", false), None);
        assert_eq!(workspace_of(&conn, "nope", true), None);
    }

    #[test]
    fn the_cases_go_with_their_story() {
        let conn = db();
        add(&conn, "s1", &case(0, "c1", "Lista ordenada", "unit")).unwrap();
        assert_eq!(list_for_batch(&conn, "sb1").unwrap().len(), 1);
        crate::db::queries::delete_story_draft(&conn, "s1").unwrap();
        assert!(list(&conn, "s1").unwrap().is_empty());
        migrate(&conn).unwrap();
    }
}
