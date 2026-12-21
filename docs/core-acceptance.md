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

## Mantenimiento 3.0.22: contexto, continuidad y resultados

Seis cambios puntuales sobre lo existente, sin servicios ni índices nuevos. Las columnas significan lo mismo que arriba.

| Capacidad | Implementada | Automatizada | Operativa real |
|---|---|---|---|
| Uso de memorias = entrega efectiva (despacho, una vez por turno) o lectura explícita; seleccionar no cuenta | ✅ | ✅ `a_memory_counts_as_used_only_when_it_reaches_a_model_and_once` | ⏸ ver «Memorias entregadas» en «Ver lo enviado» |
| Estado de la búsqueda en Flujos (salida opcional «estado»), declarada en `flows/outputs`; el cable de errores conserva su significado al activarla o desactivarla | ✅ | ✅ `the_status_port_tells_an_empty_answer_from_an_incomplete_search`, `a_flow_routes_on_the_search_status`, `a_saved_knowledge_search_keeps_its_single_port_and_its_items`, `a_failed_search_follows_the_error_setting_with_or_without_the_status_port`, `turning_the_status_port_on_and_off_keeps_the_failures_wire_on_failures`, `more_or_fewer_switch_cases_keep_the_failures_wire_on_failures`, `a_saved_knowledge_flow_round_trips_without_the_status_port`, `a_node_after_the_status_port_is_checked_against_the_status`, `a_saved_search_is_read_with_one_port_and_the_status_port_once_on`; TS `spec.test.ts` (dos casos) | ⏸ |
| Definición junto a su consumidor por el mapa del código (un salto, tres evidencias, solo en lugares libres) | ✅ | ✅ `eval_case_python_two_file_question_is_answered_with_the_code_map`, `a_consumer_brings_its_own_definition_and_not_a_namesake`, `eval_bilingual_cases_before_and_after_the_code_map` | ⏸ |
| Continuidad por tarea de agente (memorias, catálogo, herramientas MCP, relevo con objetivo, decisiones, restricciones, intento fallido, evidencia vigente y pendiente; tras reiniciar) | ✅ | ✅ `two_tasks_keep_their_continuity_apart_across_agents_models_and_sessions`, `context::incident_tests` (paso 5) | ⏸ |
| Resultados: ejecutadas, verificables, verificadas, fallidas, vencidas, sin evidencia; cobertura y éxito con su denominador; veredicto sobre código que cambió = vencido | ✅ | ✅ `the_report_tells_the_four_endings_apart_and_retries_do_not_solve_more_tasks`, `coverage_and_success_have_their_own_denominators`, `a_verdict_about_an_older_version_of_the_code_is_stale_in_the_report`, `an_earlier_table_gets_the_root_column` | ⏸ |
| Presupuesto: HDP y bloque del agente local en su ventana real (4K–200K); ventana desconocida = 32K; obligaciones y petición nunca cortadas en silencio | ✅ | ✅ `everything_competes_for_an_8k_window_and_goes_in_order`, `the_local_agent_plans_its_profile_in_its_own_window`, `the_material_gives_way_before_the_compiled_obligations`, `a_heavy_turn_stays_in_the_block_s_budget_at_every_window`, `the_whole_window_is_accounted_for_from_4k_to_200k`, `the_window_comes_from_the_most_explicit_source_and_obligations_survive_every_size`, `the_local_agent_is_budgeted_by_its_own_window` | ⏸ |
| Circuito integral (índice incompleto → definición y consumidor → cambio de agente → check falla y pasa → aislamiento de la otra tarea) | — | ✅ `context::incident_tests` | ⏸ |

Contratos que cambian:

- `use_count`/`used_at` de las memorias ahora cuentan entregas y lecturas explícitas, no selecciones. Los contadores históricos se conservan.
- La operación `knowledge.search` de Flujos acepta `withStatus` y entonces responde `{passages, status}`. Sin ese argumento responde como siempre.
- Las memorias con ámbito `task` exigen una tarea de agente que exista en el proyecto, comprobado en cada lectura.
- Tabla nueva `turn_outcomes`, creada al iniciar, sin migración de datos. Solo guarda estados, tamaños, el digest de los archivos juzgados y su carpeta (`root`, para confirmar el veredicto al leer el informe). Viaja en el respaldo con el grupo «conversations»: el informe cuenta las tareas ejecutadas desde `activity_log`, que ya viajaba, y sin sus veredictos cada tarea restaurada se leería «sin evidencia». Un veredicto restaurado sobre archivos que este equipo no tiene se informa vencido.
- `ai_outcomes_report` pasa a ser asíncrono: lee los veredictos, suelta la base, calcula los digests actuales con git fuera del hilo principal y arma el informe. `Row` cambia `tasks`/`checked` por `executed`, `verifiable` y `without_evidence`.
- `context::compiler::Budget`: una ventana desconocida se planifica como 32K (antes 200K), la misma que HDP. El bloque del agente local recibe lo que su ventana deja tras la reserva de salida, la holgura de plantilla, `local_agent::FIXED_TOKENS` (herramientas e instrucciones, 4 000) y `REQUEST_TOKENS` (512): 8K → 3 360 caracteres (antes 12 288, que nunca llegaban enteros), 16K → 21 792, desde 32K sin cambio.
- `flows::outputs` declara los puertos que entregan otro ítem (`of_port`, `other_ports`): `flows_output_shapes` añade `ports`, y el constructor con IA y `flow_read` añaden `givesOnPort`. `flows::spec::reroute_outputs` (y `rerouteOutputs` en TS) mueve el cable de errores cuando un parámetro cambia la cantidad de salidas.
- La búsqueda de Flujos con la salida de estado ya no convierte un error en un ítem de estado: el error sigue «Si falla».
- `knowledge::relate` solo ocupa lugares libres de la respuesta (antes podía desplazar el último resultado).
- En el agente local, el perfil HDP viaja en el prompt de sistema y ahora se descuenta del presupuesto del bloque compilado (`Compiler::reserve`). El mapa del proyecto toma lo que dejan las instrucciones, las obligaciones y la petición, o no va (`local_agent::map_room`). Antes exigía 3 000 caracteres aunque no cupieran.
- Crear una memoria `task` exige que la tarea del run sea del proyecto de su carpeta, igual que leerla.

Brechas de continuidad que necesitan una decisión de producto (no implementadas):

| Superficie | Identidad de tarea hoy | Qué haría falta |
|---|---|---|
| Agents (tareas, cadenas, la realización de Historias) | ✅ `agent_tasks.id`, por `conversation_id` y proyecto | — |
| Equipos (miembros, chat de equipo, colaboración) | ✅ cada miembro es una tarea de agente | Un objetivo común del equipo, por encima de las tareas de cada miembro |
| Chat de repositorio | ✗ | Asociar explícitamente una conversación a una tarea, con la UI para hacerlo y deshacerlo |
| Chat (app) | ✗ | Lo mismo, y decidir qué proyecto manda cuando la conversación no tiene uno |
| Flujos (nodo Agente) | ✗ (`flow:` por nodo) | Un parámetro «Tarea» con lista de tareas del proyecto, autorizado por quien edita el flujo |
| Historias (revisión y generación) | ✗ (acciones de una vez) | No aplica mientras sean acciones de una sola vez |

Fallos de herramientas: `ai_tool_audit` guarda resultado y código de salida con `run_ref`, pero solo para las herramientas del agente local (`tool_gateway`). Ni `activity_log` ni `turn_outcomes` guardan el `run_id` del turno, y las herramientas internas de las CLI solo quedan como líneas de texto en `trace`. Relacionarlos con exactitud exigiría guardar el `run_id` por turno y cubriría solo al agente local.

### Revisión final y cierre funcional (2026-12-21)

El usuario aceptó el cierre funcional de esta intervención. No se abre otra ronda ni se agregan funciones. La revisión final del diff completo comprobó seis puntos.

**1. Cambios previos del repositorio.** Se conservan: el salto de versión a 3.0.22 en `package.json`, los README, `NoticeCard.css`, `NotificationPopups.tsx` y `ProvidersSection.tsx`. Los archivos tocados en esta intervención solo cambian en las líneas de su arreglo, sin reformatear nada ajeno.

**2. Migraciones y respaldos con instalaciones existentes.**
- `turn_outcomes` se crea en cada arranque con `CREATE TABLE IF NOT EXISTS` (`migrations::add_ai_usage`, sin retorno anticipado). Una tabla anterior sin `root` la recibe con un `ALTER` protegido (`an_earlier_table_gets_the_root_column`).
- Un respaldo anterior que no trae la tabla se restaura igual: solo se tocan las tablas que el archivo trae.
- Un respaldo nuevo restaurado en una versión que no conoce una columna, o la tabla entera, descarta esas columnas (`known_columns`).
- La memoria `task_ref` usa la columna de la migración 5707, que ya existía. No hay migraciones de datos.
- `backup::` pasa entero.

**3. Permisos, aislamiento por tarea, solo local y HDP: sin regresiones.**
- Notas: el permiso y la vigencia se validan con la misma regla que `read_note`.
- Las memorias `task` exigen `task_ref` y una tarea del proyecto, al leerlas y al crearlas.
- Las piezas `LocalOnly` siguen retenidas hacia la nube en el compilador.
- El agente de Flujos en carpeta temporal recibe solo las tres consultas del workspace.
- El perfil HDP sigue entrando como obligación (`Mandatory`) en la nube y en el prompt de sistema del agente local.
- Pruebas: `ai_memory::`, `knowledge::`, `context::`, `standards::`, `flows::`, `codemap::`, `harness::`, `local_agent::`, `hybrid::` y la batería completa.

**4. Presupuesto de 8K con todo compitiendo por espacio.**

La revisión encontró un defecto concreto, y se corrigió. En un turno local de 8K, el perfil HDP y el mapa del proyecto iban en el prompt de sistema sin descontarse del bloque compilado, y el mapa exigía 3 000 caracteres aunque no hubiera lugar. Con un perfil HDP completo, el prompt de sistema llegaba a 2 701 tokens de los 2 533 que dejan las herramientas: la petición del usuario y sus reglas se recortaban enteras, mientras el manifiesto las daba por enviadas.

Arreglo:
- El bloque descuenta el texto HDP que viaja aparte (`Compiler::reserve`).
- El mapa toma solo lo que queda tras la petición y el margen del material (`map_room`). Con menos de 1 000 caracteres no va: `list_files` y `find_files` siguen llegando a los archivos.

`everything_competes_for_an_8k_window_and_goes_in_order` compite con reglas y plan (obligatorios), archivo mencionado (esencial), memorias y conocimiento (relevantes), catálogo de memorias (complementario), hilo (recuperable), mapa y una conversación larga, con tres tamaños de perfil HDP:

| HDP en el sistema | Presupuesto del bloque | Va | Queda nombrado como no adjuntado | Total |
|---|---|---|---|---|
| ninguno | 3 360 | reglas, plan, mención, memorias, conocimiento | catálogo, hilo | 8 006 / 8 192 |
| 1 536 caracteres | 1 824 | reglas, plan, mención | memorias, conocimiento, catálogo, hilo | 8 006 / 8 192 |
| 3 072 (toda la cuota) | 288 | reglas, plan (se informa sobre presupuesto) | todo lo demás | 8 006 / 8 192 |

En los tres casos:
- las obligaciones llegan enteras;
- la petición nunca se corta;
- el mapa y la conversación repetida ceden, y el corte se le dice al modelo.

Una tarea con una petición corta conserva su mapa completo.

**5. 32K solo como respaldo.** `Budget::for_model` usa, en orden:
1. la ventana que la CLI informó en una corrida real (`ai::record_context_window`);
2. la tabla de familias (`ai::context_window_for`);
3. solo si no hay ninguna de las dos, 32K.

El agente local usa la ventana que el usuario configuró. Lo cubre `the_window_comes_from_the_most_explicit_source_and_obligations_survive_every_size`: un id desconocido da 48 000 caracteres; `claude-haiku-4-5`, 200 000; el mismo id tras informar 128K, 128 000.

**6. p95 del mapa del código.** Se obtiene con la prueba existente `eval_bilingual_cases_before_and_after_the_code_map` (`--nocapture`, 40 repeticiones intercaladas, 11 casos, tres corridas), en build de depuración:

| | p50 | p95 |
|---|---|---|
| Sin mapa | 360–470 µs | 705–1 077 µs |
| Con mapa (`relate`) | 410–556 µs | 930–1 289 µs |

Precisión y cobertura sin cambio (79,2 % y 100 %). Los dos casos con homónimos pasan de 1/2 a 2/2. El p95 es ruidoso; el costo de `relate` es real (el control A/A da ±4 µs) y se acepta porque es de microsegundos.

#### Limitaciones aceptadas

- Un agente local de 4K no alcanza ni a herramientas, instrucciones y petición: la corrida termina con un motivo explícito, no se corta en silencio.
- En 8K con un perfil HDP completo, las memorias y el conocimiento no caben: quedan nombrados y el modelo los pide con `recall` o `search_knowledge`. En 8K el mapa del proyecto casi nunca va junto a un bloque lleno.
- `FIXED_TOKENS` (4 000) es una estimación alta de las herramientas y las instrucciones, no una medición del tokenizador del modelo.
- Una ventana desconocida se planifica como 32K. Un modelo grande sin datos recibe menos contexto adjunto del que podría, y lo pide con sus herramientas.
- `hybrid::runtime::known_window`, la ventana que informa un servidor local, solo alimenta el indicador, no `Budget::for_model`.
- `knowledge::relate` cuesta ~50 µs de p50 y en este corpus no mejora la precisión global; ayuda en los casos con homónimos.
- Al fusionar respaldos de dos equipos, una fila de `turn_outcomes` con el mismo id entero se reemplaza. Es el mismo criterio que `agent_chain_laps`.
- Los fallos de herramientas solo se relacionan con su turno en el agente local (`ai_tool_audit`).
- Antigravity y Grok fuera de ACP no reciben conocimiento en carpetas temporales.
- El nodo «Modelo local» de Flujos no cambió.
- Chat de repositorio, app Chat, Flujos e Historias no tienen identidad de tarea (ver la tabla de brechas de continuidad).
- Nada de esta intervención se probó en la app real ni con proveedores reales. Todo se verificó con pruebas deterministas y proveedores simulados.

#### Oportunidades de evolución (sin compromiso de fecha)

- Asociar explícitamente una conversación del chat de repositorio, o de la app Chat, a una tarea de agente, con una UI para hacerlo y deshacerlo.
- Un parámetro «Tarea» en el nodo Agente de Flujos, con la lista de tareas del proyecto.
- Un objetivo común de Equipos por encima de las tareas de cada miembro.
- Guardar el `run_id` por turno para relacionar los fallos de herramientas con su resultado.
- Usar la ventana informada por el servidor local (`known_window`) antes del respaldo de 32K para OpenCode o Cline con modelos locales.
- Medir el tokenizador real del modelo local en vez de estimar a 3 caracteres por token.
- Context Compiler en Equipos, Flujos e Historias, ya listado arriba.

#### Pruebas manuales de aceptación (uso normal de la app)

Se hacen con datos propios, sin cuentas de producción ajenas.

1. **Chat de repositorio con Claude**: hacer una pregunta sobre el código y abrir «Ver lo enviado». Las reglas y el perfil HDP aparecen como enviados, y lo que no cupo aparece nombrado.
2. **Agente local con ventana de 8K** (Ajustes › Motores de IA › Modelo local), en un repositorio con estándares HDP: hacer una pregunta larga. La respuesta trata la pregunta completa, y el registro de la corrida muestra «project map left out» cuando no cabe.
3. **Agente local con 16K o más**: la misma pregunta lleva el mapa del proyecto.
4. **Nota editada sin reindexar**: buscar en el chat. No aparece el pasaje viejo y sí el aviso de leerla con `read_note`.
5. **Nota compartida y luego des-compartida** a otro workspace: ya no aparece en sus búsquedas.
6. **Memoria de tarea**: crearla desde una tarea de Agents. Aparece en esa tarea y no en otra tarea ni en el chat del repositorio.
7. **Flujos, búsqueda de conocimiento**: activar «estado», conectar el cable de errores, desactivarlo. El cable sigue en «Si falla», y una búsqueda que falla sigue la configuración de error (detener, continuar, salida de error, reintentos).
8. **Flujos, nodo Agente en carpeta temporal**: preguntar algo del workspace. Responde con `search_knowledge`, `read_note` o `recall`, y no puede escribir.
9. **Resultados** (Ajustes › Uso): ejecutar una tarea con verificación, cambiar un archivo juzgado y volver al informe. La tarea pasa a «vencida», y cobertura y éxito muestran su denominador.
10. **Reiniciar la app** con una tarea verificada: el relevo y «work state» siguen mostrando el último veredicto.
11. **Respaldo**: exportar, restaurar en modo Reemplazar y en modo Fusionar. El informe de resultados conserva las tareas y sus veredictos.
12. **Restaurar un respaldo anterior a 3.0.22**: termina sin error, y el informe muestra las tareas como «sin evidencia».
13. **Commit o PR pedido al chat**: sin firma de IA mientras `ai_sign_commits_prs` esté apagado.
14. **Avisos con varios botones**: quedan en una sola fila sin ensancharse de más.
