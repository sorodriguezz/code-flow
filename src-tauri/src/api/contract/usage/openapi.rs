//! Requests against an OpenAPI 3.x or Swagger 2.0 contract.
//!
//! **Which operation a request is.** By its method and its path, piece by piece: a piece of the
//! contract's path is fixed text, a parameter (`{id}`) or both (`report.{format}`); a piece of the
//! request's is a value or a variable nobody resolved (`{{orderId}}`, `:id`), which stands for a
//! parameter. Fixed text weighs more than a parameter, so `/orders/export` is that operation and
//! not `/orders/{id}`. The contract's path is looked for after each base path it declares
//! (`servers`, `basePath`); a request that carries a prefix the contract does not write — a
//! gateway's `/api` — is matched from the end, and only under the prefix most of the collection
//! shares, so `/api/customers/7/orders` is not taken for `/orders`.
//!
//! **Whether it satisfies it.** Required parameters and headers are sent; values have the type and
//! are in the enum the contract gives; the body is there when it must be, of a content type the
//! operation takes, and — when it is JSON or a form — has the required properties, the right
//! types, and nothing the schema forbids (`additionalProperties: false`). What is left alone:
//! cookies (the jar is not in hand), `security` (auth is applied by the client), and the limits a
//! schema can also write (`minimum`, `pattern`, `format`).

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::super::openapi::{self as spec, Doc, Operation};
use super::super::Words;
use super::{loose_json, open, shown, Problem, Sent, Usage, Verdict};

/// A piece of a path as the contract writes it.
#[derive(Debug, Clone, PartialEq)]
enum Piece {
    Fixed(String),
    /// `{id}`.
    Param(String),
    /// `report.{format}`, `{line}.{format}`: fixed text and parameters in one piece.
    Mixed(Vec<Bit>),
}

#[derive(Debug, Clone, PartialEq)]
enum Bit {
    Text(String),
    Param(String),
}

/// `{line}.{format}` in its bits.
fn bits(piece: &str) -> Vec<Bit> {
    let mut out = Vec::new();
    let mut rest = piece;
    while let Some(start) = rest.find('{') {
        let Some(end) = rest[start..].find('}').map(|end| start + end) else { break };
        if start > 0 {
            out.push(Bit::Text(rest[..start].to_string()));
        }
        out.push(Bit::Param(rest[start + 1..end].to_string()));
        rest = &rest[end + 1..];
    }
    if !rest.is_empty() {
        out.push(Bit::Text(rest.to_string()));
    }
    out
}

/// What each parameter of a mixed piece takes from `text`: a parameter runs to the fixed text
/// that follows it, and the last one to the end.
fn mixed(bits: &[Bit], text: &str) -> Option<Taken> {
    let mut rest = text;
    let mut taken = Vec::new();
    for (index, bit) in bits.iter().enumerate() {
        match bit {
            Bit::Text(fixed) => rest = rest.strip_prefix(fixed.as_str())?,
            Bit::Param(name) => {
                let end = match bits.get(index + 1) {
                    Some(Bit::Text(next)) if index + 2 == bits.len() => rest.len().checked_sub(next.len()).filter(|_| rest.ends_with(next.as_str()))?,
                    Some(Bit::Text(next)) => rest.find(next.as_str())?,
                    _ => rest.len(),
                };
                if end == 0 {
                    return None;
                }
                taken.push((name.clone(), Some(rest[..end].to_string())));
                rest = &rest[end..];
            }
        }
    }
    rest.is_empty().then_some(taken)
}

/// A piece of a path as a request has it.
#[derive(Debug, Clone, PartialEq)]
struct Part {
    text: String,
    /// A variable nobody resolved: its value is only known when the request is sent.
    open: bool,
}

fn pieces(template: &str) -> Vec<Piece> {
    template
        .split('/')
        .filter(|piece| !piece.is_empty())
        .map(|piece| {
            let mut bits = bits(piece);
            match (bits.len(), bits.pop()) {
                (1, Some(Bit::Param(name))) => Piece::Param(name),
                (1, _) | (0, _) => Piece::Fixed(piece.to_string()),
                (_, Some(last)) => {
                    bits.push(last);
                    Piece::Mixed(bits)
                }
                (_, None) => Piece::Fixed(piece.to_string()),
            }
        })
        .collect()
}

fn decode(text: &str) -> String {
    percent_encoding::percent_decode_str(text).decode_utf8_lossy().into_owned()
}

/// The path of an address after its origin. `{{base}}/orders` has a variable for an origin.
fn path_of(address: &str) -> &str {
    if let Some(at) = address.find("://") {
        let rest = &address[at + 3..];
        return rest.find('/').map(|slash| &rest[slash..]).unwrap_or("");
    }
    if address.starts_with("{{") {
        let rest = address.find("}}").map(|end| &address[end + 2..]).unwrap_or("");
        return rest.find('/').map(|slash| &rest[slash..]).unwrap_or("");
    }
    address
}

/// The path of a request in parts, and its query.
fn target(url: &str) -> (Vec<Part>, Vec<(String, String)>) {
    let url = url.trim();
    let url = url.split_once('#').map_or(url, |(before, _)| before);
    let (address, query) = url.split_once('?').unwrap_or((url, ""));
    let parts = path_of(address)
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let text = decode(part);
            // `:id` is a path variable the client was given no value for; `{id}` is the contract's
            // own way of writing one, typed into the address as it was.
            let named = text.strip_prefix(':').is_some_and(|name| !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') && !name.starts_with(|c: char| c.is_ascii_digit()));
            let open = open(&text) || named || (text.starts_with('{') && text.ends_with('}'));
            Part { text, open }
        })
        .collect();
    let query = url::form_urlencoded::parse(query.as_bytes()).map(|(name, value)| (name.into_owned(), value.into_owned())).collect();
    (parts, query)
}

/// What a path's parameters took from a request: `None` where the request has a variable.
type Taken = Vec<(String, Option<String>)>;

/// The contract's pieces against as many of the request's parts. `lenient` lets a variable of
/// the request stand for fixed text too: `/{{version}}/orders` against `/v1/orders`.
fn fit(pieces: &[Piece], parts: &[Part], lenient: bool) -> Option<(usize, Taken)> {
    if pieces.len() != parts.len() {
        return None;
    }
    let (mut score, mut taken) = (0, Vec::new());
    for (piece, part) in pieces.iter().zip(parts) {
        match piece {
            Piece::Fixed(_) if part.open => {
                if !lenient {
                    return None;
                }
            }
            Piece::Fixed(text) => {
                if *text != part.text {
                    return None;
                }
                score += 3;
            }
            Piece::Param(name) => {
                score += 1;
                taken.push((name.clone(), (!part.open).then(|| part.text.clone())));
            }
            Piece::Mixed(bits) => {
                if part.open {
                    score += 1;
                } else {
                    taken.extend(mixed(bits, &part.text)?);
                    score += 2;
                }
            }
        }
    }
    Some((score, taken))
}

/// A path of the contract that a request's path is.
struct Hit<'a> {
    key: &'a str,
    score: usize,
    taken: Taken,
    /// What the request carries before the contract's path, when no declared base explains it.
    prefix: Option<String>,
}

struct Paths {
    /// By their key (`/orders/{}`): the path as written and its pieces.
    known: BTreeMap<String, (String, Vec<Piece>)>,
    /// The base paths the contract declares, the empty one first.
    bases: Vec<Vec<String>>,
}

impl Paths {
    fn of(root: &Value, operations: &BTreeMap<(String, &'static str), Operation<'_>>) -> Paths {
        let mut known = BTreeMap::new();
        for ((key, _), operation) in operations {
            let template = operation.label.split_once(' ').map_or("", |(_, path)| path);
            known.entry(key.clone()).or_insert_with(|| (template.to_string(), pieces(template)));
        }
        let mut bases: Vec<Vec<String>> = vec![Vec::new()];
        let mut add = |path: &str| {
            let base: Vec<String> = path.split('/').filter(|piece| !piece.is_empty()).map(str::to_string).collect();
            if !bases.contains(&base) {
                bases.push(base);
            }
        };
        if let Some(base) = root.get("basePath").and_then(Value::as_str) {
            add(base);
        }
        for server in root.get("servers").and_then(Value::as_array).into_iter().flatten() {
            if let Some(url) = server.get("url").and_then(Value::as_str) {
                add(path_of(url));
            }
        }
        Paths { known, bases }
    }

    /// Every path of the contract `parts` could be: under a declared base, or — for a path with
    /// some fixed text in it — at the end of a longer address.
    fn hits(&self, parts: &[Part], lenient: bool) -> Vec<Hit<'_>> {
        let mut out = Vec::new();
        for (key, (_, pieces)) in &self.known {
            let under_base = self.bases.iter().find_map(|base| {
                let rest = parts.get(base.len()..)?;
                // A server's address can hold a variable of its own (`/{version}`).
                let same = base.iter().zip(parts).all(|(piece, part)| part.open || piece.starts_with('{') || *piece == part.text);
                if same { fit(pieces, rest, lenient) } else { None }
            });
            if let Some((score, taken)) = under_base {
                out.push(Hit { key, score, taken, prefix: None });
            } else if parts.len() > pieces.len() && pieces.iter().any(|piece| matches!(piece, Piece::Fixed(_))) {
                let split = parts.len() - pieces.len();
                if let Some((score, taken)) = fit(pieces, &parts[split..], lenient) {
                    let prefix = parts[..split].iter().map(|part| part.text.as_str()).collect::<Vec<_>>().join("/");
                    out.push(Hit { key, score, taken, prefix: Some(prefix) });
                }
            }
        }
        out
    }
}

/// `GET /orders/{id}` as two versions of a contract both say it: `GET /orders/{}`.
pub(super) fn operation_key(label: &str) -> String {
    match label.split_once(' ') {
        Some((method, path)) => format!("{method} {}", spec::path_key(path)),
        None => label.to_string(),
    }
}

/// How many items of one array are read.
const MAX_ITEMS: usize = 50;

struct Checker<'a> {
    doc: Doc<'a>,
    words: Words,
    problems: Vec<Problem>,
}

/// A property's place under `at`, as a comparison writes it.
fn under(at: &str, name: &str) -> String {
    if at.ends_with(' ') || at.is_empty() {
        format!("{at}{name}")
    } else {
        format!("{at}.{name}")
    }
}

impl<'a> Checker<'a> {
    fn say(&mut self, rule: &'static str, at: &str, es: impl Into<String>, en: impl Into<String>) {
        self.problems.push(Problem { rule, at: super::place(at).to_string(), message: self.words.say(es, en) });
    }

    /// A value that travels as text — a parameter, a header, a form's field — against its schema.
    fn text(&mut self, at: &str, schema: &'a Value, value: &str) {
        let schema = self.doc.resolve(schema);
        if open(value) {
            return;
        }
        let (kinds, _) = spec::types(schema);
        if kinds.contains("array") {
            if let Some(items) = schema.get("items") {
                for item in value.split(',') {
                    self.text(at, items, item.trim());
                }
            }
            return;
        }
        let fits = |kind: &str| match kind {
            "integer" => value.trim().parse::<i64>().is_ok(),
            "number" => value.trim().parse::<f64>().is_ok(),
            "boolean" => matches!(value.trim(), "true" | "false"),
            _ => true,
        };
        if !kinds.is_empty() && !kinds.iter().any(|kind| fits(kind)) {
            // Not the value itself: a type that does not fit is where a key pasted into the wrong
            // field shows up, and what is said here is kept and read later.
            self.say("schema.type", at, format!("se esperaba {} y lo que se envía no lo es", spec::names(&kinds)), format!("{} was expected and what is sent is not", spec::names(&kinds)));
            return;
        }
        if let Some(allowed) = spec::enum_of(schema) {
            if !allowed.contains(value) {
                self.say("enum.value", at, format!("«{}» no está entre los valores aceptados: {}", shown(value), spec::names(&allowed)), format!("«{}» is not one of the accepted values: {}", shown(value), spec::names(&allowed)));
            }
        }
    }

    /// A JSON value against its schema. `extras` is whether a property the schema does not name
    /// can be told as unknown here: not inside an `allOf`, where another part may name it.
    fn value(&mut self, at: &str, schema: &'a Value, value: &Value, depth: usize, extras: bool) {
        let schema = self.doc.resolve(schema);
        if depth > spec::DEPTH || value.as_str().is_some_and(open) {
            return;
        }
        for part in schema.get("allOf").and_then(Value::as_array).into_iter().flatten() {
            self.value(at, part, value, depth + 1, false);
        }
        for key in ["oneOf", "anyOf"] {
            let Some(choices) = schema.get(key).and_then(Value::as_array).filter(|choices| !choices.is_empty()) else { continue };
            let fits = choices.iter().any(|choice| {
                let mut probe = Checker { doc: self.doc, words: self.words, problems: Vec::new() };
                probe.value(at, choice, value, depth + 1, extras);
                probe.problems.is_empty()
            });
            if !fits {
                self.say("schema.alternatives", at, format!("no coincide con ninguna de las {} alternativas de {key}", choices.len()), format!("matches none of the {} alternatives of {key}", choices.len()));
            }
        }

        let (kinds, nullable) = spec::types(schema);
        if value.is_null() {
            if !nullable && !kinds.is_empty() {
                self.say("schema.nullable", at, "no acepta null", "does not accept null");
            }
            return;
        }
        let kind = match value {
            Value::Bool(_) => "boolean",
            Value::Number(number) if number.is_i64() || number.is_u64() || number.as_f64().is_some_and(|n| n.fract() == 0.0) => "integer",
            Value::Number(_) => "number",
            Value::String(_) => "string",
            Value::Array(_) => "array",
            _ => "object",
        };
        if !kinds.is_empty() && !kinds.contains(kind) && !(kind == "integer" && kinds.contains("number")) {
            self.say("schema.type", at, format!("se esperaba {} y se envía {kind}", spec::names(&kinds)), format!("{} was expected and {kind} is sent", spec::names(&kinds)));
            return;
        }
        if let Some(allowed) = schema.get("enum").and_then(Value::as_array) {
            if !allowed.contains(value) {
                let sent = value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string());
                let accepted = spec::enum_of(schema).map(|set| spec::names(&set)).unwrap_or_default();
                self.say("enum.value", at, format!("«{}» no está entre los valores aceptados: {accepted}", shown(&sent)), format!("«{}» is not one of the accepted values: {accepted}", shown(&sent)));
            }
        }

        match value {
            Value::Object(sent) => {
                let named = schema.get("properties").and_then(Value::as_object);
                for name in schema.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                    // What only the server writes is not the request's to send.
                    let read_only = named.and_then(|named| named.get(name)).is_some_and(|property| self.doc.resolve(property).get("readOnly").and_then(Value::as_bool).unwrap_or(false));
                    if !sent.contains_key(name) && !read_only {
                        self.say("property.missing", &under(at, name), "falta: el contrato la exige", "missing: the contract requires it");
                    }
                }
                for (name, inner) in sent {
                    match (named.and_then(|named| named.get(name)), schema.get("additionalProperties")) {
                        (Some(property), _) => self.value(&under(at, name), property, inner, depth + 1, true),
                        (None, Some(Value::Bool(false))) if extras => self.say("property.unknown", &under(at, name), "el contrato no la conoce y no admite propiedades de más", "the contract does not know it and takes no extra properties"),
                        (None, Some(rest)) if rest.is_object() => self.value(&under(at, name), rest, inner, depth + 1, true),
                        _ => {}
                    }
                }
            }
            Value::Array(sent) => {
                if let Some(items) = schema.get("items") {
                    for inner in sent.iter().take(MAX_ITEMS) {
                        self.value(&format!("{at}[]"), items, inner, depth + 1, true);
                    }
                }
            }
            _ => {}
        }
    }

    /// The fields of a form against the schema of its body.
    fn form(&mut self, at: &str, schema: &'a Value, fields: &[(String, String)]) {
        let schema = self.doc.resolve(schema);
        let named = schema.get("properties").and_then(Value::as_object);
        for name in schema.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            if !fields.iter().any(|(field, _)| field == name) {
                self.say("property.missing", &under(at, name), "falta: el contrato la exige", "missing: the contract requires it");
            }
        }
        for (name, value) in fields {
            match named.and_then(|named| named.get(name)) {
                Some(property) => self.text(&under(at, name), property, value),
                None if schema.get("additionalProperties") == Some(&Value::Bool(false)) => self.say("property.unknown", &under(at, name), "el contrato no la conoce y no admite propiedades de más", "the contract does not know it and takes no extra properties"),
                None => {}
            }
        }
    }

    fn parameters(&mut self, operation: &Operation<'a>, sent: &Sent, query: &[(String, String)], taken: &Taken) {
        let word = self.words.say("parámetro", "parameter");
        for ((place, name), param) in spec::parameters(self.doc, operation) {
            let here = format!("{} · {word} {name}", operation.label);
            let schema = param.get("schema").unwrap_or(param);
            let values: Vec<&str> = match place.as_str() {
                // `tags[]=a&tags[]=b` is how some clients repeat a parameter.
                "query" => query.iter().filter(|(key, _)| *key == name || key.strip_suffix("[]") == Some(name.as_str())).map(|(_, value)| value.as_str()).collect(),
                // The contract cannot ask for these three as parameters: it says them elsewhere.
                "header" if matches!(name.as_str(), "accept" | "content-type" | "authorization") => continue,
                "header" => sent.headers.iter().filter(|(key, _)| key.eq_ignore_ascii_case(&name)).map(|(_, value)| value.as_str()).collect(),
                "path" => taken.iter().filter(|(key, _)| *key == name).filter_map(|(_, value)| value.as_deref()).collect(),
                _ => continue,
            };
            if values.is_empty() {
                if spec::required(param) && place != "path" {
                    self.say("parameter.missing", &here, format!("falta: el contrato lo exige en {place}"), format!("missing: the contract requires it in {place}"));
                }
                continue;
            }
            // The value of a header may be a credential: whether it is there is all that is said.
            if place == "header" {
                continue;
            }
            for value in values {
                self.text(&here, schema, value);
            }
        }
        // Swagger 2 writes a form's fields as parameters.
        for source in [operation.item, operation.op] {
            for param in source.get("parameters").and_then(Value::as_array).into_iter().flatten() {
                let param = self.doc.resolve(param);
                let (Some("formData"), Some(name)) = (param.get("in").and_then(Value::as_str), param.get("name").and_then(Value::as_str)) else { continue };
                let here = format!("{} · {word} {name}", operation.label);
                match sent.body.fields.iter().find(|(field, _)| field == name) {
                    Some((_, value)) => self.text(&here, param, value),
                    None if spec::required(param) => self.say("parameter.missing", &here, "falta: el contrato lo exige en el formulario", "missing: the contract requires it in the form"),
                    None => {}
                }
            }
        }
    }

    fn body(&mut self, operation: &Operation<'a>, sent: &Sent) {
        let Some(body) = spec::request_body(self.doc, operation) else { return };
        let at = format!("{} · {}", operation.label, self.words.say("cuerpo", "body"));
        let empty = match sent.body.kind.as_str() {
            "text" => sent.body.text.trim().is_empty(),
            "urlencoded" | "formdata" => sent.body.fields.is_empty(),
            "file" => false,
            _ => true,
        };
        if empty {
            if body.required {
                self.say("body.missing", &at, "el contrato exige un cuerpo y la solicitud no envía ninguno", "the contract requires a body and the request sends none");
            }
            return;
        }
        let header = sent.headers.iter().find(|(name, _)| name.eq_ignore_ascii_case("content-type")).map(|(_, value)| value.as_str());
        let kind = match (header, sent.body.kind.as_str()) {
            (Some(header), _) => header,
            (None, "urlencoded") => "application/x-www-form-urlencoded",
            (None, "formdata") => "multipart/form-data",
            (None, _) => sent.body.content_type.as_str(),
        };
        let kind = kind.split(';').next().unwrap_or(kind).trim().to_ascii_lowercase();
        if body.content.is_empty() {
            return;
        }
        let accepted = |pattern: &String| pattern == "*" || pattern == "*/*" || *pattern == kind || pattern.strip_suffix("/*").is_some_and(|family| kind.starts_with(&format!("{family}/"))) || (pattern.contains("json") && kind.contains("json"));
        let Some((_, schema)) = body.content.iter().find(|(pattern, _)| **pattern == kind).or_else(|| body.content.iter().find(|(pattern, _)| accepted(pattern))) else {
            let expected = body.content.keys().cloned().collect::<Vec<_>>().join(", ");
            let said = if kind.is_empty() { "—".to_string() } else { kind };
            self.say("content.type", &at, format!("el contrato no acepta {said}; espera {expected}"), format!("the contract does not take {said}; it expects {expected}"));
            return;
        };
        let Some(schema) = schema else { return };
        let root = format!("{at} · ");
        match sent.body.kind.as_str() {
            "urlencoded" | "formdata" => self.form(&root, schema, &sent.body.fields),
            "text" if kind.contains("json") || kind.is_empty() => match loose_json(&sent.body.text) {
                Ok(value) => self.value(&root, schema, &value, 0, true),
                // With a variable in it, what it will be when sent is not known.
                Err(_) if open(&sent.body.text) => {}
                Err(error) => self.say("body.json", &at, format!("el cuerpo no es JSON válido: {error}"), format!("the body is not valid JSON: {error}")),
            },
            _ => {}
        }
    }
}

pub(super) fn usage(contract: &str, requests: &[Sent], words: Words) -> Result<Usage, String> {
    let root = spec::parse(contract, words.say("contrato", "contract").as_str())?;
    let doc = Doc { root: &root };
    let operations = spec::operations(doc);
    if operations.is_empty() {
        return Err(words.say("El contrato no describe ninguna operación.", "The contract describes no operation."));
    }
    let paths = Paths::of(&root, &operations);

    // First pass: what each request could be. A request under a prefix nobody declared waits for
    // the second, where the prefix most of them share is the one that is believed.
    let read: Vec<Option<(String, Vec<Part>, Vec<(String, String)>, Vec<Hit<'_>>)>> = requests
        .iter()
        .map(|sent| {
            if sent.error.is_some() || !matches!(sent.protocol.as_str(), "http" | "graphql" | "") {
                return None;
            }
            let (parts, query) = target(&sent.url);
            let method = sent.method.trim().to_ascii_lowercase();
            let mut hits = paths.hits(&parts, false);
            if hits.is_empty() {
                hits = paths.hits(&parts, true);
            }
            // The best first: the most fixed text, and among equals the one that has the method.
            hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| operations.contains_key(&(b.key.to_string(), method_of(&method))).cmp(&operations.contains_key(&(a.key.to_string(), method_of(&method))))));
            Some((method, parts, query, hits))
        })
        .collect();
    let mut prefixes: BTreeMap<&str, usize> = BTreeMap::new();
    for (_, _, _, hits) in read.iter().flatten() {
        if hits.iter().all(|hit| hit.prefix.is_some()) {
            if let Some(prefix) = hits.first().and_then(|hit| hit.prefix.as_deref()) {
                *prefixes.entry(prefix).or_default() += 1;
            }
        }
    }
    let shared = prefixes.iter().max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.len().cmp(&a.0.len()))).map(|(prefix, _)| prefix.to_string());

    let mut exercised: BTreeSet<(String, &'static str)> = BTreeSet::new();
    let mut verdicts = Vec::new();
    for (sent, read) in requests.iter().zip(read) {
        let Some((method, parts, query, hits)) = read else {
            let (rule, message) = match &sent.error {
                Some(error) => ("request.unresolved", error.clone()),
                None => ("request.protocol", words.say(format!("no es una solicitud HTTP ({})", sent.protocol), format!("not an HTTP request ({})", sent.protocol))),
            };
            verdicts.push(Verdict::skipped(sent, sent.method.to_uppercase(), rule, message));
            continue;
        };
        let path = format!("/{}", parts.iter().map(|part| part.text.as_str()).collect::<Vec<_>>().join("/"));
        let verdict = Verdict::new(sent, format!("{} {path}", method.to_uppercase()));
        let hit = hits.into_iter().find(|hit| hit.prefix.is_none() || hit.prefix == shared);
        let Some(hit) = hit else {
            verdicts.push(verdict.undescribed(false, "operation.unknown", words.say("el contrato no describe esta dirección", "the contract does not describe this address")));
            continue;
        };
        let template = paths.known.get(hit.key).map(|(template, _)| template.as_str()).unwrap_or(hit.key);
        let Some((key, operation)) = operations.get_key_value(&(hit.key.to_string(), method_of(&method))) else {
            let known = operations.keys().filter(|(path, _)| path == hit.key).map(|(_, method)| method.to_uppercase()).collect::<Vec<_>>().join(", ");
            verdicts.push(verdict.undescribed(true, "operation.method", words.say(format!("el contrato no describe {} en {template}; describe {known}", method.to_uppercase()), format!("the contract does not describe {} on {template}; it describes {known}", method.to_uppercase()))));
            continue;
        };
        exercised.insert(key.clone());
        let mut checker = Checker { doc, words, problems: Vec::new() };
        checker.parameters(operation, sent, &query, &hit.taken);
        checker.body(operation, sent);
        let mut verdict = verdict;
        verdict.operation = Some(operation.label.clone());
        verdict.touches.push(operation_key(&operation.label));
        verdict.problems = checker.problems;
        verdicts.push(verdict.settled());
    }

    let unused = operations.iter().filter(|(key, _)| !exercised.contains(*key)).map(|(_, operation)| operation.label.clone()).collect();
    Ok(Usage { operations: operations.len(), exercised: exercised.len(), unused, requests: verdicts })
}

/// A request's method as the contract's map of operations names it.
fn method_of(method: &str) -> &'static str {
    const METHODS: [&str; 8] = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
    METHODS.into_iter().find(|known| *known == method).unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::super::tests::{http, json, of, rules};
    use super::*;
    use crate::api::contract::usage::{SentBody, State};

    const ORDERS: &str = r##"
openapi: 3.0.3
info: { title: Orders, version: "1.0.0" }
servers:
  - url: https://shop.example.com/v1
paths:
  /orders:
    get:
      parameters:
        - { name: status, in: query, schema: { type: string, enum: [open, paid] } }
        - { name: limit, in: query, schema: { type: integer } }
        - { name: tags, in: query, schema: { type: array, items: { type: string, enum: [gift, bulk] } } }
        - { name: X-Tenant, in: header, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: "#/components/schemas/NewOrder" }
      responses: { "201": { description: ok } }
  /orders/export:
    get:
      responses: { "200": { description: ok } }
  /orders/{id}:
    parameters:
      - { name: id, in: path, required: true, schema: { type: integer } }
    get:
      responses: { "200": { description: ok } }
    delete:
      responses: { "204": { description: gone } }
  /orders/{id}/lines/{line}.{format}:
    get:
      parameters:
        - { name: format, in: path, required: true, schema: { type: string, enum: [json, csv] } }
      responses: { "200": { description: ok } }
  /customers/{customerId}/orders:
    get:
      responses: { "200": { description: ok } }
components:
  schemas:
    NewOrder:
      type: object
      additionalProperties: false
      required: [customer, lines]
      properties:
        id: { type: string, readOnly: true }
        customer: { type: string }
        channel: { type: string, enum: [web, store] }
        note: { type: string, nullable: true }
        lines:
          type: array
          items:
            type: object
            required: [sku, qty]
            properties: { sku: { type: string }, qty: { type: integer } }
"##;

    fn tenant(mut sent: Sent) -> Sent {
        sent.headers.push(("x-tenant".into(), "acme".into()));
        sent
    }

    fn checked(requests: Vec<Sent>) -> Usage {
        usage(ORDERS, &requests, Words::EN).unwrap()
    }

    #[test]
    fn a_path_is_matched_piece_by_piece_and_fixed_text_weighs_more() {
        let usage = checked(vec![
            http("by id", "GET", "https://shop.example.com/v1/orders/42"),
            http("export", "GET", "https://shop.example.com/v1/orders/export"),
            http("variable", "GET", "{{base}}/orders/{{orderId}}"),
            http("path variable", "DELETE", "http://localhost:8080/orders/:id"),
            http("trailing slash", "GET", "https://shop.example.com/v1/orders/42/?expand=lines#top"),
            http("mixed", "GET", "https://shop.example.com/v1/orders/42/lines/3.csv"),
            http("nested", "GET", "https://shop.example.com/v1/customers/7/orders"),
            http("encoded", "GET", "https://shop.example.com/v1/orders/4%32"),
        ]);
        let operation = |name: &str| of(&usage, name).operation.clone().unwrap_or_default();
        assert_eq!(operation("by id"), "GET /orders/{id}");
        assert_eq!(operation("export"), "GET /orders/export");
        assert_eq!(operation("variable"), "GET /orders/{id}");
        assert_eq!(operation("path variable"), "DELETE /orders/{id}");
        assert_eq!(operation("trailing slash"), "GET /orders/{id}");
        assert_eq!(operation("mixed"), "GET /orders/{id}/lines/{line}.{format}");
        assert_eq!(operation("nested"), "GET /customers/{customerId}/orders");
        assert_eq!(operation("encoded"), "GET /orders/{id}");
        assert!(usage.requests.iter().all(|verdict| verdict.state == State::Satisfied), "{:#?}", usage.requests);
        // What is shown of a request is its method and its path: no host, no query.
        assert_eq!(of(&usage, "trailing slash").sent, "GET /v1/orders/42");
        assert_eq!(of(&usage, "variable").sent, "GET /orders/{{orderId}}");
        assert_eq!((usage.operations, usage.exercised), (7, 5));
        assert_eq!(usage.unused, vec!["GET /orders".to_string(), "POST /orders".to_string()]);
    }

    #[test]
    fn what_the_contract_does_not_describe_is_told_apart_from_a_method_it_dropped() {
        let usage = checked(vec![http("invoices", "GET", "https://shop.example.com/v1/invoices"), http("replace", "PUT", "https://shop.example.com/v1/orders/42")]);
        let invoices = of(&usage, "invoices");
        assert_eq!((invoices.state, invoices.near, invoices.problems[0].rule), (State::Undescribed, false, "operation.unknown"));
        let replace = of(&usage, "replace");
        assert_eq!((replace.state, replace.near, replace.problems[0].rule), (State::Undescribed, true, "operation.method"));
        assert_eq!(replace.problems[0].message, "the contract does not describe PUT on /orders/{id}; it describes DELETE, GET");

        let mut socket = http("socket", "", "wss://shop.example.com/feed");
        socket.protocol = "websocket".into();
        let mut broken = http("broken", "GET", "");
        broken.error = Some("GraphQL variables are not valid JSON".into());
        let usage = checked(vec![socket, broken]);
        assert_eq!(usage.requests.iter().map(|verdict| (verdict.state, verdict.problems[0].rule)).collect::<Vec<_>>(), vec![(State::Skipped, "request.protocol"), (State::Skipped, "request.unresolved")]);
        assert_eq!(usage.exercised, 0);
    }

    #[test]
    fn a_prefix_nobody_declared_is_believed_when_the_collection_shares_it() {
        let usage = checked(vec![
            http("list", "GET", "http://localhost:8080/api/orders/export"),
            http("one", "GET", "http://localhost:8080/api/orders/42"),
            // `/orders` is at its end too, but under a prefix of its own: not that operation.
            http("refunds", "GET", "http://localhost:8080/api/refunds/7/orders"),
        ]);
        assert_eq!(of(&usage, "list").operation.as_deref(), Some("GET /orders/export"));
        assert_eq!(of(&usage, "one").operation.as_deref(), Some("GET /orders/{id}"));
        assert_eq!(of(&usage, "refunds").state, State::Undescribed);
        // A variable can stand for fixed text when nothing else explains the address.
        let usage = checked(vec![http("versioned", "GET", "{{base}}/{{version}}/orders/export"), http("named", "GET", "{{base}}/customers/7/{{what}}")]);
        assert_eq!(of(&usage, "versioned").operation.as_deref(), Some("GET /orders/export"));
        assert_eq!(of(&usage, "named").operation.as_deref(), Some("GET /customers/{customerId}/orders"));
    }

    #[test]
    fn parameters_and_headers_are_sent_with_the_type_and_the_values_asked() {
        let usage = checked(vec![
            tenant(http("fine", "GET", "https://shop.example.com/v1/orders?status=paid&limit=20&tags=gift,bulk")),
            http("no tenant", "GET", "https://shop.example.com/v1/orders"),
            tenant(http("wrong", "GET", "https://shop.example.com/v1/orders?status=shipped&limit=many&tags=gift&tags=fragile")),
            tenant(http("unknown yet", "GET", "https://shop.example.com/v1/orders?status={{status}}&limit={{limit}}")),
            http("not a number", "GET", "https://shop.example.com/v1/orders/abc"),
            http("format", "GET", "https://shop.example.com/v1/orders/42/lines/3.xml"),
        ]);
        assert_eq!(of(&usage, "fine").state, State::Satisfied);
        assert_eq!(rules(of(&usage, "no tenant")), vec![("parameter.missing", "GET /orders · parameter x-tenant")]);
        assert_eq!(rules(of(&usage, "wrong")), vec![("schema.type", "GET /orders · parameter limit"), ("enum.value", "GET /orders · parameter status"), ("enum.value", "GET /orders · parameter tags")]);
        assert_eq!(of(&usage, "wrong").problems[1].message, "«shipped» is not one of the accepted values: open | paid");
        // A variable nobody resolved is sent, and what it will hold is not judged.
        assert_eq!(of(&usage, "unknown yet").state, State::Satisfied);
        assert_eq!(rules(of(&usage, "not a number")), vec![("schema.type", "GET /orders/{id} · parameter id")]);
        assert_eq!(rules(of(&usage, "format")), vec![("enum.value", "GET /orders/{id}/lines/{line}.{format} · parameter format")]);
    }

    #[test]
    fn a_body_has_what_is_required_the_right_types_and_nothing_forbidden() {
        let post = |name: &str, body: &str| json(http(name, "POST", "https://shop.example.com/v1/orders"), body);
        let usage = checked(vec![
            post("fine", r#"{"customer": "acme", "note": null, "lines": [{"sku": "a-1", "qty": 2}]}"#),
            post("missing", r#"{"lines": [{"sku": "a-1"}, {"sku": "a-2"}]}"#),
            post("wrong", r#"{"customer": 7, "channel": "phone", "note": 3, "lines": [{"sku": "a-1", "qty": "two"}], "priority": 1}"#),
            post("variables", r#"{"customer": "{{customer}}", "channel": "{{channel}}", "lines": [{"sku": "a-1", "qty": {{qty}}}]}"#),
            post("not json", "customer=acme"),
            http("no body", "POST", "https://shop.example.com/v1/orders"),
            {
                let mut xml = http("xml", "POST", "https://shop.example.com/v1/orders");
                xml.headers.push(("Content-Type".into(), "application/xml; charset=utf-8".into()));
                xml.body = SentBody { kind: "text".into(), text: "<order/>".into(), content_type: "application/xml".into(), fields: Vec::new() };
                xml
            },
        ]);
        assert_eq!(of(&usage, "fine").state, State::Satisfied);
        // The read-only `id` is not the request's to send; the same line missing twice is said once.
        assert_eq!(rules(of(&usage, "missing")), vec![("property.missing", "POST /orders · body · customer"), ("property.missing", "POST /orders · body · lines[].qty")]);
        assert_eq!(
            rules(of(&usage, "wrong")),
            vec![
                ("enum.value", "POST /orders · body · channel"),
                ("schema.type", "POST /orders · body · customer"),
                ("schema.type", "POST /orders · body · lines[].qty"),
                ("schema.type", "POST /orders · body · note"),
                ("property.unknown", "POST /orders · body · priority"),
            ]
        );
        assert_eq!(of(&usage, "variables").state, State::Satisfied);
        assert_eq!(rules(of(&usage, "not json")), vec![("body.json", "POST /orders · body")]);
        assert_eq!(rules(of(&usage, "no body")), vec![("body.missing", "POST /orders · body")]);
        assert_eq!(of(&usage, "xml").problems[0].message, "the contract does not take application/xml; it expects application/json");
    }

    #[test]
    fn composed_schemas_and_forms_are_read_too() {
        let contract = r##"{"swagger":"2.0","basePath":"/api","paths":{
          "/customers":{"post":{"consumes":["application/json"],"parameters":[{"in":"body","name":"customer","required":true,"schema":{"$ref":"#/definitions/Customer"}}],"responses":{"201":{"description":"ok"}}}},
          "/customers/{id}/avatar":{"post":{"parameters":[{"in":"path","name":"id","required":true,"type":"string"},{"in":"formData","name":"kind","required":true,"type":"string","enum":["photo","logo"]},{"in":"formData","name":"size","type":"integer"}],"responses":{"200":{"description":"ok"}}}}},
          "definitions":{
            "Named":{"type":"object","required":["name"],"properties":{"name":{"type":"string"}}},
            "Customer":{"allOf":[{"$ref":"#/definitions/Named"},{"type":"object","properties":{"contact":{"oneOf":[{"type":"object","required":["email"],"properties":{"email":{"type":"string"}}},{"type":"object","required":["phone"],"properties":{"phone":{"type":"string"}}}]}}}]}}}"##;
        let form = |name: &str, fields: &[(&str, &str)]| {
            let mut sent = http(name, "POST", "http://localhost:3000/api/customers/7/avatar");
            sent.body = SentBody { kind: "formdata".into(), fields: fields.iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(), ..Default::default() };
            sent
        };
        let usage = usage(
            contract,
            &[
                json(http("fine", "POST", "http://localhost:3000/api/customers"), r#"{"name": "acme", "contact": {"email": "ana@example.com"}}"#),
                json(http("neither", "POST", "http://localhost:3000/api/customers"), r#"{"contact": {"fax": "1"}}"#),
                form("avatar", &[("kind", "photo"), ("size", "64")]),
                form("bad avatar", &[("size", "big")]),
            ],
            Words::ES,
        )
        .unwrap();
        assert_eq!(of(&usage, "fine").state, State::Satisfied);
        assert_eq!(rules(of(&usage, "neither")), vec![("schema.alternatives", "POST /customers · cuerpo · contact"), ("property.missing", "POST /customers · cuerpo · name")]);
        assert_eq!(of(&usage, "avatar").state, State::Satisfied);
        assert_eq!(rules(of(&usage, "bad avatar")), vec![("parameter.missing", "POST /customers/{id}/avatar · parámetro kind"), ("schema.type", "POST /customers/{id}/avatar · parámetro size")]);
        assert_eq!((usage.operations, usage.exercised), (2, 2));
    }

    #[test]
    fn a_contract_with_no_operations_or_that_does_not_parse_is_refused() {
        assert!(usage("openapi: 3.0.3\ninfo: { title: x }\n", &[], Words::EN).unwrap_err().contains("no operation"));
        assert!(usage("{ not json", &[], Words::EN).unwrap_err().starts_with("contract"));
    }
}
