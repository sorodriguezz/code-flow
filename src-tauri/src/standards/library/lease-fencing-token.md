---
id: lease-fencing-token
title: Leases distribuidos con token de fencing
description: Evita que un dueño de lease vencido pise datos usando un token creciente que el recurso mismo valida.
applies: [all]
files: ["*.ts", "*.js", "*.cjs", "*.py", "*.java", "*.go", "*.rs", "*.sql"]
origin: codeflow
unit:
  domain: distributed-systems.coordination
  version: "1.1.0"
  signals:
    - [lock distribuido, distributed lock, lease, leader election, líder, redlock, mutex distribuido, exclusión mutua, sección crítica, singleton job, cron único, advisory lock]
    - [expira, expired, vencido, TTL, GC pause, pausa de GC, stop-the-world, fencing, fencing token, split brain, doble escritura, clock skew, reloj, check-then-act, "dos workers creen ser líder", "two nodes think they hold the lock", "lock expiró mientras trabajaba", "proceso lento escribe datos viejos", "cron se ejecuta en dos instancias", "líder viejo sigue escribiendo"]
  invariant: Un lease expira, así que el dueño puede seguir creyéndose dueño tras vencer. Cada adquisición incrementa un token de fencing en la misma operación atómica que la concede. Cada escritura al recurso lleva el token y el RECURSO rechaza uno menor al más alto ya visto. Comprobar el lease en el cliente justo antes de escribir no es suficiente. La expiración se mide con una sola fuente de tiempo, no con relojes de clientes (recomendado; con fencing no afecta a la integridad).
  related: [distributed-idempotent-consumer, sql-data-access, node-retry-deadline]
  verification: [stale-token-rejected, token-monotonic, expiry-single-clock, pause-between-check-and-write]
  reference_query: distributed lock lease fencing token
  sources: ["https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", "https://www.postgresql.org/docs/18/explicit-locking.html", "https://www.sqlite.org/lang_returning.html"]
  reviewed_at: "2026-12-09"
rules:
  - id: "HDP-LEASE-001"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Incrementa el token de fencing en la misma sentencia atómica que concede el lease (UPDATE ... SET token=token+1 ... WHERE expires <= ahora RETURNING token); no generes el token aparte de la concesión."
    rationale: "El token debe crecer estrictamente con cada adquisición. Con dos pasos, dos clientes pueden recibir el mismo token y el recurso no podría distinguirlos."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Releído Kleppmann: el token de fencing es un número que aumenta cada vez que un cliente adquiere el lock. Que concesión e incremento vayan en una sola sentencia es razonamiento propio y se comprobó con Node 26.13 + node:sqlite: el UPDATE ... RETURNING da tokens 1 y 2; con lectura y suma en dos pasos dos clientes reciben el mismo token (1, 1)." }
    sources:
      - { url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", title: "How to do distributed locking (Kleppmann)", kind: "literature", claim: "El token de fencing es un número que aumenta cada vez que un cliente adquiere el lock.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-002"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Envía el token en cada escritura al recurso y haz que el propio recurso guarde el más alto visto y rechace uno menor (escritura condicional); ante el rechazo, abandona el trabajo sin reintentar con ese token."
    rationale: "Un dueño con lease vencido puede seguir creyéndose dueño y pisar al nuevo (probado: terminó con el dato obsoleto). Solo el recurso puede cerrar esa ventana."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Releído Kleppmann: el servidor de almacenamiento recuerda el token más alto procesado y rechaza los menores (ejemplo 33 tras 34), y exige que el almacenamiento tome un papel activo. Comprobado con Node 26.13 + node:sqlite: write(tA obsoleto) devuelve false y queda lo de B." }
    sources:
      - { url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", title: "How to do distributed locking (Kleppmann)", kind: "literature", claim: "El servidor de almacenamiento recuerda el token más alto procesado y rechaza peticiones con un token menor, por ejemplo rechaza el 33 tras haber procesado el 34.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-003"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No sustituyas el fencing por una comprobación de expiración del lease en el cliente justo antes de escribir: una pausa puede ocurrir entre la comprobación y la escritura."
    rationale: "Una pausa de GC o de red entre el check y el write deja escribir con el lease ya vencido. La comprobación en el cliente no puede cerrar esa ventana."
    applies: { any: ["signals"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Releído Kleppmann: «no puedes arreglar este problema insertando una comprobación de expiración justo antes de escribir», por la pausa entre comprobación y escritura. Coincide con el enunciado." }
    sources:
      - { url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", title: "How to do distributed locking (Kleppmann)", kind: "literature", claim: "Afirma que el problema no se arregla insertando una comprobación de expiración justo antes de escribir, porque una pausa de GC puede ocurrir entre la comprobación y la escritura.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-004"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Decide la expiración con una sola fuente de tiempo (p. ej. el reloj de la base), tanto al adquirir como al renovar; no uses relojes de clientes."
    rationale: "Con fencing, la seguridad de los datos no depende del reloj: la garantiza el recurso al rechazar tokens viejos. Pero relojes de clientes que saltan hacen que un lease vigente se dé por vencido o uno vencido se conserve, y dos clientes creerán ser dueños: trabajo duplicado, rechazos y pérdida de la exclusión práctica."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Releído Kleppmann: un reloj que salta adelante o atrás hace la expiración mucho más rápida o lenta de lo esperado. Pero su argumento central es que el fencing hace segura la escritura sin depender de los tiempos; el reloj afecta a la exclusión efectiva, no a la integridad de los datos. De MUST/invariant a SHOULD/recommendation." }
    sources:
      - { url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", title: "How to do distributed locking (Kleppmann)", kind: "literature", claim: "Advierte que un reloj que salta hacia adelante o atrás hace que la expiración de una clave sea mucho más rápida o lenta de lo esperado.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-005"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Renueva el lease con holder y token en el WHERE (p. ej. a mitad del ttl); si la renovación falla o el recurso rechaza una escritura, deja de trabajar y no readquieras en silencio."
    rationale: "Si otro cliente ya adquirió, el WHERE falla y seguir trabajando pisaría datos. Parar es la única respuesta segura."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "corrected", note: "Razonamiento: si otro cliente ya adquirió, el WHERE con token falla y seguir trabajando pisaría datos; parar es la respuesta segura. «A mitad del ttl» es una heurística, no norma: pasa a ejemplo. Una renovación exitosa no sustituye al fencing (pausa posterior), por eso se mantiene junto a HDP-LEASE-002. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-LEASE-005), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-006"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No borres ni reinicies la fila del lease: solo actualízala, y libera únicamente si holder y token coinciden."
    rationale: "Si la fila se borra, el token vuelve a 0 y rompe la monotonía: un token obsoleto podría superar al máximo visto."
    applies: { any: ["signals", "operation:sql"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Comprobado con Node 26.13 + node:sqlite: tras tokens 1, 2 y 3 y borrar la fila, el nuevo dueño recibe token 1 y el recurso (máximo 3) lo rechaza, mientras el dueño obsoleto con token 3 sí escribe. Rompe la monotonía exigida por Kleppmann. Solo vale si el token vive en la fila del lease. Reproducido por la prueba standards::tests::reproduced_musts (caso HDP-LEASE-006), que corre en cada cargo test." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy", reviewed_at: "2026-12-09" }
  - id: "HDP-LEASE-007"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "Si el doble trabajo no es inocuo, no uses un lease para fingir exclusión sobre un recurso que no puede validar tokens (API de terceros sin escritura condicional): el fencing no es posible y la exclusión sería falsa."
    rationale: "Sin que el recurso rechace tokens viejos, el lease solo es una optimización y no protege los datos. Fingir exclusión da una falsa seguridad."
    applies: { any: ["signals"] }
    exceptions:
      - { id: "doble-trabajo-inocuo", when: "el lease es solo una optimización de eficiencia y que dos actores trabajen a la vez es inocuo", requires: "declarar que el lease no garantiza exclusión" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Releído Kleppmann: eficiencia frente a corrección; para corrección exige fencing en todos los accesos, y eso requiere que el recurso compruebe tokens. El artículo no trata el caso de un recurso que no puede hacerlo: es la consecuencia lógica. El enunciado prohibía todo lease sin fencing y chocaba con No aplica (doble trabajo inocuo): acotado y con excepción." }
    sources:
      - { url: "https://martin.kleppmann.com/2016/02/08/how-to-do-distributed-locking.html", title: "How to do distributed locking (Kleppmann)", kind: "literature", claim: "Distingue locks por eficiencia (evitar repetir trabajo; basta una instancia simple) de locks por corrección (evitar corrupción o pérdida de datos), para los que exige tokens de fencing en todos los accesos, y el fencing requiere que el almacenamiento compruebe los tokens.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Convención de ingeniería de CodeFlow derivada del estándar.", status: "policy" }
---
# Leases distribuidos con token de fencing

## Problema
Un cliente adquiere un lease, se pausa (Kleppmann cita pausas stop-the-world de GC que han durado minutos), el lease vence, otro cliente lo adquiere, y el primero despierta creyendo que sigue siendo dueño y escribe. Kleppmann es explícito: no se arregla insertando una comprobación de expiración justo antes de escribir, porque la pausa puede ocurrir entre la última comprobación y la escritura.

## Aplica
- Un recurso (fila, archivo, API) debe ser modificado por un solo actor a la vez y el lease puede vencer mientras se trabaja.
- Jobs únicos, líder de un grupo, migraciones, procesamiento exclusivo por partición.

## No aplica
- Si el recurso vive en la misma base y transacción: `pg_advisory_xact_lock` o un lock de fila bastan; los locks de transacción se liberan al terminar la transacción y no hay lease que expire.
- Si el lock es solo una optimización de eficiencia y un doble trabajo es inocuo.
- Si el recurso no puede validar tokens (API de terceros sin escritura condicional): el fencing no es posible; no finjas exclusión con un lease.

## Procedimiento
1. Tabla `lease(name PRIMARY KEY, holder, token, expires)`.
2. Adquirir, una sentencia atómica con el reloj de la base: `UPDATE lease SET holder=?, token=token+1, expires=<ahora>+ttl WHERE name=? AND expires <= <ahora> RETURNING token`. Sin fila devuelta, no se obtuvo.
3. Guarda el token y úsalo en cada escritura; no vuelvas a leerlo.
4. El recurso almacena el token más alto visto. Escritura condicional: `UPDATE doc SET body=?, token=? WHERE id=? AND token <= ?` con el token del cliente. `changes = 0` significa rechazo: abandona el trabajo sin reintentar con ese token.
5. Renueva el lease con `token` y `holder` en el WHERE a mitad del ttl; si no se renueva, deja de trabajar.
6. Libera al terminar solo si `holder` y `token` coinciden.
7. Para efectos de varios pasos, lleva el token en cada paso o haz el efecto de un único write condicional.

## Invariantes
- El token es estrictamente creciente por cada adquisición exitosa.
- Concesión e incremento ocurren en una sola sentencia atómica.
- El recurso, no el cliente, rechaza tokens menores al máximo visto.
- Una escritura con token obsoleto no cambia el recurso.
- La expiración se decide con una sola fuente de tiempo.

## Errores frecuentes
- Comprobar `Date.now() < expiresAt` antes del write (ver Contraejemplo).
- Calcular `expires` con el reloj del cliente: Kleppmann advierte que el reloj puede saltar adelante o atrás por minutos.
- Token generado aparte de la concesión (dos pasos): dos clientes pueden recibir el mismo.
- Validar el token solo en el servicio que concede el lease y no en el recurso.
- Un lease de sesión de base (`pg_advisory_lock`) para algo que debe sobrevivir a pausas: se sostiene hasta liberar o terminar la sesión, no expira ni da token.

## Alternativas y compromisos
- Lock de transacción (`pg_advisory_xact_lock`): correcto y simple si todo ocurre dentro de una transacción de esa base; no sirve para trabajo largo fuera de ella.
- Lease sin fencing: aceptable solo si el doble trabajo es inocuo; rápido y simple, pero inseguro para datos.
- Servicio de coordinación aparte: puede ser la fuente del token, a costa de operar otro sistema; sus garantías concretas no se verificaron aquí, ni la descripción de «sequencers» del artículo de Chubby (OSDI 2006): su PDF no se pudo leer.
- Escritura condicional del recurso (versión o ETag): equivalente si el recurso la soporta; mismo requisito de que valide él.

## Ejemplo correcto
```js
db.exec("CREATE TABLE lease(name TEXT PRIMARY KEY, holder TEXT, token INT, expires INT); INSERT INTO lease VALUES('job', NULL, 0, 0)");
const acquire = (who, ttl, now) => db.prepare(          // reloj único; token sube en la misma sentencia
  `UPDATE lease SET holder=?, token=token+1, expires=? WHERE name='job' AND expires <= ? RETURNING token`
).get(who, now + ttl, now)?.token;
const write = (token, body) => db.prepare(              // el RECURSO rechaza tokens menores al ya visto
  `UPDATE doc SET body=?, token=? WHERE id='d' AND token <= ?`).run(body, token, token).changes === 1;
const tA = acquire('A', 10, 100);   // token 1 (vence en 110); A se pausa más de 10 s
const tB = acquire('B', 10, 120);   // token 2
write(tB, 'de B');                   // true
write(tA, 'de A obsoleto');          // false: rechazado por el recurso
```

## Contraejemplo
```js
async function clientA() {
  if (Date.now() < lease.expiresAt) {          // "sigo siendo el dueño"
    await sleep(100);                          // pausa de GC / red lenta entre el check y el write
    doc.body = 'de A';                         // escribe con el lease ya vencido
  }
}
// B toma el lease vencido y escribe 'de B' durante la pausa
```
Rompe «solo el dueño vigente escribe»: terminó con `'de A'`, pisando a B (probado). La comprobación del cliente no puede cerrar la ventana.

## Casos límite
- Pausa justo después de la comprobación y antes del write: solo el rechazo del recurso la cubre.
- Reloj del cliente adelantado: si decide expiración, puede considerar vencido un lease vigente; en PostgreSQL usa el reloj de la base (`now()`), y en cualquier motor una sola fuente de tiempo para adquirir y renovar.
- Token igual en reintento del mismo dueño: `token <= ?` lo permite; el estrictamente menor se rechaza.
- Renovación tardía de A cuando B ya adquirió: el WHERE con `token` falla; A debe parar, no readquirir en silencio.
- Reinicio de la tabla de leases: el token vuelve a 0 y rompe el invariante; nunca borres la fila del lease, solo cámbiala.

## Verificación
- `stale-token-rejected`: A (token 1) se pausa, B (token 2) escribe, A escribe; el recurso mantiene lo de B.
- `token-monotonic`: N adquisiciones sucesivas dan tokens estrictamente crecientes.
- `expiry-single-clock`: con relojes de cliente desfasados, la decisión de expiración sigue la fuente única.
- `pause-between-check-and-write`: inyecta una pausa entre la comprobación y la escritura; el resultado sigue correcto.

## Versiones
`RETURNING` en `UPDATE` requiere SQLite ≥ 3.35.0 (2021-03-12; probado en el SQLite de Node 26.13). No se verificó la sintaxis equivalente en otros motores. Los locks de transacción y de sesión descritos se leyeron en el manual de PostgreSQL 18. El argumento de fencing no depende de versión.
