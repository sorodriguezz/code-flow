---
id: rust-tokio-blocking
title: Tiempo de espera y cierre de tareas bloqueantes en Tokio
description: Aísla I/O bloqueante, limita concurrencia y diseña el cierre de la tarea ya iniciada.
applies: [rust, tokio]
files: ["*.rs"]
origin: codeflow
unit:
  domain: languages.rust.tokio
  version: "1.1.0"
  signals:
    - [tokio, spawn_blocking, rust]
    - [bloqueante, blocking, spawn_blocking, cancelacion, shutdown, "runtime hangs on shutdown", "std::fs in async fn", "executor starved", "Runtime drop blocks", "timeout does not cancel", "el runtime no termina al cerrar", "tareas async se atascan", "std::fs dentro de async", "timeout no cancela la tarea", "Mutex de std a través de un await", "heavy synchronous computation", "async tasks stall"]
  packages:
    - name: tokio
      version: ">=1.0.0, <2.0.0"
  invariant: Coloca trabajo síncrono en spawn_blocking y acótalo si puede saturar el pool. Un abort o timeout del JoinHandle no detiene una clausura bloqueante ya iniciada. Diseña el fin de esa clausura con una señal cooperativa o un límite real de la operación subyacente. Conserva el permiso de concurrencia hasta que termine.
  related: [error-handling]
  verification: [blocking-bounded-concurrency, blocking-cooperative-shutdown]
  sources: ["https://docs.rs/tokio/1.54.1/tokio/task/fn.spawn_blocking.html", "https://docs.rs/tokio/1.54.1/tokio/runtime/struct.Builder.html", "https://docs.rs/tokio/1.54.1/tokio/runtime/struct.Runtime.html", "https://docs.rs/tokio/1.54.1/tokio/sync/struct.Mutex.html", "https://docs.rs/tokio/1.54.1/tokio/sync/struct.Semaphore.html"]
  reviewed_at: "2026-12-08"
rules:
  - id: "HDP-TOKIO-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No ejecutes I/O bloqueante ni cómputo síncrono prolongado directamente en una tarea async del runtime de Tokio: usa la API async equivalente o spawn_blocking."
    rationale: "Una tarea que bloquea no cede el hilo del runtime: las demás tareas de ese hilo se detienen hasta que termina."
    applies: { all: ["stack:rust", "package:tokio@>=1.0.0, <2.0.0"], any: ["operation:async-blocking", "signals"] }
    verification: { mode: "static", verifiers: ["structural:rust-blocking-in-async", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.rs/tokio/1.54.1/tokio/task/fn.spawn_blocking.html", title: "tokio::task::spawn_blocking", kind: "official", claim: "Bloquear dentro de un future sin ceder es problemático; el trabajo bloqueante va a spawn_blocking.", status: "verified", reviewed_at: "2026-12-08", version: "1.54.1" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí la doc de spawn_blocking de Tokio 1.54.1 (existe): bloquear o computar mucho sin ceder en un future es problemático y se mueve a spawn_blocking. Invariante correcta. El detector estructural marca llamadas bloqueantes por línea sin saber si están en async fn: es una pista, no demostración. No hay afirmaciones sobre block_in_place." }
  - id: "HDP-TOKIO-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No cuentes con abortar el JoinHandle ni con un timeout para detener una clausura de spawn_blocking ya iniciada: diseña su fin con una señal cooperativa o un límite de la operación subyacente."
    rationale: "Las tareas de spawn_blocking no se pueden abortar una vez iniciadas; cancelar la espera libera al caller pero la clausura sigue usando sus recursos."
    applies: { all: ["stack:rust", "package:tokio@>=1.0.0, <2.0.0"], any: ["operation:async-blocking", "signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.rs/tokio/1.54.1/tokio/task/fn.spawn_blocking.html", title: "tokio::task::spawn_blocking", kind: "official", claim: "Las tareas creadas con spawn_blocking no se pueden abortar porque no son async.", status: "verified", reviewed_at: "2026-12-08", version: "1.54.1" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc 1.54.1 leída: las tareas de spawn_blocking no se pueden abortar porque no son async; abort solo evita el arranque si aún no empezó; el apagado del runtime espera indefinidamente a las ya iniciadas (shutdown_timeout deja de esperar sin cancelar). Coincide con el cuerpo." }
  - id: "HDP-TOKIO-003"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No mantengas un guard de std::sync::Mutex o RwLock a través de un .await: suéltalo antes o usa tokio::sync::Mutex si tiene que cruzarlo."
    rationale: "El guard de std bloquea el hilo y no está pensado para cruzar un punto de suspensión: puede bloquear el runtime o causar un deadlock."
    applies: { all: ["stack:rust", "package:tokio@>=1.0.0, <2.0.0"], any: ["operation:async-blocking", "signals"] }
    supersedes: ["HDP-RUST-006"]
    verification: { mode: "static", verifiers: ["diagnostic:clippy::await_holding_lock", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.rs/tokio/1.54.1/tokio/sync/struct.Mutex.html", title: "tokio::sync::Mutex", kind: "official", claim: "Explica cuándo usar el Mutex de std o el de Tokio; el de Tokio está pensado para mantenerse a través de .await.", status: "verified", reviewed_at: "2026-12-08", version: "1.54.1" }
      - { url: "https://rust-lang.github.io/rust-clippy/master/index.html#await_holding_lock", title: "Clippy: await_holding_lock", kind: "official", claim: "Señala un await mientras se mantiene un MutexGuard que no es consciente de async.", status: "verified", reviewed_at: "2026-12-08" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Doc de tokio::sync::Mutex (leída): mantener un guard std a través de .await casi nunca da código correcto y puede causar deadlocks; el Mutex de Tokio sirve para eso, pero el de std se prefiere cuando no cruza un await. Clippy await_holding_lock confirmado. Es la versión específica de HDP-RUST-006: ahora la sustituye cuando ambas aplican, para no duplicar." }
  - id: "HDP-TOKIO-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Acota con un Semaphore el trabajo de spawn_blocking que puede saturar el pool y conserva el permiso hasta que la clausura termine."
    rationale: "El pool bloqueante crece hasta su máximo y su cola no aplica contrapresión; el permiso que se suelta antes deja pasar más trabajo del que corre."
    applies: { all: ["stack:rust", "package:tokio@>=1.0.0, <2.0.0"], any: ["operation:async-blocking", "signals"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.rs/tokio/1.54.1/tokio/sync/struct.Semaphore.html", title: "tokio::sync::Semaphore", kind: "official", claim: "Un semáforo limita cuántos llamadores concurrentes acceden a un recurso.", status: "verified", reviewed_at: "2026-12-08", version: "1.54.1" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Doc 1.54.1 leída: el pool bloqueante tiene límite muy grande por defecto (512 según Builder, leído) y encola lo que lo excede; Semaphore limita el acceso concurrente. La conclusión de contrapresión es inferencia razonable respaldada por el experimento del cuerpo. SHOULD recommendation correcto." }
---
# Tiempo de espera y cierre de tareas bloqueantes en Tokio

## Problema
`spawn_blocking` corre una clausura síncrona en un hilo del pool bloqueante. Una vez que arrancó, ni `abort` ni cancelar la espera la detienen (docs de Tokio 1.54.1). El pool admite 512 hilos por defecto y su cola no aplica contrapresión. Cancelar al caller sin más devuelve recursos (un permiso, una conexión) mientras la clausura sigue usándolos.

## Aplica
- Llamada síncrona o cómputo prolongado dentro de un proceso async con Tokio 1.x.
- Diseñar el cierre (timeout del caller, apagado del runtime) de trabajo bloqueante ya iniciado.

## No aplica
- I/O con versión async cancelable: usa el cliente async.
- Cómputo breve y acotado: ejecútalo en línea.
- CPU sostenida y masiva: compara un pool dedicado (p. ej. rayon) con compartir el pool bloqueante.

## Procedimiento
1. Si existe versión async de la operación, úsala; si no, `spawn_blocking`.
2. Limita la concurrencia antes de enviar: `Semaphore` con `acquire_owned().await`.
3. Mueve el permiso dentro de la clausura (`let _permit = permit;`): se libera cuando la clausura termina, no cuando el caller se rinde.
4. Haz la clausura cancelable: pasos pequeños que consultan un `AtomicBool` o un token. Si la llamada es indivisible, usa el límite propio de la operación (timeout del socket o de la consulta) y documenta cuánto puede sobrevivir.
5. Un timeout sobre el `JoinHandle` solo dice hasta cuándo espera el caller; al vencer, activa la señal de parada.
6. Al cerrar el proceso, emite la señal de parada primero. `Runtime::shutdown_timeout` deja de esperar pero no cancela (el trabajo en curso se filtra) y el `Drop` del runtime espera indefinidamente.
7. No sostengas un guard de `std::sync::Mutex` a través de un `.await`; acorta la sección crítica o usa `tokio::sync::Mutex`.

## Invariantes
- Clausuras bloqueantes simultáneas ≤ permisos del semáforo, también después de timeouts del caller.
- El permiso se libera al terminar la clausura, no antes.
- Toda clausura sin cota natural tiene señal de parada o límite propio.
- Ningún guard de `std::sync::Mutex` vive a través de un `.await`.

## Errores frecuentes
- Creer que `handle.abort()` detiene la clausura: «no tendrá ningún efecto» si ya arrancó; solo puede impedir que arranque si aún no lo hizo.
- Tomar el permiso en la función async y no moverlo: si el future se cancela, el permiso vuelve y arranca más trabajo con la clausura anterior viva.
- I/O bloqueante (`std::fs`, DNS) dentro de un worker del runtime: los demás futures de ese worker no avanzan.
- Enviar sin cota: el pool y su cola no aplican contrapresión.
- Confiar en el `Drop` del runtime para cerrar: espera indefinidamente las clausuras ya iniciadas.

## Alternativas y compromisos
- `shutdown_timeout` o `shutdown_background`: no esperan y el trabajo sigue; solo con la señal de parada ya emitida.
- Hilo propio (`std::thread::spawn`) si el trabajo no termina por sí solo: `spawn_blocking` es para trabajo acotado que termina.
- Pool aparte para CPU (rayon): aísla del I/O bloqueante a costa de otra dependencia.
- `max_blocking_threads` bajo acota, pero demasiado bajo puede colgar operaciones que necesitan `spawn_blocking` (docs de `Builder`).

## Ejemplo correcto
```rust
async fn limited(gate: Arc<Semaphore>, stop: Arc<AtomicBool>) -> Result<(), task::JoinError> {
    let permit = gate.acquire_owned().await.expect("the gate is never closed");
    task::spawn_blocking(move || {
        let _permit = permit; // vuelve cuando la clausura termina
        while !stop.load(Ordering::Relaxed) {
            work_step(); // un paso corto; aquí se consulta la señal
        }
    })
    .await
}
// El caller: timeout(Duration::from_millis(100), limited(gate, stop)).await
// Al vencer, stop.store(true, Ordering::Relaxed).
```

## Contraejemplo
```rust
async fn naive(gate: Arc<Semaphore>, stop: Arc<AtomicBool>) -> Result<(), task::JoinError> {
    let _permit = gate.acquire_owned().await.expect("the gate is never closed");
    task::spawn_blocking(move || work(&stop)).await
}
// Con un semáforo de 1 y dos llamadas cuyo caller se rinde a los 100 ms,
// el permiso vuelve al cancelarse el future: pico medido de 2 clausuras a la vez.
// `limited` (arriba) dio pico 1 y 0 permisos libres mientras la clausura vivía.
```

## Casos límite
- Caller cancelado antes de que la clausura arranque: `abort` puede impedir que arranque, sin garantía.
- Señal consultada con poca frecuencia: la clausura sobrevive ese intervalo; mídelo y acótalo.
- Semáforo cerrado: `acquire_owned` devuelve error; trátalo como cierre del servicio, no lo ignores.

## Verificación
- `blocking-bounded-concurrency`: semáforo de 1; dos llamadas cuyo caller se rinde a los 100 ms; afirmar pico de clausuras simultáneas = 1 y permisos libres = 0 mientras vive la clausura.
- `blocking-cooperative-shutdown`: activar la señal; afirmar que la clausura termina y el permiso vuelve (permisos libres = 1).
- `abort` sobre una clausura iniciada: afirmar que `is_finished()` sigue en falso.

## Versiones
Tokio 1.54.1: código fuente leído y ejemplo ejecutado (pico 2 contra pico 1). `max_blocking_threads` por defecto 512 y `thread_keep_alive` de 10 s según la documentación de `Builder`. Versiones 1.x anteriores: no verificadas.
