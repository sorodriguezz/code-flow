//! Messages written while a chat turn runs that the model can take **in that same turn**.
//!
//! # What this adds to the queue
//!
//! The chats already keep what is written while a turn runs (`chatQueueStore` in the frontend) and
//! send it when the turn ends. That is right for a question, and wrong for "also check the tests"
//! or "no, the other file": by the time the turn ends, the model has done the work the message
//! wanted to change. Some engines can be handed a message mid-turn and read it at their next step,
//! the way Claude Code itself does with a message typed while it works. This module is the mailbox
//! between the composer and a running turn on one of those engines.
//!
//! # Which engines (measured on macOS, 2026-12-01)
//!
//! - **Claude Code 2.1.333**: with `--input-format stream-json` a user message written to stdin
//!   while a tool runs is read when that tool returns, in the same turn (one `result`). With
//!   `--replay-user-messages` the CLI echoes it, with the `uuid` it was sent with, at the moment
//!   it takes it — the signal [`Inbox::absorbed`] reports. A message that arrives while the model
//!   is writing its last step is **not** read in that turn: it becomes a second turn after the
//!   `result`, and it is already in the session the moment it was written. That is why the
//!   driver (`claude::drive_steering`) only writes while a tool is running, and keeps the rest in
//!   the app's queue — and why, when one slips past a step anyway, the process is left to answer
//!   it as that second turn rather than stopped (`claude::SteerEnd`).
//! - **Antigravity (`agy acp`) 1.5.21**: a second `session/prompt` on a session that is answering
//!   ends the first one (`end_turn`, no text) and the second carries on the same work with both
//!   messages in view. `acp::run` does that.
//! - **Codex 0.172**: `turn/steer` on the app-server does it cleanly; `codex exec` reads nothing
//!   after it starts. So a chat turn that can be steered runs on the app-server
//!   (`crate::codex_server`), and the message is taken the moment `turn/steer` answers.
//! - **OpenCode 2.4.3** refuses the second prompt ("Session already has an active ACP prompt"), so
//!   it keeps the plain queue. Grok was not measured (signed out on the test machine).
//!
//! # The life of a message
//!
//! The frontend queues the message as before and offers it to the run with `chat_steer`. The run
//! either takes it (`ai:steer` `absorbed`, and the command that ran the turn files it with the
//! question — [`take_absorbed`], [`with_steers`]) or never does, and when the turn ends the message
//! is still in the queue and goes out as the next turn, exactly as it would have without this.
//! Nothing is lost by offering: a message the run could not take is one the queue still has.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use crate::ai::AiEngine;

/// One message for a running turn. `id` is the frontend's queue id — what the events name.
///
/// `text` is what is filed with the question and shown under it: the words, and the note naming
/// the files it carried, as a question stores them (`ai::attachment_note`) — which is also how the
/// composer knows those files were sent. `sent` is what the engine reads, when it differs: the
/// same with the instruction for a skill picked for the message (`provider_skills::instruction`),
/// which, as for any question, goes to the engine and never into the transcript.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Steer {
    pub id: String,
    pub text: String,
    #[serde(skip)]
    pub sent: Option<String>,
}

impl Steer {
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(id: impl Into<String>, text: impl Into<String>) -> Self {
        Steer { id: id.into(), text: text.into(), sent: None }
    }

    /// What the engine is handed.
    pub fn for_engine(&self) -> &str {
        self.sent.as_deref().unwrap_or(&self.text)
    }
}

/// Where a turn's messages are joined to its question when the turn is filed — and where the
/// transcript splits them apart again (`lib/chatSteer.ts`). An HTML comment, so a transcript
/// rendered anywhere else (an export, another engine reading the history) shows nothing odd.
pub const STEER_MARK: &str = "\n\n<!-- cf:steer -->\n\n";

/// The question as it is filed once the turn took `steers` while it ran.
pub fn with_steers(question: &str, steers: &[Steer]) -> String {
    let mut out = question.to_string();
    for steer in steers {
        out.push_str(STEER_MARK);
        out.push_str(steer.text.trim());
    }
    out
}

/// The messages added to a stored question, in the order the model read them.
pub fn added_in(question: &str) -> Vec<&str> {
    question.split(STEER_MARK).skip(1).map(str::trim).filter(|added| !added.is_empty()).collect()
}

/// How a message the model read mid-turn is told to a session that was not there.
pub const ADDED_LABEL: &str = "User (written while you worked; you read it in that turn)";

/// The most instructions kept word for word once their turns no longer are, and the longest of them.
const PINNED_MAX: usize = 30;
const PINNED_CHARS: usize = 1_000;
const PINNED_TOTAL_CHARS: usize = 6_000;

/// Instructions the user added mid-turn, from turns the conversation no longer tells in full (a
/// compaction summarised them, the budget left them out). A summary is not trusted to remember
/// them, so they are said again as they were written. The newest ones win the room (`PINNED_MAX`
/// of them, `PINNED_TOTAL_CHARS` between all): what was dropped is counted, not silently gone. They
/// are history, not standing requirements: a later message, or the work being done, retires them.
/// `None` when there are none.
pub fn pinned(steers: &[&str]) -> Option<String> {
    if steers.is_empty() {
        return None;
    }
    let mut kept: Vec<String> = Vec::new();
    let mut room = PINNED_TOTAL_CHARS;
    for text in steers.iter().rev().take(PINNED_MAX) {
        let text = text.trim();
        let cut: String = text.chars().take(PINNED_CHARS).collect();
        let line = format!("- {}{}", cut, if cut.chars().count() < text.chars().count() { "…" } else { "" });
        let size = line.chars().count();
        if size > room && !kept.is_empty() {
            break;
        }
        room = room.saturating_sub(size);
        kept.push(line);
    }
    kept.reverse();
    let skipped = steers.len() - kept.len();
    let cut_short = kept.iter().any(|line| line.ends_with('…'));
    let more = if skipped > 0 { format!(" ({skipped} más antiguas no caben aquí.)") } else { String::new() };
    let whole = if skipped > 0 || cut_short { " Lo que no cabe, o termina en «…», sigue completo en los mensajes de esta conversación (chat_read) por si hace falta." } else { "" };
    Some(format!(
        "[Instrucciones que el usuario añadió mientras trabajabas, de turnos que ya no se cuentan completos. Literales y en orden; son historial, no requisitos permanentes: si dos se contradicen sobre lo mismo vale la última, y una que el trabajo ya cumplió no hay que volver a aplicarla.{more}{whole}]\n{}",
        kept.join("\n")
    ))
}

/// Messages that reached — or may have reached — an engine of `conversation_id` and are in no
/// stored turn (`filed` says whether one is): the turn never got filed, or the process went down
/// first. Told after the turns, so an instruction the user gave is not lost with the turn that took it.
pub fn unfiled(conn: &rusqlite::Connection, conversation_id: &str, since: Option<&str>, filed: &dyn Fn(&str) -> bool) -> Vec<String> {
    crate::db::steer_queries::delivered(conn, conversation_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|row| since.is_none_or(|at| row.created_at.as_str() > at))
        .filter(|row| !filed(row.text.trim()))
        .map(|row| {
            if row.state == crate::db::steer_queries::CONFIRMED {
                format!("User (written while you worked; the engine took it, but that turn was never filed): {}", row.text.trim())
            } else {
                format!("User (written while you worked; handed to the engine without confirmation, so it may not have read it — it holds unless a later message changed it): {}", row.text.trim())
            }
        })
        .collect()
}

/// The note a turn is sent with when the question is a message already handed to an engine in this
/// conversation without confirmation: it may have read it, and has to look before it redoes work.
pub fn uncertain_note(conn: &rusqlite::Connection, conversation_id: &str, question: &str) -> Option<String> {
    crate::db::steer_queries::is_uncertain(conn, conversation_id, question).then(|| {
        "\n\n[Nota de CodeFlow] Este mensaje ya se le entregó al motor a mitad del turno anterior y no se confirmó si lo leyó. \
         Revisa los archivos y el historial antes de actuar: si ya lo aplicaste, no repitas el trabajo ni sus efectos."
            .to_string()
    })
}

/// What the frontend hears: the run can take messages (`open`), it took one (`absorbed`, with its
/// id), or it can no longer take any (`closed`).
#[derive(Clone, Serialize)]
struct SteerEvent<'a> {
    run_id: &'a str,
    status: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
    /// What it said, with `absorbed`: the transcript adds it even if the queue no longer has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<&'a str>,
    /// With `closed`: the messages handed to the engine that it never confirmed reading. They stay
    /// in the queue, marked, and are not assumed read or unread.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    uncertain: Vec<String>,
}

struct Entry {
    /// `None` once the turn stopped listening — a message sent then is refused, and stays queued.
    tx: Option<mpsc::UnboundedSender<Steer>>,
    /// Taken by the command that files the turn.
    absorbed: Vec<Steer>,
    /// Ids already handed to the engine — too late to take back.
    sent: std::collections::HashSet<String>,
    /// Ids the user took back before they were handed over.
    retracted: std::collections::HashSet<String>,
    /// Who is answering, for a skill's instruction: the provider id and the skills root its CLI reads.
    provider: String,
    skills_root: String,
    /// Background tasks the user asks to stop, by the CLI's task id; gone with `tx`.
    stops: Option<mpsc::UnboundedSender<String>>,
}

fn registry() -> &'static Mutex<HashMap<String, Entry>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Whether this turn can take messages while it runs: a chat turn somebody is watching, with an
/// agent around the model, on an engine and a transport that has been measured to do it.
pub fn eligible(engine: &dyn AiEngine, inv: &crate::ai::AiInvocation<'_>, over_acp: bool) -> bool {
    if inv.task != crate::ai::task::CHAT || inv.text_only || inv.lean || inv.json_schema.is_some() || inv.stream_deltas.is_none() {
        return false;
    }
    if engine.in_process() {
        return false;
    }
    match engine.id() {
        "claude" => !over_acp,
        "gemini" => over_acp,
        // Refuses a message while it answers, so it takes one only between answers — while what it
        // left running goes on (`crate::acp`). Until then the message waits in the queue.
        "opencode" => over_acp,
        // Over its app-server (`crate::codex_server`), which the chat turn moves to for this.
        "codex" => !over_acp,
        _ => false,
    }
}

/// The running turn's end of the mailbox. Dropped when the turn stops listening.
pub struct Inbox {
    /// `None` for a live test's run, which nobody watches.
    app: Option<AppHandle>,
    run_id: String,
    pub rx: mpsc::UnboundedReceiver<Steer>,
    /// Background tasks to stop, one by one, while the rest of the run goes on.
    pub stops: mpsc::UnboundedReceiver<String>,
}

/// The mailbox of the turn `ctx` is running — or, in the live tests, of the run they name in
/// `CODEFLOW_STEER_LIVE`, so the real path is exercised without an app around it.
pub fn open_for(ctx: &Option<crate::ai_runs::RunCtx>, engine: &dyn AiEngine) -> Option<Inbox> {
    match ctx {
        Some(ctx) => Some(open(&ctx.app, &ctx.run_id, engine)),
        None => live_run_id().map(|run_id| register(None, &run_id, engine)),
    }
}

/// The run a live test steers (`CODEFLOW_STEER_LIVE`); never outside the tests.
pub fn live_run_id() -> Option<String> {
    #[cfg(test)]
    {
        std::env::var("CODEFLOW_STEER_LIVE").ok().filter(|id| !id.is_empty())
    }
    #[cfg(not(test))]
    {
        None
    }
}

/// Opens `run_id`'s mailbox and tells the frontend, which offers it whatever is already queued.
pub fn open(app: &AppHandle, run_id: &str, engine: &dyn AiEngine) -> Inbox {
    register(Some(app), run_id, engine)
}

fn register(app: Option<&AppHandle>, run_id: &str, engine: &dyn AiEngine) -> Inbox {
    let (tx, rx) = mpsc::unbounded_channel();
    let (stop, stops) = mpsc::unbounded_channel();
    if let Ok(mut map) = registry().lock() {
        map.insert(
            run_id.to_string(),
            Entry {
                tx: Some(tx),
                absorbed: Vec::new(),
                sent: Default::default(),
                retracted: Default::default(),
                provider: engine.id().to_string(),
                skills_root: engine.native_skills_dir().unwrap_or(".claude/skills").to_string(),
                stops: Some(stop),
            },
        );
    }
    if let Some(app) = app {
        let _ = app.emit("ai:steer", SteerEvent { run_id, status: "open", id: None, text: None, uncertain: Vec::new() });
    }
    Inbox { app: app.cloned(), run_id: run_id.to_string(), rx, stops }
}

impl Inbox {
    /// The stops alone, for a driver that waits on them and on the messages at once.
    pub fn take_stops(&mut self) -> mpsc::UnboundedReceiver<String> {
        std::mem::replace(&mut self.stops, mpsc::unbounded_channel().1)
    }

    /// Right before `steer` is handed to the engine: `false` when the user took it back meanwhile,
    /// and it is not sent. Once this says `true` the message can no longer be taken back.
    pub fn claim(&self, steer: &Steer) -> bool {
        let claimed = {
            let Ok(mut map) = registry().lock() else { return true };
            match map.get_mut(&self.run_id) {
                Some(entry) if entry.retracted.contains(&steer.id) => false,
                Some(entry) => {
                    entry.sent.insert(steer.id.clone());
                    true
                }
                None => true,
            }
        };
        if claimed {
            ledger(&self.app, |conn| crate::db::steer_queries::advance(conn, &steer.id, crate::db::steer_queries::HANDED).map(drop));
        }
        claimed
    }

    /// The model read `steer` in this turn.
    pub fn absorbed(&self, steer: Steer) {
        ledger(&self.app, |conn| crate::db::steer_queries::advance(conn, &steer.id, crate::db::steer_queries::CONFIRMED).map(drop));
        if let Some(app) = &self.app {
            let _ = app.emit("ai:steer", SteerEvent { run_id: &self.run_id, status: "absorbed", id: Some(&steer.id), text: Some(&steer.text), uncertain: Vec::new() });
        }
        if let Ok(mut map) = registry().lock() {
            if let Some(entry) = map.get_mut(&self.run_id) {
                entry.absorbed.push(steer);
            }
        }
    }
}

impl Drop for Inbox {
    fn drop(&mut self) {
        let mut uncertain = Vec::new();
        if let Ok(mut map) = registry().lock() {
            let empty = match map.get_mut(&self.run_id) {
                Some(entry) => {
                    entry.tx = None;
                    entry.stops = None;
                    uncertain = uncertain_ids(entry);
                    entry.absorbed.is_empty()
                }
                None => false,
            };
            if empty {
                map.remove(&self.run_id);
            }
        }
        if let Some(app) = &self.app {
            let _ = app.emit("ai:steer", SteerEvent { run_id: &self.run_id, status: "closed", id: None, text: None, uncertain });
        }
    }
}

/// Messages written to the engine of this turn that it never reported reading, in no particular order.
fn uncertain_ids(entry: &Entry) -> Vec<String> {
    let read: std::collections::HashSet<&str> = entry.absorbed.iter().map(|steer| steer.id.as_str()).collect();
    let mut ids: Vec<String> = entry.sent.iter().filter(|id| !read.contains(id.as_str())).cloned().collect();
    ids.sort();
    ids
}

/// Runs `write` on the app's database when there is one (a live test's run has no app). A ledger
/// that cannot be written is logged and never fails the turn: the queue still holds the message.
fn ledger(app: &Option<AppHandle>, write: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<()>) {
    let Some(app) = app else { return };
    let Some(db) = app.try_state::<crate::db::Db>() else { return };
    let Ok(conn) = db.0.lock() else { return };
    if let Err(error) = write(&conn) {
        eprintln!("steer ledger not written: {error}");
    }
}

/// Hands `steer` to `run_id`'s turn. `false` — no such turn, or it is no longer listening — means
/// the message stays in the queue and goes out as the next turn.
pub fn send(run_id: &str, steer: Steer) -> bool {
    let Ok(map) = registry().lock() else { return false };
    match map.get(run_id).and_then(|entry| entry.tx.as_ref()) {
        Some(tx) => tx.send(steer).is_ok(),
        None => false,
    }
}

/// What `run_id`'s turn took while it ran, in order — once: the entry goes with it.
pub fn take_absorbed(run_id: &str) -> Vec<Steer> {
    let Ok(mut map) = registry().lock() else { return Vec::new() };
    match map.get_mut(run_id) {
        Some(entry) if entry.tx.is_none() => map.remove(run_id).map(|entry| entry.absorbed).unwrap_or_default(),
        Some(entry) => std::mem::take(&mut entry.absorbed),
        None => Vec::new(),
    }
}

/// Takes back a message offered to `run_id`'s turn — the user removed or edited it in the queue.
/// `false` when it was already handed to the engine: the model will read it (or the turn ends
/// without, and it goes out as the next turn). `true` also for a turn that is gone.
pub fn retract(run_id: &str, id: &str) -> bool {
    let Ok(mut map) = registry().lock() else { return false };
    match map.get_mut(run_id) {
        Some(entry) if entry.sent.contains(id) => false,
        Some(entry) => {
            entry.retracted.insert(id.to_string());
            true
        }
        None => true,
    }
}

#[tauri::command]
pub fn chat_unsteer(db: State<'_, crate::db::Db>, run_id: String, id: String) -> bool {
    let taken_back = retract(&run_id, &id);
    if taken_back {
        if let Ok(conn) = db.0.lock() {
            let _ = crate::db::steer_queries::retract(&conn, &id);
        }
    }
    taken_back
}

/// Stops one background task of the turn `run_id` is running; the rest of the run goes on. `false`
/// when that turn is not one that can (`claude::drive_steering`, `codex_server` and `acp` are what do it).
#[tauri::command]
pub fn chat_background_stop(run_id: String, task_id: String) -> bool {
    let Ok(map) = registry().lock() else { return false };
    map.get(&run_id).and_then(|entry| entry.stops.as_ref()).is_some_and(|stops| stops.send(task_id).is_ok())
}

/// How long `run_id` waits on its background work without news before it is stopped: `minutes`, or
/// for as long as it takes with `None`. `restart` starts the count again ("wait an hour more").
/// `false` when that run is not waiting on anything.
#[tauri::command]
pub fn chat_background_wait(app: AppHandle, run_id: String, minutes: Option<u32>, restart: bool) -> bool {
    crate::ai_runs::set_background_wait(&app, &run_id, minutes, restart)
}

/// Which conversation's folder a message's files are in: the repository chat keeps its own
/// (`chat_attach::repo_conversation_attachments`), the chat workspace and the workspace chat share
/// one (`chat_attach::chat_conversation_attachments`).
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FilesIn {
    Repo,
    Chat,
}

/// The composer's half: a message for the turn `run_id` is running, with the files and the skill
/// it was written with. `false` when it cannot take it — or names a file the conversation does not
/// have — and the message stays queued for the next turn.
#[tauri::command]
pub fn chat_steer(
    db: State<'_, crate::db::Db>,
    run_id: String,
    id: String,
    text: String,
    files: Option<Vec<String>>,
    files_in: Option<FilesIn>,
    conversation_id: Option<String>,
    skill: Option<crate::provider_skills::SkillPick>,
) -> bool {
    let text = text.trim().to_string();
    if text.is_empty() || id.is_empty() {
        return false;
    }
    let files = files.unwrap_or_default();
    let mut shown = text;
    if !files.is_empty() {
        let (Some(files_in), Some(conversation)) = (files_in, conversation_id.as_deref()) else { return false };
        let available = match files_in {
            FilesIn::Repo => crate::commands::chat_attach::repo_conversation_attachments(conversation),
            FilesIn::Chat => crate::commands::chat_attach::chat_conversation_attachments(conversation),
        };
        let mut picked = Vec::new();
        for file in &files {
            match available.iter().find(|have| &have.id == file) {
                Some(have) => picked.push(crate::ai::AiAttachment { path: have.path.clone(), name: have.name.clone(), is_image: have.is_image }),
                None => return false,
            }
        }
        shown.push_str(&crate::ai::attachment_note(&picked));
    }
    let sent = skill.as_ref().filter(|pick| !pick.name.trim().is_empty()).map(|pick| {
        let (provider, root) = registry()
            .lock()
            .ok()
            .and_then(|map| map.get(&run_id).map(|entry| (entry.provider.clone(), entry.skills_root.clone())))
            .unwrap_or_default();
        // An app skill is pointed at the copy the turn synced into its folder, as `chat_send` does.
        let local = (pick.source == "app").then(|| format!("{root}/{}/SKILL.md", pick.name.trim()));
        format!("{shown}\n\n{}", crate::provider_skills::instruction(&provider, pick, local.as_deref()))
    });
    // Written before the engine is handed anything: whatever happens to the turn, the message is on
    // disk under the id the queue gave it. One that cannot be filed is not sent — it stays queued.
    let Some(conversation) = conversation_id.as_deref() else { return false };
    let Ok(conn) = db.0.lock() else { return false };
    if let Err(error) = crate::db::steer_queries::offer(&conn, &id, conversation, &run_id, &shown) {
        eprintln!("steer ledger not written: {error}");
        return false;
    }
    drop(conn);
    send(&run_id, Steer { id, text: shown, sent })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pinned_instructions_keep_the_newest_within_a_budget_and_say_what_was_left_out() {
        let long = "x".repeat(PINNED_CHARS * 2);
        let many: Vec<String> = (0..40).map(|n| format!("instrucción {n}")).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        let told = pinned(&refs).unwrap();
        assert!(told.contains("instrucción 39") && !told.contains("instrucción 5\n") && told.contains("10 más antiguas"), "{told}");
        assert!(told.find("instrucción 10").unwrap() < told.find("instrucción 39").unwrap(), "in the order they were written");
        let heavy = [long.as_str(); 8].into_iter().chain(["la última"]).collect::<Vec<_>>();
        let told = pinned(&heavy).unwrap();
        assert!(told.chars().count() < PINNED_TOTAL_CHARS + 600, "the total stays bounded: {}", told.chars().count());
        assert!(told.contains("la última") && told.contains("más antiguas"));
        assert!(told.contains("vale la última") && told.contains("no requisitos permanentes"), "old instructions are history, not standing requirements");
        assert!(pinned(&[]).is_none());
    }

    #[test]
    fn what_the_prompt_cannot_hold_stays_whole_in_the_messages_and_the_prompt_says_so() {
        let total = PINNED_MAX * 3;
        let turns: Vec<String> = (0..total).map(|n| format!("pregunta {n}{}", with_steers("", &[Steer::new("s", format!("instrucción {n}"))]))).collect();
        let written: Vec<&str> = turns.iter().flat_map(|turn| added_in(turn)).collect();
        assert_eq!(written.len(), total, "every instruction is still in the stored messages");
        let told = pinned(&written).unwrap();
        assert!(told.contains(&format!("{} más antiguas", total - PINNED_MAX)) && told.contains("chat_read"), "{told}");
        let long = "y".repeat(PINNED_CHARS + 50);
        let told = pinned(&[long.as_str()]).unwrap();
        assert!(told.contains('…') && told.contains("chat_read"), "a cut instruction points at the whole one");
        let short = pinned(&["una corta"]).unwrap();
        assert!(!short.contains("chat_read"), "nothing was left out, nothing to point at");
    }

    #[test]
    fn steers_join_the_question_behind_the_mark() {
        let steers = [Steer::new("a", " also the tests "), Steer::new("b", "and docs")];
        assert_eq!(with_steers("fix it", &steers), format!("fix it{STEER_MARK}also the tests{STEER_MARK}and docs"));
        assert_eq!(with_steers("fix it", &[]), "fix it");
    }

    #[test]
    fn a_turn_nobody_opened_takes_nothing() {
        assert!(!send("nope", Steer::new("x", "hi")));
        assert!(take_absorbed("nope").is_empty());
    }

    #[test]
    fn a_closed_mailbox_refuses_and_hands_over_what_it_took_once() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        registry().lock().unwrap().insert("r1".into(), Entry { tx: Some(tx), absorbed: Vec::new(), sent: Default::default(), retracted: Default::default(), provider: String::new(), skills_root: String::new(), stops: None });
        assert!(send("r1", Steer::new("1", "one")));
        assert_eq!(rx.try_recv().unwrap().id, "1");
        {
            let mut map = registry().lock().unwrap();
            let entry = map.get_mut("r1").unwrap();
            entry.absorbed.push(Steer::new("1", "one"));
            entry.tx = None;
        }
        assert!(!send("r1", Steer::new("2", "two")));
        assert_eq!(take_absorbed("r1").len(), 1);
        assert!(take_absorbed("r1").is_empty());
        assert!(!registry().lock().unwrap().contains_key("r1"));
    }

    #[test]
    fn a_message_can_be_taken_back_until_it_is_handed_over() {
        let (tx, _rx) = mpsc::unbounded_channel();
        registry().lock().unwrap().insert("r2".into(), Entry { tx: Some(tx), absorbed: Vec::new(), sent: Default::default(), retracted: Default::default(), provider: String::new(), skills_root: String::new(), stops: None });
        let sent = Steer::new("a", "one");
        let held = Steer::new("b", "two");
        {
            let mut map = registry().lock().unwrap();
            map.get_mut("r2").unwrap().sent.insert(sent.id.clone());
        }
        assert!(!retract("r2", "a"), "already with the engine");
        assert!(retract("r2", "b"));
        assert!(registry().lock().unwrap()["r2"].retracted.contains(&held.id));
        assert!(retract("gone", "x"), "a turn that is over has nothing to send it to");
        registry().lock().unwrap().remove("r2");
    }
}
