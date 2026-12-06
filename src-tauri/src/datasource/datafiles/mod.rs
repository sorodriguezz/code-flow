//! Data files — Parquet, CSV/TSV, JSON/NDJSON — opened as tables and asked in SQL.
//!
//! Not a connection: there is no server, no credential and no session to keep. A file (or a folder
//! of files of one kind, read as one table) is given a table name, and each question starts
//! DuckDB's command-line program for exactly that question ([`engine`], [`run`]) — so the app
//! carries none of DuckDB, and pays for it only while a query is running.
//!
//! What is here:
//!
//! - [`inspect`] / [`find`]: what a path is, and which data files a repository holds;
//! - [`describe`]: a table's columns and, when asked, its rows and NULLs per column;
//! - [`query`]: one statement that reads — or, when the user switched the session to allow
//!   changes, a script — with the last result as the grid's rows;
//! - [`profile`]: per-column statistics and distributions ([`profile`](mod@profile));
//! - [`export`]: a result written to CSV, Parquet or JSON by `COPY`.
//!
//! A read is held to the files it was given, twice over — see [`sql`]. That is what lets the
//! reading commands be offered to a chat model: the app's gateway keeps a model's `path`s inside
//! its run's repositories, and DuckDB itself then refuses every other path the SQL names.

pub mod engine;
pub mod output;
pub mod profile;
pub mod run;
pub mod sql;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio_util::sync::CancellationToken;

use self::output::{Collector, Flow};
use self::sql::{Format, Kind, Located, Source};
use super::DbColumn;

/// What the window offers when there is no `duckdb` to run: the download, not the sentence.
pub const NO_ENGINE: &str = "datafiles:no-engine\nDuckDB is not on this computer yet. It is downloaded from the database app, under data files.";
pub const NO_DATA_FILES: &str = "datafiles:no-data-files\nThis folder has no Parquet, CSV or JSON files in it.";
pub const NOT_A_DATA_FILE: &str = "datafiles:not-a-data-file\nThis is not a Parquet, CSV/TSV or JSON/NDJSON file.";

/// Rows a result holds when nobody said how many.
pub const DEFAULT_ROWS: usize = 1000;
/// The most a result holds, whatever was asked: the grid is for looking, an export is for the rest.
pub const MAX_ROWS: usize = 50_000;

const DESCRIBE_TIMEOUT: Duration = Duration::from_secs(120);
const QUERY_TIMEOUT: Duration = Duration::from_secs(600);
const PROFILE_TIMEOUT: Duration = Duration::from_secs(900);
const EXPORT_TIMEOUT: Duration = Duration::from_secs(1800);

/// Names this module gives its own tables and macros inside a run.
const INTERNAL_PREFIX: &str = "cf_";

// ---------------------------------------------------------------------------
// What is on disk
// ---------------------------------------------------------------------------

/// Folders that are never data: dependencies, build output, and anything hidden.
const SKIPPED_DIRS: &[&str] = &["node_modules", "target", "dist", "build", "venv", "__pycache__", "vendor", "bower_components"];
/// How much of a tree is looked at before giving up on it.
const MAX_WALKED: usize = 60_000;
const MAX_DEPTH: usize = 12;

struct DataFile {
    path: PathBuf,
    format: Format,
    /// The extension that says so, compression included (`csv.gz`).
    extension: String,
    bytes: u64,
}

/// Every data file under `root`, in a stable order. `visit` answers whether to go on.
fn walk(root: &Path, mut visit: impl FnMut(DataFile) -> bool) {
    let mut budget = MAX_WALKED;
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        let mut folders = Vec::new();
        for entry in entries {
            if budget == 0 {
                return;
            }
            budget -= 1;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            // Links are not followed: a link out of the folder would be a way out of it.
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if depth < MAX_DEPTH && !name.starts_with('.') && !SKIPPED_DIRS.contains(&name) {
                    folders.push((entry.path(), depth + 1));
                }
            } else if kind.is_file() {
                if let Some((format, extension)) = Format::of_name(name) {
                    let bytes = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
                    if !visit(DataFile { path: entry.path(), format, extension, bytes }) {
                        return;
                    }
                }
            }
        }
        // Depth first, in name order: the stack takes them reversed.
        stack.extend(folders.into_iter().rev());
    }
}

/// What a path the user picked is, before it becomes a table.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub path: String,
    pub folder: bool,
    pub format: Format,
    /// `1` for a file; for a folder, the files of `format` in it.
    pub files: u64,
    pub bytes: u64,
    /// A table name nobody in `taken` has.
    pub table: String,
}

/// Reads what `path` is. A folder is the format most of its data files are — it is read as one
/// table, so it can only be one.
pub fn inspect(path: &str, taken: &[String]) -> Result<SourceInfo, String> {
    let location = Path::new(path);
    if !location.is_absolute() {
        return Err(format!("{path} is not a full path."));
    }
    let meta = std::fs::metadata(location).map_err(|e| format!("{path}: {e}"))?;
    let table = sql::table_name(location, taken);
    if !meta.is_dir() {
        let format = Format::of_path(location).ok_or_else(|| NOT_A_DATA_FILE.to_string())?;
        return Ok(SourceInfo { path: path.to_string(), folder: false, format, files: 1, bytes: meta.len(), table });
    }
    let mut tally: Vec<(Format, u64, u64)> = Format::ALL.iter().map(|format| (*format, 0, 0)).collect();
    walk(location, |file| {
        if let Some(entry) = tally.iter_mut().find(|(format, _, _)| *format == file.format) {
            entry.1 += 1;
            entry.2 += file.bytes;
        }
        true
    });
    // The first of the largest: Parquet before CSV before JSON on a tie.
    let (format, files, bytes) = tally.iter().copied().rev().max_by_key(|(_, files, _)| *files).unwrap_or((Format::Parquet, 0, 0));
    if files == 0 {
        return Err(NO_DATA_FILES.to_string());
    }
    Ok(SourceInfo { path: path.to_string(), folder: true, format, files, bytes, table })
}

/// A data file found in a repository.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub path: String,
    /// From the folder that was searched, with forward slashes.
    pub relative: String,
    pub format: Format,
    pub bytes: u64,
}

/// The most files one search hands back.
const MAX_FOUND: usize = 400;
/// A `.json` smaller than this is a manifest or a setting, not a table worth listing. The picker
/// still opens any file; this only keeps `package.json` out of the list.
const MIN_JSON_BYTES: u64 = 64 * 1024;

/// The data files under `root` — a repository of the workspace, for the picker.
pub fn find(root: &str) -> Result<Vec<Found>, String> {
    let location = Path::new(root);
    if !location.is_dir() {
        return Err(format!("{root} is not a folder."));
    }
    let mut found = Vec::new();
    walk(location, |file| {
        let config = file.format == Format::Json && file.extension == "json" && file.bytes < MIN_JSON_BYTES;
        let lock = file.path.file_name().is_some_and(|name| name == "package-lock.json" || name == "composer.lock");
        if !config && !lock {
            let relative = file.path.strip_prefix(location).unwrap_or(&file.path).to_string_lossy().replace('\\', "/");
            found.push(Found { path: file.path.display().to_string(), relative, format: file.format, bytes: file.bytes });
        }
        found.len() < MAX_FOUND
    });
    Ok(found)
}

/// Checks the sources a run was handed and reads how each stands on disk.
fn locate(sources: &[Source]) -> Result<Vec<Located>, String> {
    let mut located = Vec::with_capacity(sources.len());
    for (index, source) in sources.iter().enumerate() {
        let table = source.table.trim();
        if table.is_empty() || table.len() > 128 || table.chars().any(char::is_control) {
            return Err(format!("{:?} is not a name a table can have.", source.table));
        }
        if table.to_ascii_lowercase().starts_with(INTERNAL_PREFIX) {
            return Err(format!("Table names starting with {INTERNAL_PREFIX} are kept for the app's own: rename {table}."));
        }
        if sources[..index].iter().any(|other| other.table.trim().eq_ignore_ascii_case(table)) {
            return Err(format!("Two files are both called {table}: rename one."));
        }
        let path = Path::new(&source.path);
        if !path.is_absolute() {
            return Err(format!("{} is not a full path.", source.path));
        }
        let meta = std::fs::metadata(path).map_err(|e| format!("{}: {e}", source.path))?;
        let mut extensions = Vec::new();
        if meta.is_dir() {
            walk(path, |file| {
                if file.format == source.format && !extensions.contains(&file.extension) {
                    extensions.push(file.extension);
                }
                true
            });
            if extensions.is_empty() {
                return Err(NO_DATA_FILES.to_string());
            }
            extensions.sort();
        }
        located.push(Located {
            source: Source { table: table.to_string(), path: source.path.clone(), format: source.format },
            folder: meta.is_dir(),
            extensions,
        });
    }
    Ok(located)
}

// ---------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------

fn nonce() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// What DuckDB said, as the error of a run. `shift` moves its line numbers back to the user's
/// (`sql::describe`); `confined` says the run was held to its files, so a refusal to open one is
/// worded as that.
fn failure(stderr: &str, shift: i64, confined: bool) -> String {
    let text = output::shift_lines(&output::first_error(stderr), shift);
    if text.is_empty() {
        return "DuckDB stopped without saying why.".to_string();
    }
    if confined && output::is_outside(&text) {
        return format!("datafiles:outside\n{text}");
    }
    text
}

/// The start of every command line: an empty init file, stop at the first error, rows as JSON lines.
fn base_arguments(init: &Path, bail: bool) -> Vec<String> {
    let mut args = vec!["-init".to_string(), init.display().to_string()];
    if bail {
        args.push("-bail".to_string());
    }
    args.push("-jsonlines".to_string());
    args
}

fn push_sql(args: &mut Vec<String>, sql: impl Into<String>) {
    args.push("-c".to_string());
    args.push(sql.into());
}

/// Runs to the end, keeping every line — for the small, fixed outputs (a schema, a profile).
async fn run_collecting(
    engine: &engine::Engine,
    args: &[String],
    cancel: &CancellationToken,
    timeout: Duration,
) -> Result<(Vec<String>, run::Finished), String> {
    /// Far above any schema or profile; a guard against a value that is a document.
    const MAX_BYTES: usize = 32 * 1024 * 1024;
    let mut lines = Vec::new();
    let mut bytes = 0usize;
    let finished = run::lines(&engine.path, args, cancel, timeout, |line| {
        bytes += line.len();
        lines.push(line.to_string());
        if bytes > MAX_BYTES { Flow::Stop } else { Flow::Continue }
    })
    .await?;
    Ok((lines, finished))
}

/// The columns of a statement that reads, without running it.
async fn columns_of(
    engine: &engine::Engine,
    located: &[Located],
    statement: &str,
    kind: Kind,
    cancel: &CancellationToken,
) -> Result<Vec<DbColumn>, String> {
    let (_, init) = run::work_dir()?;
    let nonce = nonce();
    // Everything but the rows: the same marks, so the same reader.
    let mut args = sql::arguments(&init, &sql::prelude(located, run::threads(), false, &[]), &[], statement, Some(kind), None, &nonce);
    args.truncate(args.len() - 4);
    let mut collector = Collector::new(&nonce, 0);
    let finished = run::lines(&engine.path, &args, cancel, DESCRIBE_TIMEOUT, |line| collector.line(line)).await?;
    let collected = collector.finish();
    if !finished.success {
        return Err(failure(&finished.stderr, if collected.reached_describe { -1 } else { 0 }, true));
    }
    Ok(collected.columns)
}

/// A table's columns, and when they were counted its rows and how many are NULL in each.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSchema {
    pub table: String,
    pub columns: Vec<DbColumn>,
    pub row_count: Option<u64>,
    /// One per column, in order; `None` for a column the count did not reach (a very wide table).
    pub nulls: Option<Vec<Option<u64>>>,
}

/// One pass over `table` that counts its rows and, per column, the values that are not NULL —
/// as many columns as the command line carries.
fn counts_statement(table: &str, columns: &[DbColumn]) -> (String, usize) {
    let mut list = String::from("count(*) AS n");
    let mut covered = 0;
    for (i, column) in columns.iter().enumerate() {
        let item = format!(", count({}) AS c{i}", sql::ident(&column.name));
        if list.len() + item.len() > profile::SCRIPT_BUDGET {
            break;
        }
        list.push_str(&item);
        covered = i + 1;
    }
    (format!("SELECT {list} FROM {}", sql::ident(table)), covered)
}

fn table_in<'a>(located: &'a [Located], table: &str) -> Result<&'a Located, String> {
    located
        .iter()
        .find(|entry| entry.source.table.eq_ignore_ascii_case(table.trim()))
        .ok_or_else(|| format!("There is no table called {table} among the opened files."))
}

pub async fn describe(
    engine: &engine::Engine,
    sources: &[Source],
    table: &str,
    counts: bool,
    cancel: &CancellationToken,
) -> Result<TableSchema, String> {
    let located = locate(sources)?;
    let table = table_in(&located, table)?.source.table.clone();
    let columns = columns_of(engine, &located, &format!("SELECT * FROM {}", sql::ident(&table)), Kind::Query, cancel).await?;
    if !counts {
        return Ok(TableSchema { table, columns, row_count: None, nulls: None });
    }
    let (_, init) = run::work_dir()?;
    let nonce = nonce();
    let (statement, covered) = counts_statement(&table, &columns);
    let mut args = base_arguments(&init, true);
    push_sql(&mut args, sql::prelude(&located, run::threads(), false, &[]));
    push_sql(&mut args, sql::mark(&nonce, "counts"));
    push_sql(&mut args, statement);
    let (lines, finished) = run_collecting(engine, &args, cancel, QUERY_TIMEOUT).await?;
    if !finished.success {
        return Err(failure(&finished.stderr, 0, true));
    }
    let parts = output::sections(lines.iter().map(String::as_str), &nonce);
    let row = parts.iter().find(|(name, _)| name == "counts").and_then(|(_, rows)| rows.first());
    let number = |key: &str| row.and_then(|row| row.0.iter().find(|(name, _)| name == key)).and_then(|(_, value)| value.as_u64());
    let row_count = number("n");
    let nulls = row_count.map(|total| {
        (0..columns.len()).map(|i| if i < covered { number(&format!("c{i}")).map(|filled| total.saturating_sub(filled)) } else { None }).collect()
    });
    Ok(TableSchema { table, columns, row_count, nulls })
}

/// A result, as the grid takes it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub columns: Vec<DbColumn>,
    /// `None` is NULL; everything else is the value as DuckDB prints it.
    pub rows: Vec<Vec<Option<String>>>,
    /// The row limit cut it short.
    pub truncated: bool,
    pub duration_ms: u64,
}

/// Runs `sql` over `sources`. Not `writable`: one statement, which must read, held to those
/// files. `writable`: a script, on a session whose file system is open — the user's own switch.
pub async fn query(
    engine: &engine::Engine,
    sources: &[Source],
    sql: &str,
    max_rows: usize,
    writable: bool,
    cancel: &CancellationToken,
) -> Result<QueryResult, String> {
    let started = Instant::now();
    let located = locate(sources)?;
    let (earlier, last, kind) = if writable {
        let (mut statements, kind) = sql::script(sql)?;
        let last = statements.pop().unwrap_or_default();
        (statements, last, kind)
    } else {
        let (statement, kind) = sql::read_only(sql)?;
        (Vec::new(), statement, Some(kind))
    };
    let (_, init) = run::work_dir()?;
    let nonce = nonce();
    let prelude = sql::prelude(&located, run::threads(), writable, &[]);
    let max_rows = max_rows.clamp(1, MAX_ROWS);
    // One more than is shown: the row that proves there were more.
    let args = sql::arguments(&init, &prelude, &earlier, &last, kind, Some(max_rows + 1), &nonce);
    let mut collector = Collector::new(&nonce, max_rows);
    let finished = run::lines(&engine.path, &args, cancel, QUERY_TIMEOUT, |line| collector.line(line)).await?;
    let collected = collector.finish();
    if !finished.stopped && !finished.success {
        // Described, the statement sits one line lower than it was written — and so does a
        // query when it runs, inside its `LIMIT` (`sql::arguments`).
        let describing = collected.reached_describe && !collected.reached_rows && kind.is_some_and(|kind| kind != Kind::Explain);
        let lowered = describing || (collected.reached_rows && kind == Some(Kind::Query));
        return Err(failure(&finished.stderr, if lowered { -1 } else { 0 }, !writable));
    }
    Ok(QueryResult {
        columns: collected.columns,
        rows: collected.rows,
        truncated: collected.truncated,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

/// What to profile: one of the opened tables, or the result of a statement that reads.
pub enum Target<'a> {
    Table(&'a str),
    Statement(&'a str),
}

/// Profiles `target` — see [`profile`](mod@profile). `full` measures every row instead of a sample.
pub async fn profile(
    engine: &engine::Engine,
    sources: &[Source],
    target: Target<'_>,
    full: bool,
    cancel: &CancellationToken,
) -> Result<profile::Profile, String> {
    let started = Instant::now();
    let located = locate(sources)?;
    let (statement, kind) = match target {
        Target::Table(table) => (format!("SELECT * FROM {}", sql::ident(&table_in(&located, table)?.source.table)), Kind::Query),
        Target::Statement(text) => sql::read_only(text)?,
    };
    let relation = match kind {
        // On lines of its own: the statement may end in a `--` comment.
        Kind::Query => format!("(\n{statement}\n)"),
        Kind::Meta => format!("(SELECT * FROM (\n{statement}\n))"),
        Kind::Explain => return Err("A plan is not a table: there is nothing in it to profile.".to_string()),
    };
    let columns = columns_of(engine, &located, &statement, kind, cancel).await?;
    if columns.is_empty() {
        return Err("This result has no columns to profile.".to_string());
    }
    let (_, init) = run::work_dir()?;
    let nonce = nonce();
    let (statements, covered) = profile::script(&relation, &columns, (!full).then_some(profile::SAMPLE_ROWS), &nonce);
    // No `-bail`: a figure DuckDB cannot compute for one column's type leaves that figure empty,
    // not the whole profile.
    let mut args = base_arguments(&init, false);
    push_sql(&mut args, sql::prelude(&located, run::threads(), false, &[]));
    for statement in statements {
        push_sql(&mut args, statement);
    }
    let (lines, finished) = run_collecting(engine, &args, cancel, PROFILE_TIMEOUT).await?;
    let parts = output::sections(lines.iter().map(String::as_str), &nonce);
    profile::shape(&columns, covered, &parts, started.elapsed().as_millis() as u64).ok_or_else(|| failure(&finished.stderr, 0, true))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exported {
    pub path: String,
    pub bytes: u64,
    pub duration_ms: u64,
}

/// Writes the result of a statement that reads to `destination`, every row of it.
pub async fn export(
    engine: &engine::Engine,
    sources: &[Source],
    sql: &str,
    destination: &Path,
    format: sql::ExportFormat,
    cancel: &CancellationToken,
) -> Result<Exported, String> {
    let started = Instant::now();
    let located = locate(sources)?;
    let (statement, kind) = sql::read_only(sql)?;
    let folder = destination.parent().filter(|dir| dir.is_dir()).ok_or_else(|| format!("{} is not in a folder that exists.", destination.display()))?;
    let copy = sql::export_statement(&statement, kind, &destination.display().to_string(), format)
        .ok_or_else(|| "A plan is not rows: there is nothing in it to export.".to_string())?;
    let (_, init) = run::work_dir()?;
    let mut args = base_arguments(&init, true);
    // The read stays held to its files; the one folder added is where the result lands.
    push_sql(&mut args, sql::prelude(&located, run::threads(), false, &[folder.display().to_string()]));
    push_sql(&mut args, copy);
    let outcome = run::lines(&engine.path, &args, cancel, EXPORT_TIMEOUT, |_| Flow::Continue).await;
    let failed = match &outcome {
        Ok(finished) if finished.success => None,
        Ok(finished) => Some(failure(&finished.stderr, 0, true)),
        Err(error) => Some(error.clone()),
    };
    if let Some(error) = failed {
        // DuckDB writes beside the destination and renames at the end; a run that was stopped
        // leaves that file behind.
        if let Some(name) = destination.file_name() {
            let _ = std::fs::remove_file(folder.join(format!("tmp_{}", name.to_string_lossy())));
        }
        return Err(error);
    }
    let bytes = std::fs::metadata(destination).map(|meta| meta.len()).unwrap_or(0);
    Ok(Exported { path: destination.display().to_string(), bytes, duration_ms: started.elapsed().as_millis() as u64 })
}

#[cfg(test)]
mod tests;
