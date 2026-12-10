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
//!
//! # The sub-agents' model, as a default
//!
//! The same hook gives a sub-agent CodeFlow's model («Modelo de los subagentes») when nothing else
//! named one: it answers `allow` with the call's input plus `model` (`updatedInput`). A call that
//! already says `model`, or whose agent definition names one (`model:` in its frontmatter, or a
//! built-in that runs on its own, like `Explore`), goes as it was asked. `CLAUDE_CODE_SUBAGENT_MODEL`
//! is not used for it: per Claude Code's docs it outranks both, so it overrode what the model or an
//! agent chose.
//!
//! # Per conversation
//!
//! A chat turn may choose both for itself in its composer ([`TurnChoice`], scoped with
//! [`within`]); what it leaves unchosen is the setting's.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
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

/// What one chat turn chose in its composer. `None` is «as in Settings»; `max: Some(0)` is no limit
/// and `model: Some("inherit")` the main agent's model, both whatever Settings say.
#[derive(Debug, Clone, Default, serde::Deserialize)]
pub struct TurnChoice {
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub max: Option<usize>,
    /// «Apagados»: the run gets no sub-agents at all, whatever `model` and `max` say.
    #[serde(default)]
    pub off: Option<bool>,
    /// The provider `model` is a model of; none is Claude (what the composer saved before others
    /// had a choice). A conversation that moves to another provider keeps its limit and drops it.
    #[serde(default, rename = "modelProvider")]
    pub model_provider: Option<String>,
}

impl TurnChoice {
    /// `model`, when it is a model of `provider`.
    fn model_for(&self, provider: &str) -> Option<&str> {
        let owner = self.model_provider.as_deref().map(str::trim).filter(|p| !p.is_empty()).unwrap_or("claude");
        self.model.as_deref().filter(|_| owner == provider)
    }
}

/// What a chat turn chose for its sub-agents, for an engine that applies it itself: Codex, OpenCode
/// and Grok read it when they start ([`AiInvocation::subagents`](crate::ai::AiInvocation)). Claude
/// goes through the gate above instead, and reads only `off` from here. Only the turn's choice:
/// Settings' limit and model are Claude's.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Plan {
    pub off: bool,
    /// Sub-agents at once, not counting the main agent.
    pub max: Option<usize>,
    /// A model id of the run's own provider. Checked to be one token of id characters, since it
    /// goes into a config value.
    pub model: Option<String>,
}

/// The current chat turn's [`Plan`] for a run of `provider`, `None` outside one or when it chose
/// nothing.
pub fn plan(provider: &str) -> Option<Plan> {
    TURN.try_with(|turn| plan_of(turn, provider)).ok().flatten()
}

fn plan_of(turn: &TurnChoice, provider: &str) -> Option<Plan> {
    let off = turn.off == Some(true);
    let max = turn.max.filter(|n| (1..=MAX_LIMIT).contains(n));
    let model = turn
        .model_for(provider)
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != INHERIT && m.len() <= 200)
        .filter(|m| m.chars().all(|c| c.is_ascii_alphanumeric() || "._:/@-[]".contains(c)))
        .map(str::to_string);
    let plan = Plan { off, max, model };
    (plan != Plan::default()).then_some(plan)
}

/// The turn's choice for the main agent's model: no default model for its sub-agents.
const INHERIT: &str = "inherit";

tokio::task_local! {
    static TURN: TurnChoice;
}

/// Runs `work` with the sub-agent choice of the chat turn it is: the run it starts reads it.
pub async fn within<F: Future>(choice: Option<TurnChoice>, work: F) -> F::Output {
    match choice {
        Some(choice) => TURN.scope(choice, work).await,
        None => work.await,
    }
}

/// The limit and the default model a run goes with: the turn's choice over the stored settings.
fn resolve(turn: &TurnChoice, stored_limit: Option<usize>, stored_model: Option<&'static str>) -> (Option<usize>, Option<&'static str>) {
    let limit = match turn.max {
        Some(0) => None,
        Some(n) => Some(n).filter(|n| *n <= MAX_LIMIT).or(stored_limit),
        None => stored_limit,
    };
    let model = match turn.model_for("claude").map(str::trim) {
        Some(INHERIT) => None,
        Some(raw) => crate::claude::parse_subagent_model(raw).or(stored_model),
        None => stored_model,
    };
    (limit, model)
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
    /// `None`: no limit — the gate is open for its default model alone.
    limit: Option<usize>,
    /// The model a sub-agent gets when nothing else named one.
    model: Option<&'static str>,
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
    pub fn new(limit: Option<usize>, model: Option<&'static str>) -> Self {
        Gate { limit, model, live: HashSet::new(), started: HashSet::new(), background: HashSet::new(), call_of_task: HashMap::new() }
    }

    /// The hook's question for `call`: `Ok` takes a slot, `Err` is the reason it may not. Asked twice
    /// for one call (a retried hook), the second answer is the first.
    pub fn admit(&mut self, call: &str) -> Result<(), String> {
        let Some(limit) = self.limit else { return Ok(()) };
        if call.is_empty() || self.live.contains(call) {
            return Ok(());
        }
        if self.live.len() >= limit {
            return Err(deny_reason(limit));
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

// ------------------------------------------------------------------------------- default model

/// Built-in agents that run on a model of their own (`Explore` on Haiku), or always on the main
/// agent's (`fork`): CodeFlow's default does not replace it.
const OWN_MODEL_BUILTINS: [&str; 4] = ["Explore", "statusline-setup", "claude-code-guide", "fork"];

/// The call's input with `model` added, when nothing named one for this sub-agent — `None` when
/// the call says `model` or its agent does. `agent_dirs` are the `agents` folders to read
/// definitions from, the project's first: it is the one Claude Code takes when both define a name.
pub fn with_default_model(input: &serde_json::Value, model: &str, agent_dirs: &[PathBuf]) -> Option<serde_json::Value> {
    let object = input.as_object()?;
    let asked = object.get("model").and_then(serde_json::Value::as_str).is_some_and(|named| !named.trim().is_empty());
    if asked {
        return None;
    }
    let agent = object.get("subagent_type").and_then(serde_json::Value::as_str).map(str::trim).filter(|name| !name.is_empty());
    // A plugin's agent (`plugin:agent`): its definition is not read here, so it is left as defined.
    let own = match agent {
        None | Some("general-purpose") => false,
        Some(name) => name.contains(':') || OWN_MODEL_BUILTINS.contains(&name) || defines_model(name, agent_dirs),
    };
    if own {
        return None;
    }
    let mut updated = object.clone();
    updated.insert("model".to_string(), serde_json::Value::String(model.to_string()));
    Some(serde_json::Value::Object(updated))
}

/// The folders a run's agent definitions live in: the project's, then the account's Claude folder
/// (`CLAUDE_CONFIG_DIR` of the run, as the hook saw it, or `~/.claude`).
pub fn agent_dirs(project: &Path, claude_dir: Option<&Path>) -> Vec<PathBuf> {
    let user = claude_dir.map(Path::to_path_buf).or_else(|| dirs::home_dir().map(|home| home.join(".claude")));
    std::iter::once(project.join(".claude").join("agents")).chain(user.map(|dir| dir.join("agents"))).collect()
}

/// Whether the definition of `agent` (its frontmatter `name`, or its file name) names a `model`.
fn defines_model(agent: &str, dirs: &[PathBuf]) -> bool {
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else { continue };
        for path in entries.flatten().map(|entry| entry.path()) {
            if path.extension().is_none_or(|ext| ext != "md") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let stem = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or_default();
            let front = frontmatter(&text);
            if front_field(front, "name").unwrap_or(stem) == agent {
                return front_field(front, "model").is_some();
            }
        }
    }
    false
}

fn frontmatter(text: &str) -> &str {
    let Some(rest) = text.trim_start_matches('\u{feff}').strip_prefix("---") else { return "" };
    rest.find("\n---").map_or("", |end| &rest[..end])
}

fn front_field<'a>(front: &'a str, key: &str) -> Option<&'a str> {
    front
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            (name.trim() == key).then(|| value.trim().trim_matches(['"', '\'']))
        })
        .filter(|value| !value.is_empty())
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
    /// `None` when the gate only gives the default model.
    pub limit: Option<usize>,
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

/// Opens a gate for a run when a limit or a default model applies to it — the chat turn's choice
/// ([`within`]) over the settings — and the hook can reach the app. `None` otherwise, and the run
/// goes as it always did, with no hook at all.
pub fn open() -> Option<(Open, Hook)> {
    let turn = TURN.try_with(Clone::clone).unwrap_or_default();
    let (limit, model) = resolve(&turn, limit(), crate::claude::subagent_model());
    if limit.is_none() && model.is_none() {
        return None;
    }
    let endpoint = crate::agentcli::shell_env();
    if endpoint.is_empty() {
        return None;
    }
    let command = cf_hook_command("subagents")?;
    let id = uuid::Uuid::new_v4().to_string();
    gates().lock().ok()?.insert(id.clone(), Gate::new(limit, model));
    let mut env = endpoint;
    env.push((GATE_ENV.to_string(), id.clone()));
    Some((Open { id: id.clone() }, Hook { id, limit, command, env }))
}

/// `<cf> <verb>`, quoted for the shell Claude Code runs a hook in. `None` while the app (and so the
/// bundled `cf`) is not known.
pub fn cf_hook_command(verb: &str) -> Option<String> {
    let cf = crate::ai_usage::app().and_then(crate::terminal::cf_binary)?;
    let path = cf.display().to_string();
    let quoted = if cfg!(windows) { format!("\"{path}\"") } else { format!("'{}'", path.replace('\'', "'\\''")) };
    Some(format!("{quoted} {verb}"))
}

/// A fresh count for a gate, at the start of each spawn: a retried run starts with nothing going.
pub fn reset(id: &str) {
    if let Ok(mut map) = gates().lock() {
        if let Some(gate) = map.get_mut(id) {
            *gate = Gate::new(gate.limit, gate.model);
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

/// The hook's question (`cf subagents`): `Err` is the reason the call may not start, `Ok(Some)` the
/// input it starts with instead (the default model added), `Ok(None)` the call as it is. A gate
/// that is gone (the run ended) lets it through untouched.
pub fn admit(id: &str, call: &str, input: Option<&serde_json::Value>, agent_dirs: &[PathBuf]) -> Result<Option<serde_json::Value>, String> {
    let model = {
        let Ok(mut map) = gates().lock() else { return Ok(None) };
        let Some(gate) = map.get_mut(id) else { return Ok(None) };
        gate.admit(call)?;
        gate.model
    };
    Ok(model.zip(input).and_then(|(model, input)| with_default_model(input, model, agent_dirs)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turns_plan_keeps_only_what_is_valid() {
        let choice = |model: Option<&str>, max: Option<usize>, off: Option<bool>| TurnChoice {
            model: model.map(str::to_string),
            max,
            off,
            model_provider: Some("codex".into()),
        };
        assert_eq!(plan_of(&choice(None, None, None), "codex"), None);
        assert_eq!(plan_of(&choice(Some("inherit"), Some(0), Some(false)), "codex"), None, "inherit and no limit are nothing to apply");
        assert_eq!(plan_of(&choice(None, None, Some(true)), "codex"), Some(Plan { off: true, ..Plan::default() }));
        assert_eq!(plan_of(&choice(Some("gpt-6.2-luna"), Some(2), None), "codex"), Some(Plan { off: false, max: Some(2), model: Some("gpt-6.2-luna".into()) }));
        assert_eq!(plan_of(&choice(Some("x\" \n[a]"), None, None), "codex"), None, "nothing that could break out of a config value");
        assert_eq!(plan_of(&choice(None, Some(500), None), "codex"), None);
        // A model of another provider stays behind when the conversation moves; the limit goes on.
        assert_eq!(plan_of(&choice(Some("gpt-6.2-luna"), Some(2), None), "opencode"), Some(Plan { off: false, max: Some(2), model: None }));
        let legacy = TurnChoice { model: Some("haiku".into()), ..TurnChoice::default() };
        assert_eq!(legacy.model_for("claude"), Some("haiku"), "a choice saved before others had one is Claude's");
        assert_eq!(legacy.model_for("codex"), None);
    }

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
        let mut gate = Gate::new(Some(2), None);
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
        let mut gate = Gate::new(Some(1), None);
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
        let mut gate = Gate::new(Some(3), None);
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
        let mut gate = Gate::new(Some(1), None);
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
        let mut gate = Gate::new(Some(1), None);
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
        assert_eq!(admit("no-such-gate", "a", None, &[]), Ok(None));
    }

    #[test]
    fn a_gate_with_no_limit_admits_every_call() {
        let mut gate = Gate::new(None, Some("haiku"));
        for call in ["a", "b", "c"] {
            assert!(gate.admit(call).is_ok());
        }
    }

    #[test]
    fn the_default_model_goes_only_where_nothing_named_one() {
        let dir = std::env::temp_dir().join(format!("cf-subagent-gate-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("reviewer.md"), "---\nname: reviewer\nmodel: opus\n---\nRevisa.").unwrap();
        std::fs::write(dir.join("helper.md"), "---\nname: helper\ndescription: x\n---\nAyuda.").unwrap();
        let dirs = [dir.clone()];
        let given = |input: serde_json::Value| with_default_model(&input, "haiku", &dirs).map(|updated| updated["model"].clone());

        assert_eq!(given(serde_json::json!({"prompt": "p"})), Some(serde_json::json!("haiku")));
        assert_eq!(given(serde_json::json!({"prompt": "p", "subagent_type": "general-purpose"})), Some(serde_json::json!("haiku")));
        assert_eq!(given(serde_json::json!({"prompt": "p", "subagent_type": "helper"})), Some(serde_json::json!("haiku")));
        assert_eq!(given(serde_json::json!({"prompt": "p", "model": "opus"})), None, "the call named one");
        assert_eq!(given(serde_json::json!({"prompt": "p", "subagent_type": "reviewer"})), None, "its definition names one");
        assert_eq!(given(serde_json::json!({"prompt": "p", "subagent_type": "Explore"})), None, "a built-in on its own model");
        assert_eq!(given(serde_json::json!({"prompt": "p", "subagent_type": "plugin:agent"})), None, "a plugin's agent is left as defined");

        let updated = with_default_model(&serde_json::json!({"prompt": "p", "description": "d"}), "sonnet", &dirs).unwrap();
        assert_eq!(updated, serde_json::json!({"prompt": "p", "description": "d", "model": "sonnet"}), "the rest of the input is kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_turn_choice_wins_over_the_settings_and_falls_back_to_them() {
        let choice = |model: Option<&str>, max: Option<usize>| TurnChoice { model: model.map(str::to_string), max, ..TurnChoice::default() };
        assert_eq!(resolve(&TurnChoice::default(), Some(4), Some("sonnet")), (Some(4), Some("sonnet")));
        assert_eq!(resolve(&choice(Some("haiku"), Some(2)), Some(4), Some("sonnet")), (Some(2), Some("haiku")));
        assert_eq!(resolve(&choice(Some("inherit"), Some(0)), Some(4), Some("sonnet")), (None, None), "explicitly none");
        assert_eq!(resolve(&choice(Some("gpt"), Some(500)), Some(4), Some("sonnet")), (Some(4), Some("sonnet")), "a stale value is the setting");
    }
}
