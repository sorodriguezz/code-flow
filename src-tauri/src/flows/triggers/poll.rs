//! Triggers that find out by looking: a repository's branches and tags, a host's pull requests and
//! pipelines, and the Services supervisor.
//!
//! **The first look only learns.** Every poller seeds what it has seen on its first pass and fires
//! from the second on, so arming a flow on a repository with forty open pull requests does not run
//! it forty times. The hosts are asked no more often than every minute — the same respect for rate
//! limits the Pipelines tab keeps — and a failed look is noted on the trigger and retried later.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;

use super::{note_problem, TriggerView};
use crate::db::Db;
use crate::flows::run::Item;
use crate::flows::spec::FlowNode;

fn text(params: &Value, key: &str) -> String {
    params.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string()
}

fn every(params: &Value, floor: u64) -> Duration {
    Duration::from_secs(params.get("intervalSec").and_then(Value::as_f64).unwrap_or(floor as f64).max(floor as f64) as u64)
}

/// What the repository poller remembers between looks.
#[derive(Default)]
struct RepoMemory {
    tip: Option<String>,
    branch: Option<String>,
    tags: Option<HashSet<String>>,
}

fn repo_items(path: &str, project: &str, event: &str, branch_filter: &str, memory: &mut RepoMemory) -> Result<Vec<Value>, String> {
    let repo = git2::Repository::open(path).map_err(|e| format!("cannot open the repository: {e}"))?;
    match event {
        "branch" => {
            let head = repo.head().ok().and_then(|h| h.shorthand().ok().map(str::to_string)).unwrap_or_else(|| "HEAD".into());
            let before = memory.branch.replace(head.clone());
            Ok(match before {
                Some(previous) if previous != head => vec![json!({"project": project, "event": "branch", "from": previous, "to": head})],
                _ => vec![],
            })
        }
        "tag" => {
            let names: HashSet<String> =
                repo.tag_names(None).map_err(|e| e.to_string())?.iter().flatten().flatten().map(str::to_string).collect();
            let before = memory.tags.replace(names.clone());
            Ok(match before {
                Some(previous) => {
                    let mut new: Vec<&String> = names.difference(&previous).collect();
                    new.sort();
                    new.into_iter().map(|tag| json!({"project": project, "event": "tag", "tag": tag})).collect()
                }
                None => vec![],
            })
        }
        _ => {
            let branch = if branch_filter.is_empty() {
                repo.head().ok().and_then(|h| h.shorthand().ok().map(str::to_string)).unwrap_or_else(|| "HEAD".into())
            } else {
                branch_filter.to_string()
            };
            let reference = repo
                .find_reference(&format!("refs/heads/{branch}"))
                .or_else(|_| repo.head())
                .map_err(|e| format!("no branch {branch}: {e}"))?;
            let Some(tip) = reference.target() else { return Ok(vec![]) };
            let before = memory.tip.replace(tip.to_string());
            let Some(previous) = before else { return Ok(vec![]) };
            if previous == tip.to_string() {
                return Ok(vec![]);
            }
            let mut walk = repo.revwalk().map_err(|e| e.to_string())?;
            walk.push(tip).map_err(|e| e.to_string())?;
            if let Ok(old) = git2::Oid::from_str(&previous) {
                let _ = walk.hide(old);
            }
            let commits: Vec<Value> = walk
                .flatten()
                .take(50)
                .filter_map(|oid| repo.find_commit(oid).ok())
                .map(|commit| {
                    json!({
                        "sha": commit.id().to_string(),
                        "summary": commit.summary().unwrap_or_default(),
                        "author": commit.author().name().unwrap_or_default(),
                        "time": chrono::DateTime::from_timestamp(commit.time().seconds(), 0).map(|t| t.to_rfc3339()),
                    })
                })
                .collect();
            Ok(vec![json!({"project": project, "event": "commit", "branch": branch, "before": previous, "after": tip.to_string(), "commits": commits})])
        }
    }
}

/// What a poller of this file had learnt — see [`super::carry`].
#[derive(Default)]
struct Learnt {
    repo: RepoMemory,
    seen: Option<HashSet<String>>,
    prs: PrMemory,
}

fn learnt_key(flow_id: &str, node_id: &str, params: &Value) -> String {
    // Everything that decides what the poller looks at.
    format!("poll\u{1f}{flow_id}\u{1f}{node_id}\u{1f}{}\u{1f}{}\u{1f}{}", text(params, "project"), text(params, "event"), text(params, "branch"))
}

pub fn spawn(app: &AppHandle, flow_id: &str, node: &FlowNode, params: &Value, view: Arc<Mutex<TriggerView>>, cancel: CancellationToken) {
    let app = app.clone();
    let flow_id = flow_id.to_string();
    let node_id = node.id.clone();
    let type_id = node.type_id.clone();
    let params = params.clone();
    tauri::async_runtime::spawn(async move {
        let project_id = text(&params, "project");
        let event = text(&params, "event");
        let interval = match type_id.as_str() {
            "trigger.repo" => every(&params, 10),
            _ => every(&params, 60),
        };
        let key = learnt_key(&flow_id, &node_id, &params);
        let Learnt { repo: mut repo_memory, mut seen, prs: mut pr_memory } = super::carry::take(&key).unwrap_or_default();
        loop {
            let project = {
                let db = app.state::<Db>();
                let conn = db.0.lock();
                conn.ok().and_then(|conn| crate::db::queries::get_project(&conn, &project_id).ok().flatten())
            };
            let Some(project) = project else {
                note_problem(&view, Some("the repository is no longer in the workspace".into()));
                return;
            };
            let found: Result<Vec<Value>, String> = match type_id.as_str() {
                "trigger.repo" => {
                    let path = project.local_path.clone();
                    let name = project.name.clone();
                    let branch = text(&params, "branch");
                    let event = event.clone();
                    let mut memory = std::mem::take(&mut repo_memory);
                    let (memory, result) = tokio::task::spawn_blocking(move || {
                        let result = repo_items(&path, &name, &event, &branch, &mut memory);
                        (memory, result)
                    })
                    .await
                    .unwrap_or_else(|e| (RepoMemory::default(), Err(e.to_string())));
                    repo_memory = memory;
                    result
                }
                "trigger.pr" => pull_requests(&app, &project_id, &event, &mut seen, &mut pr_memory).await,
                _ => pipelines(&app, &project_id, &event, &text(&params, "branch"), &mut seen).await,
            };
            match found {
                Ok(items) => {
                    note_problem(&view, None);
                    for mut item in items {
                        // The repository's id beside its name: what the repository and pull request
                        // nodes (and «Acción de CodeFlow») take to act on the same repository.
                        if let Some(fields) = item.as_object_mut() {
                            fields.entry("projectId").or_insert_with(|| json!(project_id));
                        }
                        if let Err(error) = super::fire_event(&app, &flow_id, &node_id, vec![Item::new(item)]) {
                            note_problem(&view, Some(error));
                        }
                    }
                }
                Err(error) => note_problem(&view, Some(error)),
            }
            tokio::select! {
                _ = tokio::time::sleep(interval) => {}
                _ = cancel.cancelled() => {
                    super::carry::stash(key, Learnt { repo: repo_memory, seen, prs: pr_memory });
                    return;
                }
            }
        }
    });
}

/// What the pull-request trigger remembers between looks, per pull request: the head it last saw,
/// how many comments it had, and the verdict its checks gave on that head.
#[derive(Default)]
pub(super) struct PrMemory {
    heads: HashMap<i64, String>,
    comments: HashMap<i64, usize>,
    verdicts: HashMap<i64, (String, &'static str)>,
    /// Whether the first look has been taken — it seeds and fires nothing.
    seeded: bool,
}

/// What happened to the repository's pull requests since the last look, for `event`; the first look
/// only seeds.
///
/// `opened`, `merged`, `prClosed` and `reviewRequested` compare *sets* of pull requests between looks
/// (one listing each). The others look *into* every open pull request — its head, its comments, its
/// checks — which is one call per pull request per look; the trigger's interval is the brake.
async fn pull_requests(
    app: &AppHandle,
    project_id: &str,
    event: &str,
    seen: &mut Option<HashSet<String>>,
    memory: &mut PrMemory,
) -> Result<Vec<Value>, String> {
    let db = app.state::<Db>();
    let item = |pr: &crate::ado::PullRequestSummary, extra: Value| -> Value {
        let mut value = serde_json::to_value(pr).unwrap_or(Value::Null);
        if let (Some(into), Value::Object(fields)) = (value.as_object_mut(), extra) {
            into.insert("event".into(), json!(event));
            into.extend(fields);
        }
        value
    };
    match event {
        "merged" | "prClosed" | "opened" | "reviewRequested" => {
            let (list, ids): (Vec<crate::ado::PullRequestSummary>, HashSet<String>) = match event {
                "merged" | "prClosed" => {
                    let wanted = if event == "merged" { "merged" } else { "closed" };
                    let list: Vec<_> = crate::commands::ado_cmd::list_pull_requests_page(db, project_id.to_string(), Some("closed".into()), Some(1))
                        .await?
                        .items
                        .into_iter()
                        .filter(|pr| pr.status == wanted)
                        .collect();
                    let ids = list.iter().map(|pr| pr.id.to_string()).collect();
                    (list, ids)
                }
                "reviewRequested" => {
                    let asked = crate::commands::ado_cmd::pr_review_requested(app.state::<Db>(), project_id.to_string()).await?;
                    let open = crate::commands::ado_cmd::list_pull_requests(db, project_id.to_string()).await?;
                    let list: Vec<_> = open.into_iter().filter(|pr| asked.contains(&pr.id)).collect();
                    let ids = asked.iter().map(i64::to_string).collect();
                    (list, ids)
                }
                _ => {
                    let list = crate::commands::ado_cmd::list_pull_requests(db, project_id.to_string()).await?;
                    let ids = list.iter().map(|pr| pr.id.to_string()).collect();
                    (list, ids)
                }
            };
            let Some(previous) = seen.replace(ids) else { return Ok(vec![]) };
            Ok(list.iter().filter(|pr| !previous.contains(&pr.id.to_string())).map(|pr| item(pr, json!({}))).collect())
        }
        _ => {
            let open = crate::commands::ado_cmd::list_pull_requests(db, project_id.to_string()).await?;
            let first = !memory.seeded;
            memory.seeded = true;
            let mut out = Vec::new();
            for pr in &open {
                match event {
                    "prUpdated" | "prChecksFailed" | "prChecksPassed" => {
                        let checks = match crate::commands::ado_cmd::pr_checks(app.state::<Db>(), project_id.to_string(), pr.id).await {
                            Ok(checks) => checks,
                            Err(_) => continue,
                        };
                        let head = checks.head_sha.clone().unwrap_or_default();
                        if event == "prUpdated" {
                            let before = memory.heads.insert(pr.id, head.clone());
                            if !first && !head.is_empty() && before.as_deref().is_some_and(|b| b != head) {
                                out.push(item(pr, json!({"headSha": head, "previousHeadSha": before})));
                            }
                            continue;
                        }
                        let list = serde_json::to_value(&checks.checks).unwrap_or(Value::Array(vec![]));
                        let summary = crate::flows::pr_ops::checks_summary(list.as_array().map(Vec::as_slice).unwrap_or_default());
                        let verdict: &'static str = if summary["checksFailed"].as_u64().unwrap_or(0) > 0 {
                            "failed"
                        } else if summary["checksPassing"].as_bool().unwrap_or(false) && !list.as_array().is_none_or(Vec::is_empty) {
                            "passed"
                        } else {
                            "pending"
                        };
                        let before = memory.verdicts.insert(pr.id, (head.clone(), verdict));
                        let wanted = if event == "prChecksFailed" { "failed" } else { "passed" };
                        // Once per head and verdict: a re-run that fails again on the same commit is not news.
                        if !first && verdict == wanted && before.as_ref() != Some(&(head.clone(), verdict)) {
                            let mut extra = summary;
                            extra["headSha"] = json!(head);
                            extra["checks"] = list;
                            out.push(item(pr, extra));
                        }
                    }
                    "prCommented" => {
                        let threads = match crate::commands::ado_cmd::list_pr_comment_threads(app.state::<Db>(), project_id.to_string(), pr.id).await {
                            Ok(threads) => threads,
                            Err(_) => continue,
                        };
                        let mut comments: Vec<(&crate::ado::PrThreadComment, &crate::ado::PrCommentThread)> =
                            threads.iter().flat_map(|thread| thread.comments.iter().map(move |c| (c, thread))).collect();
                        let count = comments.len();
                        let before = memory.comments.insert(pr.id, count);
                        if first || before.is_none_or(|b| count <= b) {
                            continue;
                        }
                        comments.sort_by(|a, b| a.0.published_date.cmp(&b.0.published_date));
                        let fresh: Vec<Value> = comments
                            .iter()
                            .rev()
                            .take(count - before.unwrap_or(0))
                            .rev()
                            .map(|(comment, thread)| {
                                json!({
                                    "author": comment.author,
                                    "content": comment.content,
                                    "at": comment.published_date,
                                    "threadId": thread.id,
                                    "file": thread.file_path,
                                    "line": thread.start_line,
                                })
                            })
                            .collect();
                        out.push(item(pr, json!({"commentCount": count, "newComments": fresh})));
                    }
                    _ => return Err(format!("unknown pull request event {event}")),
                }
            }
            // A pull request that closed is forgotten, so a reopened one starts clean.
            let open_ids: HashSet<i64> = open.iter().map(|pr| pr.id).collect();
            memory.heads.retain(|id, _| open_ids.contains(id));
            memory.comments.retain(|id, _| open_ids.contains(id));
            memory.verdicts.retain(|id, _| open_ids.contains(id));
            Ok(out)
        }
    }
}

/// Pipeline runs that finished since the last look, matching the event; the first look only seeds.
async fn pipelines(app: &AppHandle, project_id: &str, event: &str, branch: &str, seen: &mut Option<HashSet<String>>) -> Result<Vec<Value>, String> {
    let db = app.state::<Db>();
    let branch = (!branch.is_empty()).then(|| branch.to_string());
    let runs = crate::commands::ci_cmd::list_pipeline_runs(db, project_id.to_string(), branch, 20).await?;
    let finished: Vec<_> = runs.into_iter().filter(|run| !crate::ci::is_live(&run.status)).collect();
    let ids: HashSet<String> = finished.iter().map(|run| run.id.clone()).collect();
    let Some(previous) = seen.replace(ids) else { return Ok(vec![]) };
    Ok(finished
        .into_iter()
        .filter(|run| !previous.contains(&run.id))
        .filter(|run| match event {
            "failed" => run.status == crate::ci::status::FAILED,
            "succeeded" => run.status == crate::ci::status::SUCCESS || run.status == crate::ci::status::WARNING,
            _ => true,
        })
        .map(|run| serde_json::to_value(&run).unwrap_or(Value::Null))
        .collect())
}

/// CodeFlow's own services: a service that became ready, failed or stopped.
pub fn spawn_services(app: &AppHandle, flow_id: &str, node_id: &str, params: &Value, view: Arc<Mutex<TriggerView>>, cancel: CancellationToken) {
    let app = app.clone();
    let flow_id = flow_id.to_string();
    let node_id = node_id.to_string();
    let event = text(params, "event");
    let only = text(params, "service").to_lowercase();
    tauri::async_runtime::spawn(async move {
        use crate::services::supervisor::{Status, Supervisor};
        let supervisor = Supervisor::of(&app);
        let mut last: HashMap<String, Status> = supervisor.snapshot().into_iter().map(|s| (s.id.clone(), s.status)).collect();
        loop {
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                _ = cancel.cancelled() => return,
            }
            for state in supervisor.snapshot() {
                let before = last.insert(state.id.clone(), state.status);
                if before == Some(state.status) {
                    continue;
                }
                if !only.is_empty() && state.name.to_lowercase() != only {
                    continue;
                }
                let hit = match event.as_str() {
                    "serviceReady" => state.status == Status::Ready,
                    "serviceFailed" => state.status == Status::Failed,
                    "serviceStopped" => state.status == Status::Stopped && before.is_some(),
                    _ => false,
                };
                if hit {
                    let item = json!({
                        "event": event,
                        "service": state.name,
                        "id": state.id,
                        "status": serde_json::to_value(state.status).unwrap_or(Value::Null),
                        "ports": state.ports,
                        "error": state.error,
                        "at": chrono::Utc::now().to_rfc3339(),
                    });
                    if let Err(error) = super::fire_event(&app, &flow_id, &node_id, vec![Item::new(item)]) {
                        note_problem(&view, Some(error));
                    }
                }
            }
        }
    });
}
