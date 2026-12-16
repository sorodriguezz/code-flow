//! What the network and messaging nodes give.
//!
//! Each shape is read from the node's executor (`nodes::http`, `nodes::net`, `nodes::web`,
//! `nodes::utils`, `nodes::browser`, `nodes::queue`, `nodes::imap`, `nodes::google`,
//! `nodes::microsoft`, `nodes::remote`, `nodes::doors`, `nodes::feed`). What a remote service answers
//! is its own — an API's body, a gRPC message, a sheet's columns — and is not invented here; the
//! wrapper a node puts around it (a status, a file reference, a receipt) is.
//!
//! A key that only some items carry (`error` on a failed check, `errors` beside GraphQL data) is
//! declared too: reading it is not a mistake, so a closed item must list it.

#[allow(unused_imports)]
use serde_json::{json, Map, Value};

#[allow(unused_imports)]
use super::{answer_sample, at_path, s, schema_sample, typed_sample, usage, Out};

/// What a node of this family gives, or `None` for a type it does not own.
pub(super) fn of(type_id: &str, params: &Value, input: &Out) -> Option<Out> {
    Some(match type_id {
        "net.http" => http(params),
        // `{ result, elapsedMs }` (`app_ops::mcp_call`): the tool's answer — JSON when it is JSON,
        // its text otherwise — under `result`, which is the tool's own.
        "net.mcp" => Out::item(json!({"result": {}, "elapsedMs": 840})),
        "net.graphql" => graphql(params),
        // The server's reply message, one item per message of a stream (`{value}` for a bare one):
        // its fields are the service's, not something the node knows before it calls.
        "net.grpc" => Out::open(),
        "net.respond" => input.clone(),
        "net.soap" => Out::item(json!({"status": 200, "result": {}, "operation": "ObtenerCliente"})),
        "net.aws" => Out::item(json!({"status": 200, "body": {}})),
        "net.websocket" => Out::item(json!({"data": {}, "binary": false, "at": "2026-01-01T09:00:00Z"})),
        "net.socketio" => socketio(params),
        "net.sse" => Out::item(json!({"event": "message", "data": {}, "id": "42"})),
        "net.webPage" => web_page(params),
        "net.feed" => Out::item(json!({
            "id": "https://example.com/blog/1", "title": "Novedades de octubre", "link": "https://example.com/blog/1",
            "published": "2026-10-06T10:00:00+00:00", "updated": "", "summary": "…", "author": "Ana",
            "categories": ["producto"], "enclosure": null,
            "feed": {"title": "Blog", "link": "https://example.com", "format": "rss"},
        })),
        "net.check" => site_check(params),
        "net.search" => search(params),
        "net.browser" => browser(params),
        "net.wol" => Out::item(json!({"sent": true, "mac": "AA:BB:CC:DD:EE:FF", "broadcast": "255.255.255.255", "port": 9})),
        "net.email" => Out::item(json!({"sent": true, "to": ["equipo@example.com"], "subject": "Reporte diario", "response": "250 OK"})),
        "net.imap" => imap(params),
        "net.queue" => queue(params),
        "net.mqtt" => mqtt(params),
        // A connector's operation says where in the answer its result is (`result`, a path) but
        // not what that result holds: the items are the service's own entries (a Slack message, a
        // Jira issue…), so no key of them is known from the definition.
        "net.connector" => Out::open(),
        "net.google" => google(params, input),
        "net.microsoft" => microsoft(params, input),
        "net.download" => Out::item(json!({
            "file": local_file("/Users/ana/Descargas/reporte.pdf", "reporte.pdf", "pdf"),
            "url": "https://example.com/reporte.pdf", "status": 200, "contentType": "application/pdf",
        })),
        "net.transfer" | "net.storage" => remote_files(type_id, params),
        _ => return None,
    })
}

/// A file on this computer as `files::describe` gives it.
fn local_file(path: &str, name: &str, extension: &str) -> Value {
    let folder = path.rsplit_once('/').map(|(folder, _)| folder).unwrap_or_default();
    json!({"path": path, "name": name, "folder": folder, "extension": extension, "size": 48213, "isDir": false, "modifiedAt": "2026-01-01T09:00:00Z"})
}

/// A file the run keeps, as `binary::reference` gives it.
fn kept_file(name: &str, mime: &str) -> Value {
    json!({"$file": true, "path": format!("/ruta/de/la/ejecucion/{name}"), "name": name, "mimeType": mime, "size": 48213})
}

fn flag(params: &Value, key: &str) -> bool {
    params.get(key).and_then(Value::as_bool) == Some(true)
}

// ------------------------------------------------------------------------------------------ HTTP

fn http(params: &Value) -> Out {
    // Pages joined: the entries at `itemsField` of each page, which are the API's.
    if !matches!(s(params, "pagination"), "" | "none") {
        return Out::open();
    }
    if flag(params, "fullResponse") {
        return Out::item(json!({"statusCode": 200, "statusMessage": "OK", "headers": {"content-type": "application/json"}, "body": {}, "truncated": false}));
    }
    // Read as text, the body is `{ data }` — unless the server sends a file, which comes as
    // `{ binary, file, mimeType, size }` whatever was asked.
    if s(params, "response") == "text" {
        return Out { sample: Some(json!({"data": "…"})), closed: false };
    }
    // The body itself (each entry of a list its own item): the API's fields.
    Out::open()
}

fn graphql(params: &Value) -> Out {
    if s(params, "operation") == "introspect" {
        return Out::item(json!({
            "queryType": "Query", "mutationType": "Mutation", "subscriptionType": null,
            "types": [{"name": "Pedido", "kind": "OBJECT", "description": null, "fields": [{"name": "id", "type": "ID!"}]}],
        }));
    }
    // `data` is what the query asked for; `errors` comes beside it only when the server reported some.
    Out::item(json!({"data": {}, "errors": []}))
}

/// The acknowledgement (first, when it is waited for) and the events listened for.
fn socketio(params: &Value) -> Out {
    let ack = flag(params, "waitAck");
    let max = params.get("maxMessages").and_then(Value::as_f64).unwrap_or(0.0);
    let events = !s(params, "listen").trim().is_empty() || max > 0.0;
    match (ack, events) {
        (true, false) => Out::item(json!({"ack": []})),
        (true, true) => Out::item(json!({"ack": [], "event": "pedido:estado", "data": {}})),
        _ => Out::item(json!({"event": "pedido:estado", "data": {}})),
    }
}

fn mqtt(params: &Value) -> Out {
    if s(params, "operation") == "subscribe" {
        Out::item(json!({"topic": "sensores/temperatura", "data": {}, "qos": 0, "retain": false}))
    } else {
        Out::item(json!({"published": true, "topic": "sensores/temperatura", "qos": 0}))
    }
}

// --------------------------------------------------------------------------------------- the web

fn web_page(params: &Value) -> Out {
    match s(params, "mode") {
        // One key per rule, named as the rule says.
        "extract" => {
            let mut fields = Map::new();
            for rule in params.get("fieldsToExtract").and_then(Value::as_array).into_iter().flatten() {
                let name = rule.get("name").and_then(Value::as_str).unwrap_or_default().trim();
                let selector = rule.get("selector").and_then(Value::as_str).unwrap_or_default().trim();
                if name.is_empty() || selector.is_empty() {
                    continue;
                }
                let all = rule.get("all").and_then(Value::as_bool).unwrap_or(false);
                fields.insert(name.to_string(), if all { json!(["…"]) } else { json!("…") });
            }
            Out::item(Value::Object(fields))
        }
        "links" => Out::item(json!({"text": "Precios", "href": "https://example.com/precios"})),
        "pageText" => Out::item(json!({"title": "Blog", "url": "https://example.com/blog", "text": "…"})),
        _ => Out::item(json!({"title": "Blog", "url": "https://example.com/blog", "markdown": "# Blog\n…"})),
    }
}

/// One check's finding. `ok: false` with `error` is the item a failed check gives (it never fails
/// the node), so `error` is part of every shape.
fn site_check(params: &Value) -> Out {
    Out::item(match s(params, "check") {
        "tlsCheck" => json!({
            "target": "example.com", "port": 443, "ok": true, "trusted": true, "daysLeft": 64, "expiringSoon": false,
            "notBefore": "2026-01-01T00:00:00+00:00", "notAfter": "2026-03-31T23:59:59+00:00",
            "subject": "CN=example.com", "issuer": "CN=R11,O=Let's Encrypt,C=US", "error": null,
        }),
        "dnsCheck" => json!({"target": "example.com", "type": "A", "ok": true, "records": ["93.184.215.14"], "error": null}),
        "portCheck" => json!({"target": "example.com", "port": 443, "ok": true, "open": true, "latencyMs": 38, "error": null}),
        "pingCheck" => json!({"target": "example.com", "ok": true, "sent": 3, "received": 3, "lossPercent": 0.0, "averageMs": 21.4, "error": null}),
        "domainExpiry" => json!({
            "target": "example.com", "ok": true, "expires": "2027-08-13T04:00:00Z", "daysLeft": 240,
            "registered": "1995-08-14T04:00:00Z", "registrar": "RESERVED-Internet Assigned Numbers Authority", "error": null,
        }),
        "publicIp" => json!({"ok": true, "ip": "203.0.113.7", "source": "ipify", "error": null}),
        _ => json!({
            "target": "https://example.com", "ok": true, "status": 200, "latencyMs": 182,
            "finalUrl": "https://example.com/", "redirected": false, "error": null,
        }),
    })
}

/// One item per result. Each provider adds its own extra (`age`, `score`, `engine`, `date`); the
/// ones that write an answer of their own put it on every result.
fn search(params: &Value) -> Out {
    let mut item = json!({
        "title": "Resultado", "url": "https://example.com/articulo", "snippet": "…", "position": 1, "query": "…",
    });
    match s(params, "searchProvider") {
        "brave" => item["age"] = json!("2 days ago"),
        "tavily" => {
            item["score"] = json!(0.92);
            item["answer"] = json!("…");
        }
        "searxng" => item["engine"] = json!("duckduckgo"),
        "serper" => {
            item["date"] = json!("3 days ago");
            item["answer"] = json!("…");
        }
        _ => {}
    }
    if params.get("fetchPages").and_then(Value::as_f64).unwrap_or(0.0) > 0.0 {
        item["content"] = json!("# Artículo\n…");
    }
    Out::item(item)
}

fn browser(params: &Value) -> Out {
    let mut item = json!({"url": "https://example.com/", "title": "Example"});
    match s(params, "browserOp") {
        "browserPdf" => item["file"] = kept_file("pagina.pdf", "application/pdf"),
        "browserHtml" => item["html"] = json!("<html>…</html>"),
        "browserText" => {
            item["markdown"] = json!("# Example\n…");
            item["text"] = json!("…");
        }
        "browserRun" => {
            item["results"] = json!([]);
            item["markdown"] = json!("# Example\n…");
        }
        _ => item["file"] = kept_file("pagina.png", "image/png"),
    }
    Out::item(item)
}

// ----------------------------------------------------------------------------------- messaging

fn imap(params: &Value) -> Out {
    match s(params, "imapOp") {
        "imapMarkRead" => Out::item(json!({"uids": [42], "unread": false})),
        "imapMove" => Out::item(json!({"uids": [42], "movedTo": "Archivo/Facturas"})),
        // `mail::read`; a message that cannot be read is `{ uid, mailbox, unreadable, error }`.
        _ => Out::item(json!({
            "uid": 42, "mailbox": "INBOX", "messageId": "<m1@example.com>", "from": "facturas@example.com", "fromName": "Facturación",
            "to": ["equipo@example.com"], "cc": [], "replyTo": "", "subject": "Factura de octubre", "date": "2026-10-05T09:30:00-03:00",
            "text": "…", "html": "", "unread": true, "attachments": [{"name": "factura.pdf", "mimeType": "application/pdf", "size": 48213}],
            "unreadable": false, "error": null,
        })),
    }
}

fn queue(params: &Value) -> Out {
    let receive = s(params, "queueOp") == "queueReceive";
    Out::item(match (s(params, "broker"), receive) {
        ("kafka", true) => json!({
            "broker": "kafka", "topic": "pedidos", "partition": 0, "offset": 128, "key": "A-1001",
            "body": {}, "headers": {}, "timestamp": "2026-01-01T09:00:00+00:00",
        }),
        ("kafka", false) => json!({"broker": "kafka", "published": true, "topic": "pedidos", "partition": 0, "offset": 128}),
        ("sqs", true) => json!({
            "broker": "sqs", "messageId": "9f1c…", "body": {}, "attributes": {}, "system": {}, "receiptHandle": "AQEB…",
        }),
        ("sqs", false) => json!({"broker": "sqs", "published": true, "messageId": "9f1c…", "sequenceNumber": null}),
        (_, true) => json!({
            "broker": "rabbitmq", "queue": "pedidos", "body": {}, "routingKey": "pedidos", "exchange": "",
            "redelivered": false, "headers": {}, "remaining": 3,
        }),
        (_, false) => json!({"broker": "rabbitmq", "published": true, "exchange": "", "routingKey": "pedidos", "bytes": 182}),
    })
}

// ------------------------------------------------------------------------- Google and Microsoft

/// The row a sheet write hands on: the node's columns when it names any, else the item it got —
/// plus what the write says of it.
fn written_row(params: &Value, input: &Out, extra: Value) -> Out {
    let columns: Vec<String> = params
        .get("columns")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|row| row.get("name").and_then(Value::as_str))
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    if columns.is_empty() {
        return Out::over(input, extra);
    }
    let mut row = Map::new();
    for name in columns {
        row.insert(name, json!("…"));
    }
    if let Value::Object(extra) = extra {
        row.extend(extra);
    }
    Out::item(Value::Object(row))
}

fn google(params: &Value, input: &Out) -> Out {
    match s(params, "service") {
        "sheets" => match s(params, "sheetsOp") {
            "sheetsAppend" => written_row(params, input, json!({"_range": "Hoja1!A12:D12"})),
            "sheetsUpdate" => written_row(params, input, json!({"_row": 12, "_updated": true, "_appended": false})),
            // One item per row, keyed by the sheet's header (or A, B, C…): the sheet's own columns.
            _ => Out::open(),
        },
        "calendar" => Out::item(json!({
            "id": "abc123", "summary": "Revisión del despliegue", "description": null, "location": null,
            "start": "2026-10-05T09:30:00-03:00", "end": "2026-10-05T10:30:00-03:00", "allDay": false, "status": "confirmed",
            "organizer": "ana@example.com", "attendees": ["equipo@example.com"],
            "htmlLink": "https://www.google.com/calendar/event?eid=…", "meetLink": null,
        })),
        "drive" => {
            let mut file = json!({
                "id": "1AbC…", "name": "informe.pdf", "mimeType": "application/pdf", "size": 48213,
                "modifiedTime": "2026-01-01T09:00:00.000Z", "webViewLink": "https://drive.google.com/file/d/…/view", "parents": ["0AbC…"],
            });
            if s(params, "driveOp") == "driveDownload" {
                file["path"] = json!("/Users/ana/Descargas/informe.pdf");
            }
            Out::item(file)
        }
        _ => match s(params, "gmailOp") {
            "gmailSearch" | "gmailGet" => Out::item(json!({
                "id": "18c…", "threadId": "18c…", "from": "Facturación <facturas@example.com>", "to": "equipo@example.com", "cc": "",
                "subject": "Factura de octubre", "date": "Mon, 5 Oct 2026 09:30:00 -0300", "snippet": "…", "unread": true,
                "labelIds": ["INBOX", "UNREAD"], "text": "…", "html": "",
                "attachments": [{"name": "factura.pdf", "mimeType": "application/pdf", "size": 48213, "attachmentId": "ANGj…"}],
            })),
            "gmailMarkRead" => Out::item(json!({"id": "18c…", "threadId": "18c…", "labelIds": ["INBOX"], "unread": false})),
            _ => Out::item(json!({"sent": true, "id": "18c…", "threadId": "18c…", "labelIds": ["SENT"], "to": "equipo@example.com", "subject": "Reporte diario"})),
        },
    }
}

fn microsoft(params: &Value, input: &Out) -> Out {
    match s(params, "service") {
        "excel" => match s(params, "excelOp") {
            "excelAppend" => written_row(params, input, json!({"_row": 12})),
            "excelUpdate" => written_row(params, input, json!({"_row": 12, "_updated": true, "_appended": false})),
            // One item per row, keyed by the worksheet's header (or A, B, C…): its own columns.
            _ => Out::open(),
        },
        "calendar" => Out::item(json!({
            "id": "AAMk…", "summary": "Revisión del despliegue", "description": "…", "location": "Sala 2",
            "start": "2026-10-05T09:30:00.0000000", "end": "2026-10-05T10:30:00.0000000", "timeZone": "America/Santiago",
            "allDay": false, "status": "confirmed", "organizer": "ana@example.com", "attendees": ["equipo@example.com"],
            "htmlLink": "https://outlook.office365.com/owa/?itemid=…", "meetLink": null,
        })),
        "onedrive" => {
            let mut file = json!({
                "id": "01AB…", "name": "informe.pdf", "mimeType": "application/pdf", "size": 48213,
                "modifiedTime": "2026-01-01T09:00:00Z", "webViewLink": "https://onedrive.live.com/…", "parents": ["/Documentos/Informes"], "folder": false,
            });
            if s(params, "onedriveOp") == "driveDownload" {
                file["path"] = json!("/Users/ana/Descargas/informe.pdf");
            }
            Out::item(file)
        }
        _ => match s(params, "outlookOp") {
            "outlookSearch" | "outlookGet" => Out::item(json!({
                "id": "AAMk…", "threadId": "AAQk…", "from": "facturas@example.com", "fromName": "Facturación", "to": "equipo@example.com", "cc": "",
                "subject": "Factura de octubre", "date": "2026-10-05T12:30:00Z", "snippet": "…", "unread": true, "categories": [],
                "importance": "normal", "text": "…", "html": "", "webLink": "https://outlook.office365.com/owa/?ItemID=…",
                "attachments": [{"name": "factura.pdf", "mimeType": "application/pdf", "size": 48213, "attachmentId": "AAMk…"}],
            })),
            "outlookMarkRead" => Out::item(json!({"id": "AAMk…", "unread": false})),
            "outlookReply" | "outlookForward" => Out::item(json!({"id": "AAMk…", "sent": "reply"})),
            // A moved message has a new id, the one later nodes must use.
            "outlookMove" => Out::item(json!({"id": "AAMk…", "previousId": "AAMk…", "folder": "archive"})),
            _ => Out::item(json!({"sent": true, "to": "equipo@example.com", "subject": "Reporte diario"})),
        },
    }
}

// --------------------------------------------------------------------------------- remote files

fn remote_files(type_id: &str, params: &Value) -> Out {
    let storage = type_id == "net.storage";
    let remote = if storage { "mi-bucket/reportes/reporte.csv" } else { "/srv/exportes/reporte.csv" };
    let via = if storage { "S3" } else { "SFTP" };
    Out::item(match s(params, "operation") {
        "download" => json!({"file": local_file("/Users/ana/Descargas/reporte.csv", "reporte.csv", "csv"), "remotePath": remote, "via": via}),
        "upload" => json!({"uploaded": "/Users/ana/Descargas/reporte.csv", "remotePath": remote, "via": via}),
        "rename" => json!({"renamed": remote, "to": remote.replace("reporte.csv", "reporte-2026.csv")}),
        "delete" => json!({"deleted": remote}),
        "mkdir" => json!({"created": remote.trim_end_matches("/reporte.csv")}),
        // One item per entry of the folder.
        _ => json!({
            "name": "reporte.csv", "path": remote, "isDir": false, "size": 48213, "modifiedAt": "2026-01-01T09:00:00+00:00",
            "contentType": if storage { json!("text/csv") } else { Value::Null },
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(type_id: &str, params: Value) -> Value {
        super::super::of(type_id, &params, &Out::open()).sample.unwrap_or(Value::Null)
    }

    fn keys(value: &Value) -> Vec<String> {
        let mut keys: Vec<String> = value.as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default();
        keys.sort();
        keys
    }

    #[test]
    fn http_wraps_only_what_it_says() {
        let full = super::super::of("net.http", &json!({"fullResponse": true}), &Out::open());
        assert!(full.closed);
        assert_eq!(keys(&full.sample.unwrap()), ["body", "headers", "statusCode", "statusMessage", "truncated"]);
        // Pages are the API's entries, full response or not.
        assert_eq!(super::super::of("net.http", &json!({"fullResponse": true, "pagination": "cursor"}), &Out::open()), Out::open());
        let text = super::super::of("net.http", &json!({"response": "text"}), &Out::open());
        assert!(!text.closed && text.sample.unwrap().get("data").is_some());
        assert_eq!(super::super::of("net.http", &json!({}), &Out::open()), Out::open());
    }

    #[test]
    fn checks_say_what_each_one_finds() {
        let http = sample("net.check", json!({}));
        assert!(http.get("status").is_some() && http.get("latencyMs").is_some() && http.get("error").is_some());
        let tls = sample("net.check", json!({"check": "tlsCheck"}));
        assert!(tls.get("daysLeft").is_some() && tls.get("trusted").is_some());
        assert!(sample("net.check", json!({"check": "dnsCheck"})).get("records").is_some());
        assert!(sample("net.check", json!({"check": "publicIp"})).get("ip").is_some());
    }

    #[test]
    fn messaging_differs_by_broker_and_operation() {
        assert_eq!(sample("net.queue", json!({}))["published"], json!(true), "RabbitMQ publish is the default");
        let kafka = sample("net.queue", json!({"broker": "kafka", "queueOp": "queueReceive"}));
        assert!(kafka.get("offset").is_some() && kafka.get("body").is_some());
        let sqs = sample("net.queue", json!({"broker": "sqs", "queueOp": "queueReceive"}));
        assert!(sqs.get("receiptHandle").is_some());
        assert!(sample("net.mqtt", json!({"operation": "subscribe"})).get("data").is_some());
        assert!(sample("net.mqtt", json!({})).get("published").is_some());
        assert_eq!(keys(&sample("net.socketio", json!({"waitAck": true, "maxMessages": 0}))), ["ack"]);
        assert_eq!(keys(&sample("net.imap", json!({"imapOp": "imapMove"}))), ["movedTo", "uids"]);
        assert!(sample("net.imap", json!({})).get("subject").is_some());
    }

    #[test]
    fn sheet_writes_hand_on_the_row_they_wrote() {
        let input = Out::item(json!({"id": 7, "estado": "pagado"}));
        let over = super::super::of("net.google", &json!({"service": "sheets", "sheetsOp": "sheetsAppend"}), &input);
        assert!(over.closed);
        let row = over.sample.unwrap();
        assert_eq!(row["id"], json!(7));
        assert!(row.get("_range").is_some());
        let named = super::super::of("net.microsoft", &json!({"service": "excel", "excelOp": "excelUpdate", "columns": [{"name": "total", "value": "3"}]}), &input);
        assert_eq!(keys(&named.sample.unwrap()), ["_appended", "_row", "_updated", "total"]);
        assert_eq!(super::super::of("net.google", &json!({"service": "sheets"}), &input), Out::open(), "a read gives the sheet's columns");
    }

    #[test]
    fn google_and_microsoft_answer_per_operation() {
        assert_eq!(sample("net.google", json!({}))["sent"], json!(true), "Gmail send is the default");
        assert!(sample("net.google", json!({"service": "gmail", "gmailOp": "gmailSearch"})).get("labelIds").is_some());
        assert!(sample("net.google", json!({"service": "drive", "driveOp": "driveDownload"})).get("path").is_some());
        assert!(sample("net.google", json!({"service": "drive"})).get("path").is_none());
        assert!(sample("net.microsoft", json!({"service": "outlook", "outlookOp": "outlookMove"})).get("previousId").is_some());
        assert!(sample("net.microsoft", json!({"service": "calendar"})).get("timeZone").is_some());
    }

    #[test]
    fn pages_and_browsers_follow_their_mode() {
        let extract = sample("net.webPage", json!({"mode": "extract", "fieldsToExtract": [{"name": "precio", "selector": ".precio", "all": false}, {"name": "", "selector": "h1"}]}));
        assert_eq!(keys(&extract), ["precio"]);
        assert_eq!(keys(&sample("net.webPage", json!({"mode": "links"}))), ["href", "text"]);
        assert!(sample("net.webPage", json!({})).get("markdown").is_some());
        assert!(sample("net.browser", json!({}))["file"].get("$file").is_some());
        assert!(sample("net.browser", json!({"browserOp": "browserText"})).get("text").is_some());
        let tavily = sample("net.search", json!({"searchProvider": "tavily", "fetchPages": 2}));
        assert!(tavily.get("answer").is_some() && tavily.get("content").is_some());
        assert!(sample("net.search", json!({})).get("answer").is_none());
    }

    #[test]
    fn remote_files_say_what_was_done() {
        assert!(sample("net.transfer", json!({})).get("isDir").is_some(), "a listing is the default");
        assert!(sample("net.storage", json!({"operation": "download"}))["file"].get("path").is_some());
        assert_eq!(keys(&sample("net.storage", json!({"operation": "delete"}))), ["deleted"]);
    }

    #[test]
    fn respond_passes_its_items_on() {
        let input = Out::item(json!({"id": 1}));
        assert_eq!(super::super::of("net.respond", &json!({}), &input), input);
    }
}
