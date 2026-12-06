//! `@historia:<título o clave>` and `@arquitectura:<título>` in a chat: the story — what it
//! asks for and how it is accepted — or the architecture document rides the question, so
//! «implementa @historia:ABC-5 según @arquitectura:Citas» needs no search first. The same shape as
//! `@diseño:` (`design::mention`); what was cited is filed as a link by `links::capture`.

use rusqlite::{params, Connection};

/// What follows the `@` — read by `chat_refs::refs::tagged`.
pub const STORY_PREFIXES: [&str; 2] = ["@historia:", "@story:"];
pub const ARCHITECTURE_PREFIXES: [&str; 2] = ["@arquitectura:", "@architecture:"];

/// How much of one story, and of one architecture document, rides the question.
pub const STORY_CHARS: usize = 12_000;
pub const ARCHITECTURE_CHARS: usize = 30_000;

pub struct Story {
    pub id: String,
    pub title: String,
    pub key: String,
    pub status: String,
    pub body: String,
}

fn same(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

fn cut(text: String, limit: usize, tool: &str) -> String {
    if text.chars().count() > limit {
        format!("{}\n[…cortado: {tool} lo lee entero]", text.chars().take(limit).collect::<String>())
    } else {
        text
    }
}

/// A story of the workspace by its id, its board key (`ABC-5`) or its title, in any case. The
/// most recently touched one when two share a title.
pub(crate) fn story(conn: &Connection, workspace_id: &str, handle: &str) -> Option<Story> {
    let handle = handle.trim();
    if handle.is_empty() {
        return None;
    }
    let mut stmt = conn
        .prepare(
            "SELECT d.id, d.title, COALESCE(d.work_item_key, ''), COALESCE(d.status, ''), COALESCE(d.narrative, ''), COALESCE(d.description, ''), COALESCE(d.acceptance_criteria, '')
             FROM story_drafts d JOIN story_batches b ON b.id = d.batch_id WHERE b.workspace_id = ?1 ORDER BY d.updated_at DESC",
        )
        .ok()?;
    let all: Vec<(String, String, String, String, String, String, String)> = stmt
        .query_map(params![workspace_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)))
        .ok()?
        .flatten()
        .collect();
    let hit = all
        .iter()
        .find(|row| row.0 == handle)
        .or_else(|| all.iter().find(|row| !row.2.is_empty() && same(&row.2, handle)))
        .or_else(|| all.iter().find(|row| same(row.1.trim(), handle)))?;
    let (id, title, key, status, narrative, description, criteria) = hit.clone();
    let mut parts: Vec<String> = Vec::new();
    for (heading, text) in [("", narrative), ("", description), ("Criterios de aceptación:", criteria)] {
        let text = text.trim();
        if !text.is_empty() {
            parts.push(if heading.is_empty() { text.to_string() } else { format!("{heading}\n{text}") });
        }
    }
    Some(Story { id, title, key, status, body: parts.join("\n\n") })
}

/// The note for one cited story.
pub fn story_note(conn: &Connection, workspace_id: &str, handle: &str) -> String {
    match story(conn, workspace_id, handle) {
        Some(found) => {
            let mut facts = vec![format!("id {}", found.id)];
            if !found.key.is_empty() {
                facts.push(format!("clave {}", found.key));
            }
            if !found.status.is_empty() {
                facts.push(format!("estado {}", found.status));
            }
            let body = if found.body.is_empty() { "(sin descripción ni criterios)".to_string() } else { cut(found.body, STORY_CHARS, "related") };
            format!("@historia:{handle} → «{}» ({}):\n````\n{body}\n````\nLo que tiene ligado (ticket, rama, diseño) lo da la herramienta related con story:{}.", found.title, facts.join("; "), found.id)
        }
        None => format!("@historia:{handle}: no hay ninguna historia con ese título o clave en este workspace."),
    }
}

/// An architecture document of the workspace by its id or its title: `(id, title, document)`.
pub(crate) fn architecture(conn: &Connection, workspace_id: &str, handle: &str) -> Option<(String, String, String)> {
    let handle = handle.trim();
    if handle.is_empty() {
        return None;
    }
    let mut stmt = conn.prepare("SELECT id, title FROM diagrams WHERE workspace_id = ?1 AND format = 'arch' ORDER BY updated_at DESC").ok()?;
    let all: Vec<(String, String)> = stmt.query_map(params![workspace_id], |row| Ok((row.get(0)?, row.get(1)?))).ok()?.flatten().collect();
    let (id, title) = all.iter().find(|row| row.0 == handle).or_else(|| all.iter().find(|row| same(row.1.trim(), handle)))?.clone();
    let doc: String = conn.query_row("SELECT doc FROM diagrams WHERE id = ?1", params![id], |row| row.get(0)).ok()?;
    Some((id, title, doc))
}

/// The note for one cited architecture document.
pub fn architecture_note(conn: &Connection, workspace_id: &str, handle: &str) -> String {
    match architecture(conn, workspace_id, handle) {
        Some((id, title, doc)) => format!("@arquitectura:{handle} → «{title}» (id {id}):\n````json\n{}\n````", cut(doc, ARCHITECTURE_CHARS, "el documento en Arquitectura")),
        None => format!("@arquitectura:{handle}: no hay ningún documento de arquitectura con ese título en este workspace."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::seeded;

    #[test]
    fn a_cited_story_is_found_by_key_title_or_id_and_brings_what_it_asks() {
        let conn = seeded();
        conn.execute("UPDATE story_drafts SET description = 'Como paciente quiero agendar', acceptance_criteria = '- Elige fecha\n- Recibe confirmación' WHERE id = 's1'", []).unwrap();
        for handle in ["ABC-5", "abc-5", "agendar una cita", "s1"] {
            let note = story_note(&conn, "w1", handle);
            assert!(note.contains("«Agendar una cita»") && note.contains("clave ABC-5") && note.contains("story:s1"), "{handle}: {note}");
            assert!(note.contains("Como paciente quiero agendar") && note.contains("Criterios de aceptación:\n- Elige fecha"), "{note}");
        }
        // Another workspace has no such story, and neither does a title that is only close.
        assert!(story_note(&conn, "w2", "ABC-5").contains("no hay ninguna historia"));
        assert!(story_note(&conn, "w1", "Agendar").contains("no hay ninguna historia"));
        assert!(story(&conn, "w1", "  ").is_none());
    }

    #[test]
    fn a_cited_architecture_document_is_one_of_arquitectura_not_any_diagram() {
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO diagrams (id, workspace_id, title, doc, format, created_at, updated_at) VALUES ('ar1', 'w1', 'Citas', '{\"nodes\":[\"api\",\"db\"]}', 'arch', 't', 't');
             INSERT INTO diagrams (id, workspace_id, title, doc, format, created_at, updated_at) VALUES ('dg9', 'w1', 'Tablas', '<mxfile/>', 'mxgraph', 't', 't');",
        )
        .unwrap();
        let note = architecture_note(&conn, "w1", "citas");
        assert!(note.contains("«Citas» (id ar1)") && note.contains("\"nodes\""), "{note}");
        assert!(architecture_note(&conn, "w1", "Tablas").contains("no hay ningún documento"));
        assert!(architecture_note(&conn, "w2", "Citas").contains("no hay ningún documento"));
        // A long one is cut, and says so.
        conn.execute("UPDATE diagrams SET doc = ?1 WHERE id = 'ar1'", params!["x".repeat(ARCHITECTURE_CHARS + 50)]).unwrap();
        assert!(architecture_note(&conn, "w1", "ar1").contains("[…cortado"));
    }
}
