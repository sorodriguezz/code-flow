---
id: solid-design
title: Diseño con SOLID, en contexto
description: Que un requisito toque un solo lugar y que el código estable no dependa del volátil. Cada principio SOLID como herramienta, no como regla a cumplir.
applies: [all]
origin: hdp
---
# Diseño con SOLID, en contexto

Propósito: que un cambio de requisito toque un solo lugar, y que el código estable no dependa del código volátil. Cada principio es una herramienta para eso, no una regla que satisfacer.

## Decide

- **Responsabilidad.** Agrupa lo que cambia por la misma razón. Separa lo que cambia por razones distintas o para interesados distintos.
- **Extensión.** Agrega un punto de extensión donde la variación ya existe o es segura. Un caso concreto no justifica una estrategia ni un plugin.
- **Sustitución.** Un subtipo respeta el contrato de su supertipo: mismas precondiciones o más débiles, mismas garantías o más fuertes. Si quien llama tiene que revisar el tipo concreto, está roto.
- **Interfaces.** Dale forma a una interfaz según lo que necesita un cliente. Un cliente no debe depender de métodos que nunca llama.
- **Dirección de dependencias.** El dominio y las reglas no importan frameworks, I/O ni drivers. Depende de una abstracción solo cuando hay dos implementaciones o un límite que proteger.

## Contraejemplos

- Una interfaz por clase, con una sola implementación y ningún límite detrás.
- Una clase base creada para compartir tres líneas.
- Configuración «flexible» para un comportamiento que tiene exactamente un valor.

## Verifica

- Los checks de arquitectura pasan: ningún ciclo nuevo, ningún import prohibido.
- El cambio toca pocos módulos. Si se desparrama, hay una responsabilidad mal ubicada.
- Puedes decir en una frase de qué es responsable cada unidad nueva.
