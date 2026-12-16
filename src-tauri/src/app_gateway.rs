//! The whole app, for a chat's model: every command the window can call, behind two tools of the
//! map server (`codemap::mcp`) — `app_commands` (what there is) and `app_call` (calling one).
//!
//! The user's call (2026-11-11): "cuando te digo que quiero que vea toda la app, pueda usar toda la
//! app y hacer cosas en toda la app me refiero realmente a toda la app… TODO". The curated tools
//! (`kubernetes`, `db_read`, `azure_devops`…) stay — they are shorter and sharper for what they do —
//! and this is the door to everything else: the boards, every provider's pull requests, the remote
//! hosts and buckets, the reviewer's findings, the dependency alerts, the flows, the notes…
//!
//! **The catalogue is generated** from the source (`scripts/app-catalog.mjs` → `app_catalog.json`,
//! kept current by `src/appCatalog.test.ts`): name, area, arguments as the window sends them, the
//! doc's first sentence, and a risk read off the name. The call itself is the window's own
//! (`flows::bridge` → `invoke`), so a command runs exactly as when the user clicks it.
//!
//! What bounds it:
//! - **`blocked`** commands are never called: the ones that hand back or take a secret, and the
//!   doors the model is itself held at (answering its own approval, the window's replies).
//! - **A plan turn** calls `read` commands only.
//! - **`destructive`** ones — deleting, resetting, quitting, and anything that changes what a model
//!   may do (settings, access, trust) — run only after the user's yes in the window. Where one
//!   command does very different things by an argument (`containers_act`'s `action`), the call is
//!   judged by it ([`risk_of_call`]).
//! - **The run's workspace**: a `workspaceId` must be the run's, a `projectId` one of its
//!   repositories, an absolute path inside one of them (or the temporary folder) once `..` and
//!   links are resolved, and a relative path never climbs with `..`.
//! - **The API client's credentials** are masked where they sit — a request's, a folder's or a
//!   collection's auth, a secret variable, a sensitive header — in every answer of that area, and
//!   put back from the store when a record returns with the mask in it (`db::api_secrets`). The
//!   list below would not do: a request's own Basic password was in nobody's list (2026-11-25).
//! - **What comes back** is scrubbed of every secret the app keeps and what the secret scan knows,
//!   and cut at [`MAX_ANSWER`].
//!
//! **A third tool, `app_run`** (`crate::app_script`): a script over the same commands, for a task of
//! many calls — a loop, a filter over a large answer, one call feeding the next. Each `app.call` in
//! it goes through [`admit`] and [`invoke`], the very gates `app_call` goes through, and only what the
//! script returns comes back to the model. Destructive commands stay out of it: they need the user's
//! yes, one at a time, through `app_call`.

use std::sync::LazyLock;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// The most of one answer a model is handed — the map server's cap on every tool's text
/// (`codemap::mcp::text_result`), so the two cannot disagree.
pub(crate) const MAX_ANSWER: usize = 40_000;
/// How many commands one listing shows.
const MAX_LISTED: usize = 40;

#[derive(Debug, Deserialize)]
struct Arg {
    name: String,
    #[serde(rename = "type")]
    ty: String,
    #[serde(default)]
    optional: bool,
}

#[derive(Debug, Deserialize)]
struct Command {
    name: String,
    area: String,
    risk: String,
    #[serde(default)]
    args: Vec<Arg>,
    #[serde(default)]
    returns: String,
    #[serde(default)]
    doc: String,
}

static CATALOG: LazyLock<Vec<Command>> = LazyLock::new(|| serde_json::from_str(include_str!("app_catalog.json")).unwrap_or_default());

/// The line the map server's instructions carry about the rest of the app (`codemap::mcp`): short,
/// and early, since Claude Code cuts long instructions. A model that had not looked at
/// `app_commands` told the user none of its tools edits a flow (2026-12-07).
pub const POINTER: &str = " The rest of CodeFlow (notes, boards, pull requests, remote hosts…) is in app_commands and \
app_call: look there before saying something in the app cannot be done.";

/// Said beside [`POINTER`]: a model asked for «un diagrama» or «una pizarra» reached for an outside
/// draw.io connector it could not use, not knowing the app draws them (2026-12-09). Names each
/// format the way `diagrams_create_diagram` takes it, and the words a user says for each.
pub const DIAGRAMS_POINTER: &str = " Diagrams are CodeFlow's own diagrams app (app_commands area diagrams), never an outside \
connector: draw.io (format mxgraph) for «diagrama», flowcharts and architecture; mermaid as its text form; dbml for a \
database or ER diagram («diagrama de BD»); excalidraw for a whiteboard («pizarra»).";

pub const LIST_TOOL: &str = "app_commands";
pub const CALL_TOOL: &str = "app_call";
/// The script — see `crate::app_script`. Offered only where the run's provider has scripts on
/// ([`crate::app_script::enabled_for`]); whoever lists the tools leaves it out otherwise.
pub const RUN_TOOL: &str = "app_run";

pub fn is_tool(name: &str) -> bool {
    name == LIST_TOOL || name == CALL_TOOL || name == RUN_TOOL
}

/// The tools' definitions. Short: they ride along on every turn. `acts`: a turn that may act —
/// otherwise `app_call` and `app_run` run reads only, and say so.
pub fn tools(acts: bool) -> Vec<Value> {
    tools_for(acts, true)
}

/// [`tools`] for a run that has `app_call` (`with_call`) or only the script — a local model's
/// (`local_agent::tools`). Without it, no description may send the model to `app_call`: a small model
/// told to use a tool it was never given invents the call, retries it, and pays for every try
/// (2026-11-24).
pub fn tools_for(acts: bool, with_call: bool) -> Vec<Value> {
    let list_description = if with_call {
        "Everything CodeFlow can do, as commands you can call with app_call: "
    } else {
        "Everything CodeFlow can do, as commands a script calls with app.call in app_run: "
    };
    let run_description = if with_call { crate::app_script::DESCRIPTION } else { crate::app_script::DESCRIPTION_SCRIPT_ONLY };
    let mut all = vec![
        json!({
            "name": LIST_TOOL,
            "description": format!("{list_description}boards (Azure, Jira, Linear, Monday), pull requests of every provider, remote hosts and buckets, the code reviewer and its findings, dependency alerts, flows, notes, services, containers, databases, the API client, settings… Search by words; without a query, the areas. Use it when no other tool covers what you need."),
            "inputSchema": {"type": "object", "properties": {
                "query": {"type": "string", "description": "Words of what you want, e.g. \"jira issue\", \"remote files\", \"review findings\""},
                "area": {"type": "string", "description": "Only this area (as listed)"}
            }},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false}
        }),
        json!({
            "name": CALL_TOOL,
            "description": "Call one of CodeFlow's commands (app_commands lists them, with their arguments), as the app's window calls it. Reads run at once; a destructive command waits for the user's yes; in plan mode only reads run. Stay in this run's workspace: app_commands says its ids and path.",
            "inputSchema": {"type": "object", "properties": {
                "command": {"type": "string"},
                "args": {"type": "object", "description": "The command's arguments by name, as app_commands lists them"}
            }, "required": ["command"]},
            "annotations": {"readOnlyHint": !acts, "destructiveHint": acts, "idempotentHint": !acts, "openWorldHint": true}
        }),
        json!({
            "name": RUN_TOOL,
            "description": run_description,
            "inputSchema": {"type": "object", "properties": {
                "title": {"type": "string", "description": "What the script does, in a few words of the user's language — shown to the user as the step's name"},
                "code": {"type": "string", "description": "The body of an async JavaScript function: use app.call(command, args), return what the user needs"}
            }, "required": ["title", "code"]},
            "annotations": {"readOnlyHint": !acts, "destructiveHint": false, "idempotentHint": false, "openWorldHint": true}
        }),
    ];
    if !with_call {
        all.retain(|tool| tool["name"] != CALL_TOOL);
    }
    all
}

/// Where a run is: what `app_call` keeps it to.
pub struct Scope<'a> {
    pub root: &'a str,
    pub session: &'a str,
    pub acts: bool,
    pub workspace_id: Option<String>,
    pub project: Option<crate::db::models::Project>,
    /// `app_run` is on for this run's provider: `app_call` may point a model at it when a task is
    /// turning into many calls ([`script_hint`]).
    pub scripts: bool,
    /// The run also has `app_call` — a CLI's does, a local model's does not ([`tools_for`]). A
    /// script's refusals say where to go instead accordingly.
    pub with_call: bool,
    /// The view the main window shows while the chat is asked (`pipelines`, `api:database`…), when
    /// the window said: `app_commands` lists that app's commands first ([`focus`]). Only an order —
    /// what a run may call is the same wherever the person is looking.
    pub on_screen: Option<String>,
    /// Where the run's own file tools may write (`codemap::mcp::Access`) — the same promise for the
    /// app's commands ([`write_refusal`]).
    pub limits: WriteLimits,
    /// A flow's own node calls, configured by a person (`flows::nodes::doors`): no model chose the
    /// command, so the switches that open a connection, host, broker or telemetry source *to models*
    /// do not hold it. Everything else does — blocked commands, the workspace, the repositories.
    pub person: bool,
}

/// Where a run that acts may change files, as its file tools are held to it (`codemap::mcp`):
/// `writable`, the repositories it works in and its own folder (empty: not confined); `excluded`, the
/// repositories its chat left out. Both canonical.
#[derive(Clone, Debug, Default)]
pub struct WriteLimits {
    pub writable: Vec<std::path::PathBuf>,
    pub excluded: Vec<std::path::PathBuf>,
}

impl Scope<'_> {
    /// Whether what this run reads leaves for a cloud engine. A CLI's run does — everything the MCP
    /// server answers goes to one — and it is the run that has `app_call`; a local model's has only
    /// scripts, and what it reads stays on this computer.
    pub fn cloud(&self) -> bool {
        self.with_call
    }
}

/// The catalogue's areas a view of the app is about, most its own first. A chat is most often asked
/// about what is on screen beside it, and the catalogue is long: 1,800 commands in a hundred areas,
/// listed forty at a time — the ones for the app in view should not be the ones cut.
fn focus(view: &str) -> &'static [&'static str] {
    match view {
        "graph" | "changes" => &["git_ops", "repos", "checkpoint", "publish"],
        "editor" => &["editor", "fs", "lsp", "tsserver", "tests", "debug", "npm", "notebook"],
        "pipelines" => &["ci"],
        "reviewer" => &["reviewer", "deps", "review_metrics", "quality"],
        "codemap" => &["codemap", "knowledge"],
        "env" => &["repo_env", "services"],
        "api" | "api:requests" => &["api", "mock"],
        // Mensajería is a section of Bases de datos, not an app of its own.
        "api:database" => &["db", "messaging"],
        "agents" => &["agents", "team", "team/chat", "crew", "sandbox", "skills"],
        "stories" => &["stories", "story_tests", "tickets", "ado"],
        "remote" => &["remote"],
        "notes" => &["notes", "note_relations", "meetings", "knowledge"],
        "diagrams" => &["diagrams"],
        "architecture" => &["architecture", "diagrams"],
        "design" => &["design"],
        "flows" => &["flows"],
        "containers" => &["containers", "containers_sandbox", "containers_envs", "containers_kube", "containers_local", "containers_market", "containers_azure", "observe"],
        "toolbox" => &["toolbox"],
        "chat" => &["chat", "chat_refs", "chat_lineage", "chat_attach"],
        _ => &[],
    }
}

/// Where `area` falls among the ones in view: its place in [`focus`], or past them all.
fn nearness(focused: &[&str], area: &str) -> usize {
    focused.iter().position(|a| *a == area).unwrap_or(focused.len())
}

fn signature(command: &Command) -> String {
    let args: Vec<String> = command.args.iter().map(|a| format!("{}{}: {}", a.name, if a.optional { "?" } else { "" }, a.ty)).collect();
    format!("{}({}) [{}] → {}", command.name, args.join(", "), command.risk, command.returns)
}

/// The commands a flow's «Acción de CodeFlow» node may call, for its picker: every one but the
/// blocked and the ones that stream to the window. Name, area, risk, arguments and the doc's first
/// sentence — what the node draws its form from.
pub fn flow_commands() -> Vec<Value> {
    CATALOG
        .iter()
        .filter(|c| c.risk != "blocked" && c.risk != "unsupported")
        .map(|c| {
            json!({
                "name": c.name,
                "area": c.area,
                "risk": c.risk,
                "doc": c.doc,
                "args": c.args.iter().map(|a| json!({ "name": a.name, "type": a.ty, "optional": a.optional })).collect::<Vec<_>>(),
            })
        })
        .collect()
}

/// The risk of one call before it is made — what a flow node needs to know to ask first.
pub fn risk_of(name: &str, args: &Value) -> Option<String> {
    let command = CATALOG.iter().find(|c| c.name == name.trim())?;
    let empty = serde_json::Map::new();
    Some(risk_of_call(command, args.as_object().unwrap_or(&empty)))
}

/// Spanish words a request is written in, as the catalogue (English) says them — enough for the
/// flow builder's pick ([`brief_for`]) to find `remote_queue_put` in «manda a la cola».
const SYNONYMS: &[(&str, &str)] = &[
    ("cola", "queue"), ("colas", "queue"), ("tabla", "table"), ("tablas", "table"), ("correo", "mail"), ("mensaje", "message"),
    ("mensajes", "message"), ("nota", "note"), ("notas", "note"), ("historia", "story"), ("historias", "story"), ("tablero", "board"),
    ("contenedor", "container"), ("contenedores", "container"), ("reunion", "meeting"), ("reunión", "meeting"), ("rama", "branch"),
    ("registro", "log"), ("registros", "log"), ("métrica", "metric"), ("metrica", "metric"), ("métricas", "metric"), ("alerta", "alert"),
    ("base", "db"), ("datos", "db"), ("consulta", "query"), ("archivo", "file"), ("archivos", "file"), ("diagrama", "diagram"),
    ("pizarra", "diagram"), ("servicio", "service"), ("servicios", "service"), ("prueba", "test"), ("pruebas", "test"),
    ("despliegue", "deploy"), ("blob", "blob"), ("bucket", "bucket"), ("agente", "agent"), ("agentes", "agent"), ("equipo", "team"),
    ("llavero", "keyvault"), ("secreto", "secret"), ("especificación", "spec"), ("especificaciones", "spec"), ("arquitectura", "architecture"),
    ("remoto", "remote"), ("servidor", "host"), ("traza", "trace"), ("trazas", "trace"), ("vulnerabilidad", "vulnerab"), ("dependencias", "deps"),
];

/// The commands that fit a request best, for the flow builder to choose from at design time — a
/// few lines instead of the catalogue (~1,900 commands, tens of thousands of tokens): each word of
/// the request (and its English word, [`SYNONYMS`]) scores where it appears, the name and area above
/// the doc. Then the areas, so the model knows what else there is. Never the blocked ones.
pub fn brief_for(request: &str, limit: usize) -> String {
    let lowered = request.to_lowercase();
    let mut words: Vec<String> = lowered
        .split(|c: char| !c.is_alphanumeric() && c != 'á' && c != 'é' && c != 'í' && c != 'ó' && c != 'ú' && c != 'ñ')
        .filter(|w| w.chars().count() >= 4)
        .map(str::to_string)
        .collect();
    let english: Vec<String> = words.iter().filter_map(|w| SYNONYMS.iter().find(|(es, _)| es == w).map(|(_, en)| en.to_string())).collect();
    words.extend(english);
    words.sort();
    words.dedup();
    let mut scored: Vec<(usize, &Command)> = CATALOG
        .iter()
        .filter(|c| callable(c))
        .map(|c| {
            let name = c.name.replace('_', " ");
            let doc = c.doc.to_lowercase();
            let score = words
                .iter()
                .map(|w| {
                    let stem = w.trim_end_matches('s');
                    if name.contains(stem) || c.area.contains(stem) { 2 } else if doc.contains(stem) { 1 } else { 0 }
                })
                .sum::<usize>();
            (score, c)
        })
        .filter(|(score, _)| *score >= 2)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    let mut out = String::new();
    for (_, command) in scored.iter().take(limit) {
        out.push_str(&format!("- {} — {}\n", signature(command), command.doc.chars().take(140).collect::<String>()));
    }
    let mut areas: Vec<&str> = CATALOG.iter().filter(|c| callable(c)).map(|c| c.area.as_str()).collect();
    areas.dedup();
    areas.sort();
    areas.dedup();
    out.push_str(&format!("(other areas: {})\n", areas.join(", ")));
    out
}

fn callable(command: &Command) -> bool {
    command.risk != "blocked" && command.risk != "unsupported"
}

/// `app_commands`: the areas, or the commands matching `query` (every word, in the name, the area or
/// the doc), with the run's ids first — what most commands are called with.
pub fn list(scope: &Scope, args: &Value) -> String {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_lowercase();
    let (query, area) = (text("query"), text("area"));
    let mut out = vec![here(scope)];
    let focused = scope.on_screen.as_deref().map(focus).unwrap_or_default();
    if query.is_empty() && area.is_empty() {
        let mut areas: Vec<(&str, usize)> = Vec::new();
        for command in CATALOG.iter().filter(|c| callable(c)) {
            match areas.iter_mut().find(|(name, _)| *name == command.area) {
                Some((_, n)) => *n += 1,
                None => areas.push((command.area.as_str(), 1)),
            }
        }
        let named = |rows: &[(&str, usize)]| rows.iter().map(|(a, n)| format!("{a} ({n})")).collect::<Vec<_>>().join(", ");
        let mut near: Vec<(&str, usize)> = areas.iter().copied().filter(|(a, _)| focused.contains(a)).collect();
        if near.is_empty() {
            out.push(format!("Areas (commands): {}", named(&areas)));
        } else {
            near.sort_by_key(|(a, _)| nearness(focused, a));
            areas.retain(|(a, _)| !focused.contains(a));
            out.push(format!("On screen now ({}): {}", scope.on_screen.as_deref().unwrap_or_default(), named(&near)));
            out.push(format!("Other areas (commands): {}", named(&areas)));
        }
        out.push("Search with query (words) and/or area.".into());
        return out.join("\n");
    }
    let words: Vec<String> = query.split_whitespace().map(str::to_string).collect();
    let mut found: Vec<&Command> = CATALOG
        .iter()
        .filter(|c| callable(c))
        .filter(|c| area.is_empty() || c.area.to_lowercase() == area || c.area.to_lowercase().ends_with(&format!("/{area}")))
        .filter(|c| {
            let hay = format!("{} {} {}", c.name.replace('_', " "), c.area, c.doc).to_lowercase();
            words.iter().all(|w| hay.contains(w.as_str()) || hay.contains(w.trim_end_matches('s')))
        })
        .collect();
    if found.is_empty() {
        out.push("No command matches. Try fewer or other words, or no query to see the areas.".into());
        return out.join("\n");
    }
    // What the app in view is about comes first, and among equals what names the words itself
    // rather than mentioning them in its doc; a stable sort, so the catalogue's order holds below.
    // Asked for one area, the person's view decides nothing.
    let names = |c: &Command| !words.is_empty() && words.iter().all(|w| c.name.contains(w.as_str()) || c.name.contains(w.trim_end_matches('s')));
    found.sort_by_key(|c| (if area.is_empty() { nearness(focused, &c.area) } else { 0 }, !names(c)));
    let shown = found.len().min(MAX_LISTED);
    for command in &found[..shown] {
        out.push(format!("- {} — {}", signature(command), command.doc));
    }
    if found.len() > shown {
        out.push(format!("({} more: narrow the query)", found.len() - shown));
    }
    if !scope.acts {
        out.push("Plan mode: only [read] commands run.".into());
    }
    out.join("\n")
}

fn here(scope: &Scope) -> String {
    let mut parts = Vec::new();
    if let Some(ws) = &scope.workspace_id {
        parts.push(format!("workspaceId={ws}"));
    }
    if let Some(project) = &scope.project {
        parts.push(format!("projectId={} ({}) path={}", project.id, project.name, project.local_path));
    } else {
        parts.push(format!("path={}", scope.root));
    }
    format!("This run: {}", parts.join(" · "))
}

/// The keys whose value is a filesystem path.
fn is_path_key(key: &str) -> bool {
    let key = key.to_ascii_lowercase();
    // Plurals too, for the lists the nested walk now reaches: `hostPaths`, `extraDirs`, `files`.
    let key = key.strip_suffix('s').filter(|k| !k.is_empty()).unwrap_or(&key);
    ["path", "dir", "directory", "folder", "cwd", "root", "repopath", "localpath", "file"].iter().any(|k| key == *k || key.ends_with(k))
}

/// Why `args` reach outside the run's workspace, or `None`.
///
/// **Every level, not only the top one.** Plenty of commands take their arguments as one struct —
/// `reviewer_run(request: RunRequest)`, `containers_run(spec)`, `approve_hybrid_plan(checks)` — and
/// a check that read only the top-level strings let a nested `request.repoPath` name any folder on
/// the machine (2026-11-18). Objects and arrays are walked, and each string is judged by the key it
/// sits under.
///
/// `area` is the command's (`remote`, `db`…): it decides what a bare `id` names, and whether a
/// `path` is this machine's at all — a remote host's `/etc/x` is not.
fn outside(scope: &Scope, area: &str, args: &serde_json::Map<String, Value>, roots: &[String]) -> Option<String> {
    for (key, value) in args {
        let text = match value {
            Value::Object(nested) => {
                if let Some(why) = outside(scope, area, nested, roots) {
                    return Some(why);
                }
                continue;
            }
            Value::Array(items) => {
                for item in items {
                    match item {
                        Value::Object(nested) => {
                            if let Some(why) = outside(scope, area, nested, roots) {
                                return Some(why);
                            }
                        }
                        // A list of plain strings is judged by the key that holds it: `paths: [...]`.
                        Value::String(_) => {
                            let mut one = serde_json::Map::new();
                            one.insert(key.clone(), item.clone());
                            if let Some(why) = outside(scope, area, &one, roots) {
                                return Some(why);
                            }
                        }
                        _ => {}
                    }
                }
                continue;
            }
            Value::String(text) => text.as_str(),
            _ => continue,
        };
        match key.as_str() {
            "workspaceId" | "workspace_id" => {
                if let Some(ws) = &scope.workspace_id {
                    if text != ws {
                        return Some(format!("{key} {text} is not this run's workspace ({ws})"));
                    }
                }
            }
            "projectId" | "project_id" => {
                if scope.workspace_id.is_some() && !roots.is_empty() {
                    let known = crate::ai_usage::with_conn(|conn| {
                        crate::db::queries::list_projects(conn, scope.workspace_id.as_deref().unwrap_or_default()).map(|all| all.iter().any(|p| p.id == text)).unwrap_or(false)
                    });
                    if known == Some(false) {
                        return Some(format!("{key} {text} is not a repository of this run's workspace"));
                    }
                }
            }
            // A remote host, by the name most remote commands give it. In `remote_upload_file` the
            // `id` is the transfer's and the host is `hostId`, so a bare `id` beside one is not it.
            "hostId" | "host_id" => {
                if let Some(why) = foreign_host(scope, text) {
                    return Some(why);
                }
            }
            "connectionId" | "connection_id" => {
                if let Some(ws) = &scope.workspace_id {
                    let row = crate::ai_usage::with_conn(|conn| crate::db::datasource_queries::get_connection(conn, text).ok().flatten()).flatten();
                    if let Some(row) = row {
                        // A connection shared with some workspaces asks the share list.
                        let shared_here = row.scope == crate::db::scope_shares::SCOPE_SHARED
                            && crate::ai_usage::with_conn(|conn| {
                                crate::db::scope_shares::reaches(conn, &row.scope, &row.workspace_id, &row.id, ws)
                            })
                            .unwrap_or(false);
                        if !shared_here && !connection_belongs(&row.workspace_id, &row.scope, ws) {
                            return Some(format!("{key} {text} is a database connection of another workspace"));
                        }
                    }
                }
            }
            // A story's test cases are asked for by the story's id, or its set's, which name no
            // workspace: they are held to this run's here (2026-12-05).
            "storyId" | "story_id" | "batchId" | "batch_id" if area == "story_tests" => {
                if let Some(ws) = &scope.workspace_id {
                    let owner = crate::ai_usage::with_conn(|conn| crate::story_tests::store::workspace_of(conn, text, key.starts_with("batch"))).flatten();
                    if owner.is_some_and(|owner| owner != *ws) {
                        return Some(format!("{key} {text} is a story of another workspace"));
                    }
                }
            }
            _ if area != "remote" && is_path_key(key) && std::path::Path::new(text).is_absolute() => {
                let path = resolved(std::path::Path::new(text));
                let temp = resolved(&std::env::temp_dir());
                let inside = roots.iter().any(|root| path.starts_with(resolved(std::path::Path::new(root)))) || path.starts_with(&temp);
                if !inside {
                    return Some(format!("{key} {text} is outside this run's workspace"));
                }
            }
            // A relative path is the command's to place; one that climbs (`../../etc`) could be
            // placed anywhere, so it is not taken.
            _ if area != "remote" && is_path_key(key) && std::path::Path::new(text).components().any(|c| c == std::path::Component::ParentDir) => {
                return Some(format!("{key} {text} climbs out with `..`: give the absolute path inside this run's workspace"));
            }
            _ => {}
        }
    }
    None
}

/// `path` as the filesystem will take it, for comparing against a root: `.` and `..` folded away
/// (`Path::starts_with` compares components, and `/repo/../etc` starts with `/repo`), and links
/// followed as far as the path exists — a link inside the workspace to `/etc` leads to `/etc`. A tail
/// that does not exist yet (a file about to be written) is kept as written, already folded.
/// (2026-11-24.)
fn resolved(path: &std::path::Path) -> std::path::PathBuf {
    use std::path::{Component, PathBuf};
    let mut folded = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                folded.pop();
            }
            other => folded.push(other.as_os_str()),
        }
    }
    let mut existing = folded.as_path();
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    loop {
        if let Ok(real) = std::fs::canonicalize(existing) {
            return tail.iter().rev().fold(real, |acc, part| acc.join(part));
        }
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name);
                existing = parent;
            }
            _ => return folded,
        }
    }
}

/// Why remote host `id` is not this run's workspace's, or `None` — also when there is no workspace
/// to hold it to, or the database will not answer (the command then fails on its own).
fn foreign_host(scope: &Scope, id: &str) -> Option<String> {
    let ws = scope.workspace_id.as_ref()?;
    let known = crate::ai_usage::with_conn(|conn| crate::db::remote_queries::host_ids(conn, ws).ok())??;
    (!belongs(&known, id)).then(|| format!("remote host {id} is not one of this workspace's"))
}

/// Why a command that changes something would do it in a repository this run may not write in, or
/// `None`. `repos`: the workspace's repositories, `(id, path)`. Every path the arguments name (at any
/// depth, by the keys [`is_path_key`] knows) and every `projectId` is judged: inside one the chat left
/// out, refused; inside a repository of the workspace that is not one the run works in, refused.
/// Anything else — the temporary folder, a file outside every repository — is [`outside`]'s to judge.
fn write_refusal(limits: &WriteLimits, args: &serde_json::Map<String, Value>, repos: &[(String, String)]) -> Option<String> {
    if limits.writable.is_empty() && limits.excluded.is_empty() {
        return None;
    }
    let mut targets: Vec<std::path::PathBuf> = Vec::new();
    fn walk(key: &str, value: &Value, repos: &[(String, String)], out: &mut Vec<std::path::PathBuf>) {
        match value {
            Value::String(text) => {
                if matches!(key, "projectId" | "project_id") {
                    if let Some((_, path)) = repos.iter().find(|(id, _)| id == text) {
                        out.push(resolved(std::path::Path::new(path)));
                    }
                } else if is_path_key(key) && std::path::Path::new(text).is_absolute() {
                    out.push(resolved(std::path::Path::new(text)));
                }
            }
            Value::Array(items) => items.iter().for_each(|item| walk(key, item, repos, out)),
            Value::Object(map) => map.iter().for_each(|(k, v)| walk(k, v, repos, out)),
            _ => {}
        }
    }
    for (key, value) in args {
        walk(key, value, repos, &mut targets);
    }
    let repo_roots: Vec<std::path::PathBuf> = repos.iter().filter(|(_, path)| !path.is_empty()).map(|(_, path)| resolved(std::path::Path::new(path))).collect();
    for target in targets {
        if let Some(root) = limits.excluded.iter().find(|root| target.starts_with(root)) {
            return Some(format!("{} is a repository this chat left out — the user can add it in the chat's «repos»", root.display()));
        }
        if limits.writable.is_empty() || limits.writable.iter().any(|root| target.starts_with(root)) {
            continue;
        }
        if let Some(root) = repo_roots.iter().find(|root| target.starts_with(root)) {
            return Some(format!("{} is not one of the repositories this chat works in — the user can add it in the chat's «repos»", root.display()));
        }
    }
    None
}

/// The saved host a Remoto command acts on: its `hostId`, the `id` of `row` (`remote_update_host`),
/// or a bare `id` that is a host's. A bare `id` can be a transfer's, a forward's or a snippet's: it
/// names no host then, and there is no host's switch to answer to.
fn remote_host_of(args: &serde_json::Map<String, Value>) -> Option<crate::db::models::RemoteHostRow> {
    let id = args
        .get("hostId")
        .or_else(|| args.get("row").and_then(|row| row.get("id")))
        .or_else(|| args.get("id"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    crate::ai_usage::with_conn(|conn| crate::db::remote_queries::get_host(conn, &id).ok().flatten()).flatten()
}

/// What a host lets models do, from its spec (`ai_access`). A host saved before the switch existed
/// has none written and keeps what it had: open, every change still asked where the catalogue asks.
/// Closing it is the person's call, not an upgrade's (2026-12-14).
pub(crate) fn remote_access(spec: &str) -> crate::agentcli::AiAccess {
    use crate::agentcli::AiAccess;
    let parsed: Value = serde_json::from_str(spec).unwrap_or(Value::Null);
    match parsed.get("ai_access") {
        None | Some(Value::Null) => AiAccess::Write,
        Some(value) => match value.as_str() {
            Some("read") => AiAccess::Read,
            Some("write") => AiAccess::Write,
            _ => AiAccess::None,
        },
    }
}

/// Whether a Remoto command may run on a host opened to models at `access` — the database
/// connections' rule (`db_gate`), with one difference: on a database only a statement that changes
/// data is a change, and on a host every command that is not a read is (a folder, a queue, a
/// snapshot). Downloading is reading the host, and letting go of its sessions touches nothing on it.
fn remote_gate(access: crate::agentcli::AiAccess, name: &str, risk: &str) -> Result<(), String> {
    use crate::agentcli::AiAccess;
    let changes = risk != "read" && !matches!(name, "remote_download_file" | "remote_close_files" | "remote_disconnect_host");
    match (access, changes) {
        (AiAccess::None, _) => Err("this remote host is not open to models («Sin acceso»): the user can open it in the host's «Acceso de IA»".into()),
        (AiAccess::Read, true) => Err("this remote host is open to models for reading only («Solo lectura»)".into()),
        _ => Ok(()),
    }
}

/// A host's spec with the switch for models set to `was` — a string (as the command takes it) or an
/// object. `None` leaves a host saved before the switch as it was.
fn set_host_switch(spec: &mut Value, was: Option<&str>) {
    let write = |object: &mut serde_json::Map<String, Value>| match was {
        Some(was) => {
            object.insert("ai_access".into(), Value::String(was.to_string()));
        }
        None => {
            object.remove("ai_access");
        }
    };
    match spec {
        Value::Object(object) => write(object),
        Value::String(text) => {
            if let Ok(Value::Object(mut object)) = serde_json::from_str::<Value>(text) {
                write(&mut object);
                *text = Value::Object(object).to_string();
            }
        }
        _ => {}
    }
}

/// The hosts a model may not see, taken out of `remote_load_tree`'s answer — «Sin acceso» says the
/// chats and agents neither see nor use them.
fn strip_closed_hosts(answer: &mut Value) {
    if let Some(Value::Array(hosts)) = answer.get_mut("hosts") {
        hosts.retain(|host| {
            let spec = host.get("spec").and_then(Value::as_str).unwrap_or_default();
            !matches!(remote_access(spec), crate::agentcli::AiAccess::None)
        });
    }
}

/// Whether `path` is inside one of `roots` or the temporary folder, once `.`, `..` and links are
/// resolved. A relative path is not: where it lands is the process's working folder.
fn inside_roots(path: &str, roots: &[String]) -> bool {
    let path = std::path::Path::new(path);
    if !path.is_absolute() {
        return false;
    }
    let path = resolved(path);
    let temp = resolved(&std::env::temp_dir());
    roots.iter().any(|root| path.starts_with(resolved(std::path::Path::new(root)))) || path.starts_with(&temp)
}

fn belongs(ids: &[String], id: &str) -> bool {
    ids.iter().any(|known| known == id)
}

/// A connection is this workspace's when it sits on its shelf or on every shelf — the same rule
/// the database tree is loaded by (`datasource_queries::load_tree`).
fn connection_belongs(row_workspace: &str, row_scope: &str, workspace: &str) -> bool {
    row_workspace == workspace || row_scope == "global"
}

/// Whether a database command may run on a connection the user opened to models at `access`.
///
/// The connection's own switch (`ai_access` in its spec, «Sin acceso» / read / write) is what the
/// `db_read` and `db_write` tools answer to; without this the same connection was reachable through
/// `app_call` whatever it said, `db_execute` included (2026-11-18). What changes data needs write —
/// and is `destructive` in the catalogue, so the user still sees each one — and everything else
/// needs at least read.
fn db_gate(access: crate::agentcli::AiAccess, changes_data: bool) -> Result<(), String> {
    use crate::agentcli::AiAccess;
    match (access, changes_data) {
        (AiAccess::None, _) => Err("this connection is not open to models («Sin acceso»): the user can open it in its settings".into()),
        (AiAccess::Read, true) => Err("this connection is open to models for reading only".into()),
        _ => Ok(()),
    }
}

/// Whether a «Mensajería» command may run on a broker connection: only on one of the run's
/// workspace, only when the person opened it to models, and what publishes or empties only where
/// that switch says write (it is `destructive` in the catalogue, so the person still sees each).
/// A source of telemetry answers a model only in its own workspace, and only once the person
/// opened it: its log lines and its traces are whatever the services wrote.
fn observe_gate(row: &crate::observe::Source, workspace: Option<&str>) -> Result<(), String> {
    if workspace.is_some_and(|ws| ws != row.workspace_id) {
        return Err(format!("sourceId {} is a telemetry source of another workspace", row.id));
    }
    if !row.spec.open_to_models() {
        return Err("this telemetry source is not open to models («Sin acceso»): the user can open it in its settings".into());
    }
    Ok(())
}

fn messaging_gate(row: &crate::messaging::Connection, workspace: Option<&str>, changes: bool) -> Result<(), String> {
    use crate::messaging::AiAccess;
    if workspace.is_some_and(|ws| ws != row.workspace_id) {
        return Err(format!("connectionId {} is a broker connection of another workspace", row.id));
    }
    match (row.spec.access(), changes) {
        (AiAccess::None, _) => Err("this broker connection is not open to models («Sin acceso»): the user can open it in its settings".into()),
        (AiAccess::Read, true) => Err("this broker connection is open to models for reading only".into()),
        _ => Ok(()),
    }
}

/// A command a run may make, with its arguments, once every gate but the user's yes has passed.
#[derive(Debug)]
pub(crate) struct Admitted {
    pub name: String,
    pub risk: String,
    pub args: serde_json::Map<String, Value>,
    signature: String,
    /// The API client's: its records carry credentials, masked on the way out and put back on the
    /// way in (`db::api_secrets::mask_for_model`).
    api: bool,
    /// For `quality_list_findings`: the run's workspace and whether its answer leaves for a cloud
    /// engine. Findings about a note follow the note (`note_reach::strip_findings`).
    findings_for: Option<(Option<String>, bool)>,
    /// The run's workspace — what the change a write makes is announced under ([`announce_change`]).
    workspace: Option<String>,
    /// The catalogue's area (`notes`, `diagrams`…): which app's view the change is for.
    area: String,
}

impl Admitted {
    pub fn destructive(&self) -> bool {
        self.risk == "destructive"
    }
}

/// Everything that bounds a call short of asking the user: the command exists and may be called by
/// a model, plan mode runs reads only, its required arguments are there, it stays in the run's
/// workspace, and a database command answers to that connection's switch. `raw_args` is the call's
/// `args` as the model sent them — an object, or that object as JSON text.
pub(crate) fn admit(scope: &Scope, name: &str, raw_args: Option<&Value>) -> Result<Admitted, String> {
    let name = name.trim();
    let Some(command) = CATALOG.iter().find(|c| c.name == name) else {
        return Err(format!("no command named {name:?} — app_commands lists them"));
    };
    match command.risk.as_str() {
        "blocked" => return Err(format!("{name} is not available to a model: it handles secrets or the approvals you are held to")),
        "unsupported" => return Err(format!("{name} streams to the window and cannot be called from here")),
        "read" => {}
        _ if !scope.acts => return Err(format!("{name} changes something ({}), and this is plan mode: only [read] commands run", command.risk)),
        _ => {}
    }
    let mut call_args = match raw_args {
        None | Some(Value::Null) => serde_json::Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(Value::String(raw)) => match serde_json::from_str::<Value>(raw) {
            Ok(Value::Object(map)) => map,
            _ => return Err("args must be an object".into()),
        },
        Some(_) => return Err("args must be an object".into()),
    };
    keep_models_switch(name, &mut call_args);
    // **A flow a model saves never carries trust.** Trust says the user looked at what the flow runs;
    // the editor's own autosave keeps it because the user wrote the change. A model's change keeps it
    // only where it did not touch what runs (the hash still matches), so a changed command waits for
    // the user's review like an accepted AI proposal does (`flow_queries::save_spec`).
    if name == "flows_save_flow" {
        call_args.insert("keepTrust".into(), Value::Bool(false));
    }
    if command.area == "flows" {
        if let Some(why) = flow_elsewhere(scope, &call_args) {
            return Err(format!("Not called: {why}."));
        }
    }
    let mut risk = risk_of_call(command, &call_args);
    let missing: Vec<&str> = command.args.iter().filter(|a| !a.optional && !call_args.contains_key(&a.name)).map(|a| a.name.as_str()).collect();
    if !missing.is_empty() {
        return Err(format!("missing arguments: {} — {}", missing.join(", "), signature(command)));
    }
    let roots: Vec<String> = {
        let mut roots = vec![scope.root.to_string()];
        if let Some(ws) = &scope.workspace_id {
            if let Some(Ok(projects)) = crate::ai_usage::with_conn(|conn| crate::db::queries::list_projects(conn, ws)) {
                roots.extend(projects.into_iter().map(|p| p.local_path).filter(|p| !p.is_empty()));
            }
        }
        roots
    };
    if let Some(why) = outside(scope, &command.area, &call_args, &roots) {
        return Err(format!("Not called: {why}."));
    }
    // The repositories the chat left out stay untouched through the app's commands too, as through
    // its own file tools — the «repos» chip's promise (2026-12-14). Reads go anywhere.
    if risk != "read" && command.area != "remote" {
        let repos: Vec<(String, String)> = scope
            .workspace_id
            .as_deref()
            .and_then(|ws| crate::ai_usage::with_conn(|conn| crate::db::queries::list_projects(conn, ws).ok()).flatten())
            .unwrap_or_default()
            .into_iter()
            .map(|p| (p.id, p.local_path))
            .collect();
        if let Some(why) = write_refusal(&scope.limits, &call_args, &repos) {
            return Err(format!("Not called: {why}."));
        }
    }
    if command.area == "remote" {
        if let Some(host) = remote_host_of(&call_args) {
            if scope.workspace_id.as_deref().is_some_and(|ws| ws != host.workspace_id) {
                return Err(format!("Not called: remote host {} is not one of this workspace's.", host.id));
            }
            if !scope.person {
                remote_gate(remote_access(&host.spec), name, &risk).map_err(|why| format!("Not called: {why}."))?;
            }
        }
        // The switch is the person's: a host a model saves keeps the one it had, and one it creates
        // is born closed, as a database connection is — the person opens it.
        match name {
            "remote_create_host" => {
                if let Some(spec) = call_args.get_mut("spec") {
                    set_host_switch(spec, Some(""));
                }
            }
            "remote_update_host" => {
                let was = remote_host_of(&call_args).and_then(|host| {
                    let parsed: Value = serde_json::from_str(&host.spec).ok()?;
                    parsed.get("ai_access").and_then(Value::as_str).map(str::to_string)
                });
                if let Some(spec) = call_args.get_mut("row").and_then(|row| row.get_mut("spec")) {
                    set_host_switch(spec, was.as_deref());
                }
            }
            _ => {}
        }
        // A download writes on this machine: inside the run's repositories or the temporary folder
        // it runs as a write; anywhere else the person says yes first (2026-12-14).
        if name == "remote_download_file" && risk != "destructive" {
            let local = call_args.get("localPath").and_then(Value::as_str).unwrap_or_default();
            if !inside_roots(local, &roots) {
                risk = "destructive".into();
            }
        }
    }
    // The notes and meetings a model may touch through the window's commands (`note_reach`): its
    // workspace's, and for a cloud engine never what sits in a local-only book.
    if crate::note_reach::concerns(&command.name) {
        let why = crate::ai_usage::with_conn(|conn| crate::note_reach::refusal(conn, scope.workspace_id.as_deref(), scope.cloud(), &command.name, &call_args)).flatten();
        if let Some(why) = why {
            return Err(format!("Not called: {why}."));
        }
    }
    if command.area == "db" {
        if let Some(id) = call_args.get("connectionId").and_then(Value::as_str) {
            let spec = crate::ai_usage::with_conn(|conn| crate::db::datasource_queries::get_connection(conn, id).ok().flatten().map(|row| row.spec)).flatten();
            if let Some(spec) = spec.filter(|_| !scope.person) {
                db_gate(crate::agentcli::AiAccess::of_spec(&spec), risk == "destructive").map_err(|why| format!("Not called: {why}."))?;
            }
        }
    }
    if command.area == "messaging" {
        if let Some(id) = call_args.get("connectionId").and_then(Value::as_str) {
            let row = crate::ai_usage::with_conn(|conn| crate::messaging::store::get(conn, id).ok().flatten()).flatten();
            let Some(row) = row else { return Err(format!("Not called: there is no broker connection {id} — messaging_list_connections lists them.")) };
            if scope.person {
                if scope.workspace_id.as_deref().is_some_and(|ws| ws != row.workspace_id) {
                    return Err(format!("Not called: connectionId {id} is a broker connection of another workspace."));
                }
            } else {
                messaging_gate(&row, scope.workspace_id.as_deref(), risk != "read").map_err(|why| format!("Not called: {why}."))?;
            }
        }
    }
    if command.area == "observe" {
        if let Some(id) = call_args.get("sourceId").and_then(Value::as_str) {
            let row = crate::ai_usage::with_conn(|conn| crate::observe::store::get(conn, id).ok().flatten()).flatten();
            let Some(row) = row else { return Err(format!("Not called: there is no telemetry source {id} — observe_list_sources lists them.")) };
            if scope.person {
                if scope.workspace_id.as_deref().is_some_and(|ws| ws != row.workspace_id) {
                    return Err(format!("Not called: sourceId {id} is a telemetry source of another workspace."));
                }
            } else {
                observe_gate(&row, scope.workspace_id.as_deref()).map_err(|why| format!("Not called: {why}."))?;
            }
        }
    }
    let findings_for = (name == "quality_list_findings").then(|| (scope.workspace_id.clone(), scope.cloud()));
    let workspace = scope.workspace_id.clone().or_else(|| call_args.get("workspaceId").and_then(Value::as_str).map(str::to_string));
    Ok(Admitted { name: name.to_string(), risk, args: call_args, signature: signature(command), api: command.area == "api" || name.starts_with("api_"), findings_for, workspace, area: command.area.clone() })
}

/// The actions of `containers_act` that only start, stop or reshape what is there, and can be
/// undone by the opposite action. Any other — `remove`, `delete`, `prune`, `kill`, `down`, `undo`, an
/// action added later — waits for the user's yes.
const CONTAINER_ACTIONS_UNDONE: &[&str] = &["start", "stop", "restart", "pause", "unpause", "rename", "scale", "suspend", "resume", "cordon", "uncordon", "trigger", "up", "useContext"];

/// How risky this call is: the catalogue's risk, read off the name, raised by what the arguments say
/// where one command does very different things — `containers_act` starts a container or deletes a
/// cluster's pods by its `action` (2026-11-24).
/// The commands that commit, or open or merge a pull request — see [`risk_of_call`]. Pushes are
/// `destructive` in the catalogue already.
const GIT_PUBLISHING: &[&str] = &[
    "commit",
    "amend_commit",
    "collab_commit",
    "scaffold_initial_commit",
    "create_pull_request",
    "merge_pull_request",
    "merge_pr_link",
    "act_on_pull_request",
];

fn risk_of_call(command: &Command, args: &serde_json::Map<String, Value>) -> String {
    if command.name == "containers_act" {
        let action = args.get("action").and_then(Value::as_str).unwrap_or_default();
        if !CONTAINER_ACTIONS_UNDONE.contains(&action) {
            return "destructive".into();
        }
    }
    // A team whose members ask nothing (`team::Policy::permissions`): saving one like that, or
    // starting a run with it, is the user's to approve — a model does not hand agents «Completo».
    let full = |policy: Option<&Value>| policy.and_then(|p| p.get("permissions")).and_then(Value::as_str) == Some(crate::team::FULL_PERMISSIONS);
    // What leaves the working tree for the repository's history or for the team — a commit, a pull
    // request, its merge — is the user's yes, like a push already is: the chat does it only when
    // asked (user, 2026-12-07), and asking is answered by the approval, not by the model's reading.
    if GIT_PUBLISHING.contains(&command.name.as_str()) {
        return "destructive".into();
    }
    // A service's operation: one that only reads is a read; a post, an update, a message sent is
    // the user's yes, like any request that leaves the computer (`api_send_http`).
    if command.name == "flows_connector_call" {
        let connector = args.get("connector").and_then(Value::as_str).unwrap_or_default();
        let operation = args.get("operation").and_then(Value::as_str).unwrap_or_default();
        let reads = crate::flows::connectors::find(connector).and_then(|c| c.operation(operation)).is_some_and(crate::flows::triggers::more::reads);
        return if reads { "read".into() } else { "destructive".into() };
    }
    match command.name.as_str() {
        "team_save" if full(args.get("team").and_then(|team| team.get("policy"))) => return "destructive".into(),
        "team_start" if full(args.get("policy")) => return "destructive".into(),
        _ => {}
    }
    command.risk.clone()
}

/// The call itself: the window's own `invoke` (`flows::bridge`), its answer as the window got it —
/// not yet scrubbed (see [`scrub`] and [`scrub_value`]).
pub(crate) async fn invoke(app: &AppHandle, admitted: &Admitted) -> Result<Value, String> {
    invoke_within(app, admitted, CALL_TIMEOUT, tokio_util::sync::CancellationToken::new()).await
}

/// The longest one command is waited for.
pub(crate) const CALL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(180);

/// [`invoke`], given up after `timeout` or when `cancel` fires — a script's Stop and what is left of
/// its clock (`app_script::run`). Giving up tells the window too (`flows::bridge::ask`), so what it
/// started for the call is dropped. A failure's text is scrubbed like an answer: a command's error
/// can quote the URL, the header or the connection string it failed on.
pub(crate) async fn invoke_within(app: &AppHandle, admitted: &Admitted, timeout: std::time::Duration, cancel: tokio_util::sync::CancellationToken) -> Result<Value, String> {
    let mut args = Value::Object(admitted.args.clone());
    // The API client's credentials are never a model's to read: what it was shown is the mask, and
    // a record it sends back to change something else keeps the credential it had.
    if admitted.api && admitted.risk != "read" {
        let db = app.state::<crate::db::Db>();
        crate::db::api_secrets::restore_masked(&db, &crate::db::api_secrets::os_store(), &mut args).map_err(|why| format!("Not called: {} {why}.", admitted.name))?;
    }
    let payload = json!({ "command": admitted.name, "args": args });
    let mut answer = crate::flows::bridge::ask(app, "app.invoke", payload, timeout, cancel).await.map_err(|error| scrub(app, &error))?;
    if admitted.risk != "read" {
        announce_change(app, admitted);
    }
    if admitted.name == "remote_load_tree" {
        strip_closed_hosts(&mut answer);
    }
    if admitted.api {
        crate::db::api_secrets::mask_for_model(&mut answer);
    }
    if let Some((workspace, cloud)) = &admitted.findings_for {
        let stripped = crate::ai_usage::with_conn(|conn| crate::note_reach::strip_findings(conn, workspace.as_deref(), *cloud, &mut answer));
        // Without the database nothing says which notes are local-only: no note's findings leave.
        if stripped.is_none() {
            if let Value::Array(findings) = &mut answer {
                findings.retain(|finding| !finding.get("path").and_then(Value::as_str).is_some_and(|path| path.starts_with(crate::docs_check::NOTE_PREFIX)));
            }
        }
    }
    Ok(answer)
}

/// A write a model made, told to every window so the app it belongs to shows it at once.
///
/// The call runs in the main window's `invoke` (`flows::bridge`), straight to the command: the
/// store of the app that owns the record — Notes, Diagrams, the API client… — never hears of it, and
/// it kept showing what it had until a workspace switch read everything again (2026-12-14: "no
/// aparece altiro, hay que cambiarse de workspace y volver a entrar"). Islands and satellites hold
/// their own copy, so it is an event and not a call in the main window.
///
/// Told, never polled: one event per write, and a burst of them (a script's loop) is folded into one
/// per app and record ([`ANNOUNCE_QUIET`] after the last). Notes, diagrams, designs and database
/// connections already had their event (a flow's or an agent's write); the rest get `app:changed`
/// with the area and the command, and a store re-reads only when the command is one that changes
/// what it shows.
fn announce_change(app: &AppHandle, admitted: &Admitted) {
    let (event, payload) = change_event(&admitted.area, &admitted.name, &admitted.args, admitted.workspace.as_deref());
    let key = format!("{event}\u{1}{payload}");
    let generation = {
        let mut pending = ANNOUNCED.lock().unwrap_or_else(|poison| poison.into_inner());
        let slot = pending.entry(key.clone()).or_insert(0);
        *slot += 1;
        *slot
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ANNOUNCE_QUIET).await;
        {
            let mut pending = ANNOUNCED.lock().unwrap_or_else(|poison| poison.into_inner());
            if pending.get(&key) != Some(&generation) {
                return;
            }
            pending.remove(&key);
        }
        use tauri::Emitter;
        let _ = app.emit(event, payload);
    });
}

/// The event a write is announced with, and its payload — see [`announce_change`].
fn change_event(area: &str, name: &str, args: &serde_json::Map<String, Value>, workspace: Option<&str>) -> (&'static str, Value) {
    // `hostId` first: in Remoto's transfers the bare `id` is the transfer's.
    let id = ["hostId", "id", "noteId", "diagramId", "designId"].iter().find_map(|key| args.get(*key).and_then(Value::as_str));
    match area {
        "notes" | "note_relations" => ("notes:changed", json!({ "workspaceId": workspace, "noteId": id })),
        "diagrams" => ("diagrams:changed", json!({ "workspaceId": workspace, "diagramId": id })),
        "design" => ("design:changed", json!({ "workspaceId": workspace, "designId": id })),
        "db" if DB_TREE_WRITE.is_match(name) => ("db:connections-changed", json!(workspace)),
        _ => ("app:changed", json!({ "area": area, "command": name, "workspaceId": workspace, "id": id })),
    }
}

/// How long a burst of writes to one record is waited out before its app is told once.
const ANNOUNCE_QUIET: std::time::Duration = std::time::Duration::from_millis(250);

/// The announcements waiting out [`ANNOUNCE_QUIET`], by event and payload, with the latest write's
/// number: only the task of the last one emits.
static ANNOUNCED: LazyLock<std::sync::Mutex<std::collections::HashMap<String, u64>>> = LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// The database commands that change the connections tree (connections, their folders, consoles) —
/// not a statement run on one, which the list does not show.
static DB_TREE_WRITE: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"connection|group|console").expect("valid pattern"));

/// Whether models may use a messaging connection or an observability source is a switch the person
/// sets on it. A model may save one (asked first), but not move that switch: a record it saves
/// keeps the switch it had, and a new one is born closed — done before the person is asked, so what
/// they approve is what is saved.
/// A flow named by id (`id`, `flowId`) that the run's workspace does not reach — its home, a global
/// one, or one shared with it. An id that is not a flow's (a folder, a run, a credential) says nothing.
fn flow_elsewhere(scope: &Scope, args: &serde_json::Map<String, Value>) -> Option<String> {
    let workspace = scope.workspace_id.as_deref()?;
    let id = ["id", "flowId"].iter().find_map(|key| args.get(*key).and_then(Value::as_str))?;
    let meta = crate::ai_usage::with_conn(|conn| crate::db::flow_queries::get_meta(conn, id).ok().flatten()).flatten()?;
    (!meta.reaches(workspace)).then(|| format!("the flow {:?} belongs to another workspace", meta.name))
}

fn keep_models_switch(name: &str, args: &mut serde_json::Map<String, Value>) {
    let key = match name {
        "messaging_save_connection" => "connection",
        "observe_save_source" => "source",
        _ => return,
    };
    let Some(record) = args.get_mut(key).and_then(Value::as_object_mut) else { return };
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let was = if id.is_empty() {
        None
    } else if key == "connection" {
        crate::ai_usage::with_conn(|conn| crate::messaging::store::get(conn, &id).ok().flatten().map(|kept| kept.spec.ai_access)).flatten()
    } else {
        crate::ai_usage::with_conn(|conn| crate::observe::store::get(conn, &id).ok().flatten().map(|kept| kept.spec.ai_access)).flatten()
    };
    set_models_switch(record, was.as_deref().unwrap_or_default());
}

/// Writes `was` as the record's switch for models (`spec.aiAccess`), whatever it brought.
fn set_models_switch(record: &mut serde_json::Map<String, Value>, was: &str) {
    if let Some(spec) = record.get_mut("spec").and_then(Value::as_object_mut) {
        spec.insert("aiAccess".into(), Value::String(was.to_string()));
    }
}

/// `app_call`: one command, with everything this module's header says bounds it.
pub async fn call(app: &AppHandle, scope: &Scope<'_>, args: &Value) -> Result<String, String> {
    let name = args.get("command").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let admitted = admit(scope, &name, args.get("args"))?;
    if admitted.destructive() {
        let detail = format!("{}\n{}", admitted.signature, serde_json::to_string_pretty(&Value::Object(admitted.args.clone())).unwrap_or_default());
        crate::agentcli::approve_tool_use(app, scope.root, scope.session, &format!("CodeFlow · {name}"), &detail)
            .await
            .map_err(|said| if said.trim().is_empty() { format!("The user did not approve {name}.") } else { format!("The user did not approve {name}: {said}") })?;
    }
    let answer = invoke(app, &admitted).await?;
    let text = match answer {
        Value::Null => "done".to_string(),
        Value::String(text) => text,
        other => serde_json::to_string_pretty(&other).unwrap_or_default(),
    };
    let text = scrub(app, &text);
    let size = Size::of(text.len());
    let mut text = clip(text);
    crate::usage_stats::app_call(scope.root, text.len() as u64);
    if let Some(hint) = script_hint(scope, size) {
        text.push_str(hint);
    }
    Ok(text)
}

/// `app_call`s per run, while they keep coming: when the last one was, and how many in a row.
static STREAKS: LazyLock<std::sync::Mutex<std::collections::HashMap<String, (std::time::Instant, u32)>>> =
    LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));
/// A pause longer than this ends a streak: the model is on to something else.
const STREAK_GAP: std::time::Duration = std::time::Duration::from_secs(90);
/// The call of a streak that suggests a script — once a streak, so it is a nudge and not a nag.
const STREAK_HINT_AT: u32 = 3;

/// An answer of this many bytes (~3k tokens) is one a script would have filtered: the model now
/// carries it for the rest of the turn.
const LARGE_ANSWER: usize = 12_000;

/// How big an `app_call` answer was — what decides, beside how many calls came in a row, whether
/// the next step is better done as a script. Not how many calls a task takes: three small answers
/// are cheaper read directly than written into a script, and one log of fifty thousand lines is not.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Size {
    Small,
    /// Past [`LARGE_ANSWER`], whole.
    Large,
    /// Past [`MAX_ANSWER`]: the model got only its start.
    Cut,
}

impl Size {
    fn of(bytes: usize) -> Size {
        if bytes > MAX_ANSWER {
            Size::Cut
        } else if bytes > LARGE_ANSWER {
            Size::Large
        } else {
            Size::Small
        }
    }
}

/// A line after `app_call`'s answer pointing at `app_run`, when the run has it and this is where a
/// script would have been cheaper: the answer was cut or large, or calls are piling up one after
/// another. Said by the app, on evidence, rather than left to the model's reading of a tool
/// description.
fn script_hint(scope: &Scope, size: Size) -> Option<&'static str> {
    if !scope.scripts {
        return None;
    }
    let count = {
        let mut streaks = STREAKS.lock().ok()?;
        let now = std::time::Instant::now();
        streaks.retain(|_, (at, _)| now.duration_since(*at) < STREAK_GAP);
        let entry = streaks.entry(scope.session.to_string()).or_insert((now, 0));
        entry.0 = now;
        entry.1 += 1;
        entry.1
    };
    hint_for(size, count)
}

fn hint_for(size: Size, count: u32) -> Option<&'static str> {
    if size == Size::Cut {
        Some("\n[Tip: app_run can make this call and filter its answer in a script, so only what you need comes back.]")
    } else if size == Size::Large {
        Some("\n[Tip: this answer was large and stays in your context. Next time, app_run can read it and return only the part you need.]")
    } else if count == STREAK_HINT_AT {
        Some("\n[Tip: several app_call in a row — if more are coming, app_run does them in one script and hands you only what it returns.]")
    } else {
        None
    }
}

/// Every value the app keeps as a secret, and what the secret scan recognises, out of `text`.
pub(crate) fn scrub(app: &AppHandle, text: &str) -> String {
    scrub_text(&known_secrets(app), text)
}

/// The secrets the app keeps, longest first, so one that contains another goes whole.
fn known_secrets(app: &AppHandle) -> Vec<String> {
    let Some(db) = app.try_state::<crate::db::Db>() else { return Vec::new() };
    let mut secrets = crate::db::api_secrets::stored_secrets(&db);
    secrets.retain(|s| s.chars().count() >= 4);
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    secrets
}

fn scrub_text(secrets: &[String], text: &str) -> String {
    let mut out = text.to_string();
    for secret in secrets {
        if out.contains(secret.as_str()) {
            out = out.replace(secret.as_str(), "[secret]");
        }
    }
    crate::secret_scan::redact(&out).0
}

/// [`scrub`] over a JSON answer, for a script to keep working with: every string in it — keys too —
/// scrubbed as itself. Not the answer's JSON text at once: there a secret with a quote, a backslash
/// or a line break in it is written escaped, does not match, and goes through (2026-11-24).
pub(crate) fn scrub_value(app: &AppHandle, value: Value) -> Value {
    let secrets = known_secrets(app);
    scrub_with(&secrets, value)
}

fn scrub_with(secrets: &[String], value: Value) -> Value {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => value,
        Value::String(text) => Value::String(scrub_text(secrets, &text)),
        Value::Array(items) => Value::Array(items.into_iter().map(|item| scrub_with(secrets, item)).collect()),
        Value::Object(map) => Value::Object(map.into_iter().map(|(key, item)| (scrub_text(secrets, &key), scrub_with(secrets, item))).collect()),
    }
}

/// `text` cut to [`MAX_ANSWER`] bytes on a character boundary, saying it was cut and how to ask for
/// less. Claude Code warns past ~10k tokens and refuses past 25k, so a log tail or a listing that
/// size would otherwise be dropped whole, or crowd out everything else in the turn.
pub(crate) fn clip(mut text: String) -> String {
    if text.len() > MAX_ANSWER {
        let mut cut = MAX_ANSWER;
        while !text.is_char_boundary(cut) {
            cut -= 1;
        }
        text.truncate(cut);
        text.push_str("\n[… answer cut: ask for less — a filter, a page, one item]");
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_apps_commands_do_not_write_in_a_repository_the_chat_left_out() {
        let dir = std::env::temp_dir().join(format!("cf-gw-scope-{}", uuid::Uuid::new_v4().simple()));
        let mk = |name: &str| {
            let path = dir.join(name);
            std::fs::create_dir_all(&path).unwrap();
            path.canonicalize().unwrap()
        };
        let (web, api, billing) = (mk("web"), mk("api"), mk("billing"));
        let repos = vec![
            ("w".to_string(), web.display().to_string()),
            ("a".to_string(), api.display().to_string()),
            ("b".to_string(), billing.display().to_string()),
        ];
        let args = |value: Value| value.as_object().cloned().unwrap();
        // A repository chat on `web`, widened to `api`.
        let limits = WriteLimits { writable: vec![web.clone(), api.clone()], excluded: Vec::new() };
        assert!(write_refusal(&limits, &args(json!({"repoPath": web.join("src").display().to_string(), "relPath": "x.ts"})), &repos).is_none());
        assert!(write_refusal(&limits, &args(json!({"repoPath": api.display().to_string()})), &repos).is_none(), "picked");
        assert!(write_refusal(&limits, &args(json!({"repoPath": billing.display().to_string()})), &repos).is_some(), "a sibling it was not given");
        assert!(write_refusal(&limits, &args(json!({"projectId": "b"})), &repos).is_some(), "by id too");
        assert!(write_refusal(&limits, &args(json!({"request": {"repoPath": billing.display().to_string()}})), &repos).is_some(), "nested");
        assert!(write_refusal(&limits, &args(json!({"path": "/somewhere/else/x"})), &repos).is_none(), "outside every repository: not this rule's");
        // A workspace chat that left `billing` out.
        let limits = WriteLimits { writable: Vec::new(), excluded: vec![billing.clone()] };
        assert!(write_refusal(&limits, &args(json!({"repoPath": billing.join("a").display().to_string()})), &repos).is_some());
        assert!(write_refusal(&limits, &args(json!({"repoPath": api.display().to_string()})), &repos).is_none());
        // Not confined at all: nothing to say.
        assert!(write_refusal(&WriteLimits::default(), &args(json!({"repoPath": billing.display().to_string()})), &repos).is_none());
    }

    #[test]
    fn a_remote_hosts_switch_is_read_like_a_database_connections_and_an_old_host_stays_open() {
        use crate::agentcli::AiAccess;
        assert_eq!(remote_access(r#"{"kind":"azureBlob"}"#), AiAccess::Write, "saved before the switch: as open as it was");
        assert_eq!(remote_access(r#"{"ai_access":null}"#), AiAccess::Write);
        assert_eq!(remote_access(r#"{"ai_access":""}"#), AiAccess::None);
        assert_eq!(remote_access(r#"{"ai_access":"read"}"#), AiAccess::Read);
        assert_eq!(remote_access(r#"{"ai_access":"write"}"#), AiAccess::Write);
        assert_eq!(remote_access(r#"{"ai_access":"anything"}"#), AiAccess::None);
    }

    #[test]
    fn a_remote_host_answers_to_its_switch() {
        use crate::agentcli::AiAccess;
        assert!(remote_gate(AiAccess::None, "remote_list_files", "read").is_err(), "closed: not even a listing");
        assert!(remote_gate(AiAccess::Read, "remote_list_files", "read").is_ok());
        assert!(remote_gate(AiAccess::Read, "remote_download_file", "write").is_ok(), "a download reads the host");
        assert!(remote_gate(AiAccess::Read, "remote_make_dir", "write").is_err(), "a folder is a change");
        assert!(remote_gate(AiAccess::Read, "remote_upload_file", "destructive").is_err());
        assert!(remote_gate(AiAccess::Write, "remote_make_dir", "write").is_ok());
        assert!(remote_gate(AiAccess::Write, "remote_delete_container", "destructive").is_ok(), "still asked: it is destructive");
    }

    #[test]
    fn a_host_a_model_saves_keeps_the_persons_switch() {
        let mut spec = json!(r#"{"kind":"azureBlob","ai_access":"write"}"#);
        set_host_switch(&mut spec, Some(""));
        let parsed: Value = serde_json::from_str(spec.as_str().unwrap()).unwrap();
        assert_eq!(parsed["ai_access"], "", "a new one is born closed, whatever the model wrote");
        assert_eq!(parsed["kind"], "azureBlob");
        let mut spec = json!({"kind": "ssh", "ai_access": "write"});
        set_host_switch(&mut spec, None);
        assert!(spec.get("ai_access").is_none(), "an old host the model saves stays an old host");
        let mut spec = json!({"kind": "ssh"});
        set_host_switch(&mut spec, Some("read"));
        assert_eq!(spec["ai_access"], "read");
    }

    #[test]
    fn closed_hosts_are_not_in_the_list_a_model_reads() {
        let mut answer = json!({"hosts": [
            {"id": "a", "spec": r#"{"ai_access":""}"#},
            {"id": "b", "spec": r#"{"ai_access":"read"}"#},
            {"id": "c", "spec": "{}"},
        ], "groups": []});
        strip_closed_hosts(&mut answer);
        let ids: Vec<&str> = answer["hosts"].as_array().unwrap().iter().map(|h| h["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["b", "c"]);
    }

    #[test]
    fn a_download_inside_the_run_or_the_temporary_folder_is_inside() {
        let temp = std::env::temp_dir();
        let roots = vec!["/Users/someone/repo".to_string()];
        assert!(inside_roots("/Users/someone/repo/out/x.json", &roots));
        assert!(inside_roots(temp.join("x.json").to_str().unwrap(), &roots));
        assert!(!inside_roots("/Users/someone/.ssh/authorized_keys", &roots));
        assert!(!inside_roots("/Users/someone/repo/../.zshrc", &roots), "`..` is folded before comparing");
        assert!(!inside_roots("out/x.json", &roots), "relative: lands wherever the process is");
    }

    #[test]
    fn a_models_write_is_announced_to_the_app_that_shows_it() {
        let args = |value: Value| value.as_object().cloned().unwrap();
        let (event, payload) = change_event("notes", "notes_save_note", &args(json!({"id": "n1", "content": "x"})), Some("w"));
        assert_eq!((event, payload), ("notes:changed", json!({"workspaceId": "w", "noteId": "n1"})));
        let (event, payload) = change_event("diagrams", "diagrams_create_diagram", &args(json!({"workspaceId": "w", "title": "t"})), Some("w"));
        assert_eq!((event, payload), ("diagrams:changed", json!({"workspaceId": "w", "diagramId": null})), "a new one: the list is read again");
        assert_eq!(change_event("note_relations", "notes_add_relation", &args(json!({"noteId": "n2", "otherId": "n3"})), None).1["noteId"], "n2");
        assert_eq!(change_event("design", "design_create", &args(json!({})), Some("w")).0, "design:changed");
        assert_eq!(change_event("db", "db_update_connection", &args(json!({})), Some("w")), ("db:connections-changed", json!("w")));
        let (event, payload) = change_event("db", "db_execute", &args(json!({})), Some("w"));
        assert_eq!(event, "app:changed", "a statement does not change the connections tree");
        assert_eq!(payload["command"], "db_execute");
        let (event, payload) = change_event("api", "api_create_request", &args(json!({"collectionId": "c"})), Some("w"));
        assert_eq!((event, payload["area"].clone(), payload["workspaceId"].clone()), ("app:changed", json!("api"), json!("w")));
    }

    #[test]
    fn a_model_saving_a_connection_leaves_its_switch_for_models_as_the_person_set_it() {
        let mut record = json!({"id": "", "name": "Local", "spec": {"url": "http://localhost:15672", "aiAccess": "write"}});
        set_models_switch(record.as_object_mut().unwrap(), "");
        assert_eq!(record["spec"]["aiAccess"], "", "a new one is born closed");
        let mut record = json!({"id": "c1", "spec": {"url": "http://elsewhere"}});
        set_models_switch(record.as_object_mut().unwrap(), "read");
        assert_eq!(record["spec"]["aiAccess"], "read", "one the person opened stays as open as it was");
        // Other commands are not touched.
        let mut args = serde_json::Map::new();
        args.insert("connection".into(), json!({"spec": {"aiAccess": "write"}}));
        keep_models_switch("db_execute", &mut args);
        assert_eq!(args["connection"]["spec"]["aiAccess"], "write");
        for name in ["messaging_save_connection", "observe_save_source"] {
            assert_eq!(CATALOG.iter().find(|c| c.name == name).map(|c| c.risk.as_str()), Some("destructive"), "{name}");
        }
    }

    #[test]
    fn the_catalogue_loads_and_hides_what_cannot_be_called() {
        assert!(CATALOG.len() > 1000, "{}", CATALOG.len());
        assert!(CATALOG.iter().any(|c| c.name == "get_ado_pat" && c.risk == "blocked"));
        let scope = Scope { root: "/tmp/r", session: "s", acts: false, workspace_id: Some("w".into()), project: None, scripts: false, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        let listed = list(&scope, &json!({"query": "ado pat"}));
        assert!(!listed.contains("get_ado_pat("), "{listed}");
        assert!(listed.contains("Plan mode"), "{listed}");
    }

    #[test]
    fn the_app_in_view_comes_first() {
        let scope = |view: Option<&str>| Scope { root: "/tmp/r", session: "s", acts: true, workspace_id: Some("w".into()), project: None, scripts: false, with_call: true, on_screen: view.map(str::to_string), limits: WriteLimits::default(), person: false };
        let first = |listed: &str| listed.lines().find(|l| l.starts_with("- ")).unwrap_or_default().to_string();
        let area_of = |line: &str| {
            let name = line.trim_start_matches("- ").split('(').next().unwrap_or_default().to_string();
            CATALOG.iter().find(|c| c.name == name).map(|c| c.area.clone()).unwrap_or_default()
        };
        // «run»: pipelines, flows, containers and tests all have one. Whoever is looking at the
        // pipelines is asked about those, and whoever is in Flujos about flows.
        assert_eq!(area_of(&first(&list(&scope(Some("pipelines")), &json!({"query": "run"})))), "ci");
        assert_eq!(area_of(&first(&list(&scope(Some("flows")), &json!({"query": "run"})))), "flows");
        // Nothing is left out: the same commands, in another order.
        let count = |listed: &str| listed.lines().filter(|l| l.starts_with("- ")).count();
        assert_eq!(count(&list(&scope(Some("flows")), &json!({"query": "run"}))), count(&list(&scope(None), &json!({"query": "run"}))));
        // An area asked for by name is listed as it always was, whatever is on screen.
        assert_eq!(list(&scope(Some("flows")), &json!({"area": "ci"})), list(&scope(None), &json!({"area": "ci"})));
        // With no query, the areas of the app in view are named apart, and every area still is.
        let areas = list(&scope(Some("notes")), &json!({}));
        let near = areas.lines().find(|l| l.starts_with("On screen now (notes): ")).expect(&areas);
        assert!(near.contains("notes (") && near.contains("meetings ("), "{near}");
        let rest = areas.lines().find(|l| l.starts_with("Other areas")).expect(&areas);
        assert!(rest.contains("git_ops (") && !rest.contains(" notes ("), "{rest}");
        // A view the map does not know changes nothing.
        assert_eq!(list(&scope(Some("nowhere")), &json!({})), list(&scope(None), &json!({})));
        // Every area the map names is one the catalogue has — a renamed area would silently stop
        // being put first.
        for view in ["graph", "editor", "pipelines", "reviewer", "codemap", "env", "api", "api:database", "agents", "stories", "remote", "notes", "diagrams", "architecture", "design", "flows", "containers", "toolbox", "chat"] {
            for area in focus(view) {
                assert!(*area == "quality" || CATALOG.iter().any(|c| c.area == *area), "{view}: no area «{area}»");
            }
        }
    }

    #[test]
    fn a_call_stays_in_the_workspace() {
        let scope = Scope { root: "/Users/me/repo", session: "s", acts: true, workspace_id: Some("w1".into()), project: None, scripts: false, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        let roots = vec!["/Users/me/repo".to_string()];
        let args = |v: Value| v.as_object().unwrap().clone();
        assert!(outside(&scope, "git", &args(json!({"workspaceId": "w2"})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"workspaceId": "w1"})), &roots).is_none());
        assert!(outside(&scope, "git", &args(json!({"path": "/etc/hosts"})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"repoPath": "/Users/me/repo/src"})), &roots).is_none());
        assert!(outside(&scope, "git", &args(json!({"path": "src/main.rs"})), &roots).is_none());
        // Nested, as `reviewer_run(request)` takes it: the folder inside the struct is checked too.
        assert!(outside(&scope, "git", &args(json!({"request": {"repoPath": "/etc", "build": "id"}})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"request": {"repoPath": "/Users/me/repo", "projectId": "x"}})), &roots).is_none());
        assert!(outside(&scope, "git", &args(json!({"spec": {"mounts": [{"hostPath": "/etc"}]}})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"hostPaths": ["/Users/me/repo/a", "/etc/passwd"]})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"task": {"workspaceId": "w2"}})), &roots).is_some());
        // A remote host's own paths are not this machine's.
        assert!(outside(&scope, "remote", &args(json!({"path": "/etc/hosts"})), &roots).is_none());
    }

    #[test]
    fn a_path_that_climbs_or_links_out_of_the_workspace_is_outside() {
        let scope = Scope { root: "/Users/me/repo", session: "s", acts: true, workspace_id: None, project: None, scripts: false, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        let roots = vec!["/Users/me/repo".to_string()];
        let args = |v: Value| v.as_object().unwrap().clone();
        assert!(outside(&scope, "git", &args(json!({"path": "/Users/me/repo/../../../etc/passwd"})), &roots).is_some());
        assert!(outside(&scope, "git", &args(json!({"path": "/Users/me/repo/./src/../lib"})), &roots).is_none());
        assert!(outside(&scope, "git", &args(json!({"path": "../../etc/passwd"})), &roots).unwrap().contains(".."));
        assert!(outside(&scope, "git", &args(json!({"path": "src/main.rs"})), &roots).is_none());

        // A link inside the workspace that leads out of it.
        let base = std::env::temp_dir().join(format!("cf-gw-{}", uuid::Uuid::new_v4().simple()));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", repo.join("out")).unwrap();
            let repo_text = repo.to_string_lossy().to_string();
            let scope = Scope { root: &repo_text, session: "s", acts: true, workspace_id: None, project: None, scripts: false, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
            let roots = vec![repo_text.clone()];
            let inside = repo.join("new-file.txt").to_string_lossy().to_string();
            let linked = repo.join("out").join("hosts").to_string_lossy().to_string();
            assert!(outside(&scope, "git", &args(json!({"path": inside})), &roots).is_none());
            assert!(outside(&scope, "git", &args(json!({"path": linked})), &roots).is_some());
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn handing_a_team_full_permissions_is_the_users_to_approve() {
        let command = |name: &str| CATALOG.iter().find(|c| c.name == name).unwrap_or_else(|| panic!("{name}"));
        let args = |value: Value| value.as_object().cloned().unwrap();
        assert_eq!(risk_of_call(command("team_save"), &args(json!({"team": {"policy": {"permissions": "restricted"}}}))), "write");
        assert_eq!(risk_of_call(command("team_save"), &args(json!({"team": {"policy": {"permissions": "full"}}}))), "destructive");
        assert_eq!(risk_of_call(command("team_start"), &args(json!({"teamId": "t", "goal": "g"}))), "write", "the team's own policy is the user's choice already");
        assert_eq!(risk_of_call(command("team_start"), &args(json!({"teamId": "t", "policy": {"permissions": "full"}}))), "destructive");
        // A service's operation: reading a chat is a read, posting into it is the user's yes.
        assert_eq!(risk_of_call(command("flows_connector_call"), &args(json!({"connector": "teamsgraph", "operation": "listChatMessages"}))), "read");
        assert_eq!(risk_of_call(command("flows_connector_call"), &args(json!({"connector": "slack", "operation": "postMessage"}))), "destructive");
        assert_eq!(risk_of_call(command("flows_connector_call"), &args(json!({"connector": "nope", "operation": "x"}))), "destructive");
    }

    #[test]
    fn containers_act_is_as_risky_as_its_action() {
        let act = CATALOG.iter().find(|c| c.name == "containers_act").expect("containers_act");
        let with = |action: &str| json!({"runtime": "docker", "object": "container", "action": action, "ids": ["a"]}).as_object().unwrap().clone();
        assert_eq!(risk_of_call(act, &with("restart")), "write");
        assert_eq!(risk_of_call(act, &with("remove")), "destructive");
        assert_eq!(risk_of_call(act, &with("delete")), "destructive");
        assert_eq!(risk_of_call(act, &with("something_new")), "destructive", "an action not known to be undoable asks");
        // What runs code, pushes or consumes is the user's yes, whatever its name reads like.
        for name in ["notebook_kernel_execute", "git_push_branch", "api_send_http_tracked", "containers_apply", "remote_queue_receive"] {
            assert_eq!(CATALOG.iter().find(|c| c.name == name).map(|c| c.risk.as_str()), Some("destructive"), "{name}");
        }
    }

    #[test]
    fn a_run_without_app_call_is_never_told_to_use_it() {
        let tools = tools_for(true, false);
        let names: Vec<&str> = tools.iter().filter_map(|t| t["name"].as_str()).collect();
        assert_eq!(names, [LIST_TOOL, RUN_TOOL]);
        assert!(tools.iter().all(|t| !t["description"].as_str().unwrap_or_default().contains("app_call")), "{tools:?}");
        assert_eq!(tools_for(true, true).len(), 3);
    }

    #[test]
    fn every_string_of_an_answer_is_scrubbed_escaped_ones_too() {
        let secrets = vec!["pa\"ss\nw0rd".to_string()];
        let answer = json!({"url": "https://x?k=pa\"ss\nw0rd", "rows": [{"note": "pa\"ss\nw0rd here"}], "pa\"ss\nw0rd": 1, "n": 2});
        let clean = scrub_with(&secrets, answer);
        let text = clean.to_string();
        assert!(!text.contains("w0rd"), "{text}");
        assert_eq!(clean["rows"][0]["note"], "[secret] here");
        assert_eq!(clean["n"], 2);
    }

    #[test]
    fn a_long_answer_is_cut_on_a_character_boundary_and_says_so() {
        let long = "ñ".repeat(MAX_ANSWER);
        let cut = clip(long);
        assert!(cut.len() < MAX_ANSWER + 100, "{}", cut.len());
        assert!(cut.ends_with("one item]"), "{}", &cut[cut.len() - 40..]);
        assert_eq!(clip("corto".into()), "corto");
    }

    #[test]
    fn committing_and_pull_requests_wait_for_the_users_yes() {
        for name in GIT_PUBLISHING {
            let command = CATALOG.iter().find(|c| c.name == *name).unwrap_or_else(|| panic!("{name} is in the catalogue"));
            assert_eq!(risk_of_call(command, &serde_json::Map::new()), "destructive", "{name}");
        }
        let push = CATALOG.iter().find(|c| c.name == "git_push").expect("git_push");
        assert_eq!(push.risk, "destructive");
    }

    #[test]
    fn a_flow_a_model_saves_never_keeps_trust() {
        let acts = Scope { root: "/tmp/r", session: "s", acts: true, workspace_id: Some("w".into()), project: None, scripts: true, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        let admitted = admit(&acts, "flows_save_flow", Some(&json!({"id": "f1", "spec": "{}", "keepTrust": true}))).expect("admitted");
        assert_eq!(admitted.args.get("keepTrust"), Some(&json!(false)));
    }

    #[test]
    fn the_pointer_names_the_app_tools_and_stays_short() {
        assert!(POINTER.contains(LIST_TOOL) && POINTER.contains(CALL_TOOL));
        assert!(POINTER.len() < 360, "{}", POINTER.len());
    }

    #[test]
    fn the_diagrams_pointer_names_every_format_a_model_can_create() {
        use crate::db::diagram_queries::{FORMAT_DBML, FORMAT_EXCALIDRAW, FORMAT_MERMAID, FORMAT_MXGRAPH};
        let formats = [FORMAT_MXGRAPH, FORMAT_MERMAID, FORMAT_DBML, FORMAT_EXCALIDRAW];
        assert!(formats.iter().all(|format| DIAGRAMS_POINTER.contains(format)), "{DIAGRAMS_POINTER}");
        assert!(DIAGRAMS_POINTER.contains(LIST_TOOL));
        assert!(DIAGRAMS_POINTER.len() < 360, "{}", DIAGRAMS_POINTER.len());
    }

    #[test]
    fn plan_mode_admits_reads_and_refuses_the_rest_before_anything_runs() {
        let plan = Scope { root: "/tmp/r", session: "s", acts: false, workspace_id: Some("w".into()), project: None, scripts: true, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        let read = CATALOG.iter().find(|c| c.risk == "read" && c.args.iter().all(|a| a.optional)).expect("a read command without arguments");
        assert!(admit(&plan, &read.name, None).is_ok());
        let write = CATALOG.iter().find(|c| c.risk == "write").expect("a write command");
        assert!(admit(&plan, &write.name, None).unwrap_err().contains("plan mode"));
        assert!(admit(&plan, "get_ado_pat", None).unwrap_err().contains("not available"));
        assert!(admit(&plan, "no_such_command", None).unwrap_err().contains("app_commands"));
        assert!(admit(&plan, &read.name, Some(&json!([1]))).unwrap_err().contains("object"));
    }

    #[test]
    fn the_script_hint_comes_once_a_streak_or_when_an_answer_was_cut() {
        assert!(hint_for(Size::Cut, 1).unwrap().contains("app_run"));
        assert!(hint_for(Size::Large, 1).unwrap().contains("large"));
        assert!(hint_for(Size::Small, 1).is_none());
        assert!(hint_for(Size::Small, 2).is_none());
        assert!(hint_for(Size::Small, STREAK_HINT_AT).unwrap().contains("app_run"));
        assert!(hint_for(Size::Small, STREAK_HINT_AT + 1).is_none());
        assert_eq!(Size::of(500), Size::Small);
        assert_eq!(Size::of(LARGE_ANSWER + 1), Size::Large);
        assert_eq!(Size::of(MAX_ANSWER + 1), Size::Cut);
        // A run without scripts is never pointed at one.
        let off = Scope { root: "/tmp/r", session: "hint-off", acts: true, workspace_id: None, project: None, scripts: false, with_call: true, on_screen: None, limits: WriteLimits::default(), person: false };
        assert!((0..5).all(|_| script_hint(&off, Size::Cut).is_none()));
    }

    #[test]
    fn a_database_command_answers_to_the_connections_switch() {
        use crate::agentcli::AiAccess;
        assert!(db_gate(AiAccess::None, false).is_err());
        assert!(db_gate(AiAccess::None, true).is_err());
        assert!(db_gate(AiAccess::Read, false).is_ok());
        assert!(db_gate(AiAccess::Read, true).is_err());
        assert!(db_gate(AiAccess::Write, true).is_ok());
    }

    #[test]
    fn hosts_and_connections_belong_to_their_workspace() {
        let ids = vec!["h1".to_string(), "h2".to_string()];
        assert!(belongs(&ids, "h2"));
        assert!(!belongs(&ids, "h9"));
        assert!(connection_belongs("w1", "workspace", "w1"));
        assert!(connection_belongs("w2", "global", "w1"));
        assert!(!connection_belongs("w2", "workspace", "w1"));
    }

    #[test]
    fn a_broker_connection_answers_to_its_workspace_and_to_its_own_switch() {
        use crate::messaging::{Connection, Kind, Spec};
        let row = |access: &str| Connection { id: "c1".into(), workspace_id: "w1".into(), name: "Local".into(), kind: Kind::RabbitMq, spec: Spec { ai_access: access.into(), ..Default::default() }, created_at: String::new(), updated_at: String::new() };
        // Closed unless the person opened it, whatever is asked.
        assert!(messaging_gate(&row(""), Some("w1"), false).unwrap_err().contains("Sin acceso"));
        assert!(messaging_gate(&row("read"), Some("w1"), false).is_ok());
        assert!(messaging_gate(&row("read"), Some("w1"), true).unwrap_err().contains("reading only"));
        assert!(messaging_gate(&row("write"), Some("w1"), true).is_ok());
        // Never another workspace's, however open it is there.
        assert!(messaging_gate(&row("write"), Some("w2"), false).unwrap_err().contains("another workspace"));
    }

    #[test]
    fn a_telemetry_source_answers_to_its_workspace_and_to_its_own_switch() {
        use crate::observe::{Kind, Source, Spec};
        let row = |access: &str| Source { id: "s1".into(), workspace_id: "w1".into(), name: "Local".into(), kind: Kind::Loki, spec: Spec { ai_access: access.into(), ..Default::default() }, created_at: String::new(), updated_at: String::new() };
        assert!(observe_gate(&row(""), Some("w1")).unwrap_err().contains("Sin acceso"));
        assert!(observe_gate(&row("read"), Some("w1")).is_ok());
        assert!(observe_gate(&row("read"), Some("w2")).unwrap_err().contains("another workspace"));
        // A run with no workspace of its own is held by the switch alone.
        assert!(observe_gate(&row("read"), None).is_ok());
    }
}
