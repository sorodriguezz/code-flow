---
id: error-handling
title: Manejo de errores
description: Fallar de forma explícita y en el lugar correcto. Errores tipados del dominio, sin catch vacíos, mensajes útiles y sin filtrar detalles internos al cliente.
applies: [all]
origin: codeflow
---
# Manejo de errores

Propósito: que un error se vea, se entienda y se maneje donde hay contexto para decidir. Un
error tragado es un dato corrupto más adelante.

## Haz

- Valida la entrada en el borde y rechaza lo inválido con un error claro (qué campo, por qué).
- Usa los errores o excepciones que el proyecto ya define (excepciones HTTP del framework,
  errores de dominio propios). Si falta uno, créalo junto a los existentes.
- Maneja el error donde se puede decidir algo: reintentar, usar un valor por defecto
  documentado o traducirlo a una respuesta. Si no, déjalo subir.
- Conserva la causa al envolver un error (`cause`, `throw new X(..., { cause })`, encadenar la excepción).
- Registra con el logger del proyecto, con contexto (ids, operación), una sola vez por error.
- Libera recursos en `finally`, `using`, `try-with-resources` o equivalente.

## No hagas

- `catch` vacío, o que solo hace log y continúa con un estado que ya está mal.
- Devolver `null` o `-1` para indicar un error cuando el lenguaje tiene excepciones o tipos resultado.
- Exponer stack traces, SQL o detalles internos en la respuesta al cliente.
- Usar excepciones para el flujo normal del programa.
- `console.log`/`print` para errores cuando el proyecto tiene un logger.

## Verifica

- Hay un test para el camino de error: la entrada inválida, la dependencia que falla.
- El mensaje de error dice qué pasó y qué hacer, sin filtrar datos sensibles.
