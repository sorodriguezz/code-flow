//! The workspace's flows, for the chats: list them, read one, and — on a turn that may act — change
//! one. Their own tools rather than a door through `app_call`, because that door was never found: a
//! model asked to fix a flow's folder answered, twice, that none of its tools edits a flow and
//! offered to write into the database with the app closed (user report, 2026-12-07). Claude Code
//! shows a server's tools by name until one is loaded, and "flow" was not in any name.
//!
//! What a change goes through is what the editor's own save goes through (`flow_queries::save_spec`,
//! then the triggers re-armed), with two differences: it never carries trust — a command the model
//! wrote waits for the user's review — and it is checked against the version that was read, so a
//! change made meanwhile in the editor is not written over. The open editor shows it at once
//! (`flows:edited`), and the flow's history keeps the version before it.

use serde_json::{json, Map, Value};
use tauri::Emitter;

use crate::db::flow_queries::{self, FlowMeta};
use crate::flows::{spec, triggers};

const TOOLS: [&str; 4] = ["flow_list", "flow_read", "flow_update", "flow_node_help"];

pub fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

/// One line for the map server's instructions: short and early (Claude Code cuts at 4096).
pub const INSTRUCTIONS: &str = " The workspace's CodeFlow flows (automations) are yours to read and fix: flow_list, flow_read, \
flow_update (a node's params, name, disabled, or the whole document; the open editor shows it), and flow_node_help (what a node \
type takes and gives).";

pub fn schemas(acts: bool) -> Vec<Value> {
    let flow = json!({"type": "string", "description": "The flow's id or name"});
    let mut tools = vec![
        json!({
            "name": "flow_list",
            "description": "List the CodeFlow flows (automations) this workspace has: id, name, whether it is active (its triggers listen), whether what it runs is trusted, and how many nodes it has.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
        json!({
            "name": "flow_read",
            "description": "Read a CodeFlow flow: its nodes (id, type, name, params, disabled), connections, settings and version. Read it before flow_update.",
            "inputSchema": {"type": "object", "properties": {"flow": flow}, "required": ["flow"]},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
        json!({
            "name": "flow_node_help",
            "description": "What CodeFlow flow node types take and give: each type's parameters (kind, options, default, when shown) and the item it hands on (GIVES), so a parameter is set right and a later node reads fields that exist. Give `types` (e.g. [\"code.k8s\", \"ai.agent\"]), or `query` to find types by id (\"k8s\", \"ai.\", \"slack\").",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "types": {"type": "array", "items": {"type": "string"}},
                    "query": {"type": "string"},
                },
            },
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
    ];
    if acts {
        tools.push(json!({
            "name": "flow_update",
            "description": "Change a CodeFlow flow and save it — the open editor shows it at once and the flow's history keeps the previous version. Either `changes` (each names a node by id or name: `params` are merged into its parameters, a null value removes one; `name` renames it; `disabled` switches it) or `spec`, the whole document as flow_read returned it. Pass the `version` flow_read gave: a flow changed since is not written over. A change to what the flow runs (a script, a command, a query) leaves it waiting for the user's review before it runs again.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "flow": flow,
                    "version": {"type": "integer", "description": "The version flow_read returned"},
                    "changes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "node": {"type": "string", "description": "The node's id or name"},
                                "params": {"type": "object"},
                                "name": {"type": "string"},
                                "disabled": {"type": "boolean"},
                            },
                            "required": ["node"],
                        },
                    },
                    "spec": {"type": "string", "description": "The whole flow document, as JSON text"},
                },
                "required": ["flow"],
            },
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false},
        }));
    }
    tools
}

pub struct Caller {
    pub root: String,
    pub session: String,
    pub acts: bool,
}

fn workspace_of(caller: &Caller) -> Result<String, String> {
    let app = crate::ai_usage::app().ok_or("CodeFlow is not running")?;
    crate::agentcli::place::of(app, &caller.root, &caller.session).workspace_id.ok_or_else(|| "This run is not in a CodeFlow workspace".to_string())
}

fn with_conn<T>(f: impl FnOnce(&rusqlite::Connection) -> Result<T, String>) -> Result<T, String> {
    crate::ai_usage::with_conn(f).unwrap_or_else(|| Err("CodeFlow's database is not available".into()))
}

/// The flow `which` names — by id, else by name, case aside — among those the workspace reaches.
fn find(conn: &rusqlite::Connection, workspace: &str, which: &str) -> Result<FlowMeta, String> {
    let which = which.trim();
    let flows = flow_queries::load_tree(conn, workspace).map_err(|e| e.to_string())?.flows;
    flows
        .iter()
        .find(|f| f.id == which)
        .or_else(|| flows.iter().find(|f| f.name.eq_ignore_ascii_case(which)))
        .filter(|f| f.reaches(workspace))
        .cloned()
        .ok_or_else(|| format!("No flow {which:?} in this workspace — flow_list lists them"))
}

pub async fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    let workspace = workspace_of(caller)?;
    let text = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    match name {
        "flow_list" => with_conn(|conn| {
            let flows = flow_queries::load_tree(conn, &workspace).map_err(|e| e.to_string())?.flows;
            let rows: Vec<Value> = flows
                .iter()
                .filter(|f| f.reaches(&workspace))
                .map(|f| json!({"id": f.id, "name": f.name, "active": f.active, "trusted": f.trusted, "nodes": f.node_count}))
                .collect();
            Ok(serde_json::to_string_pretty(&json!({"flows": rows})).unwrap_or_default())
        }),
        "flow_read" => {
            let which = text("flow").ok_or("flow is required")?;
            with_conn(|conn| {
                let meta = find(conn, &workspace, which)?;
                let row = flow_queries::get_flow(conn, &meta.id).map_err(|e| e.to_string())?.ok_or("the flow is gone")?;
                let document: Value = serde_json::from_str(&row.spec).unwrap_or(Value::String(row.spec.clone()));
                // What each node hands on, and what its expressions read that is not there.
                let (gives, on_port, problems) = match spec::parse(&row.spec) {
                    Ok(parsed) => {
                        let gives: Map<String, Value> = crate::flows::outputs::for_spec(&parsed)
                            .into_iter()
                            .filter_map(|(id, out)| Some((id, out.sample?)))
                            .collect();
                        // Ports whose item is not the first output's (a status port, the error port).
                        let on_port: Map<String, Value> = crate::flows::outputs::other_ports(&parsed)
                            .into_iter()
                            .map(|(id, ports)| (id, Value::Object(ports.into_iter().filter_map(|(port, out)| Some((port.to_string(), out.sample?))).collect())))
                            .collect();
                        (Value::Object(gives), Value::Object(on_port), crate::flows::outputs::check_reads(&parsed))
                    }
                    Err(_) => (json!({}), json!({}), Vec::new()),
                };
                let mut answer = json!({
                    "id": meta.id, "name": meta.name, "version": meta.version, "active": meta.active, "trusted": meta.trusted,
                    "spec": document,
                    "gives": gives,
                });
                if on_port.as_object().is_some_and(|ports| !ports.is_empty()) {
                    answer["givesOnPort"] = on_port;
                }
                if !problems.is_empty() {
                    answer["readProblems"] = json!(problems);
                }
                Ok(serde_json::to_string_pretty(&answer).unwrap_or_default())
            })
        }
        "flow_update" => {
            if !caller.acts {
                return Err("flow_update changes a flow, and this is plan mode: read it with flow_read and say what you would change".into());
            }
            let which = text("flow").ok_or("flow is required")?;
            let (meta, current) = with_conn(|conn| {
                let meta = find(conn, &workspace, which)?;
                let row = flow_queries::get_flow(conn, &meta.id).map_err(|e| e.to_string())?.ok_or("the flow is gone")?;
                Ok((meta, row.spec))
            })?;
            let version = args.get("version").and_then(Value::as_i64);
            let (next, said) = match (text("spec"), args.get("changes").and_then(Value::as_array)) {
                (Some(whole), _) => (whole.to_string(), vec!["the whole document".to_string()]),
                (None, Some(changes)) if !changes.is_empty() => apply_changes(&current, changes)?,
                _ => return Err("Give `changes` (a node and what to change in it) or `spec` (the whole document)".into()),
            };
            let mut parsed = spec::parse(&next)?;
            // A node this change adds starts as one added in the editor would.
            let before: Vec<String> = spec::parse(&current).map(|old| old.nodes.into_iter().map(|n| n.id).collect()).unwrap_or_default();
            let mut next = next;
            let mut freshened = false;
            for node in parsed.nodes.iter_mut().filter(|n| !before.contains(&n.id)) {
                if let Value::Object(params) = &mut node.params {
                    for (key, value) in crate::flows::params::fresh_values(&node.type_id) {
                        if !params.contains_key(&key) {
                            params.insert(key, value);
                            freshened = true;
                        }
                    }
                }
            }
            if freshened {
                next = serde_json::to_string(&parsed).map_err(|e| e.to_string())?;
            }
            let read_problems = crate::flows::outputs::check_reads(&parsed);
            let derived = spec::derive(&parsed);
            let saved = with_conn(|conn| {
                flow_queries::save_spec(conn, &meta.id, &next, &derived, version, false).map_err(|e| e.to_string())
            })?;
            if saved.conflict {
                return Err(format!(
                    "Not saved: {:?} changed since version {} was read (it is at {} now) — read it again with flow_read",
                    meta.name,
                    version.unwrap_or_default(),
                    saved.meta.as_ref().map_or(0, |m| m.version)
                ));
            }
            let mut after = saved.meta.ok_or("the flow was deleted meanwhile")?;
            // An active flow listens with what was saved, as after the editor's own save.
            let mut disarmed = None;
            if let Some(app) = crate::ai_usage::app() {
                if after.active {
                    if let Err(error) = triggers::arm(app, &after.id) {
                        triggers::disarm(app, &after.id);
                        if let Ok(Some(off)) = with_conn(|conn| flow_queries::set_active(conn, &after.id, false).map_err(|e| e.to_string())) {
                            after = off;
                        }
                        disarmed = Some(error);
                    }
                }
                let _ = app.emit("flows:edited", json!({"flowId": after.id, "workspaceId": workspace}));
            }
            let mut out = format!("Saved {:?} (version {}): {}.", after.name, after.version, said.join("; "));
            if meta.trusted && !after.trusted {
                out.push_str(" What it runs changed, so it waits for the user's review (Trust in the flow's toolbar) before it runs again: tell them.");
            }
            if let Some(error) = disarmed {
                out.push_str(&format!(" Its triggers could not be armed with the new document, so it was paused: {error}"));
            }
            if !read_problems.is_empty() {
                out.push_str(&format!(" Check these reads (flow_node_help says what each node gives): {}", read_problems.join("; ")));
            }
            Ok(out)
        }
        "flow_node_help" => {
            let wanted: Vec<String> = args
                .get("types")
                .and_then(Value::as_array)
                .map(|list| list.iter().filter_map(Value::as_str).map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect())
                .unwrap_or_default();
            let query = text("query").unwrap_or_default().to_lowercase();
            let chosen: Vec<&crate::flows::catalog::NodeDescriptor> = crate::flows::catalog::CATALOG
                .iter()
                .filter(|d| if wanted.is_empty() { !query.is_empty() && d.type_id.to_lowercase().contains(&query) } else { wanted.iter().any(|w| w == d.type_id) })
                .collect();
            if chosen.is_empty() {
                let ids: Vec<&str> = crate::flows::catalog::CATALOG.iter().map(|d| d.type_id).collect();
                return Ok(format!("No node type matched. The types are: {}", ids.join(", ")));
            }
            let mut out = String::new();
            for descriptor in chosen.iter().take(12) {
                out.push_str(&crate::flows::builder::node_brief(descriptor, None));
            }
            if chosen.len() > 12 {
                out.push_str(&format!("…and {} more: narrow the query.\n", chosen.len() - 12));
            }
            out.push_str("Values: a fixed value, or an expression \"={{ $json.field }}\" ($json = the item from the node wired in; $('Node name').item.json for an earlier one).");
            Ok(out)
        }
        _ => Err(format!("unknown tool {name}")),
    }
}

/// `document` with `changes` applied, and a line per change for the answer.
fn apply_changes(document: &str, changes: &[Value]) -> Result<(String, Vec<String>), String> {
    let mut doc: Value = serde_json::from_str(document).map_err(|e| format!("The saved flow is not readable: {e}"))?;
    let nodes = doc.get_mut("nodes").and_then(Value::as_array_mut).ok_or("The flow has no nodes")?;
    let mut said = Vec::new();
    // Nodes whose outputs a change of parameters added or took away: their wires follow (below).
    let mut rerouted: Vec<(String, u8, u8)> = Vec::new();
    for change in changes {
        let which = change.get("node").and_then(Value::as_str).map(str::trim).unwrap_or_default();
        if which.is_empty() {
            return Err("Each change names its node (id or name)".into());
        }
        let at = nodes
            .iter()
            .position(|n| n.get("id").and_then(Value::as_str) == Some(which))
            .or_else(|| nodes.iter().position(|n| n.get("name").and_then(Value::as_str).is_some_and(|name| name.eq_ignore_ascii_case(which))))
            .ok_or_else(|| {
                let names: Vec<&str> = nodes.iter().filter_map(|n| n.get("name").and_then(Value::as_str)).collect();
                format!("No node {which:?} in this flow; its nodes are: {}", names.join(", "))
            })?;
        let node = nodes[at].as_object_mut().ok_or("A node of the flow is not an object")?;
        let label = node.get("name").and_then(Value::as_str).unwrap_or(which).to_string();
        let mut parts = Vec::new();
        if let Some(params) = change.get("params").and_then(Value::as_object) {
            let type_id = node.get("type").and_then(Value::as_str).unwrap_or_default().to_string();
            let outputs_before = crate::flows::catalog::output_count(&type_id, node.get("params").unwrap_or(&Value::Null));
            let target = node.entry("params").or_insert_with(|| Value::Object(Map::new()));
            if !target.is_object() {
                *target = Value::Object(Map::new());
            }
            let target = target.as_object_mut().expect("made an object above");
            for (key, value) in params {
                if value.is_null() {
                    target.remove(key);
                } else {
                    target.insert(key.clone(), value.clone());
                }
            }
            let keys: Vec<&str> = params.keys().map(String::as_str).collect();
            parts.push(format!("params {}", keys.join(", ")));
            let outputs_after = crate::flows::catalog::output_count(&type_id, node.get("params").unwrap_or(&Value::Null));
            if outputs_after != outputs_before {
                rerouted.push((node.get("id").and_then(Value::as_str).unwrap_or_default().to_string(), outputs_before, outputs_after));
            }
        }
        if let Some(name) = change.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            node.insert("name".into(), Value::String(name.to_string()));
            parts.push(format!("renamed to {name:?}"));
        }
        if let Some(disabled) = change.get("disabled").and_then(Value::as_bool) {
            node.insert("disabled".into(), Value::Bool(disabled));
            parts.push(if disabled { "disabled".into() } else { "enabled".into() });
        }
        if parts.is_empty() {
            return Err(format!("The change for {label:?} changes nothing: give params, name or disabled"));
        }
        said.push(format!("{label}: {}", parts.join(", ")));
    }
    for (id, from, to) in rerouted {
        crate::flows::spec::reroute_outputs(&mut doc, &id, from, to);
    }
    Ok((serde_json::to_string(&doc).map_err(|e| e.to_string())?, said))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> String {
        json!({
            "schema": 1,
            "nodes": [
                {"id": "n1", "type": "trigger.manual", "name": "Manual", "pos": [0, 0], "params": {}},
                {"id": "n2", "type": "files.list", "name": "Listar carpeta local", "pos": [200, 0], "params": {"folder": "/old", "recursive": true}},
            ],
            "connections": [{"from": "n1", "to": "n2"}],
        })
        .to_string()
    }

    #[test]
    fn a_change_merges_into_the_nodes_params_by_name_or_id() {
        let (next, said) = apply_changes(&doc(), &[json!({"node": "listar carpeta local", "params": {"folder": "/new", "recursive": null}})]).unwrap();
        let value: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(value["nodes"][1]["params"], json!({"folder": "/new"}));
        assert_eq!(said, vec!["Listar carpeta local: params folder, recursive".to_string()]);
        let (next, _) = apply_changes(&next, &[json!({"node": "n1", "name": "Inicio", "disabled": true})]).unwrap();
        let value: Value = serde_json::from_str(&next).unwrap();
        assert_eq!(value["nodes"][0]["name"], "Inicio");
        assert_eq!(value["nodes"][0]["disabled"], true);
        // Still a flow the app reads.
        assert!(spec::parse(&next).is_ok());
    }

    #[test]
    fn an_unknown_node_says_which_there_are_and_an_empty_change_is_refused() {
        let missing = apply_changes(&doc(), &[json!({"node": "Nada", "params": {"a": 1}})]).unwrap_err();
        assert!(missing.contains("Manual") && missing.contains("Listar carpeta local"), "{missing}");
        assert!(apply_changes(&doc(), &[json!({"node": "n2"})]).unwrap_err().contains("changes nothing"));
    }

    #[test]
    fn the_tools_name_flows_and_only_an_acting_turn_may_change_one() {
        let names = |acts| schemas(acts).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(names(false), vec!["flow_list", "flow_read", "flow_node_help"]);
        assert_eq!(names(true), vec!["flow_list", "flow_read", "flow_node_help", "flow_update"]);
        assert!(INSTRUCTIONS.len() < 300, "{}", INSTRUCTIONS.len());
        assert!(schemas(false).iter().all(|t| t["annotations"]["readOnlyHint"] == true));
        assert_eq!(schemas(true)[3]["annotations"]["readOnlyHint"], false);
    }

    /// A flow saved before the status port, with failures routed to their own node.
    fn search_with_failures(extra_status_wire: bool) -> String {
        let mut connections = vec![json!({"from": "t", "to": "k"}), json!({"from": "k", "out": 0, "to": "use"}), json!({"from": "k", "out": 1, "to": "alert"})];
        if extra_status_wire {
            connections.push(json!({"from": "k", "out": 1, "to": "states"}));
        }
        json!({
            "schema": 1,
            "nodes": [
                {"id": "t", "type": "trigger.manual", "name": "Manual", "pos": [0, 0], "params": {}},
                {"id": "k", "type": "app.knowledge", "name": "Buscar", "pos": [200, 0], "params": {"project": "p1", "knowledgeQuery": "refunds"}, "settings": {"onError": "errorOutput"}},
                {"id": "use", "type": "transform.set", "name": "Usar", "pos": [400, 0], "params": {}},
                {"id": "alert", "type": "transform.set", "name": "Avisar falla", "pos": [400, 200], "params": {}},
                {"id": "states", "type": "transform.set", "name": "Estados", "pos": [400, 400], "params": {}},
            ],
            "connections": connections,
        })
        .to_string()
    }

    fn wires(document: &str) -> Vec<(String, u64, String)> {
        let doc: Value = serde_json::from_str(document).unwrap();
        doc["connections"].as_array().unwrap().iter().map(|c| (c["from"].as_str().unwrap().to_string(), c["out"].as_u64().unwrap_or(0), c["to"].as_str().unwrap().to_string())).collect()
    }

    /// A chat that turns the status port on or off keeps each wire's meaning: the failures' wire
    /// moves with the error port (1 ↔ 2) instead of starting to carry states, and turning it off
    /// takes the status wire away instead of handing it the failures.
    #[test]
    fn turning_the_status_port_on_and_off_keeps_the_failures_wire_on_failures() {
        let saved = search_with_failures(false);
        crate::flows::spec::validate(&crate::flows::spec::parse(&saved).unwrap()).unwrap();
        let (on, _) = apply_changes(&saved, &[json!({"node": "Buscar", "params": {"searchStatus": true}})]).unwrap();
        let mut on_doc: Value = serde_json::from_str(&on).unwrap();
        assert!(wires(&on).contains(&("k".into(), 2, "alert".into())), "{:?}", wires(&on));
        assert!(wires(&on).contains(&("k".into(), 0, "use".into())));
        on_doc["connections"].as_array_mut().unwrap().push(json!({"from": "k", "out": 1, "to": "states"}));
        let on = on_doc.to_string();
        crate::flows::spec::validate(&crate::flows::spec::parse(&on).unwrap()).unwrap();

        let (off, _) = apply_changes(&on, &[json!({"node": "k", "params": {"searchStatus": false}})]).unwrap();
        let mut back = wires(&off);
        back.sort();
        assert_eq!(back, vec![("k".into(), 0, "use".into()), ("k".into(), 1, "alert".into()), ("t".into(), 0, "k".into())], "the status wire is gone, not turned into failures");
        crate::flows::spec::validate(&crate::flows::spec::parse(&off).unwrap()).unwrap();
        // Back where it started, wire for wire.
        let mut start = wires(&saved);
        start.sort();
        assert_eq!(back, start);
    }

    /// The same rule for the other node whose count a setting changes: a Switch with failures routed.
    #[test]
    fn more_or_fewer_switch_cases_keep_the_failures_wire_on_failures() {
        let doc = json!({
            "schema": 1,
            "nodes": [
                {"id": "t", "type": "trigger.manual", "name": "Manual", "pos": [0, 0], "params": {}},
                {"id": "s", "type": "logic.switch", "name": "Switch", "pos": [200, 0], "params": {"caseCount": 2}, "settings": {"onError": "errorOutput"}},
                {"id": "a", "type": "transform.set", "name": "A", "pos": [400, 0], "params": {}},
                {"id": "b", "type": "transform.set", "name": "B", "pos": [400, 100], "params": {}},
                {"id": "e", "type": "transform.set", "name": "E", "pos": [400, 200], "params": {}},
            ],
            // Cases 0 and 1, "other" at 2, the error port at 3.
            "connections": [{"from": "t", "to": "s"}, {"from": "s", "out": 1, "to": "a"}, {"from": "s", "out": 2, "to": "b"}, {"from": "s", "out": 3, "to": "e"}],
        })
        .to_string();
        let (more, _) = apply_changes(&doc, &[json!({"node": "Switch", "params": {"caseCount": 3}})]).unwrap();
        // "other" was case-count's last port: it is now case 2 — a port that is still there keeps its
        // wire by index, as the editor does — and the error port moves from 3 to 4.
        assert!(wires(&more).contains(&("s".into(), 4, "e".into())), "{:?}", wires(&more));
        crate::flows::spec::validate(&crate::flows::spec::parse(&more).unwrap()).unwrap();
        let (fewer, _) = apply_changes(&doc, &[json!({"node": "Switch", "params": {"caseCount": 1}})]).unwrap();
        assert_eq!(wires(&fewer).iter().filter(|w| w.0 == "s").cloned().collect::<Vec<_>>(), vec![("s".into(), 1, "a".into()), ("s".into(), 2, "e".into())], "port 2 is gone with its wire; failures still go to E");
        crate::flows::spec::validate(&crate::flows::spec::parse(&fewer).unwrap()).unwrap();
    }

    /// `flow_read` tells a chat what the status port and the error port give, apart from the first
    /// output — what it needs to wire a node after either.
    #[test]
    fn a_saved_search_is_read_with_one_port_and_the_status_port_once_on() {
        let saved = crate::flows::spec::parse(&search_with_failures(false)).unwrap();
        assert_eq!(crate::flows::run::output_count(saved.nodes.iter().find(|n| n.id == "k").unwrap()), 2, "passages + error");
        let ports = crate::flows::outputs::other_ports(&saved);
        assert_eq!(ports["k"].iter().map(|(port, _)| *port).collect::<Vec<_>>(), vec![1], "only the error port");
        let (on, _) = apply_changes(&search_with_failures(false), &[json!({"node": "k", "params": {"searchStatus": true}})]).unwrap();
        let on = crate::flows::spec::parse(&on).unwrap();
        let ports = crate::flows::outputs::other_ports(&on);
        assert_eq!(ports["k"].iter().map(|(port, _)| *port).collect::<Vec<_>>(), vec![1, 2]);
        let status = ports["k"][0].1.sample.clone().unwrap();
        for key in ["query", "results", "complete", "partial", "semantic", "semanticReason", "semanticIndexing"] {
            assert!(status.get(key).is_some(), "{key} in {status}");
        }
        assert!(ports["k"][1].1.sample.clone().unwrap().get("error").is_some());
    }
}
