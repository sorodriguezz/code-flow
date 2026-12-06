//! «Estado del commit»: what was checked, when, on which commit, and what it found — whichever part of the
//! app did the checking.
//!
//! The app verifies in many places (HDP, the Revisor, dependency alerts, secrets, image scans, pull
//! request reviews, a design's review, a team's definition of done), and each kept its result its
//! own way: its own shape, its own scale of severity, and often nowhere at all once the screen was
//! closed. This is the layer over them:
//!
//! * [`model`] — one [`model::Finding`] and one [`model::Run`], with one scale of severity;
//! * [`store`] — the runs kept, with their findings, and how many of each are kept;
//! * [`adapt`] — each existing result read into that shape, where the result is made. The sources
//!   are not rewritten: they keep producing what they produce.
//!
//! A run is tied to what it was about (`subject`, a `links::EntityRef`), which is how a check shows
//! under «Verificación» in a thread.

pub mod adapt;
pub mod model;
pub mod store;
pub mod view;

pub use model::{NewRun, Run};

/// Told to the windows when a run is kept: `{ projectId, source, subject }`.
pub const CHANGED_EVENT: &str = "quality:changed";

pub fn migrate(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    store::migrate(conn)
}

/// The branch checked out in `root` and the commit it is on, for a run that was made there. Both
/// empty outside a repository; the branch empty on a detached head.
pub fn place(root: &str) -> (String, String) {
    (crate::team::gitops::current_branch(root).unwrap_or_default(), crate::team::gitops::head_sha(root).unwrap_or_default())
}

/// A source's verdict as a run of `project`, made in `root` (its folder, or a worktree of it):
/// tied to the branch and the commit that are checked out there, and — unless the caller says what
/// it was about — to that branch, so it shows under the branch's «Verificación».
pub fn run_in(source: &'static str, project: &crate::db::models::Project, root: &str, verdict: adapt::Verdict) -> NewRun {
    let (branch, sha) = place(root);
    let subject = if branch.is_empty() { String::new() } else { crate::links::EntityRef::branch(&project.id, &branch).to_string() };
    let mut run = NewRun::new(source, project.workspace_id.clone(), project.id.clone()).about(subject).on(branch, sha).summary(verdict.summary).findings(verdict.findings);
    run.status = verdict.status;
    run
}

/// Keeps `run` on the connection in hand and tells the windows. Never fails its caller: a check's
/// result is the caller's to return whether or not its copy here could be written.
pub fn keep_on(conn: &rusqlite::Connection, run: NewRun) -> Option<Run> {
    let kept = match store::record_once(conn, run) {
        Ok((kept, _)) => kept,
        Err(error) => {
            eprintln!("quality: could not keep a run: {error}");
            return None;
        }
    };
    announce(&kept);
    Some(kept)
}

/// [`keep_on`] from where there is no connection in hand: a background task, a tool.
pub fn keep(run: NewRun) -> Option<Run> {
    crate::ai_usage::with_conn(|conn| keep_on(conn, run)).flatten()
}

/// Keeps a verdict about a repository as it stands now — its folder's branch and commit — without
/// holding its caller: the project is looked up and git is asked on a thread of its own.
/// `subject` says what it was about when that is not the branch.
pub fn keep_for_project(source: &'static str, project_id: &str, subject: Option<String>, verdict: adapt::Verdict) {
    let project_id = project_id.to_string();
    std::thread::spawn(move || {
        let Some(project) = crate::ai_usage::with_conn(|conn| crate::db::queries::get_project(conn, &project_id).ok().flatten()).flatten() else { return };
        let mut run = run_in(source, &project, &project.local_path, verdict);
        if let Some(subject) = subject {
            run.subject = subject;
        }
        keep(run);
    });
}

/// [`keep_for_project`] for a source that noted the branch and commit itself when it ran — they
/// may have moved since. A short hash is completed when the folder is still on that commit.
pub fn keep_for_commit(source: &'static str, project_id: &str, branch: &str, sha: &str, verdict: adapt::Verdict) {
    let (project_id, branch, sha) = (project_id.to_string(), branch.to_string(), sha.to_string());
    std::thread::spawn(move || {
        let Some(project) = crate::ai_usage::with_conn(|conn| crate::db::queries::get_project(conn, &project_id).ok().flatten()).flatten() else { return };
        let (here, head) = place(&project.local_path);
        let branch = if branch.is_empty() { here } else { branch };
        let sha = if sha.is_empty() || (sha.len() < head.len() && head.starts_with(&sha)) { head } else { sha };
        let subject = if branch.is_empty() { String::new() } else { crate::links::EntityRef::branch(&project.id, &branch).to_string() };
        let mut run = NewRun::new(source, project.workspace_id.clone(), project.id.clone()).about(subject).on(branch, sha).summary(verdict.summary).findings(verdict.findings);
        run.status = verdict.status;
        keep(run);
    });
}

fn announce(run: &Run) {
    use tauri::Emitter;
    if let Some(app) = crate::ai_usage::app() {
        let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "projectId": run.project_id, "source": run.source, "subject": run.subject }));
    }
}

/// The repository whose folder is `root`, or holds it.
pub fn project_at(conn: &rusqlite::Connection, root: &str) -> Option<crate::db::models::Project> {
    let root = root.trim_end_matches(['/', '\\']);
    let projects = crate::db::queries::list_all_projects(conn).ok()?;
    projects
        .into_iter()
        .filter(|p| {
            let own = p.local_path.trim_end_matches(['/', '\\']);
            !own.is_empty() && (root == own || root.strip_prefix(own).is_some_and(|rest| rest.starts_with(['/', '\\'])))
        })
        .max_by_key(|p| p.local_path.len())
}

#[cfg(test)]
mod tests {
    use super::model::{source, Finding, Severity};
    use super::*;
    use crate::links::resolve::Viewer;
    use crate::links::thread::{neighbors, thread};
    use crate::links::{EntityRef, Kind};

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    #[test]
    fn a_run_shows_under_what_it_was_about() {
        let conn = crate::links::testing::seeded();
        let branch = "branch:p1:feature/ABC-5-citas";
        let about = |source: &'static str, sha: &str| NewRun::new(source, "w1", "p1").about(branch).on("feature/ABC-5-citas", sha);
        store::record(&conn, about(source::TESTS, "a1").findings(vec![Finding::new(Severity::High, "falla")])).unwrap();
        let last = store::record(&conn, about(source::TESTS, "a2").summary("npx vitest run · 1.2s")).unwrap();
        let scan = store::record(&conn, about(source::DEPS, "a2")).unwrap();

        // The branch shows the last run of each source — not every run there ever was.
        let checks: Vec<_> = neighbors(&conn, &r(branch), Viewer::person(Some("w1"))).into_iter().filter(|n| n.card.kind == Kind::Check).collect();
        let mut ids: Vec<String> = checks.iter().map(|n| n.card.r.id.clone()).collect();
        ids.sort();
        let mut expected = vec![last.id.clone(), scan.id.clone()];
        expected.sort();
        assert_eq!(ids, expected);
        let card = &checks.iter().find(|n| n.card.r.id == last.id).unwrap().card;
        assert_eq!((card.stage, card.state.as_str(), card.title.as_str()), (crate::links::refs::Stage::Verification, "passed", "tests · npx vitest run · 1.2s"));
        assert_eq!(card.nav["source"], "tests");

        // From the run, back to the branch.
        let back = neighbors(&conn, &EntityRef::new(Kind::Check, last.id.clone()), Viewer::person(Some("w1")));
        assert_eq!(back.iter().map(|n| n.card.r.to_string()).collect::<Vec<_>>(), [branch]);

        // The story's thread reaches it through its ticket and branch: requirement → code → verification.
        let walk = thread(&conn, &r("story:s1"), Viewer::person(Some("w1"))).unwrap();
        assert!(walk.nodes.iter().any(|n| n.card.r.id == last.id), "{:?}", walk.nodes.iter().map(|n| n.card.r.to_string()).collect::<Vec<_>>());

        // Another workspace's person sees none of it; nor is the run there for them.
        let theirs = neighbors(&conn, &r(branch), Viewer::person(Some("w2")));
        assert!(theirs.is_empty(), "{:?}", theirs.iter().map(|n| n.card.r.to_string()).collect::<Vec<_>>());
        assert!(crate::links::resolve::describe(&conn, &EntityRef::new(Kind::Check, last.id), Viewer::person(Some("w2"))).is_none());
    }

    #[test]
    fn a_repository_is_found_by_its_folder_or_one_inside_it() {
        let conn = crate::links::testing::db();
        conn.execute("INSERT INTO projects (id, workspace_id, name, local_path, created_at) VALUES ('p3', 'w1', 'web-admin', '/tmp/links-web-admin', 'x')", []).unwrap();
        assert_eq!(project_at(&conn, "/tmp/links-web").map(|p| p.id).as_deref(), Some("p1"));
        assert_eq!(project_at(&conn, "/tmp/links-web/").map(|p| p.id).as_deref(), Some("p1"));
        assert_eq!(project_at(&conn, "/tmp/links-web/packages/ui").map(|p| p.id).as_deref(), Some("p1"));
        // A folder that only starts with the same letters is another repository's.
        assert_eq!(project_at(&conn, "/tmp/links-web-admin/src").map(|p| p.id).as_deref(), Some("p3"));
        assert!(project_at(&conn, "/tmp/elsewhere").is_none());
    }
}
