//! A table's profile: for every column how full it is, how varied, where its values lie and which
//! come up most.
//!
//! One DuckDB run does it. The rows are counted, then copied — all of them, or a uniform sample
//! when there are more than [`SAMPLE_ROWS`] — into a table in the run's memory, and every figure
//! is read from that copy:
//!
//! - `SUMMARIZE` gives each column's minimum, maximum, mean, deviation and quartiles;
//! - one small statement per column counts its values and its distinct values exactly;
//! - another lists its most frequent values;
//! - and for numbers and dates a third puts the values in [`BINS`] equal-width bins.
//!
//! Copying first is what keeps this honest about large files: a CSV would otherwise be parsed once
//! per column, and the figures of a sample all describe the same rows. When it sampled, the
//! profile says so and how many rows it looked at; the total is always the real one.
//!
//! The statements are three macros and their calls, kept short because a command line is all
//! there is to carry them ([`script`] stops adding columns at its budget and says how many made it).

use serde::Serialize;
use serde_json::Value;

use super::output::Pairs;
use super::sql::{ident, mark};
use crate::datasource::DbColumn;

/// The most rows a profile copies and measures. Beyond it, a uniform sample of this many.
pub const SAMPLE_ROWS: u64 = 500_000;

/// How many bins a number's or a date's distribution is drawn in.
pub const BINS: u32 = 12;

/// How many of a column's most frequent values are kept.
pub const TOP_VALUES: u32 = 6;

/// The most characters of generated per-column SQL — see the module's notes, and `sql::MAX_SQL`.
pub const SCRIPT_BUDGET: usize = 20_000;

/// The longest a frequent value is shown: a column of documents would otherwise carry them whole.
const MAX_VALUE_CHARS: usize = 120;

/// What a column holds, as far as the profile draws it differently.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ColumnKind {
    Number,
    /// A date or a timestamp: its distribution runs along time.
    Temporal,
    Boolean,
    Text,
    /// Lists, structs, blobs, times of day: counted and listed, not binned.
    Other,
}

pub fn kind_of_type(type_name: &str) -> ColumnKind {
    let upper = type_name.trim().to_ascii_uppercase();
    // `DECIMAL(18,3)[]` is a list, and a `STRUCT(a INTEGER)` is not a number.
    if upper.ends_with(']') || upper.starts_with("STRUCT") || upper.starts_with("MAP") || upper.starts_with("UNION") {
        return ColumnKind::Other;
    }
    let base = upper.split('(').next().unwrap_or_default().trim();
    match base {
        "TINYINT" | "SMALLINT" | "INTEGER" | "BIGINT" | "HUGEINT" | "UTINYINT" | "USMALLINT" | "UINTEGER" | "UBIGINT" | "UHUGEINT"
        | "FLOAT" | "DOUBLE" | "DECIMAL" | "REAL" | "INT" | "INT1" | "INT2" | "INT4" | "INT8" | "NUMERIC" => ColumnKind::Number,
        "DATE" | "TIMESTAMP" | "TIMESTAMP WITH TIME ZONE" | "TIMESTAMPTZ" | "TIMESTAMP_S" | "TIMESTAMP_MS" | "TIMESTAMP_NS" | "DATETIME" => {
            ColumnKind::Temporal
        }
        "BOOLEAN" | "BOOL" => ColumnKind::Boolean,
        "VARCHAR" | "TEXT" | "STRING" | "CHAR" | "BPCHAR" | "UUID" | "ENUM" => ColumnKind::Text,
        _ => ColumnKind::Other,
    }
}

/// The statements of a profile, each one a `-c`, and how many of `columns` they cover.
///
/// `source` is a relation the run can read — a view's quoted name, or a parenthesised query.
/// `sample` is the most rows to copy; `None` copies them all.
pub fn script(source: &str, columns: &[DbColumn], sample: Option<u64>, nonce: &str) -> (Vec<String>, usize) {
    let sampling = match sample {
        // Reservoir: exactly this many rows, each as likely as any other, and all of them when the
        // table is smaller. Repeatable, so profiling twice shows the same figures.
        Some(rows) => format!(" USING SAMPLE reservoir({rows} ROWS) REPEATABLE (42)"),
        None => String::new(),
    };
    let mut statements = vec![
        mark(nonce, "total"),
        format!("SELECT count(*) AS n FROM {source}"),
        format!("CREATE TEMP TABLE cf_p AS SELECT * FROM {source}{sampling}"),
        "CREATE MACRO cf_col(i, x) AS TABLE SELECT i AS i, count(x) AS nn, count(DISTINCT x) AS d FROM cf_p".to_string(),
        format!(
            "CREATE MACRO cf_top(i, x) AS TABLE SELECT i AS i, x::VARCHAR AS v, count(*) AS c FROM cf_p WHERE x IS NOT NULL \
             GROUP BY 2 ORDER BY 3 DESC, 2 LIMIT {TOP_VALUES}"
        ),
        format!(
            "CREATE MACRO cf_hist(i, x) AS TABLE WITH r AS (SELECT min(x) AS lo, max(x) AS hi FROM cf_p WHERE isfinite(x)) \
             SELECT i AS i, CASE WHEN hi = lo THEN 0 ELSE least(floor((x - lo) / ((hi - lo) / {BINS})), {last}) END::INTEGER AS b, \
             count(*) AS c, any_value(lo) AS lo, any_value(hi) AS hi FROM cf_p, r WHERE x IS NOT NULL AND isfinite(x) GROUP BY 2 ORDER BY 2",
            last = BINS - 1
        ),
        mark(nonce, "rows"),
        "SELECT count(*) AS n FROM cf_p".to_string(),
        mark(nonce, "summary"),
        "SUMMARIZE cf_p".to_string(),
    ];

    let mut counts = String::new();
    let mut tops = String::new();
    let mut hists = String::new();
    let mut covered = 0;
    for (i, column) in columns.iter().enumerate() {
        let name = ident(&column.name);
        let count = format!("FROM cf_col({i},{name});");
        let top = format!("FROM cf_top({i},{name});");
        let hist = match kind_of_type(&column.type_name) {
            ColumnKind::Number => format!("FROM cf_hist({i},{name}::DOUBLE);"),
            ColumnKind::Temporal => format!("FROM cf_hist({i},epoch({name}));"),
            _ => String::new(),
        };
        if counts.len() + tops.len() + hists.len() + count.len() + top.len() + hist.len() > SCRIPT_BUDGET {
            break;
        }
        counts.push_str(&count);
        tops.push_str(&top);
        hists.push_str(&hist);
        covered = i + 1;
    }
    for (part, sql) in [("cols", counts), ("top", tops), ("hist", hists)] {
        statements.push(mark(nonce, part));
        if !sql.is_empty() {
            statements.push(sql);
        }
    }
    (statements, covered)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopValue {
    pub value: String,
    pub count: u64,
}

/// A column's values in equal-width bins from `lo` to `hi`. For a temporal column the two are
/// seconds since 1970, and the window writes them as dates.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Histogram {
    pub lo: f64,
    pub hi: f64,
    pub bins: Vec<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnProfile {
    pub name: String,
    pub type_name: String,
    pub kind: ColumnKind,
    /// Values that are not NULL, among the rows measured.
    pub count: u64,
    pub nulls: u64,
    /// 0–100.
    pub null_percent: f64,
    /// Exact among the rows measured; an estimate when the exact count could not be had.
    pub distinct: Option<u64>,
    pub distinct_exact: bool,
    pub min: Option<String>,
    pub max: Option<String>,
    pub mean: Option<String>,
    pub std: Option<String>,
    pub q25: Option<String>,
    pub q50: Option<String>,
    pub q75: Option<String>,
    pub top: Vec<TopValue>,
    pub histogram: Option<Histogram>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    /// Every row of the table.
    pub total_rows: u64,
    /// The rows the figures were measured on.
    pub measured_rows: u64,
    pub sampled: bool,
    /// How many columns the table has; `columns` may hold fewer of a very wide one.
    pub total_columns: usize,
    pub columns: Vec<ColumnProfile>,
    pub duration_ms: u64,
}

fn field<'a>(row: &'a Pairs, key: &str) -> Option<&'a Value> {
    row.0.iter().find(|(name, _)| name == key).map(|(_, value)| value)
}

fn number(row: &Pairs, key: &str) -> Option<u64> {
    match field(row, key)? {
        Value::Number(n) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

fn float(row: &Pairs, key: &str) -> Option<f64> {
    match field(row, key)? {
        Value::Number(n) => n.as_f64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
    .filter(|value| value.is_finite())
}

fn text(row: &Pairs, key: &str) -> Option<String> {
    match field(row, key)? {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    }
}

fn clipped(value: String) -> String {
    if value.chars().count() <= MAX_VALUE_CHARS {
        return value;
    }
    let mut short: String = value.chars().take(MAX_VALUE_CHARS).collect();
    short.push('…');
    short
}

/// The profile, from the run's parts (`output::sections`) and the columns that were asked about.
///
/// A part that is missing or short — a statement DuckDB refused for one column's type — leaves
/// that figure empty rather than failing the rest. `None` when the run never got as far as
/// measuring: the caller reports what stderr said.
pub fn shape(columns: &[DbColumn], covered: usize, parts: &[(String, Vec<Pairs>)], duration_ms: u64) -> Option<Profile> {
    let part = |name: &str| parts.iter().find(|(part, _)| part == name).map(|(_, rows)| rows.as_slice());
    let measured_rows = part("rows")?.first().and_then(|row| number(row, "n"))?;
    let total_rows = part("total").and_then(|rows| rows.first()).and_then(|row| number(row, "n")).unwrap_or(measured_rows);
    let summary = part("summary")?;
    let counts = part("cols").unwrap_or_default();
    let tops = part("top").unwrap_or_default();
    let hists = part("hist").unwrap_or_default();
    let index = |row: &Pairs| number(row, "i").map(|i| i as usize);

    let profiled = columns
        .iter()
        .take(covered)
        .enumerate()
        .map(|(i, column)| {
            // By position first: `SUMMARIZE` lists the columns in order, and two may share a name.
            let stats = summary
                .get(i)
                .filter(|row| text(row, "column_name").as_deref() == Some(column.name.as_str()))
                .or_else(|| summary.iter().find(|row| text(row, "column_name").as_deref() == Some(column.name.as_str())));
            let exact = counts.iter().find(|row| index(row) == Some(i));
            let count = exact.and_then(|row| number(row, "nn")).unwrap_or_else(|| {
                // What `SUMMARIZE` rounds to two decimals, when the exact count failed.
                let percent = stats.and_then(|row| float(row, "null_percentage")).unwrap_or(0.0);
                measured_rows - ((percent / 100.0) * measured_rows as f64).round() as u64
            });
            let nulls = measured_rows.saturating_sub(count);
            let distinct_exact = exact.and_then(|row| number(row, "d"));
            let stat = |key: &str| stats.and_then(|row| text(row, key));
            let kind = kind_of_type(&column.type_name);
            let bins: Vec<&Pairs> = hists.iter().filter(|row| index(row) == Some(i)).collect();
            let histogram = bins.first().and_then(|first| {
                let (lo, hi) = (float(first, "lo")?, float(first, "hi")?);
                let mut filled = vec![0u64; BINS as usize];
                for row in &bins {
                    let at = number(row, "b")? as usize;
                    *filled.get_mut(at)? = number(row, "c")?;
                }
                Some(Histogram { lo, hi, bins: filled })
            });
            ColumnProfile {
                name: column.name.clone(),
                type_name: column.type_name.clone(),
                kind,
                count,
                nulls,
                null_percent: if measured_rows == 0 { 0.0 } else { nulls as f64 * 100.0 / measured_rows as f64 },
                distinct: distinct_exact.or_else(|| stats.and_then(|row| number(row, "approx_unique"))),
                distinct_exact: distinct_exact.is_some(),
                min: stat("min"),
                max: stat("max"),
                // The mean of a text column is not a thing; `SUMMARIZE` leaves it NULL already,
                // and a date's is kept — it is the middle of the period.
                mean: stat("avg"),
                std: stat("std"),
                q25: stat("q25"),
                q50: stat("q50"),
                q75: stat("q75"),
                top: tops
                    .iter()
                    .filter(|row| index(row) == Some(i))
                    .filter_map(|row| Some(TopValue { value: clipped(text(row, "v")?), count: number(row, "c")? }))
                    .collect(),
                histogram,
            }
        })
        .collect();

    Some(Profile {
        total_rows,
        measured_rows,
        sampled: measured_rows < total_rows,
        total_columns: columns.len(),
        columns: profiled,
        duration_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::datasource::datafiles::output::sections;

    fn columns() -> Vec<DbColumn> {
        vec![
            DbColumn::new("order_id", "BIGINT"),
            DbColumn::new("customer", "VARCHAR"),
            DbColumn::new("placed_on", "DATE"),
            DbColumn::new("tags", "VARCHAR[]"),
        ]
    }

    #[test]
    fn types_are_sorted_by_how_they_are_drawn() {
        assert_eq!(kind_of_type("BIGINT"), ColumnKind::Number);
        assert_eq!(kind_of_type("DECIMAL(18,3)"), ColumnKind::Number);
        assert_eq!(kind_of_type("TIMESTAMP WITH TIME ZONE"), ColumnKind::Temporal);
        assert_eq!(kind_of_type("date"), ColumnKind::Temporal);
        assert_eq!(kind_of_type("BOOLEAN"), ColumnKind::Boolean);
        assert_eq!(kind_of_type("VARCHAR"), ColumnKind::Text);
        assert_eq!(kind_of_type("TIME"), ColumnKind::Other);
        assert_eq!(kind_of_type("INTEGER[]"), ColumnKind::Other);
        assert_eq!(kind_of_type("STRUCT(a INTEGER, b VARCHAR)"), ColumnKind::Other);
        assert_eq!(kind_of_type("DECIMAL(18,3)[]"), ColumnKind::Other);
    }

    #[test]
    fn the_script_counts_copies_and_measures_each_column() {
        let (statements, covered) = script("\"orders\"", &columns(), Some(500_000), "n");
        assert_eq!(covered, 4);
        assert_eq!(statements[0], "SELECT 'n:total' AS cf_mark");
        assert_eq!(statements[1], "SELECT count(*) AS n FROM \"orders\"");
        assert_eq!(statements[2], "CREATE TEMP TABLE cf_p AS SELECT * FROM \"orders\" USING SAMPLE reservoir(500000 ROWS) REPEATABLE (42)");
        let joined = statements.join("\n");
        assert!(joined.contains("FROM cf_col(0,\"order_id\");FROM cf_col(1,\"customer\");FROM cf_col(2,\"placed_on\");FROM cf_col(3,\"tags\");"));
        assert!(joined.contains("FROM cf_top(3,\"tags\");"));
        // Numbers and dates get bins; text and lists do not.
        assert!(joined.contains("FROM cf_hist(0,\"order_id\"::DOUBLE);FROM cf_hist(2,epoch(\"placed_on\"));"));
        assert!(!joined.contains("cf_hist(1,") && !joined.contains("cf_hist(3,"));
        assert!(statements.iter().all(|statement| !statement.starts_with('.')));
    }

    #[test]
    fn profiling_everything_does_not_sample() {
        let (statements, _) = script("(\nselect 1 as a\n)", &[DbColumn::new("a", "INTEGER")], None, "n");
        assert_eq!(statements[2], "CREATE TEMP TABLE cf_p AS SELECT * FROM (\nselect 1 as a\n)");
    }

    #[test]
    fn a_very_wide_table_is_profiled_as_far_as_the_command_line_goes() {
        let wide: Vec<DbColumn> = (0..2000).map(|i| DbColumn::new(format!("a_rather_long_column_name_{i}"), "DOUBLE")).collect();
        let (statements, covered) = script("\"wide\"", &wide, Some(10), "n");
        assert!(covered > 100 && covered < wide.len(), "{covered}");
        let per_column: usize = statements.iter().filter(|s| s.starts_with("FROM cf_")).map(String::len).sum();
        assert!(per_column <= SCRIPT_BUDGET);
        assert!(!statements.join("").contains(&format!("cf_col({covered},")));
    }

    #[test]
    fn a_quote_in_a_column_name_cannot_end_it() {
        let (statements, _) = script("\"t\"", &[DbColumn::new("a\"); DROP TABLE x; --", "VARCHAR")], None, "n");
        assert!(statements.join("\n").contains("FROM cf_col(0,\"a\"\"); DROP TABLE x; --\");"));
    }

    fn run_output() -> Vec<&'static str> {
        vec![
            r#"{"cf_mark":"n:total"}"#,
            r#"{"n":2000000}"#,
            r#"{"cf_mark":"n:rows"}"#,
            r#"{"n":1000}"#,
            r#"{"cf_mark":"n:summary"}"#,
            r#"{"column_name":"order_id","column_type":"BIGINT","min":"1","max":"1000","approx_unique":977,"avg":"500.5","std":"288.8","q25":"250","q50":"500","q75":"750","count":1000,"null_percentage":"0.00"}"#,
            r#"{"column_name":"customer","column_type":"VARCHAR","min":"customer_0","max":"customer_6","approx_unique":8,"avg":null,"std":null,"q25":null,"q50":null,"q75":null,"count":1000,"null_percentage":"20.00"}"#,
            r#"{"column_name":"placed_on","column_type":"DATE","min":"2024-01-01","max":"2024-03-30","approx_unique":91,"avg":"2024-02-14 02:38:24","std":null,"q25":"2024-01-22","q50":"2024-02-14","q75":"2024-03-08","count":1000,"null_percentage":"0.00"}"#,
            r#"{"column_name":"tags","column_type":"VARCHAR[]","min":"[a]","max":"[z]","approx_unique":40,"avg":null,"std":null,"q25":null,"q50":null,"q75":null,"count":1000,"null_percentage":"12.50"}"#,
            r#"{"cf_mark":"n:cols"}"#,
            r#"{"i":0,"nn":1000,"d":1000}"#,
            r#"{"i":1,"nn":800,"d":7}"#,
            r#"{"i":2,"nn":1000,"d":90}"#,
            r#"{"cf_mark":"n:top"}"#,
            r#"{"i":1,"v":"customer_3","c":150}"#,
            r#"{"i":1,"v":"customer_1","c":140}"#,
            r#"{"i":3,"v":"[a, b]","c":9}"#,
            r#"{"cf_mark":"n:hist"}"#,
            r#"{"i":0,"b":0,"c":84,"lo":1.0,"hi":1000.0}"#,
            r#"{"i":0,"b":11,"c":83,"lo":1.0,"hi":1000.0}"#,
            r#"{"i":2,"b":3,"c":500,"lo":1704067200.0,"hi":1711756800.0}"#,
        ]
    }

    #[test]
    fn a_profile_is_shaped_from_the_runs_parts() {
        let parts = sections(run_output(), "n");
        let profile = shape(&columns(), 4, &parts, 12).unwrap();
        assert_eq!((profile.total_rows, profile.measured_rows, profile.sampled), (2_000_000, 1000, true));
        assert_eq!(profile.total_columns, 4);

        let id = &profile.columns[0];
        assert_eq!((id.kind, id.count, id.nulls, id.distinct, id.distinct_exact), (ColumnKind::Number, 1000, 0, Some(1000), true));
        assert_eq!((id.min.as_deref(), id.max.as_deref(), id.mean.as_deref(), id.q50.as_deref()), (Some("1"), Some("1000"), Some("500.5"), Some("500")));
        let histogram = id.histogram.as_ref().unwrap();
        assert_eq!((histogram.lo, histogram.hi, histogram.bins.len()), (1.0, 1000.0, 12));
        assert_eq!((histogram.bins[0], histogram.bins[1], histogram.bins[11]), (84, 0, 83));

        let customer = &profile.columns[1];
        assert_eq!((customer.count, customer.nulls, customer.null_percent, customer.distinct), (800, 200, 20.0, Some(7)));
        assert_eq!(customer.top, [TopValue { value: "customer_3".into(), count: 150 }, TopValue { value: "customer_1".into(), count: 140 }]);
        assert!(customer.histogram.is_none() && customer.mean.is_none());

        assert_eq!(profile.columns[2].kind, ColumnKind::Temporal);
        assert_eq!(profile.columns[2].histogram.as_ref().unwrap().bins[3], 500);
    }

    #[test]
    fn a_column_whose_exact_count_failed_falls_back_to_the_summary() {
        let parts = sections(run_output(), "n");
        let tags = &shape(&columns(), 4, &parts, 0).unwrap().columns[3];
        // No `cols` row for it: 12.5% of 1000 rows are NULL, and the distinct count is the estimate.
        assert_eq!((tags.count, tags.nulls, tags.distinct, tags.distinct_exact), (875, 125, Some(40), false));
        assert_eq!(tags.top.len(), 1);
    }

    #[test]
    fn a_small_table_is_not_a_sample_and_a_run_that_never_measured_is_no_profile() {
        let lines = [r#"{"cf_mark":"n:total"}"#, r#"{"n":3}"#, r#"{"cf_mark":"n:rows"}"#, r#"{"n":3}"#, r#"{"cf_mark":"n:summary"}"#];
        let profile = shape(&columns(), 4, &sections(lines, "n"), 0).unwrap();
        assert!(!profile.sampled);
        assert_eq!(profile.columns.len(), 4);
        assert_eq!(profile.columns[0].count, 3);
        assert_eq!(shape(&columns(), 4, &sections([r#"{"cf_mark":"n:total"}"#, r#"{"n":3}"#], "n"), 0), None);
    }

    #[test]
    fn only_the_columns_that_were_measured_are_reported() {
        let parts = sections(run_output(), "n");
        let profile = shape(&columns(), 2, &parts, 0).unwrap();
        assert_eq!((profile.columns.len(), profile.total_columns), (2, 4));
    }

    #[test]
    fn a_long_value_is_cut() {
        let long = "x".repeat(500);
        assert_eq!(clipped(long).chars().count(), MAX_VALUE_CHARS + 1);
        assert_eq!(clipped("short".into()), "short");
    }
}
