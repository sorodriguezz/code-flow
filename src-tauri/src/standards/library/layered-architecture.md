---
id: layered-architecture
title: Arquitectura en capas
description: Cada capa con una responsabilidad y dependencias en una sola dirección. Controladores delgados, reglas en el dominio o servicios, acceso a datos en repositorios.
applies: [all]
origin: codeflow
domain: engineering.architecture
rules:
  - id: "HDP-LAYER-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "policy"
    statement: "No agregues imports que rompan la dirección de capas que el repositorio tiene aprobada (sus reglas de arquitectura o, si no las declara, las capas que ya sigue): entrada, aplicación y dominio dependen hacia adentro, la infraestructura implementa lo que piden las internas y el dominio no importa la entrada ni la infraestructura."
    rationale: "La dirección única de dependencias permite probar las reglas sin base de datos ni HTTP y cambiar detalles técnicos sin tocarlas."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    exceptions:
      - { id: "no-layers", when: "el repositorio no tiene capas ni reglas de arquitectura declaradas", requires: "seguir la estructura existente (HDP-LAYER-002) y no imponer una dirección" }
    related: ["HDP-LAYER-002", "HDP-SOLID-005"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Dependencias en una sola dirección entre capas.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "project-policy", outcome: "corrected", note: "Política de arquitectura del repositorio (el contrato de arquitectura de CodeFlow comprueba reglas de imports declaradas). Sin applies ni escape disparaba en repos sin capas y chocaba con LAYER-002 (no imponer otra arquitectura), y el sentido «hacia adentro» es el de hexagonal/clean, no universal (p. ej. entidades JPA en el dominio). Ahora aplica a código y vale para lo declarado o ya seguido; excepción para repos sin capas." }
  - id: "HDP-LAYER-002"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Respeta las capas y nombres que el repositorio ya tiene; no impongas otra arquitectura (hexagonal, clean, DDD) sobre una que funciona."
    rationale: "Una arquitectura superpuesta divide el código en dos formas y encarece cada cambio."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Seguir la arquitectura existente.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: seguir la arquitectura existente. Es la regla de respeto que acota a LAYER-001 (no imponer una dirección donde el repositorio no la tiene) y a PATTERN-005. Sin conflicto con las demás." }
  - id: "HDP-LAYER-003"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No pongas reglas de negocio en el controlador o handler ni accedas al ORM o a SQL desde él; deja que valide, llame a un caso de uso y responda."
    rationale: "Una regla en el controlador no se puede probar ni reutilizar sin HTTP."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-NEST-004"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Controladores delgados.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: controlador delgado (validar, llamar, responder). Redundante con HDP-NEST-004 (versión NestJS, MUST_NOT); relacionada. La rationale es verificable por construcción: una regla en el controlador no se prueba sin HTTP." }
  - id: "HDP-LAYER-004"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Implementa cada caso de uso nuevo como un método o clase de la capa de aplicación que el repositorio ya tenga (servicio, handler de comando), que delimita la transacción y orquesta dominio y puertos; no crees esa capa si el repositorio no la usa."
    rationale: "Concentra la orquestación en un lugar y mantiene el dominio simple."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    exceptions:
      - { id: "no-application-layer", when: "el repositorio no tiene capa de aplicación o de servicios", requires: "seguir la estructura existente (HDP-LAYER-002)" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Casos de uso en la capa de aplicación.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "corrected", note: "Convención de CodeFlow. Sin matiz forzaba una capa de aplicación en repos que no la tienen (sobreingeniería y choque con LAYER-002 y CLEAN-006). Ahora solo si ya existe, y la transacción se delimita en ella o en la unidad de trabajo del proyecto." }
  - id: "HDP-LAYER-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No llames desde un módulo a los repositorios internos de otro, ni crees dependencias circulares entre módulos: usa su servicio o su interfaz pública."
    rationale: "Saltarse la interfaz pública acopla a detalles internos y los ciclos impiden cambiar los módulos de forma independiente."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-NEST-005"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Módulos solo por su interfaz pública, sin ciclos.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: usar la interfaz pública de otro módulo y sin ciclos. Redundante con HDP-NEST-005 (NestJS). Aplicable a todo el código con módulos; verificable en parte con reglas de arquitectura declaradas (acyclic, forbid)." }
  - id: "HDP-LAYER-006"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Usa DTOs en los bordes y no expongas entidades de la base de datos en la API."
    rationale: "Evita acoplar el contrato público al esquema interno."
    applies: { any: ["operation:http-handler"] }
    related: ["HDP-API-005", "HDP-NEST-003"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "DTOs en los bordes.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow. Redundante con HDP-API-005 (SHOULD_NOT, misma obligación) y HDP-NEST-003 (NestJS): son la misma regla vista desde la arquitectura, la API y el framework; las relacioné para que no cuenten tres veces. Sin conflicto de contenido." }
---
# Arquitectura en capas

Propósito: que una regla de negocio viva en un solo lugar, que se pueda probar sin la base
de datos ni HTTP, y que cambiar un detalle técnico no obligue a tocar las reglas.

## Responsabilidades

- **Entrada** (controlador, handler, resolver, CLI, consumidor de cola): valida y traduce la
  entrada, llama a un caso de uso, traduce la respuesta. Sin reglas de negocio.
- **Aplicación / servicios**: orquesta un caso de uso. Abre la transacción, llama al dominio
  y a los puertos.
- **Dominio**: las reglas y los invariantes, en código simple. No conoce frameworks, HTTP ni
  la base de datos.
- **Infraestructura** (repositorios, clientes HTTP, colas, archivos): los detalles técnicos,
  detrás de la interfaz que necesita la capa de arriba.

## Haz

- Respeta la dirección: entrada → aplicación → dominio; la infraestructura implementa lo que
  piden las capas de adentro. Nunca al revés.
- Sigue las capas que el repositorio ya tiene, con sus nombres. No impongas otra arquitectura
  (hexagonal, clean, DDD) sobre una que funciona.
- Usa DTOs en los bordes. No expongas entidades de la base de datos en la API.
- Un caso de uso nuevo = un método o clase en la capa de aplicación, no lógica en el controlador.

## No hagas

- Acceder al ORM o a SQL desde un controlador.
- Importar algo de la capa de entrada desde el dominio o los servicios.
- Llamar de un módulo a los repositorios internos de otro: usa su servicio o su interfaz pública.
- Crear dependencias circulares entre módulos.

## Verifica

- El controlador o handler cambiado se lee en pocas líneas: validar, llamar, responder.
- La regla nueva se puede probar con un test unitario sin levantar la base de datos.
- No hay imports nuevos que crucen capas en la dirección prohibida.
