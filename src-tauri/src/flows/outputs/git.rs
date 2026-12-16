//! What the Git, pull request, CI and code-review nodes give.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    #[allow(unused_variables)]
    let _ = (params, input);
    Some(match type_id {
        // ------------------------------------------------------------------ the repository
        "files.git" => git(params),
        "ai.commit" => commit(params),
        "ai.review" => review(params),
        "files.version" => version(params),
        "app.search" => match s(params, "searchOutput") {
            "perFile" => Out::item(json!({"path": "src/app.ts", "absolutePath": "/ruta/al/repo/src/app.ts", "matches": 2,
                                          "lines": [{"line": 12, "text": "// TODO: validar"}]})),
            _ => Out::item(json!({"path": "src/app.ts", "absolutePath": "/ruta/al/repo/src/app.ts", "line": 12, "text": "// TODO: validar"})),
        },
        "app.codemap" => Out::item(json!({"operation": s(params, "codemapOp"), "query": "applyDiscount", "text": "…"})),
        "app.audit" => match s(params, "auditOutput") {
            "summaryOnly" => Out::item(json!({"dependencies": 240, "vulnerabilities": 2, "packagesAffected": 1, "bySeverity": {"HIGH": 2},
                                              "lockfiles": ["package-lock.json"], "ids": ["GHSA-xxxx-xxxx-xxxx"]})),
            _ => Out::item(json!({"package": "lodash", "version": "4.17.20", "ecosystem": "npm", "lockfile": "package-lock.json",
                                  "id": "GHSA-xxxx-xxxx-xxxx", "aliases": ["CVE-2021-23337"], "summary": "…", "severity": "HIGH",
                                  "fixedIn": ["4.17.21"], "url": "https://osv.dev/vulnerability/GHSA-xxxx-xxxx-xxxx"})),
        },

        // ------------------------------------------------------------------ pull requests
        "app.prList" => match s(params, "prOp") {
            "prGet" => {
                let mut pr = pull_request();
                for (key, value) in [
                    ("checks", json!([{"kind": "check", "name": "build", "state": "success", "raw_state": "success", "description": null,
                                        "url": "https://…", "pipeline_run_id": null, "required": null}])),
                    ("headSha", json!("3f2c1ab")),
                    ("checksPassing", json!(true)),
                    ("checksFailed", json!(0)),
                    ("checksPending", json!(0)),
                    // Only when the host cannot list the checks (then the four above are missing).
                    ("checksError", json!(null)),
                    ("myDecision", json!("none")),
                    // Only once the pull request has a saved review.
                    ("review", json!({"runId": "…", "iteration": 1, "level": "completo", "gate": "pass", "openFindings": 0})),
                ] {
                    pr[key] = value;
                }
                Out::item(pr)
            }
            _ => Out::item(pull_request()),
        },
        "files.pr" => match s(params, "operation") {
            "comment" => Out::item(json!({"commentId": 9001, "prId": 42})),
            "merge" => Out::item(json!({"pr": pull_request_summary(), "merged": true, "warning": null, "prId": 42,
                                        "activity": {"id": "…", "project_id": "…", "kind": "…", "label": "#42", "custom_label": null, "status": "done",
                                                     "result": null, "error": null, "meta": "{}", "created_at": "2026-01-01T09:00:00Z"}})),
            _ => Out::item(pull_request()),
        },
        "app.prComments" => match s(params, "threadOp") {
            "resolveThread" => Out::item(json!({"replied": true, "resolved": true, "error": null, "threadId": 41, "prId": 42})),
            _ => Out::item(json!({
                "id": 41, "threadId": 41, "prId": 42, "file": "src/app.ts", "startLine": 12, "endLine": 14, "location": "src/app.ts:12-14",
                "author": "Ana", "text": "¿Por qué no validas aquí?", "lastAuthor": "Bruno", "lastText": "Lo agrego.", "replies": 1,
                "comments": [{"author": "Ana", "content": "¿Por qué no validas aquí?", "published_date": "2026-01-01T09:00:00Z"}],
            })),
        },
        "ai.prReview" => match s(params, "source") {
            "link" => Out::item(json!({"status": "reviewed", "source": "link", "url": "https://github.com/org/repo/pull/12",
                                       "level": s(params, "level"), "report": "…", "durationMs": 90000})),
            _ => {
                let mut answer = json!({
                    // `reviewed`, `unchanged` (same commit as the last review), `skipped` or
                    // `needsConfirmation` (a draft or a huge diff: «Revisar borradores también»).
                    "status": "reviewed",
                    "runId": "…", "prId": 42, "title": "Validar el descuento", "url": "https://github.com/org/repo/pull/42",
                    "author": "ana", "sourceBranch": "feature/descuento", "targetBranch": "main", "provider": "github",
                    "level": s(params, "level"), "iteration": 1, "engine": "claude", "model": "…", "gate": "pass",
                    "counts": {"critical": 0, "warning": 1, "info": 2, "open": 3, "resolved": 0, "total": 3},
                    "findings": [{"id": "F-001", "severity": "warning", "type": "Bug", "category": "validación", "title": "…",
                                  "file": "src/app.ts", "lines": "12-14", "confidence": 80, "state": "abierto", "delta": null, "threadId": null}],
                    "report": "…",
                    // Said when the status is not `reviewed`.
                    "message": "…",
                    "durationMs": 90000,
                });
                if matches!(s(params, "publish"), "findings" | "findingsAndSummary") {
                    answer["published"] = json!({"items": [{"id": "F-001", "status": "opened", "error": null}],
                                                 "summary_posted": null, "summary_error": null, "summary_updated": false});
                }
                Out::item(answer)
            }
        },
        "ai.prFix" => {
            let mut item = json!({"kind": "finding", "prId": 42, "branch": "feature/descuento", "location": "src/app.ts:12",
                                  "fixed": true, "result": "…", "error": null, "switchedBranch": false, "durationMs": 60000});
            if s(params, "fixSource") == "fixThreads" {
                item["kind"] = json!("thread");
                item["threadId"] = json!(41);
            } else {
                item["findingId"] = json!("F-001");
                item["title"] = json!("…");
                item["severity"] = json!("warning");
            }
            Out::item(item)
        }
        "ai.prReply" => Out::item(json!({"threadId": 41, "prId": 42, "location": "src/app.ts:12-14", "draft": "…"})),
        "app.prDecide" => {
            let mut answer = json!({"prId": 42, "title": "Validar el descuento", "url": "https://github.com/org/repo/pull/42",
                                    "decision": "approve", "status": "open", "gate": "pass"});
            if params.get("postSummary").and_then(Value::as_bool) == Some(true) {
                answer["summaryPosted"] = json!(true);
                answer["summaryError"] = json!(null);
            }
            Out::item(answer)
        }
        "app.prMemory" => match s(params, "memoryOp") {
            "memoryRuns" => Out::item(json!({"runId": "…", "prId": 42, "prTitle": "Validar el descuento", "iteration": 2, "level": "completo",
                                             "findings": 3, "createdAt": "2026-01-01T09:00:00Z"})),
            "memoryRules" => Out::item(json!({"id": "…", "repo_key": "github:github.com/org/repo", "categoria": "validación",
                                              "archivo": "src/app.ts", "motivo": "Es intencional", "pr_id": 42, "created_at": "2026-01-01T09:00:00Z"})),
            "memoryMark" => Out::item(json!({"host_notified": true, "host_error": null, "rule_added": false, "findingId": "F-001",
                                             "estado": "falso_positivo", "runId": "…"})),
            // The stored finding: its fields that are empty are left out, and a finding the pull
            // request's threads spoke about carries more — so not every key is known.
            _ => Out {
                sample: Some(json!({
                    "id": "F-001", "severity": "warning", "tipo": "Bug", "categoria": "validación", "subtitulo": "…",
                    "archivo": "src/app.ts", "lineas": "12-14", "confianza": 80, "estado": "abierto", "introducido_en_iter": 1,
                    "comentario_md": "…", "title": "…", "type": "Bug", "category": "validación", "file": "src/app.ts", "lines": "12-14",
                    "confidence": 80, "state": "abierto", "runId": "…", "prId": 42, "iteration": 1,
                })),
                closed: false,
            },
        },

        // ------------------------------------------------------------------ CI
        "files.pipeline" => pipeline(params),
        "app.reviewer" => Out::item(json!({
            "projectKey": "repo",
            "status": "passed",
            "gate": "OK",
            "summary": {"runId": "…", "projectId": "…", "projectKey": "repo", "startedAt": 0, "finishedAt": 0, "status": "passed", "error": null,
                        "stages": [], "gate": {"status": "OK", "conditions": []}, "measures": {}, "issues": [], "issuesTotal": 0, "hotspots": [],
                        "tests": null, "coverage": [], "commit": "3f2c1ab", "branch": "main", "dirty": false, "sonarqubeVersion": "…"},
        })),

        _ => return None,
    })
}

/// A pull request as its host reports it (`ado::PullRequestSummary`).
fn pull_request_summary() -> Value {
    json!({
        "id": 42, "title": "Validar el descuento", "description": "…", "status": "open", "source_branch": "feature/descuento",
        "target_branch": "main", "author": "ana", "created_at": "2026-01-01T09:00:00Z", "url": "https://github.com/org/repo/pull/42",
        "provider": "github",
    })
}

/// The same, with the `prId` every pull-request node's item carries.
fn pull_request() -> Value {
    let mut pr = pull_request_summary();
    pr["prId"] = json!(42);
    pr
}

fn git(params: &Value) -> Out {
    let repository = || json!("/ruta/al/repo");
    let mut item = match s(params, "operation") {
        "clone" => return Out::item(json!({"cloned": "https://github.com/org/repo.git", "path": "/ruta/al/repo", "branch": "main"})),
        // One item per commit, branch or tag — not stamped with the repository.
        "log" => return Out::item(json!({"sha": "3f2c1ab…", "author": "Ana", "email": "ana@example.com", "date": "2026-01-01T09:00:00Z", "subject": "Agrega validación"})),
        "branches" => {
            return Out::item(json!({"branch": "feature/descuento", "sha": "3f2c1ab…", "lastCommit": "2026-01-01T09:00:00Z", "ageDays": 12, "author": "Ana",
                                    "upstream": "origin/feature/descuento", "tracking": "", "current": false, "merged": false}))
        }
        "tags" => return Out::item(json!({"tag": "v1.2.0", "sha": "3f2c1ab…", "date": "2026-01-01T09:00:00Z", "subject": "Versión 1.2.0"})),
        "makeCommit" => json!({"committed": true, "sha": "3f2c1ab…"}),
        "pull" | "push" => json!({"output": "…", "remote": "origin"}),
        "fetch" => json!({"fetched": "origin"}),
        "checkout" => json!({"branch": "feature/descuento"}),
        "createTag" => json!({"tag": "v1.2.0"}),
        "diff" => json!({"diff": "diff --git a/src/app.ts b/src/app.ts\n…"}),
        "mergeBranch" => json!({"merged": "feature/descuento", "output": "…"}),
        "rebaseOnto" => json!({"rebasedOnto": "main", "output": "…"}),
        "stashPush" => json!({"stashed": true, "output": "…"}),
        "stashPop" => json!({"output": "…"}),
        "cherryPick" | "revertCommit" => json!({"applied": ["3f2c1ab…"], "output": "…"}),
        "deleteBranch" => json!({"deleted": "feature/descuento", "output": "…"}),
        _ => json!({"branch": "main", "upstream": "origin/main", "ahead": 0, "behind": 0, "clean": false,
                    "files": [{"path": "src/app.ts", "status": "modified", "xy": ".M", "staged": false, "unstaged": true}]}),
    };
    item["repository"] = repository();
    Out::item(item)
}

/// How an AI node of this family ran (`Reply::stamp`), and the repository it read when it read one.
fn stamped(params: &Value, mut item: Value) -> Value {
    item["engine"] = json!("claude");
    item["model"] = json!("…");
    item["usage"] = usage();
    item["durationMs"] = json!(4200);
    if s(params, "diffSource") != "diffText" {
        item["repository"] = json!("/ruta/al/repo");
    }
    item
}

fn commit(params: &Value) -> Out {
    if s(params, "writeWhat") == "prDescription" {
        return Out::item(stamped(
            params,
            json!({"title": "Validar el descuento", "body": "…", "description": "TITLE: Validar el descuento\n…", "branch": "feature/descuento", "base": "main"}),
        ));
    }
    Out::item(stamped(params, json!({"message": "feat: valida el descuento\n\n…", "subject": "feat: valida el descuento", "body": "…"})))
}

fn review(params: &Value) -> Out {
    Out::item(stamped(
        params,
        json!({
            "review": "…",
            "quality": {"reliability": "A", "security": "B", "maintainability": "A"},
            "findingCount": 1,
            "findings": [{"severity": "Mayor", "type": "Bug", "title": "…", "id": "F-001", "location": "src/app.ts:12",
                          "why": "…", "suggestion": "…", "confidence": 80, "summary": "…"}],
            // True (and nothing else said) when there was nothing to review.
            "empty": false,
        }),
    ))
}

fn version(params: &Value) -> Out {
    match s(params, "versionOp") {
        "versionCompare" => {
            let mut out = json!({"a": "2.1.0"});
            if !s(params, "versionB").trim().is_empty() {
                out["b"] = json!("2.0.0");
                out["comparison"] = json!(1);
                out["newer"] = json!(true);
                out["equal"] = json!(false);
            }
            if !s(params, "versionRange").trim().is_empty() {
                out["satisfies"] = json!(true);
            }
            Out::item(out)
        }
        "versionLatest" => Out::item(json!({"registry": s(params, "registry"), "package": "@tauri-apps/api", "version": "2.1.0",
                                            "published": "2026-01-01T09:00:00Z", "url": "https://www.npmjs.com/package/@tauri-apps/api"})),
        "versionRead" => Out::item(json!({"version": "2.0.0", "files": [{"file": "package.json", "version": "2.0.0"}], "consistent": true})),
        _ => Out::item(json!({"version": "2.0.0", "newVersion": "2.0.1", "files": [{"file": "package.json", "from": "2.0.0", "to": "2.0.1"}]})),
    }
}

fn pipeline(params: &Value) -> Out {
    let run = || {
        json!({"runId": "9", "status": "succeeded", "url": "https://…", "ref": "main",
               "jobs": [{"id": "1", "name": "build", "stage": null, "status": "succeeded", "startedAt": "2026-01-01T09:00:00Z",
                         "finishedAt": "2026-01-01T09:05:00Z", "url": "https://…"}]})
    };
    match s(params, "operation") {
        "status" | "waitRun" => Out::item(run()),
        "jobLogs" => Out::item(json!({"runId": "9", "jobId": "1", "job": "build", "status": "failed", "log": "…", "truncated": false})),
        "artifacts" => {
            let mut item = json!({"runId": "9", "id": "…", "name": "dist", "sizeBytes": 1048576, "expiresAt": "2026-02-01T09:00:00Z"});
            if params.get("download").and_then(Value::as_bool) == Some(true) {
                item["path"] = json!("/ruta/artefactos/dist.zip");
                item["bytes"] = json!(1048576);
            }
            Out::item(item)
        }
        // A start: the run as it ended, when the node waits for it; queued, when it does not.
        _ if params.get("waitEnd").and_then(Value::as_bool) == Some(false) => Out::item(json!({"runId": "9", "url": "https://…", "status": "queued", "ref": "main"})),
        _ => Out::item(run()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::of as out_of;
    use super::*;

    fn keys(type_id: &str, params: Value) -> Vec<String> {
        let out = out_of(type_id, &params, &Out::open());
        assert!(out.closed, "{type_id} {params} should be closed");
        out.sample.and_then(|s| s.as_object().map(|m| m.keys().cloned().collect())).unwrap_or_default()
    }

    #[test]
    fn git_gives_what_each_operation_gives() {
        let status = keys("files.git", json!({}));
        assert!(status.contains(&"clean".to_string()) && status.contains(&"repository".to_string()), "status by default: {status:?}");
        let commit = keys("files.git", json!({"operation": "makeCommit"}));
        assert!(commit.contains(&"sha".to_string()) && !commit.contains(&"files".to_string()));
        let log = keys("files.git", json!({"operation": "log"}));
        assert!(log.contains(&"subject".to_string()) && !log.contains(&"repository".to_string()), "a commit is not stamped");
    }

    #[test]
    fn a_commit_message_and_a_pr_description_differ() {
        let message = keys("ai.commit", json!({}));
        assert!(message.contains(&"subject".to_string()) && message.contains(&"repository".to_string()));
        let description = keys("ai.commit", json!({"writeWhat": "prDescription", "diffSource": "diffText"}));
        assert!(description.contains(&"title".to_string()) && !description.contains(&"repository".to_string()));
    }

    #[test]
    fn pull_request_items_carry_their_pr_id() {
        for (type_id, params) in [
            ("app.prList", json!({})),
            ("app.prList", json!({"prOp": "prGet"})),
            ("files.pr", json!({})),
            ("files.pr", json!({"operation": "merge"})),
            ("app.prComments", json!({})),
            ("ai.prReview", json!({})),
            ("ai.prReply", json!({})),
            ("app.prDecide", json!({})),
        ] {
            assert!(keys(type_id, params.clone()).contains(&"prId".to_string()), "{type_id} {params}");
        }
        let get = keys("app.prList", json!({"prOp": "prGet"}));
        assert!(get.contains(&"checksPassing".to_string()) && get.contains(&"review".to_string()));
        let thread = keys("app.prComments", json!({}));
        assert!(thread.contains(&"threadId".to_string()), "a thread reads like the reply drafted for it");
    }

    #[test]
    fn pr_nodes_vary_by_what_they_are_told() {
        assert!(keys("ai.prReview", json!({"publish": "findings"})).contains(&"published".to_string()));
        assert!(!keys("ai.prReview", json!({})).contains(&"published".to_string()));
        assert!(keys("ai.prReview", json!({"source": "link"})).contains(&"report".to_string()));
        assert!(keys("ai.prFix", json!({"fixSource": "fixThreads"})).contains(&"threadId".to_string()));
        assert!(keys("ai.prFix", json!({})).contains(&"findingId".to_string()));
        assert!(keys("app.prDecide", json!({})).contains(&"summaryPosted".to_string()), "a summary is posted by default");
        assert!(keys("app.prComments", json!({"threadOp": "resolveThread"})).contains(&"resolved".to_string()));
        let findings = out_of("app.prMemory", &json!({}), &Out::open());
        assert!(!findings.closed && findings.sample.unwrap().get("title").is_some());
        assert!(keys("app.prMemory", json!({"memoryOp": "memoryRuns"})).contains(&"runId".to_string()));
    }

    #[test]
    fn pipelines_and_tools_by_operation() {
        assert!(keys("files.pipeline", json!({})).contains(&"jobs".to_string()), "a start waits for its run by default");
        assert!(!keys("files.pipeline", json!({"waitEnd": false})).contains(&"jobs".to_string()));
        assert!(keys("files.pipeline", json!({"operation": "jobLogs"})).contains(&"log".to_string()));
        assert!(keys("files.pipeline", json!({"operation": "artifacts", "download": true})).contains(&"path".to_string()));
        assert!(keys("files.version", json!({"versionOp": "versionCompare", "versionB": "1.0.0"})).contains(&"newer".to_string()));
        assert!(!keys("files.version", json!({"versionOp": "versionCompare"})).contains(&"newer".to_string()));
        assert!(keys("app.search", json!({"searchOutput": "perFile"})).contains(&"matches".to_string()));
        assert!(keys("app.audit", json!({"auditOutput": "summaryOnly"})).contains(&"vulnerabilities".to_string()));
        assert!(keys("app.reviewer", json!({})).contains(&"gate".to_string()));
        assert!(keys("ai.review", json!({})).contains(&"empty".to_string()));
    }
}
