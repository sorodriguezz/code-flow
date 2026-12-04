//! The workspace as a system: which repository depends on which, and why. Discovered without a
//! model from what the repositories say — `package.json` names, Cargo path dependencies, the
//! relations and contracts declared in `harness.yaml`, and the OpenAPI paths a consumer's code
//! calls — every relation with its source, and what could not be covered said as a gap rather than
//! left out. Impact analysis reads it: what a task that writes here must also verify.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use super::contracts;
use super::files;
use crate::db::models::Project;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    /// The repository that depends.
    pub from: String,
    /// The repository depended on.
    pub to: String,
    /// `package`, `declared`, `contract`, `api-call`.
    pub kind: String,
    /// Where it was read: a file, or `harness.yaml`.
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contract: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Graph {
    pub repositories: Vec<String>,
    pub relations: Vec<Relation>,
    pub contracts: Vec<contracts::Found>,
    /// What discovery could not cover.
    pub gaps: Vec<String>,
}

impl Graph {
    /// Who depends on `repository`, directly or through others.
    pub fn consumers_of(&self, repository: &str) -> BTreeSet<String> {
        let mut out = BTreeSet::new();
        let mut frontier = vec![repository.to_string()];
        while let Some(current) = frontier.pop() {
            for r in self.relations.iter().filter(|r| r.to == current) {
                if r.from != repository && out.insert(r.from.clone()) {
                    frontier.push(r.from.clone());
                }
            }
        }
        out
    }

    /// The order to change repositories in: what is depended on before what depends on it.
    /// Repositories in a cycle come last, in name order, and are reported.
    pub fn order(&self, among: &[String]) -> (Vec<String>, Vec<String>) {
        let set: BTreeSet<&String> = among.iter().collect();
        let mut remaining: BTreeSet<String> = among.iter().cloned().collect();
        let mut out = Vec::new();
        loop {
            let ready: Vec<String> = remaining
                .iter()
                .filter(|r| !self.relations.iter().any(|rel| &rel.from == *r && rel.to != rel.from && set.contains(&rel.to) && remaining.contains(&rel.to)))
                .cloned()
                .collect();
            if ready.is_empty() {
                break;
            }
            for r in ready {
                remaining.remove(&r);
                out.push(r);
            }
        }
        let cycle: Vec<String> = remaining.into_iter().collect();
        out.extend(cycle.iter().cloned());
        (out, cycle)
    }
}

/// Discovers the graph of `projects`.
pub fn discover(projects: &[Project]) -> Graph {
    let mut graph = Graph { repositories: projects.iter().map(super::repository_id).collect(), ..Default::default() };
    let mut packages: BTreeMap<String, String> = BTreeMap::new();
    let mut crates: BTreeMap<String, String> = BTreeMap::new();
    for project in projects {
        let id = super::repository_id(project);
        let root = Path::new(&project.local_path);
        if !root.is_dir() {
            graph.gaps.push(format!("{id}: its folder is not on this computer"));
            continue;
        }
        if let Some(name) = read_json(&root.join("package.json")).and_then(|p| p.get("name").and_then(Value::as_str).map(str::to_string)) {
            packages.insert(name, id.clone());
        }
        if let Some(name) = cargo_name(root) {
            crates.insert(name, id.clone());
        }
    }
    let mut relations: BTreeSet<Relation> = BTreeSet::new();
    for project in projects {
        let id = super::repository_id(project);
        let root = Path::new(&project.local_path);
        if let Some(manifest) = read_json(&root.join("package.json")) {
            for section in ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] {
                for name in manifest.get(section).and_then(Value::as_object).map(|o| o.keys().cloned().collect::<Vec<_>>()).unwrap_or_default() {
                    if let Some(provider) = packages.get(&name).filter(|p| **p != id) {
                        relations.insert(Relation { from: id.clone(), to: provider.clone(), kind: "package".into(), source: format!("package.json › {section} › {name}"), contract: None });
                    }
                }
            }
        }
        if let Ok(text) = std::fs::read_to_string(root.join("Cargo.toml")) {
            for (name, provider) in &crates {
                if *provider != id && cargo_depends_on(&text, name) {
                    relations.insert(Relation { from: id.clone(), to: provider.clone(), kind: "package".into(), source: format!("Cargo.toml › {name}"), contract: None });
                }
            }
        }
        match files::read_harness(root) {
            Ok(config) => {
                for r in config.relations {
                    relations.insert(Relation {
                        from: r.from,
                        to: r.to,
                        kind: r.kind.unwrap_or_else(|| "declared".into()),
                        source: format!("{id}/harness.yaml"),
                        contract: r.contract,
                    });
                }
            }
            Err(e) => graph.gaps.push(format!("{id}: {}", e.message)),
        }
        let (found, gaps) = contracts::declared(&id, root);
        graph.gaps.extend(gaps);
        for contract in &found {
            for consumer in &contract.consumers {
                relations.insert(Relation { from: consumer.clone(), to: id.clone(), kind: "contract".into(), source: format!("{id}/harness.yaml › contracts › {}", contract.id), contract: Some(contract.id.clone()) });
            }
        }
        graph.contracts.extend(found);
    }
    // The OpenAPI paths a consumer's code calls: a literal of the provider's path in its sources.
    for contract in graph.contracts.clone() {
        let Ok(document) = files::yaml_value(&contract.body, &contract.path) else { continue };
        let paths: Vec<String> = document.get("paths").and_then(Value::as_object).map(|p| p.keys().cloned().collect()).unwrap_or_default();
        let literals: Vec<String> = paths.iter().map(|p| p.split('{').next().unwrap_or(p).trim_end_matches('/').to_string()).filter(|p| p.len() > 3).collect();
        if literals.is_empty() {
            continue;
        }
        for project in projects {
            let id = super::repository_id(project);
            if id == contract.provider {
                continue;
            }
            if let Some(file) = calls_any(Path::new(&project.local_path), &literals) {
                relations.insert(Relation { from: id, to: contract.provider.clone(), kind: "api-call".into(), source: file, contract: Some(contract.id.clone()) });
            }
        }
    }
    let known: BTreeSet<&String> = graph.repositories.iter().collect();
    for r in &relations {
        for end in [&r.from, &r.to] {
            if !known.contains(end) {
                graph.gaps.push(format!("{} names {end}, which is not a repository of this workspace", r.source));
            }
        }
    }
    graph.relations = relations.into_iter().collect();
    graph.gaps.sort();
    graph.gaps.dedup();
    graph
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn cargo_name(root: &Path) -> Option<String> {
    let text = std::fs::read_to_string(root.join("Cargo.toml")).ok()?;
    let mut in_package = false;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_package = t == "[package]";
        } else if in_package {
            if let Some(rest) = t.strip_prefix("name") {
                return Some(rest.trim_start().trim_start_matches('=').trim().trim_matches('"').to_string());
            }
        }
    }
    None
}

fn cargo_depends_on(manifest: &str, name: &str) -> bool {
    let mut in_deps = false;
    for line in manifest.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_deps = t.contains("dependencies");
            if t.ends_with(&format!(".{name}]")) && in_deps {
                return true;
            }
        } else if in_deps && (t.starts_with(&format!("{name} ")) || t.starts_with(&format!("{name}=")) || t.contains(&format!("package = \"{name}\""))) {
            return true;
        }
    }
    false
}

/// The first source file under `root` that holds one of `literals` in quotes.
fn calls_any(root: &Path, literals: &[String]) -> Option<String> {
    let files = super::candidate::list_files(root).ok()?;
    const CODE: [&str; 12] = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".java", ".kt", ".go", ".cs", ".rs", ".dart"];
    for file in files.iter().filter(|f| CODE.iter().any(|e| f.ends_with(e))).take(5_000) {
        let path = root.join(file);
        if path.metadata().is_ok_and(|m| m.len() > 256 * 1024) {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        for literal in literals {
            for quote in ['"', '\'', '`'] {
                if text.contains(&format!("{quote}{literal}")) {
                    return Some(file.clone());
                }
            }
        }
    }
    None
}

/// What a task's scope means in the system: what it should verify beyond what it declared, and the
/// contracts it changed with how compatible they are. It never widens the scope on its own.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Impact {
    pub write: Vec<String>,
    pub declared_verify: Vec<String>,
    /// Consumers of what is written that the task does not verify.
    pub unverified_consumers: Vec<String>,
    pub contracts: Vec<ContractImpact>,
    pub gaps: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractImpact {
    pub contract: String,
    pub provider: String,
    pub consumers: Vec<String>,
    pub changes: Vec<contracts::Change>,
    /// `breaking`, `unknown`, `non-breaking`, or `unchanged`.
    pub verdict: String,
}

pub fn impact(graph: &Graph, task: &super::store::TaskRow, projects: &[Project]) -> Impact {
    let spec = super::tasks::spec_of(task);
    let verify: BTreeSet<&String> = spec.scope.verify.iter().chain(&spec.scope.write).collect();
    let mut unverified = BTreeSet::new();
    for written in &spec.scope.write {
        for consumer in graph.consumers_of(written) {
            if !verify.contains(&consumer) {
                unverified.insert(consumer);
            }
        }
    }
    let mut out = Impact {
        write: spec.scope.write.clone(),
        declared_verify: spec.scope.verify.clone(),
        unverified_consumers: unverified.into_iter().collect(),
        gaps: graph.gaps.clone(),
        ..Default::default()
    };
    for contract in graph.contracts.iter().filter(|c| spec.scope.write.contains(&c.provider)) {
        let Some(project) = super::find(projects, &contract.provider) else { continue };
        let baseline = task.baselines.get(&contract.provider).and_then(Value::as_str).unwrap_or("HEAD");
        let consumers: Vec<String> = graph.relations.iter().filter(|r| r.contract.as_deref() == Some(contract.id.as_str())).map(|r| r.from.clone()).collect::<BTreeSet<_>>().into_iter().collect();
        let (changes, verdict) = match contracts::changed_in_task(Path::new(&project.local_path), baseline, contract) {
            None => (Vec::new(), "unchanged".to_string()),
            Some(changes) => {
                let verdict = ["breaking", "unknown", "non-breaking"].into_iter().find(|v| changes.iter().any(|c| c.class == *v)).unwrap_or("non-breaking").to_string();
                (changes, verdict)
            }
        };
        out.contracts.push(ContractImpact { contract: contract.id.clone(), provider: contract.provider.clone(), consumers, changes, verdict });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str, root: &Path) -> Project {
        serde_json::from_value(serde_json::json!({
            "id": name, "workspace_id": "w", "name": name, "local_path": root.to_string_lossy(), "remote_url": null,
            "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
            "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
            "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
        }))
        .unwrap()
    }

    #[test]
    fn discovers_packages_contracts_and_calls() {
        let core = crate::harness::candidate::tests::repo(&[
            ("package.json", r#"{"name":"@acme/core"}"#),
            ("openapi.yaml", "openapi: 3.0.0\npaths:\n  /reservations/{id}:\n    get: {responses: {\"200\": {description: ok}}}\n"),
            ("harness.yaml", "apiVersion: hdp.io/v1\nkind: Harness\ncontracts:\n  - {id: reservation-api, provider: core, path: openapi.yaml, consumers: [bff]}\n"),
        ]);
        let bff = crate::harness::candidate::tests::repo(&[("package.json", r#"{"name":"bff","dependencies":{"@acme/core":"1.0.0"}}"#)]);
        let web = crate::harness::candidate::tests::repo(&[("src/api.ts", "fetch(`/reservations/${id}`)")]);
        let projects = vec![project("core", core.path()), project("bff", bff.path()), project("web", web.path())];
        let graph = discover(&projects);
        let kinds: Vec<(&str, &str, &str)> = graph.relations.iter().map(|r| (r.from.as_str(), r.to.as_str(), r.kind.as_str())).collect();
        assert!(kinds.contains(&("bff", "core", "package")), "{kinds:?}");
        assert!(kinds.contains(&("bff", "core", "contract")), "{kinds:?}");
        assert!(kinds.contains(&("web", "core", "api-call")), "{kinds:?}");
        assert_eq!(graph.consumers_of("core"), BTreeSet::from(["bff".to_string(), "web".to_string()]));
        let (order, cycle) = graph.order(&["web".into(), "bff".into(), "core".into()]);
        assert_eq!(order[0], "core");
        assert!(cycle.is_empty());
        assert_eq!(graph.contracts.len(), 1);
    }
}
