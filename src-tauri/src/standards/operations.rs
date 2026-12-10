use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

use serde::Deserialize;

const OPERATIONS_JSON: &str = include_str!("operations.json");
const QUESTION_EVIDENCE: &str = "the request mentions";
const PATH_EVIDENCE: &str = "a file in play matches";
const CONTENT_EVIDENCE: &str = "the code in play contains";

#[derive(Deserialize)]
struct OperationSpec {
    label: String,
    terms: Vec<String>,
    paths: Vec<String>,
    content: Vec<String>,
}

pub struct Operation {
    pub id: String,
    pub label: String,
    terms: Vec<String>,
    paths: Vec<String>,
    content: Vec<regex::Regex>,
}

static OPERATIONS: LazyLock<Vec<Operation>> = LazyLock::new(|| {
    let specs: BTreeMap<String, OperationSpec> = serde_json::from_str(OPERATIONS_JSON).expect("operations.json is valid");
    specs.into_iter().map(|(id, spec)| {
        let content = spec.content.iter().map(|pattern| regex::Regex::new(pattern).expect("an operation pattern is a valid regex")).collect();
        Operation { id, label: spec.label, terms: spec.terms, paths: spec.paths, content }
    }).collect()
});

pub fn known(id: &str) -> bool {
    OPERATIONS.iter().any(|operation| operation.id == id)
}

pub fn label(id: &str) -> String {
    OPERATIONS.iter().find(|operation| operation.id == id).map_or_else(|| id.to_string(), |operation| operation.label.clone())
}

pub struct Material<'a> {
    pub question: &'a str,
    pub files: &'a BTreeSet<String>,
    pub code: &'a [String],
}

pub fn detect(material: &Material) -> BTreeMap<String, Vec<String>> {
    let asked = super::matching::words(material.question);
    let mut found: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for operation in OPERATIONS.iter() {
        let mut reasons = Vec::new();
        let term = operation.terms.iter().find(|term| super::matching::signal_matches(term, &asked));
        if let Some(term) = term {
            reasons.push(format!("{QUESTION_EVIDENCE} «{term}»"));
        }
        let file = material.files.iter().find(|file| crate::harness::matches_any(file, &operation.paths) || file_name_matches(file, &operation.paths));
        if let Some(file) = file {
            reasons.push(format!("{PATH_EVIDENCE} ({file})"));
        }
        let pattern = operation.content.iter().find(|pattern| material.code.iter().any(|code| pattern.is_match(code)));
        if let Some(pattern) = pattern {
            reasons.push(format!("{CONTENT_EVIDENCE} /{}/", pattern.as_str()));
        }
        if !reasons.is_empty() {
            found.insert(operation.id.clone(), reasons);
        }
    }
    found
}

fn file_name_matches(file: &str, globs: &[String]) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    let simple: Vec<String> = globs.iter().filter(|glob| !glob.contains('/')).cloned().collect();
    crate::harness::matches_any(name, &simple)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn operations_come_from_the_request_the_files_and_the_code() {
        let files: BTreeSet<String> = ["src/orders/orders.controller.ts".to_string()].into();
        let code = vec!["const rows = await db.query(`SELECT * FROM orders WHERE id = ${id}`);".to_string()];
        let material = Material { question: "Agrega un webhook payload", files: &files, code: &code };
        let found = detect(&material);
        assert!(found.contains_key("sql"), "{found:?}");
        assert!(found.contains_key("http-handler"), "{found:?}");
        assert!(found.contains_key("external-input"), "{found:?}");
        assert!(!found.contains_key("unsafe-code"), "{found:?}");
        let quiet = detect(&Material { question: "Cambia el color del botón", files: &BTreeSet::new(), code: &[] });
        assert!(quiet.is_empty(), "{quiet:?}");
    }

    #[test]
    fn every_operation_has_a_label_and_a_way_to_be_seen() {
        for operation in OPERATIONS.iter() {
            assert!(!operation.label.is_empty(), "{}", operation.id);
            let seen = !operation.terms.is_empty() || !operation.paths.is_empty() || !operation.content.is_empty();
            assert!(seen, "{}", operation.id);
        }
    }
}
