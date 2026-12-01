//! Azure DevOps for a chat's model — the `azure_devops` and `azure_devops_write` tools of the map
//! server (`codemap::mcp`).
//!
//! **With the user's own connection**: the PAT saved in CodeFlow for the organization, used here
//! and never shown. Defaults come from the repository the chat runs in (its organization, project
//! and repository), so "the open PRs" or "work item 1234" need nothing else; any other repository
//! or project of an organization the user connected can be named.
//!
//! [`read`] only reads: every call is a GET except WIQL, which is a POST that can only read
//! (`SELECT`). [`write`] is what changes something — a work item, a wiki page, a pull request — and
//! is never reached by a read-only turn; on a turn that acts the map server asks the user first
//! ([`describe`] is what they are shown) unless the turn is «Completo».

use serde_json::{json, Value};

use crate::ado::{client, describe_failure, encode_segment, get_json, normalize_org, API_VERSION};
use crate::db::models::Project;

/// The most of anything one answer lists.
const MAX_LIST: u64 = 100;
/// The most of a file one answer carries.
const MAX_FILE: usize = 200_000;

/// `connected`: the organizations the user connected in Settings. One of them is the default where
/// no repository here is on Azure DevOps — a workspace of GitHub repositories still asks about the
/// company's boards, wikis and other repositories.
pub async fn read(linked: Option<&Project>, connected: &[String], args: &Value) -> Result<String, String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(20).clamp(1, MAX_LIST);
    if text("action") == "orgs" {
        return Ok(if connected.is_empty() { "No Azure DevOps organization is connected in CodeFlow (Settings › Integrations).".to_string() } else { connected.join("\n") });
    }
    let org = default_org(&text("org"), linked.and_then(|p| p.ado_org.as_deref()), connected)?;
    let pat = crate::commands::ado_cmd::pat_for_org(&org)?;
    let project = Some(text("project")).filter(|p| !p.is_empty()).or_else(|| linked.and_then(|p| p.ado_project.clone()));
    let own_repo = linked.and_then(|p| p.ado_repo_id.clone().or_else(|| Some(p.name.clone())));
    let repo = Some(text("repo")).filter(|r| !r.is_empty()).or(own_repo);
    let action = text("action");
    let need_project = || project.clone().filter(|p| !p.is_empty()).ok_or_else(|| "name the project".to_string());
    let need_repo = || repo.clone().filter(|r| !r.is_empty()).ok_or_else(|| "name the repository in repo".to_string());
    let o = encode_segment(&org);
    let base = |project: &str| format!("https://dev.azure.com/{o}/{}/_apis", encode_segment(project));
    let branch = text("branch");
    let version = |branch: &str| {
        if branch.is_empty() { String::new() } else { format!("&versionDescriptor.versionType=branch&versionDescriptor.version={}", encode_segment(branch)) }
    };

    let out = match action.as_str() {
        "projects" => {
            let found = crate::ado::list_projects(&org, &pat).await?;
            found.iter().map(|p| p.name.clone()).collect::<Vec<_>>().join("\n")
        }
        "repos" => {
            let project = need_project()?;
            let url = format!("{}/git/repositories?api-version={API_VERSION}", base(&project));
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |r| {
                format!(
                    "{} — default {} · {}",
                    s(r, "/name"),
                    s(r, "/defaultBranch").trim_start_matches("refs/heads/"),
                    s(r, "/remoteUrl")
                )
            })
        }
        "branches" => {
            let (project, repo) = (need_project()?, need_repo()?);
            let url = format!("{}/git/repositories/{}/refs?filter=heads/&$top={limit}&api-version={API_VERSION}", base(&project), encode_segment(&repo));
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |r| format!("{} {}", s(r, "/name").trim_start_matches("refs/heads/"), &s(r, "/objectId").chars().take(8).collect::<String>()))
        }
        "tree" => {
            let (project, repo) = (need_project()?, need_repo()?);
            let path = Some(text("path")).filter(|p| !p.is_empty()).unwrap_or_else(|| "/".into());
            let url = format!(
                "{}/git/repositories/{}/items?scopePath={}&recursionLevel=OneLevel{}&api-version={API_VERSION}",
                base(&project),
                encode_segment(&repo),
                encode_segment(&path),
                version(&branch)
            );
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |item| format!("{}{}", s(item, "/path"), if item.get("isFolder").and_then(Value::as_bool).unwrap_or(false) { "/" } else { "" }))
        }
        "file" => {
            let (project, repo) = (need_project()?, need_repo()?);
            let path = text("path");
            if path.is_empty() {
                return Err("path is required".into());
            }
            let url = format!(
                "{}/git/repositories/{}/items?path={}&includeContent=true&$format=json{}&api-version={API_VERSION}",
                base(&project),
                encode_segment(&repo),
                encode_segment(&path),
                version(&branch)
            );
            let found: Value = get_json(&url, &pat).await?;
            let mut content = s(&found, "/content");
            if content.len() > MAX_FILE {
                let mut cut = MAX_FILE;
                while !content.is_char_boundary(cut) {
                    cut -= 1;
                }
                content.truncate(cut);
                content.push_str("\n[… cut]");
            }
            format!("{repo}:{path}\n\n{content}")
        }
        "commits" => {
            let (project, repo) = (need_project()?, need_repo()?);
            let mut url = format!("{}/git/repositories/{}/commits?$top={limit}&api-version={API_VERSION}", base(&project), encode_segment(&repo));
            if !branch.is_empty() {
                url.push_str(&format!("&searchCriteria.itemVersion.version={}", encode_segment(&branch)));
            }
            if !text("path").is_empty() {
                url.push_str(&format!("&searchCriteria.itemPath={}", encode_segment(&text("path"))));
            }
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |c| {
                format!(
                    "{} {} — {} · {}",
                    &s(c, "/commitId").chars().take(8).collect::<String>(),
                    s(c, "/comment").lines().next().unwrap_or_default(),
                    s(c, "/author/name"),
                    s(c, "/author/date")
                )
            })
        }
        "prs" => {
            let project = need_project()?;
            let status = Some(text("status")).filter(|st| !st.is_empty()).unwrap_or_else(|| "active".into());
            let scope = match text("repo").as_str() {
                "" => format!("{}/git/pullrequests", base(&project)),
                named => format!("{}/git/repositories/{}/pullrequests", base(&project), encode_segment(named)),
            };
            let url = format!("{scope}?searchCriteria.status={}&$top={limit}&api-version={API_VERSION}", encode_segment(&status));
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |pr| {
                format!(
                    "!{} [{}{}] {} — {} → {} · {} · {}",
                    pr.get("pullRequestId").and_then(Value::as_i64).unwrap_or_default(),
                    s(pr, "/status"),
                    if pr.get("isDraft").and_then(Value::as_bool).unwrap_or(false) { ", draft" } else { "" },
                    s(pr, "/title"),
                    s(pr, "/sourceRefName").trim_start_matches("refs/heads/"),
                    s(pr, "/targetRefName").trim_start_matches("refs/heads/"),
                    s(pr, "/repository/name"),
                    s(pr, "/createdBy/displayName")
                )
            })
        }
        "pr" => {
            let project = need_project()?;
            let id = args.get("id").and_then(Value::as_i64).ok_or("id is required")?;
            let url = format!("{}/git/pullrequests/{id}?api-version={API_VERSION}", base(&project));
            let pr: Value = get_json(&url, &pat).await?;
            let reviewers = pr
                .get("reviewers")
                .and_then(Value::as_array)
                .map(|all| all.iter().map(|r| format!("{} ({})", s(r, "/displayName"), vote(r.get("vote").and_then(Value::as_i64).unwrap_or(0)))).collect::<Vec<_>>().join(", "))
                .unwrap_or_default();
            format!(
                "!{id} {}\n{} → {} · {} · {} · merge {}\nReviewers: {reviewers}\n\n{}",
                s(&pr, "/title"),
                s(&pr, "/sourceRefName").trim_start_matches("refs/heads/"),
                s(&pr, "/targetRefName").trim_start_matches("refs/heads/"),
                s(&pr, "/repository/name"),
                s(&pr, "/status"),
                s(&pr, "/mergeStatus"),
                s(&pr, "/description")
            )
        }
        "wikis" => {
            let project = need_project()?;
            let url = format!("{}/wiki/wikis?api-version={API_VERSION}", base(&project));
            let found: Value = get_json(&url, &pat).await?;
            list(&found, |w| format!("{} — {} · id {}", s(w, "/name"), s(w, "/type"), s(w, "/id")))
        }
        "wiki_page" => {
            let project = need_project()?;
            let wiki = match text("wiki") {
                named if !named.is_empty() => named,
                // The project's own wiki, else the first one it has.
                _ => {
                    let url = format!("{}/wiki/wikis?api-version={API_VERSION}", base(&project));
                    let found: Value = get_json(&url, &pat).await?;
                    let all = found.get("value").and_then(Value::as_array).cloned().unwrap_or_default();
                    let pick = all.iter().find(|w| s(w, "/type") == "projectWiki").or_else(|| all.first());
                    pick.map(|w| s(w, "/name")).filter(|name| !name.is_empty()).ok_or_else(|| format!("project {project} has no wiki"))?
                }
            };
            let path = Some(text("path")).filter(|p| !p.is_empty()).unwrap_or_else(|| "/".into());
            let url = format!(
                "{}/wiki/wikis/{}/pages?path={}&recursionLevel=oneLevel&includeContent=true&api-version={API_VERSION}",
                base(&project),
                encode_segment(&wiki),
                encode_segment(&path)
            );
            let page: Value = get_json(&url, &pat).await?;
            wiki_page_text(&wiki, &page)
        }
        "work_items" => {
            let project = need_project()?;
            let found = crate::ado::search_work_items(&org, Some(&project), &text("query"), &pat).await?;
            if found.is_empty() {
                "No work items found.".to_string()
            } else {
                found
                    .iter()
                    .take(limit as usize)
                    .map(|w| format!("#{} [{} · {}] {}{}", w.id, w.work_item_type, w.state, w.title, w.assigned_to.as_deref().map(|a| format!(" — {a}")).unwrap_or_default()))
                    .collect::<Vec<_>>()
                    .join("\n")
            }
        }
        "work_item" => {
            let id = args.get("id").and_then(Value::as_i64).ok_or("id is required")?;
            let url = format!("https://dev.azure.com/{o}/_apis/wit/workitems/{id}?$expand=relations&api-version={API_VERSION}");
            let item: Value = get_json(&url, &pat).await?;
            let mut out = work_item_text(&item);
            if let Some(project) = item.pointer("/fields/System.TeamProject").and_then(Value::as_str) {
                let url = format!("{}/wit/workItems/{id}/comments?$top=30&api-version={API_VERSION}-preview.4", base(project));
                if let Ok(comments) = get_json::<Value>(&url, &pat).await {
                    let lines: Vec<String> = comments
                        .get("comments")
                        .and_then(Value::as_array)
                        .map(|all| all.iter().map(|c| format!("- {} ({}): {}", s(c, "/createdBy/displayName"), s(c, "/createdDate"), plain(&s(c, "/text")))).collect())
                        .unwrap_or_default();
                    if !lines.is_empty() {
                        out.push_str("\n\nComments:\n");
                        out.push_str(&lines.join("\n"));
                    }
                }
            }
            out
        }
        "wiql" => {
            let project = need_project()?;
            let query = text("query");
            if !query.to_ascii_uppercase().trim_start().starts_with("SELECT") {
                return Err("wiql takes a SELECT query".into());
            }
            let url = format!("{}/wit/wiql?$top={limit}&api-version={API_VERSION}", base(&project));
            let res = client()
                .post(&url)
                .header("Authorization", crate::ado::auth_header(&pat))
                .json(&json!({ "query": query }))
                .send()
                .await
                .map_err(|e| format!("couldn't reach Azure DevOps: {e}"))?;
            let status = res.status();
            if !status.is_success() {
                return Err(describe_failure(status, &res.text().await.unwrap_or_default()));
            }
            let found: Value = res.json().await.map_err(|e| format!("unexpected response from Azure DevOps: {e}"))?;
            let ids: Vec<String> = found
                .get("workItems")
                .and_then(Value::as_array)
                .map(|all| all.iter().filter_map(|w| w.get("id").and_then(Value::as_i64)).take(limit as usize).map(|id| id.to_string()).collect())
                .unwrap_or_default();
            if ids.is_empty() {
                return Ok("No work items match.".into());
            }
            let fields = "System.Id,System.Title,System.WorkItemType,System.State,System.AssignedTo,System.IterationPath";
            let url = format!("https://dev.azure.com/{o}/_apis/wit/workitems?ids={}&fields={fields}&errorPolicy=omit&api-version={API_VERSION}", ids.join(","));
            let items: Value = get_json(&url, &pat).await?;
            list(&items, |w| {
                format!(
                    "#{} [{} · {}] {} — {} · {}",
                    w.get("id").and_then(Value::as_i64).unwrap_or_default(),
                    field(w, "System.WorkItemType"),
                    field(w, "System.State"),
                    field(w, "System.Title"),
                    w.pointer("/fields/System.AssignedTo/displayName").and_then(Value::as_str).unwrap_or("unassigned"),
                    field(w, "System.IterationPath")
                )
            })
        }
        "" => return Err("action is required".into()),
        other => return Err(format!("unknown action {other}")),
    };
    let out = if out.trim().is_empty() { "Nothing found.".to_string() } else { out };
    Ok(crate::secret_scan::redact(&out).0)
}

/// The actions [`write`] takes.
pub const WRITE_ACTIONS: &[&str] = &["work_item_create", "work_item_update", "work_item_comment", "wiki_page_write", "pr_create", "pr_comment"];

/// What a write is about to do, in the user's words: what the approval dialog shows, and the name
/// the «always» of that dialog is remembered under — one per kind of change, so allowing comments
/// does not allow creating pull requests. `Err` for a call that cannot run as it is.
pub fn describe(linked: Option<&Project>, connected: &[String], args: &Value) -> Result<(String, String), String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let org = default_org(&text("org"), linked.and_then(|p| p.ado_org.as_deref()), connected)?;
    let project = Some(text("project")).filter(|p| !p.is_empty()).or_else(|| linked.and_then(|p| p.ado_project.clone())).unwrap_or_default();
    let place = if project.is_empty() { org.clone() } else { format!("{org} / {project}") };
    let id = args.get("id").and_then(Value::as_i64).unwrap_or_default();
    let body = |key: &str| {
        let value = text(key);
        let short: String = value.chars().take(600).collect();
        if value.chars().count() > 600 { format!("{short}…") } else { short }
    };
    let (label, detail) = match text("action").as_str() {
        "work_item_create" => (
            "Azure DevOps: crear work item",
            format!("{place}\n{} «{}»{}\n\n{}", Some(text("type")).filter(|t| !t.is_empty()).unwrap_or_else(|| "Task".into()), text("title"), if args.get("parent").and_then(Value::as_i64).is_some() { format!(" — hijo de #{}", args["parent"]) } else { String::new() }, body("description")),
        ),
        "work_item_update" => {
            let changes: Vec<String> = ["title", "state", "assigned_to", "tags", "description"].iter().filter(|key| args.get(**key).is_some_and(|v| !v.is_null())).map(|key| format!("{key}: {}", body(key))).collect();
            ("Azure DevOps: modificar work item", format!("{org}\nWork item #{id}\n{}", changes.join("\n")))
        }
        "work_item_comment" => ("Azure DevOps: comentar work item", format!("{org}\nWork item #{id}\n\n{}", body("text"))),
        "wiki_page_write" => (
            "Azure DevOps: escribir página de wiki",
            format!("{place}\n{}{} — {}\n\n{}", Some(text("wiki")).filter(|w| !w.is_empty()).map(|w| format!("{w}:")).unwrap_or_default(), text("path"), if text("mode") == "overwrite" { "reemplaza la página si existe" } else { "solo si no existe" }, body("content")),
        ),
        "pr_create" => (
            "Azure DevOps: crear pull request",
            format!("{place} · {}\n{} → {}{}\n«{}»\n\n{}", text("repo"), text("source"), text("target"), if args.get("draft").and_then(Value::as_bool).unwrap_or(true) { " (borrador)" } else { "" }, text("title"), body("description")),
        ),
        "pr_comment" => ("Azure DevOps: comentar pull request", format!("{place}\nPull request !{id}\n\n{}", body("text"))),
        "" => return Err(format!("action is required: {}", WRITE_ACTIONS.join(", "))),
        other => return Err(format!("unknown action {other} — one of {}", WRITE_ACTIONS.join(", "))),
    };
    Ok((label.to_string(), detail))
}

/// One change in Azure DevOps, already approved by whoever calls ([`describe`]). Each goes through
/// the function the app's own screens use for it, so a page is never overwritten unasked
/// (`mode: overwrite` is the model saying so, shown to the user) and a work item's prose reaches
/// the board as HTML.
pub async fn write(linked: Option<&Project>, connected: &[String], args: &Value) -> Result<String, String> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let raw = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let need = |key: &str| Some(text(key)).filter(|v| !v.is_empty()).ok_or_else(|| format!("{key} is required"));
    let org = default_org(&text("org"), linked.and_then(|p| p.ado_org.as_deref()), connected)?;
    let pat = crate::commands::ado_cmd::pat_for_org(&org)?;
    let project = Some(text("project")).filter(|p| !p.is_empty()).or_else(|| linked.and_then(|p| p.ado_project.clone()));
    let need_project = || project.clone().filter(|p| !p.is_empty()).ok_or_else(|| "name the project".to_string());
    let o = encode_segment(&org);
    let id = || args.get("id").and_then(Value::as_i64).filter(|id| *id > 0).ok_or_else(|| "id is required".to_string());

    match text("action").as_str() {
        "work_item_create" => {
            let project = need_project()?;
            let kind = Some(text("type")).filter(|t| !t.is_empty()).unwrap_or_else(|| "Task".into());
            let title = need("title")?;
            let criteria: Vec<String> = args.get("criteria").and_then(Value::as_array).map(|all| all.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default();
            let (description, area, iteration, tags) = (raw("description"), text("area"), text("iteration"), text("tags"));
            let item = crate::boards::NewWorkItem {
                title: &title,
                narrative: "",
                description: &description,
                acceptance_criteria: &criteria,
                area_path: &area,
                iteration_path: &iteration,
                tags: &tags,
                priority: args.get("priority").and_then(Value::as_i64).unwrap_or(0),
                story_points: 0.0,
                original_estimate: 0.0,
                remaining_work: 0.0,
            };
            let created = crate::boards::azure::create_work_item(&org, &project, &kind, &item, None, &pat).await?;
            let mut extra = Vec::new();
            if let Some(parent) = args.get("parent").and_then(Value::as_i64).filter(|p| *p > 0) {
                let link = json!([{"op": "add", "path": "/relations/-", "value": {"rel": "System.LinkTypes.Hierarchy-Reverse", "url": format!("https://dev.azure.com/{o}/_apis/wit/workItems/{parent}")}}]);
                match patch_work_item(&o, created.id, &link, &pat).await {
                    Ok(()) => extra.push(format!("child of #{parent}")),
                    Err(error) => extra.push(format!("created, but not linked to #{parent}: {error}")),
                }
            }
            let assigned = text("assigned_to");
            if !assigned.is_empty() {
                let ops = json!([{"op": "add", "path": "/fields/System.AssignedTo", "value": assigned}]);
                match patch_work_item(&o, created.id, &ops, &pat).await {
                    Ok(()) => extra.push(format!("assigned to {assigned}")),
                    Err(error) => extra.push(format!("created, but not assigned: {error}")),
                }
            }
            Ok(format!("Created {kind} #{} «{title}»{} — {}", created.id, if extra.is_empty() { String::new() } else { format!(" ({})", extra.join("; ")) }, created.url))
        }
        "work_item_update" => {
            let id = id()?;
            let ops = work_item_ops(args);
            if ops.is_empty() {
                return Err("nothing to change: give title, description, state, assigned_to or tags".into());
            }
            patch_work_item(&o, id, &Value::Array(ops.clone()), &pat).await?;
            Ok(format!("Work item #{id} updated ({} field{}).", ops.len(), if ops.len() == 1 { "" } else { "s" }))
        }
        "work_item_comment" => {
            let id = id()?;
            let comment = need("text")?;
            // The comments route is the project's: read off the item, as `read` does.
            let item: Value = get_json(&format!("https://dev.azure.com/{o}/_apis/wit/workitems/{id}?fields=System.TeamProject&api-version={API_VERSION}"), &pat).await?;
            let project = item.pointer("/fields/System.TeamProject").and_then(Value::as_str).map(str::to_string).or_else(|| project.clone()).ok_or("name the project")?;
            let url = format!("https://dev.azure.com/{o}/{}/_apis/wit/workItems/{id}/comments?api-version={API_VERSION}-preview.4", encode_segment(&project));
            send(client().post(&url).json(&json!({ "text": crate::boards::text_to_html(&comment) })), &pat).await?;
            Ok(format!("Comment added to work item #{id}."))
        }
        "wiki_page_write" => {
            let project = need_project()?;
            let path = need("path")?;
            let content = raw("content");
            if content.trim().is_empty() {
                return Err("content is required".into());
            }
            let wiki = match text("wiki") {
                named if !named.is_empty() => named,
                _ => {
                    let all = crate::boards::azure::list_wikis(&org, &project, &pat).await?;
                    all.iter().find(|w| w.kind == "projectWiki").or_else(|| all.first()).map(|w| w.name.clone()).ok_or_else(|| format!("project {project} has no wiki"))?
                }
            };
            let mode = if text("mode") == "overwrite" { crate::boards::azure::WikiWrite::Overwrite } else { crate::boards::azure::WikiWrite::CreateOnly };
            let (content, _) = crate::secret_scan::redact(&content);
            let page = crate::boards::azure::put_wiki_page(&org, &project, &wiki, &path, &content, &pat, mode).await.map_err(|error| {
                if mode == crate::boards::azure::WikiWrite::CreateOnly && (error.contains(crate::boards::azure::WIKI_CONFLICT_MARKER) || error.to_lowercase().contains("already exists")) {
                    format!("the page {path} already exists — read it (azure_devops wiki_page) and, if it is to be replaced, write again with mode: overwrite")
                } else {
                    error.replace(crate::boards::azure::WIKI_CONFLICT_MARKER, "")
                }
            })?;
            Ok(format!("Wiki page {} {} — {}", page.path, if page.updated { "updated" } else { "created" }, page.url))
        }
        "pr_create" => {
            let project = need_project()?;
            let repo = Some(text("repo")).filter(|r| !r.is_empty()).or_else(|| linked.and_then(|p| p.ado_repo_id.clone().or_else(|| Some(p.name.clone())))).ok_or("name the repository in repo")?;
            let (source, target, title) = (need("source")?, need("target")?, need("title")?);
            let found: Value = get_json(&format!("https://dev.azure.com/{o}/{}/_apis/git/repositories/{}?api-version={API_VERSION}", encode_segment(&project), encode_segment(&repo)), &pat).await?;
            let repo_id = Some(s(&found, "/id")).filter(|id| !id.is_empty()).ok_or_else(|| format!("repository {repo} not found in {project}"))?;
            let work_items: Vec<i64> = args.get("work_items").and_then(Value::as_array).map(|all| all.iter().filter_map(Value::as_i64).collect()).unwrap_or_default();
            // A draft unless told otherwise: what an agent opens is read before anyone is asked to review it.
            let draft = args.get("draft").and_then(Value::as_bool).unwrap_or(true);
            let pr = crate::ado::create_pull_request(&org, &project, &repo_id, &title, &raw("description"), source.trim_start_matches("refs/heads/"), target.trim_start_matches("refs/heads/"), draft, &work_items, &pat).await?;
            Ok(format!("Pull request !{} «{}» opened{} — {}", pr.id, pr.title, if draft { " as a draft" } else { "" }, pr.url))
        }
        "pr_comment" => {
            let project = need_project()?;
            let id = id()?;
            let comment = need("text")?;
            let pr: Value = get_json(&format!("https://dev.azure.com/{o}/{}/_apis/git/pullrequests/{id}?api-version={API_VERSION}", encode_segment(&project)), &pat).await?;
            let repo_id = Some(s(&pr, "/repository/id")).filter(|id| !id.is_empty()).ok_or_else(|| format!("pull request !{id} not found in {project}"))?;
            let thread = crate::ado::post_pr_comment(&org, &project, &repo_id, id, &comment, &pat).await?;
            Ok(format!("Comment posted on pull request !{id} (thread {thread})."))
        }
        "" => Err(format!("action is required: {}", WRITE_ACTIONS.join(", "))),
        other => Err(format!("unknown action {other} — one of {}", WRITE_ACTIONS.join(", "))),
    }
}

/// The JSON-Patch of a `work_item_update`: `add` throughout, which Azure reads as «set» and which
/// works on a field never filled in (`replace` does not).
fn work_item_ops(args: &Value) -> Vec<Value> {
    let set = |field: &str, value: Value| json!({"op": "add", "path": format!("/fields/{field}"), "value": value});
    let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::trim).map(str::to_string);
    let mut ops = Vec::new();
    if let Some(title) = text("title").filter(|t| !t.is_empty()) {
        ops.push(set("System.Title", json!(title)));
    }
    if let Some(description) = args.get("description").and_then(Value::as_str).filter(|d| !d.trim().is_empty()) {
        ops.push(set("System.Description", json!(crate::boards::text_to_html(description))));
    }
    if let Some(state) = text("state").filter(|s| !s.is_empty()) {
        ops.push(set("System.State", json!(state)));
    }
    // Empty is «unassign», which is a thing people ask for.
    if let Some(assigned) = text("assigned_to") {
        ops.push(set("System.AssignedTo", json!(assigned)));
    }
    if let Some(tags) = text("tags") {
        ops.push(set("System.Tags", json!(tags)));
    }
    ops
}

async fn patch_work_item(org_enc: &str, id: i64, ops: &Value, pat: &str) -> Result<(), String> {
    let url = format!("https://dev.azure.com/{org_enc}/_apis/wit/workitems/{id}?api-version={API_VERSION}");
    let request = client().patch(&url).header("Content-Type", "application/json-patch+json").body(ops.to_string());
    send(request, pat).await.map(|_| ())
}

/// Sends a request that changes something and answers with its body, or with why Azure refused.
async fn send(request: reqwest::RequestBuilder, pat: &str) -> Result<Value, String> {
    let res = request.header("Authorization", crate::ado::auth_header(pat)).send().await.map_err(|e| format!("couldn't reach Azure DevOps: {e}"))?;
    let status = res.status();
    let body = res.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(describe_failure(status, &body));
    }
    Ok(serde_json::from_str(&body).unwrap_or(Value::Null))
}

/// The organization a call is about: the one it names, else this repository's, else the one the
/// user connected. Several connected and none named is a question for the model, with the choices.
fn default_org(named: &str, linked: Option<&str>, connected: &[String]) -> Result<String, String> {
    let pick = Some(named.to_string()).filter(|o| !o.is_empty()).or_else(|| linked.map(str::to_string)).or_else(|| match connected {
        [only] => Some(only.clone()),
        _ => None,
    });
    match pick.map(|o| normalize_org(&o)).filter(|o| !o.is_empty()) {
        Some(org) => Ok(org),
        None if connected.is_empty() => Err("no Azure DevOps organization: none is connected in CodeFlow (Settings › Integrations) and this repository is not on Azure DevOps".into()),
        None => Err(format!("several Azure DevOps organizations are connected — name one in org: {}", connected.join(", "))),
    }
}

/// One wiki page: where it is, the pages under it, and its Markdown.
fn wiki_page_text(wiki: &str, page: &Value) -> String {
    let path = Some(s(page, "/path")).filter(|p| !p.is_empty()).unwrap_or_else(|| "/".into());
    let mut out = vec![format!("{wiki}:{path}")];
    let children: Vec<String> = page
        .get("subPages")
        .and_then(Value::as_array)
        .map(|all| all.iter().map(|sub| format!("- {}{}", s(sub, "/path"), if sub.get("isParentPage").and_then(Value::as_bool).unwrap_or(false) { "/" } else { "" })).collect())
        .unwrap_or_default();
    if !children.is_empty() {
        out.push(format!("\nSub-pages:\n{}", children.join("\n")));
    }
    let mut content = s(page, "/content");
    if content.len() > MAX_FILE {
        let mut cut = MAX_FILE;
        while !content.is_char_boundary(cut) {
            cut -= 1;
        }
        content.truncate(cut);
        content.push_str("\n[… cut]");
    }
    if !content.trim().is_empty() {
        out.push(format!("\n{content}"));
    }
    out.join("\n")
}

fn s(value: &Value, pointer: &str) -> String {
    value.pointer(pointer).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn field(item: &Value, name: &str) -> String {
    item.get("fields").and_then(|f| f.get(name)).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// One line per element of the answer's `value` array.
fn list(found: &Value, line: impl Fn(&Value) -> String) -> String {
    found.get("value").and_then(Value::as_array).map(|all| all.iter().map(line).collect::<Vec<_>>().join("\n")).unwrap_or_default()
}

fn vote(vote: i64) -> &'static str {
    match vote {
        10 => "approved",
        5 => "approved with suggestions",
        -5 => "waiting for author",
        -10 => "rejected",
        _ => "no vote",
    }
}

/// Azure's rich-text fields are HTML: as plain text, roughly.
fn plain(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    let mut tag = String::new();
    for c in html.chars() {
        match c {
            '<' => {
                in_tag = true;
                tag.clear();
            }
            '>' if in_tag => {
                in_tag = false;
                let name = tag.trim_start_matches('/').split(|c: char| c.is_whitespace() || c == '/').next().unwrap_or_default().to_ascii_lowercase();
                let closing = tag.starts_with('/');
                if name == "li" {
                    if !closing {
                        out.push_str("\n- ");
                    }
                } else if matches!(name.as_str(), "br" | "p" | "div" | "tr" | "h1" | "h2" | "h3" | "h4") {
                    out.push('\n');
                }
            }
            _ if in_tag => tag.push(c),
            _ => out.push(c),
        }
    }
    let out = out.replace("&nbsp;", " ").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'").replace("&amp;", "&");
    let lines: Vec<&str> = out.lines().map(str::trim_end).collect();
    let mut joined = lines.join("\n");
    while joined.contains("\n\n\n") {
        joined = joined.replace("\n\n\n", "\n\n");
    }
    joined.trim().to_string()
}

/// One work item in full: the fields a developer reads, its description and acceptance criteria as
/// text, and what it links to.
fn work_item_text(item: &Value) -> String {
    let id = item.get("id").and_then(Value::as_i64).unwrap_or_default();
    let mut out = vec![
        format!("#{id} [{} · {}] {}", field(item, "System.WorkItemType"), field(item, "System.State"), field(item, "System.Title")),
        format!(
            "Assigned: {} · Area: {} · Iteration: {} · Tags: {}",
            item.pointer("/fields/System.AssignedTo/displayName").and_then(Value::as_str).unwrap_or("unassigned"),
            field(item, "System.AreaPath"),
            field(item, "System.IterationPath"),
            field(item, "System.Tags")
        ),
    ];
    for (label, name) in [
        ("Description", "System.Description"),
        ("Acceptance criteria", "Microsoft.VSTS.Common.AcceptanceCriteria"),
        ("Repro steps", "Microsoft.VSTS.TCM.ReproSteps"),
    ] {
        let value = plain(&field(item, name));
        if !value.is_empty() {
            out.push(format!("\n{label}:\n{value}"));
        }
    }
    let relations: Vec<String> = item
        .get("relations")
        .and_then(Value::as_array)
        .map(|all| {
            all.iter()
                .map(|r| {
                    let kind = r.pointer("/attributes/name").and_then(Value::as_str).unwrap_or_else(|| r.get("rel").and_then(Value::as_str).unwrap_or_default());
                    let url = s(r, "/url");
                    let target = url.rsplit('/').next().unwrap_or(&url);
                    format!("- {kind}: {target}")
                })
                .collect()
        })
        .unwrap_or_default();
    if !relations.is_empty() {
        out.push(format!("\nLinks:\n{}", relations.join("\n")));
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A workspace of GitHub repositories still has the company's Azure DevOps behind it: the one
    /// organization connected is the default, and several are a question with its choices.
    #[test]
    fn the_organization_is_the_named_one_then_this_repository_s_then_the_connected_one() {
        let one = vec!["achs".to_string()];
        let two = vec!["achs".to_string(), "otra".to_string()];
        assert_eq!(default_org("Contoso", Some("mia"), &two).unwrap(), normalize_org("Contoso"));
        assert_eq!(default_org("", Some("mia"), &two).unwrap(), "mia");
        assert_eq!(default_org("", None, &one).unwrap(), "achs");
        let several = default_org("", None, &two).unwrap_err();
        assert!(several.contains("achs, otra"), "{several}");
        assert!(default_org("", None, &[]).unwrap_err().contains("none is connected"));
    }

    /// What the user is shown before a change, and the name their «always» is kept under: one per
    /// kind of change.
    #[test]
    fn a_write_says_what_it_will_change_before_it_does() {
        let orgs = vec!["achs".to_string()];
        let (label, detail) = describe(None, &orgs, &json!({"action": "work_item_create", "project": "Agenda", "type": "Bug", "title": "Falla el login", "description": "Pasos…", "parent": 12})).unwrap();
        assert_eq!(label, "Azure DevOps: crear work item");
        assert!(detail.contains("achs / Agenda") && detail.contains("Bug «Falla el login»") && detail.contains("hijo de #12") && detail.contains("Pasos…"), "{detail}");
        let (label, detail) = describe(None, &orgs, &json!({"action": "wiki_page_write", "project": "Agenda", "path": "/Decisiones/ADR-7", "content": "# ADR", "mode": "overwrite"})).unwrap();
        assert_eq!(label, "Azure DevOps: escribir página de wiki");
        assert!(detail.contains("/Decisiones/ADR-7") && detail.contains("reemplaza la página si existe"), "{detail}");
        let (_, created_only) = describe(None, &orgs, &json!({"action": "wiki_page_write", "project": "Agenda", "path": "/x", "content": "y"})).unwrap();
        assert!(created_only.contains("solo si no existe"), "{created_only}");
        let (label, detail) = describe(None, &orgs, &json!({"action": "pr_create", "project": "Agenda", "repo": "web", "source": "feat/x", "target": "main", "title": "Agrega x"})).unwrap();
        assert_eq!(label, "Azure DevOps: crear pull request");
        assert!(detail.contains("feat/x → main (borrador)"), "an agent's pull request is a draft unless told otherwise: {detail}");
        assert!(describe(None, &orgs, &json!({"action": "borrar_todo"})).unwrap_err().contains("unknown action"));
        assert!(describe(None, &[], &json!({"action": "pr_comment", "id": 1})).unwrap_err().contains("none is connected"));
        // Every action `write` takes can be described, so none runs unshown.
        for action in WRITE_ACTIONS {
            assert!(describe(None, &orgs, &json!({"action": action, "project": "p", "id": 1})).is_ok(), "{action}");
        }
    }

    #[test]
    fn a_work_item_update_sets_only_what_was_given() {
        let ops = work_item_ops(&json!({"state": "Active", "assigned_to": "", "description": "Dos líneas\ncon <b>"}));
        let paths: Vec<&str> = ops.iter().filter_map(|op| op["path"].as_str()).collect();
        assert_eq!(paths, vec!["/fields/System.Description", "/fields/System.State", "/fields/System.AssignedTo"]);
        assert!(ops.iter().all(|op| op["op"] == "add"));
        assert_eq!(ops[2]["value"], "", "empty unassigns");
        assert!(ops[0]["value"].as_str().unwrap().contains("&lt;b&gt;"), "the prose reaches the board as HTML, escaped: {}", ops[0]["value"]);
        assert!(work_item_ops(&json!({"id": 3})).is_empty());
    }

    #[tokio::test]
    async fn the_connected_organizations_are_listed_without_asking_azure() {
        let orgs = read(None, &["achs".to_string(), "otra".to_string()], &json!({"action": "orgs"})).await.unwrap();
        assert_eq!(orgs, "achs\notra");
    }

    /// The shape `GET …/wiki/wikis/{wiki}/pages?recursionLevel=oneLevel&includeContent=true` answers.
    #[test]
    fn a_wiki_page_shows_where_it_is_what_hangs_from_it_and_its_text() {
        let page = json!({
            "path": "/Arquitectura",
            "content": "# Arquitectura\n\nServicios y contratos.",
            "isParentPage": true,
            "subPages": [{"path": "/Arquitectura/Backend", "isParentPage": true}, {"path": "/Arquitectura/Decisiones"}]
        });
        let text = wiki_page_text("Proyecto.wiki", &page);
        assert!(text.starts_with("Proyecto.wiki:/Arquitectura"), "{text}");
        assert!(text.contains("- /Arquitectura/Backend/\n- /Arquitectura/Decisiones"), "{text}");
        assert!(text.ends_with("Servicios y contratos."), "{text}");
    }

    #[test]
    fn rich_text_reads_as_text() {
        assert_eq!(plain("<div>Hola&nbsp;<b>mundo</b></div><ul><li>uno</li><li>dos</li></ul>"), "Hola mundo\n\n- uno\n- dos");
    }

    #[test]
    fn a_work_item_names_what_a_developer_reads() {
        let item = json!({
            "id": 7,
            "fields": {"System.WorkItemType": "Bug", "System.State": "Active", "System.Title": "Falla login", "System.Description": "<p>Pasos</p>"},
            "relations": [{"rel": "ArtifactLink", "url": "vstfs:///Git/PullRequestId/x%2Fy%2F42", "attributes": {"name": "Pull Request"}}]
        });
        let text = work_item_text(&item);
        assert!(text.starts_with("#7 [Bug · Active] Falla login"), "{text}");
        assert!(text.contains("Description:\nPasos"), "{text}");
        assert!(text.contains("- Pull Request: x%2Fy%2F42"), "{text}");
    }
}
