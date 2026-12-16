//! What the code, infrastructure, file and data nodes give.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    #[allow(unused_variables)]
    let _ = (params, input);
    Some(match type_id {
        // ------------------------------------------------------------------ code and infrastructure
        "code.shell" | "code.python" | "code.node" | "code.command" | "code.script" => process(params),
        "code.k8s" => kubernetes(params),
        // Whatever the user's code returns: nothing about it is known before it runs.
        "code.js" => Out::open(),
        // A script whose output the node reads by its «Salida», like the process nodes.
        "code.osascript" | "code.docker" | "code.ssh" => process(params),
        "code.notebook" => notebook(params),
        "code.container" => container(params),
        "code.service" => service(params),

        // ------------------------------------------------------------------ data
        "data.sql" => sql(params),
        // A query's documents are the collection's: nothing is known of them before it runs.
        "data.mongo" => Out::open(),
        // A reply's columns depend on what the command answers (GET → value, HGETALL → field/value,
        // ZRANGE → member/score, a nil → rowsAffected/statement): known only once it has answered.
        "data.redis" => Out::open(),
        "data.database" => database(params, input),
        "data.dbml" => dbml(params),
        "data.schemaDiff" => schema_diff(params),
        "data.state" => state(params, input),
        "data.vars" => match s(params, "operation") {
            "set" | "delete" => input.clone(),
            _ => Out::over(input, at_path(target_or(params, "value"), json!("https://api.example.com"))),
        },
        "data.table" => table(params, input),
        "data.fake" => fake(params),
        "data.sheet" => match s(params, "operation") {
            "write" => Out::item(json!({"file": file_sample("pedidos.xlsx"), "rows": 42})),
            // The rows are the spreadsheet's: its header row names the keys (`column1`… without one).
            _ => Out::open(),
        },

        // ------------------------------------------------------------------ files
        "files.file" => file(params, input),
        "files.list" => match s(params, "listOutput") {
            "listSummary" => Out::item(json!({
                "folder": "/Users/ana/Descargas", "count": 12, "totalBytes": 482_133, "totalSize": "470.8 KB",
                "oldest": {"path": "/Users/ana/Descargas/viejo.csv", "modified": "2026-01-01T00:00:00Z"},
                "newest": {"path": "/Users/ana/Descargas/nuevo.csv", "modified": "2026-01-02T00:00:00Z"},
                "paths": ["/Users/ana/Descargas/nuevo.csv"],
            })),
            _ => Out::item(file_sample("reporte.csv")),
        },
        "files.move" => match s(params, "operation") {
            "trash" => Out::over(input, json!({"trashed": "/Users/ana/Descargas/reporte.csv"})),
            _ => Out::over(input, json!({"file": file_sample("reporte.csv")})),
        },
        "files.pdf" => match s(params, "operation") {
            "createPdf" => Out::item(json!({"path": "/Users/ana/Documentos/informe.pdf", "pages": 2, "bytes": 18_204})),
            _ => Out::item(json!({"path": "/Users/ana/Documentos/factura.pdf", "pages": 1, "text": "…"})),
        },
        "files.image" => image(params),
        "files.media" => media(params),
        "files.docx" => match s(params, "docxOp") {
            "docxFill" => Out::item(json!({"path": "/Users/ana/Documentos/salida.docx", "file": file_ref("salida.docx"), "replaced": 4})),
            "docxCreate" => Out::item(json!({"path": "/Users/ana/Documentos/salida.docx", "file": file_ref("salida.docx")})),
            _ => Out::item(json!({"path": "/Users/ana/Documentos/plantilla.docx", "text": "# Informe\n\n…", "paragraphs": 12})),
        },
        "files.ics" => match s(params, "icsOp") {
            "icsCreate" if s(params, "savePath").trim().is_empty() => Out::item(json!({"ics": "BEGIN:VCALENDAR\r\n…"})),
            "icsCreate" => Out::item(json!({"ics": "BEGIN:VCALENDAR\r\n…", "path": "/Users/ana/Documentos/evento.ics", "file": file_ref("evento.ics")})),
            _ => Out::item(json!({
                "uid": "evento-1@example.com", "summary": "Revisión del despliegue", "description": "", "location": "Sala 2",
                "start": "2026-10-05T09:30:00-03:00", "end": "2026-10-05T10:00:00-03:00", "allDay": false, "recurring": false,
                "status": "CONFIRMED", "url": null, "organizer": "yo@example.com",
            })),
        },
        "files.markdown" => {
            let mut out = json!({"path": "/Users/ana/Documentos/acta.docx", "format": "docx", "via": "anydoc", "characters": 1840, "markdown": "# Acta\n\n…"});
            if !s(params, "savePath").trim().is_empty() {
                out["savedTo"] = json!("/Users/ana/Documentos/acta.md");
                out["file"] = file_ref("acta.md");
            }
            Out::item(out)
        }

        _ => return None,
    })
}

/// `params[name]`, or `fallback` when it is blank — the field a node writes its value under.
fn target_or<'a>(params: &'a Value, fallback: &'a str) -> &'a str {
    match s(params, "target").trim() {
        "" => fallback,
        target => target,
    }
}

/// What `files::describe` says about a file.
fn file_sample(name: &str) -> Value {
    let extension = name.rsplit_once('.').map(|(_, e)| e).unwrap_or_default();
    json!({
        "path": format!("/Users/ana/Documentos/{name}"), "name": name, "folder": "/Users/ana/Documentos",
        "extension": extension, "size": 2048, "isDir": false, "modifiedAt": "2026-01-01T00:00:00Z",
    })
}

/// A file reference handed on (`binary::reference`): what a node that takes a file reads.
fn file_ref(name: &str) -> Value {
    json!({"$file": true, "path": format!("/Users/ana/Documentos/{name}"), "name": name, "mimeType": "application/octet-stream", "size": 2048})
}

/// «Contenedor», by its operation.
fn container(params: &Value) -> Out {
    let row = json!({
        "id": "4f2c1a9b8d7e6f5a", "shortId": "4f2c1a9b8d7e", "name": "api", "image": "api:1.4.2", "state": "running",
        "status": "Up 2 hours (healthy)", "health": "healthy", "exitCode": null,
        "ports": [{"hostIp": "0.0.0.0", "hostPort": 8080, "containerPort": 8080, "protocol": "tcp"}],
        "project": "shop", "service": "api", "created": "2026-01-01 10:00:00 -0300 -03", "labels": {}, "healthy": true,
    });
    match s(params, "containerOp") {
        "ctrStart" | "ctrStop" | "ctrRestart" | "ctrRemove" => Out::item(json!({"container": "api", "action": "restart", "ok": true})),
        "ctrLogs" => Out::item(json!({"container": "api", "logs": "…", "lines": 200})),
        "ctrExec" => Out::item(json!({"container": "api", "exitCode": 0, "stdout": "…", "stderr": ""})),
        "ctrInspect" => Out::item(json!({
            "container": "api", "state": "running", "running": true, "healthy": true,
            "image": "api:1.4.2", "command": ["node", "server.js"], "entrypoint": null, "workingDir": "/app",
            "created": "2026-01-01T10:00:00Z", "startedAt": "2026-01-01T10:00:01Z", "finishedAt": "0001-01-01T00:00:00Z",
            "exitCode": 0, "oomKilled": false, "restartCount": 0, "restartPolicy": "unless-stopped", "health": "healthy",
            "healthLog": [{"exitCode": 0, "output": "ok", "end": "2026-01-01T10:05:00Z"}],
            "env": [{"name": "PORT", "value": "8080", "secret": false}],
            "mounts": [{"type": "volume", "source": "api-data", "destination": "/data", "readOnly": false}],
            "networks": [{"name": "shop_default", "ip": "172.18.0.3"}],
            "ports": [{"hostIp": "0.0.0.0", "hostPort": 8080, "containerPort": 8080, "protocol": "tcp"}],
            "labels": {}, "inspect": {},
        })),
        "ctrStats" => Out::item(json!({
            "cpu": "1.25%", "memory": "88MiB / 7.6GiB", "memoryPercent": "1.13%", "network": "1.2kB / 0B", "disk": "0B / 0B",
            "processes": "11", "container": "api",
        })),
        "ctrPull" => Out::item(json!({"image": "nginx:alpine", "output": "…"})),
        "ctrRun" if params.get("detach").and_then(Value::as_bool).unwrap_or(true) => Out::item(json!({"image": "nginx:alpine", "id": "4f2c1a9b8d7e6f5a", "name": "web"})),
        "ctrRun" => Out::item(json!({"image": "nginx:alpine", "stdout": "…", "stderr": "", "exitCode": 0})),
        "ctrHealth" => Out::item(json!({
            "scope": "shop", "status": "degraded", "healthy": false,
            "summary": "1 problema(s) en 3 contenedor(es): api (unhealthy).",
            "problemCount": 1,
            "problems": [{"name": "api", "state": "running", "status": "Up 2 hours (unhealthy)", "health": "unhealthy", "exitCode": null,
                          "severity": "critical", "reason": "Unhealthy", "image": "api:1.4.2", "project": "shop", "service": "api"}],
            "containers": {"total": 3, "running": 3, "unhealthy": 1, "stopped": 0},
        })),
        "composeUp" | "composeDown" | "composeRestart" => Out::item(json!({"action": "composeUp", "output": "…"})),
        "composeConfig" => Out::item(json!({
            "project": "shop", "services": ["api", "db"], "images": ["api:1.4.2", "postgres:16"],
            "yaml": "name: shop\nservices:\n  api:\n…", "config": {"name": "shop", "services": {"api": {"image": "api:1.4.2"}}},
        })),
        // The engine's own `compose ps --format json` rows: Docker Compose's keys (Name, Service, State,
        // Health, ExitCode, Publishers…), Podman's are its own — only these few are common enough to offer.
        "composePs" => Out { sample: Some(json!({"Name": "shop-api-1", "Service": "api", "State": "running", "Health": "healthy"})), closed: false },
        _ => Out::item(row),
    }
}

/// «Servicio»: where the service ended up, its log, or the line it printed.
fn service(params: &Value) -> Out {
    match s(params, "action") {
        "readLog" => Out::item(json!({"text": "…", "lines": 100})),
        "waitForLine" => Out::item(json!({"line": "listening on :8080", "groups": []})),
        _ => Out::item(json!({"service": "API", "id": "svc-1", "status": "ready", "alive": true, "pid": 4242, "ports": [8080], "error": null, "exitCode": null})),
    }
}

/// «Cuaderno»: what its cells said, and where the run was saved.
fn notebook(params: &Value) -> Out {
    let mut out = json!({"result": {}, "stdout": "…", "stderr": "", "displays": [], "cellsRun": 5});
    if matches!(s(params, "saveRun"), "overwrite" | "saveCopy") {
        out["saved"] = json!("/Users/ana/Notebooks/informe-ejecutado.ipynb");
    }
    Out::item(out)
}

/// The SQL words that begin a statement which answers with no rows of its own.
const WRITES: &[&str] = &["INSERT", "UPDATE", "DELETE", "MERGE", "CREATE", "ALTER", "DROP", "TRUNCATE", "GRANT", "REVOKE"];

/// Whether `sql` is one statement that writes and gives back no rows — so its item is the count it
/// touched. Anything else (a SELECT, `RETURNING`/`OUTPUT`, several statements, an expression) is not
/// known until it runs.
fn writes_only(sql: &str) -> bool {
    let text = sql.trim().trim_end_matches(';').trim();
    if text.starts_with('=') || text.contains("{{") || text.contains(';') || text.contains("--") || text.contains("/*") {
        return false;
    }
    let upper = text.to_ascii_uppercase();
    let words: Vec<&str> = upper.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').filter(|w| !w.is_empty()).collect();
    let Some(first) = words.first() else { return false };
    WRITES.contains(first) && !words.iter().any(|w| matches!(*w, "RETURNING" | "OUTPUT" | "SELECT" | "WITH"))
}

fn sql(params: &Value) -> Out {
    if writes_only(s(params, "queryText")) {
        Out::item(json!({"rowsAffected": 3, "statement": "UPDATE pedidos SET estado = $1 WHERE id = $2"}))
    } else {
        // The rows are the query's: its columns are known once it has run.
        Out::open()
    }
}

/// «Base de datos», by its operation.
fn database(params: &Value, input: &Out) -> Out {
    match s(params, "dbOp") {
        "dbCount" => Out::item(json!({"table": "pedidos", "count": 42})),
        "dbTables" => Out::item(json!({"name": "pedidos", "kind": "table", "schema": "public", "database": "tienda"})),
        "dbColumns" => Out::item(json!({"name": "id", "type": "integer", "nullable": false, "primaryKey": true, "default": null})),
        // The items go on as they came: what was written is what they said.
        "dbInsert" | "dbUpdate" | "dbUpsert" | "dbDelete" => input.clone(),
        // The rows are the table's: its columns are known once it has been read.
        _ => Out::open(),
    }
}

fn dbml(params: &Value) -> Out {
    let mut out = json!({"dbml": "Table pedidos {\n  id integer [pk]\n}", "tables": 12, "notes": null});
    match s(params, "saveTo") {
        "diagram" => {
            out["diagramId"] = json!("dgm-1");
            out["title"] = json!("Esquema de producción");
        }
        "dbmlFile" => out["path"] = json!("/Users/ana/esquemas/app.dbml"),
        _ => {}
    }
    Out::item(out)
}

fn schema_diff(params: &Value) -> Out {
    match s(params, "diffOutput") {
        "diffDdl" => Out::item(json!({"same": false, "ddl": "ALTER TABLE \"pedidos\" ADD COLUMN \"estado\" text;", "statements": 1})),
        "diffSummary" => Out::item(json!({"same": false, "changes": 3, "byKind": {"columnAdded": 2, "tableAdded": 1}, "ddl": "…"})),
        // One item per difference: `change` and `table` always, the rest by the kind of change
        // (column/type, from/to, nullable, primaryKey, references, columns).
        _ => Out { sample: Some(json!({"change": "columnAdded", "table": "pedidos", "column": "estado", "type": "text"})), closed: false },
    }
}

/// «Estado»: the value read or counted into the item, the digest's list, or the item as it came.
fn state(params: &Value, input: &Out) -> Out {
    match s(params, "operation") {
        "get" => Out::over(input, at_path(target_or(params, "value"), json!("1042"))),
        "increment" => Out::over(input, at_path(target_or(params, "value"), json!(3))),
        "takeAll" => {
            let mut out = Map::new();
            out.insert("count".into(), json!(2));
            if let Value::Object(fields) = at_path(target_or(params, "value"), json!([])) {
                out.extend(fields);
            }
            Out::item(Value::Object(out))
        }
        _ => input.clone(),
    }
}

/// «Tabla de datos», by its operation. A row is its fields plus `_key`, `_createdAt` and `_updatedAt`.
fn table(params: &Value, input: &Out) -> Out {
    let meta = json!({"_key": "c-1", "_createdAt": "2026-01-01T00:00:00Z", "_updatedAt": "2026-01-01T00:00:00Z"});
    let rows = Out { sample: Some(meta.clone()), closed: false };
    match s(params, "tableOp") {
        "tableDelete" => Out::item(json!({"_key": "c-1", "deleted": true})),
        "tableClear" => Out::item(json!({"table": "clientes", "cleared": 12})),
        // A row as the table keeps it: its fields are the table's, not known here.
        "tableGet" | "tableFind" | "tableList" => rows,
        op => {
            let whole_item = s(params, "rowData").trim() == "={{ $json }}";
            let mut fields = match (&input.sample, whole_item) {
                (Some(Value::Object(map)), true) => map.clone(),
                _ => Map::new(),
            };
            for key in ["_key", "_createdAt", "_updatedAt", "_created"] {
                fields.remove(key);
            }
            if let Value::Object(meta) = meta {
                fields.extend(meta);
            }
            if op == "tableInsertNew" {
                fields.insert("_created".into(), json!(true));
            }
            // Only an insert of the whole item is all the row has: an update or upsert merges into what
            // the row held, and «insert if new» may answer with the row that was there.
            let closed = op == "tableInsert" && whole_item && input.closed && input.sample.is_some();
            Out { sample: Some(Value::Object(fields)), closed }
        }
    }
}

/// A sample of each kind «Datos de prueba» makes (`nodes::textkit::fake_value`).
fn fake_sample(kind: &str) -> Value {
    match kind {
        "fullName" => json!("Ana Rojas"),
        "firstName" => json!("Ana"),
        "lastName" => json!("Rojas"),
        "email" => json!("ana.rojas12@example.cl"),
        "username" => json!("ana4821"),
        "phone" => json!("+56 9 1234 5678"),
        "rut" => json!("12.345.678-5"),
        "address" => json!("Av. Providencia 1234"),
        "city" => json!("Santiago"),
        "region" => json!("Metropolitana"),
        "country" => json!("Chile"),
        "company" => json!("Andes Software"),
        "jobTitle" => json!("Analista"),
        "uuid" => json!("6f9619ff-8b86-4011-b42d-00c04fc964ff"),
        "integer" | "price" => json!(4990),
        "decimal" => json!(1234.56),
        "boolean" => json!(true),
        "date" => json!("2026-01-15"),
        "datetime" => json!("2026-01-15T10:30:00Z"),
        "sentence" => json!("Una frase de ejemplo."),
        "paragraph" => json!("Una frase de ejemplo. Otra más."),
        "word" => json!("ejemplo"),
        "url" => json!("https://andes.example.com/ejemplo"),
        "ip" => json!("10.0.0.12"),
        "color" => json!("#3a7bd5"),
        "product" => json!("Teclado"),
        _ => Value::Null,
    }
}

fn fake(params: &Value) -> Out {
    let mut out = Map::new();
    for field in params.get("fakeFields").and_then(Value::as_array).into_iter().flatten() {
        let name = field.get("name").and_then(Value::as_str).unwrap_or_default().trim();
        let kind = field.get("kind").and_then(Value::as_str).unwrap_or_default();
        if !name.is_empty() && !kind.is_empty() {
            out.insert(name.to_string(), fake_sample(kind));
        }
    }
    Out::item(Value::Object(out))
}

/// «Archivo»: what was read, under its field, and the file — written into the item it got.
fn file(params: &Value, input: &Out) -> Out {
    match s(params, "operation") {
        "write" | "addToEnd" => Out::over(input, json!({"file": file_sample("notas.txt")})),
        _ => {
            let content = match s(params, "readAs") {
                "json" => json!({}),
                "lines" => json!(["…"]),
                "base64" => json!("aG9sYQ=="),
                _ => json!("…"),
            };
            let mut fields = match at_path(target_or(params, "content"), content) {
                Value::Object(map) => map,
                _ => Map::new(),
            };
            fields.insert("file".into(), file_sample("notas.txt"));
            Out::over(input, Value::Object(fields))
        }
    }
}

/// «Imagen», by its operation.
fn image(params: &Value) -> Out {
    let saved = json!({"path": "/Users/ana/Imágenes/salida.png", "width": 800, "height": 600, "bytes": 48_211});
    match s(params, "operation") {
        "qrRead" => Out::item(json!({"path": "/Users/ana/Imágenes/qr.png", "found": 1, "text": "https://example.com", "texts": ["https://example.com"]})),
        "imageInfo" => Out::item(json!({"path": "/Users/ana/Imágenes/foto.jpg", "width": 4032, "height": 3024, "format": "jpeg", "bytes": 2_481_337})),
        "stripMetadata" => Out::item(json!({"path": "/Users/ana/Imágenes/salida.jpg", "width": 4032, "height": 3024, "bytesRemoved": 12_044})),
        "imageCompare" => {
            let mut out = json!({
                "path": "/Users/ana/capturas/actual.png", "comparedWith": "/Users/ana/capturas/base.png", "same": false,
                "differentPixels": 1520, "totalPixels": 921_600, "differencePercent": 0.16, "sizeMismatch": false,
            });
            if !s(params, "savePath").trim().is_empty() {
                out["diffPath"] = json!("/Users/ana/capturas/diferencias.png");
            }
            Out::item(out)
        }
        _ => Out::item(saved),
    }
}

/// «Audio y video», by its operation: what ffprobe says, or the file ffmpeg wrote.
fn media(params: &Value) -> Out {
    let written = json!({"path": "/Users/ana/Música/salida.mp3", "file": file_ref("salida.mp3"), "size": 3_145_728});
    match s(params, "mediaOp") {
        "mediaInfo" => Out::item(json!({
            "path": "/Users/ana/Videos/reunion.mp4", "duration": 3605.2, "size": 524_288_000.0, "bitRate": 1_163_000.0,
            "format": "QuickTime / MOV",
            "streams": [{"type": "video", "codec": "h264", "width": 1920, "height": 1080, "sampleRate": null, "channels": null, "bitRate": 1_000_000.0}],
        })),
        "mediaSplit" => {
            let mut out = written;
            out["part"] = json!(1);
            out["parts"] = json!(4);
            Out::item(out)
        }
        "mediaCompress" => {
            let mut out = written;
            out["originalSize"] = json!(52_428_800);
            Out::item(out)
        }
        _ => Out::item(written),
    }
}

fn kube_row(kind: &str) -> Value {
    let mut row = json!({
        "kind": kind, "name": "api-7d9f8", "namespace": "default", "status": "Running", "tone": "ok", "ready": "1/1",
        "restarts": 0, "created": "2026-01-01T00:00:00Z", "extra": {}, "labels": {"app": "api"}, "healthy": true,
    });
    match kind {
        "pods" => {
            row["extra"] = json!({"node": "nodo-1", "ip": "10.0.0.12", "phase": "Running", "owner": "ReplicaSet/api-7d9f8",
                                  "containers": [{"name": "api", "image": "api:1.4.2", "ready": true, "restarts": 0, "state": "running"}]})
        }
        "deployments" | "statefulsets" => {
            row["name"] = json!("api");
            row["status"] = json!("Ready");
            row["ready"] = json!("2/2");
            row["extra"] = json!({"replicas": 2, "updated": 2, "available": 2, "images": ["api:1.4.2"], "selector": {"app": "api"}, "conditions": []});
        }
        "services" => {
            row["name"] = json!("api");
            row["status"] = json!("ClusterIP");
            row["extra"] = json!({"type": "ClusterIP", "clusterIP": "10.96.0.10", "externalIP": [], "ports": [], "selector": {"app": "api"}});
        }
        _ => {}
    }
    row
}

fn kubernetes(params: &Value) -> Out {
    let kind = match s(params, "k8sKind") {
        "" => "pods",
        kind => kind,
    };
    match s(params, "k8sOp") {
        "k8sHealth" => Out::item(json!({
            "namespace": "default", "context": "", "status": "degraded", "healthy": false,
            "summary": "1 problema(s) en «default»: pod api-7d9f8 (CrashLoopBackOff).",
            "problemCount": 1,
            "problems": [{"kind": "pod", "name": "api-7d9f8", "status": "CrashLoopBackOff", "ready": "0/1", "restarts": 7,
                          "severity": "critical", "reason": "CrashLoopBackOff", "owner": "ReplicaSet/api-7d9f8"}],
            "pods": {"total": 4, "ready": 3, "failing": 1},
            "workloads": {"total": 2, "ready": 1},
            "services": 2,
            "warnings": [{"reason": "BackOff", "object": "pod/api-7d9f8", "message": "Back-off restarting failed container", "count": 12, "at": "2026-01-01T00:00:00Z"}],
        })),
        "k8sGet" => Out::item(kube_row(kind)),
        "k8sDescribe" => Out::item(json!({"kind": kind, "name": "api", "describe": "Name: api\nNamespace: default\n…"})),
        "k8sYaml" => Out::item(json!({"kind": kind, "name": "api", "yaml": "apiVersion: apps/v1\nkind: Deployment\n…", "image": "api:1.4.2",
                                      "object": {"apiVersion": "apps/v1", "kind": "Deployment", "metadata": {"name": "api"}, "spec": {"replicas": 2}, "status": {}}})),
        "k8sLogs" => Out::item(json!({"pod": "api-7d9f8", "logs": "…", "lines": 200})),
        "k8sEvents" => Out::item(json!({"type": "Warning", "reason": "BackOff", "object": "pod/api-7d9f8", "message": "Back-off restarting failed container",
                                        "count": 12, "at": "2026-01-01T00:00:00Z", "namespace": "default"})),
        "k8sTop" if s(params, "topWhat") == "topNodes" => Out::item(json!({"name": "nodo-1", "cpu": "250m", "cpu%": "12%", "memory": "1024Mi", "memory%": "40%"})),
        "k8sTop" => Out::item(json!({"name": "api-7d9f8", "cpu": "12m", "memory": "88Mi"})),
        "k8sExec" => Out::item(json!({"pod": "api-7d9f8", "exitCode": 0, "stdout": "…", "stderr": ""})),
        "k8sScale" | "k8sRestart" | "k8sDelete" => Out::item(json!({"kind": kind, "name": "api", "action": "restart", "output": "…"})),
        "k8sRolloutStatus" => Out::item(json!({"kind": kind, "name": "api", "ready": true, "output": "…"})),
        "k8sApply" => Out::item(json!({"applied": [{"object": "deployment.apps/api", "result": "configured"}], "output": "…"})),
        _ => Out::open(),
    }
}

/// A process node's item, by its «Salida».
fn process(params: &Value) -> Out {
    match s(params, "output") {
        "text" => Out::item(json!({"stdout": "…", "stderr": "", "exitCode": 0})),
        "lines" => Out::item(json!({"line": "…"})),
        _ => Out::open(),
    }
}


#[cfg(test)]
mod tests {
    use super::super::of as out_of;
    use super::*;

    fn sample(type_id: &str, params: Value, input: &Out) -> Value {
        out_of(type_id, &params, input).sample.unwrap_or(Value::Null)
    }

    #[test]
    fn a_container_node_describes_each_operation() {
        let none = Out::open();
        let list = out_of("code.container", &json!({}), &none);
        assert!(list.closed);
        assert_eq!(list.sample.as_ref().unwrap()["state"], json!("running"), "the default operation lists containers");
        assert!(list.sample.unwrap().get("healthy").is_some());
        let health = sample("code.container", json!({"containerOp": "ctrHealth"}), &none);
        for key in ["healthy", "status", "summary", "problems", "problemCount", "containers"] {
            assert!(health.get(key).is_some(), "ctrHealth gives {key}");
        }
        let inspect = sample("code.container", json!({"containerOp": "ctrInspect"}), &none);
        assert!(inspect.get("env").is_some() && inspect.get("running").is_some() && inspect.get("inspect").is_some());
        let config = sample("code.container", json!({"containerOp": "composeConfig"}), &none);
        assert!(config.get("services").is_some() && config.get("config").is_some());
        let attached = sample("code.container", json!({"containerOp": "ctrRun", "detach": false}), &none);
        assert!(attached.get("stdout").is_some() && attached.get("id").is_none());
        assert!(!out_of("code.container", &json!({"containerOp": "composePs"}), &none).closed, "Compose's own rows are not all known");
    }

    #[test]
    fn a_sql_write_gives_its_count_and_a_read_is_open() {
        let none = Out::open();
        let update = out_of("data.sql", &json!({"queryText": "UPDATE pedidos SET estado = $1 WHERE id = $2"}), &none);
        assert!(update.closed && update.sample.unwrap().get("rowsAffected").is_some());
        for query in ["SELECT * FROM pedidos", "INSERT INTO t VALUES (1) RETURNING id", "DELETE FROM a; SELECT 1", "={{ $json.sql }}", "WITH x AS (SELECT 1) DELETE FROM t"] {
            assert_eq!(out_of("data.sql", &json!({"queryText": query}), &none), Out::open(), "{query}");
        }
    }

    #[test]
    fn writes_into_the_item_keep_what_came() {
        let input = Out::item(json!({"id": 7}));
        let read = sample("files.file", json!({"operation": "read", "target": "texto"}), &input);
        assert_eq!(read["id"], json!(7));
        assert!(read.get("texto").is_some() && read.get("file").is_some() && read.get("content").is_none());
        let moved = out_of("files.move", &json!({}), &input);
        assert!(moved.closed && moved.sample.as_ref().unwrap().get("file").is_some());
        let state = sample("data.state", json!({"operation": "increment", "target": "visitas"}), &input);
        assert_eq!(state, json!({"id": 7, "visitas": 3}));
        assert_eq!(out_of("data.state", &json!({"operation": "set"}), &input), input, "a write passes the item on");
        assert_eq!(out_of("data.database", &json!({"dbOp": "dbUpsert"}), &input), input);
        let digest = sample("data.state", json!({"operation": "takeAll", "target": "entradas"}), &input);
        assert_eq!(digest, json!({"count": 2, "entradas": []}));
    }

    #[test]
    fn a_flow_table_row_is_the_item_written_plus_its_key() {
        let input = Out::item(json!({"email": "a@b.cl"}));
        let inserted = out_of("data.table", &json!({"tableOp": "tableInsert"}), &input);
        assert!(inserted.closed);
        let row = inserted.sample.unwrap();
        assert_eq!(row["email"], json!("a@b.cl"));
        assert!(row.get("_key").is_some());
        let upserted = out_of("data.table", &json!({"tableOp": "tableUpsert"}), &input);
        assert!(!upserted.closed, "an upsert merges into what the row held");
        let got = out_of("data.table", &json!({"tableOp": "tableGet"}), &input);
        assert!(!got.closed && got.sample.unwrap().get("email").is_none());
    }

    #[test]
    fn fake_data_has_the_fields_it_was_told() {
        let out = out_of("data.fake", &json!({"fakeFields": [{"name": "cliente", "kind": "fullName"}, {"name": "monto", "kind": "price"}]}), &Out::open());
        assert!(out.closed);
        assert_eq!(out.sample.unwrap().as_object().unwrap().keys().collect::<Vec<_>>(), ["cliente", "monto"]);
    }

    #[test]
    fn optional_keys_appear_only_when_asked_for() {
        let none = Out::open();
        assert!(sample("files.markdown", json!({}), &none).get("savedTo").is_none());
        assert!(sample("files.markdown", json!({"savePath": "~/a.md"}), &none).get("savedTo").is_some());
        assert!(sample("code.notebook", json!({}), &none).get("saved").is_none());
        assert!(sample("code.notebook", json!({"saveRun": "overwrite"}), &none).get("saved").is_some());
        assert!(sample("data.dbml", json!({}), &none).get("diagramId").is_some(), "a diagram by default");
        assert!(sample("data.dbml", json!({"saveTo": "dbmlFile"}), &none).get("path").is_some());
        assert!(sample("files.image", json!({"operation": "imageCompare"}), &none).get("diffPath").is_none());
        assert!(sample("code.service", json!({"action": "waitForLine"}), &none).get("line").is_some());
        assert_eq!(sample("files.list", json!({}), &none)["isDir"], json!(false));
    }
}
