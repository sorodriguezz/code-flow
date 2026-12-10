---
id: boundary-validation-parse-dont-validate
title: Validar y convertir en el borde (parse, don't validate)
description: Convertir la entrada no confiable a un valor de dominio tipado una sola vez en el borde, con errores por campo, límites y números/fechas/unicode correctos.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.cjs", "*.mjs"]
origin: codeflow
unit:
  domain: api.validation
  version: "1.0.0"
  signals:
    - [request body, payload, input, entrada, formulario, form, query param, parámetro, handler, endpoint, json.parse, body, cuerpo]
    - [validar, validate, validación, parsear, parse, sanitizar, sanitize, NaN, Infinity, Number(, parseInt, fecha inválida, invalid date, entero seguro, safe integer, rechazar campo, unknown field, límite de tamaño, unicode, "NaN reaches database", "invalid date saved", "client sends string instead of number", "mass assignment unknown fields", "bigint id precision lost", "llega NaN a la base", "fecha inválida guardada", "id grande pierde precisión", "campos extra en el body", "cliente manda cadena en vez de número", "valida y convierte al entrar", "re-checks the fields"]
  invariant: La entrada no confiable se valida y convierte UNA vez en el borde a un valor de dominio inmutable; el resto del código solo recibe ese tipo y no re-valida. Los errores nombran el campo. Se rechazan tipos incorrectos, NaN/Infinity, enteros no seguros, fechas que no existen, cadenas mal formadas, campos desconocidos (si el contrato lo exige) y entradas sobre el límite de tamaño/profundidad/longitud. Nunca se coacciona con Number(), parseInt o new Date(string) sin comprobar el resultado.
  related: [api-backward-compatible-evolution, error-handling, security]
  verification: [reject-wrong-type, reject-nonfinite-unsafe, reject-impossible-date, error-names-field, size-limit, parsed-value-frozen]
  sources: ["https://www.rfc-editor.org/rfc/rfc8259", "https://tc39.es/ecma262/", "https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-VALID-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Valida y convierte la entrada no confiable UNA vez en el borde a un valor de dominio tipado; el resto del código solo recibe ese valor, no re-valida ni usa el objeto original."
    rationale: "Validar sin conservar lo aprendido deja el valor sin tipar y cada capa re-comprueba o falla lejos del origen; parsear una vez fija la garantía."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "contextual", verifiers: ["check:typecheck","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "«Parse, don't validate» leído: parsear conserva lo aprendido en el tipo devuelto, la comprobación se hace una vez en la frontera y no se repite (y critica el «shotgun parsing»). La fuente no habla de inmutabilidad: quité «inmutable» del enunciado porque duplicaba HDP-VALID-007, que ya pide el objeto congelado." }
    sources:
      - { url: "https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/", title: "Parse, don't validate (Alexis King)", kind: "literature", claim: "Validar descarta lo aprendido; parsear devuelve un tipo más preciso, de modo que la comprobación se hace una vez en la frontera y el resto del programa no la repite.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-VALID-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No coacciones entrada externa con Number(), parseInt ni new Date(cadena) sin comprobar el resultado; comprueba typeof antes de convertir."
    rationale: "Number('') y Number(null) dan 0, Number('0x10') da 16 y new Date('2026-02-30') da el 2 de marzo: la coerción acepta lo que no es válido."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "test", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Spec ECMAScript leída (StringToNumber, formato de fecha ISO con DD 01 a 31). Reproducido en Node 26.13: Number('') = 0, Number(null) = 0, Number(' 12 ') = 12, Number('0x10') = 16, parseInt('12abc') = 12 y new Date('2026-02-30') = 2026-03-02. Fuente pasada de unverified a verified con la cita ajustada a lo que la spec dice." }
    sources:
      - { url: "https://tc39.es/ecma262/", title: "ECMAScript Language Specification", kind: "specification", claim: "StringToNumber devuelve +0 para la cadena vacía o de solo espacios y acepta literales no decimales (0x10) e Infinity; el formato de fecha ISO admite DD de 01 a 31 sin contrastarlo con el mes, y Date.parse no lanza error.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-VALID-003"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Rechaza NaN, ±Infinity y enteros no seguros (Number.isSafeInteger); los ids que excedan 2^53-1 viajan como cadena."
    rationale: "JSON.parse('1e999') devuelve Infinity y 9007199254740993 se lee como ...992 sin error; un valor así llega a la base o a un cálculo."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "RFC 8259 sección 6 leída (Infinity y NaN no permitidos; enteros de [-(2**53)+1, (2**53)-1] interoperables). Reproducido en Node 26.13: JSON.parse('1e999') = Infinity y JSON.parse('9007199254740993') = 9007199254740992 sin error. La cita decía «solo» esos enteros son interoperables; el RFC no afirma exclusividad, ajusté el claim." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc8259", title: "RFC 8259 (JSON), sección 6", kind: "rfc", claim: "La gramática de JSON no admite Infinity ni NaN, y los enteros en [-(2**53)+1, (2**53)-1] son interoperables (las implementaciones coinciden en su valor exacto); un número como 1E400 puede causar problemas de interoperabilidad.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-VALID-004"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Valida las fechas con regex de formato y comprobando que existen (reserializa y compara con la entrada); rechaza días inexistentes como 2026-02-30."
    rationale: "El formato ISO de ECMAScript admite DD de 01 a 31 sin contrastarlo con el mes: V8 no da Invalid Date para 2026-02-30, lo desplaza al 2 de marzo y guarda una fecha que nadie envió."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Reproducido en Node 26.13: new Date('2026-02-30') es 2026-03-02 y el método de reserializar (Date.UTC + toISOString y comparar) rechaza 2026-02-30 y 2023-02-29 y acepta 2024-02-29. La spec (leída) fija DD en 01-31, así que el comportamiento no es un defecto de V8; precisé el rationale. Convención de CodeFlow sobre cómo validar. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-VALID-004), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Una fecha aceptada reserializa idéntica a la entrada.", status: "policy" }
  - id: "HDP-VALID-005"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Impón un límite de tamaño al cuerpo antes de parsear (y de profundidad si el anidamiento es libre) y envuelve JSON.parse en try/catch que devuelva un error por campo."
    rationale: "El parser puede aceptar entradas enormes o muy anidadas; un recorrido recursivo posterior puede desbordar la pila o agotar memoria."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "RFC 8259 sección 9 leída (un parser puede limitar tamaño y profundidad) y OWASP Input Validation leída: «aplica límites de tamaño antes de bufferizar o parsear y configura límites como la profundidad máxima; una validación posterior no protege a un parser ya agotado». Añadí OWASP como fuente. Reproducido: JSON.parse acepta 10^6 niveles en Node 26.13 y un recorrido recursivo posterior lo desbordaría." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc8259", title: "RFC 8259 (JSON), sección 9", kind: "rfc", claim: "Un parser puede imponer límites al tamaño de los textos que acepta y a la profundidad de anidamiento.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html", title: "Input Validation Cheat Sheet (OWASP)", kind: "standard", claim: "Aplica límites de tamaño de la petición antes de bufferizar o parsear y configura límites del parser como la profundidad máxima de anidamiento; una comprobación posterior al parseo no protege a un parser ya agotado.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-VALID-006"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Haz que cada rechazo nombre el campo que falló (por ejemplo FieldError(campo, motivo))."
    rationale: "Un error genérico no dice qué corregir; el cliente y los logs necesitan el campo para actuar."
    applies: { any: ["operation:external-input"] }
    related: ["HDP-ERR-001"]
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: todo rechazo de validación nombra el campo (usa «body» para errores globales). Sin fuente externa ni hace falta." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Todo rechazo de validación nombra el campo.", status: "policy" }
  - id: "HDP-VALID-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Decide de forma explícita qué hacer con campos desconocidos (rechazar contra un Set permitido o ignorarlos) y devuelve un objeto nuevo congelado, sin compartir referencias con la entrada."
    rationale: "Rechazar detecta typos pero rompe a clientes más nuevos; ignorar lo contrario. Compartir la entrada permite mutaciones posteriores."
    applies: { any: ["operation:external-input"] }
    verification: { mode: "contextual", verifiers: ["check:unit","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: política explícita de campos desconocidos y salida congelada sin compartir referencias; SHOULD adecuado porque ambas políticas son legítimas." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "La política de campos desconocidos es explícita y el valor de dominio es inmutable.", status: "policy" }
  - id: "HDP-VALID-008"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Valida las cadenas con isWellFormed() (Node 20 o posterior), normaliza con NFC, mide en puntos de código ([...s].length) y usa regex ancladas con cuantificadores acotados."
    rationale: "Un sustituto suelto tiene comportamiento impredecible; '😀'.length es 2 y 'e\\u0301' tiene dos unidades pero un carácter tras NFC."
    applies: { any: ["operation:external-input"] }
    exceptions:
      - { id: "opaque-or-secret", when: "contraseñas, tokens, identificadores opacos, firmas o binarios en texto", requires: "no normalizar ni recortar el valor; validar su formato exacto" }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "RFC 8259 sección 8.2 leída (sustitutos UTF-16 sueltos: comportamiento impredecible) y spec ES2024 (String.prototype.isWellFormed). Node 20.0.0 incluye V8 11.3 y lo trae; Node 18 (V8 10.2) no (por anuncio de Node 20 y reportes públicos, no por la doc de Node). Reproducido en Node 26.13: '\\ud800'.isWellFormed() es false y '😀'.length es 2. Añadí excepción: normalizar NFC altera contraseñas e identificadores opacos." }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc8259", title: "RFC 8259 (JSON), sección 8.2", kind: "rfc", claim: "La gramática permite cadenas con sustitutos UTF-16 sueltos y el comportamiento del software que las recibe es impredecible.", status: "verified", reviewed_at: "2026-12-09" }
---
# Validar y convertir en el borde

## Problema
Validar («es válido, sigue») descarta lo aprendido: el valor sigue siendo `any` y cada capa re-comprueba, o falla lejos del origen. Parsear conserva lo aprendido en el valor devuelto (apoyo secundario: «Parse, don't validate»).

## Aplica
- Handlers HTTP, colas, archivos/env/CLI, `postMessage`: toda frontera de confianza.

## No aplica
- Funciones internas con valor de dominio ya parseado; scripts desechables (basta un `assert`).

## Procedimiento
1. Límites ANTES de parsear: tamaño del cuerpo y profundidad si el anidamiento es libre (RFC 8259 §9: un parser puede imponer límites de tamaño y profundidad; no dependas de ello).
2. `JSON.parse` en `try/catch`; fallo → `body: invalid JSON`. Comprueba forma: no `null`, `typeof 'object'`, no arreglo.
3. Política de campos desconocidos, explícita: rechazar (`Object.keys` contra un `Set`) o ignorar (ver `api-backward-compatible-evolution`).
4. Por campo, `typeof` ANTES de convertir. Enteros: `Number.isSafeInteger(x)` (falso para cadenas); decimales: `isFinite`. Si llegan como cadena, regex `/^\d{1,15}$/` y solo entonces `Number`.
5. Fechas: regex de formato, `Date.UTC`, y compara `toISOString().slice(0,10)` con la entrada para detectar días inexistentes.
6. Cadenas: `[...s].length` (puntos de código), `s.isWellFormed()`, `s.normalize('NFC')`, regex anclada con cuantificador acotado.
7. Lanza `FieldError(campo, motivo)` en el primer fallo.
8. Devuelve un objeto nuevo `Object.freeze` (`amountCents`); no propagues el `o` original.

## Invariantes
- Solo el borde llama `JSON.parse`, `Number(...)` o `new Date(string)` sobre datos externos.
- Todo rechazo nombra el campo.
- El valor de dominio no contiene `NaN`, `±Infinity` ni enteros no seguros.
- Una fecha aceptada reserializa idéntica; la salida es inmutable y no comparte referencias con la entrada.

## Errores frecuentes
- Coaccionar: `Number('')`, `Number(null)`, `Number([])` dan `0`; `Number(' 12 ')` da `12`; `Number('0x10')` da `16`; `Number('1e3')` da `1000`; `parseInt('12abc')` da `12` (medido en Node v26.13).
- `isNaN(x) || x <= 0` deja pasar `Infinity`, y `JSON.parse('1e999')` devuelve `Infinity` en Node (medido; RFC 8259 §6 excluye NaN/Infinity de la gramática pero no dice qué hace el motor con un número fuera de rango).
- `9007199254740993` se parsea como `…992` (RFC 8259 §6: interoperable dentro de binary64; ECMAScript: seguro si |n| ≤ 2^53−1). Los ids grandes viajan como cadena.
- `new Date('2026-02-30')` no es `Invalid Date` en V8: da el 2 de marzo (medido). Fecha sola sin zona = UTC, fecha-hora sin zona = local; formatos no ISO dependen del motor.
- `'😀'.length === 2`; `'e\u0301'.length === 2` y tras NFC es 1.

## Alternativas y compromisos
- Esquema declarativo (JSON Schema, zod): menos código, pero dependencia y errores genéricos.
- Acumular errores: mejor UX, más código.
- Rechazar desconocidos detecta typos pero rompe a clientes más nuevos; ignorarlos lo contrario.

## Ejemplo correcto
```js
class FieldError extends Error {
  constructor(field, msg) { super(`${field}: ${msg}`); this.field = field; }
}
function parseTransfer(raw) {                 // raw: string JSON no confiable
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 4096) throw new FieldError('body', 'too large');
  let o; try { o = JSON.parse(raw); } catch { throw new FieldError('body', 'invalid JSON'); }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new FieldError('body', 'object expected');
  const { to, amount, date, memo = '' } = o;
  if (typeof to !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(to)) throw new FieldError('to', 'invalid id');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new FieldError('amount', 'positive safe integer (cents)');
  const m = typeof date === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = m && Date.UTC(+m[1], +m[2] - 1, +m[3]);
  if (!m || new Date(t).toISOString().slice(0, 10) !== date) throw new FieldError('date', 'real YYYY-MM-DD');
  if (typeof memo !== 'string' || !memo.isWellFormed() || [...memo].length > 140) throw new FieldError('memo', 'bad string');
  return Object.freeze({ to, amountCents: amount, dateMs: t, memo: memo.normalize('NFC') });
}
console.log(parseTransfer('{"to":"ana","amount":1999,"date":"2024-02-29"}'));
```

## Contraejemplo
```js
function parse(o) {                            // la «validación» que se escribe primero
  const amount = Number(o.amount);
  if (isNaN(amount) || amount <= 0) throw new Error('invalid input');
  return { amount, date: new Date(o.date) };   // fecha sin comprobar
}
parse({ amount: ' 12 ', date: '2026-02-30' }); // acepta: 12 y el 2 de marzo
parse({ amount: '0x10', date: 'x' });          // acepta 16 y Invalid Date
parse({ amount: Infinity, date: '2026-01-01' });             // acepta Infinity
parse({ amount: 9007199254740993, date: '2026-01-01' });     // 9007199254740992 sin error
```
Rompe «sin NaN/Infinity/no seguros» y «error con campo»; `Invalid Date` viaja a otras capas.

## Casos límite
- `amount`: `"1999"` → rechazo; `1.5` → rechazo; `-0` → rechazo (`<= 0`); `1e999` → `Infinity` → rechazo; `9007199254740993` llega como `…992`, indetectable: exige cadena.
- `date`: `"2026-02-30"` rechazo; `"2024-02-29"` acepta; `"2023-02-29"` rechazo. Fuera de ±8.64e15 ms el valor de tiempo es `NaN` (ECMAScript).
- `memo: "\ud800"` (sustituto suelto) → `isWellFormed()` falso → rechazo (RFC 8259 §8.2: comportamiento impredecible).
- Anidamiento: `JSON.parse` aceptó 10^6 niveles (Node v26.13); un recorrido recursivo posterior puede desbordar la pila.
- Claves duplicadas: RFC 8259 §4, impredecible.

## Verificación
- `reject-wrong-type`: por campo, cadena/`null`/arreglo lanza `FieldError` con `.field`.
- `reject-nonfinite-unsafe`: `1e999`, `-1`, `1.5`, `9007199254740993` en `amount`.
- `reject-impossible-date`: `2026-02-30`, `2023-02-29`, `2026-13-01`; `2024-02-29` acepta.
- `error-names-field`: afirma `e.field`.
- `size-limit`: 4097 caracteres.
- `parsed-value-frozen`: `Object.isFrozen(r)`.
- Mutante: `Number.isSafeInteger` → `Number.isFinite`; `reject-nonfinite-unsafe` debe fallar con `1.5`.

## Versiones
`isWellFormed` es ES2024 (spec leída) y está en Node ≥ 20.0.0 (V8 11.3); Node 18 no la tiene. Lo medido (`new Date('2026-02-30')`, `JSON.parse('1e999')`) es V8 en Node v26.13.0; el estándar solo fija el formato ISO.
