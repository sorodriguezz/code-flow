//! What is on disk, without DuckDB — and, behind `--ignored`, the whole thing against a real one:
//!
//! ```text
//! CODEFLOW_DUCKDB=/path/to/duckdb cargo test --lib -- --ignored datafiles::tests::live
//! ```

use std::path::{Path, PathBuf};

use super::*;

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("codeflow-datafiles-{tag}-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        // The path as the system resolves it: on macOS the temp folder is behind a link.
        TempDir(dir.canonicalize().unwrap())
    }

    fn file(&self, relative: &str, bytes: usize) -> String {
        let path = self.0.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, vec![b'x'; bytes]).unwrap();
        path.display().to_string()
    }

    fn path(&self, relative: &str) -> String {
        self.0.join(relative).display().to_string()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn source(table: &str, path: &str, format: Format) -> Source {
    Source { table: table.to_string(), path: path.to_string(), format }
}

#[test]
fn a_file_is_inspected_by_its_name_and_a_folder_by_what_it_mostly_holds() {
    let dir = TempDir::new("inspect");
    let orders = dir.file("orders.parquet", 10);
    let info = inspect(&orders, &["orders".to_string()]).unwrap();
    assert_eq!((info.folder, info.format, info.files, info.bytes, info.table.as_str()), (false, Format::Parquet, 1, 10, "orders_2"));

    dir.file("lake/year=2024/a.parquet", 5);
    dir.file("lake/year=2025/b.parquet", 7);
    dir.file("lake/readme.csv", 1);
    dir.file("lake/.hidden/c.parquet", 100);
    dir.file("lake/node_modules/pkg/d.parquet", 100);
    let lake = inspect(&dir.path("lake"), &[]).unwrap();
    assert_eq!((lake.folder, lake.format, lake.files, lake.bytes, lake.table.as_str()), (true, Format::Parquet, 2, 12, "lake"));

    assert_eq!(inspect(&dir.file("notes.txt", 1), &[]), Err(NOT_A_DATA_FILE.to_string()));
    std::fs::create_dir_all(dir.0.join("empty")).unwrap();
    assert_eq!(inspect(&dir.path("empty"), &[]), Err(NO_DATA_FILES.to_string()));
    assert!(inspect("orders.parquet", &[]).is_err());
    assert!(inspect(&dir.path("missing.csv"), &[]).is_err());
}

#[test]
fn a_tie_between_formats_goes_to_parquet() {
    let dir = TempDir::new("tie");
    dir.file("a.csv", 1);
    dir.file("b.parquet", 1);
    dir.file("c.json", 1);
    assert_eq!(inspect(&dir.0.display().to_string(), &[]).unwrap().format, Format::Parquet);
}

#[test]
fn a_repository_lists_its_data_files_but_not_its_settings() {
    let dir = TempDir::new("find");
    dir.file("data/orders.parquet", 10);
    dir.file("data/raw/events.ndjson", 10);
    dir.file("package.json", 300);
    dir.file("tsconfig.json", 300);
    dir.file("package-lock.json", 200_000);
    dir.file("fixtures/big.json", 100_000);
    dir.file("node_modules/pkg/data.csv", 10);
    dir.file(".git/objects/x.csv", 10);
    dir.file("src/main.rs", 10);
    let found = find(&dir.0.display().to_string()).unwrap();
    let relative: Vec<&str> = found.iter().map(|file| file.relative.as_str()).collect();
    assert_eq!(relative, ["data/orders.parquet", "data/raw/events.ndjson", "fixtures/big.json"]);
    assert_eq!(found[1].format, Format::Json);
    assert!(Path::new(&found[0].path).is_absolute());
    assert!(find(&dir.path("data/orders.parquet")).is_err());
}

#[test]
fn sources_are_checked_before_anything_runs() {
    let dir = TempDir::new("locate");
    let orders = dir.file("orders.parquet", 1);
    dir.file("logs/a.csv", 1);
    dir.file("logs/2024/b.csv.gz", 1);
    dir.file("logs/c.json", 1);
    let located = locate(&[source(" orders ", &orders, Format::Parquet), source("logs", &dir.path("logs"), Format::Csv)]).unwrap();
    assert_eq!(located[0].source.table, "orders");
    assert!(!located[0].folder && located[0].extensions.is_empty());
    // Only the extensions the folder really has: a glob that matches nothing is an error.
    assert!(located[1].folder);
    assert_eq!(located[1].extensions, ["csv", "csv.gz"]);

    let refused = |sources: &[Source]| locate(sources).unwrap_err();
    assert!(refused(&[source("orders", &orders, Format::Parquet), source("ORDERS", &orders, Format::Parquet)]).contains("both called"));
    assert!(refused(&[source("", &orders, Format::Parquet)]).contains("not a name"));
    assert!(refused(&[source("cf_p", &orders, Format::Parquet)]).contains("kept for the app"));
    assert!(refused(&[source("o", "orders.parquet", Format::Parquet)]).contains("not a full path"));
    assert!(refused(&[source("o", &dir.path("gone.parquet"), Format::Parquet)]).contains("gone.parquet"));
    assert_eq!(refused(&[source("logs", &dir.path("logs"), Format::Parquet)]), NO_DATA_FILES);
}

#[test]
fn rows_and_nulls_are_counted_in_one_pass() {
    let columns = vec![DbColumn::new("id", "BIGINT"), DbColumn::new("a \"b\"", "VARCHAR")];
    let (statement, covered) = counts_statement("orders", &columns);
    assert_eq!(statement, "SELECT count(*) AS n, count(\"id\") AS c0, count(\"a \"\"b\"\"\") AS c1 FROM \"orders\"");
    assert_eq!(covered, 2);
    let wide: Vec<DbColumn> = (0..3000).map(|i| DbColumn::new(format!("column_number_{i}"), "INTEGER")).collect();
    let (statement, covered) = counts_statement("wide", &wide);
    assert!(covered < wide.len() && statement.len() < profile::SCRIPT_BUDGET + 100);
}

#[test]
fn an_error_is_worded_by_where_it_came_from() {
    assert_eq!(failure("", 0, true), "DuckDB stopped without saying why.");
    let outside = "Permission Error: Cannot access file \"/etc/hosts\" - file system operations are disabled by configuration\n";
    assert!(failure(outside, 0, true).starts_with("datafiles:outside\nPermission Error"));
    // A session the user opened up was not held to anything: the error is DuckDB's own.
    assert!(failure(outside, 0, false).starts_with("Permission Error"));
    assert_eq!(failure("Parser Error: x\n\nLINE 3: y\n", -1, true), "Parser Error: x\n\nLINE 2: y");
}

// ---------------------------------------------------------------------------
// Against a real DuckDB
// ---------------------------------------------------------------------------

mod live {
    use super::*;

    fn engine() -> engine::Engine {
        let path = std::env::var("CODEFLOW_DUCKDB").expect("set CODEFLOW_DUCKDB to the duckdb program to test against");
        engine::Engine::at(Path::new(&path)).expect("CODEFLOW_DUCKDB is not a duckdb that runs")
    }

    /// Small files of every kind, written by DuckDB itself through the session that allows changes.
    async fn fixtures(dir: &TempDir) -> Vec<Source> {
        let at = |name: &str| sql::literal(&dir.path(name));
        std::fs::create_dir_all(dir.0.join("parts")).unwrap();
        let script = format!(
            "COPY (SELECT i AS order_id, 'customer_' || (i % 7) AS customer, CASE WHEN i % 5 = 0 THEN NULL ELSE ((i * 37 % 500) + 0.5)::DOUBLE END AS amount, \
             DATE '2024-01-01' + (i % 90)::INTEGER AS placed_on, i % 3 = 0 AS shipped FROM range(1, 1001) t(i)) TO {orders};
             COPY (SELECT i AS customer_id, 'customer_' || i AS name, ['north', 'south', 'east'][1 + i % 3] AS region FROM range(0, 7) t(i)) TO {customers} (HEADER);
             COPY (SELECT i AS id, {{'a': i, 'b': 'x' || i}} AS nested, [i, i + 1] AS tags FROM range(1, 21) t(i)) TO {events} (FORMAT json);
             COPY (SELECT i AS id, 'a' AS part FROM range(1, 101) t(i)) TO {a};
             COPY (SELECT i AS id, 'b' AS part, i * 2 AS extra FROM range(101, 201) t(i)) TO {b};
             SELECT 1 AS done",
            orders = at("orders.parquet"),
            customers = at("customers.csv"),
            events = at("events.ndjson"),
            a = at("parts/a.parquet"),
            b = at("parts/b.parquet"),
        );
        let made = query(&engine(), &[], &script, 10, true, &CancellationToken::new()).await.unwrap();
        assert_eq!(made.rows, [[Some("1".to_string())]]);
        vec![
            source("orders", &dir.path("orders.parquet"), Format::Parquet),
            source("customers", &dir.path("customers.csv"), Format::Csv),
            source("events", &dir.path("events.ndjson"), Format::Json),
            source("parts", &dir.path("parts"), Format::Parquet),
        ]
    }

    async fn read(sources: &[Source], sql: &str) -> Result<QueryResult, String> {
        query(&engine(), sources, sql, 100, false, &CancellationToken::new()).await
    }

    fn column(result: &QueryResult, at: usize) -> Vec<Option<&str>> {
        result.rows.iter().map(|row| row[at].as_deref()).collect()
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn files_of_every_kind_are_tables_and_join() {
        let dir = TempDir::new("live-query");
        let sources = fixtures(&dir).await;
        let joined = read(
            &sources,
            "SELECT c.region, count(*) AS orders, sum(o.amount) AS total FROM orders o JOIN customers c ON c.name = o.customer \
             GROUP BY ALL ORDER BY 1 -- by region",
        )
        .await
        .unwrap();
        assert_eq!(joined.columns.iter().map(|c| (c.name.as_str(), c.type_name.as_str())).collect::<Vec<_>>(), [
            ("region", "VARCHAR"),
            ("orders", "BIGINT"),
            ("total", "DOUBLE")
        ]);
        assert_eq!(column(&joined, 0), [Some("east"), Some("north"), Some("south")]);
        assert_eq!(joined.rows.iter().map(|row| row[1].as_deref().unwrap().parse::<u64>().unwrap()).sum::<u64>(), 1000);

        // A folder is one table, across files whose columns differ.
        let parts = read(&sources, "SELECT part, count(*) AS n, count(extra) AS extras FROM parts GROUP BY ALL ORDER BY 1").await.unwrap();
        assert_eq!(parts.rows, [
            [Some("a".to_string()), Some("100".to_string()), Some("0".to_string())],
            [Some("b".to_string()), Some("100".to_string()), Some("100".to_string())]
        ]);

        // Nested values come back as text — their JSON from DuckDB 2, DuckDB's own spelling of a
        // struct from 1.x, which prints one as a string; NULL is not the empty string.
        let events = read(&sources, "SELECT id, nested, tags, NULL AS nothing, '' AS empty FROM events ORDER BY id LIMIT 1").await.unwrap();
        let row = &events.rows[0];
        assert_eq!((row[0].as_deref(), row[3].as_deref(), row[4].as_deref()), (Some("1"), None, Some("")));
        assert!(matches!(row[1].as_deref(), Some(r#"{"a":1,"b":"x1"}"#) | Some("{'a': 1, 'b': x1}")), "{row:?}");
        assert!(matches!(row[2].as_deref(), Some("[1,2]") | Some("[1, 2]")), "{row:?}");
        assert_eq!(events.columns[1].type_name, "STRUCT(a BIGINT, b VARCHAR)");

        // Two columns of one name, an empty result, and floats JSON cannot spell.
        let twins = read(&sources, "SELECT 1 AS a, 'x' AS a, 'nan'::DOUBLE AS n, 'inf'::DOUBLE AS i").await.unwrap();
        assert_eq!(twins.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["a", "a", "n", "i"]);
        assert_eq!(&twins.rows[0][..2], [Some("1".to_string()), Some("x".to_string())]);
        // An infinity is one on every version; DuckDB 1 prints a NaN as null, and nothing brings it back.
        assert_eq!(twins.rows[0][3].as_deref(), Some("Infinity"));
        if engine().version >= (2, 0, 0) {
            assert_eq!(twins.rows[0][2].as_deref(), Some("NaN"));
        }
        // Numbers too wide for a float come back digit for digit.
        let wide = read(&sources, "SELECT 170141183460469231731687303715884105727::HUGEINT AS h, 12345678901234567890.1234567890::DECIMAL(38,10) AS d").await.unwrap();
        assert_eq!(wide.rows[0], [Some("170141183460469231731687303715884105727".to_string()), Some("12345678901234567890.1234567890".to_string())]);
        let empty = read(&sources, "SELECT order_id, amount FROM orders WHERE false").await.unwrap();
        assert_eq!((empty.columns.len(), empty.rows.len(), empty.truncated), (2, 0, false));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn the_statements_that_describe_are_results_too() {
        let dir = TempDir::new("live-meta");
        let sources = fixtures(&dir).await;
        let described = read(&sources, "DESCRIBE orders").await.unwrap();
        assert_eq!(column(&described, 0), [Some("order_id"), Some("customer"), Some("amount"), Some("placed_on"), Some("shipped")]);
        let summarized = read(&sources, "SUMMARIZE customers").await.unwrap();
        assert_eq!(summarized.rows.len(), 3);
        assert!(summarized.columns.iter().any(|c| c.name == "approx_unique"));
        let tables = read(&sources, "SHOW TABLES").await.unwrap();
        assert_eq!(column(&tables, 0), [Some("customers"), Some("events"), Some("orders"), Some("parts")]);
        let plan = read(&sources, "EXPLAIN SELECT count(*) FROM orders").await.unwrap();
        assert_eq!(plan.columns[0].name, "output");
        assert!(plan.rows.len() > 2);
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_read_cannot_leave_its_files() {
        let dir = TempDir::new("live-lock");
        let sources = fixtures(&dir).await;
        let only_orders = &sources[..1];
        let secret = dir.file("secret.csv", 4);
        for sql in [
            format!("SELECT * FROM read_csv({})", sql::literal(&secret)),
            format!("SELECT * FROM {}", sql::literal(&dir.path("customers.csv"))),
            format!("SELECT * FROM read_text({})", sql::literal(&dir.path("orders.parquet/../secret.csv"))),
            format!("SELECT * FROM glob({})", sql::literal(&dir.path("*"))),
            "SELECT * FROM 'https://example.com/x.csv'".to_string(),
            "SELECT getenv('HOME')".to_string(),
        ] {
            let error = read(only_orders, &sql).await.unwrap_err();
            assert!(error.starts_with("datafiles:outside\n"), "{sql}: {error}");
        }
        // The gate, before DuckDB is even started.
        for sql in [
            format!("COPY (SELECT 1) TO {}", sql::literal(&dir.path("out.csv"))),
            format!("COPY orders TO {}", sql::literal(&dir.path("orders.parquet"))),
            "INSTALL httpfs".to_string(),
            "SET enable_external_access = true".to_string(),
            ".shell touch pwned".to_string(),
            format!("ATTACH {} AS x", sql::literal(&dir.path("x.db"))),
        ] {
            assert_eq!(read(only_orders, &sql).await.unwrap_err(), sql::refusal::READ_ONLY, "{sql}");
        }
        assert!(!dir.0.join("out.csv").exists() && !dir.0.join("x.db").exists() && !run::work_dir().unwrap().0.join("pwned").exists());

        // Even a session the user opened up fetches no extension and keeps its settings.
        let open = |sql: &'static str| async move { query(&engine(), &[], sql, 10, true, &CancellationToken::new()).await.unwrap_err() };
        assert_eq!(open("INSTALL httpfs").await, sql::refusal::EXTENSIONS);
        assert!(open("SET autoload_known_extensions = true").await.contains("locked"));
        assert!(open("SELECT * FROM 'https://example.com/x.csv'").await.contains("httpfs"));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn an_error_points_at_the_users_own_line() {
        let dir = TempDir::new("live-errors");
        let sources = fixtures(&dir).await;
        let error = read(&sources, "SELECT order_id\nFROM orders\nWHERE nope = 1").await.unwrap_err();
        assert!(error.contains("nope") && error.contains("LINE 3:"), "{error}");
        let error = read(&sources, "SELEC 1").await.unwrap_err();
        assert_eq!(error, sql::refusal::READ_ONLY);
        let error = read(&sources, "SELECT * FROM orders WHERE").await.unwrap_err();
        // DuckDB 2 says where; 1.x only "at end of input". Where it is said, it is the user's line.
        assert!(error.contains("Parser Error") && !error.contains("LINE 2:"), "{error}");
        // A failure while the rows are being produced, not while they are described.
        let error = read(&sources, "SELECT CAST(customer AS INTEGER) FROM orders").await.unwrap_err();
        assert!(error.contains("Conversion Error"), "{error}");
        // …and where it names a line, it is the line the user wrote it on.
        let error = read(&sources, "SELECT order_id,\n  CAST(customer AS INTEGER) AS n\nFROM orders").await.unwrap_err();
        assert!(error.contains("Conversion Error") && (!error.contains("LINE ") || error.contains("LINE 2:")), "{error}");
        // A file that went away says which.
        let gone = [source("gone", &dir.path("gone.parquet"), Format::Parquet)];
        assert!(read(&gone, "SELECT 1").await.unwrap_err().contains("gone.parquet"));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_large_result_is_cut_at_the_limit_and_the_process_stopped() {
        let started = Instant::now();
        let result = query(&engine(), &[], "SELECT i, i * 2 AS j FROM range(2000000000) t(i)", 250, false, &CancellationToken::new()).await.unwrap();
        assert_eq!((result.rows.len(), result.truncated), (250, true));
        assert_eq!(result.rows[249], [Some("249".to_string()), Some("498".to_string())]);
        assert!(started.elapsed() < Duration::from_secs(20), "the run was not stopped at the limit");
        let exact = query(&engine(), &[], "SELECT i FROM range(250) t(i)", 250, false, &CancellationToken::new()).await.unwrap();
        assert_eq!((exact.rows.len(), exact.truncated), (250, false));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_run_can_be_stopped() {
        let run = run::register("live-stop");
        let stopper = tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(400)).await;
            run::cancel("live-stop");
        });
        let started = Instant::now();
        // Nothing to print until the very end: stopping has to reach a run that is only computing.
        let error = query(&engine(), &[], "SELECT count(*) FROM range(100000000000) a(i), range(1000) b(j) WHERE (i + j) % 7 = 3", 10, false, &run.cancel)
            .await
            .unwrap_err();
        stopper.await.unwrap();
        assert_eq!(error, run::CANCELLED);
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_schema_counts_rows_and_nulls_when_asked() {
        let dir = TempDir::new("live-describe");
        let sources = fixtures(&dir).await;
        let cancel = CancellationToken::new();
        let quick = describe(&engine(), &sources, "ORDERS", false, &cancel).await.unwrap();
        assert_eq!(quick.table, "orders");
        assert_eq!(quick.columns.iter().map(|c| c.type_name.as_str()).collect::<Vec<_>>(), ["BIGINT", "VARCHAR", "DOUBLE", "DATE", "BOOLEAN"]);
        assert_eq!((quick.row_count, quick.nulls), (None, None));
        let counted = describe(&engine(), &sources, "orders", true, &cancel).await.unwrap();
        assert_eq!(counted.row_count, Some(1000));
        assert_eq!(counted.nulls, Some(vec![Some(0), Some(0), Some(200), Some(0), Some(0)]));
        let folder = describe(&engine(), &sources, "parts", true, &cancel).await.unwrap();
        assert_eq!(folder.columns.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "part", "extra"]);
        assert_eq!(folder.nulls, Some(vec![Some(0), Some(0), Some(100)]));
        assert!(describe(&engine(), &sources, "nope", false, &cancel).await.unwrap_err().contains("no table called nope"));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_table_is_profiled_column_by_column() {
        let dir = TempDir::new("live-profile");
        let sources = fixtures(&dir).await;
        let cancel = CancellationToken::new();
        let profile = profile(&engine(), &sources, Target::Table("orders"), false, &cancel).await.unwrap();
        assert_eq!((profile.total_rows, profile.measured_rows, profile.sampled, profile.columns.len()), (1000, 1000, false, 5));

        let id = &profile.columns[0];
        assert_eq!((id.count, id.nulls, id.distinct, id.distinct_exact), (1000, 0, Some(1000), true));
        assert_eq!((id.min.as_deref(), id.max.as_deref()), (Some("1"), Some("1000")));
        let bins = &id.histogram.as_ref().unwrap().bins;
        assert_eq!((bins.len(), bins.iter().sum::<u64>()), (12, 1000));

        let customer = &profile.columns[1];
        assert_eq!((customer.kind, customer.distinct), (profile::ColumnKind::Text, Some(7)));
        assert_eq!(customer.top.len(), 6);
        assert_eq!(customer.top.iter().map(|top| top.count).sum::<u64>(), 1000 - customer_least(&sources).await);
        assert!(customer.histogram.is_none());

        let amount = &profile.columns[2];
        assert_eq!((amount.count, amount.nulls, amount.null_percent), (800, 200, 20.0));
        assert!(amount.mean.is_some() && amount.q25.is_some() && amount.q50.is_some() && amount.q75.is_some());
        assert_eq!(amount.histogram.as_ref().unwrap().bins.iter().sum::<u64>(), 800);

        let placed = &profile.columns[3];
        assert_eq!(placed.kind, profile::ColumnKind::Temporal);
        let histogram = placed.histogram.as_ref().unwrap();
        // 2024-01-01 and 2024-03-30, in seconds.
        assert_eq!((histogram.lo, histogram.hi), (1_704_067_200.0, 1_711_756_800.0));

        let shipped = &profile.columns[4];
        assert_eq!((shipped.kind, shipped.distinct, shipped.top.len()), (profile::ColumnKind::Boolean, Some(2), 2));

        // Nested columns are counted and listed even though they are not binned.
        let events = super::super::profile(&engine(), &sources, Target::Table("events"), false, &cancel).await.unwrap();
        assert_eq!(events.columns[1].kind, profile::ColumnKind::Other);
        assert_eq!((events.columns[1].count, events.columns[1].distinct), (20, Some(20)));
        assert_eq!(events.columns[2].top.len(), 6);
    }

    /// How many orders the least frequent customer has — the one the top six leave out.
    async fn customer_least(sources: &[Source]) -> u64 {
        let least = read(sources, "SELECT count(*) AS n FROM orders GROUP BY customer ORDER BY n, customer DESC LIMIT 1").await.unwrap();
        least.rows[0][0].as_deref().unwrap().parse().unwrap()
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_result_is_profiled_and_a_large_one_is_sampled_and_says_so() {
        let dir = TempDir::new("live-profile-sql");
        let sources = fixtures(&dir).await;
        let cancel = CancellationToken::new();
        let by_region = "SELECT c.region, o.amount FROM orders o JOIN customers c ON c.name = o.customer -- joined";
        let joined = profile(&engine(), &sources, Target::Statement(by_region), false, &cancel).await.unwrap();
        assert_eq!((joined.total_rows, joined.columns.len(), joined.columns[0].distinct), (1000, 2, Some(3)));
        let summary = profile(&engine(), &sources, Target::Statement("SUMMARIZE orders"), false, &cancel).await.unwrap();
        assert_eq!(summary.total_rows, 5);

        let big = "SELECT i AS id, i % 10 AS bucket, 'v' || (i % 3) AS label FROM range(1200000) t(i)";
        let sampled = profile(&engine(), &[], Target::Statement(big), false, &cancel).await.unwrap();
        assert_eq!((sampled.total_rows, sampled.measured_rows, sampled.sampled), (1_200_000, profile::SAMPLE_ROWS, true));
        assert_eq!((sampled.columns[1].distinct, sampled.columns[2].distinct), (Some(10), Some(3)));
        let full = profile(&engine(), &[], Target::Statement(big), true, &cancel).await.unwrap();
        assert_eq!((full.measured_rows, full.sampled, full.columns[0].distinct), (1_200_000, false, Some(1_200_000)));

        assert_eq!(profile(&engine(), &sources, Target::Statement("COPY orders TO 'x.csv'"), false, &cancel).await.unwrap_err(), sql::refusal::READ_ONLY);
        assert!(profile(&engine(), &sources, Target::Statement("EXPLAIN SELECT 1"), false, &cancel).await.is_err());
        assert!(profile(&engine(), &sources, Target::Statement("SELECT nope FROM orders"), false, &cancel).await.unwrap_err().contains("nope"));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_result_is_exported_in_each_format_and_reads_back() {
        let dir = TempDir::new("live-export");
        let sources = fixtures(&dir).await;
        let cancel = CancellationToken::new();
        std::fs::create_dir_all(dir.0.join("out")).unwrap();
        let statement = "SELECT customer, count(*) AS n FROM orders GROUP BY ALL ORDER BY 1 -- per customer";
        for (format, reader) in [(sql::ExportFormat::Csv, Format::Csv), (sql::ExportFormat::Parquet, Format::Parquet), (sql::ExportFormat::Json, Format::Json)] {
            let destination = dir.0.join("out").join(format!("it's a result.{}", format.extension()));
            let exported = export(&engine(), &sources, statement, &destination, format, &cancel).await.unwrap();
            assert!(exported.bytes > 0);
            let back = read(&[source("back", &exported.path, reader)], "SELECT count(*) AS customers, sum(n) AS orders FROM back").await.unwrap();
            assert_eq!(back.rows, [[Some("7".to_string()), Some("1000".to_string())]], "{format:?}");
        }
        // The read is still held to its files while it is being exported.
        let outside = format!("SELECT * FROM read_csv({})", sql::literal(&dir.file("secret.csv", 4)));
        let error = export(&engine(), &sources[..1], &outside, &dir.0.join("out/leak.csv"), sql::ExportFormat::Csv, &cancel).await.unwrap_err();
        assert!(error.starts_with("datafiles:outside\n"), "{error}");
        assert!(!dir.0.join("out/leak.csv").exists() && !dir.0.join("out/tmp_leak.csv").exists());
        let nowhere = dir.0.join("missing/out.csv");
        assert!(export(&engine(), &sources, statement, &nowhere, sql::ExportFormat::Csv, &cancel).await.unwrap_err().contains("folder"));
    }

    #[tokio::test]
    #[ignore = "needs a duckdb program: CODEFLOW_DUCKDB=/path/to/duckdb"]
    async fn a_session_that_allows_changes_runs_a_script_and_shows_its_last_result() {
        let script = "CREATE TABLE t AS SELECT 1 AS a; INSERT INTO t VALUES (2), (3); SELECT sum(a) AS total FROM t";
        let result = query(&engine(), &[], script, 10, true, &CancellationToken::new()).await.unwrap();
        assert_eq!((result.columns[0].name.as_str(), result.columns[0].type_name.as_str()), ("total", "HUGEINT"));
        assert_eq!(result.rows, [[Some("6".to_string())]]);
        let nothing = query(&engine(), &[], "CREATE TABLE t (a INTEGER)", 10, true, &CancellationToken::new()).await.unwrap();
        assert!(nothing.columns.is_empty() && nothing.rows.is_empty());
        // It stops at the first statement that fails.
        let error = query(&engine(), &[], "CREATE TABLE t (a INTEGER); SELECT nope FROM t; SELECT 1", 10, true, &CancellationToken::new()).await.unwrap_err();
        assert!(error.contains("nope"), "{error}");
    }
}
