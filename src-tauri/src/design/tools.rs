//! The designs of the workspace, for the chats of its repositories and of the workspace itself:
//! list them, read a design or a screen, get the code of a screen in the repository's stack, and —
//! on a turn that may act — propose changes. A proposal never applies itself: it waits in «Diseño»
//! for a person to accept it, whole or in part.

use serde_json::{json, Value};
use tauri::Emitter;

use super::doc::{DesignDoc, Op};
use super::{export, store};

const TOOLS: [&str; 5] = ["design_list", "design_read", "design_export", "design_propose", "design_create"];

pub fn is_tool(name: &str) -> bool {
    TOOLS.contains(&name)
}

pub const INSTRUCTIONS: &str = "\n\nDesigns (CodeFlow «Diseño»): the workspace has UI/UX designs — screens as trees of nodes with real flex/grid layout, design tokens, components and UX flows. When the user mentions a design, a screen of it, or asks to implement «the design», call design_list, then design_read for the screen, and design_export to get its React code in this repository's stack as a starting point. Adapt it to the components, styles and conventions this repository already has instead of pasting it as-is. To change a design, use design_propose: the change waits for the user's review in «Diseño».";

/// Whether the run's workspace has any design, so the instructions mention them only then.
pub fn has_designs(root: &str, session: &str) -> bool {
    let caller = Caller { root: root.to_string(), session: session.to_string(), acts: false, conversation: None };
    let Ok(workspace) = workspace_of(&caller) else { return false };
    crate::ai_usage::with_conn(|conn| {
        conn.query_row("SELECT EXISTS(SELECT 1 FROM design_docs WHERE workspace_id = ?1)", [&workspace], |r| r.get::<_, bool>(0)).unwrap_or(false)
    })
    .unwrap_or(false)
}

pub fn schemas(acts: bool) -> Vec<Value> {
    let design = json!({"type": "string", "description": "The design's id or name"});
    let mut tools = vec![
        json!({
            "name": "design_list",
            "description": "The workspace's UI/UX designs (CodeFlow «Diseño»): id, name, screens, components, and the repository each is attached to.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
        json!({
            "name": "design_read",
            "description": "A design as JSON: its tokens, components, UX flows and screens (each a tree of nodes: frame/text/image/icon/input/instance/vector with layout, style and props; style values like {color.primary} are tokens). With screen, only that screen plus the tokens and components it uses.",
            "inputSchema": {"type": "object", "properties": {
                "design": design.clone(),
                "screen": {"type": "string", "description": "A screen's id or name. Optional."}
            }, "required": ["design"]},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
        json!({
            "name": "design_export",
            "description": "React code for screens of a design: TSX with CSS Modules, or with Tailwind when this repository uses it, plus tokens.css and the components the screens use. Returned as text, nothing is written: use it as the starting point and adapt it to the repository.",
            "inputSchema": {"type": "object", "properties": {
                "design": design.clone(),
                "screens": {"type": "array", "items": {"type": "string"}, "description": "Screen ids or names. Empty: all."},
                "styling": {"type": "string", "enum": ["css-modules", "tailwind"], "description": "Optional; by default what the repository uses."}
            }, "required": ["design"]},
            "annotations": {"readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false},
        }),
    ];
    if acts {
        tools.push(json!({
            "name": "design_propose",
            "description": format!("Proposes changes to a design as a list of operations. Nothing changes until the user accepts the proposal in «Diseño». Read the design first and use its ids. {}", OPS_SUMMARY),
            "inputSchema": {"type": "object", "properties": {
                "design": design.clone(),
                "summary": {"type": "string", "description": "What the change does and why, for the user"},
                "ops": {"type": "array", "items": {"type": "object"}, "description": "The operations, in order"}
            }, "required": ["design", "summary", "ops"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false},
        }));
        tools.push(json!({
            "name": "design_create",
            "description": "Creates an empty design in this workspace (one page, one screen, starter tokens), to then fill with design_propose.",
            "inputSchema": {"type": "object", "properties": {
                "name": {"type": "string"},
                "width": {"type": "integer", "description": "The first screen's width: 390 phone, 768 tablet, 1440 desktop. Default 390."}
            }, "required": ["name"]},
            "annotations": {"readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false},
        }));
    }
    tools
}

const OPS_SUMMARY: &str = "Operations ({\"op\": …}): add_screen {page, screen:{id,name,width,root:Node}}, update_screen, remove_screen, add_node {parent, node, index?}, update_node {id, breakpoint?, layout?, style?, props?, name?, hidden?, variant?} (maps merge, null removes a key), remove_node, move_node {id, parent, index?}, set_interactions {id, interactions:[{on:click|hover|submit, action:navigate|back|toggle|overlay|url, target?}]}, set_token {group:color|font|size|spacing|radius|shadow, name, value, dark?}, add_component {component:{id,name,props?,variants?,root}}, update_component, make_component {node,name}, add_flow {flow:{from,to,label}}. Node = {id, type: frame|text|image|icon|input|instance|vector, name?, layout:{display:flex|grid|absolute, direction, gap, padding, align, justify, width/height: px|\"fill\"|\"hug\"}, style:{CSS in camelCase, tokens as \"{color.primary}\"}, props:{text, as (semantic tag), src, alt, icon (lucide name), label, placeholder}, children}.";

pub struct Caller {
    pub root: String,
    pub session: String,
    pub acts: bool,
    /// The chat whose turn this is, when it is one: what a design it creates or proposes on is
    /// filed under (`links::capture`).
    pub conversation: Option<String>,
}

/// «This chat made that design» (`crate::links`), when the turn is a chat's. Never an error: a
/// link that could not be written is not a reason to fail the proposal.
fn made_here(caller: &Caller, workspace: &str, design_id: &str) {
    let Some(conversation) = caller.conversation.as_deref() else { return };
    let Some(app) = crate::ai_usage::app() else { return };
    let project = crate::agentcli::place::of(app, &caller.root, &caller.session).project.map(|p| p.id);
    let design = crate::links::EntityRef::new(crate::links::Kind::Design, design_id);
    let chat = crate::ai_usage::with_conn(|conn| {
        let chat = crate::links::capture::chat_of_conversation(conn, conversation, project.as_deref())?;
        crate::links::capture::record_produced(conn, workspace, &chat, &design).then_some(chat)
    })
    .flatten();
    if let Some(chat) = chat {
        let _ = app.emit(crate::commands::links_cmd::CHANGED_EVENT, json!({ "refs": [chat.to_string(), design.to_string()] }));
    }
}

fn workspace_of(caller: &Caller) -> Result<String, String> {
    let app = crate::ai_usage::app().ok_or("CodeFlow is not running")?;
    crate::agentcli::place::of(app, &caller.root, &caller.session).workspace_id.ok_or_else(|| "This run is not in a CodeFlow workspace".to_string())
}

fn with_conn<T>(f: impl FnOnce(&rusqlite::Connection) -> Result<T, String>) -> Result<T, String> {
    crate::ai_usage::with_conn(f).unwrap_or_else(|| Err("CodeFlow's database is not available".into()))
}

/// A design of the workspace by id or name.
fn find(workspace: &str, which: &str) -> Result<store::DesignRow, String> {
    let which = which.trim();
    with_conn(|conn| {
        let all = store::list(conn, workspace).map_err(|e| e.to_string())?;
        let hit = all
            .iter()
            .find(|d| d.id == which)
            .or_else(|| all.iter().find(|d| d.name.eq_ignore_ascii_case(which)))
            .or_else(|| all.iter().find(|d| d.name.to_lowercase().contains(&which.to_lowercase())))
            .ok_or_else(|| {
                let names: Vec<&str> = all.iter().map(|d| d.name.as_str()).collect();
                if names.is_empty() { "This workspace has no designs".to_string() } else { format!("No design «{which}». The designs: {}", names.join(", ")) }
            })?;
        store::get(conn, &hit.id)?.ok_or_else(|| "The design no longer exists".into())
    })
}

fn screen_id(doc: &DesignDoc, which: &str) -> Result<String, String> {
    doc.screens()
        .find(|s| s.id == which)
        .or_else(|| doc.screens().find(|s| s.name.eq_ignore_ascii_case(which.trim())))
        .map(|s| s.id.clone())
        .ok_or_else(|| format!("No screen «{which}». The screens: {}", doc.screens().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", ")))
}

pub async fn call(caller: &Caller, name: &str, args: &Value) -> Result<String, String> {
    let workspace = workspace_of(caller)?;
    let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    match name {
        "design_list" => {
            let list = with_conn(|conn| store::list(conn, &workspace).map_err(|e| e.to_string()))?;
            if list.is_empty() {
                return Ok("This workspace has no designs yet.".into());
            }
            let projects = with_conn(|conn| crate::db::queries::list_projects(conn, &workspace).map_err(|e| e.to_string())).unwrap_or_default();
            let rows: Vec<Value> = list
                .iter()
                .map(|d| {
                    let repo = d.origin_project_id.as_ref().and_then(|p| projects.iter().find(|x| &x.id == p)).map(|p| p.name.clone());
                    json!({ "id": d.id, "name": d.name, "screens": d.screens, "components": d.components, "pendingProposals": d.pending, "repository": repo, "file": d.origin_path })
                })
                .collect();
            Ok(serde_json::to_string_pretty(&rows).unwrap_or_default())
        }
        "design_read" => {
            let row = find(&workspace, &arg("design").ok_or("design is required")?)?;
            let doc = &row.doc;
            let out = match arg("screen") {
                None => json!({ "id": row.id, "name": row.name, "design": doc, "flows": doc.flow_edges() }),
                Some(which) => {
                    let id = screen_id(doc, &which)?;
                    let screen = doc.screen(&id).expect("found");
                    let mut used = Vec::new();
                    screen.root.walk(&mut |n| {
                        if let Some(c) = &n.component {
                            used.push(c.clone());
                        }
                    });
                    let components: Vec<_> = doc.components.iter().filter(|c| used.contains(&c.id)).collect();
                    let flows: Vec<_> = doc.flow_edges().into_iter().filter(|e| e.from == id || e.to == id).collect();
                    let names: Vec<Value> = doc.screens().map(|s| json!({ "id": s.id, "name": s.name })).collect();
                    json!({ "id": row.id, "name": row.name, "screen": screen, "tokens": doc.tokens, "components": components, "flows": flows, "allScreens": names })
                }
            };
            // What it is tied to (`crate::links`): the story it draws, the chat it was made in.
            let mut out = out;
            let tied = with_conn(|conn| {
                Ok(crate::links::tools::for_model(conn, Some(&workspace), &crate::links::EntityRef::new(crate::links::Kind::Design, row.id.as_str()), true))
            })
            .unwrap_or_default();
            if !tied.is_empty() {
                out["related"] = Value::String(tied);
            }
            Ok(serde_json::to_string(&out).unwrap_or_default())
        }
        "design_export" => {
            let row = find(&workspace, &arg("design").ok_or("design is required")?)?;
            let screens: Vec<String> = args
                .get("screens")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(|s| screen_id(&row.doc, s)).collect::<Result<_, _>>())
                .transpose()?
                .unwrap_or_default();
            let stack = export::detect(std::path::Path::new(&caller.root));
            let styling = match arg("styling").as_deref() {
                Some("tailwind") => export::Styling::Tailwind,
                Some("css-modules") => export::Styling::CssModules,
                _ => stack.styling,
            };
            let files = export::export(&row.doc, &screens, styling)?;
            let mut out = format!(
                "Generated from the design «{}» ({}). Starting point only: adapt names, imports and styles to this repository.{}\n",
                row.name,
                if styling == export::Styling::Tailwind { "Tailwind arbitrary properties" } else { "CSS Modules" },
                if stack.lucide { "" } else { " Icons import from lucide-react, which this repository does not list: use its own icons." }
            );
            for f in files {
                if f.binary {
                    // The bytes are no use to a model: it is told the file exists.
                    out.push_str(&format!("\n--- {} --- (imagen del diseño, {} KB; «Exportar código» en Diseño la escribe)\n", f.path, f.content.len() * 3 / 4 / 1024));
                    continue;
                }
                let lang = if f.path.ends_with(".css") { "css" } else { "tsx" };
                out.push_str(&format!("\n--- {} ---\n```{lang}\n{}```\n", f.path, f.content));
            }
            Ok(out)
        }
        "design_propose" => {
            if !caller.acts {
                return Err("design_propose is not available on a read-only turn".into());
            }
            let row = find(&workspace, &arg("design").ok_or("design is required")?)?;
            let summary = arg("summary").unwrap_or_default();
            let raw = args.get("ops").and_then(Value::as_array).cloned().ok_or("ops is required: a list of operations")?;
            let mut ops: Vec<Op> = Vec::new();
            let mut bad = Vec::new();
            for (i, r) in raw.into_iter().enumerate() {
                let kind = r.get("op").and_then(Value::as_str).unwrap_or("?").to_string();
                match serde_json::from_value::<Op>(r) {
                    Ok(op) => ops.push(op),
                    Err(e) => bad.push(format!("#{i} {kind}: {e}")),
                }
            }
            if !bad.is_empty() {
                return Err(format!("These operations do not parse; fix them and propose again:\n{}", bad.join("\n")));
            }
            let outcomes = row.doc.clone().apply(&ops);
            let failed: Vec<String> = outcomes.iter().filter(|o| !o.ok).map(|o| format!("#{} {}", o.index, o.error.clone().unwrap_or_default())).collect();
            if failed.len() == ops.len() {
                return Err(format!("None of the operations applies to the design as it is:\n{}", failed.join("\n")));
            }
            let p = with_conn(|conn| store::add_proposal(conn, &row.id, "chat", "", &summary, &ops))?;
            changed(&row.workspace_id, &row.id);
            made_here(caller, &row.workspace_id, &row.id);
            let mut text = format!("Proposed {} changes to «{}». They wait for the user's review in «Diseño» (proposal {}).", ops.len(), row.name, p.id);
            if !failed.is_empty() {
                text.push_str(&format!("\nThese would not apply as the design is now:\n{}", failed.join("\n")));
            }
            Ok(text)
        }
        "design_create" => {
            if !caller.acts {
                return Err("design_create is not available on a read-only turn".into());
            }
            let name = arg("name").ok_or("name is required")?;
            let width = args.get("width").and_then(Value::as_u64).map(|w| w.clamp(240, 2560) as u32).unwrap_or(390);
            let mut doc = DesignDoc::starter("Inicio");
            doc.pages[0].screens[0].width = width;
            doc.pages[0].screens[0].height = Some(if width >= 1024 { 900 } else { 844 });
            let row = with_conn(|conn| store::create(conn, &workspace, &name, &doc))?;
            changed(&row.workspace_id, &row.id);
            made_here(caller, &row.workspace_id, &row.id);
            let s = &row.doc.pages[0].screens[0];
            Ok(format!(
                "Created the design «{}» (id {}). Page {}; screen «{}» (id {}, root frame {}). Fill it with design_propose.",
                row.name, row.id, row.doc.pages[0].id, s.name, s.id, s.root.id
            ))
        }
        other => Err(format!("unknown tool {other}")),
    }
}

/// Tells every window a design changed, so «Diseño» shows a new proposal at once.
pub fn changed(workspace_id: &str, design_id: &str) {
    if let Some(app) = crate::ai_usage::app() {
        let _ = app.emit("design:changed", json!({ "workspaceId": workspace_id, "designId": design_id }));
    }
}

/// Tells every window the body of a design changed — an edit, an undo, an accepted proposal — so a
/// prototype open in its own window follows what is being designed. Separate from
/// [`changed`]: that one reloads lists and proposals, which an edit does not need.
pub fn edited(design_id: &str) {
    if let Some(app) = crate::ai_usage::app() {
        let _ = app.emit("design:edited", json!({ "designId": design_id }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acting_tools_are_only_offered_to_a_turn_that_may_act() {
        let read: Vec<String> = schemas(false).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(read, ["design_list", "design_read", "design_export"]);
        let all: Vec<String> = schemas(true).iter().map(|t| t["name"].as_str().unwrap().to_string()).collect();
        assert!(all.contains(&"design_propose".to_string()) && all.contains(&"design_create".to_string()));
        assert!(all.iter().all(|n| is_tool(n)));
    }
}
