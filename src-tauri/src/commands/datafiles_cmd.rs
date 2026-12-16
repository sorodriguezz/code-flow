//! IPC for data files in the database app (`datasource::datafiles`).
//!
//! Every command here is also in the catalogue a chat model calls through `app_call`
//! (`scripts/app-catalog.mjs`), so what each one is to a model was decided by name:
//!
//! - **Reads** — `datafiles_status`, `_inspect`, `_find`, `_describe`, `_query`, `_profile`: a
//!   model may call them. The gateway keeps every `path` and `root` inside the repositories of
//!   the model's own run, and a read is then held by DuckDB itself to exactly the files it was
//!   given, so the SQL cannot name its way out.
//! - **The user's own** — `datafiles_install`, `_install_cancel`, `_uninstall`, `_execute`,
//!   `_export`: blocked for models. They download a program, run SQL that may change things, or
//!   write a file where a dialog says.

use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::datasource::datafiles::{self, engine, profile, run, sql};

async fn resolved() -> Result<engine::Engine, String> {
    // Off the async threads: the first look starts the program to ask its version.
    tokio::task::spawn_blocking(engine::resolve)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| datafiles::NO_ENGINE.to_string())
}

fn registered(run_id: Option<String>) -> run::Registered {
    run::register(&run_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string()))
}

/// Whether DuckDB can be run here — the one on PATH or a downloaded copy, its version — and what a download would fetch.
#[tauri::command]
pub async fn datafiles_status() -> Result<engine::Status, String> {
    tokio::task::spawn_blocking(engine::status).await.map_err(|e| e.to_string())
}

/// Downloads DuckDB's command-line program for this computer, from its official release, and keeps it only if it matches the pinned checksum.
///
/// Progress is reported as `datafiles:install` events; `datafiles_install_cancel` stops it and
/// the next attempt resumes.
#[tauri::command]
pub async fn datafiles_install(app: AppHandle) -> Result<engine::Status, String> {
    engine::install(Some(&app)).await
}

/// Stops a download of DuckDB in flight.
#[tauri::command]
pub fn datafiles_install_cancel() {
    engine::cancel_install();
}

/// Deletes the downloaded copy of DuckDB; one on PATH is the user's and stays.
#[tauri::command(async)]
pub fn datafiles_uninstall() -> Result<engine::Status, String> {
    engine::uninstall()
}

/// What a path is as a data source — a Parquet, CSV/TSV or JSON/NDJSON file, or a folder of them read as one table — with its size and a free table name.
#[tauri::command(async)]
pub fn datafiles_inspect(path: String, taken: Option<Vec<String>>) -> Result<datafiles::SourceInfo, String> {
    datafiles::inspect(&path, &taken.unwrap_or_default())
}

/// Lists the data files (Parquet, CSV/TSV, JSON/NDJSON) under a folder `root` of this workspace, with format and size.
#[tauri::command(async)]
pub fn datafiles_find(root: String) -> Result<Vec<datafiles::Found>, String> {
    datafiles::find(&root)
}

/// Columns and types of one `table` among `sources` — a list of {table, path, format: parquet|csv|json} — and with `counts` its rows and NULLs per column.
#[tauri::command]
pub async fn datafiles_describe(
    run_id: Option<String>,
    sources: Vec<sql::Source>,
    table: String,
    counts: Option<bool>,
) -> Result<datafiles::TableSchema, String> {
    let engine = resolved().await?;
    let run = registered(run_id);
    datafiles::describe(&engine, &sources, &table, counts.unwrap_or(false), &run.cancel).await
}

/// Runs one read-only DuckDB statement over data files, each a table: `sources` is a list of {table, path, format: parquet|csv|json}; `maxRows` defaults to 1000.
///
/// Only the files in `sources` can be read: any other path or URL in the SQL is refused, and so
/// is every statement that is not a read.
#[tauri::command]
pub async fn datafiles_query(
    run_id: Option<String>,
    sources: Vec<sql::Source>,
    sql: String,
    max_rows: Option<u32>,
) -> Result<datafiles::QueryResult, String> {
    let engine = resolved().await?;
    let run = registered(run_id);
    let rows = max_rows.map_or(datafiles::DEFAULT_ROWS, |n| n as usize);
    datafiles::query(&engine, &sources, &sql, rows, false, &run.cancel).await
}

/// Runs a DuckDB script that may change things — create tables, write files — over the opened data files, for a session the user switched to allow it.
#[tauri::command]
pub async fn datafiles_execute(
    run_id: Option<String>,
    sources: Vec<sql::Source>,
    sql: String,
    max_rows: Option<u32>,
) -> Result<datafiles::QueryResult, String> {
    let engine = resolved().await?;
    let run = registered(run_id);
    let rows = max_rows.map_or(datafiles::DEFAULT_ROWS, |n| n as usize);
    datafiles::query(&engine, &sources, &sql, rows, true, &run.cancel).await
}

/// Profiles a `table` of `sources` (list of {table, path, format}) or a read-only `sql` result: per column nulls, distinct, min/max, quartiles, top values, histogram; samples big tables unless `full`.
#[tauri::command]
pub async fn datafiles_profile(
    run_id: Option<String>,
    sources: Vec<sql::Source>,
    table: Option<String>,
    sql: Option<String>,
    full: Option<bool>,
) -> Result<profile::Profile, String> {
    let engine = resolved().await?;
    let run = registered(run_id);
    let target = match (table.as_deref().map(str::trim).filter(|t| !t.is_empty()), sql.as_deref()) {
        (Some(table), _) => datafiles::Target::Table(table),
        (None, Some(statement)) => datafiles::Target::Statement(statement),
        (None, None) => return Err("Say which table to profile, or the statement whose result to profile.".to_string()),
    };
    datafiles::profile(&engine, &sources, target, full.unwrap_or(false), &run.cancel).await
}

/// Stops a query, a profile or an export by the id it was started with.
#[tauri::command]
pub fn datafiles_cancel(run_id: String) {
    run::cancel(&run_id);
}

/// Writes the whole result of a read-only statement to a CSV, Parquet or JSON file the user picks in a save dialog.
///
/// `None` when the dialog was dismissed.
#[tauri::command]
pub async fn datafiles_export(
    app: AppHandle,
    run_id: Option<String>,
    sources: Vec<sql::Source>,
    sql: String,
    format: sql::ExportFormat,
    default_name: String,
) -> Result<Option<datafiles::Exported>, String> {
    let engine = resolved().await?;
    // Refused before the dialog opens, so nobody picks a destination for a statement that will not run.
    sql::read_only(&sql)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(default_name.as_str())
        .add_filter(format.extension(), &[format.extension()])
        .save_file(move |file| {
            let _ = tx.send(file.map(|path| path.to_string()));
        });
    let Some(picked) = rx.await.ok().flatten() else { return Ok(None) };
    let mut destination = std::path::PathBuf::from(picked);
    if destination.extension().is_none() {
        destination.set_extension(format.extension());
    }
    let run = registered(run_id);
    datafiles::export(&engine, &sources, &sql, &destination, format, &run.cancel).await.map(Some)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use crate::app_gateway::{admit, Scope};

    fn scope(acts: bool) -> Scope<'static> {
        Scope { root: "/Users/me/repo", session: "s", acts, workspace_id: None, project: None, scripts: false, with_call: true, on_screen: None, limits: Default::default(), person: false }
    }

    fn sources(path: &str) -> serde_json::Value {
        json!([{ "table": "orders", "path": path, "format": "parquet" }])
    }

    /// What a chat's model reaches through `app_call`: the commands that read, over files inside
    /// the run's repositories — the gateway reads every `path` in `sources`, and DuckDB is then
    /// held to those files (`datafiles::sql::prelude`).
    #[test]
    fn a_model_reads_data_files_of_its_repositories_and_only_those() {
        let inside = "/Users/me/repo/data/orders.parquet";
        // Looking is allowed even to a turn that may not act.
        assert!(admit(&scope(false), "datafiles_query", Some(&json!({ "sources": sources(inside), "sql": "SELECT 1" }))).is_ok());
        assert!(admit(&scope(false), "datafiles_describe", Some(&json!({ "sources": sources(inside), "table": "orders" }))).is_ok());
        assert!(admit(&scope(false), "datafiles_profile", Some(&json!({ "sources": sources(inside), "table": "orders" }))).is_ok());
        assert!(admit(&scope(false), "datafiles_inspect", Some(&json!({ "path": inside }))).is_ok());
        assert!(admit(&scope(false), "datafiles_find", Some(&json!({ "root": "/Users/me/repo" }))).is_ok());

        for elsewhere in ["/Users/me/other/orders.parquet", "/etc/passwd", "/Users/me/repo/../other/orders.parquet"] {
            assert!(admit(&scope(true), "datafiles_query", Some(&json!({ "sources": sources(elsewhere), "sql": "SELECT 1" }))).is_err(), "{elsewhere}");
            assert!(admit(&scope(true), "datafiles_describe", Some(&json!({ "sources": sources(elsewhere), "table": "orders" }))).is_err(), "{elsewhere}");
            assert!(admit(&scope(true), "datafiles_profile", Some(&json!({ "sources": sources(elsewhere), "table": "orders" }))).is_err(), "{elsewhere}");
            assert!(admit(&scope(true), "datafiles_inspect", Some(&json!({ "path": elsewhere }))).is_err(), "{elsewhere}");
        }
        assert!(admit(&scope(true), "datafiles_find", Some(&json!({ "root": "/Users/me" }))).is_err());
        // One file of its own does not carry another along.
        let mixed = json!([{ "table": "a", "path": inside, "format": "parquet" }, { "table": "b", "path": "/Users/me/other/b.csv", "format": "csv" }]);
        assert!(admit(&scope(true), "datafiles_query", Some(&json!({ "sources": mixed, "sql": "SELECT 1" }))).is_err());
    }

    /// A person's decision is asked, not refused: these reach a model only through the approval
    /// that shows the call, never in plan mode, and never over a file outside the run's repositories.
    #[test]
    fn downloading_duckdb_writing_and_exporting_wait_for_the_persons_yes() {
        let args = json!({ "sources": sources("/Users/me/repo/data/orders.parquet"), "sql": "SELECT 1", "format": "csv", "defaultName": "orders.csv" });
        for name in ["datafiles_install", "datafiles_uninstall", "datafiles_execute", "datafiles_export"] {
            let admitted = admit(&scope(true), name, Some(&args)).unwrap_or_else(|why| panic!("{name}: {why}"));
            assert!(admitted.destructive(), "{name} is asked first");
            assert!(admit(&scope(false), name, Some(&args)).is_err(), "{name} does not run in plan mode");
        }
        let elsewhere = json!({ "sources": sources("/Users/me/other/orders.parquet"), "sql": "COPY t TO 'x'", "format": "csv", "defaultName": "orders.csv" });
        for name in ["datafiles_execute", "datafiles_export"] {
            assert!(admit(&scope(true), name, Some(&elsewhere)).is_err(), "{name} stays inside the run's repositories");
        }
    }
}
