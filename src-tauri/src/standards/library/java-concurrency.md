---
id: java-concurrency
title: Concurrencia en Java
description: Decidir quién es dueño de cada estado mutable. Visibilidad y atomicidad del modelo de memoria, executors acotados, interrupción y virtual threads.
applies: [java, kotlin]
files: ["*.java", "*.kt"]
origin: hdp
---
# Concurrencia en Java

Propósito: código correcto en un hilo no dice nada sobre dos. Decide quién es dueño de cada
estado mutable antes de cambiar cómo se usa.

## Contexto

El modelo de memoria no promete que una escritura de un hilo se vea en otro sin una relación
happens-before: escritura `volatile` y lectura posterior, liberar y tomar el mismo monitor,
`Thread.start`/`join`, o el fin del constructor para campos `final`. `volatile` da
visibilidad, no atomicidad: `count++` sobre un volatile pierde actualizaciones. Un objeto
retenido por un campo estático, una caché sin expulsión o un listener nunca removido es una
fuga de memoria en la JVM.

## Haz

- Lista el estado mutable compartido y, para cada uno, la regla que lo protege: confinado a
  un hilo, inmutable, protegido por un lock con nombre, o en una estructura concurrente.
- Trata check-then-act y read-modify-write como un solo paso: `computeIfAbsent`,
  `compareAndSet`, o un lock que cubra ambos.
- Publica objetos de forma segura: campos `final`, o referencia `volatile`/con lock.
- Cada executor con cola acotada, nombre y cierre. Propaga la interrupción: restaura el flag
  o relanza; nunca te tragues `InterruptedException`.
- Virtual threads para I/O bloqueante solo si la versión de Java lo permite, sin bloquear
  dentro de `synchronized`.

## No hagas

- Arreglar una carrera con `Thread.sleep`, un reintento o un `synchronized` más amplio que no puedes justificar.
- Tomar dos locks en distinto orden en distintos lugares.
- Compartir `SimpleDateFormat`, un `EntityManager` u otro objeto no thread-safe.

## Verifica

Reproduce con un test que arranque las operaciones en competencia a la vez (latch, muchas
iteraciones) y compruebe un invariante.
