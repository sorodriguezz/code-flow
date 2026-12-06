//! Two versions of an API contract, compared: what the new one breaks for whoever was written
//! against the old one.
//!
//! Three kinds of contract — OpenAPI (and Swagger 2), GraphQL SDL and Protobuf — read by three
//! comparers that answer in one shape: a [`Change`] says where (`GET /orders/{id}`, `Order.total`,
//! `orders.Order.3`), what happened, and whether it [`Level::Breaking`] a client, is safe, or is
//! only worth knowing. No external tool: the comparison is in this crate, so it runs offline, on
//! any two texts — two commits of a file, a file against a deployed address, a paste.
//!
//! What «breaks» means follows each ecosystem's reference checker, because that is what a team's
//! CI will say later: a removed operation, a parameter that became required, a response field
//! that went away (OpenAPI); a removed field or a new required argument (GraphQL); a field number
//! given another type, or a removed field whose number was not reserved (Protobuf). The comparers
//! lean towards silence where a change is only maybe a break — a description, an example, an
//! order — and say «worth knowing» where a careful client could still be surprised.
//!
//! The messages are written here, in the app's language, because they are kept as findings of
//! «Estado del commit» and read later by people and by models.

pub mod graphql;
pub mod openapi;
pub mod proto;
pub mod usage;

use serde::Serialize;

use crate::quality::model::{Finding, Severity, Status};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    OpenApi,
    GraphQl,
    Proto,
}

/// What a change does to a client written against the old contract. Ordered worst first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// A client written against the old contract can fail.
    Breaking,
    /// Not a break by the contract, but a careful client could still be surprised.
    Info,
    /// Old clients keep working.
    Safe,
}

/// One difference between the two versions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Change {
    pub level: Level,
    /// What kind of change, stable across languages: `operation.removed`, `field.type`.
    pub rule: &'static str,
    /// Where in the contract: `GET /orders/{id}`, `Order.total`, `orders.OrderService.Get`.
    pub at: String,
    pub message: String,
}

/// The language the messages are written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Words {
    pub spanish: bool,
}

#[cfg(test)]
impl Words {
    pub const ES: Words = Words { spanish: true };
    pub const EN: Words = Words { spanish: false };
}

impl Words {
    /// One of two wordings. Both are built by the caller; a comparison says a few dozen things.
    pub fn say(self, es: impl Into<String>, en: impl Into<String>) -> String {
        if self.spanish {
            es.into()
        } else {
            en.into()
        }
    }
}

/// Collects changes as a comparer walks.
pub(crate) struct Notes {
    pub words: Words,
    pub out: Vec<Change>,
}

impl Notes {
    pub fn new(words: Words) -> Notes {
        Notes { words, out: Vec::new() }
    }

    pub fn add(&mut self, level: Level, rule: &'static str, at: impl Into<String>, es: impl Into<String>, en: impl Into<String>) {
        // A comparison of two unrelated files would otherwise be thousands of lines nobody reads.
        if self.out.len() < MAX_CHANGES {
            self.out.push(Change { level, rule, at: at.into(), message: self.words.say(es, en) });
        }
    }

    pub fn done(mut self) -> Vec<Change> {
        self.out.sort_by(|a, b| a.level.cmp(&b.level).then_with(|| a.at.cmp(&b.at)).then_with(|| a.rule.cmp(b.rule)));
        self.out
    }
}

/// How many changes one comparison reports.
pub const MAX_CHANGES: usize = 400;

/// A contract by its name and, for the formats that share an extension, by what it says.
pub fn detect(path: &str, text: &str) -> Option<Format> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_ascii_lowercase();
    let ext = name.rsplit('.').next().unwrap_or("");
    match ext {
        "proto" => Some(Format::Proto),
        "graphql" | "graphqls" | "gql" => Some(Format::GraphQl),
        "json" | "yaml" | "yml" => {
            let head: String = text.chars().take(4000).collect();
            let says = |key: &str| head.lines().any(|line| {
                let line = line.trim_start().trim_start_matches(['{', '"', '\'']);
                line.starts_with(key) && line[key.len()..].trim_start().trim_start_matches(['"', '\'']).trim_start().starts_with(':')
            });
            (says("openapi") || says("swagger")).then_some(Format::OpenApi)
        }
        _ => None,
    }
}

/// Whether a path is worth opening to see if it is a contract: by extension, and for JSON and
/// YAML by a name that says API, so a repository's every `package.json` is not read.
pub fn candidate(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.contains("node_modules/") || lower.contains("/vendor/") || lower.contains("/dist/") || lower.contains("/build/") {
        return false;
    }
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    let ext = name.rsplit('.').next().unwrap_or("");
    match ext {
        "proto" | "graphql" | "graphqls" | "gql" => true,
        "json" | "yaml" | "yml" => ["openapi", "swagger", "api-spec", "apispec", "api.y", "api.json", "-api.", "_api."].iter().any(|mark| name.contains(mark)) || lower.contains("openapi/") || lower.contains("swagger/"),
        _ => false,
    }
}

/// The differences between two versions of a contract of `format`. `old` empty means the contract
/// is new: nothing to compare against, said as one line.
pub fn diff(format: Format, old: &str, new: &str, words: Words) -> Result<Vec<Change>, String> {
    if old.trim().is_empty() {
        return Ok(vec![Change { level: Level::Safe, rule: "contract.new", at: String::new(), message: words.say("Contrato nuevo: no hay versión anterior con la que comparar.", "New contract: there is no earlier version to compare with.") }]);
    }
    if new.trim().is_empty() {
        return Ok(vec![Change { level: Level::Breaking, rule: "contract.removed", at: String::new(), message: words.say("El contrato se eliminó.", "The contract was removed.") }]);
    }
    match format {
        Format::OpenApi => openapi::diff(old, new, words),
        Format::GraphQl => graphql::diff(old, new, words),
        Format::Proto => proto::diff(old, new, words),
    }
}

/// What to look for in the code that uses a contract, to find who a break reaches: the name of
/// what was removed, as a client would write it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Needle {
    /// The change it comes from: `GET /orders/{id}`, `Order.placed`.
    pub at: String,
    /// The text to search for, as a whole word.
    pub term: String,
}

/// How many removed things one comparison searches for.
pub const MAX_NEEDLES: usize = 8;
/// Shorter than this, a name is in every file: `id`, `qty`.
const NEEDLE_MIN: usize = 4;

/// The needles of a comparison: one per thing that went away, where its name is telling enough to
/// search for. An address is searched by its longest fixed stretch (`/orders/{id}/lines` →
/// `/orders`… `/lines`), a field or a value by its own name.
pub fn needles(format: Format, changes: &[Change]) -> Vec<Needle> {
    let mut out: Vec<Needle> = Vec::new();
    for change in changes.iter().filter(|change| change.level == Level::Breaking) {
        let term = match (format, change.rule) {
            (Format::OpenApi, "operation.removed") => change.at.split_once(' ').map(|(_, path)| path).and_then(|path| path.split(['{', '}']).step_by(2).map(|part| part.trim_end_matches('/')).max_by_key(|part| part.len())).map(str::to_string),
            (Format::OpenApi, "property.removed") => change.at.rsplit(['.', ' ']).next().map(|name| name.trim_end_matches("[]").to_string()),
            (Format::GraphQl, "type.removed") => Some(change.at.clone()),
            (Format::GraphQl, "field.removed" | "enum.removed" | "input.removed") => change.at.rsplit('.').next().map(str::to_string),
            (Format::Proto, "message.removed" | "service.removed" | "enum.removed" | "rpc.removed") => change.at.rsplit('.').next().map(str::to_string),
            // `shop.v1.Order.note = 5`: the name, without the number.
            (Format::Proto, "field.removed" | "field.renamed" | "value.removed" | "value.renamed") => change.at.split(" = ").next().and_then(|path| path.rsplit('.').next()).map(str::to_string),
            _ => None,
        };
        let Some(term) = term.filter(|term| term.chars().count() >= NEEDLE_MIN && !term.contains(" / ")) else { continue };
        if !out.iter().any(|needle| needle.term == term) {
            out.push(Needle { at: change.at.clone(), term });
        }
        if out.len() == MAX_NEEDLES {
            break;
        }
    }
    out
}

/// One line that tells a comparison: `openapi.yaml · 2 rompen · 1 a saber`.
pub fn summary(path: &str, changes: &[Change], words: Words) -> String {
    let tally = tally(changes);
    let name = path.rsplit('/').next().unwrap_or(path);
    let mut parts = vec![name.to_string()];
    if tally.breaking > 0 {
        parts.push(words.say(format!("{} {}", tally.breaking, if tally.breaking == 1 { "rompe" } else { "rompen" }), format!("{} breaking", tally.breaking)));
    }
    if tally.info > 0 {
        parts.push(words.say(format!("{} a saber", tally.info), format!("{} worth knowing", tally.info)));
    }
    if tally.breaking == 0 && tally.info == 0 {
        parts.push(words.say("sin cambios que rompan", "nothing breaking"));
    }
    parts.join(" · ")
}

/// How many changes of each level.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Tally {
    pub breaking: usize,
    pub info: usize,
    pub safe: usize,
}

pub fn tally(changes: &[Change]) -> Tally {
    let mut tally = Tally::default();
    for change in changes {
        match change.level {
            Level::Breaking => tally.breaking += 1,
            Level::Info => tally.info += 1,
            Level::Safe => tally.safe += 1,
        }
    }
    tally
}

/// A comparison as «Estado del commit» keeps it: what breaks stands in the way, what is worth knowing is a
/// low finding, and what is safe is on the record. `path` is the contract's file.
pub fn findings(path: &str, changes: &[Change]) -> Vec<Finding> {
    changes
        .iter()
        .map(|change| {
            let severity = match change.level {
                Level::Breaking => Severity::High,
                Level::Info => Severity::Low,
                Level::Safe => Severity::Info,
            };
            let title = if change.at.is_empty() { change.message.clone() } else { format!("{} — {}", change.at, change.message) };
            Finding::new(severity, title).rule(change.rule).at(path, None)
        })
        .collect()
}

/// Failed when something breaks; otherwise it ran and nothing stands in the way.
pub fn status(changes: &[Change]) -> Status {
    if changes.iter().any(|change| change.level == Level::Breaking) {
        Status::Failed
    } else {
        Status::Passed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_contract_is_told_by_its_name_and_by_what_it_says() {
        assert_eq!(detect("api/orders.proto", "syntax = \"proto3\";"), Some(Format::Proto));
        assert_eq!(detect("schema.graphqls", "type Query { a: Int }"), Some(Format::GraphQl));
        assert_eq!(detect("docs/openapi.yaml", "openapi: 3.0.3\ninfo:\n  title: x"), Some(Format::OpenApi));
        assert_eq!(detect("spec.json", "{\n  \"swagger\": \"2.0\"}"), Some(Format::OpenApi));
        assert_eq!(detect("package.json", "{\"name\": \"openapi-tools\"}"), None);
        assert_eq!(detect("notes.md", "openapi: 3"), None);
        assert!(candidate("services/orders/openapi.yaml") && candidate("proto/a.proto") && candidate("docs/swagger/v1.json"));
        assert!(!candidate("package.json") && !candidate("node_modules/x/openapi.yaml") && !candidate("src/main.rs"));
    }

    #[test]
    fn a_new_or_a_removed_contract_is_said_in_one_line() {
        let new = diff(Format::Proto, "", "syntax = \"proto3\";", Words::EN).unwrap();
        assert_eq!((new.len(), new[0].level, new[0].rule), (1, Level::Safe, "contract.new"));
        let gone = diff(Format::GraphQl, "type Query { a: Int }", "  ", Words::ES).unwrap();
        assert_eq!((gone[0].level, gone[0].message.as_str()), (Level::Breaking, "El contrato se eliminó."));
    }

    #[test]
    fn what_went_away_is_searched_by_a_name_that_tells() {
        let gone = |rule: &'static str, at: &str| Change { level: Level::Breaking, rule, at: at.into(), message: String::new() };
        let openapi = needles(Format::OpenApi, &[gone("operation.removed", "DELETE /orders/{id}/lines"), gone("operation.removed", "GET /a/{id}"), gone("property.removed", "GET /orders · response 200 · [].note"), gone("property.removed", "GET /orders · response 200 · id")]);
        assert_eq!(openapi.iter().map(|n| n.term.as_str()).collect::<Vec<_>>(), vec!["/orders", "note"]);
        let graphql = needles(Format::GraphQl, &[gone("type.removed", "Node"), gone("field.removed", "Order.placed"), gone("field.type", "Order.status"), gone("enum.removed", "Status.CANCELLED")]);
        assert_eq!(graphql.iter().map(|n| n.term.as_str()).collect::<Vec<_>>(), vec!["Node", "placed", "CANCELLED"]);
        let proto = needles(Format::Proto, &[gone("field.removed", "shop.v1.Order.note = 5"), gone("rpc.removed", "shop.v1.Orders.Cancel"), gone("field.removed", "shop.v1.Order.id = 1"), gone("field.removed", "shop.v1.Order.note = 5")]);
        assert_eq!(proto.iter().map(|n| n.term.as_str()).collect::<Vec<_>>(), vec!["note", "Cancel"]);
        // What is safe or only worth knowing is not searched for.
        assert!(needles(Format::Proto, &[Change { level: Level::Info, rule: "field.removed", at: "a.B.name = 2".into(), message: String::new() }]).is_empty());
    }

    #[test]
    fn a_comparison_is_told_in_one_line() {
        let change = |level| Change { level, rule: "x", at: String::new(), message: String::new() };
        assert_eq!(summary("api/openapi.yaml", &[change(Level::Breaking), change(Level::Breaking), change(Level::Info)], Words::ES), "openapi.yaml · 2 rompen · 1 a saber");
        assert_eq!(summary("a.proto", &[change(Level::Safe)], Words::EN), "a.proto · nothing breaking");
    }

    #[test]
    fn what_breaks_fails_the_check_and_the_rest_is_on_the_record() {
        let changes = vec![
            Change { level: Level::Breaking, rule: "operation.removed", at: "GET /a".into(), message: "removed".into() },
            Change { level: Level::Info, rule: "enum.added", at: "Status".into(), message: "new value".into() },
            Change { level: Level::Safe, rule: "operation.added", at: "GET /b".into(), message: "added".into() },
        ];
        assert_eq!(tally(&changes), Tally { breaking: 1, info: 1, safe: 1 });
        assert_eq!(status(&changes), Status::Failed);
        assert_eq!(status(&changes[1..]), Status::Passed);
        let kept = findings("openapi.yaml", &changes);
        assert_eq!(kept.iter().map(|f| f.severity).collect::<Vec<_>>(), vec![Severity::High, Severity::Low, Severity::Info]);
        assert_eq!((kept[0].title.as_str(), kept[0].path.as_str(), kept[0].rule.as_str()), ("GET /a — removed", "openapi.yaml", "operation.removed"));
    }
}
