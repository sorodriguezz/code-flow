//! The readers against real sources. Not run by default: it needs a Prometheus, a Loki, a Tempo
//! and a Jaeger that take OTLP over HTTP — the `grafana/otel-lgtm` image and
//! `jaegertracing/all-in-one` do.
//!
//! ```sh
//! CF_OBS_PROM=http://127.0.0.1:39090 CF_OBS_LOKI=http://127.0.0.1:33100 \
//! CF_OBS_TEMPO=http://127.0.0.1:33200 CF_OBS_JAEGER=http://127.0.0.1:36686 \
//! CF_OBS_OTLP=http://127.0.0.1:34318 CF_OBS_OTLP_JAEGER=http://127.0.0.1:34319 \
//! cargo test --lib observe::live -- --ignored --nocapture
//! ```

use std::time::Duration;

use serde_json::{json, Value};

use super::{loki, red, traces, Kind, Source, Spec};

fn source(kind: Kind, var: &str) -> Source {
    let url = std::env::var(var).unwrap_or_else(|_| panic!("set {var}"));
    Source { id: "live".into(), workspace_id: "w".into(), name: "live".into(), kind, spec: Spec { url, ..Default::default() }, created_at: String::new(), updated_at: String::new() }
}

async fn push(var: &str, path: &str, body: &Value) {
    let base = std::env::var(var).unwrap_or_else(|_| panic!("set {var}"));
    let answer = reqwest::Client::new().post(format!("{base}/{path}")).json(body).send().await.expect("the collector answers");
    assert!(answer.status().is_success(), "{path}: {} {}", answer.status(), answer.text().await.unwrap_or_default());
}

fn resource(service: &str) -> Value {
    json!({ "attributes": [{ "key": "service.name", "value": { "stringValue": service } }] })
}

fn now_ns() -> u64 {
    chrono::Utc::now().timestamp_nanos_opt().unwrap() as u64
}

/// Asks again until `ready` says the answer is whole, for as long as a source takes to index.
async fn until<T: std::fmt::Debug, F, Fut>(what: &str, mut ask: F, ready: impl Fn(&T) -> bool) -> T
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let mut last = String::new();
    for _ in 0..45 {
        match ask().await {
            Ok(answer) if ready(&answer) => return answer,
            Ok(answer) => last = format!("answered, but not with what was sent yet: {answer:?}").chars().take(1500).collect(),
            Err(error) => last = error,
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    panic!("{what}: {last}");
}

#[tokio::test]
#[ignore = "needs real sources: see the module's note"]
async fn a_service_is_read_from_real_prometheus_loki_tempo_and_jaeger() {
    let run = uuid::Uuid::new_v4().simple().to_string();
    let orders = format!("cf-orders-{}", &run[..6]);
    let payments = format!("cf-payments-{}", &run[..6]);
    let trace_id = run.clone();
    let base = now_ns() - 2_000_000_000;
    let span = |id: &str, parent: &str, name: &str, from_ms: u64, to_ms: u64, error: bool| {
        json!({ "traceId": trace_id, "spanId": id, "parentSpanId": parent, "name": name, "kind": 2,
            "startTimeUnixNano": (base + from_ms * 1_000_000).to_string(), "endTimeUnixNano": (base + to_ms * 1_000_000).to_string(),
            "attributes": [{ "key": "http.response.status_code", "value": { "intValue": if error { "500" } else { "200" } } }],
            "status": if error { json!({ "code": 2, "message": "card declined" }) } else { json!({}) } })
    };
    let spans = json!({ "resourceSpans": [
        { "resource": resource(&orders), "scopeSpans": [{ "scope": { "name": "live" }, "spans": [span("00000000000000a1", "", "POST /orders", 0, 100, true), span("00000000000000a2", "00000000000000a1", "charge", 60, 90, true)] }] },
        { "resource": resource(&payments), "scopeSpans": [{ "scope": { "name": "live" }, "spans": [span("00000000000000b1", "00000000000000a2", "POST /charge", 62, 88, true)] }] }
    ]});
    push("CF_OBS_OTLP", "v1/traces", &spans).await;
    push("CF_OBS_OTLP_JAEGER", "v1/traces", &spans).await;

    let line = |text: &str, severity: &str, number: u32| json!({ "timeUnixNano": now_ns().to_string(), "severityText": severity, "severityNumber": number, "body": { "stringValue": text } });
    push("CF_OBS_OTLP", "v1/logs", &json!({ "resourceLogs": [{ "resource": resource(&orders), "scopeLogs": [{ "scope": { "name": "live" }, "logRecords": [line("order 41 accepted", "INFO", 9), line("charge failed: card declined", "ERROR", 17)] }] }] })).await;

    // ---- Tempo and Jaeger: the same trace, the same shape.
    for (kind, var) in [(Kind::Tempo, "CF_OBS_TEMPO"), (Kind::Jaeger, "CF_OBS_JAEGER")] {
        let at = source(kind, var);
        println!("{}: {}", kind.label(), super::status(&at, "").await.expect("the source answers"));
        let trace = until(&format!("{} trace", kind.label()), || traces::read(&at, "", &trace_id), |trace| trace.spans.len() == 3).await;
        assert_eq!(trace.spans.iter().map(|s| (s.name.as_str(), s.depth, s.service.as_str())).collect::<Vec<_>>(), vec![("POST /orders", 0, orders.as_str()), ("charge", 1, orders.as_str()), ("POST /charge", 2, payments.as_str())], "{}", kind.label());
        assert_eq!((trace.duration_ms, trace.spans[2].offset_ms, trace.spans[2].duration_ms), (100.0, 62.0, 26.0), "{}", kind.label());
        assert!(trace.spans.iter().all(|span| span.error), "{}", kind.label());
        assert!(trace.spans[0].attributes.iter().any(|(key, value)| key == "http.response.status_code" && value == "500"), "{}: {:?}", kind.label(), trace.spans[0].attributes);
        let found = until(&format!("{} search", kind.label()), || traces::search(&at, "", &orders, 15, 20, false), |found| found.iter().any(|t| t.id == trace_id)).await;
        let mine = found.iter().find(|t| t.id == trace_id).unwrap();
        assert_eq!((mine.root.as_str(), mine.service.as_str()), ("POST /orders", orders.as_str()), "{}", kind.label());
        assert!((mine.duration_ms - 100.0).abs() < 1.0, "{}: {}", kind.label(), mine.duration_ms);
        // Only the failed ones, and it failed.
        let failed = until(&format!("{} failed ones", kind.label()), || traces::search(&at, "", &orders, 15, 20, true), |found| found.iter().any(|t| t.id == trace_id)).await;
        assert!(failed.iter().all(|t| t.error), "{}", kind.label());
        let services = until(&format!("{} services", kind.label()), || super::services(&at, ""), |names| names.contains(&orders)).await;
        assert!(services.contains(&payments), "{}: {services:?}", kind.label());
        println!("{}: trace of {} spans, {} found, services {}", kind.label(), trace.spans.len(), found.len(), services.len());
    }

    // ---- Loki.
    let at = source(Kind::Loki, "CF_OBS_LOKI");
    println!("Loki: {}", super::status(&at, "").await.expect("Loki answers"));
    let logs = until("Loki", || loki::read(&at, "", &orders, "", "", 15, 50), |logs| logs.lines.len() == 2).await;
    println!("Loki: {} → {:?}", logs.query, logs.lines.iter().map(|l| (l.level, l.line.as_str())).collect::<Vec<_>>());
    assert_eq!(logs.lines.iter().map(|l| l.level).collect::<Vec<_>>(), vec!["error", "info"]);
    assert!(logs.lines[0].line.contains("card declined"));
    let only = loki::read(&at, "", &orders, "", "declined", 15, 50).await.unwrap();
    assert_eq!(only.lines.len(), 1);
    assert!(until("Loki", || super::services(&at, ""), |names| names.contains(&orders)).await.contains(&orders));

    // ---- Prometheus: the three series, from the metrics an OpenTelemetry SDK writes.
    // A counter is a rate only once it has been seen growing: four readings, a few seconds apart.
    let started = now_ns().to_string();
    for round in 1..=4u64 {
        let point = |status: &str, count: u64| {
            json!({ "startTimeUnixNano": started, "timeUnixNano": now_ns().to_string(), "count": count.to_string(), "sum": count as f64 * 0.05,
                "explicitBounds": [0.01, 0.05, 0.1, 0.5], "bucketCounts": [(count / 2).to_string(), (count - count / 2).to_string(), "0", "0", "0"],
                "attributes": [{ "key": "http.response.status_code", "value": { "intValue": status } }, { "key": "http.request.method", "value": { "stringValue": "POST" } }] })
        };
        let metrics = json!({ "resourceMetrics": [{ "resource": resource(&orders), "scopeMetrics": [{ "scope": { "name": "live" }, "metrics": [{
            "name": "http.server.request.duration", "unit": "s",
            "histogram": { "aggregationTemporality": 2, "dataPoints": [point("200", round * 30), point("500", round * 10)] } }] }] }] });
        push("CF_OBS_OTLP", "v1/metrics", &metrics).await;
        tokio::time::sleep(Duration::from_secs(6)).await;
    }

    let at = source(Kind::Prometheus, "CF_OBS_PROM");
    println!("Prometheus: {}", super::status(&at, "").await.expect("Prometheus answers"));
    let red = until("Prometheus", || red::read(&at, "", &orders, 15), |red| red.rate.series.iter().any(|s| s.points.iter().any(|p| p.1 > 0.0)) && red.duration.series.iter().any(|s| !s.points.is_empty())).await;
    println!("Prometheus: {} · {}\n  {}\n  {:?}\n  {:?}", red.recipe, red.selector, red.rate.expr, red.errors.expr, red.duration.expr);
    assert_eq!(red.recipe, "OpenTelemetry HTTP");
    let last = |series: &[super::Series]| series.first().and_then(|s| s.points.last()).map(|p| p.1).unwrap();
    // 40 requests every six seconds or so, a quarter of them failed, none slower than 50 ms.
    let rate = last(&red.rate.series);
    assert!(rate > 1.0 && rate < 20.0, "rate {rate}");
    let share = last(&red.errors.series);
    assert!((share - 0.25).abs() < 0.05, "errors {share}");
    let slow = last(&red.duration.series);
    assert!(slow > 10.0 && slow <= 50.0, "p95 {slow} ms");
    assert!(super::services(&at, "").await.unwrap().contains(&orders));
}
