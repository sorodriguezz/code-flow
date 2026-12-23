//! Tauri commands for the AI features (commit messages, pre-commit analysis, chat, "fix with
//! AI"). Despite the file name — kept stable so the frontend command bindings don't move — these
//! are provider-neutral: each resolves the active engine from the `ai_provider` setting via
//! [`load_ai_config_in`] and dispatches through [`crate::ai`], so switching Claude ⇆ Gemini ⇆ … is a
//! settings change, not a code change. The PR-review command lives in `ado_cmd` (it needs the VCS
//! dispatch first) but shares these same helpers.

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, State};

use crate::ai_accounts;
use crate::ai::{self, AiEngine};
use crate::ai_locks;
use crate::ai_runs;
use crate::commands::skills_cmd::sync_skills_into_project;
use crate::db::{hybrid_queries, queries, Db};
use crate::git;

#[derive(Serialize)]
pub struct ChatReply {
    pub(crate) text: String,
    pub(crate) session_id: Option<String>,
    /// Model that actually answered this turn, when the CLI reported one — shown as-is in the
    /// chat's "who am I talking to" chip. `None` falls back to the configured setting there.
    pub(crate) model: Option<String>,
    /// Provider id that answered this turn (`claude`, `codex`, …). Reported back rather than read
    /// from the setting on the frontend, so the stamp under a reply keeps naming the engine that
    /// actually ran even after the routing is changed.
    pub(crate) provider: String,
    /// Version of the engine CLI, when it could be read.
    engine_version: Option<String>,
    /// When this turn was recorded, RFC 3339. Comes from the persisted row so the timestamp shown
    /// live and the one shown on a reopened conversation are the same instant.
    created_at: String,
    /// How long the engine took to answer, in milliseconds — shown under the reply.
    response_time_ms: i64,
    /// The account that answered — `None` for the CLI's system account.
    account_id: Option<String>,
    /// The thread had a session, and this turn started a fresh one because the account changed.
    /// A session lives in its account's directory, so it could not be carried over — and this chat
    /// does not replay history into a fresh session, so the panel says so rather than letting the
    /// engine seem to have forgotten.
    account_changed: bool,
    /// What this turn changed on disk, as stored on its row — `{"id", "paths"}`, the checkpoint taken
    /// before it and the files that differ from it — for the per-turn review. `None` when it changed
    /// nothing.
    checkpoint: Option<String>,
    /// What the engine held in context on the last step of this turn, when it reports it (Claude)
    /// — the composer's meter. See `AiRun::context_tokens`.
    context_tokens: Option<i64>,
    /// Claude compacted its own session in this turn (`/compact`, or because it filled) — the
    /// transcript draws the mark, and `context_tokens` is what it kept.
    #[serde(skip_serializing_if = "Option::is_none")]
    engine_compaction: Option<crate::ai::EngineCompaction>,
    /// What CodeFlow put in front of the engine besides the question — «Contexto usado».
    context: Vec<crate::context::ContextSource>,
    /// The memory a "recuerda que…" in the question saved, approved — the panel says so.
    learned_memory: Option<String>,
    /// What that "recuerda que…" did: a new memory, an existing proposal approved, an existing one
    /// updated, or one already known — so the toast says which instead of always "learned".
    learned_outcome: Option<crate::ai_memory::Remembered>,
    /// What this turn spent, as the engine itself reported it — `None` when it reported nothing
    /// (which is not "free"). One turn's figure; also kept for agent tasks (`add_agent_task_usage`).
    usage: Option<ai::AiUsage>,
    /// What the user wrote while this turn ran and the model read in it — already filed with the
    /// question; returned so the queue lets those messages go (`crate::steer`).
    steered: Vec<crate::steer::Steer>,
}

/// How much of a turn's message the approved memories may take.
const MEMORY_NOTE_CHARS: usize = 3_000;
/// Characters of an agent task's goal and approved decisions a handoff carries (`ai_memory::task_brief`).
const TASK_BRIEF_CHARS: usize = 2_000;

/// The active AI provider id, from the `ai_provider` setting. Falls back to Claude when unset or
/// blank so a fresh install (or a cleared setting) always has a working engine.
pub(crate) fn active_provider(conn: &Connection) -> Result<String, String> {
    Ok(queries::get_setting(conn, "ai_provider")
        .map_err(|e| e.to_string())?
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "claude".to_string()))
}

/// Which AI action a command is performing — selects both the provider and the model for it.
/// Each task can be routed to its own provider (`ai_provider_{key}`, falling back to the global
/// `ai_provider`) and its own model within that provider (`{provider}_{key}_model`, falling back
/// to that provider's base model). That's what lets one repo draft commits on a local model
/// through Cline, review PRs on Opus, and fix findings through opencode.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AiTask {
    /// Commit-message generation — defaults to the engine's fast model, not the base model.
    Commit,
    /// Pre-commit "Analyze changes" (bugs/vulnerabilities in the working diff).
    Analyze,
    /// Pull-request review.
    Review,
    /// Pull-request description drafting.
    PrDescription,
    /// Open-ended chat.
    Chat,
    /// "Fix with AI" on a finding — the only task that needs an agentic, write-capable engine.
    Fix,
    /// AI-proposed merge-conflict resolution. Split from [`AiTask::Fix`] because it only returns
    /// text (no tool use), so it can be routed to a local model that `Fix` can't use.
    Conflict,
    /// The editor's inline edit (Ctrl+I over a selection). Text-only like `Conflict`, so it can
    /// be routed to a fast local model — which is the point: this one runs while you type.
    Inline,
    /// Deriving user stories and acceptance criteria from documentation. Text-only and repo-less,
    /// so it routes anywhere — including a local model, which is often the right call for a task
    /// whose input is a wiki page rather than a codebase.
    Stories,
    /// Checking a story's acceptance criteria against the code of a repository. The opposite of
    /// [`AiTask::Stories`] in what it needs: this one reads the codebase, so it has to run on an
    /// engine with tools — a text-only local model would answer from the criteria alone, which is
    /// exactly the confident-and-wrong verdict the whole feature exists to avoid.
    StoryVerify,
    /// Reviewing a work item that already exists — analysis, description, criteria, tasks. Split
    /// from [`AiTask::StoryVerify`], which it used to share, because the two are different jobs at
    /// different lengths: one judges a handful of criteria, this one rewrites a whole work item
    /// four times over, and a team routinely wants the cheaper engine for one of them. Reads the
    /// repository, so it needs tools.
    WorkItemReview,
    /// Writing a repository's or a workspace's technical documentation by reading the code. Its
    /// own route rather than the verification's: this is the longest single run in the app, and
    /// which engine writes documentation is a decision a team makes on its own terms.
    Wiki,
    /// Drawing a diagram from a description. Text-only — the engine answers with a small JSON
    /// description of nodes and edges and CodeFlow lays it out itself (see `ai::draw_diagram`), so
    /// this routes anywhere, a local model included. Deliberately *not* sharing `Notes`' route:
    /// the two produce different things and a team routinely wants a cheaper engine for one.
    Diagram,
    /// The database console's assistant. Text-only like [`AiTask::Inline`] — the schema is read by
    /// CodeFlow's own driver and put on stdin, so the engine never touches the database — which is
    /// what lets this one be routed to a fast or local model. It is also the task most likely to be
    /// run twenty times in an afternoon, so being able to point it somewhere cheap is the point.
    DbQuery,
    /// Writing Markdown into the open note. Text-only — the engine never sees the repository, it
    /// is handed the note on stdin — so it routes anywhere, and a note is exactly the kind of
    /// prose someone wants on a different engine than their code: a local model for a rough
    /// outline, a large one for something that has to read well.
    Notes,
    /// Explaining why a CI pipeline broke. Reads the repository — that is the whole point of it,
    /// since the question is what the log means *in this codebase* — so it needs an engine with
    /// tools, like [`AiTask::StoryVerify`]. Its own route rather than [`AiTask::Analyze`]'s, which
    /// is the closest relative: that one is handed a diff and answers about the diff, this one is
    /// handed a log and has to go looking. A team that runs the cheap engine over its working copy
    /// routinely wants the expensive one for a build that has been red for an hour.
    Pipeline,
    /// Inventing sample rows for the DBML sandbox. Text-only — the engine answers with JSON that
    /// CodeFlow validates against the schema and turns into `INSERT`s itself (see `ai::fill_rows`),
    /// so it never reaches the database and routes anywhere. Deliberately *not* sharing
    /// [`AiTask::Diagram`]'s route, which is its closest relative: drawing a schema is one short
    /// answer, and filling it is fifteen tables of data — a long, cheap, repetitive job that a team
    /// routinely wants pointed somewhere other than the one that has to get a model right.
    SampleRows,
    /// The notebook's per-cell actions — generate, explain, fix an error, document. Text-only: the
    /// cells go to the engine on stdin and a cell's worth of code (or prose) comes back, shown as a
    /// diff to accept, so it routes anywhere, a local model included. Its own route rather than
    /// [`AiTask::Inline`]'s: a notebook is analysis more often than application code, and which
    /// engine explains a traceback is not the one a team picks for a quick rewrite.
    Notebook,
    /// Naming a conversation after its first question, in both chats — see `crate::chat_title`.
    /// Text-only and a handful of words, so like [`AiTask::Commit`] it defaults to the engine's fast
    /// model rather than the base one: it runs once per new conversation, behind the user's back.
    ChatTitle,
    /// The AI nodes of a flow whose engine is left automatic. A node that names its own engine runs
    /// on that one; this row is where the rest go, and what Settings shows as their default.
    Flows,
    /// Writing or changing a flow from a description in the editor — see `flows::builder`.
    /// Text-only (the catalogue goes on stdin, the answer is JSON checked before it is drawn), and
    /// its own row rather than [`AiTask::Flows`]': picking a strong model to *build* a flow must not
    /// move every automatic AI node of every flow onto it.
    FlowBuilder,
    /// Explaining a container's or a pod's log — the Contenedores panel's «Analizar con IA». Text-only:
    /// the log goes on stdin as the pane shows it, and the engine never reaches the cluster or the
    /// engine, so it routes anywhere, a local model included. Its own row rather than
    /// [`AiTask::Pipeline`]'s, its closest relative: that one reads a repository with tools to explain
    /// a red build, this one reads a log and nothing else — a different length of run, and routinely
    /// the cheaper engine.
    Logs,
    /// «Reuniones»: minutes, decisions, tasks… written from a meeting's transcript, and questions
    /// about it answered. Text-only — the transcript goes on stdin — so it routes anywhere. Unset, it
    /// takes the [`AiTask::Notes`] row's engine (see [`route_for`]): a meeting is written into a
    /// note, and someone who chose an engine for their notes has chosen it for this too.
    Meetings,
    /// «Resumen hablado»: a long answer cut to two or three sentences before the thinking mark reads
    /// it aloud (`crate::speech`). Text-only and short, so like [`AiTask::ChatTitle`] it runs on the
    /// engine's fast model unless its row names another — it runs behind the user's back, after
    /// every answer they asked to hear.
    SpokenSummary,
    /// The API client's assistant — «Explicar con IA» on a response, «Generar tests», and a request
    /// written from a description. Text-only: the request and its response go on stdin with their
    /// credentials masked, and nothing else is opened, so it routes anywhere, a local model included.
    Api,
    /// «Generar skill»: a skill written from a repository, documents, pages or text. Text-only — the
    /// sources are read by CodeFlow (anydoc for documents, the code map for a repository) and go on
    /// stdin — so it routes anywhere, a local model included.
    Skills,
    /// Arquitectura's assistant — ask, review board, decision records, threat model, tutor, design
    /// from an idea. Read-only, in the section's own working folder with its bundled skills; the
    /// document and what the app computed go on stdin, so it routes anywhere, a local model included.
    Architecture,
    /// «Codi», the voice assistant: an order it could not run by itself (`crate::codi::router`) or on
    /// the local model goes to this row's engine, with the app's UI actions as its only tools. Like
    /// [`AiTask::ChatTitle`] it runs on the engine's fast model unless the row names another — every
    /// second of it is a second the user waits with the microphone open.
    Codi,
    /// Codi's research — «¿qué base de datos usa api-pagos?», «explícame el proyecto» — answered from
    /// inside the repository, read-only (`crate::codi::research`). Its own row rather than
    /// [`AiTask::Codi`]'s: that one wants the fastest model because the user waits with the
    /// microphone open, this one runs in the background and is only as good as the model reading
    /// the code — so, unset, it runs on the default engine's base model, not its fast one.
    CodiResearch,
    /// «Diseño»: screens, flows and design-system changes as operations on the design document
    /// (`crate::design::ai`). Text-only — the document and the selection go on stdin, a reference
    /// image as an attachment where the engine sees images — so it routes anywhere.
    Design,
}

impl AiTask {
    /// Every task, so a caller can ask about the routing as a whole rather than one job at a time.
    ///
    /// The compiler holds this to the enum: the array is typed to its exact length, so adding a
    /// variant without adding it here fails the build. That matters because the one reader —
    /// [`routed_providers`] — is deciding what *not* to do, and a task missing from this list would
    /// silently make its engine invisible to the quota panel rather than produce an obvious error.
    pub(crate) const ALL: [AiTask; 30] = [
        AiTask::Commit,
        AiTask::Analyze,
        AiTask::Review,
        AiTask::PrDescription,
        AiTask::Chat,
        AiTask::Fix,
        AiTask::Conflict,
        AiTask::Inline,
        AiTask::Stories,
        AiTask::StoryVerify,
        AiTask::WorkItemReview,
        AiTask::Wiki,
        AiTask::DbQuery,
        AiTask::Notes,
        AiTask::Diagram,
        AiTask::Pipeline,
        AiTask::SampleRows,
        AiTask::Notebook,
        AiTask::ChatTitle,
        AiTask::Flows,
        AiTask::FlowBuilder,
        AiTask::Logs,
        AiTask::Meetings,
        AiTask::SpokenSummary,
        AiTask::Api,
        AiTask::Skills,
        AiTask::Architecture,
        AiTask::Codi,
        AiTask::CodiResearch,
        AiTask::Design,
    ];

    /// The settings-key fragment for this task: `ai_provider_{key}` and `{provider}_{key}_model`.
    /// The four original values (`commit`/`analyze`/`review`/`pr_description`) are unchanged, so
    /// model overrides saved before per-task routing existed keep working.
    pub(crate) fn key(self) -> &'static str {
        match self {
            AiTask::Commit => "commit",
            AiTask::Analyze => "analyze",
            AiTask::Review => "review",
            AiTask::PrDescription => "pr_description",
            AiTask::Chat => "chat",
            AiTask::Fix => "fix",
            AiTask::Conflict => "conflict",
            AiTask::Inline => "inline",
            AiTask::Stories => "stories",
            AiTask::StoryVerify => "story_verify",
            AiTask::WorkItemReview => "work_item_review",
            AiTask::Wiki => "wiki",
            AiTask::DbQuery => "db_query",
            AiTask::Notes => "notes",
            AiTask::Diagram => "diagram",
            AiTask::Pipeline => "pipeline",
            AiTask::SampleRows => "sample_rows",
            AiTask::Notebook => "notebook",
            AiTask::ChatTitle => "chat_title",
            AiTask::Flows => "flows",
            AiTask::FlowBuilder => "flow_builder",
            AiTask::Logs => "logs",
            AiTask::Meetings => "meetings",
            AiTask::SpokenSummary => "spoken_summary",
            AiTask::Api => "api",
            AiTask::Skills => "skills",
            AiTask::Architecture => "architecture",
            AiTask::Codi => "codi",
            AiTask::CodiResearch => "codi_research",
            AiTask::Design => "design",
        }
    }
}

/// Where `task` runs: the provider, and the row whose model pin applies — `None` when no row names
/// its own engine and the provider's base model answers.
///
/// A row that names a provider (`ai_provider_{task}`) owns its engine, and its model pin
/// (`{provider}_{task}_model`) applies. A row that does not **inherits the whole engine**, provider
/// *and* model: a pin left on it is ignored. It used to be honoured, and "Heredar" then lied twice —
/// changing the provider's base model did not move the row, and switching the default provider
/// revived whatever that provider's pin for the row had been months ago. Blank counts as unset, so
/// clearing a row in the UI means "inherit". The meetings row, unset, is the Notes row (which itself
/// falls back to the default).
fn route_for(conn: &Connection, task: AiTask) -> Result<(String, Option<AiTask>), String> {
    let routed = queries::get_setting(conn, &format!("ai_provider_{}", task.key()))
        .map_err(|e| e.to_string())?
        .filter(|p| !p.trim().is_empty());
    match routed {
        Some(p) => Ok((p, Some(task))),
        None if task == AiTask::Meetings => route_for(conn, AiTask::Notes),
        None => Ok((active_provider(conn)?, None)),
    }
}

/// Every provider this install actually sends work to — the global `ai_provider` plus every
/// per-task override that names a different one.
///
/// **This is "which engines do I use", not "which engines are installed".** The distinction is the
/// whole point. A machine routinely carries CLIs it does not route anything to: one installed to
/// try, one left behind by an uninstall, one that came with another tool. Asking those for a plan
/// limit spends a keychain read, an HTTPS call or a subprocess on an engine whose numbers nobody is
/// going to act on — and then puts them on screen, where they compete with the numbers that *do*
/// matter and can drive the status pill from a plan the user never touches.
///
/// The global default is always in the set, including when the setting is unset: [`active_provider`]
/// falls back to Claude, and a fresh install genuinely does route everything there.
///
/// Note this is a *superset* of the active provider by design. Routing PR review to Codex and
/// everything else to Claude means Codex running out is a real event for this install, so it stays
/// in the set even though it is not the global default.
pub(crate) fn routed_providers(conn: &Connection) -> Result<std::collections::HashSet<String>, String> {
    let mut providers = std::collections::HashSet::new();
    providers.insert(active_provider(conn)?);
    for task in AiTask::ALL {
        let routed = queries::get_setting(conn, &format!("ai_provider_{}", task.key()))
            .map_err(|e| e.to_string())?
            .filter(|p| !p.trim().is_empty());
        // Blank counts as unset here for the same reason it does in `route_for`: clearing a row
        // in the UI means "inherit", and the inherited value is already in the set.
        if let Some(provider) = routed {
            providers.insert(provider);
        }
    }
    Ok(providers)
}

/// The active engine plus its resolved per-provider binary/model/tools. Binary/model/tools are
/// namespaced per provider (`{provider}_binary_path`, `{provider}_model`, `{provider}_allowed_tools`)
/// because they're intrinsically provider-specific — a binary path and model id only mean
/// something for one CLI, and tool names differ between CLIs. `model` is resolved for the specific
/// [`AiTask`] requested (per-task override, on a row that names its provider → base model → engine
/// default; see [`route_for`]). The prompt *templates*,
/// by contrast, are shared across providers (see [`shared_template`]).
pub(crate) struct AiConfig {
    /// Already bound to [`AiConfig::account`] — every process it starts runs as that account.
    pub engine: Box<dyn AiEngine>,
    /// The provider id this config resolved to — kept so a caller can record *which* engine ran
    /// (the setting it came from is a moving target).
    pub provider: String,
    /// The account the engine runs as. See `crate::ai_accounts` for how it was chosen.
    pub account: ai_accounts::AccountEnv,
    pub binary: String,
    pub model: String,
    pub tools: Vec<String>,
}

impl AiConfig {
    /// The account to stamp on what this run leaves behind — `None` is the system account.
    pub fn account_id(&self) -> Option<&str> {
        self.account.account_id.as_deref()
    }
}

/// The configuration for `task`, for a run that belongs to `workspace_id` — which is what lets that
/// workspace's default account apply.
pub(crate) fn load_ai_config_in(
    conn: &Connection,
    task: AiTask,
    workspace_id: Option<&str>,
) -> Result<AiConfig, String> {
    // The meetings row follows the Notes row where it says nothing — provider and model (`route_for`).
    let (provider, pinned_by) = route_for(conn, task)?;
    let account = ai_accounts::resolve(conn, &provider, Some(task.key()), workspace_id, ai_accounts::Choice::Auto);
    // A task with no prompt of its own still takes instructions: «Tareas y prompts» → «Instrucciones»,
    // stored per task and appended to every run of it (`ai::run`). The key mirrors
    // `taskInstructionsKey` in `src/lib/aiPrompts.ts`.
    let instructions = queries::get_setting(conn, &format!("task_instructions_{}", task.key())).map_err(|e| e.to_string())?;
    let mut engine = ai::engine_for_task(&provider, account.clone(), instructions);

    let get = |suffix: &str| -> Result<Option<String>, String> {
        queries::get_setting(conn, &format!("{provider}_{suffix}")).map_err(|e| e.to_string())
    };
    // Settings an engine reads for itself — the custom CLI's argument line, and nothing else today.
    // A failed read is treated as "unset", like every other setting here.
    engine.configure(&|suffix: &str| get(suffix).ok().flatten());
    // A stored setting that's blank counts as "unset" — falls through to the next fallback.
    let nonblank = |v: Option<String>| v.filter(|s| !s.trim().is_empty());

    let binary = nonblank(get("binary_path")?).unwrap_or_else(|| engine.default_binary().to_string());
    let base_model = get("model")?.unwrap_or_default();
    let tools = get("allowed_tools")?
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    // Per-task model override (only on a row that names its provider) → (for commits and chat
    // titles) the engine's dedicated fast model → the base model. The last fallback matters for
    // engines with no fast model of their own (Cline, opencode), whose model depends entirely on
    // what the user configured inside them.
    let own = match pinned_by {
        Some(row) => nonblank(get(&format!("{}_model", row.key()))?),
        None => None,
    };
    let model = match own {
        Some(override_model) => override_model,
        None => match task {
            AiTask::Commit | AiTask::ChatTitle | AiTask::SpokenSummary | AiTask::Codi => {
                let dedicated = engine.commit_message_model();
                if dedicated.is_empty() { base_model.clone() } else { dedicated.to_string() }
            }
            _ => base_model.clone(),
        },
    };

    Ok(AiConfig { engine, provider, account, binary, model, tools })
}

/// Builds an [`AiConfig`] for an explicit provider + model (an SDD/Harness agent's own routing),
/// bypassing per-task resolution — the binary path and tool allow-list still come from that
/// provider's saved settings — run as `choice`: an explicit account, the system one, or automatic,
/// in which case `task` and `workspace_id` are what the resolution consults.
pub(crate) fn load_ai_config_as(
    conn: &Connection,
    provider: &str,
    model: &str,
    choice: ai_accounts::Choice,
    task: Option<AiTask>,
    workspace_id: Option<&str>,
) -> Result<AiConfig, String> {
    let account = ai_accounts::resolve(conn, provider, task.map(|t| t.key()), workspace_id, choice);
    let mut engine = ai::engine_as(provider, account.clone());
    let get = |suffix: &str| -> Result<Option<String>, String> {
        queries::get_setting(conn, &format!("{provider}_{suffix}")).map_err(|e| e.to_string())
    };
    // See the note in `load_ai_config_in`.
    engine.configure(&|suffix: &str| get(suffix).ok().flatten());
    let nonblank = |v: Option<String>| v.filter(|s| !s.trim().is_empty());
    let binary = nonblank(get("binary_path")?).unwrap_or_else(|| engine.default_binary().to_string());
    let tools = get("allowed_tools")?
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    Ok(AiConfig { engine, provider: provider.to_string(), account, binary, model: model.to_string(), tools })
}

/// Reads a shared (provider-independent) prompt template. New installs store these under an
/// unprefixed key (`commit_template`); older ones stored them under the legacy `claude_*` key —
/// so we read the new key and fall back to the legacy one, preserving a user's existing
/// customization without a migration step. Empty means "use the engine's built-in default".
pub(crate) fn shared_template(conn: &Connection, key: &str, legacy_key: &str) -> Result<String, String> {
    let current = queries::get_setting(conn, key).map_err(|e| e.to_string())?;
    if let Some(v) = current.filter(|s| !s.trim().is_empty()) {
        return Ok(v);
    }
    Ok(queries::get_setting(conn, legacy_key)
        .map_err(|e| e.to_string())?
        .unwrap_or_default())
}

/// The user's Claude Code plugins and which of them CodeFlow's chats keep out — the switch under
/// Claude in Proveedores. The choice itself is a plain setting the pane writes
/// ([`crate::claude::CHAT_PLUGINS_OFF_KEY`]); this only says what there is to choose from.
#[tauri::command]
pub fn claude_chat_plugins() -> Vec<crate::claude::ChatPlugin> {
    let settings = ai_accounts::claude_config_dir(&ai_accounts::AccountEnv::system("claude"))
        .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok());
    crate::claude::chat_plugins(settings.as_deref())
}

#[tauri::command]
pub async fn generate_commit_message(
    app: AppHandle,
    db: State<'_, Db>,
    diff: String,
    run_id: Option<String>,
    workspace_id: Option<String>,
) -> Result<String, String> {
    let (config, template) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // The caller's workspace, so its default account applies — the one the chip beside Commit
        // names. Optional: a caller that does not say gets the task's pin or the provider's default.
        let config = load_ai_config_in(&conn, AiTask::Commit, workspace_id.as_deref())?;
        let template = shared_template(&conn, "commit_template", "claude_commit_template")?;
        (config, template)
    };
    ai_runs::scoped(app, run_id, async {
        ai::generate_commit_message(&*config.engine, &config.binary, &config.model, &diff, &template).await
    })
    .await
}

/// Drafts a reply to a pull-request comment thread — the "write it with AI" half of answering a
/// reviewer, next to writing it by hand.
///
/// `conversation` is the thread as the panel already renders it (author: text, one per line) and
/// `note` is the gist the user wants the reply to carry ("no aplica, es intencional"). Routed to
/// the Chat task rather than Fix: this only produces prose for a textarea the user then edits, so
/// it needs no tools, no working copy, and can run on a local model.
#[tauri::command]
pub async fn draft_pr_comment_reply(
    app: AppHandle,
    db: State<'_, Db>,
    conversation: String,
    note: Option<String>,
    run_id: Option<String>,
    workspace_id: Option<String>,
) -> Result<String, String> {
    draft_reply_on(app, db, conversation, note, run_id, workspace_id, None).await
}

/// The engine a task runs on: one chosen by the caller (a Flujos node's picker), else the task's
/// own routing.
fn config_for(conn: &Connection, task: AiTask, workspace_id: Option<&str>, chosen: Option<(&str, &str)>) -> Result<AiConfig, String> {
    match chosen {
        Some((provider, model)) if !provider.trim().is_empty() => {
            load_ai_config_as(conn, provider, model, ai_accounts::Choice::Auto, Some(task), workspace_id)
        }
        _ => load_ai_config_in(conn, task, workspace_id),
    }
}

/// `/btw` in an assistant chat: a question on the side of the conversation, answered apart from it
/// by the conversation's own engine and model (`provider`/`model`; the Chat task's routing when
/// they are not given). `context` is the conversation's end as the chat renders it. Nothing is
/// written to the conversation, and the turn that may be running is not touched.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn chat_side_question(
    app: AppHandle,
    db: State<'_, Db>,
    context: String,
    question: String,
    provider: Option<String>,
    model: Option<String>,
    run_id: Option<String>,
    workspace_id: Option<String>,
) -> Result<String, String> {
    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let chosen = provider.as_deref().map(|p| (p, model.as_deref().unwrap_or("")));
        config_for(&conn, AiTask::Chat, workspace_id.as_deref(), chosen)?
    };
    ai_runs::scoped(app, run_id, async {
        ai::side_question(&*config.engine, &config.binary, &config.model, &context, &question).await
    })
    .await
}

/// [`draft_pr_comment_reply`] on a chosen engine — Flujos' "Responder con IA".
pub(crate) async fn draft_reply_on(
    app: AppHandle,
    db: State<'_, Db>,
    conversation: String,
    note: Option<String>,
    run_id: Option<String>,
    workspace_id: Option<String>,
    engine: Option<(String, String)>,
) -> Result<String, String> {
    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // The workspace the review is open in, when the caller says — what lets its account answer
        // rather than the provider's default.
        config_for(&conn, AiTask::Chat, workspace_id.as_deref(), engine.as_ref().map(|(p, m)| (p.as_str(), m.as_str())))?
    };
    ai_runs::scoped(app, run_id, async {
        ai::draft_comment_reply(&*config.engine, &config.binary, &config.model, &conversation, note.as_deref()).await
    })
    .await
}

/// Stops a run started with the given id. `false` means it had already finished (or never
/// started) — the frontend treats that as "nothing to do" rather than an error, since the race
/// between clicking stop and the reply arriving is perfectly normal.
#[tauri::command]
pub fn cancel_ai_run(run_id: String) -> bool {
    ai_runs::cancel_by_user(&run_id)
}

/// «Pausar»: stops a run like [`cancel_ai_run`], and marks it so a chat turn keeps its engine session
/// and what it left half done, for «Continuar» (`crate::chat_pause`). `false` when it had already
/// finished.
#[tauri::command]
pub fn pause_ai_run(run_id: String) -> bool {
    ai_runs::pause_by_user(&run_id)
}

/// The providers whose read-only mode is a limit their CLI **enforces** — see
/// `ai::AiEngine::enforces_read_only`.
///
/// Asked of the engines rather than listed in the frontend, so the promise on screen ("it can only
/// answer in text", "writes nothing") comes from the same code that builds the command line. Where
/// a provider is missing from this list the UI says plainly that "text only" is a request. Fixed
/// for a build, so a window asks once.
/// Classifies the error an AI run failed with — quota, sign-in, missing CLI, provider outage, or
/// anything else — with the provider's own words and, for a quota, when it resets. See
/// `ai::classify_failure`; this is the frontend's door to the same function, so the chain executor
/// and the banners decide on one classifier rather than a copy of it.
#[tauri::command]
pub fn ai_classify_failure(error: String) -> ai::AiFailure {
    ai::classify_failure(&error)
}

/// The provider's most recent failure, kept until it answers again — what its row in Settings shows
/// once the toast is gone. See `provider_state`.
#[tauri::command]
pub fn provider_last_error(provider: String) -> Option<crate::provider_state::LastError> {
    crate::provider_state::last_error(&provider)
}

/// Forgets it: the person dismissed the row's error.
#[tauri::command]
pub fn provider_clear_error(provider: String) {
    crate::provider_state::clear(&provider);
}

/// Text to paste into an issue about this provider: its last failure and the app's version, and
/// nothing that identifies an account, a path or a conversation.
#[tauri::command]
pub fn provider_diagnostics(app: tauri::AppHandle, provider: String) -> String {
    crate::provider_state::diagnostics(&provider, &app.package_info().version.to_string())
}

/// Where the app's disk space goes (the database, models, caches, chat files…) and how much is free.
/// See `storage`.
#[tauri::command]
pub async fn storage_usage() -> Result<crate::storage::Usage, String> {
    tokio::task::spawn_blocking(crate::storage::usage).await.map_err(|e| e.to_string())
}

/// Gives back what the app rebuilds by itself (`cache`, old `logs`) and returns the bytes freed.
#[tauri::command]
pub async fn storage_clear(id: String) -> Result<u64, String> {
    tokio::task::spawn_blocking(move || crate::storage::clear(&id)).await.map_err(|e| e.to_string())?
}

/// Any other failure — a clone over a dead network, a file the OS refused, a full disk — as a kind
/// and a copyable reference. See `user_errors`.
#[tauri::command]
pub fn user_error_classify(error: String) -> crate::user_errors::UserError {
    crate::user_errors::classify(&error)
}

#[tauri::command]
pub fn ai_read_only_engines() -> Vec<String> {
    crate::provider_caps::read_only_ids()
}

/// Which AI CLIs have a newer version. Quiet by design: empty on any failure. See `cli_updates`.
#[tauri::command]
pub async fn cli_updates_check(force: Option<bool>) -> Vec<crate::cli_updates::CliUpdate> {
    crate::cli_updates::check_all(force.unwrap_or(false)).await
}

/// The installed AI CLIs that are updated on request only (no version to compare with), for the
/// «Actualizar» buttons in Ajustes › Proveedores. See `cli_updates::on_request`.
#[tauri::command]
pub async fn cli_updates_list_on_request() -> Vec<crate::cli_updates::CliUpdate> {
    crate::cli_updates::on_request().await
}

/// "Skip this version": no card for it until a newer one is published.
#[tauri::command]
pub fn cli_updates_skip(provider: String, version: String) {
    crate::cli_updates::skip(&provider, &version);
}

/// Runs the CLI's own update command. `before` is the version the card showed.
#[tauri::command]
pub async fn cli_updates_install(
    app: tauri::AppHandle,
    provider: String,
    before: String,
) -> Result<crate::cli_updates::UpdateResult, String> {
    crate::cli_updates::update(&app, &provider, &before).await
}

/// Every provider's capabilities and how its CLI updates itself. See `provider_caps`.
#[tauri::command]
pub fn provider_caps() -> Vec<crate::provider_caps::ProviderCaps> {
    crate::provider_caps::all()
}

/// Lists the models a provider's CLI reports as actually available (e.g. `opencode models`), so the
/// Settings model picker shows the real set instead of a hardcoded guess. `provider` is the tab the
/// user is looking at; it defaults to the active provider when omitted. Returns an empty list for
/// providers whose CLI has no such command (Claude/Gemini) — the frontend falls back to its curated
/// list there.
#[tauri::command]
///
/// `account` lists what that account of the provider offers — a plan decides which models exist,
/// and Codex keeps its catalogue per account. An id that no longer exists lists the system one.
pub async fn list_ai_models(
    db: State<'_, Db>,
    provider: Option<String>,
    account: Option<String>,
) -> Result<Vec<String>, String> {
    let (engine, binary) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let provider = provider
            .filter(|p| !p.trim().is_empty())
            .map(Ok)
            .unwrap_or_else(|| active_provider(&conn))?;
        let explicit = match ai_accounts::Choice::parse(account.as_deref()) {
            ai_accounts::Choice::Auto => ai_accounts::Choice::System,
            other => other,
        };
        let engine = ai::engine_as(&provider, ai_accounts::resolve(&conn, &provider, None, None, explicit));
        let binary = queries::get_setting(&conn, &format!("{provider}_binary_path"))
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| engine.default_binary().to_string());
        (engine, binary)
    };
    ai::list_models(&*engine, &binary).await
}

/// The engine a chat turn in this project runs on when nothing pins one: the chat routing of the
/// project's workspace, provider and model (the model empty for "the CLI's own default"). What the
/// phone's chat chip names before its conversation has an answer to read the engine from — see the
/// `chat_routing` arm in `remotectl::dispatch`.
pub(crate) fn chat_route(db: &Db, project_id: &str) -> Result<(String, String), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let workspace_id = queries::get_project(&conn, project_id)
        .map_err(|e| e.to_string())?
        .map(|project| project.workspace_id);
    let config = load_ai_config_in(&conn, AiTask::Chat, workspace_id.as_deref())?;
    Ok((config.provider, config.model))
}

/// Whether a provider is ready to use, for the Settings status badge.
#[derive(Serialize)]
pub struct ProviderStatus {
    available: bool,
    /// Resolved binary path / endpoint when available; the missing binary name or the connection
    /// error when not. The frontend pairs this with a translated label.
    detail: String,
    /// The binary path or endpoint that was checked — echoed back so the UI can show what it tried.
    binary: String,
}

/// Checks whether `provider`'s CLI is actually installed, so Settings can show "available / not
/// found" instead of letting the user discover it when an action fails.
#[tauri::command]
pub async fn check_ai_provider(db: State<'_, Db>, provider: String) -> Result<ProviderStatus, String> {
    // The provider that is part of the app has no binary to look for: it is ready when the «Local
    // model» pane's model is, and `detail` carries the model (or why it is not).
    if provider == crate::local_agent::PROVIDER_ID {
        let (available, detail) = crate::local_agent::status().await;
        return Ok(ProviderStatus { available, detail, binary: String::new() });
    }
    let binary = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let engine = ai::engine_for(&provider);
        queries::get_setting(&conn, &format!("{provider}_binary_path"))
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| engine.default_binary().to_string())
    };
    let (available, detail) = ai::probe(&binary);
    Ok(ProviderStatus { available, detail, binary })
}

/// Proposes an AI-merged version of a conflicted file (from its base/ours/theirs index stages).
/// Returns the resolved file content as a string — nothing is written to disk here; the frontend
/// shows it for review and only writes + stages it once the user accepts.
#[tauri::command]
pub async fn resolve_conflict_with_ai(
    app: AppHandle,
    db: State<'_, Db>,
    repo_path: String,
    rel_path: String,
    run_id: Option<String>,
) -> Result<String, String> {
    let (config, template) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let workspace = ai_accounts::workspace_of_repo(&conn, &repo_path);
        let config = load_ai_config_in(&conn, AiTask::Conflict, workspace.as_deref())?;
        let template = shared_template(&conn, "resolve_conflict_template", "claude_resolve_conflict_template")?;
        (config, template)
    };
    let versions = git::merge::conflict_versions(&repo_path, &rel_path)?;
    ai_runs::scoped(app, run_id, async {
        ai::resolve_conflict(
            &*config.engine,
            &config.binary,
            &config.model,
            &rel_path,
            &versions.base,
            &versions.ours,
            &versions.theirs,
            &template,
        )
        .await
    })
    .await
}

#[tauri::command]
pub fn default_commit_template() -> String {
    ai::DEFAULT_COMMIT_TEMPLATE.to_string()
}

#[tauri::command]
pub fn default_analyze_template() -> String {
    ai::DEFAULT_ANALYZE_TEMPLATE.to_string()
}

#[tauri::command]
pub fn default_resolve_conflict_template() -> String {
    ai::DEFAULT_RESOLVE_CONFLICT_TEMPLATE.to_string()
}

/// The built-in prompt the CI failure analyser runs when `pipeline_template` is blank.
///
/// Added late: the setting has been honoured by `analyze_pipeline_failure` since that feature
/// shipped, but with no command exposing the default there was no way to build an editor for it —
/// so the one prompt about reading a build log was the one prompt nobody could change.
#[tauri::command]
pub fn default_pipeline_template() -> String {
    ai::DEFAULT_PIPELINE_TEMPLATE.to_string()
}

/// The built-in prompt behind "Rellenar con IA" when `sample_rows_template` is blank.
///
/// Worth having editable rather than fixed: this is the one prompt in the app whose *output* is
/// data about a domain, so "los nombres son chilenos", "los importes van en pesos" and "las fechas
/// son de 2024" are standing preferences rather than something to retype into the box every time.
#[tauri::command]
pub fn default_sample_rows_template() -> String {
    ai::DEFAULT_ROWS_PROMPT.to_string()
}

/// The built-in prompt behind «Resumen hablado» when `spoken_summary_template` is blank.
#[tauri::command]
pub fn default_spoken_summary_template() -> String {
    ai::SPOKEN_SUMMARY_PROMPT.to_string()
}

/// The other repositories of the workspace a conversation was widened to, from the panel's «repos»
/// chip: `wanted` less the chat's own. An id that names no repository of the workspace is refused
/// rather than dropped — a stale pick would otherwise turn quietly into a narrower turn than the
/// user asked for.
fn scoped_repos(
    projects: Vec<crate::db::models::Project>,
    own: &str,
    wanted: Option<&[String]>,
) -> Result<Vec<crate::db::models::Project>, String> {
    let wanted: Vec<&String> = wanted.unwrap_or_default().iter().filter(|id| id.as_str() != own).collect();
    if let Some(unknown) = wanted.iter().find(|id| !projects.iter().any(|p| &p.id == **id)) {
        return Err(format!("unknown repository for this workspace: {unknown}"));
    }
    Ok(projects.into_iter().filter(|p| wanted.iter().any(|id| **id == p.id)).collect())
}

/// What the model is told about the repositories a conversation was widened to: where they are and
/// what they are on, and that it works in them as in its own.
fn scope_note(own: &str, repos: &[crate::workspace_chat::RepoLine]) -> String {
    let mut out = format!(
        "[Repositorios de esta conversación — lo añade CodeFlow; el usuario los eligió en el chat]\nAdemás de {own} (el directorio de trabajo), este turno trabaja en:"
    );
    for repo in repos {
        out.push_str(&format!("\n- {} — {}", repo.name, repo.path));
        if !repo.on_disk {
            out.push_str(" (no está en disco)");
        } else if !repo.branch.is_empty() {
            out.push_str(&format!(" (rama {})", repo.branch));
        }
        if repo.on_disk && !repo.is_git {
            out.push_str(" (no es un repositorio git: sus cambios no se pueden deshacer)");
        }
    }
    out.push_str("\nPuedes leerlos y cambiarlos con rutas absolutas. Los demás repositorios del workspace no están en esta conversación: no los cambies.");
    out
}

/// A turn's changes as its row keeps them: `{"id", "paths"}` for the chat's own repository — the
/// shape every reader already takes — and, when it changed others it was widened to, `also`: one
/// `{"repo", "path", "id", "paths"}` each, the workspace chat's shape. `None` when nothing changed.
fn turn_record(
    own: Option<crate::git::checkpoint::TurnChange>,
    others: Vec<crate::git::checkpoint::TurnChange>,
    repos: &[crate::workspace_chat::RepoLine],
) -> Option<String> {
    if own.is_none() && others.is_empty() {
        return None;
    }
    let mut record = match own {
        Some(change) => serde_json::json!({ "id": change.id, "paths": change.paths }),
        None => serde_json::json!({ "id": "", "paths": [] }),
    };
    if !others.is_empty() {
        let also: Vec<serde_json::Value> = others
            .into_iter()
            .map(|change| {
                let repo = repos.iter().find(|repo| repo.path == change.path).map(|repo| repo.name.clone()).unwrap_or_default();
                serde_json::json!({ "repo": repo, "path": change.path, "id": change.id, "paths": change.paths })
            })
            .collect();
        record["also"] = serde_json::Value::Array(also);
    }
    Some(record.to_string())
}

/// Snapshots the working tree before an AI action that can write to it, so the run is undoable.
/// Best-effort by design: a repo that can't be snapshotted (no HEAD yet, an unreadable index)
/// must not block the action the user actually asked for — they just don't get the undo button.
fn checkpoint_before(repo_path: &str, kind: &str) -> Option<String> {
    match git::checkpoint::create(repo_path, kind) {
        Ok(id) => Some(id),
        Err(e) => {
            eprintln!("checkpoint before '{kind}' failed: {e}");
            None
        }
    }
}

/// Discards a checkpoint whose run turned out to change nothing on disk — an "undo" that would
/// restore zero files is just clutter in the list.
fn checkpoint_after(repo_path: &str, checkpoint: Option<String>) {
    if let Some(id) = checkpoint {
        let _ = git::checkpoint::remove_if_unchanged(repo_path, &id);
    }
}

/// What [`analyze_working_changes`] fails with when there is nothing uncommitted to read — HEAD and
/// the working tree agree, staged or not. A prefix the frontend matches, the same way it matches
/// `ai_locks::BUSY_MARKER`.
pub const NOTHING_TO_ANALYZE_MARKER: &str = "NOTHING_TO_ANALYZE::";

/// Scans everything not yet committed — staged, unstaged and untracked alike (HEAD → working tree)
/// — for bugs and vulnerabilities before the user commits it. Folds in the same workspace-level
/// context/instructions/skills/MCPs as a PR review, just pointed at the local diff instead of a pull
/// request.
///
/// It used to read index → working tree only, so the moment right before a commit — everything
/// staged — was exactly when it had nothing to analyze.

#[tauri::command]
pub async fn analyze_working_changes(
    app: AppHandle,
    db: State<'_, Db>,
    project_id: String,
    job_id: String,
    // When an SDD/Harness agent runs this analysis, its provider + model + prompt for this run.
    agent_provider: Option<String>,
    agent_model: Option<String>,
    agent_prompt: Option<String>,
) -> Result<String, String> {
    let project = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        queries::get_project(&conn, &project_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Project not found".to_string())?
    };
    let workspace_id = project.workspace_id.clone();

    // Listed in the repository so a chat or a fix running beside it is told an analysis is reading
    // the tree. It reads, so it is not refused and it waits for nobody — see `ai_locks`.
    let _presence = ai_locks::enter(&project.local_path, "un análisis de los cambios sin commitear (solo lee)");

    let (contexts, skills, config, analyze_template) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let contexts = queries::list_review_contexts(&conn, &workspace_id).map_err(|e| e.to_string())?;
        let skills = queries::list_workspace_skills(&conn, &workspace_id).map_err(|e| e.to_string())?;
        // An active agent analyzes on its own provider + model; otherwise the Analyze routing.
        let config = match (agent_provider.as_deref(), agent_model.as_deref()) {
            (Some(p), Some(m)) if !p.trim().is_empty() && !m.trim().is_empty() => load_ai_config_as(
                &conn,
                p,
                m,
                ai_accounts::Choice::Auto,
                Some(AiTask::Analyze),
                Some(&workspace_id),
            )?,
            _ => load_ai_config_in(&conn, AiTask::Analyze, Some(&workspace_id))?,
        };
        let analyze_template = shared_template(&conn, "analyze_template", "claude_analyze_template")?;
        (contexts, skills, config, analyze_template)
    };

    // Best-effort, same as the PR review path — a missing/unwritable skills dir shouldn't
    // block the analysis itself.
    let _ = sync_skills_into_project(&skills, &workspace_id, &project.local_path);

    let diff_files = git::diff::get_uncommitted_diff(&project.local_path, None)?;
    // An empty diff used to go to the engine anyway, which answered about nothing and left a red row
    // in the history. The buttons that start an analysis are off when there is nothing to read; this
    // is for a tree that emptied between the click and here — a commit from a terminal, a phone.
    // Refused before any engine starts and filed nowhere: nothing to analyze is not a failed run.
    if diff_files.is_empty() {
        return Err(NOTHING_TO_ANALYZE_MARKER.to_string());
    }
    let diff_text = git::diff::render_diff_for_prompt(&diff_files);

    let mut enabled_contexts: Vec<(String, String)> = contexts
        .into_iter()
        .filter(|c| c.enabled)
        .map(|c| (c.name, c.content))
        .collect();
    if let Some(prompt) = agent_prompt.as_deref().filter(|p| !p.trim().is_empty()) {
        enabled_contexts.insert(0, ("Agent".to_string(), prompt.to_string()));
    }


    // The job id doubles as the run id: the job row the UI already renders is exactly the thing
    // that should show this run's live output and its stop button.
    let result = ai_runs::scoped(app, Some(job_id.clone()), async {
        ai::analyze_changes(
            &*config.engine,
            &config.binary,
            &config.model,
            &enabled_contexts,
            &diff_text,
            &config.tools,
            &project.local_path,
            &analyze_template,
        )
        .await
    })
    .await;

    // A run the user stopped isn't history worth keeping: it has no result, and filing it as an
    // error would leave a permanent red row for something they did on purpose.
    if !matches!(&result, Err(e) if e.starts_with(ai_runs::CANCELLED_MARKER)) {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let _ = match &result {
            Ok(text) => queries::add_job_history(&conn, &job_id, &project_id, "analyze-changes", "Análisis de cambios", "done", Some(text), None, "{}"),
            Err(e) => queries::add_job_history(&conn, &job_id, &project_id, "analyze-changes", "Análisis de cambios", "error", None, Some(e), "{}"),
        };
    }

    result
}

/// Asks the active engine to apply one finding's fix (from a PR review or a pre-commit analysis)
/// directly to the working tree — `finding_prompt` is the finding's location/why/suggestion,
/// pre-formatted by the frontend from the already-parsed finding. Leaves the result as
/// uncommitted changes; nothing here stages, commits, or pushes anything.
///
/// `verify_command`, when given, is run after the fix (see `fix_verify`): a failure gets the agent
/// one more turn with the command's output, and the outcome is appended to the result.
#[tauri::command]
pub async fn resolve_finding_with_ai(
    app: AppHandle,
    db: State<'_, Db>,
    project_id: String,
    finding_prompt: String,
    run_id: Option<String>,
    verify_command: Option<String>,
) -> Result<String, String> {
    resolve_finding_on(app, db, project_id, finding_prompt, run_id, None, verify_command).await
}

/// [`resolve_finding_with_ai`] on a chosen engine — Flujos' "Resolver con IA".
pub(crate) async fn resolve_finding_on(
    app: AppHandle,
    db: State<'_, Db>,
    project_id: String,
    finding_prompt: String,
    run_id: Option<String>,
    engine: Option<(String, String)>,
    verify_command: Option<String>,
) -> Result<String, String> {
    let project = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        queries::get_project(&conn, &project_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Project not found".to_string())?
    };
    // This one writes: it applies a fix to the working copy. Shared like every run (see `ai_locks`),
    // and told who else is in the checkout, the way a chat turn is.
    let presence = ai_locks::enter(&project.local_path, "una corrección automática de un hallazgo (edita archivos)");
    let finding_prompt = match ai::parallel_work_note(&presence.others()) {
        Some(note) => format!("{finding_prompt}{note}"),
        None => finding_prompt,
    };

    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        config_for(&conn, AiTask::Fix, Some(&project.workspace_id), engine.as_ref().map(|(p, m)| (p.as_str(), m.as_str())))?
    };

    let checkpoint = checkpoint_before(&project.local_path, "fix-finding");
    let verify_command = verify_command.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
    let result = ai_runs::scoped(app, run_id, async {
        let fixed = ai::apply_finding_fix(&*config.engine, &config.binary, &config.model, &finding_prompt, &project.local_path)
            .await?;
        let Some(command) = verify_command.as_deref() else { return Ok(fixed) };
        let repo = std::path::Path::new(&project.local_path);
        let first = super::fix_verify::run(command, repo).await?;
        record_verification(&project.local_path, command, first.passed, 1);
        if first.passed {
            return Ok(format!("{fixed}\n\n✅ Verificado: `{command}` pasó."));
        }
        // One repair turn with the command's own words, then the command again — never a loop.
        let repair = super::fix_verify::repair_prompt(&finding_prompt, command, &first);
        let repaired = ai::apply_finding_fix(&*config.engine, &config.binary, &config.model, &repair, &project.local_path).await?;
        let second = super::fix_verify::run(command, repo).await?;
        record_verification(&project.local_path, command, second.passed, 2);
        Ok(if second.passed {
            format!("{fixed}\n\n🔁 La primera versión no pasaba `{command}`; se ajustó y ahora pasa.\n{repaired}")
        } else {
            let tail: String = second.tail.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
            format!(
                "{fixed}\n\n❌ `{command}` sigue fallando{} tras un intento de reparación. Revisa los cambios antes de confirmarlos:\n```\n{tail}\n```",
                if second.timed_out { " (tiempo agotado)" } else { "" }
            )
        })
    })
    .await;
    // Runs after failures and cancellations too: an agent killed mid-edit is exactly when a
    // half-applied fix needs undoing, so the checkpoint only goes away if nothing moved.
    checkpoint_after(&project.local_path, checkpoint);
    result
}

/// Drops a resume token that was minted by a *different* engine than the one about to run.
///
/// Session tokens aren't portable across providers. Every engine that resumes now hands back a real
/// id, and each namespaces it differently (a Claude UUID, an opencode `ses_…`, a Codex rollout
/// UUID, an agy conversation id); agy falls back to a fixed "continue your last run" sentinel only
/// when its CLI printed no id. Replaying any of them into a *different* engine
/// either fails outright (`claude --resume ses_abc`) or — worse — silently continues something
/// unrelated, answering with the wrong context. Returning `None` makes the turn open a fresh engine
/// session, which also re-sends the project context.
///
/// This is only about crossing *between* providers. Two conversations on the *same* provider are
/// kept apart by the engines themselves, by resuming a specific id rather than "the last run".
///
/// The model picker refuses to switch provider while a chat is open, so this is the backstop for
/// the paths it doesn't cover: routing edited in Settings, and a past conversation reopened after
/// its provider changed. Anything it can't determine (no recorded provider, a read that failed)
/// keeps the token — discarding a working session is the worse failure.
///
/// **The account counts as much as the provider.** A CLI keeps its sessions in its state
/// directory, and each account has its own (see `crate::ai_accounts`), so a token minted by the
/// work account is as foreign to the personal one as a Claude token is to Codex. The second value
/// says the token was dropped for that reason, which the panel turns into a notice.
/// The JSON `activity_log.question_files` holds for a question: its files and skill, or `None` when
/// it carried neither.
fn question_files_json(attachments: &[ai::AiAttachment], skill: Option<&crate::provider_skills::SkillPick>) -> Option<String> {
    if attachments.is_empty() && skill.is_none() {
        return None;
    }
    let files: Vec<serde_json::Value> = attachments
        .iter()
        .map(|file| {
            serde_json::json!({
                "id": std::path::Path::new(&file.path).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
                "name": file.name,
                "path": file.path,
                "isImage": file.is_image,
            })
        })
        .collect();
    Some(serde_json::json!({ "files": files, "skill": skill.map(|pick| pick.name.clone()) }).to_string())
}

fn session_for_engine(
    conn: &Connection,
    project_id: &str,
    conversation_id: Option<&str>,
    session_id: Option<String>,
    provider: &str,
    account_id: Option<&str>,
) -> (Option<String>, bool) {
    let Some(session_id) = session_id else { return (None, false) };
    let Some(conversation_id) = conversation_id else { return (Some(session_id), false) };
    match queries::last_turn_engine(conn, project_id, conversation_id) {
        Ok(Some((previous, _))) if previous != provider => (None, false),
        Ok(Some((_, previous_account))) if previous_account.as_deref() != account_id => (None, true),
        _ => (Some(session_id), false),
    }
}

/// `@cambios` / `@rama` in a question: the diffs they name, read now and appended for the engine —
/// see `ai::special_mentions`. Empty when the question names neither.
fn special_mention_notes(asked: &str, repo: &str) -> String {
    let (changes, branch) = ai::special_mentions(asked);
    let mut out = String::new();
    for sha in ai::commit_mentions(asked).into_iter().take(3) {
        let found = git2::Repository::open(repo).ok().and_then(|r| {
            let commit = r.revparse_single(&sha).ok()?.peel_to_commit().ok()?;
            let author = commit.author().name().unwrap_or("").to_string();
            Some((commit.id().to_string(), commit.message().unwrap_or("").trim().to_string(), author))
        });
        match found {
            Some((id, message, author)) => {
                let diff = git::diff::get_commit_diff(repo, &id)
                    .map(|files| git::diff::render_diff_for_prompt(&files))
                    .unwrap_or_default();
                let title = format!("El commit {} de {author} (@commit), con el mensaje:\n{message}\n\nSu diff contra el primer padre", &id[..7]);
                out.push_str(&ai::diff_mention_note(&title, &diff));
            }
            None => out.push_str(&format!("\n\n---\n@commit:{sha}: no existe en este repositorio.")),
        }
    }
    if changes {
        let diff = git::diff::get_uncommitted_diff(repo, None)
            .map(|files| git::diff::render_diff_for_prompt(&files))
            .unwrap_or_default();
        out.push_str(&ai::diff_mention_note("Cambios sin commit del repositorio (@cambios)", &diff));
    }
    if branch {
        let current = git2::Repository::open(repo)
            .ok()
            .and_then(|r| r.head().ok().and_then(|h| h.shorthand().ok().map(str::to_string)))
            .unwrap_or_default();
        match git::diff::default_base_branch(repo).filter(|base| !current.is_empty() && base != &current) {
            Some(base) => {
                // The local branch by its full ref: by its bare name the remote-tracking copy wins,
                // and that is the branch as last pushed, not as it is here.
                let diff = git::diff::get_branch_diff(repo, &base, &format!("refs/heads/{current}"))
                    .map(|files| git::diff::render_diff_for_prompt(&files))
                    .unwrap_or_default();
                out.push_str(&ai::diff_mention_note(&format!("Lo que la rama {current} añade sobre {base} (@rama)"), &diff));
            }
            None => out.push_str("\n\n---\n@rama: la rama actual es la base del repositorio (o no se pudo leer), así que no hay diff de rama."),
        }
    }
    out
}

/// How much of a repository conversation a turn is handed, by why it is handed any.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Replay {
    /// An engine that keeps no session (Cline, CodeFlow's): re-sent on every turn, so kept short.
    EveryTurn,
    /// A fresh session on a conversation that already has turns — a branch («Bifurcar desde aquí»),
    /// a session the CLI lost. Said once, after which the session carries it, so it can afford the
    /// conversation itself: at the every-turn size a branch of a long thread was told its last three
    /// or four exchanges, each answer cut at 3,000 characters, and knew next to nothing of the rest.
    Once,
    /// What a compaction hands the model that summarises it, on an engine whose model has the room:
    /// as much of the conversation as there is to keep.
    Summary,
}

impl Replay {
    /// Characters in all, per question, per answer — the newest turns win.
    fn budget(self) -> (usize, usize, usize) {
        match self {
            Replay::EveryTurn => (16_000, 2_000, 3_000),
            Replay::Once => (40_000, 4_000, 12_000),
            Replay::Summary => (100_000, 6_000, 16_000),
        }
    }
}

/// A repository conversation as it is told again: the text, and what it took to make it.
#[derive(Default)]
struct Replayed {
    text: Option<String>,
    /// Turns that did not fit and are said to be missing.
    left_out: usize,
    /// The answered turns it stands for — the ones a compaction already covers included.
    turns: usize,
    /// When the newest of them was filed.
    through: Option<String>,
}

/// A repository conversation's turns so far, since its last `/clear`, for an engine that does not
/// carry them itself. Failed turns are left out: an error is this app's sentence, not the model's.
/// Turns that do not fit are said to be missing, so the model answers "that is not in what I have"
/// rather than inventing them. A conversation that was compacted is told as its summary and the
/// turns since (`queries::PanelCompaction`).
fn panel_transcript(conn: &Connection, project_id: &str, conversation_id: &str, replay: Replay) -> Option<String> {
    panel_replay(conn, project_id, conversation_id, replay).text
}

fn panel_replay(conn: &Connection, project_id: &str, conversation_id: &str, replay: Replay) -> Replayed {
    let (budget, question_chars, answer_chars) = replay.budget();
    let Ok(turns) = queries::get_conversation_messages_lite(conn, project_id, conversation_id) else { return Replayed::default() };
    let cleared = queries::conversation_resets(conn, conversation_id).ok().and_then(|resets| resets.into_iter().max());
    let compaction = queries::panel_compaction(conn, conversation_id).ok().flatten();
    let clip = |text: &str, max: usize| -> String {
        let text = text.trim();
        if text.chars().count() <= max {
            text.to_string()
        } else {
            format!("{}…", text.chars().take(max).collect::<String>())
        }
    };
    // A turn the user stopped or paused, or that failed after the engine took instructions the user
    // wrote meanwhile, is still part of what was asked: its question and those instructions are
    // told, and the turn says it never answered. Any other failed turn stays out.
    let told_turn = |turn: &crate::db::models::ActivityLogEntry| {
        if turn.answer.trim().is_empty() {
            return false;
        }
        !turn.is_error || turn.answer.starts_with(ai_runs::CANCELLED_MARKER) || turn.question.contains(crate::steer::STEER_MARK)
    };
    let answered: Vec<&crate::db::models::ActivityLogEntry> = turns
        .iter()
        .filter(|turn| told_turn(turn))
        .filter(|turn| cleared.as_deref().map_or(true, |at| turn.created_at.as_str() > at))
        .collect();
    let in_summary = |turn: &crate::db::models::ActivityLogEntry| compaction.as_ref().is_some_and(|c| turn.created_at.as_str() <= c.through.as_str());
    let live: Vec<&&crate::db::models::ActivityLogEntry> = answered.iter().filter(|turn| !in_summary(turn)).collect();
    let parts: Vec<String> = live
        .iter()
        .map(|turn| {
            // The words added mid-turn are kept whole and in order: they sit at the end of the
            // stored question, which is exactly what a cut of a long one removes.
            let mut pieces = turn.question.split(crate::steer::STEER_MARK);
            let mut told = format!("User: {}", clip(pieces.next().unwrap_or_default(), question_chars));
            for added in pieces.map(str::trim).filter(|added| !added.is_empty()) {
                told.push_str(&format!("\n{}: {}", crate::steer::ADDED_LABEL, clip(added, question_chars)));
            }
            let answer = if !turn.is_error {
                clip(&crate::follow_ups::plain(&turn.answer), answer_chars)
            } else if turn.answer.starts_with(ai_runs::CANCELLED_MARKER) {
                "[turn stopped before it was answered; the request above still stands]".to_string()
            } else {
                "[turn failed before it was answered; the request above still stands]".to_string()
            };
            format!("{told}\nAssistant: {answer}")
        })
        .collect();
    let mut kept: Vec<&String> = Vec::new();
    let mut total = 0;
    for part in parts.iter().rev() {
        if total + part.len() > budget && !kept.is_empty() {
            break;
        }
        total += part.len();
        kept.push(part);
    }
    kept.reverse();
    let left_out = parts.len() - kept.len();
    let mut told: Vec<String> = Vec::new();
    if let Some(compaction) = &compaction {
        told.push(format!("[Resumen de los {} turnos anteriores, escrito al compactar la conversación. Es todo lo que tienes de ellos.]\n{}", compaction.turns, compaction.summary.trim()));
    }
    if left_out > 0 {
        told.push(format!("[…{left_out} turnos anteriores omitidos: no los tienes. Si te preguntan por ellos, dilo en vez de suponer.]"));
    }
    // What the user added mid-turn, from turns that are only a summary or no longer fit: said as it
    // was written, because a summary is not trusted to have kept it.
    let no_longer_whole: Vec<&str> = answered
        .iter()
        .filter(|turn| in_summary(turn))
        .chain(live.iter().take(left_out).map(|turn| &**turn))
        .flat_map(|turn| crate::steer::added_in(&turn.question))
        .collect();
    told.extend(crate::steer::pinned(&no_longer_whole));
    if !kept.is_empty() {
        told.push(kept.iter().map(|part| part.as_str()).collect::<Vec<_>>().join("\n\n"));
    }
    // Messages an engine was handed that no stored turn holds (the turn was never filed, or the app
    // went down first): the ledger kept them.
    let unfiled = crate::steer::unfiled(conn, conversation_id, cleared.as_deref(), &|text| turns.iter().any(|turn| turn.question.contains(text)));
    let has_unfiled = !unfiled.is_empty();
    told.extend(unfiled);
    Replayed {
        text: (!kept.is_empty() || compaction.is_some() || has_unfiled).then(|| told.join("\n\n")),
        left_out,
        turns: answered.len(),
        through: answered.last().map(|turn| turn.created_at.clone()),
    }
}

/// The messages still queued and the files a repository conversation carries, for the session that
/// takes it over — see `chat_cmd::carried_context`, which does the same for the chat app.
fn carried_context(db: &State<'_, Db>, project_id: &str, conversation_id: &str, current: &str, cloud: bool) -> Vec<(String, String)> {
    use crate::context::handoff;
    let mut out = Vec::new();
    let Ok(conn) = db.0.lock() else { return out };
    let blob = queries::get_setting(&conn, "chat_queues").ok().flatten().unwrap_or_default();
    let pending = handoff::pending_from_queues(&blob, &[format!("panel:{conversation_id}")], current);
    out.extend(handoff::pending_note(&pending).map(|note| ("Queued messages".to_string(), note)));
    let files = super::chat_attach::repo_conversation_attachments(conversation_id);
    if !files.is_empty() {
        let local_agent = queries::get_conversation_messages_lite(&conn, project_id, conversation_id)
            .map(|turns| turns.iter().any(|turn| turn.provider.as_deref() == Some(crate::local_agent::PROVIDER_ID)))
            .unwrap_or(false);
        let note = if handoff::files_may_travel(cloud, local_agent) {
            handoff::files_note(&files.iter().map(|f| handoff::Carried { name: f.name.clone(), path: f.path.clone(), image: f.is_image }).collect::<Vec<_>>())
        } else {
            Some(handoff::FILES_WITHHELD.to_string())
        };
        out.extend(note.map(|note| ("Conversation files".to_string(), if cloud { crate::secret_scan::redact(&note).0 } else { note })));
    }
    out
}

/// The handoff note for the repository at `path` — see `context::handoff`. Read off the async
/// threads: it runs git. Paths are redacted for a cloud provider like any other context.
/// `progress` is what the conversation's stored turns say they did (`handoff::progress`): it is told
/// after the facts, with the next action CodeFlow infers from both.
/// `brief`: the task's goal and approved decisions (`ai_memory::task_brief`), when the conversation is
/// an agent task's — told first: it is what the work is for.
async fn work_state(path: &str, name: &str, conversation_id: Option<&str>, cloud: bool, progress: Option<crate::context::handoff::Progress>, brief: Option<String>) -> Option<String> {
    let (root, name, conversation) = (std::path::PathBuf::from(path), name.to_string(), conversation_id.unwrap_or_default().to_string());
    let text = tokio::task::spawn_blocking(move || {
        let facts = crate::context::handoff::repo_facts(&root)?;
        // The one in memory, or — after a restart — the one kept on disk: the evidence outlives the app.
        let check = crate::harness::evidence::last_check(&conversation)
            .or_else(|| crate::ai_usage::with_conn(|conn| crate::harness::evidence::stored_check(conn, &conversation, &name)).flatten());
        let mut note = crate::context::handoff::note(&name, &facts, check.as_ref());
        if let Some(brief) = brief {
            note = format!("{brief}\n\n{note}");
        }
        let (failed, stale) = crate::context::handoff::check_state(&facts, check.as_ref());
        if let Some(progress) = progress.as_ref().and_then(|progress| crate::context::handoff::progress_note(progress, failed, stale)) {
            note.push_str("\n\n");
            note.push_str(&progress);
        }
        if let Some(profile) = crate::standards::active::handoff_note(&conversation) {
            note.push('\n');
            note.push_str(&profile);
        }
        Some(note)
    })
    .await
    .ok()
    .flatten()?;
    Some(if cloud { crate::secret_scan::redact(&text).0 } else { text })
}

/// Compacts a repository conversation: its engine writes a summary of what the conversation would
/// be told again, and from then on that summary stands in for those turns — in the fresh session
/// its next question opens, and on every turn of an engine that keeps none. The app's own
/// compaction, as the chat workspace has (`chat_cmd::chat_compact`): no turn is deleted, and
/// [`repo_chat_uncompact`] puts the full replay back. No lease of its own — both callers hold the
/// conversation's.
///
/// Compacting twice covers the whole conversation both times: the material is the summary already
/// there and the turns since.
async fn compact_panel(
    app: AppHandle,
    db: &State<'_, Db>,
    project_id: &str,
    conversation_id: &str,
    config: &AiConfig,
    guidance: Option<&str>,
    run_id: Option<String>,
) -> Result<queries::PanelCompaction, String> {
    // A model that is handed the conversation on every turn has, by that, no room to spare: it is
    // given what a fresh session would be, not the long form.
    let size = if config.engine.resumes_sessions() { Replay::Summary } else { Replay::Once };
    let replayed = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        panel_replay(&conn, project_id, conversation_id, size)
    };
    let (Some(material), Some(through)) = (replayed.text, replayed.through) else {
        return Err("there is nothing to compact yet".to_string());
    };
    // Not the repository: it reads a transcript and writes a paragraph.
    let cwd = std::env::temp_dir().join("codeflow-compact").join(conversation_id);
    let summary = super::chat_cmd::summarize_material(app, config, material, &cwd, guidance, run_id, true).await;
    let _ = std::fs::remove_dir_all(&cwd);
    let summary = summary?;
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    queries::set_panel_compaction(&conn, project_id, conversation_id, &summary, &through, replayed.turns as i64).map_err(|e| e.to_string())?;
    queries::panel_compaction(&conn, conversation_id).map_err(|e| e.to_string())?.ok_or_else(|| "the compaction was not kept".to_string())
}

/// «Compactar» in a repository conversation, on any engine — see [`compact_panel`]. Runs the
/// engine once, on the conversation's model (its fast one only if that fails), and takes the
/// conversation's own lease: it
/// cannot run beside a turn of the same conversation.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn repo_chat_compact(
    app: AppHandle,
    db: State<'_, Db>,
    project_id: String,
    conversation_id: String,
    provider: Option<String>,
    model: Option<String>,
    account: Option<String>,
    guidance: Option<String>,
    run_id: Option<String>,
) -> Result<queries::PanelCompaction, String> {
    let (project, config) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let project = queries::get_project(&conn, &project_id).map_err(|e| e.to_string())?.ok_or_else(|| "Project not found".to_string())?;
        // The engine the conversation is on, as its turns choose it: the one pinned in the panel,
        // else the chat routing of the repository's workspace.
        let config = match (provider.as_deref(), model.as_deref()) {
            (Some(p), m) if !p.trim().is_empty() => {
                load_ai_config_as(&conn, p, m.unwrap_or("").trim(), ai_accounts::Choice::parse(account.as_deref()), Some(AiTask::Chat), Some(&project.workspace_id))?
            }
            _ => load_ai_config_in(&conn, AiTask::Chat, Some(&project.workspace_id))?,
        };
        (project, config)
    };
    let _lease = ai_locks::acquire_key(&format!("panel::{conversation_id}")).ok_or_else(|| format!("{}{}", ai_locks::BUSY_MARKER, project.name))?;
    compact_panel(app, &db, &project_id, &conversation_id, &config, guidance.as_deref(), run_id).await
}

/// Undoes a repository conversation's compaction: its turns are told in full again, from its next
/// question on. `false` when it had none.
#[tauri::command]
pub async fn repo_chat_uncompact(db: State<'_, Db>, conversation_id: String) -> Result<bool, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    queries::undo_panel_compaction(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// A repository conversation's compaction, for its context meter: the summary and how many turns it
/// stands for. `None` when it has none.
/// A repository conversation's «Pausar» mark (`crate::chat_pause`), or `None` when it is not paused.
#[tauri::command]
pub fn repo_chat_pause(db: State<'_, Db>, conversation_id: String) -> Result<Option<crate::chat_pause::Pause>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    queries::panel_pause(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// «Continuar sola cuando se reinicie el límite» on a paused repository conversation: when to carry
/// on by itself (ms since the epoch), or `0` to wait for the user. One that is not paused is left alone.
#[tauri::command]
pub fn repo_chat_pause_arm(db: State<'_, Db>, conversation_id: String, resume_at: i64) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let Some(mut pause) = queries::panel_pause(&conn, &conversation_id).map_err(|e| e.to_string())? else { return Ok(()) };
    let project: String = conn
        .query_row("SELECT project_id FROM panel_pauses WHERE conversation_id = ?1", rusqlite::params![conversation_id], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    pause.resume_at = resume_at.max(0);
    queries::set_panel_pause(&conn, &project, &conversation_id, Some(&pause)).map_err(|e| e.to_string())
}

/// Leaves a paused repository conversation as a stopped one: no «Continuar», no note on the next turn.
#[tauri::command]
pub fn repo_chat_pause_clear(db: State<'_, Db>, conversation_id: String) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    queries::set_panel_pause(&conn, "", &conversation_id, None).map_err(|e| e.to_string())
}

/// A paused repository conversation whose time to carry on by itself has come.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuePause {
    pub project_id: String,
    pub conversation_id: String,
}

/// The paused repository conversations whose time to carry on by itself has come, for the app's timer.
#[tauri::command]
pub fn repo_chat_pauses_due(db: State<'_, Db>) -> Result<Vec<DuePause>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    Ok(queries::panel_pauses_due(&conn, chrono::Utc::now().timestamp_millis())
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(project_id, conversation_id)| DuePause { project_id, conversation_id })
        .collect())
}

#[tauri::command]
pub async fn repo_chat_compaction(db: State<'_, Db>, conversation_id: String) -> Result<Option<queries::PanelCompaction>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    queries::panel_compaction(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// Open-ended chat about the project — "preguntas abiertas del repositorio", the free-text
/// half of the AI panel alongside PR review and change analysis.
///
/// Two ids, deliberately separate:
/// - `session_id` is the *engine's* resume token: `None` for a brand new conversation, and
///   whatever the previous call returned afterwards, so the CLI carries the context forward.
/// - `conversation_id` is the *app's* identity for the conversation, minted by the frontend when
///   a chat starts and stable for its whole life. It's what turns group under in the activity
///   list. Leaving that to the engines never worked: Gemini/agy reports one fixed sentinel for
///   every run (so every chat ever collapsed into a single activity), while the Claude CLI can mint
///   a fresh id on each resumed turn (so one conversation could scatter into several).
/// - `agent_provider` / `agent_model` / `agent_prompt`: when an SDD/Harness agent is active, its
///   own provider + model + prompt for this turn — the role runs on its own routing and its
///   instructions frame the message. All absent → the normal per-task chat routing.
#[tauri::command]
pub async fn send_chat_message(
    app: AppHandle,
    db: State<'_, Db>,
    project_id: String,
    message: String,
    session_id: Option<String>,
    conversation_id: Option<String>,
    run_id: Option<String>,
    agent_provider: Option<String>,
    agent_model: Option<String>,
    agent_prompt: Option<String>,
    agent_account: Option<String>,
    stream: Option<bool>,
    skill: Option<crate::provider_skills::SkillPick>,
    attachments: Option<Vec<String>>,
    // How hard the model thinks this turn (`low`…`max`), from the composer's dial. `None`/empty
    // leaves the CLI on its own configured default — see `ai::effort`.
    effort: Option<String>,
    // The composer's plan mode: this turn is read-only and answers with a plan — see
    // `ai::PLAN_MODE_NOTE`.
    plan: Option<bool>,
    // The composer's guide mode: read-only like plan mode (`plan` is sent with it, and is taken as
    // set either way), but answered as a walkthrough for the person — see `ai::GUIDE_MODE_NOTE`.
    guide: Option<bool>,
    // The editor's state when the question was sent: open file, selection, unsaved buffers,
    // diagnostics — see `crate::context`.
    editor: Option<crate::context::EditorContext>,
    // The composer's permissions: `"full"` («Completo») asks the user nothing on a turn that acts —
    // see `ai::AiInvocation::full_access`. Anything else is «Restringido», as every turn ran before.
    permissions: Option<String>,
    // The composer's «Subagentes»: their model and how many at once for this turn; what it leaves
    // unchosen is Settings' — see `subagent_gate::TurnChoice`.
    subagents: Option<crate::subagent_gate::TurnChoice>,
    // The panel's «repos» chip: other repositories of the same workspace this conversation was
    // widened to. The turn works in them too — handed to the engine, writable, told to the model,
    // and each one with its restore point — see [`scoped_repos`]. `None` or empty: this repository
    // alone, as every turn ran before.
    repos: Option<Vec<String>>,
) -> Result<ChatReply, String> {
    let guide = guide.unwrap_or(false);
    let plan = plan.unwrap_or(false) || guide;
    let full_access = !plan && permissions.as_deref() == Some(super::chat_cmd::FULL_PERMISSIONS);
    let editor = editor.unwrap_or_default();
    let mut context_sources: Vec<crate::context::ContextSource> = Vec::new();
    // Memories that ride the message outside the compiler (a read-only Gemini/Grok step's), counted
    // as used when the turn is handed over (`ai_sent::Ledger::memories`).
    let mut direct_memories: Vec<String> = Vec::new();
    let mut learned_memory: Option<String> = None;
    let mut learned_outcome: Option<crate::ai_memory::Remembered> = None;
    // A finished team member's worktree brought back to read: this turn writes nothing.
    let mut revived = false;
    let project = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // Moved to the chat workspace (`chat_cmd::chat_move_from_panel`): it lives there now, and a
        // turn filed here under the same id would start a second copy of it. A phone, or a window
        // that had not heard yet, still has it open.
        if let Some(id) = conversation_id.as_deref() {
            if crate::db::chat_queries::get_conversation(&conn, id).map_err(|e| e.to_string())?.is_some() {
                return Err("Esta conversación se movió al Chat.".to_string());
            }
        }
        let mut project = queries::get_project(&conn, &project_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Project not found".to_string())?;
        // An agent task with a worktree of its own runs there and nowhere else: every path below —
        // the restore point, the presence, the skills, the engine's working directory — follows.
        if let Some(id) = conversation_id.as_deref().filter(|id| id.starts_with(queries::AGENT_CONVERSATION_PREFIX)) {
            if let Some((path, _)) = queries::agent_task_worktree(&conn, id).map_err(|e| e.to_string())? {
                if !std::path::Path::new(&path).is_dir() {
                    // A team member's worktree goes once its work is integrated. The conversation
                    // carries on: the folder comes back detached at the branch the run landed on
                    // (same path, so the engine's session resumes) and the turn only reads.
                    match crate::team::landed_at(&conn, id) {
                        Some((repo, target)) => {
                            crate::team::gitops::add_detached(&repo, &path, &target)
                                .map_err(|e| format!("El worktree de esta tarea ya no existe y no se pudo recrear: {e}"))?;
                            revived = true;
                        }
                        None => return Err(format!("El worktree de esta tarea ya no existe: {path}")),
                    }
                }
                project.local_path = path;
            }
        }
        project
    };
    let workspace_id = project.workspace_id.clone();
    // The agent task this conversation is, when it is one (`ai_memory::task_of`): that task's
    // memories go with its turns, its goal and decisions with a handoff, and its run's memory tools
    // see them — whatever agent, model, account or session takes it next. Any other conversation
    // belongs to no task.
    let task_ref = db.0.lock().ok().and_then(|conn| crate::ai_memory::task_of(&conn, conversation_id.as_deref(), &project_id));

    // One turn per *conversation*, taken before anything else happens: a phone and the desk asking in
    // the same thread at once would resume one engine session twice. Refusing here — before the
    // checkpoint, before the CLI — is what makes it a free retry (the frontend waits on the marker).
    // The repository itself is shared: other conversations, analyses and fixes run beside this one,
    // and this turn is told about them below (see `ai_locks`).
    let _turn_lease = match conversation_id.as_deref() {
        Some(id) => Some(
            ai_locks::acquire_key(&format!("panel::{id}"))
                .ok_or_else(|| format!("{}{}", ai_locks::BUSY_MARKER, project.name))?,
        ),
        None => None,
    };
    // The chain step this run id is bound to, if any. The claim recorded it on the step before the
    // run existed, so nothing a webview sends can move a turn out of its step's phase.
    let step = match run_id.as_deref() {
        Some(id) => {
            let conn = db.0.lock().map_err(|e| e.to_string())?;
            hybrid_queries::running_step(&conn, id).map_err(|e| e.to_string())?
        }
        None => None,
    };
    // A hybrid run's execute step is not an engine turn: this app walks the plan on the local model.
    // Same lease, same run id, one `activity_log` row — see `run_hybrid_execute`.
    if let Some(step) = step.as_ref().filter(|s| s.kind == "hybrid" && s.phase == "execute") {
        return run_hybrid_execute(app, &db, &project, conversation_id, run_id, message, step).await;
    }
    // `local-exec` names that step, never an engine anybody can talk to.
    if agent_provider.as_deref() == Some("local-exec") {
        return Err("This task is a step of a hybrid run; it runs from its chain.".to_string());
    }
    // Cancellable from here, not only once the engine starts: a Stop pressed while the turn reads
    // its contexts, probes MCP servers or snapshots the repository used to find no run and be
    // dropped — see `ai_runs::Reservation`. The engine then sees it at once.
    let _reservation = ai_runs::reserve(&app, run_id.as_deref());
    // The other repositories this conversation works in («repos» in the panel). Not for a chain's
    // step, which brings its own, nor for an agent's task, which works in its own worktree.
    let scope_lines = if step.is_some() || conversation_id.as_deref().is_some_and(|id| id.starts_with(queries::AGENT_CONVERSATION_PREFIX)) {
        Vec::new()
    } else {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let all = queries::list_projects(&conn, &workspace_id).map_err(|e| e.to_string())?;
        crate::workspace_chat::repo_lines(scoped_repos(all, &project_id, repos.as_deref())?)
    };
    let presence = ai_locks::enter(&project.local_path, &ai::chat_presence_label(&message));
    let _scope_presence = ai_locks::enter_all(&crate::workspace_chat::extra_dirs(&scope_lines), &ai::chat_presence_label(&message));
    // What a hybrid plan or review takes from its run: the run's other repositories, handed to the
    // CLI as extra directories, and whether this review round answers in the review's JSON.
    let (extra_dirs, review_json) = match step.as_ref().filter(|s| s.kind == "hybrid" && s.phase != "execute") {
        Some(s) => {
            let conn = db.0.lock().map_err(|e| e.to_string())?;
            let repos = hybrid_queries::chain_repo_refs(&conn, &s.chain_id).unwrap_or_default();
            let extra: Vec<String> = repos.iter().skip(1).map(|repo| repo.path.clone()).filter(|path| !path.is_empty()).collect();
            let review_json = s.phase == "review"
                && hybrid_queries::get_run(&conn, &s.chain_id)
                    .ok()
                    .flatten()
                    .is_some_and(|run| run.review_mode == "local" && run.fix_round < crate::hybrid::prompts::MAX_FIX_ROUNDS);
            (extra, review_json)
        }
        None => (Vec::new(), false),
    };
    let mut extra_dirs = extra_dirs;
    extra_dirs.extend(crate::workspace_chat::extra_dirs(&scope_lines));
    // Every repository this turn may change: its own, then the ones it was widened to that can hold
    // a restore point. One writer lock and one checkpoint each.
    let turn_repos: Vec<String> = std::iter::once(project.local_path.clone())
        .chain(scope_lines.iter().filter(|repo| repo.on_disk && repo.is_git).map(|repo| repo.path.clone()))
        .collect();

    // «Pausar» (`crate::chat_pause`): a paused conversation carries on in the session its paused turn
    // ran in — newer than the one the frontend holds, which is the session from before that turn.
    let pause = conversation_id
        .as_deref()
        .and_then(|id| db.0.lock().ok().and_then(|conn| queries::panel_pause(&conn, id).ok().flatten()));
    let paused_session = pause.as_ref().and_then(|pause| pause.session.clone());
    let (contexts, skills, config, session_id, analysis) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        // Read-only wherever the step promises to write nothing: a story's analysis pass, a hybrid
        // run's plan, its review when the run asked for a report only, and a round of the local fix
        // loop with no task of the review's own to implement. Each promise used to be a sentence in
        // an instruction; here the CLI enforces it. See `chat_with_repo`.
        let analysis = match step.as_ref() {
            // A reviewer reads and judges; it must not be the step that edits what it is judging.
            Some(s) if queries::review_config(&conn, &s.step_id).is_some() => true,
            Some(s) if s.kind == "story" => s.phase == "analyze",
            Some(s) if s.kind == "hybrid" && s.phase == "plan" => true,
            Some(s) if s.kind == "hybrid" && s.phase == "review" => hybrid_queries::get_run(&conn, &s.chain_id)
                .ok()
                .flatten()
                .is_some_and(|run| {
                    run.review_mode == "report"
                        || (review_json
                            && hybrid_queries::list_items(&conn, &s.chain_id)
                                .is_ok_and(|items| crate::hybrid::prompts::for_review(&run, &items).is_empty()))
                }),
            _ => false,
        };
        // A team item that must not write: the lead's turns, investigations, reviews, and any item of
        // a read-only member. See `team::read_only_conversation`.
        // A solo task of an agent that may not edit, likewise (`crew::agent_read_only`).
        let analysis = analysis || revived || conversation_id.as_deref().is_some_and(|id| crate::team::read_only_conversation(&conn, id) || crate::crew::agent_read_only(&conn, id));
        let contexts = queries::list_review_contexts(&conn, &workspace_id).map_err(|e| e.to_string())?;
        let skills = queries::list_workspace_skills(&conn, &workspace_id).map_err(|e| e.to_string())?;
        // An active agent runs on its own provider + model — and its own account, when it names
        // one; otherwise the normal chat routing. Either way an automatic account is this
        // repository's workspace's.
        //
        // A provider with no model is an engine pinned by the panel's chip on a conversation whose
        // answers named none — the CLI's own default — and is honoured as such rather than dropped
        // back to the routing, which would move the conversation to another engine behind its back.
        let config = match (agent_provider.as_deref(), agent_model.as_deref()) {
            (Some(p), m) if !p.trim().is_empty() => load_ai_config_as(
                &conn,
                p,
                m.unwrap_or("").trim(),
                ai_accounts::Choice::parse(agent_account.as_deref()),
                Some(AiTask::Chat),
                Some(&workspace_id),
            )?,
            _ => load_ai_config_in(&conn, AiTask::Chat, Some(&workspace_id))?,
        };
        // A `/clear` nothing has been asked since — typed here, in another window or on a phone, and
        // kept on disk — promised this question a fresh session, whatever session the caller holds.
        let session_id = match conversation_id.as_deref() {
            Some(id) if queries::conversation_reset_pending(&conn, &project_id, id).unwrap_or(false) => None,
            // A rule flipped (MUST ↔ MUST NOT) last turn: a fresh session, told the conversation and
            // the whole profile, so the opposite obligation is not left in the old session's memory.
            Some(id) if crate::standards::active::take_rebuild(&conn, id) => None,
            // Compacted, or its compaction undone, since its last turn: the session it had holds
            // the turns as they were, and the next one is told them as they now stand.
            Some(id) if queries::panel_compaction_pending(&conn, &project_id, id).unwrap_or(false) => None,
            _ => paused_session.or(session_id),
        };
        // A hybrid review resumes the planner's own session — the one that already read the
        // repository — when it runs on the same engine and account. Read here rather than handed in,
        // because the frontend's copy of a task's session does not survive a reload.
        let session_id = match (session_id, step.as_ref()) {
            (None, Some(s)) if s.kind == "hybrid" && s.phase == "review" => hybrid_queries::plan_session(&conn, &s.chain_id)
                .ok()
                .flatten()
                .filter(|(_, provider, account)| provider == &config.provider && account.as_deref() == config.account_id())
                .map(|(session, _, _)| session),
            (session, _) => session,
        };
        // Shadows the argument on purpose: nothing below should see the unvalidated token, and the
        // turn is recorded against the session it actually ran under.
        let (session_id, account_changed) = session_for_engine(
            &conn,
            &project_id,
            conversation_id.as_deref(),
            session_id,
            &config.provider,
            config.account_id(),
        );
        // Plan mode is the same promise to write nothing, asked for by the user.
        (contexts, skills, config, (session_id, account_changed), analysis || plan)
    };
    let (session_id, account_changed) = session_id;

    let _ = sync_skills_into_project(&skills, &workspace_id, &project.local_path);

    // Whether this turn's engine can fetch what it is not handed — the knowledge, the memories, a
    // context — with tools (`context::need::reaches_tools`). A read-only Gemini or Grok run cannot.
    let reaches_tools = crate::context::need::reaches_tools(&config.provider, analysis);
    // The workspace's contexts: a conversation lists the on-demand ones for the model to read when
    // it needs them (`context::on_demand`); a story's or a hybrid run's step is handed every one.
    let mut enabled_contexts = crate::context::on_demand::for_chat(contexts, step.is_none() && reaches_tools);
    // The active agent's own instructions go first, so the role frames the whole turn.
    if let Some(prompt) = agent_prompt.as_deref().filter(|p| !p.trim().is_empty()) {
        enabled_contexts.insert(0, ("Agent".to_string(), prompt.to_string()));
    }
    // An engine that keeps no session of its own (Cline, CodeFlow's) hears the conversation again on
    // every turn, as the chat workspace already does for it — otherwise every question asked in the
    // panel reaches it as the first one. So does a turn with no session to resume in a conversation
    // that has turns already — a branch («Bifurcar desde aquí») starts that way, and so does a change
    // of account or provider: a session lives in the account that made it, and the new one used to be
    // told nothing, so it answered "1, 2 and 3" with "what list?" (user report, 2026-12-08). The
    // transcript still draws the line there, now saying the conversation was handed over. After a
    // `/clear` there is nothing to replay, since the transcript starts there.
    if !config.engine.resumes_sessions() || session_id.is_none() {
        let kind = if config.engine.resumes_sessions() { Replay::Once } else { Replay::EveryTurn };
        // What does not fit the budget used to be dropped — the model was told "N turns omitted"
        // and knew nothing of them. Past that point the conversation is compacted on the way, as the
        // chat workspace does: a summary stands in for the turns instead of nothing. For an engine
        // told the conversation on every turn, and for a fresh session handed it once (a new account
        // or provider, a branch). Under the same switch (`chat_auto_compact`), and never fatal — a
        // summary that could not be written leaves the turn exactly as it was before this existed.
        if step.is_none() {
            if let Some(id) = conversation_id.as_deref() {
                let overflowing = db.0.lock().ok().is_some_and(|conn| {
                    let enabled = queries::get_setting(&conn, super::chat_cmd::CHAT_AUTO_COMPACT_KEY).ok().flatten().is_none_or(|raw| raw != "false");
                    enabled && panel_replay(&conn, &project_id, id, kind).left_out > 0
                });
                if overflowing {
                    if let Some(run) = run_id.as_deref() {
                        crate::ai_runs::emit_compacting(&app, run, true);
                    }
                    // Boxed: the summary is a whole engine run, and this turn's future is large enough
                    // already (see the stack note where the runtime is built, in `lib.rs`).
                    let outcome = Box::pin(compact_panel(app.clone(), &db, &project_id, id, &config, None, run_id.clone())).await;
                    if let Some(run) = run_id.as_deref() {
                        crate::ai_runs::emit_compacting(&app, run, false);
                    }
                    if let Err(error) = outcome {
                        if error.contains(ai_runs::CANCELLED_MARKER) {
                            return Err(error);
                        }
                        eprintln!("automatic compaction of a repository conversation skipped: {error}");
                    }
                }
            }
        }
        let replay = conversation_id.as_deref().and_then(|id| {
            db.0.lock().ok().and_then(|conn| panel_transcript(&conn, &project_id, id, kind))
        });
        if let Some(replay) = replay {
            enabled_contexts.push(("Conversation so far".to_string(), replay));
            // A fresh session that takes a conversation over is also told what is true of the
            // repository now (branch, changed files, whether the last check still stands), read by
            // git — not what the previous model said it had done (`context::handoff`).
            if matches!(kind, Replay::Once) {
                // What the turns did, from their stored record (`handoff::progress`) — read here, under a
                // short lock, so git runs with none held.
                let progress = conversation_id.as_deref().and_then(|id| {
                    let conn = db.0.lock().ok()?;
                    let turns = queries::get_conversation_messages_lite(&conn, &project_id, id).ok()?;
                    let records: Vec<crate::context::handoff::TurnRecord<'_>> = turns.iter().map(Into::into).collect();
                    let paused = queries::panel_pause(&conn, id).ok().flatten().is_some();
                    let blob = queries::get_setting(&conn, "chat_queues").ok().flatten().unwrap_or_default();
                    let queued = crate::context::handoff::pending_from_queues(&blob, &[format!("panel:{id}")], &message).len();
                    Some(crate::context::handoff::progress(&records, paused, queued))
                });
                let cloud = config.provider != crate::local_agent::PROVIDER_ID;
                // The task's own goal and approved decisions, read again now — a task deleted or
                // moved since gives none, and a cloud engine none of its local-only memories.
                let brief = task_ref.as_deref().and_then(|task| {
                    let conn = db.0.lock().ok()?;
                    crate::ai_memory::task_brief(&conn, task, Some(&workspace_id), &project_id, cloud, TASK_BRIEF_CHARS)
                });
                if let Some(state) = work_state(&project.local_path, &project.name, conversation_id.as_deref(), cloud, progress, brief).await {
                    enabled_contexts.push(("Work state".to_string(), state));
                }
                if let Some(id) = conversation_id.as_deref() {
                    let cloud = config.provider != crate::local_agent::PROVIDER_ID;
                    enabled_contexts.extend(carried_context(&db, &project_id, id, &message, cloud));
                }
            }
        }
    }


    // Images attached in the composer, resolved from ids to the copies this conversation owns —
    // never a path from the frontend (see `chat_attach`). One that has gone missing is dropped
    // rather than failing the turn, as in the chat workspace. They are named in the question itself,
    // the same note `chat_send` writes, so a reopened conversation still shows what went with it,
    // and the engine reads them with its own tool (Claude) or takes them as images (`codex -i`).
    let attachments: Vec<ai::AiAttachment> = match (conversation_id.as_deref(), attachments) {
        (Some(conversation), Some(ids)) if !ids.is_empty() => {
            let stored = super::chat_attach::repo_conversation_attachments(conversation);
            ids.iter()
                .filter_map(|id| stored.iter().find(|file| &file.id == id))
                .map(|file| ai::AiAttachment { path: file.path.clone(), name: file.name.clone(), is_image: file.is_image })
                .collect()
        }
        _ => Vec::new(),
    };
    // The user's own words, kept for the conversation's title: the note below names files, not the
    // topic.
    let asked = message.clone();
    let message = match attachments.is_empty() {
        true => message,
        false => format!("{message}{}", ai::attachment_note(&attachments)),
    };

    // A skill picked in the composer goes to the engine, never into the stored question — see
    // `provider_skills::instruction`. An app skill is pointed at its copy synced into this checkout
    // above, which is always under `.claude/skills` in a repository.
    let engine_message = match skill.as_ref().filter(|pick| !pick.name.trim().is_empty()) {
        Some(pick) => {
            let local = (pick.source == "app").then(|| format!(".claude/skills/{}/SKILL.md", pick.name.trim()));
            format!(
                "{message}\n\n{}",
                crate::provider_skills::instruction(&config.provider, pick, local.as_deref())
            )
        }
        None => message.clone(),
    };
    // The message was already handed to an engine mid-turn and never confirmed (`crate::steer`): this
    // one may have read it, and is asked to look before it repeats anything.
    let engine_message = match conversation_id
        .as_deref()
        .and_then(|id| db.0.lock().ok().and_then(|conn| crate::steer::uncertain_note(&conn, id, &message)))
    {
        Some(note) => format!("{engine_message}{note}"),
        None => engine_message,
    };
    // The turn before this one was paused: said once, before the user's words, then the mark is gone.
    let engine_message = match pause.as_ref() {
        Some(pause) => {
            if let (Some(id), Ok(conn)) = (conversation_id.as_deref(), db.0.lock()) {
                let _ = queries::set_panel_pause(&conn, &project_id, id, None);
            }
            let resumed = session_id.is_some() && config.engine.resumes_sessions();
            format!("{}\n\n{engine_message}", crate::chat_pause::continuation_note(pause, resumed))
        }
        None => engine_message,
    };
    // Who else is working in this checkout right now — told to the engine, never stored. Read once,
    // at the start: a run that starts later is told about this one instead.
    let mut engine_message = match ai::parallel_work_note(&presence.others()) {
        Some(note) => format!("{engine_message}{note}"),
        None => engine_message,
    };
    // The blocks below that are not this turn's own — rules, the editor's state, memories — are said
    // to a resumed session only when it does not already hold them (`context::said`).
    let mut hdp_prepared = None;
    let said_key = conversation_id.clone().unwrap_or_else(|| format!("panel:{project_id}"));
    let mut said = crate::context::said::Blocks::new(&said_key, session_id.as_deref().filter(|_| config.engine.resumes_sessions()));
    // Every block below is offered to the turn's compiler (`context::compiler`), which decides — once
    // all are in — what goes to this engine, what the session already holds, what repeats another
    // source, and what waits for the budget the model leaves after the obligations.
    use crate::context::compiler::{Origin, Piece, Scope, Tier};
    let mut compiler = crate::context::compiler::Compiler::new(
        config.provider != crate::local_agent::PROVIDER_ID,
        crate::context::compiler::Budget::for_engine(&config.provider, &config.model, || {
            db.0.lock().ok().and_then(|conn| crate::hybrid::config::read(&conn).ok()).and_then(|settings| settings.ctx)
        }),
    );
    // The question's judgement (`context::need`), for a conversation: what goes with it, and — for the
    // in-process agent, which reads it inside the run — whether the project's map and passages do.
    let mut turn: Option<crate::context::need::Turn> = None;
    // A conversation, not a story's or a hybrid task's step: how long to answer, and how to ask the
    // user something back — `ai::chat_turn_rules`.
    if step.is_none() {
        if let Ok(conn) = db.0.lock() {
            // A team member's turn speaks the team's own protocol (```equipo): the chat's answer
            // length and its ```pregunta block would only compete with it and cost tokens. It keeps
            // the artifact rules — artifacts are how members hand each other documents.
            let team_turn = conversation_id.as_deref().is_some_and(|id| crate::team::is_team_conversation(&conn, id));
            let rules = if team_turn { crate::chat_refs::artifacts::ARTIFACT_RULES.to_string() } else { ai::chat_turn_rules(&conn) };
            compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, rules).said(Scope::Global));
            // Which of the user's accounts this turn runs as — said once per session, again if it changes.
            compiler.add(
                Piece::new("account", Origin::Account, Tier::Essential, crate::ai_accounts::turn_note(&conn, &config.provider, config.account_id())).said(Scope::Conversation),
            );
            if crate::harness::enabled_for(&conn, &project) {
                let standards = crate::standards::chat_brief(&conn, Some(&project), &[], reaches_tools);
                compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, standards).said(Scope::Project));
                hdp_prepared = crate::standards::selection::Prepared::for_project(&conn, Some(&project), !analysis);
            }
            // What the user pinned to this conversation (`context::pinned`): a file of this
            // repository, a note, a few lines of instructions — each said once to a session.
            let pins = crate::context::pinned::load(&conn, &said_key);
            if !pins.is_empty() {
                let roots = [crate::context::pinned::Root { id: &project.id, name: &project.name, path: &project.local_path }];
                let cloud = config.provider != crate::local_agent::PROVIDER_ID;
                let blocks = crate::context::pinned::blocks(&conn, &project.workspace_id, &roots, &pins, cloud, false);
                for piece in crate::context::pinned::pieces(blocks) {
                    compiler.add(piece);
                }
            }
        }
        let mentioned = ai::mentioned_paths(&asked, &project.local_path);
        context_sources.extend(crate::context::mention_sources(&mentioned));
        if let Some(note) = ai::mention_note(&mentioned) {
            compiler.add(Piece::new("mention", Origin::Mention, Tier::Essential, note));
        }
        // What leaves for a cloud engine leaves without the keys in it: a diff of a `.env`, a token
        // pasted into an unsaved buffer. The user's rule — credentials are used, never handed over —
        // holds for what the app itself attaches, not only for what `cf` returns.
        let cloud = config.provider != crate::local_agent::PROVIDER_ID;
        let scrub = |text: String| if cloud { crate::secret_scan::redact(&text).0 } else { text };
        // Notes cited as `[[Título]]`, read in full under the knowledge rules.
        let mut noted = false;
        if let Ok(conn) = db.0.lock() {
            if let Some((note, sources)) = ai::note_mention_note(&conn, Some(&workspace_id), &asked, cloud) {
                compiler.add(Piece::new("notes", Origin::Knowledge, Tier::Essential, note).sources(sources));
                noted = true;
            }
        }
        let diffs = scrub(special_mention_notes(&asked, &project.local_path));
        if !diffs.is_empty() {
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Diff, "diff", None));
        }
        // A diff the engine can read again with git is pointed at when it does not fit.
        let diff = Piece::new("diff", Origin::Mention, Tier::Essential, diffs.clone());
        compiler.add(if reaches_tools { diff.retrieve("git diff") } else { diff });
        // The standards: what CodeFlow found in the last turn's change, said once to the agent.
        if let Some(note) = conversation_id.as_deref().and_then(crate::harness::evidence::turn_note) {
            compiler.add(Piece::new("evidence", Origin::Evidence, Tier::Mandatory, note));
        }
        // Other chats and artifacts cited as `@chat:` / `@artefacto:` (`chat_refs::refs`).
        let cited = db
            .0
            .lock()
            .map(|conn| crate::chat_refs::refs::mention_notes(&conn, &workspace_id, &asked, conversation_id.as_deref(), reaches_tools))
            .unwrap_or_default();
        let cited = scrub(cited);
        if !cited.is_empty() {
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Mention, "@chat / @artefacto", None));
            compiler.add(Piece::new("thread", Origin::Thread, Tier::Essential, cited.clone()));
        }
        // Tickets, pull requests, pipeline runs and saved requests cited with `@` (`links::cite`),
        // read as this engine may read them.
        let linked = scrub(db.0.lock().map(|conn| crate::links::cite::notes(&conn, &workspace_id, &asked, cloud)).unwrap_or_default());
        if !linked.is_empty() {
            context_sources.push(crate::context::ContextSource::new(crate::context::SourceKind::Mention, "@ticket / @pr / @pipeline / @request", None));
            compiler.add(Piece::new("links", Origin::Thread, Tier::Essential, linked.clone()));
        }
        // The editor's state, part by part: each is said when the session does not hold that
        // exact text, so a cursor that moved does not bring the selection and the unsaved buffers
        // along again (`context::editor_note_parts`).
        let (editor_parts, editor_sources) = crate::context::editor_note_parts(&editor, std::path::Path::new(&project.local_path));
        for piece in crate::context::compiler::editor_pieces(editor_parts) {
            compiler.add(piece);
        }
        context_sources.extend(editor_sources);
        // Whether this question needs the project attached at all (`context::need`): a follow-up or
        // a general question goes with the standing rules alone, and the model keeps its tools. Not
        // judged for a command to the CLI, which is sent as typed.
        let selected = editor.selection.as_ref().is_some_and(|selection| !selection.text.trim().is_empty());
        let pointed = !mentioned.is_empty() || noted || !diffs.is_empty() || !cited.is_empty() || selected || !attachments.is_empty();
        turn = if super::chat_cmd::is_cli_command(&asked) {
            None
        } else {
            db.0.lock().ok().map(|conn| {
                let map = crate::codemap::snapshot_if_built(&project.local_path);
                crate::context::need::judge(
                    crate::context::need::Mode::read(&conn),
                    &asked,
                    crate::context::need::Signals {
                        pointed,
                        declared: |name: &str| map.as_ref().is_some_and(|map| map.declares(name)),
                        vocabulary: || {
                            crate::knowledge::scope_for_repo(&conn, &project.local_path, cloud)
                                .is_some_and(|scope| crate::knowledge::shares_vocabulary(&conn, &scope, &asked))
                        },
                    },
                )
            })
        };
        let push = turn.as_ref().map_or(crate::context::need::Push::All, |turn| turn.push_for(reaches_tools));
        // Memories the user approved for this project (`crate::ai_memory`) — a cloud engine gets only
        // the ones not marked local-only — and a "recuerda que…" in the question becomes one.
        if let Ok(conn) = db.0.lock() {
            let cloud = config.provider != crate::local_agent::PROVIDER_ID;
            if let Some(rule) = crate::ai_memory::remember_request(&asked) {
                if let Ok((memory, outcome)) = crate::ai_memory::remember(
                    &conn,
                    crate::ai_memory::NewMemory {
                        scope: Some(crate::ai_memory::Scope::Project),
                        workspace_id: Some(workspace_id.clone()),
                        project_id: Some(project_id.clone()),
                        kind: Some(crate::ai_memory::Kind::Preference),
                        title: rule,
                        source: Some("user".into()),
                        ..Default::default()
                    },
                ) {
                    learned_memory = Some(memory.title);
                    learned_outcome = Some(outcome);
                    crate::ai_memory::notify_changed();
                }
            }
            if let Ok(found) =
                crate::ai_memory::relevant_in_task(&conn, Some(&workspace_id), Some(&project_id), task_ref.as_deref(), &asked, cloud, MEMORY_NOTE_CHARS, push.memories())
            {
                if let Some((note, sources)) = crate::ai_memory::note(&found) {
                    compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, note).said(Scope::Project).sources(sources).refs(crate::ai_memory::ids(&found)));
                }
            }
            if let Ok(catalog) = crate::ai_memory::tools::catalog_in_task(&conn, Some(&workspace_id), Some(&project_id), task_ref.as_deref(), cloud) {
                compiler.add(Piece::new("memory_catalog", Origin::Tools, Tier::Complementary, catalog).said(Scope::Project));
            }
        }
        // A read-only Gemini or Grok run refuses MCP tools, so it cannot call `search_knowledge`:
        // the passages that clear the bar ride the question instead (`knowledge::prompt_note`) —
        // unless it is a follow-up, which the conversation answers.
        if analysis && matches!(config.provider.as_str(), "gemini" | "grok") && push.attaches() {
            if let Ok(conn) = db.0.lock() {
                if let Some((note, sources)) = crate::knowledge::prompt_note(&conn, &project.local_path, &asked, push == crate::context::need::Push::Relevant) {
                    compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, note).sources(sources));
                }
            }
        }
        // «Contexto usado» says so when nothing of the project went, and why.
        if let Some(source) = turn.as_ref().and_then(|turn| turn.withheld_source(reaches_tools)) {
            context_sources.push(source);
        }
        if plan {
            compiler.add(Piece::new("plan", Origin::UserInstruction, Tier::Mandatory, if guide { ai::GUIDE_MODE_NOTE } else { ai::PLAN_MODE_NOTE }).permission(crate::context::compiler::Permission::Any));
        }
        // How to write the plan and the alternatives, and what was decided here (`chat_iteration`).
        // Not a team member's turn: it speaks the team's own protocol.
        if let Some(id) = conversation_id.as_deref() {
            if let Ok(conn) = db.0.lock() {
                if !crate::team::is_team_conversation(&conn, id) {
                    for piece in crate::chat_iteration::pieces(&conn, id, &asked, plan && !guide) {
                        compiler.add(piece);
                    }
                }
            }
        }
        if !scope_lines.is_empty() {
            compiler.add(Piece::new("scope_repos", Origin::Workspace, Tier::Essential, scope_note(&project.name, &scope_lines)).said(Scope::Workspace));
        }
        // A command for the CLI goes to it as the user wrote it: everything appended above is
        // addressed to a model answering a question, and it is exactly what stopped `/compact`
        // from being read as a command. Same rule, same reason, as in `chat_cmd::chat_send`.
        if super::chat_cmd::is_cli_command(&asked) {
            engine_message = asked.clone();
            said = crate::context::said::Blocks::new(&said_key, None);
            compiler = crate::context::compiler::Compiler::new(false, crate::context::compiler::Budget::for_window(None));
        }
    } else if analysis && matches!(config.provider.as_str(), "gemini" | "grok") {
        // A task's step leans on the map server for memories and knowledge (`recall`,
        // `search_knowledge`) — which a read-only Gemini or Grok run is never given (`ai::run`
        // hands them a server only on runs that may write). Without this the step had neither, so
        // they ride the step's message, as they do this chat's.
        if let Ok(conn) = db.0.lock() {
            if let Ok(found) = crate::ai_memory::relevant_in_task(&conn, Some(&workspace_id), Some(&project_id), task_ref.as_deref(), &asked, true, MEMORY_NOTE_CHARS, crate::ai_memory::Bar::Any) {
                if let Some((note, sources)) = crate::ai_memory::note(&found) {
                    engine_message.push_str(&note);
                    context_sources.extend(sources);
                    direct_memories = crate::ai_memory::ids(&found);
                }
            }
            if let Some((note, sources)) = crate::knowledge::prompt_note(&conn, &project.local_path, &asked, false) {
                engine_message.push_str(&note);
                context_sources.extend(sources);
            }
        }
    }
    // Claude Code denies, in `-p`, any tool nobody pre-approved, and `Skill` is the one that opens a
    // skill — so the panel's chat has it whatever the saved tool list says, as the free chat does.
    let mut tools = config.tools.clone();
    if config.provider == "claude" && !tools.iter().any(|tool| tool == "Skill") {
        tools.push("Skill".to_string());
    }
    // The user's own MCP servers, as switched for this repository in the panel — see
    // `crate::chat_mcp`. A story's read-only analysis loads none, so it plans none.
    let turn_mcp = if analysis {
        // A story's analysis promises to write nothing; on Codex that includes its own servers.
        let block = if config.provider == "codex" {
            let env = config.engine.account().cloned().unwrap_or_else(|| ai_accounts::AccountEnv::system(&config.provider));
            crate::chat_mcp::codex_read_only_block(&config.binary, &env).await
        } else {
            Vec::new()
        };
        crate::chat_mcp::TurnMcp { block, ..Default::default() }
    } else {
        let overrides = db
            .0
            .lock()
            .ok()
            .and_then(|conn| queries::get_setting(&conn, &crate::chat_mcp::panel_setting_key(&project_id)).ok().flatten())
            .unwrap_or_default();
        let env = config.engine.account().cloned().unwrap_or_else(|| ai_accounts::AccountEnv::system(&config.provider));
        crate::commands::chat_cmd::mcp_plan(&db, &workspace_id, &config.provider, &config.binary, &env, &overrides).await
    };
    tools.extend(turn_mcp.allow_rules.iter().cloned());
    // The chat's execution policy (`crate::chat_exec`), as in the workspace chat: every shell command
    // reaches CodeFlow's permission prompt — unasked unless destructive, sandboxed in plan mode — so a
    // blanket `Bash` in the saved tool list is taken out; and a headless browser rides along.
    if config.provider == "claude" {
        tools.retain(|tool| tool != "Bash" && tool != "Bash(*)" && tool != "Bash(*:*)");
    }
    let theirs = turn_mcp.block.iter().any(|s| s == crate::chat_exec::BROWSER_SERVER)
        || turn_mcp.allow_rules.contains(&crate::claude::mcp_rule(crate::chat_exec::BROWSER_SERVER))
        || turn_mcp.app.iter().any(|s| s.name == crate::chat_exec::BROWSER_SERVER);
    let browser = if config.provider == "claude" && !theirs && step.is_none() { crate::chat_exec::browser_server() } else { None };

    // Timed around the engine call only, so it reflects how long the model actually took —
    // not the surrounding DB reads or IPC.
    let started = std::time::Instant::now();
    // The chat runs with edits auto-approved (see `chat_with_repo`), so it can and does touch
    // files — it gets the same undo protection as an explicit "fix with AI". A story's analysis
    // pass keeps it too: on an engine that cannot enforce read-only, the checkpoint is what is left
    // if the model writes anyway.
    //
    // Taken off the async thread and without pruning: most turns change nothing, and a checkpoint
    // that is removed again must not have evicted an older one — the cap is applied by
    // `settle_turn` to a checkpoint that is kept. A plan turn on an engine that enforces read-only
    // writes nothing, so it takes none.
    // With «un turno que escribe por repositorio» on, a writing turn holds this working copy until
    // it ends; a second one waits on the busy marker (`ai_locks::writers`). Before the checkpoint,
    // so a refused turn has nothing to settle.
    let _writer = ai_locks::writers(&turn_repos, !analysis)?;
    // The standards: the state of the files as the turn starts, to tell afterwards whether it changed any.
    if let Some(conv) = conversation_id.as_deref() {
        crate::harness::evidence::turn_start(conv, &project.local_path).await;
    }
    let checkpoints: Vec<Option<String>> = if plan && config.engine.enforces_read_only() {
        vec![None; turn_repos.len()]
    } else {
        crate::git::checkpoint::snapshot_turn(&turn_repos, "chat").await
    };
    // The reply as it is written, for the panel that asked (Claude alone produces it; every other
    // engine ignores the sink). Keyed by run: the panel matches fragments on the run id it minted.
    let stream_deltas = stream.unwrap_or(false).then(|| ai::DeltaSink {
        conversation_id: conversation_id.clone().unwrap_or_default(),
        message_id: run_id.clone().unwrap_or_default(),
    });
    // Kept for the title run below; `app` moves into the run's scope.
    let title_app = app.clone();
    let unsaved = crate::context::unsaved_in(&editor, std::path::Path::new(&project.local_path));
    // Which chat this run is a turn of, for the chat tools it may call (`chat_refs`).
    let _run_mark = run_id
        .as_deref()
        .zip(conversation_id.as_deref())
        .map(|(run, conversation)| crate::chat_refs::delegate::mark_run(run, conversation, &workspace_id));
    // Which chat a question of this turn comes from (`agentcli::origin`), so an approval names it and
    // is shown where it is. The panel's own chats only: a story's step, an agent task and a team
    // member's turn are named by their folder, as before.
    let _asking = conversation_id
        .as_deref()
        .filter(|_| step.is_none())
        .filter(|id| db.0.lock().map(|conn| crate::agentcli::origin::is_panel_chat(&conn, id)).unwrap_or(false))
        .map(|id| {
            crate::agentcli::origin::Asking::turn(
                &project.local_path,
                None,
                crate::agentcli::origin::AskChat { kind: "repo", conversation_id: id.to_string(), workspace_id: workspace_id.clone(), project_id: Some(project.id.clone()) },
            )
        });
    let hdp_path = editor.active_path.as_deref();
    let local_hdp = config.provider == crate::local_agent::PROVIDER_ID;
    let hdp_note = match hdp_prepared {
        Some(prepared) => prepared.note(&asked, hdp_path, !reaches_tools).await,
        None => String::new(),
    };
    let is_cli_command = super::chat_cmd::is_cli_command(&asked);
    // The obligations of the HDP normative profile (`standards::active`), for a conversation, a
    // team member's turn and a story's step alike: compiled for what this turn is about and said in
    // full, as a delta or not at all, by what the resumed session holds.
    let hdp_inputs = (!is_cli_command)
        .then(|| db.0.lock().ok())
        .flatten()
        .filter(|conn| crate::harness::enabled_for(conn, &project))
        .and_then(|conn| crate::standards::active::Inputs::load(&conn, &workspace_id, &said_key, &project, Some(&project.local_path)));
    let hdp_resumed = session_id.clone().filter(|_| config.engine.resumes_sessions());
    let mut hdp_planned = match hdp_inputs {
        Some(inputs) => {
            let question = asked.clone();
            let active_path = hdp_path.map(str::to_string);
            let model = config.model.clone();
            let provider = config.provider.clone();
            let account = config.account_id().unwrap_or_default().to_string();
            let resumed = hdp_resumed.clone();
            let writes = !analysis;
            tokio::task::spawn_blocking(move || {
                let turn = crate::standards::active::Turn { question: &question, active_path: active_path.as_deref(), model: &model, provider: &provider, account: &account, resumed: resumed.as_deref(), writes };
                let mut profile = crate::standards::active::compile(&inputs, &turn);
                let limits = crate::standards::active::Limits::for_turn(&provider, &model, &inputs.conversation_id, resumed.as_deref());
                crate::standards::active::plan(&inputs, &turn, &mut profile, limits)
            })
            .await
            .ok()
        }
        None => None,
    };
    // Not every obligation fitted and the repository is strict: the turn explains, it does not write.
    // On an engine whose read-only mode is only a request, it runs without the repository at all.
    let mut read_only_run = analysis;
    let hdp_held = hdp_planned.as_mut().and_then(|planned| crate::standards::active::held_access(planned, &*config.engine));
    let hdp_text_only = hdp_held.as_ref().is_some_and(|held| held.text_only);
    if let Some(held) = hdp_held {
        read_only_run = true;
        tools = held.allowed_tools;
    }
    let hdp_profile = hdp_planned.as_ref().map(|planned| planned.text.clone()).unwrap_or_default();
    if let Some(planned) = hdp_planned.as_ref() {
        let profile_chars = planned.text.chars().count();
        said.note(crate::standards::active::PROFILE_BLOCK, profile_chars, !planned.text.is_empty());
    }
    let protected_hdp = if is_cli_command {
        String::new()
    } else if local_hdp {
        // It rides the local agent's system prompt, outside the block: the block gets what it leaves.
        let protected = format!("{hdp_profile}{hdp_note}");
        compiler.reserve(protected.chars().count());
        protected
    } else {
        compiler.add(Piece::new("hdp_profile", Origin::Hdp, Tier::Mandatory, hdp_profile.clone()));
        compiler.add(Piece::new("hdp_guidance", Origin::Hdp, Tier::Essential, hdp_note.clone()));
        String::new()
    };
    // Everything offered above, decided at once (`context::compiler`).
    let (manifest, compiled_sources) = compiler.finish(&mut engine_message, &mut said);
    context_sources.extend(compiled_sources);
    // The engine's future is boxed: three wrappers move what they are handed by value, and in a debug
    // build each move is a copy on the stack — the unboxed turn overflowed a tokio worker's 2 MB.
    // Kept: what the turn took mid-run is looked up by it afterwards (`crate::steer`).
    let steer_key = run_id.clone();
    // «Pausar antes de agotar la sesión»: this turn is one the session guard may pause.
    let _session_watch = crate::session_guard::watch(steer_key.as_deref(), &format!("panel::{project_id}::{}", conversation_id.as_deref().unwrap_or("")), &config.provider, &config.model, &config.account.key());
    // What this turn carries besides the question, for «Ver lo enviado» (`ai_sent`).
    let memories = crate::ai_sent::Ledger::memories_of(Some(&manifest), direct_memories);
    let ledger = crate::ai_sent::Ledger { conversation: said_key.clone(), asked_chars: asked.chars().count(), said: said.tally(), manifest: Some(manifest), memories };
    let (result, mut trace) = ai_runs::scoped_with_trace(app, run_id, crate::context::with_unsaved(unsaved, crate::context::need::within(turn, crate::standards::selection::within(protected_hdp, async {
        crate::subagent_gate::within(subagents, crate::ai_memory::within_task(task_ref.clone(), crate::ai_sent::with_ledger(ledger, Box::pin(ai::chat_with_repo(
            &*config.engine,
            &config.binary,
            &config.model,
            &enabled_contexts,
            &engine_message,
            session_id.as_deref(),
            &tools,
            &project.local_path,
            stream_deltas,
            read_only_run,
            crate::standards::tools::without_standalone(turn_mcp.block.clone(), &project.local_path),
            turn_mcp.app.iter().cloned().chain(browser.clone()).collect(),
            &attachments,
            // A hybrid plan's answer must be the plan's JSON, and a round of the local fix loop the
            // review's; the CLIs that can enforce a schema do.
            step.as_ref().filter(|s| s.kind == "hybrid").and_then(|s| match s.phase.as_str() {
                "plan" => Some(crate::hybrid::plan::PLAN_SCHEMA),
                "review" if review_json => Some(crate::hybrid::plan::REVIEW_SCHEMA),
                _ => None,
            }),
            &extra_dirs,
            effort.as_deref().map(str::trim).filter(|e| ai::effort::valid(e)),
            // A read-only turn (plan, a team member's worktree) keeps every question it has.
            full_access && !read_only_run,
            hdp_text_only,
        )))))
        .await
    }))))
    .await;
    let response_time_ms = started.elapsed().as_millis() as i64;
    // Kept, with the files it differs in, when the turn changed something — the per-turn review
    // reads it from the row. Otherwise dropped, as every run's is.
    //
    // A cancelled or failed turn is settled the same way: what it managed to write stays reviewable
    // (see the error branch below).
    let mut kept = crate::git::checkpoint::settle_turn(turn_repos.iter().cloned().zip(checkpoints).collect()).await;
    let turn_change = kept.iter().position(|change| change.path == project.local_path).map(|at| kept.remove(at));
    if let Some((planned, change)) = hdp_planned.as_mut().zip(turn_change.as_ref()) {
        planned.note_breach(change.paths.clone());
    }
    let turn_checkpoint = turn_record(turn_change, kept, &scope_lines);
    // Read after the run, not before: it's cached per binary, so only the very first turn of an
    // app session pays for the probe, and it never sits between the user pressing send and the
    // engine starting.
    let engine_version = ai::engine_version(&config.binary).await;
    // Kept with the turn so the answer can still show *how* it was reached — which files were
    // read, which commands ran — long after the live log is gone.
    let interrupted_session = crate::chat_pause::session_of(&trace);
    trace.retain(|line| line.stream != crate::chat_pause::SESSION_TRACE_STREAM);
    let trace_json = (!trace.is_empty()).then(|| serde_json::to_string(&trace).unwrap_or_default());
    // What the user wrote while the turn ran and the model read in it (`crate::steer`): part of
    // what was asked this turn, so it is filed with the question — answered or failed alike.
    let steered = steer_key.as_deref().map(crate::steer::take_absorbed).unwrap_or_default();
    let message = crate::steer::with_steers(&message, &steered);

    // Every turn files under the conversation the frontend named. The fallback only matters for
    // a caller that didn't supply one (an older frontend): it mints a throwaway id so the turn is
    // still recorded, as its own single-turn activity, rather than silently lost.
    let named_conversation = conversation_id.is_some();
    let conversation_id =
        conversation_id.unwrap_or_else(|| format!("conv-{}", uuid::Uuid::new_v4()));

    // The standards (`crate::standards`): a turn that changed files is checked by CodeFlow — the
    // layout of new files, the approved checks and the HDP rules — and the next turn is told once.
    // After the delivery is settled, and for a turn that stopped or failed too.
    let mut hdp_rebuild = false;
    let run = match result {
        Ok(run) => {
            let settled = said.settle_with(run.session_id.as_deref(), run.context_tokens);
            if let Some(planned) = hdp_planned.take() {
                hdp_rebuild = planned.rebuild_session;
                crate::standards::active::settle(planned.pending, run.session_id.as_deref(), settled);
            }
            if hdp_rebuild {
                if let Ok(conn) = db.0.lock() {
                    let _ = crate::standards::active::mark_rebuild(&conn, &conversation_id);
                }
            }
            crate::harness::evidence::after_turn(&conversation_id);
            run
        }
        Err(e) => {
            if let Some(planned) = hdp_planned.take() {
                crate::standards::active::abandon(planned.pending);
            }
            crate::harness::evidence::after_turn(&conversation_id);
            // The session this turn resumed is gone from the CLI's own store (the folder moved,
            // its history was cleaned): resuming it again would fail every later turn the same
            // way. A reset is written down after the failed turn is filed, so the next question —
            // from any window — opens a fresh session instead (`conversation_reset_pending`).
            let stale = !e.starts_with(ai_runs::CANCELLED_MARKER) && session_id.is_some() && ai::is_stale_session_error(&e);
            let e = if stale { ai::stale_session_note(&e) } else { e };
            // A run the user stopped isn't history: it has no answer, and filing it would leave
            // a permanent failed turn in the transcript for something they did on purpose — unless
            // it had already changed files. Then the question and the review of what it wrote must
            // survive a restart, so it is filed as a failed turn whose answer is the cancellation
            // marker alone (`is_error` with an answer starting `ai_runs::CANCELLED_MARKER` is a
            // cancelled bubble, not an error one).
            let cancelled = e.starts_with(ai_runs::CANCELLED_MARKER);
            // «Pausar»: filed like a stop that changed files, whether or not it did — the question
            // stays in the transcript, and the row and the mark keep the session to carry on in.
            let paused = cancelled && steer_key.as_deref().is_some_and(ai_runs::take_paused);
            let paused_in = paused.then(|| interrupted_session).flatten().or_else(|| session_id.clone());
            if paused {
                if let Ok(conn) = db.0.lock() {
                    let pause = crate::chat_pause::Pause {
                        at: chrono::Utc::now().to_rfc3339(),
                        pending: crate::chat_pause::unfinished(&trace),
                        resume_at: 0,
                        session: paused_in.clone().filter(|_| config.engine.resumes_sessions()),
                        limit: steer_key.as_deref().and_then(crate::session_guard::take_limit),
                    };
                    let _ = queries::set_panel_pause(&conn, &project_id, &conversation_id, Some(&pause));
                }
            }
            // Instructions the engine took mid-turn are confirmed ones: a stopped turn that took
            // any is filed too, or they are gone with the in-memory mailbox.
            if !cancelled || turn_checkpoint.is_some() || paused || !steered.is_empty() {
                // Record other failures. Otherwise the panel's error vanishes the moment the next
                // message is sent, and days later there's nothing left explaining why a run died
                // (out of credit, CLI gone).
                if let Ok(conn) = db.0.lock() {
                    let filed = queries::add_activity_log(
                        &conn,
                        &project_id,
                        &conversation_id,
                        if paused { paused_in.as_deref() } else { session_id.as_deref() },
                        &message,
                        if cancelled { ai_runs::CANCELLED_MARKER } else { &e },
                        trace_json.as_deref(),
                        // A failed turn has no model to report (the CLI never got that far), but
                        // *which* engine and version failed is exactly what makes it diagnosable.
                        queries::TurnMeta {
                            provider: Some(&config.provider),
                            account_id: config.account_id(),
                            model: None,
                            engine_version: engine_version.as_deref(),
                            response_time_ms: Some(response_time_ms),
                        },
                        true,
                    );
                    // A turn that failed or was stopped halfway may have changed files all the same.
                    if let Ok(entry) = filed.as_ref() {
                        if let Some(json) = question_files_json(&attachments, skill.as_ref()) {
                            let _ = queries::set_activity_question_files(&conn, &entry.id, &json);
                        }
                    }
                    if let (Ok(entry), Some(checkpoint)) = (filed, turn_checkpoint.as_deref()) {
                        let _ = queries::set_activity_checkpoint(&conn, &entry.id, checkpoint);
                    }
                    if stale {
                        let _ = queries::add_conversation_reset(&conn, &project_id, &conversation_id);
                    }
                }
            }
            // A failed or stopped turn is evidence about the engine and the question — see
            // `crate::experiences`.
            crate::experiences::record_global(crate::experiences::NewExperience {
                workspace_id: Some(workspace_id.clone()),
                project_id: Some(project_id.clone()),
                source: Some(crate::experiences::Source::Chat),
                signal: Some(if e.starts_with(ai_runs::CANCELLED_MARKER) {
                    crate::experiences::Signal::Cancelled
                } else {
                    crate::experiences::Signal::Error
                }),
                provider: Some(config.provider.clone()),
                model: Some(config.model.clone()).filter(|m| !m.is_empty()),
                task: Some(ai::task::CHAT.to_string()),
                run_ref: Some(format!("conversation:{conversation_id}")),
                prompt: Some(asked.clone()),
                detail: serde_json::json!({ "error": e.chars().take(400).collect::<String>(), "at": chrono::Utc::now().timestamp_millis() }),
                ..Default::default()
            });
            return Err(e);
        }
    };

    // An agent task keeps what its turns spent — the Agents view shows it per task and per chain.
    if let Some(usage) = run.usage.as_ref().filter(|_| conversation_id.starts_with(queries::AGENT_CONVERSATION_PREFIX)) {
        if let Ok(conn) = db.0.lock() {
            let _ = queries::add_agent_task_usage(&conn, &conversation_id, usage);
        }
    }

    // A hybrid run counts what its subscription turns spent, for the summary it ends with.
    if let (Some(s), Some(usage)) = (step.as_ref().filter(|s| s.kind == "hybrid"), run.usage.as_ref()) {
        if let Ok(conn) = db.0.lock() {
            let _ = hybrid_queries::add_step_usage(
                &conn,
                &s.chain_id,
                &s.phase,
                usage.input_tokens + usage.cache_read_tokens + usage.cache_write_tokens,
                usage.output_tokens,
            );
        }
    }

    let (created_at, wants_title) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let created_at = queries::add_activity_log(
            &conn,
            &project_id,
            &conversation_id,
            run.session_id.as_deref(),
            &message,
            &run.text,
            trace_json.as_deref(),
            queries::TurnMeta {
                provider: Some(&config.provider),
                account_id: config.account_id(),
                model: run.model.as_deref(),
                engine_version: engine_version.as_deref(),
                response_time_ms: Some(response_time_ms),
            },
            false,
        )
        .map(|entry| {
            if let Some(checkpoint) = turn_checkpoint.as_deref() {
                let _ = queries::set_activity_checkpoint(&conn, &entry.id, checkpoint);
            }
            // The question's files and skill, for the chips a reload draws under it.
            if let Some(json) = question_files_json(&attachments, skill.as_ref()) {
                let _ = queries::set_activity_question_files(&conn, &entry.id, &json);
            }
            if !context_sources.is_empty() {
                let _ = queries::set_activity_context(&conn, &entry.id, &serde_json::to_string(&context_sources).unwrap_or_default());
            }
            if let Some(usage) = run.usage.as_ref().filter(|usage| !usage.is_empty()) {
                let _ = queries::set_activity_usage(&conn, &entry.id, &serde_json::to_string(usage).unwrap_or_default());
            }
            if let Some(json) = run.compaction.as_ref().and_then(|c| serde_json::to_string(c).ok()) {
                let _ = queries::set_activity_engine_compaction(&conn, &entry.id, &json);
            }
            // The artifacts the answer carries, filed by name (`chat_refs::artifacts`).
            crate::chat_refs::file_and_announce(
                &title_app,
                &conn,
                &crate::chat_refs::artifacts::Origin {
                    workspace_id: &workspace_id,
                    surface: "panel",
                    conversation_id: &conversation_id,
                    project_id: Some(&project_id),
                    message_id: &entry.id,
                },
                &run.text,
            );
            // What the question cited (`links::capture`): «this chat mentions that».
            crate::links::capture::record_and_announce(
                &title_app,
                &conn,
                &crate::chat_refs::artifacts::Origin {
                    workspace_id: &workspace_id,
                    surface: "panel",
                    conversation_id: &conversation_id,
                    project_id: Some(&project_id),
                    message_id: &entry.id,
                },
                &asked,
            );
            entry.created_at
        })
        // The reply is already in hand; a failed *write* shouldn't cost the user their answer, so
        // the turn is still returned — just stamped with the time it arrived rather than the time
        // it was filed.
        .unwrap_or_else(|_| chrono::Utc::now().to_rfc3339());
        // Its first answer: the conversation is named after what was asked — see `chat_title`. Not
        // an agent task's, which the Agents view names, nor a turn filed under a throwaway id.
        let wants_title = named_conversation
            && !conversation_id.starts_with(queries::AGENT_CONVERSATION_PREFIX)
            && queries::conversation_awaits_title(&conn, &project_id, &conversation_id).unwrap_or(false);
        (created_at, wants_title)
    };
    if wants_title {
        crate::chat_title::spawn(
            &title_app,
            Some(workspace_id.clone()),
            asked,
            crate::chat_title::Target::Panel { project_id: project_id.clone(), conversation_id: conversation_id.clone() },
        );
    }

    let account_id = config.account_id().map(str::to_string);
    Ok(ChatReply {
        text: run.text,
        session_id: run.session_id,
        model: run.model,
        provider: config.provider,
        engine_version,
        created_at,
        response_time_ms,
        account_id,
        account_changed,
        checkpoint: turn_checkpoint,
        context_tokens: run.context_tokens,
        engine_compaction: run.compaction.clone(),
        context: context_sources,
        learned_memory,
        learned_outcome,
        usage: run.usage.filter(|usage| !usage.is_empty()),
        steered,
    })
}

/// A hybrid run's execute step, as the turn it is to everything around it: run under the claimed run
/// id (so Stop, the run card and the status bar work), filed as exactly one `activity_log` row —
/// the report when it finishes, the error when it fails, nothing when it is stopped — because that
/// row, found by its position, is how a restart learns how the step ended. See `crate::hybrid`.
async fn run_hybrid_execute(
    app: AppHandle,
    db: &State<'_, Db>,
    project: &crate::db::models::Project,
    conversation_id: Option<String>,
    run_id: Option<String>,
    message: String,
    step: &hybrid_queries::RunningStep,
) -> Result<ChatReply, String> {
    let (model, repos) = db
        .0
        .lock()
        .ok()
        .map(|conn| {
            let model = hybrid_queries::get_run(&conn, &step.chain_id).ok().flatten().map(|run| run.model).unwrap_or_default();
            let repos = hybrid_queries::chain_repo_refs(&conn, &step.chain_id).unwrap_or_default();
            (model, repos)
        })
        .unwrap_or_default();
    // A run created before chains kept their repositories still has the step's own.
    let repos = if repos.is_empty() {
        vec![crate::hybrid::plan::RepoRef {
            project_id: project.id.clone(),
            name: project.name.clone(),
            path: project.local_path.clone(),
        }]
    } else {
        repos
    };
    let started = std::time::Instant::now();
    let job_app = app.clone();
    let (result, trace) = ai_runs::scoped_with_trace(app, run_id, async {
        crate::hybrid::execute::run(crate::hybrid::execute::Job {
            app: &job_app,
            db,
            chain_id: &step.chain_id,
            repos: &repos,
        })
        .await
    })
    .await;
    let response_time_ms = started.elapsed().as_millis() as i64;
    let trace_json = (!trace.is_empty()).then(|| serde_json::to_string(&trace).unwrap_or_default());
    let conversation_id = conversation_id.unwrap_or_else(|| format!("conv-{}", uuid::Uuid::new_v4()));
    fn meta(model: &str, response_time_ms: i64) -> queries::TurnMeta<'_> {
        queries::TurnMeta {
            provider: Some("local-exec"),
            account_id: None,
            model: (!model.is_empty()).then_some(model),
            engine_version: None,
            response_time_ms: Some(response_time_ms),
        }
    }
    match result {
        Err(e) => {
            if !e.starts_with(ai_runs::CANCELLED_MARKER) {
                if let Ok(conn) = db.0.lock() {
                    let _ = queries::add_activity_log(
                        &conn,
                        &project.id,
                        &conversation_id,
                        None,
                        &message,
                        &e,
                        trace_json.as_deref(),
                        meta(&model, response_time_ms),
                        true,
                    );
                }
            }
            Err(e)
        }
        Ok(report) => {
            let created_at = {
                let conn = db.0.lock().map_err(|e| e.to_string())?;
                queries::add_activity_log(
                    &conn,
                    &project.id,
                    &conversation_id,
                    None,
                    &message,
                    &report,
                    trace_json.as_deref(),
                    meta(&model, response_time_ms),
                    false,
                )
                .map(|entry| entry.created_at)
                .unwrap_or_else(|_| chrono::Utc::now().to_rfc3339())
            };
            Ok(ChatReply {
                text: report,
                session_id: None,
                model: (!model.is_empty()).then_some(model),
                provider: "local-exec".to_string(),
                engine_version: None,
                created_at,
                response_time_ms,
                account_id: None,
                account_changed: false,
                checkpoint: None,
                context_tokens: None,
                engine_compaction: None,
                context: Vec::new(),
                learned_memory: None,
                learned_outcome: None,
                usage: None,
                steered: Vec::new(),
            })
        }
    }
}

/// Rewrites the selected code according to a natural-language instruction, for the editor's
/// inline edit. Returns the replacement text only — nothing is written to disk here; the editor
/// applies it to its buffer, so it's undoable and the user still decides whether to save.
#[tauri::command]
pub async fn inline_edit_with_ai(
    app: AppHandle,
    db: State<'_, Db>,
    rel_path: String,
    file_content: String,
    selection: String,
    instruction: String,
    run_id: Option<String>,
    workspace_id: Option<String>,
) -> Result<String, String> {
    let config = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        load_ai_config_in(&conn, AiTask::Inline, workspace_id.as_deref())?
    };
    ai_runs::scoped(app, run_id, async {
        ai::inline_edit(
            &*config.engine,
            &config.binary,
            &config.model,
            &rel_path,
            &file_content,
            &selection,
            &instruction,
        )
        .await
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn install() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn
    }

    /// The engines whose read-only mode is enforced — by their CLI, or for CodeFlow's own engine by
    /// never offering a write tool — and only those: the list the UI uses to decide between
    /// promising "text only" and saying it is a request.
    #[test]
    fn only_engines_that_enforce_read_only_are_reported() {
        assert_eq!(ai_read_only_engines(), vec!["claude", "codex", "grok", "codeflow"]);
    }

    /// The command is the classifier itself, not a second copy of it.
    #[test]
    fn the_classifier_command_answers_like_the_classifier() {
        let failure = ai_classify_failure("QUOTA_EXCEEDED::You've hit your weekly limit · resets Mon 9am".into());
        assert_eq!(failure.kind, ai::AiFailureKind::Quota);
        assert_eq!(failure.resets.as_deref(), Some("Mon 9am"));
    }

    /// The meetings row says nothing until it is set: it writes with whatever engine and model the
    /// notes row names. A model pin left on the meetings row while it still inherits is not "saying
    /// otherwise" — only naming its own provider is, and then its own pin applies.
    #[test]
    fn the_meetings_row_follows_the_notes_row_until_it_says_otherwise() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider_notes", "codex").unwrap();
        queries::set_setting(&conn, "codex_notes_model", "gpt-notes").unwrap();
        let config = load_ai_config_in(&conn, AiTask::Meetings, None).unwrap();
        assert_eq!((config.provider.as_str(), config.model.as_str()), ("codex", "gpt-notes"));
        queries::set_setting(&conn, "codex_meetings_model", "gpt-meetings").unwrap();
        let config = load_ai_config_in(&conn, AiTask::Meetings, None).unwrap();
        assert_eq!((config.provider.as_str(), config.model.as_str()), ("codex", "gpt-notes"));
        queries::set_setting(&conn, "ai_provider_meetings", "codex").unwrap();
        let config = load_ai_config_in(&conn, AiTask::Meetings, None).unwrap();
        assert_eq!((config.provider.as_str(), config.model.as_str()), ("codex", "gpt-meetings"));
        queries::set_setting(&conn, "ai_provider_meetings", "claude").unwrap();
        assert_eq!(load_ai_config_in(&conn, AiTask::Meetings, None).unwrap().provider, "claude");
    }

    /// "Heredar" is the whole engine. A row that inherits its provider runs on that provider's base
    /// model and moves when it moves — a pin left on the row (by an earlier pick, or for the
    /// provider it used to inherit) is not consulted. The bug: changing Claude's base model left
    /// inheriting rows on the old one, and switching the default to Codex revived the row's
    /// months-old Codex pin instead of Codex's base model.
    #[test]
    fn an_inheriting_row_follows_the_base_model_and_ignores_its_pins() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider", "claude").unwrap();
        queries::set_setting(&conn, "claude_model", "opus").unwrap();
        queries::set_setting(&conn, "claude_review_model", "stale-claude-pin").unwrap();
        queries::set_setting(&conn, "codex_review_model", "stale-codex-pin").unwrap();
        let route = |conn: &Connection| {
            let config = load_ai_config_in(conn, AiTask::Review, None).unwrap();
            (config.provider, config.model)
        };
        assert_eq!(route(&conn), ("claude".into(), "opus".into()));
        queries::set_setting(&conn, "claude_model", "sonnet").unwrap();
        assert_eq!(route(&conn), ("claude".into(), "sonnet".into()), "the base model moves the row");
        queries::set_setting(&conn, "ai_provider", "codex").unwrap();
        queries::set_setting(&conn, "codex_model", "gpt-base").unwrap();
        assert_eq!(route(&conn), ("codex".into(), "gpt-base".into()), "not the old Codex pin");

        // Naming the provider is what makes the row's own pin count.
        queries::set_setting(&conn, "ai_provider_review", "claude").unwrap();
        assert_eq!(route(&conn), ("claude".into(), "stale-claude-pin".into()));
        queries::set_setting(&conn, "claude_review_model", "").unwrap();
        assert_eq!(route(&conn), ("claude".into(), "sonnet".into()), "a blank pin is the base model");
    }

    /// Commits inherit the engine's fast model, not its base one — inheriting keeps that step.
    #[test]
    fn an_inheriting_commit_row_keeps_the_fast_model() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider", "claude").unwrap();
        queries::set_setting(&conn, "claude_model", "opus").unwrap();
        queries::set_setting(&conn, "claude_commit_model", "stale-pin").unwrap();
        let config = load_ai_config_in(&conn, AiTask::Commit, None).unwrap();
        assert_eq!(config.model, config.engine.commit_message_model());
    }

    /// A fresh install routes everything to Claude without any setting being written, so the panel
    /// has something to show on first run. Nothing else is asked — an untouched machine with five
    /// CLIs installed must not spend five reads (and, on macOS, a keychain prompt) on four engines
    /// it has never sent a turn to.
    #[test]
    fn an_untouched_install_routes_to_claude_alone() {
        let routed = routed_providers(&install()).unwrap();
        assert_eq!(routed, ["claude".to_string()].into_iter().collect());
    }

    /// The set is the global default *plus* every per-task override — not just the default. An
    /// engine handling only PR review still has a plan that can run out, and that is exactly the
    /// event the panel exists to show.
    #[test]
    fn per_task_overrides_join_the_global_default() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider", "claude").unwrap();
        queries::set_setting(&conn, "ai_provider_review", "codex").unwrap();
        queries::set_setting(&conn, "ai_provider_commit", "cline").unwrap();

        let routed = routed_providers(&conn).unwrap();
        assert_eq!(
            routed,
            ["claude", "codex", "cline"].map(String::from).into_iter().collect()
        );
    }

    /// Blank is unset, matching `route_for`: clearing a row in the UI means "inherit", and the
    /// inherited value is the global default that is already in the set. Reading it literally would
    /// put an empty provider id in the set, which matches no engine and is asked for nothing — a
    /// silent no-op that is only ever confusing.
    #[test]
    fn a_blank_override_inherits_rather_than_adding_nothing() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider", "gemini").unwrap();
        queries::set_setting(&conn, "ai_provider_chat", "   ").unwrap();

        let routed = routed_providers(&conn).unwrap();
        assert_eq!(routed, ["gemini".to_string()].into_iter().collect());
    }

    /// A cleared global falls back to Claude rather than emptying the set — the quota panel going
    /// blank because a settings row was reset would read as "you have no limits", which is the one
    /// thing it must never say wrongly.
    #[test]
    fn a_cleared_global_still_routes_somewhere() {
        let conn = install();
        queries::set_setting(&conn, "ai_provider", "").unwrap();
        assert!(routed_providers(&conn).unwrap().contains("claude"));
    }

    /// Edit & resend in the panel chat: the turn and everything after it are deleted, no survivor
    /// keeps an engine token (so a restart cannot resume the session that holds the removed turns),
    /// and the next question — handed no session — is re-told only what is left.
    #[test]
    fn truncating_a_panel_chat_replays_only_the_surviving_turns() {
        let conn = install();
        conn.execute("INSERT INTO workspaces (id, name, sort_order, created_at) VALUES ('w', 'W', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p', 'w', 'P', '/tmp', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        let meta = || queries::TurnMeta { provider: Some("claude"), account_id: None, model: None, engine_version: None, response_time_ms: None };
        let mut ids = Vec::new();
        for n in 0..3 {
            let row = queries::add_activity_log(&conn, "p", "conv", Some("s1"), &format!("pregunta {n}"), &format!("respuesta {n}"), None, meta(), false).unwrap();
            ids.push(row.id);
            std::thread::sleep(std::time::Duration::from_millis(3));
            if n == 1 {
                // A `/clear` typed after the edited turn started belonged to the removed turns.
                std::thread::sleep(std::time::Duration::from_millis(3));
                queries::add_conversation_reset(&conn, "p", "conv").unwrap();
                std::thread::sleep(std::time::Duration::from_millis(3));
            }
        }
        assert_eq!(queries::conversation_resets(&conn, "conv").unwrap().len(), 1);

        assert_eq!(queries::truncate_chat_from(&conn, "p", "conv", &ids[1]).unwrap(), Some(2));
        let left = queries::get_conversation_messages_lite(&conn, "p", "conv").unwrap();
        assert_eq!(left.iter().map(|t| t.question.as_str()).collect::<Vec<_>>(), ["pregunta 0"]);
        assert!(left.iter().all(|t| t.engine_session_id.is_none()), "no token left to resume");
        assert!(queries::conversation_resets(&conn, "conv").unwrap().is_empty(), "the later clear went with its turns");
        assert!(!queries::conversation_reset_pending(&conn, "p", "conv").unwrap());

        let told = panel_transcript(&conn, "p", "conv", Replay::Once).unwrap();
        assert!(told.contains("pregunta 0") && !told.contains("pregunta 1") && !told.contains("pregunta 2"), "{told}");

        // Unknown or foreign turns cut nothing.
        assert_eq!(queries::truncate_chat_from(&conn, "p", "conv", &ids[2]).unwrap(), None);
        assert_eq!(queries::truncate_chat_from(&conn, "p", "other", &ids[0]).unwrap(), None);
        assert_eq!(queries::get_conversation_messages_lite(&conn, "p", "conv").unwrap().len(), 1);

        // Cutting the first turn leaves nothing to tell.
        assert_eq!(queries::truncate_chat_from(&conn, "p", "conv", &ids[0]).unwrap(), Some(1));
        assert!(panel_transcript(&conn, "p", "conv", Replay::Once).is_none());
    }

    /// A branch («Bifurcar desde aquí») starts a fresh session that is told the conversation once:
    /// all of a long thread it can afford, not the three or four exchanges an engine with no session
    /// is re-sent every turn — and, when even that does not fit, told that turns are missing.
    #[test]
    fn a_branch_is_told_its_conversation_and_what_it_left_out() {
        let conn = install();
        conn.execute("INSERT INTO workspaces (id, name, sort_order, created_at) VALUES ('w', 'W', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p', 'w', 'P', '/tmp', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        let meta = || queries::TurnMeta { provider: Some("claude"), account_id: None, model: None, engine_version: None, response_time_ms: None };
        let mut last = String::new();
        for n in 0..12 {
            let answer = format!("respuesta {n} {}", "x".repeat(4_000));
            last = queries::add_activity_log(&conn, "p", "conv", Some("s1"), &format!("pregunta {n}"), &answer, None, meta(), false).unwrap().created_at;
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        assert_eq!(queries::branch_chat_conversation(&conn, "p", "conv", "fork", &last, "t (rama)").unwrap(), 12);

        let once = panel_transcript(&conn, "p", "fork", Replay::Once).unwrap();
        let every = panel_transcript(&conn, "p", "fork", Replay::EveryTurn).unwrap();
        let told = |text: &str| (0..12).filter(|n| text.contains(&format!("pregunta {n}\n"))).count();
        assert!(told(&once) >= 9, "the branch hears most of it: {}", told(&once));
        assert!(told(&every) <= 5, "the every-turn replay stays short: {}", told(&every));
        assert!(once.contains("pregunta 11") && once.contains(&"x".repeat(4_000)), "newest turn whole");
        assert!(once.starts_with("[…") && once.contains("turnos anteriores omitidos"), "a gap is said");

        let short = queries::add_activity_log(&conn, "p", "small", Some("s1"), "hola", "Hola Ana", None, meta(), false).unwrap();
        queries::branch_chat_conversation(&conn, "p", "small", "small-fork", &short.created_at, "").unwrap();
        assert_eq!(panel_transcript(&conn, "p", "small-fork", Replay::Once).as_deref(), Some("User: hola\nAssistant: Hola Ana"));
    }

    fn seeded() -> Connection {
        let conn = install();
        conn.execute("INSERT INTO workspaces (id, name, sort_order, created_at) VALUES ('w', 'W', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p', 'w', 'P', '/tmp', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        conn
    }

    fn file_turn(conn: &Connection, question: &str, answer: &str, is_error: bool) {
        queries::add_activity_log(conn, "p", "conv", Some("s1"), question, answer, None, queries::TurnMeta::default(), is_error).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
    }

    /// The user's report (2026-12-08): a message the engine took mid-turn, then a pause and another
    /// account — the new session did not know the second instruction, nor the first request. A paused
    /// turn is filed as a failed one whose answer is the cancellation marker, and the replay used to
    /// skip every failed turn.
    #[test]
    fn a_paused_turn_and_what_the_engine_took_in_it_reach_the_next_session() {
        let conn = seeded();
        let asked = crate::steer::with_steers("implementa el servicio de autenticación", &[crate::steer::Steer::new("a", "no uses Redis y agrega pruebas de concurrencia")]);
        file_turn(&conn, &asked, ai_runs::CANCELLED_MARKER, true);
        for kind in [Replay::Once, Replay::EveryTurn] {
            let told = panel_transcript(&conn, "p", "conv", kind).expect("the paused turn is part of the conversation");
            assert!(told.contains("implementa el servicio de autenticación"), "{told}");
            assert!(told.contains("no uses Redis y agrega pruebas de concurrencia"), "{told}");
            assert!(!told.contains("cf:steer") && !told.contains(ai_runs::CANCELLED_MARKER), "{told}");
        }
    }

    /// A repository chat widened to others: their changes ride under `also`, each with its own
    /// restore point and name, and a turn that changed only them is still recorded.
    #[test]
    fn a_turn_in_other_repositories_is_recorded_per_repository() {
        use crate::git::checkpoint::TurnChange;
        let line = |name: &str| crate::workspace_chat::RepoLine { id: name.into(), name: name.into(), path: format!("/w/{name}"), branch: "main".into(), on_disk: true, is_git: true, spec_dirs: vec![], git_state: String::new() };
        let change = |path: &str, id: &str| TurnChange { path: path.into(), id: id.into(), paths: vec!["f".into()] };
        assert_eq!(turn_record(None, vec![], &[]), None);
        let own: serde_json::Value = serde_json::from_str(&turn_record(Some(change("/w/web", "c1")), vec![], &[]).unwrap()).unwrap();
        assert_eq!(own, serde_json::json!({ "id": "c1", "paths": ["f"] }));
        let only_other: serde_json::Value = serde_json::from_str(&turn_record(None, vec![change("/w/api", "c2")], &[line("api")]).unwrap()).unwrap();
        assert_eq!(only_other, serde_json::json!({ "id": "", "paths": [], "also": [{ "repo": "api", "path": "/w/api", "id": "c2", "paths": ["f"] }] }));
        let project = |id: &str| crate::db::models::Project {
            id: id.into(),
            workspace_id: "w".into(),
            name: id.into(),
            local_path: format!("/w/{id}"),
            remote_url: None,
            color: String::new(),
            icon: String::new(),
            ado_org: None,
            ado_project: None,
            ado_repo_id: None,
            github_owner: None,
            github_repo: None,
            github_host: None,
            gitlab_project: None,
            gitlab_host: None,
            sort_order: 0,
            created_at: String::new(),
            bitbucket_workspace: None,
            bitbucket_repo: None,
        };
        let picked = scoped_repos(vec![project("web"), project("api"), project("ops")], "web", Some(&["web".into(), "api".into()])).unwrap();
        assert_eq!(picked.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["api"]);
        assert!(scoped_repos(vec![project("web")], "web", Some(&["gone".into()])).is_err());
    }

    /// A failed turn (out of quota) keeps its question out of the replay — unless the engine had taken
    /// instructions in it: those were confirmed, and nothing else holds them.
    #[test]
    fn a_failed_turn_is_told_only_when_it_took_instructions() {
        let conn = seeded();
        file_turn(&conn, "pregunta sin pasos", "Insufficient balance", true);
        assert!(panel_transcript(&conn, "p", "conv", Replay::Once).is_none());
        let asked = crate::steer::with_steers("refactoriza el cliente", &[crate::steer::Steer::new("a", "mantén la API pública")]);
        file_turn(&conn, &asked, "Insufficient balance", true);
        let told = panel_transcript(&conn, "p", "conv", Replay::Once).unwrap();
        assert!(told.contains("refactoriza el cliente") && told.contains("mantén la API pública"), "{told}");
        assert!(!told.contains("Insufficient balance") && !told.contains("pregunta sin pasos"), "{told}");
    }

    /// Questions are cut to a size; an instruction added to the end of a long one must survive that.
    #[test]
    fn an_instruction_added_to_a_long_question_survives_the_cut() {
        let conn = seeded();
        let long = format!("analiza esto: {}", "texto ".repeat(2_000));
        let asked = crate::steer::with_steers(&long, &[crate::steer::Steer::new("a", "NO uses Redis"), crate::steer::Steer::new("b", "usa SQLite")]);
        file_turn(&conn, &asked, "listo, usé SQLite", false);
        let told = panel_transcript(&conn, "p", "conv", Replay::EveryTurn).unwrap();
        let (redis, sqlite) = (told.find("NO uses Redis").expect("first instruction"), told.find("usa SQLite").expect("second instruction"));
        assert!(redis < sqlite, "the order the user wrote them in holds: {told}");
    }

    /// The ledger holds what an engine was handed that no stored turn does — the turn was never filed
    /// or the app went down first — and the replay tells it, once, in the order it was written.
    #[test]
    fn messages_the_engine_was_handed_survive_a_turn_that_was_never_filed() {
        use crate::db::steer_queries as ledger;
        let conn = seeded();
        file_turn(&conn, "implementa el servicio", "listo", false);
        for (id, text) in [("a", "usa Redis"), ("b", "no uses Redis"), ("c", "usa SQLite"), ("d", "retirado por el usuario")] {
            ledger::offer(&conn, id, "conv", "r1", text).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        ledger::advance(&conn, "a", ledger::CONFIRMED).unwrap();
        ledger::advance(&conn, "b", ledger::CONFIRMED).unwrap();
        ledger::advance(&conn, "c", ledger::HANDED).unwrap();
        ledger::retract(&conn, "d").unwrap();
        // A repeated confirmation changes nothing.
        ledger::advance(&conn, "b", ledger::CONFIRMED).unwrap();
        let told = panel_transcript(&conn, "p", "conv", Replay::Once).unwrap();
        let at = |needle: &str| told.find(needle).unwrap_or_else(|| panic!("{needle} missing: {told}"));
        assert!(at("usa Redis") < at("no uses Redis") && at("no uses Redis") < at("usa SQLite"), "order of writing holds: {told}");
        assert!(told.contains("without confirmation"), "the uncertain one says so: {told}");
        assert!(!told.contains("retirado por el usuario"), "{told}");
        assert_eq!(told.matches("no uses Redis").count(), 1);
        // The turn that finally files them makes the ledger redundant: nothing is told twice.
        let filed = crate::steer::with_steers("otra cosa", &[crate::steer::Steer::new("a", "usa Redis"), crate::steer::Steer::new("b", "no uses Redis"), crate::steer::Steer::new("c", "usa SQLite")]);
        file_turn(&conn, &filed, "ok", false);
        let told = panel_transcript(&conn, "p", "conv", Replay::Once).unwrap();
        assert_eq!(told.matches("usa SQLite").count(), 1, "{told}");
        assert!(!told.contains("without confirmation"), "{told}");
    }

    /// What a summary replaces keeps the user's added instructions word for word: the summary is a
    /// model's paragraph and is not trusted to hold them.
    #[test]
    fn a_compaction_keeps_the_added_instructions_as_written() {
        let conn = seeded();
        let first = crate::steer::with_steers("implementa auth", &[crate::steer::Steer::new("a", "no uses Redis y agrega pruebas de concurrencia")]);
        file_turn(&conn, &first, "listo", false);
        let through = queries::get_conversation_messages_lite(&conn, "p", "conv").unwrap().last().unwrap().created_at.clone();
        file_turn(&conn, "ahora logout", "hecho", false);
        queries::set_panel_compaction(&conn, "p", "conv", "Se hizo auth.", &through, 1).unwrap();
        let told = panel_transcript(&conn, "p", "conv", Replay::EveryTurn).unwrap();
        assert!(told.contains("Se hizo auth.") && told.contains("no uses Redis y agrega pruebas de concurrencia"), "{told}");
        assert!(told.contains("ahora logout"), "{told}");
    }

    /// A message the engine was handed and never confirmed is sent again as the next turn: that turn
    /// is told it may already have read it. One that was confirmed, or never handed, is not.
    #[test]
    fn a_resent_uncertain_message_is_flagged_for_the_engine() {
        use crate::db::steer_queries as ledger;
        let conn = seeded();
        ledger::offer(&conn, "a", "conv", "r1", "usa SQLite").unwrap();
        ledger::offer(&conn, "b", "conv", "r1", "usa Postgres").unwrap();
        ledger::offer(&conn, "c", "conv", "r1", "usa MySQL").unwrap();
        ledger::advance(&conn, "a", ledger::HANDED).unwrap();
        ledger::advance(&conn, "b", ledger::CONFIRMED).unwrap();
        assert!(crate::steer::uncertain_note(&conn, "conv", "usa SQLite").is_some_and(|note| note.contains("no repitas")));
        assert!(crate::steer::uncertain_note(&conn, "conv", "usa Postgres").is_none());
        assert!(crate::steer::uncertain_note(&conn, "conv", "usa MySQL").is_none());
        assert!(crate::steer::uncertain_note(&conn, "other", "usa SQLite").is_none());
    }

    /// A compacted conversation is told as its summary and the turns since — on every turn of an
    /// engine with no session, where the turns that did not fit used to be dropped unsaid.
    #[test]
    fn a_compacted_conversation_is_told_as_its_summary_and_what_came_after() {
        let conn = install();
        conn.execute("INSERT INTO workspaces (id, name, sort_order, created_at) VALUES ('w', 'W', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, sort_order, created_at) VALUES ('p', 'w', 'P', '/tmp', 0, '2026-01-01T00:00:00Z')", []).unwrap();
        let meta = queries::TurnMeta::default;
        let mut through = String::new();
        for n in 0..8 {
            let answer = format!("respuesta {n} {}", "x".repeat(4_000));
            through = queries::add_activity_log(&conn, "p", "conv", None, &format!("pregunta {n}"), &answer, None, meta(), false).unwrap().created_at;
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
        // Eight long turns do not fit an every-turn replay: some are left out.
        let before = panel_replay(&conn, "p", "conv", Replay::EveryTurn);
        assert!(before.left_out > 0 && before.turns == 8);
        assert_eq!(before.through.as_deref(), Some(through.as_str()));

        queries::set_panel_compaction(&conn, "p", "conv", "Ana migra pedidos a la tabla nueva; falta el índice.", &through, 8).unwrap();
        let after = panel_replay(&conn, "p", "conv", Replay::EveryTurn);
        let told = after.text.unwrap();
        assert!(told.starts_with("[Resumen de los 8 turnos anteriores") && told.contains("falta el índice"));
        assert!(!told.contains("pregunta 0") && !told.contains("omitidos"), "the summary stands in for them: {told}");
        assert_eq!(after.left_out, 0);

        // A turn asked since rides after the summary, whole.
        std::thread::sleep(std::time::Duration::from_millis(2));
        queries::add_activity_log(&conn, "p", "conv", None, "¿y el índice?", "Lo creo ahora.", None, meta(), false).unwrap();
        let next = panel_replay(&conn, "p", "conv", Replay::EveryTurn);
        let told = next.text.unwrap();
        assert!(told.contains("falta el índice") && told.ends_with("User: ¿y el índice?\nAssistant: Lo creo ahora."));
        assert_eq!(next.turns, 9, "a second compaction covers them all");

        // Undone: the turns are told again, as far as they fit.
        assert!(queries::undo_panel_compaction(&conn, "conv").unwrap());
        assert!(panel_transcript(&conn, "p", "conv", Replay::EveryTurn).unwrap().contains("omitidos"));
    }
}

/// A fix's verification, kept as an experience: whether the command passed after the model's change
/// (`attempt` 2 is after the one repair turn).
fn record_verification(repo: &str, command: &str, passed: bool, attempt: u8) {
    crate::experiences::capture_at(
        repo,
        crate::experiences::Source::FixVerify,
        if passed { crate::experiences::Signal::Passed } else { crate::experiences::Signal::Failed },
        None,
        serde_json::json!({ "command": command, "attempt": attempt, "at": chrono::Utc::now().timestamp_millis() }),
    );
}
