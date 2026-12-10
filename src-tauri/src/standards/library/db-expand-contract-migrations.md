---
id: db-expand-contract-migrations
title: Migraciones de esquema expand/contract
description: Cambia el esquema sin romper versiones de la app desplegadas a la vez, en fases expand, backfill, conmutación y contract.
applies: [all]
files: ["*.sql", "*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: data.migrations
  version: "1.0.0"
  signals:
    - [migration, migracion, migración, schema, esquema, "alter table", rename, renombrar, "drop column", "eliminar columna"]
    - ["zero downtime", "sin downtime", "sin caída", "rolling deploy", "despliegue gradual", "backward compatible", retrocompatible, "versiones mezcladas", "mixed versions", "old version", "versión anterior", expand, backfill, "rename column in production", "deploy while old pods still running", "add not null column to large table", "column no longer exists after rollback", "renombrar columna sin tiempo de inactividad", "rollback rompe la base", "eliminar una columna en producción", "despliegues graduales"]
  invariant: Un cambio de esquema se parte en despliegues separados. Expand (solo añadir, nullable o con default), backfill idempotente por lotes, conmutar lecturas y escrituras (primero escribir en ambas), verificar, y solo entonces contract. Nunca se renombra ni se borra una columna que la versión anterior aún lee o escribe, ni se añade NOT NULL sin default que rompa los INSERT viejos. Cada fase es reversible hasta el contract.
  related: [sql-data-access, sqlite-transactions-and-busy, node-retry-deadline]
  verification: [old-writer-still-works, backfill-complete-before-contract, no-null-after-backfill]
  sources: ["https://www.postgresql.org/docs/current/sql-altertable.html", "https://www.sqlite.org/lang_altertable.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-MIGR-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No renombres ni borres una columna o tabla que la versión anterior desplegada aún lee o escribe; parte el cambio en expand, backfill, conmutación y contract, en despliegues separados."
    rationale: "En un despliegue gradual o un rollback la versión que no se actualizó falla con 'no such column' en sus INSERT y SELECT."
    applies: { any: ["operation:sql","file:*migration*"] }
    related: ["HDP-SQL-004"]
    exceptions:
      - { id: "single-version-window", when: "hay una ventana de mantenimiento y una sola versión de la app desplegada a la vez, sin rollback concurrente", requires: "indicar en la respuesta que se hace una migración directa y por qué es seguro" }
    verification: { mode: "test", verifiers: ["check:integration","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Comprobado con node:sqlite 26.13: tras RENAME COLUMN name TO display_name, el INSERT de la versión vieja da 'table u has no column named name' y el SELECT 'no such column: name'. Es consecuencia lógica de que dos versiones convivan. Añadí la excepción de ventana con una sola versión (el cuerpo ya la admitía en 'No aplica'); sin ella la regla prohibía una migración directa legítima. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-MIGR-001), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cada migración es compatible con la versión de la app anterior y con la siguiente.", status: "policy" }
  - id: "HDP-MIGR-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No añadas una columna NOT NULL sin default en la fase expand: los INSERT de la versión vieja fallan; en SQLite el default no puede ser NULL."
    rationale: "La versión anterior no conoce la columna nueva y no la envía; una restricción sin default rechaza sus escrituras."
    applies: { any: ["operation:sql","file:*migration*"] }
    verification: { mode: "test", verifiers: ["check:integration","check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí lang_altertable: NOT NULL exige default distinto de NULL. Comprobado en SQLite 3.54: con filas, ADD COLUMN ... NOT NULL (con o sin DEFAULT NULL) da 'Cannot add a NOT NULL column with default value NULL'; con default '' funciona. En una tabla vacía lo aceptó (no documentado), pero el INSERT viejo sin la columna seguiría fallando. Aplica igual en PostgreSQL/MySQL con filas." }
    sources:
      - { url: "https://www.sqlite.org/lang_altertable.html", title: "ALTER TABLE (SQLite)", kind: "official", claim: "ADD COLUMN con NOT NULL exige un default distinto de NULL; DROP COLUMN falla si la columna es PRIMARY KEY, UNIQUE, está indexada o aparece en un CHECK, FK, columna generada, trigger o vista.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-MIGR-003"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Haz el backfill idempotente y por lotes pequeños, con una transacción por lote, filtrando las filas ya rellenadas y las que no tienen origen (WHERE nueva IS NULL AND vieja IS NOT NULL)."
    rationale: "Una sentencia gigante mantiene una transacción larga con muchos bloqueos (en SQLite, el único escritor) y atrasa la replicación; sin el filtro el bucle no termina porque reelige filas sin origen."
    applies: { any: ["operation:sql","file:*migration*"] }
    exceptions:
      - { id: "small-table", when: "la tabla es pequeña (unos miles de filas) y una sola sentencia termina en milisegundos", requires: "mantener el filtro de idempotencia (WHERE nueva IS NULL AND vieja IS NOT NULL) aunque sea una sola sentencia" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "downgraded", note: "Cierre 2026-12-09: lo obligatorio debe estar demostrado. Lo comprobado es que sin 'vieja IS NOT NULL' el bucle de backfill no termina (10 vueltas con tope; con el filtro, 3). El tamaño del lote y la transacción por lote son juicio operativo (PostgreSQL toma bloqueos de fila en UPDATE; SQLite tiene un solo escritor), sin fuente ni prueba que los haga invariantes: bajada de MUST/convention a SHOULD/recommendation. Sigue vigente la excepción de tablas pequeñas." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El backfill puede ejecutarse varias veces sin cambiar el resultado.", status: "policy" }
  - id: "HDP-MIGR-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Ejecuta el contract (DROP/RENAME de lo viejo) solo cuando no queden filas con origen sin poblar y ninguna versión viva use la columna; nunca en el mismo despliegue que la conmutación."
    rationale: "Quitar lo viejo antes de tiempo rompe a las instancias que aún lo usan y elimina la posibilidad de rollback."
    applies: { any: ["operation:sql","file:*migration*"] }
    exceptions:
      - { id: "single-version-window", when: "hay una ventana de mantenimiento y una sola versión de la app desplegada a la vez, sin rollback concurrente", requires: "indicar en la respuesta que se hace una migración directa y por qué es seguro" }
    verification: { mode: "test", verifiers: ["check:integration","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Consecuencia lógica de MIGR-001 (quitar lo viejo antes de tiempo rompe a quien lo usa; sin la columna vieja no hay rollback), comprobada con el RENAME/INSERT del contraejemplo. Precisé 'filas sin poblar' como las que tienen origen: una fila con la columna vieja NULL legítimamente queda NULL. Añadí la excepción de ventana con una sola versión, que el cuerpo ya admite. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-MIGR-004), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Ningún DROP/RENAME corre mientras exista una versión desplegada que use ese nombre.", status: "policy" }
  - id: "HDP-MIGR-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Escribe en ambas columnas durante una ventana de rollback tras conmutar las lecturas, y protege la lectura con COALESCE(nueva, vieja) hasta confirmar."
    rationale: "Las filas insertadas por versiones viejas tras el backfill quedan sin poblar; mantener ambas escrituras conserva el rollback."
    applies: { any: ["operation:sql","file:*migration*"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Primeros principios: tras el backfill las versiones viejas aún insertan filas sin la columna nueva; seguir escribiendo en ambas y leer con COALESCE mantiene el rollback. SHOULD/recommendation adecuado (trae doble escritura y un paso más); no verificado con un motor real porque es un patrón de aplicación." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El rollback tras la conmutación es posible porque la columna vieja seguía escribiéndose.", status: "policy" }
  - id: "HDP-MIGR-006"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "En PostgreSQL (>= 12) añade NOT NULL con ADD CONSTRAINT ... CHECK (c IS NOT NULL) NOT VALID, luego VALIDATE CONSTRAINT y por último SET NOT NULL, en vez de un SET NOT NULL directo."
    rationale: "Casi todo ALTER TABLE toma ACCESS EXCLUSIVE; validar aparte usa un bloqueo más débil y SET NOT NULL omite el escaneo si hay un CHECK válido."
    applies: { any: ["operation:sql","file:*migration*"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí ALTER TABLE de PG: ACCESS EXCLUSIVE salvo lo indicado; NOT VALID omite el escaneo; VALIDATE CONSTRAINT toma SHARE UPDATE EXCLUSIVE; SET NOT NULL omite el escaneo con un CHECK válido. Las notas de PG 12 sitúan esa optimización en la 12: lo añadí al enunciado y como fuente. La doc actual (18) permite además NOT NULL ... NOT VALID directo. Solo PostgreSQL; applies es amplio (sin tag de motor)." }
    sources:
      - { url: "https://www.postgresql.org/docs/current/sql-altertable.html", title: "ALTER TABLE (PostgreSQL)", kind: "official", claim: "ALTER TABLE toma ACCESS EXCLUSIVE salvo que se indique otra cosa; ADD CONSTRAINT NOT VALID no escanea la tabla, VALIDATE CONSTRAINT toma solo SHARE UPDATE EXCLUSIVE, y SET NOT NULL omite el escaneo si un CHECK válido lo prueba.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/release/12.0/", title: "Notas de la versión 12 (PostgreSQL)", kind: "official", claim: "PostgreSQL 12 permite que ALTER TABLE ... SET NOT NULL evite escaneos innecesarios de la tabla cuando las restricciones de la columna prueban que no hay nulos.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-MIGR-007"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Antes de un DROP COLUMN en SQLite (>= 3.35.0), quita en fases separadas lo que depende de la columna (PRIMARY KEY, UNIQUE, índices, CHECK, FK, columnas generadas, triggers, vistas)."
    rationale: "SQLite rechaza el DROP COLUMN si la columna participa en alguna de esas piezas del esquema."
    applies: { any: ["operation:sql","file:*migration*"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí lang_altertable (lista de causas de fallo del DROP COLUMN, incluida la cláusula WHERE de un índice parcial) y el log de la 3.35.0: DROP COLUMN existe desde 2021-03-12. Antes no hay DROP COLUMN y hay que reconstruir la tabla. Añadí la versión mínima al enunciado y la fuente." }
    sources:
      - { url: "https://www.sqlite.org/lang_altertable.html", title: "ALTER TABLE (SQLite)", kind: "official", claim: "ADD COLUMN con NOT NULL exige un default distinto de NULL; DROP COLUMN falla si la columna es PRIMARY KEY, UNIQUE, está indexada o aparece en un CHECK, FK, columna generada, trigger o vista.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.sqlite.org/releaselog/3_35_0.html", title: "SQLite 3.35.0 (2021-03-12)", kind: "official", claim: "SQLite 3.35.0 (2021-03-12) añadió ALTER TABLE DROP COLUMN.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-MIGR-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Tras cada migración expand, ejecuta los INSERT y SELECT de la versión anterior contra el esquema y comprueba que no fallan; ejecuta el backfill dos veces y comprueba que la segunda cambia 0 filas."
    rationale: "Es la prueba directa de la compatibilidad hacia atrás y de la idempotencia que la estrategia exige."
    applies: { any: ["operation:sql","file:*migration*"] }
    verification: { mode: "test", verifiers: ["check:integration","check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de pruebas de CodeFlow: probar el esquema nuevo con las sentencias de la versión anterior y ejecutar el backfill dos veces. Comprobado en el ejemplo del cuerpo con node:sqlite (INSERT viejo funciona tras expand; el segundo backfill cambia 0 filas)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cada migración de expand se prueba contra la versión anterior de la app.", status: "policy" }
---
# Migraciones de esquema expand/contract

## Problema
En un despliegue gradual (o un rollback) conviven dos versiones de la app contra la misma base. Una migración que renombra o elimina una columna en un paso rompe a la versión que todavía no se actualizó (o a la que vuelve tras un rollback): sus `INSERT`/`SELECT` fallan con "no such column".

## Aplica
- Renombrar/borrar/mover columnas o tablas, cambiar tipo, añadir restricciones, partir una columna en dos.
- Cualquier despliegue sin parada, con réplicas, workers o clientes móviles de versiones distintas.

## No aplica
- Base con ventana de mantenimiento y una sola versión desplegada a la vez: una migración directa es más simple.
- Añadir una columna nullable que nadie lee todavía: es solo la fase expand.

## Procedimiento
1. Expand (migración 1): añade lo nuevo sin tocar lo viejo: `ALTER TABLE u ADD COLUMN full_name TEXT`. En SQLite, `NOT NULL` exige un default que no sea NULL y el default no puede ser una expresión entre paréntesis ni CURRENT_TIMESTAMP.
2. Despliega la app que escribe en ambas columnas y sigue leyendo la vieja.
3. Backfill idempotente en lotes pequeños, con su propia transacción por lote: `UPDATE u SET full_name = name WHERE id IN (SELECT id FROM u WHERE full_name IS NULL AND name IS NOT NULL LIMIT 1000)`; repite mientras las filas afectadas sean > 0. Sin `name IS NOT NULL` el bucle no termina si hay filas con `name` NULL (las cuenta como afectadas y las vuelve a elegir).
4. Verifica: `SELECT count(*) FROM u WHERE full_name IS NULL` = 0 con la app que escribe en ambas ya en el 100% de las instancias. Las filas insertadas por versiones viejas tras el backfill aparecen aquí; repite el backfill.
5. Conmuta lecturas a la columna nueva (se puede proteger con `COALESCE(full_name, name)` hasta confirmar). Sigue escribiendo en ambas durante una ventana de rollback.
6. Contract (migración 2, en un despliegue posterior): deja de escribir la vieja; recién cuando ninguna versión viva la use, `ALTER TABLE u DROP COLUMN name`. En PostgreSQL, para añadir `NOT NULL` sin escaneo largo: `ADD CONSTRAINT ... CHECK (c IS NOT NULL) NOT VALID`, `VALIDATE CONSTRAINT` (bloqueo más débil) y luego `SET NOT NULL`, que omite el escaneo si hay un CHECK validado (PostgreSQL >= 12; el CHECK sobrante se puede quitar después).

## Invariantes
- Cada migración es compatible con la versión de la app anterior y con la siguiente.
- Ningún DROP/RENAME corre mientras exista una versión desplegada que use ese nombre.
- El backfill puede ejecutarse varias veces sin cambiar el resultado.
- Antes del contract, 0 filas con el valor nuevo sin poblar.

## Errores frecuentes
- `RENAME COLUMN` "porque el motor actualiza índices y vistas": actualiza el esquema, no a las otras versiones de la app.
- Backfill en una sola sentencia gigante: transacción larga, bloqueos prolongados, replicación atrasada.
- Declarar `NOT NULL` en el paso expand sin default: los INSERT de la versión vieja fallan.
- Hacer el contract en el mismo despliegue que la conmutación.
- Olvidar jobs, informes y otras apps que leen la columna.

## Alternativas y compromisos
- Vistas o columnas generadas como capa de compatibilidad: la app vieja ve el nombre antiguo, a costa de otra pieza que mantener y borrar.
- Triggers que copian vieja a nueva: no exigen que la app escriba en ambas, pero ocultan lógica y suman costo en cada escritura.
- Parada breve con migración directa: más barata, aceptable si el negocio lo tolera.
- En PostgreSQL la mayoría de formas de `ALTER TABLE` toman ACCESS EXCLUSIVE; `RENAME` no figura entre las excepciones, así que incluso un paso corto bloquea a todos mientras espera su turno.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE u(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO u(name) VALUES ('ana'),('bo')");
db.exec('ALTER TABLE u ADD COLUMN full_name TEXT');                 // expand
db.prepare('INSERT INTO u(name, full_name) VALUES (?,?)').run('dd', 'dd'); // app nueva
db.prepare('INSERT INTO u(name) VALUES (?)').run('ee');             // app vieja sigue funcionando
let n;
do { n = db.prepare('UPDATE u SET full_name = name WHERE id IN (SELECT id FROM u WHERE full_name IS NULL AND name IS NOT NULL LIMIT 2)').run().changes; } while (n > 0);
console.log(db.prepare('SELECT count(*) c FROM u WHERE full_name IS NULL').get().c); // 0
```

## Contraejemplo
```js
db.exec('ALTER TABLE u RENAME COLUMN name TO display_name');
db.prepare('INSERT INTO u(name) VALUES (?)').run('ff');
// Error: table u has no column named name
```
Rompe: compatibilidad hacia atrás; la versión anterior desplegada escribe el nombre viejo y falla en cuanto corre la migración.

## Casos límite
- Filas insertadas por versiones viejas entre el backfill y la conmutación: por eso se re-verifica y se mantiene `COALESCE`.
- `DROP COLUMN` en SQLite falla si la columna es PRIMARY KEY, tiene UNIQUE, está indexada, la usa un índice parcial, un CHECK, una FK, una columna generada, un trigger o una vista: quita primero esas dependencias (en fases separadas).
- `ADD COLUMN ... REFERENCES` con claves foráneas activas exige default NULL en SQLite.
- PostgreSQL: un default volátil (`clock_timestamp()`), una columna generada almacenada o identity reescriben la tabla entera; un default no volátil se guarda como metadato y es rápido (la doc de ALTER TABLE lo describe).
- Rollback tras la conmutación: sigue siendo posible solo porque la columna vieja seguía escribiéndose.

## Verificación
- `old-writer-still-works`: tras cada migración de expand, ejecuta los INSERT/SELECT de la versión anterior contra el esquema y afirma que no fallan.
- `backfill-complete-before-contract`: el test del contract falla mientras `count(*) WHERE nueva IS NULL` > 0.
- `no-null-after-backfill`: ejecuta el backfill dos veces y afirma que el segundo cambia 0 filas.

## Versiones
- SQLite: `RENAME COLUMN` desde 3.25.0 (2018-09-15) y `DROP COLUMN` desde 3.35.0 (2021-03-12); restricciones de `ADD COLUMN` y causas de fallo de `DROP COLUMN` según la página ALTER TABLE vigente.
- PostgreSQL: bloqueo y reescritura según la doc actual de `ALTER TABLE`; `SET NOT NULL` sin escaneo con CHECK válido desde la 12; `NOT NULL ... NOT VALID` directo en la 18. Comprueba el manual de tu versión.
