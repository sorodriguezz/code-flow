//! OpenAPI 3.x and Swagger 2.0, compared operation by operation.
//!
//! A schema is read in a direction. What a client **sends** (a parameter, a request body) breaks
//! when the server asks for more or accepts less: a new required property, a value taken out of
//! an enum. What a client **receives** breaks the other way round: a property that went away or
//! may now be absent, a value added to an enum its code switches over. The same schema change is
//! therefore a break on one side and safe on the other, and [`Side`] is what tells them apart.
//!
//! `$ref`s are followed inside each document (`#/components/…`, `#/definitions/…`); a reference to
//! another file is compared as the reference itself, since the other file is not in hand.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde_json::Value;

use super::{Change, Level, Notes, Words};

const METHODS: [&str; 8] = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
/// How deep a schema is followed: enough for any real payload, and an end for one that recurses.
pub(super) const DEPTH: usize = 16;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    /// What a client sends.
    Request,
    /// What a client receives.
    Response,
}

pub(super) fn parse(text: &str, which: &str) -> Result<Value, String> {
    let text = text.trim_start_matches('\u{feff}');
    if text.trim_start().starts_with('{') {
        return serde_json::from_str(text).map_err(|error| format!("{which}: {error}"));
    }
    crate::harness::files::yaml_value(text, which).map_err(|error| error.to_string())
}

/// A document, to follow its references in.
#[derive(Clone, Copy)]
pub(super) struct Doc<'a> {
    pub(super) root: &'a Value,
}

impl<'a> Doc<'a> {
    /// `value`, or what it refers to inside this document.
    pub(super) fn resolve(&self, mut value: &'a Value) -> &'a Value {
        for _ in 0..12 {
            let Some(target) = value.get("$ref").and_then(Value::as_str).and_then(|r| r.strip_prefix('#')).and_then(|pointer| self.root.pointer(pointer)) else { break };
            value = target;
        }
        value
    }
}

/// `/orders/{id}` and `/orders/{orderId}` are one path: the name of a path parameter is not part
/// of the address.
pub(super) fn path_key(path: &str) -> String {
    let mut out = String::new();
    let mut inside = false;
    for ch in path.chars() {
        match ch {
            '{' => {
                inside = true;
                out.push_str("{}");
            }
            '}' => inside = false,
            _ if !inside => out.push(ch),
            _ => {}
        }
    }
    out.trim_end_matches('/').to_string()
}

pub(super) struct Operation<'a> {
    /// `GET /orders/{id}`, with the path as the new version writes it.
    pub(super) label: String,
    pub(super) item: &'a Value,
    pub(super) op: &'a Value,
}

pub(super) fn operations<'a>(doc: Doc<'a>) -> BTreeMap<(String, &'static str), Operation<'a>> {
    let mut out = BTreeMap::new();
    let Some(paths) = doc.root.get("paths").and_then(Value::as_object) else { return out };
    for (path, item) in paths {
        let item = doc.resolve(item);
        for method in METHODS {
            if let Some(op) = item.get(method).filter(|op| op.is_object()) {
                out.insert((path_key(path), method), Operation { label: format!("{} {path}", method.to_uppercase()), item, op });
            }
        }
    }
    out
}

/// The parameters of an operation — the path's, overridden by its own — by where they go and
/// their name. A Swagger 2 `body` or `formData` parameter is the request body, not one of these.
pub(super) fn parameters<'a>(doc: Doc<'a>, operation: &Operation<'a>) -> BTreeMap<(String, String), &'a Value> {
    let mut out = BTreeMap::new();
    for source in [operation.item, operation.op] {
        for param in source.get("parameters").and_then(Value::as_array).into_iter().flatten() {
            let param = doc.resolve(param);
            let place = param.get("in").and_then(Value::as_str).unwrap_or("");
            let name = param.get("name").and_then(Value::as_str).unwrap_or("");
            if name.is_empty() || place == "body" || place == "formData" {
                continue;
            }
            // Header names are case-insensitive.
            let name = if place == "header" { name.to_ascii_lowercase() } else { name.to_string() };
            out.insert((place.to_string(), name), param);
        }
    }
    out
}

pub(super) fn required(value: &Value) -> bool {
    value.get("required").and_then(Value::as_bool).unwrap_or(false)
}

/// What an operation takes or gives as a body: whether it must be there, and its schema per
/// content type (`*` for Swagger 2, which names the type elsewhere).
pub(super) struct Body<'a> {
    pub(super) required: bool,
    pub(super) content: BTreeMap<String, Option<&'a Value>>,
}

fn content(holder: &Value) -> BTreeMap<String, Option<&Value>> {
    let mut out = BTreeMap::new();
    if let Some(types) = holder.get("content").and_then(Value::as_object) {
        for (kind, media) in types {
            // `application/json; charset=utf-8` is `application/json`.
            out.insert(kind.split(';').next().unwrap_or(kind).trim().to_ascii_lowercase(), media.get("schema"));
        }
    } else if let Some(schema) = holder.get("schema") {
        out.insert("*".to_string(), Some(schema));
    }
    out
}

pub(super) fn request_body<'a>(doc: Doc<'a>, operation: &Operation<'a>) -> Option<Body<'a>> {
    if let Some(body) = operation.op.get("requestBody") {
        let body = doc.resolve(body);
        return Some(Body { required: required(body), content: content(body) });
    }
    // Swagger 2: the one parameter that is the body.
    for source in [operation.op, operation.item] {
        for param in source.get("parameters").and_then(Value::as_array).into_iter().flatten() {
            let param = doc.resolve(param);
            if param.get("in").and_then(Value::as_str) == Some("body") {
                return Some(Body { required: required(param), content: content(param) });
            }
        }
    }
    None
}

pub(super) fn types(schema: &Value) -> (BTreeSet<String>, bool) {
    let mut names = BTreeSet::new();
    match schema.get("type") {
        Some(Value::String(name)) => {
            names.insert(name.clone());
        }
        Some(Value::Array(list)) => names.extend(list.iter().filter_map(Value::as_str).map(str::to_string)),
        _ => {}
    }
    let nullable = names.remove("null") || schema.get("nullable").and_then(Value::as_bool).unwrap_or(false) || schema.get("x-nullable").and_then(Value::as_bool).unwrap_or(false);
    (names, nullable)
}

pub(super) fn enum_of(schema: &Value) -> Option<BTreeSet<String>> {
    schema.get("enum").and_then(Value::as_array).map(|values| values.iter().map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).collect())
}

pub(super) fn names(set: &BTreeSet<String>) -> String {
    set.iter().cloned().collect::<Vec<_>>().join(" | ")
}

struct Walk<'a, 'n> {
    old: Doc<'a>,
    new: Doc<'a>,
    notes: &'n mut Notes,
    /// Pairs of schemas already compared on this path: a schema that contains itself ends here.
    seen: HashSet<(usize, usize)>,
}

impl<'a> Walk<'a, '_> {
    fn schema(&mut self, side: Side, at: &str, old: &'a Value, new: &'a Value, depth: usize) {
        let (old, new) = (self.old.resolve(old), self.new.resolve(new));
        if depth > DEPTH || !self.seen.insert((old as *const Value as usize, new as *const Value as usize)) {
            return;
        }
        let sending = side == Side::Request;

        let ((was, was_null), (now, now_null)) = (types(old), types(new));
        if !was.is_empty() && !now.is_empty() && was != now {
            // Widening what is accepted, or narrowing what is returned, breaks nobody.
            let widened = was.len() == 1 && now.len() == 1 && was.contains("integer") && now.contains("number");
            let narrowed = was.len() == 1 && now.len() == 1 && was.contains("number") && now.contains("integer");
            let fine = if sending { widened || now.is_superset(&was) } else { narrowed || now.is_subset(&was) };
            let (es, en) = (format!("el tipo cambió: {} → {}", names(&was), names(&now)), format!("type changed: {} → {}", names(&was), names(&now)));
            self.notes.add(if fine { Level::Safe } else { Level::Breaking }, "schema.type", at, es, en);
            return;
        }
        let (was_format, now_format) = (old.get("format").and_then(Value::as_str).unwrap_or(""), new.get("format").and_then(Value::as_str).unwrap_or(""));
        if was_format != now_format {
            let show = |f: &str| if f.is_empty() { "—".to_string() } else { f.to_string() };
            self.notes.add(Level::Info, "schema.format", at, format!("el formato cambió: {} → {}", show(was_format), show(now_format)), format!("format changed: {} → {}", show(was_format), show(now_format)));
        }
        if sending && was_null && !now_null {
            self.notes.add(Level::Breaking, "schema.nullable", at, "ya no acepta null", "no longer accepts null");
        } else if !sending && !was_null && now_null {
            self.notes.add(Level::Breaking, "schema.nullable", at, "ahora puede venir null", "can now be null");
        }

        match (enum_of(old), enum_of(new)) {
            (Some(was), Some(now)) => {
                let gone: BTreeSet<String> = was.difference(&now).cloned().collect();
                let fresh: BTreeSet<String> = now.difference(&was).cloned().collect();
                if !gone.is_empty() {
                    self.notes.add(if sending { Level::Breaking } else { Level::Safe }, "enum.removed", at, format!("valores quitados del enum: {}", names(&gone)), format!("enum values removed: {}", names(&gone)));
                }
                if !fresh.is_empty() {
                    let (es, en) = if sending {
                        (format!("valores nuevos en el enum: {}", names(&fresh)), format!("new enum values: {}", names(&fresh)))
                    } else {
                        (format!("la respuesta puede traer valores nuevos: {}", names(&fresh)), format!("the response can carry new values: {}", names(&fresh)))
                    };
                    self.notes.add(if sending { Level::Safe } else { Level::Breaking }, "enum.added", at, es, en);
                }
            }
            (None, Some(now)) if sending => self.notes.add(Level::Breaking, "enum.restricted", at, format!("ahora solo acepta: {}", names(&now)), format!("now only accepts: {}", names(&now))),
            (Some(_), None) if !sending => self.notes.add(Level::Breaking, "enum.opened", at, "dejó de ser un enum: puede venir cualquier valor", "no longer an enum: any value can come back"),
            _ => {}
        }

        let props = |schema: &'a Value| schema.get("properties").and_then(Value::as_object);
        let must = |schema: &Value| -> BTreeSet<String> { schema.get("required").and_then(Value::as_array).map(|list| list.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default() };
        if let (Some(was), Some(now)) = (props(old), props(new)) {
            let (was_must, now_must) = (must(old), must(new));
            for (name, old_prop) in was {
                let here = if at.ends_with(' ') || at.is_empty() { format!("{at}{name}") } else { format!("{at}.{name}") };
                match now.get(name) {
                    None if sending => self.notes.add(Level::Info, "property.removed", &here, "la propiedad ya no se lee", "the property is no longer read"),
                    None => self.notes.add(Level::Breaking, "property.removed", &here, "la propiedad ya no viene en la respuesta", "the property is no longer in the response"),
                    Some(new_prop) => {
                        match (was_must.contains(name), now_must.contains(name)) {
                            (false, true) if sending => self.notes.add(Level::Breaking, "property.required", &here, "ahora es obligatoria", "is now required"),
                            (true, false) if sending => self.notes.add(Level::Safe, "property.optional", &here, "dejó de ser obligatoria", "is no longer required"),
                            (true, false) => self.notes.add(Level::Breaking, "property.optional", &here, "ya no está garantizada: puede faltar", "is no longer guaranteed: it can be absent"),
                            (false, true) => self.notes.add(Level::Safe, "property.required", &here, "ahora viene siempre", "is now always present"),
                            _ => {}
                        }
                        self.schema(side, &here, old_prop, new_prop, depth + 1);
                    }
                }
            }
            for name in now.keys().filter(|name| !was.contains_key(*name)) {
                let here = if at.ends_with(' ') || at.is_empty() { format!("{at}{name}") } else { format!("{at}.{name}") };
                if sending && now_must.contains(name) {
                    self.notes.add(Level::Breaking, "property.added", &here, "propiedad nueva y obligatoria", "new required property");
                } else {
                    self.notes.add(Level::Safe, "property.added", &here, "propiedad nueva", "new property");
                }
            }
        }
        if let (Some(was), Some(now)) = (old.get("items"), new.get("items")) {
            self.schema(side, &format!("{at}[]"), was, now, depth + 1);
        }
        if let (Some(was), Some(now)) = (old.get("additionalProperties").filter(|v| v.is_object()), new.get("additionalProperties").filter(|v| v.is_object())) {
            self.schema(side, &format!("{at}.*"), was, now, depth + 1);
        }
        for key in ["allOf", "oneOf", "anyOf"] {
            let (Some(was), Some(now)) = (old.get(key).and_then(Value::as_array), new.get(key).and_then(Value::as_array)) else { continue };
            if was.len() == now.len() {
                for (a, b) in was.iter().zip(now) {
                    self.schema(side, at, a, b, depth + 1);
                }
            } else {
                self.notes.add(Level::Info, "schema.composition", at, format!("{key} pasó de {} a {} alternativas", was.len(), now.len()), format!("{key} went from {} to {} alternatives", was.len(), now.len()));
            }
        }
    }

    /// A parameter's schema: its `schema` (3.x), or the parameter itself (Swagger 2).
    fn param_schema(param: &'a Value) -> &'a Value {
        param.get("schema").unwrap_or(param)
    }

    fn operation(&mut self, old: &Operation<'a>, new: &Operation<'a>) {
        let w = self.notes.words;
        let at = new.label.clone();
        let deprecated = |op: &Value| op.get("deprecated").and_then(Value::as_bool).unwrap_or(false);
        if !deprecated(old.op) && deprecated(new.op) {
            self.notes.add(Level::Info, "operation.deprecated", &at, "marcada como obsoleta", "marked as deprecated");
        }

        // ---- Parameters
        let (was, now) = (parameters(self.old, old), parameters(self.new, new));
        for ((place, name), old_param) in &was {
            let here = format!("{at} · {} {name}", w.say("parámetro", "parameter"));
            match now.get(&(place.clone(), name.clone())) {
                None => self.notes.add(Level::Info, "parameter.removed", &here, format!("ya no se acepta en {place}"), format!("no longer accepted in {place}")),
                Some(new_param) => {
                    match (required(old_param), required(new_param)) {
                        (false, true) => self.notes.add(Level::Breaking, "parameter.required", &here, "ahora es obligatorio", "is now required"),
                        (true, false) => self.notes.add(Level::Safe, "parameter.optional", &here, "dejó de ser obligatorio", "is no longer required"),
                        _ => {}
                    }
                    self.schema(Side::Request, &here, Self::param_schema(old_param), Self::param_schema(new_param), 0);
                }
            }
        }
        for ((place, name), new_param) in now.iter().filter(|(key, _)| !was.contains_key(*key)) {
            let here = format!("{at} · {} {name}", w.say("parámetro", "parameter"));
            if required(new_param) {
                self.notes.add(Level::Breaking, "parameter.added", &here, format!("parámetro nuevo y obligatorio en {place}"), format!("new required parameter in {place}"));
            } else {
                self.notes.add(Level::Safe, "parameter.added", &here, format!("parámetro nuevo en {place}"), format!("new parameter in {place}"));
            }
        }

        // ---- Request body
        let body_at = format!("{at} · {}", w.say("cuerpo", "body"));
        match (request_body(self.old, old), request_body(self.new, new)) {
            (None, Some(now)) if now.required => self.notes.add(Level::Breaking, "body.required", &body_at, "ahora exige un cuerpo", "now requires a body"),
            (None, Some(_)) => self.notes.add(Level::Safe, "body.added", &body_at, "acepta un cuerpo opcional", "accepts an optional body"),
            (Some(_), None) => self.notes.add(Level::Info, "body.removed", &body_at, "ya no recibe cuerpo", "no longer takes a body"),
            (Some(was), Some(now)) => {
                if !was.required && now.required {
                    self.notes.add(Level::Breaking, "body.required", &body_at, "el cuerpo ahora es obligatorio", "the body is now required");
                }
                self.media(Side::Request, &body_at, &was.content, &now.content);
            }
            (None, None) => {}
        }

        // ---- Responses
        let responses = |doc: Doc<'a>, op: &'a Value| -> BTreeMap<String, &'a Value> {
            op.get("responses").and_then(Value::as_object).map(|map| map.iter().map(|(code, response)| (code.clone(), doc.resolve(response))).collect()).unwrap_or_default()
        };
        let (was, now) = (responses(self.old, old.op), responses(self.new, new.op));
        for (code, old_response) in &was {
            let here = format!("{at} · {} {code}", w.say("respuesta", "response"));
            match now.get(code) {
                None if code.starts_with('2') => self.notes.add(Level::Breaking, "response.removed", &here, "ya no responde con este código", "no longer answers with this code"),
                None => self.notes.add(Level::Info, "response.removed", &here, "ya no documenta este código", "this code is no longer documented"),
                Some(new_response) => self.media(Side::Response, &here, &content(old_response), &content(new_response)),
            }
        }
        for code in now.keys().filter(|code| !was.contains_key(*code)) {
            let here = format!("{at} · {} {code}", w.say("respuesta", "response"));
            self.notes.add(Level::Info, "response.added", &here, "puede responder con un código nuevo", "can answer with a new code");
        }
    }

    fn media(&mut self, side: Side, at: &str, was: &BTreeMap<String, Option<&'a Value>>, now: &BTreeMap<String, Option<&'a Value>>) {
        for (kind, old_schema) in was {
            match now.get(kind) {
                None => self.notes.add(Level::Breaking, "content.removed", at, format!("ya no usa {kind}"), format!("no longer uses {kind}")),
                Some(new_schema) => {
                    if let (Some(old_schema), Some(new_schema)) = (old_schema, new_schema) {
                        self.seen.clear();
                        self.schema(side, &format!("{at} · "), old_schema, new_schema, 0);
                    }
                }
            }
        }
        for kind in now.keys().filter(|kind| !was.contains_key(*kind)) {
            self.notes.add(Level::Safe, "content.added", at, format!("también usa {kind}"), format!("also uses {kind}"));
        }
    }
}

pub fn diff(old: &str, new: &str, words: Words) -> Result<Vec<Change>, String> {
    let old = parse(old, words.say("versión anterior", "earlier version").as_str())?;
    let new = parse(new, words.say("versión nueva", "new version").as_str())?;
    let (a, b) = (Doc { root: &old }, Doc { root: &new });
    let mut notes = Notes::new(words);

    let version = |doc: &Value| doc.pointer("/info/version").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).unwrap_or_default();
    if version(&old) != version(&new) {
        notes.add(Level::Info, "info.version", "", format!("versión del contrato: {} → {}", version(&old), version(&new)), format!("contract version: {} → {}", version(&old), version(&new)));
    }

    let (was, now) = (operations(a), operations(b));
    for (key, operation) in &was {
        if !now.contains_key(key) {
            notes.add(Level::Breaking, "operation.removed", &operation.label, "la operación se eliminó", "the operation was removed");
        }
    }
    for (key, operation) in &now {
        if !was.contains_key(key) {
            notes.add(Level::Safe, "operation.added", &operation.label, "operación nueva", "new operation");
        }
    }
    let mut walk = Walk { old: a, new: b, notes: &mut notes, seen: HashSet::new() };
    for (key, new_operation) in &now {
        if let Some(old_operation) = was.get(key) {
            walk.seen.clear();
            walk.operation(old_operation, new_operation);
        }
    }
    Ok(notes.done())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r##"
openapi: 3.0.3
info: { title: Orders, version: "1.0.0" }
paths:
  /orders:
    get:
      parameters:
        - { name: status, in: query, schema: { type: string, enum: [open, paid, cancelled] } }
        - { name: limit, in: query, schema: { type: integer } }
      responses:
        "200":
          content:
            application/json:
              schema: { type: array, items: { $ref: "#/components/schemas/Order" } }
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/NewOrder" }
      responses:
        "201": { content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
        "400": { description: Bad request }
  /orders/{id}:
    get:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses:
        "200": { content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } }
    delete:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "204": { description: Gone } }
components:
  schemas:
    Order:
      type: object
      required: [id, total, status]
      properties:
        id: { type: string }
        total: { type: number }
        status: { type: string, enum: [open, paid] }
        note: { type: string }
        lines: { type: array, items: { $ref: "#/components/schemas/Line" } }
    Line:
      type: object
      properties: { sku: { type: string }, qty: { type: integer }, parent: { $ref: "#/components/schemas/Order" } }
    NewOrder:
      type: object
      required: [customer]
      properties: { customer: { type: string }, coupon: { type: string } }
"##;

    fn changed(new: &str) -> Vec<Change> {
        diff(BASE, new, Words::EN).unwrap()
    }

    fn find<'a>(changes: &'a [Change], rule: &str, at: &str) -> &'a Change {
        changes.iter().find(|c| c.rule == rule && c.at.contains(at)).unwrap_or_else(|| panic!("no {rule} at «{at}» in {:#?}", changes.iter().map(|c| format!("{:?} {} @ {}", c.level, c.rule, c.at)).collect::<Vec<_>>()))
    }

    #[test]
    fn the_same_contract_twice_says_nothing_even_when_it_refers_to_itself() {
        // `Order → Line → Order` is a cycle the walk has to end on.
        assert_eq!(changed(BASE), vec![]);
        // And so does the same contract as JSON with a renamed path parameter.
        let renamed = BASE.replace("/orders/{id}", "/orders/{orderId}").replace("name: id, in: path", "name: orderId, in: path");
        let changes = changed(&renamed);
        assert!(!changes.iter().any(|c| c.rule.starts_with("operation.")), "{changes:#?}");
    }

    #[test]
    fn what_a_client_receives_breaks_when_it_shrinks_or_grows_an_enum() {
        let new = BASE
            .replace("        note: { type: string }\n", "")
            .replace("required: [id, total, status]", "required: [id, status]")
            .replace("status: { type: string, enum: [open, paid] }", "status: { type: string, enum: [open, paid, refunded] }")
            .replace("total: { type: number }", "total: { type: string }")
            .replace("sku: { type: string }", "sku: { type: string, nullable: true }");
        let changes = changed(&new);
        assert_eq!(find(&changes, "property.removed", "response 200 · note").level, Level::Breaking);
        assert_eq!(find(&changes, "property.optional", "total").level, Level::Breaking);
        assert_eq!(find(&changes, "enum.added", "response 200 · status").level, Level::Breaking);
        assert_eq!(find(&changes, "schema.type", "total").message, "type changed: number → string");
        assert_eq!(find(&changes, "schema.nullable", "lines[].sku").level, Level::Breaking);
        // The list of orders carries the same schema, so it is said there too.
        assert_eq!(find(&changes, "property.removed", "GET /orders · response 200 · [].note").level, Level::Breaking);
    }

    #[test]
    fn what_a_client_sends_breaks_when_more_is_asked_or_less_is_accepted() {
        let new = BASE
            .replace("required: [customer]", "required: [customer, coupon]")
            .replace("properties: { customer: { type: string }, coupon: { type: string } }", "properties: { customer: { type: string }, coupon: { type: string }, channel: { type: string } }")
            .replace("enum: [open, paid, cancelled]", "enum: [open, paid]")
            .replace("{ name: limit, in: query, schema: { type: integer } }", "{ name: limit, in: query, required: true, schema: { type: number } }\n        - { name: page, in: query, schema: { type: integer } }\n        - { name: tenant, in: header, required: true, schema: { type: string } }");
        let changes = changed(&new);
        assert_eq!(find(&changes, "property.required", "POST /orders · body · coupon").level, Level::Breaking);
        assert_eq!(find(&changes, "property.added", "channel").level, Level::Safe);
        assert_eq!(find(&changes, "enum.removed", "parameter status").level, Level::Breaking);
        assert_eq!(find(&changes, "parameter.required", "parameter limit").level, Level::Breaking);
        // Accepting a number where an integer was is wider, not a break.
        assert_eq!(find(&changes, "schema.type", "parameter limit").level, Level::Safe);
        assert_eq!(find(&changes, "parameter.added", "parameter page").level, Level::Safe);
        assert_eq!(find(&changes, "parameter.added", "parameter tenant").level, Level::Breaking);
    }

    #[test]
    fn operations_and_answers_that_come_and_go() {
        let new = BASE
            .replace("    delete:\n      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]\n      responses: { \"204\": { description: Gone } }\n", "    patch:\n      responses: { \"200\": { description: ok } }\n")
            .replace("        \"201\": { content: { application/json: { schema: { $ref: \"#/components/schemas/Order\" } } } }\n", "        \"200\": { content: { application/xml: { schema: { $ref: \"#/components/schemas/Order\" } } } }\n")
            .replace("version: \"1.0.0\"", "version: \"2.0.0\"");
        let changes = changed(&new);
        assert_eq!(find(&changes, "operation.removed", "DELETE /orders/{id}").level, Level::Breaking);
        assert_eq!(find(&changes, "operation.added", "PATCH /orders/{id}").level, Level::Safe);
        assert_eq!(find(&changes, "response.removed", "POST /orders · response 201").level, Level::Breaking);
        assert_eq!(find(&changes, "response.added", "POST /orders · response 200").level, Level::Info);
        assert_eq!(find(&changes, "info.version", "").message, "contract version: 1.0.0 → 2.0.0");
        // Worst first.
        assert!(changes.windows(2).all(|pair| pair[0].level <= pair[1].level));
    }

    #[test]
    fn swagger_2_is_read_the_same_way() {
        let old = r##"{"swagger":"2.0","info":{"version":"1"},"paths":{"/pets":{"post":{"parameters":[{"in":"body","name":"pet","required":true,"schema":{"$ref":"#/definitions/Pet"}},{"in":"query","name":"dry","type":"boolean"}],"responses":{"200":{"schema":{"$ref":"#/definitions/Pet"}}}}}},"definitions":{"Pet":{"type":"object","required":["name"],"properties":{"name":{"type":"string"},"tag":{"type":"string"}}}}}"##;
        let new = old.replace(r#""required":["name"]"#, r#""required":["name","tag"]"#).replace(r#""name":"dry","type":"boolean""#, r#""name":"dry","type":"string""#);
        let changes = diff(old, &new, Words::ES).unwrap();
        assert_eq!(find(&changes, "property.required", "cuerpo · tag").message, "ahora es obligatoria");
        // The same schema is the answer, where being always present is safe.
        assert_eq!(find(&changes, "property.required", "respuesta 200 · tag").level, Level::Safe);
        assert_eq!(find(&changes, "schema.type", "parámetro dry").level, Level::Breaking);
    }

    #[test]
    fn a_file_that_is_not_a_contract_is_refused_with_which_side_it_was() {
        let error = diff("{ not json", BASE, Words::EN).unwrap_err();
        assert!(error.starts_with("earlier version"), "{error}");
    }
}
