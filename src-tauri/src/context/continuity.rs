//! The continuity circuit, end to end, with the pieces a real turn uses and no engine: a
//! conversation that takes messages mid-turn, loses its turn to a quota, restarts the app, moves to
//! another account and provider, compacts, and comes back. Each step is what the chats do in the
//! same order (`claude_cmd::chat_with_repo_inner`, `chat_cmd::chat_send`); the engine's side is
//! played by the ledger states and the session ids it would report.
//!
//! What this proves is the app's half: what it records, what it tells the next session and what it
//! keeps from it. It does not prove that a real CLI reads what it is told — that is operational
//! evidence, collected in normal use.

use rusqlite::Connection;

use super::compiler::{Budget, Compiler, Origin, Permission, Piece, Scope, Status, Tier};
use super::handoff;
use super::said::{self, Blocks};
use crate::db::steer_queries as ledger;

fn database(path: &std::path::Path) -> Connection {
    let conn = Connection::open(path).unwrap();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS steer_ledger (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, text TEXT NOT NULL,
         state TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);",
    )
    .unwrap();
    conn
}

/// One turn's standing blocks through the compiler, as the chats offer them.
fn turn(conversation: &str, resumed: Option<&str>, cloud: bool, extra: Vec<Piece>) -> (String, super::compiler::Manifest, Blocks) {
    let mut said = Blocks::new(conversation, resumed);
    let mut compiler = Compiler::new(cloud, Budget::for_window(Some(200_000)));
    compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "\n\n[reglas de respuesta]").said(Scope::Global));
    compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, "\n\n[HDP: MUST no concatenar SQL]").said(Scope::Project));
    compiler.add(Piece::new("pinned_1", Origin::UserInstruction, Tier::Mandatory, "\n\n### Instrucciones fijadas\nResponde en español").said(Scope::Conversation));
    compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "\n\n[memoria solo local: el servidor de staging]").permission(Permission::LocalOnly));
    for piece in extra {
        compiler.add(piece);
    }
    let mut message = String::from("pregunta");
    let (manifest, _) = compiler.finish(&mut message, &mut said);
    (message, manifest, said)
}

fn status<'m>(manifest: &'m super::compiler::Manifest, kind: &str) -> &'m Status {
    &manifest.entries.iter().find(|entry| entry.kind == kind).unwrap().status
}

#[test]
fn a_conversation_survives_quota_restart_account_provider_and_compaction_without_losing_or_repeating() {
    let dir = std::env::temp_dir().join(format!("cf-continuity-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("codeflow.db");
    let conversation = format!("continuity-{}", uuid::Uuid::new_v4());

    // Turn 1, local agent, session s1: everything goes, the local-only memory included.
    let (message, manifest, said1) = turn(&conversation, None, false, vec![]);
    assert!(message.contains("[reglas de respuesta]") && message.contains("staging"));
    assert!(manifest.entries.iter().all(|entry| entry.status == Status::Sent));
    said1.settle_with(Some("s1"), Some(30_000));

    // While it works the user writes three messages: one is handed and never confirmed, one is
    // taken back before it is handed, one is confirmed. Then the turn dies on the plan's limit.
    {
        let conn = database(&db_path);
        ledger::offer(&conn, "m1", &conversation, "r1", "usa SQLite").unwrap();
        ledger::advance(&conn, "m1", ledger::HANDED).unwrap();
        ledger::offer(&conn, "m2", &conversation, "r1", "usa Redis").unwrap();
        ledger::retract(&conn, "m2").unwrap();
        ledger::offer(&conn, "m3", &conversation, "r1", "sin dependencias nuevas").unwrap();
        ledger::advance(&conn, "m3", ledger::HANDED).unwrap();
        ledger::advance(&conn, "m3", ledger::CONFIRMED).unwrap();
        // A late or repeated event changes nothing.
        ledger::advance(&conn, "m3", ledger::HANDED).unwrap();
        ledger::advance(&conn, "m2", ledger::HANDED).unwrap();
    }

    // The app restarts: a new connection to the same file. The ledger is on disk; what each
    // session was told is not, so nothing can pass for held.
    let conn = database(&db_path);
    let unfiled = crate::steer::unfiled(&conn, &conversation, None, &|_| false);
    assert_eq!(unfiled.len(), 2, "the retracted message does not come back: {unfiled:?}");
    assert!(unfiled[0].contains("usa SQLite") && unfiled[0].contains("without confirmation"));
    assert!(unfiled[1].contains("sin dependencias nuevas") && unfiled[1].contains("the engine took it"));
    assert!(!unfiled.iter().any(|line| line.contains("usa Redis")));

    // The user switches account and provider (to a cloud engine): a new session, s2. The standing
    // blocks are all said again, the local-only memory is withheld, and the uncertain message —
    // sent now as the question — carries the note to look before redoing it.
    let note = crate::steer::uncertain_note(&conn, &conversation, "usa SQLite").expect("m1 was handed without confirmation");
    let (message, manifest, said2) = turn(&conversation, None, true, vec![Piece::new("steer", Origin::Steering, Tier::Mandatory, note)]);
    assert_eq!(status(&manifest, "rules"), &Status::Sent);
    assert_eq!(status(&manifest, "standards"), &Status::Sent);
    assert_eq!(status(&manifest, "memories"), &Status::Withheld);
    assert!(!message.contains("staging"), "local-only material never reaches a cloud engine");
    assert!(message.contains("no repitas el trabajo"));
    assert!(crate::steer::uncertain_note(&conn, &conversation, "sin dependencias nuevas").is_none(), "a confirmed message is not uncertain");
    said2.settle_with(Some("s2"), Some(40_000));

    // Next turn resumes s2: the standing blocks are held, not repeated.
    let (message, manifest, said3) = turn(&conversation, Some("s2"), true, vec![]);
    assert_eq!(status(&manifest, "rules"), &Status::Held);
    assert_eq!(status(&manifest, "pinned_1"), &Status::Held);
    assert_eq!(message, "pregunta");
    // The CLI compacts s2 in place: it says so in its stream.
    said::note_compaction("s2");
    assert!(said3.settle_with(Some("s2"), Some(41_000)).compacted);

    // After the compaction the same session is told everything again — the user's pinned
    // instruction and HDP included.
    let (message, manifest, said4) = turn(&conversation, Some("s2"), true, vec![]);
    assert_eq!(status(&manifest, "pinned_1"), &Status::Sent);
    assert!(message.contains("Responde en español") && message.contains("MUST no concatenar SQL"));
    said4.settle_with(Some("s2"), Some(9_000));

    // A compaction the engine did not report is read from the context falling sharply.
    let (_, _, said5) = turn(&conversation, Some("s2"), true, vec![]);
    said5.settle_with(Some("s2"), Some(60_000));
    let (_, _, said6) = turn(&conversation, Some("s2"), true, vec![]);
    assert!(said6.settle_with(Some("s2"), Some(5_000)).compacted);

    // The handoff to the new session says what the record shows, and infers the next action.
    let turns = [
        handoff::TurnRecord { is_error: false, answer: "hecho", checkpoint: Some(r#"{"id":"c1","paths":["src/db.ts"]}"#) },
        handoff::TurnRecord { is_error: true, answer: "You've hit your limit · resets 5pm", checkpoint: None },
    ];
    let progress = handoff::progress(&turns, false, 1);
    let text = handoff::progress_note(&progress, false, false).unwrap();
    assert!(text.contains("src/db.ts") && text.contains("terminó con error"));
    assert!(text.contains("inferencia de CodeFlow"), "an inference is labelled as one");

    // A queued message is told as coming, never as said, and the one being sent is not in it.
    let blob = r#"{"panel:c":[{"text":"usa SQLite"},{"text":"luego documenta"},{"text":"/compact","command":"compact"}]}"#;
    let pending = handoff::pending_from_queues(blob, &["panel:c".to_string()], "usa SQLite");
    assert_eq!(pending.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), vec!["luego documenta"]);
    assert!(handoff::pending_note(&pending).unwrap().contains("no actúes sobre ellos ahora"));

    drop(conn);
    let _ = std::fs::remove_dir_all(dir);
}
