//! «Documentación», for the window: check a repository's documents, check the web addresses they
//! cite when the person asks, apply one fix the check offered, and say what one note cites that
//! is gone. The rules are in [`crate::docs_check`].
//!
//! A model may run the check and read what it found like any other source's run — through
//! `quality_list_findings`, where the findings of a note it may not see are left out
//! (`note_reach::strip_findings`). Fetching web addresses and changing a document are a person's
//! click and not a model's to call (`scripts/app-catalog.mjs`). The note's own command starts with
//! `notes_`, so `note_reach` holds it to the notes the run may read.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::db::models::Project;
use crate::db::Db;
use crate::docs_check::{self, external, NoteMark, OutsideDoc};
use crate::quality::model::source;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocsRun {
    pub findings: usize,
    pub documents: usize,
    /// Notes and architecture documents of the workspace that were read.
    pub outside: usize,
    pub citations: usize,
    /// Web addresses the documents cite that «Comprobar también enlaces externos» would ask.
    pub web_links: usize,
    pub millis: u64,
}

fn inputs(db: &State<'_, Db>, project_id: &str) -> Result<(Project, Vec<OutsideDoc>, Vec<PathBuf>), String> {
    let project = crate::commands::ado_cmd::load_project(db, project_id)?;
    if project.local_path.trim().is_empty() || !std::path::Path::new(&project.local_path).is_dir() {
        return Err("Este repositorio no tiene una carpeta en este equipo.".into());
    }
    let conn = db.0.lock().map_err(|e| e.to_string())?;
    let outside = docs_check::outside_docs(&conn, &project);
    let siblings = docs_check::siblings(&conn, &project);
    Ok((project, outside, siblings))
}

/// Checks and keeps the run. Blocking.
fn run(project: &Project, outside: &[OutsideDoc], siblings: &[PathBuf]) -> docs_check::Outcome {
    let outcome = docs_check::check(std::path::Path::new(&project.local_path), outside, siblings, Some(&docs_check::memory_dir()));
    crate::quality::keep(crate::quality::run_in(source::DOCS, project, &project.local_path, docs_check::verdict(&outcome)));
    outcome
}

/// Checks the repository's documents — its Markdown, and the workspace's notes and architecture
/// documents that cite it — against the files and the code as they are, and keeps the result as
/// the «Documentación» run. Nothing is fetched and no model is asked.
#[tauri::command]
pub async fn docs_check_run(db: State<'_, Db>, project_id: String) -> Result<DocsRun, String> {
    let (project, outside, siblings) = inputs(&db, &project_id)?;
    let outcome = tokio::task::spawn_blocking(move || run(&project, &outside, &siblings)).await.map_err(|e| e.to_string())?;
    let web_links = external::plan(&outcome.web).0.len();
    Ok(DocsRun { findings: outcome.findings.len() + outcome.more, documents: outcome.documents, outside: outcome.outside, citations: outcome.citations, web_links, millis: outcome.millis })
}

/// «Comprobar también enlaces externos»: asks each web address the documents cite whether it
/// still answers, then checks again so the dead ones show where they are cited. Only the address
/// leaves; a local-only note's are not asked.
#[tauri::command]
pub async fn docs_check_external(db: State<'_, Db>, project_id: String) -> Result<external::Report, String> {
    let (project, outside, siblings) = inputs(&db, &project_id)?;
    let root = PathBuf::from(&project.local_path);
    let (first, outside, siblings) = {
        let (root, memory) = (root.clone(), docs_check::memory_dir());
        tokio::task::spawn_blocking(move || (docs_check::check(&root, &outside, &siblings, Some(&memory)), outside, siblings)).await.map_err(|e| e.to_string())?
    };
    let canonical = root.canonicalize().unwrap_or(root);
    let report = external::check(&canonical, &first.web).await?;
    tokio::task::spawn_blocking(move || run(&project, &outside, &siblings)).await.map_err(|e| e.to_string())?;
    Ok(report)
}

/// «Aplicar»: writes the path git says a file was renamed to where line `line` of the repository's
/// document `path` cites the old one, then checks again. Refused when the line no longer says
/// `from` or `to` is not a file of the repository.
#[tauri::command]
pub async fn docs_check_apply_fix(db: State<'_, Db>, project_id: String, path: String, line: u32, from: String, to: String) -> Result<DocsRun, String> {
    let (project, outside, siblings) = inputs(&db, &project_id)?;
    let outcome = tokio::task::spawn_blocking(move || {
        docs_check::repo::apply(std::path::Path::new(&project.local_path), &path, line, &from, &to)?;
        Ok::<_, String>(run(&project, &outside, &siblings))
    })
    .await
    .map_err(|e| e.to_string())??;
    let web_links = external::plan(&outcome.web).0.len();
    Ok(DocsRun { findings: outcome.findings.len() + outcome.more, documents: outcome.documents, outside: outcome.outside, citations: outcome.citations, web_links, millis: outcome.millis })
}

/// What a note cites, of its workspace's repositories, that git knows was there and is gone — for
/// the Notes app to mark, quietly, on the citation.
#[tauri::command]
pub async fn notes_check_citations(db: State<'_, Db>, note_id: String) -> Result<Vec<NoteMark>, String> {
    let (content, repositories) = {
        let conn = db.0.lock().map_err(|e| e.to_string())?;
        let Some(note) = crate::db::note_queries::get_note(&conn, &note_id).map_err(|e| e.to_string())? else { return Ok(Vec::new()) };
        let repositories: Vec<(String, PathBuf)> = crate::db::queries::list_projects(&conn, &note.workspace_id)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|project| !project.local_path.trim().is_empty())
            .map(|project| (project.name, PathBuf::from(project.local_path)))
            .collect();
        (note.content, repositories)
    };
    if repositories.is_empty() || !(content.contains('`') || content.contains("](")) {
        return Ok(Vec::new());
    }
    tokio::task::spawn_blocking(move || docs_check::check_note(&content, &repositories)).await.map_err(|e| e.to_string())
}
