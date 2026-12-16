//! What the logic and transform nodes give — most pass their items on, changed or not.
//!
//! These are the glue between the nodes that fetch and the nodes that act, so what they hand on is
//! worked out from what they get (`input`) whenever the executor does the same: a field written into
//! the item lands where the node writes it (a dotted target is a path), and a node that passes its
//! items on stays as closed as what it got. Only the first output is described (`outputs::for_spec`
//! gives every child the first output's item), so a node whose other outputs carry another shape —
//! Compare's «changed», Validate's «invalid», Loop's «done», Merge's other inputs — says it is not
//! closed rather than have a reader of those outputs flagged for a key that is there.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

use crate::flows::value::{get_path, leaf_name, remove_path, set_path};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    Some(match type_id {
        // ------------------------------------------------------------------ what passes items on
        "logic.if" | "logic.switch" | "logic.ratelimit" | "logic.assert" | "transform.filter" | "transform.sort" | "transform.dedupe"
        | "transform.limit" | "transform.changes" => input.clone(),
        // The batch goes out of «loop» as it came; «done» gives what came back through the back wires.
        "logic.loop" => loose(input),
        // «valid» passes its items on (normalised values, same keys); «invalid» adds the errors field.
        "transform.validate" => loose(input),
        // «onlyA» is A's items; «changed» is `{a, b, different}` and «onlyB» is B's.
        "transform.compare" => loose(input),
        "logic.merge" => merge(params, input),
        "logic.wait" => match s(params, "mode") {
            // A call's request rides as `call` (`logic::decided_ports`), as the webhook trigger reads it.
            "webhook" => put(
                input,
                "call",
                json!({"method": "POST", "path": "/resume/…", "headers": {}, "query": {}, "body": {}, "receivedAt": "2026-01-01T09:00:00Z"}),
            ),
            // The form's answers ride as `form`, typed by its fields.
            "waitForm" => put(input, "form", crate::flows::form::sample(&crate::flows::form::fields_of(params))),
            _ => input.clone(),
        },
        "logic.approval" => put(input, "approval", json!({"decision": "approved", "by": "desktop", "at": "2026-01-01T09:00:00Z", "comment": ""})),
        "logic.businessHours" => put(input, "businessHours", json!({"inHours": true, "reason": "inHours", "at": "2026-01-01T10:30:00-03:00"})),
        "logic.until" => put(input, "until", until(params)),
        "logic.subflow" => match s(params, "mode") {
            "fire" => input.clone(),
            // Waiting, it gives what the called flow's last node gave: another flow, not known here.
            _ => Out::open(),
        },
        // Both end their branch: they have no output to describe.
        "logic.stop" | "logic.noop" => Out::open(),

        // ------------------------------------------------------------------ items reshaped
        "transform.set" => set(params, input),
        "transform.aggregate" => aggregate(params, input),
        "transform.split" => split(params, input),
        "transform.sql" => sql(params, input),

        // ------------------------------------------------------------------ a value written into the item
        "transform.date" => put(input, &target(params, "target", "date"), date_value(params)),
        "transform.text" => put(input, &target(params, "target", "text"), text_value(params)),
        "transform.number" => put(input, &target(params, "target", "number"), number_value(params)),
        "transform.chatFormat" => {
            let value = if s(params, "chatTarget") == "fmtTeams" {
                json!({"type": "AdaptiveCard", "$schema": "http://adaptivecards.io/schemas/adaptive-card.json", "version": "1.4", "body": []})
            } else {
                json!("*Despliegue* listo en _prod_")
            };
            put(input, &target(params, "target", "text"), value)
        }
        "transform.template" => {
            let field = target(params, "target", "text");
            if s(params, "runFor") == "once" {
                // Once over all the items: one item holding only the text.
                Out::item(at_path_value(&field, json!("Hola Ana")))
            } else {
                put(input, &field, json!("Hola Ana"))
            }
        }
        "transform.json" => {
            let (field, value) = match s(params, "operation") {
                "jsonPath" => ("result", json!([])),
                "jsonDiff" => ("diff", json!([{"path": "estado", "op": "changed", "from": "abierto", "to": "cerrado"}])),
                _ => ("validation", json!({"valid": true, "errors": []})),
            };
            put(input, &target(params, "target", field), value)
        }
        "transform.convert" => convert(params, input),
        "transform.crypto" => {
            let (field, value) = match s(params, "operation") {
                "jwtSign" => ("jwt", json!("eyJhbGciOiJIUzI1NiJ9.e30.…")),
                "jwtVerify" => ("jwt", json!({"valid": true, "error": null, "payload": {}})),
                "encrypt" => ("encrypted", json!("cf1:…")),
                "decrypt" | "base64Decode" => ("text", json!("…texto")),
                "hmac" => ("hmac", json!("5d41402abc4b2a76b9719d911017c592")),
                "uuid" => ("uuid", json!("3f2b8c1e-6d4a-4f7b-9a10-2c5e8d7f1a23")),
                "random" => ("random", json!("9f86d081884c7d65")),
                "base64Encode" => ("base64", json!("aG9sYQ==")),
                _ => ("hash", json!("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824")),
            };
            put(input, &target(params, "target", field), value)
        }
        "transform.compress" => {
            let file = |path: &str, name: &str, extension: Value, is_dir: bool| {
                json!({"path": path, "name": name, "folder": "/tmp/codeflow", "extension": extension, "size": 2048,
                       "isDir": is_dir, "modifiedAt": "2026-01-01T09:00:00Z"})
            };
            match s(params, "operation") {
                "unzip" | "untarGz" => {
                    let mut out = put(input, &target(params, "target", "folder"), file("/tmp/codeflow/reporte", "reporte", Value::Null, true));
                    if let Some(Value::Object(map)) = &mut out.sample {
                        map.insert("files".into(), json!(["/tmp/codeflow/reporte/datos.csv"]));
                    }
                    out
                }
                "gunzip" => put(input, &target(params, "target", "file"), file("/tmp/codeflow/datos.csv", "datos.csv", json!("csv"), false)),
                "gzip" => put(input, &target(params, "target", "file"), file("/tmp/codeflow/datos.csv.gz", "datos.csv.gz", json!("gz"), false)),
                "tarGz" => put(input, &target(params, "target", "file"), file("/tmp/codeflow/reporte.tar.gz", "reporte.tar.gz", json!("gz"), false)),
                _ => put(input, &target(params, "target", "file"), file("/tmp/codeflow/reporte.zip", "reporte.zip", json!("zip"), false)),
            }
        }
        "transform.redact" => match s(params, "reportField").trim() {
            "" => input.clone(),
            // How many of each kind it hid; only the kinds it found are there.
            report => put(input, report, json!({"email": 1})),
        },

        _ => return None,
    })
}

// ----------------------------------------------------------------------------------------- helpers

/// The item it got as an object — what an executor writes into (a non-object item becomes `{}`).
fn base_of(input: &Out) -> Value {
    match &input.sample {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        _ => json!({}),
    }
}

/// `value` written at `path` of the item it got (a dotted path nests, as `set_path` writes it): as
/// closed as that item was.
fn put(input: &Out, path: &str, value: Value) -> Out {
    let mut base = base_of(input);
    set_path(&mut base, path, value);
    Out { sample: Some(base), closed: input.closed && input.sample.is_some() }
}

/// The item it got, said not to be all a reader may find (another output, another input, differs).
fn loose(input: &Out) -> Out {
    Out { sample: input.sample.clone(), closed: false }
}

/// A target field as the executors read it: trimmed, its default when blank.
fn target(params: &Value, key: &str, fallback: &str) -> String {
    match s(params, key).trim() {
        "" => fallback.to_string(),
        field => field.to_string(),
    }
}

/// `{}` with `value` set at `path`.
fn at_path_value(path: &str, value: Value) -> Value {
    let mut out = json!({});
    set_path(&mut out, path, value);
    out
}

fn strings_of(params: &Value, key: &str) -> Vec<String> {
    params
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|f| f.trim().to_string())
        .filter(|f| !f.is_empty())
        .collect()
}

// ------------------------------------------------------------------------------------------- logic

/// Merge, by mode. Only input 1's item is known here (`for_spec` follows the first input), so a
/// mode that brings in another input's items or fields is not closed.
fn merge(params: &Value, input: &Out) -> Out {
    match s(params, "mode") {
        "choose" => match s(params, "choose") {
            "" | "input1" => input.clone(),
            // Another input's items: that parent is not the one described here.
            _ => Out::open(),
        },
        // Appending adds the other inputs' items; by position and by field, their fields.
        _ => loose(input),
    }
}

/// «Esperar hasta que»: what the last attempt saw, by what it checks (`utils::until`).
fn until(params: &Value) -> Value {
    let mut seen = match s(params, "check") {
        "commandUntil" => json!({"exitCode": 0, "output": "ready"}),
        "fileUntil" => json!({"path": "/Users/ana/Descargas/reporte.csv", "exists": true, "size": 2048}),
        "portUntil" => json!({"host": "localhost", "port": 5432, "open": true}),
        "sqlUntil" => json!({"rows": 1, "first": {}}),
        _ => json!({"status": 200, "body": "{\"status\":\"ok\"}"}),
    };
    seen["ok"] = json!(true);
    seen["attempts"] = json!(3);
    seen["elapsedMs"] = json!(10_250);
    seen
}

// --------------------------------------------------------------------------------------- transform

/// «Editar campos»: what it keeps of the item, then what it sets (`transform::set`).
fn set(params: &Value, input: &Out) -> Out {
    let source = base_of(input);
    let known = input.sample.is_some();
    let dotted = params.get("dotNotation").and_then(Value::as_bool).unwrap_or(true);
    let fields = strings_of(params, "fields");
    let (mut base, mut closed) = match s(params, "include") {
        "none" => (json!({}), true),
        "selected" => {
            let mut picked = json!({});
            for field in &fields {
                match get_path(&source, field) {
                    Some(value) => set_path(&mut picked, field, value.clone()),
                    // Not in what is known of the item, which may have it: it is kept when there.
                    None if !input.closed => set_path(&mut picked, field, json!("…")),
                    None => {}
                }
            }
            (picked, true)
        }
        "except" => {
            let mut kept = source;
            for field in &fields {
                remove_path(&mut kept, field);
            }
            (kept, input.closed && known)
        }
        _ => (source, input.closed && known),
    };
    let write = |base: &mut Value, name: &str, value: Value| {
        if dotted {
            set_path(base, name, value);
        } else if let Value::Object(map) = base {
            map.insert(name.to_string(), value);
        }
    };
    match s(params, "mode") {
        "json" => match params.get("json") {
            Some(Value::Object(map)) => {
                if let Value::Object(target) = &mut base {
                    target.extend(map.clone());
                }
            }
            Some(Value::String(written)) if !written.trim_start().starts_with('=') => match serde_json::from_str::<Value>(written) {
                Ok(Value::Object(map)) => {
                    if let Value::Object(target) = &mut base {
                        target.extend(map);
                    }
                }
                Err(_) if written.trim().is_empty() => {}
                // Not an object: the node fails; what it would have given is not known.
                _ => closed = false,
            },
            // An expression: its keys are known when it runs.
            _ => closed = false,
        },
        "rename" => {
            for pair in params.get("renames").and_then(Value::as_array).into_iter().flatten() {
                let from = pair.get("name").and_then(Value::as_str).unwrap_or_default().trim();
                let to = pair.get("value").and_then(Value::as_str).unwrap_or_default().trim();
                if from.is_empty() || to.is_empty() || from == to {
                    continue;
                }
                match get_path(&base, from).cloned() {
                    Some(value) => {
                        remove_path(&mut base, from);
                        write(&mut base, to, value);
                    }
                    // The item may have it, unknown here: when it does, it arrives under its new name.
                    None if !input.closed => write(&mut base, to, json!("…")),
                    None => {}
                }
            }
        }
        _ => {
            for row in params.get("assignments").and_then(Value::as_array).into_iter().flatten() {
                let name = row.get("name").and_then(Value::as_str).unwrap_or_default().trim();
                if name.is_empty() {
                    continue;
                }
                let value = row.get("value").cloned().unwrap_or(Value::Null);
                let sample = match (row.get("type").and_then(Value::as_str).unwrap_or("auto"), &value) {
                    (_, Value::String(text)) if text.starts_with('=') => json!("…"),
                    ("number", _) => json!(0),
                    ("boolean", _) => json!(true),
                    ("array", _) => json!([]),
                    ("object", _) => json!({}),
                    ("string", Value::String(_)) => value,
                    ("string", other) => json!(crate::flows::value::to_text(other)),
                    _ => value,
                };
                write(&mut base, name, sample);
            }
        }
    }
    Out { sample: Some(base), closed }
}

/// «Agrupar» (`transform::aggregate`): items it builds, closed.
fn aggregate(params: &Value, input: &Out) -> Out {
    let destination = target(params, "destination", "data");
    let item = input.sample.clone().map(|item| vec![item]).unwrap_or_default();
    match s(params, "mode") {
        "all" => Out::item(at_path_value(&destination, json!(item))),
        "chunks" => {
            let mut out = json!({"group": 1, "count": 10});
            set_path(&mut out, &destination, json!(item));
            Out::item(out)
        }
        "fields" => {
            let mut out = json!({});
            for field in strings_of(params, "fields") {
                let value = input.sample.as_ref().and_then(|item| get_path(item, &field)).cloned();
                set_path(&mut out, &leaf_name(&field), json!(value.into_iter().collect::<Vec<_>>()));
            }
            Out::item(out)
        }
        _ => {
            let mut out = json!({});
            for field in strings_of(params, "groupBy") {
                let value = input.sample.as_ref().and_then(|item| get_path(item, &field)).cloned().unwrap_or(json!("…"));
                set_path(&mut out, &leaf_name(&field), value);
            }
            for row in params.get("aggregations").and_then(Value::as_array).into_iter().flatten() {
                let op = row.get("op").and_then(Value::as_str).unwrap_or_default();
                let field = row.get("field").and_then(Value::as_str).unwrap_or_default().trim();
                let label = row.get("as").and_then(Value::as_str).unwrap_or_default().trim();
                // The executor's name for an unnamed one: `sum_total`, or the operation alone.
                let label = match (label, field) {
                    ("", "") => op.to_string(),
                    ("", field) => format!("{op}_{}", leaf_name(field)),
                    (label, _) => label.to_string(),
                };
                if label.is_empty() {
                    continue;
                }
                let value = match op {
                    "count" | "countUnique" => json!(3),
                    "sum" | "avg" | "min" | "max" => json!(42.5),
                    "concat" => json!("a, b, c"),
                    "first" | "last" => input.sample.as_ref().and_then(|item| get_path(item, field)).cloned().unwrap_or(json!("…")),
                    _ => json!([]),
                };
                set_path(&mut out, &label, value);
            }
            Out::item(out)
        }
    }
}

/// «Dividir lista» (`transform::split`): one item per entry of `field`.
fn split(params: &Value, input: &Out) -> Out {
    let field = s(params, "field").trim().to_string();
    if field.is_empty() {
        return Out::open();
    }
    let destination = target(params, "destination", &leaf_name(&field));
    // An entry of the list, when the item it got shows one.
    let entry = input.sample.as_ref().and_then(|item| get_path(item, &field)).and_then(|list| match list {
        Value::Array(list) => list.first().cloned(),
        Value::Null => None,
        other => Some(other.clone()),
    });
    if s(params, "include") == "all" {
        let mut base = base_of(input);
        remove_path(&mut base, &field);
        set_path(&mut base, &destination, entry.unwrap_or(json!("…")));
        return Out { sample: Some(base), closed: input.closed && input.sample.is_some() };
    }
    match entry {
        // An object entry is the item; others may differ from the first.
        Some(entry @ Value::Object(_)) => Out { sample: Some(entry), closed: false },
        Some(other) => Out::item(json!({ destination: other })),
        // Entries not shown: objects become the item, anything else `{destination: value}`.
        None => Out::open(),
    }
}

/// SQL over the items: the query run on the item it got, which says the columns it gives. Open when
/// the item is not known, when the query keeps it out (no row to read the columns from), and for a
/// recursive query — this runs whenever the editor looks, with no Stop to end one that never does.
fn sql(params: &Value, input: &Out) -> Out {
    let query = s(params, "itemsQuery");
    let Some(item @ Value::Object(_)) = &input.sample else { return Out::open() };
    if query.trim().is_empty() || query.to_ascii_lowercase().contains("recursive") {
        return Out::open();
    }
    match crate::flows::nodes::utils::query_items_watched(std::slice::from_ref(item), query, None) {
        Ok(rows) => match rows.into_iter().next() {
            Some(row) => Out { sample: Some(row), closed: input.closed },
            None => Out::open(),
        },
        Err(_) => Out::open(),
    }
}

/// «Convertir» (`formats::convert`).
fn convert(params: &Value, input: &Out) -> Out {
    let operation = s(params, "operation");
    let all_items = params.get("allItems").and_then(Value::as_bool).unwrap_or(false);
    match operation {
        "toCsv" if all_items => {
            let mut out = at_path_value(&target(params, "target", "csv"), json!("id,nombre\n1,Ana\n"));
            if let Value::Object(map) = &mut out {
                map.insert("rows".into(), json!(1));
            }
            Out::item(out)
        }
        "toCsv" => put(input, &target(params, "target", "csv"), json!("id,nombre\n1,Ana\n")),
        // One item per row, its keys the CSV's header: in the text, not known before it runs.
        "fromCsv" => Out::open(),
        // What the text holds is not known; the field it lands in is.
        "fromXml" | "fromYaml" | "fromJsonText" => put(input, &target(params, "target", "data"), json!({})),
        "toXml" => put(input, &target(params, "target", "xml"), json!("<root>…</root>")),
        "toYaml" => put(input, &target(params, "target", "yaml"), json!("clave: valor\n")),
        "markdownToHtml" => put(input, &target(params, "target", "html"), json!("<p>…</p>")),
        _ => put(input, &target(params, "target", "json"), json!("{\"id\":1}")),
    }
}

fn date_value(params: &Value) -> Value {
    match s(params, "operation") {
        "diff" | "businessDaysBetween" => json!(3),
        "isBusinessDay" => json!(true),
        "extract" => match s(params, "part") {
            "monthName" => json!("January"),
            "weekdayName" => json!("Monday"),
            _ => json!(2026),
        },
        _ => match s(params, "format") {
            "date" => json!("2026-01-15"),
            "unixMillis" => json!(1_768_478_400_000u64),
            "unixSeconds" => json!(1_768_478_400u64),
            "sql" => json!("2026-01-15 09:00:00.000"),
            "http" => json!("Thu, 15 Jan 2026 12:00:00 GMT"),
            "relative" => json!("in 3 days"),
            "custom" => json!("2026-01-15 09:00"),
            _ => json!("2026-01-15T09:00:00.000-03:00"),
        },
    }
}

fn text_value(params: &Value) -> Value {
    match s(params, "operation") {
        "extract" if params.get("allMatches").and_then(Value::as_bool) == Some(true) => json!(["123", "456"]),
        "extract" => json!("123"),
        "split" => json!(["uno", "dos"]),
        "length" => json!(42),
        "textDiff" if s(params, "diffFormat") == "lineChanges" => json!({"changed": true, "added": 1, "removed": 1, "changes": []}),
        "textDiff" => json!({"changed": true, "added": 1, "removed": 1, "diff": "-antes\n+después"}),
        _ => json!("…texto"),
    }
}

fn number_value(params: &Value) -> Value {
    match s(params, "numberOp") {
        "numParse" | "numRound" | "numConvert" | "numPercent" => json!(1234.5),
        "numRandom" if params.get("integerOnly").and_then(Value::as_bool) != Some(false) => json!(42),
        "numRandom" => json!(42.7),
        "numBytes" => json!("1,2 MB"),
        _ => match s(params, "numStyle") {
            "styleCurrency" => json!("$1.235"),
            "stylePercent" => json!("12%"),
            _ => json!("1.234,5"),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::super::of as out_of;
    use super::*;

    fn closed(sample: Value) -> Out {
        Out::item(sample)
    }

    fn sample(out: &Out) -> &Value {
        out.sample.as_ref().expect("a sample")
    }

    #[test]
    fn pass_through_keeps_what_it_got() {
        let input = closed(json!({"id": 1}));
        for type_id in ["logic.if", "logic.switch", "transform.filter", "transform.sort", "transform.dedupe", "transform.limit", "transform.changes"] {
            assert_eq!(out_of(type_id, &json!({}), &input), input, "{type_id}");
        }
        // Another output, or another input, has another shape: same sample, not closed.
        for type_id in ["logic.loop", "transform.validate", "transform.compare"] {
            let out = out_of(type_id, &json!({}), &input);
            assert_eq!(out.sample, input.sample, "{type_id}");
            assert!(!out.closed, "{type_id}");
        }
    }

    #[test]
    fn merge_is_closed_only_when_it_chooses_input_one() {
        let input = closed(json!({"id": 1}));
        assert!(!out_of("logic.merge", &json!({}), &input).closed, "appending adds input 2's items");
        assert!(!out_of("logic.merge", &json!({"mode": "field", "field1": "id"}), &input).closed);
        assert_eq!(out_of("logic.merge", &json!({"mode": "choose"}), &input), input);
        assert_eq!(out_of("logic.merge", &json!({"mode": "choose", "choose": "input2"}), &input), Out::open());
    }

    #[test]
    fn waits_add_the_call_or_the_form() {
        let input = closed(json!({"id": 1}));
        assert_eq!(out_of("logic.wait", &json!({}), &input), input);
        let call = out_of("logic.wait", &json!({"mode": "webhook"}), &input);
        assert!(sample(&call)["call"].get("body").is_some() && sample(&call)["id"] == json!(1));
        let form = out_of("logic.wait", &json!({"mode": "waitForm", "fields": [{"name": "motivo", "label": "Motivo", "type": "text"}]}), &input);
        assert!(sample(&form)["form"].get("motivo").is_some(), "{form:?}");
        let until = out_of("logic.until", &json!({"check": "portUntil"}), &input);
        assert_eq!(sample(&until)["until"]["open"], json!(true));
        assert!(until.closed);
        assert_eq!(out_of("logic.subflow", &json!({}), &input), Out::open());
        assert_eq!(out_of("logic.subflow", &json!({"mode": "fire"}), &input), input);
    }

    #[test]
    fn set_follows_dot_notation_and_its_include() {
        let input = closed(json!({"cliente": {"nombre": "Ana", "rut": "1-9"}, "total": 10}));
        let dotted = out_of("transform.set", &json!({"assignments": [{"name": "cliente.email", "type": "string", "value": "a@b.c"}]}), &input);
        assert_eq!(sample(&dotted)["cliente"], json!({"nombre": "Ana", "rut": "1-9", "email": "a@b.c"}), "a dotted name writes into the object");
        let flat = out_of("transform.set", &json!({"dotNotation": false, "assignments": [{"name": "cliente.email", "value": "x"}]}), &input);
        assert_eq!(sample(&flat)["cliente.email"], json!("x"));
        let picked = out_of("transform.set", &json!({"include": "selected", "fields": ["cliente.nombre"]}), &input);
        assert_eq!(sample(&picked), &json!({"cliente": {"nombre": "Ana"}}));
        let renamed = out_of("transform.set", &json!({"mode": "rename", "renames": [{"name": "total", "value": "monto"}]}), &input);
        assert!(sample(&renamed).get("total").is_none() && sample(&renamed)["monto"] == json!(10));
        let expr = out_of("transform.set", &json!({"mode": "json", "json": "={{ $json }}"}), &input);
        assert!(!expr.closed);
        let written = out_of("transform.set", &json!({"mode": "json", "json": "{\"nuevo\": 1}"}), &input);
        assert!(written.closed && sample(&written)["nuevo"] == json!(1));
    }

    #[test]
    fn aggregate_names_what_it_builds() {
        let input = closed(json!({"cliente": {"region": "Sur"}, "total": 10}));
        let summary = out_of(
            "transform.aggregate",
            &json!({"groupBy": ["cliente.region"], "aggregations": [{"op": "sum", "field": "total", "as": ""}, {"op": "count", "field": "", "as": "n"}]}),
            &input,
        );
        assert_eq!(sample(&summary), &json!({"region": "Sur", "sum_total": 42.5, "n": 3}));
        let chunks = out_of("transform.aggregate", &json!({"mode": "chunks"}), &input);
        assert!(sample(&chunks).get("group").is_some() && sample(&chunks).get("count").is_some() && sample(&chunks)["data"].is_array());
        let fields = out_of("transform.aggregate", &json!({"mode": "fields", "fields": ["cliente.region"]}), &input);
        assert_eq!(sample(&fields), &json!({"region": ["Sur"]}));
    }

    #[test]
    fn split_gives_an_entry() {
        let input = closed(json!({"pedido": 7, "lineas": [{"sku": "A1", "qty": 2}]}));
        let alone = out_of("transform.split", &json!({"field": "lineas"}), &input);
        assert_eq!(sample(&alone), &json!({"sku": "A1", "qty": 2}));
        let kept = out_of("transform.split", &json!({"field": "lineas", "include": "all", "destination": "linea"}), &input);
        assert_eq!(sample(&kept), &json!({"pedido": 7, "linea": {"sku": "A1", "qty": 2}}));
        let tags = out_of("transform.split", &json!({"field": "tags"}), &closed(json!({"tags": ["a", "b"]})));
        assert_eq!(tags, Out::item(json!({"tags": "a"})));
        assert_eq!(out_of("transform.split", &json!({"field": "x"}), &Out::open()), Out::open());
    }

    #[test]
    fn values_land_in_their_target() {
        let input = closed(json!({"fecha": "2026-01-15"}));
        let date = out_of("transform.date", &json!({"format": "unixSeconds"}), &input);
        assert!(sample(&date)["date"].is_number() && date.closed);
        let nested = out_of("transform.date", &json!({"operation": "isBusinessDay", "target": "meta.habil"}), &input);
        assert_eq!(sample(&nested)["meta"]["habil"], json!(true));
        let length = out_of("transform.text", &json!({"operation": "length", "target": "largo"}), &input);
        assert_eq!(sample(&length)["largo"], json!(42));
        let json_tool = out_of("transform.json", &json!({"operation": "jsonPath"}), &input);
        assert!(sample(&json_tool)["result"].is_array());
        let hmac = out_of("transform.crypto", &json!({"operation": "hmac"}), &input);
        assert!(sample(&hmac).get("hmac").is_some());
        let teams = out_of("transform.chatFormat", &json!({"chatTarget": "fmtTeams"}), &input);
        assert_eq!(sample(&teams)["text"]["type"], json!("AdaptiveCard"));
        let once = out_of("transform.template", &json!({"runFor": "once"}), &input);
        assert_eq!(once, Out::item(json!({"text": "Hola Ana"})));
        let csv = out_of("transform.convert", &json!({}), &input);
        assert_eq!(csv, Out::item(json!({"csv": "id,nombre\n1,Ana\n", "rows": 1})), "toCsv over all items is one item");
        assert_eq!(out_of("transform.convert", &json!({"operation": "fromCsv"}), &input), Out::open());
        let unzipped = out_of("transform.compress", &json!({"operation": "unzip"}), &input);
        assert!(sample(&unzipped)["folder"]["isDir"] == json!(true) && sample(&unzipped)["files"].is_array());
        assert_eq!(out_of("transform.redact", &json!({}), &input), input);
        assert!(sample(&out_of("transform.redact", &json!({"reportField": "_redacted"}), &input)).get("_redacted").is_some());
    }

    #[test]
    fn sql_reads_its_columns_off_the_item() {
        let input = closed(json!({"region": "Sur", "total": 10}));
        let all = out_of("transform.sql", &json!({}), &input);
        assert_eq!(all, Out::item(json!({"region": "Sur", "total": 10})));
        let grouped = out_of("transform.sql", &json!({"itemsQuery": "SELECT region, SUM(total) AS suma FROM items GROUP BY region"}), &input);
        assert_eq!(sample(&grouped), &json!({"region": "Sur", "suma": 10}));
        assert_eq!(out_of("transform.sql", &json!({"itemsQuery": "SELECT * FROM items WHERE total > 99"}), &input), Out::open());
        assert_eq!(out_of("transform.sql", &json!({"itemsQuery": "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT x FROM n"}), &input), Out::open());
        assert_eq!(out_of("transform.sql", &json!({}), &Out::open()), Out::open());
    }
}
