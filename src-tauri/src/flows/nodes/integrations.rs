//! CodeFlow's own features as nodes: pull requests, pipelines, notes, the Reviewer, opening things,
//! a visible terminal, the clipboard, the reading voice and the Llavero.
//!
//! Each one is the app's own operation (`flows::app_ops`) — a pull request is created by the same
//! command the PR form calls — so the node decides only what to ask and how to read the answer.

use std::time::Duration;

use serde_json::{json, Value};

use super::{flag, number, pairs, text, NodeCtx, NodeError};
use crate::flows::engine::LogStream;
use crate::flows::run::{Item, Ports};
use crate::flows::value::set_path;

pub async fn execute(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    match ctx.node.type_id.as_str() {
        "files.pr" => pull_request(ctx).await,
        "files.pipeline" => pipeline(ctx).await,
        "app.note" => note(ctx).await,
        "app.reviewer" => reviewer(ctx).await,
        "app.open" | "app.terminal" => window(ctx).await,
        "app.clipboard" => clipboard(ctx).await,
        "app.say" => say(ctx).await,
        "app.vault" => vault(ctx).await,
        "app.apiRequest" => api_request(ctx).await,
        "app.apiCollection" => api_collection(ctx).await,
        "app.diagram" => diagram(ctx).await,
        "app.story" => story(ctx).await,
        "app.aiUsage" => ai_usage(ctx).await,
        "app.runData" => run_data(ctx).await,
        other => Err(NodeError::failed(format!("No executor for {other}"))),
    }
}

fn failure(error: String) -> NodeError {
    if error.starts_with(crate::ai_runs::CANCELLED_MARKER) {
        NodeError::Cancelled
    } else {
        NodeError::Failed(error)
    }
}

async fn call(ctx: &NodeCtx, op: &str, args: Value) -> Result<Value, NodeError> {
    ctx.run.host.app_call(op, args, ctx.cancel.clone()).await.map_err(failure)
}

fn need_project(params: &Value) -> Result<String, NodeError> {
    let project = text(params, "project");
    if project.trim().is_empty() {
        return Err(NodeError::failed("Choose the repository"));
    }
    Ok(project.trim().to_string())
}

fn base(ctx: &NodeCtx, index: usize) -> Value {
    ctx.items().get(index).map(|item| item.json.clone()).filter(Value::is_object).unwrap_or_else(|| json!({}))
}

fn wrap(ctx: &NodeCtx, index: usize, json: Value) -> Item {
    if ctx.items().is_empty() {
        Item::new(json)
    } else {
        Item::paired(json, index)
    }
}

/// The branch a repository has checked out.
fn current_branch(ctx: &NodeCtx, project: &str) -> Option<String> {
    let path = ctx.run.host.project_path(project).ok()?;
    let repo = git2::Repository::open(path).ok()?;
    let head = repo.head().ok()?;
    head.shorthand().ok().map(str::to_string)
}

// ---------------------------------------------------------------------------------- API client

/// A saved request of the API client, per item (or once): its `{{…}}` filled from the node's
/// variables first, sent by the API client itself (`api.request` → the window, `flows::bridge`).
async fn api_request(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let once = text(&ctx.params, "runFor") == "once";
    let resolved = if once { vec![ctx.resolve_once().await?] } else { ctx.resolve_each().await? };
    let mut out = Vec::with_capacity(resolved.len());
    for (index, params) in resolved.iter().enumerate() {
        let request = text(params, "request");
        if request.trim().is_empty() {
            return Err(NodeError::failed("Choose the request"));
        }
        let variables: serde_json::Map<String, Value> = pairs(params, "variables").into_iter().map(|(k, v)| (k, Value::String(v))).collect();
        let answer = call(
            ctx,
            "api.request",
            json!({"requestId": request.trim(), "environmentId": text(params, "environment"), "variables": variables}),
        )
        .await?;
        let status = answer.get("status").and_then(Value::as_u64).unwrap_or(0);
        if flag(params, "failOnStatus") && status >= 400 {
            return Err(NodeError::failed(format!("The request answered {status} {}", answer.get("statusText").and_then(Value::as_str).unwrap_or_default())));
        }
        let failed = answer.get("testsFailed").and_then(Value::as_u64).unwrap_or(0);
        if flag(params, "failOnTests") && failed > 0 {
            return Err(NodeError::failed(format!("{failed} of the request's tests failed")));
        }
        out.push(if once { Item::new(answer) } else { wrap(ctx, index, answer) });
    }
    Ok(vec![out])
}

// ------------------------------------------------------------------------------------ pull request

async fn pull_request(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = ctx.resolve_each().await?;
    let mut out = Vec::new();
    for (index, params) in resolved.iter().enumerate() {
        let project = need_project(params)?;
        let operation = text(params, "operation");
        if matches!(operation.as_str(), "comment" | "merge") && text(params, "prId").trim().is_empty() {
            return Err(NodeError::failed("Say which pull request — its number (the \"prId\" or \"id\" a pull-request node gives)"));
        }
        let mut answer = match operation.as_str() {
            "comment" => call(ctx, "pr.comment", json!({"projectId": project, "prId": params.get("prId"), "body": text(params, "body")})).await?,
            "merge" => {
                let method = text(params, "mergeMethod");
                call(
                    ctx,
                    "pr.merge",
                    json!({
                        "projectId": project,
                        "prId": params.get("prId"),
                        "method": if method.is_empty() { "merge".into() } else { method },
                        "deleteSourceBranch": flag(params, "deleteSourceBranch"),
                    }),
                )
                .await?
            }
            _ => {
                let title = text(params, "title");
                if title.trim().is_empty() {
                    return Err(NodeError::failed("Write the pull request's title"));
                }
                let source = {
                    let written = text(params, "sourceBranch");
                    if written.trim().is_empty() {
                        current_branch(ctx, &project).ok_or_else(|| NodeError::failed("Write the source branch"))?
                    } else {
                        written.trim().to_string()
                    }
                };
                let target = {
                    let written = text(params, "targetBranch");
                    if written.trim().is_empty() { "main".to_string() } else { written.trim().to_string() }
                };
                let created = call(
                    ctx,
                    "pr.create",
                    json!({
                        "projectId": project,
                        "title": title.trim(),
                        "description": text(params, "description"),
                        "source": source,
                        "target": target,
                        "draft": flag(params, "draft"),
                        "workItems": work_item_ids(params),
                    }),
                )
                .await?;
                ctx.log(LogStream::Info, &format!("Pull request opened: {source} → {target}"));
                created
            }
        };
        // The `prId` every pull-request node's item carries: the one opened, or the one merged.
        if let Some(id) = answer.get("id").or_else(|| answer.pointer("/pr/id")).cloned() {
            if let Value::Object(map) = &mut answer {
                map.entry("prId").or_insert(id);
            }
        }
        out.push(wrap(ctx, index, answer));
    }
    Ok(vec![out])
}

// ---------------------------------------------------------------------------------------- pipeline

fn still_moving(status: &str) -> bool {
    matches!(status, "queued" | "running")
}

async fn pipeline(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let params = ctx.resolve_once().await?;
    let project = need_project(&params)?;
    match text(&params, "operation").as_str() {
        "" | "launch" => start_pipeline(ctx, &params, &project).await,
        operation => {
            let run_id = text(&params, "runId").trim().to_string();
            if run_id.is_empty() {
                return Err(NodeError::failed("Say which run — its id, as the start or the pipeline trigger gave it"));
            }
            match operation {
                "status" => {
                    let detail = call(ctx, "pipeline.detail", json!({"projectId": project, "runId": run_id})).await?;
                    Ok(vec![vec![Item::new(run_summary(&run_id, &detail))]])
                }
                "waitRun" => wait_for_run(ctx, &params, &project, &run_id, Value::Null, None).await,
                "jobLogs" => job_logs(ctx, &params, &project, &run_id).await,
                "artifacts" => artifacts(ctx, &params, &project, &run_id).await,
                other => Err(NodeError::failed(format!("Unknown operation {other}"))),
            }
        }
    }
}

/// A run as the flow reads it: where it is, and its jobs.
fn run_summary(run_id: &str, detail: &Value) -> Value {
    let jobs: Vec<Value> = detail
        .get("jobs")
        .and_then(Value::as_array)
        .map(|jobs| {
            jobs.iter()
                .map(|job| {
                    json!({
                        "id": job.get("id"),
                        "name": job.get("name"),
                        "stage": job.get("stage"),
                        "status": job.get("status"),
                        "startedAt": job.get("started_at"),
                        "finishedAt": job.get("finished_at"),
                        "url": job.get("web_url"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "runId": run_id,
        "status": detail.pointer("/run/status"),
        "url": detail.pointer("/run/web_url"),
        "ref": detail.pointer("/run/branch"),
        "jobs": jobs,
    })
}

/// The log of each job — the failed ones, or all — one item per job, ready for a model to read.
async fn job_logs(ctx: &NodeCtx, params: &Value, project: &str, run_id: &str) -> Result<Ports, NodeError> {
    let detail = call(ctx, "pipeline.detail", json!({"projectId": project, "runId": run_id})).await?;
    let only_failed = text(params, "jobs") != "allJobs";
    let max = number(params, "maxChars").unwrap_or(20_000.0).max(500.0) as u64;
    let mut out = Vec::new();
    for job in detail.get("jobs").and_then(Value::as_array).into_iter().flatten() {
        let status = job.get("status").and_then(Value::as_str).unwrap_or_default();
        if only_failed && status != "failed" {
            continue;
        }
        let log = call(
            ctx,
            "pipeline.log",
            json!({"projectId": project, "runId": run_id, "jobId": job.get("id"), "logRef": job.get("log_ref"), "maxChars": max}),
        )
        .await?;
        out.push(Item::new(json!({
            "runId": run_id,
            "jobId": job.get("id"),
            "job": job.get("name"),
            "status": status,
            "log": log.get("text"),
            "truncated": log.get("truncated"),
        })));
    }
    if out.is_empty() {
        ctx.log(LogStream::Info, if only_failed { "No job of the run failed" } else { "The run has no jobs" });
    }
    Ok(vec![out])
}

/// A run's artifacts — listed, and with `download`, saved as the zips the host serves.
async fn artifacts(ctx: &NodeCtx, params: &Value, project: &str, run_id: &str) -> Result<Ports, NodeError> {
    let list = call(ctx, "pipeline.artifacts", json!({"projectId": project, "runId": run_id})).await?;
    let download = flag(params, "download");
    let folder = text(params, "folder");
    if download && folder.trim().is_empty() {
        return Err(NodeError::failed("Choose the folder to save the artifacts in"));
    }
    let dir = super::expand_path(folder.trim());
    if download {
        std::fs::create_dir_all(&dir).map_err(|e| NodeError::failed(format!("{}: {e}", dir.display())))?;
    }
    let mut out = Vec::new();
    for artifact in list.as_array().into_iter().flatten() {
        let name = artifact.get("name").and_then(Value::as_str).unwrap_or("artifact");
        let mut item = json!({
            "runId": run_id,
            "id": artifact.get("id"),
            "name": name,
            "sizeBytes": artifact.get("size_bytes"),
            "expiresAt": artifact.get("expires_at"),
        });
        if download {
            let path = dir.join(crate::ci::artifact_file_name(name));
            let saved = call(
                ctx,
                "pipeline.artifactDownload",
                json!({"projectId": project, "runId": run_id, "artifactId": artifact.get("id"), "destination": path.to_string_lossy()}),
            )
            .await?;
            item["path"] = json!(path.to_string_lossy());
            item["bytes"] = saved.get("bytes").cloned().unwrap_or(Value::Null);
        }
        out.push(Item::new(item));
    }
    Ok(vec![out])
}

async fn start_pipeline(ctx: &NodeCtx, params: &Value, project: &str) -> Result<Ports, NodeError> {
    let params = params.clone();
    let project = project.to_string();
    let reference = {
        let written = text(&params, "ref");
        if written.trim().is_empty() { current_branch(ctx, &project).unwrap_or_else(|| "main".into()) } else { written.trim().to_string() }
    };
    let inputs: serde_json::Map<String, Value> = pairs(&params, "inputs").into_iter().map(|(k, v)| (k, Value::String(v))).collect();
    let variables: Vec<Value> = pairs(&params, "variables").into_iter().map(|(key, value)| json!({"key": key, "value": value})).collect();
    let started = call(
        ctx,
        "pipeline.start",
        json!({"projectId": project, "definitionId": text(&params, "definitionId"), "ref": reference, "inputs": inputs, "variables": variables}),
    )
    .await?;
    let run_id = started.get("run_id").and_then(Value::as_str).map(str::to_string);
    let url = started.get("web_url").cloned().unwrap_or(Value::Null);
    ctx.log(LogStream::Info, &format!("Pipeline started on {reference}"));
    let first = || -> Vec<Vec<Item>> { vec![vec![Item::new(json!({"runId": run_id, "url": url, "status": "queued", "ref": reference}))]] };
    if !flag(&params, "waitEnd") {
        return Ok(first());
    }
    let Some(run_id) = run_id.clone() else {
        ctx.log(LogStream::Info, "The host did not say which run it started, so the node cannot wait for it");
        return Ok(first());
    };
    wait_for_run(ctx, &params, &project, &run_id, url, Some(reference)).await
}

/// Follows a run until it ends (or the node's time limit), every 15 s.
async fn wait_for_run(ctx: &NodeCtx, params: &Value, project: &str, run_id: &str, url: Value, reference: Option<String>) -> Result<Ports, NodeError> {
    let limit = Duration::from_secs_f64(number(params, "timeoutMin").unwrap_or(60.0).clamp(1.0, 24.0 * 60.0) * 60.0);
    let deadline = tokio::time::Instant::now() + limit;
    let mut last_status = String::new();
    loop {
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(15)) => {}
            _ = ctx.cancel.cancelled() => return Err(NodeError::Cancelled),
        }
        let detail = call(ctx, "pipeline.detail", json!({"projectId": project, "runId": run_id})).await?;
        let status = detail.pointer("/run/status").and_then(Value::as_str).unwrap_or_default().to_string();
        if status != last_status {
            ctx.log(LogStream::Info, &format!("Pipeline {status}"));
            last_status = status.clone();
        }
        if !still_moving(&status) {
            let mut result = run_summary(run_id, &detail);
            if !url.is_null() {
                result["url"] = url.clone();
            }
            if let Some(reference) = &reference {
                result["ref"] = json!(reference);
            }
            if matches!(status.as_str(), "failed" | "cancelled") && flag(params, "failOnFailure") {
                return Err(NodeError::failed(format!("The pipeline ended {status}")));
            }
            return Ok(vec![vec![Item::new(result)]]);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(NodeError::failed(format!("The pipeline was still {status} after the time limit")));
        }
    }
}

// -------------------------------------------------------------------------------------------- note

async fn note(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = ctx.resolve_each().await?;
    let mut out = Vec::new();
    for (index, params) in resolved.iter().enumerate() {
        let content = text(params, "content");
        let operation = text(params, "operation");
        let chosen = || {
            let note = text(params, "note");
            if note.trim().is_empty() {
                Err(NodeError::failed("Choose the note"))
            } else {
                Ok(note.trim().to_string())
            }
        };
        match operation.as_str() {
            "noteSearch" => {
                let found = call(
                    ctx,
                    "note.search",
                    json!({"query": text(params, "noteQuery"), "tag": text(params, "noteTagFilter"), "max": number(params, "maxResults").unwrap_or(20.0)}),
                )
                .await?;
                for note in found.as_array().cloned().unwrap_or_default() {
                    out.push(wrap(ctx, index, note));
                }
                continue;
            }
            "noteRead" => {
                let note = call(ctx, "note.read", json!({"noteId": chosen()?})).await?;
                let mut json = base(ctx, index);
                set_path(&mut json, "note", note);
                out.push(wrap(ctx, index, json));
                continue;
            }
            "noteReplace" => {
                let note = call(ctx, "note.replace", json!({"noteId": chosen()?, "content": content})).await?;
                let note = if flag(params, "noteTidy") { tidy_note(&note) } else { note };
                let mut json = base(ctx, index);
                set_path(&mut json, "note", note);
                out.push(wrap(ctx, index, json));
                continue;
            }
            _ => {}
        }
        let answer = if operation == "addToEnd" {
            let note = text(params, "note");
            if note.trim().is_empty() {
                return Err(NodeError::failed("Choose the note to add to"));
            }
            call(ctx, "note.append", json!({"noteId": note.trim(), "content": content})).await?
        } else {
            let english = ctx.run.locale.starts_with("en");
            let title = text(params, "title");
            let title = if title.trim().is_empty() { if english { "Note from a flow" } else { "Nota de un flujo" }.to_string() } else { title };
            // A book at the root of Notes, by name (made the first time) — the flows' own one unless named.
            let book = text(params, "noteBook");
            let book = if book.trim().is_empty() { if english { "Flows" } else { "Flujos" }.to_string() } else { book.trim().to_string() };
            call(ctx, "note.create", json!({"title": title, "content": content, "tags": note_tags(&text(params, "tags")), "bookName": book})).await?
        };
        let answer = if flag(params, "noteTidy") { tidy_note(&answer) } else { answer };
        let mut json = base(ctx, index);
        set_path(&mut json, "note", answer);
        out.push(wrap(ctx, index, json));
    }
    Ok(vec![out])
}

/// A written note as reading one gives it (`app_ops::note_json`, minus the body): camelCase, `tags` as a
/// list — the stored row (`NoteMeta`) is snake_case with `tags` as JSON text, which an expression had
/// to parse. Behind «noteTidy» (on for new nodes) so a saved flow's `$json.note.book_id` keeps working.
fn tidy_note(meta: &Value) -> Value {
    let get = |key: &str| meta.get(key).cloned().unwrap_or(Value::Null);
    let tags = match meta.get("tags") {
        Some(Value::String(stored)) => serde_json::from_str::<Value>(stored).unwrap_or_else(|_| json!([])),
        Some(list @ Value::Array(_)) => list.clone(),
        _ => json!([]),
    };
    json!({
        "id": get("id"),
        "title": get("title"),
        "tags": tags,
        "bookId": get("book_id"),
        "excerpt": get("excerpt"),
        "wordCount": get("word_count"),
        "createdAt": get("created_at"),
        "updatedAt": get("updated_at"),
    })
}

/// Comma-separated tags as the notes table stores them: a JSON array, each one trimmed, without a
/// leading `#`, lower-cased and hyphenated — what `lib/notes/tags.ts` writes.
fn note_tags(raw: &str) -> String {
    let mut tags: Vec<String> = Vec::new();
    for tag in raw.split(',') {
        let tag = tag.trim().trim_start_matches('#').trim().to_lowercase();
        let tag = tag.split_whitespace().collect::<Vec<_>>().join("-");
        let tag = tag.trim_matches('-').to_string();
        if !tag.is_empty() && !tags.contains(&tag) {
            tags.push(tag);
        }
    }
    serde_json::to_string(&tags).unwrap_or_else(|_| "[]".into())
}

// ---------------------------------------------------------------------------------------- reviewer

async fn reviewer(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let params = ctx.resolve_once().await?;
    let project = need_project(&params)?;
    let answer = call(
        ctx,
        "reviewer.run",
        json!({
            "projectId": project,
            "nodeId": ctx.node.id,
            "prepare": text(&params, "prepare"),
            "build": text(&params, "build"),
            "test": text(&params, "test"),
            "exclusions": text(&params, "exclusions"),
        }),
    )
    .await?;
    let mut answer = answer;
    let gate = reviewer_gate(&answer);
    if flag(&params, "failOnGate") && matches!(gate.as_deref().map(str::to_ascii_lowercase).as_deref(), Some("error" | "failed" | "red")) {
        return Err(NodeError::failed("The Quality Gate failed"));
    }
    // What a flow branches on, at the top: how the run ended and the gate's word (`OK`, `ERROR`, `NONE`).
    if let Value::Object(map) = &mut answer {
        let status = map.get("summary").and_then(|s| s.get("status")).cloned().unwrap_or(Value::Null);
        map.entry("status").or_insert(status);
        map.entry("gate").or_insert(gate.map_or(Value::Null, Value::String));
    }
    Ok(vec![vec![Item::new(answer)]])
}

/// The Quality Gate's status of a Reviewer run: `summary.gate.status` (`OK` · `ERROR` · `NONE`). The
/// gate is an object — reading it as a string, as this node once did, never saw a failed gate.
fn reviewer_gate(answer: &Value) -> Option<String> {
    let gate = answer.pointer("/summary/gate")?;
    gate.get("status").and_then(Value::as_str).or_else(|| gate.as_str()).map(str::to_string)
}

// ------------------------------------------------------------------------------ open and terminal

async fn window(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let params = ctx.resolve_once().await?;
    let op = if ctx.node.type_id == "app.open" { "app.open" } else { "app.terminal" };
    let args = if op == "app.open" {
        let target = text(&params, "openTarget");
        if target.trim().is_empty() {
            return Err(NodeError::failed("Write what to open"));
        }
        json!({"kind": text(&params, "openKind"), "target": target.trim()})
    } else {
        let command = text(&params, "command");
        let project = text(&params, "project");
        let folder = if project.trim().is_empty() {
            super::files::expand(&text(&params, "cwd")).to_string_lossy().into_owned()
        } else {
            ctx.run.host.project_path(project.trim()).map_err(NodeError::Failed)?
        };
        json!({"command": command, "cwd": folder, "projectId": project.trim(), "title": ctx.node.name})
    };
    call(ctx, op, args).await?;
    Ok(vec![ctx.passthrough()])
}

// --------------------------------------------------------------------------------------- clipboard

async fn clipboard(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let params = ctx.resolve_once().await?;
    let content = match params.get("text") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => serde_json::to_string_pretty(other).unwrap_or_default(),
    };
    let length = content.chars().count();
    tokio::task::spawn_blocking(move || crate::clipboard_text::copy_to_clipboard(&content))
        .await
        .map_err(|e| NodeError::failed(e.to_string()))?
        .map_err(NodeError::Failed)?;
    ctx.log(LogStream::Info, &format!("Copied {length} characters"));
    Ok(vec![ctx.passthrough()])
}

// ------------------------------------------------------------------------------------------- voice

/// «Decir en voz alta»: each item's text said by the app's reading voice (Settings › Voz y sonido)
/// on the user's speaker, one after another — in the language it is written in, or the one the node
/// fixes. It keeps quiet over a meeting being recorded or a dictation, as the voice does; what it
/// did lands in the item's `target` (`said`, `skipped`, `language`, `durationMs`).
async fn say(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = ctx.resolve_each().await?;
    let target = match ctx.param_str("target") {
        written if written.trim().is_empty() => "speech".to_string(),
        written => written.trim().to_string(),
    };
    let language = ctx.param_str("sayLanguage");
    let wait = !matches!(ctx.params.get("sayWait"), Some(Value::Bool(false)));
    let mut out = Vec::with_capacity(resolved.len());
    for (index, params) in resolved.iter().enumerate() {
        let said = text(params, "sayText");
        if said.trim().is_empty() {
            return Err(NodeError::failed("There is no text to say"));
        }
        let answer = call(ctx, "speech.say", json!({"text": said, "language": language, "wait": wait})).await?;
        match answer.get("skipped").and_then(Value::as_str) {
            Some("meeting") => ctx.log(LogStream::Info, "Kept quiet: a meeting is being recorded"),
            Some(_) => ctx.log(LogStream::Info, "Kept quiet: a dictation is under way"),
            None => {}
        }
        let mut json = base(ctx, index);
        set_path(&mut json, &target, answer);
        out.push(wrap(ctx, index, json));
    }
    Ok(vec![out])
}

// ------------------------------------------------------------------------------------------- vault

fn register_secrets(host: &dyn crate::flows::engine::RunHost, value: &Value) {
    match value {
        Value::String(text) => host.secret_used(text),
        Value::Number(number) => host.secret_used(&number.to_string()),
        Value::Array(list) => list.iter().for_each(|entry| register_secrets(host, entry)),
        Value::Object(map) => map.values().for_each(|entry| register_secrets(host, entry)),
        _ => {}
    }
}

async fn vault(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let item = ctx.param_str("item");
    if item.trim().is_empty() {
        return Err(NodeError::failed("Choose the Llavero item"));
    }
    let value = if ctx.param_str("vaultValue") == "vaultTotp" {
        // The code of the moment and how long it lasts — the seed never leaves the Llavero.
        let answer = call(ctx, "vault.totp", json!({"itemId": item.trim()})).await?;
        json!({"code": answer.get("code").cloned().unwrap_or(Value::Null), "secondsRemaining": answer.get("secondsRemaining").cloned().unwrap_or(Value::Null)})
    } else {
        let answer = call(ctx, "vault.read", json!({"itemId": item.trim(), "field": ctx.param_str("itemField")})).await?;
        answer.get("value").cloned().unwrap_or(Value::Null)
    };
    // Kept out of everything this run stores — its data files and its log: every text and number in it, whatever the shape
    // (a card number is a number; an item with no «password» comes back whole, as an object).
    register_secrets(&*ctx.run.host, &value);
    let target = {
        let written = ctx.param_str("target");
        if written.trim().is_empty() { "secret".to_string() } else { written.trim().to_string() }
    };
    let count = ctx.items().len().max(1);
    let mut out = Vec::with_capacity(count);
    for index in 0..count {
        let mut json = base(ctx, index);
        set_path(&mut json, &target, value.clone());
        out.push(wrap(ctx, index, json));
    }
    Ok(vec![out])
}

// ------------------------------------------------------------------------------ API collection

/// A whole collection of the API client, in the runner's order, with the scopes carried from one
/// request to the next (`api.collection` → the window).
async fn api_collection(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let collection = ctx.param_str("apiCollection");
    if collection.trim().is_empty() {
        return Err(NodeError::failed("Choose the collection"));
    }
    let params = ctx.resolve_once().await?;
    let variables: serde_json::Map<String, Value> = pairs(&params, "variables").into_iter().map(|(k, v)| (k, Value::String(v))).collect();
    let answer = call(
        ctx,
        "api.collection",
        json!({
            "collectionId": collection.trim(),
            "environmentId": text(&params, "environment"),
            "variables": variables,
            "stopOnFailure": flag(&params, "stopOnFailure"),
            "delayMs": number(&params, "delayMs").unwrap_or(0.0).clamp(0.0, 60_000.0) as u64,
        }),
    )
    .await?;
    // Passed, failed and skipped add up to the total: after a stop on failure the rest never ran,
    // and counting them as passed made "9 of 10 passed" out of one success.
    let count = |key: &str| answer.get(key).and_then(Value::as_u64).unwrap_or(0);
    let (passed, total, skipped) = (count("passed"), count("total"), count("skipped"));
    let not_run = if skipped > 0 { format!(", {skipped} not run after a failure") } else { String::new() };
    ctx.log(LogStream::Info, &format!("{passed} of {total} requests passed{not_run}"));
    if text(&params, "collectionOutput") == "collectionSummary" {
        let mut summary = answer.clone();
        if let Some(results) = summary.get_mut("results").and_then(Value::as_array_mut) {
            for row in results.iter_mut() {
                if let Value::Object(map) = row {
                    map.remove("body");
                    map.remove("bodyBase64");
                    map.remove("headers");
                }
            }
        }
        return Ok(vec![vec![Item::new(summary)]]);
    }
    let rows = answer.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    Ok(vec![rows.into_iter().map(Item::new).collect()])
}

// ----------------------------------------------------------------------------------------- diagram

async fn diagram(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = ctx.resolve_each().await?;
    let mut out = Vec::with_capacity(resolved.len());
    for (index, params) in resolved.iter().enumerate() {
        let answer = if text(params, "diagramOp") == "diagramRead" {
            call(ctx, "diagram.read", json!({"title": text(params, "title")})).await?
        } else {
            let format = match text(params, "diagramFormat").as_str() {
                "fmtDrawio" => "drawio",
                "fmtExcalidraw" => "excalidraw",
                _ => "dbml",
            };
            call(ctx, "diagram.save", json!({"title": text(params, "title"), "format": format, "content": text(params, "content")})).await?
        };
        let mut json = base(ctx, index);
        set_path(&mut json, "diagram", answer);
        out.push(wrap(ctx, index, json));
    }
    Ok(vec![out])
}

// ----------------------------------------------------------------------------- stories and wiki

async fn story(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let engine: crate::flows::engine::EngineChoice =
        ctx.params.get("engine").cloned().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    let resolved = ctx.resolve_each().await?;
    let mut out = Vec::with_capacity(resolved.len());
    for (index, params) in resolved.iter().enumerate() {
        let common = json!({"provider": engine.provider, "model": engine.model});
        let answer = match text(params, "storyOp").as_str() {
            "docGenerate" => {
                let mut args = common.clone();
                args["title"] = json!(text(params, "docTitle"));
                args["scope"] = json!(if text(params, "docScope") == "scopeWorkspace" { "workspace" } else { "repo" });
                args["projectId"] = json!(text(params, "project"));
                args["instructions"] = json!(text(params, "instructions"));
                args["useContext"] = json!(flag(params, "useContext"));
                call(ctx, "doc.generate", args).await?
            }
            "docPublish" => {
                let title = text(params, "docTitle");
                if title.trim().is_empty() {
                    return Err(NodeError::failed("Write the title of the document to publish, as it is in Specs › Wiki"));
                }
                call(ctx, "doc.publish", json!({"title": title.trim(), "overwrite": flag(params, "overwrite")})).await?
            }
            _ => {
                let story = text(params, "storyText");
                if story.trim().is_empty() {
                    return Err(NodeError::failed("There is no story text to review"));
                }
                let stage = match text(params, "reviewStage").as_str() {
                    "stageDescription" => "description",
                    "stageCriteria" => "criteria",
                    "stageTasks" => "tasks",
                    "stageTasksQa" => "tasksqa",
                    _ => "analyze",
                };
                let mut args = common.clone();
                args["stage"] = json!(stage);
                args["kind"] = json!(if text(params, "workItemKind") == "kindBug" { "bug" } else { "story" });
                args["story"] = json!(story);
                args["projectId"] = json!(text(params, "project"));
                args["useContext"] = json!(flag(params, "useContext"));
                call(ctx, "story.review", args).await?
            }
        };
        let mut json = base(ctx, index);
        set_path(&mut json, "result", answer);
        out.push(wrap(ctx, index, json));
    }
    Ok(vec![out])
}

// ---------------------------------------------------------------------------------------- AI usage

async fn ai_usage(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let answer = call(
        ctx,
        "ai.usage",
        json!({"period": ctx.param_str("usagePeriod"), "group": ctx.param_str("usageGroup"), "quota": flag(&ctx.params, "includeQuota")}),
    )
    .await?;
    Ok(vec![vec![Item::new(answer)]])
}

// -------------------------------------------------------------------------------------- run data

/// Files key/values on the run, to find it by them in Ejecuciones; the items pass through.
async fn run_data(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = ctx.resolve_each().await?;
    let mut fields = serde_json::Map::new();
    for params in &resolved {
        for (key, value) in pairs(params, "runFields") {
            let key = key.trim().to_string();
            if key.is_empty() {
                continue;
            }
            if key.chars().count() > 64 || value.chars().count() > 512 {
                return Err(NodeError::failed("Run data keeps keys to 64 characters and values to 512"));
            }
            fields.insert(key, Value::String(value));
        }
    }
    if fields.len() > 50 {
        return Err(NodeError::failed("A run files at most 50 fields"));
    }
    if !fields.is_empty() {
        call(ctx, "run.data", json!({"fields": fields})).await?;
    }
    let count = ctx.items().len();
    Ok(vec![(0..count).map(|index| Item::paired(ctx.items()[index].json.clone(), index)).collect()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_are_stored_the_way_the_notes_app_writes_them() {
        assert_eq!(note_tags("Deploy, #code review ,deploy,, "), r#"["deploy","code-review"]"#);
        assert_eq!(note_tags(""), "[]");
    }

    #[test]
    fn a_tidy_note_reads_like_a_read_one() {
        let meta = json!({"id": "n1", "workspace_id": "w", "book_id": "b1", "title": "T", "excerpt": "e", "tags": "[\"deploy\"]",
                          "pinned": false, "word_count": 3, "sort_order": 0, "created_at": "c", "updated_at": "u", "scope": "workspace"});
        let tidy = tidy_note(&meta);
        assert_eq!(tidy, json!({"id": "n1", "title": "T", "tags": ["deploy"], "bookId": "b1", "excerpt": "e", "wordCount": 3, "createdAt": "c", "updatedAt": "u"}));
        // The keys the flows' outputs declare for it.
        let declared = crate::flows::outputs::of("app.note", &json!({"noteTidy": true}), &crate::flows::outputs::Out::open()).sample.unwrap();
        let mut a: Vec<_> = declared["note"].as_object().unwrap().keys().cloned().collect();
        let mut b: Vec<_> = tidy.as_object().unwrap().keys().cloned().collect();
        a.sort();
        b.sort();
        assert_eq!(a, b);
    }
}

/// The work items a pull request is linked to, from «1234, #1300» or a list — numbers only.
fn work_item_ids(params: &Value) -> Vec<i64> {
    let raw = match params.get("workItems") {
        Some(Value::Array(items)) => items.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect::<Vec<_>>().join(","),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(text)) => text.clone(),
        _ => String::new(),
    };
    raw.split(|c: char| c == ',' || c == ';' || c.is_whitespace())
        .filter_map(|part| part.trim().trim_start_matches('#').parse::<i64>().ok())
        .collect()
}

#[cfg(test)]
mod work_item_tests {
    #[test]
    fn work_items_are_read_from_text_or_a_list() {
        use serde_json::json;
        assert_eq!(super::work_item_ids(&json!({ "workItems": "1234, #1300;x" })), vec![1234, 1300]);
        assert_eq!(super::work_item_ids(&json!({ "workItems": [12, "13"] })), vec![12, 13]);
        assert_eq!(super::work_item_ids(&json!({ "workItems": 7 })), vec![7]);
        assert!(super::work_item_ids(&json!({})).is_empty());
    }

    #[test]
    fn the_reviewer_gate_is_read_from_its_status() {
        use serde_json::json;
        let failed = json!({"summary": {"status": "failed", "gate": {"status": "ERROR", "conditions": []}}});
        assert_eq!(super::reviewer_gate(&failed).as_deref(), Some("ERROR"));
        assert_eq!(super::reviewer_gate(&json!({"summary": null})), None);
        assert_eq!(super::reviewer_gate(&json!({"summary": {"gate": "OK"}})).as_deref(), Some("OK"));
    }
}
