---
id: api-design
title: Diseño de APIs HTTP
description: Contratos estables y predecibles. Recursos y verbos correctos, códigos de estado coherentes, DTOs validados, errores uniformes y cambios compatibles.
applies: [all]
origin: codeflow
domain: api.design
rules:
  - id: "HDP-API-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Comprueba la autorización de cada endpoint en el servidor (sesión y permiso sobre el recurso); nunca confíes en que el cliente oculte o bloquee la acción. Responde 401 sin sesión y 403 sin permiso (404 si hay que ocultar que el recurso existe)."
    rationale: "Un control solo en el cliente se evade llamando directamente a la API; el servidor es el único lugar confiable."
    applies: { any: ["operation:http-handler"] }
    exceptions:
      - { id: "public-endpoint", when: "el endpoint es público por diseño (login, salud, documentación pública)", requires: "indicar en la respuesta que el endpoint es público a propósito" }
    related: ["HDP-SEC-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html", title: "Authorization Cheat Sheet (OWASP)", kind: "standard", claim: "Las comprobaciones de acceso se hacen en el servidor y en cada petición; nunca se debe confiar en controles del cliente.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "401 indica que faltan credenciales válidas (§15.5.2); 403 que el servidor entiende la petición y la rechaza, y puede responder 404 para ocultar que el recurso existe (§15.5.4).", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La API responde 401 sin sesión y 403 sin permiso.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí OWASP Authorization Cheat Sheet (control en servidor, en cada petición, sin confiar en el cliente) y RFC 9110 §15.5.2/§15.5.4. El invariante es la comprobación en servidor; el mapeo 401/403 es convención de CodeFlow. Añadí 404 para ocultar existencia (§15.5.4) y excepción para endpoints públicos por diseño. Corregí related: HDP-SEC-001 es inyección SQL, la regla afín es HDP-SEC-003 (misma obligación, aquí aplicada al endpoint)." }
  - id: "HDP-API-002"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa cada método HTTP según su semántica (RFC 9110): GET sin cambios de estado pedidos por el cliente, POST para procesar, PUT para crear o reemplazar (idempotente), PATCH para cambios parciales, DELETE para retirar (idempotente: repetirlo deja el mismo efecto buscado aunque la respuesta cambie, p. ej. 404). Sigue las rutas y nombres que la API ya tiene."
    rationale: "Los clientes, cachés y reintentos automáticos asumen esa semántica; romperla produce efectos duplicados o respuestas cacheadas erróneas."
    applies: { any: ["operation:http-handler"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "Seguro: el cliente no pide ni espera cambio de estado (§9.2.1). Idempotente: el efecto buscado en el servidor de varias peticiones idénticas es el de una sola, aunque la respuesta pueda diferir; PUT y DELETE lo son (§9.2.2). PUT crea o reemplaza (§9.3.4); DELETE retira la asociación del recurso y responde 200/202/204 (§9.3.5).", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí RFC 9110 §9.2.1, §9.2.2, §9.3.4 y §9.3.5. El texto no confundía idempotencia con respuesta, pero no decía que DELETE es idempotente ni que PUT también crea: lo añadí con la precisión de §9.2.2 (idempotente = mismo efecto buscado en el servidor, la respuesta puede diferir; segundo DELETE puede dar 404). No afirmo que PATCH sea idempotente (no lo es por definición)." }
  - id: "HDP-API-003"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Responde con códigos de estado coherentes (200/201/204, 400, 401, 403, 404, 409, 422, 5xx) y con la forma de error uniforme que el proyecto ya usa. No respondas 200 con un cuerpo que dice «error»."
    rationale: "Quien consume la API decide por el código; un error con 200 rompe reintentos, monitoreo y manejo en el cliente."
    applies: { any: ["operation:http-handler"] }
    exceptions:
      - { id: "protocol-errors-in-body", when: "el protocolo del endpoint define los errores en el cuerpo (p. ej. JSON-RPC, GraphQL) y el proyecto lo usa así", requires: "seguir la convención del protocolo y dejarlo indicado en la respuesta" }
    related: ["HDP-ERR-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "La clase 2xx indica que la petición se recibió, entendió y aceptó con éxito (§15.3); 422 es sintaxis correcta pero instrucciones que no se pueden procesar (§15.5.21); 401, 403 y 404 en §15.5.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Forma de error uniforme del proyecto.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí RFC 9110 §15.3 (2xx = éxito), §15.5.2, §15.5.4 y §15.5.21 (422 Unprocessable Content). La lista de códigos es correcta. «Nunca 200 con error» es convención de CodeFlow (el RFC no lo prohíbe con esas palabras, pero 2xx significa éxito): por eso SHOULD/convention, ahora sin «Nunca» y con excepción para protocolos que llevan el error en el cuerpo." }
  - id: "HDP-API-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Valida el cuerpo, los parámetros y la query con DTOs o esquemas declarados, y pagina las listas que pueden crecer."
    rationale: "Un contrato declarado hace explícito qué se acepta, y una lista sin paginar crece hasta degradar el servicio."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-SEC-004", "HDP-NEST-002"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los DTOs validados y la paginación son práctica base de la librería de estándares.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow (contrato declarado y listas paginadas). Quité check:typecheck: los tipos se borran en ejecución y no demuestran validación del cuerpo ni paginación (ver HDP-TS-002); solo una lectura lo decide. Relacionada con HDP-SEC-004 (validar en servidor, invariante) y HDP-NEST-002 (versión NestJS)." }
  - id: "HDP-API-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No devuelvas entidades de la base de datos tal cual: usa DTOs de respuesta que expongan solo los campos del contrato."
    rationale: "La entidad filtra campos internos y acopla el contrato público al esquema de datos, de modo que un cambio de tabla rompe a los clientes."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-LAYER-006", "HDP-NEST-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "No exponer entidades de base de datos en la API.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow, sensata: la entidad acopla el contrato público al esquema de datos y puede filtrar campos internos. Redundante con HDP-LAYER-006 y HDP-NEST-003 (misma obligación, otro punto de entrada); los relacioné sin fusionar porque aplican a stacks distintos." }
  - id: "HDP-API-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No cambies el nombre ni el tipo de un campo existente, ni lo quites, sin versionar o coordinar con los consumidores. Prefiere cambios aditivos."
    rationale: "Los consumidores existentes dependen del contrato publicado; un cambio incompatible los rompe sin aviso."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-APIEVO-001", "HDP-APIEVO-002"]
    exceptions:
      - { id: "coordinated-change", when: "el cambio se versiona o se acuerda con los consumidores", requires: "que el cambio y la coordinación queden indicados en la respuesta" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cambios compatibles hacia atrás en el contrato.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: contrato publicado = no romper consumidores. Solapa con HDP-APIEVO-001/002 (versión detallada, MUST_NOT sobre contratos compartidos); aquí queda SHOULD_NOT porque el cambio coordinado es legítimo y la excepción lo recoge. Sin conflicto real: APIEVO es la regla específica y esta la general del endpoint." }
  - id: "HDP-API-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Cubre con un test del endpoint el caso feliz, la entrada inválida y el permiso denegado, y actualiza el contrato (OpenAPI, tipos compartidos) cuando el endpoint cambie."
    rationale: "Esos tres casos son los que más fallan y el contrato desactualizado engaña a quien consume la API."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-TEST-001"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Verificación de endpoints: feliz, inválido y permiso denegado.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: feliz, entrada inválida y permiso denegado, y contrato actualizado. check:unit demuestra que los tests pasan, no que existan los tres casos; por eso cobertura parcial. La relación con HDP-TEST-001 es débil (aquella prohíbe borrar tests) pero inocua." }
---
# Diseño de APIs HTTP

Propósito: que quien consume la API la entienda sin leer el código y que un cambio no rompa
a los clientes existentes.

## Haz

- Sigue las convenciones de rutas, nombres y versión que la API ya tiene.
- Para un método seguro como `GET`, evita mutaciones solicitadas por el cliente. `POST` procesa una representación según el recurso. `PUT` crea o reemplaza el recurso de la URI indicada. `PATCH` aplica cambios parciales según el formato acordado. `DELETE` retira la asociación con el recurso. `PUT` y `DELETE` son idempotentes: se iguala el efecto buscado en el servidor, no la respuesta (un segundo `DELETE` puede dar 404 y sigue siendo idempotente; RFC 9110 §9.2.2).
- Responde con códigos coherentes: 200/201/204 éxito, 400 entrada inválida, 401 sin sesión,
  403 sin permiso (404 si se oculta que existe), 404 no existe, 409 conflicto, 422 regla de negocio, 5xx falla nuestra.
- Valida el cuerpo, los parámetros y la query con DTOs o esquemas declarados.
- Devuelve errores con la forma uniforme que el proyecto ya usa.
- Pagina las listas que pueden crecer.
- Documenta el endpoint (OpenAPI/Swagger) si el proyecto lo hace.

## No hagas

- Cambiar el nombre o el tipo de un campo existente, ni quitarlo, sin versionar o coordinar
  con los consumidores.
- Devolver entidades de la base de datos tal cual.
- Responder 200 con un cuerpo que dice «error».

## Verifica

- Un test del endpoint cubre el caso feliz, la entrada inválida y el permiso denegado.
- El contrato (OpenAPI, tipos compartidos) refleja el cambio.
