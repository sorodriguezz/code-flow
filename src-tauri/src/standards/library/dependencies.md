---
id: dependencies
title: Agregar dependencias con criterio
description: Primero lo que ya existe en el proyecto o en la librería estándar. Si hace falta un paquete nuevo, mantenido, compatible, sin vulnerabilidades y con el lockfile actualizado.
applies: [all]
origin: codeflow
---
# Agregar dependencias con criterio

Propósito: cada dependencia es código de otro que se mantiene para siempre. Agregarla debe
ser una decisión, no un atajo.

## Haz

- Busca primero si el proyecto ya resuelve eso: otra dependencia instalada, un helper
  compartido, la librería estándar.
- Si de verdad hace falta una nueva: que esté mantenida, que sea compatible con las versiones
  del proyecto y que no tenga vulnerabilidades conocidas.
- Instálala con el gestor del proyecto (pnpm, npm, yarn, maven, gradle, pip/poetry/uv) y deja
  el lockfile actualizado en el mismo cambio.
- Fija la versión con el mismo estilo de rangos que usa el proyecto.
- Menciona en tu respuesta qué agregaste y por qué.

## No hagas

- Agregar un paquete para algo de pocas líneas.
- Agregar una segunda librería para lo mismo que ya hace otra (dos clientes HTTP, dos de fechas).
- Subir de versión mayor una dependencia existente sin que te lo pidan.
- Usar la versión «latest» sin revisar compatibilidad.

## Verifica

- El lockfile cambió junto con el manifiesto, y solo en lo necesario.
- El build y los tests pasan con la dependencia nueva.
