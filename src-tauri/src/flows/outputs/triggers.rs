//! What the triggers give: the item a run starts with.
//!
//! Read from the code that builds each item (`flows::triggers::*`, `flows::mail`, `nodes::feed`,
//! the app events raised across the app). Where the item depends on what the trigger listens for —
//! an event, a broker, a platform — the sample follows the parameter; where the trigger may give
//! several kinds of item at once (Kubernetes events, right-click places) it is their union.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

const AT: &str = "2026-01-01T09:00:00Z";

/// `extra`'s keys added to `base` (both objects).
fn with(mut base: Value, extra: Value) -> Value {
    if let (Some(into), Value::Object(fields)) = (base.as_object_mut(), extra) {
        into.extend(fields);
    }
    base
}

/// The strings of a list parameter (a multi-select).
fn chosen<'a>(params: &'a Value, key: &str) -> Vec<&'a str> {
    params.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect()
}

/// What a form-like trigger's fields give, typed (`flows::form::sample`).
fn form_fields(params: &Value) -> Value {
    crate::flows::form::sample(&crate::flows::form::fields_of(params))
}

/// A pull request as `ado::PullRequestSummary` serialises it (snake_case), as the PR trigger and the
/// right-click entry hand it on.
fn pull_request() -> Value {
    json!({
        "id": 42,
        "title": "Valida los pedidos antes de guardarlos",
        "description": "Agrega la validación del formulario de pedidos.",
        "status": "open",
        "source_branch": "feature/validacion",
        "target_branch": "main",
        "author": "Ana Pérez",
        "created_at": AT,
        "url": "https://git.example.com/org/app/pull/42",
        "provider": "github",
    })
}

/// «Evento de CodeFlow»: the payload each event is raised with, plus `event` and `at`.
fn app_event(event: &str) -> Value {
    let payload = match event {
        "appStart" => json!({"version": "3.0.20"}),
        // Fired by the services poller (`triggers::poll::spawn_services`).
        "serviceReady" | "serviceFailed" | "serviceStopped" => json!({
            "service": "api",
            "id": "svc-1",
            "status": match event { "serviceReady" => "ready", "serviceFailed" => "failed", _ => "stopped" },
            "ports": [3000],
            "error": null,
        }),
        "gitCommitted" => json!({"repoPath": "/ruta/al/repo", "oid": "3f2c9a1d", "message": "Corrige el cálculo del total", "branch": "main"}),
        "gitPushed" => json!({"repoPath": "/ruta/al/repo", "branch": "main", "force": false}),
        "branchSwitched" => json!({"repoPath": "/ruta/al/repo", "branch": "feature/login"}),
        "terminalExited" => json!({"sessionId": "term-1", "owner": "workspace", "code": 0, "seconds": 120}),
        // Raised by the window (`chainStore`).
        "agentChainFinished" => json!({"chainId": "chain-1", "title": "Implementar el login", "status": "done", "projectId": "proj-1"}),
        "reviewerPassed" | "reviewerFailed" => json!({
            "projectId": "proj-1",
            "runId": "run-1",
            "status": if event == "reviewerPassed" { "passed" } else { "failed" },
            "gate": "passed",
        }),
        // A pull request of a repository (`projectId`, `prId`) or one opened by its link (`url`).
        "prReviewFinished" => json!({"projectId": "proj-1", "prId": 42, "url": "https://git.example.com/org/app/pull/42", "level": "standard", "jobId": "job-1"}),
        "aiQuotaHigh" => json!({"provider": "claude", "plan": "pro", "kind": "session", "scope": "", "usedPercent": 85.0, "resetsAt": AT}),
        "aiQuotaReset" => json!({"provider": "claude", "plan": "pro", "kind": "session", "scope": "", "usedPercent": 2.0, "usedBefore": 91.0, "resetsAt": AT}),
        "noteSaved" => json!({"noteId": "note-1", "workspaceId": "ws-1", "title": "Notas de la reunión", "tags": ["publicar"], "content": "# Notas…", "updatedAt": AT}),
        "meetingReady" => json!({
            "meetingId": "meet-1",
            "noteId": "note-1",
            "workspaceId": "ws-1",
            "title": "Planificación semanal",
            "startedAt": AT,
            "durationMs": 1_800_000,
            "speakers": [{"name": "Ana", "minutes": 12, "isMe": true}],
            "lines": [{"at": "00:01", "speaker": "Ana", "text": "Empecemos."}],
            "transcript": "Ana: Empecemos.",
        }),
        _ => return json!({"event": event, "at": AT}),
    };
    with(payload, json!({"event": event, "at": AT}))
}

/// «Evento de Kubernetes»: one item per change, of the kinds the trigger waits for.
fn k8s_event(event: &str) -> Value {
    match event {
        "deployDegraded" => json!({"event": event, "kind": "deployment", "namespace": "default", "name": "api", "reason": "MinimumReplicasUnavailable", "available": 1, "replicas": 3}),
        "nodeNotReady" => json!({"event": event, "kind": "node", "name": "worker-1"}),
        "warningEvent" => json!({"event": event, "kind": "Pod", "namespace": "default", "name": "api-7d9f8-x2k4q", "reason": "BackOff", "message": "Back-off restarting failed container", "count": 3}),
        _ => json!({"event": event, "kind": "pod", "namespace": "default", "name": "api-7d9f8-x2k4q", "phase": "Running", "restarts": 3, "reason": "CrashLoopBackOff"}),
    }
}

/// «Desde el menú contextual»: what each place hands over (FileTree, EditorPane, GraphView, Sidebar).
fn context_place(place: &str) -> Value {
    match place {
        "placeSelection" => json!({
            "place": "selection",
            "text": "const total = items.reduce((a, b) => a + b, 0);",
            "path": "/ruta/al/repo/src/app.ts",
            "relativePath": "src/app.ts",
            "language": "typescript",
            "startLine": 10,
            "endLine": 12,
            "projectId": "proj-1",
            "repoPath": "/ruta/al/repo",
        }),
        "placeCommit" => json!({
            "place": "commit",
            "sha": "3f2c9a1d8e7b6c5a4f3e2d1c0b9a8f7e6d5c4b3a",
            "shortSha": "3f2c9a1",
            "summary": "Corrige el cálculo del total",
            "author": "Ana Pérez",
            "authorEmail": "ana@example.com",
            "date": AT,
            "repoPath": "/ruta/al/repo",
        }),
        "placePr" => json!({
            "place": "pr",
            "id": 42,
            "title": "Valida los pedidos antes de guardarlos",
            "status": "open",
            "sourceBranch": "feature/validacion",
            "targetBranch": "main",
            "author": "Ana Pérez",
            "url": "https://git.example.com/org/app/pull/42",
            "provider": "github",
            "projectId": "proj-1",
            "repoPath": "/ruta/al/repo",
        }),
        // A file or a folder; `paths` is the tree's whole selection.
        other => json!({
            "place": if other == "placeFolder" { "folder" } else { "file" },
            "path": "/ruta/al/repo/data/ventas.csv",
            "relativePath": "data/ventas.csv",
            "name": "ventas.csv",
            "repoPath": "/ruta/al/repo",
            "projectId": "proj-1",
            "paths": ["/ruta/al/repo/data/ventas.csv"],
        }),
    }
}

/// «Evento del sistema» (`triggers::watchers::system`).
fn system_event(event: &str) -> Value {
    let fields = match event {
        "networkChange" => json!({"online": true, "address": "192.168.1.20", "previous": "10.0.0.5"}),
        "powerPlugged" | "powerUnplugged" | "batteryLow" => json!({"percent": 18.0, "pluggedIn": event == "powerPlugged", "charging": event == "powerPlugged", "minutesLeft": 45}),
        "diskLow" => json!({"path": "/", "freeGb": 8.4, "belowGb": 10.0}),
        "screenLocked" | "screenUnlocked" => json!({"locked": event == "screenLocked"}),
        "wifiChanged" => json!({"network": "Oficina", "previous": "Casa", "connected": true}),
        "userIdle" => json!({"idleSeconds": 600}),
        "userBack" => json!({"awaySeconds": 1800}),
        _ => json!({"sleptSeconds": 3600}),
    };
    with(fields, json!({"event": event, "at": AT}))
}

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    #[allow(unused_variables)]
    let _ = (params, input);
    Some(match type_id {
        // ------------------------------------------------------------------ started by a person or a flow
        "trigger.manual" => Out::item(form_fields(params)),
        // The web form's answers, typed and limited to its fields, with when and where they came from
        // (`webhook::handle_form`); a run by hand gives the fields alone.
        "trigger.form" => Out::item(with(form_fields(params), json!({"submittedAt": AT, "form": "contacto"}))),
        // A tool's arguments are coerced to its fields: nothing else gets through (`mcp`).
        "trigger.tool" => Out::item(form_fields(params)),
        // With declared inputs the caller's items are coerced to them; without, they arrive as the
        // calling flow sent them, whatever they hold (`runs`, «Ejecutar flujo»).
        "trigger.subflow" => {
            let fields = crate::flows::form::fields_of(params);
            let sample = crate::flows::form::sample(&fields);
            Out { sample: Some(sample), closed: !fields.is_empty() }
        }
        "trigger.webhook" => Out::item(json!({"method": "POST", "path": "/hooks/pagos/alerta", "headers": {"content-type": "application/json"}, "query": {}, "body": {}, "receivedAt": AT})),
        "trigger.schedule" => Out::item(json!({"timestamp": AT, "scheduledFor": AT, "late": false})),
        "trigger.hotkey" => Out::item(json!({"accelerator": "CmdOrCtrl+Alt+F", "at": AT})),
        "trigger.phone" => Out::item(json!({"source": "phone", "text": "Publicar el reporte", "at": AT})),
        "trigger.link" => Out::item(json!({"source": "link", "name": "deploy", "input": {"env": "staging"}, "at": AT})),
        "trigger.chat" => Out::item(json!({
            "message": "¿Cómo va el despliegue?",
            "history": [{"role": "user", "content": "Hola"}, {"role": "assistant", "content": "Hola, ¿en qué te ayudo?"}],
            "conversationId": "conv-1",
            "at": AT,
        })),
        "trigger.context" => {
            let mut places = chosen(params, "contextPlaces");
            if places.is_empty() {
                places.push("placeFile");
            }
            let sample = places.iter().fold(json!({"at": AT}), |acc, place| with(acc, context_place(place)));
            Out::item(sample)
        }
        "trigger.error" => Out::item(json!({
            "flow": {"id": "flow-1", "name": "Sincronizar pedidos"},
            "execution": {"id": "run-1", "mode": "trigger", "error": "HTTP 500 de api.example.com", "errorNode": "Pedir pedidos", "startedAt": AT, "finishedAt": AT},
        })),
        "trigger.flowDone" => Out::item(json!({
            "flow": {"id": "flow-1", "name": "Sincronizar pedidos"},
            "execution": {
                "id": "run-1",
                "status": "success",
                "mode": "trigger",
                "error": "",
                "errorNode": "",
                "startedAt": AT,
                "finishedAt": AT,
                "durationMs": 4200,
                "customData": {},
            },
            "output": [],
        })),

        // ------------------------------------------------------------------ the app and this computer
        "trigger.app" => Out::item(app_event(s(params, "event"))),
        "trigger.file" => Out::item(json!({
            "event": "created",
            "path": "/ruta/entrada/ventas.csv",
            "name": "ventas.csv",
            "extension": "csv",
            "folder": "/ruta/entrada",
            "size": 2048,
            "modifiedAt": AT,
        })),
        "trigger.system" => Out::item(system_event(s(params, "systemEvent"))),
        "trigger.clipboard" => {
            let mut sample = json!({"text": "https://example.com/pedidos/42", "kind": "url", "length": 30, "groups": [], "at": AT});
            // A JSON copy carries it parsed; «Cualquier cosa» may be one.
            if matches!(s(params, "clipKind"), "clipJson" | "clipAny") {
                sample["json"] = json!({});
            }
            if s(params, "clipKind") == "clipJson" {
                sample["text"] = json!("{\"id\": 42}");
                sample["kind"] = json!("json");
            }
            Out::item(sample)
        }

        // ------------------------------------------------------------------ repositories
        "trigger.repo" => Out::item(match s(params, "event") {
            "branch" => json!({"project": "app", "projectId": "proj-1", "event": "branch", "from": "main", "to": "feature/login"}),
            "tag" => json!({"project": "app", "projectId": "proj-1", "event": "tag", "tag": "v1.4.0"}),
            _ => json!({
                "project": "app",
                "projectId": "proj-1",
                "event": "commit",
                "branch": "main",
                "before": "1a2b3c4d",
                "after": "3f2c9a1d",
                "commits": [{"sha": "3f2c9a1d", "summary": "Corrige el cálculo del total", "author": "Ana Pérez", "time": AT}],
            }),
        }),
        "trigger.pr" => {
            let event = s(params, "event");
            let extra = match event {
                "prUpdated" => json!({"headSha": "3f2c9a1d", "previousHeadSha": "1a2b3c4d"}),
                "prChecksFailed" | "prChecksPassed" => json!({
                    "checksPassing": event == "prChecksPassed",
                    "checksFailed": if event == "prChecksFailed" { 1 } else { 0 },
                    "checksPending": 0,
                    "headSha": "3f2c9a1d",
                    "checks": [],
                }),
                "prCommented" => json!({
                    "commentCount": 3,
                    "newComments": [{"author": "Bruno", "content": "¿Podemos agregar un test?", "at": AT, "threadId": 7, "file": "src/app.ts", "line": 12}],
                }),
                _ => json!({}),
            };
            Out::item(with(with(pull_request(), json!({"event": event, "projectId": "proj-1"})), extra))
        }
        // A pipeline run as `ci::PipelineRun` serialises it (snake_case).
        "trigger.pipeline" => Out::item(json!({
            "provider": "github",
            "id": "1234567",
            "number": 88,
            "name": "CI",
            "status": if s(params, "event") == "succeeded" { "success" } else { "failed" },
            "raw_status": "failure",
            "branch": "main",
            "commit_sha": "3f2c9a1d",
            "commit_title": "Corrige el cálculo del total",
            "actor": "ana",
            "event": "push",
            "created_at": AT,
            "started_at": AT,
            "finished_at": AT,
            "web_url": "https://git.example.com/org/app/actions/runs/1234567",
            "definition_path": ".github/workflows/ci.yml",
            "gated": false,
            "projectId": "proj-1",
        })),
        "trigger.github" => Out::item(match s(params, "event") {
            "issueComment" => json!({
                "event": "issueComment",
                "repository": "octo-org/app",
                "id": 9001,
                "body": "Lo reviso hoy.",
                "author": "bruno",
                "number": 17,
                "isPullRequest": false,
                "url": "https://github.com/octo-org/app/issues/17#issuecomment-9001",
                "createdAt": AT,
            }),
            "release" => json!({
                "event": "release",
                "repository": "octo-org/app",
                "tag": "v1.4.0",
                "name": "v1.4.0",
                "body": "Notas de la versión",
                "prerelease": false,
                "author": "ana",
                "url": "https://github.com/octo-org/app/releases/tag/v1.4.0",
                "publishedAt": AT,
                "assets": [{"name": "app.dmg", "size": 1024, "url": "https://github.com/octo-org/app/releases/download/v1.4.0/app.dmg"}],
            }),
            event => json!({
                "event": if event == "issueClosed" { "issueClosed" } else { "issueOpened" },
                "repository": "octo-org/app",
                "number": 17,
                "title": "El total no suma el envío",
                "body": "Pasos para reproducir…",
                "state": if event == "issueClosed" { "closed" } else { "open" },
                "author": "carla",
                "labels": ["bug"],
                "assignees": ["ana"],
                "url": "https://github.com/octo-org/app/issues/17",
                "createdAt": AT,
                "closedAt": if event == "issueClosed" { json!(AT) } else { Value::Null },
                "closedBy": if event == "issueClosed" { json!("ana") } else { Value::Null },
            }),
        }),
        "trigger.package" => Out::item(json!({
            "registry": s(params, "registry"),
            "package": "@tauri-apps/api",
            "version": "2.1.0",
            "published": AT,
            "url": "https://www.npmjs.com/package/@tauri-apps/api",
            "previous": "2.0.3",
        })),

        // ------------------------------------------------------------------ messages and mail
        "trigger.email" => Out::item(json!({
            "uid": 4312,
            "mailbox": "INBOX",
            "messageId": "<m1@example.com>",
            "from": "facturas@example.com",
            "fromName": "Facturación",
            "to": [{"name": "Equipo", "address": "equipo@example.com"}],
            "cc": [],
            "replyTo": "",
            "subject": "Factura de octubre",
            "date": AT,
            "text": "Adjuntamos la factura.",
            "html": "",
            "unread": true,
            "attachments": [{"name": "factura.pdf", "mimeType": "application/pdf", "size": 52_000, "path": "/ruta/adjuntos/factura.pdf"}],
        })),
        "trigger.bot" => {
            let base = json!({
                "chat": "123456789",
                "user": "987654321",
                "userName": "ana",
                "text": "/deploy staging",
                "messageId": "55",
                "at": AT,
                // The platform's own message, whatever it holds.
                "raw": {},
                "kind": "message",
            });
            Out::item(match s(params, "platform") {
                "botSlack" => with(base, json!({"platform": "slack", "chat": "C0123456", "threadTs": null, "responseUrl": ""})),
                "botDiscord" => with(base, json!({"platform": "discord", "guild": "112233445566"})),
                _ => with(base, json!({"platform": "telegram"})),
            })
        }
        "trigger.listen" => Out::item(match s(params, "transport") {
            "mqtt" => json!({"topic": "sensores/sala", "data": {"temperatura": 21.5}, "qos": 0, "retain": false, "at": AT}),
            "socketio" => json!({"event": "pedido", "data": {"id": 42}, "at": AT}),
            "sse" => json!({"event": "message", "data": {"id": 42}, "id": "evt-1", "at": AT}),
            // `binary` (and the bytes in base64) only for a binary frame.
            _ => json!({"data": {"id": 42}, "binary": false, "at": AT}),
        }),
        "trigger.queue" => Out::item(match s(params, "broker") {
            "kafka" => json!({"broker": "kafka", "topic": "pedidos", "partition": 0, "offset": 1042, "key": "pedido-42", "body": {"id": 42}, "timestamp": AT}),
            "sqs" => json!({"broker": "sqs", "queue": "https://sqs.us-east-1.amazonaws.com/123456789012/pedidos", "messageId": "msg-1", "body": {"id": 42}, "attributes": {}}),
            _ => json!({"broker": "rabbitmq", "queue": "pedidos", "body": {"id": 42}, "routingKey": "pedidos", "exchange": "", "redelivered": false}),
        }),
        "trigger.feed" => Out::item(json!({
            "id": "https://example.com/blog/nueva-version",
            "title": "Nueva versión disponible",
            "link": "https://example.com/blog/nueva-version",
            "published": AT,
            "updated": "",
            "summary": "Lo nuevo de este mes…",
            "author": "Equipo",
            "categories": ["novedades"],
            "enclosure": null,
            "feed": {"title": "Blog de ejemplo", "link": "https://example.com/blog", "format": "rss"},
        })),

        // ------------------------------------------------------------------ data and services
        "trigger.db" => match s(params, "dbEvent") {
            "pgNotify" | "redisChannel" => Out::item(json!({"channel": "pedidos_nuevos", "payload": {"id": 42}, "at": AT})),
            // A new row of the table: its columns, of which only the growing one is known here.
            _ => {
                let column = s(params, "watermark").trim();
                let column = if column.is_empty() { "id" } else { column };
                Out { sample: Some(json!({ column: 1043 })), closed: false }
            }
        },
        "trigger.remoteFile" => Out::item(json!({"event": "created", "name": "ventas.csv", "path": "/srv/entrada/ventas.csv", "size": 2048, "modifiedAt": AT, "host": "Servidor de archivos"})),
        "trigger.google" => match s(params, "googleEvent") {
            // A row of the sheet: its columns named by the header row, which only the sheet knows.
            "sheetsNewRow" => Out { sample: Some(json!({"rowNumber": 12})), closed: false },
            "gmailNew" => Out::item(json!({
                "id": "18c2f0a1b2c3d4e5",
                "threadId": "18c2f0a1b2c3d4e5",
                "from": "Facturación <facturas@example.com>",
                "to": "equipo@example.com",
                "subject": "Factura de octubre",
                "date": "Thu, 1 Jan 2026 09:00:00 +0000",
                "snippet": "Adjuntamos la factura…",
                "labels": ["INBOX", "UNREAD"],
                "link": "https://mail.google.com/mail/u/0/#all/18c2f0a1b2c3d4e5",
            })),
            // Drive's file, with exactly the fields the trigger asks for (`size` absent for Google Docs).
            "driveNew" => Out::item(json!({
                "id": "1AbCdEf",
                "name": "Informe mensual.pdf",
                "mimeType": "application/pdf",
                "createdTime": AT,
                "modifiedTime": AT,
                "webViewLink": "https://drive.google.com/file/d/1AbCdEf/view",
                "size": "52000",
                "owners": [{"displayName": "Ana Pérez", "emailAddress": "ana@example.com"}],
            })),
            _ => Out::item(json!({
                "id": "evt-1",
                "summary": "Planificación semanal",
                "start": AT,
                "end": AT,
                "location": "Sala 2",
                "meetLink": "https://meet.google.com/abc-defg-hij",
                "attendees": [{"email": "ana@example.com", "responseStatus": "accepted"}],
                "link": "https://www.google.com/calendar/event?eid=evt-1",
            })),
        },
        "trigger.microsoft" => match s(params, "msEvent") {
            // Graph's message with the fields the trigger selects; Graph may add `@odata` annotations.
            "outlookNew" => Out {
                sample: Some(json!({
                    "id": "AAMkAD…",
                    "subject": "Factura de octubre",
                    "from": {"emailAddress": {"name": "Facturación", "address": "facturas@example.com"}},
                    "toRecipients": [{"emailAddress": {"name": "Equipo", "address": "equipo@example.com"}}],
                    "receivedDateTime": AT,
                    "bodyPreview": "Adjuntamos la factura…",
                    "webLink": "https://outlook.office.com/owa/?ItemID=AAMkAD…",
                    "isRead": false,
                    "hasAttachments": true,
                    "conversationId": "AAQkAD…",
                })),
                closed: false,
            },
            // Graph's drive item with the selected fields (folders are left out).
            "onedriveNew" => Out {
                sample: Some(json!({
                    "id": "01ABCDEF",
                    "name": "Informe mensual.xlsx",
                    "size": 52_000,
                    "createdDateTime": AT,
                    "lastModifiedDateTime": AT,
                    "webUrl": "https://onedrive.live.com/…",
                    "file": {"mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"},
                    "parentReference": {"path": "/drive/root:/Documentos/Entrada"},
                })),
                closed: false,
            },
            // A row of the worksheet: its columns named by the header row, which only the workbook knows.
            "excelNewRow" => Out { sample: Some(json!({"rowNumber": 12})), closed: false },
            _ => Out::item(json!({
                "id": "AAMkAD…",
                "subject": "Planificación semanal",
                "start": AT,
                "end": "2026-01-01T09:30:00.0000000",
                "location": "Sala 2",
                "joinUrl": "https://teams.microsoft.com/l/meetup-join/…",
                "organizer": {"name": "Ana Pérez", "address": "ana@example.com"},
                "attendees": [],
                "link": "https://outlook.office365.com/owa/?itemid=AAMkAD…",
            })),
        },
        // Each new (or changed) item of the service's list, as its API gives it, marked with `_change`;
        // the id field the trigger tells them apart by is the one key known for sure.
        "trigger.connector" => {
            let id = s(params, "idField").trim();
            let id = if id.is_empty() { "id" } else { id };
            Out { sample: Some(with(at_path(id, json!("123")), json!({"_change": "new"}))), closed: false }
        }

        // ------------------------------------------------------------------ infrastructure
        "trigger.container" => Out::item(json!({
            "event": "die",
            "container": "api",
            "id": "a1b2c3d4e5f6",
            "image": "example/api:1.4",
            "exitCode": 137,
            "composeProject": "api",
            "composeService": "web",
            "engine": s(params, "engineKind"),
            "at": AT,
        })),
        "trigger.k8s" => {
            let mut events = chosen(params, "k8sEvents");
            if events.is_empty() {
                events.push("podCrashLoop");
            }
            let first = k8s_event(events[0]);
            let union = events.iter().fold(json!({}), |acc, event| with(acc, k8s_event(event)));
            // The first event's values, every chosen event's keys; and where the cluster is.
            let sample = with(with(union, first), json!({"context": s(params, "kubeContext"), "at": AT}));
            Out::item(sample)
        }
        "trigger.logLine" => Out::item(json!({
            "line": "2026-01-01 09:00:00 ERROR E42 Timeout al conectar con la base",
            "groups": [],
            "context": [],
            "source": match s(params, "logSource") {
                "logContainer" => s(params, "container"),
                "logPod" => s(params, "k8sName"),
                _ => s(params, "logPath"),
            },
            "suppressedBefore": 0,
            "at": AT,
        })),

        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(out: &Out) -> Vec<String> {
        let mut keys: Vec<String> = out.sample.as_ref().and_then(Value::as_object).map(|m| m.keys().cloned().collect()).unwrap_or_default();
        keys.sort();
        keys
    }

    fn out(type_id: &str, params: Value) -> Out {
        super::super::of(type_id, &params, &Out::open())
    }

    #[test]
    fn an_app_event_carries_its_payload_and_when() {
        let commit = out("trigger.app", json!({"event": "gitCommitted"}));
        assert!(commit.closed);
        assert_eq!(keys(&commit), ["at", "branch", "event", "message", "oid", "repoPath"]);
        let start = out("trigger.app", json!({}));
        assert_eq!(keys(&start), ["at", "event", "version"], "the default event is the app starting");
        let service = out("trigger.app", json!({"event": "serviceFailed"}));
        assert_eq!(service.sample.unwrap()["status"], json!("failed"));
        let review = out("trigger.app", json!({"event": "prReviewFinished"}));
        assert!(keys(&review).contains(&"prId".to_string()) && keys(&review).contains(&"url".to_string()));
    }

    #[test]
    fn kubernetes_events_are_the_union_of_the_chosen_kinds() {
        let pods = out("trigger.k8s", json!({"k8sEvents": ["podCrashLoop"], "kubeContext": "orbstack"}));
        let sample = pods.sample.clone().unwrap();
        assert_eq!(sample["kind"], json!("pod"));
        assert_eq!(sample["context"], json!("orbstack"));
        assert!(sample.get("replicas").is_none());
        let mixed = out("trigger.k8s", json!({"k8sEvents": ["podFailed", "deployDegraded", "warningEvent"]}));
        let sample = mixed.sample.unwrap();
        assert_eq!(sample["event"], json!("podFailed"), "the first chosen event's values");
        assert!(sample.get("replicas").is_some() && sample.get("message").is_some() && sample.get("phase").is_some());
    }

    #[test]
    fn each_broker_platform_and_transport_has_its_own_item() {
        assert!(keys(&out("trigger.queue", json!({"broker": "kafka"}))).contains(&"offset".to_string()));
        assert!(keys(&out("trigger.queue", json!({"broker": "sqs"}))).contains(&"messageId".to_string()));
        assert!(keys(&out("trigger.queue", json!({}))).contains(&"routingKey".to_string()));
        assert!(keys(&out("trigger.bot", json!({"platform": "botSlack"}))).contains(&"responseUrl".to_string()));
        assert!(keys(&out("trigger.bot", json!({"platform": "botDiscord"}))).contains(&"guild".to_string()));
        assert_eq!(out("trigger.bot", json!({})).sample.unwrap()["platform"], json!("telegram"));
        assert!(keys(&out("trigger.listen", json!({"transport": "mqtt"}))).contains(&"topic".to_string()));
        assert!(keys(&out("trigger.listen", json!({"transport": "sse"}))).contains(&"id".to_string()));
    }

    #[test]
    fn pull_requests_add_what_their_event_looked_at() {
        let opened = out("trigger.pr", json!({}));
        assert!(opened.closed);
        assert!(keys(&opened).contains(&"source_branch".to_string()) && keys(&opened).contains(&"projectId".to_string()));
        assert!(!keys(&opened).contains(&"checks".to_string()));
        let failed = out("trigger.pr", json!({"event": "prChecksFailed"}));
        assert!(keys(&failed).contains(&"checks".to_string()) && keys(&failed).contains(&"checksFailed".to_string()));
        let commented = out("trigger.pr", json!({"event": "prCommented"}));
        assert!(keys(&commented).contains(&"newComments".to_string()));
        let tag = out("trigger.repo", json!({"event": "tag"}));
        assert_eq!(keys(&tag), ["event", "project", "projectId", "tag"]);
    }

    #[test]
    fn rows_and_service_lists_are_only_partly_known() {
        let row = out("trigger.db", json!({"dbEvent": "newRow", "watermark": "creado_en"}));
        assert!(!row.closed);
        assert_eq!(keys(&row), ["creado_en"]);
        let notify = out("trigger.db", json!({"dbEvent": "pgNotify"}));
        assert!(notify.closed && keys(&notify).contains(&"payload".to_string()));
        let sheet = out("trigger.google", json!({"googleEvent": "sheetsNewRow"}));
        assert!(!sheet.closed && keys(&sheet) == ["rowNumber"]);
        let connector = out("trigger.connector", json!({"idField": "key"}));
        assert!(!connector.closed && keys(&connector) == ["_change", "key"]);
        assert!(out("trigger.google", json!({"googleEvent": "gmailNew"})).closed);
        assert!(!out("trigger.microsoft", json!({})).closed, "Outlook's message may carry Graph's annotations");
    }

    #[test]
    fn the_desk_and_the_right_click_say_what_they_saw() {
        assert_eq!(keys(&out("trigger.system", json!({"systemEvent": "diskLow"}))), ["at", "belowGb", "event", "freeGb", "path"]);
        assert!(keys(&out("trigger.system", json!({"systemEvent": "batteryLow"}))).contains(&"percent".to_string()));
        let file = out("trigger.context", json!({}));
        assert!(keys(&file).contains(&"relativePath".to_string()));
        let both = out("trigger.context", json!({"contextPlaces": ["placeCommit", "placeSelection"]}));
        assert!(keys(&both).contains(&"sha".to_string()) && keys(&both).contains(&"startLine".to_string()));
        let json_copy = out("trigger.clipboard", json!({"clipKind": "clipJson"}));
        assert!(keys(&json_copy).contains(&"json".to_string()));
        assert!(!keys(&out("trigger.clipboard", json!({"clipKind": "clipUrl"}))).contains(&"json".to_string()));
    }

    #[test]
    fn form_like_triggers_give_their_fields() {
        let fields = json!({"fields": [{"name": "cliente", "label": "Cliente", "type": "text", "required": true}]});
        let form = out("trigger.form", fields.clone());
        assert!(form.closed);
        assert_eq!(keys(&form), ["cliente", "form", "submittedAt"]);
        assert!(out("trigger.subflow", fields.clone()).closed, "declared inputs are all a caller gets through");
        assert!(!out("trigger.subflow", json!({})).closed, "without inputs, whatever the caller sent");
        assert_eq!(keys(&out("trigger.tool", fields)), ["cliente"]);
    }
}
