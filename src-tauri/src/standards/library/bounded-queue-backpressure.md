---
id: bounded-queue-backpressure
title: Colas acotadas y backpressure
description: Limita la cola entre productor y consumidor, decide rechazar o esperar, y apaga drenando sin perder trabajo aceptado.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: distributed-systems.flow-control
  version: "1.1.0"
  signals:
    - [queue, cola, buffer, backpressure, contrapresión, producer, productor, consumer, worker, job queue, cola de trabajos, rate limit, "429", drain, stream]
    - [memoria, memory, OOM, out of memory, sin límite, unbounded, crece, grows, saturación, overload, sobrecarga, apagado ordenado, graceful shutdown, SIGTERM, highWaterMark, "cola crece sin límite", "heap out of memory por la cola", "write devuelve false", "429 too many requests", "apagado ordenado con trabajos pendientes", "más rápido de lo que se procesan"]
  invariant: Toda cola tiene capacidad máxima y también cota en productores en espera; nunca un array o buffer sin límite. Al llenarse, el productor recibe una señal explícita (rechazo inmediato con 429 o espera acotada), no pérdida silenciosa. En apagado se deja de aceptar, se drena lo ya aceptado con un plazo y solo después se fuerza el cierre. write() devuelto como false se respeta esperando 'drain'.
  related: [transactional-outbox, node-retry-deadline, typescript-async]
  verification: [queue-rejects-when-full, waiters-bounded, drain-completes-accepted, producer-honors-drain]
  reference_query: bounded queue backpressure reject drain
  sources: ["https://nodejs.org/api/stream.html", "https://nodejs.org/api/http.html", "https://www.rfc-editor.org/rfc/rfc6585.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-QUEUE-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Dale a toda cola en memoria una capacidad máxima y, si los productores pueden esperar, una cota a los productores en espera (maxWaiters y plazo); nunca uses un array o buffer sin límite entre productor y consumidor."
    rationale: "Si el productor es más rápido que el consumidor y la cola no tiene límite, la memoria crece hasta el fallo (medido: 390 trabajos acumulados en 500 ms sin rechazar ninguno). Esperar sin límite solo mueve el buffer a promesas pendientes."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "carga-acotada", when: "la carga está acotada por construcción (un número fijo y pequeño de tareas) y no depende de entradas externas", requires: "documentar la cota" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Releída la doc de streams de Node: ignorar la contrapresión bufferiza todo hasta agotar la memoria y abortar; es la misma dinámica de una cola propia, por analogía. Medido con Node 26.13: productor rápido y consumidor lento dejan 395 elementos en 500 ms sin rechazo. «Y plazo» solo tiene sentido si hay espera: matizado. Añadida la excepción de carga acotada, que estaba en No aplica." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "Si se ignora la contrapresión, Node bufferiza todos los chunks hasta agotar la memoria y entonces aborta; antes de eso degrada el GC y sube el RSS.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-QUEUE-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Cuando la cola está llena, devuelve al productor una señal explícita (rechazo inmediato o espera acotada) y haz que el llamador la revise; no descartes trabajo en silencio."
    rationale: "Cada push debe resolverse en aceptado, rechazado o error de cierre. Un descarte silencioso pierde trabajo sin contador ni rastro."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento: sin señal explícita el productor cree que su trabajo se aceptó; un descarte silencioso pierde trabajo sin rastro. Admite rechazo o espera acotada, y load shedding con contador (Alternativas). Sin fuente externa. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-QUEUE-002), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-QUEUE-003"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Si el productor es un cliente HTTP externo, rechaza al llenarse con 503 (sobrecarga del servidor) o con 429 si limitas por cliente, con Retry-After si procede; reserva la espera acotada para productores internos."
    rationale: "El rechazo inmediato mantiene la latencia y la memoria acotadas y le pasa la decisión al cliente, que debe reintentar con backoff. 503 describe una sobrecarga temporal del servidor; 429 describe que ese usuario envió demasiadas peticiones, lo que solo vale si la cola se limita por cliente."
    applies: { any: ["signals", "operation:http-handler"] }
    related: ["HDP-RETRY-008"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leídos RFC 6585 (429) y RFC 9110 15.6.4 (503). Una cola llena por sobrecarga global es 503; 429 corresponde a un límite por cliente. El enunciado prescribía solo 429; ahora ofrece ambos con su criterio. Sigue SHOULD/convention. Relacionado con HDP-RETRY-008, que ya clasifica ambos códigos." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc6585.html", title: "RFC 6585: Additional HTTP Status Codes", kind: "rfc", claim: "Define 429 Too Many Requests para un usuario que envió demasiadas peticiones; la respuesta puede incluir Retry-After (MAY) que indica cuánto esperar.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "503 Service Unavailable indica que el servidor no puede atender la petición por sobrecarga temporal o mantenimiento; puede enviar Retry-After (MAY).", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-QUEUE-004"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No escribas más chunks en un stream tras un write() que devolvió false hasta que se emita 'drain'; prefiere stream/promises pipeline, que lo gestiona."
    rationale: "Ignorar el retorno de write() acumula todo en memoria, y con un socket que el par no lee es además un vector de denegación de servicio."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Releída la doc de streams de Node: una vez que write() devuelve false no se escriben más chunks hasta 'drain'; ignorarlo bufferiza hasta agotar la memoria y, en sockets que no drenan, puede ser vulnerabilidad explotable remotamente. highWaterMark es un umbral, no un límite. pipeline/promises existe desde v15.0.0 (verificado en la doc JSON)." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "Una vez que write() devuelve false no se deben escribir más chunks hasta que se emita 'drain'; la doc advierte además de una posible vulnerabilidad explotable en un socket que no drena.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-QUEUE-005"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "En el apagado, deja de aceptar (server.close(), queue.close()), drena lo ya aceptado con un plazo y solo después fuerza el cierre (closeAllConnections()); no llames a process.exit() con trabajo aceptado en la cola."
    rationale: "Cerrar con trabajo aceptado lo pierde. Todo ítem aceptado debe procesarse antes de terminar; forzar el cierre solo corresponde tras vencer el plazo."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "trabajo-descartable", when: "el trabajo en cola es descartable o reconstruible (caché, métricas) o la cola es durable y sobrevive al reinicio", requires: "declararlo; el plazo de drenado sigue acotando el cierre" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Razonamiento: cerrar con trabajo aceptado en una cola en memoria lo pierde. Leída la doc http de Node: closeAllConnections (v18.2.0) cierra incluso las conexiones activas, y server.close cierra las inactivas desde v19.0.0. Añadida la excepción de trabajo descartable o cola durable, que estaba en No aplica; sin ella la regla obligaba a drenar cachés." }
    sources:
      - { url: "https://nodejs.org/api/http.html", title: "Node.js: HTTP", kind: "official", claim: "server.closeAllConnections() (desde v18.2.0) cierra todas las conexiones, incluidas las activas; desde Node 19.0.0 server.close() ya cierra las inactivas.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
  - id: "HDP-QUEUE-006"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Deriva la capacidad de un presupuesto de memoria dividido entre el tamaño máximo de un ítem (o de un objetivo de latencia), y registra longitud de la cola, rechazos y antigüedad del ítem más viejo."
    rationale: "Una capacidad sin cálculo es arbitraria. Sin métricas, el rechazo o la saturación pasan inadvertidos hasta el fallo."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Razonamiento: «memoria disponible» es ambigua porque el proceso comparte memoria con el resto; se cambia por un presupuesto asignado a la cola y se admite derivarlo de la latencia objetivo. Las métricas son práctica de operación. Sin fuente externa; sigue SHOULD/convention." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
---
# Colas acotadas y backpressure

## Problema
Si el productor es más rápido que el consumidor y la cola no tiene límite, la memoria crece hasta el fallo. Node lo advierte para streams: sin respetar la contrapresión, bufferiza todo hasta agotar memoria y abortar, y antes de eso degrada el GC. El límite convierte la sobrecarga en una señal explícita.

## Aplica
- Colas en memoria, pools de trabajo, handlers HTTP que encolan, pipelines de streams.

## No aplica
- Cola durable gestionada (broker con límites propios): configura ese límite y la política de rechazo allí.
- Carga acotada por construcción (tres tareas fijas): una cola acotada es ruido.

## Procedimiento
1. Elige capacidad `cap` con un cálculo: presupuesto de memoria de la cola dividido entre el tamaño máximo de un ítem.
2. Elige la política al llenarse, por tipo de productor: cliente HTTP externo, rechazo inmediato con `503` por sobrecarga (o `429` si limitas por cliente, RFC 6585; puede llevar `Retry-After`); productor interno que puede esperar, espera acotada.
3. Si esperas, acota también los productores en espera (`maxWaiters`) y su plazo; si no, mueves el buffer sin límite a promesas pendientes.
4. `push` devuelve el resultado: aceptado, en espera o rechazado; el llamador debe mirarlo.
5. En streams, si `stream.write()` devuelve `false`, no escribas hasta `'drain'`; prefiere `pipeline` (`stream/promises`). `highWaterMark` es un umbral, no un límite estricto de memoria.
6. Apagado ordenado: `server.close()` (deja de aceptar), `queue.close()` (rechaza pushes nuevos), espera a que el consumidor drene hasta un plazo, y solo entonces `server.closeAllConnections()` (después de `close`, para evitar carreras).
7. Registra longitud, rechazos y antigüedad del ítem más viejo.

## Invariantes
- `items.length <= cap` en todo momento.
- `waiters.length <= maxWaiters`.
- Cada `push` se resuelve en aceptado, rechazado o error de cierre, nunca se pierde.
- Tras `close()`, todo ítem aceptado se procesa antes de terminar.
- Ningún productor escribe tras `write() === false` hasta `'drain'`.

## Errores frecuentes
- `queue.push(job)` sobre un array sin tope (ver Contraejemplo).
- Esperar sin límite: el buffer pasa de ítems a promesas y conexiones colgadas.
- Descartar el más antiguo en silencio sin contador ni log.
- Cerrar el proceso con `process.exit()` con trabajo aceptado en la cola.
- Ignorar el retorno de `write()` en un bucle.

## Alternativas y compromisos
- Rechazar: latencia baja y memoria acotada, pero el cliente debe reintentar con backoff; sin disciplina del cliente, el rechazo genera tormenta.
- Bloquear al productor (esperar): sin pérdidas aparentes, pero ata conexiones y memoria del productor y propaga la lentitud hacia arriba.
- Descartar el más viejo/nuevo (load shedding): conserva frescura, pierde trabajo; solo si el dominio lo tolera.
- Cola durable en un broker: sobrevive reinicios, a costa de operar el broker.

## Ejemplo correcto
```js
class BoundedQueue {
  constructor(cap, maxWaiters = 0) { if (cap < 1) throw new RangeError('cap >= 1'); Object.assign(this, { cap, maxWaiters, items: [], waiters: [], takers: [], closed: false }); }
  push(item) {                      // true | false (rechazo) | Promise<true> (espera acotada)
    if (this.closed) throw new Error('cerrada');
    if (this.takers.length) { this.takers.shift()(item); return true; }
    if (this.items.length < this.cap) { this.items.push(item); return true; }
    if (this.waiters.length >= this.maxWaiters) return false;
    return new Promise((res) => this.waiters.push(() => { this.items.push(item); res(true); }));
  }
  async take() {                    // undefined => cerrada y vacía
    if (this.items.length) { const v = this.items.shift(); this.waiters.shift()?.(); return v; }
    if (this.closed) return undefined;
    return new Promise((res) => this.takers.push(res));
  }
  close() { this.closed = true; for (const t of this.takers.splice(0)) t(undefined); }
}
```

## Contraejemplo
```js
const queue = [];                                   // sin límite
const t = setInterval(() => queue.push(Buffer.alloc(1024)), 0.1);   // productor rápido
// consumidor: queue.shift() + await sleep(10) por trabajo
```
Rompe «`items.length <= cap`»: en 500 ms quedaron 390 trabajos en cola sin rechazar ninguno (medido); con carga sostenida acaba en falta de memoria.

## Casos límite
- Con `cap = 2`, `maxWaiters = 1` y un consumidor lento, de cinco pushes: tres aceptados (uno directo al consumidor), uno en espera, uno rechazado (probado).
- Productor esperando al cerrar: sus ítems ya están contados como aceptados; `take()` los libera y se procesan antes de terminar.
- `push` con cola cerrada: lanza error; el productor debe responder 503/«cerrado», no reintentar al instante.
- Un ítem que bloquea al consumidor: la cola llena rechaza a todos; añade timeout por ítem.
- `server.close()` cierra solo conexiones inactivas (Node ≥ 19); las activas siguen hasta terminar o hasta `closeAllConnections()`.

## Verificación
- `queue-rejects-when-full`: con consumidor detenido, el push `cap+maxWaiters+1` devuelve `false`.
- `waiters-bounded`: nunca más de `maxWaiters` promesas pendientes.
- `drain-completes-accepted`: `close()` con ítems pendientes y esperando; el consumidor procesa exactamente los aceptados.
- `producer-honors-drain`: con un writable lento, `write()` devuelve `false` y no se escribe hasta `'drain'`; la memoria no crece.

## Versiones
`server.close()` cierra conexiones inactivas desde Node 19.0; `closeAllConnections()` desde 18.2; `stream/promises.pipeline` desde 15.0 (Node docs). La clase del ejemplo no depende de la versión. Probada en Node 26.13.
