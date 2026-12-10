//! What HDP can promise on each engine, and how sure CodeFlow is of it.
//!
//! Every engine receives the normative profile with the turn and has its change verified after the
//! turn. What differs is whether a resumed session can be trusted to still hold it (incremental
//! delivery), whether CodeFlow can tell the session that answered is the one it was sent to
//! (receipt), whether a message reaches a running turn (steering), whether CodeFlow sees each tool
//! call as it happens, whether anything stops a write before it happens (pre-interception), how a
//! turn held to read-only is kept from writing, and whether a compaction is noticed.
//!
//! Steering a running turn is not interception. Where CodeFlow sees a file tool call before it
//! writes, pre-interception refuses once a new file out of the layout and a *demonstrated* violation
//! in the lines added (`standards::tools::content_check`); a possible one is a warning, never a
//! refusal. That is not prevention: the shell, `apply_patch`, turns that ask no permission, git,
//! the user's MCP servers, subagents and editors outside CodeFlow write unseen, and are only
//! verified after the turn.
//!
//! Each capability carries the strongest evidence there is for it:
//! - `code-inspection`: implemented, read in the code and covered by the crate's unit tests;
//! - `simulated`: exercised end to end against a scripted engine;
//! - `real-cli`: observed with the real CLI, outside the app;
//! - `installed-app`: observed in the installed app;
//! - `unsupported`: the engine, or CodeFlow on it, does not have it;
//! - `unchecked`: it may exist, and nobody has looked.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Evidence {
    CodeInspection,
    #[allow(dead_code)] // part of the evidence vocabulary the settings UI renders; no row claims it yet
    Simulated,
    RealCli,
    #[allow(dead_code)] // part of the evidence vocabulary the settings UI renders; no row claims it yet
    InstalledApp,
    Unsupported,
    Unchecked,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub id: &'static str,
    pub evidence: Evidence,
    pub note: &'static str,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCapabilities {
    pub provider: String,
    pub capabilities: Vec<Capability>,
}

pub const INITIAL_INJECTION: &str = "initial-injection";
pub const INCREMENTAL_DELIVERY: &str = "incremental-delivery";
pub const RECEIPT_CONFIRMATION: &str = "receipt-confirmation";
pub const STEERING: &str = "steering";
pub const TOOL_OBSERVATION: &str = "tool-observation";
pub const PRE_INTERCEPTION: &str = "pre-interception";
pub const READ_ONLY_HOLD: &str = "read-only-hold";
pub const POST_VERIFICATION: &str = "post-verification";
pub const COMPACTION_AWARE: &str = "compaction-aware";

pub const PROVIDERS: &[&str] = &["claude", "codex", "gemini", "grok", "opencode", "cline", crate::local_agent::PROVIDER_ID, crate::custom::PROVIDER_ID];

const CLAUDE: &str = "claude";
const CODEX: &str = "codex";
const GEMINI: &str = "gemini";
const GROK: &str = "grok";
const OPENCODE: &str = "opencode";
const LOCAL: &str = crate::local_agent::PROVIDER_ID;

const INJECTION_NOTE: &str = "the profile rides the turn's message (the local agent: its protected context), before the model reads anything";
const DELTA_NOTE: &str = "a resumed session is sent only what changed, and nothing when nothing did";
const FULL_EACH_TURN_NOTE: &str = "the engine resumes no session: every turn carries the whole profile";
const RECEIPT_NOTE: &str = "a delivery counts as received only when the same session of the same provider and account answered; it is not an acknowledgement from the model";
const NO_RECEIPT_NOTE: &str = "no session to answer from: a delivery stays an attempt";
const STEER_NOTE: &str = "measured with the real CLI on macOS (2026-12-01) for chat turns; HDP sends no rule through it";
const NO_STEER_NOTE: &str = "a message written during the turn waits for the next one";
const STEER_UNMEASURED_NOTE: &str = "not measured: signed out on the test machine";
const TOOLS_SEEN_NOTE: &str = "CodeFlow reads each tool call as it happens (stream, app-server or ACP events, or its own tools); HDP verifies the result, not the calls";
const TOOLS_UNSEEN_NOTE: &str = "CodeFlow reads only the answer: the tool calls are not seen";
const CLAUDE_PLACEMENT_NOTE: &str = "through CodeFlow's tool approval of Write/Edit/MultiEdit, on a turn that asks permissions (not under acceptEdits or «Completo»): a new file out of the layout, or added lines that demonstrably break a mandatory rule, are refused once (the refusal tells the model why); a possible violation is not refused: it is kept in memory only, shown nowhere, and the verification after the turn reports the same detectors. Not prevention: Bash (cat >, sed -i, tee, scripts, generators), subagents, the user's MCP servers, git and outside editors write unseen";
const ACP_PLACEMENT_NOTE: &str = "when the engine asks permission over ACP for an edit: a new file out of the layout is refused once; added lines that demonstrably break a mandatory rule are not refused here, since ACP's no carries no reason and opencode ends the whole turn on one — like a possible violation, they are kept in memory only and reported by the verification after the turn. Not prevention: shell commands, edits the engine makes without asking, its MCP servers, git and outside editors write unseen";
const LOCAL_PLACEMENT_NOTE: &str = "its own write_file and edit_file refuse once a new file out of the layout or added lines that demonstrably break a mandatory rule, and say a possible violation with the tool's result. Not prevention: its run_command, git and outside editors write unseen";
const NO_INTERCEPTION_NOTE: &str = "nothing stops a write before it happens (Codex's apply_patch and shell included): HDP detects after the turn, it does not prevent";
const CLAUDE_HOLD_NOTE: &str = "held turns run with --tools limited to reading and --strict-mcp-config: the CLI has no write or shell tool";
const CODEX_HOLD_NOTE: &str = "held turns run in the read-only sandbox, and the user's MCP servers, which it does not confine, are switched off by name";
const GROK_HOLD_NOTE: &str = "held turns run with the read-only allow-list and MCP denied";
const LOCAL_HOLD_NOTE: &str = "held turns are offered no write, command or check tool, and a call to one is refused";
/// The engines that only ask to stay read-only. A held turn runs text-only on them, but an empty
/// folder is not a limit on what a tool can reach by absolute path: what holds the turn is the tool
/// limit each one has, and only opencode's was observed working.
const OPENCODE_HOLD_NOTE: &str = "a held turn runs as CodeFlow's own agent with every tool denied by opencode's permission rules, and over ACP it does not run unless that agent is entered (else the CLI runs it). Observed with the real CLI 2.4.6 against a scripted model API, no quota: over ACP no tool is offered and a forced read and shell write fail, the repository untouched; with `run --standalone` no tool is offered and a session resumes. Not observed with a real model";
const GEMINI_HOLD_NOTE: &str = "not isolation: a held turn runs in an empty folder of its own with agy's --sandbox and no permission bypass, and over ACP CodeFlow refuses every tool agy asks for; a tool agy runs without asking can still reach the repository by absolute path. Not observed with the real CLI; a file changed anyway is reported as a breach";
const CLINE_HOLD_NOTE: &str = "not isolation: a held turn is planned (plan mode) in an empty folder of its own; plan mode's read tools can still reach the repository by absolute path. Not observed with the real CLI; a file changed anyway is reported as a breach";
const CUSTOM_HOLD_NOTE: &str = "no hold: a custom command is run in an empty folder of its own and asked to stay read-only, and nothing stops what it does; a file changed anyway is reported as a breach after the turn";
const POST_NOTE: &str = "the frozen candidate of the turn is held rule by rule, with the project's own checks";
const COMPACT_BOUNDARY_NOTE: &str = "compact_boundary in the stream, or a sharp fall in the reported context, starts a new generation and the profile is said again";
const COMPACT_DROP_NOTE: &str = "a sharp fall in the context the engine reports starts a new generation — one turn late by nature";
const NO_COMPACTION_NOTE: &str = "the engine reports neither compaction nor context size: a compacted session is not noticed";
const NO_SESSION_COMPACTION_NOTE: &str = "no session: every turn carries the whole profile, so a compaction cannot drop it";

/// What HDP can promise on `provider`.
pub fn for_provider(provider: &str) -> ProviderCapabilities {
    let engine = crate::ai::engine_for(provider);
    let local = provider == LOCAL;
    let resumes = engine.resumes_sessions() && !local;
    let capability = |id, evidence, note| Capability { id, evidence, note };
    let (code, unsupported) = (Evidence::CodeInspection, Evidence::Unsupported);
    let steering = match provider {
        CLAUDE | CODEX | GEMINI => capability(STEERING, Evidence::RealCli, STEER_NOTE),
        GROK => capability(STEERING, Evidence::Unchecked, STEER_UNMEASURED_NOTE),
        _ => capability(STEERING, unsupported, NO_STEER_NOTE),
    };
    let tools = match provider {
        CLAUDE | CODEX | GEMINI | OPENCODE | LOCAL => capability(TOOL_OBSERVATION, code, TOOLS_SEEN_NOTE),
        _ => capability(TOOL_OBSERVATION, unsupported, TOOLS_UNSEEN_NOTE),
    };
    let interception = match provider {
        CLAUDE => capability(PRE_INTERCEPTION, code, CLAUDE_PLACEMENT_NOTE),
        GEMINI | OPENCODE => capability(PRE_INTERCEPTION, code, ACP_PLACEMENT_NOTE),
        LOCAL => capability(PRE_INTERCEPTION, code, LOCAL_PLACEMENT_NOTE),
        _ => capability(PRE_INTERCEPTION, unsupported, NO_INTERCEPTION_NOTE),
    };
    let hold_note = match provider {
        CLAUDE => CLAUDE_HOLD_NOTE,
        CODEX => CODEX_HOLD_NOTE,
        GROK => GROK_HOLD_NOTE,
        LOCAL => LOCAL_HOLD_NOTE,
        OPENCODE => OPENCODE_HOLD_NOTE,
        GEMINI => GEMINI_HOLD_NOTE,
        "cline" => CLINE_HOLD_NOTE,
        _ => CUSTOM_HOLD_NOTE,
    };
    let hold_evidence = match provider {
        OPENCODE => Evidence::RealCli,
        GEMINI | "cline" => code,
        CLAUDE | CODEX | GROK | LOCAL => code,
        _ => unsupported,
    };
    let compaction = match provider {
        CLAUDE => capability(COMPACTION_AWARE, code, COMPACT_BOUNDARY_NOTE),
        CODEX | GROK => capability(COMPACTION_AWARE, code, COMPACT_DROP_NOTE),
        LOCAL => capability(COMPACTION_AWARE, code, NO_SESSION_COMPACTION_NOTE),
        _ => capability(COMPACTION_AWARE, unsupported, NO_COMPACTION_NOTE),
    };
    let capabilities = vec![
        capability(INITIAL_INJECTION, code, INJECTION_NOTE),
        if resumes { capability(INCREMENTAL_DELIVERY, code, DELTA_NOTE) } else { capability(INCREMENTAL_DELIVERY, unsupported, FULL_EACH_TURN_NOTE) },
        if resumes { capability(RECEIPT_CONFIRMATION, code, RECEIPT_NOTE) } else { capability(RECEIPT_CONFIRMATION, unsupported, NO_RECEIPT_NOTE) },
        steering,
        tools,
        interception,
        capability(READ_ONLY_HOLD, hold_evidence, hold_note),
        capability(POST_VERIFICATION, code, POST_NOTE),
        compaction,
    ];
    ProviderCapabilities { provider: provider.to_string(), capabilities }
}

/// The whole matrix, one row per engine.
pub fn matrix() -> Vec<ProviderCapabilities> {
    PROVIDERS.iter().map(|provider| for_provider(provider)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of<'a>(row: &'a ProviderCapabilities, id: &str) -> &'a Capability {
        row.capabilities.iter().find(|capability| capability.id == id).unwrap_or_else(|| panic!("{} has no {id}", row.provider))
    }

    #[test]
    fn nothing_is_claimed_beyond_what_was_seen_and_no_engine_promises_prevention_of_content() {
        for row in matrix() {
            assert_eq!(row.capabilities.len(), 9, "{}", row.provider);
            for capability in &row.capabilities {
                assert_ne!(capability.evidence, Evidence::InstalledApp, "{} {}: nothing was observed in the installed app", row.provider, capability.id);
                // Real observations: steering (measured 2026-12-01) and opencode's held turn (2026-12-09,
                // the real CLI against a scripted model API).
                let measured = (capability.id == STEERING && [CLAUDE, CODEX, GEMINI].contains(&row.provider.as_str()))
                    || (capability.id == READ_ONLY_HOLD && row.provider == OPENCODE);
                assert!(capability.evidence != Evidence::RealCli || measured, "{} {} claims a real observation", row.provider, capability.id);
            }
            let pre = of(&row, PRE_INTERCEPTION);
            let honest = pre.note.contains("Not prevention") && pre.note.contains("demonstrably") && pre.note.contains("possible violation");
            assert!(pre.evidence == Evidence::Unsupported || honest, "{}: {}", row.provider, pre.note);
            assert!(pre.evidence != Evidence::Unsupported || pre.note.contains("does not prevent"), "{}: {}", row.provider, pre.note);
            assert_eq!(of(&row, INITIAL_INJECTION).evidence, Evidence::CodeInspection);
            assert_eq!(of(&row, POST_VERIFICATION).evidence, Evidence::CodeInspection);
        }
        let local = for_provider(LOCAL);
        assert_eq!(of(&local, INCREMENTAL_DELIVERY).evidence, Evidence::Unsupported, "no session: the whole profile every turn");
        assert!(of(&for_provider(CLAUDE), COMPACTION_AWARE).note.contains("compact_boundary"));
    }

    /// The hold is described as what it is on each engine: a limit the CLI enforces, or a run
    /// without the repository on one that only asks for read-only.
    #[test]
    fn the_read_only_hold_says_how_it_is_kept_on_each_engine() {
        for provider in PROVIDERS {
            let row = for_provider(provider);
            let note = of(&row, READ_ONLY_HOLD).note;
            let enforces = crate::ai::engine_for(provider).enforces_read_only();
            let isolates = !note.starts_with("not isolation") && !note.starts_with("no hold");
            assert!(enforces || *provider == OPENCODE || !isolates, "{provider}: an empty folder is not presented as a guarantee: {note}");
            if !enforces && *provider != OPENCODE {
                assert!(note.contains("breach"), "{provider}: says what is left — the breach report");
            }
        }
        assert_eq!(of(&for_provider(OPENCODE), READ_ONLY_HOLD).evidence, Evidence::RealCli);
        assert_eq!(of(&for_provider(crate::custom::PROVIDER_ID), READ_ONLY_HOLD).evidence, Evidence::Unsupported);
        assert!(!PROVIDERS.contains(&"agy"), "agy is the gemini engine, not a provider of its own");
    }
}
