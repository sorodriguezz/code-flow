//! CRUD over `chat_conversations` and `chat_messages` — the `chat` workspace.
//!
//! The AI panel's per-repository chat is backed by `activity_log` and lives in
//! [`super::queries`]; this is the other one, and the two are deliberately not merged. Read the
//! `chat_conversations` block comment in [`super::migrations`] for why the tables differ. What
//! follows is what that shape means for the functions here.
//!
//! **The list is flat and global.** [`list_conversations`] takes no workspace and no project: the
//! sidebar is one list of threads, newest first, like every chat application the user has ever
//! used. `workspace_id` is stored and never filtered on — it is there for the backup grouping and
//! for the run-isolation stamp, not for the query. A workspace-scoped sidebar was considered and
//! rejected for the obvious reason: the feature exists so that a question about nothing in
//! particular does not require choosing a context first, and a list that hides yesterday's
//! conversation because a different workspace is open reintroduces exactly that.
//!
//! **The list carries no message bodies and the transcript may carry no traces.** Two separate
//! economies, and both matter. [`list_conversations`] projects only the conversation row, so the
//! sidebar costs one statement over a few hundred short rows. [`list_messages`] takes
//! `with_trace`, and when it is false it selects a literal `NULL` in the column's place rather
//! than reading the column and discarding it — a trace runs around 600 KB on a turn with real tool
//! use, so a thirty-turn conversation loaded eagerly is roughly eighteen megabytes crossing the
//! IPC boundary to render a transcript that shows none of it. The distinction is invisible to a
//! caller: nothing can show a trace without asking for one.
//!
//! **Anything that touches a conversation bumps `updated_at`.** That column is the sidebar's
//! order, so a writer that forgets leaves the thread the user is actively in sitting below three
//! they have not opened in a week. [`append_message`], [`rename`], [`update_session`] and
//! [`autotitle_from_first_message`] all bump it; [`set_pinned`] and [`set_archived`] deliberately
//! do **not** — filing a thread is not working on it, and pinning something should not reorder the
//! list under the user's cursor.
//!
//! What is *not* here: any notion of an engine, a session or a run. A conversation's
//! `engine_session_id` is a string this layer stores and returns; which CLI produced it, whether
//! that CLI can resume from it, and what happens when it cannot are all `commands::chat_cmd`'s.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::models::{ActivityLogEntry, ChatConversation, ChatGroup, ChatMessageRow, ChatSearchHit, ContextReset, Continuation};
use super::queries::now;

/// Every column of `chat_conversations`, plus the joined project name. Qualified with `c.`/`p.`
/// because every read here goes through the same `LEFT JOIN`; see [`CONVERSATION_FROM`].
const CONVERSATION_COLUMNS: &str = "c.id, c.workspace_id, c.project_id, p.name, c.title, \
                                    c.provider, c.model, c.system_prompt, c.effort, c.group_id, c.unread, \
                                    (SELECT m.is_error FROM chat_messages m \
                                      WHERE m.conversation_id = c.id \
                                      ORDER BY m.turn DESC LIMIT 1), \
                                    c.compacted_summary, c.compacted_through_turn, \
                                    c.context_tokens, c.caveman_level, c.engine_session_id, \
                                    c.pinned_at, c.archived_at, c.parent_conversation_id, \
                                    c.branched_at_turn, c.created_at, c.updated_at, c.account_id, \
                                    c.mcp_overrides, c.moved_at, c.moved_through_turn, c.context_resets, \
                                    c.continued_from, c.workspace_scope, c.agent_id, c.focus_chain_id, c.paused";

/// A **LEFT** join, and that is the whole point of writing it once: `project_id` is nullable and
/// usually null, so an inner join would return an empty sidebar on a correctly working app.
const CONVERSATION_FROM: &str =
    "FROM chat_conversations c LEFT JOIN projects p ON p.id = c.project_id";

/// The message columns, in the order [`map_message`] reads them.
const MESSAGE_COLUMNS: &str = "id, conversation_id, turn, role, content, provider, model, \
                               engine_version, response_time_ms, is_error, is_cancelled, trace, \
                               outputs, created_at, engine_compaction";

/// The same list without the trace itself — but **`outputs` is still read**. It is a short array of
/// filenames, not a megabyte of log, and it is what the chips under an answer are drawn from:
/// dropping it here would mean a reopened conversation showed no files until something asked for
/// traces.
///
/// The trace column still says *whether* there is one: `''` for "there is, fetch it by this
/// message's id" (`queries::get_turn_trace`), `NULL` for "there is none". That is what lets the
/// transcript keep its "N steps" disclosure on a reopened turn and load the trace only when it is
/// opened.
const MESSAGE_COLUMNS_NO_TRACE: &str = "id, conversation_id, turn, role, content, provider, \
                                        model, engine_version, response_time_ms, is_error, \
                                        is_cancelled, \
                                        CASE WHEN trace IS NULL OR trace = '' OR trace = '[]' THEN NULL ELSE '' END, \
                                        outputs, created_at, engine_compaction";

/// How many characters a generated title may be. Roughly what fits on one line of the sidebar at
/// its default width; past that the row elides and the extra characters are storage nobody reads.
const TITLE_CHARS: usize = 60;

/// Characters of body either side of a search match. The same figure `note_queries` uses, for the
/// same reason: enough for the sentence around the hit to be recognisable without the result list
/// turning into a second reading surface.
const SNIPPET_PAD: usize = 60;

fn map_conversation(row: &rusqlite::Row) -> rusqlite::Result<ChatConversation> {
    Ok(ChatConversation {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        project_id: row.get(2)?,
        project_name: row.get(3)?,
        title: row.get(4)?,
        provider: row.get(5)?,
        model: row.get(6)?,
        system_prompt: row.get(7)?,
        effort: row.get(8)?,
        group_id: row.get(9)?,
        unread: row.get::<_, i64>(10)? != 0,
        // `None` on a conversation with no messages at all — a thread that was created and never
        // asked anything has not failed, so the absence reads as false rather than as unknown.
        last_failed: row.get::<_, Option<i64>>(11)?.unwrap_or(0) != 0,
        compacted_summary: row.get(12)?,
        compacted_through_turn: row.get(13)?,
        context_tokens: row.get(14)?,
        caveman_level: row.get(15)?,
        engine_session_id: row.get(16)?,
        pinned_at: row.get(17)?,
        archived_at: row.get(18)?,
        parent_conversation_id: row.get(19)?,
        branched_at_turn: row.get(20)?,
        created_at: row.get(21)?,
        updated_at: row.get(22)?,
        account_id: row.get(23)?,
        mcp_overrides: row.get(24)?,
        moved_at: row.get(25)?,
        moved_through_turn: row.get(26)?,
        // A JSON array; empty — every thread that never had one — is none.
        context_resets: serde_json::from_str(&row.get::<_, String>(27)?).unwrap_or_default(),
        // A JSON object; empty — every thread that did not continue another — is none.
        continued_from: serde_json::from_str(&row.get::<_, String>(28)?).ok(),
        workspace_scope: row.get::<_, i64>(29)? != 0,
        agent_id: row.get(30)?,
        focus_chain_id: row.get(31)?,
        paused: crate::chat_pause::Pause::parse(&row.get::<_, String>(32)?),
    })
}

/// Marks a conversation paused, or not (`None`) — see `crate::chat_pause`.
pub fn set_paused(conn: &Connection, id: &str, pause: Option<&crate::chat_pause::Pause>) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET paused = ?2 WHERE id = ?1",
        params![id, pause.map(crate::chat_pause::Pause::to_json).unwrap_or_default()],
    )?;
    Ok(())
}

fn map_message(row: &rusqlite::Row) -> rusqlite::Result<ChatMessageRow> {
    Ok(ChatMessageRow {
        id: row.get(0)?,
        conversation_id: row.get(1)?,
        turn: row.get(2)?,
        role: row.get(3)?,
        content: row.get(4)?,
        provider: row.get(5)?,
        model: row.get(6)?,
        engine_version: row.get(7)?,
        response_time_ms: row.get(8)?,
        is_error: row.get::<_, i64>(9)? != 0,
        is_cancelled: row.get::<_, i64>(10)? != 0,
        trace: row.get(11)?,
        outputs: row.get(12)?,
        created_at: row.get(13)?,
        engine_compaction: row.get(14)?,
    })
}

// ---------- groups ----------

/// Every folder, in the order the sidebar draws them, each with a live count of what is in it.
///
/// The count is a `LEFT JOIN` rather than a stored column: four different writers move a
/// conversation between groups (filing one, deleting one, deleting a group, branching a thread),
/// and a denormalised counter is a number one of them eventually forgets. Archived conversations
/// are excluded from the count, because the sidebar hides them by default and a folder reading "7"
/// while showing three rows is worse than one extra join over a few hundred rows.
///
/// # The order, which is four clauses and each of them earns its place
///
/// Archived to the bottom, pinned to the top, and **within each band the most recently used first**
/// — the same rule `list_conversations` has always followed, so the two halves of the sidebar no
/// longer disagree about what "first" means. A project's recency is the newest turn in any of its
/// live chats, falling back to when it was created, which is what puts a project you just made at
/// the top before it has any chats in it to be recent.
///
/// `sort_order` survives as a tiebreaker rather than as the sort. It only decides between two
/// projects whose last activity lands on the same microsecond, which in practice means two empty
/// ones created in the same breath; `created_at` settles anything after that so the list can never
/// come back in a different order for the same data.
pub fn list_groups(conn: &Connection) -> rusqlite::Result<Vec<ChatGroup>> {
    let mut stmt = conn.prepare(
        "SELECT g.id, g.name, g.color, g.sort_order, g.collapsed, g.instructions, g.created_at,
                COUNT(c.id) FILTER (WHERE c.archived_at IS NULL), g.pinned_at, g.archived_at
         FROM chat_groups g
         LEFT JOIN chat_conversations c ON c.group_id = g.id
         GROUP BY g.id
         ORDER BY g.archived_at IS NOT NULL,
                  g.pinned_at IS NULL,
                  COALESCE(MAX(c.updated_at) FILTER (WHERE c.archived_at IS NULL), g.created_at) DESC,
                  g.sort_order, g.created_at",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ChatGroup {
            id: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            sort_order: row.get(3)?,
            collapsed: row.get::<_, i64>(4)? != 0,
            instructions: row.get(5)?,
            created_at: row.get(6)?,
            conversation_count: row.get(7)?,
            pinned_at: row.get(8)?,
            archived_at: row.get(9)?,
        })
    })?;
    rows.collect()
}

/// Opens a folder at the end of the list.
pub fn create_group(conn: &Connection, name: &str, color: &str) -> rusqlite::Result<ChatGroup> {
    let id = Uuid::new_v4().to_string();
    let next: i64 = conn
        .query_row("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM chat_groups", [], |row| row.get(0))?;
    conn.execute(
        "INSERT INTO chat_groups (id, name, color, sort_order, collapsed, instructions, created_at)
         VALUES (?1, ?2, ?3, ?4, 0, '', ?5)",
        params![id, name, color, next, now()],
    )?;
    Ok(ChatGroup {
        id,
        name: name.to_string(),
        color: color.to_string(),
        sort_order: next,
        collapsed: false,
        instructions: String::new(),
        created_at: now(),
        conversation_count: 0,
        pinned_at: None,
        archived_at: None,
    })
}

/// One project, by id. Needed on the send path, where the conversation names a group and the group
/// carries the instructions that turn belongs to.
pub fn get_group(conn: &Connection, id: &str) -> rusqlite::Result<Option<ChatGroup>> {
    conn.query_row(
        "SELECT g.id, g.name, g.color, g.sort_order, g.collapsed, g.instructions, g.created_at,
                (SELECT COUNT(*) FROM chat_conversations c
                  WHERE c.group_id = g.id AND c.archived_at IS NULL), g.pinned_at, g.archived_at
         FROM chat_groups g WHERE g.id = ?1",
        params![id],
        |row| {
            Ok(ChatGroup {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
                sort_order: row.get(3)?,
                collapsed: row.get::<_, i64>(4)? != 0,
                instructions: row.get(5)?,
                created_at: row.get(6)?,
                conversation_count: row.get(7)?,
                pinned_at: row.get(8)?,
                archived_at: row.get(9)?,
            })
        },
    )
    .optional()
}

/// Rewrites a project's standing instructions.
///
/// Read fresh on every turn rather than copied onto its conversations, so editing them changes what
/// the existing chats are told next time they run. That is what the word implies — a snapshot taken
/// when a chat was created would leave older threads running on a version the user can see on
/// screen and cannot change.
pub fn set_group_instructions(conn: &Connection, id: &str, instructions: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_groups SET instructions = ?2 WHERE id = ?1",
        params![id, instructions],
    )?;
    Ok(())
}

pub fn rename_group(conn: &Connection, id: &str, name: &str, color: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_groups SET name = ?2, color = ?3 WHERE id = ?1",
        params![id, name, color],
    )?;
    Ok(())
}

pub fn set_group_collapsed(conn: &Connection, id: &str, collapsed: bool) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_groups SET collapsed = ?2 WHERE id = ?1",
        params![id, i64::from(collapsed)],
    )?;
    Ok(())
}

/// Removes a folder and returns its conversations to the ungrouped list.
///
/// The `UPDATE` is explicit rather than left to `ON DELETE SET NULL`, and it is not redundant: a
/// database upgraded from a build that predates folders has `group_id` added by `ALTER TABLE`,
/// which SQLite cannot give a foreign key. On those databases the constraint does not exist and
/// this statement is the *only* thing standing between deleting a folder and leaving every chat in
/// it pointing at a row that is gone — invisible in the sidebar, and unreachable.
///
/// Both statements in one transaction, so a folder cannot be removed while its chats still name it.
pub fn delete_group(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute("UPDATE chat_conversations SET group_id = NULL WHERE group_id = ?1", params![id])?;
    tx.execute("DELETE FROM chat_groups WHERE id = ?1", params![id])?;
    tx.commit()
}

/// Reorders the folders to exactly the sequence given.
pub fn reorder_groups(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (at, id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE chat_groups SET sort_order = ?2 WHERE id = ?1",
            params![id, at as i64],
        )?;
    }
    tx.commit()
}

/// Files a conversation under a folder, or returns it to the ungrouped list with `None`.
///
/// Does **not** bump `updated_at`: filing a thread is not working on it, the same rule
/// [`set_pinned`] and [`set_archived`] follow. Moving three chats into a folder should not reorder
/// the list they are being dragged out of.
pub fn set_conversation_group(
    conn: &Connection,
    conversation_id: &str,
    group_id: Option<&str>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET group_id = ?2 WHERE id = ?1",
        params![conversation_id, group_id],
    )?;
    Ok(())
}

// ---------- conversations ----------

/// Opens a thread.
///
/// `project_id` is `Option` and `None` is the ordinary case — a conversation bound to no
/// repository is what the chat workspace is *for*. The caller decides: the sidebar's "New chat"
/// passes `None` even when a repository is open, and only an explicit "chat about this repo"
/// passes a project.
///
/// No title. The row is named by its first user message through
/// [`autotitle_from_first_message`], because the alternatives are a modal before the first word or
/// a sidebar of rows all called "New chat".
#[allow(clippy::too_many_arguments)]
pub fn create_conversation(
    conn: &Connection,
    workspace_id: &str,
    project_id: Option<&str>,
    provider: &str,
    account_id: Option<&str>,
    model: &str,
    system_prompt: &str,
) -> rusqlite::Result<ChatConversation> {
    let id = Uuid::new_v4().to_string();
    let at = now();
    conn.execute(
        "INSERT INTO chat_conversations
             (id, workspace_id, project_id, title, provider, model, system_prompt,
              engine_session_id, pinned_at, archived_at, parent_conversation_id,
              branched_at_turn, created_at, updated_at, account_id)
         VALUES (?1, ?2, ?3, '', ?4, ?5, ?6, NULL, NULL, NULL, NULL, NULL, ?7, ?7, ?8)",
        params![id, workspace_id, project_id, provider, model, system_prompt, at, account_id],
    )?;
    // Read back rather than assembling the struct from the arguments: the row is the truth, and
    // this is the one place where a column default (`title`, the NULLs) would otherwise have to be
    // duplicated in Rust and kept in step with the schema by hand.
    get_conversation(conn, &id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// The `continued_from` column's text for `continuation`: empty for none, which is what the column
/// holds on every thread that did not continue another.
pub fn continuation_column(continuation: Option<&Continuation>) -> String {
    continuation.and_then(|continuation| serde_json::to_string(continuation).ok()).unwrap_or_default()
}

/// Opens a thread that continues `origin` on another engine — see
/// `chat_cmd::chat_continue_in_new_thread`. It carries `continuation` and nothing else: no message,
/// no session, no attachment. What it keeps of `origin` beyond that is where it lives — the
/// workspace, the repository it may work on, the project folder it is filed in — and the link back
/// (`parent_conversation_id`, which goes NULL if `origin` is deleted; this thread stays whole).
///
/// One transaction, so a failure leaves no half-made thread in the list.
pub fn continue_into(
    conn: &Connection,
    origin: &ChatConversation,
    provider: &str,
    account_id: Option<&str>,
    model: &str,
    continuation: &Continuation,
) -> rusqlite::Result<ChatConversation> {
    let tx = conn.unchecked_transaction()?;
    let thread = create_conversation(&tx, &origin.workspace_id, origin.project_id.as_deref(), provider, account_id, model, "")?;
    // A workspace chat continues as a workspace chat — with the whole workspace in reach and the
    // chain it was carrying on — and not as a Chat-app thread nobody's panel lists.
    tx.execute(
        "UPDATE chat_conversations SET parent_conversation_id = ?2, group_id = ?3, continued_from = ?4,
             workspace_scope = ?5, focus_chain_id = ?6 WHERE id = ?1",
        params![
            thread.id,
            origin.id,
            origin.group_id,
            continuation_column(Some(continuation)),
            origin.workspace_scope,
            origin.focus_chain_id
        ],
    )?;
    tx.commit()?;
    get_conversation(conn, &thread.id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// The sidebar's one query: **flat, global, pinned first, then most recently touched.**
///
/// No workspace parameter and no project parameter — see the module comment. The ordering is one
/// rule applied twice rather than two: within the pinned group and within the rest, the order is
/// `updated_at DESC`. Sorting the pinned group by `pinned_at` instead was the other candidate and
/// is worse in the case that matters — pinning is something a user does once, so a pinned-order
/// group freezes, and the thread they pinned *because* they are living in it drifts to the bottom
/// of it.
///
/// `include_archived` widens rather than switches: archiving is the user saying "not now", not
/// "delete", so an archived thread still has to be reachable — from search, and from a list that
/// was asked to show everything.
pub fn list_conversations(
    conn: &Connection,
    include_archived: bool,
) -> rusqlite::Result<Vec<ChatConversation>> {
    // Built rather than parameterised: a `WHERE` clause cannot be bound, and the only two
    // spellings are literals in this file.
    // Never a workspace chat: those live in their workspace's assistant panel (see
    // [`list_workspace_conversations`]), not in this flat list.
    let filter = if include_archived {
        "WHERE c.workspace_scope = 0 "
    } else {
        "WHERE c.workspace_scope = 0 AND c.archived_at IS NULL "
    };
    let sql = format!(
        "SELECT {CONVERSATION_COLUMNS} {CONVERSATION_FROM} {filter}\
         ORDER BY (c.pinned_at IS NULL), c.updated_at DESC"
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map([], map_conversation)?;
    rows.collect()
}

pub fn get_conversation(
    conn: &Connection,
    id: &str,
) -> rusqlite::Result<Option<ChatConversation>> {
    let sql =
        format!("SELECT {CONVERSATION_COLUMNS} {CONVERSATION_FROM} WHERE c.id = ?1");
    conn.query_row(&sql, params![id], map_conversation).optional()
}

// ---------- workspace chats (the assistant panel's) ----------

/// Opens a **workspace chat** under the id the panel minted for its tab — see
/// `crate::workspace_chat`. The id comes from the frontend because the tab exists (and is keyed by
/// it) before its first question creates this row. A UUID is required, so nothing a webview sends
/// can become an odd path segment or collide with a chat-workspace row's shape.
///
/// `agent_id` is written blank: the column stays from when an agent could be put in charge of one of
/// these chats, which it no longer can.
pub fn create_workspace_conversation(
    conn: &Connection,
    id: &str,
    workspace_id: &str,
    provider: &str,
    account_id: Option<&str>,
    model: &str,
    focus_chain_id: &str,
) -> rusqlite::Result<ChatConversation> {
    if Uuid::parse_str(id).is_err() {
        return Err(rusqlite::Error::InvalidParameterName(format!("not a conversation id: {id}")));
    }
    let at = now();
    conn.execute(
        "INSERT INTO chat_conversations
             (id, workspace_id, project_id, title, provider, model, system_prompt, created_at,
              updated_at, account_id, workspace_scope, agent_id, focus_chain_id)
         VALUES (?1, ?2, NULL, '', ?3, ?4, '', ?5, ?5, ?6, 1, '', ?7)",
        params![id, workspace_id, provider, model, at, account_id, focus_chain_id],
    )?;
    get_conversation(conn, id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// One workspace's chats, most recently touched first — the panel's history of them. Archived ones
/// included only when asked; nothing of the chat workspace's list ever shows here.
pub fn list_workspace_conversations(
    conn: &Connection,
    workspace_id: &str,
) -> rusqlite::Result<Vec<ChatConversation>> {
    let sql = format!(
        "SELECT {CONVERSATION_COLUMNS} {CONVERSATION_FROM}
         WHERE c.workspace_scope = 1 AND c.workspace_id = ?1 AND c.archived_at IS NULL
         ORDER BY (c.pinned_at IS NULL), c.updated_at DESC"
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(params![workspace_id], map_conversation)?;
    rows.collect()
}

/// Every conversation the chat workspace's own lists leave out — the workspace chats, archived or
/// not, in every workspace. What the startup sweep adds to [`list_conversations`]'s ids, or it
/// would take a workspace chat's images for an orphan's.
/// Every conversation stamped with `workspace_id` — its workspace chats and the chats started in it —
/// read before the workspace is deleted, so their folders can go with the rows the cascade takes.
pub fn conversation_ids_of_workspace(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare("SELECT id FROM chat_conversations WHERE workspace_id = ?1")?;
    let rows = statement.query_map(params![workspace_id], |row| row.get::<_, String>(0))?;
    rows.collect()
}

pub fn workspace_conversation_ids(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare("SELECT id FROM chat_conversations WHERE workspace_scope = 1")?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    rows.collect()
}

/// Records where the engine got to: the session it will be resumed under, and the model it
/// actually ran.
///
/// The model is written back rather than assumed because a CLI may pick for itself — an empty
/// `model` on the invocation means "engine's choice", and the transcript has to be able to say
/// which choice that was.
///
/// `context_tokens` is `None` for an engine that reported nothing, and `None` **keeps whatever was
/// already there** rather than clearing it. That is the difference between "this turn did not say"
/// and "this conversation has never been measured", and the meter draws them differently: the
/// previous turn's figure is stale by one exchange, which is a far better answer than a gauge that
/// empties itself every time a CLI is quiet about its usage.
///
/// **The provider and account are written with the token**, because a token only means something
/// to the pair that minted it. Writing the token alone was a latent bug: a turn that ran on
/// another engine than the row named (a per-turn override) left a token the row's own engine would
/// then try to resume.
pub fn update_session(
    conn: &Connection,
    id: &str,
    engine_session_id: Option<&str>,
    provider: &str,
    account_id: Option<&str>,
    model: &str,
    context_tokens: Option<i64>,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations
         SET engine_session_id = ?2, model = ?3, provider = ?6, account_id = ?7,
             context_tokens = COALESCE(?5, context_tokens), updated_at = ?4
         WHERE id = ?1",
        params![id, engine_session_id, model, now(), context_tokens, provider, account_id],
    )?;
    Ok(())
}

/// Sets the compression style every future answer in this conversation comes back in.
///
/// `""` turns it off. **The engine session is kept**, unlike a provider change or a compaction:
/// the style rides on each turn's message rather than on the system prompt (see
/// [`crate::caveman`]), so it takes effect on the very next question with nothing to re-establish
/// and nothing to replay. That is the whole reason it was built that way.
///
/// `updated_at` is bumped: this changes what every future answer looks like, which is work on the
/// conversation in the sense the sidebar's order means.
/// Stores which MCP servers this conversation switched on or off — a JSON object by server name,
/// written whole. Does not touch `updated_at`: a switch is not activity, and the sidebar sorts by it.
pub fn set_mcp_overrides(conn: &Connection, id: &str, overrides: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE chat_conversations SET mcp_overrides = ?2 WHERE id = ?1", params![id, overrides])?;
    Ok(())
}

pub fn set_caveman_level(conn: &Connection, id: &str, level: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET caveman_level = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, level, now()],
    )?;
    Ok(())
}

/// Files a summary of the turns up to `through_turn`, and **drops the engine's own memory of them**.
///
/// The second half is not a side effect, it is the point. Compacting a conversation whose engine
/// still holds the full session would achieve exactly nothing: the next turn would resume that
/// session, the summary would never be sent, and the context would go on growing while the UI
/// claimed it had been reduced. Clearing `engine_session_id` is what makes the next turn open a
/// fresh session — which is the one and only condition under which `chat_cmd::replayed_prefix`
/// sends anything at all, summary included.
///
/// So the two writes are one fact with two halves, and they belong in one statement: *what this
/// thread's earlier turns now say is this text, and nobody is holding a longer version of them.*
///
/// `context_tokens` goes back to NULL for the same reason, one step further on: it is a
/// measurement of a context that no longer exists. Leaving it would have the meter reporting
/// ninety thousand tokens on a thread whose whole point is that it no longer carries them, right
/// up until the next turn happened to run. Null sends the meter back to estimating, which counts
/// the summary and is therefore right immediately.
///
/// `updated_at` is bumped. Compacting is work done on the conversation — it costs a turn and it
/// changes what the next one will be told — so a thread that was just compacted belongs at the top
/// of the sidebar, unlike pinning or filing, which do not.
pub fn set_compaction(
    conn: &Connection,
    id: &str,
    summary: &str,
    through_turn: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations
         SET compacted_summary = ?2, compacted_through_turn = ?3,
             engine_session_id = NULL, context_tokens = NULL, updated_at = ?4
         WHERE id = ?1",
        params![id, summary, through_turn, now()],
    )?;
    Ok(())
}

/// Throws a summary away, so the whole transcript is replayed again.
///
/// The undo for the above, and it is a real one: nothing was deleted when the conversation was
/// compacted — every message is still its own row — so dropping the summary restores the full
/// context exactly. `context_tokens` is cleared here too, and for the mirror-image reason: whatever
/// was last measured described the *compacted* context, which is not the one being restored. The
/// session is dropped too: any session started since the compaction was seeded with the summary,
/// and resuming it would continue from the summary while the app believed it had gone back to the
/// full transcript. Without one, the next turn opens a fresh session and is sent the whole thing.
pub fn clear_compaction(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations
         SET compacted_summary = '', compacted_through_turn = NULL,
             engine_session_id = NULL, context_tokens = NULL, updated_at = ?2
         WHERE id = ?1",
        params![id, now()],
    )?;
    Ok(())
}

/// Re-points a conversation at a different engine, or at a different model on the same engine.
///
/// **Changing the provider drops `engine_session_id`, and that is the whole subtlety.** A resume
/// token is minted by one CLI and means nothing to another: handing Codex a session id Claude
/// issued is not a conversation that continues elsewhere, it is an argument the binary rejects.
/// So the token is cleared on a provider change and kept on a mere model change, where the same
/// CLI is still holding the same session. What the user sees either way is that the transcript is
/// intact — it is this app's rows, not the engine's memory — while the *engine* starts fresh, and
/// the first turn after a provider switch is a context transplant rather than a resume.
///
/// The commonest caller is not a person browsing the picker. It is a run that failed with "model
/// not found" and offered the ids it would have accepted: the user presses one, and this is what
/// makes that press stick past the next launch.
///
/// An **account** change drops the token for the same reason a provider change does: each account
/// keeps its sessions in its own directory (see `crate::ai_accounts`), so the new one has never
/// heard of it. `account_id` is `None` for the system account.
pub fn set_engine(
    conn: &Connection,
    id: &str,
    provider: &str,
    account_id: Option<&str>,
    model: &str,
) -> rusqlite::Result<()> {
    let current: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT provider, account_id FROM chat_conversations WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let switched = current
        .as_ref()
        .is_some_and(|(p, a)| p != provider || a.as_deref() != account_id);
    if switched {
        conn.execute(
            "UPDATE chat_conversations
             SET provider = ?2, model = ?3, account_id = ?5, engine_session_id = NULL, updated_at = ?4
             WHERE id = ?1",
            params![id, provider, model, now(), account_id],
        )?;
    } else {
        conn.execute(
            "UPDATE chat_conversations SET provider = ?2, model = ?3, account_id = ?5, updated_at = ?4 WHERE id = ?1",
            params![id, provider, model, now(), account_id],
        )?;
    }
    Ok(())
}

/// Sets how hard the model is asked to think, for every future turn of this conversation.
///
/// An empty string is a meaningful value and the default: it means no flag is sent, which leaves
/// whatever the user configured in the CLI itself in charge. Validation lives at the invocation
/// boundary in `ai::run` rather than here, so a level this build does not know about is stored and
/// simply not forwarded — a future version that learns it will start honouring the row.
pub fn set_effort(conn: &Connection, id: &str, effort: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET effort = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, effort, now()],
    )?;
    Ok(())
}

/// Marks a conversation as having something the user has not seen, or clears it.
///
/// Its own statement rather than a side effect of [`append_message`], because the two callers want
/// opposite things at the same moment: the backend sets the flag when an answer is persisted, and
/// the window that was *looking at* that conversation clears it immediately afterwards. Folding it
/// into the insert would leave the second caller with nothing to call.
///
/// Deliberately does not bump `updated_at`: reading a thread is not working on it, the same rule
/// [`set_pinned`] and [`set_archived`] follow.
pub fn set_unread(conn: &Connection, id: &str, unread: bool) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET unread = ?2 WHERE id = ?1",
        params![id, i64::from(unread)],
    )?;
    Ok(())
}

pub fn rename(conn: &Connection, id: &str, title: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE chat_conversations SET title = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, title, now()],
    )?;
    Ok(())
}

/// Deletes the thread and, by the table's `ON DELETE CASCADE`, every message in it.
///
/// The cascade is in the schema rather than in a second statement here on purpose: it is the one
/// deletion in this file that must be atomic under every path, including a future caller that
/// deletes through a different statement.
pub fn delete_conversation(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM chat_conversations WHERE id = ?1", params![id])?;
    crate::chat_iteration::forget(conn, id)?;
    Ok(())
}

/// Files what a workspace chat's turn changed — JSON `[{"repo", "path", "id", "paths"}]`, see
/// `migrations::add_chat_turn_checkpoints`.
pub fn set_turn_checkpoints(conn: &Connection, message_id: &str, conversation_id: &str, checkpoints: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO chat_turn_checkpoints (message_id, conversation_id, checkpoints) VALUES (?1, ?2, ?3)",
        params![message_id, conversation_id, checkpoints],
    )?;
    Ok(())
}

/// What a workspace chat's turn carried besides its text, filed on the assistant message's row
/// (`chat_messages.notes`, see `migrations::add_notes_to_chat_messages`). Empty parts are omitted
/// from the JSON; a turn with nothing to note files nothing.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TurnNotes {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub context: Vec<crate::context::ContextSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<crate::ai::AiUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unprotected_dirs: Vec<String>,
    /// On a question: the files it was asked with — what the chips under it showed live, so a
    /// reloaded conversation shows them too (and «Regenerar» can send them again).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<QuestionFile>,
    /// On a question: the skill picked for it in the composer, by name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
}

/// One file a question carried: the staged copy's id in the conversation's folder, its name, where
/// it is, and whether it was offered as an image.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QuestionFile {
    pub id: String,
    pub name: String,
    pub path: String,
    pub is_image: bool,
}

impl TurnNotes {
    pub fn is_empty(&self) -> bool {
        self.context.is_empty()
            && self.usage.is_none()
            && self.unprotected_dirs.is_empty()
            && self.files.is_empty()
            && self.skill.is_none()
    }
}

/// Files a turn's notes on its message. A no-op for empty notes, and for a message that was never
/// written (the UPDATE matches nothing).
pub fn set_message_notes(conn: &Connection, message_id: &str, notes: &TurnNotes) -> rusqlite::Result<()> {
    if notes.is_empty() {
        return Ok(());
    }
    let json = serde_json::to_string(notes).unwrap_or_default();
    conn.execute("UPDATE chat_messages SET notes = ?2 WHERE id = ?1", params![message_id, json])?;
    Ok(())
}

/// Every message of a conversation that has notes, by message id. A row whose JSON no longer parses
/// is skipped rather than failing the whole transcript.
pub fn message_notes(conn: &Connection, conversation_id: &str) -> rusqlite::Result<std::collections::HashMap<String, TurnNotes>> {
    let mut stmt = conn.prepare("SELECT id, notes FROM chat_messages WHERE conversation_id = ?1 AND notes IS NOT NULL")?;
    let rows = stmt.query_map(params![conversation_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?;
    let mut out = std::collections::HashMap::new();
    for row in rows {
        let (id, json) = row?;
        if let Ok(notes) = serde_json::from_str::<TurnNotes>(&json) {
            out.insert(id, notes);
        }
    }
    Ok(out)
}

/// Every turn of a conversation that changed something, as `(message id, checkpoints JSON)`.
pub fn turn_checkpoints(conn: &Connection, conversation_id: &str) -> rusqlite::Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare("SELECT message_id, checkpoints FROM chat_turn_checkpoints WHERE conversation_id = ?1")?;
    let rows = stmt.query_map(params![conversation_id], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

/// Neither this nor [`set_archived`] touches `updated_at` — filing a thread is not working on it,
/// and a pin that reordered the list under the user's cursor would be a surprise every time.
pub fn set_pinned(conn: &Connection, id: &str, pinned: bool) -> rusqlite::Result<()> {
    let at = if pinned { Some(now()) } else { None };
    conn.execute(
        "UPDATE chat_conversations SET pinned_at = ?2 WHERE id = ?1",
        params![id, at],
    )?;
    Ok(())
}

/// Pins a folder, or unpins it. The mirror of [`set_pinned`] one level up.
pub fn set_group_pinned(conn: &Connection, id: &str, pinned: bool) -> rusqlite::Result<()> {
    let at = if pinned { Some(now()) } else { None };
    conn.execute("UPDATE chat_groups SET pinned_at = ?2 WHERE id = ?1", params![id, at])?;
    Ok(())
}

/// Archives a folder, or brings it back.
///
/// **The conversations inside are untouched**, which is the difference between this and deleting
/// the folder — they keep their `group_id`, so restoring puts the folder back with everything in
/// it. The list is what hides; nothing moves.
pub fn set_group_archived(conn: &Connection, id: &str, archived: bool) -> rusqlite::Result<()> {
    let at = if archived { Some(now()) } else { None };
    conn.execute("UPDATE chat_groups SET archived_at = ?2 WHERE id = ?1", params![id, at])?;
    Ok(())
}

pub fn set_archived(conn: &Connection, id: &str, archived: bool) -> rusqlite::Result<()> {
    let at = if archived { Some(now()) } else { None };
    conn.execute(
        "UPDATE chat_conversations SET archived_at = ?2 WHERE id = ?1",
        params![id, at],
    )?;
    Ok(())
}

// ---------- messages ----------

/// The transcript, oldest first. `with_trace` decides whether the heaviest column in the schema
/// crosses the wire at all — see the module comment.
///
/// Ordered by `turn` and then by `created_at`, not by `turn` alone: the user message and the
/// assistant reply of one exchange deliberately share a turn number (that is what makes "branch at
/// turn N" expressible), so the tiebreak is what keeps the question above its answer.
pub fn list_messages(
    conn: &Connection,
    conversation_id: &str,
    with_trace: bool,
) -> rusqlite::Result<Vec<ChatMessageRow>> {
    let columns = if with_trace { MESSAGE_COLUMNS } else { MESSAGE_COLUMNS_NO_TRACE };
    let sql = format!(
        "SELECT {columns} FROM chat_messages WHERE conversation_id = ?1 \
         ORDER BY turn, created_at"
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(params![conversation_id], map_message)?;
    rows.collect()
}

/// What the user asked in a conversation — the questions' text and nothing else, oldest first.
///
/// For [`crate::commands::chat_attach::chat_list_staged_attachments`], which tells a file still
/// waiting in the composer from one already sent by whether a question names it: a turn with files
/// writes their paths into the question's own row (see `chat_send`). One column rather than
/// [`list_messages`], because a long transcript's answers are most of its bytes and none of them
/// are read.
pub fn user_message_contents(conn: &Connection, conversation_id: &str) -> rusqlite::Result<Vec<String>> {
    let mut statement = conn.prepare(
        "SELECT content FROM chat_messages WHERE conversation_id = ?1 AND role = 'user' \
         ORDER BY turn, created_at",
    )?;
    let rows = statement.query_map(params![conversation_id], |row| row.get::<_, String>(0))?;
    rows.collect()
}

/// Writes one message and bumps its conversation's `updated_at`.
///
/// Both statements or neither: a message stored under a thread whose `updated_at` still points at
/// yesterday is a thread the sidebar buries, which is the same to the user as having lost it. A
/// transaction rather than trusting two `execute` calls to both land, because the second one can
/// fail on its own (the conversation deleted between the two, from another window).
///
/// The message is taken whole rather than as fifteen parameters: the caller has already built the
/// row — it holds the run's timing, the engine's version string and the trace — and a signature
/// that long is one where two `Option<String>` arguments get swapped without the compiler
/// noticing.
pub fn append_message(conn: &Connection, msg: &ChatMessageRow) -> rusqlite::Result<()> {
    let at = now();
    conn.execute(
        "INSERT INTO chat_messages
             (id, conversation_id, turn, role, content, provider, model, engine_version,
              response_time_ms, is_error, is_cancelled, trace, outputs, created_at, engine_compaction)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
        params![
            msg.id,
            msg.conversation_id,
            msg.turn,
            msg.role,
            msg.content,
            msg.provider,
            msg.model,
            msg.engine_version,
            msg.response_time_ms,
            i64::from(msg.is_error),
            i64::from(msg.is_cancelled),
            msg.trace,
            msg.outputs,
            if msg.created_at.is_empty() { at.clone() } else { msg.created_at.clone() },
            msg.engine_compaction,
        ],
    )?;
    conn.execute(
        "UPDATE chat_conversations SET updated_at = ?2 WHERE id = ?1",
        params![msg.conversation_id, at],
    )?;
    Ok(())
}

/// The turn a stored message belongs to, `None` when there is no such message in that conversation.
pub fn message_turn(conn: &Connection, conversation_id: &str, message_id: &str) -> rusqlite::Result<Option<i64>> {
    conn.query_row(
        "SELECT turn FROM chat_messages WHERE id = ?1 AND conversation_id = ?2",
        params![message_id, conversation_id],
        |row| row.get(0),
    )
    .optional()
}

/// «Editar y reenviar»: drops every message from `turn` on — the edited question, its answer and all
/// that followed — together with what hung off them, and leaves the conversation in the state where
/// the next question replays the survivors instead of resuming an engine session that still holds
/// the removed turns. Returns how many messages were removed.
///
/// One transaction: a half-truncated thread (rows gone, session still pointing at them) would answer
/// from memory of turns the transcript no longer shows.
///
/// - `chat_turn_checkpoints` goes with its messages (also by cascade, but not relying on
///   `foreign_keys` being on). The files those turns wrote are NOT reverted; only the per-turn
///   review that offered to undo them is lost.
/// - The engine session and the measured context are dropped, like `/clear`: the session's history
///   contains the removed turns and no CLI can rewind it.
/// - A compaction summary that covers a removed turn is dropped (it summarised them); one that ends
///   before `turn` stays, and the replay keeps using it.
/// - `context_resets`: a `/clear` waiting at `turn` still precedes the question that will be asked
///   in its place, so it is kept and re-pointed at the turn that question will take; every other
///   reset at or after `turn` described the removed turns and goes.
pub fn truncate_from_turn(conn: &Connection, conversation_id: &str, turn: i64) -> rusqlite::Result<usize> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "DELETE FROM chat_turn_checkpoints WHERE message_id IN
             (SELECT id FROM chat_messages WHERE conversation_id = ?1 AND turn >= ?2)",
        params![conversation_id, turn],
    )?;
    let removed = tx.execute(
        "DELETE FROM chat_messages WHERE conversation_id = ?1 AND turn >= ?2",
        params![conversation_id, turn],
    )?;
    let next = next_turn(&tx, conversation_id)?;
    let (resets_json, through): (String, Option<i64>) = tx.query_row(
        "SELECT context_resets, compacted_through_turn FROM chat_conversations WHERE id = ?1",
        params![conversation_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let mut resets: Vec<crate::db::models::ContextReset> = serde_json::from_str(&resets_json).unwrap_or_default();
    let mut waiting_clear = false;
    resets.retain(|reset| {
        if reset.turn < turn {
            return true;
        }
        waiting_clear |= reset.turn == turn && reset.reason == "clear";
        false
    });
    if waiting_clear {
        resets.push(crate::db::models::ContextReset { turn: next, reason: "clear".to_string(), provider: None, account_id: None });
    }
    let compaction_stale = through.is_some_and(|through| through >= turn);
    tx.execute(
        "UPDATE chat_conversations SET engine_session_id = NULL, context_tokens = NULL, context_resets = ?2,
             compacted_summary = CASE WHEN ?3 THEN '' ELSE compacted_summary END,
             compacted_through_turn = CASE WHEN ?3 THEN NULL ELSE compacted_through_turn END,
             updated_at = ?4
         WHERE id = ?1",
        params![
            conversation_id,
            if resets.is_empty() { String::new() } else { serde_json::to_string(&resets).unwrap_or_default() },
            compaction_stale,
            now()
        ],
    )?;
    let last: Option<String> =
        tx.query_row("SELECT MAX(created_at) FROM chat_messages WHERE conversation_id = ?1", params![conversation_id], |row| row.get(0))?;
    crate::chat_iteration::truncate(&tx, conversation_id, last.as_deref())?;
    tx.commit()?;
    Ok(removed)
}

/// The number the next exchange writes its two messages under.
///
/// `MAX + 1` and not `COUNT`, because a turn holds two rows and because deleting a message (an
/// edit that removed one, a branch that trimmed a tail) must not make the next turn collide with a
/// number already used. An empty conversation starts at 0.
pub fn next_turn(conn: &Connection, conversation_id: &str) -> rusqlite::Result<i64> {
    let highest: Option<i64> = conn.query_row(
        "SELECT MAX(turn) FROM chat_messages WHERE conversation_id = ?1",
        params![conversation_id],
        |row| row.get(0),
    )?;
    Ok(highest.map_or(0, |t| t + 1))
}

// ---------- search ----------

/// One hit per conversation, over titles and message bodies.
///
/// `LIKE` with an explicit `ESCAPE`, so a user searching for `100%` or `api_key` searches for
/// those characters rather than for a wildcard that matches everything. SQLite's `LIKE` folds case
/// for ASCII only — searching `ACCIÓN` will not find `acción` — which is a real limitation in a
/// half-Spanish app and a deliberate one here: `note_queries::search_notes` solves it by reading
/// every body into Rust and folding per character, which is affordable over a few hundred notes of
/// a few kilobytes and is not affordable over a corpus whose rows carry 600 KB traces. If this
/// becomes the complaint it may become, the fix is an FTS5 shadow table behind this same
/// signature, not a full scan.
///
/// The snippet comes from the matching message when one matched and from the title otherwise, so a
/// result row always shows *why* it is a result.
pub fn search(
    conn: &Connection,
    query: &str,
    limit: u32,
) -> rusqlite::Result<Vec<ChatSearchHit>> {
    let needle = query.trim();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let pattern = format!("%{}%", escape_like(needle));

    let mut statement = conn.prepare(
        "SELECT c.id, c.title,
                (SELECT m.content FROM chat_messages m
                  WHERE m.conversation_id = c.id AND m.content LIKE ?1 ESCAPE '\\'
                  ORDER BY m.turn, m.created_at LIMIT 1)
         FROM chat_conversations c
         WHERE c.workspace_scope = 0
           AND (c.title LIKE ?1 ESCAPE '\\'
                OR EXISTS (SELECT 1 FROM chat_messages m
                            WHERE m.conversation_id = c.id AND m.content LIKE ?1 ESCAPE '\\'))
         ORDER BY (c.pinned_at IS NULL), c.updated_at DESC
         LIMIT ?2",
    )?;
    let rows = statement.query_map(params![pattern, limit], |row| {
        let title: String = row.get(1)?;
        let body: Option<String> = row.get(2)?;
        let snippet = match body {
            Some(content) => snippet_around(&content, needle),
            None => title.clone(),
        };
        Ok(ChatSearchHit { conversation_id: row.get(0)?, title, snippet })
    })?;
    rows.collect()
}

/// `%`, `_` and the escape character itself, neutralised. Without this a bare `%` typed into the
/// search box matches every conversation in the database.
fn escape_like(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// A window of `content` around the first ASCII-case-insensitive occurrence of `needle`.
///
/// Sliced on `char` boundaries, never on bytes: a body with an accented letter before the match
/// would otherwise panic on a byte index that lands mid-codepoint, and half the strings in this
/// app are Spanish. Falls back to the head of the body when the match cannot be located — which
/// happens exactly when `LIKE` folded a case this function does not, and a first line is a better
/// answer there than an empty snippet.
fn snippet_around(content: &str, needle: &str) -> String {
    let chars: Vec<char> = content.chars().collect();
    let lowered: String = content.to_lowercase();
    let wanted = needle.to_lowercase();

    let found = lowered.find(&wanted).map(|byte_offset| lowered[..byte_offset].chars().count());
    let Some(start_of_match) = found else {
        return chars.iter().take(SNIPPET_PAD * 2).collect();
    };

    let from = start_of_match.saturating_sub(SNIPPET_PAD);
    let to = (start_of_match + wanted.chars().count() + SNIPPET_PAD).min(chars.len());
    chars[from..to].iter().collect()
}

// ---------- naming ----------

/// Names an unnamed thread after its first user message.
///
/// A no-op once the thread has a title, including one the user typed — a rename must survive the
/// next turn, and this runs after every one of them.
///
/// Truncation is on a **word boundary**, because the alternative reads as broken: a sidebar row
/// saying "Por qué el despliegue de produc…" is a sentence cut short, and one saying "Por qué el
/// despliegue de" is a phrase. The boundary is only honoured when there is one late enough to be
/// worth it (past two thirds of the budget); a first "word" longer than the whole limit — a pasted
/// URL, a stack frame — is cut where it is rather than losing the row to a title of nothing.
pub fn autotitle_from_first_message(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    let current: Option<String> = conn
        .query_row("SELECT title FROM chat_conversations WHERE id = ?1", params![id], |row| {
            row.get(0)
        })
        .optional()?;
    match current {
        Some(title) if title.trim().is_empty() => {}
        // Either already named, or the conversation is gone. Both are "nothing to do".
        _ => return Ok(()),
    }

    let Some(source) = first_question(conn, id)? else { return Ok(()) };

    let title = truncate_on_word(source.trim(), TITLE_CHARS);
    if title.is_empty() {
        return Ok(());
    }
    // Not `rename`: naming a thread is a consequence of the turn that was just written, so it must
    // not move the thread in a list the turn has already ordered correctly.
    conn.execute(
        "UPDATE chat_conversations SET title = ?2 WHERE id = ?1",
        params![id, title],
    )?;
    Ok(())
}

/// The thread's first question, as stored — what its automatic name is cut from.
fn first_question(conn: &Connection, id: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT content FROM chat_messages WHERE conversation_id = ?1 AND role = 'user'
         ORDER BY turn, created_at LIMIT 1",
        params![id],
        |row| row.get(0),
    )
    .optional()
}

/// Whether a thread has any message at all — once it has, its provider is settled (see
/// `chat_cmd::chat_set_engine`).
pub fn has_messages(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_messages WHERE conversation_id = ?1)",
        params![id],
        |row| row.get(0),
    )
}

/// Whether a thread is still called what [`autotitle_from_first_message`] called it — or nothing —
/// rather than a name somebody typed or a model wrote.
fn has_automatic_title(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let current: Option<String> = conn
        .query_row("SELECT title FROM chat_conversations WHERE id = ?1", params![id], |row| row.get(0))
        .optional()?;
    let Some(current) = current else { return Ok(false) };
    if current.trim().is_empty() {
        return Ok(true);
    }
    let automatic = first_question(conn, id)?.map(|source| truncate_on_word(source.trim(), TITLE_CHARS));
    Ok(automatic.as_deref() == Some(current.as_str()))
}

/// Whether a thread is waiting for the title a model writes from its first question (see
/// `crate::chat_title`): its first answer has just been filed — exactly one so far — and it still
/// has its automatic name. Read right after an answer is written, so no later turn asks again, and
/// a thread whose first turn failed asks when its first answer does land.
pub fn awaits_written_title(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let answered: i64 = conn.query_row(
        "SELECT COUNT(*) FROM chat_messages
         WHERE conversation_id = ?1 AND role = 'assistant' AND is_error = 0 AND is_cancelled = 0",
        params![id],
        |row| row.get(0),
    )?;
    Ok(answered == 1 && has_automatic_title(conn, id)?)
}

/// Gives a thread the title a model wrote from its first question, in place of its automatic name.
///
/// Only while it still has that name: the title lands seconds after the answer, and a rename typed
/// in between is the user's and stays. Like the automatic name, it does not move the thread in the
/// list.
pub fn retitle_if_automatic(conn: &Connection, id: &str, title: &str) -> rusqlite::Result<bool> {
    if !has_automatic_title(conn, id)? {
        return Ok(false);
    }
    let changed = conn.execute("UPDATE chat_conversations SET title = ?2 WHERE id = ?1", params![id, title])?;
    Ok(changed > 0)
}

// ---------- moving in from the assistant panel ----------

/// What a repository conversation brings when it moves here — see [`move_from_panel`].
pub struct PanelMove<'a> {
    pub conversation_id: &'a str,
    pub project_id: &'a str,
    pub workspace_id: &'a str,
    /// The name it had in the panel, typed or written by a model; `None` names it the way a thread
    /// here is named, after its first question.
    pub title: Option<&'a str>,
    pub provider: &'a str,
    pub model: &'a str,
    pub account_id: Option<&'a str>,
    /// The engine session to resume — only when the engine and the account are the ones it lives
    /// under.
    pub engine_session_id: Option<&'a str>,
    /// The repository's MCP switches from the panel, which become this thread's own.
    pub mcp_overrides: &'a str,
    /// Where its context started again — its `/clear`s and its changes of account — in turn order.
    pub context_resets: &'a [ContextReset],
    /// Its exchanges, oldest first, as `activity_log` holds them — the questions already pointing at
    /// the images' new folder.
    pub turns: &'a [ActivityLogEntry],
}

/// Moves a conversation from the assistant panel's repository chat into this workspace: all of it,
/// once, in one transaction. The thread is written here and its rows leave `activity_log` and
/// `conversation_titles` in the same commit, so it is never in both places and never in neither.
///
/// It keeps its id and its repository — `project_id`, so its turns still run in that working copy
/// and may edit it — and, when the caller says so, the engine's session: Claude Code keeps one per
/// working directory and per login, both unchanged, so the next turn resumes where the panel left
/// off. Each stored exchange becomes the two messages a turn is here, with its timestamp, engine,
/// timing and trace.
///
/// `moved_at` and `moved_through_turn` say where it came from, and `updated_at` is now: it has just
/// arrived, so it goes to the top of the list.
pub fn move_from_panel(conn: &Connection, moving: &PanelMove) -> rusqlite::Result<ChatConversation> {
    let at = now();
    let created = moving.turns.first().map_or(at.as_str(), |turn| turn.created_at.as_str());
    let title = match moving.title {
        Some(title) if !title.trim().is_empty() => title.to_string(),
        _ => moving.turns.first().map(|turn| truncate_on_word(turn.question.trim(), TITLE_CHARS)).unwrap_or_default(),
    };
    let through = moving.turns.len() as i64 - 1;

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO chat_conversations
             (id, workspace_id, project_id, title, provider, model, system_prompt, engine_session_id,
              pinned_at, archived_at, parent_conversation_id, branched_at_turn, created_at, updated_at,
              account_id, mcp_overrides, moved_at, moved_through_turn, context_resets)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7, NULL, NULL, NULL, NULL, ?8, ?9, ?10, ?11, ?9, ?12, ?13)",
        params![
            moving.conversation_id,
            moving.workspace_id,
            moving.project_id,
            title,
            moving.provider,
            moving.model,
            moving.engine_session_id,
            created,
            at,
            moving.account_id,
            moving.mcp_overrides,
            through,
            if moving.context_resets.is_empty() {
                String::new()
            } else {
                serde_json::to_string(moving.context_resets).unwrap_or_default()
            },
        ],
    )?;
    for (turn, entry) in (0_i64..).zip(moving.turns) {
        let question = ChatMessageRow {
            id: Uuid::new_v4().to_string(),
            conversation_id: moving.conversation_id.to_string(),
            turn,
            role: "user".to_string(),
            content: entry.question.clone(),
            provider: entry.provider.clone(),
            model: None,
            engine_version: None,
            response_time_ms: None,
            is_error: false,
            is_cancelled: false,
            trace: None,
            outputs: None,
            created_at: entry.created_at.clone(),
            engine_compaction: None,
        };
        append_message(&tx, &question)?;
        append_message(
            &tx,
            &ChatMessageRow {
                id: Uuid::new_v4().to_string(),
                role: "assistant".to_string(),
                content: entry.answer.clone(),
                model: entry.model.clone(),
                engine_version: entry.engine_version.clone(),
                response_time_ms: entry.response_time_ms,
                is_error: entry.is_error,
                trace: entry.trace.clone(),
                ..question
            },
        )?;
    }
    tx.execute(
        "DELETE FROM activity_log WHERE project_id = ?1 AND session_id = ?2",
        params![moving.project_id, moving.conversation_id],
    )?;
    tx.execute("DELETE FROM conversation_titles WHERE session_id = ?1", params![moving.conversation_id])?;
    tx.execute("DELETE FROM conversation_resets WHERE session_id = ?1", params![moving.conversation_id])?;
    // Its compaction is the panel's own and does not travel: the thread is told in full where it
    // lands, and compacts there by that chat's rules.
    tx.execute("DELETE FROM conversation_compactions WHERE session_id = ?1", params![moving.conversation_id])?;
    // `append_message` stamped every row's own moment; the thread arrived now.
    tx.execute(
        "UPDATE chat_conversations SET updated_at = ?2 WHERE id = ?1",
        params![moving.conversation_id, at],
    )?;
    tx.commit()?;
    get_conversation(conn, moving.conversation_id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// See [`autotitle_from_first_message`]. Collapses whitespace first, so a message that begins with
/// a fenced block or a hard-wrapped paragraph produces one line rather than a title with newlines
/// in it.
pub(crate) fn truncate_on_word(text: &str, limit: usize) -> String {
    let flattened = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let chars: Vec<char> = flattened.chars().collect();
    if chars.len() <= limit {
        return flattened;
    }
    let cut: String = chars[..limit].iter().collect();
    match cut.rfind(' ') {
        Some(space) if space * 3 >= limit * 2 => cut[..space].trim_end().to_string(),
        _ => cut,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One workspace, `w1`, and one project in it, `p1` — the project is here for the orphaning
    /// test, and is deliberately *not* what most conversations in these tests are bound to.
    fn seeded() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        super::super::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                 VALUES ('w1', 'Flow', 'book', '#111', 0, '2026-01-01T00:00:00+00:00');
             INSERT INTO projects (id, workspace_id, name, local_path, color, icon, sort_order,
                                   created_at)
                 VALUES ('p1', 'w1', 'api', '/tmp/api', '#222', 'folder', 0,
                         '2026-01-01T00:00:00+00:00');",
        )
        .unwrap();
        conn
    }

    /// «Pausar» in a repository's assistant: one mark per conversation, due once its time comes.
    #[test]
    fn a_repository_conversation_pause_is_kept_until_cleared_and_due_on_time() {
        let conn = seeded();
        use crate::db::queries::{panel_pause, panel_pauses_due, set_panel_pause};
        assert!(panel_pause(&conn, "conv-1").unwrap().is_none());
        let pause = crate::chat_pause::Pause { at: "t".into(), pending: vec![], resume_at: 0, session: Some("s-1".into()), limit: None };
        set_panel_pause(&conn, "p1", "conv-1", Some(&pause)).unwrap();
        assert_eq!(panel_pause(&conn, "conv-1").unwrap(), Some(pause.clone()));
        assert!(panel_pauses_due(&conn, 1_000).unwrap().is_empty(), "not armed: waits for the user");
        set_panel_pause(&conn, "p1", "conv-1", Some(&crate::chat_pause::Pause { resume_at: 500, ..pause })).unwrap();
        assert!(panel_pauses_due(&conn, 400).unwrap().is_empty(), "not yet");
        assert_eq!(panel_pauses_due(&conn, 1_000).unwrap(), vec![("p1".to_string(), "conv-1".to_string())]);
        set_panel_pause(&conn, "", "conv-1", None).unwrap();
        assert!(panel_pause(&conn, "conv-1").unwrap().is_none());
    }

    /// «Pausar»: the mark is stored with the row, read back with it, and cleared to nothing.
    #[test]
    fn a_pause_is_kept_with_its_conversation_until_cleared() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        assert!(chat.paused.is_none(), "a new chat is not paused");
        let pause = crate::chat_pause::Pause { at: "2026-12-08T11:42:00Z".into(), pending: vec!["revisar auth".into()], resume_at: 42, session: None, limit: None };
        set_paused(&conn, &chat.id, Some(&pause)).unwrap();
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().paused, Some(pause));
        set_paused(&conn, &chat.id, None).unwrap();
        assert!(get_conversation(&conn, &chat.id).unwrap().unwrap().paused.is_none());
    }

    /// Removing a repository leaves the workspace's chats where they were; deleting the workspace
    /// takes them, messages and all — nothing of it is left to list.
    #[test]
    fn a_workspace_chat_outlives_its_repositories_and_goes_with_its_workspace() {
        let conn = seeded();
        let id = Uuid::new_v4().to_string();
        create_workspace_conversation(&conn, &id, "w1", "claude", None, "", "").unwrap();
        conn.execute(
            "INSERT INTO chat_messages (id, conversation_id, turn, role, content, created_at) VALUES ('m1', ?1, 1, 'user', 'hola', '2026-01-01T00:00:00+00:00')",
            params![id],
        )
        .unwrap();
        crate::db::queries::delete_project(&conn, "p1").unwrap();
        assert_eq!(list_workspace_conversations(&conn, "w1").unwrap().len(), 1, "removing a repository keeps the chat");
        assert_eq!(conversation_ids_of_workspace(&conn, "w1").unwrap(), vec![id.clone()]);

        crate::db::queries::delete_workspace(&conn, "w1").unwrap();
        assert!(conversation_ids_of_workspace(&conn, "w1").unwrap().is_empty());
        let messages: i64 = conn.query_row("SELECT COUNT(*) FROM chat_messages WHERE conversation_id = ?1", params![id], |r| r.get(0)).unwrap();
        assert_eq!(messages, 0, "its messages go too");
    }

    #[test]
    fn workspace_chats_stay_out_of_the_chat_workspace() {
        let conn = seeded();
        let plain = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        let id = Uuid::new_v4().to_string();
        let scoped = create_workspace_conversation(&conn, &id, "w1", "claude", None, "opus", "chain-9").unwrap();
        assert!(scoped.workspace_scope);
        assert_eq!(scoped.id, id);
        assert_eq!(scoped.agent_id, "");
        assert_eq!(scoped.focus_chain_id, "chain-9");
        assert!(scoped.project_id.is_none());

        // The chat workspace's list and search never see it…
        let listed: Vec<String> = list_conversations(&conn, true).unwrap().into_iter().map(|c| c.id).collect();
        assert_eq!(listed, vec![plain.id.clone()]);
        append_message(&conn, &user_message(&scoped.id, 0, "needle in the workspace")).unwrap();
        append_message(&conn, &user_message(&plain.id, 0, "needle in the chat")).unwrap();
        let hits: Vec<String> = search(&conn, "needle", 10).unwrap().into_iter().map(|h| h.conversation_id).collect();
        assert_eq!(hits, vec![plain.id.clone()]);

        // …and the panel's list is exactly that workspace's.
        let mine: Vec<String> = list_workspace_conversations(&conn, "w1").unwrap().into_iter().map(|c| c.id).collect();
        assert_eq!(mine, vec![scoped.id.clone()]);
        assert!(list_workspace_conversations(&conn, "elsewhere").unwrap().is_empty());

        // The attachment sweep still knows it is alive.
        assert_eq!(workspace_conversation_ids(&conn).unwrap(), vec![scoped.id.clone()]);
    }

    #[test]
    fn a_workspace_chat_id_must_be_a_uuid() {
        let conn = seeded();
        assert!(create_workspace_conversation(&conn, "../../etc", "w1", "claude", None, "", "").is_err());
    }

    fn user_message(conversation_id: &str, turn: i64, content: &str) -> ChatMessageRow {
        ChatMessageRow {
            id: Uuid::new_v4().to_string(),
            conversation_id: conversation_id.to_string(),
            turn,
            role: "user".into(),
            content: content.into(),
            provider: None,
            model: None,
            engine_version: None,
            response_time_ms: None,
            is_error: false,
            is_cancelled: false,
            trace: None,
            outputs: None,
            created_at: String::new(),
            engine_compaction: None,
        }
    }

    fn assistant_message(
        conversation_id: &str,
        turn: i64,
        content: &str,
        trace: Option<&str>,
    ) -> ChatMessageRow {
        ChatMessageRow {
            role: "assistant".into(),
            provider: Some("claude".into()),
            model: Some("sonnet".into()),
            trace: trace.map(str::to_string),
            ..user_message(conversation_id, turn, content)
        }
    }

    /// The folder list's own contract, which is three sorts in one `ORDER BY` and therefore the
    /// place a silent mistake would live: pinned above plain, archived below both, and the user's
    /// own `sort_order` deciding within each band rather than being overruled by it.
    #[test]
    fn folders_sort_pinned_first_and_archived_last() {
        let conn = seeded();
        create_group(&conn, "plain", "").unwrap();
        let pinned = create_group(&conn, "pinned", "").unwrap();
        let shelved = create_group(&conn, "shelved", "").unwrap();
        // Created in that order, so `sort_order` alone would list them plain, pinned, shelved.
        set_group_pinned(&conn, &pinned.id, true).unwrap();
        set_group_archived(&conn, &shelved.id, true).unwrap();

        let names: Vec<String> = list_groups(&conn).unwrap().into_iter().map(|g| g.name).collect();
        assert_eq!(names, ["pinned", "plain", "shelved"]);
    }

    /// Recency, which is now the sort and not a tiebreaker: the project whose chat was last spoken
    /// to comes first, and a project with no chats at all falls back to when it was made.
    ///
    /// `sort_order` runs the other way here on purpose — the projects are created in the order
    /// that would produce the *opposite* list — so a regression to the old manual sort fails this
    /// instead of passing by coincidence.
    #[test]
    fn projects_sort_by_their_last_conversation() {
        let conn = seeded();
        let first = create_group(&conn, "first", "").unwrap();
        let second = create_group(&conn, "second", "").unwrap();
        let third = create_group(&conn, "third", "").unwrap();

        for (group, at) in [
            (&first, "2026-01-03T00:00:00+00:00"),
            (&second, "2026-01-01T00:00:00+00:00"),
            (&third, "2026-01-02T00:00:00+00:00"),
        ] {
            let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
            set_conversation_group(&conn, &chat.id, Some(&group.id)).unwrap();
            conn.execute(
                "UPDATE chat_conversations SET updated_at = ?2 WHERE id = ?1",
                params![chat.id, at],
            )
            .unwrap();
        }

        let names: Vec<String> = list_groups(&conn).unwrap().into_iter().map(|g| g.name).collect();
        assert_eq!(names, ["first", "third", "second"]);
    }

    /// An archived chat must not keep its project warm. The sidebar does not draw it, so it is not
    /// an interaction the user can see, and a project would otherwise sit at the top of the list on
    /// the strength of a conversation nobody can reach.
    ///
    /// Both `created_at`s are pinned into the past first. Without that the test proves nothing: a
    /// project whose only chat is archived falls back to when it was *made*, which for a project
    /// created during the test is today and beats every dated conversation in the fixture — so the
    /// list would come out right for the wrong reason.
    #[test]
    fn a_shelved_conversation_does_not_count_as_recent() {
        let conn = seeded();
        let quiet = create_group(&conn, "quiet", "").unwrap();
        let busy = create_group(&conn, "busy", "").unwrap();
        conn.execute(
            "UPDATE chat_groups SET created_at = '2025-01-01T00:00:00+00:00'",
            [],
        )
        .unwrap();

        // `quiet` holds the newest turn in the database — but it is archived.
        let shelved = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        set_conversation_group(&conn, &shelved.id, Some(&quiet.id)).unwrap();
        set_archived(&conn, &shelved.id, true).unwrap();
        conn.execute(
            "UPDATE chat_conversations SET updated_at = '2030-01-01T00:00:00+00:00' WHERE id = ?1",
            params![shelved.id],
        )
        .unwrap();

        let live = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        set_conversation_group(&conn, &live.id, Some(&busy.id)).unwrap();
        conn.execute(
            "UPDATE chat_conversations SET updated_at = '2026-01-01T00:00:00+00:00' WHERE id = ?1",
            params![live.id],
        )
        .unwrap();

        let names: Vec<String> = list_groups(&conn).unwrap().into_iter().map(|g| g.name).collect();
        assert_eq!(names, ["busy", "quiet"]);
    }

    /// Archiving a folder must not touch what is in it. The sidebar stops drawing the folder, and
    /// that is the whole of it — restoring has to bring the conversations back with it, which it
    /// can only do if they never left.
    #[test]
    fn archiving_a_folder_keeps_its_conversations_filed() {
        let conn = seeded();
        let group = create_group(&conn, "project", "").unwrap();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        set_conversation_group(&conn, &chat.id, Some(&group.id)).unwrap();

        set_group_archived(&conn, &group.id, true).unwrap();
        let shelved = list_groups(&conn).unwrap().into_iter().find(|g| g.id == group.id).unwrap();
        assert!(shelved.archived_at.is_some());
        assert_eq!(shelved.conversation_count, 1, "the count is of what is filed, not of what is shown");

        set_group_archived(&conn, &group.id, false).unwrap();
        let back = list_groups(&conn).unwrap().into_iter().find(|g| g.id == group.id).unwrap();
        assert!(back.archived_at.is_none());
        assert_eq!(back.conversation_count, 1);
    }

    /// The sidebar's contract in one test: everything pinned is above everything else, and inside
    /// each group the most recently touched thread is first.
    #[test]
    fn the_list_is_flat_with_pinned_threads_on_top() {
        let conn = seeded();
        let first = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        let second = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        let third = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();

        // Touch them in a known order — `updated_at` has microsecond resolution, but three inserts
        // in a row can still land inside one microsecond on a fast machine.
        for (id, at) in [
            (&first.id, "2026-01-01T00:00:01+00:00"),
            (&second.id, "2026-01-01T00:00:02+00:00"),
            (&third.id, "2026-01-01T00:00:03+00:00"),
        ] {
            conn.execute(
                "UPDATE chat_conversations SET updated_at = ?2 WHERE id = ?1",
                params![id, at],
            )
            .unwrap();
        }

        let listed = list_conversations(&conn, false).unwrap();
        let order: Vec<&str> = listed.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(order, vec![&third.id, &second.id, &first.id], "newest first");

        set_pinned(&conn, &first.id, true).unwrap();
        let listed = list_conversations(&conn, false).unwrap();
        assert_eq!(listed[0].id, first.id, "the pinned thread is on top despite being oldest");
        assert_eq!(listed[1].id, third.id, "and the rest keep their own order");
        assert!(listed[0].pinned_at.is_some());

        // Pinning must not have counted as working on the thread.
        assert_eq!(
            listed[0].updated_at, "2026-01-01T00:00:01+00:00",
            "a pin does not reorder the list by touching updated_at"
        );
    }

    /// Archived threads are hidden by default and reachable on request. Archiving is "not now",
    /// not "delete".
    #[test]
    fn archiving_hides_a_thread_without_losing_it() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();

        set_archived(&conn, &chat.id, true).unwrap();
        assert!(list_conversations(&conn, false).unwrap().is_empty());
        assert_eq!(list_conversations(&conn, true).unwrap().len(), 1);

        set_archived(&conn, &chat.id, false).unwrap();
        assert_eq!(list_conversations(&conn, false).unwrap().len(), 1);
    }

    /// A repo-bound conversation labels itself through the join; a repo-less one — the normal
    /// case — is simply unlabelled, and the `LEFT` in the join is what keeps it in the list at all.
    #[test]
    fn the_list_labels_the_repo_bound_threads_and_keeps_the_rest() {
        let conn = seeded();
        create_conversation(&conn, "w1", Some("p1"), "claude", None, "", "").unwrap();
        create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();

        let listed = list_conversations(&conn, false).unwrap();
        assert_eq!(listed.len(), 2, "a conversation about nothing is still a conversation");
        let named: Vec<Option<String>> =
            listed.iter().map(|c| c.project_name.clone()).collect();
        assert!(named.contains(&Some("api".to_string())));
        assert!(named.contains(&None));
    }

    /// Turns are `MAX + 1`, and the two halves of one exchange share a number — which is what
    /// makes "branch at turn N" a thing that can be said.
    #[test]
    fn appending_advances_the_turn_and_bumps_the_thread() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        assert_eq!(next_turn(&conn, &chat.id).unwrap(), 0, "an empty thread starts at 0");

        conn.execute(
            "UPDATE chat_conversations SET updated_at = '2000-01-01T00:00:00+00:00' WHERE id = ?1",
            params![chat.id],
        )
        .unwrap();

        append_message(&conn, &user_message(&chat.id, 0, "hola")).unwrap();
        append_message(&conn, &assistant_message(&chat.id, 0, "qué tal", None)).unwrap();
        assert_eq!(next_turn(&conn, &chat.id).unwrap(), 1, "both halves shared turn 0");

        append_message(&conn, &user_message(&chat.id, 1, "otra")).unwrap();
        assert_eq!(next_turn(&conn, &chat.id).unwrap(), 2);

        let bumped = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert!(
            bumped.updated_at > "2000-01-01T00:00:00+00:00".to_string(),
            "writing a message is working on the thread"
        );

        let messages = list_messages(&conn, &chat.id, true).unwrap();
        assert_eq!(messages.len(), 3);
        assert_eq!(messages[0].role, "user", "the question stays above its answer");
        assert_eq!(messages[1].role, "assistant");
    }

    /// The economy the whole transcript read is built on: without `with_trace`, the heaviest
    /// column in the schema is never selected.
    #[test]
    fn a_transcript_without_traces_carries_none() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        let trace = r#"[{"stream":"stdout","line":"running"}]"#;
        append_message(&conn, &assistant_message(&chat.id, 0, "hecho", Some(trace))).unwrap();

        let light = list_messages(&conn, &chat.id, false).unwrap();
        assert_eq!(light.len(), 1);
        assert_eq!(
            light[0].trace.as_deref(),
            Some(""),
            "the trace must not cross the wire unasked — only the fact that there is one"
        );

        let heavy = list_messages(&conn, &chat.id, true).unwrap();
        assert_eq!(heavy[0].trace.as_deref(), Some(trace), "and must be there when it is");
    }

    /// Deleting a thread takes its messages with it — the cascade lives in the schema, so this is
    /// checking the schema as much as the function.
    #[test]
    fn deleting_a_conversation_takes_its_messages() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "hola")).unwrap();
        append_message(&conn, &assistant_message(&chat.id, 0, "adiós", None)).unwrap();

        delete_conversation(&conn, &chat.id).unwrap();

        assert!(get_conversation(&conn, &chat.id).unwrap().is_none());
        let orphans: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM chat_messages WHERE conversation_id = ?1",
                params![chat.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0, "a message outside a conversation has no surface to be read from");
    }

    /// **The one that justifies `ON DELETE SET NULL`.** Removing a repository from the sidebar is
    /// housekeeping; it must orphan the chats that happened around it, never shred them.
    #[test]
    fn deleting_a_project_orphans_its_chats_rather_than_shredding_them() {
        let conn = seeded();
        // Foreign keys are off by default on a fresh rusqlite connection, and the cascade under
        // test *is* the schema's — so it has to be asked for explicitly here.
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();

        let chat = create_conversation(&conn, "w1", Some("p1"), "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "por qué falla el build")).unwrap();

        conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();

        let survivor = get_conversation(&conn, &chat.id)
            .unwrap()
            .expect("the conversation outlives the repository it was about");
        assert!(survivor.project_id.is_none(), "orphaned, not deleted");
        assert!(survivor.project_name.is_none());
        assert_eq!(
            list_messages(&conn, &chat.id, false).unwrap().len(),
            1,
            "and it keeps every word of it"
        );
    }

    /// The thread names itself once, from the first thing the user said, and then leaves the
    /// title alone forever.
    #[test]
    fn a_thread_names_itself_from_the_first_message_and_only_once() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(
            &conn,
            &user_message(&chat.id, 0, "  cómo\n  configuro el despliegue automático  "),
        )
        .unwrap();

        autotitle_from_first_message(&conn, &chat.id).unwrap();
        let named = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert_eq!(
            named.title, "cómo configuro el despliegue automático",
            "whitespace collapsed to one line"
        );

        // A second turn must not rewrite it, and neither must a rename the user typed.
        append_message(&conn, &user_message(&chat.id, 1, "otra cosa entera")).unwrap();
        autotitle_from_first_message(&conn, &chat.id).unwrap();
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().title, named.title);

        rename(&conn, &chat.id, "Despliegues").unwrap();
        autotitle_from_first_message(&conn, &chat.id).unwrap();
        assert_eq!(
            get_conversation(&conn, &chat.id).unwrap().unwrap().title,
            "Despliegues",
            "a rename survives the next turn"
        );
    }

    /// The engine's own compaction is filed with the answer of the turn it happened in and read
    /// back with the transcript — with and without traces — so a reopened thread still shows it.
    #[test]
    fn an_engine_compaction_is_kept_with_its_answer() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "/compact")).unwrap();
        let json = r#"{"trigger":"manual","preTokens":152000,"postTokens":9100}"#;
        let answer = ChatMessageRow { engine_compaction: Some(json.into()), ..assistant_message(&chat.id, 0, "", None) };
        append_message(&conn, &answer).unwrap();
        for with_trace in [false, true] {
            let rows = list_messages(&conn, &chat.id, with_trace).unwrap();
            assert_eq!(rows[1].engine_compaction.as_deref(), Some(json));
            assert!(rows[0].engine_compaction.is_none());
        }
    }

    /// A written title is asked for once — at the first answer — and only while the thread still
    /// carries its automatic name. A failed first turn does not count as that answer.
    #[test]
    fn a_written_title_is_asked_for_at_the_first_answer_only() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "por qué falla el build en CI")).unwrap();
        autotitle_from_first_message(&conn, &chat.id).unwrap();
        assert!(!awaits_written_title(&conn, &chat.id).unwrap(), "no answer yet");

        let failed = ChatMessageRow { is_error: true, ..assistant_message(&chat.id, 0, "sin crédito", None) };
        append_message(&conn, &failed).unwrap();
        assert!(!awaits_written_title(&conn, &chat.id).unwrap(), "a failure is not an answer");

        append_message(&conn, &user_message(&chat.id, 1, "otra vez")).unwrap();
        append_message(&conn, &assistant_message(&chat.id, 1, "porque falta la variable", None)).unwrap();
        assert!(awaits_written_title(&conn, &chat.id).unwrap(), "the first real answer asks");

        append_message(&conn, &user_message(&chat.id, 2, "gracias")).unwrap();
        append_message(&conn, &assistant_message(&chat.id, 2, "de nada", None)).unwrap();
        assert!(!awaits_written_title(&conn, &chat.id).unwrap(), "a later answer never asks again");
    }

    /// The written title replaces the automatic name — and nothing else: a rename typed while it
    /// was being written is the user's.
    #[test]
    fn a_written_title_replaces_only_the_automatic_name() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "por qué falla el build en CI")).unwrap();
        autotitle_from_first_message(&conn, &chat.id).unwrap();
        assert!(retitle_if_automatic(&conn, &chat.id, "Build roto en CI").unwrap());
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().title, "Build roto en CI");
        assert!(!retitle_if_automatic(&conn, &chat.id, "Otro título").unwrap(), "already written");

        let renamed = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&renamed.id, 0, "cómo despliego")).unwrap();
        autotitle_from_first_message(&conn, &renamed.id).unwrap();
        rename(&conn, &renamed.id, "Despliegues").unwrap();
        assert!(!retitle_if_automatic(&conn, &renamed.id, "Desplegar la app").unwrap());
        assert_eq!(get_conversation(&conn, &renamed.id).unwrap().unwrap().title, "Despliegues");

        assert!(!retitle_if_automatic(&conn, "gone", "Nada").unwrap(), "a deleted thread is left alone");
    }

    /// The panel's turns of one conversation, two of them, the second a failure.
    fn panel_turns(conn: &Connection, conversation: &str) -> Vec<ActivityLogEntry> {
        use super::super::queries::{add_activity_log, get_conversation_messages, TurnMeta};
        let meta = TurnMeta {
            provider: Some("claude"),
            account_id: None,
            model: Some("opus"),
            engine_version: Some("2.1"),
            response_time_ms: Some(900),
        };
        add_activity_log(conn, "p1", conversation, Some("eng-1"), "por qué falla el build en CI", "falta una variable", Some("[]"), meta, false)
            .unwrap();
        add_activity_log(conn, "p1", conversation, None, "y en local", "sin crédito", None, Default::default(), true).unwrap();
        get_conversation_messages(conn, "p1", conversation).unwrap()
    }

    fn panel_move<'a>(conversation: &'a str, title: Option<&'a str>, turns: &'a [ActivityLogEntry]) -> PanelMove<'a> {
        PanelMove {
            conversation_id: conversation,
            project_id: "p1",
            workspace_id: "w1",
            title,
            provider: "claude",
            model: "opus",
            account_id: None,
            engine_session_id: Some("eng-1"),
            mcp_overrides: r#"{"github":false}"#,
            context_resets: &[],
            turns,
        }
    }

    /// A repository conversation moves whole: each exchange becomes its two messages with its own
    /// time, engine and trace; it keeps its repository, its session and its name; and the panel is
    /// left with nothing of it.
    #[test]
    fn a_panel_conversation_moves_whole_and_leaves_nothing_behind() {
        use super::super::queries;
        let conn = seeded();
        let turns = panel_turns(&conn, "conv-x");
        queries::rename_chat_conversation(&conn, "p1", "conv-x", "Build roto").unwrap();

        let moved = move_from_panel(&conn, &panel_move("conv-x", Some("Build roto"), &turns)).unwrap();
        assert_eq!(moved.project_id.as_deref(), Some("p1"), "still about the repository");
        assert_eq!(moved.project_name.as_deref(), Some("api"));
        assert_eq!(moved.title, "Build roto");
        assert_eq!(moved.engine_session_id.as_deref(), Some("eng-1"), "resumes where the panel left off");
        assert_eq!(moved.mcp_overrides, r#"{"github":false}"#);
        assert_eq!(moved.moved_through_turn, Some(1));
        assert!(moved.moved_at.is_some());

        let messages = list_messages(&conn, "conv-x", true).unwrap();
        let shape: Vec<(i64, &str, &str)> =
            messages.iter().map(|m| (m.turn, m.role.as_str(), m.content.as_str())).collect();
        assert_eq!(
            shape,
            vec![
                (0, "user", "por qué falla el build en CI"),
                (0, "assistant", "falta una variable"),
                (1, "user", "y en local"),
                (1, "assistant", "sin crédito"),
            ]
        );
        assert_eq!(messages[1].model.as_deref(), Some("opus"));
        assert_eq!(messages[1].response_time_ms, Some(900));
        assert_eq!(messages[1].trace.as_deref(), Some("[]"));
        assert_eq!(messages[0].created_at, turns[0].created_at, "each exchange keeps its own time");
        assert!(messages[3].is_error, "a failed turn is still a failed turn");

        assert!(queries::get_conversation_messages(&conn, "p1", "conv-x").unwrap().is_empty());
        assert_eq!(queries::conversation_title(&conn, "conv-x").unwrap(), None);
        assert!(queries::list_chat_conversations(&conn, "p1", None).unwrap().is_empty(), "gone from the panel");
    }

    /// Where its context started again in the panel travels with it, in turn order.
    #[test]
    fn a_moved_thread_keeps_where_its_context_started_again() {
        let conn = seeded();
        let turns = panel_turns(&conn, "conv-r");
        let resets = [
            ContextReset { turn: 1, reason: "account".into(), provider: Some("claude".into()), account_id: Some("work".into()) },
            ContextReset { turn: 2, reason: "clear".into(), provider: None, account_id: None },
        ];
        let moving = PanelMove { context_resets: &resets, engine_session_id: None, ..panel_move("conv-r", None, &turns) };
        let moved = move_from_panel(&conn, &moving).unwrap();
        assert_eq!(moved.context_resets, resets);
        assert_eq!(moved.engine_session_id, None);
        let reread = get_conversation(&conn, "conv-r").unwrap().unwrap();
        assert_eq!(reread.context_resets, resets, "read back from the row");
    }

    /// Never renamed in the panel, it is named the way any thread here is — after its first
    /// question — which is also what lets a title still being written for it replace that name.
    #[test]
    fn an_unnamed_panel_conversation_is_named_after_its_first_question() {
        let conn = seeded();
        let turns = panel_turns(&conn, "conv-n");
        let moved = move_from_panel(&conn, &panel_move("conv-n", None, &turns)).unwrap();
        assert_eq!(moved.title, "por qué falla el build en CI");
        assert!(retitle_if_automatic(&conn, "conv-n", "Build roto en CI").unwrap());
    }

    /// One transaction: when the thread cannot be written here, the panel still has all of it.
    #[test]
    fn a_move_that_fails_leaves_the_panel_conversation_where_it_was() {
        use super::super::queries;
        let conn = seeded();
        let turns = panel_turns(&conn, "conv-y");
        conn.execute(
            "INSERT INTO chat_conversations (id, workspace_id, title, provider, model, system_prompt, created_at, updated_at)
             VALUES ('conv-y', 'w1', '', 'claude', '', '', 't', 't')",
            [],
        )
        .unwrap();
        assert!(move_from_panel(&conn, &panel_move("conv-y", None, &turns)).is_err());
        assert_eq!(queries::get_conversation_messages(&conn, "p1", "conv-y").unwrap().len(), 2);
        assert!(list_messages(&conn, "conv-y", false).unwrap().is_empty(), "no half-written thread");
    }

    /// Titles are cut at a word, not mid-word — and the cut is on characters, so an accented
    /// letter near the limit cannot panic a byte slice.
    #[test]
    fn a_long_first_message_is_cut_at_a_word() {
        let long = "la configuración del despliegue automático en el entorno de producción y todo";
        let title = truncate_on_word(long, TITLE_CHARS);
        assert!(title.chars().count() <= TITLE_CHARS);
        assert!(!title.ends_with(' '));
        assert!(long.starts_with(&title), "a prefix of the message, not a reflow of it");
        assert!(title.split(' ').count() > 1);

        // A single token longer than the budget has no boundary to honour; it is cut where it is.
        let url = "https://example.invalid/a/very/long/path/that/never/breaks/anywhere/at/all";
        assert_eq!(truncate_on_word(url, TITLE_CHARS).chars().count(), TITLE_CHARS);
    }

    /// Search spans titles and bodies, answers once per thread, and says where it landed.
    #[test]
    fn search_reads_titles_and_bodies_and_answers_once_per_thread() {
        let conn = seeded();
        let named = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        rename(&conn, &named.id, "Notas de despliegue").unwrap();

        let bodied = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(
            &conn,
            &user_message(&bodied.id, 0, "el despliegue falla y el despliegue vuelve a fallar"),
        )
        .unwrap();

        let hits = search(&conn, "despliegue", 10).unwrap();
        assert_eq!(hits.len(), 2, "one row per conversation, not per match");
        let body_hit = hits.iter().find(|h| h.conversation_id == bodied.id).unwrap();
        assert!(body_hit.snippet.contains("despliegue"), "the snippet shows why it matched");

        let title_hit = hits.iter().find(|h| h.conversation_id == named.id).unwrap();
        assert_eq!(title_hit.title, "Notas de despliegue");
        assert!(!title_hit.snippet.is_empty(), "a title match still gets a snippet");
    }

    /// A bare `%` must search for a percent sign, not match the entire database.
    #[test]
    fn search_treats_wildcards_as_characters() {
        let conn = seeded();
        let plain = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&plain.id, 0, "sin nada especial")).unwrap();

        let literal = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&literal.id, 0, "el disco al 100% lleno")).unwrap();

        let hits = search(&conn, "100%", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].conversation_id, literal.id);

        assert!(search(&conn, "%", 10).unwrap().len() == 1, "a lone wildcard is a character");
    }

    /// An empty query is not "match everything" — the search box is empty most of the time.
    #[test]
    fn an_empty_query_finds_nothing() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "hola")).unwrap();
        assert!(search(&conn, "   ", 10).unwrap().is_empty());
    }

    /// The session id and the model the CLI actually chose are written back together, because a
    /// transcript that cannot name the model that answered is a transcript that guesses.
    #[test]
    fn the_engine_session_and_the_model_are_recorded_together() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        assert!(chat.engine_session_id.is_none());

        update_session(&conn, &chat.id, Some("sess-1"), "claude", None, "claude-sonnet-4-5", Some(12_000)).unwrap();
        let updated = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert_eq!(updated.engine_session_id.as_deref(), Some("sess-1"));
        assert_eq!(updated.model, "claude-sonnet-4-5");
        assert_eq!(updated.context_tokens, Some(12_000));

        // An engine that cannot resume clears it rather than keeping a stale id around.
        update_session(&conn, &chat.id, None, "claude", None, "claude-sonnet-4-5", None).unwrap();
        assert!(get_conversation(&conn, &chat.id).unwrap().unwrap().engine_session_id.is_none());
    }

    /// A turn whose engine said nothing about tokens must not empty the meter.
    ///
    /// The two nulls mean different things and the column can only hold one of them: "this CLI is
    /// quiet about usage" has to leave the last real measurement standing, or a conversation on
    /// opencode would show a full gauge on the turns that reported and an empty one on the turns
    /// that did not, flickering between them with nothing having changed.
    #[test]
    fn a_silent_turn_keeps_the_last_measured_context() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();

        update_session(&conn, &chat.id, Some("s"), "claude", None, "m", Some(48_000)).unwrap();
        update_session(&conn, &chat.id, Some("s"), "claude", None, "m", None).unwrap();
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().context_tokens, Some(48_000));

        // And a turn that does report overwrites it, including downwards — which is exactly what a
        // compaction looks like from here.
        update_session(&conn, &chat.id, Some("s"), "claude", None, "m", Some(3_000)).unwrap();
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().context_tokens, Some(3_000));
    }

    /// Changing the answer style **keeps** the engine session, unlike every other write here that
    /// changes what a turn is sent.
    ///
    /// Worth pinning because the neighbours all do the opposite — `set_engine` on a provider change
    /// and `set_compaction` both clear it — so "make this consistent" is a plausible edit. It would
    /// be wrong: the style rides on each turn's message rather than on the system prompt, so there
    /// is nothing to re-establish, and dropping the session would make switching style cost a full
    /// replay of the transcript on a feature whose entire purpose is spending fewer tokens.
    #[test]
    fn a_style_change_costs_nothing_and_keeps_the_session() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        update_session(&conn, &chat.id, Some("sess-1"), "claude", None, "m", Some(9_000)).unwrap();

        set_caveman_level(&conn, &chat.id, "ultra").unwrap();
        let on = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert_eq!(on.caveman_level, "ultra");
        assert_eq!(on.engine_session_id.as_deref(), Some("sess-1"), "no replay is owed for a style");
        assert_eq!(on.context_tokens, Some(9_000), "and nothing was re-measured");

        // Off is the empty string, so there is exactly one spelling of off.
        set_caveman_level(&conn, &chat.id, "").unwrap();
        assert_eq!(get_conversation(&conn, &chat.id).unwrap().unwrap().caveman_level, "");
    }

    /// Compacting replaces the earlier turns *and* drops the engine's own copy of them.
    ///
    /// The second half is the one that can be quietly removed by someone tidying this up, and the
    /// symptom would not look like a bug: the summary is filed, the UI says "compacted", and the
    /// next turn resumes the untouched session and sends none of it.
    #[test]
    fn compacting_files_a_summary_and_forgets_the_session() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        update_session(&conn, &chat.id, Some("sess-1"), "claude", None, "m", Some(90_000)).unwrap();

        set_compaction(&conn, &chat.id, "hablamos de migraciones", 11).unwrap();
        let after = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert_eq!(after.compacted_summary, "hablamos de migraciones");
        assert_eq!(after.compacted_through_turn, Some(11));
        assert!(after.engine_session_id.is_none(), "the engine must not still hold the long version");
        assert!(
            after.context_tokens.is_none(),
            "a measurement of the context that was just replaced is not a measurement of anything"
        );

        // A turn after the compaction opened a session seeded with the summary…
        update_session(&conn, &chat.id, Some("seeded-with-summary"), "claude", None, "claude-sonnet-4-5", Some(900)).unwrap();
        // …and undoing it drops that session too: resuming it would go on from the summary.
        clear_compaction(&conn, &chat.id).unwrap();
        let undone = get_conversation(&conn, &chat.id).unwrap().unwrap();
        assert_eq!(undone.compacted_summary, "");
        assert!(undone.compacted_through_turn.is_none());
        assert!(undone.engine_session_id.is_none());
    }

    /// The questions of one conversation, and only those: what tells an attachment already sent from
    /// one still waiting in the composer (`chat_attach::chat_list_staged_attachments`).
    #[test]
    fn user_message_contents_are_the_questions_of_that_conversation_in_order() {
        let conn = seeded();
        let chat = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        let other = create_conversation(&conn, "w1", None, "claude", None, "", "").unwrap();
        append_message(&conn, &user_message(&chat.id, 0, "primera")).unwrap();
        append_message(&conn, &assistant_message(&chat.id, 0, "respuesta", None)).unwrap();
        append_message(&conn, &user_message(&chat.id, 1, "segunda")).unwrap();
        append_message(&conn, &user_message(&other.id, 0, "de otra")).unwrap();

        assert_eq!(user_message_contents(&conn, &chat.id).unwrap(), vec!["primera", "segunda"]);
        assert!(user_message_contents(&conn, "nope").unwrap().is_empty());
    }

    fn continuation_of(origin: &ChatConversation) -> Continuation {
        Continuation {
            conversation_id: origin.id.clone(),
            title: "Migración a Postgres".into(),
            provider: "claude".into(),
            model: "sonnet".into(),
            turns: 1,
            summary: "Objetivo: pasar de MySQL a Postgres. Pendiente: índices parciales.".into(),
        }
    }

    /// "Continuar en un hilo nuevo": the thread opens on the engine picked, where the other one
    /// lives (its repository, its project folder), linked back — and with the summary and nothing
    /// else. The other thread is not touched.
    #[test]
    fn a_continued_thread_carries_the_summary_and_nothing_else() {
        let conn = seeded();
        let folder = create_group(&conn, "Infra", "").unwrap();
        let origin = create_conversation(&conn, "w1", Some("p1"), "claude", None, "sonnet", "").unwrap();
        set_conversation_group(&conn, &origin.id, Some(&folder.id)).unwrap();
        append_message(&conn, &user_message(&origin.id, 0, "¿y los índices?")).unwrap();
        append_message(&conn, &assistant_message(&origin.id, 0, "Recréalos a mano.", None)).unwrap();
        let origin = get_conversation(&conn, &origin.id).unwrap().unwrap();

        let thread = continue_into(&conn, &origin, "codex", None, "gpt-5.5", &continuation_of(&origin)).unwrap();
        assert_eq!((thread.provider.as_str(), thread.model.as_str()), ("codex", "gpt-5.5"));
        assert_eq!(thread.parent_conversation_id.as_deref(), Some(origin.id.as_str()));
        assert!(thread.branched_at_turn.is_none(), "a continuation copies nothing, so it is no branch");
        assert_eq!(thread.project_id.as_deref(), Some("p1"));
        assert_eq!(thread.group_id.as_deref(), Some(folder.id.as_str()));
        assert_eq!(thread.continued_from, Some(continuation_of(&origin)));
        assert!(thread.engine_session_id.is_none());
        assert!(list_messages(&conn, &thread.id, false).unwrap().is_empty(), "no message is copied");

        let untouched = get_conversation(&conn, &origin.id).unwrap().unwrap();
        assert!(untouched.continued_from.is_none());
        assert_eq!(list_messages(&conn, &origin.id, false).unwrap().len(), 2);
    }

    /// The link is provenance, not ownership: deleting the thread it came from leaves this one
    /// whole, its legend included — only the way back goes.
    #[test]
    fn deleting_the_origin_leaves_the_continued_thread_whole() {
        let conn = seeded();
        conn.execute_batch("PRAGMA foreign_keys = ON;").unwrap();
        let origin = create_conversation(&conn, "w1", None, "claude", None, "sonnet", "").unwrap();
        let thread = continue_into(&conn, &origin, "codex", None, "gpt-5.5", &continuation_of(&origin)).unwrap();

        delete_conversation(&conn, &origin.id).unwrap();
        let survivor = get_conversation(&conn, &thread.id).unwrap().expect("the continued thread outlives its origin");
        assert!(survivor.parent_conversation_id.is_none());
        assert_eq!(survivor.continued_from, Some(continuation_of(&origin)));
    }
}
