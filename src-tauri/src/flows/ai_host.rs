//! The model calls behind the AI nodes, as the app makes them — the [`RunHost`] methods `ai`,
//! `local_ai` and `agent_task` of the run host in [`super::runs`].
//!
//! * [`cli`] runs one of the six subscription CLIs through [`crate::ai::flow_turn`]: as the node's
//!   account, with the node's CodeFlow MCP servers, inside an `ai_runs` scope so the status bar
//!   lists it and its Stop works. `flows:ai` goes out first, so the main window can name the row
//!   after the flow instead of filing it as a run nobody here started.
//! * [`local`] asks a local server through [`crate::hybrid::local_llm`] — the bundled engine
//!   (started on demand), Ollama natively with an explicit context, or an OpenAI-compatible one.
//! * [`agent_task`] files a chain in the Agents console and asks the main window to advance it —
//!   chains are driven from there and only there — then watches the row until it ends.
//!
//! Nothing here decides anything a node should: fallbacks, schemas and caps are the node's
//! (`nodes::ai`), so they are the same in a test host.

use std::collections::BTreeMap;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, Manager};
use tokio_util::sync::CancellationToken;

use super::engine::{AgentRequest, AiAnswer, AiCall, EngineChoice, KnowledgeAccess, LocalAnswer, LocalCall, LogStream, RunHost};
use super::runs::AppHost;
use crate::ai_accounts::Choice;
use crate::ai_runs;
use crate::commands::claude_cmd::{load_ai_config_as, load_ai_config_in, shared_template, AiConfig, AiTask};
use crate::db::{queries, Db};
use crate::hybrid::local_llm::{self, BackendKind, ChatRequest, Endpoint, LocalError};
use crate::hybrid::{config as local_config, runtime};

const FLOW_SCOPE: &str = "flow:";

/// The CLIs a node can name. `local` is not one: it never reaches [`cli`] (`ai::engine_for` would
/// quietly hand it to Cline).
pub const CLI_PROVIDERS: &[&str] = &["claude", "codex", "gemini", "grok", "opencode", "cline"];

/// How often a waiting Agents task is looked at.
const AGENT_POLL: Duration = Duration::from_secs(3);

fn lock_db(host: &AppHost) -> Result<crate::db::DbGuard<'_>, String> {
    let db = host.app.state::<Db>();
    // The guard borrows the state, which lives as long as the app handle the host holds.
    let db: &Db = db.inner();
    db.0.lock().map_err(|e| e.to_string())
}

fn engine_config(conn: &rusqlite::Connection, engine: &EngineChoice, workspace_id: &str) -> Result<AiConfig, String> {
    let provider = engine.provider.trim();
    if provider.is_empty() {
        return load_ai_config_in(conn, AiTask::Flows, Some(workspace_id));
    }
    if !CLI_PROVIDERS.contains(&provider) {
        return Err(format!("\"{provider}\" is not an AI engine CodeFlow knows"));
    }
    load_ai_config_as(
        conn,
        provider,
        engine.model.trim(),
        Choice::parse(Some(engine.account.as_str())),
        Some(AiTask::Flows),
        Some(workspace_id),
    )
}

/// Tells the main window an AI run of this flow is starting, so its status bar names it.
fn announce(host: &AppHost, run_id: &str, node_name: &str) {
    let _ = host.app.emit(
        "flows:ai",
        json!({
            "runId": run_id,
            "flowRunId": host.run_id,
            "flowId": host.flow_id,
            "flowName": host.flow_name,
            "workspaceId": host.workspace_id,
            "node": node_name,
        }),
    );
}

/// One turn of a subscription CLI. A cancellation from the run comes back as
/// [`ai_runs::CANCELLED_MARKER`]; one from the status bar's Stop as a plain failure, since nothing
/// stopped the flow itself.
pub(super) async fn cli(host: &AppHost, call: AiCall, cancel: CancellationToken) -> Result<AiAnswer, String> {
    if cancel.is_cancelled() {
        return Err(ai_runs::CANCELLED_MARKER.to_string());
    }
    let (config, mut app_mcp) = {
        let conn = lock_db(host)?;
        let config = engine_config(&conn, &call.engine, &host.workspace_id)?;
        // A read-only run loads no MCP server on the CLIs that enforce read-only, so the node only
        // offers them for an agent that may edit.
        let app_mcp = if call.can_edit && !call.mcp.is_empty() {
            let store = crate::db::api_secrets::os_store();
            let overrides: BTreeMap<String, bool> = crate::mcp_registry::list(&conn, &host.workspace_id)
                .unwrap_or_default()
                .into_iter()
                .map(|server| (crate::mcp_registry::switch_key(&server.name), call.mcp.contains(&server.name)))
                .collect();
            crate::mcp_registry::live_servers(&conn, &store, &host.workspace_id, &config.provider, &overrides)
        } else {
            Vec::new()
        };
        (config, app_mcp)
    };
    // CodeFlow's knowledge for a turn whose folder does not give it (`KnowledgeAccess`): queries only,
    // its folder and permissions untouched. The grant lives as long as this call — the run's length.
    let _knowledge_grant = match &call.knowledge {
        KnowledgeAccess::None => None,
        KnowledgeAccess::Workspace => crate::codemap::mcp::for_workspace_grounding(&host.workspace_id),
        KnowledgeAccess::RepoRoot(root) => crate::codemap::mcp::for_repository(root, false, false, true, &[]),
    }
    .map(|(server, grant)| {
        grant.for_provider(&config.provider);
        app_mcp.push(server);
        grant
    });
    // Codex's read-only sandbox does not reach the programs its own config starts: a node that may not
    // write switches the user's MCP servers off by name, as a text-only chat turn does.
    let mut mcp_block = if !call.can_edit && config.provider == "codex" {
        let env = config.engine.account().cloned().unwrap_or_else(|| crate::ai_accounts::AccountEnv::system(&config.provider));
        crate::chat_mcp::codex_read_only_block(&config.binary, &env).await
    } else {
        Vec::new()
    };
    // Other agents in the same checkout are told a flow is working there, as they are told of a chat.
    let _presence = call.cwd.as_deref().map(|cwd| {
        crate::ai_locks::enter(cwd, &format!("el flujo «{}» (nodo «{}»)", host.flow_name, call.node_name))
    });

    let run_id = format!("flow-ai-{}", uuid::Uuid::new_v4());
    announce(host, &run_id, &call.node_name);
    let schema = call.schema.as_ref().map(Value::to_string);
    // A node that works in a repository with HDP on is held to its normative profile like a chat.
    let hdp_conversation = format!("{FLOW_SCOPE}{}:{}", host.flow_id, call.node_name);
    let mut hdp_planned = match call.cwd.clone() {
        Some(root) => {
            let (conversation, question, model, provider) = (hdp_conversation.clone(), call.prompt.clone(), config.model.clone(), config.provider.clone());
            let account = config.account_id().unwrap_or_default().to_string();
            let (resumed, writes) = (call.session.clone(), call.can_edit);
            tokio::task::spawn_blocking(move || {
                let turn = crate::standards::active::Turn { question: &question, active_path: None, model: &model, provider: &provider, account: &account, resumed: resumed.as_deref(), writes };
                crate::standards::active::plan_for_root(&conversation, &root, &turn)
            })
            .await
            .ok()
            .flatten()
        }
        None => None,
    };
    // Held by HDP: no writing tools, no MCP server of the user's that could write instead, and on an
    // engine whose read-only mode is only a request, no repository at all.
    let hdp_held = hdp_planned.as_mut().and_then(|planned| crate::standards::active::held_access(planned, &*config.engine));
    let text_only = hdp_held.as_ref().is_some_and(|held| held.text_only);
    if hdp_held.is_some() {
        app_mcp = Vec::new();
        if config.provider == "codex" && mcp_block.is_empty() {
            let env = config.engine.account().cloned().unwrap_or_else(|| crate::ai_accounts::AccountEnv::system(&config.provider));
            mcp_block = crate::chat_mcp::codex_read_only_block(&config.binary, &env).await;
        }
    }
    let message = match hdp_planned.as_ref() {
        Some(planned) => format!("{}{}", call.prompt, planned.text),
        None => call.prompt.clone(),
    };
    let can_edit = call.can_edit && hdp_held.is_none();
    let verified_root = call.cwd.as_deref().filter(|_| hdp_planned.is_some());
    if let Some(root) = verified_root {
        crate::harness::evidence::turn_start(&hdp_conversation, root).await;
    }
    let held_root = call.cwd.clone().filter(|_| hdp_held.is_some());
    let held_before = match held_root.clone() {
        Some(root) => tokio::task::spawn_blocking(move || crate::harness::candidate::digest(std::path::Path::new(&root)).ok()).await.ok().flatten(),
        None => None,
    };
    let turn = crate::ai::FlowTurn {
        message: &message,
        data: &call.data,
        system_prompt: call.system.as_deref(),
        session_id: call.session.as_deref(),
        cwd: call.cwd.as_deref(),
        can_edit,
        allowed_tools: &config.tools,
        effort: call.effort.as_deref(),
        json_schema: schema.as_deref(),
        app_mcp,
        mcp_block,
        text_only,
    };
    let run = ai_runs::scoped(
        host.app.clone(),
        Some(run_id.clone()),
        crate::ai::flow_turn(&*config.engine, &config.binary, &config.model, turn),
    );
    tokio::pin!(run);
    // The run first, so it is registered before a cancellation can look for it.
    let result = tokio::select! {
        biased;
        result = &mut run => result,
        _ = cancel.cancelled() => {
            ai_runs::cancel(&run_id);
            run.await
        }
    };
    if let Some(mut planned) = hdp_planned {
        if let Some((root, before)) = held_root.zip(held_before) {
            let changed = tokio::task::spawn_blocking(move || {
                let path = std::path::Path::new(&root);
                let after = crate::harness::candidate::digest(path).ok()?;
                let change = crate::harness::candidate::tree_change(path, &before, &after, 0).ok()?;
                Some(change.files)
            })
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
            if !changed.is_empty() {
                planned.note_breach(changed);
            }
        }
        match &result {
            Ok(run) => {
                let settled = run.session_id.as_deref().map(|session| crate::context::said::take_compaction(&hdp_conversation, session)).unwrap_or_default();
                crate::standards::active::settle(planned.pending, run.session_id.as_deref(), settled);
            }
            Err(_) => crate::standards::active::abandon(planned.pending),
        }
        if verified_root.is_some() {
            crate::harness::evidence::after_turn(&hdp_conversation);
        }
    }
    match result {
        Ok(run) => Ok(AiAnswer {
            text: run.text,
            provider: config.provider.clone(),
            model: run.model.unwrap_or_else(|| config.model.clone()),
            account: config.account_id().map(str::to_string),
            session: run.session_id,
            usage: run.usage.map(|usage| {
                json!({
                    "inputTokens": usage.input_tokens,
                    "outputTokens": usage.output_tokens,
                    "cacheReadTokens": usage.cache_read_tokens,
                    "costUsd": usage.cost_usd,
                })
            }),
        }),
        Err(error) if error.starts_with(ai_runs::CANCELLED_MARKER) && !cancel.is_cancelled() => {
            Err("The AI run was stopped from the status bar".to_string())
        }
        Err(error) => Err(error),
    }
}

fn nonblank(text: &str) -> Option<String> {
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Whether a node's address is the server Settings points at: none written (it uses Settings'), or the
/// same one (a trailing slash aside). What lets Settings' API key go with the request.
fn is_settings_server(written: &str, settings_url: &str) -> bool {
    let written = written.trim().trim_end_matches('/');
    written.is_empty() || written == settings_url.trim().trim_end_matches('/')
}

/// One request to a local model.
pub(super) async fn local(host: &AppHost, call: LocalCall, cancel: CancellationToken) -> Result<LocalAnswer, String> {
    local_on(&host.app, Some(host), call, cancel).await
}

/// [`local`] for a run (`host`, which the status bar names) or for a command outside one.
async fn local_on(app: &tauri::AppHandle, host: Option<&AppHost>, call: LocalCall, cancel: CancellationToken) -> Result<LocalAnswer, String> {
    if cancel.is_cancelled() {
        return Err(ai_runs::CANCELLED_MARKER.to_string());
    }
    let settings = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        local_config::read(&conn)?
    };
    // The key in Settings belongs to the server Settings points at. A node that names another address —
    // written in the flow, perhaps by somebody else — is not handed it: that server gets the key the node
    // carries (its own credential), or none.
    let own_server = |kind: BackendKind| is_settings_server(&call.url, &settings.url_for(kind));
    let api_key = call.api_key.clone().or_else(|| BackendKind::from_setting(&call.server).filter(|kind| own_server(*kind)).and_then(|_| local_config::api_key()));
    let (kind, url, model, context) = match BackendKind::from_setting(&call.server) {
        Some(kind) => {
            let url = nonblank(&call.url).unwrap_or_else(|| settings.url_for(kind));
            // A node may name its own server — written in the flow, perhaps by someone else — and it is
            // held to the rule Settings is: this machine or the user's own network, never a server on
            // the internet. Checked before the listing below, which would already be a request to it.
            if kind != BackendKind::Bundled {
                if let Some(why) = local_llm::cloud_refusal(&url, "") {
                    return Err(format!("{why}."));
                }
            }
            let mut model = nonblank(&call.model).or_else(|| settings.model_for(kind));
            if model.is_none() {
                model = match kind {
                    BackendKind::Bundled => Some(crate::localai::exec_catalogue::DEFAULT_EXEC_MODEL_ID.to_string()),
                    _ => {
                        let endpoint = Endpoint::new(kind, &url, api_key.clone());
                        let listed = local_llm::list_models(&endpoint).await.map_err(|e| e.sentence())?;
                        runtime::pick_model(None, &listed)
                    }
                };
            }
            let model = model.ok_or_else(|| "The local server has no model to run — pull or choose one first".to_string())?;
            let context = if call.context > 0 { call.context } else { settings.ctx.unwrap_or(8_192) };
            (kind, url, model, context)
        }
        None => {
            let resolved = runtime::resolve(&settings, runtime::Freshness::Recent).await;
            if let Some(error) = resolved.error.clone() {
                return Err(error);
            }
            let model = nonblank(&call.model)
                .or(resolved.model.clone())
                .ok_or_else(|| "No local model is set up — choose one in Settings › AI engines › Local model".to_string())?;
            let context = if call.context > 0 { call.context } else { resolved.ctx };
            (resolved.kind, resolved.url.clone(), model, context)
        }
    };
    // …and so is its model: an Ollama cloud model on a local Ollama is still the cloud.
    if let Some(why) = local_llm::cloud_refusal("", &model) {
        return Err(format!("{why}."));
    }
    let live = runtime::connect(kind, &url, &model, context).await?;
    let endpoint = match (kind, &call.api_key) {
        (BackendKind::Openai, Some(key)) => Endpoint::new(kind, &url, Some(key.clone())),
        _ => live.endpoint.clone(),
    };

    let run_id = format!("flow-local-{}", uuid::Uuid::new_v4());
    if let Some(host) = host {
        announce(host, &run_id, &call.node_name);
    }
    let label = match kind {
        BackendKind::Bundled => "Local model",
        BackendKind::Ollama => "Ollama",
        BackendKind::Openai => "Local server",
    };
    if !call.messages.is_empty() || !call.tools.is_empty() {
        return converse(app, &run_id, label, kind, &endpoint, &live.model, context, &call, cancel).await;
    }
    // Measured before it is sent — exactly where the server counts — so a prompt the node's window
    // cannot hold is refused here, and one the server cut anyway is caught below.
    let sent = measure(&endpoint, &format!("{}\n{}", call.system, call.prompt)).await;
    if let Some(refusal) = over_window(sent, context, call.max_tokens) {
        return Err(refusal);
    }
    let request = ChatRequest {
        model: &live.model,
        system: &call.system,
        user: &call.prompt,
        num_ctx: (kind == BackendKind::Ollama).then_some(context),
        max_tokens: call.max_tokens.max(16),
        temperature: call.temperature,
        think: None,
        keep_alive: (kind == BackendKind::Ollama).then_some("5m"),
        schema: call.schema.as_ref(),
    };
    let work = async {
        let mut stop = None;
        if let Some(scope) = ai_runs::current() {
            ai_runs::emit_engine(&scope, "local", label, &live.model, None, None);
            stop = ai_runs::subscribe(&run_id);
        }
        let stopped = async {
            tokio::select! {
                _ = cancel.cancelled() => {}
                _ = ai_runs::cancelled(&mut stop) => {}
            }
        };
        // A flow runs unattended: background work in the local-model queue.
        crate::hybrid::scheduler::background(local_llm::chat(&endpoint, &request, |_| {}, stopped)).await
    };
    let outcome = ai_runs::scoped(app.clone(), Some(run_id.clone()), work).await;
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(LocalError::Cancelled) if cancel.is_cancelled() => return Err(ai_runs::CANCELLED_MARKER.to_string()),
        Err(LocalError::Cancelled) => return Err("The local model run was stopped from the status bar".to_string()),
        Err(error) => return Err(error.sentence()),
    };
    if let Some(refusal) = cut_prompt(sent, outcome.prompt_tokens, context) {
        return Err(refusal);
    }
    let usage = crate::ai::AiUsage {
        input_tokens: outcome.prompt_tokens.unwrap_or(0) as i64,
        output_tokens: outcome.completion_tokens.unwrap_or(0) as i64,
        ..Default::default()
    };
    crate::ai_usage::record("local", &live.model, crate::ai::task::FLOWS, None, &usage);
    Ok(LocalAnswer {
        text: outcome.text,
        server: kind.as_str().to_string(),
        model: live.model.clone(),
        prompt_tokens: outcome.prompt_tokens,
        completion_tokens: outcome.completion_tokens,
        cut: outcome.finish == local_llm::Finish::Length,
        ..Default::default()
    })
}

/// A local model's turn in a conversation — remembered turns, other flows as tools.
#[allow(clippy::too_many_arguments)]
async fn converse(
    app: &tauri::AppHandle,
    run_id: &str,
    label: &str,
    kind: BackendKind,
    endpoint: &Endpoint,
    model: &str,
    context: u32,
    call: &LocalCall,
    cancel: CancellationToken,
) -> Result<LocalAnswer, String> {
    let mut messages = Vec::with_capacity(call.messages.len() + 1);
    if !call.system.trim().is_empty() {
        messages.push(json!({ "role": "system", "content": call.system }));
    }
    messages.extend(call.messages.iter().cloned());
    let text: Vec<String> = messages
        .iter()
        .map(|m| format!("{}{}", m["content"].as_str().unwrap_or_default(), m.get("tool_calls").map(|c| c.to_string()).unwrap_or_default()))
        .collect();
    let sent = measure(endpoint, &text.join("\n")).await;
    if let Some(refusal) = over_window(sent, context, call.max_tokens) {
        return Err(refusal);
    }
    let request = local_llm::ConverseRequest {
        model,
        messages: &messages,
        tools: &call.tools,
        no_more_tools: call.no_more_tools,
        num_ctx: (kind == BackendKind::Ollama).then_some(context),
        max_tokens: call.max_tokens.max(16),
        temperature: call.temperature,
        keep_alive: (kind == BackendKind::Ollama).then_some("5m"),
        think: None,
    };
    let work = async {
        let mut stop = None;
        if let Some(scope) = ai_runs::current() {
            ai_runs::emit_engine(&scope, "local", label, model, None, None);
            stop = ai_runs::subscribe(run_id);
        }
        let stopped = async {
            tokio::select! {
                _ = cancel.cancelled() => {}
                _ = ai_runs::cancelled(&mut stop) => {}
            }
        };
        crate::hybrid::scheduler::background(local_llm::converse(endpoint, &request, stopped)).await
    };
    let outcome = match ai_runs::scoped(app.clone(), Some(run_id.to_string()), work).await {
        Ok(outcome) => outcome,
        Err(LocalError::Cancelled) if cancel.is_cancelled() => return Err(ai_runs::CANCELLED_MARKER.to_string()),
        Err(LocalError::Cancelled) => return Err("The local model run was stopped from the status bar".to_string()),
        Err(error) => return Err(error.sentence()),
    };
    if let Some(refusal) = cut_prompt(sent, outcome.prompt_tokens, context) {
        return Err(refusal);
    }
    let usage = crate::ai::AiUsage {
        input_tokens: outcome.prompt_tokens.unwrap_or(0) as i64,
        output_tokens: outcome.completion_tokens.unwrap_or(0) as i64,
        ..Default::default()
    };
    crate::ai_usage::record("local", model, crate::ai::task::FLOWS, None, &usage);
    Ok(LocalAnswer {
        text: outcome.text,
        server: kind.as_str().to_string(),
        model: model.to_string(),
        prompt_tokens: outcome.prompt_tokens,
        completion_tokens: outcome.completion_tokens,
        cut: outcome.finish == local_llm::Finish::Length,
        message: Some(outcome.message),
        tool_calls: outcome.tool_calls,
    })
}

/// A local node's prompt, counted by the server where it can (llama.cpp's `/tokenize`), estimated
/// otherwise.
async fn measure(endpoint: &Endpoint, text: &str) -> crate::hybrid::budget::Sent {
    match local_llm::count_tokens(endpoint, text).await {
        Some(exact) => crate::hybrid::budget::Sent::Exact(exact),
        None => crate::hybrid::budget::Sent::Estimate(crate::hybrid::budget::estimate_tokens(text)),
    }
}

/// Why a prompt counted exactly at more than the node's window leaves for its answer is not sent —
/// the server would cut it in silence and the node pass on an answer to half a question. Only an
/// exact count refuses ahead: the estimate runs high on purpose, and a node that fits must not be
/// refused on a guess (the check after the answer catches what it misses).
fn over_window(sent: crate::hybrid::budget::Sent, context: u32, max_tokens: u32) -> Option<String> {
    match sent {
        crate::hybrid::budget::Sent::Exact(tokens) if tokens + u64::from(max_tokens.max(16)) > u64::from(context) => Some(format!(
            "The prompt is {tokens} tokens and the node's window of {context} keeps {} for the answer: it would be cut. Raise the node's context or shorten what it sends.",
            max_tokens.max(16)
        )),
        _ => None,
    }
}

/// Why an answer is not passed on: the server reports reading less of the prompt than it was sent.
fn cut_prompt(sent: crate::hybrid::budget::Sent, reported: Option<u64>, context: u32) -> Option<String> {
    crate::hybrid::budget::prompt_cut(sent, reported, Some(context)).then(|| {
        format!(
            "The local server cut the prompt (it read {} of {} tokens), so the answer can't be trusted. Raise the node's context or shorten what it sends.",
            reported.unwrap_or(0),
            sent.tokens()
        )
    })
}

/// One question outside a run — «Generar código» of «Transformar con IA» — on the node's engine.
/// `run_id` files it in the AI run log, where its Stop works. Answers the model's text.
#[allow(clippy::too_many_arguments)]
pub async fn ask_outside(
    app: &tauri::AppHandle,
    workspace_id: &str,
    engine: &EngineChoice,
    system: &str,
    prompt: &str,
    data: &str,
    schema: &Value,
    run_id: Option<String>,
) -> Result<String, String> {
    if engine.is_local() {
        let call = LocalCall {
            server: "auto".into(),
            model: engine.model.clone(),
            system: system.to_string(),
            prompt: format!("{prompt}\n\n{data}"),
            schema: Some(schema.clone()),
            temperature: 0.2,
            max_tokens: 8_192,
            node_name: "Transformar con IA".into(),
            ..Default::default()
        };
        return local_on(app, None, call, CancellationToken::new()).await.map(|answer| answer.text);
    }
    let config = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        engine_config(&conn, engine, workspace_id)?
    };
    let schema = schema.to_string();
    ai_runs::scoped(app.clone(), run_id, crate::ai::build_flow(&*config.engine, &config.binary, &config.model, system, prompt, data, &schema)).await
}

/// The template the user keeps for one of the shortcuts, or `""` for the built-in one.
pub(super) fn template(host: &AppHost, kind: &str) -> String {
    let (key, legacy) = match kind {
        "commit" => ("commit_template", "claude_commit_template"),
        "pr" => ("pr_description_template", "claude_pr_description_template"),
        "review" => ("analyze_template", "claude_analyze_template"),
        _ => return String::new(),
    };
    lock_db(host).ok().and_then(|conn| shared_template(&conn, key, legacy).ok()).unwrap_or_default()
}

/// Whether the engine this node would use limits itself to reading. An engine that cannot be found is
/// taken as one that does not: the restore point costs little, the missing one a repository.
pub(super) fn enforces_read_only(host: &AppHost, engine: &EngineChoice) -> bool {
    let Ok(conn) = lock_db(host) else { return false };
    match engine_config(&conn, engine, &host.workspace_id) {
        Ok(config) => crate::ai::engine_for(&config.provider).enforces_read_only(),
        Err(_) => false,
    }
}

/// [`RunHost::resolved_engine`](super::engine::RunHost::resolved_engine): the same resolution a turn's
/// run makes ([`engine_config`]), so the provider, model and account named are the ones it runs on. The
/// local model is not resolved here (its node keeps no session); a choice that cannot be resolved is
/// returned as written.
pub(super) fn resolved_engine(host: &AppHost, engine: &EngineChoice) -> EngineChoice {
    if engine.is_local() {
        return engine.clone();
    }
    let Ok(conn) = lock_db(host) else { return engine.clone() };
    match engine_config(&conn, engine, &host.workspace_id) {
        Ok(config) => EngineChoice { provider: config.provider.clone(), model: config.model.clone(), account: config.account_id().unwrap_or_default().to_string() },
        Err(_) => engine.clone(),
    }
}

/// The engine's plan at the last reading, from the quota cache — never a request.
pub(super) fn quota(host: &AppHost, engine: &EngineChoice) -> Option<(f64, String)> {
    let key = {
        let conn = lock_db(host).ok()?;
        engine_config(&conn, engine, &host.workspace_id).ok()?.account.key()
    };
    crate::ai_quota::cached_tightest(&key)
}

/// Files a chain for the Agents console — one step for an agent, or a saved template's steps — and,
/// with `wait`, follows it until it ends.
pub(super) async fn agent_task(host: &AppHost, request: AgentRequest, cancel: CancellationToken) -> Result<Value, String> {
    let detail = {
        let conn = lock_db(host)?;
        let (steps, default_title) = if !request.template_id.is_empty() {
            let template = queries::list_chain_templates(&conn, &host.workspace_id)
                .map_err(|e| e.to_string())?
                .into_iter()
                .find(|template| template.id == request.template_id)
                .ok_or_else(|| "That chain template no longer exists".to_string())?;
            if template.kind != "chain" {
                return Err("Only a template of steps can run from a flow".to_string());
            }
            let steps: Vec<crate::db::models::NewChainStep> = template
                .steps
                .iter()
                .map(|step| crate::db::models::NewChainStep {
                    agent_id: step.agent_id.clone(),
                    instruction: step.instruction.clone(),
                    gate: step.gate,
                    check_command: step.check_command.clone(),
                    on_pass: step.on_pass,
                    on_fail: step.on_fail,
                    ..Default::default()
                })
                .collect();
            (steps, template.name.clone())
        } else {
            let step = crate::db::models::NewChainStep {
                agent_id: request.agent_id.clone(),
                instruction: request.instruction.clone(),
                ..Default::default()
            };
            let first_line: String = request.instruction.lines().next().unwrap_or_default().chars().take(80).collect();
            (vec![step], first_line)
        };
        if steps.is_empty() {
            return Err("The template has no steps".to_string());
        }
        let title = nonblank(&request.title).unwrap_or(default_title);
        let goal = request.instruction.clone();
        let detail = queries::create_agent_chain(&conn, &[request.project_id.clone()], &title, &goal, &steps, "")
            .map_err(|e| e.to_string())?;
        queries::resume_chain(&conn, &detail.chain.id).map_err(|e| e.to_string())?;
        detail
    };
    let chain_id = detail.chain.id.clone();
    let _ = host.app.emit(
        "flows:agent",
        json!({ "chainId": chain_id, "workspaceId": host.workspace_id, "flowId": host.flow_id, "flowRunId": host.run_id }),
    );
    host.log(&request.node_id, LogStream::Info, &format!("Agents: «{}» queued", detail.chain.title));
    if !request.wait {
        return Ok(chain_summary(&detail));
    }

    let mut said = String::new();
    loop {
        tokio::select! {
            _ = tokio::time::sleep(AGENT_POLL) => {}
            _ = cancel.cancelled() => {
                if let Ok(conn) = lock_db(host) {
                    let _ = queries::abort_chain(&conn, &chain_id);
                }
                let _ = host.app.emit("flows:agent", json!({ "chainId": chain_id, "workspaceId": host.workspace_id, "aborted": true }));
                return Err(ai_runs::CANCELLED_MARKER.to_string());
            }
        }
        let detail = {
            let conn = lock_db(host)?;
            queries::get_chain_detail(&conn, &chain_id).map_err(|e| e.to_string())?
        };
        let Some(detail) = detail else {
            return Err("The task was deleted from Agents".to_string());
        };
        let status = detail.chain.status.as_str();
        match status {
            "done" => return Ok(chain_summary(&detail)),
            "failed" | "aborted" => {
                let reason = detail.chain.last_reason.trim();
                return Err(if reason.is_empty() {
                    format!("The task ended {status} in Agents")
                } else {
                    format!("The task ended {status} in Agents: {reason}")
                });
            }
            "gated" | "paused" if said != status => {
                said = status.to_string();
                let what = if status == "gated" { "waits for an approval in Agents" } else { "is paused in Agents" };
                host.log(&request.node_id, LogStream::Info, &format!("«{}» {what}", detail.chain.title));
            }
            _ => {}
        }
    }
}

// ------------------------------------------------------------------------------ roster and teams

pub(super) fn roster_agent(host: &AppHost, agent_id: &str) -> Result<super::engine::RosterAgent, String> {
    let conn = lock_db(host)?;
    let agent = queries::get_workspace_agent(&conn, agent_id)
        .map_err(|e| e.to_string())?
        .filter(|agent| agent.workspace_id == host.workspace_id)
        .ok_or_else(|| "That agent is no longer in this workspace's roster".to_string())?;
    if !agent.enabled {
        return Err(format!("{} is switched off in Agents", agent.name));
    }
    Ok(super::engine::RosterAgent {
        name: agent.name,
        role: agent.role,
        prompt: agent.prompt,
        engine: EngineChoice { provider: agent.provider, model: agent.model, account: agent.account_id.unwrap_or_default() },
        effort: agent.effort,
        edits: agent.edits,
    })
}

const TEAM_POLL: Duration = Duration::from_secs(3);

/// What a flow run remembers about the team run one of its nodes follows — in the flow's state, so a
/// restart finds it: the node runs again and picks the same team run up instead of starting another.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub(super) struct TeamLink {
    pub team_run: String,
    pub decide_in_flow: bool,
    /// What the node's open approval answers: `gate`, `question:<message id>`, or `""`.
    #[serde(default)]
    pub pending: String,
}

fn team_key(flow_run: &str, node_id: &str) -> String {
    format!("team-run:{flow_run}:{node_id}")
}

fn flow_db<T>(app: &tauri::AppHandle, work: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>) -> Result<T, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    work(&conn).map_err(|e| e.to_string())
}

pub(super) fn load_link(app: &tauri::AppHandle, flow_id: &str, flow_run: &str, node_id: &str) -> Option<TeamLink> {
    let key = team_key(flow_run, node_id);
    flow_db(app, |conn| crate::db::flow_run_queries::state_get(conn, flow_id, &key)).ok().flatten().and_then(|value| serde_json::from_value(value).ok())
}

fn save_link(app: &tauri::AppHandle, flow_id: &str, flow_run: &str, node_id: &str, link: Option<&TeamLink>) {
    let key = team_key(flow_run, node_id);
    let _ = flow_db(app, |conn| match link {
        Some(link) => crate::db::flow_run_queries::state_set(conn, flow_id, &key, &serde_json::to_value(link).unwrap_or_default(), &super::engine::now_text()),
        None => crate::db::flow_run_queries::state_delete(conn, flow_id, &key),
    });
}

fn team_changed(app: &tauri::AppHandle, run_id: &str) {
    let _ = app.emit("team:changed", json!({ "runId": run_id }));
    crate::runner::kick(app, run_id);
}

fn team_state_of(app: &tauri::AppHandle, run_id: &str) -> Result<Option<crate::team::RunState>, String> {
    flow_db(app, |conn| crate::team::state(conn, run_id))
}

fn is_over(status: &str) -> bool {
    matches!(status, "done" | "failed" | "aborted")
}

/// The question for you the team left open, if any.
fn open_question(state: &crate::team::RunState) -> Option<&crate::team::Message> {
    state.messages.iter().find(|m| m.kind == "question" && m.to_id == "user" && m.answered_at.is_empty())
}

/// Whether the node has something to do about the run: it ended, or — when it decides in the flow —
/// it waits for an approval or an answer.
fn needs_the_node(state: &crate::team::RunState, decide_in_flow: bool) -> bool {
    is_over(&state.run.status) || (decide_in_flow && (state.run.status == "gated" || open_question(state).is_some()))
}

/// What the node answers with: the run, what each piece of work came to, and where it landed.
fn team_summary(state: &crate::team::RunState) -> Value {
    let work: Vec<Value> = state
        .items
        .iter()
        .filter(|item| item.kind != "advise")
        .map(|item| {
            json!({
                "title": item.title,
                "member": item.member_name,
                "kind": item.kind,
                "status": item.status,
                "output": crate::team::protocol::prose(&item.output_text),
                "error": item.last_error,
            })
        })
        .collect();
    let decisions: Vec<&str> = state.messages.iter().filter(|m| m.kind == "decision").map(|m| m.body.as_str()).collect();
    json!({
        "runId": state.run.id,
        "team": state.run.team_name,
        "title": state.run.title,
        "status": state.run.status,
        "reason": state.run.last_reason,
        "summary": decisions.last().copied().unwrap_or_default(),
        "work": work,
        "repos": state.repos.iter().map(|repo| json!({
            "name": repo.name,
            "target": repo.target_branch,
            "branch": repo.integration_branch,
            "status": repo.status,
            "error": repo.last_error,
        })).collect::<Vec<_>>(),
    })
}

fn comment_of(answer: &super::engine::WaitAnswer) -> String {
    match &answer.payload {
        Value::String(text) => text.trim().to_string(),
        Value::Object(map) => ["comment", "text", "answer"].iter().find_map(|key| map.get(*key).and_then(Value::as_str)).unwrap_or_default().trim().to_string(),
        _ => String::new(),
    }
}

/// Hands the team what was decided at the node's approval — in this session, or after a restart from
/// the wait's record (`waits::pick_up`).
pub(super) async fn team_apply(app: &tauri::AppHandle, link: &TeamLink, answer: &super::engine::WaitAnswer) -> Result<(), String> {
    use crate::commands::team_cmd;
    let db = app.state::<Db>();
    if link.pending == "gate" {
        team_cmd::decide(&db, &link.team_run, answer.decision == "approved", &comment_of(answer)).await?;
    } else if let Some(message_id) = link.pending.strip_prefix("question:") {
        let reply = match comment_of(answer) {
            reply if !reply.is_empty() => reply,
            _ if answer.decision == "rejected" => "No. Sigue sin eso.".to_string(),
            _ => "Decide tú con lo que sabes y sigue.".to_string(),
        };
        team_cmd::answer_question(&db, message_id, &reply).await?;
    } else {
        return Ok(());
    }
    team_changed(app, &link.team_run);
    Ok(())
}

/// Stops the team run a flow run's node follows, when that flow run is stopped.
pub(super) async fn team_abort(app: &tauri::AppHandle, team_run: &str) {
    let _ = crate::commands::team_cmd::team_control(app.clone(), team_run.to_string(), "abort".into()).await;
}

/// Watches a team run on behalf of the node's «team» wait, and ends the wait when the node has
/// something to do. Started with the wait, and again at launch for a wait the last session left open.
pub(super) fn watch_team(app: tauri::AppHandle, flow_run: String, node_id: String, team_run: String, decide_in_flow: bool) {
    tauri::async_runtime::spawn(async move {
        crate::runner::kick(&app, &team_run);
        let mut seen = false;
        let mut tries = 0;
        loop {
            tokio::time::sleep(TEAM_POLL).await;
            let open = flow_db(&app, |conn| crate::db::flow_run_queries::waits_of_run(conn, &flow_run))
                .ok()
                .and_then(|waits| waits.into_iter().find(|wait| wait.node_id == node_id && wait.kind == "team" && wait.decided_at.is_none()));
            let Some(wait) = open else {
                tries += 1;
                // Not open yet (the node is about to ask), or settled: either way not ours to keep after a while.
                if seen || tries > 10 {
                    return;
                }
                continue;
            };
            seen = true;
            let ready = match team_state_of(&app, &team_run) {
                Ok(Some(state)) => needs_the_node(&state, decide_in_flow),
                // The team run was deleted in Agents: the node finds out when it runs again.
                Ok(None) => true,
                Err(_) => false,
            };
            if ready {
                let _ = super::waits::settle_from(&app, &wait.id, "resumed", "team");
                return;
            }
        }
    });
}

/// At launch: a «team» wait the last session left open gets its watcher back.
pub(super) fn rewatch(app: &tauri::AppHandle, wait: &crate::db::flow_run_queries::FlowWaitRow) {
    if let Some(link) = load_link(app, &wait.flow_id, &wait.run_id, &wait.node_id) {
        watch_team(app.clone(), wait.run_id.clone(), wait.node_id.clone(), link.team_run, link.decide_in_flow);
    }
}

fn wait_request(request: &super::engine::TeamRequest, kind: &str, message: String, timeout: Option<Duration>) -> super::engine::WaitRequest {
    super::engine::WaitRequest {
        node_id: request.node_id.clone(),
        node_name: request.node_name.clone(),
        kind: kind.into(),
        message,
        timeout,
        inputs: Vec::new(),
        links: false,
    }
}

pub(super) async fn team_run(host: &AppHost, request: super::engine::TeamRequest, cancel: CancellationToken) -> Result<Value, String> {
    use crate::commands::team_cmd;
    let app = host.app.clone();
    let (flow, flow_run, node) = (host.flow_id.clone(), host.run_id.clone(), request.node_id.clone());
    // A node run again after a restart follows the team run it started, never a second one.
    let earlier = load_link(&app, &flow, &flow_run, &node).filter(|link| team_state_of(&app, &link.team_run).ok().flatten().is_some());
    let mut link = match earlier {
        Some(link) => {
            host.log(&node, LogStream::Info, "Agents: picking up the team run this node started");
            link
        }
        None => {
            let db = app.state::<Db>();
            let repos = vec![team_cmd::RepoPick { project_id: request.project_id.clone(), target_branch: request.target_branch.trim().to_string() }];
            let title = nonblank(&request.title);
            let started = team_cmd::start_run(&db, host.workspace_id.clone(), request.team_id.clone(), request.goal.clone(), title, repos, None, None).await?;
            team_changed(&app, &started.run.id);
            host.log(&node, LogStream::Info, &format!("Agents: team «{}» started «{}»", started.run.team_name, started.run.title));
            if !request.wait {
                return Ok(team_summary(&started));
            }
            let link = TeamLink { team_run: started.run.id.clone(), decide_in_flow: request.decide_in_flow, pending: String::new() };
            save_link(&app, &flow, &flow_run, &node, Some(&link));
            link
        }
    };

    let finish = |result: Result<Value, String>| {
        save_link(&app, &flow, &flow_run, &node, None);
        result
    };
    loop {
        if cancel.is_cancelled() {
            team_abort(&app, &link.team_run).await;
            return finish(Err(ai_runs::CANCELLED_MARKER.to_string()));
        }
        let Some(state) = team_state_of(&app, &link.team_run)? else {
            return finish(Err("The team run was deleted from Agents".to_string()));
        };
        match state.run.status.as_str() {
            "done" => return finish(Ok(team_summary(&state))),
            "failed" | "aborted" => {
                let reason = state.run.last_reason.trim();
                return finish(Err(if reason.is_empty() {
                    format!("The team run ended {} in Agents", state.run.status)
                } else {
                    format!("The team run ended {} in Agents: {reason}", state.run.status)
                }));
            }
            _ => {}
        }
        let ask = if !link.decide_in_flow {
            None
        } else if let Some(question) = open_question(&state) {
            let mut text = format!("{} pregunta:\n{}", question.from_name, question.body);
            if !question.options.is_empty() {
                text.push_str(&format!("\n\nOpciones: {}", question.options.join(" · ")));
            }
            text.push_str("\n\nEscribe tu respuesta y apruébala. Sin respuesta, el equipo decide con lo que sabe.");
            Some((format!("question:{}", question.id), text))
        } else if state.run.status == "gated" {
            let what = match state.run.gate.as_str() {
                "plan" => "aprobar el plan",
                "merge" => "integrar el trabajo en la rama destino",
                gate if gate.starts_with("stuck") => "darle más rondas al equipo",
                _ => "aprobar una tarea",
            };
            let mut text = format!("El equipo «{}» espera para {what}.", state.run.team_name);
            if !state.run.gate_note.trim().is_empty() {
                text.push_str(&format!("\n\n{}", state.run.gate_note.trim()));
            }
            Some(("gate".to_string(), text))
        } else {
            None
        };
        let answered = match ask {
            Some((pending, text)) => {
                link.pending = pending;
                save_link(&app, &flow, &flow_run, &node, Some(&link));
                RunHost::wait_for(host, wait_request(&request, "approval", text, request.wait_timeout), cancel.clone()).await
            }
            None => {
                // The team works: the node waits on a record, so a restart does not lose it.
                link.pending.clear();
                save_link(&app, &flow, &flow_run, &node, Some(&link));
                watch_team(app.clone(), flow_run.clone(), node.clone(), link.team_run.clone(), link.decide_in_flow);
                let text = format!("El equipo «{}» trabaja en «{}».", state.run.team_name, state.run.title);
                RunHost::wait_for(host, wait_request(&request, "team", text, None), cancel.clone()).await
            }
        };
        let answer = match answered {
            Ok(answer) => answer,
            Err(error) => {
                if cancel.is_cancelled() {
                    team_abort(&app, &link.team_run).await;
                    return finish(Err(ai_runs::CANCELLED_MARKER.to_string()));
                }
                return finish(Err(error));
            }
        };
        if answer.decision == "expired" {
            return finish(Err("Nobody decided before the time limit — the team run stays waiting in Agents".to_string()));
        }
        if !link.pending.is_empty() {
            team_apply(&app, &link, &answer).await?;
            link.pending.clear();
        }
    }
}

fn chain_summary(detail: &crate::db::models::ChainDetail) -> Value {
    json!({
        "chainId": detail.chain.id,
        "title": detail.chain.title,
        "status": detail.chain.status,
        "steps": detail.steps.iter().map(|step| json!({
            "index": step.step_index,
            "agent": step.agent_name,
            "status": step.status,
            "output": step.output_text,
            "error": step.last_error,
        })).collect::<Vec<_>>(),
        "output": detail.steps.iter().rev().find(|step| !step.output_text.trim().is_empty()).map(|step| step.output_text.clone()),
    })
}

/// Against the real CLIs, so ignored by default — and it spends a little real quota: one short
/// structured answer per installed CLI, on the cheapest model where there is a choice. Run with
/// `CODEFLOW_LIVE_FLOWS=1 cargo test --lib flows::ai_host::live -- --ignored --nocapture`, or name
/// the CLIs (`CODEFLOW_LIVE_FLOWS=claude,codex`).
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_team_node_is_woken_only_for_what_it_handles() {
        let mut state = crate::team::RunState::default();
        state.run.status = "running".into();
        assert!(!needs_the_node(&state, true));
        state.run.status = "gated".into();
        assert!(needs_the_node(&state, true));
        assert!(!needs_the_node(&state, false), "approvals stay in Agents when the node does not decide them");
        state.run.status = "running".into();
        state.messages.push(crate::team::Message { kind: "question".into(), to_id: "user".into(), ..Default::default() });
        assert!(needs_the_node(&state, true));
        state.messages[0].answered_at = "2026-11-04T10:00:00Z".into();
        assert!(!needs_the_node(&state, true));
        state.run.status = "done".into();
        assert!(needs_the_node(&state, false), "the end always wakes it");
        let link = TeamLink { team_run: "r1".into(), decide_in_flow: true, pending: "question:m1".into() };
        let back: TeamLink = serde_json::from_value(serde_json::to_value(&link).unwrap()).unwrap();
        assert_eq!(back.pending.strip_prefix("question:"), Some("m1"));
    }

    #[test]
    fn settings_key_goes_only_to_the_server_settings_names() {
        let own = "http://127.0.0.1:11434";
        assert!(is_settings_server("", own));
        assert!(is_settings_server("  ", own));
        assert!(is_settings_server("http://127.0.0.1:11434/", own));
        assert!(!is_settings_server("https://third-party.example/v1", own));
        assert!(!is_settings_server("http://127.0.0.1:11435", own));
    }

    #[test]
    fn a_prompt_counted_past_the_nodes_window_is_refused_and_an_estimate_never_is() {
        use crate::hybrid::budget::Sent;
        assert!(over_window(Sent::Exact(7_000), 8_192, 2_048).is_some(), "7,000 + 2,048 for the answer > 8,192");
        assert!(over_window(Sent::Exact(5_000), 8_192, 2_048).is_none());
        assert!(over_window(Sent::Estimate(9_000), 8_192, 2_048).is_none(), "the estimate runs high: the server decides");
    }

    #[test]
    fn an_answer_to_a_prompt_the_server_cut_is_not_passed_on() {
        use crate::hybrid::budget::Sent;
        // Ollama handed more than num_ctx keeps exactly num_ctx.
        let refusal = cut_prompt(Sent::Estimate(10_000), Some(8_192), 8_192).expect("cut");
        assert!(refusal.contains("8192 of 10000"), "{refusal}");
        assert!(cut_prompt(Sent::Exact(3_000), Some(3_020), 8_192).is_none());
    }
}

#[cfg(test)]
mod live {
    use std::time::Instant;

    use serde_json::json;

    fn wanted(provider: &str) -> bool {
        match std::env::var("CODEFLOW_LIVE_FLOWS") {
            Ok(value) if value == "1" || value == "all" => true,
            Ok(value) => value.split(',').any(|name| name.trim() == provider),
            Err(_) => false,
        }
    }

    #[tokio::test]
    #[ignore]
    async fn every_installed_cli_answers_to_a_schema() {
        let schema = crate::flows::schema::from_fields(&json!([
            {"name": "n", "type": "integer"},
            {"name": "color", "type": "enum", "options": "rojo, verde"},
        ]))
        .unwrap();
        let schema_text = schema.to_string();
        let prompt = format!(
            "Responde con n = 7 y color = verde.\n\nResponde ÚNICAMENTE con un objeto JSON que cumpla este JSON Schema — \
             sin texto antes ni después y sin bloque de código:\n{}",
            serde_json::to_string_pretty(&schema).unwrap()
        );
        let dir = std::env::temp_dir().join(format!("cf-flows-live-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let cwd = dir.to_string_lossy().into_owned();
        let mut failures = Vec::new();
        for provider in super::CLI_PROVIDERS {
            if !wanted(provider) {
                continue;
            }
            let engine = crate::ai::engine_for(provider);
            let binary = engine.default_binary();
            if crate::ai::find_on_path(binary).is_none() {
                eprintln!("{provider}: not installed");
                continue;
            }
            let model = if *provider == "claude" { "claude-haiku-4-5-20251001" } else { "" };
            let turn = crate::ai::FlowTurn {
                message: &prompt,
                data: "",
                system_prompt: None,
                session_id: None,
                cwd: Some(&cwd),
                can_edit: false,
                allowed_tools: &[],
                effort: None,
                json_schema: Some(&schema_text),
                app_mcp: Vec::new(),
                mcp_block: Vec::new(),
                text_only: false,
            };
            let started = Instant::now();
            match crate::ai::flow_turn(&*engine, binary, model, turn).await {
                Ok(run) => {
                    let mut object = crate::flows::schema::answer_object(&run.text);
                    if let Some(object) = &mut object {
                        crate::flows::schema::settle(object, &schema);
                    }
                    let problems = match &object {
                        Some(object) => crate::flows::schema::validate(object, &schema),
                        None => vec!["the answer is not a JSON object".to_string()],
                    };
                    eprintln!(
                        "{provider}: model={:?} {:.1}s session={:?} usage={:?}\n  text={:?}\n  problems={problems:?}",
                        run.model,
                        started.elapsed().as_secs_f64(),
                        run.session_id,
                        run.usage,
                        run.text.chars().take(300).collect::<String>(),
                    );
                    if !problems.is_empty() || object.as_ref().map(|o| o["n"] != 7).unwrap_or(true) {
                        failures.push(format!("{provider}: {problems:?} — {}", run.text));
                    }
                }
                Err(error) => {
                    eprintln!("{provider}: ERROR {error}");
                    failures.push(format!("{provider}: {error}"));
                }
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
        assert!(failures.is_empty(), "{failures:#?}");
    }
}
