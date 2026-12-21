use super::*;
use crate::context::said::{self, Settled};

const QUESTION: &str = "Agrega un endpoint que devuelva los pedidos";
const SQL_CHANGE: &str = "export const find = (id: string) => db.query(\"SELECT * FROM orders WHERE id = \" + id);\n";
const MODEL: &str = "claude-sonnet-5-5";
const PROVIDER: &str = "claude";
const ACCOUNT: &str = "account";

fn project(root: &Path) -> Project {
    serde_json::from_value(serde_json::json!({
        "id": "p-active", "workspace_id": "w", "name": "Repo", "local_path": root.to_string_lossy(), "remote_url": null,
        "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
        "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
        "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
    }))
    .unwrap()
}

fn inputs(conversation: &str, root: &Path) -> Inputs {
    let tags = super::super::stack_tags(root);
    let standards: Vec<Standard> = super::super::catalog_in(Path::new("/nonexistent")).into_iter().filter(|standard| super::super::applies_to(standard, &tags)).collect();
    Inputs {
        workspace_id: "w".into(),
        conversation_id: conversation.into(),
        project: project(root),
        root: root.to_path_buf(),
        standards,
        turned_off: Vec::new(),
        exceptions: Vec::new(),
        architecture: String::new(),
        rejected: Vec::new(),
        strict: true,
        accepted_incomplete: None,
    }
}

fn turn<'a>(resumed: Option<&'a str>, writes: bool) -> Turn<'a> {
    Turn { question: QUESTION, active_path: None, model: MODEL, provider: PROVIDER, account: ACCOUNT, resumed, writes }
}

fn typescript_repo() -> crate::harness::candidate::Scratch {
    crate::harness::candidate::tests::repo(&[("package.json", r#"{"dependencies":{"typescript":"5"}}"#), ("src/orders.ts", "export const a = 1;\n")])
}

const ROOMY: Limits = Limits { window_tokens: 200_000, used_tokens: 10_000, reserve_tokens: 8_000 };

#[test]
fn universal_obligations_are_mandatory_without_any_embedder_and_operations_stay_conditional_until_seen() {
    let repo = typescript_repo();
    let inputs = inputs("active-test-1", repo.path());
    let profile = compile(&inputs, &turn(None, true));
    let mandatory = profile.mandatory_ids();
    for id in ["HDP-SEC-002", "HDP-SEC-006", "HDP-ERR-001", "HDP-TEST-001", "HDP-TEST-002", "HDP-TEST-004", "HDP-TS-003"] {
        assert!(mandatory.contains(&id.to_string()), "{id} missing from {mandatory:?}");
    }
    let conditional: Vec<&str> = profile.in_bucket(Bucket::Conditional).map(|rule| rule.id.as_str()).collect();
    assert!(conditional.contains(&"HDP-SEC-001"), "SQL may still come: {conditional:?}");
    assert!(!mandatory.iter().any(|id| id.starts_with("HDP-TOKIO")), "no Rust here: {mandatory:?}");
    let http = profile.rules.iter().find(|rule| rule.id == "HDP-SEC-003").unwrap();
    assert_eq!(http.bucket, Bucket::Mandatory, "the request names an endpoint: {:?}", http.reasons);
    let rendered = render(&profile, ROOMY);
    assert_eq!(rendered.coverage, Coverage::Complete);
    assert!(rendered.text.contains("HDP-SEC-002 MUST NOT [invariant]"), "{}", rendered.text);
    assert!(rendered.text.contains(precedence::POLICY));
}

#[test]
fn an_operation_that_appears_during_the_work_changes_the_profile_on_the_same_head() {
    let repo = typescript_repo();
    let root = repo.path();
    let inputs = inputs("active-test-2", root);
    let before = compile(&inputs, &turn(None, true));
    let start = crate::harness::candidate::digest(root).unwrap();
    std::fs::write(root.join("src/orders.ts"), SQL_CHANGE).unwrap();
    let now = crate::harness::candidate::digest(root).unwrap();
    record_change("active-test-2", root, &start, &now);
    let after = compile(&inputs, &turn(None, true));
    assert_ne!(before.content_hash, after.content_hash);
    let sql = after.rules.iter().find(|rule| rule.id == "HDP-SEC-001").unwrap();
    assert_eq!(sql.bucket, Bucket::Mandatory, "{:?}", sql.reasons);
    assert!(sql.reasons.iter().any(|reason| reason.contains("operation sql")), "{:?}", sql.reasons);
    forget_work("active-test-2");
}

#[test]
fn obligations_never_drop_silently_when_the_context_is_small_and_strict_mode_holds_writes() {
    let repo = typescript_repo();
    let mut inputs = inputs("active-test-3", repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let total = profile.mandatory_ids().len();
    let windows = (8_400..400_000).step_by(1_000).map(|window_tokens| Limits { window_tokens, used_tokens: 0, reserve_tokens: 8_000 });
    let tiers: Vec<(i64, Rendered)> = windows.map(|limits| (limits.window_tokens, render(&profile, limits))).collect();
    let compact = tiers.iter().find(|(_, rendered)| rendered.tier == Tier::Compact).map(|(_, rendered)| rendered).expect("some window fits the obligations compactly but not the whole profile");
    assert_eq!(compact.coverage, Coverage::Complete);
    assert_eq!(compact.delivered.len(), total, "compacting drops optional context, never an obligation");
    let first_full = tiers.iter().position(|(_, rendered)| rendered.tier == Tier::Full).unwrap();
    let first_compact = tiers.iter().position(|(_, rendered)| rendered.tier == Tier::Compact).unwrap();
    assert!(first_compact < first_full, "a smaller window compacts before a larger one sends everything");
    let tiny = Limits { window_tokens: 8_400, used_tokens: 0, reserve_tokens: 8_000 };
    let partial = render(&profile, tiny);
    let Coverage::Incomplete { missing } = &partial.coverage else { panic!("{:?}", partial.coverage) };
    assert_eq!(partial.delivered.len() + missing.len(), total, "every obligation is delivered or named");
    assert!(partial.text.contains(INCOMPLETE_NOTE));
    for id in missing {
        assert!(partial.text.contains(id.as_str()), "missing {id} is named");
    }
    let mut planned = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert!(planned.hold_writes);
    assert!(planned.text.contains(HOLD_NOTE));
    assert_eq!(planned.enforce_hold(true), Some(HoldEnforcement::Engine));
    assert!(!planned.text.contains(TEXT_ONLY_HOLD_NOTE));
    abandon(planned.pending);
    let mut unenforced = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert_eq!(unenforced.enforce_hold(false), Some(HoldEnforcement::TextOnly), "a provider that only asks to stay read-only runs without the repository");
    assert!(unenforced.text.contains(TEXT_ONLY_HOLD_NOTE));
    abandon(unenforced.pending);
    let missing_now: BTreeSet<String> = missing.iter().cloned().collect();
    inputs.accepted_incomplete = Some(missing_now.clone());
    let accepted = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert!(!accepted.hold_writes, "the user chose to continue with incomplete coverage");
    assert!(accepted.text.contains("Do not present this work as HDP-conformant"));
    assert!(accepted.pending.coverage.accepted_incomplete, "the turn says it wrote under an accepted gap");
    abandon(accepted.pending);
    let fewer: BTreeSet<String> = missing_now.iter().skip(1).cloned().collect();
    inputs.accepted_incomplete = Some(fewer);
    let again = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert!(again.hold_writes, "an acceptance covers only the obligations that were missing when the person chose");
    abandon(again.pending);
    let legacy = accepted_from_setting("on");
    assert_eq!(legacy, None, "a blanket «on» from before is not a decision about these obligations");
    inputs.accepted_incomplete = None;
    let read_only = plan(&inputs, &turn(None, false), &mut profile, tiny);
    assert!(!read_only.hold_writes);
    abandon(read_only.pending);
}

#[test]
fn a_resumed_session_gets_nothing_again_then_a_delta_and_after_a_compaction_everything() {
    let repo = typescript_repo();
    let root = repo.path();
    let conversation = "active-test-4";
    let inputs = inputs(conversation, root);
    let mut profile = compile(&inputs, &turn(None, true));
    let first = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
    assert_eq!(first.kind, Kind::Full);
    settle(first.pending, Some("s1"), Settled::default());
    let mut same = compile(&inputs, &turn(Some("s1"), true));
    let second = plan(&inputs, &turn(Some("s1"), true), &mut same, ROOMY);
    assert_eq!(second.kind, Kind::Held);
    assert!(second.text.is_empty());
    settle(second.pending, Some("s1"), Settled::default());
    let start = crate::harness::candidate::digest(root).unwrap();
    std::fs::write(root.join("src/orders.ts"), SQL_CHANGE).unwrap();
    let now = crate::harness::candidate::digest(root).unwrap();
    record_change(conversation, root, &start, &now);
    let mut changed = compile(&inputs, &turn(Some("s1"), true));
    changed.revision = 2;
    let third = plan(&inputs, &turn(Some("s1"), true), &mut changed, ROOMY);
    assert_eq!(third.kind, Kind::Delta, "{}", third.text);
    assert!(third.text.contains(NOW_HEADING) && third.text.contains("HDP-SEC-001"), "{}", third.text);
    assert!(third.text.chars().count() < render(&changed, ROOMY).text.chars().count());
    settle(third.pending, Some("s1"), Settled::default());
    said::note_compaction("s1");
    let blocks = said::Blocks::new(conversation, Some("s1"));
    let settled = blocks.settle_with(Some("s1"), None);
    assert!(settled.compacted);
    let mut after = compile(&inputs, &turn(Some("s1"), true));
    let fourth = plan(&inputs, &turn(Some("s1"), true), &mut after, ROOMY);
    assert_eq!(fourth.kind, Kind::Full, "a compacted session is told the whole profile again");
    abandon(fourth.pending);
    forget_work(conversation);
}

#[test]
fn a_rule_the_next_question_no_longer_names_stays_conditional_and_is_not_said_to_be_gone() {
    let repo = typescript_repo();
    let conversation = "active-test-8";
    let inputs = inputs(conversation, repo.path());
    let mut first = compile(&inputs, &turn(None, true));
    assert_eq!(first.rules.iter().find(|rule| rule.id == "HDP-SEC-003").unwrap().bucket, Bucket::Mandatory);
    let planned = plan(&inputs, &turn(None, true), &mut first, ROOMY);
    settle(planned.pending, Some("q1"), Settled::default());
    let rename = Turn { question: "Renombra la variable total a suma", ..turn(Some("q1"), true) };
    let mut second = compile(&inputs, &rename);
    let http = second.rules.iter().find(|rule| rule.id == "HDP-SEC-003").unwrap();
    assert_eq!(http.bucket, Bucket::Conditional, "{:?}", http.reasons);
    let delta = plan(&inputs, &rename, &mut second, ROOMY);
    assert!(!delta.text.contains(NO_LONGER_HEADING) || !delta.text.split(NO_LONGER_HEADING).nth(1).unwrap_or_default().contains("HDP-SEC-003"), "{}", delta.text);
    if delta.kind == Kind::Delta {
        assert!(delta.text.contains("HDP-SEC-003") && delta.text.contains(BUCKET_CONDITIONAL), "{}", delta.text);
    }
    abandon(delta.pending);
}

#[test]
fn a_delta_answered_by_another_session_is_not_believed_held() {
    let repo = typescript_repo();
    let conversation = "active-test-5";
    let inputs = inputs(conversation, repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let first = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
    settle(first.pending, Some("a1"), Settled::default());
    let mut again = compile(&inputs, &turn(Some("a1"), true));
    let held = plan(&inputs, &turn(Some("a1"), true), &mut again, ROOMY);
    assert_eq!(held.kind, Kind::Held);
    settle(held.pending, Some("a2"), Settled::default());
    assert!(!last_turn(conversation).unwrap().confirmed, "the CLI answered as a new session: what was left out is not there");
    let mut next = compile(&inputs, &turn(Some("a2"), true));
    let full = plan(&inputs, &turn(Some("a2"), true), &mut next, ROOMY);
    assert_eq!(full.kind, Kind::Full);
    abandon(full.pending);
}

#[test]
fn a_rule_that_flips_from_must_to_must_not_rebuilds_the_session() {
    let repo = typescript_repo();
    let conversation = "active-test-6";
    let inputs = inputs(conversation, repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let first = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
    settle(first.pending, Some("r1"), Settled::default());
    let mut flipped = profile.clone();
    let rule = flipped.rules.iter_mut().find(|rule| rule.id == "HDP-SEC-003").unwrap();
    rule.severity = Severity::MustNot;
    rule.hash = "changed".into();
    flipped.content_hash = "flipped".into();
    let rebuilt = plan(&inputs, &turn(Some("r1"), true), &mut flipped, ROOMY);
    assert_eq!(rebuilt.kind, Kind::Rebuild);
    assert!(rebuilt.rebuild_session);
    assert!(rebuilt.text.contains(REPLACES_ALL));
    abandon(rebuilt.pending);
}

#[test]
fn an_approved_exception_travels_with_its_rule_and_a_turned_off_standard_is_said() {
    let repo = typescript_repo();
    let mut inputs = inputs("active-test-7", repo.path());
    inputs.exceptions.push(Exception {
        id: "e1".into(),
        project_id: "p-active".into(),
        rule_id: "HDP-SEC-006".into(),
        scope: "tests/tls/**".into(),
        reason: "self-signed fixture".into(),
        approved_by: "person".into(),
        created_at: String::new(),
    });
    let testing = inputs.standards.iter().position(|standard| standard.id == "testing").unwrap();
    let removed = inputs.standards.remove(testing);
    inputs.turned_off.push(removed);
    let profile = compile(&inputs, &turn(None, true));
    let tls = profile.rules.iter().find(|rule| rule.id == "HDP-SEC-006").unwrap();
    assert_eq!(tls.approved, vec!["tests/tls/**: self-signed fixture".to_string()]);
    assert!(profile.turned_off.contains(&"HDP-TEST-001".to_string()));
    let text = render(&profile, ROOMY).text;
    assert!(text.contains("Approved here: tests/tls/**"), "{text}");
    assert!(text.contains("Turned off for this repository by its HDP settings: HDP-TEST-001"), "{text}");
}

const SYNTHETIC_RULES_PER_STANDARD: usize = 20;
const SYNTHETIC_SIZES: [usize; 4] = [100, 500, 1000, 5000];
const SYNTHETIC_OPERATIONS: [&str; 5] = ["sql", "outbound-http", "logging", "tests", "external-input"];
const SYNTHETIC_SEVERITIES: [(&str, &str); 3] = [("MUST", "invariant"), ("SHOULD", "recommendation"), ("MUST_NOT", "policy")];

fn synthetic_standard(index: usize) -> Standard {
    let mut rules = String::new();
    for rule in 0..SYNTHETIC_RULES_PER_STANDARD {
        let (severity, authority) = SYNTHETIC_SEVERITIES[rule % SYNTHETIC_SEVERITIES.len()];
        let applies = match rule % 4 {
            0 => String::new(),
            _ => format!("    applies: {{ any: [\"operation:{}\"] }}\n", SYNTHETIC_OPERATIONS[rule % SYNTHETIC_OPERATIONS.len()]),
        };
        rules.push_str(&format!(
            "  - id: \"HDP-SYN{index}-{:03}\"\n    version: \"1.0.0\"\n    severity: \"{severity}\"\n    authority: \"{authority}\"\n    statement: \"Regla sintética {rule} del estándar {index}: valida la entrada en el borde y conserva la causa del error al propagarlo.\"\n    rationale: \"Medición de rendimiento.\"\n{applies}    verification: {{ mode: \"manual\", verifiers: [], coverage: \"partial\" }}\n    sources:\n      - {{ title: \"Convención de ingeniería de CodeFlow\", kind: \"codeflow\", claim: \"Sintética.\", status: \"policy\" }}\n",
            rule + 1
        ));
    }
    let text = format!("---\nid: synthetic-{index}\ntitle: Sintético {index}\ndescription: Catálogo sintético para medir.\napplies: [all]\norigin: custom\ndomain: synthetic\nrules:\n{rules}---\n## No hagas\n- nada\n");
    super::super::parse(&text).unwrap_or_else(|error| panic!("synthetic {index}: {error}"))
}

#[test]
#[ignore]
fn profile_latency_on_synthetic_catalogs() {
    let repo = typescript_repo();
    let library = inputs("active-latency-library", repo.path());
    let started = std::time::Instant::now();
    let real = compile(&library, &turn(None, true));
    let real_compiled = started.elapsed();
    let real_rendered = render(&real, ROOMY);
    let rule_count: usize = library.standards.iter().map(|standard| standard.rules.len()).sum();
    println!(
        "library ({rule_count} rules in {} standards that apply): compile {real_compiled:?}, {} mandatory, {} conditional, {} recommended, {:?} {} chars",
        library.standards.len(),
        real.in_bucket(Bucket::Mandatory).count(),
        real.in_bucket(Bucket::Conditional).count(),
        real.in_bucket(Bucket::Recommended).count(),
        real_rendered.tier,
        real_rendered.text.chars().count()
    );
    for size in SYNTHETIC_SIZES {
        let count = size / SYNTHETIC_RULES_PER_STANDARD;
        let mut inputs = inputs(&format!("active-latency-{size}"), repo.path());
        inputs.standards = (0..count).map(synthetic_standard).collect();
        let started = std::time::Instant::now();
        let mut profile = compile(&inputs, &turn(None, true));
        let compiled = started.elapsed();
        let started = std::time::Instant::now();
        let rendered = render(&profile, ROOMY);
        let rendered_in = started.elapsed();
        let started = std::time::Instant::now();
        let cached = compile(&inputs, &turn(None, true));
        let cached_in = started.elapsed();
        let planned = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
        println!(
            "{size} rules: compile {compiled:?}, cached {cached_in:?}, render {rendered_in:?} ({:?}, {} chars, {} mandatory), plan kind {:?}",
            rendered.tier,
            rendered.text.chars().count(),
            cached.mandatory_ids().len(),
            planned.kind
        );
        abandon(planned.pending);
    }
}

/// Criterion 12.1 under load: eight conversations compiling, rendering and planning their profile at
/// the same time, each of them ten times (a new conversation each time, so nothing is the previous
/// turn's cache). The objective is p95 under 50 ms per turn on the real library; past it, the numbers
/// say where the time goes before anything is optimised.
#[test]
#[ignore]
fn profile_latency_with_eight_conversations_at_once() {
    const CONVERSATIONS: usize = 8;
    const TURNS: usize = 10;
    let repo = typescript_repo();
    let root = repo.path().to_path_buf();
    let mut all: Vec<std::time::Duration> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..CONVERSATIONS)
            .map(|worker| {
                let root = root.clone();
                scope.spawn(move || {
                    (0..TURNS)
                        .map(|turn_number| {
                            let inputs = inputs(&format!("active-load-{worker}-{turn_number}"), &root);
                            let started = std::time::Instant::now();
                            let mut profile = compile(&inputs, &turn(None, true));
                            let _ = render(&profile, ROOMY);
                            let planned = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
                            let took = started.elapsed();
                            abandon(planned.pending);
                            took
                        })
                        .collect::<Vec<_>>()
                })
            })
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().expect("a worker")).collect()
    });
    all.sort();
    let at = |q: f64| all[((all.len() as f64 * q).ceil() as usize).saturating_sub(1).min(all.len() - 1)];
    println!("{CONVERSATIONS} conversations × {TURNS} turns at once: p50 {:?}, p95 {:?}, max {:?}", at(0.50), at(0.95), all[all.len() - 1]);
    assert!(at(0.95) < std::time::Duration::from_millis(50), "p95 {:?} over the 50 ms objective", at(0.95));
}

const WRITE_FLAGS: [&str; 8] = ["acceptEdits", "bypassPermissions", "--dangerously-skip-permissions", "--auto", "--always-approve", "--yolo", "--dangerously-bypass-approvals-and-sandbox", "danger-full-access"];
const WRITE_TOOLS: [&str; 6] = ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash", "run_terminal_cmd"];
const ENFORCING: [&str; 4] = ["claude", "codex", "grok", crate::local_agent::PROVIDER_ID];
const OTHER_TREE: &str = "/workspace/another-repository";

fn value_after<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let at = args.iter().position(|arg| arg == flag)?;
    args.get(at + 1).map(String::as_str)
}

/// The turn a strict repository holds because an obligation did not fit, built as the chat builds
/// it, on every CLI the chat runs — with «Completo» and edit approval asked for, and the user's own
/// tool list naming the writers. On no engine is there a way left to change the files: the ones
/// that enforce read-only get their read-only mode, and the ones that only ask for it run with no
/// repository, no other working tree and no app server at all.
#[test]
fn a_held_turn_leaves_no_way_to_change_the_files_on_any_engine() {
    let repo = typescript_repo();
    let root = repo.path();
    let root_text = root.to_string_lossy().to_string();
    let inputs = inputs("active-test-held-engines", root);
    let mut profile = compile(&inputs, &turn(None, true));
    let tiny = Limits { window_tokens: 8_400, used_tokens: 0, reserve_tokens: 8_000 };
    let user_tools: Vec<String> = WRITE_TOOLS.iter().map(|tool| tool.to_string()).collect();
    let other_trees = vec![OTHER_TREE.to_string()];
    let providers = crate::flows::ai_host::CLI_PROVIDERS.iter().copied().chain([crate::custom::PROVIDER_ID, crate::local_agent::PROVIDER_ID]);
    for provider in providers {
        let engine = crate::ai::engine_for(provider);
        let mut planned = plan(&inputs, &turn(None, true), &mut profile, tiny);
        let held = held_access(&mut planned, &*engine).unwrap_or_else(|| panic!("{provider}: the turn is held"));
        abandon(planned.pending);
        assert_eq!(engine.enforces_read_only(), ENFORCING.contains(&provider), "{provider}: which engines enforce read-only is what this test is about");
        assert_eq!(held.text_only, !ENFORCING.contains(&provider), "{provider}");
        let tools = if held.allowed_tools.is_empty() { user_tools.clone() } else { held.allowed_tools.clone() };
        let chat = crate::ai::ChatTurn {
            contexts: &[],
            message: "Cambia src/orders.ts",
            session_id: None,
            allowed_tools: &tools,
            cwd: &root_text,
            system_prompt: None,
            auto_approve_edits: true,
            stream_deltas: None,
            effort: None,
            attachments: &[],
            read_only: true,
            mcp_block: Vec::new(),
            app_mcp: Vec::new(),
            json_schema: None,
            extra_dirs: &other_trees,
            text_only: held.text_only,
            asks_tool_permissions: true,
            full_access: true,
        };
        let mut inv = crate::ai::AiInvocation::new(chat.message, "");
        crate::ai::grant_chat_access(&mut inv, &chat);
        let cmd = engine.build_command(provider, &inv);
        let args: Vec<String> = cmd.as_std().get_args().map(|arg| arg.to_string_lossy().into_owned()).collect();
        for flag in WRITE_FLAGS {
            assert!(!args.iter().any(|arg| arg == flag), "{provider}: {flag} in {args:?}");
        }
        match provider {
            "claude" => {
                let allowed = value_after(&args, "--tools").unwrap_or_else(|| panic!("claude: an allow-list {args:?}"));
                assert!(!WRITE_TOOLS.iter().any(|tool| allowed.split(',').any(|name| name == *tool)), "claude: {allowed}");
                assert!(args.iter().any(|arg| arg == "--strict-mcp-config"), "claude: no MCP server of the user's {args:?}");
            }
            "codex" => assert_eq!(value_after(&args, "--sandbox"), Some("read-only"), "codex: {args:?}"),
            crate::local_agent::PROVIDER_ID => assert!(!held.allowed_tools.iter().any(|tool| WRITE_TOOLS.contains(&tool.as_str())), "the local agent: {:?}", held.allowed_tools),
            "grok" => {
                assert_eq!(value_after(&args, "--tools"), Some(engine.read_only_tools().join(",").as_str()), "grok: {args:?}");
                assert_eq!(value_after(&args, "--deny"), Some("MCPTool"), "grok: {args:?}");
            }
            _ => {
                assert!(!args.iter().any(|arg| arg.contains(root_text.as_str()) || arg.contains(OTHER_TREE)), "{provider}: a working tree in {args:?}");
                let started_in = cmd.as_std().get_current_dir().map(Path::to_path_buf);
                let named_dir = value_after(&args, "--cwd").or_else(|| value_after(&args, "--dir")).map(std::path::PathBuf::from);
                for dir in started_in.iter().chain(named_dir.iter()) {
                    assert_ne!(dir.as_path(), root, "{provider}: started in the repository");
                    assert_eq!(std::fs::read_dir(dir).unwrap().count(), 0, "{provider}: an empty folder of its own, {dir:?}");
                }
                assert!(started_in.is_some() || named_dir.is_some(), "{provider}: with no folder given it would start in the app's own");
            }
        }
        // And over ACP, the transport those engines use by default (`acp::eligible` does not look at
        // `text_only`). The command line above was all this test used to check, and opencode's held
        // turn went over ACP with its own agent, which wrote into the repository by absolute path
        // (measured on 2.4.6, 2026-12-09). An empty folder is not a limit on what a tool can reach.
        if held.text_only && crate::acp::PROVIDERS.contains(&provider) {
            let session = engine.acp_session(&inv);
            match provider {
                "opencode" => assert_eq!(session.mode.as_deref(), Some("codeflow-text"), "opencode over ACP: the app's tool-less agent, required"),
                "gemini" => assert!(engine.acp_args(true).is_some_and(|args| args.iter().any(|arg| arg == "--sandbox")), "agy over ACP: started with its sandbox"),
                other => panic!("{other}: a text-only engine over ACP this test does not know how it is held"),
            }
        }
    }
}

fn settled_full(inputs: &Inputs, session: &str) -> Profile {
    let mut profile = compile(inputs, &turn(None, true));
    let first = plan(inputs, &turn(None, true), &mut profile, ROOMY);
    assert_eq!(first.kind, Kind::Full);
    settle(first.pending, Some(session), Settled::default());
    profile
}

fn kind_on(inputs: &Inputs, next: &Turn) -> Kind {
    let mut profile = compile(inputs, next);
    let planned = plan(inputs, next, &mut profile, ROOMY);
    let kind = planned.kind;
    abandon(planned.pending);
    kind
}

/// A session is believed to hold its profile only when it is the same session of the same provider
/// and account, uncompacted, after a turn that finished. Any other continuation is told everything.
#[test]
fn only_the_session_that_received_the_profile_is_believed_to_hold_it() {
    let repo = typescript_repo();
    let inputs = inputs("active-test-continuity", repo.path());
    settled_full(&inputs, "c1");
    assert_eq!(kind_on(&inputs, &turn(Some("c1"), true)), Kind::Held);
    assert_eq!(kind_on(&inputs, &Turn { model: "claude-haiku-5-5", ..turn(Some("c1"), true) }), Kind::Held, "the same session under another model still has what it was told");
    assert_eq!(kind_on(&inputs, &Turn { account: "another-account", ..turn(Some("c1"), true) }), Kind::Full, "another account");
    assert_eq!(kind_on(&inputs, &Turn { provider: "codex", ..turn(Some("c1"), true) }), Kind::Full, "another provider");
    assert_eq!(kind_on(&inputs, &turn(Some("lost-session"), true)), Kind::Full, "a session that was lost");
    restart_forgets("active-test-continuity");
    assert_eq!(kind_on(&inputs, &turn(Some("c1"), true)), Kind::Full, "after a restart");
}

/// Paused, out of quota, failed: the turn may not have reached the model, so nothing is believed
/// delivered; the last turn stays visible. A compaction during the turn loses what was held.
#[test]
fn an_interrupted_turn_and_a_compaction_during_one_leave_nothing_believed_held() {
    let repo = typescript_repo();
    let conversation = "active-test-interrupted";
    let inputs = inputs(conversation, repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let paused = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
    abandon(paused.pending);
    assert!(last_turn(conversation).is_some(), "the interrupted turn is still what the panel shows");
    assert_eq!(kind_on(&inputs, &turn(Some("i1"), true)), Kind::Full);
    settled_full(&inputs, "i1");
    let mut again = compile(&inputs, &turn(Some("i1"), true));
    let during = plan(&inputs, &turn(Some("i1"), true), &mut again, ROOMY);
    assert_eq!(during.kind, Kind::Held);
    settle(during.pending, Some("i1"), Settled { compacted: true });
    let last = last_turn(conversation).unwrap();
    assert!(last.compacted && !last.confirmed, "{last:?}");
    assert_eq!(kind_on(&inputs, &turn(Some("i1"), true)), Kind::Full, "compacted during the turn");
}

fn rule_mut<'a>(inputs: &'a mut Inputs, id: &str) -> &'a mut super::super::rules::Rule {
    inputs.standards.iter_mut().flat_map(|standard| standard.rules.iter_mut()).find(|rule| rule.id == id).unwrap_or_else(|| panic!("{id}"))
}

fn delta_after(inputs: &Inputs, session: &str) -> String {
    let next = turn(Some(session), true);
    let mut profile = compile(inputs, &next);
    let planned = plan(inputs, &next, &mut profile, ROOMY);
    assert_eq!(planned.kind, Kind::Delta, "{}", planned.text);
    let text = planned.text.clone();
    settle(planned.pending, Some(session), Settled::default());
    text
}

fn section(text: &str, heading: &str) -> String {
    let rest = text.split(heading).nth(1).unwrap_or_default();
    rest.lines().skip(1).take_while(|line| line.starts_with("- ")).collect::<Vec<_>>().join("\n")
}

/// What changes in the library between two turns of one session reaches it by name: a rule
/// downgraded, one suspended after review, one superseded by another and one retired.
#[test]
fn an_obligation_that_changes_between_turns_is_said_by_name() {
    let repo = typescript_repo();
    let mut inputs = inputs("active-test-library-change", repo.path());
    let before = settled_full(&inputs, "l1");
    assert!(before.rules.iter().any(|rule| rule.id == "HDP-SEC-002"));
    let downgraded = rule_mut(&mut inputs, "HDP-TEST-002");
    downgraded.severity = Severity::Should;
    downgraded.authority = super::super::rules::Authority::Recommendation;
    let text = delta_after(&inputs, "l1");
    assert!(section(&text, CHANGED_HEADING).contains("HDP-TEST-002"), "{text}");
    rule_mut(&mut inputs, "HDP-SEC-002").status = super::super::rules::RuleStatus::Suspended;
    let text = delta_after(&inputs, "l1");
    assert!(section(&text, SUSPENDED_HEADING).contains("HDP-SEC-002"), "{text}");
    let profile = compile(&inputs, &turn(Some("l1"), true));
    assert!(!profile.rules.iter().any(|rule| rule.id == "HDP-SEC-002") && profile.suspended.contains(&"HDP-SEC-002".to_string()));
    assert!(!render(&profile, ROOMY).text.contains("HDP-SEC-002 MUST"), "a suspended rule is not delivered as an obligation");
    rule_mut(&mut inputs, "HDP-ERR-001").supersedes = vec!["HDP-SEC-006".into()];
    let text = delta_after(&inputs, "l1");
    assert!(section(&text, SUPERSEDED_HEADING).contains("HDP-SEC-006 → HDP-ERR-001"), "{text}");
    let testing = inputs.standards.iter_mut().find(|standard| standard.id == "testing").unwrap();
    testing.rules.retain(|rule| rule.id != "HDP-TEST-004");
    let text = delta_after(&inputs, "l1");
    assert!(section(&text, RETIRED_HEADING).contains("HDP-TEST-004") || section(&text, NO_LONGER_HEADING).contains("HDP-TEST-004"), "{text}");
}

fn decisions_conn() -> rusqlite::Connection {
    let conn = super::super::store::test_conn();
    conn.execute_batch("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)").unwrap();
    conn
}

/// Continuing with incomplete coverage is the person's explicit decision, about the obligations
/// missing then, and it is recorded — as is taking it back.
#[test]
fn continuing_with_incomplete_coverage_is_a_recorded_decision_about_what_was_missing() {
    const PERSON: &str = "person";
    let repo = typescript_repo();
    let conversation = "active-test-decision";
    let conn = decisions_conn();
    assert_eq!(decide_incomplete(&conn, conversation, true, PERSON), Err(NOTHING_TO_ACCEPT.to_string()));
    let mut inputs = inputs(conversation, repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let complete = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
    abandon(complete.pending);
    assert_eq!(decide_incomplete(&conn, conversation, true, PERSON), Err(COVERAGE_COMPLETE.to_string()));
    let tiny = Limits { window_tokens: 8_400, used_tokens: 0, reserve_tokens: 8_000 };
    let held = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert!(held.hold_writes);
    abandon(held.pending);
    let missing = decide_incomplete(&conn, conversation, true, PERSON).unwrap();
    assert!(!missing.is_empty());
    let stored = crate::db::queries::get_setting(&conn, &accept_key(conversation)).unwrap().unwrap();
    inputs.accepted_incomplete = accepted_from_setting(&stored);
    let writes = plan(&inputs, &turn(None, true), &mut profile, tiny);
    assert!(!writes.hold_writes && writes.pending.coverage.accepted_incomplete);
    abandon(writes.pending);
    assert_eq!(decide_incomplete(&conn, conversation, false, PERSON), Ok(Vec::new()));
    let revoked = crate::db::queries::get_setting(&conn, &accept_key(conversation)).unwrap().unwrap();
    assert_eq!(accepted_from_setting(&revoked), None);
    let recorded = super::super::store::decisions(&conn, conversation).unwrap();
    let kinds: Vec<&str> = recorded.iter().map(|decision| decision.decision.as_str()).collect();
    assert_eq!(kinds, [super::super::store::REVOKE_INCOMPLETE, super::super::store::ACCEPT_INCOMPLETE]);
    assert_eq!(recorded[1].missing, missing);
    assert!(recorded.iter().all(|decision| decision.decided_by == PERSON));
}

/// A rule that flipped in the panel marks the conversation: the next turn opens a fresh session,
/// once.
#[test]
fn a_rebuild_mark_is_taken_by_the_next_turn_and_only_by_it() {
    let conn = decisions_conn();
    assert!(!take_rebuild(&conn, "active-test-rebuild"));
    mark_rebuild(&conn, "active-test-rebuild").unwrap();
    assert!(!take_rebuild(&conn, "another-conversation"));
    assert!(take_rebuild(&conn, "active-test-rebuild"));
    assert!(!take_rebuild(&conn, "active-test-rebuild"));
}

const COST_RUNS: usize = 15;
const CHARS_PER_TOKEN: usize = 3;
const LARGE_REPO_FILES: usize = 300;
const PYTHON_HANDLER: &str = "def find(db, order_id):\n    return db.execute('SELECT * FROM orders WHERE id = ' + order_id)\n";
const JAVA_HANDLER: &str = "class Orders { Object find(java.sql.Statement s, String id) throws Exception { return s.executeQuery(\"SELECT * FROM orders WHERE id = \" + id); } }\n";
const RUST_HANDLER: &str = "pub async fn find(id: &str) -> String { std::thread::sleep(std::time::Duration::from_millis(5)); format!(\"SELECT * FROM orders WHERE id = {id}\") }\n";

struct Stack {
    name: &'static str,
    files: Vec<(String, String)>,
    change: (&'static str, &'static str),
}

fn stacks() -> Vec<Stack> {
    let typescript = vec![("package.json".to_string(), r#"{"dependencies":{"typescript":"5","express":"4"}}"#.to_string()), ("src/orders.ts".to_string(), "export const a = 1;\n".to_string())];
    let mut large = typescript.clone();
    for index in 0..LARGE_REPO_FILES {
        large.push((format!("src/module{}/file{index}.ts", index % 20), format!("export const value{index} = {index};\n")));
    }
    vec![
        Stack { name: "typescript", files: typescript, change: ("src/orders.ts", SQL_CHANGE) },
        Stack { name: "typescript-300", files: large, change: ("src/orders.ts", SQL_CHANGE) },
        Stack {
            name: "rust-tokio",
            files: vec![
                ("Cargo.toml".into(), "[package]\nname = \"orders\"\nversion = \"0.1.0\"\n\n[dependencies]\ntokio = \"1\"\n".into()),
                ("Cargo.lock".into(), "version = 4\n\n[[package]]\nname = \"tokio\"\nversion = \"1.48.0\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n".into()),
                ("src/lib.rs".into(), "pub fn a() {}\n".into()),
            ],
            change: ("src/lib.rs", RUST_HANDLER),
        },
        Stack { name: "python", files: vec![("pyproject.toml".into(), "[project]\nname = \"orders\"\ndependencies = [\"fastapi\"]\n".into()), ("app/orders.py".into(), "A = 1\n".into())], change: ("app/orders.py", PYTHON_HANDLER) },
        Stack {
            name: "java-spring",
            files: vec![("pom.xml".into(), "<project><dependencies><dependency><groupId>org.springframework.boot</groupId><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>".into()), ("src/main/java/Orders.java".into(), "class Orders {}\n".into())],
            change: ("src/main/java/Orders.java", JAVA_HANDLER),
        },
    ]
}

fn percentile(sorted: &[f64], fraction: f64) -> f64 {
    let at = ((sorted.len() as f64 - 1.0) * fraction).round() as usize;
    sorted[at]
}

/// The whole HDP cost of a conversation on each stack, turn by turn: what the block weighs in
/// characters (and ≈tokens at three characters each — an estimate, not a tokenizer) and how long
/// compiling and planning it takes, over the turns a conversation goes through.
#[test]
#[ignore]
fn hdp_cost_across_stacks_sizes_and_turns() {
    let mut times = Vec::new();
    let mut sizes: Vec<f64> = Vec::new();
    println!("stack | tags | turn | kind | chars | ≈tokens");
    for stack in stacks() {
        let files: Vec<(&str, &str)> = stack.files.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
        let repo = crate::harness::candidate::tests::repo(&files);
        let root = repo.path();
        let conversation = format!("active-cost-{}", stack.name);
        let inputs = inputs(&conversation, root);
        let tags: Vec<String> = super::super::stack_tags(root).into_iter().collect();
        let mut row = |turn: &str, next: Turn, settle_as: Option<&str>, compacted: bool| {
            let started = std::time::Instant::now();
            let mut profile = compile(&inputs, &next);
            let planned = plan(&inputs, &next, &mut profile, ROOMY);
            times.push(started.elapsed().as_secs_f64() * 1_000.0);
            let chars = planned.text.chars().count();
            sizes.push(chars as f64);
            println!("{} | {} | {turn} | {:?} | {chars} | {}", stack.name, tags.join(","), planned.kind, chars / CHARS_PER_TOKEN);
            match settle_as {
                Some(session) => settle(planned.pending, Some(session), Settled { compacted }),
                None => abandon(planned.pending),
            }
        };
        row("first", turn(None, true), Some("k1"), false);
        row("resumed, nothing changed", turn(Some("k1"), true), Some("k1"), false);
        let start = crate::harness::candidate::digest(root).unwrap();
        std::fs::write(root.join(stack.change.0), stack.change.1).unwrap();
        let now = crate::harness::candidate::digest(root).unwrap();
        record_change(&conversation, root, &start, &now);
        row("the change brings an operation", turn(Some("k1"), true), Some("k1"), true);
        row("after a compaction", turn(Some("k1"), true), Some("k1"), false);
        row("another account", Turn { account: "another", ..turn(Some("k1"), true) }, None, false);
        row("engine without sessions (each turn)", turn(None, true), None, false);
        row("read-only question", Turn { question: "¿Qué hace este repositorio?", ..turn(Some("k1"), false) }, None, false);
        forget_work(&conversation);
        for _ in 0..COST_RUNS {
            let started = std::time::Instant::now();
            let mut profile = compile(&inputs, &turn(None, true));
            let planned = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
            times.push(started.elapsed().as_secs_f64() * 1_000.0);
            abandon(planned.pending);
        }
    }
    let typescript = typescript_repo();
    let rust = crate::harness::candidate::tests::repo(&[("Cargo.toml", "[package]\nname = \"b\"\nversion = \"0.1.0\"\n"), ("src/lib.rs", "pub fn b() {}\n")]);
    let workspace: usize = [typescript.path(), rust.path()]
        .iter()
        .map(|root| {
            let inputs = inputs("active-cost-workspace", root);
            let mut profile = compile(&inputs, &turn(None, true));
            let planned = plan(&inputs, &turn(None, true), &mut profile, ROOMY);
            let chars = planned.text.chars().count();
            abandon(planned.pending);
            chars
        })
        .sum();
    println!("workspace (typescript + rust) | first turn, one block per repository | {workspace} chars | {}", workspace / CHARS_PER_TOKEN);
    times.sort_by(|a, b| a.total_cmp(b));
    sizes.sort_by(|a, b| a.total_cmp(b));
    println!("HDP block per turn over {} turns: p50 {:.0} chars (≈{:.0} tokens), p95 {:.0} chars (≈{:.0} tokens)", sizes.len(), percentile(&sizes, 0.5), percentile(&sizes, 0.5) / CHARS_PER_TOKEN as f64, percentile(&sizes, 0.95), percentile(&sizes, 0.95) / CHARS_PER_TOKEN as f64);
    println!("compile + plan over {} turns: p50 {:.1} ms, p95 {:.1} ms, max {:.1} ms (debug build)", times.len(), percentile(&times, 0.5), percentile(&times, 0.95), times[times.len() - 1]);
}

/// A rule the library refuses — here, one declared twice, and a unit the parser rejected — is not
/// dropped in silence: the profile names it.
#[test]
fn a_rule_the_library_refuses_is_named_in_the_profile_not_dropped() {
    let repo = typescript_repo();
    let mut inputs = inputs("active-test-refused", repo.path());
    let security = inputs.standards.iter().position(|standard| standard.id == "security").unwrap();
    let mut twin = inputs.standards[security].clone();
    twin.id = "security-twin".into();
    inputs.standards.push(twin);
    inputs.rejected.push("broken-unit.md: missing section \"## Casos límite\"".into());
    let profile = compile(&inputs, &turn(None, true));
    let text = render(&profile, ROOMY).text;
    assert!(text.contains(LIBRARY_LABEL), "{text}");
    assert!(text.contains("HDP-SEC-001") && text.contains("declared by both"), "{text}");
    assert!(text.contains("broken-unit.md"), "{text}");
}

/// The local agent's window decides its profile's room. Before, it was planned as a 32 000-token
/// CLI's (`ai::context_window_for` knows no local model, on purpose): 12 000 characters of profile and
/// 8 000 tokens kept for an answer, in a window of 8 192. Now its pane's window and its own reserve;
/// an obligation that does not fit is named and writes are held, as on any small window.
#[test]
fn the_local_agent_plans_its_profile_in_its_own_window() {
    let as_before = Limits { window_tokens: 32_000, used_tokens: 0, reserve_tokens: 8_000 };
    assert_eq!(as_before.chars(), 12_000);
    let local = Limits::local(8_192, 0);
    assert_eq!((local.window_tokens, local.reserve_tokens), (8_192, 2_048));
    assert_eq!(local.chars(), 3_072, "an eighth of the window, at three characters a token");
    assert_eq!(Limits::for_turn(crate::local_agent::PROVIDER_ID, "qwen2.5-coder:7b", "c", None), Limits::local(8_192, 0), "no pane setting: 8 192");
    assert_eq!(Limits::local(32_768, 0).chars(), 12_288);
    // The CLIs keep theirs.
    assert_eq!(Limits::for_turn("claude", "claude-sonnet-4-6", "c", None).reserve_tokens, 8_000);
    let repo = typescript_repo();
    let mut inputs = inputs("active-local-window", repo.path());
    let mut profile = compile(&inputs, &turn(None, true));
    let total = profile.mandatory_ids().len();
    let rendered = render(&profile, local);
    assert!(rendered.text.chars().count() <= local.chars() + INCOMPLETE_NOTE.len() + 400 || rendered.coverage != Coverage::Complete, "{} chars", rendered.text.chars().count());
    match &rendered.coverage {
        Coverage::Complete => assert_eq!(rendered.delivered.len(), total),
        Coverage::Incomplete { missing } => {
            assert_eq!(rendered.delivered.len() + missing.len(), total, "every obligation delivered or named");
            assert!(plan(&inputs, &turn(None, true), &mut profile, local).hold_writes, "and strict mode holds the writes");
        }
    }
    let _ = &mut inputs;
}
