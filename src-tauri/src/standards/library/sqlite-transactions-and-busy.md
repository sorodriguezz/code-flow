---
id: sqlite-transactions-and-busy
title: Transacciones SQLite - BEGIN IMMEDIATE, busy_timeout, WAL y savepoints
description: Evita SQLITE_BUSY y lecturas obsoletas al escribir en SQLite desde Node con transacciones de escritura inmediatas, espera acotada y rollback en toda ruta de error.
applies: [typescript, javascript, sql]
files: ["*.ts", "*.js", "*.cjs", "*.mjs", "*.sql"]
origin: codeflow
unit:
  domain: data.sqlite
  version: "1.0.0"
  signals:
    - [sqlite, node:sqlite, DatabaseSync, better-sqlite3, "database is locked", "SQLITE_BUSY", "busy_timeout", "la base está bloqueada", "concurrent writers sqlite", "escrituras concurrentes en sqlite"]
    - [transaction, transaccion, "BEGIN", commit, rollback, savepoint, busy, "database is locked", SQLITE_BUSY, WAL]
  invariant: Toda transaccion que lee y luego escribe empieza con BEGIN IMMEDIATE (un BEGIN diferido que luego escribe puede fallar con SQLITE_BUSY o BUSY_SNAPSHOT sin esperar). Cada conexion fija busy_timeout. COMMIT o ROLLBACK ocurren en toda ruta, y un ROLLBACK que falle no tapa el error original (se comprueba db.isTransaction). Para anidar se usan SAVEPOINT/RELEASE/ROLLBACK TO, nunca un segundo BEGIN. WAL permite lectores durante una escritura, pero sigue habiendo un solo escritor.
  related: [optimistic-concurrency-version-check, check-then-act-races-node, sql-data-access]
  verification: [sqlite-upgrade-busy, sqlite-rollback-on-throw, sqlite-savepoint-partial]
  sources: ["https://www.sqlite.org/lang_transaction.html", "https://www.sqlite.org/wal.html", "https://www.sqlite.org/c3ref/busy_handler.html", "https://www.sqlite.org/c3ref/busy_timeout.html", "https://www.sqlite.org/lang_savepoint.html", "https://www.sqlite.org/rescode.html", "https://nodejs.org/api/sqlite.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-SQLITE-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Inicia con BEGIN IMMEDIATE todo bloque que lee y luego escribe en SQLite con más de una conexión posible; no uses BEGIN diferido."
    rationale: "Un BEGIN diferido que lee y luego escribe puede fallar con SQLITE_BUSY (en WAL, BUSY_SNAPSHOT) sin esperar el busy_timeout; esperar no arregla una lectura ya obsoleta. BEGIN IMMEDIATE toma el escritor al empezar y, si lo consigue, ninguna operación posterior hasta el COMMIT devuelve BUSY (en modo WAL)."
    applies: { all: ["operation:sql", "signals"] }
    related: ["HDP-OCC-001"]
    verification: { mode: "test", verifiers: ["check:unit","check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí lang_transaction y rescode (BUSY_SNAPSHOT, garantía de BEGIN IMMEDIATE). Comprobado con Node 26.13 + SQLite 3.54 (timeout 2000): el UPDATE tras SELECT falla en 0 ms con 517 (otra conexión confirmó) y con 5 (otra conexión con escritura abierta); BEGIN IMMEDIATE sí espera (338 ms con timeout 300). Corregido: applies ahora exige signals (la regla disparaba con cualquier SQL, p. ej. Postgres); añadida fuente rescode." }
    sources:
      - { url: "https://www.sqlite.org/lang_transaction.html", title: "Transaction (SQLite)", kind: "official", claim: "BEGIN diferido no inicia la transacción hasta el primer acceso y una escritura posterior a un SELECT puede devolver SQLITE_BUSY; BEGIN IMMEDIATE inicia ya una transacción de escritura.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.sqlite.org/rescode.html", title: "Result and error codes (SQLite)", kind: "official", claim: "SQLITE_BUSY_SNAPSHOT ocurre en WAL cuando una conexión promueve una lectura a escritura y otra ya escribió e invalidó las lecturas previas; si BEGIN IMMEDIATE tiene éxito, ninguna operación posterior hasta el COMMIT devuelve SQLITE_BUSY.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLITE-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Fija busy_timeout en cada conexión (opción timeout o PRAGMA busy_timeout) cuando haya más de un escritor posible; no abras con timeout 0."
    rationale: "Sin busy handler, SQLite devuelve SQLITE_BUSY de inmediato en vez de esperar al otro escritor; node:sqlite abre con timeout 0 por defecto. El timeout no ayuda a un BEGIN diferido que ya leyó (ver HDP-SQLITE-001)."
    applies: { all: ["operation:sql", "signals"] }
    verification: { mode: "test", verifiers: ["check:integration","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí busy_timeout/busy_handler (callback NULL por defecto: BUSY inmediato) y la doc de node:sqlite (timeout por defecto 0, opción desde 22.16/24.0). Comprobado: PRAGMA busy_timeout da 0 sin opción y 1234 con timeout:1234. Corregido: applies con signals y fuente de Node añadida." }
    sources:
      - { url: "https://www.sqlite.org/c3ref/busy_timeout.html", title: "sqlite3_busy_timeout (SQLite)", kind: "official", claim: "busy_timeout instala un manejador que duerme y reintenta hasta acumular los milisegundos indicados antes de devolver SQLITE_BUSY; solo hay un manejador por conexión y un valor <= 0 lo desactiva.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://nodejs.org/api/sqlite.html", title: "node:sqlite (Node.js)", kind: "official", claim: "La opción timeout (busy timeout en ms, por defecto 0) existe desde Node 22.16/24.0 y database.isTransaction (envoltorio de sqlite3_get_autocommit) desde 22.16/24.0.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLITE-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Termina toda transacción con COMMIT o ROLLBACK en cada ruta, incluidas las de error; en el catch comprueba que sigue abierta (db.isTransaction) o tolera el fallo del ROLLBACK, y relanza el error original."
    rationale: "Ante SQLITE_FULL, IOERR, NOMEM o INTERRUPT SQLite puede haber deshecho ya la transacción; el ROLLBACK posterior lanza y esa excepción reemplaza al error original. Una transacción que queda abierta retiene el único escritor."
    applies: { all: ["operation:sql", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "La fuente dice que el ROLLBACK tras un rollback automático falla 'sin daño': el daño es de JS (la excepción tapa el original), no de SQLite. Reformulé el enunciado: comprobar isTransaction O tolerar el fallo (try/catch), no solo isTransaction (que no existe antes de Node 22.16 ni en otros drivers). Comprobado: ROLLBACK sin transacción lanza 'cannot rollback - no transaction is active'. Añadida fuente de Node." }
    sources:
      - { url: "https://www.sqlite.org/lang_transaction.html", title: "Transaction (SQLite)", kind: "official", claim: "SQLITE_FULL, IOERR, INTERRUPT y NOMEM pueden obligar a deshacer la transacción completa; el estado se consulta con sqlite3_get_autocommit y, si ya se deshizo, un ROLLBACK posterior falla sin más daño.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://nodejs.org/api/sqlite.html", title: "node:sqlite (Node.js)", kind: "official", claim: "La opción timeout (busy timeout en ms, por defecto 0) existe desde Node 22.16/24.0 y database.isTransaction (envoltorio de sqlite3_get_autocommit) desde 22.16/24.0.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLITE-004"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No ejecutes BEGIN dentro de otra transacción (ni después de un SAVEPOINT): para anidar usa SAVEPOINT y RELEASE; tras ROLLBACK TO haz RELEASE para sacar el savepoint de la pila."
    rationale: "Un segundo BEGIN da error, también si la primera transacción es un SAVEPOINT. ROLLBACK TO no cancela la transacción ni quita el savepoint; si es el más externo (abierto sin BEGIN), la transacción y el bloqueo siguen hasta su RELEASE (equivale a COMMIT) o un ROLLBACK."
    applies: { all: ["operation:sql", "signals"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Duda resuelta: 'ROLLBACK TO seguido de RELEASE' NO es estrictamente necesario dentro de un BEGIN (COMMIT libera todos los savepoints); sí lo es para cerrar un savepoint externo abierto sin BEGIN. Comprobado con node:sqlite 26.13: tras ROLLBACK TO isTransaction sigue true, un segundo ROLLBACK TO s funciona, RELEASE s luego da isTransaction=false y repetirlo da 'no such savepoint'; BEGIN dentro de SAVEPOINT da 'cannot start a transaction within a transaction'. Reescribí enunciado y rationale con ese matiz." }
    sources:
      - { url: "https://www.sqlite.org/lang_savepoint.html", title: "SAVEPOINT (SQLite)", kind: "official", claim: "ROLLBACK TO no cancela la transacción y deja el savepoint en la pila; RELEASE lo quita; un SAVEPOINT externo fuera de BEGIN se comporta como BEGIN DEFERRED y su RELEASE equivale a COMMIT.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.sqlite.org/lang_transaction.html", title: "Transaction (SQLite)", kind: "official", claim: "Un BEGIN dentro de una transacción falla con error, tanto si la transacción la inició un SAVEPOINT como un BEGIN previo; para anidar se usan SAVEPOINT y RELEASE.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLITE-005"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si recibes BUSY tras agotar el timeout, haz ROLLBACK y reintenta el bloque completo (leer, decidir, escribir), no solo la sentencia fallida."
    rationale: "Tras BUSY_SNAPSHOT la lectura previa quedó invalidada y la transacción sigue con la instantánea vieja: reintentar solo el UPDATE vuelve a fallar o escribiría sobre datos obsoletos."
    applies: { all: ["operation:sql", "signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Sensata por primeros principios y comprobada con Node 26.13 + SQLite 3.54: tras el 517 reintentar el UPDATE dentro de la misma transacción vuelve a dar 517 (dos intentos); con ROLLBACK + BEGIN IMMEDIATE + bloque completo el cambio se aplica. Añadí 'haz ROLLBACK' al enunciado (sin él el reintento es imposible) y applies con signals." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Se reintenta el bloque completo, no la sentencia.", status: "policy" }
  - id: "HDP-SQLITE-006"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Activa PRAGMA journal_mode=WAL una vez por base para que lectores y escritor convivan, sabiendo que sigue habiendo un solo escritor."
    rationale: "En WAL los lectores no bloquean al escritor, pero solo hay un escritor a la vez; no sustituye a BEGIN IMMEDIATE ni a busy_timeout. WAL no funciona sobre un sistema de archivos de red."
    applies: { all: ["operation:sql", "signals"] }
    exceptions:
      - { id: "network-filesystem", when: "el archivo está en un sistema de archivos de red o lo abren procesos de otras máquinas", requires: "dejar el journal_mode por defecto y decirlo en la respuesta" }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí wal.html: un solo escritor, el modo WAL persiste en el archivo, y no funciona sobre sistemas de archivos de red ni entre máquinas (excepción que faltaba, añadida). Comprobé que BEGIN IMMEDIATE de otra conexión da BUSY mientras una escritura está abierta. Applies con signals." }
    sources:
      - { url: "https://www.sqlite.org/wal.html", title: "Write-Ahead Logging (SQLite)", kind: "official", claim: "En WAL lectores y escritor pueden ejecutarse a la vez pero solo hay un escritor a la vez; una lectura larga puede impedir el checkpoint y el WAL puede crecer sin límite; el modo es persistente y no funciona sobre un sistema de archivos de red.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLITE-007"
    version: "1.1.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No mantengas una transacción de escritura abierta durante I/O externo ni lectores siempre activos: acorta las transacciones."
    rationale: "La transacción retiene el único escritor y los demás reciben BUSY; con lectores permanentes el checkpoint no avanza y el WAL crece sin límite."
    applies: { all: ["operation:sql", "signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí wal.html (checkpoint bloqueado por lectores solapados, WAL sin límite) y comprobé con node:sqlite que con una escritura abierta otra conexión recibe BUSY (errcode 5). Corregido solo el applies (signals)." }
    sources:
      - { url: "https://www.sqlite.org/wal.html", title: "Write-Ahead Logging (SQLite)", kind: "official", claim: "En WAL lectores y escritor pueden ejecutarse a la vez pero solo hay un escritor a la vez; una lectura larga puede impedir el checkpoint y el WAL puede crecer sin límite.", status: "verified", reviewed_at: "2026-12-09" }
---
# Transacciones SQLite - BEGIN IMMEDIATE, busy_timeout, WAL y savepoints

## Problema
Una transaccion `BEGIN` (DEFERRED, el valor por defecto) no toma ningun bloqueo hasta el primer acceso. Si lee y luego escribe, SQLite intenta promoverla a escritura; si otra conexion ya modifico la base, el `UPDATE` falla con `SQLITE_BUSY`. En modo WAL el codigo extendido es `SQLITE_BUSY_SNAPSHOT` (517): la lectura previa quedo invalidada y esperar no la arregla.

## Aplica
- Codigo Node (`node:sqlite`, better-sqlite3) con varias conexiones o procesos sobre el mismo archivo.
- Flujos leer-decidir-escribir, o varias sentencias que deben ser atomicas.

## No aplica
- Una sola sentencia DML suelta: ya es atomica (autocommit).
- Una unica conexion en un unico proceso sin concurrencia real: BEGIN diferido basta, aunque IMMEDIATE tampoco cuesta.
- Bases cliente-servidor (Postgres/MySQL): otro modelo de bloqueo.

## Procedimiento
1. Al abrir cada conexion: `new DatabaseSync(ruta, { timeout: 5000 })` (opcion `timeout` desde Node 22.16/24.0; por defecto 0) o `PRAGMA busy_timeout = 5000`. Hay un solo busy handler por conexion.
2. Una vez por base: `PRAGMA journal_mode=WAL` (persiste en el archivo). Lectores y escritor conviven; sigue habiendo un solo escritor.
3. Escritura: `BEGIN IMMEDIATE` (puede dar BUSY si hay otro escritor; con timeout espera). Ahi dentro lee y escribe.
4. `COMMIT` si todo salio bien; en el `catch`: `if (db.isTransaction) db.exec('ROLLBACK')` y relanza. SQLite puede haber deshecho ya la transaccion (SQLITE_FULL, IOERR, NOMEM, INTERRUPT), asi que un ROLLBACK ciego fallaria y taparia el error original.
5. Para anidar: `SAVEPOINT s`; al fallar, `ROLLBACK TO s` (deshace el tramo pero deja `s` en la pila) y luego `RELEASE s`; en exito `RELEASE s`. Dentro de un `BEGIN` el RELEASE no es obligatorio (el COMMIT libera todos los savepoints); si `s` es el savepoint mas externo, abierto sin `BEGIN`, la transaccion y el bloqueo siguen hasta su RELEASE (equivale a COMMIT) o un ROLLBACK.
6. Reintenta el bloque completo (no la sentencia) si recibes BUSY tras agotar el timeout.

## Invariantes
- Ninguna ruta sale de la funcion con la transaccion abierta (`db.isTransaction === false`).
- Todo bloque leer-luego-escribir corre bajo `BEGIN IMMEDIATE`.
- Ninguna conexion se abre con timeout 0 si hay mas de un escritor posible.
- No se ejecuta `BEGIN` dentro de otra transaccion.

## Errores frecuentes
- `BEGIN` diferido + SELECT + UPDATE: falla de inmediato (medido con timeout 2000, Node 26.13/SQLite 3.54: 0 ms; 517 si otra conexion ya confirmo, 5 si otra tiene escritura abierta). Al promover una lectura ya abierta SQLite no invoca el busy handler: esperar con el bloqueo de lectura retenido puede causar deadlock (doc de `sqlite3_busy_handler`). `BEGIN IMMEDIATE` si espera.
- `ROLLBACK` incondicional en el catch.
- Un segundo `BEGIN` para "anidar": error aunque la primera sea un SAVEPOINT.
- `ROLLBACK TO s` sin `RELEASE s`: el savepoint sigue en la pila (se puede repetir `ROLLBACK TO s`); si `s` era el savepoint mas externo, la transaccion y el bloqueo siguen abiertos.
- Transaccion larga con I/O externo dentro: retiene el unico escritor; los demas reciben BUSY. Con lectores siempre activos el WAL no se puede checkpointear y crece sin limite.

## Alternativas y compromisos
- `BEGIN EXCLUSIVE`: igual a IMMEDIATE en WAL; en otros modos bloquea lectores tambien.
- Un unico escritor serializado en el proceso (cola): evita BUSY entre hilos del proceso, pero no entre procesos.
- `synchronous=NORMAL` con WAL acelera, pero una transaccion confirmada puede perderse tras un corte de energia; FULL sincroniza en cada commit.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('a.db', { timeout: 5000 });
db.exec('PRAGMA journal_mode=WAL');
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e; }
}
tx(() => {
  const { bal } = db.prepare('SELECT bal FROM acct WHERE id=1').get();
  db.prepare('UPDATE acct SET bal=? WHERE id=1').run(bal - 5);
  db.exec('SAVEPOINT s1');
  try { db.exec("INSERT INTO acct VALUES (1,0)"); db.exec('RELEASE s1'); }
  catch { db.exec('ROLLBACK TO s1'); db.exec('RELEASE s1'); }
});
```

## Contraejemplo
```js
db.exec('BEGIN');                                    // diferido
const { bal } = db.prepare('SELECT bal FROM acct WHERE id=1').get();
// otra conexion confirma un UPDATE aqui
db.prepare('UPDATE acct SET bal=? WHERE id=1').run(bal - 5);
// lanza "database is locked" (errcode 517 en WAL); db.isTransaction sigue true
```
Rompe: leer-modificar-escribir sobre una instantanea ya vieja; el timeout no ayuda y, si se ignorara el error, se perderia la actualizacion ajena.

## Casos límite
- Tras el error 517 la transaccion sigue abierta: hay que hacer ROLLBACK y reintentar todo el bloque.
- `INSERT` que viola UNIQUE dentro de un SAVEPOINT: `ROLLBACK TO` deshace solo ese tramo; la transaccion externa sigue.
- `SAVEPOINT` fuera de una transaccion se comporta como `BEGIN DEFERRED`; `RELEASE` del mas externo equivale a `COMMIT`.
- Cerrar la conexion con una transaccion abierta la deshace.
- Los numeros JS se escriben como REAL en `node:sqlite`; ids enteros comparan bien contra columnas INTEGER, pero usa `bigint` para valores > 2^53.

## Verificación
- `sqlite-upgrade-busy`: con dos conexiones, A hace BEGIN+SELECT, B confirma un UPDATE, A actualiza: afirma el error de bloqueo (errcode 517) y que con `BEGIN IMMEDIATE` en A el mismo orden espera o falla en el BEGIN, nunca a mitad.
- `sqlite-rollback-on-throw`: lanza dentro de `tx`; afirma `db.isTransaction === false` y que no hay filas parciales.
- `sqlite-savepoint-partial`: error dentro de un savepoint; afirma que las escrituras previas sobreviven al COMMIT y las del tramo no.

## Versiones
- `node:sqlite`: desde Node 22.5.0 (sin flag desde 22.13/23.4, aun experimental; release candidate desde 25.7.0). Opcion `timeout` y `isTransaction`: Node 22.16 / 24.0. En versiones anteriores usa `PRAGMA busy_timeout` y `db.exec('ROLLBACK')` dentro de try/catch propio. En Node 26.11 la clase se renombro `Database` (y `StatementSync` a `Statement`); `DatabaseSync` queda como alias deprecado (DEP0210). Los ejemplos usan `DatabaseSync` (vale en todas).
- Semantica de BEGIN/SAVEPOINT/WAL: estable en SQLite 3.x; el codigo 517 (`SQLITE_BUSY_SNAPSHOT`) ocurre solo en modo WAL (rescode.html).
