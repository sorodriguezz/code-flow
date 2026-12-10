---
id: n-plus-one-batching
title: Detectar y eliminar consultas N+1 con carga por lotes
description: Sustituye una consulta por elemento por una consulta por lote (IN o join) preservando orden, duplicados y claves ausentes, y respetando el límite de parámetros.
applies: [typescript, javascript, sql]
files: ["*.ts", "*.tsx", "*.js", "*.cjs", "*.mjs", "*.sql"]
origin: codeflow
unit:
  domain: data.access
  version: "1.0.0"
  signals:
    - ["n+1 queries", "n+1 query", "n+1 consultas", "n + 1 queries", "consulta por fila", "query per row", "query in loop", "consulta en bucle", dataloader, batching, "eager loading", "carga por lotes", "query inside a loop", "lazy loading relation", "hundreds of sql queries per request", "select in foreach", "una consulta por cada elemento", "una consulta por cada pedido", "await dentro de un for con consulta", "cientos de consultas por petición", "calls the database once per"]
    - [slow, lento, latency, latencia, loop, bucle, "for await", "Promise.all", map, "where id in", "placeholders", "too many SQL variables", "max_variable_number"]
  invariant: Una lista de N ids produce O(1) consultas (una por lote de hasta C ids), no N. El resultado se reordena por el orden y la cardinalidad de la entrada, devolviendo una entrada por cada id pedido (incluidos duplicados, y null o vacío para ausentes), porque IN no garantiza orden ni repite. Los ids se deduplican antes de consultar, el lote vacío no consulta, y C queda por debajo del límite de parámetros del motor (999 en SQLite anterior a 3.32.0).
  related: [sql-data-access, keyset-pagination, typescript-async]
  verification: [batch-query-count, batch-order-duplicates-missing, batch-chunking-over-limit]
  sources: ["https://www.sqlite.org/limits.html", "https://www.sqlite.org/lang_expr.html", "https://www.sqlite.org/json1.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-NPLUS-001"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No lances una consulta por elemento en un bucle, map o resolver: obtén los datos con una consulta por lote (IN) o un JOIN."
    rationale: "La latencia crece linealmente con N; Promise.all solo paraleliza las N consultas, no las reduce."
    applies: { any: ["operation:sql"] }
    related: ["HDP-SQL-006"]
    verification: { mode: "contextual", verifiers: ["contextual:review","check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Recomendación de rendimiento (latencia lineal en N; Promise.all solo paraleliza). Sin fuente externa. Añadí related con HDP-SQL-006 (versión corta de la misma idea) para dejar explícita la redundancia." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "N ids producen O(1) consultas, no N.", status: "policy" }
  - id: "HDP-NPLUS-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Reconstruye la salida a partir de la entrada original: una entrada por cada id pedido, en su orden, repitiendo duplicados y con null o [] para los ausentes."
    rationale: "IN no garantiza orden ni repite filas; quien usa result[i] para ids[i] asigna el registro equivocado."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Ejecutado con Node 26.13 + node:sqlite: el SQL con IN sobre [3,1,3,99] devuelve ['ana','cy'] (orden del motor, sin duplicado ni hueco), y la receta con Map y ids.map(...) ?? null devuelve ['cy','ana','cy',null]. Sin ORDER BY SQL no garantiza orden y IN no repite filas: invariante reproducible, no solo política. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-NPLUS-002), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "salida.length === entrada.length y salida[i] corresponde a entrada[i].", status: "policy" }
  - id: "HDP-NPLUS-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Deduplica los ids antes de consultar y no ejecutes ninguna consulta si el lote está vacío."
    rationale: "Consultar duplicados desperdicia parámetros y un IN vacío no es válido en la mayoría de los motores (SQLite lo acepta como falso)."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí lang_expr: IN () vale en SQLite pero la mayoría de motores y SQL92 exigen al menos un elemento (comprobado: SQLite devuelve []). La parte de deduplicar es de eficiencia (ahorra parámetros del tope) y sin fuente; por eso es convention y no invariant." }
    sources:
      - { url: "https://www.sqlite.org/lang_expr.html", title: "SQLite Expressions (LIKE, IN)", kind: "official", claim: "SQLite acepta una lista vacía en IN (falso) pero la mayoría de los motores y SQL92 exigen al menos un elemento.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NPLUS-004"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Trocea los ids en lotes por debajo del límite de parámetros del motor (SQLITE_MAX_VARIABLE_NUMBER: 999 antes de SQLite 3.32.0, 32766 después), contando los parámetros fijos de la consulta."
    rationale: "Con más variables que el tope la consulta falla con 'too many SQL variables'."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí limits.html: 999 antes de SQLite 3.32.0 (2020-05-22), 32766 después, reducible en ejecución. Comprobado: 40000 parámetros pasaron en SQLite 3.54.1, por eso la regla remite al límite del motor y cuenta los parámetros fijos. El tope de otros motores no está verificado aquí." }
    sources:
      - { url: "https://www.sqlite.org/limits.html", title: "Limits In SQLite", kind: "official", claim: "SQLITE_MAX_VARIABLE_NUMBER vale 999 antes de SQLite 3.32.0 y 32766 después, y puede bajarse en ejecución.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NPLUS-005"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No construyas el IN concatenando los ids en el SQL: usa un ? por id y enlázalos."
    rationale: "La concatenación reabre la inyección."
    applies: { any: ["operation:sql"] }
    related: ["HDP-SQLID-005","HDP-SQL-001"]
    verification: { mode: "static", verifiers: ["structural:sql-concatenation","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "La fuente citada hablaba de identificadores (ASC/DESC), no de valores: la sustituí por la afirmación de OWASP sobre consultas parametrizadas. Se solapa con HDP-SQL-001 y HDP-SQLID-005; es la misma norma aplicada a IN (related ampliado). structural:sql-concatenation detecta la forma en una línea, no los IN armados en varias." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Las consultas parametrizadas son la defensa primaria contra la inyección SQL en datos dinámicos; escapar la entrada a mano es propenso a errores y se desaconseja.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NPLUS-006"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Filtra los valores null de la lista antes de usar IN o NOT IN."
    rationale: "x IN (1, NULL) da NULL, no falso, cuando no hay coincidencia; en un WHERE eso equivale a falso, pero con NOT IN (o NOT (x IN ...)) ninguna fila pasa el filtro."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Antes la fuente estaba 'unverified'. Leí la tabla de verdad de IN/NOT IN con NULL en lang_expr (derecho con NULL sin coincidencia: NULL). Comprobado en node:sqlite: id NOT IN (1,NULL) devuelve 0 filas; id IN (1,NULL) devuelve 1. Matiz en el rationale: con IN dentro de un WHERE el NULL se comporta como falso; el daño real está en NOT IN o en usar el resultado como valor." }
    sources:
      - { url: "https://www.sqlite.org/lang_expr.html", title: "SQLite Expressions (IN)", kind: "official", claim: "Si el operando derecho contiene NULL y no hay coincidencia, IN y NOT IN dan NULL; si el izquierdo es NULL, también NULL (salvo conjunto vacío).", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-NPLUS-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "En relaciones 1-N agrupa los hijos en un Map<clave, fila[]> y entrega [] a los padres sin hijos."
    rationale: "Un padre sin hijos no aparece en el resultado de la consulta; omitirlo o desplazar los demás rompe la correspondencia."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de forma de resultado de CodeFlow: un padre sin hijos recibe [] y no se omite. Es la versión 1-N de HDP-NPLUS-002 y se prueba con un test unitario. Sin fuente externa." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un id ausente da null o [], nunca se omite.", status: "policy" }
  - id: "HDP-NPLUS-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si el patrón se repite, centraliza la carga en un cargador por lote por petición (DataLoader) y cuenta las consultas por petición para detectar N+1."
    rationale: "Repetir el lote a mano multiplica errores de orden y de límites; sin contador el N+1 pasa desapercibido."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review","check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Recomendación de CodeFlow: cargador por lote por petición y contador de consultas para detectar N+1. Un cargador (DataLoader) es una pieza más; la regla es SHOULD y 'si el patrón se repite', así que no impone maquinaria a casos simples." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Más de una consulta del mismo SQL con parámetros distintos en una petición es N+1.", status: "policy" }
---
# Detectar y eliminar consultas N+1 con carga por lotes

## Problema
Una consulta trae N filas y, por cada una, el código lanza otra consulta (`for (const o of orders) o.user = await getUser(o.userId)`). Son 1+N viajes a la base: la latencia crece linealmente con N y `Promise.all` solo los paraleliza, no los reduce.

## Aplica
- Bucles o `map` con `await` de acceso a datos por elemento; resolvers GraphQL por campo; ORMs con relaciones perezosas.

## No aplica
- N pequeño y acotado (p. ej. 2 o 3 elementos fijos): el lote añade complejidad sin ganancia.
- Si ya puedes obtener todo con un `JOIN` único y no necesitas objetos separados: usa el join en lugar de dos consultas.

## Procedimiento
1. Detecta: cuenta las consultas por petición (envuelve `prepare().all/get` con un contador o activa el log del motor). Más de una consulta del mismo SQL con parámetros distintos en una petición es N+1.
2. Recolecta los ids antes de consultar y deduplica: `[...new Set(ids)]`.
3. Si no hay ids, devuelve `[]` sin consultar.
4. Trocea en lotes de C ids (C ≤ límite de parámetros menos los fijos de la consulta; 500 es seguro bajo el antiguo 999). Una consulta por lote: `WHERE id IN (?,?,...)` con un `?` por id.
5. Indexa el resultado en un `Map` por clave (`found.set(row.id, row)`).
6. Reconstruye la salida a partir de la entrada original: `ids.map(id => found.get(id) ?? null)`. Así se conserva el orden, se repiten los duplicados y se marcan los ausentes.
7. Para relaciones 1-N (hijos por padre) agrupa en un `Map<clave, fila[]>`; los padres sin hijos reciben `[]`.
8. Si el patrón se repite, centralízalo (DataLoader u otro cargador por lote por petición) en lugar de repetirlo.

## Invariantes
- Nº de consultas ≤ ceil(únicos / C) para cualquier N.
- `salida.length === entrada.length` y `salida[i]` corresponde a `entrada[i]`.
- Un id ausente da `null`/`[]`, nunca se omite ni desplaza a los demás.
- Ningún lote supera C parámetros.

## Errores frecuentes
- Asumir que `IN (...)` devuelve filas en el orden de la lista: no lo garantiza, y SQL devuelve una fila por registro, no por elemento de la lista.
- Perder los duplicados (`[3,1,3]` devuelve 2 filas) y desalinear índices.
- Construir el SQL concatenando los ids en lugar de usar `?`.
- `IN ()` vacío: SQLite lo permite (da falso) pero la mayoría de motores y el estándar exigen al menos un elemento; protege con el caso de lote vacío.
- Un `NULL` en la lista: `x IN (1, NULL)` es NULL, no falso, cuando no hay coincidencia; con `NOT IN` elimina todas las filas. Filtra los null antes.

## Alternativas y compromisos
- `JOIN` en la consulta original: una sola ida, pero filas multiplicadas en relaciones 1-N y más ancho el resultado.
- Un único parámetro JSON: `WHERE id IN (SELECT value FROM json_each(?))` con `JSON.stringify(ids)` esquiva el límite de parámetros (SQLite ≥ 3.38.0 con JSON integrado; antes solo si se compiló la extensión), pero el plan puede ser peor y los tipos pasan por JSON.
- Caché por petición (memoizar por id): quita repetidos, pero no el primer N.

## Ejemplo correcto
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(':memory:');
db.exec("CREATE TABLE user(id INTEGER PRIMARY KEY, name TEXT); INSERT INTO user VALUES (1,'ana'),(2,'bo'),(3,'cy')");
const CHUNK = 500; // < 999
function usersByIds(ids) {
  const uniq = [...new Set(ids)], found = new Map();
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const part = uniq.slice(i, i + CHUNK);
    const sql = `SELECT id, name FROM user WHERE id IN (${part.map(() => '?').join(',')})`;
    for (const r of db.prepare(sql).all(...part)) found.set(r.id, r);
  }
  return ids.map(id => found.get(id) ?? null);
}
console.log(usersByIds([3, 1, 3, 99]).map(u => u && u.name)); // [ 'cy', 'ana', 'cy', null ]
```

## Contraejemplo
```js
const bad = ids => db.prepare(`SELECT name FROM user WHERE id IN (${ids.map(() => '?')})`).all(...ids).map(r => r.name);
console.log(bad([3, 1, 3, 99])); // [ 'ana', 'cy' ]  (orden del motor, sin duplicado ni hueco para 99)
```
Rompe: correspondencia posicional entrada-salida; quien use `result[i]` para `ids[i]` asigna el usuario equivocado.

## Casos límite
- Límite de parámetros: `SQLITE_MAX_VARIABLE_NUMBER` es 999 antes de SQLite 3.32.0 (2020-05-22) y 32766 después, y puede bajarse en ejecución; con más ids que eso, fallan con "too many SQL variables". Otros motores tienen sus propios límites: consulta el manual del tuyo antes de fijar C.
- Ids duplicados: se consultan una vez y se repiten en la salida.
- Los números JS viajan como REAL en `node:sqlite`; comparar contra una columna INTEGER funciona, contra TEXT no (usa el tipo de la columna).
- Lote vacío: devuelve `[]` sin consulta.
- Más de un lote: si necesitas atomicidad entre lotes, envuélvelos en una transacción de lectura.
- Con claves compuestas, `IN` sobre tuplas depende del motor; considera `JOIN` con una tabla temporal.

## Verificación
- `batch-query-count`: con 1000 ids y un contador de consultas, afirma `ceil(únicos/C)` consultas (no 1000); con 0 ids, cero.
- `batch-order-duplicates-missing`: `usersByIds([3,1,3,99])` devuelve cuatro entradas en ese orden con `null` en la última.
- `batch-chunking-over-limit`: con más ids que el límite del motor no lanza error y devuelve todos.

## Versiones
- SQLite: límite 999 si < 3.32.0, 32766 si ≥ 3.32.0 (2020-05-22). `json_each` integrado desde 3.38.0 (2022-02-22).
- Semántica de `IN` con listas vacías y NULL: descrita en la documentación de expresiones de SQLite; el comportamiento con lista vacía es una extensión de SQLite.
- node:sqlite: Node ≥ 22.5.0.
