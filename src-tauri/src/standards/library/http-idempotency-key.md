---
id: http-idempotency-key
title: Idempotency-Key en operaciones HTTP no idempotentes
description: Hace seguro reintentar un POST guardando huella de la petición y respuesta por clave, con duplicado en vuelo y expiración.
applies: [all]
files: ["*.ts", "*.js", "*.cjs", "*.py", "*.java", "*.go", "*.rs", "*.sql"]
origin: codeflow
unit:
  domain: distributed-systems.http
  version: "1.1.0"
  signals:
    - [Idempotency-Key, idempotency key, clave de idempotencia, header idempotente, POST, PATCH, endpoint, API, pago, payment, charge, cobro, crear pedido]
    - [reintento, retry, retries, doble cobro, double charge, duplicate request, petición duplicada, timeout del cliente, replay, "409", "422", mismo request dos veces, "cobrado dos veces", "charged twice", "el cliente reintenta el POST", "retry after timeout", "respuesta repetida", "pagar dos veces"]
  invariant: Una clave identifica una única petición lógica. Se reclama con inserción única antes del efecto y guarda huella (hash del cuerpo crudo), estado y respuesta, con alcance por cliente (decisión de diseño aquí; el borrador solo lo sugiere como mitigación). Misma clave con otra huella no ejecuta (422, SHOULD del borrador); misma clave en vuelo no ejecuta (409, SHOULD); completada reproduce la respuesta guardada sin repetir el efecto. Falta de clave en una operación que la exige es 400 (SHOULD). La clave expira con una política de retención, mayor que la ventana de reintento del cliente (el borrador recomienda publicarla).
  related: [distributed-idempotent-consumer, node-retry-deadline, api-design]
  verification: [replay-same-response, same-key-other-payload, in-flight-duplicate, missing-key, key-scoped-per-client]
  reference_query: idempotency key header POST retry
  sources: ["https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", "https://www.rfc-editor.org/rfc/rfc9110.html", "https://www.rfc-editor.org/rfc/rfc9651.html", "https://www.sqlite.org/lang_upsert.html", "https://www.postgresql.org/docs/18/sql-insert.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-IDEMK-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Reclama la clave con una inserción única sobre (cliente, clave) antes de ejecutar el efecto, y ejecútalo solo si esa inserción creó la fila; no compruebes la existencia antes de insertar."
    rationale: "Con comprobar y luego insertar, dos reintentos simultáneos ejecutan ambos el efecto. La restricción única deja pasar a uno solo; el otro recibe 409."
    applies: { any: ["signals", "operation:http-handler", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leído PostgreSQL 18 (comprobaciones de índices únicos): el segundo insertor espera al primero y la restricción arbitra la carrera. El borrador IETF no prescribe el mecanismo; es una decisión de implementación, no de la especificación. Equivalente comprobado con Node 26.13 + node:sqlite: consulta previa da balance 20; ON CONFLICT DO NOTHING da 10. Añadida la fuente de PostgreSQL." }
    sources:
      - { url: "https://www.postgresql.org/docs/18/index-unique-checks.html", title: "PostgreSQL 18: comprobaciones de índices únicos", kind: "official", claim: "Si una fila en conflicto la insertó una transacción aún sin confirmar, el segundo insertor espera a que termine: si hace rollback no hay conflicto; si confirma, hay violación de unicidad.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-IDEMK-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "policy"
    statement: "Dale a la clave alcance por cliente: la unicidad y las lecturas son sobre (cliente, clave), nunca una clave global."
    rationale: "Con una clave global un cliente podría leer la respuesta guardada de otro. El borrador deja la unicidad al recurso y solo sugiere combinar la clave con atributos del cliente; aquí es decisión de diseño obligatoria."
    applies: { any: ["signals", "operation:http-handler"] }
    exceptions:
      - { id: "cliente-unico", when: "la API tiene un único cliente posible (p. ej. un servicio interno con un solo llamador) o la clave ya incluye de forma verificable la identidad del cliente", requires: "documentar que la unicidad es global y por qué no hay otro cliente" }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Leído el borrador IETF (rev. 09): la unicidad la define el recurso y combinar la clave con atributos del cliente solo se sugiere con MAY (seguridad). Exigir (cliente, clave) es política de CodeFlow, no mandato del borrador: queda MUST/policy con el rationale que lo dice, pero se añade excepción para API de un solo cliente, donde el alcance por cliente es vacío." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", claim: "La seguridad del borrador sugiere (con MAY) combinar la clave del cliente con atributos propios del cliente; la unicidad la define el recurso.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMK-003"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Guarda una huella de la petición (p. ej. SHA-256 del cuerpo crudo más método y ruta); si llega la misma clave con otra huella, no ejecutes el efecto y responde 422."
    rationale: "Sin huella, una clave reutilizada con otro cuerpo se trataría como duplicado y el cliente recibiría el recibo de otra operación (cree cobrar 200 y recibe el de 100). El borrador exige al cliente no reutilizar la clave con otro payload (MUST NOT), pero la huella es MAY y el 422 SHOULD: es defensa del servidor, no obligación. Hashear el cuerpo crudo evita depender del reparseo del JSON."
    applies: { any: ["signals", "operation:http-handler"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Leído el borrador rev. 09: huella MAY, 422 SHOULD, y solo la regla del cliente (no reutilizar la clave) es MUST NOT. La regla era MUST/invariant e imponía como obligatorio lo que el borrador permite; pasa a SHOULD/recommendation. Sigue siendo muy recomendable donde un recibo equivocado cuesta dinero (comprobado: el contraejemplo devuelve el recibo de 100 a quien pidió 200)." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", claim: "Rev. 09, secc. 2.2: la clave MUST NOT reutilizarse con otro payload; secc. 2.4: calcular una huella es MAY (y SHOULD documentarla si se hace); secc. 2.7: responder 422 ante payload distinto es SHOULD.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-IDEMK-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si la clave está en vuelo, no repitas el efecto y responde 409 (o espera a que termine y reproduce); si ya está completada, reproduce el estado y el cuerpo guardados sin repetir el efecto."
    rationale: "El reintento de un cliente que perdió la respuesta no debe repetir el cobro ni obtener un resultado distinto. No ejecutar dos veces lo garantiza HDP-IDEMK-001; aquí se trata la respuesta: el borrador pide (SHOULD) 409 en vuelo y una respuesta coherente con la petición ya completada."
    applies: { any: ["signals", "operation:http-handler"] }
    related: ["HDP-IDEMK-001"]
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Leído el borrador rev. 09: tanto el 409 en vuelo como la respuesta repetida son SHOULD, no MUST; y la propia guía admite esperar en vez de 409 (Alternativas). El invariante real (no ejecutar dos veces) ya vive en HDP-IDEMK-001 y se enlaza con related. Pasa de MUST/invariant a SHOULD/recommendation." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", claim: "Rev. 09, secc. 2.6 y 2.7: ante un reintento mientras la original sigue en proceso el recurso SHOULD responder 409; tras completarse, SHOULD responder de forma coherente con la petición completada.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-IDEMK-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Cuando la operación exige la clave y la petición no la trae, responde 400."
    rationale: "Una operación no idempotente sin clave no se puede reintentar con seguridad; rechazarla obliga al cliente a enviarla desde el primer intento."
    applies: { any: ["signals", "operation:http-handler"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leído el borrador rev. 09, secc. 2.7: si la operación documentada exige la cabecera y falta, el recurso SHOULD responder 400. Coincide con SHOULD/convention; sin cambios." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", claim: "El borrador indica que, si el recurso exige la cabecera y falta, debería responder 400 (SHOULD).", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMK-006"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No generes una clave nueva en cada reintento: el cliente la crea una vez por intención lógica y la reutiliza en todos los reintentos de esa petición."
    rationale: "Una clave nueva por reintento anula la deduplicación: cada intento parece una petición distinta y el efecto se repite."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leído el borrador IETF rev. 09 (21-11-2026), secc. 2: la clave es el valor que el recurso usa para reconocer los reintentos posteriores de la misma petición. Una clave nueva por reintento no puede reconocerse como reintento, así que la deduplicación no actúa y el efecto se repite. El nivel MUST NOT es de CodeFlow: sin reutilizar la clave la técnica no protege nada." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", version: "09", claim: "Rev. 09, secc. 2: una clave de idempotencia es un valor único generado por el cliente que el recurso usa para reconocer los reintentos posteriores de la misma petición.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMK-007"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No borres la fila de la clave ante cualquier excepción: bórrala solo si el fallo es definitivo y el efecto seguro de no haberse producido; si es incierto (p. ej. timeout al destino), déjala en in_progress con fecha de reclamo."
    rationale: "Borrar la fila tras un timeout que pudo haber aplicado el efecto permite repetirlo en el reintento. Una fila in_progress con fecha permite recuperarla después sin duplicar."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento: tras un timeout el efecto remoto es incierto (RFC 9110 9.2.2: no reintentar sin medio de saber que no se aplicó); borrar la fila permitiría repetirlo. Corregido el Ejemplo correcto, cuyo catch borraba ante cualquier excepción y contradecía la regla. Stripe (API v1) guarda también el resultado de los 500, coherente con no borrar a ciegas. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-IDEMK-007), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMK-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Define una política de expiración de claves mayor que la ventana de reintento del cliente, publícala y purga las filas vencidas."
    rationale: "Una clave expirada crea un efecto nuevo si el cliente reintenta tarde; por eso el cliente debe conocer el plazo. Sin purga la tabla crece sin límite."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leído el borrador rev. 09, secc. 2.3: el recurso MAY usar claves con vigencia y SHOULD definir y publicar la política de expiración. Coincide con SHOULD/convention. Stripe (API v1) documenta poda tras 24 h como ejemplo, no como requisito." }
    sources:
      - { url: "https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/", title: "Idempotency-Key HTTP Header Field (borrador IETF)", kind: "specification", claim: "El borrador indica que un recurso con claves de vigencia temporal debería definir y publicar su política de expiración (SHOULD).", status: "verified", reviewed_at: "2026-12-09" }
---
# Idempotency-Key en operaciones HTTP no idempotentes

## Problema
RFC 9110 §9.2.2 declara idempotentes a PUT, DELETE y los métodos seguros; POST no está en esa lista, y un cliente no debe reintentar solo un método no idempotente. Si el cliente hace timeout o pierde la respuesta y reintenta, el servidor puede ejecutar el efecto dos veces. El borrador IETF define la cabecera `Idempotency-Key` (valor String de Structured Fields) para que el servidor reconozca el reintento.

## Aplica
- Operaciones con efecto no repetible (cobros, pedidos, envíos) expuestas por HTTP y reintentadas por clientes o proxies.

## No aplica
- Métodos ya idempotentes (PUT, DELETE) con semántica de reemplazo.
- Efecto interno ya idempotente por clave natural (unique sobre el pedido): basta la restricción única.
- Webhooks entrantes sin cabecera: ahí la clave es el id del evento (ver `distributed-idempotent-consumer`).

## Procedimiento
1. El cliente genera la clave (UUID v4 u otra con entropía) una vez por intención y la reutiliza en cada reintento. En la cabecera el borrador la define como String de Structured Fields (RFC 9651): va entre comillas, `Idempotency-Key: "8e03978e-40d5-43e8-bc93-6894a57f9324"`.
2. Servidor: si la operación exige la clave y falta, responde 400 (el borrador lo marca SHOULD).
3. Calcula la huella: SHA-256 del cuerpo crudo más método y ruta, no del JSON reparseado.
4. Reclama: `INSERT INTO idem(client,key,fp,state) VALUES(?,?,?,'in_progress') ON CONFLICT DO NOTHING`; mira si insertó (`changes` en SQLite; en PostgreSQL `RETURNING` omite filas en conflicto).
5. No insertó: lee la fila. Huella distinta: 422 sin ejecutar. `in_progress`: 409. `done`: reproduce estado y cuerpo guardados.
6. Insertó: ejecuta el efecto; guarda `state='done'`, estado y cuerpo. Si el fallo es definitivo y el efecto seguro de no haberse producido, borra la fila para permitir reintento; si es incierto, déjala `in_progress`.
7. Publica la política de expiración y purga las filas vencidas.

## Invariantes
- (client, key) es único; solo el que insertó ejecuta.
- La misma clave nunca ejecuta con huella distinta.
- La respuesta repetida es idéntica a la primera.
- Una fila `in_progress` huérfana tiene fecha de reclamo para poder recuperarla.

## Errores frecuentes
- Guardar solo la clave y devolver «lo que haya»: ver Contraejemplo.
- Clave global sin cliente: un cliente podría leer la respuesta de otro.
- Comprobar existencia y luego insertar: dos reintentos simultáneos ejecutan ambos.
- Borrar la fila ante cualquier excepción, incluso un timeout al destino que pudo haber aplicado el efecto.
- Generar la clave en cada reintento.

## Alternativas y compromisos
- Reclamo y efecto en una sola transacción (misma base): sin estados huérfanos, pero el duplicado en vuelo espera en vez de recibir 409, y no cubre efectos externos.
- Clave natural del dominio (unique sobre el número de pedido): sin tabla extra, pero no reproduce la respuesta.
- Sin huella: el borrador admite que el servidor trate la petición como duplicado, a costa de aceptar silenciosamente un payload distinto.

## Ejemplo correcto
```js
const crypto = require('node:crypto');   // db: node:sqlite con idem(client,key,fp,state,status,resp, PK(client,key))
function handle(client, key, rawBody, effect) {
  if (!key) return { status: 400 };
  const fp = crypto.createHash('sha256').update(rawBody).digest('hex');
  const ins = db.prepare("INSERT INTO idem(client,key,fp,state) VALUES(?,?,?,'in_progress') ON CONFLICT DO NOTHING").run(client, key, fp);
  if (ins.changes === 0) {
    const row = db.prepare('SELECT * FROM idem WHERE client=? AND key=?').get(client, key);
    if (row.fp !== fp) return { status: 422 };
    if (row.state === 'in_progress') return { status: 409 };
    return { status: row.status, body: row.resp, replay: true };
  }
  try { var out = effect(); }
  catch (e) { if (e.definitive) db.prepare('DELETE FROM idem WHERE client=? AND key=?').run(client, key); throw e; } // incierto: queda in_progress
  db.prepare("UPDATE idem SET state='done', status=201, resp=? WHERE client=? AND key=?").run(out, client, key);
  return { status: 201, body: out };
}
```

## Contraejemplo
```js
const store = new Map(); let charges = 0;
function handle(key, body) {
  if (store.has(key)) return store.get(key);          // solo la clave
  const resp = { id: ++charges, amt: JSON.parse(body).amt };
  store.set(key, resp); return resp;
}
handle('k1', '{"amt":100}'); handle('k1', '{"amt":200}');  // devuelve { id:1, amt:100 }
```
Rompe «una clave = una petición lógica»: el cliente cree haber cobrado 200 y recibe el recibo de 100 (probado).

## Casos límite
- Dos reintentos simultáneos: la inserción única deja pasar a uno; el otro recibe 409 y debe reintentar con backoff.
- Caída tras reclamar y antes de terminar: fila `in_progress` huérfana; recupérala por antigüedad y, si el efecto es incierto, consulta al destino o usa su propia clave.
- Respuesta de error guardada: decide si reproduces también los 4xx (mismo resultado) o permites reintento; documéntalo.
- Clave expirada: la misma clave crea un efecto nuevo; el cliente no debe reintentar más allá de la expiración.
- Cuerpos JSON equivalentes con distinto orden de campos: huella distinta, 422; es lo esperado con hash del cuerpo crudo.

## Verificación
- `replay-same-response`: dos POST con la misma clave y cuerpo; un efecto, respuestas idénticas.
- `same-key-other-payload`: misma clave, otro cuerpo; 422 y sin efecto nuevo.
- `in-flight-duplicate`: segunda petición mientras la primera no termina; 409.
- `missing-key`: sin cabecera; 400.
- `key-scoped-per-client`: dos clientes con la misma clave; dos efectos independientes.

## Versiones
Fuente: `draft-ietf-httpapi-idempotency-key-header` revisión 09 (21-11-2026; Internet-Draft activo, vence el 25-05-2027; no es RFC y puede cambiar). El borrador solo fija con MUST que la clave sea única y no se reutilice con otro payload (obligación del cliente); la huella es MAY; 400, 409, 422, la respuesta coherente al reintento y la política de expiración son SHOULD; el alcance por cliente no está normado (la seguridad lo sugiere con MAY). `ON CONFLICT DO NOTHING`: leído en SQLite vigente y PostgreSQL 18. Idempotencia por método: RFC 9110 §9.2.2 y String de Structured Fields entre comillas dobles: RFC 9651, ambos leídos.
