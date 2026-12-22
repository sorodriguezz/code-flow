//! Live output and cancellation for AI runs.
//!
//! Every AI feature funnels through [`crate::ai::run`], which used to spawn its CLI and block
//! until the process exited: no output until the end, and no way to stop it. This module is what
//! makes a run observable and interruptible without threading an extra parameter through the
//! dozen operation signatures in `ai.rs` — the command layer wraps its call in [`scoped`], and
//! the plumbing deep inside picks the context up from a task-local.
//!
//! The `run_id` is minted by the frontend *before* it invokes, so it can subscribe to this run's
//! output and hold a cancel handle for it while the command is still in flight. For the flows
//! that already carry a job id (PR review, change analysis) that id doubles as the run id, which
//! is what lets the job list show live output for the row it already renders.

use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

/// Prefix on the error of a run the user stopped, so the frontend can render "cancelled" instead
/// of a red failure banner. Mirrors [`crate::ai::QUOTA_MARKER`]'s role for quota refusals.
pub const CANCELLED_MARKER: &str = "RUN_CANCELLED::";

/// A single emitted line is capped before it crosses the IPC boundary: a CLI that draws a
/// progress bar can produce megabytes on one "line", and the UI only ever shows a tail anyway.
const MAX_LINE_CHARS: usize = 2_000;

/// …except a record the app writes about its own work, which the UI reads whole: an `app_run`
/// script and its steps (`crate::app_script`). Bounded by the script's own limit, plus its title.
const MAX_RECORD_CHARS: usize = 24_000;

/// How many lines of a run are kept for its stored trace. Enough to reconstruct what an agent
/// did, bounded so one chatty run can't bloat the database — the oldest lines are dropped first,
/// since the tail is what explains how a turn ended up where it did.
const MAX_TRACE_LINES: usize = 300;

/// How long a batch of output waits before it goes out as one event.
///
/// A busy agentic turn under `--output-format stream-json --verbose` produces 20-60 lines a
/// second, and one IPC message + one JS callback + one React render *per line* is what makes the
/// window stutter while an agent is thinking. 100ms is the deliberate middle: fast enough that the
/// log still reads as live streaming (ten repaints a second is past what the eye reads as
/// continuous), slow enough that a burst collapses into a single render instead of sixty.
const BATCH_INTERVAL: Duration = Duration::from_millis(100);

/// A batch that reaches this many lines goes out immediately rather than waiting for the tick, so
/// a firehose never builds a queue the user is waiting behind.
const BATCH_MAX_LINES: usize = 32;

/// How long a stopped run is given to exit on its own before it is killed outright.
///
/// Long enough for a Node CLI to flush its session file and shut its MCP servers down, short enough
/// that Stop still reads as immediate — this is a button somebody just pressed, and a spinner that
/// lingers for a second and a half is the longest anyone reads as "working on it".
#[cfg(unix)]
const TERM_GRACE: Duration = Duration::from_millis(1_500);

#[derive(Clone)]
pub struct RunCtx {
    pub app: AppHandle,
    pub run_id: String,
    /// Everything emitted for this run, so a finished turn can still show how it got there.
    /// Shared because the pumps that fill it run in their own tasks.
    ///
    /// A `VecDeque` and not a `Vec` for one reason: the cap is enforced on every single line, and
    /// dropping the oldest of 300 elements out of a `Vec` memmoves the other 299 each time. Serde
    /// writes a `VecDeque` as the same JSON array, so the stored trace is byte-identical.
    trace: Arc<Mutex<VecDeque<TraceLine>>>,
    /// Lines emitted since the last batch went out. See [`flush_batch`].
    batch: Arc<Mutex<Vec<TraceLine>>>,
    engine_session: Arc<Mutex<Option<String>>>,
}

/// One recorded line of a run, in the shape the frontend already renders.
#[derive(Clone, Serialize)]
pub struct TraceLine {
    pub stream: &'static str,
    pub line: String,
}

tokio::task_local! {
    static CURRENT: RunCtx;
}

/// A run's output, several lines at a time — the only output event there is.
///
/// It replaced a per-line `ai:output`, which cost one IPC message, one JS callback and one React
/// render *per line* of a stream that runs at 20-60 lines a second. The two were emitted side by
/// side for exactly as long as it took `aiRunStore` to switch over; the per-line one is gone now
/// that nothing listens for it, and the run log costs one render per 100ms instead of one per line.
/// Same lines, same order — see [`flush_batch`] for how the order is held under a racing flush, and
/// [`Ticker`] for why the tail can never arrive after the run's completion.
#[derive(Clone, Serialize)]
struct AiOutputBatchEvent {
    run_id: String,
    /// In arrival order, oldest first. Never empty — an empty batch is simply not emitted.
    lines: Vec<TraceLine>,
}

/// Which engine and model a run is actually about to use, announced the moment it starts.
///
/// The UI can't work this out on its own: the provider and model are resolved per *task* (review,
/// fix, chat…) from routing overrides the panel showing the run doesn't read, and "working…" with
/// no name on it is the one question every user asks of a run that is taking a while.
#[derive(Clone, Serialize)]
struct AiEngineEvent {
    run_id: String,
    /// The engine's stable provider id — `"claude"`, `"gemini"`, `"codex"`… Sent beside the label
    /// rather than instead of it because the two are for different readers: the label is the word a
    /// person sees, and this is what the frontend keys its brand mark off. Deriving one from the
    /// other would mean matching on a string that [`AiEngine::label`] is explicitly allowed to
    /// rename.
    provider: String,
    /// The engine's display name — "Claude", "Codex", "Cline"…
    engine: String,
    /// The model id this run forces. Empty when nothing was configured and the CLI picks its own
    /// default, which is a real state and shows as the engine alone rather than as a guess.
    model: String,
    /// How much silence the watchdog allows this run before stopping it, in seconds — `None` when
    /// the watchdog is off. The card counts down to it, so a quiet run says when it will end by
    /// itself instead of leaving the user to guess. While a sub-agent is open the allowance is
    /// [`SUBAGENT_IDLE_FACTOR`] times this; the frontend mirrors that.
    idle_limit_secs: Option<u64>,
    /// The added account the run is using; absent for the CLI's own account (and for an engine with
    /// no accounts), which the chip names only where there is more than one to tell apart.
    #[serde(skip_serializing_if = "Option::is_none")]
    account_id: Option<String>,
}

/// "That run is over." See the emit at the end of [`scoped_with_trace`] for why this exists at all
/// when every desktop caller already knows.
#[derive(Clone, Serialize)]
struct AiDoneEvent {
    run_id: String,
}

/// One chunk of a reply as it is being written, on its way to the bubble that is painting it.
///
/// Serialized in camelCase because this is the one event here whose consumer is a *component*
/// rather than the run store: `conversationStore` routes a chunk straight into the message it
/// belongs to, and every other field it handles is camelCase. The rest of this module's events
/// predate that and are read by code that already spells them the other way.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AiChatDeltaEvent {
    run_id: String,
    conversation_id: String,
    message_id: String,
    /// `"text"` or `"thinking"` — see [`crate::ai::AiDeltaKind`], which is what produces it.
    kind: String,
    text: String,
}

type Registry = Mutex<HashMap<String, watch::Sender<bool>>>;

fn registry() -> &'static Registry {
    static REGISTRY: OnceLock<Registry> = OnceLock::new();
    REGISTRY.get_or_init(Registry::default)
}

/// Runs `fut` as an identified, cancellable AI run. A `None` id means "not tracked" — the future
/// runs exactly as before, with no events and no cancel handle, which is what keeps the internal
/// auxiliary calls (model listing, provider probes) out of the UI's run list.
pub async fn scoped<F: Future>(app: AppHandle, run_id: Option<String>, fut: F) -> F::Output {
    scoped_with_trace(app, run_id, fut).await.0
}

/// [`scoped`], plus the run's recorded output. Callers that persist a turn (the chat) use this;
/// everyone else takes [`scoped`] and lets the trace be dropped with the run.
pub async fn scoped_with_trace<F: Future>(
    app: AppHandle,
    run_id: Option<String>,
    fut: F,
) -> (F::Output, Vec<TraceLine>) {
    let Some(run_id) = run_id.filter(|id| !id.trim().is_empty()) else {
        return (fut.await, Vec::new());
    };
    // Registered here rather than at spawn time so a cancel that arrives during the (potentially
    // slow) DB reads and diff building before the process even starts is still observed. A run
    // [`reserve`]d by its caller is already registered — and may already be cancelled, which the
    // future then sees at once — and its caller, not this scope, ends it.
    let reserved = is_reserved(&run_id);
    if let Ok(mut map) = registry().lock() {
        if !(reserved && map.contains_key(&run_id)) {
            let (tx, _) = watch::channel(false);
            map.insert(run_id.clone(), tx);
        }
    }
    let trace = Arc::new(Mutex::new(VecDeque::new()));
    // Kept aside because `app` is about to move into the `RunCtx`, and the completion event below
    // is emitted after that context has been dropped along with the ticker.
    let app_for_done = app.clone();
    let ctx = RunCtx {
        app,
        run_id: run_id.clone(),
        trace: Arc::clone(&trace),
        batch: Arc::new(Mutex::new(Vec::new())),
        engine_session: Arc::new(Mutex::new(None)),
    };
    // The heartbeat that makes a batch feel live: without it a run that goes quiet after twenty
    // lines would sit on them until it produced thirty-two more. `Delay` and not the default
    // burst behaviour, because a tick missed while the machine was busy must not turn into two
    // flushes back to back — there is nothing to catch up on, only the current batch to send.
    let ticker = Ticker(
        {
            let ctx = ctx.clone();
            tokio::spawn(async move {
                let mut tick = tokio::time::interval(BATCH_INTERVAL);
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                loop {
                    tick.tick().await;
                    flush_batch(&ctx);
                }
            })
        },
        ctx.clone(),
    );
    let output = CURRENT.scope(ctx.clone(), fut).await;
    // Dropped here by hand rather than at the end of the scope, because dropping it is what sends
    // the last partial batch (see [`Ticker`]) and that has to happen before this function returns:
    // the caller emits its "this run is done" event the moment it gets control back, and the tail
    // of a run must never arrive after the signal that the run is over.
    drop(ticker);
    let mut collected: Vec<TraceLine> = trace.lock().map(|t| t.iter().cloned().collect()).unwrap_or_default();
    let was_paused = paused().lock().is_ok_and(|runs| runs.contains(&run_id));
    if was_paused {
        let session = ctx.engine_session.lock().ok().and_then(|mut session| session.take());
        if let Some(line) = session {
            collected.push(TraceLine { stream: crate::chat_pause::SESSION_TRACE_STREAM, line });
        }
    }
    // A reserved run spans more than this one scope (a turn that compacts first, then answers): it
    // stays registered — a Stop between the two is still heard — and its `ai:done` is sent once,
    // when the reservation ends, not here after its first half.
    if reserved {
        return (output, collected);
    }
    if let Ok(mut map) = registry().lock() {
        map.remove(&run_id);
    }
    if let Ok(mut by) = cancellers().lock() {
        by.remove(&run_id);
    }
    // "This run is over", said by the run itself.
    //
    // Every desktop caller already knows this — its `invoke` promise resolves — which is why there
    // was no event here. A run started from a *paired phone* has no such promise on this machine:
    // the desktop sees `ai:engine`, shows an agent working, and would then have nothing to tell it
    // the work had finished. The row would sit in the running-agents panel forever.
    //
    // Emitted after `drop(ticker)` on purpose, and the ordering is the whole point: dropping the
    // ticker is what flushes the last partial batch, so the tail of the output is already on the
    // wire before anything says the run is done. A listener can therefore treat this as final.
    let _ = app_for_done.emit("ai:done", AiDoneEvent { run_id: run_id.clone() });
    (output, collected)
}

fn reserved() -> &'static Mutex<std::collections::HashSet<String>> {
    static RESERVED: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    RESERVED.get_or_init(Default::default)
}

fn is_reserved(run_id: &str) -> bool {
    reserved().lock().map(|set| set.contains(run_id)).unwrap_or(false)
}

/// A run registered for its whole turn, before any of the work that precedes the engine.
///
/// [`scoped_with_trace`] registers a run only when its engine call starts, so a Stop pressed while
/// a turn was still preparing (probing MCP servers, searching the knowledge, snapshotting every
/// repository of a workspace) found no run and was dropped — and the turn then ran to the end. A
/// turn that compacts before it answers ran two scopes under one id: the first one's end removed
/// the run and announced `ai:done` before the answer had even started, and a Stop in between was
/// lost the same way. Held for the turn, this keeps the id cancellable throughout, every scope
/// under it sees the same cancel signal, and `ai:done` goes out once, when it is dropped.
pub struct Reservation {
    app: AppHandle,
    run_id: String,
}

/// Reserves `run_id` for a turn — see [`Reservation`]. `None` for an untracked run.
pub fn reserve(app: &AppHandle, run_id: Option<&str>) -> Option<Reservation> {
    let run_id = run_id.map(str::trim).filter(|id| !id.is_empty())?.to_string();
    if let Ok(mut set) = reserved().lock() {
        set.insert(run_id.clone());
    }
    if let Ok(mut map) = registry().lock() {
        map.entry(run_id.clone()).or_insert_with(|| watch::channel(false).0);
    }
    Some(Reservation { app: app.clone(), run_id })
}

impl Reservation {
    /// Whether Stop has been pressed for this run.
    pub fn cancelled(&self) -> bool {
        registry().lock().ok().and_then(|map| map.get(&self.run_id).map(|tx| *tx.borrow())).unwrap_or(false)
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if let Ok(mut set) = reserved().lock() {
            set.remove(&self.run_id);
        }
        let had = registry().lock().map(|mut map| map.remove(&self.run_id).is_some()).unwrap_or(false);
        if let Ok(mut by) = cancellers().lock() {
            by.remove(&self.run_id);
        }
        take_paused(&self.run_id);
        if had {
            let _ = self.app.emit("ai:done", AiDoneEvent { run_id: self.run_id.clone() });
        }
    }
}

/// The batch ticker, plus the promise that whatever it was holding still goes out.
///
/// A guard and not two plain statements after the await, because there is a third way a run can
/// end: the whole future being dropped — a command cancelled out from under us, or the app shutting
/// down mid-run. That path never reaches any line written after the await, and without this it
/// would leak a task ticking every 100ms forever, holding an `AppHandle`, and swallow the last few
/// lines of the run with it. `abort` before the flush is safe in either order: it only takes effect
/// at an await point, and [`flush_batch`] has none.
struct Ticker(tokio::task::JoinHandle<()>, RunCtx);

impl Drop for Ticker {
    fn drop(&mut self) {
        self.0.abort();
        flush_batch(&self.1);
    }
}

/// Sends whatever has accumulated since the last batch, as one event. A no-op when nothing has.
///
/// The take and the emit happen under the same lock on purpose. Two flushes can race — the ticker
/// against a batch that just hit [`BATCH_MAX_LINES`] — and if one took its half and were then
/// preempted before emitting, the other's half would reach the frontend first and the run log
/// would read scrambled. Nothing parks under this lock: `emit` serializes and posts, it never
/// awaits.
fn flush_batch(ctx: &RunCtx) {
    let Ok(mut batch) = ctx.batch.lock() else { return };
    if batch.is_empty() {
        return;
    }
    let lines = std::mem::take(&mut *batch);
    let _ = ctx
        .app
        .emit("ai:output-batch", AiOutputBatchEvent { run_id: ctx.run_id.clone(), lines });
}

/// The run the current task belongs to, if it was started through [`scoped`].
pub fn current() -> Option<RunCtx> {
    CURRENT.try_with(|ctx| ctx.clone()).ok()
}

/// A receiver that flips to `true` when this run is cancelled. `None` when the run isn't tracked
/// (or already finished), in which case callers should never cancel.
pub fn subscribe(run_id: &str) -> Option<watch::Receiver<bool>> {
    registry().lock().ok()?.get(run_id).map(watch::Sender::subscribe)
}

/// Every run that is registered right now, by id.
///
/// The registry is the authority on "is this still going": a run is inserted before its process
/// starts and removed in [`scoped_with_trace`] before `ai:done` is emitted, so anything absent here
/// has finished, whatever a listener that missed the event believes.
///
/// That is what this is for. A phone tails runs from the frames it receives, and a phone whose
/// screen was locked when a run ended never received `ai:done` — the card sat there spinning, with
/// a stop button wired to a run that no longer exists. Asking for the live set on reconnect is the
/// only way to settle it, and it costs one lock and a handful of strings.
pub fn active() -> Vec<String> {
    registry()
        .lock()
        .map(|map| map.keys().cloned().collect())
        .unwrap_or_default()
}

/// Signals cancellation. `false` means there was no such live run — already finished, or the id
/// never existed.
#[track_caller]
pub fn cancel(run_id: &str) -> bool {
    let at = std::panic::Location::caller();
    let Ok(map) = registry().lock() else { return false };
    if map.contains_key(run_id) {
        if let Ok(mut by) = cancellers().lock() {
            by.insert(run_id.to_string(), Canceller::At(at));
        }
    }
    match map.get(run_id) {
        // `send_replace`, not `send`: `send` refuses — and leaves the value unchanged — while no
        // receiver exists, which is exactly the window before the engine subscribes. The value is
        // what a receiver created later reads first, so the Stop is not lost.
        Some(tx) => {
            tx.send_replace(true);
            true
        }
        None => false,
    }
}

/// Where each live run's Stop came from (`file:line` of the [`cancel`] call). A team turn that ends
/// cancelled reads this to tell the user's Stop from anything else that cut it short: before it, every
/// cancelled turn paused its team as «La detuviste», whoever had stopped it (2026-11-30).
fn cancellers() -> &'static Mutex<HashMap<String, Canceller>> {
    static BY: std::sync::OnceLock<Mutex<HashMap<String, Canceller>>> = std::sync::OnceLock::new();
    BY.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Clone, Copy)]
enum Canceller {
    User,
    At(&'static std::panic::Location<'static>),
}

/// What [`take_canceller`] says for a Stop the user asked for (the Stop buttons, from any window
/// or a paired phone — `cancel_ai_run`).
pub const BY_USER: &str = "user";

/// [`cancel`], marked as the user's own Stop.
pub fn cancel_by_user(run_id: &str) -> bool {
    let found = cancel(run_id);
    if found {
        if let Ok(mut by) = cancellers().lock() {
            by.insert(run_id.to_string(), Canceller::User);
        }
    }
    found
}

/// The runs stopped with «Pausar» rather than Stop (`crate::chat_pause`): the same cancel, plus this
/// mark, which the turn reads as it settles to keep what a pause keeps.
fn paused() -> &'static Mutex<std::collections::HashSet<String>> {
    static PAUSED: std::sync::OnceLock<Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    PAUSED.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// [`cancel_by_user`], marked as a pause. `false` when there was no such live run.
pub fn pause_by_user(run_id: &str) -> bool {
    {
        let Ok(mut set) = paused().lock() else { return false };
        set.insert(run_id.to_string());
    }
    let found = cancel_by_user(run_id);
    if !found {
        take_paused(run_id);
    }
    found
}

/// Whether `run_id` was paused, taken off the record.
pub fn take_paused(run_id: &str) -> bool {
    paused().lock().map(|mut set| set.remove(run_id)).unwrap_or(false)
}

/// Who called [`cancel`] for `run_id`, as `file:line` (or [`BY_USER`]), taken off the record — `None` when nothing
/// did (the run ended as a cancellation some other way, such as the app quitting).
pub fn take_canceller(run_id: &str) -> Option<String> {
    cancellers()
        .lock()
        .ok()?
        .remove(run_id)
        .map(|by| match by {
            Canceller::User => BY_USER.to_string(),
            Canceller::At(at) => format!("{}:{}", at.file(), at.line()),
        })
}

/// Resolves once the run is cancelled./// Resolves once the run is cancelled. A run with no cancel channel waits forever, which is
/// exactly what a `select!` arm wants: it simply never wins.
pub async fn cancelled(rx: &mut Option<watch::Receiver<bool>>) {
    match rx {
        Some(rx) => loop {
            if *rx.borrow_and_update() {
                return;
            }
            // The sender is only dropped once the run is over, so a closed channel here means
            // "this can no longer be cancelled" — never "it was".
            if rx.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        },
        None => std::future::pending().await,
    }
}

/// Announces the engine and model a run is starting with. Fire-and-forget, like every other event
/// here: a run whose banner never arrives still runs, it just shows as "working…" with no name.
pub fn emit_engine(ctx: &RunCtx, provider: &str, engine: &str, model: &str, idle_limit: Option<Duration>, account_id: Option<&str>) {
    let _ = ctx.app.emit(
        "ai:engine",
        AiEngineEvent {
            run_id: ctx.run_id.clone(),
            provider: provider.to_string(),
            engine: engine.to_string(),
            model: model.to_string(),
            idle_limit_secs: idle_limit.map(|limit| limit.as_secs()),
            account_id: account_id.map(str::to_string),
        },
    );
}

/// Records one line of a run's output and queues it for the frontend. Blank lines are dropped —
/// the CLIs pad their output generously and the log reads better without the gaps.
pub fn emit_line(ctx: &RunCtx, stream: &'static str, line: &str) {
    const STDOUT: &str = "stdout";
    if stream == STDOUT {
        let codex_session = crate::chat_pause::codex_session(line);
        if let Some(session) = codex_session {
            remember_engine_session(ctx, session);
        }
    }
    push_line(ctx, stream, line, MAX_LINE_CHARS);
}

pub(crate) fn remember_engine_session(ctx: &RunCtx, session: String) {
    if let Ok(mut recorded) = ctx.engine_session.lock() {
        *recorded = Some(session);
    }
}

/// [`emit_line`] for a line the app itself writes for the UI to parse — one JSON record, which a cut
/// at [`MAX_LINE_CHARS`] would leave unreadable. See [`MAX_RECORD_CHARS`].
pub fn emit_record(ctx: &RunCtx, line: &str) {
    push_line(ctx, "stdout", line, MAX_RECORD_CHARS);
}

fn push_line(ctx: &RunCtx, stream: &'static str, line: &str, cap: usize) {
    let line = line.trim_end();
    if line.is_empty() {
        return;
    }
    let line = if line.chars().count() > cap {
        format!("{}…", line.chars().take(cap).collect::<String>())
    } else {
        line.to_string()
    };
    if let Ok(mut trace) = ctx.trace.lock() {
        if trace.len() >= MAX_TRACE_LINES {
            trace.pop_front();
        }
        trace.push_back(TraceLine { stream, line: line.clone() });
    }
    // Queued, not emitted: the line goes out with the next batch — on the 100ms tick, immediately
    // if this one fills the batch, or from the [`Ticker`] guard if the run ends first. This is the
    // only path to the frontend now that `ai:output` is gone, so nothing here may drop a line.
    let full = match ctx.batch.lock() {
        Ok(mut batch) => {
            batch.push(TraceLine { stream, line });
            batch.len() >= BATCH_MAX_LINES
        }
        Err(_) => false,
    };
    if full {
        flush_batch(ctx);
    }
}

/// A turn compacting its conversation before it can go on, or done compacting: CodeFlow's own
/// compaction ahead of a turn that would not fit (`chat_cmd::auto_compact_if_full`). It is silent
/// otherwise — a summary being written prints nothing — and a chat that sits there saying nothing
/// for a minute reads as hung. Claude Code's own compaction needs no event: its `status` lines
/// already reach the run log, and the frontend reads them the same way (`compactionSignal`).
pub fn emit_compacting(app: &AppHandle, run_id: &str, active: bool) {
    let _ = app.emit("ai:compacting", serde_json::json!({ "run_id": run_id, "active": active }));
}

/// One chunk of a reply as it is being written. **Deliberately not routed through
/// [`emit_line`]**, and this is the single most important thing about this function.
///
/// `emit_line` records into a 300-entry ring ([`MAX_TRACE_LINES`], `trace.pop_front()`) that is
/// persisted as the turn's trace: what the agent read, which tools it called, how it got to the
/// answer. A turn run with `--include-partial-messages` emits one frame *per token*, so sending
/// deltas through that path would leave every stored trace holding the last three hundred word
/// fragments of the reply and nothing else — every tool call evicted by the text of the answer the
/// trace sits next to. The reply is already stored, in full, as the message itself.
///
/// It also skips the 100ms batch. The batch exists because the run log is a list nobody reads at
/// sixty renders a second; a chunk here is a character appearing in a sentence somebody is
/// watching, and holding it back for a tenth of a second is exactly the stutter the batch was
/// built to remove from the other stream. The volume is the same either way — this is what the
/// process is already producing — but the destination is a single `useState` write, not a list.
///
/// Fire-and-forget like everything else here: a chunk that fails to emit costs this reply its
/// typing, not its answer, which still arrives whole when the run returns.
///
/// **Not forwarded to a paired phone.** `remotectl::bridge` documents why `ai:output` was dropped
/// in favour of the batch — per-line traffic over a phone's wifi is worse than on the desktop —
/// and token granularity is that argument again, an order of magnitude further along. It is not in
/// `FORWARDED` and must not be added to it.
pub fn emit_delta(ctx: &RunCtx, conversation_id: &str, message_id: &str, kind: &str, text: &str) {
    let _ = ctx.app.emit(
        "ai:chat-delta",
        AiChatDeltaEvent {
            run_id: ctx.run_id.clone(),
            conversation_id: conversation_id.to_string(),
            message_id: message_id.to_string(),
            kind: kind.to_string(),
            text: text.to_string(),
        },
    );
}

/// Stops a run's process **and everything it started**.
///
/// `Child::kill` sends SIGKILL to exactly one process. That was this whole function on Unix, and it
/// is why Stop appeared to do nothing on a run that had been going for a while: every engine here
/// is a Node CLI that spawns children of its own — MCP servers, ripgrep, subagent processes — and a
/// run that has just started has none of them yet while one twenty minutes in has a tree. Killing
/// the root reparented the rest to init, where they carried on working and burning tokens with
/// nothing on screen left to say so.
///
/// So the group is signalled rather than the process. `proc::own_process_group` is the other half:
/// the child is spawned as its own group leader, which makes its pid the group id and makes this
/// safe — a group signal cannot reach back into CodeFlow's own group.
///
/// **SIGTERM, a moment, then SIGKILL.** These CLIs flush a session file and release their MCP
/// servers on SIGTERM, and a run stopped with SIGKILL alone can leave a half-written transcript
/// behind. The grace period is short because Stop is a button somebody just pressed: anything still
/// alive after it gets no further say.
///
/// Windows keeps `taskkill /T /F`, which walks the tree from a pid by itself.
pub async fn kill_tree(child: &mut tokio::process::Child) {
    #[cfg(target_os = "windows")]
    if let Some(pid) = child.id() {
        let killed = crate::proc::command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .await;
        if matches!(killed, Ok(status) if status.success()) {
            return;
        }
    }

    #[cfg(unix)]
    if let Some(pid) = child.id() {
        // The pid *is* the group id — see `proc::own_process_group`. A negative pid is how every
        // Unix names a process group.
        let group = -(pid as i32);
        // Read before anything is signalled: once the root is gone its descendants belong to init,
        // and nothing links them to this run any more. See `stray_groups`.
        let strays = stray_groups(pid);
        // SAFETY: `kill` is async-signal-safe and takes only integers. A group that has already
        // exited answers `ESRCH`, which is why the result is discarded rather than checked: this is
        // "make sure it is gone", not "report whether it was there".
        unsafe { libc::kill(group, libc::SIGTERM) };
        signal_groups(&strays, libc::SIGTERM);
        // Given a chance to leave cleanly, and no more than that.
        if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_ok() {
            // The root is gone, but a descendant that ignored SIGTERM would still be running: the
            // group signal below is what closes that off, and it costs nothing when the group is
            // already empty.
            unsafe { libc::kill(group, libc::SIGKILL) };
            signal_groups(&strays, libc::SIGKILL);
            return;
        }
        unsafe { libc::kill(group, libc::SIGKILL) };
        signal_groups(&strays, libc::SIGKILL);
    }

    let _ = child.kill().await;
}

/// The process groups below `root` that its own group signal cannot reach.
///
/// Claude Code starts every `run_in_background` shell as the leader of a group of its own (seen on
/// 2.1.312: the shell's pgid is its pid, not the CLI's). On SIGTERM the CLI stops those shells
/// itself; on SIGKILL — the second half of a stop, and the end of a quit — it cannot, and they were
/// left running under init, a test suite or a dev server nobody could see any more. So the groups
/// are read off the process table while the tree is still a tree, and signalled with the root's.
#[cfg(unix)]
fn stray_groups(root: u32) -> Vec<i32> {
    let Ok(out) = std::process::Command::new("ps").args(["-A", "-o", "pid=,ppid=,pgid="]).output() else {
        return Vec::new();
    };
    // SAFETY: `getpgrp` takes nothing and cannot fail.
    let own = unsafe { libc::getpgrp() };
    groups_below(&String::from_utf8_lossy(&out.stdout), root as i32, own)
}

/// [`stray_groups`] on a `pid ppid pgid` table. Only a group **led by** one of `root`'s descendants
/// counts — a descendant that joined some other group was put there by someone, and signalling that
/// group would reach processes that are not this run's. Neither `root`'s group nor `own` (the
/// app's) is ever returned.
#[cfg(any(unix, test))]
fn groups_below(table: &str, root: i32, own: i32) -> Vec<i32> {
    let rows: Vec<(i32, i32, i32)> = table
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace().map(str::parse::<i32>);
            match (fields.next(), fields.next(), fields.next()) {
                (Some(Ok(pid)), Some(Ok(ppid)), Some(Ok(pgid))) => Some((pid, ppid, pgid)),
                _ => None,
            }
        })
        .collect();
    let mut below = std::collections::HashSet::new();
    let mut queue = VecDeque::from([root]);
    while let Some(parent) = queue.pop_front() {
        for &(pid, ppid, _) in &rows {
            if ppid == parent && pid != root && below.insert(pid) {
                queue.push_back(pid);
            }
        }
    }
    let mut groups: Vec<i32> = rows
        .iter()
        .filter(|&&(pid, _, pgid)| below.contains(&pid) && pgid == pid && pgid != root && pgid != own && pgid > 1)
        .map(|&(_, _, pgid)| pgid)
        .collect();
    groups.sort_unstable();
    groups.dedup();
    groups
}

#[cfg(unix)]
fn signal_groups(groups: &[i32], signal: libc::c_int) {
    for group in groups {
        // SAFETY: as in `kill_tree`; a group that has already gone answers `ESRCH`.
        unsafe { libc::kill(-group, signal) };
    }
}

// ---------- every AI process, for the moment the app quits ----------
//
// `kill_tree` stops one run whose `Child` somebody is holding. Quitting has to stop all of them and
// holds none — each `Child` lives inside the `ai::spawn_once` that started it — and quitting ends
// in `std::process::exit`, which runs no destructor. So a CLI the quit does not stop by hand is not
// stopped at all, and it is not even in CodeFlow's process group to die with it: it was spawned
// into its own (that is what makes Stop work), so it is reparented to init and carries on editing
// the repository with nothing on screen to say so. The next launch then finds its chain step
// marked interrupted and offers to run it again — into a working copy that engine is still
// writing to.

/// Every AI CLI this process started and has not yet seen exit: pid → the run it belongs to.
fn live() -> &'static Mutex<HashMap<u32, Option<String>>> {
    static LIVE: OnceLock<Mutex<HashMap<u32, Option<String>>>> = OnceLock::new();
    LIVE.get_or_init(Mutex::default)
}

/// How many AI CLI processes are alive — tracked runs and the untracked ones (a commit message, a
/// chat title) alike. «Evitar que el equipo se suspenda» counts them as work in progress.
pub fn live_processes() -> usize {
    live().lock().map(|live| live.len()).unwrap_or(0)
}

/// Set once the app has begun to quit, and never cleared: nothing starts after that point.
static STOPPING: AtomicBool = AtomicBool::new(false);

/// Says which run a listed process is working for now — a warm agent server (`crate::acp`) serves
/// one turn after another, and Stop of a run ends what that run is using.
pub(crate) fn tag_process(pid: u32, run_id: Option<&str>) {
    if let Ok(mut live) = live().lock() {
        if let Some(entry) = live.get_mut(&pid) {
            *entry = run_id.map(str::to_string);
        }
    }
}

/// A process on the list above, for as long as this guard lives — `ai::spawn_once` holds one from
/// the moment its child exists until the child is gone, by every route out.
pub(crate) struct LiveProcess(u32);

impl Drop for LiveProcess {
    fn drop(&mut self) {
        if let Ok(mut live) = live().lock() {
            live.remove(&self.0);
        }
        orphans::forget(self.0);
    }
}

/// Puts a freshly spawned CLI on the quit path's list — and on disk, for the launch after a crash.
pub(crate) fn register_process(pid: u32, run_id: Option<&str>) -> LiveProcess {
    if let Ok(mut live) = live().lock() {
        live.insert(pid, run_id.map(str::to_string));
    }
    orphans::remember(pid);
    LiveProcess(pid)
}

/// The AI processes a crash left behind.
///
/// The quit path stops every CLI by hand (see above). A crash, a force-quit or a `kill -9` runs no
/// quit path at all: each CLI is in a process group of its own, so it is not taken down with the
/// app — it is reparented to init and carries on editing the repository with nothing on screen to
/// say so. So every live CLI is also written to a small file, and the next launch stops the ones
/// still running.
///
/// **Only a process that is provably the one that was started.** A pid alone is not an identity: it
/// is reused, and after a reboot or a long while it names some unrelated program — signalling that
/// would be the app killing the user's work. Each entry carries the process's start time and its
/// executable as `ps` reported them when it was registered, and a process is stopped only when
/// both still match exactly. Anything else is left alone and forgotten.
pub mod orphans {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    fn file() -> std::path::PathBuf {
        crate::paths::state_dir().join("ai_live_processes.json")
    }

    /// pid → identity, as written to [`file`].
    fn known() -> &'static Mutex<HashMap<u32, String>> {
        static KNOWN: OnceLock<Mutex<HashMap<u32, String>>> = OnceLock::new();
        KNOWN.get_or_init(Default::default)
    }

    /// `ps`'s start time and command for `pid`, in the C locale so the same process always reads the
    /// same; `None` when it is not running (or `ps` cannot say).
    #[cfg(unix)]
    pub(crate) fn identity(pid: u32) -> Option<String> {
        let out = std::process::Command::new("ps")
            .env("LC_ALL", "C")
            .args(["-o", "lstart=", "-o", "comm=", "-p", &pid.to_string()])
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !text.is_empty()).then_some(text)
    }

    #[cfg(not(unix))]
    pub(crate) fn identity(_pid: u32) -> Option<String> {
        None
    }

    fn write(map: &HashMap<u32, String>) {
        let path = file();
        if map.is_empty() {
            let _ = std::fs::remove_file(&path);
            return;
        }
        let entries: Vec<serde_json::Value> =
            map.iter().map(|(pid, identity)| serde_json::json!({ "pid": pid, "identity": identity })).collect();
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        // Through a temporary file, so a crash mid-write leaves the previous list, not half of one.
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, serde_json::Value::Array(entries).to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, &path);
        }
    }

    /// Records `pid` — off the calling thread: asking `ps` takes a few milliseconds, and the caller
    /// is the async run that just spawned it.
    pub(super) fn remember(pid: u32) {
        // Never from a unit test: the file is the user's real state directory.
        if cfg!(not(unix)) || cfg!(test) {
            return;
        }
        std::thread::spawn(move || {
            let Some(identity) = identity(pid) else { return };
            // Gone already (a fast run): nothing to remember.
            let still = super::live().lock().map(|live| live.contains_key(&pid)).unwrap_or(false);
            if !still {
                return;
            }
            if let Ok(mut map) = known().lock() {
                map.insert(pid, identity);
                write(&map);
            }
        });
    }

    pub(super) fn forget(pid: u32) {
        if let Ok(mut map) = known().lock() {
            if map.remove(&pid).is_some() {
                write(&map);
            }
        }
    }

    /// The entries of a stored list, by pid. Unreadable entries are skipped.
    pub(crate) fn parse(text: &str) -> Vec<(u32, String)> {
        let Ok(serde_json::Value::Array(entries)) = serde_json::from_str::<serde_json::Value>(text) else { return Vec::new() };
        entries
            .iter()
            .filter_map(|entry| {
                let pid = u32::try_from(entry.get("pid")?.as_u64()?).ok()?;
                let identity = entry.get("identity")?.as_str()?.to_string();
                (pid > 1 && !identity.is_empty()).then_some((pid, identity))
            })
            .collect()
    }

    /// At launch, before any run starts: stops every process the last session left running whose
    /// identity still matches, then forgets the list. Returns the pids it stopped. Blocks for up to
    /// a couple of seconds when there is something to stop — call it off the main thread.
    pub fn sweep() -> Vec<u32> {
        let path = file();
        let Ok(text) = std::fs::read_to_string(&path) else { return Vec::new() };
        let _ = std::fs::remove_file(&path);
        stop_matching(parse(&text))
    }

    /// [`sweep`]'s body, on a parsed list: stops each entry still running as that same process.
    pub(crate) fn stop_matching(entries: Vec<(u32, String)>) -> Vec<u32> {
        let matched: Vec<(u32, String)> =
            entries.into_iter().filter(|(pid, identity)| self::identity(*pid).as_deref() == Some(identity.as_str())).collect();
        let matching: Vec<u32> = matched.iter().map(|(pid, _)| *pid).collect();
        #[cfg(unix)]
        {
            // Still that very process — never merely "something with that pid".
            let same = |pid: u32, identity: &str| self::identity(pid).as_deref() == Some(identity);
            if matching.is_empty() {
                return matching;
            }
            // The groups its descendants lead, read before anything is signalled (`kill_tree`).
            let strays: Vec<i32> = matching.iter().copied().flat_map(super::stray_groups).collect();
            for &pid in &matching {
                // SAFETY: as in `kill_tree`. The pid leads its own group (`proc::own_process_group`).
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGTERM);
                    libc::kill(pid as i32, libc::SIGTERM);
                }
            }
            super::signal_groups(&strays, libc::SIGTERM);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while std::time::Instant::now() < deadline && matched.iter().any(|(pid, identity)| same(*pid, identity)) {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            for (pid, identity) in &matched {
                let pid = *pid;
                // Still the same process after the grace period: it is not stopping on its own.
                if same(pid, identity) {
                    unsafe {
                        libc::kill(-(pid as i32), libc::SIGKILL);
                        libc::kill(pid as i32, libc::SIGKILL);
                    }
                }
            }
            super::signal_groups(&strays, libc::SIGKILL);
        }
        matching
    }
}

/// Whether the app is quitting. A run that ends while this is set ended *because* of it — a
/// cancellation, not a failure — and a run about to start must not.
pub fn stopping() -> bool {
    STOPPING.load(Ordering::SeqCst)
}

/// Stops every AI run and every process each of them started. The quit path, callable from
/// anywhere; **blocks** for at most about `grace`.
///
/// In three steps, each for a reason:
///
/// 1. **The runs are cancelled** through the same channel Stop uses, so each ends as a
///    cancellation. A CLI that merely died under a signal reads as a crash, and a chat or a chain
///    step would file "claude exited with an error (signal: 15)" as the turn's answer — the next
///    launch would then show a failed step, where the truth is "the app closed mid-step", which is
///    what `queries::recover_after_restart` records for a step whose turn never landed.
/// 2. **Every live process group gets SIGTERM directly**, tracked run or not: a commit message is
///    generated with no run id, and a task scheduled on a busy runtime might not reach its own
///    `kill_tree` before the process exits. Windows gets `taskkill /T /F`, which walks the tree.
/// 3. **Whatever is still alive when `grace` runs out gets SIGKILL.** This is a quit; nothing
///    gets a longer say than that.
///
/// Returns the ids of the tracked runs that were in flight, for the caller to record.
pub fn stop_all(grace: Duration) -> Vec<String> {
    STOPPING.store(true, Ordering::SeqCst);
    stop_everything(grace)
}

/// Stops every AI run and CLI process the app has going **without** quitting: the same cancel-then-signal
/// as [`stop_all`], but the quit flag stays down, so the app goes on and new runs can start. For the
/// "Stop All Agents" menu item. Returns the ids of the runs that were in flight.
#[cfg(target_os = "macos")]
pub fn stop_all_runs() -> Vec<String> {
    stop_everything(Duration::from_secs(3))
}

/// [`stop_all`] without raising the quitting flag — the part that does the stopping, kept apart so
/// a test can exercise it without telling the rest of the process it is quitting.
fn stop_everything(grace: Duration) -> Vec<String> {
    let runs: Vec<String> = registry().lock().map(|map| map.keys().cloned().collect()).unwrap_or_default();
    for run_id in &runs {
        cancel(run_id);
    }

    let pids = || -> Vec<u32> { live().lock().map(|live| live.keys().copied().collect()).unwrap_or_default() };
    // Read before anything is signalled, for the reason `kill_tree` gives.
    #[cfg(unix)]
    let strays: Vec<i32> = pids().into_iter().flat_map(stray_groups).collect();
    for pid in pids() {
        terminate(pid);
    }
    #[cfg(unix)]
    signal_groups(&strays, libc::SIGTERM);

    // Polled rather than awaited: this runs on the main thread in the middle of `RunEvent::Exit`,
    // and the runtime that would wake an await is the one whose workers are reaping these very
    // children. An entry leaves the list when its `spawn_once` has seen the child exit.
    let deadline = Instant::now() + grace;
    while Instant::now() < deadline && !pids().is_empty() {
        std::thread::sleep(Duration::from_millis(25));
    }

    #[cfg(unix)]
    for pid in pids() {
        // SAFETY: `kill` takes only integers; a group that has already gone answers `ESRCH`.
        unsafe { libc::kill(-(pid as i32), libc::SIGKILL) };
    }
    #[cfg(unix)]
    signal_groups(&strays, libc::SIGKILL);
    runs
}

/// Asks one process group to end — the quit path's step 2.
fn terminate(pid: u32) {
    #[cfg(unix)]
    {
        // SAFETY: as above. The pid is the group id — see `proc::own_process_group`.
        unsafe { libc::kill(-(pid as i32), libc::SIGTERM) };
    }
    #[cfg(windows)]
    {
        let _ = crate::proc::std_command("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
    }
}

// ---------- the watchdog ----------
//
// A run used to wait for exactly two things: its process exiting, or Stop. A CLI that hangs — a
// stalled network read, an MCP server that never answers, a prompt nobody can see — gives neither,
// and it holds its repository's lease (see `ai_locks`) the whole time: every other engine is told
// that working copy is busy, for ever, and the only cure was quitting the app. So a run that prints
// nothing on either stream for long enough is taken to be hung and stopped, which ends the command
// holding the lease and releases it.

/// The `app_settings` key holding the limit, in whole minutes. `0` turns the watchdog off.
pub const IDLE_TIMEOUT_KEY: &str = "ai_idle_timeout_minutes";

/// What an unset or unreadable setting means. Generous on purpose: an agentic turn prints a line
/// per step, so twenty silent minutes is not a model thinking hard, it is a process nobody is
/// driving any more.
pub const DEFAULT_IDLE_MINUTES: u64 = 20;

/// The most the setting is taken to mean, whatever was typed: a day. Past that "never" is what was
/// meant, and `0` already says it.
const MAX_IDLE_MINUTES: u64 = 24 * 60;

/// The limit the setting's raw value asks for; `None` is "no watchdog".
///
/// Unset, blank or unparseable falls back to the default rather than to "off": a watchdog that a
/// typo quietly disabled would be missed exactly on the day a run hangs.
pub fn idle_limit_from(raw: Option<&str>) -> Option<Duration> {
    let minutes = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(DEFAULT_IDLE_MINUTES);
    (minutes > 0).then(|| Duration::from_secs(minutes.min(MAX_IDLE_MINUTES) * 60))
}

/// The configured limit, read fresh for every run so a change in Settings applies to the next one.
pub fn idle_limit() -> Option<Duration> {
    idle_limit_from(crate::ai_usage::setting(IDLE_TIMEOUT_KEY).as_deref())
}

/// How many times the usual silence a run is allowed while one of its sub-agents is working.
///
/// Claude Code runs a `Task` sub-agent in the background and the parent's stream says nothing until
/// that sub-agent finishes a step — a long step, a long tool, or simply the wait for it to end. That
/// silence is the run working, not hanging: the watchdog stopped such runs for being quiet. Three
/// times, not forever, the same allowance [`crate::ai::AiEngine::quiet_while_working`] gets: a
/// sub-agent can hang too. Mirrored by `SUBAGENT_IDLE_FACTOR` in `AiRunLog.tsx`.
pub const SUBAGENT_IDLE_FACTOR: u32 = 3;

/// When a run last printed anything, on either stream — and which of its sub-agents and background
/// tasks are still out. Cheap to clone and to touch: the pumps touch it on every read.
#[derive(Clone)]
pub struct Activity {
    started: Instant,
    /// Milliseconds after `started` of the last output.
    last_ms: Arc<AtomicU64>,
    /// Sub-agents the run started and has not heard back from, by the CLI's task id.
    subagents: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    /// Everything the run left working in the background — a `run_in_background` shell as much as a
    /// sub-agent — by task id. Claude Code keeps its process alive after the turn's answer until
    /// these end, then answers again; the silence in between is the run waiting, not hanging.
    background: Arc<std::sync::Mutex<std::collections::HashSet<String>>>,
    /// What is known of each background task, in the order they started.
    tasks: Arc<std::sync::Mutex<Vec<BackgroundTask>>>,
    /// How long this run waits on them without news, when the user said otherwise than the setting.
    wait: Arc<std::sync::Mutex<Option<BackgroundWait>>>,
}

/// The user's own answer to "how long do I wait without news?" ([`set_background_wait`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BackgroundWait {
    AsLongAsItTakes,
    For(Duration),
}

/// One task a run left in the background. `output` is the file its shell writes, when it has one.
#[derive(Default)]
struct BackgroundTask {
    id: String,
    label: String,
    output: Option<std::path::PathBuf>,
    /// Bytes of `output` already looked at.
    seen: u64,
    /// The end of what it printed, for one whose output comes in the engine's own stream, and
    /// whether that grew since the last look.
    said: String,
    fresh: bool,
    last_line: String,
}

impl Activity {
    pub fn new() -> Self {
        Activity {
            started: Instant::now(),
            last_ms: Arc::new(AtomicU64::new(0)),
            subagents: Arc::default(),
            background: Arc::default(),
            tasks: Arc::default(),
            wait: Arc::default(),
        }
    }

    fn with_task(&self, id: &str, change: impl FnOnce(&mut BackgroundTask)) {
        let Ok(mut tasks) = self.tasks.lock() else { return };
        let at = tasks.iter().position(|task| task.id == id).unwrap_or_else(|| {
            tasks.push(BackgroundTask { id: id.to_string(), ..Default::default() });
            tasks.len() - 1
        });
        change(&mut tasks[at]);
    }

    pub fn task_named(&self, id: &str, label: &str) {
        self.with_task(id, |task| task.label = label.trim().to_string());
    }

    /// Where a background shell writes. Only the file the CLI names after the task is taken: the
    /// path comes out of a run's output, and nothing else is read on its word.
    pub fn task_output(&self, id: &str, path: &str) {
        let path = std::path::PathBuf::from(path);
        if !id.is_empty() && path.is_absolute() && path.file_name().is_some_and(|name| [format!("{id}.output"), format!("{id}.out")].contains(&name.to_string_lossy().into_owned())) {
            self.with_task(id, |task| task.output = Some(path));
        }
    }

    /// Where a background shell writes, found by the app itself rather than read off the output.
    pub fn task_follows(&self, id: &str, path: std::path::PathBuf) {
        self.with_task(id, |task| task.output = Some(path));
    }

    /// More output of a task that writes to no file.
    pub fn task_said(&self, id: &str, text: &str) {
        self.with_task(id, |task| {
            task.said.push_str(text);
            if task.said.len() > 2 * TAIL_BYTES as usize {
                let mut cut = task.said.len() - TAIL_BYTES as usize;
                while !task.said.is_char_boundary(cut) {
                    cut += 1;
                }
                task.said.drain(..cut);
            }
            task.fresh = true;
        });
    }

    /// The last lines of what a task printed ([`Activity::task_said`]).
    pub fn said_by(&self, id: &str) -> String {
        self.tasks.lock().ok().and_then(|tasks| tasks.iter().find(|task| task.id == id).map(|task| last_lines(&task.said, false))).unwrap_or_default()
    }

    fn wait_override(&self) -> Option<BackgroundWait> {
        self.wait.lock().ok().and_then(|wait| *wait)
    }

    /// What each task's output gained since the last look: its id and its last lines. Growing counts
    /// as the run being alive — a long test suite talks to its file, not to the CLI.
    fn read_tasks(&self) -> Vec<(String, String)> {
        let Ok(mut tasks) = self.tasks.lock() else { return Vec::new() };
        let mut grown = Vec::new();
        for task in tasks.iter_mut() {
            let Some(path) = &task.output else {
                if std::mem::take(&mut task.fresh) {
                    let tail = last_lines(&task.said, false);
                    if let Some(last) = tail.lines().rev().map(str::trim).find(|line| !line.is_empty()) {
                        task.last_line = last.chars().take(200).collect();
                    }
                    grown.push((task.id.clone(), tail));
                }
                continue;
            };
            let Ok(size) = std::fs::metadata(path).map(|meta| meta.len()) else { continue };
            if size == task.seen {
                continue;
            }
            task.seen = size;
            let Some(tail) = output_tail(path, size) else { continue };
            if let Some(last) = tail.lines().rev().map(str::trim).find(|line| !line.is_empty()) {
                task.last_line = last.chars().take(200).collect();
            }
            grown.push((task.id.clone(), tail));
        }
        drop(tasks);
        if !grown.is_empty() {
            self.touch();
        }
        grown
    }

    pub fn background_started(&self, task_id: &str) {
        if let Ok(mut open) = self.background.lock() {
            open.insert(task_id.to_string());
        }
    }

    pub fn background_ended(&self, task_id: &str) {
        if let Ok(mut open) = self.background.lock() {
            open.remove(task_id);
        }
    }

    /// The CLI's own list of what is still running in the background, which replaces ours: it is the
    /// truth, and it also covers a task whose start this run never saw.
    pub fn background_is(&self, task_ids: impl IntoIterator<Item = String>) {
        if let Ok(mut open) = self.background.lock() {
            *open = task_ids.into_iter().collect();
        }
    }

    /// Whether the run is waiting on work it started: a sub-agent, or a background task.
    pub fn waiting_on_tasks(&self) -> bool {
        self.subagents_open() || self.background.lock().map(|open| !open.is_empty()).unwrap_or(false)
    }

    pub fn subagent_started(&self, task_id: &str) {
        if let Ok(mut open) = self.subagents.lock() {
            open.insert(task_id.to_string());
        }
    }

    pub fn subagent_ended(&self, task_id: &str) {
        if let Ok(mut open) = self.subagents.lock() {
            open.remove(task_id);
        }
    }

    /// Whether a sub-agent of this run is still working.
    pub fn subagents_open(&self) -> bool {
        self.subagents.lock().map(|open| !open.is_empty()).unwrap_or(false)
    }

    pub fn touch(&self) {
        self.last_ms.store(self.started.elapsed().as_millis() as u64, Ordering::Relaxed);
    }

    /// How long the run has been silent. From its start, if it has never said anything.
    pub fn quiet_for(&self) -> Duration {
        self.started.elapsed().saturating_sub(Duration::from_millis(self.last_ms.load(Ordering::Relaxed)))
    }
}

impl Default for Activity {
    fn default() -> Self {
        Self::new()
    }
}

/// How much more silence `limit` allows after `quiet_for` of it — `None` once it is used up.
pub fn idle_remaining(limit: Duration, quiet_for: Duration) -> Option<Duration> {
    limit.checked_sub(quiet_for).filter(|left| !left.is_zero())
}

/// Resolves, with the limit that was reached, once the run has been silent for `limit`. With no
/// limit it never resolves — which is what a `select!` arm for a switched-off watchdog wants.
///
/// A sleep to the deadline and a re-check, rather than a tick: a chatty run moves the deadline on
/// every line, and waking once per deadline costs one timer however much it prints.
pub async fn gone_quiet(activity: &Activity, limit: Option<Duration>) -> Duration {
    let Some(limit) = limit else { return std::future::pending().await };
    loop {
        // Re-read each time round: a sub-agent or a background task opening or ending moves the
        // deadline both ways.
        let allowed = match activity.wait_override().filter(|_| activity.waiting_on_tasks()) {
            Some(BackgroundWait::AsLongAsItTakes) => {
                tokio::time::sleep(Duration::from_secs(5)).await;
                continue;
            }
            Some(BackgroundWait::For(time)) => time,
            None if activity.waiting_on_tasks() => limit * SUBAGENT_IDLE_FACTOR,
            None => limit,
        };
        match idle_remaining(allowed, activity.quiet_for()) {
            None => return allowed,
            // Capped, so a sub-agent that ends while this sleeps toward its longer deadline is
            // noticed within half a minute rather than at that deadline.
            Some(left) => tokio::time::sleep(left.min(Duration::from_secs(30))).await,
        }
    }
}

/// How often a run's background output is looked at.
const BACKGROUND_TICK: Duration = Duration::from_secs(2);
const TAIL_BYTES: u64 = 8 * 1024;
const TAIL_LINES: usize = 60;

/// The last lines of a task's output as a person would read them: no escape codes, and a progress
/// bar that rewrites its line shown once, as it stands.
fn output_tail(path: &std::path::Path, size: u64) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let from = size.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    Some(last_lines(&String::from_utf8_lossy(&bytes), from > 0))
}

/// `cut`: the text starts in the middle of a line, which is left out.
fn last_lines(text: &str, cut: bool) -> String {
    let text = crate::ai::strip_ansi(text);
    let text = if cut { text.split_once('\n').map_or(text.as_str(), |(_, rest)| rest) } else { text.as_str() };
    let lines: Vec<&str> = text.lines().map(|line| line.trim_end_matches('\r').rsplit('\r').next().unwrap_or_default().trim_end()).collect();
    lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n")
}

/// New output of one background task: its last lines, replacing the ones sent before.
#[derive(Clone, Serialize)]
struct AiBackgroundEvent<'a> {
    run_id: &'a str,
    task_id: &'a str,
    tail: &'a str,
}

/// The wait on background work changed: its limit in seconds (`null`, as long as it takes), and
/// whether the count started again.
#[derive(Clone, Serialize)]
struct AiBackgroundWaitEvent<'a> {
    run_id: &'a str,
    limit_secs: Option<u64>,
    restarted: bool,
}

fn waiting_runs() -> &'static Mutex<HashMap<String, Activity>> {
    static WAITING: OnceLock<Mutex<HashMap<String, Activity>>> = OnceLock::new();
    WAITING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Follows what a run's background tasks print for as long as this is held, and lets the user
/// change how long they are waited for.
pub struct BackgroundWatch {
    run_id: Option<String>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for BackgroundWatch {
    fn drop(&mut self) {
        self.task.abort();
        if let Some(run_id) = &self.run_id {
            if let Ok(mut runs) = waiting_runs().lock() {
                runs.remove(run_id);
            }
        }
    }
}

pub fn watch_background(activity: &Activity, ctx: Option<RunCtx>) -> BackgroundWatch {
    let run_id = ctx.as_ref().map(|ctx| ctx.run_id.clone());
    if let (Some(run_id), Ok(mut runs)) = (&run_id, waiting_runs().lock()) {
        runs.insert(run_id.clone(), activity.clone());
    }
    let activity = activity.clone();
    let task = tokio::spawn(async move {
        loop {
            tokio::time::sleep(BACKGROUND_TICK).await;
            for (task_id, tail) in activity.read_tasks() {
                if let Some(ctx) = &ctx {
                    let _ = ctx.app.emit("ai:background", AiBackgroundEvent { run_id: &ctx.run_id, task_id: &task_id, tail: &tail });
                }
            }
        }
    });
    BackgroundWatch { run_id, task }
}

/// See [`crate::steer::chat_background_wait`].
pub fn set_background_wait(app: &AppHandle, run_id: &str, minutes: Option<u32>, restart: bool) -> bool {
    let Some(activity) = waiting_runs().lock().ok().and_then(|runs| runs.get(run_id).cloned()) else { return false };
    let limit = minutes.map(|minutes| Duration::from_secs(u64::from(minutes.max(1)) * 60));
    if let Ok(mut wait) = activity.wait.lock() {
        *wait = Some(limit.map_or(BackgroundWait::AsLongAsItTakes, BackgroundWait::For));
    }
    if restart {
        activity.touch();
    }
    let _ = app.emit("ai:background-wait", AiBackgroundWaitEvent { run_id, limit_secs: limit.map(|limit| limit.as_secs()), restarted: restart });
    true
}

/// How long Claude Code may wait, after a turn's answer, for the background work that turn left
/// running (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`); `0` is "for as long as it takes".
///
/// Left alone the CLI gives up after ten minutes (2.1.312): it stops those tasks and exits with the
/// turn's first answer — "it is running, I will report back" — and the report never comes. So the
/// wait follows the watchdog instead: as long as the silence a run is allowed while it waits on
/// tasks, less a minute, so the CLI stops its own tasks and says so before the watchdog has to kill
/// it. No watchdog, no ceiling.
pub fn background_wait_ceiling(limit: Option<Duration>) -> u64 {
    limit.map_or(0, |limit| (limit * SUBAGENT_IDLE_FACTOR).saturating_sub(Duration::from_secs(60)).as_millis().max(1) as u64)
}

/// What a run the watchdog stopped ends with — said in the app's language, because this string is
/// shown as it is: in a chat bubble, under a job, in a chain step's error.
///
/// Read from the setting the way `tray.rs` reads it, and for the same reason: there is no `useT`
/// on this side. It names the remedy, because the cause is not something the user can see.
pub fn idle_error(engine: &str, limit: Duration) -> String {
    let spanish = crate::ai_usage::setting("app_language").is_some_and(|language| language.starts_with("es"));
    idle_message(engine, limit, spanish)
}

/// The line a kept answer ends with when its background work was stopped before it reported back —
/// in the app's language, for the reason [`idle_error`] gives.
pub fn background_stopped_note() -> String {
    let spanish = crate::ai_usage::setting("app_language").is_some_and(|language| language.starts_with("es"));
    background_stopped_message(spanish).to_string()
}

/// What a chat says when the limit on silence ended its background work: which processes, and the
/// last thing each one printed.
pub fn background_limit_note(activity: &Activity, limit: Duration) -> String {
    let spanish = crate::ai_usage::setting("app_language").is_some_and(|language| language.starts_with("es"));
    let open = activity.background.lock().map(|open| open.clone()).unwrap_or_default();
    let tasks = activity.tasks.lock();
    let stopped: Vec<(&str, &str)> = tasks
        .as_ref()
        .map(|tasks| tasks.iter().filter(|task| open.contains(&task.id)).map(|task| (task.label.as_str(), task.last_line.as_str())).collect())
        .unwrap_or_default();
    background_limit_message(&stopped, limit, spanish)
}

/// One line per process, its name in backquotes: `lib/followUps.ts` reads the names back.
fn background_limit_message(stopped: &[(&str, &str)], limit: Duration, spanish: bool) -> String {
    let minutes = (limit.as_secs() / 60).max(1);
    let time = if minutes % 60 == 0 { format!("{} h", minutes / 60) } else { format!("{minutes} min") };
    let quote = |text: &str| text.replace('`', "'");
    let mut out = match (spanish, stopped.len()) {
        (true, 1) => format!("Se detuvo porque no dio novedades en {time}:"),
        (true, _) => format!("Se detuvo lo que seguía en segundo plano, porque no dio novedades en {time}:"),
        (false, 1) => format!("Stopped because it gave no news for {time}:"),
        (false, _) => format!("What was still running in the background was stopped, because it gave no news for {time}:"),
    };
    if stopped.is_empty() {
        out.truncate(out.len() - 1);
        out.push('.');
    }
    for (label, last) in stopped {
        out.push_str(&format!("\n- `{}`", quote(label)));
        if !last.is_empty() {
            out.push_str(&format!(" — {} `{}`", if spanish { "última línea:" } else { "last line:" }, quote(last)));
        }
    }
    out
}

fn background_stopped_message(spanish: bool) -> &'static str {
    if spanish {
        "_Se detuvo lo que seguía en segundo plano, antes de que informara._"
    } else {
        "_What was still running in the background was stopped before it reported back._"
    }
}

fn idle_message(engine: &str, limit: Duration, spanish: bool) -> String {
    let minutes = (limit.as_secs() / 60).max(1);
    if spanish {
        format!(
            "{engine} no escribió nada en {minutes} min y se detuvo; el repositorio vuelve a estar libre. \
             Vuelve a intentarlo o cambia el límite en Configuración \u{203a} Asistente de IA \u{203a} Proveedores."
        )
    } else {
        format!(
            "{engine} printed nothing for {minutes} min and was stopped, so its repository is free again. \
             Try again, or change the limit in Settings \u{203a} AI assistant \u{203a} Providers."
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;


    /// A process left from "the last session" is stopped when it is provably that process; a pid
    /// whose identity no longer matches is left alone.
    #[cfg(unix)]
    #[test]
    fn orphans_are_stopped_only_when_they_are_the_same_process() {
        use std::os::unix::process::CommandExt;
        let mut child = std::process::Command::new("sleep").arg("30").process_group(0).spawn().unwrap();
        let pid = child.id();
        let identity = orphans::identity(pid).expect("ps sees it");
        // Someone else's process under a reused pid: not touched.
        assert!(orphans::stop_matching(vec![(pid, "Mon Jan  1 00:00:00 2001 sleep".into())]).is_empty());
        assert!(child.try_wait().unwrap().is_none(), "still running");
        assert_eq!(orphans::stop_matching(vec![(pid, identity)]), vec![pid]);
        let status = child.wait().unwrap();
        assert!(!status.success(), "it was signalled");
        assert_eq!(
            orphans::parse(r#"[{"pid":12,"identity":"x"},{"pid":"no"},{"pid":1,"identity":"init"}]"#),
            vec![(12, "x".to_string())],
            "pid 1 and malformed entries are never read"
        );
    }


    /// A Stop that arrives before anything subscribes (a turn still preparing) is kept, and the
    /// receiver the engine creates later reads it first.
    #[test]
    fn a_cancel_before_any_receiver_is_not_lost() {
        let id = format!("test-early-{}", uuid::Uuid::new_v4());
        registry().lock().unwrap().insert(id.clone(), watch::channel(false).0);
        assert!(cancel(&id));
        let mut rx = subscribe(&id).unwrap();
        assert!(*rx.borrow_and_update(), "the engine sees the stop at once");
        registry().lock().unwrap().remove(&id);
    }

    /// Unset is the default, `0` is off, a number is minutes — and a typo is the default, never off.
    #[test]
    fn the_setting_reads_as_minutes_with_zero_meaning_off() {
        let default = Some(Duration::from_secs(DEFAULT_IDLE_MINUTES * 60));
        assert_eq!(idle_limit_from(None), default);
        assert_eq!(idle_limit_from(Some("  ")), default);
        assert_eq!(idle_limit_from(Some("veinte")), default, "a typo must not switch the watchdog off");
        assert_eq!(idle_limit_from(Some("-5")), default);
        assert_eq!(idle_limit_from(Some("0")), None);
        assert_eq!(idle_limit_from(Some(" 45 ")), Some(Duration::from_secs(45 * 60)));
        assert_eq!(idle_limit_from(Some("100000")), Some(Duration::from_secs(MAX_IDLE_MINUTES * 60)));
    }

    /// The tree `ps` showed for a Claude Code run with a background shell (2.1.312): the CLI leads
    /// group 100, its shell leads a group of its own, and the shell's children are in the shell's.
    #[test]
    fn a_background_shells_own_group_is_found_below_the_run() {
        let table = "\
              1     0     1
             50     1    50
            100    50   100
            101   100   100
            200   100   200
            201   200   200
            202   201   200
            300   100    50
            400     1   400
        ";
        // 50 is the app's group: a descendant moved into it is not ours to signal.
        assert_eq!(groups_below(table, 100, 50), vec![200]);
        assert!(groups_below(table, 400, 50).is_empty(), "a run with no children has no strays");
        assert!(groups_below("garbage\n\n", 100, 50).is_empty());
    }

    /// Output is a sign of life, read as a person would see it — and only from the task's own file.
    #[test]
    fn a_tasks_output_is_read_as_it_grows() {
        let dir = std::env::temp_dir().join(format!("cf-bg-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("b1.output");
        std::fs::write(&file, "\u{1b}[32mcompila\u{1b}[0m\n10%\r55%\n").unwrap();
        let activity = Activity::new();
        activity.task_named("b1", "pnpm test");
        activity.task_output("b1", dir.join("otro.txt").to_str().unwrap());
        assert!(activity.read_tasks().is_empty(), "a file that is not the task's is never opened");
        activity.task_output("b1", file.to_str().unwrap());
        assert_eq!(activity.read_tasks(), vec![("b1".to_string(), "compila\n55%".to_string())]);
        assert!(activity.read_tasks().is_empty(), "nothing new");
        std::fs::write(&file, format!("{}\nfin\n", "x".repeat(TAIL_BYTES as usize * 2))).unwrap();
        assert_eq!(activity.read_tasks()[0].1, "fin", "only the tail, from a whole line on");
        activity.background_started("b1");
        assert!(background_limit_note(&activity, Duration::from_secs(3600)).contains("`pnpm test`"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_limit_note_names_what_it_stopped() {
        assert_eq!(
            background_limit_message(&[("pnpm test", "suite `a` ok"), ("build", "")], Duration::from_secs(5400), true),
            "Se detuvo lo que seguía en segundo plano, porque no dio novedades en 90 min:\n- `pnpm test` — última línea: `suite 'a' ok`\n- `build`"
        );
        assert_eq!(background_limit_message(&[], Duration::from_secs(3600), false), "What was still running in the background was stopped, because it gave no news for 1 h.");
    }

    /// The user's own wait replaces the setting's, both ways, and only while something is awaited.
    #[tokio::test]
    async fn the_users_wait_replaces_the_limit() {
        let limit = Some(Duration::from_millis(20));
        let within = |ms: u64| Duration::from_millis(ms);
        let activity = Activity::new();
        activity.background_started("b1");
        *activity.wait.lock().unwrap() = Some(BackgroundWait::AsLongAsItTakes);
        assert!(tokio::time::timeout(within(200), gone_quiet(&activity, limit)).await.is_err(), "it waits as long as it takes");
        *activity.wait.lock().unwrap() = Some(BackgroundWait::For(within(90)));
        assert_eq!(tokio::time::timeout(within(3000), gone_quiet(&activity, limit)).await.unwrap(), within(90));
        activity.background_ended("b1");
        assert_eq!(tokio::time::timeout(within(3000), gone_quiet(&activity, limit)).await.unwrap(), within(20), "nothing awaited: the setting rules");
    }

    #[test]
    fn a_background_task_counts_as_work_until_the_cli_says_it_ended() {
        let activity = Activity::new();
        assert!(!activity.waiting_on_tasks());
        activity.background_started("b1");
        assert!(activity.waiting_on_tasks());
        activity.background_is(Vec::new());
        assert!(!activity.waiting_on_tasks(), "the CLI's empty list closes it");
        activity.background_is(vec!["b2".to_string()]);
        activity.background_ended("b2");
        assert!(!activity.waiting_on_tasks());
        activity.subagent_started("a1");
        assert!(activity.waiting_on_tasks());
    }

    #[test]
    fn the_clis_wait_for_background_work_ends_before_the_watchdog() {
        assert_eq!(background_wait_ceiling(None), 0, "no watchdog: wait as long as it takes");
        let limit = Duration::from_secs(20 * 60);
        let ceiling = Duration::from_millis(background_wait_ceiling(Some(limit)));
        assert!(ceiling > limit && ceiling < limit * SUBAGENT_IDLE_FACTOR);
        assert!(background_wait_ceiling(Some(Duration::from_secs(1))) > 0, "never 0, which would mean forever");
    }

    #[test]
    fn the_deadline_is_measured_from_the_last_output() {
        let limit = Duration::from_secs(60);
        assert_eq!(idle_remaining(limit, Duration::ZERO), Some(limit));
        assert_eq!(idle_remaining(limit, Duration::from_secs(45)), Some(Duration::from_secs(15)));
        assert_eq!(idle_remaining(limit, limit), None, "exactly the limit is over it");
        assert_eq!(idle_remaining(limit, Duration::from_secs(90)), None);
    }

    /// Output moves the deadline: a run that keeps printing is never taken for a hung one.
    #[test]
    fn printing_resets_the_silence() {
        let activity = Activity::new();
        std::thread::sleep(Duration::from_millis(30));
        assert!(activity.quiet_for() >= Duration::from_millis(30));
        activity.touch();
        assert!(activity.quiet_for() < Duration::from_millis(30));
    }

    #[tokio::test]
    async fn a_silent_run_is_caught_and_a_switched_off_watchdog_never_fires() {
        let activity = Activity::new();
        let limit = Duration::from_millis(40);
        let fired = tokio::time::timeout(Duration::from_secs(5), gone_quiet(&activity, Some(limit))).await;
        assert_eq!(fired.ok(), Some(limit));

        let off = tokio::time::timeout(Duration::from_millis(80), gone_quiet(&activity, None)).await;
        assert!(off.is_err(), "no limit means no deadline");
    }

    #[test]
    fn the_message_names_the_engine_the_limit_and_the_remedy() {
        let en = idle_message("Claude Code", Duration::from_secs(20 * 60), false);
        assert!(en.contains("Claude Code") && en.contains("20 min") && en.contains("Providers"), "{en}");
        let es = idle_message("Gemini", Duration::from_secs(60 * 60), true);
        assert!(es.contains("Gemini") && es.contains("60 min") && es.contains("Proveedores"), "{es}");
    }

    /// The two tests below share the process-wide list, and one of them signals everything on it.
    #[cfg(unix)]
    static LIST: Mutex<()> = Mutex::new(());

    /// A real process in a group of its own — never a made-up pid: `stop_all` signals the *group*
    /// a pid names, and an invented number can name somebody else's.
    #[cfg(unix)]
    fn own_group(script: &str) -> std::process::Child {
        use std::os::unix::process::CommandExt;
        std::process::Command::new("sh")
            .args(["-c", script])
            .process_group(0)
            .spawn()
            .expect("sh is on every unix")
    }

    /// The quit path's list: on while the guard lives, off by every route out.
    #[cfg(unix)]
    #[test]
    fn a_registered_process_leaves_the_list_with_its_guard() {
        let _serial = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut child = own_group("exit 0");
        let pid = child.id();
        let guard = register_process(pid, Some("run-live-test"));
        assert_eq!(live().lock().unwrap().get(&pid).cloned(), Some(Some("run-live-test".to_string())));
        drop(guard);
        assert!(!live().lock().unwrap().contains_key(&pid));
        let _ = child.wait();
    }

    /// Quitting leaves no AI CLI running: a real process tree, stopped from the list alone — no
    /// `Child` handle, no runtime — along with the grandchild it started.
    #[cfg(unix)]
    #[test]
    fn stop_all_takes_down_a_whole_process_group() {
        let _serial = LIST.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        // `sh` starts a `sleep` of its own: exactly the descendant a plain kill of one pid misses.
        let mut child = own_group("sleep 30 & wait");
        let pid = child.id();
        let guard = register_process(pid, None);

        // Not `stop_all` itself: that also raises the quitting flag, which would make every run
        // in the rest of this test binary refuse to start.
        let _ = stop_everything(Duration::from_millis(300));

        let status = child.wait().expect("reaped");
        assert!(!status.success(), "it was stopped, not left to finish: {status:?}");
        drop(guard);
        // The group empties once the orphaned `sleep` has been reaped by init, which is not
        // instant — so the probe is given a moment rather than asked once.
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            // SAFETY: signal 0 sends nothing; it only asks whether the group still exists.
            let alive = unsafe { libc::kill(-(pid as i32), 0) } == 0;
            if !alive {
                break;
            }
            assert!(Instant::now() < deadline, "a descendant outlived the stop");
            std::thread::sleep(Duration::from_millis(25));
        }
    }
}
