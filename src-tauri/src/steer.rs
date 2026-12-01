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
use tauri::{AppHandle, Emitter};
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
            },
        );
    }
    if let Some(app) = app {
        let _ = app.emit("ai:steer", SteerEvent { run_id, status: "open", id: None, text: None });
    }
    Inbox { app: app.cloned(), run_id: run_id.to_string(), rx }
}

impl Inbox {
    /// Right before `steer` is handed to the engine: `false` when the user took it back meanwhile,
    /// and it is not sent. Once this says `true` the message can no longer be taken back.
    pub fn claim(&self, steer: &Steer) -> bool {
        let Ok(mut map) = registry().lock() else { return true };
        match map.get_mut(&self.run_id) {
            Some(entry) if entry.retracted.contains(&steer.id) => false,
            Some(entry) => {
                entry.sent.insert(steer.id.clone());
                true
            }
            None => true,
        }
    }

    /// The model read `steer` in this turn.
    pub fn absorbed(&self, steer: Steer) {
        if let Some(app) = &self.app {
            let _ = app.emit("ai:steer", SteerEvent { run_id: &self.run_id, status: "absorbed", id: Some(&steer.id), text: Some(&steer.text) });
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
        if let Ok(mut map) = registry().lock() {
            let empty = match map.get_mut(&self.run_id) {
                Some(entry) => {
                    entry.tx = None;
                    entry.absorbed.is_empty()
                }
                None => false,
            };
            if empty {
                map.remove(&self.run_id);
            }
        }
        if let Some(app) = &self.app {
            let _ = app.emit("ai:steer", SteerEvent { run_id: &self.run_id, status: "closed", id: None, text: None });
        }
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
pub fn chat_unsteer(run_id: String, id: String) -> bool {
    retract(&run_id, &id)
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
    send(&run_id, Steer { id, text: shown, sent })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        registry().lock().unwrap().insert("r1".into(), Entry { tx: Some(tx), absorbed: Vec::new(), sent: Default::default(), retracted: Default::default(), provider: String::new(), skills_root: String::new() });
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
        registry().lock().unwrap().insert("r2".into(), Entry { tx: Some(tx), absorbed: Vec::new(), sent: Default::default(), retracted: Default::default(), provider: String::new(), skills_root: String::new() });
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
