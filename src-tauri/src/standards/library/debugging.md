---
id: debugging
title: Depuración
description: Corregir la causa y no el síntoma. Reproducir, leer la evidencia, acotar, una hipótesis a la vez y dejar el test de regresión.
applies: [all]
origin: hdp
domain: engineering.debugging
rules:
  - id: "HDP-DEBUG-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Reproduce la falla (un comando o test que falle) antes de corregirla; si no puedes reproducirla, dilo en lugar de parchar a ciegas."
    rationale: "Un cambio sin reproducción es una apuesta, y si pasa puede esconder el defecto."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    related: ["HDP-TEST-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: reproducir antes de corregir; basta un comando que falle (un error de compilación ya lo es), así que no es pesado. MUST/convención aceptable; un repositorio puede sobrescribirlo. Sin fuente externa." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Reproducir antes de corregir.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-DEBUG-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No silencies el síntoma (capturar y ocultar el error, relajar la aserción, saltar el test) en lugar de corregir la causa en el lugar donde se toma la decisión equivocada."
    rationale: "Ocultar el síntoma deja el defecto vivo y lo vuelve más difícil de encontrar."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    related: ["HDP-ERR-001"]
    verification: { mode: "static", verifiers: ["structural:empty-catch", "structural:skipped-test", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: corregir la causa, no el síntoma. empty-catch y skipped-test detectan solo formas sintácticas del síntoma (catch vacío, test saltado); relajar una aserción lo ve la revisión. Duplica en parte HDP-ERR-001 y HDP-TEST-001 (ya relacionadas); no hay conflicto." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Corregir la causa, no el síntoma.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-DEBUG-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Lee la evidencia completa (error, stack, aserción y valores) y acota el problema con una hipótesis a la vez, comprobando solo lo que esa hipótesis predice."
    rationale: "Cambiar varias cosas a la vez impide saber cuál arregló o rompió algo."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Método de depuración por hipótesis; práctica estándar sin fuente primaria. SHOULD correcto: es guía de método, no verificable con herramientas." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Método de depuración por hipótesis.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-DEBUG-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Deja el test que reproduce la falla como test de regresión: debe fallar antes del arreglo y pasar después."
    rationale: "Garantiza que el defecto no vuelva y demuestra que el arreglo atacó la causa."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    related: ["HDP-TEST-001", "HDP-JTEST-008"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: el test de regresión debe fallar antes y pasar después. check:unit solo demuestra que pasa después; el fallo previo lo ve la revisión. Mismo principio que HDP-JTEST-008 (relación añadida)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Test de regresión.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-DEBUG-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Si el mismo error persiste tras dos arreglos distintos, vuelve a leer la evidencia en lugar de probar una tercera variación."
    rationale: "Dos fallos seguidos suelen indicar que el modelo del problema está mal; el umbral de dos es una heurística, no una ley."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Heurística de CodeFlow (umbral de dos intentos), no verdad técnica: suavicé la justificación («suelen indicar»). SHOULD/convención es el nivel correcto; no se verifica con herramientas." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cuándo parar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-DEBUG-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No amplíes el alcance tocando archivos fuera de lo pedido para arreglar la falla sin decirlo, ni reportes como «pasó» un verificador que no estaba disponible: repórtalo como no verificado."
    rationale: "Ampliar el alcance en silencio o dar por bueno lo no verificado engaña sobre el estado real."
    applies: { any: ["operation:error-handling", "operation:tests"] }
    verification: { mode: "contextual", verifiers: ["policy:SCOPE-001", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: honestidad sobre alcance y verificación. policy:SCOPE-001 detecta archivos fuera de alcance (con o sin avisar); «no reportar como pasó lo no verificado» es la misma idea que HDP-TEST-002 y solo la revisión la comprueba. SHOULD_NOT razonable." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Honestidad sobre el alcance y la verificación.", status: "policy", reviewed_at: "2026-12-09" }
---
# Depuración

Propósito: corregir la causa, no el síntoma. Un cambio hecho sin entender la falla es una apuesta, y una apuesta que pasa esconde el defecto.

## Método

1. **Reproduce.** Consigue un comando o test que falle. Si no puedes reproducirlo, dilo; no parches a ciegas.
2. **Lee la evidencia.** El error completo, el stack, la aserción que falla y sus valores. Si la falla está en las herramientas y no en el código, arregla primero el entorno.
3. **Acota.** Divide el espacio a la mitad: último estado bueno, entrada mínima que falla, el componente que cambia el resultado.
4. **Una hipótesis.** Di qué esperas observar si es cierta. Comprueba eso, y solo eso.
5. **Corrige la causa** en el lugar donde se toma la decisión equivocada, y deja el test que la reproduce como test de regresión.

## Cuándo parar

- El mismo error después de dos arreglos distintos: tu modelo del problema está mal. Vuelve al paso 2 en vez de probar una tercera variación.
- El arreglo necesita tocar archivos fuera de lo pedido: dilo, no amplíes el alcance por tu cuenta.
- Un verificador no está disponible: eso no es un «pasó». Repórtalo como no verificado.

## Verifica

- El test que reproduce falla antes del arreglo y pasa después.
- Ningún otro check requerido empeoró.
