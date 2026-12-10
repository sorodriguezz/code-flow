---
id: rust
title: Rust
description: Rust seguro y explícito en errores. unsafe justificado, Result en lugar de pánico, causas conservadas, locks fuera de los await y resultados must_use atendidos.
applies: [rust]
files: ["*.rs"]
origin: codeflow
domain: languages.rust
rules:
  - id: "HDP-RUST-001"
    version: "2.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Todo bloque unsafe (y unsafe impl) lleva un comentario // SAFETY: que explique por qué se cumplen los invariantes que sus operaciones exigen."
    rationale: "El compilador no comprueba el contenido de un bloque unsafe: el comentario deja explícito el contrato que el autor verificó y permite revisarlo."
    applies: { all: ["stack:rust"], any: ["operation:unsafe-code"] }
    verification: { mode: "static", verifiers: ["diagnostic:clippy::undocumented_unsafe_blocks", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/std/keyword.unsafe.html", title: "Rust std: keyword unsafe", kind: "official", claim: "Un bloque unsafe afirma que el programador ya comprobó el contrato de sus operaciones; la documentación lo ilustra con comentarios SAFETY y una sección Safety en unsafe fn y unsafe trait.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://rust-lang.github.io/rust-clippy/master/index.html#undocumented_unsafe_blocks", title: "Clippy: undocumented_unsafe_blocks", kind: "official", claim: "El lint exige un comentario SAFETY sobre cada bloque e impl unsafe; es de grupo restriction, desactivado por defecto.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Autoridad invariant a convention: un unsafe sin comentario compila y no es un bug; es la convención de la std y del lint de Clippy. Leí std keyword unsafe (comentarios SAFETY, sección # Safety) y el código de undocumented_unsafe_blocks: grupo restriction, cubre bloques e impls. Al ser restriction no corre salvo que el proyecto lo active: sin ejecutar no hay evidencia. Añadí stack:rust." }
  - id: "HDP-RUST-002"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Documenta con una sección # Safety lo que deben garantizar los llamadores de cada unsafe fn y unsafe trait."
    rationale: "Quien llama a una función unsafe asume el contrato: sin documentarlo no puede cumplirlo."
    applies: { all: ["stack:rust"], any: ["operation:unsafe-code"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/std/keyword.unsafe.html", title: "Rust std: keyword unsafe", kind: "official", claim: "Un bloque unsafe afirma que el programador ya comprobó el contrato de sus operaciones; la documentación lo ilustra con comentarios SAFETY y una sección Safety en unsafe fn y unsafe trait.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leído std keyword unsafe: documenta con # Safety el contrato en unsafe fn y unsafe trait (ejemplos Vec::set_len y MakeEven). SHOULD convention correcto. Desde la edición 2024 unsafe_op_in_unsafe_fn exige bloques unsafe explícitos dentro de unsafe fn; no cambia esta regla." }
  - id: "HDP-RUST-003"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses unwrap() ni expect() sobre errores recuperables en código de librería o producción; propaga con ? o maneja el error. Se admiten en tests y cuando una invariante demostrada hace imposible el Err."
    rationale: "Un unwrap convierte un fallo esperable en un pánico que aborta el hilo o el proceso en lugar de dejar decidir al llamador."
    applies: { all: ["stack:rust"], any: ["operation:error-handling"] }
    exceptions:
      - { id: "test-or-proven-invariant", when: "el código es un test, un prototipo, o el Err es imposible por una invariante comprobable", requires: "que expect() documente en su mensaje por qué no puede fallar" }
    related: ["HDP-ERR-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html", title: "The Rust Book: To panic! or Not to panic!", kind: "official", claim: "Devolver Result es una buena opción por defecto; unwrap y expect son adecuados en tests, prototipos o cuando se sabe que el Err es imposible, documentándolo en el mensaje.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "The Rust Book cap. 9.3 (leído): Result por defecto; unwrap/expect válidos en ejemplos, prototipos, tests o cuando el Err es imposible, documentado en el mensaje de expect. La regla y su excepción lo reflejan. MUST_NOT convention aceptable porque lleva la excepción." }
  - id: "HDP-RUST-004"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses panic! ni unreachable! para condiciones esperadas (entrada malformada, límite de tasa, archivo ausente); devuelve un Result y reserva el pánico para invariantes rotas."
    rationale: "Los fallos esperables los debe decidir el llamador; un pánico lo obliga a abortar y trata como bug lo que es un caso normal."
    applies: { all: ["stack:rust"], any: ["operation:error-handling"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/book/ch09-03-to-panic-or-not-to-panic.html", title: "The Rust Book: To panic! or Not to panic!", kind: "official", claim: "Cuando el fallo es esperado, es más apropiado devolver un Result que llamar a panic!; el pánico se reserva para estados inválidos o contratos rotos.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "The Rust Book (leído): Result cuando el fallo es esperado (entrada mal formada, límite de tasa); panic! para estados inválidos o contratos rotos. Coincide con el statement. MUST_NOT convention aceptable." }
  - id: "HDP-RUST-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Haz que tus tipos de error conserven la causa: implementa std::error::Error con source() (o envuelve el error subyacente) en vez de descartarlo o aplanarlo a un String."
    rationale: "Sin la causa el diagnóstico pierde la cadena de errores que llevó al fallo."
    applies: { all: ["stack:rust"], any: ["operation:error-handling"] }
    related: ["HDP-ERR-002"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/std/error/trait.Error.html", title: "Rust std: trait Error", kind: "official", claim: "Error::source() expone la causa de un error cuando cruza fronteras de abstracción; el error subyacente se devuelve en source() o se muestra en Display, no ambos.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "std::error::Error (leído): el error subyacente debe devolverse en source() o mostrarse en Display, pero no en ambos. La regla pide conservar la causa y es compatible. Relacionada con HDP-ERR-002 (conservar causa al envolver). SHOULD convention correcto." }
  - id: "HDP-RUST-006"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No mantengas un guard de std::sync::Mutex o RwLock a través de un .await: suéltalo antes o usa un lock async si debe cruzarlo."
    rationale: "El guard bloqueante no está pensado para cruzar un punto de suspensión: puede bloquear el runtime o causar un deadlock."
    applies: { all: ["stack:rust"], any: ["operation:async-blocking"] }
    related: ["HDP-TOKIO-003"]
    verification: { mode: "static", verifiers: ["diagnostic:clippy::await_holding_lock", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://rust-lang.github.io/rust-clippy/master/index.html#await_holding_lock", title: "Clippy: await_holding_lock", kind: "official", claim: "Señala un await mientras se mantiene un MutexGuard no apto para async: los Mutex de std::sync y parking_lot no están diseñados para cruzar puntos de await.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Clippy await_holding_lock (leído): grupo suspicious, activo por defecto; señala MutexGuard de std::sync y parking_lot mantenido a través de await. Tokio Mutex (leído): hacerlo con un guard std casi nunca da código correcto y lleva a deadlocks. Invariante justificada. Duplicada con HDP-TOKIO-003, que ahora la sustituye cuando aplica tokio." }
  - id: "HDP-RUST-007"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "No descartes un valor #[must_use] (como un Result) sin atenderlo: propágalo o manéjalo, y si lo ignoras a propósito escribe let _ = ... con un motivo."
    rationale: "Un Result ignorado oculta un fallo; el lint unused_must_use existe para que ese descarte sea siempre una decisión explícita."
    applies: { all: ["stack:rust"], any: ["file:*.rs"] }
    verification: { mode: "static", verifiers: ["check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://doc.rust-lang.org/reference/attributes/diagnostics.html", title: "Rust Reference: diagnostic attributes", kind: "official", claim: "El atributo must_use marca un valor que debería usarse y el lint unused_must_use avisa si se descarta; let _ = f() lo descarta de forma explícita.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Rust Reference (leída): unused_must_use avisa al descartar un valor must_use y let _ = f() es el descarte idiomático explícito. MUST convention aceptable: es un lint warn por defecto del compilador; check:lint no demuestra." }
---
# Rust

Propósito: que el compilador y los lints cubran lo que pueden y que cada excepción (unsafe, panic) quede justificada por escrito.

## Haz

- Comenta cada bloque `unsafe` con `// SAFETY:` y documenta `# Safety` en `unsafe fn`.
- Devuelve `Result` y propaga con `?`; conserva la causa con `source()`.
- Atiende los `#[must_use]`; ignóralos solo con `let _ =` y un motivo.
- Suelta los guards de `std::sync` antes de cada `.await`.

## No hagas

- `unwrap()` o `expect()` sobre errores recuperables fuera de tests.
- `panic!` para entrada malformada u otros fallos esperados.
- Un guard de `Mutex` de std a través de un `.await`.

## Verifica

- `cargo clippy` sin avisos nuevos y `cargo test` pasan.
- Cada `unsafe` tiene su `SAFETY:` y hay un test del camino de error.
