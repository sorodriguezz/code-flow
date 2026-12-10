---
id: deterministic-tests-time-randomness
title: Pruebas deterministas con tiempo, azar e IDs inyectados
description: Eliminar la hora real, el azar y los sleeps de las pruebas (reloj/semilla/ID inyectados, fake timers bien usados, esperar eventos) para que no sean inestables.
applies: [typescript, javascript]
files: ["*.test.ts", "*.test.js", "*.test.cjs", "*.spec.ts", "*.spec.js"]
origin: codeflow
unit:
  domain: testing.determinism
  version: "1.0.0"
  signals:
    - [test, prueba, flaky, inestable, intermitente, node:test, jest, vitest, ci falla a veces, fails sometimes]
    - [Date.now, new Date, setTimeout, sleep, fake timers, mock.timers, useFakeTimers, Math.random, uuid, randomUUID, reloj, clock, timeout, expira, expiración, ttl, semilla, seed, retry backoff, jitter, "passes locally fails in CI", "mock timers tick", "inject clock", "expires at boundary", "seeded random", "falla solo en CI", "prueba intermitente por la hora", "inyectar reloj", "semilla del azar", "sleep en pruebas", "random id"]
  invariant: Una prueba produce el mismo resultado en cualquier máquina y a cualquier hora. El reloj, el azar y los IDs entran por parámetro (now(), rand(), newId()); la prueba controla el reloj y avanza el tiempo por llamada, nunca durmiendo. Con fake timers se vacían las microtareas (await) tras cada tick. Se espera por evento o condición (once, waitFor), no por tiempo fijo. El azar usa semilla que se imprime en el mensaje de fallo y se puede fijar por variable de entorno. Los límites de expiración se prueban en t-1 y t.
  related: [testing, node-retry-deadline]
  verification: [boundary-expiry, no-real-sleep, flush-microtasks, seed-reported, order-independent]
  sources: ["https://nodejs.org/api/test.html", "https://nodejs.org/api/cli.html", "https://nodejs.org/api/events.html", "https://tc39.es/ecma262/"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-DETER-001"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Prefiere inyectar el reloj, el azar y los IDs como parámetros (now, rand, newId) con default perezoso (() => Date.now()) en vez de leer Date.now, Math.random o randomUUID dentro del código bajo prueba; si no puedes cambiar la firma, controla el tiempo con fake timers."
    rationale: "Una prueba que lee la hora o el azar reales depende de la máquina y la suerte: pasa local y falla en CI de forma intermitente."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    related: ["HDP-JTEST-004"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Bajé de MUST/invariante a SHOULD/convención: inyectar es una elección de diseño; los fake timers (que el propio estándar documenta y las reglas 003/004 regulan) logran lo mismo sin tocar firmas, y el cuerpo dice «no añadas parámetros por añadir». Quité la relación con HDP-TEST-004 (contratos, no determinismo) y relacioné con HDP-JTEST-004 (misma idea en Java)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Una prueba produce el mismo resultado en cualquier máquina y a cualquier hora.", status: "policy" }
  - id: "HDP-DETER-002"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses setTimeout real ni sleep en pruebas unitarias para esperar tiempo: avanza un reloj falso o espera un evento o condición (once, waitFor)."
    rationale: "Un sleep fijo es lento y sigue siendo inestable bajo carga; no espera lo que de verdad importa."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    exceptions:
      - { id: "real-time-is-subject", when: "la prueba es de integración y el tiempo real es el sujeto, o se cede el turno al bucle de eventos (setImmediate, await de una promesa resuelta)", requires: "que no sea una espera de tiempo fijo para que algo ocurra" }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Su única fuente es la política de CodeFlow y no es un defecto en todo proyecto: invariante a convención (sigue MUST_NOT). Añadí excepción para integración con tiempo real y para ceder el turno al event loop, que el texto prohibía sin matiz (el cuerpo ya excluye integración en «No aplica»)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Ninguna prueba unitaria duerme con tiempo real.", status: "policy" }
  - id: "HDP-DETER-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Con fake timers, haz await de la promesa dependiente tras cada tick antes de afirmar (o usa la variante async del runner, p. ej. advanceTimersByTimeAsync): la continuación de un await es una microtarea que aún no corrió."
    rationale: "Afirmar justo después de tick() lee el estado antes de que la continuación asíncrona se ejecute y la prueba falla sin que el código esté mal."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc de node:test leída (tick síncrono, restauración automática) y experimento con Node 26.13 (scratch-G5/a.test.js): done sigue false tras tick(1000) y es true tras await p. Jest (advanceTimersByTimeAsync, no disponible con timers legacy) y Vitest leídos: añadí la variante async como forma válida. Invariante se mantiene: es semántica de microtareas." }
    sources:
      - { url: "https://nodejs.org/api/test.html", title: "Node.js: test runner (MockTimers)", kind: "official", claim: "Con t.mock.timers se avanza el tiempo con tick(ms), síncrono (no hay tick asíncrono documentado), y el runner restaura los timers al terminar la prueba.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-DETER-004"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No captures la función real antes de activar el mock (destructurar de node:timers, const clock = Date.now a nivel de módulo): el mock no la sustituye."
    rationale: "La referencia capturada sigue apuntando a la función real, así que el tiempo simulado no la afecta y la prueba depende del reloj verdadero."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc de node:test leída: «Destructuring functions such as import { setTimeout } from node:timers is currently not supported». Experimento con Node 26.13: const clock = Date.now a nivel de módulo devuelve la hora real con Date mockeado. Convención de CodeFlow (MUST_NOT) razonable; solo vale cuando se usan mocks." }
    sources:
      - { url: "https://nodejs.org/api/test.html", title: "Node.js: test runner (MockTimers)", kind: "official", claim: "Desestructurar funciones como import { setTimeout } from node:timers no está soportado por esta API.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-DETER-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si usas azar en una prueba, genera con una PRNG sembrada, imprime la semilla en el mensaje de fallo y permite fijarla por variable de entorno."
    rationale: "Un fallo con azar sin semilla no se puede reproducir; con ella cualquiera repite exactamente la ejecución."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: imprimir la semilla permite reproducir un fallo con azar. Math.random no admite semilla (el cuerpo lo dice), por eso la PRNG sembrada. SHOULD/recomendación proporcionado; no hay fuente externa que citar." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un fallo con azar imprime la semilla que lo reprodujo.", status: "policy" }
  - id: "HDP-DETER-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Prueba cada frontera temporal en límite-1 y en límite (expira en t: válido en t-1, inválido en t)."
    rationale: "Los errores de < frente a <= solo aparecen exactamente en la frontera."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento de primeros principios: un < frente a <= solo se distingue exactamente en la frontera; el cuerpo lo mide con mutante (cambiar < por <=). SHOULD/recomendación correcto." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Toda frontera temporal tiene prueba en t-1 y t.", status: "policy" }
  - id: "HDP-DETER-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Escribe las fechas de prueba en UTC o ISO con Z (Date.UTC) y haz las pruebas independientes del orden y de la zona horaria."
    rationale: "La hora local y el orden de ejecución cambian entre máquinas y CI."
    applies: { any: ["operation:tests", "file:*.test.*", "file:*.spec.*", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Comprobado con Node 26.13 y TZ distinta: new Date(\"2026-01-01T00:00:00\") da 03:00Z con America/Santiago y 15:00Z (día anterior) con Asia/Tokyo, mientras que con Z o solo fecha da 00:00Z siempre. Justifica UTC/ISO con Z. SHOULD/recomendación correcto." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Las pruebas pasan en cualquier orden y zona horaria.", status: "policy" }
---
# Pruebas deterministas con tiempo, azar e IDs inyectados

## Problema
Una prueba que lee `Date.now()`, `Math.random()` o duerme con `setTimeout` depende de la hora, la carga de la máquina y la suerte: pasa local y falla en CI cada 50 ejecuciones, o se «arregla» subiendo el timeout.

## Aplica
- Expiraciones, TTL, reintentos con backoff y jitter, debounce, caches, tokens, IDs generados, ventanas de tiempo.

## No aplica
- Pruebas de integración que miden latencia real o validan el reloj del sistema: ahí el tiempo real es el sujeto.
- Código sin dependencia temporal ni aleatoria: no añadas parámetros por añadir.

## Procedimiento
1. Inventaría en el código: `Date.now`, `new Date()`, `performance.now`, `Math.random`, `crypto.randomUUID`, `setTimeout/Interval`.
2. Inyecta cada fuente como parámetro con default perezoso: `{ now = () => Date.now(), rand = Math.random, newId = crypto.randomUUID }`. La lambda `() => Date.now()` lee el global en cada llamada; `now = Date.now` captura la referencia al llamar a la fábrica (medido: si la fábrica se llama antes de `enable()`, queda la real).
3. En la prueba usa un reloj falso (`{ now: () => t, advance(ms) { t += ms; } }`); avanza con `advance`, no con espera real.
4. Azar: PRNG con semilla (p. ej. `mulberry32(seed)`) con `const seed = Number(process.env.SEED ?? 12345)` y el seed en el mensaje del `assert`. Por ejecución repetible; si exploras, una semilla nueva por corrida, siempre impresa.
5. Para timers de código que no puedes cambiar: `t.mock.timers.enable({ apis: ['setTimeout'] })` (o `'Date'`, con `now` inicial) y `t.mock.timers.tick(ms)`. Usar `t.mock` restaura todo al terminar la prueba.
6. Tras cada `tick`, `await` la promesa que depende del timer (o `await Promise.resolve()`) antes de afirmar.
7. Para sincronizar con trabajo asíncrono real espera un evento (`await once(emitter, 'done')`) o una condición (`await t.waitFor(() => assert.equal(ready, true))`), no `sleep(100)`.
8. Prueba cada límite temporal en `límite - 1` y en `límite`.

## Invariantes
- Ninguna prueba unitaria llama a `setTimeout` real ni a `sleep`.
- Con reloj y semilla fijos, N ejecuciones dan el mismo resultado.
- Un fallo con azar imprime la semilla que lo reprodujo.
- Toda frontera temporal (expira en `t`) tiene prueba en `t-1` y `t`.
- La prueba pasa en cualquier orden y zona horaria (usa `Date.UTC`/ISO con `Z`, no hora local).

## Errores frecuentes
- `tick()` y afirmar enseguida: la continuación de un `await` es una microtarea y aún no corrió (medido: `done` sigue `false` tras `tick(1000)`; `true` tras `await p`).
- `const { setTimeout } = require('node:timers/promises')` ANTES de `enable()`: guarda la función real y el mock no la ve (la doc de Node avisa de que desestructurar de `node:timers` no está soportado; medido igual con `timers/promises`: la espera quedó pendiente).
- `const clock = Date.now` a nivel de módulo: con `mock.timers` sobre `Date` sigue leyendo la hora real (medido: devuelve > 1e12 con `now: 1000`).
- Dormir «un poco más» (`sleep(501)` para un TTL de 500): lento y aun así flaky bajo carga.
- Esperar por tiempo fijo en vez de evento; semilla distinta en cada corrida sin registrarla; `Math.random` no se puede sembrar.

## Alternativas y compromisos
- Fake timers (`t.mock.timers`): no cambia el código, pero hay trampas de microtareas y de referencias capturadas.
- Inyección de dependencias: prueba más clara y sin magia; exige tocar firmas.
- Reloj real con tolerancias amplias: sin cambios, pero lento y flaky; solo para integración.
- Orden aleatorio para detectar dependencias entre pruebas: `--test-random-seed=<n>` (Node v26.1.0+) repite el orden.

## Ejemplo correcto
```js
const test = require('node:test');
const assert = require('node:assert/strict');
const fakeClock = (t = 0) => ({ now: () => t, advance(ms) { t += ms; } });

function makeSessions({ now = () => Date.now(), newId, ttlMs }) {
  return {
    create: (user) => ({ id: newId(), user, expiresAt: now() + ttlMs }),
    isValid: (s) => now() < s.expiresAt,
  };
}
test('la sesión expira exactamente en expiresAt', () => {
  const clock = fakeClock(1_000);
  let n = 0;
  const sessions = makeSessions({ now: clock.now, newId: () => `s${++n}`, ttlMs: 500 });
  const s = sessions.create('ana');
  assert.equal(s.id, 's1');
  clock.advance(499); assert.equal(sessions.isValid(s), true);
  clock.advance(1);   assert.equal(sessions.isValid(s), false);
});
```

## Contraejemplo
```js
test('reintenta tras 1 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let done = false;
  const p = (async () => { await new Promise((r) => setTimeout(r, 1000)); done = true; })();
  t.mock.timers.tick(1000);
  assert.equal(done, true);          // falla: done sigue false
});
```
Rompe «tras cada tick se vacían las microtareas». Arreglo: `await p` antes de afirmar.

## Casos límite
- `tick(499)` + `tick(1)` con TTL 500: válida y luego inválida; con `<=` en lugar de `<` la prueba en `t` lo detecta.
- `mock.timers.enable({ apis: ['Date'] })` sin `now` arranca en 0 (época Unix); con `now: 1000` y `tick(200)` da 1200.
- `setTime(x)` mueve `Date` pero no ejecuta timers vencidos (doc de Node).
- `tick(0)` es válido; un valor negativo lanza `ERR_INVALID_ARG_VALUE`. Con `setInterval` que se re-agenda, no uses `runAll()`: usa `tick` acotado.
- `performance.now` no se mockea con `mock.timers` (`apis` solo admite setTimeout, setInterval, setImmediate y Date): inyéctalo como parámetro.

## Verificación
- `boundary-expiry`: avanza el reloj falso a `límite-1` y `límite`; afirma ambos resultados.
- `no-real-sleep`: ejecuta la prueba con `t.mock.timers.enable()` y afirma que no depende de espera real (termina sin consumir tiempo).
- `flush-microtasks`: cada `tick` va seguido de `await` antes de afirmar.
- `seed-reported`: el `assert` incluye `seed=${seed}`; reejecuta con `SEED=<n>` y obtén el mismo resultado.
- `order-independent`: `node --test --test-random-seed=1` y `=2` pasan.
- Mutante: cambia `<` por `<=` en `isValid`; la prueba de `límite` debe fallar.

## Versiones
Ejemplos ejecutados en Node v26.13.0. `t.mock.timers` estable desde v23.1.0 (añadido en v20.4.0 / v18.19.0). `--test-random-seed` y `--test-randomize` desde v26.1.0 (estabilidad 1.0). Las opciones `Date` y `now` de mock timers existen desde v21.2.0 / v20.11.0; antes, inyecta el reloj. Con Jest (no con timers legacy) y Vitest el equivalente es `advanceTimersByTimeAsync`, que cede las microtareas.
