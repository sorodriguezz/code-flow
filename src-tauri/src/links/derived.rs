//! The links the app already keeps, each in the table of the feature that makes it: a ticket's
//! branch and pull request, a card's task, a meeting's note, a story's sandbox. They are **read**
//! here, in one shape, and never copied: the feature stays the only writer, and a link cannot say
//! something its own table no longer does.
//!
//! [`for_ref`] answers from either end — a branch finds its ticket as the ticket finds its branch —
//! and knows nothing about who is asking: `super::resolve::describe` decides what may be shown.

use rusqlite::Connection;

use super::refs::{EntityRef, Kind};

/// One link read from another feature's table. `via` says which record holds it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Edge {
    pub a: EntityRef,
    pub b: EntityRef,
    pub via: &'static str,
}

fn edge(a: EntityRef, b: EntityRef, via: &'static str) -> Edge {
    Edge { a, b, via }
}

/// The rows of a query as strings, or nothing when it fails: a table another feature reshaped
/// costs this panel a row, not the whole list.
fn rows<const N: usize>(conn: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Vec<[String; N]> {
    let Ok(mut stmt) = conn.prepare(sql) else { return Vec::new() };
    let read = stmt.query_map(args, |row| {
        let mut out: [String; N] = std::array::from_fn(|_| String::new());
        for (i, slot) in out.iter_mut().enumerate() {
            *slot = match row.get_ref(i)? {
                rusqlite::types::ValueRef::Null => String::new(),
                rusqlite::types::ValueRef::Integer(n) => n.to_string(),
                rusqlite::types::ValueRef::Real(n) => n.to_string(),
                rusqlite::types::ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
                rusqlite::types::ValueRef::Blob(_) => String::new(),
            };
        }
        Ok(out)
    });
    match read {
        Ok(found) => found.flatten().collect(),
        Err(_) => Vec::new(),
    }
}

/// The uid a ticket has on its board (`boards::tickets::ticket_uid`), from the columns a story set
/// or a chain keeps about the work item it was published as. `None` while it has not been.
///
/// An empty provider is Azure — what every set was before Jira (`add_board_provider_to_stories`) —
/// and Azure's account is the organisation's name, however its address was typed.
fn board_uid(provider: &str, org: &str, key: &str, id: &str) -> Option<String> {
    let id: i64 = id.parse().unwrap_or(0);
    if key.trim().is_empty() && id == 0 {
        return None;
    }
    let provider = if provider.trim().is_empty() { "azure" } else { provider.trim() };
    let account = if provider.eq_ignore_ascii_case("azure") { crate::ado::normalize_org(org) } else { org.trim().trim_end_matches('/').to_string() };
    Some(crate::boards::tickets::ticket_uid(provider, &account, key, id))
}

/// What a uid ends in — the key or number its board calls the ticket by.
fn uid_tail(uid: &str) -> &str {
    uid.rsplit(':').next().unwrap_or(uid)
}

fn ticket(uid: impl Into<String>) -> EntityRef {
    EntityRef::new(Kind::Ticket, uid)
}

fn of(kind: Kind, id: &str) -> EntityRef {
    EntityRef::new(kind, id)
}

/// A card's work is one of these; a `race` is the batch several tasks ran in.
fn work_kind(kind: &str) -> Option<Kind> {
    match kind {
        "task" => Some(Kind::Task),
        "chain" => Some(Kind::Chain),
        "team_run" => Some(Kind::TeamRun),
        _ => None,
    }
}

/// A chat as its surface names it: a repository chat needs its project (`scope`), the others do not.
fn chat_ref(surface: &str, scope: &str, conversation: &str) -> Option<EntityRef> {
    match surface {
        "panel" if !scope.is_empty() => Some(EntityRef::panel_chat(scope, conversation)),
        "ws" | "chat" => Some(EntityRef::conversation(surface, conversation)),
        _ => None,
    }
}

/// Every link another feature's table holds about `r`.
pub fn for_ref(conn: &Connection, r: &EntityRef) -> Vec<Edge> {
    let mut out = Vec::new();
    let id = r.id.as_str();
    // What was verified about it («Estado del commit»): the last run of each source that was about this
    // thing — a branch's tests and scans, a pull request's review, a design's, a chain's.
    if r.kind != Kind::Check {
        for [run] in rows::<1>(
            conn,
            "SELECT q.id FROM quality_runs q WHERE q.subject = ?1 AND q.rowid = (
                 SELECT o.rowid FROM quality_runs o WHERE o.subject = q.subject AND o.source = q.source ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1)",
            &[&r.to_string()],
        ) {
            out.push(edge(r.clone(), of(Kind::Check, &run), "check_subject"));
        }
    }
    match r.kind {
        Kind::Ticket => {
            // «Empezar»: the branch the ticket is worked on, and its pull request once there is one.
            for [project, branch, pr_id] in rows::<3>(conn, "SELECT project_id, branch, pr_id FROM ticket_links WHERE ticket_uid = ?1", &[&id]) {
                out.push(edge(r.clone(), EntityRef::branch(&project, &branch), "ticket_branch"));
                if let Some(pr) = pr_id.parse::<i64>().ok().filter(|n| *n > 0) {
                    out.push(edge(r.clone(), EntityRef::pr(&project, pr), "ticket_pr"));
                }
            }
            // The card it was imported into.
            for [item] in rows::<1>(
                conn,
                "SELECT id FROM agent_backlog_items WHERE ticket != '' AND json_valid(ticket) AND json_extract(ticket, '$.uid') = ?1",
                &[&id],
            ) {
                out.push(edge(of(Kind::Backlog, &item), r.clone(), "backlog_ticket"));
            }
            // The story published as it, and the chain run for it.
            let tail = uid_tail(id);
            for [story, provider, org, key, number] in rows::<5>(
                conn,
                "SELECT d.id, b.board_provider, b.ado_org, d.work_item_key, d.work_item_id
                 FROM story_drafts d JOIN story_batches b ON b.id = d.batch_id
                 WHERE d.work_item_key = ?1 OR CAST(d.work_item_id AS TEXT) = ?1",
                &[&tail],
            ) {
                if board_uid(&provider, &org, &key, &number).as_deref() == Some(id) {
                    out.push(edge(of(Kind::Story, &story), r.clone(), "story_ticket"));
                }
            }
            for [chain, provider, org, key, number] in rows::<5>(
                conn,
                "SELECT id, work_item_provider, work_item_org, work_item_key, work_item_id FROM agent_chains
                 WHERE work_item_key = ?1 OR CAST(work_item_id AS TEXT) = ?1",
                &[&tail],
            ) {
                if board_uid(&provider, &org, &key, &number).as_deref() == Some(id) {
                    out.push(edge(of(Kind::Chain, &chain), r.clone(), "chain_ticket"));
                }
            }
        }
        Kind::Branch => {
            let Some((project, branch)) = r.split() else { return out };
            for [uid, pr_id] in rows::<2>(conn, "SELECT ticket_uid, pr_id FROM ticket_links WHERE project_id = ?1 AND branch = ?2", &[&project, &branch]) {
                out.push(edge(ticket(uid), r.clone(), "ticket_branch"));
                if let Some(pr) = pr_id.parse::<i64>().ok().filter(|n| *n > 0) {
                    out.push(edge(r.clone(), EntityRef::pr(project, pr), "branch_pr"));
                }
            }
            for [task] in rows::<1>(conn, "SELECT id FROM agent_tasks WHERE project_id = ?1 AND worktree_branch = ?2", &[&project, &branch]) {
                out.push(edge(of(Kind::Task, &task), r.clone(), "task_branch"));
            }
            for [run] in rows::<1>(conn, "SELECT DISTINCT run_id FROM agent_team_items WHERE project_id = ?1 AND branch = ?2", &[&project, &branch]) {
                out.push(edge(of(Kind::TeamRun, &run), r.clone(), "team_branch"));
            }
        }
        Kind::Pr => {
            let Some((project, number)) = r.split() else { return out };
            for [uid, branch] in rows::<2>(conn, "SELECT ticket_uid, branch FROM ticket_links WHERE project_id = ?1 AND pr_id = ?2", &[&project, &number]) {
                out.push(edge(ticket(uid), r.clone(), "ticket_pr"));
                out.push(edge(EntityRef::branch(project, &branch), r.clone(), "branch_pr"));
            }
            // The latest review of it: each iteration is a row, and the last one is the one that counts.
            for [review] in rows::<1>(
                conn,
                "SELECT id FROM review_runs WHERE project_id = ?1 AND pr_id = ?2 ORDER BY created_at DESC, iter DESC LIMIT 1",
                &[&project, &number],
            ) {
                out.push(edge(of(Kind::Review, &review), r.clone(), "review_pr"));
            }
        }
        Kind::Review => {
            for [project, pr_id] in rows::<2>(conn, "SELECT COALESCE(project_id, ''), pr_id FROM review_runs WHERE id = ?1", &[&id]) {
                if let Some(pr) = pr_id.parse::<i64>().ok().filter(|n| *n > 0 && !project.is_empty()) {
                    out.push(edge(r.clone(), EntityRef::pr(&project, pr), "review_pr"));
                }
            }
        }
        Kind::Check => {
            for [subject, project, sha] in rows::<3>(conn, "SELECT subject, COALESCE(project_id, ''), sha FROM quality_runs WHERE id = ?1", &[&id]) {
                if let Ok(about) = EntityRef::parse(&subject) {
                    out.push(edge(about, r.clone(), "check_subject"));
                }
                // The commit it ran on, when it knew one whole enough to name.
                if !project.is_empty() && sha.len() >= 7 {
                    out.push(edge(EntityRef::commit(&project, &sha), r.clone(), "check_commit"));
                }
            }
        }
        Kind::Commit => {
            let Some((project, sha)) = r.split() else { return out };
            // A source that only knows the short hash (the Revisor reads seven characters) still
            // matches the whole one, and the other way round.
            for [run] in rows::<1>(
                conn,
                "SELECT q.id FROM quality_runs q WHERE q.project_id = ?1 AND length(q.sha) >= 7
                 AND (q.sha = ?2 OR substr(?2, 1, length(q.sha)) = q.sha OR substr(q.sha, 1, length(?2)) = ?2)
                 AND q.rowid = (SELECT o.rowid FROM quality_runs o WHERE o.project_id = q.project_id AND o.sha = q.sha AND o.source = q.source AND o.subject = q.subject
                                ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1)
                 ORDER BY q.created_at DESC LIMIT 24",
                &[&project, &sha],
            ) {
                out.push(edge(r.clone(), of(Kind::Check, &run), "check_commit"));
            }
        }
        Kind::Repo => {
            for [flow] in rows::<1>(conn, "SELECT flow_id FROM flow_repo_links WHERE project_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Flow, &flow), r.clone(), "flow_repo"));
            }
            for [design] in rows::<1>(conn, "SELECT id FROM design_docs WHERE origin_project_id = ?1 ORDER BY updated_at DESC LIMIT 24", &[&id]) {
                out.push(edge(of(Kind::Design, &design), r.clone(), "origin_repo"));
            }
            for [diagram] in rows::<1>(conn, "SELECT id FROM diagrams WHERE origin_project_id = ?1 ORDER BY updated_at DESC LIMIT 24", &[&id]) {
                out.push(edge(of(Kind::Diagram, &diagram), r.clone(), "origin_repo"));
            }
        }
        // A flow kept as a file of a repository.
        Kind::Flow => {
            for [project] in rows::<1>(conn, "SELECT project_id FROM flow_repo_links WHERE flow_id = ?1", &[&id]) {
                out.push(edge(r.clone(), of(Kind::Repo, &project), "flow_repo"));
            }
        }
        Kind::ApiCollection => {
            for [request] in rows::<1>(conn, "SELECT id FROM api_requests WHERE collection_id = ?1 ORDER BY sort_order LIMIT 24", &[&id]) {
                out.push(edge(r.clone(), of(Kind::ApiRequest, &request), "collection_request"));
            }
        }
        Kind::ApiRequest => {
            for [collection] in rows::<1>(conn, "SELECT collection_id FROM api_requests WHERE id = ?1", &[&id]) {
                out.push(edge(of(Kind::ApiCollection, &collection), r.clone(), "collection_request"));
            }
        }
        // The repository a design or a diagram was drawn from.
        Kind::Design => {
            for [project] in rows::<1>(conn, "SELECT origin_project_id FROM design_docs WHERE id = ?1 AND origin_project_id != ''", &[&id]) {
                out.push(edge(r.clone(), of(Kind::Repo, &project), "origin_repo"));
            }
        }
        Kind::Diagram => {
            for [project] in rows::<1>(conn, "SELECT origin_project_id FROM diagrams WHERE id = ?1 AND origin_project_id != ''", &[&id]) {
                out.push(edge(r.clone(), of(Kind::Repo, &project), "origin_repo"));
            }
        }
        Kind::Backlog => {
            for [kind, target] in rows::<2>(conn, "SELECT kind, ref_id FROM agent_backlog_links WHERE item_id = ?1", &[&id]) {
                if let Some(kind) = work_kind(&kind) {
                    out.push(edge(r.clone(), of(kind, &target), "backlog_work"));
                } else if kind == "race" {
                    for [task] in rows::<1>(conn, "SELECT id FROM agent_tasks WHERE batch_id = ?1", &[&target]) {
                        out.push(edge(r.clone(), of(Kind::Task, &task), "backlog_work"));
                    }
                }
            }
            for [uid] in rows::<1>(
                conn,
                "SELECT COALESCE(json_extract(ticket, '$.uid'), '') FROM agent_backlog_items WHERE id = ?1 AND ticket != '' AND json_valid(ticket)",
                &[&id],
            ) {
                if !uid.is_empty() {
                    out.push(edge(r.clone(), ticket(uid), "backlog_ticket"));
                }
            }
        }
        Kind::Task => {
            for [item] in rows::<1>(conn, "SELECT item_id FROM agent_backlog_links WHERE kind = 'task' AND ref_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Backlog, &item), r.clone(), "backlog_work"));
            }
            for [item] in rows::<1>(
                conn,
                "SELECT l.item_id FROM agent_backlog_links l JOIN agent_tasks t ON t.batch_id = l.ref_id
                 WHERE l.kind = 'race' AND t.id = ?1 AND t.batch_id IS NOT NULL AND t.batch_id != ''",
                &[&id],
            ) {
                out.push(edge(of(Kind::Backlog, &item), r.clone(), "backlog_work"));
            }
            for [project, branch] in rows::<2>(conn, "SELECT project_id, COALESCE(worktree_branch, '') FROM agent_tasks WHERE id = ?1", &[&id]) {
                if !branch.is_empty() {
                    out.push(edge(r.clone(), EntityRef::branch(&project, &branch), "task_branch"));
                }
            }
            for [chain] in rows::<1>(conn, "SELECT DISTINCT chain_id FROM agent_chain_steps WHERE task_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Chain, &chain), r.clone(), "chain_task"));
            }
            for [run] in rows::<1>(conn, "SELECT DISTINCT run_id FROM agent_team_items WHERE task_id = ?1", &[&id]) {
                out.push(edge(of(Kind::TeamRun, &run), r.clone(), "team_task"));
            }
            for [sandbox] in rows::<1>(conn, "SELECT id FROM agent_sandboxes WHERE task_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Sandbox, &sandbox), r.clone(), "sandbox_task"));
            }
        }
        Kind::Chain => {
            for [item] in rows::<1>(conn, "SELECT item_id FROM agent_backlog_links WHERE kind = 'chain' AND ref_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Backlog, &item), r.clone(), "backlog_work"));
            }
            for [provider, org, key, number] in rows::<4>(
                conn,
                "SELECT work_item_provider, work_item_org, work_item_key, work_item_id FROM agent_chains WHERE id = ?1",
                &[&id],
            ) {
                if let Some(uid) = board_uid(&provider, &org, &key, &number) {
                    out.push(edge(r.clone(), ticket(uid), "chain_ticket"));
                }
            }
            for [task] in rows::<1>(conn, "SELECT DISTINCT task_id FROM agent_chain_steps WHERE chain_id = ?1 AND task_id IS NOT NULL AND task_id != ''", &[&id]) {
                out.push(edge(r.clone(), of(Kind::Task, &task), "chain_task"));
            }
        }
        Kind::TeamRun => {
            for [item] in rows::<1>(conn, "SELECT item_id FROM agent_backlog_links WHERE kind = 'team_run' AND ref_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Backlog, &item), r.clone(), "backlog_work"));
            }
            for [task, project, branch] in rows::<3>(
                conn,
                "SELECT COALESCE(task_id, ''), COALESCE(project_id, ''), COALESCE(branch, '') FROM agent_team_items WHERE run_id = ?1",
                &[&id],
            ) {
                if !task.is_empty() {
                    out.push(edge(r.clone(), of(Kind::Task, &task), "team_task"));
                }
                if !project.is_empty() && !branch.is_empty() {
                    out.push(edge(r.clone(), EntityRef::branch(&project, &branch), "team_branch"));
                }
            }
        }
        Kind::Story => {
            for [sandbox] in rows::<1>(conn, "SELECT id FROM agent_sandboxes WHERE story_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Sandbox, &sandbox), r.clone(), "sandbox_story"));
            }
            for [provider, org, key, number] in rows::<4>(
                conn,
                "SELECT b.board_provider, b.ado_org, d.work_item_key, d.work_item_id
                 FROM story_drafts d JOIN story_batches b ON b.id = d.batch_id WHERE d.id = ?1",
                &[&id],
            ) {
                if let Some(uid) = board_uid(&provider, &org, &key, &number) {
                    out.push(edge(r.clone(), ticket(uid), "story_ticket"));
                }
            }
        }
        Kind::Sandbox => {
            for [story, task] in rows::<2>(conn, "SELECT COALESCE(story_id, ''), COALESCE(task_id, '') FROM agent_sandboxes WHERE id = ?1", &[&id]) {
                if !story.is_empty() {
                    out.push(edge(r.clone(), of(Kind::Story, &story), "sandbox_story"));
                }
                if !task.is_empty() {
                    out.push(edge(r.clone(), of(Kind::Task, &task), "sandbox_task"));
                }
            }
        }
        Kind::Meeting => {
            for [note] in rows::<1>(conn, "SELECT note_id FROM meetings WHERE id = ?1", &[&id]) {
                out.push(edge(r.clone(), of(Kind::Note, &note), "meeting_note"));
            }
        }
        Kind::Note => {
            for [meeting] in rows::<1>(conn, "SELECT id FROM meetings WHERE note_id = ?1", &[&id]) {
                out.push(edge(of(Kind::Meeting, &meeting), r.clone(), "meeting_note"));
            }
            // «Relacionadas»: the later note follows or resembles the earlier one.
            for [later, earlier, kind] in rows::<3>(
                conn,
                "SELECT later_id, earlier_id, kind FROM note_relations WHERE status = 'linked' AND (later_id = ?1 OR earlier_id = ?1)",
                &[&id],
            ) {
                let via = if kind == "continues" { "note_continues" } else { "note_related" };
                out.push(edge(of(Kind::Note, &later), of(Kind::Note, &earlier), via));
            }
        }
        Kind::Chat => {
            let Some((surface, rest)) = r.chat_parts() else { return out };
            let (project, conversation) = if surface == "panel" { rest.split_once(':').unwrap_or(("", rest)) } else { ("", rest) };
            // What its answers were filed as.
            let filed = if surface == "panel" {
                rows::<2>(
                    conn,
                    "SELECT DISTINCT workspace_id, name FROM chat_artifacts WHERE surface = 'panel' AND conversation_id = ?1 AND project_id = ?2",
                    &[&conversation, &project],
                )
            } else {
                rows::<2>(conn, "SELECT DISTINCT workspace_id, name FROM chat_artifacts WHERE surface != 'panel' AND conversation_id = ?1", &[&conversation])
            };
            for [workspace, name] in filed {
                out.push(edge(r.clone(), EntityRef::artifact(&workspace, &name), "chat_artifact"));
            }
            // The chat it was started under, and the ones started under it.
            for [child, child_surface, parent, scope] in rows::<4>(
                conn,
                "SELECT conversation_id, surface, parent_id, scope_id FROM chat_lineage WHERE conversation_id = ?1 OR parent_id = ?1",
                &[&conversation],
            ) {
                if child_surface != surface || (surface == "panel" && scope != project) {
                    continue;
                }
                if let (Some(child), Some(parent)) = (chat_ref(&child_surface, &scope, &child), chat_ref(&child_surface, &scope, &parent)) {
                    out.push(edge(child, parent, "chat_parent"));
                }
            }
        }
        Kind::Artifact => {
            let Some((workspace, name)) = r.split() else { return out };
            for [surface, conversation, project] in rows::<3>(
                conn,
                "SELECT DISTINCT surface, conversation_id, COALESCE(project_id, '') FROM chat_artifacts WHERE workspace_id = ?1 AND name = ?2",
                &[&workspace, &name],
            ) {
                if let Some(chat) = chat_ref(&surface, &project, &conversation) {
                    out.push(edge(chat, r.clone(), "chat_artifact"));
                }
            }
        }
        Kind::Doc | Kind::PipelineRun | Kind::DbConnection => {}
    }
    out.sort_by(|x, y| (&x.a, &x.b, x.via).cmp(&(&y.a, &y.b, y.via)));
    out.dedup();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::seeded;

    const TICKET: &str = "ticket:jira:https://acme.atlassian.net:ABC-5";

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    /// What `text` is linked to, as `other end ← via`.
    fn around(conn: &Connection, text: &str) -> Vec<String> {
        let me = r(text);
        let mut out: Vec<String> = for_ref(conn, &me).into_iter().map(|e| format!("{} ← {}", if e.a == me { e.b } else { e.a }, e.via)).collect();
        out.sort();
        out
    }

    /// Every link is found from both of its ends: a panel that shows it on one side and not the
    /// other is a link nobody can follow back.
    #[test]
    fn every_link_reads_the_same_from_either_end() {
        let conn = seeded();
        let starts = [
            TICKET, "branch:p1:feature/ABC-5-citas", "pr:p1:42", "review:rv1", "backlog:k1", "task:t1", "chain:c1", "team_run:r1", "story:s1",
            "sandbox:x1", "meeting:m1", "note:plan", "note:follow", "chat:ws:cv1", "chat:ws:cv2", "artifact:w1:plan-de-pruebas", "chat:panel:p1:s-9",
        ];
        for start in starts {
            let edges = for_ref(&conn, &r(start));
            assert!(!edges.is_empty(), "{start} has links in the seed");
            for e in edges {
                let other = if e.a.to_string() == start { e.b.clone() } else { e.a.clone() };
                assert!(for_ref(&conn, &other).contains(&e), "{start} → {other} ({}) is not found from {other}", e.via);
            }
        }
    }

    #[test]
    fn a_ticket_finds_its_code_its_card_its_story_and_its_chain() {
        let conn = seeded();
        assert_eq!(
            around(&conn, TICKET),
            ["backlog:k1 ← backlog_ticket", "branch:p1:feature/ABC-5-citas ← ticket_branch", "chain:c1 ← chain_ticket", "pr:p1:42 ← ticket_pr", "story:s1 ← story_ticket"]
        );
    }

    #[test]
    fn a_pull_request_finds_its_ticket_its_branch_and_its_last_review() {
        let conn = seeded();
        conn.execute(
            "INSERT INTO review_runs (id, project_id, workspace_id, repo_key, pr_id, iter, level, meta, review_md, created_at)
             VALUES ('rv0', 'p1', 'w1', 'k', 42, 1, 'full', '{}', '', '2026-01-01T00:00:00+00:00')",
            [],
        )
        .unwrap();
        assert_eq!(
            around(&conn, "pr:p1:42"),
            ["branch:p1:feature/ABC-5-citas ← branch_pr", "review:rv1 ← review_pr", format!("{TICKET} ← ticket_pr").as_str()]
        );
    }

    #[test]
    fn a_task_finds_who_asked_for_it_and_where_it_ran() {
        let conn = seeded();
        assert_eq!(
            around(&conn, "task:t1"),
            ["backlog:k1 ← backlog_work", "branch:p1:feature/ABC-5-citas ← task_branch", "chain:c1 ← chain_task", "sandbox:x1 ← sandbox_task", "team_run:r1 ← team_task"]
        );
    }

    #[test]
    fn a_race_links_the_card_to_each_task_that_ran_in_it() {
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO agent_tasks (id, workspace_id, project_id, conversation_id, batch_id, created_at, updated_at) VALUES ('ra', 'w1', 'p1', 'agent-ra', 'race1', 'x', 'x');
             INSERT INTO agent_tasks (id, workspace_id, project_id, conversation_id, batch_id, created_at, updated_at) VALUES ('rb', 'w1', 'p1', 'agent-rb', 'race1', 'x', 'x');
             INSERT INTO agent_backlog_links (id, item_id, kind, ref_id, created_at) VALUES ('l2', 'k1', 'race', 'race1', 'x');",
        )
        .unwrap();
        let card = around(&conn, "backlog:k1");
        assert!(card.contains(&"task:ra ← backlog_work".to_string()) && card.contains(&"task:rb ← backlog_work".to_string()), "{card:?}");
        assert_eq!(around(&conn, "task:ra"), ["backlog:k1 ← backlog_work"]);
    }

    #[test]
    fn a_note_finds_its_meeting_and_the_notes_it_follows() {
        let conn = seeded();
        assert_eq!(around(&conn, "note:plan"), ["meeting:m1 ← meeting_note", "note:follow ← note_continues"]);
        conn.execute("UPDATE note_relations SET status = 'dismissed'", []).unwrap();
        assert_eq!(around(&conn, "note:plan"), ["meeting:m1 ← meeting_note"]);
    }

    #[test]
    fn a_chat_finds_what_it_filed_and_the_chat_it_came_from() {
        let conn = seeded();
        assert_eq!(around(&conn, "chat:ws:cv1"), ["artifact:w1:plan-de-pruebas ← chat_artifact", "chat:ws:cv2 ← chat_parent"]);
        assert_eq!(around(&conn, "chat:panel:p1:s-9"), ["chat:panel:p1:s-10 ← chat_parent"]);
        // The same session id in another repository's log is another chat.
        assert!(around(&conn, "chat:panel:p2:s-9").is_empty());
    }

    #[test]
    fn an_azure_story_joins_its_ticket_however_the_organisation_was_typed() {
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO story_batches (id, workspace_id, project_id, title, ado_org, created_at, updated_at) VALUES ('sb2', 'w1', 'p1', 'Reportes', 'https://dev.azure.com/Acme/', 'x', 'x');
             INSERT INTO story_drafts (id, batch_id, title, work_item_id, created_at, updated_at) VALUES ('s2', 'sb2', 'Exportar a PDF', 9, 'x', 'x');
             INSERT INTO story_drafts (id, batch_id, title, created_at, updated_at) VALUES ('s3', 'sb2', 'Sin publicar', 'x', 'x');",
        )
        .unwrap();
        assert_eq!(around(&conn, "story:s2"), ["ticket:azure:acme:9 ← story_ticket"]);
        assert_eq!(around(&conn, "ticket:azure:acme:9"), ["story:s2 ← story_ticket"]);
        assert!(around(&conn, "story:s3").is_empty(), "a story that was never published has no ticket");
        // Number 9 of another organisation is another ticket.
        assert!(around(&conn, "ticket:azure:otra:9").is_empty());
    }

    #[test]
    fn what_has_no_table_of_links_has_none() {
        let conn = seeded();
        for text in ["design:d1", "diagram:g1", "doc:nope", "branch:nope", "pr:p1", "chat:weird:x", "artifact:w1"] {
            assert!(for_ref(&conn, &r(text)).is_empty(), "{text}");
        }
    }
}
