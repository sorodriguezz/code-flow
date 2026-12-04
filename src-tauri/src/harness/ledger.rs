//! The token ledger of a governed task: a turn reserves before it starts, against what the task's
//! tier allows; it settles with what it really spent; a turn that ends without saying what it spent
//! leaves its reservation **uncertain** — not freed, because "unknown" is not "zero". When nothing
//! is left the task is blocked and its next turn does not start: raising the budget is a person's
//! decision, a button in the window, never an agent's.
//!
//! The rules are HDP's (`economics/budget`): no inference starts without an approved reservation,
//! cache tokens count in the gross figure and are never counted twice, and an uncertain reservation
//! is kept until a person releases it.

use rusqlite::{params, Connection};
use serde::Serialize;

use super::store::{self, TaskRow};
use super::{Refusal, Result};

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Standing {
    pub budget: i64,
    pub consumed: i64,
    pub reserved: i64,
    pub uncertain: i64,
    pub available: i64,
}

impl Standing {
    pub fn exhausted(&self) -> bool {
        self.budget > 0 && self.available <= 0
    }
}

pub fn standing(conn: &Connection, task: &TaskRow) -> Standing {
    let sum = |state: &str, column: &str| -> i64 {
        conn.query_row(&format!("SELECT COALESCE(SUM({column}), 0) FROM harness_ledger WHERE task_id = ?1 AND state = ?2"), params![task.id, state], |r| r.get(0))
            .unwrap_or(0)
    };
    let consumed = sum("settled", "used");
    let reserved = sum("reserved", "reserved");
    let uncertain = sum("uncertain", "reserved");
    Standing { budget: task.budget_tokens, consumed, reserved, uncertain, available: task.budget_tokens - consumed - reserved - uncertain }
}

/// Reserves `tokens` for one turn of `task`. A T0 task (budget 0) never reserves: it needs no model.
pub fn reserve(conn: &Connection, task: &TaskRow, tokens: i64, source: &str) -> Result<String> {
    if task.budget_tokens <= 0 {
        return Err(Refusal::new(format!("{} is T0: a deterministic tool does it, with no model", task.r#ref)));
    }
    let standing = standing(conn, task);
    if standing.available <= 0 {
        return Err(Refusal::new(format!(
            "the token budget of {} is spent ({} of {} used, {} uncertain)",
            task.r#ref, standing.consumed, standing.budget, standing.uncertain
        ))
        .with_action("a person raises the budget of the task in CodeFlow, or closes it"));
    }
    let tokens = tokens.clamp(1, standing.available);
    let id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO harness_ledger (id, task_id, reserved, state, source, created_at) VALUES (?1, ?2, ?3, 'reserved', ?4, ?5)",
        params![id, task.id, tokens, source, super::now()],
    )?;
    Ok(id)
}

/// The turn ended and said what it spent: input + output + cache, once each.
pub fn settle(conn: &Connection, reservation: &str, used: i64) -> Result<()> {
    conn.execute(
        "UPDATE harness_ledger SET used = ?2, state = 'settled', settled_at = ?3 WHERE id = ?1 AND state = 'reserved'",
        params![reservation, used.max(0), super::now()],
    )?;
    Ok(())
}

/// The turn ended without saying what it spent: the reservation stays held.
pub fn uncertain(conn: &Connection, reservation: &str) -> Result<()> {
    conn.execute("UPDATE harness_ledger SET state = 'uncertain', settled_at = ?2 WHERE id = ?1 AND state = 'reserved'", params![reservation, super::now()])?;
    Ok(())
}

/// A person's decisions: a new budget for the task, and releasing what is uncertain.
pub fn raise(conn: &Connection, task: &TaskRow, budget: i64) -> Result<()> {
    if budget < task.budget_tokens {
        return Err(Refusal::new("a budget is raised here, never lowered below what was granted"));
    }
    store::set_task_budget(conn, &task.id, budget)?;
    if task.status == "blocked" {
        store::set_task_status(conn, &task.id, "open")?;
    }
    Ok(())
}

pub fn release_uncertain(conn: &Connection, task: &TaskRow) -> Result<usize> {
    Ok(conn.execute("UPDATE harness_ledger SET state = 'released' WHERE task_id = ?1 AND state = 'uncertain'", [&task.id])?)
}

/// What one turn is reserved: the smaller of what is left and a turn's share of the tier — a
/// fifth of the budget, at least 4 000 tokens (a CLI rereads its own instructions every call).
pub fn turn_estimate(task: &TaskRow, standing: &Standing) -> i64 {
    (task.budget_tokens / 5).max(4_000).min(standing.available.max(0))
}

/// The source a chat turn's reservations carry.
pub const CHAT_TURN: &str = "chat-turn";

/// The task a conversation is working under: its newest open one with a model budget.
fn task_of_session(conn: &Connection, session: &str) -> Option<TaskRow> {
    store::tasks_of_session(conn, session).ok()?.into_iter().filter(|t| t.status == "open" || t.status == "verified").max_by(|a, b| a.created_at.cmp(&b.created_at))
}

/// A chat turn under a governed task: its reservation, and the run whose output is watched so the
/// turn stops as soon as the task's budget is spent — not at the next turn.
#[derive(Debug, Default)]
pub struct Turn {
    session: String,
    reservation: Option<String>,
    run_id: Option<String>,
}

/// Before a chat turn: reserves its share of the open task's budget, and watches the run (`run_id`)
/// against what is left of it. No open task: nothing is governed yet, and the turn goes ahead.
/// `Err` when the budget is spent — the turn does not start, and the person decides (raise it, or
/// close the task).
pub fn begin_turn(conn: &Connection, session: &str, run_id: Option<&str>) -> std::result::Result<Turn, String> {
    let mut turn = Turn { session: session.to_string(), reservation: None, run_id: None };
    let Some(task) = task_of_session(conn, session) else { return Ok(turn) };
    if task.budget_tokens <= 0 {
        return Ok(turn);
    }
    let standing = standing(conn, &task);
    let reservation = reserve(conn, &task, turn_estimate(&task, &standing), CHAT_TURN).map_err(|e| match e.action {
        Some(action) => format!("{}. {action}.", e.message),
        None => e.message,
    })?;
    turn.reservation = Some(reservation);
    if let Some(run) = run_id.filter(|r| !r.is_empty()) {
        // What is left once this turn's own reservation is counted back in.
        watch(run, &task.r#ref, standing.available);
        turn.run_id = Some(run.to_string());
    }
    Ok(turn)
}

impl Turn {
    /// After the turn: what it spent settles its reservation — the CLI's figure, else what the watcher
    /// counted from its stream; a turn that reported nothing leaves it `uncertain`. A turn that opened
    /// its task (no reservation yet) still counts what it spent. Returns the task's ref when the
    /// watcher stopped the turn for its budget.
    pub fn finish(mut self, conn: &Connection, reported: Option<i64>) -> Option<String> {
        let watched = self.run_id.take().as_deref().and_then(unwatch);
        let reservation = self.reservation.take();
        let stopped = watched.as_ref().filter(|w| w.stopped).map(|w| w.task.clone());
        let counted = watched.map(|w| w.used).filter(|used| *used > 0);
        let used = match (reported, counted) {
            (Some(r), Some(c)) => Some(r.max(c)),
            (r, c) => r.or(c),
        };
        finish_turn(conn, &self.session, reservation.as_deref(), used);
        stopped
    }
}

/// A turn that ended without [`Turn::finish`] — an error on the way, the future dropped — still
/// stops being watched, and its reservation is left `uncertain` rather than held as if it were
/// running. From another thread: the one dropping it may hold the database.
impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(run) = self.run_id.take() {
            unwatch(&run);
        }
        if let Some(reservation) = self.reservation.take() {
            std::thread::spawn(move || {
                let _ = crate::ai_usage::with_conn(|conn| uncertain(conn, &reservation));
            });
        }
    }
}

/// [`Turn::finish`] without a watcher.
fn finish_turn(conn: &Connection, session: &str, reservation: Option<&str>, used: Option<i64>) {
    match (reservation, used) {
        (Some(id), Some(used)) => {
            let _ = settle(conn, id, used);
        }
        (Some(id), None) => {
            let _ = uncertain(conn, id);
        }
        (None, Some(used)) if used > 0 => {
            if let Some(task) = task_of_session(conn, session).filter(|t| t.budget_tokens > 0) {
                let _ = conn.execute(
                    "INSERT INTO harness_ledger (id, task_id, reserved, used, state, source, created_at, settled_at) VALUES (?1, ?2, 0, ?3, 'settled', ?4, ?5, ?5)",
                    params![uuid::Uuid::new_v4().to_string(), task.id, used, CHAT_TURN, super::now()],
                );
            }
        }
        _ => {}
    }
    // Spent: the task waits for the person, whatever the turn did.
    if let Some(task) = task_of_session(conn, session) {
        if task.budget_tokens > 0 && standing(conn, &task).exhausted() && task.status == "open" {
            let _ = store::set_task_status(conn, &task.id, "blocked");
        }
    }
}

// ---------------------------------------------------------------- the live watcher

/// A run being watched against its task's budget.
#[derive(Debug, Clone)]
pub struct Watched {
    pub task: String,
    pub limit: i64,
    pub used: i64,
    pub stopped: bool,
    seen: std::collections::HashSet<String>,
}

static LIVE: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Watched>>> = std::sync::LazyLock::new(Default::default);
/// How many runs are watched: every line of every run asks, and almost none are.
static WATCHING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

fn watch(run_id: &str, task: &str, limit: i64) {
    if let Ok(mut live) = LIVE.lock() {
        if live.insert(run_id.to_string(), Watched { task: task.to_string(), limit, used: 0, stopped: false, seen: Default::default() }).is_none() {
            WATCHING.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
    }
}

fn unwatch(run_id: &str) -> Option<Watched> {
    let removed = LIVE.lock().ok()?.remove(run_id);
    if removed.is_some() {
        WATCHING.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    }
    removed
}

/// What one line of a CLI's `stream-json` output spent: an assistant message's usage (input, cache
/// and output, as the final figure counts them), once per message id — the CLI repeats a message's
/// usage on each of its content blocks. Claude Code reports it per step; a CLI that reports only at
/// the end is settled then.
fn spent(line: &str) -> Option<(String, i64)> {
    if !line.contains("\"assistant\"") || !line.contains("\"usage\"") {
        return None;
    }
    let value: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    if value.get("type")?.as_str()? != "assistant" {
        return None;
    }
    let message = value.get("message")?;
    let id = message.get("id").and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
    let usage = message.get("usage")?;
    let field = |name: &str| usage.get(name).and_then(serde_json::Value::as_i64).unwrap_or(0);
    let total = field("input_tokens") + field("cache_read_input_tokens") + field("cache_creation_input_tokens") + field("output_tokens");
    (total > 0).then_some((id, total))
}

/// Each line of a run's output (`ai_runs::emit_line`). A watched run whose spending reaches what its
/// task had left is stopped there, mid-turn: the budget is the person's, and a turn does not get to
/// finish on credit.
pub fn on_line(run_id: &str, line: &str) {
    if WATCHING.load(std::sync::atomic::Ordering::Relaxed) == 0 {
        return;
    }
    let Some((id, tokens)) = spent(line) else { return };
    let stop = {
        let Ok(mut live) = LIVE.lock() else { return };
        let Some(watched) = live.get_mut(run_id) else { return };
        if !id.is_empty() && !watched.seen.insert(id) {
            return;
        }
        watched.used += tokens;
        let stop = !watched.stopped && watched.used >= watched.limit;
        watched.stopped |= stop;
        stop
    };
    if stop {
        crate::ai_runs::cancel(run_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn task(conn: &Connection, budget: i64) -> TaskRow {
        let t = TaskRow {
            id: "t".into(),
            workspace_id: "w".into(),
            r#ref: "TASK-0001".into(),
            objective: "x".into(),
            category: "bugfix".into(),
            tier: 2,
            scope_tier: 1,
            risk: "low".into(),
            contract: Value::Null,
            baselines: Value::Null,
            oracle: Value::Null,
            budget_tokens: budget,
            status: "open".into(),
            origin: "chat".into(),
            session: "s".into(),
            created_at: super::super::now(),
            updated_at: super::super::now(),
        };
        store::insert_task(conn, &t).unwrap();
        t
    }

    #[test]
    fn reserve_settle_and_uncertain() {
        let conn = store::test_conn();
        let t = task(&conn, 10_000);
        let a = reserve(&conn, &t, 6_000, "turn").unwrap();
        assert_eq!(standing(&conn, &t).available, 4_000);
        settle(&conn, &a, 5_000).unwrap();
        assert_eq!(standing(&conn, &t).consumed, 5_000);
        let b = reserve(&conn, &t, 9_000, "turn").unwrap();
        assert_eq!(standing(&conn, &t).reserved, 5_000, "a reservation never exceeds what is left");
        uncertain(&conn, &b).unwrap();
        let s = standing(&conn, &t);
        assert_eq!((s.uncertain, s.available), (5_000, 0));
        assert!(s.exhausted());
        assert!(reserve(&conn, &t, 1, "turn").unwrap_err().message.contains("spent"));
        assert!(raise(&conn, &t, 5_000).is_err(), "never lowered");
        raise(&conn, &t, 20_000).unwrap();
        let t = store::task(&conn, "t").unwrap().unwrap();
        assert_eq!(standing(&conn, &t).available, 10_000);
        assert_eq!(release_uncertain(&conn, &t).unwrap(), 1);
        assert_eq!(standing(&conn, &t).available, 15_000);
    }

    #[test]
    fn t0_needs_no_model() {
        let conn = store::test_conn();
        let t = task(&conn, 0);
        assert!(reserve(&conn, &t, 100, "turn").unwrap_err().message.contains("T0"));
    }

    #[test]
    fn the_watcher_counts_each_message_once_and_stops_at_the_limit() {
        let line = |id: &str, input: i64, output: i64| {
            format!(r#"{{"type":"assistant","message":{{"id":"{id}","content":[{{"type":"text","text":"x"}}],"usage":{{"input_tokens":{input},"cache_read_input_tokens":0,"output_tokens":{output}}}}}}}"#)
        };
        assert_eq!(spent(&line("m1", 100, 20)), Some(("m1".into(), 120)));
        assert_eq!(spent(r#"{"type":"user","message":{"usage":{"input_tokens":5}}}"#), None);
        let run = format!("run-{}", uuid::Uuid::new_v4());
        watch(&run, "TASK-0001", 300);
        on_line(&run, &line("m1", 100, 20));
        on_line(&run, &line("m1", 100, 20)); // the same message, another content block
        assert_eq!(LIVE.lock().unwrap()[&run].used, 120);
        assert!(!LIVE.lock().unwrap()[&run].stopped);
        on_line(&run, &line("m2", 150, 40));
        let watched = unwatch(&run).unwrap();
        assert_eq!(watched.used, 310);
        assert!(watched.stopped, "over the limit stops the run");
        on_line(&run, &line("m3", 1, 1)); // no longer watched: nothing happens
    }

    #[test]
    fn a_turn_settles_with_what_it_reported_or_what_was_counted() {
        let conn = store::test_conn();
        let mut t = task(&conn, 10_000);
        t.session = "conv-1".into();
        conn.execute("UPDATE harness_tasks SET session = 'conv-1'", []).unwrap();
        let turn = begin_turn(&conn, "conv-1", None).unwrap();
        assert!(turn.reservation.is_some());
        assert_eq!(turn.finish(&conn, Some(1_500)), None);
        assert_eq!(standing(&conn, &t).consumed, 1_500);
        // A turn that said nothing keeps its reservation uncertain.
        let turn = begin_turn(&conn, "conv-1", None).unwrap();
        turn.finish(&conn, None);
        assert!(standing(&conn, &t).uncertain > 0);
    }
}
