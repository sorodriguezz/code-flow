//! «Mensajería»: looking inside a message broker — its topics and queues, the messages waiting in
//! them, who consumes and how far behind, where rejected messages end up — and publishing to it.
//!
//! Four brokers behind one shape. Kafka and Azure Event Hubs (through its Kafka endpoint) are read
//! with the Kafka protocol; RabbitMQ through its management API, which is the only place that
//! lists queues; NATS with a small client of its own protocol, and JetStream for what it stores.
//! Each answers with the same [`Channel`], [`Message`] and [`Group`], so the window is one.
//!
//! **Looking does not take.** A Kafka read moves no group's offset; a RabbitMQ peek hands every
//! message back to the queue (the broker marks it redelivered, which is said in the window); a
//! JetStream read is by sequence number, outside any consumer.
//!
//! A connection is saved like a database's: its address and options in the row, its password in
//! the keychain (`messaging-secret:<id>`), and a switch for what a model may do on it — nothing,
//! read, or read and publish with the person's yes each time.

pub mod kafka;
pub mod kafka_groups;
pub mod kafka_wire;
pub mod nats;
pub mod rabbit;
pub mod store;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Kafka,
    /// Azure Event Hubs, spoken to through its Kafka endpoint.
    EventHubs,
    RabbitMq,
    Nats,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Kafka => "kafka",
            Kind::EventHubs => "eventhubs",
            Kind::RabbitMq => "rabbitmq",
            Kind::Nats => "nats",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        match text {
            "kafka" => Some(Kind::Kafka),
            "eventhubs" => Some(Kind::EventHubs),
            "rabbitmq" => Some(Kind::RabbitMq),
            "nats" => Some(Kind::Nats),
            _ => None,
        }
    }
}

/// What a model may do on a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiAccess {
    None,
    Read,
    /// Read, and publish or purge with the person's yes each time.
    Write,
}

/// Where a broker is and how to sign in to it — everything but the password.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Spec {
    /// Kafka: `host:9092, host:9092`. Event Hubs: the namespace's `…servicebus.windows.net:9093`,
    /// or empty to read it off the connection string.
    pub brokers: String,
    /// RabbitMQ: the management API (`http://localhost:15672`). NATS: `nats://localhost:4222`.
    pub url: String,
    pub tls: bool,
    /// Kafka: `` (none), `plain`, `scramSha256`, `scramSha512`.
    pub sasl: String,
    pub user: String,
    /// RabbitMQ's virtual host; empty is `/`.
    pub vhost: String,
    /// `` (closed to models), `read`, `write`.
    pub ai_access: String,
}

impl Spec {
    pub fn access(&self) -> AiAccess {
        match self.ai_access.as_str() {
            "read" => AiAccess::Read,
            "write" => AiAccess::Write,
            _ => AiAccess::None,
        }
    }
}

/// A saved connection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub workspace_id: String,
    pub name: String,
    pub kind: Kind,
    pub spec: Spec,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// What a broker says about itself.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    /// `RabbitMQ 3.13.1`, `Kafka`, `NATS 2.10.14 · JetStream`.
    pub product: String,
    /// A few facts in the order they are shown: name and value.
    pub facts: Vec<(String, String)>,
    /// What this broker cannot be asked through this connection, said once.
    pub notes: Vec<String>,
}

/// A topic, a queue or a stream.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub name: String,
    /// `topic`, `queue`, `stream`.
    pub kind: &'static str,
    /// How many messages it holds, when the broker says.
    pub messages: Option<u64>,
    /// Delivered and not yet acknowledged (RabbitMQ).
    pub unacked: Option<u64>,
    pub consumers: Option<u64>,
    pub partitions: Option<u32>,
    /// It holds messages that were rejected somewhere else.
    pub dead_letter: bool,
    /// Where its own rejected messages go, when it says.
    pub dead_letter_to: Option<String>,
    /// `running`, `idle`, the subjects of a stream: one short line.
    pub detail: String,
}

/// One message, as it is shown.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    /// Its place in the channel: an offset, a sequence number, or its position in a peek.
    pub id: String,
    pub partition: Option<i32>,
    pub key: Option<String>,
    /// The routing key or the subject it was published with.
    pub route: Option<String>,
    pub body: String,
    /// The body is not text: it is shown as base64.
    pub binary: bool,
    /// The body was longer than what is shown.
    pub truncated: bool,
    pub size: usize,
    pub headers: Vec<(String, String)>,
    pub timestamp: Option<String>,
    pub redelivered: bool,
}

/// Who consumes a channel, and how far behind.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub name: String,
    /// Messages it has not been given yet.
    pub pending: Option<u64>,
    /// Given and not acknowledged.
    pub unacked: Option<u64>,
    pub redelivered: Option<u64>,
    pub detail: String,
}

/// Where to start reading.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum From {
    /// The last ones.
    Latest,
    Earliest,
    /// From this offset or sequence number on.
    At(i64),
}

impl From {
    pub fn parse(text: &str) -> From {
        match text.trim() {
            "earliest" => From::Earliest,
            "" | "latest" => From::Latest,
            other => other.parse().map(From::At).unwrap_or(From::Latest),
        }
    }
}

/// A message to publish.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Outgoing {
    /// The topic, the queue or the subject.
    pub channel: String,
    /// RabbitMQ: the exchange; empty publishes straight to the queue named by `channel`.
    pub exchange: String,
    pub partition: Option<i32>,
    pub key: String,
    pub body: String,
    pub headers: Vec<(String, String)>,
}

/// What publishing did.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Published {
    /// One line: `orders/0 · offset 42`, `routed`, `stored in ORDERS · seq 7`.
    pub detail: String,
    /// The broker took it but nothing keeps it or receives it: no queue bound, no stream on the subject.
    pub unrouted: bool,
}

/// How many messages one read shows.
pub const MAX_MESSAGES: usize = 200;
/// How much of one body is shown.
pub const MAX_BODY: usize = 64 * 1024;
/// How many channels one listing shows.
pub const MAX_CHANNELS: usize = 500;
pub const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

/// A body as it is shown: text when it is text, base64 when it is not, and cut where it is long.
pub fn shown(bytes: &[u8]) -> (String, bool, bool) {
    match std::str::from_utf8(bytes) {
        Ok(text) => {
            if text.len() <= MAX_BODY {
                return (text.to_string(), false, false);
            }
            let mut end = MAX_BODY;
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            (text[..end].to_string(), false, true)
        }
        Err(_) => {
            use base64::Engine;
            let cut = bytes.len() > MAX_BODY;
            (base64::engine::general_purpose::STANDARD.encode(&bytes[..bytes.len().min(MAX_BODY)]), true, cut)
        }
    }
}

/// Whether a name says «rejected messages end up here»: `orders.DLQ`, `payments-dead-letter`,
/// `invoice.dlt`. By its words, not by a substring — `handled` is not a dead-letter queue.
pub fn dead_letter_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if ["dead-letter", "dead_letter", "deadletter", "dead.letter"].iter().any(|mark| lower.contains(mark)) {
        return true;
    }
    lower.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| matches!(word, "dlq" | "dlt" | "dlx" | "dead" | "poison"))
}

/// The key a connection's password is kept under in the keychain.
pub fn secret_key(connection_id: &str) -> String {
    format!("messaging-secret:{connection_id}")
}

/// A TLS client configuration that trusts what the system trusts.
pub(crate) fn tls_config() -> Result<std::sync::Arc<rustls::ClientConfig>, String> {
    let mut roots = rustls::RootCertStore::empty();
    for certificate in rustls_native_certs::load_native_certs().certs {
        let _ = roots.add(certificate);
    }
    let config = rustls::ClientConfig::builder_with_provider(std::sync::Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|error| error.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(std::sync::Arc::new(config))
}

pub async fn overview(connection: &Connection, secret: &str) -> Result<Overview, String> {
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka::overview(connection, secret).await,
        Kind::RabbitMq => rabbit::overview(&connection.spec, secret).await,
        Kind::Nats => nats::overview(&connection.spec, secret).await,
    }
}

pub async fn channels(connection: &Connection, secret: &str) -> Result<Vec<Channel>, String> {
    let mut channels = match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka::channels(connection, secret).await,
        Kind::RabbitMq => rabbit::channels(&connection.spec, secret).await,
        Kind::Nats => nats::channels(&connection.spec, secret).await,
    }?;
    // What needs looking at first: the dead letters that hold something, then by name.
    channels.sort_by(|a, b| {
        let waiting = |c: &Channel| c.dead_letter && c.messages.unwrap_or(0) > 0;
        waiting(b).cmp(&waiting(a)).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    channels.truncate(MAX_CHANNELS);
    Ok(channels)
}

pub async fn messages(connection: &Connection, secret: &str, channel: &str, partition: Option<i32>, from: From, limit: usize) -> Result<Vec<Message>, String> {
    let limit = limit.clamp(1, MAX_MESSAGES);
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka::messages(connection, secret, channel, partition, from, limit).await,
        Kind::RabbitMq => rabbit::messages(&connection.spec, secret, channel, limit).await,
        Kind::Nats => nats::messages(&connection.spec, secret, channel, from, limit).await,
    }
}

pub async fn groups(connection: &Connection, secret: &str, channel: &str) -> Result<Vec<Group>, String> {
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka_groups::readers(connection, secret, channel).await,
        Kind::RabbitMq => rabbit::groups(&connection.spec, secret, channel).await,
        Kind::Nats => nats::groups(&connection.spec, secret, channel).await,
    }
}

const ONLY_KAFKA: &str = "Consumer groups are Kafka's (and Event Hubs' Kafka endpoint's): on this broker, who consumes a channel is listed from the channel";

/// Every consumer group of a Kafka cluster, with members and lag.
pub async fn consumer_groups(connection: &Connection, secret: &str) -> Result<kafka_groups::ConsumerGroups, String> {
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka_groups::all(connection, secret).await,
        Kind::RabbitMq | Kind::Nats => Err(ONLY_KAFKA.to_string()),
    }
}

/// One consumer group of a Kafka cluster, asked of its coordinator.
pub async fn consumer_group(connection: &Connection, secret: &str, group: &str) -> Result<kafka_groups::ConsumerGroups, String> {
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka_groups::one(connection, secret, group).await,
        Kind::RabbitMq | Kind::Nats => Err(ONLY_KAFKA.to_string()),
    }
}

pub async fn publish(connection: &Connection, secret: &str, message: &Outgoing) -> Result<Published, String> {
    if message.channel.trim().is_empty() && message.exchange.trim().is_empty() {
        return Err("Say where to publish: a topic, a queue or a subject".to_string());
    }
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => kafka::publish(connection, secret, message).await,
        Kind::RabbitMq => rabbit::publish(&connection.spec, secret, message).await,
        Kind::Nats => nats::publish(&connection.spec, secret, message).await,
    }
}

/// Empties a queue or a stream. Kafka has no such thing: its records leave by retention.
pub async fn purge(connection: &Connection, secret: &str, channel: &str) -> Result<(), String> {
    match connection.kind {
        Kind::Kafka | Kind::EventHubs => Err("A Kafka topic is not emptied: its records leave when their retention ends".to_string()),
        Kind::RabbitMq => rabbit::purge(&connection.spec, secret, channel).await,
        Kind::Nats => nats::purge(&connection.spec, secret, channel).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_letter_is_told_by_its_words() {
        for name in ["orders.DLQ", "payments-dead-letter", "invoice.dlt", "dead_letter_orders", "orders.dead", "x-dlx", "poison-queue", "ORDERS_DLQ"] {
            assert!(dead_letter_name(name), "{name}");
        }
        for name in ["orders", "handled", "deadline-reminders", "middleware", "adlq1"] {
            assert!(!dead_letter_name(name), "{name}");
        }
    }

    #[test]
    fn a_body_is_shown_as_text_or_as_base64_and_cut_where_long() {
        assert_eq!(shown(b"{\"a\":1}"), ("{\"a\":1}".to_string(), false, false));
        let (text, binary, cut) = shown(&[0xff, 0xfe, 0x00]);
        assert_eq!((text.as_str(), binary, cut), ("//4A", true, false));
        // Cut on a character, never inside one.
        let long = "é".repeat(MAX_BODY);
        let (text, binary, cut) = shown(long.as_bytes());
        assert!(!binary && cut && text.len() <= MAX_BODY && text.chars().all(|c| c == 'é'));
    }

    #[test]
    fn where_to_start_and_what_a_model_may_do_are_read_leniently() {
        assert_eq!(From::parse("earliest"), From::Earliest);
        assert_eq!(From::parse(""), From::Latest);
        assert_eq!(From::parse("42"), From::At(42));
        assert_eq!(From::parse("nonsense"), From::Latest);
        let spec = |access: &str| Spec { ai_access: access.into(), ..Default::default() };
        assert_eq!((spec("").access(), spec("read").access(), spec("write").access(), spec("admin").access()), (AiAccess::None, AiAccess::Read, AiAccess::Write, AiAccess::None));
        // What the window saves is what is read back, and a row from an older version still loads.
        let saved: Spec = serde_json::from_str(r#"{"brokers":"a:9092","aiAccess":"read","unknown":1}"#).unwrap();
        assert_eq!((saved.brokers.as_str(), saved.access()), ("a:9092", AiAccess::Read));
        assert_eq!((Kind::parse("eventhubs"), Kind::parse("sqs")), (Some(Kind::EventHubs), None));
    }
}
