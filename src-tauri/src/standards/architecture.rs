//! «Este módulo no importa de aquel»: a repository's architecture rules, checked against the import
//! graph the code map already reads ([`crate::codemap`]). Nothing here asks a model, and nothing is
//! run: a rule is a few globs and the check is a walk over the imports each file wrote.
//!
//! The format is small on purpose — four kinds of rule over modules named by glob — so it reads in
//! a review like any other file of the repository:
//!
//! ```yaml
//! kind: ArchitectureRules
//! version: 1
//! modules:
//!   orders: src/orders/**
//!   billing: src/billing/**
//!   shared: src/shared/**
//! rules:
//!   - name: orders-no-billing
//!     kind: forbid            # `from` may not import `to`
//!     from: [orders]
//!     to: [billing]
//!     reason: They talk through events.
//!   - name: db-behind-repositories
//!     kind: only              # only `from` may import `to`
//!     from: [src/repositories/**]
//!     to: [src/db/**]
//!     severity: advisory
//!   - name: no-cycles
//!     kind: acyclic           # no import cycle among these modules
//!     among: [orders, billing, shared]
//!   - name: layers
//!     kind: layers            # top first; a layer never imports one above it
//!     layers: [[orders, billing], [shared]]
//! ```
//!
//! A module is a name from `modules` or a glob written in place (`**` crosses folders, `*` does
//! not; a plain folder means everything under it). What the check sees is what the code map
//! resolves: see [`crate::codemap::resolve::knows_imports`] for the languages, and [`Outcome`] for
//! how many files of a run were outside them.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize};

use crate::codemap::Snapshot;

/// What a rules file is called in messages, wherever it is kept.
pub const RULES_PATH: &str = ".harness/architecture.yaml";
/// Violations reported per rule; a rule broken everywhere says so once it has made its point.
const MAX_PER_RULE: usize = 100;
/// Modules a proposal names, the largest first.
const MAX_MODULES: usize = 24;

fn blocking() -> String {
    "blocking".into()
}

fn strings(value: serde_json::Value) -> Result<Vec<String>, String> {
    match value {
        serde_json::Value::Null => Ok(Vec::new()),
        serde_json::Value::String(one) => Ok(vec![one]),
        serde_json::Value::Array(items) => items.into_iter().map(|item| item.as_str().map(str::to_string).ok_or_else(|| "expected text".to_string())).collect(),
        _ => Err("expected a text or a list of texts".into()),
    }
}

/// `a` and `[a, b]` both read as a list: one module is the common case, and a list of one is noise.
fn one_or_many<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<String>, D::Error> {
    strings(serde_json::Value::deserialize(deserializer)?).map_err(serde::de::Error::custom)
}

fn layers_of<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Vec<String>>, D::Error> {
    let serde_json::Value::Array(items) = serde_json::Value::deserialize(deserializer)? else { return Err(serde::de::Error::custom("layers: expected a list")) };
    items.into_iter().map(|item| strings(item).map_err(serde::de::Error::custom)).collect()
}

fn modules_of<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<String, Vec<String>>, D::Error> {
    let raw = BTreeMap::<String, serde_json::Value>::deserialize(deserializer)?;
    raw.into_iter().map(|(name, value)| strings(value).map(|globs| (name, globs)).map_err(serde::de::Error::custom)).collect()
}

/// One rule. Which of `from`, `to`, `among` and `layers` it uses is its `kind`'s.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub name: String,
    /// `forbid`, `only`, `acyclic` or `layers`.
    pub kind: String,
    /// `forbid`: who may not import `to`. `only`: the only ones that may.
    #[serde(default, deserialize_with = "one_or_many")]
    pub from: Vec<String>,
    #[serde(default, deserialize_with = "one_or_many")]
    pub to: Vec<String>,
    /// `acyclic`: the modules that must not import each other in a circle.
    #[serde(default, deserialize_with = "one_or_many")]
    pub among: Vec<String>,
    /// `layers`: top first, each layer one module or several side by side.
    #[serde(default, deserialize_with = "layers_of")]
    pub layers: Vec<Vec<String>>,
    /// Why the rule exists, said with every violation.
    #[serde(default)]
    pub reason: String,
    /// `blocking` fails the change; `advisory` only reports.
    #[serde(default = "blocking")]
    pub severity: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RuleSet {
    #[serde(default, skip_serializing)]
    pub kind: Option<String>,
    #[serde(default, skip_serializing)]
    pub version: Option<u32>,
    /// Names for globs, so a rule reads «orders», not `src/app/modules/orders/**`.
    #[serde(default, deserialize_with = "modules_of")]
    pub modules: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub rules: Vec<Rule>,
}

/// The rules in `text`, refused with what is wrong when something is.
pub fn parse(text: &str) -> Result<RuleSet, String> {
    let value = crate::harness::files::yaml_value(text, RULES_PATH).map_err(|e| e.message)?;
    if let Some(kind) = value.get("kind") {
        if kind.as_str() != Some("ArchitectureRules") {
            return Err(format!("{RULES_PATH}: kind {kind} is not ArchitectureRules"));
        }
    }
    if value.get("version").and_then(serde_json::Value::as_u64).is_some_and(|v| v > 1) {
        return Err(format!("{RULES_PATH}: this version of CodeFlow reads version 1 of the rules"));
    }
    let rules: RuleSet = serde_json::from_value(value).map_err(|e| format!("invalid architecture rules ({RULES_PATH}): {e}"))?;
    validate(&rules)?;
    Ok(rules)
}

fn has_glob(pattern: &str) -> bool {
    pattern.contains(['*', '?', '[', '{'])
}

/// The globs a module reference stands for: a name's own, or the reference itself. A plain folder
/// (or file) means itself and everything under it.
fn globs_of(rules: &RuleSet, reference: &str) -> Vec<String> {
    let listed = rules.modules.get(reference).cloned().unwrap_or_else(|| vec![reference.to_string()]);
    listed
        .into_iter()
        .flat_map(|glob| {
            let glob = glob.trim().trim_start_matches("./").trim_end_matches('/').to_string();
            if has_glob(&glob) { vec![glob] } else { vec![format!("{glob}/**"), glob] }
        })
        .collect()
}

fn matcher(rules: &RuleSet, references: &[String]) -> Result<globset::GlobSet, String> {
    let mut builder = globset::GlobSetBuilder::new();
    for reference in references {
        for glob in globs_of(rules, reference) {
            builder.add(globset::GlobBuilder::new(&glob).literal_separator(true).build().map_err(|e| format!("«{reference}»: {e}"))?);
        }
    }
    builder.build().map_err(|e| e.to_string())
}

/// What is wrong with a rule set, all of it at once, or nothing.
pub fn validate(rules: &RuleSet) -> Result<(), String> {
    let mut issues = Vec::new();
    for (name, globs) in &rules.modules {
        if name.trim().is_empty() || has_glob(name) || name.contains('/') {
            issues.push(format!("module \"{name}\": a name is a plain word, without / or *"));
        }
        if globs.iter().all(|g| g.trim().is_empty()) {
            issues.push(format!("module \"{name}\": it needs at least one path"));
        }
    }
    let mut seen = BTreeSet::new();
    for rule in &rules.rules {
        let name = rule.name.trim();
        if name.is_empty() {
            issues.push("a rule has no name".to_string());
        } else if !seen.insert(name) {
            issues.push(format!("duplicate rule name \"{name}\""));
        }
        if !["blocking", "advisory"].contains(&rule.severity.as_str()) {
            issues.push(format!("rule \"{name}\": severity must be blocking or advisory"));
        }
        let mut used: Vec<&String> = Vec::new();
        match rule.kind.as_str() {
            "forbid" | "only" => {
                if rule.from.is_empty() || rule.to.is_empty() {
                    issues.push(format!("rule \"{name}\": {} needs from and to", rule.kind));
                }
                used.extend(rule.from.iter().chain(&rule.to));
            }
            "acyclic" => {
                if rule.among.len() < 2 {
                    issues.push(format!("rule \"{name}\": acyclic needs at least two modules in among"));
                }
                used.extend(&rule.among);
            }
            "layers" => {
                if rule.layers.len() < 2 || rule.layers.iter().any(Vec::is_empty) {
                    issues.push(format!("rule \"{name}\": layers needs at least two layers, none of them empty"));
                }
                used.extend(rule.layers.iter().flatten());
            }
            other => issues.push(format!("rule \"{name}\": unknown kind \"{other}\" (forbid, only, acyclic, layers)")),
        }
        for reference in used {
            if reference.trim().is_empty() {
                issues.push(format!("rule \"{name}\": an empty module"));
            } else if let Err(e) = matcher(rules, std::slice::from_ref(reference)) {
                issues.push(format!("rule \"{name}\": {e}"));
            }
        }
    }
    if issues.is_empty() { Ok(()) } else { Err(format!("invalid architecture rules ({RULES_PATH}):\n- {}", issues.join("\n- "))) }
}

fn inline(items: &[String]) -> String {
    format!("[{}]", items.iter().map(|item| crate::harness::files::yaml_scalar(item)).collect::<Vec<_>>().join(", "))
}

/// The rules as the file keeps them: one rule a block, lists on one line, for a person to read in
/// a diff.
pub fn to_yaml(rules: &RuleSet) -> String {
    use crate::harness::files::yaml_scalar;
    let mut out = String::from("# Architecture rules of this repository. CodeFlow checks them against its import graph.\nkind: ArchitectureRules\nversion: 1\n");
    if !rules.modules.is_empty() {
        out.push_str("modules:\n");
        for (name, globs) in &rules.modules {
            match globs.as_slice() {
                [one] => out.push_str(&format!("  {}: {}\n", yaml_scalar(name), yaml_scalar(one))),
                many => out.push_str(&format!("  {}: {}\n", yaml_scalar(name), inline(many))),
            }
        }
    }
    if rules.rules.is_empty() {
        out.push_str("rules: []\n");
        return out;
    }
    out.push_str("rules:\n");
    for rule in &rules.rules {
        out.push_str(&format!("  - name: {}\n    kind: {}\n", yaml_scalar(&rule.name), rule.kind));
        match rule.kind.as_str() {
            "acyclic" => out.push_str(&format!("    among: {}\n", inline(&rule.among))),
            "layers" => {
                out.push_str("    layers:\n");
                for layer in &rule.layers {
                    out.push_str(&format!("      - {}\n", inline(layer)));
                }
            }
            _ => out.push_str(&format!("    from: {}\n    to: {}\n", inline(&rule.from), inline(&rule.to))),
        }
        if !rule.reason.trim().is_empty() {
            out.push_str(&format!("    reason: {}\n", yaml_scalar(rule.reason.trim())));
        }
        if rule.severity != "blocking" {
            out.push_str(&format!("    severity: {}\n", rule.severity));
        }
    }
    out
}

/// The rules as a model is told them, one line each.
pub fn describe(rules: &RuleSet) -> Vec<String> {
    let list = |items: &[String]| items.join(", ");
    let mut out: Vec<String> = Vec::new();
    for rule in &rules.rules {
        let what = match rule.kind.as_str() {
            "forbid" => format!("{} must not import {}", list(&rule.from), list(&rule.to)),
            "only" => format!("only {} may import {}", list(&rule.from), list(&rule.to)),
            "acyclic" => format!("no import cycle among {}", list(&rule.among)),
            _ => format!("layers, top first: {} — a layer never imports one above it", rule.layers.iter().map(|l| list(l)).collect::<Vec<_>>().join(" > ")),
        };
        let reason = if rule.reason.trim().is_empty() { String::new() } else { format!(" — {}", rule.reason.trim()) };
        out.push(format!("- {} ({}): {what}{reason}", rule.name, rule.severity));
    }
    if !rules.modules.is_empty() {
        out.push(format!("  modules: {}", rules.modules.iter().map(|(name, globs)| format!("{name} = {}", globs.join(" + "))).collect::<Vec<_>>().join("; ")));
    }
    out
}

/// One import that breaks a rule — or, for `acyclic`, one circle of them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Violation {
    pub rule: String,
    pub kind: String,
    pub severity: String,
    /// The importing file, and the line of the import when it could be found in it.
    pub file: String,
    pub line: Option<u32>,
    /// The file it imports.
    pub imported: String,
    /// The import as the file wrote it.
    pub spec: String,
    /// What is wrong, in one line.
    pub message: String,
    /// The hops of a circle, each with the import that makes it.
    pub detail: String,
    pub reason: String,
}

/// What a run of the rules found, and how much of the repository it could judge.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub violations: Vec<Violation>,
    /// Violations left out, beyond [`MAX_PER_RULE`] of one rule.
    pub more: usize,
    /// Code files the map holds, and the imports among them that were judged.
    pub files: usize,
    pub imports: usize,
    /// Files per language whose imports the map resolves.
    pub languages: BTreeMap<String, usize>,
    /// Files of languages whose imports it does not: no rule can say anything about them.
    pub unread: usize,
    pub millis: u64,
}

struct Edge<'a> {
    from: u32,
    to: u32,
    spec: &'a str,
}

/// The imports each file wrote, one per pair of files. A Rust `mod x;` declares a module; it does
/// not use it, so it is not an import here.
fn edges(map: &Snapshot) -> Vec<Edge<'_>> {
    let mut out = Vec::new();
    for file in 0..map.file_count() as u32 {
        let mut seen = BTreeSet::new();
        for (spec, target) in map.written_imports(file) {
            if !spec.starts_with("mod:") && seen.insert(target) {
                out.push(Edge { from: file, to: target, spec });
            }
        }
    }
    out
}

/// The line of `text` where `spec` is imported. A Python `from .models import Pago` reaches the map
/// as `.models.Pago`, and a Java wildcard as `pkg.*`: the specifier is shortened from its end until
/// a line carries it.
fn import_line(text: &str, spec: &str) -> Option<u32> {
    const WORDS: [&str; 8] = ["import", "from", "require", "use ", "using", "include", "export", "load"];
    let mut needle = spec.trim_end_matches(".*").trim_end_matches("::*");
    loop {
        let mut any = None;
        for (index, line) in text.lines().enumerate() {
            if !line.contains(needle) {
                continue;
            }
            if WORDS.iter().any(|word| line.contains(word)) {
                return Some(index as u32 + 1);
            }
            any.get_or_insert(index as u32 + 1);
        }
        if any.is_some() {
            return any;
        }
        let cut = needle.rfind(['.', ':', '/']).filter(|at| *at > 0)?;
        let shorter = needle[..cut].trim_end_matches([':', '/']);
        if shorter.is_empty() || shorter.chars().all(|c| c == '.') || shorter == needle {
            return None;
        }
        needle = shorter;
    }
}

/// The first of `references` that `path` belongs to.
struct Members {
    sets: Vec<globset::GlobSet>,
}

impl Members {
    fn new(rules: &RuleSet, references: &[String]) -> Option<Members> {
        Some(Members { sets: references.iter().map(|r| matcher(rules, std::slice::from_ref(r)).ok()).collect::<Option<_>>()? })
    }

    fn of(&self, path: &str) -> Option<usize> {
        self.sets.iter().position(|set| set.is_match(path))
    }
}

/// Runs `rules` over the imports of `map`. `root` is where the files are, to find each import's
/// line; a file that cannot be read keeps its violation, without the line.
pub fn check(rules: &RuleSet, map: &Snapshot, root: &Path) -> Outcome {
    let started = std::time::Instant::now();
    let all = edges(map);
    let mut outcome = Outcome { files: map.file_count(), imports: all.len(), ..Default::default() };
    for row in &map.files {
        if crate::codemap::resolve::knows_imports(&row.facts.lang) {
            *outcome.languages.entry(row.facts.lang.clone()).or_default() += 1;
        } else {
            outcome.unread += 1;
        }
    }
    let mut texts: HashMap<u32, Option<String>> = HashMap::new();
    let mut line_of = |file: u32, spec: &str| -> Option<u32> {
        let text = texts.entry(file).or_insert_with(|| std::fs::read_to_string(root.join(map.path(file))).ok());
        import_line(text.as_deref()?, spec)
    };
    for rule in &rules.rules {
        let mut found: Vec<Violation> = Vec::new();
        let mut broken = |edge: &Edge, message: String, detail: String, line: Option<u32>| {
            found.push(Violation {
                rule: rule.name.clone(),
                kind: rule.kind.clone(),
                severity: rule.severity.clone(),
                file: map.path(edge.from).to_string(),
                line,
                imported: map.path(edge.to).to_string(),
                spec: edge.spec.to_string(),
                message,
                detail,
                reason: rule.reason.trim().to_string(),
            });
        };
        match rule.kind.as_str() {
            "forbid" => {
                let (Some(from), Some(to)) = (Members::new(rules, &rule.from), Members::new(rules, &rule.to)) else { continue };
                for edge in &all {
                    let (Some(a), Some(b)) = (from.of(map.path(edge.from)), to.of(map.path(edge.to))) else { continue };
                    let message = format!("{} importa {}: «{}» no puede importar de «{}»", map.path(edge.from), map.path(edge.to), rule.from[a], rule.to[b]);
                    let line = line_of(edge.from, edge.spec);
                    broken(edge, message, String::new(), line);
                }
            }
            "only" => {
                let (Some(from), Some(to)) = (Members::new(rules, &rule.from), Members::new(rules, &rule.to)) else { continue };
                for edge in &all {
                    let Some(b) = to.of(map.path(edge.to)) else { continue };
                    // What is inside the guarded module uses itself freely.
                    if from.of(map.path(edge.from)).is_some() || to.of(map.path(edge.from)).is_some() {
                        continue;
                    }
                    let message = format!("{} importa {}: solo {} puede importar de «{}»", map.path(edge.from), map.path(edge.to), rule.from.iter().map(|f| format!("«{f}»")).collect::<Vec<_>>().join(", "), rule.to[b]);
                    let line = line_of(edge.from, edge.spec);
                    broken(edge, message, String::new(), line);
                }
            }
            "layers" => {
                let flat: Vec<String> = rule.layers.iter().flatten().cloned().collect();
                let level: Vec<usize> = rule.layers.iter().enumerate().flat_map(|(level, layer)| layer.iter().map(move |_| level)).collect();
                let Some(members) = Members::new(rules, &flat) else { continue };
                for edge in &all {
                    let (Some(a), Some(b)) = (members.of(map.path(edge.from)), members.of(map.path(edge.to))) else { continue };
                    if level[b] >= level[a] {
                        continue;
                    }
                    let message = format!("{} importa {}: la capa «{}» no puede importar de «{}», que está encima", map.path(edge.from), map.path(edge.to), flat[a], flat[b]);
                    let line = line_of(edge.from, edge.spec);
                    broken(edge, message, String::new(), line);
                }
            }
            "acyclic" => {
                let Some(members) = Members::new(rules, &rule.among) else { continue };
                // The first import seen from one module into another stands for that hop.
                let mut hops: BTreeMap<(usize, usize), &Edge> = BTreeMap::new();
                for edge in &all {
                    if let (Some(a), Some(b)) = (members.of(map.path(edge.from)), members.of(map.path(edge.to))) {
                        if a != b {
                            hops.entry((a, b)).or_insert(edge);
                        }
                    }
                }
                let graph: Vec<(usize, usize)> = hops.keys().copied().collect();
                for cycle in cycles(rule.among.len(), &graph) {
                    let names: Vec<&str> = cycle.iter().chain(cycle.first()).map(|m| rule.among[*m].as_str()).collect();
                    let mut lines = Vec::new();
                    let mut first: Option<(&Edge, Option<u32>)> = None;
                    for (position, module) in cycle.iter().enumerate() {
                        let next = cycle[(position + 1) % cycle.len()];
                        let Some(edge) = hops.get(&(*module, next)) else { continue };
                        let line = line_of(edge.from, edge.spec);
                        lines.push(format!("{} → {}: {}{} importa {}", rule.among[*module], rule.among[next], map.path(edge.from), line.map(|l| format!(":{l}")).unwrap_or_default(), map.path(edge.to)));
                        first.get_or_insert((edge, line));
                    }
                    if let Some((edge, line)) = first {
                        broken(edge, format!("Ciclo entre módulos: {}", names.join(" → ")), lines.join("\n"), line);
                    }
                }
            }
            _ => {}
        }
        if found.len() > MAX_PER_RULE {
            outcome.more += found.len() - MAX_PER_RULE;
            found.truncate(MAX_PER_RULE);
        }
        outcome.violations.extend(found);
    }
    outcome.millis = started.elapsed().as_millis() as u64;
    outcome
}

/// The groups of `count` nodes that reach each other both ways (Tarjan), smallest node first.
fn components(count: usize, graph: &[(usize, usize)]) -> Vec<Vec<usize>> {
    struct State<'a> {
        next: Vec<Vec<usize>>,
        index: Vec<Option<usize>>,
        low: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        counter: usize,
        out: &'a mut Vec<Vec<usize>>,
    }
    fn visit(node: usize, s: &mut State) {
        s.index[node] = Some(s.counter);
        s.low[node] = s.counter;
        s.counter += 1;
        s.stack.push(node);
        s.on_stack[node] = true;
        for position in 0..s.next[node].len() {
            let other = s.next[node][position];
            match s.index[other] {
                None => {
                    visit(other, s);
                    s.low[node] = s.low[node].min(s.low[other]);
                }
                Some(at) if s.on_stack[other] => s.low[node] = s.low[node].min(at),
                _ => {}
            }
        }
        if Some(s.low[node]) == s.index[node] {
            let mut group = Vec::new();
            while let Some(member) = s.stack.pop() {
                s.on_stack[member] = false;
                group.push(member);
                if member == node {
                    break;
                }
            }
            group.sort_unstable();
            s.out.push(group);
        }
    }
    let mut next = vec![Vec::new(); count];
    for (a, b) in graph {
        next[*a].push(*b);
    }
    let mut out = Vec::new();
    let mut state = State { next, index: vec![None; count], low: vec![0; count], on_stack: vec![false; count], stack: Vec::new(), counter: 0, out: &mut out };
    for node in 0..count {
        if state.index[node].is_none() {
            visit(node, &mut state);
        }
    }
    out.sort();
    out
}

/// One circle per group of modules that import each other: the shortest one through the group's
/// first module, in the order it is walked.
fn cycles(count: usize, graph: &[(usize, usize)]) -> Vec<Vec<usize>> {
    let mut out = Vec::new();
    for group in components(count, graph).into_iter().filter(|g| g.len() > 1) {
        let inside: BTreeSet<usize> = group.iter().copied().collect();
        let start = group[0];
        // Breadth first from `start` back to itself, inside the group.
        let mut came: BTreeMap<usize, usize> = BTreeMap::new();
        let mut queue = std::collections::VecDeque::from([start]);
        let mut last = None;
        'search: while let Some(node) = queue.pop_front() {
            for (a, b) in graph.iter().filter(|(a, b)| *a == node && inside.contains(b)) {
                if *b == start {
                    last = Some(*a);
                    break 'search;
                }
                if !came.contains_key(b) {
                    came.insert(*b, *a);
                    queue.push_back(*b);
                }
            }
        }
        let Some(mut node) = last else { continue };
        let mut path = vec![node];
        while node != start {
            node = came[&node];
            path.push(node);
        }
        path.reverse();
        out.push(path);
    }
    out
}

/// A starting set of rules read off the code as it is: the modules under the folder where the code
/// branches, which of them import which, the layers that hold today and the circles that exist.
/// For a person to accept or discard — never written anywhere by itself.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    /// The folder whose children are taken as modules; empty for the repository's root.
    pub base: String,
    pub modules: BTreeMap<String, Vec<String>>,
    /// `(importer, imported, how many files' imports)`, the most used first.
    pub uses: Vec<(String, String, usize)>,
    /// Circles among the modules today, each in the order it is walked.
    pub cycles: Vec<Vec<String>>,
    /// Without a `reason`: whoever shows the proposal says where it came from, in its language.
    pub rules: Vec<Rule>,
}

pub fn propose(map: &Snapshot) -> Proposal {
    let paths: Vec<&str> = map.files.iter().filter(|row| crate::codemap::resolve::knows_imports(&row.facts.lang)).map(|row| row.path.as_str()).collect();
    // Down through the folders that hold nearly everything: `src/`, `src/main/java/com/acme/`.
    let mut base = String::new();
    loop {
        let under: Vec<&str> = paths.iter().filter_map(|p| if base.is_empty() { Some(*p) } else { p.strip_prefix(&format!("{base}/")) }).collect();
        let mut children: BTreeMap<&str, usize> = BTreeMap::new();
        for path in &under {
            if let Some((child, _)) = path.split_once('/') {
                *children.entry(child).or_default() += 1;
            }
        }
        let Some((child, held)) = children.iter().max_by_key(|(_, n)| **n) else { break };
        if under.is_empty() || held * 5 < under.len() * 4 {
            break;
        }
        // The folder must itself branch, or its files are the modules' and there is nowhere to go.
        let deeper = format!("{}{child}/", if base.is_empty() { String::new() } else { format!("{base}/") });
        if !paths.iter().any(|p| p.strip_prefix(&deeper).is_some_and(|rest| rest.contains('/'))) {
            break;
        }
        base = deeper.trim_end_matches('/').to_string();
    }
    let prefix = if base.is_empty() { String::new() } else { format!("{base}/") };
    let module_of = |path: &str| -> Option<String> {
        let (child, _) = path.strip_prefix(&prefix)?.split_once('/')?;
        (!child.starts_with('.')).then(|| child.to_string())
    };
    let mut sizes: BTreeMap<String, usize> = BTreeMap::new();
    for path in &paths {
        if let Some(module) = module_of(path) {
            *sizes.entry(module).or_default() += 1;
        }
    }
    let mut ranked: Vec<(String, usize)> = sizes.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    ranked.truncate(MAX_MODULES);
    let mut names: Vec<String> = ranked.into_iter().map(|(name, _)| name).collect();
    names.sort();
    let mut proposal = Proposal { base: base.clone(), ..Default::default() };
    if names.len() < 2 {
        return proposal;
    }
    proposal.modules = names.iter().map(|name| (name.clone(), vec![format!("{prefix}{name}/**")])).collect();
    let position: BTreeMap<&str, usize> = names.iter().enumerate().map(|(i, n)| (n.as_str(), i)).collect();
    let mut counts: BTreeMap<(usize, usize), usize> = BTreeMap::new();
    for edge in edges(map) {
        let (Some(a), Some(b)) = (module_of(map.path(edge.from)), module_of(map.path(edge.to))) else { continue };
        let (Some(a), Some(b)) = (position.get(a.as_str()), position.get(b.as_str())) else { continue };
        if a != b {
            *counts.entry((*a, *b)).or_default() += 1;
        }
    }
    let mut uses: Vec<(String, String, usize)> = counts.iter().map(|((a, b), n)| (names[*a].clone(), names[*b].clone(), *n)).collect();
    uses.sort_by(|x, y| y.2.cmp(&x.2).then(x.0.cmp(&y.0)).then(x.1.cmp(&y.1)));
    proposal.uses = uses;
    let graph: Vec<(usize, usize)> = counts.keys().copied().collect();
    proposal.cycles = cycles(names.len(), &graph).into_iter().map(|cycle| cycle.into_iter().map(|m| names[m].clone()).collect()).collect();

    // Layers that hold today: modules that import each other in a circle share one, and a module
    // sits one below the lowest of those that import it. One nobody imports and that imports
    // nobody says nothing about layers and is left out.
    let groups = components(names.len(), &graph);
    let group_of: BTreeMap<usize, usize> = groups.iter().enumerate().flat_map(|(g, members)| members.iter().map(move |m| (*m, g))).collect();
    let mut between: BTreeSet<(usize, usize)> = BTreeSet::new();
    for (a, b) in &graph {
        if group_of[a] != group_of[b] {
            between.insert((group_of[a], group_of[b]));
        }
    }
    let mut depth = vec![0usize; groups.len()];
    // The groups form no circle, so `groups.len()` rounds settle every depth.
    for _ in 0..groups.len() {
        for (a, b) in &between {
            depth[*b] = depth[*b].max(depth[*a] + 1);
        }
    }
    let linked: BTreeSet<usize> = between.iter().flat_map(|(a, b)| [*a, *b]).collect();
    let mut layers: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for (group, members) in groups.iter().enumerate().filter(|(g, _)| linked.contains(g)) {
        layers.entry(depth[group]).or_default().extend(members.iter().map(|m| names[*m].clone()));
    }
    if layers.len() >= 2 {
        proposal.rules.push(Rule { name: "layers".into(), kind: "layers".into(), layers: layers.into_values().collect(), severity: blocking(), ..Default::default() });
    }
    let involved: BTreeSet<usize> = graph.iter().flat_map(|(a, b)| [*a, *b]).collect();
    if involved.len() >= 2 {
        proposal.rules.push(Rule {
            name: "no-cycles".into(),
            kind: "acyclic".into(),
            among: involved.iter().map(|m| names[*m].clone()).collect(),
            // A circle that exists today would fail the rule the moment it is saved: it starts as advice.
            severity: if proposal.cycles.is_empty() { blocking() } else { "advisory".into() },
            ..Default::default()
        });
    }
    proposal
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::candidate::Scratch;

    /// A small invented repository on disk, and its map.
    fn repo(files: &[(&str, &str)]) -> (Scratch, std::sync::Arc<Snapshot>) {
        let dir = Scratch::new("arch-rules").unwrap();
        for (path, text) in files {
            let full = dir.path().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, text).unwrap();
        }
        let (map, _) = crate::codemap::snapshot(&dir.path().to_string_lossy()).unwrap();
        (dir, map)
    }

    fn shop() -> Vec<(&'static str, &'static str)> {
        vec![
            ("src/orders/api.ts", "import { money } from '../shared/money';\nimport { invoice } from '../billing/invoice';\nexport const place = () => invoice(money(1));\n"),
            ("src/orders/model.ts", "export interface Order { id: string }\n"),
            ("src/billing/invoice.ts", "import { money } from '../shared/money';\nexport const invoice = (n: number) => money(n);\n"),
            ("src/shared/money.ts", "export const money = (n: number) => n;\n"),
        ]
    }

    const RULES: &str = "kind: ArchitectureRules\nversion: 1\nmodules:\n  orders: src/orders/**\n  billing: src/billing\n  shared: [src/shared/**]\nrules:\n  - name: orders-no-billing\n    kind: forbid\n    from: orders\n    to: [billing]\n    reason: Se hablan por eventos.\n";

    #[test]
    fn a_forbidden_import_is_found_with_its_file_line_and_reason() {
        let (dir, map) = repo(&shop());
        let rules = parse(RULES).unwrap();
        let outcome = check(&rules, &map, dir.path());
        assert_eq!(outcome.violations.len(), 1, "{:?}", outcome.violations);
        let v = &outcome.violations[0];
        assert_eq!((v.rule.as_str(), v.file.as_str(), v.line, v.imported.as_str(), v.spec.as_str()), ("orders-no-billing", "src/orders/api.ts", Some(2), "src/billing/invoice.ts", "../billing/invoice"));
        assert_eq!(v.message, "src/orders/api.ts importa src/billing/invoice.ts: «orders» no puede importar de «billing»");
        assert_eq!((v.reason.as_str(), v.severity.as_str()), ("Se hablan por eventos.", "blocking"));
        assert_eq!((outcome.files, outcome.imports, outcome.languages.get("ts")), (4, 3, Some(&4)));
    }

    #[test]
    fn only_the_named_consumers_may_import_a_module() {
        let (dir, map) = repo(&shop());
        let rules = parse("rules:\n  - name: money-is-billings\n    kind: only\n    from: [src/billing/**]\n    to: [src/shared/**]\n    severity: advisory\n").unwrap();
        let outcome = check(&rules, &map, dir.path());
        let files: Vec<&str> = outcome.violations.iter().map(|v| v.file.as_str()).collect();
        assert_eq!(files, ["src/orders/api.ts"], "billing is allowed, and shared uses itself");
        assert_eq!(outcome.violations[0].severity, "advisory");
        assert!(outcome.violations[0].message.contains("solo «src/billing/**» puede importar de «src/shared/**»"));
    }

    #[test]
    fn a_lower_layer_may_not_import_a_higher_one() {
        let mut files = shop();
        files.push(("src/shared/audit.ts", "import { place } from '../orders/api';\nexport const audit = () => place();\n"));
        let (dir, map) = repo(&files);
        let rules = parse("modules:\n  orders: src/orders\n  billing: src/billing\n  shared: src/shared\nrules:\n  - name: capas\n    kind: layers\n    layers: [orders, billing, shared]\n").unwrap();
        let outcome = check(&rules, &map, dir.path());
        assert_eq!(outcome.violations.len(), 1, "{:?}", outcome.violations);
        assert_eq!(outcome.violations[0].message, "src/shared/audit.ts importa src/orders/api.ts: la capa «shared» no puede importar de «orders», que está encima");
        // Side by side in one layer, two modules use each other freely.
        let flat = parse("rules:\n  - name: capas\n    kind: layers\n    layers: [[src/orders, src/shared], [src/billing]]\n").unwrap();
        let outcome = check(&flat, &map, dir.path());
        assert_eq!(outcome.violations.iter().map(|v| v.file.as_str()).collect::<Vec<_>>(), ["src/billing/invoice.ts"]);
    }

    #[test]
    fn a_circle_among_modules_is_one_finding_with_every_hop() {
        let mut files = shop();
        files.push(("src/billing/refund.ts", "import { place } from '../orders/api';\nexport const refund = () => place();\n"));
        let (dir, map) = repo(&files);
        let rules = parse("rules:\n  - name: sin-ciclos\n    kind: acyclic\n    among: [src/billing, src/orders, src/shared]\n").unwrap();
        let outcome = check(&rules, &map, dir.path());
        assert_eq!(outcome.violations.len(), 1, "{:?}", outcome.violations);
        let v = &outcome.violations[0];
        assert_eq!(v.message, "Ciclo entre módulos: src/billing → src/orders → src/billing");
        assert_eq!(v.detail, "src/billing → src/orders: src/billing/refund.ts:1 importa src/orders/api.ts\nsrc/orders → src/billing: src/orders/api.ts:2 importa src/billing/invoice.ts");
        assert_eq!((v.file.as_str(), v.line), ("src/billing/refund.ts", Some(1)));
        // Without the circle the same rule finds nothing.
        let (dir, map) = repo(&shop());
        assert!(check(&rules, &map, dir.path()).violations.is_empty());
    }

    #[test]
    fn python_and_rust_imports_are_judged_too() {
        let (dir, map) = repo(&[
            ("orders/__init__.py", ""),
            ("orders/api.py", "import os\nfrom billing.invoice import total\n\ndef place():\n    return total()\n"),
            ("billing/__init__.py", ""),
            ("billing/invoice.py", "def total():\n    return 1\n"),
        ]);
        let rules = parse("rules:\n  - name: r\n    kind: forbid\n    from: orders\n    to: billing\n").unwrap();
        let outcome = check(&rules, &map, dir.path());
        assert_eq!(outcome.violations.iter().map(|v| (v.file.as_str(), v.line)).collect::<Vec<_>>(), [("orders/api.py", Some(2))], "{outcome:?}");

        let (dir, map) = repo(&[
            ("src/lib.rs", "mod orders;\nmod billing;\n"),
            ("src/orders/mod.rs", "use crate::billing::invoice;\npub fn place() { invoice::total(); }\n"),
            ("src/billing/mod.rs", "pub mod invoice;\n"),
            ("src/billing/invoice.rs", "pub fn total() {}\n"),
        ]);
        let rules = parse("rules:\n  - name: r\n    kind: forbid\n    from: src/orders\n    to: src/billing\n  - name: lib\n    kind: forbid\n    from: src/lib.rs\n    to: [src/orders, src/billing]\n").unwrap();
        let outcome = check(&rules, &map, dir.path());
        // `mod orders;` in lib.rs declares the module: it is not an import of it.
        assert_eq!(outcome.violations.iter().map(|v| (v.rule.as_str(), v.file.as_str(), v.line)).collect::<Vec<_>>(), [("r", "src/orders/mod.rs", Some(1))], "{outcome:?}");
    }

    #[test]
    fn what_is_wrong_with_a_file_is_said_and_a_written_one_reads_back() {
        assert!(parse("kind: QualityProfile\nrules: []").unwrap_err().contains("ArchitectureRules"));
        assert!(parse("version: 2\nrules: []").unwrap_err().contains("version 1"));
        let wrong = parse("rules:\n  - name: a\n    kind: forbid\n    from: x\n  - name: a\n    kind: sideways\n  - name: c\n    kind: layers\n    layers: [x]\n    severity: fatal\n").unwrap_err();
        for part in ["forbid needs from and to", "duplicate rule name \"a\"", "unknown kind \"sideways\"", "at least two layers", "severity must be"] {
            assert!(wrong.contains(part), "{part}: {wrong}");
        }
        assert!(parse("rules:\n  - name: a\n    kind: forbid\n    from: x\n    to: y\n    colour: red\n").is_err());

        let mut rules = parse(RULES).unwrap();
        rules.rules.push(Rule { name: "capas: las de hoy".into(), kind: "layers".into(), layers: vec![vec!["orders".into(), "billing".into()], vec!["shared".into()]], severity: "advisory".into(), ..Default::default() });
        rules.rules.push(Rule { name: "sin-ciclos".into(), kind: "acyclic".into(), among: vec!["orders".into(), "**/billing/**".into()], severity: blocking(), ..Default::default() });
        let text = to_yaml(&rules);
        let back = parse(&text).unwrap();
        assert_eq!(back.rules, rules.rules, "{text}");
        assert_eq!(back.modules, rules.modules);
        let told = describe(&rules).join("\n");
        assert!(told.contains("- orders-no-billing (blocking): orders must not import billing — Se hablan por eventos."), "{told}");
        assert!(told.contains("layers, top first: orders, billing > shared"), "{told}");
    }

    #[test]
    fn a_proposal_reads_the_layers_that_hold_and_the_circles_that_exist() {
        let (_dir, map) = repo(&shop());
        let proposal = propose(&map);
        assert_eq!(proposal.base, "src");
        assert_eq!(proposal.modules.keys().map(String::as_str).collect::<Vec<_>>(), ["billing", "orders", "shared"]);
        assert_eq!(proposal.modules["orders"], ["src/orders/**"]);
        assert!(proposal.cycles.is_empty());
        assert!(proposal.uses.contains(&("orders".into(), "billing".into(), 1)));
        let layers = proposal.rules.iter().find(|r| r.kind == "layers").unwrap();
        assert_eq!(layers.layers, [vec!["orders".to_string()], vec!["billing".to_string()], vec!["shared".to_string()]]);
        let acyclic = proposal.rules.iter().find(|r| r.kind == "acyclic").unwrap();
        assert_eq!((acyclic.among.len(), acyclic.severity.as_str()), (3, "blocking"));
        // What is proposed holds on the code it was read from.
        let rules = RuleSet { modules: proposal.modules.clone(), rules: proposal.rules.clone(), ..Default::default() };
        validate(&rules).unwrap();
        assert!(check(&rules, &map, _dir.path()).violations.is_empty());

        let mut files = shop();
        files.push(("src/billing/refund.ts", "import { place } from '../orders/api';\nexport const refund = () => place();\n"));
        let (dir, map) = repo(&files);
        let proposal = propose(&map);
        assert_eq!(proposal.cycles, [vec!["billing".to_string(), "orders".to_string()]]);
        let layers = proposal.rules.iter().find(|r| r.kind == "layers").unwrap();
        assert_eq!(layers.layers, [vec!["billing".to_string(), "orders".to_string()], vec!["shared".to_string()]], "a circle shares one layer");
        let acyclic = proposal.rules.iter().find(|r| r.kind == "acyclic").unwrap();
        assert_eq!(acyclic.severity, "advisory");
        let rules = RuleSet { modules: proposal.modules.clone(), rules: proposal.rules.clone(), ..Default::default() };
        let found = check(&rules, &map, dir.path());
        assert_eq!(found.violations.iter().map(|v| v.rule.as_str()).collect::<Vec<_>>(), ["no-cycles"]);
    }

    /// How long the rules take on this repository itself: `cargo test --lib -- --ignored
    /// measures_this_repository --nocapture`.
    #[test]
    #[ignore]
    fn measures_this_repository() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf();
        for round in ["cold", "warm"] {
            let started = std::time::Instant::now();
            let (map, info) = crate::codemap::snapshot_now(&root.to_string_lossy()).unwrap();
            let mapped = started.elapsed();
            let proposal = propose(&map);
            let rules = RuleSet { modules: proposal.modules.clone(), rules: proposal.rules.clone(), ..Default::default() };
            let outcome = check(&rules, &map, &root);
            println!(
                "{round}: map {} files in {:?} ({} parsed) · proposal base «{}», {} modules, {} rules · check {} imports in {} ms, {} violations, languages {:?}, unread {}",
                info.files, mapped, info.parsed, proposal.base, proposal.modules.len(), rules.rules.len(), outcome.imports, outcome.millis, outcome.violations.len(), outcome.languages, outcome.unread
            );
        }
    }
}
