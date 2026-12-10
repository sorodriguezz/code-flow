---
id: api-backward-compatible-evolution
title: Evolución compatible de contratos JSON (aditiva, lector tolerante)
description: Cambiar un API o un mensaje JSON sin romper a productores y consumidores de versiones mezcladas.
applies: [typescript, javascript]
files: ["*.ts", "*.js", "*.cjs", "*.json"]
origin: codeflow
unit:
  domain: api.evolution
  version: "1.0.0"
  signals:
    - [api, endpoint, payload, response body, json, mensaje, evento, event, contrato, contract, schema, esquema]
    - [backward compatible, retrocompatible, compatibilidad hacia atrás, nuevo campo, new field, add field, agregar campo, renombrar campo, rename field, eliminar campo, remove field, deprecar, breaking change, cambio incompatible, versionar, enum nuevo, "old clients break when we add a field", "consumer fails on unknown enum value", "rename json property without breaking", "clientes antiguos se rompen al agregar un campo", "valor de enum desconocido lanza error", "clientes que no pueden actualizarse", "old mobile apps must keep working", "cambiar el formato de la respuesta"]
  invariant: Un cambio es compatible solo si un consumidor viejo sigue correcto con datos nuevos y un consumidor nuevo sigue correcto con datos viejos. Solo se agregan campos opcionales con default; nunca se elimina, renombra, reutiliza ni cambia la semántica o el tipo de un campo existente. El lector ignora campos desconocidos y trata un valor de enum desconocido como caso explícito, sin lanzar. Quien lee-modifica-escribe conserva los campos que no conoce.
  related: [api-design, boundary-validation-parse-dont-validate]
  verification: [old-reader-new-data, new-reader-old-data, unknown-enum, roundtrip-keeps-unknown]
  sources: ["https://www.rfc-editor.org/rfc/rfc9413", "https://protobuf.dev/programming-guides/proto3/", "https://protobuf.dev/programming-guides/enum/", "https://www.rfc-editor.org/rfc/rfc8259"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-APIEVO-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No elimines, renombres, reutilices ni cambies el tipo, la unidad o la semántica de un campo existente de un contrato compartido mientras algún consumidor o mensaje guardado lo use: agrega un campo nuevo con otro nombre y retira el viejo cuando nadie lo lea."
    rationale: "Los consumidores y los mensajes ya guardados siguen usando el nombre viejo: cambiar su significado rompe sin que ningún validador lo note."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    exceptions:
      - { id: "coordinated-change", when: "el cambio se versiona o se acuerda con todos los consumidores y se retiran los mensajes guardados incompatibles", requires: "que el cambio y la coordinación queden indicados en la respuesta" }
    related: ["HDP-API-006", "HDP-MIGR-001"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://protobuf.dev/programming-guides/proto3/", title: "Protocol Buffers: Language Guide (proto3)", kind: "official", claim: "Un número de campo nunca debe reutilizarse; «cambiar» un número equivale a borrar el campo y crear otro, y al borrar se reserva el número (o se renombra con OBSOLETE_) para que nadie lo reutilice.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí protobuf.dev proto3 (nunca reutilizar números; cambiar número = borrar y crear; borrar es seguro si no se reutiliza). Eso respalda «reutilizar»; renombrar, cambiar unidad o semántica lo justifico por primer principio (el contraejemplo amount/100 del cuerpo). Acoté con «mientras algún consumidor lo use» (el texto contradecía «retira después»), añadí excepción de cambio coordinado y quité el applies file:*.json, que disparaba con package.json o tsconfig: ahora esquemas y OpenAPI." }
  - id: "HDP-APIEVO-002"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No conviertas en obligatorio un campo opcional ni agregues un campo obligatorio que el lector exija en peticiones, eventos o datos guardados escritos por versiones anteriores, que no lo traen."
    rationale: "Los mensajes antiguos en colas o bases no traen el campo y los productores viejos no lo envían: el lector nuevo falla."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    exceptions:
      - { id: "coordinated-change", when: "el cambio se versiona o se acuerda con todos los consumidores y se retiran los mensajes guardados incompatibles", requires: "que el cambio y la coordinación queden indicados en la respuesta" }
    related: ["HDP-MIGR-002"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://protobuf.dev/programming-guides/proto2/", title: "Protocol Buffers: Language Guide (proto2)", kind: "official", claim: "«Required Is Forever»: un lector antiguo considera incompletos los mensajes sin el campo requerido y puede rechazarlos o descartarlos; por eso required no debe usarse en campos nuevos y su semántica se implementa en la aplicación.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un lector N+1 procesa mensajes N: lo ausente toma un default.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí protobuf.dev proto2 («Required Is Forever»): un lector que exige un campo rechaza o descarta los mensajes que no lo traen; mismo mecanismo que un lector N+1 frente a mensajes N. Aclaré el alcance: en una respuesta que el servidor siempre envía, añadir un campo es compatible para consumidores viejos; lo que rompe es exigirlo al leer o recibir datos antiguos. Añadí excepción de cambio coordinado y acoté applies (sin file:*.json)." }
  - id: "HDP-APIEVO-003"
    version: "2.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Lee solo los campos que usas, ignora los desconocidos y mapea un valor de enum desconocido a un caso explícito (unknown) sin lanzar. El rechazo estricto queda para entrada no confiable o contratos cerrados."
    rationale: "Si cada campo o valor nuevo del productor rompe al lector, no se puede evolucionar sin desplegar todo a la vez."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    exceptions:
      - { id: "closed-contract", when: "el contrato es cerrado y se despliega de forma atómica, o la entrada es no confiable y se valida con un esquema estricto", requires: "dejar indicado por qué se rechaza lo desconocido" }
    related: ["HDP-VALID-007", "HDP-APIEVO-007"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc9413", title: "RFC 9413: Maintaining Robust Protocols", kind: "rfc", claim: "Ignorar elementos nuevos es válido cuando el mecanismo de extensión define reglas claras para ellos (§2.2); tolerar sin reglas lo inesperado aplaza y encarece problemas de interoperabilidad (§4).", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://protobuf.dev/programming-guides/enum/", title: "Protocol Buffers: Enum Behavior", kind: "official", claim: "Con enums abiertos (proto3) el valor desconocido se guarda en el campo; con cerrados (proto2) va a los campos desconocidos y el getter da el default; la conducta difiere por lenguaje, así que el lector debe tratarlo de forma explícita.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Leí RFC 9413 §2.2/§4 y protobuf.dev Enum Behavior. Ignorar campos y enums nuevos es correcto cuando el contrato define esa extensión, pero no es una verdad técnica universal: un contrato cerrado o entrada no confiable validan estricto (RFC 9413 §2.2, HDP-VALID-007). Pasa de invariant a convention, con excepción explícita, y se relaciona con VALID-007 y APIEVO-007. La obligación sigue siendo MUST para contratos compartidos con versiones mezcladas." }
  - id: "HDP-APIEVO-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si lees, modificas y escribes un documento compartido con otras versiones o escritores, conserva los campos que no conoces ({ ...raw, cambio }) en vez de reserializar desde una estructura tipada."
    rationale: "Pasar por una estructura tipada descarta los campos desconocidos y el servicio los borra al escribir. No copies con spread la entrada no confiable de un cliente: le dejaría fijar campos que no debe (asignación masiva)."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    exceptions:
      - { id: "owned-schema", when: "el servicio es el único dueño del esquema y descarta a propósito lo desconocido tras validar entrada no confiable de un cliente", requires: "dejar indicado que lo desconocido se descarta" }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://protobuf.dev/programming-guides/proto3/", title: "Protocol Buffers: Language Guide (proto3)", kind: "official", claim: "Los mensajes proto3 conservan los campos desconocidos al parsear y al serializar en binario, pero se pierden si se serializa a JSON; por eso un documento de otra versión no debe pasar por una representación que no los guarda.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí protobuf.dev proto3 (campos desconocidos preservados en binario; se pierden al serializar a JSON). Es la analogía correcta del riesgo. Acoté a documentos compartidos con otras versiones o escritores y añadí excepción para el servicio dueño del esquema: aplicar {...raw} a entrada no confiable permite asignación masiva. Sigue siendo MUST/invariant solo en ese alcance. Applies sin file:*.json." }
  - id: "HDP-APIEVO-005"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Agrega los campos nuevos como opcionales, documenta su default en el contrato y aplícalo en el consumidor (o.currency ?? 'USD'); define en el contrato qué significa null frente a ausente."
    rationale: "Los datos viejos no traen el campo nuevo, y sin un default y una regla de null cada consumidor interpreta distinto."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El default de un campo nuevo vive en el consumidor.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Convención de CodeFlow. Lo obligatorio (que el campo nuevo sea opcional) ya lo exige APIEVO-002; lo que quedaba aquí es dónde vive el default y la regla de null, una decisión de estilo con alternativas válidas (default en el contrato, p. ej. OpenAPI default, o cero de protobuf). Bajé de MUST a SHOULD y pedí documentar el default en el contrato además de aplicarlo en el consumidor." }
  - id: "HDP-APIEVO-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Para renombrar un campo: agrega el nuevo y escribe ambos, migra a los consumidores y deja de escribir el viejo solo cuando nadie lo lee. Versiona (/v2, schemaVersion) solo si el cambio incompatible es inevitable."
    rationale: "Escribir ambos nombres mantiene a todas las versiones correctas durante la migración; versionar de antemano multiplica el código."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    related: ["HDP-MIGR-001", "HDP-MIGR-005"]
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los cambios incompatibles se hacen por expansión y contracción, no de golpe.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Práctica de expandir-contraer aplicada a contratos (escribir ambos nombres, migrar, retirar); misma idea que HDP-MIGR-001/005 para esquemas de BD. Es recomendación razonada: duplica datos que pueden divergir (ya dicho en Alternativas), por eso SHOULD y versionar solo si es inevitable. Applies sin file:*.json." }
  - id: "HDP-APIEVO-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No toleres todo: acepta los puntos de extensión definidos (campos y valores nuevos), pero rechaza JSON mal formado y tipos incorrectos en campos conocidos."
    rationale: "Aceptar en silencio entrada defectuosa acumula problemas de interoperabilidad y oculta errores del productor."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    related: ["HDP-TS-002", "HDP-VALID-007"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://www.rfc-editor.org/rfc/rfc9413", title: "RFC 9413: Maintaining Robust Protocols", kind: "rfc", claim: "RFC 9413 advierte que tolerar entrada inesperada no siempre es buena práctica y puede aplazar y encarecer problemas de interoperabilidad; las extensiones deben tener reglas claras.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí RFC 9413 §2.2 y §4: tolerar entrada inesperada sin reglas claras aplaza problemas de interoperabilidad; las extensiones necesitan reglas definidas. Respalda tolerar solo los puntos de extensión y rechazar JSON mal formado o tipos erróneos. SHOULD_NOT/recommendation es el nivel correcto. Applies sin file:*.json." }
  - id: "HDP-APIEVO-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Congela en el repositorio muestras de la versión anterior del contrato y pruébalas: lector viejo con datos nuevos, lector nuevo con datos viejos, enum desconocido y roundtrip que conserva los campos desconocidos."
    rationale: "Sin muestras congeladas la compatibilidad se descubre en producción, cuando un consumidor real falla."
    applies: { any: ["signals", "file:**/*.schema.json", "file:**/openapi*.json", "file:**/openapi*.yaml", "file:**/openapi*.yml", "operation:http-handler"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un cambio compatible se demuestra con muestras de ambas versiones.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Práctica de CodeFlow: muestras congeladas de la versión anterior probadas en ambos sentidos. Sensata y barata; check:unit demuestra que las pruebas pasan, no que existan las muestras (cobertura parcial). Applies sin file:*.json." }
---
# Evolución compatible de contratos JSON

## Problema
Productores y consumidores se despliegan en momentos distintos: conviven las versiones N y N+1 y mensajes guardados en colas o bases. Exigir que todos actualicen a la vez es un incidente programado.

## Aplica
- Cuerpos de API con clientes que no despliegas a la vez (móvil, otros equipos); eventos persistidos o en cola.

## No aplica
- Contrato interno de despliegue atómico o prototipo sin consumidores externos: versionar de antemano es sobreingeniería.

## Procedimiento
1. Clasifica el cambio. Compatible: agregar un campo opcional o un endpoint; un valor de enum nuevo solo si los consumidores ya mapean desconocidos a `unknown`. Incompatible: eliminar o renombrar un campo, cambiar su tipo, unidad, rango, significado o default, volver obligatorio un campo opcional.
2. Campo nuevo: el default vive en el consumidor (`o.currency ?? 'USD'`); los datos viejos no lo traen. Escribe en el contrato qué significa `null` frente a ausente.
3. «Renombrar»: añade el campo nuevo, escribe AMBOS, migra consumidores y solo cuando nadie lee el viejo deja de escribirse. Nunca reutilices el nombre viejo con otro significado.
4. Cambiar semántica o unidad (`amount` céntimos → unidades): campo nuevo con nombre nuevo (`amountMinor`); el viejo conserva su significado hasta retirarlo.
5. Consumidor: lee solo lo que usa, ignora el resto; un enum desconocido se mapea a `'unknown'`, que la lógica sabe tratar.
6. Si lees-modificas-escribes un documento, conserva los desconocidos (`{ ...raw, cambio }`).
7. Versiona de verdad (`/v2`, cabecera, `schemaVersion`) solo si el cambio incompatible es inevitable; v1 sigue en paralelo con fecha de retiro.
8. Congela muestras de la versión anterior en el repo y pruébalas.

## Invariantes
- Un lector N procesa sin error cualquier mensaje N+1; un lector N+1 procesa mensajes N (ausente → default).
- El nombre de un campo conserva tipo, unidad y significado durante toda su vida.
- Un enum desconocido no lanza: produce `unknown`.
- leer → modificar → escribir conserva los campos que el servicio no conoce.

## Errores frecuentes
- «Arreglar» una unidad o formato manteniendo el nombre: la forma no cambia y ningún validador lo detecta.
- Lector estricto («rechazar propiedades adicionales») frente a un contrato ajeno: cada campo nuevo es una caída. El rechazo estricto es para entrada no confiable (ver `boundary-validation-parse-dont-validate`).
- Tolerar todo: RFC 9413 (§2, §4) advierte que aceptar entrada defectuosa acumula problemas de interoperabilidad; tolera los puntos de extensión definidos, no JSON mal formado ni tipos incorrectos.
- `switch` sobre enum sin rama por defecto: el valor nuevo cae en la equivocada.
- Eliminar un campo «porque nadie lo usa» sin medir; reutilizar un identificador retirado.
- Reserializar desde una estructura tipada pierde los campos desconocidos (protobuf, al convertir a JSON).

## Alternativas y compromisos
- Versión en URL/cabecera: aísla y permite romper, pero multiplica código y despliegues hasta el retiro.
- `schemaVersion` en el mensaje: sirve para datos persistidos, pero cada lector necesita una migración por versión.
- Expandir-contraer (escribir viejo y nuevo): cero ruptura, con datos duplicados que pueden divergir.
- Lector estricto en ambos lados: detecta errores pronto, pero exige despliegue sincronizado.

## Ejemplo correcto
```js
const assert = require('node:assert/strict');
const STATUS = new Set(['open', 'closed']);
function readOrder(json) {            // consumidor v1, tolerante
  const o = JSON.parse(json);
  return {
    id: String(o.id),
    status: STATUS.has(o.status) ? o.status : 'unknown',
    currency: typeof o.currency === 'string' && o.currency ? o.currency : 'USD',
    raw: o,                           // conserva lo desconocido para reenviarlo
  };
}
function rename(order, id) {          // lectura-modificación-escritura sin perder campos
  return JSON.stringify({ ...order.raw, id });
}
const r = readOrder('{"id":1,"status":"paused","currency":"EUR","tags":["x"]}');
assert.equal(r.status, 'unknown');
assert.equal(readOrder('{"id":1,"status":"open"}').currency, 'USD'); // productor v1
assert.equal(JSON.parse(rename(r, 9)).tags[0], 'x');
console.log('ok');
```

## Contraejemplo
```js
// El lector estricto que un dev competente escribe «por seguridad»:
const KEYS = ['id', 'status'];
function readStrict(json) {
  const o = JSON.parse(json);
  for (const k of Object.keys(o)) if (!KEYS.includes(k)) throw new Error('unknown field ' + k);
  if (!['open', 'closed'].includes(o.status)) throw new Error('bad status');
  return o;
}
readStrict('{"id":1,"status":"open","currency":"EUR"}'); // lanza: unknown field currency
readStrict('{"id":1,"status":"paused"}');                // lanza: bad status
```
Rompe «un lector N procesa mensajes N+1». Peor: `amount` de céntimos (1999) a unidades (19.99) conserva nombre y tipo; un consumidor viejo con `amount / 100` muestra `0.1999` sin error.

## Casos límite
- Campo ausente, `null` o `""` → el ejemplo da `'USD'`; decide si `null` es ausente y dilo en el contrato.
- Enum `"paused"` o `status` ausente → `'unknown'`, no excepción.
- Nombres duplicados en un objeto: RFC 8259 §4, receptor impredecible; no los uses para versionar.
- Campo obligatorio nuevo: incompatible aunque «todos lo envían»; los mensajes antiguos en cola no lo traen.
- proto3: tras el parseo no se distingue «no enviado» de «enviado con el default»; si importa, presencia explícita.

## Verificación
- `old-reader-new-data`: muestra de v(N+1) con campos extra y enum nuevo al lector v(N); no lanza y los conocidos conservan su valor.
- `new-reader-old-data`: muestras congeladas de v(N) al lector v(N+1); afirma los defaults.
- `unknown-enum`: valor de enum inexistente → resultado `unknown`.
- `roundtrip-keeps-unknown`: lee, modifica un campo, escribe; afirma que los campos desconocidos siguen presentes.
- Mutante: quita `raw` del ejemplo; `roundtrip-keeps-unknown` falla.

## Versiones
Independiente de la versión de Node (`JSON.parse`, RFC 8259); ejemplos ejecutados en Node v26.13.0. protobuf.dev: agregar campos y valores de enum es seguro en binario. proto3 usa enums abiertos: el valor desconocido queda en el campo como entero (C++, Go; Java lo muestra como `UNRECOGNIZED` y deja el entero en otro método). proto2 usa enums cerrados: el valor va a los campos desconocidos y el getter da el default; varía por lenguaje. Al borrar un campo, reserva número y nombre (`reserved`).
