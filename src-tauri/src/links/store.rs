//! The links that have no table of their own: a design tied to a story, a note to a pull request,
//! a chat to what it cited. The ones the app already keeps elsewhere (a ticket's branch, a meeting's
//! note, a card's task) stay where they are and are read by `super::derived`.
//!
//! `a → b` is how a link is written. `mentions` and `produced` have a direction (the chat is `a`);
//! `related` has none, so its pair is stored in one order and looked up from either end.
//!
//! Nothing here points at the rows it names — eighteen kinds of thing cannot share a foreign key —
//! so a link can outlive one of its ends. A read hides it (`super::resolve`), and [`sweep`] removes
//! it the next time the app starts.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use super::refs::{EntityRef, Kind};
use crate::db::queries::now;

pub const REL_RELATED: &str = "related";
pub const REL_MENTIONS: &str = "mentions";
pub const REL_PRODUCED: &str = "produced";

pub const ORIGIN_MANUAL: &str = "manual";
pub const ORIGIN_AUTO: &str = "auto";
pub const ORIGIN_AI: &str = "ai";

const LINKED: &str = "linked";
const DISMISSED: &str = "dismissed";

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS entity_links (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '',
            a_kind       TEXT NOT NULL,
            a_id         TEXT NOT NULL,
            b_kind       TEXT NOT NULL,
            b_id         TEXT NOT NULL,
            rel          TEXT NOT NULL,
            origin       TEXT NOT NULL DEFAULT 'manual',
            status       TEXT NOT NULL DEFAULT 'linked',
            note         TEXT NOT NULL DEFAULT '',
            created_at   TEXT NOT NULL,
            updated_at   TEXT NOT NULL,
            UNIQUE (a_kind, a_id, b_kind, b_id, rel)
        );
        CREATE INDEX IF NOT EXISTS idx_entity_links_b ON entity_links(b_kind, b_id);
        CREATE TABLE IF NOT EXISTS entity_labels (
            kind         TEXT NOT NULL,
            id           TEXT NOT NULL,
            workspace_id TEXT NOT NULL DEFAULT '',
            title        TEXT NOT NULL DEFAULT '',
            url          TEXT NOT NULL DEFAULT '',
            updated_at   TEXT NOT NULL,
            PRIMARY KEY (kind, id, workspace_id)
        );",
    )
}

/// One stored link.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredLink {
    pub id: String,
    pub workspace_id: String,
    pub a: EntityRef,
    pub b: EntityRef,
    pub rel: String,
    pub origin: String,
    pub status: String,
    pub note: String,
    pub created_at: String,
}

const COLUMNS: &str = "id, workspace_id, a_kind, a_id, b_kind, b_id, rel, origin, status, note, created_at";

fn read(row: &rusqlite::Row) -> rusqlite::Result<Option<StoredLink>> {
    let a_kind: String = row.get(2)?;
    let b_kind: String = row.get(4)?;
    // A kind a later version wrote and this one does not know is skipped, not an error.
    let (Some(a_kind), Some(b_kind)) = (Kind::parse(&a_kind), Kind::parse(&b_kind)) else { return Ok(None) };
    Ok(Some(StoredLink {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        a: EntityRef::new(a_kind, row.get::<_, String>(3)?),
        b: EntityRef::new(b_kind, row.get::<_, String>(5)?),
        rel: row.get(6)?,
        origin: row.get(7)?,
        status: row.get(8)?,
        note: row.get(9)?,
        created_at: row.get(10)?,
    }))
}

fn directed(rel: &str) -> bool {
    rel != REL_RELATED
}

/// The order a pair is written in: as given when the relation has a direction, sorted otherwise.
fn ordered<'a>(a: &'a EntityRef, b: &'a EntityRef, rel: &str) -> (&'a EntityRef, &'a EntityRef) {
    if directed(rel) || a <= b { (a, b) } else { (b, a) }
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<StoredLink>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM entity_links WHERE id = ?1"), params![id], read).optional().map(Option::flatten)
}

/// Links `a` and `b`, or says why not. Adding what is already there returns the row that was.
///
/// A link someone dismissed stays dismissed when the app proposes it again (`auto`, `ai`): the
/// answer was no. Adding it by hand is a new answer, and brings it back as theirs.
pub fn add(conn: &Connection, workspace_id: &str, a: &EntityRef, b: &EntityRef, rel: &str, origin: &str, note: &str) -> Result<StoredLink, String> {
    if a == b {
        return Err("A thing cannot be linked to itself.".into());
    }
    if ![REL_RELATED, REL_MENTIONS, REL_PRODUCED].contains(&rel) {
        return Err(format!("«{rel}» is not a kind of link"));
    }
    let (a, b) = ordered(a, b, rel);
    let existing: Option<(String, String)> = conn
        .query_row(
            "SELECT id, status FROM entity_links WHERE a_kind = ?1 AND a_id = ?2 AND b_kind = ?3 AND b_id = ?4 AND rel = ?5",
            params![a.kind.as_str(), a.id, b.kind.as_str(), b.id, rel],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let id = match existing {
        Some((id, status)) => {
            if status == DISMISSED && origin == ORIGIN_MANUAL {
                conn.execute(
                    "UPDATE entity_links SET status = ?2, origin = ?3, note = ?4, updated_at = ?5 WHERE id = ?1",
                    params![id, LINKED, ORIGIN_MANUAL, note.trim(), now()],
                )
                .map_err(|e| e.to_string())?;
            }
            id
        }
        None => {
            let id = uuid::Uuid::new_v4().to_string();
            let at = now();
            conn.execute(
                "INSERT INTO entity_links (id, workspace_id, a_kind, a_id, b_kind, b_id, rel, origin, status, note, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)",
                params![id, workspace_id, a.kind.as_str(), a.id, b.kind.as_str(), b.id, rel, origin, LINKED, note.trim(), at],
            )
            .map_err(|e| e.to_string())?;
            id
        }
    };
    get(conn, &id).map_err(|e| e.to_string())?.ok_or_else(|| "The link could not be saved.".into())
}

/// Takes a link away for good. For one the app made, [`dismiss`] is what keeps it from coming back.
pub fn remove(conn: &Connection, id: &str) -> rusqlite::Result<Option<StoredLink>> {
    let link = get(conn, id)?;
    conn.execute("DELETE FROM entity_links WHERE id = ?1", params![id])?;
    Ok(link)
}

/// Hides a link and remembers the refusal, so the same citation does not put it back.
pub fn dismiss(conn: &Connection, id: &str) -> rusqlite::Result<Option<StoredLink>> {
    conn.execute("UPDATE entity_links SET status = ?2, updated_at = ?3 WHERE id = ?1", params![id, DISMISSED, now()])?;
    get(conn, id)
}

/// The live links with `r` at either end.
pub fn for_ref(conn: &Connection, r: &EntityRef) -> rusqlite::Result<Vec<StoredLink>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM entity_links
         WHERE status = 'linked' AND ((a_kind = ?1 AND a_id = ?2) OR (b_kind = ?1 AND b_id = ?2))
         ORDER BY created_at"
    ))?;
    let rows = stmt.query_map(params![r.kind.as_str(), r.id], read)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?.into_iter().flatten().collect())
}

/// Everything about `r`, live or dismissed — for the delete that takes `r` itself away.
pub fn forget(conn: &Connection, r: &EntityRef) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM entity_links WHERE (a_kind = ?1 AND a_id = ?2) OR (b_kind = ?1 AND b_id = ?2)",
        params![r.kind.as_str(), r.id],
    )
}

// ---------- what a thing kept elsewhere was called ----------

/// What a ticket, a branch or a pull request was called when someone linked it. Those live on a
/// board or a host, so there is no row to read a title from, and a panel is never worth a request.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Label {
    pub title: String,
    pub url: String,
}

fn labelled(kind: Kind) -> bool {
    matches!(kind, Kind::Ticket | Kind::Branch | Kind::Pr | Kind::Commit | Kind::PipelineRun)
}

/// Remembers how `r` reads, for the workspace that linked it. Only for the kinds no table holds: a
/// note's title is never copied anywhere, so nothing here can outlive a rule about notes.
pub fn remember(conn: &Connection, workspace_id: &str, r: &EntityRef, title: &str, url: &str) -> rusqlite::Result<()> {
    if !labelled(r.kind) || (title.trim().is_empty() && url.trim().is_empty()) {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO entity_labels (kind, id, workspace_id, title, url, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(kind, id, workspace_id) DO UPDATE SET
             title = CASE WHEN excluded.title = '' THEN title ELSE excluded.title END,
             url = CASE WHEN excluded.url = '' THEN url ELSE excluded.url END,
             updated_at = excluded.updated_at",
        params![r.kind.as_str(), r.id, workspace_id, title.trim(), url.trim(), now()],
    )?;
    Ok(())
}

pub fn label(conn: &Connection, workspace_id: &str, r: &EntityRef) -> Option<Label> {
    conn.query_row(
        "SELECT title, url FROM entity_labels WHERE kind = ?1 AND id = ?2 AND workspace_id = ?3",
        params![r.kind.as_str(), r.id, workspace_id],
        |row| Ok(Label { title: row.get(0)?, url: row.get(1)? }),
    )
    .optional()
    .ok()
    .flatten()
}

// ---------- cleaning up ----------

/// The table a kind's id is a primary key of, for the kinds that have one.
fn table_of(kind: Kind) -> Option<&'static str> {
    Some(match kind {
        Kind::Note => "notes",
        Kind::Meeting => "meetings",
        Kind::Story => "story_drafts",
        Kind::Backlog => "agent_backlog_items",
        Kind::Design => "design_docs",
        Kind::Diagram => "diagrams",
        Kind::Doc => "doc_pages",
        Kind::Task => "agent_tasks",
        Kind::Chain => "agent_chains",
        Kind::TeamRun => "agent_team_runs",
        Kind::Sandbox => "agent_sandboxes",
        Kind::Review => "review_runs",
        Kind::Check => "quality_runs",
        Kind::Repo => "projects",
        Kind::ApiCollection => "api_collections",
        Kind::ApiRequest => "api_requests",
        Kind::DbConnection => "db_connections",
        Kind::Flow => "flows",
        Kind::Ticket | Kind::Chat | Kind::Artifact | Kind::Branch | Kind::Pr | Kind::Commit | Kind::PipelineRun => return None,
    })
}

/// Whether the row a composite id leans on is still there: the project of a branch, a pull request
/// or a repository chat, the conversation of a chat, the workspace's artifact of that name.
fn composite_alive(conn: &Connection, r: &EntityRef) -> bool {
    let exists = |sql: &str, key: &str| conn.query_row(sql, params![key], |row| row.get::<_, bool>(0)).unwrap_or(true);
    match r.kind {
        // A ticket lives on its board: nothing here can say it is gone.
        Kind::Ticket => true,
        Kind::Branch | Kind::Pr | Kind::Commit | Kind::PipelineRun => r.split().is_some_and(|(project, _)| exists("SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?1)", project)),
        Kind::Chat => match r.chat_parts() {
            Some(("panel", rest)) => rest.split_once(':').is_some_and(|(project, _)| exists("SELECT EXISTS(SELECT 1 FROM projects WHERE id = ?1)", project)),
            Some((_, conversation)) => exists("SELECT EXISTS(SELECT 1 FROM chat_conversations WHERE id = ?1)", conversation),
            None => false,
        },
        Kind::Artifact => r.split().is_some_and(|(workspace, name)| {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM chat_artifacts WHERE workspace_id = ?1 AND name = ?2)", params![workspace, name], |row| row.get::<_, bool>(0))
                .unwrap_or(true)
        }),
        _ => true,
    }
}

/// Removes the links whose end no longer exists. A note in the trash still has its row, so its
/// links wait for it; emptying the trash is what lets them go.
pub fn sweep(conn: &Connection) -> rusqlite::Result<usize> {
    let mut gone = 0;
    for kind in Kind::ALL {
        let Some(table) = table_of(kind) else { continue };
        for side in ["a", "b"] {
            gone += conn.execute(
                &format!("DELETE FROM entity_links WHERE {side}_kind = ?1 AND {side}_id NOT IN (SELECT id FROM {table})"),
                params![kind.as_str()],
            )?;
        }
    }
    let composite: Vec<(String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT a_kind, a_id FROM entity_links WHERE a_kind IN ('chat', 'artifact', 'branch', 'pr')
             UNION SELECT b_kind, b_id FROM entity_links WHERE b_kind IN ('chat', 'artifact', 'branch', 'pr')",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (kind, id) in composite {
        let Some(kind) = Kind::parse(&kind) else { continue };
        let r = EntityRef::new(kind, id);
        if !composite_alive(conn, &r) {
            gone += forget(conn, &r)?;
        }
    }
    conn.execute(
        "DELETE FROM entity_labels WHERE workspace_id != '' AND workspace_id NOT IN (SELECT id FROM workspaces)",
        [],
    )?;
    Ok(gone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{db, note};

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    #[test]
    fn a_pair_is_one_link_from_either_end() {
        let conn = db();
        let first = add(&conn, "w1", &r("story:s1"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "la pantalla de esta historia").unwrap();
        let again = add(&conn, "w1", &r("design:d1"), &r("story:s1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        assert_eq!(first.id, again.id, "the pair is stored once");
        assert_eq!(again.note, "la pantalla de esta historia");
        assert_eq!(for_ref(&conn, &r("story:s1")).unwrap().len(), 1);
        assert_eq!(for_ref(&conn, &r("design:d1")).unwrap().len(), 1);
    }

    #[test]
    fn a_citation_keeps_its_direction() {
        let conn = db();
        let said = add(&conn, "w1", &r("chat:ws:c1"), &r("note:n1"), REL_MENTIONS, ORIGIN_AUTO, "").unwrap();
        assert_eq!((said.a.to_string(), said.b.to_string()), ("chat:ws:c1".to_string(), "note:n1".to_string()));
        // The other way round is another fact, and the same pair can also be related by hand.
        add(&conn, "w1", &r("note:n1"), &r("chat:ws:c1"), REL_MENTIONS, ORIGIN_AUTO, "").unwrap();
        add(&conn, "w1", &r("note:n1"), &r("chat:ws:c1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        assert_eq!(for_ref(&conn, &r("note:n1")).unwrap().len(), 3);
    }

    #[test]
    fn nothing_links_to_itself_or_by_an_unknown_relation() {
        let conn = db();
        assert!(add(&conn, "w1", &r("note:n1"), &r("note:n1"), REL_RELATED, ORIGIN_MANUAL, "").is_err());
        assert!(add(&conn, "w1", &r("note:n1"), &r("note:n2"), "blocks", ORIGIN_MANUAL, "").is_err());
    }

    #[test]
    fn a_dismissed_citation_does_not_come_back_on_its_own() {
        let conn = db();
        let said = add(&conn, "w1", &r("chat:ws:c1"), &r("design:d1"), REL_MENTIONS, ORIGIN_AUTO, "").unwrap();
        dismiss(&conn, &said.id).unwrap();
        assert!(for_ref(&conn, &r("design:d1")).unwrap().is_empty());
        // The chat cites it again: still dismissed.
        add(&conn, "w1", &r("chat:ws:c1"), &r("design:d1"), REL_MENTIONS, ORIGIN_AUTO, "").unwrap();
        assert!(for_ref(&conn, &r("design:d1")).unwrap().is_empty());
        // A person links it: theirs now.
        let back = add(&conn, "w1", &r("chat:ws:c1"), &r("design:d1"), REL_MENTIONS, ORIGIN_MANUAL, "").unwrap();
        assert_eq!((back.status.as_str(), back.origin.as_str()), ("linked", "manual"));
        assert_eq!(for_ref(&conn, &r("design:d1")).unwrap().len(), 1);
    }

    #[test]
    fn removing_forgets_the_refusal_too() {
        let conn = db();
        let link = add(&conn, "w1", &r("note:n1"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        assert_eq!(remove(&conn, &link.id).unwrap().map(|l| l.id), Some(link.id.clone()));
        assert!(get(&conn, &link.id).unwrap().is_none());
        assert!(remove(&conn, &link.id).unwrap().is_none());
    }

    #[test]
    fn the_sweep_lets_go_of_what_is_gone_and_keeps_the_trash() {
        let conn = db();
        note(&conn, "kept", "w1", "b1", "Sigue");
        note(&conn, "trashed", "w1", "b1", "En la papelera");
        conn.execute("UPDATE notes SET deleted_at = '2026-01-02T00:00:00+00:00' WHERE id = 'trashed'", []).unwrap();
        conn.execute("INSERT INTO design_docs (id, workspace_id, name, body, created_at, updated_at) VALUES ('d1', 'w1', 'Onboarding', '{}', 'x', 'x')", []).unwrap();
        add(&conn, "w1", &r("note:kept"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        add(&conn, "w1", &r("note:trashed"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        add(&conn, "w1", &r("note:purged"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        add(&conn, "w1", &r("design:d1"), &r("ticket:jira:https://acme.atlassian.net:ABC-5"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        add(&conn, "w1", &r("design:d1"), &r("pr:no-such-project:4"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        assert_eq!(sweep(&conn).unwrap(), 2, "the purged note's link and the vanished project's");
        let mut left: Vec<String> = for_ref(&conn, &r("design:d1")).unwrap().into_iter().map(|l| if l.a.kind == Kind::Design { l.b.to_string() } else { l.a.to_string() }).collect();
        left.sort();
        assert_eq!(left, ["note:kept", "note:trashed", "ticket:jira:https://acme.atlassian.net:ABC-5"]);
        assert_eq!(sweep(&conn).unwrap(), 0);
    }

    #[test]
    fn only_things_kept_elsewhere_get_a_label() {
        let conn = db();
        remember(&conn, "w1", &r("pr:p1:42"), "Login con SSO", "https://example.test/pr/42").unwrap();
        remember(&conn, "w1", &r("pr:p1:42"), "", "").unwrap();
        remember(&conn, "w1", &r("pr:p1:42"), "Login con SSO (v2)", "").unwrap();
        assert_eq!(label(&conn, "w1", &r("pr:p1:42")), Some(Label { title: "Login con SSO (v2)".into(), url: "https://example.test/pr/42".into() }));
        assert_eq!(label(&conn, "w2", &r("pr:p1:42")), None, "a label belongs to the workspace that wrote it");
        remember(&conn, "w1", &r("note:n1"), "Un título", "").unwrap();
        assert_eq!(label(&conn, "w1", &r("note:n1")), None);
    }

    #[test]
    fn migrating_twice_changes_nothing() {
        let conn = db();
        add(&conn, "w1", &r("note:n1"), &r("design:d1"), REL_RELATED, ORIGIN_MANUAL, "").unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(for_ref(&conn, &r("note:n1")).unwrap().len(), 1);
    }
}
