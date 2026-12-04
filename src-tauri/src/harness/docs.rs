//! `docs_resolve`: the documentation and API of a package **in the exact version the repository
//! resolves**, read from the installed copy — its README and its type declarations — never from a
//! third party and never from memory. When the installed copy is not the version the lockfile
//! names, or there is none, it says `unknown` instead of guessing. (HDP decided the same against
//! Context7: sending which packages a repository uses to an outside index is not ours to do.)

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::deps::{self, Ecosystem};

const MAX_FINDINGS: usize = 12;

pub fn resolve(root: &Path, eco: Ecosystem, name: &str, asked: Option<&str>, symbols: &[String]) -> Value {
    let locked = deps::manifests::scan(root)
        .locked
        .into_iter()
        .filter(|l| l.ecosystem == eco && eco.normalize(&l.name) == eco.normalize(name))
        .map(|l| l.version)
        .collect::<Vec<_>>();
    let wanted = asked.map(str::to_string).or_else(|| locked.first().cloned());
    let installed = match eco {
        Ecosystem::Npm => npm_installed(root, name),
        Ecosystem::Cargo => wanted.as_deref().and_then(|v| cargo_installed(name, v)),
        _ => None,
    };
    let Some((dir, version)) = installed else {
        return unknown(format!("{name} is not installed where this repository resolves it"), wanted.as_deref(), None);
    };
    if let Some(wanted) = &wanted {
        if *wanted != version {
            return unknown(format!("the installed {name} is {version}, not {wanted}"), Some(wanted), Some(&version));
        }
    }
    let mut findings: Vec<String> = Vec::new();
    let declarations = declaration_files(&dir, eco);
    let mut found_symbols = Vec::new();
    for symbol in symbols.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let mut hits = Vec::new();
        for file in &declarations {
            let Ok(text) = std::fs::read_to_string(file) else { continue };
            for (n, line) in text.lines().enumerate() {
                if contains_word(line, symbol) && looks_like_declaration(line) {
                    hits.push(format!("{}:{}: {}", rel(&dir, file), n + 1, line.trim().chars().take(240).collect::<String>()));
                    if hits.len() >= 4 {
                        break;
                    }
                }
            }
        }
        if hits.is_empty() {
            findings.push(format!("{symbol}: not declared in {name}@{version}"));
        } else {
            found_symbols.push(symbol.to_string());
            findings.extend(hits);
        }
    }
    if symbols.is_empty() {
        if let Some(readme) = ["README.md", "readme.md", "Readme.md", "README"].iter().map(|r| dir.join(r)).find(|p| p.is_file()) {
            let text = std::fs::read_to_string(&readme).unwrap_or_default();
            findings.push(format!("README:\n{}", text.chars().take(3_000).collect::<String>()));
        }
        if let Some(main) = declarations.first() {
            let text = std::fs::read_to_string(main).unwrap_or_default();
            findings.push(format!("{}:\n{}", rel(&dir, main), text.chars().take(3_000).collect::<String>()));
        }
    }
    json!({
        "status": "found",
        "technology": format!("{}@{version}", name),
        "exactVersion": wanted.is_some(),
        "source": format!("installed package: {}", dir.display()),
        "symbolsFound": found_symbols,
        "findings": findings.into_iter().take(MAX_FINDINGS).collect::<Vec<_>>(),
    })
}

fn unknown(reason: String, wanted: Option<&str>, nearest: Option<&str>) -> Value {
    let mut out = json!({
        "status": "unknown",
        "reason": reason,
        "next": "do not rely on memory of this API: read the installed sources of the package instead, or ask the person to install it",
    });
    if let Some(w) = wanted {
        out["wanted"] = json!(w);
    }
    if let Some(n) = nearest {
        out["nearest"] = json!(format!("{n} (not the exact version)"));
    }
    out
}

/// `node_modules/<name>` from `root` upward, with the version its `package.json` says.
fn npm_installed(root: &Path, name: &str) -> Option<(PathBuf, String)> {
    let mut dir = Some(root);
    while let Some(d) = dir {
        let candidate = d.join("node_modules").join(name);
        if let Ok(text) = std::fs::read_to_string(candidate.join("package.json")) {
            let version = serde_json::from_str::<Value>(&text).ok()?.get("version")?.as_str()?.to_string();
            return Some((candidate.canonicalize().unwrap_or(candidate), version));
        }
        dir = d.parent();
    }
    None
}

/// The crate's sources in Cargo's registry cache.
fn cargo_installed(name: &str, version: &str) -> Option<(PathBuf, String)> {
    let home = std::env::var_os("CARGO_HOME").map(PathBuf::from).or_else(|| dirs::home_dir().map(|h| h.join(".cargo")))?;
    let src = home.join("registry").join("src");
    for index in std::fs::read_dir(src).ok()?.flatten() {
        let dir = index.path().join(format!("{name}-{version}"));
        if dir.is_dir() {
            return Some((dir, version.to_string()));
        }
    }
    None
}

fn declaration_files(dir: &Path, eco: Ecosystem) -> Vec<PathBuf> {
    let mut out = Vec::new();
    match eco {
        Ecosystem::Npm => {
            let manifest: Value = std::fs::read_to_string(dir.join("package.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
            for key in ["types", "typings"] {
                if let Some(path) = manifest.get(key).and_then(Value::as_str) {
                    out.push(dir.join(path));
                }
            }
            out.push(dir.join("index.d.ts"));
            collect(dir, &mut out, |p| p.to_string_lossy().ends_with(".d.ts"), 0);
        }
        Ecosystem::Cargo => {
            out.push(dir.join("src/lib.rs"));
            collect(&dir.join("src"), &mut out, |p| p.extension().is_some_and(|e| e == "rs"), 0);
        }
        _ => {}
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| p.is_file() && seen.insert(p.clone()));
    out.truncate(200);
    out
}

fn collect(dir: &Path, out: &mut Vec<PathBuf>, keep: impl Fn(&Path) -> bool + Copy, depth: usize) {
    if depth > 4 || out.len() > 200 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.file_name().is_some_and(|n| n == "node_modules") {
            continue;
        }
        if path.is_dir() {
            collect(&path, out, keep, depth + 1);
        } else if keep(&path) {
            out.push(path);
        }
    }
}

fn contains_word(line: &str, word: &str) -> bool {
    line.match_indices(word).any(|(i, _)| {
        let before = line[..i].chars().next_back();
        let after = line[i + word.len()..].chars().next();
        !before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$') && !after.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$')
    })
}

fn looks_like_declaration(line: &str) -> bool {
    let t = line.trim_start();
    ["export ", "declare ", "function ", "interface ", "type ", "class ", "const ", "pub ", "fn ", "struct ", "enum ", "trait "]
        .iter()
        .any(|k| t.starts_with(k))
        || t.contains("): ")
        || t.contains("=>")
}

fn rel(base: &Path, file: &Path) -> String {
    file.strip_prefix(base).unwrap_or(file).to_string_lossy().replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_from_the_installed_version_or_says_unknown() {
        let dir = crate::harness::candidate::Scratch::new("hdp-docs").unwrap();
        let root = dir.path();
        let pkg = root.join("node_modules/tiny");
        std::fs::create_dir_all(&pkg).unwrap();
        std::fs::write(pkg.join("package.json"), r#"{"name":"tiny","version":"1.2.3","types":"index.d.ts"}"#).unwrap();
        std::fs::write(pkg.join("index.d.ts"), "export declare function parse(text: string): Node;\nexport interface Node { kind: string }\n").unwrap();
        let found = resolve(root, Ecosystem::Npm, "tiny", None, &["parse".into(), "stringify".into()]);
        assert_eq!(found["status"], "found");
        assert_eq!(found["technology"], "tiny@1.2.3");
        assert_eq!(found["symbolsFound"], json!(["parse"]));
        assert!(found["findings"].to_string().contains("stringify: not declared"));
        let wrong = resolve(root, Ecosystem::Npm, "tiny", Some("2.0.0"), &[]);
        assert_eq!(wrong["status"], "unknown");
        assert!(resolve(root, Ecosystem::Npm, "absent", None, &[])["status"] == "unknown");
    }
}
