---
id: distributed-idempotent-consumer
title: Consumidor idempotente con bandeja de entrada durable
description: Evita aplicar dos veces un evento o webhook reentregado reclamando su clave y aplicando el efecto en una misma transacción.
applies: [all]
files: ["*.rs", "*.sql", "*.js", "*.ts", "*.py", "*.java", "*.go"]
origin: codeflow
unit:
  domain: distributed-systems.messaging
  version: "2.1.0"
  signals:
    - [consumer, consumidor, evento, event, message, mensaje, webhook, kafka, rabbitmq, sqs, delivery, entrega, handler]
    - [duplicado, duplicados, duplicate, duplicated, redelivery, reentrega, idempotente, idempotent, idempotency, deduplicar, dedup, twice, dos veces, replay, retransmission, at-least-once, "processed twice", "se procesó dos veces", "mensaje reentregado", "webhook repetido", "same event twice", "evento duplicado"]
  invariant: Clave estable (consumidor, id de evento) con restricción única durable. Reclamar la clave y aplicar el efecto van en UNA transacción; el ack se envía solo después del commit. Un duplicado confirmado se reconoce sin repetir el efecto (changes/filas insertadas = 0). Misma clave con otro contenido no se aplica ni se ignora en silencio (SHOULD). Las claves se retienen más que la ventana de reentrega. Un efecto fuera de esa base necesita clave de idempotencia en el destino (el outbox solo da al menos una vez).
  related: [sql-data-access, http-idempotency-key, transactional-outbox, node-retry-deadline]
  verification: [duplicate-delivery, concurrent-delivery, rollback-before-ack, same-key-other-payload]
  reference_query: durable inbox duplicate consumer webhook at-least-once
  sources: ["https://kafka.apache.org/41/design/design/", "https://www.sqlite.org/lang_upsert.html", "https://www.postgresql.org/docs/18/sql-insert.html", "https://www.postgresql.org/docs/18/index-unique-checks.html", "https://www.postgresql.org/docs/release/9.5.0/"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-IDEMC-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No decidas el duplicado consultando si la clave existe y luego insertando: reclama la clave (consumidor, id de evento) insertando sobre una restricción única (INSERT ... ON CONFLICT DO NOTHING o capturando la violación de unicidad) y decide según si se insertó una fila."
    rationale: "Consultar y luego insertar deja una ventana: dos entregas concurrentes pasan la consulta antes de que alguna marque y aplican el efecto dos veces (medido: balance 20 en vez de 10). La restricción única de la base arbitra la carrera."
    applies: { any: ["signals", "operation:sql"] }
    exceptions:
      - { id: "efecto-idempotente", when: "el efecto ya es idempotente por naturaleza (p. ej. UPDATE x SET estado='pagado' WHERE id=?)", requires: "no hace falta tabla de claves; basta con que repetir el efecto no cambie el estado" }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leídos PostgreSQL 18 (INSERT y comprobaciones de únicos) y SQLite (UPSERT, 3.24.0): las fuentes pasan a verified. Comprobado con Node 26.13 + node:sqlite: consulta previa con await entre medias da balance 20; ON CONFLICT DO NOTHING da 10 y changes 1 y 0. Corregido el enunciado, que prescribía una sola sintaxis: otros motores arbitran con la violación de unicidad. Añadida excepción de efecto idempotente." }
    sources:
      - { url: "https://www.postgresql.org/docs/18/sql-insert.html", title: "PostgreSQL 18: INSERT (ON CONFLICT)", kind: "official", claim: "ON CONFLICT DO NOTHING evita insertar la fila en conflicto; RETURNING solo devuelve las filas realmente insertadas o actualizadas.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.sqlite.org/lang_upsert.html", title: "SQLite: UPSERT", kind: "official", claim: "La sintaxis UPSERT, que incluye ON CONFLICT DO NOTHING, se añadió en SQLite 3.24.0 (2018-06-04).", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/18/index-unique-checks.html", title: "PostgreSQL 18: comprobaciones de índices únicos", kind: "official", claim: "Si una fila en conflicto la insertó una transacción aún sin confirmar, el segundo insertor espera a que termine: si hace rollback no hay conflicto; si confirma, hay violación de unicidad.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-IDEMC-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Reclama la clave y aplica el efecto de negocio en una misma transacción y en la misma base: fila de clave y efecto aparecen juntos o ninguno; si el efecto falla, haz ROLLBACK de ambos."
    rationale: "Con transacciones separadas o tablas de claves en otra base reaparece el doble commit: una caída entre ambos pasos deja la clave marcada sin efecto (evento perdido) o el efecto sin clave (doble aplicación)."
    applies: { any: ["signals", "operation:sql"] }
    exceptions:
      - { id: "efecto-idempotente", when: "el efecto ya es idempotente por naturaleza (p. ej. UPDATE x SET estado='pagado' WHERE id=?)", requires: "no hace falta tabla de claves; basta con que repetir el efecto no cambie el estado" }
      - { id: "transaccion-del-broker", when: "el broker ofrece transacciones que cubren lectura, efecto y offset (p. ej. Kafka consumir-transformar-producir con transacciones y read_committed) y el efecto es solo escritura en ese mismo clúster", requires: "documentar la configuración transaccional; los efectos fuera del clúster siguen sujetos a HDP-IDEMC-007" }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leída la página de diseño de Kafka 4.1: guardar offset y salida juntos evita dos fases; el exactly-once de Kafka cubre solo flujos dentro de Kafka (transacciones + read_committed). Razonamiento propio: dos commits separados dejan un hueco ante caída. Añadidas excepciones: efecto idempotente y transacciones del broker. Páginas de Kafka más nuevas existen (4.4); la semántica descrita no cambia." }
    sources:
      - { url: "https://kafka.apache.org/41/design/design/", title: "Kafka 4.1: diseño (semánticas de entrega)", kind: "official", claim: "Muchos sistemas de salida no soportan two-phase commit; por eso Kafka propone guardar el offset del consumidor junto a su salida, y ofrece productor idempotente, transacciones y read_committed para exactly-once dentro de Kafka.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-IDEMC-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Envía el ack o el commit de offset solo después del COMMIT de la base; ante cualquier excepción haz ROLLBACK y no confirmes el mensaje, para que la reentrega lo reintente."
    rationale: "Un ack antes del commit pierde el evento si el commit falla. Kafka describe que procesar y guardar la posición en pasos separados da entrega al menos una vez: la reentrega es lo que repara el fallo."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "veneno-en-cuarentena", when: "el mensaje es venenoso (p. ej. misma clave con otro digest) y su cuarentena o DLQ ya quedó registrada de forma durable", requires: "confirmar solo después de registrar la cuarentena y alertar, para no reentregarlo en bucle" }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leído Kafka 4.1: procesar y luego guardar la posición da at-least-once; la reentrega repara el fallo. La regla era incoherente con HDP-IDEMC-004: sin confirmar tras poner en cuarentena, un mensaje venenoso se reentrega para siempre. Añadida la excepción de veneno ya en cuarentena durable." }
    sources:
      - { url: "https://kafka.apache.org/41/design/design/", title: "Kafka: diseño (semánticas de entrega)", kind: "official", claim: "Si el consumidor procesa y luego guarda su posición, una caída entre ambos pasos repite mensajes (at-least-once); Kafka propone guardar el offset junto a la salida del consumidor.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMC-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Guarda un digest del cuerpo junto a la clave; ante un duplicado compara digests y, si difieren (misma clave, otro contenido), no apliques ni ignores en silencio: haz ROLLBACK, registra la cuarentena de forma durable, alerta y solo entonces confirma el mensaje."
    rationale: "Un emisor que reutiliza el id con otro monto pasaría por duplicado y se descartaría sin rastro. Sin comparar el digest, el sistema pierde un cambio real o aplica uno incorrecto."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "downgraded", note: "Razonamiento: un emisor que reutiliza el id con otro contenido es un fallo del emisor, no una propiedad de la entrega al menos una vez; con emisores que garantizan ids únicos (la mayoría de webhooks y brokers) el digest es coste sin beneficio. Sin fuente que lo exija: MUST/invariant pasa a SHOULD/recommendation. Corregido el final (confirmar tras la cuarentena) para no entrar en bucle de reentrega." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMC-005"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No uses el offset ni la hora de llegada como clave de idempotencia de eventos que pueden publicarse duplicados: usa el id del evento asignado por el emisor, combinado con el consumidor."
    rationale: "La hora de llegada cambia en cada entrega. El offset identifica una posición del log, no un evento: si el emisor o el relay de un outbox publica dos veces el mismo evento, cada copia tiene un offset distinto y el duplicado no se reconoce (una reentrega del mismo registro sí conserva su offset). Solo el id que fija el emisor es estable entre copias."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "offset-con-resultado", when: "el consumidor guarda su offset junto al resultado en la misma transacción y no hay duplicados del productor (flujo ordenado por partición, productor idempotente)", requires: "documentar la garantía; el offset hace de posición, no de clave de negocio" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Kafka 4.1 leído (Design, Message Delivery Semantics; Implementation, Log): cada mensaje tiene su offset, y un reenvío puede escribir el mensaje otra vez en el log si el envío original había funcionado; el productor idempotente lo evita. La rationale original («cambia al reentregar») era inexacta: releer un registro conserva su offset; el fallo es la copia publicada dos veces. Añadida la excepción del offset guardado con el resultado." }
    sources:
      - { url: "https://kafka.apache.org/41/design/design/", title: "Apache Kafka 4.1: Design, Message Delivery Semantics", kind: "official", claim: "Sin productor idempotente, un reenvío puede escribir el mensaje otra vez en el log si el envío original había funcionado; el productor idempotente garantiza que reenviar no deja entradas duplicadas.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMC-006"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Retén las claves más tiempo que la ventana máxima de reentrega (retención del broker, reintentos del emisor, más margen) y purga solo las más antiguas que eso."
    rationale: "Una purga corta permite que una reentrega tardía se aplique otra vez; una tabla sin purga crece sin límite. La retención debe superar siempre la ventana en la que puede volver el mismo evento."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento: una clave purgada antes de que pueda volver el evento permite aplicarlo de nuevo. Caso a tener presente: si un consumidor puede reprocesar desde el inicio del log, la ventana es ilimitada y la retención debe cubrirla o el efecto ser idempotente (añadido a Casos límite). Sin fuente externa. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-IDEMC-006), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-IDEMC-007"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si el efecto ocurre fuera de la base que guarda las claves (correo, pago, HTTP), pasa al destino una clave de idempotencia derivada del id del evento; si el destino no la admite, regístralo en un outbox con reintentos y consulta su estado antes de repetir, porque el outbox solo garantiza entrega al menos una vez."
    rationale: "Una transacción local no cubre efectos externos: una caída tras el efecto y antes del commit lo repetiría en la reentrega. Solo el destino, con la clave, puede reconocer el duplicado. Un outbox convierte la pérdida en repetición posible: no evita el duplicado por sí solo."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Razonamiento: sin transacción compartida, el efecto externo y la base no se confirman a la vez. Corregido un error: el enunciado ofrecía el outbox como alternativa equivalente a la clave, pero un relay con reintentos entrega al menos una vez y el destino puede repetir el efecto; ahora exige clave en el destino o consulta de estado. La fuente de Kafka solo respalda que no hay 2PC con sistemas externos." }
    sources:
      - { url: "https://kafka.apache.org/41/design/design/", title: "Kafka 4.1: diseño (semánticas de entrega)", kind: "official", claim: "Muchos sistemas de salida no soportan two-phase commit; por eso Kafka propone guardar el offset del consumidor junto a su salida en vez de coordinar dos sistemas.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
---
# Consumidor idempotente con bandeja de entrada durable

## Problema
Los brokers y los emisores de webhooks entregan al menos una vez: Kafka describe «at-least-once» como mensajes que nunca se pierden pero pueden reentregarse, porque el consumidor procesa y luego guarda su posición, y una caída entre ambos pasos repite mensajes. Aplicar el efecto dos veces (doble cobro, doble stock) es el fallo.

## Aplica
- El efecto protegido vive en la misma base de datos que la tabla de claves.
- Webhooks, colas o reintentos del emisor pueden repetir el mismo id de evento.

## No aplica
- Si el efecto ya es idempotente por naturaleza (`UPDATE x SET estado='pagado' WHERE id=?`), la tabla de claves es sobreingeniería.
- Efectos externos (correo, pago, HTTP): una transacción local no los cubre; ver Alternativas.

## Procedimiento
1. Define la clave: (consumidor, id del evento asignado por el emisor). No uses offset ni hora de llegada: la hora cambia y las copias duplicadas tienen offsets distintos.
2. Crea `inbox(consumer, event_id, digest, PRIMARY KEY(consumer, event_id))`; `digest` = hash del cuerpo.
3. `BEGIN` (en SQLite `BEGIN IMMEDIATE`).
4. `INSERT ... ON CONFLICT DO NOTHING` de la clave. Mira si insertó: `changes` en SQLite; en PostgreSQL `RETURNING` no devuelve filas omitidas, así que fila ausente = duplicado.
5. Insertó: aplica el efecto de negocio en la misma transacción. No insertó: lee el `digest` guardado; si difiere, `ROLLBACK`, registra la cuarentena de forma durable y alerta (no aplicar, no descartar en silencio), y confirma el mensaje para no reentregarlo en bucle; si coincide, no hagas nada.
6. `COMMIT`. Solo entonces haz ack/commit de offset. Ante cualquier excepción: `ROLLBACK` y sin ack.
7. Define retención: purga claves más viejas que la ventana máxima de reentrega (retención del broker, reintentos del emisor) más margen.

## Invariantes
- Existe como máximo una fila por (consumer, event_id) y como máximo un efecto por fila.
- Fila de clave y efecto aparecen juntos o ninguno de los dos.
- Ack/commit de offset ocurre después del COMMIT de la base.
- Un duplicado no modifica el estado.
- Misma clave con digest distinto nunca se aplica.

## Errores frecuentes
- Consultar «¿ya existe?» y luego insertar (carrera, ver Contraejemplo).
- Ack antes del commit: si el commit falla, el evento se pierde.
- Marcar el evento en una transacción y aplicar el efecto en otra.
- Tabla de claves en otra base que el efecto: reaparece el doble commit.
- Ignorar el digest: un emisor que reutiliza el id con otro monto «pasa» como duplicado.

## Alternativas y compromisos
- Offset del consumidor en la misma base que el resultado: Kafka lo recomienda, evitando dos fases. Sirve con un flujo ordenado por partición; no cubre reintentos de emisores HTTP con ids propios.
- Externo: pasa al destino una clave de idempotencia derivada del id del evento, o, si el destino no admite clave, registra el trabajo en un outbox y consulta su estado antes de repetir (entrega al menos una vez). Costo: el destino debe respetar la clave o permitir consultarlo.
- Retención: una tabla sin purga crece sin límite; una purga corta permite que una reentrega tardía se aplique otra vez.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE inbox(consumer TEXT, event_id TEXT, digest TEXT NOT NULL, PRIMARY KEY(consumer, event_id));
CREATE TABLE balance(acct TEXT PRIMARY KEY, amount INT); INSERT INTO balance VALUES('a', 0)`);
function handle(ev) {            // si retorna sin error, es seguro hacer ack
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = db.prepare('INSERT INTO inbox VALUES(?,?,?) ON CONFLICT DO NOTHING').run('billing', ev.id, ev.digest);
    if (r.changes === 1) db.prepare('UPDATE balance SET amount = amount + ? WHERE acct = ?').run(ev.amt, ev.acct);
    else if (db.prepare('SELECT digest FROM inbox WHERE consumer=? AND event_id=?').get('billing', ev.id).digest !== ev.digest)
      throw new Error('poison: misma clave, otro contenido');
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const ev = { id: 'e1', digest: 'h1', acct: 'a', amt: 10 };
handle(ev); handle(ev);          // reentrega: balance sigue en 10
```

## Contraejemplo
```js
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function handle(ev) {
  if (db.prepare('SELECT 1 FROM inbox WHERE event_id=?').get(ev.id)) return;   // consulta
  await sleep(5);                                                              // I/O del efecto
  db.prepare('UPDATE balance SET amount = amount + ? WHERE acct = ?').run(ev.amt, 'a');
  db.prepare("INSERT INTO inbox VALUES('billing', ?, 'h')").run(ev.id);        // marca después
}
await Promise.all([handle(e1), handle(e1)]);   // balance = 20
```
Dos entregas concurrentes pasan la consulta antes de que alguna marque: rompe «un efecto por clave». Medido: balance 20 en vez de 10.

## Casos límite
- Carrera de consumidores: la restricción única arbitra. En PostgreSQL el segundo `INSERT` espera a que la transacción conflictiva termine: si confirma, se omite; si hace rollback, inserta y aplica.
- Fallo entre COMMIT y ack: la reentrega encuentra la clave, `changes = 0`, y solo reconoce.
- Clave reutilizada con otro contenido: cuarentena y alerta; no aplicar.
- Evento reentregado tras purgar su clave: se aplica de nuevo; por eso la retención supera la ventana de reentrega.
- Rollback del efecto: la clave también se revierte, así que la reentrega lo reintenta.
- Reprocesar el log desde el inicio reentrega todo: cubre esa ventana o haz el efecto idempotente.

## Verificación
- `duplicate-delivery`: entrega el mismo evento dos veces; el estado equivale a una vez.
- `concurrent-delivery`: dos entregas simultáneas del mismo id; un efecto.
- `rollback-before-ack`: fuerza fallo tras reclamar la clave; no queda fila de clave ni efecto, no hubo ack, la reentrega aplica.
- `same-key-other-payload`: mismo id con otro digest; no cambia el estado y se cuarentena.

## Versiones
El comportamiento de `ON CONFLICT DO NOTHING` se leyó en la documentación vigente de SQLite y de PostgreSQL 18; y por versión: PostgreSQL ≥ 9.5 (notas de 9.5) y SQLite ≥ 3.24.0 (UPSERT, 2018-06-04). `node:sqlite` exige Node ≥ 22.5 (`DatabaseSync` existe en todas; versiones recientes lo declaran alias de `Database`). La semántica at-least-once del broker (Kafka 4.1 leído) es independiente de la versión.
