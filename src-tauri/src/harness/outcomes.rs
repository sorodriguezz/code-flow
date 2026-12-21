//! How each piece of work ended, by what CodeFlow checked — never by what a model said.
//!
//! A turn that changed files is checked by CodeFlow itself after it ends (`evidence::after_turn`):
//! exit codes of the approved checks on a frozen copy of the files. That verdict, until now, lived in
//! memory and only for the conversation's last turn. Here it is kept, one row per checked turn, with
//! nothing but states and sizes — no failure text, no prompt, no file content — so a report can say,
//! per task:
//!
//! - **verified** — the checks passed on the files as they still are. A passing suite vouches for
//!   what it covers and nothing more;
//! - **failed** — the checks failed (or could not run) on those files: whatever the model answered;
//! - **unverified** — files changed and there was nothing to check them with;
//! - **stale** — checked, but the files changed after the check (a later turn started on other
//!   files), so the verdict is about something that no longer exists.
//!
//! A task is a conversation (an agent task's, a repository chat's, a flow node's), and it counts once
//! — by its latest checked turn — however many turns it took: retries are counted beside it, never as
//! more tasks solved. What a turn's context left out ([`crate::ai_sent`]'s manifest: deferred,
//! dropped, over budget) is kept as counts beside the verdict: it is there to look at together, not a
//! cause the report claims.

use rusqlite::{params, Connection};
use serde::Serialize;

/// One checked turn's verdict.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Verified,
    Failed,
    Unverified,
    Stale,
}

/// A check's verdict (`TurnCheck::checks`: `passed`, `failed`, `error`, `none`) on the files with
/// digest `judged`, read when the files now have digest `now` (`None`: not known since). A model's
/// "done" is not an input: there is no argument for it.
pub fn classify(checks: &str, judged: &str, now: Option<&str>) -> Outcome {
    if checks != "passed" && checks != "failed" && checks != "error" {
        return Outcome::Unverified;
    }
    if judged.is_empty() || now.is_some_and(|now| now != judged) {
        return Outcome::Stale;
    }
    if checks == "passed" {
        Outcome::Verified
    } else {
        Outcome::Failed
    }
}

/// What kind of work a conversation is, by its id: an agent task's (`agent-…`), a flow node's
/// (`flow:…`), or a chat's.
pub fn kind_of(conversation: &str) -> &'static str {
    if conversation.starts_with(crate::db::queries::AGENT_CONVERSATION_PREFIX) {
        "agent"
    } else if conversation.starts_with("flow:") {
        "flow"
    } else {
        "chat"
    }
}

pub fn create_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS turn_outcomes (
            id           INTEGER PRIMARY KEY,
            conversation TEXT NOT NULL,
            kind         TEXT NOT NULL,
            at           INTEGER NOT NULL,
            -- The check's verdict, the digest of the files it judged, and where those files are —
            -- so the report can see whether they are still the same ones.
            checks       TEXT NOT NULL,
            digest       TEXT NOT NULL,
            root         TEXT NOT NULL DEFAULT '',
            -- The files changed after it: set when a later turn starts on other files.
            stale        INTEGER NOT NULL DEFAULT 0,
            -- What the turn's context left out, as counts (`context::compiler::Manifest`).
            deferred     INTEGER NOT NULL DEFAULT 0,
            dropped      INTEGER NOT NULL DEFAULT 0,
            over_budget  INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS idx_turn_outcomes_conversation ON turn_outcomes(conversation, at);
         CREATE INDEX IF NOT EXISTS idx_turn_outcomes_at ON turn_outcomes(at);",
    )?;
    // A table made by a build of this version before it kept the root.
    let has_root: bool = conn.query_row("SELECT COUNT(*) FROM pragma_table_info('turn_outcomes') WHERE name = 'root'", [], |r| r.get::<_, i64>(0)).map(|n| n > 0)?;
    if !has_root {
        conn.execute_batch("ALTER TABLE turn_outcomes ADD COLUMN root TEXT NOT NULL DEFAULT '';")?;
    }
    Ok(())
}

/// What a checked turn's context left out.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Cut {
    pub deferred: i64,
    pub dropped: i64,
    pub over_budget: bool,
}

impl Cut {
    pub fn of(manifest: Option<&crate::context::compiler::Manifest>) -> Self {
        use crate::context::compiler::Status;
        let Some(manifest) = manifest else { return Cut::default() };
        let count = |wanted: fn(&Status) -> bool| manifest.entries.iter().filter(|e| wanted(&e.status)).count() as i64;
        Cut { deferred: count(|s| matches!(s, Status::Deferred(_))), dropped: count(|s| matches!(s, Status::Dropped)), over_budget: manifest.over_budget }
    }
}

/// Files one checked turn.
pub fn record(conn: &Connection, conversation: &str, root: &str, checks: &str, digest: &str, at: i64, cut: Cut) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO turn_outcomes (conversation, kind, at, checks, digest, root, deferred, dropped, over_budget) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![conversation, kind_of(conversation), at, checks, digest, root, cut.deferred, cut.dropped, cut.over_budget],
    )?;
    Ok(())
}

/// A conversation's last verdict on record — `(checks, digest, at)` — for a session that takes the
/// work over after the app restarted, when the one in memory (`evidence::last_check`) is gone.
pub fn last_verdict(conn: &Connection, conversation: &str) -> Option<(String, String, i64)> {
    conn.query_row(
        "SELECT checks, digest, at FROM turn_outcomes WHERE conversation = ?1 ORDER BY at DESC, id DESC LIMIT 1",
        params![conversation],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .ok()
}

/// A new turn of `conversation` starts on files with digest `now`: its last verdict, when it was
/// about other files, no longer stands.
pub fn files_now(conn: &Connection, conversation: &str, now: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE turn_outcomes SET stale = 1
          WHERE id = (SELECT id FROM turn_outcomes WHERE conversation = ?1 ORDER BY at DESC, id DESC LIMIT 1) AND digest <> ?2",
        params![conversation, now],
    )?;
    Ok(())
}

/// One kind of work over the window. Every count is of tasks (conversations), each once:
///
/// - `executed`: ran at least one turn in the window — the denominator of verification coverage;
/// - `verifiable`: its latest checked turn had checks to run (verified + failed + stale) — the
///   denominator of the success rate;
/// - `verified` / `failed` / `stale`: how that latest verdict stands today;
/// - `unverified`: its latest checked turn had nothing to check it with;
/// - `without_evidence`: executed and not verifiable — unverified, or never checked (its turns
///   changed nothing, or its repository has no checks on).
///
/// Coverage is `verifiable / executed`; success is `verified / verifiable`. Neither is shown without
/// its denominator, and one never stands in for the other.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub kind: String,
    pub executed: i64,
    pub verifiable: i64,
    pub verified: i64,
    pub failed: i64,
    pub stale: i64,
    pub unverified: i64,
    pub without_evidence: i64,
    /// Checked turns beyond each task's first: retries, never more tasks solved.
    pub retries: i64,
    /// Tasks with a turn whose context had something deferred, dropped or over budget.
    pub trimmed: i64,
    /// Tokens and cost the engines reported for these tasks' turns, where they reported any
    /// (`activity_log.usage`: repository chats and agent tasks); `with_usage` says for how many
    /// tasks — the rest is missing data, not zero.
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cost_usd: Option<f64>,
    pub with_usage: i64,
}

/// The folders whose files a verdict of the window is about and that still stand on record — each
/// task's latest verdict, verified or failed, not yet marked stale. The report asks what their files
/// are now ([`digests_now`]) rather than trusting a verdict about code that may have changed since,
/// by another task, by the person, or by a checkout.
pub fn roots_to_confirm(conn: &Connection, since: i64) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT o.root FROM turn_outcomes o
          WHERE o.at >= ?1 AND o.root <> '' AND o.stale = 0 AND o.checks IN ('passed', 'failed', 'error')
            AND o.id = (SELECT id FROM turn_outcomes l WHERE l.conversation = o.conversation ORDER BY l.at DESC, l.id DESC LIMIT 1)",
    )?;
    let roots = stmt.query_map(params![since], |r| r.get(0))?.collect();
    roots
}

/// What the files under each root digest to now (`candidate::digest`), `None` where they cannot be
/// read any more (a worktree removed, a folder moved): a verdict about them can no longer be vouched
/// for. Runs git: call it without holding the database.
pub fn digests_now(roots: &[String]) -> std::collections::HashMap<String, Option<String>> {
    roots
        .iter()
        .map(|root| {
            let path = std::path::Path::new(root);
            let now = path.is_dir().then(|| super::candidate::digest(path).ok()).flatten();
            (root.clone(), now)
        })
        .collect()
}

/// The work of the last `since` milliseconds, by kind, with the total last. `now` is what
/// [`digests_now`] read for [`roots_to_confirm`]: a verdict whose files differ now — or can no longer
/// be read — is stale, whatever it said. A verdict whose root was not confirmed stands as recorded.
pub fn report(conn: &Connection, since: i64, now: &std::collections::HashMap<String, Option<String>>) -> rusqlite::Result<Vec<Row>> {
    let mut stmt = conn.prepare(
        "SELECT conversation, kind, checks, digest, stale, deferred + dropped + over_budget, root FROM turn_outcomes WHERE at >= ?1 ORDER BY conversation, at, id",
    )?;
    struct Turn {
        conversation: String,
        kind: String,
        outcome: Outcome,
        trimmed: bool,
    }
    let turns: Vec<Turn> = stmt
        .query_map(params![since], |r| {
            let (checks, digest, stale, root): (String, String, bool, String) = (r.get(2)?, r.get(3)?, r.get(4)?, r.get(6)?);
            let current = if stale { Some(String::new()) } else { now.get(&root).map(|digest| digest.clone().unwrap_or_default()) };
            let outcome = classify(&checks, &digest, current.as_deref());
            Ok(Turn { conversation: r.get(0)?, kind: r.get(1)?, outcome, trimmed: r.get::<_, i64>(5)? > 0 })
        })?
        .collect::<rusqlite::Result<_>>()?;
    // Every task that ran in the window, checked or not: the turns of repository chats and agent
    // tasks. A table-less database (only the outcomes) has none beyond the checked ones.
    let since_text = chrono::DateTime::from_timestamp_millis(since).map(|t| t.to_rfc3339()).unwrap_or_default();
    let mut ran: Vec<String> = conn
        .prepare("SELECT DISTINCT session_id FROM activity_log WHERE session_id IS NOT NULL AND session_id <> '' AND created_at >= ?1")
        .and_then(|mut stmt| stmt.query_map(params![since_text], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>())
        .unwrap_or_default();
    let mut rows: Vec<Row> = Vec::new();
    let mut total = Row { kind: "all".into(), ..Row::default() };
    fn row_of<'a>(rows: &'a mut Vec<Row>, kind: &str) -> &'a mut Row {
        match rows.iter().position(|r| r.kind == kind) {
            Some(i) => &mut rows[i],
            None => {
                rows.push(Row { kind: kind.to_string(), ..Row::default() });
                rows.last_mut().expect("just pushed")
            }
        }
    }
    let mut at = 0;
    while at < turns.len() {
        let end = turns[at..].iter().position(|t| t.conversation != turns[at].conversation).map_or(turns.len(), |n| at + n);
        let task = &turns[at..end];
        let last = task.last().expect("a task has a turn");
        ran.retain(|conversation| conversation != &last.conversation);
        let usage = usage_of(conn, &last.conversation, since);
        for row in [row_of(&mut rows, &last.kind), &mut total] {
            row.executed += 1;
            match last.outcome {
                Outcome::Verified => row.verified += 1,
                Outcome::Failed => row.failed += 1,
                Outcome::Unverified => row.unverified += 1,
                Outcome::Stale => row.stale += 1,
            }
            row.verifiable += i64::from(last.outcome != Outcome::Unverified);
            row.without_evidence += i64::from(last.outcome == Outcome::Unverified);
            row.retries += task.len() as i64 - 1;
            row.trimmed += i64::from(task.iter().any(|t| t.trimmed));
            if let Some((input, output, cost)) = usage {
                row.with_usage += 1;
                row.input_tokens += input;
                row.output_tokens += output;
                if let Some(cost) = cost {
                    row.cost_usd = Some(row.cost_usd.unwrap_or(0.0) + cost);
                }
            }
        }
        at = end;
    }
    // Ran and never checked: executed, without evidence.
    for conversation in ran {
        let usage = usage_of(conn, &conversation, since);
        for row in [row_of(&mut rows, kind_of(&conversation)), &mut total] {
            row.executed += 1;
            row.without_evidence += 1;
            if let Some((input, output, cost)) = usage {
                row.with_usage += 1;
                row.input_tokens += input;
                row.output_tokens += output;
                if let Some(cost) = cost {
                    row.cost_usd = Some(row.cost_usd.unwrap_or(0.0) + cost);
                }
            }
        }
    }
    rows.sort_by(|a, b| b.executed.cmp(&a.executed).then_with(|| a.kind.cmp(&b.kind)));
    if !rows.is_empty() {
        rows.push(total);
    }
    Ok(rows)
}

/// What the engines reported for a conversation's turns since `since`: `None` when none reported.
/// A database without the turns' table (only the outcomes) has none.
fn usage_of(conn: &Connection, conversation: &str, since: i64) -> Option<(i64, i64, Option<f64>)> {
    let mut stmt = conn.prepare("SELECT usage FROM activity_log WHERE session_id = ?1 AND usage IS NOT NULL AND created_at >= ?2").ok()?;
    let since_text = chrono::DateTime::from_timestamp_millis(since).map(|t| t.to_rfc3339()).unwrap_or_default();
    let reported: Vec<crate::ai::AiUsage> = stmt
        .query_map(params![conversation, since_text], |r| r.get::<_, String>(0))
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|json| serde_json::from_str(&json).ok())
        .collect();
    if reported.is_empty() {
        return None;
    }
    let cost = reported.iter().filter_map(|u| u.cost_usd).fold(None, |sum: Option<f64>, c| Some(sum.unwrap_or(0.0) + c));
    Some((reported.iter().map(|u| u.input_tokens).sum(), reported.iter().map(|u| u.output_tokens).sum(), cost))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        create_table(&conn).unwrap();
        conn.execute_batch("CREATE TABLE activity_log (id TEXT, session_id TEXT, usage TEXT, created_at TEXT);").unwrap();
        conn
    }

    #[test]
    fn a_verdict_comes_from_the_checks_and_the_files_never_from_the_answer() {
        assert_eq!(classify("passed", "d1", Some("d1")), Outcome::Verified);
        assert_eq!(classify("failed", "d1", Some("d1")), Outcome::Failed);
        assert_eq!(classify("error", "d1", None), Outcome::Failed, "a check that could not run vouches for nothing");
        assert_eq!(classify("none", "d1", Some("d1")), Outcome::Unverified);
        assert_eq!(classify("passed", "d1", Some("d2")), Outcome::Stale, "the files it judged are gone");
        assert_eq!(classify("failed", "d1", Some("d2")), Outcome::Stale);
        assert_eq!(classify("passed", "", None), Outcome::Stale, "a verdict about no known files");
    }

    /// Four agents that all said they were done: one whose check failed, one whose check passed —
    /// after two retries —, one with nothing to check, one whose files changed after the check. The
    /// report tells them apart, counts each task once and the retries beside them, and says for how
    /// many tasks the engine reported tokens.
    #[test]
    fn the_report_tells_the_four_endings_apart_and_retries_do_not_solve_more_tasks() {
        let conn = db();
        let quiet = Cut::default();
        record(&conn, "agent-failed", "", "failed", "f1", 10, quiet).unwrap();
        record(&conn, "agent-passed", "", "failed", "p0", 10, quiet).unwrap();
        record(&conn, "agent-passed", "", "passed", "p1", 20, Cut { dropped: 1, ..quiet }).unwrap();
        record(&conn, "agent-passed", "", "passed", "p2", 30, quiet).unwrap();
        record(&conn, "agent-unchecked", "", "none", "u1", 10, quiet).unwrap();
        record(&conn, "agent-stale", "", "passed", "s1", 10, quiet).unwrap();
        // The stale one's next turn started on other files; the passed one's on the same.
        files_now(&conn, "agent-stale", "s2").unwrap();
        files_now(&conn, "agent-passed", "p2").unwrap();
        conn.execute_batch(
            r#"INSERT INTO activity_log VALUES
                ('1', 'agent-passed', '{"input_tokens":100,"output_tokens":10,"cache_read_tokens":0,"cache_write_tokens":0,"cost_usd":0.5}', '2026-01-01T00:00:00Z'),
                ('2', 'agent-passed', '{"input_tokens":50,"output_tokens":5,"cache_read_tokens":0,"cache_write_tokens":0,"cost_usd":null}', '2026-01-01T00:00:01Z');"#,
        )
        .unwrap();
        let rows = report(&conn, 0, &Default::default()).unwrap();
        assert_eq!(rows.len(), 2, "{rows:?}");
        let agent = &rows[0];
        assert_eq!(agent.kind, "agent");
        assert_eq!((agent.executed, agent.verified, agent.failed, agent.unverified, agent.stale), (4, 1, 1, 1, 1));
        assert_eq!((agent.verifiable, agent.without_evidence), (3, 1), "coverage: three of four had checks");
        assert_eq!(agent.retries, 2, "the passed task's two extra turns");
        assert_eq!(agent.trimmed, 1);
        assert_eq!((agent.with_usage, agent.input_tokens, agent.output_tokens, agent.cost_usd), (1, 150, 15, Some(0.5)), "one task reported, three are missing data");
        assert_eq!(rows[1].kind, "all");
        assert_eq!(rows[1].verified, 1);
    }

    #[test]
    fn the_kind_is_read_from_the_conversation() {
        assert_eq!(kind_of("agent-123"), "agent");
        assert_eq!(kind_of("flow:abc:Revisar"), "flow");
        assert_eq!(kind_of("c-9"), "chat");
    }

    #[test]
    fn what_the_context_left_out_is_counted_not_kept() {
        use crate::context::compiler::{Budget, Compiler, Origin, Piece, Tier};
        let mut compiler = Compiler::new(false, Budget { chars: 5 });
        compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "una memoria larga"));
        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, "un pasaje largo").retrieve("search_knowledge"));
        let (manifest, _) = compiler.finish(&mut String::new(), &mut crate::context::said::Blocks::new("outcomes-cut", None));
        assert_eq!(Cut::of(Some(&manifest)), Cut { deferred: 1, dropped: 1, over_budget: false });
        assert_eq!(Cut::of(None), Cut::default());
    }

    /// The denominators: a task that ran and was never checked is executed without evidence — it
    /// lowers coverage, never the success rate — and success is over the verifiable ones only.
    #[test]
    fn coverage_and_success_have_their_own_denominators() {
        let conn = db();
        let quiet = Cut::default();
        record(&conn, "agent-ok", "", "passed", "a1", 10, quiet).unwrap();
        record(&conn, "agent-bad", "", "failed", "b1", 10, quiet).unwrap();
        record(&conn, "agent-none", "", "none", "c1", 10, quiet).unwrap();
        // Two that ran and left no checked turn: an agent task whose turns changed nothing, and a chat.
        conn.execute_batch(
            "INSERT INTO activity_log VALUES ('1', 'agent-quiet', NULL, '2026-01-01T00:00:00+00:00'), ('2', 'c-chat', NULL, '2026-01-01T00:00:00+00:00'),
                                             ('3', 'agent-ok', NULL, '2026-01-01T00:00:00+00:00');",
        )
        .unwrap();
        let rows = report(&conn, 0, &Default::default()).unwrap();
        let all = rows.iter().find(|r| r.kind == "all").unwrap();
        assert_eq!((all.executed, all.verifiable, all.verified, all.failed, all.unverified, all.without_evidence), (5, 2, 1, 1, 1, 3), "{rows:?}");
        let agent = rows.iter().find(|r| r.kind == "agent").unwrap();
        assert_eq!((agent.executed, agent.verifiable, agent.without_evidence), (4, 2, 2), "agent-ok counted once though it is in both tables");
        let chat = rows.iter().find(|r| r.kind == "chat").unwrap();
        assert_eq!((chat.executed, chat.verifiable, chat.without_evidence), (1, 0, 1));
        // Coverage 2/5 and success 1/2 — never 1/5, never 1/3.
        assert_eq!((all.verifiable, all.executed), (2, 5));
        assert_eq!((all.verified, all.verifiable), (1, 2));
    }

    /// A verdict about code that changed since — by another task, by the person, by a checkout — is
    /// not reported as standing, nor one about files that can no longer be read.
    #[test]
    fn a_verdict_about_an_older_version_of_the_code_is_stale_in_the_report() {
        let conn = db();
        let quiet = Cut::default();
        let root = std::env::temp_dir().join(format!("cf-outcomes-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::process::Command::new("git").args(["init", "-q"]).current_dir(&root).status().unwrap();
        std::fs::write(root.join("a.py"), "x = 1\n").unwrap();
        let judged = super::super::candidate::digest(&root).unwrap();
        let path = root.to_string_lossy().to_string();
        record(&conn, "agent-a", &path, "passed", &judged, 10, quiet).unwrap();
        let gone = root.with_extension("gone");
        record(&conn, "agent-gone", &gone.to_string_lossy(), "passed", "g1", 10, quiet).unwrap();
        let confirm = |conn: &Connection| report(conn, 0, &digests_now(&roots_to_confirm(conn, 0).unwrap())).unwrap();
        let row = |rows: &[Row]| rows.iter().find(|r| r.kind == "agent").cloned().unwrap();
        let first = row(&confirm(&conn));
        assert_eq!((first.verified, first.stale), (1, 1), "the files as judged: verified; the folder that is gone: stale");
        // The person edits the file outside any turn: no turn of agent-a started, nothing marked it.
        std::fs::write(root.join("a.py"), "x = 2\n").unwrap();
        let after = row(&confirm(&conn));
        assert_eq!((after.verified, after.stale, after.verifiable), (0, 2, 2), "the verdict was about x = 1");
        // Back to the same content: the verdict stands again — it is about content, not time.
        std::fs::write(root.join("a.py"), "x = 1\n").unwrap();
        assert_eq!(row(&confirm(&conn)).verified, 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A table made before the root was kept gets the column, and its rows keep counting.
    #[test]
    fn an_earlier_table_gets_the_root_column() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE turn_outcomes (id INTEGER PRIMARY KEY, conversation TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, checks TEXT NOT NULL,
                digest TEXT NOT NULL, stale INTEGER NOT NULL DEFAULT 0, deferred INTEGER NOT NULL DEFAULT 0, dropped INTEGER NOT NULL DEFAULT 0, over_budget INTEGER NOT NULL DEFAULT 0);
             INSERT INTO turn_outcomes (conversation, kind, at, checks, digest) VALUES ('agent-x', 'agent', 1, 'passed', 'd');",
        )
        .unwrap();
        create_table(&conn).unwrap();
        create_table(&conn).unwrap();
        assert_eq!(roots_to_confirm(&conn, 0).unwrap(), Vec::<String>::new(), "no root on record: nothing to confirm");
        assert_eq!(last_verdict(&conn, "agent-x"), Some(("passed".into(), "d".into(), 1)));
    }
}
