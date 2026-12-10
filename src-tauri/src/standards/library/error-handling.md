---
id: error-handling
title: Manejo de errores
description: Fallar de forma explícita y en el lugar correcto. Errores tipados del dominio, sin catch vacíos, mensajes útiles y sin filtrar detalles internos al cliente.
applies: [all]
origin: codeflow
domain: engineering.errors
rules:
  - id: "HDP-ERR-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No silencies errores: ni catch vacío, ni error ignorado, ni un fallback que oculte la causa. Manéjalo, propágalo con contexto o haz explícito en el código por qué descartarlo es seguro."
    rationale: "Un error silenciado convierte un fallo detectable en un estado incorrecto que aparece lejos de su causa."
    exceptions:
      - { id: "best-effort-cleanup", when: "una limpieza de mejor esfuerzo cuyo fallo no cambia el resultado (borrar un temporal)", requires: "que el descarte sea explícito y con un nombre que lo diga" }
    verification: { mode: "static", verifiers: ["structural:empty-catch", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "CWE-390 releído: «detects a specific error, but takes no actions to handle the error». Respalda la regla; la excepción best-effort-cleanup es razonable y explícita. empty-catch detecta catch vacío en una línea y except: pass; fallbacks que ocultan la causa solo los ve la revisión (coverage partial). Sin cambios." }
    sources:
      - { url: "https://cwe.mitre.org/data/definitions/390.html", title: "CWE-390: Detection of Error Condition Without Action", kind: "standard", claim: "El producto detecta un error específico pero no hace nada para manejarlo.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-ERR-002"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Al envolver o relanzar un error, conserva la causa original (cause, source, inner exception)."
    rationale: "La causa original es la evidencia para diagnosticar; un error nuevo sin ella obliga a reproducir el fallo."
    applies: { any: ["operation:error-handling"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "MDN (cause, Baseline desde sept. 2021; ES2022) y doc de std::error::Error::source leídas: respaldan el claim. Java (Throwable cause), C# (InnerException) y Python (raise from) no se citan pero el concepto es el mismo. SHOULD/recomendación proporcionado. Añadí una nota de versión en el cuerpo." }
    sources:
      - { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error/cause", title: "Error: cause (MDN)", kind: "official", claim: "cause conserva el error original al relanzar uno más específico.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://doc.rust-lang.org/std/error/trait.Error.html", title: "std::error::Error", kind: "official", claim: "source devuelve el error de nivel inferior que lo causó.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-ERR-003"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No devuelvas a clientes externos detalles internos de un error (stack traces, SQL, rutas, mensajes de dependencias): responde un mensaje genérico con un identificador y registra el detalle en el servidor."
    rationale: "Los detalles internos orientan un ataque y exponen datos; el identificador permite encontrar el detalle sin publicarlo."
    applies: { any: ["operation:http-handler"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP Error Handling y CWE-209 leídos: respuesta genérica al cliente y detalle en el servidor. OWASP no trata aquí qué NO registrar (remite al Logging Cheat Sheet): eso no lo cubre esta regla. Sin cambios; applies http-handler es adecuado." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Error_Handling_Cheat_Sheet.html", title: "Error Handling Cheat Sheet", kind: "standard", claim: "Al cliente una respuesta genérica; el detalle se registra en el servidor.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://cwe.mitre.org/data/definitions/209.html", title: "CWE-209: Error Message Containing Sensitive Information", kind: "standard", claim: "Mensajes de error que contienen información sensible.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-ERR-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Libera en todos los caminos, incluido el de error, los recursos que adquieres (archivos, conexiones, locks, transacciones) con el mecanismo del lenguaje: finally, using, with, RAII."
    rationale: "Un recurso que solo se libera en el camino feliz se agota en producción con el primer error repetido."
    applies: { any: ["operation:resource-management"] }
    exceptions:
      - { id: "ownership-transferred", when: "el recurso se devuelve o se entrega a otro dueño, o vive tanto como el proceso (pool, singleton)", requires: "que el nuevo dueño sea explícito y libere en sus caminos" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "CWE-404 releído: no liberar o liberar mal un recurso antes de reutilizarlo. Respalda la regla. Añadí excepción ownership-transferred: una fábrica que devuelve una conexión o un singleton de proceso no debe cerrarse en ese método y la regla daba falso positivo. Sigue MUST invariante." }
    sources:
      - { url: "https://cwe.mitre.org/data/definitions/404.html", title: "CWE-404: Improper Resource Shutdown or Release", kind: "standard", claim: "No liberar o cerrar correctamente un recurso.", status: "verified", reviewed_at: "2026-12-09" }
---
# Manejo de errores

Propósito: que un error se vea, se entienda y se maneje donde hay contexto para decidir. Un
error tragado es un dato corrupto más adelante.

## Haz

- Valida la entrada en el borde y rechaza lo inválido con un error claro (qué campo, por qué).
- Usa los errores o excepciones que el proyecto ya define (excepciones HTTP del framework,
  errores de dominio propios). Si falta uno, créalo junto a los existentes.
- Maneja el error donde se puede decidir algo: reintentar, usar un valor por defecto
  documentado o traducirlo a una respuesta. Si no, déjalo subir.
- Conserva la causa al envolver un error (`cause`, `throw new X(..., { cause })`, encadenar la excepción). La opción `cause` de `Error` es ES2022 (navegadores desde sept. 2021).
- Registra con el logger del proyecto, con contexto (ids, operación), una sola vez por error.
- Libera recursos en `finally`, `using`, `try-with-resources` o equivalente.

## No hagas

- `catch` vacío, o que solo hace log y continúa con un estado que ya está mal.
- Devolver `null` o `-1` para indicar un error cuando el lenguaje tiene excepciones o tipos resultado.
- Exponer stack traces, SQL o detalles internos en la respuesta al cliente.
- Usar excepciones para el flujo normal del programa.
- `console.log`/`print` para errores cuando el proyecto tiene un logger.

## Verifica

- Hay un test para el camino de error: la entrada inválida, la dependencia que falla.
- El mensaje de error dice qué pasó y qué hacer, sin filtrar datos sensibles.
