---
id: project-structure
title: Dónde va cada archivo
description: Antes de crear un archivo o carpeta, ubicar dónde vive lo equivalente en este repositorio y seguir esa estructura y esos nombres. Nada de carpetas nuevas por iniciativa propia.
applies: [all]
origin: codeflow
domain: engineering.structure
rules:
  - id: "HDP-STRUCT-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Crea cada archivo nuevo junto a sus pares (el equivalente más cercano que ya existe), con la misma convención de nombre y forma de exportar; si hay plantillas o generadores del repositorio, úsalos."
    rationale: "Un archivo en el lugar equivocado es deuda: el siguiente lo copia y se pierde la estructura."
    exceptions:
      - { id: "no-peer", when: "no hay ningún par donde ubicarlo", requires: "explicar en la respuesta por qué se eligió ese lugar" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Archivos nuevos junto a sus pares.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow (MUST de convención: el repositorio puede sobrescribirla). Quité policy:SCOPE-001: solo comprueba que los cambios caigan en repos y rutas que la tarea puede tocar, no que un archivo nuevo esté junto a sus pares. La excepción no-peer evita forzar un lugar inexistente." }
  - id: "HDP-STRUCT-002"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No crees una carpeta de primer nivel nueva (helpers/, new/, temp/, v2/) ni dupliques una estructura existente con otro nombre (service/ junto a services/) sin que te lo pidan."
    rationale: "Las carpetas por iniciativa propia fragmentan el repositorio."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin carpetas nuevas por iniciativa propia.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: sin carpetas de primer nivel por iniciativa propia. «Sin que te lo pidan» ya cubre un módulo nuevo pedido por la tarea. SCOPE-001 detecta rutas fuera de lo permitido, no el nombre de la carpeta: cobertura parcial." }
  - id: "HDP-STRUCT-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Pon el código de una funcionalidad dentro del módulo o feature al que pertenece y los tests donde el proyecto ya los pone; usa carpetas compartidas solo para lo que usan varios módulos."
    rationale: "Mantiene cohesión por funcionalidad y evita cajones genéricos."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Código por módulo, tests donde ya viven.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: cohesión por funcionalidad y carpetas compartidas solo para lo realmente compartido. Coherente con STRUCT-001 y LAYER-005. Sin afirmación técnica que verificar." }
  - id: "HDP-STRUCT-004"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No crees un archivo genérico (utils.ts, helpers.py, common.java) para una sola función ni dejes borradores, scripts sueltos o salidas en la raíz del repositorio."
    rationale: "Los cajones genéricos y los restos en la raíz acumulan desorden."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin archivos genéricos ni restos en la raíz.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: sin archivos genéricos para una sola función ni restos en la raíz. Compatible con STRUCT-003 (permite carpetas compartidas para lo que usan varios módulos). Evitar los cajones genéricos es juicio, de ahí SHOULD_NOT." }
  - id: "HDP-STRUCT-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No muevas ni renombres archivos existentes para «ordenar» si la tarea no lo pide; si algo no calza en ninguna parte, pregunta o explícalo antes de inventar un lugar."
    rationale: "Mover archivos ajenos a la tarea ensucia el diff y rompe referencias."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-CLEAN-002", "HDP-CLEAN-003"]
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin reorganizaciones no pedidas.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: no mover ni renombrar archivos que la tarea no pide; ensucia el diff y rompe referencias. SCOPE-001 sí detecta archivos fuera de lo permitido, así que su verificador es pertinente aquí. Relacionada con CLEAN-002/003." }
---
# Dónde va cada archivo

Propósito: que el repositorio siga teniendo una sola forma. Un archivo en el lugar equivocado
es deuda aunque el código esté bien: el siguiente lo copia, y la estructura se pierde.

## Antes de crear un archivo

1. Busca el equivalente más cercano que ya existe: otro controlador, otro servicio, otro
   componente, otro test del mismo tipo. La estructura detectada del repositorio (en tus
   instrucciones) dice dónde vive cada tipo de archivo.
2. Créalo al lado de sus pares, con la misma convención de nombre (sufijo, mayúsculas,
   guiones) y la misma forma de exportar.
3. Si el repositorio tiene plantillas (`.vscode/__templates__/`, generadores, `nest g`,
   skills del repo), úsalas en vez de escribir la forma a mano.

## Haz

- Pon el código de una funcionalidad dentro del módulo o feature al que pertenece, no en
  una carpeta genérica.
- Pon los tests donde el proyecto ya los pone: junto al archivo (`*.spec.ts`) o en su
  carpeta de tests con la misma ruta relativa.
- Reutiliza las carpetas compartidas que ya existen (`shared`, `common`, `libs`, `utils`)
  solo para lo que de verdad usan varios módulos.
- Si algo no calza en ninguna parte, pregunta o explícalo en tu respuesta antes de inventar
  un lugar.

## No hagas

- Crear una carpeta de primer nivel nueva (`helpers/`, `new/`, `temp/`, `v2/`) sin que te lo pidan.
- Crear un archivo «genérico» (`utils.ts`, `helpers.py`, `common.java`) para una sola función.
- Duplicar una estructura existente con otro nombre (`service/` al lado de `services/`).
- Dejar archivos de prueba, borradores, scripts sueltos o salidas en la raíz del repositorio.
- Mover o renombrar archivos existentes para «ordenar» si la tarea no lo pide.

## Verifica

- Cada archivo nuevo está en una carpeta donde ya viven archivos del mismo tipo, o la
  respuesta explica por qué no.
- No aparecen carpetas nuevas en la raíz ni archivos sueltos fuera de su módulo.
- `standards_review` no reporta archivos fuera de la estructura.
