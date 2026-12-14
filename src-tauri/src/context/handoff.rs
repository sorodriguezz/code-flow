//! The work state a session that did not live the conversation is handed (a change of account,
//! model or provider, a branch, a session the CLI lost).
//!
//! The replay (`claude_cmd::panel_replay`) tells the new session what was said. This tells it what
//! is *true* of the repository right now, read by CodeFlow with git and its own checks — nothing a
//! model claimed. The two are kept apart on purpose: an answer that says "done, tests pass" is a
//! claim in the conversation, and the note says so rather than promoting it to a fact.
//!
//! What it carries, all observed here and now:
//! - the branch (or the detached commit) and whether the folder is a linked worktree;
//! - the files that differ from HEAD, by path only — never their content;
//! - the last check CodeFlow ran on this conversation's change, and whether the files are still the
//!   ones it judged (an edit since makes it stale, and it says so).
//!
//! What it does not carry, and why: the user's instructions (the replay holds them, in order, with
//! the ones added mid-turn — `crate::steer`), pending queue messages (they are the next turns, not
//! history), interrupted sub-agents (the pause note names them), and anything a model reasoned.
//! Nothing is read from outside the repository the conversation is about.

use std::path::Path;

use crate::harness::candidate;

/// Changed files listed before the rest are counted.
const FILES_SHOWN: usize = 30;
/// Characters of a failed check's findings.
const FAILURES_SHOWN: usize = 800;

/// What git says of `root`, or `None` when it is not a repository.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct RepoFacts {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub linked_worktree: bool,
    pub changed: Vec<String>,
    /// The content digest of the files as they are ([`candidate::digest`]).
    pub digest: Option<String>,
}

pub fn repo_facts(root: &Path) -> Option<RepoFacts> {
    let inside = candidate::git(root, &["rev-parse", "--is-inside-work-tree"], &[]).ok()?;
    if inside.trim() != "true" {
        return None;
    }
    let head = candidate::head(root);
    let branch = candidate::git(root, &["symbolic-ref", "--short", "-q", "HEAD"], &[]).ok().map(|b| b.trim().to_string()).filter(|b| !b.is_empty());
    let dir = candidate::git(root, &["rev-parse", "--git-dir"], &[]).ok().map(|d| d.trim().to_string());
    let common = candidate::git(root, &["rev-parse", "--git-common-dir"], &[]).ok().map(|d| d.trim().to_string());
    let canon = |p: &str| root.join(p).canonicalize().ok();
    let linked_worktree = match (dir.as_deref().and_then(canon), common.as_deref().and_then(canon)) {
        (Some(dir), Some(common)) => dir != common,
        _ => false,
    };
    let changed = match head.as_deref() {
        Some(base) => candidate::changed_files(root, base).unwrap_or_default(),
        None => candidate::list_files(root).unwrap_or_default(),
    };
    Some(RepoFacts { branch, head, linked_worktree, changed, digest: candidate::digest(root).ok() })
}

/// The note for a session taking over `conversation`'s work in `root`; `None` when `root` is not a
/// repository. `check` is the last check CodeFlow ran on the conversation's change.
pub fn note(repository: &str, facts: &RepoFacts, check: Option<&crate::harness::evidence::TurnCheck>) -> String {
    let mut lines = vec![format!(
        "[Estado del trabajo — leído por CodeFlow del repositorio «{repository}» ahora mismo: son hechos observados, no lo que algún modelo dijo haber hecho]"
    )];
    let short = |oid: &str| oid.chars().take(8).collect::<String>();
    lines.push(match (&facts.branch, &facts.head) {
        (Some(branch), Some(head)) => format!("Rama: {branch} @ {}{}", short(head), if facts.linked_worktree { " (worktree enlazado)" } else { "" }),
        (None, Some(head)) => format!("HEAD separado en {}{}", short(head), if facts.linked_worktree { " (worktree enlazado)" } else { "" }),
        (Some(branch), None) => format!("Rama: {branch} (sin commits todavía)"),
        (None, None) => "Sin commits todavía".to_string(),
    });
    if facts.changed.is_empty() {
        lines.push("Archivos distintos de HEAD: ninguno.".to_string());
    } else {
        let shown: Vec<&str> = facts.changed.iter().take(FILES_SHOWN).map(String::as_str).collect();
        let more = facts.changed.len().saturating_sub(FILES_SHOWN);
        lines.push(format!(
            "Archivos distintos de HEAD ({}): {}{}",
            facts.changed.len(),
            shown.join(", "),
            if more > 0 { format!(" (y {more} más)") } else { String::new() }
        ));
    }
    lines.push(match check {
        None => "Última verificación de CodeFlow: no hay ninguna registrada en esta sesión de la app — nada está verificado.".to_string(),
        Some(check) => {
            let stands = !check.digest.is_empty() && facts.digest.as_deref() == Some(check.digest.as_str());
            let verdict = match check.checks.as_str() {
                "passed" => "pasaron",
                "failed" => "fallaron",
                "error" => "no pudieron correr",
                _ => "no había comprobaciones aprobadas para correr",
            };
            let mut line = format!("Última verificación de CodeFlow ({}): las comprobaciones {verdict}", check.at);
            line.push_str(if stands {
                ", sobre exactamente los archivos que hay ahora."
            } else {
                ", pero los archivos cambiaron después: ya NO vale como evidencia; vuelve a correr verify_changes."
            });
            if matches!(check.checks.as_str(), "failed" | "error") && !check.failures.trim().is_empty() {
                let cut: String = check.failures.trim().chars().take(FAILURES_SHOWN).collect();
                line.push_str(&format!("\nHallazgos pendientes:\n{cut}"));
            }
            let rules = check.rules.as_ref().map(crate::standards::verifiers::summary).unwrap_or_default();
            if !rules.is_empty() {
                let cut: String = rules.chars().take(FAILURES_SHOWN).collect();
                let when = if stands { "" } else { " (sobre los archivos de entonces)" };
                line.push_str(&format!("\nReglas HDP que el cambio puede romper{when}:\n{cut}"));
            }
            line
        }
    });
    lines.push(
        "Lo que el modelo anterior dice en la conversación haber terminado es su afirmación, no un hecho: revisa los archivos y git antes de darlo por hecho, y no repitas cambios que ya están en disco.".to_string(),
    );
    lines.join("\n")
}

/// A message the user left in the queue and has not sent yet.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pending {
    pub text: String,
    pub files: Vec<String>,
}

/// Most queued messages told, and the longest of them.
const PENDING_SHOWN: usize = 10;
const PENDING_CHARS: usize = 600;
/// Most files listed.
const FILES_LISTED: usize = 20;

/// The messages waiting in the queues named by `keys` (`chat_queues`, the setting the frontend
/// keeps), oldest first, without commands and without `current` — the one being sent right now,
/// which the blob can still hold for a moment.
pub fn pending_from_queues(blob: &str, keys: &[String], current: &str) -> Vec<Pending> {
    let Ok(serde_json::Value::Object(queues)) = serde_json::from_str::<serde_json::Value>(blob) else { return Vec::new() };
    let current = current.trim();
    keys.iter()
        .filter_map(|key| queues.get(key)?.as_array())
        .flatten()
        .filter(|item| item.get("command").is_none_or(serde_json::Value::is_null))
        .filter_map(|item| {
            let text = item.get("text")?.as_str()?.trim().to_string();
            let files = item
                .get("attachments")
                .and_then(serde_json::Value::as_array)
                .map(|list| list.iter().filter_map(|file| file.get("name")?.as_str().map(str::to_string)).collect())
                .unwrap_or_default();
            (!text.is_empty() && text != current).then_some(Pending { text, files })
        })
        .collect()
}

/// What the session is told of the messages still queued: that they exist and will arrive as the
/// next turns, in this order — so it neither acts on them early nor contradicts them. They are not
/// the user's words *to it* yet, and they are sent as turns of their own, never from here.
pub fn pending_note(pending: &[Pending]) -> Option<String> {
    if pending.is_empty() {
        return None;
    }
    let lines: Vec<String> = pending
        .iter()
        .take(PENDING_SHOWN)
        .enumerate()
        .map(|(n, item)| {
            let cut: String = item.text.chars().take(PENDING_CHARS).collect();
            let ellipsis = if cut.len() < item.text.len() { "…" } else { "" };
            let files = if item.files.is_empty() { String::new() } else { format!(" [con archivos: {}]", item.files.join(", ")) };
            format!("{}. {cut}{ellipsis}{files}", n + 1)
        })
        .collect();
    let more = pending.len().saturating_sub(PENDING_SHOWN);
    Some(format!(
        "[Mensajes que el usuario ya dejó en cola y todavía no te ha enviado. Llegarán como los siguientes turnos, en este orden; no actúes sobre ellos ahora, solo no contradigas lo que piden.{}]\n{}",
        if more > 0 { format!(" Hay {more} más.") } else { String::new() },
        lines.join("\n")
    ))
}

/// What the conversation's own record says of its progress: facts CodeFlow stored as the turns ran
/// (`activity_log`), never what a model wrote about itself.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Progress {
    pub turns: usize,
    /// The last turn failed: the first line of the error the engine gave.
    pub last_error: Option<String>,
    /// The last turn was paused by the user and not continued yet.
    pub paused: bool,
    /// Files the turns changed, as their restore points recorded them, oldest first, once each.
    pub changed_by_turns: Vec<String>,
    /// Messages still waiting in the queue.
    pub queued: usize,
}

/// One stored turn, as much of it as progress reads.
pub struct TurnRecord<'a> {
    pub is_error: bool,
    pub answer: &'a str,
    /// `activity_log.checkpoint`: `{"id", "paths"}`.
    pub checkpoint: Option<&'a str>,
}

impl<'a> From<&'a crate::db::models::ActivityLogEntry> for TurnRecord<'a> {
    fn from(entry: &'a crate::db::models::ActivityLogEntry) -> Self {
        TurnRecord { is_error: entry.is_error, answer: &entry.answer, checkpoint: entry.checkpoint.as_deref() }
    }
}

/// [`Progress`] from a conversation's stored turns (oldest first).
pub fn progress(turns: &[TurnRecord<'_>], paused: bool, queued: usize) -> Progress {
    let mut changed: Vec<String> = Vec::new();
    for turn in turns {
        let record = turn.checkpoint.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok()).unwrap_or_default();
        // The chat's own repository's files as they are; those of a repository the conversation was
        // widened to (`also`), under its name — `api/src/x.ts` is not this repository's `src/x.ts`.
        let own = record.get("paths").and_then(|p| p.as_array()).into_iter().flatten().filter_map(|p| p.as_str()).map(str::to_string);
        let also = record.get("also").and_then(|a| a.as_array()).into_iter().flatten().flat_map(|repo| {
            let name = repo.get("repo").and_then(|n| n.as_str()).unwrap_or_default().to_string();
            repo.get("paths").and_then(|p| p.as_array()).into_iter().flatten().filter_map(|p| p.as_str()).map(move |path| if name.is_empty() { path.to_string() } else { format!("{name}/{path}") }).collect::<Vec<_>>()
        });
        for path in own.chain(also) {
            if !changed.iter().any(|known| *known == path) {
                changed.push(path);
            }
        }
    }
    let last_error = turns.last().filter(|turn| turn.is_error).map(|turn| turn.answer.lines().next().unwrap_or_default().chars().take(200).collect());
    Progress { turns: turns.len(), last_error, paused, changed_by_turns: changed, queued }
}

/// The progress note, and the next action CodeFlow infers from the facts — said as an inference.
/// `check_failed` and `check_stale` come from the work-state facts ([`note`]).
pub fn progress_note(progress: &Progress, check_failed: bool, check_stale: bool) -> Option<String> {
    if progress.turns == 0 {
        return None;
    }
    let mut lines = vec![format!("[Progreso — registrado por CodeFlow mientras corrían los turnos: hechos, no afirmaciones de un modelo]
Turnos de esta conversación: {}.", progress.turns)];
    if progress.paused {
        lines.push("El último turno lo pausó el usuario y no se ha continuado.".to_string());
    } else if let Some(error) = &progress.last_error {
        lines.push(format!("El último turno terminó con error: «{error}». Lo que pedía no está hecho, o no del todo."));
    }
    if !progress.changed_by_turns.is_empty() {
        let shown: Vec<&str> = progress.changed_by_turns.iter().take(FILES_SHOWN).map(String::as_str).collect();
        let more = progress.changed_by_turns.len().saturating_sub(FILES_SHOWN);
        lines.push(format!(
            "Archivos que cambiaron los turnos (según sus puntos de restauración): {}{}",
            shown.join(", "),
            if more > 0 { format!(" (y {more} más)") } else { String::new() }
        ));
    }
    let next = if progress.paused || progress.last_error.is_some() {
        "retomar la última petición del usuario desde lo que ya está en disco"
    } else if check_failed {
        "resolver los hallazgos pendientes de la última verificación"
    } else if check_stale {
        "volver a verificar el cambio (verify_changes) antes de darlo por bueno"
    } else if progress.queued > 0 {
        "responder la petición actual; los mensajes en cola llegarán después"
    } else {
        "responder la petición actual"
    };
    lines.push(format!("Próxima acción (inferencia de CodeFlow a partir de estos hechos, no una instrucción del usuario): {next}."));
    Some(lines.join("\n"))
}

/// Whether the last check failed, and whether it no longer judges the files as they are.
pub fn check_state(facts: &RepoFacts, check: Option<&crate::harness::evidence::TurnCheck>) -> (bool, bool) {
    match check {
        None => (false, false),
        Some(check) => {
            let stands = !check.digest.is_empty() && facts.digest.as_deref() == Some(check.digest.as_str());
            (matches!(check.checks.as_str(), "failed" | "error"), !stands)
        }
    }
}

/// A file the conversation carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Carried {
    pub name: String,
    pub path: String,
    pub image: bool,
}

/// The files and images the conversation has, by name and place — never their content: the new
/// session opens one with its own tool only if the work needs it. `None` when there are none.
pub fn files_note(files: &[Carried]) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let lines: Vec<String> = files
        .iter()
        .take(FILES_LISTED)
        .map(|file| format!("- {}{}: {}", file.name, if file.image { " (imagen)" } else { "" }, file.path))
        .collect();
    let more = files.len().saturating_sub(FILES_LISTED);
    Some(format!(
        "[Archivos que el usuario adjuntó en esta conversación. No se te enviaron: ábrelos con tu herramienta solo si el trabajo lo pide.{}]\n{}",
        if more > 0 { format!(" Hay {more} más.") } else { String::new() },
        lines.join("\n")
    ))
}

/// Whether the files may be named to the engine that takes over. They were attached to a model the
/// user chose then; naming them to a cloud provider after the conversation ran on the local agent
/// would carry something the user kept on the machine to somewhere it never went. When that cannot
/// be ruled out, they are left out and the note says so.
pub fn files_may_travel(to_cloud: bool, ran_on_local_agent: bool) -> bool {
    !(to_cloud && ran_on_local_agent)
}

pub const FILES_WITHHELD: &str =
    "[Esta conversación tiene archivos adjuntos que no se te nombran: se trabajó con ellos en el agente local y este proveedor es externo. Si los necesitas, pídele al usuario que los adjunte de nuevo.]";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::candidate::tests::{commit_all, repo};
    use crate::harness::evidence::TurnCheck;

    fn check(status: &str, digest: Option<String>) -> TurnCheck {
        TurnCheck { repository: "r".into(), checks: status.into(), failures: "tests: 1 failed".into(), layout: vec![], rules: None, at: "t0".into(), digest: digest.unwrap_or_default() }
    }

    #[test]
    fn a_folder_that_is_not_a_repository_has_no_facts() {
        let dir = candidate::Scratch::new("handoff-none").unwrap();
        assert!(repo_facts(dir.path()).is_none());
    }

    #[test]
    fn the_branch_and_the_changed_files_are_read_from_git() {
        let dir = repo(&[("a.txt", "1"), ("b.txt", "1")]);
        let root = dir.path();
        std::fs::write(root.join("a.txt"), "2").unwrap();
        std::fs::write(root.join("new.txt"), "n").unwrap();
        let facts = repo_facts(root).unwrap();
        assert_eq!(facts.branch.as_deref(), Some("main"));
        assert!(!facts.linked_worktree);
        assert_eq!(facts.changed, ["a.txt", "new.txt"]);
        let text = note("R", &facts, None);
        assert!(text.contains("Rama: main @") && text.contains("a.txt, new.txt") && text.contains("nada está verificado"), "{text}");
        assert!(text.contains("afirmación, no un hecho"), "{text}");
    }

    #[test]
    fn a_linked_worktree_says_so() {
        let dir = repo(&[("a.txt", "1")]);
        let wt = candidate::tempfile_path("handoff-wt");
        let out = std::process::Command::new("git").current_dir(dir.path()).args(["worktree", "add", "-q", "-b", "feat", wt.to_str().unwrap()]).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        let facts = repo_facts(&wt).unwrap();
        assert_eq!(facts.branch.as_deref(), Some("feat"));
        assert!(facts.linked_worktree);
        let _ = std::fs::remove_dir_all(&wt);
    }

    #[test]
    fn a_check_stands_only_while_the_files_are_the_ones_it_judged() {
        let dir = repo(&[("a.txt", "1")]);
        let root = dir.path();
        std::fs::write(root.join("a.txt"), "2").unwrap();
        let judged = repo_facts(root).unwrap();
        let verdict = check("passed", judged.digest.clone());
        assert!(note("R", &judged, Some(&verdict)).contains("sobre exactamente los archivos que hay ahora"));

        // An edit after the check: the same verdict no longer vouches for the files.
        std::fs::write(root.join("a.txt"), "3").unwrap();
        let later = repo_facts(root).unwrap();
        let text = note("R", &later, Some(&verdict));
        assert!(text.contains("ya NO vale como evidencia") && !text.contains("sobre exactamente"), "{text}");

        // Committing the same content keeps it valid: the digest names content, not commits.
        commit_all(root);
        let committed = repo_facts(root).unwrap();
        let again = check("passed", later.digest.clone());
        assert!(note("R", &committed, Some(&again)).contains("sobre exactamente"));
    }

    #[test]
    fn a_failed_check_carries_what_is_pending_and_a_check_with_no_digest_is_never_current() {
        let dir = repo(&[("a.txt", "1")]);
        let facts = repo_facts(dir.path()).unwrap();
        let text = note("R", &facts, Some(&check("failed", facts.digest.clone())));
        assert!(text.contains("fallaron") && text.contains("tests: 1 failed"), "{text}");
        assert!(note("R", &facts, Some(&check("passed", None))).contains("ya NO vale"), "unknown digest is not evidence");
    }

    #[test]
    fn many_changed_files_are_counted_not_listed() {
        let dir = repo(&[("seed.txt", "1")]);
        for n in 0..(FILES_SHOWN + 5) {
            std::fs::write(dir.path().join(format!("f{n:02}.txt")), "x").unwrap();
        }
        let text = note("R", &repo_facts(dir.path()).unwrap(), None);
        assert!(text.contains("(35)") && text.contains("(y 5 más)") && !text.contains("f34.txt"), "{text}");
    }

    #[test]
    fn queued_messages_are_told_as_coming_not_as_said_and_the_one_being_sent_is_left_out() {
        let blob = r#"{"panel:c1":[
            {"id":"a","text":"agrega pruebas","queuedAt":1,"attachments":[{"id":"f1","name":"error.png"}]},
            {"id":"b","text":"/compact","queuedAt":2,"command":{"id":"compact","args":""}},
            {"id":"c","text":"  sigue con logout ","queuedAt":3}],
            "chat:c1":[{"id":"d","text":"otro","queuedAt":4}],
            "panel:other":[{"id":"x","text":"ajeno","queuedAt":5}]}"#;
        let keys = ["panel:c1".to_string(), "chat:c1".to_string()];
        let all = pending_from_queues(blob, &keys, "");
        assert_eq!(all.iter().map(|p| p.text.as_str()).collect::<Vec<_>>(), ["agrega pruebas", "sigue con logout", "otro"]);
        assert_eq!(all[0].files, ["error.png"]);
        let sending = pending_from_queues(blob, &keys, "sigue con logout");
        assert_eq!(sending.len(), 2, "the message being sent is not also announced as waiting");
        let note = pending_note(&all).unwrap();
        assert!(note.contains("1. agrega pruebas [con archivos: error.png]") && note.contains("no actúes sobre ellos ahora"), "{note}");
        assert!(!note.contains("ajeno") && !note.contains("/compact"), "{note}");
        assert!(pending_note(&[]).is_none() && pending_from_queues("{not json", &keys, "").is_empty());
    }

    #[test]
    fn files_are_named_by_place_and_withheld_from_a_cloud_provider_after_the_local_agent() {
        let files = vec![Carried { name: "log.txt".into(), path: "/c/log.txt".into(), image: false }, Carried { name: "ui.png".into(), path: "/c/ui.png".into(), image: true }];
        let note = files_note(&files).unwrap();
        assert!(note.contains("- log.txt: /c/log.txt") && note.contains("- ui.png (imagen): /c/ui.png") && note.contains("No se te enviaron"), "{note}");
        assert!(files_note(&[]).is_none());
        assert!(files_may_travel(true, false) && files_may_travel(false, true) && files_may_travel(false, false));
        assert!(!files_may_travel(true, true));
    }
    fn turn<'a>(error: bool, answer: &'a str, checkpoint: Option<&'a str>) -> TurnRecord<'a> {
        TurnRecord { is_error: error, answer, checkpoint }
    }

    #[test]
    fn progress_is_read_from_the_record_and_the_next_action_is_said_as_an_inference() {
        let turns = vec![
            turn(false, "hecho", Some(r#"{"id":"c1","paths":["src/a.ts","src/b.ts"]}"#)),
            turn(false, "listo", Some(r#"{"id":"c2","paths":["src/b.ts","src/c.ts"]}"#)),
            turn(true, "You've hit your limit\nmore", None),
        ];
        let p = progress(&turns, false, 2);
        assert_eq!(p.changed_by_turns, vec!["src/a.ts", "src/b.ts", "src/c.ts"]);
        assert_eq!(p.last_error.as_deref(), Some("You've hit your limit"));
        let note = progress_note(&p, false, false).unwrap();
        assert!(note.contains("terminó con error: «You've hit your limit»"));
        assert!(note.contains("inferencia de CodeFlow") && note.contains("retomar la última petición"));

        let clean = progress(&turns[..2], false, 0);
        assert!(progress_note(&clean, true, false).unwrap().contains("resolver los hallazgos"));
        assert!(progress_note(&clean, false, true).unwrap().contains("volver a verificar"));
        assert!(progress_note(&progress(&turns[..2], true, 0), false, false).unwrap().contains("lo pausó el usuario"));
        assert!(progress_note(&progress(&[], false, 0), false, false).is_none());
    }

    /// How long the handoff's facts take on a real repository: this one. Ignored — it depends on
    /// the checkout it runs in. `cargo test --lib handoff_cost_on_this_repository -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn handoff_cost_on_this_repository() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        let started = std::time::Instant::now();
        let facts = repo_facts(&root).expect("a repository");
        let read = started.elapsed();
        let note = note("code-flow", &facts, None);
        eprintln!("handoff facts: {read:?}, {} changed files, note {} chars", facts.changed.len(), note.chars().count());
    }

}
