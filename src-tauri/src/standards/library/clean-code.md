---
id: clean-code
title: Código limpio
description: Código fácil de leer y seguro de modificar. Nombres del dominio, unidades pequeñas y cohesivas, dependencias explícitas y nada de código muerto.
applies: [all]
origin: hdp
---
# Código limpio

Propósito: que quien lea el cambio después lo entienda y pueda modificarlo sin miedo.
Aplícalo al código que tocas. No reformatees ni renombres lo que la tarea no necesita.

## Haz

- Nombra las cosas por lo que significan en el dominio, no por cómo están construidas.
- Mantén cada función en un solo nivel de abstracción. Divídela cuando mezcla la política con el detalle.
- Haz visibles en la firma los efectos secundarios y las dependencias. Nada de estado global oculto.
- Borra el código que el cambio deja inalcanzable. No lo dejes comentado.
- Elimina la duplicación de *conocimiento*: una regla, un lugar. Dos bloques parecidos que codifican reglas distintas no son duplicación.
- Maneja los errores donde haya contexto suficiente para actuar. Nunca te tragues uno en silencio.
- Funciones con más de tres parámetros relacionados: pásalos como un objeto con nombre.

## No hagas

- Dividir una función solo porque es larga, ni agregar una interfaz que nadie más implementa.
- Agregar una capa, factory u opción «por si se necesita después».
- Escribir un comentario que repite el código. Explica el porqué, o una restricción que el código no puede mostrar.
- Mezclar un cambio de comportamiento con limpieza no relacionada en el mismo cambio.
- Números o textos mágicos repetidos: dales nombre en una constante cerca de donde se usan.

## Verifica

- El cambio se lee de arriba hacia abajo sin saltar de un lado a otro para entenderlo.
- Los checks de complejidad y duplicación del proyecto pasan en el código cambiado.
- El comportamiento no cambia donde no debía cambiar: los tests existentes siguen pasando.
