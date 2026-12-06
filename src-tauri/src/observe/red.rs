//! How much a service is asked, how much of that fails and how long it takes — three charts,
//! from whatever metrics the source happens to have.
//!
//! There is no one name for «requests»: an OpenTelemetry SDK writes
//! `http_server_request_duration_seconds`, an older one `http_server_duration_milliseconds`,
//! Tempo's metrics generator `traces_spanmetrics_calls_total`, a hand-instrumented service
//! `http_requests_total`. A [`Recipe`] is one of those conventions; the first one whose metric the
//! source has is used, the label that carries the service's name is looked for among its series,
//! and the three PromQL expressions are written — and handed back with the charts, because a
//! number nobody can check is not evidence.

use serde::Serialize;

use super::prometheus::{self, rate_window, SERVICE_LABELS};
use super::{quoted, Series, Source};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Recipe {
    pub name: &'static str,
    /// The counter of requests.
    pub requests: &'static str,
    /// The histogram of how long they took.
    pub buckets: &'static str,
    /// What the histogram measures in: its values times this are milliseconds.
    pub to_ms: f64,
    /// The labels the outcome can be in, and what in them is a failure.
    pub status: &'static [&'static str],
    pub failed: &'static str,
}

pub const RECIPES: [Recipe; 7] = [
    Recipe { name: "OpenTelemetry HTTP", requests: "http_server_request_duration_seconds_count", buckets: "http_server_request_duration_seconds_bucket", to_ms: 1000.0, status: &["http_response_status_code"], failed: "=~\"5..\"" },
    Recipe { name: "OpenTelemetry HTTP (ms)", requests: "http_server_duration_milliseconds_count", buckets: "http_server_duration_milliseconds_bucket", to_ms: 1.0, status: &["http_status_code", "http_response_status_code"], failed: "=~\"5..\"" },
    Recipe { name: "Span metrics (Tempo)", requests: "traces_spanmetrics_calls_total", buckets: "traces_spanmetrics_latency_bucket", to_ms: 1000.0, status: &["status_code"], failed: "=\"STATUS_CODE_ERROR\"" },
    Recipe { name: "Span metrics (collector, s)", requests: "traces_span_metrics_calls_total", buckets: "traces_span_metrics_duration_seconds_bucket", to_ms: 1000.0, status: &["status_code"], failed: "=\"STATUS_CODE_ERROR\"" },
    Recipe { name: "Span metrics (collector, ms)", requests: "calls_total", buckets: "duration_milliseconds_bucket", to_ms: 1.0, status: &["status_code"], failed: "=\"STATUS_CODE_ERROR\"" },
    Recipe { name: "Prometheus client", requests: "http_requests_total", buckets: "http_request_duration_seconds_bucket", to_ms: 1000.0, status: &["status", "code", "status_code"], failed: "=~\"5..\"" },
    Recipe { name: "Prometheus itself", requests: "prometheus_http_requests_total", buckets: "prometheus_http_request_duration_seconds_bucket", to_ms: 1000.0, status: &["code"], failed: "=~\"5..\"" },
];

/// The first convention the source has metrics of.
pub fn recipe_for(names: &[String]) -> Option<&'static Recipe> {
    RECIPES.iter().find(|recipe| names.iter().any(|name| name == recipe.requests))
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Panel {
    /// The PromQL that was asked, to read and to change.
    pub expr: String,
    /// `rps`, `ratio` (0 to 1) or `ms`.
    pub unit: &'static str,
    pub series: Vec<Series>,
    /// Why there is no chart, when the question could not be asked or failed.
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Red {
    /// The convention the metrics follow.
    pub recipe: String,
    /// The matcher that picks the service: `service_name="orders"`.
    pub selector: String,
    pub rate: Panel,
    pub errors: Panel,
    pub duration: Panel,
}

/// The three expressions for a service picked by `selector`, with the outcome in `status` when
/// the metric says one.
pub fn expressions(recipe: &Recipe, selector: &str, status: Option<&str>, has_buckets: bool, minutes: u32) -> (String, Option<String>, Option<String>) {
    let look_back = rate_window(minutes);
    let rate = format!("sum(rate({}{{{selector}}}[{look_back}]))", recipe.requests);
    let errors = status.map(|label| format!("sum(rate({}{{{selector},{label}{}}}[{look_back}])) / sum(rate({}{{{selector}}}[{look_back}]))", recipe.requests, recipe.failed, recipe.requests));
    let duration = has_buckets.then(|| {
        let quantile = format!("histogram_quantile(0.95, sum by (le) (rate({}{{{selector}}}[{look_back}])))", recipe.buckets);
        if recipe.to_ms == 1.0 {
            quantile
        } else {
            format!("{quantile} * {}", recipe.to_ms)
        }
    });
    (rate, errors, duration)
}

async fn panel(source: &Source, secret: &str, expr: Option<String>, unit: &'static str, missing: &str, minutes: u32) -> Panel {
    let Some(expr) = expr else { return Panel { unit, error: Some(missing.to_string()), ..Default::default() } };
    match prometheus::query_range(source, secret, &expr, minutes).await {
        Ok(series) => Panel { expr, unit, series, error: None },
        Err(error) => Panel { expr, unit, series: Vec::new(), error: Some(error) },
    }
}

pub async fn read(source: &Source, secret: &str, service: &str, minutes: u32) -> Result<Red, String> {
    let service = service.trim();
    if service.is_empty() {
        return Err("Say which service".to_string());
    }
    let names = prometheus::label_values(source, secret, "__name__", minutes.max(60)).await?;
    let recipe = recipe_for(&names).ok_or("This source has none of the request metrics that are looked for (OpenTelemetry's HTTP ones, span metrics, http_requests_total): write the PromQL yourself in the chart")?;
    // The label the service is named in is found among the metric's own series.
    let mut found = None;
    for label in SERVICE_LABELS {
        let selector = format!("{label}=\"{}\"", quoted(service));
        let series = prometheus::series_labels(source, secret, &format!("{}{{{selector}}}", recipe.requests), minutes.max(60)).await?;
        if !series.is_empty() {
            found = Some((selector, series));
            break;
        }
    }
    let (selector, series) = found.ok_or_else(|| format!("{} has no series of «{service}» in this stretch: {} has none with that name in {}", recipe.name, recipe.requests, SERVICE_LABELS.join(", ")))?;
    let status = recipe.status.iter().find(|label| series.iter().any(|labels| labels.contains_key(**label))).copied();
    let has_buckets = names.iter().any(|name| name == recipe.buckets);
    let (rate, errors, duration) = expressions(recipe, &selector, status, has_buckets, minutes);
    let (rate, errors, duration) = tokio::join!(
        panel(source, secret, Some(rate), "rps", "", minutes),
        panel(source, secret, errors, "ratio", "These metrics do not say how a request ended", minutes),
        panel(source, secret, duration, "ms", "These metrics have no histogram of how long a request took", minutes),
    );
    Ok(Red { recipe: recipe.name.to_string(), selector, rate, errors, duration })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<String> {
        list.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn the_convention_is_the_first_one_the_source_has_metrics_of() {
        assert_eq!(recipe_for(&names(&["up", "http_requests_total", "traces_spanmetrics_calls_total"])).unwrap().name, "Span metrics (Tempo)");
        assert_eq!(recipe_for(&names(&["http_server_request_duration_seconds_count", "http_requests_total"])).unwrap().name, "OpenTelemetry HTTP");
        assert_eq!(recipe_for(&names(&["prometheus_http_requests_total"])).unwrap().name, "Prometheus itself");
        assert!(recipe_for(&names(&["up", "process_cpu_seconds_total"])).is_none());
        // No two conventions look for the same counter: the order would then decide silently.
        let mut counters: Vec<&str> = RECIPES.iter().map(|recipe| recipe.requests).collect();
        counters.sort();
        counters.dedup();
        assert_eq!(counters.len(), RECIPES.len());
    }

    #[test]
    fn the_three_questions_are_written_for_the_convention_and_the_stretch() {
        let otel = &RECIPES[0];
        let (rate, errors, duration) = expressions(otel, "service_name=\"orders\"", Some("http_response_status_code"), true, 15);
        assert_eq!(rate, "sum(rate(http_server_request_duration_seconds_count{service_name=\"orders\"}[1m]))");
        assert_eq!(errors.unwrap(), "sum(rate(http_server_request_duration_seconds_count{service_name=\"orders\",http_response_status_code=~\"5..\"}[1m])) / sum(rate(http_server_request_duration_seconds_count{service_name=\"orders\"}[1m]))");
        // Seconds are shown as milliseconds.
        assert_eq!(duration.unwrap(), "histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{service_name=\"orders\"}[1m]))) * 1000");

        let spans = RECIPES.iter().find(|recipe| recipe.name == "Span metrics (collector, ms)").unwrap();
        let (_, errors, duration) = expressions(spans, "service_name=\"orders\"", Some("status_code"), true, 6 * 60);
        assert!(errors.unwrap().contains("status_code=\"STATUS_CODE_ERROR\"}[432s]"));
        // Already milliseconds: nothing to multiply.
        assert!(duration.unwrap().ends_with("[432s])))"));
        // What the metrics do not say is not asked.
        let (_, errors, duration) = expressions(otel, "job=\"x\"", None, false, 15);
        assert!(errors.is_none() && duration.is_none());
    }
}
