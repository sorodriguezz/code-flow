---
id: check-then-act-races-node
title: Carreras comprobar-y-actuar en Node (await entre medias)
description: Evita que dos tareas asíncronas intercaladas pasen la misma comprobación usando single-flight o serialización por clave.
applies: [typescript, javascript]
files: ["*.ts", "*.tsx", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: runtime.node.concurrency
  version: "1.0.0"
  signals:
    - [node, nodejs, async, await, promise, "event loop", asincrono, asíncrono]
    - [race, "race condition", "condición de carrera", "condicion de carrera", "check-then-act", "single-flight", singleflight, "doble ejecución", "ejecuta dos veces", "por clave", "per key", dedupe, "in-flight", "se llama dos veces", "called twice concurrently", "cache stampede", "thundering herd", "promesa compartida", "varias peticiones simultáneas", "same key all miss", "dos peticiones simultáneas"]
  invariant: "Node ejecuta JavaScript en un hilo, pero cada await cede el turno. Comprobar y actuar solo es atómico si no hay await entre ambos. Si lo hay, registra la promesa pendiente en un Map ANTES de esperar (single-flight) o encola por clave, y límpialo en finally. Esto no protege entre procesos, worker_threads con memoria compartida ni estado externo (BD, archivos): ahí hace falta una operación atómica del almacén."
  related: [typescript-async, optimistic-concurrency-version-check, sqlite-transactions-and-busy, distributed-idempotent-consumer]
  verification: [single-flight-dedupes, per-key-serialized, rejection-clears-entry]
  sources: ["https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick", "https://nodejs.org/api/worker_threads.html", "https://nodejs.org/api/cluster.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-RACE-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No dejes un await entre comprobar y actuar sobre el mismo estado en memoria compartido (caché, saldo, contador) asumiendo atomicidad: usa single-flight o una cola por clave."
    rationale: "Cada await cede el turno: dos llamadas pasan la misma comprobación antes de que alguna escriba (medido: calls === 2 y saldo 70 en vez de 40). Solo es atómico si no hay await entre ambos."
    applies: { any: ["signals", "operation:resource-management"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Semántica de run-to-completion del modelo de promesas: entre dos await otras tareas pueden correr. Reproducido el contraejemplo en Node 26.13: calls === 2 y saldo 70 (esperado 40). Sin fuente normativa citada; la justificación es la prueba local. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RACE-001), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "En single-flight, inserta la promesa pendiente en el Map de forma síncrona antes del primer await y comparte la promesa, no el resultado; N llamadas concurrentes con la misma clave ejecutan el trabajo una vez."
    rationale: "Cachear el valor tras el await en vez de la promesa antes de él deja la ventana abierta y duplica el trabajo."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Reproducido el ejemplo del cuerpo en Node 26.13: tres llamadas concurrentes con la misma clave ejecutan el trabajo 1 vez y el mapa queda vacío (size 0). Insertar la promesa antes del primer await es lo que cierra la ventana. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RACE-002), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Limpia la entrada del mapa de pendientes con finally, tanto en éxito como en rechazo; una operación fallida no debe quedar cacheada para siempre ni envenenar a las siguientes."
    rationale: "Un delete solo en el camino feliz deja la promesa fallida en el mapa y toda llamada posterior recibe el mismo rechazo."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Reproducido en Node 26.13: tras un rechazo, con finally el mapa queda con size 0 y no hay unhandledRejection porque el llamador consume la promesa devuelta por finally. Sin finally la promesa fallida quedaría cacheada. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RACE-003), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-004"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "En una cola por clave, encadena las operaciones (prev.catch(() => {}).then(fn)) para que no se solapen y mantengan el orden de llegada, y borra la entrada del mapa cuando sea la última."
    rationale: "Las operaciones de leer-modificar-escribir con await interno deben ejecutarse una tras otra; capturar el rechazo previo evita que un fallo bloquee la cola."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Reproducido en Node 26.13: tres escrituras con await interno sobre la misma clave, encadenadas con prev.catch(()=>{}).then(fn), dan saldo 40 (sin cola daba 70) y el mapa de colas queda vacío. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RACE-004), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-005"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No llames a la cola por clave desde dentro de su propia fn con la misma clave esperando el resultado: la operación se bloquea a sí misma (deadlock)."
    rationale: "La operación interna espera a que termine la externa, que a su vez la espera."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Reproducido en Node 26.13: serialize('k', ...) que espera otra serialize con la misma clave queda pendiente (sigue sin resolverse a los 300 ms). Es un deadlock determinista, no un asunto de estilo: autoridad corregida de convention a invariant (la severidad MUST_NOT no cambia). Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-RACE-005), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-006"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si el estado vive fuera del proceso o se comparte entre procesos (cluster, réplicas, worker_threads con memoria compartida), usa una operación atómica del almacén (UPDATE condicional, UPSERT; en archivos, creación exclusiva con flag 'wx'): single-flight y colas por clave no lo protegen."
    rationale: "Cada proceso tiene su propio mapa de pendientes. cluster crea procesos separados; worker_threads solo comparte memoria con SharedArrayBuffer (un ArrayBuffer se transfiere, no se comparte) y el resto se clona."
    applies: { any: ["signals", "operation:sql"] }
    related: ["HDP-OCC-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Docs de worker_threads, cluster y fs leídas: cluster crea procesos hijo; worker_threads comparte solo SharedArrayBuffer o transfiere ArrayBuffer; fs documenta que comprobar con access y luego open es una carrera y que 'wx' (O_EXCL) falla si la ruta existe (no fiable en sistemas de archivos de red). Añadí 'wx' como operación atómica de archivo, aclaré que transferir no es compartir y relacioné con HDP-OCC-001." }
    sources:
      - { url: "https://nodejs.org/api/worker_threads.html", title: "Node.js: Worker threads", kind: "official", claim: "A diferencia de child_process o cluster, worker_threads puede compartir memoria mediante ArrayBuffer transferidos o SharedArrayBuffer; un ArrayBuffer fuera de transferList se copia y los demás valores se clonan.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://nodejs.org/api/cluster.html", title: "Node.js: Cluster", kind: "official", claim: "El módulo cluster crea procesos hijo que comparten puertos de servidor; no comparten memoria de JavaScript.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-RACE-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Trata como solo lectura el resultado compartido de single-flight y pon timeout a una fn que pueda no resolver nunca."
    rationale: "Todos los llamadores reciben la misma referencia; una fn que no resuelve deja la entrada en el mapa para siempre."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Primeros principios: single-flight entrega la misma referencia a todos los llamadores (una mutación afecta a los demás) y una promesa que nunca resuelve deja la clave en el mapa. SHOULD/convention adecuado." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
---
# Carreras comprobar-y-actuar en Node (await entre medias)

## Problema
Node usa un único hilo de JavaScript, y de ahí sale la falsa tranquilidad. Pero `await` suspende la función y deja correr otras tareas. Entre `if (!cache.has(k))` y `cache.set(k, ...)` con un `await` en medio, dos llamadas pasan la comprobación antes de que ninguna escriba: se duplica el trabajo o se pierden actualizaciones.

## Aplica
- Cachés y memoización asíncronas, inicialización perezosa (`conexión`, `token`), deduplicación de peticiones.
- Leer-modificar-escribir sobre estado en memoria con I/O en medio (saldos, contadores, colas).

## No aplica
- Comprobar y actuar sin ningún `await` entre medias: es atómico en un hilo, no necesita candado.
- Estado compartido entre procesos (`cluster`) o fuera del proceso: esto no lo resuelve, usa el almacén (ver `optimistic-concurrency-version-check`).

## Procedimiento
1. Localiza el patrón: lectura de estado, `await`, escritura del mismo estado dependiente de la lectura.
2. Si basta con que el trabajo se haga una vez (carga, inicialización): single-flight. Guarda la promesa, no el resultado: `p = inflight.get(k) ?? start(); inflight.set(k, p)` de forma síncrona antes de cualquier await; `finally(() => inflight.delete(k))`.
3. Si cada operación debe ejecutarse y en orden (saldos): cola por clave encadenando promesas: `run = prev.catch(() => {}).then(fn)`; guarda la cola; borra la entrada cuando sea la última.
4. Las dos variantes capturan el rechazo: una operación fallida no debe envenenar a las siguientes ni quedarse cacheada para siempre.
5. Tras resolver, el resultado compartido se trata como solo lectura (todos los llamadores reciben la misma referencia).
6. Si el estado vive fuera del proceso, convierte comprobar+actuar en una sola operación atómica del almacén.

## Invariantes
- La entrada de `inflight` se inserta de forma síncrona, antes del primer await.
- Para N llamadas concurrentes a la misma clave en single-flight, el trabajo subyacente se ejecuta una vez.
- En la cola por clave, las operaciones de una misma clave nunca se solapan y mantienen el orden de llegada.
- Tras éxito o rechazo, el mapa de pendientes queda sin esa clave.

## Errores frecuentes
- Cachear el valor tras el await en vez de la promesa antes de él.
- `delete` solo en el camino feliz: un rechazo deja la promesa fallida cacheada.
- Usar un `Map<string, boolean>` "ocupado" que se marca después del await.
- Creer que `async` en una sola máquina es seguro: `cluster` son procesos separados que no comparten memoria y `worker_threads` no comparte variables: solo memoria explícita (`SharedArrayBuffer`) y copias por mensaje.
- Serializar con un único candado global: sin necesidad, bloquea claves independientes.

## Alternativas y compromisos
- Cola por clave: garantiza orden y ejecución de cada operación, pero la latencia crece con la cola y el estado en memoria se pierde al reiniciar.
- Single-flight: barato, pero un llamador cancelado puede cancelar a todos si comparten `AbortSignal`; no ordena escrituras.
- Mover la decisión a la BD (UPDATE condicional, UPSERT): sirve entre procesos, al costo de ir a la BD.
- Archivos: crear con el flag `'wx'` (falla si existe) en vez de `access` y luego `open`; la doc de `fs` marca esa secuencia como carrera y avisa de que `'wx'` puede no funcionar en sistemas de archivos de red.

## Ejemplo correcto
```js
const inflight = new Map();
function singleFlight(key, fn) {
  let p = inflight.get(key);
  if (!p) { p = fn().finally(() => inflight.delete(key)); inflight.set(key, p); }
  return p;
}
const tails = new Map();
function serialize(key, fn) {
  const prev = tails.get(key) ?? Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  tails.set(key, tail);
  tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
  return run;
}
```

## Contraejemplo
```js
const cache = new Map(); let calls = 0;
const load = async k => { calls++; await sleep(5); return k + '!'; };
async function get(k) { if (!cache.has(k)) cache.set(k, await load(k)); return cache.get(k); }
await Promise.all([get('a'), get('a')]); // calls === 2
let bal = 100;
const w = async n => { const b = bal; await sleep(3); bal = b - n; };
await Promise.all([w(10), w(20), w(30)]); // bal === 70, esperado 40
```
Rompe: la escritura depende de una lectura anterior al await; los tres leen 100 y el último gana.

## Casos límite
- `finally` crea una promesa nueva: si nadie atiende su rechazo, hay `unhandledRejection`; devuelve la promesa que ya consume el llamador.
- Single-flight con claves que no se repiten nunca: el mapa no crece porque se limpia en `finally`; pero con un fn que nunca resuelve, se queda para siempre (usa timeout).
- Re-entrada: si `fn` de una cola por clave llama a `serialize` con la misma clave y la espera, se bloquea a sí misma (deadlock).
- `process.nextTick` recursivo no cede al bucle de I/O; no lo uses para "dar el turno".
- Dos instancias de la app (cluster, réplicas): cada una tiene su propio `inflight`.

## Verificación
- `single-flight-dedupes`: lanza 3 llamadas concurrentes con la misma clave y afirma una sola ejecución y el mismo resultado; con claves distintas, dos ejecuciones.
- `per-key-serialized`: tres escrituras con await interno sobre la misma clave dan el saldo exacto (40) y el orden de llegada; sin cola da 70.
- `rejection-clears-entry`: la primera llamada rechaza; afirma que `inflight.size === 0` y que la siguiente vuelve a ejecutar.

## Versiones
- Independiente de la versión de Node: depende de la semántica de promesas y del modelo de un hilo del bucle de eventos.
- `worker_threads`: solo comparte memoria explícita (`SharedArrayBuffer`); el resto se clona o se transfiere. `cluster`: procesos separados.
