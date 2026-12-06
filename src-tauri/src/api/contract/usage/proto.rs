//! gRPC requests against a Protobuf file.
//!
//! A request names a service and an rpc; the file either has them or it does not. The message it
//! sends is JSON, read against the rpc's input message the way the JSON mapping reads it: a key
//! is a field's name or its lowerCamelCase form, a repeated field is a list, a message is an
//! object, an enum is one of its names. A key the message does not have is a problem — a server
//! refuses it.
//!
//! The file is read alone, as the comparison reads it: a type that comes from an import is not
//! in hand, so a field of such a type is left unjudged.

use std::collections::{BTreeMap, BTreeSet};

use prost_types::field_descriptor_proto::{Label, Type};
use prost_types::{DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, MethodDescriptorProto};
use serde_json::Value;

use super::super::proto as spec;
use super::super::Words;
use super::{loose_json, open, Problem, Sent, Usage, Verdict};

/// How deep a message is followed: one that contains itself ends here.
const DEPTH: usize = 16;

/// Everything a file defines, by full name.
struct Names<'a> {
    messages: BTreeMap<String, &'a DescriptorProto>,
    enums: BTreeMap<String, &'a EnumDescriptorProto>,
}

impl<'a> Names<'a> {
    fn gather(&mut self, prefix: &str, messages: &'a [DescriptorProto], enums: &'a [EnumDescriptorProto]) {
        let full = |name: &str| if prefix.is_empty() { name.to_string() } else { format!("{prefix}.{name}") };
        for item in enums {
            self.enums.insert(full(item.name()), item);
        }
        for message in messages {
            let name = full(message.name());
            self.gather(&name, &message.nested_type, &message.enum_type);
            self.messages.insert(name, message);
        }
    }

    /// The full name `written` means inside `scope`: the innermost definition that has it, as
    /// the language resolves a name.
    fn full(&self, written: &str, scope: &str) -> Option<String> {
        let known = |name: &str| self.messages.contains_key(name) || self.enums.contains_key(name);
        if let Some(absolute) = written.strip_prefix('.') {
            return known(absolute).then(|| absolute.to_string());
        }
        let mut scope = scope;
        loop {
            let candidate = if scope.is_empty() { written.to_string() } else { format!("{scope}.{written}") };
            if known(&candidate) {
                return Some(candidate);
            }
            if scope.is_empty() {
                return None;
            }
            scope = scope.rsplit_once('.').map_or("", |(outer, _)| outer);
        }
    }

    /// Every message and enum reachable from `start`, itself included.
    fn reach(&self, start: &str, scope: &str, into: &mut BTreeSet<String>) {
        let Some(name) = self.full(start, scope) else { return };
        if !into.insert(name.clone()) {
            return;
        }
        if let Some(message) = self.messages.get(&name) {
            for field in &message.field {
                if let Some(inner) = field.type_name.as_deref().filter(|inner| !inner.is_empty()) {
                    self.reach(inner, &name, into);
                }
            }
        }
    }
}

/// A field's name in JSON: the one the file gives, or its lowerCamelCase form.
fn json_name(field: &FieldDescriptorProto) -> String {
    if let Some(name) = field.json_name.as_deref().filter(|name| !name.is_empty()) {
        return name.to_string();
    }
    let mut out = String::new();
    let mut upper = false;
    for ch in field.name().chars() {
        if ch == '_' {
            upper = true;
        } else if upper {
            out.extend(ch.to_uppercase());
            upper = false;
        } else {
            out.push(ch);
        }
    }
    out
}

struct Checker<'a> {
    names: &'a Names<'a>,
    words: Words,
    problems: Vec<Problem>,
}

impl Checker<'_> {
    fn say(&mut self, rule: &'static str, at: String, es: impl Into<String>, en: impl Into<String>) {
        self.problems.push(Problem { rule, at, message: self.words.say(es, en) });
    }

    fn message(&mut self, name: &str, value: &Value, depth: usize) {
        let Some(message) = self.names.messages.get(name) else { return };
        let Value::Object(sent) = value else {
            if !value.as_str().is_some_and(open) {
                self.say("field.type", name.to_string(), "se esperaba un objeto", "an object was expected");
            }
            return;
        };
        if depth > DEPTH {
            return;
        }
        for (key, inner) in sent {
            let Some(field) = message.field.iter().find(|field| field.name() == key || json_name(field) == *key) else {
                self.say("field.unknown", format!("{name}.{key}"), "el mensaje no tiene este campo", "the message does not have this field");
                continue;
            };
            let at = format!("{name}.{} = {}", field.name(), field.number());
            if inner.is_null() || inner.as_str().is_some_and(open) {
                continue;
            }
            let of = field.type_name.as_deref().filter(|of| !of.is_empty()).and_then(|of| self.names.full(of, name));
            // A map is written as a repeated entry message the parser makes up; in JSON it is an object.
            let map = of.as_ref().and_then(|of| self.names.messages.get(of)).is_some_and(|entry| entry.options.as_ref().is_some_and(|options| options.map_entry()));
            if map {
                if !inner.is_object() {
                    self.say("field.type", at, "se esperaba un objeto (map)", "an object (map) was expected");
                }
                continue;
            }
            if field.label() == Label::Repeated {
                match inner {
                    Value::Array(items) => {
                        for item in items.iter().take(50) {
                            self.one(&at, field, of.as_deref(), item, depth);
                        }
                    }
                    _ => self.say("field.type", at, "se esperaba una lista: el campo es repeated", "a list was expected: the field is repeated"),
                }
            } else {
                self.one(&at, field, of.as_deref(), inner, depth);
            }
        }
    }

    /// One value of a field: `of` is the full name of its type when the file defines it.
    fn one(&mut self, at: &str, field: &FieldDescriptorProto, of: Option<&str>, value: &Value, depth: usize) {
        if value.is_null() || value.as_str().is_some_and(open) {
            return;
        }
        if let Some(of) = of {
            if self.names.messages.contains_key(of) {
                if value.is_object() {
                    self.message(of, value, depth + 1);
                } else {
                    self.say("field.type", at.to_string(), format!("se esperaba un objeto ({of})"), format!("an object ({of}) was expected"));
                }
            } else if let Some(choices) = self.names.enums.get(of) {
                let fits = match value {
                    Value::String(name) => choices.value.iter().any(|choice| choice.name() == name),
                    Value::Number(_) => true,
                    _ => false,
                };
                if !fits {
                    self.say("enum.value", at.to_string(), format!("no es un valor de {of}"), format!("is not a value of {of}"));
                }
            }
            return;
        }
        // A type the file only imports, or one the parser left unnamed.
        if field.type_name.as_deref().is_some_and(|name| !name.is_empty()) {
            return;
        }
        let Some(kind) = field.r#type.and_then(|kind| Type::try_from(kind).ok()) else { return };
        let (fits, expected) = match kind {
            Type::String | Type::Bytes => (value.is_string(), "string"),
            Type::Bool => (value.is_boolean(), "bool"),
            Type::Message | Type::Group | Type::Enum => return,
            // 64-bit numbers travel as strings in JSON.
            _ => (value.is_number() || value.as_str().is_some_and(|text| text.trim().parse::<f64>().is_ok()), "number"),
        };
        if !fits {
            self.say("field.type", at.to_string(), format!("se esperaba {expected}"), format!("{expected} was expected"));
        }
    }
}

pub(super) fn usage(contract: &str, requests: &[Sent], words: Words) -> Result<Usage, String> {
    let file = spec::parse(contract, words.say("contrato", "contract").as_str())?;
    let package = file.package();
    let full = |name: &str| if package.is_empty() { name.to_string() } else { format!("{package}.{name}") };
    let mut names = Names { messages: BTreeMap::new(), enums: BTreeMap::new() };
    names.gather(package, &file.message_type, &file.enum_type);
    // Every rpc by its service's full name and its own.
    let mut rpcs: BTreeMap<(String, String), &MethodDescriptorProto> = BTreeMap::new();
    for service in &file.service {
        for method in &service.method {
            rpcs.insert((full(service.name()), method.name().to_string()), method);
        }
    }
    if rpcs.is_empty() {
        return Err(words.say("El contrato no define ningún servicio con rpc.", "The contract defines no service with an rpc."));
    }

    let mut exercised = BTreeSet::new();
    let mut verdicts = Vec::new();
    for sent in requests {
        if let Some(error) = &sent.error {
            verdicts.push(Verdict::skipped(sent, String::new(), "request.unresolved", error.clone()));
            continue;
        }
        let Some(call) = sent.grpc.as_ref().filter(|call| !call.service.trim().is_empty() || !call.method.trim().is_empty()) else {
            verdicts.push(Verdict::skipped(sent, sent.method.to_uppercase(), "request.protocol", words.say("no es una llamada gRPC", "not a gRPC call")));
            continue;
        };
        // `orders.v1.Orders/Create` in the method is the service and the rpc in one.
        let (service, method) = match call.method.trim().trim_start_matches('/').rsplit_once('/') {
            Some((service, method)) => (service.to_string(), method.to_string()),
            None => (call.service.trim().trim_start_matches('/').to_string(), call.method.trim().to_string()),
        };
        let verdict = Verdict::new(sent, format!("{service}/{method}"));
        // A service written without its package is still that service.
        let service = if rpcs.keys().any(|(known, _)| *known == service) { service } else { full(&service) };
        if !rpcs.keys().any(|(known, _)| *known == service) {
            verdicts.push(verdict.undescribed(false, "operation.unknown", words.say("el contrato no define este servicio", "the contract does not define this service")));
            continue;
        }
        let Some(rpc) = rpcs.get(&(service.clone(), method.clone())) else {
            let known = rpcs.keys().filter(|(of, _)| *of == service).map(|(_, name)| name.as_str()).collect::<Vec<_>>().join(", ");
            verdicts.push(verdict.undescribed(true, "operation.method", words.say(format!("{service} no tiene el rpc {method}; tiene {known}"), format!("{service} has no rpc {method}; it has {known}"))));
            continue;
        };
        let label = format!("{service}.{method}");
        exercised.insert((service.clone(), method.clone()));
        let mut verdict = verdict;
        verdict.operation = Some(label.clone());
        let mut touched = BTreeSet::from([label]);
        names.reach(rpc.input_type(), &service, &mut touched);
        names.reach(rpc.output_type(), &service, &mut touched);
        verdict.touches = touched.into_iter().collect();

        if let Some(input) = names.full(rpc.input_type(), &service).filter(|input| names.messages.contains_key(input)) {
            let text = call.message.trim();
            if !text.is_empty() {
                let mut checker = Checker { names: &names, words, problems: Vec::new() };
                match loose_json(text) {
                    // A client stream sends a list of messages.
                    Ok(Value::Array(items)) if rpc.client_streaming() => items.iter().take(50).for_each(|item| checker.message(&input, item, 0)),
                    Ok(value) => checker.message(&input, &value, 0),
                    Err(_) if open(text) => {}
                    Err(error) => checker.say("body.json", input.clone(), format!("el mensaje no es JSON válido: {error}"), format!("the message is not valid JSON: {error}")),
                }
                verdict.problems = checker.problems;
            }
        }
        verdicts.push(verdict.settled());
    }

    let unused = rpcs.keys().filter(|key| !exercised.contains(*key)).map(|(service, method)| format!("{service}.{method}")).collect();
    Ok(Usage { operations: rpcs.len(), exercised: exercised.len(), unused, requests: verdicts })
}

#[cfg(test)]
mod tests {
    use super::super::tests::{http, of, rules};
    use super::super::{affected, SentGrpc, State};
    use super::*;
    use crate::api::contract::Format;

    const PROTO: &str = r#"
syntax = "proto3";
package shop.v1;
import "google/protobuf/timestamp.proto";

message Order {
  string id = 1;
  double total = 2;
  Status status = 3;
  repeated Line lines = 4;
  google.protobuf.Timestamp placed = 5;
  map<string, string> labels = 6;
  int64 customer_id = 7;
  message Line { string sku = 1; int32 qty = 2; }
}
enum Status { STATUS_UNSPECIFIED = 0; STATUS_OPEN = 1; STATUS_PAID = 2; }
message GetOrder { string id = 1; }
message Empty {}
service Orders {
  rpc Get(GetOrder) returns (Order);
  rpc Create(Order) returns (Order);
  rpc Watch(stream GetOrder) returns (stream Order);
}
service Health { rpc Check(Empty) returns (Empty); }
"#;

    fn call(name: &str, service: &str, method: &str, message: &str) -> Sent {
        let mut sent = http(name, "", "grpc://localhost:50051");
        sent.protocol = "grpc".into();
        sent.grpc = Some(SentGrpc { service: service.into(), method: method.into(), message: message.into() });
        sent
    }

    #[test]
    fn a_call_is_looked_up_and_its_message_read_as_json() {
        let usage = usage(
            PROTO,
            &[
                call("get", "shop.v1.Orders", "Get", r#"{"id": "42"}"#),
                call("create", "Orders", "Create", r#"{"id": "{{id}}", "total": 9.5, "status": "STATUS_PAID", "lines": [{"sku": "a-1", "qty": 2}], "placed": "2026-01-01T00:00:00Z", "labels": {"k": "v"}, "customerId": "7"}"#),
                call("wrong", "shop.v1.Orders", "Create", r#"{"total": "a lot", "status": "PAID", "lines": {"sku": "a-1"}, "note": "x", "labels": [], "customer_id": true}"#),
                call("nested", "shop.v1.Orders", "Create", r#"{"lines": [{"sku": 7, "weight": 1}]}"#),
                call("watch", "", "/shop.v1.Orders/Watch", r#"[{"id": "1"}, {"id": 2}]"#),
                call("gone", "shop.v1.Orders", "Cancel", "{}"),
                call("elsewhere", "billing.v1.Invoices", "Get", "{}"),
                http("rest", "GET", "https://shop.example.com/orders"),
            ],
            Words::EN,
        )
        .unwrap();
        assert_eq!((of(&usage, "get").state, of(&usage, "get").operation.as_deref(), of(&usage, "get").sent.as_str()), (State::Satisfied, Some("shop.v1.Orders.Get"), "shop.v1.Orders/Get"));
        assert_eq!(of(&usage, "create").state, State::Satisfied, "{:?}", of(&usage, "create").problems);
        assert_eq!(
            rules(of(&usage, "wrong")),
            vec![
                ("field.type", "shop.v1.Order.customer_id = 7"),
                ("field.type", "shop.v1.Order.labels = 6"),
                ("field.type", "shop.v1.Order.lines = 4"),
                ("field.unknown", "shop.v1.Order.note"),
                ("enum.value", "shop.v1.Order.status = 3"),
                ("field.type", "shop.v1.Order.total = 2"),
            ]
        );
        assert_eq!(rules(of(&usage, "nested")), vec![("field.type", "shop.v1.Order.Line.sku = 1"), ("field.unknown", "shop.v1.Order.Line.weight")]);
        assert_eq!(rules(of(&usage, "watch")), vec![("field.type", "shop.v1.GetOrder.id = 1")]);
        let gone = of(&usage, "gone");
        assert_eq!((gone.state, gone.near, gone.problems[0].message.as_str()), (State::Undescribed, true, "shop.v1.Orders has no rpc Cancel; it has Create, Get, Watch"));
        assert_eq!((of(&usage, "elsewhere").state, of(&usage, "elsewhere").near), (State::Undescribed, false));
        assert_eq!(of(&usage, "rest").state, State::Skipped);
        assert_eq!((usage.operations, usage.exercised), (4, 3));
        assert_eq!(usage.unused, vec!["shop.v1.Health.Check".to_string()]);
        // What a call touches: its rpc and every message on the way in and out.
        for touch in ["shop.v1.Orders.Get", "shop.v1.GetOrder", "shop.v1.Order", "shop.v1.Order.Line", "shop.v1.Status"] {
            assert!(of(&usage, "get").touches.iter().any(|t| t == touch), "{touch} in {:?}", of(&usage, "get").touches);
        }
    }

    #[test]
    fn a_change_reaches_the_calls_whose_messages_it_is_in() {
        let new = PROTO.replace("  double total = 2;\n", "").replace("  rpc Create(Order) returns (Order);\n", "");
        let changes = crate::api::contract::diff(Format::Proto, PROTO, &new, Words::EN).unwrap();
        let requests = [call("get", "shop.v1.Orders", "Get", r#"{"id": "42"}"#), call("create", "shop.v1.Orders", "Create", r#"{"total": 1}"#), call("health", "shop.v1.Health", "Check", "{}")];
        let reached = affected(Format::Proto, PROTO, &new, &changes, &requests, Words::EN);
        let names = |rule: &str| -> Vec<(&str, bool)> { reached.iter().find(|a| a.rule == rule).map(|a| a.requests.iter().map(|r| (r.name.as_str(), r.fails)).collect()).unwrap_or_default() };
        // `Get` returns the message that lost a field; `Create` also stopped existing.
        assert_eq!(names("field.removed"), vec![("get", false), ("create", true)]);
        assert_eq!(names("rpc.removed"), vec![("create", true)]);
        assert!(usage("syntax = \"proto3\";\nmessage Order { string id = 1; }\n", &[], Words::EN).unwrap_err().contains("no service"));
    }
}
