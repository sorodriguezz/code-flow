---
id: java-transactions
title: Transacciones y persistencia en Java
description: Un caso de negocio, una transacción. Proxy de @Transactional, N+1 y carga lazy, locking optimista o pesimista, aislamiento y nada remoto dentro de la transacción.
applies: [java, kotlin, spring]
files: ["*.java", "*.kt"]
origin: hdp
---
# Transacciones y persistencia en Java

Propósito: un cambio en código de persistencia es correcto solo si lo es cuando dos
peticiones corren a la vez y cuando la transacción hace rollback.

## Contexto

En Spring `@Transactional` funciona por proxy: una llamada entre métodos de la misma clase no
abre transacción, y por defecto una excepción checked no hace rollback. Una asociación lazy
se carga al primer acceso, con una consulta por padre si se accede en un loop (N+1). El
locking optimista (columna de versión) sirve para conflictos raros; el pesimista
(`SELECT ... FOR UPDATE`) para conflictos frecuentes sobre pocas filas; una restricción única
es la protección más simple contra insertar dos veces. `READ COMMITTED` permite lecturas no
repetibles y actualizaciones perdidas en read-modify-write.

## Haz

- Encuentra primero el límite de la transacción: qué método la abre y qué debe cubrir.
- Lee lo que el método necesita dentro de la transacción, con la consulta que lo necesita
  (fetch join, entity graph, proyección).
- Para leer-revisar-escribir elige la protección a propósito: versión, lock o restricción única.
- Mantén el dominio libre de tipos de persistencia cuando la arquitectura lo dice.

## No hagas

- Capturar una excepción dentro de una transacción y seguir como si nada.
- Llamar a un servicio remoto o publicar un mensaje con una transacción abierta.
- Subir el aislamiento o agregar un lock «por si acaso» sin un test que muestre la anomalía.

## Verifica

Un test que ejecute la operación en paralelo, o fuerce el rollback, y revise el estado
guardado. Para N+1, cuenta las sentencias de un caso de uso.
