//! «Pausar»: a chat turn stopped so that it can be carried on later, rather than dropped.
//!
//! The use it was asked for (2026-12-08): the plan is at 90 % and a long turn with sub-agents is
//! eating the rest. Pausing keeps that last part for something else, and «Continuar» — by hand, or
//! by itself once the plan's window reopens — picks the work up where it was.
//!
//! # What a pause is
//!
//! The turn is stopped exactly as Stop does (`ai_runs::pause_by_user` is a cancel with a mark), so
//! the engine and every sub-agent with it end at once and spend nothing more. Freezing the process
//! instead was ruled out: the provider's stream drops a connection that goes quiet for minutes, a
//! sub-agent is a process of its own, and Windows has no `SIGSTOP`.
//!
//! What a pause keeps that a stop does not:
//!
//! - **The engine's session.** The CLI writes the turn into its session as it goes, so resuming that
//!   session after the cut hands the model everything it had done up to it. The id is read from the
//!   turn's own stream ([`session_of`]) — a first turn has no id stored yet, and a resume may be
//!   given a new one.
//! - **What was left half done**: the sub-agents that had started and not ended ([`unfinished`]).
//! - A row mark ([`Pause`], `chat_conversations.paused`) that the composer reads to offer
//!   «Continuar», and that holds the time to carry on by itself, when the user armed one.
//!
//! The next turn on the conversation — «Continuar» or anything the user writes — is told once that
//! the previous one was paused ([`continuation_note`]) and the mark is cleared. What a sub-agent had
//! only in its head is lost; what it wrote to disk is there, which is why the note asks the model to
//! look before it redoes anything.

use serde::{Deserialize, Serialize};

use crate::ai_runs::TraceLine;

/// A paused conversation's mark, stored as JSON in `chat_conversations.paused` (`''` for none).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pause {
    /// When it was paused (RFC 3339).
    pub at: String,
    /// The sub-agents that were running and did not end, by their description.
    #[serde(default)]
    pub pending: Vec<String>,
    /// When to carry on by itself, in milliseconds since the epoch; `0` waits for the user.
    #[serde(default)]
    pub resume_at: i64,
    /// The engine session the paused turn ran in, for a surface that does not store it elsewhere —
    /// a repository's assistant, whose session the frontend hands in each turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// The session threshold (percent) it was paused at, for a pause the app made rather than the
    /// user (`crate::session_guard`): the banner then offers a lighter model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<f64>,
}

impl Pause {
    /// The stored mark, or `None` for none (or a value this build cannot read).
    pub fn parse(raw: &str) -> Option<Pause> {
        let raw = raw.trim();
        if raw.is_empty() {
            return None;
        }
        serde_json::from_str(raw).ok()
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).unwrap_or_default()
    }
}

/// The most sub-agents a note names: past this the model is told how many more there were.
const NAMED: usize = 12;

const SESSION_FIELD: &str = "session_id";
const THREAD_FIELD: &str = "thread_id";
const CODEX_THREAD_EVENT: &str = "thread.started";
const MAX_SESSION_ID: usize = 200;
pub(crate) const SESSION_TRACE_STREAM: &str = "engine_session";

pub(crate) fn codex_session(line: &str) -> Option<String> {
    let mentions_start = line.contains(CODEX_THREAD_EVENT);
    if !mentions_start {
        return None;
    }
    let event = serde_json::from_str::<serde_json::Value>(line).ok()?;
    let event_type = event.get("type")?.as_str()?;
    let thread = event.get(THREAD_FIELD)?.as_str()?;
    let valid = event_type == CODEX_THREAD_EVENT && !thread.is_empty() && thread.len() <= MAX_SESSION_ID;
    valid.then(|| thread.to_string())
}

pub fn session_of(trace: &[TraceLine]) -> Option<String> {
    let captured = trace.iter().rev().find(|line| line.stream == SESSION_TRACE_STREAM);
    if let Some(line) = captured {
        return Some(line.line.clone());
    }
    let needle = format!("\"{SESSION_FIELD}\":\"");
    trace.iter().rev().find_map(|line| {
        if let Some((_, rest)) = line.line.split_once(&needle) {
            let (id, _) = rest.split_once('"')?;
            let valid = !id.is_empty() && id.len() <= MAX_SESSION_ID;
            return valid.then(|| id.to_string());
        }
        codex_session(&line.line)
    })
}

/// The sub-agents the turn started and never heard back from, in the order they started, by their
/// description (or their type when the call gave none).
///
/// Read from the same events the run log draws its lanes from: an `Agent`/`Task` call of the main
/// agent, or a `task_started` for one, opens it; a `task_notification` / `task_updated` with an end
/// status, or the call's own result when it ran in the foreground, closes it.
pub fn unfinished(trace: &[TraceLine]) -> Vec<String> {
    let mut open: Vec<(String, String)> = Vec::new(); // (call id, description)
    let mut task_call: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut background: std::collections::HashSet<String> = std::collections::HashSet::new();
    let close = |open: &mut Vec<(String, String)>, call: &str| open.retain(|(id, _)| id != call);
    for line in trace {
        let text = line.line.trim();
        if !text.starts_with('{') || !(text.contains("\"Agent\"") || text.contains("\"Task\"") || text.contains("task_") || text.contains("tool_result")) {
            continue;
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(text) else { continue };
        let str_of = |value: &serde_json::Value, key: &str| value.get(key).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
        let main = event.get("parent_tool_use_id").is_none_or(serde_json::Value::is_null);
        let parts = event.get("message").and_then(|m| m.get("content")).and_then(serde_json::Value::as_array).cloned().unwrap_or_default();
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("assistant") if main => {
                for part in &parts {
                    let name = str_of(part, "name");
                    if str_of(part, "type") != "tool_use" || !(name == "Agent" || name == "Task") {
                        continue;
                    }
                    let id = str_of(part, "id");
                    let input = part.get("input").cloned().unwrap_or_default();
                    if input.get("run_in_background").and_then(serde_json::Value::as_bool) == Some(true) {
                        background.insert(id.clone());
                    }
                    let mut said = str_of(&input, "description");
                    if said.is_empty() {
                        said = str_of(&input, "subagent_type");
                    }
                    if !id.is_empty() && !open.iter().any(|(open_id, _)| *open_id == id) {
                        open.push((id, said));
                    }
                }
            }
            Some("user") if main => {
                for part in &parts {
                    if str_of(part, "type") != "tool_result" {
                        continue;
                    }
                    let call = str_of(part, "tool_use_id");
                    let launched = part.get("content").is_some_and(|content| content.to_string().contains("Async agent launched"));
                    if launched {
                        background.insert(call);
                    } else if !background.contains(&call) {
                        close(&mut open, &call);
                    }
                }
            }
            Some("system") => {
                let task = str_of(&event, "task_id");
                let call = Some(str_of(&event, "tool_use_id")).filter(|c| !c.is_empty()).or_else(|| task_call.get(&task).cloned());
                let ended = |status: Option<&serde_json::Value>| {
                    matches!(status.and_then(serde_json::Value::as_str), Some("completed" | "failed" | "killed" | "stopped" | "cancelled" | "error"))
                };
                match event.get("subtype").and_then(serde_json::Value::as_str) {
                    Some("task_started") => {
                        let Some(call) = call else { continue };
                        if !task.is_empty() {
                            task_call.insert(task, call.clone());
                        }
                        // A sub-agent whose call scrolled out of the kept lines still has its start.
                        let agent = !str_of(&event, "subagent_type").is_empty() || open.iter().any(|(id, _)| *id == call);
                        if agent && !open.iter().any(|(id, _)| *id == call) {
                            open.push((call.clone(), str_of(&event, "description")));
                        }
                        background.insert(call);
                    }
                    Some("task_notification") if ended(event.get("status")) => {
                        if let Some(call) = call {
                            close(&mut open, &call);
                        }
                    }
                    Some("task_updated") if ended(event.get("patch").and_then(|patch| patch.get("status"))) => {
                        if let Some(call) = call {
                            close(&mut open, &call);
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    open.into_iter().map(|(_, said)| if said.trim().is_empty() { "(sin descripción)".to_string() } else { said.trim().to_string() }).collect()
}

/// What the turn after a pause is told, once, before the user's own words. `resumed` is whether
/// this turn resumes the session the paused one ran in: after a change of account or provider it
/// does not, and then only the disk (and the conversation handed over) holds what was done.
pub fn continuation_note(pause: &Pause, resumed: bool) -> String {
    let mut note = String::from(if resumed {
        "[Nota de CodeFlow] El usuario pausó el turno anterior. Revisa el historial disponible de esta sesión \
         y el estado real (archivos y git) antes de continuar donde quedó."
    } else {
        "[Nota de CodeFlow] El usuario pausó el turno anterior. El contexto se reconstruyó con el historial \
         de CodeFlow. Revisa el estado real (archivos y git) y continúa la última petición desde lo que ya quedó hecho."
    });
    if !pause.pending.is_empty() {
        let shown: Vec<&str> = pause.pending.iter().take(NAMED).map(String::as_str).collect();
        note.push_str(&format!(
            " Estos subagentes estaban corriendo y se cortaron sin terminar; relanza solo los que sigan haciendo falta: {}",
            shown.join("; ")
        ));
        if pause.pending.len() > NAMED {
            note.push_str(&format!(" (y {} más)", pause.pending.len() - NAMED));
        }
        note.push('.');
    }
    note
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trace(lines: &[&str]) -> Vec<TraceLine> {
        lines.iter().map(|line| TraceLine { stream: "stdout", line: line.to_string() }).collect()
    }

    fn agent(id: &str, description: &str) -> String {
        format!(
            r#"{{"type":"assistant","parent_tool_use_id":null,"session_id":"s-9","message":{{"content":[{{"type":"tool_use","id":"{id}","name":"Agent","input":{{"description":"{description}","prompt":"…","subagent_type":"general-purpose"}}}}]}}}}"#
        )
    }

    #[test]
    fn pause_keeps_the_codex_thread_after_its_event_scrolls_out() {
        const ID: &str = "codex-thread-123";
        let start = serde_json::json!({"type": CODEX_THREAD_EVENT, THREAD_FIELD: ID});
        let event = start.to_string();
        assert_eq!(codex_session(&event).as_deref(), Some(ID));
        let trace = [TraceLine { stream: SESSION_TRACE_STREAM, line: ID.into() }];
        assert_eq!(session_of(&trace).as_deref(), Some(ID));
    }

    #[test]
    fn the_session_is_the_last_one_the_stream_named() {
        let lines = trace(&[
            r#"{"type":"system","subtype":"init","session_id":"old"}"#,
            "plain text",
            r#"{"type":"assistant","session_id":"s-2","message":{"content":[]}}"#,
            r#"{"type":"stream_event"}"#,
        ]);
        assert_eq!(session_of(&lines).as_deref(), Some("s-2"));
        assert_eq!(session_of(&trace(&["no json here"])), None);
    }

    #[test]
    fn a_sub_agent_that_started_and_never_ended_is_left_unfinished() {
        let lines = trace(&[
            &agent("t1", "revisar api"),
            &agent("t2", "revisar auth"),
            &agent("t3", "revisar ui"),
            // Every Agent call of 2.1.339 runs in the background: its result comes at once.
            r#"{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"Async agent launched successfully"}]}}"#,
            r#"{"type":"system","subtype":"task_started","task_id":"b1","tool_use_id":"t1","description":"revisar api","subagent_type":"general-purpose"}"#,
            r#"{"type":"system","subtype":"task_started","task_id":"b2","tool_use_id":"t2","description":"revisar auth","subagent_type":"general-purpose"}"#,
            r#"{"type":"system","subtype":"task_notification","task_id":"b1","status":"completed"}"#,
            // A foreground one that answered is done.
            r#"{"type":"user","parent_tool_use_id":null,"message":{"content":[{"type":"tool_result","tool_use_id":"t3","content":"listo"}]}}"#,
            // A sub-agent's own steps do not open anything.
            r#"{"type":"assistant","parent_tool_use_id":"t2","message":{"content":[{"type":"tool_use","id":"x","name":"Agent","input":{"description":"anidado"}}]}}"#,
        ]);
        assert_eq!(unfinished(&lines), ["revisar auth"]);
    }

    #[test]
    fn a_start_whose_call_scrolled_away_still_counts() {
        let lines = trace(&[
            r#"{"type":"system","subtype":"task_started","task_id":"b7","tool_use_id":"t7","description":"migrar db","subagent_type":"Explore"}"#,
            // A background shell is not a sub-agent.
            r#"{"type":"system","subtype":"task_started","task_id":"b8","tool_use_id":"t8","description":"npm test"}"#,
        ]);
        assert_eq!(unfinished(&lines), ["migrar db"]);
    }

    #[test]
    fn the_note_names_what_was_left_and_the_mark_round_trips() {
        let pause = Pause { at: "2026-12-08T11:42:00Z".into(), pending: vec!["revisar auth".into()], resume_at: 1_700_000_000_000, session: Some("s-9".into()), limit: None };
        assert_eq!(Pause::parse(&pause.to_json()), Some(pause.clone()));
        assert_eq!(Pause::parse(""), None);
        assert_eq!(Pause::parse("not json"), None);
        let note = continuation_note(&pause, true);
        assert!(note.contains("pausó") && note.contains("revisar auth") && note.contains("historial disponible"), "{note}");
        // Another account or provider: the session is not promised.
        assert!(continuation_note(&pause, false).contains("se reconstruyó"));
        let many = Pause { pending: (0..15).map(|i| format!("a{i}")).collect(), ..Pause::default() };
        assert!(continuation_note(&many, true).contains("(y 3 más)"));
        assert!(!continuation_note(&Pause::default(), true).contains("subagentes"));
    }
}
