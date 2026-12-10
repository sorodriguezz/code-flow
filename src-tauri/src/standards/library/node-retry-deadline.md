---
id: node-retry-deadline
title: Reintentos con deadline compartido en Node
description: Reintenta fallos transitorios con backoff y jitter dentro de un presupuesto total, propagando la cancelación al I/O.
applies: [typescript, javascript]
files: ["*.ts", "*.tsx", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: distributed-systems.resilience
  version: "2.0.0"
  signals:
    - [retry, retries, retrying, reintento, reintentos, reintentar, backoff, exponential backoff, resiliencia]
    - [deadline, timeout, time out, presupuesto, cancelacion, cancelación, cancel, abort, AbortSignal, upstream, "503", "429", jitter, flaky, transient, transitorio, fetch, "hung request eats whole budget", "429 retry-after", "thundering herd", "retry storm", "per-attempt timeout", "retries exceed timeout", "tormenta de reintentos", "reintentos exceden el timeout", "respeta retry-after", "timeout por intento", "backoff con jitter", "retries pile up"]
  invariant: Un único deadline absoluto (monotónico) cubre todos los intentos y las esperas; no se reinicia por intento. Su AbortSignal llega al I/O y a la espera. Solo se reintenta lo clasificado como transitorio y seguro de repetir (idempotente o con clave). Intentos y backoff están acotados y llevan jitter. No se duerme más allá del deadline. Un timeout deja incierto el efecto remoto. Una sola capa es dueña del reintento.
  related: [typescript-async, distributed-idempotent-consumer, http-idempotency-key]
  verification: [retry-total-budget, retry-cancellation, retry-permanent-no-retry, retry-uncertain-effect]
  reference_query: retry deadline abort signal backoff jitter
  sources: ["https://nodejs.org/api/globals.html", "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", "https://www.rfc-editor.org/rfc/rfc6585.html", "https://www.rfc-editor.org/rfc/rfc9110.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-RETRY-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Fija un único deadline absoluto (monotónico) al entrar que cubra todos los intentos y las esperas; no lo reinicies por intento."
    rationale: "Un timeout nuevo por intento hace que las esperas se sumen y el llamador exceda su presupuesto (medido: 340 ms con presupuesto de 100)."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento de primeros principios: con un timeout por intento las esperas se suman y el total excede el presupuesto (5x50 + 4x20 ms = 330 ms frente a 100 ms; el cuerpo mide 340). No existe fuente normativa; AbortSignal.timeout usa reloj monotónico y no mantiene vivo el proceso (comprobado en Node 26.13). No repetí la medición de 340 ms. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RETRY-001), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Propaga a cada intento y a la espera el AbortSignal del deadline (AbortSignal.any con el del llamador); abortar el padre debe cancelar el intento y la espera en curso."
    rationale: "Sin la señal en el I/O, un intento colgado consume todo el presupuesto y la espera deja un temporizador vivo."
    applies: { any: ["signals", "operation:outbound-http"] }
    related: ["HDP-TSASYNC-005"]
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc de Node (globals) leída: AbortSignal.timeout y AbortSignal.any con la razón de la señal que abortó. Comprobado en Node 26.13: abortar el signal de fetch tras recibir cabeceras hace que lectura del cuerpo rechace con AbortError (cancela el cuerpo), y AbortSignal.timeout rechaza con TimeoutError." }
    sources:
      - { url: "https://nodejs.org/api/globals.html", title: "Node.js: Globals (AbortSignal)", kind: "official", claim: "AbortSignal.timeout(delay) devuelve una señal que aborta tras el retardo y AbortSignal.any(signals) una que aborta cuando cualquiera lo hace, con la razón de la que causó el aborto.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Reintenta solo errores clasificados como transitorios (reset, 429, 503, timeout de conexión) y seguros de repetir (idempotentes o con clave); devuelve sin reintentar los permanentes (400, 401, validación)."
    rationale: "Reintentar toda excepción repite bugs propios y 4xx. Las APIs con efectos secundarios no son seguras de reintentar si no ofrecen idempotencia."
    applies: { any: ["signals", "operation:outbound-http", "operation:error-handling"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí el artículo de AWS (efectos laterales no son seguros de reintentar sin idempotencia) y RFC 9110 sección 9.2.2 (SHOULD NOT reintentar métodos no idempotentes sin garantía). Añadí RFC 9110 como fuente. La clasificación de transitorios (reset, 429, 503, timeout de conexión) es criterio razonable; un timeout tras enviar es incierto (ver HDP-RETRY-006)." }
    sources:
      - { url: "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", title: "Timeouts, retries and backoff with jitter (Amazon Builders' Library)", kind: "official", claim: "Las APIs con efectos secundarios no son seguras de reintentar a menos que ofrezcan idempotencia.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics, sección 9.2.2", kind: "rfc", claim: "Un cliente no debería reintentar automáticamente un método no idempotente salvo que sepa que la semántica es idempotente o pueda detectar que la petición original no se aplicó.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Acota el número de intentos y el backoff (tope), y aplica jitter a la espera (rand() * min(cap, base * 2**n))."
    rationale: "Sin tope los reintentos crecen sin control; sin jitter los clientes se sincronizan y vuelven a la vez."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "AWS (leído) recomienda jitter y limitar el número de reintentos como práctica, no como invariante: con el deadline compartido de HDP-RETRY-001 el bucle ya termina, y el jitter importa con muchos clientes sincronizados. Bajada de MUST/invariant a SHOULD/recommendation. La fórmula rand()*min(cap, base*2**n) es el diseño del cuerpo, no una cita." }
    sources:
      - { url: "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", title: "Timeouts, retries and backoff with jitter (Amazon Builders' Library)", kind: "official", claim: "Recomienda añadir jitter al backoff para repartir los reintentos en el tiempo y limitar el número de reintentos.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-005"
    version: "2.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No duermas más allá del deadline: si la espera calculada es mayor o igual al tiempo restante, relanza el último error."
    rationale: "Dormir pasada la fecha límite no sirve: el resultado ya no interesa al llamador."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "downgraded", note: "Primeros principios: dormir más allá del deadline no produce resultado útil, pero con la señal de HDP-RETRY-002 la espera se aborta igualmente en el deadline; el daño es devolver TimeoutError en vez del último error real y retener recursos hasta entonces. No es un bug de corrección: bajada a SHOULD_NOT/recommendation." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-006"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No reintentes tras un timeout una operación no idempotente sin clave de idempotencia: el servidor pudo aplicarla; informa estado incierto y consulta antes de repetir."
    rationale: "Un timeout deja incierto el efecto remoto; repetirlo puede duplicarlo."
    applies: { any: ["signals", "operation:outbound-http"] }
    related: ["HDP-IDEMK-006", "HDP-IDEMK-007"]
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "AWS (leído): un timeout o fallo no implica que los efectos no ocurrieran; RFC 9110 sección 9.2.2 (leído): SHOULD NOT reintentar automáticamente sin idempotencia o forma de detectar que no se aplicó. El enunciado ya admite la clave y la consulta previa, por eso conserva MUST_NOT/invariant (duplicar efectos). Añadí RFC 9110 como fuente y relación con HDP-IDEMK." }
    sources:
      - { url: "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", title: "Timeouts, retries and backoff with jitter (Amazon Builders' Library)", kind: "official", claim: "Las APIs con efectos secundarios no son seguras de reintentar a menos que ofrezcan idempotencia.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics, sección 9.2.2", kind: "rfc", claim: "Un cliente no debería reintentar automáticamente un método no idempotente salvo que sepa que la semántica es idempotente o pueda detectar que la petición original no se aplicó.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-007"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Prefiere dejar el reintento en una sola capa de la pila (cliente, gateway o servicio); si ya reintenta el SDK o un proxy, configura esa capa en lugar de añadir otra."
    rationale: "Los reintentos independientes por capa se multiplican: AWS cita en su ejemplo de cinco capas un aumento de 243x en la carga sobre la base."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "AWS (leído, 243x con tres reintentos por capa en cinco capas) concluye que «en general, para operaciones de bajo costo, la mejor práctica es reintentar en un único punto» y admite que reintentar en la capa más alta desperdicia trabajo. Es una buena práctica con matices, no un invariante: bajada a SHOULD/recommendation (verificable solo por lectura)." }
    sources:
      - { url: "https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/", title: "Timeouts, retries and backoff with jitter (Amazon Builders' Library)", kind: "official", claim: "Recomienda reintentar en un único punto de la pila; en su ejemplo de cinco capas la carga sobre la base de datos aumenta 243x.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-RETRY-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "En 429 o 503 con Retry-After, úsalo como espera mínima sin superar el deadline; clasifica por res.status, porque fetch no rechaza en esos códigos."
    rationale: "Respetar al servidor evita tormentas de reintentos."
    applies: { any: ["signals", "operation:outbound-http"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "RFC 6585 (429 puede incluir Retry-After) y RFC 9110 sección 15.6.4 y 10.2.3 (503 puede incluirlo; valor HTTP-date o delay-seconds), leídos. Añadí RFC 9110 como fuente para el 503. Comprobado en Node 26.13 que fetch resuelve en 4xx/5xx y solo rechaza por fallos de red, así que hay que clasificar por res.status." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc6585.html", title: "RFC 6585: Additional HTTP Status Codes", kind: "rfc", claim: "La respuesta 429 puede incluir una cabecera Retry-After que indica cuánto esperar antes de una nueva petición.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics, secciones 10.2.3 y 15.6.4", kind: "rfc", claim: "Retry-After admite HTTP-date o delay-seconds y un 503 puede enviarlo para sugerir cuánto esperar antes de reintentar.", status: "verified", reviewed_at: "2026-12-09" }
---
# Reintentos con deadline compartido en Node

## Problema
Un reintento ingenuo multiplica latencia y carga: cada intento trae su propio timeout, las esperas se suman y el llamador excede su presupuesto. AWS advierte que si cada capa reintenta por su cuenta la carga sobre la base de datos puede multiplicarse 243x en su ejemplo, y que lo recomendable es reintentar en un único punto de la pila.

## Aplica
- Llamadas a una dependencia (HTTP, DB, cola) que falla de forma transitoria (reset, 429, 503, timeout de red).
- La operación es idempotente o lleva una clave que el destino respeta.

## No aplica
- Errores permanentes (400, 401, validación): se devuelven sin reintento.
- Operaciones no idempotentes sin clave: no reintentar tras un timeout (ver Casos límite).
- Si ya reintenta el SDK o un proxy, no añadas otra capa; configura esa.

## Procedimiento
1. Captura el deadline al entrar: `end = performance.now() + budgetMs`.
2. Crea la señal: `AbortSignal.any([AbortSignal.timeout(budgetMs), parent])` si el llamador entrega `parent`. Pásala a cada intento (`fetch(url, { signal })`) y a la espera.
3. Ejecuta el intento. Si `signal.aborted`, relanza el error: no es transitorio.
4. Clasifica: reintenta solo códigos configurados (reset, 429, 503, timeout de conexión); lo demás se relanza.
5. Si `n >= max`, relanza.
6. Calcula la espera con jitter total: `rand() * min(cap, base * 2**n)`.
7. Si la espera `>= end - performance.now()`, relanza el último error; dormir más allá del deadline no sirve.
8. Duerme con una promesa que escuche `signal` (limpia el temporizador al abortar). Vuelve al paso 3.
9. En 429 o 503 puede venir `Retry-After` (`HTTP-date / delay-seconds`, RFC 9110 §10.2.3, leído): úsalo como mínimo de espera sin superar el deadline. `fetch` no rechaza en 503/429: clasifica por `res.status`.
10. Si una sola llamada puede colgarse, dale tope propio: `AbortSignal.any([overall, AbortSignal.timeout(perAttemptMs)])` por intento; si no, un intento colgado consume todo el presupuesto.

## Invariantes
- Tiempo total ≤ budgetMs más el costo de cancelar.
- Número de llamadas ≤ max.
- Abortar el padre cancela intento y espera en curso.
- Un error permanente produce exactamente una llamada.
- Cada espera ≤ cap y queda dentro del deadline.

## Errores frecuentes
- Timeout nuevo por intento (ver Contraejemplo).
- `Promise.race` con un temporizador: el I/O perdedor sigue vivo mientras empieza el siguiente.
- Reintentar toda excepción, incluido 4xx o un bug propio.
- Backoff sin jitter: los clientes se sincronizan y vuelven a la vez.
- Reintentar en cliente, gateway y servicio a la vez.

## Alternativas y compromisos
- Limitar reintentos con un token bucket local (AWS lo propone frente a circuit breakers): evita tormentas, pero descarta reintentos útiles cuando se agotan los tokens.
- Diferir a una cola con reentrega: libera al llamador, a costa de respuesta asíncrona y dedup en el consumidor.
- Jitter «equal» o decorrelacionado: no se verificó en una fuente primaria; la fórmula usada aquí es mi diseño.

## Ejemplo correcto
```js
const sleep = (ms, signal) => new Promise((res, rej) => {
  if (signal.aborted) return rej(signal.reason);
  const onAbort = () => { clearTimeout(t); rej(signal.reason); };
  const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); res(); }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});
async function withRetry(op, { budgetMs, max = 4, base = 100, cap = 2000, isTransient, rand = Math.random, parent }) {
  const end = performance.now() + budgetMs;
  const signal = AbortSignal.any([AbortSignal.timeout(budgetMs), ...(parent ? [parent] : [])]);
  for (let n = 1; ; n++) {
    try { return await op(signal, n); }
    catch (e) {
      if (signal.aborted || n >= max || !isTransient(e)) throw e;
      const delay = rand() * Math.min(cap, base * 2 ** n);        // jitter total
      if (delay >= end - performance.now()) throw e;               // no duermas más allá del deadline
      await sleep(delay, signal);
    }
  }
}
```

## Contraejemplo
```js
async function retry(op) {                      // el llamador solo tiene 100 ms
  for (let n = 1; ; n++) {
    try { return await op(); }                  // op crea AbortSignal.timeout(50) cada vez
    catch (e) { if (n === 5) throw e; await sleep(20); }
  }
}
```
Rompe «tiempo total ≤ presupuesto»: con intentos de 50 ms y esperas de 20 ms rindió tras 340 ms medidos (5 intentos, presupuesto 100).

## Casos límite
- Timeout de una petición no idempotente: el servidor pudo aplicarla. Reintenta solo con clave de idempotencia (ver `http-idempotency-key`); si no, informa estado incierto y consulta antes de repetir.
- Aborto durante la espera: la promesa de espera rechaza con `signal.reason` y no queda temporizador vivo.
- `AbortSignal.timeout` rechaza con un `TimeoutError` (medido en Node 26); distinguirlo del aborto del padre por `reason.name`.
- Abortar `fetch` tras recibir cabeceras cancela también la lectura del cuerpo (medido en Node 26.13: `reader.read()` rechaza con `AbortError`).
- `Retry-After` mayor que el tiempo restante: relanza ya.
- Medido en Node 26: `AbortSignal.timeout` no mantiene vivo el proceso; el I/O pendiente sí.

## Verificación
- `retry-total-budget`: con reloj/`rand` inyectados, intentos que fallan siempre; afirma tiempo total ≤ presupuesto y llamadas ≤ max.
- `retry-cancellation`: aborta el padre durante la espera; afirma rechazo inmediato con la razón del padre y 1 llamada.
- `retry-permanent-no-retry`: error no transitorio, exactamente 1 llamada.
- `retry-uncertain-effect`: timeout en operación sin clave no se reintenta.

## Versiones
`AbortSignal.timeout`: Node ≥ 17.3 / 16.14; `AbortSignal.any`: ≥ 20.3 / 18.17; `signal.throwIfAborted`: ≥ 17.3. En Node más antiguo usa un `AbortController` y `setTimeout` propios (limpiando el temporizador). Probado en Node 26.13.
