//! What CodeFlow itself put in front of a model, by block — measured as it is sent.
//!
//! [`crate::ai_usage`] says what a run *cost*: the tokens the engine reported, the agent's own
//! prompt, its tools and every file it read included. It cannot say how much of that the app
//! added, and that is the only part the app can make smaller: the system prompt, the workspace's
//! contexts, the rules, memories and editor state appended to a question, the skills note. This
//! module counts those, in characters, where every run passes (`ai::run`):
//!
//! - **The last turn of a conversation, whole** ([`last`]): each block with its size and the text
//!   that went — the chat's «Ver lo enviado». Kept in memory, so it is the app's as long as it
//!   runs and nobody's after.
//! - **A daily total per engine, task and kind of block** ([`summary`]): what tells whether a
//!   change to any of them moved anything. Sizes and counts only — never a word of what was sent.
//!
//! Characters, not tokens: what a tokenizer makes of them is each provider's business, and this is
//! a comparison between blocks, for which the same unit everywhere is what matters. What a block
//! left out because the engine's session already held it (`context::said`) is recorded too, as
//! *held*: that is the saving, and without it a session's second turn would look like the first.

use std::collections::HashMap;
use std::sync::Mutex;

use rusqlite::{params, Connection};
use serde::Serialize;

/// One piece of what a run was sent.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    /// What kind of thing it is — a word the interface names: `question`, `system`, `context`,
    /// `rules`, `workspace`, `memories`, `memory_catalog`, `editor`, `skills`, `attached`, `data`.
    pub kind: String,
    /// Which one, when the kind has several: a context's name. Empty otherwise.
    pub label: String,
    pub chars: usize,
    /// Left out of this turn because the session already holds this exact text: `chars` is then
    /// what was *not* sent.
    pub held: bool,
}

impl Block {
    pub fn sent(kind: &str, label: &str, chars: usize) -> Self {
        Block { kind: kind.to_string(), label: label.to_string(), chars, held: false }
    }
}

/// What a chat knows about its own turn that the run plumbing cannot see: which conversation it
/// is, how long the question the user typed was, and the blocks it appended or held back.
#[derive(Clone, Debug, Default)]
pub struct Ledger {
    pub conversation: String,
    pub asked_chars: usize,
    /// `(kind, chars, sent)` — from `context::said::Blocks::tally`.
    pub said: Vec<(&'static str, usize, bool)>,
    /// What the turn's compiler decided, piece by piece (`context::compiler`).
    pub manifest: Option<crate::context::compiler::Manifest>,
    /// The approved memories this turn's message carries — only those whose block went
    /// (`Manifest::sent_refs`). Counted as used when the run takes the ledger: once, at dispatch.
    pub memories: Vec<String>,
}

impl Ledger {
    /// What the turn delivers of memories: the compiled block's, when it went, and any that rode the
    /// message outside the compiler (`direct`).
    pub fn memories_of(manifest: Option<&crate::context::compiler::Manifest>, direct: Vec<String>) -> Vec<String> {
        let mut ids = manifest.map(|m| m.sent_refs("memories")).unwrap_or_default();
        ids.extend(direct);
        ids
    }
}

/// Counts the uses of what `ledger` delivers (`ai_memory::mark_used`) and says how many. Called
/// where the run takes the ledger, which it does once: a retry, a vote or a sub-agent inside the
/// same turn finds none, and a turn cancelled before it was handed over never gets here.
pub fn count_memory_uses(conn: &Connection, ledger: &Ledger) -> usize {
    if ledger.memories.is_empty() {
        return 0;
    }
    crate::ai_memory::mark_used(conn, &ledger.memories).unwrap_or(0)
}

tokio::task_local! {
    /// The ledger of the chat turn this task is running, until the run that carries it takes it.
    static LEDGER: std::cell::RefCell<Option<Ledger>>;
}

/// Runs `turn` — one chat turn's engine call — with its ledger where `ai::run` will find it.
///
/// A task-local and not an argument, like `ai_runs`' own: the turn passes through three layers
/// that are not about this before it reaches the one place every run does.
pub async fn with_ledger<F: std::future::Future>(ledger: Ledger, turn: F) -> F::Output {
    LEDGER.scope(std::cell::RefCell::new(Some(ledger)), turn).await
}

/// The ledger of the turn under way, once: the first run takes it, so a second model call made
/// inside the same turn (a vote, a sub-agent of the in-process engine) is not filed as the turn.
pub fn take_ledger() -> Option<Ledger> {
    LEDGER.try_with(|ledger| ledger.borrow_mut().take()).ok().flatten()
}

/// A turn as it left the app.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Sent {
    pub at: String,
    pub provider: String,
    pub model: String,
    /// The engine session was resumed: contexts and system prompt were not sent again.
    pub resumed: bool,
    pub blocks: Vec<Block>,
    /// The parts in the order the engine reads them, each under a heading. Cut at [`TEXT_CAP`].
    pub text: String,
    pub truncated: bool,
    /// Every piece the turn offered and what was decided about it — for a chat turn.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest: Option<crate::context::compiler::Manifest>,
    /// Approved memories this turn delivered and counted as used — sent, which is not "applied".
    pub memory_uses: usize,
}

/// How much of a turn's text is kept for reading back. A turn is a question and its context, not a
/// repository: past this it is a diff or a replayed transcript, and the head is what gets read.
const TEXT_CAP: usize = 400_000;
/// How many conversations' last turns are remembered.
const KEEP: usize = 64;

fn remembered() -> &'static Mutex<HashMap<String, Sent>> {
    static LAST: std::sync::OnceLock<Mutex<HashMap<String, Sent>>> = std::sync::OnceLock::new();
    LAST.get_or_init(Mutex::default)
}

/// The parts of one run, as `ai::run` hands them over.
pub struct Parts<'a> {
    pub provider: &'a str,
    pub model: &'a str,
    pub task: &'a str,
    pub resumed: bool,
    pub system_prompt: Option<&'a str>,
    /// The named contexts of a chat turn, when they were sent; empty for every other run.
    pub contexts: &'a [(String, String)],
    /// Everything piped as data. For a chat turn this *contains* `contexts`.
    pub data: &'a str,
    /// The message is the tail of `data` and `ask` only points at it (`ai::chat_turn`, for a
    /// question too long to be an argument).
    pub message_in_data: bool,
    /// The ask: a chat's message with what was appended to it, a task's instruction.
    pub ask: &'a str,
    pub skills_note: &'a str,
    pub attachments: usize,
}

/// The blocks of a run. With a `ledger`, the ask is split into the question and what rode it;
/// without one it is a single block, as is the data.
pub fn blocks(parts: &Parts<'_>, ledger: Option<&Ledger>) -> Vec<Block> {
    let count = |text: &str| text.chars().count();
    let mut out = Vec::new();
    if let Some(system) = parts.system_prompt.filter(|s| !s.trim().is_empty()) {
        out.push(Block::sent("system", "", count(system)));
    }
    let named: usize = parts.contexts.iter().map(|(_, content)| count(content)).sum();
    for (name, content) in parts.contexts {
        if !content.trim().is_empty() {
            out.push(Block::sent("context", name, count(content)));
        }
    }
    let ask = count(parts.ask);
    // What the data holds besides the named contexts: for a chat, the few characters that head and
    // list them — or the message itself, when it was too long to travel as the ask.
    let loose = count(parts.data).saturating_sub(named);
    match ledger {
        Some(ledger) => {
            let message = if parts.message_in_data { loose } else { ask };
            let question = ledger.asked_chars.min(message);
            out.push(Block::sent("question", "", question));
            let mut appended = 0usize;
            for (kind, chars, sent) in &ledger.said {
                if *chars == 0 {
                    continue;
                }
                if *sent {
                    appended += chars;
                }
                out.push(Block { kind: (*kind).to_string(), label: String::new(), chars: *chars, held: !*sent });
            }
            // Whatever else rode the question: cited notes and chats, who else is in the
            // repository, a picked skill's instruction — blocks nobody decides to hold back.
            let attached = message.saturating_sub(question + appended);
            if attached > 0 {
                out.push(Block::sent("attached", "", attached));
            }
        }
        None => {
            if loose > 0 {
                out.push(Block::sent("data", "", loose));
            }
            if ask > 0 {
                out.push(Block::sent("question", "", ask));
            }
        }
    }
    if !parts.skills_note.trim().is_empty() {
        out.push(Block::sent("skills", "", count(parts.skills_note)));
    }
    out
}

/// The text of a run, headed part by part, in the order an engine reads it.
fn text_of(parts: &Parts<'_>) -> (String, bool) {
    let mut text = String::new();
    let mut section = |title: &str, body: &str| {
        if body.trim().is_empty() {
            return;
        }
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&format!("━━ {title} ━━\n{}", body.trim_end()));
    };
    section("system", parts.system_prompt.unwrap_or(""));
    section("data", parts.data);
    section("skills", parts.skills_note);
    section("message", parts.ask);
    if parts.attachments > 0 {
        section("attachments", &parts.attachments.to_string());
    }
    if text.chars().count() <= TEXT_CAP {
        return (text, false);
    }
    (text.chars().take(TEXT_CAP).collect(), true)
}

/// Files one run: its daily totals always, and — for a chat's turn — the turn itself.
pub fn record(parts: &Parts<'_>, ledger: Option<&Ledger>) {
    // The database only when there is something to count: most turns deliver no memory.
    let memory_uses = ledger.filter(|ledger| !ledger.memories.is_empty()).and_then(|ledger| crate::ai_usage::with_conn(|conn| count_memory_uses(conn, ledger))).unwrap_or(0);
    let blocks = blocks(parts, ledger);
    if blocks.is_empty() {
        return;
    }
    let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
    crate::ai_usage::with_conn(|conn| {
        let _ = add_to_day(conn, &day, parts.provider, parts.task, &blocks);
    });
    let Some(ledger) = ledger.filter(|ledger| !ledger.conversation.is_empty()) else { return };
    let (text, truncated) = text_of(parts);
    let sent = Sent {
        at: chrono::Utc::now().to_rfc3339(),
        provider: parts.provider.to_string(),
        model: parts.model.to_string(),
        resumed: parts.resumed,
        blocks,
        text,
        truncated,
        manifest: ledger.manifest.clone(),
        memory_uses,
    };
    if let Ok(mut all) = remembered().lock() {
        if all.len() >= KEEP && !all.contains_key(&ledger.conversation) {
            // The oldest goes. Sixty-four conversations is more than a session opens; a scan is fine.
            if let Some(oldest) = all.iter().min_by(|a, b| a.1.at.cmp(&b.1.at)).map(|(key, _)| key.clone()) {
                all.remove(&oldest);
            }
        }
        all.insert(ledger.conversation.clone(), sent);
    }
}

/// The last turn sent for a conversation since the app started, if any.
pub fn last(conversation: &str) -> Option<Sent> {
    remembered().lock().ok()?.get(conversation).cloned()
}

/// One row of the daily totals, summed over the days asked for.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Total {
    pub provider: String,
    pub task: String,
    pub kind: String,
    /// Runs that sent a block of this kind.
    pub runs: i64,
    pub chars: i64,
    /// Runs that left it out because the session held it, and how much that was.
    pub held_runs: i64,
    pub held_chars: i64,
}

pub fn create_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ai_sent_daily (
            day        TEXT NOT NULL,
            provider   TEXT NOT NULL,
            task       TEXT NOT NULL,
            -- The kind of block, never its name or its text: a context is `context` whatever the
            -- workspace called it.
            kind       TEXT NOT NULL,
            runs       INTEGER NOT NULL DEFAULT 0,
            chars      INTEGER NOT NULL DEFAULT 0,
            held_runs  INTEGER NOT NULL DEFAULT 0,
            held_chars INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (day, provider, task, kind)
         );",
    )
}

fn add_to_day(conn: &Connection, day: &str, provider: &str, task: &str, blocks: &[Block]) -> rusqlite::Result<()> {
    // One row per kind and run: three contexts in a turn are one run that sent contexts.
    let mut by_kind: Vec<(&str, i64, i64, i64, i64)> = Vec::new();
    for block in blocks {
        let at = match by_kind.iter().position(|row| row.0 == block.kind) {
            Some(at) => at,
            None => {
                by_kind.push((&block.kind, 0, 0, 0, 0));
                by_kind.len() - 1
            }
        };
        let row = &mut by_kind[at];
        if block.held {
            row.3 = 1;
            row.4 += block.chars as i64;
        } else {
            row.1 = 1;
            row.2 += block.chars as i64;
        }
    }
    for (kind, runs, chars, held_runs, held_chars) in by_kind {
        conn.execute(
            "INSERT INTO ai_sent_daily (day, provider, task, kind, runs, chars, held_runs, held_chars)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT (day, provider, task, kind) DO UPDATE SET
                runs = runs + excluded.runs, chars = chars + excluded.chars,
                held_runs = held_runs + excluded.held_runs, held_chars = held_chars + excluded.held_chars",
            params![day, provider, task, kind, runs, chars, held_runs, held_chars],
        )?;
    }
    Ok(())
}

/// How long the daily totals are kept — as long as the spend they are read beside.
pub const KEEP_DAYS: i64 = 30;

/// The totals of the last `days` days, largest first. Older days are swept on the way.
pub fn summary(conn: &Connection, days: i64) -> rusqlite::Result<Vec<Total>> {
    let day = |back: i64| (chrono::Utc::now() - chrono::Duration::days(back)).format("%Y-%m-%d").to_string();
    conn.execute("DELETE FROM ai_sent_daily WHERE day < ?1", params![day(KEEP_DAYS)])?;
    let since = day(days.clamp(1, KEEP_DAYS) - 1);
    let mut statement = conn.prepare(
        "SELECT provider, task, kind, SUM(runs), SUM(chars), SUM(held_runs), SUM(held_chars)
         FROM ai_sent_daily WHERE day >= ?1
         GROUP BY provider, task, kind ORDER BY SUM(chars) DESC",
    )?;
    let rows = statement.query_map(params![since], |row| {
        Ok(Total {
            provider: row.get(0)?,
            task: row.get(1)?,
            kind: row.get(2)?,
            runs: row.get(3)?,
            chars: row.get(4)?,
            held_runs: row.get(5)?,
            held_chars: row.get(6)?,
        })
    })?;
    rows.collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parts<'a>(contexts: &'a [(String, String)], data: &'a str, ask: &'a str) -> Parts<'a> {
        Parts {
            provider: "claude",
            model: "m",
            task: "chat",
            resumed: false,
            system_prompt: Some("be brief"),
            contexts,
            message_in_data: false,
            data,
            ask,
            skills_note: "",
            attachments: 0,
        }
    }

    fn size(blocks: &[Block], kind: &str) -> usize {
        blocks.iter().filter(|b| b.kind == kind && !b.held).map(|b| b.chars).sum()
    }

    #[test]
    fn a_chat_turn_is_split_into_the_question_and_what_rode_it() {
        let contexts = vec![("Conventions".to_string(), "x".repeat(100))];
        let data = "x".repeat(100);
        // 10 typed, 30 of rules, 15 of something cited.
        let ask = "q".repeat(55);
        let ledger = Ledger { conversation: "c".into(), asked_chars: 10, said: vec![("rules", 30, true), ("memories", 500, false)], manifest: None, memories: vec![] };
        let blocks = blocks(&parts(&contexts, &data, &ask), Some(&ledger));
        assert_eq!(size(&blocks, "system"), 8);
        assert_eq!(size(&blocks, "context"), 100);
        assert_eq!(size(&blocks, "question"), 10);
        assert_eq!(size(&blocks, "rules"), 30);
        assert_eq!(size(&blocks, "attached"), 15);
        // Held back: listed with what it saved, and not counted as sent.
        assert_eq!(size(&blocks, "memories"), 0);
        assert!(blocks.iter().any(|b| b.kind == "memories" && b.held && b.chars == 500));
    }

    #[test]
    fn a_long_question_that_moved_into_the_data_is_still_the_question() {
        let contexts = vec![("Conventions".to_string(), "x".repeat(100))];
        // The contexts and, after them, a 5,000-character message; the ask is a pointer to it.
        let data = "x".repeat(100 + 5_000);
        let ledger = Ledger { conversation: "c".into(), asked_chars: 4_900, said: vec![("rules", 100, true)], manifest: None, memories: vec![] };
        let mut long = parts(&contexts, &data, "read the input");
        long.message_in_data = true;
        let blocks = blocks(&long, Some(&ledger));
        assert_eq!(size(&blocks, "question"), 4_900);
        assert_eq!(size(&blocks, "rules"), 100);
        assert_eq!(size(&blocks, "attached"), 0);
    }

    #[test]
    fn a_run_that_is_not_a_chat_is_its_instruction_and_its_data() {
        let blocks = blocks(&parts(&[], "a diff", "review this"), None);
        assert_eq!(size(&blocks, "data"), 6);
        assert_eq!(size(&blocks, "question"), 11);
    }

    #[test]
    fn a_day_adds_up_by_kind_and_keeps_what_was_held_apart() {
        let conn = Connection::open_in_memory().unwrap();
        create_table(&conn).unwrap();
        let day = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let turn = vec![
            Block::sent("context", "a", 100),
            Block::sent("context", "b", 50),
            Block { kind: "rules".into(), label: String::new(), chars: 30, held: true },
        ];
        add_to_day(&conn, &day, "claude", "chat", &turn).unwrap();
        add_to_day(&conn, &day, "claude", "chat", &turn).unwrap();
        let totals = summary(&conn, 7).unwrap();
        let context = totals.iter().find(|t| t.kind == "context").unwrap();
        // Two contexts in a turn are one run that sent contexts.
        assert_eq!((context.runs, context.chars), (2, 300));
        let rules = totals.iter().find(|t| t.kind == "rules").unwrap();
        assert_eq!((rules.runs, rules.chars, rules.held_runs, rules.held_chars), (0, 0, 2, 60));
    }

    #[test]
    fn the_last_turn_of_a_conversation_is_the_one_read_back() {
        let ledger = Ledger { conversation: "ai-sent-test".into(), asked_chars: 5, said: vec![], manifest: None, memories: vec![] };
        record(&parts(&[], "", "hello"), Some(&ledger));
        record(&parts(&[], "", "again, longer"), Some(&ledger));
        let sent = last("ai-sent-test").unwrap();
        assert!(sent.text.contains("again, longer"));
        assert!(!sent.truncated);
        assert!(last("ai-sent-nobody").is_none());
    }
}
