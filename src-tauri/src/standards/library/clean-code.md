---
id: clean-code
title: Código limpio
description: Código fácil de leer y seguro de modificar. Nombres del dominio, unidades pequeñas y cohesivas, dependencias explícitas y nada de código muerto.
applies: [all]
origin: hdp
domain: engineering.clean-code
rules:
  - id: "HDP-CLEAN-001"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Nombra funciones, variables y tipos por su significado en el dominio, no por cómo están construidos, y mantén cada función en un solo nivel de abstracción."
    rationale: "El código se lee muchas más veces de las que se escribe; nombres de dominio y un nivel de abstracción hacen que el cambio se entienda de arriba abajo."
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Nombres del dominio y un nivel de abstracción por función.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow (nombres de dominio, un nivel de abstracción). Quité check:lint: un linter no sabe qué significa un nombre en el dominio ni mide niveles de abstracción; solo una lectura lo decide. Sin afirmación técnica externa. Sin applies propio: rige para todo el estándar." }
  - id: "HDP-CLEAN-002"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Borra el código que tu cambio deja inalcanzable en lugar de dejarlo comentado, y no reformatees ni renombres lo que la tarea no necesita."
    rationale: "El código muerto confunde y se pudre; los cambios ajenos a la tarea ocultan lo que de verdad cambió."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-CLEAN-003", "HDP-STRUCT-005"]
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin código muerto ni limpieza no relacionada.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: sin código muerto ni limpieza ajena a la tarea. Solapa en su segunda mitad con HDP-CLEAN-003 y HDP-STRUCT-005 (cambios fuera de alcance); lo relacioné sin fusionar. SCOPE-001 solo ve rutas fuera del permitido, por eso la cobertura es parcial. Borrar solo lo que TU cambio dejó inalcanzable evita borrar lo ajeno." }
  - id: "HDP-CLEAN-003"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No mezcles en el mismo cambio un cambio de comportamiento con una limpieza no relacionada."
    rationale: "Mezclarlos dificulta revisar, probar y revertir cada uno por separado."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-CLEAN-002"]
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un cambio, un propósito.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: un cambio, un propósito, para poder revisar y revertir por separado. Sensata y de bajo coste." }
  - id: "HDP-CLEAN-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Mantén una regla en un solo lugar: elimina la duplicación de conocimiento, pero no unifiques bloques parecidos que codifican reglas distintas."
    rationale: "Una regla duplicada se corrige en un sitio y queda mal en el otro; unir reglas distintas las acopla sin motivo."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "DRY entendido como conocimiento, no como texto.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "DRY entendido como conocimiento y no como texto: correcto y matizado (no unificar bloques parecidos con reglas distintas, lo que evita la abstracción prematura). Convención de CodeFlow sin afirmación técnica que verificar." }
  - id: "HDP-CLEAN-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Haz visibles en la firma los efectos secundarios y las dependencias, sin estado global oculto; con más de tres parámetros relacionados, pásalos como un objeto con nombre."
    rationale: "Las dependencias ocultas impiden probar y razonar sobre una función de forma aislada."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Dependencias y efectos explícitos en la firma.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: dependencias explícitas y objeto con nombre con más de tres parámetros relacionados. El umbral de tres es una regla práctica, no un invariante; por eso SHOULD/convention y solo para parámetros relacionados." }
  - id: "HDP-CLEAN-006"
    version: "1.1.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No agregues una capa, factory, interfaz con una sola implementación y sin un límite que proteger (I/O, otro módulo) u opción «por si se necesita después», ni dividas una función solo por ser larga."
    rationale: "La indirección sin un problema presente cuesta lectura y mantenimiento sin dar nada a cambio."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-PATTERN-001", "HDP-SOLID-002", "HDP-SOLID-006"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sin generalidad especulativa.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow contra la generalidad especulativa. Conflicto que corregí: prohibía toda interfaz de una sola implementación, pero HDP-LAYER-001, HDP-SOLID-005/006 y el Adapter de HDP-PATTERN admiten una abstracción cuando protege un límite. Añadí ese matiz. Es una de cuatro reglas casi iguales (PATTERN-001, SOLID-002, SOLID-006): relacionadas, no fusionadas." }
  - id: "HDP-CLEAN-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Da nombre en una constante, cerca de donde se usa, a los números o textos mágicos repetidos; en comentarios explica el porqué, no lo que el código ya dice."
    rationale: "Una constante con nombre se cambia en un lugar y documenta la intención; un comentario redundante se desactualiza."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Constantes con nombre y comentarios que explican el porqué.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: constantes con nombre para valores mágicos repetidos y comentarios que explican el porqué. Sensata; «repetidos» evita exigirla para cada literal." }
---
# Código limpio

Propósito: que quien lea el cambio después lo entienda y pueda modificarlo sin miedo.
Aplícalo al código que tocas. No reformatees ni renombres lo que la tarea no necesita.

## Haz

- Nombra las cosas por lo que significan en el dominio, no por cómo están construidas.
- Mantén cada función en un solo nivel de abstracción. Divídela cuando mezcla la política con el detalle.
- Haz visibles en la firma los efectos secundarios y las dependencias. Nada de estado global oculto.
- Borra el código que el cambio deja inalcanzable. No lo dejes comentado.
- Elimina la duplicación de *conocimiento*: una regla, un lugar. Dos bloques parecidos que codifican reglas distintas no son duplicación.
- Maneja los errores donde haya contexto suficiente para actuar. Nunca te tragues uno en silencio.
- Funciones con más de tres parámetros relacionados: pásalos como un objeto con nombre.

## No hagas

- Dividir una función solo porque es larga, ni agregar una interfaz que nadie más implementa y que no protege un límite.
- Agregar una capa, factory u opción «por si se necesita después».
- Escribir un comentario que repite el código. Explica el porqué, o una restricción que el código no puede mostrar.
- Mezclar un cambio de comportamiento con limpieza no relacionada en el mismo cambio.
- Números o textos mágicos repetidos: dales nombre en una constante cerca de donde se usan.

## Verifica

- El cambio se lee de arriba hacia abajo sin saltar de un lado a otro para entenderlo.
- Los checks de complejidad y duplicación del proyecto pasan en el código cambiado.
- El comportamiento no cambia donde no debía cambiar: los tests existentes siguen pasando.
