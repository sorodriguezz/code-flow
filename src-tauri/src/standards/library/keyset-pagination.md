---
id: keyset-pagination
title: Paginación por clave (keyset) en vez de OFFSET
description: Pagina de forma estable y eficiente con orden total, cursor opaco y comparación de tuplas sobre un índice.
applies: [typescript, javascript, sql]
files: ["*.sql", "*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: data.pagination
  version: "1.0.0"
  signals:
    - [pagination, paginacion, paginación, paginate, paginar, cursor, "next page", "página siguiente", "infinite scroll", "load more", offset, limit]
    - ["created_at", timestamp, "order by", orden, feed, listado, "duplicados entre páginas", "skipped rows", "filas repetidas", "keyset", seek, "row value", "tuple comparison", "duplicate items between pages", "page 2 repeats rows", "deep pagination slow", "skipped records when paginating", "la página 2 repite filas", "paginación lenta en páginas profundas", "páginas altas lentas", "offset lento"]
  invariant: "El ORDER BY es total: las columnas de orden terminan en una columna única (id). El filtro del cursor usa la misma tupla y dirección: WHERE (ts, id) > (?, ?) ORDER BY ts, id LIMIT n+1. El cursor codifica los valores de la última fila entregada, no un número de página. Un índice cubre (ts, id). Se pide n+1 filas para saber si hay más. Las columnas de orden no admiten NULL salvo que se traten de forma explícita."
  related: [api-design, sql-data-access, n-plus-one-batching]
  verification: [keyset-no-dup-no-skip, keyset-ties-total-order, keyset-last-page]
  sources: ["https://www.sqlite.org/rowvalue.html", "https://www.postgresql.org/docs/current/functions-comparisons.html", "https://dev.mysql.com/doc/refman/8.4/en/row-constructor-optimization.html", "https://www.sqlite.org/optoverview.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-PAGE-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Pagina con un ORDER BY total: las columnas de orden terminan en una columna única (id) que desempata."
    rationale: "Con empates (created_at) las filas se reparten mal entre páginas: se omiten o se repiten."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "La doc de PostgreSQL (SELECT, LIMIT) dice que sin un orden único el subconjunto es impredecible: fuente añadida (antes solo política). Comprobado con node:sqlite 26.13: keyset solo por ts con 10 filas y empates recorrió 8 de 10; con (ts,id) recorrió las 10 una vez. Invariante justificado." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Dos filas distintas nunca comparten la tupla completa de orden.", status: "policy" }
      - { url: "https://www.postgresql.org/docs/current/sql-select.html", title: "SELECT (PostgreSQL)", kind: "official", claim: "Con LIMIT/OFFSET conviene un ORDER BY que fije un orden único; si no, se obtiene un subconjunto impredecible y subconjuntos distintos de la misma consulta dan resultados inconsistentes.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-PAGE-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Filtra con la misma tupla y dirección que el ORDER BY, p. ej. WHERE (ts, id) > (?, ?) ORDER BY ts, id; en orden descendente invierte ambos y no mezcles direcciones."
    rationale: "Cambiar un operador o filtrar solo por ts omite las filas empatadas (con >) o repite las vistas (con >=)."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí rowvalue de SQLite y la comparación de filas de PostgreSQL (izquierda a derecha, NULL en el primer par distinto): añadida fuente de PG. Comprobado en SQLite 3.54: (ts,id) > (?,?) con índice (ts,id) pagina sin duplicados ni omisiones incluso con una inserción detrás del cursor; EXPLAIN muestra SEARCH ... USING COVERING INDEX (ts>?). No verifiqué MySQL." }
    sources:
      - { url: "https://www.sqlite.org/rowvalue.html", title: "Row Values (SQLite)", kind: "official", claim: "Los valores de fila se comparan de izquierda a derecha, existen desde SQLite 3.15.0 y la comparación da NULL si un NULL puede hacer el resultado verdadero o falso.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/current/functions-comparisons.html", title: "Row and Array Comparisons (PostgreSQL)", kind: "official", claim: "Con <, <=, > y >= los elementos de fila se comparan de izquierda a derecha hasta el primer par distinto o nulo; si ese par tiene un nulo el resultado es nulo.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-PAGE-003"
    version: "2.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "En listados que cambian mientras se recorren, no uses un número de página ni un offset como cursor: el cursor codifica los valores de orden de la última fila entregada."
    rationale: "Un desplazamiento se corre si se insertan o borran filas entre páginas y produce duplicados u omisiones."
    applies: { any: ["operation:sql"] }
    related: ["HDP-PAGE-008"]
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "downgraded", note: "Bajada de MUST_NOT invariante a SHOULD_NOT recomendación: con datos estáticos o pequeños un cursor-offset no falla, así que no es verdad técnica universal (y HDP-PAGE-008 ya cubre OFFSET con matiz). Reproducible con Node 26.13: tras insertar una fila al inicio entre páginas, LIMIT 4 OFFSET 4 repite el id 4; con keyset no hubo duplicados." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cada fila aparece exactamente una vez a lo largo de las páginas.", status: "policy" }
  - id: "HDP-PAGE-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Valida el cursor al decodificarlo (tipos y longitud), descártalo como error de cliente (400 en HTTP) si no es válido y no lo uses como autorización ni lo interpretes en el cliente."
    rationale: "Un cursor manipulado o de otra consulta llega a la base como entrada externa."
    applies: { any: ["operation:sql"] }
    related: ["HDP-SQLID-004"]
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "El cursor es entrada no confiable: convención de CodeFlow (coherente con OWASP: validar entradas, y se enlaza como parámetro, no se concatena). 400 es específico de HTTP: reformulado a error de cliente para no atar la regla a un transporte. No se usa como autorización: razonable porque el cliente puede forjarlo." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El cursor es una entrada no confiable y opaca.", status: "policy" }
  - id: "HDP-PAGE-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Crea un índice en el mismo orden que la tupla (ts, id) y comprueba con EXPLAIN que se usa para el orden y la búsqueda."
    rationale: "Sin índice cada página vuelve a ordenar la tabla; en MySQL el optimizador puede no usar el índice con constructores de fila."
    applies: { any: ["operation:sql"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí el manual de MySQL 8.4: menos uso de índices si el constructor de fila no cubre el prefijo; fuente añadida (el rationale lo decía sin cita). Comprobado en SQLite 3.54 con EXPLAIN QUERY PLAN: sin índice USE TEMP B-TREE FOR ORDER BY; con (ts,id) SEARCH ... COVERING INDEX. En SQLite solo ts>? entra en la búsqueda; el resto se filtra, aceptable. Recomendación, no invariante." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un índice cubre las columnas del orden.", status: "policy" }
      - { url: "https://dev.mysql.com/doc/refman/8.4/en/row-constructor-optimization.html", title: "Row Constructor Expression Optimization (MySQL 8.4)", kind: "official", claim: "El optimizador es menos propenso a usar los índices disponibles si las columnas del constructor de fila no cubren el prefijo de un índice; reescribir con una expresión equivalente sin constructor puede dar un uso más completo del índice.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-PAGE-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Pide n+1 filas, entrega n y calcula next solo si llegó la fila n+1; en la última página next es nulo, no una página vacía."
    rationale: "Así se sabe si hay más páginas sin una consulta extra ni una página vacía final."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de diseño de API de CodeFlow (n+1 filas para saber si hay más; next nulo en la última página). Comprobado en la receta del cuerpo con node:sqlite. Sin fuente externa necesaria." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La última página devuelve next nulo.", status: "policy" }
  - id: "HDP-PAGE-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Ordena por columnas NOT NULL e inmutables; si una columna de orden admite NULL, trátalo con un tramo explícito."
    rationale: "En la comparación de tuplas un NULL que decide el resultado la vuelve NULL y la fila no pasa el filtro; una columna que cambia de posición se salta o repite filas."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí rowvalue de SQLite y la doc de PostgreSQL: un NULL en el primer par distinto da NULL y la fila no pasa. Comprobado en SQLite 3.54: (a,b) > (1,0) descarta (NULL,2) y conserva (2,NULL) porque la primera columna decide. Añadida la fuente de PG. 'Inmutables' es primeros principios (una fila que cambia de posición puede verse dos veces o ninguna)." }
    sources:
      - { url: "https://www.sqlite.org/rowvalue.html", title: "Row Values (SQLite)", kind: "official", claim: "Los valores de fila se comparan de izquierda a derecha, existen desde SQLite 3.15.0 y la comparación da NULL si un NULL puede hacer el resultado verdadero o falso.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/current/functions-comparisons.html", title: "Row and Array Comparisons (PostgreSQL)", kind: "official", claim: "Con <, <=, > y >= los elementos de fila se comparan de izquierda a derecha hasta el primer par distinto o nulo; si ese par tiene un nulo el resultado es nulo.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-PAGE-008"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No pagines con LIMIT/OFFSET listados que crecen o cambian y se recorren en profundidad."
    rationale: "OFFSET descarta k filas en cada petición (coste creciente) y es inestable ante inserciones y borrados."
    applies: { any: ["operation:sql"] }
    related: ["HDP-PAGE-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "OFFSET debe producir y descartar k filas: coste creciente por primeros principios (la doc de PG solo lo insinúa al hablar de bloqueos, no lo afirma). Inestabilidad ante inserciones: comprobada con Node 26.13 (id 4 duplicado). Añadida relación con HDP-PAGE-003." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Keyset en vez de OFFSET para recorridos sobre tablas que cambian.", status: "policy" }
---
# Paginación por clave (keyset) en vez de OFFSET

## Problema
`LIMIT n OFFSET k` descarta k filas en cada petición (el coste crece con k) y, si entre páginas se insertan o borran filas, el desplazamiento corre: aparecen duplicados u omisiones. Ordenar solo por una columna con empates (`created_at`) tampoco da un orden estable.

## Aplica
- Listados, feeds y exportaciones recorridos por páginas sobre tablas que crecen o cambian.
- API con cursor (`?after=...`) o scroll infinito.

## No aplica
- Conjuntos pequeños y estáticos, o interfaces con "ir a la página 37": keyset no permite saltar a una página arbitraria sin recorrer.
- Si exiges total de páginas exacto: eso es un `COUNT` aparte, con su coste.

## Procedimiento
1. Define un orden total: columnas de negocio + desempate único, p. ej. `ORDER BY ts, id` (id es PK).
2. Crea el índice en el mismo orden: `CREATE INDEX ev_ts_id ON ev(ts, id)`.
3. Primera página: `SELECT ... ORDER BY ts, id LIMIT ?` con `n+1`.
4. Siguientes: `WHERE (ts, id) > (?, ?) ORDER BY ts, id LIMIT ?` con los valores del cursor. La comparación de tuplas es lexicográfica: decide la primera columna distinta.
5. Entrega las primeras `n`; si llegaron `n+1`, `next` = cursor de la fila n; si no, `next = null`.
6. Cursor opaco: codifica `[ts, id]` (p. ej. JSON en base64url) y valídalo al decodificar (tipos, longitud); no lo uses como autorización ni lo interpretes en el cliente.
7. Para orden descendente invierte todo: `(ts, id) < (?, ?) ORDER BY ts DESC, id DESC`. No mezcles direcciones en la tupla; si hace falta, desglosa la condición.

## Invariantes
- Cada fila aparece exactamente una vez a lo largo de las páginas aunque se inserten filas detrás del cursor.
- La dirección del `ORDER BY` y del operador de la tupla coinciden.
- Dos filas distintas nunca comparten la tupla completa de orden.
- Última página: `next` es nulo, no una página vacía.

## Errores frecuentes
- `ORDER BY ts` sin desempate: filas con el mismo `ts` pueden repartirse mal entre páginas.
- `WHERE ts > ?` con cursor solo de `ts`: omite las filas empatadas restantes; con `>=` repite las ya vistas.
- Cursor = número de página u offset enmascarado.
- Cursor por `id` mientras se ordena por otra columna.
- Filtro con `OR` manual mal armado: `ts > ? OR (ts = ? AND id > ?)` es correcto, pero cambiar un operador rompe el orden.

## Alternativas y compromisos
- `OFFSET`: sencillo y permite saltos, pero caro en páginas profundas e inestable ante cambios.
- Snapshot (tabla/consulta materializada con id de corrida): estabilidad total a costa de almacenamiento y caducidad.
- MySQL 8.4: el manual advierte que el optimizador usa peor los índices con constructores de fila que no cubren el prefijo; comprueba con `EXPLAIN` y, si no usa el índice, usa la forma expandida `ts > ? OR (ts = ? AND id > ?)`; en PostgreSQL y SQLite la comparación de tuplas es la forma natural.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE ev(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL);
CREATE INDEX ev_ts_id ON ev(ts, id);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10) INSERT INTO ev(ts) SELECT i/3 FROM n;`);
const enc = r => Buffer.from(JSON.stringify([r.ts, r.id])).toString('base64url');
const dec = c => JSON.parse(Buffer.from(c, 'base64url').toString());
function page(cursor, n = 4) {
  const rows = cursor
    ? db.prepare('SELECT id, ts FROM ev WHERE (ts, id) > (?, ?) ORDER BY ts, id LIMIT ?').all(...dec(cursor), n + 1)
    : db.prepare('SELECT id, ts FROM ev ORDER BY ts, id LIMIT ?').all(n + 1);
  const items = rows.slice(0, n);
  return { ids: items.map(r => r.id), next: rows.length > n ? enc(items.at(-1)) : null };
}
```

## Contraejemplo
```js
const p1 = db.prepare('SELECT id FROM ev ORDER BY ts LIMIT 4 OFFSET 0').all();
db.prepare('INSERT INTO ev(ts) VALUES (0)').run(); // alguien inserta al principio
const p2 = db.prepare('SELECT id FROM ev ORDER BY ts LIMIT 4 OFFSET 4').all();
// una fila de p1 reaparece al inicio de p2 (observado: id 4 duplicado)
```
Rompe: «cada fila una vez»; el desplazamiento se mueve con las inserciones y el orden por `ts` solo tiene empates.

## Casos límite
- NULL en una columna de orden: en la comparación de tuplas, SQLite y PostgreSQL devuelven NULL (la fila no pasa el filtro) cuando una posición con NULL decide el resultado; las filas con NULL se saltan. Evítalo con `NOT NULL` o añade un tramo explícito para NULL.
- Filas insertadas con tupla menor que el cursor no aparecen en el recorrido en curso (esperado); las mayores sí.
- Valores que cambian de posición mientras se recorre (ordenar por `updated_at`) pueden saltarse o repetirse: ordena por una columna inmutable.
- Cursor manipulado o de otra consulta: valida la forma y descártalo con 400.
- Números JS se pasan como REAL en `node:sqlite`; para ids > 2^53 usa `bigint` en el cursor (JSON no lo soporta, codifica como string).
- Orden descendente: comprueba con `EXPLAIN` que el índice se usa para el orden y la búsqueda.

## Verificación
- `keyset-no-dup-no-skip`: recorre toda la tabla con páginas de tamaño n, inserta filas a mitad del recorrido y afirma que cada id previo aparece exactamente una vez, sin repetidos.
- `keyset-ties-total-order`: inserta 10 filas con el mismo `ts` y afirma que las páginas parten el conjunto sin solaparse.
- `keyset-last-page`: tabla con exactamente k·n filas termina con `next === null` sin una página vacía extra.

## Versiones
- Comparación de tuplas (row values): SQLite ≥ 3.15.0 (2016-10-14); antes da error de sintaxis y hay que usar la forma expandida. PostgreSQL: compara lexicográficamente los constructores de fila con `<`/`>`; MySQL: ver nota del optimizador (8.4).
- node:sqlite exige Node ≥ 22.5.0.
