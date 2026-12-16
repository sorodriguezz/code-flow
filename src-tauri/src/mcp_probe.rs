//! «Probar» for a declared MCP server: start it (or reach it) the way a CLI would, do the
//! handshake, list its tools, and say how it went — before a chat finds out the hard way.
//!
//! The app hands servers to Claude Code, Codex and Grok and never talks to them itself, so a typo
//! in a command, a missing token or a server that needs a sign-in used to surface as a tool that
//! silently isn't there in the middle of a conversation. This is the smallest client that answers
//! "does it work": `initialize`, `notifications/initialized`, `tools/list` (all pages), then it lets
//! go — the process is stopped with its whole tree, an HTTP session is deleted.
//!
//! Three transports, as the registry declares them: **stdio** (newline-delimited JSON-RPC on the
//! child's stdin and stdout), **http** (Streamable HTTP: a POST per message, answered as JSON or as
//! an SSE stream) and **sse** (the 2024-11-05 transport: a GET stream that names the endpoint to
//! POST to, answers arriving on the stream).
//!
//! What it cannot do is sign in: a server behind OAuth answers 401, and that is reported as what it
//! is — the CLIs run that sign-in themselves the first time they start the server.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use crate::mcp_registry::LiveServer;

/// The revision asked for. Servers answer with the one they speak, which is what is reported.
const PROTOCOL: &str = "2025-06-18";
/// How long the handshake may take. Generous because a first `npx -y` downloads the package.
const START_LIMIT: Duration = Duration::from_secs(60);
/// How long listing the tools may take, once the server answered the handshake.
const LIST_LIMIT: Duration = Duration::from_secs(20);
/// Pages of `tools/list` followed before giving up on a cursor that never ends.
const MAX_PAGES: usize = 20;
/// Lines of the server's stderr kept to show when it fails.
const LOG_KEPT: usize = 30;

/// What a probe found.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpProbe {
    pub ok: bool,
    /// Where it failed: `start` (the process or the URL), `auth` (401/403), `initialize`, `tools`,
    /// `timeout`. Empty when it worked.
    pub stage: String,
    pub error: String,
    pub server_name: String,
    pub server_version: String,
    /// The protocol revision the server answered with.
    pub protocol: String,
    /// The transport that answered: the one asked for, or `sse` when a server declared as HTTP
    /// turned out to speak the 2024-11-05 transport.
    pub transport: String,
    pub tools: Vec<ProbeTool>,
    pub elapsed_ms: u64,
    /// The last lines the server wrote to stderr (stdio only), secrets masked.
    pub log: Vec<String>,
    /// Lines on stdout that were not JSON-RPC. Some clients drop the connection over them.
    pub stdout_noise: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProbeTool {
    pub name: String,
    pub description: String,
    /// What it takes, from its `inputSchema` — the required ones first — so a direct call
    /// (`/mcp server tool key=value`) can be written without reading the server's docs.
    pub params: Vec<ToolParam>,
    /// What the server says the tool does (`annotations`): `read` (readOnlyHint), `destructive`
    /// (destructiveHint) or `write` — a tool that says nothing is taken as one that changes things.
    pub risk: String,
}

/// One argument of a tool.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolParam {
    pub name: String,
    /// The JSON type it declares (`string`, `number`, `boolean`, `array`, `object`), or empty.
    pub kind: String,
    pub required: bool,
    pub description: String,
    /// The values it accepts, when its schema lists them (`enum`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}

/// A tool to run once the handshake is done — a direct call instead of a listing.
#[derive(Debug, Clone)]
pub struct ToolCall {
    pub tool: String,
    pub arguments: Value,
}

/// What a direct call returned.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpCallResult {
    /// The call reached the tool and it answered — even when it answered with an error of its own.
    pub ok: bool,
    /// The tool said it failed (`isError`), or the call never got to it (then `stage` says where).
    pub is_error: bool,
    pub stage: String,
    pub error: String,
    /// What it answered, as text: its text blocks, resources and structured content in order.
    pub text: String,
    pub elapsed_ms: u64,
}

/// A failure, and the stage it happened in.
#[derive(Debug)]
struct Failed {
    stage: &'static str,
    error: String,
}

fn fail(stage: &'static str, error: impl Into<String>) -> Failed {
    Failed { stage, error: error.into() }
}

/// What the handshake and the listing returned — or, for a direct call, the call's result.
#[derive(Default)]
struct Found {
    info: Value,
    tools: Vec<ProbeTool>,
    called: Option<Value>,
}

/// How long a tool may take to answer a direct call.
const CALL_LIMIT: Duration = Duration::from_secs(120);

/// Starts or reaches `server` and has the conversation: a listing, or `call`.
async fn reach<'a>(server: &'a LiveServer, call: Option<&ToolCall>, log: Arc<Mutex<VecDeque<String>>>, noise: &mut usize) -> (Result<Found, Failed>, &'a str) {
    let mut transport = server.transport.as_str();
    let outcome = match server.transport.as_str() {
        "stdio" => stdio(server, call, log, noise).await,
        "http" => match streamable(server, call).await {
            // A server of the older transport refuses the POST (404/405, or a 400 for a missing
            // session) or answers it with something that is not JSON-RPC: try it the old way
            // before calling it broken.
            Err(failed) if failed.stage == "start" || failed.error.starts_with("the answer is not JSON") => {
                match legacy_sse(server, call).await {
                    Ok(found) => {
                        transport = "sse";
                        Ok(found)
                    }
                    Err(_) => Err(failed),
                }
            }
            other => other,
        },
        "sse" => legacy_sse(server, call).await,
        other => Err(fail("start", format!("unknown transport: {other}"))),
    };
    (outcome, transport)
}

/// Runs one tool of `server` with `arguments` and returns what it answered — `/mcp server tool …`
/// in a chat, without a model in between. Never longer than [`START_LIMIT`] + [`CALL_LIMIT`].
pub async fn call_tool(server: &LiveServer, tool: &str, arguments: Value) -> McpCallResult {
    let started = Instant::now();
    let log: Arc<Mutex<VecDeque<String>>> = Arc::default();
    let mut noise = 0usize;
    let call = ToolCall { tool: tool.to_string(), arguments };
    let (outcome, _) = reach(server, Some(&call), log.clone(), &mut noise).await;
    let secrets: Vec<&str> = server.env.iter().chain(server.headers.iter()).map(|(_, v)| v.as_str()).collect();
    let mask = |text: &str| mask_secrets(text, &secrets);
    let mut report = McpCallResult { elapsed_ms: started.elapsed().as_millis() as u64, ..Default::default() };
    match outcome.and_then(|found| found.called.ok_or_else(|| fail("tools", "the server offers no tools"))) {
        Ok(result) => {
            report.ok = true;
            report.is_error = result.get("isError").and_then(Value::as_bool).unwrap_or(false);
            report.text = mask(&result_text(&result));
        }
        Err(failed) => {
            report.is_error = true;
            report.stage = failed.stage.to_string();
            let tail: Vec<String> = log.lock().map(|lines| lines.iter().rev().take(5).rev().cloned().collect()).unwrap_or_default();
            report.error = mask(&if tail.is_empty() { failed.error } else { format!("{}\n{}", failed.error, tail.join("\n")) });
        }
    }
    report
}

/// A `tools/call` result as text: text blocks as they are, a resource by its text or its URI, an
/// image or audio named, and the structured content (pretty JSON) when nothing else said anything.
fn result_text(result: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    for block in result.get("content").and_then(Value::as_array).into_iter().flatten() {
        match block.get("type").and_then(Value::as_str).unwrap_or_default() {
            "text" => parts.push(text(block, &["text"])),
            "resource" => {
                let body = text(block, &["resource", "text"]);
                parts.push(if body.is_empty() { format!("[resource {}]", text(block, &["resource", "uri"])) } else { body });
            }
            "resource_link" => parts.push(format!("[{}]({})", text(block, &["name"]), text(block, &["uri"]))),
            "image" => parts.push(format!("[image {}]", text(block, &["mimeType"]))),
            "audio" => parts.push(format!("[audio {}]", text(block, &["mimeType"]))),
            other => parts.push(format!("[{other}]")),
        }
    }
    if parts.iter().all(|p| p.trim().is_empty()) {
        if let Some(structured) = result.get("structuredContent") {
            return serde_json::to_string_pretty(structured).unwrap_or_default();
        }
    }
    parts.join("\n\n")
}

/// Probes `server`, never longer than [`START_LIMIT`] + [`LIST_LIMIT`].
pub async fn probe(server: &LiveServer) -> McpProbe {
    let started = Instant::now();
    let log: Arc<Mutex<VecDeque<String>>> = Arc::default();
    let mut noise = 0usize;
    let (outcome, transport) = reach(server, None, log.clone(), &mut noise).await;
    let secrets: Vec<&str> = server.env.iter().chain(server.headers.iter()).map(|(_, v)| v.as_str()).collect();
    let mask = |text: &str| mask_secrets(text, &secrets);
    let mut report = McpProbe {
        elapsed_ms: started.elapsed().as_millis() as u64,
        log: log.lock().map(|lines| lines.iter().map(|l| mask(l)).collect()).unwrap_or_default(),
        stdout_noise: noise,
        transport: transport.to_string(),
        ..Default::default()
    };
    match outcome {
        Ok(found) => {
            report.ok = true;
            report.server_name = text(&found.info, &["serverInfo", "name"]);
            report.server_version = text(&found.info, &["serverInfo", "version"]);
            report.protocol = text(&found.info, &["protocolVersion"]);
            report.tools = found.tools;
        }
        Err(failed) => {
            report.stage = failed.stage.to_string();
            report.error = mask(&failed.error);
        }
    }
    report
}

fn text(value: &Value, path: &[&str]) -> String {
    path.iter().fold(value, |at, key| &at[*key]).as_str().unwrap_or_default().to_string()
}

/// `text` with every secret value replaced by `•••` — what the server printed may echo its token.
fn mask_secrets(text: &str, secrets: &[&str]) -> String {
    secrets
        .iter()
        .filter(|secret| secret.len() >= 4)
        .fold(text.to_string(), |acc, secret| acc.replace(secret, "•••"))
}

fn request(id: i64, method: &str, params: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params})
}

fn initialize() -> Value {
    request(
        1,
        "initialize",
        json!({
            "protocolVersion": PROTOCOL,
            "capabilities": {},
            "clientInfo": {"name": "codeflow-probe", "version": env!("CARGO_PKG_VERSION")}
        }),
    )
}

fn initialized() -> Value {
    json!({"jsonrpc": "2.0", "method": "notifications/initialized"})
}

fn list_tools(id: i64, cursor: Option<&str>) -> Value {
    request(id, "tools/list", cursor.map(|c| json!({"cursor": c})).unwrap_or_else(|| json!({})))
}

/// The `result` of a JSON-RPC answer, or its error as a failure of `stage`.
fn result_of(answer: Value, stage: &'static str) -> Result<Value, Failed> {
    if let Some(error) = answer.get("error") {
        let message = error.get("message").and_then(Value::as_str).unwrap_or("error");
        let code = error.get("code").and_then(Value::as_i64).map(|c| format!(" ({c})")).unwrap_or_default();
        return Err(fail(stage, format!("{message}{code}")));
    }
    Ok(answer.get("result").cloned().unwrap_or(Value::Null))
}

/// The tools of one `tools/list` page, and the cursor of the next.
fn page_of(result: &Value) -> (Vec<ProbeTool>, Option<String>) {
    let tools = result
        .get("tools")
        .and_then(Value::as_array)
        .map(|tools| {
            tools
                .iter()
                .filter_map(|tool| {
                    Some(ProbeTool {
                        name: tool.get("name")?.as_str()?.to_string(),
                        description: tool
                            .get("description")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .lines()
                            .next()
                            .unwrap_or_default()
                            .chars()
                            .take(200)
                            .collect(),
                        params: params_of(tool.get("inputSchema")),
                        risk: risk_of(tool.get("annotations")).to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let next = result.get("nextCursor").and_then(Value::as_str).filter(|c| !c.is_empty()).map(str::to_string);
    (tools, next)
}

/// A tool's arguments from its JSON Schema: the required ones first, each with its type and the
/// first line of its description.
fn params_of(schema: Option<&Value>) -> Vec<ToolParam> {
    let Some(schema) = schema else { return Vec::new() };
    let required: Vec<&str> = schema.get("required").and_then(Value::as_array).map(|r| r.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let mut params: Vec<ToolParam> = schema
        .get("properties")
        .and_then(Value::as_object)
        .map(|props| {
            props
                .iter()
                .map(|(name, prop)| ToolParam {
                    name: name.clone(),
                    kind: prop.get("type").and_then(Value::as_str).unwrap_or_default().to_string(),
                    required: required.contains(&name.as_str()),
                    description: prop.get("description").and_then(Value::as_str).unwrap_or_default().lines().next().unwrap_or_default().chars().take(120).collect(),
                    options: prop
                        .get("enum")
                        .and_then(Value::as_array)
                        .map(|values| values.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect())
                        .unwrap_or_default(),
                })
                .collect()
        })
        .unwrap_or_default();
    params.sort_by_key(|p| !p.required);
    params
}

/// A tool's risk from its `annotations`: the spec's hints, read the safe way round — no hint is a
/// tool that may change things, and `destructiveHint` only counts on a tool that is not read-only.
fn risk_of(annotations: Option<&Value>) -> &'static str {
    let hint = |name: &str| annotations.and_then(|a| a.get(name)).and_then(Value::as_bool);
    if hint("readOnlyHint") == Some(true) {
        "read"
    } else if hint("destructiveHint") == Some(true) {
        "destructive"
    } else {
        "write"
    }
}

/// Whether a server said it has tools at all. One without the capability is a working server with
/// nothing to list — `tools/list` would be refused.
fn offers_tools(info: &Value) -> bool {
    info.get("capabilities").and_then(|c| c.get("tools")).is_some()
}

/// The whole conversation, over any way of sending one message and awaiting the answer with `id`.
async fn converse<F, Fut>(call: Option<&ToolCall>, mut send: F) -> Result<Found, Failed>
where
    F: FnMut(Value, Option<i64>, Duration, &'static str) -> Fut,
    Fut: std::future::Future<Output = Result<Option<Value>, Failed>>,
{
    let answer = send(initialize(), Some(1), START_LIMIT, "initialize")
        .await?
        .ok_or_else(|| fail("initialize", "the server did not answer the handshake"))?;
    let info = result_of(answer, "initialize")?;
    send(initialized(), None, LIST_LIMIT, "initialize").await?;
    let mut found = Found { info, tools: Vec::new(), called: None };
    if !offers_tools(&found.info) {
        return Ok(found);
    }
    if let Some(call) = call {
        let message = request(2, "tools/call", json!({"name": call.tool, "arguments": call.arguments}));
        let answer = send(message, Some(2), CALL_LIMIT, "call")
            .await?
            .ok_or_else(|| fail("call", "the server did not answer tools/call"))?;
        found.called = Some(result_of(answer, "call")?);
        return Ok(found);
    }
    let mut cursor: Option<String> = None;
    for page in 0..MAX_PAGES {
        let id = 2 + page as i64;
        let answer = send(list_tools(id, cursor.as_deref()), Some(id), LIST_LIMIT, "tools")
            .await?
            .ok_or_else(|| fail("tools", "the server did not answer tools/list"))?;
        let (tools, next) = page_of(&result_of(answer, "tools")?);
        found.tools.extend(tools);
        match next {
            Some(next) => cursor = Some(next),
            None => break,
        }
    }
    Ok(found)
}

// ---------------------------------------------------------------------------------------------
// stdio
// ---------------------------------------------------------------------------------------------

async fn stdio(server: &LiveServer, call: Option<&ToolCall>, log: Arc<Mutex<VecDeque<String>>>, noise: &mut usize) -> Result<Found, Failed> {
    if server.command.trim().is_empty() {
        return Err(fail("start", "no command to start"));
    }
    // Resolved and with the widened PATH, like every child the app starts: `npx`, `uvx` and
    // `docker` live where a GUI app's PATH does not look.
    let (mut cmd, program) = crate::ai::aux_command_resolved(server.command.trim());
    cmd.args(&server.args)
        .envs(server.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(home) = dirs::home_dir() {
        cmd.current_dir(home);
    }
    crate::proc::own_process_group(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| fail("start", format!("could not start {program}: {e}")))?;

    let stderr = child.stderr.take();
    let collector = stderr.map(|stderr| {
        let log = log.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if let Ok(mut kept) = log.lock() {
                    if kept.len() == LOG_KEPT {
                        kept.pop_front();
                    }
                    kept.push_back(line);
                }
            }
        })
    });

    let mut stdin = child.stdin.take().ok_or_else(|| fail("start", "no stdin"))?;
    let stdout = child.stdout.take().ok_or_else(|| fail("start", "no stdout"))?;
    let lines = Arc::new(tokio::sync::Mutex::new(BufReader::new(stdout).lines()));
    let noise_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));

    let outcome = {
        let lines = lines.clone();
        let noise_count = noise_count.clone();
        let stdin = &mut stdin;
        // The sender is re-borrowed per message; `converse` awaits each before the next.
        let stdin = Arc::new(tokio::sync::Mutex::new(stdin));
        converse(call, move |message, want, limit, stage| {
            let lines = lines.clone();
            let noise_count = noise_count.clone();
            let stdin = stdin.clone();
            async move {
                let mut line = serde_json::to_string(&message).map_err(|e| fail(stage, e.to_string()))?;
                line.push('\n');
                {
                    let mut stdin = stdin.lock().await;
                    stdin.write_all(line.as_bytes()).await.map_err(|e| fail(stage, format!("the server closed its input: {e}")))?;
                    stdin.flush().await.map_err(|e| fail(stage, e.to_string()))?;
                }
                let Some(want) = want else { return Ok(None) };
                let read = async {
                    let mut lines = lines.lock().await;
                    loop {
                        match lines.next_line().await {
                            Ok(Some(line)) => {
                                let trimmed = line.trim();
                                if trimmed.is_empty() {
                                    continue;
                                }
                                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                                    noise_count.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                                    continue;
                                };
                                if value.get("id").and_then(Value::as_i64) == Some(want) && value.get("method").is_none() {
                                    return Ok(Some(value));
                                }
                                // A notification, or a request of the server's own: not the answer.
                            }
                            Ok(None) => return Err(fail(stage, "the server exited before answering")),
                            Err(e) => return Err(fail(stage, e.to_string())),
                        }
                    }
                };
                match tokio::time::timeout(limit, read).await {
                    Ok(answer) => answer,
                    Err(_) => Err(fail("timeout", format!("no answer to {stage} after {} s", limit.as_secs()))),
                }
            }
        })
        .await
    };
    *noise = noise_count.load(std::sync::atomic::Ordering::Relaxed);

    // An exit code says more than "exited before answering": read it if the process is already gone.
    let outcome = match outcome {
        Err(mut failed) if failed.error.contains("exited") => {
            if let Ok(Ok(status)) = tokio::time::timeout(Duration::from_secs(2), child.wait()).await {
                failed.error = format!("{} ({status})", failed.error);
            }
            Err(failed)
        }
        other => other,
    };
    drop(stdin);
    crate::ai_runs::kill_tree(&mut child).await;
    // What it printed on the way out is the likeliest explanation of a failure: give the reader a
    // moment to drain it.
    if let Some(collector) = collector {
        let _ = tokio::time::timeout(Duration::from_millis(500), collector).await;
    }
    outcome
}

// ---------------------------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------------------------

fn client() -> Result<reqwest::Client, Failed> {
    crate::http_clients::cached("mcp-probe", || reqwest::Client::builder().connect_timeout(Duration::from_secs(15)))
        .map_err(|e| fail("start", e))
}

fn with_headers(mut builder: reqwest::RequestBuilder, server: &LiveServer) -> reqwest::RequestBuilder {
    for (name, value) in &server.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    builder
}

/// A refused request as the reader can act on it.
fn refused(status: reqwest::StatusCode, headers: &reqwest::header::HeaderMap, body: &str) -> Failed {
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        let challenge = headers
            .get(reqwest::header::WWW_AUTHENTICATE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default();
        let oauth = challenge.contains("resource_metadata") || challenge.to_ascii_lowercase().starts_with("bearer");
        let what = if oauth && !challenge.is_empty() {
            "the server asks for a sign-in (OAuth); a CLI runs it the first time it starts the server, or put a token in the headers"
        } else {
            "the server refused the credentials: check the headers"
        };
        return fail("auth", format!("{} — HTTP {}", what, status.as_u16()));
    }
    let snippet: String = body.trim().chars().take(300).collect();
    fail("start", format!("HTTP {}{}", status.as_u16(), if snippet.is_empty() { String::new() } else { format!(": {snippet}") }))
}

/// One Server-Sent Event: its type and its data.
#[derive(Debug, PartialEq, Eq)]
struct Event {
    kind: String,
    data: String,
}

/// Cuts complete events off the front of `buffer`, leaving a partial one in it.
fn take_events(buffer: &mut String) -> Vec<Event> {
    let mut events = Vec::new();
    loop {
        let normalised = buffer.replace("\r\n", "\n");
        if normalised.len() != buffer.len() {
            *buffer = normalised;
        }
        let Some(end) = buffer.find("\n\n") else { break };
        let block: String = buffer[..end].to_string();
        buffer.drain(..end + 2);
        let mut kind = String::from("message");
        let mut data: Vec<&str> = Vec::new();
        for line in block.lines() {
            if let Some(value) = line.strip_prefix("event:") {
                kind = value.trim().to_string();
            } else if let Some(value) = line.strip_prefix("data:") {
                data.push(value.strip_prefix(' ').unwrap_or(value));
            }
        }
        if !data.is_empty() {
            events.push(Event { kind, data: data.join("\n") });
        }
    }
    events
}

/// The JSON-RPC message among `value` (one, or a batch) answering `want`.
fn answer_in(value: Value, want: i64) -> Option<Value> {
    match value {
        Value::Array(items) => items.into_iter().find_map(|item| answer_in(item, want)),
        item if item.get("id").and_then(Value::as_i64) == Some(want) && item.get("method").is_none() => Some(item),
        _ => None,
    }
}

/// Streamable HTTP: a POST per message, the session id carried from the handshake on.
async fn streamable(server: &LiveServer, call: Option<&ToolCall>) -> Result<Found, Failed> {
    let client = client()?;
    let session: Arc<Mutex<Option<String>>> = Arc::default();
    let negotiated: Arc<Mutex<Option<String>>> = Arc::default();
    let found = converse(call, |message, want, limit, stage| {
        let client = client.clone();
        let session = session.clone();
        let negotiated = negotiated.clone();
        async move {
            let mut builder = with_headers(client.post(&server.url), server)
                .header(reqwest::header::ACCEPT, "application/json, text/event-stream")
                .json(&message);
            if let Some(id) = session.lock().ok().and_then(|s| s.clone()) {
                builder = builder.header("Mcp-Session-Id", id);
            }
            if let Some(version) = negotiated.lock().ok().and_then(|v| v.clone()) {
                builder = builder.header("MCP-Protocol-Version", version);
            }
            let exchange = async {
                let response = builder.send().await.map_err(|e| fail("start", describe_send(&e)))?;
                let status = response.status();
                if let Some(id) = response.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()) {
                    if let Ok(mut slot) = session.lock() {
                        *slot = Some(id.to_string());
                    }
                }
                if !status.is_success() {
                    let headers = response.headers().clone();
                    let body = response.text().await.unwrap_or_default();
                    return Err(refused(status, &headers, &body));
                }
                let Some(want) = want else { return Ok(None) };
                let streamed = response
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.starts_with("text/event-stream"));
                if !streamed {
                    let body = response.text().await.map_err(|e| fail(stage, e.to_string()))?;
                    let value: Value = serde_json::from_str(&body)
                        .map_err(|_| fail(stage, format!("the answer is not JSON: {}", body.chars().take(200).collect::<String>())))?;
                    return Ok(answer_in(value, want));
                }
                let mut stream = response.bytes_stream();
                let mut buffer = String::new();
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|e| fail(stage, e.to_string()))?;
                    buffer.push_str(&String::from_utf8_lossy(&chunk));
                    for event in take_events(&mut buffer) {
                        if let Some(answer) = serde_json::from_str(&event.data).ok().and_then(|v| answer_in(v, want)) {
                            return Ok(Some(answer));
                        }
                    }
                }
                Ok(None)
            };
            let answer = match tokio::time::timeout(limit, exchange).await {
                Ok(answer) => answer?,
                Err(_) => return Err(fail("timeout", format!("no answer to {stage} after {} s", limit.as_secs()))),
            };
            if want == Some(1) {
                if let Some(version) = answer.as_ref().and_then(|a| a["result"]["protocolVersion"].as_str()) {
                    if let Ok(mut slot) = negotiated.lock() {
                        *slot = Some(version.to_string());
                    }
                }
            }
            Ok(answer)
        }
    })
    .await;
    // Ending the session is a courtesy; a server that does not allow it answers 405.
    if let Some(id) = session.lock().ok().and_then(|s| s.clone()) {
        let _ = tokio::time::timeout(
            Duration::from_secs(3),
            with_headers(client.delete(&server.url), server).header("Mcp-Session-Id", id).send(),
        )
        .await;
    }
    found
}

fn describe_send(error: &reqwest::Error) -> String {
    let mut text = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(inner) = source {
        let said = inner.to_string();
        if !text.contains(&said) {
            text.push_str(": ");
            text.push_str(&said);
        }
        source = inner.source();
    }
    text
}

/// The 2024-11-05 transport: a GET stream names the endpoint to POST to, and the answers come back
/// on the stream.
async fn legacy_sse(server: &LiveServer, call: Option<&ToolCall>) -> Result<Found, Failed> {
    let client = client()?;
    let response = tokio::time::timeout(
        START_LIMIT,
        with_headers(client.get(&server.url), server).header(reqwest::header::ACCEPT, "text/event-stream").send(),
    )
    .await
    .map_err(|_| fail("timeout", format!("no answer after {} s", START_LIMIT.as_secs())))?
    .map_err(|e| fail("start", describe_send(&e)))?;
    if !response.status().is_success() {
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.text().await.unwrap_or_default();
        return Err(refused(status, &headers, &body));
    }
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Result<Event, String>>();
    let reader = tokio::spawn(async move {
        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(chunk) => {
                    buffer.push_str(&String::from_utf8_lossy(&chunk));
                    for event in take_events(&mut buffer) {
                        if tx.send(Ok(event)).is_err() {
                            return;
                        }
                    }
                }
                Err(e) => {
                    let _ = tx.send(Err(e.to_string()));
                    return;
                }
            }
        }
        let _ = tx.send(Err("the server closed the event stream".to_string()));
    });
    let events = Arc::new(tokio::sync::Mutex::new(rx));

    let endpoint = {
        let events = events.clone();
        let wait = async move {
            let mut events = events.lock().await;
            while let Some(event) = events.recv().await {
                let event = event.map_err(|e| fail("start", e))?;
                if event.kind == "endpoint" {
                    return Ok(event.data.trim().to_string());
                }
            }
            Err(fail("start", "the stream ended before naming an endpoint"))
        };
        match tokio::time::timeout(START_LIMIT, wait).await {
            Ok(endpoint) => endpoint,
            Err(_) => Err(fail("timeout", "the server never named the endpoint to post to — is it an HTTP (streamable) server?")),
        }
    };
    let outcome = match endpoint.and_then(|path| {
        reqwest::Url::parse(&server.url)
            .and_then(|base| base.join(&path))
            .map_err(|e| fail("start", format!("the endpoint {path} is not a URL: {e}")))
    }) {
        Err(failed) => Err(failed),
        Ok(endpoint) => {
            converse(call, |message, want, limit, stage| {
                let client = client.clone();
                let events = events.clone();
                let endpoint = endpoint.clone();
                async move {
                    let exchange = async {
                        let response = with_headers(client.post(endpoint), server)
                            .json(&message)
                            .send()
                            .await
                            .map_err(|e| fail(stage, describe_send(&e)))?;
                        if !response.status().is_success() {
                            let status = response.status();
                            let headers = response.headers().clone();
                            let body = response.text().await.unwrap_or_default();
                            return Err(refused(status, &headers, &body));
                        }
                        let Some(want) = want else { return Ok(None) };
                        let mut events = events.lock().await;
                        while let Some(event) = events.recv().await {
                            let event = event.map_err(|e| fail(stage, e))?;
                            if let Some(answer) = serde_json::from_str(&event.data).ok().and_then(|v| answer_in(v, want)) {
                                return Ok(Some(answer));
                            }
                        }
                        Ok(None)
                    };
                    match tokio::time::timeout(limit, exchange).await {
                        Ok(answer) => answer,
                        Err(_) => Err(fail("timeout", format!("no answer to {stage} after {} s", limit.as_secs()))),
                    }
                }
            })
            .await
        }
    };
    reader.abort();
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_cut_whole_and_a_partial_one_waits() {
        let mut buffer = "event: endpoint\r\ndata: /messages?s=1\r\n\r\ndata: {\"id\":1,\ndata: \"result\":{}}\n\ndata: half".to_string();
        let events = take_events(&mut buffer);
        assert_eq!(events[0], Event { kind: "endpoint".into(), data: "/messages?s=1".into() });
        assert_eq!(events[1], Event { kind: "message".into(), data: "{\"id\":1,\n\"result\":{}}".into() });
        assert_eq!(buffer, "data: half");
    }

    #[test]
    fn the_answer_is_found_in_a_batch_and_a_request_of_the_servers_is_not_it() {
        let batch = json!([{"jsonrpc": "2.0", "id": 2, "method": "roots/list"}, {"jsonrpc": "2.0", "id": 2, "result": {"tools": []}}]);
        assert_eq!(answer_in(batch, 2).unwrap()["result"], json!({"tools": []}));
        assert!(answer_in(json!({"jsonrpc": "2.0", "method": "notifications/progress"}), 2).is_none());
    }

    #[test]
    fn a_page_gives_its_tools_and_the_next_cursor() {
        let (tools, next) = page_of(&json!({
            "tools": [{"name": "search", "description": "Finds things.\nMore detail."}, {"name": "bare"}],
            "nextCursor": "p2"
        }));
        assert_eq!((tools[0].name.as_str(), tools[0].description.as_str()), ("search", "Finds things."));
        assert_eq!(tools[1].description, "");
        assert_eq!(next.as_deref(), Some("p2"));
    }

    #[test]
    fn a_secret_is_masked_wherever_the_server_echoed_it() {
        assert_eq!(mask_secrets("token ghp_abc123 refused", &["ghp_abc123", "x"]), "token ••• refused");
    }

    /// A real child over stdio: a shell script that answers the handshake and one page of tools,
    /// with a line of noise on stdout and one on stderr.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_stdio_server_is_started_asked_and_stopped() {
        let script = r#"
read init
echo "starting up"
echo "log line" 1>&2
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"0.1"}}}'
read note
read list
echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"echo","description":"Echoes."}]}}'
sleep 30
"#;
        let server = LiveServer {
            name: "fake".into(),
            transport: "stdio".into(),
            command: "sh".into(),
            args: vec!["-c".into(), script.into()],
            env: vec![],
            url: String::new(),
            headers: vec![],
        };
        let started = Instant::now();
        let report = probe(&server).await;
        assert!(report.ok, "{report:?}");
        assert_eq!(report.server_name, "fake");
        assert_eq!(report.tools.len(), 1);
        assert_eq!(report.stdout_noise, 1);
        assert!(report.log.iter().any(|l| l == "log line"), "{:?}", report.log);
        assert!(started.elapsed() < Duration::from_secs(10), "the server is stopped, not waited out");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_server_that_exits_says_so_with_what_it_printed() {
        let server = LiveServer {
            name: "broken".into(),
            transport: "stdio".into(),
            command: "sh".into(),
            args: vec!["-c".into(), "echo 'missing API_KEY' 1>&2; exit 3".into()],
            env: vec![],
            url: String::new(),
            headers: vec![],
        };
        let report = probe(&server).await;
        assert!(!report.ok);
        assert_eq!(report.stage, "initialize");
        assert!(report.error.contains("exited"), "{}", report.error);
        assert!(report.log.iter().any(|l| l.contains("missing API_KEY")), "{:?}", report.log);
    }

    #[test]
    fn a_tools_params_come_from_its_schema_required_first() {
        let params = params_of(Some(&json!({
            "type": "object",
            "properties": {"limit": {"type": "number"}, "query": {"type": "string", "description": "What to find.\nMore."}},
            "required": ["query"]
        })));
        assert_eq!(params[0], ToolParam { name: "query".into(), kind: "string".into(), required: true, description: "What to find.".into(), options: vec![] });
        assert_eq!((params[1].name.as_str(), params[1].required), ("limit", false));
        assert!(params_of(None).is_empty());
    }

    #[test]
    fn a_call_result_reads_as_text() {
        let result = json!({"content": [
            {"type": "text", "text": "Two issues."},
            {"type": "resource", "resource": {"uri": "jira://A-1", "text": "A-1 Broken login"}},
            {"type": "image", "mimeType": "image/png", "data": "…"}
        ]});
        assert_eq!(result_text(&result), "Two issues.\n\nA-1 Broken login\n\n[image image/png]");
        // Nothing but structured content: shown as JSON.
        assert_eq!(result_text(&json!({"content": [], "structuredContent": {"n": 2}})), "{\n  \"n\": 2\n}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_tool_is_called_directly_and_its_error_is_reported_as_the_tools() {
        let script = r#"
read init
echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"0.1"}}}'
read note
read call
case "$call" in
  *'"query":"login"'*) echo '{"jsonrpc":"2.0","id":2,"result":{"content":[{"type":"text","text":"A-1 Broken login"}]}}' ;;
  *) echo '{"jsonrpc":"2.0","id":2,"result":{"isError":true,"content":[{"type":"text","text":"query is required"}]}}' ;;
esac
sleep 30
"#;
        let server = LiveServer {
            name: "fake".into(),
            transport: "stdio".into(),
            command: "sh".into(),
            args: vec!["-c".into(), script.into()],
            env: vec![],
            url: String::new(),
            headers: vec![],
        };
        let found = call_tool(&server, "search", json!({"query": "login"})).await;
        assert!(found.ok && !found.is_error, "{found:?}");
        assert_eq!(found.text, "A-1 Broken login");
        let refused = call_tool(&server, "search", json!({})).await;
        assert!(refused.ok && refused.is_error, "{refused:?}");
        assert_eq!(refused.text, "query is required");
    }
}
