---
id: sql-injection-dynamic-identifiers
title: SQL dinámico seguro - identificadores, LIKE, LIMIT e IN
description: Los valores se enlazan, pero columna, ORDER BY y tabla no se pueden enlazar; cómo armarlos con lista permitida, escapar LIKE, forzar enteros y expandir IN.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: security.injection
  version: "1.0.0"
  signals:
    - ["order by", "sort by", "sortby", "ordenar por", "orden dinámico", "nombre de columna", "column name", "identificador", "identifier", "comodín", "wildcard", "filtro dinámico", "dynamic filter", "sort column from query string", "user-controlled order by", "escape percent in like search", "table name from user input", "columna de orden viene del cliente", "escapar % y _ en búsqueda", "like escape", "búsqueda con like", "elige la columna de orden"]
    - ["sql", "sqlite", "postgres", "postgresql", "mysql", "consulta", "query", "inyección", "injection", "prepared statement", "parametriz", "placeholder"]
  invariant: Todo valor viaja como parámetro enlazado; todo identificador o palabra clave (columna, ORDER BY, ASC/DESC, tabla) sale de un mapa cerrado del código, indexado con Object.hasOwn, nunca del texto del usuario. LIKE escapa \, % y _ con ESCAPE explícito. LIMIT y OFFSET son enteros acotados validados con Number.isSafeInteger. IN genera un ? por elemento y se cortocircuita si la lista está vacía.
  related: [sql-data-access, security]
  verification: [sort-allowlist-rejects-proto, like-wildcard-literal, limit-integer-bounds, in-empty-and-large]
  sources: ["https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", "https://www.sqlite.org/lang_expr.html", "https://www.postgresql.org/docs/current/functions-matching.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-SQLID-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No interpoles texto del usuario como columna, ORDER BY, ASC/DESC ni tabla: esas partes salen de un mapa cerrado del código (clave pública a identificador real)."
    rationale: "Un parámetro enlazado solo sustituye valores; el identificador concatenado es SQL y permite inyección, o filtra datos (p. ej. ordenar por una columna secreta)."
    applies: { any: ["operation:sql"] }
    verification: { mode: "static", verifiers: ["structural:sql-concatenation","check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí la hoja OWASP: marcadores = valores, y las partes estructurales salen de una lista permitida estricta (ajusté la cita: no dice 'pequeño' ni 'rechaza lo demás'). Comprobado con node:sqlite 26.13 / SQLite 3.54: ORDER BY ? con 'name' no ordena (devuelve orden de inserción), así que enlazar no sirve y el dev concatena. structural:sql-concatenation solo ve una línea; coverage partial." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Los marcadores de parámetro representan valores de datos, no nombres de tabla, de columna ni palabras clave como ASC y DESC; esas partes se asignan desde una lista permitida estricta de valores fijos propios de la aplicación.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Valida la clave de orden con Object.hasOwn (o con un Map) contra el mapa, no con SORT[clave] a secas, y rechaza la clave presente que no esté (400 en HTTP); un parámetro ausente puede tener valor por defecto, uno desconocido no."
    rationale: "Con SORT[clave], 'constructor' o '__proto__' son truthy y pasan; un valor por defecto silencioso oculta entradas hostiles en vez de rechazarlas."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP respalda lista permitida con rechazo. Comprobado en Node 26.13: SORT['constructor'], SORT['__proto__'] y SORT['toString'] son truthy; Object.hasOwn da false. Estaba atada a una API: Map u objeto sin prototipo son equivalentes; y 'rechaza' vale para claves presentes y desconocidas (un parámetro ausente sí puede tener valor por defecto). 400 es HTTP: reformulado." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Los marcadores de parámetro representan valores de datos, no nombres de tabla, de columna ni palabras clave como ASC y DESC; esas partes se asignan desde una lista permitida estricta de valores fijos propios de la aplicación.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "En LIKE con texto libre, escapa \\, % y _ y declara ESCAPE explícito en la sentencia, aunque el motor tenga un escape por defecto."
    rationale: "Sin escapar, '%' y '_' son comodines que casan todo; el escape por defecto difiere entre motores (SQLite ninguno, PostgreSQL \\)."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí lang_expr de SQLite (ESCAPE de un carácter; solo ASCII sin ICU) y la doc de PostgreSQL (escape por defecto barra invertida; el estándar dice ninguno): añadí la fuente de PG que sostiene el rationale. Comprobado en node:sqlite: q='%' escapado devuelve 1 fila y q='_' 2, sin escapar 3; ESCAPE de 2 caracteres falla; SQLite no tiene escape por defecto. Convention (no invariant): afecta corrección, no inyección." }
    sources:
      - { url: "https://www.sqlite.org/lang_expr.html", title: "SQLite Expressions (LIKE, IN)", kind: "official", claim: "Con ESCAPE, la expresión debe ser un solo carácter y el escape seguido de %, _ o del propio escape casa el literal; el LIKE solo ignora mayúsculas en ASCII por defecto.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://www.postgresql.org/docs/current/functions-matching.html", title: "Pattern Matching (PostgreSQL)", kind: "official", claim: "En PostgreSQL el escape por defecto de LIKE es la barra invertida; según el estándar SQL omitir ESCAPE significa sin carácter de escape, por lo que PostgreSQL es ligeramente no estándar.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Valida LIMIT y OFFSET como enteros acotados (cadena de solo dígitos o Number.isSafeInteger), recórtalos a un rango y enlázalos como parámetro; no uses Number() ni parseInt directos."
    rationale: "Number('') y Number(null) dan 0, Number('0x10') da 16 y parseInt('1e3') da 1: la coerción acepta entradas que no son enteros."
    applies: { any: ["operation:sql"] }
    exceptions:
      - { id: "driver-cannot-bind-limit", when: "el driver o motor no admite enlazar LIMIT/OFFSET como parámetro", requires: "interpolar solo el entero ya validado y acotado (Number.isSafeInteger), nunca el texto recibido" }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Comprobado en Node 26.13: Number('')=0, Number(null)=0, Number('0x10')=16, parseInt('1e3')=1, Number('1e3')=1000; la regex de solo dígitos rechaza '1e3'. LIMIT ? y OFFSET ? funcionan en node:sqlite con enteros. Añadí la excepción para drivers que no admiten enlazar LIMIT/OFFSET (el cuerpo ya lo decía como último recurso); no verifiqué ese comportamiento por motor. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-SQLID-004), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "LIMIT y OFFSET son enteros acotados y enlazados.", status: "policy" }
  - id: "HDP-SQLID-005"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "En IN genera un ? por elemento y enlaza la lista; si la lista está vacía no ejecutes la consulta y devuelve vacío."
    rationale: "SQLite acepta IN () pero la mayoría de los motores no; concatenar los valores reabre la inyección."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit","structural:sql-concatenation"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí lang_expr: SQLite admite IN () (falso) pero la mayoría de motores y SQL92 exigen al menos un elemento. Comprobado en node:sqlite: IN () devuelve []. Concatenar valores reabre la inyección (OWASP, ver HDP-SQL-001)." }
    sources:
      - { url: "https://www.sqlite.org/lang_expr.html", title: "SQLite Expressions (LIKE, IN)", kind: "official", claim: "SQLite acepta una lista vacía en IN (falso) pero la mayoría de los motores y SQL92 exigen al menos un elemento.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Trocea las listas IN grandes en lotes por debajo del límite de parámetros del motor (SQLITE_MAX_VARIABLE_NUMBER: 999 antes de SQLite 3.32.0, 32766 después)."
    rationale: "Superar el tope hace fallar la consulta con 'too many SQL variables'; el tope depende de la compilación y puede bajarse en ejecución."
    applies: { any: ["operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí limits.html: SQLITE_MAX_VARIABLE_NUMBER 999 antes de 3.32.0 (2020-05-22) y 32766 después, reducible con sqlite3_limit. Comprobado: 40000 parámetros funcionaron en SQLite 3.54.1 (compilación de node:sqlite). Otros motores tienen su propio tope; la cifra de la regla es de SQLite." }
    sources:
      - { url: "https://www.sqlite.org/limits.html", title: "Limits In SQLite", kind: "official", claim: "SQLITE_MAX_VARIABLE_NUMBER vale 999 antes de SQLite 3.32.0 y 32766 después, y puede bajarse en ejecución.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-007"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No valides un identificador con una regex genérica como ^\\w+$ ni aceptes la dirección (dir) libre; usa la lista permitida de columnas y de ASC/DESC."
    rationale: "La regex deja pasar columnas ajenas (secret) y revela datos por el orden; un dir libre como 'asc,(SELECT ...)' es SQL."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP respalda la lista permitida (ajusté la cita). Que la regex genérica acepta columnas reales no destinadas al cliente (secret) y que un dir libre es SQL es de primeros principios y coincide con el contraejemplo del cuerpo (ordenar por CASE sobre secret filtra datos). Verificación solo por lectura." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Los marcadores de parámetro representan valores de datos, no nombres de tabla, de columna ni palabras clave como ASC y DESC; esas partes se asignan desde una lista permitida estricta de valores fijos propios de la aplicación.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQLID-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Si el mapa de columnas se genera desde el esquema, excluye de forma explícita las columnas sensibles; qué puede ordenar un cliente es política, no sintaxis."
    rationale: "Un mapa generado expone toda columna de la tabla, incluidas las que filtran datos al ordenarse."
    applies: { any: ["operation:sql"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Decisión de política de CodeFlow: qué columnas puede ordenar un cliente es una decisión de acceso, no de sintaxis. Sin fuente externa; el riesgo (orden que filtra datos) está en el contraejemplo del cuerpo." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La lista permitida de columnas ordenables es una decisión de política.", status: "policy" }
---
# SQL dinámico seguro - identificadores, LIKE, LIMIT e IN

## Problema
Un parámetro enlazado sustituye un valor, no estructura: los marcadores «representan valores de datos, no nombres de tabla, nombres de columna ni palabras clave como ASC y DESC» (OWASP). Un `ORDER BY ?` no falla: SQLite lo trata como constante y no ordena (probado en node:sqlite, SQLite 3.54.1: devuelve el orden de inserción). Por eso el dev competente concatena solo esa parte, y ahí entra la inyección.

## Aplica
Búsquedas con orden, columnas o filtros elegidos por el cliente; `LIKE` con texto libre; paginación; `IN` con lista variable.

## No aplica
Consultas con estructura fija (solo valores): basta enlazar. Si el ORM ya expone `orderBy({campo})` con tipos cerrados, no reconstruyas SQL a mano.

## Procedimiento
1. Define en código `const SORT = { name: 'name', created: 'created_at' }` y `const DIR = { asc: 'ASC', desc: 'DESC' }`: clave pública -> identificador real.
2. Valida con `Object.hasOwn(SORT, clave)` (Node ≥ 16.9); con `SORT[clave]` a secas, `constructor`, `toString` o `__proto__` son truthy. Rechaza (400) lo que no esté; no uses un valor por defecto silencioso para entradas hostiles.
3. Interpola solo `SORT[clave]` y `DIR[dir]`, nunca el texto recibido.
4. LIKE: escapa `\`, `%` y `_` con `s.replace(/[\\%_]/g, '\\$&')`, envuelve `%${...}%` y escribe `LIKE ? ESCAPE '\'`. SQLite exige que el ESCAPE sea de un solo carácter y no tiene escape por defecto; PostgreSQL usa `\` por defecto pero el estándar dice «ninguno»: declara ESCAPE siempre.
5. LIMIT/OFFSET: exige `typeof x === 'string' && /^\d{1,9}$/.test(x)` (`Number('')`, `Number(null)` y `Number('0x10')` dan 0, 0 y 16), convierte, acota (`1..100`, `>=0`) y enlázalo como parámetro (`LIMIT ?` en SQLite y PostgreSQL); interpolar el entero ya validado es el último recurso.
6. IN: `ids.map(() => '?').join(',')` y `...ids`. Si `ids.length === 0`, no ejecutes (devuelve vacío): SQLite acepta `IN ()` (probado) pero no lo des por hecho en otros motores. El número de parámetros tiene tope (`SQLITE_MAX_VARIABLE_NUMBER`): trocea listas grandes.
7. Los nombres de tabla se resuelven igual (mapa cerrado); jamás desde input.

## Invariantes
- Ningún carácter del input llega a la sentencia salvo vía parámetro enlazado o mapa cerrado.
- `Object.hasOwn(SORT, 'constructor') === false` y la petición se rechaza.
- `q='%'` y `q='_'` solo casan literales `%` y `_`.
- LIMIT/OFFSET enlazados son siempre enteros dentro de rango.
- IN con N elementos usa exactamente N parámetros; con 0 no hay consulta.

## Errores frecuentes
- Escapar comillas a mano en lugar de enlazar o mapear.
- «Validar» el nombre de columna con regex `^\w+$`: pasa columnas ajenas (`secret`) y revela datos por ordenamiento.
- Aceptar `dir` libre: `asc,(SELECT ...)` es SQL.
- `parseInt('1e3')` da 1 y `Number('1e3')` da 1000: elige uno y valida con `isSafeInteger`.

## Alternativas y compromisos
- Query builder / ORM: no sustituye la lista permitida; qué columnas puede ordenar un cliente es política, no sintaxis. Pásale solo claves del mapa.
- Mapa generado desde el esquema (columnas de la tabla): menos mantenimiento, pero expone columnas sensibles (`secret`); excluye explícitamente.
- Paginación por cursor evita OFFSET grande; añade complejidad en el orden estable.

## Ejemplo correcto
```js
const SORT = { name: 'name', created: 'created_at' };
const DIR = { asc: 'ASC', desc: 'DESC' };
const esc = (s) => s.replace(/[\\%_]/g, '\\$&');
const int = (v, d, lo, hi) => { if (v === undefined) return d;
  if (typeof v !== 'string' || !/^\d{1,9}$/.test(v)) throw new RangeError('entero'); return Math.min(Math.max(Number(v), lo), hi); };
function search(db, { q = '', sort = 'created', dir = 'asc', limit, offset, ids }) {
  if (!Object.hasOwn(SORT, sort) || !Object.hasOwn(DIR, dir)) throw new RangeError('orden no permitido');
  const where = ["name LIKE ? ESCAPE '\\'"], args = [`%${esc(q)}%`];
  if (ids) { if (!ids.length) return []; where.push(`id IN (${ids.map(() => '?').join(',')})`); args.push(...ids); }
  const sql = `SELECT id, name FROM users WHERE ${where.join(' AND ')} ` +
    `ORDER BY ${SORT[sort]} ${DIR[dir]} LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...args, int(limit, 20, 1, 100), int(offset, 0, 0, 1e6));
}
```

## Contraejemplo
```js
// Plausible: valores enlazados, y «solo» el orden concatenado.
const bad = (db, { q, sort }) =>
  db.prepare(`SELECT id, name FROM users WHERE name LIKE ? ORDER BY ${sort}`).all(`%${q}%`);
// sort = "(CASE WHEN substr(secret,3,1)='a' THEN id ELSE -id END)" -> el orden filtra el secreto
// q = '%' casa todo; q = '_' casa cualquier carácter: el LIKE no se escapó.
```
Rompe «ningún carácter del input llega a la sentencia salvo vía parámetro o mapa» y «los comodines casan solo literales».

## Casos límite
- `sort='constructor'`, `'__proto__'`, `'toString'`: rechazados por `Object.hasOwn`; con `SORT[sort]` pasarían.
- `sort='name; DROP TABLE users--'`, `dir='asc,(SELECT 1)'`: rechazados.
- `limit='1; DROP TABLE users'`: `Number` da NaN, lanza RangeError. `limit='1e3'`: no casa `^\d{1,9}$`, lanza RangeError (con `Number` a secas daría 1000).
- `q='50%_off'`: escapado casa solo ese texto; `q=''` casa todo (`%%`).
- `ids=[]` (filtro dado y vacío): devuelve `[]` sin consultar; no lo confundas con «sin filtro» (`ids` ausente); `ids` de 40 000 elementos: funcionó en SQLite 3.54.1 pero el tope depende de compilación (SQLITE_MAX_VARIABLE_NUMBER).
- LIKE en SQLite es insensible a mayúsculas solo para ASCII: `'æ' LIKE 'Æ'` es falso.

## Verificación
- `sort-allowlist-rejects-proto`: sort en `['constructor','__proto__','x; DROP TABLE users--']` y dir `'asc,(SELECT 1)'` lanzan; las tablas siguen existiendo.
- `like-wildcard-literal`: con filas `ana`, `50%_off`, `a_b`, `q='%'` devuelve 1 fila, `q='_'` devuelve 2.
- `limit-integer-bounds`: `'1; DROP'` y `NaN` lanzan; `1e9` se acota a 100.
- `in-empty-and-large`: `ids=[]` no ejecuta SQL; `ids` de 1000 devuelve las filas esperadas.

## Versiones
Probado en Node 26.13 con node:sqlite (SQLite 3.54.1). La regla de estructura enlazable es independiente de versión (semántica SQL). ESCAPE por defecto: SQLite ninguno, PostgreSQL `\` (doc actual de PostgreSQL, nota de no estándar). El tope de parámetros varía por compilación de SQLite.
