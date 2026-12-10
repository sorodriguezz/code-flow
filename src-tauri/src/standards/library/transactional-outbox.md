---
id: transactional-outbox
title: Outbox transaccional para publicar eventos
description: Escribe el estado de negocio y el evento a publicar en una sola transacción y publícalo con un relay al menos una vez.
applies: [all]
files: ["*.ts", "*.js", "*.cjs", "*.py", "*.java", "*.go", "*.rs", "*.sql"]
origin: codeflow
unit:
  domain: distributed-systems.messaging
  version: "1.1.0"
  signals:
    - [outbox, transactional outbox, bandeja de salida, publicar evento, publish event, emitir evento, event publishing, dual write, doble escritura, relay, kafka, rabbitmq, sqs]
    - [commit y publish, guardar y publicar, evento perdido, lost event, evento fantasma, inconsistencia, consistencia eventual, atomicidad, after commit, orden de eventos, "el evento se perdió tras el commit", "event lost after commit", "published but transaction rolled back", "escribir en la base y publicar en la cola", "dual write problem", "pedido guardado y nadie se entera"]
  invariant: El cambio de negocio y su fila de outbox se confirman en la misma transacción; nunca se publica dentro de ella ni se publica y luego se confirma. El relay publica solo filas confirmadas, en orden por agregado (recomendado) y marca publicado DESPUÉS de que el broker confirme; por eso entrega al menos una vez y el consumidor deduplica por el id del evento. La limpieza borra solo filas publicadas con retención.
  related: [distributed-idempotent-consumer, sql-data-access, bounded-queue-backpressure]
  verification: [rollback-no-event, crash-after-commit-relay-publishes, crash-after-publish-duplicate-deduped, order-per-aggregate]
  reference_query: transactional outbox relay at-least-once
  sources: ["https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html", "https://www.postgresql.org/docs/18/sql-select.html", "https://www.postgresql.org/docs/release/9.5.0/", "https://kafka.apache.org/41/design/design/"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-OUTBOX-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Escribe el cambio de negocio y su fila de outbox en la misma transacción: si cualquiera falla, ROLLBACK de ambas, de modo que existan juntas o ninguna."
    rationale: "Escribir en la base y publicar en un broker son dos sistemas: una falla entre ambos deja datos sin evento o evento sin datos. Una sola transacción lo evita."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leída la guía AWS del outbox: se actualizan la tabla de negocio y la de outbox en la misma transacción y, si falla alguna, se revierte todo. Comprobado con Node 26.13 + node:sqlite: ROLLBACK del segundo INSERT deja 0 pedidos y 0 filas de outbox. Los casos sin broker separado ya están en No aplica." }
    sources:
      - { url: "https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html", title: "Patrón transaccional outbox (AWS Prescriptive Guidance)", kind: "official", claim: "Se actualiza la tabla de negocio y la de outbox en la misma transacción; si falla cualquiera se revierte todo y no hay inconsistencias aguas abajo.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-002"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No publiques el evento dentro de la transacción ni como paso aparte tras el commit en el mismo código (doble escritura): publica solo desde el relay, leyendo filas ya confirmadas."
    rationale: "Publicar y luego fallar el commit crea un evento fantasma; confirmar y morir antes de publicar pierde el evento sin que nadie lo detecte ni lo repare."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "perdida-aceptable", when: "perder o duplicar el evento es aceptable (métricas, caché invalidable, notificación no crítica)", requires: "declararlo en la respuesta" }
      - { id: "captura-de-cambios", when: "un conector de captura de cambios (CDC) sobre el log de la base publica en lugar del relay", requires: "que solo publique cambios ya confirmados" }
    related: ["HDP-JTX-004"]
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leída la guía AWS: describe la doble escritura (evento sin datos o datos sin evento). Las excepciones de No aplica (pérdida aceptable, CDC) no estaban como excepciones de la regla y la dejaban absoluta; añadidas. Conflicto a revisar en otro grupo: HDP-JTX-004 admite publicar tras el commit en el mismo código, lo que esta regla prohíbe (se enlaza con related)." }
    sources:
      - { url: "https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html", title: "Patrón transaccional outbox (AWS Prescriptive Guidance)", kind: "official", claim: "Describe el problema de doble escritura: si la base se actualiza y la notificación falla, el servicio aguas abajo no se entera; si la actualización falla y la notificación sale, hay datos corruptos.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "En el relay, marca la fila como publicada solo después de que el broker confirme la publicación; si la publicación falla, detén el lote (o al menos ese agregado) y reintenta en orden."
    rationale: "Marcar antes de publicar pierde el evento si falla; marcar después solo puede duplicarlo, y el duplicado lo absorbe el consumidor."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Razonamiento y prueba con Node 26.13 + node:sqlite: caída tras publicar y antes de marcar publica el mismo id dos veces ([1,1]); marcar antes solo puede perder. Coincide con el ejemplo de la guía AWS (publicar y luego borrar). «Detén el lote» era más estricto de lo necesario con orden por agregado: se admite detener solo el agregado afectado. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-OUTBOX-003), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Publica los eventos de un mismo agregado en el orden de su id, usando el agregado como clave de orden o partición; con varios relays, reparte por agregado y no por fila. Para que el id refleje el orden de commit, serializa a los escritores del mismo agregado (p. ej. bloqueo de su fila)."
    rationale: "La guía AWS pide enviar los eventos en el orden en que se actualiza la base y señala que un orden incorrecto puede comprometer la calidad de los datos (crítico en event sourcing). Varios relays sin partición rompen el orden. Pero el id se asigna al insertar, no al confirmar: sin serializar a los escritores de un agregado, id no equivale a orden de commit."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Leída la guía AWS (orden de notificación): lo marca como consideración, crítica en event sourcing, no como requisito universal; muchos consumidores no dependen del orden. El enunciado omitía que el orden por id no es el de commit (lo admite la propia guía en Errores frecuentes); añadido. De MUST/invariant a SHOULD/recommendation." }
    sources:
      - { url: "https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html", title: "Patrón transaccional outbox (AWS Prescriptive Guidance)", kind: "official", claim: "Indica enviar los mensajes en el mismo orden en que el servicio actualiza la base y señala que un orden incorrecto puede comprometer la calidad de los datos.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-005"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No uses un cursor id > último publicado para avanzar el relay: lee las filas con published_at IS NULL ordenadas por id."
    rationale: "Si el id se asigna al insertar, una transacción lenta puede confirmar después de otra con id mayor y el relay saltaría su fila para siempre."
    applies: { any: ["signals", "operation:sql"] }
    exceptions:
      - { id: "escritor-unico", when: "un único escritor serializa todas las inserciones del outbox (p. ej. SQLite con una sola conexión de escritura) y el id sigue el orden de commit", requires: "documentar la garantía" }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Deducción con premisas documentadas: PostgreSQL dice que nextval nunca se deshace y que los valores no se generan en orden estricto entre sesiones; cada transacción confirma por su cuenta, así que una con id menor puede confirmar después y un cursor id > último la salta. La consecuencia no está escrita en el manual ni se reprodujo en un motor de red (el motor de contenedores no estaba encendido). Excepción de escritor único añadida." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/current/sql-createsequence.html", title: "CREATE SEQUENCE (PostgreSQL)", kind: "official", claim: "nextval y setval nunca se deshacen, y con varias sesiones los valores pueden generarse fuera de orden: solo se puede suponer que son distintos, no que sean secuenciales.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-006"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Usa el id de la fila de outbox como id del evento y exige que el consumidor deduplique por él; no esperes exactamente una vez del relay."
    rationale: "El relay entrega al menos una vez: una caída tras publicar y antes de marcar publica de nuevo el mismo evento."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leída la guía AWS: el servicio de procesamiento puede enviar mensajes duplicados y se recomienda hacer idempotente al consumidor registrando los mensajes procesados. Comprobado con Node 26.13 + node:sqlite: caída tras publicar y antes de marcar publica el mismo id dos veces. La guía AWS menciona SQS FIFO para deduplicar; esta guía lo trata en Alternativas." }
    sources:
      - { url: "https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html", title: "Patrón transaccional outbox (AWS Prescriptive Guidance)", kind: "official", claim: "Advierte que el servicio de procesamiento puede enviar mensajes duplicados y recomienda hacer idempotente al consumidor registrando los mensajes procesados.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Limpia el outbox por lotes borrando solo filas ya publicadas y más antiguas que la retención definida; no dejes crecer la tabla sin límite."
    rationale: "Borrar filas no publicadas pierde eventos; no limpiar nunca hace crecer la tabla y degrada el sondeo del relay."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: la tabla no debe crecer sin límite ni perder eventos no publicados. La guía AWS borra la fila al publicar; aquí se permite retención, ambas válidas. Sin cambios." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-OUTBOX-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Mueve una fila que el broker rechaza siempre a una tabla de fallos tras N intentos y alerta, en lugar de dejar que bloquee todo el relay."
    rationale: "Con orden global por id, una fila venenosa detiene la publicación de todos los eventos posteriores."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: una fila rechazada siempre bloquea el relay si el orden es global; moverla a fallos tras N intentos es práctica de operación, no norma. Coherente con el enunciado de Casos límite. Sin cambios." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
---
# Outbox transaccional para publicar eventos

## Problema
Escribir en la base y publicar en un broker son dos sistemas: una falla entre ambos deja datos sin evento o un evento sin datos. La guía de AWS lo llama doble escritura: si el update funciona y la notificación falla, el servicio downstream no se entera; si el update falla y la notificación sale, hay datos corruptos.

## Aplica
- Un cambio de estado debe emitir un evento que otros servicios consumirán.
- Base transaccional y broker distintos, sin transacción compartida.

## No aplica
- Si perder el evento es aceptable (métricas, caché invalidable).
- Si el broker comparte la transacción de la base (p. ej. la cola vive en la misma base): usa esa tabla directamente.
- Si la base ofrece captura de cambios (CDC) y ya la operas, puede reemplazar al relay.

## Procedimiento
1. Crea `outbox(id autoincremental, aggregate, type, payload, published_at NULL)`.
2. En la MISMA transacción del cambio: `BEGIN; INSERT negocio...; INSERT INTO outbox...; COMMIT`. Si algo falla, `ROLLBACK`: ni estado ni evento.
3. Relay (proceso aparte): `SELECT ... FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT n`.
4. Publica cada fila en orden con su `id` como id de evento y `aggregate` como clave de partición/orden.
5. Solo si el broker confirma la fila, `UPDATE outbox SET published_at=now() WHERE id=?`. Si la publicación falla, detén el lote: sigue el orden y se reintenta.
6. Varios relays sobre la misma tabla: `FOR UPDATE SKIP LOCKED` evita contención, pero PostgreSQL advierte que da una vista inconsistente y sirve para tablas tipo cola; con él pierdes el orden global, así que reparte por agregado (un relay por conjunto de agregados).
7. Limpieza: `DELETE FROM outbox WHERE published_at < now() - retención`, por lotes.
8. El consumidor deduplica por `eventId` (ver `distributed-idempotent-consumer`).

## Invariantes
- Fila de negocio y fila de outbox existen juntas o ninguna.
- Ningún evento sale del relay sin fila confirmada.
- `published_at` se escribe después de la confirmación del broker.
- El orden de publicación respeta el orden de `id` dentro de un agregado.
- Un evento puede publicarse más de una vez con el mismo id.

## Errores frecuentes
- Publicar tras el commit en el mismo código (ver Contraejemplo).
- Publicar dentro de la transacción: si el commit falla, hay evento fantasma.
- Marcar publicado antes de publicar: un fallo pierde el evento.
- Avanzar con un cursor `id > último` en lugar de `published_at IS NULL`: si el id se asigna al insertar y una transacción lenta confirma después de otra con id mayor, el relay la salta. Aun con `published_at IS NULL`, el orden por `id` no es el orden de commit (las secuencias de PostgreSQL asignan al insertar): para orden estricto por agregado, serializa a los escritores del mismo agregado (bloqueo de su fila).
- Exigir «exactamente una vez» al relay en vez de deduplicar en el consumidor.
- Dejar crecer la tabla sin limpieza.

## Alternativas y compromisos
- CDC sobre el log de la base: menos tabla y menos polling, pero más infraestructura y acople al motor.
- Polling: simple, con latencia igual al intervalo y carga constante sobre la base.
- Colas FIFO con deduplicación en el broker: reducen duplicados, pero no sustituyen la atomicidad de estado y evento.

## Ejemplo correcto
```js
function placeOrder(id, total) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT INTO orders VALUES(?,?)').run(id, total);
    db.prepare('INSERT INTO outbox(aggregate,type,payload) VALUES(?,?,?)').run(id, 'OrderPlaced', JSON.stringify({ id, total }));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
async function relayOnce(publish, batch = 100) {       // un solo relay por partición
  const rows = db.prepare('SELECT * FROM outbox WHERE published_at IS NULL ORDER BY id LIMIT ?').all(batch);
  for (const r of rows) {
    await publish({ eventId: r.id, key: r.aggregate, type: r.type, payload: r.payload }); // si falla: corta
    db.prepare('UPDATE outbox SET published_at = unixepoch() WHERE id = ?').run(r.id);    // después de publicar
  }
}
```

## Contraejemplo
```js
function placeOrder(id, crashBeforePublish) {
  db.prepare('INSERT INTO orders VALUES(?)').run(id);      // commit implícito
  if (crashBeforePublish) throw new Error('el proceso muere aquí');
  published.push(id);                                       // publish "después"
}
```
Rompe «estado y evento juntos o ninguno»: tras la caída hay 1 pedido y 0 eventos (probado), y nadie lo detecta ni lo repara.

## Casos límite
- Caída del relay tras publicar y antes de marcar: al reiniciar se publica otra vez; mismo `eventId`, consumidor idempotente (probado: 1,1,2).
- Broker caído: las filas se acumulan; vigila antigüedad de la más vieja y aplica backpressure al generar eventos, no descartes.
- Fila venenosa que el broker rechaza siempre: con `ORDER BY id` global bloquea todo el relay (solo bloquea un agregado si el relay lee por agregado); muévela a una tabla de fallos tras N intentos y alerta.
- Varias instancias del relay sin partición: orden roto y publicaciones duplicadas en paralelo.
- Evento grande: guarda una referencia, no el blob.

## Verificación
- `rollback-no-event`: fuerza el fallo del segundo INSERT; no hay pedido ni fila de outbox.
- `crash-after-commit-relay-publishes`: mata el proceso tras el commit; el relay publica el evento al arrancar.
- `crash-after-publish-duplicate-deduped`: falla tras publicar; el evento sale dos veces con el mismo id y el consumidor aplica una.
- `order-per-aggregate`: dos eventos del mismo agregado salen en el orden de su `id`, incluso con un fallo intermedio.

## Versiones
El patrón es independiente de la versión del motor; solo requiere transacciones. `FOR UPDATE SKIP LOCKED`: semántica leída en PostgreSQL 18 (`SKIP LOCKED` llegó en PostgreSQL 9.5, notas de versión). `unixepoch()` y `node:sqlite` se probaron en Node 26.13 (módulo desde Node 22.5).
