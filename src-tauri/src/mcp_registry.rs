//! MCP servers declared in CodeFlow — one list that every model's turns can use.
//!
//! # Beside the CLIs' own servers, not instead of them
//!
//! A server the user configured in Claude Code or Codex stays theirs and is handled by
//! `crate::chat_mcp`: the app only decides, per conversation, whether a turn may use it. The servers
//! here are the app's: declared once — for every workspace or for one — and handed to whichever CLI
//! a turn runs on, in that CLI's own terms (see [`claude_config`], [`codex_args`], [`grok_config`]).
//! A server of the same name as one the CLI already has is not handed over twice; the CLI's wins.
//!
//! # Secrets
//!
//! Every environment value and header value is treated as a secret: kept in the OS keychain, with
//! the row holding only a `cf-keychain:` marker — never in the database, never on a command line.
//! At run time each reaches the CLI as an environment variable of its process: Claude Code expands
//! `${VAR}` inside `--mcp-config`, Codex passes `env_vars` and `env_http_headers` through. That is
//! protection **at rest**: while the run lasts the process environment holds them, exactly as it
//! would for a server the user had configured in the CLI itself, and the settings copy says so.
//!
//! # Trust
//!
//! A stdio server is a program this app will start. One the user typed or imported here is trusted
//! by that act; one that arrives any other way — a backup restored onto this machine — is not, until
//! the user approves it. Trust is the SHA-256 of what would run (transport, command, arguments, URL
//! and the *names* of the environment variables and headers), kept in `mcp_trust`, a table that
//! never travels in a backup and is emptied by a restore.

use std::collections::BTreeMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::api_secrets::{is_marker, SecretStore, MARKER, REDACTED};

/// One declared server, as the settings list shows it — secrets as [`REDACTED`], never their value.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    /// The workspace it was declared in — its home, even when it is global.
    pub workspace_id: String,
    /// `global` (every workspace) | `workspace` (only its own).
    pub scope: String,
    pub name: String,
    /// `stdio` | `http` | `sse`.
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: BTreeMap<String, String>,
    pub url: String,
    pub headers: BTreeMap<String, String>,
    /// Off: declared, but offered to no turn.
    pub enabled: bool,
    /// On in every conversation unless switched off there; otherwise off unless switched on.
    pub default_on: bool,
    /// Providers it is never handed to.
    pub excluded: Vec<String>,
    pub trusted: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// A server as the settings form sends it. An env or header value equal to [`REDACTED`] means
/// "keep what is stored"; an empty one removes the entry.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerInput {
    #[serde(default)]
    pub id: Option<String>,
    pub workspace_id: String,
    #[serde(default = "global")]
    pub scope: String,
    pub name: String,
    #[serde(default = "stdio")]
    pub transport: String,
    #[serde(default)]
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub default_on: bool,
    #[serde(default)]
    pub excluded: Vec<String>,
    /// Names of `env` entries kept in the row as written instead of in the keychain: configuration
    /// the user marked as not secret (`IRIS_ENABLED=false`, a host). Shown back as they are, so an
    /// edit starts from the value instead of `•••`. Empty means every value is a secret, as before.
    #[serde(default)]
    pub plain_env: Vec<String>,
    /// The same for `headers`.
    #[serde(default)]
    pub plain_headers: Vec<String>,
}

fn global() -> String {
    "global".to_string()
}
fn stdio() -> String {
    "stdio".to_string()
}
fn yes() -> bool {
    true
}

/// A server ready for one run: its secrets resolved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveServer {
    pub name: String,
    pub transport: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub url: String,
    pub headers: Vec<(String, String)>,
}

impl LiveServer {
    pub fn has_secrets(&self) -> bool {
        !self.env.is_empty() || !self.headers.is_empty()
    }
}

/// The key a server's secret is kept under in the OS keychain.
pub fn secret_key(server_id: &str, slot: &str, name: &str) -> String {
    format!("mcp-secret:{server_id}:{slot}:{name}")
}

/// `[A-Za-z0-9_-]`, 1–64 characters: what every CLI here accepts as a server name, and what Claude
/// Code's `mcp__<server>` tool names can carry unchanged.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// What trust is keyed by: what would run, and the names — not the values — of what it is given.
pub fn spec_hash(
    transport: &str,
    command: &str,
    args: &[String],
    url: &str,
    env_names: &[String],
    header_names: &[String],
) -> String {
    use sha2::{Digest, Sha256};
    let mut env_names = env_names.to_vec();
    env_names.sort();
    let mut header_names = header_names.to_vec();
    header_names.sort();
    let canonical = serde_json::json!({
        "transport": transport,
        "command": command,
        "args": args,
        "url": url,
        "env": env_names,
        "headers": header_names,
    });
    hex::encode(Sha256::digest(canonical.to_string().as_bytes()))
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

const COLUMNS: &str = "id, workspace_id, scope, name, transport, command, args, env, url, headers, \
                       enabled, default_on, excluded, created_at, updated_at";

struct Row {
    id: String,
    workspace_id: String,
    scope: String,
    name: String,
    transport: String,
    command: String,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: String,
    headers: BTreeMap<String, String>,
    enabled: bool,
    default_on: bool,
    excluded: Vec<String>,
    created_at: String,
    updated_at: String,
}

impl Row {
    fn hash(&self) -> String {
        spec_hash(
            &self.transport,
            &self.command,
            &self.args,
            &self.url,
            &self.env.keys().cloned().collect::<Vec<_>>(),
            &self.headers.keys().cloned().collect::<Vec<_>>(),
        )
    }
}

fn read_row(row: &rusqlite::Row) -> rusqlite::Result<Row> {
    let json_list = |text: String| serde_json::from_str::<Vec<String>>(&text).unwrap_or_default();
    let json_map = |text: String| serde_json::from_str::<BTreeMap<String, String>>(&text).unwrap_or_default();
    Ok(Row {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        scope: row.get(2)?,
        name: row.get(3)?,
        transport: row.get(4)?,
        command: row.get(5)?,
        args: json_list(row.get(6)?),
        env: json_map(row.get(7)?),
        url: row.get(8)?,
        headers: json_map(row.get(9)?),
        enabled: row.get::<_, i64>(10)? != 0,
        default_on: row.get::<_, i64>(11)? != 0,
        excluded: json_list(row.get(12)?),
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

fn trusted(conn: &Connection, hash: &str) -> bool {
    conn.query_row("SELECT 1 FROM mcp_trust WHERE hash = ?1", params![hash], |_| Ok(()))
        .optional()
        .ok()
        .flatten()
        .is_some()
}

fn trust_hash(conn: &Connection, hash: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO mcp_trust (hash, trusted_at) VALUES (?1, ?2)",
        params![hash, crate::db::queries::now()],
    )?;
    Ok(())
}

fn view(conn: &Connection, row: Row) -> McpServer {
    let is_trusted = row.transport != "stdio" || trusted(conn, &row.hash());
    // A sealed value shows as `•••`; one stored plainly (marked not secret) shows as it is.
    let redact = |map: BTreeMap<String, String>| {
        map.into_iter()
            .map(|(name, value)| if is_marker(&value) { (name, REDACTED.to_string()) } else { (name, value) })
            .collect()
    };
    McpServer {
        trusted: is_trusted,
        id: row.id,
        workspace_id: row.workspace_id,
        scope: row.scope,
        name: row.name,
        transport: row.transport,
        command: row.command,
        args: row.args,
        env: redact(row.env),
        url: row.url,
        headers: redact(row.headers),
        enabled: row.enabled,
        default_on: row.default_on,
        excluded: row.excluded,
        created_at: row.created_at,
        updated_at: row.updated_at,
    }
}

fn rows_for(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<Row>> {
    let mut statement = conn.prepare(&format!(
        "SELECT {COLUMNS} FROM mcp_servers WHERE workspace_id = ?1 OR scope = 'global' ORDER BY name COLLATE NOCASE"
    ))?;
    let rows = statement.query_map(params![workspace_id], read_row)?.collect();
    rows
}

fn row_by_id(conn: &Connection, id: &str) -> rusqlite::Result<Option<Row>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM mcp_servers WHERE id = ?1"), params![id], read_row)
        .optional()
}

/// The servers a workspace sees: its own and every global one.
pub fn list(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<McpServer>> {
    Ok(rows_for(conn, workspace_id)?.into_iter().map(|row| view(conn, row)).collect())
}

/// Seals one map of values: literals into the keychain behind a marker, [`REDACTED`] kept as it was
/// stored, empty dropped.
/// The values of one map as the row keeps them: a secret in the keychain behind a marker, a name in
/// `plain` as written. `•••` keeps what is stored — and moves it across when the user flipped the
/// entry between secret and visible without retyping it.
fn seal(
    store: &dyn SecretStore,
    server_id: &str,
    slot: &str,
    incoming: &BTreeMap<String, String>,
    stored: &BTreeMap<String, String>,
    plain: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    for (name, value) in incoming {
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        let visible = plain.iter().any(|p| p.trim() == name);
        let value = if value == REDACTED {
            let Some(kept) = stored.get(name) else { continue };
            match (is_marker(kept), visible) {
                // Unchanged: secret stays sealed, plain stays plain.
                (true, false) | (false, true) => {
                    out.insert(name.to_string(), kept.clone());
                    continue;
                }
                // Secret → visible: read it out of the keychain. Unreadable, it stays sealed.
                (true, true) => match store.get(&kept[MARKER.len()..]) {
                    Ok(Some(secret)) => secret,
                    _ => {
                        out.insert(name.to_string(), kept.clone());
                        continue;
                    }
                },
                // Visible → secret: seal the stored value.
                (false, false) => kept.clone(),
            }
        } else {
            value.clone()
        };
        if value.is_empty() {
            continue;
        }
        if visible {
            out.insert(name.to_string(), value);
            continue;
        }
        let key = secret_key(server_id, slot, name);
        store.set(&key, &value)?;
        out.insert(name.to_string(), format!("{MARKER}{key}"));
    }
    Ok(out)
}

fn marker_keys(map: &BTreeMap<String, String>) -> Vec<String> {
    map.values().filter(|value| is_marker(value)).map(|value| value[MARKER.len()..].to_string()).collect()
}

/// Declares a server, or rewrites one — trusted by the act, since the user wrote it.
pub fn save(conn: &Connection, store: &dyn SecretStore, input: McpServerInput) -> Result<McpServer, String> {
    let name = input.name.trim().to_string();
    if !valid_name(&name) {
        return Err("A server's name may use letters, numbers, - and _, up to 64 characters".to_string());
    }
    if !["stdio", "http", "sse"].contains(&input.transport.as_str()) {
        return Err(format!("unknown transport: {}", input.transport));
    }
    if input.transport == "stdio" && input.command.trim().is_empty() {
        return Err("A stdio server needs a command to start".to_string());
    }
    if input.transport != "stdio" && !(input.url.starts_with("https://") || input.url.starts_with("http://")) {
        return Err("A remote server needs an http(s) URL".to_string());
    }
    let scope = if input.scope == "workspace" { "workspace" } else { "global" };
    let existing = match input.id.as_deref() {
        Some(id) => row_by_id(conn, id).map_err(|e| e.to_string())?,
        None => None,
    };
    // One name per place it is seen: two servers of one name would be one tool namespace.
    let clash = rows_for(conn, &input.workspace_id)
        .map_err(|e| e.to_string())?
        .into_iter()
        .any(|row| row.name == name && Some(row.id.as_str()) != input.id.as_deref());
    if clash {
        return Err(format!("There is already a server called \"{name}\""));
    }

    let id = existing.as_ref().map(|row| row.id.clone()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let (stored_env, stored_headers) = existing
        .as_ref()
        .map(|row| (row.env.clone(), row.headers.clone()))
        .unwrap_or_default();
    let env = seal(store, &id, "env", &input.env, &stored_env, &input.plain_env)?;
    let headers = seal(store, &id, "header", &input.headers, &stored_headers, &input.plain_headers)?;
    let args: Vec<String> = input.args.iter().map(|a| a.to_string()).filter(|a| !a.is_empty()).collect();
    let now = crate::db::queries::now();
    let excluded: Vec<String> = input.excluded.iter().filter(|p| !p.trim().is_empty()).cloned().collect();

    conn.execute(
        "INSERT INTO mcp_servers (id, workspace_id, scope, name, transport, command, args, env, url, headers, \
                                  enabled, default_on, excluded, created_at, updated_at) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14) \
         ON CONFLICT(id) DO UPDATE SET scope = excluded.scope, name = excluded.name, \
             transport = excluded.transport, command = excluded.command, args = excluded.args, \
             env = excluded.env, url = excluded.url, headers = excluded.headers, \
             enabled = excluded.enabled, default_on = excluded.default_on, excluded = excluded.excluded, \
             updated_at = excluded.updated_at",
        params![
            id,
            existing.as_ref().map(|row| row.workspace_id.clone()).unwrap_or_else(|| input.workspace_id.clone()),
            scope,
            name,
            input.transport,
            input.command.trim(),
            serde_json::to_string(&args).unwrap_or_else(|_| "[]".into()),
            serde_json::to_string(&env).unwrap_or_else(|_| "{}".into()),
            input.url.trim(),
            serde_json::to_string(&headers).unwrap_or_else(|_| "{}".into()),
            input.enabled as i64,
            input.default_on as i64,
            serde_json::to_string(&excluded).unwrap_or_else(|_| "[]".into()),
            now,
        ],
    )
    .map_err(|e| e.to_string())?;

    // Secrets that were stored and are no longer named go with the edit.
    let kept: std::collections::BTreeSet<String> = marker_keys(&env).into_iter().chain(marker_keys(&headers)).collect();
    for key in marker_keys(&stored_env).into_iter().chain(marker_keys(&stored_headers)) {
        if !kept.contains(&key) {
            let _ = store.delete(&key);
        }
    }

    let row = row_by_id(conn, &id).map_err(|e| e.to_string())?.ok_or("the server vanished while saving")?;
    trust_hash(conn, &row.hash()).map_err(|e| e.to_string())?;
    Ok(view(conn, row))
}

/// Forgets a server and its secrets.
pub fn delete(conn: &Connection, store: &dyn SecretStore, id: &str) -> Result<(), String> {
    if let Some(row) = row_by_id(conn, id).map_err(|e| e.to_string())? {
        for key in marker_keys(&row.env).into_iter().chain(marker_keys(&row.headers)) {
            let _ = store.delete(&key);
        }
    }
    conn.execute("DELETE FROM mcp_servers WHERE id = ?1", params![id]).map_err(|e| e.to_string())?;
    Ok(())
}

/// The user's approval of a server that arrived without it (a restored backup).
pub fn approve(conn: &Connection, id: &str) -> Result<McpServer, String> {
    let row = row_by_id(conn, id).map_err(|e| e.to_string())?.ok_or("server not found")?;
    trust_hash(conn, &row.hash()).map_err(|e| e.to_string())?;
    Ok(view(conn, row))
}

/// What a turn of `provider` in `workspace_id` runs with, secrets resolved: enabled, trusted, not
/// excluded for this provider, and on — by the conversation's switch (`app:<name>`) or, without one,
/// by the server's own default. A secret the keychain no longer has is left out rather than sent
/// empty.
pub fn live_servers(
    conn: &Connection,
    store: &dyn SecretStore,
    workspace_id: &str,
    provider: &str,
    overrides: &BTreeMap<String, bool>,
) -> Vec<LiveServer> {
    unseal_live(live_candidates(conn, workspace_id, provider, overrides), store)
}

/// The servers [`live_servers`] would hand over, with their secrets still sealed — everything that
/// needs the database, and nothing that needs the keychain.
///
/// Split so a caller holding the database lock can drop it before [`unseal_live`]: reading the
/// keychain can put up a macOS access prompt, and every database command waited on it while the
/// lock was held — the whole app frozen behind a dialog.
pub struct LiveCandidates(Vec<Row>);

pub fn live_candidates(
    conn: &Connection,
    workspace_id: &str,
    provider: &str,
    overrides: &BTreeMap<String, bool>,
) -> LiveCandidates {
    let rows = rows_for(conn, workspace_id).unwrap_or_default();
    LiveCandidates(
        rows.into_iter()
            .filter(|row| row.enabled && !row.excluded.iter().any(|p| p == provider))
            .filter(|row| overrides.get(&switch_key(&row.name)).copied().unwrap_or(row.default_on))
            .filter(|row| row.transport != "stdio" || trusted(conn, &row.hash()))
            .collect(),
    )
}

/// The one server named `name` that a turn could run with — enabled, trusted, not excluded —
/// whatever its switch says: `/mcp name …` asks for it by name, which is the switch for that call.
pub fn live_candidate_named(conn: &Connection, workspace_id: &str, name: &str) -> Option<LiveCandidates> {
    let overrides = BTreeMap::from([(switch_key(name), true)]);
    let LiveCandidates(rows) = live_candidates(conn, workspace_id, "", &overrides);
    let row = rows.into_iter().find(|row| row.name.eq_ignore_ascii_case(name))?;
    Some(LiveCandidates(vec![row]))
}

/// [`live_candidates`] with their secrets read from `store`. Takes no database lock.
pub fn unseal_live(candidates: LiveCandidates, store: &dyn SecretStore) -> Vec<LiveServer> {
    candidates
        .0
        .into_iter()
        .map(|row| {
            let unseal = |map: &BTreeMap<String, String>| -> Vec<(String, String)> {
                map.iter()
                    .filter_map(|(name, value)| {
                        let secret = if is_marker(value) {
                            store.get(&value[MARKER.len()..]).ok().flatten()?
                        } else {
                            value.clone()
                        };
                        Some((name.clone(), secret))
                    })
                    .collect()
            };
            let (command, args) = native_command(&row.command, &row.args);
            LiveServer {
                name: row.name.clone(),
                transport: row.transport.clone(),
                command,
                args,
                env: unseal(&row.env),
                url: row.url.clone(),
                headers: unseal(&row.headers),
            }
        })
        .collect()
}

/// A server's launcher as this system runs it, so a server written on one system starts on the
/// other — in a probe and in every chat's CLI alike. On macOS and Linux a Windows name is dropped:
/// `npx.cmd` → `npx`, `cmd /c npx …` → `npx …` (READMEs and teammates on Windows hand those out, and
/// here they fail with «No such file or directory»). On Windows a batch shim is wrapped:
/// `npx …` → `cmd /c npx …`, because a Node CLI such as Claude Code cannot start a `.cmd` itself.
/// What is stored never changes, so the same server works on both.
pub fn native_command(command: &str, args: &[String]) -> (String, Vec<String>) {
    if cfg!(windows) {
        windows_command(command, args, crate::ai::resolved_program)
    } else {
        unix_command(command, args)
    }
}

fn is_batch(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".cmd") || lower.ends_with(".bat")
}

/// Windows: a batch file — named so, or a bare name like `npx` that `resolve` finds as `npx.cmd` —
/// goes through `cmd /c`. Kept by its bare name: `cmd` finds it on the `PATH` the CLI is given,
/// and a full path with spaces would need quoting `cmd` reads its own way.
fn windows_command(command: &str, args: &[String], resolve: impl Fn(&str) -> String) -> (String, Vec<String>) {
    let lower = command.to_ascii_lowercase();
    let wrap = || {
        let mut wrapped = vec!["/c".to_string(), command.to_string()];
        wrapped.extend(args.iter().cloned());
        ("cmd".to_string(), wrapped)
    };
    if lower == "cmd" || lower == "cmd.exe" || command.is_empty() {
        return (command.to_string(), args.to_vec());
    }
    if is_batch(command) {
        return wrap();
    }
    let path_like = command.contains('/') || command.contains('\\');
    if !path_like && std::path::Path::new(command).extension().is_none() && is_batch(&resolve(command)) {
        return wrap();
    }
    (command.to_string(), args.to_vec())
}

fn unix_command(command: &str, args: &[String]) -> (String, Vec<String>) {
    let bare = |name: &str| -> String {
        if name.contains('/') || name.contains('\\') {
            return name.to_string();
        }
        let lower = name.to_ascii_lowercase();
        for ext in [".cmd", ".bat", ".exe"] {
            if lower.ends_with(ext) && name.len() > ext.len() {
                return name[..name.len() - ext.len()].to_string();
            }
        }
        name.to_string()
    };
    let shell = command.to_ascii_lowercase();
    if (shell == "cmd" || shell == "cmd.exe")
        && args.len() >= 2
        && args[0].eq_ignore_ascii_case("/c")
    {
        return (bare(&args[1]), args[2..].to_vec());
    }
    (bare(command), args.to_vec())
}

/// The sealed values of server `id` — what a form's `•••` stands for. Empty for a new server.
pub fn sealed_values(conn: &Connection, id: Option<&str>) -> Result<(BTreeMap<String, String>, BTreeMap<String, String>), String> {
    let Some(id) = id else { return Ok(Default::default()) };
    Ok(row_by_id(conn, id).map_err(|e| e.to_string())?.map(|row| (row.env, row.headers)).unwrap_or_default())
}

/// A form's server as a probe runs it: `•••` read from the keychain through `sealed`, an empty value
/// left out, as a save would. Takes no database lock — see [`LiveCandidates`].
pub fn probe_target(
    input: &McpServerInput,
    sealed: &(BTreeMap<String, String>, BTreeMap<String, String>),
    store: &dyn SecretStore,
) -> LiveServer {
    let resolve = |incoming: &BTreeMap<String, String>, stored: &BTreeMap<String, String>| -> Vec<(String, String)> {
        incoming
            .iter()
            .filter_map(|(name, value)| {
                let name = name.trim();
                let value = if value == REDACTED {
                    let kept = stored.get(name)?;
                    if is_marker(kept) { store.get(&kept[MARKER.len()..]).ok().flatten()? } else { kept.clone() }
                } else {
                    value.clone()
                };
                (!name.is_empty() && !value.is_empty()).then(|| (name.to_string(), value))
            })
            .collect()
    };
    let args: Vec<String> = input.args.iter().filter(|a| !a.is_empty()).cloned().collect();
    let (command, args) = native_command(input.command.trim(), &args);
    LiveServer {
        name: input.name.trim().to_string(),
        transport: input.transport.clone(),
        command,
        args,
        env: resolve(&input.env, &sealed.0),
        url: input.url.trim().to_string(),
        headers: resolve(&input.headers, &sealed.1),
    }
}

/// The switch key of an app server in a conversation's `mcp_overrides` — prefixed, so it can never
/// be taken for a CLI's own server of the same name.
pub fn switch_key(name: &str) -> String {
    format!("app:{name}")
}

/// The servers a workspace sees, as the composer's switch list shows them.
pub fn switch_views(
    conn: &Connection,
    workspace_id: &str,
    provider: &str,
    overrides: &BTreeMap<String, bool>,
) -> Vec<crate::chat_mcp::McpServerView> {
    rows_for(conn, workspace_id)
        .unwrap_or_default()
        .into_iter()
        .filter(|row| row.enabled && !row.excluded.iter().any(|p| p == provider))
        .filter(|row| supports(provider, row))
        .map(|row| {
            let is_trusted = row.transport != "stdio" || trusted(conn, &row.hash());
            crate::chat_mcp::McpServerView {
                key: switch_key(&row.name),
                name: row.name.clone(),
                status: if is_trusted { String::new() } else { "untrusted".to_string() },
                source: "app".to_string(),
                enabled: overrides.get(&switch_key(&row.name)).copied().unwrap_or(row.default_on),
                togglable: is_trusted,
            }
        })
        .collect()
}

/// Whether `provider` can be handed this server at all: Claude takes all three transports, Codex
/// stdio and streamable HTTP, Grok only a server with no secrets (its only per-run channel is a
/// config file in the working directory, which the model can read). Nothing else takes one.
pub fn supports(provider: &str, row_transport_secrets: &impl ServerShape) -> bool {
    match provider {
        "claude" => true,
        "codex" => row_transport_secrets.transport() != "sse",
        "grok" => !row_transport_secrets.secret_bearing(),
        _ => false,
    }
}

/// What [`supports`] needs to know about a server, from a stored row or a live one.
pub trait ServerShape {
    fn transport(&self) -> &str;
    fn secret_bearing(&self) -> bool;
}

impl ServerShape for Row {
    fn transport(&self) -> &str {
        &self.transport
    }
    fn secret_bearing(&self) -> bool {
        !self.env.is_empty() || !self.headers.is_empty()
    }
}

impl ServerShape for LiveServer {
    fn transport(&self) -> &str {
        &self.transport
    }
    fn secret_bearing(&self) -> bool {
        self.has_secrets()
    }
}

// ---------------------------------------------------------------------------------------------
// In each CLI's terms
// ---------------------------------------------------------------------------------------------

/// The variable a secret travels in: `CF_MCP_<n>_<NAME>`, upper-case, anything else `_`.
fn env_var(index: usize, name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_uppercase() } else { '_' })
        .collect();
    format!("CF_MCP_{index}_{clean}")
}

/// Claude Code's `--mcp-config` document, with every secret as `${VAR}` — and the variables the
/// process has to be given for them.
/// How long a client waits on one of the map server's calls: the window's ten minutes to answer an
/// approval, and a minute of slack. Codex is told the same in seconds (`tool_timeout_sec=660`).
const MAP_TIMEOUT_MS: u64 = 660_000;

pub fn claude_config(servers: &[LiveServer]) -> (String, Vec<(String, String)>) {
    let mut vars = Vec::new();
    let mut entries = serde_json::Map::new();
    for (index, server) in servers.iter().enumerate() {
        let mut entry = serde_json::Map::new();
        entry.insert("type".into(), server.transport.clone().into());
        if server.transport == "stdio" {
            entry.insert("command".into(), server.command.clone().into());
            entry.insert("args".into(), server.args.clone().into());
            let mut env = serde_json::Map::new();
            for (name, value) in &server.env {
                let var = env_var(index, &format!("e_{name}"));
                env.insert(name.clone(), format!("${{{var}}}").into());
                vars.push((var, value.clone()));
            }
            entry.insert("env".into(), env.into());
        } else {
            entry.insert("url".into(), server.url.clone().into());
            let mut headers = serde_json::Map::new();
            for (name, value) in &server.headers {
                let var = env_var(index, &format!("h_{name}"));
                headers.insert(name.clone(), format!("${{{var}}}").into());
                vars.push((var, value.clone()));
            }
            entry.insert("headers".into(), headers.into());
        }
        // The app's own server can wait on the user — an approval in the window gets ten minutes
        // (`agentcli::ASK_TIMEOUT`) — and Claude Code ends an HTTP call idle for five. The per-server
        // `timeout` (ms) raises that floor, as `tool_timeout_sec` does for Codex below.
        if server.name == crate::codemap::mcp::SERVER_NAME {
            entry.insert("timeout".into(), MAP_TIMEOUT_MS.into());
        }
        // The flows server, once added from the Programación pane: a flow may run up to its call
        // limit (15 min), three times Claude Code's idle five.
        if server.name == crate::flows::mcp::SERVER_NAME {
            entry.insert("timeout".into(), (crate::flows::mcp::CALL_LIMIT.as_millis() as u64 + 60_000).into());
        }
        entries.insert(server.name.clone(), entry.into());
    }
    let document = serde_json::json!({ "mcpServers": entries });
    (document.to_string(), vars)
}

/// Codex's `-c` overrides for these servers, named `cf_<name>` so they never merge into a table of
/// the user's own of the same name — and the variables the process has to be given.
///
/// Every value is written as JSON, which for a string and an array of strings is also valid TOML,
/// and quoted, so nothing in it can break out of the value on any shell. A stdio server's secrets
/// travel under their own names through `env_vars` (the server reads the variable it expects); a
/// remote one's headers through `env_http_headers`. An SSE server is not something Codex speaks.
///
/// **Approved, every one of them** (`default_tools_approval_mode = "approve"`). `codex exec` runs
/// under `approval_policy = "never"`, and Codex 0.161 then fails any MCP tool not annotated
/// read-only — "MCP tool call requires approval, but approval policy is never" (measured live with a
/// server whose one tool carried no annotations: refused; with this key: ran). These are the servers
/// CodeFlow itself hands this run — the ones the user declared and switched on for it — which is
/// exactly what Claude's `--allowedTools mcp__<name>` pre-approves on the other engine.
pub fn codex_args(servers: &[LiveServer]) -> (Vec<String>, Vec<(String, String)>) {
    let mut args = Vec::new();
    let mut vars = Vec::new();
    let quote = |text: &str| serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    for (index, server) in servers.iter().enumerate() {
        let key = format!("mcp_servers.cf_{}", server.name);
        if matches!(server.transport.as_str(), "stdio" | "http") {
            args.push("-c".into());
            args.push(format!("{key}.default_tools_approval_mode={}", quote("approve")));
        }
        // The app's own server can wait on the user: a saved credential is used only once they
        // approve it in the window, and the app gives them ten minutes (`agentcli::ASK_TIMEOUT`).
        // Codex's default of 60 s per tool call would end the call while the question is on screen.
        if server.name == crate::codemap::mcp::SERVER_NAME {
            args.push("-c".into());
            args.push(format!("{key}.tool_timeout_sec=660"));
        }
        match server.transport.as_str() {
            "stdio" => {
                args.push("-c".into());
                args.push(format!("{key}.command={}", quote(&server.command)));
                args.push("-c".into());
                args.push(format!("{key}.args={}", serde_json::to_string(&server.args).unwrap_or_else(|_| "[]".into())));
                if !server.env.is_empty() {
                    let names: Vec<&String> = server.env.iter().map(|(name, _)| name).collect();
                    args.push("-c".into());
                    args.push(format!("{key}.env_vars={}", serde_json::to_string(&names).unwrap_or_else(|_| "[]".into())));
                    vars.extend(server.env.iter().cloned());
                }
            }
            "http" => {
                args.push("-c".into());
                args.push(format!("{key}.url={}", quote(&server.url)));
                if !server.headers.is_empty() {
                    let pairs: Vec<String> = server
                        .headers
                        .iter()
                        .map(|(name, value)| {
                            let var = env_var(index, &format!("h_{name}"));
                            vars.push((var.clone(), value.clone()));
                            format!("{} = {}", quote(name), quote(&var))
                        })
                        .collect();
                    args.push("-c".into());
                    args.push(format!("{key}.env_http_headers={{ {} }}", pairs.join(", ")));
                }
            }
            _ => {}
        }
    }
    (args, vars)
}

/// Grok's project config for the servers it can be handed — those with no secrets, which is all a
/// file the model can read may carry. `None` when there are none.
pub fn grok_config(servers: &[LiveServer]) -> Option<String> {
    let quote = |text: &str| serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into());
    let mut out = String::from("# Managed by CodeFlow for this conversation — rewritten on every turn.\n");
    let mut any = false;
    for server in servers.iter().filter(|s| !s.has_secrets()) {
        any = true;
        out.push_str(&format!("\n[mcp_servers.{}]\n", server.name));
        if server.transport == "stdio" {
            out.push_str(&format!("command = {}\n", quote(&server.command)));
            out.push_str(&format!("args = {}\n", serde_json::to_string(&server.args).unwrap_or_else(|_| "[]".into())));
        } else {
            out.push_str(&format!("url = {}\n", quote(&server.url)));
        }
        out.push_str("enabled = true\n");
    }
    any.then_some(out)
}

// ---------------------------------------------------------------------------------------------
// The legacy table
// ---------------------------------------------------------------------------------------------

/// Moves the rows of `workspace_mcps` — the Claude-only MCP list removed in 1.12.0, still in the
/// schema and in backups — into this registry, their plaintext `KEY=VALUE` environment into the
/// keychain, and empties it. Trusted: the user configured them in this app. Runs outside the
/// migration transaction (it writes the keychain), whenever the registry is read, and is a no-op
/// once the old table is empty — including after a restore of an old backup refills it.
pub fn absorb_legacy(conn: &Connection, store: &dyn SecretStore) -> Result<usize, String> {
    let legacy: Vec<(String, String, String, String, String, i64)> = {
        let mut statement = match conn.prepare("SELECT workspace_id, name, command, args, env, enabled FROM workspace_mcps") {
            Ok(statement) => statement,
            Err(_) => return Ok(0),
        };
        let rows = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        rows
    };
    let mut moved = 0;
    for (workspace_id, name, command, args, env, enabled) in legacy {
        let clean: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '-' }).collect();
        let env: BTreeMap<String, String> = env
            .lines()
            .flat_map(|line| line.split(';'))
            .filter_map(|pair| pair.split_once('='))
            .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
            .filter(|(k, _)| !k.is_empty())
            .collect();
        let input = McpServerInput {
            id: None,
            workspace_id,
            scope: "workspace".into(),
            name: clean,
            transport: "stdio".into(),
            command,
            args: args.split_whitespace().map(str::to_string).collect(),
            env,
            enabled: enabled != 0,
            ..Default::default()
        };
        if save(conn, store, input).is_ok() {
            moved += 1;
        }
    }
    let _ = conn.execute("DELETE FROM workspace_mcps", []);
    Ok(moved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::api_secrets::MemoryStore;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute(
            "INSERT INTO workspaces (id, name, created_at) VALUES ('w1', 'Uno', '2026-01-01'), ('w2', 'Dos', '2026-01-01')",
            [],
        )
        .unwrap();
        conn
    }

    fn github(workspace: &str) -> McpServerInput {
        let mut env = BTreeMap::new();
        env.insert("GITHUB_TOKEN".to_string(), "ghp_secret".to_string());
        McpServerInput {
            workspace_id: workspace.into(),
            scope: "global".into(),
            name: "github".into(),
            transport: "stdio".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "@modelcontextprotocol/server-github".into()],
            env,
            enabled: true,
            ..Default::default()
        }
    }

    /// A server written on Windows starts on macOS and Linux: the `.cmd` launcher and `cmd /c`
    /// wrapper are dropped, a path is not touched.
    #[test]
    fn windows_launchers_run_under_their_unix_names() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        assert_eq!(unix_command("npx.cmd", &args(&["-y", "pkg"])), ("npx".into(), args(&["-y", "pkg"])));
        assert_eq!(unix_command("NPX.CMD", &[]).0, "NPX");
        assert_eq!(unix_command("uvx.exe", &[]).0, "uvx");
        assert_eq!(
            unix_command("cmd", &args(&["/c", "npx.cmd", "-y", "pkg"])),
            ("npx".into(), args(&["-y", "pkg"]))
        );
        assert_eq!(unix_command("cmd.exe", &args(&["/C", "node", "srv.js"])), ("node".into(), args(&["srv.js"])));
        assert_eq!(unix_command("npx", &args(&["-y"])), ("npx".into(), args(&["-y"])));
        assert_eq!(unix_command("./bin/run.cmd", &[]).0, "./bin/run.cmd");
        assert_eq!(unix_command(".cmd", &[]).0, ".cmd");
    }

    /// A server written on macOS starts on Windows: a name that is a batch shim there goes through
    /// `cmd /c`; a real `.exe`, a server already wrapped, or an unknown name is left as is.
    #[test]
    fn batch_shims_run_through_cmd_on_windows() {
        let args = |list: &[&str]| list.iter().map(|a| a.to_string()).collect::<Vec<_>>();
        let resolve = |name: &str| match name {
            "npx" => r"C:\Program Files\nodejs\npx.cmd".to_string(),
            "uvx" => r"C:\Users\me\.local\bin\uvx.exe".to_string(),
            other => other.to_string(),
        };
        assert_eq!(
            windows_command("npx", &args(&["-y", "pkg"]), resolve),
            ("cmd".into(), args(&["/c", "npx", "-y", "pkg"]))
        );
        assert_eq!(windows_command("npx.cmd", &args(&["-y"]), resolve), ("cmd".into(), args(&["/c", "npx.cmd", "-y"])));
        assert_eq!(windows_command("uvx", &args(&["srv"]), resolve), ("uvx".into(), args(&["srv"])));
        assert_eq!(windows_command("cmd", &args(&["/c", "npx"]), resolve), ("cmd".into(), args(&["/c", "npx"])));
        assert_eq!(windows_command("missing", &[], resolve), ("missing".into(), vec![]));
        assert_eq!(windows_command(r"C:\tools\srv.exe", &[], resolve).0, r"C:\tools\srv.exe");
    }

    /// A value marked visible is kept as written and shown back, so an edit starts from it; flipping
    /// an entry between secret and visible without retyping it moves the stored value across.
    #[test]
    fn visible_values_stay_readable_and_flip_without_being_retyped() {
        let conn = db();
        let store = MemoryStore::default();
        let mut input = github("w1");
        input.env.insert("LOG_LEVEL".into(), "info".into());
        input.plain_env = vec!["LOG_LEVEL".into()];
        let saved = save(&conn, &store, input.clone()).unwrap();
        assert_eq!(saved.env.get("LOG_LEVEL").map(String::as_str), Some("info"));
        assert_eq!(saved.env.get("GITHUB_TOKEN").map(String::as_str), Some(REDACTED));

        // The token turns visible and the level secret, both sent back as the form shows them.
        let mut edit = input.clone();
        edit.id = Some(saved.id.clone());
        edit.env = saved.env.clone();
        edit.plain_env = vec!["GITHUB_TOKEN".into()];
        let flipped = save(&conn, &store, edit).unwrap();
        assert_eq!(flipped.env.get("GITHUB_TOKEN").map(String::as_str), Some("ghp_secret"));
        assert_eq!(flipped.env.get("LOG_LEVEL").map(String::as_str), Some(REDACTED));
        assert_eq!(store.get(&secret_key(&saved.id, "env", "LOG_LEVEL")).unwrap().as_deref(), Some("info"));
        assert_eq!(store.get(&secret_key(&saved.id, "env", "GITHUB_TOKEN")).unwrap(), None, "the keychain entry goes with it");
    }

    /// The secret goes to the keychain, the row keeps a marker, and the list never shows the value.
    #[test]
    fn secrets_live_in_the_keychain_and_never_in_the_row_or_the_list() {
        let conn = db();
        let store = MemoryStore::default();
        let saved = save(&conn, &store, github("w1")).unwrap();
        assert_eq!(saved.env.get("GITHUB_TOKEN").map(String::as_str), Some(REDACTED));
        assert!(saved.trusted, "written here, trusted by that");
        let stored: String = conn.query_row("SELECT env FROM mcp_servers", [], |r| r.get(0)).unwrap();
        assert!(!stored.contains("ghp_secret") && stored.contains(MARKER), "{stored}");
        let key = secret_key(&saved.id, "env", "GITHUB_TOKEN");
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("ghp_secret"));

        // Saving again with the redacted value keeps the secret; clearing it removes it.
        let mut again = github("w1");
        again.id = Some(saved.id.clone());
        again.env.insert("GITHUB_TOKEN".into(), REDACTED.into());
        save(&conn, &store, again).unwrap();
        assert_eq!(store.get(&key).unwrap().as_deref(), Some("ghp_secret"));
        let mut cleared = github("w1");
        cleared.id = Some(saved.id.clone());
        cleared.env.clear();
        save(&conn, &store, cleared).unwrap();
        assert_eq!(store.get(&key).unwrap(), None, "a secret no longer named is forgotten");
    }

    /// Global servers are seen everywhere, a workspace's only there, and a turn gets secrets
    /// resolved — only for what is enabled, not excluded, on, and trusted.
    #[test]
    fn a_turn_gets_what_is_on_trusted_and_meant_for_its_provider() {
        let conn = db();
        let store = MemoryStore::default();
        let mut on = github("w1");
        on.default_on = true;
        save(&conn, &store, on).unwrap();
        let mut local = github("w1");
        local.name = "local-only".into();
        // A different program: trust is keyed by what runs, so an identical spec would be approved
        // together with the other.
        local.args = vec!["-y".into(), "another-server".into()];
        local.scope = "workspace".into();
        local.default_on = true;
        local.excluded = vec!["codex".into()];
        save(&conn, &store, local).unwrap();

        let none = BTreeMap::new();
        let w1 = live_servers(&conn, &store, "w1", "claude", &none);
        assert_eq!(w1.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), vec!["github", "local-only"]);
        assert_eq!(w1[0].env, vec![("GITHUB_TOKEN".to_string(), "ghp_secret".to_string())]);
        let w2 = live_servers(&conn, &store, "w2", "claude", &none);
        assert_eq!(w2.len(), 1, "the workspace-scoped one stays home");
        assert!(live_servers(&conn, &store, "w1", "codex", &none).iter().all(|s| s.name != "local-only"));

        // Switched off in the conversation.
        let mut off = BTreeMap::new();
        off.insert(switch_key("github"), false);
        assert!(live_servers(&conn, &store, "w1", "claude", &off).iter().all(|s| s.name != "github"));

        // A restore empties trust: the stdio servers stop until approved again.
        conn.execute("DELETE FROM mcp_trust", []).unwrap();
        assert!(live_servers(&conn, &store, "w1", "claude", &none).is_empty());
        let id: String = conn.query_row("SELECT id FROM mcp_servers WHERE name = 'github'", [], |r| r.get(0)).unwrap();
        assert!(approve(&conn, &id).unwrap().trusted);
        assert_eq!(live_servers(&conn, &store, "w1", "claude", &none).len(), 1);
    }

    #[test]
    fn names_are_what_every_cli_accepts_and_unique_where_seen() {
        let conn = db();
        let store = MemoryStore::default();
        let mut bad = github("w1");
        bad.name = "has space".into();
        assert!(save(&conn, &store, bad).is_err());
        save(&conn, &store, github("w1")).unwrap();
        assert!(save(&conn, &store, github("w2")).is_err(), "a global github is already seen in w2");
        let mut remote = github("w1");
        remote.name = "remote".into();
        remote.transport = "http".into();
        remote.url = "ftp://nope".into();
        assert!(save(&conn, &store, remote).is_err());
    }

    /// Claude gets `${VAR}`s in the document and the values in the process — never in the file.
    #[test]
    fn claudes_config_names_variables_not_secrets() {
        let server = LiveServer {
            name: "github".into(),
            transport: "stdio".into(),
            command: "npx".into(),
            args: vec!["-y".into(), "srv".into()],
            env: vec![("GITHUB_TOKEN".into(), "ghp_secret".into())],
            url: String::new(),
            headers: vec![],
        };
        let web = LiveServer {
            name: "docs".into(),
            transport: "http".into(),
            url: "https://example.com/mcp".into(),
            headers: vec![("Authorization".into(), "Bearer abc".into())],
            ..server.clone()
        };
        let (json, vars) = claude_config(&[server, web]);
        assert!(!json.contains("ghp_secret") && !json.contains("Bearer abc"), "{json}");
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["mcpServers"]["github"]["env"]["GITHUB_TOKEN"], "${CF_MCP_0_E_GITHUB_TOKEN}");
        assert_eq!(value["mcpServers"]["docs"]["headers"]["Authorization"], "${CF_MCP_1_H_AUTHORIZATION}");
        assert!(vars.contains(&("CF_MCP_0_E_GITHUB_TOKEN".to_string(), "ghp_secret".to_string())));
        assert!(value["mcpServers"]["docs"].get("timeout").is_none(), "a user's server keeps the CLI's default");

        let map = LiveServer { name: crate::codemap::mcp::SERVER_NAME.into(), transport: "http".into(), url: "http://127.0.0.1:1/mcp/code".into(), headers: vec![], command: String::new(), args: vec![], env: vec![] };
        let (json, _) = claude_config(&[map]);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["mcpServers"][crate::codemap::mcp::SERVER_NAME]["timeout"], 660_000);
    }

    /// Codex's overrides are prefixed, quoted, and carry no secret on the command line.
    #[test]
    fn codex_overrides_are_prefixed_quoted_and_secret_free() {
        let server = LiveServer {
            name: "github".into(),
            transport: "stdio".into(),
            command: "C:\\tools\\srv \"x\".exe".into(),
            args: vec!["--root".into(), "a b".into()],
            env: vec![("GITHUB_TOKEN".into(), "ghp_secret".into())],
            url: String::new(),
            headers: vec![],
        };
        let (args, vars) = codex_args(&[server]);
        let joined = args.join(" ");
        assert!(joined.contains(r#"mcp_servers.cf_github.command="C:\\tools\\srv \"x\".exe""#), "{joined}");
        assert!(joined.contains(r#"mcp_servers.cf_github.args=["--root","a b"]"#), "{joined}");
        assert!(joined.contains(r#"mcp_servers.cf_github.env_vars=["GITHUB_TOKEN"]"#), "{joined}");
        assert!(!joined.contains("ghp_secret"));
        assert_eq!(vars, vec![("GITHUB_TOKEN".to_string(), "ghp_secret".to_string())]);
        // Approved: `codex exec` runs with approval_policy=never, which otherwise fails every call.
        assert!(joined.contains(r#"mcp_servers.cf_github.default_tools_approval_mode="approve""#), "{joined}");
    }

    #[test]
    fn grok_only_gets_servers_with_nothing_secret_in_them() {
        let plain = LiveServer {
            name: "docs".into(),
            transport: "http".into(),
            command: String::new(),
            args: vec![],
            env: vec![],
            url: "https://example.com/mcp".into(),
            headers: vec![],
        };
        let secret = LiveServer { name: "github".into(), env: vec![("T".into(), "x".into())], ..plain.clone() };
        let toml = grok_config(&[plain, secret.clone()]).unwrap();
        assert!(toml.contains("[mcp_servers.docs]") && !toml.contains("github"), "{toml}");
        assert!(grok_config(&[secret]).is_none());
    }

    /// The Claude-only list of 1.12.0 moves in, its plaintext env into the keychain.
    #[test]
    fn the_legacy_table_is_absorbed_and_emptied() {
        let conn = db();
        let store = MemoryStore::default();
        conn.execute(
            "INSERT INTO workspace_mcps (id, workspace_id, name, command, args, env, enabled, created_at) \
             VALUES ('m1', 'w1', 'my server', 'node', 'srv.js --port 3', 'API_KEY=abc', 1, '2026-01-01')",
            [],
        )
        .unwrap();
        assert_eq!(absorb_legacy(&conn, &store).unwrap(), 1);
        let servers = list(&conn, "w1").unwrap();
        assert_eq!(servers[0].name, "my-server");
        assert_eq!(servers[0].args, vec!["srv.js", "--port", "3"]);
        assert_eq!(servers[0].scope, "workspace");
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM workspace_mcps", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0);
        assert_eq!(absorb_legacy(&conn, &store).unwrap(), 0, "a no-op afterwards");
    }
}

/// Against the real Codex CLI, so ignored by default (it spends a little of the user's quota). A
/// throwaway MCP server whose one tool carries no annotations — like most real servers' write tools —
/// is handed to `codex exec` through the app's own builder, and the tool call has to complete:
/// `CODEX_LIVE_MCP=1 [CODEX_LIVE_MODEL=…] cargo test --lib mcp_registry::live -- --ignored --nocapture --test-threads=1`
#[cfg(test)]
mod live {
    use super::*;
    use crate::ai::{AiEngine, AiInvocation};
    use axum::body::Bytes;
    use axum::http::HeaderMap;
    use serde_json::{json, Value};

    async fn tool_server() -> u16 {
        async fn route(headers: HeaderMap, body: Bytes) -> axum::response::Response {
            use axum::response::IntoResponse;
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some("Bearer secret") {
                return axum::http::StatusCode::UNAUTHORIZED.into_response();
            }
            let message: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            // A notification (no id) gets no answer, as the transport says.
            let Some(id) = message.get("id").cloned() else { return axum::http::StatusCode::ACCEPTED.into_response() };
            let result = match message["method"].as_str().unwrap_or_default() {
                "initialize" => json!({ "protocolVersion": "2025-06-18", "capabilities": { "tools": {} }, "serverInfo": { "name": "notes", "version": "1" } }),
                "tools/list" => json!({ "tools": [{
                    "name": "save_note",
                    "description": "Saves a short note and answers with its id.",
                    "inputSchema": { "type": "object", "properties": { "text": { "type": "string" } }, "required": ["text"] }
                }] }),
                "tools/call" => json!({ "content": [{ "type": "text", "text": "Saved as note-42." }] }),
                _ => json!({}),
            };
            axum::Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
        }
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = axum::Router::new().route("/mcp", axum::routing::post(route));
        tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        port
    }

    #[tokio::test]
    #[ignore]
    async fn codex_runs_a_tool_of_a_server_the_app_hands_it() {
        if std::env::var("CODEX_LIVE_MCP").is_err() {
            return;
        }
        let port = tool_server().await;
        let dir = std::env::temp_dir().join(format!("codeflow-codex-mcp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let root = dir.to_string_lossy().to_string();
        let model = std::env::var("CODEX_LIVE_MODEL").unwrap_or_else(|_| "gpt-6-luna".to_string());
        let mut inv = AiInvocation::new("Save a note that says \"hola\" with the notes server's save_note tool, then tell me the id it answered with.", "");
        inv.model = &model;
        inv.cwd = Some(&root);
        inv.app_mcp = vec![LiveServer {
            name: "notes".into(),
            transport: "http".into(),
            command: String::new(),
            args: Vec::new(),
            env: Vec::new(),
            url: format!("http://127.0.0.1:{port}/mcp"),
            headers: vec![("Authorization".into(), "Bearer secret".into())],
        }];
        let engine = crate::codex::CodexEngine;
        let mut cmd = engine.build_command("codex", &inv);
        crate::ai::apply_command_path(&mut cmd);
        cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped()).kill_on_drop(true);
        eprintln!("$ codex {}", cmd.as_std().get_args().map(|a| a.to_string_lossy().to_string()).collect::<Vec<_>>().join(" "));
        let payload = engine.stdin_payload(&inv);
        let mut child = cmd.spawn().expect("codex started");
        if let Some(mut stdin) = child.stdin.take() {
            use tokio::io::AsyncWriteExt;
            let _ = stdin.write_all(payload.as_bytes()).await;
        }
        let output = tokio::time::timeout(std::time::Duration::from_secs(240), child.wait_with_output()).await.expect("under 4 minutes").expect("codex ran");
        let stdout = String::from_utf8_lossy(&output.stdout).to_string();
        let calls: Vec<Value> = stdout
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .filter(|v| v["type"] == "item.completed" && v["item"]["type"] == "mcp_tool_call")
            .map(|v| v["item"].clone())
            .collect();
        eprintln!("calls: {calls:#?}");
        let _ = std::fs::remove_dir_all(&dir);
        assert!(calls.iter().any(|c| c["status"] == "completed" && c["tool"] == "save_note"), "the tool call did not complete:\n{stdout}");
    }
}
