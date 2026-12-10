---
id: java-testing
title: Tests en Java
description: Tests que el build ejecuta y que afirman algo. Convenciones de Maven y Gradle, colaboradores reales antes que mocks, tests parametrizados, Testcontainers y ArchUnit.
applies: [java, kotlin]
files: ["*.java", "*.kt"]
origin: hdp
domain: testing
rules:
  - id: "HDP-JTEST-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No desactives un test (@Disabled, un perfil que lo salta) para dejar el build en verde."
    rationale: "Un test desactivado deja de detectar la regresión que nombraba y el build verde pierde su valor como evidencia."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    related: ["HDP-TEST-001"]
    exceptions:
      - { id: "removed-behaviour", when: "la prueba cubre un comportamiento que la petición elimina de forma explícita", requires: "que la petición lo diga y el cambio lo explique" }
    verification: { mode: "static", verifiers: ["structural:skipped-test", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Política de CodeFlow específica de Java para HDP-TEST-001. Añadí la excepción removed-behaviour que sí tiene TEST-001 (faltaba y dejaba la regla más estricta que su padre). skipped-test detecta @Disabled pero no @Ignore de JUnit 4 ni de Kotlin: queda en contextual:review." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un test no se salta para que un cambio pase.", status: "policy" }
  - id: "HDP-JTEST-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No subas la cobertura con tests que ejecutan código pero no afirman nada; cada test comprueba un resultado observable."
    rationale: "Un test sin aserción pasa siempre: aumenta el porcentaje sin poder fallar ante un defecto."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    related: ["HDP-TEST-003"]
    verification: { mode: "static", verifiers: ["structural:trivial-assertion", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow (test debe poder fallar). trivial-assertion solo detecta assertTrue(true) y similares; un test sin aserciones reales lo sigue cubriendo contextual:review. Relación con HDP-TEST-003 correcta." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Una prueba debe poder fallar cuando se rompe lo que nombra.", status: "policy" }
  - id: "HDP-JTEST-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Ubica y nombra los tests como los reconoce el build: src/test/java, mismo paquete que la clase probada y, en Maven, los patrones por defecto de Surefire (*Test, *Tests, Test*, *TestCase) y Failsafe para integración (*IT, IT*, *ITCase)."
    rationale: "Si el build no toma el test, nunca corre y su verde no prueba nada."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Páginas de Surefire y Failsafe leídas: los patrones por defecto son esos. La regla decía solo *Test y *IT y presentaba el sufijo como universal; en Gradle JUnit descubre por clase y anotación, no por sufijo. Precisé que los patrones son de Maven y completé los de Failsafe." }
    sources:
      - { url: "https://maven.apache.org/surefire/maven-failsafe-plugin/examples/inclusion-exclusion.html", title: "Maven Failsafe: Inclusions and Exclusions of Tests", kind: "official", claim: "Failsafe incluye por defecto **/IT*.java, **/*IT.java y **/*ITCase.java.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://maven.apache.org/surefire/maven-surefire-plugin/examples/inclusion-exclusion.html", title: "Maven Surefire: Inclusions and Exclusions of Tests", kind: "official", claim: "Surefire incluye por defecto **/Test*.java, **/*Test.java, **/*Tests.java y **/*TestCase.java.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTEST-004"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No dependas del orden de ejecución de los tests, de la hora real ni de estado estático compartido; cada test prepara y limpia lo suyo."
    rationale: "El orden y el reloj varían entre máquinas y ejecuciones: un test acoplado falla de forma intermitente o pasa por accidente."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    exceptions:
      - { id: "time-is-the-subject", when: "la prueba de integración mide o valida el reloj real, o el orden es un escenario declarado a propósito (@TestMethodOrder)", requires: "que sea explícito y aislado del resto de la suite" }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow sin fuente externa: orden, reloj y estado estático compartido hacen intermitente un test (razonamiento de primeros principios). Añadí excepciones para pruebas cuyo sujeto es el tiempo real o un escenario ordenado a propósito, que la regla prohibía sin matiz." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Cada prueba es independiente del orden, del reloj y del estado global.", status: "policy" }
  - id: "HDP-JTEST-005"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Prefiere un colaborador real o un fake en memoria a un mock; simula solo lo lento, externo o no determinista y comprueba resultados, no las llamadas programadas."
    rationale: "Un mock que repite la implementación se rompe con cada refactor sin detectar defectos de comportamiento."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Sólida por razonamiento: un mock que replica la implementación se acopla a ella y se rompe en cada refactor sin detectar defectos de comportamiento; reservar dobles para lo lento/externo/no determinista es práctica común. Recomendación (SHOULD), no hay fuente primaria que citar." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los dobles de prueba se reservan para lo lento, externo o no determinista.", status: "policy" }
  - id: "HDP-JTEST-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Cubre los bordes (igual, adyacente, vacío, null, desborde) con un @ParameterizedTest en vez de copiar el test."
    rationale: "Los bordes concentran los defectos; la parametrización los cubre sin duplicar."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Guía de JUnit leída (versión actual 6.1.3; @ParameterizedTest sigue igual que en 5). Fuente cambiada a la página específica y añadido que requiere junit-jupiter-params. Recomendación SHOULD correcta." }
    sources:
      - { url: "https://docs.junit.org/current/writing-tests/parameterized-classes-and-tests.html", title: "JUnit: Parameterized Classes and Tests", kind: "official", claim: "@ParameterizedTest permite ejecutar un método de test varias veces con distintos argumentos; requiere el artefacto junit-jupiter-params.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTEST-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Prueba el código que habla con base de datos o broker contra el real en un contenedor (Testcontainers) cuando el proyecto ya lo usa."
    rationale: "Un fake de la base no reproduce el SQL, el aislamiento ni los errores del motor real."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    verification: { mode: "test", verifiers: ["check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Sitio de Testcontainers leído: instancias desechables en contenedores; requiere Docker. Precisé el claim. La regla ya se limita a proyectos que lo usan, así que no fuerza Docker donde no hay. SHOULD/recomendación correcto." }
    sources:
      - { url: "https://java.testcontainers.org/", title: "Testcontainers for Java", kind: "official", claim: "Testcontainers ofrece instancias desechables y ligeras de bases de datos y otros servicios en contenedores Docker; requiere Docker.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTEST-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Ejecuta los tests del módulo con la herramienta de build (./mvnw, ./gradlew), no solo desde el IDE, y comprueba que el test nuevo falla antes del arreglo."
    rationale: "El IDE puede tomar otra configuración que el build, y un test que nunca falló no demuestra detectar el defecto."
    applies: { all: ["stack:java"], any: ["operation:tests", "file:**/src/test/**"] }
    related: ["HDP-TEST-002"]
    verification: { mode: "test", verifiers: ["check:unit"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: solo cuenta lo ejecutado con el build sobre el código actual; ver el test fallar antes del arreglo es práctica estándar de regresión. Relacionada con HDP-TEST-002 y HDP-DEBUG-004 (misma idea, otro ámbito)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Solo cuenta como verificado lo que se ejecutó con el build sobre el código actual.", status: "policy" }
---
# Tests en Java

Propósito: los tests de un build Java los ejecuta la herramienta de build. Un test que el
build no toma, o que pasa sin afirmar nada, no es evidencia.

## Contexto

`mvn -B test` compila y corre tests unitarios con Surefire; `verify` corre además los de
integración con Failsafe (`*IT`). Prefiere el wrapper (`./mvnw`, `./gradlew`). Una
dependencia sin `<version>` puede estar gestionada por un parent o un BOM. Herramientas:
JUnit 5/6, Mockito, jqwik, JaCoCo, PIT, ArchUnit, Checkstyle/PMD/SpotBugs, Testcontainers.

## Haz

- Sigue las convenciones del build: `src/test/java`, mismo paquete que la clase probada,
  nombres que el runner reconoce (en Maven, `*Test` para Surefire y `*IT` para Failsafe).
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
