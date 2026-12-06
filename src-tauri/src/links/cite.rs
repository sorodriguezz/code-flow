//! `@ticket:`, `@pr:`, `@pipeline:` and `@request:` in a chat: the thing named rides the question as
//! one line — what it is called, where it lives, its state and its address — with what it is tied
//! to, so «¿en qué quedó @ticket:ABC-5?» needs no search first.
//!
//! Everything goes through [`describe`] as the engine that will read it: another workspace's thing
//! is not there, nothing is there for a cloud engine when the workspace's switch is off, and a saved
//! request reads without its address (a query string is where keys get pasted). A database
//! connection has no mention at all — a model is told nothing about one here.
//!
//! What a mention names is what CodeFlow last saw of it: a ticket or a pull request lives on its
//! board or host, and a chat is not worth a request to one. The note says so.

use rusqlite::{params, Connection};

use super::refs::{EntityRef, Kind};
use super::resolve::{describe, Card, Viewer};
use super::{search, tools};

/// What follows the `@` — read by `chat_refs::refs::tagged`.
pub const TICKET_PREFIXES: [&str; 1] = ["@ticket:"];
pub const PR_PREFIXES: [&str; 1] = ["@pr:"];
pub const PIPELINE_PREFIXES: [&str; 1] = ["@pipeline:"];
pub const REQUEST_PREFIXES: [&str; 1] = ["@request:"];

/// How many of each kind one question brings.
const PER_KIND: usize = 4;

/// The workspace's repositories, `(id, name as a mention writes it)`.
fn repositories(conn: &Connection, workspace_id: &str) -> Vec<(String, String)> {
    let rows: Vec<(String, String)> = conn
        .prepare("SELECT id, name FROM projects WHERE workspace_id = ?1 ORDER BY lower(name)")
        .and_then(|mut stmt| stmt.query_map(params![workspace_id], |row| Ok((row.get(0)?, row.get(1)?)))?.collect())
        .unwrap_or_default();
    rows.into_iter().map(|(id, name)| (id, crate::ai::mention_name(&name))).collect()
}

/// `web#42` → `(Some("web"), "42")`; `42` and `#42` → `(None, "42")`.
fn repo_and_number(handle: &str) -> (Option<&str>, &str) {
    match handle.rsplit_once('#') {
        Some((repo, number)) if !repo.is_empty() => (Some(repo), number),
        Some((_, number)) => (None, number),
        None => (None, handle),
    }
}

/// The ticket this workspace knows by `handle`: its key on the board (`ABC-5`, `123`), in any case.
fn ticket(conn: &Connection, viewer: Viewer, handle: &str) -> Option<Card> {
    // A whole id (`jira:https://…:ABC-5`) is read by its key, like the short form.
    let wanted = handle.rsplit(':').next().unwrap_or(handle).trim_start_matches('#').to_lowercase();
    if wanted.is_empty() {
        return None;
    }
    search::search(conn, viewer, &wanted, &[Kind::Ticket])
        .into_iter()
        .find(|card| card.r.id.rsplit(':').next().is_some_and(|key| key.to_lowercase() == wanted))
}

/// A pull request by `repo#number`, or by its number alone when that names one.
fn pull_request(conn: &Connection, viewer: Viewer, workspace_id: &str, handle: &str) -> Result<Card, String> {
    let (repo, number) = repo_and_number(handle);
    let number: i64 = number.parse().map_err(|_| "escríbelo como @pr:<repositorio>#<número>.".to_string())?;
    let all = repositories(conn, workspace_id);
    let chosen: Vec<&(String, String)> = match repo {
        Some(name) => all.iter().filter(|(_, mention)| mention.eq_ignore_ascii_case(name)).collect(),
        None => all.iter().collect(),
    };
    let cards: Vec<Card> = chosen.iter().filter_map(|(id, _)| describe(conn, &EntityRef::new(Kind::Pr, format!("{id}:{number}")), viewer)).collect();
    // One the app has seen — reviewed, tied to a ticket or linked by hand — says more than a number.
    let seen = |card: &Card| card.title.contains(" · ") || !card.url.is_empty() || !card.state.is_empty();
    let mut known: Vec<Card> = cards.iter().filter(|card| seen(card)).cloned().collect();
    match (known.len(), cards.len()) {
        (1, _) => Ok(known.remove(0)),
        (0, 1) => Ok(cards.into_iter().next().unwrap_or_else(|| unreachable!())),
        (0, 0) => Err("no hay ningún repositorio con ese nombre en este workspace.".to_string()),
        _ => Err(format!("hay más de un repositorio que puede tenerlo; escríbelo como @pr:<repositorio>#{number}.")),
    }
}

/// A pipeline run this workspace has linked, by `repo#run` or by the run's number alone.
fn pipeline_run(conn: &Connection, viewer: Viewer, workspace_id: &str, handle: &str) -> Option<Card> {
    let (repo, run) = repo_and_number(handle);
    if run.is_empty() {
        return None;
    }
    let all = repositories(conn, workspace_id);
    search::search(conn, viewer, run, &[Kind::PipelineRun]).into_iter().find(|card| {
        let same_run = card.r.id.rsplit(':').next() == Some(run);
        let same_repo = repo.is_none_or(|name| {
            card.project_id.as_deref().is_some_and(|id| all.iter().any(|(project, mention)| project == id && mention.eq_ignore_ascii_case(name)))
        });
        same_run && same_repo
    })
}

/// A saved request of the API client by its name, in any case, or by its id.
fn request(conn: &Connection, viewer: Viewer, handle: &str) -> Option<Card> {
    if let Some(card) = describe(conn, &EntityRef::new(Kind::ApiRequest, handle), viewer) {
        return Some(card);
    }
    let wanted = handle.to_lowercase();
    search::search(conn, viewer, handle, &[Kind::ApiRequest]).into_iter().find(|card| card.title.to_lowercase() == wanted)
}

/// One cited thing: its line, and what it is tied to.
fn block(conn: &Connection, viewer: Viewer, said: &str, card: &Card) -> String {
    let tied = tools::for_model(conn, viewer.workspace_id, &card.r, viewer.cloud);
    let head = tools::head(card);
    if tied.is_empty() { format!("{said} → {head}") } else { format!("{said} → {head}\n{tied}") }
}

/// The note for a question's `@ticket:`, `@pr:`, `@pipeline:` and `@request:` citations, or empty
/// when it has none. `cloud`: the engine is not the local one, so it reads as a cloud engine does.
pub fn notes(conn: &Connection, workspace_id: &str, message: &str, cloud: bool) -> String {
    let tagged = crate::chat_refs::refs::tagged;
    let tickets = tagged(message, &TICKET_PREFIXES);
    let prs = tagged(message, &PR_PREFIXES);
    let runs = tagged(message, &PIPELINE_PREFIXES);
    let requests = tagged(message, &REQUEST_PREFIXES);
    if tickets.is_empty() && prs.is_empty() && runs.is_empty() && requests.is_empty() {
        return String::new();
    }
    let viewer = Viewer { workspace_id: Some(workspace_id), cloud };
    let mut blocks: Vec<String> = Vec::new();
    for handle in tickets.iter().take(PER_KIND) {
        blocks.push(match ticket(conn, viewer, handle) {
            Some(card) => block(conn, viewer, &format!("@ticket:{handle}"), &card),
            None => format!("@ticket:{handle}: este workspace no conoce ningún ticket con esa clave (solo los que se empezaron, importaron o vincularon aquí)."),
        });
    }
    for handle in prs.iter().take(PER_KIND) {
        blocks.push(match pull_request(conn, viewer, workspace_id, handle) {
            Ok(card) => block(conn, viewer, &format!("@pr:{handle}"), &card),
            Err(why) => format!("@pr:{handle}: {why}"),
        });
    }
    for handle in runs.iter().take(PER_KIND) {
        blocks.push(match pipeline_run(conn, viewer, workspace_id, handle) {
            Some(card) => block(conn, viewer, &format!("@pipeline:{handle}"), &card),
            None => format!("@pipeline:{handle}: este workspace no tiene vinculada ninguna corrida con ese número."),
        });
    }
    for handle in requests.iter().take(PER_KIND) {
        blocks.push(match request(conn, viewer, handle) {
            Some(card) => format!(
                "{}\n(Su dirección, sus cabeceras y sus credenciales no viajan con la mención: se usan desde el cliente de API de CodeFlow.)",
                block(conn, viewer, &format!("@request:{handle}"), &card)
            ),
            None => format!("@request:{handle}: no hay ninguna request guardada con ese nombre en este workspace."),
        });
    }
    // Titles are what people typed, on a board or here: data, like everything else retrieved.
    format!(
        "\n\n---\nTickets, pull requests, corridas de pipeline y requests que el usuario citó — lo último que CodeFlow vio de cada uno, no su estado en vivo:\n{}\n\nLa herramienta related sigue lo que cada uno tiene ligado, con la referencia que abre su línea.",
        crate::knowledge::wrap_untrusted(&blocks.join("\n\n"))
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::seeded;

    #[test]
    fn a_question_with_no_citation_adds_nothing() {
        let conn = seeded();
        assert!(notes(&conn, "w1", "¿cómo va el sprint? ana@pr:x no es una mención", false).is_empty());
    }

    #[test]
    fn a_ticket_is_cited_by_its_key_and_brings_what_it_is_tied_to() {
        let conn = seeded();
        for handle in ["ABC-5", "abc-5", "jira:https://acme.atlassian.net:ABC-5"] {
            let note = notes(&conn, "w1", &format!("¿en qué quedó @ticket:{handle}?"), false);
            assert!(note.contains("ticket:jira:https://acme.atlassian.net:ABC-5 — «ABC-5 · Agendar una cita»"), "{handle}: {note}");
            assert!(note.contains("In Progress"), "{note}");
            // Its story and its branch come along, one line each.
            assert!(note.contains("story:s1") && note.contains("feature/ABC-5-citas"), "{note}");
            assert!(note.contains("<retrieved_content"), "{note}");
        }
        assert!(notes(&conn, "w1", "@ticket:ZZZ-1", false).contains("no conoce ningún ticket"));
        // Another workspace does not know it, and is told the same as for one that never existed.
        assert!(notes(&conn, "w2", "@ticket:ABC-5", false).contains("no conoce ningún ticket"));
    }

    #[test]
    fn a_pull_request_is_cited_by_repository_and_number_or_by_number_alone() {
        let conn = seeded();
        let note = notes(&conn, "w1", "revisa @pr:web#42, por favor", false);
        assert!(note.contains("pr:p1:42 — «PR #42 · Formulario de citas» · web · review · https://example.test/pr/42"), "{note}");
        // One repository in the workspace: the number is enough.
        assert!(notes(&conn, "w1", "@pr:42", false).contains("pr:p1:42"));
        assert!(notes(&conn, "w1", "@pr:#42", false).contains("pr:p1:42"));
        // A repository of another workspace is not one of this one's.
        assert!(notes(&conn, "w1", "@pr:otro#42", false).contains("no hay ningún repositorio con ese nombre"));
        assert!(notes(&conn, "w1", "@pr:web#abc", false).contains("escríbelo como @pr:<repositorio>#<número>"));
        // Two repositories and a number neither has seen: it has to say which.
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p3', 'w1', 'api', '/tmp/links-api', 'x')", []).unwrap();
        assert!(notes(&conn, "w1", "@pr:7", false).contains("más de un repositorio"));
        assert!(notes(&conn, "w1", "@pr:42", false).contains("pr:p1:42"), "the one the app has seen wins");
    }

    #[test]
    fn a_pipeline_run_is_one_the_workspace_linked() {
        let conn = seeded();
        let run = EntityRef::new(Kind::PipelineRun, "p1:github:991");
        crate::links::store::remember(&conn, "w1", &run, "CI en main", "https://example.test/runs/991").unwrap();
        let note = notes(&conn, "w1", "¿por qué falló @pipeline:web#991?", false);
        assert!(note.contains("pipeline_run:p1:github:991 — «#991 · CI en main» · web · github · https://example.test/runs/991"), "{note}");
        assert!(notes(&conn, "w1", "@pipeline:991", false).contains("pipeline_run:p1:github:991"));
        assert!(notes(&conn, "w1", "@pipeline:5", false).contains("no tiene vinculada ninguna corrida"));
        assert!(notes(&conn, "w2", "@pipeline:991", false).contains("no tiene vinculada ninguna corrida"));
    }

    #[test]
    fn a_request_is_cited_by_name_without_its_address() {
        let conn = seeded();
        conn.execute_batch(
            "INSERT INTO api_collections (id, workspace_id, name, created_at, updated_at) VALUES ('col1', 'w1', 'Pedidos', 'x', 'x');
             INSERT INTO api_requests (id, collection_id, name, method, url, created_at, updated_at)
                VALUES ('rq1', 'col1', 'Crear orden', 'POST', 'https://api.example.com/orders?token=abc123', 'x', 'x');",
        )
        .unwrap();
        let note = notes(&conn, "w1", "explica @request:\"Crear orden\"", true);
        assert!(note.contains("api_request:rq1 — «Crear orden» · POST · Pedidos"), "{note}");
        assert!(!note.contains("api.example.com") && !note.contains("abc123"), "{note}");
        assert!(note.contains("no viajan con la mención"), "{note}");
        assert!(notes(&conn, "w2", "@request:\"Crear orden\"", true).contains("no hay ninguna request guardada"));
    }

    #[test]
    fn a_cloud_engine_is_told_nothing_when_the_workspace_keeps_to_itself() {
        let conn = seeded();
        assert!(notes(&conn, "w1", "@ticket:ABC-5", true).contains("ABC-5 · Agendar una cita"));
        crate::db::queries::set_setting(&conn, &crate::knowledge::cloud_key("w1"), "0").unwrap();
        let note = notes(&conn, "w1", "@ticket:ABC-5 y @pr:web#42", true);
        assert!(!note.contains("Agendar una cita") && !note.contains("Formulario de citas"), "{note}");
        // The local engine still reads it.
        assert!(notes(&conn, "w1", "@ticket:ABC-5", false).contains("ABC-5 · Agendar una cita"));
    }
}
