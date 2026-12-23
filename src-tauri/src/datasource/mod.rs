//! Driver layer for the database workspace.
//!
//! Every engine — the Rust drivers for PostgreSQL, MySQL, SQL Server, SQLite, MongoDB and Redis,
//! IRIS and Oracle over JDBC, and the generic JDBC driver behind the rest of the driver catalogue
//! ([`catalog`]) — behind one set of wire types, so the whole frontend (explorer tree, console,
//! result grid, data editor) is written once and every engine plugs into it.
//!
//! Three decisions shape everything here:
//!
//! 1. **Enum dispatch, not trait objects.** [`Session`] is an enum and every operation is a
//!    `match`, mirroring the VCS provider dispatch in `ado_cmd`. It costs a match arm per engine
//!    but keeps the sessions concrete: a Postgres client is shared by `&self`, a tiberius client
//!    needs `&mut`, and a Mongo client is a handle to a pool. A `dyn Driver` would have to paper
//!    over all three and would need `async-trait` to exist at all.
//!
//! 2. **Every value crosses the wire as text.** `rows: Vec<Vec<Option<String>>>` — `None` is SQL
//!    NULL, `Some(s)` is the value as the server itself renders it. The alternative (decode every
//!    engine's binary wire format into a typed JSON value) means writing a decoder per type per
//!    engine, and getting *one* of them wrong silently corrupts data in a grid the user is about
//!    to edit. Postgres gets this for free from the simple query protocol, which is the same path
//!    `psql` displays; the other three format from their own decoded types.
//!
//! 3. **The backend owns the credential, the frontend owns the query.** A command hands down the
//!    whole [`DbConnectionConfig`] minus the password, which is read here from the OS keychain —
//!    the one thing a webview cannot do. Everything else about a statement (which schema, which
//!    limit, which filter) is decided in the frontend and arrives fully resolved, the same split
//!    the API client draws in `api/mod.rs`.
//!
//! Every type below is mirrored one-for-one in `src/types/database.ts`; field names are the serde
//! wire names, so renaming one here is a breaking change on both sides.

pub mod backup;
pub mod catalog;
pub mod csv_import;
pub mod datafiles;
pub mod drivers;
pub mod entra;
pub mod export;
pub mod iris;
pub mod jdbc;
pub mod jvm;
pub mod mongo;
pub mod mssql;
pub mod mysql;
pub mod oracle;
pub mod postgres;
pub mod redis;
pub mod sqlgen;
pub mod sqlite;
pub mod tabular;
/// Expanding `mongodb+srv://` by hand when the driver's own resolver can't read the system's
/// DNS configuration. See the module for why that happens on an ordinary Mac.
pub mod srv;
pub mod tunnel;

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;

// ---------------------------------------------------------------------------
// Engines
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbKind {
    Postgres,
    /// A Supabase project *is* a Postgres instance, so it shares the driver outright. It stays a
    /// kind of its own because everything around the connection differs: the host shape
    /// (`db.<ref>.supabase.co` or a pooler), TLS being mandatory rather than optional, and a
    /// schema list where `public` is the user's and a dozen others are the platform's.
    Supabase,
    Sqlserver,
    Iris,
    Mongodb,
    /// A key-value store, not a database of tables — the second engine here with no catalog to
    /// query and no statement language to generate. See `datasource::redis` for how a keyspace is
    /// presented as a tree without ever enumerating it.
    Redis,
    /// MySQL and MariaDB share a wire protocol and a driver (`datasource::mysql`). They are two
    /// kinds rather than one because the user picks by name, the servers differ in what they can
    /// `EXPLAIN` and whether they have sequences, and "MariaDB" in the connection list is what the
    /// person running MariaDB expects to read.
    Mysql,
    Mariadb,
    /// A file, not a server: `database` is its path and every network field is ignored.
    Sqlite,
    /// Over JDBC, through the same JVM sidecar as IRIS — Oracle's thin driver is pure Java, which is
    /// what makes this work without an Oracle client installed. See `datasource::oracle`.
    Oracle,
    /// Any other database of the driver catalogue, through its own JDBC driver: which one is the
    /// connection's `driver_id`. See `datasource::jdbc`.
    Jdbc,
}

/// Which SQL to generate — identifier quoting, paging, `EXPLAIN`, and the catalog queries the
/// explorer runs. Postgres and Supabase collapse into one; Mongo has no dialect at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SqlDialect {
    Postgres,
    /// T-SQL: `[bracketed]` identifiers, `OFFSET … FETCH NEXT`, `sys.*` catalog.
    TSql,
    /// InterSystems SQL: `"quoted"` identifiers, `TOP` instead of `LIMIT`, `INFORMATION_SCHEMA`.
    Iris,
    /// MySQL and MariaDB: `` `backticked` `` identifiers, `LIMIT … OFFSET`, and string literals in
    /// which a backslash is an escape character — unless the session's `sql_mode` says
    /// `NO_BACKSLASH_ESCAPES`, which is why that fact travels with the dialect: it decides how a
    /// literal has to be written for a quote inside it to stay inside it. See `sqlgen::literal`.
    MySql { backslash_escapes: bool },
    /// SQLite: `"quoted"` identifiers, `LIMIT … OFFSET`, standard literals.
    Sqlite,
    /// Oracle: `"quoted"` identifiers, `OFFSET … FETCH` (12c and later), PL/SQL blocks ended by a
    /// line holding only `/`, and no trailing `;` on a plain statement — the server rejects one.
    Oracle,
}

impl DbKind {
    pub fn default_port(self) -> u16 {
        match self {
            DbKind::Postgres | DbKind::Supabase => 5432,
            DbKind::Sqlserver => 1433,
            // The IRIS superserver, which is what JDBC talks to. Not 52773 — that is the web
            // server, and it is where this driver used to go when it spoke the Atelier REST API.
            DbKind::Iris => 1972,
            DbKind::Mongodb => 27017,
            DbKind::Redis => 6379,
            DbKind::Mysql | DbKind::Mariadb => 3306,
            // A file has no port. Zero is never dialled: the SQLite driver reads only `database`.
            DbKind::Sqlite => 0,
            DbKind::Oracle => 1521,
            // The driver's, which `DbConnectionConfig::effective_port` reads from the catalogue.
            DbKind::Jdbc => 0,
        }
    }

    /// The engine's name as a person writes it. Kept in step with `DB_ENGINES[].label` on the
    /// frontend — the two are the same string in two places because this one goes into prompts,
    /// where "the dialect is Sqlserver" and "the dialect is SQL Server" are not equally clear.
    pub fn label(self) -> &'static str {
        match self {
            DbKind::Postgres => "PostgreSQL",
            // Named as Postgres for anything that has to *generate* SQL: a model told the dialect
            // is "Supabase" writes against a REST API it has read a lot about, and this is a
            // Postgres wire connection.
            DbKind::Supabase => "PostgreSQL (Supabase)",
            DbKind::Sqlserver => "SQL Server",
            DbKind::Iris => "InterSystems IRIS",
            DbKind::Mongodb => "MongoDB",
            DbKind::Redis => "Redis",
            DbKind::Mysql => "MySQL",
            DbKind::Mariadb => "MariaDB",
            DbKind::Sqlite => "SQLite",
            DbKind::Oracle => "Oracle",
            // The engine's own name is the driver's; see `DbConnectionConfig::engine_label`.
            DbKind::Jdbc => "JDBC",
        }
    }

    /// What the console speaks.
    ///
    /// This replaced a `sql() -> bool`, and the reason is worth keeping: while MongoDB was the only
    /// exception, `sql == false` came to mean *MongoDB* rather than *not SQL* — so a second
    /// non-SQL engine inheriting it would have been handed Mongo's shell syntax as its generated
    /// statements. A boolean cannot answer a three-way question. Mirrored by
    /// `DbEngineInfo.consoleLanguage` in `src/types/database.ts`.
    pub fn console_language(self) -> &'static str {
        match self {
            DbKind::Postgres
            | DbKind::Supabase
            | DbKind::Sqlserver
            | DbKind::Iris
            | DbKind::Mysql
            | DbKind::Mariadb
            | DbKind::Sqlite
            | DbKind::Oracle
            | DbKind::Jdbc => "sql",
            DbKind::Mongodb => "javascript",
            DbKind::Redis => "redis",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbSslMode {
    /// Plaintext. The only sane default for `localhost` and a Docker container.
    Disable,
    /// Encrypt, but accept any certificate — what a self-signed dev server needs.
    Require,
    /// Encrypt and verify the chain and hostname. Required for anything over the internet.
    VerifyFull,
}

/// Who the server is being asked to believe we are.
///
/// A separate axis from the engine, because the same SQL Server accepts several: a SQL login it
/// checks itself, or a Microsoft Entra ID token it validates against the directory. An Azure SQL
/// server configured as **Entra-only** has SQL logins disabled altogether, which makes this the
/// difference between the engine working and not existing. See [`entra`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbAuthMethod {
    /// User and password, checked by the database itself. Every engine here supports it, and it is
    /// what a connection that predates this field gets.
    Password,
    /// Microsoft Entra ID, borrowing the session `az login` already established. No credential is
    /// stored, and MFA and conditional access happen in Microsoft's own flow.
    EntraCli,
    /// Microsoft Entra ID as an application: directory (tenant) ID, application (client) ID and a
    /// client secret, exchanged for a token. The secret lives in the keychain like any password.
    EntraServicePrincipal,
}

impl Default for DbAuthMethod {
    fn default() -> Self {
        Self::Password
    }
}

impl DbAuthMethod {
    /// Whether this method authenticates with an Entra token rather than a password.
    pub fn is_entra(self) -> bool {
        matches!(self, DbAuthMethod::EntraCli | DbAuthMethod::EntraServicePrincipal)
    }
}

// ---------------------------------------------------------------------------
// Connection configuration
// ---------------------------------------------------------------------------

/// One scope's own object filter. See [`DbConnectionConfig::schema_object_filters`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSchemaObjectFilter {
    pub schema: String,
    /// Which folder inside the schema it narrows — [`DbNodeKind::TableFolder`],
    /// [`DbNodeKind::ViewFolder`], and so on — or `None` for all of them.
    ///
    /// Present because "hide the `tmp_` tables" and "hide the reporting views" are different
    /// sentences about the same schema, and a filter keyed only by schema forces one pattern to
    /// answer both. `None` on every entry written before this field existed, which is exactly what
    /// those entries meant.
    #[serde(default)]
    pub folder: Option<DbNodeKind>,
    pub pattern: String,
    /// Whether the pattern is in force. Off keeps the terms while showing everything again, which is
    /// what "is this filter the reason I can't find that table?" needs and clearing the box can't
    /// answer without losing the work.
    #[serde(default = "yes")]
    pub enabled: bool,
}

/// The default for the `enabled` flags: a filter written before they existed was, by definition, on.
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbConnectionConfig {
    pub id: String,
    pub kind: DbKind,
    pub host: String,
    /// 0 means "the engine's default" — stored rather than resolved so changing a default here
    /// moves every connection that never set one.
    #[serde(default)]
    pub port: u16,
    /// Postgres database / SQL Server database / IRIS namespace / Mongo database.
    #[serde(default)]
    pub database: String,
    /// The login. Under [`DbAuthMethod::EntraServicePrincipal`] this is the application (client)
    /// ID instead — same field, because it is the same question and reusing it keeps one credential
    /// path rather than two.
    #[serde(default)]
    pub user: String,
    /// Empty on every stored connection: the real value is read from the OS keychain by
    /// [`resolve_password`]. Only "Test connection" on an unsaved form fills it in, because there
    /// is nothing in the keychain to read yet. Holds the client secret under
    /// [`DbAuthMethod::EntraServicePrincipal`].
    #[serde(default)]
    pub password: String,
    /// How to authenticate. Defaults to [`DbAuthMethod::Password`], which is what every connection
    /// made before this field existed keeps.
    #[serde(default)]
    pub auth_method: DbAuthMethod,
    /// The Microsoft Entra ID directory (tenant) to sign in against. Required for a service
    /// principal; optional for the CLI path, where it picks the account's default tenant.
    #[serde(default)]
    pub tenant_id: String,
    /// A full connection URI, which wins over every field above when set. Present because that is
    /// how these credentials are actually handed out — Supabase and Mongo Atlas both give you a
    /// URI to paste, and re-typing it into six boxes is a chance to get it wrong.
    #[serde(default)]
    pub url: String,
    pub ssl: DbSslMode,
    /// Driver-specific extras (`application_name`, `authSource`, `web_prefix`, …). A list of pairs
    /// rather than a map so the UI can keep the user's ordering and allow an empty new row.
    #[serde(default)]
    pub options: Vec<(String, String)>,
    /// Refuses anything but a read at the driver level. Not a substitute for a read-only database
    /// role — it is a guard against a typo in a console pointed at production.
    #[serde(default)]
    pub read_only: bool,
    /// What this server is: `""` (unsaid), `dev`, `test` or `prod`. Drawn as a colour on everything
    /// that runs against it, and `prod` asks before a statement that writes. A label, never a guard
    /// the backend enforces — `read_only` is the guard.
    #[serde(default)]
    pub environment: String,
    #[serde(default)]
    pub connect_timeout_ms: u64,
    /// Whether the tree's root lists every database on the server or only the one this connection
    /// is on. Off by default: naming a database is how the user says which one they came for, and
    /// a root offering the other forty answers a question they didn't ask. See
    /// [`scope_to_current_database`].
    #[serde(default)]
    pub show_all_databases: bool,
    /// Which schemas the tree lists, when [`Self::schemas_filtered`] is on.
    ///
    /// An allowlist rather than a list of things to hide, because that is the question the user is
    /// actually answering: a database with ninety schemas and three that matter is named by the
    /// three. See [`filter_children`].
    #[serde(default)]
    pub visible_schemas: Vec<String>,
    /// Whether [`Self::visible_schemas`] is a filter at all.
    ///
    /// Its own flag rather than "empty means everything", because those are three states and a list
    /// only carries two: *never configured* (show it all — the default, and what every connection
    /// made before this field existed keeps), *these ones*, and **none of them**. The third is
    /// reachable and has to be: an IRIS namespace answers with 348 schemas of which the user wants
    /// a handful, and unticking the last box has to be able to mean what it says instead of
    /// silently reverting to all 348.
    #[serde(default)]
    pub schemas_filtered: bool,
    /// Which schema *names* the tree lists, in the [`object_filter_matches`] grammar. Empty means
    /// all of them.
    ///
    /// Alongside [`Self::visible_schemas`] rather than instead of it, because the two answer
    /// different questions and a database large enough to need filtering usually needs both: the
    /// tick-list names the handful you work in, and this one says `!pg_*, !information_schema` —
    /// a rule about noise that stays true as the server grows schemas nobody has ticked yet.
    /// A schema has to survive both.
    #[serde(default)]
    pub schema_filter: String,
    /// Whether [`Self::schema_filter`] is in force.
    #[serde(default = "yes")]
    pub schema_filter_enabled: bool,
    /// Which table, view, routine and sequence names the tree lists. Empty means all of them.
    ///
    /// See [`object_filter_matches`] for the grammar. Matched case-insensitively, since no engine
    /// here agrees with another about case.
    #[serde(default)]
    pub object_filter: String,
    /// Whether [`Self::object_filter`] is in force.
    #[serde(default = "yes")]
    pub object_filter_enabled: bool,
    /// The same thing, for one schema, overriding [`Self::object_filter`] inside it.
    ///
    /// A list and not a map because it is written from the tree — right-click a schema, filter what
    /// is under it — and that gesture is about *that* schema. A connection-wide pattern is the right
    /// answer when every schema holds the same kind of noise (`tmp_*` everywhere) and the wrong one
    /// the moment two schemas differ, which in a warehouse they always do.
    ///
    /// Overrides rather than intersects: "filter this schema" said while looking at one schema means
    /// what it says, and two patterns silently ANDed is a tree that empties for reasons no single
    /// field explains.
    #[serde(default)]
    pub schema_object_filters: Vec<DbSchemaObjectFilter>,

    // ----------------------------------------------------------------- session

    /// Seconds of idleness after which a trivial statement is sent to keep the connection open.
    /// 0 is off. For the firewalls and pgbouncer-style poolers that drop a quiet socket without
    /// telling either end — the failure that otherwise shows up as one mysterious dead query.
    #[serde(default)]
    pub keep_alive_secs: u32,
    /// Seconds of idleness after which the session is closed. 0 is off. The opposite trade from
    /// keep-alive, and both are legitimate: a licence-limited server wants the connection back.
    #[serde(default)]
    pub auto_disconnect_secs: u32,
    /// SQL run once, immediately after connecting — a `SET search_path`, a role, a timezone.
    /// A failure here fails the connection: a session that silently didn't get its `search_path`
    /// answers every later query from the wrong schema.
    #[serde(default)]
    pub startup_script: String,

    // --------------------------------------------------------------------- TLS

    /// A PEM certificate authority to trust *in addition to* the system's. For the self-signed and
    /// private-CA servers that `verify_full` would otherwise reject and `require` would accept
    /// without checking anything.
    #[serde(default)]
    pub ssl_ca_file: String,
    /// Client certificate and its private key, both PEM, for servers that authenticate the client
    /// by certificate rather than (or as well as) by password.
    #[serde(default)]
    pub ssl_cert_file: String,
    #[serde(default)]
    pub ssl_key_file: String,

    // --------------------------------------------------------------------- SSH

    /// Whether to reach the database through an SSH tunnel. See [`super::tunnel`].
    #[serde(default)]
    pub ssh_enabled: bool,
    #[serde(default)]
    pub ssh_host: String,
    /// 0 means 22.
    #[serde(default)]
    pub ssh_port: u16,
    /// Empty defers to `~/.ssh/config` and then to the local username, exactly as `ssh` itself does.
    #[serde(default)]
    pub ssh_user: String,
    /// A private key to use. Empty means whatever `ssh` would pick on its own — the agent, then the
    /// default identities — which is usually the right answer on a machine that already pushes.
    #[serde(default)]
    pub ssh_key_file: String,

    // ------------------------------------------------------------------ driver

    /// The catalogue driver the connection was made with (`catalog::drivers`). Empty on every
    /// connection made before the catalogue existed, which stands for its engine's own entry
    /// ([`catalog::default_driver_id`]). Required for [`DbKind::Jdbc`], where it is the only thing
    /// that says which database this is.
    #[serde(default)]
    pub driver_id: String,
    /// Which of the driver's URL templates the fields fill in, by name. Empty is the first.
    #[serde(default)]
    pub url_template: String,
    /// The values of a template's fields that are not one of the standard ones above — Snowflake's
    /// `account`, Athena's `region`, Spanner's `project` and `instance`.
    #[serde(default)]
    pub url_values: Vec<(String, String)>,
}

impl DbConnectionConfig {
    /// The catalogue entry this connection was made with.
    pub fn driver_id(&self) -> &str {
        if self.driver_id.is_empty() {
            catalog::default_driver_id(self.kind)
        } else {
            &self.driver_id
        }
    }

    /// The engine's name as a person writes it — the driver's, so a CockroachDB connection is not
    /// introduced to a model as "PostgreSQL" and a Snowflake one is not "JDBC".
    pub fn engine_label(&self) -> String {
        catalog::driver(self.driver_id())
            .map(|driver| driver.name.clone())
            .unwrap_or_else(|| self.kind.label().to_string())
    }

    pub fn option(&self, key: &str) -> Option<&str> {
        self.options
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(key))
            .map(|(_, v)| v.as_str())
            .filter(|v| !v.is_empty())
    }

    pub fn effective_port(&self) -> u16 {
        if self.port != 0 {
            return self.port;
        }
        // The driver's default before the engine's: CockroachDB speaks PostgreSQL on 26257, and a
        // JDBC driver has no engine default at all.
        match catalog::driver(self.driver_id()).map(|driver| driver.default_port).filter(|&port| port != 0) {
            Some(port) => port,
            None => self.kind.default_port(),
        }
    }

    pub fn connect_timeout(&self) -> std::time::Duration {
        let ms = if self.connect_timeout_ms == 0 { 15_000 } else { self.connect_timeout_ms };
        std::time::Duration::from_millis(ms)
    }

    /// `host:port` for error messages, matching how `explain_cause` in `api::mod` phrases them.
    pub fn endpoint(&self) -> String {
        format!("{}:{}", self.host, self.effective_port())
    }

    /// The password the driver should actually use: whatever the form passed inline, else the one
    /// in the OS keychain.
    ///
    /// A missing keychain entry is not an error — plenty of local databases have no password, and
    /// trust auth is the default in a Postgres container.
    pub fn resolve_password(&mut self) {
        if !self.password.is_empty() {
            return;
        }
        if self.id.is_empty() {
            return;
        }
        if let Ok(Some(secret)) = crate::secrets::get_secret(&password_key(&self.id)) {
            self.password = secret;
        }
    }
}

/// Rejects a statement that would write, when the connection is marked read-only.
///
/// This is the *client's* half of read-only. Where the engine has a switch of its own it is thrown
/// at connect time as well — Postgres and MySQL make the session's transactions read-only, SQLite
/// opens the file read-only — and then this is defence in depth: it refuses a write before it
/// leaves the machine, and it refuses the statements that would switch the server's guard back off
/// (`SET … READ WRITE`, `RESET ALL`, `set_config(…)`). Where the engine has none (SQL Server, IRIS,
/// and Oracle, whose `SET TRANSACTION READ ONLY` lasts one transaction and whose JDBC `setReadOnly`
/// only stores a flag — both drivers were checked), this is the whole guard, so it errs towards
/// refusing.
///
/// It used to look at the leading keyword alone, which let `WITH d AS (DELETE …) SELECT …`,
/// `EXPLAIN ANALYZE DELETE …`, `SET …` and `CALL purge()` straight through. Now it reads the
/// statement the way the server will: comments, string literals and quoted identifiers are removed
/// first (so a column called `"delete"`, a string holding `'drop table'` or a `-- delete later`
/// cannot trip it), then every statement in the text has to *start* with a read verb and contain no
/// write verb anywhere — `updated_at` is one word, not `UPDATE`. See [`guard_refusal`] for the
/// rules and the tests below for both directions.
/// `EXPLAIN ANALYZE` executes what it explains: only a read may be measured. The same refusal
/// rules as a read-only connection, with its own message.
pub fn analyze_guard(statement: &str, dialect: SqlDialect) -> Result<(), String> {
    read_only_guard(statement, true, dialect)
        .map_err(|_| "EXPLAIN ANALYZE runs the statement, so it's only offered for reads.".to_string())
}

pub fn read_only_guard(statement: &str, read_only: bool, dialect: SqlDialect) -> Result<(), String> {
    if !read_only {
        return Ok(());
    }
    let tokens = guard_tokens(statement, dialect);
    for part in tokens.split(|token| *token == GuardToken::Semi) {
        if let Some(head) = guard_refusal(part, dialect) {
            return Err(format!(
                "This connection is marked read-only, so `{head}` was not sent. Turn off \
                 \"Read-only\" in the connection's settings to run it."
            ));
        }
    }
    Ok(())
}

/// One piece of a statement, as the read-only guard sees it: words, and the punctuation that carries
/// structure. Literals, comments and quoted identifiers are reduced to [`GuardToken::Opaque`] or
/// dropped, which is the point of the whole exercise.
#[derive(Debug, Clone, PartialEq, Eq)]
enum GuardToken {
    /// An unquoted word, upper-cased. `@var`, `@@global` and `#temp` spellings are words too.
    Word(String),
    /// A literal or a quoted identifier: data, never syntax.
    Opaque,
    Open,
    Close,
    Semi,
    Dot,
    /// Any other operator or punctuation.
    Other,
}

/// Every statement verb a read-only console may begin with.
///
/// An allowlist rather than a list of writes, because the thing it has to catch is often not a
/// keyword at all: on SQL Server a bare `purge_old_rows` (or `[dbo].[purge]`) as the first line of a
/// batch *executes that procedure*. A leading word nobody listed here is refused.
const GUARD_LEADING_READS: &[&str] = &[
    "SELECT", "WITH", "VALUES", "TABLE", "SHOW", "EXPLAIN", "DESCRIBE", "DESC", "USE", "SET",
    "RESET", "BEGIN", "START", "COMMIT", "ROLLBACK", "END", "ABORT", "SAVEPOINT", "RELEASE", "SAVE",
    "DECLARE", "FETCH", "MOVE", "OPEN", "CLOSE", "DEALLOCATE", "PRINT", "RAISERROR", "THROW", "IF",
    "ELSE", "WHILE", "WAITFOR", "PRAGMA", "HELP", "CHECK", "CHECKSUM", "PREPARE",
];

/// Verbs that write wherever they appear.
///
/// Anywhere, not only at the start, because a T-SQL batch needs no `;` between statements and a
/// Postgres `WITH` can hide a `DELETE` in a CTE. They are reserved words nearly everywhere, so as a
/// bare word they are the verb — except right after a `.`, where `t.update` is a column.
const GUARD_WRITE_VERBS: &[&str] = &[
    "INSERT", "UPDATE", "DELETE", "MERGE", "UPSERT", "REPLACE", "CREATE", "ALTER", "DROP",
    "TRUNCATE", "GRANT", "REVOKE", "EXEC", "EXECUTE", "DBCC",
];

/// Functions through which a `SELECT` itself writes (`nextval`), locks (`get_lock`), reaches
/// another server (`openquery`, `dblink`) or turns the server's own read-only switch back off
/// (`set_config`). Counted after a `.` too: Oracle's `seq.NEXTVAL` advances the sequence all the
/// same. Advisory-lock functions are matched by their `PG_ADVISORY` prefix.
const GUARD_WRITE_FUNCTIONS: &[&str] = &[
    "OPENQUERY", "OPENROWSET", "OPENDATASOURCE", "SET_CONFIG", "NEXTVAL", "SETVAL", "DBLINK",
    "DBLINK_EXEC", "PG_NOTIFY", "PG_TERMINATE_BACKEND", "PG_CANCEL_BACKEND", "PG_RELOAD_CONF",
    "LO_IMPORT", "LO_EXPORT", "LO_UNLINK", "GET_LOCK",
];

/// The verbs that are also function names — `REPLACE(name, 'a', 'b')`, MySQL's
/// `INSERT(str, pos, len, new)` and `TRUNCATE(x, d)`. Followed by `(` they are reads.
const GUARD_ALSO_FUNCTIONS: &[&str] = &["REPLACE", "INSERT", "TRUNCATE"];

/// The word that makes one statement a write, or `None` when it is a read.
fn guard_refusal(tokens: &[GuardToken], dialect: SqlDialect) -> Option<String> {
    let word_at = |index: usize| match tokens.get(index) {
        Some(GuardToken::Word(word)) => Some(word.as_str()),
        _ => None,
    };
    let has_word = |wanted: &str| tokens.iter().any(|t| matches!(t, GuardToken::Word(w) if w == wanted));

    // The first thing that isn't an opening parenthesis — `(SELECT 1) UNION (SELECT 2)` is a read.
    let Some(start) = tokens.iter().position(|token| *token != GuardToken::Open) else {
        return None;
    };
    let lead = match &tokens[start] {
        GuardToken::Word(word) => word.clone(),
        // `[dbo].[purge] 1` runs a procedure on SQL Server; a literal or a quoted name has no
        // business opening a statement anywhere else either.
        _ => return Some("procedure call".to_string()),
    };
    if !GUARD_LEADING_READS.contains(&lead.as_str()) {
        return Some(lead);
    }
    // Oracle's `BEGIN`/`DECLARE` open a PL/SQL block, which can call anything; elsewhere they start
    // a transaction or declare a variable, and the scan below still reads what follows.
    if dialect == SqlDialect::Oracle && (lead == "BEGIN" || lead == "DECLARE") {
        return Some("PL/SQL block".to_string());
    }
    // `BEGIN READ WRITE`, `SET TRANSACTION READ WRITE`, `START TRANSACTION READ WRITE`: each one asks
    // the server to lift the read-only mode the session was opened in.
    let read_write = tokens.windows(2).any(|pair| {
        matches!(pair, [GuardToken::Word(a), GuardToken::Word(b)] if a == "READ" && b == "WRITE")
    });
    if read_write {
        return Some("READ WRITE".to_string());
    }
    match lead.as_str() {
        // A plan is only a plan — `EXPLAIN DELETE` runs nothing — unless it is `ANALYZE`d, which
        // executes the statement to time it. `DESCRIBE` is MySQL's synonym for `EXPLAIN`.
        "EXPLAIN" | "DESCRIBE" | "DESC" => {
            if !has_word("ANALYZE") && !has_word("ANALYSE") {
                return None;
            }
        }
        "SET" => {
            let lifts = tokens.iter().find_map(|token| match token {
                GuardToken::Word(word)
                    if word.contains("READ_ONLY")
                        || matches!(word.as_str(), "GLOBAL" | "PERSIST" | "PERSIST_ONLY" | "PASSWORD" | "OPTION")
                        || word.starts_with("@@GLOBAL")
                        || word.starts_with("@@PERSIST") =>
                {
                    Some(word.clone())
                }
                _ => None,
            });
            if lifts.is_some() {
                return lifts;
            }
        }
        // `RESET ALL` puts `default_transaction_read_only` back to the server's default.
        "RESET" => {
            if has_word("ALL") || tokens.iter().any(|t| matches!(t, GuardToken::Word(w) if w.contains("READ_ONLY"))) {
                return Some("RESET".to_string());
            }
        }
        _ => {}
    }

    for (index, token) in tokens.iter().enumerate() {
        let GuardToken::Word(word) = token else { continue };
        let word = word.as_str();
        let next = tokens.get(index + 1);
        if word.starts_with("PG_ADVISORY") || GUARD_WRITE_FUNCTIONS.contains(&word) {
            return Some(word.to_string());
        }
        if GUARD_WRITE_VERBS.contains(&word) {
            if GUARD_ALSO_FUNCTIONS.contains(&word) && next == Some(&GuardToken::Open) {
                continue;
            }
            // `t.update` is a column, not a verb.
            if index > 0 && tokens[index - 1] == GuardToken::Dot {
                continue;
            }
            return Some(word.to_string());
        }
        match word {
            // `SELECT … INTO new_table` creates a table and `INTO OUTFILE` writes a file; only
            // MySQL's `INTO @variable` is a read.
            "INTO" => {
                if !word_at(index + 1).is_some_and(|next| next.starts_with('@')) {
                    return Some("INTO".to_string());
                }
            }
            // Row locks: `FOR SHARE`, `FOR KEY SHARE`, MySQL's `LOCK IN SHARE MODE`. (`FOR UPDATE`
            // is already caught by its `UPDATE`.)
            "FOR" | "IN" => {
                if matches!(word_at(index + 1), Some("SHARE") | Some("KEY")) {
                    return Some(format!("{word} {}", word_at(index + 1).unwrap_or_default()));
                }
            }
            _ => {}
        }
    }
    None
}

/// Cuts a statement into [`GuardToken`]s, dropping comments and turning every literal and quoted
/// identifier into [`GuardToken::Opaque`].
///
/// The same lexical rules [`split_statements`] follows, per dialect: `$tag$` bodies and `E'…'`
/// strings for Postgres, backslash escapes and `#` comments for MySQL, `[…]` identifiers for T-SQL,
/// `q'[…]'` for Oracle. One rule is the opposite of a comment: MySQL runs the inside of `/*! … */`,
/// so that is read as code rather than skipped.
fn guard_tokens(sql: &str, dialect: SqlDialect) -> Vec<GuardToken> {
    let chars: Vec<char> = sql.chars().collect();
    let mysql = matches!(dialect, SqlDialect::MySql { .. });
    let backslash_escapes = matches!(dialect, SqlDialect::MySql { backslash_escapes: true });
    let mut tokens = Vec::new();
    let mut executable_comments = 0usize;
    let mut i = 0;
    let n = chars.len();
    let word_char = |c: char| c.is_alphanumeric() || c == '_' || c == '$' || c == '@' || (c == '#' && !mysql);

    // Skips a quoted run starting at `from` (the opening quote), honouring doubled closers and,
    // when asked, backslash escapes. Returns the index just past the closer.
    let skip_quoted = |from: usize, close: char, backslash: bool| -> usize {
        let mut j = from + 1;
        while j < n {
            if backslash && chars[j] == '\\' {
                j += 2;
                continue;
            }
            if chars[j] == close {
                if chars.get(j + 1) == Some(&close) {
                    j += 2;
                    continue;
                }
                return j + 1;
            }
            j += 1;
        }
        n
    };

    while i < n {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if (c == '-' && next == Some('-')) || (c == '#' && mysql) {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && next == Some('*') {
            if mysql && chars.get(i + 2) == Some(&'!') {
                // MySQL executes what is inside, after an optional version number.
                executable_comments += 1;
                i += 3;
                while i < n && chars[i].is_ascii_digit() {
                    i += 1;
                }
                continue;
            }
            i += 2;
            while i < n && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        if c == '*' && next == Some('/') && executable_comments > 0 {
            executable_comments -= 1;
            i += 2;
            continue;
        }
        let previous_is_word = i > 0 && word_char(chars[i - 1]);
        // Postgres `E'…'`: a string in which a backslash escapes the next character.
        if (c == 'E' || c == 'e') && next == Some('\'') && !previous_is_word && dialect == SqlDialect::Postgres {
            i = skip_quoted(i + 1, '\'', true);
            tokens.push(GuardToken::Opaque);
            continue;
        }
        // Oracle `q'[…]'`: ends at the closing bracket followed by a quote.
        if (c == 'q' || c == 'Q') && next == Some('\'') && !previous_is_word && dialect == SqlDialect::Oracle {
            if let Some(&open) = chars.get(i + 2) {
                let close = match open {
                    '[' => ']',
                    '{' => '}',
                    '(' => ')',
                    '<' => '>',
                    other => other,
                };
                let mut j = i + 3;
                while j < n && !(chars[j] == close && chars.get(j + 1) == Some(&'\'')) {
                    j += 1;
                }
                i = (j + 2).min(n);
                tokens.push(GuardToken::Opaque);
                continue;
            }
        }
        match c {
            '\'' => {
                i = skip_quoted(i, '\'', backslash_escapes);
                tokens.push(GuardToken::Opaque);
            }
            '"' => {
                // A quoted identifier everywhere but MySQL, where it is a string — opaque either way.
                i = skip_quoted(i, '"', backslash_escapes);
                tokens.push(GuardToken::Opaque);
            }
            '`' => {
                i = skip_quoted(i, '`', false);
                tokens.push(GuardToken::Opaque);
            }
            '[' if dialect == SqlDialect::TSql => {
                i = skip_quoted(i, ']', false);
                tokens.push(GuardToken::Opaque);
            }
            '$' if dialect == SqlDialect::Postgres => {
                // `$tag$ … $tag$`, or a `$1` parameter.
                let mut j = i + 1;
                while j < n && (chars[j].is_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                // A tag never starts with a digit, which is what tells `$1$` from `$tag$`.
                let tag_shaped = j == i + 1 || !chars[i + 1].is_ascii_digit();
                if chars.get(j) == Some(&'$') && tag_shaped {
                    let tag: Vec<char> = chars[i..=j].to_vec();
                    let mut k = j + 1;
                    while k < n && !chars[k..].starts_with(&tag) {
                        k += 1;
                    }
                    i = (k + tag.len()).min(n);
                    tokens.push(GuardToken::Opaque);
                } else {
                    i = j;
                    tokens.push(GuardToken::Other);
                }
            }
            '(' => {
                tokens.push(GuardToken::Open);
                i += 1;
            }
            ')' => {
                tokens.push(GuardToken::Close);
                i += 1;
            }
            ';' => {
                tokens.push(GuardToken::Semi);
                i += 1;
            }
            '.' => {
                tokens.push(GuardToken::Dot);
                i += 1;
            }
            _ if c.is_ascii_digit() => {
                // A number, `1e5` and `0x1F` included, is never a verb.
                while i < n && (chars[i].is_alphanumeric() || chars[i] == '.') {
                    i += 1;
                }
                tokens.push(GuardToken::Other);
            }
            _ if word_char(c) => {
                let begin = i;
                while i < n && word_char(chars[i]) {
                    i += 1;
                }
                let word: String = chars[begin..i].iter().collect();
                tokens.push(GuardToken::Word(word.to_uppercase()));
            }
            _ => {
                tokens.push(GuardToken::Other);
                i += 1;
            }
        }
    }
    tokens
}

/// What a write is refused with when the connection is read-only. Separate from
/// [`read_only_guard`] because the data editor has no statement keyword to name — it is refusing
/// the whole operation.
pub fn read_only_refusal() -> String {
    "This connection is marked read-only, so nothing was written. Turn off \"Read-only\" in the \
     connection's settings to save changes."
        .to_string()
}

/// Keychain key for a connection's password. Per connection id, so two databases on the same host
/// keep separate credentials.
pub fn password_key(connection_id: &str) -> String {
    format!("db-password:{connection_id}")
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbColumn {
    pub name: String,
    /// As the engine names it (`int4`, `nvarchar`, `%Library.String`, `objectId`). Shown under the
    /// column header in the grid, and used to decide how to render and re-encode a cell.
    pub type_name: String,
}

impl DbColumn {
    pub fn new(name: impl Into<String>, type_name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            type_name: type_name.into(),
        }
    }
}

/// One statement's outcome. A console run produces one of these per statement in the batch, which
/// is what lets the UI show "3 of 4 statements ran, the fourth failed here".
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbStatementResult {
    pub statement: String,
    pub columns: Vec<DbColumn>,
    pub rows: Vec<Vec<Option<String>>>,
    /// Mongo only: each document as JSON *text*, so the console can offer a real JSON view beside
    /// the flattened grid. Empty for every SQL engine.
    ///
    /// Text rather than a `serde_json::Value` because a `Value`'s object map sorts its keys, which
    /// would move `_id` to wherever the alphabet puts it. `JSON.parse` on the frontend keeps the
    /// order this string has, so the document reads the way it is stored.
    #[serde(default)]
    pub documents: Vec<String>,
    pub rows_affected: Option<i64>,
    pub duration_ms: u64,
    /// The row limit cut the result short — there is more where this came from.
    pub truncated: bool,
    /// Server chatter that isn't a result: Postgres `NOTICE`s, SQL Server `PRINT`, IRIS console
    /// output. Losing these makes a stored procedure look like it did nothing.
    pub messages: Vec<String>,
    pub error: Option<String>,
}

impl DbStatementResult {
    pub fn empty(statement: &str) -> Self {
        Self {
            statement: statement.to_string(),
            columns: Vec::new(),
            rows: Vec::new(),
            documents: Vec::new(),
            rows_affected: None,
            duration_ms: 0,
            truncated: false,
            messages: Vec::new(),
            error: None,
        }
    }

    pub fn failed(statement: &str, error: impl Into<String>) -> Self {
        let mut result = Self::empty(statement);
        result.error = Some(error.into());
        result
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbExecuteResult {
    pub results: Vec<DbStatementResult>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbServerInfo {
    pub kind: DbKind,
    pub version: String,
    pub database: String,
    pub user: String,
    /// Anything the user should know that isn't a failure — which IRIS JDBC driver answered, "the
    /// pooler doesn't support prepared statements".
    #[serde(default)]
    pub notes: Vec<String>,
}

/// One database's schemas, as the connection dialog's chooser reads them.
///
/// Grouped by database rather than returned as one flat list because the same schema name means a
/// different thing in each — and a chooser that showed `public` once, with no idea which of six
/// databases it came from, would be asking the user to guess.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSchemaGroup {
    pub database: String,
    pub schemas: Vec<String>,
}

// ---------------------------------------------------------------------------
// The explorer tree
// ---------------------------------------------------------------------------

/// What a node in the explorer is.
///
/// The `*Folder` kinds are the grouping rows ("Tables", "Columns", …) that make a tree readable
/// instead of a wall of names. They carry no server object of their own — expanding one runs the
/// query that lists what it holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbNodeKind {
    /// The connection itself. Expanding it lists databases (or namespaces).
    Root,
    Database,
    Schema,
    TableFolder,
    ViewFolder,
    RoutineFolder,
    SequenceFolder,
    ColumnFolder,
    IndexFolder,
    KeyFolder,
    Table,
    View,
    Routine,
    Sequence,
    /// Mongo's answer to a table.
    Collection,
    Column,
    Index,
    /// A foreign key or a primary key constraint.
    Key,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbColumnInfo {
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    pub default_value: Option<String>,
    pub position: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbNode {
    /// Stable within a connection, built from the path (`db|schema|table|column`) so the frontend
    /// can key expansion state on it without inventing ids of its own.
    pub id: String,
    pub kind: DbNodeKind,
    pub name: String,
    /// The dim text after the name: a column's type, a table's row estimate, an index's columns.
    #[serde(default)]
    pub detail: String,
    pub database: Option<String>,
    pub schema: Option<String>,
    /// The relation a column/index/key belongs to.
    pub table: Option<String>,
    pub has_children: bool,
    /// Set on `Column` nodes only — the data editor needs the type and the primary-key flag to
    /// build an `UPDATE`, and it has them here rather than re-querying the catalog.
    pub column: Option<DbColumnInfo>,
}

/// Where in the tree an operation applies. Sent back verbatim by the frontend when it expands a
/// node, which is what keeps the tree stateless on this side.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbNodeRef {
    pub kind: DbNodeKind,
    pub database: Option<String>,
    pub schema: Option<String>,
    /// The object's own name — the table under a `ColumnFolder`, the table itself for a `Table`.
    pub name: Option<String>,
}

impl DbNodeRef {
    pub fn db(&self) -> Option<&str> {
        self.database.as_deref().filter(|d| !d.is_empty())
    }

    pub fn schema(&self) -> Option<&str> {
        self.schema.as_deref().filter(|s| !s.is_empty())
    }

    pub fn name(&self) -> Result<&str, String> {
        self.name
            .as_deref()
            .filter(|n| !n.is_empty())
            .ok_or_else(|| "This action needs a table or collection to work on.".to_string())
    }
}

/// Narrows the tree's root to the database the connection is actually on.
///
/// Every driver answers the root with what its account can *reach* — `pg_database`, `sys.databases`,
/// `%SYS.Namespace_List()` — which is the right answer for browsing a server and the wrong one for a
/// connection that named a database. This is the narrowing, applied over the drivers rather than
/// inside them so the rule is one rule and not five.
///
/// `current` is the server's own spelling of the database (`current_database()`, the IRIS
/// namespace), not the config field, so it holds for a connection made from a URL as well.
///
/// A `current` that matches nothing is left alone rather than filtered to an empty root: the name
/// can be one this server doesn't have, and a tree showing too much is a smaller failure than a
/// tree showing nothing.
pub fn scope_to_current_database(mut nodes: Vec<DbNode>, current: &str) -> Vec<DbNode> {
    if current.is_empty() {
        return nodes;
    }
    // Exact before loose, since two databases can differ only in case. The loose pass is for IRIS,
    // whose namespace list comes back upper-cased however the connection spelled it.
    let exact = nodes.iter().any(|node| node.database.as_deref() == Some(current));
    let keep = |node: &DbNode| match node.database.as_deref() {
        Some(name) if exact => name == current,
        Some(name) => name.eq_ignore_ascii_case(current),
        None => false,
    };
    if nodes.iter().any(keep) {
        nodes.retain(keep);
    }
    nodes
}

/// Applies the connection's own visibility rules to a level of the tree.
///
/// Over the drivers rather than inside them, for the same reason as [`scope_to_current_database`]:
/// this is a rule about what *this user* wants to look at, not about what the engine holds, and a
/// driver that knew about it would be answering a question it was never asked.
///
/// Nothing is filtered when the corresponding setting is off, and a filter that would empty a level
/// still empties it — unlike the database narrowing, a schema list is something the user chose
/// deliberately, so "you asked for a schema this database doesn't have" is worth seeing, and so is
/// "you asked for none".
pub fn filter_children(
    config: &DbConnectionConfig,
    node: &DbNodeRef,
    mut nodes: Vec<DbNode>,
) -> Vec<DbNode> {
    if node.kind == DbNodeKind::Database {
        if config.schemas_filtered {
            nodes.retain(|child| {
                config.visible_schemas.iter().any(|name| name.eq_ignore_ascii_case(&child.name))
            });
        }
        // ANDed with the tick-list above, not layered over it: the list names what you work in and
        // the pattern names what is noise, and a schema that fails either is not one you asked for.
        if config.schema_filter_enabled && !config.schema_filter.trim().is_empty() {
            nodes.retain(|child| object_filter_matches(&config.schema_filter, &child.name));
        }
    }
    let named = matches!(
        node.kind,
        DbNodeKind::TableFolder
            | DbNodeKind::ViewFolder
            | DbNodeKind::RoutineFolder
            | DbNodeKind::SequenceFolder
    );
    if named {
        let filter = config.object_filter_for(node.schema(), node.kind);
        if !filter.trim().is_empty() {
            nodes.retain(|child| object_filter_matches(filter, &child.name));
        }
    }
    nodes
}

impl DbConnectionConfig {
    /// The object filter in force inside one folder.
    ///
    /// Most specific wins, and the first match ends it: an entry for *this folder of this schema*,
    /// then one for the whole schema, then the connection's. `None` for the schema — a level with no
    /// schema, which is only Mongo — goes straight to the connection's.
    ///
    /// A *disabled* entry answers `""` rather than falling through to the next level up. Turning off
    /// the filter on the thing you are looking at has to mean that thing stops being filtered;
    /// inheriting a broader pattern at that moment would leave the tree narrowed by a rule the user
    /// just switched off, which is the one reading of "off" nobody intends.
    pub fn object_filter_for(&self, schema: Option<&str>, folder: DbNodeKind) -> &str {
        if let Some(name) = schema {
            for want in [Some(folder), None] {
                let found = self.schema_object_filters.iter().find(|entry| {
                    entry.schema.eq_ignore_ascii_case(name) && entry.folder == want
                });
                if let Some(entry) = found {
                    return if entry.enabled { &entry.pattern } else { "" };
                }
            }
        }
        if self.object_filter_enabled {
            &self.object_filter
        } else {
            ""
        }
    }
}

/// Whether one object name survives a filter.
///
/// The grammar, which is as small as it can be while still being worth typing:
///
/// - **Comma-separated terms**, any of which is enough to keep a name. `app_*, cfg_*` is "either".
/// - **A term with `*` or `?` is a pattern**, matched against the whole name: `App*` is everything
///   that starts with App, `*_log` everything that ends with it, `*tmp*` everything containing it.
///   `?` stands for exactly one character.
/// - **A term without either is a substring**, which is what this field has always meant and what
///   every filter saved before patterns existed still means. That compatibility is the reason for
///   the rule rather than anchoring everything and asking people to rewrite `invoice` as `*invoice*`.
/// - **A term starting with `!` excludes**, and exclusion wins: `!tmp_*` on its own is "everything
///   except the temporary ones", and `app_*, !app_old_*` is the useful combination.
/// - Blank between commas is ignored, so a trailing comma while typing doesn't hide the world.
///
/// Case-insensitive throughout: the five engines disagree about case, and a filter that matched
/// `Invoice` on Postgres and not on SQL Server would be a filter nobody could trust.
pub fn object_filter_matches(filter: &str, name: &str) -> bool {
    let name = name.to_lowercase();
    let mut any_positive = false;
    let mut hit_positive = false;
    for raw in filter.split(',') {
        let term = raw.trim();
        if term.is_empty() {
            continue;
        }
        let (negated, body) = match term.strip_prefix('!') {
            Some(rest) => (true, rest.trim()),
            None => (false, term),
        };
        if body.is_empty() {
            continue;
        }
        let body = body.to_lowercase();
        let matched = if body.contains('*') || body.contains('?') {
            glob_matches(&body, &name)
        } else {
            name.contains(&body)
        };
        if negated {
            if matched {
                return false;
            }
            continue;
        }
        any_positive = true;
        hit_positive |= matched;
    }
    // Only exclusions listed: everything they didn't name stays. That is what makes `!tmp_*`
    // usable on its own, which is the shape people reach for first.
    !any_positive || hit_positive
}

/// `*` (any run, including empty) and `?` (exactly one) against a whole string.
///
/// Iterative with a backtrack point rather than recursion: the input is a user-typed pattern and a
/// catalog name, and `*a*a*a*…` against a long name is a stack the recursive version would climb
/// for no reason. Both sides are already lower-cased by the caller.
fn glob_matches(pattern: &str, name: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let name: Vec<char> = name.chars().collect();
    let (mut p, mut n) = (0usize, 0usize);
    // Where to resume from if the current `*` turns out to have swallowed too little.
    let mut star: Option<usize> = None;
    let mut resume = 0usize;
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            resume = n;
            p += 1;
        } else if let Some(at) = star {
            // Give the last `*` one more character and try the rest of the pattern again.
            p = at + 1;
            resume += 1;
            n = resume;
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/// The parts of a run that aren't the statement itself.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbExecContext {
    /// Which database/namespace the console is pointed at, when it isn't the connection's own.
    pub database: Option<String>,
    /// The default schema for unqualified names (`search_path`, `USE`, no-op on Mongo).
    pub schema: Option<String>,
    /// Rows to fetch before calling the result truncated. 0 means no limit — which is a real
    /// choice for an export, and a bad one for a console.
    pub max_rows: u32,
}

impl DbExecContext {
    pub fn limit(&self) -> Option<usize> {
        if self.max_rows == 0 {
            None
        } else {
            Some(self.max_rows as usize)
        }
    }
}

/// One column of a sort, and which way.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSortKey {
    pub column: String,
    pub descending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbTableDataRequest {
    pub node: DbNodeRef,
    pub offset: u32,
    pub limit: u32,
    /// The sort keys in the order the user added them; empty for the server's own order. A list
    /// rather than one column, because a grid sorted by date *then* name is an ordinary request and
    /// one column cannot say which of the two breaks the tie.
    #[serde(default)]
    pub sort: Vec<DbSortKey>,
    /// A `WHERE` fragment (SQL) or a filter document (Mongo), exactly as typed. Interpolating it
    /// is the point — this is a database client, and the user is entitled to write predicates.
    #[serde(default)]
    pub filter: String,
    /// The rest of the query, for the engines that have one. Empty for every SQL engine, which
    /// expresses all of this in the statement itself.
    #[serde(default)]
    pub options: DbQueryOptions,
}

/// The parts of a MongoDB read that aren't the filter.
///
/// Every field is the text the user typed, parsed by the driver module rather than here: `sort` and
/// `projection` are documents in the shell dialect, `hint` is either a document or an index name,
/// and the three numbers are written into a box that also has to be allowed to be empty. Parsing
/// them at the edge would mean inventing a second dialect for the same syntax the filter box
/// already accepts.
///
/// Blank means "not set" throughout — never "set to zero". A `limit` of 0 is Mongo's own word for
/// no limit, so the two must stay distinguishable.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DbQueryOptions {
    /// `{field: 1}` — which fields come back.
    #[serde(default)]
    pub projection: String,
    /// `{field: -1}`. Takes precedence over `sort` above: a sort written out by hand is the more
    /// specific instruction, and the grid's column headers can't express `{"a.b": 1}`.
    #[serde(default)]
    pub sort: String,
    /// `{locale: "es", strength: 2}` — how strings compare, which decides both the order and what
    /// an equality match finds.
    #[serde(default)]
    pub collation: String,
    /// `{field: 1}` or `"indexName"` — the index to use instead of the one the planner picks.
    #[serde(default)]
    pub hint: String,
    /// How long the server may spend before giving up, in milliseconds.
    #[serde(default)]
    pub max_time_ms: String,
    /// Documents to skip *before* paging — added to the page's own offset, so it moves the whole
    /// window rather than fighting with it.
    #[serde(default)]
    pub skip: String,
    /// A ceiling on how many documents the query may return in total, across every page.
    #[serde(default)]
    pub limit: String,
}

/// One column of this table, and the column it points at.
///
/// Per *column* rather than per constraint, because the question the grid asks is "I am standing on
/// this cell — where does it lead?". A composite foreign key answers that question once per column;
/// following any one of them lands on the right row, since the others are constrained to match.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbForeignKey {
    /// The column in the table being viewed.
    pub column: String,
    pub ref_schema: Option<String>,
    pub ref_table: String,
    pub ref_column: String,
}

// ---------------------------------------------------------------------------
// Schema diagram
// ---------------------------------------------------------------------------

/// One column, as the diagram draws it.
///
/// A trimmed [`DbColumnInfo`]: the diagram wants what makes a column *structural* — is it the
/// identity of the row, does it point somewhere, can it be absent — and nothing else. Defaults and
/// ordinals would be a hundred kilobytes of payload on a wide schema for text nobody reads at this
/// zoom level.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbDiagramColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub primary_key: bool,
    /// Filled in from the edge list by [`mark_foreign_keys`], not by the catalog query — the two
    /// would otherwise be able to disagree about the same constraint.
    pub foreign_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbDiagramTable {
    pub schema: Option<String>,
    pub name: String,
    /// `Table`, `View` or `Collection`. A view is drawn differently: it has columns and can be
    /// referenced in conversation, but it holds no rows and declares no keys.
    pub kind: DbNodeKind,
    pub columns: Vec<DbDiagramColumn>,
    /// The server's own estimate, where it keeps one. **Never a `COUNT(*)`** — one exact count per
    /// table would turn opening a diagram into a full scan of the schema.
    pub row_estimate: Option<i64>,
}

/// One column pointing at another, which is one line on the canvas.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbDiagramEdge {
    /// The constraint's own name, so a composite key's lines can be grouped back together.
    pub constraint: String,
    pub from_schema: Option<String>,
    pub from_table: String,
    pub from_column: String,
    pub to_schema: Option<String>,
    pub to_table: String,
    pub to_column: String,
    /// True when nothing in the catalog declares this relationship and it was guessed from a name —
    /// which is the only kind Mongo can have. Drawn dashed, and counted separately, because a guess
    /// presented as a constraint is worse than no line at all.
    pub inferred: bool,
}

/// One object of a schema, with everything the catalog will say about it.
///
/// The explorer's tree answers "what is in here"; this answers "and what are they" — the type the
/// engine calls it, when it was created and last altered, what it costs on disk, roughly how many
/// rows it holds, and whatever comment somebody left on it. That is a different question, asked at a
/// different moment, which is why it is a separate call rather than more columns on [`DbNode`]:
/// sizes and row counts are the expensive part of a catalog query, and every tree expansion would
/// otherwise pay for metadata nobody asked to see.
///
/// **Every field but the name and the kind is optional, and that is the honest shape.** Postgres
/// does not record when a table was created; Mongo has no schema-level `CREATE` at all; IRIS
/// reports neither size nor dates through SQL. A `None` means "this engine will not say", and the
/// panel leaves the cell empty rather than inventing a zero.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbObjectInfo {
    pub name: String,
    /// Which explorer category it belongs to, so the panel can group and ice it with the same
    /// vocabulary the tree uses.
    pub kind: DbNodeKind,
    /// What the engine itself calls this type — `USER_TABLE`, `MATERIALIZED VIEW`, `SQL_STORED_PROCEDURE`.
    /// Its own field rather than a prettified `kind`, because the exact word is what somebody
    /// comparing against the engine's own tooling is looking for.
    pub object_type: String,
    pub created_at: Option<String>,
    pub modified_at: Option<String>,
    /// Bytes reserved for the object, indexes included.
    pub total_bytes: Option<i64>,
    /// Bytes actually holding data. Below `total_bytes` by whatever the engine has reserved and not
    /// yet filled.
    pub used_bytes: Option<i64>,
    /// An estimate, never a `COUNT(*)`: counting every table of a schema turns opening a tab into a
    /// full scan per table.
    pub rows: Option<i64>,
    pub comment: String,
}

/// A whole schema's structure, in one answer.
///
/// Deliberately not assembled from the per-table calls the explorer already has: a schema with 300
/// tables would be 600 round trips and would take minutes on anything remote. Every driver answers
/// this with two catalog queries — all columns, then all foreign keys — and the frontend does the
/// counting and the layout.
/// The most tables a schema diagram reads columns and keys for. A diagram past this is not readable
/// anyway, and on a large catalog (TrakCare's `SQLUser`) reading all of them is what made the
/// server abort the statement.
pub const DIAGRAM_MAX_TABLES: usize = 150;

/// Which tables and views a schema diagram keeps: the object filter in force on the schema's
/// `Tables` and `Views` folders, exactly as the explorer tree narrows them.
#[derive(Clone, Debug, Default)]
pub struct DiagramFilter {
    pub tables: String,
    pub views: String,
}

impl DiagramFilter {
    pub fn for_schema(config: &DbConnectionConfig, schema: Option<&str>) -> Self {
        Self {
            tables: config.object_filter_for(schema, DbNodeKind::TableFolder).trim().to_string(),
            views: config.object_filter_for(schema, DbNodeKind::ViewFolder).trim().to_string(),
        }
    }

    pub fn narrows(&self) -> bool {
        !self.tables.is_empty() || !self.views.is_empty()
    }

    pub fn keeps(&self, name: &str, view: bool) -> bool {
        let filter = if view { &self.views } else { &self.tables };
        filter.is_empty() || object_filter_matches(filter, name)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSchemaDiagram {
    pub database: Option<String>,
    pub schema: Option<String>,
    pub tables: Vec<DbDiagramTable>,
    pub edges: Vec<DbDiagramEdge>,
    /// What the reader needs in order to trust the picture: a sample size, a truncation, a
    /// relationship that was inferred rather than read. Shown in the panel, not swallowed.
    pub notes: Vec<String>,
}

/// Flags the columns that appear as the source of an edge.
///
/// Applied over the drivers rather than inside them, for the same reason as
/// [`scope_to_current_database`]: "this column has a foreign key" and "this line exists" are the
/// same fact, and deriving one from the other is what stops them drifting apart.
pub fn mark_foreign_keys(tables: &mut [DbDiagramTable], edges: &[DbDiagramEdge]) {
    for table in tables.iter_mut() {
        for column in table.columns.iter_mut() {
            column.foreign_key = edges.iter().any(|edge| {
                edge.from_table == table.name
                    && edge.from_column == column.name
                    && edge.from_schema.as_deref().unwrap_or_default()
                        == table.schema.as_deref().unwrap_or_default()
            });
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbRowEditKind {
    Insert,
    Update,
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbCell {
    pub column: String,
    /// `None` is NULL. A literal empty string is `Some("")`, and the two are not interchangeable —
    /// which is why this isn't a bare `String`.
    pub value: Option<String>,
    /// The column's type as introspection reported it, so the driver can cast the text back
    /// (`$1::numeric`) instead of guessing from the characters.
    #[serde(default)]
    pub type_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbRowEdit {
    pub kind: DbRowEditKind,
    /// Columns being written. Empty for a delete.
    #[serde(default)]
    pub values: Vec<DbCell>,
    /// How to find the row again: the primary key when there is one, otherwise every original
    /// value of the row. Empty for an insert.
    #[serde(default)]
    pub keys: Vec<DbCell>,
    /// A whole document, in the shell dialect, standing in for `values`. MongoDB only.
    ///
    /// The cell list can say "set these fields to these strings" and nothing else, which is enough
    /// for a grid and not enough for a document: removing a field, reordering an array, changing a
    /// number to a string, or nesting one object inside another are all ordinary edits that have no
    /// spelling as a list of columns. So the document views send the document itself, and the
    /// driver replaces the stored one with it — `keys` still says which document.
    #[serde(default)]
    pub document: Option<String>,
}

/// Whether an edit has to touch exactly one row to have done what the grid showed.
///
/// An update or a delete names one row — by its key, or without one by every value it had. Zero rows
/// means that row changed or went away in another session since the page was read; several means
/// its values could not tell it apart from its twins. Either way the statement did something other
/// than what the user saw staged, so the batch is rolled back. An insert names no row and is left to
/// the server.
pub fn edit_expects_one_row(edit: &DbRowEdit) -> bool {
    matches!(edit.kind, DbRowEditKind::Update | DbRowEditKind::Delete)
}

/// What a batch is refused with when one of its edits touched the wrong number of rows. `ordinal` is
/// 1-based, the way the preview listed them.
pub fn wrong_row_count(ordinal: usize, total: usize, affected: u64, statement: &str) -> String {
    let why = if affected == 0 {
        "It matched no row: the row was changed or deleted in another session after the page was \
         loaded, or a value used to find it no longer compares equal. Reload and make the change \
         again."
    } else {
        "The values used to find it match several rows — without a primary key, identical rows \
         can't be told apart. Change them with an explicit statement in the console."
    };
    format!(
        "Nothing was saved: change {ordinal} of {total} would have affected {affected} rows \
         instead of one, so the whole batch was rolled back. {why}\n\n{statement}"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbEditResult {
    pub applied: u32,
    /// Every statement that ran, in order. Shown back to the user because a data editor that
    /// silently generates DML is a data editor you cannot trust.
    pub statements: Vec<String>,
    pub error: Option<String>,
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/// A live connection to one database.
pub enum Session {
    Postgres(postgres::PgSession),
    Mssql(mssql::MssqlSession),
    Mongo(mongo::MongoSession),
    Iris(iris::IrisSession),
    Redis(redis::RedisSession),
    /// MySQL and MariaDB both — one driver, see `datasource::mysql`.
    Mysql(mysql::MysqlSession),
    Sqlite(sqlite::SqliteSession),
    Oracle(oracle::OracleSession),
    Jdbc(jdbc::JdbcSession),
}

impl Session {
    /// Opens a connection. `database` overrides the config's own — that is how the explorer walks
    /// a server with several databases on it.
    ///
    /// Two things happen around the driver's own connect: the SSH tunnel is raised first and the
    /// config re-pointed at its local end, so no driver has to know tunnelling exists; and the
    /// startup script runs last, so a session is only ever handed out already set up.
    pub async fn open(config: &DbConnectionConfig, database: Option<&str>) -> Result<Self, String> {
        Self::open_tagged(config, database, "").await
    }

    /// [`Self::open`], for a session that must not share the JVM bridge's slot with another one of
    /// the same connection and database — a console's, or a one-off job's. The bridge keys sessions
    /// by id, and opening a second under the same id closes the first; `tag` is what tells them
    /// apart. The engines with a socket of their own ignore it.
    pub async fn open_tagged(
        config: &DbConnectionConfig,
        database: Option<&str>,
        tag: &str,
    ) -> Result<Self, String> {
        let tunnelled;
        // A SQLite database is a file on this machine; there is nothing at the far end of a tunnel
        // to reach, so a stale `ssh_enabled` on one is ignored rather than dialled.
        let config = if config.ssh_enabled && config.kind != DbKind::Sqlite {
            // A URL names the real host and port, and every driver here prefers it over the
            // fields — so a tunnelled connection defined by URL would quietly connect *around* the
            // tunnel, to a host that is usually unreachable and occasionally the wrong one. Silently
            // dropping the URL is worse still: it carries the credentials. So this is refused.
            if !config.url.trim().is_empty() {
                return Err("A connection through an SSH tunnel has to be defined by fields, not \
                            by a URL: the URL names the host to connect to directly, which is what \
                            the tunnel exists to avoid. Switch to Fields on the General tab, or \
                            turn the tunnel off."
                    .to_string());
            }
            let tunnel = tunnel::open(config).await?;
            let mut through = config.clone();
            through.host = "127.0.0.1".to_string();
            through.port = tunnel.local_port;
            tunnelled = through;
            &tunnelled
        } else {
            config
        };

        let session = match config.kind {
            DbKind::Postgres | DbKind::Supabase => postgres::PgSession::open(config, database)
                .await
                .map(Session::Postgres),
            DbKind::Sqlserver => mssql::MssqlSession::open(config, database)
                .await
                .map(Session::Mssql),
            DbKind::Mongodb => mongo::MongoSession::open(config, database)
                .await
                .map(Session::Mongo),
            DbKind::Iris => iris::IrisSession::open(config, database, tag)
                .await
                .map(Session::Iris),
            DbKind::Redis => redis::RedisSession::open(config, database)
                .await
                .map(Session::Redis),
            DbKind::Mysql | DbKind::Mariadb => mysql::MysqlSession::open(config, database)
                .await
                .map(Session::Mysql),
            DbKind::Sqlite => sqlite::SqliteSession::open(config, database)
                .await
                .map(Session::Sqlite),
            DbKind::Oracle => oracle::OracleSession::open(config, database, tag)
                .await
                .map(Session::Oracle),
            DbKind::Jdbc => jdbc::JdbcSession::open(config, database, tag)
                .await
                .map(Session::Jdbc),
        }?;
        session.run_startup_script(config).await?;
        Ok(session)
    }

    /// Runs the connection's startup script, if it has one.
    ///
    /// A failure fails the *connection*, rather than being reported and moved past. The script's
    /// whole purpose is to put the session into a state the rest of the work assumes — a
    /// `search_path`, a role, a timezone — so a session that didn't get it is not a working session
    /// with a warning attached, it is a session that will answer later questions wrongly.
    async fn run_startup_script(&self, config: &DbConnectionConfig) -> Result<(), String> {
        if config.startup_script.trim().is_empty() {
            return Ok(());
        }
        let ctx = DbExecContext { database: None, schema: None, max_rows: 1 };
        let result = self.execute(&config.startup_script, &ctx).await?;
        let failed = result
            .results
            .iter()
            .find_map(|statement| statement.error.as_ref().map(|error| (statement, error)));
        if let Some((statement, error)) = failed {
            return Err(format!(
                "This connection's startup script failed, so the connection was not opened.\n\n{}\n\n{error}",
                statement.statement.trim()
            ));
        }
        Ok(())
    }

    /// The cheapest statement that proves the connection still works, for the keep-alive sweep.
    async fn ping(&self) -> Result<(), String> {
        let ctx = DbExecContext { database: None, schema: None, max_rows: 1 };
        match self {
            // `{ ping: 1 }` is the command Mongo's own drivers use for exactly this.
            Session::Mongo(_) => self.execute("{ \"ping\": 1 }", &ctx).await.map(|_| ()),
            // Its own arm, and not an oversight that it cannot share the `SELECT 1` below: the
            // Redis driver refuses `SELECT` *locally*, before any bytes are sent (it would
            // re-point every tab sharing the multiplexed connection), so falling through would
            // make keep-alive silently do nothing at all — the worst of both outcomes to debug.
            Session::Redis(_) => self.execute("PING", &ctx).await.map(|_| ()),
            // Oracle has no `SELECT` without a `FROM`; `DUAL` is the table that exists for this.
            Session::Oracle(_) => self.execute("SELECT 1 FROM DUAL", &ctx).await.map(|_| ()),
            // `Connection.isValid`: half the JDBC engines refuse a `SELECT` with no `FROM`.
            Session::Jdbc(s) => s.ping().await,
            _ => self.execute("SELECT 1", &ctx).await.map(|_| ()),
        }
    }

    pub fn info(&self) -> DbServerInfo {
        match self {
            Session::Postgres(s) => s.info(),
            Session::Mssql(s) => s.info(),
            Session::Mongo(s) => s.info(),
            Session::Iris(s) => s.info(),
            Session::Redis(s) => s.info(),
            Session::Mysql(s) => s.info(),
            Session::Sqlite(s) => s.info(),
            Session::Oracle(s) => s.info(),
            Session::Jdbc(s) => s.info(),
        }
    }

    /// False once the connection is unusable, so the registry replaces it instead of handing back
    /// a client whose every call will fail.
    ///
    /// Each engine knows in its own way. Postgres answers from its connection task's flag, IRIS from
    /// whether the JVM carrying its JDBC driver is still running, and SQL Server from whether the
    /// TDS stream has already failed once — tiberius offers nothing to ask, so it is remembered.
    ///
    /// Mongo is the one that stays `true`, and that is not an omission: its driver owns a connection
    /// pool with topology monitoring behind the single `Client` handle, so a server that restarted
    /// or a socket that dropped is rediscovered and replaced *inside* the client. Throwing the
    /// session away would discard a healthy pool to build an identical one.
    /// Column types for a statement whose result arrived without them, where the engine can say
    /// without running it again. Only Postgres needs and answers this; see
    /// [`postgres::PgSession::describe_columns`].
    pub async fn column_types(&self, statement: &str) -> Option<Vec<String>> {
        match self {
            Session::Postgres(s) => s.describe_columns(statement).await,
            _ => None,
        }
    }

    pub fn is_alive(&self) -> bool {
        match self {
            Session::Postgres(s) => s.is_alive(),
            Session::Iris(s) => s.is_alive(),
            Session::Mssql(s) => s.is_alive(),
            Session::Mongo(_) => true,
            // Same bargain as Mongo's, for the same reason: `ConnectionManager` reconnects behind
            // the handle, so a server that restarted is already recovered inside the client.
            // Throwing the session away would discard a healthy multiplexed connection to build an
            // identical one.
            Session::Redis(_) => true,
            Session::Mysql(s) => s.is_alive(),
            // A file cannot drop off the network. A connection whose file was deleted underneath it
            // fails every statement with a message saying so, which is the right thing to show.
            Session::Sqlite(_) => true,
            Session::Oracle(s) => s.is_alive(),
            Session::Jdbc(s) => s.is_alive(),
        }
    }

    pub async fn children(&self, node: &DbNodeRef) -> Result<Vec<DbNode>, String> {
        match self {
            Session::Postgres(s) => s.children(node).await,
            Session::Mssql(s) => s.children(node).await,
            Session::Mongo(s) => s.children(node).await,
            Session::Iris(s) => s.children(node).await,
            Session::Redis(s) => s.children(node).await,
            Session::Mysql(s) => s.children(node).await,
            Session::Sqlite(s) => s.children(node).await,
            Session::Oracle(s) => s.children(node).await,
            Session::Jdbc(s) => s.children(node).await,
        }
    }

    pub async fn execute(&self, sql: &str, ctx: &DbExecContext) -> Result<DbExecuteResult, String> {
        match self {
            Session::Postgres(s) => s.execute(sql, ctx).await,
            Session::Mssql(s) => s.execute(sql, ctx).await,
            Session::Mongo(s) => s.execute(sql, ctx).await,
            Session::Iris(s) => s.execute(sql, ctx).await,
            Session::Redis(s) => s.execute(sql, ctx).await,
            Session::Mysql(s) => s.execute(sql, ctx).await,
            Session::Sqlite(s) => s.execute(sql, ctx).await,
            Session::Oracle(s) => s.execute(sql, ctx).await,
            Session::Jdbc(s) => s.execute(sql, ctx).await,
        }
    }

    pub async fn table_data(
        &self,
        request: &DbTableDataRequest,
    ) -> Result<DbStatementResult, String> {
        match self {
            Session::Postgres(s) => s.table_data(request).await,
            Session::Mssql(s) => s.table_data(request).await,
            Session::Mongo(s) => s.table_data(request).await,
            Session::Iris(s) => s.table_data(request).await,
            Session::Redis(s) => s.table_data(request).await,
            Session::Mysql(s) => s.table_data(request).await,
            Session::Sqlite(s) => s.table_data(request).await,
            Session::Oracle(s) => s.table_data(request).await,
            Session::Jdbc(s) => s.table_data(request).await,
        }
    }

    /// This table's foreign keys, for the grid to follow. Empty is a real answer — a table without
    /// them, or an engine with no such concept — and never an error: no column of this table leads
    /// anywhere is exactly what the grid needs to know.
    pub async fn foreign_keys(&self, node: &DbNodeRef) -> Result<Vec<DbForeignKey>, String> {
        match self {
            Session::Postgres(s) => s.foreign_keys(node).await,
            Session::Mssql(s) => s.foreign_keys(node).await,
            // Mongo has no foreign keys to read: a reference between collections is a convention
            // held by the application, and guessing at one would send the user to a wrong document.
            Session::Mongo(_) => Ok(Vec::new()),
            // Redis declares no relationships between keys either. Guessing at one would mean
            // matching on values, which sends the user to a wrong key as often as a right one.
            Session::Redis(_) => Ok(Vec::new()),
            Session::Iris(s) => s.foreign_keys(node).await,
            Session::Mysql(s) => s.foreign_keys(node).await,
            Session::Sqlite(s) => s.foreign_keys(node).await,
            Session::Oracle(s) => s.foreign_keys(node).await,
            Session::Jdbc(s) => s.foreign_keys(node).await,
        }
    }

    /// Everything a schema diagram needs, in one call.
    ///
    /// `node` is the container to draw: a schema on a SQL engine, a database on Mongo. Each driver
    /// reads it wholesale rather than per table — see [`DbSchemaDiagram`] — and the `foreign_key`
    /// flags are derived here so they cannot disagree with the lines.
    /// Every object of one schema, with its catalog metadata.
    ///
    /// One call per schema rather than one per object, for the same reason `schema_diagram` is: a
    /// schema with 300 tables would otherwise be 300 round trips, and on anything remote that is
    /// minutes.
    pub async fn schema_objects(&self, node: &DbNodeRef) -> Result<Vec<DbObjectInfo>, String> {
        match self {
            Session::Postgres(s) => s.schema_objects(node).await,
            Session::Mssql(s) => s.schema_objects(node).await,
            Session::Mongo(s) => s.schema_objects(node).await,
            Session::Iris(s) => s.schema_objects(node).await,
            Session::Redis(s) => s.schema_objects(node).await,
            Session::Mysql(s) => s.schema_objects(node).await,
            Session::Sqlite(s) => s.schema_objects(node).await,
            Session::Oracle(s) => s.schema_objects(node).await,
            Session::Jdbc(s) => s.schema_objects(node).await,
        }
    }

    /// The schema drawn, narrowed by `filter` — the connection's object filter, the one the tree
    /// already applies. The two drivers whose catalog reads grow with the schema (IRIS and JDBC)
    /// apply it *before* asking for columns and keys; for the rest it is applied to the answer, so
    /// the picture matches the tree whatever the engine.
    pub async fn schema_diagram(&self, node: &DbNodeRef, filter: &DiagramFilter) -> Result<DbSchemaDiagram, String> {
        let mut diagram = match self {
            Session::Postgres(s) => s.schema_diagram(node).await,
            Session::Mssql(s) => s.schema_diagram(node).await,
            Session::Mongo(s) => s.schema_diagram(node).await,
            Session::Iris(s) => s.schema_diagram(node, filter).await,
            Session::Redis(s) => s.schema_diagram(node).await,
            Session::Mysql(s) => s.schema_diagram(node).await,
            Session::Sqlite(s) => s.schema_diagram(node).await,
            Session::Oracle(s) => s.schema_diagram(node).await,
            Session::Jdbc(s) => s.schema_diagram(node, filter).await,
        }?;
        if filter.narrows() {
            diagram.tables.retain(|table| filter.keeps(&table.name, table.kind == DbNodeKind::View));
            let kept: std::collections::HashSet<String> = diagram.tables.iter().map(|table| table.name.clone()).collect();
            diagram.edges.retain(|edge| kept.contains(&edge.from_table));
        }
        mark_foreign_keys(&mut diagram.tables, &diagram.edges);
        Ok(diagram)
    }

    /// The total under the current filter. `options` narrows it further on the engines that have
    /// them — a `limit` the user set caps the count as well, or the pager would offer pages the
    /// query will never return.
    pub async fn row_count(
        &self,
        node: &DbNodeRef,
        filter: &str,
        options: &DbQueryOptions,
    ) -> Result<i64, String> {
        match self {
            Session::Postgres(s) => s.row_count(node, filter).await,
            Session::Mssql(s) => s.row_count(node, filter).await,
            Session::Mongo(s) => s.row_count(node, filter, options).await,
            Session::Iris(s) => s.row_count(node, filter).await,
            Session::Redis(s) => s.row_count(node, filter).await,
            Session::Mysql(s) => s.row_count(node, filter).await,
            Session::Sqlite(s) => s.row_count(node, filter).await,
            Session::Oracle(s) => s.row_count(node, filter).await,
            Session::Jdbc(s) => s.row_count(node, filter).await,
        }
    }

    /// What [`Self::apply_edits`] would run for these edits, written by the same code and run by
    /// nobody — so the confirmation can show the exact statements first.
    pub async fn edit_statements(&self, node: &DbNodeRef, edits: &[DbRowEdit]) -> Result<Vec<String>, String> {
        match self {
            Session::Postgres(s) => s.edit_statements(node, edits),
            Session::Mssql(s) => s.edit_statements(node, edits),
            Session::Mongo(s) => s.edit_statements(node, edits),
            Session::Iris(s) => s.edit_statements(node, edits),
            Session::Redis(s) => s.edit_statements(node, edits).await,
            Session::Mysql(s) => s.edit_statements(node, edits),
            Session::Sqlite(s) => s.edit_statements(node, edits),
            Session::Oracle(s) => s.edit_statements(node, edits),
            Session::Jdbc(s) => s.edit_statements(node, edits),
        }
    }

    pub async fn apply_edits(
        &self,
        node: &DbNodeRef,
        edits: &[DbRowEdit],
    ) -> Result<DbEditResult, String> {
        match self {
            Session::Postgres(s) => s.apply_edits(node, edits).await,
            Session::Mssql(s) => s.apply_edits(node, edits).await,
            Session::Mongo(s) => s.apply_edits(node, edits).await,
            Session::Iris(s) => s.apply_edits(node, edits).await,
            Session::Redis(s) => s.apply_edits(node, edits).await,
            Session::Mysql(s) => s.apply_edits(node, edits).await,
            Session::Sqlite(s) => s.apply_edits(node, edits).await,
            Session::Oracle(s) => s.apply_edits(node, edits).await,
            Session::Jdbc(s) => s.apply_edits(node, edits).await,
        }
    }

    /// Every row one statement returns, written to `sink` — "export everything" from a console.
    ///
    /// Postgres, MySQL and SQL Server stream: their protocols hand rows over as they arrive, and
    /// each is written before the next is read. The others read the whole result and then write it,
    /// which is how their drivers answer anyway (the JVM bridge and `runCommand` both return a
    /// statement's result whole).
    pub async fn export_statement(
        &self,
        sql: &str,
        ctx: &DbExecContext,
        sink: &mut dyn export::RowSink,
    ) -> Result<(), String> {
        match self {
            Session::Postgres(s) => s.stream_rows(sql, ctx, sink).await,
            Session::Mysql(s) => s.stream_rows(sql, ctx, sink).await,
            Session::Mssql(s) => s.stream_rows(sql, ctx, sink).await,
            _ => {
                let unlimited = DbExecContext { max_rows: 0, ..ctx.clone() };
                let result = self.execute(sql, &unlimited).await?;
                let first = result
                    .results
                    .into_iter()
                    .next()
                    .ok_or_else(|| "There is no statement to export.".to_string())?;
                if let Some(error) = first.error {
                    return Err(error);
                }
                write_result(&first, sink)
            }
        }
    }

    /// Every row of a table under the grid's filter and sort, written to `sink`.
    ///
    /// The streaming engines run one unpaged `SELECT` — paging an unordered table with `OFFSET`
    /// can repeat or skip rows between pages on Postgres, whose synchronised scans start wherever
    /// another scan is. The rest page through [`Self::table_data`], which keeps memory bounded and is
    /// the read the grid itself trusts; the paging is on the same order the grid shows.
    pub async fn export_table(
        &self,
        request: &DbTableDataRequest,
        sink: &mut dyn export::RowSink,
    ) -> Result<(), String> {
        match self {
            Session::Postgres(s) => s.export_table(request, sink).await,
            Session::Mysql(s) => s.export_table(request, sink).await,
            Session::Mssql(s) => s.export_table(request, sink).await,
            _ => {
                const PAGE: u32 = 2_000;
                let mut page = request.clone();
                page.offset = 0;
                page.limit = PAGE;
                let mut described = false;
                loop {
                    let result = self.table_data(&page).await?;
                    if !described {
                        sink.columns(&result.columns)?;
                        described = true;
                    }
                    let read = result.rows.len();
                    write_rows(&result, sink)?;
                    // A short page is the last one. Decided from the count rather than from
                    // `truncated`, which not every driver sets on a page that happened to be full.
                    if read < PAGE as usize {
                        return Ok(());
                    }
                    page.offset = page.offset.saturating_add(PAGE);
                }
            }
        }
    }

    pub async fn object_ddl(&self, node: &DbNodeRef) -> Result<String, String> {
        match self {
            Session::Postgres(s) => s.object_ddl(node).await,
            Session::Mssql(s) => s.object_ddl(node).await,
            Session::Mongo(s) => s.object_ddl(node).await,
            Session::Iris(s) => s.object_ddl(node).await,
            Session::Redis(s) => s.object_ddl(node).await,
            Session::Mysql(s) => s.object_ddl(node).await,
            Session::Sqlite(s) => s.object_ddl(node).await,
            Session::Oracle(s) => s.object_ddl(node).await,
            Session::Jdbc(s) => s.object_ddl(node).await,
        }
    }

    /// `analyze` asks for the measured plan where the engine has one (Postgres, MySQL 8.0.18+);
    /// the rest ignore it. Measuring means running the statement, so it is refused for anything
    /// that isn't a read — before any engine sees it.
    pub async fn explain(&self, sql: &str, ctx: &DbExecContext, analyze: bool) -> Result<String, String> {
        let analyze = analyze && matches!(self, Session::Postgres(_) | Session::Mysql(_));
        if analyze {
            if let Some(dialect) = self.dialect() {
                analyze_guard(sql, dialect)?;
            }
        }
        match self {
            Session::Postgres(s) => s.explain(sql, ctx, analyze).await,
            Session::Mssql(s) => s.explain(sql, ctx).await,
            Session::Mongo(s) => s.explain(sql, ctx).await,
            Session::Iris(s) => s.explain(sql, ctx).await,
            Session::Redis(s) => s.explain(sql, ctx).await,
            Session::Mysql(s) => s.explain(sql, ctx, analyze).await,
            Session::Sqlite(s) => s.explain(sql, ctx).await,
            Session::Oracle(s) => s.explain(sql, ctx).await,
            Session::Jdbc(s) => s.explain(sql, ctx).await,
        }
    }

    /// The SQL this session speaks, or `None` for the engines without SQL. Per session, not per
    /// kind: a MySQL server's `sql_mode` decides how a literal has to be written.
    pub fn dialect(&self) -> Option<SqlDialect> {
        match self {
            Session::Postgres(_) => Some(SqlDialect::Postgres),
            Session::Mssql(_) => Some(SqlDialect::TSql),
            Session::Iris(_) => Some(SqlDialect::Iris),
            Session::Mysql(s) => Some(s.dialect()),
            Session::Sqlite(_) => Some(SqlDialect::Sqlite),
            Session::Oracle(_) => Some(SqlDialect::Oracle),
            Session::Jdbc(s) => Some(s.dialect()),
            Session::Mongo(_) | Session::Redis(_) => None,
        }
    }

    /// Turns autocommit off for a multi-statement transaction, or back on after it. Only the JVM
    /// engines need it — their JDBC connection commits every statement until told otherwise, and
    /// neither IRIS nor Oracle has a `BEGIN` that overrides that. Everyone else opens a transaction
    /// with a statement and ignores this.
    pub async fn set_autocommit(&self, enabled: bool) -> Result<(), String> {
        match self {
            Session::Iris(s) => s.set_autocommit(enabled).await,
            Session::Oracle(s) => s.set_autocommit(enabled).await,
            Session::Jdbc(s) => s.set_autocommit(enabled).await,
            _ => Ok(()),
        }
    }

    /// Asks the *server* to abandon the running statement.
    ///
    /// Two engines can. Postgres opens a second connection and sends `CancelRequest`; IRIS calls
    /// `Statement.cancel()` on the JDBC statement, which the driver turns into the same request on
    /// its own control channel. Either way the query stops server-side and its transaction rolls
    /// back. For the other two, cancelling only drops our end of the call — see [`DbRegistry::run`]
    /// for what that means.
    pub async fn cancel_running(&self) {
        match self {
            Session::Postgres(s) => s.cancel_running().await,
            Session::Iris(s) => s.cancel_running().await,
            // `KILL QUERY` from a second connection: the statement stops on the server and its locks
            // go with it. The session is still thrown away afterwards — see `poisoned_by_cancel`.
            Session::Mysql(s) => s.cancel_running().await,
            // `sqlite3_interrupt`, which the statement notices at its next step and stops with
            // `SQLITE_INTERRUPT`; the connection is fine afterwards.
            Session::Sqlite(s) => s.cancel_running(),
            Session::Oracle(s) => s.cancel_running().await,
            Session::Jdbc(s) => s.cancel_running().await,
            // Mongo and Redis fall here, and for Redis it is a decision rather than a gap: there is
            // no per-request cancel, and `CLIENT KILL` from a second connection would kill every
            // other tab's in-flight commands on the shared multiplexer. `DbRegistry::run` dropping
            // the future is the whole cancel — safe here precisely because the connection is
            // multiplexed. See `poisoned_by_cancel`.
            _ => {}
        }
    }

    /// Whether abandoning a call leaves the connection unusable. TDS interleaves a result set with
    /// the request stream, so a query dropped mid-flight leaves unread tokens that the next
    /// statement would misread as its own answer — the session has to go.
    ///
    /// Redis stays `false`, and that is load-bearing rather than incidental: its driver uses a
    /// *multiplexed* connection whose background actor tags responses and consumes them whether or
    /// not a caller is still waiting. A plain `redis::aio::Connection` would have exactly the TDS
    /// problem and would have to be listed here — which is why `redis.rs` says never to swap it.
    pub fn poisoned_by_cancel(&self) -> bool {
        // MySQL joins it: a query future dropped mid-read leaves the rest of its packets on the
        // socket, and the next statement would read them as its own answer.
        matches!(self, Session::Mssql(_) | Session::Mysql(_))
    }

    /// Records that this session is unusable, for the callers that know it before the driver does.
    ///
    /// Removing the entry from the registry is not enough on its own: every `Arc<Session>` already
    /// handed out keeps working against it, and [`Self::is_alive`] would keep saying yes. This is
    /// what makes an abandoned call visible to whoever still holds the session.
    pub fn poison(&self) {
        match self {
            Session::Mssql(s) => s.poison(),
            Session::Mysql(s) => s.poison(),
            _ => {}
        }
    }
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

/// Live sessions, keyed by connection *and* database: Postgres can't switch database on an open
/// connection, so "expand another database" genuinely is another connection. The other engines
/// could share one, and don't, because a per-database key also means one slow database can't hold
/// up the explorer for the rest.
fn session_key(connection_id: &str, database: Option<&str>) -> String {
    match database.filter(|d| !d.is_empty()) {
        Some(db) => format!("{connection_id}#{db}"),
        None => connection_id.to_string(),
    }
}

/// The database a session is filed under: `None` for a Redis database that is the connection's own.
///
/// The tree's root asks with no database and its `db0` node with `"0"`, and on Redis both are the
/// same database — but two keys, so two connections to it. Folded into one here; any other database,
/// and every other engine, keeps the name it was asked with.
fn keyed_database<'a>(config: &DbConnectionConfig, database: Option<&'a str>) -> Option<&'a str> {
    let named = database.filter(|d| !d.is_empty())?;
    let own = match config.database.trim() {
        "" => "0",
        own => own,
    };
    (config.kind != DbKind::Redis || named != own).then_some(named)
}

/// Which of a connection's sessions a call runs on.
///
/// Two per connection and database, because they used to be one and that was a bug with teeth: a
/// `BEGIN` typed in a console was committed — or rolled back — by the next "Apply" in the data
/// editor, which ran its own `BEGIN … COMMIT` on the same socket; and a Postgres transaction aborted
/// by a typo in the console blocked the explorer, the grid and Apply alike, with no button anywhere
/// to get out. The console now has a session of its own, which is the only one a user can leave a
/// transaction open on, and everything the app does on the user's behalf — tree, pages, counts, DDL,
/// Apply — runs on the other.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbLane {
    /// The app's own work: the explorer, the grid and its Apply, counts, DDL, diagrams.
    #[default]
    Work,
    /// Statements typed into a console.
    Console,
    /// A model's reads (`cf db --read`, `cf dbschema`): one session per connection and database,
    /// always opened read-only, kept apart from the explorer's — which may be writable — so the
    /// driver keeps refusing writes on it. It used to be a fresh connection per statement, which an
    /// agent asking in a loop turned into one connect (and, on Entra, one token) per question. Never
    /// sent by the frontend.
    #[serde(skip)]
    Ai,
}

/// How long an AI session may sit unused before the sweep closes it, when the connection's own
/// auto-disconnect is off. A model asks in bursts; between them the server should not be holding a
/// connection for a chat that may never ask again.
pub const AI_IDLE: std::time::Duration = std::time::Duration::from_secs(300);

impl DbLane {
    /// The lane a call really gets. MongoDB and Redis have one: neither holds transaction state on
    /// a session here (Redis's console refuses `MULTI`), and each driver's handle is already a pool
    /// or a multiplexer — a second one would be a second pool for nothing.
    pub fn for_kind(self, kind: DbKind) -> Self {
        match (self, kind) {
            // Never folded into the explorer's: that one may be writable, and this one is what
            // makes a model's read a read.
            (DbLane::Ai, _) => DbLane::Ai,
            (_, DbKind::Mongodb | DbKind::Redis) => DbLane::Work,
            _ => self,
        }
    }

    /// What the JVM bridge's session id carries, so a console and the explorer on the same
    /// namespace are two sessions there too. See [`Session::open_tagged`].
    fn tag(self) -> &'static str {
        match self {
            DbLane::Work => "",
            DbLane::Console => "@console",
            DbLane::Ai => "@ai",
        }
    }
}

/// Whether a console's session is inside a transaction — what the console's indicator shows, with
/// its Commit and Rollback.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DbTransactionState {
    #[default]
    None,
    Open,
    /// Postgres: a statement failed inside the transaction, and until it ends the server answers
    /// every statement but `ROLLBACK` with "current transaction is aborted".
    Aborted,
}

/// A console run's results, and the transaction state the session was left in.
#[derive(Debug, Clone, Serialize)]
pub struct DbConsoleRun {
    #[serde(flatten)]
    pub result: DbExecuteResult,
    pub transaction: DbTransactionState,
}

/// The dialect a connection's console is parsed in, or `None` for the engines without SQL.
pub fn console_dialect(kind: DbKind) -> Option<SqlDialect> {
    match kind {
        DbKind::Postgres | DbKind::Supabase => Some(SqlDialect::Postgres),
        DbKind::Sqlserver => Some(SqlDialect::TSql),
        DbKind::Iris => Some(SqlDialect::Iris),
        // The escapes only matter for what is inside a literal, which is skipped either way.
        DbKind::Mysql | DbKind::Mariadb => Some(SqlDialect::MySql { backslash_escapes: true }),
        DbKind::Sqlite => Some(SqlDialect::Sqlite),
        DbKind::Oracle => Some(SqlDialect::Oracle),
        // Each driver's own dialect is the session's (`JdbcSession::dialect`); without one, the
        // standard's — which is what this one is used for: finding where statements end.
        DbKind::Jdbc => Some(SqlDialect::Sqlite),
        DbKind::Mongodb | DbKind::Redis => None,
    }
}

/// The transaction state after a console run, from the state before it and what ran.
///
/// Read from the statements themselves — `BEGIN`/`START TRANSACTION` open one, `COMMIT`/`ROLLBACK`
/// (and Postgres' `END`/`ABORT`) close it — because none of these drivers exposes the server's own
/// flag. Two engine rules on top: Postgres aborts a transaction on *any* failed statement inside it
/// (and says so, as SQLSTATE 25P02's "current transaction is aborted"), and MySQL commits one
/// implicitly before DDL. A failed statement changes nothing else: a failed `COMMIT` did not commit.
pub fn next_transaction_state(
    kind: DbKind,
    mut state: DbTransactionState,
    results: &[DbStatementResult],
) -> DbTransactionState {
    let Some(dialect) = console_dialect(kind) else { return DbTransactionState::None };
    let postgres = dialect == SqlDialect::Postgres;
    let mysql = matches!(dialect, SqlDialect::MySql { .. });
    for result in results {
        if let Some(error) = &result.error {
            let aborted = error.contains("current transaction is aborted");
            if postgres && (state != DbTransactionState::None || aborted) {
                state = DbTransactionState::Aborted;
            }
            continue;
        }
        let words: Vec<String> = guard_tokens(&result.statement, dialect)
            .into_iter()
            .filter_map(|token| match token {
                GuardToken::Word(word) => Some(word),
                _ => None,
            })
            .take(3)
            .collect();
        let word = |index: usize| words.get(index).map(String::as_str).unwrap_or("");
        state = match word(0) {
            // `BEGIN` alone is a block in T-SQL and PL/SQL; there a transaction says `TRAN`.
            "BEGIN" if dialect == SqlDialect::TSql => {
                if matches!(word(1), "TRAN" | "TRANSACTION" | "DISTRIBUTED") {
                    DbTransactionState::Open
                } else {
                    state
                }
            }
            "BEGIN" if dialect == SqlDialect::Oracle => state,
            "BEGIN" => DbTransactionState::Open,
            "START" if word(1) == "TRANSACTION" => DbTransactionState::Open,
            // `ROLLBACK TO SAVEPOINT` stays inside the transaction.
            "ROLLBACK" if word(1) == "TO" || word(2) == "TO" => state,
            "COMMIT" | "ROLLBACK" => DbTransactionState::None,
            "END" | "ABORT" if postgres => DbTransactionState::None,
            "CREATE" | "ALTER" | "DROP" | "TRUNCATE" | "RENAME" | "GRANT" | "REVOKE" if mysql => {
                DbTransactionState::None
            }
            _ => state,
        };
    }
    state
}

/// One open session, plus what the idle sweep needs to know about it.
struct Live {
    session: Arc<Session>,
    connection_id: String,
    /// Milliseconds since process start, at the last time this session was handed to a caller.
    /// Monotonic and atomic, so the sweep can read it without taking the map's lock.
    ///
    /// **Only real use stamps this.** The keep-alive ping deliberately does not: it has its own
    /// clock in `last_pinged`, because a ping that reset this one would hold `idle` down forever
    /// and the auto-disconnect deadline would never be reached. See [`sweep`].
    last_used: std::sync::atomic::AtomicU64,
    /// When the keep-alive last pinged, so the ping repeats on its own period instead of once every
    /// [`SWEEP_INTERVAL`] for as long as the session stays idle.
    last_pinged: std::sync::atomic::AtomicU64,
    /// Zero means off, for both.
    keep_alive: std::time::Duration,
    auto_disconnect: std::time::Duration,
    /// Whether a console left this session inside a transaction. Also what keeps the idle sweep
    /// off it: closing a session with an open transaction rolls it back, and a transaction the user
    /// is thinking about is not an idle connection.
    transaction: Mutex<DbTransactionState>,
}

type Sessions = Arc<Mutex<HashMap<String, Arc<Live>>>>;

/// How often the idle sweep runs. Coarse on purpose: both settings it serves are measured in tens
/// of seconds, and a sweep is a lock and some arithmetic per open session.
const SWEEP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5);

/// How long a keep-alive ping may take before it is abandoned. A ping exists to prove a quiet socket
/// still carries traffic; one that hasn't answered in this long has told us what we needed to know,
/// and waiting longer would only pin the task down.
const PING_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

/// How long the exit path waits after dropping the sessions, so each driver's own task gets polled
/// once more and writes its goodbye — a Postgres `Terminate`, IRIS's `close` into the JVM. Short:
/// the sockets die with the process anyway, and this only buys a clean close over an abrupt one.
const GOODBYE: std::time::Duration = std::time::Duration::from_millis(250);

#[derive(Default)]
pub struct DbRegistry {
    sessions: Sessions,
    /// One lock per session key being opened right now — see [`DbRegistry::session_in`].
    opening: Mutex<HashMap<String, OpenGate>>,
    /// `run_id` → the switch that stops it. A `oneshot` rather than a flag so the waiting side is
    /// a future `select!` can race, the same shape `ApiRegistry` uses for an in-flight send.
    cancels: Mutex<HashMap<String, oneshot::Sender<()>>>,
    /// Whether the idle sweep is running. Started on the first session rather than at
    /// construction, because the registry is built before there is a Tokio runtime to spawn into;
    /// it stops once no session is left, and the next one starts it again.
    sweeping: Arc<std::sync::atomic::AtomicBool>,
}

/// Where the callers of one session key queue while it is being opened: the lock, and what the open
/// in front of them failed with, if it did.
///
/// The failure is kept for exactly as long as the gate lives — until the last caller queued at it
/// has gone (`DbRegistry::release_gate`). So everyone who was waiting when a connect failed gets
/// that same error instead of dialling again in turn: a wrong password with five callers behind it
/// used to be five logins refused in a row, and a server counting failed logins locks the user out
/// on fewer than that. A caller that arrives once the gate is gone finds a new one and tries again.
type OpenGate = Arc<tokio::sync::Mutex<Option<String>>>;

/// The single flight itself, apart from the registry so its rule can be tested with a fake open:
/// behind the gate, an open that failed for the callers in front is this caller's answer too; else
/// a session someone in front already filed (`find`); else this caller opens, and leaves its failure
/// for the ones behind.
async fn one_open_at_a_time<T, Find, Open, Opening>(gate: &OpenGate, find: Find, open: Open) -> Result<T, String>
where
    Find: FnOnce() -> Option<T>,
    Open: FnOnce() -> Opening,
    Opening: Future<Output = Result<T, String>>,
{
    let mut failed = gate.lock().await;
    if let Some(error) = failed.as_ref() {
        return Err(error.clone());
    }
    if let Some(found) = find() {
        return Ok(found);
    }
    let opened = open().await;
    *failed = opened.as_ref().err().cloned();
    opened
}

/// Milliseconds since the first call. Monotonic — unlike the wall clock, which a machine waking
/// from sleep or an NTP correction can move backwards, and which would then make a session look
/// like it was used in the future.
fn now_millis() -> u64 {
    static START: OnceLock<std::time::Instant> = OnceLock::new();
    START.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64
}

impl DbRegistry {
    /// The session for this connection/database, opening one if there isn't a usable one already.
    ///
    /// Callers that arrive together for the same session wait for one connect rather than each
    /// dialling its own: they used to race, all open a connection and keep the last — a tree that
    /// expands a few branches at once on a fresh connection was that many logins in the same second
    /// for one user. The wait is per session key (see [`Self::gate`]), so a slow connect stalls only
    /// the callers of that connection and database, never another one.
    pub async fn session(
        &self,
        config: &DbConnectionConfig,
        database: Option<&str>,
    ) -> Result<Arc<Session>, String> {
        self.session_in(config, database, DbLane::Work).await
    }

    /// [`Self::session`], on a given lane — see [`DbLane`].
    pub async fn session_in(
        &self,
        config: &DbConnectionConfig,
        database: Option<&str>,
        lane: DbLane,
    ) -> Result<Arc<Session>, String> {
        self.ensure_sweeper();
        let lane = lane.for_kind(config.kind);
        let database = keyed_database(config, database);
        let key = Self::session_key_in(&config.id, database, lane);
        if let Some(session) = self.usable(&key) {
            return Ok(session);
        }
        let gate = self.gate(&key);
        let opened = one_open_at_a_time(&gate, || self.usable(&key), || self.open_into(config, database, lane, key.clone())).await;
        self.release_gate(&key, &gate);
        opened
    }

    /// The live session under `key`, stamped as used — or `None`, with a dead one dropped.
    fn usable(&self, key: &str) -> Option<Arc<Session>> {
        let existing = self.lookup(key)?;
        if existing.session.is_alive() {
            existing.last_used.store(now_millis(), std::sync::atomic::Ordering::Relaxed);
            return Some(existing.session.clone());
        }
        self.forget(key);
        None
    }

    /// The lock that lets one caller at a time open the session under `key`.
    fn gate(&self, key: &str) -> OpenGate {
        let mut gates = self.opening.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        gates.entry(key.to_string()).or_default().clone()
    }

    /// Forgets `key`'s gate once nobody else is waiting at it — the map holds one, `gate` the other.
    fn release_gate(&self, key: &str, gate: &OpenGate) {
        let mut gates = self.opening.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if Arc::strong_count(gate) <= 2 {
            gates.remove(key);
        }
    }

    /// Opens the session and files it under `key`.
    async fn open_into(
        &self,
        config: &DbConnectionConfig,
        database: Option<&str>,
        lane: DbLane,
        key: String,
    ) -> Result<Arc<Session>, String> {
        let session = match Session::open_tagged(config, database, lane.tag()).await {
            Ok(session) => Arc::new(session),
            Err(e) => {
                // The tunnel goes up before the driver dials (see `Session::open`), so a driver that
                // then fails — wrong password, wrong database — would leave an `ssh` holding a
                // forward for a session that never existed, under a connection the sweep will never
                // visit because it has nothing in the map.
                self.close_tunnel_if_unused(&config.id);
                return Err(e);
            }
        };
        let now = now_millis();
        let live = Arc::new(Live {
            session: session.clone(),
            connection_id: config.id.clone(),
            last_used: std::sync::atomic::AtomicU64::new(now),
            last_pinged: std::sync::atomic::AtomicU64::new(now),
            keep_alive: std::time::Duration::from_secs(config.keep_alive_secs as u64),
            auto_disconnect: lane_idle(lane, config.auto_disconnect_secs),
            transaction: Mutex::new(DbTransactionState::None),
        });
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(key, live);
        }
        // Again now that it is in the map: a sweep that found the map empty while this connected
        // has stopped, and this session needs one.
        self.ensure_sweeper();
        Ok(session)
    }

    /// The transaction state recorded for the session under `key`. `None` when there is no session
    /// — a session that closed took its transaction with it.
    pub fn transaction_state(&self, key: &str) -> DbTransactionState {
        self.lookup(key)
            .and_then(|live| live.transaction.lock().ok().map(|state| *state))
            .unwrap_or_default()
    }

    /// Records a console run's outcome — but only on the session it ran on. A session replaced in
    /// the meantime (a reconnect, a cancel that poisoned it) starts with no transaction, and the old
    /// one's state must not be written onto it.
    pub fn set_transaction_state(&self, key: &str, session: &Arc<Session>, state: DbTransactionState) {
        if let Some(live) = self.lookup(key).filter(|live| Arc::ptr_eq(&live.session, session)) {
            if let Ok(mut current) = live.transaction.lock() {
                *current = state;
            }
        }
    }

    /// Runs one read against a session, reopening once if the session turned out to be dead.
    ///
    /// Only for the introspection the app issues on the user's behalf — listing children, reading a
    /// catalog, counting rows. Those are pure reads that CodeFlow composed itself, so running one
    /// twice is free of consequence, and retrying is the difference between a tree that quietly
    /// works after the server bounced and one that shows a red row until the user finds Disconnect.
    ///
    /// Never for `db_execute` or `db_apply_edits`: a statement the *user* wrote may have committed
    /// before the stream broke, and replaying it is how you get two inserts from one Run.
    pub async fn read<T, F, Fut>(
        &self,
        config: &DbConnectionConfig,
        database: Option<&str>,
        operation: F,
    ) -> Result<T, String>
    where
        F: Fn(Arc<Session>) -> Fut,
        Fut: Future<Output = Result<T, String>>,
    {
        let session = self.session(config, database).await?;
        let outcome = operation(session.clone()).await;
        if outcome.is_ok() || session.is_alive() {
            return outcome;
        }
        // Evict the dead one so `session()` dials a new one rather than handing it back — but only
        // if it is still the one in the map. A concurrent caller may already have replaced it, and
        // removing *that* would throw away a healthy connection to open a third.
        self.forget_this(&session_key(&config.id, keyed_database(config, database)), &session);
        drop(session);
        let session = self.session(config, database).await?;
        operation(session).await
    }

    /// Starts the idle sweep, once. See [`sweep`] for what it does.
    fn ensure_sweeper(&self) {
        if self.sweeping.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let sessions = self.sessions.clone();
        let sweeping = Arc::clone(&self.sweeping);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(SWEEP_INTERVAL).await;
                sweep(&sessions).await;
                // Nothing left to watch: stop waking every five seconds for an empty map. A session
                // opened from here on starts the sweep again (see `session_in`).
                if sessions.lock().map(|map| map.is_empty()).unwrap_or(false) {
                    sweeping.store(false, std::sync::atomic::Ordering::SeqCst);
                    return;
                }
            }
        });
    }

    fn lookup(&self, key: &str) -> Option<Arc<Live>> {
        self.sessions.lock().ok()?.get(key).cloned()
    }

    fn forget(&self, key: &str) {
        if let Ok(mut map) = self.sessions.lock() {
            map.remove(key);
        }
    }

    /// [`Self::forget`], but only if the entry is still the session the caller was holding.
    ///
    /// Public for the callers that hold a session outside [`Self::run`] — a model's read that timed
    /// out, or left a transaction open — and must not hand it to the next caller.
    pub fn forget_this(&self, key: &str, session: &Arc<Session>) {
        if let Ok(mut map) = self.sessions.lock() {
            let stale = map
                .get(key)
                .is_some_and(|live| Arc::ptr_eq(&live.session, session));
            if stale {
                map.remove(key);
            }
        }
    }

    /// Closes every session of a connection — every database and both lanes — and the SSH tunnel
    /// they shared, which has nothing left to carry.
    ///
    /// Sessions first, tunnel second. The other order cuts the forward out from under the drivers
    /// while they are still writing their goodbye through it, which turns a clean disconnect into an
    /// abandoned socket for the server to time out on its own.
    ///
    /// Matched on the entry's own `connection_id` rather than on the shape of its key, which is what
    /// every function here does now: keys grew a lane, and a rule written against their spelling is
    /// a rule the next change to that spelling silently breaks.
    pub fn disconnect(&self, connection_id: &str) {
        let dropped: Vec<Arc<Live>> = match self.sessions.lock() {
            Ok(mut map) => {
                let keys: Vec<String> = map
                    .iter()
                    .filter(|(_, live)| live.connection_id == connection_id)
                    .map(|(key, _)| key.clone())
                    .collect();
                keys.iter().filter_map(|key| map.remove(key)).collect()
            }
            Err(_) => Vec::new(),
        };
        drop(dropped);
        tunnel::close(connection_id);
    }

    /// Closes the tunnel of a connection that has no sessions left.
    ///
    /// The guard matters: several databases of one server share a single tunnel, so a failure on the
    /// fourth must not pull the forward out from under the three that are working — and neither must
    /// a Test run from the edit dialog of a connection that is open and being used right now.
    pub fn close_tunnel_if_unused(&self, connection_id: &str) {
        let still_open = self
            .sessions
            .lock()
            .map(|map| map.values().any(|live| live.connection_id == connection_id))
            .unwrap_or(true);
        if !still_open {
            tunnel::close(connection_id);
        }
    }

    /// Closes every session and every tunnel, for the app's exit path.
    ///
    /// This is what stops a quit from leaving state behind on the far side. Nothing else can do it:
    /// the registry is managed state and the tunnel map is a `static`, and the process ends through
    /// `std::process::exit`, which runs no destructor for either — so without this call the server
    /// only ever learns the client is gone from the FIN the kernel emits, and the `ssh -N -L` child
    /// is not even reached by that.
    ///
    /// The wait in the middle is what turns "the socket closed" into "the client said goodbye":
    /// each driver's own task needs one more poll to write its `Terminate`, and IRIS's `Drop` needs
    /// it to get its `close` as far as the JVM.
    ///
    /// And the tunnels go *after* that wait, which is the whole point of ordering it this way.
    /// Dropping a session only schedules its goodbye — the write happens on a worker thread, a poll
    /// later — while `tunnel::close_all` kills the `ssh` synchronously, right here. Closing the
    /// tunnels first would tear down the forward the goodbye still has to travel through, and on a
    /// tunnelled connection every clean close would silently become an abandoned socket.
    pub async fn close_all(&self) {
        let dropped: Vec<Arc<Live>> = match self.sessions.lock() {
            Ok(mut map) => map.drain().map(|(_, live)| live).collect(),
            Err(_) => Vec::new(),
        };
        let had_sessions = !dropped.is_empty();
        drop(dropped);
        if had_sessions {
            tokio::time::sleep(GOODBYE).await;
        }
        // Unconditional: a connection can have raised a tunnel and never got a session onto it.
        tunnel::close_all();
    }

    /// Closes the sessions nobody is using, and the tunnels left with nothing to carry.
    ///
    /// For the moment the window is closed to the background: the workspace is off screen, so every
    /// idle session is a connection held on the server for a UI nobody is looking at. A session with
    /// a query in flight holds a second `Arc` and is left exactly where it is — the same test the
    /// idle sweep uses — and everything reopens by itself on the next call, so the cost of being
    /// wrong is one connect.
    pub fn close_idle(&self) {
        let mut dropped: Vec<Arc<Live>> = Vec::new();
        let mut orphaned: Vec<String> = Vec::new();
        if let Ok(mut map) = self.sessions.lock() {
            let idle: Vec<String> = map
                .iter()
                // A console session inside a transaction is not idle, however quiet: closing it
                // would roll the transaction back while the window is merely out of sight.
                .filter(|(_, live)| {
                    Arc::strong_count(&live.session) == 1
                        && live.transaction.lock().map(|state| *state == DbTransactionState::None).unwrap_or(true)
                })
                .map(|(key, _)| key.clone())
                .collect();
            for key in idle {
                if let Some(live) = map.remove(&key) {
                    let still_open =
                        map.values().any(|other| other.connection_id == live.connection_id);
                    if !still_open {
                        orphaned.push(live.connection_id.clone());
                    }
                    dropped.push(live);
                }
            }
        }
        drop(dropped);
        for connection_id in orphaned {
            tunnel::close(&connection_id);
        }
    }

    /// Which connections currently hold at least one open session. Drives the dot next to a
    /// connection in the explorer.
    pub fn connected(&self) -> Vec<String> {
        let Ok(map) = self.sessions.lock() else {
            return Vec::new();
        };
        let mut ids: Vec<String> = map.values().map(|live| live.connection_id.clone()).collect();
        ids.sort();
        ids.dedup();
        ids
    }

    /// Runs one cancellable operation.
    ///
    /// On cancel the server is asked to stop (Postgres only) and the local future is dropped. When
    /// dropping it would leave the protocol mid-stream — TDS — the session is discarded too, so
    /// the next statement reconnects rather than reading the abandoned rows as its own result.
    pub async fn run<T, F>(
        &self,
        run_id: &str,
        session: &Arc<Session>,
        key: &str,
        operation: F,
    ) -> Result<T, String>
    where
        F: Future<Output = Result<T, String>>,
    {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut map) = self.cancels.lock() {
            map.insert(run_id.to_string(), tx);
        }
        let outcome = tokio::select! {
            result = operation => result,
            _ = rx => {
                session.cancel_running().await;
                if session.poisoned_by_cancel() {
                    // Both, and in this order: the flag reaches whoever already holds the session —
                    // a second console on the same database, mid-statement behind the client mutex —
                    // while dropping the entry stops the next caller being handed it at all.
                    session.poison();
                    self.forget_this(key, session);
                }
                Err(CANCELLED.to_string())
            }
        };
        if let Ok(mut map) = self.cancels.lock() {
            map.remove(run_id);
        }
        outcome
    }

    /// Stops a run. Unknown ids are fine: a cancel legitimately races a query that just finished.
    pub fn cancel(&self, run_id: &str) {
        let sender = self.cancels.lock().ok().and_then(|mut map| map.remove(run_id));
        if let Some(sender) = sender {
            let _ = sender.send(());
        }
    }

    pub fn session_key(connection_id: &str, database: Option<&str>) -> String {
        session_key(connection_id, database)
    }

    /// The registry key of a lane's session. A console's is its own entry, prefixed so that it can
    /// never collide with a database that happens to be called "console".
    pub fn session_key_in(connection_id: &str, database: Option<&str>, lane: DbLane) -> String {
        match lane {
            DbLane::Work => session_key(connection_id, database),
            DbLane::Console => format!("console|{}", session_key(connection_id, database)),
            DbLane::Ai => format!("ai|{}", session_key(connection_id, database)),
        }
    }
}

/// A session's auto-disconnect: the connection's own, except that an AI session with none set gets
/// [`AI_IDLE`] — see there.
fn lane_idle(lane: DbLane, auto_disconnect_secs: u32) -> std::time::Duration {
    match (lane, auto_disconnect_secs) {
        (DbLane::Ai, 0) => AI_IDLE,
        (_, secs) => std::time::Duration::from_secs(secs as u64),
    }
}

/// One pass of the idle sweep: close what has gone quiet for too long, and poke what would
/// otherwise be closed *for* us.
///
/// The two settings pull opposite ways and both are legitimate, so a session can have either, and
/// auto-disconnect wins when it has both — the connection the user asked to be let go of is not one
/// to keep alive. That priority is why the ping has a clock of its own: it used to re-stamp
/// `last_used`, which held `idle` at zero and meant a session with the shorter keep-alive never
/// reached its auto-disconnect deadline at all. The keep-alive silently cancelled the setting it was
/// supposed to lose to.
///
/// **A session in use is never touched.** `Arc::strong_count == 1` means nobody but this map holds
/// it; a query in flight holds a second `Arc` from [`DbRegistry::session`], so the sweep skips it
/// however idle the clock says it is. Without that check a long-running query would have the
/// session closed out from under it at exactly the moment it looked idlest — and, since `last_used`
/// is stamped when a session is *handed out* rather than when the work finishes, would also collect
/// a keep-alive ping queued behind its own statement.
/// What one pass of [`sweep`] decides to do with one idle session.
#[derive(Debug, PartialEq, Eq)]
enum SweepAction {
    /// Past its auto-disconnect deadline: close it.
    Expire,
    /// Quiet long enough that something between here and the server may be about to drop the
    /// socket: send a trivial statement.
    Ping,
    Leave,
}

/// The decision, as arithmetic — free of the map, the clock and the sessions, so the rule the two
/// timers follow can be stated in tests instead of inferred from behaviour against a live server.
///
/// `idle` is time since a caller last held the session; `quiet` is time since the last keep-alive
/// ping. They are separate for a reason: pinging used to reset `idle` too, which pinned it below the
/// auto-disconnect deadline forever whenever the keep-alive period was the shorter of the two — so a
/// connection configured to be handed back after five minutes, with a thirty-second keep-alive, was
/// never handed back at all. Zero means off, for either.
fn sweep_action(
    idle: u64,
    quiet: u64,
    keep_alive: std::time::Duration,
    auto_disconnect: std::time::Duration,
) -> SweepAction {
    let past = |limit: std::time::Duration, since: u64| {
        !limit.is_zero() && since >= limit.as_millis() as u64
    };
    if past(auto_disconnect, idle) {
        // Auto-disconnect wins when a session has both: the connection the user asked to be let go
        // of is not one to keep alive.
        SweepAction::Expire
    } else if past(keep_alive, idle) && past(keep_alive, quiet) {
        SweepAction::Ping
    } else {
        SweepAction::Leave
    }
}

async fn sweep(sessions: &Sessions) {
    use std::sync::atomic::Ordering;

    let now = now_millis();
    let mut expired: Vec<(String, String)> = Vec::new();
    let mut due: Vec<Arc<Live>> = Vec::new();

    if let Ok(map) = sessions.lock() {
        for (key, live) in map.iter() {
            if Arc::strong_count(&live.session) != 1 {
                // In use, so idle time starts when the last caller lets go — not when it took the
                // session. `last_used` is stamped on acquisition, which is early enough that a query
                // running longer than the auto-disconnect deadline would come back to a session
                // already past it, and be closed the moment it finished.
                live.last_used.store(now, Ordering::Relaxed);
                continue;
            }
            // A session already known to be dead goes now, whatever the timers say. Nothing else
            // collects them: the liveness check runs when a session is *handed out*, so an idle one
            // that the keep-alive or the server killed would sit in the map — and in the explorer's
            // connected dot — until somebody used it and got the error.
            if !live.session.is_alive() {
                expired.push((key.clone(), live.connection_id.clone()));
                continue;
            }
            let idle = now.saturating_sub(live.last_used.load(Ordering::Relaxed));
            let quiet = now.saturating_sub(live.last_pinged.load(Ordering::Relaxed));
            // Closing a session inside a transaction rolls it back behind the user's back, so one
            // is never expired for being quiet — only kept alive.
            let holding = live
                .transaction
                .lock()
                .map(|state| *state != DbTransactionState::None)
                .unwrap_or(false);
            let auto_disconnect = if holding { std::time::Duration::ZERO } else { live.auto_disconnect };
            match sweep_action(idle, quiet, live.keep_alive, auto_disconnect) {
                SweepAction::Expire => expired.push((key.clone(), live.connection_id.clone())),
                SweepAction::Ping => due.push(live.clone()),
                SweepAction::Leave => {}
            }
        }
    }

    if !expired.is_empty() {
        let mut orphaned: Vec<String> = Vec::new();
        // Collected rather than dropped in place: a driver's destructor does real work — Mongo's
        // takes its own locks to end sessions — and running it under this map's lock is how an
        // unrelated caller ends up blocked behind somebody else's disconnect.
        let mut dropped: Vec<Arc<Live>> = Vec::new();
        if let Ok(mut map) = sessions.lock() {
            for (key, connection_id) in &expired {
                // Re-checked under this lock: a caller can have taken the session between the two,
                // and evicting it then would leave that call running against a session the explorer
                // no longer counts as connected while the next one opens a second connection.
                let taken = map
                    .get(key)
                    .is_some_and(|live| Arc::strong_count(&live.session) != 1);
                if taken {
                    continue;
                }
                if let Some(live) = map.remove(key) {
                    dropped.push(live);
                }
                // The tunnel belongs to the connection, not to one of its sessions, so it only goes
                // when the last of them has.
                let still_open = map.values().any(|other| other.connection_id == *connection_id);
                if !still_open {
                    orphaned.push(connection_id.clone());
                }
            }
        }
        drop(dropped);
        for connection_id in orphaned {
            tunnel::close(&connection_id);
        }
    }

    for live in due {
        // Stamped before the ping rather than after: a ping that is slow — which is exactly what
        // happens on the flaky link this feature exists for — must not make the next sweep think
        // the session went quiet again and send a second one.
        live.last_pinged.store(now_millis(), Ordering::Relaxed);
        // Spawned rather than awaited, and bounded. The sweep is a single task, so awaiting here
        // put every session's keep-alive *and* auto-disconnect behind the slowest ping — and on SQL
        // Server a ping waits on the same client mutex a ten-minute query is holding.
        //
        // What moves in is the `Arc<Live>`, and the ping then borrows the session out of it. Cloning
        // the `Arc<Session>` instead would raise its strong count, which is the very thing the loop
        // above reads as "in use" — so a ping slower than one sweep would re-stamp `last_used` and
        // push the auto-disconnect deadline away again. The keep-alive would be starving the
        // auto-disconnect through a second door.
        tokio::spawn(async move {
            if tokio::time::timeout(PING_TIMEOUT, live.session.ping()).await.is_err() {
                // Timing out is the strongest evidence there is that this socket is the black hole
                // the keep-alive exists to detect — and it is evidence nothing else records, because
                // an abandoned future returns no error for a driver to report. Worse, abandoning it
                // is itself damaging on TDS: the call is dropped mid-stream, so the next statement
                // opens by draining a socket that may never answer. Say so, and let the next sweep
                // evict it.
                live.session.poison();
            }
        });
    }
}

/// Why a console statement can't be exported whole, if it can't.
///
/// Exporting runs the statement a second time — the console showed a page of its result, and the
/// file wants all of it — so only a read may go: a `DELETE … RETURNING` or a `deleteMany` run twice
/// has done its damage twice. Judged with the read-only guard's own rules, per engine.
pub fn export_refusal(kind: DbKind, sql: &str) -> Option<String> {
    let writes = match kind {
        DbKind::Mongodb => mongo::statement_writes(sql),
        DbKind::Redis => redis::statement_writes(sql),
        _ => console_dialect(kind).is_some_and(|dialect| read_only_guard(sql, true, dialect).is_err()),
    };
    writes.then(|| {
        "Only a statement that reads can be exported whole: exporting runs it again, and this one \
         would write."
            .to_string()
    })
}

/// A whole result into a sink: its columns, then its rows.
fn write_result(result: &DbStatementResult, sink: &mut dyn export::RowSink) -> Result<(), String> {
    sink.columns(&result.columns)?;
    write_rows(result, sink)
}

/// A result's rows into a sink — as documents when the engine has them, so a JSON export of a Mongo
/// collection keeps the nesting the grid's columns flatten.
fn write_rows(result: &DbStatementResult, sink: &mut dyn export::RowSink) -> Result<(), String> {
    for (index, row) in result.rows.iter().enumerate() {
        match result.documents.get(index) {
            Some(document) => sink.document(document, row)?,
            None => sink.row(row)?,
        }
    }
    Ok(())
}

/// A connection config with every field at its default, for the drivers' own tests.
#[cfg(test)]
pub(crate) mod tests_support {
    use super::{DbAuthMethod, DbConnectionConfig, DbKind, DbSslMode};

    pub fn config(kind: DbKind) -> DbConnectionConfig {
        DbConnectionConfig {
            id: "test".into(),
            kind,
            host: "localhost".into(),
            port: 0,
            database: String::new(),
            user: String::new(),
            password: String::new(),
            auth_method: DbAuthMethod::Password,
            tenant_id: String::new(),
            url: String::new(),
            ssl: DbSslMode::Disable,
            options: Vec::new(),
            read_only: false,
            environment: String::new(),
            connect_timeout_ms: 0,
            show_all_databases: false,
            visible_schemas: Vec::new(),
            schemas_filtered: false,
            schema_filter: String::new(),
            schema_filter_enabled: true,
            object_filter: String::new(),
            object_filter_enabled: true,
            schema_object_filters: Vec::new(),
            keep_alive_secs: 0,
            auto_disconnect_secs: 0,
            startup_script: String::new(),
            ssl_ca_file: String::new(),
            ssl_cert_file: String::new(),
            ssl_key_file: String::new(),
            ssh_enabled: false,
            ssh_host: String::new(),
            ssh_port: 0,
            ssh_user: String::new(),
            ssh_key_file: String::new(),
            driver_id: String::new(),
            url_template: String::new(),
            url_values: Vec::new(),
        }
    }
}

/// The one error string the frontend matches on, to show "cancelled" instead of a red failure.
pub const CANCELLED: &str = "Query cancelled";

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/// Splits a console buffer into statements on `;`, ignoring the ones inside a string literal, a
/// quoted identifier, a line comment or a block comment.
///
/// Not a parser — a scanner with a handful of states. It gets `';'` and `-- ;` right, which is what
/// actually appears in a console; what it cannot know about is a dialect's own statement
/// terminator, so each dialect's is handled explicitly: `$$`-quoted bodies for Postgres, `DELIMITER`
/// and backslash escapes for MySQL, PL/SQL blocks ended by a lone `/` for Oracle. `GO` is left to
/// the engine that understands it, and SQLite doesn't come through here at all — its driver lets
/// SQLite's own parser find the boundaries, which is the only way a `CREATE TRIGGER … BEGIN … END;`
/// splits right.
pub fn split_statements(sql: &str, dialect: Option<SqlDialect>) -> Vec<String> {
    let chars: Vec<char> = sql.chars().collect();
    let mysql = matches!(dialect, Some(SqlDialect::MySql { .. }));
    let backslash_escapes = matches!(dialect, Some(SqlDialect::MySql { backslash_escapes: true }));
    let oracle = dialect == Some(SqlDialect::Oracle);
    let mut out = Vec::new();
    let mut current = String::new();
    let mut i = 0;
    // Postgres function bodies are wrapped in a `$tag$ … $tag$` literal that can hold anything,
    // semicolons included. While inside one, nothing else is looked at.
    let mut dollar_tag: Option<String> = None;
    // MySQL clients change the terminator with `DELIMITER //` so a procedure body's own semicolons
    // survive. The directive is the client's, never the server's, so it is consumed here.
    let mut delimiter: Vec<char> = vec![';'];
    // Oracle: whether the statement being read is a PL/SQL block, decided at its first word. A block
    // is full of semicolons that belong to it and ends only at a line holding nothing but `/`.
    let mut plsql: Option<bool> = None;

    let flush = |current: &mut String, out: &mut Vec<String>| {
        if !current.trim().is_empty() {
            out.push(current.trim().to_string());
        }
        current.clear();
    };

    while i < chars.len() {
        let c = chars[i];

        if let Some(tag) = &dollar_tag {
            if chars[i..].starts_with(&tag.chars().collect::<Vec<_>>()[..]) {
                current.push_str(tag);
                i += tag.chars().count();
                dollar_tag = None;
                continue;
            }
            current.push(c);
            i += 1;
            continue;
        }

        // `DELIMITER xx` on a line of its own, between statements.
        if mysql && current.trim().is_empty() && at_line_start(&chars, i) {
            let line: String = chars[i..].iter().take_while(|ch| **ch != '\n').collect();
            let mut words = line.split_whitespace();
            if words.next().is_some_and(|word| word.eq_ignore_ascii_case("DELIMITER")) {
                if let Some(next) = words.next() {
                    delimiter = next.chars().collect();
                }
                i += line.chars().count();
                current.clear();
                continue;
            }
        }

        // Oracle's run command: a line holding only `/` ends whatever statement is open, block or not.
        if oracle && c == '/' && at_line_start(&chars, i) {
            let rest: String = chars[i + 1..].iter().take_while(|ch| **ch != '\n').collect();
            if rest.trim().is_empty() {
                i += 1 + rest.chars().count();
                flush(&mut current, &mut out);
                plsql = None;
                continue;
            }
        }

        // The first word of an Oracle statement decides whether `;` ends it.
        if oracle && plsql.is_none() && !c.is_whitespace() && !(c == '-' && chars.get(i + 1) == Some(&'-')) && !(c == '/' && chars.get(i + 1) == Some(&'*')) {
            plsql = Some(opens_plsql_block(&chars[i..]));
        }

        match c {
            '-' if chars.get(i + 1) == Some(&'-') => {
                while i < chars.len() && chars[i] != '\n' {
                    current.push(chars[i]);
                    i += 1;
                }
            }
            '#' if mysql => {
                while i < chars.len() && chars[i] != '\n' {
                    current.push(chars[i]);
                    i += 1;
                }
            }
            '/' if chars.get(i + 1) == Some(&'*') => {
                current.push('/');
                current.push('*');
                i += 2;
                while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                    current.push(chars[i]);
                    i += 1;
                }
                if i < chars.len() {
                    current.push('*');
                    current.push('/');
                    i += 2;
                }
            }
            // Oracle's alternative quoting, `q'[ … ]'`: the literal ends at the closing bracket
            // followed by a quote, so a lone `'` inside it is text.
            'q' | 'Q' if oracle && chars.get(i + 1) == Some(&'\'') && chars.get(i + 2).is_some() => {
                let open = chars[i + 2];
                let close = match open {
                    '[' => ']',
                    '{' => '}',
                    '(' => ')',
                    '<' => '>',
                    other => other,
                };
                current.push(c);
                current.push('\'');
                current.push(open);
                i += 3;
                while i < chars.len() {
                    current.push(chars[i]);
                    if chars[i] == close && chars.get(i + 1) == Some(&'\'') {
                        current.push('\'');
                        i += 2;
                        break;
                    }
                    i += 1;
                }
            }
            '\'' | '"' | '`' | '[' => {
                // `[` quotes an identifier in T-SQL. The three dialects added later have no such
                // quote, and a stray `[` there — a JSON path outside a string, say — must not
                // swallow the rest of the buffer looking for a `]`. The older ones keep the
                // behaviour they always had.
                if c == '['
                    && matches!(
                        dialect,
                        Some(SqlDialect::MySql { .. } | SqlDialect::Oracle | SqlDialect::Sqlite)
                    )
                {
                    current.push(c);
                    i += 1;
                    continue;
                }
                let close = match c {
                    '[' => ']',
                    other => other,
                };
                current.push(c);
                i += 1;
                while i < chars.len() {
                    let ch = chars[i];
                    current.push(ch);
                    i += 1;
                    // In MySQL's default mode a backslash escapes the next character inside a
                    // string, so `'it\'s'` is one literal.
                    if backslash_escapes && ch == '\\' && c != '`' {
                        if let Some(&next) = chars.get(i) {
                            current.push(next);
                            i += 1;
                        }
                        continue;
                    }
                    if ch == close {
                        // Doubling is how every dialect here escapes the closer inside a literal.
                        if chars.get(i) == Some(&close) {
                            current.push(close);
                            i += 1;
                            continue;
                        }
                        break;
                    }
                }
            }
            '$' if dialect == Some(SqlDialect::Postgres) => {
                let mut tag = String::from("$");
                let mut j = i + 1;
                while j < chars.len() && (chars[j].is_alphanumeric() || chars[j] == '_') {
                    tag.push(chars[j]);
                    j += 1;
                }
                if chars.get(j) == Some(&'$') {
                    tag.push('$');
                    current.push_str(&tag);
                    i = j + 1;
                    dollar_tag = Some(tag);
                } else {
                    current.push(c);
                    i += 1;
                }
            }
            ';' if oracle && plsql == Some(true) => {
                current.push(c);
                i += 1;
            }
            _ if chars[i..].starts_with(&delimiter) => {
                i += delimiter.len();
                flush(&mut current, &mut out);
                plsql = None;
            }
            _ => {
                current.push(c);
                i += 1;
            }
        }
    }

    flush(&mut current, &mut out);
    out
}

/// Whether only whitespace stands between position `i` and the start of its line. Asked lazily —
/// only of a `/` in Oracle or at a MySQL statement's start — because walking back to the newline
/// for every character would make a one-line dump quadratic.
fn at_line_start(chars: &[char], i: usize) -> bool {
    chars[..i].iter().rev().take_while(|ch| **ch != '\n').all(|ch| ch.is_whitespace())
}

/// Whether an Oracle statement starting here is a PL/SQL unit: an anonymous block, or a `CREATE`
/// of something with a PL/SQL body. Those carry their own semicolons and end at a line holding
/// only `/`, the convention SQL*Plus set and every Oracle tool since has kept.
fn opens_plsql_block(rest: &[char]) -> bool {
    let head: String = rest.iter().take(160).collect::<String>().to_ascii_uppercase();
    let words: Vec<&str> = head
        .split(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '_'))
        .filter(|word| !word.is_empty())
        .take(6)
        .collect();
    match words.first().copied() {
        Some("BEGIN") | Some("DECLARE") => true,
        Some("CREATE") => {
            let mut rest = &words[1..];
            if rest.len() >= 2 && rest[0] == "OR" && rest[1] == "REPLACE" {
                rest = &rest[2..];
            }
            if rest.first().is_some_and(|word| *word == "EDITIONABLE" || *word == "NONEDITIONABLE") {
                rest = &rest[1..];
            }
            matches!(rest.first().copied(), Some("PROCEDURE" | "FUNCTION" | "PACKAGE" | "TRIGGER" | "TYPE" | "LIBRARY"))
        }
        _ => false,
    }
}

/// Rewrites a driver failure into the sentence the API client's transports already use for the
/// same conditions, so an unreachable host reads the same whether it was an HTTP request or a
/// database connection.
pub fn describe_db_error(config: &DbConnectionConfig, context: &str, raw: &str) -> String {
    describe_db_error_at(&config.host, config.effective_port(), context, raw)
}

/// The same, for the drivers that can dial somewhere other than `config.host`.
///
/// A connection URL overrides the fields, so on the URL tab `config.host` is whatever the fields
/// happen to still hold — often the `localhost` they were born with. Naming that host in the error
/// is worse than saying nothing: it sends the user to correct a field that had no part in the
/// failure, and hides the one thing that would explain it, which is where the driver really went.
pub fn describe_db_error_at(host: &str, port: u16, context: &str, raw: &str) -> String {
    if let Some(explained) = explain_tls(host, raw) {
        return format!("{context} — {explained}");
    }
    match crate::api::explain_cause(host, Some(port), raw) {
        Some(explained) => format!("{context} — {explained}"),
        None => format!("{context}: {raw}"),
    }
}

/// TLS, phrased for a connection rather than for a request.
///
/// The shared `explain_cause` ends its TLS branch by offering the API client's "verify SSL" switch,
/// which lives in a request's Settings tab and has no counterpart here — a connection's TLS is a
/// mode on the SSH/SSL tab. Worse, for the commonest case the advice is also wrong in substance:
/// `UnknownIssuer` against a hosted Postgres usually means the provider signs with its own private
/// root (Supabase, Aiven and Yugabyte all do), and the fix is to trust that root, not to stop
/// checking. Turning verification off is offered second and named for what it costs.
fn explain_tls(host: &str, raw: &str) -> Option<String> {
    let lower = raw.to_ascii_lowercase();
    if !["certificate", "tls", "ssl", "handshake"].iter().any(|n| lower.contains(n)) {
        return None;
    }
    let host = if host.is_empty() { "that host" } else { host };
    if lower.contains("unknownissuer") {
        return Some(format!(
            "\"{host}\" presented a certificate signed by a private authority, so it can't be \
             checked against the system's roots. On the SSH/SSL tab, point CA certificate at that \
             provider's root — Supabase publishes one under the project's Database settings — or \
             set SSL to Require, which still encrypts the connection but stops verifying who is on \
             the other end of it."
        ));
    }
    Some(format!(
        "the TLS connection to \"{host}\" was rejected: {raw}. How much of the certificate is \
         checked is the SSH/SSL tab's SSL setting."
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explain_analyze_is_only_offered_for_reads() {
        let pg = SqlDialect::Postgres;
        assert!(analyze_guard("SELECT * FROM orders WHERE id = 1", pg).is_ok());
        assert!(analyze_guard("WITH t AS (SELECT 1) SELECT * FROM t", pg).is_ok());
        let refused = analyze_guard("DELETE FROM orders", pg).unwrap_err();
        assert!(refused.contains("only offered for reads"), "{refused}");
        assert!(analyze_guard("SELECT 1; DROP TABLE orders", pg).is_err());
        assert!(analyze_guard("UPDATE orders SET total = 0", SqlDialect::MySql { backslash_escapes: true }).is_err());
    }

    const fn secs(n: u64) -> std::time::Duration {
        std::time::Duration::from_secs(n)
    }
    const OFF: std::time::Duration = std::time::Duration::ZERO;

    /// The regression this exists for. Keep-alive used to re-stamp the same clock the auto-disconnect
    /// measured, so a session with the shorter keep-alive was pinged back below the deadline every
    /// time and never reached it: "hand this connection back after five minutes" quietly meant never.
    #[test]
    fn a_keep_alive_does_not_stop_the_auto_disconnect_from_arriving() {
        let keep_alive = secs(30);
        let auto_disconnect = secs(300);

        // Half a minute in: quiet enough to ping, nowhere near the deadline.
        assert_eq!(
            sweep_action(30_000, 30_000, keep_alive, auto_disconnect),
            SweepAction::Ping,
        );
        // Pinging sets `quiet` back to zero and leaves `idle` alone, so `idle` keeps climbing…
        assert_eq!(
            sweep_action(60_000, 0, keep_alive, auto_disconnect),
            SweepAction::Leave,
        );
        // …until it arrives, ping or no ping.
        assert_eq!(
            sweep_action(300_000, 0, keep_alive, auto_disconnect),
            SweepAction::Expire,
        );
        assert_eq!(
            sweep_action(300_000, 300_000, keep_alive, auto_disconnect),
            SweepAction::Expire,
        );
    }

    /// Both clocks have to be past the period. `idle` says the session is worth pinging at all;
    /// `quiet` is what keeps it to one ping per period instead of one per five-second sweep.
    #[test]
    fn a_ping_waits_for_its_own_period_and_not_just_for_the_sweep() {
        assert_eq!(sweep_action(60_000, 1_000, secs(30), OFF), SweepAction::Leave);
        assert_eq!(sweep_action(60_000, 30_000, secs(30), OFF), SweepAction::Ping);
        // Freshly used: not idle enough to be worth a ping, however long ago the last one was.
        assert_eq!(sweep_action(1_000, 600_000, secs(30), OFF), SweepAction::Leave);
    }

    /// Zero is off — the default for both, and the reason a stock install never expires anything.
    #[test]
    fn zero_is_off_for_either_timer() {
        assert_eq!(sweep_action(u64::MAX, u64::MAX, OFF, OFF), SweepAction::Leave);
        assert_eq!(sweep_action(u64::MAX, u64::MAX, secs(30), OFF), SweepAction::Ping);
        assert_eq!(sweep_action(u64::MAX, u64::MAX, OFF, secs(300)), SweepAction::Expire);
    }

    /// A private root is the normal shape of a hosted Postgres, so the advice has to lead with
    /// trusting it — and has to name a tab this dialog actually has.
    #[test]
    fn a_private_certificate_authority_is_explained_for_this_dialog() {
        let described = describe_db_error_at(
            "db.example.com",
            5432,
            "Connecting to db.example.com:5432",
            "error performing TLS handshake: invalid peer certificate: UnknownIssuer",
        );
        assert!(described.contains("SSH/SSL"), "{described}");
        assert!(!described.contains("Settings tab"), "{described}");
        // The CA comes first; switching verification off is the fallback.
        let ca = described.find("CA certificate").expect("the CA route is offered");
        let require = described.find("Require").expect("Require is offered too");
        assert!(ca < require, "{described}");
    }

    /// Everything that isn't TLS still reads the way the API client's transports phrase it.
    #[test]
    fn a_refused_connection_is_left_to_the_shared_wording() {
        let described = describe_db_error_at(
            "db.example.com",
            5432,
            "Connecting to db.example.com:5432",
            "Connection refused (os error 61)",
        );
        assert!(described.contains("nothing is accepting connections"), "{described}");
    }

    #[test]
    fn statements_split_on_semicolons_outside_literals() {
        let sql = "SELECT ';' AS a; -- not a split;\nUPDATE t SET s = 'a;b' WHERE id = 1;";
        let parts = split_statements(sql, Some(SqlDialect::Postgres));
        assert_eq!(parts.len(), 2, "{parts:?}");
        assert!(parts[0].contains("';'"));
        assert!(parts[1].contains("'a;b'"));
    }

    /// A function body is one statement however many semicolons it contains — splitting it would
    /// send Postgres four fragments none of which parse.
    #[test]
    fn dollar_quoted_bodies_stay_whole() {
        let sql = "CREATE FUNCTION f() RETURNS int AS $$ BEGIN x; y; RETURN 1; END $$ LANGUAGE plpgsql;";
        assert_eq!(split_statements(sql, Some(SqlDialect::Postgres)).len(), 1);
    }

    const MYSQL: Option<SqlDialect> = Some(SqlDialect::MySql { backslash_escapes: true });

    /// `\'` does not end a MySQL string, and `#` starts a comment — both would otherwise move the
    /// split into the middle of a statement.
    #[test]
    fn mysql_escapes_and_hash_comments_do_not_split() {
        let parts = split_statements("SELECT 'it\\'s; fine'; # a; comment\nSELECT 2;", MYSQL);
        assert_eq!(parts, vec!["SELECT 'it\\'s; fine'", "# a; comment\nSELECT 2"]);
    }

    /// A procedure body keeps its semicolons behind a `DELIMITER`, and the directive itself — the
    /// client's, not the server's — is never sent.
    #[test]
    fn mysql_delimiter_changes_the_terminator() {
        let sql = "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//\nDELIMITER ;\nSELECT 3;";
        let parts = split_statements(sql, MYSQL);
        assert_eq!(parts, vec!["CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END", "SELECT 3"]);
    }

    /// A PL/SQL unit runs to its `/` with every semicolon inside it; a plain statement ends at its
    /// `;`, which is dropped — Oracle rejects one on a statement sent alone.
    #[test]
    fn oracle_blocks_end_at_a_slash_and_statements_at_a_semicolon() {
        let sql = "CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;\n/\nSELECT 1 FROM DUAL;\nBEGIN\n  x := 1;\nEND;\n/\n";
        let parts = split_statements(sql, Some(SqlDialect::Oracle));
        assert_eq!(parts, vec!["CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;", "SELECT 1 FROM DUAL", "BEGIN\n  x := 1;\nEND;"]);
        let quoted = split_statements("SELECT q'[it's; ok]' FROM DUAL; SELECT 2 FROM DUAL", Some(SqlDialect::Oracle));
        assert_eq!(quoted.len(), 2, "{quoted:?}");
        // A `/` that is division, not a line of its own, is just a character.
        assert_eq!(split_statements("SELECT 4 / 2 FROM DUAL", Some(SqlDialect::Oracle)).len(), 1);
    }

    #[test]
    fn bracketed_identifiers_are_a_literal_in_tsql() {
        let parts = split_statements("SELECT * FROM [a;b]; SELECT 1", Some(SqlDialect::TSql));
        assert_eq!(parts.len(), 2, "{parts:?}");
        assert!(parts[0].contains("[a;b]"));
    }

    fn db_node(name: &str) -> DbNode {
        DbNode {
            id: format!("db:{name}"),
            kind: DbNodeKind::Database,
            name: name.to_string(),
            detail: String::new(),
            database: Some(name.to_string()),
            schema: None,
            table: None,
            has_children: true,
            column: None,
        }
    }

    #[test]
    fn the_root_narrows_to_the_connected_database() {
        let roots = || vec![db_node("SAP"), db_node("USER"), db_node("%SYS")];

        let scoped = scope_to_current_database(roots(), "SAP");
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].name, "SAP");

        // IRIS answers `%SYS.Namespace_List()` in upper case however the connection spelled it.
        assert_eq!(scope_to_current_database(roots(), "sap").len(), 1);

        // Nothing to narrow to: a whole tree beats an empty one.
        assert_eq!(scope_to_current_database(roots(), "").len(), 3);
        assert_eq!(scope_to_current_database(roots(), "nowhere").len(), 3);
    }

    fn config_for_tests() -> DbConnectionConfig {
        DbConnectionConfig {
            id: "c".into(),
            kind: DbKind::Postgres,
            host: "localhost".into(),
            port: 0,
            database: "app".into(),
            user: "postgres".into(),
            password: String::new(),
            auth_method: DbAuthMethod::Password,
            tenant_id: String::new(),
            url: String::new(),
            ssl: DbSslMode::Disable,
            options: Vec::new(),
            read_only: false,
            environment: String::new(),
            connect_timeout_ms: 0,
            show_all_databases: false,
            visible_schemas: Vec::new(),
            schemas_filtered: false,
            schema_filter: String::new(),
            schema_filter_enabled: true,
            object_filter: String::new(),
            object_filter_enabled: true,
            schema_object_filters: Vec::new(),
            keep_alive_secs: 0,
            auto_disconnect_secs: 0,
            startup_script: String::new(),
            ssl_ca_file: String::new(),
            ssl_cert_file: String::new(),
            ssl_key_file: String::new(),
            ssh_enabled: false,
            ssh_host: String::new(),
            ssh_port: 0,
            ssh_user: String::new(),
            ssh_key_file: String::new(),
            driver_id: String::new(),
            url_template: String::new(),
            url_values: Vec::new(),
        }
    }

    fn schema_node(name: &str) -> DbNode {
        DbNode {
            id: format!("schema:{name}"),
            kind: DbNodeKind::Schema,
            name: name.to_string(),
            detail: String::new(),
            database: Some("app".into()),
            schema: Some(name.to_string()),
            table: None,
            has_children: true,
            column: None,
        }
    }

    fn table_node(name: &str) -> DbNode {
        DbNode { kind: DbNodeKind::Table, ..schema_node(name) }
    }

    #[test]
    fn the_tree_lists_only_the_schemas_that_were_asked_for() {
        let db = DbNodeRef {
            kind: DbNodeKind::Database,
            database: Some("app".into()),
            schema: None,
            name: None,
        };
        let schemas = || vec![schema_node("public"), schema_node("audit"), schema_node("SAP")];
        let mut config = config_for_tests();

        // Nobody set a filter, so nothing is one.
        assert_eq!(filter_children(&config, &db, schemas()).len(), 3);

        config.schemas_filtered = true;
        config.visible_schemas = vec!["public".into(), "sap".into()];
        let kept = filter_children(&config, &db, schemas());
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert!(kept.iter().any(|node| node.name == "SAP"), "case must not decide this");

        // A name this database doesn't have empties the level rather than being ignored: the user
        // typed it, and silently showing everything would hide the typo.
        config.visible_schemas = vec!["nowhere".into()];
        assert!(filter_children(&config, &db, schemas()).is_empty());

        // Filtering to nothing shows nothing. The whole reason `schemas_filtered` exists: an empty
        // list used to mean "all", so unticking the last schema silently undid the filter.
        config.visible_schemas = Vec::new();
        assert!(filter_children(&config, &db, schemas()).is_empty());

        // And a list left behind by a filter that was turned off is not a filter.
        config.schemas_filtered = false;
        config.visible_schemas = vec!["public".into()];
        assert_eq!(filter_children(&config, &db, schemas()).len(), 3);
    }

    #[test]
    fn the_name_filter_applies_to_relations_and_not_to_schemas() {
        let folder = DbNodeRef {
            kind: DbNodeKind::TableFolder,
            database: Some("app".into()),
            schema: Some("public".into()),
            name: None,
        };
        let db = DbNodeRef { kind: DbNodeKind::Database, ..folder.clone() };
        let mut config = config_for_tests();
        config.object_filter = "invoice".into();

        let tables = vec![table_node("invoice_line"), table_node("Invoices"), table_node("orders")];
        let kept = filter_children(&config, &folder, tables);
        assert_eq!(kept.len(), 2, "{kept:?}");

        // A schema is not an object: narrowing table names must not also hide the schema they live
        // in, or the filter would take its own results off screen.
        let schemas = vec![schema_node("public"), schema_node("audit")];
        assert_eq!(filter_children(&config, &db, schemas).len(), 2);
    }

    /// The grammar of the name filter, term by term. A plain word still means "contains", which is
    /// what every filter saved before patterns existed means — breaking that would silently empty
    /// the tree of everyone who had one.
    #[test]
    fn the_name_filter_understands_patterns() {
        let keep = |filter: &str, name: &str| object_filter_matches(filter, name);

        // Bare text: unchanged, a substring anywhere in the name.
        assert!(keep("invoice", "invoice_line"));
        assert!(keep("invoice", "old_invoices"));
        assert!(!keep("invoice", "orders"));

        // A star anchors what is around it.
        assert!(keep("app*", "app_users"));
        assert!(keep("app*", "AppUsers"), "case must not decide this");
        assert!(!keep("app*", "my_app_users"));
        assert!(keep("*_log", "audit_log"));
        assert!(!keep("*_log", "log_audit"));
        assert!(keep("*tmp*", "a_tmp_b"));

        // `?` is exactly one character, and a pattern with no star is still anchored.
        assert!(keep("t?ble", "table"));
        assert!(!keep("t?ble", "the_table"));

        // Several terms are alternatives.
        assert!(keep("app_*, cfg_*", "cfg_values"));
        assert!(!keep("app_*, cfg_*", "sys_values"));
        // A term left blank by a trailing comma is ignored rather than matching nothing.
        assert!(keep("app_*,", "app_users"));

        // Exclusions win, and on their own mean "everything but".
        assert!(!keep("!tmp_*", "tmp_import"));
        assert!(keep("!tmp_*", "invoice"));
        assert!(keep("app_*, !app_old_*", "app_users"));
        assert!(!keep("app_*, !app_old_*", "app_old_users"));

        // A star that has to give ground: the backtrack the two-pointer walk exists for.
        assert!(keep("*a*b", "aaab"));
        assert!(!keep("*a*b", "aaa"));
    }

    /// A filter written on one schema stops at that schema, and replaces the connection-wide one
    /// inside it rather than being ANDed with it.
    #[test]
    fn a_schema_can_override_the_connection_filter() {
        let folder = |schema: &str| DbNodeRef {
            kind: DbNodeKind::TableFolder,
            database: Some("app".into()),
            schema: Some(schema.into()),
            name: None,
        };
        let mut config = config_for_tests();
        config.object_filter = "invoice".into();
        config.schema_object_filters = vec![DbSchemaObjectFilter {
            schema: "Audit".into(),
            folder: None,
            pattern: "app_*".into(),
            enabled: true,
        }];

        let tables = || vec![table_node("invoice_line"), table_node("app_users"), table_node("orders")];
        // The schema with its own pattern takes it — including a schema name that differs in case.
        let kept = filter_children(&config, &folder("audit"), tables());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].name, "app_users");
        // Every other schema keeps the connection's.
        let kept = filter_children(&config, &folder("public"), tables());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].name, "invoice_line");

        // An override cleared to empty is an override that no longer exists: the schema falls back
        // to the connection's filter instead of showing everything.
        config.schema_object_filters = Vec::new();
        assert_eq!(filter_children(&config, &folder("audit"), tables()).len(), 1);
    }

    /// Switching a filter off has to show everything again — and, on a schema override, without
    /// quietly handing that schema the connection-wide pattern instead.
    #[test]
    fn a_disabled_filter_filters_nothing() {
        let folder = |schema: &str| DbNodeRef {
            kind: DbNodeKind::TableFolder,
            database: Some("app".into()),
            schema: Some(schema.into()),
            name: None,
        };
        let tables = || vec![table_node("invoice_line"), table_node("app_users"), table_node("orders")];

        let mut config = config_for_tests();
        config.object_filter = "invoice".into();
        assert_eq!(filter_children(&config, &folder("public"), tables()).len(), 1);

        config.object_filter_enabled = false;
        assert_eq!(filter_children(&config, &folder("public"), tables()).len(), 3);

        // The terms are still there to switch back on — off is not clear.
        assert_eq!(config.object_filter, "invoice");
        config.object_filter_enabled = true;

        config.schema_object_filters = vec![DbSchemaObjectFilter {
            schema: "audit".into(),
            folder: None,
            pattern: "app_*".into(),
            enabled: false,
        }];
        let kept = filter_children(&config, &folder("audit"), tables());
        assert_eq!(kept.len(), 3, "a disabled override shows the schema whole: {kept:?}");
    }

    /// The tables of a schema and its views are two different questions, and a filter written on one
    /// must not answer the other.
    #[test]
    fn a_folder_can_have_a_filter_of_its_own() {
        let folder = |kind: DbNodeKind| DbNodeRef {
            kind,
            database: Some("app".into()),
            schema: Some("public".into()),
            name: None,
        };
        let objects = || vec![table_node("app_users"), table_node("tmp_scratch"), table_node("orders")];

        let mut config = config_for_tests();
        config.schema_object_filters = vec![DbSchemaObjectFilter {
            schema: "public".into(),
            folder: Some(DbNodeKind::TableFolder),
            pattern: "app_*".into(),
            enabled: true,
        }];

        // The folder that was filtered.
        let kept = filter_children(&config, &folder(DbNodeKind::TableFolder), objects());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].name, "app_users");
        // Its neighbours are untouched — no pattern of theirs was written.
        assert_eq!(filter_children(&config, &folder(DbNodeKind::ViewFolder), objects()).len(), 3);
        assert_eq!(filter_children(&config, &folder(DbNodeKind::RoutineFolder), objects()).len(), 3);

        // A schema-wide entry covers the folders that have none of their own, and the folder's own
        // entry still wins where there is one.
        config.schema_object_filters.push(DbSchemaObjectFilter {
            schema: "public".into(),
            folder: None,
            pattern: "orders".into(),
            enabled: true,
        });
        let kept = filter_children(&config, &folder(DbNodeKind::ViewFolder), objects());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].name, "orders");
        let kept = filter_children(&config, &folder(DbNodeKind::TableFolder), objects());
        assert_eq!(kept[0].name, "app_users", "the folder's own entry still wins: {kept:?}");

        // Off on the folder means that folder is unfiltered — it does not inherit the schema's.
        config.schema_object_filters[0].enabled = false;
        assert_eq!(filter_children(&config, &folder(DbNodeKind::TableFolder), objects()).len(), 3);
    }

    /// The schema pattern narrows the schema list, and stacks with the tick-list rather than
    /// replacing it.
    #[test]
    fn schemas_pass_both_the_list_and_the_pattern() {
        let database = DbNodeRef {
            kind: DbNodeKind::Database,
            database: Some("app".into()),
            schema: None,
            name: None,
        };
        let schemas = || {
            vec![
                db_node("public"),
                db_node("audit"),
                db_node("pg_catalog"),
                db_node("information_schema"),
            ]
        };

        let mut config = config_for_tests();
        config.schema_filter = "!pg_*, !information_schema".into();
        let kept = filter_children(&config, &database, schemas());
        assert_eq!(kept.len(), 2, "{kept:?}");
        assert_eq!(kept[0].name, "public");

        // Both in force: the tick-list allows two, the pattern rejects one of them.
        config.schemas_filtered = true;
        config.visible_schemas = vec!["public".into(), "pg_catalog".into()];
        let kept = filter_children(&config, &database, schemas());
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert_eq!(kept[0].name, "public");

        // Off leaves the tick-list alone rather than taking the whole filter with it.
        config.schema_filter_enabled = false;
        assert_eq!(filter_children(&config, &database, schemas()).len(), 2);
    }

    /// Two databases differing only in case are two databases — the exact one wins rather than both
    /// surviving on the loose comparison.
    #[test]
    fn narrowing_prefers_an_exact_name() {
        let scoped = scope_to_current_database(vec![db_node("Sap"), db_node("sap")], "sap");
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].name, "sap");
    }

    /// The read-only guard has to let a `WITH … SELECT` through: refusing it would make the flag
    /// unusable on any real analytical query.
    #[test]
    fn read_only_allows_reads_and_refuses_writes() {
        let config = DbConnectionConfig {
            id: "c".into(),
            kind: DbKind::Postgres,
            host: "localhost".into(),
            port: 0,
            database: "app".into(),
            user: "postgres".into(),
            password: String::new(),
            auth_method: DbAuthMethod::Password,
            tenant_id: String::new(),
            url: String::new(),
            ssl: DbSslMode::Disable,
            options: Vec::new(),
            read_only: true,
            environment: String::new(),
            connect_timeout_ms: 0,
            show_all_databases: false,
            visible_schemas: Vec::new(),
            schemas_filtered: false,
            schema_filter: String::new(),
            schema_filter_enabled: true,
            object_filter: String::new(),
            object_filter_enabled: true,
            schema_object_filters: Vec::new(),
            keep_alive_secs: 0,
            auto_disconnect_secs: 0,
            startup_script: String::new(),
            ssl_ca_file: String::new(),
            ssl_cert_file: String::new(),
            ssl_key_file: String::new(),
            ssh_enabled: false,
            ssh_host: String::new(),
            ssh_port: 0,
            ssh_user: String::new(),
            ssh_key_file: String::new(),
            driver_id: String::new(),
            url_template: String::new(),
            url_values: Vec::new(),
        };
        let guard = |sql: &str| read_only_guard(sql, config.read_only, SqlDialect::Postgres);
        assert!(guard("WITH x AS (SELECT 1) SELECT * FROM x").is_ok());
        assert!(guard("  select 1").is_ok());
        let refused = guard("DELETE FROM users").unwrap_err();
        assert!(refused.contains("read-only"), "{refused}");
        assert!(guard("DROP TABLE users").is_err());
        // Off means off: the guard has nothing to say about a writable connection.
        assert!(read_only_guard("DELETE FROM users", false, SqlDialect::Postgres).is_ok());
    }

    fn ran(statement: &str) -> DbStatementResult {
        DbStatementResult::empty(statement)
    }

    fn failed(statement: &str, error: &str) -> DbStatementResult {
        DbStatementResult::failed(statement, error)
    }

    /// The console's transaction indicator follows what ran: opened by `BEGIN`, closed by
    /// `COMMIT`/`ROLLBACK`, untouched by a savepoint rollback.
    #[test]
    fn a_console_transaction_opens_and_closes_with_its_statements() {
        use DbTransactionState::{Aborted, None as Idle, Open};
        let pg = |state, results: &[DbStatementResult]| next_transaction_state(DbKind::Postgres, state, results);
        assert_eq!(pg(Idle, &[ran("BEGIN"), ran("UPDATE t SET a = 1")]), Open);
        assert_eq!(pg(Open, &[ran("SELECT 1")]), Open);
        assert_eq!(pg(Open, &[ran("ROLLBACK TO SAVEPOINT s")]), Open);
        assert_eq!(pg(Open, &[ran("commit")]), Idle);
        assert_eq!(pg(Open, &[ran("END")]), Idle);
        assert_eq!(pg(Idle, &[ran("-- start\nSTART TRANSACTION ISOLATION LEVEL SERIALIZABLE")]), Open);
        assert_eq!(pg(Idle, &[ran("BEGIN"), ran("INSERT INTO t VALUES (1)"), ran("COMMIT")]), Idle);
        // A failed COMMIT did not commit.
        assert_eq!(pg(Open, &[failed("COMMIT", "could not serialize access")]), Aborted);
    }

    /// Postgres aborts a transaction on any failure inside it, and refuses everything but ROLLBACK
    /// until it ends — the state that used to block every tab with no way out.
    #[test]
    fn a_postgres_failure_inside_a_transaction_aborts_it() {
        use DbTransactionState::{Aborted, None as Idle, Open};
        let pg = |state, results: &[DbStatementResult]| next_transaction_state(DbKind::Postgres, state, results);
        assert_eq!(pg(Open, &[failed("SELECT * FROM nope", "relation \"nope\" does not exist")]), Aborted);
        assert_eq!(
            pg(Idle, &[failed("SELECT 1", "current transaction is aborted, commands ignored until end of transaction block")]),
            Aborted
        );
        // Outside a transaction a failure is just a failure.
        assert_eq!(pg(Idle, &[failed("SELECT * FROM nope", "relation does not exist")]), Idle);
        assert_eq!(pg(Aborted, &[ran("ROLLBACK")]), Idle);
    }

    /// Each engine's own spelling: T-SQL's `BEGIN` is a block unless it says `TRAN`, Oracle's opens
    /// PL/SQL, and MySQL commits on DDL.
    #[test]
    fn each_engine_opens_and_ends_transactions_its_own_way() {
        use DbTransactionState::{None as Idle, Open};
        assert_eq!(next_transaction_state(DbKind::Sqlserver, Idle, &[ran("BEGIN TRAN")]), Open);
        assert_eq!(next_transaction_state(DbKind::Sqlserver, Idle, &[ran("BEGIN SELECT 1 END")]), Idle);
        assert_eq!(next_transaction_state(DbKind::Oracle, Idle, &[ran("BEGIN NULL; END;")]), Idle);
        assert_eq!(next_transaction_state(DbKind::Mysql, Open, &[ran("CREATE TABLE t (id int)")]), Idle);
        assert_eq!(next_transaction_state(DbKind::Postgres, Open, &[ran("CREATE TABLE t (id int)")]), Open);
        // No SQL, no transactions to track.
        assert_eq!(next_transaction_state(DbKind::Mongodb, Open, &[ran("db.t.find({})")]), Idle);
    }

    /// A console's key can't collide with a database that happens to be called "console".
    #[test]
    fn a_console_session_has_a_key_of_its_own() {
        let work = DbRegistry::session_key_in("c1", Some("console"), DbLane::Work);
        let console = DbRegistry::session_key_in("c1", None, DbLane::Console);
        assert_ne!(work, console);
        assert_eq!(DbRegistry::session_key_in("c1", Some("app"), DbLane::Work), "c1#app");
        assert_eq!(DbLane::Console.for_kind(DbKind::Mongodb), DbLane::Work);
        assert_eq!(DbLane::Console.for_kind(DbKind::Postgres), DbLane::Console);
    }

    /// A model's reads never land on the explorer's session — it may be writable — not even on the
    /// engines whose console does share it.
    #[test]
    fn an_ai_session_is_never_the_explorers() {
        for kind in [DbKind::Mongodb, DbKind::Redis, DbKind::Postgres, DbKind::Sqlserver] {
            assert_eq!(DbLane::Ai.for_kind(kind), DbLane::Ai);
        }
        let work = DbRegistry::session_key_in("c1", Some("app"), DbLane::Work);
        let console = DbRegistry::session_key_in("c1", Some("app"), DbLane::Console);
        let ai = DbRegistry::session_key_in("c1", Some("app"), DbLane::Ai);
        assert_ne!(ai, work);
        assert_ne!(ai, console);
        assert_eq!(DbRegistry::session_key_in("c1", None, DbLane::Ai), "ai|c1");
    }

    /// An AI session is let go after a while even when the connection never disconnects on its own;
    /// a connection that does keeps its own deadline, and the other lanes are untouched.
    #[test]
    fn an_idle_ai_session_is_closed_without_a_setting() {
        assert_eq!(lane_idle(DbLane::Ai, 0), AI_IDLE);
        assert_eq!(lane_idle(DbLane::Ai, 60), std::time::Duration::from_secs(60));
        assert_eq!(lane_idle(DbLane::Work, 0), std::time::Duration::ZERO);
        assert_eq!(lane_idle(DbLane::Console, 0), std::time::Duration::ZERO);
    }

    /// A Redis connection's own database is one session whether it is asked for by name or not;
    /// another database, or another engine, keeps its own.
    #[test]
    fn the_default_redis_database_is_one_session() {
        let mut redis = tests_support::config(DbKind::Redis);
        redis.database = String::new();
        assert_eq!(keyed_database(&redis, Some("0")), None);
        assert_eq!(keyed_database(&redis, None), None);
        assert_eq!(keyed_database(&redis, Some("")), None);
        assert_eq!(keyed_database(&redis, Some("3")), Some("3"));
        redis.database = "2".into();
        assert_eq!(keyed_database(&redis, Some("2")), None);
        assert_eq!(keyed_database(&redis, Some("0")), Some("0"));
        let mut postgres = tests_support::config(DbKind::Postgres);
        postgres.database = "app".into();
        assert_eq!(keyed_database(&postgres, Some("app")), Some("app"));
    }

    /// Callers of one session wait at the same gate, callers of another at their own, and a gate
    /// goes once nobody is waiting at it.
    #[test]
    fn concurrent_opens_of_one_session_share_a_gate() {
        let registry = DbRegistry::default();
        let first = registry.gate("c1#app");
        let second = registry.gate("c1#app");
        assert!(Arc::ptr_eq(&first, &second));
        assert!(!Arc::ptr_eq(&first, &registry.gate("c1#other")));
        registry.release_gate("c1#app", &first);
        assert!(registry.opening.lock().unwrap().contains_key("c1#app"), "someone still waits");
        drop(second);
        registry.release_gate("c1#app", &first);
        assert!(!registry.opening.lock().unwrap().contains_key("c1#app"));
    }

    /// The second caller behind the gate does not dial: it finds what the first one filed.
    #[tokio::test]
    async fn a_caller_behind_the_gate_waits_for_the_one_in_front() {
        let registry = Arc::new(DbRegistry::default());
        let gate = registry.gate("c1");
        let turn = gate.lock().await;
        let waiting = {
            let gate = registry.gate("c1");
            tokio::spawn(async move {
                let _turn = gate.lock().await;
            })
        };
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        assert!(!waiting.is_finished(), "held while the first caller connects");
        drop(turn);
        waiting.await.unwrap();
    }

    /// Five callers of one session queued behind a connect that fails: the server sees one login,
    /// and all five get its error. Once they have gone, the next caller tries again.
    #[tokio::test]
    async fn a_failed_open_is_the_answer_for_everyone_queued_behind_it() {
        let registry = Arc::new(DbRegistry::default());
        let attempts = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let front = registry.gate("c1#app");
        let held = front.lock().await;
        let callers: Vec<_> = (0..5)
            .map(|_| {
                let (registry, attempts) = (registry.clone(), attempts.clone());
                tokio::spawn(async move {
                    let gate = registry.gate("c1#app");
                    let opened = one_open_at_a_time(&gate, || None::<u8>, || async {
                        attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                        Err("password authentication failed".to_string())
                    })
                    .await;
                    registry.release_gate("c1#app", &gate);
                    opened
                })
            })
            .collect();
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        drop(held);
        registry.release_gate("c1#app", &front);
        drop(front);
        for caller in callers {
            assert_eq!(caller.await.unwrap(), Err("password authentication failed".to_string()));
        }
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 1, "one login for the five");
        assert!(!registry.opening.lock().unwrap().contains_key("c1#app"), "the gate went with the last of them");

        let later = registry.gate("c1#app");
        let retried = one_open_at_a_time(&later, || None::<u8>, || async {
            attempts.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(7)
        })
        .await;
        assert_eq!(retried, Ok(7), "a caller after the failure was delivered dials again");
        assert_eq!(attempts.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    /// Behind a connect that worked, the callers take the session it filed instead of dialling.
    #[tokio::test]
    async fn a_session_opened_in_front_is_found_not_opened_again() {
        let gate: OpenGate = Default::default();
        let opened = one_open_at_a_time(&gate, || None::<u8>, || async { Ok(1) }).await;
        assert_eq!(opened, Ok(1));
        let found = one_open_at_a_time(&gate, || Some(2u8), || async { panic!("no second open") }).await;
        assert_eq!(found, Ok(2));
    }

    /// The frontend names lanes; the AI's is not one it can ask for.
    #[test]
    fn the_ai_lane_cannot_be_asked_for_from_outside() {
        assert!(serde_json::from_str::<DbLane>("\"ai\"").is_err());
        assert_eq!(serde_json::from_str::<DbLane>("\"console\"").unwrap(), DbLane::Console);
    }

    const PG: SqlDialect = SqlDialect::Postgres;
    const TSQL: SqlDialect = SqlDialect::TSql;
    const MY: SqlDialect = SqlDialect::MySql { backslash_escapes: true };

    fn allowed(sql: &str, dialect: SqlDialect) {
        if let Err(refused) = read_only_guard(sql, true, dialect) {
            panic!("{sql:?} should be allowed on {dialect:?}: {refused}");
        }
    }

    /// Returns the refused word, as the message names it.
    fn refused(sql: &str, dialect: SqlDialect) -> String {
        let message = read_only_guard(sql, true, dialect)
            .expect_err(&format!("{sql:?} should be refused on {dialect:?}"));
        message.split('`').nth(1).unwrap_or_default().to_string()
    }

    /// The false positives that would make the flag unusable: a column, a string, a comment or a
    /// function name that merely *spells* a write verb.
    #[test]
    fn read_only_lets_reads_through_whatever_they_mention() {
        for sql in [
            "SELECT updated_at, deleted_at, created_by FROM audit WHERE drop_count > 0",
            "SELECT 'delete from users' AS reminder",
            "SELECT \"delete\", \"update\" FROM t",
            "SELECT * FROM t -- delete these later",
            "SELECT /* DROP TABLE t */ 1",
            "SELECT replace(name, 'a', 'b') FROM t",
            "SELECT u.update, u.delete FROM t u",
            "SELECT $$ delete from t $$",
            "SELECT E'it\\'s; delete' AS s",
            "WITH RECURSIVE r AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT * FROM r",
            "(SELECT 1) UNION (SELECT 2)",
            "EXPLAIN DELETE FROM users",
            "EXPLAIN ANALYZE SELECT * FROM users",
            "SHOW search_path",
            "SET search_path TO app, public",
            "SET statement_timeout = '5s'",
            "BEGIN",
            "START TRANSACTION ISOLATION LEVEL REPEATABLE READ",
            "COMMIT",
            "ROLLBACK",
            "VALUES (1), (2)",
            "TABLE users",
            "",
            "-- only a comment",
        ] {
            allowed(sql, PG);
        }
        for sql in [
            "SELECT [update], [drop] FROM t",
            "DECLARE @n int = (SELECT COUNT(*) FROM t); SELECT @n",
            "SET NOCOUNT ON",
            "BEGIN TRAN; SELECT 1; COMMIT TRAN",
            "SELECT * FROM #scratch",
            "SELECT name FROM sys.tables FOR XML PATH",
            "USE app",
        ] {
            allowed(sql, TSQL);
        }
        for sql in [
            "SELECT `drop` FROM t",
            "SELECT insert('abcdef', 2, 3, 'x'), truncate(1.25, 1)",
            "SELECT x INTO @v FROM t",
            "SELECT 'it\\'s; delete'",
            "SET NAMES utf8mb4",
            "SET @x = 1",
            "SHOW TABLES",
            "DESCRIBE users",
        ] {
            allowed(sql, MY);
        }
        allowed("SELECT q'[it's; delete]' FROM DUAL", SqlDialect::Oracle);
    }

    /// Every way the old leading-keyword check was walked around, and the ordinary writes.
    #[test]
    fn read_only_refuses_writes_wherever_they_hide() {
        assert_eq!(refused("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", PG), "DELETE");
        assert_eq!(refused("EXPLAIN ANALYZE DELETE FROM t", PG), "DELETE");
        assert_eq!(refused("EXPLAIN (ANALYZE, BUFFERS) UPDATE t SET a = 1", PG), "UPDATE");
        assert_eq!(refused("CALL purge()", PG), "CALL");
        assert_eq!(refused("DO $$ BEGIN DELETE FROM t; END $$", PG), "DO");
        assert_eq!(refused("SELECT * FROM t FOR UPDATE", PG), "UPDATE");
        assert_eq!(refused("SELECT * FROM t FOR SHARE", PG), "FOR SHARE");
        assert_eq!(refused("SELECT * INTO backup FROM t", PG), "INTO");
        assert_eq!(refused("SELECT nextval('orders_id_seq')", PG), "NEXTVAL");
        assert_eq!(refused("SELECT pg_advisory_lock(1)", PG), "PG_ADVISORY_LOCK");
        for (sql, word) in [
            ("INSERT INTO t VALUES (1)", "INSERT"),
            ("UPDATE t SET a = 1", "UPDATE"),
            ("MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN DELETE", "MERGE"),
            ("CREATE TABLE t (id int)", "CREATE"),
            ("ALTER TABLE t ADD COLUMN c int", "ALTER"),
            ("DROP TABLE t", "DROP"),
            ("TRUNCATE t", "TRUNCATE"),
            ("GRANT SELECT ON t TO bob", "GRANT"),
            ("REVOKE SELECT ON t FROM bob", "REVOKE"),
            ("COPY t FROM '/tmp/rows.csv'", "COPY"),
            ("LOCK TABLE t", "LOCK"),
            ("VACUUM t", "VACUUM"),
            ("ANALYZE t", "ANALYZE"),
            ("REFRESH MATERIALIZED VIEW m", "REFRESH"),
            ("COMMENT ON TABLE t IS 'x'", "COMMENT"),
            ("DISCARD ALL", "DISCARD"),
            ("PREPARE p AS DELETE FROM t", "DELETE"),
            ("SELECT 1; DELETE FROM t", "DELETE"),
        ] {
            assert_eq!(refused(sql, PG), word, "{sql}");
        }
    }

    /// The server-side read-only mode is only as good as the statements that could lift it, so those
    /// are refused before they reach it.
    #[test]
    fn read_only_refuses_what_would_switch_the_server_guard_off() {
        assert_eq!(refused("SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE", PG), "READ WRITE");
        assert_eq!(refused("SET TRANSACTION READ WRITE", PG), "READ WRITE");
        assert_eq!(refused("BEGIN READ WRITE", PG), "READ WRITE");
        assert_eq!(refused("SET default_transaction_read_only = off", PG), "DEFAULT_TRANSACTION_READ_ONLY");
        assert_eq!(refused("RESET ALL", PG), "RESET");
        assert_eq!(refused("RESET default_transaction_read_only", PG), "RESET");
        assert_eq!(
            refused("SELECT set_config('default_transaction_read_only', 'off', false)", PG),
            "SET_CONFIG"
        );
        assert_eq!(refused("START TRANSACTION READ WRITE", MY), "READ WRITE");
        assert_eq!(refused("SET SESSION TRANSACTION READ WRITE", MY), "READ WRITE");
        assert_eq!(refused("SET @@SESSION.transaction_read_only = 0", MY), "TRANSACTION_READ_ONLY");
        assert_eq!(refused("SET GLOBAL read_only = 0", MY), "GLOBAL");
        assert_eq!(refused("SET PASSWORD = 'x'", MY), "PASSWORD");
        assert_eq!(refused("SET OPTION COMPILEMODE = NOCHECK", SqlDialect::Iris), "OPTION");
    }

    /// What only an engine with batches, procedures or its own quirks can spell.
    #[test]
    fn read_only_knows_each_dialects_own_ways_to_write() {
        // SQL Server: statements need no `;`, a bare name runs a procedure, and `EXEC` runs anything.
        assert_eq!(refused("SELECT 1\nDELETE FROM t", TSQL), "DELETE");
        assert_eq!(refused("purge_old_rows", TSQL), "PURGE_OLD_ROWS");
        assert_eq!(refused("[dbo].[purge] 1", TSQL), "procedure call");
        assert_eq!(refused("EXEC sp_who", TSQL), "EXEC");
        assert_eq!(refused("DECLARE @s nvarchar(100) = 'x'; EXECUTE (@s)", TSQL), "EXECUTE");
        assert_eq!(refused("SELECT * FROM OPENQUERY(srv, 'DELETE FROM t')", TSQL), "OPENQUERY");
        assert_eq!(refused("BULK INSERT t FROM 'rows.csv'", TSQL), "BULK");
        // MySQL: `REPLACE INTO`, files, and the comment it executes.
        assert_eq!(refused("REPLACE INTO t VALUES (1)", MY), "REPLACE");
        assert_eq!(refused("SELECT * FROM t INTO OUTFILE '/tmp/t'", MY), "INTO");
        assert_eq!(refused("/*!50000 DROP TABLE t */", MY), "DROP");
        assert_eq!(refused("SELECT * FROM t LOCK IN SHARE MODE", MY), "IN SHARE");
        assert_eq!(refused("LOAD DATA INFILE 'x' INTO TABLE t", MY), "LOAD");
        assert_eq!(refused("RENAME TABLE a TO b", MY), "RENAME");
        // Oracle: a PL/SQL block can call anything, and a sequence advances from a `SELECT`.
        assert_eq!(refused("BEGIN purge_rows; END;", SqlDialect::Oracle), "PL/SQL block");
        assert_eq!(refused("DECLARE n NUMBER; BEGIN NULL; END;", SqlDialect::Oracle), "PL/SQL block");
        assert_eq!(refused("SELECT orders_seq.NEXTVAL FROM DUAL", SqlDialect::Oracle), "NEXTVAL");
    }
}

#[cfg(test)]
mod diagram_filter_tests {
    use super::DiagramFilter;

    #[test]
    fn keeps_only_what_the_tree_shows() {
        let filter = DiagramFilter { tables: "PA_*, !PA_Old*".into(), views: String::new() };
        assert!(filter.narrows());
        assert!(filter.keeps("PA_Person", false));
        assert!(!filter.keeps("PA_OldPerson", false));
        assert!(!filter.keeps("ARC_Alias", false));
        // No pattern on the views folder: every view stays.
        assert!(filter.keeps("V_Anything", true));
        assert!(!DiagramFilter::default().narrows());
    }
}
