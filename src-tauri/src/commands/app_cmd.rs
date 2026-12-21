use tauri::{AppHandle, State};

use crate::db::Db;
use crate::paths;
use crate::tray::QuittingFlag;

/// The only path that actually terminates the process — everything else (title bar close
/// button, Alt+F4, the red traffic light) hides the window instead so background jobs and
/// terminals keep running, so this has to explicitly mark intent before exiting.
///
/// The last thing before exiting is the backup, when the user asked for one on quit: the session
/// that just ended is precisely the one a scheduled backup is most likely not to have caught.
///
/// Asked about unsaved work first, like the tray's Quit and ⌘Q — see `quit_guard`, which does the
/// backup and marks the quit once it is really going ahead.
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::quit_guard::request_quit(&app);
}

/// The in-app equivalent of the Windows installer's "delete my data" uninstall prompt — the
/// only way to get that same choice on macOS, since a DMG install has no uninstaller/hook
/// mechanism to intercept at all. Drops a marker and quits; the actual deletion happens on next
/// launch, before the database is opened (see `paths::reset_marker_path`).
#[tauri::command]
pub fn reset_app_data(app: AppHandle) -> Result<(), String> {
    use tauri::Manager;
    std::fs::write(paths::reset_marker_path(), "").map_err(|e| e.to_string())?;
    // Never held by the unsaved-work question: the user has just asked for everything to go.
    app.state::<crate::quit_guard::QuitGuard>().approve();
    app.state::<QuittingFlag>().mark_quitting();
    app.exit(0);
    Ok(())
}

/// Where this install keeps its files, and whether the layout is in a state worth saying something
/// about.
///
/// The verdict was decided at startup and lives in managed state; only the pre-migration copies are
/// re-read, because Settings has a button that deletes them. See [`crate::migrate::refresh`].
#[tauri::command]
pub fn app_paths(layout: State<crate::migrate::LayoutStatus>) -> crate::migrate::LayoutStatus {
    crate::migrate::refresh(layout.inner())
}

/// Deletes the pre-migration copy of the database left in the old directory, and answers with how
/// many bytes went.
///
/// Not part of "Reset app data" and not automatic: while these files exist, a migration that turned
/// out to be wrong is undone with a rename, so the decision to give that up is the user's.
#[tauri::command]
pub fn delete_legacy_data() -> Result<u64, String> {
    crate::migrate::delete_legacy_copies()
}

/// Clears a recorded migration failure so the next launch tries again.
///
/// Answers without restarting, deliberately: a migration is only safe in the window before the
/// database is opened, and this is called from a process that has already opened one. The frontend
/// asks the user to restart.
#[tauri::command]
pub fn retry_layout_migration() -> Result<(), String> {
    crate::migrate::arm_retry()
}

/// Records that this user was the only person using CodeFlow on this machine, releasing the
/// shared-root check so the migration can run on the next launch.
///
/// A person answers this, not the code, and deliberately: nothing in the database can distinguish
/// "two Windows accounts shared this folder" from "this PC has a second account that never opened
/// CodeFlow", and the guard errs toward asking because the cost of guessing wrong is another
/// person's password vault copied permanently into this user's profile.
#[tauri::command]
pub fn acknowledge_shared_root() -> Result<(), String> {
    crate::migrate::acknowledge_shared_root()
}

/// The statistics screen's whole payload for one window, in hours.
///
/// The only reader of what this app recorded, now that the status bar draws provider quota alone —
/// which is also why the retention sweep rides on this call (see `queries::ai_usage_stats`).
#[tauri::command]
pub fn ai_usage_stats(
    db: State<Db>,
    window_hours: i64,
    account: Option<String>,
) -> Result<crate::ai_usage::UsageStats, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    crate::db::queries::ai_usage_stats(&conn, window_hours, account.as_deref()).map_err(|e| e.to_string())
}

/// What CodeFlow itself added to the runs of the last `days` days, by engine, task and kind of
/// block, in characters (`crate::ai_sent`) — the part of the spend above that the app decides.
#[tauri::command]
pub fn ai_sent_stats(db: State<Db>, days: i64) -> Result<Vec<crate::ai_sent::Total>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    crate::ai_sent::summary(&conn, days).map_err(|e| e.to_string())
}

/// How the work of the last `days` days ended, by kind, by CodeFlow's checks (`harness::outcomes`).
/// A verdict still on record is held against the files as they are now (git, off the database and
/// off the main thread): one about code that changed since is reported stale.
#[tauri::command]
pub async fn ai_outcomes_report(db: State<'_, Db>, days: i64) -> Result<Vec<crate::harness::outcomes::Row>, String> {
    use crate::harness::outcomes;
    let since = chrono::Utc::now().timestamp_millis() - days.clamp(1, 90) * 86_400_000;
    let roots = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        outcomes::roots_to_confirm(&conn, since).map_err(|e| e.to_string())?
    };
    let now = tokio::task::spawn_blocking(move || outcomes::digests_now(&roots)).await.map_err(|e| e.to_string())?;
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    outcomes::report(&conn, since, &now).map_err(|e| e.to_string())
}

/// The last turn a conversation sent to its engine since the app started — every block with its
/// size, and the text as it went: the chat's «Ver lo enviado». `None` when no turn has run yet.
#[tauri::command]
pub fn ai_sent_last(conversation_id: String) -> Option<crate::ai_sent::Sent> {
    crate::ai_sent::last(&conversation_id)
}

/// How much of each provider's plan is left — the counterpart to [`ai_usage_stats`], read from
/// the providers themselves rather than from this app's own records.
///
/// Never fails as a whole. Each provider carries its own error, because "Gemini is signed out" is
/// not a reason to stop showing how much of the Claude week is left.
/// `trigger` is `"poll"`, `"open"` or `"refresh"` — who asked. It decides both whether the cache is
/// bypassed and whether a provider that reads its quota by *running its CLI* may start one, which a
/// background timer must never do: on Windows that flashes a console window at whatever the user
/// was doing. Anything unrecognised is treated as a poll, the most conservative of the three.
///
/// **One filter decides who is asked: is the CLI on this machine.** The binary is resolved exactly
/// as a run would resolve it — the user's `{provider}_binary_path` first, the engine's default
/// second — and a provider whose CLI is nowhere is dropped before any credential is read. That is
/// what stops the panel giving impossible advice: a leftover `auth.json` from an uninstalled CLI
/// still answers "your token expired", and the row then told the user to run an engine they do not
/// have.
///
/// **Routing no longer decides who is asked, only who the pill may compare.** It used to be a
/// second subtractive filter — ask nothing but the global `ai_provider` and the per-task overrides
/// — and the cost of that was a panel titled "plan limits" that quietly omitted plans the user has:
/// an engine you have installed and signed into is one you are about to route something to, and its
/// week not being on screen until you do is the panel losing an engine rather than saving a
/// request. So every installed provider is read and drawn, and the routed set travels beside them
/// (see [`crate::ai_quota::QuotaReport`]) for the one place the distinction still matters — the
/// single number in the status bar, which must not go red over a plan nobody is spending.
///
/// The price is honest and paid only while somebody is looking: an unrouted CLI-driven engine now
/// costs its subprocess too. The desktop's targeted polls ask for one provider at a time.
#[tauri::command]
pub async fn ai_quota_status(
    app: tauri::AppHandle,
    db: State<'_, Db>,
    trigger: Option<String>,
) -> Result<crate::ai_quota::QuotaReport, String> {
    use crate::ai_quota::Trigger;
    let (trigger, provider_filter) = match trigger.as_deref() {
        Some("refresh") => (Trigger::Refresh, None),
        Some("open") => (Trigger::Open, None),
        Some("opencode_poll") => (Trigger::ProviderPoll, Some("opencode")),
        Some("gemini_poll") => (Trigger::ProviderPoll, Some("gemini")),
        Some("grok_poll") => (Trigger::ProviderPoll, Some("grok")),
        _ => (Trigger::Poll, None),
    };

    let (engines, routed) = {
        // Scoped so the lock is released before the awaits below — the reads are a few settings
        // rows, and holding the global mutex across a network call would stall every other command.
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let routed = crate::commands::claude_cmd::routed_providers(&conn)?;
        // Every account of every installed provider: the system one, then each the user added —
        // one row per account in the panel. See `crate::ai_accounts`.
        let accounts = crate::ai_accounts::list(&conn).map_err(|e| e.to_string())?;
        let engines = crate::ai_quota::QUOTA_PROVIDERS
            .iter()
            .filter(|&&provider| provider_filter.is_none_or(|requested| provider == requested))
            .filter_map(|provider| {
                let configured = crate::db::queries::get_setting(&conn, &format!("{provider}_binary_path"))
                    .ok()
                    .flatten()
                    .filter(|path| !path.trim().is_empty());
                let binary = configured
                    .unwrap_or_else(|| crate::ai::engine_for(provider).default_binary().to_string());
                let binary = crate::ai::find_on_path(&binary)?;
                let mut engines = vec![crate::ai_quota::QuotaEngine {
                    provider: provider.to_string(),
                    account: None,
                    binary: binary.clone(),
                }];
                if crate::ai_accounts::supports_accounts(provider) {
                    engines.extend(accounts.iter().filter(|a| a.provider == *provider).map(|account| {
                        crate::ai_quota::QuotaEngine {
                            provider: provider.to_string(),
                            account: Some(crate::ai_accounts::AccountEnv::for_account(provider, &account.id)),
                            binary: binary.clone(),
                        }
                    }));
                }
                Some(engines)
            })
            .flatten()
            .collect::<Vec<_>>();
        // Sorted so the payload is stable between reads: it is compared as a set on the other side,
        // and a `HashSet`'s order is not. Added accounts ride along as `provider|id` — only the ones
        // a preference points at, for the same reason only routed providers are here at all.
        let mut routed = routed.into_iter().collect::<Vec<_>>();
        routed.extend(crate::ai_accounts::referenced(&conn).map_err(|e| e.to_string())?);
        routed.sort();
        (engines, routed)
    };

    let providers = crate::ai_quota::fetch_all(engines, trigger).await;
    // Every reading is offered to the flows that wait on a plan filling up ("Evento de CodeFlow");
    // the trigger's own threshold, once per window, decides (`flows::triggers::app_event`). A window
    // that moved on — a later reset instant, and less of it used — is a plan that renewed.
    static WINDOWS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, (f64, String)>>> =
        std::sync::LazyLock::new(Default::default);
    for provider in &providers {
        for limit in &provider.limits {
            let key = format!("{}|{}|{}|{}", provider.provider, provider.account_id.clone().unwrap_or_default(), limit.kind, limit.scope);
            let before = WINDOWS.lock().ok().and_then(|mut windows| windows.insert(key, (limit.used_percent, limit.resets_at.clone())));
            if let Some((used_before, resets_before)) = before {
                if !resets_before.is_empty() && limit.resets_at != resets_before && limit.used_percent < used_before {
                    crate::flows::triggers::app_event(
                        &app,
                        "aiQuotaReset",
                        serde_json::json!({
                            "provider": provider.provider,
                            "plan": provider.plan,
                            "kind": limit.kind,
                            "scope": limit.scope,
                            "usedPercent": limit.used_percent,
                            "usedBefore": used_before,
                            "resetsAt": limit.resets_at,
                        }),
                    );
                }
            }
            crate::flows::triggers::app_event(
                &app,
                "aiQuotaHigh",
                serde_json::json!({
                    "provider": provider.provider,
                    "plan": provider.plan,
                    "kind": limit.kind,
                    "scope": limit.scope,
                    "usedPercent": limit.used_percent,
                    "resetsAt": limit.resets_at,
                }),
            );
        }
    }
    Ok(crate::ai_quota::QuotaReport { providers, routed })
}

/// Battery level and whether the machine is on mains, or `None` on a machine with no battery.
///
/// `None` is the desktop answer and the UI draws nothing for it — a permanently full icon is a
/// pixel that never changes and stops being read. Cheap enough to poll: a native read, no
/// subprocess, so unlike the quota providers this one can run on a timer without putting a console
/// window on screen.
#[tauri::command]
pub fn power_status() -> Option<crate::power::PowerStatus> {
    crate::power::status()
}

/// The battery-saving level the windows apply — see `crate::power::set_saving`.
#[tauri::command]
pub async fn power_save_set(app: tauri::AppHandle, level: u8) {
    crate::power::set_saving(&app, level).await;
}

/// CPU, memory and disk for the whole machine, plus this app's own share of the first two.
///
/// `(async)` — off the main thread — because unlike the battery this one can walk the process
/// table, which is milliseconds rather than microseconds, and the very first call deliberately
/// sleeps for sysinfo's minimum sampling interval so the first reading carries a real CPU figure
/// instead of a zero (see [`crate::sysload::read`]). Neither belongs on the thread drawing the
/// window.
///
/// `detail` asks for the app's own share, which is the part that needs that process walk. The
/// status bar passes false and the hover panel passes true, so the expensive half is paid while
/// someone is looking at it rather than every 2.5 seconds for the life of the window. The figures
/// come back either way — stale by one poll at worst when it is false.
///
/// Infallible by design: a status bar has nothing to do with an error about a detail nobody asked
/// to be told about, so anything unreadable comes back as zero.
///
/// With `detail` it also says what each open window takes (`windows::memory_by_window`), so the
/// panel can answer "which of these is the heavy one" now that nothing limits how many are open.
#[tauri::command(async)]
pub fn system_load(app: tauri::AppHandle, detail: bool) -> crate::sysload::SystemLoad {
    let mut load = crate::sysload::read(detail);
    if detail {
        load.windows = crate::windows::memory_by_window(&app);
    }
    load
}

/// What the app cannot do without, checked on the first launch after installing.
///
/// Called at most once per installation — the frontend remembers the answer in `app_settings`,
/// beside the tour's own flag and for the same reason (see `requirementsStore`). Cheap regardless:
/// one short-lived subprocess and one file write.
#[tauri::command]
pub fn check_requirements() -> Vec<crate::requirements::Requirement> {
    crate::requirements::check()
}

/// Lists CodeFlow’s external tools, their presence and how to install them. See `tool_setup`.
#[tauri::command(async)]
pub fn tool_setup_status() -> Vec<crate::tool_setup::ToolStatus> {
    crate::tool_setup::status()
}

/// Installs one of them with the command from `tool_setup`'s table, streaming `tool-setup:progress`.
#[tauri::command]
pub async fn tool_setup_install(app: tauri::AppHandle, id: String) -> Result<crate::tool_setup::InstallResult, String> {
    crate::tool_setup::install(&app, &id).await
}

/// Where tool `id` lives, chosen by hand when CodeFlow does not find it (`path`), or that choice
/// forgotten (`None`). Answers the tools' status as it is now. See `tool_paths`.
#[tauri::command(async)]
pub fn tool_setup_set_path(db: State<Db>, id: String, path: Option<String>) -> Result<Vec<crate::tool_setup::ToolStatus>, String> {
    crate::tool_setup::set_path(&db, &id, path.as_deref())?;
    Ok(crate::tool_setup::status())
}

/// A batch of usage counters from the frontend. See `usage_stats`.
#[tauri::command]
pub fn usage_record(db: State<Db>, events: Vec<crate::usage_stats::UsageEvent>) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    crate::usage_stats::record(&conn, &events).map_err(|e| e.to_string())
}

/// The workspace (and open repository) backend-side usage is filed under when it brings none.
#[tauri::command]
pub fn usage_set_context(workspace_id: Option<String>, repo: Option<String>) {
    crate::usage_stats::set_context(workspace_id.as_deref().unwrap_or_default(), repo.as_deref().unwrap_or_default());
}

/// Settings › Estadísticas. `None` workspace is every workspace, `None` repo every repository,
/// `None` days all time.
#[tauri::command]
pub fn usage_report(
    db: State<Db>,
    workspace_id: Option<String>,
    repo: Option<String>,
    days: Option<i64>,
) -> Result<crate::usage_stats::UsageReport, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let scope = crate::usage_stats::Scope { workspace: workspace_id.as_deref(), repo: repo.as_deref(), days };
    crate::usage_stats::report(&conn, &scope).map_err(|e| e.to_string())
}

/// The raw counters of a scope, for «Exportar» (CSV/JSON is written by the frontend).
#[tauri::command]
pub fn usage_rows(
    db: State<Db>,
    workspace_id: Option<String>,
    repo: Option<String>,
    days: Option<i64>,
) -> Result<Vec<crate::usage_stats::RawRow>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let scope = crate::usage_stats::Scope { workspace: workspace_id.as_deref(), repo: repo.as_deref(), days };
    crate::usage_stats::rows(&conn, &scope).map_err(|e| e.to_string())
}

/// Forgets the recorded usage of a scope: one repository, one workspace, or everything.
#[tauri::command]
pub fn usage_clear(db: State<Db>, workspace_id: Option<String>, repo: Option<String>) -> Result<usize, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    crate::usage_stats::clear(&conn, workspace_id.as_deref(), repo.as_deref()).map_err(|e| e.to_string())
}
