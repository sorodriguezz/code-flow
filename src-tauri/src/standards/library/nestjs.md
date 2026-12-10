---
id: nestjs
title: NestJS
description: Módulos por funcionalidad, controladores delgados, lógica en servicios, DTOs validados, inyección de dependencias y excepciones HTTP de Nest.
applies: [nestjs]
files: ["*.ts"]
origin: codeflow
domain: frameworks.nestjs
rules:
  - id: "HDP-NEST-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No instancies con new los servicios de Nest: inyéctalos por constructor y regístralos como providers en su módulo."
    rationale: "El contenedor de Nest resuelve y comparte las dependencias; un new las salta y rompe sus dependencias, su ciclo de vida y los mocks de los tests."
    applies: { all: ["stack:nestjs"], any: ["file:*.ts"] }
    exceptions:
      - { id: "test-or-factory", when: "es un test unitario o un provider construido con useFactory o un script fuera del contenedor", requires: "que sea explícito por qué no pasa por el contenedor" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/providers", title: "NestJS: Providers", kind: "official", claim: "Nest resuelve las dependencias por tipo en el constructor y su contenedor de IoC crea y comparte las instancias de los providers.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Nest Providers (leído): dependencias resueltas por tipo en el constructor, instancias creadas y compartidas por el contenedor. Añadí excepción para tests unitarios, useFactory y scripts, donde new es legítimo. Sigue siendo convención del proyecto." }
  - id: "HDP-NEST-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Valida la entrada con DTOs y ValidationPipe (class-validator) o con el esquema del proyecto antes de usarla; con ValidationPipe los DTO son clases concretas, no interfaces."
    rationale: "Los tipos de TypeScript no existen en ejecución: sin validación llegan datos mal formados a la lógica; con interfaces el pipe no puede validar."
    applies: { all: ["stack:nestjs"], any: ["operation:external-input", "operation:http-handler"] }
    related: ["HDP-TS-002"]
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/techniques/validation", title: "NestJS: Validation", kind: "official", claim: "ValidationPipe valida clases decoradas con class-validator y no puede validar DTOs declarados con interfaces o genéricos; una entrada inválida produce 400.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Nest Validation (leído): ValidationPipe valida clases decoradas, TypeScript no emite metadatos de interfaces ni genéricos, entrada inválida da 400. Acoté lo de clases al caso ValidationPipe: con esquemas Zod el tipo puede ser inferido. check:unit solo demuestra si hay un test del 400; tratar como parcial." }
  - id: "HDP-NEST-003"
    version: "2.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "Evita devolver entidades del ORM en la respuesta: mapea a un DTO de salida con los campos que el contrato expone, o controla la salida con serialización (ClassSerializerInterceptor)."
    rationale: "Una entidad filtra campos internos o sensibles y acopla el contrato público al esquema de la base."
    applies: { all: ["stack:nestjs"], any: ["operation:http-handler"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/techniques/serialization", title: "NestJS: Serialization", kind: "official", claim: "Nest ofrece serialización para controlar qué propiedades salen en la respuesta.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "downgraded", note: "La propia doc de serialización de Nest (leída) muestra devolver la entidad con @Exclude y ClassSerializerInterceptor como camino soportado, así que prohibir devolver entidades era demasiado fuerte. Bajé a SHOULD_NOT y nombré la alternativa. El riesgo (filtrar campos internos) es real y sigue siendo convención." }
  - id: "HDP-NEST-004"
    version: "2.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "Evita poner lógica de negocio o acceso a datos en el controlador: delega en un servicio inyectado; el controlador solo enruta, recibe el DTO y responde."
    rationale: "Un controlador gordo mezcla transporte y negocio, y su lógica no se prueba ni se reutiliza fuera de HTTP."
    applies: { all: ["stack:nestjs"], any: ["operation:http-handler", "operation:sql"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Controladores delgados; negocio en servicios y datos en repositorios.", status: "policy" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "downgraded", note: "Convención de arquitectura de CodeFlow. Bajé de MUST_NOT a SHOULD_NOT: lógica de negocio es un juicio, y en un CRUD mínimo exigir servicio para una sola llamada al repositorio es sobreingeniería. Sigue siendo la forma preferida y se revisa a mano (contextual)." }
  - id: "HDP-NEST-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "recommendation"
    statement: "Evita las dependencias circulares entre módulos o providers; trata forwardRef como una señal de diseño a revisar y reestructura cuando puedas."
    rationale: "Las dependencias circulares vuelven impredecible el orden de instanciación y esconden un acoplamiento mal ubicado."
    applies: { all: ["stack:nestjs"], any: ["file:*.ts"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/fundamentals/circular-dependency", title: "NestJS: Circular dependency", kind: "official", claim: "Recomienda evitar las dependencias circulares y reestructurar el código cuando sea posible; forwardRef es una solución con inconvenientes.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Nest Circular dependency (leído): evitar dependencias circulares donde se pueda, forwardRef es mala práctica en general y recomienda reestructurar. SHOULD_NOT recommendation correcto." }
  - id: "HDP-NEST-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Lanza las excepciones HTTP de Nest (NotFoundException, BadRequestException, ConflictException) o las del proyecto y deja que el filtro global las traduzca."
    rationale: "El filtro global convierte las HttpException en respuestas consistentes; cualquier otro error termina como 500 genérico."
    applies: { all: ["stack:nestjs"], any: ["operation:error-handling"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/exception-filters", title: "NestJS: Exception filters", kind: "official", claim: "El filtro global maneja HttpException y sus subclases (como NotFoundException); lo demás responde un 500 genérico.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Nest Exception filters (leído): el filtro global trata HttpException y subclases; lo no reconocido responde 500 Internal server error. Nota: el filtro también acepta errores con forma de http-errors, no cambia la recomendación. SHOULD recommendation correcto." }
  - id: "HDP-NEST-007"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa el Logger de Nest (o el del proyecto) en lugar de console."
    rationale: "El Logger de Nest respeta niveles y destino configurables y el contexto de la clase."
    applies: { all: ["stack:nestjs"], any: ["operation:logging"] }
    verification: { mode: "static", verifiers: ["check:lint"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/techniques/logger", title: "NestJS: Logger", kind: "official", claim: "Nest incluye un Logger integrado y configurable.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow. La doc de Nest (leída) confirma el Logger integrado con niveles y salida JSON, pero no desaconseja console (incluso permite logger: console). Por eso queda como SHOULD convention y no como invariante; check:lint (no-console) no demuestra." }
  - id: "HDP-NEST-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Lee la configuración con ConfigService, no con process.env disperso por el código."
    rationale: "Centralizar la configuración la valida una vez y evita lecturas inconsistentes en los tests."
    applies: { all: ["stack:nestjs"], any: ["operation:secrets", "operation:external-input"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://docs.nestjs.com/techniques/configuration", title: "NestJS: Configuration", kind: "official", claim: "@nestjs/config expone ConfigService para leer variables de entorno de forma centralizada.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow. La doc (leída) confirma ConfigService y la validación al arranque con falla temprana. process.env en main.ts para el puerto o dentro del propio ConfigModule es razonable: por eso SHOULD y no MUST. Sin cambios." }
---
# NestJS

Propósito: aprovechar lo que Nest ya resuelve (módulos, inyección, pipes, guards,
excepciones) en vez de reimplementarlo, y mantener cada pieza en su lugar.

## Estructura

- Un módulo por funcionalidad: `<feature>.module.ts`, `<feature>.controller.ts`,
  `<feature>.service.ts`, `dto/`, `entities/` o lo que ya use el repositorio. Registra lo
  nuevo en su módulo.
- Respeta la estructura de carpetas existente (`src/app/modules/<feature>/...` o la que
  tenga). Usa `nest g` o las plantillas del repo si existen.

## Haz

- Controladores delgados: decoradores de ruta, DTO de entrada, llamada al servicio, respuesta.
- Lógica de negocio en servicios (o casos de uso) inyectados por constructor.
- Valida con DTOs y `ValidationPipe` (class-validator / class-transformer) o el esquema que
  use el proyecto (Zod en los bordes).
- Lanza las excepciones HTTP de Nest (`NotFoundException`, `BadRequestException`,
  `ConflictException`...) o las del proyecto; deja que el filtro global las traduzca.
- Usa `Logger` de Nest (o el del proyecto), nunca `console`.
- Configuración con `ConfigService`, no con `process.env` disperso.
- Autorización con guards; transformación transversal con interceptors.
- Acceso a datos en repositorios o en el servicio de datos que ya use el proyecto (Prisma,
  TypeORM): nunca desde el controlador.

## No hagas

- Instanciar servicios con `new`: inyéctalos.
- Importar `express` directamente salvo que el proyecto ya lo haga para algo puntual.
- Dependencias circulares entre módulos (`forwardRef` es una señal de diseño a revisar).
- Devolver entidades del ORM en la respuesta: mapea a un DTO de salida.

## Verifica

- Test unitario del servicio con sus dependencias simuladas y test e2e o de controlador para el endpoint.
- El módulo arranca: la app levanta sin errores de inyección.
