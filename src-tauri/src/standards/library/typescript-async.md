---
id: typescript-async
title: Código asíncrono en TypeScript y Node
description: Toda promesa tiene un dueño que la espera. Promise.all para trabajo independiente, cancelación y timeouts explícitos, y nada que bloquee el event loop.
applies: [typescript, javascript]
files: ["*.ts", "*.tsx", "*.js", "*.jsx", "*.mjs", "*.cjs"]
origin: hdp
---
# Código asíncrono en TypeScript y Node

Propósito: en Node una promesa olvidada falla en silencio y un event loop bloqueado detiene
todo. Cada operación asíncrona necesita un dueño que la espere.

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
