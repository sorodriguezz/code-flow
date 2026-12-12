//! The repository's own ESLint, run over the editor's buffer.
//!
//! # Why the repository's, and never one of ours
//!
//! Same argument as `prettier.rs`: a linter is only right if it is the one the project checks
//! against — its pinned version, its plugins, its `eslint.config.js` or `.eslintrc`. So this runs
//! what is in `node_modules` and nothing else; a repository without it gets `Unavailable`, and the
//! editor simply shows no ESLint at all.
//!
//! # Why a process that stays up
//!
//! Prettier is started once per format, which is fine for a save. ESLint is asked on every pause in
//! typing, and a cold start — Node, the config, `typescript-eslint` and its parser — is one to three
//! seconds before the first rule runs. So each repository (each folder holding an ESLint) gets one
//! long-lived Node process, [`DAEMON_JS`], that loads ESLint once and lints buffers on request: the
//! `eslint_d` idea. It answers in tens of milliseconds once warm.
//!
//! - **Protocol**: one JSON request per line on stdin, one reply per line on stdout. Replies carry a
//!   [`REPLY_MARK`] prefix, so whatever a config or plugin prints with `console.log` never reaches
//!   the parser here.
//! - **Latest wins**: the daemon works through its queue in order, and a lint for a file that has a
//!   newer lint waiting behind it is answered `skipped` without running — typing fast never builds a
//!   backlog of answers about text that is gone.
//! - **Config changes**: every request carries a stamp of the config files' modification times;
//!   when it changes the daemon builds a fresh `ESLint`, so an edited `eslint.config.js` applies on
//!   the next lint without restarting anything.
//! - **Lifetime**: a daemon idle for [`IDLE_LIMIT`] stops itself, one that misses a deadline is
//!   killed (and the next request starts a new one), and all of them die with the app
//!   (`kill_on_drop`).
//!
//! Nothing is written to disk: a fix comes back as text and the editor applies it to its buffer,
//! which keeps it undoable.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin};
use tokio::sync::oneshot;

/// The first answer from a cold daemon includes loading ESLint, its config and a TypeScript parser
/// that may build a program — slow on a big monorepo. Past this the daemon is assumed stuck and is
/// killed; the next request starts a fresh one.
const TIMEOUT: Duration = Duration::from_secs(30);

/// How long a daemon may sit unused before it stops. It holds a TypeScript program in memory for a
/// repository with type-aware rules, which is worth giving back once nobody is editing there.
const IDLE_LIMIT: Duration = Duration::from_secs(10 * 60);

/// What every reply line starts with — see the module header.
const REPLY_MARK: &str = "\u{1}cf-eslint ";

/// The config files whose modification times make the stamp. A change to any of them rebuilds the
/// daemon's `ESLint` instance before the next lint.
const CONFIG_FILES: &[&str] = &[
    "eslint.config.js",
    "eslint.config.mjs",
    "eslint.config.cjs",
    "eslint.config.ts",
    "eslint.config.mts",
    "eslint.config.cts",
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
    ".eslintignore",
    "package.json",
    "tsconfig.json",
];

/// The daemon. Plain CommonJS, run with `node -e`, the ESLint package folder as its one argument and
/// the folder that holds that `node_modules` as its working directory — which is where ESLint looks
/// for its config, exactly as a terminal run from there would.
const DAEMON_JS: &str = r#"
const mark = "\u0001cf-eslint ";
const pkg = process.argv[1];
// A config or plugin that logs must not write into the reply stream.
const toErr = (...a) => { try { process.stderr.write(a.map(String).join(" ") + "\n"); } catch {} };
console.log = toErr; console.info = toErr; console.debug = toErr;
const reply = (o) => process.stdout.write(mark + JSON.stringify(o) + "\n");
let mod = null, loadError = null;
try { mod = require(pkg); } catch (e) { loadError = String((e && e.message) || e).split("\n")[0]; }
let stamp = null, lintInst = null, fixInst = null, Klass = null;
async function klass() {
  if (Klass) return Klass;
  Klass = mod.loadESLint ? await mod.loadESLint({ cwd: process.cwd() }) : mod.ESLint;
  return Klass;
}
async function instance(fix, reqStamp) {
  if (reqStamp !== stamp) { stamp = reqStamp; lintInst = null; fixInst = null; Klass = null; }
  const C = await klass();
  if (fix) return (fixInst ||= new C({ cwd: process.cwd(), fix: true }));
  return (lintInst ||= new C({ cwd: process.cwd() }));
}
const pos = (n) => (typeof n === "number" ? n : null);
async function handle(req) {
  if (loadError) return { kind: "error", message: "ESLint could not be loaded: " + loadError };
  const eslint = await instance(req.op === "fix", req.stamp);
  const results = await eslint.lintText(req.text, { filePath: req.path, warnIgnored: false });
  const result = results && results[0];
  if (!result) return { kind: "ignored" };
  if (req.op === "fix") return { kind: "fixed", text: typeof result.output === "string" ? result.output : req.text };
  let meta = {};
  try { meta = eslint.getRulesMetaForResults(results) || {}; } catch {}
  const rules = {};
  for (const [id, m] of Object.entries(meta)) {
    rules[id] = { docsUrl: (m && m.docs && m.docs.url) || null, fixable: !!(m && m.fixable) };
  }
  const messages = result.messages.map((m) => ({
    ruleId: m.ruleId || null,
    severity: m.severity,
    message: m.message,
    line: pos(m.line) || 1,
    column: pos(m.column) || 1,
    endLine: pos(m.endLine),
    endColumn: pos(m.endColumn),
    fatal: !!m.fatal,
    fix: m.fix ? { range: m.fix.range, text: m.fix.text } : null,
    suggestions: (m.suggestions || []).filter((s) => s.fix).map((s) => ({ desc: s.desc, fix: { range: s.fix.range, text: s.fix.text } })),
  }));
  return { kind: "linted", messages, rules };
}
const queue = [];
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const req = queue.shift();
    if (req.op === "lint" && queue.some((q) => q.op === "lint" && q.path === req.path)) { reply({ id: req.id, kind: "skipped" }); continue; }
    let out;
    try { out = await handle(req); } catch (e) { out = { kind: "error", message: String((e && e.message) || e).split("\n")[0].slice(0, 300) }; }
    reply(Object.assign({ id: req.id }, out));
  }
  busy = false;
}
require("readline").createInterface({ input: process.stdin }).on("line", (line) => {
  let req;
  try { req = JSON.parse(line); } catch { return; }
  queue.push(req);
  pump();
}).on("close", () => process.exit(0));
"#;

/// A fix or a suggestion: replace `range` (UTF-16 offsets into the text that was linted — the same
/// unit Monaco's `getPositionAt` counts in) with `text`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fix {
    pub range: [u64; 2],
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Suggestion {
    pub desc: String,
    pub fix: Fix,
}

/// One ESLint message, as `LintMessage` has it. Lines and columns are 1-based; the end may be
/// missing (a parse error has only a start).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub rule_id: Option<String>,
    /// 1 warning, 2 error.
    pub severity: u8,
    pub message: String,
    pub line: u32,
    pub column: u32,
    pub end_line: Option<u32>,
    pub end_column: Option<u32>,
    #[serde(default)]
    pub fatal: bool,
    pub fix: Option<Fix>,
    #[serde(default)]
    pub suggestions: Vec<Suggestion>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleMeta {
    pub docs_url: Option<String>,
    #[serde(default)]
    pub fixable: bool,
}

/// What a lint or a fix came to. `Unavailable`, `Ignored` and `Skipped` are not failures: no ESLint
/// in the repository, a file its config ignores, a lint overtaken by a newer one for the same file.
#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    Linted { messages: Vec<Message>, rules: HashMap<String, RuleMeta> },
    Fixed { text: String },
    Unavailable,
    Ignored,
    Skipped,
    Error { message: String },
}

/// A repo-relative path, refused when it could point anywhere else — see `prettier.rs`.
fn checked_rel_path(rel_path: &str) -> Result<String, String> {
    let normalized = rel_path.replace('\\', "/");
    if normalized.trim().is_empty() {
        return Err("no file to lint".to_string());
    }
    for component in Path::new(&normalized).components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            _ => return Err(format!("{rel_path} is not a path inside the repository")),
        }
    }
    Ok(normalized)
}

/// Where the ESLint for `rel_path` lives: the nearest `node_modules/eslint` from the file's folder
/// up to the root, never past it — Node's own resolution, and what gives a monorepo package its own
/// ESLint and config. Answers `(folder holding node_modules, package folder)`.
fn find(root: &Path, rel_path: &str) -> Option<(PathBuf, PathBuf)> {
    let mut dir = root.join(rel_path).parent()?.to_path_buf();
    loop {
        if !dir.starts_with(root) {
            return None;
        }
        let package = dir.join("node_modules").join("eslint");
        if package.join("package.json").is_file() {
            return Some((dir, package));
        }
        if dir == root || !dir.pop() {
            return None;
        }
    }
}

/// The modification times of the config files in `dir`, as one string: equal stamps, same config.
fn config_stamp(dir: &Path) -> String {
    CONFIG_FILES
        .iter()
        .map(|name| {
            std::fs::metadata(dir.join(name))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis().to_string())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(":")
}

/// A reply line from the daemon, without its mark; `None` for anything else it printed.
fn parse_reply(line: &str) -> Option<(u64, Outcome)> {
    let body = line.strip_prefix(REPLY_MARK)?;
    let value: Value = serde_json::from_str(body).ok()?;
    let id = value.get("id")?.as_u64()?;
    let outcome = serde_json::from_value::<Outcome>(value).unwrap_or_else(|e| Outcome::Error {
        message: format!("ESLint answered something unexpected: {e}"),
    });
    Some((id, outcome))
}

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Outcome>>>>;

struct Daemon {
    stdin: tokio::sync::Mutex<ChildStdin>,
    pending: Pending,
    alive: Arc<AtomicBool>,
    last_used: Mutex<Instant>,
    /// Held so dropping the daemon kills the process (`kill_on_drop`).
    _child: tokio::sync::Mutex<Child>,
}

fn daemons() -> &'static Mutex<HashMap<PathBuf, Arc<Daemon>>> {
    static MAP: OnceLock<Mutex<HashMap<PathBuf, Arc<Daemon>>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn spawn_daemon(cwd: &Path, package: &Path) -> Result<Arc<Daemon>, String> {
    // `proc::command`: no console window per daemon on Windows. See `proc.rs`.
    let mut command = crate::proc::command("node");
    command
        .arg("-e")
        .arg(DAEMON_JS)
        .arg(package)
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        // Config warnings and plugin chatter: not ours to read, and an undrained pipe would stall it.
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|e| format!("Could not start Node for ESLint: {e}"))?;
    let stdin = child.stdin.take().ok_or("ESLint gave no stdin")?;
    let stdout = child.stdout.take().ok_or("ESLint gave no stdout")?;
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let alive = Arc::new(AtomicBool::new(true));

    let reader_pending = pending.clone();
    let reader_alive = alive.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some((id, outcome)) = parse_reply(&line) {
                if let Some(tx) = reader_pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(outcome);
                }
            }
        }
        // The process is gone: everyone still waiting hears so through their dropped sender.
        reader_alive.store(false, Ordering::SeqCst);
        reader_pending.lock().unwrap().clear();
    });

    Ok(Arc::new(Daemon {
        stdin: tokio::sync::Mutex::new(stdin),
        pending,
        alive,
        last_used: Mutex::new(Instant::now()),
        _child: tokio::sync::Mutex::new(child),
    }))
}

/// The daemon for `cwd`, started if there is none (or the last one died).
fn daemon_for(cwd: &Path, package: &Path) -> Result<Arc<Daemon>, String> {
    let mut map = daemons().lock().unwrap();
    if let Some(existing) = map.get(cwd) {
        if existing.alive.load(Ordering::SeqCst) {
            return Ok(existing.clone());
        }
    }
    let daemon = spawn_daemon(cwd, package)?;
    map.insert(cwd.to_path_buf(), daemon.clone());
    // The idle watch: one task per daemon, gone with it.
    let key = cwd.to_path_buf();
    let watched = Arc::downgrade(&daemon);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            let Some(daemon) = watched.upgrade() else { return };
            if !daemon.alive.load(Ordering::SeqCst) {
                return;
            }
            let idle = daemon.last_used.lock().unwrap().elapsed() >= IDLE_LIMIT;
            if idle && daemon.pending.lock().unwrap().is_empty() {
                daemon.alive.store(false, Ordering::SeqCst);
                let mut map = daemons().lock().unwrap();
                if map.get(&key).is_some_and(|d| Arc::ptr_eq(d, &daemon)) {
                    map.remove(&key);
                }
                return;
            }
        }
    });
    Ok(daemon)
}

/// Stops the daemon for `cwd` if it is still the one in the map — after a missed deadline.
fn retire(cwd: &Path, daemon: &Arc<Daemon>) {
    daemon.alive.store(false, Ordering::SeqCst);
    let mut map = daemons().lock().unwrap();
    if map.get(cwd).is_some_and(|d| Arc::ptr_eq(d, daemon)) {
        map.remove(cwd);
    }
}

async fn ask(op: &str, root: &str, rel_path: &str, text: &str, timeout: Duration) -> Result<Outcome, String> {
    let rel = checked_rel_path(rel_path)?;
    let root_path = Path::new(root);
    let Some((cwd, package)) = find(root_path, &rel) else {
        return Ok(Outcome::Unavailable);
    };
    let daemon = daemon_for(&cwd, &package)?;
    *daemon.last_used.lock().unwrap() = Instant::now();

    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let (tx, rx) = oneshot::channel();
    daemon.pending.lock().unwrap().insert(id, tx);
    let request = serde_json::json!({
        "id": id,
        "op": op,
        // Absolute, so ESLint matches it against its config's globs from its own working directory.
        "path": root_path.join(&rel).to_string_lossy(),
        "text": text,
        "stamp": config_stamp(&cwd),
    });
    let line = format!("{request}\n");
    {
        let mut stdin = daemon.stdin.lock().await;
        if stdin.write_all(line.as_bytes()).await.is_err() || stdin.flush().await.is_err() {
            daemon.pending.lock().unwrap().remove(&id);
            retire(&cwd, &daemon);
            return Err("ESLint stopped".to_string());
        }
    }
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(outcome)) => Ok(outcome),
        Ok(Err(_)) => Err("ESLint stopped".to_string()),
        Err(_) => {
            daemon.pending.lock().unwrap().remove(&id);
            retire(&cwd, &daemon);
            Err(format!("ESLint did not answer within {} s", timeout.as_secs()))
        }
    }
}

/// Lints the editor's buffer as the file at `rel_path` with the repository's ESLint.
#[tauri::command]
pub async fn eslint_lint(repo_path: String, rel_path: String, text: String) -> Result<Outcome, String> {
    ask("lint", &repo_path, &rel_path, &text, TIMEOUT).await
}

/// The buffer with every fix ESLint can make applied (its own multi-pass `--fix`, without writing).
#[tauri::command]
pub async fn eslint_fix(repo_path: String, rel_path: String, text: String) -> Result<Outcome, String> {
    ask("fix", &repo_path, &rel_path, &text, TIMEOUT).await
}

/// Moves a file's modification time forward, for the test that needs a changed config.
#[cfg(test)]
fn touch_later(path: &Path) {
    let later = std::time::SystemTime::now() + Duration::from_secs(5);
    let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
    file.set_modified(later).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cf-eslint-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn node_available() -> bool {
        std::process::Command::new("node")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    /// A stand-in ESLint package: flags every `var`, offers `let` as its fix, ignores `*.ignored.js`
    /// and counts how many instances it built (to see the config stamp rebuild one).
    const FAKE: &str = r#"
let built = 0;
class ESLint {
  constructor(opts) { this.fix = !!opts.fix; built++; }
  async lintText(text, { filePath }) {
    if (filePath.endsWith(".ignored.js")) return [];
    if (filePath.endsWith(".slow.js")) await new Promise((r) => setTimeout(r, 60000));
    if (filePath.endsWith(".throw.js")) throw new Error("Parsing error: boom\nmore");
    console.log("noise from a plugin");
    const messages = [];
    let at = text.indexOf("var ");
    if (at >= 0) messages.push({ ruleId: "no-var", severity: 2, message: "Unexpected var. built=" + built, line: 1, column: at + 1, endLine: 1, endColumn: at + 4, fix: { range: [at, at + 3], text: "let" } });
    return [{ messages, output: this.fix ? text.replace(/var /g, "let ") : undefined }];
  }
  getRulesMetaForResults() { return { "no-var": { docs: { url: "https://eslint.org/docs/rules/no-var" }, fixable: "code" } }; }
}
module.exports = { ESLint };
"#;

    fn install(dir: &Path) {
        let package = dir.join("node_modules").join("eslint");
        std::fs::create_dir_all(&package).unwrap();
        std::fs::write(package.join("package.json"), r#"{"name":"eslint","main":"index.js"}"#).unwrap();
        std::fs::write(package.join("index.js"), FAKE).unwrap();
    }

    #[test]
    fn a_path_that_leaves_the_repository_is_refused() {
        assert!(checked_rel_path("src/a.ts").is_ok());
        for bad in ["", "../a.ts", "/etc/passwd"] {
            assert!(checked_rel_path(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn the_nearest_eslint_wins_and_nothing_outside_the_root_is_used() {
        let root = scratch("find");
        assert_eq!(find(&root, "packages/web/src/a.ts"), None);
        install(&root);
        assert_eq!(find(&root, "packages/web/src/a.ts").unwrap().0, root);
        let web = root.join("packages").join("web");
        install(&web);
        assert_eq!(find(&root, "packages/web/src/a.ts").unwrap().0, web);
        assert_eq!(find(&root, "packages/api/a.ts").unwrap().0, root);
        // A repository inside a folder that has an ESLint does not borrow it.
        let inner = root.join("vendor").join("repo");
        std::fs::create_dir_all(&inner).unwrap();
        assert_eq!(find(&inner, "a.ts"), None);
    }

    #[test]
    fn replies_are_parsed_and_everything_else_is_ignored() {
        assert_eq!(parse_reply("noise from a plugin"), None);
        let line = format!(
            "{REPLY_MARK}{}",
            serde_json::json!({
                "id": 7, "kind": "linted",
                "messages": [{
                    "ruleId": "no-var", "severity": 2, "message": "Unexpected var.",
                    "line": 1, "column": 1, "endLine": 1, "endColumn": 4, "fatal": false,
                    "fix": { "range": [0, 3], "text": "let" },
                    "suggestions": [{ "desc": "Use const", "fix": { "range": [0, 3], "text": "const" } }]
                }, {
                    "ruleId": null, "severity": 2, "message": "Parsing error", "line": 3, "column": 2,
                    "endLine": null, "endColumn": null, "fatal": true, "fix": null, "suggestions": []
                }],
                "rules": { "no-var": { "docsUrl": "https://eslint.org/docs/rules/no-var", "fixable": true } }
            })
        );
        let (id, outcome) = parse_reply(&line).unwrap();
        assert_eq!(id, 7);
        let Outcome::Linted { messages, rules } = outcome else { panic!("not linted") };
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].fix.as_ref().unwrap().text, "let");
        assert_eq!(messages[0].suggestions[0].desc, "Use const");
        assert!(messages[1].fatal && messages[1].end_line.is_none() && messages[1].rule_id.is_none());
        assert!(rules["no-var"].fixable);

        let (_, skipped) = parse_reply(&format!("{REPLY_MARK}{{\"id\":1,\"kind\":\"skipped\"}}")).unwrap();
        assert_eq!(skipped, Outcome::Skipped);
        let (_, odd) = parse_reply(&format!("{REPLY_MARK}{{\"id\":2,\"kind\":\"what\"}}")).unwrap();
        assert!(matches!(odd, Outcome::Error { .. }));
    }

    #[tokio::test]
    async fn the_daemon_lints_fixes_ignores_and_rebuilds_on_config_change() {
        if !node_available() {
            return;
        }
        let root = scratch("daemon");
        install(&root);
        std::fs::write(root.join("eslint.config.js"), "module.exports = [];").unwrap();
        let repo = root.to_string_lossy().to_string();

        let Outcome::Linted { messages, rules } = ask("lint", &repo, "src/a.js", "var a = 1;", TIMEOUT).await.unwrap() else {
            panic!("not linted")
        };
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].rule_id.as_deref(), Some("no-var"));
        assert_eq!(messages[0].fix, Some(Fix { range: [0, 3], text: "let".into() }));
        assert_eq!(rules["no-var"].docs_url.as_deref(), Some("https://eslint.org/docs/rules/no-var"));
        let first_built = messages[0].message.clone();

        // Warm: the same instance answers again.
        let Outcome::Linted { messages, .. } = ask("lint", &repo, "src/a.js", "var b;", TIMEOUT).await.unwrap() else { panic!() };
        assert_eq!(messages[0].message, first_built);

        // A config edit rebuilds it.
        touch_later(&root.join("eslint.config.js"));
        let Outcome::Linted { messages, .. } = ask("lint", &repo, "src/a.js", "var b;", TIMEOUT).await.unwrap() else { panic!() };
        assert_ne!(messages[0].message, first_built);

        assert_eq!(ask("fix", &repo, "src/a.js", "var a = 1; var b;", TIMEOUT).await.unwrap(), Outcome::Fixed { text: "let a = 1; let b;".into() });
        assert_eq!(ask("lint", &repo, "src/x.ignored.js", "var a;", TIMEOUT).await.unwrap(), Outcome::Ignored);
        assert_eq!(
            ask("lint", &repo, "src/x.throw.js", "var a;", TIMEOUT).await.unwrap(),
            Outcome::Error { message: "Parsing error: boom".into() }
        );
        // A stuck lint misses its deadline, and the next request gets a fresh daemon.
        assert!(ask("lint", &repo, "src/x.slow.js", "", Duration::from_millis(400)).await.is_err());
        assert!(matches!(ask("lint", &repo, "src/a.js", "var a;", TIMEOUT).await.unwrap(), Outcome::Linted { .. }));
    }

    #[tokio::test]
    async fn no_eslint_means_unavailable() {
        let root = scratch("none");
        assert_eq!(ask("lint", &root.to_string_lossy(), "a.js", "", TIMEOUT).await.unwrap(), Outcome::Unavailable);
    }
}
