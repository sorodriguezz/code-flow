---
id: typescript-async
title: Código asíncrono en TypeScript y Node
description: Toda promesa tiene un dueño que la espera. Promise.all para trabajo independiente, cancelación y timeouts explícitos, y nada que bloquee el event loop.
applies: [typescript, javascript]
files: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs"]
origin: hdp
domain: languages.typescript
rules:
  - id: "HDP-TSASYNC-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Espera con await o retorna cada promesa, o encadena su manejo de errores; no dejes promesas sueltas cuyo rechazo nadie observa."
    rationale: "Una promesa sin dueño pierde su rechazo: nadie lo maneja y deja el estado a medias. Desde Node 15 un rechazo no manejado termina el proceso por defecto (modo throw); en navegadores solo genera un evento."
    applies: { any: ["stack:typescript", "stack:javascript"] }
    exceptions:
      - { id: "deliberate-background-task", when: "se lanza a propósito una tarea de segundo plano sin esperarla (void)", requires: "que la propia tarea capture y registre sus errores" }
    verification: { mode: "static", verifiers: ["diagnostic:@typescript-eslint/no-floating-promises", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://typescript-eslint.io/rules/no-floating-promises/", title: "typescript-eslint: no-floating-promises", kind: "official", claim: "Una promesa flotante puede causar operaciones mal secuenciadas y rechazos ignorados.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://nodejs.org/api/cli.html#--unhandled-rejectionsmode", title: "Node.js CLI: --unhandled-rejections", kind: "official", claim: "Desde Node 15 el modo por defecto es throw: un rechazo sin manejar se eleva como excepción no capturada.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí typescript-eslint y la doc CLI de Node; comprobado con Node 26.13: Promise.reject sin manejar termina con exit=1 y con --unhandled-rejections=warn solo avisa. Rationale concretado (Node 15+, antes decía según la versión). Añadí excepción para tareas de fondo deliberadas con su propio catch. no-floating-promises exige type info e ignora void por defecto: demuestra aciertos, no ausencia." }
  - id: "HDP-TSASYNC-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No uses forEach con callback async esperando que se espere: forEach ignora las promesas devueltas. Usa for...of con await o Promise.all sobre map."
    rationale: "forEach descarta el valor que retorna el callback: las promesas quedan sueltas, el código siguiente corre antes de que terminen y sus fallos se pierden."
    applies: { any: ["stack:typescript", "stack:javascript"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/forEach", title: "MDN: Array.prototype.forEach()", kind: "official", claim: "forEach no espera las promesas que devuelve el callback.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "MDN confirma que forEach espera una función síncrona y no espera promesas; comprobado con Node 26.13: tras forEach(async) la suma sigue en 0. Quité no-floating-promises: el callback async no es una sentencia de expresión, esa regla no lo marca (lo cubre no-misused-promises, que no está en el contrato). Queda revisión contextual y modo contextual." }
  - id: "HDP-TSASYNC-003"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No bloquees el event loop en el camino de una petición con trabajo síncrono pesado (CPU, archivos síncronos, regex catastrófica); muévelo fuera del camino o usa la API async."
    rationale: "Node ejecuta el JavaScript en un solo hilo: una operación síncrona larga demora todas las demás peticiones de ese proceso."
    applies: { all: ["stack:typescript"], any: ["operation:async-blocking", "operation:http-handler"] }
    exceptions:
      - { id: "startup-cli-or-worker", when: "el código corre en el arranque, en un script o CLI, o en un worker thread sin peticiones concurrentes", requires: "que no comparta el hilo con el atendimiento de peticiones" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop", title: "Node.js: Don't Block the Event Loop", kind: "official", claim: "Un hilo del event loop bloqueado por trabajo largo impide atender al resto de los clientes.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "La guía oficial de Node confirma: un hilo bloqueado no atiende a otros clientes, ReDoS y fs síncrono no son para servidores. Añadí excepción para arranque, CLI y workers: ahí bloquear no daña a nadie. Limitación: applies exige stack:typescript, así que no cubre proyectos JS puros; la gramática no permite combinar ts-o-js con operación." }
  - id: "HDP-TSASYNC-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Ejecuta con Promise.all las tareas independientes y usa allSettled si una falla no debe esconder las otras; limita la concurrencia de un fan-out sobre una lista de tamaño desconocido."
    rationale: "await en serie suma las latencias; Promise.all rechaza con la primera falla sin cancelar el resto, y un fan-out sin límite puede saturar al servicio llamado."
    applies: { any: ["stack:typescript", "stack:javascript"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/all", title: "MDN: Promise.all()", kind: "official", claim: "Promise.all rechaza de inmediato con la primera falla y rechazar no cancela las demás operaciones en curso.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "MDN: Promise.all rechaza con la primera falla y no cancela el resto (leído); allSettled espera todas. Es recomendación razonable de rendimiento y robustez; SHOULD recommendation está bien." }
  - id: "HDP-TSASYNC-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Pasa un AbortSignal por las operaciones largas o cancelables y libera lo adquirido (conexiones, timers, listeners) en finally."
    rationale: "Sin señal de cancelación el trabajo sigue corriendo cuando el resultado ya no interesa, y sin finally un fallo deja recursos retenidos."
    applies: { any: ["stack:typescript", "stack:javascript"] }
    related: ["HDP-ERR-004"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://developer.mozilla.org/en-US/docs/Web/API/AbortSignal", title: "MDN: AbortSignal", kind: "official", claim: "AbortSignal permite comunicar la cancelación de una operación asíncrona.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "MDN confirma que AbortSignal permite comunicarse con una operación asíncrona y abortarla. Convención SHOULD proporcionada; la parte de liberar en finally coincide con HDP-ERR-004 (relacionada)." }
  - id: "HDP-TSASYNC-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Haz explícito el timeout de toda llamada que espera a un tercero y limpia el timer (clearTimeout) cuando el trabajo termina antes."
    rationale: "Sin timeout una dependencia lenta retiene la petición indefinidamente; un timer sin limpiar mantiene vivo el proceso y dispara efectos tardíos."
    applies: { all: ["stack:typescript"], any: ["operation:outbound-http", "operation:async-blocking"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Las esperas a terceros llevan un límite de tiempo explícito y liberable.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: toda espera a un tercero lleva timeout explícito y se limpia. SHOULD convention proporcionado. Alternativa moderna AbortSignal.timeout() cumple la regla; no hizo falta tocar el texto." }
  - id: "HDP-TSASYNC-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No captures un error solo para registrarlo y seguir con un estado que ahora es incorrecto; relanza, traduce o devuelve un resultado que represente la falla."
    rationale: "Registrar y continuar convierte una falla visible en datos corruptos o estados a medias que se descubren lejos de su causa."
    applies: { all: ["stack:typescript"], any: ["operation:error-handling"] }
    related: ["HDP-ERR-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un error capturado se maneja o se propaga; registrarlo no lo resuelve.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow. Quité structural:empty-catch: detecta catch vacío (silenciar), no el patrón de esta regla (registrar y seguir con estado incorrecto). Añadí relación con HDP-ERR-001, que ya prohíbe ocultar la causa; esta regla es la variante de registrar y continuar." }
---
# Código asíncrono en TypeScript y Node

Propósito: cada operación asíncrona necesita un dueño que observe sus fallos. En Node, un rechazo no manejado puede terminar el proceso según la versión y su política. Un event loop bloqueado demora todo el trabajo de ese hilo.

## Contexto

JavaScript corre en un solo hilo. Un cálculo síncrono largo, una lectura de archivo síncrona
en un handler o una expresión regular catastrófica bloquean todas las demás peticiones. Una
promesa que no se espera ni se retorna queda suelta: su rechazo no lo maneja quien la llamó.
`Promise.all` rechaza con la primera falla y deja las demás corriendo; `Promise.allSettled`
espera a todas.

## Haz

- Espera (`await`) o retorna cada promesa.
- Ejecuta juntas las tareas independientes con `Promise.all`; usa `allSettled` cuando una
  falla no debe esconder las otras. Limita la concurrencia de un fan-out sobre una lista de
  tamaño desconocido.
- Pasa un `AbortSignal` por las operaciones largas y libera lo adquirido en `finally`.
- Saca del camino de la petición el trabajo pesado de CPU o de archivos síncronos.
- Haz explícitos los timeouts, y limpia el timer cuando el trabajo termina antes.

## No hagas

- Mezclar callbacks y promesas en un mismo flujo, ni envolver en `new Promise` una función que ya es async.
- Usar `await` dentro de un loop cuando las iteraciones son independientes, ni `forEach` con
  callback async: no espera.
- Capturar un error solo para registrarlo y seguir con un estado que ahora está mal.

## Verifica

Un test del camino de falla: la llamada rechazada, el timeout, la cancelación. Comprueba que
no queda nada corriendo, con timers falsos donde importa el tiempo.
