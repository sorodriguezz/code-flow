---
id: dependencies
title: Agregar dependencias con criterio
description: Primero lo que ya existe en el proyecto o en la librería estándar. Si hace falta un paquete nuevo, mantenido, compatible, sin vulnerabilidades y con el lockfile actualizado.
applies: [all]
origin: codeflow
domain: engineering.dependencies
rules:
  - id: "HDP-DEPS-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No agregues, quites ni subas de versión mayor (en 0.x, también la menor) una dependencia que la tarea no pidió ni necesita; si hace falta una nueva, dilo en la respuesta con el motivo."
    rationale: "Cada dependencia es código ajeno que se mantiene para siempre; cambiarla sin pedirlo amplía el alcance y el riesgo."
    applies: { any: ["file:package.json", "file:Cargo.toml", "file:pyproject.toml", "file:**/requirements*.txt", "file:pom.xml", "file:build.gradle", "file:build.gradle.kts", "file:go.mod"] }
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://semver.org/", title: "Semantic Versioning 2.0.0", kind: "specification", claim: "Versión mayor cero (0.y.z) es desarrollo inicial: cualquier cosa puede cambiar en cualquier momento (cláusula 4); un cambio incompatible exige subir la mayor.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "No cambiar dependencias fuera de lo pedido.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "project-policy", outcome: "corrected", note: "Política de alcance de CodeFlow. El texto era contradictorio: prohibía agregar lo no pedido y a la vez admitía un paquete nuevo si hace falta; ahora «ni pidió ni necesita». Añadí que en 0.x la versión menor ya puede romper (semver.org cláusula 4 leída). SCOPE-001 solo comprueba rutas y repos permitidos, por eso la cobertura es parcial." }
  - id: "HDP-DEPS-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No agregues una dependencia sin mantenimiento o con vulnerabilidades conocidas sin decirlo explícitamente en la respuesta, con el riesgo y la alternativa considerada."
    rationale: "Una dependencia abandonada o vulnerable introduce riesgo de seguridad que el equipo debe aceptar a sabiendas."
    applies: { any: ["file:package.json", "file:Cargo.toml", "file:pyproject.toml", "file:**/requirements*.txt", "file:pom.xml", "file:build.gradle", "file:build.gradle.kts", "file:go.mod"] }
    exceptions:
      - { id: "disclosed-risk", when: "no existe alternativa razonable", requires: "declarar el riesgo en la respuesta" }
    related: ["HDP-DEPS-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Dependencias mantenidas y sin vulnerabilidades conocidas.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "project-policy", outcome: "corrected", note: "Política de divulgación de CodeFlow: no es prohibir, es decirlo con riesgo y alternativa. Corregí related: HDP-SEC-001 es inyección SQL, no cadena de suministro. «Sin mantenimiento» no tiene un umbral objetivo ni hay verificador de auditoría en el contrato (npm audit, cargo audit): solo una lectura lo decide, así que la cobertura es parcial." }
  - id: "HDP-DEPS-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Busca primero si el proyecto ya lo resuelve (otra dependencia instalada, un helper compartido, la librería estándar) antes de agregar un paquete."
    rationale: "Reutilizar lo existente evita superficie de mantenimiento y de ataque nueva."
    applies: { any: ["file:package.json", "file:Cargo.toml", "file:pyproject.toml", "file:**/requirements*.txt", "file:pom.xml", "file:build.gradle", "file:build.gradle.kts", "file:go.mod"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Primero lo que ya existe.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow sensata: reutilizar lo instalado o la librería estándar reduce superficie de mantenimiento y de ataque. Sin afirmación técnica que verificar." }
  - id: "HDP-DEPS-004"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No agregues un paquete para algo de pocas líneas ni una segunda librería para lo que otra ya hace (dos clientes HTTP, dos de fechas)."
    rationale: "Duplicar librerías o importar un paquete por un detalle encarece el mantenimiento."
    applies: { any: ["file:package.json", "file:Cargo.toml", "file:pyproject.toml", "file:**/requirements*.txt", "file:pom.xml", "file:build.gradle", "file:build.gradle.kts", "file:go.mod"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin paquetes triviales ni duplicados.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: evitar paquetes triviales y librerías duplicadas. Es juicio, por eso SHOULD_NOT/convention; «pocas líneas» queda a criterio de la revisión." }
  - id: "HDP-DEPS-005"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Instala con el gestor del proyecto, actualiza en el mismo cambio el lockfile si el proyecto lo versiona y usa el mismo estilo de rangos del proyecto; no uses «latest» sin revisar compatibilidad."
    rationale: "El lockfile versionado asegura que todos instalen el mismo árbol de dependencias."
    applies: { any: ["file:package.json", "file:Cargo.toml", "file:pyproject.toml", "file:**/requirements*.txt", "file:pom.xml", "file:build.gradle", "file:build.gradle.kts", "file:go.mod"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.npmjs.com/cli/v10/configuring-npm/package-lock-json", title: "package-lock.json (npm Docs)", kind: "official", claim: "package-lock.json describe el árbol exacto generado para que las instalaciones posteriores produzcan árboles idénticos y está pensado para versionarse, de modo que equipo, despliegues e integración continua instalen lo mismo.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://doc.rust-lang.org/cargo/faq.html#why-have-cargolock-in-version-control", title: "The Cargo Book: FAQ", kind: "official", claim: "Cargo.lock da compilaciones deterministas, pero versionarlo depende de las necesidades del paquete (cargo new lo rastrea por defecto) y no afecta a quien consume la biblioteca.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí la doc de package-lock.json de npm (árbol exacto, para versionar) y el FAQ de Cargo (versionar Cargo.lock depende del paquete). Por eso añadí «si el proyecto lo versiona»: Maven y Gradle no tienen lockfile por defecto y una biblioteca puede no versionarlo. Quité check:unit (no demuestra que el lockfile cambió). No hay afirmaciones sobre npm ci ni auditoría que verificar." }
---
# Agregar dependencias con criterio

Propósito: cada dependencia es código de otro que se mantiene para siempre. Agregarla debe
ser una decisión, no un atajo.

## Haz

- Busca primero si el proyecto ya resuelve eso: otra dependencia instalada, un helper
  compartido, la librería estándar.
- Si de verdad hace falta una nueva: que esté mantenida, que sea compatible con las versiones
  del proyecto y que no tenga vulnerabilidades conocidas.
- Instálala con el gestor del proyecto (pnpm, npm, yarn, maven, gradle, pip/poetry/uv) y deja
  el lockfile actualizado en el mismo cambio, si el proyecto lo versiona.
- Fija la versión con el mismo estilo de rangos que usa el proyecto.
- Menciona en tu respuesta qué agregaste y por qué.

## No hagas

- Agregar un paquete para algo de pocas líneas.
- Agregar una segunda librería para lo mismo que ya hace otra (dos clientes HTTP, dos de fechas).
- Subir de versión mayor (en 0.x, también la menor) una dependencia existente sin que te lo pidan.
- Usar la versión «latest» sin revisar compatibilidad.

## Verifica

- El lockfile cambió junto con el manifiesto, y solo en lo necesario.
- El build y los tests pasan con la dependencia nueva.
