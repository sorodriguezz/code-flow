---
id: node-event-loop-cpu-blocking
title: Trabajo CPU sin bloquear el event loop de Node
description: Trocea con setImmediate o mueve a worker_threads el cómputo largo, y mide el retraso del loop en vez de suponerlo.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.mjs", "*.cjs"]
origin: codeflow
unit:
  domain: languages.node.runtime
  version: "1.0.0"
  signals:
    - [event loop, "event-loop", bloquea, bloqueado, blocking, blocked, cpu-bound, worker_threads, worker thread, setImmediate, nextTick, monitorEventLoopDelay]
    - [cpu, cómputo, computo, pesado, heavy, loop sync, "se congela", freezes, latencia, latency, "p99", "health check times out under load", "setInterval fires late", "event loop lag", "regex catastrophic backtracking", "pbkdf2Sync in handler", "p99 spikes while parsing", "el servidor deja de responder", "setInterval se atrasa", "lag del event loop", "JSON.parse grande congela", "demás peticiones esperan", "every other request hangs"]
  invariant: Un trabajo CPU largo en el hilo principal retrasa timers, I/O y otras peticiones por su duración completa. Trocéalo y cede con setImmediate (macrotarea) o muévelo a un worker_threads; await Promise.resolve() y process.nextTick no ceden al loop y el bucle sigue monopolizándolo. Mide con monitorEventLoopDelay (en nanosegundos) arrancado con el loop ya en marcha. Transferir un ArrayBuffer lo desacopla del emisor; clonar objetos grandes bloquea al emisor.
  related: [node-streams-backpressure, benchmarking-methodology]
  verification: [loop-delay-bounded, yield-uses-macrotask]
  sources: ["https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop", "https://nodejs.org/api/perf_hooks.html", "https://nodejs.org/api/worker_threads.html", "https://nodejs.org/api/timers.html", "https://nodejs.org/api/process.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-NODECPU-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No ejecutes en el hilo principal de un servidor cómputo síncrono largo ni APIs síncronas costosas (pbkdf2Sync, zlib síncrono, fs síncrono, JSON.parse de megabytes, regex con backtracking): trocea y cede, o muévelo a un worker."
    rationale: "Mientras un bucle largo ocupa el hilo no avanzan timers, I/O ni otras peticiones: el síntoma es p99 alto con un núcleo al 100 %, no un error."
    applies: { any: ["signals", "operation:async-blocking", "operation:http-handler"] }
    exceptions:
      - { id: "one-shot-batch", when: "script batch de un solo uso sin otras tareas concurrentes", requires: "que no atienda peticiones ni mantenga timers que deban disparar" }
      - { id: "startup-before-serving", when: "lectura o cálculo síncrono durante el arranque, antes de que el proceso acepte tráfico o arme timers", requires: "que no se repita por petición ni bloquee a otras tareas ya en marcha" }
    related: ["HDP-TSASYNC-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Guía oficial «Don't Block the Event Loop» leída: en un servidor no usar crypto.pbkdf2Sync/randomBytes sync, zlib sync, fs síncrono ni child_process sync; JSON.parse/stringify grandes y regex vulnerables también bloquean. Añadí la excepción de arranque (config leída antes de servir), que la guía implica al hablar de servidores; se solapa con HDP-TSASYNC-003 (relacionada)." }
    sources:
      - { url: "https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop", title: "Node.js: Don't Block the Event Loop", kind: "official", claim: "Indica no usar en un servidor las APIs síncronas de crypto, zlib, fs y child_process, y que JSON.parse/stringify y las regex vulnerables pueden bloquear el Event Loop.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Cuando trocees, cede al loop con una macrotarea (await setImmediate de node:timers/promises, o un timer); no uses await Promise.resolve() ni process.nextTick, que no ceden al loop."
    rationale: "Las colas de microtareas y nextTick se vacían por completo antes de continuar el loop: el bucle sigue monopolizándolo (medido: 0 ticks del timer en 500 ms)."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc del event loop leída: process.nextTick vacía su cola antes de seguir el loop y recursivo deja sin servicio al I/O; setImmediate corre en la fase check; la guía particiona con setImmediate. Reproducido en Node 26.13 (100 trozos de 5 ms con un setInterval de 10 ms): microtarea 0 ticks, nextTick 0 ticks, setImmediate 50 ticks." }
    sources:
      - { url: "https://nodejs.org/en/learn/asynchronous-work/event-loop-timers-and-nexttick", title: "Node.js: The Node.js Event Loop", kind: "official", claim: "process.nextTick ejecuta sus callbacks antes de que el loop continúe y llamadas recursivas pueden dejar sin servicio al I/O; setImmediate corre en la fase check tras poll.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop", title: "Node.js: Don't Block the Event Loop", kind: "official", claim: "El particionado del trabajo cede al Event Loop con setImmediate entre trozos.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Limita cada trozo síncrono a un presupuesto de tiempo acordado (p. ej. 8-10 ms) antes de ceder."
    rationale: "El retraso máximo del loop es del orden del trozo: con trozos de 8 ms el p99 medido fue de 16 ms."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de presupuesto por trozo (8-10 ms) de CodeFlow, ajustable por proyecto; la cifra del p99 de 16 ms es medición del cuerpo que no repetí. Sin fuente externa ni hace falta." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si usas worker_threads para CPU (trabajo indivisible o multinúcleo; también valen un proceso hijo o una API asíncrona del threadpool), registra 'error' y 'exit' en cada Worker, acota el pool (os.availableParallelism()) y termina o reutiliza cada Worker."
    rationale: "Un Worker sin handler de 'error' convierte su excepción en uncaughtException del hilo principal (reproducido en Node 26.13) y sin límite agota recursos. El troceo no usa más núcleos; el worker sí."
    applies: { any: ["signals"] }
    related: ["HDP-NODECPU-005"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Doc de worker_threads leída: el evento 'error' se emite si el worker lanza una excepción no capturada. Reproducido en Node 26.13: sin listener, esa excepción llega como uncaughtException al hilo principal (el rationale decía que se «pierde»: era incorrecto). Además el enunciado imponía worker como única vía; la guía oficial también admite addon, proceso hijo o cluster, así que lo reformulé como condicional a usar Worker." }
    sources:
      - { url: "https://nodejs.org/api/worker_threads.html", title: "Node.js: Worker threads", kind: "official", claim: "Los workers son útiles para operaciones JavaScript intensivas en CPU.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-005"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No crees un proceso hijo ni un worker por petición sin límite: usa un pool acotado."
    rationale: "Se pueden recibir peticiones más rápido de lo que se crean y gestionan los hijos, y el servidor puede convertirse en una fork bomb."
    applies: { any: ["signals", "operation:http-handler"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Guía oficial leída: «no crees un proceso hijo por cada cliente; puedes recibir peticiones más rápido de lo que creas y gestionas hijos y el servidor se vuelve una fork bomb». La guía habla de procesos hijo; extenderlo a Workers es analogía sólida (cada Worker cuesta un isolate y memoria), por eso el enunciado dice «un pool acotado»." }
    sources:
      - { url: "https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop", title: "Node.js: Don't Block the Event Loop", kind: "official", claim: "Advierte que no se debe crear un proceso hijo por cada cliente porque el servidor puede convertirse en una fork bomb.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No envíes por postMessage objetos enormes: transfiere el ArrayBuffer en la transferList o comparte un SharedArrayBuffer; la clonación bloquea al emisor y duplica memoria."
    rationale: "Medido en Node 26.13: 256 MiB sin transferir bloquean decenas de ms (26 ms en una repetición, ~70 en otra); transferir tarda ~0 ms y deja byteLength 0; 1e6 objetos tardan 100-170 ms de clonado."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc de worker_threads leída: ArrayBuffer en transferList se mueve y queda inutilizable en el emisor, fuera de ella se copia, y SharedArrayBuffer no puede ir en transferList. Re-medí en Node 26.13 y las cifras varían con la máquina (26 ms y 113 ms vs ~70 y ~171 del rationale), así que las di como rango." }
    sources:
      - { url: "https://nodejs.org/api/worker_threads.html", title: "Node.js: Worker threads", kind: "official", claim: "Un ArrayBuffer en transferList se mueve y queda inutilizable en el emisor; uno fuera de ella se copia; SharedArrayBuffer no puede ir en transferList.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No uses un worker para trabajo de I/O (red, disco): ya es asíncrono."
    rationale: "El worker añade arranque y serialización sin ganancia."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc de worker_threads leída: los Workers no ayudan mucho con trabajo intensivo en I/O y el I/O asíncrono integrado es más eficiente. SHOULD_NOT/convention correcto." }
    sources:
      - { url: "https://nodejs.org/api/worker_threads.html", title: "Node.js: Worker threads", kind: "official", claim: "Los workers no ayudan mucho con trabajo intensivo en I/O; el I/O asíncrono integrado de Node es más eficiente.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NODECPU-008"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Mide el retraso del loop con monitorEventLoopDelay (valores en nanosegundos), habilitado con el loop ya en marcha; si mides a mano con un temporizador, usa performance.now() y no Date.now()."
    rationale: "Habilitado en el primer tick y con bloqueo inmediato, max reportó ~11 ms aunque hubo 500 ms de bloqueo."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc de perf_hooks leída (monitorEventLoopDelay desde v11.10.0, resolution 10 ms, nanosegundos). Reproducido en Node 26.13: habilitado y con bloqueo de 500 ms en el primer tick max = 11 ms; habilitado y tras esperar un timer max = 509 ms. Quité la prohibición de Date.now(): medir deriva de un setInterval con reloj propio también funciona si es performance.now(). Fuente pasada a verified." }
    sources:
      - { url: "https://nodejs.org/api/perf_hooks.html", title: "Node.js: Performance hooks", kind: "official", claim: "perf_hooks.monitorEventLoopDelay existe desde v11.10.0 y devuelve un histograma del retraso del event loop con resolution por defecto de 10 ms; lowest y highest se expresan en nanosegundos.", status: "verified", reviewed_at: "2026-12-09" }
---
# Trabajo CPU sin bloquear el event loop de Node

## Problema
El código JavaScript de la aplicación corre en un solo hilo. Mientras un bucle largo ocupa el hilo, nada más avanza: ni timers, ni callbacks de I/O, ni otras peticiones. El síntoma es latencia p99 alta con CPU de un núcleo al 100 %, no un error.

## Aplica
- Servidores HTTP, CLIs interactivos o apps Electron con cálculo síncrono de cientos de ms: parseo de archivos grandes, hashing, compresión síncrona, ordenar o agregar millones de filas, `JSON.parse` de megabytes.
- Cuando se pide «que no se congele» o se observa un retraso del loop.

## No aplica
- Scripts batch de un solo uso sin otras tareas concurrentes: bloquear es inocuo.
- Trabajo de I/O (red, disco): ya es asíncrono; un worker no ayuda (la doc de `worker_threads` indica que no sirven mucho para I/O).
- Cómputo muy corto por llamada: trocear y ceder cuesta más que el trabajo.

## Procedimiento
1. Confirma el problema: `const h = monitorEventLoopDelay({ resolution: 10 }); h.enable()` y lee `h.percentile(99)`/`h.max` (nanosegundos). Habilítalo cuando el loop ya esté corriendo, no en el primer tick del módulo.
2. Si el trabajo es divisible: procésalo por presupuesto de tiempo (p. ej. 8 ms) y entre trozos `await setImmediate()` de `node:timers/promises` (o `setImmediate(cb)`), que programa tras los callbacks de I/O.
3. Si es indivisible (una llamada nativa/`JSON.parse` grande, regex pesada) o debe usar varios núcleos: `new Worker(url, { workerData })`, resultado por `parentPort.postMessage` y `worker.once('message'|'error')`.
4. Datos binarios grandes: `postMessage(msg, [buffer])` para transferir (el emisor pierde acceso) o `SharedArrayBuffer` para compartir.
5. Reutiliza workers (pool acotado a `os.availableParallelism()`) si hay muchas tareas; crea uno por tarea solo si cada tarea dura mucho más que el arranque (medido 5–10 ms).
6. Repite la medición: p99 del retraso debe bajar a ~ el presupuesto del trozo.

## Invariantes
- Ningún trozo síncrono excede el presupuesto de bloqueo acordado (p. ej. 10 ms).
- La cesión es una macrotarea (`setImmediate`/timer/I/O); `nextTick` y microtareas no cuentan.
- Un buffer transferido tiene `byteLength === 0` en el emisor.
- Todo `Worker` tiene handlers de `'error'`/`'exit'` y se termina o reutiliza.

## Errores frecuentes
- Ceder con `await Promise.resolve()` o `process.nextTick`: las colas de microtareas y nextTick se vacían por completo antes de continuar el loop.
- Trocear y olvidar que el total de CPU sigue en un hilo: el throughput no sube; solo la latencia de los demás.
- Enviar a un worker un objeto enorme por `postMessage`: la clonación estructurada bloquea al emisor y duplica memoria.
- Un proceso hijo por petición: la guía oficial lo desaconseja (fork bomb); con Workers, usa un pool acotado.
- Medir a mano con `Date.now()` (no monotónico) en vez de usar el histograma o `performance.now()`.

## Alternativas y compromisos
- Troceo: sin hilos ni serialización, pero no usa más núcleos y alarga la duración total.
- Worker: usa varios núcleos y aísla el hilo principal, pero cuesta serializar datos (o compartir memoria con sincronización) y arrancar.
- Proceso hijo/servicio aparte: máximo aislamiento, mayor costo de IPC y despliegue.

## Ejemplo correcto
```js
import { setImmediate as yieldToLoop } from 'node:timers/promises';

async function sumSlices(items, budgetMs = 8) {
  let total = 0, i = 0;
  while (i < items.length) {
    const deadline = performance.now() + budgetMs;
    while (i < items.length && performance.now() < deadline) total += Math.sqrt(items[i++]);
    await yieldToLoop(); // macrotarea: atiende timers e I/O
  }
  return total;
}
// Con un setInterval(…, 10) vivo y 5e7 elementos, medido en v26.13: p99 del retraso
// del loop 16 ms (resolution 10 + trozo de 8 ms); el timer sigue disparando.
```

## Contraejemplo
```js
const spin = (ms) => { const t = performance.now(); while (performance.now() - t < ms); };
let ticks = 0;
const iv = setInterval(() => ticks++, 10);
for (let i = 0; i < 100; i++) {
  spin(5);                                       // 500 ms de CPU en trozos de 5 ms
  await new Promise((r) => process.nextTick(r)); // «cede»
}
console.log(ticks); // medido en v26.13: 0
clearInterval(iv);
```
Rompe la invariante de cesión: el timer no disparó en 500 ms (con `await Promise.resolve()` también 0; con `setImmediate`, ~50). `monitorEventLoopDelay` registró `max` ≈ 510 ms.

## Casos límite
- `monitorEventLoopDelay` habilitado y bloqueo inmediato en el primer tick del módulo: `max` reportó ~11 ms aunque hubo 500 ms de bloqueo; medido, se corrige habilitándolo y esperando un timer antes de empezar.
- Un bloqueo único de 500 ms con `resolution: 10`: `max` y `p99` ≈ 503 ms.
- `setImmediate` dentro de un callback de `setImmediate` se ejecuta en la siguiente iteración del loop, no en la misma (doc de Timers).
- `postMessage(a)` sobre `Uint8Array` de 256 MiB sin transfer: decenas de ms (26-70 según la máquina) bloqueando al emisor y copia; con `[a.buffer]`: ~0 ms y `a.byteLength === 0`; con `SharedArrayBuffer`: ~0 ms y accesible desde ambos (no puede ir en `transferList`).
- 1e6 objetos `{i, s}` por `postMessage`: 110-170 ms de clonado bloqueante (varía con la máquina).
- Un `ArrayBuffer` dentro de `value` pero fuera de `transferList` se copia, no se mueve.

## Verificación
- `loop-delay-bounded`: con un `setInterval` de 10 ms y el cálculo en marcha, afirmar que el p99 de `monitorEventLoopDelay` (en ns) < 3× el presupuesto y que el interval disparó ≥ 40 veces por segundo de cálculo.
- `yield-uses-macrotask`: variante que cede con `nextTick`; afirmar 0 ticks del timer durante el cálculo (la prueba debe fallar si alguien cambia `setImmediate` por una microtarea).
- Worker: afirmar que el resultado llega por `'message'`, que un `throw` en el worker rechaza por `'error'` y que el buffer transferido queda con `byteLength === 0`.

## Versiones
- `monitorEventLoopDelay`: desde v11.10.0; las opciones `samplePerIteration` (v26.5.0 y v24.19.0) y `lowest`/`highest`/`figures` (v26.11.0) solo existen en Node 26 reciente. En 22/24 usa solo `resolution` (por defecto 10 ms) y compara modos de muestreo por separado.
- `worker_threads` estable en 22/24/26; desde v21.0.0 una transferencia con objeto no transferible lanza error.
- `performance.eventLoopUtilization()` existe desde v14.10.0 y sirve para ver saturación, no latencia por petición.
- Probado en Node v26.13.0.
