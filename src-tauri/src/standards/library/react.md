---
id: react
title: React
description: Componentes pequeños y puros, estado en el lugar mínimo, efectos solo para sincronizar con lo externo, hooks con reglas, keys estables y accesibilidad.
applies: [react, nextjs]
files: ["*.tsx", "*.jsx"]
origin: codeflow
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
