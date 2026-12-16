//! The two doors to everything else, as nodes: «Acción de CodeFlow» (`app.call`) runs any of the
//! app's commands — the catalogue a chat's `app_call` reaches, ~1,900 of them — and «Herramienta MCP»
//! (`net.mcp`) any tool of the workspace's MCP servers (Dynatrace, Grafana…), with no model in
//! between. A feature the app gains is a flow's the same day, without a node written for it.
//!
//! **Unattended by default.** The user's call (2026-12-15): flows run on their own; asking first is an
//! option of the node («Pedir aprobación»), off unless switched on. With it, a call that changes
//! something (`write` or `destructive`; a read never asks) waits for a yes in CodeFlow or on the
//! phone, like «Aprobación». A restart while it waits picks it up: approved, the node runs again
//! without asking twice ([`approved_after_restart`]); rejected, the run fails.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use serde_json::{json, Map, Value};

use super::{text, NodeCtx, NodeError};
use crate::flows::run::{Item, Ports};

pub async fn execute(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    match ctx.node.type_id.as_str() {
        "app.call" => app_call(ctx).await,
        "net.mcp" => mcp_call(ctx).await,
        other => Err(NodeError::failed(format!("No executor for {other}"))),
    }
}

/// Runs whose waiting door was approved while CodeFlow was closed: the node runs again on pick-up
/// and must not ask a second time. `run_id:node_id`, taken once.
static APPROVED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

/// Called by `waits::pick_up` for an approved door before the run carries on.
pub fn approved_after_restart(run_id: &str, node_id: &str) {
    if let Ok(mut set) = APPROVED.lock() {
        set.insert(format!("{run_id}:{node_id}"));
    }
}

fn take_approved(ctx: &NodeCtx) -> bool {
    APPROVED.lock().map(|mut set| set.remove(&format!("{}:{}", ctx.run.run_id, ctx.node.id))).unwrap_or(false)
}

fn item(ctx: &NodeCtx, index: usize, json: Value) -> Item {
    if ctx.items().is_empty() {
        Item::new(json)
    } else {
        Item::paired(json, index)
    }
}

async fn call(ctx: &NodeCtx, op: &str, args: Value) -> Result<Value, NodeError> {
    ctx.run.host.app_call(op, args, ctx.cancel.clone()).await.map_err(NodeError::Failed)
}

/// `{ command, args }` / `{ server, tool, args }` as the form keeps it.
fn call_of(params: &Value, key: &str) -> Map<String, Value> {
    match params.get(key) {
        Some(Value::Object(map)) => map.clone(),
        Some(Value::String(raw)) => serde_json::from_str::<Value>(raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default(),
        _ => Map::new(),
    }
}

/// The form's arguments as the call takes them: empty fields dropped (an optional argument left
/// blank is not sent), JSON text parsed where the field holds an object or a list, numbers and
/// booleans kept as typed.
pub(crate) fn arguments(raw: Option<&Value>) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(Value::Object(fields)) = raw else { return out };
    for (name, value) in fields {
        match value {
            Value::Null => {}
            Value::String(text) if text.trim().is_empty() => {}
            Value::String(text) => {
                let trimmed = text.trim();
                let parsed = if trimmed.starts_with('{') || trimmed.starts_with('[') { serde_json::from_str::<Value>(trimmed).ok() } else { None };
                out.insert(name.clone(), parsed.unwrap_or_else(|| Value::String(text.clone())));
            }
            other => {
                out.insert(name.clone(), other.clone());
            }
        }
    }
    out
}

/// Waits for the yes when the node asks first and the call changes something.
async fn ask_first(ctx: &NodeCtx, params: &Value, risk: &str, what: &str) -> Result<(), NodeError> {
    let asks = params.get("askApproval").and_then(Value::as_bool).unwrap_or(false);
    if !asks || risk == "read" || risk.is_empty() || take_approved(ctx) {
        return Ok(());
    }
    let custom = text(params, "approvalMessage");
    let message = if custom.trim().is_empty() {
        let label = if risk == "destructive" { "borra o cambia algo que no se deshace" } else { "cambia algo" };
        format!("«{}» quiere ejecutar {what} ({label}). ¿Seguir?", ctx.run.flow_name)
    } else {
        custom
    };
    let answer = super::logic::park_approval(ctx, message).await?;
    if answer != "approved" {
        return Err(NodeError::failed(format!("{what} was not run: nobody approved it")));
    }
    Ok(())
}

/// «Acción de CodeFlow».
async fn app_call(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = if ctx.param_str("runFor") == "once" { vec![ctx.resolve_once().await?] } else { ctx.resolve_each().await? };
    let mut out = Vec::with_capacity(resolved.len());
    for (index, params) in resolved.iter().enumerate() {
        let chosen = call_of(params, "appCall");
        let command = chosen.get("command").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if command.is_empty() {
            return Err(NodeError::failed("Choose what CodeFlow should do"));
        }
        let args = Value::Object(arguments(chosen.get("args")));
        let risk = call(ctx, "app.commandRisk", json!({ "command": command, "args": args })).await?;
        ask_first(ctx, params, risk.as_str().unwrap_or("write"), &command).await?;
        let answer = call(ctx, "app.command", json!({ "command": command, "args": args })).await?;
        if risk.as_str() != Some("read") {
            // Done: a retry after a later item fails must not run this one again.
            ctx.mark_sent();
        }
        let json = if answer.is_object() { answer } else { json!({ "result": answer }) };
        out.push(item(ctx, index, json));
    }
    Ok(vec![out])
}

/// «Herramienta MCP». The tool's risk comes from what its server says of it; a server not reached
/// for the listing (or a tool it no longer lists) counts as one that changes things.
async fn mcp_call(ctx: &NodeCtx) -> Result<Ports, NodeError> {
    let resolved = if ctx.param_str("runFor") == "once" { vec![ctx.resolve_once().await?] } else { ctx.resolve_each().await? };
    let mut out = Vec::with_capacity(resolved.len());
    let mut risks: Option<Value> = None;
    for (index, params) in resolved.iter().enumerate() {
        let chosen = call_of(params, "mcpCall");
        let server = chosen.get("server").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let tool = chosen.get("tool").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if server.is_empty() || tool.is_empty() {
            return Err(NodeError::failed("Choose the MCP server and the tool"));
        }
        let asks = params.get("askApproval").and_then(Value::as_bool).unwrap_or(false);
        // The listing starts the server once more: only worth it when the answer can make it ask.
        let risk = if asks {
            if risks.is_none() {
                risks = Some(call(ctx, "mcp.tools", json!({ "server": server })).await.unwrap_or(Value::Null));
            }
            risks
                .as_ref()
                .and_then(Value::as_array)
                .and_then(|tools| tools.iter().find(|t| t.get("name").and_then(Value::as_str) == Some(tool.as_str())))
                .and_then(|t| t.get("risk").and_then(Value::as_str))
                .unwrap_or("write")
                .to_string()
        } else {
            String::new()
        };
        ask_first(ctx, params, &risk, &format!("{server} · {tool}")).await?;
        let args = Value::Object(arguments(chosen.get("args")));
        let answer = call(ctx, "mcp.call", json!({ "server": server, "tool": tool, "arguments": args })).await?;
        ctx.mark_sent();
        out.push(item(ctx, index, answer));
    }
    Ok(vec![out])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_drop_blanks_and_parse_json() {
        let raw = json!({ "a": "", "b": "  ", "c": "text", "d": "{\"x\":1}", "e": "[1,2]", "f": 3, "g": true, "h": null, "i": "{not json" });
        let args = arguments(Some(&raw));
        assert!(!args.contains_key("a") && !args.contains_key("b") && !args.contains_key("h"));
        assert_eq!(args["c"], json!("text"));
        assert_eq!(args["d"], json!({ "x": 1 }));
        assert_eq!(args["e"], json!([1, 2]));
        assert_eq!(args["f"], json!(3));
        assert_eq!(args["g"], json!(true));
        assert_eq!(args["i"], json!("{not json"), "text that only looks like JSON stays text");
    }

    #[test]
    fn approval_after_restart_is_taken_once() {
        approved_after_restart("r1", "n1");
        let key = "r1:n1".to_string();
        assert!(APPROVED.lock().unwrap().remove(&key));
        assert!(!APPROVED.lock().unwrap().remove(&key));
    }
}
