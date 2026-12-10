//! A repository's architecture rules as one of its checks: where the file is kept, the person's
//! approval of it, and the results the engine adds to a verification. The rules themselves and the
//! walk over the import graph are [`crate::standards::architecture`].
//!
//! Kept beside the quality profile and by the same rule: in the repository
//! (`.harness/architecture.yaml`) when it is there or when the repository brings its own profile —
//! so the rules travel with the code and are reviewed like it — otherwise in CodeFlow's own data.
//! And approved the same way: the approval is bound to the digest of the file's bytes, so an agent
//! that edits the rules to make its change pass gets `ARCH-RULES` failed, not weaker rules. Saving
//! from the settings pane is the person's act and approves what it writes.

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Serialize;

use super::files::{self, ProfileWhere};
use super::verify::{Finding, PolicyResult};
use super::{store, Refusal, Result};
use crate::db::models::Project;
use crate::standards::architecture::{self as rules, Outcome, RuleSet, RULES_PATH};

/// The engine's result for the rules that fail a change, and for the ones that only advise.
pub const POLICY: &str = "ARCH-RULES";
pub const POLICY_ADVISORY: &str = "ARCH-ADVISORY";

/// Where `root`'s rules are read from, and whether that is in the repository.
pub fn location_in(base: &Path, root: &Path) -> (PathBuf, ProfileWhere) {
    let in_repo = root.join(RULES_PATH);
    if in_repo.is_file() || root.join(files::PROFILE_PATH).is_file() {
        return (in_repo, ProfileWhere::Repository);
    }
    (files::local_profile_path_in(base, root).with_extension("architecture.yaml"), ProfileWhere::Codeflow)
}

pub fn location(root: &Path) -> (PathBuf, ProfileWhere) {
    location_in(&crate::paths::harness_profiles_dir(), root)
}

/// The rules of a repository: the file's digest, its text and the rules. `None` when it has none.
fn read_at(path: &Path) -> std::result::Result<Option<(String, String, RuleSet)>, String> {
    let Ok(text) = std::fs::read_to_string(path) else { return Ok(None) };
    let parsed = rules::parse(&text)?;
    Ok(Some((super::sha256(text.as_bytes()), text, parsed)))
}

/// Everything the editor shows about one repository's rules.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub project_id: String,
    /// The file as it is, or empty when there is none.
    pub text: String,
    pub digest: String,
    pub location: ProfileWhere,
    /// The repository-relative path the rules have, or would have, in the repository.
    pub path: String,
    /// Why the file cannot be used, when it cannot.
    pub error: Option<String>,
    pub rules: RuleSet,
    /// The file is the one a person approved.
    pub approved: bool,
    pub approved_by: String,
    pub approved_at: String,
    /// A person approved rules for this repository and the file is gone or different.
    pub changed: bool,
}

fn status_in(base: &Path, conn: &Connection, project: &Project) -> Status {
    let root = Path::new(&project.local_path);
    let (path, location) = location_in(base, root);
    let approval = store::architecture_approval(conn, &project.id).ok().flatten();
    let (text, digest, error, parsed) = match read_at(&path) {
        Ok(Some((digest, text, parsed))) => (text, digest, None, parsed),
        // No file, and rules a person approved: those are still what is checked, so they are
        // what the editor shows — to be saved again, or emptied.
        Ok(None) => (String::new(), String::new(), None, approval.as_ref().and_then(|a| rules::parse(&a.body).ok()).unwrap_or_default()),
        Err(error) => (std::fs::read_to_string(&path).unwrap_or_default(), String::new(), Some(error), RuleSet::default()),
    };
    let approved = !digest.is_empty() && approval.as_ref().is_some_and(|a| a.digest == digest);
    Status {
        project_id: project.id.clone(),
        changed: approval.is_some() && !approved,
        approved,
        approved_by: approval.as_ref().map(|a| a.approved_by.clone()).unwrap_or_default(),
        approved_at: approval.as_ref().map(|a| a.approved_at.clone()).unwrap_or_default(),
        text,
        digest,
        location,
        path: RULES_PATH.to_string(),
        error,
        rules: parsed,
    }
}

pub fn status(conn: &Connection, project: &Project) -> Status {
    status_in(&crate::paths::harness_profiles_dir(), conn, project)
}

fn write_in(base: &Path, conn: &Connection, project: &Project, set: &RuleSet, place: Option<&str>, by: &str) -> Result<()> {
    rules::validate(set).map_err(Refusal::new)?;
    let root = Path::new(&project.local_path);
    let (current, _) = location_in(base, root);
    let local = files::local_profile_path_in(base, root).with_extension("architecture.yaml");
    let in_repo = root.join(RULES_PATH);
    // No rules left: the file goes, and the approval with it — there is nothing to hold a change to.
    if set.rules.is_empty() {
        for path in [&in_repo, &local] {
            if path.is_file() {
                std::fs::remove_file(path).map_err(|e| Refusal::new(e.to_string()))?;
            }
        }
        store::revoke_architecture(conn, &project.id)?;
        return Ok(());
    }
    let target = match place {
        Some("repository") => in_repo.clone(),
        // A repository with its own profile keeps its rules beside it, whatever was asked.
        Some("codeflow") if !root.join(files::PROFILE_PATH).is_file() => local.clone(),
        _ => current,
    };
    let text = rules::to_yaml(set);
    std::fs::create_dir_all(target.parent().unwrap_or(base)).map_err(|e| Refusal::new(e.to_string()))?;
    std::fs::write(&target, &text).map_err(|e| Refusal::new(e.to_string()))?;
    // One copy: the rules moved, they were not duplicated.
    for other in [&in_repo, &local] {
        if *other != target && other.is_file() {
            let _ = std::fs::remove_file(other);
        }
    }
    store::approve_architecture(conn, &project.id, &super::sha256(text.as_bytes()), &text, by)?;
    Ok(())
}

/// Saves the rules a person edited and approves them as written. `place` moves them: `repository`
/// (into `.harness/architecture.yaml`, to be committed) or `codeflow` (out of it); `None` keeps
/// them where they are.
pub fn save(conn: &Connection, project: &Project, set: &RuleSet, place: Option<&str>, by: &str) -> Result<()> {
    write_in(&crate::paths::harness_profiles_dir(), conn, project, set, place, by)
}

/// A person approves the file as it is now — after a pull brought new rules, or someone edited it
/// by hand. `expected` is the digest they were shown.
pub fn approve(conn: &Connection, project: &Project, expected: &str, by: &str) -> Result<()> {
    let (path, _) = location(Path::new(&project.local_path));
    let Some((digest, text, _)) = read_at(&path).map_err(Refusal::new)? else {
        return Err(Refusal::new(format!("{} has no architecture rules", project.name)));
    };
    if digest != expected {
        return Err(Refusal::new("the rules changed since they were shown: read them again before approving"));
    }
    store::approve_architecture(conn, &project.id, &digest, &text, by)?;
    Ok(())
}

/// Runs `set` on the files of `root` as they are. Blocking: it reads the code map.
pub fn run(set: &RuleSet, root: &Path) -> std::result::Result<Outcome, String> {
    let started = std::time::Instant::now();
    let (map, _) = crate::codemap::snapshot_now(&root.to_string_lossy())?;
    let mut outcome = rules::check(set, &map, root);
    // What a person waits for: bringing the map up to date, and the walk over its imports.
    outcome.millis = started.elapsed().as_millis() as u64;
    Ok(outcome)
}

const WHERE: &str = "Ajustes › Herramientas de IA › HDP › Arquitectura";

fn result_for(policy: &str, repository: &str, mandatory: bool, outcome: &Outcome, set: &RuleSet) -> Option<PolicyResult> {
    const FILES_METRIC: &str = "mappedFiles";
    const UNREAD_METRIC: &str = "filesWithoutImportResolution";
    let severity = if mandatory { "blocking" } else { "advisory" };
    if !set.rules.iter().any(|r| r.severity == severity) {
        return None;
    }
    let findings: Vec<Finding> = outcome
        .violations
        .iter()
        .filter(|v| v.severity == severity)
        .map(|v| {
            let mut message = format!("{}\nRegla «{}»", v.message, v.rule);
            if !v.reason.is_empty() {
                message.push_str(&format!(". Motivo: {}", v.reason));
            }
            if !v.detail.is_empty() {
                message.push_str(&format!("\n{}", v.detail));
            }
            Finding {
                policy: format!("arch:{}", v.rule),
                repository: Some(repository.to_string()),
                message,
                file: Some(v.file.clone()),
                line: v.line.map(|l| l as usize),
                action: Some(format!("Quita ese import o pasa por un módulo que sí pueda usarse desde ahí. Las reglas se leen y se cambian en {WHERE}; cambiarlas es de una persona.")),
                ..Default::default()
            }
        })
        .collect();
    let mut result = PolicyResult::new(policy, "G2", Some(repository), if findings.is_empty() { "passed" } else { "failed" });
    result.mandatory = mandatory;
    result.provides = vec!["architecture".into()];
    result.metrics.insert("imports".into(), outcome.imports as f64);
    result.metrics.insert(FILES_METRIC.into(), outcome.files as f64);
    result.metrics.insert(UNREAD_METRIC.into(), outcome.unread as f64);
    result.metrics.insert("violations".into(), findings.len() as f64);
    result.duration_ms = outcome.millis;
    result.findings = findings;
    Some(result)
}

/// What the rules add to a verification of `root` (the project's folder, or a worktree of it).
/// Nothing when the repository has no rules. Rules nobody approved here are not applied and say
/// so without failing the change; approved rules that were edited since fail it. Where the file
/// is not there at all — deleted, or a worktree made before it was committed — the rules a person
/// approved still apply, as approved: removing the file is not a way out of them.
///
/// `approval` is the repository's ([`store::architecture_approval`]), read by the caller: this
/// reads the code map, and is not to be waited for with the database in hand.
pub fn results(approval: Option<store::Approval>, repository: &str, root: &Path) -> Vec<PolicyResult> {
    results_in(&crate::paths::harness_profiles_dir(), approval, repository, root)
}

fn results_in(base: &Path, approval: Option<store::Approval>, repository: &str, root: &Path) -> Vec<PolicyResult> {
    let (path, _) = location_in(base, root);
    let current = std::fs::read_to_string(&path).ok().map(|text| super::sha256(text.as_bytes()));
    let repo = Some(repository);
    let stopped = |status: &str, mandatory: bool, message: &str, action: &str| {
        let mut result = PolicyResult::new(POLICY, "G2", repo, status);
        result.mandatory = mandatory;
        result.findings = vec![Finding { action: Some(action.to_string()), ..Finding { policy: POLICY.into(), repository: repo.map(str::to_string), message: message.to_string(), ..Default::default() } }];
        vec![result]
    };
    let Some(approval) = approval else {
        return match current {
            None => Vec::new(),
            Some(_) => stopped(
                "error",
                false,
                "Este repositorio trae reglas de arquitectura que nadie ha aprobado aquí: todavía no se aplican.",
                &format!("Una persona las lee y las aprueba en {WHERE}."),
            ),
        };
    };
    if current.as_deref().is_some_and(|digest| digest != approval.digest) {
        return stopped("failed", true, "Las reglas de arquitectura cambiaron desde que una persona las aprobó.", &format!("Una persona revisa las reglas y las aprueba otra vez en {WHERE}."));
    }
    let set = match rules::parse(&approval.body) {
        Ok(set) => set,
        Err(error) => return stopped("error", true, &error, &format!("Una persona corrige las reglas en {WHERE}.")),
    };
    match run(&set, root) {
        Ok(outcome) => [result_for(POLICY, repository, true, &outcome, &set), result_for(POLICY_ADVISORY, repository, false, &outcome, &set)].into_iter().flatten().collect(),
        Err(error) => stopped("error", true, &format!("No se pudo leer el mapa de código para comprobar las reglas: {error}"), "Vuelve a verificar."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::candidate::Scratch;

    fn project(root: &Path) -> Project {
        serde_json::from_value(serde_json::json!({
            "id": "p", "workspace_id": "w", "name": "Tienda", "local_path": root.to_string_lossy(), "remote_url": null,
            "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
            "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
            "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
        }))
        .unwrap()
    }

    fn shop() -> Scratch {
        crate::harness::candidate::tests::repo(&[
            ("orders/api.ts", "import { invoice } from '../billing/invoice';\nexport const place = () => invoice();\n"),
            ("billing/invoice.ts", "export const invoice = () => 1;\n"),
            ("shared/money.ts", "export const money = 1;\n"),
        ])
    }

    fn rule(severity: &str) -> RuleSet {
        rules::parse(&format!("rules:\n  - name: orders-no-billing\n    kind: forbid\n    from: orders\n    to: billing\n    reason: Se hablan por eventos.\n    severity: {severity}\n")).unwrap()
    }

    #[test]
    fn saved_rules_are_approved_checked_and_held_against_edits() {
        let repo = shop();
        let root = repo.path();
        let base = Scratch::new("arch-profiles").unwrap();
        let conn = store::test_conn();
        let project = project(root);
        assert!(results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root).is_empty(), "no rules, nothing added");

        write_in(base.path(), &conn, &project, &rule("blocking"), None, "ana").unwrap();
        let status = status_in(base.path(), &conn, &project);
        assert_eq!((status.location, status.approved, status.approved_by.as_str(), status.rules.rules.len()), (ProfileWhere::Codeflow, true, "ana", 1));
        assert!(!root.join(".harness").exists(), "kept in CodeFlow unless the person says the repository");

        let found = results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].policy.as_str(), found[0].status.as_str(), found[0].mandatory), (POLICY, "failed", true));
        let finding = &found[0].findings[0];
        assert_eq!((finding.policy.as_str(), finding.file.as_deref(), finding.line), ("arch:orders-no-billing", Some("orders/api.ts"), Some(1)));
        assert!(finding.message.starts_with("orders/api.ts importa billing/invoice.ts: «orders» no puede importar de «billing»\nRegla «orders-no-billing». Motivo: Se hablan por eventos."), "{}", finding.message);

        // The same rule as advice reports under its own result and fails nothing.
        write_in(base.path(), &conn, &project, &rule("advisory"), None, "ana").unwrap();
        let found = results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root);
        assert_eq!(found.iter().map(|r| (r.policy.as_str(), r.status.as_str(), r.mandatory)).collect::<Vec<_>>(), [(POLICY_ADVISORY, "failed", false)]);
        assert_eq!(crate::harness::verify::overall_status(&found), "passed");

        // Moved into the repository: one copy, still approved.
        write_in(base.path(), &conn, &project, &rule("blocking"), Some("repository"), "ana").unwrap();
        let (path, at) = location_in(base.path(), root);
        assert_eq!((at, path.clone()), (ProfileWhere::Repository, root.join(RULES_PATH)));
        assert!(!files::local_profile_path_in(base.path(), root).with_extension("architecture.yaml").exists());
        assert!(status_in(base.path(), &conn, &project).approved);

        // Edited behind the person's back: the change fails, and the weaker rules are not applied.
        std::fs::write(&path, "rules: []\n").unwrap();
        let found = results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root);
        assert_eq!((found[0].status.as_str(), found[0].mandatory), ("failed", true));
        assert!(found[0].findings[0].message.contains("cambiaron"));
        assert!(status_in(base.path(), &conn, &project).changed);
        // Deleted: the rules a person approved are still the rules.
        std::fs::remove_file(&path).unwrap();
        let found = results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root);
        assert_eq!((found[0].status.as_str(), found[0].findings[0].policy.as_str()), ("failed", "arch:orders-no-billing"));
        assert!(status_in(base.path(), &conn, &project).changed);

        // Saving no rules takes the file and the approval away.
        write_in(base.path(), &conn, &project, &RuleSet::default(), None, "ana").unwrap();
        assert!(results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root).is_empty());
    }

    #[test]
    fn rules_nobody_approved_here_are_said_and_not_applied() {
        let repo = shop();
        let root = repo.path();
        let base = Scratch::new("arch-profiles").unwrap();
        let conn = store::test_conn();
        let project = project(root);
        std::fs::create_dir_all(root.join(".harness")).unwrap();
        std::fs::write(root.join(RULES_PATH), rules::to_yaml(&rule("blocking"))).unwrap();
        let found = results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root);
        assert_eq!((found[0].status.as_str(), found[0].mandatory), ("error", false));
        assert_eq!(crate::harness::verify::overall_status(&found), "passed");
        let status = status_in(base.path(), &conn, &project);
        assert!(!status.approved && !status.changed && status.rules.rules.len() == 1);
        // Approving what was read makes them a check.
        store::approve_architecture(&conn, &project.id, &status.digest, &status.text, "ana").unwrap();
        assert_eq!(results_in(base.path(), store::architecture_approval(&conn, "p").unwrap(), "Tienda", root)[0].status, "failed");
    }
}
