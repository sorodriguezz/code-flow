//! The Context Compiler: one place that decides what of everything the app could attach to a
//! question actually rides it.
//!
//! Before it, every source — the answer rules, HDP, the pins, the `@` mentions, the editor, the
//! memories, the knowledge passages, the evidence of the last check — appended its own text to the
//! message, each with its own cap and none aware of the others. Two of them could carry the same
//! file; a turn with a large selection, three pinned files and a long diff had no ceiling of its
//! own; and the only record of a turn was a character count per kind.
//!
//! Now each source hands the compiler a [`Piece`] that says what it is — origin, tier, scope,
//! permission, validity — and the compiler, once the turn has offered everything:
//!
//! 1. **Withholds** what may not go to this destination: a local-only piece for a cloud engine, and
//!    redacts credentials from every data-carrying piece bound for one (`secret_scan`), whatever the
//!    source already did.
//! 2. **Drops the obsolete**, always.
//! 3. **Holds back** what the resumed session already has, exactly as before (`context::said`).
//! 4. **Deduplicates across sources**: a piece whose text another admitted piece already carries,
//!    and — inside a piece — a code block that an earlier piece already showed (a selection inside a
//!    pinned file, a knowledge passage of the file that is open unsaved), which becomes a one-line
//!    reference to where it is.
//! 5. **Reserves the budget for obligations first.** [`Tier::Mandatory`] pieces (the turn's rules,
//!    HDP's profile, plan mode, the user's own instructions) always go, whatever they weigh; the
//!    rest are admitted tier by tier, in the order they were offered, while the model's budget
//!    ([`Budget::for_model`]) lasts. A piece that does not fit and can be read on demand becomes a
//!    pointer to the tool that reads it; one that cannot is named in a closing line, so the model
//!    knows it is missing instead of believing it was told everything.
//!
//! What goes keeps the order the sources offered it in, so a turn where everything fits reads
//! exactly as it did before the compiler existed. The [`Manifest`] of every decision rides the
//! turn's ledger to «Ver lo enviado».
//!
//! Sizes are characters, measured. Tokens here are an *estimate* (characters / 4) and are labelled
//! so; what a turn really cost is what the engine reports (`ai_usage`: input, cache read, cache
//! write, output), and the context the session has accumulated is `said::last_context`.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use serde::Serialize;

use super::said::Blocks;
use super::ContextSource;

/// Where a piece comes from. The list a turn can carry, whether or not this turn carries each.
#[allow(dead_code)] // the whole taxonomy, named here; not every origin is attached by the app yet
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    /// The app's own rules for answering (length, how to ask back, artifacts).
    AppRules,
    /// What the user wrote for this conversation that is not the question: pinned instructions,
    /// a picked skill, plan mode.
    UserInstruction,
    /// The repository's own instructions (AGENTS.md, CLAUDE.md) when the app attaches them.
    RepoInstruction,
    Skill,
    /// HDP: the standing rules, the normative profile, the task guidance.
    Hdp,
    /// What CodeFlow observed: the last check's findings, the work state of a handoff.
    Evidence,
    Handoff,
    Memory,
    /// The Knowledge Engine: passages, cited notes.
    Knowledge,
    CodeMap,
    /// Other conversations and artifacts, tickets, PRs, pipelines cited with `@` (Thread).
    Thread,
    Architecture,
    /// The editor: open file, selection, unsaved buffers, diagnostics.
    Editor,
    /// Files and diffs the question names with `@`.
    Mention,
    Attachment,
    /// The workspace's repositories and branches; who else works in the checkout.
    Workspace,
    /// Which account answers.
    Account,
    /// Tool listings the model reads from (the memory catalog, on-demand contexts).
    Tools,
    ToolResult,
    /// The conversation replayed to a session that did not live it.
    History,
    /// A mid-turn message whose delivery was never confirmed (`crate::steer`).
    Steering,
}

/// How much a piece matters, from what must always go to what must never.
#[allow(dead_code)] // `Historical` belongs to the replay, which travels as a context of its own
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Tier {
    /// Obligations and restrictions: reserved before anything optional, never cut by the budget.
    Mandatory,
    /// What the question points at, without which the answer is about something else.
    Essential,
    /// Selected for this question (memories, passages, citations).
    Relevant,
    /// Helps, can go: indexes, listings.
    Complementary,
    /// Big and readable on demand: sent when it fits, a pointer when it does not.
    Retrievable,
    /// Earlier turns' material, kept for continuity.
    Historical,
    /// Superseded: never sent.
    Obsolete,
}

/// Where a piece holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Turn,
    Conversation,
    Project,
    Workspace,
    Global,
}

/// Which destinations a piece may reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Permission {
    /// App text with no user data in it.
    Any,
    /// User data: credentials are redacted for a cloud engine.
    Redact,
    /// Never leaves the machine: withheld from a cloud engine.
    LocalOnly,
}

/// How long a piece stays true.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Validity {
    /// Holds for this turn only (the editor, a check of this change).
    Turn,
    /// Holds while its text does not change; a session that has it is not told again.
    UntilChanged,
}

/// One piece a source offers.
pub struct Piece {
    /// What `context::said` remembers it by, and what the manifest calls it.
    pub kind: &'static str,
    pub label: String,
    pub origin: Origin,
    pub tier: Tier,
    pub scope: Scope,
    pub permission: Permission,
    pub validity: Validity,
    pub text: String,
    /// Said through `context::said`: left out when the resumed session holds this exact text.
    pub said: bool,
    /// A heading said once before the first piece of the group that goes (the editor's note, pins).
    pub head: Option<&'static str>,
    /// What separates two pieces of the same group after the heading.
    pub joiner: &'static str,
    /// How the model reads it when it is not attached: the tool's name.
    pub retrieve: Option<&'static str>,
    pub sources: Vec<ContextSource>,
    /// The ids of the records the text carries (memories), for whoever counts what reached a model:
    /// [`Manifest::sent_refs`] gives them back only when the piece went.
    pub refs: Vec<String>,
}

impl Piece {
    pub fn new(kind: &'static str, origin: Origin, tier: Tier, text: impl Into<String>) -> Self {
        let permission = match origin {
            Origin::AppRules | Origin::Hdp | Origin::Account | Origin::Tools => Permission::Any,
            _ => Permission::Redact,
        };
        Piece {
            kind,
            label: String::new(),
            origin,
            tier,
            scope: Scope::Turn,
            permission,
            validity: Validity::Turn,
            text: text.into(),
            said: false,
            head: None,
            joiner: "",
            retrieve: None,
            sources: Vec::new(),
            refs: Vec::new(),
        }
    }

    /// Said through `context::said` (and so valid until its text changes).
    pub fn said(mut self, scope: Scope) -> Self {
        self.said = true;
        self.scope = scope;
        self.validity = Validity::UntilChanged;
        self
    }

    /// `joiner` goes between two pieces of the group that both go.
    pub fn head(mut self, head: &'static str, joiner: &'static str) -> Self {
        self.head = Some(head);
        self.joiner = joiner;
        self
    }

    pub fn retrieve(mut self, tool: &'static str) -> Self {
        self.retrieve = Some(tool);
        self
    }

    #[allow(dead_code)]
    pub fn label(mut self, label: impl Into<String>) -> Self {
        self.label = label.into();
        self
    }

    pub fn permission(mut self, permission: Permission) -> Self {
        self.permission = permission;
        self
    }

    pub fn sources(mut self, sources: impl IntoIterator<Item = ContextSource>) -> Self {
        self.sources.extend(sources);
        self
    }

    pub fn refs(mut self, refs: Vec<String>) -> Self {
        self.refs = refs;
        self
    }
}

/// What the compiler did with a piece.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case", tag = "status", content = "detail")]
pub enum Status {
    Sent,
    /// The resumed session already holds this exact text.
    Held,
    /// Another admitted piece carries the same text: the kind of that piece.
    Duplicate(String),
    /// Not for this destination (local-only to a cloud engine).
    Withheld,
    /// Did not fit; the model was pointed at the tool that reads it.
    Deferred(String),
    /// Did not fit and cannot be read on demand; named in the closing line.
    Dropped,
    Obsolete,
}

/// One line of the manifest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub kind: String,
    pub label: String,
    pub origin: Origin,
    pub tier: Tier,
    pub scope: Scope,
    pub permission: Permission,
    pub validity: Validity,
    /// The text's version: a digest of what was offered.
    pub version: String,
    /// Characters offered, and characters that went (after redaction and code-block dedup).
    pub chars: usize,
    pub sent_chars: usize,
    /// Estimated, not measured: `chars / 4`.
    pub est_tokens: usize,
    /// Characters of repeated code blocks replaced by a reference.
    pub deduped_chars: usize,
    /// Credentials redacted from it.
    pub redactions: usize,
    #[serde(flatten)]
    pub status: Status,
    /// The piece's [`Piece::refs`]. Ids only, and never shown: kept for [`Manifest::sent_refs`].
    #[serde(skip)]
    pub refs: Vec<String>,
}

/// Every decision of one turn.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub entries: Vec<Entry>,
    /// Characters the optional tiers could use.
    pub budget_chars: usize,
    /// Characters of mandatory pieces, reserved before the rest.
    pub reserved_chars: usize,
    /// Characters sent in all.
    pub sent_chars: usize,
    /// Characters that did not go because of a decision here (held, duplicate, deferred, dropped).
    pub saved_chars: usize,
    /// Mandatory pieces alone exceeded the budget: they went anyway.
    pub over_budget: bool,
}

impl Manifest {
    /// The refs of the pieces of `kind` that went in the message. A piece the session already held,
    /// a duplicate of another, one deferred, dropped or withheld gives none: it reached nobody now.
    pub fn sent_refs(&self, kind: &str) -> Vec<String> {
        self.entries.iter().filter(|e| e.kind == kind && e.status == Status::Sent).flat_map(|e| e.refs.iter().cloned()).collect()
    }
}

/// What the app may add to one turn, by model. Estimated from the model's window: a quarter of it,
/// in characters at four per token, never below a floor that fits an ordinary turn whole and never
/// above a ceiling no attachment needs. The floor itself is held to the window — never more than
/// about three eighths of it — so a small model's turn is not handed more than it can read.
///
/// Where the window comes from, most explicit first: what the CLI reported for the model on a real
/// run (`ai::record_context_window`), the family table (`ai::context_window_for`), and — for an id
/// neither knows (a custom endpoint, an OpenCode or Cline model, which may be a local server started
/// with 4K) — a conservative 32K, the same HDP plans an unknown model with. Guessing low costs a turn
/// pieces it can still fetch (they are deferred, named, retrievable); guessing high pushes a small
/// model's window past its end, where the server cuts in silence. Until 3.0.22 the guess was 200K.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Budget {
    pub chars: usize,
}

impl Budget {
    const FLOOR: usize = 48_000;
    const CEILING: usize = 400_000;
    const UNKNOWN_WINDOW: i64 = 32_000;

    /// What the in-process agent runs with when the user set no window (as the flows' local node).
    const LOCAL_DEFAULT_WINDOW: u32 = 8_192;

    pub fn for_window(window: Option<i64>) -> Self {
        let window = window.filter(|w| *w > 0).unwrap_or(Self::UNKNOWN_WINDOW) as usize;
        let floor = Self::FLOOR.min(window.saturating_mul(3) / 2);
        Budget { chars: (window / 4 * 4).clamp(floor, Self::CEILING) }
    }

    pub fn for_model(model: &str) -> Self {
        Self::for_window(crate::ai::context_window_for(model))
    }

    /// [`for_model`](Self::for_model) for a turn's engine. The in-process agent's model is a local
    /// one whose id names no family, so its window is the one the user set for it (`local_ctx`,
    /// `hybrid::config::Settings::ctx`) — not a guess from its id. And its window holds more than the
    /// block: the answer's reserve and the template's slack (`hybrid::budget::budget_for`), the tool
    /// schemas and its own instructions (`local_agent::FIXED_TOKENS`) and the request. The block gets
    /// what is left, so the compiler — not a blind cut of the message — decides what goes: at 8K that
    /// is ≈3 400 characters, not the 12 288 a window of that size would otherwise allow, which could
    /// never reach the model whole.
    pub fn for_engine(provider: &str, model: &str, local_ctx: impl FnOnce() -> Option<u32>) -> Self {
        if provider == crate::local_agent::PROVIDER_ID {
            let ctx = local_ctx().unwrap_or(Self::LOCAL_DEFAULT_WINDOW);
            let left = crate::hybrid::budget::budget_for(ctx).input.saturating_sub(crate::local_agent::FIXED_TOKENS + crate::local_agent::REQUEST_TOKENS);
            let room = (f64::from(left) * crate::hybrid::budget::CHARS_PER_TOKEN) as usize;
            let window = Self::for_window(Some(i64::from(ctx)));
            return Budget { chars: window.chars.min(room) };
        }
        Self::for_model(model)
    }
}

/// The editor's note in parts (`context::editor_note_parts`, `workspace_chat_code::editor_parts`) as
/// pieces under its one heading: what the user has open and selected is what the question is about;
/// the diagnostics help.
pub fn editor_pieces(parts: Vec<(&'static str, String)>) -> Vec<Piece> {
    parts
        .into_iter()
        .map(|(kind, text)| {
            let tier = if kind == "editor_diagnostics" { Tier::Relevant } else { Tier::Essential };
            Piece::new(kind, Origin::Editor, tier, text).said(Scope::Turn).head(super::EDITOR_NOTE_HEAD, "\n")
        })
        .collect()
}

/// Code blocks shorter than this are not worth a reference.
const FENCE_MIN: usize = 240;

/// One turn's pieces, compiled once everything was offered.
pub struct Compiler {
    pieces: Vec<Piece>,
    cloud: bool,
    budget: Budget,
}

fn digest(text: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    hasher.finish()
}

fn normalized(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The bodies of the fenced code blocks of `text`, with their byte ranges (fence lines included).
fn fences(text: &str) -> Vec<(std::ops::Range<usize>, String)> {
    let mut out = Vec::new();
    let mut open: Option<(usize, usize)> = None;
    let mut at = 0;
    for line in text.split_inclusive('\n') {
        let start = at;
        at += line.len();
        if !line.trim_start().starts_with("```") {
            continue;
        }
        match open.take() {
            None => open = Some((start, at)),
            Some((from, body)) => out.push((from..at, text[body..start].to_string())),
        }
    }
    out
}

impl Compiler {
    pub fn new(cloud: bool, budget: Budget) -> Self {
        Compiler { pieces: Vec::new(), cloud, budget }
    }

    /// Takes `chars` off the budget for what the turn sends outside the block — the local agent's HDP
    /// profile, which rides its system prompt — so that what the block promises still fits the window.
    pub fn reserve(&mut self, chars: usize) {
        self.budget.chars = self.budget.chars.saturating_sub(chars);
    }

    /// Offers a piece; an empty one is ignored.
    pub fn add(&mut self, piece: Piece) {
        if !piece.text.trim().is_empty() {
            self.pieces.push(piece);
        }
    }

    /// Decides every piece, appends what goes to `message`, and returns the manifest and the
    /// sources of what went. `said` records what the session is told, as before.
    pub fn finish(self, message: &mut String, said: &mut Blocks) -> (Manifest, Vec<ContextSource>) {
        let Compiler { pieces, cloud, budget } = self;
        let mut texts: Vec<String> = Vec::with_capacity(pieces.len());
        let mut statuses: Vec<Option<Status>> = vec![None; pieces.len()];
        let mut redactions = vec![0usize; pieces.len()];

        // 1–3: destination, validity, what the session holds.
        for (i, piece) in pieces.iter().enumerate() {
            let mut text = piece.text.clone();
            if cloud && piece.permission == Permission::LocalOnly {
                statuses[i] = Some(Status::Withheld);
            } else if piece.tier == Tier::Obsolete {
                statuses[i] = Some(Status::Obsolete);
            } else if piece.said && said.holds(piece.kind, &text) {
                statuses[i] = Some(Status::Held);
            }
            if cloud && piece.permission == Permission::Redact && statuses[i].is_none() {
                let (clean, found) = crate::secret_scan::redact(&text);
                text = clean;
                redactions[i] = found;
            }
            texts.push(text);
        }

        // 4: the same text from two sources goes once, under the more important of the two.
        let mut order: Vec<usize> = (0..pieces.len()).collect();
        order.sort_by_key(|&i| (pieces[i].tier, i));
        let mut seen: Vec<(String, usize)> = Vec::new();
        for &i in &order {
            if statuses[i].is_some() {
                continue;
            }
            let key = normalized(&texts[i]);
            match seen.iter().find(|(text, _)| *text == key) {
                Some((_, first)) => statuses[i] = Some(Status::Duplicate(pieces[*first].kind.to_string())),
                None => seen.push((key, i)),
            }
        }

        // 5: obligations first, then tier by tier while the budget lasts.
        let size = |i: usize, texts: &[String]| texts[i].chars().count();
        let reserved: usize = (0..pieces.len()).filter(|&i| statuses[i].is_none() && pieces[i].tier == Tier::Mandatory).map(|i| size(i, &texts)).sum();
        let mut left = budget.chars.saturating_sub(reserved);
        for &i in &order {
            if statuses[i].is_some() || pieces[i].tier == Tier::Mandatory {
                continue;
            }
            let chars = size(i, &texts);
            if chars <= left {
                left -= chars;
            } else {
                statuses[i] = Some(match pieces[i].retrieve {
                    Some(tool) => Status::Deferred(tool.to_string()),
                    None => Status::Dropped,
                });
            }
        }

        // Code blocks already shown by an earlier piece become a reference, in the order sent.
        let mut deduped = vec![0usize; pieces.len()];
        let mut shown: Vec<(String, &'static str)> = Vec::new();
        for i in 0..pieces.len() {
            if statuses[i].is_some() {
                continue;
            }
            let mut text = texts[i].clone();
            for (range, body) in fences(&texts[i]).into_iter().rev() {
                let key = normalized(&body);
                if key.chars().count() < FENCE_MIN || pieces[i].tier == Tier::Mandatory {
                    continue;
                }
                if let Some((_, where_)) = shown.iter().find(|(earlier, _)| earlier.contains(&key)) {
                    let reference = format!("```\n(mismo código que ya va arriba, en «{where_}»)\n```\n");
                    deduped[i] += range.len().saturating_sub(reference.len());
                    text.replace_range(range, &reference);
                }
            }
            for (_, body) in fences(&texts[i]) {
                let key = normalized(&body);
                if key.chars().count() >= FENCE_MIN {
                    shown.push((key, pieces[i].kind));
                }
            }
            texts[i] = text;
        }

        // Out, in the order offered.
        let mut manifest = Manifest { budget_chars: budget.chars, reserved_chars: reserved, over_budget: reserved > budget.chars, ..Default::default() };
        let mut sources = Vec::new();
        let mut headed: Vec<&'static str> = Vec::new();
        let mut deferred: Vec<String> = Vec::new();
        let mut dropped: Vec<String> = Vec::new();
        for (i, piece) in pieces.into_iter().enumerate() {
            let status = statuses[i].clone().unwrap_or(Status::Sent);
            let name = if piece.label.is_empty() { piece.kind.to_string() } else { piece.label.clone() };
            let mut sent_chars = 0;
            match &status {
                Status::Sent => {
                    // Remembered by the text offered, which is what the next turn compares.
                    if piece.said {
                        let _ = said.say(piece.kind, &piece.text);
                    }
                    let text = &texts[i];
                    if let Some(head) = piece.head.filter(|head| !headed.contains(head)) {
                        message.push_str(head);
                        headed.push(head);
                    } else if piece.head.is_some() {
                        message.push_str(piece.joiner);
                    }
                    sent_chars = text.chars().count();
                    message.push_str(text);
                    sources.extend(piece.sources.iter().cloned());
                }
                Status::Held => {
                    let _ = said.say(piece.kind, &piece.text);
                }
                Status::Deferred(tool) => deferred.push(format!("«{name}» (léelo con {tool})")),
                Status::Dropped => dropped.push(format!("«{name}»")),
                _ => {}
            }
            let chars = piece.text.chars().count();
            manifest.sent_chars += sent_chars;
            if !matches!(status, Status::Sent | Status::Withheld | Status::Obsolete) {
                manifest.saved_chars += chars;
            }
            manifest.saved_chars += deduped[i];
            manifest.entries.push(Entry {
                kind: piece.kind.to_string(),
                label: piece.label,
                origin: piece.origin,
                tier: piece.tier,
                scope: piece.scope,
                permission: piece.permission,
                validity: piece.validity,
                version: format!("{:016x}", digest(&piece.text)),
                chars,
                sent_chars,
                est_tokens: chars.div_ceil(4),
                deduped_chars: deduped[i],
                redactions: redactions[i],
                status,
                refs: piece.refs,
            });
        }
        if !deferred.is_empty() || !dropped.is_empty() {
            let mut note = String::from("\n\n[Contexto que CodeFlow no adjuntó en este turno por espacio");
            if !deferred.is_empty() {
                note.push_str(&format!("; disponible a demanda: {}", deferred.join(", ")));
            }
            if !dropped.is_empty() {
                note.push_str(&format!("; no incluido: {} — pídelo o léelo con tus herramientas si lo necesitas", dropped.join(", ")));
            }
            note.push(']');
            manifest.sent_chars += note.chars().count();
            message.push_str(&note);
        }
        (manifest, sources)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(conversation: &str) -> Blocks {
        Blocks::new(conversation, None)
    }

    fn conversation() -> String {
        format!("compiler-{}", uuid::Uuid::new_v4())
    }

    fn code(n: usize) -> String {
        (0..n).map(|i| format!("let value_{i} = compute({i});\n")).collect()
    }

    #[test]
    fn when_everything_fits_the_text_is_what_the_sources_offered_in_their_order() {
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "\n\nR").said(Scope::Global));
        compiler.add(Piece::new("mention", Origin::Mention, Tier::Essential, "\n\nM"));
        compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "\n\nY").said(Scope::Project));
        let mut message = String::from("Q");
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        assert_eq!(message, "Q\n\nR\n\nM\n\nY");
        assert!(manifest.entries.iter().all(|e| e.status == Status::Sent));
        assert_eq!(manifest.sent_chars, message.chars().count() - 1);
    }

    #[test]
    fn obligations_are_reserved_and_never_cut_while_the_optional_waits_its_turn() {
        let budget = Budget { chars: 100 };
        let mut compiler = Compiler::new(false, budget);
        compiler.add(Piece::new("memory_catalog", Origin::Tools, Tier::Complementary, "c".repeat(30)));
        compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, "h".repeat(80)));
        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Retrievable, "k".repeat(30)).retrieve("search_knowledge"));
        compiler.add(Piece::new("mention", Origin::Mention, Tier::Essential, "m".repeat(15)));
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        let status = |kind: &str| manifest.entries.iter().find(|e| e.kind == kind).unwrap().status.clone();
        assert_eq!(status("standards"), Status::Sent);
        assert_eq!(status("mention"), Status::Sent, "essential before complementary");
        assert_eq!(status("memory_catalog"), Status::Dropped);
        assert_eq!(status("knowledge"), Status::Deferred("search_knowledge".into()));
        assert!(message.contains("disponible a demanda: «knowledge» (léelo con search_knowledge)"));
        assert!(message.contains("no incluido: «memory_catalog»"));
        assert_eq!(manifest.reserved_chars, 80);

        // Obligations heavier than the budget still go, and say so.
        let mut compiler = Compiler::new(false, Budget { chars: 10 });
        compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, "h".repeat(80)));
        let (manifest, _) = compiler.finish(&mut String::new(), &mut said(&conversation()));
        assert!(manifest.over_budget);
        assert_eq!(manifest.entries[0].status, Status::Sent);
    }

    #[test]
    fn the_same_text_from_two_sources_goes_once_under_the_more_important() {
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, "\n\nsame  text"));
        compiler.add(Piece::new("pinned_1", Origin::UserInstruction, Tier::Essential, "\n\nsame text"));
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        assert_eq!(manifest.entries[0].status, Status::Duplicate("pinned_1".into()));
        assert_eq!(manifest.entries[1].status, Status::Sent);
        assert_eq!(message, "\n\nsame text");
    }

    #[test]
    fn a_code_block_already_shown_becomes_a_reference() {
        let file = code(20);
        let selection: String = file.lines().skip(3).take(10).map(|l| format!("{l}\n")).collect();
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("pinned_1", Origin::UserInstruction, Tier::Essential, format!("\n\n### a.rs\n```rust\n{file}```\n")));
        compiler.add(Piece::new("editor_selection", Origin::Editor, Tier::Essential, format!("- Selección:\n```rust\n{selection}```")).said(Scope::Turn));
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        assert!(message.contains("(mismo código que ya va arriba, en «pinned_1»)"));
        assert_eq!(message.matches("value_5 = compute(5)").count(), 1);
        assert!(manifest.entries[1].deduped_chars > 0 && manifest.saved_chars > 0);
    }

    #[test]
    fn local_only_never_reaches_a_cloud_engine_and_credentials_are_redacted() {
        let key = "AKIA".to_string() + "Z7Q2XW4RT9LMNP3K";
        let mut compiler = Compiler::new(true, Budget::for_window(None));
        compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "\n\nprivada").permission(Permission::LocalOnly));
        compiler.add(Piece::new("editor_unsaved", Origin::Editor, Tier::Essential, format!("\n\naws = \"{key}\"")));
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        assert_eq!(manifest.entries[0].status, Status::Withheld);
        assert!(!message.contains("privada"));
        assert!(!message.contains(&key), "{message}");
        assert!(manifest.entries[1].redactions > 0);

        // The local agent gets both, untouched.
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "\n\nprivada").permission(Permission::LocalOnly));
        let mut message = String::new();
        compiler.finish(&mut message, &mut said(&conversation()));
        assert!(message.contains("privada"));
    }

    #[test]
    fn what_the_session_holds_is_held_and_obsolete_never_goes() {
        let conversation = conversation();
        let mut first = Blocks::new(&conversation, None);
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "\n\nR").said(Scope::Global));
        compiler.finish(&mut String::new(), &mut first);
        first.settle(Some("s1"));

        let mut second = Blocks::new(&conversation, Some("s1"));
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "\n\nR").said(Scope::Global));
        compiler.add(Piece::new("evidence", Origin::Evidence, Tier::Obsolete, "\n\nold"));
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut second);
        assert_eq!(manifest.entries[0].status, Status::Held);
        assert_eq!(manifest.entries[1].status, Status::Obsolete);
        assert!(message.is_empty());
        assert_eq!(second.tally(), vec![("rules", 3, false)], "the tally still shows the held block");
    }

    #[test]
    fn a_group_heading_is_said_once_before_the_first_piece_that_goes() {
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("editor_file", Origin::Editor, Tier::Essential, "- a").head("\nEDITOR:\n", "\n"));
        compiler.add(Piece::new("editor_diagnostics", Origin::Editor, Tier::Relevant, "- b").head("\nEDITOR:\n", "\n"));
        let mut message = String::new();
        compiler.finish(&mut message, &mut said(&conversation()));
        assert_eq!(message, "\nEDITOR:\n- a\n- b");
    }

    #[test]
    fn the_budget_follows_the_model_window() {
        assert_eq!(Budget::for_window(Some(1_000_000)).chars, 400_000);
        assert_eq!(Budget::for_window(Some(200_000)).chars, 200_000);
        assert_eq!(Budget::for_window(None).chars, 48_000, "an unknown window is planned as 32K (3.0.22; it was 200K)");
        // From 32K up the floor is what it always was.
        assert_eq!(Budget::for_window(Some(32_768)).chars, 48_000);
        assert_eq!(Budget::for_window(Some(128_000)).chars, 128_000);
    }

    /// A small model's floor no longer outgrows its window: 48 000 characters are some 12 000
    /// tokens, more than an 8K model holds altogether.
    #[test]
    fn a_small_window_gets_a_floor_it_can_hold() {
        assert_eq!(Budget::for_window(Some(8_192)).chars, 12_288);
        assert_eq!(Budget::for_window(Some(4_096)).chars, 6_144);
        for window in [2_048_i64, 4_096, 8_192, 16_384, 32_768] {
            assert!(Budget::for_window(Some(window)).chars as i64 / 4 <= window * 3 / 8, "{window}");
        }
    }

    /// One heavy turn — long history, many tool definitions, a long tool output, a big mention —
    /// offered at 8K, 32K and 200K. What the compiler governs is its own block: never past the
    /// budget except by obligations, which go whole and are reported (`over_budget`); what did not
    /// fit is named or pointed at. The 12 288 characters of an 8K window are this block's bound, not
    /// the conversation's: the replay and the tools travel apart (the local agent fits the whole
    /// request itself, material first — `local_agent::fit_user_parts`).
    #[test]
    fn a_heavy_turn_stays_in_the_block_s_budget_at_every_window() {
        let heavy = |compiler: &mut Compiler, rules: usize| {
            compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "R".repeat(rules)));
            compiler.add(Piece::new("evidence", Origin::Evidence, Tier::Mandatory, "E".repeat(600)));
            compiler.add(Piece::new("mention", Origin::Mention, Tier::Essential, "M".repeat(30_000)));
            compiler.add(Piece::new("memories", Origin::Memory, Tier::Relevant, "Y".repeat(3_000)).said(Scope::Project));
            compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, "K".repeat(40_000)).retrieve("search_knowledge"));
            compiler.add(Piece::new("memory_catalog", Origin::Tools, Tier::Complementary, "T".repeat(8_000)).said(Scope::Project));
            compiler.add(Piece::new("thread", Origin::Thread, Tier::Retrievable, "H".repeat(120_000)).retrieve("read_context"));
        };
        let mut seen = Vec::new();
        for (window, expected) in [(8_192_i64, 12_288_usize), (32_768, 48_000), (200_000, 200_000)] {
            let budget = Budget::for_window(Some(window));
            assert_eq!(budget.chars, expected);
            let mut compiler = Compiler::new(false, budget);
            heavy(&mut compiler, 2_000);
            let mut message = String::new();
            let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
            let block: usize = manifest.entries.iter().map(|e| e.sent_chars).sum();
            assert!(block <= budget.chars, "{window}: {block} of {}", budget.chars);
            assert!(!manifest.over_budget);
            assert!(manifest.entries.iter().filter(|e| e.tier == Tier::Mandatory).all(|e| e.status == Status::Sent));
            let left_out: Vec<&Entry> = manifest.entries.iter().filter(|e| e.status != Status::Sent).collect();
            for entry in &left_out {
                assert!(matches!(entry.status, Status::Deferred(_) | Status::Dropped), "{window}: {entry:?}");
                assert!(message.contains(&format!("«{}»", entry.kind)), "{window}: what did not fit is named");
            }
            seen.push((window, block, left_out.len()));
        }
        assert!(seen[0].2 > seen[2].2, "a smaller window leaves more out: {seen:?}");
        // Obligations past the budget: sent whole, and said.
        let mut compiler = Compiler::new(false, Budget::for_window(Some(8_192)));
        heavy(&mut compiler, 20_000);
        let (manifest, _) = compiler.finish(&mut String::new(), &mut said(&conversation()));
        assert!(manifest.over_budget, "reported, not hidden");
        assert!(manifest.entries.iter().filter(|e| e.tier == Tier::Mandatory).all(|e| e.status == Status::Sent && e.sent_chars == e.chars), "no rule cut silently");
        assert!(manifest.entries.iter().filter(|e| e.tier != Tier::Mandatory).all(|e| e.status != Status::Sent), "and nothing optional rides on top");
        // A provider that reports no consumption (an OpenAI-compatible endpoint, `custom`): the block
        // is still measured in characters and its tokens marked estimated; no measured figure is made up.
        let opaque = Budget::for_engine("custom", "my-endpoint-model", || None);
        assert_eq!(opaque, Budget::for_window(None));
        assert_eq!(opaque.chars, 48_000, "an unknown model is planned as a 32K one, not 200K");
        let entry = &manifest.entries[0];
        assert_eq!(entry.est_tokens, entry.chars.div_ceil(4));
    }

    /// The window, most explicit first: what the CLI reported on a real run, then the family table,
    /// then the conservative guess — and at every size a turn's obligations go whole, said over budget
    /// when they alone pass it. 4K, 8K, 16K, 32K, 64K and 200K.
    #[test]
    fn the_window_comes_from_the_most_explicit_source_and_obligations_survive_every_size() {
        let unknown = format!("cf-endpoint-{}", uuid::Uuid::new_v4());
        assert_eq!(Budget::for_model(&unknown).chars, 48_000, "nothing known: 32K");
        assert_eq!(Budget::for_model("claude-haiku-4-5").chars, 200_000, "the family table");
        crate::ai::record_context_window(&unknown, 128_000);
        assert_eq!(Budget::for_model(&unknown).chars, 128_000, "the CLI's own word beats the guess");
        let expected = [(4_096_i64, 6_144_usize), (8_192, 12_288), (16_384, 24_576), (32_768, 48_000), (65_536, 65_536), (200_000, 200_000)];
        for (window, chars) in expected {
            let budget = Budget::for_window(Some(window));
            assert_eq!(budget.chars, chars, "{window}");
            assert!(budget.chars as i64 <= window * 3 / 2 || window >= 32_000, "{window}: never more than ~3/8 of a small window in tokens");
            let mut compiler = Compiler::new(false, budget);
            compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "R".repeat(5_000)));
            compiler.add(Piece::new("evidence", Origin::Evidence, Tier::Mandatory, "E".repeat(2_000)));
            compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, "K".repeat(30_000)).retrieve("search_knowledge"));
            let mut message = String::from("la petición del usuario");
            let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
            assert!(message.starts_with("la petición del usuario"), "{window}: the request is the message's own, before any block");
            assert!(manifest.entries.iter().filter(|e| e.tier == Tier::Mandatory).all(|e| e.status == Status::Sent && e.sent_chars == e.chars), "{window}: obligations whole");
            assert_eq!(manifest.over_budget, 7_000 > chars, "{window}: past the budget is said, not hidden");
            let knowledge = manifest.entries.iter().find(|e| e.kind == "knowledge").unwrap();
            if knowledge.status != Status::Sent {
                assert!(message.contains("«knowledge»"), "{window}: what was left out is named");
            }
        }
    }

    /// The in-process agent is budgeted by the window the user gave it, not by a guess from its id.
    #[test]
    fn the_local_agent_is_budgeted_by_its_own_window() {
        let local = crate::local_agent::PROVIDER_ID;
        // What its window has left after the answer, the tools and its instructions (see
        // `local_agent::tests::the_whole_window_is_accounted_for_from_4k_to_200k`).
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || Some(8_192)).chars, 3_360);
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || None).chars, 3_360);
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || Some(4_096)).chars, 0, "nothing optional fits; obligations still go, said over budget");
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || Some(16_384)).chars, 21_792);
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || Some(32_768)).chars, 48_000, "from 32K the window's own share is the smaller");
        assert_eq!(Budget::for_engine(local, "qwen3:8b", || Some(65_536)).chars, 65_536);
        assert_eq!(Budget::for_engine("claude", "unknown-model", || Some(8_192)), Budget::for_model("unknown-model"));
    }

    /// Compiling is not where a turn's time goes: 200 pieces, a tenth of them code, well under the
    /// time of one database read.
    #[test]
    fn compiling_a_large_turn_is_fast() {
        let mut compiler = Compiler::new(true, Budget::for_window(None));
        for i in 0..200 {
            let text = if i % 10 == 0 { format!("\n```rust\n{}```\n", code(40)) } else { format!("\n\npiece {i} {}", "x".repeat(400)) };
            compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, text));
        }
        let started = std::time::Instant::now();
        let (manifest, _) = compiler.finish(&mut String::new(), &mut said(&conversation()));
        let took = started.elapsed();
        eprintln!("compile 200 pieces: {took:?}, sent {} chars, saved {}", manifest.sent_chars, manifest.saved_chars);
        assert!(took < std::time::Duration::from_millis(500), "{took:?}");
    }
    /// The shape «Ver lo enviado» reads (`SentEntry` in the frontend).
    #[test]
    fn the_manifest_serializes_as_the_interface_reads_it() {
        let mut compiler = Compiler::new(false, Budget::for_window(None));
        compiler.add(Piece::new("pinned_1", Origin::UserInstruction, Tier::Essential, "\n\nx"));
        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, "\n\nx"));
        let (manifest, _) = compiler.finish(&mut String::new(), &mut said(&conversation()));
        let json = serde_json::to_value(&manifest).unwrap();
        assert_eq!(json["entries"][0]["status"], "sent");
        assert!(json["entries"][0].get("detail").is_none());
        assert_eq!(json["entries"][1]["status"], "duplicate");
        assert_eq!(json["entries"][1]["detail"], "pinned_1");
        assert_eq!(json["entries"][1]["tier"], "relevant");
        assert!(json["entries"][1]["estTokens"].is_number() && json["budgetChars"].is_number());
    }

    /// What the compiler saves on a heavy turn that points at one file from three sides — pinned,
    /// selected, and found again by the knowledge search — against what the sources appended on
    /// their own before it (the sum of what they offered). Printed for the record; the assertion is
    /// only that nothing mandatory is lost and the repeated code goes once.
    #[test]
    fn a_file_pointed_at_from_three_sides_goes_once() {
        let file = code(120);
        let selection: String = file.lines().skip(10).take(60).map(|l| format!("{l}\n")).collect();
        let passage: String = file.lines().skip(40).take(30).map(|l| format!("{l}\n")).collect();
        let mut compiler = Compiler::new(true, Budget::for_model("claude-sonnet-5-5"));
        compiler.add(Piece::new("rules", Origin::AppRules, Tier::Mandatory, "\n\n".to_string() + &"regla ".repeat(300)).said(Scope::Global));
        compiler.add(Piece::new("standards", Origin::Hdp, Tier::Mandatory, "\n\n".to_string() + &"MUST ".repeat(800)).said(Scope::Project));
        compiler.add(Piece::new("pinned_1", Origin::Knowledge, Tier::Essential, format!("\n\n### src/store.rs\n```rust\n{file}```\n")).said(Scope::Conversation));
        compiler.add(Piece::new("editor_selection", Origin::Editor, Tier::Essential, format!("- Selección en src/store.rs, líneas 11–70:\n```rust\n{selection}```")).said(Scope::Turn));
        compiler.add(Piece::new("knowledge", Origin::Knowledge, Tier::Relevant, format!("\n\n[Pasajes]\nsrc/store.rs:41-70\n```rust\n{passage}```\n")));
        let offered: usize = compiler.pieces.iter().map(|p| p.text.chars().count()).sum();
        let mut message = String::new();
        let (manifest, _) = compiler.finish(&mut message, &mut said(&conversation()));
        eprintln!(
            "three-sided file: offered {offered} chars, sent {} ({:.0} % less); est. tokens {} → {}",
            manifest.sent_chars,
            100.0 * (offered - manifest.sent_chars) as f64 / offered as f64,
            offered.div_ceil(4),
            manifest.sent_chars.div_ceil(4)
        );
        assert_eq!(message.matches("value_50 = compute(50)").count(), 1);
        assert!(message.contains(&"MUST ".repeat(800)), "obligations untouched");
        assert!(manifest.sent_chars < offered);
    }

}
