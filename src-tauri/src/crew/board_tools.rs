//! The Agents view's board, as tools: `board_view` to look at it and `board_move` to move a card.
//!
//! Agents worked from a card without ever seeing the board it sat on, and could not say "this is in
//! review" by moving it — the user had to (2026-11-30). These two give a run of the workspace the
//! same board the window draws (`agent_backlog_items`), and the window redraws when a card moves
//! (`crew:backlog`, the event `backlogStore` already listens to).
//!
//! Moving is all an agent may do here. Creating, editing and deleting cards stay the user's: a
//! board an agent can rewrite is not a plan the user wrote any more.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::{backlog_get, backlog_list, backlog_move, BacklogItem, BACKLOG_STATUSES};

pub const VIEW_TOOL: &str = "board_view";
pub const MOVE_TOOL: &str = "board_move";

pub fn is_tool(name: &str) -> bool {
    name == VIEW_TOOL || name == MOVE_TOOL
}

/// The two schemas; `board_move` only for a run that may act.
pub fn schemas(acts: bool) -> Vec<Value> {
    let mut out = vec![json!({
        "name": VIEW_TOOL,
        "description": "The workspace's task board in CodeFlow's Agents view: its cards by column (backlog, ready, doing, review, done) with kind, priority, labels, who it is assigned to and the work started from it. With id: one card whole — description, acceptance criteria, subtasks and links. Look here to see what is planned, what you are working on, and what is left.",
        "inputSchema": {"type": "object", "properties": {
            "id": {"type": "string", "description": "A card's id, or the first characters of it, to read it whole"},
            "status": {"type": "string", "enum": BACKLOG_STATUSES, "description": "Only this column"},
            "query": {"type": "string", "description": "Only cards whose title, description or labels contain this"}
        }},
        "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false}
    })];
    if acts {
        out.push(json!({
            "name": MOVE_TOOL,
            "description": "Moves a card of the workspace's board to another column: ready when it can be picked up, doing when you start on it, review when it is waiting for someone to check it, done when its acceptance criteria are met. It goes to the bottom of that column. Moving is all you can do to the board; the user creates and edits cards.",
            "inputSchema": {"type": "object", "properties": {
                "id": {"type": "string", "description": "The card's id, or the first characters of it (board_view lists them)"},
                "status": {"type": "string", "enum": BACKLOG_STATUSES}
            }, "required": ["id", "status"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false}
        }));
    }
    out
}

/// `board_view` / `board_move` for workspace `workspace_id`. `acts` false refuses a move.
pub fn call(conn: &Connection, workspace_id: &str, acts: bool, name: &str, args: &Value) -> Result<String, String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let cards = backlog_list(conn, workspace_id).map_err(|e| e.to_string())?;
    match name {
        VIEW_TOOL => {
            let id = text("id");
            if !id.is_empty() {
                let card = find(&cards, &id)?;
                return Ok(card_text(conn, card, &cards));
            }
            Ok(board_text(conn, &cards, &text("status"), &text("query")))
        }
        MOVE_TOOL => {
            if !acts {
                return Err("This run may only look at the board, not move cards.".into());
            }
            let status = text("status");
            if !BACKLOG_STATUSES.contains(&status.as_str()) {
                return Err(format!("Unknown column {status:?}: it is one of {}.", BACKLOG_STATUSES.join(", ")));
            }
            let card = find(&cards, &text("id"))?;
            if card.status == status {
                return Ok(format!("{} is already in {}.", label(card), column(&status)));
            }
            let rank = cards.iter().filter(|c| c.status == status).map(|c| c.rank).fold(0.0_f64, f64::max) + 1.0;
            let from = card.status.clone();
            backlog_move(conn, &card.id, &status, rank)?;
            if let Some(app) = crate::ai_usage::app() {
                use tauri::Emitter;
                let _ = app.emit("crew:backlog", json!({ "workspaceId": workspace_id }));
            }
            Ok(format!("Moved {} from {} to {}.", label(card), column(&from), column(&status)))
        }
        _ => Err(format!("unknown tool {name}")),
    }
}

/// A card by its id or an unambiguous start of it (six characters at least).
fn find<'a>(cards: &'a [BacklogItem], id: &str) -> Result<&'a BacklogItem, String> {
    let id = id.trim().trim_start_matches('#');
    if id.is_empty() {
        return Err("Say which card: its id, as board_view lists it.".into());
    }
    if let Some(card) = cards.iter().find(|c| c.id == id) {
        return Ok(card);
    }
    if id.len() < 6 {
        return Err(format!("No card has the id {id:?}; give at least its first six characters."));
    }
    let matches: Vec<&BacklogItem> = cards.iter().filter(|c| c.id.starts_with(id)).collect();
    match matches.as_slice() {
        [one] => Ok(one),
        [] => Err(format!("No card of this workspace's board has an id starting {id:?}. board_view lists them.")),
        _ => Err(format!("{} cards have an id starting {id:?}; give more of it.", matches.len())),
    }
}

fn short(id: &str) -> &str {
    &id[..id.len().min(8)]
}

fn label(card: &BacklogItem) -> String {
    format!("«{}» ({})", card.title, short(&card.id))
}

fn column(status: &str) -> &'static str {
    match status {
        "backlog" => "backlog",
        "ready" => "ready",
        "doing" => "doing",
        "review" => "review",
        "done" => "done",
        _ => "an unknown column",
    }
}

fn priority(p: i64) -> &'static str {
    match p {
        3 => "P1 (highest)",
        2 => "P2",
        1 => "P3",
        _ => "",
    }
}

fn assignee(conn: &Connection, card: &BacklogItem) -> String {
    if card.assignee_id.is_empty() {
        return String::new();
    }
    let table = match card.assignee_kind.as_str() {
        "team" => "agent_teams",
        _ => "workspace_agents",
    };
    let name = conn
        .query_row(&format!("SELECT name FROM {table} WHERE id = ?1"), [&card.assignee_id], |row| row.get::<_, String>(0))
        .ok();
    let kind = if card.assignee_kind == "team" { "team" } else { "agent" };
    format!("{kind} {}", name.unwrap_or_else(|| short(&card.assignee_id).to_string()))
}

fn matches_query(card: &BacklogItem, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    let query = query.to_lowercase();
    card.title.to_lowercase().contains(&query)
        || card.body.to_lowercase().contains(&query)
        || card.labels.iter().any(|l| l.to_lowercase().contains(&query))
}

/// The board, a column at a time — subtasks under their card.
fn board_text(conn: &Connection, cards: &[BacklogItem], status: &str, query: &str) -> String {
    if cards.is_empty() {
        return "The board of this workspace has no cards yet.".into();
    }
    let mut out = String::new();
    for col in BACKLOG_STATUSES {
        if !status.is_empty() && status != col {
            continue;
        }
        let shown: Vec<&BacklogItem> = cards.iter().filter(|c| c.status == col && matches_query(c, query)).collect();
        out.push_str(&format!("## {} ({})\n", column(col), shown.len()));
        for card in shown {
            let mut facts = vec![card.kind.clone()];
            if !priority(card.priority).is_empty() {
                facts.push(format!("priority {}", priority(card.priority)));
            }
            if !card.labels.is_empty() {
                facts.push(format!("labels {}", card.labels.join(", ")));
            }
            let who = assignee(conn, card);
            if !who.is_empty() {
                facts.push(format!("assigned to {who}"));
            }
            if !card.links.is_empty() {
                facts.push(format!("{} piece(s) of work started from it", card.links.len()));
            }
            if !card.parent_id.is_empty() {
                facts.push(format!("subtask of {}", short(&card.parent_id)));
            }
            let done = card.criteria.iter().filter(|c| c.done).count();
            if !card.criteria.is_empty() {
                facts.push(format!("criteria {done}/{}", card.criteria.len()));
            }
            out.push_str(&format!("- {} {} — {}\n", short(&card.id), card.title, facts.join(" · ")));
        }
        out.push('\n');
    }
    out.push_str("Read a card whole with board_view {id}.");
    out
}

/// One card whole.
fn card_text(conn: &Connection, card: &BacklogItem, cards: &[BacklogItem]) -> String {
    let full = backlog_get(conn, &card.id).ok().flatten().unwrap_or_else(|| card.clone());
    let mut out = format!("# {} ({})\n{} · column {}", full.title, full.id, full.kind, column(&full.status));
    if !priority(full.priority).is_empty() {
        out.push_str(&format!(" · priority {}", priority(full.priority)));
    }
    let who = assignee(conn, &full);
    if !who.is_empty() {
        out.push_str(&format!(" · assigned to {who}"));
    }
    if !full.labels.is_empty() {
        out.push_str(&format!("\nLabels: {}", full.labels.join(", ")));
    }
    if !full.repos.is_empty() {
        out.push_str(&format!("\nRepositories: {}", full.repos.join(", ")));
    }
    if let Some(key) = full.ticket.get("key").and_then(Value::as_str) {
        out.push_str(&format!("\nImported from ticket {key}"));
    }
    if !full.parent_id.is_empty() {
        let parent = cards.iter().find(|c| c.id == full.parent_id).map(label).unwrap_or_else(|| short(&full.parent_id).to_string());
        out.push_str(&format!("\nSubtask of {parent}"));
    }
    if !full.body.trim().is_empty() {
        out.push_str(&format!("\n\n{}", full.body.trim()));
    }
    if !full.criteria.is_empty() {
        out.push_str("\n\nAcceptance criteria:");
        for criterion in &full.criteria {
            out.push_str(&format!("\n- [{}] {}", if criterion.done { "x" } else { " " }, criterion.text));
        }
    }
    let children: Vec<&BacklogItem> = cards.iter().filter(|c| c.parent_id == full.id).collect();
    if !children.is_empty() {
        out.push_str("\n\nSubtasks:");
        for child in children {
            out.push_str(&format!("\n- {} {} — {}", short(&child.id), child.title, column(&child.status)));
        }
    }
    if !full.links.is_empty() {
        out.push_str("\n\nWork started from it:");
        for link in &full.links {
            out.push_str(&format!("\n- {} {}", link.kind.replace('_', " "), link.ref_id));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seeded() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch("INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'W', '', '', 0, 't');").unwrap();
        conn
    }

    fn card(conn: &Connection, title: &str, status: &str) -> BacklogItem {
        let item = BacklogItem { workspace_id: "w1".into(), kind: "task".into(), title: title.into(), status: status.into(), ..Default::default() };
        super::super::backlog_save(conn, &item).unwrap()
    }

    #[test]
    fn an_agent_sees_the_board_by_column_and_a_card_whole() {
        let conn = seeded();
        let login = card(&conn, "Login con SSO", "ready");
        card(&conn, "Exportar CSV", "done");
        let board = call(&conn, "w1", false, VIEW_TOOL, &json!({})).unwrap();
        assert!(board.contains("## ready (1)") && board.contains("Login con SSO") && board.contains("## done (1)"));
        let only = call(&conn, "w1", false, VIEW_TOOL, &json!({"status": "done"})).unwrap();
        assert!(!only.contains("Login con SSO") && only.contains("Exportar CSV"));
        let whole = call(&conn, "w1", false, VIEW_TOOL, &json!({"id": &login.id[..8]})).unwrap();
        assert!(whole.contains(&login.id) && whole.contains("column ready"));
    }

    #[test]
    fn an_agent_moves_a_card_only_when_its_run_may_act_and_only_to_a_real_column() {
        let conn = seeded();
        let login = card(&conn, "Login con SSO", "ready");
        assert!(call(&conn, "w1", false, MOVE_TOOL, &json!({"id": login.id, "status": "doing"})).is_err());
        assert!(call(&conn, "w1", true, MOVE_TOOL, &json!({"id": login.id, "status": "archived"})).is_err());
        let said = call(&conn, "w1", true, MOVE_TOOL, &json!({"id": &login.id[..8], "status": "review"})).unwrap();
        assert!(said.contains("from ready to review"), "{said}");
        assert_eq!(backlog_get(&conn, &login.id).unwrap().unwrap().status, "review");
        // Another workspace's card is not found from this one.
        assert!(call(&conn, "w2", true, MOVE_TOOL, &json!({"id": login.id, "status": "done"})).is_err());
        assert!(schemas(false).iter().all(|t| t["name"] != MOVE_TOOL));
    }
}
