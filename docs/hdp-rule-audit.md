# HDP: auditoría técnica de las 289 reglas (2026-12-09)

La auditoría se hizo aparte de quien escribió las reglas: seis grupos de dominio, cada uno revisado por un agente que no había escrito esas reglas, y después repasado por mí. No se añadió ninguna regla. Cada regla lleva ahora un bloque `review` con la fecha, la base de la decisión, el resultado y una nota de hasta 600 caracteres. El contrato y los dos validadores, Rust y JS, exigen ese bloque (`every_shipped_rule_was_reviewed_and_no_critical_one_rests_on_an_unverified_claim`).

**Límite de la independencia:** los revisores son agentes del mismo sistema que escribió las reglas, no personas expertas del dominio. Por eso el criterio 2.7 de la matriz queda parcial y no completo.

## Qué se revisó en cada regla

- **Exactitud técnica y versión:** en qué versión de Node, de SQLite o del borrador IETF vale la afirmación.
- **Aplicabilidad.**
- **Nivel de obligación:** si un MUST se justifica.
- **Excepciones.**
- **Conflictos y redundancias con otras reglas.**
- **Fuentes:** una fuente queda «verified» solo si se leyó.
- **Sobreingeniería.**
- **Correspondencia entre enunciado, rationale y verificador.**

Cuando una afirmación se podía probar en local, se probó: Node 26.13, `node:sqlite` y los contraejemplos de los cuerpos. Una afirmación que no se pudo verificar ni deducir no podía seguir como obligación crítica.

## Clasificación

Cifras tras el cierre del 2026-12-09 (HDP-IDEMK-006 pasó a fuente verificada y HDP-MIGR-003 bajó a SHOULD).

| Base de la decisión | Confirmada | Corregida | Bajada de nivel | Total |
|---|---|---|---|---|
| Fuente externa verificada (`verified-source`) | 54 | 85 | 10 | 149 |
| Convención de CodeFlow (`codeflow-convention`) | 61 | 19 | 9 | 89 |
| Recomendación técnicamente justificada (`justified-recommendation`) | 24 | 20 | 4 | 48 |
| Política del proyecto (`project-policy`) | 0 | 3 | 0 | 3 |
| Pendiente de verificación (`pending-verification`) | 0 | 0 | 0 | 0 |
| Incorrecta (`incorrect`) | 0 | 0 | 0 | 0 |

No hubo reglas incorrectas ni suspendidas. El contrato admite las dos situaciones:

- Una regla `incorrect` debe quedar suspendida.
- Un MUST de autoridad `invariant` o `policy` con base `pending-verification` también debe quedar suspendido.
- Una regla suspendida no entra al perfil ni se verifica. El delta la nombra en «Suspended after review», y su historia se conserva en el archivo.

### Cambios de nivel

**MUST/MUST NOT pasan de 167 a 151** (y a 150 en el cierre: ver más abajo). Las reglas que bajaron a SHOULD:

| Grupo | Reglas |
|---|---|
| Idempotencia | IDEMK-003, IDEMK-004, IDEMC-004 |
| Outbox y leases | OUTBOX-004, LEASE-004 |
| Concurrencia y paginación | OCC-004, PAGE-003 |
| Reintentos | RETRY-004, RETRY-005, RETRY-007 |
| Frameworks y lenguajes | NEST-003, NEST-004, PY-004 |
| Otras | DETER-001, JTX-005, APIEVO-005 |

**Cambios de autoridad:**

| Cambio | Reglas |
|---|---|
| A convención | APIEVO-003, DETER-002, RUST-001 (v2.0.0, además con `stack:rust`) |
| De invariante a política | TS-003, TEST-001..004 (v2.0.0) |
| De convención a invariante | RACE-005 y JCONC-005: los dos casos se reprodujeron como fallos deterministas |

Otros cambios:

- **HDP-TOKIO-003** reemplaza a HDP-RUST-006 (`supersedes`).
- **HDP-SEC-001, 003 y 005** pasan a v1.1.0.
- **HDP-JTX-004** pasa a v1.1.0. Ya no ofrece «publicar después del commit» como alternativa al outbox, porque esa alternativa es la doble escritura que prohíbe HDP-OUTBOX-002.

## Obligaciones críticas sin fuente externa verificada

Son 52 de las 151 MUST/MUST NOT, contadas por el tipo de apoyo que da cada nota. Tras el cierre del 2026-12-09 la cuenta por base de revisión es otra; ver «Cierre del 2026-12-09». Ninguna es una afirmación técnica sin verificar: cada nota dice en qué se apoya.

| Tipo | Reglas | En qué se apoyan |
|---|---|---|
| Política de CodeFlow o del proyecto (11) | TEST-001..004, SQL-002..004, IDEMK-002, DEPS-001, DEPS-002, LAYER-001 | Decisión de cómo trabaja CodeFlow; no se les pide fuente externa |
| Convención (16) | VALID-004, VALID-006, MIGR-003, SQLID-004, DEBUG-001, DEBUG-002, DETER-002, JTEST-001, JTEST-002, JTEST-004, JTX-003, JTX-004, PAGE-004, OCC-006, STRUCT-001, SSRF-005 | Convención de ingeniería; se pueden relajar con las reglas del repositorio |
| Invariante reproducida en local (15) | QUEUE-001, RACE-001..005, MIGR-001, MIGR-004, LEASE-006, NPLUS-002, NODECPU-004, STREAM-003, STREAM-004, OCC-005, OUTBOX-003 | El contraejemplo se ejecutó con Node 26.13 o `node:sqlite`, y la nota da el resultado medido |
| Invariante deducida de premisas explícitas (10) | QUEUE-002, QUEUE-005, IDEMC-006, IDEMC-007, IDEMK-006, IDEMK-007, LEASE-005, RETRY-001, OCC-002, OUTBOX-005 | Consecuencia lógica de la definición. Las premisas que son hechos de terceros se leyeron en sus fuentes: RFC 9110 §9.2.2, la documentación http de Node y la de secuencias de PostgreSQL |

HDP-IDEMC-005 estaba en el último grupo. Ahora tiene fuente verificada: Kafka 4.1, *Message Delivery Semantics*. Un reenvío puede escribir el mensaje otra vez en el log, y el productor idempotente lo evita.

## Dudas de las olas 2–5, resueltas

**SQLite**

- `ROLLBACK TO` seguido de `RELEASE` solo hace falta en el savepoint más externo abierto sin `BEGIN`, que es el que abre la transacción.
- Una transacción diferida que lee y luego escribe falla al instante con `SQLITE_BUSY_SNAPSHOT` (517) o `SQLITE_BUSY` (5), sin pasar por el busy handler. `BEGIN IMMEDIATE` sí espera.
- En `node:sqlite`, `timeout` e `isTransaction` existen desde Node 22.16 y 24.0, y la clase se llama `Database` desde 26.11.

**`fetch` de Node**

- El `fetch` global ignora la opción `lookup`.
- Fijar la IP resuelta requiere `undici.Agent({ connect: { lookup } })` con el `fetch` del mismo paquete `undici`. Mezclar versiones falla.

**Streams y event loop**

- `highWaterMark` por omisión es 64 KiB desde Node 22, y 16 KiB en Windows.
- `String.prototype.isWellFormed` existe en Node ≥ 20.

**Idempotency-Key**

- El borrador IETF sigue activo en la revisión 09.
- Que la clave tenga alcance por cliente es solo un MAY del borrador. En la regla quedó como política de CodeFlow.

**Contratos**

- En proto3 los enums son abiertos, y el cuerpo se corrigió.
- La redacción de `DELETE` idempotente sigue ahora RFC 9110: idempotencia del efecto, no de la respuesta.

**Concurrencia, cancelación y consistencia transaccional**

Cada afirmación se reprodujo en local: carreras entre `await`, single-flight, colas por clave, `drain` tras `destroy` y fencing tokens. Las notas de cada regla dan el resultado medido.

## Conflictos y redundancias entre grupos

**Resueltos**

- **HDP-JTX-004 frente a OUTBOX-002:** se corrigió JTX-004.
- **Relaciones colgantes de unidad:** `ssrf-outbound-fetch` y `deterministic-tests-time-randomness` las tenían. Ahora los validadores comprueban también el `related` de las unidades.
- **`structural:skipped-test`:** no veía `@Ignore` de JUnit 4, y ahora sí.
- **El detector de SQL concatenado:** marcaba identificadores tomados de una lista permitida constante (`${COLUMNS[sort]}`), que es lo que piden SEC-001 y SQLID-001. Ya no los marca, con prueba.

**Redundancias intencionales, enlazadas con `related`**

Cada estándar se abre solo, así que algunas reglas repiten la misma idea en otro estándar:

| Tema | Reglas |
|---|---|
| SQL | SQL-001, SQLID-005 y NPLUS-005; SQL-004 y MIGR-001 |
| API | API-001 y SEC-003; API-004, SEC-004 y NEST-002 |
| Node | TSASYNC-003 y NODECPU-001 |
| Reintentos e idempotencia | RETRY-006 y IDEMK-006/007 |
| Migraciones | APIEVO-001/002 y MIGR-001/002 |

**Limitaciones del contrato, sin cambio**

- **TSASYNC-003:** la gramática de `applies` no puede decir «(TypeScript o JavaScript) y operación».
- **MIGR-006 (PostgreSQL) y MIGR-007 (SQLite):** no hay una etiqueta de motor de base de datos. Las dos aplican a cualquier `operation:sql`, y el enunciado aclara el motor.
- **HDP-SEC-006:** junta dos prohibiciones independientes, TLS y `eval`. Separarlas sería añadir una regla.
- **JTX-\*:** aplican a todo `*.java`/`*.kt`. No se acotaron a `stack:spring` porque `@Transactional` también existe en Jakarta EE.

## Cierre del 2026-12-09: lo obligatorio, demostrado

La auditoría dejó 23 MUST/MUST NOT cuya base era una justificación técnica (`justified-recommendation`) sin ninguna fuente leída. En el cierre cada una terminó en una de tres salidas:

- **(a) Fuente primaria leída y marcada `verified`.**
- **(b) Invariante reproducido en local con una prueba que corre en cada `cargo test`:** `standards::tests::reproduced_musts`. Cada caso ejecuta con Node 26.13 (y `node:sqlite` para los de base de datos) el contraejemplo, que debe fallar, y el remedio, que debe sostenerse. La prueba exige además que el conjunto de MUST con base técnica y sin fuente sea exactamente el de sus casos: una regla nueva de ese tipo, o un caso borrado, la hacen fallar. Sin Node en la máquina solo se comprueba la correspondencia.
- **(c) Bajada a SHOULD.**

**Cifras:** MUST/MUST NOT pasan de **151 a 150**. Con base técnica y sin fuente quedan **21**, todas reproducidas. Las 22 de convención (20) o política (2) sin fuente externa no cambian: su nota de decisión ya dice que son decisión de CodeFlow y se pueden relajar con las reglas del repositorio (se revisaron las 22; ninguna afirma un hecho técnico sin respaldo).

| Regla | Salida | Evidencia |
|---|---|---|
| HDP-IDEMK-006 | (a) | Borrador IETF `draft-ietf-httpapi-idempotency-key-header-09` (21-11-2026), secc. 2: la clave es el valor que el recurso usa para reconocer los reintentos de la misma petición. Leído el texto. |
| HDP-MIGR-003 | (c) SHOULD / recommendation, v2.0.0 | Solo se demostró que sin `vieja IS NOT NULL` el backfill no termina. Lotes pequeños y una transacción por lote son juicio operativo sin fuente ni prueba. |
| HDP-VALID-004 | (b) | `new Date('2026-02-30')` se acepta; reserializar rechaza 2026-02-30 y 2023-02-29 y acepta 2024-02-29 |
| HDP-QUEUE-002 | (b) | cola que descarta: 6 aceptados, 3 procesados; con rechazo explícito, aceptados = procesados |
| HDP-RACE-001 | (b) | `await` entre comprobar y actuar: varias cargas; single-flight: una |
| HDP-RACE-002 | (b) | promesa insertada tras un `await`: varias cargas; insertada antes: una, y la misma promesa |
| HDP-RACE-003 | (b) | sin `finally` el fallo queda cacheado; con `finally` el reintento funciona y el mapa queda vacío |
| HDP-RACE-004 | (b) | tres retiros de 20 sin cola dejan 80; encadenados, 40 y el mapa vacío |
| HDP-RACE-005 | (b) | la cola por clave llamada desde sí misma no se resuelve en 200 ms |
| HDP-MIGR-001 | (b) | tras `RENAME COLUMN` el INSERT de la versión vieja falla; con expand sigue funcionando |
| HDP-MIGR-004 | (b) | contract antes del backfill pierde el valor de una fila con origen; después, no |
| HDP-IDEMC-006 | (b) | retención de 1 min y reentrega a la hora: efecto dos veces; retención de 24 h: una |
| HDP-IDEMK-007 | (b) | borrar la clave ante un timeout incierto cobra dos veces; dejarla `in_progress`, una |
| HDP-LEASE-005 | (b) | renovar con solo el nombre roba el lease al nuevo dueño; con holder y token cambia 0 filas |
| HDP-LEASE-006 | (b) | borrar la fila reinicia el token y el dueño nuevo queda vallado; actualizar mantiene la monotonía |
| HDP-NPLUS-002 | (b) | `IN (3,1,3,99)` devuelve 2 filas sin orden ni duplicado; reconstruir da `[cy, ana, cy, null]` |
| HDP-RETRY-001 | (b) | timeout por intento: ≈370 ms frente a un presupuesto de 100; deadline único: ≈100 ms (umbrales de la prueba: >200 y <160) |
| HDP-STREAM-003 | (b) | `once(w,'drain')` tras `destroy()` queda pendiente; compitiendo con `close` termina |
| HDP-STREAM-004 | (b) | un Readable que falla sin listener de `error` lanza `uncaughtException`; con `pipeline` la promesa rechaza |
| HDP-OCC-002 | (b) | releer la versión dentro del guardado pisa la escritura ajena; la versión del cliente da conflicto |
| HDP-OCC-005 | (b) | reintentar con la versión recién leída y el cuerpo viejo pierde el retiro ajeno (50); redecidir deja 20 |
| HDP-SQLID-004 | (b) | `Number('')`=0, `Number('0x10')`=16, `parseInt('1e3')`=1; la validación de dígitos con tope rechaza los tres y `LIMIT ? OFFSET ?` enlazados funcionan |
| HDP-OUTBOX-003 | (b) | marcar tras confirmar puede duplicar (`[1,1]`); marcar antes pierde el evento (`[]`) |

**Qué no demuestra (b):** que el contraejemplo es real y el remedio funciona en Node 26.13 y `node:sqlite`, no que la regla sea la única forma correcta ni que valga igual en otros motores. Los casos de base de datos usan SQLite; PostgreSQL no se ejecutó. Las 21 conservan la base `justified-recommendation`: el contrato no tiene una base «reproducida» y no se amplió.

**Correspondencia entre reglas y verificadores** (`every_verifier_a_rule_names_is_registered_and_automated_rules_name_one_that_runs`): todo verificador que nombra una regla está en el registro, todo verificador registrado sirve a alguna regla, y una regla de verificación automatizada nombra al menos uno que no sea `contextual`. La prueba encontró tres reglas (HDP-LAYER-001, HDP-LAYER-005 y HDP-SOLID-005) declaradas como `architecture` que solo nombraban `contextual:review`: el chequeo de arquitectura del repositorio existe, pero sus resultados no se atribuyen a esas reglas. Pasan a `contextual`, que es lo que ocurre de verdad. La verificación no entra en el hash de la obligación, así que no cambian de versión.

## Lo que esto no prueba

- **Que un modelo cumpla las reglas:** eso es el cumplimiento observado, que necesita las corridas del laboratorio.
- **Que los verificadores las detecten:** sobre las versiones `naive` y `solution` de las 30 tareas del laboratorio, los verificadores estáticos marcaron 1 de las 29 versiones rotas, sin falsos positivos después de la corrección del detector de SQL. Ver `hdp-maturity.md` › Verificación contra el oráculo.

## Anexo: las 289 reglas

Instantánea de `node src-tauri/src/standards/validate-units.mjs --inventory`, regenerada el 2026-12-09 tras el cierre. La nota de cada revisión está en el bloque `review` de la regla, dentro de `src-tauri/src/standards/library/*.md`.

| Rule | Standard | Severity | Authority | Status | Review | Verification | Verifiers | Sources verified |
|---|---|---|---|---|---|---|---|---|
| HDP-APIEVO-001 | api-backward-compatible-evolution | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-APIEVO-002 | api-backward-compatible-evolution | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/2 policy |
| HDP-APIEVO-003 | api-backward-compatible-evolution | MUST | convention | active | verified-source · downgraded | test (partial) | check:unit, contextual:review | 2/2 |
| HDP-APIEVO-004 | api-backward-compatible-evolution | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-APIEVO-005 | api-backward-compatible-evolution | SHOULD | convention | active | codeflow-convention · downgraded | test (partial) | check:unit | 0/1 policy |
| HDP-APIEVO-006 | api-backward-compatible-evolution | SHOULD | recommendation | active | codeflow-convention · confirmed | manual (partial) | — | 0/1 policy |
| HDP-APIEVO-007 | api-backward-compatible-evolution | SHOULD_NOT | recommendation | active | verified-source · confirmed | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-APIEVO-008 | api-backward-compatible-evolution | SHOULD | recommendation | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-API-001 | api-design | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 2/3 policy |
| HDP-API-002 | api-design | SHOULD | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-API-003 | api-design | SHOULD | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-API-004 | api-design | SHOULD | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-API-005 | api-design | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-API-006 | api-design | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-API-007 | api-design | SHOULD | convention | active | codeflow-convention · confirmed | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-BENCH-001 | benchmarking-methodology | MUST_NOT | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-BENCH-002 | benchmarking-methodology | SHOULD | convention | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-BENCH-003 | benchmarking-methodology | SHOULD | convention | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-BENCH-004 | benchmarking-methodology | SHOULD | convention | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-BENCH-005 | benchmarking-methodology | SHOULD_NOT | convention | active | justified-recommendation · corrected | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-BENCH-006 | benchmarking-methodology | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-VALID-001 | boundary-validation-parse-dont-validate | MUST | convention | active | verified-source · corrected | contextual (partial) | check:typecheck, contextual:review | 1/1 |
| HDP-VALID-002 | boundary-validation-parse-dont-validate | MUST_NOT | convention | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-VALID-003 | boundary-validation-parse-dont-validate | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-VALID-004 | boundary-validation-parse-dont-validate | MUST | convention | active | justified-recommendation · corrected | test (partial) | check:unit | 0/1 policy |
| HDP-VALID-005 | boundary-validation-parse-dont-validate | MUST | convention | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-VALID-006 | boundary-validation-parse-dont-validate | MUST | convention | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-VALID-007 | boundary-validation-parse-dont-validate | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-VALID-008 | boundary-validation-parse-dont-validate | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-QUEUE-001 | bounded-queue-backpressure | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:unit | 1/2 policy |
| HDP-QUEUE-002 | bounded-queue-backpressure | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-QUEUE-003 | bounded-queue-backpressure | SHOULD | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-QUEUE-004 | bounded-queue-backpressure | MUST_NOT | invariant | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-QUEUE-005 | bounded-queue-backpressure | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:unit | 1/2 policy |
| HDP-QUEUE-006 | bounded-queue-backpressure | SHOULD | convention | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-RACE-001 | check-then-act-races-node | MUST_NOT | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-RACE-002 | check-then-act-races-node | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-RACE-003 | check-then-act-races-node | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-RACE-004 | check-then-act-races-node | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-RACE-005 | check-then-act-races-node | MUST_NOT | invariant | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-RACE-006 | check-then-act-races-node | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 2/3 policy |
| HDP-RACE-007 | check-then-act-races-node | SHOULD | convention | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-CLEAN-001 | clean-code | SHOULD | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-CLEAN-002 | clean-code | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-CLEAN-003 | clean-code | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-CLEAN-004 | clean-code | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-CLEAN-005 | clean-code | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-CLEAN-006 | clean-code | SHOULD_NOT | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-CLEAN-007 | clean-code | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-MIGR-001 | db-expand-contract-migrations | MUST_NOT | invariant | active | justified-recommendation · corrected | test (partial) | check:integration, contextual:review | 0/1 policy |
| HDP-MIGR-002 | db-expand-contract-migrations | MUST_NOT | invariant | active | verified-source · confirmed | test (partial) | check:integration, check:unit | 1/1 |
| HDP-MIGR-003 | db-expand-contract-migrations | SHOULD | recommendation | active | justified-recommendation · downgraded | test (partial) | check:unit | 0/1 policy |
| HDP-MIGR-004 | db-expand-contract-migrations | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:integration, contextual:review | 0/1 policy |
| HDP-MIGR-005 | db-expand-contract-migrations | SHOULD | recommendation | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-MIGR-006 | db-expand-contract-migrations | SHOULD | recommendation | active | verified-source · corrected | manual (partial) | — | 2/2 |
| HDP-MIGR-007 | db-expand-contract-migrations | SHOULD | recommendation | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-MIGR-008 | db-expand-contract-migrations | SHOULD | recommendation | active | codeflow-convention · confirmed | test (partial) | check:integration, check:unit | 0/1 policy |
| HDP-DEBUG-001 | debugging | MUST | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEBUG-002 | debugging | MUST_NOT | convention | active | codeflow-convention · confirmed | static (partial) | structural:empty-catch, structural:skipped-test, contextual:review | 0/1 policy |
| HDP-DEBUG-003 | debugging | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEBUG-004 | debugging | SHOULD | convention | active | codeflow-convention · confirmed | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-DEBUG-005 | debugging | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEBUG-006 | debugging | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-DEPS-001 | dependencies | MUST_NOT | policy | active | project-policy · corrected | contextual (partial) | policy:SCOPE-001, contextual:review | 1/2 policy |
| HDP-DEPS-002 | dependencies | MUST_NOT | policy | active | project-policy · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEPS-003 | dependencies | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEPS-004 | dependencies | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DEPS-005 | dependencies | SHOULD | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-PATTERN-001 | design-patterns | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-PATTERN-002 | design-patterns | SHOULD | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-PATTERN-003 | design-patterns | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-PATTERN-004 | design-patterns | SHOULD_NOT | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-PATTERN-005 | design-patterns | SHOULD_NOT | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-DETER-001 | deterministic-tests-time-randomness | SHOULD | convention | active | codeflow-convention · downgraded | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-DETER-002 | deterministic-tests-time-randomness | MUST_NOT | convention | active | codeflow-convention · downgraded | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-DETER-003 | deterministic-tests-time-randomness | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-DETER-004 | deterministic-tests-time-randomness | MUST_NOT | convention | active | verified-source · confirmed | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-DETER-005 | deterministic-tests-time-randomness | SHOULD | recommendation | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-DETER-006 | deterministic-tests-time-randomness | SHOULD | recommendation | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-DETER-007 | deterministic-tests-time-randomness | SHOULD | recommendation | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-IDEMC-001 | distributed-idempotent-consumer | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 3/4 policy |
| HDP-IDEMC-002 | distributed-idempotent-consumer | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMC-003 | distributed-idempotent-consumer | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMC-004 | distributed-idempotent-consumer | SHOULD | recommendation | active | justified-recommendation · downgraded | test (partial) | check:unit, check:integration | 0/1 policy |
| HDP-IDEMC-005 | distributed-idempotent-consumer | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-IDEMC-006 | distributed-idempotent-consumer | MUST | invariant | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-IDEMC-007 | distributed-idempotent-consumer | MUST | invariant | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-ERR-001 | error-handling | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | structural:empty-catch, contextual:review | 1/1 |
| HDP-ERR-002 | error-handling | SHOULD | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 2/2 |
| HDP-ERR-003 | error-handling | MUST_NOT | invariant | active | verified-source · confirmed | contextual (partial) | contextual:review | 2/2 |
| HDP-ERR-004 | error-handling | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-IDEMK-001 | http-idempotency-key | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMK-002 | http-idempotency-key | MUST | policy | active | codeflow-convention · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMK-003 | http-idempotency-key | SHOULD | recommendation | active | verified-source · downgraded | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMK-004 | http-idempotency-key | SHOULD | recommendation | active | verified-source · downgraded | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-IDEMK-005 | http-idempotency-key | SHOULD | convention | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/1 |
| HDP-IDEMK-006 | http-idempotency-key | MUST_NOT | invariant | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/2 policy |
| HDP-IDEMK-007 | http-idempotency-key | MUST_NOT | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit, check:integration | 0/1 policy |
| HDP-IDEMK-008 | http-idempotency-key | SHOULD | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-JCONC-001 | java-concurrency | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-JCONC-002 | java-concurrency | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-JCONC-003 | java-concurrency | MUST | convention | active | verified-source · corrected | contextual (partial) | contextual:review, structural:empty-catch | 2/2 |
| HDP-JCONC-004 | java-concurrency | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-JCONC-005 | java-concurrency | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-JCONC-006 | java-concurrency | SHOULD | recommendation | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-JCONC-007 | java-concurrency | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-JTEST-001 | java-testing | MUST_NOT | convention | active | codeflow-convention · corrected | static (partial) | structural:skipped-test, contextual:review | 0/1 policy |
| HDP-JTEST-002 | java-testing | MUST_NOT | convention | active | codeflow-convention · confirmed | static (partial) | structural:trivial-assertion, contextual:review | 0/1 policy |
| HDP-JTEST-003 | java-testing | MUST | convention | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 2/2 |
| HDP-JTEST-004 | java-testing | MUST_NOT | convention | active | codeflow-convention · corrected | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-JTEST-005 | java-testing | SHOULD | recommendation | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-JTEST-006 | java-testing | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-JTEST-007 | java-testing | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:integration | 1/1 |
| HDP-JTEST-008 | java-testing | SHOULD | recommendation | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-JTX-001 | java-transactions | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-JTX-002 | java-transactions | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration, contextual:review | 1/1 |
| HDP-JTX-003 | java-transactions | MUST_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review, structural:empty-catch | 0/1 policy |
| HDP-JTX-004 | java-transactions | MUST_NOT | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-JTX-005 | java-transactions | SHOULD | convention | active | verified-source · downgraded | test (partial) | check:integration, contextual:review | 1/1 |
| HDP-JTX-006 | java-transactions | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:integration | 1/1 |
| HDP-JTX-007 | java-transactions | SHOULD_NOT | recommendation | active | codeflow-convention · confirmed | test (partial) | check:integration | 0/1 policy |
| HDP-PAGE-001 | keyset-pagination | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/2 policy |
| HDP-PAGE-002 | keyset-pagination | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-PAGE-003 | keyset-pagination | SHOULD_NOT | recommendation | active | justified-recommendation · downgraded | test (partial) | check:unit | 0/1 policy |
| HDP-PAGE-004 | keyset-pagination | MUST | convention | active | codeflow-convention · corrected | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-PAGE-005 | keyset-pagination | SHOULD | recommendation | active | verified-source · corrected | manual (partial) | — | 1/2 policy |
| HDP-PAGE-006 | keyset-pagination | SHOULD | convention | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-PAGE-007 | keyset-pagination | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 2/2 |
| HDP-PAGE-008 | keyset-pagination | SHOULD_NOT | recommendation | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-001 | layered-architecture | MUST_NOT | policy | active | project-policy · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-002 | layered-architecture | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-003 | layered-architecture | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-004 | layered-architecture | SHOULD | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-005 | layered-architecture | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LAYER-006 | layered-architecture | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-LEASE-001 | lease-fencing-token | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-LEASE-002 | lease-fencing-token | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-LEASE-003 | lease-fencing-token | MUST_NOT | invariant | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-LEASE-004 | lease-fencing-token | SHOULD | recommendation | active | verified-source · downgraded | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-LEASE-005 | lease-fencing-token | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:unit, check:integration | 0/1 policy |
| HDP-LEASE-006 | lease-fencing-token | MUST_NOT | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit, check:integration | 0/1 policy |
| HDP-LEASE-007 | lease-fencing-token | MUST_NOT | policy | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-NPLUS-001 | n-plus-one-batching | SHOULD_NOT | recommendation | active | codeflow-convention · corrected | contextual (partial) | contextual:review, check:unit | 0/1 policy |
| HDP-NPLUS-002 | n-plus-one-batching | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-NPLUS-003 | n-plus-one-batching | MUST | convention | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-NPLUS-004 | n-plus-one-batching | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-NPLUS-005 | n-plus-one-batching | MUST_NOT | invariant | active | verified-source · corrected | static (partial) | structural:sql-concatenation, contextual:review | 1/1 |
| HDP-NPLUS-006 | n-plus-one-batching | MUST | convention | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-NPLUS-007 | n-plus-one-batching | SHOULD | convention | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-NPLUS-008 | n-plus-one-batching | SHOULD | recommendation | active | codeflow-convention · confirmed | contextual (partial) | contextual:review, check:integration | 0/1 policy |
| HDP-NEST-001 | nestjs | MUST_NOT | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-NEST-002 | nestjs | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-NEST-003 | nestjs | SHOULD_NOT | convention | active | verified-source · downgraded | contextual (partial) | contextual:review | 1/1 |
| HDP-NEST-004 | nestjs | SHOULD_NOT | convention | active | codeflow-convention · downgraded | contextual (partial) | contextual:review | 0/1 policy |
| HDP-NEST-005 | nestjs | SHOULD_NOT | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-NEST-006 | nestjs | SHOULD | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-NEST-007 | nestjs | SHOULD | convention | active | codeflow-convention · confirmed | static (partial) | check:lint | 1/1 |
| HDP-NEST-008 | nestjs | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-NODECPU-001 | node-event-loop-cpu-blocking | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-NODECPU-002 | node-event-loop-cpu-blocking | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit | 2/2 |
| HDP-NODECPU-003 | node-event-loop-cpu-blocking | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-NODECPU-004 | node-event-loop-cpu-blocking | MUST | invariant | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 1/2 policy |
| HDP-NODECPU-005 | node-event-loop-cpu-blocking | MUST_NOT | invariant | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-NODECPU-006 | node-event-loop-cpu-blocking | SHOULD_NOT | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-NODECPU-007 | node-event-loop-cpu-blocking | SHOULD_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-NODECPU-008 | node-event-loop-cpu-blocking | SHOULD | convention | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-RETRY-001 | node-retry-deadline | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-RETRY-002 | node-retry-deadline | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-RETRY-003 | node-retry-deadline | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-RETRY-004 | node-retry-deadline | SHOULD | recommendation | active | verified-source · downgraded | test (partial) | check:unit | 1/1 |
| HDP-RETRY-005 | node-retry-deadline | SHOULD_NOT | recommendation | active | justified-recommendation · downgraded | test (partial) | check:unit | 0/1 policy |
| HDP-RETRY-006 | node-retry-deadline | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-RETRY-007 | node-retry-deadline | SHOULD | recommendation | active | verified-source · downgraded | contextual (partial) | contextual:review | 1/1 |
| HDP-RETRY-008 | node-retry-deadline | SHOULD | convention | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-STREAM-001 | node-streams-backpressure | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-STREAM-002 | node-streams-backpressure | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-STREAM-003 | node-streams-backpressure | MUST | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-STREAM-004 | node-streams-backpressure | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:unit | 0/1 policy |
| HDP-STREAM-005 | node-streams-backpressure | SHOULD | convention | active | justified-recommendation · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-STREAM-006 | node-streams-backpressure | SHOULD_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-STREAM-007 | node-streams-backpressure | SHOULD | convention | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-OCC-001 | optimistic-concurrency-version-check | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-OCC-002 | optimistic-concurrency-version-check | MUST_NOT | invariant | active | justified-recommendation · confirmed | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-OCC-003 | optimistic-concurrency-version-check | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit | 3/3 |
| HDP-OCC-004 | optimistic-concurrency-version-check | SHOULD | convention | active | verified-source · downgraded | test (partial) | check:unit | 1/2 policy |
| HDP-OCC-005 | optimistic-concurrency-version-check | MUST_NOT | invariant | active | justified-recommendation · corrected | contextual (partial) | contextual:review, check:unit | 0/1 policy |
| HDP-OCC-006 | optimistic-concurrency-version-check | MUST | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-OCC-007 | optimistic-concurrency-version-check | SHOULD_NOT | recommendation | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-OCC-008 | optimistic-concurrency-version-check | SHOULD | recommendation | active | verified-source · corrected | test (partial) | check:unit | 1/1 |
| HDP-STRUCT-001 | project-structure | MUST | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-STRUCT-002 | project-structure | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-STRUCT-003 | project-structure | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-STRUCT-004 | project-structure | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-STRUCT-005 | project-structure | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | policy:SCOPE-001, contextual:review | 0/1 policy |
| HDP-PY-001 | python | MUST_NOT | convention | active | verified-source · corrected | static (partial) | structural:empty-catch, check:lint, contextual:review | 1/1 |
| HDP-PY-002 | python | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | check:lint, contextual:review | 1/1 |
| HDP-PY-003 | python | MUST_NOT | convention | active | verified-source · corrected | static (partial) | check:lint | 1/1 |
| HDP-PY-004 | python | SHOULD_NOT | convention | active | codeflow-convention · downgraded | contextual (partial) | contextual:review | 0/1 policy |
| HDP-PY-005 | python | SHOULD | convention | active | codeflow-convention · confirmed | static (partial) | check:typecheck, check:lint | 1/1 |
| HDP-PY-006 | python | SHOULD | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-PY-007 | python | SHOULD | convention | active | verified-source · corrected | static (partial) | check:lint | 1/1 |
| HDP-PY-008 | python | SHOULD | convention | active | codeflow-convention · corrected | test (partial) | check:unit | 1/1 |
| HDP-REACT-001 | react | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | check:lint, contextual:review | 1/1 |
| HDP-REACT-002 | react | SHOULD_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review, check:lint | 1/1 |
| HDP-REACT-003 | react | SHOULD | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-REACT-004 | react | MUST | convention | active | verified-source · corrected | static (partial) | check:lint, contextual:review | 1/1 |
| HDP-REACT-005 | react | MUST | convention | active | verified-source · confirmed | static (partial) | check:lint, contextual:review | 1/1 |
| HDP-REACT-006 | react | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-REACT-007 | react | MUST_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-REACT-008 | react | SHOULD | recommendation | active | justified-recommendation · confirmed | test (partial) | check:unit, check:lint | 1/1 |
| HDP-TOKIO-001 | rust-tokio-blocking | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | structural:rust-blocking-in-async, contextual:review | 1/1 |
| HDP-TOKIO-002 | rust-tokio-blocking | MUST_NOT | invariant | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-TOKIO-003 | rust-tokio-blocking | MUST_NOT | invariant | active | verified-source · corrected | static (partial) | diagnostic:clippy::await_holding_lock, contextual:review | 2/2 |
| HDP-TOKIO-004 | rust-tokio-blocking | SHOULD | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-RUST-001 | rust | MUST | convention | active | verified-source · corrected | static (partial) | diagnostic:clippy::undocumented_unsafe_blocks, contextual:review | 2/2 |
| HDP-RUST-002 | rust | SHOULD | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-RUST-003 | rust | MUST_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-RUST-004 | rust | MUST_NOT | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-RUST-005 | rust | SHOULD | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-RUST-006 | rust | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | diagnostic:clippy::await_holding_lock, contextual:review | 1/1 |
| HDP-RUST-007 | rust | MUST | convention | active | verified-source · confirmed | static (partial) | check:lint, contextual:review | 1/1 |
| HDP-SEC-001 | security | MUST_NOT | invariant | active | verified-source · corrected | static (partial) | structural:sql-concatenation, contextual:review | 4/4 |
| HDP-SEC-002 | security | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | structural:hardcoded-secret | 2/2 |
| HDP-SEC-003 | security | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-SEC-004 | security | MUST | invariant | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-SEC-005 | security | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 2/2 |
| HDP-SEC-006 | security | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | structural:tls-verification-off, structural:dynamic-eval | 2/2 |
| HDP-SEC-007 | security | MUST_NOT | invariant | active | verified-source · confirmed | static (partial) | structural:html-injection-sink, contextual:review | 1/1 |
| HDP-SOLID-001 | solid-design | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SOLID-002 | solid-design | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SOLID-003 | solid-design | SHOULD | convention | active | justified-recommendation · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SOLID-004 | solid-design | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SOLID-005 | solid-design | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SOLID-006 | solid-design | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQL-001 | sql-data-access | MUST_NOT | invariant | active | verified-source · corrected | static (partial) | structural:sql-concatenation, contextual:review | 1/1 |
| HDP-SQL-002 | sql-data-access | MUST | policy | active | codeflow-convention · corrected | manual (partial) | — | 0/1 policy |
| HDP-SQL-003 | sql-data-access | MUST_NOT | policy | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQL-004 | sql-data-access | MUST_NOT | policy | active | codeflow-convention · corrected | contextual (partial) | contextual:review, check:integration | 0/1 policy |
| HDP-SQL-005 | sql-data-access | SHOULD_NOT | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQL-006 | sql-data-access | SHOULD_NOT | recommendation | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQL-007 | sql-data-access | SHOULD | recommendation | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQL-008 | sql-data-access | SHOULD | recommendation | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQLID-001 | sql-injection-dynamic-identifiers | MUST_NOT | invariant | active | verified-source · corrected | static (partial) | structural:sql-concatenation, check:unit, contextual:review | 1/1 |
| HDP-SQLID-002 | sql-injection-dynamic-identifiers | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-SQLID-003 | sql-injection-dynamic-identifiers | MUST | convention | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 2/2 |
| HDP-SQLID-004 | sql-injection-dynamic-identifiers | MUST | convention | active | justified-recommendation · corrected | test (partial) | check:unit, contextual:review | 0/1 policy |
| HDP-SQLID-005 | sql-injection-dynamic-identifiers | MUST | convention | active | verified-source · confirmed | test (partial) | check:unit, structural:sql-concatenation | 1/1 |
| HDP-SQLID-006 | sql-injection-dynamic-identifiers | SHOULD | convention | active | verified-source · confirmed | test (partial) | check:unit | 1/1 |
| HDP-SQLID-007 | sql-injection-dynamic-identifiers | MUST_NOT | convention | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-SQLID-008 | sql-injection-dynamic-identifiers | SHOULD | recommendation | active | codeflow-convention · confirmed | manual (partial) | — | 0/1 policy |
| HDP-SQLITE-001 | sqlite-transactions-and-busy | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 2/2 |
| HDP-SQLITE-002 | sqlite-transactions-and-busy | MUST | invariant | active | verified-source · corrected | test (partial) | check:integration, contextual:review | 2/2 |
| HDP-SQLITE-003 | sqlite-transactions-and-busy | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 2/2 |
| HDP-SQLITE-004 | sqlite-transactions-and-busy | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit | 2/2 |
| HDP-SQLITE-005 | sqlite-transactions-and-busy | SHOULD | recommendation | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SQLITE-006 | sqlite-transactions-and-busy | SHOULD | recommendation | active | verified-source · corrected | manual (partial) | — | 1/1 |
| HDP-SQLITE-007 | sqlite-transactions-and-busy | SHOULD_NOT | recommendation | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-SSRF-001 | ssrf-outbound-fetch | MUST | invariant | active | verified-source · corrected | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-SSRF-002 | ssrf-outbound-fetch | MUST_NOT | invariant | active | verified-source · confirmed | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-SSRF-003 | ssrf-outbound-fetch | MUST | convention | active | verified-source · confirmed | test (partial) | check:unit, contextual:review | 1/1 |
| HDP-SSRF-004 | ssrf-outbound-fetch | MUST | invariant | active | verified-source · confirmed | test (partial) | check:integration, check:unit | 1/1 |
| HDP-SSRF-005 | ssrf-outbound-fetch | MUST | convention | active | codeflow-convention · confirmed | test (partial) | check:unit | 0/1 policy |
| HDP-SSRF-006 | ssrf-outbound-fetch | SHOULD | convention | active | justified-recommendation · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-SSRF-007 | ssrf-outbound-fetch | SHOULD | recommendation | active | verified-source · corrected | manual (partial) | — | 1/1 |
| HDP-TEST-001 | testing | MUST_NOT | policy | active | codeflow-convention · downgraded | static (partial) | policy:TEST-004, structural:skipped-test, structural:deleted-test | 0/1 policy |
| HDP-TEST-002 | testing | MUST_NOT | policy | active | codeflow-convention · downgraded | manual (partial) | — | 0/1 policy |
| HDP-TEST-003 | testing | MUST_NOT | policy | active | codeflow-convention · downgraded | static (partial) | structural:trivial-assertion | 0/1 policy |
| HDP-TEST-004 | testing | MUST | policy | active | codeflow-convention · downgraded | test (partial) | check:unit, check:integration, contextual:review | 0/1 policy |
| HDP-TEST-005 | testing | SHOULD | recommendation | active | codeflow-convention · confirmed | manual (partial) | — | 0/1 policy |
| HDP-TEST-006 | testing | SHOULD_NOT | recommendation | active | verified-source · confirmed | manual (partial) | — | 1/1 |
| HDP-OUTBOX-001 | transactional-outbox | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-OUTBOX-002 | transactional-outbox | MUST_NOT | invariant | active | verified-source · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-OUTBOX-003 | transactional-outbox | MUST | invariant | active | justified-recommendation · corrected | test (partial) | check:unit, check:integration | 0/1 policy |
| HDP-OUTBOX-004 | transactional-outbox | SHOULD | recommendation | active | verified-source · downgraded | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-OUTBOX-005 | transactional-outbox | MUST_NOT | invariant | active | justified-recommendation · corrected | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-OUTBOX-006 | transactional-outbox | MUST | invariant | active | verified-source · confirmed | test (partial) | check:unit, check:integration | 1/2 policy |
| HDP-OUTBOX-007 | transactional-outbox | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-OUTBOX-008 | transactional-outbox | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-TSASYNC-001 | typescript-async | MUST | invariant | active | verified-source · corrected | static (partial) | diagnostic:@typescript-eslint/no-floating-promises, contextual:review | 2/2 |
| HDP-TSASYNC-002 | typescript-async | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-TSASYNC-003 | typescript-async | MUST_NOT | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-TSASYNC-004 | typescript-async | SHOULD | recommendation | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-TSASYNC-005 | typescript-async | SHOULD | convention | active | verified-source · confirmed | contextual (partial) | contextual:review | 1/1 |
| HDP-TSASYNC-006 | typescript-async | SHOULD | convention | active | codeflow-convention · confirmed | contextual (partial) | contextual:review | 0/1 policy |
| HDP-TSASYNC-007 | typescript-async | SHOULD_NOT | convention | active | codeflow-convention · corrected | contextual (partial) | contextual:review | 0/1 policy |
| HDP-TS-001 | typescript-types | MUST_NOT | convention | active | verified-source · confirmed | static (partial) | structural:ts-any, diagnostic:@typescript-eslint/no-explicit-any | 2/2 |
| HDP-TS-002 | typescript-types | MUST | invariant | active | verified-source · corrected | contextual (partial) | contextual:review | 1/1 |
| HDP-TS-003 | typescript-types | MUST_NOT | policy | active | verified-source · corrected | static (partial) | structural:ts-suppression, diagnostic:@typescript-eslint/ban-ts-comment, check:typecheck | 2/2 |
| HDP-TS-004 | typescript-types | SHOULD | recommendation | active | justified-recommendation · confirmed | manual (partial) | — | 1/1 |
