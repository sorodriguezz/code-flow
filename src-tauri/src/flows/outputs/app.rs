//! What the CodeFlow app nodes give: notes, terminals, the API client, agents, the app itself.
//!
//! Each shape is read off the code that builds the item (`nodes::integrations`, `nodes::knowhow`,
//! `nodes::app`, `nodes::devtools`, `nodes::doors`, `flows::app_ops`, `lib/api/savedRequest.ts`
//! for the API client's answers). Where a node writes its answer into the item it got, the answer
//! goes under the key the node writes (`note`, `diagram`, `result`, the node's `target`).

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    Some(match type_id {
        // Side effects only: the items pass on as they came.
        "app.notify" | "app.clipboard" | "app.open" | "app.terminal" | "app.runData" => input.clone(),
        "app.say" => say(params, input),
        "app.note" => note(params, input),
        "app.agent" => Out::item(json!({
            "chainId": "chain-1a2b",
            "title": "Corregir el test que falla",
            "status": "done",
            "steps": [{"index": 0, "agent": "Dev", "status": "done", "output": "Listo: el test pasa.", "error": ""}],
            "output": "Listo: el test pasa.",
        })),
        "app.terminalOutput" => terminal_output(params),
        "app.ui" => Out::item(json!({"ok": true, "action": "app.open", "say": "Abrí Notas", "result": {}})),
        // Whatever the chosen command answers — one of ~1,900 of the app's commands, each with its own
        // shape (an answer that is not an object comes as `{ "result": … }`). Nothing to declare before
        // it runs.
        "app.call" => Out::open(),
        "app.vault" => vault(params, input),
        "app.apiRequest" => Out::item(api_answer()),
        "app.apiCollection" => api_collection(params),
        "app.diagram" => diagram(params, input),
        "app.story" => story(params, input),
        "app.worklog" => Out::item(json!({
            "title": "Daily · 2026-01-05",
            "text": "**Ayer**\n- …\n\n**Hoy**\n- …",
            "engine": "Claude Code",
            "fallbackReason": null,
            "period": {"kind": "previousWorkday", "from": "2026-01-02T00:00:00-03:00", "to": "2026-01-03T00:00:00-03:00"},
            "format": "daily",
            "counts": {
                "commits": 6, "prsOpened": 1, "prsMerged": 1, "prsInProgress": 0, "prsAwaitingMyReview": 2,
                "reviews": 1, "meetings": 2, "tickets": 3, "aiWork": 1, "uncommittedRepos": 0,
            },
            "empty": false,
            "items": {"repos": [], "meetings": [], "tickets": [], "aiWork": [], "notices": []},
            "noteId": "note-1a2b",
            "noteTitle": "Daily · 2026-01-05",
        })),
        "app.process" => process(params),
        "code.service" => service(params),
        _ => return None,
    })
}

fn flag(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// The key a node writes its answer under: the one written, or the node's default.
fn target<'a>(params: &'a Value, fallback: &'a str) -> &'a str {
    match s(params, "target").trim() {
        "" => fallback,
        written => written,
    }
}

/// «Decir en voz alta»: what the voice did, under `target`.
fn say(params: &Value, input: &Out) -> Out {
    let wait = params.get("sayWait").and_then(Value::as_bool).unwrap_or(true);
    // Kept quiet over a meeting or a dictation it is `{said: false, skipped}` instead.
    let said = if wait {
        json!({"said": true, "phase": "done", "language": "es", "durationMs": 1800})
    } else {
        json!({"said": true, "queued": true})
    };
    Out::over(input, at_path(target(params, "speech"), said))
}

/// A note as the notes table keeps it (`db::models::NoteMeta`): what creating, appending and
/// replacing answer — snake_case, `tags` as the JSON text stored.
fn note_meta() -> Value {
    json!({
        "id": "note-1a2b", "workspace_id": "ws-1", "book_id": "book-1", "title": "Nota de un flujo",
        "excerpt": "Primeras líneas de la nota…", "tags": "[\"deploy\"]", "pinned": false, "word_count": 120,
        "sort_order": 0, "created_at": "2026-01-01T10:00:00Z", "updated_at": "2026-01-01T10:00:00Z",
        "scope": "workspace", "origin_project_id": "", "origin_path": "",
    })
}

/// The same note with «Campos ordenados» on (`noteTidy`): `nodes::integrations::tidy_note`.
fn note_tidy() -> Value {
    json!({
        "id": "note-1a2b", "title": "Nota de un flujo", "tags": ["deploy"], "bookId": "book-1",
        "excerpt": "Primeras líneas de la nota…", "wordCount": 120,
        "createdAt": "2026-01-01T10:00:00Z", "updatedAt": "2026-01-01T10:00:00Z",
    })
}

/// A note read whole (`app_ops::note_json`).
fn note_read() -> Value {
    json!({
        "id": "note-1a2b", "title": "Despliegue", "content": "# Despliegue\n\n…", "tags": ["deploy"],
        "updatedAt": "2026-01-01T10:00:00Z", "bookId": "book-1",
    })
}

fn note(params: &Value, input: &Out) -> Out {
    match s(params, "operation") {
        // One item per note found, nothing of the input kept.
        "noteSearch" => {
            let mut found = note_read();
            if !s(params, "noteQuery").trim().is_empty() {
                found["snippet"] = json!("…el **despliegue** de los martes…");
            }
            Out::item(found)
        }
        "noteRead" => Out::over(input, json!({"note": note_read()})),
        _ => {
            let note = if flag(params, "noteTidy") { note_tidy() } else { note_meta() };
            Out::over(input, json!({"note": note}))
        }
    }
}

/// «Salida de terminal»: one terminal's last lines when named, else one item per terminal.
fn terminal_output(params: &Value) -> Out {
    if s(params, "terminalName").trim().is_empty() {
        Out::item(json!({"number": 1, "title": "tests", "running": true}))
    } else {
        Out::item(json!({"terminal": "tests", "running": true, "text": "✓ 42 passed", "lines": 1}))
    }
}

/// «Llavero»: the field asked for (its text), or the 2FA code of the moment, under `target`.
fn vault(params: &Value, input: &Out) -> Out {
    let value = if s(params, "vaultValue") == "vaultTotp" {
        json!({"code": "123456", "secondsRemaining": 21})
    } else {
        // A field is its text; with no field named, an item with no password comes back whole.
        json!("••••••••")
    };
    Out::over(input, at_path(target(params, "secret"), value))
}

/// A saved request's answer as the API client gives it (`SavedRequestAnswer`).
fn api_answer() -> Value {
    json!({
        "name": "Crear pedido", "method": "POST", "url": "https://api.example.com/orders", "status": 201,
        "statusText": "Created", "headers": {"content-type": "application/json"}, "body": {},
        "bodyBase64": null, "durationMs": 120, "sizeBytes": 512,
        "tests": [{"name": "status 201", "passed": true, "error": null}],
        "testsPassed": 1, "testsFailed": 0, "skippedScripts": 0, "interrupted": null,
    })
}

fn api_collection(params: &Value) -> Out {
    if s(params, "collectionOutput") == "collectionSummary" {
        // Each result without its body, base64 body and headers.
        let mut row = api_answer();
        if let Value::Object(map) = &mut row {
            map.remove("body");
            map.remove("bodyBase64");
            map.remove("headers");
            map.insert("ok".into(), json!(true));
        }
        return Out::item(json!({
            "collection": "Pedidos", "results": [row], "total": 5, "passed": 4, "failed": 1, "skipped": 0, "durationMs": 840,
        }));
    }
    // One item per request sent: its answer and `ok` — or, when it could not be sent, `{name, ok, error}`.
    let mut row = api_answer();
    row["ok"] = json!(true);
    row["error"] = Value::Null;
    Out::item(row)
}

fn diagram(params: &Value, input: &Out) -> Out {
    let diagram = if s(params, "diagramOp") == "diagramRead" {
        json!({"id": "dg-1a2b", "title": "Arquitectura", "format": "dbml", "content": "Table usuarios {\n  id int [pk]\n}", "updatedAt": "2026-01-01T10:00:00Z"})
    } else {
        let format = match s(params, "diagramFormat") {
            "fmtDrawio" => "drawio",
            "fmtExcalidraw" => "excalidraw",
            _ => "dbml",
        };
        json!({"id": "dg-1a2b", "title": "Arquitectura", "format": format})
    };
    Out::over(input, json!({"diagram": diagram}))
}

/// «Historia o Wiki»: the review, the generated page or where it was published, under `result`.
fn story(params: &Value, input: &Out) -> Out {
    let result = match s(params, "storyOp") {
        "docGenerate" => json!({
            "content": "# Arquitectura del API\n\n…", "engine": "Claude Code", "model": "claude-sonnet", "version": "2.1.0",
            "elapsed_ms": 42000, "repos_read": 1, "docId": "doc-1a2b", "title": "Arquitectura del API",
        }),
        "docPublish" => json!({
            "path": "/Arquitectura del API", "url": "https://dev.azure.com/org/proyecto/_wiki/wikis/wiki/1", "updated": false,
            "etag": "W/\"1\"", "docId": "doc-1a2b",
        }),
        _ => {
            // `review` is tagged by its stage (`stories_cmd::WorkItemReview`); «Tareas con QA» gives tasks too.
            let review = match s(params, "reviewStage") {
                "stageDescription" => json!({"stage": "description", "description": "Como cliente…", "rationale": "…", "evidence": []}),
                "stageCriteria" => json!({"stage": "criteria", "criteria": []}),
                "stageTasks" | "stageTasksQa" => json!({"stage": "tasks", "tasks": []}),
                _ => json!({"stage": "analyze", "summary": "La historia es clara pero no se puede probar…", "invest": [], "findings": []}),
            };
            json!({"review": review, "engine": "Claude Code", "model": "claude-sonnet", "version": "2.1.0", "elapsed_ms": 18000, "repos_read": 0})
        }
    };
    Out::over(input, json!({"result": result}))
}

/// «Procesos y puertos».
fn process(params: &Value) -> Out {
    match s(params, "processOp") {
        // Who listens on it — or, when nobody does, `{port, free: true}`.
        "whoUsesPort" | "listPorts" => Out::item(json!({"port": 3000, "address": "127.0.0.1", "pid": 4242, "process": "node", "free": false})),
        "freePort" => Out::item(json!({"port": 3000, "freed": true, "killed": [{"pid": 4242, "process": "node"}]})),
        "listProcesses" => Out::item(json!({
            "pid": 4242, "name": "node", "cpu": 12.5, "memoryBytes": 157286400, "memory": "150 MB",
            "command": "node server.js", "startedAt": "2026-01-01T10:00:00+00:00",
        })),
        "killProcess" => Out::item(json!({"killed": [{"pid": 4242, "name": "node"}], "count": 1})),
        _ => Out::item(json!({
            "hostname": "mac.local", "os": "macOS 15.2", "cpus": 10, "cpuPercent": 18.4,
            "memoryTotal": 34359738368u64, "memoryUsed": 17179869184u64, "memoryPercent": 50.0, "uptimeSeconds": 86400,
            "load": [1.2, 1.5, 1.4],
            "disks": [{"mount": "/", "totalBytes": 994662584320u64, "availableBytes": 412316860416u64, "available": "384 GB", "usedPercent": 58.5}],
        })),
    }
}

/// «Servicio»: where the service ended up, its last lines, or the line it printed.
fn service(params: &Value) -> Out {
    match s(params, "action") {
        "readLog" => Out::item(json!({"text": "Listening on http://localhost:3000", "lines": 1})),
        "waitForLine" => Out::item(json!({"line": "Listening on http://localhost:3000", "groups": []})),
        _ => Out::item(json!({
            "service": "API", "id": "svc-1", "status": "ready", "alive": true, "pid": 4242, "ports": [3000],
            "error": null, "exitCode": null,
        })),
    }
}

#[cfg(test)]
mod tests {
    use super::super::of;
    use super::*;

    fn keys(out: &Out) -> Vec<String> {
        let mut keys: Vec<String> = out.sample.as_ref().and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default();
        keys.sort();
        keys
    }

    #[test]
    fn a_note_answers_by_operation() {
        let input = Out::item(json!({"pedido": 7}));
        let created = of("app.note", &json!({}), &input);
        assert!(created.closed);
        let sample = created.sample.unwrap();
        assert_eq!(sample["pedido"], json!(7), "creating writes into the item it got");
        assert_eq!(sample["note"]["id"], json!("note-1a2b"));
        assert!(sample["note"]["tags"].is_string(), "saved flows keep the stored shape");
        let tidy = of("app.note", &json!({"noteTidy": true}), &input).sample.unwrap();
        assert!(tidy["note"]["tags"].is_array() && tidy["note"].get("bookId").is_some());
        let read = of("app.note", &json!({"operation": "noteRead"}), &input).sample.unwrap();
        assert!(read["note"].get("content").is_some());
        let found = of("app.note", &json!({"operation": "noteSearch", "noteQuery": "x"}), &input);
        assert!(found.sample.as_ref().unwrap().get("pedido").is_none(), "a search gives the notes, not the item");
        assert!(found.sample.unwrap().get("snippet").is_some());
        let by_tag = of("app.note", &json!({"operation": "noteSearch", "noteTagFilter": "deploy"}), &input).sample.unwrap();
        assert!(by_tag.get("snippet").is_none());
    }

    #[test]
    fn a_fresh_note_node_gives_tidy_fields() {
        let fresh = Value::Object(crate::flows::params::fresh_values("app.note"));
        let sample = of("app.note", &fresh, &Out::open()).sample.unwrap();
        assert!(sample["note"]["tags"].is_array());
    }

    #[test]
    fn the_voice_and_the_vault_write_under_their_target() {
        let input = Out::item(json!({"texto": "hola"}));
        let said = of("app.say", &json!({}), &input).sample.unwrap();
        assert_eq!(said["texto"], json!("hola"));
        assert_eq!(said["speech"]["said"], json!(true));
        let queued = of("app.say", &json!({"sayWait": false, "target": "voz"}), &input).sample.unwrap();
        assert_eq!(queued["voz"]["queued"], json!(true));
        let secret = of("app.vault", &json!({}), &input).sample.unwrap();
        assert!(secret["secret"].is_string());
        let code = of("app.vault", &json!({"vaultValue": "vaultTotp", "target": "otp"}), &input).sample.unwrap();
        assert!(code["otp"].get("code").is_some());
    }

    #[test]
    fn a_terminal_is_read_or_listed() {
        assert_eq!(keys(&of("app.terminalOutput", &json!({}), &Out::open())), ["number", "running", "title"]);
        assert_eq!(keys(&of("app.terminalOutput", &json!({"terminalName": "tests"}), &Out::open())), ["lines", "running", "terminal", "text"]);
    }

    #[test]
    fn processes_services_and_collections_by_operation() {
        assert!(keys(&of("app.process", &json!({}), &Out::open())).contains(&"free".to_string()), "the default asks who uses a port");
        assert!(keys(&of("app.process", &json!({"processOp": "systemInfo"}), &Out::open())).contains(&"disks".to_string()));
        assert_eq!(keys(&of("code.service", &json!({"action": "waitForLine"}), &Out::open())), ["groups", "line"]);
        assert!(keys(&of("code.service", &json!({}), &Out::open())).contains(&"status".to_string()));
        let summary = of("app.apiCollection", &json!({"collectionOutput": "collectionSummary"}), &Out::open()).sample.unwrap();
        assert!(summary["results"][0].get("body").is_none());
        assert!(keys(&of("app.apiCollection", &json!({}), &Out::open())).contains(&"ok".to_string()));
    }

    #[test]
    fn stories_and_diagrams_answer_under_their_key() {
        let input = Out::item(json!({"id": 1}));
        let review = of("app.story", &json!({"reviewStage": "stageCriteria"}), &input).sample.unwrap();
        assert_eq!(review["result"]["review"]["stage"], json!("criteria"));
        assert_eq!(review["id"], json!(1));
        let published = of("app.story", &json!({"storyOp": "docPublish"}), &input).sample.unwrap();
        assert!(published["result"].get("url").is_some());
        let read = of("app.diagram", &json!({"diagramOp": "diagramRead"}), &input).sample.unwrap();
        assert!(read["diagram"].get("content").is_some());
        let saved = of("app.diagram", &json!({"diagramFormat": "fmtDrawio"}), &input).sample.unwrap();
        assert_eq!(saved["diagram"]["format"], json!("drawio"));
    }

    #[test]
    fn side_effects_pass_their_items_on_and_app_call_is_open() {
        let input = Out::item(json!({"a": 1}));
        for type_id in ["app.notify", "app.clipboard", "app.open", "app.terminal", "app.runData"] {
            assert_eq!(of(type_id, &json!({}), &input), input, "{type_id}");
        }
        assert_eq!(of("app.call", &json!({}), &input), Out::open());
    }
}
