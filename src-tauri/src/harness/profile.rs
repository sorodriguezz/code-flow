//! A repository's quality profile: which checks judge a change, proposed from what the repository
//! declares and approved by a person. The approval is bound to the digest of the file's bytes, so
//! an agent that edits `.harness/quality.yaml` to make its change pass gets `G0-PROFILE` failed, not
//! a weaker check. With HDP on, the approved profile is also what the app's other surfaces run as
//! the repository's checks (the teams' «Pruebas», the trusted checks of a hybrid task).

use std::path::Path;

use rusqlite::Connection;
use serde::Serialize;

use super::files::{self, QualityCheck};
use super::{store, Refusal, Result};
use crate::db::models::Project;

/// A profile proposed from the repository: the checks the app finds (`team::intelligence::detect_suites`),
/// with HDP's gates and capabilities. A proposal for a person, never applied on its own.
pub fn propose(root: &Path) -> Option<String> {
    let suites = crate::team::intelligence::detect_suites(root);
    let mut checks: Vec<QualityCheck> = Vec::new();
    for suite in suites {
        let (id, gate, provides, required_from): (&str, &str, &[&str], &str) = match (suite.kind.as_str(), suite.label.as_str()) {
            ("unit", _) => ("unit", "G1", &["unit", "boundary"], "low"),
            ("other", _) => ("test", "G1", &["unit"], "low"),
            ("lint", "Tipos") => ("typecheck", "G2", &["typecheck"], "low"),
            ("lint", _) => ("lint", "G2", &["lint"], "low"),
            ("integration", _) => ("integration", "G3", &["integration"], "medium"),
            // An e2e suite usually needs a browser or a running service the copy does not have.
            _ => continue,
        };
        let mut id = id.to_string();
        let mut n = 2;
        while checks.iter().any(|c| c.id == id) {
            id = format!("{}-{n}", id.trim_end_matches(|c: char| c.is_ascii_digit() || c == '-'));
            n += 1;
        }
        checks.push(QualityCheck {
            id,
            kind: None,
            gate: gate.into(),
            severity: "blocking".into(),
            required_from: required_from.into(),
            provides: provides.iter().map(|s| s.to_string()).collect(),
            timeout_seconds: if suite.kind == "integration" { 900 } else { 300 },
            command: Some(suite.command),
            ratchet: None,
            targets: Vec::new(),
            test_command: None,
            max_mutants: 50,
            minimum_score: 100.0,
        });
    }
    if checks.is_empty() {
        return None;
    }
    // Installed dependencies are read where they are, not copied into every candidate.
    let link: Vec<String> = ["node_modules", ".venv", "vendor"].iter().filter(|l| root.join(l).is_dir()).map(|l| l.to_string()).collect();
    Some(files::write_profile_yaml(&link, &checks))
}

/// Everything the settings pane shows about one repository.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub project_id: String,
    pub repository: String,
    pub enabled: bool,
    pub source: super::Source,
    /// The profile file's text, or empty when there is none.
    pub text: String,
    pub digest: String,
    /// Why the file cannot be used, when it cannot.
    pub error: Option<String>,
    pub approval: Option<store::Approval>,
    /// The file is the one approved.
    pub approved: bool,
    /// A proposal, when the repository has no profile yet.
    pub proposal: Option<String>,
    /// The repository is also prepared for HDP on its own (`hdp integrate`): its `.mcp.json` or
    /// Codex config names an `hdp` server.
    pub standalone_hdp: bool,
    pub checks: Vec<QualityCheck>,
}

pub fn status(conn: &Connection, project: &Project) -> Status {
    let root = Path::new(&project.local_path);
    let (enabled, source) = super::state_for(conn, project);
    let approval = store::approval(conn, &project.id).ok().flatten();
    let (text, digest, error, checks) = match files::read_profile(root) {
        Ok(Some((digest, text, profile))) => (text, digest, None, profile.checks),
        Ok(None) => (String::new(), String::new(), None, Vec::new()),
        Err(e) => (std::fs::read_to_string(root.join(files::PROFILE_PATH)).unwrap_or_default(), String::new(), Some(e.message), Vec::new()),
    };
    let approved = !digest.is_empty() && approval.as_ref().is_some_and(|a| a.digest == digest);
    Status {
        project_id: project.id.clone(),
        repository: super::repository_id(project),
        enabled,
        source,
        proposal: if text.is_empty() { propose(root) } else { None },
        text,
        digest,
        error,
        approval,
        approved,
        standalone_hdp: standalone_hdp(root),
        checks,
    }
}

/// Writes the proposal (or `text`) as the repository's profile — only where there is none, so a
/// file the person wrote is never overwritten. The person still has to approve it.
pub fn write(project: &Project, text: Option<&str>) -> Result<String> {
    let root = Path::new(&project.local_path);
    let path = root.join(files::PROFILE_PATH);
    let text = match text {
        Some(text) => text.to_string(),
        None => propose(root).ok_or_else(|| Refusal::new("no test, lint or type check was found in this repository to propose"))?,
    };
    files::parse_profile(&text)?;
    if path.exists() && text.is_empty() {
        return Err(Refusal::new("the profile is empty"));
    }
    std::fs::create_dir_all(path.parent().unwrap_or(root)).map_err(|e| Refusal::new(e.to_string()))?;
    std::fs::write(&path, &text).map_err(|e| Refusal::new(e.to_string()))?;
    Ok(super::sha256(text.as_bytes()))
}

/// A person approves the profile as it is in the repository now. `expected` is the digest the
/// person was shown: a file that changed in between is refused, so what is approved is what was read.
pub fn approve(conn: &Connection, project: &Project, expected: &str, by: &str) -> Result<()> {
    let root = Path::new(&project.local_path);
    let Some((digest, text, _)) = files::read_profile(root)? else {
        return Err(Refusal::new(format!("{} has no {}", project.name, files::PROFILE_PATH)));
    };
    if digest != expected {
        return Err(Refusal::new("the profile changed since it was shown: read it again before approving"));
    }
    store::approve(conn, &project.id, &digest, &text, by)?;
    Ok(())
}

/// The commands of the approved profile, when HDP is on for the repository and the file is still
/// the approved one — what the other surfaces run as the repository's checks.
pub fn approved_commands(conn: &Connection, project: &Project) -> Option<Vec<(String, String)>> {
    if !super::enabled_for(conn, project) {
        return None;
    }
    let approval = store::approval(conn, &project.id).ok().flatten()?;
    let (digest, _, _) = files::read_profile(Path::new(&project.local_path)).ok().flatten()?;
    if digest != approval.digest {
        return None;
    }
    let profile = files::parse_profile(&approval.body).ok()?;
    Some(
        profile
            .checks
            .into_iter()
            .filter(|c| !c.is_mutation() && c.required_from == "low")
            .filter_map(|c| c.command.map(|command| (c.id, command)))
            .collect(),
    )
}

/// Whether `root` is prepared for HDP on its own: an `hdp` server in `.mcp.json` or
/// `.codex/config.toml`, as `hdp integrate` writes them.
pub fn standalone_hdp(root: &Path) -> bool {
    let mcp = std::fs::read_to_string(root.join(".mcp.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .is_some_and(|v| v.pointer("/mcpServers/hdp").is_some());
    let codex = std::fs::read_to_string(root.join(".codex/config.toml")).is_ok_and(|t| t.contains("[mcp_servers.hdp]"));
    mcp || codex
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proposes_from_package_scripts_with_hdp_gates() {
        let dir = crate::harness::candidate::Scratch::new("hdp-propose").unwrap();
        let root = dir.path();
        std::fs::write(
            root.join("package.json"),
            r#"{"packageManager":"pnpm@9","scripts":{"test":"vitest run","lint":"eslint .","typecheck":"tsc --noEmit","test:integration":"x"}}"#,
        )
        .unwrap();
        std::fs::create_dir_all(root.join("node_modules")).unwrap();
        let text = propose(root).unwrap();
        let profile = files::parse_profile(&text).unwrap();
        let ids: Vec<&str> = profile.checks.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["unit", "integration", "lint", "typecheck"]);
        assert_eq!(profile.checks[0].command.as_deref(), Some("pnpm test"));
        assert_eq!(profile.checks[1].required_from, "medium");
        assert_eq!(profile.environment.link, vec!["node_modules"]);
    }

    #[test]
    fn standalone_hdp_is_detected() {
        let dir = crate::harness::candidate::Scratch::new("hdp-standalone").unwrap();
        assert!(!standalone_hdp(dir.path()));
        std::fs::write(dir.path().join(".mcp.json"), r#"{"mcpServers":{"hdp":{"command":"node"}}}"#).unwrap();
        assert!(standalone_hdp(dir.path()));
    }
}
