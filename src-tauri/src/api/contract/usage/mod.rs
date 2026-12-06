//! A contract against what a collection of the API client actually sends.
//!
//! The comparison of two versions says what *could* break a client; this says what the requests
//! in hand do with the contract as it is: which of them it does not describe, which no longer
//! satisfy it (a required parameter that is not sent, a value outside an enum, a property it does
//! not know), and which of its operations no request exercises. Put together with a comparison,
//! it names the requests a breaking change reaches.
//!
//! The requests arrive already resolved by the client — variables substituted, auth applied, the
//! query string built — because that is the only place that knows how a request is built. What
//! the client could not resolve is still `{{name}}` here, and is read as «a value that is only
//! known when the request is sent»: it stands for a path parameter, and it is never judged by
//! type or enum.
//!
//! Three readers, one answer ([`Usage`]): OpenAPI and Swagger 2 match by method and path and
//! validate parameters, headers and the body; GraphQL walks the operation's selection against the
//! schema; Protobuf looks the service and the rpc up and reads the message's JSON against its
//! fields. Each says what a request *touches* in the words the comparison uses for where a change
//! is, which is how a change finds its requests.

mod graphql;
mod openapi;
mod proto;

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{Change, Format, Level, Words};
use crate::quality::model::{Finding, Severity, Status};

/// A request as the client would send it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Sent {
    pub id: String,
    pub name: String,
    /// `http`, `graphql`, `grpc`, `websocket`…
    pub protocol: String,
    pub method: String,
    /// Absolute, with its query string. A variable nobody defines is still `{{name}}`.
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: SentBody,
    pub graphql: Option<SentGraphql>,
    pub grpc: Option<SentGrpc>,
    /// Why the client could not build it, when it could not.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SentBody {
    /// `none`, `text`, `urlencoded`, `formdata`, `file`.
    pub kind: String,
    pub text: String,
    pub content_type: String,
    /// The fields of a form.
    pub fields: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SentGraphql {
    pub query: String,
    pub operation_name: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SentGrpc {
    /// `orders.v1.Orders`.
    pub service: String,
    pub method: String,
    /// The request message, as JSON.
    pub message: String,
}

/// What the contract makes of one request. Ordered worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// The contract describes it, and the request does not do what it asks.
    Unsatisfied,
    /// Nothing in the contract is this request.
    Undescribed,
    Satisfied,
    /// Not a request this kind of contract speaks about, or one the client could not build.
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    /// Stable across languages: `parameter.missing`, `enum.value`.
    pub rule: &'static str,
    /// Where, in the words a comparison uses: `POST /orders · body · customer`.
    pub at: String,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    pub id: String,
    pub name: String,
    /// What it sends, without its host or its values: `GET /orders/42`, `query Orders`.
    pub sent: String,
    /// The operation of the contract it is: `GET /orders/{id}`.
    pub operation: Option<String>,
    pub state: State,
    /// Undescribed, but something of it is in the contract — its path with other methods, its
    /// service without that rpc. That is a drift; an address the contract never heard of may just
    /// belong to another service.
    pub near: bool,
    pub problems: Vec<Problem>,
    /// What it uses of the contract, as a comparison names places.
    #[serde(skip)]
    pub touches: Vec<String>,
}

impl Verdict {
    fn new(sent: &Sent, shown: impl Into<String>) -> Verdict {
        Verdict { id: sent.id.clone(), name: sent.name.clone(), sent: shown.into(), operation: None, state: State::Satisfied, near: false, problems: Vec::new(), touches: Vec::new() }
    }

    fn skipped(sent: &Sent, shown: impl Into<String>, rule: &'static str, message: String) -> Verdict {
        let mut verdict = Verdict::new(sent, shown);
        verdict.state = State::Skipped;
        verdict.problems.push(Problem { rule, at: String::new(), message });
        verdict
    }

    fn undescribed(mut self, near: bool, rule: &'static str, message: String) -> Verdict {
        self.state = State::Undescribed;
        self.near = near;
        self.problems.push(Problem { rule, at: String::new(), message });
        self
    }

    /// Settles the state from what was found, and says each thing once: a list of fifty orders
    /// with the same missing property is one problem.
    fn settled(mut self) -> Verdict {
        let mut seen = BTreeSet::new();
        self.problems.retain(|problem| seen.insert((problem.rule, problem.at.clone(), problem.message.clone())));
        self.problems.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.rule.cmp(b.rule)));
        self.problems.truncate(MAX_PROBLEMS);
        if self.state == State::Satisfied && !self.problems.is_empty() {
            self.state = State::Unsatisfied;
        }
        self.touches.sort();
        self.touches.dedup();
        self
    }
}

/// How many problems one request reports.
const MAX_PROBLEMS: usize = 40;
/// How many requests one check reads.
pub const MAX_REQUESTS: usize = 2000;
/// How many operations nobody exercises are kept as findings.
const MAX_UNUSED_KEPT: usize = 60;

/// A collection read against a contract.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// How many operations the contract describes.
    pub operations: usize,
    /// How many of them at least one request is.
    pub exercised: usize,
    /// The ones no request is.
    pub unused: Vec<String>,
    /// One per request, in the collection's order.
    pub requests: Vec<Verdict>,
}

impl Usage {
    pub fn count(&self, state: State) -> usize {
        self.requests.iter().filter(|verdict| verdict.state == state).count()
    }
}

/// A value the client could not resolve: it is only known when the request is sent.
fn open(text: &str) -> bool {
    text.contains("{{")
}

/// JSON a request would send, read even where a variable stands unquoted (`{"qty": {{qty}}}`):
/// the variable becomes a string that [`open`] recognises, so its place is known and its value is
/// not judged.
fn loose_json(text: &str) -> Result<serde_json::Value, serde_json::Error> {
    if !open(text) {
        return serde_json::from_str(text);
    }
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len() + 16);
    let (mut i, mut quoted, mut escaped) = (0, false, false);
    while i < chars.len() {
        let ch = chars[i];
        if quoted {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                quoted = false;
            }
            i += 1;
        } else if ch == '{' && chars.get(i + 1) == Some(&'{') {
            let end = (i + 2..chars.len().saturating_sub(1)).find(|at| chars[*at] == '}' && chars[*at + 1] == '}');
            let Some(end) = end else {
                out.extend(&chars[i..]);
                break;
            };
            out.push('"');
            out.extend(chars[i..end + 2].iter().filter(|c| !matches!(c, '"' | '\\')));
            out.push('"');
            i = end + 2;
        } else {
            quoted = ch == '"';
            out.push(ch);
            i += 1;
        }
    }
    serde_json::from_str(&out)
}

/// A value as a message shows it: short, and with nothing that looks like a secret.
fn shown(value: &str) -> String {
    let (clean, _) = crate::secret_scan::redact(value);
    let mut short: String = clean.chars().take(40).collect();
    if clean.chars().count() > 40 {
        short.push('…');
    }
    short
}

/// The requests of a collection against a contract of `format`.
pub fn check(format: Format, contract: &str, requests: &[Sent], words: Words) -> Result<Usage, String> {
    let requests = &requests[..requests.len().min(MAX_REQUESTS)];
    match format {
        Format::OpenApi => openapi::usage(contract, requests, words),
        Format::GraphQl => graphql::usage(contract, requests, words),
        Format::Proto => proto::usage(contract, requests, words),
    }
}

/// A request a change reaches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reached {
    pub id: String,
    pub name: String,
    pub sent: String,
    /// It satisfied the old contract and does not satisfy the new one. Otherwise it only uses
    /// what changed: what comes back is different, and whatever reads it may not expect that.
    pub fails: bool,
}

/// The requests of a collection one breaking change reaches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Affected {
    /// The change's place, as the comparison says it.
    pub at: String,
    pub rule: &'static str,
    pub requests: Vec<Reached>,
}

/// The place of a change without what decorates its end (`POST /orders · body · `).
fn place(at: &str) -> &str {
    at.trim_end_matches([' ', '·'])
}

/// Whether a change at `at` is in what a request touches.
fn belongs(format: Format, at: &str, touch: &str) -> bool {
    match format {
        // A change is under its operation: `GET /orders/{id} · response 200 · note`.
        Format::OpenApi => openapi::operation_key(at.split(" · ").next().unwrap_or(at)) == touch,
        Format::GraphQl => at == touch,
        // `shop.v1.Order.note = 5` is under the message `shop.v1.Order`, and the rpc
        // `shop.v1.Orders.Get` under a service that went away.
        Format::Proto => at == touch || at.strip_prefix(touch).is_some_and(|rest| rest.starts_with(['.', ' '])) || touch.strip_prefix(at).is_some_and(|rest| rest.starts_with('.')),
    }
}

/// Whether a change is about what a client sends. Such a change breaks only the requests that do
/// not already do what is now asked — a parameter that became required reaches the ones that do
/// not send it — while a change in what comes back reaches every request of that operation.
fn asks_more(format: Format, change: &Change, words: Words) -> bool {
    match format {
        Format::OpenApi => !matches!(change.rule, "operation.removed" | "response.removed") && !change.at.contains(&format!(" · {} ", words.say("respuesta", "response"))),
        Format::GraphQl => change.rule.starts_with("argument."),
        Format::Proto => false,
    }
}

/// Which requests each breaking change of a comparison reaches. A contract that cannot be read on
/// either side reaches nobody: the comparison already said why.
pub fn affected(format: Format, old: &str, new: &str, changes: &[Change], requests: &[Sent], words: Words) -> Vec<Affected> {
    let (Ok(was), Ok(now)) = (check(format, old, requests, words), check(format, new, requests, words)) else { return Vec::new() };
    let mut out = Vec::new();
    for change in changes.iter().filter(|change| change.level == Level::Breaking) {
        let at = place(&change.at);
        if at.is_empty() {
            continue;
        }
        let narrow = asks_more(format, change, words);
        let mut reached = Vec::new();
        for (before, after) in was.requests.iter().zip(&now.requests) {
            let fresh: Vec<&Problem> = after.problems.iter().filter(|problem| !before.problems.contains(problem)).collect();
            let (reaches, fails) = if narrow {
                // Only the problems this change is the cause of: the request now lacks, or sends
                // wrong, exactly what the change is about.
                let caused = fresh.iter().any(|problem| problem.at == at || problem.at.strip_prefix(at).is_some_and(|rest| rest.starts_with(['.', '[', ' '])));
                (caused, caused)
            } else {
                let uses = before.touches.iter().chain(&after.touches).any(|touch| belongs(format, at, touch));
                let worse = before.state == State::Satisfied && matches!(after.state, State::Unsatisfied | State::Undescribed) || !fresh.is_empty() && after.state != State::Skipped;
                (uses, worse)
            };
            if !reaches {
                continue;
            }
            reached.push(Reached { id: after.id.clone(), name: after.name.clone(), sent: before.sent.clone(), fails });
        }
        if !reached.is_empty() {
            out.push(Affected { at: change.at.clone(), rule: change.rule, requests: reached });
        }
    }
    out
}

/// One line that tells a check: `openapi.yaml · «Orders» · 7 de 9 operaciones · 2 no cumplen`.
pub fn summary(path: &str, collection: &str, usage: &Usage, words: Words) -> String {
    let name = path.rsplit('/').next().unwrap_or(path);
    let mut parts: Vec<String> = [name.to_string(), if collection.is_empty() { String::new() } else { format!("«{collection}»") }].into_iter().filter(|part| !part.is_empty()).collect();
    parts.push(words.say(format!("{} de {} operaciones", usage.exercised, usage.operations), format!("{} of {} operations", usage.exercised, usage.operations)));
    let (failing, outside) = (usage.count(State::Unsatisfied), usage.count(State::Undescribed));
    if failing > 0 {
        parts.push(words.say(format!("{failing} no {}", if failing == 1 { "cumple" } else { "cumplen" }), format!("{failing} not satisfying it")));
    }
    if outside > 0 {
        parts.push(words.say(format!("{outside} fuera del contrato"), format!("{outside} outside the contract")));
    }
    if failing == 0 && outside == 0 {
        parts.push(words.say("todas cumplen", "all satisfy it"));
    }
    parts.join(" · ")
}

/// A check as «Estado del commit» keeps it: a request that does not satisfy the contract, or asks for an
/// operation its path or service does not have, stands in the way; an address the contract never
/// heard of is worth a look; an operation nobody exercises is on the record.
pub fn findings(path: &str, usage: &Usage, words: Words) -> Vec<Finding> {
    let mut out = Vec::new();
    for verdict in &usage.requests {
        let severity = match verdict.state {
            State::Unsatisfied => Severity::High,
            State::Undescribed if verdict.near => Severity::High,
            State::Undescribed => Severity::Medium,
            State::Satisfied | State::Skipped => continue,
        };
        for problem in &verdict.problems {
            // By the request's name and the contract's own words for the place — never the address
            // it sends to, which can carry an id or a token and would be kept with the finding.
            let title = if problem.at.is_empty() { format!("«{}» — {}", verdict.name, problem.message) } else { format!("«{}» — {}: {}", verdict.name, problem.at, problem.message) };
            out.push(Finding::new(severity, title).rule(problem.rule).at(path, None));
        }
    }
    for label in usage.unused.iter().take(MAX_UNUSED_KEPT) {
        out.push(Finding::new(Severity::Info, format!("{label} — {}", words.say("ninguna solicitud de la colección la ejercita", "no request of the collection exercises it"))).rule("operation.unused").at(path, None));
    }
    out
}

/// Failed when a request does not satisfy the contract or asks for an operation it dropped.
pub fn status(usage: &Usage) -> Status {
    if usage.requests.iter().any(|verdict| verdict.state == State::Unsatisfied || (verdict.state == State::Undescribed && verdict.near)) {
        Status::Failed
    } else {
        Status::Passed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn http(name: &str, method: &str, url: &str) -> Sent {
        Sent { id: name.into(), name: name.into(), protocol: "http".into(), method: method.into(), url: url.into(), body: SentBody { kind: "none".into(), ..Default::default() }, ..Default::default() }
    }

    pub(super) fn json(mut sent: Sent, body: &str) -> Sent {
        sent.headers.push(("Content-Type".into(), "application/json".into()));
        sent.body = SentBody { kind: "text".into(), text: body.into(), content_type: "application/json".into(), fields: Vec::new() };
        sent
    }

    pub(super) fn of<'a>(usage: &'a Usage, name: &str) -> &'a Verdict {
        usage.requests.iter().find(|verdict| verdict.name == name).unwrap_or_else(|| panic!("no request named {name}"))
    }

    pub(super) fn rules(verdict: &Verdict) -> Vec<(&'static str, &str)> {
        verdict.problems.iter().map(|problem| (problem.rule, problem.at.as_str())).collect()
    }

    #[test]
    fn json_with_a_variable_where_a_number_goes_is_still_read() {
        let value = loose_json(r#"{"qty": {{qty}}, "note": "a {{b}} \" c", "sku": "{{sku}}"}"#).unwrap();
        assert_eq!(value["qty"], "{{qty}}");
        assert_eq!(value["note"], "a {{b}} \" c");
        assert!(open(value["sku"].as_str().unwrap()));
        assert!(loose_json("{ not json").is_err());
        // A variable that never closes is not one.
        assert!(loose_json(r#"{"a": {{b}"#).is_err());
    }

    const OLD: &str = r##"
openapi: 3.0.3
info: { title: Orders, version: "1" }
paths:
  /orders:
    get:
      parameters:
        - { name: status, in: query, schema: { type: string, enum: [open, paid, cancelled] } }
      responses: { "200": { content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Order" } } } } } }
    post:
      requestBody:
        required: true
        content: { application/json: { schema: { type: object, required: [customer], properties: { customer: { type: string }, coupon: { type: string } } } } }
      responses: { "201": { description: ok } }
  /orders/{id}:
    get:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "200": { content: { application/json: { schema: { $ref: "#/components/schemas/Order" } } } } }
    delete:
      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
      responses: { "204": { description: gone } }
components:
  schemas:
    Order: { type: object, properties: { id: { type: string }, note: { type: string } } }
"##;

    fn collection() -> Vec<Sent> {
        vec![
            http("list paid", "GET", "https://shop.example.com/orders?status=paid"),
            http("list cancelled", "GET", "https://shop.example.com/orders?status=cancelled"),
            json(http("create", "POST", "https://shop.example.com/orders"), r#"{"customer": "acme"}"#),
            json(http("create with coupon", "POST", "https://shop.example.com/orders"), r#"{"customer": "acme", "coupon": "TEN"}"#),
            http("read", "GET", "https://shop.example.com/orders/42"),
            http("remove", "DELETE", "{{base}}/orders/{{orderId}}"),
            http("customers", "GET", "https://shop.example.com/customers"),
        ]
    }

    #[test]
    fn a_breaking_change_names_the_requests_it_reaches() {
        let new = OLD
            .replace("enum: [open, paid, cancelled]", "enum: [open, paid]")
            .replace("required: [customer]", "required: [customer, coupon]")
            .replace(", note: { type: string }", "")
            .replace("    delete:\n      parameters: [{ name: id, in: path, required: true, schema: { type: string } }]\n      responses: { \"204\": { description: gone } }\n", "");
        let changes = crate::api::contract::diff(Format::OpenApi, OLD, &new, Words::EN).unwrap();
        let reached = affected(Format::OpenApi, OLD, &new, &changes, &collection(), Words::EN);
        let names = |rule: &str, at: &str| -> Vec<(&str, bool)> {
            reached.iter().find(|a| a.rule == rule && a.at.contains(at)).map(|a| a.requests.iter().map(|r| (r.name.as_str(), r.fails)).collect()).unwrap_or_default()
        };
        // What is asked for: only the requests that do not already do it.
        assert_eq!(names("enum.removed", "GET /orders · parameter status"), vec![("list cancelled", true)]);
        assert_eq!(names("property.required", "POST /orders · body · coupon"), vec![("create", true)]);
        // What comes back: every request of the operation, none of which stops satisfying it.
        assert_eq!(names("property.removed", "GET /orders/{id} · response 200 · note"), vec![("read", false)]);
        assert_eq!(names("property.removed", "GET /orders · response 200"), vec![("list paid", false), ("list cancelled", true)]);
        // An operation that went away takes its requests with it, variables and all.
        assert_eq!(names("operation.removed", "DELETE /orders/{id}"), vec![("remove", true)]);
        // A request the contract never described is reached by nothing.
        assert!(reached.iter().all(|a| a.requests.iter().all(|r| r.name != "customers")));
    }

    #[test]
    fn a_check_is_told_in_one_line_and_kept_as_findings() {
        let usage = check(Format::OpenApi, OLD, &[http("list", "GET", "https://shop.example.com/orders?status=shipped"), http("customers", "GET", "https://shop.example.com/customers"), http("patch", "PATCH", "https://shop.example.com/orders/42")], Words::ES).unwrap();
        assert_eq!(summary("api/openapi.yaml", "Orders", &usage, Words::ES), "openapi.yaml · «Orders» · 1 de 4 operaciones · 1 no cumple · 2 fuera del contrato");
        assert_eq!(status(&usage), Status::Failed);
        let kept = findings("api/openapi.yaml", &usage, Words::ES);
        let severities: Vec<(Severity, &str)> = kept.iter().map(|finding| (finding.severity, finding.rule.as_str())).collect();
        assert_eq!(severities, vec![(Severity::High, "enum.value"), (Severity::Medium, "operation.unknown"), (Severity::High, "operation.method"), (Severity::Info, "operation.unused"), (Severity::Info, "operation.unused"), (Severity::Info, "operation.unused")]);
        assert!(kept[0].title.starts_with("«list» — GET /orders · parámetro status: "), "{}", kept[0].title);
        assert_eq!(kept[1].title, "«customers» — el contrato no describe esta dirección");

        let fine = check(Format::OpenApi, OLD, &[http("list", "GET", "https://shop.example.com/orders"), http("customers", "GET", "https://shop.example.com/customers")], Words::EN).unwrap();
        // An address of some other service is worth a look, and stands in nobody's way.
        assert_eq!(status(&fine), Status::Passed);
        assert_eq!(summary("openapi.yaml", "", &fine, Words::EN), "openapi.yaml · 1 of 4 operations · 1 outside the contract");
    }
}
