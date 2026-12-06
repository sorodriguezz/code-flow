//! «Hilo»: what a thing is tied to, whatever kind of thing it is.
//!
//! The app holds stories, designs, notes, tickets, branches, pull requests, agent work and chats,
//! and each feature has linked its own things its own way. This is the layer above them:
//!
//! * [`refs`] — one way to name any of them (`kind:id`);
//! * [`resolve`] — what a reference reads as, and the single place that decides who may see it;
//! * [`store`] — the links that had nowhere to live (a design and its story, a note and a PR);
//! * [`derived`] — the links other features already keep, read where they are;
//! * [`thread`] — one step out from a thing («Relacionado») and the walk from there («Hilo»);
//! * [`search`] — finding a thing by name, to link it;
//! * [`capture`] — the links the app writes on its own: what a chat cited and what it made;
//! * [`cite`] — `@ticket:`, `@pr:`, `@pipeline:` and `@request:` in a chat, read as a model may;
//! * [`tools`] — `related`, for the models.

pub mod capture;
pub mod cite;
pub mod derived;
pub mod mention;
pub mod refs;
pub mod resolve;
pub mod search;
pub mod store;
pub mod thread;
pub mod tools;

pub use refs::{EntityRef, Kind};

/// The tables, and the links whose end is gone: run last among the migrations, because the sweep
/// reads every other feature's tables.
pub fn migrate(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    store::migrate(conn)?;
    store::sweep(conn)?;
    Ok(())
}

/// A database with one of everything, for the tests of this module.
#[cfg(test)]
pub(crate) mod testing {
    use rusqlite::{params, Connection};

    /// Two workspaces, a repository in each, and the books notes go in — one of them local-only.
    pub fn db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrations::run(&conn).unwrap();
        conn.execute_batch(
            "DELETE FROM workspaces;
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w1', 'Flow', 'book', '#111', 0, '2026-01-01T00:00:00+00:00');
             INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w2', 'Otro', 'book', '#111', 1, '2026-01-01T00:00:00+00:00');
             INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p1', 'w1', 'web', '/tmp/links-web', '2026-01-01T00:00:00+00:00');
             INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p2', 'w2', 'otro', '/tmp/links-otro', '2026-01-01T00:00:00+00:00');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b1', 'w1', NULL, 'Cuaderno', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, created_at, updated_at) VALUES ('b2', 'w2', NULL, 'Otro', '', 0, 'x', 'x');
             INSERT INTO note_books (id, workspace_id, parent_id, name, color, sort_order, local_only, created_at, updated_at) VALUES ('secret', 'w1', NULL, 'Privado', '', 1, 1, 'x', 'x');",
        )
        .unwrap();
        conn
    }

    pub fn note(conn: &Connection, id: &str, workspace: &str, book: &str, title: &str) {
        conn.execute(
            "INSERT INTO notes (id, workspace_id, book_id, title, content, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, '', '2026-01-02T10:00:00+00:00', '2026-01-02T10:00:00+00:00')",
            params![id, workspace, book, title],
        )
        .unwrap();
    }

    /// One requirement followed all the way: a meeting and its note, the story written from it and
    /// the ticket it was published as, the card, the task, the chain and the team that worked it,
    /// its branch, pull request and review, a sandbox, a design, and the chats around it.
    pub fn seeded() -> Connection {
        let conn = db();
        note(&conn, "plan", "w1", "b1", "Plan de citas");
        note(&conn, "follow", "w1", "b1", "Seguimiento de citas");
        conn.execute_batch(
            r#"
            INSERT INTO note_relations (id, later_id, earlier_id, kind, created_at, updated_at) VALUES ('nr1', 'follow', 'plan', 'continues', 'x', 'x');
            INSERT INTO meetings (id, workspace_id, note_id, status, started_at, created_at, updated_at) VALUES ('m1', 'w1', 'plan', 'done', '2026-01-02T10:00:00+00:00', 'x', 'x');
            INSERT INTO story_batches (id, workspace_id, project_id, title, board_provider, ado_org, created_at, updated_at)
                VALUES ('sb1', 'w1', 'p1', 'Citas', 'jira', 'https://acme.atlassian.net', 'x', 'x');
            INSERT INTO story_drafts (id, batch_id, title, work_item_id, work_item_key, work_item_url, board_state, status, created_at, updated_at)
                VALUES ('s1', 'sb1', 'Agendar una cita', 10005, 'ABC-5', 'https://acme.atlassian.net/browse/ABC-5', 'Active', 'published', 'x', '2026-01-03');
            INSERT INTO design_docs (id, workspace_id, name, body, created_at, updated_at) VALUES ('d1', 'w1', 'Onboarding', '{}', 'x', '2026-01-03');
            INSERT INTO diagrams (id, workspace_id, title, format, created_at, updated_at) VALUES ('g1', 'w1', 'Mapa de servicios', 'arch', 'x', 'x');
            INSERT INTO agent_backlog_items (id, workspace_id, title, ticket, created_at, updated_at)
                VALUES ('k1', 'w1', 'Citas en la app', '{"provider":"jira","uid":"jira:https://acme.atlassian.net:ABC-5","key":"ABC-5","url":"https://acme.atlassian.net/browse/ABC-5","title":"Agendar una cita"}', 'x', 'x');
            INSERT INTO agent_backlog_links (id, item_id, kind, ref_id, created_at) VALUES ('l1', 'k1', 'task', 't1', 'x');
            INSERT INTO agent_tasks (id, workspace_id, project_id, conversation_id, title, agent_name, status, worktree_branch, created_at, updated_at)
                VALUES ('t1', 'w1', 'p1', 'agent-t1', 'Implementa el formulario de citas', 'Dev', 'done', 'feature/ABC-5-citas', 'x', 'x');
            INSERT INTO agent_chains (id, project_id, title, work_item_provider, work_item_org, work_item_id, work_item_key, created_at, updated_at)
                VALUES ('c1', 'p1', 'Cadena de citas', 'jira', 'https://acme.atlassian.net', 10005, 'ABC-5', 'x', 'x');
            INSERT INTO agent_chain_steps (id, chain_id, step_index, task_id, created_at, updated_at) VALUES ('st1', 'c1', 0, 't1', 'x', 'x');
            INSERT INTO agent_team_runs (id, workspace_id, title, team_name, created_at, updated_at) VALUES ('r1', 'w1', 'Equipo de citas', 'Producto', 'x', 'x');
            INSERT INTO agent_team_items (id, run_id, key, kind, task_id, project_id, branch, created_at, updated_at)
                VALUES ('i1', 'r1', 'a', 'work', 't1', 'p1', 'feature/ABC-5-citas', 'x', 'x');
            INSERT INTO agent_sandboxes (id, workspace_id, project_id, task_id, story_id, title, runtime, image, branch, status, created_at, updated_at)
                VALUES ('x1', 'w1', 'p1', 't1', 's1', 'Entorno de citas', 'docker', 'node:22', 'feature/ABC-5-citas', 'running', 'x', 'x');
            INSERT INTO ticket_links (id, workspace_id, project_id, provider, account, ticket_uid, ticket, branch, pr_id, pr_url, stage, created_at, updated_at)
                VALUES ('tl1', 'w1', 'p1', 'jira', 'https://acme.atlassian.net', 'jira:https://acme.atlassian.net:ABC-5',
                        '{"title":"Agendar una cita","state":"In Progress","url":"https://acme.atlassian.net/browse/ABC-5"}',
                        'feature/ABC-5-citas', 42, 'https://example.test/pr/42', 'review', 'x', 'x');
            INSERT INTO review_runs (id, project_id, workspace_id, repo_key, pr_id, iter, level, meta, review_md, created_at)
                VALUES ('rv1', 'p1', 'w1', 'k', 42, 2, 'full', '{"pr_title":"Formulario de citas"}', '', '2026-02-01T00:00:00+00:00');
            INSERT INTO activity_log (id, project_id, session_id, question, answer, created_at) VALUES ('a1', 'p1', 's-9', '¿Cómo valido la fecha?', 'Así.', '2026-01-04T10:00:00+00:00');
            INSERT INTO activity_log (id, project_id, session_id, question, answer, created_at) VALUES ('a2', 'p1', 's-10', 'Sigue con la hora', 'Hecho.', '2026-01-04T11:00:00+00:00');
            INSERT INTO chat_conversations (id, workspace_id, title, provider, workspace_scope, created_at, updated_at) VALUES ('cv1', 'w1', 'Plan del sprint', 'claude', 1, 'x', 'x');
            INSERT INTO chat_conversations (id, workspace_id, title, provider, workspace_scope, created_at, updated_at) VALUES ('cv2', 'w1', 'Subchat del plan', 'claude', 1, 'x', 'x');
            INSERT INTO chat_lineage (conversation_id, surface, parent_id, kind, scope_id, created_at) VALUES ('s-10', 'panel', 's-9', 'new', 'p1', 'x');
            INSERT INTO chat_lineage (conversation_id, surface, parent_id, kind, scope_id, created_at) VALUES ('cv2', 'ws', 'cv1', 'new', 'w1', 'x');
            INSERT INTO chat_artifacts (id, workspace_id, surface, conversation_id, name, title, kind, content, version, created_at)
                VALUES ('ar1', 'w1', 'ws', 'cv1', 'plan-de-pruebas', 'Plan de pruebas', 'markdown', '# Plan', 1, 'x');
            "#,
        )
        .unwrap();
        conn
    }
}
