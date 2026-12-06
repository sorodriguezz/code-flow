//! Which test runner a repository has, the command that runs a few of its files, and the file a
//! case's test was written to.
//!
//! Three runners are known here — Playwright, Vitest and Jest — because a case becomes a test
//! through one of them. A repository that tests another way (pytest, `go test`, JUnit…) is told so
//! by name ([`Detected::other`]): its cases can still be written down and marked by hand, and
//! nothing pretends to run what this cannot run.
//!
//! The reading of a repository ([`snapshot`]) is kept apart from what is concluded from it
//! ([`detect`]), so the conclusions are tested without a disk.

use std::collections::BTreeMap;
use std::path::Path;

use serde::Serialize;

use super::kind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum RunnerKind {
    Playwright,
    Vitest,
    Jest,
}

impl RunnerKind {
    pub fn label(self) -> &'static str {
        match self {
            RunnerKind::Playwright => "Playwright",
            RunnerKind::Vitest => "Vitest",
            RunnerKind::Jest => "Jest",
        }
    }
}

/// A runner found in one package of the repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Runner {
    pub kind: RunnerKind,
    /// The folder of the `package.json` that has it, relative to the repository; empty for its root.
    pub cwd: String,
    /// How the package runs its binaries: `npx`, `pnpm exec`, `yarn` or `bunx`.
    pub exec: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detected {
    pub runners: Vec<Runner>,
    /// What else the repository tests with, by name — said plainly where no runner above was found.
    pub other: Vec<String>,
}

/// One folder with a `package.json`: the manifest's text and the names of the files beside it.
#[derive(Debug, Clone, Default)]
pub struct Package {
    pub dir: String,
    pub manifest: String,
    pub files: Vec<String>,
}

/// What was read off a repository to decide how it tests.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub packages: Vec<Package>,
    /// The names of the files at the repository's root.
    pub root_files: Vec<String>,
}

/// How a package's binaries are run, from the lockfile beside it — or at the root, for a
/// workspace whose packages share one.
fn exec_of(files: &[String], root_files: &[String]) -> &'static str {
    let by = |names: &[String]| {
        let has = |name: &str| names.iter().any(|file| file == name);
        if has("pnpm-lock.yaml") {
            Some("pnpm exec")
        } else if has("yarn.lock") {
            Some("yarn")
        } else if has("bun.lockb") || has("bun.lock") {
            Some("bunx")
        } else if has("package-lock.json") {
            Some("npx")
        } else {
            None
        }
    };
    by(files).or_else(|| by(root_files)).unwrap_or("npx")
}

fn has_config(files: &[String], stem: &str) -> bool {
    files.iter().any(|file| file.strip_prefix(stem).is_some_and(|rest| matches!(rest, ".ts" | ".js" | ".mjs" | ".cjs" | ".mts" | ".cts" | ".json")))
}

/// The runners of a repository, and what it uses instead when it has none of them.
pub fn detect(snapshot: &Snapshot) -> Detected {
    let mut runners = Vec::new();
    let mut other: Vec<String> = Vec::new();
    let mut note = |name: &str| {
        if !other.iter().any(|seen| seen == name) {
            other.push(name.to_string());
        }
    };
    for package in &snapshot.packages {
        let manifest: serde_json::Value = serde_json::from_str(&package.manifest).unwrap_or_default();
        let depends = |name: &str| ["dependencies", "devDependencies", "optionalDependencies"].iter().any(|section| manifest.get(section).and_then(|deps| deps.get(name)).is_some());
        let test_script = manifest.get("scripts").and_then(|scripts| scripts.get("test")).and_then(|script| script.as_str()).unwrap_or_default();
        let exec = exec_of(&package.files, &snapshot.root_files).to_string();
        let mut found = |kind: RunnerKind| runners.push(Runner { kind, cwd: package.dir.clone(), exec: exec.clone() });
        if depends("@playwright/test") || (depends("playwright") && has_config(&package.files, "playwright.config")) {
            found(RunnerKind::Playwright);
        }
        if depends("vitest") {
            found(RunnerKind::Vitest);
        }
        if depends("jest") || has_config(&package.files, "jest.config") || manifest.get("jest").is_some() {
            found(RunnerKind::Jest);
        }
        for (dependency, name) in [("mocha", "Mocha"), ("cypress", "Cypress"), ("jasmine", "Jasmine"), ("jasmine-core", "Jasmine"), ("karma", "Karma"), ("ava", "AVA"), ("@web/test-runner", "Web Test Runner"), ("react-scripts", "react-scripts test")] {
            if depends(dependency) {
                note(name);
            }
        }
        if test_script.contains("node --test") {
            note("node --test");
        }
        if test_script.contains("bun test") {
            note("bun test");
        }
    }
    let at_root = |name: &str| snapshot.root_files.iter().any(|file| file == name);
    let ends = |suffix: &str| snapshot.root_files.iter().any(|file| file.ends_with(suffix));
    if at_root("pyproject.toml") || at_root("pytest.ini") || at_root("setup.py") || at_root("tox.ini") || at_root("requirements.txt") {
        note("Python (pytest / unittest)");
    }
    if at_root("go.mod") {
        note("Go (go test)");
    }
    if at_root("Cargo.toml") {
        note("Rust (cargo test)");
    }
    if at_root("pom.xml") {
        note("Maven (JUnit)");
    }
    if at_root("build.gradle") || at_root("build.gradle.kts") {
        note("Gradle (JUnit)");
    }
    if ends(".sln") || ends(".csproj") {
        note(".NET (dotnet test)");
    }
    if at_root("Gemfile") {
        note("Ruby (RSpec / Minitest)");
    }
    if at_root("composer.json") {
        note("PHP (PHPUnit)");
    }
    // The root's runner first, then the packages by path: the order they are offered in.
    runners.sort_by(|a, b| (a.cwd.as_str(), a.kind).cmp(&(b.cwd.as_str(), b.kind)));
    Detected { runners, other }
}

/// The runners a case of `kind` may run with, most fitting first: a browser journey is
/// Playwright's; a unit or an integration test is Vitest's or Jest's. A manual case has none.
fn fitting(case_kind: &str) -> &'static [RunnerKind] {
    match case_kind {
        kind::E2E => &[RunnerKind::Playwright],
        kind::UNIT | kind::INTEGRATION => &[RunnerKind::Vitest, RunnerKind::Jest],
        _ => &[],
    }
}

fn inside(cwd: &str, path: &str) -> bool {
    cwd.is_empty() || path.strip_prefix(cwd).is_some_and(|rest| rest.starts_with('/'))
}

impl Detected {
    /// The runner for a case of `case_kind` — the one whose package holds `path` when the test is
    /// already written (the innermost such package), else the first that fits the kind. `None`
    /// when the repository has no runner for that kind of case.
    pub fn runner_for(&self, case_kind: &str, path: &str) -> Option<&Runner> {
        for wanted in fitting(case_kind) {
            let of_kind = self.runners.iter().filter(|runner| runner.kind == *wanted);
            let pick = if path.is_empty() { of_kind.min_by_key(|runner| runner.cwd.len()) } else { of_kind.filter(|runner| inside(&runner.cwd, path)).max_by_key(|runner| runner.cwd.len()) };
            if pick.is_some() {
                return pick;
            }
        }
        None
    }

    /// The names of the runners found, once each.
    pub fn labels(&self) -> Vec<&'static str> {
        let mut seen: Vec<&'static str> = Vec::new();
        for runner in &self.runners {
            if !seen.contains(&runner.kind.label()) {
                seen.push(runner.kind.label());
            }
        }
        seen
    }
}

/// Whether `path` can be written inside double quotes on a command line — `sh` and PowerShell
/// alike — and stays inside the repository: relative, no `..`, none of the characters either
/// shell reads specially there.
pub fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && !path.starts_with('/')
        && !path.contains(':')
        && !path.split('/').any(|part| part == ".." || part.is_empty())
        && !path.chars().any(|c| c.is_control() || matches!(c, '"' | '$' | '`' | '\\' | '%' | '\'' | ';' | '&' | '|' | '<' | '>' | '\n'))
}

/// The command that runs `files` (relative to the repository) with `runner`, from its package's
/// folder. Each runner is limited to those files in its own way: Vitest takes them as filters,
/// Jest as exact paths, Playwright as patterns — where what a pattern reads specially is replaced
/// by `.`, which matches it.
pub fn command(runner: &Runner, files: &[&str]) -> Result<String, String> {
    if files.is_empty() {
        return Err("no test file to run".into());
    }
    let mut quoted = Vec::with_capacity(files.len());
    for file in files {
        let file = file.trim();
        if !safe_path(file) {
            return Err(format!("«{file}» is not a path a test can be run by"));
        }
        if !inside(&runner.cwd, file) {
            return Err(format!("«{file}» is outside the package that has {}", runner.kind.label()));
        }
        let relative = if runner.cwd.is_empty() { file } else { &file[runner.cwd.len() + 1..] };
        let relative = match runner.kind {
            RunnerKind::Playwright => relative.chars().map(|c| if matches!(c, '[' | ']' | '(' | ')' | '+' | '*' | '?' | '^' | '{' | '}') { '.' } else { c }).collect(),
            _ => relative.to_string(),
        };
        quoted.push(format!("\"{relative}\""));
    }
    let files = quoted.join(" ");
    Ok(match runner.kind {
        RunnerKind::Playwright => format!("{} playwright test {files} --reporter=line", runner.exec),
        RunnerKind::Vitest => format!("{} vitest run {files}", runner.exec),
        RunnerKind::Jest => format!("{} jest --runTestsByPath {files}", runner.exec),
    })
}

// ---------------------------------------------------------------------------- the file of a case

/// The mark a case's test file carries, so the file is found wherever the repository's
/// conventions put it: the first eight characters of the case's id.
pub fn marker(case_id: &str) -> String {
    let short: String = case_id.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect();
    format!("codeflow:case={short}")
}

/// Whether a file is one a JavaScript or TypeScript runner would take for a test: named
/// `*.test.*`, `*.spec.*` or `*.e2e.*`, or kept in a folder of tests.
pub fn is_test_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    let Some((stem, extension)) = name.rsplit_once('.') else { return false };
    if !matches!(extension, "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts") {
        return false;
    }
    let named = [".test", ".spec", ".e2e", ".cy"].iter().any(|suffix| stem.ends_with(suffix));
    let lower = path.to_ascii_lowercase();
    named || lower.split('/').rev().skip(1).any(|folder| matches!(folder, "tests" | "test" | "__tests__" | "e2e" | "playwright" | "specs" | "spec"))
}

/// The markers of `wanted` that `text` carries.
pub fn markers_in<'a>(text: &str, wanted: &'a [String]) -> Vec<&'a str> {
    wanted.iter().filter(|marker| text.contains(marker.as_str())).map(String::as_str).collect()
}

const SKIPPED_FOLDERS: [&str; 14] = ["node_modules", "dist", "build", "out", "target", "coverage", "vendor", "playwright-report", "test-results", "storybook-static", "venv", "__pycache__", "tmp", "bin"];
/// A test file larger than this is not one a chat just wrote.
const MAX_TEST_FILE: u64 = 400_000;
/// How many folders a search for a case's file opens before it gives up.
const MAX_FOLDERS: usize = 6_000;

fn skipped(name: &str) -> bool {
    name.starts_with('.') || SKIPPED_FOLDERS.contains(&name)
}

/// Finds the test files that carry `markers` under `root`: marker → the file's path, relative to
/// `root`. Dependencies, build output and hidden folders are not opened.
pub fn locate(root: &Path, markers: &[String]) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    if markers.is_empty() {
        return found;
    }
    let mut pending = vec![root.to_path_buf()];
    let mut opened = 0;
    while let Some(dir) = pending.pop() {
        opened += 1;
        if opened > MAX_FOLDERS || found.len() == markers.len() {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                if !skipped(&name) {
                    pending.push(entry.path());
                }
                continue;
            }
            let path = entry.path();
            let Ok(relative) = path.strip_prefix(root) else { continue };
            let relative = relative.to_string_lossy().replace('\\', "/");
            if !kind.is_file() || !is_test_file(&relative) || entry.metadata().map(|meta| meta.len() > MAX_TEST_FILE).unwrap_or(true) {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            for marker in markers_in(&text, markers) {
                found.entry(marker.to_string()).or_insert_with(|| relative.clone());
            }
        }
    }
    found
}

/// How many packages of a repository are read: a monorepo with more keeps its first ones.
const MAX_PACKAGES: usize = 40;

fn names_in(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir).map(|entries| entries.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file())).map(|entry| entry.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default()
}

fn folders_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| entries.flatten().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir())).map(|entry| entry.file_name().to_string_lossy().to_string()).filter(|name| !skipped(name)).collect())
        .unwrap_or_default();
    names.sort();
    names
}

/// Reads what [`detect`] needs: the root's file names, and every `package.json` at the root or up
/// to two folders down (`apps/web`, `packages/ui`), dependencies and build output left out.
pub fn snapshot(root: &Path) -> Snapshot {
    let mut packages = Vec::new();
    let mut read = |dir: String| {
        let folder = if dir.is_empty() { root.to_path_buf() } else { root.join(&dir) };
        if packages.len() >= MAX_PACKAGES {
            return;
        }
        if let Ok(manifest) = std::fs::read_to_string(folder.join("package.json")) {
            packages.push(Package { dir, manifest, files: names_in(&folder) });
        }
    };
    read(String::new());
    for first in folders_in(root) {
        read(first.clone());
        for second in folders_in(&root.join(&first)) {
            read(format!("{first}/{second}"));
        }
    }
    Snapshot { packages, root_files: names_in(root) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(dir: &str, manifest: &str, files: &[&str]) -> Package {
        Package { dir: dir.into(), manifest: manifest.into(), files: files.iter().map(|f| f.to_string()).collect() }
    }

    fn root(files: &[&str]) -> Vec<String> {
        files.iter().map(|f| f.to_string()).collect()
    }

    #[test]
    fn the_three_runners_are_found_where_their_package_is() {
        let found = detect(&Snapshot {
            packages: vec![
                package("", r#"{"devDependencies":{"vitest":"^3.0.0","@playwright/test":"^1.50.0"}}"#, &["package.json", "pnpm-lock.yaml", "playwright.config.ts"]),
                package("apps/api", r#"{"devDependencies":{"jest":"^29"},"scripts":{"test":"jest"}}"#, &["package.json"]),
                package("packages/ui", r#"{"jest":{"testEnvironment":"jsdom"}}"#, &["package.json", "yarn.lock"]),
            ],
            root_files: root(&["package.json", "pnpm-lock.yaml"]),
        });
        let seen: Vec<(RunnerKind, &str, &str)> = found.runners.iter().map(|r| (r.kind, r.cwd.as_str(), r.exec.as_str())).collect();
        assert_eq!(
            seen,
            [
                (RunnerKind::Playwright, "", "pnpm exec"),
                (RunnerKind::Vitest, "", "pnpm exec"),
                // The root's lockfile answers for a package with none; its own wins when it has one.
                (RunnerKind::Jest, "apps/api", "pnpm exec"),
                (RunnerKind::Jest, "packages/ui", "yarn"),
            ]
        );
        assert_eq!(found.labels(), ["Playwright", "Vitest", "Jest"]);
        assert!(found.other.is_empty());
    }

    #[test]
    fn a_repository_that_tests_another_way_is_named_not_guessed() {
        let python = detect(&Snapshot { packages: vec![], root_files: root(&["pyproject.toml", "README.md"]) });
        assert!(python.runners.is_empty());
        assert_eq!(python.other, ["Python (pytest / unittest)"]);

        let mocha = detect(&Snapshot { packages: vec![package("", r#"{"devDependencies":{"mocha":"^10","cypress":"^13"},"scripts":{"test":"mocha"}}"#, &["package.json"])], root_files: root(&["package.json", "go.mod"]) });
        assert!(mocha.runners.is_empty());
        assert_eq!(mocha.other, ["Mocha", "Cypress", "Go (go test)"]);

        // Playwright the library, with no test configuration, is a scraper — not a test runner.
        let scraper = detect(&Snapshot { packages: vec![package("", r#"{"dependencies":{"playwright":"^1.50.0"}}"#, &["package.json"])], root_files: root(&["package.json"]) });
        assert!(scraper.runners.is_empty() && scraper.other.is_empty());
        // A manifest that does not parse is a package with nothing in it.
        assert_eq!(detect(&Snapshot { packages: vec![package("", "{", &[])], root_files: vec![] }), Detected::default());
    }

    #[test]
    fn a_case_runs_with_the_runner_that_fits_its_kind_and_holds_its_file() {
        let found = detect(&Snapshot {
            packages: vec![
                package("", r#"{"devDependencies":{"@playwright/test":"1"}}"#, &["package.json"]),
                package("apps/web", r#"{"devDependencies":{"vitest":"3","jest":"29"}}"#, &["package.json"]),
                package("apps/api", r#"{"devDependencies":{"jest":"29"}}"#, &["package.json"]),
            ],
            root_files: root(&["package.json", "package-lock.json"]),
        });
        let pick = |kind: &str, path: &str| found.runner_for(kind, path).map(|r| (r.kind, r.cwd.clone()));
        assert_eq!(pick(kind::E2E, "e2e/pedidos.spec.ts"), Some((RunnerKind::Playwright, String::new())));
        // Vitest before Jest where a package has both; Jest where it is the only one.
        assert_eq!(pick(kind::UNIT, "apps/web/src/orders.test.ts"), Some((RunnerKind::Vitest, "apps/web".into())));
        assert_eq!(pick(kind::INTEGRATION, "apps/api/test/orders.test.ts"), Some((RunnerKind::Jest, "apps/api".into())));
        // A folder that only starts with the same letters is another package's.
        assert_eq!(pick(kind::UNIT, "apps/web-admin/a.test.ts"), None);
        // Not written yet: the first runner of that kind.
        assert_eq!(pick(kind::UNIT, ""), Some((RunnerKind::Vitest, "apps/web".into())));
        assert_eq!(pick(kind::MANUAL, ""), None);

        let only_unit = detect(&Snapshot { packages: vec![package("", r#"{"devDependencies":{"vitest":"3"}}"#, &["package.json"])], root_files: vec![] });
        assert!(only_unit.runner_for(kind::E2E, "").is_none(), "no Playwright: a browser journey is not promised");
    }

    #[test]
    fn the_command_is_limited_to_the_files_asked_for() {
        let runner = |kind: RunnerKind, cwd: &str, exec: &str| Runner { kind, cwd: cwd.into(), exec: exec.into() };
        assert_eq!(command(&runner(RunnerKind::Vitest, "", "npx"), &["src/orders.test.ts", "src/empty.test.ts"]).unwrap(), r#"npx vitest run "src/orders.test.ts" "src/empty.test.ts""#);
        assert_eq!(command(&runner(RunnerKind::Jest, "apps/api", "pnpm exec"), &["apps/api/test/orders.test.ts"]).unwrap(), r#"pnpm exec jest --runTestsByPath "test/orders.test.ts""#);
        assert_eq!(command(&runner(RunnerKind::Playwright, "", "yarn"), &["e2e/orders/[id].spec.ts"]).unwrap(), r#"yarn playwright test "e2e/orders/.id..spec.ts" --reporter=line"#);
        assert!(command(&runner(RunnerKind::Vitest, "", "npx"), &[]).is_err());
        assert!(command(&runner(RunnerKind::Jest, "apps/api", "npx"), &["apps/web/a.test.ts"]).is_err(), "another package's file");
    }

    #[test]
    fn a_path_that_could_leave_the_quotes_or_the_repository_is_refused() {
        for good in ["src/a.test.ts", "apps/web/e2e/mis pedidos.spec.ts", "tests/@smoke/a+b.spec.ts"] {
            assert!(safe_path(good), "{good}");
        }
        for bad in ["", "/etc/passwd", "../a.test.ts", "src/../../a.test.ts", "a\".test.ts", "a$(id).test.ts", "a`id`.test.ts", "C:/a.test.ts", "a;rm.test.ts", "a\\b.test.ts", "src//a.test.ts", "a\nb.test.ts"] {
            assert!(!safe_path(bad), "{bad}");
        }
        let runner = Runner { kind: RunnerKind::Vitest, cwd: String::new(), exec: "npx".into() };
        assert!(command(&runner, &["a$(id).test.ts"]).is_err());
    }

    #[test]
    fn a_test_file_is_known_by_its_name_or_its_folder() {
        for yes in ["src/orders.test.ts", "src/Orders.spec.tsx", "e2e/orders.ts", "apps/web/tests/orders.js", "src/__tests__/orders.jsx", "x/orders.e2e.mts"] {
            assert!(is_test_file(yes), "{yes}");
        }
        for no in ["src/orders.ts", "README.md", "tests/data.json", "src/test.ts", "Makefile"] {
            assert!(!is_test_file(no), "{no}");
        }
    }

    #[test]
    fn a_case_is_found_by_the_mark_its_file_carries() {
        let id = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
        assert_eq!(marker(id), "codeflow:case=1a2b3c4d");
        let wanted = vec![marker(id), marker("ffffffff-0000-4000-8000-000000000000")];
        let text = "// codeflow:case=1a2b3c4d\ntest('lista ordenada', () => {});";
        assert_eq!(markers_in(text, &wanted), ["codeflow:case=1a2b3c4d"]);

        let root = std::env::temp_dir().join(format!("story-tests-locate-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("e2e")).unwrap();
        std::fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        std::fs::write(root.join("e2e/pedidos.spec.ts"), text).unwrap();
        std::fs::write(root.join("node_modules/pkg/a.test.ts"), "// codeflow:case=ffffffff").unwrap();
        std::fs::write(root.join("package.json"), r#"{"devDependencies":{"@playwright/test":"1"}}"#).unwrap();
        let found = locate(&root, &wanted);
        assert_eq!(found.into_iter().collect::<Vec<_>>(), [("codeflow:case=1a2b3c4d".to_string(), "e2e/pedidos.spec.ts".to_string())]);
        // The same folder, read for its runners.
        assert_eq!(detect(&snapshot(&root)).labels(), ["Playwright"]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
