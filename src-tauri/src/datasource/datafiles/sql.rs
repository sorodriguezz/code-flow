//! The SQL handed to DuckDB, and the statements that are let through to it.
//!
//! Everything here is text in, text out, so it is tested without the binary: which reader a file
//! gets, the settings and views every run starts with, what counts as a statement that only reads,
//! and the command line itself.
//!
//! # What keeps a query where it was pointed
//!
//! Two things, and neither trusts the other:
//!
//! - **DuckDB's own lock.** Each file is a view; then `enable_external_access` goes off with the
//!   opened files as the only `allowed_paths` / `allowed_directories`, and `lock_configuration`
//!   keeps it that way. `read_text('/etc/hosts')`, a URL, `INSTALL httpfs`, `ATTACH`, `getenv` —
//!   each is refused by DuckDB itself (checked against 1.2.0, 1.4.0 and 2.0.1). Extensions are
//!   never installed or loaded on demand, so nothing here opens the network.
//! - **The statement gate** ([`read_only`]). One statement, opening with a word that only reads.
//!   `COPY … TO` to a file that is itself allowed is the case the lock alone would not stop.
//!
//! # The command line, not stdin
//!
//! Every statement goes in its own `-c`. The shell reads a `-c` that *starts* with a dot as one of
//! its own commands — `.shell` runs a program — and anything else as SQL, dots and all. So nothing
//! is ever passed that starts with one: the user's statement is refused if it does, and is handed
//! over behind a space besides.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// The kinds of file DuckDB reads without an extension it would have to download.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Parquet,
    Csv,
    Json,
}

/// The compressions DuckDB reads through for CSV and JSON, as a second extension.
const COMPRESSED: &[&str] = &["gz", "zst"];

impl Format {
    pub const ALL: [Format; 3] = [Format::Parquet, Format::Csv, Format::Json];

    /// The extensions that mean this format, without the dot.
    pub fn extensions(self) -> &'static [&'static str] {
        match self {
            Format::Parquet => &["parquet", "pq"],
            Format::Csv => &["csv", "tsv", "tab", "psv"],
            Format::Json => &["json", "ndjson", "jsonl"],
        }
    }

    fn reader(self) -> &'static str {
        match self {
            Format::Parquet => "read_parquet",
            Format::Csv => "read_csv",
            Format::Json => "read_json",
        }
    }

    /// What a file is, by its name: `orders.parquet`, `events.ndjson`, `log.csv.gz`.
    pub fn of_path(path: &Path) -> Option<Format> {
        Self::of_name(path.file_name()?.to_str()?).map(|(format, _)| format)
    }

    /// The format of a file name and the extension that says so, compression included
    /// (`csv.gz`) — the tail a folder's glob has to end with.
    pub fn of_name(name: &str) -> Option<(Format, String)> {
        let lower = name.to_ascii_lowercase();
        let mut parts = lower.rsplit('.');
        let last = parts.next()?;
        let (extension, compression) = if COMPRESSED.contains(&last) { (parts.next()?, Some(last)) } else { (last, None) };
        // A name that is only an extension (`.csv`) is a hidden file, not a table.
        parts.next().filter(|stem| !stem.is_empty())?;
        let format = Format::ALL.into_iter().find(|format| format.extensions().contains(&extension))?;
        match compression {
            // Parquet compresses inside the file; `x.parquet.gz` is not something DuckDB reads.
            Some(_) if format == Format::Parquet => None,
            Some(compression) => Some((format, format!("{extension}.{compression}"))),
            None => Some((format, extension.to_string())),
        }
    }
}

/// One opened file — or a folder read as one table — and the name the SQL calls it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub table: String,
    pub path: String,
    pub format: Format,
}

/// A [`Source`] as it stands on disk: whether it is a folder, and for a folder the extensions its
/// files really have — a glob that matches nothing is an error to DuckDB, not an empty table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Located {
    pub source: Source,
    pub folder: bool,
    pub extensions: Vec<String>,
}

/// `'text'`, as a SQL string.
pub fn literal(text: &str) -> String {
    format!("'{}'", text.replace('\'', "''"))
}

/// `"name"`, as a SQL identifier.
pub fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// A folder's path as a glob's prefix: no trailing separator, and forward slashes, which DuckDB
/// takes on every system.
fn glob_root(path: &str) -> String {
    let unified = if cfg!(windows) { path.replace('\\', "/") } else { path.to_string() };
    unified.trim_end_matches('/').to_string()
}

/// The table function call that reads a source.
pub fn relation(located: &Located) -> String {
    let reader = located.source.format.reader();
    if !located.folder {
        return format!("{reader}({})", literal(&located.source.path));
    }
    let root = glob_root(&located.source.path);
    let globs: Vec<String> = located.extensions.iter().map(|ext| literal(&format!("{root}/**/*.{ext}"))).collect();
    // Files of one dataset drift: a column added in March is missing from January's file.
    format!("{reader}([{}], union_by_name=true)", globs.join(", "))
}

/// A table name for a file: its name without the extension, in the characters an unquoted
/// identifier takes, and not one of `taken`.
pub fn table_name(path: &Path, taken: &[String]) -> String {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    let stem = match Format::of_name(name) {
        Some((_, extension)) => &name[..name.len() - extension.len() - 1],
        None => name,
    };
    let mut base = String::new();
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
        } else if !base.ends_with('_') && !base.is_empty() {
            base.push('_');
        }
    }
    let mut base = base.trim_end_matches('_').to_string();
    if base.is_empty() {
        base = "data".to_string();
    }
    // `2024_sales` is not an identifier, and `select` is not a table anyone can name bare.
    if base.starts_with(|c: char| c.is_ascii_digit()) || RESERVED.contains(&base.as_str()) {
        base.insert_str(0, "t_");
    }
    let mut candidate = base.clone();
    let mut n = 2;
    while taken.iter().any(|name| name.eq_ignore_ascii_case(&candidate)) {
        candidate = format!("{base}_{n}");
        n += 1;
    }
    candidate
}

/// Words a table cannot be called without quotes — the ones a file is likely to be named after.
const RESERVED: &[&str] = &[
    "all", "and", "as", "case", "column", "create", "default", "desc", "distinct", "end", "from", "group", "in", "join", "limit",
    "not", "null", "on", "or", "order", "select", "table", "then", "to", "union", "user", "using", "values", "when", "where", "with",
];

/// What every run starts with: no extension fetched or loaded behind the user's back, the files as
/// views, and then the door shut on everything else — see the module's notes.
///
/// `writable` leaves the local file system open (the user switched this session to allow changes)
/// but still locks the settings, so on-demand extensions stay off for it too. `also` are folders
/// the run may reach besides the sources: where an export lands.
pub fn prelude(sources: &[Located], threads: usize, writable: bool, also: &[String]) -> String {
    let mut sql = String::from("SET autoinstall_known_extensions=false; SET autoload_known_extensions=false;");
    if threads > 0 {
        sql.push_str(&format!(" SET threads={threads};"));
    }
    for located in sources {
        sql.push_str(&format!(" CREATE VIEW {} AS SELECT * FROM {};", ident(&located.source.table), relation(located)));
    }
    if !writable {
        let files: Vec<String> = sources.iter().filter(|s| !s.folder).map(|s| literal(&s.source.path)).collect();
        let folders: Vec<String> = sources
            .iter()
            .filter(|s| s.folder)
            .map(|s| literal(&s.source.path))
            .chain(also.iter().map(|dir| literal(dir)))
            .collect();
        sql.push_str(&format!(" SET allowed_paths=[{}];", files.join(", ")));
        sql.push_str(&format!(" SET allowed_directories=[{}];", folders.join(", ")));
        sql.push_str(" SET enable_external_access=false;");
    }
    sql.push_str(" SET lock_configuration=true;");
    sql
}

// ---------------------------------------------------------------------------
// Statements
// ---------------------------------------------------------------------------

/// Splits a script at the semicolons that end statements — not the ones inside a string, a quoted
/// name, a comment or a dollar-quoted body. Statements with nothing but comments are dropped.
pub fn split_statements(sql: &str) -> Vec<String> {
    let bytes = sql.as_bytes();
    let mut statements = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\'' | b'"' => i = skip_quoted(bytes, i),
            b'-' if bytes.get(i + 1) == Some(&b'-') => i = skip_line(bytes, i),
            b'/' if bytes.get(i + 1) == Some(&b'*') => i = skip_block(bytes, i),
            b'$' => i = skip_dollar(sql, i),
            b';' => {
                statements.push(&sql[start..i]);
                i += 1;
                start = i;
            }
            _ => i += 1,
        }
    }
    statements.push(&sql[start..]);
    statements.into_iter().map(str::trim).filter(|s| !significant(s).is_empty()).map(str::to_string).collect()
}

/// Past the closing quote of the string or quoted name that opens at `at` (a doubled quote is the
/// quote itself), or the end when it never closes.
fn skip_quoted(bytes: &[u8], at: usize) -> usize {
    let quote = bytes[at];
    let mut i = at + 1;
    while i < bytes.len() {
        if bytes[i] == quote {
            if bytes.get(i + 1) == Some(&quote) {
                i += 2;
                continue;
            }
            return i + 1;
        }
        i += 1;
    }
    bytes.len()
}

fn skip_line(bytes: &[u8], at: usize) -> usize {
    bytes[at..].iter().position(|&b| b == b'\n').map_or(bytes.len(), |n| at + n + 1)
}

/// Block comments nest, as in PostgreSQL.
fn skip_block(bytes: &[u8], at: usize) -> usize {
    let mut depth = 0usize;
    let mut i = at;
    while i < bytes.len() {
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            depth += 1;
            i += 2;
        } else if bytes[i] == b'*' && bytes.get(i + 1) == Some(&b'/') {
            depth -= 1;
            i += 2;
            if depth == 0 {
                return i;
            }
        } else {
            i += 1;
        }
    }
    bytes.len()
}

/// `$$ … $$` or `$tag$ … $tag$`; a lone `$` (a parameter, `$1`) is one character.
fn skip_dollar(sql: &str, at: usize) -> usize {
    let rest = &sql[at + 1..];
    let Some(close) = rest.find('$') else { return at + 1 };
    let tag = &rest[..close];
    if !tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') || tag.starts_with(|c: char| c.is_ascii_digit()) {
        return at + 1;
    }
    let delimiter = &sql[at..at + close + 2];
    let body = at + delimiter.len();
    sql[body..].find(delimiter).map_or(sql.len(), |end| body + end + delimiter.len())
}

/// A statement from its first character that is not blank space or a comment.
fn significant(statement: &str) -> &str {
    let bytes = statement.as_bytes();
    let mut i = 0;
    loop {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if bytes.get(i) == Some(&b'-') && bytes.get(i + 1) == Some(&b'-') {
            i = skip_line(bytes, i);
        } else if bytes.get(i) == Some(&b'/') && bytes.get(i + 1) == Some(&b'*') {
            i = skip_block(bytes, i);
        } else {
            return &statement[i.min(bytes.len())..];
        }
    }
}

/// The word a statement opens with, upper-cased — past the parentheses of `(SELECT …) UNION …`.
fn leading_word(statement: &str) -> (String, &str) {
    let mut rest = significant(statement);
    while let Some(inner) = rest.strip_prefix('(') {
        rest = significant(inner);
    }
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(rest.len());
    (rest[..end].to_ascii_uppercase(), &rest[end..])
}

/// What a statement that only reads is, for how its columns are learnt before its rows arrive.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `SELECT`, `WITH`, `FROM`, `VALUES`, `TABLE`, `PIVOT`: `DESCRIBE` takes it as it is.
    Query,
    /// `DESCRIBE`, `SUMMARIZE`, `SHOW`: described as a subquery.
    Meta,
    /// `EXPLAIN`: the plan comes back as text, not rows.
    Explain,
}

fn kind_of(statement: &str) -> Option<Kind> {
    let (word, rest) = leading_word(statement);
    match word.as_str() {
        "SELECT" | "WITH" | "FROM" | "VALUES" | "TABLE" | "PIVOT" | "UNPIVOT" => Some(Kind::Query),
        "DESCRIBE" | "DESC" | "SUMMARIZE" | "SHOW" => Some(Kind::Meta),
        // `EXPLAIN ANALYZE` runs what it explains, so what follows has to be a read as well.
        "EXPLAIN" => {
            let mut rest = significant(rest);
            if let Some(after) = strip_word(rest, "ANALYZE") {
                rest = significant(after);
            }
            if rest.starts_with('(') {
                rest = significant(&rest[skip_parenthesised(rest)..]);
            }
            (kind_of(rest) == Some(Kind::Query)).then_some(Kind::Explain)
        }
        _ => None,
    }
}

fn strip_word<'a>(text: &'a str, word: &str) -> Option<&'a str> {
    let head = text.get(..word.len())?;
    let boundary = text[word.len()..].chars().next().is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
    (head.eq_ignore_ascii_case(word) && boundary).then(|| &text[word.len()..])
}

/// The length of the parenthesised group `text` opens with.
fn skip_parenthesised(text: &str) -> usize {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\'' | b'"' => {
                i = skip_quoted(bytes, i);
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
        i += 1;
    }
    bytes.len()
}

/// Errors the window words in the user's language: a code, a newline, and the sentence in English
/// for whoever reads it raw (a chat model, the log).
pub mod refusal {
    pub const EMPTY: &str = "datafiles:empty\nThere is no statement to run.";
    pub const ONE_STATEMENT: &str =
        "datafiles:one-statement\nOne statement at a time here: run them one by one, or allow changes for this session to run a script.";
    pub const READ_ONLY: &str = "datafiles:read-only\nOnly statements that read run here (SELECT, WITH, FROM, VALUES, DESCRIBE, SUMMARIZE, SHOW, EXPLAIN). Allow changes for this session to run anything else.";
    pub const EXTENSIONS: &str =
        "datafiles:extensions\nExtensions are not installed or loaded here: this runs with what DuckDB ships, and never opens the network.";
    pub const TOO_LONG: &str = "datafiles:too-long\nThis statement is too long to hand to DuckDB from here.";
}

/// The most SQL one run carries. A command line is all there is to carry it, and Windows gives a
/// whole one 32,767 characters.
pub const MAX_SQL: usize = if cfg!(windows) { 20_000 } else { 100_000 };

/// The one statement of `sql`, if it only reads.
pub fn read_only(sql: &str) -> Result<(String, Kind), String> {
    let mut statements = split_statements(sql);
    let statement = match statements.len() {
        0 => return Err(refusal::EMPTY.to_string()),
        1 => statements.remove(0),
        _ => return Err(refusal::ONE_STATEMENT.to_string()),
    };
    if statement.len() > MAX_SQL {
        return Err(refusal::TOO_LONG.to_string());
    }
    let kind = kind_of(&statement).ok_or_else(|| refusal::READ_ONLY.to_string())?;
    Ok((statement, kind))
}

/// The statements of a script the user allowed to change things, in order, with what the last one
/// is when it reads. Still refused: a shell command (a leading dot) and anything that fetches or
/// loads an extension.
pub fn script(sql: &str) -> Result<(Vec<String>, Option<Kind>), String> {
    let statements = split_statements(sql);
    if statements.is_empty() {
        return Err(refusal::EMPTY.to_string());
    }
    if statements.iter().map(String::len).sum::<usize>() > MAX_SQL {
        return Err(refusal::TOO_LONG.to_string());
    }
    for statement in &statements {
        let (word, rest) = leading_word(statement);
        if significant(statement).starts_with('.') {
            return Err(refusal::READ_ONLY.to_string());
        }
        let extension = matches!(word.as_str(), "INSTALL" | "LOAD" | "FORCE")
            || (word == "UPDATE" && strip_word(significant(rest), "EXTENSIONS").is_some());
        if extension {
            return Err(refusal::EXTENSIONS.to_string());
        }
    }
    let kind = statements.last().and_then(|last| kind_of(last));
    Ok((statements, kind))
}

// ---------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------

/// The line stdout carries between the parts of a run, so each part's rows are told from the
/// next's. `nonce` is new for every run: a result cannot forge it.
pub fn mark(nonce: &str, part: &str) -> String {
    format!("SELECT {} AS cf_mark", literal(&format!("{nonce}:{part}")))
}

/// That line as DuckDB prints it.
pub fn mark_line(nonce: &str, part: &str) -> String {
    format!("{{\"cf_mark\":\"{nonce}:{part}\"}}")
}

/// The statement that names a read's columns and types without running it.
///
/// The user's text starts on a line of its own in both shapes, so a line number in an error is
/// one more than the user's — [`super::output::shift_lines`] takes it back.
fn describe(statement: &str, kind: Kind) -> Option<String> {
    match kind {
        Kind::Query => Some(format!("DESCRIBE\n{statement}")),
        Kind::Meta => Some(format!("DESCRIBE SELECT * FROM (\n{statement}\n)")),
        Kind::Explain => None,
    }
}

/// The arguments of a run: the settings and views, whatever the script does first, then the last
/// statement — its columns, a mark, its rows as JSON lines.
///
/// `-init` names an empty file so the user's own `~/.duckdbrc` is not read (`-no-init` exists only
/// from 2.0); `-bail` stops at the first error, so what stderr holds is that error and nothing
/// that followed from it.
///
/// `limit` is the most rows the caller will read. A query is run inside a `LIMIT` of that many:
/// DuckDB 1.x works out a whole result before it prints its first row, so reading a few rows of
/// a large file and stopping would still have computed — and spilled to disk — all of it. The
/// query starts on a line of its own there too, one lower than the user wrote it.
pub fn arguments(
    init: &Path,
    prelude: &str,
    earlier: &[String],
    last: &str,
    kind: Option<Kind>,
    limit: Option<usize>,
    nonce: &str,
) -> Vec<String> {
    let mut args = vec!["-init".to_string(), init.display().to_string(), "-bail".to_string(), "-jsonlines".to_string()];
    let mut push = |sql: String| {
        args.push("-c".to_string());
        args.push(sql);
    };
    push(prelude.to_string());
    for statement in earlier {
        push(format!(" {statement}"));
    }
    push(mark(nonce, "describe"));
    if let Some(sql) = kind.and_then(|kind| describe(last, kind)) {
        push(sql);
    }
    push(mark(nonce, "rows"));
    match (kind, limit) {
        (Some(Kind::Query), Some(limit)) => push(format!("SELECT * FROM (\n{last}\n) LIMIT {limit}")),
        _ => push(format!(" {last}")),
    }
    args
}

/// A result written to a file by DuckDB itself.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Parquet,
    Json,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ExportFormat::Csv => "csv",
            ExportFormat::Parquet => "parquet",
            ExportFormat::Json => "json",
        }
    }

    fn options(self) -> &'static str {
        match self {
            ExportFormat::Csv => "(FORMAT csv, HEADER)",
            ExportFormat::Parquet => "(FORMAT parquet)",
            // One array, so the file is JSON any reader takes — not one object per line.
            ExportFormat::Json => "(FORMAT json, ARRAY true)",
        }
    }
}

/// `COPY (…) TO 'file'` for a statement that reads.
pub fn export_statement(statement: &str, kind: Kind, destination: &str, format: ExportFormat) -> Option<String> {
    let query = match kind {
        Kind::Query => statement.to_string(),
        Kind::Meta => format!("SELECT * FROM (\n{statement}\n)"),
        Kind::Explain => return None,
    };
    // The closing parenthesis on its own line: the statement may end in a `--` comment.
    Some(format!("COPY (\n{query}\n) TO {} {}", literal(destination), format.options()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(table: &str, path: &str, format: Format) -> Located {
        Located { source: Source { table: table.into(), path: path.into(), format }, folder: false, extensions: Vec::new() }
    }

    #[test]
    fn a_file_is_what_its_name_says() {
        assert_eq!(Format::of_path(Path::new("/data/orders.parquet")), Some(Format::Parquet));
        assert_eq!(Format::of_path(Path::new("/data/Orders.CSV")), Some(Format::Csv));
        assert_eq!(Format::of_path(Path::new("/data/events.ndjson")), Some(Format::Json));
        assert_eq!(Format::of_name("log.csv.gz"), Some((Format::Csv, "csv.gz".to_string())));
        assert_eq!(Format::of_name("log.jsonl.zst"), Some((Format::Json, "jsonl.zst".to_string())));
        assert_eq!(Format::of_name("orders.parquet.gz"), None);
        assert_eq!(Format::of_name("notes.txt"), None);
        assert_eq!(Format::of_name(".csv"), None);
        assert_eq!(Format::of_name("csv"), None);
    }

    #[test]
    fn a_file_and_a_folder_read_through_the_right_function() {
        assert_eq!(relation(&file("o", "/d/it's.parquet", Format::Parquet)), "read_parquet('/d/it''s.parquet')");
        let folder = Located {
            source: Source { table: "logs".into(), path: "/d/logs/".into(), format: Format::Csv },
            folder: true,
            extensions: vec!["csv".into(), "csv.gz".into()],
        };
        assert_eq!(relation(&folder), "read_csv(['/d/logs/**/*.csv', '/d/logs/**/*.csv.gz'], union_by_name=true)");
    }

    #[test]
    fn a_table_is_named_after_its_file() {
        let none: [String; 0] = [];
        assert_eq!(table_name(Path::new("/d/Orders 2024.parquet"), &none), "orders_2024");
        assert_eq!(table_name(Path::new("/d/2024-sales.csv.gz"), &none), "t_2024_sales");
        assert_eq!(table_name(Path::new("/d/select.csv"), &none), "t_select");
        assert_eq!(table_name(Path::new("/d/ñ.csv"), &none), "data");
        assert_eq!(table_name(Path::new("/d/logs"), &none), "logs");
        assert_eq!(table_name(Path::new("/d/orders.csv"), &["orders".to_string(), "ORDERS_2".to_string()]), "orders_3");
    }

    #[test]
    fn a_run_starts_locked_to_its_files() {
        let folder = Located {
            source: Source { table: "parts".into(), path: "/d/parts".into(), format: Format::Parquet },
            folder: true,
            extensions: vec!["parquet".into()],
        };
        let sql = prelude(&[file("orders", "/d/orders.parquet", Format::Parquet), folder], 4, false, &[]);
        assert!(sql.starts_with("SET autoinstall_known_extensions=false; SET autoload_known_extensions=false; SET threads=4;"));
        assert!(sql.contains("CREATE VIEW \"orders\" AS SELECT * FROM read_parquet('/d/orders.parquet');"));
        assert!(sql.contains("SET allowed_paths=['/d/orders.parquet'];"));
        assert!(sql.contains("SET allowed_directories=['/d/parts'];"));
        // The lock comes after the views and the lists it guards, and is the last thing said.
        let access = sql.find("SET enable_external_access=false;").unwrap();
        assert!(access > sql.find("SET allowed_directories").unwrap());
        assert!(sql.ends_with("SET lock_configuration=true;"));
    }

    #[test]
    fn a_session_that_allows_changes_keeps_the_disk_but_not_the_settings() {
        let sql = prelude(&[file("orders", "/d/orders.parquet", Format::Parquet)], 0, true, &[]);
        assert!(!sql.contains("enable_external_access"));
        assert!(!sql.contains("threads"));
        assert!(sql.contains("autoload_known_extensions=false"));
        assert!(sql.ends_with("SET lock_configuration=true;"));
    }

    #[test]
    fn an_export_may_write_where_it_was_sent() {
        let sql = prelude(&[file("orders", "/d/orders.parquet", Format::Parquet)], 0, false, &["/out".to_string()]);
        assert!(sql.contains("SET allowed_directories=['/out'];"));
    }

    #[test]
    fn statements_split_at_their_own_semicolons() {
        assert_eq!(split_statements("select 1; select 2;"), vec!["select 1", "select 2"]);
        assert_eq!(split_statements("select ';' as a, \"x;y\" from t -- c; d\n; ;"), vec!["select ';' as a, \"x;y\" from t -- c; d"]);
        assert_eq!(split_statements("select /* a; /* b; */ c; */ 1; select $$ x; y $$; select $t$ ; $t$"), vec![
            "select /* a; /* b; */ c; */ 1",
            "select $$ x; y $$",
            "select $t$ ; $t$"
        ]);
        assert_eq!(split_statements("select 'it''s; fine'"), vec!["select 'it''s; fine'"]);
        assert_eq!(split_statements("select $1; select 2"), vec!["select $1", "select 2"]);
        assert!(split_statements("  -- nothing\n /* at all */ ; ").is_empty());
        assert_eq!(split_statements("select 'ñ;é'; select 'ü'"), vec!["select 'ñ;é'", "select 'ü'"]);
    }

    #[test]
    fn only_reads_pass_the_gate() {
        for sql in [
            "select 1",
            "  -- which\n SELECT * FROM orders;",
            "with x as (select 1) select * from x",
            "FROM orders LIMIT 3",
            "values (1, 2)",
            "(select 1) union all (select 2)",
            "PIVOT orders ON shipped USING count(*)",
        ] {
            assert_eq!(read_only(sql).map(|(_, kind)| kind), Ok(Kind::Query), "{sql}");
        }
        for sql in ["describe orders", "SUMMARIZE orders", "show tables", "desc orders"] {
            assert_eq!(read_only(sql).map(|(_, kind)| kind), Ok(Kind::Meta), "{sql}");
        }
        for sql in ["explain select 1", "EXPLAIN ANALYZE SELECT 1", "explain (format json) select 1"] {
            assert_eq!(read_only(sql).map(|(_, kind)| kind), Ok(Kind::Explain), "{sql}");
        }
    }

    #[test]
    fn what_writes_or_reaches_out_is_refused() {
        for sql in [
            "copy (select 1) to '/tmp/x.csv'",
            "COPY orders TO 'orders.parquet'",
            "create table t as select 1",
            "insert into t values (1)",
            "attach '/tmp/x.db' as x",
            "install httpfs",
            "load httpfs",
            "set enable_external_access=true",
            "pragma enable_profiling",
            "call something()",
            "export database '/tmp/x'",
            ".shell echo hi",
            "  .shell echo hi",
            "-- a comment\n.shell echo hi",
            "/* a comment */ .system ls",
            "explain analyze copy (select 1) to '/tmp/x.csv'",
            "explain analyze insert into t values (1)",
            "selectx 1",
        ] {
            assert_eq!(read_only(sql), Err(refusal::READ_ONLY.to_string()), "{sql}");
        }
        assert_eq!(read_only("select 1; select 2"), Err(refusal::ONE_STATEMENT.to_string()));
        assert_eq!(read_only("select 1; copy (select 1) to '/tmp/x'"), Err(refusal::ONE_STATEMENT.to_string()));
        assert_eq!(read_only("  -- nothing "), Err(refusal::EMPTY.to_string()));
        assert_eq!(read_only(&format!("select '{}'", "x".repeat(MAX_SQL))), Err(refusal::TOO_LONG.to_string()));
    }

    #[test]
    fn a_script_may_change_things_but_not_run_programs_or_fetch_extensions() {
        let (statements, kind) = script("create table t as select 1 as a; insert into t values (2); select * from t").unwrap();
        assert_eq!(statements.len(), 3);
        assert_eq!(kind, Some(Kind::Query));
        assert_eq!(script("create table t (a int)").unwrap().1, None);
        assert_eq!(script("select 1;\n.shell echo hi"), Err(refusal::READ_ONLY.to_string()));
        for sql in ["install httpfs", "select 1; LOAD httpfs", "force install httpfs", "update extensions"] {
            assert_eq!(script(sql), Err(refusal::EXTENSIONS.to_string()), "{sql}");
        }
        assert!(script("update t set a = 1").is_ok());
        assert_eq!(script(" ; "), Err(refusal::EMPTY.to_string()));
    }

    #[test]
    fn the_command_line_never_starts_an_argument_with_a_dot() {
        let args = arguments(Path::new("/tmp/init.sql"), "SET x=1;", &["create table t (a int)".into()], "select * from t", Some(Kind::Query), None, "n0");
        assert_eq!(&args[..4], ["-init", "/tmp/init.sql", "-bail", "-jsonlines"]);
        let sql: Vec<&String> = args[4..].chunks(2).inspect(|pair| assert_eq!(pair[0], "-c")).map(|pair| &pair[1]).collect();
        assert_eq!(sql, [
            "SET x=1;",
            " create table t (a int)",
            "SELECT 'n0:describe' AS cf_mark",
            "DESCRIBE\nselect * from t",
            "SELECT 'n0:rows' AS cf_mark",
            " select * from t",
        ]);
        assert!(sql.iter().all(|arg| !arg.starts_with('.')));
        assert_eq!(mark_line("n0", "rows"), "{\"cf_mark\":\"n0:rows\"}");
    }

    #[test]
    fn a_plan_is_not_described_and_a_summary_is_described_as_a_subquery() {
        let explain = arguments(Path::new("i"), "p", &[], "explain select 1", Some(Kind::Explain), Some(11), "n");
        assert_eq!(explain.last().unwrap(), " explain select 1");
        assert!(!explain.iter().any(|arg| arg.starts_with("DESCRIBE")));
        let meta = arguments(Path::new("i"), "p", &[], "summarize orders", Some(Kind::Meta), Some(11), "n");
        assert!(meta.contains(&"DESCRIBE SELECT * FROM (\nsummarize orders\n)".to_string()));
        assert_eq!(meta.last().unwrap(), " summarize orders");
    }

    #[test]
    fn a_query_is_asked_for_no_more_rows_than_will_be_read() {
        let args = arguments(Path::new("i"), "p", &[], "select * from big -- all of it", Some(Kind::Query), Some(501), "n");
        // The comment cannot swallow the closing parenthesis, and the columns are still learnt
        // from the statement as written.
        assert_eq!(args.last().unwrap(), "SELECT * FROM (\nselect * from big -- all of it\n) LIMIT 501");
        assert!(args.contains(&"DESCRIBE\nselect * from big -- all of it".to_string()));
        // A statement nobody could classify runs as it is.
        let unknown = arguments(Path::new("i"), "p", &[], "copy t to 'x.csv'", None, Some(501), "n");
        assert_eq!(unknown.last().unwrap(), " copy t to 'x.csv'");
    }

    #[test]
    fn an_export_wraps_the_read_and_survives_a_trailing_comment() {
        let sql = export_statement("select 1 -- one", Kind::Query, "/out/it's.csv", ExportFormat::Csv).unwrap();
        assert_eq!(sql, "COPY (\nselect 1 -- one\n) TO '/out/it''s.csv' (FORMAT csv, HEADER)");
        let meta = export_statement("summarize orders", Kind::Meta, "/out/s.parquet", ExportFormat::Parquet).unwrap();
        assert!(meta.starts_with("COPY (\nSELECT * FROM (\nsummarize orders\n)\n) TO '/out/s.parquet'"));
        assert_eq!(export_statement("explain select 1", Kind::Explain, "/out/p.json", ExportFormat::Json), None);
    }
}
