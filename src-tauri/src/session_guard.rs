//! «Pausar antes de agotar la sesión» — Claude and Codex only (user, 2026-12-11).
//!
//! A chat turn (the Chat app's, or a repository assistant's) running a heavy model — Opus or Fable
//! on Claude, GPT-5.6 Sol on Codex — is paused the moment its account's five-hour session reaches
//! the threshold (90 % unless changed), so the user can carry on with a lighter model instead of
//! running the session dry halfway through the answer. The pause is the ordinary «Pausar»
//! (`ai_runs::pause_by_user`, `chat_pause.rs`): the session and the sub-agents left half done are
//! kept, and the mark carries [`take_limit`]'s threshold so the banner can say why.
//!
//! **When it fires.** On the first reading at or past the threshold, not on the app's 30–60 s poll:
//! Claude Code reports the session with every model call while it answers (`rate_limit_event`,
//! read in `ai::pump` → `claude::record_rate_limit`), and a Codex turn reads its own limits on the
//! connection it runs on (`codex_server`). Either way the reading lands here, through [`report`].
//!
//! **Once per conversation and session window.** A user who chose to carry on with the heavy model
//! is not stopped again by the very next reading: the window's reset is remembered per
//! conversation, and only a new window can pause it again.
//!
//! Only runs registered with [`watch`] are ever paused — the two chat surfaces register theirs.
//! A team's, a routine's or any other run is never touched by this, whatever it runs.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

/// The event that tells the windows a turn was paused here rather than by a click, so their stores
/// treat the cancellation that follows as a pause (they mark their own clicks the same way).
pub const PAUSED_EVENT: &str = "ai-session-guard-paused";

/// The providers this applies to.
const PROVIDERS: [&str; 2] = ["claude", "codex"];

/// The setting each provider's options live under, as JSON ([`GuardSettings`]).
pub fn setting_key(provider: &str) -> String {
    format!("session_guard.{provider}")
}

/// One provider's options. Every field defaults, so a setting written by an older build — or none at
/// all — reads as **off**, at 90 % (user, 2026-12-11: «por defecto la pausa debe venir apagada»).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GuardSettings {
    pub enabled: bool,
    /// The share of the five-hour session, 1–100, at which a heavy model's turn is paused.
    pub threshold: f64,
}

impl Default for GuardSettings {
    fn default() -> Self {
        GuardSettings { enabled: false, threshold: 90.0 }
    }
}

fn settings(provider: &str) -> GuardSettings {
    // Unit tests have no settings table; they exercise the guard switched on.
    if cfg!(test) {
        return GuardSettings { enabled: true, ..GuardSettings::default() };
    }
    crate::ai_usage::setting(&setting_key(provider))
        .and_then(|raw| serde_json::from_str::<GuardSettings>(&raw).ok())
        .unwrap_or_default()
}

/// Whether `model` is one of `provider`'s heavy models — the only ones paused. Matched on the
/// family, not the exact id, so the next Opus or Fable is covered without a release.
pub fn is_heavy(provider: &str, model: &str) -> bool {
    let model = model.to_ascii_lowercase();
    match provider {
        "claude" => model.contains("opus") || model.contains("fable"),
        "codex" => model.contains("-sol"),
        _ => false,
    }
}

struct Watched {
    /// The conversation it answers in — what "once per window" is counted by.
    conversation: String,
    provider: String,
    /// `AccountEnv::key`: `claude` for the system account, `claude|<id>` for an added one.
    account: String,
    /// `""` until known: a turn on the provider's default model learns it from the stream.
    model: String,
}

fn runs() -> &'static Mutex<HashMap<String, Watched>> {
    static RUNS: OnceLock<Mutex<HashMap<String, Watched>>> = OnceLock::new();
    RUNS.get_or_init(Default::default)
}

/// Conversation → the reset (seconds since the epoch) of the window it was last paused in.
fn fired() -> &'static Mutex<HashMap<String, i64>> {
    static FIRED: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
    FIRED.get_or_init(Default::default)
}

/// Run → the threshold it was paused at, for the pause mark (`chat_pause::Pause::limit`).
fn limits() -> &'static Mutex<HashMap<String, f64>> {
    static LIMITS: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();
    LIMITS.get_or_init(Default::default)
}

/// A registered run; dropping it ends the watch. Held for the length of the turn.
pub struct Watch(String);

impl Drop for Watch {
    fn drop(&mut self) {
        if let Ok(mut runs) = runs().lock() {
            runs.remove(&self.0);
        }
        if let Ok(mut limits) = limits().lock() {
            limits.remove(&self.0);
        }
    }
}

/// Registers a chat turn. `None` (nothing watched) for a run with no id or a provider this does
/// not cover.
pub fn watch(run_id: Option<&str>, conversation: &str, provider: &str, model: &str, account: &str) -> Option<Watch> {
    let run_id = run_id?;
    if !PROVIDERS.contains(&provider) {
        return None;
    }
    let mut runs = runs().lock().ok()?;
    runs.insert(
        run_id.to_string(),
        Watched { conversation: conversation.to_string(), provider: provider.to_string(), account: account.to_string(), model: model.trim().to_string() },
    );
    Some(Watch(run_id.to_string()))
}

/// The model a watched run turned out to use, for one started on the provider's default (an empty
/// model): Claude Code names it in its `system`/`init` line.
pub fn saw_model(run_id: &str, model: &str) {
    if let Ok(mut runs) = runs().lock() {
        if let Some(run) = runs.get_mut(run_id).filter(|run| run.model.is_empty()) {
            run.model = model.to_string();
        }
    }
}

/// The threshold `run_id` was paused at by this guard, taken off the record — `None` for a pause
/// the user asked for.
pub fn take_limit(run_id: &str) -> Option<f64> {
    limits().lock().ok()?.remove(run_id)
}

/// A reading of `account`'s five-hour session: `percent` used (0–100), resetting at `resets_at`
/// (seconds since the epoch, `0` when unknown). Pauses every watched heavy turn of that account that
/// the reading puts at or past its provider's threshold.
pub fn report(account: &str, percent: f64, resets_at: i64) {
    let due: Vec<(String, String, f64)> = {
        let Ok(runs) = runs().lock() else { return };
        runs.iter()
            .filter(|(_, run)| run.account == account && is_heavy(&run.provider, &run.model))
            .filter_map(|(id, run)| {
                let options = settings(&run.provider);
                (options.enabled && percent >= options.threshold).then(|| (id.clone(), run.conversation.clone(), options.threshold))
            })
            .collect()
    };
    for (run_id, conversation, threshold) in due {
        {
            let Ok(mut fired) = fired().lock() else { continue };
            // Once per window: carrying on with the heavy model is the user's call, and it holds
            // until the session resets.
            if fired.get(&conversation) == Some(&resets_at) {
                continue;
            }
            fired.insert(conversation.clone(), resets_at);
        }
        if let Ok(mut limits) = limits().lock() {
            limits.insert(run_id.clone(), threshold);
        }
        if let Some(app) = crate::ai_usage::app() {
            let _ = app.emit(PAUSED_EVENT, serde_json::json!({ "runId": run_id, "conversationId": conversation }));
        }
        // A unit test has no live run to pause; the record is what it checks.
        if !crate::ai_runs::pause_by_user(&run_id) && !cfg!(test) {
            if let Ok(mut limits) = limits().lock() {
                limits.remove(&run_id);
            }
        }
    }
}

/// Codex's five-hour window out of an `account/rateLimits/read` answer or an
/// `account/rateLimits/updated` notification (`rateLimits.primary`/`secondary` of `{usedPercent,
/// windowDurationMins, resetsAt}`): `(percent, resets_at)`.
pub fn codex_session(payload: &serde_json::Value) -> Option<(f64, i64)> {
    let limits = payload.get("rateLimits")?;
    ["primary", "secondary"].iter().filter_map(|slot| limits.get(*slot)).find_map(|window| {
        let minutes = window.get("windowDurationMins").and_then(serde_json::Value::as_i64)?;
        // The session window: five hours, give or take how a plan rounds it.
        (minutes > 0 && minutes <= 6 * 60).then(|| {
            let used = window.get("usedPercent").and_then(serde_json::Value::as_f64).unwrap_or(0.0);
            let resets = window.get("resetsAt").and_then(serde_json::Value::as_i64).unwrap_or(0);
            (used, resets)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn heavy_models_are_matched_by_family() {
        assert!(is_heavy("claude", "claude-opus-5-5"));
        assert!(is_heavy("claude", "claude-fable-5-2"));
        assert!(!is_heavy("claude", "claude-sonnet-5-5"));
        assert!(is_heavy("codex", "gpt-5.6-sol"));
        assert!(!is_heavy("codex", "gpt-5.6-terra"));
        assert!(!is_heavy("grok", "grok-4.5-opus"));
    }

    #[test]
    fn settings_default_to_off_at_ninety() {
        let parsed: GuardSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(parsed, GuardSettings { enabled: false, threshold: 90.0 });
    }

    #[test]
    fn codex_session_window_is_the_short_one() {
        let payload = serde_json::json!({"rateLimits": {
            "primary": {"usedPercent": 91.0, "windowDurationMins": 300, "resetsAt": 1_790_000_000},
            "secondary": {"usedPercent": 40.0, "windowDurationMins": 10080, "resetsAt": 1_790_500_000}
        }});
        assert_eq!(codex_session(&payload), Some((91.0, 1_790_000_000)));
    }

    #[test]
    fn a_reading_pauses_once_per_window_and_only_heavy_turns() {
        let heavy = watch(Some("run-h"), "conv-1", "claude", "claude-opus-5-5", "claude|acct-test").unwrap();
        let _light = watch(Some("run-l"), "conv-2", "claude", "claude-sonnet-5-5", "claude|acct-test").unwrap();
        report("claude|acct-test", 89.9, 100);
        assert!(take_limit("run-h").is_none());
        report("claude|acct-test", 90.0, 100);
        assert_eq!(take_limit("run-h"), Some(90.0));
        assert!(take_limit("run-l").is_none());
        drop(heavy);
        // Carrying on with Opus in the same window is not paused again.
        let _again = watch(Some("run-h2"), "conv-1", "claude", "claude-opus-5-5", "claude|acct-test").unwrap();
        report("claude|acct-test", 93.0, 100);
        assert!(take_limit("run-h2").is_none());
        // A new window can.
        report("claude|acct-test", 95.0, 200);
        assert_eq!(take_limit("run-h2"), Some(90.0));
    }
}
