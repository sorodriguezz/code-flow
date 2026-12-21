//! What CodeFlow knows, as nodes: the code map, the knowledge index, memories and a terminal's
//! output (`nodes/knowhow.rs`) — the same reach an agent has through `cf` or MCP.

use super::*;

fn scripted_app(answers: Vec<Result<Value, &str>>) -> Arc<Script> {
    let script = Script::default();
    *script.app_answers.lock().unwrap() = answers.into_iter().map(|answer| answer.map_err(str::to_string)).collect();
    Arc::new(script)
}

async fn run_one(type_id: &str, params: Value, script: Arc<Script>) -> Ran {
    let spec = flow(vec![node("start", "trigger.manual", json!({})), node("n", type_id, params)], vec![wire("start", 0, "n", 0)]);
    run_scripted(spec, RunMode::Full, HashMap::new(), CancellationToken::new(), script, Memory::default(), "flow-knowhow", 0).await
}

#[tokio::test]
async fn the_code_map_answers_from_the_repository_s_own_files() {
    let dir = std::env::temp_dir().join(format!("cf-flow-codemap-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(dir.join("src")).unwrap();
    git2::Repository::init(&dir).unwrap();
    std::fs::write(dir.join("src/pricing.ts"), "export function applyDiscount(p: number) { return p; }\n").unwrap();
    std::fs::write(dir.join("src/cart.ts"), "import { applyDiscount } from './pricing';\nexport const t = applyDiscount(1);\n").unwrap();
    let script = Arc::new(Script::default());
    script.projects.lock().unwrap().insert("p1".into(), dir.to_string_lossy().to_string());

    let ran = run_one("app.codemap", json!({"project": "p1", "codemapOp": "mapUsages", "symbolName": "applyDiscount"}), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    let out = ran.output("n", 0);
    assert_eq!(out.len(), 1);
    assert_eq!(out[0]["operation"], "mapUsages");
    assert!(out[0]["text"].as_str().unwrap().contains("src/cart.ts"), "{}", out[0]["text"]);

    let ran = run_one("app.codemap", json!({"project": "p1", "codemapOp": "mapSymbol", "symbolName": "applyDiscount"}), script.clone()).await;
    assert!(ran.output("n", 0)[0]["text"].as_str().unwrap().contains("src/pricing.ts:1"));

    let ran = run_one("app.codemap", json!({"project": "p1", "codemapOp": "mapOutline", "outlinePath": ""}), script).await;
    assert_eq!(ran.outcome.status, RunStatus::Error);
    assert!(ran.report("n").error.unwrap_or_default().contains("path"));
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_knowledge_search_is_one_item_per_passage_best_first() {
    let hits = json!([
        {"source": "repo", "path": "docs/adr/0003-refunds.md", "startLine": 1, "endLine": 20, "snippet": "Refunds are issued by…"},
        {"source": "note", "path": "", "startLine": 0, "endLine": 0, "snippet": "Refund policy"}
    ]);
    let script = scripted_app(vec![Ok(hits)]);
    let ran = run_one("app.knowledge", json!({"project": "p1", "knowledgeQuery": "how is a refund issued?", "maxResults": 3}), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    let calls = script.app_calls.lock().unwrap().clone();
    assert_eq!(calls[0].0, "knowledge.search");
    assert_eq!(calls[0].1, json!({"projectId": "p1", "query": "how is a refund issued?", "limit": 3}));
    let out = ran.output("n", 0);
    assert_eq!(out.len(), 2);
    assert_eq!((out[0]["rank"].as_u64(), out[1]["rank"].as_u64()), (Some(1), Some(2)));
    assert_eq!(out[0]["path"], "docs/adr/0003-refunds.md");
    assert_eq!(out[1]["query"], "how is a refund issued?");
}

/// What `knowledge.search` answers `withStatus` (`app_ops::search_status`'s shape).
fn answer(passages: Value, results: usize, partial: &[&str], semantic_reason: Option<&str>) -> Value {
    json!({
        "passages": passages,
        "status": {
            "results": results,
            "complete": partial.is_empty(),
            "partial": partial,
            "semantic": semantic_reason.is_none(),
            "semanticReason": semantic_reason,
            "semanticIndexing": false,
        }
    })
}

fn passage(path: &str) -> Value {
    json!({"source": "repo", "path": path, "startLine": 1, "endLine": 9, "snippet": "…"})
}

/// The questions a batch asks, one input item each.
fn questions_flow(questions: &[&str], status: bool, after: Option<(&str, Value)>) -> FlowSpec {
    let list: Vec<Value> = questions.iter().map(|q| json!({"q": q})).collect();
    let mut nodes = vec![
        node("start", "trigger.manual", json!({})),
        node("ask", "code.js", json!({"code": format!("return {};", Value::Array(list))})),
        node("n", "app.knowledge", json!({"project": "p1", "knowledgeQuery": "={{ $json.q }}", "maxResults": 6, "searchStatus": status})),
    ];
    let mut wires = vec![wire("start", 0, "ask", 0), wire("ask", 0, "n", 0)];
    if let Some((port_and_type, params)) = after {
        let (port, type_id) = port_and_type.split_once(':').unwrap();
        nodes.push(node("next", type_id, params));
        wires.push(wire("n", port.parse().unwrap(), "next", 0));
    }
    flow(nodes, wires)
}

async fn run_flow(spec: FlowSpec, script: Arc<Script>) -> Ran {
    run_scripted(spec, RunMode::Full, HashMap::new(), CancellationToken::new(), script, Memory::default(), "flow-knowhow", 0).await
}

/// A flow saved before the status port: one port, one item per passage, and — the gap the port
/// closes — a question with nothing found leaves the next node nothing to run on, indexed or not.
#[tokio::test]
async fn a_saved_knowledge_search_keeps_its_single_port_and_its_items() {
    let spec = flow(
        vec![node("start", "trigger.manual", json!({})), node("n", "app.knowledge", json!({"project": "p1", "knowledgeQuery": "refunds", "maxResults": 6})), node("next", "code.js", json!({"code": "return [{seen: $input.all().length}];"}))],
        vec![wire("start", 0, "n", 0), wire("n", 0, "next", 0)],
    );
    let script = scripted_app(vec![Ok(json!([passage("a.md"), passage("b.md")]))]);
    let ran = run_flow(spec.clone(), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    assert_eq!(script.app_calls.lock().unwrap()[0].1, json!({"projectId": "p1", "query": "refunds", "limit": 6}), "no withStatus: the op answers as it always did");
    assert_eq!(ran.report("n").outputs.len(), 1);
    assert_eq!(ran.output("n", 0).iter().map(|p| p["rank"].as_u64().unwrap()).collect::<Vec<_>>(), vec![1, 2]);
    assert_eq!(ran.output("next", 0)[0]["seen"], 2);

    let ran = run_flow(spec, scripted_app(vec![Ok(json!([]))])).await;
    assert_eq!(ran.status("next"), NodeStatus::Skipped, "with nothing found, the next node cannot decide anything");
}

/// With «Estado de la búsqueda», every question says what the search knew — with or without
/// passages. The passages' port is unchanged. (A failed search is not a state: it follows «Si falla»,
/// `a_failed_search_follows_the_error_setting_with_or_without_the_status_port`.)
#[tokio::test]
async fn the_status_port_tells_an_empty_answer_from_an_incomplete_search() {
    let script = scripted_app(vec![
        // Indexed, nothing matches.
        Ok(answer(json!([]), 0, &[], None)),
        // Still indexing a folder, and found something anyway.
        Ok(answer(json!([passage("a.md")]), 1, &["Docs"], None)),
        // Still indexing, and nothing yet.
        Ok(answer(json!([]), 0, &["Docs"], None)),
        // No embedding model: words only — a complete search all the same.
        Ok(answer(json!([passage("b.md"), passage("c.md")]), 2, &[], Some("noModel"))),
    ]);
    let questions = ["indexed but absent", "partial with results", "partial without", "lexical only"];
    let ran = run_flow(questions_flow(&questions, true, None), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    assert!(script.app_calls.lock().unwrap().iter().all(|(_, args)| args["withStatus"] == true));

    let passages = ran.output("n", 0);
    assert_eq!(passages.iter().map(|p| (p["query"].as_str().unwrap(), p["rank"].as_u64().unwrap())).collect::<Vec<_>>(),
        vec![("partial with results", 1), ("lexical only", 1), ("lexical only", 2)], "no passage is made up for a state");
    let states = ran.output("n", 1);
    assert_eq!(states.len(), 4, "one per question, found or not: {states:?}");
    let by = |q: &str| states.iter().find(|s| s["query"] == q).cloned().unwrap();
    assert_eq!((by("indexed but absent")["results"].as_u64(), by("indexed but absent")["complete"].as_bool()), (Some(0), Some(true)));
    assert_eq!((by("partial with results")["results"].as_u64(), by("partial with results")["complete"].as_bool()), (Some(1), Some(false)));
    assert_eq!(by("partial without")["partial"], json!(["Docs"]));
    assert_eq!((by("partial without")["results"].as_u64(), by("partial without")["complete"].as_bool()), (Some(0), Some(false)));
    let lexical = by("lexical only");
    assert_eq!((lexical["complete"].as_bool(), lexical["semantic"].as_bool(), lexical["semanticReason"].as_str()), (Some(true), Some(false), Some("noModel")));
    // Each state pairs with the question it answers, as the passages do.
    let report = ran.report("n");
    assert_eq!(report.outputs[1].iter().map(|item| item.paired).collect::<Vec<_>>(), (0..4).map(Some).collect::<Vec<_>>());
}

/// The node after the status port decides: "nothing exists" goes one way, "search again later" the
/// other — what the single port could not tell apart.
#[tokio::test]
async fn a_flow_routes_on_the_search_status() {
    let decide = node_params_if("={{ $json.complete }}", true);
    let script = scripted_app(vec![Ok(answer(json!([]), 0, &[], None)), Ok(answer(json!([]), 0, &["Docs"], None))]);
    let ran = run_flow(questions_flow(&["absent", "not yet"], true, Some(("1:logic.if", decide))), script).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    assert!(ran.output("n", 0).is_empty());
    assert_eq!(ran.output("next", 0).iter().map(|s| s["query"].as_str().unwrap()).collect::<Vec<_>>(), vec!["absent"], "complete and empty: it does not exist");
    assert_eq!(ran.output("next", 1).iter().map(|s| s["query"].as_str().unwrap()).collect::<Vec<_>>(), vec!["not yet"], "incomplete: worth asking again");
}

/// The search node with «Si falla» set as given, after a manual trigger, and — when `downstream` —
/// a node on each of its ports: passages (0), status (1, when on) and the error port (last, when
/// routed there).
fn failing_search(status: bool, settings: Value) -> FlowSpec {
    let mut search = node("n", "app.knowledge", json!({"project": "p1", "knowledgeQuery": "refunds", "maxResults": 6, "searchStatus": status}));
    search.settings = settings;
    let error_port = crate::flows::run::has_error_output(&search).then(|| crate::flows::run::output_count(&search) - 1);
    let mut nodes = vec![node("start", "trigger.manual", json!({})), search, node("passages", "transform.set", json!({}))];
    let mut wires = vec![wire("start", 0, "n", 0), wire("n", 0, "passages", 0)];
    if status {
        nodes.push(node("states", "transform.set", json!({})));
        wires.push(wire("n", 1, "states", 0));
    }
    if let Some(port) = error_port {
        nodes.push(node("failures", "transform.set", json!({})));
        wires.push(wire("n", port, "failures", 0));
    }
    flow(nodes, wires)
}

/// A search that fails is the node failing, with the status port on as with it off: «Si falla»
/// decides (stop, continue, error port), retries try again, and a cancel stops it — the status port
/// never turns a failure into a state that looks like an answer.
#[tokio::test]
async fn a_failed_search_follows_the_error_setting_with_or_without_the_status_port() {
    const GONE: &str = "That repository has no knowledge index";
    for status in [false, true] {
        let ok = || if status { Ok(answer(json!([passage("a.md")]), 1, &[], None)) } else { Ok(json!([passage("a.md")])) };

        // Stop (the default): the run ends with the node's error.
        let ran = run_flow(failing_search(status, json!({})), scripted_app(vec![Err(GONE)])).await;
        assert_eq!(ran.outcome.status, RunStatus::Error, "status={status}: {:?}", ran.outcome);
        assert_eq!(ran.outcome.error_node.as_deref(), Some("n"));
        assert!(ran.outcome.error.as_deref().unwrap().contains("no knowledge index"));

        // Continue: the error item goes out of the first port, as always; nothing reaches «estado».
        let ran = run_flow(failing_search(status, json!({"onError": "continue"})), scripted_app(vec![Err(GONE)])).await;
        assert_eq!(ran.outcome.status, RunStatus::Success, "status={status}: {:?}", ran.outcome);
        assert_eq!(ran.status("n"), NodeStatus::Error);
        assert!(ran.output("passages", 0)[0]["error"].as_str().unwrap().contains("no knowledge index"));
        if status {
            assert_eq!(ran.status("states"), NodeStatus::Skipped, "no state is made up for a failure");
        }

        // Error port: the last one — 1 without the status port, 2 with it — and only it.
        let ran = run_flow(failing_search(status, json!({"onError": "errorOutput"})), scripted_app(vec![Err(GONE)])).await;
        assert_eq!(ran.outcome.status, RunStatus::Success, "status={status}: {:?}", ran.outcome);
        assert_eq!(ran.report("n").outputs.len(), if status { 3 } else { 2 });
        assert_eq!(ran.output("failures", 0).len(), 1, "status={status}");
        assert!(ran.output("failures", 0)[0]["error"].as_str().unwrap().contains("no knowledge index"));
        assert_eq!(ran.status("passages"), NodeStatus::Skipped);
        if status {
            assert_eq!(ran.status("states"), NodeStatus::Skipped);
        }
        // …and when it works, the error port carries nothing and the others what they always did.
        let ran = run_flow(failing_search(status, json!({"onError": "errorOutput"})), scripted_app(vec![ok()])).await;
        assert_eq!(ran.status("failures"), NodeStatus::Skipped, "status={status}");
        assert_eq!(ran.output("passages", 0).len(), 1);
        if status {
            assert_eq!(ran.output("states", 0)[0]["results"], 1);
        }

        // Retries: the failed attempt is tried again, and the second answer is the node's.
        let script = scripted_app(vec![Err(GONE), ok()]);
        let ran = run_flow(failing_search(status, json!({"retryOnFail": true, "maxTries": 2, "waitBetweenTries": 0})), script.clone()).await;
        assert_eq!(ran.outcome.status, RunStatus::Success, "status={status}: {:?}", ran.outcome);
        assert_eq!(ran.report("n").attempts, 2);
        assert_eq!(script.app_calls.lock().unwrap().len(), 2);
        assert_eq!(ran.output("passages", 0).len(), 1);

        // Cancel while it waits to try again: the run is cancelled, not failed, and not retried.
        let script = scripted_app(vec![Err(GONE), ok()]);
        let cancel = CancellationToken::new();
        let stopper = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(150)).await;
            stopper.cancel();
        });
        let spec = failing_search(status, json!({"retryOnFail": true, "maxTries": 3, "waitBetweenTries": 5000}));
        let ran = run_scripted(spec, RunMode::Full, HashMap::new(), cancel, script.clone(), Memory::default(), "flow-knowhow", 0).await;
        assert_eq!(ran.outcome.status, RunStatus::Canceled, "status={status}: {:?}", ran.outcome);
        assert_eq!(script.app_calls.lock().unwrap().len(), 1, "no attempt after the cancel");
    }
}

fn node_params_if(left: &str, right: bool) -> Value {
    json!({"conditions": {"combinator": "and", "conditions": [{"left": left, "op": "equals", "right": right}]}})
}

#[tokio::test]
async fn memory_is_recalled_for_the_flow_s_workspace_and_proposed_as_a_candidate() {
    let script = scripted_app(vec![Ok(json!([{"title": "Deploys on Tuesdays"}, {"title": "No mocks for the DB"}]))]);
    let ran = run_one("app.memory", json!({"memoryOp": "memoryRecall", "project": "p1", "memoryTopic": "deploys"}), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    let (op, args) = script.app_calls.lock().unwrap()[0].clone();
    assert_eq!(op, "memory.recall");
    assert_eq!(args, json!({"projectId": "p1", "workspaceId": "w1", "topic": "deploys"}));
    assert_eq!(ran.output("n", 0).len(), 2);

    let script = scripted_app(vec![Ok(json!({"id": "m1", "status": "candidate", "title": "Deploys on Tuesdays"}))]);
    let ran = run_one("app.memory", json!({"memoryOp": "memoryPropose", "memoryFact": "Deploys on Tuesdays"}), script.clone()).await;
    let (op, args) = script.app_calls.lock().unwrap()[0].clone();
    assert_eq!(op, "memory.propose");
    assert_eq!(args["fact"], "Deploys on Tuesdays");
    assert_eq!(args["projectId"], "", "no repository: the workspace's memory");
    assert_eq!(ran.output("n", 0)[0]["memory"]["status"], "candidate");

    let ran = run_one("app.memory", json!({"memoryOp": "memoryPropose", "memoryFact": "  "}), Arc::new(Script::default())).await;
    assert_eq!(ran.outcome.status, RunStatus::Error);
}

#[tokio::test]
async fn a_terminal_s_output_is_asked_of_the_flow_s_workspace() {
    let script = scripted_app(vec![
        Ok(json!({"terminal": "tests", "running": true, "text": "12 passed", "lines": 1})),
        Ok(json!([{"number": 1, "title": "dev", "running": true}, {"number": 2, "title": "tests", "running": false}])),
    ]);
    let ran = run_one("app.terminalOutput", json!({"terminalName": "tests", "lines": 20}), script.clone()).await;
    assert_eq!(ran.outcome.status, RunStatus::Success, "{:?}", ran.outcome);
    let (op, args) = script.app_calls.lock().unwrap()[0].clone();
    assert_eq!(op, "terminal.output");
    assert_eq!(args, json!({"workspaceId": "w1", "terminal": "tests", "lines": 20}));
    assert_eq!(ran.output("n", 0)[0]["text"], "12 passed");

    // No name: one item per terminal.
    let ran = run_one("app.terminalOutput", json!({"terminalName": ""}), script).await;
    assert_eq!(ran.output("n", 0).len(), 2);
}
