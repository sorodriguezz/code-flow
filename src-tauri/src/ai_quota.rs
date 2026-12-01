//! How much of each provider's plan has been **used** — the other half of the AI meter.
//!
//! [`crate::ai_usage`] answers "what have I spent", in tokens and dollars measured from what each
//! run reported. This answers the question that one deliberately refused: "how far through my plan
//! am I". It can now be answered for five of the engines, three of them by asking a back end with
//! the credential the CLI already keeps on this machine:
//!
//! - **Claude Code** — `GET https://api.anthropic.com/api/oauth/usage`, the endpoint behind the
//!   CLI's own `/usage` panel. Returns a `limits[]` of `{kind, group, percent, resets_at, scope}`:
//!   the five-hour session window, the weekly one, and a weekly bucket per scoped model.
//! - **Codex** — `GET https://chatgpt.com/backend-api/wham/usage` with the token from
//!   `~/.codex/auth.json`. One or two windows under `rate_limit`, named `primary`/`secondary` —
//!   positions, not lengths, so they are re-labelled from `limit_window_seconds` (a free account's
//!   "primary" is a month; a paid one's is five hours). Carries `plan_type` too, so this is the
//!   one provider whose plan name arrives with its limits.
//! - **Gemini / Antigravity (`agy`)** — by running the CLI: `agy -p /usage --output-format json`,
//!   weekly limits grouped the way agy's own panel shows them (see `mod gemini` for why the Code
//!   Assist RPC this used to call is gone). Not through `agy acp`: there `/usage` is no command,
//!   and the prompt goes to the model, which spends tokens answering it (tried 2026-11-24).
//! - **opencode Go** — `GET https://opencode.ai/zen/go/v1/usage` with the `opencode-go` key from
//!   opencode's own `auth.json`. Three dollar-denominated windows (5-hour rolling, weekly,
//!   monthly), each already reported as a percentage consumed. Only the *Go* subscription has
//!   these: opencode Zen is pay-as-you-go credits and publishes nothing, which is correct — a
//!   prepaid balance has no window to be a fraction of. **opencode 2.x keeps no `auth.json`** (the
//!   account is a browser sign-in held in its own database), so there the CLI is asked instead:
//!   `opencode api experimental.usage.limits`, its server's own report of the same three windows.
//!
//! Everything else is **absent on purpose**, and absence here is a claim this module is willing to
//! make.
//!
//! - **Grok Build** — by its agent mode: `grok agent --no-leader stdio` over ACP, extension method
//!   `_x.ai/billing`, which answers `creditUsagePercent`, the current period (weekly) with its end,
//!   and the subscription tier — no session, no model call, no tokens (found 2026-11-24, grok
//!   1.0.92; see `mod grok`). It starts a process, so it takes Gemini's rules ([`Trigger`],
//!   `CLI_FRESH_FOR`). Before that, every quieter route had been ruled out on a
//!   signed-in account — no quota route in the plain CLI, OIDC discovery with nothing past the
//!   standard endpoints, `cli-chat-proxy.grok.com/v1/{usage,quota,limits,rate_limits,me,
//!   subscription,account}` all 404 with a valid token, `/v1/models` with no rate-limit headers,
//!   and `grok -p --output-format json` reporting `usage` and `total_cost_usd` with no limit field.
//!   The number exists in exactly one place: the TUI's own `/usage` panel. This module *did* scrape
//!   it — `grok --minimal /usage` in a pty, frame regexed — and that came out in favour of not
//!   having it: a whole terminal UI booting per read, a console window this app cannot suppress on
//!   Windows (portable-pty's ConPTY backend takes no `CREATE_NO_WINDOW`), and a reading that goes
//!   quiet the day Grok rewords a label, in a panel whose entire value is being trusted. What Grok
//!   spends is still measured per run and lives in Uso.
//! - **Cline** drives whatever provider `cline auth` configured, and none of them is a window: its
//!   own account is a prepaid **balance** (`api.cline.bot/api/v1/users/{id}/balance` — money, no
//!   denominator, no reset), a metered API key has no cap, Ollama is local, and a Cline pointed at
//!   a Claude or Gemini plan would duplicate the row that plan already has under its own name.
//!
//! **Two rules this file does not break.**
//!
//! 1. *Nothing is computed from spend.* Every percentage here came from the provider. The moment
//!    one is derived from [`crate::ai_usage`]'s rows it stops being a limit and becomes a guess
//!    wearing a limit's clothes.
//! 2. *Never refresh a credential this app does not own.* See [`claude`] — Anthropic rotates
//!    refresh tokens, so spending one behind Claude Code's back would sign the user out of their
//!    own CLI. Google's installed-app flow does not rotate, which is the whole reason [`gemini`]
//!    is allowed to refresh and [`claude`] is not.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// One window of one provider's plan, as the provider itself described it.
#[derive(Debug, Clone, Serialize)]
pub struct QuotaLimit {
    /// What kind of window this is, as a stable key the frontend translates: `"session"`,
    /// `"weekly"`, `"monthly"`, or `"model"` for a per-model bucket that has no window of its own.
    pub kind: String,
    /// The provider's own name for this bucket — a model id, a scope label — when the kind alone
    /// does not identify it. Empty when it does.
    pub scope: String,
    /// How much of this limit has been **consumed**, 0–100. Used rather than remaining because
    /// that is the question being asked — "how much have I got through" — and providers report it
    /// both ways, so it is normalised here and the surfaces that draw it cannot disagree.
    pub used_percent: f64,
    /// RFC 3339 instant the window rolls over. Empty when the provider did not say — which some
    /// buckets genuinely do not, and a countdown invented for them would be a lie with a clock on
    /// it.
    pub resets_at: String,
}

/// Every limit one provider published, or why there are none.
#[derive(Debug, Clone, Serialize)]
pub struct ProviderQuota {
    pub provider: String,
    /// Tightest limit first — the one about to run out is the one worth reading.
    pub limits: Vec<QuotaLimit>,
    /// The plan these limits belong to (`"max"`, `"pro"`…), when the provider names it. Empty
    /// otherwise.
    pub plan: String,
    /// Why `limits` is empty, when it is. One of the [`reason`] constants, or a transport error.
    /// Empty when the read succeeded.
    pub error: String,
    /// RFC 3339 of when these numbers were actually read from the provider — not of this call.
    /// A cached answer says so by carrying its original timestamp.
    pub fetched_at: String,
    /// Which account of the provider this is — `None` for the CLI's system account. See
    /// `crate::ai_accounts`; a provider with several accounts has one row per account.
    pub account_id: Option<String>,
}

/// One reading of every provider that could be asked, plus which of them this install routes work
/// to.
///
/// The two halves feed two surfaces that want different answers to "whose plan is this". The panel
/// draws `providers` whole: the engines installed on the machine are the ones the user thinks of as
/// theirs, and one nothing is routed to today is one that may be routed to this afternoon — hiding
/// it made the panel look like it had lost an engine. The status pill is a single worst number, and
/// *that* one cannot be a plan nobody is spending, so it compares only what `routed` names.
#[derive(Debug, Clone, Serialize)]
pub struct QuotaReport {
    /// Every installed provider that publishes limits, in [`QUOTA_PROVIDERS`] order.
    pub providers: Vec<ProviderQuota>,
    /// The provider ids the global default or some per-task override points at — a subset of the
    /// ids in `providers`, except for the routed engines that are not installed.
    pub routed: Vec<String>,
}

/// Why a provider has nothing to show. Stable keys, translated in the frontend: the difference
/// between "sign in" and "run it once" is the difference between a broken panel and a panel
/// waiting for something ordinary to happen.
pub mod reason {
    /// The CLI is not signed in on this machine — no credential where it keeps one.
    pub const SIGNED_OUT: &str = "signed_out";
    /// A credential is there but has expired. The CLI refreshes it whenever it runs, and this app
    /// deliberately will not do it on the CLI's behalf, so the way out is to use the engine once.
    pub const STALE: &str = "stale";
    /// Signed in, read fine, and the account has no paid plan behind it — opencode answering
    /// `403 EntitlementError` to a key with no Go subscription.
    ///
    /// **Not the same as publishing nothing**, which is what an empty `error` means. opencode on
    /// Zen credits has no window to report and never will; the same account on a lapsed Go plan has
    /// windows that exist and are simply not yours today. Both used to come out as the same shrug,
    /// and the two facts point at different next steps — one at the pricing page, one at nowhere.
    pub const NO_PLAN: &str = "no_plan";
    /// The provider answered with something this could not make sense of: a CLI too old to have a
    /// `/usage` command, a TUI whose wording moved under the scraper. Distinct from every reason
    /// above because it is *this app's* problem to fix, and distinct from an empty `error` because
    /// "I could not read it" must never be reported as "there is nothing to read".
    pub const UNREADABLE: &str = "unreadable";
    /// An account this app added, which has not run since the app started. Its windows are what
    /// the CLI reports at the end of each run — this app reads no token for an account it added —
    /// so there is nothing to show until it has been used once.
    pub const NOT_YET: &str = "not_yet";
    /// Not a failure: the limits beside it are what the CLI reported at the end of its last run,
    /// not a read of the provider — an added account always, the system account when reading the
    /// provider failed. Followed by `|<why>` in that second case, so the panel can say both.
    pub const FROM_RUN: &str = "from_run";
    /// The provider answered `429`: it is refusing these reads for a while. Followed by `|<RFC 3339>`,
    /// the moment this app will ask again — until then it does not, since asking a back end that is
    /// throttling you is what keeps it throttling you.
    pub const RATE_LIMITED: &str = "rate_limited";
}

/// Providers whose back end publishes a plan limit at all. Everything outside this list is absent
/// from the panel entirely rather than shown empty — see the module docs.
pub const QUOTA_PROVIDERS: &[&str] = &["claude", "codex", "gemini", "grok", "opencode"];

/// One engine to ask, as the caller resolved it.
///
/// The caller decides *who* gets asked, and the rule is that an engine whose CLI is not installed
/// is not asked at all. That is not tidiness — it is what keeps the panel's advice followable. A
/// leftover `auth.json` from an uninstalled CLI (the desktop app leaves one; so does an install
/// that has since been removed) still answers "your token expired", and the panel then told the
/// user to *run that engine once to renew it* for an engine that is not on the machine.
#[derive(Debug, Clone)]
pub struct QuotaEngine {
    pub provider: String,
    /// The account to read, or `None` for the CLI's system account. See `crate::ai_accounts`.
    pub account: Option<crate::ai_accounts::AccountEnv>,
    /// The resolved, existing path to the CLI — already found, so a module that has to launch one
    /// does not go looking again and cannot end up running a different binary than the rest of the
    /// app would.
    pub binary: std::path::PathBuf,
}

impl QuotaEngine {
    /// The cache key: the provider for the system account, `provider|id` for an added one.
    fn key(&self) -> String {
        match &self.account {
            Some(account) => account.key(),
            None => self.provider.clone(),
        }
    }

    fn account_id(&self) -> Option<String> {
        self.account.as_ref().and_then(|a| a.account_id.clone())
    }
}

/// Who asked for a reading, which governs two decisions the caller cannot make for itself.
///
/// A full background poll uses the CLI cache. A targeted provider poll may start Gemini or Grok
/// while the desktop is visible.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Trigger {
    /// The background poll. Serves cache, and never starts a CLI.
    Poll,
    /// A short poll for one provider while the desktop is visible.
    ProviderPoll,
    /// The panel was opened, or the settings screen shown. The user is looking, so a CLI may run.
    Open,
    /// The Refresh button. Same as [`Trigger::Open`] but bypasses the cache — without that, the
    /// button re-reads a cache and hands back identical numbers, which is not a slow refresh but no
    /// refresh, presented as one.
    Refresh,
}

/// Where each CLI keeps its state.
///
/// **Not derived from where the binary is installed, because it cannot be.** Moving `claude.exe` to
/// `D:\tools\` does not move `~/.claude`; these CLIs keep their credentials in a *home directory*
/// that is independent of the executable and is relocated with an environment variable, not by
/// installing elsewhere. So the honest way to follow a user who has moved things is to read the
/// same variable the CLI reads — `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_DATA_HOME` — and fall back
/// to the same default it falls back to. Gemini's CLI exposes no such override, so `~/.gemini` is
/// its own answer rather than an assumption of ours.
///
/// **One limit worth knowing.** [`crate::shell_env`] imports the login shell's `PATH` and nothing
/// else, so a variable exported from `.zshrc` rather than set for the desktop session is invisible
/// here — the app would look in the default location while the CLI uses the moved one. Widening
/// that import is the fix, and it is a change to how the app starts, not to this module.
mod homes {
    /// A directory named by an environment variable, when it is set to something non-blank.
    pub fn from_env(name: &str) -> Option<std::path::PathBuf> {
        let value = std::env::var_os(name)?;
        let path = std::path::PathBuf::from(value);
        (!path.as_os_str().is_empty()).then_some(path)
    }
}

/// How long a successful read stays good, for the providers answered by one HTTP request.
///
/// These back ends are rate-limited and none of the numbers moves quickly: a five-hour window
/// shifts by a third of a percent a minute at full tilt. A minute of cache turns a panel left open,
/// a settings screen and a status pill into one request between them.
const FRESH_FOR: Duration = Duration::from_secs(60);
const PROVIDER_POLL_FRESH_FOR: Duration = Duration::from_secs(30);

/// How long a CLI-driven reading stays good, which is much longer and has to be.
///
/// Every other provider costs one HTTPS call. Gemini costs a **process** — its CLI booting and
/// reaching the back end, seconds of work for a weekly number that moves by fractions of a percent
/// an hour. Keep the cache for half an hour on ordinary reads. Targeted reads have their own timer.
const CLI_FRESH_FOR: Duration = Duration::from_secs(1800);

fn fresh_for(provider: &str) -> Duration {
    match provider {
        // The ones that read their quota by *running the CLI* rather than by asking a back end.
        "gemini" | "grok" => CLI_FRESH_FOR,
        _ => FRESH_FOR,
    }
}

/// The last answer from each provider, good or bad.
///
/// The cache holds failures too, and holding them is the point: a network blip must not empty a
/// panel that was correct thirty seconds ago. A failed refresh keeps serving the previous good
/// reading — with its original `fetched_at`, so the UI can age it — and only reports the failure
/// once there is nothing better to say.
static CACHE: Mutex<Option<HashMap<String, (Instant, ProviderQuota)>>> = Mutex::new(None);

fn cached(provider: &str) -> Option<(Instant, ProviderQuota)> {
    let guard = CACHE.lock().ok()?;
    guard.as_ref()?.get(provider).cloned()
}

/// The tightest window of one engine from the last reading, without asking anyone: `(used percent,
/// resets_at)` — the RFC 3339 instant, empty when the provider did not say. `key` is the cache key:
/// the provider for the system account, `provider|id` for an added one
/// (`AccountEnv::key`). `None` when nothing has been read yet.
///
/// For callers that only want to *look* — a flow warning that a plan is nearly spent, or working out
/// when one reopens — and must never start a CLI or a request to find out.
pub fn cached_tightest(key: &str) -> Option<(f64, String)> {
    let (_, quota) = cached(key)?;
    quota.limits.first().map(|limit| (limit.used_percent, limit.resets_at.clone()))
}

/// Every reading held, without asking anyone — what a flow's «Uso de IA» reports next to the spend.
pub fn cached_readings() -> Vec<ProviderQuota> {
    let Ok(guard) = CACHE.lock() else { return Vec::new() };
    let mut out: Vec<ProviderQuota> = guard.as_ref().map(|all| all.values().map(|(_, quota)| quota.clone()).collect()).unwrap_or_default();
    out.sort_by(|a, b| a.provider.cmp(&b.provider).then(a.account_id.cmp(&b.account_id)));
    out
}

/// Drops one provider's cached answer, so the next read has to go and ask.
fn forget(provider: &str) {
    if let Ok(mut guard) = CACHE.lock() {
        if let Some(all) = guard.as_mut() {
            all.remove(provider);
        }
    }
}

fn remember(provider: &str, quota: ProviderQuota) {
    if let Ok(mut guard) = CACHE.lock() {
        guard
            .get_or_insert_with(HashMap::new)
            .insert(provider.to_string(), (Instant::now(), quota));
    }
}

/// When each CLI-driven provider's binary was last *started*, whatever came back.
///
/// [`CLI_FRESH_FOR`] is enforced by [`CACHE`], and until now [`read_now`] filed a reading only when
/// it *succeeded* — so on a machine where the read fails (signed out, a CLI too old for `/usage`, a
/// payload this cannot parse, a timeout) there was nothing for the window to be measured from, and
/// so no window at all: every open of the panel started the CLI again. A process per open, on
/// exactly the machines where that process is useless — and on Windows, per the note in [`fetch`],
/// a console window flashing on screen each time.
///
/// An *attempt* floor rather than a cache of failures, because those are different claims and
/// [`CACHE`] owns the second one: its rule that a failed read must not blank a panel that was right
/// a minute ago depends on it holding the last **good** answer.
static LAST_ATTEMPT: Mutex<Option<HashMap<String, Instant>>> = Mutex::new(None);

fn attempted_recently(key: &str, freshness: Duration) -> bool {
    let Ok(guard) = LAST_ATTEMPT.lock() else { return false };
    guard
        .as_ref()
        .and_then(|seen| seen.get(key))
        .is_some_and(|at| at.elapsed() < freshness)
}

fn mark_attempt(provider: &str) {
    if let Ok(mut guard) = LAST_ATTEMPT.lock() {
        guard.get_or_insert_with(HashMap::new).insert(provider.to_string(), Instant::now());
    }
}

/// One client for the process, cloned per call: a fresh `reqwest::Client` per request rebuilds the
/// whole rustls config and throws away the connection pool.
///
/// The timeout is short and deliberate. This is a status widget: an answer that arrives after the
/// user has closed the panel is worth nothing, and hanging on a stalled provider would hold the
/// other one's row hostage.
fn client() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .build()
                .unwrap_or_default()
        })
        .clone()
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn failed(provider: &str, error: &str) -> ProviderQuota {
    ProviderQuota {
        provider: provider.to_string(),
        limits: Vec::new(),
        plan: String::new(),
        error: error.to_string(),
        fetched_at: now_rfc3339(),
        account_id: None,
    }
}

/// Reads every provider that publishes a limit, concurrently.
///
/// Concurrent because they are independent network calls to different companies and the slowest
/// one should not set the latency of the panel. Each provider's failure is its own — one signed-out
/// engine must not take the other's numbers off the screen, which is why nothing here returns
/// `Result`.
/// `trigger` says who asked, which decides two different things — see [`Trigger`].
pub async fn fetch_all(engines: Vec<QuotaEngine>, trigger: Trigger) -> Vec<ProviderQuota> {
    let names: Vec<(String, Option<String>)> = engines.iter().map(|e| (e.provider.clone(), e.account_id())).collect();
    let mut running = Vec::with_capacity(engines.len());
    for engine in engines {
        running.push(tokio::spawn(fetch(engine, trigger)));
    }
    let mut out = Vec::with_capacity(running.len());
    for ((provider, account_id), handle) in names.iter().zip(running) {
        // A panicked task is reported as a failed provider rather than propagated: the panel is
        // still owed the other engine's numbers.
        let mut quota = handle.await.unwrap_or_else(|e| failed(provider, &e.to_string()));
        // Stamped here, once, so no reader below has to remember to — every row says whose it is.
        quota.account_id = account_id.clone();
        out.push(quota);
    }
    out
}

/// One provider, through the cache.
pub async fn fetch(engine: QuotaEngine, trigger: Trigger) -> ProviderQuota {
    let provider = engine.provider.as_str();
    let key = engine.key();
    let key = key.as_str();
    let default_freshness = fresh_for(provider);
    let freshness = if trigger == Trigger::ProviderPoll {
        PROVIDER_POLL_FRESH_FOR
    } else {
        default_freshness
    };
    if trigger != Trigger::Refresh {
        if let Some((at, hit)) = cached(key) {
            if at.elapsed() < freshness {
                return hit;
            }
        }
    }

    let uses_cli = default_freshness > FRESH_FOR;
    if trigger == Trigger::Poll && uses_cli {
        return cached(key)
            .map(|(_, previous)| previous)
            .unwrap_or_else(|| pending(provider));
    }

    if uses_cli {
        if trigger == Trigger::Refresh {
            forget(key);
        }
        let reading = refresh_cli(engine.clone(), freshness, trigger == Trigger::Refresh);
        // The full list returns immediately. A targeted poll can wait for its own CLI result.
        if let Some(mut reading) = reading.filter(|_| trigger == Trigger::ProviderPoll) {
            let quota = reading.wait_for(Option::is_some).await.ok().and_then(|done| done.as_ref().cloned());
            if let Some(quota) = quota {
                return quota;
            }
        }
        return cached(key)
            .map(|(_, previous)| previous)
            .unwrap_or_else(|| pending(provider));
    }

    // The system Claude account on a poll, before the keychain has ever answered on this machine:
    // no dialog may come out of a timer, so it serves what the CLI's last run in this app reported
    // and is **not** filed in the cache — otherwise the user's own first open would be handed this
    // placeholder for a minute instead of the read it is meant to start.
    if trigger == Trigger::Poll && provider == "claude" && engine.account.is_none() && !claude::may_read_quietly() {
        let from_run = claude::from_last_run(key);
        if !from_run.limits.is_empty() {
            return from_run;
        }
        return cached(key).map(|(_, previous)| previous).unwrap_or_else(|| pending(provider));
    }

    read_now(&engine).await
}

/// A provider whose request is still out.
///
/// **The empty `fetched_at` is the signal, and it is load-bearing.** No limits, no error and no read
/// time is the one combination that means "not answered yet"; everything else carries the instant it
/// was read, even when what it read was nothing at all. The UI draws it as a "reading…" row.
///
/// It used to be drawn as nothing, on the reasoning that a row about to change is a moving part in
/// a panel read at a glance. That was wrong in the only way that matters: on the first open the
/// CLI-driven providers take seconds, and a working engine that is merely *absent* for a minute is
/// indistinguishable from one that is broken. Reported from a second machine as exactly that.
fn pending(provider: &str) -> ProviderQuota {
    ProviderQuota {
        provider: provider.to_string(),
        limits: Vec::new(),
        plan: String::new(),
        error: String::new(),
        fetched_at: String::new(),
        account_id: None,
    }
}

/// Starts or joins one CLI read per account.
fn refresh_cli(
    engine: QuotaEngine,
    freshness: Duration,
    force: bool,
) -> Option<tokio::sync::watch::Receiver<Option<ProviderQuota>>> {
    type Reading = tokio::sync::watch::Receiver<Option<ProviderQuota>>;
    static IN_FLIGHT: Mutex<Option<HashMap<String, Reading>>> = Mutex::new(None);
    let key = engine.key();
    let mut guard = IN_FLIGHT.lock().ok()?;
    let running = guard.get_or_insert_with(HashMap::new);
    if let Some(reading) = running.get(&key).filter(|reading| reading.has_changed().is_ok()) {
        return Some(reading.clone());
    }
    if !force && attempted_recently(&key, freshness) {
        return None;
    }
    mark_attempt(&key);
    let (done, reading) = tokio::sync::watch::channel(None);
    running.insert(key.clone(), reading.clone());

    tokio::spawn(async move {
        done.send_replace(Some(read_now(&engine).await));
        if let Ok(mut guard) = IN_FLIGHT.lock() {
            if let Some(running) = guard.as_mut() {
                running.remove(&key);
            }
        }
    });
    Some(reading)
}

/// Reads one provider for real and files the result.
async fn read_now(engine: &QuotaEngine) -> ProviderQuota {
    let provider = engine.provider.as_str();
    let key = engine.key();
    let key = key.as_str();
    // An added account is read from its own directory — or, for Claude, from what its last run
    // reported, because this app reads no token for an account it added. See `crate::ai_accounts`.
    let account_dir = |name: &str| engine.account.as_ref().and_then(|a| a.var(name)).map(std::path::PathBuf::from);
    let fresh = match (provider, engine.account.is_some()) {
        ("claude", true) => claude::from_last_run(key),
        ("claude", false) => claude::quota().await,
        ("codex", true) => {
            let direct = match account_dir("CODEX_HOME") {
                Some(dir) => codex::quota_at(dir.join("auth.json")).await,
                None => failed("codex", reason::SIGNED_OUT),
            };
            codex::or_app_server(direct, &engine.binary, engine.account.as_ref(), key).await
        }
        ("codex", false) => codex::or_app_server(codex::quota().await, &engine.binary, None, key).await,
        // The only one handed the binary: it is the only provider whose quota is read by launching
        // the CLI rather than by asking a back end.
        ("gemini", _) => gemini::quota(&engine.binary).await,
        ("grok", _) => grok::quota(&engine.binary, engine.account.as_ref()).await,
        ("opencode", true) => match account_dir("XDG_DATA_HOME") {
            Some(dir) => opencode::quota_at(dir.join("opencode").join("auth.json"), &engine.binary, engine.account.as_ref()).await,
            None => failed("opencode", reason::SIGNED_OUT),
        },
        ("opencode", false) => opencode::quota(&engine.binary).await,
        (other, _) => failed(other, "unsupported"),
    };

    cache_reading(key, fresh, fresh_for(provider) > FRESH_FOR)
}

/// Publish readings with limits, including `from_run|…`: provenance is not a failed read.
fn cache_reading(key: &str, fresh: ProviderQuota, cache_failures: bool) -> ProviderQuota {
    // An endpoint fallback can contain an older run than a successful direct reading we kept.
    // Accept new run data without letting an older snapshot move the account backwards.
    if !fresh.limits.is_empty() {
        if let Some((_, previous)) = cached(key) {
            let older = chrono::DateTime::parse_from_rfc3339(&fresh.fetched_at).ok()
                .zip(chrono::DateTime::parse_from_rfc3339(&previous.fetched_at).ok())
                .is_some_and(|(new, old)| new < old);
            if !previous.limits.is_empty() && older {
                return previous;
            }
        }
    }
    // A failed read falls back to the last good one rather than blanking the row. The stale answer
    // keeps its own `fetched_at`, so "these numbers are from four minutes ago" is visible rather
    // than implied — and the cache clock is *not* reset, so the next poll tries again immediately
    // instead of serving the stale copy for another minute.
    if fresh.limits.is_empty() && !fresh.error.is_empty() {
        if let Some((_, previous)) = cached(key) {
            if !previous.limits.is_empty() {
                return previous;
            }
        }
        // Nothing better to serve. File it — which is what the note on `CACHE` always said this
        // did, and what it did not — but only for the CLI-driven providers, whose retry is now
        // floored by `LAST_ATTEMPT`: an unfiled failure would leave a "reading…" row with no read
        // behind it. The HTTP providers are re-read by the next poll a minute later, so theirs
        // stays honest as it is.
        if cache_failures {
            remember(key, fresh.clone());
        }
        return fresh;
    }

    remember(key, fresh.clone());
    fresh
}

/// Orders a provider's limits for reading, and clamps them to something a bar can honestly claim.
///
/// **By window first, fullness second.** Sorting purely by how full each bar is looked right until
/// Anthropic's three arrived: the week at 46%, the session at 10% and one model's slice of that
/// same week at 0% came out interleaved, so the two halves of the weekly group sat either side of
/// an unrelated row. Grouping by kind keeps a family together — which is the whole reason the
/// scoped row is legible at all — and sorting by fullness inside it still leads with the one about
/// to run out. Within a kind, the unscoped total (the whole week) comes before its per-model
/// slices regardless of fullness, because it is the one the others are a part of.
///
/// The status pill does *not* read this order — it takes the fullest limit across every provider,
/// which is a different question and is sorted separately in `quotaStore`.
fn tighten(mut limits: Vec<QuotaLimit>) -> Vec<QuotaLimit> {
    for limit in &mut limits {
        limit.used_percent = limit.used_percent.clamp(0.0, 100.0);
    }
    limits.sort_by(|a, b| {
        kind_rank(&a.kind)
            .cmp(&kind_rank(&b.kind))
            .then(a.scope.is_empty().cmp(&b.scope.is_empty()).reverse())
            .then(
                b.used_percent
                    .partial_cmp(&a.used_percent)
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
    });
    limits
}

/// Shortest window first: a session runs out today, a week this week, a month this month — and a
/// per-model bucket is only meaningful once you know which window it sits in.
fn kind_rank(kind: &str) -> u8 {
    match kind {
        "session" => 0,
        "weekly" => 1,
        "monthly" => 2,
        _ => 3,
    }
}

#[cfg(test)]
mod cache_tests {
    use super::*;

    fn reading(percent: f64, error: &str, at: &str) -> ProviderQuota {
        ProviderQuota {
            provider: "claude".into(),
            limits: vec![QuotaLimit { kind: "session".into(), scope: String::new(), used_percent: percent, resets_at: String::new() }],
            plan: String::new(), error: error.into(), fetched_at: at.into(), account_id: None,
        }
    }

    #[test]
    fn a_new_run_replaces_and_caches_the_previous_reading() {
        for (key, source) in [("test:new_run", "from_run"), ("test:run_fallback", "from_run|stale")] {
            remember(key, reading(80.0, "", "old"));
            let current = cache_reading(key, reading(3.0, source, "new"), false);
            assert_eq!(current.limits[0].used_percent, 3.0);
            assert_eq!(current.fetched_at, "new");
            let (_, kept) = cached(key).unwrap();
            assert_eq!(kept.limits[0].used_percent, 3.0);
            assert_eq!(kept.error, source);
            forget(key);
        }
    }

    #[test]
    fn an_old_run_does_not_replace_a_newer_direct_reading() {
        let key = "test:older_run";
        remember(key, reading(5.0, "", "2026-11-09T18:00:00Z"));
        let result = cache_reading(key, reading(3.0, "from_run|stale", "2026-11-09T17:00:00Z"), false);
        assert_eq!(result.limits[0].used_percent, 5.0);
        assert_eq!(result.fetched_at, "2026-11-09T18:00:00Z");
        forget(key);
    }

    #[test]
    fn a_failed_read_keeps_the_previous_numbers_and_timestamp() {
        let key = "test:failed_read";
        remember(key, reading(3.0, "from_run", "original"));
        let result = cache_reading(key, failed("claude", reason::STALE), false);
        assert_eq!(result.limits[0].used_percent, 3.0);
        assert_eq!(result.fetched_at, "original");
        forget(key);
    }
}

#[cfg(test)]
mod live {
    //! The one test that proves the endpoints are still there.
    //!
    //! `#[ignore]` because it needs the network, the machine's own signed-in CLIs, and — on macOS —
    //! permission to read Claude Code's keychain item, none of which belong in a normal test run.
    //! Run it by hand when a provider changes something:
    //!
    //! ```text
    //! cargo test --lib ai_quota::live -- --ignored --nocapture
    //! ```
    //!
    //! It asserts almost nothing on purpose. A signed-out machine is a legitimate outcome and would
    //! make a strict assertion fail for the wrong reason; what this is for is *reading* the output.

    /// opencode alone — the one read that goes through its CLI's own server and no keychain.
    #[tokio::test]
    #[ignore = "asks the installed opencode for its plan"]
    async fn what_opencode_itself_says() {
        let binary = crate::ai::find_on_path(crate::ai::engine_for("opencode").default_binary()).expect("opencode is not installed");
        let quota = super::fetch(super::QuotaEngine { provider: "opencode".into(), account: None, binary }, super::Trigger::Refresh).await;
        println!("opencode (read {}) error {:?}", quota.fetched_at, quota.error);
        for limit in &quota.limits {
            println!("  {:<9} {:>6.1}% used  resets {}", limit.kind, limit.used_percent, limit.resets_at);
        }
    }

    #[tokio::test]
    #[ignore = "hits the providers' live endpoints"]
    async fn what_the_providers_actually_say() {
        // Resolved the same way the command does, so this exercises the real thing: an engine that
        // is not installed on this machine is not asked, and simply does not appear below.
        let engines: Vec<super::QuotaEngine> = super::QUOTA_PROVIDERS
            .iter()
            .filter_map(|provider| {
                let binary = crate::ai::engine_for(provider).default_binary().to_string();
                crate::ai::find_on_path(&binary).map(|binary| super::QuotaEngine {
                    provider: provider.to_string(),
                    account: None,
                    binary,
                })
            })
            .collect();
        println!("asking: {:?}", engines.iter().map(|e| &e.provider).collect::<Vec<_>>());

        // Forced, so a cache left warm by an earlier read cannot pass off a stale answer as a live
        // one — which is the whole point of this test.
        let first = super::fetch_all(engines.clone(), super::Trigger::Refresh).await;

        // The CLI-driven providers answer *behind* that call, so the forced pass only started them.
        // Waiting and asking again is the only way this test sees their numbers at all — without
        // it Gemini always prints as pending and a broken subprocess path would look exactly like
        // a working one. `Open` and not `Poll`: a poll deliberately never starts a CLI read, so
        // polling here would wait for something nobody asked for.
        let slow: Vec<&str> = first
            .iter()
            .filter(|quota| quota.fetched_at.is_empty())
            .map(|quota| quota.provider.as_str())
            .collect();
        let report = if slow.is_empty() {
            first
        } else {
            println!("waiting on: {slow:?}");
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            super::fetch_all(engines, super::Trigger::Open).await
        };

        for quota in report {
            println!("\n{} (read {})", quota.provider, quota.fetched_at);
            if !quota.error.is_empty() {
                println!("  no limits: {}", quota.error);
            }
            for limit in &quota.limits {
                println!(
                    "  {:<9} {:<24} {:>6.1}% used  resets {}",
                    limit.kind,
                    if limit.scope.is_empty() { "—" } else { &limit.scope },
                    limit.used_percent,
                    if limit.resets_at.is_empty() { "—" } else { &limit.resets_at },
                );
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------------------------

mod claude {
    use super::*;

    /// The endpoint behind the CLI's own `/usage`. Same OAuth token, same beta header.
    const USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
    /// The keychain item Claude Code writes on macOS. Reading it can prompt the user — see
    /// [`keychain_secret`] for how, and [`may_read_quietly`] for when that is allowed to happen.
    #[cfg(target_os = "macos")]
    const KEYCHAIN_SERVICE: &str = "Claude Code-credentials";

    /// `security`'s exit status for "no such item" (`errSecItemNotFound`, truncated to a byte). Not
    /// a refusal: Claude Code is signed out, or keeps its token in the file instead.
    #[cfg(target_os = "macos")]
    const SECURITY_NOT_FOUND: i32 = 44;

    /// Left in the app's state directory the first time the keychain answered, so a later launch
    /// knows the background poll can read it without raising a dialog.
    #[cfg(target_os = "macos")]
    fn granted_marker() -> std::path::PathBuf {
        crate::paths::state_dir().join("claude-keychain-granted")
    }

    /// Whether the system account can be read **without any chance of a dialog** — what the
    /// background poll (and so the rail rings at startup) is allowed to do.
    ///
    /// True when the token is in `~/.claude/.credentials.json`, which no prompt guards, or when the
    /// keychain has already answered on this machine (the marker). Otherwise the poll stays off the
    /// keychain and serves what the CLI's last run reported, and the first real read waits for the
    /// user to open the limits panel — so the dialog, if there is one, follows something they did.
    pub fn may_read_quietly() -> bool {
        #[cfg(target_os = "macos")]
        {
            if granted_marker().exists() {
                return true;
            }
            config_dir().is_some_and(|dir| dir.join(".credentials.json").exists())
        }
        #[cfg(not(target_os = "macos"))]
        {
            true
        }
    }

    /// Claude Code's keychain secret, read through Apple's own `/usr/bin/security` rather than
    /// in-process.
    ///
    /// **This is what makes "Always Allow" stick.** The keychain remembers that choice against the
    /// *code signature* of whoever asked. Read in-process, that is CodeFlow's — and an ad-hoc
    /// signature changes with every build, so every update was a new app to macOS and the dialog
    /// came back. `/usr/bin/security` is signed by Apple and the same across our updates, so a grant
    /// given to it survives them; and when Claude Code created the item with that same tool, it is
    /// already on the item's access list and there is no dialog at all.
    ///
    /// A Developer ID signature would make the in-process read stable too (see the signing notes in
    /// `.github/workflows/release.yml`); this path stays correct either way.
    ///
    /// `None` when there is no item, or the user refused. A refusal drops the marker, so the poll
    /// goes back to keeping off the keychain instead of asking again every minute.
    #[cfg(target_os = "macos")]
    fn keychain_secret(account: &str) -> Option<String> {
        let output = std::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"])
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        if output.status.success() {
            let _ = std::fs::write(granted_marker(), chrono::Utc::now().to_rfc3339());
            let secret = String::from_utf8(output.stdout).ok()?;
            return Some(secret.trim_end_matches('\n').to_string());
        }
        if output.status.code() != Some(SECURITY_NOT_FOUND) {
            let _ = std::fs::remove_file(granted_marker());
        }
        None
    }

    #[derive(Deserialize)]
    struct Credentials {
        #[serde(rename = "claudeAiOauth")]
        oauth: Option<Oauth>,
    }

    #[derive(Deserialize)]
    struct Oauth {
        #[serde(rename = "accessToken")]
        access_token: String,
        /// Milliseconds since the epoch. Checked before the request purely to tell a *stale*
        /// credential apart from a *rejected* one — a 401 alone cannot say which, and the two have
        /// completely different answers ("run it once" vs "sign in again").
        #[serde(rename = "expiresAt")]
        expires_at: Option<i64>,
    }

    #[derive(Deserialize)]
    struct UsageResponse {
        #[serde(default)]
        limits: Vec<Limit>,
    }

    #[derive(Deserialize)]
    struct Limit {
        /// `session`, `weekly_all` or `weekly_scoped` — the last two collapse into one kind, see
        /// [`map_limits`].
        #[serde(default)]
        kind: String,
        /// How much of the window has been used, 0–100 — already the direction this module reports
        /// in. Optional: a window listed without a figure is not a window at 0% (see [`map_limits`]).
        #[serde(default)]
        percent: Option<f64>,
        #[serde(default)]
        resets_at: Option<String>,
        /// Present on `weekly_scoped`: which model this slice of the week belongs to. Its `id` is
        /// routinely null while `display_name` is not, so the name is the only usable handle.
        #[serde(default)]
        scope: Option<Scope>,
    }

    #[derive(Deserialize)]
    struct Scope {
        model: Option<ScopeModel>,
    }

    #[derive(Deserialize)]
    struct ScopeModel {
        display_name: Option<String>,
    }

    /// Where Claude Code keeps its OAuth token on this platform.
    ///
    /// macOS puts it in the login keychain; the other platforms write
    /// `~/.claude/.credentials.json`. The file is tried on every platform anyway, because a macOS
    /// install configured with `CLAUDE_CODE_USE_KEYCHAIN=0` writes it too and the file costs
    /// nothing to miss.
    fn credentials() -> Option<Credentials> {
        #[cfg(target_os = "macos")]
        {
            let account = std::env::var("USER")
                .or_else(|_| std::env::var("LOGNAME"))
                .unwrap_or_default();
            if !account.is_empty() {
                if let Some(raw) = keychain_secret(&account) {
                    if let Ok(parsed) = serde_json::from_str::<Credentials>(&raw) {
                        return Some(parsed);
                    }
                }
            }
        }

        let raw = std::fs::read_to_string(config_dir()?.join(".credentials.json")).ok()?;
        serde_json::from_str(&raw).ok()
    }

    /// Claude Code's state directory: `$CLAUDE_CONFIG_DIR` when the user has moved it, else
    /// `~/.claude`. The CLI's own resolution, in its own order — see [`super::homes`] for why this
    /// is asked of an environment variable rather than derived from where the binary happens to
    /// live.
    fn config_dir() -> Option<std::path::PathBuf> {
        super::homes::from_env("CLAUDE_CONFIG_DIR").or_else(|| Some(dirs::home_dir()?.join(".claude")))
    }

    /// An added account's windows, from what its last run reported rather than from its token.
    ///
    /// The run prints them anyway (`rate_limit_event`, see `crate::claude::last_rate_limit`), so
    /// for an account this app added it never opens a credential at all — the thing Anthropic's
    /// terms ask a third-party app not to do. The price is freshness: the numbers are as of the
    /// account's last run, which `fetched_at` says, and an account that has not run since the app
    /// started has nothing to show yet.
    pub fn from_last_run(account_key: &str) -> ProviderQuota {
        let Some((limit, at)) = crate::claude::last_rate_limit(account_key) else {
            return failed("claude", reason::NOT_YET);
        };
        let limits = run_limits(&limit, chrono::Utc::now().timestamp());
        if limits.is_empty() {
            return failed("claude", reason::NOT_YET);
        }
        ProviderQuota {
            provider: "claude".to_string(),
            limits: tighten(limits),
            plan: String::new(),
            error: reason::FROM_RUN.to_string(),
            fetched_at: at,
            account_id: None,
        }
    }

    /// The windows a run reported that still apply at `now`: one the CLI did not name (a `0` reset)
    /// is left out rather than drawn as 0% used, and one whose reset has passed is left out too —
    /// its percentage belongs to a window that is over.
    fn run_limits(limit: &crate::ai::AiRateLimit, now: i64) -> Vec<QuotaLimit> {
        let window = |kind: &str, percent: f64, resets_at: i64| {
            (resets_at > now).then(|| QuotaLimit {
                kind: kind.to_string(),
                scope: String::new(),
                used_percent: percent,
                resets_at: chrono::DateTime::from_timestamp(resets_at, 0).map(|d| d.to_rfc3339()).unwrap_or_default(),
            })
        };
        [
            window("session", limit.five_hour_pct, limit.five_hour_resets_at),
            window("weekly", limit.seven_day_pct, limit.seven_day_resets_at),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    /// The system account's limits: read from Anthropic, or — when that read fails and the CLI has
    /// run in this app since it started — what that run reported, with why the read failed. The
    /// endpoint refuses now and then (an expired token this app will not refresh, a 429) while the
    /// CLI keeps working and reporting its windows on every turn; "could not read" over numbers the
    /// app already has was the wrong answer (user report, 2026-10-20).
    pub async fn quota() -> ProviderQuota {
        let read = match backing_off(chrono::Utc::now()) {
            Some(until) => failed("claude", &rate_limited(&until)),
            None => read_endpoint().await,
        };
        if !read.limits.is_empty() || read.error.is_empty() {
            return read;
        }
        let mut from_run = from_last_run("claude");
        if from_run.limits.is_empty() {
            return read;
        }
        from_run.error = format!("{}|{}", reason::FROM_RUN, read.error);
        from_run
    }

    /// Reads the plan limits from Anthropic's endpoint.
    ///
    /// **This never refreshes the token, and that is a decision rather than an omission.** Anthropic
    /// rotates refresh tokens: spending Claude Code's on its behalf and keeping the replacement
    /// here would invalidate the copy the CLI still holds, and the user would find themselves
    /// signed out of their own terminal by a status widget. So an expired credential is reported as
    /// [`reason::STALE`] and left alone — Claude Code refreshes it the next time it runs, including
    /// every time this app runs it, which makes the panel correct exactly when the engine is in use.
    async fn read_endpoint() -> ProviderQuota {
        // Off the runtime, and not as a micro-optimisation: on macOS the first read raises a
        // system dialog asking the user to let this app open Claude Code's keychain item, and
        // `get_password` does not return until they answer it. That is an unbounded wait on a
        // blocking call — left on an async worker it parks one of the runtime's threads for as
        // long as the dialog is on screen.
        let credentials = tokio::task::spawn_blocking(credentials).await.ok().flatten();

        let Some(oauth) = credentials.and_then(|c| c.oauth) else {
            return failed("claude", reason::SIGNED_OUT);
        };

        if let Some(expires_at) = oauth.expires_at {
            if expires_at <= chrono::Utc::now().timestamp_millis() {
                return failed("claude", reason::STALE);
            }
        }

        let response = client()
            .get(USAGE_URL)
            .bearer_auth(&oauth.access_token)
            .header("anthropic-beta", "oauth-2025-04-20")
            .send()
            .await;

        let response = match response {
            Ok(response) => response,
            Err(e) => return failed("claude", &e.to_string()),
        };

        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            // The token was inside its stated lifetime and still refused — a revoked session or a
            // sign-out elsewhere, which is a different problem from an expired one.
            return failed("claude", reason::SIGNED_OUT);
        }
        if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            let retry_after = response.headers().get(reqwest::header::RETRY_AFTER).and_then(|v| v.to_str().ok()).map(str::to_string);
            let until = back_off(retry_after.as_deref(), chrono::Utc::now());
            return failed("claude", &rate_limited(&until));
        }
        if !response.status().is_success() {
            return failed("claude", &format!("HTTP {}", response.status().as_u16()));
        }

        let parsed: UsageResponse = match response.json().await {
            Ok(parsed) => parsed,
            Err(e) => return failed("claude", &e.to_string()),
        };
        clear_back_off();

        let run = crate::claude::last_rate_limit("claude").map(|(limit, _)| limit);
        ProviderQuota {
            provider: "claude".to_string(),
            limits: tighten(without_unmetered_week(map_limits(parsed), run.as_ref())),
            plan: String::new(),
            error: String::new(),
            fetched_at: now_rfc3339(),
            account_id: None,
        }
    }

    /// When the endpoint said `429`: how long this app waits before asking again, and how many
    /// refusals in a row led to it.
    ///
    /// The endpoint is shared with the CLI's own `/usage` and anything else holding the same token,
    /// and it throttles hard. Before this, a refusal was not remembered at all — the panel's
    /// one-a-minute poll, every open and every Refresh went straight back to a back end that was
    /// saying "too many", which is the surest way to stay on its list (user report, 2026-10-20).
    static BACK_OFF: Mutex<Option<(chrono::DateTime<chrono::Utc>, u32)>> = Mutex::new(None);

    /// The first wait when Anthropic gives none, doubled for each refusal in a row up to [`MAX_WAIT`].
    const FIRST_WAIT: i64 = 5 * 60;
    const MAX_WAIT: i64 = 30 * 60;

    /// The moment to ask again, if a refusal is still in force at `now`.
    fn backing_off(now: chrono::DateTime<chrono::Utc>) -> Option<chrono::DateTime<chrono::Utc>> {
        let guard = BACK_OFF.lock().ok()?;
        guard.as_ref().map(|(until, _)| *until).filter(|until| *until > now)
    }

    /// Files a `429` and returns when to ask again: what the response's `Retry-After` said (seconds
    /// or an HTTP date), else [`FIRST_WAIT`] doubled per refusal in a row — clamped either way to
    /// between a minute and an hour.
    fn back_off(retry_after: Option<&str>, now: chrono::DateTime<chrono::Utc>) -> chrono::DateTime<chrono::Utc> {
        let Ok(mut guard) = BACK_OFF.lock() else { return now + chrono::Duration::seconds(FIRST_WAIT) };
        let strikes = guard.as_ref().map(|(_, strikes)| *strikes).unwrap_or(0);
        let until = now + chrono::Duration::seconds(wait_for(retry_after, strikes, now));
        *guard = Some((until, strikes + 1));
        until
    }

    fn wait_for(retry_after: Option<&str>, strikes: u32, now: chrono::DateTime<chrono::Utc>) -> i64 {
        let said = retry_after.map(str::trim).and_then(|value| {
            value.parse::<i64>().ok().or_else(|| {
                chrono::DateTime::parse_from_rfc2822(value).ok().map(|at| (at.with_timezone(&chrono::Utc) - now).num_seconds())
            })
        });
        let wait = said.unwrap_or_else(|| FIRST_WAIT.saturating_mul(1 << strikes.min(4)).min(MAX_WAIT));
        wait.clamp(60, 3_600)
    }

    fn clear_back_off() {
        if let Ok(mut guard) = BACK_OFF.lock() {
            *guard = None;
        }
    }

    fn rate_limited(until: &chrono::DateTime<chrono::Utc>) -> String {
        format!("{}|{}", reason::RATE_LIMITED, until.to_rfc3339())
    }

    /// Anthropic's `limits[]` in this module's terms — a straight pass-through of `percent`, which
    /// already reports consumption, plus the grouping that makes three rows legible.
    ///
    /// **The shape is the CLI's own `/usage`, on purpose.** That panel reads: one *Current session*
    /// window, then a *Weekly limits* group holding *All models* and a row per scoped model. All
    /// three arrive here flat and differing only in a `kind` string, which is how they briefly got
    /// drawn as three unrelated bars — two of which appeared to be the same week twice. So
    /// `weekly_all` and `weekly_scoped` both become `weekly` and are told apart by `scope`: empty
    /// means the whole week, a model name means that model's slice of it. The frontend prints
    /// "Weekly · All models" from exactly that, so the two are visibly the same family.
    fn map_limits(parsed: UsageResponse) -> Vec<QuotaLimit> {
        parsed
            .limits
            .into_iter()
            .filter(|limit| !limit.kind.is_empty())
            // A window listed with no figure is one the plan does not meter — drawn, it was a bar at
            // 0% that never moved.
            .filter_map(|limit| {
                Some(QuotaLimit {
                    kind: if limit.kind == "session" { "session" } else { "weekly" }.to_string(),
                    scope: limit
                        .scope
                        .and_then(|s| s.model)
                        .and_then(|m| m.display_name)
                        .unwrap_or_default(),
                    used_percent: limit.percent?,
                    resets_at: limit.resets_at.unwrap_or_default(),
                })
            })
            .collect()
    }

    /// Drops weekly windows at 0% from an account whose CLI meters only the session.
    ///
    /// Enterprise plans have no weekly cap — only the five-hour session (user, 2026-11-09: «la cuenta
    /// ACHS es enterprise, entonces no tiene límite semanal») — yet the endpoint still lists a week,
    /// at 0% with a reset date, and the panel drew "Semanal 0% usado" for a limit that does not exist.
    /// The CLI's own per-run report is the tell: on such a plan it names the session and never a
    /// week (`seven_day_resets_at` stays 0 across runs). A week that has any use is kept whatever
    /// the runs said: that number is real.
    fn without_unmetered_week(limits: Vec<QuotaLimit>, run: Option<&crate::ai::AiRateLimit>) -> Vec<QuotaLimit> {
        let session_only = run.is_some_and(|r| r.five_hour_resets_at > 0 && r.seven_day_resets_at == 0);
        if !session_only {
            return limits;
        }
        limits.into_iter().filter(|l| !(l.kind == "weekly" && l.used_percent <= 0.0)).collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// What a run reported, as the panel draws it: only windows the CLI named and that are still
        /// open — never a week at 0% the run said nothing about.
        #[test]
        fn a_run_shows_the_windows_it_reported_and_that_still_apply() {
            let limit = crate::ai::AiRateLimit { five_hour_pct: 3.0, five_hour_resets_at: 2_000, seven_day_pct: 0.0, seven_day_resets_at: 0 };
            let limits = run_limits(&limit, 1_000);
            assert_eq!(limits.len(), 1);
            assert_eq!((limits[0].kind.as_str(), limits[0].used_percent), ("session", 3.0));
            assert!(run_limits(&limit, 3_000).is_empty(), "the session rolled over");
            let both = crate::ai::AiRateLimit { seven_day_pct: 40.0, seven_day_resets_at: 9_000, ..limit };
            assert_eq!(run_limits(&both, 1_000).len(), 2);
            let unused_week = crate::ai::AiRateLimit { seven_day_pct: 0.0, ..both };
            let limits = run_limits(&unused_week, 1_000);
            assert_eq!(limits.len(), 2, "a reported week at zero is still a reading");
            assert_eq!(limits[1].used_percent, 0.0);
        }

        /// A `429` is waited out: as long as Anthropic asks, else five minutes doubling per refusal in
        /// a row, never under a minute or over an hour.
        #[test]
        fn a_refusal_is_waited_out_before_asking_again() {
            let now = chrono::DateTime::parse_from_rfc3339("2026-10-20T22:00:00Z").unwrap().with_timezone(&chrono::Utc);
            assert_eq!(wait_for(Some("120"), 0, now), 120);
            assert_eq!(wait_for(Some("Tue, 20 Oct 2026 22:10:00 GMT"), 0, now), 600);
            assert_eq!(wait_for(Some("5"), 0, now), 60, "never sooner than a minute");
            assert_eq!(wait_for(Some("86400"), 0, now), 3_600, "never longer than an hour");
            assert_eq!(wait_for(None, 0, now), 300);
            assert_eq!(wait_for(None, 1, now), 600);
            assert_eq!(wait_for(None, 9, now), 1_800, "capped");
            assert_eq!(wait_for(Some("soon"), 1, now), 600, "an unreadable header is no header");
        }

        /// Trimmed from a real `GET /api/oauth/usage` on a Max plan — the three shapes the endpoint
        /// actually returns, including the scoped bucket whose `scope.model.id` is null while its
        /// `display_name` is not.
        const REAL: &str = r#"{
          "limits": [
            {"kind":"session","group":"session","percent":2,"severity":"normal",
             "resets_at":"2026-08-13T07:29:59.657336+00:00","scope":null,"is_active":false},
            {"kind":"weekly_all","group":"weekly","percent":45,"severity":"normal",
             "resets_at":"2026-08-17T17:00:00.657365+00:00","scope":null,"is_active":true},
            {"kind":"weekly_scoped","group":"weekly","percent":0,"severity":"normal",
             "resets_at":"2026-08-17T16:59:59.657601+00:00",
             "scope":{"model":{"id":null,"display_name":"Fable"},"surface":null},"is_active":false}
          ]
        }"#;

        /// The order and the grouping the CLI's own `/usage` uses: session, then the week, then the
        /// week's per-model slices — not three bars sorted by how full they happen to be.
        #[test]
        fn groups_the_week_with_its_model_slices_and_reports_consumption() {
            let limits = tighten(map_limits(serde_json::from_str(REAL).unwrap()));
            assert_eq!(limits.len(), 3);

            assert_eq!(limits[0].kind, "session");
            assert_eq!(limits[0].scope, "");
            assert_eq!(limits[0].used_percent, 2.0);

            // The whole week leads its group even though the slice below is not fuller.
            assert_eq!(limits[1].kind, "weekly");
            assert_eq!(limits[1].scope, "");
            assert_eq!(limits[1].used_percent, 45.0);
            assert_eq!(limits[1].resets_at, "2026-08-17T17:00:00.657365+00:00");

            assert_eq!(limits[2].kind, "weekly");
            assert_eq!(limits[2].scope, "Fable");
            assert_eq!(limits[2].used_percent, 0.0);
        }

        /// A response with no `limits` is a provider that said nothing, not a provider at zero —
        /// the UI draws no rows for it rather than an empty bar.
        #[test]
        fn missing_limits_is_empty_not_zero() {
            let limits = map_limits(serde_json::from_str("{}").unwrap());
            assert!(limits.is_empty());
        }

        /// A window listed without a figure is not drawn as 0%.
        #[test]
        fn a_window_without_a_percent_is_left_out() {
            let raw = r#"{"limits":[{"kind":"session","percent":9,"resets_at":"2026-11-10T03:30:00Z"},{"kind":"weekly_all","percent":null,"resets_at":"2026-11-10T20:00:00Z"},{"kind":"weekly_all","resets_at":"2026-11-10T20:00:00Z"}]}"#;
            let limits = map_limits(serde_json::from_str(raw).unwrap());
            assert_eq!(limits.len(), 1);
            assert_eq!(limits[0].kind, "session");
        }

        /// Enterprise: the runs name the session and never a week, so the endpoint's week at 0% is a
        /// limit the plan does not have. A week with use, or a plan whose runs report one, keeps it.
        #[test]
        fn a_plan_metered_only_by_session_shows_no_empty_week() {
            let limits = map_limits(serde_json::from_str(REAL).unwrap());
            let enterprise = crate::ai::AiRateLimit { five_hour_pct: 9.0, five_hour_resets_at: 2_000, seven_day_pct: 0.0, seven_day_resets_at: 0 };
            let kept = without_unmetered_week(limits.clone(), Some(&enterprise));
            // The whole week (45%) stays; only the slice at 0% goes.
            assert!(kept.iter().any(|l| l.kind == "weekly" && l.used_percent == 45.0));
            assert!(!kept.iter().any(|l| l.kind == "weekly" && l.used_percent == 0.0));

            let pro = crate::ai::AiRateLimit { seven_day_pct: 2.0, seven_day_resets_at: 9_000, ..enterprise };
            assert_eq!(without_unmetered_week(limits.clone(), Some(&pro)).len(), limits.len());
            assert_eq!(without_unmetered_week(limits.clone(), None).len(), limits.len());
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Gemini / Antigravity
// ---------------------------------------------------------------------------------------------

mod grok {
    //! Read by **asking Grok's agent server**: `grok agent --no-leader stdio` speaks ACP, and its
    //! extension method `_x.ai/billing` answers the plan's window without a session or a model call
    //! (0.8 s on grok 1.0.92). The plain CLI has no such route (see the module docs). An added
    //! account is read as itself — its `GROK_AUTH_PATH` rides on the command.

    use super::*;

    const DEADLINE: Duration = Duration::from_secs(45);

    pub async fn quota(binary: &std::path::Path, account: Option<&crate::ai_accounts::AccountEnv>) -> ProviderQuota {
        let mut command = crate::ai::aux_command(&binary.to_string_lossy());
        command.args(["agent", "--no-leader", "stdio"]);
        if let Some(account) = account {
            account.apply(&mut command);
        }
        crate::proc::own_process_group(&mut command);
        match crate::acp::call_once(command, "_x.ai/billing", serde_json::json!({}), DEADLINE).await {
            Ok(answer) => match parse(&answer) {
                Some((limits, plan)) => ProviderQuota {
                    provider: "grok".to_string(),
                    limits: tighten(limits),
                    plan,
                    error: String::new(),
                    fetched_at: now_rfc3339(),
                    account_id: None,
                },
                None => failed("grok", reason::UNREADABLE),
            },
            Err(error) if signed_out(&error) => failed("grok", reason::SIGNED_OUT),
            Err(error) => failed("grok", &error),
        }
    }

    fn signed_out(error: &str) -> bool {
        let lower = error.to_ascii_lowercase();
        ["auth", "sign in", "login", "unauthorized"].iter().any(|word| lower.contains(word))
    }

    /// `{"config": {"creditUsagePercent", "currentPeriod": {"type", "end"}}, "subscription_tier"}`
    /// as limits and a plan name. `None` when there is no usage figure at all — "could not read",
    /// never "no limits".
    pub(super) fn parse(answer: &serde_json::Value) -> Option<(Vec<QuotaLimit>, String)> {
        let config = answer.get("config")?;
        let used = config.get("creditUsagePercent")?.as_f64()?;
        let period = config.get("currentPeriod");
        let kind = match period.and_then(|p| p.get("type")).and_then(serde_json::Value::as_str).unwrap_or("") {
            t if t.contains("WEEK") => "weekly",
            t if t.contains("MONTH") => "monthly",
            t if t.contains("DAY") || t.contains("HOUR") => "session",
            _ => "weekly",
        };
        let resets_at = period
            .and_then(|p| p.get("end"))
            .or_else(|| config.get("billingPeriodEnd"))
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .to_string();
        let plan = answer.get("subscription_tier").and_then(serde_json::Value::as_str).unwrap_or("").to_ascii_lowercase();
        Some((vec![QuotaLimit { kind: kind.to_string(), scope: String::new(), used_percent: used.clamp(0.0, 100.0), resets_at }], plan))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// The real read: `cargo test --lib live_grok_quota -- --ignored --nocapture`.
        #[tokio::test]
        #[ignore]
        async fn live_grok_quota() {
            let read = quota(std::path::Path::new("grok"), None).await;
            eprintln!("{read:?}");
            assert!(read.error.is_empty(), "{}", read.error);
            assert_eq!(read.limits[0].kind, "weekly");
        }

        #[test]
        fn billing_reads_as_a_weekly_window_and_a_plan() {
            let answer = serde_json::json!({"config": {"creditUsagePercent": 15.0, "currentPeriod": {"type": "USAGE_PERIOD_TYPE_WEEKLY", "start": "2026-11-23T10:49:11.637+00:00", "end": "2026-11-30T10:49:11.637+00:00"}, "prepaidBalance": {"val": 0}}, "subscription_tier": "Free"});
            let (limits, plan) = parse(&answer).unwrap();
            assert_eq!(plan, "free");
            assert_eq!(limits.len(), 1);
            assert_eq!((limits[0].kind.as_str(), limits[0].used_percent), ("weekly", 15.0));
            assert_eq!(limits[0].resets_at, "2026-11-30T10:49:11.637+00:00");
            assert!(parse(&serde_json::json!({"config": {}})).is_none(), "no figure is not zero");
            assert!(signed_out("Authentication required"));
        }
    }
}

// ---------------------------------------------------------------------------------------------

mod gemini {
    //! Read by **asking the CLI**, not its back end.
    //!
    //! This module used to call Google's Code Assist RPC directly
    //! (`v1internal:retrieveUserQuota`) with a token lifted from agy's own credential file. That
    //! worked, and then stopped: on 2026-08-13 `loadCodeAssist` began answering `currentTier: null`
    //! with `free-tier → UNSUPPORTED_CLIENT` ("this client is no longer supported for Gemini Code
    //! Assist for individuals"), so the RPC returned 403 `SUBSCRIPTION_REQUIRED` — while `agy`
    //! itself went on reporting a perfectly good quota in its `/usage` panel. The back end had not
    //! gone away; the *client* had been retired underneath us.
    //!
    //! `agy -p "/usage" --output-format json` is the answer, and is better than the RPC ever was:
    //! it needs no OAuth client, no borrowed refresh token and no assumption about which tier the
    //! account is on, because the CLI resolves all of that itself. It also returns the numbers agy
    //! actually shows — weekly limits **grouped** ("Gemini Models", "Claude and GPT models") —
    //! rather than the per-model Code Assist buckets, which were a different and staler picture.
    //!
    //! It costs a subprocess (~5s) and **spends nothing**: the run reports `num_turns: 0` and zero
    //! tokens, because a slash command never reaches a model. That is why it is read behind the
    //! answer, on a long window, rather than on every panel open — it is the only provider left
    //! that costs a process at all.

    use super::*;

    /// Long enough for a cold CLI to start and reach the back end, short enough that a hung one
    /// does not sit in the process table. The CLI takes the same value, so it gives up on itself
    /// first and the outer guard is only for a CLI that ignores it.
    const PRINT_TIMEOUT: &str = "45s";
    const DEADLINE: Duration = Duration::from_secs(60);

    /// The closing envelope of a print-mode run. Only `command` matters: a slash command puts its
    /// structured result there, while `response` carries the same thing rendered as tab-separated
    /// text — parsing the text would work today and break the first time a column moves.
    #[derive(Deserialize)]
    struct Envelope {
        command: Option<Command>,
    }

    #[derive(Deserialize)]
    struct Command {
        #[serde(default)]
        name: String,
        data: Option<Data>,
    }

    #[derive(Deserialize)]
    struct Data {
        #[serde(default)]
        groups: Vec<Group>,
    }

    /// A family of models that share one allowance — which is the unit agy bills in, so it is the
    /// unit reported here. `"Gemini Models"`, `"Claude and GPT models"`.
    #[derive(Deserialize)]
    struct Group {
        #[serde(default)]
        name: String,
        #[serde(default)]
        buckets: Vec<Bucket>,
    }

    #[derive(Deserialize)]
    struct Bucket {
        /// `weekly`, and whatever else a paid tier reports. Mapped rather than trusted verbatim so
        /// an unknown window still draws with a sensible label.
        #[serde(default)]
        window: String,
        /// How much is **left**, 0–1 — the opposite direction this module reports in.
        #[serde(default)]
        remaining_fraction: f64,
        #[serde(default)]
        reset_time: Option<String>,
    }

    pub async fn quota(binary: &std::path::Path) -> ProviderQuota {
        // Built the way a real run builds one: resolved extension, widened `PATH`, and no console
        // window on Windows. Assembling it here instead is exactly how a spawn site drifts — this
        // one already lacked the `PATH` the CLI needs to find its own helpers.
        let mut command = crate::ai::aux_command(&binary.to_string_lossy());
        command
            .arg("-p")
            .arg("/usage")
            .arg("--output-format")
            .arg("json")
            .arg("--print-timeout")
            .arg(PRINT_TIMEOUT)
            .stdin(std::process::Stdio::null())
            // The deadline below drops this future, and tokio documents that dropping a `Child`
            // does *not* kill the process. The CLI is given `--print-timeout` so it should give up
            // first; this is for the one that ignores it, which would otherwise be left running
            // with nobody holding a handle to it.
            .kill_on_drop(true);

        let run = tokio::time::timeout(DEADLINE, command.output()).await;
        let output = match run {
            Ok(Ok(output)) => output,
            // A CLI that will not start is not a signed-out account, and saying so would send the
            // user to re-authenticate something that is working.
            Ok(Err(e)) => return failed("gemini", &e.to_string()),
            Err(_) => return failed("gemini", "timeout"),
        };

        let stdout = String::from_utf8_lossy(&output.stdout);
        let Some(limits) = parse(&stdout) else {
            // The CLI answered with something this does not recognise — an older build without the
            // `/usage` command, or a sign-in prompt. Nothing to draw, and the one thing that must
            // not be drawn is a claim: this is "could not read", never "has no limits", which is
            // the sentence the empty answer below earns by actually containing a usage payload.
            return failed("gemini", reason::UNREADABLE);
        };

        ProviderQuota {
            provider: "gemini".to_string(),
            limits: tighten(limits),
            plan: String::new(),
            error: String::new(),
            fetched_at: now_rfc3339(),
            account_id: None,
        }
    }

    /// The `/usage` envelope in this module's terms.
    ///
    /// `None` means no usage payload was found at all, which is different from finding one that is
    /// empty: the first is "this CLI cannot tell us", the second is "this account has no windows".
    /// Only the first deserves to be indistinguishable from a provider that was never asked.
    fn parse(stdout: &str) -> Option<Vec<QuotaLimit>> {
        // Two shapes, because print mode has both: one JSON object for the whole run (what it
        // actually emits today, on a single very long line), or that object preceded by progress
        // lines. Whole-input first so a pretty-printed payload parses at all — a line scan would
        // reject every line of it — then a line scan for the prefixed case.
        if let Some(limits) = usage_payload(stdout.trim()) {
            return Some(limits);
        }
        let mut found = None;
        for line in stdout.lines().map(str::trim).filter(|line| line.starts_with('{')) {
            if let Some(limits) = usage_payload(line) {
                // The last one wins: the closing envelope is the one carrying the final answer.
                found = Some(limits);
            }
        }
        found
    }

    /// One candidate JSON blob, if it is a `/usage` result.
    fn usage_payload(candidate: &str) -> Option<Vec<QuotaLimit>> {
        let command = serde_json::from_str::<Envelope>(candidate).ok()?.command?;
        (command.name == "usage")
            .then(|| map_groups(command.data.map(|data| data.groups).unwrap_or_default()))
    }

    fn map_groups(groups: Vec<Group>) -> Vec<QuotaLimit> {
        groups
            .into_iter()
            .flat_map(|group| {
                let name = group.name;
                group.buckets.into_iter().map(move |bucket| QuotaLimit {
                    kind: kind_for(&bucket.window).to_string(),
                    // The group is the scope: two weekly windows that differ only by which models
                    // they cover have to say which, or they read as the same week listed twice.
                    scope: name.clone(),
                    used_percent: (1.0 - bucket.remaining_fraction) * 100.0,
                    resets_at: bucket.reset_time.unwrap_or_default(),
                })
            })
            .collect()
    }

    /// agy's own word for the window, in this module's vocabulary. An unrecognised one falls back
    /// to `model`, which the UI labels by its scope alone — wrong-ish, but never a *wrong window*.
    fn kind_for(window: &str) -> &'static str {
        match window.to_ascii_lowercase().as_str() {
            "weekly" | "week" => "weekly",
            "monthly" | "month" => "monthly",
            "session" | "rolling" | "five_hour" | "5h" => "session",
            _ => "model",
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// Captured verbatim from `agy -p "/usage" --output-format json` on 1.1.12.
        const REAL: &str = r#"{"conversation_id":"","status":"SUCCESS",
          "response":"Gemini Models\tWeekly Limit Remaining\t95%\t2026-08-17T16:17:01Z\n",
          "duration_seconds":0,"num_turns":0,
          "usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},
          "command":{"name":"usage","data":{"description":"Within each group, models share a weekly limit.",
            "groups":[
              {"name":"Gemini Models","description":"Models within this group: Gemini Flash, Gemini Pro",
               "buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","description":"…",
                           "window":"weekly","remaining_fraction":0.9543591737747192,
                           "reset_time":"2026-08-17T16:17:01Z"}]},
              {"name":"Claude and GPT models","description":"Models within this group: Claude Opus, Claude Sonnet, GPT-OSS",
               "buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","description":"…",
                           "window":"weekly","remaining_fraction":0.9323989748954773,
                           "reset_time":"2026-08-14T00:50:48Z"}]}
            ]}}}"#;

        #[test]
        fn each_group_becomes_a_named_weekly_window() {
            let limits = tighten(parse(REAL).expect("a usage payload"));
            assert_eq!(limits.len(), 2);

            // Fullest first, and the fraction is inverted: 0.9324 left is 6.76% used.
            assert_eq!(limits[0].scope, "Claude and GPT models");
            assert_eq!(limits[0].kind, "weekly");
            assert!((limits[0].used_percent - 6.76).abs() < 0.01);
            assert_eq!(limits[0].resets_at, "2026-08-14T00:50:48Z");

            assert_eq!(limits[1].scope, "Gemini Models");
            assert!((limits[1].used_percent - 4.56).abs() < 0.01);
        }

        /// Output with no usage command at all — an older CLI, or a sign-in prompt. It must be
        /// "cannot tell", not "no windows", so the caller can stay silent rather than assert.
        #[test]
        fn output_without_a_usage_command_is_unknown() {
            assert!(parse(r#"{"status":"SUCCESS","response":"hi","command":null}"#).is_none());
            assert!(parse("not json at all").is_none());
        }

        /// A usage command that carries no groups is an account with no windows — a real answer,
        /// and a different one from not having asked.
        #[test]
        fn a_usage_command_with_no_groups_is_an_empty_answer() {
            let empty = r#"{"command":{"name":"usage","data":{"groups":[]}}}"#;
            assert_eq!(parse(empty).map(|l| l.len()), Some(0));
        }
    }
}

// ---------------------------------------------------------------------------------------------
// opencode Go
// ---------------------------------------------------------------------------------------------

mod opencode {
    use super::*;

    /// opencode's own subscription tier. The path is the tell: `zen/go` is the Go plan, while
    /// plain `zen/v1` is the pay-as-you-go one and has no `usage` route at all — asked for it, it
    /// serves the marketing site's 404 page.
    const USAGE_URL: &str = "https://opencode.ai/zen/go/v1/usage";

    /// The key opencode files under this name once `opencode auth login` has added the Go plan.
    /// `opencode` (Zen) and any model provider the user configured sit in the same file and are
    /// deliberately not read: only Go has windows.
    const GO_CREDENTIAL: &str = "opencode-go";

    #[derive(Deserialize)]
    struct Credential {
        key: Option<String>,
    }

    #[derive(Deserialize)]
    struct UsageResponse {
        usage: Option<Windows>,
    }

    #[derive(Deserialize)]
    struct Windows {
        /// The five-hour rolling window.
        rolling: Option<Window>,
        weekly: Option<Window>,
        monthly: Option<Window>,
    }

    #[derive(Deserialize)]
    struct Window {
        /// Consumed, 0–100, already floored server-side. Same direction this module reports in.
        #[serde(default)]
        percent: f64,
        #[serde(rename = "resetsAt", default)]
        resets_at: Option<String>,
    }

    /// Where opencode keeps its credentials.
    ///
    /// It is an XDG data directory, so `XDG_DATA_HOME` wins where it is set and the conventional
    /// `~/.local/share` is the fallback — including on Windows, which is what opencode itself
    /// does rather than using `%APPDATA%`.
    fn auth_path() -> Option<std::path::PathBuf> {
        let base = match std::env::var("XDG_DATA_HOME") {
            Ok(dir) if !dir.trim().is_empty() => std::path::PathBuf::from(dir),
            _ => dirs::home_dir()?.join(".local").join("share"),
        };
        Some(base.join("opencode").join("auth.json"))
    }

    fn go_key(path: &std::path::Path) -> Option<String> {
        let raw = std::fs::read_to_string(path).ok()?;
        let all: std::collections::HashMap<String, Credential> = serde_json::from_str(&raw).ok()?;
        all.get(GO_CREDENTIAL)?.key.clone().filter(|k| !k.is_empty())
    }

    pub async fn quota(binary: &std::path::Path) -> ProviderQuota {
        match auth_path() {
            Some(path) => quota_at(path, binary, None).await,
            None => from_cli(binary, None).await,
        }
    }

    /// The same read, from one account's own `auth.json` — see `crate::ai_accounts`.
    pub async fn quota_at(auth_path: std::path::PathBuf, binary: &std::path::Path, account: Option<&crate::ai_accounts::AccountEnv>) -> ProviderQuota {
        let Some(key) = go_key(&auth_path) else {
            // No Go key on file. On 1.x that is an install signed in to Zen or to a model provider
            // of its own, none of which has a window. On 2.x it is every install: the credentials
            // moved into opencode's own database, signed in with the browser — and the CLI answers
            // for the plan itself.
            return from_cli(binary, account).await;
        };

        let response = match client().get(USAGE_URL).bearer_auth(&key).send().await {
            Ok(response) => response,
            Err(e) => return failed("opencode", &e.to_string()),
        };

        // 403 is `EntitlementError: OpenCode Go subscription required` — a valid key on an account
        // whose subscription is not active. **Not** the same answer as having no key at all: this
        // account has windows waiting behind a subscription, where a Zen-only install has none to
        // wait for. Saying so is the difference between a dead end and a next step.
        if response.status() == reqwest::StatusCode::FORBIDDEN {
            return failed("opencode", reason::NO_PLAN);
        }
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return failed("opencode", reason::SIGNED_OUT);
        }
        if !response.status().is_success() {
            return failed("opencode", &format!("HTTP {}", response.status().as_u16()));
        }

        let parsed: UsageResponse = match response.json().await {
            Ok(parsed) => parsed,
            Err(e) => return failed("opencode", &e.to_string()),
        };

        ProviderQuota {
            provider: "opencode".to_string(),
            limits: tighten(map_windows(parsed)),
            plan: String::new(),
            error: String::new(),
            fetched_at: now_rfc3339(),
            account_id: None,
        }
    }

    /// How long opencode's own answer may take: a quarter of a second from its background
    /// service, under a second from a private server.
    const CLI_DEADLINE: Duration = Duration::from_secs(20);

    /// opencode 2.x, asked itself: `opencode api experimental.usage.limits` (2.4.3, measured
    /// 2026-12-01). It keeps no `auth.json` any more — the account is an OAuth sign-in held in its
    /// database — and its server reports «the OpenCode Go allowance and Console budgets of the
    /// workspace the location is signed in to, or null when it isn't signed in».
    ///
    /// The system account asks the background service, which is already up when opencode is in
    /// use. An added account has its own data folder and the service does not: it gets a private
    /// server (`--standalone`) started in the account's environment. A CLI that has no such
    /// command (1.x) or cannot answer has nothing to draw, as before.
    async fn from_cli(binary: &std::path::Path, account: Option<&crate::ai_accounts::AccountEnv>) -> ProviderQuota {
        let ask = |standalone: bool| {
            let mut command = crate::ai::aux_command(&binary.to_string_lossy());
            command.arg("api");
            if standalone {
                command.arg("--standalone");
            }
            command.arg("experimental.usage.limits");
            command.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).kill_on_drop(true);
            if let Some(account) = account {
                account.apply(&mut command);
            }
            if let Some(home) = dirs::home_dir() {
                command.current_dir(home);
            }
            async move {
                let output = tokio::time::timeout(CLI_DEADLINE, command.output()).await.ok()?.ok()?;
                output.status.success().then(|| String::from_utf8_lossy(&output.stdout).to_string())
            }
        };
        let answer = match account {
            Some(_) => ask(true).await,
            None => match ask(false).await {
                Some(answer) => Some(answer),
                None => ask(true).await,
            },
        };
        match answer.as_deref().and_then(parse_cli) {
            Some(limits) => ProviderQuota {
                provider: "opencode".to_string(),
                limits: tighten(limits),
                plan: String::new(),
                error: String::new(),
                fetched_at: now_rfc3339(),
                account_id: None,
            },
            None => silent(),
        }
    }

    /// `{"data": {"go": {"rolling" | "weekly" | "monthly": {"percent", "limited", "resetsAt"}}}}`,
    /// the instants in milliseconds since the epoch. `None` when it is not that answer at all;
    /// no rows when the workspace has no Go plan (`data` is null signed out, `go` absent on Zen).
    pub(super) fn parse_cli(answer: &str) -> Option<Vec<QuotaLimit>> {
        let value: serde_json::Value = serde_json::from_str(answer.trim()).ok()?;
        let data = value.get("data")?;
        let Some(go) = data.get("go").filter(|go| go.is_object()) else { return Some(Vec::new()) };
        let limits = [("session", "rolling"), ("weekly", "weekly"), ("monthly", "monthly")]
            .into_iter()
            .filter_map(|(kind, name)| {
                let meter = go.get(name)?;
                let percent = meter.get("percent")?.as_f64()?;
                let limited = meter.get("limited").and_then(serde_json::Value::as_bool).unwrap_or(false);
                let resets_at = meter
                    .get("resetsAt")
                    .and_then(serde_json::Value::as_f64)
                    .and_then(|ms| chrono::DateTime::from_timestamp_millis(ms as i64))
                    .map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
                    .unwrap_or_default();
                Some(QuotaLimit {
                    kind: kind.to_string(),
                    scope: String::new(),
                    // A window opencode itself calls limited is spent, whatever it rounded to.
                    used_percent: if limited { 100.0 } else { percent.clamp(0.0, 100.0) },
                    resets_at,
                })
            })
            .collect();
        Some(limits)
    }

    /// A provider with nothing to say and nothing wrong. Distinct from [`failed`]: an empty `error`
    /// is what tells the UI to omit the block rather than explain it.
    fn silent() -> ProviderQuota {
        ProviderQuota {
            provider: "opencode".to_string(),
            limits: Vec::new(),
            plan: String::new(),
            error: String::new(),
            fetched_at: now_rfc3339(),
            account_id: None,
        }
    }

    /// The three named windows in this module's terms. Named rather than a list because that is how
    /// they arrive — three fields, not an array — and each maps to a kind the frontend already
    /// knows how to label.
    fn map_windows(parsed: UsageResponse) -> Vec<QuotaLimit> {
        let Some(usage) = parsed.usage else { return Vec::new() };
        [
            ("session", usage.rolling),
            ("weekly", usage.weekly),
            ("monthly", usage.monthly),
        ]
        .into_iter()
        .filter_map(|(kind, window)| {
            window.map(|window| QuotaLimit {
                kind: kind.to_string(),
                scope: String::new(),
                used_percent: window.percent,
                resets_at: window.resets_at.unwrap_or_default(),
            })
        })
        .collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// The exact shape `packages/console/app/src/routes/zen/go/v1/usage.ts` returns.
        const REAL: &str = r#"{
          "usage": {
            "rolling": {"status":"ok","percent":12,"resetsAt":"2026-08-13T08:00:00.000Z"},
            "weekly":  {"status":"ok","percent":40,"resetsAt":"2026-08-17T00:00:00.000Z"},
            "monthly": {"status":"rate-limited","percent":100,"resetsAt":"2026-09-01T00:00:00.000Z"}
          }
        }"#;

        #[test]
        fn three_windows_shortest_first() {
            let limits = tighten(map_windows(serde_json::from_str(REAL).unwrap()));
            assert_eq!(limits.len(), 3);
            // Ordered by window length, not by fullness — the exhausted month comes last even
            // though it is the one at 100%.
            assert_eq!(limits[0].kind, "session");
            assert_eq!(limits[0].used_percent, 12.0);
            assert_eq!(limits[1].kind, "weekly");
            assert_eq!(limits[1].used_percent, 40.0);
            assert_eq!(limits[2].kind, "monthly");
            assert_eq!(limits[2].used_percent, 100.0);
            assert_eq!(limits[2].resets_at, "2026-09-01T00:00:00.000Z");
        }

        /// What `opencode api experimental.usage.limits` printed on 2.4.3 with a Go plan.
        #[test]
        fn the_cli_s_own_answer_is_three_windows_with_their_resets() {
            let real = r#"{"location":{"directory":"/Users/x"},"data":{"workspace":{"id":"wrk_1","name":"Default","usageURL":"https://opencode.ai/console/wrk_1/activity/overview"},"go":{"rolling":{"percent":59,"limited":false,"resetsAt":1796138575000},"weekly":{"percent":23,"limited":false,"resetsAt":1796601600000},"monthly":{"percent":11,"limited":true,"resetsAt":1798669401000}},"budgets":[]}}"#;
            let limits = tighten(parse_cli(real).unwrap());
            let seen: Vec<(&str, f64)> = limits.iter().map(|l| (l.kind.as_str(), l.used_percent)).collect();
            assert_eq!(seen, vec![("session", 59.0), ("weekly", 23.0), ("monthly", 100.0)], "a window opencode calls limited is spent");
            assert!(limits[0].resets_at.starts_with("20") && limits[0].resets_at.ends_with('Z'), "{}", limits[0].resets_at);
            // Signed out, or a workspace with no Go plan: nothing to draw, and nothing wrong.
            assert_eq!(parse_cli(r#"{"location":{"directory":"/x"},"data":null}"#).map(|l| l.len()), Some(0));
            assert_eq!(parse_cli(r#"{"data":{"workspace":{"id":"w","usageURL":"u"},"budgets":[]}}"#).map(|l| l.len()), Some(0));
            // A 1.x CLI answers with its help text.
            assert!(parse_cli("opencode api: unknown command").is_none());
        }

        /// A 200 that carries no `usage` object is no windows, not three at zero.
        #[test]
        fn no_usage_object_is_no_rows() {
            assert!(map_windows(serde_json::from_str("{}").unwrap()).is_empty());
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------------------------

mod codex {
    use super::*;

    /// The endpoint the Codex CLI itself reads its limits from. Note the path says `wham`, not
    /// `codex`: `backend-api/codex/usage` exists too and answers 403 to a CLI token, which is the
    /// sort of near-miss that looks like an auth problem and is not one.
    const USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";

    #[derive(Deserialize)]
    struct AuthFile {
        tokens: Option<Tokens>,
    }

    #[derive(Deserialize)]
    struct Tokens {
        access_token: Option<String>,
        /// The ChatGPT workspace the key belongs to. Sent as its own header; the token alone is
        /// accepted but answers for no account in particular.
        account_id: Option<String>,
    }

    #[derive(Deserialize)]
    struct UsageResponse {
        /// `free`, `plus`, `pro`… Reported straight through as the plan name, since unlike
        /// Anthropic's this arrives with the limits rather than needing a second request.
        #[serde(default)]
        plan_type: String,
        rate_limit: Option<RateLimit>,
    }

    #[derive(Deserialize)]
    struct RateLimit {
        primary_window: Option<Window>,
        /// Null on plans with a single window — a free account has only the monthly one.
        secondary_window: Option<Window>,
    }

    #[derive(Deserialize)]
    struct Window {
        #[serde(default)]
        used_percent: f64,
        /// How long the window is. This is what names it: the payload calls its windows "primary"
        /// and "secondary", which say nothing about their length and swap meaning between plans.
        #[serde(default)]
        limit_window_seconds: i64,
        /// Unix epoch seconds.
        #[serde(default)]
        reset_at: Option<i64>,
        #[serde(default)]
        reset_after_seconds: Option<i64>,
    }

    /// `$CODEX_HOME`, else `~/.codex` — borrowed from [`crate::codex::codex_home`] rather than
    /// spelled out again, so the directory the quota reads can never drift from the one the engine
    /// reads its model catalogue out of.
    fn auth_path() -> Option<std::path::PathBuf> {
        Some(crate::codex::codex_home()?.join("auth.json"))
    }

    fn tokens_at(path: &std::path::Path) -> Option<Tokens> {
        let raw = std::fs::read_to_string(path).ok()?;
        serde_json::from_str::<AuthFile>(&raw).ok()?.tokens
    }

    pub async fn quota() -> ProviderQuota {
        match auth_path() {
            Some(path) => quota_at(path).await,
            None => failed("codex", reason::SIGNED_OUT),
        }
    }

    /// The same read, from one account's own `auth.json` — see `crate::ai_accounts`.
    pub async fn quota_at(auth_path: std::path::PathBuf) -> ProviderQuota {
        let Some(tokens) = tokens_at(&auth_path) else {
            return failed("codex", reason::SIGNED_OUT);
        };
        let Some(access) = tokens.access_token.filter(|t| !t.is_empty()) else {
            return failed("codex", reason::SIGNED_OUT);
        };

        let mut request = client().get(USAGE_URL).bearer_auth(&access);
        if let Some(account) = tokens.account_id.filter(|a| !a.is_empty()) {
            request = request.header("chatgpt-account-id", account);
        }

        let response = match request.send().await {
            Ok(response) => response,
            Err(e) => return failed("codex", &e.to_string()),
        };

        // The body says `{"code":"token_expired"}` — an ordinary expiry, not a revoked session.
        // Codex refreshes on its next run, so this is the same "use it once" state Claude Code
        // reaches, and this app will not spend the CLI's refresh token for it either.
        if response.status() == reqwest::StatusCode::UNAUTHORIZED {
            return failed("codex", reason::STALE);
        }
        if !response.status().is_success() {
            return failed("codex", &format!("HTTP {}", response.status().as_u16()));
        }

        let parsed: UsageResponse = match response.json().await {
            Ok(parsed) => parsed,
            Err(e) => return failed("codex", &e.to_string()),
        };

        let plan = parsed.plan_type.clone();
        ProviderQuota {
            provider: "codex".to_string(),
            limits: tighten(map_windows(parsed)),
            plan,
            error: String::new(),
            fetched_at: now_rfc3339(),
            account_id: None,
        }
    }

    /// How often a failed direct read may fall back to `codex app-server` — it starts a process, and
    /// a back end that is down for an hour must not mean a process a minute.
    const APP_SERVER_EVERY: Duration = Duration::from_secs(30 * 60);

    static APP_SERVER_TRIED: std::sync::LazyLock<Mutex<HashMap<String, Instant>>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

    /// `direct` when it read, else Codex's own app server (`account/rateLimits/read`, the official
    /// route to the same windows — verified on codex 0.172.0, 2026-11-24), at most once per
    /// [`APP_SERVER_EVERY`] per account. Not for a machine with no sign-in: there is nothing to ask.
    /// The app server is the CLI itself, so a token it refreshes on the way is the CLI's own doing.
    pub async fn or_app_server(direct: ProviderQuota, binary: &std::path::Path, account: Option<&crate::ai_accounts::AccountEnv>, key: &str) -> ProviderQuota {
        if direct.error.is_empty() || direct.error == reason::SIGNED_OUT {
            return direct;
        }
        {
            let Ok(mut tried) = APP_SERVER_TRIED.lock() else { return direct };
            if tried.get(key).is_some_and(|at| at.elapsed() < APP_SERVER_EVERY) {
                return direct;
            }
            tried.insert(key.to_string(), Instant::now());
        }
        match from_app_server(binary, account).await {
            Some(read) => read,
            None => direct,
        }
    }

    async fn from_app_server(binary: &std::path::Path, account: Option<&crate::ai_accounts::AccountEnv>) -> Option<ProviderQuota> {
        let mut command = crate::ai::aux_command(&binary.to_string_lossy());
        command.arg("app-server");
        if let Some(account) = account {
            account.apply(&mut command);
        }
        crate::proc::own_process_group(&mut command);
        let connection = crate::acp::Connection::start(command).ok()?;
        let timeout = Duration::from_secs(30);
        let answer = tokio::time::timeout(timeout, async {
            connection
                .request("initialize", serde_json::json!({"clientInfo": {"name": "codeflow", "title": "CodeFlow", "version": env!("CODEFLOW_VERSION")}}), timeout)
                .await?;
            connection.notify("initialized", serde_json::json!({})).await?;
            connection.request("account/rateLimits/read", serde_json::json!({}), timeout).await
        })
        .await
        .ok()?
        .ok()?;
        let (limits, plan) = parse_app_server(&answer)?;
        Some(ProviderQuota { provider: "codex".to_string(), limits: tighten(limits), plan, error: String::new(), fetched_at: now_rfc3339(), account_id: None })
    }

    /// `account/rateLimits/read`: `rateLimits.primary`/`secondary` of `{usedPercent,
    /// windowDurationMins, resetsAt}` (seconds since the epoch), and `planType`.
    pub(super) fn parse_app_server(answer: &serde_json::Value) -> Option<(Vec<QuotaLimit>, String)> {
        let limits = answer.get("rateLimits")?;
        let windows: Vec<QuotaLimit> = ["primary", "secondary"]
            .iter()
            .filter_map(|slot| limits.get(*slot).filter(|w| w.is_object()))
            .map(|window| {
                let minutes = window.get("windowDurationMins").and_then(serde_json::Value::as_i64).unwrap_or(0);
                let resets = window
                    .get("resetsAt")
                    .and_then(serde_json::Value::as_i64)
                    .and_then(|at| chrono::DateTime::from_timestamp(at, 0))
                    .map(|at| at.to_rfc3339())
                    .unwrap_or_default();
                QuotaLimit {
                    kind: kind_for(minutes * 60).to_string(),
                    scope: String::new(),
                    used_percent: window.get("usedPercent").and_then(serde_json::Value::as_f64).unwrap_or(0.0),
                    resets_at: resets,
                }
            })
            .collect();
        let plan = limits.get("planType").and_then(serde_json::Value::as_str).unwrap_or("").to_string();
        Some((windows, plan))
    }

    fn map_windows(parsed: UsageResponse) -> Vec<QuotaLimit> {
        let Some(rate_limit) = parsed.rate_limit else { return Vec::new() };
        [rate_limit.primary_window, rate_limit.secondary_window]
            .into_iter()
            .flatten()
            .map(|window| QuotaLimit {
                kind: kind_for(window.limit_window_seconds).to_string(),
                scope: String::new(),
                used_percent: window.used_percent,
                resets_at: reset_instant(&window),
            })
            .collect()
    }

    /// Names a window by how long it is.
    ///
    /// The payload's own names are positional — a free account's "primary" is a *month*, while a
    /// paid one's is five hours — so labelling off `primary`/`secondary` would put "Current
    /// session" on a thirty-day window. The boundaries are wide because the server's numbers are
    /// round but not exact (a "weekly" window has arrived as slightly under seven days).
    fn kind_for(window_seconds: i64) -> &'static str {
        match window_seconds {
            s if s <= 0 => "model",
            s if s <= 60 * 60 * 24 => "session",
            s if s <= 60 * 60 * 24 * 10 => "weekly",
            _ => "monthly",
        }
    }

    /// The reset instant as RFC 3339.
    ///
    /// `reset_at` is preferred — an absolute instant survives the trip and the cache — with the
    /// relative `reset_after_seconds` as the fallback, resolved against now at the moment of the
    /// read rather than of the render.
    fn reset_instant(window: &Window) -> String {
        if let Some(at) = window.reset_at.filter(|at| *at > 0) {
            if let Some(at) = chrono::DateTime::from_timestamp(at, 0) {
                return at.to_rfc3339();
            }
        }
        match window.reset_after_seconds.filter(|s| *s > 0) {
            Some(seconds) => (chrono::Utc::now() + chrono::Duration::seconds(seconds)).to_rfc3339(),
            None => String::new(),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn the_app_server_s_rate_limits_read_like_the_usage_endpoint() {
            let answer = serde_json::json!({"rateLimits": {"primary": {"usedPercent": 12, "windowDurationMins": 300, "resetsAt": 1795578061}, "secondary": {"usedPercent": 3, "windowDurationMins": 10080, "resetsAt": 1796164861}, "planType": "plus"}});
            let (limits, plan) = parse_app_server(&answer).unwrap();
            assert_eq!(plan, "plus");
            assert_eq!(limits.iter().map(|l| (l.kind.as_str(), l.used_percent)).collect::<Vec<_>>(), [("session", 12.0), ("weekly", 3.0)]);
            assert!(limits[0].resets_at.starts_with("2026-"));
            assert!(parse_app_server(&serde_json::json!({})).is_none());
        }

        /// A real answer from a free account: one monthly window, no secondary.
        const FREE: &str = r#"{
          "plan_type": "free",
          "rate_limit": {
            "allowed": true,
            "limit_reached": false,
            "primary_window": {"used_percent":0,"limit_window_seconds":2592000,
                               "reset_after_seconds":2592000,"reset_at":1789183766},
            "secondary_window": null
          }
        }"#;

        /// The two-window shape a paid plan reports — five hours and a week.
        const PAID: &str = r#"{
          "plan_type": "plus",
          "rate_limit": {
            "primary_window": {"used_percent":63,"limit_window_seconds":18000,"reset_at":1789183766},
            "secondary_window": {"used_percent":21,"limit_window_seconds":604800,"reset_at":1789583766}
          }
        }"#;

        #[test]
        fn a_free_accounts_primary_window_is_a_month_not_a_session() {
            let limits = tighten(map_windows(serde_json::from_str(FREE).unwrap()));
            assert_eq!(limits.len(), 1);
            // Named by its length, not by being called "primary".
            assert_eq!(limits[0].kind, "monthly");
            assert_eq!(limits[0].used_percent, 0.0);
            assert!(limits[0].resets_at.starts_with("2026-"));
        }

        #[test]
        fn a_paid_accounts_two_windows_are_a_session_and_a_week() {
            let limits = tighten(map_windows(serde_json::from_str(PAID).unwrap()));
            assert_eq!(limits.len(), 2);
            assert_eq!(limits[0].kind, "session");
            assert_eq!(limits[0].used_percent, 63.0);
            assert_eq!(limits[1].kind, "weekly");
            assert_eq!(limits[1].used_percent, 21.0);
        }
    }
}


