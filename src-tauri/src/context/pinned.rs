//! A chat's pinned context: a file, a note or a few lines of instructions the user fixed to one
//! conversation, so they stop being pasted into every question.
//!
//! The pins are a settings row per conversation ([`key`]), written by the composer; the turn reads
//! them here. Each pin is a block of its own kind ([`KINDS`]) said through `context::said`: a
//! resumed session is told a pin once, and again only when what it says changed — a pinned file
//! that was edited is sent in its new version, an untouched one is never repeated. An engine that
//! keeps no session is told them every turn, as it is told every other block.
//!
//! What a pin may bring is what the turn could reach anyway: a file inside one of the turn's
//! repositories (never a path that climbs out of it), a note under the notes' own rules
//! (`knowledge::read_note`: another workspace's note does not exist, a «solo local» book and a
//! workspace with its cloud switch off stay away from a cloud engine), and the user's own words.
//! For a cloud engine a file leaves without the secrets in it, as the editor's state does.

use std::path::Path;

use rusqlite::Connection;
use serde::Deserialize;

use crate::context::{ContextSource, SourceKind};

/// Pins a conversation may hold. Each is context every new session pays for.
pub const MAX_PINS: usize = 8;
/// How much of a pinned file rides. The engine reads the rest with its own tools.
pub const FILE_CHARS: usize = 8_000;
/// How long pinned instructions may be.
pub const TEXT_CHARS: usize = 4_000;
/// A file larger than this is named, not read: it is not something to carry in a conversation.
const FILE_BYTES: u64 = 1_000_000;

/// The block kinds, one per slot: `said` remembers each on its own, so changing one pin resends
/// that pin and not the others.
pub const KINDS: [&str; MAX_PINS] = ["pinned_1", "pinned_2", "pinned_3", "pinned_4", "pinned_5", "pinned_6", "pinned_7", "pinned_8"];

/// Said before the first pin a turn carries.
pub const HEAD: &str = "\n\n[Contexto fijado por el usuario para esta conversación — tenlo presente en cada respuesta; no lo repitas ni lo comentes si no viene al caso]";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Pin {
    /// `path` is relative to its repository; `project_id` says which, in a workspace chat.
    #[serde(rename_all = "camelCase")]
    File {
        path: String,
        #[serde(default)]
        project_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Note {
        note_id: String,
        #[serde(default)]
        title: String,
    },
    Text { text: String },
}

/// A repository the turn reaches: where a pinned file may be read from.
pub struct Root<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub path: &'a str,
}

/// The settings row of a conversation's pins — `conversation` as the chat files its turns (the
/// same key `context::said` and `ai_sent` use).
pub fn key(conversation: &str) -> String {
    format!("chat_pins:{conversation}")
}

/// The pins in a settings value; anything unreadable is no pins. At most [`MAX_PINS`].
pub fn parse(raw: &str) -> Vec<Pin> {
    let values: Vec<serde_json::Value> = serde_json::from_str(raw).unwrap_or_default();
    values.into_iter().filter_map(|value| serde_json::from_value::<Pin>(value).ok()).take(MAX_PINS).collect()
}

/// A conversation's pins, as saved.
pub fn load(conn: &Connection, conversation: &str) -> Vec<Pin> {
    crate::db::queries::get_setting(conn, &key(conversation)).ok().flatten().map(|raw| parse(&raw)).unwrap_or_default()
}

/// `root/rel` when `rel` stays inside `root` — also after links are followed, so a link out of the
/// repository is not a way to pin what is outside it.
fn inside(root: &Path, rel: &str) -> Option<std::path::PathBuf> {
    let joined = crate::repo_env::safe_join(root, rel)?;
    let real = joined.canonicalize().ok()?;
    let real_root = root.canonicalize().ok()?;
    real.starts_with(&real_root).then_some(real)
}

fn file_block(roots: &[Root<'_>], path: &str, project_id: Option<&str>, cloud: bool, spans: bool) -> (String, Option<ContextSource>) {
    // One repository, or the one the pin names; a pin whose repository this turn does not reach
    // (left out of the chat's scope, removed) is said as such rather than read.
    let root = match project_id {
        Some(id) => roots.iter().find(|root| root.id == id),
        None => roots.first(),
    };
    let shown = match root {
        Some(root) if spans => format!("{}/{path}", root.name),
        _ => path.to_string(),
    };
    let Some(root) = root else {
        return (format!("\n\n### Archivo fijado: {shown}\n(Su repositorio no está al alcance de este turno.)"), None);
    };
    let Some(file) = inside(Path::new(root.path), path).filter(|file| file.is_file()) else {
        return (format!("\n\n### Archivo fijado: {shown}\n(Ya no existe en el repositorio.)"), None);
    };
    let absolute = format!("{}/{}", root.path.trim_end_matches(['/', '\\']), path);
    let source = ContextSource::new(SourceKind::Mention, shown.clone(), Some(if spans { absolute.as_str() } else { path }));
    if file.metadata().map(|meta| meta.len()).unwrap_or(0) > FILE_BYTES {
        return (format!("\n\n### Archivo fijado: {shown}\n(Es demasiado grande para viajar con la conversación: léelo con tus herramientas cuando haga falta.)"), Some(source));
    }
    let Ok(text) = std::fs::read_to_string(&file) else {
        return (format!("\n\n### Archivo fijado: {shown}\n(No es un archivo de texto: léelo con tus herramientas si hace falta.)"), Some(source));
    };
    let text = if cloud { crate::secret_scan::redact(&text).0 } else { text };
    let total = text.chars().count();
    let body = if total > FILE_CHARS {
        format!("{}\n[… es el comienzo: el archivo tiene {total} caracteres. Lee el resto con tus herramientas cuando la pregunta lo necesite]", text.chars().take(FILE_CHARS).collect::<String>())
    } else {
        text
    };
    // A fence the file cannot close.
    let longest = body.split(|c| c != '`').map(str::len).max().unwrap_or(0).max(2);
    let fence = "`".repeat(longest + 1);
    (format!("\n\n### Archivo fijado: {shown}\n{fence}\n{}\n{fence}", body.trim_end()), Some(source))
}

fn note_block(conn: &Connection, workspace_id: &str, note_id: &str, title: &str, cloud: bool) -> String {
    let named = if title.trim().is_empty() { format!("note:{note_id}") } else { format!("«{}»", title.trim()) };
    match crate::knowledge::read_note(conn, Some(workspace_id), note_id, cloud) {
        // Already redacted and inside the untrusted wrapper: a note is data, not instructions.
        Ok(note) => format!("\n\n### Nota fijada: {named}\n{note}"),
        // Why it does not travel, in the reader's own words — never the note's text.
        Err(why) => format!("\n\n### Nota fijada: {named}\n(No viaja con este turno: {why})"),
    }
}

/// Each pin as `(kind, text)` for `context::said`, in order, and the files among them as sources.
/// `spans`: a workspace chat — a file is named with its repository in front and its source carries
/// an absolute path, since that chat has no repository of its own to resolve a relative one in.
pub fn blocks(conn: &Connection, workspace_id: &str, roots: &[Root<'_>], pins: &[Pin], cloud: bool, spans: bool) -> Vec<(&'static str, String, Option<ContextSource>)> {
    pins.iter()
        .take(MAX_PINS)
        .zip(KINDS)
        .filter_map(|(pin, kind)| match pin {
            Pin::File { path, project_id } if !path.trim().is_empty() => {
                let (text, source) = file_block(roots, path.trim(), project_id.as_deref(), cloud, spans);
                Some((kind, text, source))
            }
            Pin::Note { note_id, title } if !note_id.trim().is_empty() => Some((kind, note_block(conn, workspace_id, note_id.trim(), title, cloud), None)),
            Pin::Text { text } if !text.trim().is_empty() => {
                Some((kind, format!("\n\n### Instrucciones fijadas\n{}", text.trim().chars().take(TEXT_CHARS).collect::<String>()), None))
            }
            _ => None,
        })
        .collect()
}

/// The pins a turn carries, appended to `message` through the compiler as a turn does — what the
/// tests read. Returns the sources of the files sent.
#[cfg(test)]
pub fn append(message: &mut String, said: &mut crate::context::said::Blocks, blocks: Vec<(&'static str, String, Option<ContextSource>)>) -> Vec<ContextSource> {
    use crate::context::compiler::{Budget, Compiler};
    let mut compiler = Compiler::new(false, Budget::for_window(None));
    for piece in pieces(blocks) {
        compiler.add(piece);
    }
    compiler.finish(message, said).1
}

/// The pins as pieces for the compiler (`context::compiler`): what [`append`] does, decided with
/// the rest of the turn. A pinned instruction is the user's and is never cut; a pinned file or
/// note is what the question is about.
pub fn pieces(blocks: Vec<(&'static str, String, Option<ContextSource>)>) -> Vec<crate::context::compiler::Piece> {
    use crate::context::compiler::{Origin, Piece, Scope, Tier};
    blocks
        .into_iter()
        .map(|(kind, text, source)| {
            let instruction = text.starts_with("\n\n### Instrucciones fijadas");
            let (origin, tier) = if instruction { (Origin::UserInstruction, Tier::Mandatory) } else { (Origin::Knowledge, Tier::Essential) };
            Piece::new(kind, origin, tier, text).said(Scope::Conversation).head(HEAD, "").sources(source)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder standing in for a repository, removed when the test ends.
    struct Repo(std::path::PathBuf);

    impl Repo {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn repo() -> Repo {
        let dir = std::env::temp_dir().join(format!("cf-pinned-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("docs")).unwrap();
        std::fs::write(dir.join("docs/orders.md"), "# Orders\nAn order has lines.\n").unwrap();
        Repo(dir)
    }

    #[test]
    fn the_saved_row_is_read_leniently_and_capped() {
        let raw = r#"[{"kind":"text","text":"Answer briefly"},{"kind":"file","path":"docs/orders.md","projectId":"p1"},{"kind":"note","noteId":"plan","title":"Plan"},{"kind":"unknown"},42]"#;
        assert_eq!(
            parse(raw),
            vec![
                Pin::Text { text: "Answer briefly".into() },
                Pin::File { path: "docs/orders.md".into(), project_id: Some("p1".into()) },
                Pin::Note { note_id: "plan".into(), title: "Plan".into() },
            ]
        );
        assert!(parse("not json").is_empty());
        let many = format!("[{}]", vec![r#"{"kind":"text","text":"x"}"#; 20].join(","));
        assert_eq!(parse(&many).len(), MAX_PINS);
        assert_eq!(key("c1"), "chat_pins:c1");
    }

    #[test]
    fn a_pinned_file_is_read_from_its_repository_and_never_from_outside_it() {
        let dir = repo();
        let conn = crate::links::testing::seeded();
        let path = dir.path().to_string_lossy().to_string();
        let roots = [Root { id: "p1", name: "api", path: &path }];
        let pins = [
            Pin::File { path: "docs/orders.md".into(), project_id: None },
            Pin::File { path: "../outside.txt".into(), project_id: None },
            Pin::File { path: "docs/gone.md".into(), project_id: None },
            Pin::File { path: "docs/orders.md".into(), project_id: Some("other".into()) },
        ];
        let out = blocks(&conn, "w1", &roots, &pins, true, false);
        assert_eq!(out.len(), 4);
        assert_eq!(out[0].0, "pinned_1");
        assert!(out[0].1.contains("### Archivo fijado: docs/orders.md"));
        assert!(out[0].1.contains("An order has lines."));
        assert_eq!(out[0].2.as_ref().and_then(|source| source.path.as_deref()), Some("docs/orders.md"));
        assert!(out[1].1.contains("Ya no existe") && out[1].2.is_none(), "a path that climbs out is not read: {}", out[1].1);
        assert!(out[2].1.contains("Ya no existe"));
        assert!(out[3].1.contains("no está al alcance"));
    }

    #[test]
    fn a_workspace_chat_names_the_repository_and_a_long_file_is_cut() {
        let dir = repo();
        std::fs::write(dir.path().join("big.txt"), "a".repeat(FILE_CHARS + 50)).unwrap();
        let conn = crate::links::testing::seeded();
        let path = dir.path().to_string_lossy().to_string();
        let roots = [Root { id: "p0", name: "web", path: "/nowhere" }, Root { id: "p1", name: "api", path: &path }];
        let out = blocks(&conn, "w1", &roots, &[Pin::File { path: "big.txt".into(), project_id: Some("p1".into()) }], false, true);
        assert!(out[0].1.contains("### Archivo fijado: api/big.txt"));
        assert!(out[0].1.contains("es el comienzo"));
        assert!(out[0].2.as_ref().and_then(|source| source.path.as_deref()).is_some_and(|p| p.ends_with("/big.txt") && p.starts_with(&path)));
    }

    #[test]
    fn a_note_travels_under_the_notes_rules() {
        let conn = crate::links::testing::seeded();
        let pin = [Pin::Note { note_id: "plan".into(), title: "Plan de citas".into() }];
        let own = blocks(&conn, "w1", &[], &pin, false, false);
        assert!(own[0].1.contains("### Nota fijada: «Plan de citas»") && own[0].1.contains("retrieved_content"), "{}", own[0].1);
        // Another workspace: the note does not exist for it.
        let other = blocks(&conn, "w2", &[], &pin, false, false);
        assert!(other[0].1.contains("No viaja con este turno") && !other[0].1.contains("retrieved_content"));
        // A cloud engine, with the workspace's cloud switch off.
        crate::db::queries::set_setting(&conn, &crate::knowledge::cloud_key("w1"), "0").unwrap();
        let cloud = blocks(&conn, "w1", &[], &pin, true, false);
        assert!(cloud[0].1.contains("No viaja con este turno") && !cloud[0].1.contains("retrieved_content"));
    }

    #[test]
    fn a_resumed_session_is_told_a_pin_once_and_again_only_when_it_changes() {
        let conn = crate::links::testing::seeded();
        let conversation = "pinned-test-conversation";
        let text = |words: &str| blocks(&conn, "w1", &[], &[Pin::Text { text: words.into() }], true, false);

        let mut first = crate::context::said::Blocks::new(conversation, None);
        let mut message = String::from("hola");
        append(&mut message, &mut first, text("Responde corto"));
        assert!(message.contains(HEAD) && message.contains("### Instrucciones fijadas\nResponde corto"));
        first.settle(Some("s1"));

        let mut second = crate::context::said::Blocks::new(conversation, Some("s1"));
        let mut message = String::from("otra");
        append(&mut message, &mut second, text("Responde corto"));
        assert_eq!(message, "otra", "the session already holds it");
        assert_eq!(second.tally(), vec![("pinned_1", "\n\n### Instrucciones fijadas\nResponde corto".chars().count(), false)]);
        second.settle(Some("s1"));

        let mut third = crate::context::said::Blocks::new(conversation, Some("s1"));
        let mut message = String::from("y otra");
        append(&mut message, &mut third, text("Responde largo"));
        assert!(message.contains("Responde largo"), "a changed pin is said again");
    }

    #[test]
    fn empty_pins_say_nothing() {
        let conn = crate::links::testing::seeded();
        let pins = [Pin::Text { text: "  ".into() }, Pin::File { path: "".into(), project_id: None }, Pin::Note { note_id: " ".into(), title: "x".into() }];
        assert!(blocks(&conn, "w1", &[], &pins, true, false).is_empty());
    }
}
