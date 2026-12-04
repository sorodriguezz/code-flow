//! `@diseño:<nombre>` in a repository or workspace chat: the design rides the question — its
//! tokens, components, flows and screens, or an outline when it is large — so «implementa
//! @diseño:Onboarding» works without the model having to find the design first. The MCP tools
//! (`design_read`, `design_export`) are still how it reads a screen whole or gets code.

use rusqlite::Connection;

use super::{ai, store};

/// What follows `@diseño:` / `@diseno:` / `@design:` — read by `chat_refs::refs::tagged`.
pub const PREFIXES: [&str; 3] = ["@diseño:", "@diseno:", "@design:"];

/// How much of one design rides the question.
pub const DESIGN_CHARS: usize = 30_000;

/// A design of the workspace by its name (any case) or id.
fn find(conn: &Connection, workspace_id: &str, handle: &str) -> Result<Option<store::DesignRow>, String> {
    let list = store::list(conn, workspace_id).map_err(|e| e.to_string())?;
    let hit = list
        .iter()
        .find(|d| d.id == handle)
        .or_else(|| list.iter().find(|d| d.name.eq_ignore_ascii_case(handle)))
        .or_else(|| list.iter().find(|d| d.name.to_lowercase() == handle.to_lowercase()));
    match hit {
        Some(d) => store::get(conn, &d.id),
        None => Ok(None),
    }
}

/// The note for one cited design.
pub fn note(conn: &Connection, workspace_id: &str, handle: &str) -> String {
    match find(conn, workspace_id, handle) {
        Ok(Some(row)) => {
            let mut body = ai::payload(&row.doc, &row.name, None, &[], "");
            if body.chars().count() > DESIGN_CHARS {
                body = format!("{}\n[…cortado: design_read lo lee entero]", body.chars().take(DESIGN_CHARS).collect::<String>());
            }
            let screens: Vec<String> = row.doc.screens().map(|s| format!("«{}» ({}px)", s.name, s.width)).collect();
            format!(
                "@diseño:{handle} → «{}» (id {}; pantallas: {}):\n````json\n{body}\n````\nPara una pantalla entera usa design_read; para el código en el stack de este repositorio, design_export — y adáptalo a los componentes que el repositorio ya tiene.",
                row.name,
                row.id,
                if screens.is_empty() { "ninguna".into() } else { screens.join(", ") },
            )
        }
        Ok(None) => format!("@diseño:{handle}: no hay ningún diseño con ese nombre en este workspace."),
        Err(e) => format!("@diseño:{handle}: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::design::doc::DesignDoc;

    #[test]
    fn a_cited_design_is_found_by_name_in_any_case() {
        let conn = Connection::open_in_memory().unwrap();
        store::migrate(&conn).unwrap();
        let row = store::create(&conn, "ws", "Onboarding", &DesignDoc::starter("Onboarding")).unwrap();
        let found = note(&conn, "ws", "onboarding");
        assert!(found.contains(&row.id), "{found}");
        assert!(found.contains("design_export"));
        assert!(note(&conn, "ws", "nada").contains("no hay ningún diseño"));
        assert!(note(&conn, "otro", "Onboarding").contains("no hay ningún diseño"));
    }
}
