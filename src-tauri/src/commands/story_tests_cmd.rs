//! «De la historia a la prueba», for the window: a story's test cases, the proposals an engine
//! makes for them, the runs of their tests, a person's marks, and the defect reported from a
//! failure. The rules are in [`crate::story_tests`].
//!
//! It builds on the verification next to it (`verify_stories`): the repositories are the ones the
//! set is verified against, a proposal goes through the same parse-or-repair as a verification's
//! answer, and what a run finds is kept where every other check is («Estado del commit»), about the story.
//!
//! What a model may do here is narrow on purpose (`scripts/app-catalog.mjs`): read the cases and
//! how they ended; ask for proposals or run the tests after the person's yes. Accepting a proposal,
//! rewriting a case, saying which file is its test and marking one by hand are a person's — a
//! model that could do them could leave «passed» where nothing was checked.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use super::stories_cmd::{board_auth, criteria_of, ensure_project_in_workspace, parse_or_repair, parse_project_ids};
use crate::boards::{self, azure, BoardProvider};
use crate::commands::claude_cmd::{load_ai_config_as, load_ai_config_in, AiTask};
use crate::db::models::{Project, StoryBatch, StoryDraft};
use crate::db::{queries, Db};
use crate::links::{store as links, EntityRef, Kind};
use crate::quality::model::{source, NewRun};
use crate::story_tests::coverage::{self, Coverage, Summary, Tie};
use crate::story_tests::detect::{self, Detected, Runner};
use crate::story_tests::evidence::{self, CaseOutcome};
use crate::story_tests::store::{self, NewCase, NewResult};
use crate::story_tests::{by, kind, outcome, propose, status, TestCase};

fn db_err<E: std::fmt::Display>(error: E) -> String {
    error.to_string()
}

const GONE: &str = "Esa historia ya no existe";

/// A story with what its cases are read against: its criteria, and the repositories its set is
/// verified against — the ones that are still there and belong to the set's workspace.
struct StoryCtx {
    story: StoryDraft,
    batch: StoryBatch,
    criteria: Vec<String>,
    projects: Vec<Project>,
}

fn load_story(conn: &rusqlite::Connection, story_id: &str) -> Result<StoryCtx, String> {
    let batch_id: Option<String> = conn.query_row("SELECT batch_id FROM story_drafts WHERE id = ?1", [story_id], |row| row.get(0)).ok();
    let detail = match batch_id {
        Some(id) => queries::get_story_batch(conn, &id).map_err(db_err)?,
        None => None,
    }
    .ok_or_else(|| GONE.to_string())?;
    let story = detail.stories.into_iter().find(|story| story.id == story_id).ok_or_else(|| GONE.to_string())?;
    let criteria = criteria_of(&story);
    let projects = verify_projects(conn, &detail.batch);
    Ok(StoryCtx { story, batch: detail.batch, criteria, projects })
}

fn verify_projects(conn: &rusqlite::Connection, batch: &StoryBatch) -> Vec<Project> {
    parse_project_ids(&batch.verify_project_ids)
        .iter()
        .filter_map(|id| queries::get_project(conn, id).ok().flatten())
        .filter(|project| ensure_project_in_workspace(project, &batch.workspace_id).is_ok())
        .collect()
}

/// One repository of the story's set: where it stands and how it tests.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoTests {
    pub project_id: String,
    pub name: String,
    pub branch: String,
    pub sha: String,
    pub runners: Vec<Runner>,
    /// What it tests with instead, when it has none of the runners known here.
    pub other: Vec<String>,
    /// The kinds of case it can run: `unit`, `integration`, `e2e`.
    pub runs: Vec<&'static str>,
}

/// A story's cases with its coverage, as its card shows them.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryCases {
    pub story_id: String,
    #[serde(flatten)]
    pub coverage: Coverage,
    pub repos: Vec<RepoTests>,
    /// The cases whose recorded test file is no longer on disk.
    pub missing_files: Vec<String>,
    /// A run of this story's tests is in progress.
    pub running: bool,
}

/// Where a repository stands and how it tests. Reads git and the disk: called off the async runtime.
fn read_repo(project: &Project) -> (RepoTests, Detected) {
    let (branch, sha) = crate::quality::place(&project.local_path);
    let detected = detect::detect(&detect::snapshot(Path::new(&project.local_path)));
    let runs = [kind::UNIT, kind::INTEGRATION, kind::E2E].into_iter().filter(|case_kind| detected.runner_for(case_kind, "").is_some()).collect();
    (RepoTests { project_id: project.id.clone(), name: project.name.clone(), branch, sha, runners: detected.runners.clone(), other: detected.other.clone(), runs }, detected)
}

async fn read_repos(projects: Vec<Project>) -> Result<Vec<(Project, RepoTests, Detected)>, String> {
    tokio::task::spawn_blocking(move || {
        projects
            .into_iter()
            .map(|project| {
                let (repo, detected) = read_repo(&project);
                (project, repo, detected)
            })
            .collect()
    })
    .await
    .map_err(db_err)
}

fn heads_of(repos: &[RepoTests]) -> HashMap<String, String> {
    repos.iter().filter(|repo| !repo.sha.is_empty()).map(|repo| (repo.project_id.clone(), repo.sha.clone())).collect()
}

async fn view(db: &State<'_, Db>, story_id: &str) -> Result<StoryCases, String> {
    let (ctx, cases) = {
        let conn = db.0.lock().map_err(db_err)?;
        (load_story(&conn, story_id)?, store::list(&conn, story_id).map_err(db_err)?)
    };
    let read = read_repos(ctx.projects.clone()).await?;
    let missing_files = {
        let roots: HashMap<&str, &str> = read.iter().map(|(project, _, _)| (project.id.as_str(), project.local_path.as_str())).collect();
        cases
            .iter()
            .filter(|case| !case.test_path.is_empty())
            .filter(|case| roots.get(case.project_id.as_str()).is_none_or(|root| !Path::new(root).join(&case.test_path).is_file()))
            .map(|case| case.id.clone())
            .collect()
    };
    let repos: Vec<RepoTests> = read.into_iter().map(|(_, repo, _)| repo).collect();
    let coverage = coverage::coverage(&ctx.criteria, cases, &heads_of(&repos));
    Ok(StoryCases { story_id: story_id.to_string(), coverage, repos, missing_files, running: is_running(story_id) })
}

/// A story's test cases, each with the criterion it proves and how it last ended, the story's
/// coverage criterion by criterion, and how its repositories test.
#[tauri::command]
pub async fn story_cases_list(db: State<'_, Db>, story_id: String) -> Result<StoryCases, String> {
    view(&db, &story_id).await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryCoverage {
    pub story_id: String,
    pub summary: Summary,
}

/// The coverage of every story of a set, in numbers: criteria passing on the commit in view,
/// failing, not proved and with no case.
#[tauri::command]
pub async fn story_cases_overview(db: State<'_, Db>, batch_id: String) -> Result<Vec<StoryCoverage>, String> {
    let (detail, cases, projects) = {
        let conn = db.0.lock().map_err(db_err)?;
        let detail = queries::get_story_batch(&conn, &batch_id).map_err(db_err)?.ok_or("Ese conjunto de historias ya no existe")?;
        let cases = store::list_for_batch(&conn, &batch_id).map_err(db_err)?;
        let projects = verify_projects(&conn, &detail.batch);
        (detail, cases, projects)
    };
    // With no case anywhere there is nothing to read a commit against.
    let heads: HashMap<String, String> = if cases.is_empty() {
        HashMap::new()
    } else {
        tokio::task::spawn_blocking(move || projects.iter().map(|project| (project.id.clone(), crate::quality::place(&project.local_path).1)).filter(|(_, sha)| !sha.is_empty()).collect()).await.map_err(db_err)?
    };
    let mut by_story: HashMap<String, Vec<TestCase>> = HashMap::new();
    for case in cases {
        by_story.entry(case.story_id.clone()).or_default().push(case);
    }
    Ok(detail
        .stories
        .iter()
        .map(|story| StoryCoverage { story_id: story.id.clone(), summary: coverage::coverage(&criteria_of(story), by_story.remove(&story.id).unwrap_or_default(), &heads).summary })
        .collect())
}

/// «Generar casos»: asks an engine for test cases for each of a story's acceptance criteria and
/// keeps them as proposals. The ones nobody decided on yet are replaced; accepted cases stay, and
/// the engine is told about them so it proposes what is missing.
#[tauri::command]
pub async fn story_cases_generate(
    app: AppHandle,
    db: State<'_, Db>,
    story_id: String,
    run_id: Option<String>,
    agent_provider: Option<String>,
    agent_model: Option<String>,
) -> Result<StoryCases, String> {
    let (ctx, cases, config) = {
        let conn = db.0.lock().map_err(db_err)?;
        let ctx = load_story(&conn, &story_id)?;
        let cases = store::list(&conn, &story_id).map_err(db_err)?;
        let config = match (agent_provider.as_deref(), agent_model.as_deref()) {
            (Some(p), Some(m)) if !p.trim().is_empty() && !m.trim().is_empty() => load_ai_config_as(&conn, p, m, crate::ai_accounts::Choice::Auto, Some(AiTask::Stories), Some(&ctx.batch.workspace_id))?,
            _ => load_ai_config_in(&conn, AiTask::Stories, Some(&ctx.batch.workspace_id))?,
        };
        (ctx, cases, config)
    };
    if ctx.criteria.is_empty() {
        return Err("Esta historia no tiene criterios de aceptación de los que derivar casos".to_string());
    }
    let runners = if ctx.projects.is_empty() {
        propose::RunnersNote::default()
    } else {
        let read = read_repos(ctx.projects.clone()).await?;
        let mut found: Vec<String> = Vec::new();
        let mut other: Vec<String> = Vec::new();
        for (_, _, detected) in &read {
            for label in detected.labels() {
                if !found.iter().any(|seen| seen == label) {
                    found.push(label.to_string());
                }
            }
            for name in &detected.other {
                if !other.contains(name) {
                    other.push(name.clone());
                }
            }
        }
        propose::RunnersNote { known: Some((found, other)) }
    };
    let existing: Vec<(usize, &TestCase)> = cases
        .iter()
        .filter(|case| case.accepted())
        .filter_map(|case| match coverage::tie(&ctx.criteria, case.criterion_index, &case.criterion_text) {
            (Tie::Orphan, _) | (_, None) => None,
            (_, Some(index)) => Some((index, case)),
        })
        .collect();
    let payload = propose::payload(&ctx.story.title, &ctx.story.narrative, &ctx.story.description, &ctx.criteria, &runners, &existing);
    let criteria = ctx.criteria.clone();
    let proposed = crate::ai_runs::scoped(app, run_id, async {
        let text = crate::ai::propose_story_test_cases(&*config.engine, &config.binary, &config.model, propose::PROMPT, &payload).await?;
        parse_or_repair(&config, &text, propose::SHAPE, |answer| propose::parse(answer, &criteria)).await
    })
    .await?;
    {
        let conn = db.0.lock().map_err(db_err)?;
        store::replace_proposed(&conn, &story_id, &proposed).map_err(db_err)?;
    }
    view(&db, &story_id).await
}

/// The case `case_id` of `story_id` — refused when it is another story's.
fn own_case(conn: &rusqlite::Connection, story_id: &str, case_id: &str) -> Result<TestCase, String> {
    store::get(conn, case_id).map_err(db_err)?.filter(|case| case.story_id == story_id).ok_or_else(|| "Ese caso de prueba ya no existe".to_string())
}

/// Accepts or discards proposed cases, one by one or several at once. A discarded proposal is
/// gone; an accepted one is the story's.
#[tauri::command]
pub async fn story_cases_decide(db: State<'_, Db>, story_id: String, case_ids: Vec<String>, accept: bool) -> Result<StoryCases, String> {
    {
        let conn = db.0.lock().map_err(db_err)?;
        for case_id in &case_ids {
            let case = own_case(&conn, &story_id, case_id)?;
            if case.accepted() {
                continue;
            }
            match accept {
                true => store::set_status(&conn, case_id, status::ACCEPTED),
                false => store::delete(&conn, case_id),
            }
            .map_err(db_err)?;
        }
    }
    view(&db, &story_id).await
}

/// Writes a case by hand (`case_id` absent) or rewrites one: the criterion it proves, its title,
/// its steps and its kind. Changing its steps, its kind or its criterion lets go of how it ended.
#[tauri::command]
pub async fn story_cases_save(db: State<'_, Db>, story_id: String, case_id: Option<String>, criterion_index: i64, title: String, steps: String, kind: String) -> Result<StoryCases, String> {
    {
        let conn = db.0.lock().map_err(db_err)?;
        let ctx = load_story(&conn, &story_id)?;
        let criterion = usize::try_from(criterion_index).ok().and_then(|index| ctx.criteria.get(index)).ok_or("Ese criterio de aceptación ya no existe")?;
        if title.trim().is_empty() {
            return Err("El caso de prueba necesita un título".to_string());
        }
        let edit = NewCase { criterion_index, criterion_text: criterion.clone(), title, steps, kind };
        match case_id.as_deref().filter(|id| !id.is_empty()) {
            Some(case_id) => {
                own_case(&conn, &story_id, case_id)?;
                store::update(&conn, case_id, &edit).map_err(db_err)?;
            }
            None => {
                store::add(&conn, &story_id, &edit).map_err(db_err)?;
            }
        }
    }
    view(&db, &story_id).await
}

/// Deletes a case, with how it ended.
#[tauri::command]
pub async fn story_cases_delete(db: State<'_, Db>, story_id: String, case_id: String) -> Result<StoryCases, String> {
    {
        let conn = db.0.lock().map_err(db_err)?;
        own_case(&conn, &story_id, &case_id)?;
        store::delete(&conn, &case_id).map_err(db_err)?;
    }
    view(&db, &story_id).await
}

/// Notes that cases were handed to a repository's chat to be written as tests there («Escribir la
/// prueba»). The window sends the chat its message; this keeps which repository it was.
#[tauri::command]
pub async fn story_cases_request_write(db: State<'_, Db>, story_id: String, case_ids: Vec<String>, project_id: String) -> Result<StoryCases, String> {
    {
        let conn = db.0.lock().map_err(db_err)?;
        let ctx = load_story(&conn, &story_id)?;
        if !ctx.projects.iter().any(|project| project.id == project_id) {
            return Err("Ese repositorio no está entre los de verificación de este conjunto".to_string());
        }
        for case_id in &case_ids {
            let case = own_case(&conn, &story_id, case_id)?;
            if case.accepted() && case.automated() {
                store::set_write_requested(&conn, case_id, &project_id).map_err(db_err)?;
            }
        }
    }
    view(&db, &story_id).await
}

/// Records, by hand, the test file of a case: a path inside one of the set's repositories. An
/// empty path takes it away.
#[tauri::command]
pub async fn story_cases_set_file(db: State<'_, Db>, story_id: String, case_id: String, project_id: String, test_path: String) -> Result<StoryCases, String> {
    {
        let conn = db.0.lock().map_err(db_err)?;
        let ctx = load_story(&conn, &story_id)?;
        let case = own_case(&conn, &story_id, &case_id)?;
        if !case.automated() {
            return Err("Un caso manual no tiene archivo de prueba".to_string());
        }
        let path = test_path.trim().replace('\\', "/");
        if path.is_empty() {
            store::set_test(&conn, &case_id, &case.project_id, "").map_err(db_err)?;
        } else {
            let project = ctx.projects.iter().find(|project| project.id == project_id).ok_or("Ese repositorio no está entre los de verificación de este conjunto")?;
            if !detect::safe_path(&path) {
                return Err("La ruta tiene que ser relativa al repositorio y sin caracteres especiales".to_string());
            }
            if !Path::new(&project.local_path).join(&path).is_file() {
                return Err(format!("No hay ningún archivo «{path}» en {}", project.name));
            }
            store::set_test(&conn, &case_id, &project.id, &path).map_err(db_err)?;
        }
    }
    view(&db, &story_id).await
}

/// Looks, in the set's repositories, for the test files of the cases that have none recorded —
/// each carries its case's mark (`codeflow:case=…`) — and records the ones found.
async fn locate_missing(db: &State<'_, Db>, story_id: &str) -> Result<usize, String> {
    let (ctx, cases) = {
        let conn = db.0.lock().map_err(db_err)?;
        (load_story(&conn, story_id)?, store::list(&conn, story_id).map_err(db_err)?)
    };
    let wanted: Vec<(String, String)> = cases.iter().filter(|case| case.accepted() && case.automated() && case.test_path.is_empty()).map(|case| (case.marker(), case.id.clone())).collect();
    if wanted.is_empty() || ctx.projects.is_empty() {
        return Ok(0);
    }
    let markers: Vec<String> = wanted.iter().map(|(marker, _)| marker.clone()).collect();
    let roots: Vec<(String, String)> = ctx.projects.iter().map(|project| (project.id.clone(), project.local_path.clone())).collect();
    let found: Vec<(String, String, String)> = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for (project_id, root) in roots {
            for (marker, path) in detect::locate(Path::new(&root), &markers) {
                // The first repository that has it: a case's test lives in one place.
                if !out.iter().any(|(_, seen, _): &(String, String, String)| *seen == marker) {
                    out.push((project_id.clone(), marker, path));
                }
            }
        }
        out
    })
    .await
    .map_err(db_err)?;
    let conn = db.0.lock().map_err(db_err)?;
    for (project_id, marker, path) in &found {
        if let Some((_, case_id)) = wanted.iter().find(|(wanted, _)| wanted == marker) {
            store::set_test(&conn, case_id, project_id, path).map_err(db_err)?;
        }
    }
    Ok(found.len())
}

/// «Buscar la prueba»: finds the test files a chat wrote for this story's cases and records them.
#[tauri::command]
pub async fn story_cases_locate(db: State<'_, Db>, story_id: String) -> Result<StoryCases, String> {
    locate_missing(&db, &story_id).await?;
    view(&db, &story_id).await
}

// ----------------------------------------------------------------------------------- running

/// The stories whose tests are running, each with the switch that stops it.
fn running() -> &'static Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, tokio::sync::watch::Sender<bool>>>> = OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

fn is_running(story_id: &str) -> bool {
    running().lock().map(|map| map.contains_key(story_id)).unwrap_or(false)
}

/// A story's run, from its start to wherever it ends.
struct RunSlot(String);

impl Drop for RunSlot {
    fn drop(&mut self) {
        if let Ok(mut map) = running().lock() {
            map.remove(&self.0);
        }
    }
}

/// One test file to run, and the cases it answers for.
struct Job {
    project: Project,
    runner: Runner,
    path: String,
    cases: Vec<TestCase>,
}

/// Runs the tests of a story's cases — the ones named, or every accepted one with a test file —
/// with the repository's own runner, limited to those files, and keeps how each case ended. The
/// run is kept as the check «Pruebas» about the story, on the commit the repository is on.
///
/// One process per test file, one after another: a file's exit code is then its cases' result,
/// with no reporter's format to read — and two runs in one folder break each other.
#[tauri::command]
pub async fn story_cases_run(db: State<'_, Db>, story_id: String, case_ids: Vec<String>) -> Result<StoryCases, String> {
    let mut stop = {
        let mut map = running().lock().map_err(db_err)?;
        if map.contains_key(&story_id) {
            return Err("Las pruebas de esta historia ya están corriendo".to_string());
        }
        let (tx, rx) = tokio::sync::watch::channel(false);
        map.insert(story_id.clone(), tx);
        rx
    };
    let slot = RunSlot(story_id.clone());

    // A test a chat just wrote is found first, so «Correr» right after «Escribir la prueba» works.
    locate_missing(&db, &story_id).await?;
    let (ctx, cases) = {
        let conn = db.0.lock().map_err(db_err)?;
        (load_story(&conn, &story_id)?, store::list(&conn, &story_id).map_err(db_err)?)
    };
    let wanted: Vec<TestCase> = cases.into_iter().filter(|case| case.accepted() && case.automated() && (case_ids.is_empty() || case_ids.contains(&case.id))).collect();
    if wanted.is_empty() {
        return Err("No hay casos automatizados aceptados que correr".to_string());
    }
    let read = read_repos(ctx.projects.clone()).await?;

    let mut jobs: Vec<Job> = Vec::new();
    let mut unrunnable: Vec<String> = Vec::new();
    for case in wanted {
        if case.test_path.is_empty() {
            continue;
        }
        let Some((project, _, detected)) = read.iter().find(|(project, _, _)| project.id == case.project_id) else {
            unrunnable.push(format!("«{}»: su repositorio ya no está entre los de verificación", case.title));
            continue;
        };
        let Some(runner) = detected.runner_for(&case.kind, &case.test_path) else {
            unrunnable.push(format!("«{}»: {} no tiene un ejecutor para este tipo de caso en la carpeta de «{}»", case.title, project.name, case.test_path));
            continue;
        };
        match jobs.iter_mut().find(|job| job.project.id == project.id && job.path == case.test_path && job.runner == *runner) {
            Some(job) => job.cases.push(case),
            None => jobs.push(Job { project: project.clone(), runner: runner.clone(), path: case.test_path.clone(), cases: vec![case] }),
        }
    }
    if jobs.is_empty() {
        return Err(match unrunnable.first() {
            Some(why) => why.clone(),
            None => "Ningún caso tiene todavía una prueba escrita: usa «Escribir la prueba», o indica su archivo".to_string(),
        });
    }

    // Where each repository stands when its tests start: what the results are evidence for.
    let project_ids: Vec<(String, String)> = {
        let mut seen: Vec<(String, String)> = Vec::new();
        for job in &jobs {
            if !seen.iter().any(|(id, _)| *id == job.project.id) {
                seen.push((job.project.id.clone(), job.project.local_path.clone()));
            }
        }
        seen
    };
    let places: HashMap<String, (String, String, bool)> = tokio::task::spawn_blocking(move || {
        project_ids
            .into_iter()
            .map(|(id, root)| {
                let (branch, sha) = crate::quality::place(&root);
                let dirty = crate::git::branch_worktree::is_dirty(&root).unwrap_or(false);
                (id, (branch, sha, dirty))
            })
            .collect()
    })
    .await
    .map_err(db_err)?;

    // project id → what ran there, for the check that is kept at the end.
    let mut ran: HashMap<String, Vec<(TestCase, NewResult)>> = HashMap::new();
    let mut stopped = false;
    for job in &jobs {
        let command = match detect::command(&job.runner, &[job.path.as_str()]) {
            Ok(command) => command,
            Err(why) => {
                unrunnable.push(why);
                continue;
            }
        };
        let (branch, sha, dirty) = places.get(&job.project.id).cloned().unwrap_or_default();
        let finished = tokio::select! {
            result = super::tests_cmd::run_shell(&job.project.local_path, &job.runner.cwd, &command) => Some(result),
            _ = async { while !*stop.borrow() { if stop.changed().await.is_err() { std::future::pending::<()>().await; } } } => None,
        };
        // Stopped by the person: the process went with the future, and nothing is said of this file.
        let Some(result) = finished else {
            stopped = true;
            break;
        };
        let (result, output) = match result {
            Ok(run) => (
                match run.code {
                    Some(0) => outcome::PASSED,
                    Some(_) => outcome::FAILED,
                    None => outcome::ERROR,
                },
                run.output,
            ),
            Err(why) => (outcome::ERROR, why),
        };
        for case in &job.cases {
            let kept = NewResult { result: result.to_string(), by: by::RUNNER.to_string(), note: String::new(), output: output.clone(), command: command.clone(), branch: branch.clone(), sha: sha.clone(), dirty, run_id: String::new() };
            ran.entry(job.project.id.clone()).or_default().push((case.clone(), kept));
        }
    }

    {
        let conn = db.0.lock().map_err(db_err)?;
        let subject = EntityRef::new(Kind::Story, story_id.clone()).to_string();
        for (project_id, results) in &mut ran {
            let Some(job) = jobs.iter().find(|job| job.project.id == *project_id) else { continue };
            let (branch, sha, dirty) = places.get(project_id).cloned().unwrap_or_default();
            let outcomes: Vec<CaseOutcome> = results
                .iter()
                .map(|(case, result)| CaseOutcome { title: case.title.clone(), criterion: evidence::headline(&case.criterion_text), test_path: case.test_path.clone(), result: result.result.clone(), output: result.output.clone() })
                .collect();
            let mut labels: Vec<&str> = Vec::new();
            for job in jobs.iter().filter(|job| job.project.id == *project_id) {
                if !labels.contains(&job.runner.kind.label()) {
                    labels.push(job.runner.kind.label());
                }
            }
            let verdict = evidence::story_run(&ctx.story.title, &labels, &outcomes, dirty);
            let mut run = NewRun::new(source::TESTS, job.project.workspace_id.clone(), project_id.clone()).about(subject.clone()).on(branch, sha).summary(verdict.summary).findings(verdict.findings);
            run.status = verdict.status;
            let run_id = crate::quality::keep_on(&conn, run).map(|kept| kept.id).unwrap_or_default();
            for (case, result) in results.iter_mut() {
                result.run_id = run_id.clone();
                store::set_result(&conn, &case.id, result).map_err(db_err)?;
            }
        }
    }
    drop(slot);
    let seen = view(&db, &story_id).await?;
    match (stopped, ran.is_empty(), unrunnable.first()) {
        // Nothing ran at all, and there is a reason: that is the answer.
        (false, true, Some(why)) => Err(why.clone()),
        _ => Ok(seen),
    }
}

/// Stops the run of a story's tests. What already finished stays kept; the file that was running
/// says nothing.
#[tauri::command]
pub fn story_cases_stop(story_id: String) -> Result<(), String> {
    if let Some(stop) = running().lock().map_err(db_err)?.get(&story_id) {
        let _ = stop.send(true);
    }
    Ok(())
}

/// Marks a case as passed or failed by hand, with a note. Kept as the check «Pruebas manuales»
/// about the story — said to be a person's, never a runner's — on the commit the story's
/// repository is on, when it has one.
#[tauri::command]
pub async fn story_cases_mark(db: State<'_, Db>, story_id: String, case_id: String, passed: bool, note: String) -> Result<StoryCases, String> {
    let (ctx, case) = {
        let conn = db.0.lock().map_err(db_err)?;
        (load_story(&conn, &story_id)?, own_case(&conn, &story_id, &case_id)?)
    };
    if !case.accepted() {
        return Err("Acepta el caso antes de marcarlo".to_string());
    }
    // The repository the mark is about: the case's own, else the first the set is verified against.
    let project = ctx.projects.iter().find(|project| project.id == case.project_id).or_else(|| ctx.projects.first()).cloned();
    let place = match &project {
        Some(project) => {
            let root = project.local_path.clone();
            Some(tokio::task::spawn_blocking(move || (crate::quality::place(&root), crate::git::branch_worktree::is_dirty(&root).unwrap_or(false))).await.map_err(db_err)?)
        }
        None => None,
    };
    let ((branch, sha), dirty) = place.unwrap_or_default();
    let verdict = evidence::manual_mark(&ctx.story.title, &case.title, &evidence::headline(&case.criterion_text), passed, &note);
    let subject = EntityRef::new(Kind::Story, story_id.clone()).to_string();
    let project_id = project.as_ref().map(|project| project.id.clone()).unwrap_or_default();
    let mut run = NewRun::new(source::MANUAL_TESTS, ctx.batch.workspace_id.clone(), project_id.clone()).about(subject).on(branch.clone(), sha.clone()).summary(verdict.summary).findings(verdict.findings);
    run.status = verdict.status;
    {
        let conn = db.0.lock().map_err(db_err)?;
        let run_id = crate::quality::keep_on(&conn, run).map(|kept| kept.id).unwrap_or_default();
        let result = NewResult { result: if passed { outcome::PASSED } else { outcome::FAILED }.to_string(), by: by::PERSON.to_string(), note, output: String::new(), command: String::new(), branch, sha, dirty, run_id };
        if case.project_id.is_empty() && !project_id.is_empty() {
            conn.execute("UPDATE story_test_cases SET project_id = ?2 WHERE id = ?1", rusqlite::params![case.id, project_id]).map_err(db_err)?;
        }
        store::set_result(&conn, &case.id, &result).map_err(db_err)?;
    }
    view(&db, &story_id).await
}

// ----------------------------------------------------------------------------------- defects

/// A ticket's uid on its board, the way the rest of the app spells it (`links::derived`): Azure's
/// account is the organisation's name however its address was typed.
fn defect_uid(provider: BoardProvider, org: &str, key: &str, id: i64) -> String {
    let account = match provider {
        BoardProvider::Azure => crate::ado::normalize_org(org),
        _ => org.trim().trim_end_matches('/').to_string(),
    };
    boards::tickets::ticket_uid(provider.as_str(), &account, key, id)
}

/// «Reportar defecto»: creates a ticket on the board the story's set publishes to, with the text
/// the person reviewed, and links it to the story and to the commit the case failed on.
#[tauri::command]
pub async fn story_cases_report_defect(app: AppHandle, db: State<'_, Db>, story_id: String, case_id: String, title: String, body: String, work_item_type: Option<String>) -> Result<StoryCases, String> {
    let (ctx, case) = {
        let conn = db.0.lock().map_err(db_err)?;
        (load_story(&conn, &story_id)?, own_case(&conn, &story_id, &case_id)?)
    };
    let batch = &ctx.batch;
    if batch.ado_org.trim().is_empty() || batch.ado_project.trim().is_empty() {
        return Err("Este conjunto de historias no tiene un tablero elegido: elígelo en «Destino» o copia el texto del defecto".to_string());
    }
    if title.trim().is_empty() {
        return Err("El defecto necesita un título".to_string());
    }
    let provider = BoardProvider::parse(&batch.board_provider);
    let item_type = work_item_type.as_deref().map(str::trim).filter(|kind| !kind.is_empty()).unwrap_or(batch.work_item_type.trim()).to_string();
    // An issue tracker's "type" is a label, and none is a plain issue.
    let typed = !matches!(provider, BoardProvider::Github | BoardProvider::Gitlab | BoardProvider::Linear);
    if typed && item_type.is_empty() {
        return Err("Elige el tipo de elemento con el que se reporta el defecto".to_string());
    }
    let auth = board_auth(&db, provider, &batch.ado_org)?;
    let fields = match provider {
        BoardProvider::Azure => azure::work_item_type_fields(&batch.ado_org, &batch.ado_project, &item_type, &auth.secret).await.ok(),
        _ => None,
    };
    let item = boards::NewWorkItem {
        title: title.trim(),
        narrative: "",
        description: body.trim(),
        acceptance_criteria: &[],
        area_path: &batch.area_path,
        iteration_path: &batch.iteration_path,
        tags: "",
        priority: 0,
        story_points: 0.0,
        original_estimate: 0.0,
        remaining_work: 0.0,
    };
    let created = boards::create_work_item(provider, &batch.ado_org, &batch.ado_project, &item_type, &item, fields.as_ref(), &auth).await?;
    // An Azure Bug shows «Repro Steps», not its description: the text goes there too, or the
    // defect would open empty. Best effort — the ticket exists either way.
    if provider == BoardProvider::Azure && fields.as_ref().is_some_and(|fields| fields.has("Microsoft.VSTS.TCM.ReproSteps")) {
        let edit = boards::WorkItemEdit { repro_steps: Some(body.trim().to_string()), ..Default::default() };
        let _ = boards::update_work_item(provider, &batch.ado_org, &batch.ado_project, created.id, &created.key, &edit, &auth).await;
    }

    let uid = defect_uid(provider, &batch.ado_org, &created.key, created.id);
    let ticket = EntityRef::new(Kind::Ticket, uid.clone());
    let story = EntityRef::new(Kind::Story, story_id.clone());
    let mut touched = vec![ticket.to_string(), story.to_string()];
    {
        let conn = db.0.lock().map_err(db_err)?;
        let key = if created.key.trim().is_empty() { format!("#{}", created.id) } else { created.key.clone() };
        store::set_defect(&conn, &case.id, &uid, &key, &created.url).map_err(db_err)?;
        // The links are an addition to a ticket that already exists: failing to write one must not
        // read as the defect not having been reported.
        let _ = links::remember(&conn, &batch.workspace_id, &ticket, title.trim(), &created.url);
        let _ = links::add(&conn, &batch.workspace_id, &story, &ticket, links::REL_RELATED, links::ORIGIN_AUTO, &case.title);
        if !case.project_id.is_empty() && case.result_sha.len() >= 7 {
            let commit = EntityRef::commit(&case.project_id, &case.result_sha);
            if links::add(&conn, &batch.workspace_id, &ticket, &commit, links::REL_RELATED, links::ORIGIN_AUTO, &case.title).is_ok() {
                touched.push(commit.to_string());
            }
        }
    }
    let _ = app.emit(super::links_cmd::CHANGED_EVENT, serde_json::json!({ "refs": touched }));
    view(&db, &story_id).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::story_tests::store::testing::{case, db};

    #[test]
    fn a_story_is_read_with_its_criteria_and_its_sets_repositories() {
        let conn = db();
        let ctx = load_story(&conn, "s1").unwrap();
        assert_eq!((ctx.story.title.as_str(), ctx.criteria.len()), ("Ver mis pedidos", 3));
        assert_eq!(ctx.projects.iter().map(|project| project.id.as_str()).collect::<Vec<_>>(), ["p1"]);
        assert_eq!(load_story(&conn, "nope").err().as_deref(), Some(GONE));

        // A repository of another workspace in the set's list is not one of its repositories.
        conn.execute_batch(
            r#"INSERT INTO workspaces (id, name, icon, color, sort_order, created_at) VALUES ('w2', 'Otro', 'book', '#111', 1, 'x');
               INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p2', 'w2', 'ajeno', '/tmp/story-tests-otro', 'x');
               UPDATE story_batches SET verify_project_ids = '["p2","p1","gone"]' WHERE id = 'sb1';"#,
        )
        .unwrap();
        assert_eq!(load_story(&conn, "s1").unwrap().projects.iter().map(|project| project.id.as_str()).collect::<Vec<_>>(), ["p1"]);
    }

    #[test]
    fn a_case_of_another_story_is_not_this_storys() {
        let conn = db();
        conn.execute("INSERT INTO story_drafts (id, batch_id, title, acceptance_criteria, created_at, updated_at) VALUES ('s2', 'sb1', 'Cancelar un pedido', '[\"Dado un pedido sin enviar\"]', 'x', 'x')", []).unwrap();
        let made = store::add(&conn, "s1", &case(0, "c1", "Lista ordenada", "unit")).unwrap();
        assert!(own_case(&conn, "s1", &made.id).is_ok());
        assert!(own_case(&conn, "s2", &made.id).is_err());
    }

    #[test]
    fn a_run_about_a_story_shows_in_its_thread_and_a_mark_by_hand_beside_it() {
        use crate::links::resolve::Viewer;
        use crate::links::thread::neighbors;
        let conn = db();
        let subject = "story:s1";
        let ran = evidence::story_run("Ver mis pedidos", &["Vitest"], &[CaseOutcome { title: "Lista ordenada".into(), criterion: "Dado un cliente con pedidos".into(), test_path: "src/orders.test.ts".into(), result: outcome::FAILED.into(), output: "expected 2 to be 3".into() }], false);
        let mut run = NewRun::new(source::TESTS, "w1", "p1").about(subject).on("main", "aaa1111").summary(ran.summary).findings(ran.findings);
        run.status = ran.status;
        let tests = crate::quality::store::record(&conn, run).unwrap();
        let marked = evidence::manual_mark("Ver mis pedidos", "El detalle muestra el seguimiento", "", true, "Visto en el entorno de pruebas");
        let mut run = NewRun::new(source::MANUAL_TESTS, "w1", "p1").about(subject).on("main", "aaa1111").summary(marked.summary).findings(marked.findings);
        run.status = marked.status;
        let manual = crate::quality::store::record(&conn, run).unwrap();

        // Both are the story's «Verificación», each under its own source: the person's pass does
        // not stand in for the runner's failure.
        let checks: Vec<_> = neighbors(&conn, &EntityRef::parse(subject).unwrap(), Viewer::person(Some("w1"))).into_iter().filter(|n| n.card.kind == Kind::Check).collect();
        let mut seen: Vec<(String, String)> = checks.iter().map(|n| (n.card.nav["source"].as_str().unwrap_or_default().to_string(), n.card.state.clone())).collect();
        seen.sort();
        assert_eq!(seen, [("manual_tests".to_string(), "passed".to_string()), ("tests".to_string(), "failed".to_string())]);
        assert!(checks.iter().all(|n| n.card.stage == crate::links::refs::Stage::Verification));

        // And the repository's «Estado del commit» reads them against the commit in view.
        let now = crate::quality::view::overview(&conn, "p1", "main", "aaa1111").unwrap();
        let of = |source: &str| now.runs.iter().find(|run| run.run.source == source).map(|run| (run.run.id.clone(), run.stale));
        assert_eq!(of("tests"), Some((tests.id.clone(), false)));
        assert_eq!(of("manual_tests"), Some((manual.id.clone(), false)));
        let later = crate::quality::view::overview(&conn, "p1", "main", "bbb2222").unwrap();
        assert!(later.runs.iter().all(|run| run.stale), "a later commit makes both «en un commit anterior»");
    }

    #[test]
    fn a_defect_is_named_the_way_the_storys_own_ticket_is() {
        assert_eq!(defect_uid(BoardProvider::Jira, "https://acme.atlassian.net/", "ABC-9", 10009), "jira:https://acme.atlassian.net:ABC-9");
        assert_eq!(defect_uid(BoardProvider::Azure, "https://dev.azure.com/acme", "", 42), "azure:acme:42");
    }
}
