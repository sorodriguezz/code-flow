use std::collections::BTreeSet;
#[cfg(test)]
use std::collections::BTreeMap;

use crate::knowledge::index::{fold, STOPWORDS};

const MIN_WORD_CHARS: usize = 2;
const MIN_STEM_CHARS: usize = 5;
const STEM_CHARS: usize = 6;

pub fn words(text: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    text.split(|c: char| !c.is_alphanumeric())
        .map(fold)
        .filter(|word| word.chars().count() >= MIN_WORD_CHARS && !STOPWORDS.contains(&word.as_str()))
        .filter(|word| seen.insert(word.clone()))
        .collect()
}

fn stem(word: &str) -> String {
    word.chars().take(STEM_CHARS).collect()
}

pub fn same_word(query: &str, signal: &str) -> bool {
    if query == signal {
        return true;
    }
    let shortest = query.chars().count().min(signal.chars().count());
    if shortest < MIN_STEM_CHARS {
        return false;
    }
    query.starts_with(signal) || signal.starts_with(query) || stem(query) == stem(signal)
}

pub fn signal_matches(signal: &str, query: &[String]) -> bool {
    let needed = words(signal);
    !needed.is_empty() && needed.iter().all(|word| query.iter().any(|asked| same_word(asked, word)))
}

#[cfg(test)]
pub struct Index {
    idf: BTreeMap<String, f32>,
    documents: Vec<Vec<String>>,
}

#[cfg(test)]
impl Index {
    pub fn new(documents: Vec<Vec<String>>) -> Self {
        let total = documents.len() as f32;
        let mut frequency: BTreeMap<String, f32> = BTreeMap::new();
        for document in &documents {
            for stemmed in document.iter().map(|word| stem(word)).collect::<BTreeSet<_>>() {
                *frequency.entry(stemmed).or_default() += 1.0;
            }
        }
        let idf = frequency.into_iter().map(|(word, count)| (word, ((total + 1.0) / (count + 0.5)).ln())).collect();
        Self { idf, documents }
    }

    fn weight(&self, word: &str) -> f32 {
        self.idf.get(&stem(word)).copied().unwrap_or(0.0)
    }

    pub fn coverage(&self, document: usize, query: &[String]) -> f32 {
        let own = &self.documents[document];
        let asked: f32 = query.iter().map(|word| self.weight(word)).sum();
        if asked <= 0.0 {
            return 0.0;
        }
        let found: f32 = query.iter().filter(|word| own.iter().any(|candidate| same_word(word, candidate))).map(|word| self.weight(word)).sum();
        found / asked
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_word_is_not_the_start_of_a_longer_one() {
        assert!(!same_word("per", "performance"));
        assert!(!same_word("call", "callback"));
        assert!(same_word("retry", "retrying"));
        assert!(same_word("validacion", "validaciones"));
        assert!(same_word("limits", "limit"));
    }

    #[test]
    fn a_signal_needs_every_content_word() {
        let query = words("each customer lookup costs one query");
        assert!(signal_matches("query", &query));
        assert!(!signal_matches("query per row", &query));
        assert!(signal_matches("customer lookup", &query));
        assert!(!signal_matches("", &query));
    }
}
