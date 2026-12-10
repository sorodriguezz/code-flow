---
id: design-patterns
title: Patrones de diseño, cuándo sí y cuándo no
description: Usar un patrón cuando resuelve un problema presente (variación real, creación compleja, integración), nunca por anticipado. Los más útiles y sus señales.
applies: [all]
origin: codeflow
domain: engineering.design
rules:
  - id: "HDP-PATTERN-001"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No introduzcas un patrón de diseño sin un problema presente en el código (variaciones reales, creación compleja, integración); no lo agregues para una sola implementación «por si mañana hay otra»."
    rationale: "Un patrón sin problema es solo indirección."
    related: ["HDP-CLEAN-006", "HDP-SOLID-002", "HDP-SOLID-006"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Patrón solo si resuelve un problema existente.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: un patrón solo si resuelve un problema presente. Es el principio general del que derivan CLEAN-006, SOLID-002 y SOLID-006 (relacionadas). Los problemas que admite (variación real, creación compleja, integración) son coherentes con la lista «Cuándo sí» del cuerpo." }
  - id: "HDP-PATTERN-002"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Antes de usar un patrón, señala el problema concreto que resuelve (dos o más variantes para Strategy o Factory; el límite externo para Adapter; el comportamiento transversal para Decorator); si quitarlo solo acorta el código sin reducir repetición ni acoplamiento, no lo uses."
    rationale: "Las variantes reales son la señal que distingue un Strategy o Factory útil de uno decorativo."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Justificar el patrón con variantes concretas.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow. Conflicto interno: exigir dos o más variantes para cualquier patrón contradecía la lista «Cuándo sí» (Adapter sobre una librería externa, Decorator transversal, Builder), donde la justificación es un límite o una repetición. Ahora la exigencia de dos variantes queda para Strategy y Factory, que es donde la señal es la variación." }
  - id: "HDP-PATTERN-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa los patrones que el repositorio ya usa, con sus mismos nombres, y nombra cada clase por su rol en el dominio (TarifaPorConvenio) y no solo por el patrón (StrategyImpl2)."
    rationale: "Seguir lo existente mantiene una sola forma de resolver el mismo problema, y los nombres de dominio comunican la intención."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Coherencia con los patrones del repositorio.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: seguir los patrones y nombres del repositorio y nombrar por rol de dominio. Coherente con HDP-LAYER-002 y con HDP-CLEAN-001. Sin afirmación técnica que verificar." }
  - id: "HDP-PATTERN-004"
    version: "1.1.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No uses Singleton para compartir estado (inyéctalo o pásalo como dependencia), ni herencia solo para reutilizar código (prefiere composición)."
    rationale: "El estado global y la herencia de reutilización acoplan y dificultan las pruebas."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Evitar Singleton de estado y herencia de reutilización.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow: estado global y herencia de reutilización dificultan pruebas y acoplan. «Inyección del framework» no existe en todos los stacks (Rust, Go, scripts): lo dejé como inyectar o pasar como parámetro. Un recurso de proceso único (pool, logger) gestionado por el contenedor de DI no incumple la regla; lo prohibido es el estado global accesible desde cualquier parte." }
  - id: "HDP-PATTERN-005"
    version: "1.1.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No crees capas de abstracción sobre algo que el framework ya abstrae, como un BaseService genérico sobre el ORM."
    rationale: "Duplica la abstracción existente y obliga a aprender dos APIs."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    exceptions:
      - { id: "existing-or-boundary", when: "el repositorio ya usa esa capa o la capa protege un límite real (otro motor de datos, un servicio externo)", requires: "seguir la capa existente o indicar el límite que protege" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin abstracciones redundantes sobre el framework.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow contra capas redundantes sobre el framework. Sin excepción chocaba con el Repository y el Adapter que la propia lista «Cuándo sí» admite y con HDP-LAYER-002 (seguir la capa que el repositorio ya tiene). Añadí excepción: capa existente o límite real." }
---
# Patrones de diseño, cuándo sí y cuándo no

Propósito: que un patrón resuelva un problema que existe hoy en el código. Un patrón sin
problema es solo indirección.

## Cuándo sí

- **Strategy**: hay dos o más variantes reales de un algoritmo que se eligen en tiempo de
  ejecución (un `switch` por tipo que se repite en varios lugares).
- **Factory**: crear el objeto requiere decisiones o pasos que no deben repetirse en cada
  llamada.
- **Adapter**: integrar una librería o servicio externo detrás de la interfaz que el dominio
  necesita, para poder cambiarlo o simularlo en tests.
- **Repository**: separar el acceso a datos de las reglas, si el proyecto ya lo usa.
- **Decorator / middleware / interceptor**: agregar comportamiento transversal (logs,
  caché, reintentos, autorización) sin tocar cada función.
- **Observer / eventos**: varios módulos reaccionan a un hecho sin que quien lo produce los conozca.
- **Builder**: un objeto con muchos campos opcionales y reglas de validación al construirlo.

## Cuándo no

- Para una sola implementación, «por si mañana hay otra».
- Singleton para compartir estado: inyéctalo o pásalo como dependencia.
- Herencia para reutilizar código: prefiere composición.
- Capas de abstracción sobre el framework que ya abstrae (un `BaseService` genérico sobre el ORM).

## Haz

- Usa los patrones que el repositorio ya usa, con sus mismos nombres.
- Nombra la clase por su rol en el dominio (`TarifaPorConvenio`), no solo por el patrón (`StrategyImpl2`).

## Verifica

- Puedes señalar el problema que resuelve el patrón (dos o más variantes en Strategy y Factory, un límite en Adapter).
- Quitar el patrón haría el código más repetido o más acoplado, no solo más corto.
