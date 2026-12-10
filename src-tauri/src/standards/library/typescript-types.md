---
id: typescript-types
title: Tipos en TypeScript
description: Los tipos describen datos, no los hacen verdad. Uniones discriminadas, validación con esquema en los bordes, narrowing en vez de as y nada de any.
applies: [typescript]
files: ["*.ts", "*.tsx", "*.mts", "*.cts"]
origin: hdp
domain: languages.typescript
rules:
  - id: "HDP-TS-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No uses any ni dobles aserciones (as unknown as T) para tapar una incompatibilidad de tipos real: corrige el tipo, usa unknown con narrowing o un genérico."
    rationale: "any desactiva la comprobación de tipos para ese valor y todo lo que toca; la incompatibilidad que tapa reaparece como error en tiempo de ejecución."
    applies: { all: ["stack:typescript"], any: ["file:*.ts", "file:*.tsx", "operation:typescript-types"] }
    exceptions:
      - { id: "untyped-boundary", when: "interoperar con una dependencia sin tipos en el borde", requires: "estrechar el valor a un tipo concreto en ese mismo borde" }
    verification: { mode: "static", verifiers: ["structural:ts-any", "diagnostic:@typescript-eslint/no-explicit-any"], coverage: "partial" }
    sources:
      - { url: "https://www.typescriptlang.org/docs/handbook/2/everyday-types.html", title: "TypeScript Handbook: Everyday Types", kind: "official", claim: "Usar any desactiva toda comprobación de tipos posterior sobre ese valor.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://typescript-eslint.io/rules/no-explicit-any/", title: "typescript-eslint: no-explicit-any", kind: "official", claim: "La regla prohíbe any porque desactiva muchas comprobaciones de tipos.", status: "verified", reviewed_at: "2026-12-08" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Leí el Handbook (any desactiva toda comprobación posterior) y typescript-eslint no-explicit-any (desactiva muchas comprobaciones, último recurso). MUST_NOT convention proporcionada porque lleva excepción de borde sin tipos. ts-any marca cualquier any (puede ser falso positivo legítimo); no-explicit-any no demuestra por la misma razón." }
  - id: "HDP-TS-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Valida en tiempo de ejecución los datos externos (JSON, HTTP, almacenamiento, variables de entorno) antes de tratarlos como un tipo: una anotación o una aserción no valida nada."
    rationale: "El compilador borra los tipos y las aserciones; sin validación en el borde, un dato mal formado circula con un tipo que no es el suyo."
    applies: { all: ["stack:typescript"], any: ["operation:external-input"] }
    exceptions:
      - { id: "trusted-typed-source", when: "el dato lo produce un componente de la misma frontera de confianza que ya lo valida o lo tipa (cliente generado verificado, ORM, esquema compartido)", requires: "que ese componente sea la fuente única del tipo" }
    related: ["HDP-SEC-004"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://www.typescriptlang.org/docs/handbook/2/everyday-types.html", title: "TypeScript Handbook: Everyday Types", kind: "official", claim: "Las aserciones de tipo las elimina el compilador y no tienen comprobación en tiempo de ejecución.", status: "verified", reviewed_at: "2026-12-08" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Handbook (leído): las aserciones se borran y no se comprueban en ejecución. La conclusión (validar en el borde) es invariante para datos no confiables, pero no tiene sentido exigirla a datos de un componente propio ya tipado; añadí esa excepción para no volverla sobreingeniería. Contextual: solo la lectura decide." }
  - id: "HDP-TS-003"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No relajes la configuración del compilador (strict y sus opciones) ni agregues @ts-ignore o @ts-nocheck para que el cambio compile; si una supresión es inevitable, usa @ts-expect-error."
    rationale: "Relajar el compilador o suprimir un error esconde el defecto en vez de corregirlo; @ts-expect-error avisa cuando ya no hace falta."
    applies: { all: ["stack:typescript"] }
    verification: { mode: "static", verifiers: ["structural:ts-suppression", "diagnostic:@typescript-eslint/ban-ts-comment", "check:typecheck"], coverage: "partial" }
    sources:
      - { url: "https://www.typescriptlang.org/tsconfig/#strict", title: "TSConfig Reference: strict", kind: "official", claim: "strict activa la familia de opciones de comprobación estricta.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-3-9.html", title: "TypeScript 3.9 release notes", kind: "official", claim: "@ts-expect-error informa cuando no hay error que suprimir; @ts-ignore no.", status: "verified", reviewed_at: "2026-12-08" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Autoridad invariant a policy: suprimir un error o relajar strict no causa un bug en todo proyecto, es la política de CodeFlow de no esconder el defecto. Fuentes leídas: strict activa la familia estricta; TS 3.9 introdujo @ts-expect-error que avisa si ya no hay error. ban-ts-comment por defecto permite expect-error solo con descripción (no demuestra). Sigue MUST_NOT y obligatoria en perfiles TS." }
  - id: "HDP-TS-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Deriva los tipos de los contratos que ya existen (esquemas, clientes generados, typeof, tipos indexados) en vez de duplicarlos a mano."
    rationale: "Un tipo duplicado deja de coincidir con su fuente en el primer cambio y el compilador ya no lo detecta."
    applies: { all: ["stack:typescript"], any: ["operation:typescript-types"] }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    sources:
      - { url: "https://www.typescriptlang.org/docs/handbook/2/typeof-types.html", title: "TypeScript Handbook: Typeof Type Operator", kind: "official", claim: "typeof en posición de tipo deriva el tipo de un valor.", status: "verified", reviewed_at: "2026-12-08" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Recomendación sólida por primeros principios: un tipo duplicado a mano diverge de su fuente sin que el compilador lo note. La fuente (typeof en posición de tipo) la leí y solo respalda que la técnica existe; la tendencia es argumento propio. Sin verificadores automáticos (modo manual)." }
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
