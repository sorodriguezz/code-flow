//! What a chat turn says after its first answer, while the work it left in the background runs.
//!
//! Claude Code answers ("the tests are running, I will report back") and its process stays alive:
//! the user can go on talking to it, each background task ends when it ends, and the CLI reports
//! back with an answer of its own. All of that is one run and one stored reply (`crate::claude`), so
//! the pieces are kept apart inside the reply by marks — HTML comments, like
//! [`crate::steer::STEER_MARK`], which show nothing where nobody reads them. The transcript
//! (`lib/followUps.ts`) splits the reply on them and draws each piece as what it was: a message of
//! the user's, a task that ended, another answer.
//!
//! The same reader ([`FollowUps`]) marks the reply while it streams and when it is filed, so the
//! chat looks the same before and after the run ends. Only a steered run is marked — one that takes
//! messages while it runs, known by the CLI echoing them — because only a chat reads the marks.

use std::collections::HashMap;

/// Here goes the next message the user wrote: the last ones joined to the question, in order.
pub const USER_MARK: &str = "<!-- cf:user -->";
/// Another answer begins, with nothing of the above before it.
const NEXT_MARK: &str = "<!-- cf:next -->";
/// The background work was stopped by the limit on silence; the note says which.
pub const LIMIT_MARK: &str = "<!-- cf:limit -->";
/// The run was stopped while its background work was still going.
pub const STOPPED_MARK: &str = "<!-- cf:stopped -->";
/// A later answer failed; the reason follows. What was said before it stands.
pub const FAILED_MARK: &str = "<!-- cf:failed -->";

const OPENS: &str = "<!-- cf:";
const CLOSES: &str = "-->";
const LABEL_CHARS: usize = 120;

/// `mark` alone between two paragraphs.
pub fn apart(mark: &str) -> String {
    format!("\n\n{mark}\n\n")
}

fn task_mark(status: &str, seconds: u64, label: &str) -> String {
    let label: String = label.split_whitespace().collect::<Vec<_>>().join(" ").replace(CLOSES, "→").chars().take(LABEL_CHARS).collect();
    format!("<!-- cf:task {status} {seconds} {label} {CLOSES}")
}

/// A reply without its marks, for whoever reads it as plain text — another engine told the history.
pub fn plain(text: &str) -> String {
    if !text.contains(OPENS) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(OPENS) {
        out.push_str(rest[..at].trim_end());
        let Some(end) = rest[at..].find(CLOSES) else {
            rest = &rest[at..];
            break;
        };
        rest = rest[at + end + CLOSES.len()..].trim_start();
        if !out.is_empty() && !out.ends_with("\n\n") && !rest.is_empty() {
            out.push_str("\n\n");
        }
    }
    out.push_str(rest);
    out
}

/// Reads a run's output line by line and says what goes into the reply between its answers.
#[derive(Default)]
pub struct FollowUps {
    /// The CLI echoed the opening ask: this run takes messages, and its reply is marked.
    steered: bool,
    /// The first answer is out.
    answered: bool,
    /// A later turn began and has not answered yet: a task that ends now is told after it, not in
    /// the middle of its words.
    in_turn: bool,
    held: String,
    /// The last thing said was a mark, so the next answer needs none of its own.
    marked: bool,
    labels: HashMap<String, String>,
}

impl FollowUps {
    /// For a run already known to be a chat's (`crate::beside`): marked from the start.
    pub fn of_a_chat() -> Self {
        FollowUps { steered: true, ..Default::default() }
    }

    /// One line of the CLI's `stream-json` output: what to append to the reply now, if anything.
    pub fn see(&mut self, line: &str) -> String {
        const TOLD: [&str; 5] = ["\"isReplay\"", "\"result\"", "\"init\"", "\"task_started\"", "\"task_notification\""];
        if !TOLD.iter().any(|tag| line.contains(tag)) {
            return String::new();
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line.trim()) else { return String::new() };
        let text = |key: &str| event.get(key).and_then(serde_json::Value::as_str).unwrap_or_default();
        match (text("type"), text("subtype")) {
            // The CLI also echoes its own notes to the model ("a task ended"), which carry an `origin`.
            ("user", _) if event.get("isReplay").and_then(serde_json::Value::as_bool) == Some(true) && event.get("origin").is_none() => {
                self.steered = true;
                if self.answered {
                    return self.mark(apart(USER_MARK));
                }
            }
            ("result", _) => {
                self.in_turn = false;
                if answer_of(&event).is_some() {
                    self.answered = true;
                }
                let held = std::mem::take(&mut self.held);
                if !held.is_empty() {
                    return self.mark(held);
                }
            }
            ("system", "init") => self.in_turn = self.answered,
            ("system", "task_started") if event.get("is_backgrounded").and_then(serde_json::Value::as_bool) == Some(true) => {
                self.labels.insert(text("task_id").to_string(), text("description").to_string());
            }
            ("system", "task_notification") if self.steered && self.answered => {
                let status = match text("status") {
                    "completed" => "ok",
                    "failed" | "error" => "failed",
                    "stopped" | "killed" | "cancelled" => "stopped",
                    _ => return String::new(),
                };
                let Some(label) = self.labels.remove(text("task_id")) else { return String::new() };
                let label = if label.trim().is_empty() { text("summary").to_string() } else { label };
                let seconds = event.get("duration_ms").and_then(serde_json::Value::as_u64).unwrap_or(0) / 1000;
                let mark = apart(&task_mark(status, seconds, &label));
                if self.in_turn {
                    self.held.push_str(&mark);
                } else {
                    return self.mark(mark);
                }
            }
            _ => {}
        }
        String::new()
    }

    fn mark(&mut self, mark: String) -> String {
        self.marked = true;
        mark
    }

    /// What joins an answer to the one before it.
    pub fn join(&mut self) -> String {
        let marked = std::mem::replace(&mut self.marked, false);
        if self.steered && !marked {
            apart(NEXT_MARK)
        } else {
            "\n\n".to_string()
        }
    }

    pub fn steered(&self) -> bool {
        self.steered
    }
}

/// What a verdict line answered: a clean one, with something said.
fn answer_of(event: &serde_json::Value) -> Option<&str> {
    let clean = event.get("is_error").and_then(serde_json::Value::as_bool) != Some(true);
    event.get("result").and_then(serde_json::Value::as_str).map(str::trim).filter(|text| clean && !text.is_empty())
}

/// The whole reply of a steered run, marked, from its output. `None` for a run that is not one, or
/// that never answered. A last verdict that failed after others answered does not take them with it.
pub fn reply_of(stdout: &str) -> Option<String> {
    let mut reader = FollowUps::default();
    let mut reply = String::new();
    for line in stdout.lines().map(str::trim).filter(|line| line.starts_with('{')) {
        let event = line.contains("\"result\"").then(|| serde_json::from_str::<serde_json::Value>(line).ok()).flatten();
        let verdict = event.filter(|event| event.get("type").and_then(serde_json::Value::as_str) == Some("result"));
        if let Some(verdict) = &verdict {
            if let Some(text) = answer_of(verdict) {
                if !reply.is_empty() {
                    reply.push_str(&reader.join());
                }
                reply.push_str(text);
            } else if !reply.is_empty() && verdict.get("is_error").and_then(serde_json::Value::as_bool) == Some(true) {
                let reason = verdict.get("result").and_then(serde_json::Value::as_str).unwrap_or_default().trim();
                reply.push_str(&apart(FAILED_MARK));
                reply.push_str(reason);
            }
        }
        reply.push_str(&reader.see(line));
    }
    (reader.steered() && !reply.is_empty()).then(|| reply.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ASK: &str = r#"{"type":"user","message":{"role":"user","content":[]},"uuid":"0","isReplay":true}"#;
    const SAID: &str = r#"{"type":"user","message":{"role":"user","content":[]},"uuid":"1","isReplay":true}"#;
    const INIT: &str = r#"{"type":"system","subtype":"init"}"#;
    const STARTED: &str = r#"{"type":"system","subtype":"task_started","task_id":"b1","description":"pnpm   test -- --run","is_backgrounded":true,"task_type":"local_bash"}"#;
    const ENDED: &str = r#"{"type":"system","subtype":"task_notification","task_id":"b1","status":"failed","summary":"…","duration_ms":30176}"#;
    const NOTE: &str = r#"{"type":"user","message":{"role":"user","content":"<task-notification>"},"isReplay":true,"origin":{"kind":"task-notification"}}"#;

    fn result(text: &str) -> String {
        format!(r#"{{"duration_ms":1,"type":"result","is_error":false,"result":"{text}"}}"#)
    }

    /// The order Claude Code 2.1.355 printed it in, trimmed (2026-12-22).
    #[test]
    fn a_conversation_beside_a_task_is_told_in_order() {
        let stdout = [ASK, STARTED, &result("lanzado"), INIT, SAID, &result("4"), ENDED, INIT, NOTE, &result("falló")].join("\n");
        assert_eq!(
            reply_of(&stdout).unwrap(),
            "lanzado\n\n<!-- cf:user -->\n\n\n\n4\n\n<!-- cf:task failed 30 pnpm test -- --run -->\n\n\n\nfalló"
        );
        assert_eq!(plain(&reply_of(&stdout).unwrap()), "lanzado\n\n4\n\nfalló");
    }

    #[test]
    fn a_task_that_ends_while_another_answer_is_written_is_told_after_it() {
        let stdout = [ASK, STARTED, &result("lanzado"), INIT, ENDED, SAID, &result("un poema"), INIT, &result("informe")].join("\n");
        let reply = reply_of(&stdout).unwrap();
        let at = |what: &str| reply.find(what).unwrap_or_else(|| panic!("{what} in {reply}"));
        assert!(at("cf:user") < at("un poema") && at("un poema") < at("cf:task") && at("cf:task") < at("informe"), "{reply}");
    }

    #[test]
    fn a_message_read_before_the_first_answer_stays_with_the_question() {
        let stdout = [ASK, SAID, &result("hecho")].join("\n");
        assert_eq!(reply_of(&stdout).unwrap(), "hecho");
    }

    #[test]
    fn a_follow_up_that_fails_keeps_what_was_said() {
        let stdout = [ASK, STARTED, &result("lanzado"), ENDED, INIT, r#"{"type":"result","is_error":true,"result":"API Error: 500"}"#].join("\n");
        let reply = reply_of(&stdout).unwrap();
        assert!(reply.starts_with("lanzado") && reply.ends_with("<!-- cf:failed -->\n\nAPI Error: 500"), "{reply}");
        assert!(reply_of(&[ASK, r#"{"type":"result","is_error":true,"result":"no"}"#].join("\n")).is_none());
    }

    #[test]
    fn a_run_nobody_steers_is_left_alone() {
        assert!(reply_of(&[STARTED, &result("a"), ENDED, INIT, &result("b")].join("\n")).is_none());
        let mut reader = FollowUps::default();
        for line in [STARTED, &result("a"), ENDED] {
            assert_eq!(reader.see(line), "");
        }
        assert_eq!(reader.join(), "\n\n");
    }

    #[test]
    fn plain_text_is_untouched_and_a_broken_mark_loses_nothing() {
        assert_eq!(plain("hola <!-- otra cosa -->"), "hola <!-- otra cosa -->");
        assert_eq!(plain("a\n\n<!-- cf:user"), "a<!-- cf:user");
    }
}
