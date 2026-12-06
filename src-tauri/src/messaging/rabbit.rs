//! RabbitMQ, through its management API (the plugin on port 15672).
//!
//! AMQP itself cannot list what a broker holds — a client names the queue it wants — so an
//! explorer reads the management API: the queues of a virtual host with how many messages are
//! ready and how many are out unacknowledged, who consumes each, where each sends what it
//! rejects, a peek at the messages, and publishing.
//!
//! **A peek hands the messages back.** They are taken with `ack_requeue_true`, so they stay in the
//! queue in their place; the broker marks them «redelivered» from then on, which a consumer that
//! looks at that flag will see.

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};

use super::{dead_letter_name, Channel, Group, Message, Outgoing, Overview, Published, Spec, MAX_BODY, TIMEOUT};

fn enc(text: &str) -> String {
    utf8_percent_encode(text, NON_ALPHANUMERIC).to_string()
}

fn vhost(spec: &Spec) -> &str {
    if spec.vhost.trim().is_empty() {
        "/"
    } else {
        spec.vhost.trim()
    }
}

/// The management API's address for `path`, from what the connection says: `http://host:15672`,
/// with or without a trailing `/` or `/api`.
pub fn endpoint(spec: &Spec, path: &str) -> Result<String, String> {
    let raw = spec.url.trim();
    if raw.is_empty() {
        return Err("Write the management API's address, like http://localhost:15672".to_string());
    }
    let address = url::Url::parse(raw).map_err(|_| format!("\"{raw}\" is not an address"))?;
    if !matches!(address.scheme(), "http" | "https") {
        return Err("The management API is an http:// or https:// address (port 15672 by default), not the amqp:// one".to_string());
    }
    let base = raw.trim_end_matches('/').trim_end_matches("/api");
    Ok(format!("{base}/api/{}", path.trim_start_matches('/')))
}

async fn call(spec: &Spec, secret: &str, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value, String> {
    let address = endpoint(spec, path)?;
    let client = crate::http_clients::cached("messaging-rabbitmq", || reqwest::Client::builder().timeout(TIMEOUT))?;
    let user = if spec.user.is_empty() { "guest" } else { spec.user.as_str() };
    let mut request = client.request(method, &address).basic_auth(user, Some(secret));
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(|error| format!("Could not reach the management API: {}", crate::api::root_cause(&error).unwrap_or_else(|| error.to_string())))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let reason = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("reason").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
        return Err(match status.as_u16() {
            401 => "The broker refused the user or the password".to_string(),
            404 => format!("Not found: {}", if reason.is_empty() { path.to_string() } else { reason }),
            code => format!("The management API answered {code}{}", if reason.is_empty() { String::new() } else { format!(": {reason}") }),
        });
    }
    if text.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&text).map_err(|_| "The address did not answer like RabbitMQ's management API: is it the right port (15672)?".to_string())
}

fn count(value: &Value, key: &str) -> Option<u64> {
    value.get(key).and_then(Value::as_u64)
}

pub async fn overview(spec: &Spec, secret: &str) -> Result<Overview, String> {
    let answer = call(spec, secret, reqwest::Method::GET, "overview", None).await?;
    let text = |key: &str| answer.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let totals = answer.get("object_totals").cloned().unwrap_or(Value::Null);
    let mut facts = vec![("cluster".to_string(), text("cluster_name")), ("vhost".to_string(), vhost(spec).to_string())];
    for key in ["queues", "exchanges", "connections", "consumers"] {
        if let Some(n) = count(&totals, key) {
            facts.push((key.to_string(), n.to_string()));
        }
    }
    Ok(Overview { product: format!("RabbitMQ {}", text("rabbitmq_version")).trim().to_string(), facts, notes: Vec::new() })
}

/// The queues of the management API's answer, as channels. A queue is a dead-letter one by its
/// name, or because another queue of the list sends what it rejects to it by name.
pub fn queues(answer: &Value) -> Vec<Channel> {
    let list = answer.as_array().cloned().unwrap_or_default();
    let argument = |queue: &Value, key: &str| queue.pointer(&format!("/arguments/{key}")).and_then(Value::as_str).map(str::to_string);
    let targets: Vec<String> = list.iter().filter_map(|queue| argument(queue, "x-dead-letter-routing-key")).collect();
    list.iter()
        .filter_map(|queue| {
            let name = queue.get("name").and_then(Value::as_str)?.to_string();
            let exchange = argument(queue, "x-dead-letter-exchange");
            let key = argument(queue, "x-dead-letter-routing-key");
            let dead_letter_to = match (exchange, key) {
                // The default exchange has no name: the routing key is the queue.
                (Some(exchange), Some(key)) if exchange.is_empty() => Some(key),
                (Some(exchange), Some(key)) => Some(format!("{exchange} · {key}")),
                (Some(exchange), None) => Some(exchange),
                _ => None,
            };
            let kind = queue.get("type").and_then(Value::as_str).unwrap_or("classic");
            let state = queue.get("state").and_then(Value::as_str).unwrap_or_default();
            Some(Channel {
                dead_letter: dead_letter_name(&name) || targets.contains(&name),
                kind: "queue",
                messages: count(queue, "messages_ready").or_else(|| count(queue, "messages")),
                unacked: count(queue, "messages_unacknowledged"),
                consumers: count(queue, "consumers"),
                dead_letter_to,
                detail: [kind, state].iter().filter(|part| !part.is_empty()).cloned().collect::<Vec<_>>().join(" · "),
                name,
                ..Default::default()
            })
        })
        .collect()
}

pub async fn channels(spec: &Spec, secret: &str) -> Result<Vec<Channel>, String> {
    let answer = call(spec, secret, reqwest::Method::GET, &format!("queues/{}", enc(vhost(spec))), None).await?;
    Ok(queues(&answer))
}

/// The messages of a peek's answer.
pub fn peeked(answer: &Value) -> Vec<Message> {
    answer
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, message)| {
            let payload = message.get("payload").and_then(Value::as_str).unwrap_or_default();
            let size = count(message, "payload_bytes").unwrap_or(payload.len() as u64) as usize;
            let properties = message.get("properties").cloned().unwrap_or(Value::Null);
            let mut headers: Vec<(String, String)> = properties
                .get("headers")
                .and_then(Value::as_object)
                .map(|map| map.iter().map(|(name, value)| (name.clone(), value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string()))).collect())
                .unwrap_or_default();
            for key in ["content_type", "message_id", "correlation_id", "reply_to", "type", "app_id", "expiration"] {
                if let Some(value) = properties.get(key).and_then(Value::as_str).filter(|value| !value.is_empty()) {
                    headers.push((key.replace('_', "-"), value.to_string()));
                }
            }
            let timestamp = properties.get("timestamp").and_then(Value::as_i64).and_then(|seconds| chrono::DateTime::from_timestamp(seconds, 0)).map(|at| at.to_rfc3339());
            Message {
                // A queue has no offsets: the place in this peek, from the head.
                id: (index + 1).to_string(),
                route: message.get("routing_key").and_then(Value::as_str).map(str::to_string),
                body: payload.to_string(),
                binary: message.get("payload_encoding").and_then(Value::as_str) == Some("base64"),
                truncated: size > payload.len() && size > MAX_BODY,
                size,
                headers,
                timestamp,
                redelivered: message.get("redelivered").and_then(Value::as_bool).unwrap_or(false),
                ..Default::default()
            }
        })
        .collect()
}

pub async fn messages(spec: &Spec, secret: &str, queue: &str, limit: usize) -> Result<Vec<Message>, String> {
    let body = json!({ "count": limit, "ackmode": "ack_requeue_true", "encoding": "auto", "truncate": MAX_BODY });
    let answer = call(spec, secret, reqwest::Method::POST, &format!("queues/{}/{}/get", enc(vhost(spec)), enc(queue)), Some(body)).await?;
    Ok(peeked(&answer))
}

/// Who consumes a queue, from the queue's own detail.
pub fn consumers(answer: &Value) -> Vec<Group> {
    let ready = count(answer, "messages_ready");
    answer
        .get("consumer_details")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|consumer| {
            let text = |pointer: &str| consumer.pointer(pointer).and_then(Value::as_str).unwrap_or_default().to_string();
            let prefetch = consumer.get("prefetch_count").and_then(Value::as_u64).unwrap_or(0);
            let mut detail = vec![text("/channel_details/connection_name")];
            if prefetch > 0 {
                detail.push(format!("prefetch {prefetch}"));
            }
            if consumer.get("ack_required").and_then(Value::as_bool) == Some(false) {
                detail.push("no ack".to_string());
            }
            Group { name: text("/consumer_tag"), pending: ready, unacked: None, redelivered: None, detail: detail.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ") }
        })
        .collect()
}

pub async fn groups(spec: &Spec, secret: &str, queue: &str) -> Result<Vec<Group>, String> {
    let answer = call(spec, secret, reqwest::Method::GET, &format!("queues/{}/{}", enc(vhost(spec)), enc(queue)), None).await?;
    Ok(consumers(&answer))
}

pub async fn publish(spec: &Spec, secret: &str, message: &Outgoing) -> Result<Published, String> {
    // Straight to a queue is the default exchange, routed by the queue's name.
    let exchange = if message.exchange.trim().is_empty() { "amq.default" } else { message.exchange.trim() };
    let headers: serde_json::Map<String, Value> = message.headers.iter().filter(|(name, _)| !name.trim().is_empty()).map(|(name, value)| (name.trim().to_string(), json!(value))).collect();
    let body = json!({
        "properties": { "delivery_mode": 2, "headers": headers },
        "routing_key": message.channel.trim(),
        "payload": message.body,
        "payload_encoding": "string",
    });
    let answer = call(spec, secret, reqwest::Method::POST, &format!("exchanges/{}/{}/publish", enc(vhost(spec)), enc(exchange)), Some(body)).await?;
    let routed = answer.get("routed").and_then(Value::as_bool).unwrap_or(false);
    let place = if message.exchange.trim().is_empty() { message.channel.trim().to_string() } else { format!("{exchange} · {}", message.channel.trim()) };
    Ok(Published { detail: if routed { format!("{place} · routed") } else { format!("{place} · no queue took it") }, unrouted: !routed })
}

pub async fn purge(spec: &Spec, secret: &str, queue: &str) -> Result<(), String> {
    call(spec, secret, reqwest::Method::DELETE, &format!("queues/{}/{}/contents", enc(vhost(spec)), enc(queue)), None).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_management_api_is_found_however_the_address_was_written() {
        let spec = |url: &str| Spec { url: url.into(), ..Default::default() };
        for url in ["http://localhost:15672", "http://localhost:15672/", "http://localhost:15672/api", "http://localhost:15672/api/"] {
            assert_eq!(endpoint(&spec(url), "queues/%2F").unwrap(), "http://localhost:15672/api/queues/%2F", "{url}");
        }
        assert!(endpoint(&spec("amqp://localhost:5672"), "overview").unwrap_err().contains("15672"));
        assert!(endpoint(&spec(""), "overview").is_err());
        // A virtual host and a queue's name go in the path whatever they contain.
        assert_eq!(enc("/"), "%2F");
        assert_eq!(enc("orders.dead letter/1"), "orders%2Edead%20letter%2F1");
    }

    #[test]
    fn queues_say_what_waits_who_consumes_and_where_rejections_go() {
        let answer = json!([
            { "name": "orders", "type": "quorum", "state": "running", "messages": 7, "messages_ready": 5, "messages_unacknowledged": 2, "consumers": 3,
              "arguments": { "x-dead-letter-exchange": "", "x-dead-letter-routing-key": "orders.failed" } },
            { "name": "orders.failed", "state": "running", "messages_ready": 4, "messages_unacknowledged": 0, "consumers": 0, "arguments": {} },
            { "name": "payments.dlq", "messages_ready": 0, "arguments": { "x-dead-letter-exchange": "retry" } },
            { "nameless": true }
        ]);
        let list = queues(&answer);
        assert_eq!(list.len(), 3);
        assert_eq!((list[0].messages, list[0].unacked, list[0].consumers, list[0].dead_letter, list[0].dead_letter_to.as_deref(), list[0].detail.as_str()), (Some(5), Some(2), Some(3), false, Some("orders.failed"), "quorum · running"));
        // Named by no convention, but another queue sends its rejected messages here.
        assert!(list[1].dead_letter);
        assert_eq!((list[2].dead_letter, list[2].dead_letter_to.as_deref()), (true, Some("retry")));
    }

    #[test]
    fn a_peek_is_read_with_its_properties_and_who_consumes_from_the_queue() {
        let answer = json!([
            { "payload": "{\"id\":1}", "payload_bytes": 8, "payload_encoding": "string", "redelivered": true, "routing_key": "orders",
              "properties": { "headers": { "x-death": [{ "count": 2 }], "tenant": "acme" }, "content_type": "application/json", "timestamp": 1764892800 } },
            { "payload": "AAEC", "payload_bytes": 3, "payload_encoding": "base64", "redelivered": false, "routing_key": "orders", "properties": {} }
        ]);
        let list = peeked(&answer);
        assert_eq!((list[0].id.as_str(), list[0].route.as_deref(), list[0].redelivered, list[0].binary, list[0].size), ("1", Some("orders"), true, false, 8));
        assert!(list[0].headers.contains(&("tenant".into(), "acme".into())) && list[0].headers.contains(&("content-type".into(), "application/json".into())));
        assert!(list[0].headers.iter().any(|(name, value)| name == "x-death" && value.contains("\"count\":2")));
        assert_eq!(list[0].timestamp.as_deref(), Some("2025-12-05T00:00:00+00:00"));
        assert_eq!((list[1].id.as_str(), list[1].binary), ("2", true));

        let detail = json!({ "messages_ready": 9, "consumer_details": [
            { "consumer_tag": "worker-1", "prefetch_count": 10, "ack_required": true, "channel_details": { "connection_name": "10.0.0.5:51234 -> 10.0.0.2:5672" } },
            { "consumer_tag": "audit", "prefetch_count": 0, "ack_required": false, "channel_details": {} }
        ]});
        let who = consumers(&detail);
        assert_eq!((who[0].name.as_str(), who[0].pending, who[0].detail.as_str()), ("worker-1", Some(9), "10.0.0.5:51234 -> 10.0.0.2:5672 · prefetch 10"));
        assert_eq!(who[1].detail, "no ack");
    }

    /// Against a real broker: `CF_MSG_RABBIT=http://127.0.0.1:35672 cargo test --lib messaging::rabbit -- --ignored`.
    #[tokio::test]
    #[ignore = "needs RabbitMQ with the management plugin (CF_MSG_RABBIT)"]
    async fn live_a_queue_is_listed_peeked_published_to_and_emptied() {
        let Ok(url) = std::env::var("CF_MSG_RABBIT") else { return };
        let spec = Spec { url, user: "guest".into(), ..Default::default() };
        let secret = "guest";
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let (queue, dead) = (format!("cf.live.{tag}"), format!("cf.live.{tag}.failed"));
        let put = |name: String, arguments: Value| {
            let spec = spec.clone();
            async move { call(&spec, secret, reqwest::Method::PUT, &format!("queues/%2F/{}", enc(&name)), Some(json!({ "durable": true, "auto_delete": false, "arguments": arguments }))).await.unwrap() }
        };
        put(dead.clone(), json!({})).await;
        put(queue.clone(), json!({ "x-dead-letter-exchange": "", "x-dead-letter-routing-key": dead })).await;

        assert!(overview(&spec, secret).await.unwrap().product.starts_with("RabbitMQ "));
        for n in 1..=3 {
            let sent = Outgoing { channel: queue.clone(), body: format!("{{\"n\":{n}}}"), headers: vec![("tenant".into(), "acme".into())], ..Default::default() };
            let done = publish(&spec, secret, &sent).await.unwrap();
            assert!(!done.unrouted, "{}", done.detail);
        }
        // No queue of that name: the broker takes it and nothing keeps it.
        let lost = publish(&spec, secret, &Outgoing { channel: format!("cf.live.{tag}.nowhere"), body: "x".into(), ..Default::default() }).await.unwrap();
        assert!(lost.unrouted);

        // A peek leaves the messages where they were, and marks them.
        let first = messages(&spec, secret, &queue, 10).await.unwrap();
        assert_eq!(first.iter().map(|m| (m.id.as_str(), m.body.as_str(), m.redelivered)).collect::<Vec<_>>(), vec![("1", "{\"n\":1}", false), ("2", "{\"n\":2}", false), ("3", "{\"n\":3}", false)]);
        assert!(first[0].headers.contains(&("tenant".into(), "acme".into())));
        let again = messages(&spec, secret, &queue, 2).await.unwrap();
        assert_eq!(again.iter().map(|m| (m.body.as_str(), m.redelivered)).collect::<Vec<_>>(), vec![("{\"n\":1}", true), ("{\"n\":2}", true)]);

        // The listing's counts follow the broker's statistics, a few seconds behind.
        let mut mine = None;
        for _ in 0..12 {
            let listed = channels(&spec, secret).await.unwrap();
            mine = listed.iter().find(|c| c.name == queue).cloned();
            if mine.as_ref().and_then(|c| c.messages) == Some(3) {
                assert!(listed.iter().find(|c| c.name == dead).unwrap().dead_letter);
                break;
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
        let mine = mine.expect("the queue is listed");
        assert_eq!((mine.messages, mine.consumers, mine.dead_letter_to.as_deref()), (Some(3), Some(0), Some(dead.as_str())));
        assert!(groups(&spec, secret, &queue).await.unwrap().is_empty());

        purge(&spec, secret, &queue).await.unwrap();
        assert!(messages(&spec, secret, &queue, 10).await.unwrap().is_empty());
        assert!(messages(&spec, secret, "cf.live.no.such.queue", 1).await.unwrap_err().starts_with("Not found"));
        assert_eq!(overview(&spec, "wrong").await.unwrap_err(), "The broker refused the user or the password");
        for name in [&queue, &dead] {
            call(&spec, secret, reqwest::Method::DELETE, &format!("queues/%2F/{}", enc(name)), None).await.unwrap();
        }
    }
}
