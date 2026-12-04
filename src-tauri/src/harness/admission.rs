//! Dependency admission: a package is checked **before** it is added, and a change that adds one
//! that was not admitted fails `TECH-DEPS`. Built on what the app's «Salud de dependencias» already
//! reads ([`crate::deps`]): the public registries, OSV.dev and the licence policy.
//!
//! The answer is HDP's: `admitted`, `rejected` (a reason against it: a known vulnerability, a
//! flagged licence, a yanked or deprecated version, a name that is not on the registry), or
//! `blocked` — the evidence needed to decide is missing or outdated, so it is not admitted either.
//! It fails closed: a registry that cannot be reached is not a yes. «Admitted» is a statement about
//! the evidence available now, never "safe".

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};

use super::verify::{Finding, PolicyResult, RepositoryInput};
use crate::deps::{self, Ecosystem};

/// Days a version must have been public before it is admitted without a note (the same guard
/// «Salud de dependencias» applies to its suggestions).
const MIN_AGE_DAYS: i64 = 7;

/// The most popular names per ecosystem a new name is compared with, for a typosquat.
const POPULAR_NPM: &[&str] = &[
    "react", "react-dom", "lodash", "express", "axios", "chalk", "commander", "moment", "vue", "typescript", "webpack", "zod",
    "jest", "vitest", "eslint", "prettier", "next", "dotenv", "uuid", "debug", "request", "async", "underscore", "yargs",
    "rxjs", "tslib", "classnames", "body-parser", "cors", "mongoose", "jsonwebtoken", "bcrypt", "socket.io", "redux",
    "vite", "esbuild", "rollup", "babel-core", "core-js", "colors", "minimist", "glob", "semver", "node-fetch", "ws",
];
const POPULAR_PYPI: &[&str] = &["requests", "numpy", "pandas", "django", "flask", "urllib3", "setuptools", "boto3", "pyyaml", "pytest", "scipy", "matplotlib"];
const POPULAR_CARGO: &[&str] = &["serde", "tokio", "rand", "clap", "regex", "reqwest", "anyhow", "thiserror", "chrono", "log", "serde_json"];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub package: String,
    /// `admitted`, `rejected` or `blocked`.
    pub decision: String,
    pub reasons: Vec<String>,
    pub registry: String,
    pub security: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    /// A version that would be admitted, when the one asked for is not.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommended: Option<String>,
}

impl Decision {
    pub fn admitted(&self) -> bool {
        self.decision == "admitted"
    }

    /// What `dependency_check` answers.
    pub fn answer(&self) -> Value {
        let mut out = serde_json::to_value(self).unwrap_or(Value::Null);
        out["next"] = json!(match self.decision.as_str() {
            "admitted" => "admitted on the evidence available now, which is not a guarantee of safety",
            "rejected" => "do not add it; look for another version or package",
            _ => "the evidence needed to decide is missing or outdated: do not add it; say so to the person",
        });
        out
    }
}

/// `ecosystem:name@version` (HDP's spelling, `npm:zod@4.1.0`); the ecosystem defaults to npm and
/// the version to the newest admissible one. `@scope/name` keeps its scope.
pub fn parse_spec(spec: &str) -> Result<(Ecosystem, String, Option<String>), String> {
    let spec = spec.trim();
    let (eco, rest) = match spec.split_once(':') {
        Some((eco, rest)) if !eco.contains('@') && !eco.contains('/') => (ecosystem(eco).ok_or_else(|| format!("unknown ecosystem \"{eco}\": npm, cargo, pypi, nuget, go or maven"))?, rest),
        _ => (Ecosystem::Npm, spec),
    };
    let at = rest.char_indices().filter(|(i, c)| *c == '@' && *i > 0).map(|(i, _)| i).last();
    let (name, version) = match at {
        Some(i) => (&rest[..i], Some(rest[i + 1..].to_string()).filter(|v| !v.is_empty())),
        None => (rest, None),
    };
    if name.trim().is_empty() {
        return Err("package is required, as ecosystem:name@version".into());
    }
    Ok((eco, name.trim().to_string(), version))
}

pub fn ecosystem(id: &str) -> Option<Ecosystem> {
    Some(match id.trim().to_ascii_lowercase().as_str() {
        "npm" => Ecosystem::Npm,
        "cargo" | "crates" | "crates.io" => Ecosystem::Cargo,
        "pypi" | "pip" => Ecosystem::Pypi,
        "nuget" => Ecosystem::Nuget,
        "go" => Ecosystem::Go,
        "maven" => Ecosystem::Maven,
        _ => return None,
    })
}

/// Evaluates `name@version` (newest when `None`) on the evidence the registries and OSV give now.
pub async fn evaluate(eco: Ecosystem, name: &str, version: Option<&str>) -> Decision {
    let config = crate::ai_usage::with_conn(deps::config::DepsConfig::load).unwrap_or_default();
    let lookup = deps::registry::lookup(eco, name, config.cache_ttl_hours).await;
    let label = |v: &str| format!("{}:{name}@{v}", eco.id());
    let Some(info) = lookup.info else {
        let error = lookup.error.unwrap_or_default();
        let not_there = error.contains("not on the registry") || error.starts_with("Not a package name");
        let mut reasons = vec![if not_there { format!("{name} is not on the {} registry", eco.id()) } else { format!("the registry could not be asked: {error}") }];
        if let Some(near) = typosquat(eco, name) {
            reasons.push(format!("the name is one edit away from the popular package \"{near}\""));
        }
        return Decision {
            package: label(version.unwrap_or("?")),
            decision: if not_there { "rejected" } else { "blocked" }.into(),
            reasons,
            registry: format!("{} ({})", eco.id(), if not_there { "not found" } else { "unreachable" }),
            security: "not evaluated".into(),
            license: None,
            recommended: None,
        };
    };
    let now = chrono::Utc::now().timestamp_millis();
    let stable: Vec<&deps::version::Published> = info
        .versions
        .iter()
        .filter(|p| !p.yanked && deps::version::parse(&p.version).is_some_and(|v| !v.is_prerelease()))
        .collect();
    let newest_mature = stable
        .iter()
        .filter(|p| p.published.is_none_or(|t| now - t >= MIN_AGE_DAYS * deps::version::DAY_MS))
        .max_by(|a, b| compare(&a.version, &b.version))
        .map(|p| p.version.clone());
    let wanted = version.map(str::to_string).or_else(|| newest_mature.clone()).unwrap_or_default();
    let mut reasons = Vec::new();
    let mut rejected = false;
    let mut blocked = lookup.stale;
    if lookup.stale {
        reasons.push("the registry answer is outdated (the registry could not be reached)".into());
    }
    match info.versions.iter().find(|p| p.version == wanted) {
        None => {
            rejected = true;
            reasons.push(format!("version {wanted} is not published"));
        }
        Some(p) if p.yanked => {
            rejected = true;
            reasons.push(format!("version {wanted} is yanked, unlisted or deprecated"));
        }
        Some(p) => {
            if deps::version::parse(&p.version).is_some_and(|v| v.is_prerelease()) {
                reasons.push(format!("{wanted} is a pre-release"));
            }
            if let Some(t) = p.published {
                let days = (now - t) / deps::version::DAY_MS;
                if days < MIN_AGE_DAYS {
                    rejected = true;
                    reasons.push(format!("{wanted} was published {days} day(s) ago; a version is admitted after {MIN_AGE_DAYS} days"));
                }
            }
        }
    }
    if let Some(near) = typosquat(eco, name) {
        rejected = true;
        reasons.push(format!("the name is one edit away from the popular package \"{near}\""));
    }
    let license_status = deps::license::judge(info.license.as_deref(), &config);
    match license_status {
        deps::license::LicenseStatus::Flag => {
            rejected = true;
            reasons.push(format!("licence {} is flagged by the licence policy", info.license.clone().unwrap_or_else(|| "(none declared)".into())));
        }
        deps::license::LicenseStatus::Warn => reasons.push(format!("licence {} is worth a look", info.license.clone().unwrap_or_else(|| "(none declared)".into()))),
        _ => {}
    }
    let security = match deps::osv::check(&[deps::osv::Query { ecosystem: eco, name: name.to_string(), version: wanted.clone() }]).await {
        Ok(found) => {
            let advisories: Vec<&deps::osv::Advisory> = found.values().flatten().collect();
            if advisories.is_empty() {
                "no known vulnerabilities according to OSV".to_string()
            } else {
                rejected = true;
                for a in advisories.iter().take(5) {
                    reasons.push(format!("{} ({:?}): {}{}", a.id, a.severity, a.summary, a.fixed.as_ref().map(|f| format!(" — fixed in {f}")).unwrap_or_default()));
                }
                format!("{} known vulnerabilit{} according to OSV", advisories.len(), if advisories.len() == 1 { "y" } else { "ies" })
            }
        }
        Err(error) => {
            blocked = true;
            reasons.push(format!("OSV could not be asked: {error}"));
            "unknown (OSV unreachable)".to_string()
        }
    };
    let decision = if rejected { "rejected" } else if blocked { "blocked" } else { "admitted" };
    Decision {
        package: label(&wanted),
        decision: decision.into(),
        reasons,
        registry: format!("{} ({})", eco.id(), if lookup.stale { "cached" } else { "current" }),
        security,
        license: info.license,
        recommended: newest_mature.filter(|v| decision != "admitted" && *v != wanted),
    }
}

fn compare(a: &str, b: &str) -> std::cmp::Ordering {
    match (deps::version::parse(a), deps::version::parse(b)) {
        (Some(a), Some(b)) => deps::version::compare(&a, &b),
        _ => a.cmp(b),
    }
}

/// The popular package `name` is one edit away from, when it is not that package itself.
pub fn typosquat(eco: Ecosystem, name: &str) -> Option<&'static str> {
    let popular = match eco {
        Ecosystem::Npm => POPULAR_NPM,
        Ecosystem::Pypi => POPULAR_PYPI,
        Ecosystem::Cargo => POPULAR_CARGO,
        _ => return None,
    };
    let name = eco.normalize(name).to_ascii_lowercase();
    if popular.contains(&name.as_str()) || name.len() < 4 {
        return None;
    }
    popular.iter().copied().find(|p| p.len() >= 4 && edit_distance(p, &name) == 1)
}

fn edit_distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut row = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            row[j] = (prev[j] + 1).min(row[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = row;
    }
    prev[b.len()]
}

/// The packages a change adds or moves: every locked (or, without a lockfile, declared) package of
/// the candidate that the baseline did not have at that version.
pub fn added(baseline: &Path, candidate: &Path) -> Vec<(Ecosystem, String, String)> {
    let read = |root: &Path| -> BTreeSet<(Ecosystem, String, String)> {
        let scan = deps::manifests::scan(root);
        let mut out: BTreeSet<(Ecosystem, String, String)> = scan.locked.into_iter().map(|l| (l.ecosystem, l.name, l.version)).collect();
        let locked_names: BTreeSet<(Ecosystem, String)> = out.iter().map(|(e, n, _)| (*e, n.clone())).collect();
        for d in scan.declared {
            if !locked_names.contains(&(d.ecosystem, d.name.clone())) {
                out.insert((d.ecosystem, d.name, d.resolved.unwrap_or(d.requirement)));
            }
        }
        out
    };
    let before = read(baseline);
    read(candidate).into_iter().filter(|entry| !before.contains(entry)).collect()
}

/// Manifests and lockfiles whose change means the dependencies may have changed.
fn is_dependency_file(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    matches!(
        name,
        "package.json" | "package-lock.json" | "pnpm-lock.yaml" | "yarn.lock" | "bun.lock" | "Cargo.toml" | "Cargo.lock" | "requirements.txt"
            | "pyproject.toml" | "poetry.lock" | "uv.lock" | "Pipfile" | "Pipfile.lock" | "go.mod" | "go.sum" | "pom.xml" | "packages.lock.json"
    ) || name.ends_with(".csproj")
}

/// `TECH-DEPS`: every dependency the candidate adds or changes is admitted. Only when a dependency
/// file changed, so ordinary work asks no registry anything. Blocking: the engine's own runtime is
/// asked to finish the check rather than leave it open.
pub fn tech_deps(repository: &RepositoryInput, changed: &[String], candidate: &Path) -> Option<PolicyResult> {
    let manifests: Vec<&String> = changed.iter().filter(|f| is_dependency_file(f)).collect();
    if manifests.is_empty() {
        return None;
    }
    let repo = Some(repository.id.as_str());
    let baseline = super::candidate::Scratch::new("hdp-deps-base").ok()?;
    if let Err(e) = super::candidate::export_commit(&repository.root, &repository.baseline_commit, baseline.path()) {
        let mut result = PolicyResult::new("TECH-DEPS", "G0", repo, "error");
        result.findings.push(Finding { message: e.message, ..finding(repo) });
        return Some(result);
    }
    let changes = added(baseline.path(), candidate);
    let handle = tokio::runtime::Handle::try_current().ok()?;
    let decisions: Vec<Decision> = std::thread::scope(|scope| {
        scope
            .spawn(|| {
                handle.block_on(async {
                    let mut out = Vec::new();
                    for (eco, name, version) in &changes {
                        let version = deps::version::parse(version).map(|v| v.raw).unwrap_or_else(|| version.trim_start_matches(['^', '~', '=', 'v']).to_string());
                        out.push(evaluate(*eco, name, Some(&version)).await);
                    }
                    out
                })
            })
            .join()
            .unwrap_or_default()
    });
    let mut findings = Vec::new();
    let mut unknown = false;
    for d in decisions.iter().filter(|d| !d.admitted()) {
        unknown |= d.decision == "blocked";
        findings.push(Finding {
            message: format!("dependency {} is not admitted ({}): {}", d.package, d.decision, d.reasons.join("; ")),
            action: Some(match &d.recommended {
                Some(v) => format!("use {v} instead, or another package"),
                None => "remove it, or use another package".into(),
            }),
            ..finding(repo)
        });
    }
    let status = if findings.is_empty() { "passed" } else if unknown && findings.len() == decisions.iter().filter(|d| d.decision == "blocked").count() { "error" } else { "failed" };
    let mut result = PolicyResult::new("TECH-DEPS", "G0", repo, status);
    result.findings = findings;
    result.metrics = BTreeMap::from([("dependencyChanges".to_string(), changes.len() as f64)]);
    Some(result)
}

fn finding(repo: Option<&str>) -> Finding {
    Finding { policy: "TECH-DEPS".into(), repository: repo.map(str::to_string), ..Default::default() }
}

/// The packages an install command adds, for the guard: `npm i x y`, `pnpm add x@1`, `yarn add x`,
/// `bun add x`, `cargo add x`, `pip install x==1`, `uv add x`, `poetry add x`. Flags are skipped and
/// a bare `npm install` (from the lockfile) adds nothing.
pub fn install_targets(command: &str) -> Vec<(Ecosystem, String, Option<String>)> {
    let mut out = Vec::new();
    for segment in command.split(['&', ';', '|', '\n']) {
        let words: Vec<&str> = segment.split_whitespace().filter(|w| !w.starts_with("sudo")).collect();
        let (eco, rest): (Ecosystem, &[&str]) = match words.as_slice() {
            ["npm", "i" | "install" | "add", rest @ ..] | ["pnpm", "add" | "i" | "install", rest @ ..] | ["yarn", "add", rest @ ..] | ["bun", "add" | "i" | "install", rest @ ..] => {
                (Ecosystem::Npm, rest)
            }
            ["cargo", "add", rest @ ..] => (Ecosystem::Cargo, rest),
            ["pip" | "pip3", "install", rest @ ..] | ["uv", "add", rest @ ..] | ["poetry", "add", rest @ ..] | ["python" | "python3", "-m", "pip", "install", rest @ ..] => {
                (Ecosystem::Pypi, rest)
            }
            ["uv", "pip", "install", rest @ ..] => (Ecosystem::Pypi, rest),
            _ => continue,
        };
        let mut skip_next = false;
        for word in rest {
            if skip_next {
                skip_next = false;
                continue;
            }
            if word.starts_with('-') {
                // Flags that take a value: the value is not a package.
                skip_next = matches!(*word, "-r" | "--requirement" | "-e" | "--editable" | "--registry" | "--features" | "-F" | "--rename" | "--path" | "--git" | "-w" | "--workspace" | "--filter");
                continue;
            }
            let word = word.trim_matches(['"', '\'']);
            if word.contains("://") || word.starts_with('.') || word.starts_with('/') || word.is_empty() {
                continue;
            }
            let (name, version) = match eco {
                Ecosystem::Pypi => match word.split_once("==") {
                    Some((n, v)) => (n.to_string(), Some(v.to_string())),
                    None => (word.split(['<', '>', '=', '~', '!', '[']).next().unwrap_or(word).to_string(), None),
                },
                _ => match word.char_indices().filter(|(i, c)| *c == '@' && *i > 0).map(|(i, _)| i).last() {
                    Some(i) => (word[..i].to_string(), Some(word[i + 1..].to_string()).filter(|v| deps::version::parse(v).is_some_and(|p| p.raw == *v))),
                    None => (word.to_string(), None),
                },
            };
            out.push((eco, name, version));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hdp_package_specs() {
        assert_eq!(parse_spec("npm:zod@4.1.0").unwrap(), (Ecosystem::Npm, "zod".into(), Some("4.1.0".into())));
        assert_eq!(parse_spec("@types/node@20.1.0").unwrap(), (Ecosystem::Npm, "@types/node".into(), Some("20.1.0".into())));
        assert_eq!(parse_spec("cargo:serde").unwrap(), (Ecosystem::Cargo, "serde".into(), None));
        assert!(parse_spec("rubygems:rails").is_err());
    }

    #[test]
    fn spots_a_typosquat_but_not_the_package() {
        assert_eq!(typosquat(Ecosystem::Npm, "expresss"), Some("express"));
        assert_eq!(typosquat(Ecosystem::Npm, "lodahs"), None, "a transposition is two edits");
        assert_eq!(typosquat(Ecosystem::Npm, "express"), None);
        assert_eq!(typosquat(Ecosystem::Pypi, "reqests"), Some("requests"));
    }

    #[test]
    fn reads_what_an_install_command_adds() {
        let found = install_targets("cd web && pnpm add -D zod@4.1.0 @types/node && npm install");
        assert_eq!(found, vec![(Ecosystem::Npm, "zod".into(), Some("4.1.0".into())), (Ecosystem::Npm, "@types/node".into(), None)]);
        assert_eq!(install_targets("pip install -r requirements.txt requests==2.31.0"), vec![(Ecosystem::Pypi, "requests".into(), Some("2.31.0".into()))]);
        assert_eq!(install_targets("cargo add serde --features derive"), vec![(Ecosystem::Cargo, "serde".into(), None)]);
        assert!(install_targets("npm ci").is_empty());
        assert!(install_targets("echo npm install x").is_empty());
    }

    #[test]
    fn finds_the_dependencies_a_change_adds() {
        let base = crate::harness::candidate::Scratch::new("hdp-deps-a").unwrap();
        let cand = crate::harness::candidate::Scratch::new("hdp-deps-b").unwrap();
        std::fs::write(base.path().join("package.json"), r#"{"dependencies":{"zod":"4.0.0"}}"#).unwrap();
        std::fs::write(cand.path().join("package.json"), r#"{"dependencies":{"zod":"4.0.0","left-pad":"1.3.0"}}"#).unwrap();
        let added = added(base.path(), cand.path());
        assert_eq!(added.len(), 1);
        assert_eq!(added[0].1, "left-pad");
    }
}
