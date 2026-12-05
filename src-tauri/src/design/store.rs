//! Designs and the proposals waiting for review, in CodeFlow's database. A design attached to a
//! repository is also a file there (`origin_path`, relative to the repository's root): saving
//! writes the file, and opening reads it back when someone changed it (a pull, an agent, a person).

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::doc::{DesignDoc, Op, Outcome};
use crate::db::queries::now;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS design_docs (
            id                TEXT PRIMARY KEY,
            workspace_id      TEXT NOT NULL,
            name              TEXT NOT NULL,
            body              TEXT NOT NULL,
            origin_project_id TEXT,
            origin_path       TEXT,
            created_at        TEXT NOT NULL,
            updated_at        TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS design_docs_ws ON design_docs(workspace_id);
        CREATE TABLE IF NOT EXISTS design_proposals (
            id          TEXT PRIMARY KEY,
            doc_id      TEXT NOT NULL,
            origin      TEXT NOT NULL,
            prompt      TEXT NOT NULL DEFAULT '',
            summary     TEXT NOT NULL DEFAULT '',
            ops         TEXT NOT NULL,
            status      TEXT NOT NULL,
            created_at  TEXT NOT NULL,
            decided_at  TEXT
        );
        CREATE INDEX IF NOT EXISTS design_proposals_doc ON design_proposals(doc_id, status);
        "#,
    )
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignRow {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub doc: DesignDoc,
    pub origin_project_id: Option<String>,
    pub origin_path: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// A design without its body, for lists.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSummary {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub screens: usize,
    pub components: usize,
    pub pending: usize,
    pub origin_project_id: Option<String>,
    pub origin_path: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    pub id: String,
    pub doc_id: String,
    /// `ai` (the app's panel), `chat` (a repository or workspace chat) or `agent`.
    pub origin: String,
    pub prompt: String,
    pub summary: String,
    pub ops: Vec<Op>,
    /// pending, accepted, partial or rejected.
    pub status: String,
    pub created_at: String,
}

fn row_to_design(r: &rusqlite::Row) -> rusqlite::Result<(DesignRow, String)> {
    let body: String = r.get(3)?;
    let doc = serde_json::from_str(&body).unwrap_or_default();
    Ok((
        DesignRow {
            id: r.get(0)?,
            workspace_id: r.get(1)?,
            name: r.get(2)?,
            doc,
            origin_project_id: r.get(4)?,
            origin_path: r.get(5)?,
            created_at: r.get(6)?,
            updated_at: r.get(7)?,
        },
        body,
    ))
}

const COLS: &str = "id, workspace_id, name, body, origin_project_id, origin_path, created_at, updated_at";

pub fn list(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<DesignSummary>> {
    let mut st = conn.prepare(&format!("SELECT {COLS} FROM design_docs WHERE workspace_id = ?1 ORDER BY updated_at DESC"))?;
    let rows = st.query_map([workspace_id], row_to_design)?.collect::<rusqlite::Result<Vec<_>>>()?;
    rows.into_iter()
        .map(|(d, _)| {
            let pending = conn.query_row(
                "SELECT COUNT(*) FROM design_proposals WHERE doc_id = ?1 AND status = 'pending'",
                [&d.id],
                |r| r.get::<_, i64>(0),
            )? as usize;
            Ok(DesignSummary {
                screens: d.doc.screens().count(),
                components: d.doc.components.len(),
                pending,
                id: d.id,
                workspace_id: d.workspace_id,
                name: d.name,
                origin_project_id: d.origin_project_id,
                origin_path: d.origin_path,
                updated_at: d.updated_at,
            })
        })
        .collect()
}

/// The stored row, without looking at the repository's file.
pub fn get_stored(conn: &Connection, id: &str) -> rusqlite::Result<Option<DesignRow>> {
    conn.query_row(&format!("SELECT {COLS} FROM design_docs WHERE id = ?1"), [id], row_to_design)
        .optional()
        .map(|r| r.map(|(d, _)| d))
}

/// The design. When it is attached to a repository whose file changed and still parses, the file
/// wins and the database follows it.
pub fn get(conn: &Connection, id: &str) -> Result<Option<DesignRow>, String> {
    let found = conn
        .query_row(&format!("SELECT {COLS} FROM design_docs WHERE id = ?1"), [id], row_to_design)
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((mut row, body)) = found else { return Ok(None) };
    if let Some(path) = linked_file(conn, &row) {
        if let Ok(text) = std::fs::read_to_string(&path) {
            if text.trim() != body.trim() {
                if let Ok(doc) = serde_json::from_str::<DesignDoc>(&text) {
                    if doc.validate().is_ok() {
                        row.doc = doc;
                        conn.execute("UPDATE design_docs SET body = ?2, updated_at = ?3 WHERE id = ?1", params![id, text, now()])
                            .map_err(|e| e.to_string())?;
                    }
                }
            }
        }
    }
    Ok(Some(row))
}

pub fn create(conn: &Connection, workspace_id: &str, name: &str, doc: &DesignDoc) -> Result<DesignRow, String> {
    doc.validate()?;
    let id = uuid::Uuid::new_v4().to_string();
    let at = now();
    let body = to_text(doc)?;
    conn.execute(
        "INSERT INTO design_docs (id, workspace_id, name, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
        params![id, workspace_id, name.trim(), body, at],
    )
    .map_err(|e| e.to_string())?;
    get_stored(conn, &id).map_err(|e| e.to_string())?.ok_or_else(|| "No se pudo crear el diseño".into())
}

/// Saves the whole document (an undo, an import) and its attached file.
pub fn save(conn: &Connection, id: &str, doc: &DesignDoc) -> Result<DesignRow, String> {
    doc.validate()?;
    let body = to_text(doc)?;
    let n = conn
        .execute("UPDATE design_docs SET body = ?2, updated_at = ?3 WHERE id = ?1", params![id, body, now()])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("El diseño ya no existe".into());
    }
    let row = get_stored(conn, id).map_err(|e| e.to_string())?.expect("updated above");
    write_linked(conn, &row, &body)?;
    Ok(row)
}

/// Applies a batch and saves what applied.
pub fn apply(conn: &Connection, id: &str, ops: &[Op]) -> Result<(DesignRow, Vec<Outcome>), String> {
    let row = get(conn, id)?.ok_or("El diseño ya no existe")?;
    let mut doc = row.doc;
    let outcomes = doc.apply(ops);
    if outcomes.iter().any(|o| o.ok) {
        let row = save(conn, id, &doc)?;
        return Ok((row, outcomes));
    }
    Ok((get_stored(conn, id).map_err(|e| e.to_string())?.expect("read above"), outcomes))
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> Result<(), String> {
    conn.execute("UPDATE design_docs SET name = ?2, updated_at = ?3 WHERE id = ?1", params![id, name.trim(), now()])
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM design_proposals WHERE doc_id = ?1", [id]).map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM design_docs WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

/// Attaches a design to a repository: from now on it is also `path` in it. An existing file there
/// that is not this design is not overwritten.
pub fn link(conn: &Connection, id: &str, project_id: &str, path: &str) -> Result<DesignRow, String> {
    let rel = clean_relative(path)?;
    let root = project_root(conn, project_id)?;
    let target = root.join(&rel);
    let row = get_stored(conn, id).map_err(|e| e.to_string())?.ok_or("El diseño ya no existe")?;
    let body = to_text(&row.doc)?;
    if collides(&target, &body, row.origin_path.as_deref() == Some(rel.as_str())) {
        return Err(format!("Ya existe {rel} en el repositorio; elige otro nombre"));
    }
    conn.execute(
        "UPDATE design_docs SET origin_project_id = ?2, origin_path = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, project_id, rel, now()],
    )
    .map_err(|e| e.to_string())?;
    let row = get_stored(conn, id).map_err(|e| e.to_string())?.expect("updated above");
    write_linked(conn, &row, &body)?;
    Ok(row)
}

/// Whether writing the design at `target` would overwrite someone else's file: one is there, it is
/// not this design's own (`own`: the design is already attached to that path), and it says
/// something else.
fn collides(target: &Path, body: &str, own: bool) -> bool {
    !own && std::fs::read_to_string(target).is_ok_and(|existing| existing.trim() != body.trim())
}

/// What attaching the design to `path` in the repository would do, checked before the person
/// presses the button: the path as it would be used, and whether it would be refused
/// because another file is already there ([`link`] refuses the same case).
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachCheck {
    pub path: String,
    /// A file is there and attaching would be refused.
    pub taken: bool,
    /// The design is already attached here: attaching again only rewrites it.
    pub same: bool,
}

pub fn attach_check(conn: &Connection, id: &str, project_id: &str, path: &str) -> Result<AttachCheck, String> {
    let row = get_stored(conn, id).map_err(|e| e.to_string())?.ok_or("El diseño ya no existe")?;
    let path = if path.trim().is_empty() { default_path(&row.name) } else { path.to_string() };
    let rel = clean_relative(&path)?;
    let root = project_root(conn, project_id)?;
    let same = row.origin_path.as_deref() == Some(rel.as_str());
    let taken = collides(&root.join(&rel), &to_text(&row.doc)?, same);
    Ok(AttachCheck { path: rel, taken, same })
}

/// Detaches it; the file stays in the repository.
pub fn unlink(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE design_docs SET origin_project_id = NULL, origin_path = NULL, updated_at = ?2 WHERE id = ?1",
        params![id, now()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn add_proposal(conn: &Connection, doc_id: &str, origin: &str, prompt: &str, summary: &str, ops: &[Op]) -> Result<Proposal, String> {
    if ops.is_empty() {
        return Err("La propuesta no trae cambios".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let text = serde_json::to_string(ops).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO design_proposals (id, doc_id, origin, prompt, summary, ops, status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'pending', ?7)",
        params![id, doc_id, origin, prompt, summary, text, now()],
    )
    .map_err(|e| e.to_string())?;
    proposal(conn, &id)?.ok_or_else(|| "No se pudo guardar la propuesta".into())
}

/// Adds operations to a pending proposal and a note to its summary: the fixes the visual review
/// made to it before anyone decided. Still one proposal, accepted or not as a whole or in part.
/// A review that ends after the person decided (user, 2026-12-04: accepted while it was still
/// looking): its fixes for an accepted proposal come as a proposal of their own, reviewed like any
/// other; for a rejected one, or with nothing to fix, nothing changes. Never an error.
pub fn amend_proposal(conn: &Connection, id: &str, ops: &[Op], note: &str) -> Result<Proposal, String> {
    let p = proposal(conn, id)?.ok_or("La propuesta ya no existe")?;
    if p.status != "pending" {
        if ops.is_empty() || p.status == "rejected" {
            return Ok(p);
        }
        return add_proposal(conn, &p.doc_id, "review", &p.prompt, note.trim(), ops);
    }
    let mut all = p.ops.clone();
    all.extend(ops.iter().cloned());
    let summary = if note.trim().is_empty() { p.summary.clone() } else { format!("{}\n\n{}", p.summary.trim_end(), note.trim()) };
    let text = serde_json::to_string(&all).map_err(|e| e.to_string())?;
    conn.execute("UPDATE design_proposals SET ops = ?2, summary = ?3 WHERE id = ?1", params![id, text, summary]).map_err(|e| e.to_string())?;
    proposal(conn, id)?.ok_or_else(|| "La propuesta ya no existe".into())
}

fn row_to_proposal(r: &rusqlite::Row) -> rusqlite::Result<Proposal> {
    let ops: String = r.get(5)?;
    Ok(Proposal {
        id: r.get(0)?,
        doc_id: r.get(1)?,
        origin: r.get(2)?,
        prompt: r.get(3)?,
        summary: r.get(4)?,
        ops: serde_json::from_str(&ops).unwrap_or_default(),
        status: r.get(6)?,
        created_at: r.get(7)?,
    })
}

const PCOLS: &str = "id, doc_id, origin, prompt, summary, ops, status, created_at";

pub fn proposal(conn: &Connection, id: &str) -> Result<Option<Proposal>, String> {
    conn.query_row(&format!("SELECT {PCOLS} FROM design_proposals WHERE id = ?1"), [id], row_to_proposal)
        .optional()
        .map_err(|e| e.to_string())
}

/// The pending proposals of a design, newest first, then the last few decided.
pub fn proposals(conn: &Connection, doc_id: &str) -> Result<Vec<Proposal>, String> {
    let mut st = conn
        .prepare(&format!(
            "SELECT {PCOLS} FROM design_proposals WHERE doc_id = ?1 ORDER BY (status = 'pending') DESC, created_at DESC LIMIT 30"
        ))
        .map_err(|e| e.to_string())?;
    let rows = st.query_map([doc_id], row_to_proposal).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// Accepts the operations of a proposal a person chose (`None`: all) or rejects it (`Some([])`).
pub fn decide(conn: &Connection, id: &str, accept: Option<Vec<usize>>) -> Result<(Option<DesignRow>, Vec<Outcome>), String> {
    let p = proposal(conn, id)?.ok_or("La propuesta ya no existe")?;
    if p.status != "pending" {
        return Err("Esa propuesta ya se decidió".into());
    }
    let chosen: Vec<Op> = match &accept {
        None => p.ops.clone(),
        Some(idx) => idx.iter().filter_map(|i| p.ops.get(*i).cloned()).collect(),
    };
    let status = match &accept {
        Some(idx) if idx.is_empty() => "rejected",
        Some(idx) if idx.len() < p.ops.len() => "partial",
        _ => "accepted",
    };
    let (row, outcomes) = if chosen.is_empty() { (None, Vec::new()) } else {
        let (row, outcomes) = apply(conn, &p.doc_id, &chosen)?;
        (Some(row), outcomes)
    };
    conn.execute("UPDATE design_proposals SET status = ?2, decided_at = ?3 WHERE id = ?1", params![id, status, now()])
        .map_err(|e| e.to_string())?;
    Ok((row, outcomes))
}

/// The document as it would be with the chosen operations of a proposal, for the before/after view.
pub fn preview(conn: &Connection, id: &str, accept: Option<Vec<usize>>) -> Result<(DesignDoc, Vec<Outcome>), String> {
    let p = proposal(conn, id)?.ok_or("La propuesta ya no existe")?;
    let mut doc = get(conn, &p.doc_id)?.ok_or("El diseño ya no existe")?.doc;
    let chosen: Vec<Op> = match accept {
        None => p.ops,
        Some(idx) => idx.iter().filter_map(|i| p.ops.get(*i).cloned()).collect(),
    };
    let outcomes = doc.apply(&chosen);
    Ok((doc, outcomes))
}

pub fn to_text(doc: &DesignDoc) -> Result<String, String> {
    serde_json::to_string_pretty(doc).map(|t| t + "\n").map_err(|e| e.to_string())
}

fn project_root(conn: &Connection, project_id: &str) -> Result<PathBuf, String> {
    conn.query_row("SELECT local_path FROM projects WHERE id = ?1", [project_id], |r| r.get::<_, String>(0))
        .optional()
        .map_err(|e| e.to_string())?
        .map(PathBuf::from)
        .ok_or_else(|| "El repositorio ya no existe".into())
}

fn linked_file(conn: &Connection, row: &DesignRow) -> Option<PathBuf> {
    let (Some(project), Some(path)) = (&row.origin_project_id, &row.origin_path) else { return None };
    project_root(conn, project).ok().map(|root| root.join(path))
}

fn write_linked(conn: &Connection, row: &DesignRow, body: &str) -> Result<(), String> {
    let Some(path) = linked_file(conn, row) else { return Ok(()) };
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, body).map_err(|e| format!("No se pudo escribir {}: {e}", path.display()))
}

/// A path inside the repository: relative, no `..`.
pub fn clean_relative(path: &str) -> Result<String, String> {
    let p = Path::new(path.trim());
    if path.trim().is_empty() || p.is_absolute() || p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("La ruta tiene que ser relativa al repositorio y sin «..»".into());
    }
    Ok(p.to_string_lossy().replace('\\', "/"))
}

/// Where a design goes in a repository by default: `design/<slug>.cfdesign.json`.
pub fn default_path(name: &str) -> String {
    let slug: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    format!("design/{}.cfdesign.json", if slug.is_empty() { "diseno".into() } else { slug })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conn() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE projects (id TEXT PRIMARY KEY, local_path TEXT NOT NULL);").unwrap();
        migrate(&c).unwrap();
        c
    }

    /// A review that ends after the decision: its fixes become a proposal of their own when the
    /// proposal was accepted, and are dropped when it was rejected — never an error.
    #[test]
    fn a_review_that_ends_after_the_decision_does_not_fail() {
        let c = conn();
        let d = create(&c, "ws", "App", &DesignDoc::starter("Inicio")).unwrap();
        let root = d.doc.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([{ "op": "add_node", "parent": root, "node": { "id": "a", "type": "text", "props": { "text": "A" } } }])).unwrap();
        let fix: Vec<Op> = serde_json::from_value(json!([{ "op": "update_node", "id": "a", "style": { "fontWeight": 600 } }])).unwrap();

        let accepted = add_proposal(&c, &d.id, "ai", "un texto", "Listo", &ops).unwrap();
        decide(&c, &accepted.id, None).unwrap();
        let after = amend_proposal(&c, &accepted.id, &fix, "Revisión visual").unwrap();
        assert_ne!(after.id, accepted.id, "a proposal of its own");
        assert_eq!((after.status.as_str(), after.origin.as_str(), after.ops.len()), ("pending", "review", 1));
        assert_eq!(proposal(&c, &accepted.id).unwrap().unwrap().ops.len(), 1, "the decided one is left as it was");

        let rejected = add_proposal(&c, &d.id, "ai", "otro", "Listo", &ops).unwrap();
        decide(&c, &rejected.id, Some(vec![])).unwrap();
        assert_eq!(amend_proposal(&c, &rejected.id, &fix, "Revisión visual").unwrap().id, rejected.id);
        assert_eq!(proposals(&c, &d.id).unwrap().iter().filter(|p| p.status == "pending").count(), 1);
    }

    #[test]
    fn a_proposal_is_previewed_then_partly_accepted() {
        let c = conn();
        let d = create(&c, "ws", "App", &DesignDoc::starter("Inicio")).unwrap();
        let root = d.doc.pages[0].screens[0].root.id.clone();
        let ops: Vec<Op> = serde_json::from_value(json!([
            { "op": "add_node", "parent": root, "node": { "id": "a", "type": "text", "props": { "text": "A" } } },
            { "op": "add_node", "parent": root, "node": { "id": "b", "type": "text", "props": { "text": "B" } } },
        ]))
        .unwrap();
        let p = add_proposal(&c, &d.id, "chat", "dos textos", "", &ops).unwrap();
        assert_eq!(list(&c, "ws").unwrap()[0].pending, 1);
        let (preview_doc, _) = preview(&c, &p.id, None).unwrap();
        assert!(preview_doc.find("a").is_some() && preview_doc.find("b").is_some());
        assert!(get(&c, &d.id).unwrap().unwrap().doc.find("a").is_none(), "a preview changes nothing");

        let (row, outcomes) = decide(&c, &p.id, Some(vec![1])).unwrap();
        assert!(outcomes[0].ok);
        let doc = row.unwrap().doc;
        assert!(doc.find("a").is_none() && doc.find("b").is_some());
        assert_eq!(proposal(&c, &p.id).unwrap().unwrap().status, "partial");
        assert!(decide(&c, &p.id, None).is_err(), "decided once");
    }

    #[test]
    fn a_linked_design_is_a_file_in_the_repository_and_follows_it() {
        let c = conn();
        let dir = std::env::temp_dir().join(format!("cfdesign-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        c.execute("INSERT INTO projects VALUES ('p', ?1)", [dir.to_string_lossy()]).unwrap();
        let d = create(&c, "ws", "Mi App", &DesignDoc::starter("Inicio")).unwrap();
        assert_eq!(default_path("Mi App!"), "design/mi-app.cfdesign.json");
        assert!(link(&c, &d.id, "p", "../fuera.json").is_err());
        link(&c, &d.id, "p", &default_path("Mi App")).unwrap();
        let file = dir.join("design/mi-app.cfdesign.json");
        assert!(file.exists());

        // Someone edits the file: opening the design reads it.
        let mut doc: DesignDoc = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        doc.pages[0].screens[0].name = "Editada".into();
        std::fs::write(&file, to_text(&doc).unwrap()).unwrap();
        assert_eq!(get(&c, &d.id).unwrap().unwrap().doc.pages[0].screens[0].name, "Editada");

        // A broken file is ignored, not loaded.
        std::fs::write(&file, "{ roto").unwrap();
        assert_eq!(get(&c, &d.id).unwrap().unwrap().doc.pages[0].screens[0].name, "Editada");

        unlink(&c, &d.id).unwrap();
        assert!(file.exists(), "unlinking leaves the file");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn attaching_is_checked_before_it_is_done() {
        let c = conn();
        let dir = std::env::temp_dir().join(format!("cfdesign-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("design")).unwrap();
        c.execute("INSERT INTO projects VALUES ('p', ?1)", [dir.to_string_lossy()]).unwrap();
        let d = create(&c, "ws", "Mi App", &DesignDoc::starter("Inicio")).unwrap();
        std::fs::write(dir.join("design/otro.cfdesign.json"), "{}").unwrap();

        let free = attach_check(&c, &d.id, "p", "").unwrap();
        assert_eq!(free.path, "design/mi-app.cfdesign.json");
        assert!(!free.taken && !free.same);
        assert!(attach_check(&c, &d.id, "p", "design/otro.cfdesign.json").unwrap().taken, "someone else's file");
        assert!(attach_check(&c, &d.id, "p", "../fuera.json").is_err());

        link(&c, &d.id, "p", "design/mi-app.cfdesign.json").unwrap();
        let again = attach_check(&c, &d.id, "p", "design/mi-app.cfdesign.json").unwrap();
        assert!(again.same && !again.taken, "its own file is not in the way");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
