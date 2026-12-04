//! Where each kind of file lives in a repository, learned from the files it already tracks, and
//! whether a new file follows that. Nothing here asks a model: the layout is read from `git
//! ls-files` and generalised (`src/app/modules/users/controllers` and `…/orders/controllers` are
//! `src/app/modules/*/controllers`), so an agent is told the repository's own shape instead of
//! guessing one, and a file put somewhere else is caught before it becomes the next one's example.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use serde::Serialize;

/// A kind of file needs this many examples before the repository is said to have a place for it.
const MIN_EXAMPLES: usize = 3;
/// Lines of the summary an agent is given: the most common kinds first.
const MAX_KINDS: usize = 16;
const MAX_TOP_DIRS: usize = 14;

/// One kind of file and where the repository keeps it.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Kind {
    /// How the kind is told apart, as a person reads it: `*.controller.ts`, `*Service.java`, `test_*.py`.
    pub pattern: String,
    pub count: usize,
    /// Where they live, generalised: `src/app/modules/*/controllers`. `None`: in no single place.
    pub place: Option<String>,
    /// The folders holding most of them, when there is no single place.
    pub folders: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    /// First-level folders and how many tracked files each holds.
    pub top: Vec<(String, usize)>,
    pub kinds: Vec<Kind>,
    /// Tracked files directly at the root.
    pub root_files: Vec<String>,
}

/// Something about a new file that does not follow the repository's layout.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub file: String,
    pub message: String,
}

/// The kind of a file by its name, when it has one the layout tracks.
pub fn kind_of(file: &str) -> Option<String> {
    let name = file.rsplit('/').next().unwrap_or(file);
    let parts: Vec<&str> = name.split('.').collect();
    // `users.controller.ts`, `button.module.css`, `user.spec.ts`: the role between name and extension.
    if parts.len() >= 3 && !parts[0].is_empty() {
        let role = parts[parts.len() - 2];
        let ext = parts[parts.len() - 1];
        if role.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') && !role.chars().all(|c| c.is_ascii_digit()) && role.len() <= 24 {
            return Some(format!("*.{role}.{ext}"));
        }
    }
    let (stem, ext) = name.rsplit_once('.')?;
    match ext {
        "java" | "kt" | "cs" | "scala" => {
            const SUFFIXES: [&str; 22] = [
                "ServiceImpl", "Controller", "Service", "Repository", "Entity", "Dto", "DTO", "Mapper", "Configuration", "Config",
                "Exception", "Request", "Response", "Handler", "Listener", "Factory", "Client", "Adapter", "Test", "Tests", "IT", "Resource",
            ];
            SUFFIXES.iter().find(|s| stem.len() > s.len() && stem.ends_with(**s)).map(|s| format!("*{s}.{ext}"))
        }
        "py" if stem.starts_with("test_") => Some("test_*.py".into()),
        "py" if stem.ends_with("_test") => Some("*_test.py".into()),
        "go" if stem.ends_with("_test") => Some("*_test.go".into()),
        "ts" | "tsx" | "js" | "jsx" if stem.len() > 3 && stem.starts_with("use") && stem[3..].starts_with(|c: char| c.is_ascii_uppercase()) => Some(format!("use*.{ext}")),
        "tsx" | "jsx" if stem.starts_with(|c: char| c.is_ascii_uppercase()) && stem != "App" => Some(format!("Componente.{ext}")),
        "sql" => Some("*.sql".into()),
        _ => None,
    }
}

/// The folder of a file (`""` at the root).
fn parent(file: &str) -> &str {
    file.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

/// One pattern for a set of folders: their common start and end, the part between them as `*`
/// (one level each) or `**` (levels that vary). `None` when they share neither end.
fn generalise(dirs: &BTreeSet<&str>) -> Option<String> {
    let split: Vec<Vec<&str>> = dirs.iter().map(|d| if d.is_empty() { Vec::new() } else { d.split('/').collect() }).collect();
    if split.len() == 1 {
        return Some(dirs.iter().next()?.to_string());
    }
    let shortest = split.iter().map(Vec::len).min().unwrap_or(0);
    let mut prefix = 0;
    while prefix < shortest && split.iter().all(|s| s[prefix] == split[0][prefix]) {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < shortest - prefix && split.iter().all(|s| s[s.len() - 1 - suffix] == split[0][split[0].len() - 1 - suffix]) {
        suffix += 1;
    }
    if prefix == 0 && suffix == 0 {
        return None;
    }
    let middles: BTreeSet<usize> = split.iter().map(|s| s.len() - prefix - suffix).collect();
    let middle = match (middles.len(), middles.iter().next().copied()) {
        (1, Some(0)) => None,
        (1, Some(n)) => Some(vec!["*"; n].join("/")),
        _ => Some("**".to_string()),
    };
    let mut parts: Vec<String> = split[0][..prefix].iter().map(|s| s.to_string()).collect();
    parts.extend(middle);
    parts.extend(split[0][split[0].len() - suffix..].iter().map(|s| s.to_string()));
    Some(parts.join("/"))
}

/// Whether folder `dir` is one `place` describes.
fn fits(place: &str, dir: &str) -> bool {
    if place == dir {
        return true;
    }
    globset::GlobBuilder::new(place).literal_separator(true).build().map(|g| g.compile_matcher().is_match(dir)).unwrap_or(false)
}

/// The layout of a repository, from the files it tracks.
pub fn layout(tracked: &[String]) -> Layout {
    let mut top: BTreeMap<String, usize> = BTreeMap::new();
    let mut root_files = Vec::new();
    let mut by_kind: HashMap<String, Vec<&str>> = HashMap::new();
    for file in tracked {
        match file.split_once('/') {
            Some((first, _)) => *top.entry(first.to_string()).or_default() += 1,
            None => root_files.push(file.clone()),
        }
        if let Some(kind) = kind_of(file) {
            by_kind.entry(kind).or_default().push(file);
        }
    }
    let mut kinds: Vec<Kind> = by_kind
        .into_iter()
        .filter(|(_, files)| files.len() >= MIN_EXAMPLES)
        .map(|(pattern, files)| {
            let dirs: BTreeSet<&str> = files.iter().map(|f| parent(f)).collect();
            let mut place = generalise(&dirs);
            // Most of them in one place and a few strays: the place is the majority's.
            if place.is_none() || place.as_deref() == Some("**") {
                let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
                for f in &files {
                    *counts.entry(parent(f)).or_default() += 1;
                }
                let mut ranked: Vec<(&str, usize)> = counts.into_iter().collect();
                ranked.sort_by(|a, b| b.1.cmp(&a.1));
                let mut covered = 0;
                let mut main: BTreeSet<&str> = BTreeSet::new();
                for (dir, n) in &ranked {
                    if covered * 5 >= files.len() * 4 {
                        break;
                    }
                    main.insert(dir);
                    covered += n;
                }
                place = generalise(&main).filter(|p| p != "**");
            }
            let folders = if place.is_some() {
                Vec::new()
            } else {
                let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
                for f in &files {
                    *counts.entry(parent(f)).or_default() += 1;
                }
                let mut ranked: Vec<(&str, usize)> = counts.into_iter().collect();
                ranked.sort_by(|a, b| b.1.cmp(&a.1));
                ranked.into_iter().take(3).map(|(d, _)| if d.is_empty() { "(raíz)".to_string() } else { d.to_string() }).collect()
            };
            Kind { pattern, count: files.len(), place, folders }
        })
        .collect();
    kinds.sort_by(|a, b| b.count.cmp(&a.count).then(a.pattern.cmp(&b.pattern)));
    let mut top: Vec<(String, usize)> = top.into_iter().collect();
    top.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    Layout { top, kinds, root_files }
}

/// The layout as an agent reads it: a few lines, the most common kinds first.
pub fn summary(layout: &Layout) -> String {
    let mut out = Vec::new();
    if !layout.top.is_empty() {
        let dirs: Vec<String> = layout.top.iter().take(MAX_TOP_DIRS).map(|(d, n)| format!("{d}/ ({n})")).collect();
        out.push(format!("Carpetas de primer nivel: {}", dirs.join(", ")));
    }
    for kind in layout.kinds.iter().take(MAX_KINDS) {
        let place = match &kind.place {
            Some(p) if p.is_empty() => "la raíz".to_string(),
            Some(p) => format!("{p}/"),
            None => format!("varios lugares, sobre todo {}", kind.folders.join(", ")),
        };
        out.push(format!("- {} ({}): {place}", kind.pattern, kind.count));
    }
    out.join("\n")
}

/// Where a new file breaks the layout. `tracked` is what the repository already had; `new` the
/// files added since. Kinds and folders are learned from `tracked` only, so one misplaced file does
/// not become the rule for the next.
pub fn check(layout: &Layout, tracked: &[String], new: &[String]) -> Vec<Finding> {
    let tops: BTreeSet<&str> = tracked.iter().filter_map(|f| f.split_once('/').map(|(t, _)| t)).collect();
    let dirs: BTreeSet<&str> = tracked.iter().map(|f| parent(f)).collect();
    let mut out = Vec::new();
    let mut new_tops_told: BTreeSet<String> = BTreeSet::new();
    for file in new {
        let dir = parent(file);
        if let Some((first, _)) = file.split_once('/') {
            if !tops.contains(first) && !first.starts_with('.') && !tracked.is_empty() {
                if new_tops_told.insert(first.to_string()) {
                    out.push(Finding {
                        file: file.clone(),
                        message: format!("crea la carpeta de primer nivel «{first}/», que el repositorio no tenía. Si no te la pidieron, pon el archivo junto a sus pares."),
                    });
                }
                continue;
            }
        } else if is_code(file) && !layout.root_files.iter().any(|f| is_code(f)) {
            out.push(Finding { file: file.clone(), message: "es código suelto en la raíz del repositorio, donde no hay otros archivos de código. Va dentro del módulo al que pertenece.".into() });
            continue;
        }
        if let Some(kind_name) = kind_of(file) {
            if let Some(kind) = layout.kinds.iter().find(|k| k.pattern == kind_name) {
                match &kind.place {
                    Some(place) if !fits(place, dir) => out.push(Finding {
                        file: file.clone(),
                        message: format!("los archivos {} de este repositorio viven en {}/ ({} de ellos); este queda en {}/.", kind.pattern, if place.is_empty() { "la raíz" } else { place }, kind.count, if dir.is_empty() { "la raíz" } else { dir }),
                    }),
                    None if !dirs.contains(dir) && !kind.folders.iter().any(|f| f == dir) => out.push(Finding {
                        file: file.clone(),
                        message: format!("queda en una carpeta nueva ({}/). Los {} de este repositorio están sobre todo en {}.", dir, kind.pattern, kind.folders.join(", ")),
                    }),
                    _ => {}
                }
                continue;
            }
        }
        // A new folder whose name is an existing sibling's in the other number: `service/` beside `services/`.
        if !dir.is_empty() && !dirs.contains(dir) {
            let (base, name) = dir.rsplit_once('/').unwrap_or(("", dir));
            let twin = [format!("{name}s"), name.strip_suffix('s').unwrap_or("").to_string()]
                .into_iter()
                .filter(|t| !t.is_empty())
                .map(|t| if base.is_empty() { t } else { format!("{base}/{t}") })
                .find(|t| dirs.contains(t.as_str()) || dirs.iter().any(|d| d.starts_with(&format!("{t}/"))));
            if let Some(twin) = twin {
                out.push(Finding { file: file.clone(), message: format!("crea la carpeta {dir}/ al lado de {twin}/, que ya existe. Usa {twin}/.") });
            }
        }
    }
    out
}

fn is_code(file: &str) -> bool {
    const CODE: [&str; 14] = ["ts", "tsx", "js", "jsx", "py", "java", "kt", "go", "rs", "cs", "sql", "rb", "php", "sh"];
    let name = file.rsplit('/').next().unwrap_or(file);
    // Configuration files live at the root by convention: `vite.config.ts`, `jest.config.js`, `.eslintrc.js`.
    if name.starts_with('.') || name.contains(".config.") || name.contains("rc.") {
        return false;
    }
    name.rsplit_once('.').is_some_and(|(_, ext)| CODE.contains(&ext))
}

/// The repository's tracked files and the ones added since its last commit (untracked, or staged as new).
pub fn files(root: &Path) -> Option<(Vec<String>, Vec<String>)> {
    use crate::harness::candidate::git;
    let split = |text: String| -> Vec<String> { text.split('\0').filter(|f| !f.is_empty()).map(str::to_string).collect() };
    let tracked_all = split(git(root, &["ls-files", "-z", "--cached"], &[]).ok()?);
    let untracked = split(git(root, &["ls-files", "-z", "--others", "--exclude-standard"], &[]).ok()?);
    let staged_new = if crate::harness::candidate::head(root).is_some() {
        split(git(root, &["diff", "--cached", "--name-only", "-z", "--diff-filter=A", "HEAD"], &[]).unwrap_or_default())
    } else {
        Vec::new()
    };
    let staged: BTreeSet<&String> = staged_new.iter().collect();
    let tracked: Vec<String> = tracked_all.iter().filter(|f| !staged.contains(f)).cloned().collect();
    let mut new: Vec<String> = untracked.into_iter().chain(staged_new).collect();
    new.sort();
    new.dedup();
    Some((tracked, new))
}

/// Layouts already read, by repository and commit: reading one walks every tracked file.
static CACHE: std::sync::LazyLock<std::sync::Mutex<HashMap<(String, String), Layout>>> = std::sync::LazyLock::new(Default::default);

/// The layout of the repository at `root` as of its last commit, cached by commit.
pub fn layout_of(root: &Path) -> Option<Layout> {
    let head = crate::harness::candidate::head(root).unwrap_or_default();
    let key = (root.to_string_lossy().to_string(), head);
    if let Some(found) = CACHE.lock().ok()?.get(&key) {
        return Some(found.clone());
    }
    let (tracked, _) = files(root)?;
    let found = layout(&tracked);
    if let Ok(mut cache) = CACHE.lock() {
        if cache.len() > 64 {
            cache.clear();
        }
        cache.insert(key, found.clone());
    }
    Some(found)
}

/// What the files added since the last commit of `root` break of its layout.
pub fn findings(root: &Path) -> Vec<Finding> {
    let Some((tracked, new)) = files(root) else { return Vec::new() };
    if new.is_empty() {
        return Vec::new();
    }
    let layout = layout_of(root).unwrap_or_else(|| layout(&tracked));
    check(&layout, &tracked, &new)
}

/// Paths already warned about, so a second attempt at the same path goes through: the agent was
/// told, and it may be right.
static WARNED: std::sync::LazyLock<std::sync::Mutex<BTreeSet<String>>> = std::sync::LazyLock::new(Default::default);

/// What is said, once, before an agent creates `file` (absolute) in the repository at `root` where
/// its layout says it does not go. `None`: the file exists already, follows the layout, or was
/// warned about before.
pub fn placement_warning(root: &Path, file: &Path) -> Option<String> {
    if file.exists() {
        return None;
    }
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let relative = file.strip_prefix(&root).ok()?.to_string_lossy().replace('\\', "/");
    if relative.is_empty() || relative.starts_with(".git/") {
        return None;
    }
    let (tracked, _) = files(&root)?;
    let layout = layout_of(&root)?;
    let found = check(&layout, &tracked, std::slice::from_ref(&relative));
    let first = found.first()?;
    let key = format!("{}\u{0}{relative}", root.display());
    if !WARNED.lock().ok()?.insert(key) {
        return None;
    }
    Some(format!(
        "Not written yet: {relative} {} (Estándares de CodeFlow: dónde va cada archivo.) Put it beside its peers. If it really belongs here, write it again to the same path and it goes through — and say why in your answer.",
        first.message
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracked() -> Vec<String> {
        [
            "package.json",
            "src/main.ts",
            "src/app/modules/users/controllers/users.controller.ts",
            "src/app/modules/users/services/users.service.ts",
            "src/app/modules/users/services/users.service.spec.ts",
            "src/app/modules/orders/controllers/orders.controller.ts",
            "src/app/modules/orders/services/orders.service.ts",
            "src/app/modules/orders/services/orders.service.spec.ts",
            "src/app/modules/billing/controllers/billing.controller.ts",
            "src/app/modules/billing/services/billing.service.ts",
            "src/app/modules/billing/services/billing.service.spec.ts",
            "src/libs/transaction/transaction.ts",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect()
    }

    #[test]
    fn kinds_are_told_by_name() {
        assert_eq!(kind_of("a/users.controller.ts").as_deref(), Some("*.controller.ts"));
        assert_eq!(kind_of("src/main/java/x/UserService.java").as_deref(), Some("*Service.java"));
        assert_eq!(kind_of("tests/test_api.py").as_deref(), Some("test_*.py"));
        assert_eq!(kind_of("src/hooks/useAuth.ts").as_deref(), Some("use*.ts"));
        assert_eq!(kind_of("src/main.ts"), None);
        assert_eq!(kind_of("v1.2.3"), None);
    }

    #[test]
    fn the_layout_is_generalised_over_modules() {
        let l = layout(&tracked());
        let controller = l.kinds.iter().find(|k| k.pattern == "*.controller.ts").unwrap();
        assert_eq!(controller.place.as_deref(), Some("src/app/modules/*/controllers"));
        let summary = summary(&l);
        assert!(summary.contains("*.controller.ts (3): src/app/modules/*/controllers/"), "{summary}");
        assert!(summary.contains("Carpetas de primer nivel: src/ (11)"), "{summary}");
    }

    #[test]
    fn a_new_file_out_of_place_is_found() {
        let t = tracked();
        let l = layout(&t);
        let new: Vec<String> = [
            "src/app/modules/payments/controllers/payments.controller.ts", // fits
            "src/controllers/payments.controller.ts",                      // wrong place
            "helpers/format.ts",                                           // new top-level folder
            "script.ts",                                                   // loose code at the root
            "src/lib/money.ts",                                            // `lib/` beside `libs/`
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let found = check(&l, &t, &new);
        let files: Vec<&str> = found.iter().map(|f| f.file.as_str()).collect();
        assert_eq!(files, ["src/controllers/payments.controller.ts", "helpers/format.ts", "script.ts", "src/lib/money.ts"], "{found:?}");
        assert!(found[0].message.contains("src/app/modules/*/controllers/"), "{}", found[0].message);
    }

    #[test]
    fn a_placement_is_warned_once_then_goes_through() {
        let repo = crate::harness::candidate::tests::repo(&tracked().iter().map(|f| (f.as_str(), "x")).collect::<Vec<_>>());
        let root = repo.path().canonicalize().unwrap();
        let bad = root.join("src/controllers/payments.controller.ts");
        assert!(placement_warning(&root, &bad).is_some());
        assert!(placement_warning(&root, &bad).is_none(), "the second attempt goes through");
        assert!(placement_warning(&root, &root.join("src/app/modules/payments/controllers/payments.controller.ts")).is_none());
    }
}
