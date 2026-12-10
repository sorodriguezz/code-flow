---
id: java-transactions
title: Transacciones y persistencia en Java
description: Un caso de negocio, una transacción. Proxy de @Transactional, N+1 y carga lazy, locking optimista o pesimista, aislamiento y nada remoto dentro de la transacción.
applies: [java, kotlin, spring]
files: ["*.java", "*.kt"]
origin: hdp
domain: languages.java
rules:
  - id: "HDP-JTX-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No dependas de @Transactional en una llamada entre métodos de la misma clase: la auto-invocación no pasa por el proxy y no abre transacción; mueve el método a otro bean (o usa el modo AspectJ)."
    rationale: "El proxy solo intercepta llamadas externas: el método se ejecuta sin transacción aunque esté anotado y los cambios no se revierten."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    exceptions:
      - { id: "aspectj-mode", when: "el proyecto usa @EnableTransactionManagement(mode = ASPECTJ) con tejido configurado (spring-aspects)", requires: "que el tejido esté activo y probado" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Página de Spring sobre @Transactional leída: confirma el texto de auto-invocación. Añadí excepción para el modo AspectJ (la doc dice que ahí no hay proxy y la auto-invocación sí se envuelve) y limité el claim a lo que respalda esta regla. Rollback queda en JTX-002." }
    sources:
      - { url: "https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html", title: "Spring Framework: Using @Transactional", kind: "official", claim: "En modo proxy (por defecto) solo se interceptan las llamadas externas que entran por el proxy: la auto-invocación no abre transacción aunque el método esté anotado; con el modo AspectJ el código se teje y sí la cubre.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTX-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Si una excepción checked debe provocar rollback, decláralo (rollbackFor o, desde Spring Framework 6.2, la configuración global rollbackOn); por defecto solo RuntimeException y Error lo hacen."
    rationale: "Una excepción checked deja la transacción confirmada con cambios parciales si no se configura el rollback."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:integration", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Página de Spring leída: regla por defecto correcta (RuntimeException y Error sí, checked no) y config global desde 6.2 (rollbackOn=ALL_EXCEPTIONS; la doc la recomienda en Kotlin). Añadí la versión. El rollback ocurre solo si la excepción sale del método transaccional. Aplica solo a Spring: el applies amplio (todo .java) es ruido conocido que no pude acotar sin stack:spring." }
    sources:
      - { url: "https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html", title: "Spring Framework: Using @Transactional", kind: "official", claim: "Cualquier RuntimeException o Error provoca rollback y una excepción checked no; desde 6.2 se puede cambiar globalmente (@EnableTransactionManagement(rollbackOn = ALL_EXCEPTIONS)).", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTX-003"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No captures una excepción dentro de una transacción para continuar como si nada; relánzala o marca la transacción para rollback."
    rationale: "Tragar la falla deja la transacción confirmando un estado a medias que el llamador cree correcto."
    applies: { all: ["stack:java"], any: ["operation:error-handling"] }
    verification: { mode: "contextual", verifiers: ["contextual:review", "structural:empty-catch"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow sin fuente externa: capturar y seguir dentro de una transacción confirma un estado a medias. La propia regla ya admite relanzar o marcar rollback-only. empty-catch solo detecta el caso trivial en una línea; el resto es revisión (cobertura parcial correcta)." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un error dentro de una transacción provoca rollback o se propaga.", status: "policy" }
  - id: "HDP-JTX-004"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No llames a un servicio remoto ni publiques un mensaje con la transacción abierta. Un evento que no puede perderse va por un outbox; llamar después del commit solo vale si perder o repetir el efecto es aceptable."
    rationale: "La llamada remota alarga la transacción reteniendo locks y su efecto no se revierte si luego hay rollback. Llamar después del commit en el mismo código es una doble escritura: si el proceso muere entre ambos pasos, el efecto se pierde sin rastro."
    applies: { all: ["stack:java"], any: ["operation:outbound-http", "operation:resource-management"] }
    related: ["HDP-OUTBOX-002"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow: efectos externos fuera de la transacción de BD. Corregido en la consolidación: ofrecía «después del commit» como alternativa equivalente al outbox, y eso contradecía HDP-OUTBOX-002 (invariante: la doble escritura pierde eventos). Ahora el post-commit solo vale si perder o repetir el efecto es aceptable." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los efectos externos van fuera de la transacción de base de datos.", status: "policy" }
  - id: "HDP-JTX-005"
    version: "2.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Para leer-revisar-escribir elige la protección contra concurrencia a propósito: columna de versión, lock pesimista o restricción única; no confíes en el aislamiento por defecto sin decidirlo."
    rationale: "El aislamiento por defecto (READ COMMITTED en PostgreSQL, REPEATABLE READ en InnoDB) no impide que dos peticiones lean el mismo valor y la segunda escriba encima si leer y escribir son pasos separados (típico de un ORM)."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    exceptions:
      - { id: "last-write-wins", when: "el último escritor gana es un comportamiento aceptado y documentado para ese dato", requires: "que la decisión conste en el código o en el diseño" }
    verification: { mode: "test", verifiers: ["check:integration", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "Bajé de MUST a SHOULD: exigir protección en todo leer-modificar-escribir (p. ej. ajustes de un solo usuario) es excesivo. Fuente sustituida: la de Spring no respaldaba la afirmación. PostgreSQL doc leída (RC por defecto, no repetible, insuficiente para leer-y-escribir); InnoDB es REPEATABLE READ, así que corregí la causa (no solo READ COMMITTED). Añadí excepción last-write-wins." }
    sources:
      - { url: "https://www.postgresql.org/docs/current/transaction-iso.html", title: "PostgreSQL: Transaction Isolation", kind: "official", claim: "READ COMMITTED es el nivel por defecto y permite lecturas no repetibles; para lógica de leer y luego escribir en varias sentencias puede no bastar y se usa un nivel mayor o locks explícitos.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTX-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Lee dentro de la transacción lo que el caso de uso necesita con la consulta que lo trae (fetch join, entity graph, proyección) para evitar N+1; cuenta las sentencias en un test."
    rationale: "Una asociación lazy accedida en un loop genera una consulta por fila padre."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "test", verifiers: ["check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Guía de Hibernate 6.6 (URL nueva tras redirección 301) leída: solo el índice y parte del texto; confirma join fetch, entity graph y batch fetching, pero no nombra «N+1» en lo que vi. Ajusté el claim a lo visto. El resto (loop lazy = una consulta por padre) es razonamiento sólido; SHOULD/recomendación correcto." }
    sources:
      - { url: "https://docs.hibernate.org/orm/6.6/userguide/html_single/Hibernate_User_Guide.html", title: "Hibernate ORM User Guide", kind: "official", claim: "Documenta el fetching dinámico mediante consultas (join fetch), entity graphs de Jakarta Persistence y batch fetching.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JTX-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No subas el aislamiento ni agregues un lock por si acaso sin un test que muestre la anomalía que corrige."
    rationale: "Un lock o aislamiento sin evidencia añade contención y deadlocks sin demostrar que arregla algo."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "test", verifiers: ["check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: un cambio de concurrencia se justifica con una prueba que reproduce la anomalía. Razonamiento sano (aislamiento o lock innecesarios solo añaden contención/deadlocks); SHOULD_NOT/recomendación proporcionado." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Un cambio de concurrencia se justifica con una prueba que reproduce la anomalía.", status: "policy" }
---
# Transacciones y persistencia en Java

Propósito: un cambio en código de persistencia es correcto solo si lo es cuando dos
peticiones corren a la vez y cuando la transacción hace rollback.

## Contexto

En Spring `@Transactional` funciona por proxy: una llamada entre métodos de la misma clase no
abre transacción (salvo con el modo AspectJ), y por defecto una excepción checked no hace rollback. Una asociación lazy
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
