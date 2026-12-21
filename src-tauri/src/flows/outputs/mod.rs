//! What a node hands on, before it has run: a sample of the item it gives on its first output.
//!
//! **Why.** A flow is nodes that read each other's items (`$json.campo`, `$('Nodo').item.json.campo`).
//! Without this, the only way to know a node's fields was to run it: the editor suggested nothing
//! until then, and the model that writes flows guessed — `$json.result` where the agent gives
//! `$json.text`, `$json.severity` where it gives `$json.data.severity`. Declared here once, the same
//! sample feeds the editor (suggestions, the input panel and «lo que entregará» before a run), the
//! flow builder (each node type's output in its brief, the current flow's outputs, and a check of
//! the expressions it writes) and the chats (`flow_node_help`, `flow_read`).
//!
//! **A sample, not a promise.** The values are examples of the right type; what is declared is the
//! keys. A node whose answer depends on something outside the flow (an API, a tool, a query) is
//! [`Out::open`] — nothing is invented for it. A node that passes its items on gives what it got.
//!
//! **Read the way the engine reads parameters**: a missing one takes its default
//! ([`params::with_defaults`]), so a saved flow is described as it would run.

use std::collections::{HashMap, HashSet};

use serde_json::{json, Map, Value};

use super::params;
use super::spec::FlowSpec;

mod ai;
mod code_data;
mod git;
mod logic_transform;
mod app;
mod net;
mod triggers;

/// What a node gives on its first output.
#[derive(Debug, Clone, PartialEq)]
pub struct Out {
    /// An item like the ones it gives; `None` when it cannot be known before it runs.
    pub sample: Option<Value>,
    /// Whether the keys of `sample` are all it gives — so an expression that reads another top-level
    /// key of it is a mistake rather than a field this side did not know about.
    pub closed: bool,
}

impl Out {
    pub(super) fn item(sample: Value) -> Self {
        Out { sample: Some(sample), closed: true }
    }
    pub(super) fn open() -> Self {
        Out { sample: None, closed: false }
    }
    /// `fields` written into the item it received: as closed as that item was.
    pub(super) fn over(input: &Out, fields: Value) -> Self {
        let mut base = match &input.sample {
            Some(Value::Object(map)) => map.clone(),
            _ => Map::new(),
        };
        if let Value::Object(fields) = fields {
            for (key, value) in fields {
                base.insert(key, value);
            }
        }
        Out { sample: Some(Value::Object(base)), closed: input.closed && input.sample.is_some() }
    }
}

pub(super) fn s<'a>(params: &'a Value, key: &str) -> &'a str {
    params.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// A field path written as nested objects: `out.summary` → `{"out": {"summary": value}}`.
pub(super) fn at_path(path: &str, value: Value) -> Value {
    let mut out = value;
    for part in path.trim().rsplit('.').filter(|part| !part.is_empty()) {
        out = json!({ part: out });
    }
    out
}

/// A sample value of an answer field's `type`.
pub(super) fn typed_sample(kind: &str, name: &str) -> Value {
    match kind {
        "number" => json!(0.8),
        "integer" => json!(3),
        "boolean" => json!(true),
        "array" => json!([]),
        "object" => json!({}),
        _ => json!(format!("…{name}")),
    }
}

/// The object the answer fields describe (`schemaFields`), or the one a JSON schema does.
pub(super) fn answer_sample(params: &Value) -> Option<Value> {
    match s(params, "output") {
        "json" => {
            let mut out = Map::new();
            for field in params.get("schemaFields").and_then(Value::as_array).into_iter().flatten() {
                let name = field.get("name").and_then(Value::as_str).unwrap_or_default().trim();
                if !name.is_empty() {
                    out.insert(name.to_string(), typed_sample(field.get("type").and_then(Value::as_str).unwrap_or("string"), name));
                }
            }
            Some(Value::Object(out))
        }
        "schema" => {
            let schema: Value = serde_json::from_str(s(params, "schemaJson")).ok()?;
            Some(schema_sample(&schema))
        }
        _ => None,
    }
}

pub(super) fn schema_sample(schema: &Value) -> Value {
    match schema.get("type").and_then(Value::as_str) {
        Some("object") => {
            let mut out = Map::new();
            for (key, child) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
                out.insert(key.clone(), schema_sample(child));
            }
            Value::Object(out)
        }
        Some("array") => json!([]),
        Some(kind) => typed_sample(kind, "valor"),
        None => Value::Null,
    }
}

pub(super) fn usage() -> Value {
    json!({"inputTokens": 1200, "outputTokens": 300})
}

/// What `type_id` gives with these `params` (defaults filled in), when it gets `input` — open when
/// no family declares it.
pub fn of(type_id: &str, params: &Value, input: &Out) -> Out {
    known(type_id, params, input).unwrap_or_else(Out::open)
}

/// The family that declares `type_id`, if one does. Every node type of the catalogue is declared by
/// exactly one (`every_node_type_is_declared`), even if only as [`Out::open`] with the reason why.
fn known(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    let params = &params::with_defaults(type_id, params);
    triggers::of(type_id, params, input)
        .or_else(|| ai::of(type_id, params, input))
        .or_else(|| code_data::of(type_id, params, input))
        .or_else(|| git::of(type_id, params, input))
        .or_else(|| net::of(type_id, params, input))
        .or_else(|| app::of(type_id, params, input))
        .or_else(|| logic_transform::of(type_id, params, input))
}

/// Every node of `spec`'s first-output sample, read from the trigger down (see [`walk_spec`]).
pub fn for_spec(spec: &FlowSpec) -> HashMap<String, Out> {
    walk_spec(spec).0
}

/// The item a port other than the first gives, when it is not the first's: the knowledge search's
/// «estado» port (one item per question, `app_ops::search_status` plus the question). Every other
/// extra port (a Switch's cases, an If's false branch, a classifier's categories) hands on the same
/// item as the first, so it is `None` here and the first output's sample stands for it.
pub fn of_port(type_id: &str, params: &Value, port: u8) -> Option<Out> {
    let params = &params::with_defaults(type_id, params);
    match (type_id, port) {
        ("app.knowledge", 1) if super::nodes::knowhow::knowledge_status(params) => Some(Out::item(json!({
            "query": "…pregunta", "results": 0, "complete": true, "partial": [],
            "semantic": true, "semanticReason": null, "semanticIndexing": false,
        }))),
        _ => None,
    }
}

/// What a node's error port gives: the item it failed on, carrying its `error` (not known in full: it
/// is whatever reached the node).
fn error_item() -> Out {
    Out { sample: Some(json!({"error": "…mensaje del error"})), closed: false }
}

/// The ports of each node of `spec` that give something other than its first output, by node id and
/// port index: the extra ports [`of_port`] declares and the error port, when the node routes its
/// failures there. What the editor shows as the input of a node wired to one of them.
pub fn other_ports(spec: &FlowSpec) -> HashMap<String, Vec<(u8, Out)>> {
    let mut out = HashMap::new();
    for node in &spec.nodes {
        let base = super::catalog::output_count(&node.type_id, &node.params);
        let mut ports: Vec<(u8, Out)> = (1..base).filter_map(|port| Some((port, of_port(&node.type_id, &node.params, port)?))).collect();
        if super::run::has_error_output(node) {
            ports.push((base, error_item()));
        }
        if !ports.is_empty() {
            out.insert(node.id.clone(), ports);
        }
    }
    out
}

/// What travels `wire`: what its parent gives on that port — the first output's item, the item of a
/// port that gives another ([`of_port`]), or, out of the parent's error port, the item it failed on.
fn on_wire(spec: &FlowSpec, wire: &super::spec::Connection, parent_out: &Out) -> Out {
    let Some(parent) = spec.nodes.iter().find(|n| n.id == wire.from) else { return Out::open() };
    if wire.out >= super::catalog::output_count(&parent.type_id, &parent.params) {
        return error_item();
    }
    if wire.out > 0 {
        if let Some(other) = of_port(&parent.type_id, &parent.params, wire.out) {
            return other;
        }
    }
    parent_out.clone()
}

/// Each node's output, and the input it is described from: the item that reaches its input 0 — the
/// first wire there whose parent is known, so a loop's back wire (whose parent is still being worked
/// out) does not hide the real one. Nodes in a cycle, or disconnected, are worked out from no input.
fn walk_spec(spec: &FlowSpec) -> (HashMap<String, Out>, HashMap<String, Out>) {
    struct Walk<'a> {
        spec: &'a FlowSpec,
        done: HashMap<String, Out>,
        inputs: HashMap<String, Out>,
        visiting: HashSet<String>,
    }
    impl Walk<'_> {
        fn node(&mut self, id: &str) -> Option<Out> {
            if let Some(out) = self.done.get(id) {
                return Some(out.clone());
            }
            let node = self.spec.nodes.iter().find(|n| n.id == id)?;
            if !self.visiting.insert(id.to_string()) {
                return None; // still being worked out: a cycle
            }
            let mut wires: Vec<&super::spec::Connection> = self.spec.connections.iter().filter(|c| c.to == id).collect();
            wires.sort_by_key(|c| (c.input, c.out));
            let mut input = Out::open();
            for wire in wires {
                if let Some(parent) = self.node(&wire.from) {
                    let candidate = on_wire(self.spec, wire, &parent);
                    let known = candidate.sample.is_some();
                    if known || input.sample.is_none() {
                        input = candidate;
                    }
                    if known {
                        break;
                    }
                }
            }
            let out = of(&node.type_id, &node.params, &input);
            self.visiting.remove(id);
            self.inputs.insert(id.to_string(), input);
            self.done.insert(id.to_string(), out.clone());
            Some(out)
        }
    }
    let mut walk = Walk { spec, done: HashMap::new(), inputs: HashMap::new(), visiting: HashSet::new() };
    for node in &spec.nodes {
        if walk.node(&node.id).is_none() {
            walk.done.insert(node.id.clone(), Out::open());
        }
    }
    (walk.done, walk.inputs)
}

/// The node's own item for a reader that has no flow at hand (the builder's catalogue, the chats'
/// help): its keys and an example, or how it relates to its input. `None` for a node whose item
/// depends on what it calls.
pub fn describe(type_id: &str) -> Option<String> {
    if super::form::asks(type_id) {
        return Some("one item whose keys are its `fields` (each field's name), typed as declared".into());
    }
    let marker = json!({"…": "campos de la entrada"});
    let input = Out { sample: Some(marker.clone()), closed: false };
    // As a node added now starts (`params::fresh_values`): what the builder and the palette write.
    let out = of(type_id, &Value::Object(params::fresh_values(type_id)), &input);
    let sample = out.sample?;
    if sample == marker {
        return Some("passes its input items on unchanged".into());
    }
    let mut text = serde_json::to_string(&sample).ok()?;
    if text.len() > 400 {
        text = format!("{}…", text.chars().take(400).collect::<String>());
    }
    let mut said = if sample.get("…").is_some() { format!("its input item plus {text}") } else { text };
    if type_id == "app.knowledge" {
        let status = of_port(type_id, &json!({"searchStatus": true}), 1).and_then(|out| out.sample).unwrap_or_default();
        said.push_str(&format!(
            "; with searchStatus=true, output 1 (searchStatus) gives one item per question, passages found or not: {status} — `complete` false means a source was still being indexed (`partial` names it), so 0 results is not \"it does not exist\""
        ));
    }
    Some(said)
}

/// The top-level keys an expression in `text` reads from `$json` (`$json.a`, `$json["a"]`,
/// `$json?.a`) — what [`check_reads`] tests against the parent's sample.
fn json_reads(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find("$json") {
        let after = &rest[at + 5..];
        let after = after.strip_prefix('?').unwrap_or(after);
        let key: String = if let Some(tail) = after.strip_prefix('.') {
            tail.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$').collect()
        } else if let Some(tail) = after.strip_prefix("[\"").or_else(|| after.strip_prefix("['")) {
            tail.chars().take_while(|c| *c != '"' && *c != '\'').collect()
        } else {
            String::new()
        };
        if !key.is_empty() && !out.contains(&key) {
            out.push(key);
        }
        rest = &rest[at + 5..];
    }
    out
}

/// The names `$('Nombre')` / `$("Nombre")` / `$node["Nombre"]` point at in `text`.
fn node_refs(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for opener in ["$('", "$(\"", "$node[\"", "$node['"] {
        let mut rest = text;
        while let Some(at) = rest.find(opener) {
            let tail = &rest[at + opener.len()..];
            let close = if opener.ends_with('\'') { '\'' } else { '"' };
            if let Some(end) = tail.find(close) {
                let name = tail[..end].to_string();
                if !name.is_empty() && !out.contains(&name) {
                    out.push(name);
                }
            }
            rest = &rest[at + opener.len()..];
        }
    }
    out
}

fn expressions_in(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::String(text) if text.starts_with('=') || text.contains("{{") => out.push(text.clone()),
        Value::Array(list) => list.iter().for_each(|v| expressions_in(v, out)),
        Value::Object(map) => map.values().for_each(|v| expressions_in(v, out)),
        _ => {}
    }
}

/// What the expressions of `spec` read that is not there: a node named that the flow does not have,
/// or a top-level field of `$json` that the node's parent does not give — only where the parent's
/// item is known in full ([`Out::closed`]). Each problem names the node and says what it can read.
pub fn check_reads(spec: &FlowSpec) -> Vec<String> {
    let (_, inputs) = walk_spec(spec);
    let names: HashSet<&str> = spec.nodes.iter().map(|n| n.name.as_str()).collect();
    let mut problems = Vec::new();
    for node in &spec.nodes {
        let mut texts = Vec::new();
        expressions_in(&node.params, &mut texts);
        if texts.is_empty() {
            continue;
        }
        let joined = texts.join("\n");
        for name in node_refs(&joined) {
            if !names.contains(name.as_str()) {
                problems.push(format!("node \"{}\" reads $('{name}'), but the flow has no node named \"{name}\"", node.name));
            }
        }
        // The parent an item reaches this node from (input 0), when there is exactly one.
        let parents: Vec<&str> = spec.connections.iter().filter(|c| c.to == node.id && c.input == 0).map(|c| c.from.as_str()).collect();
        let [parent] = parents.as_slice() else { continue };
        let Some(out) = inputs.get(&node.id).filter(|out| out.closed) else { continue };
        let Some(Value::Object(sample)) = &out.sample else { continue };
        let parent_name = spec.nodes.iter().find(|n| n.id == *parent).map(|n| n.name.as_str()).unwrap_or(parent);
        for key in json_reads(&joined) {
            if !sample.contains_key(&key) {
                let keys: Vec<&str> = sample.keys().map(String::as_str).collect();
                problems.push(format!(
                    "node \"{}\" reads $json.{key}, but its input from \"{parent_name}\" has only: {} — use one of those, or $('Other node').item.json.field for an earlier node",
                    node.name,
                    keys.join(", ")
                ));
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flows::spec::{Connection, FlowNode};

    fn node(id: &str, name: &str, type_id: &str, params: Value) -> FlowNode {
        FlowNode { id: id.into(), type_id: type_id.into(), name: name.into(), pos: [0.0, 0.0], params, settings: json!({}), disabled: false }
    }

    fn wire(from: &str, to: &str) -> Connection {
        Connection { from: from.into(), out: 0, to: to.into(), input: 0 }
    }

    fn flow(nodes: Vec<FlowNode>, connections: Vec<Connection>) -> FlowSpec {
        FlowSpec { schema: crate::flows::spec::SCHEMA, nodes, connections, notes: vec![], settings: json!({}) }
    }

    #[test]
    fn an_agent_answering_in_fields_says_so_and_can_keep_its_input() {
        let manual = Out::item(json!({"incidente": "INC-1"}));
        let params = json!({"output": "json", "schemaFields": [{"name": "severidad", "type": "string"}, {"name": "minutos", "type": "integer"}]});
        let out = of("ai.agent", &params, &manual);
        let sample = out.sample.unwrap();
        assert_eq!(sample["data"], json!({"severidad": "…severidad", "minutos": 3}));
        assert!(sample.get("incidente").is_none(), "without «keep input» the item is the answer");
        let kept = of("ai.agent", &json!({"output": "json", "schemaFields": params["schemaFields"], "keepInput": true}), &manual);
        let kept = kept.sample.unwrap();
        assert_eq!(kept["incidente"], json!("INC-1"));
        assert!(kept.get("text").is_some());
    }

    #[test]
    fn shortcuts_write_into_the_item_they_got() {
        let input = Out::item(json!({"text": "hola"}));
        let classified = of("ai.classify", &json!({"categories": [{"name": "factura", "description": ""}]}), &input).sample.unwrap();
        assert_eq!(classified, json!({"text": "hola", "category": "factura"}));
        let summary = of("ai.summarize", &json!({}), &input).sample.unwrap();
        assert_eq!(summary["summary"], json!("…resumen"));
        assert_eq!(summary["text"], json!("hola"));
    }

    #[test]
    fn kubernetes_describes_each_operation() {
        let health = of("code.k8s", &json!({"k8sOp": "k8sHealth"}), &Out::open()).sample.unwrap();
        assert!(health.get("summary").is_some() && health.get("problems").is_some() && health.get("healthy").is_some());
        let yaml = of("code.k8s", &json!({"k8sOp": "k8sYaml", "k8sKind": "deployments"}), &Out::open()).sample.unwrap();
        assert!(yaml.get("yaml").is_some() && yaml.get("object").is_some());
        let rows = of("code.k8s", &json!({}), &Out::open()).sample.unwrap();
        assert_eq!(rows["kind"], json!("pods"), "the default operation lists pods");
    }

    #[test]
    fn items_flow_through_the_graph() {
        let spec = flow(
            vec![
                node("t", "Inicio", "trigger.manual", json!({"fields": [{"name": "servicio", "label": "Servicio", "type": "text", "required": true}]})),
                node("f", "Filtrar", "transform.filter", json!({})),
                node("s", "Campos", "transform.set", json!({"assignments": [{"name": "urgente", "type": "boolean", "value": true}]})),
            ],
            vec![wire("t", "f"), wire("f", "s")],
        );
        let outs = for_spec(&spec);
        assert_eq!(outs["f"].sample, outs["t"].sample, "a filter passes its items on");
        let set = outs["s"].sample.clone().unwrap();
        assert_eq!(set["urgente"], json!(true));
        assert!(set.get("servicio").is_some());
        assert!(outs["s"].closed);
    }

    #[test]
    fn reads_that_miss_are_named_with_what_is_there() {
        let spec = flow(
            vec![
                node("t", "Inicio", "trigger.manual", json!({})),
                node("a", "Agente", "ai.agent", json!({"prompt": "x"})),
                node("n", "Avisar", "app.notify", json!({"body": "={{ $json.result }} {{ $('Agnte').item.json.text }}"})),
            ],
            vec![wire("t", "a"), wire("a", "n")],
        );
        let problems = check_reads(&spec);
        assert_eq!(problems.len(), 2, "{problems:?}");
        assert!(problems.iter().any(|p| p.contains("no node named \"Agnte\"")));
        assert!(problems.iter().any(|p| p.contains("$json.result") && p.contains("text")));
        // Reading what is there, or past an item that is not known in full, is fine.
        let fine = flow(
            vec![
                node("h", "Hook", "net.http", json!({})),
                node("n", "Avisar", "app.notify", json!({"body": "={{ $json.anything }}"})),
            ],
            vec![wire("h", "n")],
        );
        assert!(check_reads(&fine).is_empty());
    }

    #[test]
    fn the_brief_line_says_how_an_item_relates_to_its_input() {
        assert_eq!(describe("transform.filter").as_deref(), Some("passes its input items on unchanged"));
        assert!(describe("ai.classify").unwrap().starts_with("its input item plus"));
        let agent = describe("ai.agent").unwrap();
        assert!(agent.starts_with("its input item plus") && agent.contains("\"text\""), "a new agent keeps its input: {agent}");
        assert!(describe("trigger.manual").unwrap().contains("fields"));
        assert!(describe("code.js").is_none(), "what the user's code returns is not known");
    }

    #[test]
    fn an_error_port_carries_the_error_and_a_loop_back_wire_does_not_hide_the_parent() {
        let mut errors = wire("k", "say");
        errors.out = 1;
        let spec = flow(
            vec![
                node("t", "Inicio", "trigger.manual", json!({})),
                node("k", "Cluster", "code.k8s", json!({"k8sOp": "k8sHealth"})),
                node("say", "Avisar", "app.notify", json!({"body": "={{ $json.error }}"})),
            ],
            vec![wire("t", "k"), errors],
        );
        let outs = for_spec(&spec);
        assert!(outs["say"].sample.as_ref().unwrap().get("error").is_some(), "{:?}", outs["say"]);
        assert!(check_reads(&spec).is_empty(), "{:?}", check_reads(&spec));
    }

    /// Every node type is looked at: declared with its item, said to pass its input on, or declared
    /// open on purpose (its family says why). A node added later fails here until it is.
    #[test]
    fn every_node_type_is_declared() {
        let missing: Vec<&str> = crate::flows::catalog::CATALOG
            .iter()
            .map(|d| d.type_id)
            .filter(|type_id| known(type_id, &json!({}), &Out::open()).is_none())
            .collect();
        assert!(missing.is_empty(), "{} node types declare nothing: {missing:?}", missing.len());
    }

    #[test]
    fn expression_reads_are_found_in_every_spelling() {
        assert_eq!(json_reads("{{ $json.a.b }} {{ $json[\"c d\"] }} {{ $json?.e }}"), ["a", "c d", "e"]);
        assert_eq!(node_refs("{{ $('Uno').item.json.x }} {{ $node[\"Dos\"].json }}"), ["Uno", "Dos"]);
    }

    /// A node after the status port reads the status, not a passage: suggestions and the check of
    /// reads follow the port the wire leaves. A flow saved before the port reads as it did.
    #[test]
    fn a_node_after_the_status_port_is_checked_against_the_status() {
        let search = |status: bool| node("k", "Buscar", "app.knowledge", json!({"project": "p1", "knowledgeQuery": "x", "searchStatus": status}));
        let reader = |body: &str| node("n", "Avisar", "app.notify", json!({"body": body}));
        let on_status = |body: &str| flow(vec![search(true), reader(body)], vec![Connection { from: "k".into(), out: 1, to: "n".into(), input: 0 }]);
        assert!(check_reads(&on_status("={{ $json.complete }} {{ $json.results }} {{ $json.partial }}")).is_empty());
        let wrong = check_reads(&on_status("={{ $json.snippet }}"));
        assert_eq!(wrong.len(), 1, "{wrong:?}");
        assert!(wrong[0].contains("complete"), "names what the status has: {wrong:?}");
        // The passages' port, on or off, still gives passages.
        for status in [false, true] {
            let spec = flow(vec![search(status), reader("={{ $json.snippet }} {{ $json.path }}")], vec![wire("k", "n")]);
            assert!(check_reads(&spec).is_empty(), "status={status}");
        }
        assert_eq!(of_port("app.knowledge", &json!({}), 1), None, "a saved search has no status port");
        assert_eq!(of_port("logic.switch", &json!({}), 1), None, "a Switch's cases hand on the same item");
        assert!(describe("app.knowledge").unwrap().contains("searchStatus"));
    }
}
