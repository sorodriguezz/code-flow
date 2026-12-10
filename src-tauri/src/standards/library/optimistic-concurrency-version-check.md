---
id: optimistic-concurrency-version-check
title: Concurrencia optimista con columna de versión
description: Evita la actualización perdida (lost update) con UPDATE ... WHERE version=? y comprobando las filas afectadas.
applies: [typescript, javascript, sql]
files: ["*.ts", "*.js", "*.cjs", "*.mjs", "*.sql"]
origin: codeflow
unit:
  domain: data.concurrency
  version: "1.1.0"
  signals:
    - [optimistic, optimista, "version column", "columna de versión", etag, "if-match", "row version", "lost update", "actualización perdida", "actualizacion perdida"]
    - [update, guardar, save, conflict, conflicto, concurrent, concurrente, "412", "409", "affected rows", "filas afectadas", changes, rowCount, "dos usuarios editan el mismo registro", "last write wins", "se pisó el cambio de otro", "412 precondition failed", "if-match header", "stale update", "se pierden ediciones", "guardan al mismo tiempo"]
  invariant: El UPDATE incluye WHERE id=? AND version=? y fija version=version+1 en la misma sentencia. El resultado se decide por las filas afectadas (1 = aplicado; 0 = conflicto o inexistente, que se distingue con una lectura posterior). Un conflicto no se reintenta a ciegas con el mismo valor leído, sino que se relee y se vuelve a decidir o se devuelve al llamador. En MySQL el conteo por defecto cuenta filas cambiadas, no encontradas.
  related: [sqlite-transactions-and-busy, check-then-act-races-node, java-transactions]
  verification: [occ-two-writers, occ-missing-vs-conflict, occ-zero-rows-not-ignored]
  sources: ["https://www.postgresql.org/docs/current/sql-update.html", "https://www.postgresql.org/docs/current/transaction-iso.html", "https://dev.mysql.com/doc/c-api/8.4/en/mysql-affected-rows.html", "https://www.sqlite.org/c3ref/changes.html", "https://www.sqlite.org/lang_returning.html", "https://nodejs.org/api/sqlite.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-OCC-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Escribe con UPDATE ... SET version = version + 1 WHERE id = ? AND version = ? en una sola sentencia; comprobación y escritura no van en dos pasos."
    rationale: "Con un UPDATE sin versión el segundo escritor pisa al primero (lost update); en READ COMMITTED el WHERE se reevalúa contra la versión nueva, por eso la versión debe estar en él."
    applies: { any: ["operation:sql"] }
    exceptions:
      - { id: "otra-estrategia", when: "se usa bloqueo pesimista (SELECT ... FOR UPDATE), REPEATABLE READ o SERIALIZABLE con reintento de la transacción completa, o el cambio es una sola sentencia atómica (SET stock = stock - 1 WHERE stock >= 1)", requires: "que la estrategia evite el lost update y esté documentada" }
    related: ["HDP-SQLITE-001"]
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Releído PostgreSQL (aislamiento): en READ COMMITTED el segundo UPDATE reevalúa el WHERE; en REPEATABLE READ aborta y hay que reintentar. Comprobado con Node 26.13 + node:sqlite: dos lecturas de versión 1, guardados ok y conflict. La regla impedía alternativas válidas que la propia guía cita (bloqueo pesimista, REPEATABLE READ, sentencia atómica): añadida la excepción." }
    sources:
      - { url: "https://www.postgresql.org/docs/current/transaction-iso.html", title: "Transaction Isolation (PostgreSQL)", kind: "official", claim: "En READ COMMITTED el segundo UPDATE reevalúa el WHERE contra la versión nueva de la fila; en REPEATABLE READ falla con 'could not serialize access due to concurrent update' y la aplicación debe reintentar la transacción completa.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-OCC-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No obtengas la versión esperada releyéndola dentro del guardado: el valor esperado viene de la lectura del cliente."
    rationale: "Si se lee la versión dentro del guardado, otro escritor cabe entre la lectura y el UPDATE y la versión comprobada ya no es la que vio el usuario."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento: si la versión esperada se relee dentro del guardado, otro escritor cabe entre la lectura del usuario y la comprobación, y la comparación deja de proteger la edición del usuario. Sin fuente externa; es el núcleo de la técnica. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-OCC-002), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El valor esperado proviene de la lectura del cliente, no de una relectura.", status: "policy" }
  - id: "HDP-OCC-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Decide el resultado por las filas afectadas del UPDATE: 1 es aplicado y 0 nunca se trata como éxito (devuelve conflicto, 409 o 412)."
    rationale: "Ignorar el conteo convierte el conflicto en una pérdida silenciosa de la edición."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Releídos SQLite (sqlite3_changes), RFC 9110 13.1.1 y 15.5.10/15.5.13, y RFC 6585 secc. 3. 0 filas nunca es éxito. Con If-Match la respuesta es 412 (MAY) y la ejecución prohibida (MUST NOT); 409 es el conflicto genérico; 428 si exiges If-Match y falta. Añadidas las fuentes de HTTP; el enunciado ya admitía 409 o 412." }
    sources:
      - { url: "https://www.sqlite.org/c3ref/changes.html", title: "sqlite3_changes (SQLite)", kind: "official", claim: "Devuelve las filas modificadas, insertadas o borradas por la última sentencia INSERT, UPDATE o DELETE completada en la conexión, contando solo los cambios directos.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "Si If-Match evalúa a falso el servidor MUST NOT ejecutar el método y MAY responder 412; 409 indica conflicto con el estado actual del recurso.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.rfc-editor.org/rfc/rfc6585.html", title: "RFC 6585: Additional HTTP Status Codes", kind: "rfc", claim: "428 Precondition Required: el servidor exige que la petición sea condicional para evitar el lost update.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-OCC-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Con 0 filas afectadas relee la fila para distinguir: no existe es 'no encontrado' y existe con otra versión es 'conflicto'."
    rationale: "Ambos casos dan 0 filas pero requieren respuestas distintas del servicio."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Leído RFC 9110 13.2.1: con If-Match sobre un recurso inexistente la respuesta correcta es 404 y no 412, lo que respalda distinguir los dos casos. Pero distinguirlos es diseño de la API, no un invariante: una API que responda siempre 409 no pierde datos. De MUST/convention a SHOULD/convention." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc9110.html", title: "RFC 9110: HTTP Semantics", kind: "rfc", claim: "Un servidor MUST ignorar las precondiciones si la respuesta sin ellas no sería 2xx ni 412 (p. ej. 404), de modo que un recurso inexistente responde 404 y no 412.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un id inexistente devuelve 'missing', no 'conflict'.", status: "policy" }
  - id: "HDP-OCC-005"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No reintentes automáticamente tras un conflicto reenviando el mismo cuerpo con la versión recién leída: relee, vuelve a decidir sobre la fila fresca, o devuelve el conflicto al llamador."
    rationale: "Reenviar el mismo cuerpo con la versión nueva (forzar) sobrescribe en silencio el cambio ajeno: reintroduce el lost update que la versión evita. Reenviarlo con la misma versión esperada no corrompe nada, pero fallará siempre y solo gasta intentos."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review","check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Comprobado con Node 26.13 + node:sqlite: reintentar con la misma versión esperada da conflict las dos veces (inofensivo, inútil); forzar con la versión recién leída devuelve ok y deja el cuerpo viejo sobre el cambio ajeno. La rationale original atribuía el lost update a reenviar el mismo valor esperado, lo cual era inexacto; reescritos enunciado y rationale. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-OCC-005), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un conflicto se resuelve con la fila fresca, no repitiendo el mismo expected.", status: "policy" }
  - id: "HDP-OCC-006"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Incrementa version en todo camino que modifique la tabla (jobs, migraciones, otros servicios), no solo en el guardado principal."
    rationale: "Una escritura que no incrementa la versión es invisible para los editores concurrentes y desactiva la detección."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de esquema: toda escritura que no suba la versión es invisible a los editores concurrentes. Se puede reforzar con un trigger de base de datos; la regla no lo exige. Sin fuente externa; sin cambios." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cada UPDATE exitoso incrementa version exactamente en 1.", status: "policy" }
  - id: "HDP-OCC-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No uses updated_at como versión: usa un contador entero (o un hash si no quieres columna extra, sabiendo que no detecta A, B, A)."
    rationale: "El timestamp tiene resolución limitada y dos escrituras en el mismo tick coinciden."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Razonamiento: un timestamp tiene resolución finita y puede retroceder con el reloj; dos escrituras en el mismo tick coinciden. El contador entero evita ambos. Un hash no detecta A, B, A, como dice la propia regla. Sin fuente externa." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La versión es un contador entero.", status: "policy" }
  - id: "HDP-OCC-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si necesitas la versión nueva sin otra lectura, usa UPDATE ... RETURNING version (SQLite 3.35.0 o posterior, PostgreSQL); cero filas devueltas equivale a 0 afectadas."
    rationale: "Evita una lectura posterior que podría ver una versión de otro escritor."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Releído SQLite RETURNING: desde 3.35.0, también en UPDATE, con valores posteriores al cambio. Comprobado en SQLite 3.54.1 (Node 26.13): sin coincidencias no devuelve fila. La parte de PostgreSQL no se leyó aquí. Fuente pasada de unverified a verified." }
    sources:
      - { url: "https://www.sqlite.org/lang_returning.html", title: "RETURNING (SQLite)", kind: "official", claim: "UPDATE ... RETURNING se admite desde SQLite 3.35.0 (2021-03-12) y devuelve una fila por fila actualizada, con los valores posteriores al cambio.", status: "verified", reviewed_at: "2026-12-09" }
---
# Concurrencia optimista con columna de versión

## Problema
Dos clientes leen la misma fila, cada uno modifica su copia y escribe. Con un `UPDATE ... WHERE id=?` el segundo pisa al primero sin enterarse (lost update). Un bloqueo no sirve cuando entre leer y escribir hay una pausa humana o de red.

## Aplica
- Edición concurrente de un registro (formularios, API con `ETag`/`If-Match`, sincronización).
- Cualquier lectura-modificación-escritura donde la lectura ocurre fuera de la transacción de escritura.

## No aplica
- Incrementos o cambios expresables en una sola sentencia (`SET stock = stock - 1 WHERE stock >= 1`): ya son atómicos, no hace falta versión.
- Contención alta sobre la misma fila (contadores calientes): los conflictos dominan; usa bloqueo pesimista o una cola por clave.

## Procedimiento
1. Columna `version INTEGER NOT NULL DEFAULT 1`. La lectura devuelve `version` junto con los datos y el cliente la conserva.
2. Escritura en una sola sentencia: `UPDATE t SET body=?, version=version+1 WHERE id=? AND version=?`.
3. Lee el conteo de filas afectadas del resultado (`changes` en node:sqlite). `1` = aplicado. `0` = nada aplicado.
4. Si es `0`, decide: relee la fila; si no existe, "no encontrado"; si existe con otra versión, "conflicto" (HTTP hacia fuera: 412 si falla `If-Match`, 409 si el conflicto es de otro tipo; 428 si exiges la cabecera y falta).
5. Ante un conflicto, el llamador fusiona o reintenta con la fila fresca. Nunca reenvíes el mismo `expected` ni leas la versión nueva para "forzar".
6. Si necesitas la versión nueva sin otra lectura: `... RETURNING version` (SQLite ≥ 3.35.0, PostgreSQL). Cero filas devueltas equivale a `0` afectadas.

## Invariantes
- Comprobación y escritura ocurren en una única sentencia, no en dos.
- Cada UPDATE exitoso incrementa `version` exactamente en 1.
- Un resultado de 0 filas nunca se trata como éxito.
- El valor esperado proviene de la lectura del cliente, no de una relectura dentro del guardado.

## Errores frecuentes
- Leer `version` dentro del guardado ("SELECT version; if igual; UPDATE"): son dos pasos, otro escritor cabe en medio, y la versión comprobada ya no es la que vio el usuario.
- No mirar `changes`/filas afectadas.
- Reintentar tras un conflicto el mismo cuerpo con la versión recién leída: pisa el cambio ajeno (lost update).
- Fecha `updated_at` como versión: resolución limitada, dos escrituras en el mismo tick coinciden.
- Actualizar sin `version=version+1` en caminos secundarios (jobs, migraciones): invalida el esquema.

## Alternativas y compromisos
- Bloqueo pesimista (bloquear la fila al leerla): sin conflictos visibles, pero retiene la fila y exige transacción abierta durante la edición.
- Nivel REPEATABLE READ en PostgreSQL: el motor aborta con `could not serialize access due to concurrent update` y el manual exige reintentar toda la transacción; en READ COMMITTED el segundo UPDATE reevalúa el WHERE contra la versión nueva, por eso la columna de versión sigue haciendo falta en el WHERE.
- Hash del contenido en vez de contador: sin columna extra, pero caro y no detecta A→B→A.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE doc(id INTEGER PRIMARY KEY, body TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1); INSERT INTO doc(id,body) VALUES (1,'a')");
const read = id => db.prepare('SELECT body, version FROM doc WHERE id=?').get(id);
function save(id, body, expected) {
  const r = db.prepare('UPDATE doc SET body=?, version=version+1 WHERE id=? AND version=?').run(body, id, expected);
  if (r.changes === 1) return 'ok';
  return read(id) ? 'conflict' : 'missing';
}
const x = read(1), y = read(1);
console.log(save(1, 'x', x.version), save(1, 'y', y.version), save(99, 'z', 1)); // ok conflict missing
```

## Contraejemplo
```js
const a = read(1), b = read(1);
db.prepare('UPDATE doc SET body=? WHERE id=?').run(a.body + 'A', 1);
db.prepare('UPDATE doc SET body=? WHERE id=?').run(b.body + 'B', 1);
console.log(read(1).body); // 'aB': la edición A se perdió sin error
```
Rompe: ninguna escritura detecta que la fila cambió desde su lectura; el último gana en silencio.

## Casos límite
- Qué cuenta como "afectada": PostgreSQL cuenta filas actualizadas aunque los valores no cambien; SQLite `changes` cuenta la fila modificada por el UPDATE (observado: `SET bal=bal` da 1). MySQL por defecto cuenta solo filas realmente cambiadas (con `CLIENT_FOUND_ROWS` cuenta las encontradas). Como el UPDATE incrementa `version`, siempre cambia algo y el conteo es fiable; si omites el incremento en MySQL, un UPDATE idéntico da 0 y parece conflicto.
- Triggers: en PostgreSQL un `BEFORE UPDATE` puede suprimir la fila y bajar el conteo.
- En SQLite, `changes` es de la última sentencia DML de la conexión; léelo del retorno de `run()`, no de una consulta posterior.
- Fila borrada y recreada con el mismo id vuelve a `version=1`: usa id nuevo o conserva un contador por id.
- `version` que desborda es teórico; el riesgo real es un cliente que envía `expected` como string: compara tipos.

## Verificación
- `occ-two-writers`: dos lecturas de la misma versión, dos guardados; afirma `ok` y `conflict`, el contenido del primero y `version` aumentada en 1.
- `occ-missing-vs-conflict`: guardar sobre un id inexistente devuelve "missing", no "conflict".
- `occ-zero-rows-not-ignored`: simula un conteo 0 y afirma que el servicio devuelve error (409/412), nunca éxito.

## Versiones
- `RETURNING` en UPDATE: SQLite ≥ 3.35.0 (2021-03-12); antes usa relectura. node:sqlite: Node ≥ 22.5.0 (con flag `--experimental-sqlite` hasta 22.12/23.3; sin flag desde 22.13/23.4; `run()` devuelve `{changes, lastInsertRowid}`).
- El comportamiento de conteo de MySQL depende del flag `CLIENT_FOUND_ROWS` del cliente/driver, no de la versión del servidor.
- HTTP: 412 (RFC 9110, MAY) si falla `If-Match`; 428 (RFC 6585) si la exiges y falta.
- La técnica es independiente del motor: solo exige un UPDATE condicional atómico.
