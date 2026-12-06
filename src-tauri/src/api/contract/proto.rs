//! Protobuf files, compared by what goes on the wire.
//!
//! A field is its **number**: that is what an old client and a new server agree on. So fields are
//! paired by number, not by name — a field that keeps its number and changes its type is a break,
//! one that keeps its number and changes its name breaks JSON and generated code, and one that is
//! removed leaves a number someone can reuse by mistake unless it is `reserved`.
//!
//! Each file is read alone (`protox-parse`, no `protoc`): imports are not followed, so a type is
//! compared by the name the file gives it.

use std::collections::{BTreeMap, BTreeSet};

use prost_types::field_descriptor_proto::{Label, Type};
use prost_types::{DescriptorProto, EnumDescriptorProto, FieldDescriptorProto, FileDescriptorProto, ServiceDescriptorProto};

use super::{Change, Level, Notes, Words};

pub(super) fn parse(text: &str, which: &str) -> Result<FileDescriptorProto, String> {
    protox_parse::parse("contract.proto", text).map_err(|error| format!("{which}: {error}"))
}

/// The type of a field as the file writes it: `int32`, `Order`, `orders.Line`.
fn type_of(field: &FieldDescriptorProto) -> String {
    if let Some(name) = field.type_name.as_deref().filter(|name| !name.is_empty()) {
        return name.trim_start_matches('.').to_string();
    }
    field.r#type.and_then(|value| Type::try_from(value).ok()).map(|kind| kind.as_str_name().trim_start_matches("TYPE_").to_ascii_lowercase()).unwrap_or_default()
}

/// Types that are read the same off the wire: the bytes of one decode as the other.
fn same_wire(a: &str, b: &str) -> bool {
    const GROUPS: [&[&str]; 5] = [&["int32", "uint32", "int64", "uint64", "bool"], &["sint32", "sint64"], &["string", "bytes"], &["fixed32", "sfixed32"], &["fixed64", "sfixed64"]];
    GROUPS.iter().any(|group| group.contains(&a) && group.contains(&b))
}

fn label_of(field: &FieldDescriptorProto) -> &'static str {
    match field.label.and_then(|value| Label::try_from(value).ok()) {
        Some(Label::Repeated) => "repeated",
        Some(Label::Required) => "required",
        _ => "optional",
    }
}

/// The `oneof` a field is in. The one `optional` makes behind the scenes in proto3 is not one.
fn oneof_of<'a>(message: &'a DescriptorProto, field: &FieldDescriptorProto) -> Option<&'a str> {
    if field.proto3_optional.unwrap_or(false) {
        return None;
    }
    message.oneof_decl.get(field.oneof_index? as usize)?.name.as_deref()
}

fn reserved_numbers(message: &DescriptorProto) -> impl Fn(i32) -> bool + '_ {
    // The end of a message's reserved range is exclusive.
    move |number| message.reserved_range.iter().any(|range| number >= range.start.unwrap_or(0) && number < range.end.unwrap_or(0))
}

fn by_name<'a, T>(items: &'a [T], name: impl Fn(&'a T) -> &'a str) -> BTreeMap<&'a str, &'a T> {
    items.iter().map(|item| (name(item), item)).collect()
}

fn message(notes: &mut Notes, at: &str, old: &DescriptorProto, new: &DescriptorProto) {
    let was: BTreeMap<i32, &FieldDescriptorProto> = old.field.iter().map(|field| (field.number(), field)).collect();
    let now: BTreeMap<i32, &FieldDescriptorProto> = new.field.iter().map(|field| (field.number(), field)).collect();
    let (old_reserved, new_reserved) = (reserved_numbers(old), reserved_numbers(new));
    let old_reserved_names: BTreeSet<&str> = old.reserved_name.iter().map(String::as_str).collect();

    for (number, old_field) in &was {
        let here = format!("{at}.{} = {number}", old_field.name());
        let Some(new_field) = now.get(number) else {
            if new_reserved(*number) {
                notes.add(Level::Info, "field.removed", &here, "campo eliminado; su número quedó reservado", "field removed; its number is reserved");
            } else {
                notes.add(Level::Breaking, "field.removed", &here, format!("campo eliminado sin reservar el número {number}: otro campo podría reutilizarlo"), format!("field removed without reserving number {number}: another field could reuse it"));
            }
            continue;
        };
        if old_field.name() != new_field.name() {
            notes.add(Level::Breaking, "field.renamed", &here, format!("ahora se llama {}: rompe el JSON y el código generado", new_field.name()), format!("is now called {}: it breaks JSON and generated code", new_field.name()));
        }
        let (old_type, new_type) = (type_of(old_field), type_of(new_field));
        if old_type != new_type {
            if same_wire(&old_type, &new_type) {
                notes.add(Level::Info, "field.type", &here, format!("el tipo cambió: {old_type} → {new_type} (se lee igual en el cable; el código generado cambia)"), format!("type changed: {old_type} → {new_type} (reads the same on the wire; generated code changes)"));
            } else {
                notes.add(Level::Breaking, "field.type", &here, format!("el tipo cambió: {old_type} → {new_type}"), format!("type changed: {old_type} → {new_type}"));
            }
        }
        let (old_label, new_label) = (label_of(old_field), label_of(new_field));
        if old_label != new_label {
            notes.add(Level::Breaking, "field.label", &here, format!("pasó de {old_label} a {new_label}"), format!("went from {old_label} to {new_label}"));
        } else if old_field.proto3_optional.unwrap_or(false) != new_field.proto3_optional.unwrap_or(false) {
            notes.add(Level::Info, "field.presence", &here, "cambió si se distingue «ausente» de «valor por defecto»", "whether «absent» is told from «default value» changed");
        }
        let (old_oneof, new_oneof) = (oneof_of(old, old_field), oneof_of(new, new_field));
        if old_oneof != new_oneof {
            let show = |oneof: Option<&str>| oneof.map(str::to_string).unwrap_or_else(|| "—".to_string());
            notes.add(Level::Breaking, "field.oneof", &here, format!("cambió de oneof: {} → {}", show(old_oneof), show(new_oneof)), format!("moved between oneofs: {} → {}", show(old_oneof), show(new_oneof)));
        }
    }
    for (number, new_field) in now.iter().filter(|(number, _)| !was.contains_key(*number)) {
        let here = format!("{at}.{} = {number}", new_field.name());
        if old_reserved(*number) {
            notes.add(Level::Breaking, "field.reused", &here, format!("usa el número {number}, que estaba reservado"), format!("uses number {number}, which was reserved"));
        } else if old_reserved_names.contains(new_field.name()) {
            notes.add(Level::Breaking, "field.reused", &here, "usa un nombre que estaba reservado", "uses a name that was reserved");
        } else if label_of(new_field) == "required" {
            notes.add(Level::Breaking, "field.added", &here, "campo nuevo y required: los mensajes anteriores ya no se leen", "new required field: earlier messages no longer parse");
        } else {
            notes.add(Level::Safe, "field.added", &here, "campo nuevo", "new field");
        }
    }
    messages(notes, at, &old.nested_type, &new.nested_type);
    enums(notes, at, &old.enum_type, &new.enum_type);
}

fn messages(notes: &mut Notes, prefix: &str, old: &[DescriptorProto], new: &[DescriptorProto]) {
    let (was, now) = (by_name(old, |m| m.name()), by_name(new, |m| m.name()));
    let path = |name: &str| if prefix.is_empty() { name.to_string() } else { format!("{prefix}.{name}") };
    for (name, old_message) in &was {
        match now.get(name) {
            None => notes.add(Level::Breaking, "message.removed", path(name), "el mensaje se eliminó", "the message was removed"),
            Some(new_message) => message(notes, &path(name), old_message, new_message),
        }
    }
    for name in now.keys().filter(|name| !was.contains_key(*name)) {
        notes.add(Level::Safe, "message.added", path(name), "mensaje nuevo", "new message");
    }
}

fn enums(notes: &mut Notes, prefix: &str, old: &[EnumDescriptorProto], new: &[EnumDescriptorProto]) {
    let (was, now) = (by_name(old, |e| e.name()), by_name(new, |e| e.name()));
    let path = |name: &str| if prefix.is_empty() { name.to_string() } else { format!("{prefix}.{name}") };
    for (name, old_enum) in &was {
        let at = path(name);
        let Some(new_enum) = now.get(name) else {
            notes.add(Level::Breaking, "enum.removed", &at, "el enum se eliminó", "the enum was removed");
            continue;
        };
        // The end of an enum's reserved range is inclusive.
        let reserved = |of: &EnumDescriptorProto, number: i32| of.reserved_range.iter().any(|range| number >= range.start.unwrap_or(0) && number <= range.end.unwrap_or(0));
        // With `allow_alias` several names share a number: a value is its number and every name.
        let names = |of: &EnumDescriptorProto| -> BTreeMap<i32, BTreeSet<String>> {
            let mut out: BTreeMap<i32, BTreeSet<String>> = BTreeMap::new();
            for value in &of.value {
                out.entry(value.number()).or_default().insert(value.name().to_string());
            }
            out
        };
        let (old_values, new_values) = (names(old_enum), names(new_enum));
        for (number, old_names) in &old_values {
            let label = old_names.iter().cloned().collect::<Vec<_>>().join(" / ");
            let here = format!("{at}.{label} = {number}");
            match new_values.get(number) {
                None if reserved(new_enum, *number) => notes.add(Level::Info, "value.removed", &here, "valor eliminado; su número quedó reservado", "value removed; its number is reserved"),
                None => notes.add(Level::Breaking, "value.removed", &here, format!("valor eliminado sin reservar el número {number}"), format!("value removed without reserving number {number}")),
                Some(new_names) => {
                    let gone: Vec<String> = old_names.difference(new_names).cloned().collect();
                    if !gone.is_empty() {
                        let now_called = new_names.iter().cloned().collect::<Vec<_>>().join(" / ");
                        notes.add(Level::Breaking, "value.renamed", &here, format!("ahora se llama {now_called}: rompe el JSON y el código generado"), format!("is now called {now_called}: it breaks JSON and generated code"));
                    }
                }
            }
        }
        for (number, new_names) in new_values.iter().filter(|(number, _)| !old_values.contains_key(*number)) {
            let here = format!("{at}.{} = {number}", new_names.iter().cloned().collect::<Vec<_>>().join(" / "));
            if reserved(old_enum, *number) {
                notes.add(Level::Breaking, "value.reused", &here, format!("usa el número {number}, que estaba reservado"), format!("uses number {number}, which was reserved"));
            } else {
                notes.add(Level::Safe, "value.added", &here, "valor nuevo", "new value");
            }
        }
    }
    for name in now.keys().filter(|name| !was.contains_key(*name)) {
        notes.add(Level::Safe, "enum.added", path(name), "enum nuevo", "new enum");
    }
}

fn services(notes: &mut Notes, prefix: &str, old: &[ServiceDescriptorProto], new: &[ServiceDescriptorProto]) {
    let (was, now) = (by_name(old, |s| s.name()), by_name(new, |s| s.name()));
    let path = |name: &str| if prefix.is_empty() { name.to_string() } else { format!("{prefix}.{name}") };
    for (name, old_service) in &was {
        let at = path(name);
        let Some(new_service) = now.get(name) else {
            notes.add(Level::Breaking, "service.removed", &at, "el servicio se eliminó", "the service was removed");
            continue;
        };
        let (old_methods, new_methods) = (by_name(&old_service.method, |m| m.name()), by_name(&new_service.method, |m| m.name()));
        for (method, old_method) in &old_methods {
            let here = format!("{at}.{method}");
            let Some(new_method) = new_methods.get(method) else {
                notes.add(Level::Breaking, "rpc.removed", &here, "el rpc se eliminó", "the rpc was removed");
                continue;
            };
            let clean = |name: &str| name.trim_start_matches('.').to_string();
            if clean(old_method.input_type()) != clean(new_method.input_type()) {
                notes.add(Level::Breaking, "rpc.input", &here, format!("recibe otro mensaje: {} → {}", clean(old_method.input_type()), clean(new_method.input_type())), format!("takes another message: {} → {}", clean(old_method.input_type()), clean(new_method.input_type())));
            }
            if clean(old_method.output_type()) != clean(new_method.output_type()) {
                notes.add(Level::Breaking, "rpc.output", &here, format!("devuelve otro mensaje: {} → {}", clean(old_method.output_type()), clean(new_method.output_type())), format!("returns another message: {} → {}", clean(old_method.output_type()), clean(new_method.output_type())));
            }
            if old_method.client_streaming() != new_method.client_streaming() || old_method.server_streaming() != new_method.server_streaming() {
                let shape = |client: bool, server: bool| match (client, server) {
                    (false, false) => "unary",
                    (true, false) => "client streaming",
                    (false, true) => "server streaming",
                    (true, true) => "bidi streaming",
                };
                let (before, after) = (shape(old_method.client_streaming(), old_method.server_streaming()), shape(new_method.client_streaming(), new_method.server_streaming()));
                notes.add(Level::Breaking, "rpc.streaming", &here, format!("cambió la forma de la llamada: {before} → {after}"), format!("the shape of the call changed: {before} → {after}"));
            }
        }
        for method in new_methods.keys().filter(|method| !old_methods.contains_key(*method)) {
            notes.add(Level::Safe, "rpc.added", format!("{at}.{method}"), "rpc nuevo", "new rpc");
        }
    }
    for name in now.keys().filter(|name| !was.contains_key(*name)) {
        notes.add(Level::Safe, "service.added", path(name), "servicio nuevo", "new service");
    }
}

/// A file option that takes a string. Read alone, a file's options are still as written — the
/// parser leaves them uninterpreted until the imports are resolved — so that is where they are.
fn file_option(file: &FileDescriptorProto, name: &str) -> String {
    let Some(options) = &file.options else { return String::new() };
    options
        .uninterpreted_option
        .iter()
        .find(|option| option.name.len() == 1 && option.name[0].name_part == name)
        .and_then(|option| option.string_value.as_deref())
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .unwrap_or_default()
}

pub fn diff(old: &str, new: &str, words: Words) -> Result<Vec<Change>, String> {
    let old = parse(old, words.say("versión anterior", "earlier version").as_str())?;
    let new = parse(new, words.say("versión nueva", "new version").as_str())?;
    let mut notes = Notes::new(words);

    if old.package() != new.package() {
        let show = |name: &str| if name.is_empty() { "—".to_string() } else { name.to_string() };
        notes.add(Level::Breaking, "package.changed", "", format!("el paquete cambió: {} → {}: cambia el nombre completo de todo lo que define", show(old.package()), show(new.package())), format!("the package changed: {} → {}: the full name of everything it defines changes", show(old.package()), show(new.package())));
    }
    if old.syntax() != new.syntax() {
        let show = |name: &str| if name.is_empty() { "proto2".to_string() } else { name.to_string() };
        notes.add(Level::Info, "syntax.changed", "", format!("la sintaxis cambió: {} → {}", show(old.syntax()), show(new.syntax())), format!("the syntax changed: {} → {}", show(old.syntax()), show(new.syntax())));
    }
    // Where generated code lands: not the wire, but every importer of that code.
    for name in ["go_package", "java_package", "csharp_namespace"] {
        let (before, after) = (file_option(&old, name), file_option(&new, name));
        if before != after {
            let show = |value: &str| if value.is_empty() { "—".to_string() } else { value.to_string() };
            notes.add(Level::Info, "option.changed", "", format!("{name} cambió: {} → {}: el código generado queda en otro lugar", show(&before), show(&after)), format!("{name} changed: {} → {}: generated code lands somewhere else", show(&before), show(&after)));
        }
    }
    // Names are said with the package, as a client writes them.
    let prefix = new.package().to_string();
    messages(&mut notes, &prefix, &old.message_type, &new.message_type);
    enums(&mut notes, &prefix, &old.enum_type, &new.enum_type);
    services(&mut notes, &prefix, &old.service, &new.service);
    Ok(notes.done())
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = r#"
syntax = "proto3";
package shop.v1;
option go_package = "example.com/shop/v1;shopv1";

import "google/protobuf/timestamp.proto";

message Order {
  string id = 1;
  double total = 2;
  Status status = 3;
  repeated Line lines = 4;
  optional string note = 5;
  google.protobuf.Timestamp placed = 6;
  int32 version = 7;
  map<string, string> labels = 8;
  oneof payment {
    string card = 10;
    string transfer = 11;
  }
  reserved 20, 30 to 39;
  reserved "legacy";

  message Line {
    string sku = 1;
    int32 qty = 2;
  }
}

enum Status {
  STATUS_UNSPECIFIED = 0;
  STATUS_OPEN = 1;
  STATUS_PAID = 2;
  reserved 9;
}

message GetOrderRequest { string id = 1; }
message ListOrdersRequest { int32 limit = 1; }

service Orders {
  rpc Get(GetOrderRequest) returns (Order);
  rpc List(ListOrdersRequest) returns (stream Order);
  rpc Cancel(GetOrderRequest) returns (Order);
}
"#;

    fn changed(new: &str) -> Vec<Change> {
        diff(BASE, new, Words::EN).unwrap()
    }

    fn find<'a>(changes: &'a [Change], rule: &str, at: &str) -> &'a Change {
        changes.iter().find(|c| c.rule == rule && c.at == at).unwrap_or_else(|| panic!("no {rule} at «{at}» in {:#?}", changes.iter().map(|c| format!("{:?} {} @ {}", c.level, c.rule, c.at)).collect::<Vec<_>>()))
    }

    #[test]
    fn the_same_file_twice_says_nothing_and_neither_does_reordering_it() {
        assert_eq!(changed(BASE), vec![]);
        let moved = BASE.replace("  string id = 1;\n  double total = 2;\n", "  double total = 2;\n  string id = 1;\n");
        assert_eq!(changed(&moved), vec![]);
    }

    #[test]
    fn a_field_is_its_number() {
        let new = BASE
            .replace("  double total = 2;\n", "  string total = 2;\n")
            .replace("  Status status = 3;\n", "  Status state = 3;\n")
            .replace("  repeated Line lines = 4;\n", "  Line lines = 4;\n")
            .replace("  optional string note = 5;\n", "")
            .replace("  google.protobuf.Timestamp placed = 6;\n", "  reserved 6;\n")
            .replace("  int32 version = 7;\n", "  int64 version = 7;\n  string channel = 12;\n  string old = 20;\n  string legacy = 13;\n")
            .replace("    string transfer = 11;\n  }\n", "  }\n  string transfer = 11;\n")
            .replace("    int32 qty = 2;\n", "    string qty = 2;\n");
        let changes = changed(&new);
        assert_eq!(find(&changes, "field.type", "shop.v1.Order.total = 2").level, Level::Breaking);
        assert_eq!(find(&changes, "field.renamed", "shop.v1.Order.status = 3").level, Level::Breaking);
        assert_eq!(find(&changes, "field.label", "shop.v1.Order.lines = 4").message, "went from repeated to optional");
        assert_eq!(find(&changes, "field.removed", "shop.v1.Order.note = 5").level, Level::Breaking);
        // Removed and reserved: nobody can reuse the number by mistake.
        assert_eq!(find(&changes, "field.removed", "shop.v1.Order.placed = 6").level, Level::Info);
        // int32 and int64 read the same on the wire.
        assert_eq!(find(&changes, "field.type", "shop.v1.Order.version = 7").level, Level::Info);
        assert_eq!(find(&changes, "field.added", "shop.v1.Order.channel = 12").level, Level::Safe);
        assert_eq!(find(&changes, "field.reused", "shop.v1.Order.old = 20").level, Level::Breaking);
        assert_eq!(find(&changes, "field.reused", "shop.v1.Order.legacy = 13").message, "uses a name that was reserved");
        assert_eq!(find(&changes, "field.oneof", "shop.v1.Order.transfer = 11").message, "moved between oneofs: payment → —");
        // Nested messages are walked too.
        assert_eq!(find(&changes, "field.type", "shop.v1.Order.Line.qty = 2").level, Level::Breaking);
        assert!(changes.windows(2).all(|pair| pair[0].level <= pair[1].level));
    }

    #[test]
    fn enums_services_and_the_package() {
        let new = BASE
            .replace("  STATUS_PAID = 2;\n  reserved 9;\n", "  STATUS_SETTLED = 2;\n  STATUS_REFUNDED = 3;\n  STATUS_VOID = 9;\n")
            .replace("  STATUS_OPEN = 1;\n", "")
            .replace("rpc Get(GetOrderRequest) returns (Order);", "rpc Get(ListOrdersRequest) returns (Order);")
            .replace("rpc List(ListOrdersRequest) returns (stream Order);", "rpc List(ListOrdersRequest) returns (Order);\n  rpc Watch(GetOrderRequest) returns (stream Order);")
            .replace("  rpc Cancel(GetOrderRequest) returns (Order);\n", "")
            .replace("message ListOrdersRequest { int32 limit = 1; }", "message ListOrdersRequest { int32 limit = 1; }\nmessage Extra {}")
            .replace("shop/v1;shopv1", "shop/v2;shopv2");
        let changes = diff(BASE, &new, Words::ES).unwrap();
        assert_eq!(find(&changes, "value.renamed", "shop.v1.Status.STATUS_PAID = 2").level, Level::Breaking);
        assert_eq!(find(&changes, "value.removed", "shop.v1.Status.STATUS_OPEN = 1").message, "valor eliminado sin reservar el número 1");
        assert_eq!(find(&changes, "value.added", "shop.v1.Status.STATUS_REFUNDED = 3").level, Level::Safe);
        assert_eq!(find(&changes, "value.reused", "shop.v1.Status.STATUS_VOID = 9").level, Level::Breaking);
        assert_eq!(find(&changes, "rpc.input", "shop.v1.Orders.Get").level, Level::Breaking);
        assert_eq!(find(&changes, "rpc.streaming", "shop.v1.Orders.List").message, "cambió la forma de la llamada: server streaming → unary");
        assert_eq!(find(&changes, "rpc.removed", "shop.v1.Orders.Cancel").level, Level::Breaking);
        assert_eq!(find(&changes, "rpc.added", "shop.v1.Orders.Watch").level, Level::Safe);
        assert_eq!(find(&changes, "message.added", "shop.v1.Extra").level, Level::Safe);
        assert_eq!(find(&changes, "option.changed", "").level, Level::Info);

        let moved = changed(&BASE.replace("package shop.v1;", "package shop.v2;"));
        assert_eq!((moved.len(), moved[0].rule, moved[0].level), (1, "package.changed", Level::Breaking));
    }

    #[test]
    fn a_file_that_does_not_parse_says_which_side() {
        let error = diff(BASE, "message {", Words::EN).unwrap_err();
        assert!(error.starts_with("new version"), "{error}");
    }
}
