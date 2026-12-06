//! Prometheus's HTTP API — and anything that speaks it (Mimir, Thanos, VictoriaMetrics).

use std::collections::BTreeMap;

use serde_json::Value;

use super::{get, window, Series, Source, MAX_SERIES};

/// The labels a service's name is usually carried in, most telling first.
pub const SERVICE_LABELS: [&str; 5] = ["service_name", "service", "app", "job", "container"];

/// How far apart the points of a chart are: about a hundred of them, never closer than what a
/// scrape gives.
pub fn step(minutes: u32) -> i64 {
    (i64::from(minutes) * 60 / 100).max(15)
}

/// The stretch a `rate()` looks back over: wide enough to hold a few scrapes and the chart's step.
pub fn rate_window(minutes: u32) -> String {
    let seconds = (step(minutes) * 2).max(60);
    if seconds % 60 == 0 {
        format!("{}m", seconds / 60)
    } else {
        format!("{seconds}s")
    }
}

pub async fn status(source: &Source, secret: &str) -> Result<String, String> {
    let answer = get(source, secret, "api/v1/status/buildinfo", &[]).await?;
    let version = answer.pointer("/data/version").and_then(Value::as_str).unwrap_or_default();
    Ok(format!("Prometheus {version}").trim().to_string())
}

/// The values of a label, in the stretch that ends now.
pub async fn label_values(source: &Source, secret: &str, label: &str, minutes: u32) -> Result<Vec<String>, String> {
    let (start, end) = window(minutes);
    let answer = get(source, secret, &format!("api/v1/label/{label}/values"), &[("start", start.to_string()), ("end", end.to_string())]).await?;
    Ok(answer.get("data").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect())
}

pub async fn services(source: &Source, secret: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    // `job` and `container` name scrape targets more than services: asked only when the telling
    // labels gave nothing.
    for label in SERVICE_LABELS {
        if !out.is_empty() && matches!(label, "job" | "container") {
            break;
        }
        out.extend(label_values(source, secret, label, 24 * 60).await.unwrap_or_default());
    }
    Ok(out)
}

/// The series of a range query's answer.
pub fn series_of(answer: &Value) -> Vec<Series> {
    answer
        .pointer("/data/result")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(MAX_SERIES)
        .map(|entry| {
            let labels: BTreeMap<String, String> = entry.get("metric").and_then(Value::as_object).map(|map| map.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect()).unwrap_or_default();
            let points = entry
                .get("values")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|pair| {
                    let at = pair.get(0)?.as_f64()?;
                    // A value is text: `"0.25"`, and `"NaN"` where a ratio divided by nothing.
                    let value = pair.get(1)?.as_str()?.parse::<f64>().ok()?;
                    value.is_finite().then_some((at, value))
                })
                .collect();
            Series { labels, points }
        })
        .collect()
}

pub async fn query_range(source: &Source, secret: &str, expr: &str, minutes: u32) -> Result<Vec<Series>, String> {
    if expr.trim().is_empty() {
        return Err("Write a PromQL expression".to_string());
    }
    let (start, end) = window(minutes);
    let answer = get(source, secret, "api/v1/query_range", &[("query", expr.to_string()), ("start", start.to_string()), ("end", end.to_string()), ("step", step(minutes).to_string())]).await?;
    Ok(series_of(&answer))
}

/// The label sets of the series that match `selector`, in the stretch that ends now.
pub async fn series_labels(source: &Source, secret: &str, selector: &str, minutes: u32) -> Result<Vec<BTreeMap<String, String>>, String> {
    let (start, end) = window(minutes);
    let answer = get(source, secret, "api/v1/series", &[("match[]", selector.to_string()), ("start", start.to_string()), ("end", end.to_string()), ("limit", "200".to_string())]).await?;
    Ok(answer
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .map(|map| map.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())).collect())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_chart_has_about_a_hundred_points_and_a_rate_spans_a_few_scrapes() {
        assert_eq!((step(15), step(60), step(24 * 60)), (15, 36, 864));
        assert_eq!((rate_window(15), rate_window(60), rate_window(6 * 60), rate_window(24 * 60)), ("1m".to_string(), "72s".to_string(), "432s".to_string(), "1728s".to_string()));
    }

    #[test]
    fn the_series_of_an_answer_are_read_and_what_is_not_a_number_is_left_out() {
        let answer = json!({ "status": "success", "data": { "resultType": "matrix", "result": [
            { "metric": { "service": "orders", "le": "+Inf" }, "values": [[1764892800, "1.5"], [1764892815.5, "NaN"], [1764892830, "2"], [1764892845, "+Inf"]] },
            { "metric": {}, "values": [] }
        ]}});
        let series = series_of(&answer);
        assert_eq!(series.len(), 2);
        assert_eq!(series[0].labels.get("service").map(String::as_str), Some("orders"));
        assert_eq!(series[0].points, vec![(1764892800.0, 1.5), (1764892830.0, 2.0)]);
        assert!(series[1].points.is_empty());
        assert!(series_of(&json!({ "status": "error" })).is_empty());
    }
}
