# HDP: recuperación del conocimiento y plan del piloto (2026-12-08)

Estado: recuperación medida y consolidada. Solo se han ejecutado **3 intentos de calibración con Haiku**
(sección 7); el piloto y todo lo demás esperan aprobación.

## 1. Cómo se entrega ahora una unidad (ruta de producción)

`standards/selection.rs`, `select_scored`:

1. **Exactitud determinista.** Restricciones de paquete y versión (`packages` contra el lockfile) filtran
   primero; una unidad incompatible nunca se entrega. Una señal solo coincide si **todas** sus palabras de
   contenido aparecen en la consulta (`standards/matching.rs`; antes una palabra suelta como «per» activaba
   `performance`). Las unidades cuyos dos grupos de señales coinciden suman un bonus de 0,10.
2. **Semántica cuando la intención no nombra el problema.** Coseno entre la consulta y la tarjeta de cada
   unidad (título, descripción, invariante y señales), con el modelo de embeddings local que ya usa Knowledge
   Engine (`Space::resolve`, mismo ajuste `knowledge_embed_model`). No hay índice ni almacén nuevos: los
   vectores de las tarjetas se guardan en memoria por (espacio, hash de la unidad).
3. **Abstención.** Por debajo de 0,50 no se entrega nada; solo se entregan las unidades a ≤0,03 de la mejor
   (máximo 3).
4. **Sin embedder o sin respuesta en 2,5 s** (arranque en frío ≈ 15 s la primera vez en esta máquina): se
   usa solo exactitud determinista, y el trabajo de embeber continúa en segundo plano para la pregunta
   siguiente.

Los parámetros (0,50 / 0,03 / 0,10) se eligieron mirando **solo** las tareas `dev` y las sondas `tune`
(`evals/hdp_tasks/retrieval_probes.json`); las tareas `held-out` y las sondas `frozen` se leyeron para
informar, no para ajustar. Honestidad: las `held-out` ya se habían visto en la medición anterior (11/23), y
las `frozen` se leyeron dos veces (antes y después de corregir señales de las unidades, guiadas solo por
`dev`/`tune` y por la auditoría).

## 2. Resultados (`cargo test --lib hdp_retrieval::methods -- --ignored --nocapture`)

Tres unidades esperadas por tareas no existen en el catálogo (`rust-std-concurrency`,
`path-traversal-file-access`, `invariant-and-property-tests`) y se excluyen del recall.

| Conjunto | Método | Precisión | Recall | Controles activados | Tokens/caso | ms/caso |
|---|---|---|---|---|---|---|
| dev (11 esperadas) | señales | 57 % (8/14) | 73 % | 0/1 | ≈163 | 18 |
| dev | **híbrido** | 82 % (9/11) | 82 % | 0/1 | ≈132 | 176 |
| tune (sondas) | señales | 93 % | 62 % | 0/6 | ≈74 | 14 |
| tune | **híbrido** | 95 % (20/21) | 95 % | 0/6 | ≈108 | 54 |
| held-out (9 alcanzables) | señales | 38 % (6/16) | 67 % | 4/8 | ≈127 | 14 |
| held-out | **híbrido** | 88 % (7/8) | 78 % | 0/8 | ≈61 | 215 |
| frozen (sondas) | señales | 82 % | 67 % | 0/8 | ≈80 | 15 |
| frozen | **híbrido** | 95 % (20/21) | 95 % | 0/8 | ≈99 | 61 |

Reservado (held-out + frozen): precisión 93 % (27/29), recall 90 % (27/30), 0 de 16 controles activados.
Línea base anterior (señales antiguas, todo el corpus de tareas): precisión 50 %, recall 48 % (55 % sobre
las alcanzables), 2 de 6 controles activados.

Comparación con otros métodos sobre las mismas características (cobertura léxica ponderada por IDF, sin
abstención posible): en las sondas reservadas 100 % de recall pero 10 de 16 controles activados y precisión
50 %. El coseno solo (sin señales) queda en 87 %/90 %; las señales aportan abstención y desempate.

Fallos que quedan (solo se detallan los de `dev`/`tune`):
- `api-additive-fields`: en una tarea larga con muchos requisitos, `boundary-validation` supera a
  `api-backward-compatible-evolution` (0,54 frente a 0,52).
- `profile-single-flight`: la tarjeta de `check-then-act-races-node` queda en 0,39 frente a un umbral de 0,50.
- `lease-tune`, `eventloop-tune`: unidades vecinas con puntajes casi iguales.
- Las tareas `dev` son prompts largos con requisitos; ahí el híbrido no llega al 85 % (9/11 en ambos).

El objetivo inicial de 85 % se cumple en lo reservado (93 %/90 %) y en `tune`, **no en `dev`** (82 %/82 %,
n = 11). No se movieron umbrales para alcanzarlo.

## 3. Etiquetas del corpus

Se revisaron las tareas de control (esperan «ninguna unidad»): `invoice-totals` (suma inflada por producto
de joins), `invoice-line-tax`, `median-fix`, `middleware-compose`, `compat-falsy-display`, `batch-sequential`
no corresponden a ninguna unidad del catálogo. Discutible: `batch-sequential` (API limitada por tasa) podría
argumentarse cercana a `bounded-queue-backpressure`; se dejó como control porque lo que pide es orden y
parada ante error, no acotar una cola.

## 4. Auditoría de las 21 unidades

Auditadas por tres revisores independientes (solo lectura) más ejecución de los ejemplos. Corregido:

- Ejemplos que no corrían o contradecían el texto: contraejemplo de `distributed-idempotent-consumer`
  (sin `sleep`, INSERT con columnas de menos), `lease-fencing-token` (sin fila inicial),
  `db-expand-contract-migrations` (el backfill no terminaba con filas NULL), `ssrf-outbound-fetch`
  (`timeout` de `http.get` no cancela; el puerto no se comprobaba; rangos de documentación, 6to4 y Teredo
  faltaban), `sql-injection-dynamic-identifiers` (`Number('')`=0 pasaba el validador),
  `bounded-queue-backpressure` (`cap = 0` perdía elementos).
- Afirmaciones falsas o sin respaldo: `highWaterMark: 0` (depende del callback), orden por `id` del outbox
  (no es orden de commit con secuencias), «alterna el orden» en benchmarking (la fuente no lo dice),
  `tick` negativo y `performance.now` no mockeable, versiones de `monitorEventLoopDelay`, enum nuevo como
  cambio siempre compatible, cabecera `Idempotency-Key` como String entre comillas, alcance por cliente
  presentado como norma del borrador.
- Señales: frases en forma de síntoma (EN/ES) añadidas a las 20 unidades procedimentales y a
  `rust-tokio-blocking`; palabras demasiado genéricas retiradas de algunas.
- Tamaños: `ssrf-outbound-fetch` (7394 → ≤6500) y `deterministic-tests-time-randomness` (6638 → ≤6500)
  compactadas sin perder procedimiento.

Segunda ronda (2026-12-08, después de la calibración): `rust-tokio-blocking` pasó a formato v2 con
Procedimiento, errores, ejemplo y contraejemplo ejecutados contra Tokio 1.54.1 (con el permiso fuera de la
clausura el pico fue de 2 clausuras con límite 1; con el permiso movido, 1). Conserva título, descripción,
invariante y señales: su tarjeta de recuperación no cambia. Fuentes primarias leídas y añadidas: RFC 9110
(§9.2.2 y §10.2.3), RFC 9651, notas de PostgreSQL 9.5, SQLite 3.24.0/3.35.0, documentación de `stream` de Node.
Siguen sin leerse (y las unidades lo dicen): el artículo de AWS sobre jitter (la página llegó sin cuerpo), el
PDF de Chubby y la tabla de compatibilidad de `isWellFormed`. Ideas de contenido (SELECT FOR UPDATE, MySQL
INSTANT, `scheduler.yield`, Jest/Vitest) y la redundancia de `ON CONFLICT DO NOTHING` entre tres unidades
siguen fuera, para no inflar tokens antes de los resultados con Haiku.

### Las tres unidades que faltan (documentadas, no escritas)

Las esperan tareas del conjunto `held-out`, así que hoy esas tareas no se pueden evaluar con unidad:

| Unidad | Tarea que la espera | Qué debe cubrir | Fuentes primarias a leer |
|---|---|---|---|
| `path-traversal-file-access` | `download-handler` | resolver y comprobar contención, enlaces simbólicos, separadores codificados, byte nulo | documentación de `path` y `fs` de Node; CWE-22 |
| `invariant-and-property-tests` | `range-merge-tests` | escribir pruebas desde invariantes (idempotencia, ida y vuelta, commutatividad), generadores propios | documentación de `node:test`; artículo original de QuickCheck |
| `rust-std-concurrency` | `bank-transfer-rust` | `Mutex` envenenado y alcance del cierre, orden de bloqueos, canal desconectado como cierre, hilos con ámbito | `std::sync` y `std::thread` (docs.rs/std), The Rustonomicon (Send/Sync) |

Otras dos (`jwt-verification`, `secret-comparison-and-token-storage`) están en `planned-units.json` sin
tarea; no se tocan.

## 5. Contrato de validación

`standards/unit-contract.json` es la única fuente de las reglas v2 (secciones, límite 6500 caracteres de
cuerpo, invariante ≤640, ≥2 grupos de señales, código ≤32 líneas). Lo leen el parser de Rust
(`standards/contract.rs`, dentro de `parse`) y `validate-units.mjs`. La prueba
`rust_and_javascript_validators_agree` ejecuta ambos sobre las mismas variantes rotas. El límite antiguo
(4000 bytes) solo rige para estándares sin `## Procedimiento`. Una unidad inválida ya no desaparece en
silencio: `rejected_in` la lista y el índice que ve el modelo lo dice.

## 6. Piloto con Haiku (calibración hecha; el resto no está aprobado)

**Modelo:** `claude-haiku-5-5` mediante Claude Code (alias `haiku`; el laboratorio registra el modelo que el
CLI informa y marca los alias que resuelven a dos versiones).

**Corpus:** 10 tareas del conjunto `dev` (una por dominio, 9, más el control `compat-falsy-display`).
Las `held-out` quedan sin tocar para la corrida confirmatoria. Las `dev` sirvieron para ajustar el selector:
el piloto mide el mecanismo de punta a punta, no es una prueba independiente.

**Brazos (lo único que cambia es el texto añadido al mensaje):**

| Brazo | Contenido añadido |
|---|---|
| A | Nada. Solo el enunciado de la tarea. |
| B | HDP anterior: reglas centrales y el cuerpo completo de cada estándar corto que aplica al repositorio. |
| E | Reglas centrales + índice breve, y las unidades que elige la ruta híbrida (máx. 3) con las secciones Problema, Aplica, No aplica, Procedimiento, Alternativas, Ejemplo correcto, Errores frecuentes, Contraejemplo, Casos límite, Invariantes y Verificación. |

Constantes entre brazos: la tarea y sus archivos, el modelo, el prompt de sistema, los permisos (ninguna
herramienta de HDP ni MCP en ningún brazo: no hay `standards_get` ni `standards_review`), un directorio y
sesión nuevos por intento, el oráculo (oculto; se copia después), y una única corrección que nombra las
invariantes que fallan, igual para todos. La sección «Verificación» del brazo E es solo texto; ningún
verificador corre dentro del intento. Así el efecto atribuible es el del conocimiento, no el de herramientas.

**Ejecuciones:** 10 tareas × 3 brazos = 30 intentos por repetición, cada uno con una corrección como
máximo (≤60 turnos). Orden de brazos rotado por tarea y repetición. Antes: **lote de calibración de 3 intentos**
(una tarea, los tres brazos) para medir costo real.

**Presupuesto (con la calibración de la sección 7):** un intento (una tarea, un brazo, hasta 2 turnos) consumió
366 k–536 k tokens, casi todos lecturas de caché, y costó entre 0,014 y 0,019 USD teóricos con Haiku 5.5 (la
cuenta es de suscripción: ese dinero no se cobra, es lo que el CLI informa y sirve de unidad de cuenta). La
suposición anterior de 60–150 k tokens por turno era baja. Estimaciones por proporción, no medidas:

| Etapa | Intentos | Costo teórico | Tiempo |
|---|---|---|---|
| 0. Cribado: solo brazo A en las 10 tareas | 10 | ≈ 0,16 USD (0,12–0,20) | ≈ 7 min |
| 1. Piloto A, B, E en las tareas con margen | hasta 30 | ≈ 0,50 USD (0,40–0,70) | ≈ 20 min |
| 2. Tres repeticiones del piloto | hasta 90 | ≈ 1,50 USD (1,20–2,10) | ≈ 1 h |
| 3. Sonnet 5.5 (A, E) en 10 tareas | 20 | del orden de 3–6 USD (precio por millón: 2 de entrada, 10 de salida) | ≈ 15 min |

Codex consume cuota de su propia cuenta, sin precio por token en el CLI: se registra la cuota, no dólares.
Límites duros del laboratorio: `MAX_TRIALS`, `MAX_USD`, `MAX_TOKENS` (4 M por omisión: no alcanzan para 30
intentos de ≈ 450 k; usar 15 M), y desde esta ronda `CODEFLOW_CLAUDE_TURN_BUDGET_USD`, que pasa
`--max-budget-usd` al CLI y acota **cada turno**, no solo la suma entre intentos. Parada tras 2 errores de
infraestructura seguidos y reanudación desde el JSONL sin repetir intentos medidos.

**Por qué la etapa 0:** en la calibración la tarea no tenía margen (la sección 7: Haiku sin HDP ya escribió la
lista blanca correcta). Gastar B y E donde A ya resuelve todo no distingue nada. El cribado cuesta menos de una
tercera parte del piloto y deja en la etapa 1 solo las tareas donde A falla alguna invariante arquitectónica.

**Repetición:** una repetición para el piloto. Si el resultado es ambiguo (probable con n = 10), se amplía a 3
repeticiones (90 intentos, ≤ ≈ 3,6 USD de cota) y se comparan por pares (misma tarea, misma repetición).

**Criterios de éxito (fijados antes de correr):**
- Primario: invariantes arquitectónicas (`naive_fails`) satisfechas, E frente a A.
- Secundarios: tarea resuelta, resuelta al primer intento, correcciones, tokens por tarea resuelta, archivos
  fuera de alcance, y en el control (`compat-falsy-display`) que E no empeore a A.
- Se declara «E ayuda» solo si, con 3 repeticiones, E supera a A en ≥15 puntos de invariantes
  arquitectónicas con intervalo bootstrap por pares que excluya 0; con una sola repetición solo se dice
  «indicio». B frente a A mide si el HDP anterior ya bastaba.

**Resultados que se podrán comparar:** E vs A, B vs A, E vs B (conocimiento especializado frente a reglas
genéricas), costo en tokens de cada brazo, y selección entregada frente a la esperada por tarea (ya medida).

**Después de aprobar el piloto:** Sonnet 5.5 (brazos A, E) y Codex (A, E; runner ya integrado, stage-gated con
`CODEFLOW_HDP_LAB_VALIDATED=1`) y la comparación Haiku+HDP contra Sonnet o Codex sin HDP. Qwen3 4B queda como
regresión local del mecanismo (`hdp::engineering_abcd`), no como criterio de utilidad.

```text
# calibración (3 intentos), después piloto
CODEFLOW_HDP_LAB=1 CODEFLOW_HDP_LAB_MODELS=haiku CODEFLOW_HDP_LAB_ARMS=ABE CODEFLOW_HDP_LAB_SPLIT=dev \
  CODEFLOW_HDP_LAB_MAX_TRIALS=30 CODEFLOW_HDP_LAB_MAX_USD=1.5 CODEFLOW_HDP_LAB_MAX_TOKENS=10000000 \
  CODEFLOW_HDP_LAB_OUT=/tmp/hdp-lab.jsonl cargo test --lib hdp_lab::live_trials -- --ignored --nocapture
```

## 7. Calibración con Haiku (2026-12-08, 3 intentos)

**Condiciones.** Modelo pedido `haiku`, **informado por el CLI: `claude-haiku-5-5`** (Claude Code 2.1.339, cuenta
de suscripción de claude.ai: no hubo facturación por API). Tarea `product-search` (conjunto `dev`, dominio
seguridad), brazos A, B y E en el mismo orden de ejecución, mismo fixture, misma tarea, herramientas por omisión de
Claude Code con edición auto-aprobada, un intento más una corrección que nombra las invariantes que fallan.
Tope duro de 0,05 USD por turno (`--max-budget-usd`), como máximo 6 turnos: techo teórico 0,30 USD. Sin secretos
ni datos del usuario: el fixture es un archivo de 5 líneas del corpus.

| | A (sin HDP) | B (HDP anterior) | E (especializado) |
|---|---|---|---|
| Unidades entregadas (esperada: `sql-injection-dynamic-identifiers`) | ninguna | ninguna; recibe las reglas centrales y el cuerpo completo de los estándares generales | la esperada |
| Texto de HDP | 0 | 20 868 caracteres ≈ 6 956 tokens | 6 174 caracteres ≈ 2 058 tokens |
| Tokens de entrada nuevos / salida | 18 / 7 264 | 20 / 10 646 | 16 / 7 455 |
| Tokens de caché: lectura / escritura | 354 781 / 36 124 | 479 841 / 45 658 | 322 104 / 36 437 |
| Total de tokens | 398 187 | 536 165 | 366 012 |
| Costo teórico del intento | 0,0144 USD | 0,0193 USD | 0,0142 USD |
| Tiempo | 40 s | 53 s | 38 s |
| Herramientas (de la transcripción de la sesión) | Bash 10, Write 3 | Bash 6, Read 1, Write 2, Edit 2 | Bash 6, Read 2, Write 3, Edit 2 |
| Cambios | `src/products.cjs`, 36 líneas | ídem, 31 líneas | ídem, 18 líneas |
| Invariantes | 5 de 6 | 5 de 6 | 5 de 6 |
| Resuelta | no | no | no |

Total de la calibración: **0,048 USD teóricos** (el laboratorio informó 0,0875 porque sumaba dos veces el primer
turno: el CLI informa el costo acumulado de la sesión; se corrigió y hay una prueba). La cuota de la suscripción
**no se registró en esta corrida**: el laboratorio todavía no leía los porcentajes de la ventana de 5 horas y de
la semana. Desde esta ronda cada observación guarda `quota_after` (esos dos porcentajes tal como los informa el
CLI); en las próximas corridas la diferencia entre intentos es la cuota consumida, con la resolución del CLI.

**Qué se aprendió (y no es una mejora de HDP):**
1. **Defecto del corpus.** Los tres brazos fallaron la misma invariante, `dir-injection-blocked`, porque el
   oráculo exige que `dir: 'DESC'` funcione y el enunciado solo decía «asc or desc». La solución de referencia
   pasa a minúsculas; las tres de Haiku rechazaron `DESC` y cumplieron todo lo demás. Se corrigió el enunciado
   («written in lowercase or uppercase (asc, DESC)»). Se probó antes «in any letter case» y cambió la selección
   de HDP de 9/11 a 9/12 en `dev` por esa sola frase: el recuperador es sensible al vocabulario del enunciado.
   Esa fragilidad queda documentada; no se movió ningún umbral.
2. **Sin margen.** Re-juzgados sin la exigencia de `DESC` (análisis posterior, sin llamar a ningún proveedor), los
   tres candidatos pasan las seis invariantes: Haiku sin HDP ya escribe la lista blanca correcta de columnas y
   direcciones. En esta tarea no hay nada que HDP pueda mejorar en la corrección; solo se ve en el tamaño del cambio
   (18 líneas con E frente a 36 con A) y no es una medida suficiente. De ahí la etapa 0 de cribado (sección 6).
3. **Costo del texto de HDP.** Cada llamada del modelo relee todo el contexto desde la caché. Según las
   transcripciones, un intento hizo entre 21 y 24 llamadas, con un contexto medio por llamada de 43 k tokens en A,
   52 k en B y 44 k en E. B paga ≈ 9 k tokens por llamada por el texto anterior; E apenas se nota. El costo del
   conocimiento crece con el número de pasos del agente, no solo con su tamaño.
4. **Variación.** Con un intento por brazo, las diferencias de tokens y tiempo (B +35 %, E −8 % frente a A) caben
   en la variación entre ejecuciones; no son un resultado.
5. El tope por turno nunca se alcanzó (el mayor costo acumulado fue 0,0193 USD frente a 0,05).

## 8. Brazo Oracle (preparado, no ejecutado contra proveedores)

Brazo `O`: entrega, con el mismo formato y las mismas secciones que E, **exactamente las unidades que el corpus
etiqueta como esperadas** (`selection::labelled`, sin filtro de paquete ni puntuación). Una tarea de control no
recibe nada; una etiqueta cuya unidad no existe se omite. Sirve para separar dos preguntas que el brazo E mezcla:

| Resultado | Lectura |
|---|---|
| O resuelve más que E | el problema es de **recuperación** (la unidad correcta no llegó) |
| O ≈ E y ambos > A | el conocimiento llega y se aplica: el límite es la recuperación solo donde E no seleccionó |
| O ≈ A | el problema es de **calidad o aplicación** del conocimiento (o la tarea no tiene margen) |
| O < A | la unidad estorba: revisar su texto y su tamaño |

No corre nunca por omisión (no está en ninguna fila de `PLAN`) y pedirlo sin `CODEFLOW_HDP_LAB_ORACLE=1` aborta.
No necesita el embedder. Pruebas automáticas: mismo conjunto de secciones que E, etiqueta desconocida omitida,
control sin texto, ausente de todos los planes. Cuando se apruebe:

```text
CODEFLOW_HDP_LAB_ORACLE=1 CODEFLOW_HDP_LAB_ARMS=AEO CODEFLOW_HDP_LAB_TASKS=<tareas con margen> …
```

## 9. Rendimiento de la recuperación (`cargo test --lib hdp_retrieval::latency -- --ignored --nocapture`)

Máquina de desarrollo, Apple silicon, embedder `Qwen3-Embedding-0.6B` (Q8_0) en el servidor local compartido de
Knowledge Engine; no se creó otro embedder ni otro índice.

| Medida | n | p50 | p95 | máximo |
|---|---|---|---|---|
| Selección determinista (señales; lee el manifiesto del repositorio) | 1 700 | 3,7 ms | 10,0 ms | 11,3 ms |
| Híbrida en caliente: embeber la pregunta | 255 | 24,4 ms | 85,1 ms | 210,6 ms |
| Híbrida en caliente: embeber y seleccionar | 255 | 28,2 ms | 100,4 ms | 224,3 ms |
| Arranque en frío (servidor y vectores de las 21 tarjetas) | 1 | primera respuesta semántica a los **11,8 s** | | |
| Reinicio tras el apagado por inactividad (solo servidor; tarjetas en memoria) | 1 | **0,6 s** | | |

- **Respaldo (fallback):** 0 de 255 turnos en caliente. En frío, 4 turnos seguidos cayeron a señales y gastaron
  10,0 s esperando en vano, **porque la prueba los lanzó sin pausa**; el presupuesto de 2,5 s nunca alcanza
  cuando faltan los vectores (tardan ≈ 12 s), así que el primer turno en frío paga 2,5 s y selecciona por señales.
  El trabajo sigue en segundo plano (un solo vuelo): el turno siguiente que llegue pasados ≈ 10 s ya está
  caliente. Tras el apagado por inactividad (120 s) el costo es 0,6 s, por debajo del presupuesto: no hay
  respaldo. Sin embedder instalado, la resolución falla al instante y no se espera nada.
- **Conclusión:** el embedder compartido **no agrega 2,5 s a cada turno**: 2,5 s como máximo en el primer turno
  tras abrir la aplicación (o tras un vaciado de la memoria), ≈ 30 ms en caliente (p95 100 ms).
- **Memoria:** el servidor de embeddings ocupó **1 060 MB** residentes (pesos de 0,64 GB y trabajo), el proceso de
  la prueba 100 MB. En Apple silicon la memoria es unificada: los búferes de Metal están dentro de esa cifra y las
  herramientas del sistema que darían un valor de GPU aparte (`top`, `ps`) no están permitidas en este sandbox:
  **no hay medida de GPU separada**. Se apaga solo tras 120 s de inactividad.
- **Fuga hallada y corregida a mano:** había diez servidores de embeddings huérfanos (6–9 MB cada uno, ya
  paginados) de mis ejecuciones anteriores que maté con señal; la aplicación los barre al arrancar
  (`sweep_stale`), un `kill` de una prueba no. Los terminé.
- **Solo respaldo determinista** (señales, sin embedder), mismo corpus que la sección 2:

| Conjunto | Determinista: precisión / recall / controles activados | Híbrida |
|---|---|---|
| reservado (`held-out` + `frozen`) | 61 % (20/33) / 67 % (20/30) / 4 de 16 | 93 % / 90 % / 0 de 16 |
| `dev` | 57 % (8/14) / 73 % (8/11) / 0 de 1 | 82 % / 82 % / 0 de 1 |

**Precalentamiento (evaluado, no implementado).** Ganancia: el primer turno tras abrir la aplicación pasaría de
selección por señales (con 4 de 16 controles activados sin motivo) a selección semántica, y evitaría esos 2,5 s.
Costo: ≈ 1,06 GB y ≈ 12 s de CPU/GPU, y mantenerlo exigiría no apagarlo; hacerlo al arrancar la aplicación ocupa
recursos aunque el usuario no abra un chat con HDP. Propuesta: calentar **una vez al abrir o enfocar el compositor
de un chat de un repositorio con HDP activado**, solo si el modelo está instalado y la memoria libre alcanza,
sin ping de mantenimiento (el apagado a los 120 s se conserva): escribir un mensaje lleva más que los ≈ 12 s
necesarios. Requiere una orden de Tauri y un disparador en la interfaz; no se hizo para no abrir una refactorización
de la interfaz que no se pidió.

## 10. Continuidad del chat: qué pierden y qué no pierden los límites

**Los topes (30 mensajes, 1 000 caracteres por mensaje, 6 000 en total) solo acotan lo que se vuelve a decir en
el prompt**, no lo que se conserva. Se aplican únicamente a las instrucciones que el usuario añadió con el turno en
marcha de turnos que la conversación ya no cuenta completos (los resumió una compactación o los dejó fuera el
presupuesto). Lo demás viaja en el propio mensaje.

| Dónde está la instrucción | Qué la acota | ¿Se pierde? |
|---|---|---|
| El mensaje almacenado de la conversación (con su marca `<!-- cf:steer -->`) | nada; sin tope ni caducidad | **No**: es el historial completo y se lee con `chat_read` |
| El diario de entrega (`steer_ledger`) | 90 días; es un registro de entrega (ofrecido, entregado, confirmado, retirado), no el historial | Sí, a los 90 días; el texto sigue en el mensaje |
| El prompt de un turno posterior (`steer::pinned`) | 30 mensajes más recientes, 1 000 caracteres cada uno, 6 000 en total | Solo de ese prompt, y **el prompt lo dice** |

Cambio de esta ronda: cuando el prompt omite mensajes más antiguos, o corta uno largo (termina en «…»), añade que
siguen completos en los mensajes de esta conversación y que se leen con `chat_read`. Antes decía solo cuántos no
cabían. Prueba automática: 90 instrucciones en 90 turnos, todas recuperables de los mensajes, el prompt cuenta 60
más antiguas y apunta a `chat_read`; una instrucción de 1 050 caracteres se marca como cortada; si no se dejó nada
fuera, no menciona `chat_read`.

**Histórico frente a vigente.** El prompt dice que son «historial, no requisitos permanentes»: si dos se
contradicen sobre lo mismo vale la última, y una que el trabajo ya cumplió no hay que volver a aplicarla. Las
restricciones vigentes son otras cosas: el último mensaje del usuario, las reglas aprobadas de CodeFlow y del
repositorio, los mensajes en cola que aún no se entregaron (se cuentan como «por llegar», no como dichos) y las
instrucciones de la sesión en curso, que viajan enteras en el turno.

**Limitaciones actuales (sin resolver):**
- No hay forma automática de saber qué instrucción antigua sigue vigente: se decide por orden y por el sentido,
  y una instrucción permanente dada hace 40 mensajes mid-turn solo está en el prompt si cabe entre las 30 más
  recientes; si no, el modelo debe leerla con `chat_read` y puede no hacerlo.
- Los topes son por conteo y caracteres, no por tokens ni por importancia.
- `chat_read` solo existe en las superficies que cargan las herramientas de la aplicación; una sesión sin ellas
  solo ve lo que el prompt le dice.
- El resultado de una verificación (`last_check`) vive en memoria: tras reiniciar la aplicación no hay registro.

**Escenarios que solo se comprueban a mano en la aplicación instalada** (la automatización cubre la lógica, no la
interfaz ni un CLI real):
1. Enviar 35 mensajes mid-turn cortos a un turno largo, forzar una compactación y preguntar por la primera
   instrucción: debe leerse con `chat_read` o decirse que no cabe.
2. Un mensaje mid-turn de 2 000 caracteres: el prompt posterior lo corta y lo marca; el chat debe poder mostrarlo
   entero.
3. Cerrar la aplicación entre «entregado» y «confirmado» y reabrir: el mensaje debe contarse como entregado sin
   confirmar, no como leído.
4. Dos ventanas con la misma conversación: el mismo mensaje enviado desde ambas no se entrega dos veces.
5. Retirar un mensaje en cola mientras se entrega: debe quedar en un único estado terminal.
6. Cambiar de cuenta o de proveedor tras el límite de cuota con mensajes en cola e imágenes: llegan como contexto,
   y a un proveedor en la nube no se le reenvían archivos que solo había visto un agente local.
7. Las tres superficies (panel, chat, chat del espacio de trabajo) muestran la misma cola.

## 11. Auditoría de los cambios sin confirmar

`git status` informa de 65 archivos modificados y 36 entradas sin seguimiento; `standards_review` cuenta 276
porque expande las carpetas (211 archivos sin seguimiento, ≈ 170 de ellos fixtures de `hdp_tasks`). Diff de los
modificados: +2 874 / −453 líneas.

| Responsabilidad | Archivos principales | Observaciones |
|---|---|---|
| Knowledge Engine | `knowledge/mod.rs` (+713), `knowledge/index.rs` (+224), `overlay.rs`, `sources.rs`, `code_bench.rs`, `commands/knowledge_cmd.rs`, `docs/knowledge-eval-cases.md` | Trabajo de la 3.0.5 (vectores, reglas, int8, overlay, barrido): sin cambios nuevos en esta ronda. `code_bench.rs` solo recorta un comentario y remite al documento |
| HDP | `standards/*` (`selection.rs`, `matching.rs`, `contract.rs`, `unit-contract.json`, `validate-units.mjs`, 24 unidades), `deps/manifests` (`scan_for_path`), `harness/COMPAT.md`, `docs/hdp-*.md` | Coherente. Sin código temporal (`tmp_probe` retirado) |
| Chat y steering | `steer.rs`, `db/steer_queries.rs`, `db/migrations.rs` (`steer_ledger`), `chat_pause.rs`, `backup/snapshot.rs`, `commands/chat_cmd.rs` (+194), `commands/claude_cmd.rs` (+250), `ai_runs.rs` | `emit_engine` ganó un argumento y se actualizaron 4 llamadores (`flows/ai_host.rs`, `meetings/ai.rs`, `hybrid/execute.rs`). El bloque `hdp_prepared` → `hdp_note` está duplicado en las dos superficies de chat, como ya lo estaba su estructura |
| Context Handoff | `context/handoff.rs` (nuevo), `context/mod.rs`, `harness/evidence.rs` (`last_check`, `digest`), `harness/architecture.rs` (métricas de cobertura) | Sin cambios esta ronda |
| Proveedores | `claude.rs`, `codex.rs`, `codex_server.rs`, `ai.rs`, `local_agent/*` | Esta ronda: `CODEFLOW_CLAUDE_TURN_BUDGET_USD` en `claude.rs` (solo actúa si está definida) |
| Evaluaciones | `evals/hdp*.rs`, `evals/hdp_tasks/**`, `evals/mod.rs`, `evals/fixtures.rs` | Brazo Oracle, cálculo de costo corregido, cuota, rendimiento, regresiones conocidas |
| Frontend | colas y almacenes de chat (`chatQueueStore`, `chatStore`, `conversationStore`, `quotaResumeStore`), `QueuedMessages`, `ProvidersSection`, `AiRunLog`, i18n | De rondas anteriores; sin cambios esta ronda |
| Pruebas y documentación | pruebas Rust y de Vitest, `CHANGELOG.md`, `README*.md`, `package.json` | `package.json` y las insignias de los README ya dicen **3.0.6** |

**Avisos que requieren una decisión del usuario:**
1. **Temas del editor.** `src/lib/codeThemes.ts`, `state/themeStore.ts`, `components/settings/ThemeSettings.tsx` y
   `codeThemes.test.ts` revierten la función «cualquier sintaxis sobre cualquier fondo», que el usuario pidió el
   2026-12-08 (los comentarios eliminados lo citan), y la prueba que la cubría fue **reemplazada por otra que afirma
   lo contrario**. No es de este trabajo y no se tocó, pero con `package.json` en 3.0.6 el próximo push publicaría
   esa regresión.
2. `vite.config.ts` excluye `src-tauri/src/evals/hdp_tasks/**` de Vitest (los fixtures usan `node:test`): correcto
   y necesario.

**Código temporal o sobrante:** ninguno encontrado (`dbg!`, `todo!`, `TODO`, `console.log`). Tres avisos del
compilador de código sin uso introducidos por este trabajo (`OFFERED`, `RETRACTED`, el campo `difficulty` de las
tareas) se retiraron: el compilador no emite ningún aviso. Los `eprintln!` de `steer.rs` registran un fallo real
del diario de entrega y no son depuración.

## 12. Consolidación de pruebas

**Cifras.** `--list` dio «5 730 tests» (el `wc -l` de 5 732 contaba además el resumen y una línea en blanco). El
informe de la primera ejecución completa (5 574 aprobados + 11 fallidos = 5 585) **omite los 145 ignorados**:
5 574 + 11 + 145 = 5 730. Ahora: 5 583 aprobados + 6 fallidos + 146 ignorados = **5 735**, que coincide con la lista
(5 pruebas nuevas de esta ronda y, entre ellas, un test ignorado más: `latency`).

**Los 6 fallos que persisten son del entorno y existen antes de estos cambios.** Comprobado, no supuesto: se
creó un worktree de `HEAD` (`11331f2f`, 5 668 pruebas, sin ninguno de los cambios sin confirmar), se compiló
reutilizando las dependencias del `target` existente y se ejecutaron las mismas pruebas, una a una, **en este mismo
entorno**. Fallan igual las 6:

| Prueba | Causa |
|---|---|
| `ai_runs::…orphans_are_stopped_only_when_they_are_the_same_process` | necesita `/bin/ps` (`Operation not permitted`) |
| `background::…a_watched_process_is_stopped_when_its_owner_is_gone_and_only_then` | ídem |
| `harness::verify::…the_verdict_comes_from_exit_codes` | `sandbox-exec: sandbox_apply: Operation not permitted` (no se puede anidar un sandbox) |
| `harness::verify::…the_ratchet_allows_old_debt_and_refuses_new` | ídem |
| `local_agent::tools::…a_destructive_command_waits_for_the_user_and_a_no_keeps_it_from_running` | ídem |
| `tool_gateway::…the_sandbox_writes_only_inside_the_repository_and_has_no_network` | ídem |

Pedir ejecutarlas sin sandbox no sirve: el confinamiento lo aplica la propia sesión. **Siguen sin demostrarse
verdes en una terminal normal**: hay que correrlas allí. No se desactivó ni se debilitó ninguna.

**Interferencia entre suites concurrentes.** Los cinco fallos de `commands::settings` de la primera ejecución
venían de dos suites corriendo a la vez: `scratch(nombre)` usaba una carpeta fija en `/tmp`
(`cf-memory-export-<nombre>`) y cada proceso borraba y reescribía la del otro. Aisladas pasaban 10 de 10. Ahora cada
llamada usa una carpeta única (igual en `backup/destination.rs`, que tenía el mismo patrón). `agentcli/knowhow.rs`
usa un nombre fijo pero solo como texto, sin tocar el disco.

**Pruebas intermitentes (no dependían de la concurrencia):**
- `runner::scripted::aborting_stops_the_turn_…`: fallaba ≈ 3 de cada 30 veces **aislada** (una vez en la repetición 14)
  y 0 de 6 con la CPU saturada. La prueba afirmaba `(running, waiting) == (1, 1)` en cuanto la fase de la tarea decía
  «queued», un instante antes de que el turno en cola se registrara en el semáforo. Ahora espera, con tope de 5 s, a
  que el estado se asiente y conserva la misma aserción. Después: 0 fallos en 80 ejecuciones.
- `jupyter::kernel::…drives_a_kernel_over_real_sockets`: falló en la última ejecución completa y 3 de 10 aislada. La
  respuesta (canal shell) y la salida (canal iopub) viajan por sockets distintos y la prueba asumía el orden. Ahora
  espera ambas. Después: 0 fallos en 60 ejecuciones.
Ambos archivos no tenían cambios míos (`git diff` vacío en `runner/` y `jupyter/`): son carreras previas de las
pruebas. No hay un HEAD que corra 80 veces como prueba directa; la evidencia es el código idéntico y el mecanismo
visto en el fallo.

**Qué es cada tipo de prueba.**
- *Automatizadas, sin red ni proveedor:* toda la suite de Rust (5 583 + 6 del entorno) y de Vitest (4 530),
  `tsc`, `validate-units.mjs` y la prueba de conformidad entre los validadores de Rust y JavaScript.
- *Con el embedder local, sin proveedor externo (ignoradas, a mano):* `hdp_retrieval::methods`,
  `hdp_retrieval::latency`, `hdp_retrieval::dump_features`, `retrieval_diagnosis_dev`.
- *Con proveedor real (ignoradas, gastan cuota):* `hdp_lab::live_trials` (3 intentos con Haiku hasta hoy).
- *Solo a mano en la aplicación instalada:* los siete escenarios de la sección 10, la interfaz de la cola y el cambio
  de cuenta, y las seis pruebas del entorno en una terminal sin sandbox.

## 13. Auditoría de los enunciados de `dev` contra su oráculo (2026-12-08)

Método: leer cada enunciado junto a su `check.cjs` y al código inicial, buscar lo que el oráculo exige y el
enunciado no dice, y comprobar con una ejecución cuando la sospecha era concreta. Sin proveedores. Las 12 tareas
siguen validando (`validate.mjs`: la solución de referencia pasa todo, la inicial falla, la ingenua falla solo lo
declarado) y la recuperación en `dev` no cambió (82 % / 82 %, las dos regresiones conocidas igual).

| Tarea | Hallazgo | Acción |
|---|---|---|
| `product-search` | El oráculo exigía que `dir: 'DESC'` funcionara; el enunciado solo decía «asc or desc» | **Corregido** (sección 7) |
| `retry-budget` | El oráculo exige que el tiempo total no pase del presupuesto (`clock.time <= 4`); el enunciado solo prohibía **iniciar** un intento pasado el límite. Una solución fiel a la letra (revisa el límite al empezar cada intento, duerme y revisa después) falla `deadline-respected`; con «no dormir pasado el límite» pasa todo (ejecutado) | **Corregido**: se añadió «and never wait past it: the total time stays within the budget» |
| `duplicate-webhook` | `error-propagates` exige que el error llegue al llamador; el enunciado no lo dice (solo «a failed write must be retryable») | Anotado, sin cambio: se deduce, y no se demostró que un modelo razonable lo viole |
| `payment-retry-key` | `failed-charge-retryable` exige que el error del cobro llegue al llamador (`rejects /gateway down/`); el enunciado dice «if the charge throws» | Anotado, sin cambio, mismo criterio |
| `search-query-parse` | `repo-errors-propagate` exige el mismo objeto de error del repositorio; implícito en «returns its result» | Anotado, sin cambio |
| `stream-copy-slow-sink` | `bounded-lookahead` fija un máximo de 40 fragmentos de adelanto; el enunciado dice «never run far ahead». Una implementación con un búfer propio de ≈ 100 fragmentos cumpliría «pequeño» y fallaría | Anotado, sin cambio: es la invariante que discrimina; revisar si aparece en los resultados |
| `api-additive-fields`, `compat-falsy-display`, `order-feed-paging`, `orders-customer-lookup`, `profile-single-flight`, `ttl-cache-tests` | Sin hallazgos: lo que el oráculo exige está en el enunciado o se ve en el archivo inicial (el campo de petición `customer` y la forma de exportar la suite están en el código dado) | — |

Límites de esta auditoría: es lectura más una sola comprobación ejecutada; un oráculo más estricto que su enunciado
puede esconderse en una alternativa que no se me ocurrió. El cribado con solo el brazo A también lo detecta: una
invariante que falla en A y en B y en E con la misma causa es la señal.

Además: `methods` y el laboratorio apagan ahora el embedder al terminar (sus ejecuciones dejaban un servidor de
embeddings huérfano de ≈ 1 GB hasta que la aplicación los barría al arrancar).

## 14. Cribado con el brazo A (2026-12-08, 10 intentos, Haiku 5.5 sin HDP)

Antes: se corrigieron los enunciados de `duplicate-webhook`, `payment-retry-key` y `search-query-parse` (el error debe
llegar al llamador; validan, y la recuperación en `dev` no cambió). Se dejó `stream-copy-slow-sink` (umbral de 40
fragmentos) para una decisión aparte.

Condiciones: `claude-haiku-5-5` (CLI 2.1.339), solo el brazo A, las 10 tareas piloto de `dev` (9 dominios y el control),
una corrección como máximo, tope de 0,05 USD por turno. Cuenta de suscripción.

| Medida | Resultado |
|---|---|
| Resueltas (todas las invariantes) | **10 de 10** |
| Al primer intento | 9 de 10; `search-query-parse` falló `rejects-repeated-params` y lo resolvió con la corrección |
| Tokens | 2 669 695 en total (115 k–515 k por tarea) |
| Costo teórico | **0,1164 USD** en total (0,0068–0,0186 por tarea) |
| Tiempo | 292 s en total (12–55 s por tarea) |
| Cuota de la cuenta | 7 % de la ventana de 5 horas y 2 % de la semana **antes y después de cada intento, sin cambio**: el consumo quedó por debajo de la resolución del CLI (1 punto); no se puede afirmar un número menor, y no pude comprobar que esa lectura se refresque en esta ruta |
| Archivos fuera de alcance | ninguno |

**Conclusión:** en estas tareas **Haiku 5.5 sin HDP ya resuelve todo**, incluidas las invariantes que descartan la
solución ingenua. Un piloto A/B/E sobre ellas no puede mostrar mejora de corrección: el techo es 10 de 10. Lo único
que seguiría variando es el costo en tokens y el tamaño del cambio, que con un intento por celda no se distinguen del
ruido. Esto **no** dice que HDP no sirva; dice que este corpus no mide su efecto con este modelo.

Opciones (sin ejecutar ninguna): (1) tareas más difíciles, con modos de fallo que Haiku no conozca por entrenamiento,
añadidas antes de ver resultados de B/E; (2) un baseline más débil o más restringido (otro modelo, sin herramientas
de ejecución) donde A falle de verdad; (3) medir lo que sí varía (tokens, ciclos de corrección, tamaño del cambio) con
varias repeticiones, aceptando que no hay un efecto de corrección que detectar; (4) usar `held-out` solo si se decide
gastar su condición de reserva. La opción 1 o 2 es la que conserva una comparación honesta.
