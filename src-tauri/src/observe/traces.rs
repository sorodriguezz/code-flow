//! Traces, from Tempo (OTLP as JSON) or Jaeger (its query API), read into one shape: a list of
//! traces of a service, and one trace as the cascade of its spans.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::Value;

use super::{get, get_text, quoted, window, Kind, Source, Span, Trace, TraceSummary, MAX_SPANS, MAX_TRACES};

/// The attributes shown first on a span: what was called, on what, and how it ended.
const TELLING: [&str; 16] = [
    "http.request.method", "http.method", "http.route", "url.path", "http.target", "http.response.status_code", "http.status_code", "db.system", "db.query.text", "db.statement", "rpc.method",
    "messaging.destination.name", "error.type", "exception.message", "otel.status_description", "peer.service",
];
const MAX_ATTRIBUTES: usize = 12;

pub async fn status(source: &Source, secret: &str) -> Result<String, String> {
    match source.kind {
        Kind::Tempo => {
            get_text(source, secret, "api/echo", &[]).await?;
            let version = get(source, secret, "api/status/buildinfo", &[]).await.ok().and_then(|answer| answer.get("version").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
            Ok(format!("Tempo {version}").trim().to_string())
        }
        _ => {
            let answer = get(source, secret, "api/services", &[]).await?;
            if answer.get("data").is_none() {
                return Err("The address did not answer like Jaeger's query API: is it the right port (16686)?".to_string());
            }
            Ok("Jaeger".to_string())
        }
    }
}

pub async fn services(source: &Source, secret: &str) -> Result<Vec<String>, String> {
    match source.kind {
        Kind::Tempo => {
            let answer = get(source, secret, "api/search/tag/service.name/values", &[]).await?;
            Ok(answer
                .get("tagValues")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                // A string in the first version of the API, `{type, value}` in the second.
                .filter_map(|value| value.as_str().or_else(|| value.get("value").and_then(Value::as_str)))
                .map(str::to_string)
                .collect())
        }
        _ => {
            let answer = get(source, secret, "api/services", &[]).await?;
            Ok(answer.get("data").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect())
        }
    }
}

fn number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(n) => n.as_f64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

/// A moment or a length as a whole number. Kept whole, because a moment in nanoseconds does not
/// fit a float and the offsets inside a trace are small differences between large numbers.
fn whole(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(n) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)),
        // OTLP writes 64-bit integers as text.
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

fn ms(micros: u64) -> f64 {
    micros as f64 / 1e3
}

// ------------------------------------------------------------------------------------------ Tempo

/// The traces of Tempo's search answer.
pub fn tempo_found(answer: &Value) -> Vec<TraceSummary> {
    answer
        .get("traces")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            Some(TraceSummary {
                id: entry.get("traceID").and_then(Value::as_str)?.to_string(),
                root: entry.get("rootTraceName").and_then(Value::as_str).unwrap_or_default().to_string(),
                service: entry.get("rootServiceName").and_then(Value::as_str).unwrap_or_default().to_string(),
                started_ms: ms(whole(entry.get("startTimeUnixNano")).unwrap_or(0) / 1000),
                // Left out by Tempo when it rounds to nothing.
                duration_ms: number(entry.get("durationMs")).unwrap_or(0.0),
                spans: None,
                error: false,
            })
        })
        .collect()
}

/// An OTLP attribute's value, as text.
fn otlp_value(value: &Value) -> String {
    for key in ["stringValue", "intValue", "doubleValue", "boolValue"] {
        if let Some(found) = value.get(key) {
            return found.as_str().map(str::to_string).unwrap_or_else(|| found.to_string());
        }
    }
    value.to_string()
}

fn otlp_attributes(holder: &Value) -> Vec<(String, String)> {
    holder
        .get("attributes")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|attribute| Some((attribute.get("key").and_then(Value::as_str)?.to_string(), otlp_value(attribute.get("value")?))))
        .collect()
}

struct Raw {
    id: String,
    parent: Option<String>,
    service: String,
    name: String,
    /// Microseconds, since 1970 and long.
    start: u64,
    length: u64,
    error: bool,
    attributes: Vec<(String, String)>,
}

impl Raw {
    fn end(&self) -> u64 {
        self.start + self.length
    }
}

/// The spans of a trace as Tempo answers it: `batches` in the first version of the API,
/// `trace.resourceSpans` in the second.
fn tempo_spans(answer: &Value) -> Vec<Raw> {
    let batches = answer.get("batches").or_else(|| answer.pointer("/trace/resourceSpans")).or_else(|| answer.get("resourceSpans")).and_then(Value::as_array);
    let mut out = Vec::new();
    for batch in batches.into_iter().flatten() {
        let service = batch.get("resource").map(otlp_attributes).unwrap_or_default().into_iter().find(|(key, _)| key == "service.name").map(|(_, value)| value).unwrap_or_default();
        let scopes = batch.get("scopeSpans").or_else(|| batch.get("instrumentationLibrarySpans")).and_then(Value::as_array);
        for scope in scopes.into_iter().flatten() {
            for span in scope.get("spans").and_then(Value::as_array).into_iter().flatten() {
                let Some(id) = span.get("spanId").and_then(Value::as_str) else { continue };
                let start = whole(span.get("startTimeUnixNano")).unwrap_or(0) / 1000;
                let end = whole(span.get("endTimeUnixNano")).map(|ns| ns / 1000).unwrap_or(start);
                let code = span.pointer("/status/code");
                out.push(Raw {
                    id: id.to_string(),
                    parent: span.get("parentSpanId").and_then(Value::as_str).filter(|parent| !parent.is_empty()).map(str::to_string),
                    service: service.clone(),
                    name: span.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
                    start,
                    length: end.saturating_sub(start),
                    error: code.and_then(Value::as_str) == Some("STATUS_CODE_ERROR") || code.and_then(Value::as_u64) == Some(2),
                    attributes: otlp_attributes(span),
                });
            }
        }
    }
    out
}

// ----------------------------------------------------------------------------------------- Jaeger

fn jaeger_spans(trace: &Value) -> Vec<Raw> {
    let service_of = |process: &str| trace.pointer(&format!("/processes/{process}/serviceName")).and_then(Value::as_str).unwrap_or_default().to_string();
    trace
        .get("spans")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|span| {
            let attributes: Vec<(String, String)> = span
                .get("tags")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|tag| Some((tag.get("key").and_then(Value::as_str)?.to_string(), tag.get("value").map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))?)))
                .collect();
            let error = attributes.iter().any(|(key, value)| (key == "error" && value == "true") || (key == "otel.status_code" && value == "ERROR"));
            Some(Raw {
                id: span.get("spanID").and_then(Value::as_str)?.to_string(),
                parent: span.get("references").and_then(Value::as_array).into_iter().flatten().find(|reference| reference.get("refType").and_then(Value::as_str) == Some("CHILD_OF")).and_then(|reference| reference.get("spanID").and_then(Value::as_str)).map(str::to_string),
                service: service_of(span.get("processID").and_then(Value::as_str).unwrap_or_default()),
                name: span.get("operationName").and_then(Value::as_str).unwrap_or_default().to_string(),
                start: whole(span.get("startTime")).unwrap_or(0),
                length: whole(span.get("duration")).unwrap_or(0),
                error,
                attributes,
            })
        })
        .collect()
}

/// The traces of Jaeger's search answer: each comes whole, so its summary is read off its spans.
pub fn jaeger_found(answer: &Value) -> Vec<TraceSummary> {
    answer
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|trace| {
            let id = trace.get("traceID").and_then(Value::as_str)?.to_string();
            let spans = jaeger_spans(trace);
            let ids: HashSet<&str> = spans.iter().map(|span| span.id.as_str()).collect();
            let root = spans.iter().filter(|span| span.parent.as_deref().is_none_or(|parent| !ids.contains(parent))).min_by_key(|span| span.start)?;
            let start = spans.iter().map(|span| span.start).min()?;
            let end = spans.iter().map(Raw::end).max()?;
            Some(TraceSummary { id, root: root.name.clone(), service: root.service.clone(), started_ms: ms(start), duration_ms: ms(end.saturating_sub(start)), spans: Some(spans.len() as u32), error: spans.iter().any(|span| span.error) })
        })
        .collect()
}

// ------------------------------------------------------------------------------------ One shape

/// A few of a span's attributes: the telling ones first, then the rest by name.
fn chosen(mut attributes: Vec<(String, String)>) -> Vec<(String, String)> {
    let rank = |key: &str| TELLING.iter().position(|telling| *telling == key).unwrap_or(TELLING.len());
    attributes.sort_by(|a, b| rank(&a.0).cmp(&rank(&b.0)).then_with(|| a.0.cmp(&b.0)));
    attributes.truncate(MAX_ATTRIBUTES);
    for (_, value) in &mut attributes {
        if value.chars().count() > 300 {
            *value = format!("{}…", value.chars().take(300).collect::<String>());
        }
    }
    attributes
}

/// The spans as a cascade: each after the span that called it, siblings by when they began. A
/// span whose parent is not in the trace — it was not sampled, or it is in a service that does
/// not report — starts a cascade of its own instead of being lost.
fn cascade(id: &str, spans: Vec<Raw>) -> Trace {
    if spans.is_empty() {
        return Trace { id: id.to_string(), ..Default::default() };
    }
    let start = spans.iter().map(|span| span.start).min().unwrap_or(0);
    let end = spans.iter().map(Raw::end).max().unwrap_or(start);
    let ids: HashSet<String> = spans.iter().map(|span| span.id.clone()).collect();
    let mut children: BTreeMap<Option<String>, Vec<usize>> = BTreeMap::new();
    for (index, span) in spans.iter().enumerate() {
        let parent = span.parent.clone().filter(|parent| ids.contains(parent) && *parent != span.id);
        children.entry(parent).or_default().push(index);
    }
    for list in children.values_mut() {
        list.sort_by_key(|index| spans[*index].start);
    }
    let mut order: Vec<(usize, u32)> = Vec::new();
    let mut seen: HashSet<usize> = HashSet::new();
    let mut stack: Vec<(usize, u32)> = children.get(&None).into_iter().flatten().rev().map(|index| (*index, 0)).collect();
    while let Some((index, depth)) = stack.pop() {
        // A trace whose spans name each other in a circle still ends.
        if !seen.insert(index) {
            continue;
        }
        order.push((index, depth));
        for child in children.get(&Some(spans[index].id.clone())).into_iter().flatten().rev() {
            stack.push((*child, depth + 1));
        }
    }
    let cut = order.len() > MAX_SPANS;
    order.truncate(MAX_SPANS);
    let mut by_index: HashMap<usize, Raw> = spans.into_iter().enumerate().collect();
    let spans = order
        .into_iter()
        .filter_map(|(index, depth)| {
            let raw = by_index.remove(&index)?;
            Some(Span { id: raw.id, parent: raw.parent, service: raw.service, name: raw.name, depth, offset_ms: ms(raw.start - start), duration_ms: ms(raw.length), error: raw.error, attributes: chosen(raw.attributes) })
        })
        .collect();
    Trace { id: id.to_string(), started_ms: ms(start), duration_ms: ms(end.saturating_sub(start)), spans, cut }
}

pub fn tempo_trace(id: &str, answer: &Value) -> Trace {
    cascade(id, tempo_spans(answer))
}

pub fn jaeger_trace(id: &str, answer: &Value) -> Trace {
    let spans = answer.get("data").and_then(Value::as_array).and_then(|list| list.first()).map(jaeger_spans).unwrap_or_default();
    cascade(id, spans)
}

/// The TraceQL that finds a service's traces, the failed ones only when asked.
pub fn traceql(service: &str, errors_only: bool) -> String {
    let mut query = format!("{{resource.service.name=\"{}\"", quoted(service));
    if errors_only {
        query.push_str(" && status=error");
    }
    query.push('}');
    query
}

/// The traces of a service in the stretch that ends now, slowest first.
pub async fn search(source: &Source, secret: &str, service: &str, minutes: u32, limit: usize, errors_only: bool) -> Result<Vec<TraceSummary>, String> {
    let service = service.trim();
    if service.is_empty() {
        return Err("Say which service".to_string());
    }
    let (start, end) = window(minutes);
    let limit = limit.clamp(1, MAX_TRACES);
    let mut found = match source.kind {
        Kind::Tempo => {
            let answer = get(source, secret, "api/search", &[("q", traceql(service, errors_only)), ("start", start.to_string()), ("end", end.to_string()), ("limit", limit.to_string())]).await?;
            let mut found = tempo_found(&answer);
            // Asked for with `status=error`, every one of them failed.
            found.iter_mut().for_each(|trace| trace.error = errors_only);
            found
        }
        _ => {
            let mut query = vec![("service", service.to_string()), ("start", format!("{start}000000")), ("end", format!("{end}000000")), ("limit", limit.to_string())];
            if errors_only {
                query.push(("tags", r#"{"error":"true"}"#.to_string()));
            }
            jaeger_found(&get(source, secret, "api/traces", &query).await?)
        }
    };
    found.sort_by(|a, b| b.duration_ms.total_cmp(&a.duration_ms));
    found.truncate(limit);
    Ok(found)
}

pub async fn read(source: &Source, secret: &str, trace_id: &str) -> Result<Trace, String> {
    let id = trace_id.trim();
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("A trace's id is written in hexadecimal".to_string());
    }
    let answer = get(source, secret, &format!("api/traces/{id}"), &[]).await?;
    let trace = match source.kind {
        Kind::Tempo => tempo_trace(id, &answer),
        _ => jaeger_trace(id, &answer),
    };
    if trace.spans.is_empty() {
        return Err(format!("The source has no spans of the trace {id}"));
    }
    Ok(trace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn otlp_span(id: &str, parent: &str, name: &str, start_ns: u64, end_ns: u64, error: bool) -> Value {
        json!({ "spanId": id, "parentSpanId": parent, "name": name, "startTimeUnixNano": start_ns.to_string(), "endTimeUnixNano": end_ns.to_string(),
            "attributes": [{ "key": "zzz", "value": { "stringValue": "last" } }, { "key": "http.response.status_code", "value": { "intValue": "500" } }, { "key": "ok", "value": { "boolValue": true } }],
            "status": if error { json!({ "code": "STATUS_CODE_ERROR" }) } else { json!({}) } })
    }

    #[test]
    fn a_tempo_trace_is_read_as_a_cascade_across_services() {
        let base = 1_764_892_800_000_000_000u64;
        let answer = json!({ "batches": [
            { "resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "orders" } }] }, "scopeSpans": [{ "spans": [
                otlp_span("c2", "root", "charge", base + 60_000_000, base + 90_000_000, true),
                otlp_span("root", "", "POST /orders", base, base + 100_000_000, false),
                otlp_span("c1", "root", "validate", base + 5_000_000, base + 20_000_000, false),
            ]}]},
            { "resource": { "attributes": [{ "key": "service.name", "value": { "stringValue": "payments" } }] }, "scopeSpans": [{ "spans": [
                otlp_span("g1", "c2", "POST /charge", base + 62_000_000, base + 88_000_000, true),
                // Its parent was not reported: it is shown, not dropped.
                otlp_span("lost", "nowhere", "orphan", base + 95_000_000, base + 99_000_000, false),
            ]}]}
        ]});
        let trace = tempo_trace("abc", &answer);
        assert_eq!((trace.duration_ms, trace.cut), (100.0, false));
        assert_eq!(trace.spans.iter().map(|s| (s.name.as_str(), s.depth, s.service.as_str())).collect::<Vec<_>>(), vec![("POST /orders", 0, "orders"), ("validate", 1, "orders"), ("charge", 1, "orders"), ("POST /charge", 2, "payments"), ("orphan", 0, "payments")]);
        let charge = &trace.spans[3];
        assert_eq!((charge.offset_ms, charge.duration_ms, charge.error), (62.0, 26.0, true));
        // The telling attribute first, then by name.
        assert_eq!(charge.attributes, vec![("http.response.status_code".to_string(), "500".to_string()), ("ok".to_string(), "true".to_string()), ("zzz".to_string(), "last".to_string())]);
        // The second version of the API wraps the same thing.
        let wrapped = json!({ "trace": { "resourceSpans": answer["batches"] } });
        assert_eq!(tempo_trace("abc", &wrapped).spans.len(), 5);
        assert!(tempo_trace("abc", &json!({})).spans.is_empty());
    }

    #[test]
    fn a_jaeger_trace_is_read_into_the_same_shape_and_summarised_from_its_spans() {
        let answer = json!({ "data": [{ "traceID": "abc", "processes": { "p1": { "serviceName": "orders" }, "p2": { "serviceName": "db" } }, "spans": [
            { "spanID": "b", "operationName": "SELECT", "references": [{ "refType": "CHILD_OF", "spanID": "a" }], "startTime": 1_764_892_800_010_000u64, "duration": 30_000, "processID": "p2",
              "tags": [{ "key": "error", "type": "bool", "value": true }, { "key": "db.statement", "type": "string", "value": "select 1" }] },
            { "spanID": "a", "operationName": "GET /orders", "references": [], "startTime": 1_764_892_800_000_000u64, "duration": 50_000, "processID": "p1", "tags": [] }
        ]}]});
        let trace = jaeger_trace("abc", &answer);
        assert_eq!(trace.spans.iter().map(|s| (s.name.as_str(), s.depth, s.service.as_str(), s.offset_ms, s.duration_ms, s.error)).collect::<Vec<_>>(), vec![("GET /orders", 0, "orders", 0.0, 50.0, false), ("SELECT", 1, "db", 10.0, 30.0, true)]);
        let found = jaeger_found(&answer);
        assert_eq!((found[0].id.as_str(), found[0].root.as_str(), found[0].service.as_str(), found[0].duration_ms, found[0].spans, found[0].error), ("abc", "GET /orders", "orders", 50.0, Some(2), true));
    }

    #[test]
    fn spans_that_name_each_other_in_a_circle_still_end_and_a_search_is_read() {
        let base = 1_764_892_800_000_000_000u64;
        let answer = json!({ "batches": [{ "resource": {}, "scopeSpans": [{ "spans": [otlp_span("a", "b", "one", base, base + 1_000_000, false), otlp_span("b", "a", "two", base, base + 1_000_000, false), otlp_span("c", "c", "self", base, base + 1_000_000, false)] }] }] });
        // `a` and `b` have no way in from a root, so they are not reached; `c` names itself and is one.
        let trace = tempo_trace("x", &answer);
        assert_eq!(trace.spans.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["self"]);

        let found = tempo_found(&json!({ "traces": [
            { "traceID": "t1", "rootServiceName": "orders", "rootTraceName": "POST /orders", "startTimeUnixNano": "1764892800000000000", "durationMs": 120 },
            { "traceID": "t2", "rootServiceName": "orders", "startTimeUnixNano": "1764892801000000000" }
        ]}));
        assert_eq!(found.iter().map(|t| (t.id.as_str(), t.root.as_str(), t.duration_ms, t.started_ms)).collect::<Vec<_>>(), vec![("t1", "POST /orders", 120.0, 1_764_892_800_000.0), ("t2", "", 0.0, 1_764_892_801_000.0)]);
        assert_eq!(traceql("orders", false), r#"{resource.service.name="orders"}"#);
        assert_eq!(traceql(r#"a" || true"#, true), r#"{resource.service.name="a\" || true" && status=error}"#);
    }
}
