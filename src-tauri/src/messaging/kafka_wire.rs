//! The part of Kafka's protocol that says who consumes: `ListGroups`, `DescribeGroups`,
//! `FindCoordinator`, `OffsetFetch`, and `ConsumerGroupDescribe` for the groups of the newer
//! rebalance protocol. `rskafka` frames, negotiates versions and signs in, but sends none of these;
//! here are their bodies, written and read by hand from the protocol's message definitions.
//!
//! Each request names the versions it can speak and the connection picks the highest one the
//! broker also speaks. All but `ConsumerGroupDescribe` stop before the first «flexible» version
//! (compact strings, tagged fields): the older layouts say everything that is shown, and every
//! broker from 0.10.2 to 4.x — and Event Hubs' Kafka endpoint — still answers them.
//!
//! Only bytes in and out, so every layout is tested against fixtures written from the definitions.

use std::io::{Cursor, Read, Write};

use rskafka::protocol::api_key::ApiKey;
use rskafka::protocol::api_version::{ApiVersion, ApiVersionRange};
use rskafka::protocol::messages::{ReadVersionedError, ReadVersionedType, RequestBody, WriteVersionedError, WriteVersionedType};
use rskafka::protocol::primitives::Int16;
use rskafka::protocol::traits::{ReadError, WriteError};

const fn versions(min: i16, max: i16) -> ApiVersionRange {
    ApiVersionRange::new(ApiVersion(Int16(min)), ApiVersion(Int16(max)))
}

// ---------------------------------------------------------------------------------------- Bytes

/// A response body, read front to back.
pub struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Reader { bytes, at: 0 }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self.at.checked_add(count).filter(|end| *end <= self.bytes.len()).ok_or_else(|| format!("the answer ends at byte {} where {count} more were expected", self.bytes.len()))?;
        let slice = &self.bytes[self.at..end];
        self.at = end;
        Ok(slice)
    }

    fn i16(&mut self) -> Result<i16, String> {
        Ok(i16::from_be_bytes(self.take(2)?.try_into().unwrap_or_default()))
    }

    fn i32(&mut self) -> Result<i32, String> {
        Ok(i32::from_be_bytes(self.take(4)?.try_into().unwrap_or_default()))
    }

    fn i64(&mut self) -> Result<i64, String> {
        Ok(i64::from_be_bytes(self.take(8)?.try_into().unwrap_or_default()))
    }

    fn text(&mut self, length: usize) -> Result<String, String> {
        Ok(String::from_utf8_lossy(self.take(length)?).into_owned())
    }

    /// `STRING` and `NULLABLE_STRING`: a null one reads as empty — nothing shown tells them apart.
    fn string(&mut self) -> Result<String, String> {
        match self.i16()? {
            length if length < 0 => Ok(String::new()),
            length => self.text(length as usize),
        }
    }

    /// `BYTES`, null as empty.
    fn bytes(&mut self) -> Result<&'a [u8], String> {
        match self.i32()? {
            length if length < 0 => Ok(&[]),
            length => self.take(length as usize),
        }
    }

    /// How many elements an `ARRAY` announces; a null array has none. An array cannot have more
    /// elements than the answer has bytes left, so a misread length fails here instead of
    /// reserving memory for it.
    fn count(&mut self) -> Result<usize, String> {
        let count = self.i32()?.max(0) as usize;
        self.fits(count)
    }

    fn fits(&self, count: usize) -> Result<usize, String> {
        if count > self.bytes.len() - self.at {
            return Err(format!("the answer announces {count} elements with {} bytes left", self.bytes.len() - self.at));
        }
        Ok(count)
    }

    fn unsigned_varint(&mut self) -> Result<u32, String> {
        let mut value = 0u32;
        for shift in (0..35).step_by(7) {
            let byte = self.take(1)?[0];
            value |= u32::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Ok(value);
            }
        }
        Err("a varint is longer than five bytes".to_string())
    }

    /// `COMPACT_STRING` and `COMPACT_NULLABLE_STRING`: the length plus one, zero for null.
    fn compact_string(&mut self) -> Result<String, String> {
        match self.unsigned_varint()? {
            0 => Ok(String::new()),
            length => self.text(length as usize - 1),
        }
    }

    fn compact_count(&mut self) -> Result<usize, String> {
        let count = self.unsigned_varint()?.saturating_sub(1) as usize;
        self.fits(count)
    }

    /// The tagged fields that close every structure of a flexible version: none are needed.
    fn skip_tagged(&mut self) -> Result<(), String> {
        for _ in 0..self.unsigned_varint()? {
            self.unsigned_varint()?;
            let size = self.unsigned_varint()? as usize;
            self.take(size)?;
        }
        Ok(())
    }

    /// A layout that was read right leaves nothing behind; one that was not must not be shown.
    fn done(&self) -> Result<(), String> {
        match self.bytes.len() - self.at {
            0 => Ok(()),
            left => Err(format!("{left} bytes of the answer were not understood")),
        }
    }
}

fn put_string(out: &mut Vec<u8>, text: &str) {
    out.extend_from_slice(&(text.len().min(i16::MAX as usize) as i16).to_be_bytes());
    out.extend_from_slice(&text.as_bytes()[..text.len().min(i16::MAX as usize)]);
}

fn put_unsigned_varint(out: &mut Vec<u8>, mut value: u32) {
    while value >= 0x80 {
        out.push((value as u8 & 0x7f) | 0x80);
        value >>= 7;
    }
    out.push(value as u8);
}

fn put_compact_string(out: &mut Vec<u8>, text: &str) {
    put_unsigned_varint(out, text.len() as u32 + 1);
    out.extend_from_slice(text.as_bytes());
}

// ----------------------------------------------------------------------------------- ListGroups

/// What one broker coordinates: every group's name and what kind of client made it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Listed {
    pub error: i16,
    /// Name and protocol type (`consumer` for consumers, `connect` for Kafka Connect, empty for a
    /// group that only stores offsets).
    pub groups: Vec<(String, String)>,
}

/// `ListGroups` v0–v2 has no fields.
pub fn encode_list_groups(_version: i16) -> Vec<u8> {
    Vec::new()
}

pub fn decode_list_groups(bytes: &[u8], version: i16) -> Result<Listed, String> {
    let mut reader = Reader::new(bytes);
    if version >= 1 {
        reader.i32()?; // throttle_time_ms
    }
    let error = reader.i16()?;
    let mut groups = Vec::new();
    for _ in 0..reader.count()? {
        groups.push((reader.string()?, reader.string()?));
    }
    reader.done()?;
    Ok(Listed { error, groups })
}

// ------------------------------------------------------------------------------- DescribeGroups

/// One member of a group.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Member {
    pub id: String,
    /// `group.instance.id`, when the member is a static one.
    pub instance: String,
    pub client_id: String,
    pub host: String,
    /// The topics and partitions it was given.
    pub assigned: Vec<(String, Vec<i32>)>,
}

/// A group as its coordinator describes it.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Described {
    pub error: i16,
    pub name: String,
    /// `Stable`, `Empty`, `Dead`, `PreparingRebalance`, `CompletingRebalance`; `Assigning` and
    /// `Reconciling` too in the newer protocol.
    pub state: String,
    pub protocol_type: String,
    /// The assignor in use: `range`, `cooperative-sticky`, `uniform`.
    pub assignor: String,
    pub members: Vec<Member>,
}

pub fn encode_describe_groups(groups: &[String], version: i16) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(groups.len() as i32).to_be_bytes());
    for group in groups {
        put_string(&mut out, group);
    }
    if version >= 3 {
        out.push(0); // include_authorized_operations
    }
    out
}

pub fn decode_describe_groups(bytes: &[u8], version: i16) -> Result<Vec<Described>, String> {
    let mut reader = Reader::new(bytes);
    if version >= 1 {
        reader.i32()?; // throttle_time_ms
    }
    let mut groups = Vec::new();
    for _ in 0..reader.count()? {
        let error = reader.i16()?;
        let name = reader.string()?;
        let state = reader.string()?;
        let protocol_type = reader.string()?;
        let assignor = reader.string()?;
        let mut members = Vec::new();
        for _ in 0..reader.count()? {
            let id = reader.string()?;
            let instance = if version >= 4 { reader.string()? } else { String::new() };
            let client_id = reader.string()?;
            let host = reader.string()?;
            reader.bytes()?; // member_metadata: its subscription, which the assignment already says
            let assignment = reader.bytes()?;
            // Only a consumer's assignment has this layout; Kafka Connect's is its own.
            let assigned = if protocol_type == "consumer" { decode_assignment(assignment).unwrap_or_default() } else { Vec::new() };
            members.push(Member { id, instance, client_id, host: host.trim_start_matches('/').to_string(), assigned });
        }
        if version >= 3 {
            reader.i32()?; // authorized_operations
        }
        groups.push(Described { error, name, state, protocol_type, assignor, members });
    }
    reader.done()?;
    Ok(groups)
}

/// `ConsumerProtocolAssignment`: what a consumer was given, as the group leader wrote it.
pub fn decode_assignment(bytes: &[u8]) -> Result<Vec<(String, Vec<i32>)>, String> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let mut reader = Reader::new(bytes);
    reader.i16()?; // version
    let mut assigned = Vec::new();
    for _ in 0..reader.count()? {
        let topic = reader.string()?;
        let mut partitions = Vec::new();
        for _ in 0..reader.count()? {
            partitions.push(reader.i32()?);
        }
        partitions.sort_unstable();
        assigned.push((topic, partitions));
    }
    // `user_data` follows and is the assignor's own business.
    assigned.sort();
    Ok(assigned)
}

// ------------------------------------------------------------------------------ FindCoordinator

/// The broker that keeps a group.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Coordinator {
    pub error: i16,
    pub message: String,
    pub node: i32,
    pub host: String,
    pub port: i32,
}

pub fn encode_find_coordinator(group: &str, version: i16) -> Vec<u8> {
    let mut out = Vec::new();
    put_string(&mut out, group);
    if version >= 1 {
        out.push(0); // key_type: a group, not a transaction
    }
    out
}

pub fn decode_find_coordinator(bytes: &[u8], version: i16) -> Result<Coordinator, String> {
    let mut reader = Reader::new(bytes);
    if version >= 1 {
        reader.i32()?; // throttle_time_ms
    }
    let error = reader.i16()?;
    let message = if version >= 1 { reader.string()? } else { String::new() };
    let coordinator = Coordinator { error, message, node: reader.i32()?, host: reader.string()?, port: reader.i32()? };
    reader.done()?;
    Ok(coordinator)
}

// ---------------------------------------------------------------------------------- OffsetFetch

/// Where a group committed on one partition.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Commit {
    pub topic: String,
    pub partition: i32,
    /// −1 when the group has committed nothing there.
    pub offset: i64,
    pub error: i16,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Committed {
    pub error: i16,
    pub commits: Vec<Commit>,
}

/// Every topic the group has offsets for: a null topic list, which is what v2 added.
pub fn encode_offset_fetch(group: &str, _version: i16) -> Vec<u8> {
    let mut out = Vec::new();
    put_string(&mut out, group);
    out.extend_from_slice(&(-1i32).to_be_bytes());
    out
}

pub fn decode_offset_fetch(bytes: &[u8], version: i16) -> Result<Committed, String> {
    let mut reader = Reader::new(bytes);
    if version >= 3 {
        reader.i32()?; // throttle_time_ms
    }
    let mut commits = Vec::new();
    for _ in 0..reader.count()? {
        let topic = reader.string()?;
        for _ in 0..reader.count()? {
            let partition = reader.i32()?;
            let offset = reader.i64()?;
            if version >= 5 {
                reader.i32()?; // committed_leader_epoch
            }
            reader.string()?; // metadata
            let error = reader.i16()?;
            commits.push(Commit { topic: topic.clone(), partition, offset, error });
        }
    }
    let error = if version >= 2 { reader.i16()? } else { 0 };
    reader.done()?;
    Ok(Committed { error, commits })
}

// ------------------------------------------------------------------------ ConsumerGroupDescribe

pub fn encode_consumer_group_describe(groups: &[String]) -> Vec<u8> {
    let mut out = Vec::new();
    put_unsigned_varint(&mut out, groups.len() as u32 + 1);
    for group in groups {
        put_compact_string(&mut out, group);
    }
    out.push(0); // include_authorized_operations
    out.push(0); // no tagged fields
    out
}

/// v0 of the answer. Its groups read into the same [`Described`] as a classic group's.
pub fn decode_consumer_group_describe(bytes: &[u8]) -> Result<Vec<Described>, String> {
    fn assignment(reader: &mut Reader<'_>) -> Result<Vec<(String, Vec<i32>)>, String> {
        let mut assigned = Vec::new();
        for _ in 0..reader.compact_count()? {
            reader.take(16)?; // topic_id
            let topic = reader.compact_string()?;
            let mut partitions = Vec::new();
            for _ in 0..reader.compact_count()? {
                partitions.push(reader.i32()?);
            }
            partitions.sort_unstable();
            reader.skip_tagged()?;
            assigned.push((topic, partitions));
        }
        reader.skip_tagged()?;
        assigned.sort();
        Ok(assigned)
    }

    let mut reader = Reader::new(bytes);
    reader.i32()?; // throttle_time_ms
    let mut groups = Vec::new();
    for _ in 0..reader.compact_count()? {
        let error = reader.i16()?;
        reader.compact_string()?; // error_message
        let name = reader.compact_string()?;
        let state = reader.compact_string()?;
        reader.i32()?; // group_epoch
        reader.i32()?; // assignment_epoch
        let assignor = reader.compact_string()?;
        let mut members = Vec::new();
        for _ in 0..reader.compact_count()? {
            let id = reader.compact_string()?;
            let instance = reader.compact_string()?;
            reader.compact_string()?; // rack_id
            reader.i32()?; // member_epoch
            let client_id = reader.compact_string()?;
            let host = reader.compact_string()?;
            for _ in 0..reader.compact_count()? {
                reader.compact_string()?; // subscribed_topic_names
            }
            reader.compact_string()?; // subscribed_topic_regex
            let assigned = assignment(&mut reader)?;
            assignment(&mut reader)?; // target_assignment: where a rebalance is heading
            reader.skip_tagged()?;
            members.push(Member { id, instance, client_id, host: host.trim_start_matches('/').to_string(), assigned });
        }
        reader.i32()?; // authorized_operations
        reader.skip_tagged()?;
        groups.push(Described { error, name, state, protocol_type: "consumer".to_string(), assignor, members });
    }
    reader.skip_tagged()?;
    reader.done()?;
    Ok(groups)
}

// ------------------------------------------------------------------- As requests of the connection

fn body<R: Read>(reader: &mut R) -> Result<Vec<u8>, ReadVersionedError> {
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).map_err(ReadError::IO)?;
    Ok(bytes)
}

fn misread(why: String) -> ReadVersionedError {
    ReadVersionedError::ReadError(ReadError::Malformed(why.into()))
}

fn written<W: Write>(writer: &mut W, bytes: &[u8]) -> Result<(), WriteVersionedError> {
    writer.write_all(bytes).map_err(|error| WriteVersionedError::WriteError(WriteError::IO(error)))
}

/// Ties a request to its answer: the bodies above, and the versions the two are written for.
macro_rules! request {
    ($request:ident => $answer:ident($inner:ty), $key:expr, $range:expr, flexible from $flexible:expr, |$this:ident, $version:ident| $encode:expr, |$bytes:ident, $read_version:ident| $decode:expr) => {
        impl RequestBody for $request {
            type ResponseBody = $answer;
            const API_KEY: ApiKey = $key;
            const API_VERSION_RANGE: ApiVersionRange = $range;
            const FIRST_TAGGED_FIELD_IN_REQUEST_VERSION: ApiVersion = ApiVersion(Int16($flexible));
        }

        impl WriteVersionedType<Vec<u8>> for $request {
            fn write_versioned(&self, writer: &mut Vec<u8>, version: ApiVersion) -> Result<(), WriteVersionedError> {
                let ($this, $version) = (self, version.0 .0);
                written(writer, &$encode)
            }
        }

        pub struct $answer(pub $inner);

        impl ReadVersionedType<Cursor<Vec<u8>>> for $answer {
            fn read_versioned(reader: &mut Cursor<Vec<u8>>, version: ApiVersion) -> Result<Self, ReadVersionedError> {
                let ($bytes, $read_version) = (body(reader)?, version.0 .0);
                $decode.map($answer).map_err(misread)
            }
        }
    };
}

pub struct ListGroups;
request!(ListGroups => ListGroupsAnswer(Listed), ApiKey::ListGroups, versions(0, 2), flexible from 3, |_this, version| encode_list_groups(version), |bytes, version| decode_list_groups(&bytes, version));

pub struct DescribeGroups(pub Vec<String>);
request!(DescribeGroups => DescribeGroupsAnswer(Vec<Described>), ApiKey::DescribeGroups, versions(0, 4), flexible from 5, |this, version| encode_describe_groups(&this.0, version), |bytes, version| decode_describe_groups(&bytes, version));

pub struct FindCoordinator(pub String);
request!(FindCoordinator => FindCoordinatorAnswer(Coordinator), ApiKey::FindCoordinator, versions(0, 2), flexible from 3, |this, version| encode_find_coordinator(&this.0, version), |bytes, version| decode_find_coordinator(&bytes, version));

pub struct OffsetFetch(pub String);
request!(OffsetFetch => OffsetFetchAnswer(Committed), ApiKey::OffsetFetch, versions(2, 5), flexible from 6, |this, version| encode_offset_fetch(&this.0, version), |bytes, version| decode_offset_fetch(&bytes, version));

/// Not among the keys `rskafka` names: it came with the newer rebalance protocol (KIP-848).
pub struct ConsumerGroupDescribe(pub Vec<String>);
request!(ConsumerGroupDescribe => ConsumerGroupDescribeAnswer(Vec<Described>), ApiKey::Unknown(Int16(69)), versions(0, 0), flexible from 0, |this, _version| encode_consumer_group_describe(&this.0), |bytes, _version| decode_consumer_group_describe(&bytes));

/// A broker's error code by its name: `GroupAuthorizationFailed`, not `30`.
pub fn error_name(code: i16) -> String {
    match rskafka::protocol::error::Error::new(code) {
        // A code newer than the crate's list comes back as `Unknown(n)`: the number says more.
        Some(error) if !matches!(error, rskafka::protocol::error::Error::Unknown(_)) => format!("{error:?}"),
        _ => format!("error {code}"),
    }
}

pub const COORDINATOR_LOAD_IN_PROGRESS: i16 = 14;
pub const COORDINATOR_NOT_AVAILABLE: i16 = 15;
pub const GROUP_ID_NOT_FOUND: i16 = 69;

#[cfg(test)]
mod tests {
    use super::*;

    fn joined(parts: &[&[u8]]) -> Vec<u8> {
        parts.concat()
    }

    #[test]
    fn list_groups_asks_with_no_body_and_reads_both_layouts() {
        assert!(encode_list_groups(2).is_empty());
        // v0: error_code, then [group_id protocol_type].
        let v0 = joined(&[&[0, 0], &[0, 0, 0, 2], b"\x00\x0eorders-billing\x00\x08consumer", b"\x00\x0corders-audit\x00\x00"]);
        let listed = decode_list_groups(&v0, 0).unwrap();
        assert_eq!(listed.error, 0);
        assert_eq!(listed.groups, vec![("orders-billing".to_string(), "consumer".to_string()), ("orders-audit".to_string(), String::new())]);
        // v1 and v2 put throttle_time_ms first.
        let v2 = joined(&[&[0, 0, 0, 7], &[0, 0], &[0, 0, 0, 1], b"\x00\x09customers\x00\x07connect"]);
        assert_eq!(decode_list_groups(&v2, 2).unwrap().groups, vec![("customers".to_string(), "connect".to_string())]);
        // A broker that refuses: the code, and no groups.
        let refused = joined(&[&[0, 0, 0, 0], &[0, 31], &[0, 0, 0, 0]]);
        assert_eq!(decode_list_groups(&refused, 1).unwrap(), Listed { error: 31, groups: vec![] });
        assert_eq!(error_name(31), "ClusterAuthorizationFailed");
        assert_eq!(error_name(30_000), "error 30000");
    }

    #[test]
    fn an_answer_read_with_the_wrong_layout_is_refused_not_shown() {
        let v2 = joined(&[&[0, 0, 0, 7], &[0, 0], &[0, 0, 0, 1], b"\x00\x09customers\x00\x07connect"]);
        // Read as v0 the throttle time is taken for the error code and the array length.
        assert!(decode_list_groups(&v2, 0).is_err());
        // Cut short.
        assert!(decode_list_groups(&v2[..v2.len() - 3], 2).unwrap_err().contains("ends at byte"));
        // Bytes left over.
        let mut longer = v2.clone();
        longer.push(9);
        assert!(decode_list_groups(&longer, 2).unwrap_err().contains("not understood"));
        // A length that cannot be: more elements than bytes.
        let absurd = joined(&[&[0, 0], &[0x7f, 0xff, 0xff, 0xff]]);
        assert!(decode_list_groups(&absurd, 0).unwrap_err().contains("announces"));
    }

    /// `ConsumerProtocolAssignment` v1: orders → [1, 0], customers → [2], and user data.
    fn assignment() -> Vec<u8> {
        joined(&[&[0, 1], &[0, 0, 0, 2], b"\x00\x06orders", &[0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 0], b"\x00\x09customers", &[0, 0, 0, 1, 0, 0, 0, 2], &[0xff, 0xff, 0xff, 0xff]])
    }

    #[test]
    fn a_consumers_assignment_is_its_topics_and_partitions() {
        assert_eq!(decode_assignment(&assignment()).unwrap(), vec![("customers".to_string(), vec![2]), ("orders".to_string(), vec![0, 1])]);
        assert_eq!(decode_assignment(&[]).unwrap(), vec![]);
        assert!(decode_assignment(&[0, 1, 0, 0]).is_err());
    }

    #[test]
    fn describe_groups_names_the_groups_and_reads_state_and_members() {
        assert_eq!(encode_describe_groups(&["orders-billing".to_string()], 0), b"\x00\x00\x00\x01\x00\x0eorders-billing".to_vec());
        // v3 and later also say whether to include the authorized operations: no.
        assert_eq!(encode_describe_groups(&["a".to_string(), "b".to_string()], 4), b"\x00\x00\x00\x02\x00\x01a\x00\x01b\x00".to_vec());

        let assigned = assignment();
        let length = (assigned.len() as i32).to_be_bytes();
        // v0: [error_code group_id group_state protocol_type protocol_data [member_id client_id client_host metadata assignment]].
        let v0 = joined(&[
            &[0, 0, 0, 1],
            &[0, 0],
            b"\x00\x0eorders-billing\x00\x06Stable\x00\x08consumer\x00\x05range",
            &[0, 0, 0, 1],
            b"\x00\x09billing-1\x00\x07billing\x00\x0a/10.0.0.12",
            &[0, 0, 0, 2, 0xaa, 0xbb],
            &length,
            &assigned,
        ]);
        let groups = decode_describe_groups(&v0, 0).unwrap();
        assert_eq!(groups.len(), 1);
        let group = &groups[0];
        assert_eq!((group.error, group.name.as_str(), group.state.as_str(), group.protocol_type.as_str(), group.assignor.as_str()), (0, "orders-billing", "Stable", "consumer", "range"));
        assert_eq!(group.members, vec![Member { id: "billing-1".into(), instance: String::new(), client_id: "billing".into(), host: "10.0.0.12".into(), assigned: vec![("customers".into(), vec![2]), ("orders".into(), vec![0, 1])] }]);

        // v4: throttle time first, a nullable group_instance_id per member, authorized_operations last.
        let v4 = joined(&[
            &[0, 0, 0, 0],
            &[0, 0, 0, 2],
            &[0, 0],
            b"\x00\x0eorders-billing\x00\x05Empty\x00\x08consumer\x00\x00",
            &[0, 0, 0, 0],
            &[0x80, 0, 0, 0],
            &[0, 0],
            b"\x00\x05sinks\x00\x06Stable\x00\x07connect\x00\x0acompatible",
            &[0, 0, 0, 1],
            b"\x00\x06sink-1",
            &[0xff, 0xff],
            b"\x00\x04sink\x00\x09/10.0.0.3",
            &[0, 0, 0, 0],
            &[0, 0, 0, 3, 1, 2, 3],
            &[0x80, 0, 0, 0],
        ]);
        let groups = decode_describe_groups(&v4, 4).unwrap();
        assert_eq!((groups[0].state.as_str(), groups[0].members.len()), ("Empty", 0));
        // Kafka Connect's assignment is not a consumer's: its member is listed, with nothing assigned.
        assert_eq!(groups[1].members, vec![Member { id: "sink-1".into(), instance: String::new(), client_id: "sink".into(), host: "10.0.0.3".into(), assigned: vec![] }]);
        assert!(decode_describe_groups(&v4, 0).is_err());
    }

    #[test]
    fn find_coordinator_asks_for_a_group_and_reads_where_it_is_kept() {
        assert_eq!(encode_find_coordinator("orders-billing", 0), b"\x00\x0eorders-billing".to_vec());
        // v1 adds the key's type: 0, a group.
        assert_eq!(encode_find_coordinator("orders-billing", 2), b"\x00\x0eorders-billing\x00".to_vec());

        let v0 = joined(&[&[0, 0], &[0, 0, 0, 3], b"\x00\x08broker-3", &[0, 0, 0x23, 0x84]]);
        assert_eq!(decode_find_coordinator(&v0, 0).unwrap(), Coordinator { error: 0, message: String::new(), node: 3, host: "broker-3".into(), port: 9092 });
        // v1: throttle time, and a nullable error message after the code.
        let v1 = joined(&[&[0, 0, 0, 0], &[0, 15], b"\x00\x0bnot started", &[0xff, 0xff, 0xff, 0xff], b"\x00\x00", &[0xff, 0xff, 0xff, 0xff]]);
        let answer = decode_find_coordinator(&v1, 1).unwrap();
        assert_eq!((answer.error, answer.message.as_str(), answer.node), (COORDINATOR_NOT_AVAILABLE, "not started", -1));
        let null_message = joined(&[&[0, 0, 0, 0], &[0, 0], &[0xff, 0xff], &[0, 0, 0, 1], b"\x00\x09localhost", &[0, 0, 0x23, 0x84]]);
        assert_eq!(decode_find_coordinator(&null_message, 2).unwrap().host, "localhost");
    }

    #[test]
    fn offset_fetch_asks_for_every_topic_and_reads_what_was_committed() {
        // The group, then a null array of topics: all of them.
        assert_eq!(encode_offset_fetch("orders-billing", 2), b"\x00\x0eorders-billing\xff\xff\xff\xff".to_vec());

        // v2: [name [partition_index committed_offset metadata error_code]] error_code.
        let v2 = joined(&[
            &[0, 0, 0, 1],
            b"\x00\x06orders",
            &[0, 0, 0, 2],
            &[0, 0, 0, 0],
            &[0, 0, 0, 0, 0, 0, 0x01, 0x2c],
            &[0xff, 0xff],
            &[0, 0],
            &[0, 0, 0, 1],
            &[0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
            b"\x00\x00",
            &[0, 0],
            &[0, 0],
        ]);
        let committed = decode_offset_fetch(&v2, 2).unwrap();
        assert_eq!(committed.error, 0);
        assert_eq!(committed.commits, vec![Commit { topic: "orders".into(), partition: 0, offset: 300, error: 0 }, Commit { topic: "orders".into(), partition: 1, offset: -1, error: 0 }]);

        // v5: throttle time first and the leader epoch after each offset.
        let v5 = joined(&[&[0, 0, 0, 0], &[0, 0, 0, 1], b"\x00\x09customers", &[0, 0, 0, 1], &[0, 0, 0, 4], &[0, 0, 0, 0, 0, 0, 0, 42], &[0, 0, 0, 9], b"\x00\x02ok", &[0, 0], &[0, 0]]);
        assert_eq!(decode_offset_fetch(&v5, 5).unwrap().commits, vec![Commit { topic: "customers".into(), partition: 4, offset: 42, error: 0 }]);
        assert!(decode_offset_fetch(&v5, 2).is_err());

        // Refused for the whole group.
        let refused = joined(&[&[0, 0, 0, 0], &[0, 0, 0, 0], &[0, 30]]);
        assert_eq!(decode_offset_fetch(&refused, 3).unwrap(), Committed { error: 30, commits: vec![] });
    }

    #[test]
    fn the_newer_protocols_groups_read_into_the_same_shape() {
        // A compact array of compact strings (lengths plus one), the flag, and no tagged fields.
        assert_eq!(encode_consumer_group_describe(&["orders-billing".to_string()]), b"\x02\x0forders-billing\x00\x00".to_vec());

        let topic = |name: &[u8], partitions: &[u8]| joined(&[&[7u8; 16], &[name.len() as u8 + 1], name, &[partitions.len() as u8 + 1], &partitions.iter().flat_map(|p| [0, 0, 0, *p]).collect::<Vec<u8>>(), &[0]]);
        let v0 = joined(&[
            &[0, 0, 0, 0], // throttle_time_ms
            &[2],          // one group
            &[0, 0],       // error_code
            &[0],          // error_message: null
            b"\x0forders-billing\x07Stable",
            &[0, 0, 0, 5], // group_epoch
            &[0, 0, 0, 5], // assignment_epoch
            b"\x08uniform",
            &[2], // one member
            b"\x04m-1",
            &[0],                         // instance_id: null
            b"\x07rack-a",                // rack_id
            &[0, 0, 0, 5],                // member_epoch
            b"\x08billing\x0b/10.0.0.12", // client_id, client_host
            &[2],
            b"\x07orders", // subscribed_topic_names
            &[0],          // subscribed_topic_regex: null
            &[2],
            &topic(b"orders", &[1, 0]),
            &[0], // assignment
            &[1],
            &[0],                      // target_assignment: empty
            &[0],                      // the member's tagged fields
            &[0x80, 0, 0, 0],          // authorized_operations
            &[1, 0, 2, 0xab, 0xcd],    // the group's tagged fields: one, skipped
            &[0],                      // the answer's tagged fields
        ]);
        let groups = decode_consumer_group_describe(&v0).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!((groups[0].name.as_str(), groups[0].state.as_str(), groups[0].assignor.as_str(), groups[0].protocol_type.as_str()), ("orders-billing", "Stable", "uniform", "consumer"));
        assert_eq!(groups[0].members, vec![Member { id: "m-1".into(), instance: String::new(), client_id: "billing".into(), host: "10.0.0.12".into(), assigned: vec![("orders".into(), vec![0, 1])] }]);

        // A group this API does not know: the code, and nothing else of use.
        let unknown = joined(&[&[0, 0, 0, 0], &[2], &[0, 69], b"\x0aNot found", b"\x06audit", &[1], &[0, 0, 0, 0], &[0, 0, 0, 0], &[1], &[1], &[0x80, 0, 0, 0], &[0], &[0]]);
        let groups = decode_consumer_group_describe(&unknown).unwrap();
        assert_eq!((groups[0].error, groups[0].name.as_str(), groups[0].members.len()), (GROUP_ID_NOT_FOUND, "audit", 0));
    }

    #[test]
    fn varints_are_written_and_read_the_same() {
        for value in [0u32, 1, 127, 128, 300, 16_384, u32::MAX] {
            let mut bytes = Vec::new();
            put_unsigned_varint(&mut bytes, value);
            assert_eq!(Reader::new(&bytes).unsigned_varint().unwrap(), value, "{value}");
        }
        // 300 is the protocol guide's own example: 0xac 0x02.
        let mut bytes = Vec::new();
        put_unsigned_varint(&mut bytes, 300);
        assert_eq!(bytes, vec![0xac, 0x02]);
        assert!(Reader::new(&[0x80, 0x80, 0x80, 0x80, 0x80, 0x01]).unsigned_varint().is_err());
    }

    #[test]
    fn each_request_goes_out_under_its_key_and_versions() {
        use rskafka::protocol::primitives::Int16 as Key;
        let number = |key: ApiKey| Key::from(key).0;
        assert_eq!((number(ListGroups::API_KEY), number(DescribeGroups::API_KEY), number(FindCoordinator::API_KEY), number(OffsetFetch::API_KEY), number(ConsumerGroupDescribe::API_KEY)), (16, 15, 10, 9, 69));
        // Below the first flexible version, where strings and arrays change shape.
        assert!(ListGroups::API_VERSION_RANGE.max() < ListGroups::FIRST_TAGGED_FIELD_IN_REQUEST_VERSION);
        assert!(DescribeGroups::API_VERSION_RANGE.max() < DescribeGroups::FIRST_TAGGED_FIELD_IN_REQUEST_VERSION);
        assert!(FindCoordinator::API_VERSION_RANGE.max() < FindCoordinator::FIRST_TAGGED_FIELD_IN_REQUEST_VERSION);
        assert!(OffsetFetch::API_VERSION_RANGE.max() < OffsetFetch::FIRST_TAGGED_FIELD_IN_REQUEST_VERSION);
        // A null topic list — every topic of the group — only exists from v2 on.
        assert_eq!(OffsetFetch::API_VERSION_RANGE.min().0 .0, 2);

        let mut out = Vec::new();
        DescribeGroups(vec!["a".to_string()]).write_versioned(&mut out, ApiVersion(Int16(0))).unwrap();
        assert_eq!(out, b"\x00\x00\x00\x01\x00\x01a".to_vec());
        let answer = ListGroupsAnswer::read_versioned(&mut Cursor::new(vec![0, 0, 0, 0, 0, 0]), ApiVersion(Int16(0))).unwrap();
        assert_eq!(answer.0, Listed::default());
        assert!(ListGroupsAnswer::read_versioned(&mut Cursor::new(vec![0]), ApiVersion(Int16(0))).is_err());
    }
}
