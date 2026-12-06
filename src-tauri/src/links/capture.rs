//! The links the app writes down on its own, from what happens in a chat: what a turn cited
//! (`[[a note]]`, `@diseño:`, `@chat:`, `@artefacto:`) and what it made (a design, or a proposal on
//! one). Facts, not guesses — nothing here decides that a design «derives from» a story; a person
//! links those, and the thread joins the facts.
//!
//! Recorded where a turn is filed, so a turn that failed leaves nothing. Each is `auto`: it can be
//! dismissed from the panel, and a dismissed one is not written again (`store::add`).

use rusqlite::{params, Connection, OptionalExtension};

use super::refs::{EntityRef, Kind};
use super::store;
use crate::chat_refs::artifacts::Origin;

/// Lower case, with the accents a Spanish title carries dropped — how `[[Título]]` is matched to a
/// note (`ai::note_mention_note`).
fn fold(text: &str) -> String {
    text.trim()
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' | 'à' | 'ä' => 'a',
            'é' | 'è' | 'ë' => 'e',
            'í' | 'ì' | 'ï' => 'i',
            'ó' | 'ò' | 'ö' => 'o',
            'ú' | 'ù' | 'ü' => 'u',
            other => other,
        })
        .collect()
}

/// The chat a conversation is, as a reference. An agent task's conversation is the task: nobody
/// opens it as a chat, and what the agent cited belongs with its work.
pub fn chat_of(conn: &Connection, surface: &str, conversation_id: &str, project_id: Option<&str>) -> Option<EntityRef> {
    if conversation_id.is_empty() {
        return None;
    }
    if conversation_id.starts_with(crate::db::queries::AGENT_CONVERSATION_PREFIX) {
        let task: Option<String> = conn.query_row("SELECT id FROM agent_tasks WHERE conversation_id = ?1", params![conversation_id], |r| r.get(0)).optional().ok().flatten();
        return task.map(|id| EntityRef::new(Kind::Task, id));
    }
    match surface {
        "panel" => project_id.filter(|p| !p.is_empty()).map(|project| EntityRef::panel_chat(project, conversation_id)),
        "ws" | "chat" => Some(EntityRef::conversation(surface, conversation_id)),
        _ => None,
    }
}

/// [`chat_of`] when only the conversation is known — a tool called mid-turn: a row of the
/// workspace chats says which surface it is, and anything else is a repository's chat.
pub fn chat_of_conversation(conn: &Connection, conversation_id: &str, project_id: Option<&str>) -> Option<EntityRef> {
    let scoped: Option<bool> =
        conn.query_row("SELECT workspace_scope FROM chat_conversations WHERE id = ?1", params![conversation_id], |r| r.get(0)).optional().ok().flatten();
    match scoped {
        Some(true) => chat_of(conn, "ws", conversation_id, None),
        Some(false) => chat_of(conn, "chat", conversation_id, None),
        None => chat_of(conn, "panel", conversation_id, project_id),
    }
}

/// What `asked` cites, as references: the notes, chats, artifacts and designs its mentions name in
/// `workspace_id`. A mention that names nothing is nothing.
pub fn cited(conn: &Connection, workspace_id: &str, asked: &str) -> Vec<EntityRef> {
    let mut out: Vec<EntityRef> = Vec::new();
    let titles = crate::ai::note_mentions(asked);
    if !titles.is_empty() {
        let notes: Vec<(String, String)> = conn
            .prepare(
                "SELECT id, title FROM notes WHERE deleted_at = '' AND (workspace_id = ?1 OR scope = 'global' OR
                 (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1)))",
            )
            .and_then(|mut stmt| stmt.query_map(params![workspace_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect())
            .unwrap_or_default();
        for title in titles {
            let wanted = fold(&title);
            if let Some((id, _)) = notes.iter().find(|(_, t)| fold(t) == wanted) {
                out.push(EntityRef::new(Kind::Note, id.clone()));
            }
        }
    }
    for handle in crate::chat_refs::refs::chat_mentions(asked) {
        if let Ok(chat) = crate::chat_refs::refs::resolve(conn, workspace_id, &handle) {
            out.extend(chat_of(conn, &chat.surface, &chat.id, chat.project_id.as_deref()));
        }
    }
    for handle in crate::chat_refs::refs::artifact_mentions(asked) {
        if let Ok(Some(artifact)) = crate::chat_refs::artifacts::get(conn, workspace_id, &handle, None) {
            out.push(EntityRef::artifact(workspace_id, &artifact.summary.name));
        }
    }
    for handle in crate::chat_refs::refs::design_mentions(asked) {
        if let Ok(Some(design)) = crate::design::mention::find(conn, workspace_id, &handle) {
            out.push(EntityRef::new(Kind::Design, design.id));
        }
    }
    for handle in crate::chat_refs::refs::story_mentions(asked) {
        if let Some(story) = super::mention::story(conn, workspace_id, &handle) {
            out.push(EntityRef::new(Kind::Story, story.id));
        }
    }
    for handle in crate::chat_refs::refs::architecture_mentions(asked) {
        if let Some((id, _, _)) = super::mention::architecture(conn, workspace_id, &handle) {
            out.push(EntityRef::new(Kind::Diagram, id));
        }
    }
    out.sort();
    out.dedup();
    out
}

/// Files what a finished turn cited: «this chat mentions that». Returns the things whose links
/// changed — the chat and what it newly cites — for the windows to be told.
pub fn record_turn(conn: &Connection, origin: &Origin, asked: &str) -> Vec<EntityRef> {
    let Some(chat) = chat_of(conn, origin.surface, origin.conversation_id, origin.project_id) else { return Vec::new() };
    let mut touched = Vec::new();
    for target in cited(conn, origin.workspace_id, asked) {
        if target == chat {
            continue;
        }
        let known = store::for_ref(conn, &chat).unwrap_or_default().iter().any(|l| l.b == target && l.rel == store::REL_MENTIONS);
        if !known && store::add(conn, origin.workspace_id, &chat, &target, store::REL_MENTIONS, store::ORIGIN_AUTO, "").is_ok() {
            touched.push(target);
        }
    }
    if !touched.is_empty() {
        touched.push(chat);
    }
    touched
}

/// [`record_turn`], and the windows told.
pub fn record_and_announce<R: tauri::Runtime>(app: &tauri::AppHandle<R>, conn: &Connection, origin: &Origin, asked: &str) {
    use tauri::Emitter;
    let touched = record_turn(conn, origin, asked);
    if !touched.is_empty() {
        let refs: Vec<String> = touched.iter().map(EntityRef::to_string).collect();
        let _ = app.emit(crate::commands::links_cmd::CHANGED_EVENT, serde_json::json!({ "refs": refs }));
    }
}

/// «This chat made that»: a design it created, or one it proposed changes to.
pub fn record_produced(conn: &Connection, workspace_id: &str, chat: &EntityRef, made: &EntityRef) -> bool {
    chat != made && store::add(conn, workspace_id, chat, made, store::REL_PRODUCED, store::ORIGIN_AUTO, "").is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{note, seeded};
    use crate::links::thread::neighbors;
    use crate::links::resolve::Viewer;

    fn origin<'a>(surface: &'a str, conversation: &'a str, project: Option<&'a str>) -> Origin<'a> {
        Origin { workspace_id: "w1", surface, conversation_id: conversation, project_id: project, message_id: "m" }
    }

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    #[test]
    fn a_turn_leaves_what_it_cited() {
        let conn = seeded();
        let asked = "Implementa @diseño:Onboarding según [[plan de citas]] y el @artefacto:plan-de-pruebas, como en @chat:\"Plan del sprint\" y [[Una que no existe]]";
        let touched = record_turn(&conn, &origin("panel", "s-9", Some("p1")), asked);
        let mut names: Vec<String> = touched.iter().map(EntityRef::to_string).collect();
        names.sort();
        assert_eq!(names, ["artifact:w1:plan-de-pruebas", "chat:panel:p1:s-9", "chat:ws:cv1", "design:d1", "note:plan"]);
        // The design now shows the chat that cited it, and the chat is the one that cites.
        let around = neighbors(&conn, &r("design:d1"), Viewer::person(Some("w1")));
        assert_eq!(around.len(), 1);
        assert_eq!((around[0].card.r.to_string().as_str(), around[0].rel.as_str(), around[0].origin.as_str(), around[0].outgoing), ("chat:panel:p1:s-9", "mentions", "auto", false));
        // Citing it again writes nothing new and announces nothing.
        assert!(record_turn(&conn, &origin("panel", "s-9", Some("p1")), asked).is_empty());
    }

    #[test]
    fn a_cited_story_and_architecture_document_are_linked_to_the_chat() {
        let conn = seeded();
        conn.execute("INSERT INTO diagrams (id, workspace_id, title, doc, format, created_at, updated_at) VALUES ('ar1', 'w1', 'Mapa de citas', '{}', 'arch', 't', 't')", []).unwrap();
        let asked = "Implementa @historia:ABC-5 según @arquitectura:\"Mapa de citas\" y @historia:\"Una que no existe\"";
        let touched = record_turn(&conn, &origin("ws", "cv1", None), asked);
        let mut names: Vec<String> = touched.iter().map(EntityRef::to_string).collect();
        names.sort();
        assert_eq!(names, ["chat:ws:cv1", "diagram:ar1", "story:s1"]);
        assert!(neighbors(&conn, &r("story:s1"), Viewer::person(Some("w1"))).iter().any(|n| n.card.r == r("chat:ws:cv1") && n.rel == "mentions" && !n.outgoing));
        // From another workspace's chat the same words name nothing.
        conn.execute_batch("DELETE FROM entity_links").unwrap();
        assert!(cited(&conn, "w2", asked).is_empty());
    }

    #[test]
    fn what_was_dismissed_is_not_cited_again() {
        let conn = seeded();
        record_turn(&conn, &origin("ws", "cv1", None), "mira @diseño:Onboarding");
        let link = store::for_ref(&conn, &r("design:d1")).unwrap().remove(0);
        store::dismiss(&conn, &link.id).unwrap();
        record_turn(&conn, &origin("ws", "cv1", None), "otra vez @diseño:Onboarding");
        assert!(neighbors(&conn, &r("design:d1"), Viewer::person(Some("w1"))).is_empty());
    }

    #[test]
    fn an_agents_conversation_is_its_task() {
        let conn = seeded();
        let touched = record_turn(&conn, &origin("panel", "agent-t1", Some("p1")), "sigue [[Plan de citas]]");
        assert!(touched.contains(&r("task:t1")), "{touched:?}");
        assert!(store::for_ref(&conn, &r("task:t1")).unwrap().iter().any(|l| l.b == r("note:plan")));
        // An agent conversation no task owns is nobody's: nothing is written.
        assert!(record_turn(&conn, &origin("panel", "agent-gone", Some("p1")), "sigue [[Plan de citas]]").is_empty());
    }

    #[test]
    fn a_chat_does_not_cite_itself_or_another_workspaces_things() {
        let conn = seeded();
        assert!(record_turn(&conn, &origin("ws", "cv1", None), "como dije en @chat:cv1").is_empty());
        note(&conn, "theirs", "w2", "b2", "Presupuesto");
        assert!(record_turn(&conn, &origin("ws", "cv1", None), "según [[Presupuesto]]").is_empty());
        // A repository chat with no repository cannot be named.
        assert!(record_turn(&conn, &origin("panel", "s-9", None), "según [[Plan de citas]]").is_empty());
    }

    #[test]
    fn what_a_chat_made_is_followed_but_what_it_cited_is_not() {
        let conn = seeded();
        let chat = chat_of_conversation(&conn, "cv1", None).unwrap();
        assert_eq!(chat, r("chat:ws:cv1"));
        assert_eq!(chat_of_conversation(&conn, "s-9", Some("p1")), Some(r("chat:panel:p1:s-9")));
        assert_eq!(chat_of_conversation(&conn, "s-9", None), None);
        assert!(record_produced(&conn, "w1", &chat, &r("design:d1")));
        let around = neighbors(&conn, &r("design:d1"), Viewer::person(Some("w1")));
        assert_eq!((around[0].card.r.to_string().as_str(), around[0].rel.as_str()), ("chat:ws:cv1", "produced"));
    }
}
