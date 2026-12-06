//! How one thing of the app is named from another: `kind:id`. A note, a story, a design, a branch,
//! a pull request — each has had its own id and its own way of being opened; a reference is the one
//! shape they share, so a link, a search result or a `codeflow://open` address can carry any of them.
//!
//! The kind is everything before the **first** colon and the id everything after it: a Jira ticket's
//! id has a URL inside (`ticket:jira:https://acme.atlassian.net:ABC-5`), so no later colon means
//! anything here. `src/lib/links/refs.ts` is the same parser; both read `ref_cases.json`.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// What a reference can name. The ones a table holds resolve from it; `Ticket`, `Branch` and `Pr`
/// live on a board or a host, and are drawn from what the app last saw of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Note,
    Meeting,
    Story,
    Ticket,
    Backlog,
    Design,
    Diagram,
    Doc,
    Task,
    Chain,
    TeamRun,
    Sandbox,
    Chat,
    Artifact,
    Review,
    Branch,
    Pr,
    /// One run of a check («Estado del commit»): what a source found about a thing, on a commit.
    Check,
    /// A repository of the workspace: `projects.id`. It touches nearly everything, so a thread
    /// that reaches one stops there.
    Repo,
    /// `<project>:<sha>`. Not a row anywhere: it lives in the repository.
    Commit,
    /// `<project>:<provider>:<run>`, the key the pipelines view opens a run by.
    PipelineRun,
    ApiCollection,
    ApiRequest,
    /// A saved database connection. Never shown to a model: it has its own door (`AiAccess`).
    DbConnection,
    Flow,
}

/// Where a thing sits on the way from an idea to shipped code — how «Relacionado» groups what it
/// lists, in this order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Origin,
    Requirement,
    Design,
    Code,
    Verification,
    Docs,
    Talk,
}

impl Kind {
    pub const ALL: [Kind; 25] = [
        Kind::Note,
        Kind::Meeting,
        Kind::Story,
        Kind::Ticket,
        Kind::Backlog,
        Kind::Design,
        Kind::Diagram,
        Kind::Doc,
        Kind::Task,
        Kind::Chain,
        Kind::TeamRun,
        Kind::Sandbox,
        Kind::Chat,
        Kind::Artifact,
        Kind::Review,
        Kind::Branch,
        Kind::Pr,
        Kind::Check,
        Kind::Repo,
        Kind::Commit,
        Kind::PipelineRun,
        Kind::ApiCollection,
        Kind::ApiRequest,
        Kind::DbConnection,
        Kind::Flow,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Note => "note",
            Kind::Meeting => "meeting",
            Kind::Story => "story",
            Kind::Ticket => "ticket",
            Kind::Backlog => "backlog",
            Kind::Design => "design",
            Kind::Diagram => "diagram",
            Kind::Doc => "doc",
            Kind::Task => "task",
            Kind::Chain => "chain",
            Kind::TeamRun => "team_run",
            Kind::Sandbox => "sandbox",
            Kind::Chat => "chat",
            Kind::Artifact => "artifact",
            Kind::Review => "review",
            Kind::Branch => "branch",
            Kind::Pr => "pr",
            Kind::Check => "check",
            Kind::Repo => "repo",
            Kind::Commit => "commit",
            Kind::PipelineRun => "pipeline_run",
            Kind::ApiCollection => "api_collection",
            Kind::ApiRequest => "api_request",
            Kind::DbConnection => "db_connection",
            Kind::Flow => "flow",
        }
    }

    pub fn parse(text: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.as_str() == text)
    }

    pub fn stage(self) -> Stage {
        match self {
            Kind::Note | Kind::Meeting => Stage::Origin,
            Kind::Story | Kind::Ticket | Kind::Backlog => Stage::Requirement,
            Kind::Design | Kind::Diagram => Stage::Design,
            Kind::Branch | Kind::Pr | Kind::Task | Kind::Chain | Kind::TeamRun | Kind::Repo | Kind::Commit | Kind::Flow | Kind::DbConnection => Stage::Code,
            Kind::Review | Kind::Sandbox | Kind::Check | Kind::PipelineRun | Kind::ApiCollection | Kind::ApiRequest => Stage::Verification,
            Kind::Doc => Stage::Docs,
            Kind::Chat | Kind::Artifact => Stage::Talk,
        }
    }
}

/// One thing, by kind and id. Written and read as `kind:id`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct EntityRef {
    pub kind: Kind,
    pub id: String,
}

impl EntityRef {
    pub fn new(kind: Kind, id: impl Into<String>) -> EntityRef {
        EntityRef { kind, id: id.into() }
    }

    /// `kind:id`, or why it is not one.
    pub fn parse(text: &str) -> Result<EntityRef, String> {
        let text = text.trim();
        let (kind, id) = text.split_once(':').ok_or_else(|| format!("«{text}» is not a reference (kind:id)"))?;
        let kind = Kind::parse(kind).ok_or_else(|| format!("«{kind}» is not a kind of reference"))?;
        let id = id.trim();
        if id.is_empty() {
            return Err(format!("«{text}» names no {}", kind.as_str()));
        }
        Ok(EntityRef::new(kind, id))
    }

    /// A repository chat: `chat:panel:<project>:<session>`. A session id alone does not say which
    /// repository's log holds it.
    pub fn panel_chat(project_id: &str, session_id: &str) -> EntityRef {
        EntityRef::new(Kind::Chat, format!("panel:{project_id}:{session_id}"))
    }

    /// A workspace chat (`ws`) or one of the Chat app (`chat`): `chat:<surface>:<conversation>`.
    pub fn conversation(surface: &str, conversation_id: &str) -> EntityRef {
        EntityRef::new(Kind::Chat, format!("{surface}:{conversation_id}"))
    }

    pub fn branch(project_id: &str, branch: &str) -> EntityRef {
        EntityRef::new(Kind::Branch, format!("{project_id}:{branch}"))
    }

    pub fn pr(project_id: &str, number: i64) -> EntityRef {
        EntityRef::new(Kind::Pr, format!("{project_id}:{number}"))
    }

    pub fn commit(project_id: &str, sha: &str) -> EntityRef {
        EntityRef::new(Kind::Commit, format!("{project_id}:{sha}"))
    }

    /// An artifact is its name in a workspace; its rows are versions of it.
    pub fn artifact(workspace_id: &str, name: &str) -> EntityRef {
        EntityRef::new(Kind::Artifact, format!("{workspace_id}:{name}"))
    }

    /// The two halves of an id that starts with another row's id (`<project>:<branch>`,
    /// `<workspace>:<name>`): those ids are UUIDs, so the first colon ends them.
    pub fn split(&self) -> Option<(&str, &str)> {
        self.id.split_once(':').filter(|(head, tail)| !head.is_empty() && !tail.is_empty())
    }

    /// A chat's surface and what is left: `("panel", "<project>:<session>")`, `("ws", "<id>")`.
    pub fn chat_parts(&self) -> Option<(&str, &str)> {
        if self.kind != Kind::Chat {
            return None;
        }
        self.split().filter(|(surface, _)| matches!(*surface, "panel" | "ws" | "chat"))
    }
}

impl fmt::Display for EntityRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}:{}", self.kind.as_str(), self.id)
    }
}

impl Serialize for EntityRef {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for EntityRef {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<EntityRef, D::Error> {
        let text = String::deserialize(deserializer)?;
        EntityRef::parse(&text).map_err(serde::de::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        text: String,
        kind: String,
        id: String,
    }

    #[derive(Deserialize)]
    struct Cases {
        valid: Vec<Case>,
        invalid: Vec<String>,
    }

    /// The same cases `src/lib/links/refs.test.ts` reads: the two parsers cannot drift apart.
    #[test]
    fn the_shared_cases_parse_and_print_the_same() {
        let cases: Cases = serde_json::from_str(include_str!("ref_cases.json")).unwrap();
        for case in cases.valid {
            let parsed = EntityRef::parse(&case.text).unwrap_or_else(|e| panic!("{}: {e}", case.text));
            assert_eq!(parsed.kind.as_str(), case.kind, "{}", case.text);
            assert_eq!(parsed.id, case.id, "{}", case.text);
            assert_eq!(parsed.to_string(), case.text.trim(), "{}", case.text);
        }
        for text in cases.invalid {
            assert!(EntityRef::parse(&text).is_err(), "«{text}» should not parse");
        }
    }

    #[test]
    fn composite_ids_split_at_their_first_colon() {
        let chat = EntityRef::panel_chat("p1", "s-9");
        assert_eq!(chat.to_string(), "chat:panel:p1:s-9");
        assert_eq!(chat.chat_parts(), Some(("panel", "p1:s-9")));
        assert_eq!(EntityRef::branch("p1", "feature/a:b").split(), Some(("p1", "feature/a:b")));
        assert_eq!(EntityRef::new(Kind::Note, "n1").chat_parts(), None);
        assert_eq!(EntityRef::new(Kind::Chat, "weird:x").chat_parts(), None);
    }

    #[test]
    fn it_travels_as_a_string() {
        let r = EntityRef::pr("p1", 42);
        let json = serde_json::to_string(&r).unwrap();
        assert_eq!(json, "\"pr:p1:42\"");
        assert_eq!(serde_json::from_str::<EntityRef>(&json).unwrap(), r);
        assert!(serde_json::from_str::<EntityRef>("\"nope:1\"").is_err());
    }

    #[test]
    fn every_kind_reads_back_from_its_name() {
        for kind in Kind::ALL {
            assert_eq!(Kind::parse(kind.as_str()), Some(kind));
            assert_eq!(serde_json::to_string(&kind).unwrap(), format!("\"{}\"", kind.as_str()));
        }
    }
}
