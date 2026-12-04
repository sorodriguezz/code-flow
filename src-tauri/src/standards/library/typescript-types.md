---
id: typescript-types
title: Tipos en TypeScript
description: Los tipos describen datos, no los hacen verdad. Uniones discriminadas, validación con esquema en los bordes, narrowing en vez de as y nada de any.
applies: [typescript]
files: ["*.ts", "*.tsx", "*.mts", "*.cts"]
origin: hdp
---
# Tipos en TypeScript

Propósito: los tipos solo se comprueban dentro del programa. Describen los datos; no hacen
verdaderos los datos que vienen de afuera.

## Haz

- Modela alternativas como unión discriminada y maneja cada caso; agrega un chequeo de
  exhaustividad (`const _never: never = value`) para que un caso nuevo no compile donde no se maneja.
- Valida en el borde (HTTP, archivo, variables de entorno, fila de base de datos) con un
  esquema en tiempo de ejecución (Zod, class-validator, el que use el proyecto) y deriva el
  tipo estático de él. Adentro, confía en el tipo.
- Acota con flujo de control (`in`, `typeof`, un type guard) en vez de afirmar.
- Prefiere `unknown` a `any` para lo que no has revisado. Mantén `strict`.
- Usa `satisfies` para comprobar un valor contra un tipo sin perder su tipo literal.
- Marca la identidad cuando importa (un id que no debe mezclarse con otro): los tipos son
  compatibles por forma, no por nombre.
- Sigue el sistema de módulos del proyecto: extensiones en imports, `import type`, y nada de
  sintaxis que el runtime no pueda borrar cuando el código corre sin build (`enum`,
  `namespace`, parameter properties).

## No hagas

- Silenciar un error con `as`, `!` o `@ts-ignore` para que compile.
- Ensanchar un tipo a `string` o `any` porque quien llama pasa otra cosa: corrige a quien
  llama o modela la diferencia.
- Duplicar a mano un tipo que se puede inferir del valor o del esquema.

## Verifica

El type checker pasa sin supresiones nuevas, y un test le pasa al borde un valor inválido y
ve que se rechaza.
