---
id: benchmarking-methodology
title: Metodología de microbenchmarks y comparación de rendimiento
description: "Evita conclusiones falsas al medir código en JavaScript/Node o cualquier runtime con JIT: calentamiento, varianza, código muerto, complejidad antes que constantes y contadores deterministas."
applies: [all]
files: ["*.ts", "*.js", "*.mjs", "*.cjs", "*.rs", "*.java", "*.py"]
origin: codeflow
unit:
  domain: engineering.performance
  version: "1.0.0"
  signals:
    - [benchmark, benchmarks, microbenchmark, "micro-benchmark", benchmarking, rendimiento, performance, "más rápido", faster, speedup, optimizar, optimize, "ops/sec", throughput]
    - [medir, calentamiento, warmup, warm-up, varianza, variance, iteraciones, "performance.now", hrtime, mediana, median, jit, "dead code", "is A faster than B", "micro-optimization", "benchmark results vary between runs", "JIT warm-up", "ops/sec comparison", "performance regression test", "cuál es más rápido", "resultados distintos en cada corrida", "microoptimización", "calentamiento del JIT", "mide cuánto tarda", "comparar el rendimiento de dos implementaciones"]
  invariant: Una sola medición no prueba nada. Calienta antes de medir, toma muchas muestras y compara medianas con su dispersión, no un promedio ni un mejor caso. Consume el resultado para que el motor no elimine el trabajo. Mide antes de optimizar y compara crecimiento con n (n, 2n, 4n) antes que constantes. En pruebas automáticas afirma contadores deterministas (comparaciones, asignaciones, llamadas), no milisegundos. Si no hay estrellas de significancia, no declares mejora.
  related: [node-event-loop-cpu-blocking, testing]
  verification: [bench-warmup-and-samples, bench-complexity-counter]
  sources: ["https://github.com/nodejs/node/blob/main/doc/contributing/writing-and-running-benchmarks.md", "https://nodejs.org/api/perf_hooks.html", "https://nodejs.org/api/globals.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-BENCH-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No afirmes una mejora de velocidad sin una medición comparable contra una línea base: mismas condiciones, mismo resultado, calentamiento y muchas muestras con su dispersión."
    rationale: "Una sola ejecución mide ruido (JIT, GC, caché, orden) y una mejora «confirmada» puede ser azar."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://github.com/nodejs/node/blob/main/doc/contributing/writing-and-running-benchmarks.md", title: "Writing and running benchmarks (Node.js)", kind: "repository", claim: "Si la comparación no muestra estrellas de significancia no se concluye mejora; con significancia al 5 % hay 5 % de riesgo de falso positivo y con 20 benchmarks es normal que uno salga significativo por azar; cada configuración corre en su propio proceso para que el orden no afecte.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "No declarar mejora sin línea base comparable.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí la guía de benchmarks del repo de Node (main): sin estrellas no se concluye, advertencia de falsos positivos, un proceso por configuración. Reescribí la fuente, que antes era genérica y unverified. MUST_NOT/convention es defendible como disciplina de afirmación: no es un bug técnico, es no declarar una mejora sin evidencia comparable. Calentamiento aplica también a runtimes AOT por cachés y frecuencias." }
  - id: "HDP-BENCH-002"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Calienta antes de medir, toma al menos 30 muestras (más si el CV supera 5 %) y reporta la mediana con una medida de dispersión, no solo el promedio ni el mejor tiempo."
    rationale: "El calentamiento y la dispersión separan el rendimiento real del ruido."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://github.com/nodejs/node/blob/main/doc/contributing/writing-and-running-benchmarks.md", title: "Writing and running benchmarks (Node.js)", kind: "repository", claim: "Los benchmarks de Node usan 30 ejecuciones por defecto (--runs) y calibrate-n.js busca CV < 5 %; el análisis reporta la mediana con su intervalo y marca (!) cuando la mediana cae fuera del IC de la media (sesgo por GC o JIT).", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Leí la guía de Node: 30 es el valor por defecto de --runs y CV < 5 % su criterio de estabilidad; no es un umbral estadístico, sino un mínimo práctico, y lo dejé así (más muestras si el CV es alto). El calentamiento no está en esa guía: comprobado con Node 26.13, primera pasada de un bucle de 2e6 iteraciones 31 ms y luego ~17 ms (JIT). Mediana más dispersión en vez de media es estándar para distribuciones con colas por GC." }
  - id: "HDP-BENCH-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Consume el resultado de cada llamada medida (acumúlalo en una variable que uses) para que el motor no elimine el trabajo."
    rationale: "El motor puede descartar código cuyo resultado no se usa y la medición no refleja el trabajo."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Consumir el resultado medido.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Comprobado con Node 26.13 (3 corridas): un bucle de 2e6 iteraciones de Math.sqrt(i) % 7 sin usar el valor tarda ~0.6 ms y ~15 ms si se acumula (25x); es coherente con eliminación de código muerto (no inspeccioné trazas de V8). Sin fuente oficial leída, pero el riesgo es reproducible; SHOULD/convention es el nivel adecuado." }
  - id: "HDP-BENCH-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Compara primero la complejidad ejecutando con n, 2n y 4n y observa el factor de crecimiento, antes de optimizar constantes."
    rationale: "Optimizar la constante de un algoritmo con mal crecimiento no cambia su orden."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Complejidad antes que constantes.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Primer principio: la razón de tiempos al duplicar n distingue lineal (x2) de cuadrático (x4) sin depender de la constante. Comprobado con Node 26.13: includes sobre arrays de n = 1000, 2000, 4000 dio 0.113, 0.455 y 1.808 ms (x4 al duplicar). Matiz: cachés y GC pueden torcer la razón con n grandes; por eso es SHOULD." }
  - id: "HDP-BENCH-005"
    version: "1.1.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No pongas umbrales en milisegundos en pruebas automáticas: afirma contadores deterministas (comparaciones, asignaciones, llamadas) o la razón entre tamaños."
    rationale: "El reloj varía entre máquinas y corridas; los contadores son estables."
    applies: { any: ["signals", "operation:tests"] }
    exceptions:
      - { id: "perf-suite", when: "una suite de rendimiento aislada compara estadísticamente contra una línea base en una máquina controlada", requires: "que la comparación use muestras repetidas y dispersión, no un umbral fijo en ms" }
    related: ["HDP-TEST-001"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Pruebas de regresión sin dependencia del reloj.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Primer principio: un umbral en ms depende de la máquina y la carga, así que la prueba es inestable (flaky). Los contadores deterministas no lo son (ejemplo del cuerpo: razón 4.002 para un dedupe cuadrático). Añadí excepción para una suite de rendimiento aislada con comparación estadística, que es el uso legítimo. La relación con HDP-TEST-001 es débil." }
  - id: "HDP-BENCH-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Antes de medir dos variantes, verifica que producen el mismo resultado y define la pregunta y el criterio de decisión."
    rationale: "Comparar tiempos de código que no es equivalente no responde nada."
    applies: { any: ["signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Equivalencia y criterio previos.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: comparar solo variantes equivalentes y fijar la pregunta y el criterio antes de medir evita decidir después de ver los números. Sensata y barata; sin afirmación técnica que verificar." }
---
# Metodología de microbenchmarks y comparación de rendimiento

## Problema
Un temporizador alrededor de una sola ejecución mide ruido: compilación JIT, GC, caché fría, orden de ejecución y trabajo que el motor puede descartar. Dos funciones idénticas parecen distintas, y una optimización de 5 % «confirmada» puede ser azar. El error más caro es optimizar la constante de un algoritmo con mal crecimiento.

## Aplica
- Se pide comparar implementaciones, justificar una optimización o fijar un presupuesto de rendimiento.
- Se escribe una prueba que «verifica que es rápido».

## No aplica
- Latencia de un servicio bajo carga: usa tasa constante y percentiles (p99); un generador que espera cada respuesta oculta picos (omisión coordinada, wrk2).
- Código fuera de la ruta caliente medida: no lo optimices.

## Procedimiento
1. Define la pregunta y el criterio (p. ej. «mediana ≥ 20 % menor con 30 muestras») antes de medir.
2. Compara primero la complejidad: ejecuta con n, 2n, 4n y observa el factor de crecimiento (x2 lineal, x4 cuadrático). Si el crecimiento difiere, ahí está la respuesta; las constantes no importan.
3. Calienta: ejecuta la función varias veces y descarta esas medidas.
4. Toma ≥ 30 muestras de `performance.now()` (en Node ≥ 16 es global); si cada ejecución dura < ~1 ms, repite un bucle interno y divide.
5. Consume el resultado de cada llamada (acumula en una variable que luego usas) para que no se elimine el trabajo.
6. Reporta mediana y rango intercuartílico (o IC), no solo media o mínimo. Si la mediana cae fuera del IC de la media, la media está sesgada por GC/JIT (la guía de Node lo marca `(!)`): confía en la mediana y repite.
7. Para comparar dos versiones, usa un proceso por configuración (así lo hace el propio repositorio de Node) y repite varias veces.
8. En la suite automática, no pongas umbrales en ms; cuenta operaciones con un contador inyectado y afirma la razón entre tamaños.

## Invariantes
- Toda medición reportada tiene calentamiento, N de muestras y una medida de dispersión.
- El resultado del código medido se consume.
- La comparación de dos variantes incluye una verificación de que producen el mismo resultado.
- Las pruebas de regresión no dependen del reloj.

## Errores frecuentes
- Medir una sola pasada en frío y comparar en el orden A, luego B.
- Descartar el resultado de la función medida.
- Reportar el mejor tiempo o el promedio con outliers de GC.
- Declarar ganador por diferencia sin intervalo: el propio doc de Node avisa que con significancia al 5 % hay 5 % de riesgo de falso positivo, y con 20 benchmarks es normal que uno salga «significativo».

## Alternativas y compromisos
- Harness casero: sin dependencias, pero tú respondes por la estadística. Las herramientas del repo de Node (`compare.js --analyze`) hacen la prueba t de Welch.
- Contadores deterministas: estables y rápidos, pero no ven el costo de caché, GC ni de la máquina; complementan, no reemplazan, la medición de tiempo puntual.
- Más muestras: reduce el IC y alarga la prueba; `calibrate-n.js` de Node sube `n` hasta CV < 5 %.

## Ejemplo correcto
```js
const sink = { v: 0 };
function bench(fn, { warmup = 200, samples = 30, inner = 1 } = {}) {
  for (let i = 0; i < warmup; i++) sink.v ^= fn();        // calentamiento, descartado
  const ms = [];
  for (let s = 0; s < samples; s++) {
    const t = performance.now();
    for (let k = 0; k < inner; k++) sink.v ^= fn();       // resultado consumido
    ms.push((performance.now() - t) / inner);
  }
  ms.sort((a, b) => a - b);
  const q = (p) => ms[Math.floor(p * (ms.length - 1))];
  return { median: q(0.5), iqr: q(0.75) - q(0.25) };
}
const mk = (n) => Array.from({ length: n }, (_, i) => i * 2);
for (const n of [1000, 2000, 4000]) {
  const a = mk(n);
  const f = () => { let c = 0; for (let i = 0; i < n; i++) if (a.includes(i * 3)) c++; return c; };
  console.log(n, bench(f).median.toFixed(3)); // medido: 0.129, 0.489, 1.897 ms (x~4 al duplicar n)
}
```

## Contraejemplo
```js
const a = Array.from({ length: 1e5 }, (_, i) => i);
const sumFor = () => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; };
const sumFor2 = () => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; }; // idéntica
for (const f of [sumFor, sumFor2]) {
  const t = performance.now();
  for (let k = 0; k < 20; k++) f();   // una pasada en frío, resultado descartado
  console.log(f.name, (performance.now() - t).toFixed(2), 'ms');
}
```
Código idéntico, medido en 3 corridas: 2.43/2.28, 2.49/1.99, 2.42/1.82 ms. Rompe el calentamiento, la muestra repetida y el consumo del resultado: 6–25 % de «mejora» inventada por orden y ruido.

## Casos límite
- Resultado descartado: un bucle `Math.sqrt(i) % 7` de 2e6 iteraciones sin usar el valor tardó ~0.6 ms frente a ~13.5 ms usándolo (8 muestras, dos corridas). 0.3 ns por iteración es implausible para hacer el trabajo: es consistente con que el motor lo eliminó o simplificó (no comprobé con trazas de V8).
- Primera ejecución: 16.6 ms y luego ~13.5 ms en el mismo bucle: es calentamiento, fuera de la mediana.
- Comparar `includes` con `Set.has` en n = 1000/2000/4000: `includes` crece x3.8–x3.9 al duplicar n (cuadrático), `Set` x2 (lineal). Optimizar la constante de `includes` no cambia ese hecho.
- Contador determinista de un dedupe cuadrático: 499 500 comparaciones con n = 1000 y 1 999 000 con n = 2000, razón 4.002; una afirmación `razón < 2.5` falla de forma estable en cualquier máquina.
- Un benchmark que sale distinto entre corridas con CV > 5 % no sirve aún: sube `n` o aísla la máquina (la guía de Node usa ese umbral).

## Verificación
- `bench-warmup-and-samples`: prueba del harness con una función falsa de coste conocido; afirmar que descarta el calentamiento, devuelve N muestras y mediana dentro del rango esperado.
- `bench-complexity-counter`: ejecutar la función con n y 2n inyectando un contador; afirmar `contador(2n)/contador(n) < 2.5` (lineal) o `> 3.5` si el test documenta un caso cuadrático.
- Equivalencia: afirmar que ambas variantes devuelven el mismo resultado antes de medirlas.

## Versiones
- `performance` global desde Node v16.0.0; `performance.now()` desde v8.5.0 y, desde v19.0.0, debe llamarse con `performance` como receptor.
- Los números son de Node v26.13.0 en una máquina concreta; las razones de crecimiento y los contadores son independientes de la versión y del hardware, los milisegundos no.
- El criterio (CV < 5 %, t de Welch) viene de la guía de benchmarks del repositorio de Node (rama main).
