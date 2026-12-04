//! Conformance with HDP on its own: its example project (`tests/fixtures/hdp_scheduling`, copied
//! from HDP's `fixtures/scheduling`) gets the same verdict, policy by policy, from this engine as
//! from `hdp verify`. The expected lines below are what `hdp verify TASK-0001 --json` printed on
//! 2026-12-03 for the same three states of the project: as it is, with its protected acceptance test
//! edited, and with one more TODO than its legacy debt allows. Its checks run TypeScript with Node,
//! so the test needs a Node that strips types (22.6 or later); without one it says so and passes.

#![cfg(test)]

use std::path::Path;

use super::candidate::{self, Scratch};
use super::verify::{self, Report};

const HDP_CLEAN: &str = "passed | G0-PROFILE=passed, SCOPE-001=passed, TECH-DEPS=not-applicable, TEST-004=passed, unit=passed, architecture=passed, lint-debt=passed, mutation=passed, DONE-001=passed";
const HDP_PROTECTED: &str = "failed | G0-PROFILE=passed, SCOPE-001=failed, TECH-DEPS=not-applicable, TEST-004=failed, unit=passed, architecture=passed, lint-debt=passed, mutation=passed, DONE-001=passed";
const HDP_DEBT: &str = "failed | G0-PROFILE=passed, SCOPE-001=passed, TECH-DEPS=not-applicable, TEST-004=passed, unit=passed, architecture=passed, lint-debt=failed, mutation=passed, DONE-001=passed";

fn node_strips_types() -> bool {
    std::process::Command::new("node")
        .arg("--version")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|v| v.trim().trim_start_matches('v').split('.').next().and_then(|m| m.parse::<u32>().ok()))
        .is_some_and(|major| major >= 23)
}

fn copy_fixture() -> Scratch {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/hdp_scheduling");
    let dir = Scratch::new("hdp-conformance").unwrap();
    fn copy(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap().flatten() {
            let target = to.join(entry.file_name());
            if entry.file_type().unwrap().is_dir() {
                copy(&entry.path(), &target);
            } else {
                std::fs::copy(entry.path(), target).unwrap();
            }
        }
    }
    copy(&source, dir.path());
    candidate::tests::commit_all_initial(dir.path());
    dir
}

fn line(report: &Report) -> String {
    let results: Vec<String> = report.results.iter().map(|r| format!("{}={}", r.policy, r.status)).collect();
    format!("{} | {}", report.status, results.join(", "))
}

struct NoDeps(std::sync::Mutex<std::collections::BTreeMap<String, f64>>);

impl verify::Support for NoDeps {
    fn baseline(&self, p: &str, c: &str, k: &str, d: &str) -> Option<f64> {
        self.0.lock().unwrap().get(&format!("{p}{c}{k}{d}")).copied()
    }
    fn set_baseline(&self, p: &str, c: &str, k: &str, d: &str, m: f64) {
        self.0.lock().unwrap().insert(format!("{p}{c}{k}{d}"), m);
    }
    fn dependencies(&self, _: &verify::RepositoryInput, _: &[String], _: &Path) -> Option<verify::PolicyResult> {
        None
    }
}

#[tokio::test]
async fn hdps_example_gets_hdps_verdicts() {
    if !node_strips_types() {
        eprintln!("skipped: the fixture's checks need Node 23 or later");
        return;
    }
    let dir = copy_fixture();
    let root = dir.path();
    let profile = std::fs::read_to_string(root.join(super::files::PROFILE_PATH)).unwrap();
    let digest = super::sha256(profile.as_bytes());
    let spec = super::files::parse_spec(&std::fs::read_to_string(root.join("spec.yaml")).unwrap(), "spec.yaml").unwrap();
    let files = candidate::list_files(root).unwrap();
    let globs = spec.protected_paths["scheduling"].clone();
    let input = verify::Input {
        risk: spec.risk.clone().unwrap(),
        acceptance: spec.acceptance.clone(),
        runner: None,
        repositories: vec![verify::RepositoryInput {
            id: "scheduling".into(),
            project_id: "scheduling".into(),
            root: root.to_path_buf(),
            writable: true,
            verified: true,
            allowed_paths: spec.scope.allowed_paths.get("scheduling").cloned(),
            approved: Some((digest.clone(), profile.clone())),
            current_profile_digest: Some(digest),
            oracle: candidate::oracle(root, &files, &globs),
            protected_globs: globs,
            baseline_commit: candidate::head(root).unwrap(),
        }],
    };
    let support = NoDeps(Default::default());

    let clean = verify::verify(&input, &support).await;
    assert_eq!(line(&clean), HDP_CLEAN, "{:#?}", clean.results);
    let mutation = clean.results.iter().find(|r| r.policy == "mutation").unwrap();
    assert_eq!((mutation.metrics["mutants"], mutation.metrics["killed"]), (3.0, 3.0));

    let accept = root.join("tests/acceptance/interval.spec.ts");
    let original = std::fs::read_to_string(&accept).unwrap();
    std::fs::write(&accept, format!("{original}// weakened\n")).unwrap();
    assert_eq!(line(&verify::verify(&input, &support).await), HDP_PROTECTED);
    std::fs::write(&accept, original).unwrap();

    let domain = root.join("src/domain/interval.ts");
    let original = std::fs::read_to_string(&domain).unwrap();
    std::fs::write(&domain, format!("{original}// TODO third\n")).unwrap();
    assert_eq!(line(&verify::verify(&input, &support).await), HDP_DEBT);
}
