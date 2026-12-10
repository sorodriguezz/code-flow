//! HDP retrieval laboratory: which knowledge unit does each method deliver for a request, against the
//! units that should be delivered. No model that writes code and no external quota: the only model
//! is the local embedder Knowledge Engine already uses.
//!
//! `dump_features` writes one row per (case, unit) with what each method sees, so a decision rule can
//! be chosen on the `dev` and `tune` sets and then read once on `held-out` and `frozen`.
//!
//! ```text
//! CODEFLOW_HDP_FEATURES=/tmp/hdp-features.tsv cargo test --lib hdp_retrieval::dump_features -- --ignored --nocapture
//! ```

use crate::knowledge::embed::{cosine, Space};
use crate::standards::matching::{words, Index};
use crate::standards::selection::fits;

use super::hdp_lab::retrieval_cases;

fn card(standard: &crate::standards::Standard) -> String {
    let invariant = standard.unit.as_ref().map(|unit| unit.invariant.as_str()).unwrap_or_default();
    format!("{}. {}\n{}", standard.title, standard.description, invariant)
}

fn card_with_signals(standard: &crate::standards::Standard) -> String {
    let signals = standard.unit.as_ref().map(|unit| unit.signals.iter().flatten().cloned().collect::<Vec<_>>().join(", ")).unwrap_or_default();
    format!("{}\n{}", card(standard), signals)
}

fn section_text(standard: &crate::standards::Standard, name: &str) -> String {
    let text = crate::standards::selection::sections(&standard.body, &[name]);
    let own = format!("## {name}");
    let body = text.strip_prefix(&own).unwrap_or(&text);
    format!("{}. {}", standard.title, body.trim())
}

#[tokio::test]
#[ignore]
async fn dump_features() {
    let _stop = crate::localai::embedder::StopOnDrop;
    let Some(out) = std::env::var("CODEFLOW_HDP_FEATURES").ok().filter(|v| !v.is_empty()) else { return };
    let cases = retrieval_cases();
    let catalog = crate::standards::catalog();
    let units: Vec<&crate::standards::Standard> = catalog.iter().filter(|standard| standard.unit.is_some()).collect();
    let index = Index::new(units.iter().map(|standard| words(&card_with_signals(standard))).collect());
    let space = Space::configured(None, "http://127.0.0.1:11434").expect("the bundled embedding model is installed");
    let cards: Vec<String> = units.iter().map(|standard| card(standard)).collect();
    let signal_cards: Vec<String> = units.iter().map(|standard| card_with_signals(standard)).collect();
    let card_vectors = space.embed_documents(&cards).await.expect("card vectors");
    let signal_vectors = space.embed_documents(&signal_cards).await.expect("signal card vectors");
    let problems: Vec<String> = units.iter().map(|standard| section_text(standard, "Problema")).collect();
    let applies: Vec<String> = units.iter().map(|standard| section_text(standard, "Aplica")).collect();
    let problem_vectors = space.embed_documents(&problems).await.expect("problem vectors");
    let apply_vectors = space.embed_documents(&applies).await.expect("apply vectors");
    let mut rows = vec!["set\tcase\tunit\texpected\tallowed\tstrict\tstrict_score\tcoverage\tsem_card\tsem_signals\tsem_problem\tsem_applies".to_string()];
    let started = std::time::Instant::now();
    for case in &cases {
        let query_vector = space.embed_query(&case.query).await.expect("query vector");
        let asked = words(&case.query);
        let found = fits(&case.standards, &case.query);
        for (position, standard) in units.iter().enumerate() {
            let fit = found.iter().find(|fit| fit.standard.id == standard.id);
            let strict = fit.is_some_and(|fit| fit.applicable());
            let score = fit.map_or(0, |fit| fit.score());
            rows.push(format!(
                "{}\t{}\t{}\t{}\t{}\t{}\t{}\t{:.4}\t{:.4}\t{:.4}\t{:.4}\t{:.4}",
                case.set, case.id, standard.id, u8::from(case.expected.contains(&standard.id)), u8::from(case.allowed.contains(&standard.id)),
                u8::from(strict), score, index.coverage(position, &asked), cosine(&query_vector, &card_vectors[position]), cosine(&query_vector, &signal_vectors[position]), cosine(&query_vector, &problem_vectors[position]), cosine(&query_vector, &apply_vectors[position])
            ));
        }
    }
    eprintln!("{} cases × {} units, queries embedded in {:.1}s", cases.len(), units.len(), started.elapsed().as_secs_f64());
    std::fs::write(&out, rows.join("\n")).expect("features file");
}

#[derive(Default, Clone)]
struct Tally {
    tp: usize,
    fp: usize,
    fn_: usize,
    controls: usize,
    fired: usize,
    chars: usize,
    cases: usize,
    millis: u128,
}

impl Tally {
    fn add(&mut self, expected: &[String], delivered: &[String], chars: usize, millis: u128) {
        let hits = delivered.iter().filter(|id| expected.contains(id)).count();
        self.tp += hits;
        self.fp += delivered.len() - hits;
        self.fn_ += expected.iter().filter(|id| !delivered.contains(id)).count();
        if expected.is_empty() {
            self.controls += 1;
            self.fired += usize::from(!delivered.is_empty());
        }
        self.chars += chars;
        self.cases += 1;
        self.millis += millis;
    }

    fn line(&self) -> String {
        let precision = if self.tp + self.fp == 0 { 0.0 } else { self.tp as f64 / (self.tp + self.fp) as f64 };
        let recall = if self.tp + self.fn_ == 0 { 0.0 } else { self.tp as f64 / (self.tp + self.fn_) as f64 };
        format!(
            "precision {:>3.0}% ({}/{})  recall {:>3.0}% ({}/{})  controls fired {}/{}  ≈{} tokens/case  {} ms/case",
            precision * 100.0, self.tp, self.tp + self.fp, recall * 100.0, self.tp, self.tp + self.fn_, self.fired, self.controls,
            self.chars / 4 / self.cases.max(1), self.millis / self.cases.max(1) as u128
        )
    }
}

/// Two `dev` cases the hybrid selection misses and that nobody tunes for: `api-additive-fields` loses to
/// `boundary-validation-parse-dont-validate` by 0.54 against 0.52, and `profile-single-flight` scores 0.39,
/// under the 0.50 floor. They stay as known regressions: `methods` reports what each delivers, so a change
/// in either direction is seen, and a threshold moved only to flip them is a result nobody can trust.
const KNOWN_MISSES: &[&str] = &["api-additive-fields", "profile-single-flight"];

/// The production paths, per set: by signals alone (what runs with no embedder) and by signals plus
/// meaning (`select_scored`). Expected units that do not exist in the catalog are left out of recall.
///
/// ```text
/// cargo test --lib hdp_retrieval::methods -- --ignored --nocapture
/// ```
#[tokio::test]
#[ignore]
async fn methods() {
    let _stop = crate::localai::embedder::StopOnDrop;
    use crate::standards::selection::{select_scored, semantic_for, Detail};
    let cases = retrieval_cases();
    let catalog: std::collections::BTreeSet<String> = crate::standards::catalog().into_iter().map(|standard| standard.id).collect();
    let mut table: std::collections::BTreeMap<(String, &str), Tally> = std::collections::BTreeMap::new();
    let mut unreachable = 0;
    let mut known: Vec<String> = Vec::new();
    let cold = std::time::Instant::now();
    let mut attempts = 0;
    while attempts < 20 {
        attempts += 1;
        let first = cases.first().expect("cases");
        if semantic_for(None, None, first.standards.clone(), first.query.clone()).await.is_some() {
            break;
        }
    }
    println!("cold start: the embedder answered after {attempts} question(s), {:.1}s (each gives up at the 2.5s budget and selects by signals)", cold.elapsed().as_secs_f64());
    for case in &cases {
        let expected: Vec<String> = case.expected.iter().filter(|id| catalog.contains(*id)).cloned().collect();
        unreachable += case.expected.len() - expected.len();
        let started = std::time::Instant::now();
        let by_signals = select_scored(&case.standards, &case.root, &case.query, Some(&case.path), Detail::Invariant, None);
        let signals_ms = started.elapsed().as_millis();
        table.entry((case.set.clone(), "signals")).or_default().add(&expected, &by_signals.ids, by_signals.text.len(), signals_ms);
        let started = std::time::Instant::now();
        let semantic = semantic_for(None, None, case.standards.clone(), case.query.clone()).await;
        let by_meaning = select_scored(&case.standards, &case.root, &case.query, Some(&case.path), Detail::Invariant, semantic.as_ref());
        let meaning_ms = started.elapsed().as_millis();
        assert!(by_meaning.semantic, "the embedder answered");
        table.entry((case.set.clone(), "hybrid")).or_default().add(&expected, &by_meaning.ids, by_meaning.text.len(), meaning_ms);
        if KNOWN_MISSES.contains(&case.id.as_str()) {
            let found = expected.iter().all(|id| by_meaning.ids.contains(id));
            known.push(format!("known regression {}: expected {expected:?}, delivered {:?} — {}", case.id, by_meaning.ids, if found { "FOUND (re-read the corpus before celebrating)" } else { "still missed" }));
        }
    }
    println!("expected units that are not in the catalog (left out of recall): {unreachable}");
    for ((set, method), tally) in &table {
        println!("{set:<9} {method:<8} {}", tally.line());
    }
    for line in &known {
        println!("{line}");
    }
    crate::localai::embedder::shutdown().await;
}

const REPEATS: usize = 20;
const HOT_ROUNDS: usize = 3;
const EMBEDDER_PROCESS: &str = "llama-server";
const MEGABYTE: f64 = 1_048_576.0;

fn percentile(sorted: &[f64], fraction: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let index = ((sorted.len() as f64 - 1.0) * fraction).round() as usize;
    sorted[index]
}

fn summary(label: &str, mut values: Vec<f64>, unit: &str) -> String {
    values.sort_by(|a, b| a.total_cmp(b));
    format!("{label:<46} n={:<4} p50 {:>8.1} {unit}  p95 {:>8.1} {unit}  max {:>8.1} {unit}", values.len(), percentile(&values, 0.5), percentile(&values, 0.95), values.last().copied().unwrap_or(0.0))
}

fn embedder_processes() -> Vec<(u32, Option<u32>, f64)> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};
    let mut system = crate::sysload::new_system();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_memory());
    system
        .processes()
        .values()
        .filter(|process| process.name().to_string_lossy().contains(EMBEDDER_PROCESS))
        .map(|process| (process.pid().as_u32(), process.parent().map(|parent| parent.as_u32()), process.memory() as f64 / MEGABYTE))
        .collect()
}

fn own_memory_mb() -> f64 {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate};
    let mut system = crate::sysload::new_system();
    let pid = sysinfo::Pid::from_u32(std::process::id());
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), true, ProcessRefreshKind::nothing().with_memory());
    system.process(pid).map_or(0.0, |process| process.memory() as f64 / MEGABYTE)
}

/// What retrieval costs, with no model that writes code: the deterministic selection, the hybrid one
/// with the embedder warm, a cold start (server and card vectors), a restart after the embedder's own
/// idle shutdown (server only), and the memory the embedder holds. A turn that finds no embedder in
/// time selects by signals, so every `None` below is a turn that paid the 2.5 s budget for nothing.
///
/// ```text
/// cargo test --lib hdp_retrieval::latency -- --ignored --nocapture
/// ```
#[tokio::test]
#[ignore]
async fn latency() {
    let _stop = crate::localai::embedder::StopOnDrop;
    use crate::standards::selection::{forget_cards, select_scored, semantic_for, Detail};
    let cases = retrieval_cases();
    let first = cases.first().expect("cases");
    let mut deterministic = Vec::new();
    for case in &cases {
        for _ in 0..REPEATS {
            let started = std::time::Instant::now();
            let guidance = select_scored(&case.standards, &case.root, &case.query, Some(&case.path), Detail::Invariant, None);
            deterministic.push(started.elapsed().as_secs_f64() * 1e6);
            std::hint::black_box(guidance);
        }
    }
    println!("{}", summary("deterministic selection (signals only)", deterministic, "µs"));

    let others_before = embedder_processes();
    println!("embedder processes before this run: {} ({:.0} MB held by them)", others_before.len(), others_before.iter().map(|p| p.2).sum::<f64>());

    for (label, keep_cards) in [("cold start (server + card vectors)", false), ("restart after idle shutdown (server only)", true)] {
        crate::localai::embedder::shutdown().await;
        if !keep_cards {
            forget_cards();
        }
        let started = std::time::Instant::now();
        let mut turns_on_fallback = 0;
        let mut waited_for_nothing = 0.0;
        loop {
            let turn = std::time::Instant::now();
            let answer = semantic_for(None, None, first.standards.clone(), first.query.clone()).await;
            if answer.is_some() {
                break;
            }
            turns_on_fallback += 1;
            waited_for_nothing += turn.elapsed().as_secs_f64();
            assert!(turns_on_fallback < 40, "the embedder never answered");
        }
        println!("{label}: first semantic answer after {:.1}s; {turns_on_fallback} turn(s) fell back to signals, {waited_for_nothing:.1}s of waiting spent on them", started.elapsed().as_secs_f64());
    }

    let (mut semantic_ms, mut hybrid_ms, mut fallbacks) = (Vec::new(), Vec::new(), 0usize);
    for _ in 0..HOT_ROUNDS {
        for case in &cases {
            let started = std::time::Instant::now();
            let semantic = semantic_for(None, None, case.standards.clone(), case.query.clone()).await;
            semantic_ms.push(started.elapsed().as_secs_f64() * 1e3);
            fallbacks += usize::from(semantic.is_none());
            let guidance = select_scored(&case.standards, &case.root, &case.query, Some(&case.path), Detail::Invariant, semantic.as_ref());
            hybrid_ms.push(started.elapsed().as_secs_f64() * 1e3);
            std::hint::black_box(guidance);
        }
    }
    println!("{}", summary("warm: embed the question (what a turn waits)", semantic_ms, "ms"));
    println!("{}", summary("warm: embed + select (hybrid, end to end)", hybrid_ms, "ms"));
    println!("warm fallbacks: {fallbacks} of {} turns", cases.len() * HOT_ROUNDS);

    let mine = std::process::id();
    let held = embedder_processes();
    for (pid, parent, megabytes) in &held {
        let owner = if *parent == Some(mine) { "this run" } else { "another process" };
        println!("embedder pid {pid} ({owner}) holds {megabytes:.0} MB");
    }
    println!("this test process holds {:.0} MB; the embedder is a separate process on unified memory, so its Metal buffers are in the same figure (no separate GPU pool on Apple silicon)", own_memory_mb());
    crate::localai::embedder::shutdown().await;
}
