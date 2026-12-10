---
id: solid-design
title: Diseño con SOLID, en contexto
description: Que un requisito toque un solo lugar y que el código estable no dependa del volátil. Cada principio SOLID como herramienta, no como regla a cumplir.
applies: [all]
origin: hdp
domain: engineering.design
rules:
  - id: "HDP-SOLID-001"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Agrupa en una unidad lo que cambia por la misma razón y separa lo que cambia por razones o interesados distintos; que un requisito nuevo toque pocos módulos."
    rationale: "Si un cambio se desparrama por muchos módulos, hay una responsabilidad mal ubicada."
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Responsabilidad única como criterio de cambio.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Responsabilidad única como criterio de cambio (agrupar lo que cambia por la misma razón, separar interesados distintos): formulación estándar y matizada. Convención de CodeFlow, SHOULD; el indicador (un requisito toca pocos módulos) es contextual." }
  - id: "HDP-SOLID-002"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No agregues una estrategia, plugin o punto de extensión para un solo caso concreto; hazlo donde la variación ya existe o es segura."
    rationale: "La extensibilidad especulativa añade indirección que nadie usa."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-PATTERN-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Abierto a extensión solo donde hay variación real.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: extensión solo donde la variación existe o es segura; evita estrategias y plugins para un caso. Es una de cuatro reglas casi iguales (CLEAN-006, PATTERN-001, SOLID-006), ya relacionadas con PATTERN-001; añadí el resto desde ellas." }
  - id: "HDP-SOLID-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Haz que un subtipo respete el contrato de su supertipo (precondiciones iguales o más débiles, garantías iguales o más fuertes), de modo que quien llama no revise el tipo concreto."
    rationale: "Si hay que revisar el tipo concreto, la sustitución está rota y el polimorfismo no sirve."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Sustitución de Liskov como contrato.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Sustitución de Liskov como diseño por contrato: un subtipo no exige más (precondiciones iguales o más débiles) ni promete menos (garantías iguales o más fuertes). Es la formulación estándar y la razón es de primer principio: si no, quien llama debe conocer el tipo concreto. No leí la fuente primaria, por eso no la marco verificada. SHOULD/convention." }
  - id: "HDP-SOLID-004"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "convention"
    statement: "Dale a cada interfaz la forma que necesita su cliente: un cliente no debe depender de métodos que nunca llama."
    rationale: "Las interfaces anchas acoplan a los clientes a cambios que no les importan."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Segregación de interfaces.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Segregación de interfaces: un cliente no depende de métodos que no usa. Formulación estándar; convención de CodeFlow, SHOULD. Equilibrada por SOLID-006, que desaconseja interfaces por clase sin límite." }
  - id: "HDP-SOLID-005"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No importes frameworks, I/O ni drivers desde el dominio y las reglas de negocio; depende de una abstracción solo cuando hay dos implementaciones o un límite que proteger."
    rationale: "El código estable no debe depender del volátil, y una abstracción sin límite ni segunda implementación es solo ruido."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-LAYER-002", "HDP-LAYER-001", "HDP-PATTERN-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Dirección de dependencias hacia el dominio.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: el dominio no importa frameworks, I/O ni drivers; abstracción solo con dos implementaciones o un límite. Solapa con HDP-LAYER-001 (misma dirección de dependencias, allí política MUST_NOT del repo) y es el criterio que aclara CLEAN-006. Un dominio con anotaciones del ORM puede ser decisión del repositorio: LAYER-002 manda." }
  - id: "HDP-SOLID-006"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No crees una interfaz por clase con una sola implementación y sin límite detrás, ni una clase base para compartir tres líneas, ni configuración flexible para un comportamiento con un único valor."
    rationale: "Son contraejemplos de aplicar SOLID como regla a cumplir y no como herramienta."
    applies: { any: ["file:**/*.ts", "file:**/*.tsx", "file:**/*.js", "file:**/*.rs", "file:**/*.java", "file:**/*.py", "file:**/*.go", "file:**/*.cs"] }
    related: ["HDP-CLEAN-006", "HDP-PATTERN-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Contraejemplos de SOLID sin contexto.", status: "policy", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Convención de CodeFlow: contraejemplos de aplicar SOLID como regla. Tiene el matiz «sin límite detrás» que faltaba en CLEAN-006 (ya corregido). Solapa con CLEAN-006, PATTERN-001 y SOLID-002; relacionada." }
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
