//! CRUD over `notes`, `note_books` and `note_templates` — the Notes workspace.
//!
//! Scoped per workspace like [`super::remote_queries`], and for a related reason: notes are the
//! writing that surrounds a workspace's repositories — a design decision, a runbook, a meeting —
//! and none of that stops being true when you click a different repository.
//!
//! Two rules shape everything in this file.
//!
//! **The list never carries bodies.** [`load_tree`] projects [`NoteMeta`], which is every column
//! of `notes` except `content`; bodies arrive one at a time through [`get_note`]. A workspace of
//! four hundred notes is megabytes of Markdown, and the sidebar draws titles.
//!
//! **Whatever writes `content` rewrites what is derived from it.** `excerpt`, `word_count` and
//! nothing else — but those two are exactly what a list wants from a body it may not read, so a
//! row whose derived columns disagree with its content shows the user a stale preview forever.
//! [`save_note`], [`create_note`], [`duplicate_note`] and [`pull_file`] are the only writers of
//! `content`, and all four go through [`derive`].
//!
//! What is *not* here: any notion of markdown. A note's body is text to this layer — it is stored,
//! searched as a string, and measured. Rendering, outlines and formatting are the frontend's.
//!
//! **A deleted note goes to the trash first.** `deleted_at` is empty on a live note and a
//! timestamp on a trashed one, and every read a view makes — the tree, the search, the back-links,
//! a body — asks for live notes only. A trashed note keeps its history (`doc_versions`), because
//! restoring the note without it would restore half of it; the history goes when the note does, on
//! a purge, an emptied trash or the thirty-day sweep ([`purge_expired_trash`]).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use uuid::Uuid;

use super::models::{
    NoteBookRow, NoteMeta, NoteRow, NoteSearchHit, NoteTemplateRow, NotesWorkspaceTree,
};
use super::queries::now;

/// Every column *except* `content`. See the module comment.
const NOTE_META_COLUMNS: &str = "id, workspace_id, book_id, title, excerpt, tags, pinned, \
                                 word_count, sort_order, created_at, updated_at, scope, \
                                 origin_project_id, origin_path";
const NOTE_COLUMNS: &str = "id, workspace_id, book_id, title, content, excerpt, tags, pinned, \
                            word_count, sort_order, created_at, updated_at, scope, \
                            origin_project_id, origin_path";
const BOOK_COLUMNS: &str =
    "id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at, scope";
const TEMPLATE_COLUMNS: &str = "id, workspace_id, name, description, icon, content, tags, \
                                sort_order, created_at, updated_at";

/// How much of the body the list gets, in characters. Two lines of a gallery card at the width the
/// grid gives one, with enough slack that a card at a wider zoom doesn't run out of text.
const EXCERPT_CHARS: usize = 220;

/// Characters of body either side of a search match. Enough for the phrase around it to be
/// recognisable without the hit list turning into a second reading surface.
const SNIPPET_PAD: usize = 60;

/// How long a trashed note is kept before a launch deletes it for good. Long enough to notice a
/// deletion made by mistake a few weeks back; short enough that "deleted" still means something —
/// a trashed note is in every backup until it goes.
pub const TRASH_DAYS: i64 = 30;

fn map_book(row: &rusqlite::Row) -> rusqlite::Result<NoteBookRow> {
    Ok(NoteBookRow {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        parent_id: row.get(2)?,
        name: row.get(3)?,
        color: row.get(4)?,
        sort_order: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        scope: row.get(8)?,
        // Only the tree's read selects it (see `load_tree`); a row read through `BOOK_COLUMNS`
        // alone has no tenth column and reads false.
        local_only: row.get::<_, i64>(9).map(|v| v != 0).unwrap_or(false),
    })
}

fn map_meta(row: &rusqlite::Row) -> rusqlite::Result<NoteMeta> {
    Ok(NoteMeta {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        book_id: row.get(2)?,
        title: row.get(3)?,
        excerpt: row.get(4)?,
        tags: row.get(5)?,
        pinned: row.get(6)?,
        word_count: row.get(7)?,
        sort_order: row.get(8)?,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
        scope: row.get(11)?,
        origin_project_id: row.get(12)?,
        origin_path: row.get(13)?,
    })
}

fn map_note(row: &rusqlite::Row) -> rusqlite::Result<NoteRow> {
    Ok(NoteRow {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        book_id: row.get(2)?,
        title: row.get(3)?,
        content: row.get(4)?,
        excerpt: row.get(5)?,
        tags: row.get(6)?,
        pinned: row.get(7)?,
        word_count: row.get(8)?,
        sort_order: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        scope: row.get(12)?,
        origin_project_id: row.get(13)?,
        origin_path: row.get(14)?,
    })
}

fn map_template(row: &rusqlite::Row) -> rusqlite::Result<NoteTemplateRow> {
    Ok(NoteTemplateRow {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        name: row.get(2)?,
        description: row.get(3)?,
        icon: row.get(4)?,
        content: row.get(5)?,
        tags: row.get(6)?,
        sort_order: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

// ---------------------------------------------------------------------------
// Derived columns
// ---------------------------------------------------------------------------

/// The excerpt and the word count for a body, computed together because they are always written
/// together. See the module comment for why they are stored at all.
fn derive(content: &str) -> (String, i64) {
    (excerpt_of(content), word_count_of(content) as i64)
}

/// The first stretch of a note as prose: enough of it to recognise the note by, with the marks
/// taken out.
///
/// Not a Markdown parse. This runs on every save and its output is two lines on a card, so the
/// bar is "reads like a sentence", not "is faithful to CommonMark" — a stray asterisk in an
/// excerpt costs nothing, and pulling `marked` into Rust to avoid one would cost a great deal.
///
/// What it does skip outright is the two things that would make the preview *wrong* rather than
/// slightly ugly: a YAML front-matter block (metadata, not prose) and fenced code (the excerpt of
/// a note that opens with a shell snippet should be the paragraph after it, not the shebang).
fn excerpt_of(content: &str) -> String {
    let mut out = String::new();
    let mut lines = content.lines().peekable();

    // Front matter, but only when the very first line opens it — a `---` further down is a
    // horizontal rule and the text after it is the note.
    if lines.peek().map(|l| l.trim_end()) == Some("---") {
        lines.next();
        for line in lines.by_ref() {
            if line.trim_end() == "---" {
                break;
            }
        }
    }

    let mut in_fence = false;
    for line in lines {
        let trimmed = line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let cleaned = strip_marks(trimmed);
        if cleaned.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(&cleaned);
        if out.chars().count() >= EXCERPT_CHARS {
            break;
        }
    }

    truncate_chars(&out, EXCERPT_CHARS)
}

/// One line of Markdown as plain text: block prefixes off the front, inline marks removed, links
/// reduced to their label and images dropped entirely.
fn strip_marks(line: &str) -> String {
    let mut rest = line.trim_start();

    // Block prefixes, possibly stacked ("> - item" in a quoted list).
    loop {
        let before = rest;
        rest = rest.trim_start_matches(['#', '>']).trim_start();
        for bullet in ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ "] {
            if let Some(stripped) = rest.strip_prefix(bullet) {
                rest = stripped.trim_start();
                break;
            }
        }
        // An ordered marker: digits then '.' or ')' then a space.
        let digits = rest.chars().take_while(char::is_ascii_digit).count();
        if digits > 0 {
            let after = &rest[digits..];
            if let Some(stripped) = after.strip_prefix(". ").or_else(|| after.strip_prefix(") ")) {
                rest = stripped.trim_start();
            }
        }
        if rest == before {
            break;
        }
    }

    // A table separator row (`|---|:--:|`) is punctuation with no prose in it at all.
    if rest.starts_with('|') && rest.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ')) {
        return String::new();
    }
    // So is a horizontal rule.
    if rest.len() >= 3 && rest.chars().all(|c| matches!(c, '-' | '*' | '_' | ' ')) {
        return String::new();
    }

    let mut out = String::with_capacity(rest.len());
    let chars: Vec<char> = rest.chars().collect();
    let mut at = 0;
    while at < chars.len() {
        match chars[at] {
            // An image contributes nothing readable; a link contributes its label.
            '!' if chars.get(at + 1) == Some(&'[') => {
                if let Some(end) = skip_link(&chars, at + 1) {
                    at = end;
                    continue;
                }
                out.push(chars[at]);
                at += 1;
            }
            '[' => {
                if let Some(end) = skip_link(&chars, at) {
                    // The label, which is what a reader of the excerpt would have read.
                    let close = chars[at..end].iter().position(|&c| c == ']').unwrap_or(0);
                    out.extend(&chars[at + 1..at + close]);
                    at = end;
                    continue;
                }
                at += 1;
            }
            '*' | '_' | '`' | '~' => at += 1,
            c => {
                out.push(c);
                at += 1;
            }
        }
    }

    // Whitespace collapsed so a line of ragged Markdown doesn't reach the card with gaps in it.
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The index just past a `[label](target)` starting at `open`, or `None` if it isn't one.
fn skip_link(chars: &[char], open: usize) -> Option<usize> {
    if chars.get(open) != Some(&'[') {
        return None;
    }
    let close = chars[open..].iter().position(|&c| c == ']')? + open;
    if chars.get(close + 1) != Some(&'(') {
        return None;
    }
    let end = chars[close..].iter().position(|&c| c == ')')? + close;
    Some(end + 1)
}

/// Words, counted the way a writer counts them: runs of non-whitespace.
///
/// Marks are not stripped first, on purpose. `**word**` is one word either way, and the cost of
/// being exactly right about a line of `| --- | --- |` is a Markdown parse on every keystroke's
/// worth of save — for a number shown next to "words" in a status bar.
fn word_count_of(content: &str) -> usize {
    content.split_whitespace().count()
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    // Cut at the last word boundary so the excerpt ends on a word rather than mid-syllable —
    // unless there isn't one, which means a single very long token and nothing to gain.
    if let Some(space) = out.rfind(' ') {
        if space > max / 2 {
            out.truncate(space);
        }
    }
    out.push('…');
    out
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

/// One workspace's notes, books and templates in a single round trip — and no note bodies.
pub fn load_tree(conn: &Connection, workspace_id: &str) -> rusqlite::Result<NotesWorkspaceTree> {
    let mut statement = conn.prepare(&format!(
        "SELECT {NOTE_META_COLUMNS} FROM notes \
         WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND deleted_at = '' \
         ORDER BY pinned DESC, updated_at DESC"
    ))?;
    let notes = statement
        .query_map(params![workspace_id], map_meta)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut statement = conn.prepare(&format!(
        "SELECT {BOOK_COLUMNS}, local_only FROM note_books WHERE workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1)) \
         ORDER BY sort_order, name"
    ))?;
    let books = statement
        .query_map(params![workspace_id], map_book)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut statement = conn.prepare(&format!(
        "SELECT {TEMPLATE_COLUMNS} FROM note_templates WHERE workspace_id = ?1 \
         ORDER BY sort_order, name"
    ))?;
    let templates = statement
        .query_map(params![workspace_id], map_template)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(NotesWorkspaceTree { notes, books, templates })
}

/// One note, body included. A trashed note is not one — it is read by nothing but the trash.
pub fn get_note(conn: &Connection, id: &str) -> rusqlite::Result<Option<NoteRow>> {
    conn.query_row(
        &format!("SELECT {NOTE_COLUMNS} FROM notes WHERE id = ?1 AND deleted_at = ''"),
        params![id],
        map_note,
    )
    .optional()
}

fn meta_of(conn: &Connection, id: &str) -> rusqlite::Result<Option<NoteMeta>> {
    conn.query_row(
        &format!("SELECT {NOTE_META_COLUMNS} FROM notes WHERE id = ?1"),
        params![id],
        map_meta,
    )
    .optional()
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

/// Writes a new note **into a book**, which every note has.
///
/// `book_id` is not optional and that is the invariant the Notes workspace now rests on: the main
/// view browses books and shows what is inside them, so a note belonging to none would be a note
/// with no surface it could be reached from. `migrations::file_loose_notes_into_a_book` brought the
/// rows written under the old rule inside; this signature is what stops new ones being made.
pub fn create_note(
    conn: &Connection,
    workspace_id: &str,
    book_id: &str,
    title: &str,
    content: &str,
    tags: &str,
) -> rusqlite::Result<NoteMeta> {
    let id = Uuid::new_v4().to_string();
    let timestamp = now();
    let (excerpt, word_count) = derive(content);
    // Appended within its book, for the reason `remote_queries::create_host` gives: a list the
    // user has arranged by hand must not be rearranged by adding to it.
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM notes \
         WHERE workspace_id = ?1 AND book_id = ?2",
        params![workspace_id, book_id],
        |row| row.get(0),
    )?;
    // Inherited from the book, never passed in: `notes.scope` is a copy of the book's, and a note
    // written into a global book has to be global or it would be invisible from every workspace
    // but this one — inside a book that is on all of their shelves.
    let scope: String = conn
        .query_row(
            "SELECT scope FROM note_books WHERE id = ?1",
            params![book_id],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_else(|| "workspace".to_string());
    conn.execute(
        &format!("INSERT INTO notes ({NOTE_COLUMNS}) \
                  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, '', '')"),
        params![
            id,
            workspace_id,
            book_id,
            title,
            content,
            excerpt,
            tags,
            false,
            word_count,
            sort_order,
            timestamp,
            timestamp,
            scope
        ],
    )?;
    Ok(NoteMeta {
        id,
        workspace_id: workspace_id.to_string(),
        book_id: Some(book_id.to_string()),
        title: title.to_string(),
        excerpt,
        tags: tags.to_string(),
        pinned: false,
        word_count,
        sort_order,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        scope,
        origin_project_id: String::new(),
        origin_path: String::new(),
    })
}

/// The autosave path: title, body and tags in one statement, with the derived columns rewritten.
///
/// Returns the row's new metadata rather than nothing, because the caller's list is holding the
/// *old* excerpt, word count and `updated_at` — the three things this call changes that the
/// caller could not have computed. Returns `None` if the note was deleted underneath the edit,
/// which is the case a second window makes real.
pub fn save_note(
    conn: &Connection,
    id: &str,
    title: &str,
    content: &str,
    tags: &str,
) -> rusqlite::Result<Option<NoteMeta>> {
    let (excerpt, word_count) = derive(content);
    let changed = conn.execute(
        "UPDATE notes SET title = ?2, content = ?3, excerpt = ?4, tags = ?5, word_count = ?6, \
         updated_at = ?7 WHERE id = ?1 AND deleted_at = ''",
        params![id, title, content, excerpt, tags, word_count, now()],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    meta_of(conn, id)
}

/// Refiles a note into another book. Appended to the destination for the same reason a new note is.
///
/// There is no "out of every book" — see [`create_note`].
pub fn move_note(
    conn: &Connection,
    id: &str,
    book_id: &str,
) -> rusqlite::Result<Option<NoteMeta>> {
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM notes \
         WHERE workspace_id = (SELECT workspace_id FROM notes WHERE id = ?1) AND book_id = ?2",
        params![id, book_id],
        |row| row.get(0),
    )?;
    // `updated_at` is deliberately untouched: moving a note is filing, not writing, and letting it
    // jump to the top of "recently edited" would make a tidy-up look like a week of work.
    //
    // `scope` is re-inherited in the same statement, because it is a copy of the destination
    // book's and the destination just changed. Dragging a note into a global book puts it on every
    // shelf; dragging it back out takes it off again.
    let changed = conn.execute(
        "UPDATE notes SET book_id = ?2, sort_order = ?3, \
         scope = COALESCE((SELECT scope FROM note_books WHERE id = ?2), 'workspace') \
         WHERE id = ?1 AND deleted_at = ''",
        params![id, book_id, sort_order],
    )?;
    if changed == 0 {
        return Ok(None);
    }
    meta_of(conn, id)
}

/// Writes the positions the caller gave: each id's `sort_order` becomes its index in `ids`.
///
/// The caller sends **one book's whole note list**, in the order the user arranged it. Positions are
/// only ever compared within a book (see the `idx_notes_book` index), so a list from one book never
/// disturbs another's — and a gap left behind in the *source* book by a note that moved out is
/// harmless, because nothing reads these numbers except the ordering.
///
/// `updated_at` is deliberately untouched, for the reason [`move_note`] gives and then some.
/// Arranging a list is filing, not writing; and since the hand-made order is what the sidebar shows
/// by default, stamping it here would also make every drag look like an edit in the "last edited"
/// ordering the user can switch back to.
/// In one transaction, because a list is a single fact: a failure part-way through would leave the
/// book holding half of one arrangement and half of another, which is an order nobody chose and
/// which the next drag would then be written on top of.
pub fn reorder_notes(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (index, id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE notes SET sort_order = ?2 WHERE id = ?1",
            params![id, index as i64],
        )?;
    }
    tx.commit()
}

pub fn set_note_pinned(conn: &Connection, id: &str, pinned: bool) -> rusqlite::Result<()> {
    conn.execute("UPDATE notes SET pinned = ?2 WHERE id = ?1", params![id, pinned])?;
    Ok(())
}

/// Deletes a note for good, **history included** — the row and every `doc_versions` row it left.
///
/// One transaction, because the pair is one fact: a note gone with its versions still there is the
/// text the user deleted, surviving in the database and in every backup made afterwards. Reached
/// only through the trash ([`purge_note`], [`empty_trash`], [`purge_expired_trash`]).
fn delete_note_for_good(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let tx = conn.unchecked_transaction()?;
    let removed = tx.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    tx.execute(
        "DELETE FROM doc_versions WHERE kind = 'note' AND doc_id = ?1",
        params![id],
    )?;
    tx.commit()?;
    Ok(removed > 0)
}

// ---------------------------------------------------------------------------
// Trash
// ---------------------------------------------------------------------------

/// A trashed note as the trash lists it — metadata, never the body, like the tree.
#[derive(Debug, Clone, Serialize)]
pub struct NoteTrashRow {
    pub id: String,
    pub workspace_id: String,
    pub book_id: Option<String>,
    /// The book it was in, when that book still exists; empty when the book was deleted too — which
    /// is how most notes arrive here in bulk.
    pub book_name: String,
    pub title: String,
    pub excerpt: String,
    pub word_count: i64,
    pub scope: String,
    pub deleted_at: String,
}

/// Moves a note to the trash. `false` when there was no live note by that id.
///
/// Its versions stay: restoring a note without its history would restore half of it.
pub fn trash_note(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let changed = conn.execute(
        "UPDATE notes SET deleted_at = ?2 WHERE id = ?1 AND deleted_at = ''",
        params![id, now()],
    )?;
    Ok(changed > 0)
}

/// The trash one workspace sees: its own trashed notes and the global ones, newest first — the same
/// `workspace_id = ?1 OR scope = 'global'` every read in this file makes (see `codeflow-row-scope`).
pub fn list_trash(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<NoteTrashRow>> {
    let mut statement = conn.prepare(
        "SELECT n.id, n.workspace_id, n.book_id, COALESCE(b.name, ''), n.title, n.excerpt, \
                n.word_count, n.scope, n.deleted_at \
         FROM notes n LEFT JOIN note_books b ON b.id = n.book_id \
         WHERE (n.workspace_id = ?1 OR n.scope = 'global' OR (n.scope = 'shared' AND n.book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND n.deleted_at <> '' \
         ORDER BY n.deleted_at DESC",
    )?;
    let rows = statement
        .query_map(params![workspace_id], |row| {
            Ok(NoteTrashRow {
                id: row.get(0)?,
                workspace_id: row.get(1)?,
                book_id: row.get(2)?,
                book_name: row.get(3)?,
                title: row.get(4)?,
                excerpt: row.get(5)?,
                word_count: row.get(6)?,
                scope: row.get(7)?,
                deleted_at: row.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// Takes a note out of the trash, back into its book — or, when the book went with it, into the
/// first book of its workspace, or into a new one named `fallback_book_name` when there is none.
///
/// Every note has a book (see [`create_note`]), and a note restored into none would be restored
/// into nowhere. The name comes from the caller because it is a translated string. Appended at the
/// end of the destination, and `scope` re-inherited from it, the two things [`move_note`] does.
/// `None` when there is no trashed note by that id.
pub fn restore_note(
    conn: &Connection,
    id: &str,
    fallback_book_name: &str,
) -> rusqlite::Result<Option<NoteMeta>> {
    let tx = conn.unchecked_transaction()?;
    let Some((workspace_id, book_id)) = tx
        .query_row(
            "SELECT workspace_id, book_id FROM notes WHERE id = ?1 AND deleted_at <> ''",
            params![id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    let still_there = match &book_id {
        Some(book) => tx
            .query_row("SELECT 1 FROM note_books WHERE id = ?1", params![book], |_| Ok(()))
            .optional()?
            .is_some(),
        None => false,
    };
    let destination = match (still_there, book_id) {
        (true, Some(book)) => book,
        _ => {
            let first: Option<String> = tx
                .query_row(
                    "SELECT id FROM note_books WHERE workspace_id = ?1 AND parent_id IS NULL \
                     ORDER BY sort_order, name LIMIT 1",
                    params![&workspace_id],
                    |row| row.get(0),
                )
                .optional()?;
            match first {
                Some(book) => book,
                None => create_book(&tx, &workspace_id, None, fallback_book_name, "")?.id,
            }
        }
    };
    let sort_order: i64 = tx.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM notes \
         WHERE book_id = ?1 AND deleted_at = ''",
        params![&destination],
        |row| row.get(0),
    )?;
    tx.execute(
        "UPDATE notes SET deleted_at = '', book_id = ?2, sort_order = ?3, \
         scope = COALESCE((SELECT scope FROM note_books WHERE id = ?2), 'workspace') \
         WHERE id = ?1",
        params![id, &destination, sort_order],
    )?;
    tx.commit()?;
    meta_of(conn, id)
}

/// Deletes one trashed note for good, history included. Only a trashed one: a mis-wired call with
/// a live note's id deletes nothing.
pub fn purge_note(conn: &Connection, id: &str) -> rusqlite::Result<bool> {
    let trashed = conn
        .query_row(
            "SELECT 1 FROM notes WHERE id = ?1 AND deleted_at <> ''",
            params![id],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !trashed {
        return Ok(false);
    }
    delete_note_for_good(conn, id)
}

/// Empties the trash one workspace sees (its own and the global notes), for good. Returns how many
/// notes went.
pub fn empty_trash(conn: &Connection, workspace_id: &str) -> rusqlite::Result<usize> {
    let ids: Vec<String> = conn
        .prepare(
            "SELECT id FROM notes \
             WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND deleted_at <> ''",
        )?
        .query_map(params![workspace_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut removed = 0;
    for id in ids {
        if delete_note_for_good(conn, &id)? {
            removed += 1;
        }
    }
    Ok(removed)
}

/// The launch-time sweep: every note trashed more than [`TRASH_DAYS`] before `now` goes for good,
/// and so does every note version whose note no longer exists at all.
///
/// The second half is for rows nobody can reach any more — the history of notes deleted before the
/// trash existed (a notebook's delete took its notes and left their versions behind), and of notes a
/// deleted workspace took with it. That history is the text the user deleted, surviving in the
/// database and in every backup, with no screen left that could show or remove it.
///
/// `now` is a parameter so the test does not wait a month. A `deleted_at` that does not parse is
/// kept rather than guessed at.
pub fn purge_expired_trash(
    conn: &Connection,
    now: chrono::DateTime<chrono::Utc>,
) -> rusqlite::Result<usize> {
    let cutoff = now - chrono::Duration::days(TRASH_DAYS);
    let trashed: Vec<(String, String)> = conn
        .prepare("SELECT id, deleted_at FROM notes WHERE deleted_at <> ''")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut removed = 0;
    for (id, deleted_at) in trashed {
        let expired = chrono::DateTime::parse_from_rfc3339(&deleted_at)
            .map(|at| at.with_timezone(&chrono::Utc) < cutoff)
            .unwrap_or(false);
        if expired && delete_note_for_good(conn, &id)? {
            removed += 1;
        }
    }
    conn.execute(
        "DELETE FROM doc_versions WHERE kind = 'note' \
         AND doc_id NOT IN (SELECT id FROM notes)",
        [],
    )?;
    Ok(removed)
}

/// Copies a note into the same book, under a caller-supplied name.
///
/// The name comes from the caller because "Copy of X" is a translated string and this layer has no
/// language. The copy is never pinned: pinning says "this is the one I keep coming back to", and
/// two identical rows at the top of the list is not what the user asked for by pressing duplicate.
pub fn duplicate_note(
    conn: &Connection,
    id: &str,
    title: &str,
) -> rusqlite::Result<Option<NoteMeta>> {
    let Some(source) = get_note(conn, id)? else {
        return Ok(None);
    };
    let Some(book_id) = source.book_id.as_deref() else {
        // Only reachable on a row the migration could not reach — a note written by a version that
        // allowed no book, in a database restored after this one ran. Copying it would make a
        // second unreachable note rather than a copy the user can open.
        return Ok(None);
    };
    // Not tied to the original's file, if it has one: two notes writing one file would undo each
    // other on every save. `create_note` writes the copy with no origin.
    create_note(
        conn,
        &source.workspace_id,
        book_id,
        title,
        &source.content,
        &source.tags,
    )
    .map(Some)
}

// ---------------------------------------------------------------------------
// The repository bridge
// ---------------------------------------------------------------------------

/// The live note mirroring `rel_path` of `project_id` in this workspace, if there is one.
///
/// Scoped to the workspace for the reason `diagram_queries::diagram_for_file` is: a note in another
/// workspace exists, but the view asking cannot open it.
pub fn note_for_file(
    conn: &Connection,
    workspace_id: &str,
    project_id: &str,
    rel_path: &str,
) -> rusqlite::Result<Option<NoteRow>> {
    conn.query_row(
        &format!(
            "SELECT {NOTE_COLUMNS} FROM notes \
             WHERE workspace_id = ?1 AND origin_project_id = ?2 AND origin_path = ?3 \
               AND deleted_at = '' \
             ORDER BY created_at LIMIT 1"
        ),
        params![workspace_id, project_id, rel_path],
        map_note,
    )
    .optional()
}

/// The book this workspace collects `project_id`'s Markdown files in, made on first use and named
/// after the repository.
///
/// Found by `origin_project_id`, never by name — see that column — so a book the user renamed still
/// receives the next file, and one they deleted is simply made again.
fn repo_book(
    conn: &Connection,
    workspace_id: &str,
    project_id: &str,
    project_name: &str,
) -> rusqlite::Result<String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM note_books WHERE workspace_id = ?1 AND origin_project_id = ?2 \
             ORDER BY sort_order LIMIT 1",
            params![workspace_id, project_id],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let book = create_book(conn, workspace_id, None, project_name, "")?;
    conn.execute(
        "UPDATE note_books SET origin_project_id = ?2 WHERE id = ?1",
        params![book.id, project_id],
    )?;
    Ok(book.id)
}

/// Files a Markdown file of a working tree as a note of this workspace — "Send to Notes" — and
/// answers with it.
///
/// Idempotent on `(workspace, project, path)`: sending the same file twice reaches the same note,
/// with its body refreshed from `content` (the file as the caller just read it), which is what
/// makes this a bridge rather than an import. A new note lands in the repository's book.
///
/// `content` comes in rather than being read here because this layer does not touch the
/// filesystem — the same split `diagram_queries::link_file` keeps.
#[allow(clippy::too_many_arguments)]
pub fn link_file(
    conn: &Connection,
    workspace_id: &str,
    project_id: &str,
    project_name: &str,
    rel_path: &str,
    title: &str,
    content: &str,
    tags: &str,
) -> rusqlite::Result<NoteRow> {
    if let Some(existing) = note_for_file(conn, workspace_id, project_id, rel_path)? {
        return pull_file(conn, &existing.id, content)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows);
    }
    // A trashed note still tied to this file would start writing it again the day it is restored,
    // beside the note made now. It comes back as an ordinary note instead.
    conn.execute(
        "UPDATE notes SET origin_project_id = '', origin_path = '' \
         WHERE workspace_id = ?1 AND origin_project_id = ?2 AND origin_path = ?3 \
           AND deleted_at <> ''",
        params![workspace_id, project_id, rel_path],
    )?;
    let book_id = repo_book(conn, workspace_id, project_id, project_name)?;
    let meta = create_note(conn, workspace_id, &book_id, title, content, tags)?;
    set_origin(conn, &meta.id, project_id, rel_path)?;
    get_note(conn, &meta.id)?.ok_or(rusqlite::Error::QueryReturnedNoRows)
}

/// Ties a note to the file it was just saved as — "Save in a repository".
///
/// `updated_at` is left alone: the body did not change, and the gallery sorts by recency.
pub fn set_origin(
    conn: &Connection,
    id: &str,
    project_id: &str,
    rel_path: &str,
) -> rusqlite::Result<Option<NoteMeta>> {
    conn.execute(
        "UPDATE notes SET origin_project_id = ?2, origin_path = ?3 WHERE id = ?1",
        params![id, project_id, rel_path],
    )?;
    meta_of(conn, id)
}

/// Writes what the working tree holds into a note that mirrors it, and answers with the row.
///
/// `Ok` with the row untouched when the body already matches, so re-reading an unchanged file costs
/// one comparison. `None` when the note is gone. The title and the tags stay: they are the note's,
/// and the file only holds the body.
///
/// **No version is recorded**, as in `diagram_queries::pull_file`: the change arrived from a
/// working tree, which is where its history already is.
pub fn pull_file(conn: &Connection, id: &str, content: &str) -> rusqlite::Result<Option<NoteRow>> {
    let Some(existing) = get_note(conn, id)? else {
        return Ok(None);
    };
    if existing.content == content {
        return Ok(Some(existing));
    }
    let (excerpt, word_count) = derive(content);
    conn.execute(
        "UPDATE notes SET content = ?2, excerpt = ?3, word_count = ?4, updated_at = ?5 \
         WHERE id = ?1 AND deleted_at = ''",
        params![id, content, excerpt, word_count, now()],
    )?;
    get_note(conn, id)
}

/// Cuts a note loose from its file. The body stays as it is; the note stops writing the file and
/// stops being rewritten by it. The file stays too — it is the repository's.
pub fn unlink_file(conn: &Connection, id: &str) -> rusqlite::Result<Option<NoteMeta>> {
    conn.execute(
        "UPDATE notes SET origin_project_id = '', origin_path = '' WHERE id = ?1",
        params![id],
    )?;
    meta_of(conn, id)
}

/// Whether any note — live or trashed, in any workspace — still names `rel_path` of `project_id`.
/// See `repo_files::free_path`.
pub fn origin_taken(conn: &Connection, project_id: &str, rel_path: &str) -> rusqlite::Result<bool> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM notes WHERE origin_project_id = ?1 AND origin_path = ?2)",
        params![project_id, rel_path],
        |row| row.get(0),
    )
}

// ---------------------------------------------------------------------------
// Books
// ---------------------------------------------------------------------------

pub fn create_book(
    conn: &Connection,
    workspace_id: &str,
    parent_id: Option<&str>,
    name: &str,
    color: &str,
) -> rusqlite::Result<NoteBookRow> {
    let id = Uuid::new_v4().to_string();
    let timestamp = now();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_books \
         WHERE workspace_id = ?1 AND parent_id IS ?2",
        params![workspace_id, parent_id],
        |row| row.get(0),
    )?;
    // A sub-book inherits its parent's scope: a workspace-only book inside a global one would be
    // a folder that is present and empty from every workspace but its home. A book made at the
    // root is workspace-scoped, which is where every book starts.
    let scope: String = match parent_id {
        Some(parent) => conn
            .query_row("SELECT scope FROM note_books WHERE id = ?1", params![parent], |row| {
                row.get(0)
            })
            .optional()?
            .unwrap_or_else(|| "workspace".to_string()),
        None => "workspace".to_string(),
    };
    conn.execute(
        &format!(
            "INSERT INTO note_books ({BOOK_COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"
        ),
        params![
            id,
            workspace_id,
            parent_id,
            name,
            color,
            sort_order,
            timestamp,
            timestamp,
            scope
        ],
    )?;
    if let (true, Some(parent)) = (scope == super::scope_shares::SCOPE_SHARED, parent_id) {
        super::scope_shares::inherit(conn, &id, parent)?;
    }
    Ok(NoteBookRow {
        id,
        workspace_id: workspace_id.to_string(),
        parent_id: parent_id.map(str::to_string),
        name: name.to_string(),
        color: color.to_string(),
        sort_order,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        scope,
        local_only: false,
    })
}

pub fn rename_book(conn: &Connection, id: &str, name: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE note_books SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now()],
    )?;
    Ok(())
}

pub fn set_book_color(conn: &Connection, id: &str, color: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE note_books SET color = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, color, now()],
    )?;
    Ok(())
}

/// Whether `book_id` is `ancestor_id` or sits underneath it.
///
/// The guard on [`move_book`]. Dropping a book into its own descendant would produce a ring of
/// rows that is unreachable from the root — every one of them still in the table, none of them on
/// screen, and no way back to them through the UI that lost them. SQLite's foreign key does not
/// prevent this: a cycle satisfies every `parent_id` reference in it.
fn is_within(conn: &Connection, book_id: &str, ancestor_id: &str) -> rusqlite::Result<bool> {
    let mut current = Some(book_id.to_string());
    // Bounded by the number of rows: a database that already contains a cycle (hand-edited, or
    // restored from a version without this guard) must not spin here.
    let depth: i64 =
        conn.query_row("SELECT COUNT(*) FROM note_books", [], |row| row.get(0))?;
    for _ in 0..=depth {
        let Some(id) = current else { return Ok(false) };
        if id == ancestor_id {
            return Ok(true);
        }
        current = conn
            .query_row(
                "SELECT parent_id FROM note_books WHERE id = ?1",
                params![id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()?
            .flatten();
    }
    Ok(false)
}

/// Refiles a book, subtree and all. `parent_id` of `None` is the root.
///
/// `Ok(false)` means the move was refused because it would have put the book inside itself —
/// a legitimate thing for a drag to attempt, not an error to raise.
pub fn move_book(
    conn: &Connection,
    id: &str,
    parent_id: Option<&str>,
) -> rusqlite::Result<bool> {
    if let Some(parent) = parent_id {
        if parent == id || is_within(conn, parent, id)? {
            return Ok(false);
        }
    }
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_books \
         WHERE workspace_id = (SELECT workspace_id FROM note_books WHERE id = ?1) \
           AND parent_id IS ?2",
        params![id, parent_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "UPDATE note_books SET parent_id = ?2, sort_order = ?3, updated_at = ?4 WHERE id = ?1",
        params![id, parent_id, sort_order, now()],
    )?;
    // Dropping a book into a global one makes it global, and dragging it back to the root takes it
    // off every other shelf — the subtree follows either way. Routed through `set_book_scope`
    // rather than an UPDATE here so there is one place that knows a scope change has to reach the
    // notes as well as the books.
    let scope: String = match parent_id {
        Some(parent) => conn
            .query_row("SELECT scope FROM note_books WHERE id = ?1", params![parent], |row| {
                row.get(0)
            })
            .optional()?
            .unwrap_or_else(|| "workspace".to_string()),
        None => "workspace".to_string(),
    };
    // A shared parent hands its list down, as `create_book` does.
    let list = match (scope.as_str(), parent_id) {
        (super::scope_shares::SCOPE_SHARED, Some(parent)) => Some(super::scope_shares::shares_of(conn, &[parent.to_string()])?),
        _ => None,
    };
    set_book_scope_with(conn, id, scope != "workspace", list.as_deref())?;
    Ok(true)
}

/// Puts a book — and everything under it — on every workspace's shelf, or takes it back off.
///
/// The whole subtree, for the reason [`create_book`] inherits: a global book whose sub-book is not
/// global renders, from every workspace but its home, as a folder that is there and empty. The
/// notes go too, because `notes.scope` is what [`load_tree`]'s notes query filters on — it is
/// denormalised from here precisely so that read stays one statement with no join, and this is the
/// function that owes it.
///
/// One transaction: a subtree half on the shelf is a state no user asked for and none can see.
#[cfg(test)]
pub fn set_book_scope(conn: &Connection, id: &str, global: bool) -> rusqlite::Result<()> {
    set_book_scope_with(conn, id, global, None)
}

/// [`set_book_scope`], or onto the shelves of the `workspaces` named — see `scope_shares`. Every
/// book in the subtree gets the root's list; the notes follow through their book.
pub fn set_book_scope_with(
    conn: &Connection,
    id: &str,
    global: bool,
    workspaces: Option<&[String]>,
) -> rusqlite::Result<()> {
    const SUBTREE: &str = "WITH RECURSIVE subtree(id) AS ( \
             SELECT ?1 \
             UNION ALL \
             SELECT book.id FROM note_books book JOIN subtree ON book.parent_id = subtree.id \
         ) ";
    let Some(home) = conn
        .query_row("SELECT workspace_id FROM note_books WHERE id = ?1", params![id], |row| row.get::<_, String>(0))
        .optional()?
    else {
        return Ok(());
    };
    let (asked, list) = super::scope_shares::resolve(global, workspaces);
    let tx = conn.unchecked_transaction()?;
    let scope = super::scope_shares::write(&tx, id, &home, asked, &list)?;
    let below: Vec<String> = tx
        .prepare(&format!("{SUBTREE} SELECT id FROM subtree WHERE id != ?1"))?
        .query_map(params![id], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for book in &below {
        tx.execute("DELETE FROM scope_shares WHERE row_id = ?1", params![book])?;
        if scope == super::scope_shares::SCOPE_SHARED {
            super::scope_shares::inherit(&tx, book, id)?;
        }
    }
    tx.execute(
        &format!("{SUBTREE} UPDATE notes SET scope = ?2 WHERE book_id IN (SELECT id FROM subtree)"),
        params![id, scope],
    )?;
    tx.execute(
        &format!(
            "{SUBTREE} UPDATE note_books SET scope = ?2, updated_at = ?3 \
             WHERE id IN (SELECT id FROM subtree)"
        ),
        params![id, scope, now()],
    )?;
    tx.commit()
}

/// Moves a book and everything under it to another workspace, and files it *there* rather than
/// leaving it global — "move to workspace" is the answer to "this belongs somewhere else", not a
/// second way to spell "everywhere".
///
/// Deliberately not routed through [`move_book`], which is about the tree and refuses to think
/// about workspaces at all. The book lands at the root of its new home, because the parent it had
/// belongs to the workspace it just left.
pub fn move_book_to_workspace(
    conn: &Connection,
    id: &str,
    workspace_id: &str,
) -> rusqlite::Result<()> {
    const SUBTREE: &str = "WITH RECURSIVE subtree(id) AS ( \
             SELECT ?1 \
             UNION ALL \
             SELECT book.id FROM note_books book JOIN subtree ON book.parent_id = subtree.id \
         ) ";
    let tx = conn.unchecked_transaction()?;
    let sort_order: i64 = tx.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_books \
         WHERE workspace_id = ?1 AND parent_id IS NULL",
        params![workspace_id],
        |row| row.get(0),
    )?;
    tx.execute(
        &format!(
            "{SUBTREE} UPDATE notes SET workspace_id = ?2, scope = 'workspace' \
             WHERE book_id IN (SELECT id FROM subtree)"
        ),
        params![id, workspace_id],
    )?;
    tx.execute(
        &format!(
            "{SUBTREE} UPDATE note_books SET workspace_id = ?2, scope = 'workspace', \
             updated_at = ?3 WHERE id IN (SELECT id FROM subtree)"
        ),
        params![id, workspace_id, now()],
    )?;
    tx.execute(
        "UPDATE note_books SET parent_id = NULL, sort_order = ?2 WHERE id = ?1",
        params![id, sort_order],
    )?;
    tx.commit()
}

/// The books' half of [`reorder_notes`]: one parent's children, in the order the user arranged them.
///
/// `updated_at` is left alone here too. Nothing orders books by it, but a reorder that bumped it
/// would make "when did I last touch this book" mean "when did I last drag something past it".
pub fn reorder_books(conn: &Connection, ids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for (index, id) in ids.iter().enumerate() {
        tx.execute(
            "UPDATE note_books SET sort_order = ?2 WHERE id = ?1",
            params![id, index as i64],
        )?;
    }
    tx.commit()
}

/// Deletes a book and its subbooks, and moves **every note in any of them to the trash**.
///
/// This used to leave the notes behind at the root, which was the recoverable outcome while "no
/// book" was a place a note could be. It no longer is (see [`create_note`]), so a surviving live
/// note would be a row no view can reach. It then deleted them outright — and left their versions
/// behind, so the text the user deleted survived in the database and in every backup with nothing
/// able to show or remove it. Now they go to the trash with their history, like a note deleted on
/// its own: a book deleted by mistake is recovered note by note, and emptying the trash (or the
/// thirty-day sweep) takes the history with them. [`restore_note`] files a note whose book is gone.
///
/// The notes are trashed first and in the same transaction as the books; the book's delete then
/// leaves them with no `book_id` (the table's `ON DELETE SET NULL`), which is fine for a trashed row
/// and is exactly what `restore_note` looks for.
pub fn delete_book(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "WITH RECURSIVE subtree(id) AS ( \
             SELECT ?1 \
             UNION ALL \
             SELECT book.id FROM note_books book JOIN subtree ON book.parent_id = subtree.id \
         ) \
         UPDATE notes SET deleted_at = ?2 \
         WHERE book_id IN (SELECT id FROM subtree) AND deleted_at = ''",
        params![id, now()],
    )?;
    // The subbooks go with it through `note_books.parent_id`'s own `ON DELETE CASCADE`.
    tx.execute("DELETE FROM note_books WHERE id = ?1", params![id])?;
    tx.commit()
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

pub fn create_template(
    conn: &Connection,
    workspace_id: &str,
    name: &str,
    description: &str,
    icon: &str,
    content: &str,
    tags: &str,
) -> rusqlite::Result<NoteTemplateRow> {
    let id = Uuid::new_v4().to_string();
    let timestamp = now();
    let sort_order: i64 = conn.query_row(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM note_templates WHERE workspace_id = ?1",
        params![workspace_id],
        |row| row.get(0),
    )?;
    conn.execute(
        &format!("INSERT INTO note_templates ({TEMPLATE_COLUMNS}) \
                  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)"),
        params![
            id,
            workspace_id,
            name,
            description,
            icon,
            content,
            tags,
            sort_order,
            timestamp,
            timestamp
        ],
    )?;
    Ok(NoteTemplateRow {
        id,
        workspace_id: workspace_id.to_string(),
        name: name.to_string(),
        description: description.to_string(),
        icon: icon.to_string(),
        content: content.to_string(),
        tags: tags.to_string(),
        sort_order,
        created_at: timestamp.clone(),
        updated_at: timestamp,
    })
}

pub fn update_template(conn: &Connection, row: &NoteTemplateRow) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE note_templates SET name = ?2, description = ?3, icon = ?4, content = ?5, \
         tags = ?6, sort_order = ?7, updated_at = ?8 WHERE id = ?1",
        params![
            row.id,
            row.name,
            row.description,
            row.icon,
            row.content,
            row.tags,
            row.sort_order,
            now()
        ],
    )?;
    Ok(())
}

pub fn delete_template(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM note_templates WHERE id = ?1", params![id])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/// Notes whose **body** — or whose meetings' **transcripts** — hold every word of `query`, with the
/// stretch of text around the first match.
///
/// Titles and tags are deliberately not searched here. The frontend is already holding every
/// [`NoteMeta`] in the workspace, so it filters those itself as the user types — no round trip, no
/// debounce, results on the keystroke. What it cannot do is look inside bodies it never loaded,
/// and that is the entire job of this function.
///
/// **Words, not a string, and without their accents.** «configuracion despliegue» finds a note that
/// says "el despliegue … la Configuración", in either order and anywhere in it: each word is matched
/// as a prefix, case and accents folded on both sides — Spanish is typed without accents as often as
/// with them. Bodies go through the FTS5 index (`notes_fts`, see `add_notes_fts`), ranked by
/// relevance after the pinned ones; a query with no word in it at all (`%`, `→`) falls back to the
/// old character-for-character scan.
///
/// A note whose body does not match but one of its meetings said all the words in one line comes
/// back with that line as its snippet and the meeting and moment it was said in.
pub fn search_notes(
    conn: &Connection,
    workspace_id: &str,
    query: &str,
    limit: i64,
) -> rusqlite::Result<Vec<NoteSearchHit>> {
    let needle = query.trim();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let words = query_words(needle);
    if words.is_empty() {
        return scan_bodies(conn, workspace_id, needle, limit);
    }

    let mut hits: Vec<NoteSearchHit> = Vec::new();
    let indexed = conn
        .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'notes_fts'", [], |_| Ok(()))
        .optional()?
        .is_some();
    if indexed {
        let fts_query = words.iter().map(|word| format!("\"{word}\"*")).collect::<Vec<_>>().join(" ");
        let mut statement = conn.prepare(
            "SELECT n.id, n.content FROM notes_fts f JOIN notes n ON n.id = f.note_id \
             WHERE notes_fts MATCH ?1 AND (n.workspace_id = ?2 OR n.scope = 'global' OR (n.scope = 'shared' AND n.book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?2))) AND n.deleted_at = '' \
             ORDER BY n.pinned DESC, bm25(notes_fts) LIMIT ?3",
        )?;
        let mut rows = statement.query(params![fts_query, workspace_id, limit])?;
        while let Some(row) = rows.next()? {
            let content: String = row.get(1)?;
            let (snippet, start, len) = snippet_for_words(&content, &words).unwrap_or_else(|| {
                (content.chars().take(SNIPPET_PAD * 2).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "), 0, 0)
            });
            hits.push(NoteSearchHit {
                id: row.get(0)?,
                snippet,
                match_start: start as i64,
                match_len: len as i64,
                meeting_id: None,
                at_ms: None,
            });
        }
    } else {
        let mut statement = conn.prepare(
            "SELECT id, content FROM notes \
             WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND deleted_at = '' \
             ORDER BY pinned DESC, updated_at DESC",
        )?;
        let mut rows = statement.query(params![workspace_id])?;
        while let Some(row) = rows.next()? {
            let content: String = row.get(1)?;
            let folded = fold_text(&content);
            if !words.iter().all(|word| folded.contains(word.as_str())) {
                continue;
            }
            let Some((snippet, start, len)) = snippet_for_words(&content, &words) else { continue };
            hits.push(NoteSearchHit {
                id: row.get(0)?,
                snippet,
                match_start: start as i64,
                match_len: len as i64,
                meeting_id: None,
                at_ms: None,
            });
            if hits.len() as i64 >= limit {
                break;
            }
        }
    }

    if (hits.len() as i64) < limit {
        search_transcripts(conn, workspace_id, &words, limit, &mut hits)?;
    }
    Ok(hits)
}

/// The transcript half of [`search_notes`]: the first line, per note not already found, that says
/// every word. Newest meeting first. Lines are scanned rather than indexed — they are rewritten in
/// bulk on every transcription, which an FTS index keyed by line would have to follow row by row.
fn search_transcripts(
    conn: &Connection,
    workspace_id: &str,
    words: &[String],
    limit: i64,
    hits: &mut Vec<NoteSearchHit>,
) -> rusqlite::Result<()> {
    let exists = conn
        .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meeting_lines'", [], |_| Ok(()))
        .optional()?
        .is_some();
    if !exists {
        return Ok(());
    }
    let mut seen: std::collections::HashSet<String> = hits.iter().map(|hit| hit.id.clone()).collect();
    let mut statement = conn.prepare(
        "SELECT n.id, m.id, l.start_ms, l.text FROM meeting_lines l \
         JOIN meetings m ON m.id = l.meeting_id JOIN notes n ON n.id = m.note_id \
         WHERE (n.workspace_id = ?1 OR n.scope = 'global' OR (n.scope = 'shared' AND n.book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND n.deleted_at = '' \
         ORDER BY m.started_at DESC, l.start_ms",
    )?;
    let mut rows = statement.query(params![workspace_id])?;
    while let Some(row) = rows.next()? {
        let note_id: String = row.get(0)?;
        if seen.contains(&note_id) {
            continue;
        }
        let text: String = row.get(3)?;
        let folded = fold_text(&text);
        if !words.iter().all(|word| folded.contains(word.as_str())) {
            continue;
        }
        let Some((snippet, start, len)) = snippet_for_words(&text, words) else { continue };
        seen.insert(note_id.clone());
        hits.push(NoteSearchHit {
            id: note_id,
            snippet,
            match_start: start as i64,
            match_len: len as i64,
            meeting_id: Some(row.get(1)?),
            at_ms: Some(row.get(2)?),
        });
        if hits.len() as i64 >= limit {
            break;
        }
    }
    Ok(())
}

/// The old matcher, for a query with no word in it: `query` as a run of characters, case folded.
fn scan_bodies(conn: &Connection, workspace_id: &str, needle: &str, limit: i64) -> rusqlite::Result<Vec<NoteSearchHit>> {
    let mut statement = conn.prepare(
        "SELECT id, content FROM notes \
         WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND deleted_at = '' \
         ORDER BY pinned DESC, updated_at DESC",
    )?;
    let mut rows = statement.query(params![workspace_id])?;

    let mut hits = Vec::new();
    while let Some(row) = rows.next()? {
        let content: String = row.get(1)?;
        let Some((snippet, start, len)) = snippet_around(&content, needle) else {
            continue;
        };
        hits.push(NoteSearchHit {
            id: row.get(0)?,
            snippet,
            match_start: start as i64,
            match_len: len as i64,
            meeting_id: None,
            at_ms: None,
        });
        if hits.len() as i64 >= limit {
            break;
        }
    }
    Ok(hits)
}

/// One character, lower-cased and stripped of its accent — the folding FTS5's `unicode61
/// remove_diacritics 2` applies, done here one character to one so offsets survive it.
fn fold_char(c: char) -> char {
    match lower_one(c) {
        'á' | 'à' | 'ä' | 'â' | 'ã' | 'å' | 'ā' => 'a',
        'é' | 'è' | 'ë' | 'ê' | 'ē' | 'ę' | 'ě' => 'e',
        'í' | 'ì' | 'ï' | 'î' | 'ī' => 'i',
        'ó' | 'ò' | 'ö' | 'ô' | 'õ' | 'ō' | 'ø' => 'o',
        'ú' | 'ù' | 'ü' | 'û' | 'ū' | 'ů' => 'u',
        'ý' | 'ÿ' => 'y',
        'ñ' | 'ń' | 'ň' => 'n',
        'ç' | 'č' | 'ć' => 'c',
        'š' | 'ś' => 's',
        'ž' | 'ź' | 'ż' => 'z',
        'ř' => 'r',
        'ł' => 'l',
        'đ' | 'ď' => 'd',
        'ť' => 't',
        other => other,
    }
}

fn fold_text(text: &str) -> String {
    text.chars().map(fold_char).collect()
}

/// The query's words, folded: what is left once everything that is not a letter or a digit is a
/// separator — the same split FTS5's tokenizer makes of the bodies.
fn query_words(query: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    for word in fold_text(query).split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()) {
        if !words.iter().any(|known| known == word) {
            words.push(word.to_string());
        }
    }
    words
}

/// A window of `content` around the earliest place any of `words` occurs, folded, and that word's
/// place inside the window — in characters, like [`snippet_around`].
fn snippet_for_words(content: &str, words: &[String]) -> Option<(String, usize, usize)> {
    let hay: Vec<char> = content.chars().collect();
    let folded: Vec<char> = hay.iter().map(|c| fold_char(*c)).collect();
    let mut best: Option<(usize, usize)> = None;
    for word in words {
        let needle: Vec<char> = word.chars().collect();
        if needle.is_empty() || needle.len() > folded.len() {
            continue;
        }
        if let Some(at) = folded.windows(needle.len()).position(|window| window == needle.as_slice()) {
            if best.is_none_or(|(known, _)| at < known) {
                best = Some((at, needle.len()));
            }
        }
    }
    let (at, len) = best?;
    let from = at.saturating_sub(SNIPPET_PAD);
    let to = (at + len + SNIPPET_PAD).min(hay.len());
    // Whitespace collapsed like `snippet_around`, tracking where the match moved to.
    let mut snippet = String::new();
    let mut start = 0;
    let mut last_space = true;
    let mut count = 0usize;
    for (index, c) in hay[from..to].iter().enumerate() {
        if from + index == at {
            start = count;
        }
        if c.is_whitespace() {
            if !last_space {
                snippet.push(' ');
                count += 1;
            }
            last_space = true;
        } else {
            snippet.push(*c);
            count += 1;
            last_space = false;
        }
    }
    let snippet = snippet.trim_end().to_string();
    let (snippet, start) = if from > 0 { (format!("…{snippet}"), start + 1) } else { (snippet, start) };
    let snippet = if to < hay.len() { format!("{snippet}…") } else { snippet };
    Some((snippet, start, len))
}

/// The notes that reference `title` with a `[[wiki link]]`, newest first.
///
/// The other half of a feature that only worked one way. Writing `[[Retro 12 May]]` in a note has
/// resolved to that note for a while; standing *in* "Retro 12 May" and asking what points at it had
/// no answer, so the note graph could only ever be walked forwards.
///
/// Matched with the same per-character folding `search_notes` documents at length, and for exactly
/// the same reason: a link written `[[configuracion]]` has to find a note called "Configuración",
/// which is precisely the case ASCII-only `LIKE` gets wrong. Whitespace inside the brackets is
/// normalised because people type `[[ Retro ]]`.
///
/// `exclude_id` keeps a note out of its own backlinks — a note that links to itself is a typo, not
/// a relationship worth drawing.
pub fn backlinks(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    exclude_id: &str,
    limit: i64,
) -> rusqlite::Result<Vec<NoteSearchHit>> {
    let wanted = fold_for_match(title);
    if wanted.is_empty() {
        return Ok(Vec::new());
    }

    let mut statement = conn.prepare(
        "SELECT id, content FROM notes \
         WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND id != ?2 AND deleted_at = '' \
         ORDER BY pinned DESC, updated_at DESC",
    )?;
    let mut rows = statement.query(params![workspace_id, exclude_id])?;

    let mut hits = Vec::new();
    while let Some(row) = rows.next()? {
        let content: String = row.get(1)?;
        let Some(offset) = find_wiki_link(&content, &wanted) else {
            continue;
        };
        // The snippet is taken around the literal `[[`, so the reader sees the sentence the link
        // sits in rather than the link on its own.
        let chars: Vec<char> = content.chars().collect();
        let start = offset.saturating_sub(60);
        let end = (offset + 120).min(chars.len());
        let snippet: String = chars[start..end].iter().collect();
        hits.push(NoteSearchHit {
            id: row.get(0)?,
            snippet,
            match_start: (offset - start) as i64,
            match_len: 2,
            meeting_id: None,
            at_ms: None,
        });
        if hits.len() as i64 >= limit {
            break;
        }
    }
    Ok(hits)
}

/// The workspace's notes as a graph: every live note, and a `(from, to)` edge for each `[[Title]]`
/// that names another of them (case- and accent-blind, like the links themselves). A note linking
/// one title twice is one edge; a link to a note that is not there draws nothing.
pub fn link_graph(conn: &Connection, workspace_id: &str) -> rusqlite::Result<(Vec<(String, String, String)>, Vec<(String, String)>)> {
    let mut statement = conn.prepare(
        "SELECT id, title, COALESCE(book_id, ''), content FROM notes \
         WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND deleted_at = '' ORDER BY updated_at DESC",
    )?;
    let rows: Vec<(String, String, String, String)> = statement
        .query_map(params![workspace_id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let by_title: std::collections::HashMap<String, String> =
        rows.iter().rev().map(|(id, title, _, _)| (fold_for_match(title), id.clone())).filter(|(t, _)| !t.is_empty()).collect();
    let mut edges = Vec::new();
    for (id, _, _, content) in &rows {
        let mut seen = std::collections::HashSet::new();
        for target in wiki_link_targets(content) {
            if let Some(to) = by_title.get(&fold_for_match(&target)) {
                if to != id && seen.insert(to.clone()) {
                    edges.push((id.clone(), to.clone()));
                }
            }
        }
    }
    let nodes = rows.into_iter().map(|(id, title, book, _)| (id, title, book)).collect();
    Ok((nodes, edges))
}

/// Every `[[…]]` target in `content`, in order — the same bounds as [`find_wiki_link`]: no newline,
/// at most 200 characters, a nested opener ends the first.
fn wiki_link_targets(content: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let end = after.find("]]");
        let nested = after.find("[[");
        match end {
            Some(end) if nested.is_none_or(|n| n > end) && end <= 200 && !after[..end].contains('\n') => {
                let target = after[..end].trim();
                // `[[Title|shown]]` and `[[Title#heading]]` name `Title`.
                let target = target.split(['|', '#']).next().unwrap_or(target).trim();
                if !target.is_empty() {
                    found.push(target.to_string());
                }
                rest = &after[end + 2..];
            }
            _ => rest = after,
        }
    }
    found
}

/// How many live notes other than `exclude_id` link to `title` — the number the rename question
/// states before anything is rewritten. Uncapped, unlike [`backlinks`]: "rewrite 100 notes" when it
/// is 340 would be a promise about the wrong amount of work.
pub fn count_linking_notes(
    conn: &Connection,
    workspace_id: &str,
    title: &str,
    exclude_id: &str,
) -> rusqlite::Result<usize> {
    let wanted = fold_for_match(title);
    if wanted.is_empty() {
        return Ok(0);
    }
    let mut statement = conn.prepare(
        "SELECT content FROM notes \
         WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND id != ?2 AND deleted_at = ''",
    )?;
    let mut rows = statement.query(params![workspace_id, exclude_id])?;
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let content: String = row.get(0)?;
        if find_wiki_link(&content, &wanted).is_some() {
            count += 1;
        }
    }
    Ok(count)
}

/// Points every `[[old]]` — and `[[old|label]]`, label kept — in the workspace's other live notes at
/// `new_title`, and answers with the notes it changed.
///
/// A rename used to break every link to the note silently: links resolve by title, so the day
/// "Retro" became "Retro 12 May" every `[[Retro]]` in the workspace pointed at nothing and nothing
/// said so. This is the other half of the rename, run only when the user said yes to the count
/// [`count_linking_notes`] gave them.
///
/// **One transaction for all of it**, because the rewrite is one fact: half the notes pointing at
/// the new title and half at the old is a state nobody asked for and nothing could explain. Each
/// note's previous text is recorded as a version on the way past (throttled like any save), so a
/// rewrite the user regrets is one restore away, note by note. The derived columns are rewritten with
/// the body, per the rule at the top of this file.
pub fn rewrite_links(
    conn: &Connection,
    workspace_id: &str,
    old_title: &str,
    new_title: &str,
    exclude_id: &str,
) -> rusqlite::Result<Vec<NoteMeta>> {
    let wanted = fold_for_match(old_title);
    let target = new_title.trim();
    // A title a link cannot carry: `]]` would close it early, `|` would start its label.
    if wanted.is_empty() || target.is_empty() || target.contains("]]") || target.contains('|') || target.contains('\n') {
        return Ok(Vec::new());
    }
    let tx = conn.unchecked_transaction()?;
    let candidates: Vec<(String, String, String)> = tx
        .prepare(
            "SELECT id, title, content FROM notes \
             WHERE (workspace_id = ?1 OR scope = 'global' OR (scope = 'shared' AND book_id IN (SELECT row_id FROM scope_shares WHERE workspace_id = ?1))) AND id != ?2 AND deleted_at = ''",
        )?
        .query_map(params![workspace_id, exclude_id], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let timestamp = now();
    let mut changed = Vec::new();
    for (id, title, content) in candidates {
        let Some(rewritten) = replace_wiki_links(&content, &wanted, target) else {
            continue;
        };
        super::version_queries::record_version(&tx, "note", &id, &title, &content, &timestamp)?;
        let (excerpt, word_count) = derive(&rewritten);
        tx.execute(
            "UPDATE notes SET content = ?2, excerpt = ?3, word_count = ?4, updated_at = ?5 \
             WHERE id = ?1",
            params![&id, &rewritten, excerpt, word_count, &timestamp],
        )?;
        changed.push(id);
    }
    tx.commit()?;
    let mut metas = Vec::with_capacity(changed.len());
    for id in changed {
        if let Some(meta) = meta_of(conn, &id)? {
            metas.push(meta);
        }
    }
    Ok(metas)
}

/// `content` with every `[[…]]` whose target folds to `wanted` pointed at `new_title`, or `None`
/// when it holds none. The same bounded scan [`find_wiki_link`] makes, so what is rewritten is
/// exactly what [`backlinks`] would have listed.
fn replace_wiki_links(content: &str, wanted: &str, new_title: &str) -> Option<String> {
    let chars: Vec<char> = content.chars().collect();
    let mut out = String::with_capacity(content.len());
    let mut index = 0;
    let mut replaced = false;
    while index < chars.len() {
        if index + 1 >= chars.len() || chars[index] != '[' || chars[index + 1] != '[' {
            out.push(chars[index]);
            index += 1;
            continue;
        }
        let mut cursor = index + 2;
        let mut close = None;
        while cursor + 1 < chars.len() && cursor < index + 2 + 200 {
            if chars[cursor] == '[' && chars[cursor + 1] == '[' {
                break;
            }
            if chars[cursor] == ']' && chars[cursor + 1] == ']' {
                close = Some(cursor);
                break;
            }
            cursor += 1;
        }
        let Some(close) = close else {
            out.push_str("[[");
            index += 2;
            continue;
        };
        let inner: String = chars[index + 2..close].iter().collect();
        let (link_target, label) = match inner.split_once('|') {
            Some((head, tail)) => (head, Some(tail)),
            None => (inner.as_str(), None),
        };
        if fold_for_match(link_target) == wanted {
            out.push_str("[[");
            out.push_str(new_title);
            if let Some(label) = label {
                out.push('|');
                out.push_str(label);
            }
            out.push_str("]]");
            replaced = true;
        } else {
            out.push_str("[[");
            out.push_str(&inner);
            out.push_str("]]");
        }
        index = close + 2;
    }
    replaced.then_some(out)
}

/// Case- and accent-insensitive folding, plus whitespace collapsed — the same comparison
/// `foldTitle` makes in the frontend, so a link resolves and back-links identically.
pub(crate) fn fold_for_match(text: &str) -> String {
    let lowered: String = text.trim().to_lowercase();
    let mut out = String::with_capacity(lowered.len());
    let mut last_was_space = false;
    for ch in lowered.chars() {
        // Combining marks dropped so `ó` and `o` compare equal. `nfd` is not available without a
        // unicode crate, so the common Latin-1 vowels are mapped directly — which is what the
        // titles in question actually contain.
        let mapped = match ch {
            'á' | 'à' | 'ä' | 'â' => 'a',
            'é' | 'è' | 'ë' | 'ê' => 'e',
            'í' | 'ì' | 'ï' | 'î' => 'i',
            'ó' | 'ò' | 'ö' | 'ô' => 'o',
            'ú' | 'ù' | 'ü' | 'û' => 'u',
            'ñ' => 'n',
            'ç' => 'c',
            other => other,
        };
        if mapped.is_whitespace() {
            if !last_was_space && !out.is_empty() {
                out.push(' ');
            }
            last_was_space = true;
        } else {
            out.push(mapped);
            last_was_space = false;
        }
    }
    out.trim_end().to_string()
}

/// The character offset of the first `[[title]]` in `content` matching the already-folded `wanted`.
fn find_wiki_link(content: &str, wanted: &str) -> Option<usize> {
    let chars: Vec<char> = content.chars().collect();
    let mut index = 0;
    while index + 1 < chars.len() {
        if chars[index] != '[' || chars[index + 1] != '[' {
            index += 1;
            continue;
        }
        // Find the closing `]]`, bounded two ways.
        //
        // The length cap is the obvious one: an unclosed `[[` is a typo, not a reason to scan the
        // rest of the note. The second is the one a test caught — stopping at the *next* `[[` as
        // well. Without it a stray opener swallows everything up to the closing brackets of a real
        // link further down, so the note that genuinely contains `[[a]]` is reported as containing
        // no link at all. A nested opener means the first one was never closed.
        let mut cursor = index + 2;
        let mut close = None;
        while cursor + 1 < chars.len() && cursor < index + 2 + 200 {
            if chars[cursor] == '[' && chars[cursor + 1] == '[' {
                break;
            }
            if chars[cursor] == ']' && chars[cursor + 1] == ']' {
                close = Some(cursor);
                break;
            }
            cursor += 1;
        }
        let Some(close) = close else {
            index += 2;
            continue;
        };
        let inner: String = chars[index + 2..close].iter().collect();
        // A `[[Title|label]]` link points at the part before the pipe.
        let target = inner.split('|').next().unwrap_or("");
        if fold_for_match(target) == wanted {
            return Some(index);
        }
        index = close + 2;
    }
    None
}

#[cfg(test)]
mod backlink_tests {
    use super::{find_wiki_link, fold_for_match};

    #[test]
    fn folding_ignores_case_accents_and_extra_spaces() {
        assert_eq!(fold_for_match("  Configuración  "), "configuracion");
        assert_eq!(fold_for_match("RETRO   12  May"), "retro 12 may");
        assert_eq!(fold_for_match("Año Nuevo"), "ano nuevo");
    }

    #[test]
    fn finds_a_link_regardless_of_how_it_was_typed() {
        let wanted = fold_for_match("Configuración");
        assert!(find_wiki_link("see [[configuracion]] for more", &wanted).is_some());
        assert!(find_wiki_link("see [[ Configuración ]] for more", &wanted).is_some());
        // The label form points at the part before the pipe.
        assert!(find_wiki_link("see [[Configuración|the setup]]", &wanted).is_some());
    }

    #[test]
    fn does_not_match_a_different_note() {
        let wanted = fold_for_match("Retro");
        assert!(find_wiki_link("see [[Retro 12 May]]", &wanted).is_none());
        assert!(find_wiki_link("the word retro appears bare", &wanted).is_none());
    }

    #[test]
    fn reports_the_offset_of_the_brackets() {
        let wanted = fold_for_match("a");
        assert_eq!(find_wiki_link("xx [[a]]", &wanted), Some(3));
    }

    #[test]
    fn survives_an_unclosed_bracket_pair() {
        let wanted = fold_for_match("a");
        // The stray `[[` must not swallow the rest of the note: the real link is at 29, where the
        // second `[[` starts.
        assert_eq!(find_wiki_link("[[ never closed ... and then [[a]]", &wanted), Some(29));
    }
}

/// A window of `content` around the first case-insensitive occurrence of `needle`, plus where the
/// match landed *inside that window*.
///
/// Offsets are in characters rather than bytes, because the only consumer is JavaScript — where a
/// string index is a UTF-16 unit and a byte offset into a Spanish note would land mid-character.
/// Characters are the closest of the three that is correct for everything short of an emoji, and
/// the marker being one unit wide on an astral character is a cosmetic miss in a search snippet.
fn snippet_around(content: &str, needle: &str) -> Option<(String, usize, usize)> {
    let hay: Vec<char> = content.chars().collect();
    // Lowercased one character at a time so the two vectors stay index-for-index with the
    // originals — `to_lowercase()` on the whole string can change its length (ẞ → ss), which would
    // put every offset after the first such character in the wrong place.
    let hay_lower: Vec<char> = hay.iter().map(|c| lower_one(*c)).collect();
    let needle_lower: Vec<char> = needle.chars().map(lower_one).collect();
    if needle_lower.is_empty() || needle_lower.len() > hay_lower.len() {
        return None;
    }

    let at = hay_lower
        .windows(needle_lower.len())
        .position(|window| window == needle_lower.as_slice())?;

    let from = at.saturating_sub(SNIPPET_PAD);
    let to = (at + needle_lower.len() + SNIPPET_PAD).min(hay.len());
    let mut snippet: String = hay[from..to].iter().collect();
    // Newlines would turn a one-line result row into three. The snippet is a fragment shown inline,
    // so its own line breaks are noise.
    snippet = snippet.split_whitespace().collect::<Vec<_>>().join(" ");
    if from > 0 {
        snippet.insert(0, '…');
    }
    if to < hay.len() {
        snippet.push('…');
    }

    // Re-found rather than arithmetic'd: collapsing whitespace above moved everything, and a
    // second search of a 120-character fragment is cheaper than tracking the shift through it.
    let snippet_lower: Vec<char> = snippet.chars().map(lower_one).collect();
    let start = snippet_lower
        .windows(needle_lower.len())
        .position(|window| window == needle_lower.as_slice())
        .unwrap_or(0);
    Some((snippet, start, needle_lower.len()))
}

/// `char::to_lowercase` yields an iterator because one character can lowercase into several. Taking
/// the first keeps the 1:1 index mapping the search above depends on, and the characters where the
/// two differ are not ones a case-insensitive match distinguishes anyway.
fn lower_one(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wiki_link_targets_are_read_with_their_bounds() {
        assert_eq!(wiki_link_targets("ver [[Retro 12]] y [[Plan|el plan]] o [[Diseño#API]]"), vec!["Retro 12", "Plan", "Diseño"]);
        assert_eq!(wiki_link_targets("roto [[sin cierre\n y [[bueno]]"), vec!["bueno"]);
    }

    /// A workspace with one book in it, `b1` — because a note without a book is no longer a state
    /// this module can produce. See [`create_note`].
    fn workspace() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        super::super::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                 VALUES ('w1', 'Flow', 'book', '#111', 0, '2026-01-01T00:00:00+00:00');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order,
                                     created_at, updated_at)
                 VALUES ('b1', 'w1', NULL, 'Cuaderno', '', 0,
                         '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00');",
        )
        .unwrap();
        conn
    }

    /// A second workspace beside `w1`, for the scope tests.
    fn with_second_workspace(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                 VALUES ('w2', 'Otro', 'book', '#222', 1, '2026-01-01T00:00:00+00:00');",
        )
        .unwrap();
    }

    /// The point of the feature: a global book, and the notes in it, are on the other workspace's
    /// shelf too — while a workspace-scoped one stays where it was made.
    #[test]
    fn a_global_book_and_its_notes_show_up_in_every_workspace() {
        let conn = workspace();
        with_second_workspace(&conn);
        create_note(&conn, "w1", "b1", "Runbook", "cuerpo", "[]").unwrap();

        assert!(load_tree(&conn, "w2").unwrap().books.is_empty(), "not global yet");

        set_book_scope(&conn, "b1", true).unwrap();

        let other = load_tree(&conn, "w2").unwrap();
        assert_eq!(other.books.len(), 1, "the global book is on w2's shelf");
        assert_eq!(other.notes.len(), 1, "and so is the note inside it");
        assert_eq!(other.notes[0].scope, "global");

        // And back off again, which must reach the note as well as the book.
        set_book_scope(&conn, "b1", false).unwrap();
        let other = load_tree(&conn, "w2").unwrap();
        assert!(other.books.is_empty() && other.notes.is_empty());
    }

    /// `set_book_scope` walks the subtree. A sub-book left behind would render, from every other
    /// workspace, as a folder that is there and empty.
    #[test]
    fn making_a_book_global_reaches_the_whole_subtree() {
        let conn = workspace();
        with_second_workspace(&conn);
        let child = create_book(&conn, "w1", Some("b1"), "Sub", "").unwrap();
        create_note(&conn, "w1", &child.id, "Dentro", "x", "[]").unwrap();

        set_book_scope(&conn, "b1", true).unwrap();

        let other = load_tree(&conn, "w2").unwrap();
        assert_eq!(other.books.len(), 2, "parent and child both travel");
        assert_eq!(other.notes.len(), 1, "and the note under the child");
    }

    /// A note written into a global book has to be global, or it would be invisible from every
    /// workspace but one — inside a book that is on all of their shelves.
    #[test]
    fn a_note_inherits_the_scope_of_the_book_it_is_written_into() {
        let conn = workspace();
        with_second_workspace(&conn);
        set_book_scope(&conn, "b1", true).unwrap();

        let note = create_note(&conn, "w1", "b1", "Nueva", "cuerpo", "[]").unwrap();
        assert_eq!(note.scope, "global");
        assert_eq!(load_tree(&conn, "w2").unwrap().notes.len(), 1);
    }

    /// Filing a note into a global book puts it on every shelf; dragging it back out takes it off.
    #[test]
    fn moving_a_note_re_inherits_the_destination_books_scope() {
        let conn = workspace();
        with_second_workspace(&conn);
        let global = create_book(&conn, "w1", None, "Compartido", "").unwrap();
        set_book_scope(&conn, &global.id, true).unwrap();
        let note = create_note(&conn, "w1", "b1", "Local", "x", "[]").unwrap();

        let moved = move_note(&conn, &note.id, &global.id).unwrap().unwrap();
        assert_eq!(moved.scope, "global");

        let back = move_note(&conn, &note.id, "b1").unwrap().unwrap();
        assert_eq!(back.scope, "workspace");
    }

    /// Search reads its own statement rather than `load_tree`'s, so it has its own way to miss the
    /// global rows.
    #[test]
    fn search_finds_notes_in_a_global_book_from_another_workspace() {
        let conn = workspace();
        with_second_workspace(&conn);
        create_note(&conn, "w1", "b1", "Runbook", "el procedimiento de despliegue", "[]").unwrap();
        set_book_scope(&conn, "b1", true).unwrap();

        let hits = search_notes(&conn, "w2", "despliegue", 10).unwrap();
        assert_eq!(hits.len(), 1);
    }

    /// "Move to workspace" files the book *there* rather than leaving it everywhere — and takes the
    /// subtree and the notes with it.
    #[test]
    fn moving_a_book_to_another_workspace_files_it_there() {
        let conn = workspace();
        with_second_workspace(&conn);
        let child = create_book(&conn, "w1", Some("b1"), "Sub", "").unwrap();
        create_note(&conn, "w1", &child.id, "Dentro", "x", "[]").unwrap();

        move_book_to_workspace(&conn, "b1", "w2").unwrap();

        let source = load_tree(&conn, "w1").unwrap();
        assert!(source.books.is_empty() && source.notes.is_empty(), "it left w1");
        let destination = load_tree(&conn, "w2").unwrap();
        assert_eq!(destination.books.len(), 2);
        assert_eq!(destination.notes.len(), 1);
        assert!(destination.books.iter().all(|b| b.scope == "workspace"), "filed, not global");
        let root = destination.books.iter().find(|b| b.id == "b1").unwrap();
        assert!(root.parent_id.is_none(), "it lands at the root of its new home");
    }

    #[test]
    fn the_excerpt_is_prose_with_the_marks_taken_out() {
        let excerpt = excerpt_of(
            "---\ntags: [a]\n---\n\n# Título\n\n```sh\nrm -rf /\n```\n\nEl **primer** párrafo con un [enlace](http://x) y una ![imagen](y.png).",
        );
        assert_eq!(
            excerpt,
            "Título El primer párrafo con un enlace y una .",
            "front matter and fenced code are skipped; heading and inline marks are stripped"
        );
    }

    #[test]
    fn an_excerpt_is_capped_on_a_word_boundary() {
        let excerpt = excerpt_of(&"palabra ".repeat(200));
        assert!(excerpt.chars().count() <= EXCERPT_CHARS + 1, "plus the ellipsis");
        assert!(excerpt.ends_with('…'));
        assert!(!excerpt.ends_with("palab…"), "cut between words, not inside one");
    }

    #[test]
    fn saving_rewrites_what_is_derived_from_the_body() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "T", "uno dos", "[]").unwrap();
        assert_eq!(note.word_count, 2);

        let saved = save_note(&conn, &note.id, "T", "uno dos tres cuatro", "[]")
            .unwrap()
            .unwrap();
        assert_eq!(saved.word_count, 4);
        assert_eq!(saved.excerpt, "uno dos tres cuatro");

        // And the list — which never reads `content` — agrees with the body that was written.
        let listed = load_tree(&conn, "w1").unwrap().notes.remove(0);
        assert_eq!(listed.excerpt, "uno dos tres cuatro");
        assert_eq!(listed.word_count, 4);
    }

    /// The bug the hand-made order exists to fix: with the sidebar ordered by `updated_at`, every
    /// autosave threw the note being written to the top and rearranged the list under the cursor.
    #[test]
    fn saving_a_note_leaves_its_place_in_the_hand_made_order() {
        let conn = workspace();
        let first = create_note(&conn, "w1", "b1", "Uno", "", "[]").unwrap();
        let second = create_note(&conn, "w1", "b1", "Dos", "", "[]").unwrap();
        assert_eq!((first.sort_order, second.sort_order), (0, 1), "appended, not prepended");

        let saved = save_note(&conn, &first.id, "Uno", "un cuerpo nuevo", "[]").unwrap().unwrap();
        assert_eq!(saved.sort_order, 0, "writing a note is not rearranging the list");
    }

    #[test]
    fn reordering_writes_the_positions_the_caller_gave_and_nothing_else() {
        let conn = workspace();
        let book = create_book(&conn, "w1", None, "Libro", "").unwrap();
        let a = create_note(&conn, "w1", &book.id, "A", "", "[]").unwrap();
        let b = create_note(&conn, "w1", &book.id, "B", "", "[]").unwrap();
        let c = create_note(&conn, "w1", &book.id, "C", "", "[]").unwrap();

        reorder_notes(&conn, &[c.id.clone(), a.id.clone(), b.id.clone()]).unwrap();

        let tree = load_tree(&conn, "w1").unwrap();
        let order_of = |id: &str| tree.notes.iter().find(|n| n.id == id).unwrap().sort_order;
        assert_eq!((order_of(&c.id), order_of(&a.id), order_of(&b.id)), (0, 1, 2));

        let touched = tree.notes.iter().find(|n| n.id == a.id).unwrap();
        assert_eq!(touched.updated_at, a.updated_at, "arranging a list is filing, not writing");
    }

    #[test]
    fn reordering_one_book_does_not_disturb_another() {
        let conn = workspace();
        let left = create_book(&conn, "w1", None, "Izquierda", "").unwrap();
        let right = create_book(&conn, "w1", None, "Derecha", "").unwrap();
        let a = create_note(&conn, "w1", &left.id, "A", "", "[]").unwrap();
        let b = create_note(&conn, "w1", &left.id, "B", "", "[]").unwrap();
        let x = create_note(&conn, "w1", &right.id, "X", "", "[]").unwrap();
        let y = create_note(&conn, "w1", &right.id, "Y", "", "[]").unwrap();

        reorder_notes(&conn, &[b.id.clone(), a.id.clone()]).unwrap();

        let tree = load_tree(&conn, "w1").unwrap();
        let order_of = |id: &str| tree.notes.iter().find(|n| n.id == id).unwrap().sort_order;
        assert_eq!((order_of(&b.id), order_of(&a.id)), (0, 1));
        assert_eq!((order_of(&x.id), order_of(&y.id)), (0, 1), "the other book is untouched");
    }

    #[test]
    fn books_are_reordered_the_same_way_and_load_in_that_order() {
        let conn = workspace();
        let a = create_book(&conn, "w1", None, "A", "").unwrap();
        let b = create_book(&conn, "w1", None, "B", "").unwrap();
        let c = create_book(&conn, "w1", None, "C", "").unwrap();

        // The whole sibling list, `b1` included — which is what the UI sends, and the reason it
        // does: positions are indexes into one list, so leaving a sibling out of it leaves that
        // sibling's number to collide with somebody else's.
        reorder_books(
            &conn,
            &[c.id.clone(), b.id.clone(), a.id.clone(), "b1".to_string()],
        )
        .unwrap();

        let books = load_tree(&conn, "w1").unwrap().books;
        assert_eq!(
            books.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
            vec!["C", "B", "A", "Cuaderno"],
            "load_tree already orders by sort_order — the drag decides the list"
        );
    }

    /// The rule "every note has a book" leaves nowhere to put a deleted book's notes, so the delete
    /// takes them — the whole subtree's, not just the top book's.
    #[test]
    fn deleting_a_book_takes_its_subbooks_and_every_note_inside_them() {
        let conn = workspace();
        let parent = create_book(&conn, "w1", None, "Padre", "").unwrap();
        let child = create_book(&conn, "w1", Some(&parent.id), "Hijo", "").unwrap();
        create_note(&conn, "w1", &parent.id, "Arriba", "cuerpo", "[]").unwrap();
        create_note(&conn, "w1", &child.id, "Abajo", "cuerpo", "[]").unwrap();
        let elsewhere = create_note(&conn, "w1", "b1", "Otro", "cuerpo", "[]").unwrap();

        delete_book(&conn, &parent.id).unwrap();

        let tree = load_tree(&conn, "w1").unwrap();
        assert_eq!(
            tree.books.iter().map(|f| f.id.as_str()).collect::<Vec<_>>(),
            vec!["b1"],
            "the subtree goes with the book",
        );
        assert_eq!(
            tree.notes.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(),
            vec![elsewhere.id.as_str()],
            "and so does everything written in it — but nothing outside it",
        );
        assert!(
            tree.notes.iter().all(|n| n.book_id.is_some()),
            "no note is ever left without a book",
        );
    }

    fn versions_of(conn: &Connection, id: &str) -> usize {
        super::super::version_queries::list_versions(conn, "note", id).unwrap().len()
    }

    fn remember_version(conn: &Connection, id: &str, text: &str) {
        super::super::version_queries::record_version(conn, "note", id, "t", text, &now()).unwrap();
    }

    /// The bug behind item one of the audit: a book's delete took its notes and left their history,
    /// so the deleted text stayed in the database and in every backup with no screen able to show
    /// or remove it. Now the notes go to the trash *with* their history, and emptying the trash
    /// takes both.
    #[test]
    fn deleting_a_book_trashes_its_notes_and_emptying_the_trash_takes_their_history() {
        let conn = workspace();
        let parent = create_book(&conn, "w1", None, "Padre", "").unwrap();
        let child = create_book(&conn, "w1", Some(&parent.id), "Hijo", "").unwrap();
        let top = create_note(&conn, "w1", &parent.id, "Arriba", "uno", "[]").unwrap();
        let deep = create_note(&conn, "w1", &child.id, "Abajo", "dos", "[]").unwrap();
        remember_version(&conn, &top.id, "uno antes");
        remember_version(&conn, &deep.id, "dos antes");

        delete_book(&conn, &parent.id).unwrap();

        assert!(load_tree(&conn, "w1").unwrap().notes.is_empty(), "gone from the shelf");
        let trash = list_trash(&conn, "w1").unwrap();
        assert_eq!(trash.len(), 2, "both are in the trash, the sub-book's too");
        assert!(trash.iter().all(|row| row.book_name.is_empty()), "their books are gone");
        assert_eq!(versions_of(&conn, &top.id), 1, "the history waits with the note");

        assert_eq!(empty_trash(&conn, "w1").unwrap(), 2);
        assert_eq!(versions_of(&conn, &top.id), 0, "and goes with it");
        assert_eq!(versions_of(&conn, &deep.id), 0);
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_trashed_note_is_invisible_to_every_read_but_the_trash() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Retro", "alfa beta", "[]").unwrap();
        let other = create_note(&conn, "w1", "b1", "Otra", "ver [[Retro]]", "[]").unwrap();
        assert!(trash_note(&conn, &note.id).unwrap());
        assert!(!trash_note(&conn, &note.id).unwrap(), "trashing twice changes nothing");

        assert!(get_note(&conn, &note.id).unwrap().is_none());
        assert!(search_notes(&conn, "w1", "alfa", 10).unwrap().is_empty());
        assert!(save_note(&conn, &note.id, "x", "y", "[]").unwrap().is_none(), "no autosave into the trash");
        assert!(move_note(&conn, &note.id, "b1").unwrap().is_none());
        assert_eq!(list_trash(&conn, "w1").unwrap()[0].id, note.id);
        // A trashed note's own links no longer count as links.
        trash_note(&conn, &other.id).unwrap();
        assert!(backlinks(&conn, "w1", "Retro", "", 10).unwrap().is_empty());
    }

    #[test]
    fn restoring_puts_a_note_back_where_it_was_or_somewhere_it_can_be_reached() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Vuelve", "x", "[]").unwrap();
        trash_note(&conn, &note.id).unwrap();
        let back = restore_note(&conn, &note.id, "Recuperadas").unwrap().unwrap();
        assert_eq!(back.book_id.as_deref(), Some("b1"), "its own book, which still exists");
        assert_eq!(load_tree(&conn, "w1").unwrap().notes.len(), 1);
        assert!(restore_note(&conn, &note.id, "Recuperadas").unwrap().is_none(), "not in the trash any more");

        // Its book gone and none left in the workspace: a book is made for it.
        let lonely = create_book(&conn, "w1", None, "Solo", "").unwrap();
        let inside = create_note(&conn, "w1", &lonely.id, "Dentro", "y", "[]").unwrap();
        conn.execute("DELETE FROM notes WHERE id = ?1", params![note.id]).unwrap();
        delete_book(&conn, &lonely.id).unwrap();
        conn.execute("DELETE FROM note_books", []).unwrap();
        let rescued = restore_note(&conn, &inside.id, "Recuperadas").unwrap().unwrap();
        let tree = load_tree(&conn, "w1").unwrap();
        assert_eq!(tree.books.len(), 1);
        assert_eq!(tree.books[0].name, "Recuperadas");
        assert_eq!(rescued.book_id.as_deref(), Some(tree.books[0].id.as_str()));
    }

    #[test]
    fn purge_refuses_a_live_note_and_takes_a_trashed_one_with_its_history() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Una", "x", "[]").unwrap();
        remember_version(&conn, &note.id, "antes");
        assert!(!purge_note(&conn, &note.id).unwrap(), "a live note is not purged");
        assert!(get_note(&conn, &note.id).unwrap().is_some());

        trash_note(&conn, &note.id).unwrap();
        assert!(purge_note(&conn, &note.id).unwrap());
        assert_eq!(versions_of(&conn, &note.id), 0);
        assert!(list_trash(&conn, "w1").unwrap().is_empty());
    }

    #[test]
    fn the_launch_sweep_takes_expired_trash_and_orphaned_history_only() {
        let conn = workspace();
        let old = create_note(&conn, "w1", "b1", "Vieja", "x", "[]").unwrap();
        let recent = create_note(&conn, "w1", "b1", "Reciente", "y", "[]").unwrap();
        let live = create_note(&conn, "w1", "b1", "Viva", "z", "[]").unwrap();
        remember_version(&conn, &old.id, "a");
        remember_version(&conn, &live.id, "b");
        // History a pre-trash delete left behind: a version with no note.
        remember_version(&conn, "gone-note", "c");
        let at = chrono::DateTime::parse_from_rfc3339("2026-09-01T00:00:00+00:00")
            .unwrap()
            .with_timezone(&chrono::Utc);
        conn.execute(
            "UPDATE notes SET deleted_at = ?2 WHERE id = ?1",
            params![old.id, (at - chrono::Duration::days(31)).to_rfc3339()],
        )
        .unwrap();
        conn.execute(
            "UPDATE notes SET deleted_at = ?2 WHERE id = ?1",
            params![recent.id, (at - chrono::Duration::days(29)).to_rfc3339()],
        )
        .unwrap();

        assert_eq!(purge_expired_trash(&conn, at).unwrap(), 1);

        let trash: Vec<String> = list_trash(&conn, "w1").unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(trash, vec![recent.id.clone()], "a month to the day is still kept");
        assert_eq!(versions_of(&conn, &old.id), 0);
        assert_eq!(versions_of(&conn, "gone-note"), 0, "orphaned history is swept");
        assert_eq!(versions_of(&conn, &live.id), 1, "a live note's history is not");
    }

    /// The row-scope rule the rest of this file follows: a global book's trashed notes are in every
    /// workspace's trash, and a workspace-scoped one only in its own.
    #[test]
    fn the_trash_follows_the_scope_of_what_is_in_it() {
        let conn = workspace();
        with_second_workspace(&conn);
        let shared = create_book(&conn, "w1", None, "Compartido", "").unwrap();
        set_book_scope(&conn, &shared.id, true).unwrap();
        let everywhere = create_note(&conn, "w1", &shared.id, "Global", "x", "[]").unwrap();
        let here = create_note(&conn, "w1", "b1", "Local", "y", "[]").unwrap();
        trash_note(&conn, &everywhere.id).unwrap();
        trash_note(&conn, &here.id).unwrap();

        let other: Vec<String> = list_trash(&conn, "w2").unwrap().into_iter().map(|r| r.id).collect();
        assert_eq!(other, vec![everywhere.id.clone()]);
        assert_eq!(empty_trash(&conn, "w2").unwrap(), 1, "w2 empties what it can see");
        assert_eq!(list_trash(&conn, "w1").unwrap().len(), 1, "w1's own is untouched");
    }

    /// Links resolve by title, so a rename used to break every `[[link]]` to the note in silence.
    #[test]
    fn renaming_rewrites_the_links_that_pointed_at_the_old_title() {
        let conn = workspace();
        let renamed = create_note(&conn, "w1", "b1", "Retro Mayo", "yo", "[]").unwrap();
        let linking = create_note(
            &conn,
            "w1",
            "b1",
            "Diario",
            "Ver [[retro mayo]] y [[ Retro Mayo |la retro]], no [[Retro]].",
            "[]",
        )
        .unwrap();
        let unrelated = create_note(&conn, "w1", "b1", "Nada", "[[Otra cosa]]", "[]").unwrap();

        assert_eq!(count_linking_notes(&conn, "w1", "Retro Mayo", &renamed.id).unwrap(), 1);
        let changed = rewrite_links(&conn, "w1", "Retro Mayo", "Retro 12 Mayo", &renamed.id).unwrap();
        assert_eq!(changed.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec![linking.id.as_str()]);

        let body = get_note(&conn, &linking.id).unwrap().unwrap().content;
        assert_eq!(body, "Ver [[Retro 12 Mayo]] y [[Retro 12 Mayo|la retro]], no [[Retro]].");
        assert_eq!(get_note(&conn, &unrelated.id).unwrap().unwrap().content, "[[Otra cosa]]");
        assert_eq!(versions_of(&conn, &linking.id), 1, "what it said before is one restore away");
        assert_eq!(count_linking_notes(&conn, "w1", "Retro Mayo", &renamed.id).unwrap(), 0);
        assert_eq!(count_linking_notes(&conn, "w1", "Retro 12 Mayo", &renamed.id).unwrap(), 1);
    }

    #[test]
    fn a_title_a_link_cannot_carry_rewrites_nothing() {
        let conn = workspace();
        let renamed = create_note(&conn, "w1", "b1", "A", "", "[]").unwrap();
        create_note(&conn, "w1", "b1", "B", "[[A]]", "[]").unwrap();
        for bad in ["", "  ", "x]]y", "x|y"] {
            assert!(rewrite_links(&conn, "w1", "A", bad, &renamed.id).unwrap().is_empty(), "{bad:?}");
        }
    }

    #[test]
    fn replacing_links_survives_unclosed_and_repeated_brackets() {
        let wanted = fold_for_match("A");
        assert_eq!(replace_wiki_links("[[A]] [[b]] [[a]]", &wanted, "Z").unwrap(), "[[Z]] [[b]] [[Z]]");
        assert_eq!(replace_wiki_links("[[ open [[A]]", &wanted, "Z").unwrap(), "[[ open [[Z]]");
        assert!(replace_wiki_links("[[A", &wanted, "Z").is_none());
        assert!(replace_wiki_links("sin enlaces", &wanted, "Z").is_none());
    }

    /// The upgrade path. A note written when "no book" was an ordinary place has to be brought
    /// inside one, or the books-first view has nowhere to show it from and it is simply gone.
    #[test]
    fn the_migration_files_notes_that_had_no_book() {
        let conn = workspace();
        conn.execute(
            "INSERT INTO notes (id, workspace_id, book_id, title, content, excerpt, tags, pinned, \
                                word_count, sort_order, created_at, updated_at) \
             VALUES ('n1', 'w1', NULL, 'Suelta', 'cuerpo', 'cuerpo', '[]', 0, 1, 0, ?1, ?1)",
            params!["2026-01-01T00:00:00+00:00"],
        )
        .unwrap();

        super::super::migrations::run(&conn).unwrap();

        let filed = get_note(&conn, "n1").unwrap().unwrap();
        assert_eq!(
            filed.book_id.as_deref(),
            Some("b1"),
            "into the workspace's first book rather than into one invented next to it",
        );
        assert_eq!(filed.updated_at, "2026-01-01T00:00:00+00:00", "filing is not writing");
    }

    #[test]
    fn a_book_cannot_be_dropped_inside_itself() {
        let conn = workspace();
        let parent = create_book(&conn, "w1", None, "Padre", "").unwrap();
        let child = create_book(&conn, "w1", Some(&parent.id), "Hijo", "").unwrap();
        let grandchild = create_book(&conn, "w1", Some(&child.id), "Nieto", "").unwrap();

        assert!(!move_book(&conn, &parent.id, Some(&grandchild.id)).unwrap());
        assert!(!move_book(&conn, &parent.id, Some(&parent.id)).unwrap());
        assert!(move_book(&conn, &grandchild.id, None).unwrap(), "outwards is always fine");

        let books = load_tree(&conn, "w1").unwrap().books;
        let parent_of = |id: &str| {
            books.iter().find(|f| f.id == id).unwrap().parent_id.clone()
        };
        assert_eq!(parent_of(&parent.id), None, "the refused moves changed nothing");
        assert_eq!(parent_of(&grandchild.id), None);
    }

    #[test]
    fn search_looks_inside_bodies_and_says_where_it_landed() {
        let conn = workspace();
        create_note(&conn, "w1", "b1", "Uno", "el despliegue usa Kubernetes en producción", "[]")
            .unwrap();
        create_note(&conn, "w1", "b1", "Dos", "nada que ver", "[]").unwrap();

        let hits = search_notes(&conn, "w1", "KUBERNETES", 20).unwrap();
        assert_eq!(hits.len(), 1, "case-insensitive, and only the body that matched");
        let hit = &hits[0];
        let start = hit.match_start as usize;
        let matched: String = hit
            .snippet
            .chars()
            .skip(start)
            .take(hit.match_len as usize)
            .collect();
        assert_eq!(matched, "Kubernetes", "the offset indexes the snippet, not the body");
    }

    #[test]
    fn search_treats_wildcards_as_characters() {
        let conn = workspace();
        create_note(&conn, "w1", "b1", "Uno", "cobertura del 100% del módulo", "[]").unwrap();
        create_note(&conn, "w1", "b1", "Dos", "sin cifras", "[]").unwrap();

        assert_eq!(search_notes(&conn, "w1", "100%", 20).unwrap().len(), 1);
        // Bare `%` would match every row if it reached LIKE unescaped.
        assert_eq!(search_notes(&conn, "w1", "%", 20).unwrap().len(), 1);
    }

    /// The bug SQL `LIKE` caused: it folds case for ASCII only, so an accented capital in the
    /// query never matched its lower-case self in the body — in a Spanish-first app.
    #[test]
    fn search_folds_case_on_accented_letters() {
        let conn = workspace();
        create_note(&conn, "w1", "b1", "Uno", "la acción del módulo de envío", "[]").unwrap();

        for query in ["ACCIÓN", "acción", "Módulo", "MÓDULO", "EnVíO"] {
            assert_eq!(
                search_notes(&conn, "w1", query, 20).unwrap().len(),
                1,
                "{query} should match"
            );
        }
        // Accents are folded too: Spanish is typed without them as often as with.
        assert_eq!(search_notes(&conn, "w1", "accion", 20).unwrap().len(), 1);
    }

    #[test]
    fn search_takes_words_in_any_order_without_their_accents() {
        let conn = workspace();
        create_note(&conn, "w1", "b1", "Uno", "Notas del despliegue.\n\nLa Configuración vive en el servidor.", "[]").unwrap();
        create_note(&conn, "w1", "b1", "Dos", "Solo la configuración, nada más.", "[]").unwrap();

        let hits = search_notes(&conn, "w1", "configuracion despliegue", 20).unwrap();
        assert_eq!(hits.len(), 1, "both words must be in the note");
        // Prefixes count, so a half-typed word already finds it.
        assert_eq!(search_notes(&conn, "w1", "desplie", 20).unwrap().len(), 1);
        assert_eq!(search_notes(&conn, "w1", "CONFIG", 20).unwrap().len(), 2);
        // The marker lands on the earliest word, accented as written.
        let hit = &hits[0];
        let matched: String = hit.snippet.chars().skip(hit.match_start as usize).take(hit.match_len as usize).collect();
        assert_eq!(matched, "despliegue");
    }

    #[test]
    fn the_index_follows_edits_and_deletes() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Uno", "alfa", "[]").unwrap();
        conn.execute("UPDATE notes SET content = 'beta' WHERE id = ?1", params![note.id]).unwrap();
        assert!(search_notes(&conn, "w1", "alfa", 20).unwrap().is_empty());
        assert_eq!(search_notes(&conn, "w1", "beta", 20).unwrap().len(), 1);
        conn.execute("DELETE FROM notes WHERE id = ?1", params![note.id]).unwrap();
        assert!(search_notes(&conn, "w1", "beta", 20).unwrap().is_empty());
    }

    #[test]
    fn a_meeting_transcript_is_searched_and_says_when() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Reunión", "Agenda", "[]").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO meetings (id, workspace_id, note_id, started_at, created_at, updated_at)
                 VALUES ('m1', 'w1', '{}', '2026-01-01', '2026-01-01', '2026-01-01');
             INSERT INTO meeting_lines (meeting_id, seq, channel, speaker, start_ms, end_ms, text)
                 VALUES ('m1', 0, 'mic', 'A', 1000, 2000, 'Hola a todos'),
                        ('m1', 1, 'mic', 'B', 64000, 66000, 'El presupuesto se aprobó el martes');",
            note.id
        ))
        .unwrap();
        let hits = search_notes(&conn, "w1", "aprobo presupuesto", 20).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].meeting_id.as_deref(), Some("m1"));
        assert_eq!(hits[0].at_ms, Some(64000));
        // A body match wins: the note is listed once, for its own text.
        let hits = search_notes(&conn, "w1", "agenda", 20).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].meeting_id.is_none());
    }

    #[test]
    fn a_snippet_offset_survives_accented_text() {
        let conn = workspace();
        create_note(
            &conn,
            "w1",
            "b1",
            "Uno",
            "áéíóú ñandú çedilla — la configuración del servidor",
            "[]",
        )
        .unwrap();
        let hits = search_notes(&conn, "w1", "configuración", 20).unwrap();
        let hit = &hits[0];
        let matched: String = hit
            .snippet
            .chars()
            .skip(hit.match_start as usize)
            .take(hit.match_len as usize)
            .collect();
        assert_eq!(matched, "configuración");
    }

    /// Every read in this module is filtered by workspace, and this is the test that says so out
    /// loud.
    ///
    /// It locks a contract the backend already kept and the frontend did not: the store that calls
    /// `load_tree` holds its own `workspace_id` and sends it back on every write, so a store left
    /// pointing at the workspace it was first opened in files new notes there while the user is
    /// looking at another one. The fix for that lives in `notesStore.ts`, but the reason it works
    /// is this — `load_tree('w2')` owes the caller `w2`'s shelf and nothing else.
    #[test]
    fn a_workspace_sees_only_its_own_notes_books_and_templates() {
        let conn = workspace();
        conn.execute_batch(
            "INSERT INTO workspaces (id, name, icon, color, sort_order, created_at)
                 VALUES ('w2', 'Otro', 'book', '#222', 1, '2026-01-01T00:00:00+00:00');",
        )
        .unwrap();

        let here = create_book(&conn, "w1", None, "Aqui", "").unwrap();
        let there = create_book(&conn, "w2", None, "Alla", "").unwrap();
        create_note(&conn, "w1", &here.id, "Nota de w1", "cuerpo", "[]").unwrap();
        create_note(&conn, "w2", &there.id, "Nota de w2", "cuerpo", "[]").unwrap();
        create_template(&conn, "w1", "Plantilla de w1", "", "file-text", "", "[]").unwrap();
        create_template(&conn, "w2", "Plantilla de w2", "", "file-text", "", "[]").unwrap();

        let second = load_tree(&conn, "w2").unwrap();
        assert_eq!(
            second.notes.iter().map(|n| n.title.as_str()).collect::<Vec<_>>(),
            ["Nota de w2"],
        );
        assert_eq!(
            second.books.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(),
            ["Alla"],
        );
        assert_eq!(
            second.templates.iter().map(|t| t.name.as_str()).collect::<Vec<_>>(),
            ["Plantilla de w2"],
        );

        // And the other way round, so a passing test cannot mean "load_tree returns nothing".
        let first = load_tree(&conn, "w1").unwrap();
        assert_eq!(
            first.notes.iter().map(|n| n.title.as_str()).collect::<Vec<_>>(),
            ["Nota de w1"],
        );
        assert!(first.books.iter().any(|b| b.name == "Aqui"));
        assert!(first.books.iter().all(|b| b.name != "Alla"));
    }

    /// "Send to Notes" twice is one note — refreshed from the file — in the repository's own book.
    #[test]
    fn a_file_sent_twice_is_one_note_in_its_repository_book() {
        let conn = workspace();
        let first =
            link_file(&conn, "w1", "p1", "api", "docs/plan.md", "Plan", "# Plan\nuno", "[]").unwrap();
        assert_eq!((first.origin_project_id.as_str(), first.origin_path.as_str()), ("p1", "docs/plan.md"));
        let book = first.book_id.clone().unwrap();
        assert_ne!(book, "b1", "it lands in the repository's book, not the user's");

        let again =
            link_file(&conn, "w1", "p1", "api", "docs/plan.md", "Otro", "# Plan\nuno dos tres", "[]").unwrap();
        assert_eq!(again.id, first.id, "the same note");
        assert_eq!(again.title, "Plan", "the title is the note's, not the file's");
        assert_eq!(again.content, "# Plan\nuno dos tres");
        assert_eq!(again.word_count, 5, "and what is derived from the body follows it");

        // The book is found by repository, not by name: renamed, it still receives the next file.
        rename_book(&conn, &book, "Documentación").unwrap();
        let other = link_file(&conn, "w1", "p1", "api", "README.md", "README", "hola", "[]").unwrap();
        assert_eq!(other.book_id.as_deref(), Some(book.as_str()));
    }

    #[test]
    fn a_pull_rewrites_the_body_only_when_the_file_differs() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Runbook", "uno", "[\"ops\"]").unwrap();
        set_origin(&conn, &note.id, "p1", ".codeflow/notes/runbook.md").unwrap();
        let same = pull_file(&conn, &note.id, "uno").unwrap().unwrap();
        assert_eq!(same.updated_at, note.updated_at, "an unchanged file writes nothing");

        let pulled = pull_file(&conn, &note.id, "uno\n\ndos tres").unwrap().unwrap();
        assert_eq!(pulled.content, "uno\n\ndos tres");
        assert_eq!(pulled.word_count, 3);
        assert_eq!(pulled.tags, "[\"ops\"]", "the tags are the note's");

        let cut = unlink_file(&conn, &note.id).unwrap().unwrap();
        assert!(cut.origin_path.is_empty() && cut.origin_project_id.is_empty());
        assert_eq!(get_note(&conn, &note.id).unwrap().unwrap().content, "uno\n\ndos tres", "the body stays");
    }

    /// Two notes tied to one file would undo each other on every save.
    #[test]
    fn a_copy_and_a_restored_note_do_not_share_a_file_with_another_note() {
        let conn = workspace();
        let note = create_note(&conn, "w1", "b1", "Plan", "uno", "[]").unwrap();
        set_origin(&conn, &note.id, "p1", "plan.md").unwrap();
        assert!(origin_taken(&conn, "p1", "plan.md").unwrap());

        let copy = duplicate_note(&conn, &note.id, "Copia de Plan").unwrap().unwrap();
        assert!(copy.origin_path.is_empty(), "a copy is not tied to the original's file");

        trash_note(&conn, &note.id).unwrap();
        let sent = link_file(&conn, "w1", "p1", "api", "plan.md", "Plan", "uno", "[]").unwrap();
        assert_ne!(sent.id, note.id, "a trashed note is not reached");
        let trashed: String = conn
            .query_row("SELECT origin_path FROM notes WHERE id = ?1", params![note.id], |row| row.get(0))
            .unwrap();
        assert!(trashed.is_empty(), "and it comes back from the trash untied");
    }
}
