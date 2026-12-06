//! Kafka, and Azure Event Hubs through its Kafka endpoint.
//!
//! Topics and their partitions, how many records each holds (latest offset − earliest), the
//! records themselves, and producing one. Reading is by offset on a partition, with no consumer
//! group — nothing a real consumer has is moved.
//!
//! **Consumer groups** — who reads and how far behind — are in [`super::kafka_groups`]: the client
//! in the tree (`rskafka`) speaks the part of the protocol that reads and writes partitions, not
//! the group coordinator's, so those requests are written by hand there.
//!
//! **Event Hubs** is this same code with what Azure fixes: TLS, SASL PLAIN, the user
//! `$ConnectionString` and the connection string as the password; the broker is the namespace on
//! port 9093, read off the connection string when it is not written.

use std::collections::BTreeMap;

use rskafka::client::partition::{Compression, OffsetAt, PartitionClient, UnknownTopicHandling};
use rskafka::client::{Client, ClientBuilder, Credentials, SaslConfig};
use rskafka::record::Record;

use super::{dead_letter_name, shown, Channel, Connection, From, Kind, Message, Outgoing, Overview, Published, TIMEOUT};

/// How many partitions one listing asks the offsets of: a cluster with thousands is still listed,
/// with the count of the first ones.
pub(super) const MAX_PARTITIONS_COUNTED: usize = 400;
/// How many partitions of one topic a read spans.
const MAX_PARTITIONS_READ: usize = 64;

/// `Endpoint=sb://name.servicebus.windows.net/;SharedAccessKeyName=…` → `name.servicebus.windows.net:9093`.
pub fn event_hubs_broker(connection_string: &str) -> Option<String> {
    connection_string.split(';').find_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        if !key.trim().eq_ignore_ascii_case("endpoint") {
            return None;
        }
        let host = value.trim().trim_start_matches("sb://").trim_start_matches("https://").trim_end_matches('/');
        let host = host.split(['/', ':']).next().unwrap_or(host);
        (!host.is_empty()).then(|| format!("{host}:9093"))
    })
}

/// The brokers to dial and how to sign in, as the connection's kind fixes them.
pub(super) fn dial(connection: &Connection, secret: &str) -> Result<(Vec<String>, bool, Option<SaslConfig>), String> {
    let spec = &connection.spec;
    let mut brokers: Vec<String> = spec.brokers.split([',', ' ', '\n']).map(|b| b.trim().to_string()).filter(|b| !b.is_empty()).collect();
    if connection.kind == Kind::EventHubs {
        if secret.trim().is_empty() {
            return Err("Event Hubs signs in with the namespace's connection string: paste it as the password".to_string());
        }
        if brokers.is_empty() {
            brokers = event_hubs_broker(secret).into_iter().collect();
        }
        if brokers.is_empty() {
            return Err("Write the namespace, like name.servicebus.windows.net:9093".to_string());
        }
        return Ok((brokers, true, Some(SaslConfig::Plain(Credentials::new("$ConnectionString".to_string(), secret.trim().to_string())))));
    }
    if brokers.is_empty() {
        return Err("Write the Kafka brokers, like localhost:9092".to_string());
    }
    let sasl = match spec.sasl.as_str() {
        "" | "none" => None,
        mechanism => {
            let login = Credentials::new(spec.user.clone(), secret.to_string());
            Some(match mechanism {
                "scramSha256" => SaslConfig::ScramSha256(login),
                "scramSha512" => SaslConfig::ScramSha512(login),
                _ => SaslConfig::Plain(login),
            })
        }
    };
    Ok((brokers, spec.tls, sasl))
}

pub(super) async fn connect(connection: &Connection, secret: &str) -> Result<Client, String> {
    let (brokers, tls, sasl) = dial(connection, secret)?;
    let shown = brokers.join(", ");
    let mut builder = ClientBuilder::new(brokers).client_id("codeflow");
    if tls {
        builder = builder.tls_config(super::tls_config()?);
    }
    if let Some(sasl) = sasl {
        builder = builder.sasl_config(sasl);
    }
    tokio::time::timeout(TIMEOUT, builder.build())
        .await
        .map_err(|_| format!("{shown} did not answer in {} s", TIMEOUT.as_secs()))?
        .map_err(|error| format!("Could not connect to {shown}: {error}"))
}

pub(super) async fn partition(client: &Client, topic: &str, partition: i32) -> Result<PartitionClient, String> {
    client.partition_client(topic.to_string(), partition, UnknownTopicHandling::Error).await.map_err(|error| format!("{topic}/{partition}: {error}"))
}

/// The first and the next offset of a partition.
async fn bounds(client: &PartitionClient) -> Result<(i64, i64), String> {
    let earliest = client.get_offset(OffsetAt::Earliest).await.map_err(|error| error.to_string())?;
    let latest = client.get_offset(OffsetAt::Latest).await.map_err(|error| error.to_string())?;
    Ok((earliest, latest))
}

pub async fn overview(connection: &Connection, secret: &str) -> Result<Overview, String> {
    let client = connect(connection, secret).await?;
    let topics = tokio::time::timeout(TIMEOUT, client.list_topics()).await.map_err(|_| "The broker did not list its topics in time".to_string())?.map_err(|error| error.to_string())?;
    let partitions: usize = topics.iter().map(|topic| topic.partitions.len()).sum();
    Ok(Overview {
        product: if connection.kind == Kind::EventHubs { "Azure Event Hubs".into() } else { "Kafka".into() },
        facts: vec![("topics".into(), topics.len().to_string()), ("partitions".into(), partitions.to_string())],
        notes: Vec::new(),
    })
}

pub async fn channels(connection: &Connection, secret: &str) -> Result<Vec<Channel>, String> {
    let client = connect(connection, secret).await?;
    let topics = tokio::time::timeout(TIMEOUT, client.list_topics()).await.map_err(|_| "The broker did not list its topics in time".to_string())?.map_err(|error| error.to_string())?;
    let mut budget = MAX_PARTITIONS_COUNTED;
    let mut out = Vec::new();
    for topic in topics {
        // Kafka's own bookkeeping (`__consumer_offsets`) is not something to browse.
        let internal = topic.name.starts_with("__");
        let mut total: Option<u64> = (!internal).then_some(0);
        if !internal {
            // Asked together: a topic with many partitions is one round trip's wait, not thirty.
            let asked = topic.partitions.iter().take(budget).map(|number| {
                let (client, name) = (&client, topic.name.as_str());
                async move { bounds(&partition(client, name, *number).await?).await }
            });
            let counted = topic.partitions.len().min(budget);
            budget -= counted;
            let answers = futures_util::future::join_all(asked).await;
            if counted < topic.partitions.len() || answers.iter().any(Result::is_err) {
                // Part of the answer would read as the whole count.
                total = None;
            } else {
                total = Some(answers.into_iter().flatten().map(|(earliest, latest)| (latest - earliest).max(0) as u64).sum());
            }
        }
        out.push(Channel {
            dead_letter: dead_letter_name(&topic.name),
            kind: "topic",
            messages: total,
            partitions: Some(topic.partitions.len() as u32),
            detail: if internal { "internal".into() } else { String::new() },
            name: topic.name,
            ..Default::default()
        });
    }
    Ok(out)
}

/// Where a read of `limit` records starts on a partition that holds `earliest..latest`.
pub fn start_of(from: From, earliest: i64, latest: i64, limit: usize) -> i64 {
    match from {
        From::Earliest => earliest,
        From::Latest => (latest - limit as i64).max(earliest),
        From::At(offset) => offset.clamp(earliest, latest),
    }
}

async fn read(client: &PartitionClient, topic: &str, number: i32, from: From, limit: usize) -> Result<Vec<Message>, String> {
    let (earliest, latest) = bounds(client).await?;
    let mut offset = start_of(from, earliest, latest, limit);
    let mut out = Vec::new();
    while out.len() < limit && offset < latest {
        let (records, high_watermark) = client.fetch_records(offset, 1..8_000_000, 1_000).await.map_err(|error| format!("Reading {topic}/{number} failed: {error}"))?;
        if records.is_empty() {
            break;
        }
        for record in records {
            // A batch starts where the broker stored it, which can be before what was asked for.
            if record.offset < offset {
                continue;
            }
            if out.len() >= limit {
                break;
            }
            offset = record.offset + 1;
            let value = record.record.value.as_deref().unwrap_or_default();
            let (body, binary, truncated) = shown(value);
            out.push(Message {
                id: record.offset.to_string(),
                partition: Some(number),
                key: record.record.key.as_deref().map(|key| String::from_utf8_lossy(key).into_owned()),
                body,
                binary,
                truncated,
                size: value.len(),
                headers: record.record.headers.iter().map(|(name, value)| (name.clone(), String::from_utf8_lossy(value).into_owned())).collect(),
                timestamp: Some(record.record.timestamp.to_rfc3339()),
                ..Default::default()
            });
        }
        if offset >= high_watermark {
            break;
        }
    }
    Ok(out)
}

pub async fn messages(connection: &Connection, secret: &str, topic: &str, only: Option<i32>, from: From, limit: usize) -> Result<Vec<Message>, String> {
    let client = connect(connection, secret).await?;
    let numbers: Vec<i32> = match only {
        Some(number) => vec![number],
        None => {
            let topics = client.list_topics().await.map_err(|error| error.to_string())?;
            let found = topics.into_iter().find(|candidate| candidate.name == topic).ok_or_else(|| format!("There is no topic named {topic}"))?;
            found.partitions.into_iter().take(MAX_PARTITIONS_READ).collect()
        }
    };
    let reads = numbers.iter().map(|number| {
        let client = &client;
        async move { read(&partition(client, topic, *number).await?, topic, *number, from, limit).await }
    });
    let mut out = Vec::new();
    for answer in tokio::time::timeout(TIMEOUT * 2, futures_util::future::join_all(reads)).await.map_err(|_| format!("Reading {topic} took too long"))? {
        out.extend(answer?);
    }
    // Across partitions there is no one order but time: the newest first when the last ones were
    // asked for, the oldest first otherwise.
    match from {
        From::Latest => out.sort_by(|a, b| b.timestamp.cmp(&a.timestamp).then_with(|| b.id.len().cmp(&a.id.len())).then_with(|| b.id.cmp(&a.id))),
        _ => out.sort_by(|a, b| a.timestamp.cmp(&b.timestamp)),
    }
    out.truncate(limit);
    Ok(out)
}

pub async fn publish(connection: &Connection, secret: &str, message: &Outgoing) -> Result<Published, String> {
    let topic = message.channel.trim();
    if topic.is_empty() {
        return Err("Write the topic".to_string());
    }
    let client = connect(connection, secret).await?;
    let number = message.partition.unwrap_or(0).max(0);
    let headers: BTreeMap<String, Vec<u8>> = message.headers.iter().filter(|(name, _)| !name.trim().is_empty()).map(|(name, value)| (name.trim().to_string(), value.clone().into_bytes())).collect();
    let record = Record { key: (!message.key.is_empty()).then(|| message.key.clone().into_bytes()), value: Some(message.body.clone().into_bytes()), headers, timestamp: rskafka::chrono::Utc::now() };
    let offsets = tokio::time::timeout(TIMEOUT, partition(&client, topic, number).await?.produce(vec![record], Compression::NoCompression))
        .await
        .map_err(|_| format!("{topic}/{number} did not take the record in time"))?
        .map_err(|error| format!("Publishing to {topic}/{number} failed: {error}"))?;
    Ok(Published { detail: format!("{topic}/{number} · offset {}", offsets.first().copied().unwrap_or_default()), unrouted: false })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messaging::Spec;

    fn connection(kind: Kind, spec: Spec) -> Connection {
        Connection { id: "c".into(), workspace_id: "w".into(), name: "c".into(), kind, spec, created_at: String::new(), updated_at: String::new() }
    }

    #[test]
    fn a_read_starts_where_it_was_asked_inside_what_the_partition_holds() {
        assert_eq!(start_of(From::Latest, 100, 150, 20), 130);
        // Fewer records than asked for: all of them.
        assert_eq!(start_of(From::Latest, 100, 110, 20), 100);
        assert_eq!(start_of(From::Earliest, 100, 150, 20), 100);
        assert_eq!(start_of(From::At(120), 100, 150, 20), 120);
        // An offset that retention already took, or one not written yet, is brought inside.
        assert_eq!(start_of(From::At(5), 100, 150, 20), 100);
        assert_eq!(start_of(From::At(900), 100, 150, 20), 150);
        assert_eq!(start_of(From::Latest, 0, 0, 20), 0);
    }

    #[test]
    fn event_hubs_is_kafka_with_what_azure_fixes() {
        let string = "Endpoint=sb://shop-events.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=abc=";
        assert_eq!(event_hubs_broker(string).as_deref(), Some("shop-events.servicebus.windows.net:9093"));
        assert_eq!(event_hubs_broker("SharedAccessKey=abc"), None);

        let (brokers, tls, sasl) = dial(&connection(Kind::EventHubs, Spec::default()), string).unwrap();
        assert_eq!((brokers, tls), (vec!["shop-events.servicebus.windows.net:9093".to_string()], true));
        assert!(matches!(sasl, Some(SaslConfig::Plain(_))));
        // A namespace that was written wins over the one in the string.
        let (brokers, _, _) = dial(&connection(Kind::EventHubs, Spec { brokers: "other.servicebus.windows.net:9093".into(), ..Default::default() }), string).unwrap();
        assert_eq!(brokers, vec!["other.servicebus.windows.net:9093".to_string()]);
        assert!(dial(&connection(Kind::EventHubs, Spec::default()), "").unwrap_err().contains("connection string"));
    }

    #[test]
    fn kafka_dials_what_the_connection_says() {
        let (brokers, tls, sasl) = dial(&connection(Kind::Kafka, Spec { brokers: "a:9092, b:9092\nc:9092".into(), ..Default::default() }), "").unwrap();
        assert_eq!((brokers.len(), tls, sasl.is_none()), (3, false, true));
        let (_, tls, sasl) = dial(&connection(Kind::Kafka, Spec { brokers: "a:9093".into(), tls: true, sasl: "scramSha512".into(), user: "app".into(), ..Default::default() }), "pw").unwrap();
        assert!(tls && matches!(sasl, Some(SaslConfig::ScramSha512(_))));
        assert!(dial(&connection(Kind::Kafka, Spec::default()), "").is_err());
    }

    /// Against a real broker: `CF_MSG_KAFKA=127.0.0.1:39092 cargo test --lib messaging::kafka -- --ignored`.
    #[tokio::test]
    #[ignore = "needs a Kafka broker (CF_MSG_KAFKA)"]
    async fn live_a_topic_is_listed_read_and_published_to() {
        let Ok(brokers) = std::env::var("CF_MSG_KAFKA") else { return };
        let connection = connection(Kind::Kafka, Spec { brokers, ..Default::default() });
        let topic = format!("cf-live-{}", uuid::Uuid::new_v4().simple());
        let client = connect(&connection, "").await.unwrap();
        client.controller_client().unwrap().create_topic(&topic, 2, 1, 5_000).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;

        for (partition, key, body) in [(0, "a", "{\"n\":1}"), (1, "b", "{\"n\":2}"), (0, "c", "{\"n\":3}")] {
            let sent = Outgoing { channel: topic.clone(), partition: Some(partition), key: key.into(), body: body.into(), headers: vec![("tenant".into(), "acme".into())], ..Default::default() };
            let done = publish(&connection, "", &sent).await.unwrap();
            assert!(done.detail.starts_with(&format!("{topic}/{partition} · offset")), "{}", done.detail);
        }

        let about = overview(&connection, "").await.unwrap();
        assert_eq!(about.product, "Kafka");
        let listed = channels(&connection, "").await.unwrap();
        let mine = listed.iter().find(|c| c.name == topic).expect("the topic is listed");
        assert_eq!((mine.kind, mine.messages, mine.partitions), ("topic", Some(3), Some(2)));

        // Across both partitions, the newest first.
        let last = messages(&connection, "", &topic, None, From::Latest, 10).await.unwrap();
        assert_eq!(last.len(), 3);
        assert_eq!((last[0].body.as_str(), last[0].key.as_deref(), last[0].partition), ("{\"n\":3}", Some("c"), Some(0)));
        assert_eq!(last[0].headers, vec![("tenant".to_string(), "acme".to_string())]);
        // One partition, from its start, and no more than asked.
        let first = messages(&connection, "", &topic, Some(0), From::Earliest, 1).await.unwrap();
        assert_eq!((first.len(), first[0].id.as_str(), first[0].body.as_str()), (1, "0", "{\"n\":1}"));
        let from_one = messages(&connection, "", &topic, Some(0), From::At(1), 10).await.unwrap();
        assert_eq!(from_one.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), vec!["1"]);
        assert!(messages(&connection, "", "cf-live-no-such-topic", None, From::Latest, 5).await.is_err());

        client.controller_client().unwrap().delete_topic(&topic, 5_000).await.unwrap();
    }
}
