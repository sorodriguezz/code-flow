//! Who consumes a Kafka cluster and how far behind: its consumer groups, their members, and per
//! partition what the group committed against what the partition holds — the lag.
//!
//! Nothing here changes a group. The four requests are the ones `kafka-consumer-groups --describe`
//! sends: `ListGroups` to every broker (each lists the groups it coordinates), `DescribeGroups`
//! and `OffsetFetch` to that same broker, `FindCoordinator` when one group is asked for by name.
//! They travel over a connection opened here — `rskafka`'s own are private to it — with the
//! crate's framing, version negotiation and SASL (`kafka_wire`). The latest offsets come from the
//! crate's client, which already finds each partition's leader.
//!
//! **Event Hubs** answers the same requests on its Kafka endpoint, for the groups that consumers
//! of the Kafka protocol made. A consumer of the Event Hubs SDKs keeps its checkpoints in a
//! storage account of its own, not in the namespace: it does not appear here and cannot. The
//! window says so instead of listing nothing.
//!
//! What is not known is `None`, never zero: a partition whose latest offset could not be read has
//! no lag, and a group whose members could not be read has no member list rather than an empty one.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::Duration;

use rskafka::client::partition::OffsetAt;
use rskafka::client::SaslConfig;
use rskafka::messenger::{Messenger, RequestError};
use rskafka::protocol::messages::{MetadataRequest, RequestBody};
use serde::Serialize;
use tokio::io::{AsyncRead, AsyncWrite, BufStream};

use super::kafka::{self, MAX_PARTITIONS_COUNTED};
use super::kafka_wire::{self as proto, Commit, Described};
use super::{Connection, Group, Kind, TIMEOUT};

/// How many groups one listing describes: a cluster with thousands is still listed, by name.
const MAX_GROUPS: usize = 300;
/// How many brokers one listing asks.
const MAX_BROKERS: usize = 32;
/// How many requests wait on one connection at a time.
const PIPELINED: usize = 16;
/// How long one partition's latest offset is waited for. The crate retries a partition without a
/// leader on its own; this is where that stops.
const OFFSET_WAIT: Duration = Duration::from_secs(8);
/// A group answer is small; this only keeps a broker that is not Kafka from being believed.
const MAX_FRAME: usize = 64 * 1024 * 1024;

/// One member of a group.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMember {
    pub id: String,
    pub client_id: String,
    pub host: String,
    /// `group.instance.id` of a static member.
    pub instance_id: Option<String>,
    pub assigned: Vec<Assigned>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assigned {
    pub topic: String,
    pub partitions: Vec<i32>,
}

/// A group on one partition.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartitionLag {
    pub partition: i32,
    /// `None`: assigned, with nothing committed yet.
    pub committed: Option<i64>,
    /// The partition's next offset; `None` when it could not be read.
    pub latest: Option<i64>,
    pub lag: Option<u64>,
    /// Who reads it now: `client id · host`.
    pub member: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TopicLag {
    pub name: String,
    pub partitions: Vec<PartitionLag>,
    /// The sum of what is known; `None` when no partition's lag is.
    pub lag: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerGroup {
    pub name: String,
    /// `Stable`, `Empty`, `Dead`, `PreparingRebalance`, `CompletingRebalance`, `Assigning`,
    /// `Reconciling`; empty when the coordinator did not say.
    pub state: String,
    /// `consumer`, `connect`, or empty for a group that only stores offsets.
    pub protocol_type: String,
    pub assignor: String,
    /// `None` when the members could not be read — which is not «no members».
    pub members: Option<Vec<GroupMember>>,
    pub topics: Vec<TopicLag>,
    pub lag: Option<u64>,
    /// Some partition's lag is not in `lag`, because its offsets could not be read.
    pub lag_partial: bool,
    /// Messages are waiting and the group has no member to read them.
    pub unread: bool,
    /// What the coordinator refused or failed to say about this group.
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerGroups {
    pub groups: Vec<ConsumerGroup>,
    /// What could not be asked or was left out, said once.
    pub notes: Vec<String>,
    /// When this was read, in milliseconds: two readings tell whether a lag is growing.
    pub read_at: i64,
}

// ------------------------------------------------------------------------------------ Assembling

/// What was asked about one group, before it is put together.
#[derive(Debug, Clone, Default)]
struct Found {
    name: String,
    protocol_type: String,
    described: Option<Described>,
    commits: Vec<Commit>,
    problem: Option<String>,
}

fn lag_of(committed: Option<i64>, latest: Option<i64>) -> Option<u64> {
    // A committed offset past the latest happens between two reads of a busy partition: no lag.
    Some((latest? - committed?).max(0) as u64)
}

/// A group as it is shown: its partitions — the ones it committed on and the ones its members
/// hold — against `latest`, the next offset of each.
fn assemble(found: &Found, latest: &HashMap<(String, i32), i64>) -> ConsumerGroup {
    let described = found.described.as_ref();
    let members: Option<Vec<GroupMember>> = described.map(|group| {
        group
            .members
            .iter()
            .map(|member| GroupMember {
                id: member.id.clone(),
                client_id: member.client_id.clone(),
                host: member.host.clone(),
                instance_id: (!member.instance.is_empty()).then(|| member.instance.clone()),
                assigned: member.assigned.iter().map(|(topic, partitions)| Assigned { topic: topic.clone(), partitions: partitions.clone() }).collect(),
            })
            .collect()
    });

    let mut readers: HashMap<(&str, i32), String> = HashMap::new();
    for member in members.iter().flatten() {
        for assigned in &member.assigned {
            for partition in &assigned.partitions {
                let who = if member.host.is_empty() { member.client_id.clone() } else { format!("{} · {}", member.client_id, member.host) };
                readers.insert((assigned.topic.as_str(), *partition), who);
            }
        }
    }

    // Committed offsets first; a partition a member holds without a commit is still a row.
    let mut rows: BTreeMap<(&str, i32), Option<i64>> = BTreeMap::new();
    for commit in &found.commits {
        rows.insert((commit.topic.as_str(), commit.partition), (commit.offset >= 0 && commit.error == 0).then_some(commit.offset));
    }
    for (topic, partition) in readers.keys() {
        rows.entry((*topic, *partition)).or_insert(None);
    }

    let mut topics: Vec<TopicLag> = Vec::new();
    for ((topic, partition), committed) in rows {
        let next = latest.get(&(topic.to_string(), partition)).copied();
        let row = PartitionLag { partition, committed, latest: next, lag: lag_of(committed, next), member: readers.get(&(topic, partition)).cloned() };
        match topics.last_mut() {
            Some(last) if last.name == topic => last.partitions.push(row),
            _ => topics.push(TopicLag { name: topic.to_string(), partitions: vec![row], lag: None }),
        }
    }
    for topic in &mut topics {
        topic.lag = topic.partitions.iter().filter_map(|row| row.lag).reduce(|a, b| a + b);
    }
    let lag = topics.iter().filter_map(|topic| topic.lag).reduce(|a, b| a + b);
    let lag_partial = topics.iter().flat_map(|topic| &topic.partitions).any(|row| row.lag.is_none());

    ConsumerGroup {
        name: found.name.clone(),
        state: described.map(|group| group.state.clone()).unwrap_or_default(),
        protocol_type: described.map(|group| group.protocol_type.clone()).filter(|kind| !kind.is_empty()).unwrap_or_else(|| found.protocol_type.clone()),
        assignor: described.map(|group| group.assignor.clone()).unwrap_or_default(),
        unread: lag.unwrap_or(0) > 0 && members.as_ref().is_some_and(Vec::is_empty),
        members,
        topics,
        lag,
        lag_partial,
        problem: found.problem.clone(),
    }
}

/// What needs looking at first: a group nobody reads, then the furthest behind, then by name.
fn sort(groups: &mut [ConsumerGroup]) {
    groups.sort_by(|a, b| b.unread.cmp(&a.unread).then_with(|| b.lag.unwrap_or(0).cmp(&a.lag.unwrap_or(0))).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
}

/// The groups that read `topic`, as the channel's «Consumidores» lists them for every broker.
fn readers_of(groups: &[ConsumerGroup], topic: &str) -> Vec<Group> {
    groups
        .iter()
        .filter_map(|group| {
            let on_topic = group.topics.iter().find(|candidate| candidate.name == topic)?;
            let members = match &group.members {
                Some(members) => format!("{} members", members.len()),
                None => "members unknown".to_string(),
            };
            let state = if group.state.is_empty() { "state unknown" } else { group.state.as_str() };
            Some(Group { name: group.name.clone(), pending: on_topic.lag, unacked: None, redelivered: None, detail: format!("{state} · {members} · {} partitions", on_topic.partitions.len()) })
        })
        .collect()
}

/// The partitions whose latest offset a set of groups needs, each once.
fn partitions_of(found: &[Found]) -> BTreeSet<(String, i32)> {
    let mut wanted = BTreeSet::new();
    for group in found {
        for commit in &group.commits {
            wanted.insert((commit.topic.clone(), commit.partition));
        }
        for member in group.described.iter().flat_map(|described| &described.members) {
            for (topic, partitions) in &member.assigned {
                wanted.extend(partitions.iter().map(|partition| (topic.clone(), *partition)));
            }
        }
    }
    wanted
}

// ------------------------------------------------------------------------------------ The broker

trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

type Wire = Messenger<BufStream<Box<dyn Io>>>;

/// A connection to one broker, signed in: the same three steps `rskafka` takes for its own.
async fn open(address: &str, tls: bool, sasl: Option<SaslConfig>) -> Result<Wire, String> {
    let opening = async {
        let tcp = tokio::net::TcpStream::connect(address).await.map_err(|error| error.to_string())?;
        let _ = tcp.set_nodelay(true);
        let stream: Box<dyn Io> = if tls {
            let host = address.rsplit_once(':').map_or(address, |(host, _)| host).trim_start_matches('[').trim_end_matches(']');
            let name = rustls::pki_types::ServerName::try_from(host.to_string()).map_err(|error| error.to_string())?;
            Box::new(tokio_rustls::TlsConnector::from(super::tls_config()?).connect(name, tcp).await.map_err(|error| error.to_string())?)
        } else {
            Box::new(tcp)
        };
        let mut wire = Messenger::new(BufStream::new(stream), MAX_FRAME, Arc::from("codeflow"));
        wire.sync_versions().await.map_err(|error| error.to_string())?;
        if let Some(sasl) = sasl {
            wire.do_sasl(sasl).await.map_err(|error| format!("sign-in failed: {error}"))?;
        }
        Ok::<Wire, String>(wire)
    };
    tokio::time::timeout(TIMEOUT, opening).await.map_err(|_| format!("{address} did not answer in {} s", TIMEOUT.as_secs()))?.map_err(|error| format!("Could not connect to {address}: {error}"))
}

/// How a connection is dialed, and the first broker of the list that answers.
struct Dialed {
    tls: bool,
    sasl: Option<SaslConfig>,
    address: String,
    wire: Wire,
}

async fn bootstrap(connection: &Connection, secret: &str) -> Result<Dialed, String> {
    let (brokers, tls, sasl) = kafka::dial(connection, secret)?;
    let mut last = String::new();
    for address in brokers {
        match open(&address, tls, sasl.clone()).await {
            Ok(wire) => return Ok(Dialed { tls, sasl, address, wire }),
            Err(error) => last = error,
        }
    }
    Err(last)
}

/// A request that the broker does not speak in any version this module writes.
fn unsupported(error: &RequestError) -> bool {
    matches!(error, RequestError::NoVersionMatch { .. })
}

async fn ask<R>(wire: &Wire, request: R, what: &str) -> Result<R::ResponseBody, RequestError>
where
    R: RequestBody + Send + rskafka::protocol::messages::WriteVersionedType<Vec<u8>>,
    R::ResponseBody: rskafka::protocol::messages::ReadVersionedType<std::io::Cursor<Vec<u8>>>,
{
    match tokio::time::timeout(TIMEOUT, wire.request(request)).await {
        Ok(answer) => answer,
        Err(_) => Err(RequestError::IO(std::io::Error::new(std::io::ErrorKind::TimedOut, format!("{what} was not answered in {} s", TIMEOUT.as_secs())))),
    }
}

/// The brokers of the cluster, as it advertises them. Event Hubs is its one endpoint.
async fn brokers(dialed: &Dialed, kind: Kind) -> Vec<String> {
    if kind == Kind::EventHubs {
        return vec![dialed.address.clone()];
    }
    match ask(&dialed.wire, MetadataRequest { topics: Some(Vec::new()), allow_auto_topic_creation: None }, "Metadata").await {
        Ok(metadata) if !metadata.brokers.is_empty() => metadata.brokers.iter().map(|broker| format!("{}:{}", broker.host.0, broker.port.0)).collect(),
        // A broker that answers everything else but this is still asked about its own groups.
        _ => vec![dialed.address.clone()],
    }
}

/// Members and state of `names`, all coordinated by the broker behind `wire`. A group the classic
/// request calls dead or unknown is asked for again as one of the newer protocol.
async fn describe(wire: &Wire, names: &[String]) -> Result<HashMap<String, Described>, String> {
    let mut described: HashMap<String, Described> = HashMap::new();
    for chunk in names.chunks(100) {
        let answer = ask(wire, proto::DescribeGroups(chunk.to_vec()), "DescribeGroups").await.map_err(|error| error.to_string())?;
        described.extend(answer.0.into_iter().map(|group| (group.name.clone(), group)));
    }
    let unknown: Vec<String> = names
        .iter()
        .filter(|name| described.get(*name).is_none_or(|group| group.error == proto::GROUP_ID_NOT_FOUND || (group.state == "Dead" && group.members.is_empty())))
        .cloned()
        .collect();
    if !unknown.is_empty() {
        // Brokers before 3.7 do not have this request, and that is an answer too: nothing to add.
        if let Ok(answer) = ask(wire, proto::ConsumerGroupDescribe(unknown), "ConsumerGroupDescribe").await {
            described.extend(answer.0.into_iter().filter(|group| group.error == 0).map(|group| (group.name.clone(), group)));
        }
    }
    Ok(described)
}

/// Everything about `names` that the broker behind `wire` — their coordinator — says.
async fn found_on(wire: &Wire, names: Vec<(String, String)>) -> Vec<Found> {
    let ids: Vec<String> = names.iter().map(|(name, _)| name.clone()).collect();
    let (described, describe_failed) = match describe(wire, &ids).await {
        Ok(described) => (described, None),
        Err(error) => (HashMap::new(), Some(error)),
    };
    let mut found = Vec::with_capacity(names.len());
    for chunk in names.chunks(PIPELINED) {
        let asked = chunk.iter().map(|(name, _)| ask(wire, proto::OffsetFetch(name.clone()), "OffsetFetch"));
        for ((name, protocol_type), answer) in chunk.iter().zip(futures_util::future::join_all(asked).await) {
            let mut problems: Vec<String> = Vec::new();
            let described = match described.get(name) {
                Some(group) if group.error == 0 => Some(group.clone()),
                Some(group) => {
                    problems.push(format!("Its members were not read: {}", proto::error_name(group.error)));
                    None
                }
                None => {
                    problems.extend(describe_failed.iter().map(|error| format!("Its members were not read: {error}")));
                    None
                }
            };
            let commits = match answer {
                Ok(committed) if committed.0.error == 0 => committed.0.commits,
                Ok(committed) => {
                    problems.push(format!("Its offsets were not read: {}", proto::error_name(committed.0.error)));
                    Vec::new()
                }
                Err(error) => {
                    problems.push(if unsupported(&error) { "Its offsets were not read: this broker does not answer OffsetFetch in a version that lists every topic of a group".to_string() } else { format!("Its offsets were not read: {error}") });
                    Vec::new()
                }
            };
            found.push(Found { name: name.clone(), protocol_type: protocol_type.clone(), described, commits, problem: (!problems.is_empty()).then(|| problems.join(". ")) });
        }
    }
    found
}

/// The next offset of each of `wanted`, through the crate's client. What could not be read is
/// absent, and the second value says whether anything was left out.
async fn latest_offsets(connection: &Connection, secret: &str, wanted: BTreeSet<(String, i32)>) -> (HashMap<(String, i32), i64>, Vec<String>) {
    let mut notes = Vec::new();
    if wanted.is_empty() {
        return (HashMap::new(), notes);
    }
    let client = match kafka::connect(connection, secret).await {
        Ok(client) => client,
        Err(error) => return (HashMap::new(), vec![format!("The partitions' latest offsets were not read, so no lag is shown: {error}")]),
    };
    if wanted.len() > MAX_PARTITIONS_COUNTED {
        notes.push(format!("The latest offset was read for the first {MAX_PARTITIONS_COUNTED} of {} partitions; the lag of the rest is not known.", wanted.len()));
    }
    let asked = wanted.into_iter().take(MAX_PARTITIONS_COUNTED).map(|(topic, partition)| {
        let client = &client;
        async move {
            let reading = async { kafka::partition(client, &topic, partition).await?.get_offset(OffsetAt::Latest).await.map_err(|error| error.to_string()) };
            let offset = tokio::time::timeout(OFFSET_WAIT, reading).await.ok().and_then(Result::ok);
            ((topic, partition), offset)
        }
    });
    let answers = futures_util::future::join_all(asked).await;
    let missing = answers.iter().filter(|(_, offset)| offset.is_none()).count();
    if missing > 0 {
        // A topic that was deleted keeps its groups' offsets until they expire.
        notes.push(format!("The latest offset of {missing} partitions could not be read (a deleted topic, or a partition without a leader); their lag is not known."));
    }
    (answers.into_iter().filter_map(|(key, offset)| Some((key, offset?))).collect(), notes)
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Every consumer group of the cluster, with its members and its lag.
pub async fn all(connection: &Connection, secret: &str) -> Result<ConsumerGroups, String> {
    let dialed = bootstrap(connection, secret).await?;
    let mut notes: Vec<String> = Vec::new();
    let mut addresses = brokers(&dialed, connection.kind).await;
    if addresses.len() > MAX_BROKERS {
        notes.push(format!("Only the first {MAX_BROKERS} of {} brokers were asked for their groups.", addresses.len()));
        addresses.truncate(MAX_BROKERS);
    }

    // Each broker lists the groups it coordinates, so each is asked about its own.
    let per_broker = addresses.iter().map(|address| {
        let dialed = &dialed;
        async move {
            let own;
            let wire = if *address == dialed.address {
                &dialed.wire
            } else {
                own = open(address, dialed.tls, dialed.sasl.clone()).await?;
                &own
            };
            let listed = ask(wire, proto::ListGroups, "ListGroups").await.map_err(|error| if unsupported(&error) { "it does not answer ListGroups".to_string() } else { error.to_string() })?.0;
            match listed.error {
                0 => {}
                proto::COORDINATOR_LOAD_IN_PROGRESS | proto::COORDINATOR_NOT_AVAILABLE => return Err("its group coordinator is still starting".to_string()),
                code => return Err(proto::error_name(code)),
            }
            let mut names = listed.groups;
            names.sort();
            let cut = names.len() > MAX_GROUPS;
            names.truncate(MAX_GROUPS);
            Ok::<(Vec<Found>, bool), String>((found_on(wire, names).await, cut))
        }
    });
    let mut found: Vec<Found> = Vec::new();
    let mut failures: Vec<String> = Vec::new();
    for (address, answer) in addresses.iter().zip(futures_util::future::join_all(per_broker).await) {
        match answer {
            Ok((groups, cut)) => {
                if cut {
                    notes.push(format!("{address} coordinates more than {MAX_GROUPS} groups; only the first {MAX_GROUPS} by name are shown."));
                }
                found.extend(groups);
            }
            Err(error) => failures.push(format!("{address}: {error}")),
        }
    }
    if found.is_empty() && failures.len() == addresses.len() {
        return Err(format!("The consumer groups could not be listed. {}", failures.join("; ")));
    }
    notes.extend(failures.into_iter().map(|failure| format!("The groups this broker coordinates are missing — {failure}")));

    // The same name from two brokers is one group caught while its coordinator moved.
    found.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| b.commits.len().cmp(&a.commits.len())));
    found.dedup_by(|later, first| later.name == first.name);

    let (latest, more) = latest_offsets(connection, secret, partitions_of(&found)).await;
    notes.extend(more);
    let mut groups: Vec<ConsumerGroup> = found.iter().map(|group| assemble(group, &latest)).collect();
    sort(&mut groups);
    Ok(ConsumerGroups { groups, notes, read_at: now_ms() })
}

/// One group, asked of its coordinator: what the window re-reads while the group is open.
pub async fn one(connection: &Connection, secret: &str, name: &str) -> Result<ConsumerGroups, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Say which consumer group".to_string());
    }
    let dialed = bootstrap(connection, secret).await?;
    let coordinator = ask(&dialed.wire, proto::FindCoordinator(name.to_string()), "FindCoordinator").await.map_err(|error| error.to_string())?.0;
    match coordinator.error {
        0 => {}
        proto::COORDINATOR_LOAD_IN_PROGRESS | proto::COORDINATOR_NOT_AVAILABLE => return Err("The group coordinator is still starting: try again in a moment".to_string()),
        code => return Err(format!("The coordinator of {name} was not found: {}{}", proto::error_name(code), if coordinator.message.is_empty() { String::new() } else { format!(" ({})", coordinator.message) })),
    }
    let address = format!("{}:{}", coordinator.host, coordinator.port);
    let own;
    // Event Hubs has the one endpoint, whatever name it gives its coordinator.
    let wire = if connection.kind == Kind::EventHubs || address == dialed.address {
        &dialed.wire
    } else {
        own = open(&address, dialed.tls, dialed.sasl.clone()).await?;
        &own
    };
    let found = found_on(wire, vec![(name.to_string(), String::new())]).await;
    let (latest, notes) = latest_offsets(connection, secret, partitions_of(&found)).await;
    Ok(ConsumerGroups { groups: found.iter().map(|group| assemble(group, &latest)).collect(), notes, read_at: now_ms() })
}

/// The groups that read one topic, in the shape every broker's consumers are listed.
pub async fn readers(connection: &Connection, secret: &str, topic: &str) -> Result<Vec<Group>, String> {
    Ok(readers_of(&all(connection, secret).await?.groups, topic))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::messaging::kafka_wire::Member;
    use crate::messaging::Spec;

    fn commit(topic: &str, partition: i32, offset: i64) -> Commit {
        Commit { topic: topic.into(), partition, offset, error: 0 }
    }

    fn member(client: &str, host: &str, assigned: &[(&str, &[i32])]) -> Member {
        Member { id: format!("{client}-1"), instance: String::new(), client_id: client.into(), host: host.into(), assigned: assigned.iter().map(|(topic, partitions)| (topic.to_string(), partitions.to_vec())).collect() }
    }

    fn described(state: &str, members: Vec<Member>) -> Described {
        Described { error: 0, name: "orders-billing".into(), state: state.into(), protocol_type: "consumer".into(), assignor: "range".into(), members }
    }

    fn latest(entries: &[(&str, i32, i64)]) -> HashMap<(String, i32), i64> {
        entries.iter().map(|(topic, partition, offset)| ((topic.to_string(), *partition), *offset)).collect()
    }

    #[test]
    fn lag_is_what_the_partition_holds_past_what_the_group_committed() {
        let found = Found {
            name: "orders-billing".into(),
            protocol_type: "consumer".into(),
            described: Some(described("Stable", vec![member("billing", "10.0.0.12", &[("orders", &[0, 1])]), member("billing-b", "", &[("customers", &[0])])])),
            commits: vec![commit("orders", 1, 90), commit("orders", 0, 300), commit("customers", 0, 12)],
            problem: None,
        };
        let group = assemble(&found, &latest(&[("orders", 0, 340), ("orders", 1, 90), ("customers", 0, 20)]));
        assert_eq!((group.state.as_str(), group.assignor.as_str(), group.protocol_type.as_str()), ("Stable", "range", "consumer"));
        assert_eq!((group.lag, group.lag_partial, group.unread), (Some(48), false, false));
        // Topics by name, partitions by number.
        assert_eq!(group.topics.iter().map(|topic| (topic.name.as_str(), topic.lag)).collect::<Vec<_>>(), vec![("customers", Some(8)), ("orders", Some(40))]);
        let orders = &group.topics[1].partitions;
        assert_eq!(orders[0], PartitionLag { partition: 0, committed: Some(300), latest: Some(340), lag: Some(40), member: Some("billing · 10.0.0.12".into()) });
        assert_eq!((orders[1].partition, orders[1].lag), (1, Some(0)));
        assert_eq!(group.topics[0].partitions[0].member.as_deref(), Some("billing-b"));
        assert_eq!(group.members.as_ref().map(Vec::len), Some(2));
        assert_eq!(group.members.as_ref().unwrap()[0].assigned, vec![Assigned { topic: "orders".into(), partitions: vec![0, 1] }]);
    }

    #[test]
    fn what_is_not_known_is_not_zero() {
        let found = Found {
            name: "orders-audit".into(),
            described: Some(described("Stable", vec![member("audit", "10.0.0.4", &[("orders", &[0, 1, 2])])])),
            // Nothing committed on partition 1 (−1), nothing at all on 2, and a topic whose latest
            // offsets are gone.
            commits: vec![commit("orders", 0, 10), commit("orders", 1, -1), commit("retired", 0, 5)],
            ..Default::default()
        };
        let group = assemble(&found, &latest(&[("orders", 0, 25), ("orders", 1, 7), ("orders", 2, 7)]));
        let orders = &group.topics[0];
        assert_eq!(orders.partitions.iter().map(|row| (row.committed, row.lag)).collect::<Vec<_>>(), vec![(Some(10), Some(15)), (None, None), (None, None)]);
        assert_eq!(orders.lag, Some(15));
        let retired = &group.topics[1];
        assert_eq!((retired.partitions[0].committed, retired.partitions[0].latest, retired.lag), (Some(5), None, None));
        assert_eq!((group.lag, group.lag_partial), (Some(15), true));

        // No latest offsets at all: no lag, rather than a lag of zero.
        let blind = assemble(&found, &HashMap::new());
        assert_eq!((blind.lag, blind.lag_partial, blind.unread), (None, true, false));
        // A commit ahead of a latest offset read a moment earlier is no lag, not a negative one.
        assert_eq!(lag_of(Some(12), Some(10)), Some(0));
    }

    #[test]
    fn a_group_with_lag_and_nobody_reading_stands_out() {
        let waiting = Found { name: "orders-mailer".into(), described: Some(described("Empty", vec![])), commits: vec![commit("orders", 0, 10)], ..Default::default() };
        let group = assemble(&waiting, &latest(&[("orders", 0, 500)]));
        assert_eq!((group.lag, group.unread, group.members.as_ref().map(Vec::len)), (Some(490), true, Some(0)));
        // Caught up with no members is only an idle group.
        assert!(!assemble(&waiting, &latest(&[("orders", 0, 10)])).unread);
        // Members that could not be read are not «no members».
        let refused = Found { described: None, problem: Some("Its members were not read: GroupAuthorizationFailed".into()), ..waiting.clone() };
        let group = assemble(&refused, &latest(&[("orders", 0, 500)]));
        assert_eq!((group.members, group.unread, group.state.as_str(), group.lag), (None, false, "", Some(490)));
        assert!(group.problem.unwrap().contains("GroupAuthorizationFailed"));

        let mut groups = vec![
            ConsumerGroup { name: "b".into(), lag: Some(5), ..Default::default() },
            ConsumerGroup { name: "a".into(), lag: None, ..Default::default() },
            ConsumerGroup { name: "c".into(), lag: Some(900), ..Default::default() },
            ConsumerGroup { name: "d".into(), lag: Some(3), unread: true, ..Default::default() },
        ];
        sort(&mut groups);
        assert_eq!(groups.iter().map(|group| group.name.as_str()).collect::<Vec<_>>(), vec!["d", "c", "b", "a"]);
    }

    #[test]
    fn a_topic_lists_the_groups_that_read_it_and_the_offsets_asked_for_are_each_once() {
        let billing = Found { name: "orders-billing".into(), described: Some(described("Stable", vec![member("billing", "10.0.0.12", &[("orders", &[0, 1])])])), commits: vec![commit("orders", 0, 300), commit("customers", 0, 3)], ..Default::default() };
        let mailer = Found { name: "customers-mailer".into(), described: None, commits: vec![commit("customers", 0, 1)], ..Default::default() };
        let wanted = partitions_of(&[billing.clone(), mailer.clone()]);
        assert_eq!(wanted.into_iter().collect::<Vec<_>>(), vec![("customers".to_string(), 0), ("orders".to_string(), 0), ("orders".to_string(), 1)]);

        let offsets = latest(&[("orders", 0, 310), ("orders", 1, 4), ("customers", 0, 9)]);
        let groups = vec![assemble(&billing, &offsets), assemble(&mailer, &offsets)];
        let on_orders = readers_of(&groups, "orders");
        assert_eq!(on_orders.len(), 1);
        assert_eq!((on_orders[0].name.as_str(), on_orders[0].pending, on_orders[0].detail.as_str()), ("orders-billing", Some(10), "Stable · 1 members · 2 partitions"));
        let on_customers = readers_of(&groups, "customers");
        assert_eq!(on_customers.iter().map(|group| (group.name.as_str(), group.pending)).collect::<Vec<_>>(), vec![("orders-billing", Some(6)), ("customers-mailer", Some(8))]);
        assert_eq!(on_customers[1].detail, "state unknown · members unknown · 1 partitions");
        assert!(readers_of(&groups, "invoices").is_empty());
    }

    /// A stand-in for a broker: it reads framed requests and answers each API with fixed bytes in
    /// the layout of the version it was asked in, recording what it was asked. It offers the
    /// versions a real broker would for the group requests; `newer` is a broker that also has
    /// `ConsumerGroupDescribe` and a group only that request knows.
    async fn stand_in(newer: bool) -> (String, std::sync::Arc<std::sync::Mutex<Vec<(i16, i16, Vec<u8>)>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = asked.clone();
        tokio::spawn(async move {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            loop {
                let mut length = [0u8; 4];
                if socket.read_exact(&mut length).await.is_err() {
                    return;
                }
                let mut frame = vec![0u8; i32::from_be_bytes(length) as usize];
                socket.read_exact(&mut frame).await.unwrap();
                let (key, version) = (i16::from_be_bytes([frame[0], frame[1]]), i16::from_be_bytes([frame[2], frame[3]]));
                let correlation = &frame[4..8];
                // The header ends after the client id (and, for ApiVersions v3, its tagged fields).
                let client = i16::from_be_bytes([frame[8], frame[9]]).max(0) as usize;
                seen.lock().unwrap().push((key, version, frame[10 + client..].to_vec()));
                let body: Vec<u8> = match (key, version) {
                    // ApiVersions: only v0 is spoken; anything newer is refused in v0's layout.
                    (18, 0) => [&[0, 0][..], &[0, 0, 0, if newer { 7 } else { 6 }], &[0, 18, 0, 0, 0, 0], &[0, 3, 0, 0, 0, 4], &[0, 16, 0, 0, 0, 4], &[0, 15, 0, 0, 0, 5], &[0, 10, 0, 0, 0, 4], &[0, 9, 0, 1, 0, 9], if newer { &[0, 69, 0, 0, 0, 1] } else { &[] }].concat(),
                    (18, _) => vec![0, 35, 0, 0, 0, 0],
                    // ListGroups v2.
                    (16, 2) => [&[0, 0, 0, 0][..], &[0, 0], &[0, 0, 0, 2], b"\x00\x0eorders-billing\x00\x08consumer", b"\x00\x0dorders-mailer\x00\x08consumer"].concat(),
                    // To the classic request a group of the newer protocol is a dead one with nobody in it.
                    (15, 4) if newer => [&[0, 0, 0, 0][..], &[0, 0, 0, 1], &[0, 0], b"\x00\x0dorders-stream\x00\x04Dead\x00\x00\x00\x00", &[0, 0, 0, 0], &[0x80, 0, 0, 0]].concat(),
                    // ConsumerGroupDescribe v0: the same group, stable, one member on orders/2.
                    (69, 0) => [
                        &[0, 0, 0, 0][..],
                        &[2],
                        &[0, 0],
                        &[0],
                        b"\x0eorders-stream\x07Stable",
                        &[0, 0, 0, 1],
                        &[0, 0, 0, 1],
                        b"\x08uniform",
                        &[2],
                        b"\x04s-1",
                        &[0],
                        &[0],
                        &[0, 0, 0, 1],
                        b"\x07stream\x0a/10.0.0.9",
                        &[2],
                        b"\x07orders",
                        &[0],
                        &[2],
                        &[9u8; 16],
                        b"\x07orders",
                        &[2, 0, 0, 0, 2],
                        &[0],
                        &[0],
                        &[1],
                        &[0],
                        &[0],
                        &[0x80, 0, 0, 0],
                        &[0],
                        &[0],
                    ]
                    .concat(),
                    // DescribeGroups v4: one stable group with a member on orders/0, one empty.
                    (15, 4) => {
                        let assignment: &[u8] = b"\x00\x01\x00\x00\x00\x01\x00\x06orders\x00\x00\x00\x01\x00\x00\x00\x00\xff\xff\xff\xff";
                        [
                            &[0, 0, 0, 0][..],
                            &[0, 0, 0, 2],
                            &[0, 0],
                            b"\x00\x0eorders-billing\x00\x06Stable\x00\x08consumer\x00\x05range",
                            &[0, 0, 0, 1],
                            b"\x00\x09billing-1\xff\xff\x00\x07billing\x00\x0a/10.0.0.12",
                            &[0, 0, 0, 0],
                            &(assignment.len() as i32).to_be_bytes(),
                            assignment,
                            &[0x80, 0, 0, 0],
                            &[0, 0],
                            b"\x00\x0dorders-mailer\x00\x05Empty\x00\x08consumer\x00\x00",
                            &[0, 0, 0, 0],
                            &[0x80, 0, 0, 0],
                        ]
                        .concat()
                    }
                    // OffsetFetch v5: both groups committed 300 on orders/0.
                    (9, 5) => [&[0, 0, 0, 0][..], &[0, 0, 0, 1], b"\x00\x06orders", &[0, 0, 0, 1], &[0, 0, 0, 0], &[0, 0, 0, 0, 0, 0, 0x01, 0x2c], &[0, 0, 0, 3], &[0xff, 0xff], &[0, 0], &[0, 0]].concat(),
                    // FindCoordinator v2: this same stand-in.
                    (10, 2) => [&[0, 0, 0, 0][..], &[0, 0], &[0xff, 0xff], &[0, 0, 0, 1], b"\x00\x09127.0.0.1", &(port as i32).to_be_bytes()].concat(),
                    other => panic!("the stand-in was asked {other:?}"),
                };
                // A flexible version's answer carries tagged fields in its header too: none.
                let header: &[u8] = if key == 69 { &[0] } else { &[] };
                let mut answer = ((4 + header.len() + body.len()) as i32).to_be_bytes().to_vec();
                answer.extend_from_slice(correlation);
                answer.extend_from_slice(header);
                answer.extend_from_slice(&body);
                socket.write_all(&answer).await.unwrap();
            }
        });
        (format!("127.0.0.1:{port}"), asked)
    }

    #[tokio::test]
    async fn the_group_requests_cross_a_socket_and_come_back_read() {
        let (address, asked) = stand_in(false).await;
        let wire = open(&address, false, None).await.unwrap();

        let listed = ask(&wire, proto::ListGroups, "ListGroups").await.unwrap().0;
        assert_eq!(listed.groups.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), vec!["orders-billing", "orders-mailer"]);
        let coordinator = ask(&wire, proto::FindCoordinator("orders-billing".into()), "FindCoordinator").await.unwrap().0;
        assert_eq!(format!("{}:{}", coordinator.host, coordinator.port), address);

        let found = found_on(&wire, listed.groups).await;
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|group| group.problem.is_none()), "{found:?}");
        let latest = latest(&[("orders", 0, 340)]);
        let billing = assemble(&found[0], &latest);
        assert_eq!((billing.state.as_str(), billing.lag, billing.unread), ("Stable", Some(40), false));
        assert_eq!(billing.topics[0].partitions[0].member.as_deref(), Some("billing · 10.0.0.12"));
        let mailer = assemble(&found[1], &latest);
        assert_eq!((mailer.state.as_str(), mailer.lag, mailer.unread, mailer.members.as_ref().map(Vec::len)), ("Empty", Some(40), true, Some(0)));

        // Each went out in the highest version both sides speak, with the body this module writes;
        // the request the stand-in does not offer was never sent.
        let asked = asked.lock().unwrap();
        let sent = |key: i16| asked.iter().filter(|(k, _, _)| *k == key).map(|(_, version, body)| (*version, body.clone())).collect::<Vec<_>>();
        assert_eq!(sent(16), vec![(2, vec![])]);
        assert_eq!(sent(10), vec![(2, b"\x00\x0eorders-billing\x00".to_vec())]);
        assert_eq!(sent(15), vec![(4, b"\x00\x00\x00\x02\x00\x0eorders-billing\x00\x0dorders-mailer\x00".to_vec())]);
        assert_eq!(sent(9).iter().map(|(version, _)| *version).collect::<Vec<_>>(), vec![5, 5]);
        assert!(sent(9).contains(&(5, b"\x00\x0dorders-mailer\xff\xff\xff\xff".to_vec())));
        assert!(sent(69).is_empty());
    }

    #[tokio::test]
    async fn a_group_of_the_newer_protocol_is_described_by_its_own_request() {
        let (address, asked) = stand_in(true).await;
        let wire = open(&address, false, None).await.unwrap();
        let found = found_on(&wire, vec![("orders-stream".to_string(), "consumer".to_string())]).await;
        assert!(found[0].problem.is_none(), "{found:?}");
        let group = assemble(&found[0], &latest(&[("orders", 0, 340), ("orders", 2, 8)]));
        assert_eq!((group.state.as_str(), group.assignor.as_str(), group.members.as_ref().map(Vec::len)), ("Stable", "uniform", Some(1)));
        // Committed on orders/0, and holding orders/2 with nothing committed there yet.
        assert_eq!(group.topics[0].partitions.iter().map(|row| (row.partition, row.committed, row.member.as_deref())).collect::<Vec<_>>(), vec![(0, Some(300), None), (2, None, Some("stream · 10.0.0.9"))]);
        assert_eq!((group.lag, group.lag_partial, group.unread), (Some(40), true, false));

        // Asked the classic way first, then — in a flexible version, tagged fields after the
        // header's client id — the newer one.
        let asked = asked.lock().unwrap();
        let keys: Vec<i16> = asked.iter().map(|(key, _, _)| *key).filter(|key| *key != 18).collect();
        assert_eq!(keys, vec![15, 69, 9]);
        let (_, version, body) = asked.iter().find(|(key, _, _)| *key == 69).unwrap();
        assert_eq!((*version, body.as_slice()), (0, &b"\x00\x02\x0eorders-stream\x00\x00"[..]));
    }

    #[tokio::test]
    async fn a_broker_that_is_not_there_is_said_with_its_address() {
        // A port nothing listens on: bound, read, and let go.
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let error = open(&format!("127.0.0.1:{port}"), false, None).await.err().unwrap();
        assert!(error.starts_with(&format!("Could not connect to 127.0.0.1:{port}")), "{error}");
        let connection = Connection { id: "c".into(), workspace_id: "w".into(), name: "c".into(), kind: Kind::Kafka, spec: Spec { brokers: format!("127.0.0.1:{port}"), ..Default::default() }, created_at: String::new(), updated_at: String::new() };
        assert!(all(&connection, "").await.is_err());
        assert!(one(&connection, "", " ").await.unwrap_err().contains("which consumer group"));
    }

    /// Against a real broker: `CF_MSG_KAFKA=127.0.0.1:39092 cargo test --lib messaging::kafka_groups -- --ignored --nocapture`.
    /// It only reads, so it shows what the broker already has: run it against one where some
    /// consumer has committed to see more than an empty list.
    #[tokio::test]
    #[ignore = "needs a Kafka broker (CF_MSG_KAFKA)"]
    async fn live_the_groups_of_a_broker_are_listed_with_their_lag() {
        let Ok(brokers) = std::env::var("CF_MSG_KAFKA") else { return };
        let connection = Connection { id: "c".into(), workspace_id: "w".into(), name: "c".into(), kind: Kind::Kafka, spec: Spec { brokers, ..Default::default() }, created_at: String::new(), updated_at: String::new() };
        let listed = all(&connection, "").await.unwrap();
        println!("{} groups, notes: {:?}", listed.groups.len(), listed.notes);
        for group in &listed.groups {
            println!("{} · {} · members {:?} · lag {:?}", group.name, group.state, group.members.as_ref().map(Vec::len), group.lag);
            let again = one(&connection, "", &group.name).await.unwrap();
            assert_eq!(again.groups.len(), 1);
            assert_eq!(again.groups[0].name, group.name);
            assert_eq!(again.groups[0].topics.len(), group.topics.len());
        }
    }
}
