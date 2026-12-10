# Cierre del Core: matriz de aceptación

Estado al 2026-12-09, versión 3.0.6 sin publicar. Este documento reúne en un solo lugar lo que ya
documentan `hdp-maturity.md` (HDP, 97 criterios: no se reescribe aquí), `hdp-retrieval-and-pilot.md` y
`knowledge-eval-cases.md`, y agrega lo que se cerró en esta entrega. No es un plan nuevo.

Cada capacidad tiene cuatro columnas que no se mezclan:

- **Implementada**: el código existe y está conectado a los chats.
- **Validación automatizada**: hay una prueba determinista en el repositorio, sin proveedores reales.
- **Validación operativa real**: se observó con una CLI real o en la app instalada. Ninguna prueba simulada cuenta aquí.
- **Futuro**: mejora o capacidad opcional, fuera del alcance comprometido.

✅ hecho · 🟡 parcial · ⏸ pendiente, sin gasto experimental · — no aplica

## Knowledge Engine

| Capacidad | Implementada | Automatizada | Operativa real | Futuro |
|---|---|---|---|---|
| Recuperación híbrida (léxica + vectores + símbolos, RRF) | ✅ | ✅ | ✅ índice del usuario (3.0.5): 37,8 ms por pregunta | banco multilenguaje grande (4.5) |
| Fichas de archivo, reglas de vectores, int8 | ✅ | ✅ | ✅ 130 278 → 61 083 vectores; int8 99,8 % top-10 | — |
| Invalidación por contenido, rama y worktree (`stale_paths`, overlay, barrido) | ✅ | ✅ | ⏸ barrido tras cambio de rama en la app | — |
| Reutilización de embeddings (`embed_hash`, verificación coseno < 0,98) | ✅ | ✅ | ⏸ re-embebido de vectores viejos en el índice de 1 GB | — |
| Privacidad (solo local, fuente API por lista permitida) | ✅ | ✅ | ⏸ | — |
| Caché (int8 incremental, carga 0,86 s en frío) | ✅ | ✅ | ✅ medido en copia del índice real | — |

## Motor de búsqueda

| Capacidad | Implementada | Automatizada | Operativa real | Futuro |
|---|---|---|---|---|
| Búsqueda por símbolos y archivos (`find_symbol`, `file_outline`) | ✅ | ✅ | ✅ uso normal | — |
| Expansión de dependencias por CodeMap (`find_usages`, grafo de imports en cada resultado) | ✅ | ✅ | ✅ uso normal | — |
| **Búsqueda acotada a un archivo o carpeta (`path`)** — nuevo | ✅ | ✅ `a_search_narrows_to_a_folder_and_continues_where_it_left_off` | ⏸ | también en el chat de espacio de trabajo |
| **Recuperación progresiva (`offset`)** — nuevo | ✅ | ✅ misma prueba | ⏸ | — |
| Contexto relacional (Thread: `@chat`, `@artefacto`, notas relacionadas, tickets/PR) | ✅ | ✅ | ⏸ | — |
| Recuperación bajo demanda (`read_context`, `read_note`, `search_knowledge`) | ✅ | ✅ | ✅ uso normal | — |

Los umbrales semánticos no se tocaron.

## HDP

Sin capacidades nuevas. Los 97 criterios y sus denominadores siguen en `hdp-maturity.md`. **7.8, 11.6
y 12.4 siguen ⏸** y bloquean la publicación «estable». No se declara cumplimiento experimental.

| Integración con esta entrega | Implementada | Automatizada | Operativa real |
|---|---|---|---|
| Reglas permanentes, perfil normativo y evidencia del turno entran al compilador como **obligatorios** (nunca recortados por presupuesto) | ✅ | ✅ `obligations_are_reserved_and_never_cut_while_the_optional_waits_its_turn`, `a_file_pointed_at_from_three_sides_goes_once` | ⏸ |
| La entrega por delta de HDP (`standards::active`) sigue siendo la única: el compilador no la duplica, solo la ordena y la cuenta | ✅ | ✅ suite `standards::` | ⏸ |
| Proveedores sin aislamiento efectivo (gemini/agy, cline, custom) no se presentan como solo lectura garantizada | ✅ (sin cambios) | ✅ | ⏸ |

## Context Engine

| Capacidad | Implementada | Automatizada | Operativa real | Futuro |
|---|---|---|---|---|
| **Compilador único** (`context::compiler`) | 🟡 parcial: chat del repositorio y app Chat; Equipos, Flujos e Historias no | ✅ 11 pruebas en `context::compiler` | ⏸ | flujos y equipos pasan todavía por sus propios ensambles |
| Metadatos por bloque: identidad, origen, versión, ámbito, nivel, permiso, vigencia, tamaño | ✅ | ✅ `the_manifest_serializes_as_the_interface_reads_it` | ⏸ | — |
| Siete niveles; obligatorios reservados antes de lo opcional | ✅ | ✅ | ⏸ | — |
| Orden y texto idénticos al anterior cuando todo cabe | ✅ | ✅ `when_everything_fits_the_text_is_what_the_sources_offered_in_their_order` | ⏸ | — |
| Fuentes integradas: reglas, instrucciones del usuario (fijadas, skill, plan), HDP, evidencia, memorias, Knowledge, Thread, menciones, diffs, editor, espacio de trabajo, cuenta, entrega incierta | ✅ | ✅ | ⏸ | instrucciones del repositorio y Architecture como bloques propios (hoy las lee el motor con sus herramientas) |
| Historial, herramientas y resultados de herramientas | 🟡 parcial: por sus mecanismos propios, fuera del compilador (replay como contexto, definiciones diferidas, punteros) | ✅ | ⏸ | pasarlos por el compilador |
| Manifiesto en «Ver lo enviado» | ✅ | ✅ vitest `sentTurn.test.ts` | ⏸ | — |

## Optimización de tokens

| Capacidad | Implementada | Automatizada | Operativa real |
|---|---|---|---|
| **Deduplicación entre fuentes** (texto idéntico y bloques de código ya mostrados) — nuevo | ✅ | ✅ −21 % en un turno con un archivo citado desde tres fuentes | ⏸ |
| **Presupuesto adaptativo por modelo** (¼ de la ventana, 48k–400k caracteres) — nuevo | ✅ | ✅ `the_budget_follows_the_model_window` | ⏸ |
| No reenviar lo que la sesión ya tiene (`said`), también tras compactación medida o informada | ✅ | ✅ | ✅ uso normal (3.0.x) |
| Prefijo estable: el orden de las fuentes no cambia entre turnos | ✅ | ✅ | ⏸ |
| Caché del proveedor: se aprovecha la de cada CLI; no hay control propio | — | — | — |
| Definiciones de herramientas a demanda, resultados largos como puntero | ✅ (3.0.0) | ✅ | ✅ |
| Lo que no cabe se nombra y, si es legible, se apunta a su herramienta | ✅ | ✅ | ⏸ |
| Contabilidad: caracteres medidos; tokens estimados marcados como tales; tokens medidos (nuevos, caché lectura/escritura, salida) del proveedor; contexto acumulado por sesión | ✅ | ✅ | ✅ uso normal |

No se recortó ninguna instrucción para mejorar métricas.

## Continuidad avanzada

| Capacidad | Implementada | Automatizada | Operativa real |
|---|---|---|---|
| Cola persistente, retirados que no vuelven, mensajes pendientes que no se ejecutan antes | ✅ | ✅ | ⏸ |
| Steering Ledger: ofrecido → entregado → confirmado, solo hacia adelante | ✅ | ✅ | ✅ steer con CLI real (2.9.19); ⏸ en la app |
| Entrega incierta: aviso antes de repetir efectos | ✅ | ✅ | ⏸ |
| Pausa, cancelación, cuota agotada, pérdida de sesión | ✅ | ✅ | ⏸ |
| Cambio de modelo, cuenta y proveedor (replay + estado de git + cola + archivos) | ✅ | ✅ | ⏸ |
| **Progreso registrado y próxima acción inferida en el relevo** — nuevo | ✅ | ✅ `progress_is_read_from_the_record_and_the_next_action_is_said_as_an_inference` | ⏸ |
| **Circuito completo**: cola → entrega incierta → reinicio → cambio de cuenta y proveedor → compactación informada y medida → relevo | — | ✅ `a_conversation_survives_quota_restart_account_provider_and_compaction_without_losing_or_repeating` | ⏸ |
| Compactación estructurada: instrucciones a mitad de turno repetidas literales, HDP reenviado tras compactar, historial completo recuperable | 🟡 parcial: sin secciones separadas por tipo (objetivos, decisiones, evidencias) | ✅ | ⏸ |

No se promete ejecución exactamente una vez: «confirmado» significa recibido, no aplicado.

Reutilizar sesiones por cuenta **no se implementó**: la sesión de cada CLI vive en el directorio de su
cuenta, y el relevo (replay + estado + cola) ya lleva lo necesario sin arriesgar credenciales entre
cuentas. Solo se reconsideraría con una medición de ahorro real.

## Rendimiento medido en local (debug)

| Qué | Resultado |
|---|---|
| Compilar 200 bloques con redacción y dedup | 20–26 ms |
| Perfil HDP por turno | p50 12,9 ms, p95 46,5 ms (sin cambios) |
| Búsqueda de conocimiento | 37,8 ms por pregunta (3.0.5, índice real) |
| Hechos del relevo en este repositorio (387 archivos cambiados) | 450 ms fuera del hilo async, nota de 1 281 caracteres (`handoff_cost_on_this_repository`, ignorada) |

No se crearon servicios ni procesos nuevos.

## Validaciones reales pendientes (se cierran con el uso normal, sin otra ronda)

1. Un turno del chat del repositorio y uno de la app Chat con Claude: abrir «Ver lo enviado» y comprobar el manifiesto.
2. Cambiar de cuenta o de proveedor en una conversación con cambios y ver que la sesión nueva recibe «Progreso».
3. Una búsqueda en la que el modelo use `path` u `offset`.
4. Los criterios HDP 7.8, 11.6 y 12.4 (ver `hdp-maturity.md`).

## Estado de la iniciativa

Cierre funcional aceptado por el usuario el 2026-12-09. No hay más implementación, auditorías ni benchmarks en esta etapa. La validación operativa se hace durante el uso normal, sin llamadas experimentales, descargas de modelos ni consumo de cuota dedicado. **Criterios de publicación pendientes de HDP: 7.8, 11.6 y 12.4** (ver `hdp-maturity.md`).

## Defectos y mantenimiento evolutivo

- Context Compiler en Equipos, Flujos e Historias (hoy arman su contexto por su cuenta).
- Optimización de definiciones y resultados de herramientas dentro del compilador.
- Compactación estructurada por secciones separadas.
- Mejoras pendientes de Context Handoff: objetivo, decisiones técnicas y restricciones como bloques propios; relevo en la app Chat equivalente al del repositorio.

- Las fuentes de «Contexto usado» del editor se registran aunque la sesión ya tuviera ese bloque (comportamiento anterior, sin cambios).
- Flujos, equipos y el modo análisis de historias siguen ensamblando su contexto por su cuenta.
- `search_knowledge` del chat de espacio de trabajo todavía no acepta `path` ni `offset`.
