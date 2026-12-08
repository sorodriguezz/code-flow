//! «Máximo de subagentes en paralelo»: how many sub-agents one Claude Code run may have going at a
//! time. Claude has launched fifteen at once and spent a whole plan window in one go.
//!
//! Claude Code has no setting for it (2.1.339: `CLAUDE_CODE_MAX_TOOL_USE_CONCURRENCY` caps every
//! parallel tool, `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS` only workflows), so the app enforces
//! it with a `PreToolUse` hook on `Agent|Task` (`cf subagents`), added to the run's `--settings`
//! only when a limit is set. The hook asks the app over `cf`'s socket (`agentcli`, verb
//! `subagents`), naming the run's gate (`CODEFLOW_SUBAGENT_GATE`) and the call (`tool_use_id`); the
//! gate answers from what the run's own stream said (`observe`, fed by `ai::pump`).
//!
//! # What counts
//!
//! A call counts from the moment the hook lets it through — several `Agent` calls in one message
//! reach the hook together, before any of them has started, and each one let through must already
//! hold its slot — until its end:
//!
//! - **started**: `task_started` names the call (`tool_use_id`);
//! - **ended**: `task_notification` / `task_updated` with an end status, by task or call id; or the
//!   call's `tool_result` for one that runs in the foreground; or an error result for one that never
//!   started (another hook or the permission prompt said no).
//!
//! On 2.1.339 every `Agent` call ran in the background even without `run_in_background` — its
//! result ("Async agent launched successfully") came at once and its end in `task_notification`
//! (probed 2026-12-08 with a deny hook). So a successful result never frees a call that started in
//! the background, or that said it would.
//!
//! The deny comes back to the model as the call's error (`PreToolUse:Agent hook error: …`), which it
//! read and reported in the probe. A hook that cannot reach the app lets the call through: the
//! limit is a saving, not a lock.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

/// Where the limit is stored: a whole number of sub-agents; unset, `0` or anything else is no limit.
pub const MAX_KEY: &str = "claude_subagent_max";

/// The variable naming the run's gate, for `cf subagents`.
pub const GATE_ENV: &str = "CODEFLOW_SUBAGENT_GATE";

/// The largest limit taken: past this it is no limit at all.
const MAX_LIMIT: usize = 64;

/// The stored limit, or `None` for none.
pub fn limit() -> Option<usize> {
    crate::ai_usage::with_conn(|conn| crate::db::queries::get_setting(conn, MAX_KEY).ok().flatten())
        .flatten()
        .and_then(|raw| parse_limit(&raw))
}

fn parse_limit(raw: &str) -> Option<usize> {
    raw.trim().parse::<usize>().ok().filter(|n| (1..=MAX_LIMIT).contains(n))
}

/// What the model reads when a call is held back.
pub fn deny_reason(limit: usize) -> String {
    format!(
        "Límite de {limit} subagentes en paralelo (ajuste del usuario). Espera a que termine alguno de los que están corriendo y lanza este después, o hazlo tú."
    )
}

/// The line added to the run's system prompt, so Claude plans for the limit instead of finding it.
pub fn prompt_note(limit: usize) -> String {
    format!(
        "El usuario limitó a {limit} los subagentes en paralelo (herramienta Agent/Task): no lances más de {limit} a la vez; si necesitas más, espera a que terminen o haz tú esa parte."
    )
}

/// One run's count. Pure: the registry below holds one per run, and the tests drive it directly.
#[derive(Debug)]
pub struct Gate {
    limit: usize,
    /// Calls let through that have not ended.
    live: HashSet<String>,
    /// Of those, the ones that have started (`task_started`).
    started: HashSet<String>,
    /// The ones that run in the background: a successful result is not their end.
    background: HashSet<String>,
    /// The call each task id is.
    call_of_task: HashMap<String, String>,
}

impl Gate {
    pub fn new(limit: usize) -> Self {
        Gate { limit, live: HashSet::new(), started: HashSet::new(), background: HashSet::new(), call_of_task: HashMap::new() }
    }

    /// The hook's question for `call`: `Ok` takes a slot, `Err` is the reason it may not. Asked twice
    /// for one call (a retried hook), the second answer is the first.
    pub fn admit(&mut self, call: &str) -> Result<(), String> {
        if call.is_empty() || self.live.contains(call) {
            return Ok(());
        }
        if self.live.len() >= self.limit {
            return Err(deny_reason(self.limit));
        }
        self.live.insert(call.to_string());
        Ok(())
    }

    /// How many slots are taken.
    #[cfg(test)]
    pub fn running(&self) -> usize {
        self.live.len()
    }

    fn end(&mut self, call: &str) {
        self.live.remove(call);
        self.started.remove(call);
        self.background.remove(call);
    }

    /// One line of the run's stream.
    pub fn observe(&mut self, line: &[u8]) {
        let has = |needle: &[u8]| line.windows(needle.len()).any(|window| window == needle);
        if !has(b"\"task_") && !has(b"tool_result") && !has(b"run_in_background") {
            return;
        }
        let Ok(event) = serde_json::from_slice::<serde_json::Value>(line.trim_ascii()) else { return };
        let text = |value: &serde_json::Value, key: &str| value.get(key).and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
        match event.get("type").and_then(serde_json::Value::as_str) {
            Some("system") => {
                let task = text(&event, "task_id");
                let call = Some(text(&event, "tool_use_id")).filter(|c| !c.is_empty()).or_else(|| self.call_of_task.get(&task).cloned());
                let Some(call) = call else { return };
                match event.get("subtype").and_then(serde_json::Value::as_str) {
                    Some("task_started") => {
                        if !self.live.contains(&call) {
                            return;
                        }
                        if !task.is_empty() {
                            self.call_of_task.insert(task, call.clone());
                        }
                        if event.get("is_backgrounded").and_then(serde_json::Value::as_bool) == Some(true) {
                            self.background.insert(call.clone());
                        }
                        self.started.insert(call);
                    }
                    Some("task_notification") if ended(event.get("status")) => self.end(&call),
                    Some("task_updated") if ended(event.get("patch").and_then(|patch| patch.get("status"))) => self.end(&call),
                    _ => {}
                }
            }
            // The main agent's own calls: which ones it asked to run in the background.
            Some("assistant") if event.get("parent_tool_use_id").is_none_or(serde_json::Value::is_null) => {
                for part in content(&event) {
                    let asked = part.get("input").and_then(|input| input.get("run_in_background")).and_then(serde_json::Value::as_bool);
                    if part.get("type").and_then(serde_json::Value::as_str) == Some("tool_use") && asked == Some(true) {
                        self.background.insert(text(part, "id"));
                    }
                }
            }
            Some("user") if event.get("parent_tool_use_id").is_none_or(serde_json::Value::is_null) => {
                for part in content(&event) {
                    if part.get("type").and_then(serde_json::Value::as_str) != Some("tool_result") {
                        continue;
                    }
                    let call = text(part, "tool_use_id");
                    if !self.live.contains(&call) {
                        continue;
                    }
                    let failed = part.get("is_error").and_then(serde_json::Value::as_bool) == Some(true);
                    let launched = part.get("content").is_some_and(|content| content.to_string().contains("Async agent launched"));
                    // A foreground call's result is its end; one that failed before it started is
                    // too. A background one ends in its notification.
                    if (failed && !self.started.contains(&call)) || (!self.background.contains(&call) && !launched) {
                        self.end(&call);
                    } else if launched {
                        self.background.insert(call);
                    }
                }
            }
            _ => {}
        }
    }
}

fn ended(status: Option<&serde_json::Value>) -> bool {
    matches!(status.and_then(serde_json::Value::as_str), Some("completed" | "failed" | "killed" | "stopped" | "cancelled" | "error"))
}

fn content(event: &serde_json::Value) -> impl Iterator<Item = &serde_json::Value> {
    event.get("message").and_then(|m| m.get("content")).and_then(serde_json::Value::as_array).into_iter().flatten()
}

// ------------------------------------------------------------------------------------ registry

fn gates() -> &'static Mutex<HashMap<String, Gate>> {
    static GATES: OnceLock<Mutex<HashMap<String, Gate>>> = OnceLock::new();
    GATES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// What a Claude run needs to be gated: the gate's id, the limit, and the hook's command line.
#[derive(Debug, Clone)]
pub struct Hook {
    pub id: String,
    pub limit: usize,
    /// `<cf> subagents`, quoted for the shell Claude Code runs it in.
    pub command: String,
    /// `CODEFLOW_PORT`, `CODEFLOW_TOKEN` and [`GATE_ENV`].
    pub env: Vec<(String, String)>,
}

/// A run's gate, open while this lives.
pub struct Open {
    id: String,
}

impl Drop for Open {
    fn drop(&mut self) {
        if let Ok(mut map) = gates().lock() {
            map.remove(&self.id);
        }
    }
}

/// Opens a gate for a run when a limit is set and the hook can reach the app — `None` otherwise,
/// and the run goes as it always did, with no hook at all.
pub fn open() -> Option<(Open, Hook)> {
    let limit = limit()?;
    let endpoint = crate::agentcli::shell_env();
    if endpoint.is_empty() {
        return None;
    }
    let cf = crate::ai_usage::app().and_then(crate::terminal::cf_binary)?;
    let path = cf.display().to_string();
    let quoted = if cfg!(windows) { format!("\"{path}\"") } else { format!("'{}'", path.replace('\'', "'\\''")) };
    let id = uuid::Uuid::new_v4().to_string();
    gates().lock().ok()?.insert(id.clone(), Gate::new(limit));
    let mut env = endpoint;
    env.push((GATE_ENV.to_string(), id.clone()));
    Some((Open { id: id.clone() }, Hook { id, limit, command: format!("{quoted} subagents"), env }))
}

/// A fresh count for a gate, at the start of each spawn: a retried run starts with nothing going.
pub fn reset(id: &str) {
    if let Ok(mut map) = gates().lock() {
        if let Some(gate) = map.get_mut(id) {
            *gate = Gate::new(gate.limit);
        }
    }
}

/// One line of a gated run's stream.
pub fn observe(id: &str, line: &[u8]) {
    if let Ok(mut map) = gates().lock() {
        if let Some(gate) = map.get_mut(id) {
            gate.observe(line);
        }
    }
}

/// The hook's question (`cf subagents`). A gate that is gone (the run ended) lets it through.
pub fn admit(id: &str, call: &str) -> Result<(), String> {
    let Ok(mut map) = gates().lock() else { return Ok(()) };
    match map.get_mut(id) {
        Some(gate) => gate.admit(call),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn started(task: &str, call: &str, background: bool) -> Vec<u8> {
        format!(r#"{{"type":"system","subtype":"task_started","task_id":"{task}","tool_use_id":"{call}","subagent_type":"general-purpose","is_backgrounded":{background},"task_type":"local_agent"}}"#).into_bytes()
    }
    fn notified(task: &str, status: &str) -> Vec<u8> {
        format!(r#"{{"type":"system","subtype":"task_notification","task_id":"{task}","status":"{status}"}}"#).into_bytes()
    }
    fn result(call: &str, error: bool, text: &str) -> Vec<u8> {
        format!(r#"{{"type":"user","parent_tool_use_id":null,"message":{{"content":[{{"type":"tool_result","tool_use_id":"{call}","is_error":{error},"content":"{text}"}}]}}}}"#).into_bytes()
    }

    #[test]
    fn several_calls_together_take_only_the_slots_there_are() {
        let mut gate = Gate::new(2);
        // One message, three calls: their hooks arrive before any of them has started.
        assert!(gate.admit("a").is_ok());
        assert!(gate.admit("b").is_ok());
        let refused = gate.admit("c").unwrap_err();
        assert!(refused.contains("Límite de 2 subagentes"), "{refused}");
        // The same call asked again keeps its slot rather than taking a second one.
        assert!(gate.admit("a").is_ok());
        assert_eq!(gate.running(), 2);
    }

    #[test]
    fn a_finished_sub_agent_frees_its_slot() {
        let mut gate = Gate::new(1);
        gate.admit("toolu_1").unwrap();
        // Captured shape (2.1.339): started in the background, its result at once, its end later.
        gate.observe(&started("t1", "toolu_1", true));
        gate.observe(&result("toolu_1", false, "Async agent launched successfully."));
        assert_eq!(gate.running(), 1, "the launch is not the end");
        assert!(gate.admit("toolu_2").is_err());
        gate.observe(&notified("t1", "completed"));
        assert_eq!(gate.running(), 0);
        assert!(gate.admit("toolu_2").is_ok());
    }

    #[test]
    fn ends_by_task_update_or_failure_and_a_foreground_result() {
        let mut gate = Gate::new(3);
        for call in ["a", "b", "c"] {
            gate.admit(call).unwrap();
        }
        gate.observe(&started("ta", "a", true));
        gate.observe(br#"{"type":"system","subtype":"task_updated","task_id":"ta","patch":{"status":"failed"}}"#);
        // A foreground one: its result is its end.
        gate.observe(&started("tb", "b", false));
        gate.observe(&result("b", false, "done"));
        // One another hook refused: it never started, and its error result frees it.
        gate.observe(&result("c", true, "denied"));
        assert_eq!(gate.running(), 0);
    }

    #[test]
    fn a_background_call_keeps_its_slot_when_its_result_comes_before_its_start() {
        let mut gate = Gate::new(1);
        gate.admit("bg").unwrap();
        gate.observe(br#"{"type":"assistant","parent_tool_use_id":null,"message":{"content":[{"type":"tool_use","id":"bg","name":"Agent","input":{"run_in_background":true}}]}}"#);
        gate.observe(&result("bg", false, "started"));
        assert_eq!(gate.running(), 1);
        gate.observe(&started("tbg", "bg", true));
        gate.observe(&notified("tbg", "completed"));
        assert_eq!(gate.running(), 0);
    }

    #[test]
    fn tasks_it_never_let_through_change_nothing() {
        let mut gate = Gate::new(1);
        // A long Bash is a task too; a stale one from a resumed session ends.
        gate.observe(&started("sh", "toolu_bash", true));
        gate.observe(&notified("sh", "stopped"));
        assert!(gate.admit("a").is_ok());
        gate.observe(&notified("sh", "completed"));
        assert_eq!(gate.running(), 1);
    }

    #[test]
    fn the_limit_is_a_whole_number_or_nothing() {
        assert_eq!(parse_limit("3"), Some(3));
        assert_eq!(parse_limit(" 8 "), Some(8));
        assert_eq!(parse_limit(""), None);
        assert_eq!(parse_limit("0"), None);
        assert_eq!(parse_limit("-1"), None);
        assert_eq!(parse_limit("many"), None);
        assert_eq!(parse_limit("1000"), None);
    }

    #[test]
    fn a_gate_that_is_gone_lets_calls_through() {
        assert!(admit("no-such-gate", "a").is_ok());
    }
}
