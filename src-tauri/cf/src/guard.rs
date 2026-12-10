//! `cf guard`: Claude Code's `PreToolUse` hook for the shell tool. A command that destroys something
//! the user cannot get back waits for their approval in the app, whether or not the agent remembered
//! to `cf ask` first.
//!
//! The system note asks agents to `cf ask` before anything irreversible, and that is a request a
//! model can forget. A hook is not: Claude Code runs it before every tool call and does what it
//! answers. Everything that is not destructive is answered here, with no request to the app — the
//! hook runs on every shell command an agent types, and almost none of them are.
//!
//! The answer is Claude Code's hook JSON on stdout, always with exit code 0:
//!
//! - **approved** in the app → `allow`, so the agent is not asked a second time in its own terminal;
//! - **refused** → `deny`, with the user's words as the reason the agent reads;
//! - **no app to ask** (closed, or a shell it did not open) → `ask`, which hands the decision to
//!   Claude Code's own permission prompt rather than letting the command through unseen.
//!
//! **Codex reads the same hook.** Its `PreToolUse` (0.163) sends Claude Code's payload — `tool_name`
//! `"Bash"`, `tool_input.command` — plus a `turn_id` of its own, and takes the same answer, except
//! that it refuses `ask` ("unsupported permissionDecision:ask"). So for Codex an `ask` becomes a
//! `deny` that tells the agent to put the question to the user with `cf ask` first. Verified against
//! a local fake of the Responses API: a `deny` here blocks the command. Codex runs a hook only once
//! the user has trusted it, which is theirs to do — the app does not bypass that trust.
//!
//! The rules read the command the way a shell would split it — quotes, `&&`, pipes, `sudo`, `env`,
//! `xargs`, `bash -c '…'` — so `git commit -m "rm -rf"` is a commit and `\rm -rf x` is a delete.

use std::io::Read;

use crate::rules::dangerous;
use crate::{call, json_string, quote, Endpoint};

pub fn run() -> ! {
    let mut payload = Vec::new();
    let _ = std::io::stdin().take(4 << 20).read_to_end(&mut payload);
    let payload = String::from_utf8_lossy(&payload);
    let tool = json_string(&payload, "tool_name", 200).unwrap_or_default();
    // HDP, where it is on in the app: a file write the open task does not allow, a package that is
    // not admitted. Asked of the app only for those — the writes, and a command that installs.
    if let Some(key) = WRITE_TOOLS.iter().find(|(name, _)| *name == tool).map(|(_, key)| *key) {
        if let Some(path) = json_string(&payload, key, 4096) {
            hdp("write", &path);
        }
        std::process::exit(0);
    }
    if tool != "Bash" {
        std::process::exit(0);
    }
    let Some(command) = json_string(&payload, "command", usize::MAX) else { std::process::exit(0) };
    if installs(&command) {
        hdp("install", &command);
    }
    let Some(reason) = dangerous(&command) else { std::process::exit(0) };
    // Codex's payload, which has no `ask` to hand back.
    let codex = json_string(&payload, "turn_id", 200).is_some();
    let unreachable = |reason: &str| -> ! {
        if codex {
            decide("deny", &format!("{reason} — CodeFlow is not reachable to approve it. Ask the user first with cf ask <question>, then run it only if they say yes."))
        }
        decide("ask", &format!("{reason} — CodeFlow is not reachable to approve it"))
    };

    let Some(endpoint) = Endpoint::from_env() else { unreachable(reason) };
    let body = endpoint.body("guard", &command, &[reason.to_string()], "");
    match call(&endpoint.port, &body) {
        Ok(reply) if reply.contains("\"ok\":true") => decide("allow", &format!("Approved in CodeFlow: {reason}")),
        Ok(reply) => {
            let said = crate::field(&reply, "text");
            let said = if said.is_empty() || said == "no" { String::new() } else { format!(" They said: {said}") };
            decide("deny", &format!("The user did not approve this in CodeFlow ({reason}).{said}"))
        }
        Err(_) => unreachable(reason),
    }
}

/// `cf subagents`: Claude Code's `PreToolUse` hook on `Agent|Task` in a run the app gave a limit on
/// parallel sub-agents («Máximo de subagentes en paralelo») or a default model for them (the app's
/// `subagent_gate`). It names the run's gate (`CODEFLOW_SUBAGENT_GATE`), the call (`tool_use_id`),
/// the run's Claude folder (where the user's agent definitions are) and hands over the payload; the
/// app answers no, with the reason the model reads, when this one would be one too many, and yes
/// with the call's input when it adds the default model to it. Anything else — no gate, no app, an
/// app that does not know the verb — says nothing and the call goes on as asked: the gate saves
/// tokens, it must not stop a run.
pub fn subagents() -> ! {
    let mut payload = Vec::new();
    let _ = std::io::stdin().take(4 << 20).read_to_end(&mut payload);
    let payload = String::from_utf8_lossy(&payload);
    let tool = json_string(&payload, "tool_name", 200).unwrap_or_default();
    let gate = std::env::var("CODEFLOW_SUBAGENT_GATE").ok().filter(|gate| !gate.is_empty());
    let call = json_string(&payload, "tool_use_id", 200).filter(|call| !call.is_empty());
    let (true, Some(gate), Some(call), Some(endpoint)) = (tool == "Agent" || tool == "Task", gate, call, Endpoint::from_env()) else {
        std::process::exit(0)
    };
    let body = endpoint.body("subagents", &call, &[gate, claude_dir()], &payload);
    if let Ok(reply) = crate::call_quick_reply(&endpoint.port, &body) {
        let said = crate::field(&reply, "text");
        if reply.contains("\"ok\":false") {
            if !said.is_empty() && !said.starts_with("unknown verb") {
                decide("deny", &said);
            }
        } else if said.starts_with('{') {
            println!("{{\"hookSpecificOutput\":{{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"allow\",\"updatedInput\":{said}}}}}");
        }
    }
    std::process::exit(0)
}

/// `cf scope`: Claude Code's `PreToolUse` hook on the shell and the file tools that write, in a chat
/// turn whose permissions CodeFlow answers. It sends every one of those calls to CodeFlow's
/// permission prompt (`ask`), even one the user allowed beforehand in their own Claude Code
/// settings — which otherwise ran without reaching CodeFlow, and so without its confinement to the
/// turn's repositories, its sandbox for a plan turn or HDP. CodeFlow then answers as it always does:
/// a turn that may act still runs everything in scope without a question. Verified on 2.1.341: an
/// `ask` here reaches `--permission-prompt-tool` for a command in `--allowedTools`.
pub fn scope() -> ! {
    let mut payload = Vec::new();
    let _ = std::io::stdin().take(4 << 20).read_to_end(&mut payload);
    decide("ask", "CodeFlow decides where this turn may write and run")
}

/// The run's Claude folder, as Claude Code reads it: its own `CLAUDE_CONFIG_DIR` (an account of the
/// app's), else empty for the app to take `~/.claude`.
fn claude_dir() -> String {
    std::env::var("CLAUDE_CONFIG_DIR").unwrap_or_default()
}

fn decide(decision: &str, reason: &str) -> ! {
    println!(
        "{{\"hookSpecificOutput\":{{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":{},\"permissionDecisionReason\":{}}}}}",
        quote(decision),
        quote(reason)
    );
    std::process::exit(0);
}

/// The file tools that write, and the input key naming their file.
const WRITE_TOOLS: [(&str, &str); 4] = [("Edit", "file_path"), ("MultiEdit", "file_path"), ("Write", "file_path"), ("NotebookEdit", "notebook_path")];

/// Whether a command may add packages — a cheap look, so only those reach the app; the app reads
/// it exactly (`harness::admission::install_targets`).
pub(crate) fn installs(command: &str) -> bool {
    let words: Vec<&str> = command.split_whitespace().collect();
    words.windows(2).any(|w| {
        matches!(w[0], "npm" | "pnpm" | "yarn" | "bun" | "cargo" | "pip" | "pip3" | "uv" | "poetry" | "pip3.12" | "pip3.11")
            && matches!(w[1], "i" | "install" | "add")
    }) || command.contains("-m pip install")
}

/// Asks the app's HDP about `subject` (`write` a path, `install` a command) and refuses it when the
/// app says no. Nothing to ask (no app, HDP off, an app that does not answer): the hook lets it
/// through, as it did before HDP — what HDP enforces is enforced where it is on.
fn hdp(kind: &str, subject: &str) {
    let Some(endpoint) = Endpoint::from_env() else { return };
    let body = endpoint.body("hdp", subject, &[kind.to_string()], "");
    if let Ok(reply) = call(&endpoint.port, &body) {
        if reply.contains("\"ok\":false") {
            let said = crate::field(&reply, "text");
            // An app older than this `cf` does not know the verb: nothing was judged.
            if !said.is_empty() && !said.starts_with("unknown verb") {
                decide("deny", &said);
            }
        }
    }
}
