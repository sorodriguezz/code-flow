//! Loki's HTTP API: the log lines of a service in a stretch of time, newest first.

use serde_json::Value;

use super::{get, get_text, quoted, window, LogLine, Logs, Source, MAX_LOG_LINE, MAX_LOG_LINES};

/// The labels a service's name is usually carried in.
pub const SERVICE_LABELS: [&str; 5] = ["service_name", "app", "service", "container", "job"];

pub async fn status(source: &Source, secret: &str) -> Result<String, String> {
    // The build information is JSON; an older Loki only has the plain-text readiness.
    match get(source, secret, "loki/api/v1/status/buildinfo", &[]).await {
        Ok(answer) => Ok(format!("Loki {}", answer.get("version").and_then(Value::as_str).unwrap_or_default()).trim().to_string()),
        Err(_) => get_text(source, secret, "ready", &[]).await.map(|_| "Loki".to_string()),
    }
}

async fn label_values(source: &Source, secret: &str, label: &str, minutes: u32) -> Result<Vec<String>, String> {
    let (start, end) = window(minutes);
    let answer = get(source, secret, &format!("loki/api/v1/label/{label}/values"), &[("start", format!("{start}000000000")), ("end", format!("{end}000000000"))]).await?;
    Ok(answer.get("data").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect())
}

pub async fn services(source: &Source, secret: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for label in SERVICE_LABELS {
        if !out.is_empty() && matches!(label, "container" | "job") {
            break;
        }
        out.extend(label_values(source, secret, label, 24 * 60).await.unwrap_or_default());
    }
    // Loki gives this name to streams that said none.
    out.retain(|name| name != "unknown_service");
    Ok(out)
}

/// How bad a line is: what its stream says, or what the line itself says at its start.
pub fn level_of(labels: &[(String, String)], line: &str) -> &'static str {
    let named = labels.iter().find(|(name, _)| matches!(name.as_str(), "level" | "detected_level" | "severity_text" | "severity")).map(|(_, value)| value.to_ascii_lowercase());
    let word = |text: &str| -> &'static str {
        match text {
            t if t.starts_with("err") || t.starts_with("fatal") || t.starts_with("crit") || t.starts_with("panic") => "error",
            t if t.starts_with("warn") => "warn",
            t if t.starts_with("info") || t.starts_with("notice") => "info",
            t if t.starts_with("debug") || t.starts_with("trace") => "debug",
            _ => "",
        }
    };
    if let Some(level) = named.as_deref().map(word).filter(|level| !level.is_empty()) {
        return level;
    }
    // The first stretch of the line: `2026-12-05T10:00:00Z ERROR …`, `{"level":"warn",…`, `[error] …`.
    let head: String = line.chars().take(120).collect::<String>().to_ascii_lowercase();
    for token in head.split(|c: char| !c.is_ascii_alphabetic()).filter(|token| token.len() >= 4) {
        let level = word(token);
        if !level.is_empty() {
            return level;
        }
    }
    ""
}

/// The lines of a range query's answer, newest first.
pub fn lines_of(answer: &Value) -> Vec<LogLine> {
    let mut out: Vec<LogLine> = Vec::new();
    for stream in answer.pointer("/data/result").and_then(Value::as_array).into_iter().flatten() {
        let labels: Vec<(String, String)> = stream.get("stream").and_then(Value::as_object).map(|map| map.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default();
        for entry in stream.get("values").and_then(Value::as_array).into_iter().flatten() {
            let (Some(at), Some(line)) = (entry.get(0).and_then(Value::as_str), entry.get(1).and_then(Value::as_str)) else { continue };
            let line: String = line.chars().take(MAX_LOG_LINE).collect();
            out.push(LogLine { at: at.to_string(), level: level_of(&labels, &line), line, labels: labels.clone() });
        }
    }
    // Nanoseconds as text: longer is later, and equal lengths compare as numbers do.
    out.sort_by(|a, b| b.at.len().cmp(&a.at.len()).then_with(|| b.at.cmp(&a.at)));
    out.truncate(MAX_LOG_LINES);
    out
}

/// The LogQL for a service's lines, with what was typed to narrow them.
pub fn query_for(label: &str, service: &str, contains: &str) -> String {
    let mut query = format!("{{{label}=\"{}\"}}", quoted(service));
    if !contains.trim().is_empty() {
        query.push_str(&format!(" |= \"{}\"", quoted(contains.trim())));
    }
    query
}

/// The log lines of a stretch of time. `query` is LogQL; without one it is written for `service`,
/// in the label that names it.
pub async fn read(source: &Source, secret: &str, service: &str, query: &str, contains: &str, minutes: u32, limit: usize) -> Result<Logs, String> {
    let query = if !query.trim().is_empty() {
        query.trim().to_string()
    } else {
        let service = service.trim();
        if service.is_empty() {
            return Err("Say which service, or write a LogQL query".to_string());
        }
        let mut label = SERVICE_LABELS[0];
        for candidate in SERVICE_LABELS {
            if label_values(source, secret, candidate, minutes.max(60)).await.unwrap_or_default().iter().any(|value| value == service) {
                label = candidate;
                break;
            }
        }
        query_for(label, service, contains)
    };
    let (start, end) = window(minutes);
    let answer = get(
        source,
        secret,
        "loki/api/v1/query_range",
        &[("query", query.clone()), ("start", format!("{start}000000000")), ("end", format!("{end}000000000")), ("limit", limit.clamp(1, MAX_LOG_LINES).to_string()), ("direction", "backward".to_string())],
    )
    .await?;
    Ok(Logs { query, lines: lines_of(&answer) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn how_bad_a_line_is_comes_from_its_stream_or_from_its_start() {
        let labels = |level: &str| vec![("detected_level".to_string(), level.to_string())];
        assert_eq!(level_of(&labels("ERROR"), "anything"), "error");
        assert_eq!(level_of(&labels("warning"), "anything"), "warn");
        assert_eq!(level_of(&[], "2026-12-05T10:00:00Z ERROR payment refused"), "error");
        assert_eq!(level_of(&[], r#"{"level":"warn","msg":"slow"}"#), "warn");
        assert_eq!(level_of(&[], "[debug] cache miss"), "debug");
        assert_eq!(level_of(&[], "FATAL: could not open"), "error");
        // A line that only mentions the word far in, or not at all, says nothing.
        assert_eq!(level_of(&[], "GET /orders 200 12ms"), "");
        assert_eq!(level_of(&labels("unknown"), "GET /health 200"), "");
    }

    #[test]
    fn lines_are_read_across_streams_newest_first() {
        let answer = json!({ "data": { "result": [
            { "stream": { "service_name": "orders", "level": "error" }, "values": [["1764892800000000001", "boom"], ["1764892700000000000", "earlier boom"]] },
            { "stream": { "service_name": "orders" }, "values": [["1764892800000000002", "INFO started"], ["999", "ancient"]] }
        ]}});
        let lines = lines_of(&answer);
        assert_eq!(lines.iter().map(|l| l.line.as_str()).collect::<Vec<_>>(), vec!["INFO started", "boom", "earlier boom", "ancient"]);
        assert_eq!((lines[0].level, lines[1].level), ("info", "error"));
        assert!(lines[1].labels.contains(&("service_name".into(), "orders".into())));
    }

    #[test]
    fn the_query_names_the_service_and_what_was_typed_stays_inside_its_quotes() {
        assert_eq!(query_for("service_name", "orders", ""), r#"{service_name="orders"}"#);
        assert_eq!(query_for("app", "orders", " timeout "), r#"{app="orders"} |= "timeout""#);
        assert_eq!(query_for("app", r#"a"} | line_format "x"#, r#"b" or "c"#), r#"{app="a\"} | line_format \"x"} |= "b\" or \"c""#);
    }
}
