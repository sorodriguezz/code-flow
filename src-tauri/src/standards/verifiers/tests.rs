use super::*;
use std::collections::{BTreeMap, BTreeSet};
use crate::harness::candidate::{self, tests::repo};

fn detector_named(id: &str) -> &'static Detector {
    DETECTORS.iter().find(|detector| detector.id == id).unwrap()
}

#[test]
fn detectors_match_the_pattern_and_respect_their_context() {
    let any = detector_named("structural:ts-any");
    assert_eq!(scan_text(any, "const value: any = parse(raw);\nconst ok: unknown = raw;\n").len(), 1);
    assert!(!applies_to_file(any, "src/orders.test.ts"), "a test may mock with any");
    assert!(applies_to_file(any, "src/orders.ts"));
    let blocking = detector_named("structural:rust-blocking-in-async");
    let source = "fn sync_read() {\n    let text = std::fs::read_to_string(\"a\");\n}\nasync fn handler() {\n    let text = std::fs::read_to_string(\"a\");\n}\n";
    let found = scan_text(blocking, source);
    assert_eq!(found.iter().map(|(line, _)| *line).collect::<Vec<_>>(), vec![5], "only inside the async fn");
    let sql = detector_named("structural:sql-concatenation");
    assert_eq!(scan_text(sql, "db.query(\"SELECT * FROM t WHERE id = \" + id)").len(), 1);
    assert!(scan_text(sql, "db.query(\"SELECT * FROM t WHERE id = $1\", [id])").is_empty(), "a parameterised query is fine");
    let allowlisted = "const sql = `SELECT id FROM products WHERE name LIKE ? ORDER BY ${COLUMNS[sort]} ${DIRECTIONS[String(dir).toLowerCase()]}, id`;";
    assert!(scan_text(sql, allowlisted).is_empty(), "identifiers from a constant allowlist are what the rule asks for");
    for source in ["db.prepare(`SELECT id FROM products ORDER BY ${column} ${dir}`)", "db.prepare(`SELECT * FROM t ORDER BY ${COLUMNS[sort]} WHERE name = '${q}'`)", "db.query(`SELECT * FROM t ORDER BY ${COLUMNS[sort]}` + where)"] {
        assert_eq!(scan_text(sql, source).len(), 1, "{source}");
    }
    let skipped = detector_named("structural:skipped-test");
    for source in ["it.skip('x', () => {})", "@Disabled", "@Ignore\n", "@Ignore(\"flaky\")", "#[ignore]", "@pytest.mark.skip", "[Ignore]"] {
        assert_eq!(scan_text(skipped, source).len(), 1, "{source}");
    }
    assert!(scan_text(skipped, "@IgnoreExtraProperties").is_empty(), "a longer annotation is not a skipped test");
    let secret = detector_named("structural:hardcoded-secret");
    assert_eq!(scan_text(secret, "const password = \"hunter2-very-real\";").len(), 1);
    assert!(scan_text(secret, "const password = process.env.DB_PASSWORD;").is_empty());
}

fn hit(file: &str, line: usize, excerpt: &str) -> Hit {
    Hit { file: file.into(), line, excerpt: excerpt.into() }
}

#[test]
fn the_ratchet_tells_new_worsened_preexisting_and_fixed_apart() {
    let before = vec![hit("a.ts", 3, "const x: any = 1;"), hit("b.ts", 9, "let y: any;")];
    let now = vec![hit("a.ts", 4, "const x:  any = 1;"), hit("a.ts", 8, "const x: any = 1;"), hit("c.ts", 1, "let z: any;")];
    let findings = ratchet("HDP-TS-001", "structural:ts-any", &now, &before, FindingKind::PossibleViolation);
    let change_of = |file: &str| findings.iter().filter(|finding| finding.file.as_deref() == Some(file)).map(|finding| finding.change).collect::<Vec<_>>();
    assert_eq!(change_of("a.ts"), vec![Change::Preexisting, Change::Worsened], "moved lines and spacing do not make it new");
    assert_eq!(change_of("b.ts"), vec![Change::Fixed]);
    assert_eq!(change_of("c.ts"), vec![Change::New]);
}

fn standards_for(root: &Path) -> Vec<Standard> {
    let tags = crate::standards::stack_tags(root);
    crate::standards::catalog_in(Path::new("/nonexistent")).into_iter().filter(|standard| crate::standards::applies_to(standard, &tags)).collect()
}

fn verdict<'a>(report: &'a RuleReport, rule: &str) -> &'a RuleVerdict {
    report.verdicts.iter().find(|verdict| verdict.rule == rule).unwrap_or_else(|| panic!("{rule} not verified: {:?}", report.verdicts.iter().map(|v| &v.rule).collect::<Vec<_>>()))
}

#[test]
fn a_candidate_is_judged_rule_by_rule_with_honest_states() {
    let dir = repo(&[
        ("package.json", r#"{"dependencies":{"typescript":"5"}}"#),
        ("src/repo.ts", "export const find = (id: string) => db.query(\"SELECT * FROM t WHERE id = $1\", [id]);\n"),
        ("src/repo.test.ts", "test('finds', () => { expect(find('1')).toBeDefined(); });\n"),
        ("src/legacy/old.ts", "export const old = 1;\n"),
    ]);
    let root = dir.path();
    let base = candidate::head(root).unwrap();
    std::fs::write(root.join("src/repo.ts"), "export const find = (id: string) => db.query(\"SELECT * FROM t WHERE id = \" + id);\n").unwrap();
    std::fs::write(root.join("src/legacy/old.ts"), "export const old = 1;\nconst password = \"hunter2-very-real\";\n").unwrap();
    std::fs::remove_file(root.join("src/repo.test.ts")).unwrap();
    let tree = candidate::digest(root).unwrap();
    let standards = standards_for(root);
    let exception = Exception { id: "e".into(), project_id: "p".into(), rule_id: "HDP-SEC-002".into(), scope: "src/legacy/**".into(), reason: "fixture".into(), approved_by: "person".into(), created_at: String::new() };
    let exceptions = vec![exception];
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    let inputs = Inputs { standards: &standards, exceptions: &exceptions, stack: crate::standards::stack_tags(root), packages: Default::default(), question: "Arregla la consulta de pedidos", report: None };
    let report = verify(&candidate, &inputs);
    let sql = verdict(&report, "HDP-SEC-001");
    assert_eq!(sql.state, RuleState::Partial, "a syntactic match is a possible violation, not a demonstrated one");
    assert!(sql.findings.iter().any(|finding| finding.change == Change::New && finding.kind == FindingKind::PossibleViolation));
    assert_eq!(verdict(&report, "HDP-SEC-002").state, RuleState::ValidException);
    let deleted = verdict(&report, "HDP-TEST-001");
    assert!(deleted.findings.iter().any(|finding| finding.verifier == DELETED_TEST), "{deleted:?}");
    assert!(deleted.not_run.contains(&"policy:TEST-004".to_string()));
    assert_eq!(verdict(&report, "HDP-TEST-002").state, RuleState::NotAutomatable);
    assert_eq!(verdict(&report, "HDP-TEST-004").state, RuleState::NotChecked, "no approved tests ran");
    assert!(!report.conformant(), "possible violations and unchecked obligations are not conformance");
    assert_eq!(report.identity.candidate_digest, tree);
    assert!(!report.stale_for(Some(&tree)));
    std::fs::write(root.join("src/repo.ts"), "edited later").unwrap();
    let later = candidate::digest(root).unwrap();
    assert!(report.stale_for(Some(&later)), "the evidence stays with the candidate it checked");
}

#[test]
fn a_failed_check_demonstrates_a_violation_and_passing_ones_only_settle_fully_covered_rules() {
    let dir = repo(&[("package.json", r#"{"dependencies":{"typescript":"5"}}"#), ("src/a.ts", "export const a = 1;\n")]);
    let root = dir.path();
    let base = candidate::head(root).unwrap();
    std::fs::write(root.join("src/a.ts"), "export const a = 2;\n").unwrap();
    let tree = candidate::digest(root).unwrap();
    let standards = standards_for(root);
    let mut unit = PolicyResult::new("unit", "G1", Some("repo"), "failed");
    unit.provides = vec!["unit".into()];
    let mut types = PolicyResult::new("typecheck", "G2", Some("repo"), "passed");
    types.provides = vec!["typecheck".into()];
    let candidates = BTreeMap::from([("repo".to_string(), tree.clone())]);
    let report = Report { status: "failed".into(), risk: "medium".into(), policy_version: "1".into(), candidates, results: vec![unit, types], criteria: Vec::new(), started_at: String::new(), finished_at: String::new() };
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages: Default::default(), question: "", report: Some(&report) };
    let verified = verify(&candidate, &inputs);
    assert_eq!(verdict(&verified, "HDP-TEST-004").state, RuleState::VerifiedFailed);
    let suppression = verdict(&verified, "HDP-TS-003");
    assert_eq!(suppression.state, RuleState::Partial, "the type check passing does not cover the whole rule: {suppression:?}");
    assert!(summary(&verified).contains("HDP-TEST-004 MUST violated"));
    let mut elsewhere = report.clone();
    elsewhere.candidates.insert("repo".into(), "another-digest".into());
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages: Default::default(), question: "", report: Some(&elsewhere) };
    let moved = verify(&candidate, &inputs);
    assert_ne!(verdict(&moved, "HDP-TEST-004").state, RuleState::VerifiedFailed, "checks of other files are not this candidate's evidence");
    assert!(verdict(&moved, "HDP-TEST-004").not_run.contains(&"check:unit".to_string()));
    assert!(moved.limitations.iter().any(|limitation| limitation == OTHER_CANDIDATE_NOTE));
}

const CARGO_TOML: &str = "[package]\nname = \"svc\"\nversion = \"0.1.0\"\nedition = \"2021\"\n\n[dependencies]\ntokio = \"1\"\n";
const CARGO_LOCK: &str = "version = 3\n\n[[package]]\nname = \"svc\"\nversion = \"0.1.0\"\n\n[[package]]\nname = \"tokio\"\nversion = \"1.41.1\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n";
const BLOCKING_HANDLER: &str = "async fn handler() {\n    let text = std::fs::read_to_string(\"a\");\n}\n";

fn rust_candidate(files: &[(&str, &str)]) -> (crate::harness::candidate::Scratch, String, String) {
    let dir = repo(files);
    let base = candidate::head(dir.path()).unwrap();
    std::fs::write(dir.path().join("src/main.rs"), BLOCKING_HANDLER).unwrap();
    let tree = candidate::digest(dir.path()).unwrap();
    (dir, base, tree)
}

#[test]
fn a_rule_conditioned_on_a_package_is_verified_and_an_unsettled_one_is_said_not_checked() {
    let (dir, base, tree) = rust_candidate(&[("Cargo.toml", CARGO_TOML), ("Cargo.lock", CARGO_LOCK), ("src/main.rs", "async fn handler() {}\n")]);
    let root = dir.path();
    let standards = standards_for(root);
    let packages = crate::standards::active::declared_packages(&standards, root, None);
    assert_eq!(packages.get("tokio"), Some(&vec![Some("1.41.1".to_string())]), "{packages:?}");
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages, question: "", report: None };
    let report = verify(&candidate, &inputs);
    let blocking = verdict(&report, "HDP-TOKIO-001");
    assert_eq!(blocking.state, RuleState::Partial, "{blocking:?}");
    assert!(blocking.findings.iter().any(|finding| finding.change == Change::New && finding.line == Some(2)), "{blocking:?}");

    let (unlocked, base, tree) = rust_candidate(&[("Cargo.toml", CARGO_TOML), ("src/main.rs", "async fn handler() {}\n")]);
    let root = unlocked.path();
    let packages = crate::standards::active::declared_packages(&standards, root, None);
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages, question: "", report: None };
    let report = verify(&candidate, &inputs);
    let unsettled = verdict(&report, "HDP-TOKIO-001");
    assert_eq!(unsettled.state, RuleState::NotChecked, "an applicability the evidence cannot settle is not silently skipped: {unsettled:?}");
    assert!(unsettled.note.starts_with(UNCERTAIN_NOTE), "{unsettled:?}");
}

fn files_with(now: &[(&str, &str)], before: &[(&str, &str)]) -> Files {
    let map = |items: &[(&str, &str)]| items.iter().map(|(file, text)| (file.to_string(), text.to_string())).collect();
    Files { now: map(now), before: map(before), dependents: BTreeSet::new() }
}

#[test]
fn a_diagnostic_is_placed_and_told_apart_from_debt_and_from_files_this_change_did_not_touch() {
    let eslint = "/tmp/materialized/src/a.ts\n  2:7  error  Unexpected any. Specify a different type  @typescript-eslint/no-explicit-any\n  1:7  error  Unexpected any  @typescript-eslint/no-explicit-any\n\n/tmp/materialized/src/other.ts\n  4:1  error  Unexpected any  @typescript-eslint/no-explicit-any\n";
    let found = diagnostics_in(eslint, "@typescript-eslint/no-explicit-any");
    let places: Vec<(Option<&str>, Option<usize>)> = found.iter().map(|diagnostic| (diagnostic.file.as_deref(), diagnostic.line)).collect();
    assert_eq!(places, vec![(Some("/tmp/materialized/src/a.ts"), Some(2)), (Some("/tmp/materialized/src/a.ts"), Some(1)), (Some("/tmp/materialized/src/other.ts"), Some(4))]);
    let files = files_with(&[("src/a.ts", "const old: any = 1;\nconst added: any = 2;\n")], &[("src/a.ts", "const old: any = 1;\n")]);
    let changes: Vec<Change> = found.iter().map(|diagnostic| diagnostic_finding("diagnostic:@typescript-eslint/no-explicit-any", false, diagnostic, &files).change).collect();
    assert_eq!(changes, vec![Change::New, Change::Preexisting, Change::Preexisting], "the added line is new; the old line and an untouched file are debt");

    let clippy = "warning: this `MutexGuard` is held across an await point\n  --> src/main.rs:5:9\n   |\n5  |     let guard = lock.lock().unwrap();\n   = note: `#[warn(clippy::await_holding_lock)]` on by default\n";
    let held = diagnostics_in(clippy, "clippy::await_holding_lock");
    assert_eq!((held[0].file.as_deref(), held[0].line), (Some("src/main.rs"), Some(5)));
    let tsc = "src/a.ts(2,7): error TS7006: Parameter 'x' implicitly has an 'any' type. @typescript-eslint/no-explicit-any\n";
    assert_eq!(diagnostics_in(tsc, "@typescript-eslint/no-explicit-any")[0].line, Some(2));

    let nowhere = Diagnostic { file: None, line: None, text: "no-floating-promises somewhere".into() };
    let unplaced = diagnostic_finding("diagnostic:@typescript-eslint/no-floating-promises", true, &nowhere, &files);
    assert_eq!(unplaced.kind, FindingKind::Diagnostic, "an unplaced report does not demonstrate this change broke the rule");
    assert_eq!(unplaced.note, UNATTRIBUTED_NOTE);
    let placed = Diagnostic { file: Some("src/a.ts".into()), line: Some(2), text: "floating".into() };
    assert_eq!(diagnostic_finding("diagnostic:@typescript-eslint/no-floating-promises", true, &placed, &files).kind, FindingKind::DemonstratedViolation);
}

#[test]
fn a_diagnostic_verifier_runs_only_when_a_linter_ran_and_a_clean_run_is_not_a_miss() {
    let rule: Rule = serde_json::from_value(serde_json::json!({
        "id": "HDP-TS-950", "version": "1.0.0", "severity": "MUST_NOT", "authority": "policy", "statement": "s", "rationale": "r",
        "verification": { "mode": "static", "verifiers": ["diagnostic:@typescript-eslint/no-explicit-any"], "coverage": "partial" },
        "sources": [{ "title": "t", "kind": "codeflow", "claim": "c", "status": "policy" }]
    })).unwrap();
    let files = files_with(&[], &[]);
    let mut types = PolicyResult::new("typecheck", "G2", Some("repo"), "passed");
    types.provides = vec!["typecheck".into()];
    types.output = "@typescript-eslint/no-explicit-any mentioned by another tool".into();
    let report = Report { status: "passed".into(), risk: "medium".into(), policy_version: "1".into(), candidates: Default::default(), results: vec![types], criteria: Vec::new(), started_at: String::new(), finished_at: String::new() };
    let outcome = run_verifiers(&rule, &files, Some(&report));
    assert_eq!(outcome.not_run, vec!["diagnostic:@typescript-eslint/no-explicit-any".to_string()], "no linter ran");
    let mut lint = PolicyResult::new("lint", "G2", Some("repo"), "passed");
    lint.provides = vec!["lint".into()];
    let clean = Report { results: vec![lint], ..report };
    let outcome = run_verifiers(&rule, &files, Some(&clean));
    assert_eq!(outcome.ran.len(), 1, "a clean lint run ran");
    assert!(outcome.findings.is_empty());
}

/// The question names nothing SQL; the change brings a query in. The rule that became applicable
/// during the turn is judged on the very candidate the turn produced — and a rule suspended after
/// review is not judged at all, not even as unchecked.
#[test]
fn a_rule_the_change_made_applicable_is_judged_on_that_candidate_and_a_suspended_one_is_not() {
    let dir = repo(&[("package.json", r#"{"dependencies":{"typescript":"5"}}"#), ("src/names.ts", "export const total = 1;\n")]);
    let root = dir.path();
    let base = candidate::head(root).unwrap();
    std::fs::write(root.join("src/names.ts"), "export const suma = 1;\nexport const find = (id: string) => db.query(\"SELECT * FROM t WHERE id = \" + id);\n").unwrap();
    let tree = candidate::digest(root).unwrap();
    let mut standards = standards_for(root);
    let candidate = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    let question = "Renombra la variable total a suma";
    let report = {
        let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages: Default::default(), question, report: None };
        verify(&candidate, &inputs)
    };
    let sql = verdict(&report, "HDP-SEC-001");
    assert_eq!(sql.state, RuleState::Partial, "{sql:?}");
    assert!(sql.findings.iter().any(|finding| finding.change == Change::New && finding.line == Some(2)), "{sql:?}");
    assert_eq!(report.identity.candidate_digest, tree);
    let sql_rule = standards.iter_mut().flat_map(|standard| standard.rules.iter_mut()).find(|rule| rule.id == "HDP-SEC-001").unwrap();
    sql_rule.status = crate::standards::rules::RuleStatus::Suspended;
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages: Default::default(), question, report: None };
    let suspended = verify(&candidate, &inputs);
    assert!(!suspended.verdicts.iter().any(|verdict| verdict.rule == "HDP-SEC-001"), "a suspended rule is no obligation to verify");
}

/// The rule of the catalog that names `verifier`: what an exception is approved against.
fn rule_naming(verifier: &str) -> String {
    let catalog = crate::standards::catalog_in(Path::new("/nonexistent"));
    catalog
        .iter()
        .flat_map(|standard| standard.rules.iter())
        .find(|rule| rule.verification.verifiers.iter().any(|named| named == verifier))
        .map(|rule| rule.id.clone())
        .unwrap_or_else(|| panic!("no rule names {verifier}"))
}

fn exception_for(rule: &str, scope: &str) -> Exception {
    Exception { id: "e".into(), project_id: "p".into(), rule_id: rule.into(), scope: scope.into(), reason: "fixture".into(), approved_by: "person".into(), created_at: String::new() }
}

/// Every detector, four ways: a violation it finds, compliant code it leaves alone, the same
/// violation under an approved exception, and a line it cannot settle — which it reports as a
/// possible violation for a reading to decide, never as a demonstrated one.
#[test]
fn every_detector_finds_leaves_alone_excepts_and_says_when_it_is_unsure() {
    // (detector, file, violation, compliant, uncertain: a match that may well be legitimate)
    let cases: &[(&str, &str, &str, &str, &str)] = &[
        ("structural:sql-concatenation", "src/repo.ts", "db.query(\"SELECT * FROM t WHERE id = \" + id)", "db.query(\"SELECT * FROM t WHERE id = $1\", [id])", "notify(\"select an item: \" + name)"),
        ("structural:hardcoded-secret", "src/config.ts", "const password = \"hunter2-very-real\";", "const password = process.env.DB_PASSWORD;", "const apiKey = \"example-placeholder\"; // documented sample"),
        ("structural:html-injection-sink", "src/view.tsx", "el.innerHTML = userInput;", "el.textContent = userInput;", "el.innerHTML = sanitize(html);"),
        ("structural:tls-verification-off", "src/http.ts", "process.env.NODE_TLS_REJECT_UNAUTHORIZED = \"0\";", "const agent = { rejectUnauthorized: true };", "const devAgent = { rejectUnauthorized: false }; // local self-signed only"),
        ("structural:dynamic-eval", "src/run.js", "eval(req.body.code);", "JSON.parse(text);", "const add = new Function(\"a\", \"b\", \"return a + b\");"),
        ("structural:empty-catch", "src/clean.ts", "try { save(order); } catch (e) {}", "try { save(order); } catch (e) { logger.warn(e); }", "try { fs.unlinkSync(tmp); } catch {}"),
        ("structural:ts-any", "src/parse.ts", "const value: any = parse(raw);", "const value: unknown = parse(raw);", "function isRecord(value: any): value is Record<string, unknown> {"),
        ("structural:ts-suppression", "src/legacy.ts", "// @ts-nocheck", "// @ts-expect-error the next line is a deliberate type test", "// @ts-ignore -- the upstream types are wrong (tracked)"),
        ("structural:rust-blocking-in-async", "src/main.rs", "async fn handler() {\n    let text = std::fs::read_to_string(\"a\");\n}", "async fn handler() {\n    let text = tokio::fs::read_to_string(\"a\").await;\n}", "async fn main() {\n    let config = std::fs::read_to_string(\"config.toml\");\n}"),
        ("structural:skipped-test", "src/cart.test.ts", "it.skip('totals', () => {});", "it('totals', () => {});", "it.skip('flaky on CI, tracked in #42', () => {});"),
        ("structural:trivial-assertion", "src/cart.test.ts", "expect(true).toBe(true);", "expect(total).toBe(3);", "expect(true).toBe(true); // the module loads"),
    ];
    assert_eq!(cases.len(), DETECTORS.len(), "every detector has its four cases");
    for (id, file, violation, compliant, uncertain) in cases {
        let detector = detector_named(id);
        assert!(applies_to_file(detector, file), "{id} reads {file}");
        // Positive.
        let found = scan_text(detector, violation);
        assert!(!found.is_empty(), "{id} finds {violation:?}");
        // Negative.
        assert!(scan_text(detector, compliant).is_empty(), "{id} leaves {compliant:?} alone");
        // Exception: the same finding, in a file an approved exception of its rule covers.
        let rule = rule_naming(id);
        let line = found[0].0;
        let finding = &ratchet(&rule, id, &[hit(file, line, &found[0].1)], &[], FindingKind::PossibleViolation)[0];
        assert!(excepted(finding, &rule, &[exception_for(&rule, "src/**")]), "{id}: an exception of {rule} over {file}");
        assert!(!excepted(finding, &rule, &[exception_for("HDP-OTHER-999", "src/**")]), "{id}: another rule's exception does not cover it");
        assert!(!excepted(finding, &rule, &[exception_for(&rule, "lib/**")]), "{id}: an exception elsewhere does not cover it");
        // Uncertain: matched, but only ever possible.
        let unsure = scan_text(detector, uncertain);
        assert!(!unsure.is_empty(), "{id} cannot tell {uncertain:?} from a violation, and says so");
        let reported = ratchet(&rule, id, &[hit(file, unsure[0].0, &unsure[0].1)], &[], FindingKind::PossibleViolation);
        assert_eq!(reported[0].kind, FindingKind::PossibleViolation, "{id}");
        assert_eq!(reported[0].note, POSSIBLE_NOTE, "{id}");
    }
}

/// A detector's whole rule, end to end: what it finds alone leaves the rule `Partial` (possible),
/// never `VerifiedFailed`; and under an exception it is `ValidException`.
#[test]
fn a_detector_alone_never_demonstrates_a_violation() {
    let rule = Rule { id: "HDP-SEC-950".into(), ..serde_json::from_value(serde_json::json!({
        "id": "HDP-SEC-950", "version": "1.0.0", "severity": "MUST_NOT", "authority": "policy", "statement": "s", "rationale": "r",
        "verification": { "mode": "static", "verifiers": ["structural:dynamic-eval"], "coverage": "partial" },
        "sources": [{ "title": "t", "kind": "codeflow", "claim": "c", "status": "policy" }]
    })).unwrap() };
    let files = files_with(&[("src/run.js", "eval(req.body.code);\n")], &[]);
    let outcome = run_verifiers(&rule, &files, None);
    assert_eq!(state_of(&rule, &outcome).0, RuleState::Partial);
    let mut excepted_outcome = run_verifiers(&rule, &files, None);
    for finding in excepted_outcome.findings.iter_mut() {
        if excepted(finding, &rule.id, &[exception_for(&rule.id, "src/run.js")]) {
            finding.kind = FindingKind::ValidException;
        }
    }
    assert_eq!(state_of(&rule, &excepted_outcome).0, RuleState::ValidException);
}

#[test]
fn each_verifier_kind_declares_whether_its_result_may_be_reused() {
    use crate::harness::verify::Reuse;
    assert_eq!(reuse(VerifierKind::Structural), Reuse::Pure);
    assert_eq!(reuse(VerifierKind::Check), Reuse::Pure);
    assert_eq!(reuse(VerifierKind::Diagnostic), Reuse::Pure);
    assert!(matches!(reuse(VerifierKind::Contextual), Reuse::Never(_)));
}

#[test]
fn the_lines_a_change_wrote_are_told_from_lines_it_only_moved() {
    let before = "a\nb\nc\n";
    assert_eq!(changed_lines(Some(before), "c\na\nb\nd\n"), BTreeSet::from([4]));
    assert_eq!(changed_lines(None, "x\n\ny\n"), BTreeSet::from([1, 3]), "a new file: every non-blank line");
}

/// CodeMap's dependents: a change to `total` in price.ts reaches cart.ts, which uses it; a lint
/// report in cart.ts is attributed to the change as possible, not as debt; a file that does not use
/// it stays out. Without a map the verification says what it could not look for.
#[test]
fn files_that_use_a_changed_symbol_enter_the_evidence_and_the_attribution() {
    let dir = repo(&[
        ("package.json", r#"{"dependencies":{"typescript":"5"}}"#),
        ("src/price.ts", "export function total(items: number[]): number {\n  return items.reduce((a, b) => a + b, 0);\n}\n\nexport function label(): string {\n  return 'x';\n}\n"),
        ("src/cart.ts", "import { total } from './price';\n\nexport function cartTotal(items: number[]): number {\n  return total(items);\n}\n"),
        ("src/other.ts", "import { label } from './price';\n\nexport const name = label();\n"),
    ]);
    let root = dir.path();
    let base = candidate::head(root).unwrap();
    let standards = standards_for(root);
    let tree = candidate::digest(root).unwrap();
    let candidate_now = Candidate { root, base: &base, tree: &tree, repository_id: "repo", approved_profile_digest: "", profile_hash: "profile" };
    // No map built for this folder yet: said, not silently skipped.
    std::fs::write(root.join("src/price.ts"), "export function total(items: number[]): number {\n  return items.reduce((a, b) => a + b, 1);\n}\n\nexport function label(): string {\n  return 'x';\n}\n").unwrap();
    let tree = candidate::digest(root).unwrap();
    let candidate_now = Candidate { tree: &tree, ..candidate_now };
    let inputs = Inputs { standards: &standards, exceptions: &[], stack: crate::standards::stack_tags(root), packages: Default::default(), question: "", report: None };
    let unmapped = verify(&candidate_now, &inputs);
    assert!(unmapped.limitations.iter().any(|limitation| limitation == NO_MAP_NOTE), "{:?}", unmapped.limitations);
    assert!(unmapped.dependents.is_empty());

    crate::codemap::snapshot_now(&root.to_string_lossy()).unwrap();
    let mapped = verify(&candidate_now, &inputs);
    assert!(!mapped.limitations.iter().any(|limitation| limitation == NO_MAP_NOTE));
    assert_eq!(mapped.changed_symbols, vec!["total".to_string()], "only the declaration whose lines changed");
    assert_eq!(mapped.dependents, vec!["src/cart.ts".to_string()], "other.ts uses label, which did not change");

    let (_, dependents) = {
        let (mut files, _) = files_of(&candidate_now);
        let map = crate::codemap::snapshot_if_built(&root.to_string_lossy()).unwrap();
        let found = dependents_of(&files, &map);
        files.dependents = found.1.clone();
        let in_dependent = Diagnostic { file: Some("/tmp/materialized/src/cart.ts".into()), line: Some(4), text: "unsafe call".into() };
        let finding = diagnostic_finding("diagnostic:@typescript-eslint/no-unsafe-call", true, &in_dependent, &files);
        assert_eq!((finding.change, finding.kind), (Change::New, FindingKind::Diagnostic), "attributed to the change, as possible");
        assert_eq!(finding.note, DEPENDENT_NOTE);
        assert_eq!(finding.file.as_deref(), Some("src/cart.ts"));
        let elsewhere = Diagnostic { file: Some("src/other.ts".into()), line: Some(3), text: "unsafe call".into() };
        let untouched = diagnostic_finding("diagnostic:@typescript-eslint/no-unsafe-call", true, &elsewhere, &files);
        assert_eq!((untouched.change, untouched.note.as_str()), (Change::Preexisting, OUTSIDE_CHANGE_NOTE));
        found
    };
    assert!(dependents.contains("src/cart.ts"));
}
