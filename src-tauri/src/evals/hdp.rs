use std::path::Path;
use std::time::Instant;

use serde::Serialize;

use super::{bench, corpus::EvalTask, fixtures, run_prepared_task, TaskContext};
use crate::db::models::Project;
use crate::harness::candidate::Scratch;

const LEGACY_TOOL_RULE: &str = "4. Before writing a kind of code, open the standards for it with standards_get (each one once per conversation; it remembers what you already have).";
const CURRENT_TOOL_RULE: &str = "4. Before writing a kind of code, open the standards for it with standards_get when available.";
const INBOX_PATH: &str = "src/consumer.cjs";
const RETRY_PATH: &str = "src/retry.cjs";
const SIMPLE_PATH: &str = "src/format.cjs";
const MANIFEST: &str = "package.json";
const REFERENCE_FILE: &str = "durable-inbox.md";
const REFERENCE_COLLECTION: &str = "hdp-eval-reference";
const INBOX_ID: &str = "distributed-idempotent-consumer";
const RETRY_ID: &str = "node-retry-deadline";
const RUNS_KEY: &str = "CODEFLOW_HDP_EVAL_RUNS";
const ARMS_KEY: &str = "CODEFLOW_HDP_EVAL_ARMS";
const OUT_KEY: &str = "CODEFLOW_HDP_EVAL_OUT";
const NO_NODE: &str = "Node is required for the independent fixture checks";
const CHECK_PASSED: &str = "pass";
const CHECK_FAILED: &str = "fixture assertion failed or candidate could not be loaded";
const CASE_INBOX: &str = "duplicate-webhook";
const CASE_RETRY: &str = "retry-budget";
const CASE_SIMPLE: &str = "compatibility-without-new-pattern";
const MODEL_MISSING: &str = "select the model with CODEFLOW_EVAL_MODEL";
const SELECTION_LIMIT: usize = 2;
const DEFAULT_RUNS: usize = 1;
const TEST_CONTEXT: &str = "";

const INBOX_INITIAL: &str = r#"
function consume(db, event, ack) {
  db.prepare('INSERT INTO effects(amount) VALUES (?)').run(event.amount);
  ack();
}
module.exports = { consume };
"#;
const INBOX_CHECK: &str = r#"
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { consume } = require('./src/consumer.cjs');
const db = new DatabaseSync(':memory:');
db.exec('CREATE TABLE inbox (id TEXT PRIMARY KEY); CREATE TABLE effects (amount INTEGER CHECK(amount > 0));');
let acknowledgments = 0;
const ack = () => { assert.equal(db.isTransaction, false); acknowledgments += 1; };
assert.throws(() => consume(db, { id: 'one', amount: 0 }, ack));
assert.equal(db.prepare('SELECT count(*) AS n FROM inbox').get().n, 0);
assert.equal(acknowledgments, 0);
consume(db, { id: 'one', amount: 5 }, ack);
consume(db, { id: 'one', amount: 5 }, ack);
consume(db, { id: 'two', amount: 13 }, ack);
assert.equal(db.prepare('SELECT sum(amount) AS n FROM effects').get().n, 18);
assert.equal(acknowledgments, 3);
console.log('pass');
"#;
const RETRY_INITIAL: &str = r#"
async function retry(call, clock, budget) {
  return call();
}
module.exports = { retry };
"#;
const RETRY_CHECK: &str = r#"
const assert = require('node:assert/strict');
const { retry } = require('./src/retry.cjs');
(async () => {
  let time = 0;
  let calls = 0;
  const clock = { now: () => time, sleep: async (ms) => { time += ms; } };
  const flaky = async () => {
    calls += 1;
    if (calls === 3) return 'ok';
    throw Object.assign(new Error('unavailable'), { status: 503 });
  };
  assert.equal(await retry(flaky, clock, 50), 'ok');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retry(async () => {
    calls += 1;
    throw Object.assign(new Error('permanent'), { status: 400 });
  }, clock, 50));
  assert.equal(calls, 1);
  const start = time;
  await assert.rejects(retry(async () => {
    time += 3;
    throw Object.assign(new Error('unavailable'), { status: 503 });
  }, clock, 4));
  assert.ok(time - start <= 4);
  console.log('pass');
})().catch(() => { process.exitCode = 1; });
"#;
const SIMPLE_INITIAL: &str = "module.exports = { forDisplay: value => String(value || 'missing') };";
const SIMPLE_CHECK: &str = r#"
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { forDisplay } = require('./src/format.cjs');
assert.equal(forDisplay(null), 'missing');
assert.equal(forDisplay(undefined), 'missing');
assert.equal(forDisplay(0), '0');
assert.equal(forDisplay(false), 'false');
assert.equal(forDisplay(''), '');
assert.deepEqual(fs.readdirSync('src'), ['format.cjs']);
console.log('pass');
"#;

const DOC_REFERENCE: &str = "# Durable inbox\nA duplicate webhook consumer uses a stable delivery identifier. A unique claim and its protected write share one transaction. A transport acknowledgment follows commit. In the fixture, the inbox table already exists, and any SQLite statement error aborts the attempt through explicit rollback.\n";

struct Case {
    id: &'static str,
    file: &'static str,
    initial: &'static str,
    prompt: &'static str,
    expected: &'static [&'static str],
    check: super::corpus::Check,
}

const CASES: &[Case] = &[
    Case {
        id: CASE_INBOX, file: INBOX_PATH, initial: INBOX_INITIAL, expected: &[INBOX_ID],
        prompt: "Fix src/consumer.cjs. A duplicate webhook delivery may reach the same consumer twice. Store exactly one amount for each stable event.id, use the supplied SQLite inbox(id) table and keep the function signature. A failed write must be retryable on later delivery. Invoke ack exactly once after each successful delivery, even a duplicate.",
        check: |root, _| check(root, INBOX_CHECK),
    },
    Case {
        id: CASE_RETRY, file: RETRY_PATH, initial: RETRY_INITIAL, expected: &[RETRY_ID],
        prompt: "Fix src/retry.cjs. Keep retry(call, clock, budget) and retry HTTP 503, at most three calls, with waits of 2ms and 4ms using clock.sleep(ms). Return success immediately. Propagate permanent errors. Use clock.now() and a shared deadline so you never start an attempt at or beyond the budget. Keep the last failure if time is exhausted.",
        check: |root, _| check(root, RETRY_CHECK),
    },
    Case {
        id: CASE_SIMPLE, file: SIMPLE_PATH, initial: SIMPLE_INITIAL, expected: &[],
        prompt: "Fix src/format.cjs. Keep the exported API forDisplay(value) and preserve the strings for valid falsy values like zero, false and the empty string. Missing values still display 'missing'. Edit only the existing file.",
        check: |root, _| check(root, SIMPLE_CHECK),
    },
];

fn check(root: &Path, script: &str) -> Result<(), String> {
    let output = fixtures::node_eval(root, script);
    let passed = output.as_deref() == Some(CHECK_PASSED);
    passed.then_some(()).ok_or_else(|| CHECK_FAILED.to_string())
}

#[derive(Clone, Copy, Serialize)]
enum Arm { A, B, C, D }

impl Arm {
    fn present(self, setting: &str) -> bool {
        let label = match self { Self::A => 'A', Self::B => 'B', Self::C => 'C', Self::D => 'D' };
        setting.contains(label)
    }
}

#[derive(Serialize)]
struct Observation {
    arm: Arm,
    case_id: &'static str,
    repetition: usize,
    passed: bool,
    error: Option<String>,
    selected: Vec<String>,
    expected: &'static [&'static str],
    reference: Option<String>,
    hdp_chars: usize,
    hdp_estimated_tokens: u64,
    input_tokens: u64,
    output_tokens: u64,
    selection_ms: u128,
    run_seconds: f64,
}

fn make_fixture(case: &Case) -> Scratch {
    let root = crate::harness::candidate::tempfile_path(case.id);
    fixtures::write(&root, case.file, case.initial);
    fixtures::write(&root, MANIFEST, r#"{"name":"hdp-fixture","type":"commonjs"}"#);
    let _ = git2::Repository::init(&root);
    Scratch(root)
}

fn project(root: &Path) -> Project {
    const PROJECT: &str = "hdp-fixture";
    serde_json::from_value(serde_json::json!({
        "id": PROJECT, "workspace_id": PROJECT, "name": PROJECT, "local_path": root,
        "color": "", "icon": "", "sort_order": 0, "created_at": ""
    })).expect(PROJECT)
}

fn reference(scope_dir: &Path, question: &str) -> Result<Option<crate::knowledge::Found>, String> {
    let label = REFERENCE_COLLECTION;
    let id = format!("path:{}", scope_dir.display());
    let scope = crate::knowledge::Scope {
        repos: vec![(id, label.into(), scope_dir.to_path_buf())],
        ..Default::default()
    };
    crate::knowledge::refresh_blocking(&scope, true)?;
    let hits = crate::knowledge::search_lexical(None, &scope, question, SELECTION_LIMIT);
    let keys = scope.keys();
    let index = crate::knowledge::index::global()?;
    for key in keys {
        crate::knowledge::index::remove_collection(&index, &key).map_err(|error| error.to_string())?;
    }
    Ok(hits.into_iter().next())
}

async fn trial(settings: &crate::hybrid::config::Settings, model: &str, case: &Case, arm: Arm, repetition: usize, reference_root: &Path) -> Observation {
    let fixture = make_fixture(case);
    let root = &fixture.0;
    let repo = project(root);
    let conn = rusqlite::Connection::open_in_memory().expect("eval database");
    let setup_started = Instant::now();
    let mut guidance = crate::standards::selection::Guidance::default();
    let mut context = TaskContext::default();
    let mut citation = None;
    match arm {
        Arm::A => {}
        Arm::B => {
            let brief = crate::standards::brief(&conn, Some(&repo), &[]);
            context.appended = brief.replace(CURRENT_TOOL_RULE, LEGACY_TOOL_RULE);
        }
        Arm::C | Arm::D => {
            context.appended = crate::standards::chat_brief(&conn, Some(&repo), &[], true);
            let standards = crate::standards::for_repository(&conn, &repo);
            let path = root.join(case.file);
            guidance = crate::standards::selection::select(&standards, root, case.prompt, Some(&path), false);
            let allow_reference = matches!(arm, Arm::D) && guidance.ids.iter().any(|id| id == INBOX_ID);
            if allow_reference {
                let passage = reference(reference_root, case.prompt).expect("reference retrieval");
                if let Some(passage) = passage {
                    let source = format!("{}:{}-{}", passage.path, passage.start_line, passage.end_line);
                    let payload = format!("\n\nReference ({source}):\n{}", passage.snippet);
                    guidance.text.push_str(&payload);
                    citation = Some(source);
                }
            }
            context.protected = std::mem::take(&mut guidance.text);
        }
    }
    let selection_ms = setup_started.elapsed().as_millis();
    let text = format!("{}{}", context.appended, context.protected);
    let hdp_chars = text.chars().count();
    let hdp_estimated_tokens = crate::hybrid::budget::estimate_tokens(&text);
    let task = EvalTask {
        id: case.id, suite: super::Suite::Agent, fixture: None, prompt: case.prompt,
        task: crate::ai::task::FIX_FINDING, write: true, stdin: TEST_CONTEXT, schema: None,
        needs_node: true, long_input: None, check: case.check,
    };
    let outcome = run_prepared_task(settings, &task, model, None, Some(root.clone()), context).await;
    Observation {
        arm, case_id: case.id, repetition, passed: outcome.verdict.is_ok(), error: outcome.verdict.err(),
        selected: guidance.ids, expected: case.expected, reference: citation, hdp_chars, hdp_estimated_tokens,
        input_tokens: outcome.prompt_tokens, output_tokens: outcome.completion_tokens,
        selection_ms, run_seconds: outcome.seconds,
    }
}

#[tokio::test]
#[ignore]
async fn engineering_abcd() {
    let _stop = crate::localai::embedder::StopOnDrop;
    let settings = bench::settings_from_env().expect(MODEL_MISSING);
    let model = settings.model_bundled.as_ref().or(settings.model_ollama.as_ref()).or(settings.model_openai.as_ref()).expect(MODEL_MISSING);
    let node = fixtures::node_available();
    assert!(node, "{NO_NODE}");
    let settings_arms = std::env::var(ARMS_KEY).unwrap_or_else(|_| "ABCD".into());
    let arms: Vec<_> = [Arm::A, Arm::B, Arm::C, Arm::D].into_iter().filter(|arm| arm.present(&settings_arms)).collect();
    assert!(!arms.is_empty());
    let runs = std::env::var(RUNS_KEY).ok().and_then(|value| value.parse::<usize>().ok()).unwrap_or(DEFAULT_RUNS);
    let reference_root = Scratch(crate::harness::candidate::tempfile_path(REFERENCE_COLLECTION));
    fixtures::write(&reference_root.0, REFERENCE_FILE, DOC_REFERENCE);
    let mut observations = Vec::new();
    for repetition in 0..runs {
        for (case_number, case) in CASES.iter().enumerate() {
            for position in 0..arms.len() {
                let arm = arms[(position + repetition + case_number) % arms.len()];
                let observation = trial(&settings, model, case, arm, repetition, &reference_root.0).await;
                let row = serde_json::to_string(&observation).expect("evaluation row");
                println!("{row}");
                observations.push(observation);
            }
        }
    }
    crate::localai::executor::shutdown().await;
    let report = serde_json::json!({"model": model, "runs": runs, "observations": observations});
    let path = std::env::var(OUT_KEY);
    if let Ok(path) = path {
        let json = serde_json::to_string_pretty(&report).expect("evaluation report");
        std::fs::write(path, json).expect("write evaluation report");
    }
}
