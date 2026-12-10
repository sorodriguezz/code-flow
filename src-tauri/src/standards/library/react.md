---
id: react
title: React
description: Componentes pequeños y puros, estado en el lugar mínimo, efectos solo para sincronizar con lo externo, hooks con reglas, keys estables y accesibilidad.
applies: [react, nextjs]
files: ["*.tsx", "*.jsx"]
origin: codeflow
domain: frameworks.react
rules:
  - id: "HDP-REACT-001"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No llames hooks dentro de condiciones, loops, funciones anidadas ni try/catch; llámalos siempre en el nivel superior del componente o hook, antes de cualquier return anticipado."
    rationale: "React identifica cada hook por el orden de las llamadas: si cambia entre renders, el estado se asigna al hook equivocado."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "static", verifiers: ["check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/reference/rules/rules-of-hooks", title: "React: Rules of Hooks", kind: "official", claim: "No se deben llamar hooks dentro de loops, condiciones, funciones anidadas ni bloques try/catch/finally.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "React Rules of Hooks (leído): no en condiciones, loops, tras return condicional, funciones anidadas ni try/catch/finally; siempre en el nivel superior antes de cualquier return anticipado. Invariante correcta; eslint react-hooks/rules-of-hooks la detecta (check:lint no demuestra por sí solo)." }
  - id: "HDP-REACT-002"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No uses useEffect para derivar estado ni para reaccionar a un evento del usuario: calcula en el render o hazlo en el handler. Los efectos son para sincronizar con algo externo."
    rationale: "Un efecto para derivar estado causa renders extra con valores obsoletos, y para un evento no se sabe qué hizo el usuario."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "contextual", verifiers: ["contextual:review", "check:lint"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/learn/you-might-not-need-an-effect", title: "React: You Might Not Need an Effect", kind: "official", claim: "Los efectos sirven para sincronizar con sistemas externos; lo derivable de props o estado se calcula en el render y la lógica de un evento va en su handler.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "React docs You Might Not Need an Effect (leído): efectos para sincronizar con sistemas externos; derivar en render y la lógica de un evento va en su handler. SHOULD_NOT convention bien graduado: hay usos legítimos (fetch con cleanup). La detección por lint es parcial (las reglas del compilador de React ayudan, no lo cubren todo)." }
  - id: "HDP-REACT-003"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Deriva en el render lo que se calcula de props o estado en lugar de duplicarlo en otro estado."
    rationale: "Un estado duplicado puede desincronizarse del original y obliga a un efecto para mantenerlo."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/learn/you-might-not-need-an-effect", title: "React: You Might Not Need an Effect", kind: "official", claim: "Lo que se puede calcular a partir de props o estado existentes no se guarda en estado: se calcula durante el render.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "Misma página (leída): lo calculable de props o estado se calcula durante el render, no se guarda en estado. SHOULD recommendation correcto; useMemo cuando el cálculo es caro." }
  - id: "HDP-REACT-004"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Declara todas las dependencias de un efecto sin silenciar el aviso y limpia suscripciones y timers en la función de retorno."
    rationale: "Una dependencia omitida deja el efecto con valores obsoletos y sin limpieza se acumulan suscripciones y timers."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    exceptions:
      - { id: "justified-suppression", when: "una dependencia no debe disparar el efecto (p. ej. un valor leído solo como evento, con useEffectEvent o equivalente)", requires: "un comentario que explique por qué la dependencia es innecesaria" }
    verification: { mode: "static", verifiers: ["check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/reference/react/useEffect", title: "React: useEffect", kind: "official", claim: "Las dependencias deben incluir todos los valores reactivos usados y el efecto puede devolver una función de limpieza.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "React useEffect (leído): todo valor reactivo usado debe ser dependencia, el linter lo verifica y suprimirlo es mentirle a React; la limpieza debe deshacer el setup. StrictMode ejecuta un ciclo extra setup+cleanup en desarrollo, lo que hace visible la falta de limpieza. Mantengo MUST convention y añado excepción para supresión justificada documentada." }
  - id: "HDP-REACT-005"
    version: "1.0.0"
    severity: "MUST"
    authority: "convention"
    statement: "Da a cada elemento de una lista una key estable y única entre hermanos, tomada de los datos (id); no uses el índice si la lista puede cambiar de orden o de tamaño."
    rationale: "React usa la key para identificar cada ítem entre renders; con índice, al insertar o reordenar se mezcla el estado de los componentes."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "static", verifiers: ["check:lint", "contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/learn/rendering-lists", title: "React: Rendering Lists", kind: "official", claim: "Cada ítem necesita una key única entre hermanos y estable; usar el índice como key suele causar errores sutiles si el orden cambia.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "React Rendering Lists (leído): keys únicas entre hermanos, que no cambian; el índice como key causa errores sutiles al reordenar o insertar, y es aceptable en listas que nunca cambian (la regla ya lo dice con si la lista puede cambiar). MUST convention proporcionado." }
  - id: "HDP-REACT-006"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No mutes props ni estado directamente: crea un valor nuevo y pásalo al setter."
    rationale: "React compara referencias para decidir si re-renderiza: una mutación no dispara la actualización y rompe la pureza del render."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    exceptions:
      - { id: "local-new-object", when: "se muta un objeto creado en ese mismo render o handler que nadie más referencia", requires: "que el valor final se pase como objeto nuevo al setter" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/learn/updating-objects-in-state", title: "React: Updating Objects in State", kind: "official", claim: "El estado se trata como de solo lectura: se reemplaza con un objeto nuevo en lugar de mutarlo.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "React Updating Objects in State (leído): tratar el estado como solo lectura y reemplazarlo; la mutación local de un objeto recién creado es correcta. Añadí esa excepción para no prohibir un patrón que la doc declara válido. Invariante justificada (React compara referencias con Object.is)." }
  - id: "HDP-REACT-007"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "convention"
    statement: "No definas componentes dentro de otros componentes: decláralos en el nivel superior del módulo."
    rationale: "Un componente definido dentro se recrea en cada render: React lo trata como otro tipo y pierde su estado."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    sources:
      - { url: "https://react.dev/learn/your-first-component", title: "React: Your First Component", kind: "official", claim: "Los componentes no deben anidar sus definiciones; se declaran en el nivel superior.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "React Your First Component (leído): nunca definir un componente dentro de otro; es muy lento y causa errores; declarar en el nivel superior. MUST_NOT convention proporcionado." }
  - id: "HDP-REACT-008"
    version: "1.0.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Usa elementos semánticos (button, label, nav), texto alternativo y foco visible, y prueba el comportamiento con Testing Library como lo ve el usuario."
    rationale: "Los elementos semánticos dan accesibilidad por defecto y las pruebas desde el usuario resisten los cambios de implementación."
    applies: { all: ["stack:react"], any: ["file:*.tsx", "file:*.jsx"] }
    verification: { mode: "test", verifiers: ["check:unit", "check:lint"], coverage: "partial" }
    sources:
      - { url: "https://testing-library.com/docs/guiding-principles/", title: "Testing Library: Guiding Principles", kind: "official", claim: "Las pruebas deben parecerse a cómo se usa el software.", status: "verified", reviewed_at: "2026-12-09" }
    review: { reviewed_at: "2026-12-09", basis: "justified-recommendation", outcome: "confirmed", note: "Testing Library (leído) respalda solo el principio de probar como lo usa el usuario; elementos semánticos y foco visible son accesibilidad estándar (WCAG), sin fuente leída aquí. SHOULD recommendation está bien; check:lint solo ayuda si el proyecto usa jsx-a11y y check:unit no demuestra accesibilidad." }
---
# React

Propósito: que la UI sea una función predecible del estado, fácil de cambiar sin romper
otra pantalla.

## Haz

- Componentes pequeños, con una responsabilidad, en la carpeta de su feature o donde el
  proyecto pone los componentes de ese tipo.
- Deriva lo que se pueda calcular del estado o las props en el render; no lo dupliques en otro estado.
- Mantén el estado en el componente más bajo que lo necesita; súbelo solo cuando dos lo comparten.
- Usa el gestor de estado y la librería de datos que el proyecto ya usa (Zustand, Redux,
  React Query, SWR) para estado global o del servidor.
- Extrae a un hook personalizado (`useAlgo`) la lógica con estado que se repite.
- Keys estables y únicas en listas (ids, nunca el índice si la lista cambia).
- Accesibilidad: elementos semánticos (`button`, `label`, `nav`), texto alternativo, foco visible.

## No hagas

- `useEffect` para derivar estado o para reaccionar a un evento del usuario: hazlo en el
  render o en el handler. Los efectos son para sincronizar con algo externo.
- Olvidar dependencias de un efecto o silenciarlas; ni efectos sin limpieza (suscripciones, timers).
- Llamar hooks dentro de condiciones o loops.
- Mutar props o estado directamente.
- Definir componentes dentro de otros componentes.

## Verifica

- Test de comportamiento con Testing Library (lo que ve y hace el usuario), no de detalles internos.
- No hay warnings de keys ni de dependencias de hooks en consola.
