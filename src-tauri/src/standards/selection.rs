use std::future::Future;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::db::models::Project;
use std::collections::{BTreeSet, HashMap};
use std::sync::{LazyLock, Mutex};

use crate::knowledge::embed::{cosine, Space};
use crate::knowledge::index::query_terms;

use super::Standard;

const MAX_SELECTED: usize = 3;
const SEMANTIC_FLOOR: f32 = 0.50;
const SEMANTIC_MARGIN: f32 = 0.03;
const SIGNAL_BONUS: f32 = 0.10;
const SEMANTIC_BUDGET: std::time::Duration = std::time::Duration::from_millis(2500);
const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";
const MAX_INVARIANT_CHARS: usize = 640;
const REQUIRED_HEADING: &str = "\n\nApproved architecture requirements for";
const REQUIRED_CORE: &str = "\n\nHDP requirements for edits: follow repository rules and approved architecture, keep existing tests and checks intact, and report any required verification that did not run.\n";
const GUIDANCE_HEADING: &str = "\n\nHDP guidance for this task";
const MENTION_RANGE: &str = " (líneas ";
const INVALID_UNIT: &str = "a knowledge unit needs a domain, SemVer version, nonempty signal groups, a short invariant, sources and a review date";
const INVALID_REQUIREMENT: &str = "a knowledge unit's package compatibility needs a package name and a SemVer range";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Unit {
    pub domain: String,
    pub version: String,
    pub signals: Vec<Vec<String>>,
    #[serde(default)]
    pub packages: Vec<Package>,
    pub invariant: String,
    #[serde(default)]
    pub related: Vec<String>,
    #[serde(default)]
    pub verification: Vec<String>,
    #[serde(default)]
    pub reference_query: Option<String>,
    pub sources: Vec<String>,
    pub reviewed_at: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Package {
    pub name: String,
    pub version: String,
}

impl Unit {
    pub(super) fn validate(&self) -> Result<(), String> {
        let version = semver::Version::parse(&self.version);
        let reviewed = chrono::NaiveDate::parse_from_str(&self.reviewed_at, "%Y-%m-%d");
        let signal_groups_valid = !self.signals.is_empty() && self.signals.iter().all(|group| {
            !group.is_empty() && group.iter().all(|signal| !query_terms(signal).is_empty())
        });
        let invariant_len = self.invariant.chars().count();
        let invariant_valid = (1..=MAX_INVARIANT_CHARS).contains(&invariant_len);
        let valid = !self.domain.trim().is_empty() && version.is_ok() && reviewed.is_ok() && signal_groups_valid && invariant_valid && !self.sources.is_empty();
        if !valid {
            return Err(INVALID_UNIT.to_string());
        }
        for package in &self.packages {
            let requirement = semver::VersionReq::parse(&package.version);
            let name = package.name.trim();
            if name.is_empty() || requirement.is_err() {
                return Err(INVALID_REQUIREMENT.to_string());
            }
        }
        Ok(())
    }
}

#[derive(Default)]
pub struct Guidance {
    pub text: String,
    pub ids: Vec<String>,
    pub semantic: bool,
}

pub struct Semantic {
    query: Vec<f32>,
    cards: HashMap<String, Vec<f32>>,
}

type CardKey = (String, String);

static CARD_WORK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

static CARD_VECTORS: LazyLock<Mutex<HashMap<CardKey, Vec<f32>>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
pub(crate) fn forget_cards() {
    if let Ok(mut cache) = CARD_VECTORS.lock() {
        cache.clear();
    }
}

pub fn card_text(standard: &Standard) -> String {
    let Some(unit) = &standard.unit else { return String::new() };
    let signals = unit.signals.iter().flatten().cloned().collect::<Vec<_>>().join(", ");
    format!("{}. {}\n{}\n{signals}", standard.title, standard.description, unit.invariant)
}

fn cached_card(space: &str, standard: &Standard) -> Option<Vec<f32>> {
    let cache = CARD_VECTORS.lock().ok()?;
    cache.get(&(space.to_string(), standard.hash.clone())).cloned()
}

async fn embed_cards(space: &Space, standards: &[Standard]) -> Option<HashMap<String, Vec<f32>>> {
    let units: Vec<&Standard> = standards.iter().filter(|standard| standard.unit.is_some()).collect();
    let _only_one_embeds = CARD_WORK.lock().await;
    let missing: Vec<&Standard> = units.iter().copied().filter(|standard| cached_card(&space.name, standard).is_none()).collect();
    if !missing.is_empty() {
        let texts: Vec<String> = missing.iter().map(|standard| card_text(standard)).collect();
        let vectors = space.embed_documents(&texts).await.ok()?;
        let mut cache = CARD_VECTORS.lock().ok()?;
        for (standard, vector) in missing.iter().zip(vectors) {
            cache.insert((space.name.clone(), standard.hash.clone()), vector);
        }
    }
    Some(units.into_iter().filter_map(|standard| cached_card(&space.name, standard).map(|vector| (standard.id.clone(), vector))).collect())
}

/// What the local embedder says about `question` against every unit, within [`SEMANTIC_BUDGET`]. The work
/// continues in its own task when the budget ends, so the unit vectors are there for the next question.
/// `None` when no embedding model is installed or it did not answer in time: selection is then by signals.
pub async fn semantic_for(setting: Option<String>, ollama_url: Option<String>, standards: Vec<Standard>, question: String) -> Option<Semantic> {
    let url = ollama_url.unwrap_or_else(|| DEFAULT_OLLAMA_URL.to_string());
    let space = Space::resolve(setting.as_deref(), &url).await?;
    let work = tokio::spawn(async move {
        let cards = embed_cards(&space, &standards).await?;
        let query = space.embed_query(&question).await.ok()?;
        Some(Semantic { query, cards })
    });
    tokio::time::timeout(SEMANTIC_BUDGET, work).await.ok()?.ok()?
}

/// What of a selected unit's body is delivered.
#[derive(Clone, Copy, Debug)]
pub enum Detail<'a> {
    /// The unit's one-paragraph invariant (what a chat sends by default).
    Invariant,
    /// The whole body.
    Full,
    /// Only these `## ` sections of the body, in the order the body has them (a v2 unit, see
    /// `docs/hdp-unit-format.md`). A unit without any of them falls back to its invariant.
    #[cfg_attr(not(test), allow(dead_code))]
    Sections(&'a [&'a str]),
}

/// The `## ` sections of `body` whose heading is one of `names`, each with its heading.
pub fn sections(body: &str, names: &[&str]) -> String {
    let mut out = String::new();
    let mut keep = false;
    for line in body.lines() {
        if let Some(heading) = line.strip_prefix("## ") {
            keep = names.iter().any(|name| heading.trim() == *name);
        }
        if keep {
            out.push_str(line);
            out.push('\n');
        }
    }
    out.trim_end().to_string()
}

#[cfg(test)]
pub fn select(standards: &[Standard], root: &Path, question: &str, path: Option<&Path>, full: bool) -> Guidance {
    select_with(standards, root, question, path, if full { Detail::Full } else { Detail::Invariant })
}

pub struct Fit<'a> {
    pub standard: &'a Standard,
    pub unit: &'a Unit,
    pub matched: Vec<Vec<String>>,
}

impl Fit<'_> {
    pub fn score(&self) -> usize {
        self.matched.iter().map(Vec::len).sum()
    }

    pub fn applicable(&self) -> bool {
        self.matched.iter().all(|group| !group.is_empty())
    }
}

pub fn fits<'a>(standards: &'a [Standard], question: &str) -> Vec<Fit<'a>> {
    let asked = super::matching::words(question);
    standards.iter().filter_map(|standard| {
        let unit = standard.unit.as_ref()?;
        let matched = unit.signals.iter().map(|group| {
            group.iter().filter(|signal| super::matching::signal_matches(signal, &asked)).cloned().collect()
        }).collect();
        Some(Fit { standard, unit, matched })
    }).collect()
}

pub fn compatible_ids(standards: &[Standard], root: &Path, path: Option<&Path>) -> BTreeSet<String> {
    let units: Vec<_> = standards.iter().filter_map(|standard| standard.unit.as_ref().map(|unit| (standard, unit))).collect();
    let versioned = units.iter().any(|(_, unit)| !unit.packages.is_empty());
    let scan = versioned.then(|| crate::deps::manifests::scan_for_path(root, path));
    units.into_iter().filter(|(_, unit)| unit.packages.iter().all(|package| {
        let Some(scan) = &scan else { return false };
        let Ok(required) = semver::VersionReq::parse(&package.version) else { return false };
        scan.declared.iter().filter(|dep| dep.name == package.name).filter_map(|dep| dep.resolved.as_deref()).any(|resolved| {
            let version = semver::Version::parse(resolved);
            version.is_ok_and(|version| required.matches(&version))
        })
    })).map(|(standard, _)| standard.id.clone()).collect()
}

#[cfg(test)]
pub fn select_with(standards: &[Standard], root: &Path, question: &str, path: Option<&Path>, detail: Detail) -> Guidance {
    select_scored(standards, root, question, path, detail, None)
}

/// Units by signals alone: the deterministic floor, used when no embedder answered.
fn by_signals<'a>(standards: &'a [Standard], allowed: &BTreeSet<String>, question: &str) -> Vec<(&'a Standard, &'a Unit)> {
    let mut found: Vec<_> = fits(standards, question).into_iter().filter(|fit| allowed.contains(&fit.standard.id)).filter(Fit::applicable).map(|fit| (fit.score(), fit.standard, fit.unit)).collect();
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
    found.into_iter().map(|(_, standard, unit)| (standard, unit)).collect()
}

/// Units a question is about: signals decide what applies exactly and add [`SIGNAL_BONUS`]; the embedding
/// of the question against each unit's card decides what the signals' words did not name. Nothing
/// under [`SEMANTIC_FLOOR`] is delivered (abstention), and only what stays within [`SEMANTIC_MARGIN`] of the best.
fn by_meaning<'a>(standards: &'a [Standard], allowed: &BTreeSet<String>, question: &str, semantic: &Semantic) -> Vec<(&'a Standard, &'a Unit)> {
    let fitted: Vec<_> = fits(standards, question).into_iter().filter(|fit| allowed.contains(&fit.standard.id)).collect();
    let mut scored: Vec<(f32, &Standard, &Unit)> = fitted.iter().filter_map(|fit| {
        let exact = fit.applicable();
        let score = match semantic.cards.get(&fit.standard.id) {
            Some(card) => cosine(&semantic.query, card) + if exact { SIGNAL_BONUS } else { 0.0 },
            None if exact => SEMANTIC_FLOOR,
            None => return None,
        };
        Some((score, fit.standard, fit.unit))
    }).collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
    let best = scored.first().map_or(0.0, |top| top.0);
    scored.into_iter().filter(|(score, _, _)| *score >= SEMANTIC_FLOOR && *score >= best - SEMANTIC_MARGIN).map(|(_, standard, unit)| (standard, unit)).collect()
}

pub fn select_scored(standards: &[Standard], root: &Path, question: &str, path: Option<&Path>, detail: Detail, semantic: Option<&Semantic>) -> Guidance {
    let allowed = compatible_ids(standards, root, path);
    let candidates = match semantic {
        Some(semantic) => by_meaning(standards, &allowed, question, semantic),
        None => by_signals(standards, &allowed, question),
    };
    let mut guidance = Guidance::default();
    guidance.semantic = semantic.is_some();
    for (standard, unit) in candidates.into_iter().take(MAX_SELECTED) {
        append(&mut guidance, standard, unit, detail);
    }
    guidance
}

fn append(guidance: &mut Guidance, standard: &Standard, unit: &Unit, detail: Detail) {
    if guidance.text.is_empty() {
        guidance.text.push_str(GUIDANCE_HEADING);
        guidance.text.push('\n');
    }
    let shown = match detail {
        Detail::Invariant => unit.invariant.clone(),
        Detail::Full => standard.body.clone(),
        Detail::Sections(names) => {
            let picked = sections(&standard.body, names);
            if picked.is_empty() { unit.invariant.clone() } else { picked }
        }
    };
    guidance.text.push_str(&format!("\n[{}@{}] {}\n{shown}\n", standard.id, unit.version, standard.title));
    guidance.ids.push(standard.id.clone());
}

/// The units named by `ids`, rendered exactly as a selection would, with no gate and no scoring.
/// The diagnostic arm of the evaluation lab hands over the corpus's labelled units this way, so a
/// result that differs from the selected arm is about retrieval and not about what the model does
/// with the knowledge.
#[cfg(test)]
pub fn labelled(standards: &[Standard], ids: &[String], detail: Detail) -> Guidance {
    let mut guidance = Guidance::default();
    for id in ids {
        let found = standards.iter().find(|standard| &standard.id == id);
        let pair = found.and_then(|standard| standard.unit.as_ref().map(|unit| (standard, unit)));
        if let Some((standard, unit)) = pair {
            append(&mut guidance, standard, unit, detail);
        }
    }
    guidance
}

pub struct Prepared {
    root: PathBuf,
    required: String,
    units: Vec<Standard>,
    embedding: Embedding,
}

#[derive(Default)]
struct Embedding {
    setting: Option<String>,
    ollama_url: Option<String>,
}

impl Prepared {
    pub fn for_project(conn: &rusqlite::Connection, project: Option<&Project>, writes: bool) -> Option<Self> {
        let project = project?;
        let enabled = crate::harness::enabled_for(conn, project);
        if !enabled {
            return None;
        }
        let required = if writes {
            let approved = crate::harness::store::architecture_approval(conn, &project.id).ok().flatten();
            let rules = approved.and_then(|approval| super::architecture::parse(&approval.body).ok());
            let root = Path::new(&project.local_path);
            let rule_files = super::rule_files(root);
            let core = if rule_files.is_empty() {
                REQUIRED_CORE.to_string()
            } else {
                let names = rule_files.join(", ");
                format!("{REQUIRED_CORE}Read the applicable repository rules ({names}) before changing files.\n")
            };
            rules.map_or_else(|| core.clone(), |rules| {
                let lines = super::architecture::describe(&rules);
                let requirements = lines.join("\n");
                format!("{core}{REQUIRED_HEADING} {}:\n{requirements}\n", project.name)
            })
        } else {
            String::new()
        };
        let catalog = super::for_repository(conn, project);
        let units = catalog.into_iter().filter(|standard| standard.unit.is_some()).collect();
        let embedding = Embedding {
            setting: crate::db::queries::get_setting(conn, crate::knowledge::embed::KEY_EMBED_MODEL).ok().flatten(),
            ollama_url: crate::db::queries::get_setting(conn, crate::hybrid::config::KEY_URL_OLLAMA).ok().flatten(),
        };
        Some(Self { root: PathBuf::from(&project.local_path), required, units, embedding })
    }

    pub async fn note(self, question: &str, path: Option<&str>, full: bool) -> String {
        let root = self.root.to_string_lossy();
        let mentioned = crate::ai::mentioned_paths(question, &root);
        let explicit = mentioned.first().map(|path| path.split_once(MENTION_RANGE).map_or(path.as_str(), |(path, _)| path));
        let path = explicit.or(path);
        let path = path.and_then(|path| crate::context::inside(&self.root, path)).map(|path| self.root.join(path));
        let semantic = semantic_for(self.embedding.setting.clone(), self.embedding.ollama_url.clone(), self.units.clone(), question.to_string()).await;
        let detail = if full { Detail::Full } else { Detail::Invariant };
        let guidance = select_scored(&self.units, &self.root, question, path.as_deref(), detail, semantic.as_ref());
        format!("{}{}", self.required, guidance.text)
    }
}

tokio::task_local! {
    static PROTECTED: String;
}

pub async fn within<F: Future>(note: String, work: F) -> F::Output {
    PROTECTED.scope(note, work).await
}

pub(crate) fn protected() -> String {
    PROTECTED.try_with(Clone::clone).unwrap_or_default()
}


#[cfg(test)]
mod tests {
    use super::*;

    const TOKIO_ID: &str = "rust-tokio-blocking";
    const INBOX_ID: &str = "distributed-idempotent-consumer";
    const TOKIO_QUERY: &str = "How do I cancel spawn_blocking in Tokio?";
    const INBOX_QUERY: &str = "Fix duplicate Kafka consumer deliveries";
    const UNRELATED_QUERY: &str = "Change the spacing of a React button";
    const CARGO_MANIFEST: &str = "Cargo.toml";
    const CARGO_LOCK: &str = "Cargo.lock";
    const NESTED_ROOT: &str = "apps/worker";
    const WORKER_SOURCE: &str = "src/main.rs";
    const MANIFEST: &str = "[package]\nname = \"worker\"\nversion = \"0.1.0\"\n[dependencies]\ntokio = \"1\"\n";
    const LOCK: &str = "[[package]]\nname = \"tokio\"\nversion = \"1.41.1\"\nsource = \"registry+https://github.com/rust-lang/crates.io-index\"\n";

    #[test]
    fn selected_units_need_intent_and_compatible_resolved_versions() {
        let root = crate::harness::candidate::Scratch::new("hdp-selection").unwrap();
        let worker = root.path().join(NESTED_ROOT);
        let worker_src = worker.join("src");
        std::fs::create_dir_all(&worker_src).unwrap();
        std::fs::write(worker.join(CARGO_MANIFEST), MANIFEST).unwrap();
        let worker_file = worker.join(WORKER_SOURCE);
        std::fs::write(&worker_file, "").unwrap();
        let crate_file = worker.join(CARGO_LOCK);
        let catalog = super::super::catalog_in(root.path());
        let before = select(&catalog, root.path(), TOKIO_QUERY, Some(&worker_file), false);
        assert!(before.ids.is_empty());
        std::fs::write(crate_file, LOCK).unwrap();
        let after = select(&catalog, root.path(), TOKIO_QUERY, Some(&worker_file), false);
        let outside = select(&catalog, root.path(), TOKIO_QUERY, None, false);
        let consumer = select(&catalog, root.path(), INBOX_QUERY, None, false);
        let unrelated = select(&catalog, root.path(), UNRELATED_QUERY, None, false);
        assert_eq!(after.ids, [TOKIO_ID]);
        assert!(outside.ids.is_empty());
        assert_eq!(consumer.ids, [INBOX_ID]);
        assert!(unrelated.ids.is_empty());
    }
}
