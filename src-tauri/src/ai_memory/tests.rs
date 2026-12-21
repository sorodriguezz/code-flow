use super::*;

fn db() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("PRAGMA foreign_keys = ON; CREATE TABLE workspaces (id TEXT PRIMARY KEY); CREATE TABLE projects (id TEXT PRIMARY KEY); CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);").unwrap();
    conn.execute_batch("INSERT INTO workspaces VALUES ('w1'), ('w2'); INSERT INTO projects VALUES ('p1'), ('p2');").unwrap();
    // The agent tasks a task's memories belong to (`task_of`), as `db::migrations` has them, reduced.
    conn.execute_batch("CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL DEFAULT '', goal TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL DEFAULT '', provider TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '');").unwrap();
    crate::db::migrations::add_ai_platform_tables(&conn).unwrap();
    conn
}

fn memory_tool(conn: &Connection, name: &str, args: serde_json::Value) -> serde_json::Value {
    serde_json::from_str(&tools::run(conn, Some("w1"), Some("p1"), true, true, name, &args).unwrap()).unwrap()
}

#[test]
fn chat_tools_save_explicit_requests_and_keep_suggestions_as_candidates() {
    use serde_json::json;
    let conn = db();
    let saved = memory_tool(&conn, tools::WRITE, json!({"action": "create", "user_requested": true, "title": "Usar pnpm", "body": "Siempre pnpm", "kind": "convention"}));
    assert_eq!(saved["status"], "approved");
    let proposal = memory_tool(&conn, tools::WRITE, json!({"action": "create", "user_requested": false, "title": "Usar colas", "body": "Evaluar una cola", "kind": "decision"}));
    assert_eq!(proposal["status"], "candidate");
    assert!(tools::run(&conn, Some("w1"), Some("p1"), true, false, tools::WRITE,
        &json!({"action": "delete", "user_requested": true, "id": saved["id"]})).unwrap_err().contains("read-only"));
    assert!(tools::run(&conn, Some("w1"), Some("p1"), true, true, tools::WRITE,
        &json!({"action": "delete", "user_requested": false, "id": saved["id"]})).is_err());
    assert!(get(&conn, saved["id"].as_str().unwrap()).unwrap().is_some());
}

#[test]
fn memory_tools_never_read_or_mutate_other_scopes_or_local_only_text() {
    use serde_json::json;
    let conn = db();
    let mut input = new(Scope::Workspace, Kind::Fact, "Otra organización", "privado", true);
    input.workspace_id = Some("w2".into());
    let other = create(&conn, input).unwrap();
    let mut input = new(Scope::Project, Kind::Fact, "Otro proyecto", "privado", true);
    input.project_id = Some("p2".into());
    let other_project = create(&conn, input).unwrap();
    let mut input = new(Scope::Workspace, Kind::Fact, "Solo local", "privado", true);
    input.local_only = true;
    let private = create(&conn, input).unwrap();
    for m in [&other, &other_project, &private] {
        for (name, args) in [("read_memory", json!({"id": m.id})), (tools::WRITE, json!({"action": "delete", "user_requested": true, "id": m.id}))] {
            assert!(tools::run(&conn, Some("w1"), Some("p1"), true, true, name, &args).is_err());
        }
    }
    assert_eq!(memory_tool(&conn, "memory_list", json!({}))["total"], 0);
    assert!(tools::run(&conn, Some("w1"), None, true, true, tools::WRITE,
        &json!({"action": "create", "user_requested": true, "title": "Solo local", "body": "No sobrescribir"})).is_err());
    assert_eq!(get(&conn, &private.id).unwrap().unwrap().body, "privado");
    assert!(!tools::catalog(&conn, Some("w1"), Some("p1"), true).unwrap().contains("privado"));
    assert!(tools::run(&conn, Some("w1"), None, false, false, "read_memory", &json!({"id": private.id})).is_ok());
}

#[test]
fn long_memory_bodies_are_read_completely_in_unicode_safe_pages() {
    use serde_json::json;
    let conn = db();
    let body = "Arquitectura 🦀 á\n".repeat(2_000);
    let m = create(&conn, new(Scope::Workspace, Kind::Decision, "Agendamiento", &body, true)).unwrap();
    assert!(relevant(&conn, Some("w1"), None, "Agendamiento", true, 3_000).unwrap().is_empty(), "too large for the automatic prompt");
    assert!(tools::catalog(&conn, Some("w1"), None, true).unwrap().contains(&m.id), "still discoverable");
    let mut offset = 0;
    let mut read = String::new();
    loop {
        let page = memory_tool(&conn, "read_memory", json!({"id": m.id, "offset": offset}));
        read.push_str(page["body"].as_str().unwrap());
        match page["nextOffset"].as_u64() { Some(next) => offset = next, None => break }
    }
    assert_eq!(read, m.body);
}

/// What a model writes is recorded as the agent's, even when the user asked for it — then approved,
/// and marked as asked for. Only the pane's and the chat's own «recuerda que…» are the user's.
#[test]
fn a_model_writing_on_request_is_recorded_as_the_agent_not_the_user() {
    use serde_json::json;
    let conn = db();
    let saved = memory_tool(&conn, tools::WRITE, json!({"action": "create", "user_requested": true, "title": "Usar pnpm", "body": "Siempre pnpm"}));
    let id = saved["id"].as_str().unwrap();
    let m = get(&conn, id).unwrap().unwrap();
    assert_eq!((m.source.as_str(), m.on_request, m.status.as_str()), ("agent", true, "approved"));
    assert!(!note_line(&m).contains("origen"), "the user's rule, not discounted as a model's");
    memory_tool(&conn, tools::WRITE, json!({"action": "edit", "user_requested": true, "id": id, "body": "Siempre pnpm, nunca npm"}));
    let history = revisions(&conn, id).unwrap();
    assert!(history.iter().all(|r| r.actor == "agent" && r.on_request), "{history:?}");
    assert!(get(&conn, id).unwrap().unwrap().approved_at.is_some());

    let proposal = memory_tool(&conn, tools::WRITE, json!({"action": "create", "user_requested": false, "title": "Usar colas", "body": "Evaluar"}));
    let proposal = get(&conn, proposal["id"].as_str().unwrap()).unwrap().unwrap();
    assert_eq!((proposal.source.as_str(), proposal.on_request), ("agent", false));

    // The pane's edit is the user's.
    edit(&conn, id, Patch { body: Some("pnpm".into()), ..Default::default() }, By::USER).unwrap();
    assert_eq!(revisions(&conn, id).unwrap()[0].actor, "user");
    // The window cannot claim a model's request.
    let input: NewMemory = serde_json::from_value(json!({"title": "x", "body": "", "onRequest": true})).unwrap();
    assert!(!input.on_request);
}

#[test]
fn live_memory_catalog_changes_after_edits_revocations_and_the_last_deletion() {
    use serde_json::json;
    let conn = db();
    let snapshot = || tools::catalog(&conn, Some("w1"), Some("p1"), true).unwrap();
    let empty = snapshot();
    let m = memory_tool(&conn, tools::WRITE, json!({"action": "create", "user_requested": true, "title": "Arquitectura", "body": "Versión uno"}));
    let first = snapshot();
    assert_ne!(first, empty);
    // Usage accounting must not make an unchanged catalog ride every turn.
    relevant(&conn, Some("w1"), Some("p1"), "Arquitectura", true, 3_000).unwrap();
    assert_eq!(snapshot(), first);
    memory_tool(&conn, tools::WRITE, json!({"action": "edit", "user_requested": true, "id": m["id"], "body": "Versión dos"}));
    assert_ne!(snapshot(), first);
    assert_eq!(memory_tool(&conn, "read_memory", json!({"id": m["id"]}))["body"], "Versión dos");
    memory_tool(&conn, tools::WRITE, json!({"action": "revoke", "user_requested": true, "id": m["id"]}));
    assert_eq!(snapshot(), empty);
    memory_tool(&conn, tools::WRITE, json!({"action": "approve", "user_requested": true, "id": m["id"]}));
    assert_ne!(snapshot(), empty);
    memory_tool(&conn, tools::WRITE, json!({"action": "delete", "user_requested": true, "id": m["id"]}));
    assert_eq!(snapshot(), empty);
    assert!(tools::run(&conn, Some("w1"), Some("p1"), true, false, "read_memory", &json!({"id": m["id"]})).is_err());
    assert_eq!(memory_tool(&conn, "memory_list", json!({}))["total"], 0);
}

#[test]
fn workspace_memory_creation_defaults_to_workspace_and_listing_pages_after_scope_filtering() {
    use serde_json::json;
    let conn = db();
    let m: serde_json::Value = serde_json::from_str(&tools::run(&conn, Some("w1"), None, true, true, tools::WRITE,
        &json!({"action": "create", "user_requested": true, "title": "Agenda", "body": "Decisión compartida"})).unwrap()).unwrap();
    assert_eq!(get(&conn, m["id"].as_str().unwrap()).unwrap().unwrap().scope, "workspace");
    create(&conn, new(Scope::Global, Kind::Preference, "Responde en español", "", true)).unwrap();
    let first = memory_tool(&conn, "memory_list", json!({"limit": 1}));
    assert_eq!(first["total"], 2);
    assert_eq!(first["nextOffset"], 1);
    let second = memory_tool(&conn, "memory_list", json!({"limit": 1, "offset": 1}));
    assert!(second["nextOffset"].is_null());
    assert_ne!(first["memories"][0]["id"], second["memories"][0]["id"]);
}

fn new(scope: Scope, kind: Kind, title: &str, body: &str, approved: bool) -> NewMemory {
    NewMemory {
        scope: Some(scope),
        workspace_id: Some("w1".into()),
        project_id: Some("p1".into()),
        kind: Some(kind),
        title: title.into(),
        body: body.into(),
        approved,
        ..Default::default()
    }
}

/// An agent's proposal, as `cf remember` / `propose_memory` files it: no kind, source `agent`.
fn agent(title: &str, body: &str) -> NewMemory {
    NewMemory { scope: Some(Scope::Project), workspace_id: Some("w1".into()), project_id: Some("p1".into()), title: title.into(), body: body.into(), source: Some("agent".into()), ..Default::default() }
}

/// What the chat's "recuerda que…" sends: the rule as the title, a project preference.
fn said(rule: &str) -> NewMemory {
    NewMemory {
        scope: Some(Scope::Project),
        workspace_id: Some("w1".into()),
        project_id: Some("p1".into()),
        kind: Some(Kind::Preference),
        title: rule.into(),
        approved: true,
        source: Some("user".into()),
        ..Default::default()
    }
}

fn rows(conn: &Connection) -> usize {
    conn.query_row("SELECT COUNT(*) FROM ai_memories", [], |r| r.get::<_, i64>(0)).unwrap() as usize
}

/// Moves a memory (and its history) `days` into the past.
fn age(conn: &Connection, id: &str, days: i64) {
    let shift = days * DAY_MS;
    conn.execute("UPDATE ai_memories SET created_at = created_at - ?1, updated_at = updated_at - ?1 WHERE id = ?2", params![shift, id]).unwrap();
    conn.execute("UPDATE ai_memory_revisions SET at = at - ?1 WHERE memory_id = ?2", params![shift, id]).unwrap();
}

#[test]
fn duplicates_fold_into_one_and_secrets_are_refused() {
    let conn = db();
    let a = create(&conn, new(Scope::Project, Kind::Convention, "Usar pnpm", "Nunca npm.", true)).unwrap();
    let b = create(&conn, new(Scope::Project, Kind::Convention, "usar PNPM.", "otra vez", true)).unwrap();
    assert_eq!(a.id, b.id);
    // Built at run time so the source never holds a token-shaped literal (GitHub push protection).
    let token = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
    // A secret is not hidden and kept: the memory is not written at all.
    let refused = create(&conn, new(Scope::Project, Kind::Fact, "Token", &token, true)).unwrap_err();
    assert!(refused.contains("Not saved"), "{refused}");
    assert_eq!(revisions(&conn, &a.id).unwrap().last().unwrap().action, "created");
}

#[test]
fn evidence_with_a_secret_or_personal_data_is_dropped() {
    let conn = db();
    let token = ["ghp_", "abcdefghijklmnopqrstuvwxyz0123456789"].concat();
    let mut proposal = agent("Servidor de pruebas", "Las pruebas usan el servidor de staging");
    proposal.evidence = vec![format!("log: export GITHUB_TOKEN={token}"), "src/app.ts".into(), "src/app.ts".into(), "  ".into()];
    let memory = propose(&conn, proposal).unwrap().0;
    assert_eq!(memory.evidence, vec!["src/app.ts".to_string()], "the secret's line, blanks and repeats are dropped");
    // A later proposal's evidence goes through the same before it is merged in.
    let mut again = agent("Servidor de pruebas", "");
    again.evidence = vec![format!("otra pista {token}"), "escribir a ana.perez@example.com".into(), "src/staging.ts".into()];
    let memory = propose(&conn, again).unwrap().0;
    assert_eq!(memory.evidence, vec!["src/app.ts".to_string(), "src/staging.ts".to_string()]);
}

#[test]
fn only_approved_memories_of_the_right_scope_reach_a_model() {
    let conn = db();
    create(&conn, new(Scope::Project, Kind::Decision, "Base de datos", "Usamos SQLite, no PostgreSQL.", true)).unwrap();
    create(&conn, new(Scope::Project, Kind::Decision, "Colas", "Sin Kafka.", false)).unwrap();
    create(&conn, NewMemory { scope: Some(Scope::Global), kind: Some(Kind::Preference), title: "Responde en español".into(), approved: true, ..Default::default() }).unwrap();
    let mut other = new(Scope::Project, Kind::Decision, "Otra base", "MySQL", true);
    other.project_id = Some("p2".into());
    create(&conn, other).unwrap();
    let found = relevant(&conn, Some("w1"), Some("p1"), "¿qué base de datos usamos?", false, 2_000).unwrap();
    let titles: Vec<&str> = found.iter().map(|m| m.title.as_str()).collect();
    assert!(titles.contains(&"Base de datos"));
    assert!(titles.contains(&"Responde en español"), "a preference holds for every question");
    assert!(!titles.contains(&"Colas"), "a candidate is not shown");
    assert!(!titles.contains(&"Otra base"), "another project's decision is not shown");
    assert_eq!(get(&conn, &found[0].id).unwrap().unwrap().use_count, 0, "selecting is not using (`mark_used`)");
    // A question with no project sees no project memory at all.
    let workspace_only = relevant(&conn, Some("w1"), None, "base de datos", false, 2_000).unwrap();
    assert!(workspace_only.iter().all(|m| m.scope != "project"), "{workspace_only:?}");
}

/// A chat turn hands a memory over unasked only when it answers the question; a general question
/// gets the standing rules alone.
#[test]
fn the_bar_decides_which_matches_go_with_a_question_and_standing_rules_always_do() {
    let conn = db();
    create(&conn, new(Scope::Project, Kind::Decision, "Base de datos", "Usamos SQLite, no PostgreSQL.", true)).unwrap();
    create(&conn, new(Scope::Project, Kind::Fact, "Despliegue", "La base de staging se reinicia los lunes.", true)).unwrap();
    create(&conn, new(Scope::Project, Kind::Convention, "Usar pnpm", "Nunca npm.", true)).unwrap();
    let titles = |bar: Bar| {
        let found = relevant_with(&conn, Some("w1"), Some("p1"), "¿qué base de datos usamos para los pedidos?", false, 2_000, bar).unwrap();
        let mut titles: Vec<String> = found.into_iter().map(|m| m.title).collect();
        titles.sort();
        titles
    };
    assert_eq!(titles(Bar::Any), vec!["Base de datos", "Despliegue", "Usar pnpm"], "one shared word was enough");
    assert_eq!(titles(Bar::Strong), vec!["Base de datos", "Usar pnpm"], "«base» alone does not answer the question");
    assert_eq!(titles(Bar::Standing), vec!["Usar pnpm"]);
}

#[test]
fn local_only_memories_stay_away_from_cloud_engines() {
    let conn = db();
    let mut secret = new(Scope::Project, Kind::Fact, "Servidor interno", "La base vive en db.interna.example", true);
    secret.local_only = true;
    create(&conn, secret).unwrap();
    assert!(relevant(&conn, Some("w1"), Some("p1"), "servidor base", true, 2_000).unwrap().is_empty());
    assert_eq!(relevant(&conn, Some("w1"), Some("p1"), "servidor base", false, 2_000).unwrap().len(), 1);
}

#[test]
fn approving_a_replacement_revokes_the_old_one_and_expiry_revokes_too() {
    let conn = db();
    let old = create(&conn, new(Scope::Project, Kind::Decision, "Node 18", "Usamos Node 18.", true)).unwrap();
    let mut newer = new(Scope::Project, Kind::Decision, "Node 22", "Migramos a Node 22.", false);
    newer.supersedes = Some(old.id.clone());
    let newer = create(&conn, newer).unwrap();
    set_status(&conn, &newer.id, "approved", By::USER).unwrap();
    assert_eq!(get(&conn, &old.id).unwrap().unwrap().status, "revoked");
    assert_eq!(revisions(&conn, &old.id).unwrap()[0].action, "superseded");
    let mut short = new(Scope::Project, Kind::Fact, "Sprint", "Congelado hasta el viernes", true);
    short.expires_at = Some(1);
    let short = create(&conn, short).unwrap();
    expire(&conn).unwrap();
    assert_eq!(get(&conn, &short.id).unwrap().unwrap().status, "revoked");
}

#[test]
fn a_memory_past_its_expiry_never_reaches_a_model() {
    let conn = db();
    let mut short = new(Scope::Project, Kind::Preference, "Congelado", "No se despliega esta semana", true);
    short.expires_at = Some(now() - 1);
    create(&conn, short).unwrap();
    assert!(relevant(&conn, Some("w1"), Some("p1"), "desplegar", false, 2_000).unwrap().is_empty());
}

#[test]
fn edits_are_kept_as_revisions() {
    let conn = db();
    let m = create(&conn, new(Scope::Workspace, Kind::Convention, "Commits", "En inglés", true)).unwrap();
    edit(&conn, &m.id, Patch { body: Some("En español, imperativo".into()), ..Default::default() }, By::USER).unwrap();
    let history = revisions(&conn, &m.id).unwrap();
    assert_eq!(history[0].action, "edited");
    assert_eq!(history[0].body, "En español, imperativo");
}

#[test]
fn remember_requests_are_read_from_either_language() {
    assert_eq!(remember_request("Recuerda que los commits van en español.").as_deref(), Some("los commits van en español"));
    assert_eq!(remember_request("Listo. Remember that we deploy on Fridays").as_deref(), Some("we deploy on Fridays"));
    assert!(remember_request("no recuerdo qué hace esto").is_none());
    assert!(remember_request("recuerda que x").is_none(), "too short to be a rule");
}

/// The ways people actually say it (user report, 2026-11-09), and the ones that must stay out.
#[test]
fn remember_requests_are_read_the_ways_people_say_them() {
    let rule = |m: &str| remember_request(m);
    assert_eq!(rule("porfa recuerda que los DTO van en camelCase").as_deref(), Some("los DTO van en camelCase"));
    assert_eq!(rule("Listo y recuérda que el TTL es de 600 s").as_deref(), Some("el TTL es de 600 s"));
    assert_eq!(rule("acuérdate que usamos pnpm").as_deref(), Some("usamos pnpm"));
    assert_eq!(rule("Guarda en memoria que la cola es Redis").as_deref(), Some("la cola es Redis"));
    assert_eq!(rule("Los commits van en español, guárdalo en memoria").as_deref(), Some("Los commits van en español"));
    assert_eq!(
        rule("Si la key debe ser distinta. La key es por tenant y te lo apuntas en memoria para no cambiar la referencia").as_deref(),
        Some("La key es por tenant"),
    );
    assert_eq!(rule("We deploy on Fridays, save it to memory").as_deref(), Some("We deploy on Fridays"));
    // Not a request to remember.
    assert!(rule("en algún momento recuerdo que conversamos sobre eso").is_none());
    assert!(rule("ten en cuenta que el endpoint ya existe").is_none());
    assert!(rule("hay que botar el cache en memoria y usar redis").is_none());
}

#[test]
fn remembering_a_new_rule_creates_it_approved() {
    let conn = db();
    let (memory, outcome) = remember(&conn, said("los commits van en español")).unwrap();
    assert_eq!(outcome, Remembered::New);
    assert_eq!(memory.status, "approved");
    assert_eq!(memory.kind, "preference");
    assert_eq!(memory.approved_at, Some(memory.created_at), "created approved: approved the moment it was made");
}

#[test]
fn remembering_an_agents_candidate_approves_it_with_the_users_kind() {
    let conn = db();
    let candidate = propose(&conn, agent("Los commits van en español", "Lo vi en el historial")).unwrap().0;
    assert_eq!((candidate.status.as_str(), candidate.kind.as_str()), ("candidate", "fact"));
    let (memory, outcome) = remember(&conn, said("los commits van en español")).unwrap();
    assert_eq!(outcome, Remembered::Approved);
    assert_eq!(memory.id, candidate.id, "the same rule, not a second row");
    assert_eq!(memory.status, "approved");
    assert_eq!(memory.kind, "preference", "the user's word decides what it is");
    assert_eq!(memory.body, "Lo vi en el historial", "an empty body from the chat never wipes one");
    let history = revisions(&conn, &memory.id).unwrap();
    assert_eq!((history[0].action.as_str(), history[0].actor.as_str()), ("approved", "user"));
    assert!(memory.approved_at.is_some());
    let found = relevant(&conn, Some("w1"), Some("p1"), "algo sin relación", false, 2_000).unwrap();
    assert!(found.iter().any(|m| m.id == memory.id), "now it reaches a model");
}

#[test]
fn remembering_an_approved_rule_with_a_new_body_updates_it_with_a_revision() {
    let conn = db();
    let first = remember(&conn, new(Scope::Project, Kind::Convention, "Commits", "En inglés", true)).unwrap().0;
    let (memory, outcome) = remember(&conn, new(Scope::Project, Kind::Convention, "commits", "En español, imperativo", true)).unwrap();
    assert_eq!(outcome, Remembered::Updated);
    assert_eq!(memory.id, first.id);
    assert_eq!(memory.body, "En español, imperativo");
    let history = revisions(&conn, &memory.id).unwrap();
    assert_eq!((history[0].action.as_str(), history[0].body.as_str()), ("edited", "En español, imperativo"));
}

#[test]
fn remembering_the_same_rule_twice_changes_nothing() {
    let conn = db();
    let first = remember(&conn, said("los tests van junto al código")).unwrap().0;
    let before = revisions(&conn, &first.id).unwrap().len();
    let (memory, outcome) = remember(&conn, said("Los tests van junto al código.")).unwrap();
    assert_eq!(outcome, Remembered::AlreadyKnown);
    assert_eq!(memory.id, first.id);
    assert_eq!(revisions(&conn, &first.id).unwrap().len(), before);
    assert_eq!(rows(&conn), 1);
}

#[test]
fn remembering_never_makes_a_local_only_memory_visible_to_the_cloud() {
    let conn = db();
    let mut private = agent("Servidor interno en db.interna.example", "");
    private.local_only = true;
    propose(&conn, private).unwrap();
    let (memory, outcome) = remember(&conn, said("servidor interno en db.interna.example")).unwrap();
    assert_eq!(outcome, Remembered::Approved);
    assert!(memory.local_only);
}

#[test]
fn creating_an_approved_memory_over_a_candidate_approves_the_candidate() {
    // The old bug: `create(approved)` returned the unapproved candidate and the chat said "learned".
    let conn = db();
    let candidate = propose(&conn, agent("Usar pnpm", "")).unwrap().0;
    let memory = create(&conn, said("usar pnpm")).unwrap();
    assert_eq!(memory.id, candidate.id);
    assert_eq!(memory.status, "approved");
}

#[test]
fn proposals_without_a_kind_are_facts_and_the_users_are_preferences() {
    let conn = db();
    assert_eq!(propose(&conn, agent("El build tarda diez minutos", "")).unwrap().0.kind, "fact");
    let mut flow = agent("La API pública es v2", "");
    flow.source = Some("flow".into());
    assert_eq!(create(&conn, flow).unwrap().kind, "fact");
    let mut explicit = agent("Las migraciones se revisan a mano", "");
    explicit.kind = Some(Kind::Convention);
    assert_eq!(propose(&conn, explicit).unwrap().0.kind, "convention", "an explicit kind is kept");
    let user = NewMemory { title: "Responde breve".into(), approved: true, ..Default::default() };
    assert_eq!(create(&conn, user).unwrap().kind, "preference");
}

#[test]
fn approving_lets_the_user_change_the_kind() {
    let conn = db();
    let candidate = propose(&conn, agent("Los endpoints van en kebab-case", "")).unwrap().0;
    approve(&conn, &candidate.id, Some(Kind::Convention), By::USER).unwrap();
    let memory = get(&conn, &candidate.id).unwrap().unwrap();
    assert_eq!((memory.status.as_str(), memory.kind.as_str()), ("approved", "convention"));
    let other = propose(&conn, agent("El staging se borra los lunes", "")).unwrap().0;
    approve(&conn, &other.id, None, By::USER).unwrap();
    assert_eq!(get(&conn, &other.id).unwrap().unwrap().kind, "fact", "no kind given: as it was");
}

#[test]
fn in_scope_matches_are_not_crowded_out_by_matches_elsewhere() {
    let conn = db();
    // Sixty short, strongly matching decisions in another repository — they outrank this one by
    // bm25, and a cap of fifty over every memory used to leave this one out.
    for i in 0..60 {
        let mut elsewhere = new(Scope::Project, Kind::Decision, &format!("Deploy {i}"), "deploy deploy deploy", true);
        elsewhere.project_id = Some("p2".into());
        create(&conn, elsewhere).unwrap();
    }
    let here = create(
        &conn,
        new(Scope::Project, Kind::Decision, "Publicación", "El deploy de este repositorio pasa por Helm, con aprobación manual del equipo de plataforma antes de producción", true),
    )
    .unwrap();
    let found = relevant(&conn, Some("w1"), Some("p1"), "¿cómo hacemos el deploy?", false, 3_000).unwrap();
    assert_eq!(found.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec![here.id.as_str()]);
}

#[test]
fn ties_go_to_the_memory_used_more() {
    let conn = db();
    let rare = create(&conn, new(Scope::Project, Kind::Preference, "Respuestas cortas", "", true)).unwrap();
    let common = create(&conn, new(Scope::Project, Kind::Preference, "Código en inglés", "", true)).unwrap();
    conn.execute("UPDATE ai_memories SET use_count = 9 WHERE id = ?1", params![common.id]).unwrap();
    let found = relevant(&conn, Some("w1"), Some("p1"), "", false, 2_000).unwrap();
    assert_eq!(found.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec![common.id.as_str(), rare.id.as_str()]);
}

#[test]
fn the_note_names_kind_approval_date_and_origin() {
    let conn = db();
    let proposal = propose(&conn, agent("Las ramas se llaman feature/<ticket>", "")).unwrap().0;
    approve(&conn, &proposal.id, Some(Kind::Convention), By::USER).unwrap();
    create(&conn, new(Scope::Project, Kind::Preference, "Responde en español", "", true)).unwrap();
    let found = relevant(&conn, Some("w1"), Some("p1"), "", false, 2_000).unwrap();
    let (note, sources) = note(&found).unwrap();
    let today = day(now()).unwrap();
    assert!(note.starts_with("\n\n---\n"), "the MCP recall strips exactly this prefix");
    assert!(note.contains("dilo en vez de suponer"), "{note}");
    assert!(note.contains(&format!("- [convención · aprobada {today} · origen: agente] Las ramas se llaman feature/<ticket>")), "{note}");
    assert!(note.contains(&format!("- [preferencia · aprobada {today}] Responde en español")), "the user's own needs no origin: {note}");
    assert_eq!(sources.len(), 2);
}

#[test]
fn memories_wait_for_review_by_kind_and_use_does_not_count_as_confirmation() {
    let conn = db();
    let fact = create(&conn, new(Scope::Project, Kind::Fact, "La API corre en el puerto 4001", "", true)).unwrap();
    let convention = create(&conn, new(Scope::Project, Kind::Convention, "Usar tabs", "", true)).unwrap();
    let preference = create(&conn, new(Scope::Project, Kind::Preference, "Responder en español", "", true)).unwrap();
    for id in [&fact.id, &convention.id, &preference.id] {
        age(&conn, id, 40);
    }
    let pending = propose(&conn, agent("Algo viejo propuesto", "")).unwrap().0;
    age(&conn, &pending.id, 400);
    let stale = |id: &str| get(&conn, id).unwrap().unwrap().stale;
    assert!(stale(&fact.id), "a fact is reviewed after 30 days");
    assert!(!stale(&convention.id), "a convention after 90");
    assert!(!stale(&pending.id), "only approved memories are reviewed");
    age(&conn, &convention.id, 60);
    age(&conn, &preference.id, 400);
    assert!(stale(&convention.id));
    assert!(!stale(&preference.id), "a preference never");
    // Shown to a model every day: still waiting — being used is not being right.
    relevant(&conn, Some("w1"), Some("p1"), "puerto API tabs", false, 2_000).unwrap();
    assert!(stale(&fact.id) && stale(&convention.id));
    let queue = page(&conn, &Filter { project_id: Some("p1".into()), review: true, ..Default::default() }).unwrap();
    assert_eq!((queue.total, queue.review, queue.stale), (2, 2, 2));
    // «Mantener» confirms it; nothing was ever deleted.
    let kept = confirm(&conn, &fact.id).unwrap();
    assert!(!kept.stale && !kept.needs_review && kept.confirmed_at.is_some());
    assert_eq!(revisions(&conn, &fact.id).unwrap()[0].action, "confirmed");
    assert_eq!(rows(&conn), 4);
}

#[test]
fn a_model_flags_a_contradicted_memory_for_review_without_changing_it() {
    let conn = db();
    let memory = create(&conn, new(Scope::Project, Kind::Convention, "Los tests usan Jest", "Config en jest.config.js", true)).unwrap();
    assert!(flag(&conn, Some("w1"), Some("p1"), "Algo que no existe", "x", &[], "agent").is_err());
    assert!(flag(&conn, Some("w1"), Some("p1"), "Los tests usan Jest", "  ", &[], "agent").is_err(), "a reason is required");
    let flagged = flag(&conn, Some("w1"), Some("p1"), "- los tests usan jest", "package.json ya usa vitest", &["package.json:12".into()], "agent").unwrap();
    assert_eq!(flagged.id, memory.id);
    let review = flagged.review.clone().unwrap();
    assert_eq!((review.reason, review.detail.as_str(), review.evidence.clone()), (review::Reason::Contradicted, "package.json ya usa vitest", vec!["package.json:12".to_string()]));
    assert!(flagged.needs_review && flagged.status == "approved" && flagged.body == memory.body, "the user decides, not the model");
    // The next model sees why it is in doubt.
    let shown = relevant(&conn, Some("w1"), Some("p1"), "tests jest", false, 2_000).unwrap();
    assert!(note(&shown).unwrap().0.contains("en revisión: un modelo la vio contradicha"));
    // The user corrects it: the doubt is settled with the edit.
    let edited = edit(&conn, &memory.id, Patch { title: Some("Los tests usan Vitest".into()), ..Default::default() }, By::USER).unwrap();
    assert!(edited.review.is_none() && !edited.needs_review);
}

#[test]
fn a_new_memory_that_seems_to_say_otherwise_asks_whether_it_replaces_the_old_one() {
    let conn = db();
    let old = create(&conn, new(Scope::Project, Kind::Convention, "Los tests usan Jest con cobertura", "", true)).unwrap();
    let unrelated = create(&conn, new(Scope::Project, Kind::Convention, "Las ramas se llaman feature/ticket", "", true)).unwrap();
    assert!(unrelated.conflicts_with.is_none());
    let newer = propose(&conn, agent("Los tests usan Vitest con cobertura", "")).unwrap().0;
    assert_eq!(newer.conflicts_with.as_deref(), Some(old.id.as_str()));
    assert_eq!(newer.conflicts_with_title.as_deref(), Some("Los tests usan Jest con cobertura"));
    // Approved by the user, it waits in the queue until the clash is settled.
    approve(&conn, &newer.id, None, By::USER).unwrap();
    assert!(get(&conn, &newer.id).unwrap().unwrap().needs_review);
    let settled = settle_clash(&conn, &newer.id, true).unwrap();
    assert!(settled.conflicts_with.is_none() && !settled.needs_review);
    assert_eq!(settled.supersedes.as_deref(), Some(old.id.as_str()));
    assert_eq!(get(&conn, &old.id).unwrap().unwrap().status, "revoked", "replaced at once, being approved");
    // «Son distintas»: the clash is forgotten, both stay.
    let a = create(&conn, new(Scope::Project, Kind::Decision, "El deploy corre en Vercel con preview", "", true)).unwrap();
    let b = create(&conn, new(Scope::Project, Kind::Decision, "El deploy corre en Vercel con produccion manual", "", true)).unwrap();
    assert_eq!(b.conflicts_with.as_deref(), Some(a.id.as_str()));
    let apart = settle_clash(&conn, &b.id, false).unwrap();
    assert!(apart.conflicts_with.is_none() && apart.supersedes.is_none());
    assert_eq!(get(&conn, &a.id).unwrap().unwrap().status, "approved");
}

#[test]
fn near_duplicate_proposals_fold_into_the_existing_one_as_evidence() {
    let conn = db();
    let mut first = agent("Usar pnpm en CI", "Los workflows instalan con pnpm");
    first.evidence = vec!["run:1".into()];
    let first = propose(&conn, first).unwrap().0;
    // A title that contains the other's as a phrase.
    let mut longer = agent("Usar pnpm en CI siempre", "");
    longer.evidence = vec!["run:2".into()];
    let (memory, outcome) = propose(&conn, longer).unwrap();
    assert_eq!((memory.id.as_str(), outcome), (first.id.as_str(), Remembered::AlreadyKnown));
    assert_eq!(memory.evidence, vec!["run:1".to_string(), "run:2".to_string()]);
    let history = revisions(&conn, &first.id).unwrap();
    assert_eq!((history[0].action.as_str(), history[0].title.as_str(), history[0].actor.as_str()), ("proposed", "Usar pnpm en CI siempre", "agent"));
    // The same body under another title.
    let same_body = propose(&conn, agent("Instalación", "los workflows instalan con PNPM.")).unwrap().0;
    assert_eq!(same_body.id, first.id);
    // Proposed again word for word: no new revision.
    let before = revisions(&conn, &first.id).unwrap().len();
    propose(&conn, agent("Usar pnpm en CI", "Los workflows instalan con pnpm")).unwrap();
    assert_eq!(revisions(&conn, &first.id).unwrap().len(), before);
    assert_eq!(rows(&conn), 1);
}

#[test]
fn similar_titles_about_different_things_stay_apart() {
    let conn = db();
    let a = propose(&conn, agent("Cuidado al cambiar src/pay.ts", "")).unwrap().0;
    let b = propose(&conn, agent("Cuidado al cambiar src/pay.tsx", "")).unwrap().0;
    let c = propose(&conn, agent("Tests", "")).unwrap().0;
    let d = propose(&conn, agent("Tests de integración lentos", "")).unwrap().0;
    assert_ne!(a.id, b.id, "a different file is a different word");
    assert_ne!(c.id, d.id, "a one-word title is too short to be a phrase of another");
    // Another repository's memory is not a duplicate either.
    let mut elsewhere = agent("Cuidado al cambiar src/pay.ts", "");
    elsewhere.project_id = Some("p2".into());
    assert_ne!(propose(&conn, elsewhere).unwrap().0.id, a.id);
}

#[test]
fn the_pane_pages_a_workspace_with_its_global_memories() {
    let conn = db();
    create(&conn, NewMemory { scope: Some(Scope::Global), title: "Global uno".into(), approved: true, ..Default::default() }).unwrap();
    for title in ["Espacio uno", "Espacio dos"] {
        create(&conn, new(Scope::Workspace, Kind::Convention, title, "", true)).unwrap();
    }
    for title in ["Repo uno", "Repo dos"] {
        create(&conn, new(Scope::Project, Kind::Decision, title, "", true)).unwrap();
    }
    propose(&conn, agent("Repo propuesta", "")).unwrap();
    let mut other = new(Scope::Workspace, Kind::Convention, "Otro espacio", "", true);
    other.workspace_id = Some("w2".into());
    create(&conn, other).unwrap();

    let all = Filter { workspace_id: Some("w1".into()), include_global: true, limit: Some(4), ..Default::default() };
    let first = page(&conn, &all).unwrap();
    assert_eq!((first.rows.len(), first.total, first.candidates, first.stale, first.review), (4, 6, 1, 0, 0));
    assert_eq!(first.rows[0].status, "candidate", "proposals first");
    let second = page(&conn, &Filter { offset: Some(4), ..all.clone() }).unwrap();
    assert_eq!(second.rows.len(), 2);
    assert!(second.rows.iter().all(|m| !first.rows.iter().any(|f| f.id == m.id)), "pages do not overlap");
    assert!(first.rows.iter().chain(&second.rows).all(|m| m.title != "Otro espacio"), "another workspace's stays out");

    let repo = page(&conn, &Filter { project_id: Some("p1".into()), status: Some("approved".into()), ..Default::default() }).unwrap();
    assert_eq!((repo.total, repo.candidates), (2, 1), "the chip counts the place's proposals whatever the status filter");
    let global = page(&conn, &Filter { scope: Some("global".into()), ..Default::default() }).unwrap();
    assert_eq!(global.total, 1);
}

#[test]
fn replacing_an_approved_memory_from_the_pane_revokes_the_old_one_at_once() {
    let conn = db();
    let old = create(&conn, new(Scope::Project, Kind::Decision, "Node 18", "", true)).unwrap();
    let newer = create(&conn, new(Scope::Project, Kind::Decision, "Node 22", "", true)).unwrap();
    assert!(edit(&conn, &newer.id, Patch { supersedes: Some(newer.id.clone()), ..Default::default() }, By::USER).is_err(), "not itself");
    assert!(edit(&conn, &newer.id, Patch { supersedes: Some("nope".into()), ..Default::default() }, By::USER).is_err(), "not a memory that does not exist");
    let edited = edit(&conn, &newer.id, Patch { supersedes: Some(old.id.clone()), expires_at: Some(now() + DAY_MS), local_only: Some(true), kind: Some(Kind::Fact), ..Default::default() }, By::USER).unwrap();
    assert_eq!(edited.supersedes.as_deref(), Some(old.id.as_str()));
    assert_eq!(edited.supersedes_title.as_deref(), Some("Node 18"), "the pane names what it replaces");
    assert!(edited.local_only && edited.expires_at.is_some() && edited.kind == "fact");
    assert_eq!(get(&conn, &old.id).unwrap().unwrap().status, "revoked");
    let cleared = edit(&conn, &newer.id, Patch { clear_supersedes: true, clear_expiry: true, ..Default::default() }, By::USER).unwrap();
    assert!(cleared.supersedes.is_none() && cleared.expires_at.is_none());
}

#[test]
fn repeated_reverts_propose_a_candidate() {
    let conn = db();
    for i in 0..3 {
        crate::experiences::record(
            &conn,
            crate::experiences::NewExperience {
                workspace_id: Some("w1".into()),
                project_id: Some("p1".into()),
                source: Some(crate::experiences::Source::CheckpointRestore),
                signal: Some(crate::experiences::Signal::Reverted),
                run_ref: Some(format!("checkpoint:{i}")),
                detail: serde_json::json!({ "paths": ["src/pay.ts"] }),
                ..Default::default()
            },
        )
        .unwrap();
    }
    let proposed = propose_from_experiences(&conn, "w1").unwrap();
    assert_eq!(proposed.len(), 1);
    assert_eq!(proposed[0].status, "candidate");
    assert_eq!(proposed[0].kind, "fact", "a warning about one file is not an always-on rule");
    assert!(proposed[0].body.contains("src/pay.ts"));
    assert_eq!(proposed[0].evidence.len(), 3);
    assert!(proposed[0].evidence.iter().all(|e| e.starts_with("experience:")));
    // Asked again: nothing new, still one row.
    assert!(propose_from_experiences(&conn, "w1").unwrap().is_empty());
    assert_eq!(rows(&conn), 1);
}

#[test]
fn a_memory_with_a_secret_or_personal_data_is_never_written() {
    let conn = db();
    for (title, body) in [
        ("Acceso a prod", "La contraseña de prod es Hunter22!"),
        ("Acceso", "password for staging: s3cr3t-pass"),
        ("Paciente", "El paciente con RUT 12.345.678-5 tiene diabetes"),
        ("Contacto", "Escribir a ana.perez@example.com para los informes"),
        ("Pago", "Tarjeta de pruebas 4111 1111 1111 1111"),
        ("Soporte", "Llamar al +56 9 8765 4321"),
    ] {
        let refused = create(&conn, new(Scope::Project, Kind::Fact, title, body, true)).unwrap_err();
        assert!(refused.contains("Not saved"), "{body}: {refused}");
    }
    assert!(list(&conn, &Filter::default()).unwrap().is_empty());
    // A rule about passwords is not a password, and an order number is not a card.
    for (title, body) in [
        ("Login", "La contraseña es obligatoria y se guarda en el keyring"),
        ("Pedidos", "El pedido 1234567890123 se reprocesa con el script de colas"),
    ] {
        assert!(create(&conn, new(Scope::Project, Kind::Fact, title, body, true)).is_ok(), "{body}");
    }
    // An edit cannot put one in either.
    let kept = create(&conn, new(Scope::Project, Kind::Fact, "Deploy", "Se despliega con make deploy", true)).unwrap();
    let patch = Patch { body: Some("token = abcdef123456789".into()), ..Default::default() };
    assert!(edit(&conn, &kept.id, patch, By::USER).unwrap_err().contains("Not saved"));
    assert_eq!(get(&conn, &kept.id).unwrap().unwrap().body, "Se despliega con make deploy");
}

/// One memory for workspaces 1 and 2 and not for 3: each of them sees it, in the turn and in the
/// pane; the third does not; deleting its own workspace moves it to the other instead of losing it.
#[test]
fn a_workspace_memory_holds_in_the_workspaces_chosen_and_no_other() {
    let conn = db();
    conn.execute_batch("ALTER TABLE workspaces ADD COLUMN name TEXT; INSERT INTO workspaces (id, name) VALUES ('w3', 'Tres'); UPDATE workspaces SET name = 'Uno' WHERE id = 'w1'; UPDATE workspaces SET name = 'Dos' WHERE id = 'w2';").unwrap();
    let (memory, _) = remember(&conn, NewMemory { scope: Some(Scope::Workspace), workspace_id: Some("w1".into()), kind: Some(Kind::Preference), title: "Capa de abstracción sobre librerías".into(), ..Default::default() }).unwrap();
    let moved = set_workspaces(&conn, &memory.id, &["w1".into(), "w2".into(), "w1".into()], By::USER).unwrap();
    assert_eq!((moved.scope.as_str(), moved.workspace_id.as_deref(), moved.also_in.clone()), ("workspace", Some("w1"), vec!["w2".to_string()]));

    let sees = |ws: &str| relevant(&conn, Some(ws), None, "librerías", true, 4_000).unwrap().iter().any(|m| m.id == memory.id);
    assert!(sees("w1") && sees("w2") && !sees("w3"));
    let listed = |ws: &str| list(&conn, &Filter { workspace_id: Some(ws.into()), include_global: true, ..Default::default() }).unwrap().iter().any(|m| m.id == memory.id);
    assert!(listed("w2") && !listed("w3"));
    let tool_sees = |ws: &str| tools::run(&conn, Some(ws), None, true, false, "memory_list", &serde_json::json!({})).unwrap().contains(&memory.id);
    assert!(tool_sees("w2") && !tool_sees("w3"));

    // The model moves it only when the user asked, and by the workspaces' names.
    let refused = tools::run(&conn, Some("w1"), None, true, true, tools::WRITE, &serde_json::json!({"action": "set_workspaces", "user_requested": false, "id": memory.id, "workspaces": ["Tres"]}));
    assert!(refused.is_err());
    tools::run(&conn, Some("w1"), None, true, true, tools::WRITE, &serde_json::json!({"action": "set_workspaces", "user_requested": true, "id": memory.id, "workspaces": ["Uno", "Tres"]})).unwrap();
    assert!(sees("w3") && !sees("w2"));

    // Its own workspace goes: it stays, in the other.
    rehome_before_workspace_delete(&conn, "w1").unwrap();
    conn.execute("DELETE FROM workspaces WHERE id = 'w1'", []).unwrap();
    let kept = get(&conn, &memory.id).unwrap().expect("not lost with its first workspace");
    assert_eq!((kept.workspace_id.as_deref(), kept.also_in.len()), (Some("w3"), 0));

    // Empty: global again; a repository's memory cannot be moved.
    assert_eq!(set_global(&conn, &memory.id, By::USER).unwrap().scope, "global");
    let (project, _) = remember(&conn, NewMemory { scope: Some(Scope::Project), workspace_id: Some("w2".into()), project_id: Some("p1".into()), title: "Del repo".into(), ..Default::default() }).unwrap();
    assert!(set_workspaces(&conn, &project.id, &["w2".into()], By::USER).is_err());
    assert!(set_workspaces(&conn, &memory.id, &["nope".into()], By::USER).is_err());
}

/// A memory of the group «Trabajo» holds in every workspace of that group — one put in it later
/// included — and in none of «Personal»; the model moves memories and workspaces between groups
/// only when the user asked, and a repository's memory stays its repository's.
#[test]
fn a_group_memory_holds_in_every_workspace_of_its_group_and_no_other() {
    let conn = db();
    conn.execute_batch("ALTER TABLE workspaces ADD COLUMN name TEXT; ALTER TABLE workspaces ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0; INSERT INTO workspaces (id, name) VALUES ('w3', 'Casa'); UPDATE workspaces SET name = 'Uno' WHERE id = 'w1'; UPDATE workspaces SET name = 'Dos' WHERE id = 'w2';").unwrap();
    set_workspace_group(&conn, "w1", " Trabajo ").unwrap();
    set_workspace_group(&conn, "w3", "Personal").unwrap();
    let (memory, _) = remember(&conn, NewMemory { scope: Some(Scope::Workspace), workspace_id: Some("w1".into()), kind: Some(Kind::Preference), title: "Commits en inglés".into(), ..Default::default() }).unwrap();

    let moved = set_group(&conn, &memory.id, "Trabajo", By::USER).unwrap();

    assert_eq!((moved.scope.as_str(), moved.group_name.as_deref(), moved.workspace_id.as_deref()), (GROUP_SCOPE, Some("Trabajo"), None));
    let sees = |ws: &str| relevant(&conn, Some(ws), None, "commits", true, 4_000).unwrap().iter().any(|m| m.id == memory.id);
    assert!(sees("w1") && !sees("w2") && !sees("w3"));
    set_workspace_group(&conn, "w2", "Trabajo").unwrap();
    assert!(sees("w2"), "a workspace put in the group later gets its memories");
    let listed = |ws: &str| list(&conn, &Filter { workspace_id: Some(ws.into()), include_global: true, ..Default::default() }).unwrap().iter().any(|m| m.id == memory.id);
    assert!(listed("w2") && !listed("w3"));
    let tool_reads = |ws: &str| tools::run(&conn, Some(ws), None, true, false, "read_memory", &serde_json::json!({"id": memory.id})).is_ok();
    assert!(tool_reads("w1") && !tool_reads("w3"));

    let refused = tools::run(&conn, Some("w3"), None, true, true, tools::WRITE, &serde_json::json!({"action": "set_workspace_group", "user_requested": false, "group": "Trabajo"}));
    assert!(refused.is_err());
    tools::run(&conn, Some("w3"), None, true, true, tools::WRITE, &serde_json::json!({"action": "set_workspace_group", "user_requested": true, "workspace": "Dos", "group": ""})).unwrap();
    assert!(!sees("w2"), "taken out of the group, it stops seeing its memories");
    assert_eq!(workspace_groups(&conn).unwrap().iter().find(|row| row.workspace_id == "w1").and_then(|row| row.group.clone()).as_deref(), Some("Trabajo"));

    assert_eq!(set_global(&conn, &memory.id, By::USER).unwrap().group_name, None);
    let (project, _) = remember(&conn, NewMemory { scope: Some(Scope::Project), workspace_id: Some("w1".into()), project_id: Some("p1".into()), title: "Del repo".into(), ..Default::default() }).unwrap();
    assert!(set_group(&conn, &project.id, "Trabajo", By::USER).is_err());
    assert!(set_group(&conn, &memory.id, "   ", By::USER).is_err(), "a group needs a name");
    assert!(set_workspace_group(&conn, "nope", "Trabajo").is_err());
}

/// A task's memory belongs to its task (`task_ref`), not to every task of the project: with no task
/// known — every question and tool call today — none goes; with its own task it does; another task's
/// never; and two tasks' memories are not folded into one as duplicates.
#[test]
fn a_tasks_memory_reaches_only_its_own_task() {
    use serde_json::json;
    let conn = db();
    conn.execute_batch("INSERT INTO agent_tasks (id, project_id) VALUES ('t-1', 'p1'), ('t-2', 'p1');").unwrap();
    let task = |task_ref: &str, title: &str, body: &str| NewMemory { task_ref: Some(task_ref.into()), ..new(Scope::Task, Kind::Decision, title, body, true) };
    let mine = create(&conn, task("t-1", "Migración de agenda", "Validar horarios con el motor de reglas.")).unwrap();
    let other = create(&conn, task("t-2", "Migración de agenda", "Validar horarios con el motor de reglas.")).unwrap();
    assert_ne!(mine.id, other.id, "two tasks' memories are not one memory");
    assert_eq!(get(&conn, &mine.id).unwrap().unwrap().task_ref.as_deref(), Some("t-1"));
    create(&conn, new(Scope::Project, Kind::Decision, "Agenda del proyecto", "Horarios en UTC.", true)).unwrap();

    // No task known: the project's memory goes, no task's does — in the turn's note, the catalog,
    // the list and a read by id.
    let found = relevant(&conn, Some("w1"), Some("p1"), "migración de agenda horarios", false, 4_000).unwrap();
    let titles: Vec<&str> = found.iter().map(|m| m.title.as_str()).collect();
    assert_eq!(titles, vec!["Agenda del proyecto"], "{titles:?}");
    let catalog = tools::catalog(&conn, Some("w1"), Some("p1"), false).unwrap();
    assert!(!catalog.contains("Migración de agenda"), "{catalog}");
    assert_eq!(memory_tool(&conn, "memory_list", json!({}))["total"], 1);
    for id in [&mine.id, &other.id] {
        assert!(tools::run(&conn, Some("w1"), Some("p1"), false, false, "read_memory", &json!({"id": id})).is_err());
    }

    // Within its task it goes; the other task's does not.
    let in_task = relevant_in_task(&conn, Some("w1"), Some("p1"), Some("t-1"), "migración de agenda horarios", false, 4_000, Bar::Any).unwrap();
    let ids: Vec<&str> = in_task.iter().map(|m| m.id.as_str()).collect();
    assert!(ids.contains(&mine.id.as_str()), "{ids:?}");
    assert!(!ids.contains(&other.id.as_str()), "{ids:?}");
    // The same task in another project is not this one.
    assert!(relevant_in_task(&conn, Some("w1"), Some("p2"), Some("t-1"), "migración de agenda", false, 4_000, Bar::Any).unwrap().is_empty());
}

/// What counts as a use of a memory (`mark_used`): a delivery the run took — once, whatever retries
/// follow — or an explicit read. A block the compiler dropped for room, one the session already
/// held, a duplicate of a more important piece and a turn cancelled before it was handed over count
/// nothing, and so cannot move the ranking's tie-break.
#[tokio::test]
async fn a_memory_counts_as_used_only_when_it_reaches_a_model_and_once() {
    use crate::ai_sent::{count_memory_uses, take_ledger, with_ledger, Ledger};
    use crate::context::compiler::{Budget, Compiler, Manifest, Origin, Piece, Scope as Place, Tier};
    use crate::context::said::Blocks;
    let conn = db();
    let first = create(&conn, new(Scope::Project, Kind::Preference, "Respuestas cortas", "", true)).unwrap();
    let second = create(&conn, new(Scope::Project, Kind::Preference, "Código en inglés", "", true)).unwrap();
    let uses = |id: &str| get(&conn, id).unwrap().unwrap().use_count;
    // Equal on everything but use: the tie-break decides, creation order while nothing was used.
    let order = || relevant(&conn, Some("w1"), Some("p1"), "", false, 2_000).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
    let before = order();
    assert_eq!(before, vec![first.id.clone(), second.id.clone()]);

    let only_second = vec![get(&conn, &second.id).unwrap().unwrap()];
    let (text, _) = note(&only_second).unwrap();
    let compile = |budget: usize, twin: bool, said: &mut Blocks| -> Manifest {
        let mut compiler = Compiler::new(false, Budget { chars: budget });
        if twin {
            compiler.add(Piece::new("pinned_1", Origin::UserInstruction, Tier::Essential, text.clone()));
        }
        compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, text.clone()).said(Place::Project).refs(ids(&only_second)));
        compiler.finish(&mut String::from("Q"), said).0
    };
    let conversation = format!("memory-use-{}", uuid::Uuid::new_v4());
    let dropped = compile(10, false, &mut Blocks::new(&conversation, None));
    let duplicate = compile(100_000, true, &mut Blocks::new(&conversation, None));
    let mut opening = Blocks::new(&conversation, None);
    let delivered = compile(100_000, false, &mut opening);
    opening.settle(Some("s1"));
    let held = compile(100_000, false, &mut Blocks::new(&conversation, Some("s1")));

    // What the run would do when it takes the turn's ledger (`ai_sent::record`).
    let dispatch = || take_ledger().map(|ledger| count_memory_uses(&conn, &ledger));
    for (why, manifest) in [("dropped for room", &dropped), ("a duplicate", &duplicate), ("held by the session", &held)] {
        let ledger = Ledger { memories: Ledger::memories_of(Some(manifest), Vec::new()), ..Default::default() };
        assert!(ledger.memories.is_empty(), "{why}: {:?}", manifest.entries);
        assert_eq!(with_ledger(ledger, async { dispatch() }).await, Some(0), "{why}");
    }
    // Cancelled before the run took it: the ledger is dropped unread.
    let cancelled = Ledger { memories: Ledger::memories_of(Some(&delivered), Vec::new()), ..Default::default() };
    with_ledger(cancelled, async {}).await;
    assert_eq!((uses(&first.id), uses(&second.id)), (0, 0));
    assert_eq!(order(), before, "nothing that reached nobody moves the tie-break");

    // Delivered, and the run retried inside the same turn: one use.
    let ledger = Ledger { memories: Ledger::memories_of(Some(&delivered), Vec::new()), ..Default::default() };
    assert_eq!(ledger.memories, vec![second.id.clone()]);
    let (taken, retried) = with_ledger(ledger, async { (dispatch(), dispatch()) }).await;
    assert_eq!((taken, retried), (Some(1), None), "the retry finds no ledger");
    assert_eq!((uses(&first.id), uses(&second.id)), (0, 1));
    assert_eq!(order(), vec![second.id.clone(), first.id.clone()], "a real delivery is what the tie-break rewards");

    // An explicit read (`recall`): one use per memory read, a repeated id included once.
    let read = relevant(&conn, Some("w1"), Some("p1"), "", false, 2_000).unwrap();
    let mut asked = ids(&read);
    asked.push(first.id.clone());
    assert_eq!(mark_used(&conn, &asked).unwrap(), 2);
    assert_eq!((uses(&first.id), uses(&second.id)), (1, 2));
}

/// Two agent tasks of one project. Task A keeps its continuity whoever takes it — another agent,
/// model or session — and B sees nothing of A's: in the turn's memories, the catalog, the tools and
/// the handoff brief. No task, a reference that is not an agent task's (a chat, a `memoryKey`), one
/// of another project, a revoked memory and a deleted task open nothing; a cloud engine gets none
/// of the task's local-only memories.
#[test]
fn two_tasks_keep_their_continuity_apart_across_agents_models_and_sessions() {
    use serde_json::json;
    let conn = db();
    conn.execute_batch(
        "INSERT INTO agent_tasks (id, project_id, conversation_id, goal, agent_id, provider, model) VALUES
            ('task-a', 'p1', 'agent-a', 'Agendamiento: no permitir citas en feriados.', 'backend', 'claude', 'opus'),
            ('task-b', 'p1', 'agent-b', 'Reporte mensual de atenciones.', 'reports', 'codex', 'gpt');",
    )
    .unwrap();
    let in_task = |task: &str, title: &str, body: &str, local_only: bool| NewMemory { task_ref: Some(task.into()), local_only, ..new(Scope::Task, Kind::Decision, title, body, true) };
    let a_rule = create(&conn, in_task("task-a", "Feriados del motor de reglas", "Los feriados se leen de la regla HOLIDAYS, nunca de una lista en el código.", false)).unwrap();
    let a_private = create(&conn, in_task("task-a", "Cuenta de staging", "Probar con la cuenta de pruebas local.", true)).unwrap();
    let b_rule = create(&conn, in_task("task-b", "Formato del reporte", "El reporte se exporta en CSV.", false)).unwrap();

    // The identity: an agent task's conversation, of this project — nothing else.
    assert_eq!(task_of(&conn, Some("agent-a"), "p1").as_deref(), Some("task-a"));
    assert_eq!(task_of(&conn, Some("agent-b"), "p1").as_deref(), Some("task-b"));
    for (conversation, project) in [(None, "p1"), (Some("chat-123"), "p1"), (Some("ai-session:node-1:agenda"), "p1"), (Some("agent-nope"), "p1"), (Some("agent-a"), "p2")] {
        assert_eq!(task_of(&conn, conversation, project), None, "{conversation:?} in {project}");
    }

    let question = "feriados cuenta reporte";
    let titles = |task: Option<&str>, cloud: bool| -> Vec<String> {
        let mut t: Vec<String> = relevant_in_task(&conn, Some("w1"), Some("p1"), task, question, cloud, 4_000, Bar::Any).unwrap().into_iter().map(|m| m.title).collect();
        t.sort();
        t
    };
    let a_then = titles(Some("task-a"), false);
    assert_eq!(a_then, vec!["Cuenta de staging", "Feriados del motor de reglas"]);
    assert_eq!(titles(Some("task-b"), false), vec!["Formato del reporte"]);
    assert!(titles(None, false).is_empty(), "without a task, no task's memory");

    // Another agent, model and session take task A: its identity is the task, so nothing changes.
    conn.execute("UPDATE agent_tasks SET agent_id = 'frontend', provider = 'opencode', model = 'qwen' WHERE id = 'task-a'", []).unwrap();
    assert_eq!(task_of(&conn, Some("agent-a"), "p1").as_deref(), Some("task-a"));
    assert_eq!(titles(Some("task-a"), false), a_then, "A keeps its continuity");

    // The catalog and the tools of a run within A: A's, never B's.
    let catalog = tools::catalog_in_task(&conn, Some("w1"), Some("p1"), Some("task-a"), false).unwrap();
    assert!(catalog.contains(&a_rule.id) && !catalog.contains(&b_rule.id), "{catalog}");
    let tool = |task: Option<&str>, name: &str, args: serde_json::Value| tools::run_in_task(&conn, Some("w1"), Some("p1"), task, false, true, name, &args);
    assert!(tool(Some("task-a"), "read_memory", json!({"id": a_rule.id})).is_ok());
    assert!(tool(Some("task-a"), "read_memory", json!({"id": b_rule.id})).is_err(), "B's memory is not in A's scope");
    assert!(tool(None, "read_memory", json!({"id": a_rule.id})).is_err());
    let listed: serde_json::Value = serde_json::from_str(&tool(Some("task-b"), "memory_list", json!({})).unwrap()).unwrap();
    assert_eq!(listed["total"], 1);
    // A run within a task may write for it; one in no task may not claim one.
    let saved: serde_json::Value = serde_json::from_str(&tool(Some("task-a"), tools::WRITE, json!({"action": "create", "user_requested": true, "scope": "task", "title": "Zona horaria", "body": "Las citas se guardan en UTC."})).unwrap()).unwrap();
    assert_eq!(get(&conn, saved["id"].as_str().unwrap()).unwrap().unwrap().task_ref.as_deref(), Some("task-a"));
    assert!(tool(None, tools::WRITE, json!({"action": "create", "user_requested": true, "scope": "task", "title": "x", "body": "y"})).is_err());
    // A run whose folder is another project's, though it carries task A: A is not of that project, so
    // nothing is written for it there — the task id alone grants nothing.
    conn.execute("INSERT INTO projects (id, workspace_id, name, local_path) VALUES ('p2', 'w1', 'other', '/tmp/other')", []).ok();
    assert!(tools::run_in_task(&conn, Some("w1"), Some("p2"), Some("task-a"), false, true, tools::WRITE, &json!({"action": "create", "user_requested": true, "scope": "task", "title": "x", "body": "y"})).is_err());
    assert!(tools::run_in_task(&conn, Some("w1"), Some("p2"), Some("task-a"), false, true, "read_memory", &json!({"id": a_rule.id})).is_err());

    // The handoff brief: what the user wrote and approved, local-only memories out for the cloud.
    let cloud = task_brief(&conn, "task-a", Some("w1"), "p1", true, 2_000).unwrap();
    assert!(cloud.contains("no permitir citas en feriados") && cloud.contains("Feriados del motor de reglas") && cloud.contains("Zona horaria"), "{cloud}");
    assert!(!cloud.contains("Cuenta de staging"), "local-only stays local: {cloud}");
    assert!(!cloud.contains("Formato del reporte") && !cloud.contains("Reporte mensual"), "nothing of B: {cloud}");
    assert!(task_brief(&conn, "task-a", Some("w1"), "p1", false, 2_000).unwrap().contains("Cuenta de staging"), "a local engine gets it");
    assert!(task_brief(&conn, "task-a", Some("w1"), "p2", true, 2_000).is_none(), "another project's");

    // Revoked: gone from the turn and the brief at once.
    let _ = a_private;
    conn.execute("UPDATE ai_memories SET status = 'revoked' WHERE id = ?1", params![a_rule.id]).unwrap();
    assert!(!titles(Some("task-a"), false).contains(&"Feriados del motor de reglas".to_string()));
    assert!(!task_brief(&conn, "task-a", Some("w1"), "p1", false, 2_000).unwrap().contains("Feriados del motor de reglas"));
    // Deleted (or moved to another project): the reference opens nothing, though the run began with it.
    conn.execute("DELETE FROM agent_tasks WHERE id = 'task-a'", []).unwrap();
    assert!(titles(Some("task-a"), false).is_empty());
    assert!(task_brief(&conn, "task-a", Some("w1"), "p1", false, 2_000).is_none());
    assert!(tool(Some("task-a"), "read_memory", json!({"id": saved["id"]})).is_err());
    assert_eq!(titles(Some("task-b"), false), vec!["Formato del reporte"], "B is untouched");
}

/// The memory tools of a run started within a task learn it from the run, as they learn the run:
/// `within_task` → `current_task`, which `codemap::mcp::Access` reads when its token is granted.
#[tokio::test]
async fn a_run_started_within_a_task_carries_it_and_others_carry_none() {
    assert_eq!(current_task(), None);
    assert_eq!(within_task(Some("task-a".into()), async { current_task() }).await.as_deref(), Some("task-a"));
    assert_eq!(within_task(None, async { current_task() }).await, None);
}
