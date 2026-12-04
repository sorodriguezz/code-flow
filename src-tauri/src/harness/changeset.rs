//! Change sets: one change across several repositories, held together. There is no distributed
//! transaction across repositories, so each one keeps its own state, and the set as a whole moves
//! only on evidence: verified in composition (every repository's candidate at once, the contracts
//! between them compared), approved by a person **bound to that composition's digest**, and
//! delivered in dependency order — what is depended on first — as a patch per repository, never as
//! a commit in the person's tree (the commit is the person's act). A delivery that stops half-way
//! leaves the set `partially_delivered` until [`reconcile`] finds out what happened.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::store::{self, TaskRow};
use super::{evidence, system, Refusal, Result};
use crate::db::models::Project;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoState {
    pub repository: String,
    /// `pending`, `verified`, `delivered`, `failed`.
    pub state: String,
    pub digest: String,
    #[serde(default)]
    pub files: Vec<String>,
    #[serde(default)]
    pub patch: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSet {
    pub id: String,
    pub workspace_id: String,
    pub r#ref: String,
    pub task_id: String,
    /// `prepared`, `verified`, `approved`, `delivered`, `partially_delivered`, `abandoned`.
    pub state: String,
    pub repos: Vec<RepoState>,
    /// Digest of every repository's candidate digest, in order: what an approval is bound to.
    pub composition: String,
    pub report: Value,
    pub approved_by: Option<String>,
    pub approved_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

fn from_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<ChangeSet> {
    Ok(ChangeSet {
        id: r.get(0)?,
        workspace_id: r.get(1)?,
        r#ref: r.get(2)?,
        task_id: r.get(3)?,
        state: r.get(4)?,
        repos: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(),
        composition: r.get(6)?,
        report: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or(Value::Null),
        approved_by: r.get(8)?,
        approved_at: r.get(9)?,
        created_at: r.get(10)?,
        updated_at: r.get(11)?,
    })
}

const COLUMNS: &str = "id, workspace_id, ref, task_id, state, repos, composition, report, approved_by, approved_at, created_at, updated_at";

pub fn get(conn: &Connection, id: &str) -> rusqlite::Result<Option<ChangeSet>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM harness_changesets WHERE id = ?1"), [id], from_row).optional()
}

pub fn of_task(conn: &Connection, task_id: &str) -> rusqlite::Result<Option<ChangeSet>> {
    conn.query_row(&format!("SELECT {COLUMNS} FROM harness_changesets WHERE task_id = ?1 ORDER BY created_at DESC LIMIT 1"), [task_id], from_row).optional()
}

pub fn list(conn: &Connection, workspace_id: &str) -> rusqlite::Result<Vec<ChangeSet>> {
    let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM harness_changesets WHERE workspace_id = ?1 ORDER BY created_at DESC LIMIT 100"))?;
    let rows = stmt.query_map([workspace_id], from_row)?.collect();
    rows
}

fn save(conn: &Connection, set: &ChangeSet) -> rusqlite::Result<()> {
    conn.execute(
        &format!("INSERT OR REPLACE INTO harness_changesets ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"),
        params![
            set.id,
            set.workspace_id,
            set.r#ref,
            set.task_id,
            set.state,
            serde_json::to_string(&set.repos).unwrap_or_else(|_| "[]".into()),
            set.composition,
            set.report.to_string(),
            set.approved_by,
            set.approved_at,
            set.created_at,
            set.updated_at
        ],
    )?;
    Ok(())
}

fn composition(repos: &[RepoState]) -> String {
    let joined: Vec<String> = repos.iter().map(|r| format!("{}={}", r.repository, r.digest)).collect();
    super::sha256(joined.join("\n").as_bytes())
}

/// Prepares the change set of a task that writes more than one repository — or one, when its
/// contracts have consumers elsewhere — in the order the system graph gives.
pub fn prepare(conn: &Connection, task: &TaskRow, projects: &[Project]) -> Result<ChangeSet> {
    let spec = super::tasks::spec_of(task);
    if spec.scope.write.is_empty() {
        return Err(Refusal::new(format!("{} writes no repository: there is nothing to deliver", task.r#ref)));
    }
    let graph = system::discover(projects);
    let (order, cycle) = graph.order(&spec.scope.write);
    let mut repos = Vec::new();
    for id in &order {
        let project = super::find(projects, id).ok_or_else(|| Refusal::new(format!("{id} is not a repository of this workspace with HDP on")))?;
        let root = Path::new(&project.local_path);
        let baseline = task.baselines.get(id).and_then(Value::as_str).unwrap_or("HEAD");
        repos.push(RepoState {
            repository: id.clone(),
            state: "pending".into(),
            digest: super::candidate::digest(root)?,
            files: super::candidate::changed_files(root, baseline)?,
            patch: None,
            detail: None,
        });
    }
    let now = super::now();
    let existing = of_task(conn, &task.id)?.filter(|s| s.state != "abandoned" && s.state != "delivered");
    let set = ChangeSet {
        id: existing.as_ref().map_or_else(|| uuid::Uuid::new_v4().to_string(), |s| s.id.clone()),
        workspace_id: task.workspace_id.clone(),
        r#ref: match &existing {
            Some(s) => s.r#ref.clone(),
            None => store::next_ref(conn, &task.workspace_id, "CHANGE", "harness_changesets")?,
        },
        task_id: task.id.clone(),
        state: "prepared".into(),
        composition: composition(&repos),
        repos,
        report: json!({ "order": order, "cycle": cycle }),
        approved_by: None,
        approved_at: None,
        created_at: existing.map_or(now.clone(), |s| s.created_at),
        updated_at: now,
    };
    save(conn, &set)?;
    Ok(set)
}

/// Verifies the set in composition: the task's verification over every repository at once (which
/// is what `task_verify` already does across a scope), plus the contract impact. Async: it runs the
/// checks. The verdict binds the composition it judged.
pub async fn verify(set_id: &str, projects: &[Project]) -> Result<ChangeSet> {
    let (mut set, task) = crate::ai_usage::with_conn(|conn| -> Result<(ChangeSet, TaskRow)> {
        let set = get(conn, set_id)?.ok_or_else(|| Refusal::new("no such change set"))?;
        let task = store::task(conn, &set.task_id)?.ok_or_else(|| Refusal::new("the task of the change set is gone"))?;
        Ok((set, task))
    })
    .ok_or_else(|| Refusal::new("CodeFlow is not ready yet"))??;
    let verification = evidence::verify_task(&task, projects).await?;
    let graph = system::discover(projects);
    let impact = system::impact(&graph, &task, projects);
    let breaking_unverified: Vec<String> = impact
        .contracts
        .iter()
        .filter(|c| c.verdict == "breaking" || c.verdict == "unknown")
        .flat_map(|c| c.consumers.iter().filter(|consumer| impact.unverified_consumers.contains(consumer)).map(move |consumer| format!("{} → {consumer}", c.contract)))
        .collect();
    let judged: BTreeMap<String, String> = serde_json::from_value(verification.candidates.clone()).unwrap_or_default();
    for repo in set.repos.iter_mut() {
        repo.digest = judged.get(&repo.repository).cloned().unwrap_or_default();
        repo.state = if verification.status == "passed" { "verified" } else { "failed" }.into();
    }
    set.composition = composition(&set.repos);
    let passed = verification.status == "passed" && breaking_unverified.is_empty();
    set.state = if passed { "verified" } else { "prepared" }.into();
    set.report = json!({
        "verification": verification.id,
        "verdict": verification.status,
        "impact": impact,
        "breakingForUnverifiedConsumers": breaking_unverified,
        "order": set.report.get("order").cloned().unwrap_or(Value::Null),
    });
    set.updated_at = super::now();
    crate::ai_usage::with_conn(|conn| save(conn, &set)).ok_or_else(|| Refusal::new("CodeFlow is not ready yet"))??;
    Ok(set)
}

/// A person approves the set as verified — refused when any repository changed since.
pub fn approve(conn: &Connection, set_id: &str, projects: &[Project], by: &str) -> Result<ChangeSet> {
    let mut set = get(conn, set_id)?.ok_or_else(|| Refusal::new("no such change set"))?;
    if set.state != "verified" {
        return Err(Refusal::new(format!("{} is {}: only a verified change set is approved", set.r#ref, set.state)));
    }
    for repo in &set.repos {
        let now = super::find(projects, &repo.repository).and_then(|p| super::candidate::digest(Path::new(&p.local_path)).ok());
        if now.as_deref() != Some(repo.digest.as_str()) {
            return Err(Refusal::new(format!("{} changed since it was verified: verify the change set again", repo.repository)));
        }
    }
    set.state = "approved".into();
    set.approved_by = Some(by.to_string());
    set.approved_at = Some(super::now());
    set.updated_at = super::now();
    save(conn, &set)?;
    Ok(set)
}

/// Delivers an approved set: one patch per repository, in order, into `folder`; each repository's
/// working tree keeps its changes uncommitted. A repository whose files changed since the approval
/// stops the delivery there.
pub fn deliver(conn: &Connection, set_id: &str, projects: &[Project], folder: &Path) -> Result<ChangeSet> {
    let mut set = get(conn, set_id)?.ok_or_else(|| Refusal::new("no such change set"))?;
    if set.state != "approved" && set.state != "partially_delivered" {
        return Err(Refusal::new(format!("{} is {}: it is delivered once a person approves it", set.r#ref, set.state)));
    }
    let task = store::task(conn, &set.task_id)?.ok_or_else(|| Refusal::new("the task of the change set is gone"))?;
    std::fs::create_dir_all(folder).map_err(|e| Refusal::new(e.to_string()))?;
    let mut stopped = false;
    for repo in set.repos.iter_mut() {
        if repo.state == "delivered" {
            continue;
        }
        if stopped {
            repo.state = "pending".into();
            continue;
        }
        let Some(project) = super::find(projects, &repo.repository) else {
            repo.state = "failed".into();
            repo.detail = Some("not a repository of this workspace any more".into());
            stopped = true;
            continue;
        };
        let root = Path::new(&project.local_path);
        if super::candidate::digest(root).ok().as_deref() != Some(repo.digest.as_str()) {
            repo.state = "failed".into();
            repo.detail = Some("its files changed after the approval".into());
            stopped = true;
            continue;
        }
        let baseline = task.baselines.get(&repo.repository).and_then(Value::as_str).unwrap_or("HEAD");
        match patch(root, baseline, &folder.join(format!("{}-{}.patch", set.r#ref, safe(&repo.repository)))) {
            Ok(path) => {
                repo.state = "delivered".into();
                repo.patch = Some(path.to_string_lossy().into_owned());
            }
            Err(e) => {
                repo.state = "failed".into();
                repo.detail = Some(e.message);
                stopped = true;
            }
        }
    }
    set.state = if set.repos.iter().all(|r| r.state == "delivered") { "delivered" } else { "partially_delivered" }.into();
    set.updated_at = super::now();
    save(conn, &set)?;
    if set.state == "delivered" {
        store::set_task_status(conn, &task.id, "delivered")?;
    }
    Ok(set)
}

/// After a stop half-way: what each repository holds now, before anything is repeated.
pub fn reconcile(conn: &Connection, set_id: &str, projects: &[Project]) -> Result<ChangeSet> {
    let mut set = get(conn, set_id)?.ok_or_else(|| Refusal::new("no such change set"))?;
    for repo in set.repos.iter_mut() {
        let now = super::find(projects, &repo.repository).and_then(|p| super::candidate::digest(Path::new(&p.local_path)).ok());
        repo.detail = Some(match (&repo.state[..], now.as_deref() == Some(repo.digest.as_str())) {
            ("delivered", true) => "delivered; the files are as approved".into(),
            ("delivered", false) => "delivered; the files changed since".into(),
            (_, true) => "not delivered; the files are as approved, it can be delivered".into(),
            (_, false) => "not delivered; the files changed since the approval: verify and approve again".into(),
        });
    }
    set.updated_at = super::now();
    save(conn, &set)?;
    Ok(set)
}

pub fn abandon(conn: &Connection, set_id: &str) -> Result<()> {
    conn.execute("UPDATE harness_changesets SET state = 'abandoned', updated_at = ?2 WHERE id = ?1", params![set_id, super::now()])?;
    Ok(())
}

fn safe(name: &str) -> String {
    name.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

/// `git diff` of the working tree against `baseline`, untracked files included, into `path`.
fn patch(root: &Path, baseline: &str, path: &Path) -> Result<PathBuf> {
    let untracked = crate::proc::std_command("git").current_dir(root).args(["ls-files", "-z", "--others", "--exclude-standard"]).output().map_err(|e| Refusal::new(e.to_string()))?;
    let untracked: Vec<String> = String::from_utf8_lossy(&untracked.stdout).split('\0').filter(|f| !f.is_empty()).map(str::to_string).collect();
    // Intent-to-add makes untracked files part of the diff without staging their content.
    if !untracked.is_empty() {
        let mut cmd = crate::proc::std_command("git");
        cmd.current_dir(root).args(["add", "-N", "--"]).args(&untracked);
        let _ = cmd.output();
    }
    let out = crate::proc::std_command("git").current_dir(root).args(["diff", "--binary", baseline, "--"]).output().map_err(|e| Refusal::new(e.to_string()))?;
    if !untracked.is_empty() {
        let mut cmd = crate::proc::std_command("git");
        cmd.current_dir(root).args(["reset", "-q", "--"]).args(&untracked);
        let _ = cmd.output();
    }
    if !out.status.success() {
        return Err(Refusal::new(String::from_utf8_lossy(&out.stderr).trim().to_string()));
    }
    std::fs::write(path, &out.stdout).map_err(|e| Refusal::new(e.to_string()))?;
    Ok(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_patch_carries_new_files_and_leaves_the_tree_uncommitted() {
        let dir = crate::harness::candidate::tests::repo(&[("a.txt", "one")]);
        let root = dir.path();
        let base = crate::harness::candidate::head(root).unwrap();
        std::fs::write(root.join("a.txt"), "two").unwrap();
        std::fs::write(root.join("b.txt"), "new").unwrap();
        let out = crate::harness::candidate::Scratch::new("hdp-patch").unwrap();
        let path = patch(root, &base, &out.path().join("x.patch")).unwrap();
        let text = std::fs::read_to_string(path).unwrap();
        assert!(text.contains("+two") && text.contains("b.txt") && text.contains("+new"), "{text}");
        let status = std::process::Command::new("git").current_dir(root).args(["status", "--porcelain"]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&status.stdout), " M a.txt\n?? b.txt\n", "nothing staged, nothing committed");
    }
}
