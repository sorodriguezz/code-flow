//! Reading what DuckDB prints: JSON lines into the grid's rows, and stderr into one error.
//!
//! A row is one line, an object whose keys are the column names in column order. Two things about
//! it are not plain JSON, and both are handled here rather than papered over with a lossy mode:
//!
//! - **`NaN`, `Infinity`, `-Infinity`** are printed bare (2.0 does; 1.x printed `null`). They are
//!   quoted before parsing, so a float column shows what it holds.
//! - **Two columns may share a name** (`SELECT 1 AS a, 2 AS a`), which a map would fold into one.
//!   A row is read as its pairs, in order, and matched to the described columns by position.
//!
//! Values cross to the window as text, like every other engine's (`datasource` module notes):
//! `None` is NULL, a nested value is its JSON.

use std::borrow::Cow;

use serde::de::{MapAccess, Visitor};
use serde::Deserialize;
use serde_json::Value;

use super::super::DbColumn;

/// One printed row: its keys and values as written, duplicates kept.
#[derive(Debug, PartialEq)]
pub struct Pairs(pub Vec<(String, Value)>);

impl<'de> Deserialize<'de> for Pairs {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct PairsVisitor;
        impl<'de> Visitor<'de> for PairsVisitor {
            type Value = Pairs;

            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a JSON object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Pairs, A::Error> {
                let mut pairs = Vec::with_capacity(map.size_hint().unwrap_or(0));
                while let Some(pair) = map.next_entry::<String, Value>()? {
                    pairs.push(pair);
                }
                Ok(Pairs(pairs))
            }
        }
        deserializer.deserialize_map(PairsVisitor)
    }
}

/// `line` with what JSON cannot spell — or `serde_json` cannot hold — put in quotes, outside
/// strings.
///
/// Always: the float words DuckDB 2 prints bare (`NaN`, `Infinity`, `-Infinity`) and the `1e999`
/// DuckDB 1 prints for an infinity, which no JSON parser takes for a number. With `numbers`, every
/// number that is a row's own value as well: a `HUGEINT` or a wide `DECIMAL` is printed bare by
/// DuckDB 1 and would come back rounded to a float, where the grid wants the digits as written.
/// A number inside a nested value stays one, so a struct is still shown as its JSON.
fn requote(line: &str, numbers: bool) -> Cow<'_, str> {
    if !numbers && !line.contains("NaN") && !line.contains("Infinity") && !line.contains("e999") {
        return Cow::Borrowed(line);
    }
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len() + 16);
    let mut in_string = false;
    let mut depth = 0usize;
    let mut i = 0;
    let mut copied = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_string {
            match b {
                b'\\' => i += 1,
                b'"' => in_string = false,
                _ => {}
            }
            i += 1;
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth = depth.saturating_sub(1),
            _ => {}
        }
        // Outside a string a row holds punctuation, `true`/`false`/`null`, and these.
        let word = ["-Infinity", "Infinity", "NaN"].into_iter().find(|word| bytes[i..].starts_with(word.as_bytes()));
        let token = match word {
            Some(word) => Some((word.len(), word)),
            None if b == b'-' || b.is_ascii_digit() => {
                let len = bytes[i..].iter().take_while(|c| c.is_ascii_digit() || matches!(c, b'-' | b'+' | b'.' | b'e' | b'E')).count();
                match &line[i..i + len] {
                    "1e999" => Some((len, "Infinity")),
                    "-1e999" => Some((len, "-Infinity")),
                    written if numbers && depth == 1 => Some((len, written)),
                    _ => {
                        // A number left as it is: step over all of it, so its digits are not
                        // taken for the start of another.
                        i += len;
                        continue;
                    }
                }
            }
            None => None,
        };
        match token {
            Some((len, text)) => {
                out.push_str(&line[copied..i]);
                out.push('"');
                out.push_str(text);
                out.push('"');
                i += len;
                copied = i;
            }
            None => i += 1,
        }
    }
    if copied == 0 {
        return Cow::Borrowed(line);
    }
    out.push_str(&line[copied..]);
    Cow::Owned(out)
}

/// A printed row, or `None` for a line that is not one (a plan's drawing, a blank). Numbers are
/// numbers: for the fixed, small outputs this module asks for itself — counts, a profile's parts.
pub fn parse_row(line: &str) -> Option<Pairs> {
    let line = line.trim();
    if !line.starts_with('{') {
        return None;
    }
    serde_json::from_str(&requote(line, false)).ok()
}

/// A row of the user's result: as [`parse_row`], with each number kept as the text DuckDB wrote.
pub fn parse_result_row(line: &str) -> Option<Pairs> {
    let line = line.trim();
    if !line.starts_with('{') {
        return None;
    }
    serde_json::from_str(&requote(line, true)).ok()
}

/// A value as the grid shows it.
pub fn cell(value: Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::String(text) => Some(text),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(number) => Some(number.to_string()),
        nested => Some(nested.to_string()),
    }
}

/// Whether to keep reading a run's output.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    Continue,
    /// Enough rows: the process can be stopped.
    Stop,
}

/// The most text one result holds, whatever its row count — a few rows of very large cells would
/// otherwise fill the window's memory under any row limit.
pub const MAX_RESULT_BYTES: usize = 48 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
enum Part {
    Before,
    Describe,
    Rows,
}

/// Gathers a run's last result from its lines — see [`super::sql::arguments`] for their order.
#[derive(Debug)]
pub struct Collector {
    describe_mark: String,
    rows_mark: String,
    part: Part,
    columns: Vec<DbColumn>,
    rows: Vec<Vec<Option<String>>>,
    /// Lines of the result that are not rows: `EXPLAIN` draws its plan as text.
    text: Vec<String>,
    max_rows: usize,
    bytes: usize,
    truncated: bool,
}

/// What a run produced.
#[derive(Debug, Default)]
pub struct Collected {
    pub columns: Vec<DbColumn>,
    pub rows: Vec<Vec<Option<String>>>,
    /// There was more than was kept.
    pub truncated: bool,
    /// The files opened and whatever a script did first went through: an error after this and
    /// before `reached_rows` is from describing the statement.
    pub reached_describe: bool,
    /// The statement itself was reached.
    pub reached_rows: bool,
}

impl Collector {
    pub fn new(nonce: &str, max_rows: usize) -> Self {
        Self {
            describe_mark: super::sql::mark_line(nonce, "describe"),
            rows_mark: super::sql::mark_line(nonce, "rows"),
            part: Part::Before,
            columns: Vec::new(),
            rows: Vec::new(),
            text: Vec::new(),
            max_rows,
            bytes: 0,
            truncated: false,
        }
    }

    pub fn line(&mut self, line: &str) -> Flow {
        let line = line.trim_end_matches(['\r', '\n']);
        if line == self.describe_mark {
            self.part = Part::Describe;
            return Flow::Continue;
        }
        if line == self.rows_mark {
            self.part = Part::Rows;
            return Flow::Continue;
        }
        match self.part {
            // What an earlier statement of a script printed: only the last result is shown.
            Part::Before => Flow::Continue,
            Part::Describe => {
                if let Some(Pairs(pairs)) = parse_row(line) {
                    let field = |key: &str| {
                        pairs.iter().find(|(name, _)| name == key).and_then(|(_, value)| value.as_str()).unwrap_or_default().to_string()
                    };
                    self.columns.push(DbColumn::new(field("column_name"), field("column_type")));
                }
                Flow::Continue
            }
            Part::Rows => self.row(line),
        }
    }

    fn row(&mut self, line: &str) -> Flow {
        if self.rows.len() + self.text.len() >= self.max_rows || self.bytes >= MAX_RESULT_BYTES {
            // This line is the one past the limit: proof there was more.
            self.truncated = true;
            return Flow::Stop;
        }
        self.bytes += line.len();
        let Some(Pairs(pairs)) = parse_result_row(line) else {
            if !line.trim().is_empty() || !self.text.is_empty() {
                self.text.push(line.to_string());
            }
            return Flow::Continue;
        };
        if self.columns.is_empty() {
            // Nothing described it (a `SHOW`, a statement of a script): the first row names the
            // columns, and their types stay unknown.
            self.columns = pairs.iter().map(|(name, _)| DbColumn::new(name.clone(), "")).collect();
        }
        let row = if pairs.len() == self.columns.len() {
            pairs.into_iter().map(|(_, value)| cell(value)).collect()
        } else {
            // A row that is not the shape that was described: matched by name, as far as it goes.
            let mut pairs = pairs;
            self.columns
                .iter()
                .map(|column| {
                    let at = pairs.iter().position(|(name, _)| *name == column.name)?;
                    cell(pairs.swap_remove(at).1)
                })
                .collect()
        };
        self.rows.push(row);
        Flow::Continue
    }

    pub fn finish(self) -> Collected {
        let reached_rows = self.part == Part::Rows;
        let reached_describe = self.part != Part::Before;
        if self.rows.is_empty() && !self.text.is_empty() {
            let mut text = self.text;
            while text.last().is_some_and(|line| line.trim().is_empty()) {
                text.pop();
            }
            return Collected {
                columns: vec![DbColumn::new("output", "VARCHAR")],
                rows: text.into_iter().map(|line| vec![Some(line)]).collect(),
                truncated: self.truncated,
                reached_describe,
                reached_rows,
            };
        }
        Collected { columns: self.columns, rows: self.rows, truncated: self.truncated, reached_describe, reached_rows }
    }
}

/// The lines between marks, by the mark that opened them — a profile's parts.
pub fn sections<'a>(lines: impl IntoIterator<Item = &'a str>, nonce: &str) -> Vec<(String, Vec<Pairs>)> {
    let prefix = format!("{{\"cf_mark\":\"{nonce}:");
    let mut out: Vec<(String, Vec<Pairs>)> = Vec::new();
    for line in lines {
        let line = line.trim_end_matches(['\r', '\n']);
        if let Some(name) = line.strip_prefix(&prefix).and_then(|rest| rest.strip_suffix("\"}")) {
            out.push((name.to_string(), Vec::new()));
        } else if let (Some((_, rows)), Some(row)) = (out.last_mut(), parse_row(line)) {
            rows.push(row);
        }
    }
    out
}

/// The first error of a run that carried on after it: what came next usually only follows from it
/// (a table that was never made is "not found" by every statement after).
pub fn first_error(stderr: &str) -> String {
    let is_heading = |line: &str| {
        line.split_once(" Error: ").is_some_and(|(kind, _)| !kind.is_empty() && kind.chars().all(|c| c.is_ascii_alphabetic() || c == ' '))
    };
    let mut block: Vec<&str> = Vec::new();
    for line in stderr.trim().lines() {
        if is_heading(line) && !block.is_empty() {
            break;
        }
        block.push(line);
    }
    block.join("\n").trim().to_string()
}

/// `LINE n:` in an error, moved by `by` — for a statement that was run a line lower than the user
/// wrote it.
pub fn shift_lines(error: &str, by: i64) -> String {
    let mut out = String::with_capacity(error.len());
    for (index, line) in error.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
        }
        let shifted = line.strip_prefix("LINE ").and_then(|rest| {
            let digits = rest.find(|c: char| !c.is_ascii_digit())?;
            let number: i64 = rest[..digits].parse().ok()?;
            rest[digits..].starts_with(':').then(|| {
                let moved = (number + by).max(1);
                // The caret line under it is aligned to the excerpt, which starts after `LINE n: `;
                // a number with fewer digits would leave the caret one column off.
                let pad = " ".repeat(number.to_string().len().saturating_sub(moved.to_string().len()));
                format!("LINE {moved}:{pad}{}", &rest[digits + 1..])
            })
        });
        out.push_str(shifted.as_deref().unwrap_or(line));
    }
    out
}

/// Whether an error is DuckDB refusing to open something the run was not given.
pub fn is_outside(error: &str) -> bool {
    error.contains("disabled by configuration") || error.contains("disabled through configuration")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(lines: &[&str], max_rows: usize) -> (Collected, bool) {
        let mut collector = Collector::new("n", max_rows);
        let mut stopped = false;
        for line in lines {
            if collector.line(line) == Flow::Stop {
                stopped = true;
                break;
            }
        }
        (collector.finish(), stopped)
    }

    fn texts(row: &[Option<String>]) -> Vec<Option<&str>> {
        row.iter().map(|cell| cell.as_deref()).collect()
    }

    #[test]
    fn floats_json_cannot_spell_are_kept_as_what_they_are() {
        assert_eq!(requote(r#"{"a":NaN,"b":Infinity,"c":-Infinity}"#, false), r#"{"a":"NaN","b":"Infinity","c":"-Infinity"}"#);
        // DuckDB 1 spells an infinity as a number no parser takes.
        assert_eq!(requote(r#"{"a":1e999,"b":-1e999,"c":1e99}"#, false), r#"{"a":"Infinity","b":"-Infinity","c":1e99}"#);
        // Inside a string they are the user's text, escapes and all.
        let text = r#"{"note":"NaN and \"Infinity\" and 1e999","x":1}"#;
        assert_eq!(requote(text, false), text);
        assert!(matches!(requote(r#"{"a":1}"#, false), Cow::Borrowed(_)));
        let row = parse_row(r#"{"a":NaN,"b":"x","n":7}"#).unwrap();
        assert_eq!(row.0[0].1, Value::String("NaN".into()));
        assert_eq!(row.0[2].1, serde_json::json!(7));
    }

    #[test]
    fn a_results_numbers_are_the_digits_duckdb_wrote() {
        // A HUGEINT and a wide DECIMAL, bare as DuckDB 1 prints them: a float would round both.
        let line = r#"{"h":170141183460469231731687303715884105727,"d":12345678901234567890.1234567890,"e":1e+20,"n":-0.5,"s":"12 apples, 3.5 kg","t":true,"z":null}"#;
        let Pairs(pairs) = parse_result_row(line).unwrap();
        let cells: Vec<Option<String>> = pairs.into_iter().map(|(_, value)| cell(value)).collect();
        assert_eq!(cells, [
            Some("170141183460469231731687303715884105727".to_string()),
            Some("12345678901234567890.1234567890".to_string()),
            Some("1e+20".to_string()),
            Some("-0.5".to_string()),
            Some("12 apples, 3.5 kg".to_string()),
            Some("true".to_string()),
            None,
        ]);
        // A nested value is still its JSON: the numbers inside it are not turned into text.
        let Pairs(pairs) = parse_result_row(r#"{"id":7,"nested":{"a":1,"b":[2,3.5]},"tags":[1,2],"after":-4}"#).unwrap();
        let cells: Vec<Option<String>> = pairs.into_iter().map(|(_, value)| cell(value)).collect();
        assert_eq!(cells, [Some("7".to_string()), Some(r#"{"a":1,"b":[2,3.5]}"#.to_string()), Some("[1,2]".to_string()), Some("-4".to_string())]);
        // A key that looks like a number, and a name with a brace in it, are strings like any other.
        let Pairs(pairs) = parse_result_row(r#"{"2024":1,"a{b":2}"#).unwrap();
        assert_eq!(pairs, [("2024".to_string(), Value::String("1".into())), ("a{b".to_string(), Value::String("2".into()))]);
    }

    #[test]
    fn a_row_keeps_its_order_and_its_repeated_names() {
        let Pairs(pairs) = parse_row(r#"{"b":1,"a":2,"b":null}"#).unwrap();
        let names: Vec<&str> = pairs.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["b", "a", "b"]);
        assert_eq!(parse_row("╭─ Column Data Scan ─╮"), None);
        assert_eq!(parse_row(""), None);
    }

    #[test]
    fn values_cross_as_text() {
        assert_eq!(cell(Value::Null), None);
        assert_eq!(cell(serde_json::json!("")), Some(String::new()));
        assert_eq!(cell(serde_json::json!(9007199254740993u64)), Some("9007199254740993".into()));
        assert_eq!(cell(serde_json::json!(false)), Some("false".into()));
        assert_eq!(cell(serde_json::json!({"a": [1, 2]})), Some(r#"{"a":[1,2]}"#.into()));
    }

    #[test]
    fn a_result_is_its_described_columns_and_its_rows() {
        let (result, stopped) = collect(
            &[
                r#"{"ignored":"an earlier statement"}"#,
                r#"{"cf_mark":"n:describe"}"#,
                r#"{"column_name":"id","column_type":"BIGINT","null":"YES","key":null,"default":null,"extra":null}"#,
                r#"{"column_name":"id","column_type":"VARCHAR","null":"YES","key":null,"default":null,"extra":null}"#,
                r#"{"cf_mark":"n:rows"}"#,
                r#"{"id":1,"id":"a"}"#,
                r#"{"id":2,"id":null}"#,
            ],
            100,
        );
        assert!(!stopped);
        assert!(result.reached_rows && !result.truncated);
        assert_eq!(result.columns.iter().map(|c| (c.name.as_str(), c.type_name.as_str())).collect::<Vec<_>>(), [("id", "BIGINT"), ("id", "VARCHAR")]);
        assert_eq!(texts(&result.rows[0]), [Some("1"), Some("a")]);
        assert_eq!(texts(&result.rows[1]), [Some("2"), None]);
    }

    #[test]
    fn an_empty_result_still_has_its_columns() {
        let (result, _) = collect(
            &[r#"{"cf_mark":"n:describe"}"#, r#"{"column_name":"id","column_type":"BIGINT"}"#, r#"{"cf_mark":"n:rows"}"#],
            100,
        );
        assert_eq!(result.columns.len(), 1);
        assert!(result.rows.is_empty() && result.reached_rows);
    }

    #[test]
    fn reading_stops_at_the_row_past_the_limit() {
        let (result, stopped) = collect(
            &[r#"{"cf_mark":"n:describe"}"#, r#"{"cf_mark":"n:rows"}"#, r#"{"a":1}"#, r#"{"a":2}"#, r#"{"a":3}"#, r#"{"a":4}"#],
            2,
        );
        assert!(stopped && result.truncated);
        assert_eq!(result.rows.len(), 2);
        // Exactly the limit is not "more".
        let (exact, stopped) = collect(&[r#"{"cf_mark":"n:rows"}"#, r#"{"a":1}"#, r#"{"a":2}"#], 2);
        assert!(!stopped && !exact.truncated);
    }

    #[test]
    fn undescribed_rows_name_their_own_columns() {
        let (result, _) = collect(&[r#"{"cf_mark":"n:describe"}"#, r#"{"cf_mark":"n:rows"}"#, r#"{"name":"orders"}"#], 10);
        assert_eq!(result.columns[0].name, "name");
        assert_eq!(result.columns[0].type_name, "");
        assert_eq!(texts(&result.rows[0]), [Some("orders")]);
    }

    #[test]
    fn a_plan_comes_back_as_its_lines() {
        let (result, _) = collect(&[r#"{"cf_mark":"n:rows"}"#, "", "┌─────┐", "│ SEQ │", "└─────┘", ""], 100);
        assert_eq!(result.columns[0].name, "output");
        assert_eq!(result.rows.len(), 3);
        assert_eq!(texts(&result.rows[1]), [Some("│ SEQ │")]);
    }

    #[test]
    fn an_error_before_the_rows_is_told_apart() {
        let (result, _) = collect(&[r#"{"cf_mark":"n:describe"}"#], 10);
        assert!(result.reached_describe && !result.reached_rows);
        let (result, _) = collect(&[r#"{"a":1}"#], 10);
        assert!(!result.reached_describe && !result.reached_rows);
    }

    #[test]
    fn a_marker_from_another_run_is_only_a_row() {
        let (result, _) = collect(&[r#"{"cf_mark":"n:rows"}"#, r#"{"cf_mark":"other:describe"}"#], 10);
        assert_eq!(texts(&result.rows[0]), [Some("other:describe")]);
    }

    #[test]
    fn a_profiles_parts_are_split_at_their_marks() {
        let lines = [r#"{"x":0}"#, r#"{"cf_mark":"n:total"}"#, r#"{"n":10}"#, r#"{"cf_mark":"n:top"}"#, r#"{"i":0,"v":"a","c":3}"#, r#"{"i":1,"v":"b","c":2}"#, r#"{"cf_mark":"n:hist"}"#];
        let parts = sections(lines, "n");
        assert_eq!(parts.iter().map(|(name, rows)| (name.as_str(), rows.len())).collect::<Vec<_>>(), [("total", 1), ("top", 2), ("hist", 0)]);
    }

    #[test]
    fn an_errors_line_number_is_the_users() {
        let error = "Parser Error: syntax error at or near \"bad\"\n\nLINE 2: SELEC bad\n              ^^^";
        assert_eq!(shift_lines(error, -1), "Parser Error: syntax error at or near \"bad\"\n\nLINE 1: SELEC bad\n              ^^^");
        assert_eq!(shift_lines("LINE 10: x\n         ^", -1), "LINE 9:  x\n         ^");
        assert_eq!(shift_lines("LINE 1: x", -1), "LINE 1: x");
        assert_eq!(shift_lines("LINEAR", -1), "LINEAR");
    }

    #[test]
    fn the_first_error_is_the_one_reported() {
        let stderr = "\nIO Error: No files found that match the pattern \"/d/nope.csv\"\n\nLINE 1: CREATE VIEW x\n        ^\nCatalog Error: Table with name cf_p does not exist!\nBinder Error: again\n";
        assert_eq!(first_error(stderr), "IO Error: No files found that match the pattern \"/d/nope.csv\"\n\nLINE 1: CREATE VIEW x\n        ^");
        assert_eq!(first_error("Parser Error: one"), "Parser Error: one");
        assert_eq!(first_error("  "), "");
    }

    #[test]
    fn a_refusal_to_open_is_recognised() {
        assert!(is_outside("Permission Error: Cannot access file \"/etc/hosts\" - file system operations are disabled by configuration"));
        assert!(is_outside("Permission Error: Loading external extensions is disabled through configuration"));
        assert!(!is_outside("Parser Error: syntax error"));
    }
}
