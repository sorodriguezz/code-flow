//! A Codex chat turn over `codex app-server` — the transport that can take a message mid-turn.
//!
//! # Why a second transport for one engine
//!
//! Every other Codex flow runs `codex exec`, which reads its brief once and nothing after it. The
//! app-server answers the same turn over JSON-RPC and has `turn/steer`: a message for the turn in
//! flight, which the model reads at its next step (measured on 0.172.0, 2026-12-01 — the echo comes
//! back as a `userMessage` item carrying our `clientUserMessageId`, and a turn that already ended
//! answers "no active turn to steer"). So a chat turn somebody is watching runs here, and the
//! messages the user writes while it works go into it (`crate::steer`).
//!
//! # The same turn, not a new one
//!
//! Nothing the chat relies on is re-decided here. The command `codex exec` would have been started
//! with is built as always (`CodexEngine::build_command` — the app's MCP servers and their secrets,
//! the servers this conversation keeps out, the approval policy, the reasoning level) and its `-c`
//! overrides and environment start the server instead; what `exec` takes as flags (the sandbox, the
//! model, the folder) goes in `thread/start`. What the server reports is written back as the lines
//! `codex exec --json` prints, so the run log, the answer, the usage and the session id are read by
//! the code that reads `exec` (`CodexEngine::interpret`). A server that will not start or answer
//! leaves the turn to `codex exec`, without steering.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{json, Value};

use crate::acp::{Connection, Incoming};
use crate::ai::{AiEngine, AiInvocation, AiRun};
use crate::ai_runs::{self, RunCtx};

pub(crate) enum Outcome {
    Ran(Result<AiRun, String>),
    Unavailable(String),
}

/// What `codex exec` would have been told, sorted into what the server takes where.
#[derive(Debug, Default, PartialEq)]
struct ExecShape {
    /// `-c key=value` overrides, for the server's command line.
    config: Vec<String>,
    model: Option<String>,
    sandbox: Option<String>,
    cwd: Option<String>,
    add_dirs: Vec<String>,
    /// `--ephemeral`: a thread nothing resumes and no rollout is written for (`thread/start`'s
    /// `ephemeral`, there since 0.17x).
    ephemeral: bool,
    /// `--ignore-user-config`, which the server has no flag for: what that file would bring into a
    /// text-only turn is switched off by name instead (`server_overrides`).
    ignore_user_config: bool,
}

/// Reads the arguments of a `codex exec` command. `None` for one carrying anything this transport
/// does not know how to pass on — the turn then stays on `exec`, where it is understood.
fn exec_shape(args: &[String]) -> Option<ExecShape> {
    let mut shape = ExecShape::default();
    let mut rest = args.iter();
    if rest.next().map(String::as_str) != Some("exec") {
        return None;
    }
    let mut prompt_seen = false;
    while let Some(arg) = rest.next() {
        match arg.as_str() {
            "resume" => {
                rest.next()?;
            }
            "-c" => shape.config.push(rest.next()?.clone()),
            "--model" => shape.model = Some(rest.next()?.clone()),
            "--sandbox" => shape.sandbox = Some(rest.next()?.clone()),
            "--cd" => shape.cwd = Some(rest.next()?.clone()),
            "--add-dir" => shape.add_dirs.push(rest.next()?.clone()),
            "--json" | "--skip-git-repo-check" => {}
            "--ephemeral" => shape.ephemeral = true,
            "--ignore-user-config" => shape.ignore_user_config = true,
            flag if flag.starts_with('-') => return None,
            _ if !prompt_seen => prompt_seen = true,
            _ => return None,
        }
    }
    Some(shape)
}

/// What a turn `exec` would have run with `--ignore-user-config` keeps out on the server, which reads
/// that file regardless: the MCP servers it declares (by name — `mcp_servers={}` merges rather than
/// empties), the plugins and apps that bring their own, and its `notify` program. The text-only
/// keys (`features.*`, instructions) already come in `shape.config`.
fn server_overrides(shape: &ExecShape, declared: &[String]) -> Vec<String> {
    if !shape.ignore_user_config {
        return Vec::new();
    }
    let mut out = vec!["features.plugins=false".to_string(), "features.apps=false".to_string(), "notify=[]".to_string()];
    for name in declared.iter().filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')) {
        out.push(format!("mcp_servers.{name}.enabled=false"));
    }
    out
}

/// One app-server item as the `codex exec --json` item it is. `None` for what `exec` does not print.
/// The reply as it is typed live. Codex says one `agentMessage` item per stretch of text — a note
/// before a command, another after it, the answer — and the saved reply joins them with a blank line
/// (`codex::parse_events`); typed live they ran into each other ("…plan.Encontré…"), and what was
/// shown while writing differed from what was kept. A message that follows another, or a tool, opens a
/// paragraph of its own.
#[derive(Default)]
struct LiveReply {
    /// Text has been typed this turn — a break before the very first would be a blank opening line.
    typed: bool,
    /// The item the last chunk belonged to.
    item: Option<String>,
    /// A tool ran since the last chunk.
    after_tool: bool,
}

impl LiveReply {
    fn tool_started(&mut self) {
        self.after_tool = true;
    }

    fn text(&mut self, item: Option<&str>, delta: &str) -> String {
        let new_item = item.is_some() && self.item.as_deref() != item;
        let breaks = self.typed && (new_item || self.after_tool);
        self.after_tool = false;
        if let Some(item) = item {
            self.item = Some(item.to_string());
        }
        if delta.trim().is_empty() && !breaks {
            return delta.to_string();
        }
        if !delta.trim().is_empty() {
            self.typed = true;
        }
        if breaks {
            format!("\n\n{}", delta.trim_start())
        } else {
            delta.to_string()
        }
    }
}

fn exec_item(item: &Value) -> Option<Value> {
    let id = item.get("id").cloned().unwrap_or(Value::Null);
    let status = |value: &Value| {
        match value.get("status").and_then(Value::as_str).unwrap_or("completed") {
            "inProgress" => "in_progress",
            "declined" => "failed",
            other => other,
        }
        .to_string()
    };
    Some(match item.get("type").and_then(Value::as_str)? {
        "agentMessage" => json!({"id": id, "type": "agent_message", "text": item.get("text").cloned().unwrap_or_default()}),
        "reasoning" => {
            let text = item.get("summary").and_then(Value::as_array).map(|parts| {
                parts.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")
            });
            json!({"id": id, "type": "reasoning", "text": text.unwrap_or_default()})
        }
        "commandExecution" => json!({
            "id": id,
            "type": "command_execution",
            "command": item.get("command").cloned().unwrap_or_default(),
            "aggregated_output": item.get("aggregatedOutput").cloned().unwrap_or(json!("")),
            "exit_code": item.get("exitCode").cloned().unwrap_or(Value::Null),
            "status": status(item),
        }),
        "fileChange" => {
            let changes: Vec<Value> = item
                .get("changes")
                .and_then(Value::as_array)
                .map(|changes| {
                    changes
                        .iter()
                        .map(|change| {
                            json!({
                                "path": change.get("path").cloned().unwrap_or_default(),
                                "kind": change.pointer("/kind/type").cloned().unwrap_or(json!("update")),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            json!({"id": id, "type": "file_change", "changes": changes, "status": status(item)})
        }
        "mcpToolCall" => json!({
            "id": id,
            "type": "mcp_tool_call",
            "server": item.get("server").cloned().unwrap_or_default(),
            "tool": item.get("tool").cloned().unwrap_or_default(),
            "arguments": item.get("arguments").cloned().unwrap_or(Value::Null),
            "status": status(item),
        }),
        "webSearch" => json!({"id": id, "type": "web_search", "query": item.get("query").cloned().unwrap_or_default()}),
        _ => return None,
    })
}

/// A turn's spending as `codex exec`'s `turn.completed` reports it: the sum of each request's own
/// (`tokenUsage.last`), which is what one turn cost — `total` is the thread's.
#[derive(Debug, Default, Clone, Copy, PartialEq)]
struct Spent {
    input: i64,
    cached: i64,
    cache_write: i64,
    output: i64,
    reasoning: i64,
    /// The prompt of the last request: what the model held when it answered — the context meter.
    last_input: i64,
}

impl Spent {
    fn add(&mut self, last: &Value) {
        let n = |key: &str| last.get(key).and_then(Value::as_i64).unwrap_or(0);
        self.input += n("inputTokens");
        self.cached += n("cachedInputTokens");
        self.cache_write += n("cacheWriteInputTokens");
        self.output += n("outputTokens");
        self.reasoning += n("reasoningOutputTokens");
        self.last_input = n("inputTokens");
    }

    fn line(&self) -> Value {
        json!({"type": "turn.completed", "usage": {
            "input_tokens": self.input,
            "cached_input_tokens": self.cached,
            "cache_write_input_tokens": self.cache_write,
            "output_tokens": self.output,
            "reasoning_output_tokens": self.reasoning,
        }})
    }
}

/// Approvals are answered no: the turn runs with `approval_policy = "never"`, so one arriving is
/// the server asking for something this run did not allow.
async fn answer_request(connection: &Connection, id: Value, method: &str) {
    let decline = json!({"decision": "decline"});
    let result = match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "execCommandApproval" | "applyPatchApproval" => Ok(decline),
        _ => Err((-32601, format!("CodeFlow does not answer {method}"))),
    };
    connection.respond(id, result).await;
}

pub(crate) async fn run(
    engine: &dyn AiEngine,
    binary: &str,
    inv: &AiInvocation<'_>,
    ctx: &Option<RunCtx>,
    cancel: &mut Option<tokio::sync::watch::Receiver<bool>>,
) -> Outcome {
    // The command `exec` would have run, and the reasoning level `spawn_once` would add to it.
    let exec = engine.build_command(binary, inv);
    let mut args: Vec<String> = exec.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    if let Some(level) = inv.effort.filter(|level| crate::ai::effort::valid(level)) {
        if engine.model_supports_effort(inv.model) {
            args.extend(engine.effort_args_for(level, inv.model));
        }
    }
    let Some(shape) = exec_shape(&args) else {
        return Outcome::Unavailable("a flag the app-server does not take".into());
    };
    let mut server_args = vec!["app-server".to_string()];
    for value in shape.config.iter().chain(server_overrides(&shape, &crate::codex::users_mcp_servers()).iter()) {
        server_args.push("-c".into());
        server_args.push(value.clone());
    }
    let team_cf = inv.cwd.map(crate::team::cf_env_for).unwrap_or_default();
    let mut cmd = crate::ai::acp_command(engine, binary, &server_args, &team_cf);
    for (name, value) in exec.as_std().get_envs() {
        match value {
            Some(value) => cmd.env(name, value),
            None => cmd.env_remove(name),
        };
    }
    if let Some(dir) = shape.cwd.as_deref().or(inv.cwd) {
        cmd.current_dir(dir);
    }
    crate::proc::hide_console(&mut cmd);
    let connection = match Connection::start(cmd) {
        Ok(connection) => connection,
        Err(error) => return Outcome::Unavailable(error),
    };
    if let (Some(ctx), Some(pid)) = (ctx, connection.pid()) {
        ai_runs::tag_process(pid, Some(&ctx.run_id));
    }
    let initialized = connection
        .request("initialize", {
            let mut hello = json!({"clientInfo": {"name": "CodeFlow", "version": env!("CODEFLOW_VERSION")}});
            // What stopping one background command takes (`thread/backgroundTerminals/terminate`).
            if inv.steer {
                hello["capabilities"] = json!({"experimentalApi": true});
            }
            hello
        }, Duration::from_secs(60))
        .await;
    if let Err(error) = initialized {
        let tail = connection.stderr_tail();
        connection.kill();
        return Outcome::Unavailable(if tail.is_empty() { error } else { format!("{error}: {tail}") });
    }
    let _ = connection.notify("initialized", json!({})).await;
    let result = turn(engine, &connection, inv, &shape, ctx, cancel).await;
    connection.kill();
    result
}

/// A command Codex runs, for as long as it runs.
struct Shell {
    command: String,
    /// Codex's own id for it (not the system's), which is what stops it.
    process: String,
    began: std::time::Instant,
}

/// Keeps `shells` — the commands running now — from one notification, whichever turn it is of, and
/// tells the end of the ones already left in the background.
fn follow_shell(method: &str, params: &Value, shells: &mut HashMap<String, Shell>, activity: &ai_runs::Activity, beside: &mut crate::beside::Beside<'_>, ended: &mut Vec<String>) {
    if method == "item/commandExecution/outputDelta" {
        if let (Some(id), Some(delta)) = (params["itemId"].as_str().filter(|id| shells.contains_key(*id)), params["delta"].as_str()) {
            activity.task_said(id, delta);
        }
        return;
    }
    let item = &params["item"];
    let (Some("commandExecution"), Some(id)) = (item["type"].as_str(), item["id"].as_str()) else { return };
    match method {
        "item/started" => {
            // The line itself, without the shell it is handed to, when Codex reads it as one.
            let line = item["commandActions"].as_array().filter(|parts| parts.len() == 1).and_then(|parts| parts[0]["command"].as_str());
            let command = line.or(item["command"].as_str()).unwrap_or_default().to_string();
            shells.insert(id.to_string(), Shell { command, process: item["processId"].as_str().unwrap_or_default().to_string(), began: std::time::Instant::now() });
        }
        "item/completed" => {
            let Some(shell) = shells.remove(id) else { return };
            let code = item["exitCode"].as_i64();
            if beside.is_open(id) && beside.ended(id, code == Some(0)) {
                let code = code.map(|code| code.to_string()).unwrap_or_else(|| "unknown".into());
                let output = activity.said_by(id);
                let tail: Vec<&str> = output.lines().rev().take(REPORT_LINES).collect();
                let tail = tail.into_iter().rev().collect::<Vec<_>>().join("\n");
                ended.push(format!("- `{}` — exit code {code}, after {} s. Last output:\n```\n{tail}\n```", shell.command, shell.began.elapsed().as_secs()));
            }
        }
        _ => {}
    }
}

const REPORT_LINES: usize = 40;

fn report_request(ended: &[String]) -> String {
    format!(
        "[CodeFlow: automatic notice, not written by the user] The commands you left running in the background have ended:\n{}\n\nReport the outcome to the user briefly, in the language of the conversation. Do not run them again or change files unless the user had already asked for it.",
        ended.join("\n")
    )
}

async fn start_turn(connection: &Connection, params: Value) -> Result<String, String> {
    let started = connection.request("turn/start", params, Duration::from_secs(120)).await?;
    started.pointer("/turn/id").and_then(Value::as_str).map(str::to_string).ok_or_else(|| "turn/start answered no turn id".to_string())
}

/// What the turn under way has said so far.
fn said(engine: &dyn AiEngine, stdout: &str) -> String {
    engine.interpret(true, "turn", stdout, "").map(|run| run.text).unwrap_or_default()
}

fn blank(thread: &str, model: &Option<String>) -> AiRun {
    AiRun { text: String::new(), session_id: Some(thread.to_string()), model: model.clone(), usage: None, context_tokens: None, compaction: None }
}

/// Adds one more turn of the run to what it spent.
fn fold(before: &mut Option<AiRun>, run: AiRun) {
    match before {
        Some(before) => {
            if let Some(usage) = &run.usage {
                before.usage.get_or_insert_with(Default::default).add(usage);
            }
        }
        None => *before = Some(run),
    }
}

async fn turn(
    engine: &dyn AiEngine,
    connection: &Connection,
    inv: &AiInvocation<'_>,
    shape: &ExecShape,
    ctx: &Option<RunCtx>,
    cancel: &mut Option<tokio::sync::watch::Receiver<bool>>,
) -> Outcome {
    let cwd = shape.cwd.as_deref().or(inv.cwd);
    let mut thread_params = json!({"approvalPolicy": "never"});
    if let Some(cwd) = cwd {
        thread_params["cwd"] = json!(cwd);
    }
    if let Some(model) = shape.model.as_deref().filter(|m| !m.trim().is_empty()) {
        thread_params["model"] = json!(model);
    }
    if let Some(sandbox) = &shape.sandbox {
        thread_params["sandbox"] = json!(sandbox);
    }
    if shape.ephemeral {
        thread_params["ephemeral"] = json!(true);
    }
    // The conversation's thread when there is one — and a fresh one when it is gone, as a turn on
    // `exec` would fail to resume it: the chat goes on, without the history it cannot get back.
    let opened = match inv.resume_session_id {
        Some(id) => {
            let mut params = thread_params.clone();
            params["threadId"] = json!(id);
            match connection.request("thread/resume", params, Duration::from_secs(120)).await {
                Ok(opened) => Ok(opened),
                Err(_) => connection.request("thread/start", thread_params, Duration::from_secs(120)).await,
            }
        }
        None => connection.request("thread/start", thread_params, Duration::from_secs(120)).await,
    };
    let opened = match opened {
        Ok(opened) => opened,
        Err(error) => return Outcome::Unavailable(error),
    };
    let Some(thread) = opened.pointer("/thread/id").and_then(Value::as_str).map(str::to_string) else {
        return Outcome::Unavailable("thread/start answered no thread id".into());
    };
    if let Some(ctx) = ctx {
        ai_runs::remember_engine_session(ctx, thread.clone());
    }
    let model = opened.get("model").and_then(Value::as_str).map(str::to_string);

    let mut events = connection.events().await;
    while events.try_recv().is_ok() {}

    let mut input = vec![json!({"type": "text", "text": engine.stdin_payload(inv)})];
    for image in inv.attachments.iter().filter(|a| a.is_image) {
        input.push(json!({"type": "localImage", "path": image.path}));
    }
    let mut turn_params = json!({"threadId": thread, "input": input});
    // More working copies a turn that writes may write in, as `--add-dir` did for `exec`.
    if shape.sandbox.as_deref() == Some("workspace-write") && !shape.add_dirs.is_empty() {
        let mut roots: Vec<String> = cwd.map(str::to_string).into_iter().collect();
        roots.extend(shape.add_dirs.iter().cloned());
        turn_params["sandboxPolicy"] = json!({"type": "workspaceWrite", "writableRoots": roots});
    }
    let started = match connection.request("turn/start", turn_params, Duration::from_secs(120)).await {
        Ok(started) => started,
        Err(error) => return Outcome::Ran(Err(format!("codex exited with an error (turn/start): {error}"))),
    };
    let Some(mut turn_id) = started.pointer("/turn/id").and_then(Value::as_str).map(str::to_string) else {
        return Outcome::Ran(Err("codex exited with an error (turn/start): no turn id".into()));
    };

    let mut steering = if inv.steer { crate::steer::open_for(ctx, engine) } else { None };
    let mut listening = steering.is_some();
    let mut stops = steering.as_mut().map(|inbox| inbox.take_stops());

    let emit = |line: &Value, stdout: &mut String| {
        let text = line.to_string();
        if let Some(ctx) = ctx {
            ai_runs::emit_line(ctx, "stdout", &text);
        }
        stdout.push_str(&text);
        stdout.push('\n');
    };
    let mut live = LiveReply::default();
    let mut stdout = String::new();
    emit(&json!({"type": "thread.started", "thread_id": thread}), &mut stdout);
    emit(&json!({"type": "turn.started"}), &mut stdout);

    let activity = ai_runs::Activity::new();
    let idle_limit = crate::ai::idle_limit_for(engine);
    let mut spent = Spent::default();
    let mut failure: Option<String> = None;
    let mut interrupted_at: Option<std::time::Instant> = None;
    // «Pausar antes de agotar la sesión» (`crate::session_guard`): a heavy model's turn reads its
    // account's session on this same connection while it runs, so the pause lands at the threshold
    // rather than on the app's next poll. Codex may also push the figure itself
    // (`account/rateLimits/updated`, handled below); the read is what does not depend on that.
    let guard_account = crate::session_guard::is_heavy("codex", inv.model)
        .then(|| engine.account().map(|env| env.key()).unwrap_or_else(|| "codex".to_string()));
    let mut limits_tick = tokio::time::interval(Duration::from_secs(20));
    limits_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // What a chat's turn leaves running (measured on 0.179.0, 2026-12-22): the turn completes, the
    // command goes on for as long as this server lives, and nobody tells the model when it ends. So
    // the server is kept, the chat goes on beside it (`crate::beside`), and once the last command
    // has ended Codex is asked to report — a short turn of its own.
    let mut beside = steering.is_some().then(|| crate::beside::Beside::new(ctx, inv.stream_deltas.as_ref(), &activity));
    let _watch = steering.is_some().then(|| ai_runs::watch_background(&activity, ctx.clone()));
    let mut shells: HashMap<String, Shell> = HashMap::new();
    let mut ended: Vec<String> = Vec::new();
    // `None` while it only waits for them.
    let mut active = true;
    let mut before: Option<AiRun> = None;
    let status = loop {
        if !active && !beside.as_ref().is_some_and(|beside| beside.open()) {
            if ended.is_empty() {
                break "completed".to_string();
            }
            let ask = json!({"threadId": thread, "input": [{"type": "text", "text": report_request(&std::mem::take(&mut ended))}]});
            match start_turn(connection, ask).await {
                Ok(id) => turn_id = id,
                Err(error) => {
                    failure = Some(error);
                    break "failed".to_string();
                }
            }
            active = true;
            stdout.clear();
            live = LiveReply::default();
            if let Some(beside) = &mut beside {
                beside.next(false);
            }
        }
        let grace = async {
            match interrupted_at {
                Some(at) => tokio::time::sleep(Duration::from_secs(10).saturating_sub(at.elapsed())).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            event = events.recv() => {
                let Some(event) = event else { break "closed".to_string() };
                // While it only waits, the account's own notices are not the commands giving news.
                let news = active || matches!(&event, Incoming::Notification { method, .. } if method.starts_with("item/"));
                if news {
                    activity.touch();
                }
                match event {
                    Incoming::Notification { method, params } => {
                        // A command's own news come under the turn that started it, long after it.
                        if let Some(beside) = &mut beside {
                            follow_shell(&method, &params, &mut shells, &activity, beside, &mut ended);
                        }
                        if !active {
                            continue;
                        }
                        if params.get("turnId").and_then(Value::as_str).is_some_and(|id| id != turn_id) {
                            continue;
                        }
                        match method.as_str() {
                            "item/started" | "item/completed" => {
                                let Some(item) = params.get("item") else { continue };
                                if let Some(exec) = exec_item(item) {
                                    let kind = if method == "item/started" { "item.started" } else { "item.completed" };
                                    if kind == "item.started" && exec["type"] != "agent_message" {
                                        live.tool_started();
                                    }
                                    // `exec` prints a message once, whole.
                                    if !(kind == "item.started" && exec["type"] == "agent_message") {
                                        emit(&json!({"type": kind, "item": exec}), &mut stdout);
                                    }
                                }
                            }
                            "item/agentMessage/delta" => {
                                if let (Some(ctx), Some(sink), Some(delta)) = (ctx, inv.stream_deltas.as_ref(), params.get("delta").and_then(Value::as_str)) {
                                    let text = live.text(params.get("itemId").and_then(Value::as_str), delta);
                                    ai_runs::emit_delta(ctx, &sink.conversation_id, &sink.message_id, "text", &text);
                                }
                            }
                            "account/rateLimits/updated" => {
                                if let (Some(account), Some((used, resets))) = (&guard_account, crate::session_guard::codex_session(&params)) {
                                    crate::session_guard::report(account, used, resets);
                                }
                            }
                            "thread/tokenUsage/updated" => {
                                if let Some(last) = params.pointer("/tokenUsage/last") {
                                    spent.add(last);
                                }
                            }
                            "error" => {
                                if params.get("willRetry").and_then(Value::as_bool) != Some(true) {
                                    failure = params.pointer("/error/message").and_then(Value::as_str).map(str::to_string);
                                }
                            }
                            "turn/completed" => {
                                if params.pointer("/turn/id").and_then(Value::as_str).is_some_and(|id| id != turn_id) {
                                    continue;
                                }
                                if let Some(message) = params.pointer("/turn/error/message").and_then(Value::as_str) {
                                    failure = Some(message.to_string());
                                }
                                let status = params.pointer("/turn/status").and_then(Value::as_str).unwrap_or("completed").to_string();
                                let Some(beside) = beside.as_mut().filter(|_| status == "completed" && interrupted_at.is_none()) else { break status };
                                for (id, shell) in &shells {
                                    beside.started(id, &shell.command, shell.began);
                                }
                                if !beside.any() || (!beside.open() && ended.is_empty()) {
                                    break status;
                                }
                                // Answered, with work still out — or ended and not reported yet.
                                emit(&spent.line(), &mut stdout);
                                let Ok(run) = engine.interpret(true, "turn completed", &stdout, "") else { break status };
                                beside.answer(&run.text);
                                fold(&mut before, run);
                                spent = Spent { last_input: spent.last_input, ..Spent::default() };
                                stdout.clear();
                                active = false;
                            }
                            _ => {}
                        }
                    }
                    Incoming::Request { id, method, .. } => {
                        answer_request(connection, id, &method).await;
                        activity.touch();
                    }
                }
            }
            steer = async { steering.as_mut().expect("guarded by the precondition").rx.recv().await }, if listening && interrupted_at.is_none() => {
                let Some(steer) = steer else {
                    listening = false;
                    continue;
                };
                let Some(inbox) = steering.as_ref() else { continue };
                if !inbox.claim(&steer) {
                    continue;
                }
                if !active {
                    let ask = json!({"threadId": thread, "input": [{"type": "text", "text": steer.for_engine()}]});
                    if let Ok(id) = start_turn(connection, ask).await {
                        turn_id = id;
                        active = true;
                        activity.touch();
                        stdout.clear();
                        live = LiveReply::default();
                        if let Some(beside) = &mut beside {
                            beside.next(true);
                        }
                        inbox.absorbed(steer);
                    }
                    continue;
                }
                let steered = connection
                    .request(
                        "turn/steer",
                        json!({
                            "threadId": thread,
                            "expectedTurnId": turn_id,
                            "clientUserMessageId": steer.id,
                            "input": [{"type": "text", "text": steer.for_engine()}],
                        }),
                        Duration::from_secs(30),
                    )
                    .await;
                // Taken, or refused because the turn just ended — then it is still in the queue.
                if steered.is_ok() {
                    // Read in the middle of a later answer: told where it was read.
                    if let Some(beside) = beside.as_mut().filter(|beside| beside.answered()) {
                        if let Ok(run) = engine.interpret(true, "turn", &stdout, "") {
                            beside.answer(&run.text);
                        }
                        beside.next(true);
                        stdout.clear();
                        live = LiveReply::default();
                    }
                    inbox.absorbed(steer);
                }
            }
            stop = async { stops.as_mut().expect("guarded by the precondition").recv().await }, if stops.is_some() && interrupted_at.is_none() => {
                let Some(id) = stop else {
                    stops = None;
                    continue;
                };
                if let (Some(shell), Some(beside)) = (shells.get(&id), &mut beside) {
                    beside.asked_to_stop(&id);
                    let _ = connection.request("thread/backgroundTerminals/terminate", json!({"threadId": thread, "processId": shell.process}), Duration::from_secs(10)).await;
                }
            }
            _ = limits_tick.tick(), if guard_account.is_some() && interrupted_at.is_none() => {
                if let Ok(answer) = connection.request("account/rateLimits/read", json!({}), Duration::from_secs(5)).await {
                    if let (Some(account), Some((used, resets))) = (&guard_account, crate::session_guard::codex_session(&answer)) {
                        crate::session_guard::report(account, used, resets);
                    }
                }
            }
            _ = ai_runs::cancelled(cancel), if interrupted_at.is_none() => {
                if !active {
                    connection.kill();
                    let text = beside.as_ref().map(|beside| beside.stopped("")).unwrap_or_default();
                    return Outcome::Ran(Ok(AiRun { text, ..before.unwrap_or_else(|| blank(&thread, &model)) }));
                }
                interrupted_at = Some(std::time::Instant::now());
                let _ = connection.request("turn/interrupt", json!({"threadId": thread, "turnId": turn_id}), Duration::from_secs(10)).await;
            }
            _ = grace => {
                connection.kill();
                if let Some(beside) = beside.as_ref().filter(|beside| beside.answered()) {
                    let text = beside.stopped(&said(engine, &stdout));
                    return Outcome::Ran(Ok(AiRun { text, ..before.unwrap_or_else(|| blank(&thread, &model)) }));
                }
                return Outcome::Ran(Err(ai_runs::CANCELLED_MARKER.to_string()));
            }
            limit = ai_runs::gone_quiet(&activity, idle_limit), if interrupted_at.is_none() => {
                connection.kill();
                if let Some(beside) = beside.as_ref().filter(|beside| beside.answered()) {
                    let text = beside.went_quiet(&said(engine, &stdout), limit);
                    return Outcome::Ran(Ok(AiRun { text, ..before.unwrap_or_else(|| blank(&thread, &model)) }));
                }
                return Outcome::Ran(Err(ai_runs::idle_error(engine.label(), limit)));
            }
        }
    };
    drop(steering);
    if let Some(mut beside) = beside.filter(|beside| beside.answered()) {
        let unfinished = if active { said(engine, &stdout) } else { String::new() };
        let text = if interrupted_at.is_some() {
            beside.stopped(&unfinished)
        } else if status != "completed" {
            beside.failed(&unfinished, failure.as_deref().unwrap_or("Codex se cerró antes de terminar."))
        } else {
            if active {
                emit(&spent.line(), &mut stdout);
                beside.answer(&unfinished);
            }
            beside.reply()
        };
        if active {
            if let Ok(run) = engine.interpret(true, "turn", &stdout, "") {
                fold(&mut before, run);
            }
        }
        let mut run = AiRun { text, ..before.unwrap_or_else(|| blank(&thread, &model)) };
        run.session_id = Some(thread);
        run.model = run.model.or(model);
        run.context_tokens = (spent.last_input > 0).then_some(spent.last_input);
        return Outcome::Ran(Ok(run));
    }
    if interrupted_at.is_some() {
        return Outcome::Ran(Err(ai_runs::CANCELLED_MARKER.to_string()));
    }
    let success = status == "completed";
    if let (false, Some(message)) = (success, failure.as_deref()) {
        emit(&json!({"type": "turn.failed", "error": {"message": message}}), &mut stdout);
    } else {
        emit(&spent.line(), &mut stdout);
    }
    // What `exec`'s banner says, which is where its reader looks for the session and the model.
    let stderr = format!("session id: {thread}\n{}", model.as_deref().map(|m| format!("model: {m}\n")).unwrap_or_default());
    let outcome = engine.interpret(success, &format!("turn {status}"), &stdout, &stderr).map(|mut run| {
        run.context_tokens = (spent.last_input > 0).then_some(spent.last_input);
        run
    });
    Outcome::Ran(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The notifications Codex 0.179.0 sent around a command it left running (2026-12-22), trimmed.
    #[test]
    fn a_command_is_followed_past_its_turn() {
        let activity = ai_runs::Activity::new();
        let mut beside = crate::beside::Beside::new(&None, None, &activity);
        let (mut shells, mut ended) = (HashMap::new(), Vec::new());
        let item = |more: Value| {
            let mut item = json!({"type": "commandExecution", "id": "e1", "command": "/bin/zsh -lc 'bash run.sh'", "processId": "37774", "commandActions": [{"type": "unknown", "command": "bash run.sh"}]});
            item.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            json!({"turnId": "t1", "item": item})
        };
        follow_shell("item/started", &item(json!({"status": "inProgress"})), &mut shells, &activity, &mut beside, &mut ended);
        assert_eq!((shells["e1"].command.as_str(), shells["e1"].process.as_str()), ("bash run.sh", "37774"));
        beside.started("e1", &shells["e1"].command, shells["e1"].began);
        beside.answer("lanzado");
        follow_shell("item/commandExecution/outputDelta", &json!({"itemId": "e1", "delta": "tick 1\n"}), &mut shells, &activity, &mut beside, &mut ended);
        follow_shell("item/completed", &item(json!({"status": "failed", "exitCode": 3})), &mut shells, &activity, &mut beside, &mut ended);
        assert!(shells.is_empty() && !beside.open() && beside.reply().contains("cf:task failed"));
        let request = report_request(&ended);
        assert!(request.contains("`bash run.sh` — exit code 3") && request.contains("tick 1"), "{request}");
    }

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|a| a.to_string()).collect()
    }

    #[test]
    fn live_messages_are_set_apart_like_the_saved_reply() {
        let mut live = LiveReply::default();
        assert_eq!(live.text(Some("m1"), "Voy a "), "Voy a ", "no blank opening line");
        assert_eq!(live.text(Some("m1"), "mirar."), "mirar.", "one message is one run of text");
        assert_eq!(live.text(Some("m2"), "Encontré 20"), "\n\nEncontré 20", "the next message is a paragraph");
        live.tool_started();
        assert_eq!(live.text(Some("m2"), " más"), "\n\n más".replace("\n\n ", "\n\n"), "text after a tool is a paragraph even in the same item");
        assert_eq!(live.text(None, "x"), "x");
    }

    #[test]
    fn reads_what_exec_would_have_been_told() {
        let args = strings(&[
            "exec", "resume", "th_1", "Follow the instructions", "--model", "gpt-6.2", "--sandbox", "workspace-write", "-c",
            "approval_policy=\"never\"", "-c", "mcp_servers.cf_map.command=\"x\"", "--json", "--add-dir", "/b", "--cd", "/a",
            "--skip-git-repo-check", "-c", "model_reasoning_effort=\"high\"",
        ]);
        let shape = exec_shape(&args).unwrap();
        assert_eq!(shape.model.as_deref(), Some("gpt-6.2"));
        assert_eq!(shape.sandbox.as_deref(), Some("workspace-write"));
        assert_eq!(shape.cwd.as_deref(), Some("/a"));
        assert_eq!(shape.add_dirs, vec!["/b"]);
        assert_eq!(shape.config, vec!["approval_policy=\"never\"", "mcp_servers.cf_map.command=\"x\"", "model_reasoning_effort=\"high\""]);
    }

    #[test]
    fn a_text_only_turn_keeps_the_users_config_out_by_name() {
        let shape = exec_shape(&strings(&["exec", "p", "--ignore-user-config", "--ephemeral", "--sandbox", "read-only", "--json"])).unwrap();
        assert!(shape.ephemeral && shape.ignore_user_config);
        let over = server_overrides(&shape, &["github".into(), "bad name".into()]);
        assert!(over.contains(&"mcp_servers.github.enabled=false".to_string()), "{over:?}");
        assert!(over.contains(&"notify=[]".to_string()) && over.contains(&"features.plugins=false".to_string()));
        assert!(!over.iter().any(|o| o.contains("bad name")));
        let plain = exec_shape(&strings(&["exec", "p"])).unwrap();
        assert!(server_overrides(&plain, &["github".into()]).is_empty());
    }

    #[test]
    fn a_flag_it_does_not_know_keeps_the_turn_on_exec() {
        assert!(exec_shape(&strings(&["exec", "p", "--output-schema", "/s.json"])).is_none());
        assert!(exec_shape(&strings(&["exec", "p", "-i", "/img.png"])).is_none());
        assert!(exec_shape(&strings(&["review", "p"])).is_none());
    }

    /// Items as 0.172.0's app-server sends them (2026-12-01), read back by `codex exec`'s reader.
    #[test]
    fn items_come_back_as_exec_prints_them() {
        let cmd = exec_item(&json!({"type": "commandExecution", "id": "i1", "command": "ls", "aggregatedOutput": "a\n", "exitCode": 0, "status": "completed"})).unwrap();
        assert_eq!(cmd, json!({"id": "i1", "type": "command_execution", "command": "ls", "aggregated_output": "a\n", "exit_code": 0, "status": "completed"}));
        let file = exec_item(&json!({"type": "fileChange", "id": "i2", "changes": [{"path": "b.txt", "kind": {"type": "add"}, "diff": ""}], "status": "inProgress"})).unwrap();
        assert_eq!(file["changes"][0], json!({"path": "b.txt", "kind": "add"}));
        assert_eq!(file["status"], "in_progress");
        assert!(exec_item(&json!({"type": "userMessage", "id": "u"})).is_none());

        let mut spent = Spent::default();
        spent.add(&json!({"inputTokens": 100, "cachedInputTokens": 80, "outputTokens": 5, "reasoningOutputTokens": 1, "totalTokens": 105}));
        spent.add(&json!({"inputTokens": 120, "cachedInputTokens": 100, "outputTokens": 7, "reasoningOutputTokens": 0, "totalTokens": 127}));
        let message = exec_item(&json!({"type": "agentMessage", "id": "m", "text": "done"})).unwrap();
        let stdout = [
            json!({"type": "thread.started", "thread_id": "th_9"}).to_string(),
            json!({"type": "item.completed", "item": message}).to_string(),
            spent.line().to_string(),
        ]
        .join("\n");
        let run = crate::codex::CodexEngine.interpret(true, "turn completed", &stdout, "session id: th_9\nmodel: gpt-6.2\n").unwrap();
        assert_eq!(run.text, "done");
        assert_eq!(run.session_id.as_deref(), Some("th_9"));
        assert_eq!(run.model.as_deref(), Some("gpt-6.2"));
        let usage = run.usage.unwrap();
        assert_eq!((usage.input_tokens, usage.cache_read_tokens, usage.output_tokens), (40, 180, 12));
        assert_eq!(spent.last_input, 120);
    }

    /// A real turn and its resumption on the installed CLI: `cargo test --lib codex_server_live -- --ignored --nocapture`
    /// with `CODEFLOW_CODEX_LIVE_DIR` set to a scratch Git folder.
    #[tokio::test]
    #[ignore]
    async fn codex_server_live() {
        let Ok(dir) = std::env::var("CODEFLOW_CODEX_LIVE_DIR") else { return };
        let engine = crate::codex::CodexEngine;
        let mut inv = AiInvocation::new("Run `ls` in the working folder, then reply with the word MANGO and nothing else.", "");
        inv.cwd = Some(&dir);
        inv.auto_approve_edits = true;
        inv.task = crate::ai::task::CHAT;
        let mut cancel = None;
        let Outcome::Ran(first) = run(&engine, "codex", &inv, &None, &mut cancel).await else { panic!("app-server unavailable") };
        let first = first.unwrap();
        eprintln!("first: {:?} session {:?} usage {:?} ctx {:?}", first.text, first.session_id, first.usage, first.context_tokens);
        assert!(first.text.contains("MANGO"));
        let session = first.session_id.clone().expect("a thread id");
        let mut again = AiInvocation::new("What single word did you reply with last time? Reply with just that word.", "");
        again.cwd = Some(&dir);
        again.resume_session_id = Some(&session);
        again.task = crate::ai::task::CHAT;
        let Outcome::Ran(second) = run(&engine, "codex", &again, &None, &mut cancel).await else { panic!("app-server unavailable") };
        let second = second.unwrap();
        eprintln!("second: {:?} session {:?}", second.text, second.session_id);
        assert!(second.text.to_uppercase().contains("MANGO"), "the thread was resumed");
    }
}
