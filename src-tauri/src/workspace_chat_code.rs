//! What the workspace chat is told about the code, beyond where its repositories are: the editor's
//! state when the Editor is on screen, and the diffs a question names — `@<repo>:cambios`,
//! `@<repo>:rama`, `@commit:<hash>`.
//!
//! The repository chat has had both since it existed (`context::editor_note_parts`,
//! `ai::special_mentions`). The workspace chat works across folders, so here everything says which
//! repository it is about, and only a repository this turn may reach is ever read.
//!
//! The editor's state is said in parts through `context::said`, as in the repository chat: a
//! resumed session is told only what changed since the turn before.

use std::path::Path;

use serde::Deserialize;

use crate::context::{ContextSource, EditorContext};
use crate::workspace_chat::RepoLine;

/// The editor's state as the workspace chat sends it: which repository the Editor shows, and what
/// is open in it. Paths inside are relative to that repository.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorAt {
    pub project_id: String,
    #[serde(default)]
    pub context: EditorContext,
}

/// The editor's note, part by part (see `context::editor_note_parts`), headed by the repository it
/// is about. Nothing when the Editor shows a repository this turn may not reach, or one that is not
/// on disk. The sources carry absolute paths: a chip of this chat has no repository of its own to
/// resolve a relative one in.
pub fn editor_parts(editor: &EditorAt, repos: &[RepoLine]) -> (Vec<(&'static str, String)>, Vec<ContextSource>) {
    let Some(repo) = repos.iter().find(|repo| repo.id == editor.project_id && repo.on_disk) else {
        return (Vec::new(), Vec::new());
    };
    let (parts, sources) = crate::context::editor_note_parts(&editor.context, Path::new(&repo.path));
    if parts.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let root = repo.path.trim_end_matches(['/', '\\']);
    let mut out: Vec<(&'static str, String)> =
        vec![("editor_repo", format!("- El Editor está en el repositorio {} ({root}); las rutas de esta nota son relativas a él.", repo.name))];
    out.extend(parts);
    let sources = sources
        .into_iter()
        .map(|mut source| {
            source.path = source.path.map(|path| format!("{root}/{path}"));
            source
        })
        .collect();
    (out, sources)
}

/// Which diff of a repository a question names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Diff {
    Changes,
    Branch,
}

/// The `@<repo>:cambios` / `@<repo>:rama` (and `:changes` / `:branch`) of a question, as the index
/// of the repository in `names` and which diff — in the order written, each once. `names` are the
/// repositories as a mention writes them (`ai::mention_name`).
pub fn diff_mentions(message: &str, names: &[String]) -> Vec<(usize, Diff)> {
    let mut out: Vec<(usize, Diff)> = Vec::new();
    for token in message.split_whitespace() {
        let Some(raw) = token.strip_prefix('@') else { continue };
        let Some((head, word)) = raw.split_once(':') else { continue };
        let Some(index) = names.iter().position(|name| name.eq_ignore_ascii_case(head)) else { continue };
        let which = match word.trim_end_matches(|c: char| matches!(c, ',' | '.' | ';' | ')' | '?' | '!' | ':')).to_lowercase().as_str() {
            "cambios" | "changes" => Diff::Changes,
            "rama" | "branch" => Diff::Branch,
            _ => continue,
        };
        if !out.contains(&(index, which)) {
            out.push((index, which));
        }
    }
    out
}

/// How many diffs one question brings: each can be [`crate::ai::MENTION_DIFF_CHARS`] long.
const MAX_DIFFS: usize = 3;

fn changes_note(repo: &RepoLine, said: &str) -> String {
    let diff = crate::git::diff::get_uncommitted_diff(&repo.path, None).map(|files| crate::git::diff::render_diff_for_prompt(&files)).unwrap_or_default();
    crate::ai::diff_mention_note(&format!("Cambios sin commit del repositorio {} ({said})", repo.name), &diff)
}

fn branch_note(repo: &RepoLine, said: &str) -> String {
    let base = crate::git::diff::default_base_branch(&repo.path).filter(|base| !repo.branch.is_empty() && base != &repo.branch);
    match base {
        Some(base) => {
            // The local branch by its full ref: by its bare name the remote-tracking copy wins, and
            // that is the branch as last pushed, not as it is here.
            let diff = crate::git::diff::get_branch_diff(&repo.path, &base, &format!("refs/heads/{}", repo.branch))
                .map(|files| crate::git::diff::render_diff_for_prompt(&files))
                .unwrap_or_default();
            crate::ai::diff_mention_note(&format!("Lo que la rama {} de {} añade sobre {base} ({said})", repo.branch, repo.name), &diff)
        }
        None => format!("\n\n---\n{said}: la rama actual de {} es su base (o no se pudo leer), así que no hay diff de rama.", repo.name),
    }
}

/// The commit `sha` names in the first of `repos` that has it: `(repository, full id, message, author)`.
fn find_commit<'r>(repos: &[&'r RepoLine], sha: &str) -> Option<(&'r RepoLine, String, String, String)> {
    repos.iter().find_map(|repo| {
        let opened = git2::Repository::open(&repo.path).ok()?;
        let commit = opened.revparse_single(sha).ok()?.peel_to_commit().ok()?;
        let author = commit.author().name().unwrap_or("").to_string();
        Some((*repo, commit.id().to_string(), commit.message().unwrap_or("").trim().to_string(), author))
    })
}

/// The notes for the diffs a workspace chat's question names, or empty when it names none. Read
/// now, from the repositories this turn may reach (`repos`), and appended for the engine — never
/// stored as the question.
pub fn diff_notes(asked: &str, repos: &[RepoLine]) -> String {
    let reachable: Vec<&RepoLine> = repos.iter().filter(|repo| repo.on_disk && repo.is_git).collect();
    let names: Vec<String> = reachable.iter().map(|repo| crate::ai::mention_name(&repo.name)).collect();
    let mut out = String::new();
    let mut left = MAX_DIFFS;
    for (index, which) in diff_mentions(asked, &names) {
        if left == 0 {
            break;
        }
        left -= 1;
        let repo = reachable[index];
        match which {
            Diff::Changes => out.push_str(&changes_note(repo, &format!("@{}:cambios", names[index]))),
            Diff::Branch => out.push_str(&branch_note(repo, &format!("@{}:rama", names[index]))),
        }
    }
    for sha in crate::ai::commit_mentions(asked).into_iter().take(left) {
        match find_commit(&reachable, &sha) {
            Some((repo, id, message, author)) => {
                let diff = crate::git::diff::get_commit_diff(&repo.path, &id).map(|files| crate::git::diff::render_diff_for_prompt(&files)).unwrap_or_default();
                let title = format!("El commit {} de {author} en el repositorio {} (@commit), con el mensaje:\n{message}\n\nSu diff contra el primer padre", &id[..7], repo.name);
                out.push_str(&crate::ai::diff_mention_note(&title, &diff));
            }
            None => out.push_str(&format!("\n\n---\n@commit:{sha}: no existe en ninguno de los repositorios de este turno.")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::context::Selection;

    fn repo(id: &str, name: &str, path: &str, on_disk: bool) -> RepoLine {
        RepoLine { id: id.into(), name: name.into(), path: path.into(), branch: "main".into(), on_disk, is_git: true, spec_dirs: Vec::new(), git_state: String::new() }
    }

    #[test]
    fn a_question_names_a_repositorys_diff_by_its_mention_name() {
        let names = vec!["web".to_string(), "mi-api".to_string()];
        assert_eq!(diff_mentions("revisa @web:cambios y @mi-api:rama, y @WEB:changes.", &names), vec![(0, Diff::Changes), (1, Diff::Branch)]);
        // Another word after the colon, a repository that is not one of these, an email: none.
        assert!(diff_mentions("@web:otra @otro:cambios ana@web:cambios @web/src/app.ts", &names).is_empty());
        assert_eq!(diff_mentions("@web:branch?", &names), vec![(0, Diff::Branch)]);
    }

    #[test]
    fn the_editors_note_names_its_repository_and_is_only_for_one_the_turn_reaches() {
        let dir = std::env::temp_dir().join(format!("cf-ws-code-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::write(dir.join("src/app.ts"), "export const total = 1;\n").unwrap();
        let root = dir.to_string_lossy().to_string();
        let editor = EditorAt {
            project_id: "p1".into(),
            context: EditorContext {
                active_path: Some("src/app.ts".into()),
                cursor_line: Some(1),
                selection: Some(Selection { path: "src/app.ts".into(), start_line: 1, end_line: 1, text: "export const total = 1;".into() }),
                ..EditorContext::default()
            },
        };
        let (parts, sources) = editor_parts(&editor, &[repo("p1", "web", &root, true)]);
        let kinds: Vec<&str> = parts.iter().map(|(kind, _)| *kind).collect();
        assert_eq!(kinds, vec!["editor_repo", "editor_file", "editor_selection"]);
        assert!(parts[0].1.contains("repositorio web") && parts[0].1.contains(&root), "{}", parts[0].1);
        assert!(parts[1].1.contains("src/app.ts"));
        // A chip opens by an absolute path: this chat has no repository of its own.
        assert!(sources.iter().all(|source| source.path.as_deref().is_some_and(|path| path.starts_with(&root))), "{sources:?}");

        // Left out of the turn's scope, or not on disk: nothing is said.
        assert!(editor_parts(&editor, &[repo("p2", "api", &root, true)]).0.is_empty());
        assert!(editor_parts(&editor, &[repo("p1", "web", &root, false)]).0.is_empty());
        // An Editor with nothing open has nothing to say, not a lone line naming the repository.
        let idle = EditorAt { project_id: "p1".into(), context: EditorContext::default() };
        assert!(editor_parts(&idle, &[repo("p1", "web", &root, true)]).0.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_diff_is_read_only_from_a_repository_the_turn_reaches() {
        let dir = std::env::temp_dir().join(format!("cf-ws-diff-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let opened = git2::Repository::init(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "uno\n").unwrap();
        let mut index = opened.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree = opened.find_tree(index.write_tree().unwrap()).unwrap();
        let who = git2::Signature::now("Ana", "ana@example.com").unwrap();
        let commit = opened.commit(Some("HEAD"), &who, &who, "Primer commit", &tree, &[]).unwrap().to_string();
        std::fs::write(dir.join("a.txt"), "uno\ndos\n").unwrap();
        let root = dir.to_string_lossy().to_string();

        let reach = [repo("p1", "web", &root, true)];
        let changes = diff_notes("mira @web:cambios", &reach);
        assert!(changes.contains("Cambios sin commit del repositorio web (@web:cambios)") && changes.contains("+dos"), "{changes}");
        let cited = diff_notes(&format!("explica @commit:{}", &commit[..10]), &reach);
        assert!(cited.contains("de Ana en el repositorio web") && cited.contains("Primer commit"), "{cited}");
        assert!(diff_notes("@commit:0123456789abcdef", &reach).contains("no existe en ninguno"));
        // Not on disk, or not this turn's: the mention names nothing, so nothing is read.
        assert!(diff_notes("mira @web:cambios", &[repo("p1", "web", &root, false)]).is_empty());
        assert!(diff_notes("mira @web:cambios", &[]).is_empty());
        assert!(diff_notes("nada que citar", &reach).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
