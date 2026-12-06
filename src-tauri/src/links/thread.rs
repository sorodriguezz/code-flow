//! What a thing is tied to. [`neighbors`] is one step — the «Relacionado» panel: the links kept
//! here and the ones other features keep, each end read through `resolve::describe`, so what the
//! viewer may not see is not in the list. [`thread`] is the walk from there: the story behind a
//! pull request, the design behind the story, the meeting it all came from.
//!
//! The walk follows what was *done* (a ticket's branch, a card's task, a link someone made) and
//! stops at what was merely *said*: a chat that cited a note leads to that note and no further,
//! and nothing is reached through a chat that is not where the walk began. Without that, one busy
//! conversation ties everything in a workspace to everything else.

use std::collections::{HashMap, HashSet, VecDeque};

use rusqlite::Connection;
use serde::Serialize;

use super::refs::EntityRef;
use super::resolve::{describe, Card, Viewer};
use super::{derived, store};

/// How many steps from the start the walk goes.
const MAX_DEPTH: u8 = 3;
/// The most a single thing contributes: a card with forty tasks is shown, not followed forty ways.
const MAX_FAN: usize = 12;
/// The most the whole walk returns.
const MAX_NODES: usize = 80;

pub const REL_DERIVED: &str = "derived";

/// One thing tied to another, and how.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Neighbor {
    pub card: Card,
    /// The stored link, when this is one: what «Quitar» and «Descartar» act on. A link another
    /// feature keeps has none — it is undone where it was made.
    pub link_id: Option<String>,
    /// `related` · `mentions` · `produced` · `derived`.
    pub rel: String,
    /// For a derived link, the record that holds it (`ticket_branch`, `meeting_note`…).
    pub via: String,
    /// `manual` · `auto` · `ai` · `derived`.
    pub origin: String,
    pub note: String,
    /// Whether the thing asked about is the link's first end (the chat that cites, the later note).
    pub outgoing: bool,
}

/// Which of two links to the same thing is the one to show: one a person made, then what another
/// feature records, then what a chat produced, then what it only cited.
fn rank(rel: &str) -> u8 {
    match rel {
        store::REL_RELATED => 0,
        REL_DERIVED => 1,
        store::REL_PRODUCED => 2,
        _ => 3,
    }
}

/// Everything one step from `r` that `viewer` may see, grouped as the panel lists it: by stage,
/// then by kind, then by title.
pub fn neighbors(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Vec<Neighbor> {
    // What `viewer` may not see has no neighbours to show them either. Each neighbour passes
    // `describe` on its own, but a ticket is drawn for whoever asks (it lives on its board), so
    // without this the branch of another workspace still answered with the key of its ticket.
    if describe(conn, r, viewer).is_none() {
        return Vec::new();
    }
    struct Raw {
        other: EntityRef,
        link_id: Option<String>,
        rel: String,
        via: String,
        origin: String,
        note: String,
        outgoing: bool,
    }
    let mut raw: Vec<Raw> = Vec::new();
    for link in store::for_ref(conn, r).unwrap_or_default() {
        let outgoing = link.a == *r;
        raw.push(Raw {
            other: if outgoing { link.b } else { link.a },
            link_id: Some(link.id),
            rel: link.rel,
            via: String::new(),
            origin: link.origin,
            note: link.note,
            outgoing,
        });
    }
    for edge in derived::for_ref(conn, r) {
        let outgoing = edge.a == *r;
        raw.push(Raw {
            other: if outgoing { edge.b } else { edge.a },
            link_id: None,
            rel: REL_DERIVED.to_string(),
            via: edge.via.to_string(),
            origin: REL_DERIVED.to_string(),
            note: String::new(),
            outgoing,
        });
    }
    let mut best: HashMap<EntityRef, Raw> = HashMap::new();
    for item in raw {
        if item.other == *r {
            continue;
        }
        match best.get(&item.other) {
            Some(kept) if rank(&kept.rel) <= rank(&item.rel) => {}
            _ => {
                best.insert(item.other.clone(), item);
            }
        }
    }
    let mut out: Vec<Neighbor> = best
        .into_values()
        .filter_map(|item| {
            let card = describe(conn, &item.other, viewer)?;
            // A person's remark on a link is theirs; it is not part of what a model is told.
            let note = if viewer.cloud { String::new() } else { item.note };
            Some(Neighbor { card, link_id: item.link_id, rel: item.rel, via: item.via, origin: item.origin, note, outgoing: item.outgoing })
        })
        .collect();
    out.sort_by(|x, y| (x.card.stage, x.card.kind, x.card.title.to_lowercase(), &x.card.r).cmp(&(y.card.stage, y.card.kind, y.card.title.to_lowercase(), &y.card.r)));
    out
}

/// One thing the walk reached.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadNode {
    pub card: Card,
    /// Steps from the start: 1 is tied to it directly.
    pub depth: u8,
    /// The thing it was reached from.
    pub from: EntityRef,
    pub rel: String,
    pub via: String,
}

/// The walk from one thing: where it came from and what came of it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub root: Card,
    pub nodes: Vec<ThreadNode>,
    /// There was more than is shown.
    pub truncated: bool,
}

/// The thread of `r`, or `None` when `viewer` may not see `r` itself.
pub fn thread(conn: &Connection, r: &EntityRef, viewer: Viewer) -> Option<Thread> {
    let root = describe(conn, r, viewer)?;
    let mut seen: HashSet<EntityRef> = HashSet::from([r.clone()]);
    let mut queue: VecDeque<(EntityRef, u8)> = VecDeque::from([(r.clone(), 0)]);
    let mut nodes: Vec<ThreadNode> = Vec::new();
    let mut truncated = false;
    while let Some((at, depth)) = queue.pop_front() {
        if depth >= MAX_DEPTH {
            continue;
        }
        let around = neighbors(conn, &at, viewer);
        truncated |= around.len() > MAX_FAN;
        for next in around.into_iter().take(MAX_FAN) {
            let other = next.card.r.clone();
            if !seen.insert(other.clone()) {
                continue;
            }
            if nodes.len() >= MAX_NODES {
                truncated = true;
                break;
            }
            // What was only said ends here, and so does a conversation: see the module's note.
            // A repository too: everything made in it hangs from it, and none of that is this thread.
            let follow = next.rel != store::REL_MENTIONS && !matches!(next.card.kind, super::refs::Kind::Chat | super::refs::Kind::Repo);
            nodes.push(ThreadNode { card: next.card, depth: depth + 1, from: at.clone(), rel: next.rel, via: next.via });
            if follow {
                queue.push_back((other, depth + 1));
            }
        }
    }
    nodes.sort_by_key(|x| (x.card.stage, x.depth, x.card.kind, x.card.title.to_lowercase()));
    Some(Thread { root, nodes, truncated })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::links::testing::{note, seeded};

    const TICKET: &str = "ticket:jira:https://acme.atlassian.net:ABC-5";
    const HERE: Viewer = Viewer { workspace_id: Some("w1"), cloud: false };
    const MODEL: Viewer = Viewer { workspace_id: Some("w1"), cloud: true };

    fn r(text: &str) -> EntityRef {
        EntityRef::parse(text).unwrap()
    }

    fn names(list: &[Neighbor]) -> Vec<String> {
        list.iter().map(|n| format!("{} ({})", n.card.r, n.rel)).collect()
    }

    #[test]
    fn the_panel_lists_stored_and_derived_links_by_stage() {
        let conn = seeded();
        store::add(&conn, "w1", &r("story:s1"), &r("design:d1"), store::REL_RELATED, store::ORIGIN_MANUAL, "la pantalla").unwrap();
        store::add(&conn, "w1", &r("chat:ws:cv1"), &r("story:s1"), store::REL_MENTIONS, store::ORIGIN_AUTO, "").unwrap();
        let list = neighbors(&conn, &r("story:s1"), HERE);
        assert_eq!(names(&list), [format!("{TICKET} (derived)"), "design:d1 (related)".into(), "sandbox:x1 (derived)".into(), "chat:ws:cv1 (mentions)".into()]);
        let design = &list[1];
        assert!(design.link_id.is_some() && design.note == "la pantalla" && design.outgoing);
        assert!(list[0].link_id.is_none() && list[0].via == "story_ticket");
        assert!(!list[3].outgoing, "the chat is the one that cites");
    }

    #[test]
    fn a_link_made_by_hand_wins_over_the_same_one_derived() {
        let conn = seeded();
        let by_hand = store::add(&conn, "w1", &r("story:s1"), &r("sandbox:x1"), store::REL_RELATED, store::ORIGIN_MANUAL, "").unwrap();
        let list = neighbors(&conn, &r("story:s1"), HERE);
        let sandbox = list.iter().find(|n| n.card.r == r("sandbox:x1")).unwrap();
        assert_eq!((sandbox.rel.as_str(), sandbox.link_id.as_deref()), ("related", Some(by_hand.id.as_str())));
        assert_eq!(list.iter().filter(|n| n.card.r == r("sandbox:x1")).count(), 1);
    }

    #[test]
    fn what_the_viewer_may_not_see_is_not_listed() {
        let conn = seeded();
        note(&conn, "private", "w1", "secret", "Sueldos");
        store::add(&conn, "w1", &r("design:d1"), &r("note:private"), store::REL_RELATED, store::ORIGIN_MANUAL, "ver los rangos").unwrap();
        store::add(&conn, "w1", &r("design:d1"), &r("note:plan"), store::REL_RELATED, store::ORIGIN_MANUAL, "el plan").unwrap();
        assert_eq!(neighbors(&conn, &r("design:d1"), HERE).len(), 2);
        let told = neighbors(&conn, &r("design:d1"), MODEL);
        assert_eq!(names(&told), ["note:plan (related)"]);
        assert_eq!(told[0].note, "", "a remark on a link is not sent to a model");
        // From another workspace, the design's links are not there to read at all.
        assert!(neighbors(&conn, &r("design:d1"), Viewer::person(Some("w2"))).is_empty());
        assert!(thread(&conn, &r("design:d1"), Viewer::person(Some("w2"))).is_none());
    }

    #[test]
    fn the_thread_goes_from_the_meeting_to_the_review() {
        let conn = seeded();
        store::add(&conn, "w1", &r("note:plan"), &r("story:s1"), store::REL_RELATED, store::ORIGIN_MANUAL, "").unwrap();
        let thread = thread(&conn, &r("story:s1"), HERE).unwrap();
        let depth = |text: &str| thread.nodes.iter().find(|n| n.card.r == r(text)).map(|n| n.depth);
        assert_eq!(depth("note:plan"), Some(1));
        assert_eq!(depth(TICKET), Some(1));
        assert_eq!(depth("meeting:m1"), Some(2));
        assert_eq!(depth("pr:p1:42"), Some(2));
        assert_eq!(depth("branch:p1:feature/ABC-5-citas"), Some(2));
        assert_eq!(depth("review:rv1"), Some(3));
        assert_eq!(depth("story:s1"), None, "the start is the root, not a node");
        assert!(!thread.truncated);
        // By stage: where it came from first, what verified it last.
        let stages: Vec<_> = thread.nodes.iter().map(|n| n.card.stage).collect();
        assert!(stages.windows(2).all(|w| w[0] <= w[1]), "{stages:?}");
    }

    #[test]
    fn what_a_chat_only_cited_is_a_dead_end() {
        let conn = seeded();
        // The chat cites the design and the plan; the design is otherwise tied to nothing.
        store::add(&conn, "w1", &r("chat:ws:cv1"), &r("design:d1"), store::REL_MENTIONS, store::ORIGIN_AUTO, "").unwrap();
        store::add(&conn, "w1", &r("chat:ws:cv1"), &r("note:plan"), store::REL_MENTIONS, store::ORIGIN_AUTO, "").unwrap();
        let from_design = thread(&conn, &r("design:d1"), HERE).unwrap();
        let reached: Vec<String> = from_design.nodes.iter().map(|n| n.card.r.to_string()).collect();
        assert_eq!(reached, ["chat:ws:cv1"], "the chat is shown, and nothing is reached through it");
        // From the chat itself, what it cited is listed, and the note's own meeting is not dragged in.
        let from_chat = thread(&conn, &r("chat:ws:cv1"), HERE).unwrap();
        let reached: HashSet<String> = from_chat.nodes.iter().map(|n| n.card.r.to_string()).collect();
        assert!(reached.contains("design:d1") && reached.contains("note:plan"));
        assert!(!reached.contains("meeting:m1"));
    }

    #[test]
    fn a_crowded_thing_is_cut_and_says_so() {
        let conn = seeded();
        for i in 0..(MAX_FAN + 3) {
            let id = format!("n{i}");
            note(&conn, &id, "w1", "b1", &format!("Nota {i:02}"));
            store::add(&conn, "w1", &r("design:d1"), &EntityRef::new(crate::links::Kind::Note, id), store::REL_RELATED, store::ORIGIN_MANUAL, "").unwrap();
        }
        let thread = thread(&conn, &r("design:d1"), HERE).unwrap();
        assert_eq!(thread.nodes.len(), MAX_FAN);
        assert!(thread.truncated);
    }
}
