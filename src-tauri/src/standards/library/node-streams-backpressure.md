---
id: node-streams-backpressure
title: Streams de Node con contrapresión y cierre correcto
description: Mantiene la memoria acotada y propaga errores y cierre al encadenar streams, con pipeline y respetando write() == false.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.mjs", "*.cjs"]
origin: codeflow
unit:
  domain: languages.node.streams
  version: "1.0.0"
  signals:
    - [stream, streams, pipe, pipeline, writable, readable, transform, backpressure, contrapresión, contrapresion, createReadStream, createWriteStream]
    - [drain, highWaterMark, memoria, memory, oom, fuga, leak, "write()", "writableLength", "out of memory piping file", "RSS grows while writing", "write returned false", "ERR_STREAM_PREMATURE_CLOSE", "file descriptor leak after error", "upload to slow client", "memoria crece al escribir", "descriptor abierto tras error", "copiar archivo grande", "archivo grande a un socket lento"]
  invariant: Ante write() === false no escribas más hasta 'drain' (o usa pipeline, que lo hace). Une streams con stream.pipeline o stream/promises, no con pipe() a mano, porque pipe() no destruye el destino si la fuente falla. Un loop que ignora el false acumula todo en memoria (writableLength crece sin tope). highWaterMark es un umbral, no un límite. once(w,'drain') no se resuelve si w se destruye sin error.
  related: [typescript-async, node-event-loop-cpu-blocking]
  verification: [stream-memory-bounded, stream-error-destroys-all]
  sources: ["https://nodejs.org/api/stream.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-STREAM-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No llames a write() de nuevo tras un false hasta que se emita 'drain' (if (!w.write(c)) await once(w, 'drain')); ignorar el retorno en un bucle acumula todo en memoria."
    rationale: "write() nunca rechaza: sigue guardando chunks (medido: 100 MB en writableLength con un destino lento) y devuelve false solo como aviso."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "bounded-small-total", when: "el volumen total que se escribirá es pequeño y acotado por diseño (unas pocas líneas, un JSON de KB)", requires: "que el total quepa sin problema en memoria aunque write() devuelva false" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc de Node leída: tras write() === false hay que esperar 'drain'; si no, Node bufferiza hasta agotar la memoria y aborta. Reproducido en Node 26.13: 100 000 write() de 1 KiB ignorando false dejan writableLength = 102400000. Añadí excepción para escrituras pequeñas y acotadas, donde ignorar el false es inocuo." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "Una vez que write() devuelve false no se deben escribir más chunks hasta 'drain'; si se ignora, Node bufferiza hasta agotar la memoria y entonces aborta.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Une streams con stream.pipeline o stream/promises, no con pipe() a mano: pipe() no destruye el destino si la fuente falla y retiene el descriptor."
    rationale: "Con pipe(), un error de la fuente deja el destino abierto (medido: dst.destroyed === false); pipeline destruye toda la cadena y rechaza."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "pipe-with-manual-destroy", when: "necesitas unpipe dinámico u otra razón para usar pipe()", requires: "destruir cada stream de la cadena en cada error y esperar el cierre" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc leída: con pipe() un error de la fuente no cierra el destino y hay que cerrar cada stream a mano; pipeline llama destroy(err) en todos salvo los que ya emitieron end/close/finish. Reproducido en Node 26.13: pipe() deja dst.destroyed === false; pipeline rechaza y dst.destroyed === true. Añadí la excepción que el cuerpo ya admite (pipe con cierre manual)." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "Con pipe(), si el Readable emite un error el Writable de destino no se cierra automáticamente y hay que cerrar cada stream a mano para evitar fugas de memoria.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si escribes con write() a mano, compite once(w, 'drain') con 'close' (o usa pipeline/finished) para no quedar colgado si el destino se destruye."
    rationale: "once(w, 'drain') tras destroy() sin error queda pendiente para siempre (medido)."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Reproducido en Node 26.13: once(w,'drain') tras w.destroy() sin error queda pendiente (sigue sin resolverse a los 200 ms). events.once solo rechaza ante 'error', no ante 'close'. No hay fuente que lo afirme literalmente; la justificación es la prueba local y la semántica de events.once. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-STREAM-003), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Maneja 'error' (y 'close') en todo stream que esperes por 'finish' o 'end', o usa pipeline/finished; destruye con destroy() los streams que abandones antes de terminar."
    rationale: "Sin listener de 'error' el error se lanza como excepción no capturada (reproducido en Node 26.13); con un listener que no liquida la promesa, esta queda colgada. autoDestroy (por defecto true) cierra en fin normal o error, pero no los streams abandonados a medias."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Reproducido en Node 26.13: un Readable que falla sin listener de 'error' provoca uncaughtException. La doc de stream confirma autoDestroy por defecto true, así que 'cierra cada stream' era demasiado amplio: acoté el enunciado a destruir lo abandonado y corregí el rationale (no solo 'se cuelga'). Sin fuente literal. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-STREAM-004), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Produce datos con un async function* o Readable.from como fuente de pipeline: el yield espera cuando hay contrapresión."
    rationale: "Con el generador como fuente el pico del buffer se mantiene del orden de highWaterMark (medido: 64512 bytes)."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Reproducido en Node 26.13: con async function* como fuente de pipeline el pico de writableLength fue 64512 bytes (del orden de highWaterMark 65536) con un destino lento de 100 000 chunks de 1 KiB. Buena práctica sin fuente normativa." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No subas highWaterMark para arreglar un destino lento; ajústalo solo tras medir writableLength."
    rationale: "highWaterMark es un umbral, no un límite estricto de memoria; subirlo solo aplaza el problema."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc de stream leída: highWaterMark es un umbral y no impone un límite estricto de memoria. SHOULD_NOT/convention razonable: medir antes de ajustar." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "highWaterMark es un umbral, no un límite: indica cuántos datos bufferiza el stream antes de dejar de pedir más y no impone un límite estricto de memoria.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-STREAM-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Pasa { signal } como último argumento a pipeline para poder cancelar y destruir toda la cadena con AbortError."
    rationale: "Sin señal no hay forma limpia de cancelar a mitad de la transferencia."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc de stream leída: la señal va en un objeto de opciones como último argumento de pipeline y, al abortar, se llama destroy sobre el pipeline con AbortError (ejemplo oficial con stream/promises)." }
    sources:
      - { url: "https://nodejs.org/api/stream.html", title: "Node.js: Stream", kind: "official", claim: "Al abortarse la señal pasada a pipeline se llama a destroy sobre el pipeline subyacente con un AbortError.", status: "verified", reviewed_at: "2026-12-09" }
---
# Streams de Node con contrapresión y cierre correcto

## Problema
Un productor más rápido que su destino (disco, socket, HTTP) llena el buffer interno del `Writable`. `write()` nunca rechaza: sigue guardando chunks y devuelve `false` como aviso. Ignorarlo convierte el proceso en un buffer no acotado. El segundo problema es el cierre: con `pipe()` un error de la fuente deja el destino abierto.

## Aplica
- Copiar, comprimir, transformar o subir archivos grandes, sockets, respuestas HTTP, exportaciones fila a fila.
- Código que llama `writable.write()` en un loop o desde eventos `'data'`.

## No aplica
- Payloads pequeños y acotados (un JSON de KB): `fs.promises.readFile`/`writeFile` es más simple.
- Streams Web (`ReadableStream`): tienen su propia contrapresión (`desiredSize`, `pull`); `pipeline` los acepta pero esta unidad no cubre su API.

## Procedimiento
1. Declara la cadena completa como una sola llamada: `await pipeline(source, ...transforms, destination)` de `node:stream/promises` (o la versión con callback de `node:stream`).
2. Si produces datos, hazlo con un generador `async function*` (o `Readable.from`) como fuente: el `yield` espera cuando hay contrapresión.
3. Si debes llamar `write()` a mano: `if (!w.write(chunk)) await once(w, 'drain')`. Compite ese `once` con `'close'` (`await Promise.race([once(w, 'drain'), once(w, 'close')])`) o usa `pipeline`/`finished` para no colgarte si el destino se destruye.
4. Pasa `{ signal }` a `pipeline` para cancelar: destruye toda la cadena con `AbortError`.
5. Para consumir, `for await (const c of readable)`; un `break`, `return` o `throw` destruye el stream (por defecto).
6. Ajusta `highWaterMark` solo tras medir `writableLength`; el default en bytes es 64 KiB (16 KiB en Windows desde Node 22; antes de 22 eran 16 KiB en todas partes) y 16 en `objectMode`.

## Invariantes
- Tras un `write()` que devolvió `false`, no hay otro `write()` hasta `'drain'`.
- `writableLength` del destino se mantiene del orden de `highWaterMark` más un chunk, no de la cantidad total de datos.
- Si cualquier stream de la cadena falla, todos los demás quedan `destroyed` y la promesa de `pipeline` rechaza.
- Cada stream que se creó se cierra (`'close'`) tanto en éxito como en error.

## Errores frecuentes
- Ignorar el valor de retorno de `write()` en un `for`.
- `src.pipe(dst)` y escuchar `'error'` solo en `src`: `dst` sigue abierto y retiene el descriptor.
- `.pipe().pipe()` encadenado: medido, si falla la etapa intermedia la fuente y el destino siguen sin destruirse.
- Esperar `'finish'` o `'end'` sin manejar `'error'`/`'close'`: la promesa nunca se resuelve.
- Subir `highWaterMark` para «arreglar» un destino lento: solo aplaza el problema.

## Alternativas y compromisos
- `pipe()` a mano: da contrapresión pero exige destruir cada stream en cada error; aceptable solo si necesitas `unpipe` dinámico.
- `Readable.from(iterable)` + `pipeline`: menos control sobre el tamaño de chunk que un `Readable` propio; el costo es un chunk por elemento.
- Bajar `highWaterMark` reduce memoria y aumenta el número de ciclos de escritura; mide el caudal.

## Ejemplo correcto
```js
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

const sink = new Writable({ write(_c, _e, cb) { setImmediate(cb); } }); // sink lento
let peak = 0;
async function* produce() {
  for (let i = 0; i < 100000; i++) {
    peak = Math.max(peak, sink.writableLength);
    yield Buffer.alloc(1024);
  }
}
await pipeline(produce(), sink);
console.log('pico del buffer del sink:', peak, 'bytes'); // medido en v26.13: 64512
```

## Contraejemplo
```js
import { Writable } from 'node:stream';
const sink = new Writable({ write(_c, _e, cb) { setImmediate(cb); } });
for (let i = 0; i < 100000; i++) sink.write(Buffer.alloc(1024)); // ignora el false
console.log(sink.writableLength); // medido en v26.13: 102400000 (los 100 MB)
```
Rompe la invariante de memoria acotada: la doc advierte que Node bufferiza todo hasta agotar memoria y entonces aborta. Con un socket que el par no lee, es además un vector de denegación de servicio.

## Casos límite
- `src.pipe(dst); src.destroy(err)`: medido, `dst.destroyed === false` y `dst.writable === true`. Con `pipeline(src, dst)` la misma falla da `dst.destroyed === true` y la promesa rechaza.
- Un generador que lanza tras un `yield`: `pipeline` rechaza con ese error y destruye el destino.
- `once(w, 'drain')` tras `w.destroy()` sin error: medido, queda pendiente para siempre. Con `w.destroy(new Error())` rechaza con ese error.
- `highWaterMark: 0`: `write()` devuelve `false` mientras el chunk siga pendiente (callback del destino asíncrono); con callback síncrono devuelve `true` (medido en Node 26).
- `pipeline` no destruye `Readable` que ya emitieron `'end'`/`'close'` ni `Writable` con `'finish'`/`'close'`.
- Pasar un `http.ServerResponse` a `pipeline`: un error destruye el socket y ya no puedes responder con `res.end('error')`.

## Verificación
- `stream-memory-bounded`: destino lento, 100 000 chunks de 1 KiB; afirmar que el máximo de `writableLength` es ≤ `highWaterMark` + tamaño de chunk.
- `stream-error-destroys-all`: fuente que lanza tras el primer chunk; afirmar que `pipeline` rechaza y `dst.destroyed === true` (y en un `pipe()` sin handlers, que no).
- Cancelación: `AbortController` abortado a mitad; afirmar `AbortError` y todos los streams destruidos.

## Versiones
- `stream/promises.pipeline` y generadores async: Node ≥ 15.0 (la doc indica pipeline con callback y generadores async desde 13.10). Todo lo anterior vale en 22, 24 y 26 (probado en v26.13.0).
- `getDefaultHighWaterMark` (desde v19.9/v18.17): 64 KiB y 16 en objectMode; v22.0.0 subió el default (16 KiB antes). La rama Windows de 16 KiB existe en el código de lib/internal/streams/state.js de v22, v24 y principal; la doc de v22 no la menciona, la de v24 y posteriores sí.
- `readable.iterator({ destroyOnReturn })` es estable desde v24.0/v22.17.
