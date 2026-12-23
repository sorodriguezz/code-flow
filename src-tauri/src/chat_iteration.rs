//! What a chat of the assistant keeps to be iterated on, beside its transcript: the decisions taken
//! in it, what the user did to its plans (edits, comments, pauses, the stretches already sent) and
//! the switches of the «+» menu's «Iterar».
//!
//! One row per conversation, whichever of the two chats it is (a repository's or a workspace's):
//! their ids never meet, and a chat moved to the Chat app keeps its id and so its row. The plans are
//! the window's own shape (`src/lib/chatPlan.ts`), carried here as text and never read.
//!
//! Nothing here calls a model. What it adds to a turn ([`pieces`]) is three notes, each behind its
//! switch: how to write a plan as steps, how to write alternatives, and the decisions taken so far.
//! With a switch off, its note is not sent — not a shorter one.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::context::compiler::{Origin, Permission, Piece, Scope, Tier};
use crate::db::Db;

/// The switches a new chat starts with, as last kept with «Usar en chats nuevos».
pub const DEFAULTS_KEY: &str = "chat_iteration_defaults";
/// Emitted with the conversation's id after any change, so every window shows the same.
pub const CHANGED_EVENT: &str = "chat-iteration:changed";

const MAX_DECISIONS: usize = 100;
const MAX_DECISION_CHARS: usize = 600;
/// What the decisions may take of a turn, whatever the engine.
const NOTE_CHARS: usize = 1_500;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub id: String,
    pub text: String,
    /// `question` · `alternative` · `selection` · `manual` · `ai`.
    #[serde(default)]
    pub source: String,
    /// RFC 3339. Places it among the turns: going back to before it takes it away.
    pub at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    /// Ask for the plan as steps, on a plan-mode turn.
    pub plan_steps: bool,
    /// Ask for alternatives when there is a real choice. Off unless asked: longer answers.
    pub alternatives: bool,
    /// Tell the engine what was decided.
    pub decisions: bool,
}

impl Default for Prefs {
    fn default() -> Self {
        Prefs { plan_steps: true, alternatives: false, decisions: true }
    }
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Iteration {
    pub decisions: Vec<Decision>,
    /// Plan key → the window's `PlanState`.
    pub plans: serde_json::Value,
    pub prefs: Prefs,
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_iterations (
            conversation_id TEXT PRIMARY KEY,
            decisions       TEXT NOT NULL DEFAULT '',
            plans           TEXT NOT NULL DEFAULT '',
            prefs           TEXT NOT NULL DEFAULT '',
            updated_at      TEXT NOT NULL
        );",
    )
}

/// The row as stored: each column empty until something was written to it. `decisions` tells «never
/// had one» (empty) from «the last was removed» (`[]`), which the engine has to be told.
#[derive(Default)]
struct Row {
    decisions: String,
    plans: String,
    prefs: String,
}

fn row(conn: &Connection, conversation: &str) -> rusqlite::Result<Row> {
    Ok(conn
        .query_row(
            "SELECT decisions, plans, prefs FROM chat_iterations WHERE conversation_id = ?1",
            params![conversation],
            |r| Ok(Row { decisions: r.get(0)?, plans: r.get(1)?, prefs: r.get(2)? }),
        )
        .optional()?
        .unwrap_or_default())
}

fn write(conn: &Connection, conversation: &str, row: &Row) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO chat_iterations (conversation_id, decisions, plans, prefs, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(conversation_id) DO UPDATE SET decisions = excluded.decisions, plans = excluded.plans,
             prefs = excluded.prefs, updated_at = excluded.updated_at",
        params![conversation, row.decisions, row.plans, row.prefs, chrono::Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

fn decisions_of(row: &Row) -> Vec<Decision> {
    serde_json::from_str(&row.decisions).unwrap_or_default()
}

fn prefs_of(conn: &Connection, row: &Row) -> Prefs {
    serde_json::from_str(&row.prefs).ok().unwrap_or_else(|| {
        crate::db::queries::get_setting(conn, DEFAULTS_KEY)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    })
}

pub fn load(conn: &Connection, conversation: &str) -> rusqlite::Result<Iteration> {
    let row = row(conn, conversation)?;
    Ok(Iteration {
        decisions: decisions_of(&row),
        plans: serde_json::from_str(&row.plans).unwrap_or_else(|_| serde_json::json!({})),
        prefs: prefs_of(conn, &row),
    })
}

fn with_decisions(conn: &Connection, conversation: &str, change: impl FnOnce(&mut Vec<Decision>)) -> rusqlite::Result<Vec<Decision>> {
    let mut row = row(conn, conversation)?;
    let mut decisions = decisions_of(&row);
    change(&mut decisions);
    row.decisions = serde_json::to_string(&decisions).unwrap_or_default();
    write(conn, conversation, &row)?;
    Ok(decisions)
}

fn clipped(text: &str) -> String {
    let text = text.trim();
    if text.chars().count() <= MAX_DECISION_CHARS {
        return text.to_string();
    }
    format!("{}…", text.chars().take(MAX_DECISION_CHARS - 1).collect::<String>())
}

/// Files a decision. The same words twice is one decision, moved to the end.
pub fn add(conn: &Connection, conversation: &str, text: &str, source: &str) -> rusqlite::Result<Vec<Decision>> {
    let text = clipped(text);
    with_decisions(conn, conversation, |decisions| {
        if text.is_empty() {
            return;
        }
        decisions.retain(|d| d.text != text);
        decisions.push(Decision { id: uuid::Uuid::new_v4().to_string(), text, source: source.to_string(), at: chrono::Utc::now().to_rfc3339() });
        let over = decisions.len().saturating_sub(MAX_DECISIONS);
        decisions.drain(..over);
    })
}

pub fn forget(conn: &Connection, conversation: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM chat_iterations WHERE conversation_id = ?1", params![conversation])?;
    Ok(())
}

/// Whether a decision was taken by the time `last` (a turn's `created_at`) was filed. A stamp that
/// does not read is kept: losing a decision is worse than keeping one too many.
fn by(decision: &Decision, last: &str) -> bool {
    match (chrono::DateTime::parse_from_rfc3339(&decision.at), chrono::DateTime::parse_from_rfc3339(last)) {
        (Ok(at), Ok(last)) => at <= last,
        _ => true,
    }
}

/// The conversation was cut: the decisions taken after its last surviving turn go with the turns
/// they were taken in. `None`: no turn survives. The plans stay — which of their stretches still
/// stand is read off the transcript.
pub fn truncate(conn: &Connection, conversation: &str, last: Option<&str>) -> rusqlite::Result<()> {
    let row = row(conn, conversation)?;
    let before = decisions_of(&row);
    let kept: Vec<Decision> = before.iter().filter(|d| last.is_some_and(|last| by(d, last))).cloned().collect();
    if kept.len() != before.len() {
        with_decisions(conn, conversation, |decisions| *decisions = kept)?;
    }
    Ok(())
}

/// A branch starts with what its turns came with: the decisions taken by `last`, the plans as they
/// were left, the switches.
pub fn branch(conn: &Connection, from: &str, to: &str, last: &str) -> rusqlite::Result<()> {
    let mut row = row(conn, from)?;
    if row.decisions.is_empty() && row.plans.is_empty() && row.prefs.is_empty() {
        return Ok(());
    }
    let kept: Vec<Decision> = decisions_of(&row).into_iter().filter(|d| by(d, last)).collect();
    row.decisions = if kept.is_empty() { String::new() } else { serde_json::to_string(&kept).unwrap_or_default() };
    write(conn, to, &row)
}

// ---------- what a turn is told ----------

/// The words «/alternatives» puts after the question, in each language of the interface. Part of the
/// message the user sees, so a queued, repeated or edited question asks for the same thing.
pub const ASK_ALTERNATIVES: [&str; 2] =
    ["Propón alternativas para compararlas antes de decidir.", "Suggest alternatives to compare before deciding."];

const PLAN_NOTE: &str = "\n\nTermina el plan con un bloque que CodeFlow muestra como lista editable, con JSON válido:\n\
```plan\n{\"pasos\": [{\"titulo\": \"…\", \"detalle\": \"…\", \"archivos\": [\"ruta\"]}]}\n```\n\
Un paso por cambio que se pueda revisar por separado, en orden, y autosuficiente: qué se hace y en qué archivos. \
Antes del bloque, solo el enfoque y los riesgos: no repitas los pasos.";

const ALTERNATIVES_NOTE: &str = "\n\nSi hay más de una forma razonable de hacer lo que se pide, no elijas tú: termina con 2 a 4 \
alternativas en un bloque que CodeFlow muestra como tarjetas, con JSON válido, y espera la elección antes de cambiar nada:\n\
```alternativas\n{\"pregunta\": \"…\", \"alternativas\": [{\"titulo\": \"…\", \"resumen\": \"…\", \"ventajas\": [\"…\"], \
\"desventajas\": [\"…\"], \"esfuerzo\": \"bajo|medio|alto\", \"riesgo\": \"bajo|medio|alto\", \"recomendada\": true}]}\n```\n\
Recomienda como máximo una. Si solo hay una forma sensata o ya se decidió, sigue sin el bloque.";

/// The decisions as told to the engine: the newest that fit, in the order they were taken. `None`
/// when there never was one; when the last was removed, says so — the session still holds the list.
fn decisions_note(row: &Row) -> Option<String> {
    if row.decisions.is_empty() {
        return None;
    }
    let decisions = decisions_of(row);
    if decisions.is_empty() {
        return Some("\n\nYa no hay decisiones anotadas en esta conversación: ignora cualquier lista anterior.".to_string());
    }
    let mut lines: Vec<String> = Vec::new();
    let mut used = 0;
    for decision in decisions.iter().rev() {
        let line = format!("- {}", decision.text.split_whitespace().collect::<Vec<_>>().join(" "));
        let size = line.chars().count() + 1;
        if used + size > NOTE_CHARS && !lines.is_empty() {
            break;
        }
        used += size;
        lines.push(line);
    }
    lines.reverse();
    Some(format!(
        "\n\nDecisiones que el usuario tomó en esta conversación (reemplaza cualquier lista anterior). Respétalas; si una \
         impide lo que se pide ahora, dilo antes de cambiarla:\n{}",
        lines.join("\n")
    ))
}

/// The notes this conversation's turn carries. `planning`: plan mode, and not the guide — whose
/// answer is a walkthrough for the person, not steps for the engine.
pub fn pieces(conn: &Connection, conversation: &str, asked: &str, planning: bool) -> Vec<Piece> {
    let Ok(row) = row(conn, conversation) else { return Vec::new() };
    let prefs = prefs_of(conn, &row);
    let mut out = Vec::new();
    if planning && prefs.plan_steps {
        out.push(Piece::new("plan_steps", Origin::UserInstruction, Tier::Mandatory, PLAN_NOTE).permission(Permission::Any));
    }
    if prefs.alternatives || ASK_ALTERNATIVES.iter().any(|ask| asked.trim_end().ends_with(ask)) {
        out.push(Piece::new("alternatives", Origin::UserInstruction, Tier::Mandatory, ALTERNATIVES_NOTE).permission(Permission::Any));
    }
    if prefs.decisions {
        if let Some(note) = decisions_note(&row) {
            out.push(Piece::new("decisions", Origin::UserInstruction, Tier::Essential, note).said(Scope::Conversation));
        }
    }
    out
}

// ---------- the window's commands ----------

fn changed(conversation: &str) {
    use tauri::Emitter;
    if let Some(app) = crate::ai_usage::app() {
        let _ = app.emit(CHANGED_EVENT, conversation);
    }
}

/// The decisions taken in a chat of the assistant, what was done to its plans, and its «Iterar» switches.
#[tauri::command]
pub fn chat_iteration_get(db: State<'_, Db>, conversation_id: String) -> Result<Iteration, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    load(&conn, &conversation_id).map_err(|e| e.to_string())
}

/// Keeps a chat's plan state or its «Iterar» switches — whichever is given.
#[tauri::command]
pub fn chat_iteration_save(
    db: State<'_, Db>,
    conversation_id: String,
    plans: Option<serde_json::Value>,
    prefs: Option<Prefs>,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let mut row = row(&conn, &conversation_id).map_err(|e| e.to_string())?;
    if let Some(plans) = plans {
        row.plans = plans.to_string();
    }
    if let Some(prefs) = prefs {
        row.prefs = serde_json::to_string(&prefs).map_err(|e| e.to_string())?;
    }
    write(&conn, &conversation_id, &row).map_err(|e| e.to_string())?;
    drop(conn);
    changed(&conversation_id);
    Ok(())
}

/// Writes down a decision taken in a chat of the assistant, so later turns keep to it.
#[tauri::command]
pub fn chat_decision_add(db: State<'_, Db>, conversation_id: String, text: String, source: Option<String>) -> Result<Vec<Decision>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let decisions = add(&conn, &conversation_id, &text, source.as_deref().unwrap_or("ai")).map_err(|e| e.to_string())?;
    drop(conn);
    changed(&conversation_id);
    Ok(decisions)
}

/// Rewrites one of a chat's decisions.
#[tauri::command]
pub fn chat_decision_edit(db: State<'_, Db>, conversation_id: String, id: String, text: String) -> Result<Vec<Decision>, String> {
    let text = clipped(&text);
    if text.is_empty() {
        return Err("La decisión no puede quedar vacía.".to_string());
    }
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let decisions = with_decisions(&conn, &conversation_id, |decisions| {
        if let Some(decision) = decisions.iter_mut().find(|d| d.id == id) {
            decision.text = text;
        }
    })
    .map_err(|e| e.to_string())?;
    drop(conn);
    changed(&conversation_id);
    Ok(decisions)
}

/// Takes one of a chat's decisions off its list.
#[tauri::command]
pub fn chat_decision_remove(db: State<'_, Db>, conversation_id: String, id: String) -> Result<Vec<Decision>, String> {
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let decisions = with_decisions(&conn, &conversation_id, |decisions| decisions.retain(|d| d.id != id)).map_err(|e| e.to_string())?;
    drop(conn);
    changed(&conversation_id);
    Ok(decisions)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn
    }

    fn kinds(conn: &Connection, asked: &str, planning: bool) -> Vec<&'static str> {
        pieces(conn, "c1", asked, planning).iter().map(|p| p.kind).collect()
    }

    #[test]
    fn a_switch_that_is_off_adds_nothing() {
        let conn = db();
        assert!(kinds(&conn, "hola", false).is_empty(), "nothing to say on an ordinary turn");
        assert_eq!(kinds(&conn, "hola", true), ["plan_steps"]);
        add(&conn, "c1", "Usar SQLite", "manual").unwrap();
        assert_eq!(kinds(&conn, "hola", false), ["decisions"]);
        let mut row = row(&conn, "c1").unwrap();
        row.prefs = serde_json::to_string(&Prefs { plan_steps: false, alternatives: false, decisions: false }).unwrap();
        write(&conn, "c1", &row).unwrap();
        assert!(kinds(&conn, "hola", true).is_empty());
        // `/alternatives` asks once, whatever the switch says.
        assert_eq!(kinds(&conn, &format!("¿Cómo?\n\n{}", ASK_ALTERNATIVES[0]), false), ["alternatives"]);
    }

    #[test]
    fn new_chats_start_with_the_kept_switches() {
        let conn = db();
        crate::db::queries::set_setting(&conn, DEFAULTS_KEY, r#"{"alternatives":true}"#).unwrap();
        let prefs = load(&conn, "c1").unwrap().prefs;
        assert_eq!(prefs, Prefs { plan_steps: true, alternatives: true, decisions: true });
    }

    #[test]
    fn the_engine_is_told_when_the_last_decision_goes() {
        let conn = db();
        let id = add(&conn, "c1", "Usar SQLite", "manual").unwrap()[0].id.clone();
        with_decisions(&conn, "c1", |d| d.retain(|x| x.id != id)).unwrap();
        let note = decisions_note(&row(&conn, "c1").unwrap()).unwrap();
        assert!(note.contains("Ya no hay decisiones"));
    }

    #[test]
    fn the_note_keeps_the_newest_within_its_size() {
        let conn = db();
        for n in 0..60 {
            add(&conn, "c1", &format!("decisión {n} {}", "x".repeat(60)), "manual").unwrap();
        }
        let note = decisions_note(&row(&conn, "c1").unwrap()).unwrap();
        assert!(note.contains("decisión 59 ") && !note.contains("decisión 0 "));
        assert!(note.chars().count() < NOTE_CHARS + 300);
    }

    #[test]
    fn cutting_and_branching_follow_the_turns() {
        let conn = db();
        let at = |min: u32| format!("2026-01-01T10:{min:02}:00+00:00");
        let list = vec![
            Decision { id: "a".into(), text: "antes".into(), source: "manual".into(), at: at(1) },
            Decision { id: "b".into(), text: "después".into(), source: "question".into(), at: at(5) },
        ];
        with_decisions(&conn, "c1", |d| *d = list).unwrap();
        // The window stamps in `Z`, the rows in `+00:00`: compared as moments, not as text.
        branch(&conn, "c1", "c2", "2026-01-01T10:03:00Z").unwrap();
        let texts = |c: &str| load(&conn, c).unwrap().decisions.into_iter().map(|d| d.text).collect::<Vec<_>>();
        assert_eq!(texts("c2"), ["antes"]);
        truncate(&conn, "c1", Some(&at(3))).unwrap();
        assert_eq!(texts("c1"), ["antes"]);
        truncate(&conn, "c1", None).unwrap();
        assert!(texts("c1").is_empty());
        forget(&conn, "c2").unwrap();
        assert!(texts("c2").is_empty());
    }
}
