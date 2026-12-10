use serde::Deserialize;

const CONTRACT_JSON: &str = include_str!("unit-contract.json");
const CODE_FENCE: &str = "```";
const SECTION_PREFIX: &str = "## ";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contract {
    pub procedure_marker: String,
    pub required_sections: Vec<String>,
    pub code_sections: Vec<String>,
    pub code_max_lines: usize,
    pub body_max_chars: usize,
    pub min_signal_groups: usize,
    #[cfg_attr(not(test), allow(dead_code))]
    pub legacy_body_max_bytes: usize,
}

pub fn contract() -> Contract {
    serde_json::from_str(CONTRACT_JSON).expect("unit-contract.json is valid")
}

pub fn is_procedural(body: &str) -> bool {
    let marker = contract().procedure_marker;
    body.starts_with(&marker) || body.contains(&format!("\n{marker}"))
}

fn section<'a>(body: &'a str, name: &str) -> Option<&'a str> {
    let heading = format!("{SECTION_PREFIX}{name}");
    let mut start = None;
    let mut offset = 0;
    for line in body.split_inclusive('\n') {
        if let Some(from) = start {
            if line.starts_with(SECTION_PREFIX) {
                return Some(&body[from..offset]);
            }
        } else if line.trim_end() == heading {
            start = Some(offset + line.len());
        }
        offset += line.len();
    }
    start.map(|from| &body[from..])
}

fn code_lines(section: &str) -> usize {
    let mut inside = false;
    let mut lines = 0;
    for line in section.lines() {
        if line.trim_start().starts_with(CODE_FENCE) {
            inside = !inside;
            lines += 1;
        } else if inside {
            lines += 1;
        }
    }
    lines
}

pub fn problems_of(body: &str, signal_groups: usize) -> Vec<String> {
    let contract = contract();
    let mut problems = Vec::new();
    if signal_groups < contract.min_signal_groups {
        problems.push(format!("at least {} signal groups", contract.min_signal_groups));
    }
    let headings: Vec<&str> = body.lines().filter_map(|line| line.strip_prefix(SECTION_PREFIX)).map(str::trim).collect();
    for name in &contract.required_sections {
        if !headings.contains(&name.as_str()) {
            problems.push(format!("missing section \"{SECTION_PREFIX}{name}\""));
        }
    }
    let chars = body.chars().count();
    if chars > contract.body_max_chars {
        problems.push(format!("body {chars} chars (max {})", contract.body_max_chars));
    }
    for name in &contract.code_sections {
        let text = section(body, name).unwrap_or_default();
        if !text.contains(CODE_FENCE) {
            problems.push(format!("\"{name}\" has no code block"));
        }
        let lines = code_lines(text);
        if lines > contract.code_max_lines {
            problems.push(format!("\"{name}\" code is {lines} lines (max {})", contract.code_max_lines));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_contract_file_reads() {
        let contract = contract();
        assert_eq!(contract.required_sections.len(), 12);
        assert!(contract.body_max_chars > contract.legacy_body_max_bytes);
    }
}
