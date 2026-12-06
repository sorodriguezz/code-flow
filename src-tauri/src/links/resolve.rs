//! What a reference names, as a card: its title, where it lives, what state it is in and what a
//! click needs to open it. Read from CodeFlow's own tables — a panel is never worth a request to a
//! board or a host, so a ticket or a pull request shows what the app last saw of it.
//!
//! [`describe`] is also the **one door** for whether a thing may be shown at all. The panel, the
//! tool a model calls, the list added to a note that is read, and the commands all go through it,
//! so a rule about what leaves a workspace or reaches a cloud engine is written once:
//!
//! * another workspace's thing is not there (a global or shared note is everybody's it reaches);
//! * a note in the trash is not there;
//! * for a cloud engine, nothing is there when the workspace's switch is off, and a note in a
//!   local-only book — or a meeting recorded into one — never is.
//!
//! "Not there" is one answer. A caller cannot tell a hidden thing from one that never existed.

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};

use super::refs::{EntityRef, Kind, Stage};
use super::store;

/// Who is looking: from which workspace, and whether what is read leaves for a cloud engine.
/// `workspace_id = None` is a place no workspace owns — it sees global notes and nothing else.
#[derive(Debug, Clone, Copy)]
pub struct Viewer<'a> {
    pub workspace_id: Option<&'a str>,
    pub cloud: bool,
}

impl<'a> Viewer<'a> {
    /// A person at the app, in `workspace_id`.
    pub fn person(workspace_id: Option<&'a str>) -> Viewer<'a> {
        Viewer { workspace_id, cloud: false }
    }

    /// A model the answer is sent to.
    pub fn model(workspace_id: Option<&'a str>) -> Viewer<'a> {
        Viewer { workspace_id, cloud: true }
    }

    fn is(&self, workspace_id: &str) -> bool {
        self.workspace_id == Some(workspace_id)
    }
}

/// `r` as the person at the app sees it, in whichever of their workspaces holds it — for a link
/// opened from outside, which names a thing and not where the person is standing. Never a model's:
/// a run reads from its own workspace only ([`describe`]).
pub fn locate(conn: &Connection, r: &EntityRef) -> Option<Card> {
    let workspaces: Vec<String> = conn
        .prepare("SELECT id FROM workspaces ORDER BY sort_order")
        .and_then(|mut stmt| stmt.query_map([], |row| row.get(0))?.collect())
        .unwrap_or_default();
    workspaces.iter().find_map(|workspace| describe(conn, r, Viewer::person(Some(workspace))))
}

/// One thing, ready to draw and to open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    #[serde(rename = "ref")]
    pub r: EntityRef,
    pub kind: Kind,
    pub stage: Stage,
    pub title: String,
    /// Where it lives or what it belongs to: a book, a batch, a repository.
    pub subtitle: String,
    /// Its state as its own app writes it (`running`, `done`, `review`…), or empty.
    pub state: String,
    pub workspace_id: Option<String>,
    pub project_id: Option<String>,
    /// For what lives outside the app: where a browser opens it.
    pub url: String,
    /// What opening it takes beyond the id: a story's batch, a meeting's note, a diagram's format.
    pub nav: Value,
}

impl Card {
    fn new(r: &EntityRef, title: impl Into<String>) -> Card {
        Card {
            r: r.clone(),
            kind: r.kind,
            stage: r.kind.stage(),
            title: title.into(),
            subtitle: String::new(),
            state: String::new(),
            workspace_id: None,
            project_id: None,
            url: String::new(),
            nav: Value::Null,
        }
    }

    fn in_workspace(mut self, workspace_id: &str) -> Card {
        self.workspace_id = Some(workspace_id.to_string());
        self
    }

    fn in_project(mut self, project_id: &str) -> Card {
        if !project_id.is_empty() {
            self.project_id = Some(project_id.to_string());
        }
        self
    }

    fn sub(mut self, subtitle: impl Into<String>) -> Card {
        self.subtitle = subtitle.into();
        self
    }

    fn state(mut self, state: impl Into<String>) -> Card {
        self.state = state.into();
        self
    }

    fn url(mut self, url: impl Into<String>) -> Card {
        self.url = url.into();
        self
    }

    fn nav(mut self, nav: Value) -> Card {
        self.nav = nav;
        self
    }
}

/// The first line of a text, cut to what a row shows.
fn headline(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().trim_start_matches('#').trim();
    let mut out: String = line.chars().take(120).collect();
    if line.chars().count() > 120 {
        out.push('…');
    }
    out
}

fn first_of(candidates: &[&str]) -> String {
    candidates.iter().map(|c| headline(c)).find(|c| !c.is_empty()).unwrap_or_default()
}

/// A project's workspace and name.
fn project(conn: &Connection, project_id: &str) -> Option<(String, String)> {
    conn.query_row("SELECT workspace_id, name FROM projects WHERE id = ?1", params![project_id], |r| Ok((r.get(0)?, r.get(1)?))).optional().ok().flatten()
}

/// The card of `r` as `viewer` may see it, or `None` — missing and hidden are the same answer.
pub fn describe(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    // The workspace's switch: with it off, its cloud engines are told nothing about what it holds.
    if viewer.cloud && viewer.workspace_id.is_some_and(|ws| crate::knowledge::cloud_off(conn, ws)) {
        return None;
    }
    let mut card = match r.kind {
        Kind::Note => note(conn, r, &r.id, viewer),
        Kind::Meeting => meeting(conn, r, viewer),
        Kind::Story => story(conn, r, viewer),
        Kind::Ticket => ticket(conn, r, viewer),
        Kind::Backlog => backlog(conn, r, viewer),
        Kind::Design => design(conn, r, viewer),
        Kind::Diagram => diagram(conn, r, viewer),
        Kind::Doc => doc(conn, r, viewer),
        Kind::Task => task(conn, r, viewer),
        Kind::Chain => chain(conn, r, viewer),
        Kind::TeamRun => team_run(conn, r, viewer),
        Kind::Sandbox => sandbox(conn, r, viewer),
        Kind::Chat => chat(conn, r, viewer),
        Kind::Artifact => artifact(conn, r, viewer),
        Kind::Review => review(conn, r, viewer),
        Kind::Branch => branch(conn, r, viewer),
        Kind::Pr => pr(conn, r, viewer),
        Kind::Check => check(conn, r, viewer),
        Kind::Repo => repo(conn, r, viewer),
        Kind::Commit => commit(conn, r, viewer),
        Kind::PipelineRun => pipeline_run(conn, r, viewer),
        Kind::ApiCollection => api_collection(conn, r, viewer),
        Kind::ApiRequest => api_request(conn, r, viewer),
        Kind::DbConnection => db_connection(conn, r, viewer),
        Kind::Flow => flow(conn, r, viewer),
    }?;
    if viewer.cloud {
        // A title is text a person typed: a key pasted into one does not leave with it.
        card.title = crate::secret_scan::redact(&card.title).0;
        card.subtitle = crate::secret_scan::redact(&card.subtitle).0;
    }
    Some(card)
}

fn note(conn: &Connection, r: &EntityRef, note_id: &str, viewer: Viewer) -> Option<Card> {
    let (owner, scope, title, content, book, book_id): (String, String, String, String, String, String) = conn
        .query_row(
            "SELECT n.workspace_id, n.scope, n.title, n.content, COALESCE(b.name, ''), COALESCE(n.book_id, '')
             FROM notes n LEFT JOIN note_books b ON b.id = n.book_id
             WHERE n.id = ?1 AND n.deleted_at = ''",
            params![note_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    let reached = scope == "global" || viewer.workspace_id.is_some_and(|ws| crate::db::scope_shares::reaches(conn, &scope, &owner, &book_id, ws));
    if !reached {
        return None;
    }
    // Unknown is treated as local-only: a failed lookup must not be what lets a note out.
    if viewer.cloud && crate::db::meeting_queries::note_is_local_only(conn, note_id).unwrap_or(true) {
        return None;
    }
    Some(Card::new(r, first_of(&[&title, &content])).in_workspace(&owner).sub(book).nav(json!({ "noteId": note_id })))
}

/// A meeting is opened through the note it was recorded into, and seen under that note's rules.
fn meeting(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (note_id, started, status): (String, String, String) = conn
        .query_row("SELECT note_id, started_at, status FROM meetings WHERE id = ?1", params![r.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .optional()
        .ok()
        .flatten()?;
    let of = note(conn, r, &note_id, viewer)?;
    let day = started.get(..10).unwrap_or(&started).to_string();
    Some(Card { subtitle: day, state: status, nav: json!({ "noteId": note_id, "meetingId": r.id }), ..of })
}

fn story(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (batch_id, title, status, board_state, url, key, workspace, project_id, batch): (String, String, String, String, String, String, String, Option<String>, String) = conn
        .query_row(
            "SELECT d.batch_id, d.title, d.status, COALESCE(d.board_state, ''), COALESCE(d.work_item_url, ''), COALESCE(d.work_item_key, ''),
                    b.workspace_id, b.project_id, b.title
             FROM story_drafts d JOIN story_batches b ON b.id = d.batch_id WHERE d.id = ?1",
            params![r.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    if !viewer.is(&workspace) {
        return None;
    }
    let state = if board_state.is_empty() { status } else { board_state };
    let subtitle = if key.is_empty() { batch } else { format!("{key} · {batch}") };
    Some(
        Card::new(r, headline(&title))
            .in_workspace(&workspace)
            .in_project(project_id.as_deref().unwrap_or_default())
            .sub(subtitle)
            .state(state)
            .url(url)
            .nav(json!({ "batchId": batch_id, "storyId": r.id, "key": key })),
    )
}

/// What a ticket's uid ends in: the key a person says (`ABC-5`) or the number (`9`).
fn ticket_key(uid: &str) -> String {
    let key = uid.rsplit(':').next().unwrap_or(uid);
    if key.chars().all(|c| c.is_ascii_digit()) { format!("#{key}") } else { key.to_string() }
}

/// A ticket lives on its board. What is drawn is the last copy this workspace kept of it: the one
/// «Empezar» wrote, the card it was imported into, or what was typed when it was linked.
fn ticket(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let workspace = viewer.workspace_id?;
    let key = ticket_key(&r.id);
    let provider = r.id.split(':').next().unwrap_or_default().to_string();
    let base = |title: String, state: String, url: String| {
        Card::new(r, if title.is_empty() { key.clone() } else { format!("{key} · {}", headline(&title)) })
            .in_workspace(workspace)
            .sub(provider.clone())
            .state(state)
            .url(url)
            .nav(json!({ "uid": r.id }))
    };
    let started: Option<String> = conn
        .query_row(
            "SELECT ticket FROM ticket_links WHERE ticket_uid = ?1 AND workspace_id = ?2 ORDER BY updated_at DESC LIMIT 1",
            params![r.id, workspace],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(snapshot) = started.and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
        let text = |k: &str| snapshot.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        return Some(base(text("title"), text("state"), text("url")));
    }
    let imported: Option<String> = conn
        .query_row(
            "SELECT ticket FROM agent_backlog_items WHERE workspace_id = ?2 AND ticket != '' AND json_valid(ticket) AND json_extract(ticket, '$.uid') = ?1 LIMIT 1",
            params![r.id, workspace],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(snapshot) = imported.and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
        let text = |k: &str| snapshot.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        return Some(base(text("title"), String::new(), text("url")));
    }
    let label = store::label(conn, workspace, r).unwrap_or_default();
    Some(base(label.title, String::new(), label.url))
}

fn backlog(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, title, status, kind): (String, String, String, String) = conn
        .query_row("SELECT workspace_id, title, status, kind FROM agent_backlog_items WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| Card::new(r, headline(&title)).in_workspace(&workspace).sub(kind).state(status).nav(json!({ "itemId": r.id })))
}

fn design(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, name, project_id, path): (String, String, Option<String>, Option<String>) = conn
        .query_row("SELECT workspace_id, name, origin_project_id, origin_path FROM design_docs WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| {
        Card::new(r, headline(&name))
            .in_workspace(&workspace)
            .in_project(project_id.as_deref().unwrap_or_default())
            .sub(path.unwrap_or_default())
            .nav(json!({ "designId": r.id }))
    })
}

fn diagram(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, title, format, project_id): (String, String, String, Option<String>) = conn
        .query_row("SELECT workspace_id, title, format, origin_project_id FROM diagrams WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| {
        Card::new(r, headline(&title))
            .in_workspace(&workspace)
            .in_project(project_id.as_deref().unwrap_or_default())
            .sub(format.clone())
            .nav(json!({ "diagramId": r.id, "format": format }))
    })
}

fn doc(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, title, status, project_id, url): (String, String, String, Option<String>, String) = conn
        .query_row("SELECT workspace_id, title, status, project_id, COALESCE(published_url, '') FROM doc_pages WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| {
        Card::new(r, headline(&title))
            .in_workspace(&workspace)
            .in_project(project_id.as_deref().unwrap_or_default())
            .state(status)
            .url(url)
            .nav(json!({ "docId": r.id }))
    })
}

fn task(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, project_id, title, goal, prompt, agent, status): (String, String, String, String, String, String, String) = conn
        .query_row(
            "SELECT workspace_id, project_id, COALESCE(title, ''), COALESCE(goal, ''), prompt, agent_name, status FROM agent_tasks WHERE id = ?1",
            params![r.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| {
        Card::new(r, first_of(&[&title, &goal, &prompt])).in_workspace(&workspace).in_project(&project_id).sub(agent).state(status).nav(json!({ "taskId": r.id }))
    })
}

fn chain(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, title, goal, status): (String, String, String, String) = conn
        .query_row("SELECT project_id, title, goal, status FROM agent_chains WHERE id = ?1", params![r.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .optional()
        .ok()
        .flatten()?;
    let (workspace, name) = project(conn, &project_id)?;
    viewer.is(&workspace).then(|| {
        Card::new(r, first_of(&[&title, &goal])).in_workspace(&workspace).in_project(&project_id).sub(name).state(status).nav(json!({ "chainId": r.id }))
    })
}

fn team_run(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, title, goal, team, status): (String, String, String, String, String) = conn
        .query_row("SELECT workspace_id, title, goal, team_name, status FROM agent_team_runs WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| Card::new(r, first_of(&[&title, &goal])).in_workspace(&workspace).sub(team).state(status).nav(json!({ "runId": r.id })))
}

fn sandbox(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, project_id, title, branch, status, runtime): (String, String, String, String, String, String) = conn
        .query_row("SELECT workspace_id, project_id, title, branch, status, runtime FROM agent_sandboxes WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
        })
        .optional()
        .ok()
        .flatten()?;
    viewer.is(&workspace).then(|| {
        // The runtime is which page of «Contenedores» lists it.
        Card::new(r, first_of(&[&title, &branch])).in_workspace(&workspace).in_project(&project_id).sub(branch).state(status).nav(json!({ "sandboxId": r.id, "runtime": runtime }))
    })
}

fn chat(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    match r.chat_parts()? {
        ("panel", rest) => {
            let (project_id, session) = rest.split_once(':')?;
            let (workspace, name) = project(conn, project_id)?;
            if !viewer.is(&workspace) {
                return None;
            }
            let question: String = conn
                .query_row(
                    "SELECT question FROM activity_log WHERE project_id = ?1 AND session_id = ?2 ORDER BY created_at LIMIT 1",
                    params![project_id, session],
                    |row| row.get(0),
                )
                .optional()
                .ok()
                .flatten()?;
            let titled: Option<String> = conn
                .query_row("SELECT title FROM conversation_titles WHERE session_id = ?1 AND project_id = ?2", params![session, project_id], |row| row.get(0))
                .optional()
                .ok()
                .flatten();
            Some(
                Card::new(r, first_of(&[titled.as_deref().unwrap_or_default(), &question]))
                    .in_workspace(&workspace)
                    .in_project(project_id)
                    .sub(name)
                    .nav(json!({ "surface": "panel", "projectId": project_id, "conversationId": session })),
            )
        }
        (surface, conversation) => {
            let (workspace, title, project_id, scoped): (String, String, Option<String>, bool) = conn
                .query_row("SELECT workspace_id, title, project_id, workspace_scope FROM chat_conversations WHERE id = ?1", params![conversation], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .optional()
                .ok()
                .flatten()?;
            if !viewer.is(&workspace) {
                return None;
            }
            // The row says which surface it is; a reference written with the other one still opens.
            let surface = if scoped { "ws" } else if surface == "ws" { "chat" } else { surface };
            Some(
                Card::new(r, headline(&title))
                    .in_workspace(&workspace)
                    .in_project(project_id.as_deref().unwrap_or_default())
                    .nav(json!({ "surface": surface, "conversationId": conversation, "projectId": project_id })),
            )
        }
    }
}

fn artifact(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, name) = r.split()?;
    if !viewer.is(workspace) {
        return None;
    }
    let (title, kind, version): (String, String, i64) = conn
        .query_row(
            "SELECT title, kind, version FROM chat_artifacts WHERE workspace_id = ?1 AND name = ?2 ORDER BY version DESC LIMIT 1",
            params![workspace, name],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    Some(
        Card::new(r, first_of(&[&title, name]))
            .in_workspace(workspace)
            .sub(format!("{kind} · v{version}"))
            .nav(json!({ "workspaceId": workspace, "name": name, "version": version })),
    )
}

fn review(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, row_workspace, repo_key, pr_id, iter, meta): (String, Option<String>, String, i64, i64, String) = conn
        .query_row("SELECT COALESCE(project_id, ''), workspace_id, repo_key, pr_id, iter, meta FROM review_runs WHERE id = ?1", params![r.id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?))
        })
        .optional()
        .ok()
        .flatten()?;
    let workspace = project(conn, &project_id).map(|(ws, _)| ws).or(row_workspace)?;
    if !viewer.is(&workspace) {
        return None;
    }
    let pr_title = serde_json::from_str::<Value>(&meta).ok().and_then(|m| m.get("pr_title").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    let title = if pr_title.is_empty() { format!("PR #{pr_id}") } else { format!("PR #{pr_id} · {}", headline(&pr_title)) };
    Some(
        Card::new(r, title)
            .in_workspace(&workspace)
            .in_project(&project_id)
            .sub(format!("{iter}"))
            .nav(json!({ "projectId": project_id, "prId": pr_id, "repoKey": repo_key })),
    )
}

/// A run of a check («Estado del commit»): what one source found, on which commit. Its title is the line the
/// source left, its state the verdict; the window names the source in the person's language from
/// `nav.source`. It belongs to its repository's workspace, or to the one it was kept under.
fn check(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let run = crate::quality::store::get(conn, &r.id).ok().flatten()?;
    let workspace = project(conn, &run.project_id).map(|(ws, _)| ws).or_else(|| (!run.workspace_id.is_empty()).then(|| run.workspace_id.clone()))?;
    if !viewer.is(&workspace) {
        return None;
    }
    let title = if run.summary.trim().is_empty() { run.source.clone() } else { format!("{} · {}", run.source, headline(&run.summary)) };
    Some(
        Card::new(r, title)
            .in_workspace(&workspace)
            .in_project(&run.project_id)
            .sub(run.branch.clone())
            .state(run.status.as_str())
            .nav(json!({ "projectId": run.project_id, "source": run.source, "runId": run.id, "summary": run.summary, "findings": run.counts.total(), "sha": run.sha })),
    )
}

fn repo(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, name) = project(conn, &r.id)?;
    viewer.is(&workspace).then(|| Card::new(r, name).in_workspace(&workspace).in_project(&r.id).nav(json!({ "projectId": r.id })))
}

/// A commit is in its repository, not in a table: it reads as its short hash, with the subject
/// that was typed or picked when it was linked.
fn commit(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, sha) = r.split()?;
    if sha.len() < 7 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let (workspace, repo) = project(conn, project_id)?;
    if !viewer.is(&workspace) {
        return None;
    }
    let short: String = sha.chars().take(8).collect();
    let label = store::label(conn, &workspace, r).unwrap_or_default();
    let title = if label.title.is_empty() { short } else { format!("{short} · {}", headline(&label.title)) };
    Some(Card::new(r, title).in_workspace(&workspace).in_project(project_id).sub(repo).url(label.url).nav(json!({ "projectId": project_id, "sha": sha })))
}

/// A run of a pipeline lives on its host. `<project>:<provider>:<run>` is the key the pipelines
/// view opens it by; its title is what was remembered when it was linked.
fn pipeline_run(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, rest) = r.split()?;
    let (provider, run) = rest.split_once(':').filter(|(provider, run)| !provider.is_empty() && !run.is_empty())?;
    let (workspace, repo) = project(conn, project_id)?;
    if !viewer.is(&workspace) {
        return None;
    }
    let label = store::label(conn, &workspace, r).unwrap_or_default();
    let title = if label.title.is_empty() { format!("#{run}") } else { format!("#{run} · {}", headline(&label.title)) };
    Some(Card::new(r, title).in_workspace(&workspace).in_project(project_id).sub(format!("{repo} · {provider}")).url(label.url).nav(json!({ "projectId": project_id, "key": r.id })))
}

/// Whether a scoped row — a collection, a connection, a flow — reaches the viewer's workspace:
/// its own, a global one, or one shared with it.
fn scoped(conn: &Connection, viewer: Viewer, scope: &str, home: &str, key: &str) -> bool {
    scope == "global" || viewer.workspace_id.is_some_and(|ws| crate::db::scope_shares::reaches(conn, scope, home, key, ws))
}

fn api_collection(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, scope, name): (String, String, String) =
        conn.query_row("SELECT workspace_id, scope, name FROM api_collections WHERE id = ?1", params![r.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).optional().ok().flatten()?;
    scoped(conn, viewer, &scope, &workspace, &r.id).then(|| Card::new(r, headline(&name)).in_workspace(&workspace).nav(json!({ "collectionId": r.id })))
}

/// A saved request. Its address is left out on purpose: a query string is where keys get pasted.
fn api_request(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (name, method, protocol, collection, workspace, scope, collection_name): (String, String, String, String, String, String, String) = conn
        .query_row(
            "SELECT q.name, q.method, q.protocol, c.id, c.workspace_id, c.scope, c.name FROM api_requests q JOIN api_collections c ON c.id = q.collection_id WHERE q.id = ?1",
            params![r.id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    let verb = if protocol == "http" { method } else { protocol };
    scoped(conn, viewer, &scope, &workspace, &collection)
        .then(|| Card::new(r, headline(&name)).in_workspace(&workspace).sub(format!("{verb} · {collection_name}")).nav(json!({ "requestId": r.id, "collectionId": collection })))
}

/// A database connection is the person's to see. A model is told nothing about one here — not
/// even that it exists: what a model may do with a connection is decided where it is used.
fn db_connection(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    if viewer.cloud {
        return None;
    }
    let (workspace, scope, name, kind): (String, String, String, String) = conn
        .query_row("SELECT workspace_id, scope, name, kind FROM db_connections WHERE id = ?1", params![r.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .optional()
        .ok()
        .flatten()?;
    scoped(conn, viewer, &scope, &workspace, &r.id).then(|| Card::new(r, headline(&name)).in_workspace(&workspace).sub(kind).nav(json!({ "connectionId": r.id })))
}

fn flow(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (workspace, scope, name, active): (String, String, String, bool) =
        conn.query_row("SELECT workspace_id, scope, name, active FROM flows WHERE id = ?1", params![r.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))).optional().ok().flatten()?;
    let project_id: Option<String> = conn.query_row("SELECT project_id FROM flow_repo_links WHERE flow_id = ?1", params![r.id], |row| row.get(0)).optional().ok().flatten();
    scoped(conn, viewer, &scope, &workspace, &r.id).then(|| {
        Card::new(r, headline(&name)).in_workspace(&workspace).in_project(project_id.as_deref().unwrap_or_default()).state(if active { "active" } else { "" }).nav(json!({ "flowId": r.id }))
    })
}

fn branch(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, name) = r.split()?;
    let (workspace, repo) = project(conn, project_id)?;
    viewer.is(&workspace).then(|| {
        Card::new(r, name).in_workspace(&workspace).in_project(project_id).sub(repo).nav(json!({ "projectId": project_id, "branch": name }))
    })
}

/// A pull request lives on its host. Its title is the one its last review read, the address the
/// one its ticket recorded, or what was typed when it was linked.
fn pr(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Card> {
    let (project_id, number) = r.split()?;
    let number: i64 = number.parse().ok()?;
    let (workspace, repo) = project(conn, project_id)?;
    if !viewer.is(&workspace) {
        return None;
    }
    let reviewed: Option<String> = conn
        .query_row(
            "SELECT meta FROM review_runs WHERE project_id = ?1 AND pr_id = ?2 ORDER BY created_at DESC LIMIT 1",
            params![project_id, number],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let reviewed_title = reviewed
        .and_then(|meta| serde_json::from_str::<Value>(&meta).ok())
        .and_then(|m| m.get("pr_title").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let (recorded_url, stage): (String, String) = conn
        .query_row("SELECT pr_url, stage FROM ticket_links WHERE project_id = ?1 AND pr_id = ?2 LIMIT 1", params![project_id, number], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()
        .ok()
        .flatten()
        .unwrap_or_default();
    let label = store::label(conn, &workspace, r).unwrap_or_default();
    let title = first_of(&[&reviewed_title, &label.title]);
    let url = if recorded_url.is_empty() { label.url } else { recorded_url };
    Some(
        Card::new(r, if title.is_empty() { format!("PR #{number}") } else { format!("PR #{number} · {title}") })
            .in_workspace(&workspace)
            .in_project(project_id)
            .sub(repo)
            .state(stage)
            .url(url)
            .nav(json!({ "projectId": project_id, "prId": number })),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{note, seeded};

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    const HERE: Viewer = Viewer { workspace_id: Some("w1"), cloud: false };
    const THERE: Viewer = Viewer { workspace_id: Some("w2"), cloud: false };
    const MODEL: Viewer = Viewer { workspace_id: Some("w1"), cloud: true };

    #[test]
    fn a_thing_reads_as_a_card() {
        let conn = seeded();
        let story = describe(&conn, &r("story:s1"), HERE).unwrap();
        assert_eq!((story.title.as_str(), story.subtitle.as_str(), story.state.as_str()), ("Agendar una cita", "ABC-5 · Citas", "Active"));
        assert_eq!(story.nav, json!({ "batchId": "sb1", "storyId": "s1", "key": "ABC-5" }));
        assert_eq!(story.stage, Stage::Requirement);
        let design = describe(&conn, &r("design:d1"), HERE).unwrap();
        assert_eq!((design.title.as_str(), design.workspace_id.as_deref()), ("Onboarding", Some("w1")));
        let branch = describe(&conn, &r("branch:p1:feature/ABC-5-citas"), HERE).unwrap();
        assert_eq!((branch.title.as_str(), branch.subtitle.as_str()), ("feature/ABC-5-citas", "web"));
        let task = describe(&conn, &r("task:t1"), HERE).unwrap();
        assert_eq!((task.title.as_str(), task.state.as_str()), ("Implementa el formulario de citas", "done"));
        let chat = describe(&conn, &r("chat:panel:p1:s-9"), HERE).unwrap();
        assert_eq!(chat.title, "¿Cómo valido la fecha?");
        assert_eq!(chat.nav["surface"], "panel");
    }

    /// The second pass of kinds: a repository, a commit, a run of a pipeline, a collection and a
    /// request of the API client, a database connection and a flow.
    #[test]
    fn what_the_other_apps_hold_can_be_named_found_and_followed() {
        use crate::links::search::search;
        use crate::links::thread::{neighbors, thread};
        use crate::quality::model::{source, NewRun};
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO api_collections (id, workspace_id, name, created_at, updated_at) VALUES ('col1', 'w1', 'Citas API', 't', 't');
             INSERT INTO api_requests (id, collection_id, name, method, url, created_at, updated_at) VALUES ('rq1', 'col1', 'Crear cita', 'POST', 'https://x.test/citas?key=abc', 't', 't');
             INSERT INTO db_connections (id, workspace_id, name, kind, created_at, updated_at) VALUES ('db1', 'w1', 'Citas local', 'postgres', 't', 't');
             INSERT INTO flows (id, workspace_id, name, spec, active, created_at, updated_at) VALUES ('fl1', 'w1', 'Avisar citas', '{}', 1, 't', 't');
             INSERT INTO flow_repo_links (flow_id, project_id, path) VALUES ('fl1', 'p1', 'flows/avisar.json');",
        )
        .unwrap();
        let run = crate::quality::store::record(&conn, NewRun::new(source::TESTS, "w1", "p1").about("branch:p1:main").on("main", "9fceb02d0ae598e95dc970b74767f19372d61af8")).unwrap();

        let titled = |text: &str| describe(&conn, &r(text), HERE).map(|card| (card.title, card.subtitle, card.state));
        assert_eq!(titled("repo:p1"), Some(("web".into(), String::new(), String::new())));
        assert_eq!(titled("commit:p1:9fceb02d0ae598e95dc970b74767f19372d61af8"), Some(("9fceb02d".into(), "web".into(), String::new())));
        assert_eq!(titled("pipeline_run:p1:github:8841"), Some(("#8841".into(), "web · github".into(), String::new())));
        assert_eq!(titled("api_collection:col1"), Some(("Citas API".into(), String::new(), String::new())));
        // The request reads as its name and verb: its address, where a key was pasted, is not shown.
        assert_eq!(titled("api_request:rq1"), Some(("Crear cita".into(), "POST · Citas API".into(), String::new())));
        assert_eq!(titled("db_connection:db1"), Some(("Citas local".into(), "postgres".into(), String::new())));
        assert_eq!(titled("flow:fl1"), Some(("Avisar citas".into(), String::new(), "active".into())));
        // Not a hash, not a run, not there.
        for bad in ["commit:p1:zzzzzzzz", "commit:p1:9fc", "commit:nope:9fceb02d", "pipeline_run:p1:github", "repo:nope", "flow:nope"] {
            assert!(describe(&conn, &r(bad), HERE).is_none(), "{bad}");
        }
        // Another workspace's is not there, and a model is never told of a database connection.
        for text in ["repo:p1", "commit:p1:9fceb02d", "pipeline_run:p1:github:8841", "api_collection:col1", "api_request:rq1", "db_connection:db1", "flow:fl1"] {
            assert!(describe(&conn, &r(text), THERE).is_none(), "{text}");
            assert_eq!(describe(&conn, &r(text), MODEL).is_some(), text != "db_connection:db1", "{text}");
        }
        // A global collection is everybody's.
        conn.execute("UPDATE api_collections SET scope = 'global' WHERE id = 'col1'", []).unwrap();
        assert!(describe(&conn, &r("api_request:rq1"), THERE).is_some());

        // Found by name — and the commit by the start of its hash, because a check ran on it.
        let found = |query: &str, viewer: Viewer| search(&conn, viewer, query, &[]).into_iter().map(|card| card.r.to_string()).collect::<Vec<_>>();
        assert_eq!(found("cita", HERE).iter().filter(|hit| ["api_collection:col1", "api_request:rq1", "db_connection:db1", "flow:fl1"].contains(&hit.as_str())).count(), 4);
        assert!(!found("cita", MODEL).contains(&"db_connection:db1".to_string()));
        assert!(found("9fceb02", HERE).contains(&"commit:p1:9fceb02d0ae598e95dc970b74767f19372d61af8".to_string()));
        assert!(found("web", HERE).contains(&"repo:p1".to_string()));

        // The links other tables hold, read from either end.
        let around = |text: &str| neighbors(&conn, &r(text), HERE).into_iter().map(|n| n.card.r.to_string()).collect::<Vec<_>>();
        let check = format!("check:{}", run.id);
        assert!(around("commit:p1:9fceb02d0ae598e95dc970b74767f19372d61af8").contains(&check));
        // The short hash is the same commit.
        assert!(around("commit:p1:9fceb02d").contains(&check));
        assert!(around(&check).contains(&"commit:p1:9fceb02d0ae598e95dc970b74767f19372d61af8".to_string()));
        assert_eq!(around("flow:fl1"), ["repo:p1"]);
        assert!(around("repo:p1").contains(&"flow:fl1".to_string()));
        assert_eq!(around("api_request:rq1"), ["api_collection:col1"]);
        assert_eq!(around("api_collection:col1"), ["api_request:rq1"]);

        // A thread that reaches the repository stops there: nothing else made in it is pulled in.
        let walked = thread(&conn, &r("flow:fl1"), HERE).unwrap();
        assert_eq!(walked.nodes.iter().map(|node| node.card.r.to_string()).collect::<Vec<_>>(), ["repo:p1"]);
    }

    #[test]
    fn a_ticket_and_a_pull_request_show_what_was_last_seen_of_them() {
        let conn = seeded();
        let ticket = describe(&conn, &r("ticket:jira:https://acme.atlassian.net:ABC-5"), HERE).unwrap();
        assert_eq!((ticket.title.as_str(), ticket.state.as_str(), ticket.url.as_str()), ("ABC-5 · Agendar una cita", "In Progress", "https://acme.atlassian.net/browse/ABC-5"));
        let pr = describe(&conn, &r("pr:p1:42"), HERE).unwrap();
        assert_eq!((pr.title.as_str(), pr.state.as_str(), pr.url.as_str()), ("PR #42 · Formulario de citas", "review", "https://example.test/pr/42"));
        // One nobody started or reviewed is still a thing that can be linked: it reads as its key.
        let bare = describe(&conn, &r("ticket:azure:acme:9"), HERE).unwrap();
        assert_eq!(bare.title, "#9");
        store::remember(&conn, "w1", &r("ticket:azure:acme:9"), "Exportar a PDF", "https://example.test/9").unwrap();
        assert_eq!(describe(&conn, &r("ticket:azure:acme:9"), HERE).unwrap().title, "#9 · Exportar a PDF");
        assert_eq!(describe(&conn, &r("ticket:azure:acme:9"), THERE).unwrap().title, "#9", "another workspace's label is not read");
    }

    #[test]
    fn another_workspace_sees_none_of_it() {
        let conn = seeded();
        for text in ["story:s1", "design:d1", "branch:p1:main", "pr:p1:42", "task:t1", "chat:panel:p1:s-9", "backlog:k1", "note:plan", "meeting:m1"] {
            assert!(describe(&conn, &r(text), HERE).is_some(), "{text} is there");
            assert!(describe(&conn, &r(text), THERE).is_none(), "{text} is not another workspace's");
            assert!(describe(&conn, &r(text), Viewer::person(None)).is_none(), "{text} is not nobody's");
        }
    }

    #[test]
    fn a_link_from_outside_finds_the_thing_in_whichever_workspace_holds_it() {
        let conn = seeded();
        note(&conn, "theirs", "w2", "b2", "Presupuesto");
        assert_eq!(locate(&conn, &r("note:theirs")).and_then(|c| c.workspace_id).as_deref(), Some("w2"));
        assert_eq!(locate(&conn, &r("story:s1")).and_then(|c| c.workspace_id).as_deref(), Some("w1"));
        assert!(locate(&conn, &r("note:nope")).is_none());
        // Standing nowhere, a person is shown nothing that belongs to a workspace.
        assert!(describe(&conn, &r("note:theirs"), Viewer::person(None)).is_none());
    }

    #[test]
    fn missing_and_malformed_are_simply_not_there() {
        let conn = seeded();
        for text in ["story:nope", "design:nope", "note:nope", "meeting:nope", "branch:nope:main", "pr:p1:abc", "pr:p1", "chat:weird:x", "chat:panel:p1:nope", "artifact:w1:nope", "review:nope"] {
            assert!(describe(&conn, &r(text), HERE).is_none(), "{text}");
        }
    }

    #[test]
    fn a_global_note_is_everybodys_and_the_trash_is_nobodys() {
        let conn = seeded();
        conn.execute("UPDATE notes SET scope = 'global' WHERE id = 'plan'", []).unwrap();
        assert!(describe(&conn, &r("note:plan"), THERE).is_some());
        assert!(describe(&conn, &r("note:plan"), Viewer::person(None)).is_some());
        conn.execute("UPDATE notes SET deleted_at = '2026-01-02T00:00:00+00:00' WHERE id = 'plan'", []).unwrap();
        assert!(describe(&conn, &r("note:plan"), HERE).is_none());
        assert!(describe(&conn, &r("meeting:m1"), HERE).is_none(), "a meeting goes with its note");
    }

    #[test]
    fn a_local_only_book_never_reaches_a_cloud_engine() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos");
        conn.execute("INSERT INTO meetings (id, workspace_id, note_id, started_at, created_at, updated_at) VALUES ('m2', 'w1', 'private', '2026-01-03T10:00:00+00:00', 'x', 'x')", []).unwrap();
        assert!(describe(&conn, &r("note:private"), HERE).is_some(), "the person sees their own note");
        assert!(describe(&conn, &r("note:private"), MODEL).is_none());
        assert!(describe(&conn, &r("meeting:m2"), MODEL).is_none());
        assert!(describe(&conn, &r("note:plan"), MODEL).is_some(), "an ordinary note is still told");
    }

    #[test]
    fn the_workspace_switch_tells_its_cloud_engines_nothing() {
        let conn = seeded();
        assert!(describe(&conn, &r("design:d1"), MODEL).is_some());
        crate::db::queries::set_setting(&conn, &crate::knowledge::cloud_key("w1"), "0").unwrap();
        for text in ["design:d1", "note:plan", "story:s1", "ticket:azure:acme:9"] {
            assert!(describe(&conn, &r(text), MODEL).is_none(), "{text}");
            assert!(describe(&conn, &r(text), HERE).is_some(), "{text} is still the person's");
        }
    }

    #[test]
    fn a_secret_in_a_title_does_not_leave_with_it() {
        let conn = seeded();
        // Built in two halves so this file does not itself read as carrying a token.
        let token = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
        conn.execute("UPDATE design_docs SET name = ?1 WHERE id = 'd1'", [format!("Clave {token}")]).unwrap();
        assert!(describe(&conn, &r("design:d1"), HERE).unwrap().title.contains(&token));
        let told = describe(&conn, &r("design:d1"), MODEL).unwrap().title;
        assert!(!told.contains(&token) && told.starts_with("Clave "), "{told}");
    }
}
