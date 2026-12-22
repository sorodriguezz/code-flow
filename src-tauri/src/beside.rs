//! A chat turn that goes on beside the work it left running, for the engines whose transport does
//! not tell it itself (`crate::codex_server`, `crate::acp`).
//!
//! Claude Code prints the whole story — a task started, the turn answered, another began, the task
//! ended — and everything that shows it is read off those lines: the tray over the composer
//! (`lib/backgroundTasks.ts`), the reply's marks (`crate::follow_ups`), the watchdog. Here the same
//! lines are written for an engine that works the same way but says it otherwise, so that nothing
//! downstream knows which engine it was.

use crate::ai::DeltaSink;
use crate::ai_runs::{self, Activity, RunCtx};
use crate::follow_ups::{self, FollowUps};
use serde_json::{json, Value};
use std::time::Instant;

/// The tasks followed in this process, for the live tests to stop one by its id.
#[cfg(test)]
pub static FOLLOWED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

struct Task {
    id: String,
    began: Instant,
    open: bool,
    /// The user asked to stop it: it ends as stopped, whatever its exit code.
    asked: bool,
}

pub struct Beside<'a> {
    ctx: &'a Option<RunCtx>,
    sink: Option<&'a DeltaSink>,
    activity: Activity,
    follow: FollowUps,
    /// Everything said so far, marked — what the turn is filed with.
    reply: String,
    tasks: Vec<Task>,
    /// An answer is being worked on, as opposed to only waiting.
    writing: bool,
    answered: bool,
}

impl<'a> Beside<'a> {
    pub fn new(ctx: &'a Option<RunCtx>, sink: Option<&'a DeltaSink>, activity: &Activity) -> Self {
        Beside { ctx, sink, activity: activity.clone(), follow: FollowUps::of_a_chat(), reply: String::new(), tasks: Vec::new(), writing: true, answered: false }
    }

    fn say(&mut self, event: Value) {
        let line = event.to_string();
        if let Some(ctx) = self.ctx {
            ai_runs::emit_line(ctx, "stdout", &line);
        }
        let between = self.follow.see(&line);
        self.put(&between);
    }

    fn put(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.reply.push_str(text);
        if let (Some(ctx), Some(sink)) = (self.ctx, self.sink) {
            ai_runs::emit_delta(ctx, &sink.conversation_id, &sink.message_id, "text", text);
        }
    }

    /// The turn left something running at some point.
    pub fn any(&self) -> bool {
        !self.tasks.is_empty()
    }

    pub fn open(&self) -> bool {
        self.tasks.iter().any(|task| task.open)
    }

    pub fn is_open(&self, id: &str) -> bool {
        self.tasks.iter().any(|task| task.open && task.id == id)
    }

    pub fn knows(&self, id: &str) -> bool {
        self.tasks.iter().any(|task| task.id == id)
    }

    pub fn writing(&self) -> bool {
        self.writing
    }

    /// It answered at least once with work still out: what it said stands, however the rest ends.
    pub fn answered(&self) -> bool {
        self.answered
    }

    pub fn started(&mut self, id: &str, command: &str, began: Instant) {
        if self.knows(id) {
            return;
        }
        self.tasks.push(Task { id: id.to_string(), began, open: true, asked: false });
        self.activity.background_started(id);
        #[cfg(test)]
        FOLLOWED.lock().unwrap().push(id.to_string());
        self.activity.task_named(id, command);
        self.say(json!({"type": "system", "subtype": "task_started", "task_id": id, "description": command, "command": command, "task_type": "local_bash", "is_backgrounded": true}));
    }

    pub fn asked_to_stop(&mut self, id: &str) {
        if let Some(task) = self.tasks.iter_mut().find(|task| task.id == id) {
            task.asked = true;
        }
    }

    /// `true` when it ended by itself — something to report.
    pub fn ended(&mut self, id: &str, clean: bool) -> bool {
        let Some(task) = self.tasks.iter_mut().find(|task| task.open && task.id == id) else { return false };
        task.open = false;
        let asked = task.asked;
        let status = if asked { "stopped" } else if clean { "completed" } else { "failed" };
        let took = task.began.elapsed().as_millis() as u64;
        self.activity.background_ended(id);
        self.say(json!({"type": "system", "subtype": "task_notification", "task_id": id, "status": status, "duration_ms": took}));
        !asked
    }

    /// An answer is out, `text` whole (it was typed live already).
    pub fn answer(&mut self, text: &str) {
        let text = text.trim();
        self.reply.push_str(text);
        self.writing = false;
        self.answered = self.answered || !text.is_empty();
        self.say(json!({"type": "result", "subtype": "success", "is_error": false, "result": text}));
    }

    /// Another answer begins: to a message of the user's, or by itself.
    pub fn next(&mut self, message: bool) {
        self.writing = true;
        self.say(json!({"type": "system", "subtype": "init"}));
        if message {
            self.say(json!({"type": "user", "isReplay": true, "message": {"role": "user", "content": []}}));
        }
        let joint = self.follow.join();
        self.put(&joint);
    }

    pub fn reply(&self) -> String {
        self.reply.trim().to_string()
    }

    /// The reply of a run cut short: what it had said, `unfinished` words of the answer under way,
    /// and why it ends there.
    fn cut(&self, unfinished: &str, mark: &str, note: &str) -> String {
        format!("{}{}{}{}", self.reply.trim_end(), if unfinished.trim().is_empty() { "" } else { "\n\n" }, unfinished.trim(), follow_ups::apart(mark)) + note
    }

    pub fn stopped(&self, unfinished: &str) -> String {
        self.cut(unfinished, follow_ups::STOPPED_MARK, &ai_runs::background_stopped_note())
    }

    pub fn went_quiet(&self, unfinished: &str, limit: std::time::Duration) -> String {
        self.cut(unfinished, follow_ups::LIMIT_MARK, &ai_runs::background_limit_note(&self.activity, limit))
    }

    pub fn failed(&self, unfinished: &str, reason: &str) -> String {
        self.cut(unfinished, follow_ups::FAILED_MARK, reason)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_story_with_the_marks_claude_gets() {
        let activity = Activity::new();
        let mut beside = Beside::new(&None, None, &activity);
        beside.started("a", "pnpm test", Instant::now());
        beside.started("b", "sleep 9", Instant::now());
        assert!(activity.waiting_on_tasks());
        beside.answer("lanzado");
        beside.next(true);
        // Ends while the answer is being written: told after it.
        assert!(beside.ended("a", false));
        beside.answer("4");
        beside.asked_to_stop("b");
        assert!(!beside.ended("b", false), "stopped by the user: nothing to report");
        assert!(!beside.open() && !activity.waiting_on_tasks());
        beside.next(false);
        beside.answer("falló");
        let reply = beside.reply();
        let marks: Vec<usize> = ["lanzado", "cf:user", "4", "cf:task failed 0 pnpm test", "cf:task stopped 0 sleep 9", "falló"]
            .iter()
            .map(|what| reply.find(what).unwrap_or_else(|| panic!("{what} in {reply}")))
            .collect();
        assert!(marks.windows(2).all(|pair| pair[0] < pair[1]), "{reply}");
        assert_eq!(follow_ups::plain(&reply), "lanzado\n\n4\n\nfalló");
    }

    #[test]
    fn a_run_cut_short_keeps_what_it_said() {
        let mut beside = Beside::new(&None, None, &Activity::new());
        beside.started("a", "pnpm test", Instant::now());
        beside.answer("lanzado");
        assert_eq!(beside.failed("", "se cerró"), "lanzado\n\n<!-- cf:failed -->\n\nse cerró");
        beside.next(false);
        assert!(beside.failed("a medias", "x").contains("<!-- cf:next -->\n\na medias\n\n<!-- cf:failed -->"));
    }
}
