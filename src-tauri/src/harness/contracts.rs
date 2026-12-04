//! Contracts between repositories: OpenAPI documents a repository provides and others consume,
//! versioned by content, with a deterministic comparison of two versions. A port of HDP's
//! `systems/contract-compatibility/openapi-diff.ts`, rule for rule: every difference is `breaking`,
//! `non-breaking` or `unknown` — what the comparison cannot analyse is unknown, never "compatible",
//! because a schema that still validates can change meaning, authorization or effects.
//!
//! The registry is `harness.yaml` › `contracts` in the providing repository (HDP's format); each
//! version seen is kept, so a consumer can be compared with the version it was built against.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use rusqlite::{params, Connection};
use serde::Serialize;
use serde_json::{Map, Value};

use super::files::{self, DeclaredContract};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// `breaking`, `unknown`, `non-breaking`.
    pub class: String,
    pub rule: String,
    pub location: String,
    pub message: String,
}

const METHODS: [&str; 8] = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];
const COMBINATORS: [&str; 5] = ["oneOf", "anyOf", "allOf", "not", "discriminator"];

struct Operation<'a> {
    key: String,
    definition: &'a Map<String, Value>,
    shared: Vec<Value>,
}

fn parse(text: &str) -> Result<Value, String> {
    let value = files::yaml_value(text, "contract").map_err(|e| e.message)?;
    if value.is_object() { Ok(value) } else { Err("the document is not an object".into()) }
}

fn operations(document: &Value) -> Vec<Operation<'_>> {
    let mut out = Vec::new();
    let Some(paths) = document.get("paths").and_then(Value::as_object) else { return out };
    let mut keys: Vec<&String> = paths.keys().collect();
    keys.sort();
    for path in keys {
        let Some(item) = paths[path].as_object() else { continue };
        for method in METHODS {
            if let Some(definition) = item.get(method).and_then(Value::as_object) {
                out.push(Operation {
                    key: format!("{} {path}", method.to_uppercase()),
                    definition,
                    shared: item.get("parameters").and_then(Value::as_array).cloned().unwrap_or_default(),
                });
            }
        }
    }
    out
}

struct Diff<'a> {
    base: &'a Value,
    next: &'a Value,
    changes: Vec<Change>,
}

impl Diff<'_> {
    fn add(&mut self, class: &str, rule: &str, location: &str, message: String) {
        let change = Change { class: class.into(), rule: rule.into(), location: location.into(), message };
        if !self.changes.iter().any(|c| c.rule == change.rule && c.location == change.location && c.message == change.message) {
            self.changes.push(change);
        }
    }
}

/// The differences from `baseline` to `candidate`, breaking first.
pub fn diff_openapi(baseline: &str, candidate: &str) -> Vec<Change> {
    let (base, next) = match (parse(baseline), parse(candidate)) {
        (Ok(b), Ok(n)) => (b, n),
        (Err(e), _) | (_, Err(e)) => {
            return vec![Change {
                class: "unknown".into(),
                rule: "contract-not-readable".into(),
                location: "(document)".into(),
                message: format!("a version of the contract could not be read: {e}"),
            }]
        }
    };
    let mut d = Diff { base: &base, next: &next, changes: Vec::new() };
    let before = operations(&base);
    let after = operations(&next);
    for op in &before {
        match after.iter().find(|o| o.key == op.key) {
            None => d.add("breaking", "operation-removed", &op.key, format!("{} was removed", op.key)),
            Some(next_op) => compare_operation(&mut d, op, next_op),
        }
    }
    for op in &after {
        if !before.iter().any(|o| o.key == op.key) {
            d.add("non-breaking", "operation-added", &op.key, format!("{} was added", op.key));
        }
    }
    if base.get("security") != next.get("security") {
        d.add("unknown", "security-changed", "(document)", "the security requirements changed; who is authorized must be shown by tests".into());
    }
    let order = |c: &str| match c {
        "breaking" => 0,
        "unknown" => 1,
        _ => 2,
    };
    let mut changes = d.changes;
    changes.sort_by(|a, b| order(&a.class).cmp(&order(&b.class)).then_with(|| a.location.cmp(&b.location)).then_with(|| a.rule.cmp(&b.rule)));
    changes
}

fn resolve<'a>(value: &'a Value, document: &'a Value) -> &'a Value {
    let mut current = value;
    for _ in 0..16 {
        let Some(reference) = current.get("$ref").and_then(Value::as_str) else { return current };
        let Some(pointer) = reference.strip_prefix('#') else { return current };
        match document.pointer(pointer) {
            Some(target) => current = target,
            None => return current,
        }
    }
    current
}

fn parameters<'a>(op: &'a Operation<'a>, document: &'a Value) -> BTreeMap<String, &'a Value> {
    let mut map = BTreeMap::new();
    let declared = op.definition.get("parameters").and_then(Value::as_array).map(Vec::as_slice).unwrap_or(&[]);
    for raw in op.shared.iter().chain(declared) {
        let parameter = resolve(raw, document);
        if let Some(name) = parameter.get("name").and_then(Value::as_str) {
            let place = parameter.get("in").and_then(Value::as_str).unwrap_or("query");
            map.insert(format!("{place}:{name}"), parameter);
        }
    }
    map
}

fn required(v: &Value) -> bool {
    v.get("required") == Some(&Value::Bool(true))
}

fn compare_operation(d: &mut Diff<'_>, before: &Operation<'_>, after: &Operation<'_>) {
    let key = before.key.as_str();
    let (base, next) = (d.base, d.next);
    let old_params = parameters(before, base);
    let new_params = parameters(after, next);
    for (name, parameter) in &new_params {
        let location = format!("{key} parameter {name}");
        match old_params.get(name) {
            None if required(parameter) => d.add("breaking", "request-parameter-required-added", key, format!("{location} is new and required")),
            None => d.add("non-breaking", "request-parameter-added", key, format!("{location} is new and optional")),
            Some(previous) => {
                if required(parameter) && !required(previous) {
                    d.add("breaking", "request-parameter-became-required", key, format!("{location} became required"));
                }
                compare_schema(d, previous.get("schema"), parameter.get("schema"), "request", key, &location, 0);
            }
        }
    }
    for name in old_params.keys() {
        if !new_params.contains_key(name) {
            d.add("non-breaking", "request-parameter-removed", key, format!("{key} parameter {name} is no longer accepted"));
        }
    }

    let old_body = before.definition.get("requestBody").map(|b| resolve(b, base));
    let new_body = after.definition.get("requestBody").map(|b| resolve(b, next));
    if new_body.is_some_and(required) && !old_body.is_some_and(required) {
        d.add("breaking", "request-body-became-required", key, format!("{key} now requires a request body"));
    }
    if let (Some(old), Some(new)) = (old_body, new_body) {
        compare_content(d, old.get("content"), new.get("content"), "request", key, &format!("{key} request"));
    }

    let empty = Map::new();
    let old_responses = before.definition.get("responses").and_then(Value::as_object).unwrap_or(&empty);
    let new_responses = after.definition.get("responses").and_then(Value::as_object).unwrap_or(&empty);
    for (status, response) in old_responses {
        let Some(next_response) = new_responses.get(status) else {
            d.add("breaking", "response-status-removed", key, format!("{key} no longer answers {status}"));
            continue;
        };
        let (previous, now) = (resolve(response, base), resolve(next_response, next));
        compare_content(d, previous.get("content"), now.get("content"), "response", key, &format!("{key} response {status}"));
    }
    for status in new_responses.keys() {
        if !old_responses.contains_key(status) {
            let success = status.starts_with('2');
            d.add(
                if success { "unknown" } else { "non-breaking" },
                "response-status-added",
                key,
                format!("{key} can now answer {status}{}", if success { "; consumers may not handle a new success answer" } else { "" }),
            );
        }
    }
    if before.definition.get("security") != after.definition.get("security") {
        d.add("unknown", "security-changed", key, format!("{key} changed its security requirements"));
    }
}

fn compare_content(d: &mut Diff<'_>, before: Option<&Value>, after: Option<&Value>, direction: &str, key: &str, location: &str) {
    let empty = Map::new();
    let old = before.and_then(Value::as_object).unwrap_or(&empty);
    let new = after.and_then(Value::as_object).unwrap_or(&empty);
    for (media, previous) in old {
        match new.get(media).filter(|v| v.is_object()) {
            None => d.add("breaking", &format!("{direction}-media-type-removed"), key, format!("{location} no longer uses {media}")),
            Some(next) => compare_schema(d, previous.get("schema"), next.get("schema"), direction, key, location, 0),
        }
    }
}

fn compare_schema(d: &mut Diff<'_>, before: Option<&Value>, after: Option<&Value>, direction: &str, key: &str, location: &str, depth: usize) {
    let before = before.map(|v| resolve(v, d.base)).filter(|v| v.is_object());
    let after = after.map(|v| resolve(v, d.next)).filter(|v| v.is_object());
    let (Some(before), Some(after)) = (before, after) else {
        if before.is_some() != after.is_some() {
            d.add("unknown", "schema-not-analyzable", key, format!("{location}: a schema was added or removed"));
        }
        return;
    };
    let unresolved = |s: &Value| s.get("$ref").is_some();
    let combined = |s: &Value| COMBINATORS.iter().any(|k| s.get(*k).is_some());
    if depth > 12 || unresolved(before) || unresolved(after) || combined(before) || combined(after) {
        if before != after {
            d.add("unknown", "schema-not-analyzable", key, format!("{location}: the schema changed in a way this comparison cannot classify"));
        }
        return;
    }
    let null = Value::Null;
    let (old_type, new_type) = (before.get("type").unwrap_or(&null), after.get("type").unwrap_or(&null));
    if old_type != new_type {
        d.add("breaking", &format!("{direction}-type-changed"), key, format!("{location}: type changed from {old_type} to {new_type}"));
        return;
    }
    let (old_format, new_format) = (before.get("format"), after.get("format"));
    if old_format != new_format {
        let show = |f: Option<&Value>| f.and_then(Value::as_str).unwrap_or("none").to_string();
        d.add("unknown", "format-changed", key, format!("{location}: format changed from {} to {}", show(old_format), show(new_format)));
    }

    let as_list = |v: &Value| v.get("enum").and_then(Value::as_array).map(|a| a.iter().map(|x| x.to_string()).collect::<Vec<_>>());
    let (old_enum, new_enum) = (as_list(before), as_list(after));
    if old_enum.is_some() || new_enum.is_some() {
        let old_or_new = old_enum.clone().or(new_enum.clone()).unwrap_or_default();
        let new_or_old = new_enum.clone().or(old_enum.clone()).unwrap_or_default();
        let removed: Vec<String> = old_enum.clone().unwrap_or_default().into_iter().filter(|v| !new_or_old.contains(v)).collect();
        let added: Vec<String> = new_enum.clone().unwrap_or_default().into_iter().filter(|v| !old_or_new.contains(v)).collect();
        if direction == "request" && (!removed.is_empty() || (old_enum.is_none() && new_enum.is_some())) {
            let detail = if removed.is_empty() { String::new() } else { format!(" ({})", removed.join(", ")) };
            d.add("breaking", "request-enum-narrowed", key, format!("{location}: values no longer accepted{detail}"));
        }
        if direction == "response" && (!added.is_empty() || (old_enum.is_some() && new_enum.is_none())) {
            let detail = if added.is_empty() { String::new() } else { format!(" ({})", added.join(", ")) };
            d.add("unknown", "response-enum-widened", key, format!("{location}: new values may be returned{detail}; consumers may not handle them"));
        }
        if direction == "request" && !added.is_empty() {
            d.add("non-breaking", "request-enum-widened", key, format!("{location}: more values accepted ({})", added.join(", ")));
        }
    }

    let empty = Map::new();
    let old_props = before.get("properties").and_then(Value::as_object).unwrap_or(&empty);
    let new_props = after.get("properties").and_then(Value::as_object).unwrap_or(&empty);
    let names = |v: &Value| -> BTreeSet<String> { v.get("required").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default() };
    let (old_required, new_required) = (names(before), names(after));
    for (name, previous) in old_props {
        let at = format!("{location}.{name}");
        let Some(next) = new_props.get(name) else {
            if direction == "response" {
                d.add("breaking", "response-property-removed", key, format!("{at} is no longer returned"));
            } else {
                d.add("non-breaking", "request-property-removed", key, format!("{at} is no longer read"));
            }
            continue;
        };
        if direction == "request" && new_required.contains(name) && !old_required.contains(name) {
            d.add("breaking", "request-property-became-required", key, format!("{at} became required"));
        }
        if direction == "response" && old_required.contains(name) && !new_required.contains(name) {
            d.add("breaking", "response-property-became-optional", key, format!("{at} is no longer guaranteed"));
        }
        compare_schema(d, Some(previous), Some(next), direction, key, &at, depth + 1);
    }
    for name in new_props.keys().filter(|n| !old_props.contains_key(*n)) {
        let at = format!("{location}.{name}");
        if direction == "request" && new_required.contains(name) {
            d.add("breaking", "request-property-required-added", key, format!("{at} is new and required"));
        } else {
            d.add("non-breaking", &format!("{direction}-property-added"), key, format!("{at} was added"));
        }
    }
    if before.get("items").is_some() || after.get("items").is_some() {
        compare_schema(d, before.get("items"), after.get("items"), direction, key, &format!("{location}[]"), depth + 1);
    }
}

/// A contract as found in its provider's working tree now.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub id: String,
    pub provider: String,
    pub path: String,
    pub kind: String,
    pub consumers: Vec<String>,
    pub version: String,
    #[serde(skip)]
    pub body: String,
}

/// The contracts `provider` declares in its `harness.yaml`, read from its working tree.
pub fn declared(provider: &str, root: &Path) -> (Vec<Found>, Vec<String>) {
    let mut gaps = Vec::new();
    let config = match files::read_harness(root) {
        Ok(config) => config,
        Err(e) => return (Vec::new(), vec![e.message]),
    };
    let found = config
        .contracts
        .into_iter()
        .filter(|c: &DeclaredContract| c.provider.eq_ignore_ascii_case(provider) || c.provider.is_empty())
        .filter_map(|c| match std::fs::read_to_string(root.join(&c.path)) {
            Ok(body) => Some(Found {
                version: super::sha256(body.as_bytes())[..16].to_string(),
                id: c.id,
                provider: provider.to_string(),
                kind: c.kind.unwrap_or_else(|| "openapi".into()),
                consumers: c.consumers,
                path: c.path,
                body,
            }),
            Err(e) => {
                gaps.push(format!("{provider}: contract {} at {} cannot be read: {e}", c.id, c.path));
                None
            }
        })
        .collect();
    (found, gaps)
}

/// Keeps this version of a contract, once.
pub fn record(conn: &Connection, workspace_id: &str, found: &Found) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO harness_contract_versions (workspace_id, contract_id, provider, version, path, body, recorded_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![workspace_id, found.id, found.provider, found.version, found.path, found.body, super::now()],
    )?;
    Ok(())
}

/// The versions of a contract seen, newest first: `(version, recorded_at, body)`.
pub fn versions(conn: &Connection, workspace_id: &str, contract_id: &str) -> Vec<(String, String, String)> {
    let Ok(mut stmt) = conn.prepare(
        "SELECT version, recorded_at, body FROM harness_contract_versions WHERE workspace_id = ?1 AND contract_id = ?2 ORDER BY recorded_at DESC",
    ) else {
        return Vec::new();
    };
    stmt.query_map(params![workspace_id, contract_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map(|rows| rows.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

/// The comparison of the contract a task changed: its file at the task's baseline commit against
/// the working tree. `None` when the file did not change. A non-OpenAPI contract that changed is
/// `unknown`: its compatibility is not something this module can say.
pub fn changed_in_task(root: &Path, baseline: &str, contract: &Found) -> Option<Vec<Change>> {
    let before = super::candidate::show(root, baseline, &contract.path).map(|b| String::from_utf8_lossy(&b).into_owned());
    match before {
        Some(before) if before == contract.body => None,
        None => Some(vec![Change { class: "non-breaking".into(), rule: "contract-added".into(), location: "(document)".into(), message: format!("{} is new", contract.id) }]),
        Some(before) if contract.kind == "openapi" => Some(diff_openapi(&before, &contract.body)),
        Some(_) => Some(vec![Change {
            class: "unknown".into(),
            rule: "contract-not-analyzable".into(),
            location: "(document)".into(),
            message: format!("{} ({}) changed and its compatibility cannot be compared here", contract.id, contract.kind),
        }]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const V1: &str = r##"
openapi: 3.0.0
paths:
  /reservations:
    get:
      parameters:
        - {name: from, in: query, schema: {type: string}}
      responses:
        "200":
          content:
            application/json:
              schema: {$ref: "#/components/schemas/List"}
    post:
      requestBody:
        content:
          application/json:
            schema:
              type: object
              required: [start]
              properties:
                start: {type: string}
                kind: {type: string, enum: [a, b]}
      responses:
        "201": {description: created}
  /old:
    delete:
      responses: {"204": {description: gone}}
components:
  schemas:
    List:
      type: object
      required: [items]
      properties:
        items: {type: array, items: {type: string}}
        total: {type: integer}
"##;

    #[test]
    fn classifies_like_hdp() {
        let v2 = V1
            .replace("  /old:\n    delete:\n      responses: {\"204\": {description: gone}}\n", "")
            .replace("required: [start]", "required: [start, end]\n              ")
            .replace("kind: {type: string, enum: [a, b]}", "kind: {type: string, enum: [a, b, c]}\n                end: {type: string}")
            .replace("required: [items]", "required: []")
            .replace("total: {type: integer}", "total: {type: string}")
            .replace("- {name: from, in: query, schema: {type: string}}", "- {name: from, in: query, schema: {type: string}}\n        - {name: page, in: query, schema: {type: integer}}");
        let changes = diff_openapi(V1, &v2);
        let rules: Vec<(&str, &str)> = changes.iter().map(|c| (c.class.as_str(), c.rule.as_str())).collect();
        assert!(rules.contains(&("breaking", "operation-removed")), "{rules:?}");
        assert!(rules.contains(&("breaking", "request-property-required-added")), "{rules:?}");
        assert!(rules.contains(&("breaking", "response-property-became-optional")), "{rules:?}");
        assert!(rules.contains(&("breaking", "response-type-changed")), "{rules:?}");
        assert!(rules.contains(&("non-breaking", "request-enum-widened")), "{rules:?}");
        assert!(rules.contains(&("non-breaking", "request-parameter-added")), "{rules:?}");
        assert_eq!(changes[0].class, "breaking", "breaking first");
        assert!(diff_openapi(V1, V1).is_empty());
        assert_eq!(diff_openapi("{", V1)[0].rule, "contract-not-readable");
    }
}
