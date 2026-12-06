//! «Generar casos»: what an engine is asked for, and its answer read into proposals.
//!
//! The run is handed the story and its criteria and nothing else — no repository, no tools. A
//! test case is derived from what the criterion says, and the code is read later, by the chat
//! that writes the test. What the answer becomes is a list of proposals: nothing here accepts one.

use serde::Deserialize;

use super::store::NewCase;
use super::{kind, TestCase};

/// How much of a story's context is sent: its criteria are what matters, and they are sent whole.
const MAX_CONTEXT: usize = 2_000;
/// Proposals kept per criterion, and per story.
const MAX_PER_CRITERION: usize = 4;
const MAX_CASES: usize = 40;

pub const PROMPT: &str = r#"Eres un analista de QA que diseña casos de prueba a partir de los criterios de aceptación de una historia de usuario. Por stdin recibes UNA historia con sus criterios numerados.

Tu tarea: por cada criterio, proponer los casos de prueba que demuestran que se cumple: el camino principal y, cuando el criterio lo pide, sus bordes (sin datos, en el límite, con error, sin permiso). Pocos y buenos: de uno a tres por criterio.

=== CADA CASO ===
- `criterion`: el número del criterio tal como aparece en stdin, empezando en 1.
- `title`: una frase que dice qué se comprueba, no cómo ("La lista sale ordenada de más reciente a más antigua").
- `steps`: Dado / Cuando / Entonces, un paso por línea, con datos concretos e inventados. Para un caso manual, pasos numerados que una persona pueda seguir y lo que debe ver al final.
- `kind`: exactamente uno de
  - `unit`: una regla o un cálculo aislado;
  - `integration`: varias piezas juntas (un servicio y su base de datos, una API);
  - `e2e`: el recorrido de la persona en la interfaz, en un navegador;
  - `manual`: solo una persona puede juzgarlo (aspecto, percepción, un sistema externo que no se puede automatizar).
  Elige el más barato que de verdad pruebe el criterio.

=== REGLAS ===
- No inventes comportamiento que la historia no pide.
- Si stdin dice qué ejecutores de pruebas tiene el repositorio, respétalo: sin un ejecutor de navegador no propongas `e2e`, y sin ninguno propón solo `manual`.
- Si stdin trae CASOS QUE YA EXISTEN, no los repitas: propón solo lo que falta. Para un criterio ya bien cubierto no propongas nada.
- Escribe en el idioma de la historia.
- No uses datos reales de personas ni de empresas.

=== REGLAS ESTRICTAS DE SALIDA ===
- Responde ÚNICAMENTE con un objeto JSON válido. Nada antes, nada después, sin bloques de código markdown.
- El objeto tiene exactamente esta forma:
{"cases":[{"criterion":1,"title":"","steps":"Dado ...\nCuando ...\nEntonces ...","kind":"e2e"}]}
- No uses saltos de línea sin escapar dentro de las cadenas JSON: usa \n."#;

/// The object the answer has to come back as — what a repair pass is told to restore.
pub const SHAPE: &str = r#"{"cases":[{"criterion":1,"title":"","steps":"Dado ...\nCuando ...\nEntonces ...","kind":"e2e"}]}"#;

/// What is known about how the story's repository tests, for the run to choose kinds by.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunnersNote {
    /// `None` when the story has no repository: nothing is said, and the run chooses freely.
    pub known: Option<(Vec<String>, Vec<String>)>,
}

fn clip(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    let cut: String = text.chars().take(limit).collect();
    format!("{cut}…")
}

/// The story as the run reads it: criteria numbered from 1 — the numbers the answer comes back
/// with — then what the repository can run and the cases the story already has.
pub fn payload(title: &str, narrative: &str, description: &str, criteria: &[String], runners: &RunnersNote, existing: &[(usize, &TestCase)]) -> String {
    let mut out = format!("HISTORIA: {}\n", title.trim());
    if !narrative.trim().is_empty() {
        out.push_str(&format!("Narrativa: {}\n", narrative.trim()));
    }
    if !description.trim().is_empty() {
        out.push_str(&format!("Contexto: {}\n", clip(description.trim(), MAX_CONTEXT)));
    }
    for (i, criterion) in criteria.iter().enumerate() {
        out.push_str(&format!("\nCriterio {}:\n{}\n", i + 1, criterion.trim()));
    }
    if let Some((found, other)) = &runners.known {
        out.push_str("\nEJECUTORES DE PRUEBAS DEL REPOSITORIO: ");
        match (found.is_empty(), other.is_empty()) {
            (false, _) => out.push_str(&found.join(", ")),
            (true, false) => out.push_str(&format!("ninguno que CodeFlow pueda correr (usa {})", other.join(", "))),
            (true, true) => out.push_str("ninguno"),
        }
        out.push('\n');
    }
    if !existing.is_empty() {
        out.push_str("\nCASOS QUE YA EXISTEN:\n");
        for (criterion, case) in existing {
            out.push_str(&format!("- Criterio {} · {} · {}\n", criterion + 1, case.kind, case.title.trim()));
        }
    }
    out
}

#[derive(Debug, Deserialize)]
struct RawAnswer {
    #[serde(default)]
    cases: Vec<RawCase>,
}

#[derive(Debug, Deserialize)]
struct RawCase {
    #[serde(default)]
    criterion: serde_json::Value,
    #[serde(default)]
    title: String,
    #[serde(default)]
    steps: serde_json::Value,
    #[serde(default)]
    kind: String,
}

/// A criterion's number however it was written: `2`, `"2"`, `"Criterio 2"`.
fn number(value: &serde_json::Value) -> Option<usize> {
    match value {
        serde_json::Value::Number(n) => n.as_u64().map(|n| n as usize),
        serde_json::Value::String(text) => text.chars().filter(char::is_ascii_digit).collect::<String>().parse().ok(),
        _ => None,
    }
}

/// Steps as one text, a step per line — whether they came as a string or as a list.
fn lines(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.trim().to_string(),
        serde_json::Value::Array(items) => items.iter().filter_map(|item| item.as_str()).map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}

/// The proposals in an engine's answer, each tied to one of `criteria` by the number it gave. A
/// case with no title, or for a criterion that is not there, is dropped; a kind nobody knows is
/// manual; the same title twice for one criterion is one case.
pub fn parse(text: &str, criteria: &[String]) -> Result<Vec<NewCase>, String> {
    let json = crate::ai::json_answer(text).ok_or_else(|| format!("El modelo no devolvió JSON. Respondió:\n\n{}", clip(text.trim(), 600)))?;
    let answer: RawAnswer = serde_json::from_str(&json).map_err(|e| format!("El modelo devolvió un JSON que no se pudo leer ({e})"))?;
    let mut cases: Vec<NewCase> = Vec::new();
    let mut per_criterion = vec![0usize; criteria.len()];
    for raw in answer.cases {
        let Some(index) = number(&raw.criterion).and_then(|n| n.checked_sub(1)).filter(|i| *i < criteria.len()) else { continue };
        let title = raw.title.trim();
        if title.is_empty() || per_criterion[index] >= MAX_PER_CRITERION || cases.len() >= MAX_CASES {
            continue;
        }
        if cases.iter().any(|case| case.criterion_index == index as i64 && case.title.eq_ignore_ascii_case(title)) {
            continue;
        }
        per_criterion[index] += 1;
        cases.push(NewCase { criterion_index: index as i64, criterion_text: criteria[index].trim().to_string(), title: clip(title, 240), steps: clip(&lines(&raw.steps), 4_000), kind: kind::read(&raw.kind).to_string() });
    }
    if cases.is_empty() {
        return Err("El modelo no propuso ningún caso de prueba para estos criterios".to_string());
    }
    Ok(cases)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn criteria() -> Vec<String> {
        vec!["Dado un cliente con pedidos\nCuando abre «Mis pedidos»\nEntonces ve la lista ordenada por fecha".into(), "Dado un cliente sin pedidos\nCuando abre «Mis pedidos»\nEntonces ve un mensaje vacío".into()]
    }

    #[test]
    fn the_run_reads_the_story_and_nothing_of_the_repository_but_its_runners() {
        let none = payload("Ver mis pedidos", "Como cliente quiero ver mis pedidos para saber cuándo llegan", "", &criteria(), &RunnersNote::default(), &[]);
        assert!(none.starts_with("HISTORIA: Ver mis pedidos\nNarrativa: Como cliente"));
        assert!(none.contains("\nCriterio 1:\nDado un cliente con pedidos") && none.contains("\nCriterio 2:\n"));
        assert!(!none.contains("EJECUTORES") && !none.contains("CASOS QUE YA EXISTEN"));

        let with = payload("Ver mis pedidos", "", "", &criteria(), &RunnersNote { known: Some((vec!["Playwright".into(), "Vitest".into()], vec![])) }, &[]);
        assert!(with.contains("EJECUTORES DE PRUEBAS DEL REPOSITORIO: Playwright, Vitest\n"));
        let other = payload("Ver mis pedidos", "", "", &criteria(), &RunnersNote { known: Some((vec![], vec!["Python (pytest / unittest)".into()])) }, &[]);
        assert!(other.contains("ninguno que CodeFlow pueda correr (usa Python (pytest / unittest))"));
        // A long context is cut; the criteria never are.
        let long = payload("x", "", &"a".repeat(MAX_CONTEXT + 500), &criteria(), &RunnersNote::default(), &[]);
        assert!(long.chars().count() < MAX_CONTEXT + 400);
    }

    #[test]
    fn an_answer_becomes_proposals_tied_to_their_criteria() {
        let text = r#"```json
{"cases":[
  {"criterion":1,"title":" La lista sale ordenada ","steps":"Dado ana@example.com con 3 pedidos\nCuando abre «Mis pedidos»\nEntonces el más reciente va primero","kind":"e2e"},
  {"criterion":"Criterio 2","title":"Mensaje sin pedidos","steps":["1. Entrar sin pedidos","", "2. Ver «Aún no tienes pedidos»"],"kind":"Exploratoria"},
  {"criterion":1,"title":"la lista sale ordenada","steps":"","kind":"unit"},
  {"criterion":9,"title":"De otro criterio","steps":"","kind":"unit"},
  {"criterion":2,"title":"  ","steps":"x","kind":"unit"}
]}
```"#;
        let cases = parse(text, &criteria()).unwrap();
        assert_eq!(cases.len(), 2, "the repeat, the stray criterion and the untitled one are dropped");
        assert_eq!((cases[0].criterion_index, cases[0].title.as_str(), cases[0].kind.as_str()), (0, "La lista sale ordenada", "e2e"));
        assert_eq!(cases[0].criterion_text, criteria()[0]);
        assert_eq!((cases[1].criterion_index, cases[1].kind.as_str(), cases[1].steps.as_str()), (1, "manual", "1. Entrar sin pedidos\n2. Ver «Aún no tienes pedidos»"));
    }

    #[test]
    fn an_answer_with_nothing_usable_is_an_error() {
        assert!(parse("No puedo proponer casos", &criteria()).is_err());
        assert!(parse(r#"{"cases":[]}"#, &criteria()).is_err());
        assert!(parse(r#"{"cases":[{"criterion":5,"title":"x"}]}"#, &criteria()).is_err());
    }

    #[test]
    fn a_criterion_takes_only_so_many_proposals() {
        let many: Vec<String> = (0..MAX_PER_CRITERION + 3).map(|i| format!(r#"{{"criterion":1,"title":"Caso {i}","steps":"","kind":"unit"}}"#)).collect();
        let cases = parse(&format!(r#"{{"cases":[{}]}}"#, many.join(",")), &criteria()).unwrap();
        assert_eq!(cases.len(), MAX_PER_CRITERION);
    }
}
