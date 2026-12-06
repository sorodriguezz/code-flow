//! Finding a thing by what it is called, across kinds — what the «Vincular» picker types into.
//! Titles only, from CodeFlow's own tables: the notes' full-text search and the knowledge index are
//! for finding a passage; this is for naming the thing you already have in mind.
//!
//! Each query proposes ids; `resolve::describe` decides which of them the viewer is shown. An empty
//! query lists what was touched last, so the picker opens on something.

use rusqlite::Connection;

use super::refs::{EntityRef, Kind};
use super::resolve::{describe, Card, Viewer};

/// How many of one kind a search returns.
const PER_KIND: usize = 8;

/// The kinds a search covers when none are asked for, in the order results are listed.
pub const SEARCHABLE: [Kind; 21] = [
    Kind::Story,
    Kind::Ticket,
    Kind::Backlog,
    Kind::Design,
    Kind::Diagram,
    Kind::Note,
    Kind::Meeting,
    Kind::Doc,
    Kind::Pr,
    Kind::Branch,
    Kind::Task,
    Kind::Chain,
    Kind::TeamRun,
    Kind::Chat,
    Kind::Repo,
    Kind::Commit,
    Kind::PipelineRun,
    Kind::Flow,
    Kind::ApiCollection,
    Kind::ApiRequest,
    Kind::DbConnection,
];

/// `LIKE` pattern for "contains", with the wildcards a person may have typed taken literally.
fn pattern(query: &str) -> String {
    let escaped: String = query.trim().chars().flat_map(|c| if matches!(c, '%' | '_' | '\\') { vec!['\\', c] } else { vec![c] }).collect();
    format!("%{escaped}%")
}

/// Runs `sql` — `?1` the pattern, `?2` the workspace — and reads its first column as ids.
fn ids(conn: &Connection, sql: &str, like: &str, workspace: &str) -> Vec<String> {
    let Ok(mut stmt) = conn.prepare(sql) else { return Vec::new() };
    let found = stmt.query_map(rusqlite::params![like, workspace], |row| row.get::<_, String>(0));
    match found {
        Ok(rows) => rows.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

/// The candidates of one kind in `workspace`, most recently touched first.
fn candidates(conn: &Connection, kind: Kind, like: &str, workspace: &str) -> Vec<EntityRef> {
    let plain = |sql: &str| ids(conn, sql, like, workspace).into_iter().map(|id| EntityRef::new(kind, id)).collect::<Vec<_>>();
    match kind {
        Kind::Note => plain(
            "SELECT id FROM notes WHERE deleted_at = '' AND (workspace_id = ?2 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?2)))
             AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24",
        ),
        Kind::Meeting => plain(
            "SELECT m.id FROM meetings m JOIN notes n ON n.id = m.note_id WHERE n.deleted_at = '' AND n.workspace_id = ?2 AND n.title LIKE ?1 ESCAPE '\\'
             ORDER BY m.started_at DESC LIMIT 24",
        ),
        Kind::Story => plain(
            "SELECT d.id FROM story_drafts d JOIN story_batches b ON b.id = d.batch_id WHERE b.workspace_id = ?2
             AND (d.title LIKE ?1 ESCAPE '\\' OR d.work_item_key LIKE ?1 ESCAPE '\\') ORDER BY d.updated_at DESC LIMIT 24",
        ),
        Kind::Backlog => plain("SELECT id FROM agent_backlog_items WHERE workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::Design => plain("SELECT id FROM design_docs WHERE workspace_id = ?2 AND name LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::Diagram => plain("SELECT id FROM diagrams WHERE workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::Doc => plain("SELECT id FROM doc_pages WHERE workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::Task => plain(
            "SELECT id FROM agent_tasks WHERE workspace_id = ?2 AND (COALESCE(title, '') LIKE ?1 ESCAPE '\\' OR COALESCE(goal, '') LIKE ?1 ESCAPE '\\')
             ORDER BY updated_at DESC LIMIT 24",
        ),
        Kind::Chain => plain(
            "SELECT c.id FROM agent_chains c JOIN projects p ON p.id = c.project_id WHERE p.workspace_id = ?2
             AND (c.title LIKE ?1 ESCAPE '\\' OR c.goal LIKE ?1 ESCAPE '\\') ORDER BY c.updated_at DESC LIMIT 24",
        ),
        Kind::TeamRun => plain(
            "SELECT id FROM agent_team_runs WHERE workspace_id = ?2 AND (title LIKE ?1 ESCAPE '\\' OR goal LIKE ?1 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 24",
        ),
        Kind::Sandbox => plain("SELECT id FROM agent_sandboxes WHERE workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::Review | Kind::Check => Vec::new(),
        Kind::Repo => plain("SELECT id FROM projects WHERE workspace_id = ?2 AND name LIKE ?1 ESCAPE '\\' ORDER BY lower(name) LIMIT 24"),
        Kind::Flow => plain("SELECT id FROM flows WHERE (workspace_id = ?2 OR scope = 'global') AND name LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"),
        Kind::ApiCollection => plain("SELECT id FROM api_collections WHERE (workspace_id = ?2 OR scope = 'global') AND name LIKE ?1 ESCAPE '\\' ORDER BY lower(name) LIMIT 24"),
        Kind::ApiRequest => plain(
            "SELECT q.id FROM api_requests q JOIN api_collections c ON c.id = q.collection_id WHERE (c.workspace_id = ?2 OR c.scope = 'global')
             AND q.name LIKE ?1 ESCAPE '\\' ORDER BY lower(q.name) LIMIT 24",
        ),
        Kind::DbConnection => plain("SELECT id FROM db_connections WHERE (workspace_id = ?2 OR scope = 'global') AND name LIKE ?1 ESCAPE '\\' ORDER BY lower(name) LIMIT 24"),
        // What lives in the repository or on its host: the ones a check ran on, and the ones
        // already linked here, by the title they were linked with.
        Kind::Commit => {
            let mut out = plain(
                "SELECT q.project_id || ':' || q.sha FROM quality_runs q JOIN projects p ON p.id = q.project_id WHERE p.workspace_id = ?2 AND length(q.sha) >= 7
                 AND (q.sha LIKE ?1 ESCAPE '\\' OR q.branch LIKE ?1 ESCAPE '\\') GROUP BY q.project_id, q.sha ORDER BY MAX(q.created_at) DESC LIMIT 24",
            );
            out.extend(plain(
                "SELECT id FROM entity_labels WHERE kind = 'commit' AND workspace_id = ?2 AND (title LIKE ?1 ESCAPE '\\' OR id LIKE ?1 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 24",
            ));
            out
        }
        Kind::PipelineRun => plain(
            "SELECT id FROM entity_labels WHERE kind = 'pipeline_run' AND workspace_id = ?2 AND (title LIKE ?1 ESCAPE '\\' OR id LIKE ?1 ESCAPE '\\') ORDER BY updated_at DESC LIMIT 24",
        ),
        Kind::Artifact => ids(
            conn,
            "SELECT name FROM chat_artifacts WHERE workspace_id = ?2 AND (name LIKE ?1 ESCAPE '\\' OR title LIKE ?1 ESCAPE '\\') GROUP BY name ORDER BY MAX(created_at) DESC LIMIT 24",
            like,
            workspace,
        )
        .into_iter()
        .map(|name| EntityRef::artifact(workspace, &name))
        .collect(),
        Kind::Chat => {
            let mut out: Vec<EntityRef> = Vec::new();
            let Ok(mut stmt) = conn.prepare(
                "SELECT id, workspace_scope FROM chat_conversations WHERE workspace_id = ?2 AND archived_at IS NULL AND title LIKE ?1 ESCAPE '\\'
                 ORDER BY updated_at DESC LIMIT 16",
            ) else {
                return out;
            };
            if let Ok(rows) = stmt.query_map(rusqlite::params![like, workspace], |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))) {
                out.extend(rows.flatten().map(|(id, scoped)| EntityRef::conversation(if scoped { "ws" } else { "chat" }, &id)));
            }
            let Ok(mut stmt) = conn.prepare(
                "SELECT t.project_id, t.session_id FROM conversation_titles t JOIN projects p ON p.id = t.project_id
                 WHERE p.workspace_id = ?2 AND t.title LIKE ?1 ESCAPE '\\' AND t.session_id NOT LIKE 'agent-%' ORDER BY t.updated_at DESC LIMIT 16",
            ) else {
                return out;
            };
            if let Ok(rows) = stmt.query_map(rusqlite::params![like, workspace], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))) {
                out.extend(rows.flatten().map(|(project, session)| EntityRef::panel_chat(&project, &session)));
            }
            out
        }
        // What lives on a board or a host: only the ones this workspace already knows about.
        Kind::Ticket => {
            let mut out = plain(
                "SELECT ticket_uid FROM ticket_links WHERE workspace_id = ?2 AND (ticket LIKE ?1 ESCAPE '\\' OR ticket_uid LIKE ?1 ESCAPE '\\')
                 GROUP BY ticket_uid ORDER BY MAX(updated_at) DESC LIMIT 24",
            );
            out.extend(plain(
                "SELECT json_extract(ticket, '$.uid') FROM agent_backlog_items WHERE workspace_id = ?2 AND ticket != '' AND json_valid(ticket)
                 AND json_extract(ticket, '$.uid') IS NOT NULL AND ticket LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24",
            ));
            out.extend(plain("SELECT id FROM entity_labels WHERE kind = 'ticket' AND workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"));
            out
        }
        Kind::Pr => {
            let mut out = plain(
                "SELECT l.project_id || ':' || l.pr_id FROM ticket_links l WHERE l.workspace_id = ?2 AND l.pr_id > 0
                 AND (l.ticket LIKE ?1 ESCAPE '\\' OR l.branch LIKE ?1 ESCAPE '\\' OR CAST(l.pr_id AS TEXT) LIKE ?1 ESCAPE '\\') ORDER BY l.updated_at DESC LIMIT 24",
            );
            out.extend(plain(
                "SELECT r.project_id || ':' || r.pr_id FROM review_runs r JOIN projects p ON p.id = r.project_id WHERE p.workspace_id = ?2
                 AND (r.meta LIKE ?1 ESCAPE '\\' OR CAST(r.pr_id AS TEXT) LIKE ?1 ESCAPE '\\') GROUP BY r.project_id, r.pr_id ORDER BY MAX(r.created_at) DESC LIMIT 24",
            ));
            out.extend(plain("SELECT id FROM entity_labels WHERE kind = 'pr' AND workspace_id = ?2 AND title LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24"));
            out
        }
        Kind::Branch => {
            let mut out = plain(
                "SELECT project_id || ':' || branch FROM ticket_links WHERE workspace_id = ?2 AND branch LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24",
            );
            out.extend(plain(
                "SELECT project_id || ':' || worktree_branch FROM agent_tasks WHERE workspace_id = ?2 AND COALESCE(worktree_branch, '') != ''
                 AND worktree_branch LIKE ?1 ESCAPE '\\' ORDER BY updated_at DESC LIMIT 24",
            ));
            out
        }
    }
}

/// The things of `viewer`'s workspace whose name contains `query`, at most [`PER_KIND`] of each of
/// `kinds` (every searchable kind when empty), in the order the kinds are given.
pub fn search(conn: &Connection, viewer: Viewer, query: &str, kinds: &[Kind]) -> Vec<Card> {
    let Some(workspace) = viewer.workspace_id else { return Vec::new() };
    let like = pattern(query);
    let kinds: &[Kind] = if kinds.is_empty() { &SEARCHABLE } else { kinds };
    let mut out = Vec::new();
    for kind in kinds {
        let mut seen = std::collections::HashSet::new();
        let mut taken = 0;
        for candidate in candidates(conn, *kind, &like, workspace) {
            if taken >= PER_KIND {
                break;
            }
            if !seen.insert(candidate.clone()) {
                continue;
            }
            if let Some(card) = describe(conn, &candidate, viewer) {
                out.push(card);
                taken += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{note, seeded};

    const HERE: Viewer = Viewer { workspace_id: Some("w1"), cloud: false };

    fn found(conn: &Connection, viewer: Viewer, query: &str, kinds: &[Kind]) -> Vec<String> {
        search(conn, viewer, query, kinds).into_iter().map(|c| c.r.to_string()).collect()
    }

    #[test]
    fn a_word_finds_what_is_called_that_across_kinds() {
        let conn = seeded();
        let hits = found(&conn, HERE, "cita", &[]);
        for expected in ["story:s1", "ticket:jira:https://acme.atlassian.net:ABC-5", "backlog:k1", "pr:p1:42", "branch:p1:feature/ABC-5-citas", "task:t1", "note:plan", "meeting:m1"] {
            assert!(hits.contains(&expected.to_string()), "{expected} in {hits:?}");
        }
        assert!(!hits.contains(&"design:d1".to_string()));
        // Listed kind by kind, in the order of `SEARCHABLE`.
        let order: Vec<usize> = hits.iter().map(|h| SEARCHABLE.iter().position(|k| h.starts_with(&format!("{}:", k.as_str()))).unwrap()).collect();
        assert!(order.windows(2).all(|w| w[0] <= w[1]), "{hits:?}");
    }

    #[test]
    fn only_the_kinds_asked_for_and_only_this_workspace() {
        let conn = seeded();
        assert_eq!(found(&conn, HERE, "onboarding", &[Kind::Design]), ["design:d1"]);
        assert!(found(&conn, HERE, "onboarding", &[Kind::Note]).is_empty());
        assert!(found(&conn, Viewer::person(Some("w2")), "citas", &[]).is_empty());
        assert!(found(&conn, Viewer::person(None), "citas", &[]).is_empty());
    }

    #[test]
    fn an_empty_search_lists_what_was_touched_last() {
        let conn = seeded();
        let hits = found(&conn, HERE, "", &[Kind::Design, Kind::Story]);
        assert_eq!(hits, ["design:d1", "story:s1"]);
    }

    #[test]
    fn a_wildcard_is_just_a_character() {
        let conn = seeded();
        assert!(found(&conn, HERE, "%", &[Kind::Design]).is_empty());
        conn.execute("UPDATE design_docs SET name = '100% nuevo' WHERE id = 'd1'", []).unwrap();
        assert_eq!(found(&conn, HERE, "100%", &[Kind::Design]), ["design:d1"]);
    }

    #[test]
    fn a_model_is_not_handed_a_local_only_note_by_searching_for_it() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos del equipo");
        assert_eq!(found(&conn, HERE, "sueldos", &[Kind::Note]), ["note:private"]);
        assert!(found(&conn, Viewer::model(Some("w1")), "sueldos", &[Kind::Note]).is_empty());
    }
}
