//! The Codex CLI engine — OpenAI's models driven through `codex`, authenticated with a **ChatGPT
//! subscription** rather than metered API credits.
//!
//! Billing is what makes it its own entry rather than "OpenAI": this shells out to the CLI the
//! user logged into with `codex login`, so the flat-fee plan they already pay for does the work —
//! the same arrangement Claude Code and Antigravity have. Metered API keys against
//! `/v1/chat/completions` used to be a separate engine here and are now Cline's job, which reaches
//! those same endpoints *with tools*.
//!
//! Headless contract (`codex exec --json`): runs one task to completion, streams progress to
//! **stderr** and a JSONL event stream to **stdout**, with no approval prompts. Piped stdin is
//! taken as additional context alongside the prompt argument, which maps exactly onto this app's
//! "ask as argument, data on stdin" split.
//!
//! **Why `--json`, having gone out of its way not to need it.** Plain `codex exec` puts the final
//! message on stdout and nothing else — simple, and schema-proof. But it also reports *no token
//! counts anywhere*, so every Codex run was recorded with nothing to count and the engine was
//! simply missing from the usage screen. `turn.completed` is the one place the CLI states what a
//! turn spent. [`parse_events`] therefore reads the stream, and falls back to treating stdout as a
//! plain final message when it parses as no events at all — so a build that drops the flag loses
//! the token counts and keeps answering.
//!
//! **Sessions.** `codex exec` opens its run with a preamble on stderr — version, workdir, model,
//! sandbox, and a `session id: <uuid>` line — and `codex exec resume <id>` continues that rollout.
//! The id is still scraped from that preamble rather than from the event stream, which keeps
//! resuming working even if the stream's shape changes under it.
//! Before this, the engine reported a fixed sentinel and never passed a resume argument at all,
//! which was the worst of both — no continuity *and* the app believing a session existed, so
//! [`crate::ai::chat_with_repo`] stopped re-sending the project context from turn two onward.
//!
//! If the preamble ever stops carrying the id, [`session_id_from_preamble`] returns `None` and the
//! next turn simply opens a fresh session with the context re-sent. That is the deliberate failure
//! mode: losing continuity is recoverable, resuming the wrong conversation silently is not.
//!
//! Why the brief goes through stdin anyway: the prompt templates are multi-line, and a CLI
//! installed as an npm `.cmd` shim on Windows can't receive a multi-line argument. Sending a short
//! single-line pointer as the argument and everything else down the pipe is safe on every platform
//! and every distribution — the same trick `opencode` and `gemini` use with their payload files.

use tokio::process::Command;

use crate::ai::{quota_signal, refusal_reply, AiEngine, AiInvocation, AiRun, AiUsage, QUOTA_MARKER};

const DEFAULT_BINARY: &str = "codex";
const SUBAGENT_MODEL_KEY: &str = "codex_subagent_model";
const SUBAGENT_MAX_KEY: &str = "codex_subagent_max";
const NATIVE_SUBAGENT_MODEL: &str = "agents.default_subagent_model";
const NATIVE_SUBAGENT_MAX: &str = "agents.max_threads";
const CONFIG_ARG: &str = "-c";
const SUBAGENT_ID_MAX: usize = 120;
const SUBAGENT_ID_PUNCTUATION: [char; 5] = ['-', '_', '.', '/', ':'];
const MAX_SUBAGENTS: u8 = 64;

fn subagent_overrides(model: Option<&str>, limit: Option<&str>) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(model) = model.map(str::trim) {
        let valid = !model.is_empty() && model.len() <= SUBAGENT_ID_MAX && model.chars().all(|character| {
            character.is_ascii_alphanumeric() || SUBAGENT_ID_PUNCTUATION.contains(&character)
        });
        if valid {
            args.extend([CONFIG_ARG.to_string(), format!("{NATIVE_SUBAGENT_MODEL}=\"{model}\"")]);
        }
    }
    let limit = limit.and_then(|value| value.trim().parse::<u8>().ok());
    if let Some(limit) = limit.filter(|limit| (1..=MAX_SUBAGENTS).contains(limit)) {
        args.extend([CONFIG_ARG.to_string(), format!("{NATIVE_SUBAGENT_MAX}={limit}")]);
    }
    args
}


/// Let the CLI pick its own model for commit messages — which ids a ChatGPT plan exposes depends on
/// the subscription tier, so hardcoding one risks naming something the account can't use.
const COMMIT_MESSAGE_MODEL: &str = "";

/// Single-line, ASCII, shim-safe. The real instructions arrive on stdin.
const POINTER: &str =
    "Follow the instructions in the input piped on stdin and reply with only the requested output.";

pub struct CodexEngine;

impl AiEngine for CodexEngine {
    /// `<cwd>/.agents/skills` — and not `.claude/skills`: `codex debug prompt-input`, run in a folder
    /// holding both, lists a project skill root for the first and nothing for the second.
    fn native_skills_dir(&self) -> Option<&'static str> {
        Some(".agents/skills")
    }

    fn id(&self) -> &'static str {
        "codex"
    }

    fn label(&self) -> &'static str {
        "Codex"
    }

    fn default_binary(&self) -> &'static str {
        DEFAULT_BINARY
    }

    fn commit_message_model(&self) -> &'static str {
        COMMIT_MESSAGE_MODEL
    }

    fn fix_tools(&self) -> Vec<String> {
        // Codex has no tool-allowlist flag; write access is granted by the sandbox policy
        // (`--sandbox workspace-write`, set from `auto_approve_edits`), so there are no names to pass.
        Vec::new()
    }

    fn stdin_payload(&self, inv: &AiInvocation) -> String {
        let mut brief = String::new();
        // A text-only run's system prompt replaces Codex's own instructions instead (see
        // [`text_only_args`]), so it is not said twice.
        if let Some(system) = inv.system_prompt.filter(|_| !inv.text_only) {
            if !system.trim().is_empty() {
                brief.push_str(system);
                brief.push_str("\n\n");
            }
        }
        brief.push_str(inv.prompt);
        if !inv.skills_note.is_empty() {
            brief.push_str("\n\n");
            brief.push_str(&inv.skills_note);
        }
        if !inv.stdin_content.trim().is_empty() {
            brief.push_str("\n\n----- INPUT -----\n\n");
            brief.push_str(inv.stdin_content);
        }
        brief
    }

    fn build_command(&self, binary: &str, inv: &AiInvocation) -> Command {
        let mut cmd = crate::proc::command(binary);
        cmd.arg("exec");
        // Multi-turn chat: continue *this conversation's* rollout. `resume <id>` is a subcommand of
        // `exec`, so it goes between `exec` and the prompt, before the flags.
        if let Some(id) = inv.resume_session_id {
            cmd.arg("resume").arg(id);
        }
        cmd.arg(POINTER);

        if !inv.model.trim().is_empty() {
            cmd.arg("--model").arg(inv.model);
        }
        if inv.text_only {
            return text_only_command(cmd, inv);
        }
        let model = crate::ai_usage::setting(SUBAGENT_MODEL_KEY);
        let limit = crate::ai_usage::setting(SUBAGENT_MAX_KEY);
        cmd.args(subagent_overrides(model.as_deref(), limit.as_deref()));
        // Read-only unless the flow may write (chat / fix) — and always for a run marked read-only,
        // whatever else it says. `workspace-write` is the documented successor to the deprecated
        // `--full-auto`, and stays scoped to the repo rather than the whole machine. The sandbox is
        // the operating system's (Seatbelt, Landlock), which is why this engine's read-only is a
        // guarantee rather than a request: see [`AiEngine::enforces_read_only`].
        //
        // `danger-full-access` only when the user chose «Completo» in the chat's composer
        // (`AiInvocation::full_access`) — never as a default, never for a run that may not write.
        let writes = inv.auto_approve_edits && !inv.read_only;
        let sandbox = match (writes, inv.full_access) {
            (true, true) => "danger-full-access",
            (true, false) => "workspace-write",
            (false, _) => "read-only",
        };
        cmd.arg("--sandbox").arg(sandbox);
        // Headless runs can't answer an approval prompt — without this the agent can stop and wait
        // forever. Set through `-c` rather than `--ask-for-approval`, which `codex exec` dropped
        // (it errors with "unexpected argument" on 0.145+); the config key works on every version.
        cmd.arg("-c").arg("approval_policy=\"never\"");
        // The user's own servers this conversation switched off, for this run only — nothing is
        // written to their config. A name that is not a bare TOML key would need quoting inside a
        // dotted `-c` path, which the flag does not document; such a server is left as it is.
        // The app's own servers, for this run only — prefixed `cf_`, their secrets in this
        // process's environment rather than on the command line. See `mcp_registry::codex_args`.
        let app_servers = crate::codemap::mcp::loadable(&inv.app_mcp, inv.read_only);
        if !app_servers.is_empty() {
            let (args, vars) = crate::mcp_registry::codex_args(&app_servers);
            cmd.args(args);
            for (name, value) in vars {
                cmd.env(name, value);
            }
        }
        // In every mode, read-only included: keeping a server out is always safe, and a read-only
        // turn is exactly when the caller lists every server — the sandbox confines the model's own
        // tools, not the programs its config starts (`-c mcp_servers={}` merges rather than empties,
        // so each one has to be switched off by name).
        //
        // A read-only run keeps every one of them out whether the caller listed them or not — the
        // names read from the user's `config.toml`, as Claude Code's `--strict-mcp-config` keeps
        // its run to the map — and the ChatGPT apps too (`features.apps`): Gmail, Drive, GitHub…
        // are tools that act outside the sandbox, and on this machine their schemas alone ran to
        // hundreds of thousands of characters a request.
        let declared = users_mcp_servers();
        let mut blocked: Vec<String> = inv.mcp_block.clone();
        if inv.read_only {
            for name in &declared {
                if !blocked.contains(name) {
                    blocked.push(name.clone());
                }
            }
            cmd.arg("-c").arg("features.apps=false");
        }
        // Only a server `config.toml` declares can be switched off by name. One a plugin brings
        // (`cua_repl`, `codex_app` from the ChatGPT app's bundle) has no table there, and
        // `-c mcp_servers.<it>.enabled=false` creates one with no command or url — which Codex
        // refuses outright: "Error loading config.toml: invalid transport", before any turn. Those
        // go with the plugins themselves, and so do they on every read-only run.
        let from_plugins = blocked.iter().any(|name| !declared.contains(name));
        if inv.read_only || from_plugins {
            cmd.arg("-c").arg("features.plugins=false");
        }
        for server in blocked.iter().filter(|name| declared.contains(name)) {
            if !server.is_empty() && server.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
                cmd.arg("-c").arg(format!("mcp_servers.{server}.enabled=false"));
            }
        }
        cmd.args(subagent_args(inv.subagents.as_ref()));
        // Events as JSONL on stdout — the only place `codex exec` states what a turn spent. Without
        // it the run is unaccountable and Codex is simply missing from the usage screen, which is
        // what it was until this flag went in. [`interpret_output`] falls back to reading stdout as
        // the plain final message when nothing parses, so a build that drops or renames the flag
        // loses the token counts and keeps working.
        cmd.arg("--json");
        // The final message must satisfy this schema — `codex exec` takes it as a file. A run whose
        // file could not be written goes ahead without it; the caller parses leniently anyway.
        if let Some(schema) = inv.json_schema {
            if let Some(path) = inv.prompt_files.write("codex-schema", "json", schema) {
                cmd.arg("--output-schema").arg(path);
            }
        }
        // More working copies alongside `--cd` (verified on 0.155.0's `codex exec --help`).
        for dir in inv.extra_dirs {
            cmd.arg("--add-dir").arg(dir);
        }
        if let Some(dir) = inv.cwd {
            // `--cd` sets the workspace root the sandbox is scoped to, so it must be set even
            // though `current_dir` below already points there.
            cmd.arg("--cd").arg(dir);
            cmd.current_dir(dir);
            // Codex refuses to start outside a Git repository — "Not inside a trusted directory and
            // --skip-git-repo-check was not specified" — and exits 1 before the model is ever asked
            // anything. That guard is aimed at the case it was designed for: an agent given write
            // access to a directory with no version control has no undo, so Codex makes you say so
            // out loud. Every flow in this app but one hands it a working copy, where the check
            // passes unremarked.
            //
            // The exception is a repo-less chat, which runs in an empty scratch directory by
            // design. There the check is answering a question nobody asked: there is nothing to
            // lose an undo for, and the sandbox above is already `read-only`. So the flag goes in
            // only when the directory genuinely is not in a work tree — which keeps the guard doing
            // its job everywhere it has one, rather than switching it off globally and quietly
            // widening what a `workspace-write` run in an unversioned folder may do.
            if !in_git_work_tree(dir) {
                cmd.arg("--skip-git-repo-check");
            }
        }
        cmd
    }

    /// Codex has no flag for this — it is a config key, so it goes through the same `-c` override
    /// the approval policy already uses.
    ///
    /// **`max` is passed through, not folded into `xhigh`.** It used to be: Codex's own migration
    /// notes map a source `max` onto `xhigh`, and that read as authoritative. It is not — those
    /// notes are about translating *another* agent's scale, and Codex's own is longer. A real
    /// install settles it: `~/.codex/config.toml` accepts `model_reasoning_effort = "max"` at its
    /// root, and the desktop app enumerates `["none","minimal","low","medium","high","xhigh","max",
    /// "ultra"]` — `xhigh` and `max` are distinct levels with `max` above. Sending `xhigh` for our
    /// top step was quietly asking for one tier less than the user chose.
    ///
    /// `ultra` sits above `max` in that list and is deliberately not sent: it appears only in the
    /// desktop application's own enumeration, and this app's scale has nothing to map onto it.
    ///
    /// Worth knowing before changing this: `~/.codex/config.toml` may already carry a
    /// `model_reasoning_effort`, and a `-c` override beats it for this run only. That is why the
    /// app sends nothing at all unless a level was explicitly chosen — see [`AiInvocation::effort`].
    fn effort_args(&self, effort: &str) -> Vec<String> {
        vec!["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]
    }

    /// `codex exec -i <FILE>` hands an image to the model **as an image**, which is a different
    /// thing from asking it to read the file: this is the only engine here with real vision through
    /// a flag. Non-image attachments get nothing — they are named in the message and Codex reads
    /// them with its own file tool, like everywhere else.
    fn attachment_args(&self, attachments: &[crate::ai::AiAttachment]) -> Vec<String> {
        attachments
            .iter()
            .filter(|a| a.is_image)
            .flat_map(|a| ["-i".to_string(), a.path.clone()])
            .collect()
    }


    fn interpret(&self, success: bool, status_label: &str, stdout: &str, stderr: &str) -> Result<AiRun, String> {
        interpret_output(success, status_label, stdout, stderr)
    }

    /// `--sandbox read-only`, enforced by the operating system — verified against `codex exec
    /// --help` on 0.155.0.
    fn supports_extra_dirs(&self) -> bool {
        true
    }

    fn enforces_read_only(&self) -> bool {
        true
    }

    /// A turn that failed after working still closes with `turn.completed` (or reports usage on the
    /// way to failing), and that is what it spent.
    fn reported_usage(&self, stdout: &str, _stderr: &str) -> Option<AiUsage> {
        parse_events(stdout).and_then(|events| events.usage)
    }

    fn cached_models(&self) -> Option<Vec<String>> {
        read_models_cache(&codex_home()?)
    }

    /// Codex is the one engine that can answer this for real rather than by the shape of a name:
    /// the catalog it maintains for itself states each model's reasoning levels, and a model listed
    /// with none is a model the `-c model_reasoning_effort` override would be thrown away on.
    ///
    /// Falls back to the name rule when there is no catalog yet — a fresh install, before the CLI
    /// has ever run — rather than hiding a dial because a file has not been written.
    fn model_supports_effort(&self, model: &str) -> bool {
        if !self.supports_effort() {
            return false;
        }
        codex_home()
            .and_then(|home| cached_model_levels(&home, model))
            .map(|levels| !levels.is_empty())
            .unwrap_or_else(|| crate::ai::model_takes_effort(model))
    }

    /// Every model Codex lists today takes images, and `codex exec -i` hands them over as images —
    /// but the catalog says so per model, so a text-only one released later loses the attach
    /// button by itself. A slug the catalog does not know is given the benefit of the doubt.
    fn model_reads_images(&self, model: &str) -> bool {
        codex_home().and_then(|home| cached_model_sees_images(&home, model)).unwrap_or(true)
    }

    /// The catalog's levels for the model, in its order (weakest first); the neutral four for a
    /// slug it does not know — the same benefit of the doubt `model_supports_effort` gives.
    fn effort_levels(&self, model: &str) -> Vec<String> {
        if !self.model_supports_effort(model) {
            return Vec::new();
        }
        codex_home()
            .and_then(|home| cached_model_levels(&home, model))
            .filter(|levels| !levels.is_empty())
            .unwrap_or_else(crate::ai::effort::neutral)
    }

    /// The catalog's levels differ by model: `gpt-5.5` lists `low`…`xhigh`, the `gpt-6` family adds
    /// `max`. Our top step is `max`, which `gpt-5.5` would refuse — so it is sent as `xhigh`, that
    /// model's own top. A slug the catalog does not know gets the level as asked.
    fn effort_args_for(&self, effort: &str, model: &str) -> Vec<String> {
        let level = codex_home()
            .and_then(|home| cached_model_levels(&home, model))
            .and_then(|levels| crate::ai::fit_effort(effort, &levels))
            .unwrap_or_else(|| effort.to_string());
        self.effort_args(&level)
    }
}

/// Codex's state directory: the account's, when an engine bound to one is asking (see
/// `ai_accounts::with_account`); else `$CODEX_HOME` when set (the CLI's own override), else
/// `~/.codex`.
pub(crate) fn codex_home() -> Option<std::path::PathBuf> {
    if let Some(dir) = crate::ai_accounts::current_var("codex", "CODEX_HOME") {
        return Some(std::path::PathBuf::from(dir));
    }
    if let Some(dir) = std::env::var_os("CODEX_HOME") {
        return Some(std::path::PathBuf::from(dir));
    }
    Some(dirs::home_dir()?.join(".codex"))
}

/// Whether `dir` sits inside a Git work tree, answered by walking up for a `.git` entry.
///
/// Deliberately a filesystem walk rather than `git rev-parse --is-inside-work-tree`: this runs on
/// the way to building every Codex command, and paying for a subprocess — plus its failure modes,
/// on a machine where `git` may not be on the GUI app's `PATH` at all — to answer a question that
/// is four `exists()` calls would be a poor trade. A `.git` **file** counts as much as a directory,
/// because that is what a worktree and a submodule check out.
///
/// Being wrong is cheap in the direction that matters. A false negative adds
/// `--skip-git-repo-check` to a run that did not need it, which changes nothing. A false positive
/// omits it and Codex says so plainly, on stderr, before spending anything.
/// A text-only run: the ask and its stdin, answered by the model with none of the agent around it.
///
/// What `codex exec` sends with a four-word title when nothing is trimmed, measured on 0.163.0
/// against a local fake of the Responses API: 17.6k characters of Codex's own instructions, nine tool
/// schemas (17.8k: a shell, goals, sub-agents, web search…), the skills listing (2.5k) and the
/// environment block — 39.5k characters before the user's plugins and MCP servers, which a real
/// install adds on top. On the user's ChatGPT plan the same title cost **15,161 input tokens**
/// before and **3,877** after (2026-10-21, one real run each). Every key below is a config key, set
/// with `-c`, so a build that renames one ignores it rather than refusing the run the way an unknown
/// flag would:
///
/// - `model_instructions_file` replaces Codex's instructions with this run's own system prompt (the
///   task's, or [`crate::claude::TEXT_ONLY_SYSTEM_PROMPT`]); the `include_*` keys drop the blocks
///   written around them; the `features.*` keys drop the tools; `skills.*` the skills listing.
/// - `--ignore-user-config` keeps the user's `config.toml` out of the run — its MCP servers, plugins,
///   hooks and `notify` program (which here launches another app at every turn's end) — while
///   authentication still comes from `CODEX_HOME`. Not when that file names its own
///   `model_provider`: then it is how this CLI reaches a model at all, and only the keys above apply.
/// - An empty scratch directory as the workspace, read-only, and `--ephemeral`: nothing to read,
///   nothing to resume, no rollout written to the user's history for a commit message.
fn text_only_command(mut cmd: Command, inv: &AiInvocation) -> Command {
    let system = inv.system_prompt.filter(|sp| !sp.trim().is_empty()).unwrap_or(crate::claude::TEXT_ONLY_SYSTEM_PROMPT);
    if let Some(path) = inv.prompt_files.write("codex-instructions", "md", system) {
        cmd.arg("-c").arg(format!("model_instructions_file={}", toml_string(&path.to_string_lossy())));
    }
    for key in TEXT_ONLY_OFF {
        cmd.arg("-c").arg(format!("{key}=false"));
    }
    cmd.arg("-c").arg("web_search=\"disabled\"");
    if !user_config_names_a_provider() {
        cmd.arg("--ignore-user-config");
    }
    cmd.arg("--ephemeral");
    cmd.arg("--sandbox").arg("read-only");
    cmd.arg("-c").arg("approval_policy=\"never\"");
    cmd.arg("--json");
    if let Some(schema) = inv.json_schema {
        if let Some(path) = inv.prompt_files.write("codex-schema", "json", schema) {
            cmd.arg("--output-schema").arg(path);
        }
    }
    if let Some(dir) = inv.prompt_files.dir("codex-scratch") {
        cmd.arg("--cd").arg(&dir);
        cmd.current_dir(&dir);
    }
    cmd.arg("--skip-git-repo-check");
    cmd
}

/// The config keys a text-only run switches off — see [`text_only_command`].
const TEXT_ONLY_OFF: &[&str] = &[
    "include_permissions_instructions",
    "include_apps_instructions",
    "include_environment_context",
    "include_collaboration_mode_instructions",
    "features.shell_tool",
    "features.unified_exec",
    "features.view_image",
    "features.multi_agent",
    "features.goals",
    "features.standalone_web_search",
    "features.request_permissions_tool",
    "features.default_mode_request_user_input",
    "features.apps",
    "features.memories",
    "features.image_generation",
    "features.tool_suggest",
    "features.plugins",
    "skills.include_instructions",
    "skills.bundled.enabled",
];

/// The MCP servers the user's Codex config declares (`[mcp_servers.<name>]`), by name. Read from the
/// file rather than `codex mcp list`, which would be a second process before every run; a name that
/// is not a bare key is left to the caller's own list.
pub(crate) fn users_mcp_servers() -> Vec<String> {
    let Some(text) = codex_home().and_then(|h| std::fs::read_to_string(h.join("config.toml")).ok()) else { return Vec::new() };
    mcp_server_names(&text)
}

fn mcp_server_names(config: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for line in config.lines() {
        let Some(rest) = line.trim().strip_prefix("[mcp_servers.") else { continue };
        let name = rest.trim_end_matches(']').split('.').next().unwrap_or_default().trim().to_string();
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

/// A TOML basic string, for a `-c key=value` whose value is a path.
/// The chat turn's sub-agents as `-c` overrides, which `codex app-server` takes too (checked on
/// 0.175.0, 2026-12-10, by rendering the prompt with `codex debug prompt-input`):
///
/// - `agents.enabled=false` takes the whole `spawn_agent` tool group and its instructions away;
/// - `agents.max_concurrent_threads_per_session=N` leaves N sub-agents beside the main one (2 drew
///   «3 slots, including you»); the model reads it as slots, so it plans for them;
/// - `agents.default_subagent_model` is the model a sub-agent gets when its call names none. Codex
///   types it as a string. Checked live on 0.175.0 (2026-12-10, `codex exec`): main agent on
///   gpt-6.2-sol, a sub-agent spawned with no model ran on the gpt-6-luna set here (its rollout's
///   `model`, and its `parent_thread_id` the main thread's).
pub(crate) fn subagent_args(plan: Option<&crate::subagent_gate::Plan>) -> Vec<String> {
    let Some(plan) = plan else { return Vec::new() };
    if plan.off {
        return vec!["-c".into(), "agents.enabled=false".into()];
    }
    let mut args = Vec::new();
    if let Some(max) = plan.max {
        args.extend(["-c".to_string(), format!("agents.max_concurrent_threads_per_session={max}")]);
    }
    if let Some(model) = &plan.model {
        args.extend(["-c".to_string(), format!("agents.default_subagent_model={}", toml_string(model))]);
    }
    args
}

fn toml_string(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Whether the user's Codex config chooses its own `model_provider` (an OSS server, a gateway) —
/// the one thing `--ignore-user-config` cannot take away from a run without leaving it no model.
fn user_config_names_a_provider() -> bool {
    let Some(text) = codex_home().and_then(|h| std::fs::read_to_string(h.join("config.toml")).ok()) else { return false };
    names_a_provider(&text)
}

/// [`user_config_names_a_provider`] over the file's text: a top-level `model_provider` other than
/// OpenAI's own. Keys after the first `[table]` belong to that table.
fn names_a_provider(config: &str) -> bool {
    for line in config.lines() {
        let line = line.trim();
        if line.starts_with('[') {
            return false;
        }
        if let Some(value) = line.strip_prefix("model_provider").map(str::trim_start).and_then(|rest| rest.strip_prefix('=')) {
            let value = value.trim().trim_matches(|c| c == '"' || c == '\'');
            return !value.is_empty() && value != "openai";
        }
    }
    false
}

fn in_git_work_tree(dir: &str) -> bool {
    let mut cur = std::path::Path::new(dir);
    loop {
        if cur.join(".git").exists() {
            return true;
        }
        match cur.parent() {
            Some(parent) => cur = parent,
            None => return false,
        }
    }
}

/// The model catalog Codex refreshes into `models_cache.json`. Reading it is what keeps this
/// provider's picker current despite the CLI having no `models` subcommand: the CLI updates the
/// file itself, so a model shipped today shows up without an app release.
///
/// Only entries the CLI would itself display (`visibility: "list"`) are offered, ordered by the
/// catalog's own `priority` so the newest/most capable lands at the top rather than alphabetically.
fn read_models_cache(codex_home: &std::path::Path) -> Option<Vec<String>> {
    #[derive(serde::Deserialize)]
    struct Cache {
        #[serde(default)]
        models: Vec<Entry>,
    }
    #[derive(serde::Deserialize)]
    struct Entry {
        slug: String,
        #[serde(default)]
        visibility: String,
        #[serde(default)]
        priority: i64,
    }

    let raw = std::fs::read_to_string(codex_home.join("models_cache.json")).ok()?;
    let cache: Cache = serde_json::from_str(&raw).ok()?;
    let mut listed: Vec<Entry> = cache.models.into_iter().filter(|m| m.visibility == "list").collect();
    listed.sort_by_key(|m| m.priority);
    let slugs: Vec<String> = listed.into_iter().map(|m| m.slug).collect();
    // An empty catalog is indistinguishable from "no catalog" for the caller's purposes, and
    // `None` lets the frontend fall back to its curated list instead of showing nothing.
    (!slugs.is_empty()).then_some(slugs)
}

/// One model's entry in the catalog, as it stands.
///
/// `None` when the question cannot be answered here — no cache file, unparseable, or a slug the
/// catalog has never heard of — which is different from "no", and the callers treat it that way.
/// The slug is matched exactly: Codex's own `--model` takes exactly these strings, so anything else
/// the user typed is a model this catalog cannot speak for.
fn catalog_entry(codex_home: &std::path::Path, model: &str) -> Option<serde_json::Value> {
    let wanted = model.trim();
    if wanted.is_empty() {
        return None;
    }
    let raw = std::fs::read_to_string(codex_home.join("models_cache.json")).ok()?;
    let mut cache: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let models = cache.get_mut("models")?.as_array_mut()?;
    let at = models.iter().position(|entry| entry.get("slug").and_then(serde_json::Value::as_str) == Some(wanted))?;
    Some(models.swap_remove(at))
}

/// The reasoning levels the catalog lists for this model, weakest first as the catalog orders them
/// — empty for a model that takes none, `None` for one the catalog cannot speak for.
fn cached_model_levels(codex_home: &std::path::Path, model: &str) -> Option<Vec<String>> {
    let entry = catalog_entry(codex_home, model)?;
    let levels = entry.get("supported_reasoning_levels").and_then(serde_json::Value::as_array);
    // Each level is `{"effort": "low", "description": …}`; a bare string is read the same.
    Some(
        levels
            .into_iter()
            .flatten()
            .filter_map(|level| level.get("effort").unwrap_or(level).as_str())
            .map(str::to_string)
            .collect(),
    )
}

/// Whether the catalog says this model takes images — `input_modalities: ["text", "image"]` on every
/// model of codex-cli 0.155. `None` for a slug it does not know, or an entry that does not say.
fn cached_model_sees_images(codex_home: &std::path::Path, model: &str) -> Option<bool> {
    let entry = catalog_entry(codex_home, model)?;
    let modalities = entry.get("input_modalities")?.as_array()?;
    Some(modalities.iter().any(|modality| modality.as_str() == Some("image")))
}

/// Pulls the rollout id out of `codex exec`'s stderr preamble, which prints one `key: value` per
/// line — the id being `session id: 019ce7d6-5962-7f21-9f20-95ebe6504c32`. Matched leniently
/// (either spelling, any case) because this is a human-readable banner, not a committed format;
/// `None` when it isn't there, which costs continuity but never resumes the wrong rollout.
fn session_id_from_preamble(stderr: &str) -> Option<String> {
    stderr.lines().find_map(|line| {
        let line = line.trim();
        let lower = line.to_ascii_lowercase();
        let rest = ["session id:", "session_id:"]
            .iter()
            .find_map(|key| lower.starts_with(key).then(|| &line[key.len()..]))?;
        let id = rest.trim();
        (!id.is_empty()).then(|| id.to_string())
    })
}

/// The model `codex exec` announced it was going to use, from the same banner.
///
/// Worth reading even though this engine reports no tokens: with a blank `codex_model` setting the
/// CLI picks for itself, and without this the usage meter files the run under an empty model — a
/// row that reads as "unknown" next to the ones that name themselves. `model: gpt-5.3-codex` is
/// printed on every run, so the answer is there for free.
fn model_from_preamble(stderr: &str) -> Option<String> {
    stderr.lines().find_map(|line| {
        let line = line.trim();
        let rest = line.to_ascii_lowercase().starts_with("model:").then(|| &line["model:".len()..])?;
        let model = rest.trim();
        (!model.is_empty()).then(|| model.to_string())
    })
}

/// `codex exec` puts the agent's final message on stdout and its progress log on stderr, so the
/// reply is just stdout. Mirrors the other engines' error/quota contract.
fn interpret_output(success: bool, status_label: &str, stdout: &str, stderr: &str) -> Result<AiRun, String> {
    if !success {
        // With `--json` stdout is the whole run — every command and every file it read — so it is
        // read for a limit only through its failure event. Matching the raw stream made any run that
        // had read text about limits (this repository has plenty) a "limit", and its notice printed
        // the entire event stream as the provider's words.
        let events = parse_events(stdout);
        let failure = events.as_ref().and_then(|events| events.error.clone());
        if quota_signal(stderr) {
            return Err(format!("{QUOTA_MARKER}{}", stderr.trim()));
        }
        if let Some(reason) = failure.as_deref().filter(|reason| quota_signal(reason)) {
            return Err(format!("{QUOTA_MARKER}{reason}"));
        }
        if events.is_none() && quota_signal(stdout) {
            return Err(format!("{QUOTA_MARKER}{}", stdout.trim()));
        }
        // With `--json` the reason a turn failed is an event on stdout, and stderr holds only the
        // banner `codex exec` prints when stdin is piped. Taking stderr first showed that banner —
        // "Reading additional input from stdin..." — as the error, and hid the server's answer (a
        // model this CLI version may not use, say) one stream over.
        let stderr = without_stdin_banner(stderr);
        // An event stream is never the detail: it is the run, not a reason.
        let raw = if events.is_some() { "" } else { stdout.trim() };
        let detail = [failure.as_deref().unwrap_or(""), stderr.trim(), raw]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("sin salida en stdout ni stderr");
        return Err(format!("codex exited with an error ({status_label}): {detail}"));
    }

    // `--json` turns stdout into an event stream, so the reply is assembled from it. A stdout that
    // parses as no events at all is taken verbatim, which is both the pre-`--json` behaviour and
    // the safety net if the flag ever stops being accepted.
    let events = parse_events(stdout);
    let text = match &events {
        Some(events) => events.message.trim().to_string(),
        None => stdout.trim().to_string(),
    };

    if text.is_empty() {
        let err = stderr.trim();
        return Err(if err.is_empty() {
            "codex produced no output".to_string()
        } else {
            err.to_string()
        });
    }
    if refusal_reply(&text, events.as_ref().and_then(|events| events.usage.as_ref()).map(|usage| usage.output_tokens)) {
        return Err(format!("{QUOTA_MARKER}{text}"));
    }
    Ok(AiRun {
        text,
        session_id: session_id_from_preamble(stderr).or_else(|| events.as_ref().and_then(|events| events.thread.clone())),
        model: model_from_preamble(stderr),
        // Tokens, never a price: a ChatGPT plan is a flat fee, so the run genuinely has no dollar
        // figure to report and the meter shows it as "no price" rather than as free.
        usage: events.and_then(|events| events.usage),
        // `None`: this app does not read this CLI's output step by step, so it has no
        // figure for the *final* prompt — only a cumulative total, which is a bill and not a
        // gauge. The chat's context meter estimates instead, and says so.
        context_tokens: None,
        compaction: None,
    })
}

/// What one `codex exec --json` run said: the agent's reply, what it spent, and why it failed.
struct CodexEvents {
    message: String,
    usage: Option<AiUsage>,
    /// The last `turn.failed` reason, else the last `error` event's — already unwrapped from the
    /// API's JSON envelope when it arrived in one.
    error: Option<String>,
    /// `thread.started`'s id — the session the next turn resumes.
    thread: Option<String>,
}

/// `stderr` without the line `codex exec` prints whenever its stdin is piped, which is every run
/// here: it says nothing about why one failed.
fn without_stdin_banner(stderr: &str) -> String {
    stderr
        .lines()
        .filter(|line| !line.trim().starts_with("Reading additional input from stdin"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// An error event's message as a person reads it. The API's own errors arrive as JSON text inside
/// the message (`{"type":"error","status":400,"error":{"message":"…"}}`); the sentence is the inner
/// `message`.
fn error_text(message: &str) -> String {
    let trimmed = message.trim();
    serde_json::from_str::<serde_json::Value>(trimmed)
        .ok()
        .and_then(|value| {
            value
                .pointer("/error/message")
                .or_else(|| value.get("message"))
                .and_then(|m| m.as_str())
                .map(str::to_string)
        })
        .filter(|text| !text.trim().is_empty())
        .unwrap_or_else(|| trimmed.to_string())
}

/// Reads the JSONL event stream.
///
/// `None` means stdout held no events at all — not that it held none of interest — so the caller
/// can tell "this is an old-style plain-text reply" apart from "this run said nothing".
///
/// Only two event types are read, and unknown ones are skipped rather than treated as an error:
/// `item.completed` carrying an `agent_message` (the reply, joined when a turn produces several)
/// and `turn.completed` (the tokens). Everything else Codex emits — thread and turn starts, tool
/// calls, reasoning — is progress, not output.
fn parse_events(stdout: &str) -> Option<CodexEvents> {
    let mut saw_event = false;
    let mut message = String::new();
    let mut usage = None;
    let mut failed: Option<String> = None;
    let mut error: Option<String> = None;
    let mut thread: Option<String> = None;

    for line in stdout.lines() {
        let line = line.trim();
        if !line.starts_with('{') {
            continue;
        }
        let Ok(event) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let Some(kind) = event.get("type").and_then(|t| t.as_str()) else { continue };
        saw_event = true;

        match kind {
            // The session to resume: `codex exec --json` prints no banner with it on stderr any
            // more (0.172), so this is the only place it is said.
            "thread.started" => {
                if let Some(id) = event.get("thread_id").and_then(|t| t.as_str()).filter(|id| !id.is_empty()) {
                    thread = Some(id.to_string());
                }
            }
            "item.completed" => {
                let item = event.get("item");
                let is_message =
                    item.and_then(|i| i.get("type")).and_then(|t| t.as_str()) == Some("agent_message");
                if let (true, Some(text)) =
                    (is_message, item.and_then(|i| i.get("text")).and_then(|t| t.as_str()))
                {
                    if !message.is_empty() {
                        message.push_str("\n\n");
                    }
                    message.push_str(text);
                }
            }
            // Last one wins: a resumed rollout can report more than one turn, and the reply being
            // returned belongs to the final one.
            "turn.completed" => {
                if let Some(reported) = event.get("usage") {
                    usage = parse_usage(reported);
                }
            }
            // An `item.completed` of type `error` is a warning the run went on past ("model metadata
            // not found"), so only these two say why it stopped — `turn.failed` the more precisely.
            "turn.failed" => {
                if let Some(text) = event.pointer("/error/message").and_then(|m| m.as_str()) {
                    failed = Some(error_text(text));
                }
            }
            "error" => {
                if let Some(text) = event.get("message").and_then(|m| m.as_str()) {
                    error = Some(error_text(text));
                }
            }
            _ => {}
        }
    }

    saw_event.then_some(CodexEvents { message, usage, error: failed.or(error), thread })
}

/// One `turn.completed` usage object in this app's terms.
///
/// The subtraction is the part that matters: Codex reports `input_tokens` **inclusive** of
/// `cached_input_tokens` (a second run of the same prompt came back as 12,975 input of which 12,672
/// cached — not 12,975 *plus* 12,672), so recording both as given would count the cached prompt
/// twice and make a cheap warm run look like the most expensive of the day. `reasoning_output_tokens`
/// is likewise already part of `output_tokens` and is deliberately not added.
fn parse_usage(reported: &serde_json::Value) -> Option<AiUsage> {
    let field = |name: &str| reported.get(name).and_then(|v| v.as_i64()).unwrap_or(0);

    let cached = field("cached_input_tokens");
    let usage = AiUsage {
        input_tokens: (field("input_tokens") - cached).max(0),
        output_tokens: field("output_tokens"),
        cache_read_tokens: cached,
        cache_write_tokens: field("cache_write_input_tokens"),
        cost_usd: None,
    };
    (!usage.is_empty()).then_some(usage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turns_sub_agents_become_config_overrides() {
        use crate::subagent_gate::Plan;
        assert!(subagent_args(None).is_empty());
        assert_eq!(subagent_args(Some(&Plan { off: true, max: Some(2), model: Some("m".into()) })), ["-c", "agents.enabled=false"]);
        assert_eq!(
            subagent_args(Some(&Plan { off: false, max: Some(2), model: Some("gpt-6.2-luna".into()) })),
            ["-c", "agents.max_concurrent_threads_per_session=2", "-c", "agents.default_subagent_model=\"gpt-6.2-luna\""]
        );
    }

    /// A text-only turn switches Codex's own servers off by name — its sandbox does not reach the
    /// programs its config starts — and a name that is not a bare TOML key is left alone.
    #[test]
    fn subagent_defaults_are_native_codex_overrides() {
        const MODEL: &str = "gpt-6.2-sol";
        const LIMIT: &str = "3";
        const INVALID_MODEL: &str = "value\"\ncommand";
        let model = format!("{NATIVE_SUBAGENT_MODEL}=\"{MODEL}\"");
        let limit = format!("{NATIVE_SUBAGENT_MAX}={LIMIT}");
        let args = subagent_overrides(Some(MODEL), Some(LIMIT));
        assert_eq!(args, [CONFIG_ARG, &model, CONFIG_ARG, &limit]);
        assert!(subagent_overrides(Some(INVALID_MODEL), None).is_empty());
    }

    #[test]
    fn a_read_only_turn_switches_the_users_servers_off() {
        let mut inv = AiInvocation::new("hola", "");
        inv.read_only = true;
        inv.mcp_block = vec!["cua_repl".into(), "bad name".into()];
        let args: Vec<String> = CodexEngine
            .build_command("codex", &inv)
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(!args.iter().any(|a| a.contains("bad name")), "{args:?}");
        // Not in `config.toml` (a plugin's): never named — Codex refuses a table with no transport —
        // and the plugins go instead.
        if !users_mcp_servers().iter().any(|n| n == "cua_repl") {
            assert!(!args.iter().any(|a| a.contains("cua_repl")), "{args:?}");
        }
        assert!(args.iter().any(|a| a == "features.plugins=false"), "{args:?}");
    }

    /// Captured verbatim from `codex exec --json` on 0.147.0.
    const EVENTS: &str = concat!(
        r#"{"type":"thread.started","thread_id":"th_1"}"#,
        "\n",
        r#"{"type":"turn.started"}"#,
        "\n",
        r#"{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"PONG"}}"#,
        "\n",
        r#"{"type":"turn.completed","usage":{"input_tokens":12975,"cached_input_tokens":12672,"#,
        r#""cache_write_input_tokens":0,"output_tokens":30,"reasoning_output_tokens":22}}"#,
        "\n",
    );

    #[test]
    fn reads_the_reply_and_the_tokens_from_the_event_stream() {
        let run = interpret_output(true, "exit status: 0", EVENTS, "").unwrap();
        assert_eq!(run.text, "PONG");
        // The session comes from `thread.started`: with `--json` there is no banner to read it from.
        assert_eq!(run.session_id.as_deref(), Some("th_1"));

        let usage = run.usage.expect("codex now reports usage");
        // The cached prompt is counted once, not twice: 12975 reported input includes the 12672
        // served from cache, so only 303 of it was new.
        assert_eq!(usage.input_tokens, 303);
        assert_eq!(usage.cache_read_tokens, 12672);
        assert_eq!(usage.cache_write_tokens, 0);
        // `reasoning_output_tokens` is already inside `output_tokens` and is not added on top.
        assert_eq!(usage.output_tokens, 30);
        // A ChatGPT plan is a flat fee — no per-run price exists to report.
        assert!(usage.cost_usd.is_none());
    }

    /// The safety net: stdout that parses as no events is the old plain-text reply, and still works.
    #[test]
    fn plain_stdout_is_still_a_reply() {
        let run = interpret_output(true, "exit status: 0", "just the answer\n", "").unwrap();
        assert_eq!(run.text, "just the answer");
        assert!(run.usage.is_none());
    }

    /// A turn that emits events but no `agent_message` has produced no reply — that is an error,
    /// not an empty success, or the caller would file a blank answer as a good one.
    #[test]
    fn events_without_a_message_are_an_error() {
        let only_progress = concat!(r#"{"type":"turn.started"}"#, "\n", r#"{"type":"turn.completed"}"#, "\n");
        assert!(interpret_output(true, "exit status: 0", only_progress, "").is_err());
    }

    /// Several agent messages in one turn are joined rather than the last one silently winning.
    #[test]
    fn multiple_agent_messages_are_joined() {
        let two = concat!(
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"first"}}"#,
            "\n",
            r#"{"type":"item.completed","item":{"type":"agent_message","text":"second"}}"#,
            "\n",
        );
        let run = interpret_output(true, "exit status: 0", two, "").unwrap();
        assert_eq!(run.text, "first\n\nsecond");
    }

    /// The real `codex exec` stderr preamble — the only place the rollout id is reported when
    /// stdout is left as plain text.
    const PREAMBLE: &str = concat!(
        "OpenAI Codex v0.114.0 (research preview)\n",
        "--------\n",
        "workdir: /home/u/project\n",
        "model: gpt-5.3-codex\n",
        "provider: openai\n",
        "approval: never\n",
        "sandbox: read-only\n",
        "session id: 019ce7d6-5962-7f21-9f20-95ebe6504c32\n",
        "--------\n",
    );

    #[test]
    fn a_successful_run_returns_stdout_as_the_reply() {
        let run = interpret_output(true, "exit status: 0", "  feat: add thing  ", "thinking…").unwrap();
        assert_eq!(run.text, "feat: add thing");
    }

    /// What makes per-conversation resume possible: the id comes off the preamble, so the next turn
    /// can `codex exec resume <id>` instead of opening an unrelated rollout.
    #[test]
    fn captures_the_rollout_id_from_the_stderr_preamble() {
        let run = interpret_output(true, "exit status: 0", "done", PREAMBLE).unwrap();
        assert_eq!(run.session_id.as_deref(), Some("019ce7d6-5962-7f21-9f20-95ebe6504c32"));
    }

    /// The banner is also the only place a codex run says which model answered, which is what
    /// keeps it out of the usage meter's "unknown model" bucket when nothing was forced.
    #[test]
    fn captures_the_model_from_the_stderr_preamble() {
        let run = interpret_output(true, "exit status: 0", "done", PREAMBLE).unwrap();
        assert_eq!(run.model.as_deref(), Some("gpt-5.3-codex"));
    }

    #[test]
    fn reports_no_model_when_the_preamble_omits_it() {
        let run = interpret_output(true, "exit status: 0", "done", "OpenAI Codex v0.1\n").unwrap();
        assert_eq!(run.model, None);
    }

    /// A preamble without the id must report no session rather than a placeholder: `None` makes the
    /// next turn start fresh *with* the project context, which a sentinel silently suppressed.
    #[test]
    fn reports_no_session_when_the_preamble_omits_the_id() {
        let run = interpret_output(true, "exit status: 0", "done", "OpenAI Codex v0.1\nmodel: gpt\n").unwrap();
        assert_eq!(run.session_id, None);
    }

    /// Tolerated because the banner is human-readable prose, not a committed format.
    #[test]
    fn accepts_the_underscored_and_differently_cased_spellings() {
        assert_eq!(
            session_id_from_preamble("Session_ID:  abc-123  ").as_deref(),
            Some("abc-123")
        );
        assert_eq!(session_id_from_preamble("session id:").as_deref(), None);
    }

    #[test]
    fn surfaces_the_failure_detail() {
        let err = interpret_output(false, "exit status: 1", "", "not logged in — run `codex login`").unwrap_err();
        assert_eq!(err, "codex exited with an error (exit status: 1): not logged in — run `codex login`");
    }

    /// What 0.155.0 printed for a model the account's client may not use: the reason is on stdout as
    /// events, and stderr holds only the piped-stdin banner — which used to be the whole message.
    #[test]
    fn a_failed_turn_says_why_rather_than_the_stdin_banner() {
        let stdout = concat!(
            r#"{"type":"thread.started","thread_id":"01a11900-c919-7923-bd5e-aef75cde6804"}"#, "\n",
            r#"{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `example-model` not found."}}"#, "\n",
            r#"{"type":"turn.started"}"#, "\n",
            r#"{"type":"error","message":"{\"type\":\"error\",\"status\":400,\"error\":{\"type\":\"invalid_request_error\",\"message\":\"The 'example-model' model is not supported.\"}}"}"#, "\n",
            r#"{"type":"turn.failed","error":{"message":"{\"type\":\"error\",\"status\":400,\"error\":{\"type\":\"invalid_request_error\",\"message\":\"The 'example-model' model is not supported.\"}}"}}"#, "\n",
        );
        let err = interpret_output(false, "exit status: 1", stdout, "Reading additional input from stdin...\n").unwrap_err();
        assert_eq!(err, "codex exited with an error (exit status: 1): The 'example-model' model is not supported.");
    }

    /// An error event in plain words is kept as written, and stderr still speaks when stdout has no
    /// events — once the banner is out of the way.
    #[test]
    fn error_text_unwraps_only_json() {
        assert_eq!(error_text("stream disconnected"), "stream disconnected");
        let err = interpret_output(false, "exit status: 1", "", "Reading additional input from stdin...\nauth expired").unwrap_err();
        assert_eq!(err, "codex exited with an error (exit status: 1): auth expired");
    }

    /// The limit notice carries the failure event's sentence, never the run's event stream.
    #[test]
    fn a_limit_in_the_event_stream_reports_only_its_reason() {
        let stdout = concat!(
            r#"{"type":"thread.started","thread_id":"t1"}"#, "\n",
            r#"{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"const x = 1;"}}"#, "\n",
            r#"{"type":"turn.failed","error":{"message":"You've hit your usage limit. Try again in 3 hours."}}"#, "\n",
        );
        let err = interpret_output(false, "exit status: 1", stdout, "").unwrap_err();
        assert_eq!(err, format!("{QUOTA_MARKER}You've hit your usage limit. Try again in 3 hours."));
    }

    /// A file the run read that talks about limits is not the provider refusing.
    #[test]
    fn limit_words_in_tool_output_are_not_a_limit() {
        let stdout = concat!(
            r#"{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"\"You've hit your usage limit\""}}"#, "\n",
            r#"{"type":"turn.failed","error":{"message":"stream disconnected"}}"#, "\n",
        );
        let err = interpret_output(false, "exit status: 1", stdout, "").unwrap_err();
        assert_eq!(err, "codex exited with an error (exit status: 1): stream disconnected");
        let silent = r#"{"type":"item.completed","item":{"type":"command_execution","aggregated_output":"usage limit"}}"#;
        let err = interpret_output(false, "exit status: 1", silent, "").unwrap_err();
        assert_eq!(err, "codex exited with an error (exit status: 1): sin salida en stdout ni stderr");
    }

    #[test]
    fn a_plan_limit_message_gets_the_marker() {
        let err = interpret_output(false, "exit status: 1", "", "You've hit your usage limit").unwrap_err();
        assert!(err.starts_with(QUOTA_MARKER), "got {err}");
    }

    /// Read-only wins over an edit approval: the sandbox is what the guarantee rests on.
    #[test]
    fn a_read_only_run_keeps_the_read_only_sandbox() {
        let mut inv = AiInvocation::new("¿qué hace esto?", "");
        inv.auto_approve_edits = true;
        inv.read_only = true;
        let args: Vec<String> = CodexEngine
            .build_command("codex", &inv)
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert!(args.windows(2).any(|pair| pair == ["--sandbox", "read-only"]), "{args:?}");
    }

    /// «Completo» leaves the workspace sandbox — only for a run that may write. Plan mode (read-only)
    /// keeps the read-only sandbox whatever the composer said, and the default stays the workspace.
    #[test]
    fn full_access_leaves_the_sandbox_only_when_writing() {
        let sandbox = |write: bool, read_only: bool, full: bool| {
            let mut inv = AiInvocation::new("hazlo", "");
            inv.auto_approve_edits = write;
            inv.read_only = read_only;
            inv.full_access = full;
            let args: Vec<String> =
                CodexEngine.build_command("codex", &inv).as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
            let at = args.iter().position(|a| a == "--sandbox").expect("a sandbox");
            args[at + 1].clone()
        };
        assert_eq!(sandbox(true, false, true), "danger-full-access");
        assert_eq!(sandbox(true, false, false), "workspace-write");
        assert_eq!(sandbox(true, true, true), "read-only");
        assert_eq!(sandbox(false, false, true), "read-only");
    }

    #[test]
    fn a_text_only_run_brings_its_own_instructions_and_nothing_of_the_agent() {
        let mut inv = AiInvocation::new("Escribe un título", "la conversación");
        inv.text_only = true;
        inv.system_prompt = Some("Eres quien titula.");
        inv.app_mcp.push(crate::mcp_registry::LiveServer {
            name: "codeflow_map".into(),
            transport: "http".into(),
            command: String::new(),
            args: Vec::new(),
            env: Vec::new(),
            url: "http://127.0.0.1:1/mcp/code".into(),
            headers: Vec::new(),
        });
        let cmd = CodexEngine.build_command("codex", &inv);
        let args: Vec<String> = cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        let at = args.iter().position(|a| a.starts_with("model_instructions_file=")).expect("its own instructions");
        let path = args[at].trim_start_matches("model_instructions_file=").trim_matches('"').replace("\\\\", "\\");
        assert_eq!(std::fs::read_to_string(path).unwrap(), "Eres quien titula.");
        for off in ["features.shell_tool=false", "features.plugins=false", "skills.include_instructions=false", "include_environment_context=false"] {
            assert!(args.iter().any(|a| a == off), "{off}: {args:?}");
        }
        assert!(args.windows(2).any(|pair| pair == ["--sandbox", "read-only"]), "{args:?}");
        assert!(args.iter().any(|a| a == "--ephemeral") && args.iter().any(|a| a == "--skip-git-repo-check"), "{args:?}");
        assert!(!args.iter().any(|a| a.contains("mcp_servers.")), "no MCP server, the app's included: {args:?}");
        // Said once, in the instructions — not again at the head of the brief.
        let brief = CodexEngine.stdin_payload(&inv);
        assert!(!brief.contains("Eres quien titula.") && brief.contains("Escribe un título") && brief.contains("la conversación"), "{brief}");
        // Its workspace is an empty folder of its own, not wherever the app happened to start.
        let cwd = cmd.as_std().get_current_dir().expect("a scratch directory");
        assert_eq!(std::fs::read_dir(cwd).unwrap().count(), 0);
    }

    #[test]
    fn the_users_servers_are_read_from_their_config_by_name() {
        let config = "model = \"x\"\n[mcp_servers.node_repl]\ncommand = \"n\"\n[mcp_servers.node_repl.env]\nA = \"1\"\n[mcp_servers.computer-use]\nenabled = false\n";
        assert_eq!(mcp_server_names(config), vec!["node_repl".to_string(), "computer-use".to_string()]);
    }

    #[test]
    fn only_a_provider_of_the_users_own_keeps_their_config_in_a_text_only_run() {
        assert!(!names_a_provider("model = \"gpt-5.6\"\n[mcp_servers.x]\nmodel_provider = \"x\"\n"));
        assert!(!names_a_provider("model_provider = \"openai\"\n"));
        assert!(names_a_provider("model = \"qwen3\"\nmodel_provider = \"ollama\"\n"));
        assert!(names_a_provider("model_provider='azure'\n"));
    }

    #[test]
    fn a_failed_turn_still_reports_what_it_spent() {
        let usage = CodexEngine.reported_usage(EVENTS, "").expect("turn.completed carries usage");
        assert_eq!(usage.output_tokens, 30);
        assert!(CodexEngine.reported_usage("not json", "").is_none());
    }

    #[test]
    fn progress_on_stderr_is_not_mistaken_for_an_error_on_a_clean_exit() {
        let run = interpret_output(true, "exit status: 0", "done", "[2026] running…").unwrap();
        assert_eq!(run.text, "done");
    }

    /// Self-cleaning scratch directory, optionally seeded with a `models_cache.json`.
    struct CacheDir(std::path::PathBuf);

    impl CacheDir {
        fn new(json: Option<&str>) -> Self {
            let path = std::env::temp_dir().join(format!("codeflow-codex-test-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).expect("create temp dir");
            if let Some(json) = json {
                std::fs::write(path.join("models_cache.json"), json).expect("write cache");
            }
            CacheDir(path)
        }
    }

    impl Drop for CacheDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reads_the_catalog_newest_first_and_skips_hidden_entries() {
        let dir = CacheDir::new(Some(
            r#"{"models":[
                {"slug":"gpt-5.5","visibility":"list","priority":7},
                {"slug":"gpt-5.6-sol","visibility":"list","priority":1},
                {"slug":"internal-only","visibility":"hidden","priority":2}
            ]}"#,
        ));
        assert_eq!(
            read_models_cache(&dir.0),
            Some(vec!["gpt-5.6-sol".to_string(), "gpt-5.5".to_string()])
        );
    }

    #[test]
    fn no_catalog_falls_back_rather_than_reporting_an_empty_list() {
        assert_eq!(read_models_cache(&CacheDir::new(None).0), None);
        let nothing_listed = CacheDir::new(Some(r#"{"models":[{"slug":"x","visibility":"hidden"}]}"#));
        assert_eq!(read_models_cache(&nothing_listed.0), None);
    }

    /// The shape of the real catalog (codex-cli 0.155): levels differ by model, and `gpt-5.5` has no
    /// `max` — the step this app sends for its top level.
    #[test]
    fn each_model_is_asked_at_a_level_it_has() {
        let dir = CacheDir::new(Some(
            r#"{"models":[
                {"slug":"gpt-5.5","supported_reasoning_levels":[{"effort":"low"},{"effort":"medium"},{"effort":"high"},{"effort":"xhigh"}]},
                {"slug":"gpt-6-luna","supported_reasoning_levels":[{"effort":"low"},{"effort":"medium"},{"effort":"high"},{"effort":"xhigh"},{"effort":"max"}]},
                {"slug":"plain","supported_reasoning_levels":[]}
            ]}"#,
        ));
        let levels = |slug: &str| cached_model_levels(&dir.0, slug);
        assert_eq!(crate::ai::fit_effort("max", &levels("gpt-5.5").unwrap()).as_deref(), Some("xhigh"));
        assert_eq!(crate::ai::fit_effort("max", &levels("gpt-6-luna").unwrap()).as_deref(), Some("max"));
        assert_eq!(levels("plain"), Some(Vec::new()), "listed with none: takes no level");
        assert_eq!(levels("unknown-slug"), None, "not in the catalog: unanswerable, not \"none\"");
    }

    #[test]
    fn the_catalog_says_which_models_take_images() {
        let dir = CacheDir::new(Some(
            r#"{"models":[
                {"slug":"gpt-5.5","input_modalities":["text","image"]},
                {"slug":"text-only","input_modalities":["text"]},
                {"slug":"silent"}
            ]}"#,
        ));
        assert_eq!(cached_model_sees_images(&dir.0, "gpt-5.5"), Some(true));
        assert_eq!(cached_model_sees_images(&dir.0, "text-only"), Some(false));
        assert_eq!(cached_model_sees_images(&dir.0, "silent"), None);
        assert_eq!(cached_model_sees_images(&dir.0, "unknown"), None);
    }
}
