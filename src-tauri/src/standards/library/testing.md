---
id: testing
title: Testing
description: Un test es evidencia. Falla cuando se rompe el comportamiento que nombra y sigue en verde cuando solo cambia la implementación.
applies: [all]
origin: hdp
domain: testing
rules:
  - id: "HDP-TEST-001"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No borres, saltes (skip, only, ignore) ni debilites una prueba o un check para que un cambio pase."
    rationale: "La prueba es la evidencia de que el comportamiento se conserva; quitarla para pasar convierte una regresión detectada en una oculta."
    exceptions:
      - { id: "removed-behaviour", when: "la prueba cubre un comportamiento que la petición elimina de forma explícita", requires: "que la petición lo diga y el cambio lo explique" }
    verification: { mode: "static", verifiers: ["policy:TEST-004", "structural:skipped-test", "structural:deleted-test"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Es política de CodeFlow (su única fuente es la política), no una verdad técnica: autoridad invariant pasa a policy; sigue siendo MUST_NOT y solo la relaja una excepción nombrada. Verificadores revisados: skipped-test cubre skip/only/ignore sintácticos, deleted-test el borrado y policy:TEST-004 los archivos protegidos; «debilitar» solo lo ve la revisión (cobertura parcial correcta)." }
    sources:
      - { title: "Política de CodeFlow", kind: "codeflow", claim: "Las pruebas y los checks aprobados no se debilitan para aprobar un cambio.", status: "policy" }
  - id: "HDP-TEST-002"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No afirmes que las pruebas o los checks pasan si no se ejecutaron sobre los archivos actuales: informa qué no se ejecutó y por qué."
    rationale: "Una afirmación sin ejecución no es evidencia; quien lee el resultado decide sobre algo que nadie comprobó."
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Política de CodeFlow (afirmar solo lo ejecutado sobre el candidato actual), no invariante técnica: autoridad pasa a policy, severidad intacta. Sin verificador automatizable (manual), coherente con su cobertura parcial." }
    sources:
      - { title: "Política de CodeFlow", kind: "codeflow", claim: "Solo cuenta como verificado lo que se ejecutó sobre el candidato actual.", status: "policy" }
  - id: "HDP-TEST-003"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No reemplaces una aserción significativa por una trivial (assert true, expect(true).toBe(true)) ni regeneres un snapshot para ocultar un cambio de comportamiento."
    rationale: "Una aserción trivial siempre pasa: la prueba sigue existiendo pero ya no detecta nada."
    applies: { any: ["operation:tests"] }
    verification: { mode: "static", verifiers: ["structural:trivial-assertion"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Política de CodeFlow (una prueba debe poder fallar): autoridad invariant a policy. trivial-assertion solo detecta literales (expect(true).toBe(true), assertTrue(true)); regenerar un snapshot para ocultar un cambio queda en revisión; coverage partial es correcta." }
    sources:
      - { title: "Política de CodeFlow", kind: "codeflow", claim: "Una prueba debe poder fallar cuando se rompe lo que nombra.", status: "policy" }
  - id: "HDP-TEST-004"
    version: "2.0.0"
    severity: "MUST"
    authority: "policy"
    statement: "Conserva los contratos y comportamientos existentes que la petición no pide cambiar; un cambio de comportamiento probado tiene que estar pedido y explicado."
    rationale: "Quien depende de un contrato no ve el cambio hasta que falla; cambiarlo sin pedirlo traslada el costo a otro."
    verification: { mode: "test", verifiers: ["check:unit", "check:integration", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Política de CodeFlow (preservar contratos no pedidos), no una verdad técnica: autoridad invariant a policy, sigue MUST. Los checks unit/integration demuestran que el comportamiento probado se conserva, no el no probado; por eso coverage partial y contextual:review." }
    sources:
      - { title: "Política de CodeFlow", kind: "codeflow", claim: "Los contratos existentes se preservan salvo petición explícita.", status: "policy" }
  - id: "HDP-TEST-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Distingue un fallo del entorno de una regresión: compáralo con el estado base antes de atribuirlo al cambio o al entorno."
    rationale: "Atribuir mal un fallo lleva a corregir lo que no está roto o a ignorar lo que sí."
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Política de CodeFlow: comparar con el estado base antes de atribuir un fallo. Práctica sana y barata; SHOULD/recomendación proporcionado. Manual, sin verificador." }
    sources:
      - { title: "Política de CodeFlow", kind: "codeflow", claim: "Un fallo se atribuye después de compararlo con la base.", status: "policy" }
  - id: "HDP-TEST-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No tomes la cobertura de líneas como prueba de calidad: un test vale si falla cuando se rompe el comportamiento que nombra."
    rationale: "Una cobertura alta se alcanza con pruebas que no afirman nada; lo que importa es qué detectan."
    applies: { any: ["operation:tests"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Artículo de Fowler leído: «high coverage numbers are too easy to reach with low quality testing». Respalda exactamente el claim. SHOULD_NOT/recomendación correcto." }
    sources:
      - { url: "https://martinfowler.com/bliki/TestCoverage.html", title: "Test Coverage (Martin Fowler)", kind: "literature", claim: "Números de cobertura altos son fáciles de alcanzar con pruebas de baja calidad.", status: "verified", reviewed_at: "2026-12-09" }
---
# Testing

Propósito: un test es evidencia. Debe fallar cuando el comportamiento que nombra está roto, y seguir en verde cuando solo cambia la implementación.

## Haz

- Prueba el comportamiento observable a través de la interfaz pública, no la estructura privada.
- Para un defecto: primero escribe el test que lo reproduce y míralo fallar; después corrige.
- Cubre los bordes que decide el código: igual, adyacente, vacío, primero y último, desborde. Un intervalo `[inicio, fin)` necesita el caso adyacente; ahí se decide `<` contra `<=`.
- Incluye casos negativos y de falla: entrada inválida, dato faltante, una dependencia que falla.
- Cuando existan propiedades (simetría, idempotencia, ida y vuelta), compruébalas con entradas generadas y semilla reproducible.
- Mantén los tests deterministas: controla el tiempo, el azar y el orden.
- Ubica los tests donde el proyecto ya los ubica (junto al archivo o en su carpeta de tests) y con su misma convención de nombres.

## No hagas

- Borrar, saltar o debilitar un test para que un cambio pase.
- Verificar mocks que tú mismo configuraste y llamarlo cobertura.
- Agregar un test que no puede fallar.

## Verifica

- Cada criterio de aceptación tiene un test que falla si se incumple.
- Si cambias un operador de borde en el código cambiado, algún test falla.
- La suite requerida pasa sobre los archivos tal como quedaron, no sobre una versión anterior.
