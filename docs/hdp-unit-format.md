# Formato de unidad HDP v2

Una unidad es un estándar Markdown de `src-tauri/src/standards/library/` con el bloque `unit:` ya existente (no hay campos nuevos: el parser rechaza los desconocidos). Lo que cambia es el **cuerpo**: secciones con nombre fijo, agrupadas en cuatro niveles. El selector entrega por nivel (brazos C–F del experimento), así que cada sección debe valer por sí misma.

| Nivel | Secciones (`## …`) | Qué responde |
| --- | --- | --- |
| Declarativo | `Problema`, `Aplica`, `No aplica` | ¿Qué es y cuándo corresponde? |
| Procedimental | `Procedimiento`, `Alternativas y compromisos`, `Ejemplo correcto` | ¿Cómo se resuelve y a qué costo? |
| Diagnóstico | `Errores frecuentes`, `Contraejemplo`, `Casos límite` | ¿Cómo falla y dónde se rompe? |
| Verificable | `Invariantes`, `Verificación` | ¿Cómo compruebo que la solución es correcta? |
| (no se entrega por defecto) | `Versiones` | Compatibilidad tecnológica y versiones |

## Reglas de redacción

- Accionable o no entra. Prohibido repetir SOLID, Clean Code o «maneja los errores» sin decir **qué** llamada, **qué** orden, **qué** condición. Una frase que sirve igual para cualquier problema se borra.
- `Procedimiento`: pasos numerados, en el orden en que se ejecutan, con las llamadas o sentencias reales de la tecnología.
- `Ejemplo correcto` y `Contraejemplo`: mínimos (≤ 25 líneas cada uno), ejecutables en la tecnología de la unidad. El contraejemplo es el error plausible que escribiría un desarrollador competente, y dice **qué invariante rompe**.
- `Invariantes`: lista de afirmaciones comprobables («ack solo con la transacción cerrada»), no consejos.
- `Verificación`: qué prueba escribir (entrada, fallo inyectado, afirmación). Debe poder convertirse en una prueba automática.
- `No aplica`: cuándo NO usarla (incluye cuándo es sobreingeniería). `Alternativas y compromisos`: al menos una alternativa con su costo.
- `Versiones`: versión mínima/máxima donde la afirmación es cierta (runtime, motor, librería) y qué cambia fuera de ese rango. Si es independiente de la versión, dilo y di por qué.
- Cada afirmación no obvia sale de una fuente **primaria** (documentación oficial, RFC, especificación, manual del motor, paper). Solo URLs que abriste y cuyo contenido respalda lo escrito; ante la duda, no la cites ni afirmes lo que depende de ella.
- Cuerpo ≤ 6.500 caracteres. `unit.invariant` ≤ 640 caracteres y resume lo esencial (se entrega siempre).
- `signals`: grupos Y, términos O. Cada grupo debe coincidir con la petición. Escribe términos que un desarrollador pondría en una tarea (inglés y español), lo bastante específicos para no activarse en tareas ajenas. Un grupo con solo palabras genéricas («function», «error», «test») no discrimina.
- `unit.verification`: ids cortos de las comprobaciones que describe la sección `Verificación`.

## Plantilla

```markdown
---
id: <kebab-case, igual al nombre del archivo>
title: <título corto>
description: <una frase: qué problema resuelve>
applies: [typescript, javascript]   # o [all]
files: ["*.ts", "*.js", "*.cjs"]
origin: codeflow
unit:
  domain: <area.subarea>
  version: "1.0.0"
  signals:
    - [<sinónimos del contexto>]
    - [<sinónimos del problema>]
  invariant: <≤640 caracteres, afirmaciones comprobables>
  related: [<ids>]
  verification: [<ids-de-comprobaciones>]
  sources: ["https://…"]
  reviewed_at: "2026-12-08"
---
# <título>

## Problema
## Aplica
## No aplica
## Procedimiento
## Invariantes
## Errores frecuentes
## Alternativas y compromisos
## Ejemplo correcto
## Contraejemplo
## Casos límite
## Verificación
## Versiones
```

Validar: `node src-tauri/src/standards/validate-units.mjs [id …]`.
