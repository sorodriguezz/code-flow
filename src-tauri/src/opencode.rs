//! The opencode CLI engine — **skeleton**.
//!
//! [opencode](https://opencode.ai) is an open-source, provider-agnostic terminal coding agent.
//! Unlike [`crate::claude`]/[`crate::gemini`] it isn't tied to one vendor's login: the user
//! configures whatever providers they want *inside opencode* (Anthropic, OpenAI, local models, …)
//! and CodeFlow just drives its headless `run` subcommand — which is why a model here is addressed
//! as `provider/model` (e.g. `anthropic/claude-sonnet-4-5`) rather than a bare model id.
//!
//! The flags were verified against the installed CLI (`opencode run --help`) and a live free-model
//! run. Three things differ structurally from the Claude engine and shape [`OpenCodeEngine::build_command`]:
//!   1. **No stdin.** `opencode run` does not read piped stdin (unlike `claude -p`).
//!   2. **No `--system-prompt` flag.** System instructions have to travel with the prompt.
//!   3. **Windows `.cmd` shim can't take newline args.** When opencode is installed via npm the
//!      binary is `opencode.cmd`, which `std::process` runs through `cmd.exe` — and cmd.exe rejects
//!      any argument containing a newline ("batch file arguments are invalid"). Our system prompts
//!      and review templates are multi-line, and the diff can exceed argv length limits anyway.
//!
//! So instead of passing the prompt as argv, we write the **entire** prompt (system + ask + data)
//! to a temp file, attach it with `--file`, and pass only a short, single-line, ASCII pointer
//! message. That sidesteps all three constraints at once. Verified: opencode feeds `--file` content
//! to the model, and the message must precede `--file` (a variadic flag that would otherwise eat
//! it). The file is private and deleted when the run ends — see `crate::ai_prompt_files`.
//!
//! **Read-only is a request here, not a guarantee.** `opencode run` has no tool allow-list flag,
//! and its permissions come from the user's own config, which this app neither reads nor narrows.
//! The one lever it holds is not passing `--dangerously-skip-permissions`, which a read-only run
//! never gets. opencode's `plan` agent (`--agent plan`) was the candidate for
//! more, but no opencode is installed where this was written to read its `--help` from, and a
//! wrong flag here fails every run (see below) — so [`AiEngine::enforces_read_only`] stays false and
//! the UI says as much instead.
//!
//! **Sessions.** Runs use `--format json`, which is what makes per-conversation resume possible:
//! the real session id (`ses_…`) rides on every emitted event as `sessionID`, so
//! [`OpenCodeEngine::interpret`] can hand it back and the next turn resumes *that* session with
//! `--session <id>`. This replaces an
//! earlier `--continue`, which resolves to "the first root session opencode lists" — global to the
//! CLI, not scoped to the conversation — so two chats open on the same project would silently
//! answer each other's context. Note `--session <id>` hard-fails ("Session not found", exit 1) on
//! an id opencode no longer has, which is deliberate: a loud error beats the wrong context.
//!
//! Verified against opencode 1.18.7 (`opencode run --help` for the flags, a live run for the event
//! shape), and re-verified on **1.15.7**, where the permission flag had a different name — see
//! [`OpenCodeEngine::build_command`]. Flags move between releases here more than on the other
//! engines, and a wrong one is not ignored: `opencode run` is strict, so it answers with its own
//! help text on stdout and exit 1, which the app then reports verbatim as the engine's error.
//! Pinned against the CLI's own `run.ts`, which emits every event as
//! `{type, timestamp, sessionID, ...data}` — one JSON object per line on stdout. The events this
//! module reads are `text` (a completed assistant text part, in `part.text`) and `error`.

use serde::Deserialize;
use tokio::process::Command;

use crate::ai::{quota_signal, refusal_reply, AiEngine, AiInvocation, AiRun, AiUsage, QUOTA_MARKER};

/// opencode addresses models as `provider/model`; leaving the commit model empty lets opencode use
/// whatever default the user configured instead of forcing a provider they might not have set up.
const COMMIT_MESSAGE_MODEL: &str = "";

const DEFAULT_BINARY: &str = "opencode";

/// What to add to a request OpenCode refused as «pay-as-you-go»: which model was asked for and
/// which ones the Go plan covers.
///
/// OpenCode sells the same models under two providers: `opencode-go/…` is the Go subscription and
/// `opencode/…` is charged per request against a balance. An agent set to `opencode/glm-5.3` on a Go
/// plan fails every turn with «Insufficient balance… OpenCode Go covers only requests to the
/// OpenCode Go provider», which reads as a quota used up — with 1% of the plan spent (2026-11-30).
/// `None` for any other refusal.
pub(crate) fn pay_as_you_go_hint(error: &str, model: Option<&str>) -> Option<String> {
    let lower = error.to_lowercase();
    if !lower.contains("pay-as-you-go") && !lower.contains("opencode go covers only") {
        return None;
    }
    let covered = "La suscripción OpenCode Go solo cubre los modelos que empiezan con «opencode-go/»";
    Some(match model.map(str::trim).filter(|model| !model.is_empty()) {
        None => format!("No había un modelo elegido, así que OpenCode usó el suyo por defecto, que se cobra por uso y no tiene saldo. {covered}: elige uno de esos en el agente."),
        Some(model) if model.starts_with("opencode-go/") => format!(
            "El modelo pedido fue «{model}», que sí es de Go: lo que OpenCode cobró por uso fue una petición suya aparte (titula cada sesión con su «small_model»). Define `small_model` con un modelo «opencode-go/…» en la configuración de OpenCode."
        ),
        Some(model) => format!(
            "El modelo «{model}» no es de OpenCode Go: se cobra por uso y esa cuenta no tiene saldo. {covered}: elige uno de esos en el agente (y en su «Modelo en las llamadas», si tiene uno)."
        ),
    })
}

pub struct OpenCodeEngine;

impl AiEngine for OpenCodeEngine {
    /// `opencode acp` (2.4.1, verified 2026-11-24): its cost per turn rides on `usage_update`, and a
    /// quota refusal comes back structured (`provider.quota`). See `crate::acp`.
    fn acp_args(&self, _sandbox: bool) -> Option<Vec<String>> {
        Some(vec!["acp".into()])
    }

    /// Measured on 2.4.3 (2026-12-01): with the config opencode ships, `opencode acp` asks its
    /// client for **nothing** — a «read-only» turn created files with `write` and with the shell,
    /// unasked. And where the user's config does ask, a refusal ends the whole turn
    /// (`stopReason: cancelled`), while a `deny` rule answers the model «Permission denied» and the
    /// turn goes on. So a read-only turn runs as [`READ_ONLY_AGENT`], a primary agent the session
    /// is switched to: what writes is denied by rule, and the shell lines that only look are asked
    /// of the app, which lets them through (`chat_exec::only_looks`).
    fn acp_session(&self, inv: &AiInvocation<'_>) -> crate::ai::AcpSession {
        let own_modes = vec![READ_ONLY_AGENT.to_string(), TEXT_AGENT.to_string()];
        // A text-only turn (HDP holding a turn, a title, Codi) runs as [`TEXT_AGENT`], every tool
        // denied by rule — not as the agent opencode ships with. Measured on 2.4.6 (2026-12-09,
        // `opencode acp` against a local fake of the model API): without it, the turn in its empty
        // folder wrote into the repository through the shell by absolute path, asking nothing; with
        // it, no tool is offered and a forced call fails. The mode is required: a server that does
        // not take it ends the turn (`acp::turn`), it does not run with the full agent.
        if inv.text_only {
            return match run_config(inv) {
                Some(config) => crate::ai::AcpSession {
                    env: vec![("OPENCODE_CONFIG_CONTENT".into(), config)],
                    mode: Some(TEXT_AGENT.into()),
                    own_modes,
                    note: None,
                },
                None => crate::ai::AcpSession { mode: Some(TEXT_AGENT.into()), own_modes, ..Default::default() },
            };
        }
        if !inv.read_only {
            // A server started with other variables is another server (`acp::run`), so a
            // conversation's sub-agent choice gets its own and the rest keep the shared one.
            // Its edits asked of the app, which lets through the ones inside the turn's repositories
            // and refuses the rest (`acp::edit_outside`): opencode asks for nothing by itself.
            let config = asking_for_edits(with_subagents(None, inv));
            return crate::ai::AcpSession { env: vec![("OPENCODE_CONFIG_CONTENT".to_string(), config)], own_modes, ..Default::default() };
        }
        match acp_read_only_config(inv) {
            Some(config) => crate::ai::AcpSession {
                env: vec![("OPENCODE_CONFIG_CONTENT".into(), config)],
                mode: Some(READ_ONLY_AGENT.into()),
                own_modes,
                note: Some(READ_ONLY_NOTE.into()),
            },
            None => crate::ai::AcpSession { own_modes, ..Default::default() },
        }
    }

    fn id(&self) -> &'static str {
        "opencode"
    }

    fn label(&self) -> &'static str {
        "opencode"
    }

    fn default_binary(&self) -> &'static str {
        DEFAULT_BINARY
    }

    fn commit_message_model(&self) -> &'static str {
        COMMIT_MESSAGE_MODEL
    }

    fn fix_tools(&self) -> Vec<String> {
        // opencode's built-in tool names. NOTE: `opencode run` has no tool-allowlist flag (see
        // build_command), so these aren't passed today — write access is all-or-nothing via
        // `--dangerously-skip-permissions`. Kept
        // for parity/documentation. TODO(verify).
        ["read", "edit", "write", "bash", "grep", "glob"].iter().map(|s| s.to_string()).collect()
    }

    fn build_command(&self, binary: &str, inv: &AiInvocation) -> Command {
        build_for(binary, inv, cli_major(binary))
    }

    /// opencode spells reasoning effort as a model *variant* — `--variant minimal|high|max`, in its
    /// own words "provider-specific reasoning effort". Only three of the four neutral levels have
    /// somewhere to go: `medium` is the absence of a variant, so it maps to no argument rather than
    /// to a guess, which leaves the model on whatever its own default is. That is the honest answer
    /// for a CLI that does not have a middle step.
    fn effort_args(&self, effort: &str) -> Vec<String> {
        // 2.x has no `--variant` (an unknown flag there). It takes one on the model instead —
        // `provider/model#variant` — but only a variant that model offers: `glm-5.3#minimal` ends
        // the run with «Variant unavailable» (2.4.3, 2026-11-30), and `run` has no way to ask which
        // ones there are. So a `run` on 2.x goes at the model's own level; turns go over ACP, where
        // the session lists its levels and the nearest one is chosen (`acp::configure`).
        if LAST_MAJOR.load(std::sync::atomic::Ordering::Relaxed) >= 2 {
            return Vec::new();
        }
        let Some(variant) = variant_of(effort) else { return Vec::new() };
        vec!["--variant".into(), variant.into()]
    }

    /// Overridden because the derivation above would answer "no": `medium` is deliberately the one
    /// level this engine maps to nothing, and that must not read as "cannot be asked at all".
    fn supports_effort(&self) -> bool {
        true
    }

    /// The levels an ACP session of this model listed (`thought_level`, recorded by
    /// [`record_levels`]), which is the only place opencode says them. Before the model's first
    /// session: 1.x's three variants, or on 2.x the neutral four, which the session fits on arrival.
    fn effort_levels(&self, model: &str) -> Vec<String> {
        if !self.model_supports_effort(model) {
            return Vec::new();
        }
        if let Some(levels) = learned_levels(model) {
            return levels;
        }
        if LAST_MAJOR.load(std::sync::atomic::Ordering::Relaxed) >= 2 {
            crate::ai::effort::neutral()
        } else {
            ["minimal", "high", "max"].iter().map(|level| level.to_string()).collect()
        }
    }

    /// `opencode run -f <path>` is this CLI's documented way to attach a file to a message, and it
    /// takes an array — so every attachment goes through it, images included. Whether the model
    /// then *sees* an image or reads its bytes depends on which model the user has opencode
    /// pointed at, which is why `acceptsImages` stays false for this provider on the UI side: the
    /// app cannot promise what it cannot check.
    fn attachment_args(&self, attachments: &[crate::ai::AiAttachment]) -> Vec<String> {
        attachments.iter().flat_map(|a| ["-f".to_string(), a.path.clone()]).collect()
    }


    fn interpret(&self, success: bool, status_label: &str, stdout: &str, stderr: &str) -> Result<AiRun, String> {
        interpret_output(success, status_label, stdout, stderr)
    }

    fn list_models_args(&self) -> Option<Vec<String>> {
        // `opencode models` prints every `provider/model` the user has configured, one per line —
        // exactly the shape [`crate::ai::list_models`] expects.
        Some(vec!["models".to_string()])
    }

    /// Only the `provider/model` lines: an update notice, a colour code or a first-run message on
    /// the same stdout would otherwise be offered as a model.
    fn parse_models(&self, stdout: &str) -> Vec<String> {
        parse_model_list(stdout)
    }

    /// opencode is the one engine here that accounts for a run **only after the fact**.
    ///
    /// Its `--format json` stream carries `step_start`, `text` and `error` and nothing else — no
    /// tokens, no cost — while `opencode export <session>` returns every message of the session
    /// with a `tokens` object on each assistant reply. `opencode stats` is no help: it is a
    /// human-formatted table of *lifetime* totals with no per-run figure in it.
    ///
    /// So the numbers cost a second process (~1.2s on 1.15.7), which is why this is a probe rather
    /// than part of `interpret`: it runs detached, once the reply is already back.
    fn usage_probe_args(&self, session_id: &str) -> Option<Vec<String>> {
        match session_id.trim().is_empty() {
            true => None,
            false => Some(vec!["export".to_string(), session_id.to_string()]),
        }
    }

    fn parse_usage_probe(&self, stdout: &str) -> Option<AiUsage> {
        parse_export(stdout)
    }
}

/// `opencode models` stdout as model ids: each line that is one `provider/model` token.
fn parse_model_list(stdout: &str) -> Vec<String> {
    crate::ai::strip_ansi(stdout)
        .lines()
        .map(str::trim)
        .filter(|line| {
            let mut parts = line.splitn(2, '/');
            let (Some(provider), Some(model)) = (parts.next(), parts.next()) else { return false };
            !provider.is_empty()
                && !model.is_empty()
                && !line.contains(char::is_whitespace)
                && provider.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        })
        .map(str::to_string)
        .collect()
}

/// The **last** assistant message of an exported session, as usage.
///
/// Last and not summed, because a resumed conversation exports every turn it has ever had and the
/// probe is asked about the one that just finished. Summing would re-count the whole history on
/// every turn, which on a ten-turn chat reports roughly fifty times what was spent.
fn parse_export(stdout: &str) -> Option<AiUsage> {
    // `opencode export` prints "Exporting session: <id>" before the JSON, so the payload starts at
    // the first brace rather than at the first byte.
    let start = stdout.find('{')?;
    let parsed: Export = serde_json::from_str(&stdout[start..]).ok()?;
    let (tokens, cost) = parsed
        .messages
        .into_iter()
        .filter_map(|message| match message.info.role.as_str() {
            "assistant" => message.info.tokens.map(|tokens| (tokens, message.info.cost)),
            _ => None,
        })
        .next_back()?;
    let usage = AiUsage {
        input_tokens: tokens.input,
        // Reasoning tokens are generated tokens; a meter that dropped them would under-report a
        // thinking model by most of what it did.
        output_tokens: tokens.output + tokens.reasoning,
        cache_read_tokens: tokens.cache.read,
        cache_write_tokens: tokens.cache.write,
        // opencode always writes a number here, so unlike the CLIs that stay silent this is a real
        // zero: a free model really did cost nothing.
        cost_usd: Some(cost),
    };
    match usage.is_empty() {
        true => None,
        false => Some(usage),
    }
}

#[derive(Deserialize)]
struct Export {
    #[serde(default)]
    messages: Vec<ExportMessage>,
}

#[derive(Deserialize)]
struct ExportMessage {
    info: ExportInfo,
}

#[derive(Deserialize)]
struct ExportInfo {
    #[serde(default)]
    role: String,
    #[serde(default)]
    cost: f64,
    #[serde(default)]
    tokens: Option<ExportTokens>,
}

#[derive(Default, Deserialize)]
struct ExportTokens {
    #[serde(default)]
    input: i64,
    #[serde(default)]
    output: i64,
    #[serde(default)]
    reasoning: i64,
    #[serde(default)]
    cache: ExportCache,
}

#[derive(Default, Deserialize)]
struct ExportCache {
    #[serde(default)]
    read: i64,
    #[serde(default)]
    write: i64,
}

/// Writes the combined prompt (system + ask + input) to a private, uniquely-named file so it can be
/// attached with `--file`. Returns the path, or `None` if the write failed — the run then proceeds
/// with only the pointer message (a degraded but non-crashing outcome; such writes ~never fail).
/// Deleted when the run ends — see `crate::ai_prompt_files`.
fn write_payload_file(inv: &AiInvocation, content: &str) -> Option<std::path::PathBuf> {
    inv.prompt_files.write("opencode", "txt", content)
}

/// The `OPENCODE_CONFIG_CONTENT` that hands this run the app's servers, or `None` when there are
/// none. Remote servers only: the one that reaches this engine is the repository map
/// (`mcp_registry::supports` offers it none of the user's). `oauth: false`, because the map's 401 to
/// a stale token is not an invitation to sign in.
///
/// A value the user set themselves is kept and the servers are added to it. One that is not a JSON
/// object (opencode also takes comments in it) is left alone, and the run goes without the map
/// rather than without the user's config.
///
/// Two more things ride in it, for the runs that must not have the whole agent:
///
/// - **Text-only** ([`AiInvocation::text_only`]): an agent of the app's own, [`TEXT_AGENT`], whose
///   `prompt` *replaces* opencode's provider prompt (`LLMRequestPrep.prepare` takes
///   `agent.prompt` over `go.provider(model)` on 1.18.35) and whose permissions deny every tool —
///   opencode drops a denied tool from what the model is offered. Measured against a local fake of
///   the Anthropic API on 1.18.35: a title cost 31,264 characters of request (9.6k of prompt, ten
///   tool schemas at 21.3k) plus a *second* model call to title the session.
/// - **Read-only**: [`READ_ONLY_AGENT`], which may read, search and fetch and nothing else —
///   `edit`, `bash` and `task` denied, `.env` files too (a headless run cannot answer opencode's
///   "ask" for them) — so the limit is opencode's permission system and not only the absence of
///   `--dangerously-skip-permissions`.
///
/// Either way the user's own MCP servers are switched off by name (`{"enabled": false}`, a shape
/// the config schema takes for any entry): a run with no tools has no use for them, and a
/// read-only one must not be handed a server that writes.
fn run_config(inv: &AiInvocation) -> Option<String> {
    let servers = if inv.text_only { Vec::new() } else { crate::codemap::mcp::loadable(&inv.app_mcp, inv.read_only) };
    let remote: Vec<_> = servers.iter().filter(|server| server.transport == "http").collect();
    if remote.is_empty() && !inv.text_only && !inv.read_only {
        return None;
    }
    let mut config = match std::env::var("OPENCODE_CONFIG_CONTENT") {
        Ok(text) if !text.trim().is_empty() => match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(value) if value.is_object() => value,
            _ => return None,
        },
        _ => serde_json::json!({}),
    };
    if !config["mcp"].is_object() {
        config["mcp"] = serde_json::json!({});
    }
    if inv.text_only || inv.read_only {
        for name in users_mcp_servers(inv.cwd) {
            config["mcp"][name.as_str()] = serde_json::json!({ "enabled": false });
        }
    }
    for server in remote {
        let headers: serde_json::Map<String, serde_json::Value> =
            server.headers.iter().map(|(name, value)| (name.clone(), value.clone().into())).collect();
        config["mcp"][server.name.as_str()] =
            serde_json::json!({ "type": "remote", "url": server.url, "headers": headers, "enabled": true, "oauth": false });
    }
    if inv.text_only || inv.read_only {
        if !config["agent"].is_object() {
            config["agent"] = serde_json::json!({});
        }
    }
    if inv.text_only {
        let prompt = inv.system_prompt.filter(|sp| !sp.trim().is_empty()).unwrap_or(crate::claude::TEXT_ONLY_SYSTEM_PROMPT);
        config["agent"][TEXT_AGENT] = serde_json::json!({
            "mode": "primary",
            "description": "CodeFlow: answers from what it is handed, with no tools",
            "prompt": prompt,
            "permission": { "*": "deny" },
        });
    } else if inv.read_only {
        config["agent"][READ_ONLY_AGENT] = read_only_agent(false);
    }
    Some(config.to_string())
}

/// `config` (or, with none, the user's own `OPENCODE_CONFIG_CONTENT`) with opencode's edits asked
/// of its ACP client — a turn that acts may change only the repositories it was given, and the app
/// can judge only what it is asked. A rule of the user's that already denies or asks, or that sets
/// edits by path, stands; only a blanket yes (or none) becomes a question.
fn asking_for_edits(config: Option<String>) -> String {
    let base = config.or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|text| !text.trim().is_empty())).unwrap_or_else(|| "{}".into());
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&base) else { return base };
    if !value.is_object() {
        return base;
    }
    let permission = value["permission"].take();
    value["permission"] = match permission {
        serde_json::Value::Object(map) => serde_json::Value::Object(map),
        serde_json::Value::String(all) => serde_json::json!({ "*": all }),
        _ => serde_json::json!({}),
    };
    let edit = &value["permission"]["edit"];
    let blanket_yes = edit.is_null() || edit.as_str() == Some("allow");
    if blanket_yes && value["permission"]["*"].as_str() != Some("deny") {
        value["permission"]["edit"] = "ask".into();
    }
    value.to_string()
}

/// `config` (or, with none, the user's own `OPENCODE_CONFIG_CONTENT`) with the chat turn's
/// sub-agents in it — `None` when the turn chose nothing and there was no config to begin with.
/// Checked on 2.5.1 (2026-12-10, `opencode debug agents` and an ACP session's tool list, no model):
///
/// - off: `permission.subagent: deny` takes the `subagent` tool (1.x's `task`) out of what the model
///   is offered;
/// - model: opencode has no default for all sub-agents, only each agent's `model`, so it goes on the
///   two it ships, `general` and `explore` — merged into what the user set for them. A sub-agent of
///   the user's own keeps its model, and a call that names one keeps it too.
///
/// There is no setting for how many run at once, so a limit is not offered for opencode at all.
/// A read-only or text-only turn denies every tool already, sub-agents included.
fn with_subagents(config: Option<String>, inv: &AiInvocation) -> Option<String> {
    let Some(plan) = inv.subagents.as_ref().filter(|_| !inv.read_only && !inv.text_only) else { return config };
    let base = match config.or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok().filter(|text| !text.trim().is_empty())) {
        Some(text) => text,
        None => "{}".to_string(),
    };
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(&base) else { return Some(base) };
    if !value.is_object() {
        return Some(base);
    }
    if plan.off {
        let permission = value["permission"].take();
        value["permission"] = match permission {
            serde_json::Value::Object(map) => serde_json::Value::Object(map),
            serde_json::Value::String(all) => serde_json::json!({ "*": all }),
            _ => serde_json::json!({}),
        };
        value["permission"]["subagent"] = "deny".into();
    } else if let Some(model) = &plan.model {
        if !value["agent"].is_object() {
            value["agent"] = serde_json::json!({});
        }
        for agent in ["general", "explore"] {
            if !value["agent"][agent].is_object() {
                value["agent"][agent] = serde_json::json!({});
            }
            value["agent"][agent]["model"] = model.as_str().into();
        }
    }
    Some(value.to_string())
}

/// [`READ_ONLY_AGENT`]: reads, searches and fetches, and nothing else. `shell`: the run can ask its
/// client (ACP), so the shell lines that only look are asked rather than denied.
fn read_only_agent(shell: bool) -> serde_json::Value {
    let mut agent = serde_json::json!({
        "mode": "primary",
        "description": "CodeFlow: reads and searches, changes nothing",
        "permission": {
            "*": "deny",
            "read": { "*": "allow", "*.env": "deny", "*.env.*": "deny", "*.env.example": "allow" },
            "glob": "allow",
            "grep": "allow",
            "list": "allow",
            "codesearch": "allow",
            "webfetch": "allow",
            "websearch": "allow",
            "skill": "allow",
            "todowrite": "allow",
            "todoread": "allow",
        },
    });
    // The repository map's tools, by opencode's `<server>_<tool>` names.
    agent["permission"][format!("{}_*", crate::codemap::mcp::SERVER_NAME)] = "allow".into();
    if shell {
        // opencode checks every command of a line against these, the last rule that matches
        // winning: one command outside the list denies the line, and so does a redirection.
        let mut rules = serde_json::Map::new();
        rules.insert("*".into(), "deny".into());
        for program in LOOKING_PROGRAMS {
            rules.insert(program.to_string(), "ask".into());
            rules.insert(format!("{program} *"), "ask".into());
        }
        for line in LOOKING_GIT {
            rules.insert(format!("git {line}"), "ask".into());
            // `git branch` lists; `git branch -D x` does not.
            if !matches!(*line, "branch" | "remote" | "tag") {
                rules.insert(format!("git {line} *"), "ask".into());
            }
        }
        for writes in ["*>*", "*--output*", "*-exec*", "*-delete*", "*-ok *", "*-fprint*", "*-fls*", "*`*", "*$(*"] {
            rules.insert(writes.into(), "deny".into());
        }
        // …but errors thrown away are not a write, and models end half their looks with one.
        for program in LOOKING_PROGRAMS.iter().map(|program| program.to_string()).chain(LOOKING_GIT.iter().map(|line| format!("git {line}"))) {
            for harmless in ["2>/dev/null", "2>&1"] {
                rules.insert(format!("{program} *{harmless}*"), "ask".into());
                rules.insert(format!("{program} {harmless}*"), "ask".into());
            }
        }
        agent["permission"]["bash"] = rules.into();
    }
    agent
}

/// What a read-only turn is told about its shell. Without it a reviewer spent six commands finding
/// out that no spelling of `npm test` runs (opencode + MiniMax, 2026-12-01) — and the chat's plan
/// mode promises a sandbox for tests that opencode does not have.
const READ_ONLY_NOTE: &str = "Límites de este turno (solo lectura): no puedes escribir ni borrar archivos. En la terminal solo corren comandos     que consultan — ls, cat, head, tail, wc, grep, rg, find, tree, diff, jq, y git status / log / diff / show / blame / branch — solos o encadenados,     sin redirigir a archivos. Aquí no hay sandbox: no puedes ejecutar pruebas, scripts ni programas (npm, node, python…); cualquier otro comando     responde «Permission denied». No lo reintentes con otra forma: trabaja leyendo el código, y si algo solo se puede saber ejecutándolo, dilo en tu respuesta.";

/// Programs that only look, for a read-only turn's shell. The app has the last word on each line
/// (`chat_exec::only_looks`); this is what keeps the rest from being asked at all, since a refusal
/// ends the turn and a denial does not.
const LOOKING_PROGRAMS: &[&str] = &[
    "ls", "pwd", "echo", "printf", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "tree", "stat", "file", "du", "df", "which", "date",
    "whoami", "sort", "uniq", "cut", "basename", "dirname", "realpath", "readlink", "true", "tr", "nl", "diff", "find", "cd", "jq", "test",
];
const LOOKING_GIT: &[&str] = &[
    "status", "log", "diff", "show", "blame", "ls-files", "ls-tree", "rev-parse", "rev-list", "describe", "grep", "shortlog", "cat-file",
    "merge-base", "branch", "branch --show-current", "branch -a", "branch -r", "branch -v", "branch -vv", "branch --list", "remote", "remote -v",
    "remote show", "remote get-url", "tag", "tag -l", "tag --list", "stash list", "config --get", "config --get-regexp", "config --list", "config -l",
    "check-attr", "check-ignore", "for-each-ref", "name-rev", "count-objects",
];

/// The `OPENCODE_CONFIG_CONTENT` of a server for read-only turns over ACP — see
/// [`AiEngine::acp_session`]. The app's servers reach an ACP session by `session/new`, so none is
/// named here; the user's own are switched off, as on a `run`. `None` when the user's own value is
/// not an object: the turn then goes as it always did.
fn acp_read_only_config(inv: &AiInvocation) -> Option<String> {
    let mut config = match std::env::var("OPENCODE_CONFIG_CONTENT") {
        Ok(text) if !text.trim().is_empty() => match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(value) if value.is_object() => value,
            _ => return None,
        },
        _ => serde_json::json!({}),
    };
    if !config["mcp"].is_object() {
        config["mcp"] = serde_json::json!({});
    }
    for name in users_mcp_servers(inv.cwd) {
        config["mcp"][name.as_str()] = serde_json::json!({ "enabled": false });
    }
    if !config["agent"].is_object() {
        config["agent"] = serde_json::json!({});
    }
    let mut agent = read_only_agent(true);
    // The app's other servers for a read-only turn (`codemap::mcp::loadable`): asked of the app,
    // which answers for each as it does for every engine (`acp::decide`).
    for server in crate::codemap::mcp::loadable(&inv.app_mcp, true) {
        if server.name != crate::codemap::mcp::SERVER_NAME {
            agent["permission"][format!("{}_*", server.name)] = "ask".into();
        }
    }
    config["agent"][READ_ONLY_AGENT] = agent;
    Some(config.to_string())
}

/// The reasoning level as opencode's variant; `medium` is the absence of one.
fn variant_of(effort: &str) -> Option<&'static str> {
    match effort {
        "minimal" | crate::ai::effort::LOW => Some("minimal"),
        crate::ai::effort::HIGH => Some("high"),
        crate::ai::effort::MAX => Some("max"),
        _ => None,
    }
}

/// Runs the command in `dir`. 1.x takes `--dir`; 2.x has no such flag (it answers with its help
/// text and exit code 1) and works in the folder it is started in.
fn in_folder(cmd: &mut Command, dir: impl AsRef<std::ffi::OsStr>, major: u32) {
    if major >= 2 {
        cmd.current_dir(std::path::Path::new(dir.as_ref()));
    } else {
        cmd.arg("--dir").arg(dir);
    }
}

/// The major version of the CLI at `binary`, asked once and remembered for ten minutes (an update
/// in the meantime is then noticed). `1` when it will not say — the line the flags were first
/// written for — and always `1` under test, where there is no CLI to ask.
///
/// 2.x rewrote `run`'s flags (verified on 2.4.3, 2026-11-30: `--dir`, `--variant` and
/// `--dangerously-skip-permissions` are gone; `--auto` is what it takes). Turns go over ACP, which did not change — but every call that needs a JSON
/// schema still uses `run`, and on 2.x each one failed with the CLI's help text as its error.
fn cli_major(binary: &str) -> u32 {
    if cfg!(test) {
        return 1;
    }
    static KNOWN: std::sync::Mutex<Option<(String, u32, std::time::Instant)>> = std::sync::Mutex::new(None);
    let mut known = KNOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((path, major, at)) = known.as_ref() {
        if path == binary && at.elapsed() < std::time::Duration::from_secs(600) {
            return *major;
        }
    }
    let mut ask = crate::proc::std_command(binary);
    ask.arg("--version").stdin(std::process::Stdio::null());
    let major = ask.output().ok().map(|out| major_of(&String::from_utf8_lossy(&out.stdout))).unwrap_or(1);
    LAST_MAJOR.store(major, std::sync::atomic::Ordering::Relaxed);
    *known = Some((binary.to_string(), major, std::time::Instant::now()));
    major
}

/// The major version the last command was built for — what [`AiEngine::effort_args`], which is
/// told no binary, goes by.
static LAST_MAJOR: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

/// The reasoning levels each model's ACP session listed, by model id. For this run of the app: the
/// first turn of a model after a launch teaches it again.
fn learned() -> &'static std::sync::Mutex<std::collections::HashMap<String, Vec<String>>> {
    static LEARNED: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, Vec<String>>>> = std::sync::OnceLock::new();
    LEARNED.get_or_init(Default::default)
}

fn learned_levels(model: &str) -> Option<Vec<String>> {
    let id = model.split_whitespace().next().unwrap_or("").to_string();
    learned().lock().ok()?.get(&id).cloned()
}

/// What a session of `model` offered as its `thought_level`, kept for the dial. Only levels some
/// CLI names, weakest first — an option the app cannot place on the scale cannot be a stop on it.
pub(crate) fn record_levels(model: &str, offered: &[String]) {
    let id = model.split_whitespace().next().unwrap_or("");
    let mut levels: Vec<String> = offered.iter().filter(|level| crate::ai::effort::valid(level)).cloned().collect();
    levels.sort_by_key(|level| crate::ai::EFFORT_SCALE.iter().position(|known| known == level));
    levels.dedup();
    // A list with nothing the app can place says nothing: the fallback stays.
    if levels.is_empty() {
        return;
    }
    if let Ok(mut map) = learned().lock() {
        map.insert(id.to_string(), levels);
    }
}

/// `2` out of `opencode v2.4.3`, `1` out of `1.18.35`, and `1` out of anything else.
fn major_of(version: &str) -> u32 {
    version
        .split(|c: char| !c.is_ascii_digit() && c != '.')
        .find(|part| part.contains('.') && part.starts_with(|c: char| c.is_ascii_digit()))
        .and_then(|part| part.split('.').next())
        .and_then(|major| major.parse().ok())
        .filter(|major| *major >= 1)
        .unwrap_or(1)
}

/// The `run` command for `inv`, in the flags the CLI of that `major` takes.
fn build_for(binary: &str, inv: &AiInvocation, major: u32) -> Command {
    let mut cmd = crate::proc::command(binary);
    cmd.arg("run");

    // Everything textual — system instructions, the ask, and the data payload — goes into one
    // attached file (see the module docs for why: no stdin, no `--system-prompt`, and Windows
    // `.cmd` shims reject newline args). Order: system → ask → data, so the ask reads as the
    // primary instruction and the data as its input.
    let mut brief = String::new();
    // A text-only run's system prompt is its agent's prompt instead (see [`run_config`]).
    if let Some(sp) = inv.system_prompt.filter(|_| !inv.text_only) {
        if !sp.trim().is_empty() {
            brief.push_str(sp);
            brief.push_str("\n\n");
        }
    }
    brief.push_str(inv.prompt);
    // The skills this CLI would not find by itself. It reads no stdin, so the default
    // `stdin_payload` that carries the note for other engines never reaches it — without this
    // line every skill synced for it was a folder nobody mentioned.
    if !inv.skills_note.is_empty() {
        brief.push_str("\n\n");
        brief.push_str(inv.skills_note.trim_end());
    }
    if !inv.stdin_content.trim().is_empty() {
        brief.push_str("\n\n----- INPUT -----\n\n");
        brief.push_str(inv.stdin_content);
    }

    // Short, single-line, ASCII pointer message — safe through the `.cmd`/cmd.exe layer. MUST
    // come before `--file` (a variadic array flag that would otherwise swallow it as a path).
    cmd.arg(
        "The attached file contains your full instructions and the input to work on. \
         Follow them exactly and reply with only the requested output.",
    );

    // Structured events on stdout instead of formatted text. Needed for the session id — it is
    // reported nowhere else — and the reply is reassembled from the `text` events, which carry
    // exactly what the default formatter would have printed.
    cmd.arg("--format").arg("json");

    // Model as `provider/model`; empty means "use opencode's configured default".
    if !inv.model.trim().is_empty() {
        cmd.arg("--model").arg(inv.model);
    }
    // Auto-approve edits (Claude's `--permission-mode acceptEdits`). Headless runs can't answer
    // an interactive permission prompt, so the write flows (chat, "fix with AI") set this.
    //
    // **`--dangerously-skip-permissions`, not `--auto`.** opencode renamed it; on 1.15.7 the old
    // spelling is not merely ignored — yargs is strict here, so the CLI printed its own help to
    // stdout and exited 1, and *every* write flow surfaced that help text as the engine's error.
    // Verified against 1.15.7: with this flag the run reaches the model.
    if inv.auto_approve_edits && !inv.read_only && !inv.text_only {
        // …and 2.x renamed it back: `--auto` there, where the long spelling is the unknown flag.
        cmd.arg(if major >= 2 { "--auto" } else { "--dangerously-skip-permissions" });
    }
    if inv.text_only {
        // Nothing to read, so nothing to be in: an empty folder of its own, as `cline.rs` does.
        if let Some(dir) = inv.prompt_files.dir("opencode-scratch") {
            in_folder(&mut cmd, dir, major);
        }
        cmd.arg("--agent").arg(TEXT_AGENT);
        // Skill scans of `~/.claude` and `~/.agents`: a listing a run with no tools cannot use.
        cmd.env("OPENCODE_DISABLE_EXTERNAL_SKILLS", "1");
        cmd.env("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS", "1");
    } else {
        if let Some(dir) = inv.cwd {
            in_folder(&mut cmd, dir, major);
        }
        if inv.read_only {
            cmd.arg("--agent").arg(READ_ONLY_AGENT);
        }
    }
    // The app's servers for this run — the repository map — as inline config, which opencode
    // merges over the user's own files (`OPENCODE_CONFIG_CONTENT`, read in its config loader on
    // 1.18.31). In the environment, never on the command line, as `claude.rs` does with its
    // `${VAR}`s. Verified on 1.18.31: `opencode mcp list` connects to it, and a run without
    // `--dangerously-skip-permissions` calls its tools (`codeflow_map_find_symbol`) unasked.
    if let Some(config) = with_subagents(run_config(inv), inv) {
        cmd.env("OPENCODE_CONFIG_CONTENT", config);
        // **And a server of its own on 2.x.** `run` there talks to the background service by
        // default, which was started without this environment: the app's agents do not exist in
        // it («Agent not found: "codeflow-text"», 2.4.6, 2026-12-09) and its servers are not
        // added. `--standalone` runs the turn on a private server that reads this config —
        // measured on 2.4.6 against a local fake of the model API: the text agent is offered no tool.
        if major >= 2 {
            cmd.arg("--standalone");
        }
    }
    // Multi-turn chat: resume *this conversation's* session by id, not whichever session the
    // CLI happens to consider most recent (see the module docs on `--continue`).
    if let Some(id) = inv.resume_session_id {
        cmd.arg("--session").arg(id);
    }
    // `--file` last so the message positional above can't be mistaken for another attachment.
    if let Some(path) = write_payload_file(inv, &brief) {
        cmd.arg("--file").arg(path);
    }
    cmd
}

/// The app's own opencode agents — see [`run_config`].
const TEXT_AGENT: &str = "codeflow-text";
const READ_ONLY_AGENT: &str = "codeflow-readonly";

/// The MCP servers the user's opencode config declares — the global files under
/// `$XDG_CONFIG_HOME/opencode` (`~/.config/opencode`) and the project's `opencode.json[c]` in
/// `cwd` — by name. A file that does not parse names none: switching a server off is a saving, and
/// a run is never refused over a comment this reader did not expect.
fn users_mcp_servers(cwd: Option<&str>) -> Vec<String> {
    let mut files = Vec::new();
    let config_home = std::env::var_os("XDG_CONFIG_HOME").map(std::path::PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".config")));
    if let Some(home) = config_home {
        for name in ["config.json", "opencode.json", "opencode.jsonc"] {
            files.push(home.join("opencode").join(name));
        }
    }
    if let Some(cwd) = cwd {
        for name in ["opencode.json", "opencode.jsonc"] {
            files.push(std::path::Path::new(cwd).join(name));
        }
    }
    let mut names: Vec<String> = Vec::new();
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        for name in mcp_names(&text) {
            if name != crate::codemap::mcp::SERVER_NAME && !names.contains(&name) {
                names.push(name);
            }
        }
    }
    names
}

/// The keys of a config's `mcp` object — JSON, or JSONC with `//` and `/* */` comments.
fn mcp_names(text: &str) -> Vec<String> {
    let parsed = serde_json::from_str::<serde_json::Value>(text).or_else(|_| serde_json::from_str::<serde_json::Value>(&strip_json_comments(text)));
    match parsed {
        Ok(value) => value.get("mcp").and_then(|m| m.as_object()).map(|m| m.keys().cloned().collect()).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// `text` without its comments, strings left as they are.
fn strip_json_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut in_string = false;
    while let Some(ch) = chars.next() {
        if in_string {
            out.push(ch);
            if ch == '\\' {
                if let Some(next) = chars.next() {
                    out.push(next);
                }
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match (ch, chars.peek()) {
            ('"', _) => {
                in_string = true;
                out.push(ch);
            }
            ('/', Some('/')) => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            ('/', Some('*')) => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
            }
            _ => out.push(ch),
        }
    }
    out
}

/// One line of `opencode run --format json`. Every event is `{type, timestamp, sessionID, ...data}`,
/// so `sessionID` is available whichever event arrives first — including the `error` ones, which is
/// what lets a failed run still report the session it failed in.
#[derive(Deserialize)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "sessionID")]
    session_id: Option<String>,
    part: Option<Part>,
    error: Option<EventError>,
}

#[derive(Deserialize)]
struct Part {
    #[serde(default)]
    text: Option<String>,
}

/// The `error` event's payload: a named error whose human-readable text sits in `data.message`.
#[derive(Deserialize)]
struct EventError {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    data: Option<EventErrorData>,
}

#[derive(Deserialize)]
struct EventErrorData {
    #[serde(default)]
    message: Option<String>,
}

/// What one JSON-formatted run reported.
struct Parsed {
    text: String,
    session_id: Option<String>,
    /// First error event, if any — the root cause, which later events tend to restate.
    error: Option<String>,
}

/// Reads the event stream. `None` means stdout held no parseable event at all, so the caller falls
/// back to treating it as plain text — which keeps a build that ignored `--format json` working
/// exactly as before instead of reporting an empty reply.
fn parse_events(stdout: &str) -> Option<Parsed> {
    let mut texts: Vec<String> = Vec::new();
    let mut session_id: Option<String> = None;
    let mut error: Option<String> = None;
    let mut saw_event = false;

    for line in stdout.lines() {
        let line = line.trim();
        if !line.starts_with('{') {
            continue;
        }
        let Ok(event) = serde_json::from_str::<Event>(line) else { continue };
        saw_event = true;
        if session_id.is_none() {
            session_id = event.session_id.filter(|id| !id.trim().is_empty());
        }
        match event.kind.as_str() {
            // Concatenating the completed text parts reproduces what the default formatter writes
            // to a non-TTY stdout (each part trimmed, one per line) — so the reply text is
            // unchanged by moving to JSON.
            "text" => {
                if let Some(text) = event.part.and_then(|p| p.text) {
                    let text = text.trim();
                    if !text.is_empty() {
                        texts.push(text.to_string());
                    }
                }
            }
            "error" => {
                if error.is_none() {
                    error = event.error.and_then(error_message);
                }
            }
            _ => {}
        }
    }

    saw_event.then(|| Parsed { text: texts.join("\n"), session_id, error })
}

/// Best available description of an `error` event: its message, qualified by the error name when
/// there is one (`APIError: Unauthorized …` reads better than a bare message in the UI).
fn error_message(error: EventError) -> Option<String> {
    let message = error.data.and_then(|d| d.message).map(|m| m.trim().to_string()).filter(|m| !m.is_empty());
    match (error.name.as_deref().map(str::trim).filter(|n| !n.is_empty()), message) {
        (Some(name), Some(message)) => Some(format!("{name}: {message}")),
        (None, Some(message)) => Some(message),
        (Some(name), None) => Some(name.to_string()),
        (None, None) => None,
    }
}

/// Turns one finished `opencode run --format json` into its reply (plus the session id to resume
/// next turn) or a user-facing error. Mirrors the other engines' error/quota contract.
fn interpret_output(
    success: bool,
    status_label: &str,
    stdout: &str,
    stderr: &str,
) -> Result<AiRun, String> {
    if let Some(parsed) = parse_events(stdout) {
        // An `error` event is the CLI explaining itself, and it can arrive on an otherwise
        // zero-exit run — so it's judged before the status, as in the Claude engine.
        if let Some(error) = parsed.error {
            return Err(if quota_signal(&error) { format!("{QUOTA_MARKER}{error}") } else { error });
        }
        let text = parsed.text.trim();
        if !success {
            let detail = [text, stderr.trim()].into_iter().find(|s| !s.is_empty()).unwrap_or("sin salida");
            if quota_signal(detail) {
                return Err(format!("{QUOTA_MARKER}{detail}"));
            }
            return Err(stale_session_hint(detail)
                .unwrap_or_else(|| format!("opencode exited with an error ({status_label}): {detail}")));
        }
        if text.is_empty() {
            return Err("opencode produced no output".to_string());
        }
        // `None`: the run reports no counts (they come from a detached probe afterwards), so the
        // words are all there is to judge by.
        if refusal_reply(text, None) {
            return Err(format!("{QUOTA_MARKER}{text}"));
        }
        return Ok(AiRun {
            text: text.to_string(),
            session_id: parsed.session_id,
            model: None,
            usage: None,
            // `None`: this app does not read this CLI's output step by step, so it has no
            // figure for the *final* prompt — only a cumulative total, which is a bill and not a
            // gauge. The chat's context meter estimates instead, and says so.
            context_tokens: None,
            compaction: None,
        });
    }

    if !success {
        if quota_signal(stderr) {
            return Err(format!("{QUOTA_MARKER}{}", stderr.trim()));
        }
        if quota_signal(stdout) {
            return Err(format!("{QUOTA_MARKER}{}", stdout.trim()));
        }
        let detail = [stderr.trim(), stdout.trim()]
            .into_iter()
            .find(|s| !s.is_empty())
            .unwrap_or("sin salida en stdout ni stderr");
        return Err(stale_session_hint(detail)
            .unwrap_or_else(|| format!("opencode exited with an error ({status_label}): {detail}")));
    }

    let text = stdout.trim();
    if text.is_empty() {
        // Some builds print status on stderr; surface that rather than an empty reply.
        let err = stderr.trim();
        return Err(if err.is_empty() {
            "opencode produced no output".to_string()
        } else {
            err.to_string()
        });
    }
    if refusal_reply(text, None) {
        return Err(format!("{QUOTA_MARKER}{text}"));
    }
    // No events means no session id to report. `None` costs this conversation its continuity (the
    // next turn starts fresh and re-sends the project context) but never resumes the wrong one.
    Ok(AiRun { text: text.to_string(), session_id: None, model: None, usage: None, context_tokens: None, compaction: None })
}

/// Rewrites opencode's bare "Session not found" into something actionable. It means the id we asked
/// to resume is gone from opencode's store (deleted or pruned), which the raw message doesn't
/// convey — and since the app keeps re-sending that id, the conversation would otherwise look
/// permanently broken for no visible reason.
fn stale_session_hint(detail: &str) -> Option<String> {
    detail.to_lowercase().contains("session not found").then(|| {
        "La sesión de opencode que continuaba esta conversación ya no existe (fue eliminada o \
         purgada). Inicia una conversación nueva para volver a empezar."
            .to_string()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_turns_sub_agents_ride_in_the_config() {
        use super::*;
        use crate::subagent_gate::Plan;
        let mut inv = AiInvocation::new("p", "");
        assert_eq!(with_subagents(None, &inv), None, "nothing chosen, nothing added");
        inv.subagents = Some(Plan { off: true, ..Plan::default() });
        let off: serde_json::Value = serde_json::from_str(&with_subagents(Some(r#"{"permission":"allow","mcp":{}}"#.into()), &inv).unwrap()).unwrap();
        assert_eq!(off["permission"], serde_json::json!({ "*": "allow", "subagent": "deny" }));
        assert!(off["mcp"].is_object(), "the rest is kept");
        inv.subagents = Some(Plan { model: Some("opencode-go/kimi-k3".into()), ..Plan::default() });
        let model: serde_json::Value = serde_json::from_str(&with_subagents(Some(r#"{"agent":{"general":{"steps":4}}}"#.into()), &inv).unwrap()).unwrap();
        assert_eq!(model["agent"]["general"], serde_json::json!({ "steps": 4, "model": "opencode-go/kimi-k3" }));
        assert_eq!(model["agent"]["explore"]["model"], "opencode-go/kimi-k3");
        inv.read_only = true;
        assert_eq!(with_subagents(None, &inv), None, "a read-only turn denies them already");
    }

    /// A turn that acts asks the app for its edits, so the ones outside its repositories can be
    /// refused — unless the user's own config already denies, asks or rules them by path.
    #[test]
    fn a_turn_that_acts_asks_the_app_for_its_edits() {
        use super::asking_for_edits;
        let read = |text: &str| serde_json::from_str::<serde_json::Value>(&asking_for_edits(Some(text.into()))).unwrap();
        assert_eq!(read("{}")["permission"]["edit"], "ask");
        assert_eq!(read(r#"{"permission":"allow","mcp":{}}"#)["permission"], serde_json::json!({ "*": "allow", "edit": "ask" }));
        assert_eq!(read(r#"{"permission":{"edit":"allow"}}"#)["permission"]["edit"], "ask");
        assert_eq!(read(r#"{"permission":{"edit":"deny"}}"#)["permission"]["edit"], "deny");
        assert_eq!(read(r#"{"permission":{"edit":{"*":"allow","secret/**":"deny"}}}"#)["permission"]["edit"]["secret/**"], "deny");
        assert!(read(r#"{"permission":"deny"}"#)["permission"].get("edit").is_none());
        assert_eq!(asking_for_edits(Some("not json".into())), "not json");
    }


    /// 2.x's `run`: no `--dir` (the folder is where it starts) and `--auto` for the long flag it
    /// dropped. 1.x keeps the flags it was written for.
    #[test]
    fn the_run_command_follows_the_major_version_of_the_cli() {
        assert_eq!(major_of("opencode v2.4.3\n"), 2);
        assert_eq!(major_of("1.18.35"), 1);
        assert_eq!(major_of("something else"), 1);

        let folder = std::env::temp_dir();
        let folder = folder.to_string_lossy();
        let mut inv = AiInvocation::new("arregla esto", "");
        inv.cwd = Some(&folder);
        inv.model = "opencode-go/glm-5.3";
        inv.effort = Some(crate::ai::effort::HIGH);
        inv.auto_approve_edits = true;
        let args = |cmd: &Command| cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();

        let old = build_for("opencode", &inv, 1);
        assert!(args(&old).windows(2).any(|pair| pair[0] == "--dir" && pair[1] == folder), "{:?}", args(&old));
        assert!(args(&old).iter().any(|a| a == "--dangerously-skip-permissions"));
        assert!(args(&old).windows(2).any(|pair| pair == ["--model", "opencode-go/glm-5.3"]));

        let new = build_for("opencode", &inv, 2);
        assert!(!args(&new).iter().any(|a| a == "--dir" || a == "--dangerously-skip-permissions"), "{:?}", args(&new));
        assert_eq!(new.as_std().get_current_dir(), Some(std::path::Path::new(&*folder)));
        assert!(args(&new).iter().any(|a| a == "--auto"));
        assert!(args(&new).windows(2).any(|pair| pair == ["--model", "opencode-go/glm-5.3"]), "{:?}", args(&new));
    }

    /// Over ACP a read-only turn is the app's agent, handed to the server in its environment: what
    /// writes is denied by rule, what only looks is asked of the app (opencode 2.4.3 asks nothing by
    /// itself, and a refusal ends the turn — 2026-12-01).
    #[test]
    fn a_read_only_turn_over_acp_is_an_agent_of_the_app_that_cannot_write() {
        let engine = OpenCodeEngine;
        let mut inv = AiInvocation::new("p", "");
        inv.read_only = true;
        let needs = engine.acp_session(&inv);
        assert_eq!(needs.mode.as_deref(), Some(READ_ONLY_AGENT));
        let config: serde_json::Value = serde_json::from_str(&needs.env.iter().find(|(name, _)| name == "OPENCODE_CONFIG_CONTENT").unwrap().1).unwrap();
        let permission = &config["agent"][READ_ONLY_AGENT]["permission"];
        assert_eq!(permission["*"], "deny");
        assert_eq!(permission["read"]["*"], "allow");
        let shell = permission["bash"].as_object().unwrap();
        assert_eq!(shell.keys().next().map(String::as_str), Some("*"), "the catch-all first: the last rule that matches wins");
        assert_eq!(shell["*"], "deny");
        for looks in ["ls", "ls *", "git status", "git status *", "git branch", "git branch --show-current", "echo *"] {
            assert_eq!(shell[looks], "ask", "{looks}");
        }
        assert!(shell.get("git branch *").is_none() && shell.get("rm *").is_none() && shell.get("git commit").is_none());
        let keys: Vec<&String> = shell.keys().collect();
        let at = |rule: &str| keys.iter().position(|k| *k == rule).unwrap();
        assert!(at("*>*") > at("echo *") && shell["*>*"] == "deny", "a redirection is denied after its program is asked");

        // What opencode is told to ask, the app lets through: a refusal would end the turn.
        for program in LOOKING_PROGRAMS {
            assert!(crate::chat_exec::only_looks(&format!("{program} x")), "{program}");
            assert!(crate::chat_exec::only_looks(&format!("{program} x 2>/dev/null")), "{program}");
        }
        for line in LOOKING_GIT {
            assert!(crate::chat_exec::only_looks(&format!("git {line}")), "git {line}");
            assert!(shell.contains_key(&format!("git {line}")));
        }

        // A turn that acts asks for no mode, and leaves the app's own if the session was left in one;
        // its edits are asked of the app (`asking_for_edits`), which keeps them in its repositories.
        let mut acts = AiInvocation::new("p", "");
        acts.auto_approve_edits = true;
        let needs = engine.acp_session(&acts);
        assert!(needs.mode.is_none());
        let config: serde_json::Value = serde_json::from_str(&needs.env[0].1).unwrap();
        assert_eq!(config["permission"]["edit"], "ask");
        assert!(needs.own_modes.iter().any(|mode| mode == READ_ONLY_AGENT));
    }

    /// A request refused as pay-as-you-go names the model that was asked for and what Go covers;
    /// any other refusal is left as the provider said it.
    #[test]
    fn a_pay_as_you_go_refusal_says_which_model_and_what_the_plan_covers() {
        let refused = "Internal error: Insufficient balance. This request is pay-as-you-go, billed to OpenCode Models credits. OpenCode Go covers only requests to the OpenCode Go provider.";
        let hint = pay_as_you_go_hint(refused, Some("opencode/glm-5.3")).unwrap();
        assert!(hint.contains("«opencode/glm-5.3» no es de OpenCode Go") && hint.contains("«opencode-go/»"), "{hint}");
        assert!(pay_as_you_go_hint(refused, None).unwrap().contains("por defecto"));
        assert!(pay_as_you_go_hint(refused, Some("opencode-go/glm-5.3")).unwrap().contains("small_model"));
        assert!(pay_as_you_go_hint("You've hit your weekly limit", Some("opencode/glm-5.3")).is_none());
    }

    /// A notice, a colour code or a blank line beside the list is not offered as a model.
    #[test]
    fn the_model_list_keeps_only_provider_slash_model_lines() {
        let stdout = "\u{1b}[33mA new version of opencode is available\u{1b}[0m\n\nopencode/beam-free\nopencode-go/kimi-k3\nanthropic/claude-sonnet-5\nRun opencode auth login to add more\n";
        assert_eq!(parse_model_list(stdout), vec!["opencode/beam-free", "opencode-go/kimi-k3", "anthropic/claude-sonnet-5"]);
    }

    use super::*;

    /// Trimmed from a real `opencode export` on 1.15.7 — banner line included, because stripping it
    /// is the first thing [`parse_export`] has to get right.
    const EXPORT: &str = concat!(
        "Exporting session: ses_0263\n",
        r#"{"info":{"id":"ses_0263"},"messages":["#,
        r#"{"info":{"role":"user","id":"m1"}},"#,
        r#"{"info":{"role":"assistant","cost":0.5,"tokens":{"total":9,"input":10,"output":2,"#,
        r#""reasoning":49,"cache":{"write":3,"read":29056}}}},"#,
        r#"{"info":{"role":"assistant","cost":0,"tokens":{"total":29223,"input":116,"output":2,"#,
        r#""reasoning":49,"cache":{"write":0,"read":29056}}}}]}"#,
    );

    #[test]
    fn the_probe_reads_the_last_assistant_turn_and_not_the_whole_session() {
        let usage = parse_export(EXPORT).expect("an export carries tokens");
        assert_eq!(usage.input_tokens, 116, "the newest turn, not the first");
        // Reasoning counts as output: 2 generated + 49 thought.
        assert_eq!(usage.output_tokens, 51);
        assert_eq!(usage.cache_read_tokens, 29056);
        assert_eq!(usage.cache_write_tokens, 0);
        // A free model really did cost nothing — which is not the same as not saying.
        assert_eq!(usage.cost_usd, Some(0.0));
    }

    #[test]
    fn a_session_with_no_assistant_turn_reports_nothing() {
        let empty = r#"{"info":{},"messages":[{"info":{"role":"user"}}]}"#;
        assert!(parse_export(empty).is_none());
    }

    fn config_json(cmd: &Command) -> serde_json::Value {
        let text = cmd
            .as_std()
            .get_envs()
            .find(|(name, _)| *name == "OPENCODE_CONFIG_CONTENT")
            .and_then(|(_, value)| value.map(|v| v.to_string_lossy().to_string()))
            .expect("an inline config");
        serde_json::from_str(&text).unwrap()
    }

    /// HDP's held turn, over ACP (the default transport): the app's text agent, every tool denied,
    /// required — never opencode's own agent in an empty folder, which writes by absolute path.
    #[test]
    fn a_text_only_turn_over_acp_runs_as_the_text_agent_with_every_tool_denied() {
        let mut inv = AiInvocation::new("¿Qué hace esto?", "");
        inv.text_only = true;
        inv.cwd = Some("/tmp/repo");
        let session = OpenCodeEngine.acp_session(&inv);
        assert_eq!(session.mode.as_deref(), Some(TEXT_AGENT));
        let config: serde_json::Value = serde_json::from_str(&session.env.iter().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").expect("its config").1).unwrap();
        assert_eq!(config["agent"][TEXT_AGENT]["permission"]["*"], "deny");
        // A plain turn keeps opencode's own agent.
        let plain = AiInvocation::new("hola", "");
        assert!(OpenCodeEngine.acp_session(&plain).mode.is_none());
    }

    /// 2.x: `run` goes to the background service unless told otherwise, and that service never
    /// sees the run's config — so a run that carries one runs on a server of its own.
    #[test]
    fn a_run_with_a_config_of_its_own_runs_standalone_on_2x_only() {
        let mut inv = AiInvocation::new("título", "");
        inv.text_only = true;
        let args = |major| build_for("opencode", &inv, major).as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
        assert!(args(2).iter().any(|a| a == "--standalone"), "{:?}", args(2));
        assert!(!args(1).iter().any(|a| a == "--standalone"), "{:?}", args(1));
        let plain = AiInvocation::new("hola", "");
        let plain_args: Vec<String> = build_for("opencode", &plain, 2).as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(!plain_args.iter().any(|a| a == "--standalone"), "{plain_args:?}");
    }

    #[test]
    fn a_text_only_run_is_an_agent_of_its_own_with_no_tools_and_its_own_prompt() {
        let mut inv = AiInvocation::new("Escribe un título", "la conversación");
        inv.text_only = true;
        inv.system_prompt = Some("Eres quien titula.");
        let cmd = OpenCodeEngine.build_command("opencode", &inv);
        let args: Vec<String> = cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(args.windows(2).any(|pair| pair == ["--agent", TEXT_AGENT]), "{args:?}");
        assert!(!args.iter().any(|a| a == "--dangerously-skip-permissions"));
        let config = config_json(&cmd);
        assert_eq!(config["agent"][TEXT_AGENT]["prompt"], "Eres quien titula.");
        assert_eq!(config["agent"][TEXT_AGENT]["permission"]["*"], "deny");
        // Said once, as the agent's prompt — not again in the brief.
        let at = args.iter().position(|a| a == "--file").unwrap();
        let brief = std::fs::read_to_string(&args[at + 1]).unwrap();
        assert!(!brief.contains("Eres quien titula.") && brief.contains("Escribe un título"), "{brief}");
        // In an empty folder of its own.
        let dir = &args[args.iter().position(|a| a == "--dir").unwrap() + 1];
        assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0);
    }

    #[test]
    fn a_read_only_run_reads_and_searches_and_is_denied_the_rest() {
        let mut inv = AiInvocation::new("¿qué hace esto?", "");
        inv.read_only = true;
        let cmd = OpenCodeEngine.build_command("opencode", &inv);
        let args: Vec<String> = cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(args.windows(2).any(|pair| pair == ["--agent", READ_ONLY_AGENT]), "{args:?}");
        let permission = &config_json(&cmd)["agent"][READ_ONLY_AGENT]["permission"];
        assert_eq!(permission["*"], "deny");
        assert_eq!(permission["grep"], "allow");
        assert_eq!(permission["read"]["*.env"], "deny");
        assert_eq!(permission["codeflow_map_*"], "allow");
        for denied in ["edit", "bash", "task"] {
            assert!(permission.get(denied).is_none(), "{denied} falls to the deny-all");
        }
    }

    #[test]
    fn the_users_servers_are_read_from_json_with_comments() {
        let text = "{\n  // mine\n  \"mcp\": { \"github\": {\"type\": \"local\"}, /* x */ \"vercel\": {\"url\": \"https://a//b\"} }\n}";
        assert_eq!(mcp_names(text), vec!["github".to_string(), "vercel".to_string()]);
        assert!(mcp_names("not json").is_empty());
    }

    /// The repository map reaches opencode as inline config in its environment — its token never on
    /// the command line — and a run without app servers sets nothing.
    #[test]
    fn the_map_travels_in_opencode_config_content() {
        let config_of = |cmd: &Command| {
            cmd.as_std()
                .get_envs()
                .find(|(name, _)| *name == "OPENCODE_CONFIG_CONTENT")
                .and_then(|(_, value)| value.map(|v| v.to_string_lossy().to_string()))
        };
        let mut inv = AiInvocation::new("¿quién usa applyDiscount?", "");
        inv.cwd = Some("/repo");
        assert!(config_of(&OpenCodeEngine.build_command("opencode", &inv)).is_none());

        inv.read_only = true;
        inv.app_mcp = vec![crate::mcp_registry::LiveServer {
            name: crate::codemap::mcp::SERVER_NAME.into(),
            transport: "http".into(),
            command: String::new(),
            args: Vec::new(),
            env: Vec::new(),
            url: "http://127.0.0.1:47811/mcp/code".into(),
            headers: vec![("Authorization".into(), "Bearer secret-token".into())],
        }];
        let cmd = OpenCodeEngine.build_command("opencode", &inv);
        let config: serde_json::Value = serde_json::from_str(&config_of(&cmd).expect("the map's config")).unwrap();
        let server = &config["mcp"]["codeflow_map"];
        assert_eq!(server["type"], "remote");
        assert_eq!(server["url"], "http://127.0.0.1:47811/mcp/code");
        assert_eq!(server["headers"]["Authorization"], "Bearer secret-token");
        let args: Vec<String> = cmd.as_std().get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(!args.iter().any(|a| a.contains("secret-token")), "{args:?}");
    }

    /// The probe is only worth spawning when there is a session to ask about.
    #[test]
    fn no_session_means_no_probe() {
        assert!(OpenCodeEngine.usage_probe_args("  ").is_none());
        assert_eq!(
            OpenCodeEngine.usage_probe_args("ses_1"),
            Some(vec!["export".to_string(), "ses_1".to_string()])
        );
    }

    /// A real `--format json` run, trimmed to the events this module reads. Shape taken from the
    /// CLI's own emitter (`{type, timestamp, sessionID, ...data}`) and a live opencode 1.18.7 run.
    const JSON_STDOUT: &str = concat!(
        r#"{"type":"step_start","timestamp":1785160196000,"sessionID":"ses_05c2930e3ffeAwuzpCYQ7CgtfG","part":{"type":"step-start"}}"#,
        "\n",
        r#"{"type":"text","timestamp":1785160196045,"sessionID":"ses_05c2930e3ffeAwuzpCYQ7CgtfG","part":{"id":"prt_1","messageID":"msg_1","type":"text","text":"  feat: add thing  ","time":{"start":1,"end":2}}}"#,
        "\n",
        r#"{"type":"step_finish","timestamp":1785160196050,"sessionID":"ses_05c2930e3ffeAwuzpCYQ7CgtfG","part":{"type":"step-finish"}}"#,
        "\n",
    );

    /// The whole point of the JSON format: the reply *and* the real `ses_…` id, so the next turn
    /// resumes this conversation by id rather than whatever session opencode ran last.
    #[test]
    fn reads_the_reply_and_the_real_session_id_out_of_the_event_stream() {
        let run = interpret_output(true, "exit status: 0", JSON_STDOUT, "").unwrap();
        assert_eq!(run.text, "feat: add thing");
        assert_eq!(run.session_id.as_deref(), Some("ses_05c2930e3ffeAwuzpCYQ7CgtfG"));
    }

    /// Several completed text parts arrive as separate events; joining them reproduces what the
    /// default (non-JSON) formatter would have written to stdout.
    #[test]
    fn joins_multiple_text_parts_in_order() {
        let stdout = concat!(
            r#"{"type":"text","sessionID":"ses_a","part":{"type":"text","text":"first"}}"#,
            "\n",
            r#"{"type":"text","sessionID":"ses_a","part":{"type":"text","text":"second"}}"#,
            "\n",
        );
        let run = interpret_output(true, "exit status: 0", stdout, "").unwrap();
        assert_eq!(run.text, "first\nsecond");
    }

    /// Verbatim `error` event from a live run whose Copilot token had expired: a zero exit code, so
    /// the event is the only thing that says the run failed.
    #[test]
    fn an_error_event_beats_a_clean_exit_status() {
        let stdout = r#"{"type":"error","timestamp":1785160196045,"sessionID":"ses_05c2930e3ffeAwuzpCYQ7CgtfG","error":{"name":"APIError","data":{"message":"Unauthorized: unauthorized: AuthenticateToken authentication failed","statusCode":401}}}"#;
        let err = interpret_output(true, "exit status: 0", stdout, "").unwrap_err();
        assert_eq!(err, "APIError: Unauthorized: unauthorized: AuthenticateToken authentication failed");
    }

    /// A billing refusal that exits non-zero without emitting an `error` event still has to reach
    /// the frontend as a quota notice, not a generic red banner.
    #[test]
    fn a_quota_failure_alongside_events_still_gets_the_marker() {
        let stdout = r#"{"type":"step_start","sessionID":"ses_a","part":{"type":"step-start"}}"#;
        let err = interpret_output(false, "exit status: 1", stdout, "Error: Insufficient balance").unwrap_err();
        assert!(err.starts_with(QUOTA_MARKER), "got {err}");
    }

    #[test]
    fn a_quota_error_event_gets_the_marker() {
        let stdout = r#"{"type":"error","sessionID":"ses_a","error":{"name":"APIError","data":{"message":"Insufficient balance"}}}"#;
        let err = interpret_output(true, "exit status: 0", stdout, "").unwrap_err();
        assert!(err.starts_with(QUOTA_MARKER), "got {err}");
    }

    /// The *other* thing opencode says when the money runs out, which for a while reached the user
    /// as a raw red `APIError` because the signal list only knew "Insufficient balance". Zen bills
    /// prepaid credit and its gateway phrases the refusal as the upstream call failing, so nothing
    /// in the message looks like a limit until you know that "funds" is the tell.
    ///
    /// The event shape is reconstructed from what the app rendered on screen rather than captured
    /// off stdout, so the string under test is the message, not the framing around it.
    #[test]
    fn the_zen_gateway_running_out_of_credit_gets_the_marker_too() {
        let stdout = r#"{"type":"error","sessionID":"ses_a","error":{"name":"APIError","data":{"message":"Upstream request failed: Insufficient account funds"}}}"#;
        let err = interpret_output(true, "exit status: 0", stdout, "").unwrap_err();
        assert!(err.starts_with(QUOTA_MARKER), "got {err}");
    }

    /// Resuming an id opencode has since dropped exits 1 with a bare "Session not found"; the app
    /// keeps re-sending that id, so the message has to say what to do about it.
    #[test]
    fn a_dropped_session_explains_itself_instead_of_repeating_the_cli_error() {
        let err = interpret_output(false, "exit status: 1", "", "Error: Session not found").unwrap_err();
        assert!(err.contains("Inicia una conversación nueva"), "got {err}");
    }

    /// A build that ignored `--format json` still emits plain text; it must keep working, just
    /// without a session id (no id is better than resuming a stranger's session).
    #[test]
    fn falls_back_to_plain_stdout_and_reports_no_session() {
        let run = interpret_output(true, "exit status: 0", "  feat: add thing  ", "").unwrap();
        assert_eq!(run.text, "feat: add thing");
        assert_eq!(run.session_id, None);
    }

    #[test]
    fn surfaces_the_failure_detail() {
        let err = interpret_output(false, "exit status: 1", "", "auth required: run `opencode auth login`").unwrap_err();
        assert_eq!(err, "opencode exited with an error (exit status: 1): auth required: run `opencode auth login`");
    }

    #[test]
    fn a_quota_message_gets_the_marker() {
        let err = interpret_output(false, "exit status: 1", "", "You have hit your rate limit, try again in 1h").unwrap_err();
        assert!(err.starts_with(QUOTA_MARKER), "got {err}");
    }

    #[test]
    fn empty_output_on_a_clean_exit_is_an_error_not_a_blank_reply() {
        let err = interpret_output(true, "exit status: 0", "   ", "").unwrap_err();
        assert_eq!(err, "opencode produced no output");
    }

    fn args_of(inv: &AiInvocation) -> Vec<String> {
        OpenCodeEngine
            .build_command("opencode", inv)
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    /// The only lever there is: a read-only run never gets the permission bypass. And since that is
    /// all there is, the engine does not claim to enforce anything.
    #[test]
    fn a_read_only_run_never_skips_permissions() {
        let mut inv = AiInvocation::new("¿qué hace esto?", "");
        inv.auto_approve_edits = true;
        inv.read_only = true;
        assert!(!args_of(&inv).iter().any(|a| a == "--dangerously-skip-permissions"));
        assert!(!OpenCodeEngine.enforces_read_only());
    }

    /// opencode reads no stdin, so the skills note has to be in the brief itself or it is lost.
    #[test]
    fn the_skills_note_rides_the_brief() {
        let mut inv = AiInvocation::new("pregunta", "datos");
        inv.skills_note = "=== SKILLS DISPONIBLES ===\n.claude/skills/pdf/SKILL.md — PDFs\n".to_string();
        let args = args_of(&inv);
        let path = std::path::PathBuf::from(&args[args.iter().position(|a| a == "--file").unwrap() + 1]);
        let brief = std::fs::read_to_string(&path).unwrap();
        assert!(brief.contains(".claude/skills/pdf/SKILL.md"), "{brief}");
        assert!(brief.find("SKILLS").unwrap() < brief.find("datos").unwrap(), "before the data");
    }

    /// The attached brief is private and goes with the run.
    #[test]
    fn the_payload_file_goes_with_the_invocation() {
        let inv = AiInvocation::new("pregunta", "datos");
        let args = args_of(&inv);
        let path = std::path::PathBuf::from(&args[args.iter().position(|a| a == "--file").unwrap() + 1]);
        assert!(std::fs::read_to_string(&path).unwrap().contains("datos"));
        drop(inv);
        assert!(!path.exists());
    }
}

