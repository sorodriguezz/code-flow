//! «Investigar»: what a service is doing, read from where its telemetry already is — metrics in
//! Prometheus, logs in Loki, traces in Tempo or Jaeger.
//!
//! This is not a dashboard and keeps nothing: every question is asked of the source when the
//! window asks it, about one service and one stretch of time. Three things are read — how much it
//! is asked, how much of that fails and how long it takes ([`red`]); its log lines; its traces,
//! each as the cascade of its spans — and all three are only read: there is no command here that
//! writes to a source.
//!
//! A source is saved like a broker's connection: its address in the row, its password or token in
//! the keychain (`observe-secret:<id>`), and a switch for whether a model may ask it questions.

pub mod loki;
pub mod prometheus;
pub mod red;
pub mod store;
pub mod traces;

#[cfg(test)]
mod live;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Prometheus,
    Loki,
    Tempo,
    Jaeger,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Prometheus => "prometheus",
            Kind::Loki => "loki",
            Kind::Tempo => "tempo",
            Kind::Jaeger => "jaeger",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        match text {
            "prometheus" => Some(Kind::Prometheus),
            "loki" => Some(Kind::Loki),
            "tempo" => Some(Kind::Tempo),
            "jaeger" => Some(Kind::Jaeger),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Kind::Prometheus => "Prometheus",
            Kind::Loki => "Loki",
            Kind::Tempo => "Tempo",
            Kind::Jaeger => "Jaeger",
        }
    }
}

/// Where a source is and how to sign in to it — everything but the password.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Spec {
    /// `http://localhost:9090`. Anything that speaks the same API works: Mimir, Thanos,
    /// VictoriaMetrics for Prometheus; Grafana Cloud's endpoints with their token.
    pub url: String,
    /// `` (none), `basic`, `bearer`.
    pub auth: String,
    pub user: String,
    /// The tenant of a multi-tenant Loki, Tempo or Mimir (`X-Scope-OrgID`).
    pub tenant: String,
    /// `` (closed to models) or `read`.
    pub ai_access: String,
}

impl Spec {
    pub fn open_to_models(&self) -> bool {
        self.ai_access == "read"
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub kind: Kind,
    pub spec: Spec,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// One line of a chart: what it is of, and its value over time.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    pub labels: BTreeMap<String, String>,
    /// Seconds since the epoch, and the value there.
    pub points: Vec<(f64, f64)>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogLine {
    /// Nanoseconds since the epoch, as text: larger than a JavaScript number holds exactly.
    pub at: String,
    pub line: String,
    /// `error`, `warn`, `info`, `debug`, or empty when nothing says.
    pub level: &'static str,
    pub labels: Vec<(String, String)>,
}

/// What a query for logs answered, and the query that was asked — so it can be read and changed.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Logs {
    pub query: String,
    pub lines: Vec<LogLine>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TraceSummary {
    pub id: String,
    /// The name of its first span: `GET /orders/{id}`.
    pub root: String,
    pub service: String,
    /// Milliseconds since the epoch.
    pub started_ms: f64,
    pub duration_ms: f64,
    pub spans: Option<u32>,
    pub error: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    pub id: String,
    pub parent: Option<String>,
    pub service: String,
    pub name: String,
    /// How deep in the cascade: 0 for a span nothing called.
    pub depth: u32,
    /// Milliseconds after the trace began.
    pub offset_ms: f64,
    pub duration_ms: f64,
    pub error: bool,
    /// A few of its attributes, the telling ones first.
    pub attributes: Vec<(String, String)>,
}

/// A trace as its cascade: every span, ordered so that a child follows its parent.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trace {
    pub id: String,
    pub started_ms: f64,
    pub duration_ms: f64,
    pub spans: Vec<Span>,
    /// The trace had more spans than are shown.
    pub cut: bool,
}

pub const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(25);
/// How many series one chart draws.
pub const MAX_SERIES: usize = 12;
pub const MAX_LOG_LINES: usize = 1000;
pub const MAX_LOG_LINE: usize = 4000;
pub const MAX_TRACES: usize = 100;
pub const MAX_SPANS: usize = 600;
pub const MAX_SERVICES: usize = 300;
/// The longest stretch asked about: a week.
pub const MAX_MINUTES: u32 = 7 * 24 * 60;

/// The stretch of time that ends now and is `minutes` long, in seconds since the epoch.
pub fn window(minutes: u32) -> (i64, i64) {
    let end = chrono::Utc::now().timestamp();
    (end - i64::from(minutes.clamp(1, MAX_MINUTES)) * 60, end)
}

pub fn secret_key(source_id: &str) -> String {
    format!("observe-secret:{source_id}")
}

/// The address of `path` on a source, however its base was written.
pub fn endpoint(spec: &Spec, path: &str) -> Result<String, String> {
    let raw = spec.url.trim();
    if raw.is_empty() {
        return Err("Write the source's address, like http://localhost:9090".to_string());
    }
    let address = url::Url::parse(raw).map_err(|_| format!("\"{raw}\" is not an address"))?;
    if !matches!(address.scheme(), "http" | "https") {
        return Err("The address has to start with http:// or https://".to_string());
    }
    Ok(format!("{}/{}", raw.trim_end_matches('/'), path.trim_start_matches('/')))
}

/// What a source said went wrong, out of the shapes these APIs use.
fn refusal(body: &str) -> String {
    let said = serde_json::from_str::<Value>(body).ok().and_then(|value| ["error", "message"].iter().find_map(|key| value.get(key).and_then(Value::as_str).map(str::to_string))).unwrap_or_else(|| body.trim().to_string());
    said.chars().take(400).collect()
}

/// One GET of a source's API, signed in as the source says, answered as JSON.
pub(crate) async fn get(source: &Source, secret: &str, path: &str, query: &[(&str, String)]) -> Result<Value, String> {
    let text = get_text(source, secret, path, query).await?;
    serde_json::from_str(&text).map_err(|_| format!("The address did not answer like {}: is it the right one?", source.kind.label()))
}

pub(crate) async fn get_text(source: &Source, secret: &str, path: &str, query: &[(&str, String)]) -> Result<String, String> {
    let address = endpoint(&source.spec, path)?;
    let client = crate::http_clients::cached("observe", || reqwest::Client::builder().timeout(TIMEOUT))?;
    let mut request = client.get(&address).query(query).header("accept", "application/json");
    request = match source.spec.auth.as_str() {
        "basic" => request.basic_auth(&source.spec.user, Some(secret)),
        "bearer" => request.bearer_auth(secret),
        _ => request,
    };
    if !source.spec.tenant.trim().is_empty() {
        request = request.header("X-Scope-OrgID", source.spec.tenant.trim());
    }
    let response = request.send().await.map_err(|error| format!("Could not reach {}: {}", source.kind.label(), crate::api::root_cause(&error).unwrap_or_else(|| error.to_string())))?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if status.is_success() {
        return Ok(body);
    }
    Err(match status.as_u16() {
        401 | 403 => format!("{} refused the sign-in", source.kind.label()),
        404 => format!("Not found: is this the address of {}?", source.kind.label()),
        code => {
            let said = refusal(&body);
            if said.is_empty() {
                format!("{} answered {code}", source.kind.label())
            } else {
                format!("{} answered {code}: {said}", source.kind.label())
            }
        }
    })
}

/// Whether the source answers, and what it says it is.
pub async fn status(source: &Source, secret: &str) -> Result<String, String> {
    match source.kind {
        Kind::Prometheus => prometheus::status(source, secret).await,
        Kind::Loki => loki::status(source, secret).await,
        Kind::Tempo | Kind::Jaeger => traces::status(source, secret).await,
    }
}

/// The services a source knows of.
pub async fn services(source: &Source, secret: &str) -> Result<Vec<String>, String> {
    let mut names = match source.kind {
        Kind::Prometheus => prometheus::services(source, secret).await,
        Kind::Loki => loki::services(source, secret).await,
        Kind::Tempo | Kind::Jaeger => traces::services(source, secret).await,
    }?;
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    names.truncate(MAX_SERVICES);
    Ok(names)
}

/// A value safe inside the double quotes of a PromQL, LogQL or TraceQL matcher.
pub fn quoted(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"").replace('\n', " ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_joined_however_it_was_written_and_a_refusal_is_read() {
        let spec = |url: &str| Spec { url: url.into(), ..Default::default() };
        assert_eq!(endpoint(&spec("http://localhost:9090/"), "/api/v1/query").unwrap(), "http://localhost:9090/api/v1/query");
        // A source behind a path keeps it: Grafana Cloud, a reverse proxy.
        assert_eq!(endpoint(&spec("https://host/prometheus"), "api/v1/query").unwrap(), "https://host/prometheus/api/v1/query");
        assert!(endpoint(&spec("localhost:9090"), "x").is_err() && endpoint(&spec(""), "x").is_err());
        assert_eq!(refusal(r#"{"status":"error","errorType":"bad_data","error":"parse error: unexpected }"}"#), "parse error: unexpected }");
        assert_eq!(refusal(r#"{"message":"tenant not found"}"#), "tenant not found");
        assert_eq!(refusal("  plain text  "), "plain text");
    }

    #[test]
    fn a_window_ends_now_and_a_value_cannot_leave_its_quotes() {
        let (start, end) = window(15);
        assert_eq!(end - start, 900);
        let (start, end) = window(u32::MAX);
        assert_eq!(end - start, i64::from(MAX_MINUTES) * 60);
        assert_eq!(quoted(r#"a"} or {b="#), r#"a\"} or {b="#);
        assert_eq!(quoted("a\\b\nc"), "a\\\\b c");
        assert_eq!((Kind::parse("tempo"), Kind::parse("grafana")), (Some(Kind::Tempo), None));
        assert!(Spec { ai_access: "read".into(), ..Default::default() }.open_to_models() && !Spec::default().open_to_models());
    }
}
