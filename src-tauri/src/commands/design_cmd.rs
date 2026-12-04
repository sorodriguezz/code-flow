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
) -> Result<Generated, String> {
    let mode = design_ai::Mode::parse(&mode);
    let (row, config) = {
        let conn = conn_of(&db)?;
        let row = store::get(&conn, &id)?.ok_or("El diseño ya no existe")?;
        let config = crate::commands::claude_cmd::load_ai_config_in(&conn, AiTask::Design, Some(&row.workspace_id))?;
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
            design_ai::Mode::FixA11y => "Corrige los problemas de accesibilidad.".to_string(),
            design_ai::Mode::Edit => return Err("Escribe qué quieres diseñar o cambiar".into()),
        }
    } else {
        prompt.clone()
    };
    let text = ai_runs::scoped(app.clone(), run_id.clone(), async {
        crate::ai::design_turn(&*config.engine, &config.binary, &config.model, &system, &ask, &data, &attachments).await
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
    let proposal = if parsed.ops.is_empty() {
        None
    } else {
        let origin = match mode {
            design_ai::Mode::Edit => "ai",
            design_ai::Mode::Critique => "critique",
            design_ai::Mode::FixA11y => "a11y",
        };
        Some(store::add_proposal(&*conn_of(&db)?, &id, origin, &prompt, &parsed.summary, &parsed.ops)?)
    };
    Ok(Generated { proposal, summary: parsed.summary, outcomes: parsed.outcomes, unreadable: parsed.unreadable })
}

/// Tokens read from a repository, to review before applying them as operations.
#[tauri::command]
pub async fn design_extract_tokens(db: State<'_, Db>, project_id: String) -> Result<tokens::Extraction, String> {
    let root = project_root(&db, &project_id)?;
    tokio::task::spawn_blocking(move || tokens::extract(&root)).await.map_err(|e| e.to_string())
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
) -> Result<Vec<String>, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    let root = project_root(&db, &project_id)?;
    let stack = export::detect(&root);
    let files = export::export(&row.doc, &screens, styling_of(styling.as_deref(), Some(&stack)))?;
    export::write(&root, &folder, &files)
}

#[tauri::command]
pub fn design_a11y(db: State<'_, Db>, id: String, screen: Option<String>) -> Result<Vec<a11y::Finding>, String> {
    let row = store::get(&*conn_of(&db)?, &id)?.ok_or("El diseño ya no existe")?;
    Ok(a11y::review(&row.doc, screen.as_deref()))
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
