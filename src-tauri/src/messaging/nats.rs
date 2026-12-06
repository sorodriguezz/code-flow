//! NATS, with a client of its own protocol.
//!
//! The protocol is lines of text over one socket (`CONNECT`, `PUB`, `SUB`, `MSG`), so what an
//! explorer needs fits here without a dependency: sign in, publish, and ask — a request is a
//! publish with a reply subject, which is how JetStream's whole API is spoken (`$JS.API.…`).
//!
//! **Plain NATS keeps nothing**: a message goes to whoever listens at that moment, so there is
//! nothing to browse. What is browsed is **JetStream** — its streams, the messages each stores
//! (read by sequence number, outside any consumer, so nothing is acknowledged or moved) and its
//! consumers with how far behind each is. A server without JetStream still takes a publish.

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

use super::{dead_letter_name, shown, Channel, From, Group, Message, Outgoing, Overview, Published, Spec, TIMEOUT};

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

const NO_RESPONDERS: &str = "nobody answers on that subject";
const NO_JETSTREAM: &str = "JetStream is not enabled on this server: plain NATS keeps no messages to browse";
/// The longest line or payload read: a server's INFO, a stored message.
const MAX_FRAME: usize = 16 * 1024 * 1024;
/// How many streams one listing asks for.
const MAX_STREAMS: usize = 256;

/// Where the server is: `nats://host:4222`, `tls://host`, or just `host:4222`.
pub fn address(raw: &str) -> Result<(String, u16, bool), String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("Write the server's address, like nats://localhost:4222".to_string());
    }
    let (scheme, rest) = raw.split_once("://").unwrap_or(("nats", raw));
    if !matches!(scheme, "nats" | "tls") {
        return Err(format!("\"{raw}\" is not a nats:// or tls:// address"));
    }
    // A user and password in the address are not read: they belong in the connection's fields.
    let rest = rest.rsplit('@').next().unwrap_or(rest).trim_end_matches('/');
    let (host, port) = match rest.rsplit_once(':') {
        Some((host, port)) => (host, port.parse::<u16>().map_err(|_| format!("\"{port}\" is not a port"))?),
        None => (rest, 4222),
    };
    if host.is_empty() {
        return Err(format!("\"{raw}\" names no server"));
    }
    Ok((host.to_string(), port, scheme == "tls"))
}

/// `MSG subject sid [reply] bytes` or `HMSG subject sid [reply] header-bytes total-bytes`, read:
/// the subject, the subscription, and how many bytes of headers and in all follow.
fn message_line(line: &str) -> Option<(String, String, usize, usize)> {
    let mut parts = line.split_ascii_whitespace();
    let op = parts.next()?;
    let rest: Vec<&str> = parts.collect();
    let number = |text: &str| text.parse::<usize>().ok();
    match (op.to_ascii_uppercase().as_str(), rest.as_slice()) {
        ("MSG", [subject, sid, bytes]) | ("MSG", [subject, sid, _, bytes]) => Some((subject.to_string(), sid.to_string(), 0, number(bytes)?)),
        ("HMSG", [subject, sid, header, total]) | ("HMSG", [subject, sid, _, header, total]) => Some((subject.to_string(), sid.to_string(), number(header)?, number(total)?)),
        _ => None,
    }
}

/// A message's headers: the status of its first line (`NATS/1.0 503`), when it has one, and the
/// `Name: value` lines that follow.
pub fn headers_of(bytes: &[u8]) -> (Option<u16>, Vec<(String, String)>) {
    let text = String::from_utf8_lossy(bytes);
    let mut lines = text.split("\r\n");
    let status = lines.next().and_then(|first| first.split_ascii_whitespace().nth(1)).and_then(|code| code.parse().ok());
    let headers = lines.filter_map(|line| line.split_once(':')).map(|(name, value)| (name.trim().to_string(), value.trim().to_string())).collect();
    (status, headers)
}

fn header_block(headers: &[(String, String)]) -> String {
    let mut block = String::from("NATS/1.0\r\n");
    for (name, value) in headers.iter().filter(|(name, _)| !name.trim().is_empty()) {
        // A line break in a value would start another header, or end the block.
        block.push_str(&format!("{}: {}\r\n", name.trim(), value.replace(['\r', '\n'], " ")));
    }
    block.push_str("\r\n");
    block
}

struct Incoming {
    sid: String,
    status: Option<u16>,
    payload: Vec<u8>,
}

struct Client {
    io: BufReader<Box<dyn Io>>,
    info: Value,
    sid: u64,
}

impl Client {
    async fn connect(spec: &Spec, secret: &str) -> Result<Client, String> {
        let (host, port, tls_scheme) = address(&spec.url)?;
        let mut tcp = TcpStream::connect((host.as_str(), port)).await.map_err(|error| format!("Could not connect to {host}:{port}: {error}"))?;
        // The server speaks first, and before any TLS: its INFO is read a byte at a time so that
        // nothing of what follows is taken off the socket ahead of the handshake.
        let mut line = Vec::new();
        loop {
            let byte = tcp.read_u8().await.map_err(|error| format!("{host}:{port} closed the connection: {error}"))?;
            if byte == b'\n' {
                break;
            }
            line.push(byte);
            if line.len() > MAX_FRAME {
                return Err(format!("{host}:{port} does not answer like a NATS server"));
            }
        }
        let line = String::from_utf8_lossy(&line);
        let info: Value = line.trim().strip_prefix("INFO").and_then(|rest| serde_json::from_str(rest.trim()).ok()).ok_or_else(|| format!("{host}:{port} does not answer like a NATS server"))?;
        let tls = tls_scheme || spec.tls || info.get("tls_required").and_then(Value::as_bool).unwrap_or(false);
        let io: Box<dyn Io> = if tls {
            let name = rustls::pki_types::ServerName::try_from(host.clone()).map_err(|_| format!("\"{host}\" is not a name TLS can check"))?;
            let stream = tokio_rustls::TlsConnector::from(super::tls_config()?).connect(name, tcp).await.map_err(|error| format!("TLS with {host}:{port} failed: {error}"))?;
            Box::new(stream)
        } else {
            Box::new(tcp)
        };
        let mut client = Client { io: BufReader::new(io), info, sid: 0 };

        let mut hello = json!({ "verbose": false, "pedantic": false, "tls_required": tls, "name": "codeflow", "lang": "rust", "version": env!("CODEFLOW_VERSION"), "protocol": 1, "headers": true, "no_responders": true });
        if !spec.user.is_empty() {
            hello["user"] = json!(spec.user);
            hello["pass"] = json!(secret);
        } else if !secret.is_empty() {
            hello["auth_token"] = json!(secret);
        }
        client.write(format!("CONNECT {hello}\r\nPING\r\n").as_bytes()).await?;
        // The answer to the PING is the answer to the sign-in: a refused one comes back as `-ERR`.
        loop {
            match client.next().await? {
                Op::Pong => break,
                _ => continue,
            }
        }
        Ok(client)
    }

    async fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.io.write_all(bytes).await.map_err(|error| error.to_string())?;
        self.io.flush().await.map_err(|error| error.to_string())
    }

    async fn next(&mut self) -> Result<Op, String> {
        let mut line = String::new();
        let read = self.io.read_line(&mut line).await.map_err(|error| error.to_string())?;
        if read == 0 {
            return Err("The server closed the connection".to_string());
        }
        let line = line.trim_end();
        let upper = line.to_ascii_uppercase();
        if upper.starts_with("PING") {
            self.write(b"PONG\r\n").await?;
            return Ok(Op::Other);
        }
        if upper.starts_with("PONG") {
            return Ok(Op::Pong);
        }
        if upper.starts_with("-ERR") {
            let said = line[4..].trim().trim_matches('\'');
            return Err(if said.to_ascii_lowercase().contains("authorization") { "The server refused the user, the password or the token".to_string() } else { format!("The server said: {said}") });
        }
        let Some((_, sid, header_len, total)) = message_line(line) else { return Ok(Op::Other) };
        if total > MAX_FRAME || header_len > total {
            return Err("The server sent a message larger than what is read".to_string());
        }
        let mut frame = vec![0u8; total + 2];
        self.io.read_exact(&mut frame).await.map_err(|error| error.to_string())?;
        frame.truncate(total);
        let payload = frame.split_off(header_len);
        let status = if header_len > 0 { headers_of(&frame).0 } else { None };
        Ok(Op::Message(Incoming { sid, status, payload }))
    }

    /// Publishes with a reply subject and waits for what comes back on it.
    async fn ask(&mut self, subject: &str, headers: &[(String, String)], payload: &[u8], wait: std::time::Duration) -> Result<Option<Vec<u8>>, String> {
        if subject.is_empty() || subject.chars().any(|c| c.is_whitespace()) {
            return Err(format!("\"{subject}\" is not a subject: it cannot have spaces"));
        }
        self.sid += 1;
        let sid = self.sid.to_string();
        let inbox = format!("_INBOX.{}", uuid::Uuid::new_v4().simple());
        let mut frame = format!("SUB {inbox} {sid}\r\nUNSUB {sid} 1\r\n").into_bytes();
        if headers.iter().any(|(name, _)| !name.trim().is_empty()) {
            let block = header_block(headers);
            frame.extend(format!("HPUB {subject} {inbox} {} {}\r\n", block.len(), block.len() + payload.len()).into_bytes());
            frame.extend(block.into_bytes());
        } else {
            frame.extend(format!("PUB {subject} {inbox} {}\r\n", payload.len()).into_bytes());
        }
        frame.extend_from_slice(payload);
        frame.extend_from_slice(b"\r\n");
        self.write(&frame).await?;
        let answer = async {
            loop {
                if let Op::Message(message) = self.next().await? {
                    if message.sid == sid {
                        return Ok::<Incoming, String>(message);
                    }
                }
            }
        };
        match tokio::time::timeout(wait, answer).await {
            Err(_) => Ok(None),
            Ok(Err(error)) => Err(error),
            Ok(Ok(message)) if message.status == Some(503) => Err(NO_RESPONDERS.to_string()),
            Ok(Ok(message)) => Ok(Some(message.payload)),
        }
    }

    /// One call of JetStream's API.
    async fn jetstream(&mut self, api: &str, body: Value) -> Result<Value, String> {
        let payload = if body.is_null() { Vec::new() } else { body.to_string().into_bytes() };
        let answer = match self.ask(&format!("$JS.API.{api}"), &[], &payload, TIMEOUT).await {
            Err(error) if error == NO_RESPONDERS => return Err(NO_JETSTREAM.to_string()),
            other => other?,
        };
        let answer: Value = serde_json::from_slice(&answer.ok_or("JetStream did not answer in time")?).map_err(|_| "JetStream answered something that is not JSON".to_string())?;
        if let Some(error) = answer.get("error") {
            return Err(error.get("description").and_then(Value::as_str).unwrap_or("JetStream refused the request").to_string());
        }
        Ok(answer)
    }

    fn has_jetstream(&self) -> bool {
        self.info.get("jetstream").and_then(Value::as_bool).unwrap_or(false)
    }
}

enum Op {
    Pong,
    Message(Incoming),
    Other,
}

async fn within<T>(work: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::time::timeout(TIMEOUT * 2, work).await.map_err(|_| "The server took too long to answer".to_string())?
}

fn count(value: &Value, pointer: &str) -> Option<u64> {
    value.pointer(pointer).and_then(Value::as_u64)
}

pub async fn overview(spec: &Spec, secret: &str) -> Result<Overview, String> {
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        let text = |key: &str| client.info.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let mut facts = vec![("server".to_string(), text("server_name"))];
        if !text("cluster").is_empty() {
            facts.push(("cluster".to_string(), text("cluster")));
        }
        let mut notes = Vec::new();
        let mut product = format!("NATS {}", text("version")).trim().to_string();
        if client.has_jetstream() {
            product.push_str(" · JetStream");
            if let Ok(account) = client.jetstream("INFO", Value::Null).await {
                for (name, pointer) in [("streams", "/streams"), ("consumers", "/consumers"), ("storage", "/storage")] {
                    if let Some(n) = count(&account, pointer) {
                        facts.push((name.to_string(), n.to_string()));
                    }
                }
            }
        } else {
            notes.push(NO_JETSTREAM.to_string());
        }
        Ok(Overview { product, facts, notes })
    })
    .await
}

/// A stream of JetStream's listing, as a channel.
fn stream(entry: &Value) -> Option<Channel> {
    let name = entry.pointer("/config/name").and_then(Value::as_str)?.to_string();
    let subjects: Vec<&str> = entry.pointer("/config/subjects").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    Some(Channel {
        dead_letter: dead_letter_name(&name),
        kind: "stream",
        messages: count(entry, "/state/messages"),
        consumers: count(entry, "/state/consumer_count"),
        detail: subjects.join(", "),
        name,
        ..Default::default()
    })
}

pub async fn channels(spec: &Spec, secret: &str) -> Result<Vec<Channel>, String> {
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        if !client.has_jetstream() {
            return Ok(Vec::new());
        }
        let mut out: Vec<Channel> = Vec::new();
        loop {
            let page = client.jetstream("STREAM.LIST", json!({ "offset": out.len() })).await?;
            let entries = page.get("streams").and_then(Value::as_array).cloned().unwrap_or_default();
            let total = count(&page, "/total").unwrap_or(0) as usize;
            let before = out.len();
            out.extend(entries.iter().filter_map(stream));
            // A page that brought nothing would otherwise be asked for again forever.
            if out.len() >= total || out.len() >= MAX_STREAMS || out.len() == before {
                break;
            }
        }
        Ok(out)
    })
    .await
}

/// The sequence numbers to read, in the order they are shown, for a stream that holds
/// `first..=last`: the last ones newest first, or onwards from a point.
pub fn sequences(from: From, first: u64, last: u64, limit: usize) -> Vec<u64> {
    if last < first || last == 0 {
        return Vec::new();
    }
    let limit = limit as u64;
    match from {
        From::Latest => (first.max(last.saturating_sub(limit - 1))..=last).rev().collect(),
        From::Earliest => (first..=last.min(first + limit - 1)).collect(),
        From::At(at) => {
            let start = (at.max(0) as u64).clamp(first, last);
            (start..=last.min(start + limit - 1)).collect()
        }
    }
}

/// A stored message of JetStream's answer.
fn stored(answer: &Value) -> Option<Message> {
    use base64::Engine;
    let message = answer.get("message")?;
    let decode = |key: &str| message.get(key).and_then(Value::as_str).and_then(|text| base64::engine::general_purpose::STANDARD.decode(text).ok()).unwrap_or_default();
    let data = decode("data");
    let (body, binary, truncated) = shown(&data);
    Some(Message {
        id: message.get("seq").and_then(Value::as_u64)?.to_string(),
        route: message.get("subject").and_then(Value::as_str).map(str::to_string),
        body,
        binary,
        truncated,
        size: data.len(),
        headers: headers_of(&decode("hdrs")).1,
        timestamp: message.get("time").and_then(Value::as_str).map(str::to_string),
        ..Default::default()
    })
}

pub async fn messages(spec: &Spec, secret: &str, name: &str, from: From, limit: usize) -> Result<Vec<Message>, String> {
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        let info = client.jetstream(&format!("STREAM.INFO.{name}"), Value::Null).await?;
        let (first, last) = (count(&info, "/state/first_seq").unwrap_or(0), count(&info, "/state/last_seq").unwrap_or(0));
        let mut out = Vec::new();
        for seq in sequences(from, first, last, limit) {
            // A sequence number that was deleted is a gap, not a failure.
            if let Ok(answer) = client.jetstream(&format!("STREAM.MSG.GET.{name}"), json!({ "seq": seq })).await {
                out.extend(stored(&answer));
            }
        }
        Ok(out)
    })
    .await
}

/// A consumer of JetStream's listing: how far behind it is and what it holds unacknowledged.
fn consumer(entry: &Value) -> Option<Group> {
    let name = entry.get("name").and_then(Value::as_str)?.to_string();
    let mut detail = vec![if entry.pointer("/config/deliver_subject").is_some() { "push".to_string() } else { "pull".to_string() }];
    if let Some(filter) = entry.pointer("/config/filter_subject").and_then(Value::as_str).filter(|subject| !subject.is_empty()) {
        detail.push(filter.to_string());
    }
    if let Some(waiting) = count(entry, "/num_waiting").filter(|n| *n > 0) {
        detail.push(format!("{waiting} waiting"));
    }
    Some(Group { name, pending: count(entry, "/num_pending"), unacked: count(entry, "/num_ack_pending"), redelivered: count(entry, "/num_redelivered"), detail: detail.join(" · ") })
}

pub async fn groups(spec: &Spec, secret: &str, name: &str) -> Result<Vec<Group>, String> {
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        let answer = client.jetstream(&format!("CONSUMER.LIST.{name}"), json!({ "offset": 0 })).await?;
        Ok(answer.get("consumers").and_then(Value::as_array).into_iter().flatten().filter_map(consumer).collect())
    })
    .await
}

pub async fn publish(spec: &Spec, secret: &str, message: &Outgoing) -> Result<Published, String> {
    let subject = message.channel.trim().to_string();
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        // A stream that takes the subject answers with where it stored the message; with no stream
        // the message goes to whoever listens now, and nobody listening is said.
        match client.ask(&subject, &message.headers, message.body.as_bytes(), std::time::Duration::from_secs(3)).await {
            Err(error) if error == NO_RESPONDERS => Ok(Published { detail: format!("{subject} · nobody listens and no stream stores it"), unrouted: true }),
            Err(error) => Err(error),
            Ok(None) => Ok(Published { detail: format!("{subject} · delivered"), unrouted: false }),
            Ok(Some(answer)) => {
                let ack: Value = serde_json::from_slice(&answer).unwrap_or(Value::Null);
                if let Some(error) = ack.get("error") {
                    return Err(error.get("description").and_then(Value::as_str).unwrap_or("JetStream refused the message").to_string());
                }
                match (ack.get("stream").and_then(Value::as_str), ack.get("seq").and_then(Value::as_u64)) {
                    (Some(stream), Some(seq)) => Ok(Published { detail: format!("{subject} · stored in {stream} · seq {seq}"), unrouted: false }),
                    _ => Ok(Published { detail: format!("{subject} · delivered"), unrouted: false }),
                }
            }
        }
    })
    .await
}

pub async fn purge(spec: &Spec, secret: &str, name: &str) -> Result<(), String> {
    within(async {
        let mut client = Client::connect(spec, secret).await?;
        client.jetstream(&format!("STREAM.PURGE.{name}"), json!({})).await.map(|_| ())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use tokio::net::TcpListener;

    #[test]
    fn an_address_is_read_with_or_without_its_scheme_and_port() {
        assert_eq!(address("nats://localhost:4222").unwrap(), ("localhost".into(), 4222, false));
        assert_eq!(address("tls://nats.example.com").unwrap(), ("nats.example.com".into(), 4222, true));
        assert_eq!(address(" 10.0.0.4:4333/ ").unwrap(), ("10.0.0.4".into(), 4333, false));
        // A login written into the address is not what signs in.
        assert_eq!(address("nats://user:pw@host:4222").unwrap().0, "host");
        assert!(address("http://localhost:8222").is_err() && address("").is_err() && address("nats://host:port").is_err());
    }

    #[test]
    fn the_lines_of_the_protocol_are_read() {
        assert_eq!(message_line("MSG orders.new 3 11"), Some(("orders.new".into(), "3".into(), 0, 11)));
        assert_eq!(message_line("MSG orders.new 3 _INBOX.x 11"), Some(("orders.new".into(), "3".into(), 0, 11)));
        assert_eq!(message_line("HMSG a 1 22 30"), Some(("a".into(), "1".into(), 22, 30)));
        assert_eq!(message_line("HMSG a 1 reply 22 30"), Some(("a".into(), "1".into(), 22, 30)));
        assert_eq!(message_line("+OK"), None);
        assert_eq!(headers_of(b"NATS/1.0 503\r\n\r\n"), (Some(503), vec![]));
        assert_eq!(headers_of(b"NATS/1.0\r\nTenant: acme\r\nNats-Msg-Id: 7\r\n\r\n"), (None, vec![("Tenant".into(), "acme".into()), ("Nats-Msg-Id".into(), "7".into())]));
        // A header cannot smuggle another one in.
        assert_eq!(header_block(&[("A".into(), "1\r\nB: 2".into()), ("".into(), "x".into())]), "NATS/1.0\r\nA: 1  B: 2\r\n\r\n");
    }

    #[test]
    fn the_sequences_read_stay_inside_what_the_stream_holds() {
        assert_eq!(sequences(From::Latest, 1, 10, 3), vec![10, 9, 8]);
        assert_eq!(sequences(From::Latest, 9, 10, 5), vec![10, 9]);
        assert_eq!(sequences(From::Earliest, 4, 10, 3), vec![4, 5, 6]);
        assert_eq!(sequences(From::At(8), 4, 10, 5), vec![8, 9, 10]);
        assert_eq!(sequences(From::At(1), 4, 10, 2), vec![4, 5]);
        // An empty stream: JetStream says first 1 and last 0, or both 0.
        assert!(sequences(From::Latest, 1, 0, 5).is_empty() && sequences(From::Latest, 0, 0, 5).is_empty());
    }

    /// A server that speaks enough of the protocol to answer requests from a table: the subject
    /// asked, and the JSON (or the 503 of «nobody answers») that comes back.
    async fn server(jetstream: bool, answers: Vec<(&'static str, Option<Value>)>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("nats://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut io = BufReader::new(socket);
            io.write_all(format!("INFO {}\r\n", json!({ "server_name": "test", "version": "2.10.0", "jetstream": jetstream, "headers": true })).as_bytes()).await.unwrap();
            let mut seen = Vec::new();
            let mut subs: std::collections::HashMap<String, String> = std::collections::HashMap::new();
            loop {
                let mut line = String::new();
                if io.read_line(&mut line).await.unwrap_or(0) == 0 {
                    return seen;
                }
                let line = line.trim_end().to_string();
                let parts: Vec<&str> = line.split(' ').collect();
                match parts[0] {
                    "CONNECT" => seen.push(line.clone()),
                    "PING" => io.write_all(b"PONG\r\n").await.unwrap(),
                    "SUB" => {
                        subs.insert(parts[1].to_string(), parts[2].to_string());
                    }
                    "PUB" | "HPUB" => {
                        let (subject, reply) = (parts[1].to_string(), parts[2].to_string());
                        let total: usize = parts.last().unwrap().parse().unwrap();
                        let mut body = vec![0u8; total + 2];
                        io.read_exact(&mut body).await.unwrap();
                        seen.push(format!("{} {subject} {}", parts[0], String::from_utf8_lossy(&body[..total]).replace("\r\n", "|")));
                        let sid = subs.get(&reply).cloned().unwrap_or_default();
                        let answer = answers.iter().find(|(asked, _)| *asked == subject).map(|(_, answer)| answer.clone());
                        match answer {
                            Some(Some(value)) => {
                                let text = value.to_string();
                                io.write_all(format!("MSG {reply} {sid} {}\r\n{text}\r\n", text.len()).as_bytes()).await.unwrap();
                            }
                            // Nobody on that subject.
                            _ => {
                                let block = "NATS/1.0 503\r\n\r\n";
                                io.write_all(format!("HMSG {reply} {sid} {} {}\r\n{block}\r\n", block.len(), block.len()).as_bytes()).await.unwrap();
                            }
                        }
                    }
                    _ => {}
                }
            }
        });
        (url, task)
    }

    fn spec(url: &str) -> Spec {
        Spec { url: url.into(), user: "app".into(), ..Default::default() }
    }

    #[tokio::test]
    async fn streams_their_messages_and_their_consumers_are_read_over_the_wire() {
        let b64 = |text: &str| base64::engine::general_purpose::STANDARD.encode(text);
        let streams = json!({ "total": 2, "offset": 0, "streams": [
            { "config": { "name": "ORDERS", "subjects": ["orders.>"] }, "state": { "messages": 2, "first_seq": 1, "last_seq": 2, "consumer_count": 1 } },
            { "config": { "name": "ORDERS_DLQ", "subjects": ["dlq.orders"] }, "state": { "messages": 1, "consumer_count": 0 } }
        ]});
        let (url, task) = server(true, vec![("$JS.API.STREAM.LIST", Some(streams))]).await;
        let list = channels(&spec(&url), "pw").await.unwrap();
        assert_eq!(list.iter().map(|c| (c.name.as_str(), c.kind, c.messages, c.dead_letter, c.detail.as_str())).collect::<Vec<_>>(), vec![("ORDERS", "stream", Some(2), false, "orders.>"), ("ORDERS_DLQ", "stream", Some(1), true, "dlq.orders")]);
        let seen = task.await.unwrap();
        // Signed in with the connection's user and the keychain's password, and asked for headers.
        assert!(seen[0].contains("\"user\":\"app\"") && seen[0].contains("\"pass\":\"pw\"") && seen[0].contains("\"headers\":true"), "{}", seen[0]);

        let info = json!({ "state": { "first_seq": 1, "last_seq": 2 } });
        let got = json!({ "message": { "subject": "orders.new", "seq": 2, "data": b64("{\"id\":2}"), "hdrs": b64("NATS/1.0\r\nTenant: acme\r\n\r\n"), "time": "2026-12-05T10:00:00Z" } });
        let (url, _task) = server(true, vec![("$JS.API.STREAM.INFO.ORDERS", Some(info)), ("$JS.API.STREAM.MSG.GET.ORDERS", Some(got))]).await;
        let list = messages(&spec(&url), "", "ORDERS", From::Latest, 1).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].id.as_str(), list[0].route.as_deref(), list[0].body.as_str(), list[0].size), ("2", Some("orders.new"), "{\"id\":2}", 8));
        assert_eq!(list[0].headers, vec![("Tenant".to_string(), "acme".to_string())]);

        let consumers = json!({ "total": 1, "consumers": [{ "name": "billing", "num_pending": 40, "num_ack_pending": 3, "num_redelivered": 1, "num_waiting": 2, "config": { "filter_subject": "orders.paid" } }] });
        let (url, _task) = server(true, vec![("$JS.API.CONSUMER.LIST.ORDERS", Some(consumers))]).await;
        let who = groups(&spec(&url), "", "ORDERS").await.unwrap();
        assert_eq!((who[0].name.as_str(), who[0].pending, who[0].unacked, who[0].redelivered, who[0].detail.as_str()), ("billing", Some(40), Some(3), Some(1), "pull · orders.paid · 2 waiting"));
    }

    #[tokio::test]
    async fn publishing_says_where_the_message_went() {
        // A stream takes the subject and says where it stored the message.
        let (url, task) = server(true, vec![("orders.new", Some(json!({ "stream": "ORDERS", "seq": 7 })))]).await;
        let message = Outgoing { channel: "orders.new".into(), body: "{\"id\":7}".into(), headers: vec![("Tenant".into(), "acme".into())], ..Default::default() };
        let done = publish(&spec(&url), "", &message).await.unwrap();
        assert_eq!((done.detail.as_str(), done.unrouted), ("orders.new · stored in ORDERS · seq 7", false));
        let seen = task.await.unwrap();
        assert_eq!(seen[1], "HPUB orders.new NATS/1.0|Tenant: acme||{\"id\":7}");

        // Nobody listens and no stream stores it: said, not passed off as delivered.
        let (url, _task) = server(false, vec![]).await;
        let done = publish(&spec(&url), "", &Outgoing { channel: "nobody.home".into(), body: "x".into(), ..Default::default() }).await.unwrap();
        assert!(done.unrouted && done.detail.contains("nobody listens"));
        // A subject with a space would be read by the server as another command.
        let (url, _task) = server(false, vec![]).await;
        assert!(publish(&spec(&url), "", &Outgoing { channel: "a b".into(), ..Default::default() }).await.unwrap_err().contains("not a subject"));
    }

    #[tokio::test]
    async fn a_server_without_jetstream_has_nothing_to_browse_and_says_so() {
        let (url, _task) = server(false, vec![]).await;
        assert!(channels(&spec(&url), "").await.unwrap().is_empty());
        let (url, _task) = server(false, vec![]).await;
        let about = overview(&spec(&url), "").await.unwrap();
        assert_eq!((about.product.as_str(), about.notes.len()), ("NATS 2.10.0", 1));
        // Asked anyway, JetStream's API has nobody behind it.
        let (url, _task) = server(false, vec![]).await;
        assert_eq!(groups(&spec(&url), "", "ORDERS").await.unwrap_err(), NO_JETSTREAM);
        // JetStream's own refusals are passed on in its words.
        let (url, _task) = server(true, vec![("$JS.API.STREAM.INFO.NOPE", Some(json!({ "error": { "code": 404, "description": "stream not found" } })))]).await;
        assert_eq!(messages(&spec(&url), "", "NOPE", From::Latest, 5).await.unwrap_err(), "stream not found");
    }

    /// Against a real server: `CF_MSG_NATS=nats://127.0.0.1:34222 cargo test --lib messaging::nats -- --ignored`.
    #[tokio::test]
    #[ignore = "needs a NATS server with JetStream (CF_MSG_NATS)"]
    async fn live_a_stream_is_listed_read_published_to_and_emptied() {
        let Ok(url) = std::env::var("CF_MSG_NATS") else { return };
        let spec = Spec { url, ..Default::default() };
        let tag = uuid::Uuid::new_v4().simple().to_string().to_uppercase();
        let (name, subject) = (format!("CF_LIVE_{tag}"), format!("cf.live.{tag}"));
        {
            let mut client = Client::connect(&spec, "").await.unwrap();
            client.jetstream(&format!("STREAM.CREATE.{name}"), json!({ "name": name, "subjects": [format!("{subject}.>")], "storage": "memory" })).await.unwrap();
            client.jetstream(&format!("CONSUMER.DURABLE.CREATE.{name}.billing"), json!({ "stream_name": name, "config": { "durable_name": "billing", "ack_policy": "explicit" } })).await.unwrap();
        }
        let about = overview(&spec, "").await.unwrap();
        assert!(about.product.starts_with("NATS ") && about.product.ends_with("JetStream"), "{}", about.product);

        for n in 1..=3 {
            let sent = Outgoing { channel: format!("{subject}.new"), body: format!("{{\"n\":{n}}}"), headers: if n == 3 { vec![("Tenant".into(), "acme".into())] } else { vec![] }, ..Default::default() };
            let done = publish(&spec, "", &sent).await.unwrap();
            assert_eq!(done.detail, format!("{subject}.new · stored in {name} · seq {n}"));
        }
        let lost = publish(&spec, "", &Outgoing { channel: format!("cf.nobody.{tag}"), body: "x".into(), ..Default::default() }).await.unwrap();
        assert!(lost.unrouted, "{}", lost.detail);

        let listed = channels(&spec, "").await.unwrap();
        let mine = listed.iter().find(|c| c.name == name).expect("the stream is listed");
        assert_eq!((mine.kind, mine.messages, mine.consumers, mine.detail.as_str()), ("stream", Some(3), Some(1), format!("{subject}.>").as_str()));

        let last = messages(&spec, "", &name, From::Latest, 2).await.unwrap();
        assert_eq!(last.iter().map(|m| (m.id.as_str(), m.body.as_str())).collect::<Vec<_>>(), vec![("3", "{\"n\":3}"), ("2", "{\"n\":2}")]);
        assert_eq!((last[0].route.as_deref(), last[0].headers.clone()), (Some(format!("{subject}.new").as_str()), vec![("Tenant".to_string(), "acme".to_string())]));
        assert!(last[0].timestamp.is_some());
        let first = messages(&spec, "", &name, From::Earliest, 1).await.unwrap();
        assert_eq!(first[0].id, "1");

        // Reading did not move the consumer: all three are still pending for it.
        let who = groups(&spec, "", &name).await.unwrap();
        assert_eq!((who[0].name.as_str(), who[0].pending, who[0].unacked), ("billing", Some(3), Some(0)));

        purge(&spec, "", &name).await.unwrap();
        assert!(messages(&spec, "", &name, From::Latest, 5).await.unwrap().is_empty());
        assert!(messages(&spec, "", "CF_LIVE_NO_SUCH", From::Latest, 5).await.unwrap_err().contains("not found"));
        let mut client = Client::connect(&spec, "").await.unwrap();
        client.jetstream(&format!("STREAM.DELETE.{name}"), Value::Null).await.unwrap();
    }
}
