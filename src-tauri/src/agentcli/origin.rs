//! Which chat a question comes from.
//!
//! An approval says the folder it was asked from, which is enough for an agent in a worktree and
//! says nothing useful for a chat: three chats of one workspace share a folder, and "the repository"
//! is not the conversation the user has to go back to. So a chat turn registers itself while it
//! runs ([`Asking`]) — under the folder it works in and, when it has one, the session its tools ask
//! with — and a question that reaches the door ([`super::ask_user`]) is matched to it: the window
//! then names the chat and shows the question where that chat is.
//!
//! The match never guesses. A question from a terminal (it carries the terminal's own session) is
//! nobody's chat; a folder two running chats share names neither. Unmatched, a question is shown as
//! it always was: in the main window, with its folder.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

/// The chat a question belongs to, as the window needs it to name it and to find its tab.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AskChat {
    /// `repo` (the assistant's chat of one repository), `workspace` (the workspace chat) or `chat`
    /// (a conversation of the Chat app).
    pub kind: &'static str,
    pub conversation_id: String,
    pub workspace_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
}

#[derive(Default)]
struct Registry {
    /// Folder → the turns running in it, each with the id it registered under.
    by_folder: HashMap<String, Vec<(u64, AskChat)>>,
    /// Tool session (`mcp:…`) → its turn.
    by_session: HashMap<String, (u64, AskChat)>,
    next: u64,
}

static ASKING: OnceLock<Mutex<Registry>> = OnceLock::new();

fn registry() -> &'static Mutex<Registry> {
    ASKING.get_or_init(Default::default)
}

/// A folder as a key: no trailing separator, so `/work/api/` and `/work/api` are one place.
fn folder_key(cwd: &str) -> String {
    cwd.trim().trim_end_matches(['/', '\\']).to_string()
}

/// Whether `session` is a terminal the user opened — a pty's own id — rather than a chat turn's
/// tools (`mcp:…`) or nothing at all (the app's own agent, an ACP permission).
fn is_terminal(session: &str) -> bool {
    let session = session.trim();
    !session.is_empty() && !session.starts_with("mcp:")
}

/// A chat turn under way, for as long as this value lives.
#[derive(Debug)]
pub(crate) struct Asking {
    id: u64,
    folder: String,
    session: Option<String>,
}

impl Asking {
    /// Registers a turn of `chat` working in `cwd`. `session`: what its tools ask with, when the turn
    /// holds a grant of its own (the workspace chat's) — the only thing that tells apart two chats
    /// of one workspace, which share a folder.
    pub(crate) fn turn(cwd: &str, session: Option<&str>, chat: AskChat) -> Self {
        let folder = folder_key(cwd);
        let session = session.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let mut id = 0;
        if let Ok(mut held) = registry().lock() {
            held.next += 1;
            id = held.next;
            if !folder.is_empty() {
                held.by_folder.entry(folder.clone()).or_default().push((id, chat.clone()));
            }
            if let Some(session) = &session {
                held.by_session.insert(session.clone(), (id, chat));
            }
        }
        Asking { id, folder, session }
    }
}

impl Drop for Asking {
    fn drop(&mut self) {
        let Ok(mut held) = registry().lock() else { return };
        if let Some(turns) = held.by_folder.get_mut(&self.folder) {
            turns.retain(|(id, _)| *id != self.id);
            if turns.is_empty() {
                held.by_folder.remove(&self.folder);
            }
        }
        if let Some(session) = &self.session {
            if held.by_session.get(session).is_some_and(|(id, _)| *id == self.id) {
                held.by_session.remove(session);
            }
        }
    }
}

/// The chat a question asked from `cwd` with `session` belongs to, or `None` when it is not a
/// chat's or cannot be told: a terminal's question, a folder no chat turn runs in, a folder two do.
pub(crate) fn asking(cwd: &str, session: &str) -> Option<AskChat> {
    let held = registry().lock().ok()?;
    if let Some((_, chat)) = held.by_session.get(session.trim()) {
        return Some(chat.clone());
    }
    if is_terminal(session) {
        return None;
    }
    match held.by_folder.get(&folder_key(cwd)).map(Vec::as_slice) {
        Some([(_, chat)]) => Some(chat.clone()),
        _ => None,
    }
}

/// Whether a repository turn's conversation is one of the assistant panel's own chats — and not an
/// agent task's or a team member's, which run through the same door (`send_chat_message`) and are
/// found by their worktree's folder, in Agentes, as they always were.
pub(crate) fn is_panel_chat(conn: &rusqlite::Connection, conversation_id: &str) -> bool {
    if conversation_id.trim().is_empty() || crate::team::is_team_conversation(conn, conversation_id) {
        return false;
    }
    let task: rusqlite::Result<i64> = conn.query_row("SELECT COUNT(*) FROM agent_tasks WHERE conversation_id = ?1", rusqlite::params![conversation_id], |row| row.get(0));
    // A table that cannot be read names no chat: the question is then shown as it always was.
    matches!(task, Ok(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat(kind: &'static str, id: &str) -> AskChat {
        AskChat { kind, conversation_id: id.to_string(), workspace_id: "w1".to_string(), project_id: (kind == "repo").then(|| "p1".to_string()) }
    }

    /// Each test works in a folder of its own: the registry is one for the process.
    fn folder(name: &str) -> String {
        format!("/work/acme/{name}-{}", uuid::Uuid::new_v4().simple())
    }

    #[test]
    fn a_question_from_the_folder_of_a_running_turn_is_that_chats() {
        let cwd = folder("api");
        assert_eq!(asking(&cwd, ""), None, "nothing runs there yet");
        let turn = Asking::turn(&cwd, None, chat("repo", "c1"));
        assert_eq!(asking(&cwd, ""), Some(chat("repo", "c1")));
        assert_eq!(asking(&format!("{cwd}/"), "mcp:abcdef"), Some(chat("repo", "c1")), "the turn's own tools, and a trailing slash");
        drop(turn);
        assert_eq!(asking(&cwd, ""), None, "the turn ended");
    }

    #[test]
    fn a_terminal_in_the_same_folder_is_not_the_chat() {
        let cwd = folder("api");
        let _turn = Asking::turn(&cwd, None, chat("repo", "c1"));
        assert_eq!(asking(&cwd, "pty-7"), None);
    }

    #[test]
    fn two_chats_sharing_a_folder_are_told_apart_by_session_and_never_guessed() {
        let cwd = folder("workspace");
        let first = Asking::turn(&cwd, Some("mcp:one"), chat("workspace", "c1"));
        let _second = Asking::turn(&cwd, Some("mcp:two"), chat("workspace", "c2"));
        assert_eq!(asking(&cwd, "mcp:one"), Some(chat("workspace", "c1")));
        assert_eq!(asking(&cwd, "mcp:two"), Some(chat("workspace", "c2")));
        assert_eq!(asking(&cwd, ""), None, "two turns in one folder: neither is named");
        drop(first);
        assert_eq!(asking(&cwd, ""), Some(chat("workspace", "c2")), "one left: it is the one");
        assert_eq!(asking(&cwd, "mcp:one"), Some(chat("workspace", "c2")), "a session that ended falls to the folder");
    }

    #[test]
    fn an_agent_tasks_conversation_is_not_a_panel_chat() {
        let conn = crate::links::testing::seeded();
        assert!(is_panel_chat(&conn, "some-panel-conversation"));
        assert!(!is_panel_chat(&conn, "agent-t1"), "the seeded task's conversation");
        assert!(!is_panel_chat(&conn, " "));
    }

    #[test]
    fn the_window_gets_the_chat_in_its_own_spelling() {
        let json = serde_json::to_value(chat("repo", "c1")).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "repo", "conversationId": "c1", "workspaceId": "w1", "projectId": "p1" }));
        let json = serde_json::to_value(chat("workspace", "c2")).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "workspace", "conversationId": "c2", "workspaceId": "w1" }));
    }
}
