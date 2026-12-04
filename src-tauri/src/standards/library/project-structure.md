---
id: project-structure
title: Dónde va cada archivo
description: Antes de crear un archivo o carpeta, ubicar dónde vive lo equivalente en este repositorio y seguir esa estructura y esos nombres. Nada de carpetas nuevas por iniciativa propia.
applies: [all]
origin: codeflow
---
# Dónde va cada archivo

Propósito: que el repositorio siga teniendo una sola forma. Un archivo en el lugar equivocado
es deuda aunque el código esté bien: el siguiente lo copia, y la estructura se pierde.

## Antes de crear un archivo

1. Busca el equivalente más cercano que ya existe: otro controlador, otro servicio, otro
   componente, otro test del mismo tipo. La estructura detectada del repositorio (en tus
   instrucciones) dice dónde vive cada tipo de archivo.
2. Créalo al lado de sus pares, con la misma convención de nombre (sufijo, mayúsculas,
   guiones) y la misma forma de exportar.
3. Si el repositorio tiene plantillas (`.vscode/__templates__/`, generadores, `nest g`,
   skills del repo), úsalas en vez de escribir la forma a mano.

## Haz

- Pon el código de una funcionalidad dentro del módulo o feature al que pertenece, no en
  una carpeta genérica.
- Pon los tests donde el proyecto ya los pone: junto al archivo (`*.spec.ts`) o en su
  carpeta de tests con la misma ruta relativa.
- Reutiliza las carpetas compartidas que ya existen (`shared`, `common`, `libs`, `utils`)
  solo para lo que de verdad usan varios módulos.
- Si algo no calza en ninguna parte, pregunta o explícalo en tu respuesta antes de inventar
  un lugar.

## No hagas

- Crear una carpeta de primer nivel nueva (`helpers/`, `new/`, `temp/`, `v2/`) sin que te lo pidan.
- Crear un archivo «genérico» (`utils.ts`, `helpers.py`, `common.java`) para una sola función.
- Duplicar una estructura existente con otro nombre (`service/` al lado de `services/`).
- Dejar archivos de prueba, borradores, scripts sueltos o salidas en la raíz del repositorio.
- Mover o renombrar archivos existentes para «ordenar» si la tarea no lo pide.

## Verifica

- Cada archivo nuevo está en una carpeta donde ya viven archivos del mismo tipo, o la
  respuesta explica por qué no.
- No aparecen carpetas nuevas en la raíz ni archivos sueltos fuera de su módulo.
- `standards_review` no reporta archivos fuera de la estructura.
