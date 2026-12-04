---
id: java-testing
title: Tests en Java
description: Tests que el build ejecuta y que afirman algo. Convenciones de Maven y Gradle, colaboradores reales antes que mocks, tests parametrizados, Testcontainers y ArchUnit.
applies: [java, kotlin]
files: ["*.java", "*.kt"]
origin: hdp
---
# Tests en Java

Propósito: los tests de un build Java los ejecuta la herramienta de build. Un test que el
build no toma, o que pasa sin afirmar nada, no es evidencia.

## Contexto

`mvn -B test` compila y corre tests unitarios con Surefire; `verify` corre además los de
integración con Failsafe (`*IT`). Prefiere el wrapper (`./mvnw`, `./gradlew`). Una
dependencia sin `<version>` puede estar gestionada por un parent o un BOM. Herramientas:
JUnit 5, Mockito, jqwik, JaCoCo, PIT, ArchUnit, Checkstyle/PMD/SpotBugs, Testcontainers.

## Haz

- Sigue las convenciones del build: `src/test/java`, mismo paquete que la clase probada,
  nombres que el runner reconoce (`*Test`, `*IT`).
- Prefiere un colaborador real o un fake en memoria a un mock. Simula solo lo lento,
  externo o no determinista, y comprueba resultados, no las llamadas que programaste.
- Bordes en un `@ParameterizedTest`: igual, adyacente, vacío, null, desborde.
- Para código que habla con base de datos o broker, prueba contra el real en un contenedor
  si el proyecto usa Testcontainers.
- Expresa reglas de arquitectura como tests (ArchUnit).

## No hagas

- Desactivar un test (`@Disabled`, un perfil que lo salta) para tener el build en verde.
- Depender del orden de los tests, de la hora real o de estado estático compartido.
- Subir cobertura con tests que llaman código y no afirman nada.

## Verifica

Corre los tests del módulo con la herramienta de build, no solo desde el IDE, y mira el test
nuevo fallar una vez antes del arreglo.
