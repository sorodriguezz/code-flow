//! Contracts of an API, for the window: which files of a repository are contracts, what changed
//! between two versions of one, and who in the workspace still uses what went away. The rules of
//! the comparison are in [`crate::api::contract`].
//!
//! A comparison made on a repository is kept as a run of «Estado del commit» (`contract`), on the branch and
//! the commit of its new side — so the pull request form shows it without asking again. Comparing
//! two pasted texts keeps nothing: there is no repository it is about.
//!
//! A contract is also read against a collection of the API client (`api_contract_check_collection`,
//! rules in [`crate::api::contract::usage`]): the requests come from the window, resolved the way
//! the client sends them, so that command is the window's alone — what it keeps is a verdict, and
//! a verdict on requests somebody made up would be a made-up verdict. A comparison can be handed
//! the same requests, to say which of them each breaking change reaches; that keeps nothing more.
//!
//! «Who uses it» is a first version: the names of what was removed, searched as text
//! (`git grep`) in the other repositories of the workspace. It finds a client that writes the
//! name; it cannot tell one that builds it at run time, and a common name finds too much — which
//! is why only names of four letters or more are searched, and only a few lines of each are shown.

use std::path::{Component, Path};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::api::contract::usage::{self, Affected, Sent, Usage};
use crate::api::contract::{self, Change, Format, Needle, Tally, Words};
use crate::db::models::Project;
use crate::db::Db;
use crate::quality::model::{source, NewRun, Run};

/// How many contract files of one repository are listed.
const MAX_FILES: usize = 200;
/// The largest contract read, from a file or from an address.
const MAX_TEXT: usize = 6 * 1024 * 1024;
/// How many contracts one branch check compares.
const MAX_CHANGED: usize = 20;
const MAX_REPOS: usize = 12;
const HITS_PER_NEEDLE: usize = 4;
const FETCH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractFile {
    pub path: String,
    pub format: Format,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub line: u32,
    pub text: String,
}

/// A repository of the workspace that still writes the name of something that was removed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Consumer {
    pub project_id: String,
    pub project_name: String,
    /// The change it is about: `DELETE /orders/{id}`.
    pub at: String,
    /// What was searched for.
    pub term: String,
    pub hits: Vec<Hit>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub path: String,
    pub format: Option<Format>,
    /// What the old side was read from: a revision, an address, or empty for a paste.
    pub base: String,
    /// What the new side was read from; empty is the working copy.
    pub head: String,
    pub changes: Vec<Change>,
    pub tally: Tally,
    pub consumers: Vec<Consumer>,
    /// The requests of a collection each breaking change reaches, when the comparison was handed one.
    pub affected: Vec<Affected>,
    /// Why this file could not be compared, when it could not.
    pub error: Option<String>,
    pub run: Option<Run>,
}

/// Where the contract a collection is checked against comes from.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ContractSource {
    /// A file of a repository: at `revision`, or in the working copy.
    #[serde(rename_all = "camelCase")]
    File { project_id: String, path: String, revision: Option<String> },
    /// What an address serves. `project_id` is the repository the result is about, when there is one.
    #[serde(rename_all = "camelCase")]
    Url { url: String, project_id: Option<String> },
    /// A paste; `name` is a file name that says what kind of contract it is.
    Text { text: String, name: String },
}

/// A collection of the API client read against a contract.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionCheck {
    /// The contract's file, or the last piece of its address.
    pub path: String,
    pub format: Format,
    /// What it was read from: a revision, an address, or empty for the working copy or a paste.
    pub from: String,
    pub usage: Usage,
    pub run: Option<Run>,
}

/// What a branch does to the contracts it touches.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchCheck {
    /// The commit both sides come from, which the old side is read at.
    pub base: String,
    pub head: String,
    pub files: Vec<Comparison>,
    pub run: Option<Run>,
}

fn words(app: &AppHandle) -> Words {
    Words { spanish: crate::tray::spanish(app) }
}

fn say(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// A path inside the repository: never an absolute one, never one that climbs out.
fn inside(path: &str) -> Result<&Path, String> {
    let rel = Path::new(path);
    if path.is_empty() || rel.is_absolute() || rel.components().any(|part| !matches!(part, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("'{path}' is not a path inside the repository"));
    }
    Ok(rel)
}

/// A contract's text at `revision`, or in the working copy when there is none. Empty when the
/// file is not there: a contract that is new, or one that was removed.
fn text_at(root: &str, revision: Option<&str>, path: &str) -> Result<String, String> {
    let rel = inside(path)?;
    let text = match revision.map(str::trim).filter(|revision| !revision.is_empty()) {
        Some(revision) => crate::git::diff::file_at_revision(root, revision, path)?.unwrap_or_default(),
        None => match std::fs::read(Path::new(root).join(rel)) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(error.to_string()),
        },
    };
    if text.len() > MAX_TEXT {
        return Err(format!("'{path}' is larger than {} MB", MAX_TEXT / 1024 / 1024));
    }
    Ok(text)
}

fn git_lines(root: &str, args: &[&str]) -> Vec<String> {
    crate::git::cli::run_in(root, args, &[]).ok().filter(|out| out.success).map(|out| out.stdout.split('\0').map(str::to_string).filter(|line| !line.is_empty()).collect()).unwrap_or_default()
}

fn rev(root: &str, name: &str) -> Option<String> {
    crate::git::cli::run_in(root, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")], &[]).ok().filter(|out| out.success).map(|out| out.stdout.trim().to_string()).filter(|sha| !sha.is_empty())
}

/// The contracts of a repository: tracked files that are one by their name, and for JSON and YAML
/// by what their first lines say.
fn contract_files(root: &str) -> Vec<ContractFile> {
    let mut out = Vec::new();
    for path in git_lines(root, &["ls-files", "-z"]).into_iter().filter(|path| contract::candidate(path)) {
        // Only the head is needed to tell an OpenAPI document from any other YAML.
        let head = std::fs::File::open(Path::new(root).join(&path))
            .ok()
            .map(|file| {
                use std::io::Read;
                let mut buffer = Vec::new();
                let _ = file.take(8192).read_to_end(&mut buffer);
                String::from_utf8_lossy(&buffer).into_owned()
            })
            .unwrap_or_default();
        if let Some(format) = contract::detect(&path, &head) {
            out.push(ContractFile { path, format });
            if out.len() == MAX_FILES {
                break;
            }
        }
    }
    out
}

/// The two sides compared, as one answer. A file that cannot be read as a contract is said, not
/// thrown: in a branch check the other files still have something to say.
fn compared(path: &str, base: &str, head: &str, old: &str, new: &str, words: Words) -> Comparison {
    let format = contract::detect(path, new).or_else(|| contract::detect(path, old));
    let mut answer = Comparison { path: path.to_string(), format, base: base.to_string(), head: head.to_string(), changes: Vec::new(), tally: Tally::default(), consumers: Vec::new(), affected: Vec::new(), error: None, run: None };
    let Some(format) = format else {
        answer.error = Some(words.say("No parece un contrato de API: se esperaba OpenAPI, GraphQL o Protobuf.", "It does not look like an API contract: OpenAPI, GraphQL or Protobuf was expected."));
        return answer;
    };
    if old.trim().is_empty() && new.trim().is_empty() {
        answer.error = Some(words.say("El archivo no existe en ninguna de las dos versiones.", "The file is in neither of the two versions."));
        return answer;
    }
    match contract::diff(format, old, new, words) {
        Ok(changes) => {
            answer.tally = contract::tally(&changes);
            answer.changes = changes;
        }
        Err(error) => answer.error = Some(error),
    }
    answer
}

/// The requests of a collection each breaking change of `answer` reaches.
fn reach(answer: &mut Comparison, old: &str, new: &str, requests: Option<&[Sent]>, words: Words) {
    if let (Some(format), Some(requests)) = (answer.format, requests.filter(|requests| !requests.is_empty())) {
        if answer.tally.breaking > 0 && !old.trim().is_empty() && !new.trim().is_empty() {
            answer.affected = usage::affected(format, old, new, &answer.changes, requests, words);
        }
    }
}

/// What a text is a contract of: by its name, and when the name does not say — an address like
/// `/v3/api-docs` — by what it holds.
fn kind_of(name: &str, text: &str) -> Option<Format> {
    contract::detect(name, text).or_else(|| contract::detect("contract.yaml", text)).or_else(|| {
        let head: String = text.chars().take(4000).collect();
        if head.contains("syntax = \"proto") || head.contains("syntax=\"proto") {
            Some(Format::Proto)
        } else if head.contains("type Query") || head.contains("schema {") || head.contains("type Mutation") {
            Some(Format::GraphQl)
        } else {
            None
        }
    })
}

/// `path:line:text`, as `git grep -n` writes it.
fn hit(line: &str) -> Option<Hit> {
    let mut parts = line.splitn(3, ':');
    let (path, number, text) = (parts.next()?, parts.next()?.parse().ok()?, parts.next()?);
    // What a line of someone's code says is shown to people and to models: no secret rides along.
    let (text, _) = crate::secret_scan::redact(text.trim());
    Some(Hit { path: path.to_string(), line: number, text: text.chars().take(200).collect() })
}

/// Who still writes the name of what went away, in `repos`.
fn consumers(repos: &[Project], needles: &[Needle]) -> Vec<Consumer> {
    let mut out = Vec::new();
    for repo in repos.iter().take(MAX_REPOS) {
        for needle in needles {
            let mut args = vec!["grep", "-n", "-I", "-F", "--max-count", "2"];
            // An address is part of a longer one (`/api/orders`); a name is searched whole.
            if !needle.term.starts_with('/') {
                args.push("-w");
            }
            args.extend(["-e", needle.term.as_str(), "--", ".", ":(exclude)*.lock", ":(exclude)*.min.js", ":(exclude)*.map", ":(exclude)*.snap"]);
            let Ok(found) = crate::git::cli::run_in(&repo.local_path, &args, &[]) else { continue };
            let hits: Vec<Hit> = found.stdout.lines().filter_map(hit).take(HITS_PER_NEEDLE).collect();
            if !hits.is_empty() {
                out.push(Consumer { project_id: repo.id.clone(), project_name: repo.name.clone(), at: needle.at.clone(), term: needle.term.clone(), hits });
            }
        }
    }
    out
}

/// The other repositories of a project's workspace.
fn siblings(db: &State<'_, Db>, project: &Project) -> Result<Vec<Project>, String> {
    let conn = db.0.lock().map_err(say)?;
    Ok(crate::db::queries::list_projects(&conn, &project.workspace_id).map_err(say)?.into_iter().filter(|other| other.id != project.id).collect())
}

/// Where the new side stands: the revision it was read at, or what is checked out.
fn stand(root: &str, head: Option<&str>) -> (String, String) {
    match head.map(str::trim).filter(|head| !head.is_empty()) {
        Some(head) => (head.trim_start_matches("origin/").to_string(), rev(root, head).unwrap_or_default()),
        None => crate::quality::place(root),
    }
}

fn kept(db: &State<'_, Db>, project: &Project, branch: String, sha: String, summary: String, files: &[Comparison]) -> Option<Run> {
    let changes: Vec<Change> = files.iter().flat_map(|file| file.changes.iter().cloned()).collect();
    let subject = if branch.is_empty() { String::new() } else { crate::links::EntityRef::branch(&project.id, &branch).to_string() };
    let mut run = NewRun::new(source::CONTRACT, project.workspace_id.clone(), project.id.clone())
        .about(subject)
        .on(branch, sha)
        .summary(summary)
        .findings(files.iter().flat_map(|file| contract::findings(&file.path, &file.changes)).collect());
    run.status = Some(contract::status(&changes));
    let conn = db.0.lock().ok()?;
    crate::quality::keep_on(&conn, run)
}

/// The files of a repository that are API contracts.
#[tauri::command]
pub async fn api_contract_list_files(db: State<'_, Db>, project_id: String) -> Result<Vec<ContractFile>, String> {
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    tokio::task::spawn_blocking(move || contract_files(&project.local_path)).await.map_err(say)
}

/// One contract between two versions of its repository: `base` (a branch, a tag, a commit) and
/// `head`, or the working copy when there is no `head`. Kept as a run of «Estado del commit».
#[tauri::command]
pub async fn api_contract_compare(app: AppHandle, db: State<'_, Db>, project_id: String, path: String, base: String, head: Option<String>, requests: Option<Vec<Sent>>) -> Result<Comparison, String> {
    let words = words(&app);
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let others = siblings(&db, &project)?;
    let root = project.local_path.clone();
    let (mut answer, branch, sha) = tokio::task::spawn_blocking(move || -> Result<(Comparison, String, String), String> {
        let old = text_at(&root, Some(&base), &path)?;
        let new = text_at(&root, head.as_deref(), &path)?;
        let mut answer = compared(&path, &base, head.as_deref().unwrap_or(""), &old, &new, words);
        if let Some(format) = answer.format {
            answer.consumers = consumers(&others, &contract::needles(format, &answer.changes));
        }
        reach(&mut answer, &old, &new, requests.as_deref(), words);
        let (branch, sha) = stand(&root, head.as_deref());
        Ok((answer, branch, sha))
    })
    .await
    .map_err(say)??;
    if let Some(error) = answer.error.take() {
        return Err(error);
    }
    let summary = contract::summary(&answer.path, &answer.changes, words);
    answer.run = kept(&db, &project, branch, sha, summary, std::slice::from_ref(&answer));
    Ok(answer)
}

/// Two texts of a contract, compared. `name` is the file's name, which says what kind it is.
/// Nothing is kept: there is no repository this is about. `requests`, on any of the comparisons,
/// are a collection's requests as the client would send them: each breaking change then says
/// which of them it reaches.
#[tauri::command]
pub async fn api_contract_compare_text(app: AppHandle, old: String, new: String, name: String, requests: Option<Vec<Sent>>) -> Result<Comparison, String> {
    let words = words(&app);
    if old.len() > MAX_TEXT || new.len() > MAX_TEXT {
        return Err(words.say("El contrato es demasiado grande.", "The contract is too large."));
    }
    let mut answer = tokio::task::spawn_blocking(move || {
        let mut answer = compared(&name, "", "", &old, &new, words);
        reach(&mut answer, &old, &new, requests.as_deref(), words);
        answer
    })
    .await
    .map_err(say)?;
    match answer.error.take() {
        Some(error) => Err(error),
        None => Ok(answer),
    }
}

async fn fetch(url: &str, words: Words) -> Result<String, String> {
    let address = url::Url::parse(url.trim()).map_err(|_| words.say("La dirección no es válida.", "The address is not valid."))?;
    if !matches!(address.scheme(), "http" | "https") {
        return Err(words.say("La dirección tiene que empezar con http:// o https://.", "The address has to start with http:// or https://."));
    }
    let client = crate::http_clients::cached("api-contract", || reqwest::Client::builder().timeout(FETCH_TIMEOUT).user_agent(format!("CodeFlow/{}", env!("CODEFLOW_VERSION"))))?;
    let response = client.get(address.clone()).header("accept", "application/json, application/yaml, text/yaml, text/plain, */*").send().await.map_err(|error| format!("{}: {}", address.host_str().unwrap_or(""), crate::api::root_cause(&error).unwrap_or_else(|| error.to_string())))?;
    if !response.status().is_success() {
        return Err(words.say(format!("La dirección respondió {}.", response.status()), format!("The address answered {}.", response.status())));
    }
    if response.content_length().is_some_and(|length| length as usize > MAX_TEXT) {
        return Err(words.say("El contrato es demasiado grande.", "The contract is too large."));
    }
    let bytes = response.bytes().await.map_err(say)?;
    if bytes.len() > MAX_TEXT {
        return Err(words.say("El contrato es demasiado grande.", "The contract is too large."));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// A contract of the repository against the one an address serves — what is deployed, which is
/// what clients are written against today. The address is the old side.
#[tauri::command]
pub async fn api_contract_compare_url(app: AppHandle, db: State<'_, Db>, project_id: String, path: String, url: String, head: Option<String>, requests: Option<Vec<Sent>>) -> Result<Comparison, String> {
    let words = words(&app);
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let others = siblings(&db, &project)?;
    let old = fetch(&url, words).await?;
    let root = project.local_path.clone();
    let shown = url::Url::parse(url.trim()).ok().map(|address| format!("{}{}", address.host_str().unwrap_or(""), address.path())).unwrap_or_default();
    let base = shown.clone();
    let (mut answer, branch, sha) = tokio::task::spawn_blocking(move || -> Result<(Comparison, String, String), String> {
        let new = text_at(&root, head.as_deref(), &path)?;
        let mut answer = compared(&path, &base, head.as_deref().unwrap_or(""), &old, &new, words);
        if let Some(format) = answer.format {
            answer.consumers = consumers(&others, &contract::needles(format, &answer.changes));
        }
        reach(&mut answer, &old, &new, requests.as_deref(), words);
        let (branch, sha) = stand(&root, head.as_deref());
        Ok((answer, branch, sha))
    })
    .await
    .map_err(say)??;
    if let Some(error) = answer.error.take() {
        return Err(error);
    }
    let summary = format!("{} · {shown}", contract::summary(&answer.path, &answer.changes, words));
    answer.run = kept(&db, &project, branch, sha, summary, std::slice::from_ref(&answer));
    Ok(answer)
}

/// A collection of the API client against a contract: which of its requests the contract does not
/// describe, which no longer satisfy it, and which operations no request exercises. `requests`
/// are the collection's, resolved by the window the way the client sends them. Kept as a run of
/// «Estado del commit» when the contract is a repository's — its file, or an address said to be about one.
#[tauri::command]
pub async fn api_contract_check_collection(app: AppHandle, db: State<'_, Db>, collection: String, source: ContractSource, requests: Vec<Sent>) -> Result<CollectionCheck, String> {
    let words = words(&app);
    let not_one = || words.say("No parece un contrato de API: se esperaba OpenAPI, GraphQL o Protobuf.", "It does not look like an API contract: OpenAPI, GraphQL or Protobuf was expected.");
    // The contract's text, what to call it, where it was read from, and the repository it is about.
    let (text, path, from, project, revision) = match source {
        ContractSource::File { project_id, path, revision } => {
            let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
            let revision = revision.map(|revision| revision.trim().to_string()).filter(|revision| !revision.is_empty());
            let (root, file, at) = (project.local_path.clone(), path.clone(), revision.clone());
            let text = tokio::task::spawn_blocking(move || text_at(&root, at.as_deref(), &file)).await.map_err(say)??;
            if text.trim().is_empty() {
                return Err(words.say(format!("«{path}» no existe en esa versión."), format!("«{path}» is not in that version.")));
            }
            (text, path, revision.clone().unwrap_or_default(), Some(project), revision)
        }
        ContractSource::Url { url, project_id } => {
            let project = match project_id.filter(|id| !id.is_empty()) {
                Some(id) => Some(crate::commands::ado_cmd::load_project(&db, &id)?),
                None => None,
            };
            let text = fetch(&url, words).await?;
            let address = url::Url::parse(url.trim()).ok();
            let name = address.as_ref().and_then(|address| address.path_segments().and_then(|mut pieces| pieces.next_back().map(str::to_string))).filter(|name| !name.is_empty()).unwrap_or_else(|| "contract".to_string());
            let shown = address.map(|address| format!("{}{}", address.host_str().unwrap_or(""), address.path())).unwrap_or_default();
            (text, name, shown, project, None)
        }
        ContractSource::Text { text, name } => (text, name, String::new(), None, None),
    };
    if text.len() > MAX_TEXT {
        return Err(words.say("El contrato es demasiado grande.", "The contract is too large."));
    }
    let format = kind_of(&path, &text).ok_or_else(not_one)?;
    let usage = tokio::task::spawn_blocking(move || usage::check(format, &text, &requests, words)).await.map_err(say)??;

    let mut run = None;
    if let Some(project) = project {
        let root = project.local_path.clone();
        let (branch, sha) = tokio::task::spawn_blocking(move || stand(&root, revision.as_deref())).await.map_err(say)?;
        let mut summary = usage::summary(&path, &collection, &usage, words);
        if !from.is_empty() && from.contains('/') {
            summary = format!("{summary} · {from}");
        }
        let subject = if branch.is_empty() { String::new() } else { crate::links::EntityRef::branch(&project.id, &branch).to_string() };
        let mut new_run = NewRun::new(source::CONTRACT, project.workspace_id.clone(), project.id.clone()).about(subject).on(branch, sha).summary(summary).findings(usage::findings(&path, &usage, words));
        new_run.status = Some(usage::status(&usage));
        run = db.0.lock().ok().and_then(|conn| crate::quality::keep_on(&conn, new_run));
    }
    Ok(CollectionCheck { path, format, from, usage, run })
}

/// What a branch does to the contracts it touches, for a pull request: every contract that
/// changed since the branch left `base`, compared. `head` is the branch; without one, the working
/// copy. Nothing is kept when no contract changed.
#[tauri::command]
pub async fn api_contract_check_branch(app: AppHandle, db: State<'_, Db>, project_id: String, base: String, head: Option<String>) -> Result<BranchCheck, String> {
    let words = words(&app);
    let project = crate::commands::ado_cmd::load_project(&db, &project_id)?;
    let others = siblings(&db, &project)?;
    let root = project.local_path.clone();
    let (mut check, branch, sha) = tokio::task::spawn_blocking(move || -> Result<(BranchCheck, String, String), String> {
        let head = head.as_deref().map(str::trim).filter(|head| !head.is_empty());
        // A target that only exists on the remote is still the target.
        let target = rev(&root, &base).or_else(|| rev(&root, &format!("origin/{base}"))).ok_or_else(|| words.say(format!("No se encontró «{base}» en el repositorio."), format!("«{base}» was not found in the repository.")))?;
        let tip = head.unwrap_or("HEAD");
        // Where the branch left the target: what the target gained since is not this branch's doing.
        let fork = crate::git::cli::run_in(&root, &["merge-base", &target, tip], &[]).ok().filter(|out| out.success).map(|out| out.stdout.trim().to_string()).filter(|sha| !sha.is_empty()).unwrap_or(target);
        let changed = match head {
            Some(head) => git_lines(&root, &["diff", "--name-only", "-z", &fork, head, "--"]),
            None => git_lines(&root, &["diff", "--name-only", "-z", &fork, "--"]),
        };
        let mut files = Vec::new();
        let mut searched = 0;
        for path in changed.into_iter().filter(|path| contract::candidate(path)).take(MAX_CHANGED) {
            let (Ok(old), Ok(new)) = (text_at(&root, Some(&fork), &path), text_at(&root, head, &path)) else { continue };
            let mut answer = compared(&path, &fork, head.unwrap_or(""), &old, &new, words);
            // A YAML that only has a telling name is not a contract, and is not reported as a broken one.
            let Some(format) = answer.format else { continue };
            let needles = contract::needles(format, &answer.changes);
            if !needles.is_empty() && searched < 3 {
                searched += 1;
                answer.consumers = consumers(&others, &needles);
            }
            files.push(answer);
        }
        let (branch, sha) = stand(&root, head);
        Ok((BranchCheck { base: fork, head: head.unwrap_or("").to_string(), files, run: None }, branch, sha))
    })
    .await
    .map_err(say)??;
    if !check.files.is_empty() {
        let breaking: usize = check.files.iter().map(|file| file.tally.breaking).sum();
        let count = check.files.len();
        let summary = match (count, breaking) {
            (1, _) => contract::summary(&check.files[0].path, &check.files[0].changes, words),
            (_, 0) => words.say(format!("{count} contratos · sin cambios que rompan"), format!("{count} contracts · nothing breaking")),
            _ => words.say(format!("{count} contratos · {breaking} {}", if breaking == 1 { "rompe" } else { "rompen" }), format!("{count} contracts · {breaking} breaking")),
        };
        check.run = kept(&db, &project, branch, sha, summary, &check.files);
    }
    Ok(check)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(root: &Path, args: &[&str]) {
        let out = std::process::Command::new("git").current_dir(root).args(args).env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@example.com").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@example.com").output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    const V1: &str = "openapi: 3.0.3\ninfo: { title: Orders, version: '1' }\npaths:\n  /orders/{id}:\n    get:\n      responses: { '200': { description: ok } }\n    delete:\n      responses: { '204': { description: gone } }\n";
    const V2: &str = "openapi: 3.0.3\ninfo: { title: Orders, version: '1' }\npaths:\n  /orders/{id}:\n    get:\n      responses: { '200': { description: ok } }\n";

    /// A folder of its own under the system's temporary one, removed when the test ends.
    struct Scratch(std::path::PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Scratch {
            let dir = std::env::temp_dir().join(format!("codeflow-contract-{tag}-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Scratch(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn repo() -> Scratch {
        let dir = Scratch::new("repo");
        git(dir.path(), &["init", "-q", "-b", "main"]);
        std::fs::write(dir.path().join("openapi.yaml"), V1).unwrap();
        std::fs::write(dir.path().join("config.yaml"), "name: x\n").unwrap();
        std::fs::write(dir.path().join("api.yaml"), "name: not a contract\n").unwrap();
        std::fs::create_dir_all(dir.path().join("proto")).unwrap();
        std::fs::write(dir.path().join("proto/orders.proto"), "syntax = \"proto3\";\nmessage Order { string id = 1; }\n").unwrap();
        git(dir.path(), &["add", "."]);
        git(dir.path(), &["commit", "-q", "-m", "one"]);
        dir
    }

    #[test]
    fn the_contracts_of_a_repository_are_told_by_name_and_by_what_they_say() {
        let dir = repo();
        let files = contract_files(dir.path().to_str().unwrap());
        // `api.yaml` has a telling name and says nothing of OpenAPI; `config.yaml` is never opened.
        assert_eq!(files.iter().map(|file| (file.path.as_str(), file.format)).collect::<Vec<_>>(), vec![("openapi.yaml", Format::OpenApi), ("proto/orders.proto", Format::Proto)]);
    }

    #[test]
    fn a_contract_is_read_at_a_revision_or_in_the_working_copy_and_never_outside() {
        let dir = repo();
        let root = dir.path().to_str().unwrap();
        std::fs::write(dir.path().join("openapi.yaml"), V2).unwrap();
        let (old, new) = (text_at(root, Some("HEAD"), "openapi.yaml").unwrap(), text_at(root, None, "openapi.yaml").unwrap());
        let answer = compared("openapi.yaml", "HEAD", "", &old, &new, Words::EN);
        assert_eq!((answer.tally.breaking, answer.changes[0].rule, answer.changes[0].at.as_str()), (1, "operation.removed", "DELETE /orders/{id}"));
        // A file that is not there is an empty side, not a failure.
        assert_eq!(text_at(root, Some("HEAD"), "nope.yaml").unwrap(), "");
        assert_eq!(text_at(root, None, "nope.yaml").unwrap(), "");
        assert!(text_at(root, None, "../outside.yaml").is_err());
        assert!(text_at(root, None, "/etc/hosts").is_err());
        // Neither side there, or not a contract at all: said, not thrown.
        assert!(compared("nope.yaml", "", "", "", "", Words::EN).error.is_some());
        assert!(compared("api.yaml", "", "", "name: a\n", "name: b\n", Words::ES).error.unwrap().starts_with("No parece"));
    }

    #[test]
    fn what_an_address_serves_is_told_by_what_it_holds_when_its_name_does_not_say() {
        assert_eq!(kind_of("api-docs", r#"{"openapi":"3.0.1","info":{"title":"Orders"},"paths":{}}"#), Some(Format::OpenApi));
        assert_eq!(kind_of("openapi.json", "{\n  \"swagger\": \"2.0\"}"), Some(Format::OpenApi));
        assert_eq!(kind_of("schema", "type Query { orders: [Order!]! }"), Some(Format::GraphQl));
        assert_eq!(kind_of("orders", "syntax = \"proto3\";\npackage shop.v1;"), Some(Format::Proto));
        assert_eq!(kind_of("orders.proto", "message Order {}"), Some(Format::Proto));
        assert_eq!(kind_of("index.html", "<html><body>Not found</body></html>"), None);
    }

    #[test]
    fn who_still_writes_what_went_away_is_found_in_the_other_repositories() {
        let client = Scratch::new("client");
        git(client.path(), &["init", "-q", "-b", "main"]);
        std::fs::write(client.path().join("orders.ts"), "export const remove = (id: string) => http.delete(`${base}/api/orders/${id}`);\nconst token = 'x';\n").unwrap();
        std::fs::write(client.path().join("other.ts"), "const reorders = 1;\n").unwrap();
        git(client.path(), &["add", "."]);
        git(client.path(), &["commit", "-q", "-m", "client"]);
        let project = |id: &str, root: &Path| Project {
            id: id.into(),
            workspace_id: "w".into(),
            name: id.into(),
            local_path: root.to_str().unwrap().into(),
            remote_url: None,
            color: String::new(),
            icon: String::new(),
            ado_org: None,
            ado_project: None,
            ado_repo_id: None,
            github_owner: None,
            github_repo: None,
            github_host: None,
            gitlab_project: None,
            gitlab_host: None,
            sort_order: 0,
            created_at: String::new(),
            bitbucket_workspace: None,
            bitbucket_repo: None,
        };
        let changes = contract::diff(Format::OpenApi, V1, V2, Words::EN).unwrap();
        let needles = contract::needles(Format::OpenApi, &changes);
        assert_eq!(needles.iter().map(|n| n.term.as_str()).collect::<Vec<_>>(), vec!["/orders"]);
        let found = consumers(&[project("web", client.path())], &needles);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].project_id.as_str(), found[0].at.as_str(), found[0].hits.len()), ("web", "DELETE /orders/{id}", 1));
        assert_eq!((found[0].hits[0].path.as_str(), found[0].hits[0].line), ("orders.ts", 1));
        // A repository that does not write the name is not listed.
        assert!(consumers(&[project("web", client.path())], &[Needle { at: "x".into(), term: "invoices".into() }]).is_empty());
    }
}
