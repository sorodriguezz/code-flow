//! The checks that were kept, with what each found.
//!
//! Kept per repository and source, newest first, and only so many: a check that runs on every
//! save would otherwise be the largest table in the database. What a thread and the view need is
//! the last result on a commit and enough history to see a trend.

use rusqlite::{params, Connection, OptionalExtension};

use super::model::{Counts, Finding, NewRun, Run, Severity, Status};
use crate::db::queries::now;

/// Runs kept per repository (or per subject, for a check with no repository) and source.
pub const KEEP: usize = 40;
/// Findings kept per run. A scan that reports thousands keeps the worst; the summary says how many.
pub const MAX_FINDINGS: usize = 500;

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS quality_runs (
            id           TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT '',
            project_id   TEXT NOT NULL DEFAULT '',
            source       TEXT NOT NULL,
            subject      TEXT NOT NULL DEFAULT '',
            branch       TEXT NOT NULL DEFAULT '',
            sha          TEXT NOT NULL DEFAULT '',
            status       TEXT NOT NULL,
            blocker      INTEGER NOT NULL DEFAULT 0,
            high         INTEGER NOT NULL DEFAULT 0,
            medium       INTEGER NOT NULL DEFAULT 0,
            low          INTEGER NOT NULL DEFAULT 0,
            info         INTEGER NOT NULL DEFAULT 0,
            summary      TEXT NOT NULL DEFAULT '',
            created_at   TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_quality_runs_project ON quality_runs(project_id, source, created_at);
        CREATE INDEX IF NOT EXISTS idx_quality_runs_subject ON quality_runs(subject);
        CREATE TABLE IF NOT EXISTS quality_findings (
            run_id   TEXT NOT NULL REFERENCES quality_runs(id) ON DELETE CASCADE,
            position INTEGER NOT NULL,
            severity TEXT NOT NULL,
            rule     TEXT NOT NULL DEFAULT '',
            title    TEXT NOT NULL,
            path     TEXT NOT NULL DEFAULT '',
            line     INTEGER,
            detail   TEXT NOT NULL DEFAULT '',
            fix      TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (run_id, position)
        );",
    )
}

const COLUMNS: &str = "id, workspace_id, project_id, source, subject, branch, sha, status, blocker, high, medium, low, info, summary, created_at";

fn read(row: &rusqlite::Row) -> rusqlite::Result<Run> {
    Ok(Run {
        id: row.get(0)?,
        workspace_id: row.get(1)?,
        project_id: row.get(2)?,
        source: row.get(3)?,
        subject: row.get(4)?,
        branch: row.get(5)?,
        sha: row.get(6)?,
        status: Status::parse(&row.get::<_, String>(7)?),
        counts: Counts { blocker: row.get(8)?, high: row.get(9)?, medium: row.get(10)?, low: row.get(11)?, info: row.get(12)? },
        summary: row.get(13)?,
        created_at: row.get(14)?,
    })
}

/// Keeps a run and what it found, and lets go of the oldest beyond [`KEEP`]. What it found is
/// stored worst first; titles and details go through the secret scanner, because a finding about
/// a leaked key would otherwise be a copy of the key.
pub fn record(conn: &Connection, run: NewRun) -> rusqlite::Result<Run> {
    let status = run.verdict();
    let counts = Counts::of(&run.findings);
    let id = uuid::Uuid::new_v4().to_string();
    let created_at = now();
    let mut findings = run.findings;
    findings.sort_by_key(|finding| finding.severity);
    findings.truncate(MAX_FINDINGS);
    let clean = |text: &str| crate::secret_scan::redact(text).0;

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        &format!("INSERT INTO quality_runs ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)"),
        params![
            id,
            run.workspace_id,
            run.project_id,
            run.source,
            run.subject,
            run.branch,
            run.sha,
            status.as_str(),
            counts.blocker,
            counts.high,
            counts.medium,
            counts.low,
            counts.info,
            clean(&run.summary),
            created_at
        ],
    )?;
    for (position, finding) in findings.iter().enumerate() {
        tx.execute(
            "INSERT INTO quality_findings (run_id, position, severity, rule, title, path, line, detail, fix) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![id, position as i64, finding.severity.as_str(), finding.rule, clean(&finding.title), finding.path, finding.line, clean(&finding.detail), clean(&finding.fix)],
        )?;
    }
    // The oldest of the same repository and source — or, with no repository, the same subject.
    tx.execute(
        "DELETE FROM quality_runs WHERE id IN (
             SELECT id FROM quality_runs WHERE project_id = ?1 AND source = ?2 AND (?1 <> '' OR subject = ?3)
             ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?4)",
        params![run.project_id, run.source, run.subject, KEEP as i64],
    )?;
    tx.commit()?;
    Ok(Run { id, workspace_id: run.workspace_id, project_id: run.project_id, source: run.source.to_string(), subject: run.subject, branch: run.branch, sha: run.sha, status, counts, summary: clean(&run.summary), created_at })
}

/// [`record`], unless the last run of the same check on the same thing and commit already says
/// exactly this: then that one's time moves to now and nothing is added. A check that runs on
/// every look — a design's review each time its panel opens, the secret scan before each commit —
/// would otherwise fill the history with copies of one answer. `true` when something new was kept.
pub fn record_once(conn: &Connection, run: NewRun) -> rusqlite::Result<(Run, bool)> {
    let last: Option<Run> = conn
        .query_row(
            &format!("SELECT {COLUMNS} FROM quality_runs WHERE project_id = ?1 AND source = ?2 AND subject = ?3 AND branch = ?4 AND sha = ?5 ORDER BY created_at DESC, rowid DESC LIMIT 1"),
            params![run.project_id, run.source, run.subject, run.branch, run.sha],
            read,
        )
        .optional()?;
    if let Some(mut last) = last {
        let clean = |text: &str| crate::secret_scan::redact(text).0;
        let mut now_found: Vec<Finding> = run.findings.iter().map(|f| Finding { title: clean(&f.title), detail: clean(&f.detail), fix: clean(&f.fix), ..f.clone() }).collect();
        now_found.sort_by_key(|finding| finding.severity);
        now_found.truncate(MAX_FINDINGS);
        if last.status == run.verdict() && last.summary == clean(&run.summary) && findings(conn, &last.id)? == now_found {
            last.created_at = now();
            conn.execute("UPDATE quality_runs SET created_at = ?2 WHERE id = ?1", params![last.id, last.created_at])?;
            return Ok((last, false));
        }
    }
    record(conn, run).map(|kept| (kept, true))
}

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<Run>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM quality_runs WHERE id = ?1"), params![id], read).optional()
}

pub fn findings(conn: &Connection, run_id: &str) -> rusqlite::Result<Vec<Finding>> {
    conn.prepare("SELECT severity, rule, title, path, line, detail, fix FROM quality_findings WHERE run_id = ?1 ORDER BY position")?
        .query_map(params![run_id], |row| {
            Ok(Finding {
                severity: Severity::parse(&row.get::<_, String>(0)?).unwrap_or(Severity::Medium),
                rule: row.get(1)?,
                title: row.get(2)?,
                path: row.get(3)?,
                line: row.get(4)?,
                detail: row.get(5)?,
                fix: row.get(6)?,
            })
        })?
        .collect()
}

fn list(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> rusqlite::Result<Vec<Run>> {
    conn.prepare(sql)?.query_map(args, read)?.collect()
}

/// The last run of each source on a repository — on `branch` when given, and falling back to the
/// last on any branch for a source that never ran on it (a dependency scan is the repository's).
pub fn latest(conn: &Connection, project_id: &str, branch: &str) -> rusqlite::Result<Vec<Run>> {
    let all = list(conn, &format!("SELECT {COLUMNS} FROM quality_runs WHERE project_id = ?1 ORDER BY created_at DESC, rowid DESC"), &[&project_id])?;
    let mut out: Vec<Run> = Vec::new();
    for source in super::model::source::ALL {
        let of_source = || all.iter().filter(|run| run.source == source);
        let pick = of_source().find(|run| !branch.is_empty() && run.branch == branch).or_else(|| of_source().next());
        out.extend(pick.cloned());
    }
    Ok(out)
}

/// A source's runs on a repository, newest first.
pub fn history(conn: &Connection, project_id: &str, source: &str, limit: usize) -> rusqlite::Result<Vec<Run>> {
    list(
        conn,
        &format!("SELECT {COLUMNS} FROM quality_runs WHERE project_id = ?1 AND source = ?2 ORDER BY created_at DESC, rowid DESC LIMIT ?3"),
        &[&project_id, &source, &(limit as i64)],
    )
}

/// The last run of each source that was about `subject` (a `links::EntityRef`, as text).
pub fn for_subject(conn: &Connection, subject: &str) -> rusqlite::Result<Vec<Run>> {
    let all = list(conn, &format!("SELECT {COLUMNS} FROM quality_runs WHERE subject = ?1 ORDER BY created_at DESC, rowid DESC"), &[&subject])?;
    let mut seen = std::collections::HashSet::new();
    Ok(all.into_iter().filter(|run| seen.insert(run.source.clone())).collect())
}

/// The repositories of a workspace that have a kept run.
pub fn checked_projects(conn: &Connection, workspace_id: &str) -> rusqlite::Result<std::collections::HashSet<String>> {
    let mut stmt = conn.prepare("SELECT DISTINCT project_id FROM quality_runs WHERE workspace_id = ?1 AND project_id <> ''")?;
    let rows = stmt.query_map(params![workspace_id], |row| row.get::<_, String>(0))?;
    rows.collect()
}

/// The checks of a workspace that belong to no repository — a collection run of the API client, an
/// image scanned, a design reviewed — as the last run of each source about each thing, newest first.
pub fn loose(conn: &Connection, workspace_id: &str, limit: usize) -> rusqlite::Result<Vec<Run>> {
    let all = list(
        conn,
        &format!("SELECT {COLUMNS} FROM quality_runs WHERE workspace_id = ?1 AND project_id = '' ORDER BY created_at DESC, rowid DESC"),
        &[&workspace_id],
    )?;
    let mut seen = std::collections::HashSet::new();
    Ok(all.into_iter().filter(|run| seen.insert((run.source.clone(), run.subject.clone()))).take(limit).collect())
}

/// Lets go of the runs of repositories that are gone. Run with the migrations.
pub fn sweep(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute("DELETE FROM quality_runs WHERE project_id <> '' AND project_id NOT IN (SELECT id FROM projects)", [])
}

#[cfg(test)]
mod tests {
    use super::super::model::source;
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "INSERT OR IGNORE INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, 'x');
             INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'web', '/tmp/quality-web', 'x');",
        )
        .unwrap();
        conn
    }

    fn run(source: &'static str, branch: &str, sha: &str, findings: Vec<Finding>) -> NewRun {
        NewRun::new(source, "w1", "p1").on(branch, sha).findings(findings)
    }

    #[test]
    fn a_run_is_kept_with_what_it_found_worst_first() {
        let conn = db();
        let kept = record(
            &conn,
            run(source::REVIEWER, "main", "abc", vec![Finding::new(Severity::Low, "nit"), Finding::new(Severity::Blocker, "gate").rule("gate").at("src/a.ts", Some(4)).fix("do x")])
                .summary("Quality Gate: failed")
                .about("pr:p1:42"),
        )
        .unwrap();
        assert_eq!((kept.status, kept.counts.blocker, kept.counts.low), (Status::Failed, 1, 1));
        let found = findings(&conn, &kept.id).unwrap();
        assert_eq!(found.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["gate", "nit"]);
        assert_eq!((found[0].path.as_str(), found[0].line, found[0].fix.as_str()), ("src/a.ts", Some(4), "do x"));
        assert_eq!(get(&conn, &kept.id).unwrap().unwrap(), kept);
        assert_eq!(for_subject(&conn, "pr:p1:42").unwrap().len(), 1);
    }

    #[test]
    fn a_finding_about_a_secret_does_not_keep_the_secret() {
        let conn = db();
        let token = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
        let kept = record(&conn, run(source::SECRETS, "main", "abc", vec![Finding::new(Severity::Blocker, format!("token {token}")).detail(format!("line: {token}"))])).unwrap();
        let found = findings(&conn, &kept.id).unwrap();
        assert!(!found[0].title.contains(&token) && !found[0].detail.contains(&token), "{found:?}");
    }

    #[test]
    fn the_view_reads_the_last_of_each_source_on_the_branch() {
        let conn = db();
        record(&conn, run(source::REVIEWER, "main", "a1", vec![])).unwrap();
        record(&conn, run(source::REVIEWER, "feature", "b1", vec![Finding::new(Severity::High, "x")])).unwrap();
        record(&conn, run(source::REVIEWER, "feature", "b2", vec![])).unwrap();
        record(&conn, run(source::DEPS, "main", "a1", vec![])).unwrap();
        let on_feature = latest(&conn, "p1", "feature").unwrap();
        let by: std::collections::HashMap<_, _> = on_feature.iter().map(|r| (r.source.as_str(), r.sha.as_str())).collect();
        // The newest on the branch; and the dependency scan, which never ran there, from main.
        assert_eq!(by, [(source::REVIEWER, "b2"), (source::DEPS, "a1")].into_iter().collect());
        assert_eq!(history(&conn, "p1", source::REVIEWER, 10).unwrap().len(), 3);
    }

    #[test]
    fn only_so_many_are_kept_and_a_gone_repository_keeps_none() {
        let conn = db();
        for i in 0..KEEP + 5 {
            record(&conn, run(source::TESTS, "main", &format!("s{i}"), vec![Finding::new(Severity::Low, "x")])).unwrap();
        }
        record(&conn, run(source::DEPS, "main", "s0", vec![])).unwrap();
        let tests = history(&conn, "p1", source::TESTS, 1000).unwrap();
        assert_eq!(tests.len(), KEEP);
        assert_eq!(tests[0].sha, format!("s{}", KEEP + 4), "the newest stay");
        let orphaned: i64 = conn.query_row("SELECT COUNT(*) FROM quality_findings WHERE run_id NOT IN (SELECT id FROM quality_runs)", [], |r| r.get(0)).unwrap();
        assert_eq!(orphaned, 0, "a run's findings go with it");
        assert_eq!(history(&conn, "p1", source::DEPS, 10).unwrap().len(), 1, "another source is not counted against it");
        conn.execute("DELETE FROM projects WHERE id = 'p1'", []).unwrap();
        assert!(sweep(&conn).unwrap() >= KEEP);
        assert!(history(&conn, "p1", source::TESTS, 10).unwrap().is_empty());
    }

    #[test]
    fn a_check_with_no_repository_is_kept_by_what_it_was_about() {
        let conn = db();
        for _ in 0..KEEP + 2 {
            record(&conn, NewRun::new(source::DESIGN, "w1", "").about("design:d1")).unwrap();
        }
        record(&conn, NewRun::new(source::DESIGN, "w1", "").about("design:d2")).unwrap();
        let count = |subject: &str| conn.query_row("SELECT COUNT(*) FROM quality_runs WHERE subject = ?1", params![subject], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!((count("design:d1"), count("design:d2")), (KEEP as i64, 1));
        assert_eq!(sweep(&conn).unwrap(), 0, "no repository to be gone");
    }

    #[test]
    fn the_same_answer_about_the_same_commit_is_kept_once() {
        let conn = db();
        let found = || vec![Finding::new(Severity::High, "contraste").at("Inicio", None)];
        let (first, new) = record_once(&conn, run(source::DESIGN, "main", "a1", found())).unwrap();
        assert!(new);
        let (again, new) = record_once(&conn, run(source::DESIGN, "main", "a1", found())).unwrap();
        assert!(!new);
        assert_eq!(again.id, first.id);
        assert_eq!(history(&conn, "p1", source::DESIGN, 10).unwrap().len(), 1);
        // Another answer, or the same on another commit, is another run.
        assert!(record_once(&conn, run(source::DESIGN, "main", "a1", vec![])).unwrap().1);
        assert!(record_once(&conn, run(source::DESIGN, "main", "a2", vec![])).unwrap().1);
        assert_eq!(history(&conn, "p1", source::DESIGN, 10).unwrap().len(), 3);
    }

    #[test]
    fn migrating_twice_changes_nothing() {
        let conn = db();
        record(&conn, run(source::DEPS, "main", "a", vec![])).unwrap();
        migrate(&conn).unwrap();
        assert_eq!(history(&conn, "p1", source::DEPS, 10).unwrap().len(), 1);
    }
}
