//! The verbs that use what the app keeps for the user — a database connection, an API request, a
//! Llavero entry — on an agent's behalf, without ever handing it over.
//!
//! # The rule
//!
//! An agent may **use** a saved credential; it never **receives** one. Every use waits for the
//! user's approval in the window, showing exactly what will run — the SQL, the request, the command —
//! and the credential stays on this side:
//!
//! - `cf db` connects with the saved password (attached from the keychain, as the database console
//!   does) and returns rows. The agent sees results, never the connection string. Only on a
//!   connection the user opened to AI («Acceso de IA», [`AiAccess`]): reads run without asking, on
//!   a read-only session; writes need «Lectura y escritura» and are approved one by one.
//! - `cf http` sends the saved request through the API client's own path (`runSavedRequest` in the
//!   window, which resolves its environment), and the answer comes back with every stored API
//!   credential scrubbed and the credential-bearing headers dropped.
//! - `cf secret` is the one where the secret must reach a program — so the *app* runs the program,
//!   with the secret in its environment, and returns its output with the secret (and its base64 and
//!   URL-encoded forms) scrubbed. The user approves the exact command each time: a command is code,
//!   and `echo $TOKEN` is a command too. A value nobody saved is typed by the user in a box the chat
//!   shows ([`ask_and_run`]) and stays in memory for that chat ([`super::held`]).
//!
//! A given saved request can be allowed for the rest of the run of one terminal ("allow in this
//! terminal"); database writes and Llavero secrets are asked every time.

use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use zeroize::Zeroizing;

use super::{approve, ask_user, has_full_access, held, pick, place, AskEvent, Reply, Request};
use crate::db::Db;

/// What a scrubbed secret reads as.
const REDACTED: &str = "[secret]";
/// Shorter values are not scrubbed: replacing every "abc" in a page of output scrubs nothing real
/// and wrecks the output. The API client draws the same line (`api_secrets::MIN_SCRUB_LEN`).
const MIN_SCRUB: usize = 4;
/// The most of a command's output, or a response's body, sent back.
pub(super) const MAX_OUTPUT: usize = 1 << 20;

// ----------------------------------------------------------------------------------------- secret

/// `cf secret <NAME> [--field <key>] [--env <VAR>] -- '<command>'`, or
/// `cf secret --ask '<fields>' -- '<command>'` for values nobody saved ([`Wanted`]).
///
/// A name the Llavero does not have is asked for too: the agent need not know what is saved.
pub async fn secret(request: &Request, app: &AppHandle) -> Reply {
    let usage = || Reply::no("usage: cf secret <NAME> [--field <key>] [--env <VAR>] -- '<command using $VAR>'\n       cf secret --ask <VAR> -- '<command using $VAR>'");
    let Some(split) = request.args.iter().position(|a| a == "--") else { return usage() };
    let (head, command) = (&request.args[..split], request.args[split + 1..].join(" "));
    let mut name = Vec::new();
    let mut field: Option<String> = None;
    let mut var: Option<String> = None;
    let mut asked: Option<String> = None;
    let mut iter = head.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--field" => field = iter.next().cloned(),
            "--env" => var = iter.next().cloned(),
            "--ask" => asked = iter.next().cloned(),
            _ => name.push(arg.clone()),
        }
    }
    let name = name.join(" ");
    if (name.trim().is_empty() && asked.is_none()) || command.trim().is_empty() {
        return usage();
    }
    let place = place::of(app, &request.cwd, &request.session);
    let workspace = place.workspace_id.clone().unwrap_or_default();
    let items = crate::ai_usage::with_conn(|conn| crate::db::keyvault_queries::load_tree(conn, &workspace))
        .and_then(Result::ok)
        .map(|tree| tree.items)
        .unwrap_or_default();

    let (item, var) = if let Some(asked) = asked {
        let wanted = match wanted_from(&asked) {
            Ok(wanted) => wanted,
            Err(error) => return Reply::no(error),
        };
        // One the user saved from this very box in an earlier chat: used from there, not asked again.
        let saved = match wanted.as_slice() {
            [one] if !one.create && !one.typed => items.iter().position(|item| item.kind == "key" && item.subtitle == one.name),
            _ => None,
        };
        match saved {
            Some(at) => (items.into_iter().nth(at).expect("the position just found"), wanted[0].name.clone()),
            None => return ask_and_run(request, app, wanted, &command, &workspace).await,
        }
    } else {
        let var = match var {
            Some(var) if is_env_name(&var) => var,
            Some(var) => return Reply::no(format!("{var} is not a valid environment variable name")),
            None => env_name(&name),
        };
        match pick(items, &name, |item| item.title.as_str()) {
            Ok(item) => (item, var),
            Err(names) if names.is_empty() => {
                let wanted = vec![Wanted { name: var, label: name, create: false, typed: false }];
                return ask_and_run(request, app, wanted, &command, &workspace).await;
            }
            Err(names) => return Reply::no(format!("{name} matches several Llavero entries: {}", names.join(", "))),
        }
    };
    let session = app.state::<crate::keyvault::session::VaultSession>();
    if !session.is_unlocked() {
        vault_locked(app, &item.title, &request.cwd, place.workspace_id.as_deref());
        return Reply::no("the Llavero is locked — ask the user to unlock it in the app, then run this again");
    }

    let mut event = AskEvent::new("secret", format!("«{}» → ${var}", item.title), &request.cwd);
    event.detail = command.clone();
    if let Err(refused) = approve(app, request, &item.id, event).await {
        return refused;
    }

    // Read only now, after the approval — and through the one command that reads a single entry (it
    // checks the Llavero is still unlocked and writes the audit row the Llavero shows).
    let plain = match crate::commands::keyvault_cmd::keyvault_get_item(app.state::<Db>(), app.state::<crate::keyvault::session::VaultSession>(), item.id.clone()) {
        Ok(Some(plain)) => plain,
        Ok(None) => return Reply::no("that Llavero entry is gone"),
        Err(error) if error.contains("locked") => {
            vault_locked(app, &item.title, &request.cwd, place.workspace_id.as_deref());
            return Reply::no("the Llavero locked before the command ran — ask the user to unlock it");
        }
        Err(error) => return Reply::no(error),
    };
    let value = match secret_field(&plain.secret, field.as_deref()) {
        Ok(value) => value,
        Err(error) => return Reply::no(error),
    };
    run_with(&command, &request.cwd, vec![(var, Zeroizing::new(value))]).await
}

/// A value the agent needs and nobody saved: the box asks the user for it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Wanted {
    /// The environment variable the command reads it from.
    pub name: String,
    /// What it is, in the agent's words: «Password of the store account».
    pub label: String,
    /// A password being made up now, for an account the command creates: the box offers to generate it.
    pub create: bool,
    /// The program asks for it itself (`ssh`, `sudo`): handed to its prompt, never to the environment.
    pub typed: bool,
}

/// The most values one box asks for.
const MAX_WANTED: usize = 6;

/// What `--ask` carries: a list of fields as JSON, one of them, or just the variable's name.
fn wanted_from(raw: &str) -> Result<Vec<Wanted>, String> {
    let list = match serde_json::from_str::<Value>(raw.trim()) {
        Ok(Value::Array(list)) => list,
        Ok(one @ (Value::Object(_) | Value::String(_))) => vec![one],
        _ => vec![Value::String(raw.trim().to_string())],
    };
    let mut wanted: Vec<Wanted> = Vec::new();
    for one in &list {
        let text = |key: &str| one.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let flag = |key: &str| one.get(key).and_then(Value::as_bool).unwrap_or(false);
        let name = one.as_str().map_or_else(|| text("env"), |name| name.trim().trim_start_matches('$').to_string());
        if !is_env_name(&name) {
            return Err(format!("«{name}» is not a valid environment variable name"));
        }
        // A program looks these up before anything else: a value under one would change what runs.
        if matches!(name.as_str(), "PATH" | "HOME" | "SHELL" | "IFS" | "ENV" | "BASH_ENV") || name.starts_with("LD_") || name.starts_with("DYLD_") {
            return Err(format!("{name} cannot hold a secret: pick another variable name"));
        }
        if wanted.iter().any(|w| w.name == name) {
            continue;
        }
        let label = text("label").chars().take(120).collect::<String>();
        wanted.push(Wanted { label: if label.is_empty() { name.clone() } else { label }, name, create: flag("create"), typed: flag("typed") });
    }
    if wanted.is_empty() || wanted.len() > MAX_WANTED {
        return Err(format!("ask for between 1 and {MAX_WANTED} values"));
    }
    if wanted.iter().any(|w| w.typed) && !wanted.iter().all(|w| w.typed) {
        return Err("either every value is typed into the program or none is".to_string());
    }
    Ok(wanted)
}

/// The arguments of `cf secret` for a model's `run_with_secret` call — one reading for the MCP server
/// and the app's own agent.
pub(crate) fn secret_args(args: &Value) -> Result<Vec<String>, String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let mut list = Vec::new();
    match args.get("ask") {
        Some(Value::String(raw)) if !raw.trim().is_empty() => list.extend(["--ask".to_string(), raw.trim().to_string()]),
        Some(ask @ (Value::Array(_) | Value::Object(_))) => list.extend(["--ask".to_string(), ask.to_string()]),
        _ if text("entry").is_empty() => return Err("entry or ask is required".to_string()),
        _ => {
            list.push(text("entry"));
            for key in ["field", "env"] {
                if !text(key).is_empty() {
                    list.extend([format!("--{key}"), text(key)]);
                }
            }
        }
    }
    if text("command").is_empty() {
        return Err("command is required".to_string());
    }
    list.extend(["--".to_string(), text("command")]);
    Ok(list)
}

const NOT_GIVEN: &str = "the user did not give it. Do not ask for the value in the chat: say what is missing, or give them the command to run themselves";

/// Asks for what this chat does not hold yet, then runs `command` with it.
///
/// The box shows the exact command, so giving a value approves that command and no other: the next
/// one asks again, unless the chat runs with full permissions. A value never typed is asked for even
/// then — nobody else has it.
async fn ask_and_run(request: &Request, app: &AppHandle, wanted: Vec<Wanted>, command: &str, workspace: &str) -> Reply {
    let scope = super::origin::asking(&request.cwd, &request.session)
        .map(|chat| chat.conversation_id)
        .unwrap_or_else(|| if request.session.is_empty() { request.cwd.clone() } else { request.session.clone() });
    let typed = wanted.iter().any(|w| w.typed);
    let names: Vec<String> = wanted.iter().map(|w| w.name.clone()).collect();
    let claimed = !typed && names.iter().fold(false, |any, name| held::claim(&scope, name) || any);
    // A password being created is a new one even where the name was used before.
    let missing: Vec<Wanted> = wanted.iter().filter(|w| w.typed || w.create || held::get(&scope, &w.name).is_none()).cloned().collect();
    // Asked again with the same command, a created one is the one just made.
    let settled = !typed && held::approved(&scope, &names, command);
    let mut given: Vec<(String, Zeroizing<String>)> = Vec::new();

    if !settled && (!missing.is_empty() || claimed || !has_full_access(&request.session)) {
        let mut event = AskEvent::new("secret", names.iter().map(|n| format!("${n}")).collect::<Vec<_>>().join(", "), &request.cwd).asked_by(request);
        event.detail = command.to_string();
        event.fields = missing.clone();
        event.fresh = true;
        let Some(answer) = ask_user(app, event).await else { return Reply::no(format!("no answer: {NOT_GIVEN}")) };
        if !answer.yes {
            let said = answer.text.trim();
            return Reply::no(if said.is_empty() { NOT_GIVEN.to_string() } else { format!("{NOT_GIVEN}. They said: {said}") });
        }
        if answer.values.len() != missing.len() || answer.values.iter().any(|v| v.is_empty()) {
            return Reply::no(NOT_GIVEN);
        }
        for (field, value) in missing.iter().zip(answer.values) {
            crate::applog::register_secret(&value);
            if !typed && answer.keep != "once" {
                held::put(&scope, &field.name, &value);
            }
            if !typed && answer.keep == "vault" {
                save_to_vault(app, field, &value, workspace);
            }
            given.push((field.name.clone(), value));
        }
        held::approve(&scope, &names, command);
        let _ = app.emit(HELD_EVENT, &scope);
    }

    let mut values = Vec::new();
    for name in &names {
        let value = given.iter().find(|(n, _)| n == name).map(|(_, v)| v.clone()).or_else(|| held::get(&scope, name));
        // Forgotten between the question and here.
        let Some(value) = value else { return Reply::no(NOT_GIVEN) };
        values.push((name.clone(), value));
    }
    if !typed {
        return run_with(command, &request.cwd, values).await;
    }
    let (command, cwd) = (command.to_string(), request.cwd.clone());
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let _stopper = super::typed::StopOnDrop(stop.clone());
    let answers: Vec<_> = values.iter().map(|(_, v)| v.clone()).collect();
    let ran = tokio::task::spawn_blocking(move || super::typed::run(&command, &cwd, crate::shell_env::fresh_path(), answers, &stop)).await;
    match ran {
        Ok(Ok((ok, text))) => finished(ok, text, &values),
        Ok(Err(error)) => Reply::no(error),
        Err(_) => Reply::no("the command could not be followed to its end"),
    }
}

/// Told to every window when what a chat holds changed: the chat's id.
pub(super) const HELD_EVENT: &str = "agentcli:held";

/// Keeps a value typed in the box in the Llavero as well. The chat already holds it, so a Llavero that
/// locked meanwhile loses nothing the user is using — but they are told it was not saved.
fn save_to_vault(app: &AppHandle, field: &Wanted, value: &str, workspace: &str) {
    let session = app.state::<crate::keyvault::session::VaultSession>();
    let saved = if session.is_unlocked() {
        crate::commands::keyvault_cmd::keyvault_create_item(
            app.state::<Db>(),
            session,
            None,
            "key".into(),
            field.label.clone(),
            field.name.clone(),
            String::new(),
            "[]".into(),
            workspace.to_string(),
            json!({ "apiKey": value }),
        )
        .is_ok()
    } else {
        false
    };
    let _ = app.emit("agentcli:secret-saved", json!({ "label": field.label, "saved": saved }));
}

/// Runs `command` with `values` in its environment, and gives back its output without them.
async fn run_with(command: &str, cwd: &str, values: Vec<(String, Zeroizing<String>)>) -> Reply {
    let mut cmd = if cfg!(windows) {
        let mut cmd = crate::proc::command("cmd");
        cmd.arg("/C").arg(command);
        cmd
    } else {
        let mut cmd = crate::proc::command("sh");
        cmd.arg("-c").arg(command);
        cmd
    };
    cmd.current_dir(cwd).stdin(std::process::Stdio::null()).kill_on_drop(true);
    for (name, value) in &values {
        cmd.env(name, value.as_str());
    }
    if let Some(path) = crate::shell_env::fresh_path() {
        cmd.env("PATH", path);
    }
    let output = match tokio::time::timeout(Duration::from_secs(600), cmd.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Reply::no(format!("the command could not start: {error}")),
        Err(_) => return Reply::no("the command ran for 10 minutes and was stopped"),
    };
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    let errors = String::from_utf8_lossy(&output.stderr);
    if !errors.trim().is_empty() {
        if !text.is_empty() && !text.ends_with('\n') {
            text.push('\n');
        }
        text.push_str(&errors);
    }
    if !output.status.success() {
        text.push_str(&format!("\n[exit code {}]", output.status.code().map_or_else(|| "signal".to_string(), |c| c.to_string())));
    }
    finished(output.status.success(), text, &values)
}

/// A command's output as the agent reads it. Scrubbed before it is cut, so a value on the cut is not
/// left in halves — and withheld whole when a value is too short to be told from ordinary text.
fn finished(ok: bool, text: String, values: &[(String, Zeroizing<String>)]) -> Reply {
    let text = if values.iter().any(|(_, v)| v.chars().count() < MIN_SCRUB) {
        "[output withheld: the secret is too short to be removed from it]".to_string()
    } else {
        let values: Vec<String> = values.iter().map(|(_, v)| v.to_string()).collect();
        clip(scrub_values(&text, &values))
    };
    if ok {
        Reply::ok(text.trim_end().to_string())
    } else {
        Reply::no(text.trim().to_string())
    }
}

/// Tells the window an agent was turned away because the Llavero is locked, so the user hears of it
/// where they are instead of only through the agent's reply — which they may not be reading.
fn vault_locked(app: &AppHandle, entry: &str, cwd: &str, workspace_id: Option<&str>) {
    let _ = app.emit("agentcli:vault-locked", json!({ "entry": entry, "cwd": cwd, "workspaceId": workspace_id }));
}

/// Which value of an entry a command gets: the field asked for, or the first a credential of its kind
/// keeps its secret in. Never a TOTP seed — a code generator's seed is the second factor itself.
fn secret_field(secret: &Value, field: Option<&str>) -> Result<String, String> {
    const ORDER: &[&str] =
        &["password", "apiKey", "token", "secretAccessKey", "connectionString", "privateKey", "passphrase", "pin", "secret", "value"];
    let text = |key: &str| secret.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(str::to_string);
    let custom = |key: &str| {
        secret.get("custom").and_then(Value::as_array).and_then(|fields| {
            fields
                .iter()
                .find(|f| f.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(key)))
                .and_then(|f| f.get("value").and_then(Value::as_str))
                .filter(|v| !v.is_empty())
                .map(str::to_string)
        })
    };
    match field {
        Some(key) if key.eq_ignore_ascii_case("totp") => Err("a TOTP seed is never handed to a command".to_string()),
        Some(key) => text(key).or_else(|| custom(key)).ok_or_else(|| format!("that entry has no {key} field")),
        None => ORDER.iter().find_map(|key| text(key)).ok_or_else(|| "that entry has no secret value a command could use (name one with --field)".to_string()),
    }
}

/// `GitHub token` → `GITHUB_TOKEN`.
fn env_name(title: &str) -> String {
    let mut out = String::new();
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_uppercase());
        } else if !out.ends_with('_') && !out.is_empty() {
            out.push('_');
        }
    }
    let out = out.trim_end_matches('_').to_string();
    match out.chars().next() {
        None => "SECRET".to_string(),
        Some(first) if first.is_ascii_digit() => format!("_{out}"),
        Some(_) => out,
    }
}

pub(super) fn is_env_name(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !name.starts_with(|c: char| c.is_ascii_digit())
}

/// The secret as output could carry it: itself, base64 (standard and URL-safe, padded or not),
/// percent-encoded, escaped in a JSON string, in hexadecimal and backwards. One of several lines — a
/// private key — also line by line.
fn forms_of(value: &str) -> Vec<String> {
    let mut forms = vec![value.to_string()];
    for engine in [&base64::engine::general_purpose::STANDARD, &base64::engine::general_purpose::URL_SAFE] {
        let encoded = engine.encode(value);
        forms.push(encoded.trim_end_matches('=').to_string());
        forms.push(encoded);
    }
    forms.push(percent_encoding::utf8_percent_encode(value, percent_encoding::NON_ALPHANUMERIC).to_string());
    if let Ok(quoted) = serde_json::to_string(value) {
        forms.push(quoted[1..quoted.len() - 1].to_string());
    }
    let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
    forms.push(hex.to_uppercase());
    forms.push(hex);
    forms.push(value.chars().rev().collect());
    forms.extend(value.lines().map(str::trim).filter(|line| line.len() >= 16 && *line != value).map(str::to_string));
    forms
}

/// `text` without the base64 that carries one of `secrets` anywhere inside — `user:password` in an
/// `Authorization: Basic` header, which `curl -v` prints. Every run of base64 characters is decoded and
/// looked into, from each of the four places a group can start (it may be glued to what precedes it), so
/// neither the length of the secret nor its place matters: matching the encoded middle of the value
/// needed five characters of it, and a password of four went through (user report, 2026-12-22). A
/// blob broken into lines (`base64`, `openssl`) is read as one.
fn scrub_base64(text: &str, secrets: &[&String]) -> String {
    static BLOB: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"[A-Za-z0-9+/_-]{6,}(?:\r?\n[A-Za-z0-9+/_-]+)*={0,2}").expect("static pattern"));
    if secrets.is_empty() {
        return text.to_string();
    }
    BLOB.replace_all(text, |found: &regex::Captures| {
        let digits: Vec<u8> = found[0].bytes().filter_map(base64_digit).collect();
        let carries = (0..4.min(digits.len())).any(|start| {
            let plain = from_base64_digits(&digits[start..]);
            secrets.iter().any(|secret| plain.windows(secret.len()).any(|part| part == secret.as_bytes()))
        });
        if carries { REDACTED.to_string() } else { found[0].to_string() }
    })
    .into_owned()
}

/// The value of a base64 character, standard or URL-safe.
fn base64_digit(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

/// The whole bytes `digits` carry; a tail that makes no byte is dropped, never an error.
fn from_base64_digits(digits: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(digits.len() * 3 / 4);
    let (mut held, mut bits) = (0u32, 0);
    for digit in digits {
        held = (held << 6 | u32::from(*digit)) & 0xFFFF;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            bytes.push((held >> bits) as u8);
        }
    }
    bytes
}

/// `text` without `values`, in any of their [`forms_of`].
fn scrub_values(text: &str, values: &[String]) -> String {
    scrub(text, &values.iter().flat_map(|v| forms_of(v)).collect::<Vec<_>>())
}

/// `text` with every one of `secrets` (at least [`MIN_SCRUB`] long) replaced, longest first so a
/// secret that contains another is scrubbed whole — and then anything that merely *looks* like a
/// credential (`secret_scan`'s rules: a token a login endpoint just issued, a key in a row), because
/// the rule is that an agent never receives one, not only that it never receives ours.
fn scrub(text: &str, secrets: &[String]) -> String {
    // And whatever a chat holds in memory, in any answer CodeFlow hands a model.
    let kept: Vec<String> = held::values().iter().flat_map(|v| forms_of(v)).collect();
    let mut secrets: Vec<&String> = secrets.iter().chain(&kept).filter(|s| s.chars().count() >= MIN_SCRUB).collect();
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    secrets.dedup();
    let mut out = scrub_base64(text, &secrets);
    for secret in secrets {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), REDACTED);
        }
    }
    crate::secret_scan::redact(&out).0
}

fn clip(mut text: String) -> String {
    if text.len() > MAX_OUTPUT {
        let mut cut = MAX_OUTPUT;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n[… output cut at 1 MB]");
    }
    text
}

// --------------------------------------------------------------------------------------------- db

/// Rows `cf db` returns when not told otherwise, and the most it will. Fifty: every row is tokens a
/// model pays for, and a question about data is answered with an aggregate, not a dump.
const DEFAULT_ROWS: u32 = 50;
const MAX_ROWS: u32 = 5_000;
/// The widest a cell is printed; the rest of a long value is cut with an ellipsis.
const CELL_MAX: usize = 80;
/// A whole-schema listing longer than this becomes the table names alone, and the agent asks for
/// the tables it needs one by one.
const SCHEMA_MAX: usize = 16_000;
/// How long a schema read is reused: the catalog rarely changes between two questions, and reading
/// it is the slow part of answering one. A write through `db` drops the connection's entries.
const SCHEMA_FRESH: Duration = Duration::from_secs(600);

/// Schema answers by connection, its spec's last change, database, schema and table.
static SCHEMAS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, String)>>> =
    std::sync::LazyLock::new(Default::default);

fn forget_schemas(connection_id: &str) {
    if let Ok(mut held) = SCHEMAS.lock() {
        held.retain(|key, _| !key.starts_with(&format!("{connection_id}|")));
    }
}

/// The schema as a model reads it cheapest: one line per table, its columns comma-separated with
/// their marks and where each foreign key points (`~` for a relation guessed from a name).
pub(crate) fn compact_schema(diagram: &crate::datasource::DbSchemaDiagram) -> String {
    let qualified = |schema: &Option<String>, name: &str| match schema {
        Some(s) => format!("{s}.{name}"),
        None => name.to_string(),
    };
    let mut out = String::new();
    for table in &diagram.tables {
        let columns: Vec<String> = table
            .columns
            .iter()
            .map(|c| {
                let mut text = format!("{} {}", c.name, c.data_type);
                if c.primary_key {
                    text.push_str(" PK");
                }
                if let Some(edge) = diagram.edges.iter().find(|e| e.from_table == table.name && e.from_schema == table.schema && e.from_column == c.name) {
                    text.push_str(&format!(" {}→{}.{}", if edge.inferred { "~" } else { "" }, edge.to_table, edge.to_column));
                }
                if !c.nullable && !c.primary_key {
                    text.push_str(" NN");
                }
                text
            })
            .collect();
        let rows = table.row_estimate.map(|n| format!(" ~{n} rows")).unwrap_or_default();
        out.push_str(&format!("{}{rows}: {}\n", qualified(&table.schema, &table.name), columns.join(", ")));
    }
    for note in &diagram.notes {
        out.push_str(&format!("note: {note}\n"));
    }
    out
}
/// How long a model's statement may run before CodeFlow stops it on the server: a read (which runs
/// without asking — a heavy one must not hold a production server) and a write the user approved.
const READ_LIMIT: Duration = Duration::from_secs(30);
const WRITE_LIMIT: Duration = Duration::from_secs(120);

/// What the user lets a model do on one connection — «Acceso de IA» in its options, saved in the
/// spec as `ai_access`. Absent (or anything else) is [`AiAccess::None`]: a connection made before the
/// setting existed stays closed to every model until the user opens it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AiAccess {
    None,
    /// Reads, run without asking — on a session opened read-only, so the driver refuses a write
    /// whatever the statement looks like.
    Read,
    /// Reads as above; every write shown to the user verbatim and run only once approved.
    Write,
}

impl AiAccess {
    pub(crate) fn of_spec(spec: &str) -> Self {
        let parsed: Value = serde_json::from_str(spec).unwrap_or(Value::Null);
        match parsed.get("ai_access").and_then(Value::as_str) {
            Some("read") => AiAccess::Read,
            Some("write") => AiAccess::Write,
            _ => AiAccess::None,
        }
    }

    fn label(self) -> &'static str {
        match self {
            AiAccess::None => "closed",
            AiAccess::Read => "read only",
            AiAccess::Write => "read and write (each write approved by the user)",
        }
    }
}

/// The saved connections of the run's workspace and the global ones, with what a model may do on each.
fn connections_here(app: &AppHandle, request: &Request) -> Vec<(crate::db::models::DbConnectionRow, AiAccess)> {
    let place = place::of(app, &request.cwd, &request.session);
    let workspace = place.workspace_id.unwrap_or_default();
    crate::ai_usage::with_conn(|conn| crate::db::datasource_queries::load_tree(conn, &workspace))
        .and_then(Result::ok)
        .map(|tree| tree.connections)
        .unwrap_or_default()
        .into_iter()
        .map(|row| {
            let access = AiAccess::of_spec(&row.spec);
            (row, access)
        })
        .collect()
}

/// The connection named `name`, with what the model may do on it — or the reply that says why not.
///
/// A connection closed to AI («Sin acceso») is closed: not read after an approval, not read in
/// «Completo». It used to be readable once the user said yes — and «Completo» answers every question
/// yes without asking, so a connection the settings said no chat could see was read silently (user
/// report, 2026-11-18). The setting's own words are «los chats y agentes no ven ni usan esta conexión».
async fn usable(app: &AppHandle, request: &Request, name: &str) -> Result<(crate::db::models::DbConnectionRow, AiAccess), Reply> {
    let (open, closed): (Vec<_>, Vec<_>) = connections_here(app, request).into_iter().partition(|(_, access)| *access != AiAccess::None);
    match pick(open, name, |(row, _)| row.name.as_str()) {
        Ok(found) => Ok(found),
        Err(names) if names.is_empty() => {
            // Named outright by the user, most likely: say it is closed and how to open it, rather
            // than "no such connection", which would send the model looking for another way in.
            if closed.iter().any(|(row, _)| row.name.eq_ignore_ascii_case(name.trim())) {
                return Err(Reply::no(format!(
                    "{name} is closed to AI (Acceso de IA: Sin acceso) and cannot be read or written from here, by any means. \
                     Tell the user; they can open it in Base de datos › Opciones › Acceso de IA."
                )));
            }
            Err(Reply::no(format!("no database connection named {name} open to AI here — db_connections lists them")))
        }
        Err(names) => Err(Reply::no(format!("{name} matches several connections: {}", names.join(", ")))),
    }
}

/// `cf dbs`: the connections a model may use here, and how many it may not.
pub fn dbs(request: &Request, app: &AppHandle) -> Reply {
    let all = connections_here(app, request);
    if all.is_empty() {
        return Reply::ok("No saved database connections in this workspace.");
    }
    let (open, closed): (Vec<_>, Vec<_>) = all.into_iter().partition(|(_, access)| *access != AiAccess::None);
    let mut out = String::new();
    if !open.is_empty() {
        out.push_str("Connections open to AI (name · engine · environment · database · access):\n");
        for (row, access) in &open {
            let spec: Value = serde_json::from_str(&row.spec).unwrap_or(Value::Null);
            let field = |key: &str| spec.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).unwrap_or("—").to_string();
            let read_only = if spec.get("read_only").and_then(Value::as_bool).unwrap_or(false) { " · the connection itself is read-only" } else { "" };
            out.push_str(&format!("- {} · {} · {} · {} · {}{read_only}\n", row.name, row.kind, field("environment"), field("database"), access.label()));
        }
    }
    // The closed ones counted, never named: «no ven» means not seen.
    if !closed.is_empty() {
        out.push_str(&format!(
            "{} more connection(s) are closed to AI and cannot be used; the user can open one in Base de datos › Opciones › Acceso de IA.\n",
            closed.len()
        ));
    }
    Reply::ok(out.trim_end().to_string())
}

/// `cf dbschema <connection> [--database D] [--schema S] [table]`: the tables, columns, keys and
/// relationships — read by CodeFlow's own driver on a read-only session, no approval needed.
pub async fn dbschema(request: &Request, app: &AppHandle) -> Reply {
    let usage = || Reply::no("usage: cf dbschema <connection> [--database D] [--schema S] [table]");
    let mut args = request.args.clone();
    let mut take = |flag: &str| -> Option<String> {
        let at = args.iter().position(|a| a == flag)?;
        let value = args.get(at + 1).cloned();
        args.drain(at..(at + 2).min(args.len()));
        value.filter(|v| !v.trim().is_empty())
    };
    let database = take("--database");
    let schema = take("--schema");
    let Some((name, rest)) = args.split_first() else { return usage() };
    let table = rest.first().map(|t| t.trim().to_string()).filter(|t| !t.is_empty());
    let (row, _) = match usable(app, request, name).await {
        Ok(found) => found,
        Err(refused) => return refused,
    };
    let key = format!("{}|{}|{}|{}|{}", row.id, row.updated_at, database.as_deref().unwrap_or(""), schema.as_deref().unwrap_or(""), table.as_deref().unwrap_or("").to_lowercase());
    if let Some(text) = SCHEMAS.lock().ok().and_then(|held| held.get(&key).filter(|(at, _)| at.elapsed() < SCHEMA_FRESH).map(|(_, text)| text.clone())) {
        return Reply::ok(text);
    }
    let mut config = match crate::commands::db_cmd::resolve_config(&app.state::<Db>(), &row.id) {
        Ok(config) => config,
        Err(error) => return Reply::no(error),
    };
    config.read_only = true;
    let registry = app.state::<crate::datasource::DbRegistry>();
    let session = match registry.session_in(&config, database.as_deref(), crate::datasource::DbLane::Ai).await {
        Ok(session) => session,
        Err(error) => return Reply::no(error),
    };
    let node = crate::datasource::DbNodeRef {
        kind: if schema.is_some() { crate::datasource::DbNodeKind::Schema } else { crate::datasource::DbNodeKind::Database },
        database: database.clone(),
        schema: schema.clone(),
        name: schema.clone().or_else(|| database.clone()),
    };
    let filter = crate::datasource::DiagramFilter::for_schema(&config, node.schema());
    let mut diagram = match tokio::time::timeout(READ_LIMIT, session.schema_diagram(&node, &filter)).await {
        Ok(Ok(diagram)) => diagram,
        Ok(Err(error)) => return Reply::no(error),
        Err(_) => {
            session.cancel_running().await;
            let key = crate::datasource::DbRegistry::session_key_in(&config.id, database.as_deref(), crate::datasource::DbLane::Ai);
            let _ = let_go(&registry, &key, &session, config.kind, None);
            return Reply::no(format!("reading the catalog took over {} s — ask for one schema or one table", READ_LIMIT.as_secs()));
        }
    };
    let scope = match (diagram.database.as_deref(), diagram.schema.as_deref()) {
        (Some(db), Some(s)) => format!("database {db}, schema {s}"),
        (Some(db), None) => format!("database {db}"),
        (None, Some(s)) => format!("schema {s}"),
        (None, None) => "the connection's default database".to_string(),
    };
    if let Some(wanted) = &table {
        let wanted = wanted.to_lowercase();
        let matches = |schema: &Option<String>, name: &str| {
            let name = name.to_lowercase();
            name == wanted || schema.as_ref().is_some_and(|s| format!("{}.{name}", s.to_lowercase()) == wanted)
        };
        let all: Vec<String> = diagram.tables.iter().map(|t| t.name.clone()).collect();
        diagram.tables.retain(|t| matches(&t.schema, &t.name));
        if diagram.tables.is_empty() {
            return Reply::no(format!("no table {wanted} in {scope}. Tables: {}", all.join(", ")));
        }
        diagram.edges.retain(|e| matches(&e.from_schema, &e.from_table) || matches(&e.to_schema, &e.to_table));
    }
    let mut text = compact_schema(&diagram);
    if table.is_none() && text.len() > SCHEMA_MAX {
        let names: Vec<String> = diagram
            .tables
            .iter()
            .map(|t| match &t.schema {
                Some(s) => format!("{s}.{} ({} columns)", t.name, t.columns.len()),
                None => format!("{} ({} columns)", t.name, t.columns.len()),
            })
            .collect();
        text = format!("{} tables — too many to show whole; ask for one by name:\n{}", names.len(), names.join("\n"));
    }
    let text = clip(scrub(&format!("{} · {scope}\n{text}", config.engine_label()), &[]));
    if let Ok(mut held) = SCHEMAS.lock() {
        held.insert(key, (std::time::Instant::now(), text.clone()));
    }
    Reply::ok(text)
}

/// `cf db <connection> [--read|--write] [--max-rows N] <SQL>`: the statement on a saved connection
/// the user opened to AI, as text tables. A read runs at once on a read-only session; a write needs
/// «Lectura y escritura» and the user's approval of the exact statement, every time.
pub async fn db(request: &Request, app: &AppHandle) -> Reply {
    let usage = || Reply::no("usage: cf db <connection> [--read|--write] [--max-rows N] <SQL>");
    let mut args = request.args.clone();
    let mut max_rows = DEFAULT_ROWS;
    if let Some(at) = args.iter().position(|a| a == "--max-rows") {
        let Some(n) = args.get(at + 1).and_then(|n| n.parse::<u32>().ok()) else { return usage() };
        max_rows = n.clamp(1, MAX_ROWS);
        args.drain(at..at + 2);
    }
    let mut flag = |name: &str| match args.iter().position(|a| a == name) {
        Some(at) => {
            args.remove(at);
            true
        }
        None => false,
    };
    let only_read = flag("--read");
    flag("--write");
    let Some((name, sql)) = args.split_first() else { return usage() };
    let sql = sql.join(" ");
    if sql.trim().is_empty() {
        return usage();
    }
    let (row, access) = match usable(app, request, name).await {
        Ok(found) => found,
        Err(refused) => return refused,
    };
    let mut config = match crate::commands::db_cmd::resolve_config(&app.state::<Db>(), &row.id) {
        Ok(config) => config,
        Err(error) => return Reply::no(error),
    };
    let writes = crate::datasource::export_refusal(config.kind, &sql).is_some();
    if writes {
        if only_read {
            return Reply::no("This statement changes data, and db_read only reads. Use db_write: the user approves it first.");
        }
        if access != AiAccess::Write {
            return Reply::no(format!("«{}» is open to AI for reading only. Writing needs «Lectura y escritura» in its Acceso de IA.", row.name));
        }
        if config.read_only {
            return Reply::no(format!("«{}» is a read-only connection: it refuses every write.", row.name));
        }
        let production = config.environment.eq_ignore_ascii_case("prod") || config.environment.eq_ignore_ascii_case("production");
        let what = if production { "changes data on PRODUCTION" } else { "changes data" };
        let mut event = AskEvent::new("db", format!("«{}» — {what}", row.name), &request.cwd);
        event.detail = sql.clone();
        // A write is asked every time: one click must not approve the next statement unseen.
        event.always = false;
        if let Err(refused) = approve(app, request, &row.id, event).await {
            return refused;
        }
    } else {
        // What makes a read a read is the driver, not the statement's first word: the session is
        // opened read-only, so whatever slips past the classifier is refused before it is sent.
        config.read_only = true;
    }

    // A read goes to the connection's shared AI session (`DbLane::Ai`), opened read-only once and
    // reused, instead of a connect per statement. A write keeps a session of its own, closed when
    // it is done: each is approved one by one and rare, and a write-capable session left open and
    // shared would outlive the approval it was opened under.
    let registry = app.state::<crate::datasource::DbRegistry>();
    let shared = (!writes).then(|| crate::datasource::DbRegistry::session_key_in(&config.id, None, crate::datasource::DbLane::Ai));
    let opened = match &shared {
        Some(_) => registry.session_in(&config, None, crate::datasource::DbLane::Ai).await,
        None => {
            let tag = format!("agentcli-{}", uuid::Uuid::new_v4());
            crate::datasource::Session::open_tagged(&config, None, &tag).await.map(std::sync::Arc::new)
        }
    };
    let session = match opened {
        Ok(session) => session,
        Err(error) => return Reply::no(error),
    };
    let context = crate::datasource::DbExecContext { database: None, schema: None, max_rows };
    let limit = if writes { WRITE_LIMIT } else { READ_LIMIT };
    let started = std::time::Instant::now();
    let outcome = match tokio::time::timeout(limit, session.execute(&sql, &context)).await {
        Ok(outcome) => {
            if let (Some(key), Ok(result)) = (&shared, &outcome) {
                let _ = let_go(&registry, key, &session, config.kind, Some(&result.results));
            }
            outcome
        }
        Err(_) => {
            // Dropping the call stops waiting; this stops the statement on the server too, where the
            // engine can (Postgres, MySQL, IRIS, Oracle, SQLite, JDBC).
            session.cancel_running().await;
            if let Some(key) = &shared {
                let _ = let_go(&registry, key, &session, config.kind, None);
            }
            Err(format!(
                "stopped after {} s: the statement ran too long and was cancelled on the server. Narrow it — a WHERE on an indexed column, a LIMIT, a COUNT instead of the rows — and try again.",
                limit.as_secs()
            ))
        }
    };
    let elapsed = started.elapsed().as_millis() as i64;
    let reply = match &outcome {
        Ok(result) => {
            let failed = result.results.iter().any(|r| r.error.is_some());
            let text = scrub(&result.results.iter().map(render_statement).collect::<Vec<_>>().join("\n\n"), &[]);
            if failed {
                Reply::no(text)
            } else {
                Reply::ok(text)
            }
        }
        Err(error) => Reply::no(error.clone()),
    };
    let (rows, error) = match &outcome {
        Ok(result) => (
            result.results.iter().map(|r| r.rows_affected.unwrap_or(r.rows.len() as i64)).sum(),
            result.results.iter().find_map(|r| r.error.clone()).unwrap_or_default(),
        ),
        Err(error) => (0, error.clone()),
    };
    record(app, request, &row, &sql, elapsed, rows, &error);
    if writes {
        // It may have changed the tables: the next schema question reads them again.
        forget_schemas(&row.id);
    }
    reply
}

/// Drops the shared AI session from the registry when it is unfit for the next question, so the
/// next one opens afresh — `true` when it did. `results` is what the statement returned; `None` is
/// a call abandoned on its timeout.
///
/// Callers already holding it keep it: [`Session::poison`](crate::datasource::Session::poison) is
/// what tells them, on the engines whose socket an abandoned answer leaves out of step.
fn let_go(
    registry: &crate::datasource::DbRegistry,
    key: &str,
    session: &std::sync::Arc<crate::datasource::Session>,
    kind: crate::datasource::DbKind,
    results: Option<&[crate::datasource::DbStatementResult]>,
) -> bool {
    if !unfit_to_share(kind, results) {
        return false;
    }
    if session.poisoned_by_cancel() && results.is_none() {
        session.poison();
    }
    registry.forget_this(key, session);
    true
}

/// [`let_go`]'s decision, free of the session and the registry.
///
/// Two ways a shared session is unfit. A call abandoned on its timeout: on SQL Server and MySQL the
/// socket is left mid-answer, and elsewhere what the statement left behind (a `BEGIN` before the
/// slow part) is unknown — a reconnect is the cheap way to be sure. And a read that left a
/// transaction open (`BEGIN; SELECT …`): it closed with the connection when each statement had its
/// own, and on a shared one it would hold its locks and snapshot for every later question.
fn unfit_to_share(kind: crate::datasource::DbKind, results: Option<&[crate::datasource::DbStatementResult]>) -> bool {
    use crate::datasource::DbTransactionState;
    match results {
        None => true,
        Some(results) => crate::datasource::next_transaction_state(kind, DbTransactionState::None, results) != DbTransactionState::None,
    }
}

/// What a model ran, in the connection's query history and marked as the AI's — where the user
/// already looks for what ran against a server — and the window told to show it.
fn record(app: &AppHandle, request: &Request, row: &crate::db::models::DbConnectionRow, sql: &str, duration_ms: i64, row_count: i64, error: &str) {
    let Some(workspace) = place::of(app, &request.cwd, &request.session).workspace_id.filter(|ws| !ws.is_empty()) else { return };
    let spec: Value = serde_json::from_str(&row.spec).unwrap_or(Value::Null);
    let entry = crate::db::models::DbQueryHistoryEntry {
        id: String::new(),
        workspace_id: workspace,
        connection_id: row.id.clone(),
        connection_name: row.name.clone(),
        statement: sql.to_string(),
        database_name: spec.get("database").and_then(Value::as_str).unwrap_or_default().to_string(),
        duration_ms,
        row_count,
        error: error.to_string(),
        ran_at: String::new(),
        source: "ai".to_string(),
    };
    if crate::ai_usage::with_conn(|conn| crate::db::datasource_queries::add_history(conn, &entry).is_ok()) == Some(true) {
        let _ = app.emit("db:history-changed", ());
    }
}

/// One statement's result as text: an aligned table, the documents of a document store, the rows it
/// changed, what the server said.
fn render_statement(result: &crate::datasource::DbStatementResult) -> String {
    if let Some(error) = &result.error {
        return format!("error: {error}");
    }
    let mut out = Vec::new();
    if !result.columns.is_empty() {
        let cell = |value: &Option<String>| match value {
            None => "NULL".to_string(),
            Some(text) => {
                let flat = text.replace(['\n', '\r', '\t'], " ");
                if flat.chars().count() > CELL_MAX { format!("{}…", flat.chars().take(CELL_MAX - 1).collect::<String>()) } else { flat }
            }
        };
        let header: Vec<String> = result.columns.iter().map(|c| c.name.clone()).collect();
        let rows: Vec<Vec<String>> = result.rows.iter().map(|row| row.iter().map(cell).collect()).collect();
        let widths: Vec<usize> = (0..header.len())
            .map(|i| rows.iter().map(|r| r.get(i).map_or(0, |c| c.chars().count())).chain([header[i].chars().count()]).max().unwrap_or(0))
            .collect();
        let line = |cells: &[String]| {
            cells.iter().enumerate().map(|(i, c)| format!("{c:<width$}", width = widths.get(i).copied().unwrap_or(0))).collect::<Vec<_>>().join("  ").trim_end().to_string()
        };
        out.push(line(&header));
        out.push(widths.iter().map(|w| "-".repeat(*w)).collect::<Vec<_>>().join("  "));
        out.extend(rows.iter().map(|r| line(r)));
        let count = result.rows.len();
        out.push(format!("({count} row{}{})", if count == 1 { "" } else { "s" }, if result.truncated { ", more not shown" } else { "" }));
    }
    out.extend(result.documents.iter().cloned());
    if let Some(affected) = result.rows_affected.filter(|_| result.columns.is_empty()) {
        out.push(format!("{affected} row{} affected", if affected == 1 { "" } else { "s" }));
    }
    out.extend(result.messages.iter().cloned());
    if out.is_empty() {
        out.push("done".to_string());
    }
    out.join("\n")
}

// ------------------------------------------------------------------------------------------- http

/// Headers that carry credentials, never shown to the agent whatever the scrub catches.
const SECRET_HEADERS: &[&str] = &["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "api-key"];

/// A saved request a verb names, and the environment it is to be resolved in.
struct Saved {
    workspace: String,
    path: String,
    saved: crate::db::models::ApiRequestRow,
    environment_id: String,
    environment_label: String,
}

/// The saved request `cf <verb> <request> [--env <environment>]` names in this folder's workspace —
/// shared by `http` (send it) and `curl` (write it out). `Err` is the reply to give instead.
fn saved_request(request: &Request, app: &AppHandle, verb: &str) -> Result<Saved, Reply> {
    let usage = || Reply::no(format!("usage: cf {verb} <collection/folder/request or request name> [--env <environment>]"));
    let mut args = request.args.clone();
    let mut env: Option<String> = None;
    if let Some(at) = args.iter().position(|a| a == "--env") {
        let Some(name) = args.get(at + 1).cloned() else { return Err(usage()) };
        env = Some(name);
        args.drain(at..at + 2);
    }
    let wanted = args.join(" ");
    if wanted.trim().is_empty() {
        return Err(usage());
    }
    let place = place::of(app, &request.cwd, &request.session);
    let Some(workspace) = place.workspace_id.clone() else { return Err(Reply::no("this folder is not in a project of any workspace")) };
    let (tree, environments) = match crate::ai_usage::with_conn(|conn| {
        Ok::<_, rusqlite::Error>((crate::db::api_queries::load_tree(conn, &workspace)?, crate::db::api_queries::list_environments(conn, &workspace)?))
    }) {
        Some(Ok(found)) => found,
        _ => return Err(Reply::no("the API client's requests could not be read")),
    };

    let paths: Vec<(String, crate::db::models::ApiRequestRow)> = tree.requests.iter().map(|r| (request_path(&tree, r), r.clone())).collect();
    let normal = |path: &str| path.split('/').map(str::trim).filter(|p| !p.is_empty()).collect::<Vec<_>>().join("/");
    let found = pick(paths.clone(), &normal(&wanted), |(path, _)| path.as_str()).or_else(|by_path| {
        if by_path.is_empty() { pick(paths, wanted.trim(), |(_, r)| r.name.as_str()) } else { Err(by_path) }
    });
    let (path, saved) = match found {
        Ok(found) => found,
        Err(names) if names.is_empty() => return Err(Reply::no(format!("no saved request named {wanted} in this workspace's API client"))),
        Err(names) => return Err(Reply::no(format!("{wanted} matches several requests: {}", names.join(", ")))),
    };
    if !saved.protocol.is_empty() && !saved.protocol.eq_ignore_ascii_case("http") {
        return Err(Reply::no(format!("{path} is a {} request; cf {verb} takes HTTP ones", saved.protocol)));
    }
    let (environment_id, environment_label) = match env.as_deref() {
        None => (String::new(), "the API client's active environment".to_string()),
        Some(name) if name.eq_ignore_ascii_case("none") => ("none".to_string(), "no environment".to_string()),
        Some(name) => match pick(environments.into_iter().filter(|e| !e.is_global).collect(), name, |e| e.name.as_str()) {
            Ok(found) => (found.id, format!("environment {}", found.name)),
            Err(names) if names.is_empty() => return Err(Reply::no(format!("no environment named {name}"))),
            Err(names) => return Err(Reply::no(format!("{name} matches several environments: {}", names.join(", ")))),
        },
    };
    Ok(Saved { workspace, path, saved, environment_id, environment_label })
}

/// `cf curl <request> [--env <environment>]`: a saved request as one complete curl line — resolved as
/// the API client resolves it (environment, variables, inherited auth), nothing sent, so it needs no
/// approval. Every secret is a `$CF_SECRET_n` placeholder: the line shows what the request is; it is
/// run with `cf http`, where the app puts the values back without the agent ever reading them.
pub async fn curl(request: &Request, app: &AppHandle) -> Reply {
    let Saved { workspace, path, saved, environment_id, environment_label } = match saved_request(request, app, "curl") {
        Ok(found) => found,
        Err(reply) => return reply,
    };
    let payload = json!({ "workspaceId": workspace, "requestId": saved.id, "environmentId": environment_id, "variables": {} });
    let answer = match crate::flows::bridge::ask(app, "api.curl", payload, Duration::from_secs(60), tokio_util::sync::CancellationToken::new()).await {
        Ok(answer) => answer,
        Err(error) => return Reply::no(error),
    };
    let line = answer.get("curl").and_then(Value::as_str).unwrap_or_default();
    if line.trim().is_empty() {
        return Reply::no(format!("{path} could not be written as curl"));
    }
    let secrets = crate::db::api_secrets::stored_secrets(&app.state::<Db>());
    let mut text = format!("# {path} ({environment_label})\n{}", mask_curl(line, &secrets));
    if answer.get("scripted").and_then(Value::as_bool).unwrap_or(false) {
        text.push_str("\n# Its pre-request script did not run here (it may sign or log in): cf http sends it with the script.");
    }
    Reply::ok(text)
}

/// A curl line with every secret as a `$CF_SECRET_n` placeholder: the values the app keeps, the
/// credential headers' values whatever they hold, and what the secret scan recognises.
fn mask_curl(line: &str, secrets: &[String]) -> String {
    let mut secrets: Vec<&String> = secrets.iter().filter(|s| s.chars().count() >= MIN_SCRUB).collect();
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    secrets.dedup();
    let mut out = line.to_string();
    let mut n = 0;
    for secret in secrets {
        if out.contains(secret.as_str()) {
            n += 1;
            out = out.replace(secret.as_str(), &format!("$CF_SECRET_{n}"));
        }
    }
    // `--header 'Authorization: Bearer …'` and the like: the value goes whatever it is.
    let masked: Vec<String> = out
        .split('\n')
        .map(|row| {
            let lower = row.to_ascii_lowercase();
            let Some(header) = SECRET_HEADERS.iter().find(|h| lower.contains(&format!("'{h}:")) || lower.contains(&format!("\"{h}:"))) else {
                return row.to_string();
            };
            let at = lower.find(&format!("{header}:")).unwrap_or(0) + header.len() + 1;
            let close = row[at..].find(['\'', '"']).map_or(row.len(), |i| at + i);
            if row[at..close].contains("$CF_SECRET_") {
                return row.to_string();
            }
            n += 1;
            format!("{} $CF_SECRET_{n}{}", &row[..at], &row[close..])
        })
        .collect();
    crate::secret_scan::redact(&masked.join("\n")).0
}

/// `cf http <request> [--env <environment>]`: a request saved in the API client, sent the way the API
/// client sends it — its environment, inherited auth and trusted scripts — and its answer.
pub async fn http(request: &Request, app: &AppHandle) -> Reply {
    let Saved { workspace, path, saved, environment_id, environment_label } = match saved_request(request, app, "http") {
        Ok(found) => found,
        Err(reply) => return reply,
    };

    let mut event = AskEvent::new("http", format!("«{path}»"), &request.cwd);
    // The saved URL as written — `{{variables}}` and all. The resolved one may carry a key in its
    // query string, and this is the line the user approves, not one the agent reads back.
    event.detail = format!("{} {}\n({environment_label})", saved.method.to_uppercase(), saved.url);
    event.always = true;
    if let Err(refused) = approve(app, request, &format!("{}|{environment_id}", saved.id), event).await {
        return refused;
    }

    let payload = json!({ "workspaceId": workspace, "requestId": saved.id, "environmentId": environment_id, "variables": {} });
    let answer = crate::flows::bridge::ask(app, "api.request", payload, Duration::from_secs(300), tokio_util::sync::CancellationToken::new()).await;
    let answer = match answer {
        Ok(answer) => answer,
        Err(error) => return Reply::no(error),
    };
    let secrets = crate::db::api_secrets::stored_secrets(&app.state::<Db>());
    let (ok, text) = render_response(&answer, &saved.url);
    let text = scrub(&text, &secrets);
    if ok {
        Reply::ok(text)
    } else {
        Reply::no(text)
    }
}

/// `Collection/Folder/Sub/Request`, as the API client's sidebar names it.
pub(crate) fn request_path(tree: &crate::db::models::ApiTree, request: &crate::db::models::ApiRequestRow) -> String {
    let mut parts = vec![request.name.clone()];
    let mut folder = request.folder_id.clone();
    let mut guard = 0;
    while let Some(id) = folder {
        guard += 1;
        let Some(found) = tree.folders.iter().find(|f| f.id == id).filter(|_| guard < 64) else { break };
        parts.push(found.name.clone());
        folder = found.parent_id.clone();
    }
    if let Some(collection) = tree.collections.iter().find(|c| c.id == request.collection_id) {
        parts.push(collection.name.clone());
    }
    parts.reverse();
    parts.iter().map(|p| p.trim()).collect::<Vec<_>>().join("/")
}

/// The answer `runSavedRequest` gave, as text: status, headers (no credentials), body. `ok` is a 2xx
/// or 3xx with every test passing.
fn render_response(answer: &Value, saved_url: &str) -> (bool, String) {
    let status = answer.get("status").and_then(Value::as_u64).unwrap_or(0);
    let status_text = answer.get("statusText").and_then(Value::as_str).unwrap_or_default();
    let method = answer.get("method").and_then(Value::as_str).unwrap_or_default();
    let ms = answer.get("durationMs").and_then(Value::as_u64).unwrap_or(0);
    let mut out = vec![format!("{method} {saved_url}"), format!("HTTP {status} {status_text} · {ms} ms")];
    if let Some(interrupted) = answer.get("interrupted").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        out.push(format!("interrupted: {interrupted}"));
    }
    if let Some(headers) = answer.get("headers").and_then(Value::as_object) {
        for (name, value) in headers {
            if SECRET_HEADERS.contains(&name.to_ascii_lowercase().as_str()) {
                continue;
            }
            out.push(format!("{name}: {}", value.as_str().unwrap_or_default()));
        }
    }
    out.push(String::new());
    let body = match answer.get("body") {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => match answer.get("bodyBase64").and_then(Value::as_str) {
            Some(raw) => format!("[binary body, {} bytes]", answer.get("sizeBytes").and_then(Value::as_u64).unwrap_or(raw.len() as u64 * 3 / 4)),
            None => String::new(),
        },
        Some(json) => serde_json::to_string_pretty(json).unwrap_or_default(),
    };
    out.push(clip(body));
    let failed_tests = answer.get("testsFailed").and_then(Value::as_u64).unwrap_or(0);
    if let Some(tests) = answer.get("tests").and_then(Value::as_array).filter(|t| !t.is_empty()) {
        out.push(String::new());
        for test in tests {
            let passed = test.get("passed").and_then(Value::as_bool).unwrap_or(false);
            let name = test.get("name").and_then(Value::as_str).unwrap_or_default();
            out.push(format!("{} {name}", if passed { "✓" } else { "✗" }));
        }
    }
    let ok = (200..400).contains(&status) && failed_tests == 0;
    (ok, out.join("\n"))
}

/// The engines `db_connection_create` makes, and the TLS each starts with when the call does not say
/// (the frontend's `DB_ENGINES[].defaultSsl`). JDBC is not here: it needs a driver picked in the
/// app, which a model cannot see.
const CREATABLE: &[(&str, &str)] = &[
    ("postgres", "disable"),
    ("supabase", "verify_full"),
    ("sqlserver", "require"),
    ("mysql", "disable"),
    ("mariadb", "disable"),
    ("mongodb", "disable"),
    ("redis", "disable"),
    ("iris", "disable"),
    ("oracle", "disable"),
    ("sqlite", "disable"),
];

/// A connection a model asked for, checked and ready to save: what goes in the row, and the lines
/// the user approves.
#[derive(Debug)]
struct NewConnection {
    name: String,
    group: String,
    kind: String,
    spec: Value,
    summary: Vec<String>,
    needs_password: bool,
}

/// Reads a `db_connection_create` call. Never takes a credential: a password, a secret, a token or a
/// URL (which can carry one) is refused outright, so the model has no way to put one in the spec —
/// the password is typed by the user in the app and goes to the keychain, like every other.
fn plan_connection(args: &Value) -> Result<NewConnection, String> {
    let Some(fields) = args.as_object() else { return Err("the connection must be a JSON object".into()) };
    for key in fields.keys() {
        let lower = key.to_lowercase();
        if ["password", "secret", "token", "pass", "pwd", "key", "url", "uri", "connection_string"].iter().any(|bad| lower == *bad || lower.ends_with(&format!("_{bad}"))) {
            return Err(format!(
                "{key} is not accepted: a connection is created without any credential. The user types the password in CodeFlow (Base de datos › the connection › Contraseña), where it goes to the keychain."
            ));
        }
    }
    let text = |key: &str| fields.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let name = text("name");
    if name.is_empty() {
        return Err("name is required".into());
    }
    let kind = text("engine").to_lowercase();
    let Some((_, default_ssl)) = CREATABLE.iter().find(|(k, _)| *k == kind) else {
        let known: Vec<&str> = CREATABLE.iter().map(|(k, _)| *k).collect();
        return Err(format!("engine must be one of {} (JDBC drivers are added in the app)", known.join(", ")));
    };
    let parsed_kind: crate::datasource::DbKind = serde_json::from_value(Value::String(kind.clone())).map_err(|_| format!("unknown engine {kind}"))?;
    let file = kind == "sqlite";
    let host = text("host");
    if !file && host.is_empty() {
        return Err("host is required".into());
    }
    if host.contains("://") || host.contains('@') {
        return Err("host is the server's name or address only, without scheme or user".into());
    }
    let port = match fields.get("port") {
        None | Some(Value::Null) => 0,
        Some(Value::Number(n)) => n.as_u64().filter(|p| *p <= u16::MAX as u64).ok_or("port must be 1–65535")? as u16,
        Some(Value::String(s)) if s.trim().is_empty() => 0,
        Some(Value::String(s)) => s.trim().parse::<u16>().map_err(|_| "port must be 1–65535".to_string())?,
        Some(_) => return Err("port must be a number".into()),
    };
    let mut database = text("database");
    if database.is_empty() {
        database = match kind.as_str() {
            "redis" => "0".into(),
            "iris" => "USER".into(),
            "sqlite" => return Err("database is the SQLite file's path, and it is required".into()),
            _ => String::new(),
        };
    }
    let ssl = match text("ssl").to_lowercase().replace('-', "_").as_str() {
        // A token is never sent in the clear (the drivers upgrade it anyway): say so in what the user approves.
        "" | "disable" | "off" | "false" | "none" if text("auth").to_lowercase().starts_with("entra") || text("auth") == "az" => "verify_full".into(),
        "" => default_ssl.to_string(),
        "disable" | "off" | "false" | "none" => "disable".into(),
        "require" | "on" | "true" | "tls" => "require".into(),
        "verify_full" | "verify" => "verify_full".into(),
        other => return Err(format!("ssl must be disable, require or verify_full, not {other}")),
    };
    let auth = match text("auth").to_lowercase().as_str() {
        "" | "password" => "password",
        "entra_cli" | "azure_cli" | "az" => "entra_cli",
        "entra_service_principal" | "service_principal" => "entra_service_principal",
        other => return Err(format!("auth must be password, entra_cli or entra_service_principal, not {other}")),
    };
    if auth != "password" && !matches!(kind.as_str(), "sqlserver" | "postgres" | "mysql" | "redis" | "mongodb") {
        return Err(format!("Microsoft Entra ID sign-in is supported for sqlserver, postgres, mysql, redis and mongodb only, not {kind}"));
    }
    let tenant_id = text("tenant_id");
    if auth == "entra_service_principal" && (tenant_id.is_empty() || text("user").is_empty()) {
        return Err("a service principal needs tenant_id and user (its application/client ID)".into());
    }
    let environment = match text("environment").to_lowercase().as_str() {
        "" => String::new(),
        "local" | "localhost" => "local".into(),
        "dev" | "development" | "desa" | "desarrollo" => "dev".into(),
        "test" | "qa" | "staging" | "uat" => "test".into(),
        "prod" | "production" | "produccion" | "producción" => "prod".into(),
        other => return Err(format!("environment must be local, dev, test or prod, not {other}")),
    };
    let ai_access = match text("ai_access").to_lowercase().as_str() {
        "" | "read" => "read",
        "write" => "write",
        "none" | "closed" => "",
        other => return Err(format!("ai_access must be none, read or write, not {other}")),
    };
    let read_only = match fields.get("read_only") {
        None | Some(Value::Null) => environment == "prod",
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err("read_only must be true or false".into()),
    };
    let mut options: Vec<(String, String)> = Vec::new();
    match fields.get("options") {
        None | Some(Value::Null) => {}
        Some(Value::Object(map)) => {
            for (key, value) in map {
                let value = match value {
                    Value::String(s) => s.clone(),
                    Value::Number(_) | Value::Bool(_) => value.to_string(),
                    _ => return Err(format!("option {key} must be text")),
                };
                options.push((key.clone(), value));
            }
        }
        Some(_) => return Err("options must be an object of names to values".into()),
    }
    let user = match (text("user"), auth, kind.as_str()) {
        (user, _, _) if !user.is_empty() => user,
        (_, "password", "redis") => "default".into(),
        _ => String::new(),
    };
    let spec = json!({
        "driver_id": "",
        "url_template": "",
        "url_values": [],
        "host": if file { String::new() } else { host.clone() },
        "port": port,
        "database": database,
        "user": user,
        "password": "",
        "auth_method": auth,
        "tenant_id": tenant_id,
        "url": "",
        "ssl": ssl,
        "options": options,
        "read_only": read_only,
        "environment": environment,
        "ai_access": ai_access,
        "connect_timeout_ms": 15000,
    });
    // The backend has to be able to read what it saves: checked here, not on the first connect.
    let mut check = spec.clone();
    check["id"] = json!("");
    check["kind"] = json!(kind);
    serde_json::from_value::<crate::datasource::DbConnectionConfig>(check).map_err(|e| format!("the settings do not make a valid connection: {e}"))?;

    let shown_port = if port == 0 { parsed_kind.default_port() } else { port };
    let mut summary = vec![format!("Engine: {}", parsed_kind.label())];
    summary.push(if file { format!("File: {database}") } else { format!("Server: {host}:{shown_port}") });
    if !file {
        summary.push(format!("Database: {}", if database.is_empty() { "(server default)" } else { &database }));
        summary.push(format!("TLS: {ssl}"));
        summary.push(format!(
            "Sign-in: {}",
            match auth {
                "entra_cli" => "Microsoft Entra ID (Azure CLI session)".to_string(),
                "entra_service_principal" => format!("Microsoft Entra ID service principal {user} (tenant {tenant_id})"),
                _ if user.is_empty() => "no user".to_string(),
                _ => format!("user {user}"),
            }
        ));
    }
    if !environment.is_empty() {
        summary.push(format!("Environment: {environment}"));
    }
    if read_only {
        summary.push("Read-only connection".into());
    }
    for (key, value) in &options {
        summary.push(format!("Option {key} = {value}"));
    }
    summary.push(format!(
        "AI access: {}",
        match ai_access {
            "read" => "read (chats and agents query it without asking)",
            "write" => "read and write (each write approved by you)",
            _ => "none",
        }
    ));
    let needs_password = !file && auth != "entra_cli" && !(kind == "mongodb" && user.is_empty());
    Ok(NewConnection { name, group: text("group"), kind, spec, summary, needs_password })
}

/// `cf dbnew <JSON>`: saves a new connection in the run's workspace from what the model knows —
/// never a password (see [`plan_connection`]). Asked every time, «Completo» included: it chooses
/// what models may reach from now on, which is the user's to decide.
pub async fn db_create(request: &Request, app: &AppHandle) -> Reply {
    let raw = if request.stdin.trim().is_empty() { request.text.trim() } else { request.stdin.trim() };
    let args: Value = match serde_json::from_str(raw) {
        Ok(args) => args,
        Err(_) => return Reply::no("usage: cf dbnew <connection as JSON>"),
    };
    let planned = match plan_connection(&args) {
        Ok(planned) => planned,
        Err(error) => return Reply::no(error),
    };
    let place = place::of(app, &request.cwd, &request.session);
    let Some(workspace) = place.workspace_id.filter(|w| !w.is_empty()) else {
        return Reply::no("this run is not in a CodeFlow workspace, so there is nowhere to save a connection");
    };
    if connections_here(app, request).iter().any(|(row, _)| row.name.eq_ignore_ascii_case(&planned.name)) {
        return Reply::no(format!("a connection named «{}» already exists here — pick another name", planned.name));
    }
    let mut event = AskEvent::new("db", format!("Create the database connection «{}»", planned.name), &request.cwd).asked_by(request);
    let group = if planned.group.is_empty() { String::new() } else { format!("Group: {}\n", planned.group) };
    event.detail = format!("{group}{}\nNo password is saved: you type it in the app.", planned.summary.join("\n"));
    event.always = false;
    match super::ask_user(app, event).await {
        Some(answer) if answer.yes => {}
        Some(answer) => return super::reply_for(answer),
        None => return Reply::no("no answer"),
    }
    let spec = planned.spec.to_string();
    let saved = {
        let db = app.state::<Db>();
        let conn = match db.0.lock() {
            Ok(conn) => conn,
            Err(e) => return Reply::no(e.to_string()),
        };
        crate::db::datasource_queries::create_connection(&conn, &workspace, &planned.name, &planned.group, &planned.kind, &spec, "")
    };
    let row = match saved {
        Ok(row) => row,
        Err(e) => return Reply::no(format!("couldn't save the connection: {e}")),
    };
    let _ = app.emit("db:connections-changed", workspace.clone());
    let next = if planned.needs_password {
        "No password is stored. Ask the user to type it in CodeFlow's Base de datos › this connection › Contraseña (or fill it from the keyring); until then it cannot connect."
    } else {
        "It needs no stored password: db_schema and db_read can use it now if its AI access allows."
    };
    Reply::ok(format!("Created «{}» ({}).\n{next}", row.name, planned.summary.join(" · ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ran(statement: &str) -> crate::datasource::DbStatementResult {
        serde_json::from_value(json!({
            "statement": statement, "columns": [], "rows": [], "rows_affected": null,
            "duration_ms": 0, "truncated": false, "messages": [], "error": null
        }))
        .unwrap()
    }

    /// The shared AI session is kept for the next question unless what just ran makes it unsafe to
    /// hand on: a timeout, or a read that left a transaction open.
    #[test]
    fn a_shared_ai_session_is_let_go_only_when_it_is_unsafe_to_hand_on() {
        use crate::datasource::DbKind;
        assert!(!unfit_to_share(DbKind::Postgres, Some(&[ran("SELECT 1")])));
        assert!(!unfit_to_share(DbKind::Postgres, Some(&[ran("BEGIN"), ran("SELECT 1"), ran("COMMIT")])));
        assert!(unfit_to_share(DbKind::Postgres, Some(&[ran("BEGIN"), ran("SELECT 1")])));
        assert!(unfit_to_share(DbKind::Sqlserver, Some(&[ran("BEGIN TRAN"), ran("SELECT 1")])));
        assert!(!unfit_to_share(DbKind::Redis, Some(&[ran("GET k")])));
        assert!(unfit_to_share(DbKind::Postgres, None));
        assert!(unfit_to_share(DbKind::Redis, None));
    }

    /// A connection a model makes never carries a credential: there is no field for one, and a URL is
    /// refused because it can hold one.
    #[test]
    fn a_new_connection_never_takes_a_credential() {
        for key in ["password", "redis_password", "url", "token", "client_secret", "key"] {
            let args = json!({"name": "x", "engine": "redis", "host": "h", key: "s3cret"});
            assert!(plan_connection(&args).is_err(), "{key} must be refused");
        }
        let planned = plan_connection(&json!({"name": "x", "engine": "postgres", "host": "h"})).unwrap();
        assert_eq!(planned.spec["password"], "");
        assert_eq!(planned.spec["url"], "");
        assert!(planned.needs_password);
        assert!(plan_connection(&json!({"name": "x", "engine": "postgres", "host": "user:pw@h"})).is_err());
    }

    /// What the model leaves out gets the engine's own defaults, and the spec reads back as a config.
    #[test]
    fn a_new_connection_fills_the_engine_defaults() {
        let planned = plan_connection(&json!({
            "name": "AMR", "engine": "redis", "host": "amr.eastus.redis.azure.net", "port": 10000, "ssl": "require", "environment": "desa"
        }))
        .unwrap();
        assert_eq!(planned.kind, "redis");
        assert_eq!(planned.spec["database"], "0");
        assert_eq!(planned.spec["user"], "default");
        assert_eq!(planned.spec["ssl"], "require");
        assert_eq!(planned.spec["environment"], "dev");
        assert_eq!(planned.spec["ai_access"], "read");
        assert_eq!(planned.spec["read_only"], false);
        assert!(planned.summary.iter().any(|line| line == "Server: amr.eastus.redis.azure.net:10000"));

        let prod = plan_connection(&json!({"name": "p", "engine": "sqlserver", "host": "h", "environment": "prod", "ai_access": "none"})).unwrap();
        assert_eq!(prod.spec["ssl"], "require", "SQL Server starts encrypted");
        assert_eq!(prod.spec["read_only"], true, "production starts read-only");
        assert_eq!(prod.spec["ai_access"], "");
    }

    /// Entra ID only where a driver can use it; a service principal needs its directory and app.
    #[test]
    fn a_new_connection_signs_in_with_entra_only_where_the_driver_can() {
        assert!(plan_connection(&json!({"name": "x", "engine": "mariadb", "host": "h", "auth": "entra_cli"})).is_err());
        assert!(plan_connection(&json!({"name": "x", "engine": "mysql", "host": "h.mysql.database.azure.com", "auth": "entra_cli"})).is_ok());
        assert!(plan_connection(&json!({"name": "x", "engine": "mongodb", "host": "c.global.mongocluster.cosmos.azure.com", "auth": "entra_cli"})).is_ok());
        let redis = plan_connection(&json!({"name": "x", "engine": "redis", "host": "amr.eastus.redis.azure.net", "port": 10000, "auth": "entra_cli"})).unwrap();
        assert_eq!(redis.spec["auth_method"], "entra_cli");
        assert_eq!(redis.spec["user"], "", "the object id comes from the token, not a typed default");
        assert_eq!(redis.spec["ssl"], "verify_full", "a token never travels in the clear");
        assert!(!redis.needs_password);
        let cli = plan_connection(&json!({"name": "x", "engine": "sqlserver", "host": "s.database.windows.net", "auth": "entra_cli"})).unwrap();
        assert_eq!(cli.spec["auth_method"], "entra_cli");
        assert!(!cli.needs_password, "the Azure CLI session is the credential");
        assert!(plan_connection(&json!({"name": "x", "engine": "postgres", "host": "h", "auth": "entra_service_principal"})).is_err());
        assert!(plan_connection(&json!({"name": "x", "engine": "jdbc", "host": "h"})).is_err());
        assert!(plan_connection(&json!({"name": "x", "engine": "sqlite"})).is_err(), "a SQLite connection needs its file");
    }

    #[test]
    fn the_schema_reads_as_one_line_per_table() {
        use crate::datasource::{DbDiagramColumn, DbDiagramEdge, DbDiagramTable, DbNodeKind, DbSchemaDiagram};
        let column = |name: &str, data_type: &str, nullable: bool, primary_key: bool| DbDiagramColumn { name: name.into(), data_type: data_type.into(), nullable, primary_key, foreign_key: false };
        let diagram = DbSchemaDiagram {
            database: Some("shop".into()),
            schema: Some("public".into()),
            tables: vec![
                DbDiagramTable { schema: Some("public".into()), name: "orders".into(), kind: DbNodeKind::Table, columns: vec![column("id", "int", false, true), column("customer_id", "int", false, false), column("note", "text", true, false)], row_estimate: Some(1200) },
                DbDiagramTable { schema: Some("public".into()), name: "customers".into(), kind: DbNodeKind::Table, columns: vec![column("id", "int", false, true)], row_estimate: None },
            ],
            edges: vec![DbDiagramEdge {
                constraint: "fk".into(),
                from_schema: Some("public".into()),
                from_table: "orders".into(),
                from_column: "customer_id".into(),
                to_schema: Some("public".into()),
                to_table: "customers".into(),
                to_column: "id".into(),
                inferred: false,
            }],
            notes: vec![],
        };
        assert_eq!(compact_schema(&diagram), "public.orders ~1200 rows: id int PK, customer_id int →customers.id NN, note text\npublic.customers: id int PK\n");
    }

    #[test]
    fn a_connection_is_closed_to_ai_unless_the_user_opened_it() {
        assert_eq!(AiAccess::of_spec(r#"{"host":"localhost"}"#), AiAccess::None, "made before the setting");
        assert_eq!(AiAccess::of_spec(r#"{"ai_access":""}"#), AiAccess::None);
        assert_eq!(AiAccess::of_spec(r#"{"ai_access":"read"}"#), AiAccess::Read);
        assert_eq!(AiAccess::of_spec(r#"{"ai_access":"write"}"#), AiAccess::Write);
        assert_eq!(AiAccess::of_spec(r#"{"ai_access":"admin"}"#), AiAccess::None, "anything unknown stays closed");
        assert_eq!(AiAccess::of_spec("not json"), AiAccess::None);
    }

    #[test]
    fn an_entry_title_becomes_an_environment_name() {
        assert_eq!(env_name("GitHub token"), "GITHUB_TOKEN");
        assert_eq!(env_name("  stripe / live key "), "STRIPE_LIVE_KEY");
        assert_eq!(env_name("1password"), "_1PASSWORD");
        assert_eq!(env_name("—"), "SECRET");
    }

    #[test]
    fn the_secret_field_is_the_kind_s_own_and_never_a_totp_seed() {
        let entry = json!({ "username": "me", "password": "hunter22", "totp": "SEED", "custom": [{ "name": "pat", "value": "ghp-x" }] });
        assert_eq!(secret_field(&entry, None).unwrap(), "hunter22");
        assert_eq!(secret_field(&entry, Some("pat")).unwrap(), "ghp-x");
        assert!(secret_field(&entry, Some("totp")).is_err());
        assert!(secret_field(&json!({ "notes": "x" }), None).is_err());
    }

    #[test]
    fn a_secret_is_scrubbed_in_every_form_output_carries_it() {
        let value = "s3cret/value";
        let basic = base64::engine::general_purpose::STANDARD.encode(value);
        let output = format!("token={value} basic={basic} url=s3cret%2Fvalue short=abc");
        let clean = scrub(&output, &forms_of(value));
        assert!(!clean.contains(value) && !clean.contains(&basic) && !clean.contains("s3cret%2Fvalue"), "{clean}");
        assert!(clean.contains("short=abc"));
    }

    #[test]
    fn a_password_inside_a_basic_header_is_scrubbed_wherever_it_starts() {
        let value = "Luna+Verde/2031";
        for user in ["a", "ab", "abc", "tienda", "integracion"] {
            let basic = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{value}"));
            let clean = scrub_values(&format!("> Authorization: Basic {basic}\n< HTTP/1.1 200 OK"), &[value.to_string()]);
            assert_eq!(clean, "> Authorization: Basic [secret]\n< HTTP/1.1 200 OK", "{user}");
        }
        let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
        let back: String = value.chars().rev().collect();
        let clean = scrub_values(&format!("{hex} {back} ordinary-text-stays"), &[value.to_string()]);
        assert_eq!(clean, "[secret] [secret] ordinary-text-stays");
    }

    #[test]
    fn a_secret_too_short_to_scrub_withholds_the_output() {
        let reply = finished(true, "pin is 123".into(), &[("PIN".into(), Zeroizing::new("123".into()))]);
        assert!(reply.ok && !reply.text.contains("123"), "{}", reply.text);
    }

    #[test]
    fn what_to_ask_for_reads_a_list_or_a_name() {
        let one = wanted_from("$API_PASSWORD").unwrap();
        assert_eq!(one, vec![Wanted { name: "API_PASSWORD".into(), label: "API_PASSWORD".into(), create: false, typed: false }]);
        let two = wanted_from(r#"[{"env":"ID","label":"Client id"},{"env":"KEY","create":true}]"#).unwrap();
        assert_eq!((two.len(), two[0].label.as_str(), two[1].create), (2, "Client id", true));
        assert!(wanted_from("PATH").is_err() && wanted_from("not a name").is_err() && wanted_from("[]").is_err());
        assert!(wanted_from(r#"[{"env":"A","typed":true},{"env":"B"}]"#).is_err(), "one way or the other");
    }

    #[test]
    fn a_models_call_becomes_the_verbs_arguments() {
        let ask = secret_args(&json!({ "ask": [{ "env": "KEY" }], "command": "run $KEY" })).unwrap();
        assert_eq!(ask, vec!["--ask", r#"[{"env":"KEY"}]"#, "--", "run $KEY"]);
        assert_eq!(secret_args(&json!({ "command": "x" })).unwrap_err(), "entry or ask is required");
        assert_eq!(secret_args(&json!({ "entry": "GitHub token" })).unwrap_err(), "command is required");
    }

    /// The report of 2026-12-22: `curl -v -u "tienda:$API_PASSWORD"` with a password of four letters.
    /// Every length from the shortest that is scrubbed, after user names of every alignment.
    #[test]
    fn no_password_survives_in_a_basic_header_however_short() {
        for length in MIN_SCRUB..24 {
            let password: String = "zQ7é+Kw/3xV~pLm9?Tb2 Hn5".chars().take(length).collect();
            for user in ["", "a", "ab", "abc", "tienda", "a.long.user@example.com"] {
                let blob = base64::engine::general_purpose::STANDARD.encode(format!("{user}:{password}"));
                let url = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(format!("{user}:{password}"));
                let text = format!("* [HTTP/2] [1] [authorization: Basic {blob}]\n> Authorization: Basic {blob}\n> User-Agent: curl/8.14.1\n\"Authorization\": \"Basic {blob}\", x=/{url}\n");
                let clean = scrub_values(&text, std::slice::from_ref(&password));
                let bare = blob.trim_end_matches('=');
                assert!(!clean.contains(bare) && !clean.contains(&url), "{user:?} {length}: {clean}");
                assert!(clean.contains("User-Agent: curl/8.14.1"), "{clean}");
            }
        }
        // Broken into lines, the password across the break.
        let long = base64::engine::general_purpose::STANDARD.encode(format!("{}:luna", "u".repeat(54)));
        let wrapped = format!("{}\n{}\n", &long[..76], &long[76..]);
        assert_eq!(scrub_values(&wrapped, &["luna".to_string()]), "[secret]\n");
        // What carries no secret stays: hashes, paths, words.
        let plain = "commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b in /Users/me/projects/storefront/src\nBasic dGllbmRhOm90aGluZw==";
        assert_eq!(scrub_base64(plain, &[&"luna".to_string()]), plain);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_command_uses_the_value_and_its_output_comes_back_without_it() {
        let values = vec![("API_PASSWORD".to_string(), Zeroizing::new("Luna+Verde/2031".to_string()))];
        let reply = run_with(r#"printf 'len=%s value=%s basic=' "${#API_PASSWORD}" "$API_PASSWORD"; printf 'tienda:%s' "$API_PASSWORD" | base64"#, "/", values).await;
        assert!(reply.ok, "{}", reply.text);
        assert_eq!(reply.text, "len=15 value=[secret] basic=[secret]");
    }

    #[test]
    fn a_response_never_shows_credential_headers() {
        let answer = json!({
            "method": "GET", "status": 200, "statusText": "OK", "durationMs": 12,
            "headers": { "content-type": "application/json", "set-cookie": "sid=abc", "Authorization": "Bearer x" },
            "body": { "ok": true }, "tests": [], "testsFailed": 0
        });
        let (ok, text) = render_response(&answer, "{{base}}/me");
        assert!(ok);
        assert!(text.contains("HTTP 200 OK") && text.contains("content-type: application/json") && text.contains("\"ok\": true"));
        assert!(!text.contains("sid=abc") && !text.contains("Bearer"));
    }

    #[test]
    fn a_result_set_prints_as_an_aligned_table() {
        let result: crate::datasource::DbStatementResult = serde_json::from_value(json!({
            "statement": "select",
            "columns": [{ "name": "id", "type_name": "int" }, { "name": "name", "type_name": "text" }],
            "rows": [["1", "Ana"], ["22", null]],
            "documents": [], "rows_affected": null, "duration_ms": 1, "truncated": false, "messages": [], "error": null
        }))
        .expect("a statement result");
        assert_eq!(render_statement(&result), "id  name\n--  ----\n1   Ana\n22  NULL\n(2 rows)");
    }
}
