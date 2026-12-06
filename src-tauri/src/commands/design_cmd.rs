//! «Diseño», as its window sees it. The rules are in [`crate::design`]; this file holds the database
//! lock only while it reads or writes, runs the model through `AiTask::Design`, and reaches Figma
//! with the token the person saved.
//!
//! What a person decides lives here and nowhere an agent can reach on its own: accepting or
//! rejecting a proposal, writing exported code into a repository, attaching a design to one.

use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::ai::AiAttachment;
use crate::ai_runs;
use crate::commands::claude_cmd::AiTask;
use crate::db::{queries, Db};
use crate::design::{a11y, ai as design_ai, doc::DesignDoc, doc::Op, doc::Outcome, export, figma, store, tokens, tools};

fn conn_of<'a>(db: &'a State<'_, Db>) -> Result<crate::db::DbGuard<'a>, String> {
    db.0.lock().map_err(|e| e.to_string())
}

fn project_root(db: &State<'_, Db>, project_id: &str) -> Result<PathBuf, String> {
    let conn = conn_of(db)?;
    let p = queries::get_project(&conn, project_id).map_err(|e| e.to_string())?.ok_or("El repositorio ya no existe")?;
    Ok(PathBuf::from(p.local_path))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    pub design: store::DesignRow,
    pub outcomes: Vec<Outcome>,
}

#[tauri::command]
pub fn design_list(db: State<'_, Db>, workspace_id: String) -> Result<Vec<store::DesignSummary>, String> {
    store::list(&*conn_of(&db)?, &workspace_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn design_get(db: State<'_, Db>, id: String) -> Result<store::DesignRow, String> {
    store::get(&*conn_of(&db)?, &id)?.ok_or_else(|| "El diseño ya no existe".into())
}

/// A new design: one page, one screen of `width` (390 phone, 768 tablet, 1440 desktop), the
/// starter tokens.
#[tauri::command]
pub fn design_create(db: State<'_, Db>, workspace_id: String, name: String, width: Option<u32>) -> Result<store::DesignRow, String> {
    let name = if name.trim().is_empty() { "Diseño sin título".to_string() } else { name };
    let mut doc = DesignDoc::starter("Inicio");
    if let Some(w) = width {
        doc.pages[0].screens[0].width = w.clamp(240, 2560);
        doc.pages[0].screens[0].height = Some(if w >= 1024 { 900 } else { 844 });
    }
    store::create(&*conn_of(&db)?, &workspace_id, &name, &doc)
}

#[tauri::command]
pub fn design_rename(db: State<'_, Db>, id: String, name: String) -> Result<(), String> {
    store::rename(&*conn_of(&db)?, &id, &name)
}

#[tauri::command]
pub fn design_delete(db: State<'_, Db>, id: String) -> Result<(), String> {
    store::delete(&*conn_of(&db)?, &id)
}

/// A person's edit: applied at once.
#[tauri::command]
pub fn design_apply_ops(db: State<'_, Db>, id: String, ops: Vec<Op>) -> Result<Applied, String> {
    let (design, outcomes) = store::apply(&*conn_of(&db)?, &id, &ops)?;
    crate::design::tools::edited(&id);
    Ok(Applied { design, outcomes })
}

/// The whole document back as it was (undo, redo).
#[tauri::command]
pub fn design_save(db: State<'_, Db>, id: String, doc: DesignDoc) -> Result<store::DesignRow, String> {
    let row = store::save(&*conn_of(&db)?, &id, &doc)?;
    crate::design::tools::edited(&id);
    Ok(row)
}

#[tauri::command]
pub fn design_proposals(db: State<'_, Db>, id: String) -> Result<Vec<store::Proposal>, String> {
    store::proposals(&*conn_of(&db)?, &id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub doc: DesignDoc,
    pub outcomes: Vec<Outcome>,
}

#[tauri::command]
pub fn design_proposal_preview(db: State<'_, Db>, id: String, accept: Option<Vec<usize>>) -> Result<Preview, String> {
    let (doc, outcomes) = store::preview(&*conn_of(&db)?, &id, accept)?;
    Ok(Preview { doc, outcomes })
}

/// The design with `ops` tried on a copy, saved nowhere: what the AI has written so far, drawn on the
/// canvas while its answer streams in. Operations that do not read as one are skipped, as the ones
/// that fail are — the stream is unfinished by nature.
#[tauri::command]
pub fn design_preview_ops(db: State<'_, Db>, id: String, ops: Vec<Value>) -> Result<Preview, String> {
    let mut doc = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?.doc;
    // One outcome per operation sent, in order — an unreadable one included — so the canvas can
    // tell whether the last (half-written) one drew.
    let outcomes = ops
        .into_iter()
        .enumerate()
        .map(|(index, raw)| match serde_json::from_value::<Op>(raw) {
            Ok(op) => {
                let mut out = doc.apply(std::slice::from_ref(&op));
                let mut one = out.pop().unwrap_or(Outcome { index, ok: true, error: None });
                one.index = index;
                one
            }
            Err(e) => Outcome { index, ok: false, error: Some(e.to_string()) },
        })
        .collect();
    Ok(Preview { doc, outcomes })
}

/// Accepts (all, or the operations chosen) or rejects (`accept: []`) a proposal.
#[tauri::command]
pub fn design_proposal_decide(db: State<'_, Db>, id: String, accept: Option<Vec<usize>>) -> Result<Option<Applied>, String> {
    let (design, outcomes) = store::decide(&*conn_of(&db)?, &id, accept)?;
    if let Some(d) = &design {
        crate::design::tools::edited(&d.id);
    }
    Ok(design.map(|design| Applied { design, outcomes }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    pub proposal: Option<store::Proposal>,
    pub summary: String,
    /// The operations of the answer: a review's fixes come back here, for the panel to weigh before
    /// adding them to the proposal it reviewed.
    pub ops: Vec<Op>,
    pub outcomes: Vec<Outcome>,
    pub unreadable: Vec<String>,
}

/// One turn of the AI panel: `mode` edit, critique or a11y. The answer becomes a proposal; a
/// critique without fixes comes back as its text only.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn design_generate(
    app: AppHandle,
    db: State<'_, Db>,
    id: String,
    mode: String,
    prompt: String,
    screen: Option<String>,
    selection: Vec<String>,
    extra: Option<String>,
    images: Option<Vec<String>>,
    run_id: Option<String>,
    provider: Option<String>,
    model: Option<String>,
    base: Option<String>,
) -> Result<Generated, String> {
    let mode = design_ai::Mode::parse(&mode);
    let (row, config) = {
        let conn = conn_of(&db)?;
        let mut row = store::get(&conn, &id)?.ok_or("El diseño ya no existe")?;
        // A review looks at the design as the proposal it reviews would leave it.
        if let Some(base) = base.as_deref().filter(|b| !b.is_empty()) {
            let p = store::proposal(&conn, base)?.ok_or("La propuesta ya no existe")?;
            row.doc.apply(&p.ops);
        }
        // An engine named by the request — «Repartir entre IAs» gives each section its own — with its
        // model, or the one saved for it; otherwise the «Diseño» row's.
        let config = match provider.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(provider) => {
                let model = match model.as_deref().map(str::trim).filter(|m| !m.is_empty()) {
                    Some(m) => m.to_string(),
                    None => crate::db::queries::get_setting(&conn, &format!("{provider}_model")).map_err(|e| e.to_string())?.unwrap_or_default(),
                };
                crate::commands::claude_cmd::load_ai_config_as(&conn, provider, &model, crate::ai_accounts::Choice::Auto, Some(AiTask::Design), Some(&row.workspace_id))?
            }
            None => crate::commands::claude_cmd::load_ai_config_in(&conn, AiTask::Design, Some(&row.workspace_id))?,
        };
        (row, config)
    };
    let mut extra = extra.unwrap_or_default();
    if mode == design_ai::Mode::FixA11y && extra.trim().is_empty() {
        let findings = a11y::review(&row.doc, screen.as_deref());
        extra = serde_json::to_string_pretty(&findings).unwrap_or_default();
    }
    let attachments: Vec<AiAttachment> = images
        .unwrap_or_default()
        .into_iter()
        .filter(|p| Path::new(p).is_file())
        .map(|p| AiAttachment { name: Path::new(&p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), path: p, is_image: true })
        .collect();
    let system = design_ai::system_prompt(mode);
    let data = design_ai::payload(&row.doc, &row.name, screen.as_deref(), &selection, &extra);
    let ask = if prompt.trim().is_empty() {
        match mode {
            design_ai::Mode::Critique => "Haz la crítica UX del diseño.".to_string(),
            design_ai::Mode::FixA11y => "Corrige los problemas de la revisión.".to_string(),
            design_ai::Mode::Review => "Revisa la propuesta y arregla lo que esté mal.".to_string(),
            design_ai::Mode::Compare => "Compara la pantalla diseñada con la página construida.".to_string(),
            design_ai::Mode::Edit => return Err("Escribe qué quieres diseñar o cambiar".into()),
        }
    } else {
        prompt.clone()
    };
    // Streamed to the canvas, addressed to the design (`design:<id>`), unless it is a critique,
    // which draws nothing.
    let stream = run_id
        .as_ref()
        .filter(|_| mode != design_ai::Mode::Critique && mode != design_ai::Mode::Review && mode != design_ai::Mode::Compare)
        .map(|run| crate::ai::DeltaSink { conversation_id: format!("design:{id}"), message_id: run.clone() });
    let text = ai_runs::scoped(app.clone(), run_id.clone(), async {
        crate::ai::design_turn(&*config.engine, &config.binary, &config.model, &system, &ask, &data, &attachments, stream).await
    })
    .await?;
    let parsed = match design_ai::parse(&text, &row.doc) {
        Ok(p) => p,
        Err(error) => {
            // One repair, as every JSON-answering stage in the app does.
            let fixed = ai_runs::scoped(app, run_id, async {
                crate::ai::repair_json(&*config.engine, &config.binary, &config.model, &text, design_ai::ANSWER_SHAPE, &error).await
            })
            .await?;
            design_ai::parse(&fixed, &row.doc).map_err(|e| format!("El modelo no devolvió operaciones válidas: {e}"))?
        }
    };
    // A comparison changes nothing, whatever the model answered.
    if mode == design_ai::Mode::Compare {
        return Ok(Generated { proposal: None, summary: parsed.summary, ops: Vec::new(), outcomes: Vec::new(), unreadable: parsed.unreadable });
    }
    let proposal = if parsed.ops.is_empty() || mode == design_ai::Mode::Review {
        None
    } else {
        let origin = match mode {
            design_ai::Mode::Edit => "ai",
            design_ai::Mode::Critique => "critique",
            design_ai::Mode::FixA11y => "a11y",
            design_ai::Mode::Review | design_ai::Mode::Compare => "review",
        };
        Some(store::add_proposal(&*conn_of(&db)?, &id, origin, &prompt, &parsed.summary, &parsed.ops)?)
    };
    Ok(Generated { proposal, summary: parsed.summary, ops: parsed.ops, outcomes: parsed.outcomes, unreadable: parsed.unreadable })
}

/// Adds a review's fixes to the proposal it reviewed, with what the review found as a note.
#[tauri::command]
pub fn design_amend_proposal(db: State<'_, Db>, proposal: String, ops: Vec<Op>, note: String) -> Result<store::Proposal, String> {
    store::amend_proposal(&*conn_of(&db)?, &proposal, &ops, &note)
}

#[derive(Serialize)]
pub struct Capture {
    /// The PNG, in the app's temporary folder.
    pub path: String,
    /// What `check` measured on the drawn page, or null.
    pub report: Value,
}

/// One screen photographed: `html` is the page `screenHtml` wrote (the canvas's own renderer),
/// drawn in a headless browser at `width`; `check` is the source of `layoutCheck`, run on it.
#[tauri::command]
pub async fn design_capture(html: String, width: u32, check: Option<String>) -> Result<Capture, String> {
    let dir = std::env::temp_dir().join("codeflow-design-shots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = uuid::Uuid::new_v4().simple().to_string();
    let page = dir.join(format!("{name}.html"));
    std::fs::write(&page, html).map_err(|e| e.to_string())?;
    let url = url::Url::from_file_path(&page).map_err(|_| "Ruta inválida".to_string())?.to_string();
    let read = crate::flows::nodes::browser::read_page(crate::flows::nodes::browser::ReadOptions {
        url,
        width,
        height: 900,
        wait_for: "[data-screen-id]".into(),
        // The typefaces arrive from the network; a short wait lets them draw.
        wait_ms: 700,
        screenshot: true,
        full_page: true,
        timeout: std::time::Duration::from_secs(40),
        evaluate: check.map(|c| format!("({c})(document.querySelector('[data-screen-id]'))")),
    })
    .await?;
    let _ = std::fs::remove_file(&page);
    let png = read.screenshot.ok_or("No se pudo capturar la pantalla")?;
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, png).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{name}.png"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Capture { path: path.to_string_lossy().to_string(), report: read.evaluated })
}

/// A designed screen and the page built from it, measured the same way and read one against the
/// other.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuiltComparison {
    /// The designed screen, photographed.
    pub design_shot: String,
    /// The real page, photographed at the same width.
    pub built_shot: String,
    /// The two pictures as `data:` addresses, for the window to draw: it reads no files.
    pub design_image: String,
    pub built_image: String,
    /// The page's own title, to tell at a glance that the address was the right one.
    pub title: String,
    /// What the page complained about while loading: a page that failed to fetch its data draws
    /// differently for that reason, not for its styles.
    pub errors: Vec<String>,
    /// Where the page departs from the design, worst first.
    pub findings: Vec<crate::quality::model::Finding>,
    /// The comparison as it was kept in «Estado del commit».
    pub run: Option<crate::quality::Run>,
}

/// The pictures the comparison leaves, in the app's temporary folder.
fn shot_file(name: &str, png: &str) -> Result<String, String> {
    let dir = std::env::temp_dir().join("codeflow-design-shots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, png).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{name}.png"));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

/// «Comparar con lo construido»: screen `screen` of design `id` — as `html`, the page `screenHtml`
/// wrote — against the real page at `url`, both drawn in the headless browser at `width` and both
/// measured by `profile` (the source of `pageProfile`). The differences are kept as a run of
/// «Estado del commit» about the design, on the repository it was compared for: `project_id`, or the one the
/// design is attached to.
///
/// The window's, not a model's (`scripts/app-catalog.mjs`): it loads whatever address it is
/// handed and writes evidence.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn design_compare_built(
    db: State<'_, Db>,
    id: String,
    screen: String,
    html: String,
    width: u32,
    url: String,
    profile: String,
    project_id: Option<String>,
) -> Result<BuiltComparison, String> {
    use crate::design::compare;
    use crate::flows::nodes::browser::{read_page, ReadOptions};

    let address = url::Url::parse(url.trim()).map_err(|_| "Esa dirección no es válida".to_string())?;
    if !matches!(address.scheme(), "http" | "https") {
        return Err("La dirección tiene que empezar con http:// o https://".into());
    }
    let (workspace_id, project) = {
        let conn = conn_of(&db)?;
        let row = store::get(&conn, &id)?.ok_or("El diseño ya no existe")?;
        let project_id = project_id.filter(|p| !p.trim().is_empty()).or(row.origin_project_id.clone());
        // A repository of another workspace is not this design's to be compared for.
        let project = match project_id {
            Some(project_id) => queries::get_project(&conn, &project_id).map_err(|e| e.to_string())?.filter(|p| p.workspace_id == row.workspace_id),
            None => None,
        };
        (row.workspace_id, project)
    };

    let dir = std::env::temp_dir().join("codeflow-design-shots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = uuid::Uuid::new_v4().simple().to_string();
    let page = dir.join(format!("{name}.html"));
    std::fs::write(&page, html).map_err(|e| e.to_string())?;
    let file = url::Url::from_file_path(&page).map_err(|_| "Ruta inválida".to_string())?.to_string();
    let options = |url: String, wait_for: &str, root: &str| ReadOptions {
        url,
        width,
        height: 900,
        wait_for: wait_for.into(),
        // The typefaces — and a real page's data — arrive from the network; a short wait lets them draw.
        wait_ms: 900,
        screenshot: true,
        full_page: true,
        timeout: std::time::Duration::from_secs(40),
        evaluate: Some(format!("({profile})({root})")),
    };
    // The two at once: neither waits on the other, and a slow page costs its own time only.
    let (designed, built) = tokio::join!(
        read_page(options(file, "[data-screen-id]", "document.querySelector('[data-screen-id]')")),
        read_page(options(address.to_string(), "", "document.body")),
    );
    let _ = std::fs::remove_file(&page);
    let designed = designed?;
    let built = built.map_err(|error| format!("No se pudo abrir {address}: {error}"))?;

    let design_png = designed.screenshot.ok_or("No se pudo capturar la pantalla diseñada")?;
    let built_png = built.screenshot.ok_or("No se pudo capturar la página")?;
    let design_shot = shot_file(&format!("{name}-design"), &design_png)?;
    let built_shot = shot_file(&format!("{name}-built"), &built_png)?;
    let read = |value: Value, what: &str| serde_json::from_value::<compare::Profile>(value).map_err(|error| format!("No se pudo medir {what}: {error}"));
    let wanted = read(designed.evaluated, "la pantalla diseñada")?;
    let got = read(built.evaluated, "la página")?;
    let findings = compare::compare(&wanted, &got, &screen);

    let subject = crate::links::EntityRef::new(crate::links::Kind::Design, id.clone()).to_string();
    let summary = compare::summary(&findings, address.as_str());
    let run = match project {
        Some(project) => {
            // Where the repository stands is read off the disk, away from the database lock.
            let root = project.local_path.clone();
            let (branch, sha) = tokio::task::spawn_blocking(move || crate::quality::place(&root)).await.map_err(|e| e.to_string())?;
            crate::quality::NewRun::new(crate::quality::model::source::DESIGN_DIFF, workspace_id, project.id).on(branch, sha)
        }
        None => crate::quality::NewRun::new(crate::quality::model::source::DESIGN_DIFF, workspace_id, ""),
    }
    .about(subject)
    .summary(summary)
    .findings(findings.clone());
    let run = {
        let conn = conn_of(&db)?;
        crate::quality::keep_on(&conn, run)
    };
    Ok(BuiltComparison {
        design_shot,
        built_shot,
        design_image: format!("data:image/png;base64,{design_png}"),
        built_image: format!("data:image/png;base64,{built_png}"),
        title: built.title,         errors: built.errors.into_iter().take(12).collect(),
        findings,
        run,
    })
}

/// Tokens read from a repository, to review before applying them as operations.
#[tauri::command]
pub async fn design_extract_tokens(db: State<'_, Db>, project_id: String) -> Result<tokens::Extraction, String> {
    let root = project_root(&db, &project_id)?;
    tokio::task::spawn_blocking(move || tokens::extract(&root)).await.map_err(|e| e.to_string())
}

/// Tokens from JSON files a designer exported — Figma's Variables (W3C/DTCG) or Tokens Studio —
/// read for review; nothing is applied here (the panel applies the ones picked).
#[tauri::command]
pub async fn design_read_token_files(paths: Vec<String>) -> Result<crate::design::token_files::FileTokens, String> {
    tokio::task::spawn_blocking(move || {
        let mut files = Vec::new();
        for path in paths.iter().take(20) {
            let p = std::path::Path::new(path);
            let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.clone());
            // A token file is small; one this big is something else.
            if std::fs::metadata(p).map(|m| m.len() > 8 * 1024 * 1024).unwrap_or(false) {
                return Err(format!("{name} es demasiado grande para ser un archivo de tokens"));
            }
            let text = std::fs::read_to_string(p).map_err(|e| format!("No se pudo leer {name}: {e}"))?;
            files.push((name, text));
        }
        Ok(crate::design::token_files::read(&files))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Applies the tokens read from a repository: the ones named `group.name` in `chosen`, or all.
#[tauri::command]
pub async fn design_import_tokens(db: State<'_, Db>, id: String, project_id: String, chosen: Option<Vec<String>>) -> Result<Applied, String> {
    let root = project_root(&db, &project_id)?;
    let mut found = tokio::task::spawn_blocking(move || tokens::extract(&root)).await.map_err(|e| e.to_string())?;
    if let Some(chosen) = chosen {
        found.tokens.retain(|t| chosen.contains(&format!("{}.{}", t.group, t.name)));
    }
    if found.tokens.is_empty() {
        return Err("No hay tokens para importar".into());
    }
    let (design, outcomes) = store::apply(&*conn_of(&db)?, &id, &found.ops())?;
    Ok(Applied { design, outcomes })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreview {
    pub files: Vec<export::File>,
    pub stack: Option<export::Stack>,
    /// Files of the folder that would be replaced.
    pub existing: Vec<String>,
}

fn styling_of(s: Option<&str>, stack: Option<&export::Stack>) -> export::Styling {
    match s {
        Some("tailwind") => export::Styling::Tailwind,
        Some("css-modules") => export::Styling::CssModules,
        _ => stack.map(|s| s.styling).unwrap_or(export::Styling::CssModules),
    }
}

/// The code of the chosen screens, without writing anything.
#[tauri::command]
pub fn design_export_preview(
    db: State<'_, Db>,
    id: String,
    screens: Vec<String>,
    project_id: Option<String>,
    folder: Option<String>,
    styling: Option<String>,
) -> Result<ExportPreview, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    let root = project_id.as_deref().map(|p| project_root(&db, p)).transpose()?;
    let stack = root.as_deref().map(export::detect);
    let files = export::export(&row.doc, &screens, styling_of(styling.as_deref(), stack.as_ref()))?;
    let existing = root.as_deref().map(|r| export::existing(r, folder.as_deref().unwrap_or(""), &files)).unwrap_or_default();
    Ok(ExportPreview { files, stack, existing })
}

/// Writes the code into a folder of the repository; nothing is committed.
#[tauri::command]
pub fn design_export_write(
    db: State<'_, Db>,
    id: String,
    screens: Vec<String>,
    project_id: String,
    folder: String,
    styling: Option<String>,
    skip: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    let root = project_root(&db, &project_id)?;
    let stack = export::detect(&root);
    let mut files = export::export(&row.doc, &screens, styling_of(styling.as_deref(), Some(&stack)))?;
    // The files unticked in the preview (paths as the preview lists them): left as they are in the
    // repository, or not created.
    if let Some(skip) = skip.filter(|s| !s.is_empty()) {
        files.retain(|f| !skip.contains(&f.path));
    }
    export::write(&root, &folder, &files)
}

#[tauri::command]
pub fn design_a11y(db: State<'_, Db>, id: String, screen: Option<String>) -> Result<Vec<a11y::Finding>, String> {
    let conn = conn_of(&db)?;
    let row = store::get(&conn, &id)?.ok_or("El diseño ya no existe")?;
    // «Revisión»: accessibility and what the tree tells of the composition; the canvas adds what
    // only the drawn screens show.
    let mut findings = a11y::review(&row.doc, screen.as_deref());
    findings.extend(crate::design::composition::review(&row.doc, screen.as_deref()));
    // The whole design's review is kept with the rest of what was verified («Estado del commit»), once per
    // answer: the panel asks every time it opens. One screen's is a look, not a verdict.
    if screen.is_none() {
        let verdict = crate::quality::adapt::design(&findings);
        let mut run = crate::quality::NewRun::new(crate::quality::model::source::DESIGN, row.workspace_id.clone(), row.origin_project_id.clone().unwrap_or_default())
            .about(crate::links::EntityRef::new(crate::links::Kind::Design, id.clone()).to_string())
            .summary(row.name.clone())
            .findings(verdict.findings);
        run.status = verdict.status;
        crate::quality::keep_on(&conn, run);
    }
    Ok(findings)
}

#[tauri::command]
pub fn design_flow_edges(db: State<'_, Db>, id: String) -> Result<Vec<crate::design::doc::FlowEdge>, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    Ok(row.doc.flow_edges())
}

/// Whether a Figma token is saved (never the token itself).
#[tauri::command]
pub fn design_figma_token_status() -> Result<bool, String> {
    Ok(crate::secrets::get_secret(figma::SECRET_KEY)?.is_some_and(|t| !t.trim().is_empty()))
}

#[tauri::command]
pub fn design_figma_set_token(token: String) -> Result<(), String> {
    if token.trim().is_empty() {
        return crate::secrets::delete_secret(figma::SECRET_KEY);
    }
    crate::secrets::set_secret(figma::SECRET_KEY, token.trim())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FigmaImported {
    pub design: store::DesignRow,
    pub outcomes: Vec<Outcome>,
    pub screens: usize,
    pub components: usize,
    pub tokens: usize,
    pub notes: Vec<String>,
}

/// Imports a Figma file or frame into a design, as a new page.
#[tauri::command]
pub async fn design_figma_import(db: State<'_, Db>, id: String, url: String) -> Result<FigmaImported, String> {
    let token = crate::secrets::get_secret(figma::SECRET_KEY)?.filter(|t| !t.trim().is_empty()).ok_or("Falta el token de Figma: guárdalo primero")?;
    let import = figma::import(&token, &url, "Figma").await?;
    let (design, outcomes) = store::apply(&*conn_of(&db)?, &id, &import.ops)?;
    let mut notes = import.notes;
    let failed = outcomes.iter().filter(|o| !o.ok).count();
    if failed > 0 {
        notes.push(format!("{failed} elementos no se pudieron importar"));
    }
    Ok(FigmaImported { design, outcomes, screens: import.screens, components: import.components, tokens: import.tokens, notes })
}

#[derive(Serialize)]
pub struct ImageKeys {
    pub openai: bool,
    pub gemini: bool,
}

/// Which providers have an API key saved for drawing pictures — never the keys.
#[tauri::command]
pub fn design_image_key_status() -> Result<ImageKeys, String> {
    let has = |p: &str| -> Result<bool, String> {
        Ok(crate::secrets::get_secret(crate::design::image::secret_key(p)?)?.is_some_and(|k| !k.trim().is_empty()))
    };
    Ok(ImageKeys { openai: has("openai")?, gemini: has("gemini")? })
}

/// Saves (or, empty, forgets) a provider's API key for drawing pictures.
#[tauri::command]
pub fn design_image_set_key(provider: String, key: String) -> Result<(), String> {
    let name = crate::design::image::secret_key(&provider)?;
    if key.trim().is_empty() {
        return crate::secrets::delete_secret(name);
    }
    crate::secrets::set_secret(name, key.trim())
}

/// Draws a picture for an image node and answers it as the `data:` URL the node's `src` takes. The
/// design is not changed here: the editor sets the `src` as any other edit, so it can be undone.
#[tauri::command]
pub async fn design_generate_image(
    db: State<'_, Db>,
    id: String,
    node: String,
    prompt: String,
    provider: String,
    model: Option<String>,
) -> Result<String, String> {
    let (design, alt, shape) = {
        let conn = conn_of(&db)?;
        let row = store::get_stored(&conn, &id).map_err(|e| e.to_string())?.ok_or("El diseño ya no existe")?;
        let n = row.doc.find(&node).ok_or_else(|| format!("No existe el nodo {node}"))?;
        if n.kind != "image" {
            return Err("Solo un nodo de imagen lleva una imagen generada".into());
        }
        let alt = n.props.get("alt").and_then(serde_json::Value::as_str).unwrap_or_default().to_string();
        let size = |k: &str| n.layout.get(k).and_then(serde_json::Value::as_f64);
        (row.name.clone(), alt, crate::design::image::Shape::of(size("width"), size("height")))
    };
    let asked = crate::design::image::prompt_for(&prompt, &alt, &design);
    if prompt.trim().is_empty() && alt.trim().is_empty() {
        return Err("Describe la imagen (o escribe su texto alternativo)".into());
    }
    let key = crate::secrets::get_secret(crate::design::image::secret_key(&provider)?)?
        .filter(|k| !k.trim().is_empty())
        .ok_or("Falta la clave de API del proveedor de imágenes: guárdala primero")?;
    let bytes = crate::design::image::draw(&provider, &key, model.as_deref(), &asked, shape).await?;
    crate::design::image::to_data_url(&bytes)
}

/// Attaches the design to a repository as a file (`design/<name>.cfdesign.json` by default).
#[tauri::command]
pub fn design_link_to_repo(db: State<'_, Db>, id: String, project_id: String, path: Option<String>) -> Result<store::DesignRow, String> {
    let conn = conn_of(&db)?;
    let row = store::get_stored(&conn, &id).map_err(|e| e.to_string())?.ok_or("El diseño ya no existe")?;
    let path = path.filter(|p| !p.trim().is_empty()).unwrap_or_else(|| store::default_path(&row.name));
    let row = store::link(&conn, &id, &project_id, &path)?;
    tools::changed(&row.workspace_id, &row.id);
    Ok(row)
}

/// Whether attaching to `path` would go through — asked while the person types it.
#[tauri::command]
pub fn design_check_attach(db: State<'_, Db>, id: String, project_id: String, path: String) -> Result<store::AttachCheck, String> {
    store::attach_check(&*conn_of(&db)?, &id, &project_id, &path)
}

#[tauri::command]
pub fn design_unlink(db: State<'_, Db>, id: String) -> Result<(), String> {
    store::unlink(&*conn_of(&db)?, &id)
}

/// Opens a design file of a repository (one someone else attached, or pulled) as a design of the
/// workspace, attached to that file.
#[tauri::command]
pub fn design_open_from_repo(db: State<'_, Db>, workspace_id: String, project_id: String, path: String) -> Result<store::DesignRow, String> {
    let conn = conn_of(&db)?;
    let rel = store::clean_relative(&path)?;
    let root = PathBuf::from(queries::get_project(&conn, &project_id).map_err(|e| e.to_string())?.ok_or("El repositorio ya no existe")?.local_path);
    let text = std::fs::read_to_string(root.join(&rel)).map_err(|e| format!("No se pudo leer {rel}: {e}"))?;
    let doc: DesignDoc = serde_json::from_str(&text).map_err(|e| format!("{rel} no es un diseño: {e}"))?;
    // Already open in this workspace: that one.
    if let Some(existing) = store::list(&conn, &workspace_id)
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|d| d.origin_project_id.as_deref() == Some(project_id.as_str()) && d.origin_path.as_deref() == Some(rel.as_str()))
    {
        return store::get(&conn, &existing.id)?.ok_or_else(|| "El diseño ya no existe".into());
    }
    let name = Path::new(&rel).file_name().map(|n| n.to_string_lossy().trim_end_matches(".cfdesign.json").to_string()).unwrap_or_else(|| "Diseño".into());
    let row = store::create(&conn, &workspace_id, &name, &doc)?;
    store::link(&conn, &row.id, &project_id, &rel)
}

/// The design files a repository holds, to offer them in «Diseño».
#[tauri::command]
pub async fn design_repo_files(db: State<'_, Db>, project_id: String) -> Result<Vec<String>, String> {
    let root = project_root(&db, &project_id)?;
    tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        find_design_files(&root, &root, 0, &mut out);
        out.sort();
        out
    })
    .await
    .map_err(|e| e.to_string())
}

fn find_design_files(root: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
    if depth > 5 || out.len() > 200 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let path = e.path();
        if path.is_dir() {
            if !name.starts_with('.') && !matches!(name.as_str(), "node_modules" | "target" | "dist" | "build") {
                find_design_files(root, &path, depth + 1, out);
            }
        } else if name.ends_with(".cfdesign.json") {
            out.push(path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/"));
        }
    }
}

/// What the other parts of the app need to hand a design to a chat: its name and screens.
#[tauri::command]
pub fn design_outline(db: State<'_, Db>, id: String) -> Result<Value, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    Ok(serde_json::json!({
        "id": row.id,
        "name": row.name,
        "screens": row.doc.screens().map(|s| serde_json::json!({ "id": s.id, "name": s.name, "width": s.width })).collect::<Vec<_>>(),
        "originProjectId": row.origin_project_id,
        "originPath": row.origin_path,
    }))
}
