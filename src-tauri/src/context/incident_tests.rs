//! The six context fixes together, on one synthetic scheduling incident — the mechanisms the app
//! runs, with no provider, no model and no network: the knowledge index (this thread's own), the code
//! map, the memories and their agent tasks, the files' digest by git, a check's exit code, and the
//! outcomes report.
//!
//! Two independent agent tasks in one repository: A fixes bookings on holidays, B writes the monthly
//! report. A's first search runs while the index is incomplete, and says so; once it is complete the
//! search brings the rule's definition with its consumer. Another agent takes A over and gets A's
//! continuity; it edits the test, the check fails, it edits again, the check passes. B got nothing
//! of A at any point.

use std::path::Path;
use std::process::Command;

use rusqlite::{params, Connection};

use crate::knowledge::{self, index, Answer, Scope};

fn write(root: &Path, rel: &str, text: &str) {
    let path = root.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn git(root: &Path, args: &[&str]) {
    let ok = Command::new("git").args(args).current_dir(root).output().unwrap().status.success();
    assert!(ok, "git {args:?}");
}

/// The repository's check, as an approved check runs: a command and its exit code — here, that the
/// test asserts a holiday booking is refused.
fn check(root: &Path) -> &'static str {
    let status = Command::new("grep").args(["-q", "assert is_blocked(HOLIDAY)", "agenda/test_booking.py"]).current_dir(root).status().unwrap();
    if status.success() {
        "passed"
    } else {
        "failed"
    }
}

fn app_db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE workspaces (id TEXT PRIMARY KEY, memory_group TEXT); CREATE TABLE projects (id TEXT PRIMARY KEY);
         INSERT INTO workspaces (id) VALUES ('w1'); INSERT INTO projects VALUES ('p1');
         CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
         CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL DEFAULT '', goal TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '');
         CREATE TABLE activity_log (id TEXT, session_id TEXT, usage TEXT, created_at TEXT);",
    )
    .unwrap();
    crate::db::migrations::add_ai_platform_tables(&conn).unwrap();
    crate::harness::outcomes::create_table(&conn).unwrap();
    conn
}

#[test]
fn a_scheduling_incident_across_an_incomplete_index_a_new_agent_and_a_failing_then_passing_check() {
    let _isolated = index::isolate();
    let root = std::env::temp_dir().join(format!("codeflow-incident-{}", uuid::Uuid::new_v4()));
    let files = [
        ("pyproject.toml", "[project]\nname = \"clinic\"\n"),
        ("rules/holidays.py", "# Bookings on these days are refused.\nHOLIDAY_BOOKING_BLOCKED = True\nHOLIDAY = \"2026-12-25\"\n"),
        ("agenda/booking.py", "from rules.holidays import HOLIDAY_BOOKING_BLOCKED\n\n\ndef is_blocked(day):\n    # A booking is refused on a holiday when the rule says so.\n    return HOLIDAY_BOOKING_BLOCKED and day in HOLIDAYS\n"),
        ("agenda/test_booking.py", "from agenda.booking import is_blocked\nfrom rules.holidays import HOLIDAY\n\n\ndef test_holiday():\n    assert True\n"),
        ("reports/monthly.py", "def monthly_report(rows):\n    return len(rows)\n"),
    ];
    for (rel, text) in files {
        write(&root, rel, text);
    }
    git(&root, &["init", "-q"]);
    git(&root, &["add", "-A"]);
    git(&root, &["-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-qm", "base"]);
    let id = format!("incident-{}", uuid::Uuid::new_v4());
    let scope = Scope { repos: vec![(id.clone(), "clinic".into(), root.clone())], ..Scope::default() };
    let question = "where is the holiday booking blocked rule set and where is it used";

    // 1. The index is still loading: only the consumer is in. The search answers what it has, and
    //    the status a flow reads says it was not complete — not "the rule does not exist".
    index::refresh(&mut index::global().unwrap(), &knowledge::repo_key(&id), &root, &["agenda/booking.py".to_string()]).unwrap();
    let early = knowledge::search_lexical(None, &scope, question, 6);
    let early_paths: Vec<&str> = early.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(early_paths, vec!["agenda/booking.py"]);
    let status = crate::flows::app_ops::search_status(&Answer { found: early.clone(), partial: vec!["clinic".into()], ..Answer::default() });
    assert_eq!((status["results"].as_u64(), status["complete"].as_bool()), (Some(1), Some(false)), "{status}");

    // 2. Complete, with the code map in memory: the rule's definition comes with its consumer.
    let listed: Vec<String> = files.iter().map(|(rel, _)| rel.to_string()).collect();
    index::refresh(&mut index::global().unwrap(), &knowledge::repo_key(&id), &root, &listed).unwrap();
    crate::codemap::snapshot(&root.to_string_lossy()).unwrap();
    let found: Vec<String> = knowledge::search_lexical(None, &scope, question, 6).into_iter().map(|f| f.path).collect();
    assert!(found.contains(&"agenda/booking.py".to_string()) && found.contains(&"rules/holidays.py".to_string()), "{found:?}");
    assert!(!found.contains(&"reports/monthly.py".to_string()));

    // 3. Two tasks; the user approved a decision for A. Another agent, model and session take A over.
    let conn = app_db();
    conn.execute_batch(
        "INSERT INTO agent_tasks (id, project_id, conversation_id, goal, agent_id, provider, model) VALUES
           ('task-a', 'p1', 'agent-a', 'Incidente: la agenda acepta citas en feriados.', 'backend', 'claude', 'opus'),
           ('task-b', 'p1', 'agent-b', 'Reporte mensual de atenciones.', 'reports', 'codex', 'gpt');",
    )
    .unwrap();
    let decision = crate::ai_memory::NewMemory {
        scope: Some(crate::ai_memory::Scope::Task),
        workspace_id: Some("w1".into()),
        project_id: Some("p1".into()),
        task_ref: Some("task-a".into()),
        kind: Some(crate::ai_memory::Kind::Decision),
        title: "Feriados: manda HOLIDAY_BOOKING_BLOCKED".into(),
        body: "La agenda consulta la regla de feriados; no se duplica la lista en el código.".into(),
        approved: true,
        source: Some("user".into()),
        ..Default::default()
    };
    crate::ai_memory::create(&conn, decision).unwrap();
    conn.execute("UPDATE agent_tasks SET agent_id = 'frontend', provider = 'opencode', model = 'qwen' WHERE id = 'task-a'", []).unwrap();
    let task_a = crate::ai_memory::task_of(&conn, Some("agent-a"), "p1");
    assert_eq!(task_a.as_deref(), Some("task-a"), "the task is the conversation's, whoever runs it");
    let brief_a = crate::ai_memory::task_brief(&conn, "task-a", Some("w1"), "p1", true, 2_000).unwrap();
    assert!(brief_a.contains("acepta citas en feriados") && brief_a.contains("HOLIDAY_BOOKING_BLOCKED"), "{brief_a}");
    let recalled = crate::ai_memory::relevant_in_task(&conn, Some("w1"), Some("p1"), task_a.as_deref(), "feriados agenda regla", true, 3_000, crate::ai_memory::Bar::Any).unwrap();
    assert_eq!(recalled.len(), 1);

    // 4. The new agent edits the test; the check fails; it edits again; the check passes. Each verdict
    //    is about the files as git digests them, and a model's "done" is never asked.
    let conversation = "agent-a";
    write(&root, "agenda/test_booking.py", "from agenda.booking import is_blocked\nfrom rules.holidays import HOLIDAY\n\n\ndef test_holiday():\n    assert not is_blocked(HOLIDAY)\n");
    let first = crate::harness::candidate::digest(&root).unwrap();
    assert_eq!(check(&root), "failed");
    crate::harness::outcomes::record(&conn, conversation, &root.to_string_lossy(), check(&root), &first, 10, Default::default()).unwrap();
    write(&root, "agenda/test_booking.py", "from agenda.booking import is_blocked\nfrom rules.holidays import HOLIDAY\n\n\ndef test_holiday():\n    assert is_blocked(HOLIDAY)\n");
    let second = crate::harness::candidate::digest(&root).unwrap();
    assert_ne!(first, second);
    crate::harness::outcomes::files_now(&conn, conversation, &second).unwrap();
    assert_eq!(check(&root), "passed");
    crate::harness::outcomes::record(&conn, conversation, &root.to_string_lossy(), check(&root), &second, 20, Default::default()).unwrap();
    let now = crate::harness::outcomes::digests_now(&crate::harness::outcomes::roots_to_confirm(&conn, 0).unwrap());
    let report = crate::harness::outcomes::report(&conn, 0, &now).unwrap();
    let agent = report.iter().find(|r| r.kind == "agent").unwrap();
    assert_eq!((agent.executed, agent.verifiable, agent.verified, agent.failed, agent.retries), (1, 1, 1, 0, 1), "one task solved, its failed try a retry: {report:?}");

    // 5. What the next agent of A is handed — after the app restarted, so the last verdict comes off
    //    disk — carries the six things continuity is made of: the goal and the decision the user
    //    wrote and approved, a restriction, the failed attempt, whether the evidence still stands, and
    //    what is pending. Then a change after the check: the same evidence no longer stands.
    let restriction = crate::ai_memory::NewMemory {
        scope: Some(crate::ai_memory::Scope::Task),
        workspace_id: Some("w1".into()),
        project_id: Some("p1".into()),
        task_ref: Some("task-a".into()),
        kind: Some(crate::ai_memory::Kind::Convention),
        title: "No tocar reports/".into(),
        body: "El reporte mensual es de otra tarea.".into(),
        approved: true,
        source: Some("user".into()),
        ..Default::default()
    };
    crate::ai_memory::create(&conn, restriction).unwrap();
    let handed = |progress: &crate::context::handoff::Progress| {
        let facts = crate::context::handoff::repo_facts(&root).unwrap();
        let check = crate::harness::evidence::stored_check(&conn, conversation, "clinic");
        let mut note = crate::ai_memory::task_brief(&conn, "task-a", Some("w1"), "p1", true, 2_000).unwrap();
        note.push_str("\n\n");
        note.push_str(&crate::context::handoff::note("clinic", &facts, check.as_ref()));
        let (failed, stale) = crate::context::handoff::check_state(&facts, check.as_ref());
        if let Some(progress) = crate::context::handoff::progress_note(progress, failed, stale) {
            note.push_str("\n\n");
            note.push_str(&progress);
        }
        note
    };
    let progress = crate::context::handoff::Progress {
        turns: 3,
        last_error: Some("pytest: 1 failed".into()),
        paused: false,
        changed_by_turns: vec!["agenda/test_booking.py".into()],
        queued: 1,
    };
    let note = handed(&progress);
    for (what, text) in [
        ("goal", "acepta citas en feriados"),
        ("decision", "Feriados: manda HOLIDAY_BOOKING_BLOCKED"),
        ("restriction", "No tocar reports/"),
        ("failed attempt", "El último turno terminó con error: «pytest: 1 failed»"),
        ("evidence that stands", "las comprobaciones pasaron, sobre exactamente los archivos que hay ahora"),
        ("pending", "retomar la última petición del usuario"),
    ] {
        assert!(note.contains(text), "{what} is handed over: {note}");
    }
    assert!(!note.contains("Reporte mensual"), "nothing of B: {note}");
    // The person edits a file after the check: the verdict is about files that are gone.
    write(&root, "agenda/booking.py", "def is_blocked(day):\n    return False\n");
    let note = handed(&crate::context::handoff::Progress { last_error: None, queued: 0, ..progress });
    assert!(note.contains("ya NO vale como evidencia"), "{note}");
    assert!(note.contains("volver a verificar el cambio"), "the pending step follows: {note}");
    let now = crate::harness::outcomes::digests_now(&crate::harness::outcomes::roots_to_confirm(&conn, 0).unwrap());
    let report = crate::harness::outcomes::report(&conn, 0, &now).unwrap();
    let agent = report.iter().find(|r| r.kind == "agent").unwrap();
    assert_eq!((agent.verified, agent.stale), (0, 1), "and the report no longer counts it solved: {report:?}");

    // 6. Task B, at every point, got nothing of A.
    assert_eq!(crate::ai_memory::task_of(&conn, Some("agent-b"), "p1").as_deref(), Some("task-b"));
    let brief_b = crate::ai_memory::task_brief(&conn, "task-b", Some("w1"), "p1", true, 2_000).unwrap();
    assert!(!brief_b.contains("feriados") && !brief_b.contains("HOLIDAY"), "{brief_b}");
    assert!(crate::ai_memory::relevant_in_task(&conn, Some("w1"), Some("p1"), Some("task-b"), "feriados agenda regla", true, 3_000, crate::ai_memory::Bar::Any).unwrap().is_empty());
    let catalog_b = crate::ai_memory::tools::catalog_in_task(&conn, Some("w1"), Some("p1"), Some("task-b"), true).unwrap();
    assert!(!catalog_b.contains("HOLIDAY_BOOKING_BLOCKED"), "{catalog_b}");
    let unrelated: i64 = conn.query_row("SELECT COUNT(*) FROM turn_outcomes WHERE conversation = 'agent-b'", params![], |r| r.get(0)).unwrap();
    assert_eq!(unrelated, 0);

    let _ = std::fs::remove_dir_all(&root);
}
