---
id: sql-data-access
title: SQL y acceso a datos
description: Consultas parametrizadas, solo las columnas necesarias, índices para los filtros, migraciones versionadas y reversibles, y transacciones del tamaño de un caso de negocio.
applies: [all]
files: ["*.sql", "*.prisma", "*migration*", "*repository*", "*Repository*"]
origin: codeflow
domain: data.access
rules:
  - id: "HDP-SQL-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No concatenes ni interpoles entrada en una sentencia SQL: enlázala siempre con los placeholders del driver o del ORM."
    rationale: "Un valor concatenado se interpreta como SQL y permite inyección; un parámetro enlazado viaja como dato y no puede cambiar la estructura de la consulta."
    applies: { any: ["operation:sql"] }
    related: ["HDP-SQLID-001"]
    verification: { mode: "static", verifiers: ["structural:sql-concatenation","contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Leí la hoja OWASP: parametrizar es la defensa primaria y escapar a mano se desaconseja. La afirmación citada antes (los marcadores no sirven para identificadores) respalda HDP-SQLID-001, no esta regla de valores: la sustituí. structural:sql-concatenation detecta concatenación en una línea (por eso coverage partial). Identificadores dinámicos: ver HDP-SQLID-001." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet (OWASP)", kind: "official", claim: "Las consultas parametrizadas son la defensa primaria contra la inyección SQL en datos dinámicos; escapar la entrada a mano es propenso a errores y se desaconseja.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SQL-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "policy"
    statement: "Cambia el esquema solo con migraciones versionadas de la herramienta del proyecto (Prisma migrate, Flyway, Liquibase, Alembic, TypeORM), nunca a mano en la base."
    rationale: "Un cambio manual no queda en el historial: los ambientes divergen y la migración no se puede repetir ni revertir en una base limpia."
    applies: { any: ["file:*.sql","file:*migration*","file:*.prisma"] }
    exceptions:
      - { id: "production-incident", when: "un incidente en producción exige un cambio inmediato de esquema que no puede esperar al ciclo de migraciones", requires: "registrar después la misma migración en el repositorio y decirlo en la respuesta" }
    verification: { mode: "manual", verifiers: [], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Política de CodeFlow de migraciones versionadas; no requiere fuente externa. Añadí la excepción de incidente en producción (un cambio urgente a mano es real) con la condición de dejar luego la migración equivalente en el repositorio, para que los ambientes no diverjan." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los cambios de esquema se versionan con la herramienta de migraciones del proyecto.", status: "policy" }
  - id: "HDP-SQL-003"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No edites una migración ya aplicada en otro ambiente: crea una migración nueva que corrija o continúe."
    rationale: "Una migración aplicada deja de coincidir con su registro; los ambientes que ya la ejecutaron y los que no terminan con esquemas distintos."
    applies: { any: ["file:*migration*"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Inmutabilidad de migraciones aplicadas: convención de CodeFlow (las herramientas la refuerzan con checksums). Ya acota a 'aplicada en otro ambiente', así que editar una migración aún no compartida queda permitido." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Las migraciones aplicadas son inmutables; el cambio va en una nueva.", status: "policy" }
  - id: "HDP-SQL-004"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No borres ni renombres una columna en uso sin un plan de transición compatible hacia atrás: agrega nullable, despliega, rellena y solo después endurece o quita la antigua."
    rationale: "En un despliegue gradual o un rollback conviven versiones de la app; la que aún usa el nombre viejo falla con 'no such column'."
    applies: { any: ["operation:sql","file:*migration*"] }
    related: ["HDP-MIGR-001"]
    exceptions:
      - { id: "single-version-window", when: "hay una ventana de mantenimiento y una sola versión de la app desplegada a la vez, sin rollback concurrente", requires: "indicar en la respuesta que se aplica una migración directa y por qué es seguro" }
    verification: { mode: "contextual", verifiers: ["contextual:review","check:integration"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Se solapa con HDP-MIGR-001 (invariante, más preciso) y con la receta expand/contract; se mantiene como política general con related en ambos sentidos. Añadí la excepción de ventana de mantenimiento con una sola versión desplegada, que db-expand-contract-migrations ya admite en 'No aplica' y esta regla no recogía." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Las migraciones son compatibles hacia atrás cuando hay despliegues graduales.", status: "policy" }
  - id: "HDP-SQL-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No uses SELECT * en código de aplicación: selecciona solo las columnas que usas."
    rationale: "SELECT * trae datos innecesarios, acopla el código al orden de las columnas y filtra columnas nuevas o sensibles sin que nadie lo decida."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de estilo de CodeFlow (SHOULD_NOT, convention): SELECT * acopla al orden de columnas y puede filtrar columnas nuevas. Sin verificador automático; la revisión lo decide (EXISTS(SELECT *), consultas ad hoc y pruebas quedan fuera por 'código de aplicación')." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Se seleccionan solo las columnas necesarias.", status: "policy" }
  - id: "HDP-SQL-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "No ejecutes consultas dentro de loops (N+1): trae todo con una consulta por lote o un join."
    rationale: "Cada iteración añade un viaje a la base; la latencia crece con N y se nota cuando los datos crecen."
    applies: { any: ["operation:sql"] }
    related: ["HDP-NPLUS-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Recomendación de rendimiento: el coste del N+1 crece con N (primeros principios; el round-trip por elemento domina). Solapa con HDP-NPLUS-001, que la desarrolla con orden, duplicados y límites; se mantiene como regla corta con related." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Se evita el patrón N+1.", status: "policy" }
  - id: "HDP-SQL-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Verifica que los filtros y joins frecuentes tengan índice, agrégalo en una migración y pagina las listas en vez de devolverlas completas."
    rationale: "Sin índice, una consulta que era rápida con pocos datos se degrada al crecer la tabla; una lista sin paginar crece sin límite."
    applies: { any: ["operation:sql"] }
    related: ["HDP-PAGE-001","HDP-PAGE-008"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Recomendación de CodeFlow (índices en filtros/joins frecuentes y listas paginadas). related ampliado a HDP-PAGE-008 (no paginar con OFFSET recorridos profundos), que concreta cómo paginar." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Los filtros y joins frecuentes tienen índice y las listas se paginan.", status: "policy" }
  - id: "HDP-SQL-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Usa una transacción por caso de negocio, corta, y mantén las consultas en la capa de datos (repositorios) del proyecto."
    rationale: "Una transacción larga retiene bloqueos; las consultas dispersas fuera del repositorio dificultan revisar parametrización, índices y N+1."
    applies: { any: ["operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de capas de CodeFlow: transacción corta por caso de negocio (retiene bloqueos mientras dura) y consultas centralizadas en repositorios. Recomendación de diseño sin fuente externa; coherente con HDP-SQLITE-007." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Transacciones cortas por caso de negocio y consultas en la capa de datos.", status: "policy" }
---
# SQL y acceso a datos

Propósito: consultas correctas, seguras y que sigan siendo rápidas cuando los datos crecen.

## Haz

- Parametriza siempre (placeholders del driver o el ORM). Nunca concatenes entrada.
- Selecciona solo las columnas que usas; pagina las listas.
- Revisa que los filtros y joins frecuentes tengan índice; agrega el índice en una migración.
- Cambia el esquema con migraciones versionadas de la herramienta del proyecto (Prisma
  migrate, Flyway, Liquibase, Alembic, TypeORM), nunca a mano en la base.
- Haz migraciones compatibles hacia atrás cuando hay despliegues graduales: agregar columna
  nullable, desplegar, rellenar, y recién después volverla obligatoria o quitar la antigua.
- Mantén las consultas en la capa de datos (repositorios) del proyecto.
- Usa una transacción por caso de negocio, corta.

## No hagas

- `SELECT *` en código de aplicación.
- Consultas dentro de loops (N+1): trae todo con una consulta o un join.
- Editar una migración ya aplicada en otro ambiente: crea una nueva.
- Borrar o renombrar columnas en uso sin plan de transición.

## Verifica

- La migración aplica y revierte en una base limpia.
- Un test cubre la consulta nueva con datos que incluyan el caso vacío y el borde.
