//! A whole team run on the **real** engines of this computer: the lead plans, a developer writes,
//! a reviewer reads, the lead closes — each turn the CLI the member names, with the same
//! read-only decision the app makes (`team::read_only_conversation`). Nothing here runs by itself:
//! every test is `#[ignore]` and spends the plan of whoever asks for it.
//!
//! ```text
//! CODEFLOW_LIVE=opencode:opencode-go/glm-5.3 cargo test --lib runner::live -- --ignored --nocapture
//! ```
//!
//! `CODEFLOW_LIVE` is `provider:model` (the model may be empty: the CLI's default). `CODEFLOW_ACP_TRACE=1`
//! prints what an ACP agent does as it does it.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::governor::Slots;
use super::host::{Host, Turn, TurnReply};
use super::kick_on;
use crate::db::{queries, Db};
use crate::team::engine::tests::fixture;
use crate::team::engine::{decide, start_run, RepoPick};
use crate::team::{self, Policy, ReviewPolicy, RunState};

struct Inner {
    db: Db,
    slots: Slots,
    /// Every turn that reached an engine: kind of item, whether it was read-only, how it ended.
    turns: Mutex<Vec<String>>,
}

#[derive(Clone)]
struct Live(Arc<Inner>);

impl Host for Live {
    fn db(&self) -> &Db {
        &self.0.db
    }

    fn slots(&self) -> &Slots {
        &self.0.slots
    }

    fn emit(&self, _event: &str, _payload: serde_json::Value) {}

    fn emit_to_main(&self, _event: &str, _payload: serde_json::Value) {}

    fn reserve(&self, _turn_id: &str) -> Option<Box<dyn std::any::Any + Send>> {
        None
    }

    fn stop(&self, _turn_id: &str) {}

    async fn turn(&self, turn: Turn) -> Result<TurnReply, String> {
        // What `send_chat_message` reads before it calls the engine, and nothing it adds for a window.
        let (config, read_only, kind) = {
            let conn = self.0.db.0.lock().unwrap();
            let config = crate::commands::claude_cmd::load_ai_config_as(
                &conn,
                &turn.provider,
                turn.model.trim(),
                crate::ai_accounts::Choice::parse(turn.account_id.as_deref()),
                Some(crate::commands::claude_cmd::AiTask::Chat),
                None,
            )?;
            let kind = team::get_item(&conn, &turn.item_id).ok().flatten().map(|i| i.kind).unwrap_or_default();
            (config, team::read_only_conversation(&conn, &turn.conversation_id), kind)
        };
        let contexts: Vec<(String, String)> = if turn.prompt.trim().is_empty() { Vec::new() } else { vec![("Agente".into(), turn.prompt.clone())] };
        let started = Instant::now();
        eprintln!("\n── turno «{kind}» · {} {} · {} · {}", turn.provider, turn.model, if read_only { "solo lectura" } else { "escribe" }, turn.cwd);
        let run = crate::ai::chat_with_repo(
            &*config.engine,
            &config.binary,
            &config.model,
            &contexts,
            &turn.message,
            turn.session.as_deref(),
            &config.tools,
            &turn.cwd,
            None,
            read_only,
            Vec::new(),
            Vec::new(),
            &[],
            None,
            &[],
            turn.effort.as_deref().filter(|e| crate::ai::effort::valid(e)),
            turn.full_access && !read_only,
            false,
        );
        let result = tokio::select! {
            result = run => result,
            _ = turn.cancel.cancelled() => Err(format!("{}detenido", crate::ai_runs::CANCELLED_MARKER)),
        };
        let took = started.elapsed().as_secs();
        let line = match &result {
            Ok(run) => format!("{kind} [{}] ok en {took}s — {}", if read_only { "lee" } else { "escribe" }, first_chars(&run.text, 160)),
            Err(error) => format!("{kind} [{}] FALLÓ en {took}s — {}", if read_only { "lee" } else { "escribe" }, first_chars(error, 600)),
        };
        eprintln!("   {line}");
        self.0.turns.lock().unwrap().push(line);
        result.map(|run| TurnReply { text: run.text, model: run.model })
    }
}

fn first_chars(text: &str, n: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() > n { format!("{}…", flat.chars().take(n).collect::<String>()) } else { flat }
}

fn git(repo: &str, args: &[&str]) {
    let out = std::process::Command::new("git").args(args).current_dir(repo).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A small project with enough files that a planner reads more than ten of them, and a test suite
/// the developer's work has to keep green.
fn seed(repo: &str) {
    let write = |path: &str, text: &str| {
        let file = Path::new(repo).join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    };
    write("package.json", "{\n  \"name\": \"calc\",\n  \"version\": \"1.0.0\",\n  \"type\": \"module\",\n  \"scripts\": { \"test\": \"node --test\" }\n}\n");
    write("README.md", "# calc\n\nOperaciones aritméticas pequeñas. Cada operación vive en su archivo de `src/ops/` y se registra en `src/index.js`.\nLas pruebas están en `test/` y corren con `npm test`.\n");
    for (name, op) in [("suma", "+"), ("resta", "-"), ("multiplica", "*"), ("divide", "/")] {
        write(&format!("src/ops/{name}.js"), &format!("// {name}: a {op} b\nexport function {name}(a, b) {{\n  return a {op} b;\n}}\n"));
        write(
            &format!("test/{name}.test.js"),
            &format!("import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport {{ {name} }} from '../src/ops/{name}.js';\n\ntest('{name}', () => {{\n  assert.equal({name}(6, 3), 6 {op} 3);\n}});\n"),
        );
    }
    write("src/index.js", "export { suma } from './ops/suma.js';\nexport { resta } from './ops/resta.js';\nexport { multiplica } from './ops/multiplica.js';\nexport { divide } from './ops/divide.js';\n");
    write("src/format.js", "export function formatea(n) {\n  return Number(n).toFixed(2);\n}\n");
    write("src/parse.js", "export function numero(texto) {\n  const n = Number(texto);\n  if (Number.isNaN(n)) throw new Error(`no es un número: ${texto}`);\n  return n;\n}\n");
    write("src/cli.js", "import * as ops from './index.js';\nimport { numero } from './parse.js';\nimport { formatea } from './format.js';\n\nconst [op, a, b] = process.argv.slice(2);\nif (!ops[op]) {\n  console.error(`operación desconocida: ${op}`);\n  process.exit(1);\n}\nconsole.log(formatea(ops[op](numero(a), numero(b))));\n");
    write("docs/operaciones.md", "# Operaciones\n\n- suma\n- resta\n- multiplica\n- divide\n");
    write("docs/convenciones.md", "# Convenciones\n\n- Un archivo por operación en `src/ops/`, con su prueba en `test/<nombre>.test.js`.\n- Toda operación nueva se exporta desde `src/index.js` y se lista en `docs/operaciones.md`.\n");
    write(".gitignore", "node_modules\n");
    git(repo, &["add", "-A"]);
    git(repo, &["commit", "-q", "-m", "proyecto de ejemplo"]);
}

fn describe(state: &RunState) -> String {
    let mut out = format!("corrida {} · gate {:?} · nota {:?}\n", state.run.status, state.run.gate, state.run.gate_note);
    for i in &state.items {
        out.push_str(&format!(
            "  - {} [{}] {} · intentos {} · {}{}\n",
            i.kind,
            i.status,
            i.member_name,
            i.attempts,
            first_chars(&i.title, 60),
            if i.last_error.is_empty() { String::new() } else { format!(" · error: {}", first_chars(&i.last_error, 500)) }
        ));
    }
    out
}

const GOAL: &str = "Agrega la operación `potencia(a, b)` (a elevado a b) al proyecto, siguiendo las convenciones de docs/convenciones.md: su archivo en src/ops/, su prueba en test/, exportada desde src/index.js y listada en docs/operaciones.md. `npm test` debe pasar.";

const BIG: &str = "Además agrega la operación `modulo(a, b)` (resto de dividir a entre b) con las mismas convenciones, y haz que `src/cli.js` acepte `--lista` para imprimir los nombres de todas las operaciones. No es un pedido chico: son al menos dos tareas, y el trabajo se revisa.";

/// The run from its first claim to `main`. Panics with the whole picture when it stops anywhere else.
async fn whole_run(provider: &str, model: &str) {
    let (_serial, dir, db, ws, project, _) = fixture();
    let repo = dir.0.join("repo").to_string_lossy().into_owned();
    seed(&repo);
    let host = Live(Arc::new(Inner { db, slots: Slots::default(), turns: Mutex::default() }));
    let tm = {
        let conn = host.db().0.lock().unwrap();
        let agent = |name: &str, role: &str| queries::upsert_workspace_agent(&conn, None, &ws, name, role, provider, model, "", true, None).unwrap().id;
        let (lead, dev, qa) = (agent("Líder", "reparte el trabajo"), agent("Dev", "programa"), agent("QA", "revisa el trabajo"));
        let member = |id: &str, agent: &str, name: &str, edits: bool| team::Member { id: id.into(), agent_id: agent.into(), name: name.into(), edits, max_parallel: 1, ..Default::default() };
        let policy = Policy {
            approve_plan: false,
            single_pass: std::env::var("CODEFLOW_LIVE_SINGLE_PASS").is_ok(),
            max_session_pct: 0,
            unmetered_minutes: 0,
            review: ReviewPolicy { enabled: std::env::var("CODEFLOW_LIVE_NO_REVIEW").is_err(), reviewer: "q".into(), ..Default::default() },
            ..Default::default()
        };
        team::save_team(
            &conn,
            team::Team { workspace_id: ws.clone(), name: "Equipo".into(), lead: "l".into(), policy, members: vec![member("l", &lead, "Líder", false), member("d", &dev, "Dev", true), member("q", &qa, "QA", false)], ..Default::default() },
        )
        .unwrap()
    };
    // `CODEFLOW_LIVE_BIG`: a task the lead cannot call small, so the review and its last look run too.
    let goal = if std::env::var("CODEFLOW_LIVE_BIG").is_ok() { format!("{GOAL}\n\n{BIG}") } else { GOAL.to_string() };
    let state = start_run(host.db(), ws.clone(), tm.id.clone(), goal, None, vec![RepoPick { project_id: project.clone(), target_branch: String::new() }], None, None).await.unwrap();
    let run_id = state.run.id.clone();
    kick_on(&host, &run_id);

    let limit = Duration::from_secs(std::env::var("CODEFLOW_LIVE_MINUTES").ok().and_then(|m| m.parse().ok()).unwrap_or(25) * 60);
    let started = Instant::now();
    let state = loop {
        let state = crate::team::engine::state_of(host.db(), &run_id).unwrap();
        if state.run.gate == "merge" || matches!(state.run.status.as_str(), "done" | "aborted" | "failed") {
            break state;
        }
        if !state.run.gate.is_empty() || started.elapsed() > limit {
            panic!("{provider} {model}: la corrida se quedó sin llegar a integrar.\n{}\nTurnos:\n  {}", describe(&state), host.0.turns.lock().unwrap().join("\n  "));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    };
    eprintln!("\n{}", describe(&state));
    let state = if state.run.gate == "merge" { decide(host.db(), &run_id, true, "").await.unwrap() } else { state };
    let turns = host.0.turns.lock().unwrap().join("\n  ");
    assert_eq!(state.run.status, "done", "{provider} {model}\n{}\nTurnos:\n  {turns}", describe(&state));
    assert!(Path::new(&repo).join("src/ops/potencia.js").exists(), "potencia.js no llegó a main.\nTurnos:\n  {turns}");
    let index = std::fs::read_to_string(Path::new(&repo).join("src/index.js")).unwrap_or_default();
    assert!(index.contains("potencia"), "src/index.js no exporta potencia: {index}");
    let tests = std::process::Command::new("npm").arg("test").current_dir(&repo).output().unwrap();
    assert!(tests.status.success(), "npm test falla en main:\n{}", String::from_utf8_lossy(&tests.stdout));
    eprintln!("✔ {provider} {model}: integrado en {}s, {} turnos\n  {turns}", started.elapsed().as_secs(), host.0.turns.lock().unwrap().len());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn a_real_team_takes_a_task_to_main() {
    let pick = std::env::var("CODEFLOW_LIVE").expect("CODEFLOW_LIVE=provider:model");
    let (provider, model) = pick.split_once(':').unwrap_or((pick.as_str(), ""));
    whole_run(provider, model).await;
}
