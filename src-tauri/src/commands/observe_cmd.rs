//! «Investigar», for the window: the saved sources of telemetry (Prometheus, Loki, Tempo, Jaeger)
//! and what each says about a service — three series, its log lines, its traces.
//!
//! Everything here only reads the source. A source's password or token never crosses to the
//! window: it is written to the keychain (`observe_set_secret`) and read here by whatever asks.
//! A model reaches these through `app_call` only on a source of its run's workspace that the
//! person opened to models (`app_gateway::admit`), and can neither save a source nor set its
//! token: changing where a source points while its token stays would send that token wherever
//! the model said.

use tauri::State;

use crate::db::Db;
use crate::observe::{self, loki, prometheus, red, store, traces, Kind, Logs, Series, Source, Trace, TraceSummary};

fn say(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// A saved source and its secret, to ask with.
fn opened(db: &State<'_, Db>, source_id: &str) -> Result<(Source, String), String> {
    let source = {
        let conn = db.0.lock().map_err(say)?;
        store::get(&conn, source_id).map_err(say)?.ok_or("That source no longer exists")?
    };
    let secret = crate::secrets::get_secret(&observe::secret_key(source_id))?.unwrap_or_default();
    Ok((source, secret))
}

/// The source, when it is of a kind that answers what is asked.
fn of_kind(source: &Source, kinds: &[Kind], what: &str) -> Result<(), String> {
    if kinds.contains(&source.kind) {
        return Ok(());
    }
    let wanted: Vec<&str> = kinds.iter().map(|kind| kind.label()).collect();
    Err(format!("«{}» is a {} source: {what} come from {}", source.name, source.kind.label(), wanted.join(" or ")))
}

#[tauri::command]
pub fn observe_list_sources(db: State<'_, Db>, workspace_id: String) -> Result<Vec<Source>, String> {
    let conn = db.0.lock().map_err(say)?;
    store::list(&conn, &workspace_id).map_err(say)
}

/// Saves a source — a new one when it brings no id. Its token is set apart
/// (`observe_set_secret`), so the row never holds one.
#[tauri::command]
pub fn observe_save_source(db: State<'_, Db>, mut source: Source) -> Result<Source, String> {
    if source.name.trim().is_empty() {
        return Err("Give the source a name".to_string());
    }
    observe::endpoint(&source.spec, "")?;
    if source.id.trim().is_empty() {
        source.id = uuid::Uuid::new_v4().to_string();
    }
    let conn = db.0.lock().map_err(say)?;
    store::save(&conn, &source).map_err(say)
}

#[tauri::command]
pub fn observe_delete_source(db: State<'_, Db>, source_id: String) -> Result<(), String> {
    {
        let conn = db.0.lock().map_err(say)?;
        store::delete(&conn, &source_id).map_err(say)?;
    }
    let _ = crate::secrets::delete_secret(&observe::secret_key(&source_id));
    Ok(())
}

/// Stores (or clears) a source's password or token in the keychain. There is no getter, on purpose.
#[tauri::command]
pub fn observe_set_secret(source_id: String, secret: String) -> Result<(), String> {
    let key = observe::secret_key(&source_id);
    if secret.is_empty() {
        let _ = crate::secrets::delete_secret(&key);
        Ok(())
    } else {
        crate::secrets::set_secret(&key, &secret)
    }
}

/// Whether a token is stored, so the form shows «saved» instead of an empty box.
#[tauri::command]
pub fn observe_has_secret(source_id: String) -> Result<bool, String> {
    Ok(crate::secrets::get_secret(&observe::secret_key(&source_id))?.is_some_and(|secret| !secret.is_empty()))
}

/// Whether the source answers, and what it says it is: also the way to try one.
#[tauri::command]
pub async fn observe_get_status(db: State<'_, Db>, source_id: String) -> Result<String, String> {
    let (source, secret) = opened(&db, &source_id)?;
    observe::status(&source, &secret).await
}

/// The services a source has telemetry of.
#[tauri::command]
pub async fn observe_list_services(db: State<'_, Db>, source_id: String) -> Result<Vec<String>, String> {
    let (source, secret) = opened(&db, &source_id)?;
    observe::services(&source, &secret).await
}

/// The three series of a service — requests a second, the share that failed, how long the slow
/// ones took — each with the PromQL it was asked with.
#[tauri::command]
pub async fn observe_get_red(db: State<'_, Db>, source_id: String, service: String, minutes: Option<u32>) -> Result<red::Red, String> {
    let (source, secret) = opened(&db, &source_id)?;
    of_kind(&source, &[Kind::Prometheus], "metrics")?;
    red::read(&source, &secret, &service, minutes.unwrap_or(60)).await
}

/// The series of one PromQL expression over the stretch that ends now.
#[tauri::command]
pub async fn observe_get_metrics(db: State<'_, Db>, source_id: String, expr: String, minutes: Option<u32>) -> Result<Vec<Series>, String> {
    let (source, secret) = opened(&db, &source_id)?;
    of_kind(&source, &[Kind::Prometheus], "metrics")?;
    prometheus::query_range(&source, &secret, &expr, minutes.unwrap_or(60)).await
}

/// The log lines of a service, newest first. `query` is LogQL and replaces the one written for
/// the service; `contains` keeps the lines that hold that text.
#[tauri::command]
pub async fn observe_get_logs(db: State<'_, Db>, source_id: String, service: Option<String>, query: Option<String>, contains: Option<String>, minutes: Option<u32>, limit: Option<usize>) -> Result<Logs, String> {
    let (source, secret) = opened(&db, &source_id)?;
    of_kind(&source, &[Kind::Loki], "log lines")?;
    loki::read(&source, &secret, service.as_deref().unwrap_or(""), query.as_deref().unwrap_or(""), contains.as_deref().unwrap_or(""), minutes.unwrap_or(60), limit.unwrap_or(200)).await
}

/// The traces of a service in the stretch that ends now, slowest first.
#[tauri::command]
pub async fn observe_search_traces(db: State<'_, Db>, source_id: String, service: String, minutes: Option<u32>, limit: Option<usize>, errors_only: Option<bool>) -> Result<Vec<TraceSummary>, String> {
    let (source, secret) = opened(&db, &source_id)?;
    of_kind(&source, &[Kind::Tempo, Kind::Jaeger], "traces")?;
    traces::search(&source, &secret, &service, minutes.unwrap_or(60), limit.unwrap_or(20), errors_only.unwrap_or(false)).await
}

/// One trace, as the cascade of its spans.
#[tauri::command]
pub async fn observe_get_trace(db: State<'_, Db>, source_id: String, trace_id: String) -> Result<Trace, String> {
    let (source, secret) = opened(&db, &source_id)?;
    of_kind(&source, &[Kind::Tempo, Kind::Jaeger], "traces")?;
    traces::read(&source, &secret, &trace_id).await
}
