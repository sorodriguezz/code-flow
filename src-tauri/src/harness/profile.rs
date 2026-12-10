//! A repository's quality profile: which checks judge a change, proposed from what the repository
//! declares and approved by a person. The approval is bound to the digest of the file's bytes, so
//! an agent that edits the profile to make its change pass gets `G0-PROFILE` failed, not a weaker
//! check. CodeFlow writes the profile into its own data, never into the repository, so it reaches
//! no commit or push; a repository that brings its own `.harness/quality.yaml` (HDP on its own) has
//! that one read instead (`files::profile_location`). With HDP on, the approved profile is also what the app's other surfaces run as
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
    propose_with(root, &on_path)
}

/// Whether a program of that name is on the PATH the app runs commands with.
fn on_path(tool: &str) -> bool {
    let Some(paths) = std::env::var_os("PATH") else { return false };
    std::env::split_paths(&paths).any(|dir| {
        let found = dir.join(tool);
        found.is_file() || (cfg!(windows) && ["exe", "cmd", "bat"].iter().any(|ext| found.with_extension(ext).is_file()))
    })
}

/// Scanners a profile offers when the machine has them: static analysis and a credential scan,
/// which no repository declares in its scripts. Each is **advisory** in the proposal — it reports
/// and does not fail the change — because how strict a scanner should be is the team's to decide
/// when it reads the profile; the person raises it to `blocking` there. What needs a running
/// target (a DAST scan, a load test) is not proposed: there is nothing here to point it at.
const SCANNERS: [(&str, &str, &str, &str); 2] = [
    ("semgrep", "semgrep", "semgrep scan --config auto --error --quiet", "sast"),
    ("gitleaks", "gitleaks", "gitleaks detect --no-git --no-banner --redact", "secrets"),
];

fn propose_with(root: &Path, has: &dyn Fn(&str) -> bool) -> Option<String> {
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
    // A repository with nothing of its own to run gets no profile: a scanner alone is not one.
    if checks.is_empty() {
        return None;
    }
    for (id, tool, command, provides) in SCANNERS {
        if has(tool) && !checks.iter().any(|c| c.id == id) {
            checks.push(QualityCheck {
                id: id.into(),
                kind: None,
                gate: "G2".into(),
                severity: "advisory".into(),
                required_from: "low".into(),
                provides: vec![provides.into()],
                timeout_seconds: 600,
                command: Some(command.into()),
                ratchet: None,
                targets: Vec::new(),
                test_command: None,
                max_mutants: 50,
                minimum_score: 100.0,
            });
        }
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
    /// Where the profile is read from, or would be written to when there is none.
    pub location: files::ProfileWhere,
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
    /// The repository's architecture rules ([`super::architecture`]): how many there are, and
    /// whether the file is the one a person approved — approved rules are a check even where
    /// there is no profile to run.
    pub architecture_rules: usize,
    pub architecture_approved: bool,
}

/// Puts back an approved profile whose file is gone — not in the repository, not in CodeFlow's data —
/// from the text the approval keeps, into CodeFlow's data (never the repository). Profiles approved
/// before they moved to CodeFlow's data lived in the repository as an untracked file, and a clean
/// or a fresh clone takes that away; without this, every verification after it failed on a profile
/// nobody changed. Only the exact text approved is written (its digest is checked), and nothing is
/// written over a file that exists, so a changed profile still needs a person's approval. `true`
/// when it wrote one.
pub fn restore_approved(root: &Path, approval: &store::Approval) -> bool {
    restore_approved_in(&crate::paths::harness_profiles_dir(), root, approval)
}

fn restore_approved_in(base: &Path, root: &Path, approval: &store::Approval) -> bool {
    let (path, location) = files::profile_location_in(base, root);
    if location != files::ProfileWhere::Codeflow || path.exists() || approval.body.trim().is_empty() {
        return false;
    }
    if super::sha256(approval.body.as_bytes()) != approval.digest {
        return false;
    }
    std::fs::create_dir_all(path.parent().unwrap_or(base)).is_ok() && std::fs::write(&path, &approval.body).is_ok()
}

pub fn status(conn: &Connection, project: &Project) -> Status {
    let root = Path::new(&project.local_path);
    let (enabled, source) = super::state_for(conn, project);
    let approval = store::approval(conn, &project.id).ok().flatten();
    if let Some(approval) = &approval {
        restore_approved(root, approval);
    }
    let (path, location) = files::profile_location(root);
    let (text, digest, error, checks) = match files::read_profile(root) {
        Ok(Some((digest, text, profile))) => (text, digest, None, profile.checks),
        Ok(None) => (String::new(), String::new(), None, Vec::new()),
        Err(e) => (std::fs::read_to_string(&path).unwrap_or_default(), String::new(), Some(e.message), Vec::new()),
    };
    let approved = !digest.is_empty() && approval.as_ref().is_some_and(|a| a.digest == digest);
    let architecture = super::architecture::status(conn, project);
    Status {
        architecture_rules: architecture.rules.rules.len(),
        architecture_approved: architecture.approved,
        project_id: project.id.clone(),
        repository: super::repository_id(project),
        enabled,
        source,
        proposal: if text.is_empty() { propose(root) } else { None },
        text,
        location,
        digest,
        error,
        approval,
        approved,
        standalone_hdp: standalone_hdp(root),
        checks,
    }
}

/// Writes the proposal (or `text`) as the repository's profile, in CodeFlow's own data and never in
/// the repository, so it reaches no commit or push. A repository that brings its own profile keeps
/// it: nothing is written over a file the person or their team wrote. The person still has to
/// approve it.
pub fn write(project: &Project, text: Option<&str>) -> Result<String> {
    write_in(&crate::paths::harness_profiles_dir(), project, text)
}

fn write_in(base: &Path, project: &Project, text: Option<&str>) -> Result<String> {
    let root = Path::new(&project.local_path);
    if root.join(files::PROFILE_PATH).is_file() {
        return Err(Refusal::new(format!("{} already has its own {}: that one is used", project.name, files::PROFILE_PATH)));
    }
    let path = files::local_profile_path_in(base, root);
    let text = match text {
        Some(text) => text.to_string(),
        None => propose(root).ok_or_else(|| Refusal::new("no test, lint or type check was found in this repository to propose"))?,
    };
    if text.trim().is_empty() {
        return Err(Refusal::new("the profile is empty"));
    }
    files::parse_profile(&text)?;
    std::fs::create_dir_all(path.parent().unwrap_or(base)).map_err(|e| Refusal::new(e.to_string()))?;
    std::fs::write(&path, &text).map_err(|e| Refusal::new(e.to_string()))?;
    Ok(super::sha256(text.as_bytes()))
}

/// A person approves the profile as it is in the repository now. `expected` is the digest the
/// person was shown: a file that changed in between is refused, so what is approved is what was read.
pub fn approve(conn: &Connection, project: &Project, expected: &str, by: &str) -> Result<()> {
    let root = Path::new(&project.local_path);
    let Some((digest, text, _)) = files::read_profile(root)? else {
        return Err(Refusal::new(format!("{} has no quality profile yet", project.name)));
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

    fn project(root: &Path) -> Project {
        serde_json::from_value(serde_json::json!({
            "id": "p", "workspace_id": "w", "name": "Repo", "local_path": root.to_string_lossy(), "remote_url": null,
            "color": "", "icon": "", "ado_org": null, "ado_project": null, "ado_repo_id": null,
            "github_owner": null, "github_repo": null, "github_host": null, "gitlab_project": null,
            "gitlab_host": null, "sort_order": 0, "created_at": "", "bitbucket_workspace": null, "bitbucket_repo": null
        }))
        .unwrap()
    }

    #[test]
    fn an_approved_profile_whose_file_is_gone_is_put_back_from_the_approval() {
        let repo = crate::harness::candidate::tests::repo(&[("package.json", "{}")]);
        let root = repo.path();
        let base = crate::harness::candidate::Scratch::new("hdp-restore").unwrap();
        let body = "apiVersion: x\nchecks: []\n".to_string();
        let approval = store::Approval { project_id: "p".into(), digest: crate::harness::sha256(body.as_bytes()), body: body.clone(), approved_by: "a".into(), approved_at: "t".into() };
        assert!(restore_approved_in(base.path(), root, &approval));
        let (path, at) = files::profile_location_in(base.path(), root);
        assert_eq!(at, files::ProfileWhere::Codeflow);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), body);
        assert!(!root.join(".harness").exists(), "never into the repository");

        // A file that exists — changed or not — is never written over.
        std::fs::write(&path, "changed").unwrap();
        assert!(!restore_approved_in(base.path(), root, &approval));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "changed");

        // An approval whose text does not match its digest writes nothing.
        std::fs::remove_file(&path).unwrap();
        let forged = store::Approval { body: "otro".into(), ..approval };
        assert!(!restore_approved_in(base.path(), root, &forged));
        assert!(!path.exists());
    }

    #[test]
    fn the_profile_is_kept_in_codeflow_and_never_in_the_repository() {
        let repo = crate::harness::candidate::tests::repo(&[("package.json", r#"{"scripts":{"test":"vitest run"}}"#)]);
        let root = repo.path();
        let base = crate::harness::candidate::Scratch::new("hdp-profiles").unwrap();
        write_in(base.path(), &project(root), None).unwrap();
        assert!(!root.join(".harness").exists(), "nothing is written into the repository");
        let status = std::process::Command::new("git").current_dir(root).args(["status", "--porcelain"]).output().unwrap();
        assert!(status.stdout.is_empty(), "{}", String::from_utf8_lossy(&status.stdout));
        let (path, at) = files::profile_location_in(base.path(), root);
        assert_eq!(at, files::ProfileWhere::Codeflow);
        assert!(path.starts_with(base.path()) && path.is_file());

        // A worktree of the repository reads the same profile.
        let wt = crate::harness::candidate::Scratch::new("hdp-wt").unwrap();
        let wt_root = wt.path().join("tree");
        let out = std::process::Command::new("git").current_dir(root).args(["worktree", "add", "-q", "-b", "item"]).arg(&wt_root).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert_eq!(files::profile_location_in(base.path(), &wt_root).0, path);

        // A repository that brings its own profile keeps it: it is read, and nothing is written over it.
        std::fs::create_dir_all(root.join(".harness")).unwrap();
        std::fs::write(root.join(files::PROFILE_PATH), std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(files::profile_location_in(base.path(), root).1, files::ProfileWhere::Repository);
        assert!(write_in(base.path(), &project(root), None).is_err());
    }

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
        let text = propose_with(root, &|_| false).unwrap();
        let profile = files::parse_profile(&text).unwrap();
        let ids: Vec<&str> = profile.checks.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, vec!["unit", "integration", "lint", "typecheck"]);
        // With the scanners installed they are offered too — advisory, so they report and do not
        // fail a change until the person says so — and only the ones this machine has.
        let with = files::parse_profile(&propose_with(root, &|tool| tool == "gitleaks").unwrap()).unwrap();
        let scan = with.checks.last().unwrap();
        assert_eq!((with.checks.len(), scan.id.as_str(), scan.severity.as_str(), scan.mandatory()), (5, "gitleaks", "advisory", false));
        let both = files::parse_profile(&propose_with(root, &|_| true).unwrap()).unwrap();
        assert_eq!(both.checks.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["unit", "integration", "lint", "typecheck", "semgrep", "gitleaks"]);
        // A repository with nothing of its own to run is not given a profile made of scanners.
        let empty = crate::harness::candidate::Scratch::new("hdp-propose-empty").unwrap();
        assert!(propose_with(empty.path(), &|_| true).is_none());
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
