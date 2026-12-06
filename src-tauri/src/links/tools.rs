//! `related`, for the chats: what a note, a story, a design, a ticket or a pull request is tied to,
//! so a model that was handed one of them can find the rest — the design behind a story, the
//! meeting a ticket came from, the pull request that implemented it.
//!
//! Read as a cloud engine reads (`resolve::Viewer::model`): what a workspace keeps to itself or to
//! this computer is not in the answer, and is not said to be missing either.

use rusqlite::Connection;
use serde_json::{json, Value};

use super::refs::{EntityRef, Kind, Stage};
use super::resolve::{describe, Card, Viewer};
use super::thread::{self, Neighbor, REL_DERIVED};
use super::store;

const TOOLS: [&str; 2] = ["related", "link"];

pub fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

/// `link` is only offered to a turn that may act: it writes.
pub fn schemas(acts: bool) -> Vec<Value> {
    let mut tools = vec![json!({
        "name": "related",
        "description": "What a thing of this workspace is tied to (CodeFlow «Hilo»): the ticket a story was published as, the branch and pull request a ticket is worked on, the review of that pull request, the meeting a note was recorded in, the designs, notes and chats someone linked to it. Give it a reference `kind:id` — note:<id>, meeting:<id>, story:<id>, doc:<id> (as search_knowledge cites them), design:<id> (design_list), ticket:<provider>:<account>:<key>, pr:<projectId>:<number>, branch:<projectId>:<name>, task:<id>, chain:<id>, team_run:<id>, backlog:<id>, diagram:<id>, repo:<projectId>, commit:<projectId>:<sha>, pipeline_run:<projectId>:<provider>:<run>, flow:<id>, api_collection:<id>, api_request:<id>. With thread, it follows the links three steps out: from a pull request back to the story and the meeting it came from.",
        "inputSchema": {"type": "object", "properties": {
            "ref": {"type": "string", "description": "The thing, as kind:id"},
            "thread": {"type": "boolean", "description": "Follow the links further than one step. Default false."}
        }, "required": ["ref"]},
        "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
    })];
    if acts {
        tools.push(json!({
            "name": "link",
            "description": "Ties two things of this workspace together in CodeFlow «Hilo», so each shows the other: a design and the story it draws, a note and the pull request that implemented it, a story and an architecture diagram. Both as kind:id (see `related`). Use it when the person asks to link them, or when you made one from the other in this turn. It shows as «linked by an AI» and the person can remove it. Links another feature already keeps (a ticket's branch, a meeting's note) need none.",
            "inputSchema": {"type": "object", "properties": {
                "a": {"type": "string", "description": "One thing, as kind:id"},
                "b": {"type": "string", "description": "The other, as kind:id"},
                "note": {"type": "string", "description": "Optional: why they are tied, in a few words"}
            }, "required": ["a", "b"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }));
    }
    tools
}

pub struct Caller {
    pub root: String,
    pub session: String,
    /// Whether the turn may change things; `link` needs it.
    pub acts: bool,
}

fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Origin => "origin",
        Stage::Requirement => "requirement",
        Stage::Design => "design",
        Stage::Code => "code",
        Stage::Verification => "verification",
        Stage::Docs => "documentation",
        Stage::Talk => "conversation",
    }
}

/// How a link came to be, in a few words a model can repeat to a person.
fn said(rel: &str, via: &str, origin: &str, outgoing: bool) -> &'static str {
    match (rel, via) {
        (REL_DERIVED, "ticket_branch") => "the branch the ticket is worked on",
        (REL_DERIVED, "ticket_pr") => "the pull request of the ticket",
        (REL_DERIVED, "branch_pr") => "the pull request of the branch",
        (REL_DERIVED, "review_pr") => "the review of the pull request",
        (REL_DERIVED, "backlog_ticket") => "the card was imported from the ticket",
        (REL_DERIVED, "backlog_work") => "the work started from the card",
        (REL_DERIVED, "story_ticket") => "the story was published as the ticket",
        (REL_DERIVED, "chain_ticket") => "the chain was run for the ticket",
        (REL_DERIVED, "chain_task") => "a step of the chain",
        (REL_DERIVED, "team_task") => "an item of the team's run",
        (REL_DERIVED, "team_branch") => "a branch of the team's run",
        (REL_DERIVED, "task_branch") => "the branch the task worked on",
        (REL_DERIVED, "sandbox_story") => "the sandbox the story was tried in",
        (REL_DERIVED, "sandbox_task") => "the sandbox the task ran in",
        (REL_DERIVED, "meeting_note") => "the meeting was recorded into the note",
        (REL_DERIVED, "note_continues") => "one note continues the other",
        (REL_DERIVED, "note_related") => "the notes are about the same thing",
        (REL_DERIVED, "chat_artifact") => "the artifact was filed from the chat",
        (REL_DERIVED, "chat_parent") => "one chat was started from the other",
        (store::REL_MENTIONS, _) if outgoing => "cited in this chat",
        (store::REL_MENTIONS, _) => "a chat cited it",
        (store::REL_PRODUCED, _) if outgoing => "made in this chat",
        (store::REL_PRODUCED, _) => "the chat it was made in",
        _ if origin == store::ORIGIN_AI => "linked by a model",
        _ => "linked by a person",
    }
}

pub(crate) fn head(card: &Card) -> String {
    let mut line = format!("{} — «{}»", card.r, card.title);
    if !card.subtitle.is_empty() {
        line.push_str(&format!(" · {}", card.subtitle));
    }
    if !card.state.is_empty() {
        line.push_str(&format!(" · {}", card.state));
    }
    if !card.url.is_empty() {
        line.push_str(&format!(" · {}", card.url));
    }
    line
}

fn line(n: &Neighbor) -> String {
    format!("- [{}] {} ({})", stage_name(n.card.stage), head(&n.card), said(&n.rel, &n.via, &n.origin, n.outgoing))
}

/// What is tied to `r`, for a note or a design that is being read: one line each, or empty. Other
/// notes are left to `note_relations::for_model`, which says more about them.
pub fn for_model(conn: &Connection, workspace_id: Option<&str>, r: &EntityRef, cloud: bool) -> String {
    let viewer = Viewer { workspace_id, cloud };
    let lines: Vec<String> = thread::neighbors(conn, r, viewer).iter().filter(|n| !(r.kind == Kind::Note && n.card.kind == Kind::Note)).map(line).collect();
    if lines.is_empty() {
        return String::new();
    }
    format!("Tied to it in CodeFlow (the `related` tool follows these further):\n{}", lines.join("\n"))
}

/// The answer of `related`.
pub fn answer(conn: &Connection, workspace_id: Option<&str>, target: &str, walk: bool) -> Result<String, String> {
    let r = EntityRef::parse(target)?;
    let viewer = Viewer::model(workspace_id);
    // One answer for what is missing and what is not this run's to see.
    let Some(card) = describe(conn, &r, viewer) else { return Err(format!("There is no {r} in this workspace.")) };
    let mut out = vec![head(&card)];
    if walk {
        let Some(found) = thread::thread(conn, &r, viewer) else { return Err(format!("There is no {r} in this workspace.")) };
        if found.nodes.is_empty() {
            out.push("Nothing is tied to it.".to_string());
        } else {
            out.push("Its thread, by stage (each line says what it was reached from):".to_string());
            for node in &found.nodes {
                let how = if node.depth == 1 { said(&node.rel, &node.via, "", false).to_string() } else { format!("from {}", node.from) };
                out.push(format!("- [{}] {} ({how})", stage_name(node.card.stage), head(&node.card)));
            }
            if found.truncated {
                out.push("(There is more than is listed: ask about one of these for the rest.)".to_string());
            }
        }
    } else {
        let around = thread::neighbors(conn, &r, viewer);
        if around.is_empty() {
            out.push("Nothing is tied to it.".to_string());
        } else {
            out.push("Tied to it:".to_string());
            out.extend(around.iter().map(line));
        }
    }
    out.push("Read a note with read_note, a design with design_read, a chat with chat_read; a ticket or a pull request is at its address.".to_string());
    // Titles are what people typed: data, like everything else retrieved.
    Ok(crate::knowledge::wrap_untrusted(&out.join("\n")))
}

/// Ties `a` and `b`, as a model: both must be there for a cloud engine of this workspace, and what
/// is hidden is refused in the words used for what is missing — so the tool cannot be used to ask
/// whether something exists.
pub fn link(conn: &Connection, workspace_id: Option<&str>, a: &str, b: &str, note: &str) -> Result<(String, Vec<EntityRef>), String> {
    let (a, b) = (EntityRef::parse(a)?, EntityRef::parse(b)?);
    let workspace = workspace_id.ok_or("This run has no workspace to link in.")?;
    let viewer = Viewer::model(workspace_id);
    let mut cards = Vec::new();
    for end in [&a, &b] {
        let Some(card) = describe(conn, end, viewer) else { return Err(format!("There is no {end} in this workspace.")) };
        cards.push(card);
    }
    // A person's remark is the person's: a model's goes through the same redaction as its answers.
    let note = crate::secret_scan::redact(note.trim()).0;
    let known = thread::neighbors(conn, &a, viewer).iter().any(|n| n.card.r == b && n.rel != store::REL_MENTIONS);
    if known {
        return Ok((format!("{a} and {b} are already tied."), Vec::new()));
    }
    store::add(conn, workspace, &a, &b, store::REL_RELATED, store::ORIGIN_AI, &note)?;
    Ok((format!("Linked {} and {}. Each now shows the other in «Hilo».", head(&cards[0]), head(&cards[1])), vec![a, b]))
}

pub fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    let app = crate::ai_usage::app().ok_or("CodeFlow is not running")?;
    let workspace = crate::agentcli::place::of(app, &caller.root, &caller.session).workspace_id;
    if name == "link" {
        if !caller.acts {
            return Err("link is not available to this run: it may only read".into());
        }
        let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
        let (a, b) = (text("a").ok_or("a is required: kind:id")?, text("b").ok_or("b is required: kind:id")?);
        let note = text("note").unwrap_or_default();
        let (said, touched) = crate::ai_usage::with_conn(|conn| link(conn, workspace.as_deref(), a, b, note)).unwrap_or_else(|| Err("CodeFlow's database is not available".into()))?;
        if !touched.is_empty() {
            use tauri::Emitter;
            let refs: Vec<String> = touched.iter().map(EntityRef::to_string).collect();
            let _ = app.emit(crate::commands::links_cmd::CHANGED_EVENT, json!({ "refs": refs }));
        }
        return Ok(crate::knowledge::wrap_untrusted(&said));
    }
    if name != "related" {
        return Err(format!("{name} is not a tool"));
    }
    let target = args.get("ref").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).ok_or("ref is required: kind:id")?;
    let walk = args.get("thread").and_then(Value::as_bool).unwrap_or(false);
    crate::ai_usage::with_conn(|conn| answer(conn, workspace.as_deref(), target, walk)).unwrap_or_else(|| Err("CodeFlow's database is not available".into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{note, seeded};

    #[test]
    fn a_turn_that_only_reads_is_not_offered_the_one_that_writes() {
        let tools = schemas(false);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["annotations"]["readOnlyHint"], true);
        let acting = schemas(true);
        assert_eq!(acting.iter().map(|t| t["name"].as_str().unwrap()).collect::<Vec<_>>(), ["related", "link"]);
        assert!(is_tool("related") && is_tool("link") && !is_tool("unlink"));
    }

    #[test]
    fn a_model_links_two_things_and_it_reads_as_its_own() {
        let conn = seeded();
        let (said, touched) = link(&conn, Some("w1"), "design:d1", "story:s1", "la pantalla de esta historia").unwrap();
        assert!(said.starts_with("Linked design:d1 — «Onboarding»"), "{said}");
        assert_eq!(touched.len(), 2);
        let around = thread::neighbors(&conn, &EntityRef::parse("story:s1").unwrap(), Viewer::person(Some("w1")));
        let made = around.iter().find(|n| n.card.r.to_string() == "design:d1").unwrap();
        assert_eq!((made.rel.as_str(), made.origin.as_str(), made.note.as_str()), ("related", "ai", "la pantalla de esta historia"));
        // Again, or what another feature already keeps: nothing is written twice.
        assert!(link(&conn, Some("w1"), "story:s1", "design:d1", "").unwrap().1.is_empty());
        assert!(link(&conn, Some("w1"), "note:plan", "meeting:m1", "").unwrap().0.contains("already tied"));
    }

    #[test]
    fn linking_does_not_say_whether_a_hidden_thing_exists() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos");
        let hidden = link(&conn, Some("w1"), "design:d1", "note:private", "").unwrap_err();
        let missing = link(&conn, Some("w1"), "design:d1", "note:nope", "").unwrap_err();
        assert_eq!(hidden.replace("private", "X"), missing.replace("nope", "X"));
        assert!(store::for_ref(&conn, &EntityRef::parse("design:d1").unwrap()).unwrap().is_empty());
        // Another workspace's run cannot reach in, and a run with no workspace links nothing.
        assert!(link(&conn, Some("w2"), "design:d1", "story:s1", "").is_err());
        assert!(link(&conn, None, "design:d1", "story:s1", "").is_err());
        assert!(link(&conn, Some("w1"), "design:d1", "design:d1", "").is_err());
    }

    #[test]
    fn a_story_answers_with_what_it_is_tied_to() {
        let conn = seeded();
        store::add(&conn, "w1", &EntityRef::parse("story:s1").unwrap(), &EntityRef::parse("design:d1").unwrap(), store::REL_RELATED, store::ORIGIN_MANUAL, "nota privada del vínculo").unwrap();
        let text = answer(&conn, Some("w1"), "story:s1", false).unwrap();
        assert!(text.contains("story:s1 — «Agendar una cita»"), "{text}");
        assert!(text.contains("- [requirement] ticket:jira:https://acme.atlassian.net:ABC-5 — «ABC-5 · Agendar una cita»"), "{text}");
        assert!(text.contains("(the story was published as the ticket)"), "{text}");
        assert!(text.contains("- [design] design:d1 — «Onboarding» (linked by a person)"), "{text}");
        assert!(!text.contains("nota privada"), "a person's remark on a link is not sent");
        assert!(text.starts_with("<retrieved_content"), "{text}");
    }

    #[test]
    fn the_thread_reaches_the_review_and_says_how() {
        let conn = seeded();
        let text = answer(&conn, Some("w1"), "story:s1", true).unwrap();
        assert!(text.contains("- [code] pr:p1:42 — «PR #42 · Formulario de citas»"), "{text}");
        assert!(text.contains("- [verification] review:rv1"), "{text}");
        assert!(text.contains("(from pr:p1:42)"), "{text}");
    }

    #[test]
    fn hidden_and_missing_are_told_the_same_way() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos");
        let hidden = answer(&conn, Some("w1"), "note:private", false).unwrap_err();
        let missing = answer(&conn, Some("w1"), "note:nope", false).unwrap_err();
        assert_eq!(hidden.replace("private", "X"), missing.replace("nope", "X"));
        assert_eq!(answer(&conn, Some("w2"), "story:s1", false).unwrap_err(), "There is no story:s1 in this workspace.");
        assert!(answer(&conn, Some("w1"), "nonsense", false).is_err());
    }

    #[test]
    fn a_local_only_note_is_not_named_among_what_a_design_is_tied_to() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos");
        let design = EntityRef::parse("design:d1").unwrap();
        store::add(&conn, "w1", &design, &EntityRef::parse("note:private").unwrap(), store::REL_RELATED, store::ORIGIN_MANUAL, "").unwrap();
        store::add(&conn, "w1", &design, &EntityRef::parse("note:plan").unwrap(), store::REL_RELATED, store::ORIGIN_MANUAL, "").unwrap();
        let told = for_model(&conn, Some("w1"), &design, true);
        assert!(told.contains("note:plan") && !told.contains("private") && !told.contains("Sueldos"), "{told}");
        let seen = for_model(&conn, Some("w1"), &design, false);
        assert!(seen.contains("note:private"), "a local model is this computer's");
        // A note's own notes are left to «Relacionadas»; its meeting is listed.
        let of_note = for_model(&conn, Some("w1"), &EntityRef::parse("note:plan").unwrap(), true);
        assert!(of_note.contains("meeting:m1") && !of_note.contains("note:follow"), "{of_note}");
        assert_eq!(for_model(&conn, Some("w1"), &EntityRef::parse("diagram:g1").unwrap(), true), "");
    }
}
