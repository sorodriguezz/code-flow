# HDP: matriz de madurez (congelada el 2026-12-09, cierre el 2026-12-09)

Hay 97 criterios en 12 dimensiones. Los criterios quedan **congelados**: no se reescriben para que algo pase. Si uno resulta mal planteado, se agrega uno nuevo y se explica el cambio; el original no se borra. En el cierre no se agregó ni se quitó ninguno, así que los denominadores son los mismos. Lo que queda abierto y no es crítico pasa a [mantenimiento evolutivo](#mantenimiento-evolutivo).

**Leyenda:**

- **Estado:** ✅ cumplido con evidencia en el repositorio (prueba, código o medición) · 🟡 parcial · ❌ no cumplido · ⏸ bloqueado por una decisión o un recurso externo.
- **⚠ Crítico:** un crítico fallido impide que la dimensión llegue a 100, pase lo que pase con el resto. Un crítico no se compensa con otros.
- **Sin compensación:** el porcentaje de una dimensión es la proporción de sus criterios cumplidos, contando 0,5 cada parcial. Con un crítico no cumplido, la dimensión se reporta con su porcentaje y la marca «tope», y no puede declararse completa. Tampoco puede declararse completa con una capacidad no verificada, una integración ausente o una limitación oculta.
- **Sin 100 experimental sin validación externa:** el cumplimiento observado (indicador 6) no se mide sin ejecuciones con modelos reales. Esas ejecuciones necesitan presupuesto aprobado.
- **Columnas:**
  - La dimensión es la sección y el número antes del punto en el Id.
  - **Prueba** nombra la prueba del crate que lo demuestra. Si la celda dice «—», la evidencia es código o una medición.
  - **Bloqueo** dice qué impide cerrarlo.
  - **Acción** dice el paso siguiente.

## Tres cosas que no se mezclan

| Qué | Pregunta que responde | Dónde |
|---|---|---|
| **Madurez del motor** | ¿Hace HDP lo que dice: aplicabilidad, entrega, retención, continuidad, verificación, persistencia? | dimensiones 1, 3–10 |
| **Cobertura de la biblioteca** | ¿Cuántas reglas hay, de qué dominios, con qué respaldo y cuántas se pueden verificar solas? | dimensión 2, indicadores 2 y 5, [auditoría](hdp-rule-audit.md) |
| **Cumplimiento observado** | ¿Cumple un modelo real las reglas cuando las recibe? | dimensión 12, indicador 6: **no medido** |

Un motor maduro no dice nada sobre si los modelos cumplen. Y una biblioteca grande no dice nada sobre si se verifica.

## Seis indicadores separados

No se suman entre sí.

| # | Indicador | Valor | Cómo se obtiene |
|---|---|---|---|
| 1 | Motor (dimensiones 1, 3–6 y 10) | 1, 4 y 10 al 100; 3, 5 y 6 al 94 | pruebas del crate |
| 2 | Cobertura global de la biblioteca | 289 reglas, **150 obligatorias** (167 → 151 en la auditoría, 151 → 150 en el cierre), 36 dominios, 42 estándares. 203 de 362 fuentes verificadas | `validate-units.mjs --inventory`; [hdp-rule-audit.md](hdp-rule-audit.md) |
| 3 | Cobertura del perfil (lo que aplica a un repositorio dado) | repositorio TypeScript: 232 reglas aplicables de 34 estándares; primer turno con 22 obligatorias, 97 condicionales y 18 recomendadas | `profile_latency_on_synthetic_catalogs` |
| 4 | Proveedores | 8 motores × 9 capacidades. `real-cli`: «dirigir un turno» (claude, codex, gemini) y la retención de opencode (CLI real con una API de modelo guionada); ninguna es `installed-app` | `standards::capabilities`; [matriz por proveedor](#proveedores) |
| 5 | Verificadores | 24 registrados: 4 check, 2 policy, 5 diagnostic, 12 structural, 1 contextual. 163 de 289 reglas tienen al menos uno automatizado. **Contra el oráculo: 1 de 29 roturas detectada** | `unit-contract.json › verifiers`, inventario, [oráculo](#verificación-contra-el-oráculo) |
| 6 | Cumplimiento observado | **no medido** | brazos A/N/V del laboratorio con modelos reales (⏸ presupuesto, [plan](#piloto-del-laboratorio-plan-y-presupuesto-sin-ejecutar)) |

## Dimensiones

| # | Dimensión | Criterios | ✅ | 🟡 | ❌/⏸ | % | ¿Completa? |
|---|---|---|---|---|---|---|---|
| 1 | Contrato de reglas | 8 | 8 | 0 | 0 | 100 | sí |
| 2 | Biblioteca y cobertura | 8 | 5 | 3 | 0 | 81 | no |
| 3 | Aplicabilidad | 9 | 8 | 1 | 0 | 94 | no |
| 4 | Precedencia y excepciones | 8 | 8 | 0 | 0 | 100 | sí |
| 5 | Entrega y presupuesto | 9 | 8 | 1 | 0 | 94 | no |
| 6 | Deduplicación y continuidad | 9 | 8 | 1 | 0 | 94 | no |
| 7 | Superficies y proveedores | 9 | 7 | 1 | 1 | 83 | no (tope: crítico 7.8) |
| 8 | Verificación | 10 | 8 | 2 | 0 | 90 | no |
| 9 | Evidencia y ratchet | 8 | 7 | 1 | 0 | 94 | no |
| 10 | Persistencia | 6 | 6 | 0 | 0 | 100 | sí |
| 11 | Experiencia de uso | 6 | 4 | 1 | 1 | 75 | no (tope: crítico 11.6) |
| 12 | Laboratorio y rendimiento | 7 | 2 | 2 | 3 | 43 | no (tope: crítico 12.4) |

**Cambios del cierre (2026-12-09):**

| Criterio | Antes | Ahora | Por qué |
|---|---|---|---|
| 2.6 | 🟡 | 🟡 | de los 45 MUST sin fuente externa: 1 con fuente leída, 21 con el invariante reproducido en una prueba local, 1 bajado a SHOULD; 22 son convención o política (decisión documentada) |
| 3.8 | 🟡 | ✅ | los símbolos cambiados y sus usos (CodeMap) entran en la evidencia y en la atribución de diagnósticos |
| 4.8 | 🟡 | ✅ | fecha de expiración opcional; una excepción vencida deja de aplicar |
| 5.5 | ✅ | ✅ | se encontró y corrigió un defecto: en opencode por ACP el turno retenido corría con el agente normal y escribía por ruta absoluta (ver [Defectos del cierre](#defectos-encontrados-en-el-cierre)) |
| 7.9 | ❌ | ✅ | pre-intercepción de contenido en Claude con permisos, ACP y el agente local: lo demostrado se rechaza una vez, lo posible solo advierte |
| 8.7 | 🟡 | ✅ | los 11 detectores con casos positivo, negativo, de excepción e incierto |
| 9.8 | 🟡 | ✅ | caché en memoria por check, con reutilización declarada y clave completa |
| 11.5 | ❌ | ✅ | sección «Motores» en Ajustes › HDP › Reglas |
| 12.1 | ✅ | ✅ | medido también con 8 conversaciones a la vez |

**Cambios de la revisión anterior:**

| Criterio | Antes | Ahora | Por qué |
|---|---|---|---|
| 2.6 | 🟡 | 🟡 | quedan 127 reglas sin fuente verificada (antes 171) |
| 2.7 | ❌ | 🟡 | auditoría regla por regla hecha, pero por un agente y no por una persona |
| 6.6 | 🟡 | ✅ | el panel también abre una sesión nueva |
| 7.6 | 🟡 | ✅ | seis niveles de evidencia en lugar de dos |
| 12.7 | ❌ | 🟡 | medido con caracteres/3, sin tokenizador ni modelo real |

**Por qué 1 y 10 están al 100.** Cada criterio tiene una prueba del crate que lo ejercita, y la suite completa pasa (ver [Pruebas](#pruebas-del-cierre)). No dependen de una CLI, de un modelo ni de la app instalada: son propiedades del contrato y del almacenamiento, que se demuestran por completo en el crate. Las demás dimensiones dependen de algo de fuera, y por eso no se pueden cerrar igual.

### 1. Contrato de reglas

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 1.1 | Cada regla tiene id, versión, severidad, autoridad, enunciado, aplicabilidad, verificación y fuentes | ⚠ | ✅ | `rules::Rule` con `deny_unknown_fields`; contrato v2 | `a_complete_rule_has_no_problems_and_a_stable_hash` | — | — |
| 1.2 | Severidad y autoridad coherentes (MUST exige invariant, policy o convention) | ⚠ | ✅ | `Rule::problems`; cada revisión se ajusta a su base | `a_rule_that_breaks_the_contract_says_how`, `a_review_is_held_to_what_its_basis_claims` | — | — |
| 1.3 | Hash de contenido reproducible sobre los campos que obligan, sin normalizar espacios | ⚠ | ✅ | el estado por omisión no entra en el hash; suspender sí lo cambia; las notas de revisión y el porqué no | `rust_and_javascript_agree_on_rules_and_their_hashes` | — | — |
| 1.4 | Rust y JS aceptan y rechazan lo mismo | ⚠ | ✅ | 26 variantes: 7 aceptadas (acento descompuesto, emoji, tabulador, `all`+`any`, suspendida con revisión, `active` explícito, válida) y 19 rechazadas | ídem | — | — |
| 1.5 | Duplicados, referencias colgantes y ciclos de supersesión detectados | ⚠ | ✅ | comprobación de la biblioteca | `the_library_check_finds_duplicates_dangling_references_and_supersession_cycles` | — | — |
| 1.6 | Una regla rechazada se informa, nunca se descarta en silencio | ⚠ | ✅ | perfil «Rules CodeFlow refused to load» | `a_rule_the_library_refuses_is_named_in_the_profile_not_dropped`, `a_unit_that_fails_the_contract_is_refused_out_loud` | — | — |
| 1.7 | Límite de longitud del enunciado (280 recomendado, 480 de tope) | | ✅ | `Rule::problems` y `advisories` | `a_long_statement_is_advised_against_and_one_past_the_cap_is_refused` | — | — |
| 1.8 | Una sola representación: el contrato v2 extendido, no un tercer formato | | ✅ | `unit-contract.json › rules`, leído por Rust y por el validador JS | `rust_and_javascript_validators_agree` | — | — |

### 2. Biblioteca y cobertura

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 2.1 | Entre 250 y 300 reglas en la primera entrega, en cinco olas | | ✅ | 289 reglas (ola 1: 25; olas 2–5: 264) | — | — | no ampliar en esta etapa |
| 2.2 | Toda la biblioteca valida | ⚠ | ✅ | `validate-units.mjs` → all valid | `every_builtin_standard_parses_and_is_short` | — | — |
| 2.3 | Las 41 unidades existentes se reutilizan; ninguna se reescribe | | ✅ | cuerpos intactos; reglas en la cabecera | — | — | — |
| 2.4 | Cada fuente dice si fue verificada, y solo es «verified» si se leyó | ⚠ | ✅ | 202 de 362 fuentes verificadas; el resto `unverified` o `policy` | `every_shipped_rule_was_reviewed_and_no_critical_one_rests_on_an_unverified_claim` | — | — |
| 2.5 | Inventario de cobertura global y por dominio | | ✅ | `--inventory` | — | — | — |
| 2.6 | Cada obligación respaldada por al menos una fuente externa verificada | | 🟡 | cierre: de los 23 MUST con justificación técnica, 1 con fuente leída (IDEMK-006), 21 con el invariante reproducido en local y 1 bajado a SHOULD (MIGR-003); las 22 de convención o política conservan su decisión documentada | `reproduced_musts` | las convenciones de CodeFlow no tienen fuente externa posible | mantenimiento evolutivo |
| 2.7 | Revisión técnica independiente de las reglas | | 🟡 | [hdp-rule-audit.md](hdp-rule-audit.md): las 289 clasificadas; 16 bajadas de severidad, 167 → 151 MUST; dudas resueltas; IDEMC-005 con fuente | `every_shipped_rule_was_reviewed_and_no_critical_one_rests_on_an_unverified_claim` | la hizo un agente, no una persona ajena | revisión por una persona de las 52 críticas sin fuente externa |
| 2.8 | Cobertura de los lenguajes del producto (TS, Rust, Java, Python, React, NestJS, Node) | | 🟡 | todos tienen reglas; faltan Go, C# y Kotlin | — | decisión: no ampliar la biblioteca todavía | ola posterior |

### 3. Aplicabilidad

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 3.1 | Tres valores (aplicable, no aplicable, incierta) con razones | ⚠ | ✅ | `applicability::classify` | `a_rule_applies_when_every_condition_is_seen_and_is_uncertain_while_its_operation_may_still_come` | — | — |
| 3.2 | Stack, paquetes y versiones resueltas | ⚠ | ✅ | — | `versions_and_exclusions_decide_against_the_rule`, `an_alias_that_resolved_to_two_versions_is_flagged` | — | — |
| 3.3 | Archivos activos, mencionados y tocados | | ✅ | `active::material` | `operations_come_from_the_request_the_files_and_the_code` | — | — |
| 3.4 | Operaciones detectadas en la pregunta, las rutas y el código añadido | ⚠ | ✅ | — | ídem | — | — |
| 3.5 | Cambio de aplicabilidad durante el trabajo, sin que cambie HEAD | ⚠ | ✅ | — | `an_operation_that_appears_during_the_work_changes_the_profile_on_the_same_head` | — | — |
| 3.6 | Obligaciones sin embeddings (los MUST no dependen del modelo semántico) | ⚠ | ✅ | — | `universal_obligations_are_mandatory_without_any_embedder_and_operations_stay_conditional_until_seen` | — | — |
| 3.7 | Símbolos del CodeMap en la evidencia | | ✅ | `active::material` (outline) | — | — | — |
| 3.8 | Dependientes del CodeMap para la verificación incremental | | ✅ | `codemap::Snapshot::usages` de los símbolos cambiados → `changed_symbols` y `dependents` en la evidencia; un diagnóstico en un dependiente se atribuye como posible. Sin mapa construido, sigue sobre el diff y lo dice en `limitations` | pruebas de `standards::verifiers` (mapa real: `cart.ts` entra, `other.ts` no) | — | — |
| 3.9 | Arquitectura y alcance de requisitos como evidencia | | 🟡 | el digest de arquitectura entra en el hash; el alcance de requisitos no es una condición | — | — | condición `requirement` en el contrato |

### 4. Precedencia y excepciones

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 4.1 | El texto incidental del repositorio nunca desactiva un MUST | ⚠ | ✅ | — | `repository_text_never_relaxes_an_invariant_but_an_approved_exception_does` | — | — |
| 4.2 | Las reglas del repositorio relajan solo convenciones y recomendaciones | ⚠ | ✅ | reglas núcleo 1 y 4 | ídem | — | — |
| 4.3 | Conflictos resueltos por autoridad, severidad y especificidad, o visibles sin resolver | ⚠ | ✅ | — | `conflicts_resolve_by_authority_then_severity_then_specificity_or_stay_open` | — | — |
| 4.4 | Excepciones con alcance y motivo, aprobadas por una persona; sin alcances globales | ⚠ | ✅ | el catálogo bloquea `harness_approve_exception` para el modelo | `an_exception_is_scoped_explained_and_about_a_known_rule`; vitest «never lets a model lift its own HDP hold or approve its own exception» | — | — |
| 4.5 | La excepción viaja con su regla en el perfil | | ✅ | — | `an_approved_exception_travels_with_its_rule_and_a_turned_off_standard_is_said` | — | — |
| 4.6 | En la verificación, la excepción produce el estado «valid-exception» | | ✅ | — | `a_candidate_is_judged_rule_by_rule_with_honest_states` | — | — |
| 4.7 | Las excepciones se gestionan en la UI y se respaldan | | ✅ | Ajustes › HDP › Reglas | `covers_every_table` | — | — |
| 4.8 | Excepciones con caducidad | | ✅ | columna `expires_at` (migración aditiva); vencida → no aplica en verificación, perfil ni consultas; una fecha ilegible cuenta como vencida; se sigue viendo, tachada | `an_expired_exception_is_listed_but_no_longer_applies`, `an_unreadable_stored_expiry_counts_as_passed`, `a_database_from_before_the_expiry_column_gains_it_and_keeps_its_exceptions` | — | — |

### 5. Entrega y presupuesto

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 5.1 | La entrega obligatoria no depende de `standards_get` | ⚠ | ✅ | el perfil viaja con el turno en chat, panel, flujos y agente local | `the_normative_pilot_delivers_the_chat_profile_and_corrects_only_from_verification` | — | — |
| 5.2 | El presupuesto se reserva primero a las obligaciones; lo opcional se quita antes | ⚠ | ✅ | `render`: Full → Compact → Compact desnudo → Partial | `obligations_never_drop_silently_when_the_context_is_small_and_strict_mode_holds_writes` | — | — |
| 5.3 | La cobertura incompleta nombra cada obligación que faltó | ⚠ | ✅ | — | ídem | — | — |
| 5.4 | Presupuesto semántico distinto del límite físico del contexto | | ✅ | `Limits::chars` | ídem | — | — |
| 5.5 | En modo estricto no se escribe con cobertura incompleta | ⚠ | ✅ | impuesta en claude, codex, grok y el agente local; en opencode, agente propio con todas las herramientas denegadas (CLI real 2.4.6 con API guionada). En gemini/agy y cline la carpeta vacía **no es aislamiento** y en custom no hay retención: queda el aviso de brecha (`note_breach`) | `a_held_turn_leaves_no_way_to_change_the_files_on_any_engine` (ahora también por ACP), `a_text_only_turn_over_acp_runs_as_the_text_agent_with_every_tool_denied`, `a_text_only_turn_is_refused_every_tool_it_asks_for`, `the_read_only_hold_says_how_it_is_kept_on_each_engine` | agy y cline sin observar con la CLI real | probar en la app real (11.6) |
| 5.6 | La persona puede continuar a sabiendas, sin que el trabajo se presente como conforme | | ✅ | `decide_incomplete`: solo cubre lo que faltaba, queda en `hdp_decisions` y el modelo no puede tomarla | `continuing_with_incomplete_coverage_is_a_recorded_decision_about_what_was_missing`; vitest del catálogo | — | — |
| 5.7 | Segmentación de un perfil que no cabe en varios turnos | | 🟡 | no se segmenta; se compacta y se nombra lo que falta | — | — | segmentar solo si un repositorio real llega a Partial |
| 5.8 | Las recomendadas pasan a ids cuando son muchas | | ✅ | `MAX_RECOMMENDED_LINES` | — | — | — |
| 5.9 | Las condicionales conservan sus ids en el nivel compacto | ⚠ | ✅ | `conditional_ids` | `obligations_never_drop_silently…` | — | — |

### 6. Deduplicación y continuidad

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 6.1 | Identidad de la entrega: espacio de trabajo, conversación, alcance, proveedor, cuenta, sesión, generación y revisión | ⚠ | ✅ | `hdp_deliveries`, `HELD` | `only_the_session_that_received_the_profile_is_believed_to_hold_it` | — | — |
| 6.2 | Una sesión que ya tiene el perfil no lo recibe otra vez | | ✅ | — | `a_resumed_session_gets_nothing_again_then_a_delta_and_after_a_compaction_everything` | — | — |
| 6.3 | Delta con listas explícitas (añadidas, modificadas, reemplazadas, retiradas, ya no aplican) | ⚠ | ✅ | `active::delta` | `an_obligation_that_changes_between_turns_is_said_by_name`, `a_rule_the_next_question_no_longer_names_stays_conditional_and_is_not_said_to_be_gone` | — | — |
| 6.4 | Una compactación reportada (`compact_boundary`) o medida abre una generación nueva | ⚠ | ✅ | — | `a_compaction_the_engine_reports_starts_a_new_generation_even_without_a_figure`, `an_interrupted_turn_and_a_compaction_during_one_leave_nothing_believed_held` | — | — |
| 6.5 | Un delta respondido por otra sesión cuenta como perdido | ⚠ | ✅ | — | `a_delta_answered_by_another_session_is_not_believed_held` | — | — |
| 6.6 | La inversión de severidad reconstruye la sesión | ⚠ | ✅ | chat: sesión nueva; panel: marca de reconstrucción que toma el turno siguiente | `a_rule_that_flips_from_must_to_must_not_rebuilds_the_session`, `a_rebuild_mark_is_taken_by_the_next_turn_and_only_by_it` | — | — |
| 6.7 | Una entrega solo se confirma cuando respondió la misma sesión | ⚠ | ✅ | `settle` | `an_attempt_is_confirmed_only_once_and_never_after_it_was_lost` | — | — |
| 6.8 | El traspaso lleva el estado del perfil y de la verificación | | ✅ | `claude_cmd::work_state`, `context::handoff` | — | — | — |
| 6.9 | Compactación detectada en proveedores distintos de Claude | | 🟡 | codex (app-server) y grok informan el contexto y su caída abre generación; gemini, opencode, cline y custom no informan nada | — | los motores no exponen compactación | releer los eventos ACP cuando cambie su versión |

### 7. Superficies y proveedores

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 7.1 | Chat de repositorio y de espacio de trabajo | ⚠ | ✅ | `chat_cmd`; `grant_chat_access` | `a_held_turn_leaves_no_way_to_change_the_files_on_any_engine` | — | — |
| 7.2 | Panel, equipos, historias e híbridos | ⚠ | ✅ | `claude_cmd::send_chat_message` | `a_rebuild_mark_is_taken_by_the_next_turn_and_only_by_it` | — | — |
| 7.3 | Nodos de IA de flujos con repositorio | | ✅ | `flows::ai_host::cli` | — | — | — |
| 7.4 | Agente local | | ✅ | contexto protegido; `placement_refusal` en `write_file` | `a_held_chat_turn_tries_every_way_to_change_a_file_and_none_works` | — | — |
| 7.5 | Los chats que no son de ingeniería no reciben HDP | | ✅ | solo con un repositorio con HDP activo | — | — | — |
| 7.6 | Matriz de capacidades con su nivel de evidencia | | ✅ | 9 capacidades × 8 motores, 6 niveles | `nothing_is_claimed_beyond_what_was_seen_and_no_engine_promises_prevention_of_content`, `the_read_only_hold_says_how_it_is_kept_on_each_engine` | — | — |
| 7.7 | Ninguna superficie integrada solo con un puntero | | 🟡 | el MCP sin chat (Claude Code abierto aparte) recibe solo `POINTER` | `the_pointer_names_hdp_and_stays_short` | Claude Code corta las instrucciones MCP a 4096 caracteres | — |
| 7.8 | Al menos una capacidad observada con la CLI real en la app | ⚠ | ⏸ | «dirigir» se observó con la CLI real fuera de la app (claude, codex, gemini; 2026-12-01) | — | no se ejecutó la app instalada con una CLI | probar un turno retenido y un delta en la app con Claude |
| 7.9 | Pre-intercepción de reglas en algún proveedor | | ✅ | líneas nuevas de Write/Edit/MultiEdit en Claude con permisos y en el agente local; por ACP (gemini, opencode) solo advierte, porque su «no» no lleva motivo y opencode corta el turno. Solo `tls-verification-off` (en código, fuera de pruebas) y `ts-suppression` pueden demostrar; lo demás advierte. No es prevención: las rutas no controladas están documentadas | `the_checks_before_a_write_are_the_verifiers_own_detectors`, `a_match_that_is_not_product_code_is_a_warning_not_a_refusal` y otras 13 de `standards::tools` | sin CLI real ni app: solo pruebas del crate; las ramas contra un proyecto real, por inspección | probar en la app real (11.6) |

### 8. Verificación

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 8.1 | Ocho estados por regla | ⚠ | ✅ | `RuleState` | `a_candidate_is_judged_rule_by_rule_with_honest_states` | — | — |
| 8.2 | Detección ≠ violación: las coincidencias son «posibles» | ⚠ | ✅ | SQL → partial | ídem | — | — |
| 8.3 | Ausencia de patrón ≠ aprobado | ⚠ | ✅ | `state_of`: partial sin coverage full; incierto → not-checked | `a_rule_conditioned_on_a_package_is_verified_and_an_unsettled_one_is_said_not_checked` | — | — |
| 8.4 | Reutiliza los checks del proyecto; no hay un segundo linter | ⚠ | ✅ | `check:*` sobre `harness::verify` | `a_failed_check_demonstrates_a_violation_and_passing_ones_only_settle_fully_covered_rules` | — | — |
| 8.5 | No cambia configuraciones de ESLint, Clippy ni TS | ⚠ | ✅ | solo lee su salida | `a_diagnostic_verifier_runs_only_when_a_linter_ran_and_a_clean_run_is_not_a_miss` | — | — |
| 8.6 | Lo que no se puede verificar queda not-checked o not-automatable | ⚠ | ✅ | `TEST-002`, `TEST-004` | `a_rule_the_change_made_applicable_is_judged_on_that_candidate_and_a_suspended_one_is_not` | — | — |
| 8.7 | Pruebas positivas, negativas, de excepción e inciertas por detector | | ✅ | los 11 detectores, cuatro casos cada uno; un incierto nunca es «demostrado» | `detectors_match_the_pattern_and_respect_their_context` y la prueba por detector de `verifiers/tests.rs` | — | — |
| 8.8 | Los verificadores declaran su alcance (símbolo, archivo, módulo, repositorio o sistema) | | ✅ | registro | — | — | — |
| 8.9 | Incremental: solo lo afectado, con reutilización de evidencia válida | | 🟡 | la evidencia válida se reutiliza (9.8) y los dependientes entran (3.8), pero un check que no se puede reutilizar corre otra vez sobre todo el proyecto | — | los checks del proyecto no se pueden recortar por archivo sin conocerlos | mantenimiento evolutivo |
| 8.10 | Detectores multilínea o semánticos | | 🟡 | todos son de una línea; el oráculo muestra el efecto (1 de 29) | `normative_verification_against_the_oracle` (ignorada) | — | detectores multilínea para las reglas críticas que más fallan |

### 9. Evidencia y ratchet

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 9.1 | Evidencia ligada al candidato real, incluidos los archivos sin seguimiento | ⚠ | ✅ | `candidate::digest` | `the_digest_names_the_content_not_the_commit` | — | — |
| 9.2 | Materialización exacta del árbol | ⚠ | ✅ | — | `the_frozen_tree_is_checked_even_when_the_working_tree_moves_on`, `materialize_and_export_give_the_exact_trees` | — | — |
| 9.3 | Ediciones durante la verificación: obsoleta, nunca reasignada | ⚠ | ✅ | G0-CANDIDATE stale, `stale_for`; los informes de otro candidato se ignoran | `a_diagnostic_is_placed_and_told_apart_from_debt_and_from_files_this_change_did_not_touch` | — | — |
| 9.4 | Ratchet nuevo, empeorado, preexistente y corregido | ⚠ | ✅ | — | `the_ratchet_tells_new_worsened_preexisting_and_fixed_apart` | — | — |
| 9.5 | Sigue renombres | | ✅ | — | `a_rename_is_followed` | — | — |
| 9.6 | Identidad de la verificación con perfil, configuración y entorno | | ✅ | `VerificationIdentity` | — | — | — |
| 9.7 | Submódulos | | 🟡 | informados como limitación, no verificados | — | — | — |
| 9.8 | Reutilización de evidencia cuando todas sus dependencias siguen válidas | | ✅ | caché en memoria por check. Clave: contenido del candidato, perfil aprobado, versión del verificador, configuración, lockfiles y manifiestos, entorno (SO, arquitectura, PATH, programa). Solo los checks herméticos se reutilizan; integración, e2e, contenedores y todo fuera de macOS, no. Al reiniciar se verifica de nuevo | pruebas de reutilización de `harness::verify` | un check declarado `unit` que usa una base local se reutilizaría: la clave confía en el perfil aprobado | — |

### 10. Persistencia

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 10.1 | Sin texto de reglas duplicado en la base de datos | ⚠ | ✅ | `hdp_profile_revisions` guarda solo referencias | `a_revision_is_reused_while_the_content_is_the_same_and_old_ones_are_purged_unless_evidence_needs_them` | — | — |
| 10.2 | Sin filas por regla y por turno | | ✅ | una revisión por perfil distinto y una entrega por turno | ídem | — | — |
| 10.3 | Unicidad y transacciones | ⚠ | ✅ | PK y `unchecked_transaction` | `an_attempt_is_confirmed_only_once_and_never_after_it_was_lost` | — | — |
| 10.4 | La retención no borra lo que usa la evidencia viva | ⚠ | ✅ | `keep_hashes` | `retention_never_removes_the_only_evidence_of_what_a_session_was_given` | — | — |
| 10.5 | Ante la duda se vuelve a entregar | | ✅ | estado en memoria: un reinicio entrega Full | `only_the_session_that_received_the_profile_is_believed_to_hold_it` | — | — |
| 10.6 | Respaldo coherente | | ✅ | `hdp_exceptions` y `hdp_decisions` en el respaldo; las revisiones y las entregas, a propósito no (`NEVER_BACKED_UP`: un equipo restaurado vuelve a enviar todo) | `covers_every_table` | — | — |

### 11. Experiencia de uso

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 11.1 | Dentro de superficies existentes, sin apps nuevas en el riel | | ✅ | aviso del compositor y pestaña Reglas | — | — | — |
| 11.2 | Cobertura incompleta y escrituras retenidas, a la vista | | ✅ | `HdpTurnBanner` | — | — | — |
| 11.3 | Incumplimientos y posibles incumplimientos con archivo, línea y extracto | | ✅ | ídem | — | — | — |
| 11.4 | «Ver lo enviado» cuenta el perfil | | 🟡 | se cuenta como bloque `hdp-profile` | — | no se abrió en la ventana | revisarlo en la app |
| 11.5 | Estado del perfil por proveedor visible para la persona | | ✅ | Ajustes › HDP › Reglas › «Motores»: motor × capacidad con su nivel de evidencia; «Inspección de código» no se presenta como probado | vitest `HdpSettings.test.tsx` | no se vio en la app real | revisarla en 11.6 |
| 11.6 | Probado en la app real | ⚠ | ⏸ | no | — | requiere la app instalada y una sesión de una persona | recorrido: turno retenido, continuar, delta, rebuild en el panel |

### 12. Laboratorio y rendimiento

| Id | Criterio | ⚠ | Estado | Evidencia | Prueba | Bloqueo | Acción |
|---|---|---|---|---|---|---|---|
| 12.1 | Compilar y entregar el perfil mide menos de 50 ms con la biblioteca real | | ✅ | 29 ms el primer turno TypeScript; en 110 turnos p50 12,9 ms y p95 46,5 ms, máximo 63,6 ms, en debug. Con 8 conversaciones a la vez (80 turnos): p50 27,8 ms, p95 44,4 ms, máximo 50,0 ms, en debug | `profile_latency_on_synthetic_catalogs`, `hdp_cost_across_stacks_sizes_and_turns`, `profile_latency_with_eight_conversations_at_once` (ignoradas) | — | medir en release |
| 12.2 | Catálogos sintéticos de 100 a 5000 reglas | | ✅ | ver [Rendimiento](#rendimiento) | `profile_latency_on_synthetic_catalogs` | — | — |
| 12.3 | Precalentar el embedder tras revisar su ciclo de vida | | 🟡 | ciclo de vida revisado: inicio al primer uso, pidfile, parada tras 120 s, `kill_on_drop`, barrido de huérfanos al abrir y parada al cerrar. Las pruebas lo apagan con `StopOnDrop`. Precalentamiento no hecho | — | los MUST no lo necesitan | precalentar solo si el piloto muestra latencia de guías |
| 12.4 | Brazos A, N, V, R y O con el mismo oráculo final | ⚠ | ⏸ | A calibrado antes; N y V implementados con el oráculo común; motor `local` listo y probado contra un servidor guionado; R y O después | `the_normative_pilot_delivers_the_chat_profile_and_corrects_only_from_verification` | falta confirmar el tope global y ejecutar | [plan](#piloto-del-laboratorio-plan-y-presupuesto-sin-ejecutar) |
| 12.5 | Conjuntos de corpus separados (dev, held-out) | | ⏸ | separados para la recuperación; para el cumplimiento, el piloto usa 3 tareas held-out, sin ejecutar | — | ídem | — |
| 12.6 | Métricas de cumplimiento por regla | | ❌ | columnas listas en `render_normative`: MUST violados al inicio y al final, cobertura, FP y FN | — | necesita el piloto | ejecutar 12.4 |
| 12.7 | Coste real en tokens por turno en conversaciones largas | | 🟡 | 35 turnos de cinco stacks, ver [Rendimiento](#rendimiento) | `hdp_cost_across_stacks_sizes_and_turns` | sin tokenizador ni modelo real: caracteres/3 | leer el uso informado por la CLI en el piloto (`hdp_feedback_tokens`) |

## Proveedores

Versiones instaladas en la máquina de pruebas el 2026-12-09:

| Motor | Versión | Bandera de solo lectura comprobada |
|---|---|---|
| Claude Code | 2.1.339 | `--tools`, `--strict-mcp-config` |
| Codex | 0.175.0 | `--sandbox read-only` |
| agy (gemini) | 1.5.27 | — (solo texto) |
| Grok | 2.0.15 | `--tools`, `--deny` |
| OpenCode | 2.4.6 | — (solo texto) |
| Cline | no instalado | — |
| ollama | no instalado | — |

Se comprobó que cada bandera existe en la ayuda de la CLI y que CodeFlow la pasa. No se ejecutó ningún turno real con ellas en esta revisión.

Evidencia por capacidad (CI = code-inspection, CLI = real-cli, — = unsupported, ? = unchecked):

| Capacidad | claude | codex | gemini/agy | grok | opencode | cline | agente local | custom |
|---|---|---|---|---|---|---|---|---|
| Inyección inicial | CI | CI | CI | CI | CI | CI | CI | CI |
| Entrega incremental | CI | CI | CI | CI | CI | — | — | CI si nombra sesiones |
| Confirmación de recepción | CI | CI | CI | CI | CI | — | — | CI si nombra sesiones |
| Dirigir un turno | CLI | CLI | CLI | ? | — | — | — | — |
| Observar herramientas | CI | CI | CI | — | CI | — | CI | — |
| Pre-intercepción (layout y contenido) | CI | — | CI | — | CI | — | CI | — |
| Retención de solo lectura | CI impuesta | CI impuesta | CI, no es aislamiento | CI impuesta | **CLI** (API guionada) | CI, no es aislamiento | CI impuesta | — (sin retención) |
| Verificación posterior | CI | CI | CI | CI | CI | CI | CI | CI |
| Detección de compactación | CI | CI | — | CI | — | — | CI (sin sesión) | — |

Ninguna celda es `installed-app`. La celda CLI de opencode se observó con la CLI real 2.4.6 contra un servidor local que imita la API del modelo: sin cuota, y sin un modelo real decidiendo. El arnés guionado (`runner::scripted`) ejercita los turnos de equipos, pero no estas capacidades una por una.

**Escenarios por proveedor y lo que costaría probarlos:**

| Escenario | Sin cuota (hecho) | Con cuota (pendiente) |
|---|---|---|
| Turno retenido no escribe | argumentos de cada motor y vías del agente local | un turno con claude y uno con codex en un repositorio de prueba: 2 turnos |
| Delta y held tras reanudar | `said`/`active` en el crate | 3 turnos en una conversación con claude |
| Compactación | `compact_boundary` simulado | forzar `/compact` en claude: 1 turno extra |
| Otra cuenta, otro motor | traspaso en el crate | 2 turnos |
| Pre-intercepción de layout | `a_placement_is_warned_once_then_goes_through` | 1 turno con permisos en claude |

En total son unos 10 turnos de Haiku, del orden de 0,2 USD teóricos con el tope de 0,05 USD por turno. No se ejecutó ninguno.

## Verificación contra el oráculo

`normative_verification_against_the_oracle` (ignorada, sin modelo) pasa los verificadores sobre las versiones rotas y correctas de las 30 tareas del laboratorio:

| Medida | Valor |
|---|---|
| Versiones rotas | 29 |
| Detectadas | 1 |
| Falsos negativos | 28 |
| Falsos positivos | 0, tras arreglar el detector de SQL. Antes marcaba nombres de una lista permitida |
| Obligaciones aplicables comprobadas solas | del orden de 10 de cada 50 |

Los verificadores sintácticos casi no ven las roturas del laboratorio: idempotencia, carreras, reintentos y límites de tiempo son de varias líneas o semánticas. Así que la verificación posterior **informa**, pero no sustituye `standards_review` ni la revisión de una persona. Este resultado es del indicador 5, no del 6: mide los verificadores, no a un modelo.

## Piloto del laboratorio: plan y presupuesto (sin ejecutar)

**Tareas held-out:** order-event-delivery, download-handler y ledger-transfer.

**Brazos:**

| Brazo | Qué recibe el modelo |
|---|---|
| A | nada de HDP; sin correcciones cuando corre con el piloto normativo |
| N | el perfil normativo del chat, en un turno |
| V | N más una ronda de revisión con los hallazgos de la verificación y las listas de `standards_review`. Nunca con el oráculo |

R y O quedan para después. Todos los brazos se juzgan con el mismo oráculo.

**Modelos y coste:**

| Modelo | Coste estimado | Nota |
|---|---|---|
| Haiku | ≈0,02 USD por intento (calibración: 366k–536k tokens, 0,014–0,019 USD teóricos) | 27 intentos ≈ **0,5–0,7 USD** teóricos |
| Codex | cuota del plan, no dólares | mismo diseño; consume del límite semanal |
| modelo local | gratis en dinero | no hay modelo de chat instalado (solo el de embeddings de 0,6B). El motor `local` está listo y probado contra un servidor guionado; descargar Qwen2.5-Coder 7B (≈4,7 GB) espera autorización |

**Cómo se calcula el tope (aclarado en el cierre).** La cifra anterior de 2,7 USD suponía 27 intentos × 2 turnos × 0,05 USD, como si todos los brazos tuvieran una corrección. No es así:

| Brazo | Intentos | Turnos por intento | Turnos |
|---|---|---|---|
| A (sin HDP, sin correcciones en el piloto normativo) | 9 | 1 | 9 |
| N (perfil normativo, un turno) | 9 | 1 | 9 |
| V (N + una ronda con los hallazgos de la verificación) | 9 | 2 | 18 |
| **Total** | 27 | | **36** |

- **Por turno:** `CODEFLOW_CLAUDE_TURN_BUDGET_USD=0.05` pasa `--max-budget-usd 0.05` a cada invocación de Claude Code. La CLI lo comprueba después de cada llamada al modelo, así que un turno puede pasarse por lo que cueste la última llamada.
- **Techo por turnos:** 36 × 0,05 = **1,80 USD**.
- **Tope global del laboratorio:** `CODEFLOW_HDP_LAB_MAX_USD` se mira antes de cada intento contra el USD teórico acumulado. Puede pasarse como máximo por un intento: 2 turnos × 0,05 = 0,10 USD. La corrida imprime el peor caso al empezar.
- **Reintentos:** la app no reintenta los turnos de Claude ni de Codex (`retry_once_on` es falso para ambos). El laboratorio no reintenta: un intento perdido por infraestructura no cuenta como hecho y solo se repite si alguien vuelve a lanzar la corrida. Dos errores de infraestructura seguidos detienen todo. Los reintentos internos de la CLI ante errores de la API caben dentro del tope por turno.
- **Turnos adicionales:** fuera del piloto, la prueba de continuidad en la app (autorización 1) son unos 12 turnos de Haiku: techo 12 × 0,05 = 0,60 USD.
- **Codex** no informa USD: lo limita `CODEFLOW_HDP_LAB_MAX_TRIALS=27`, con 36 turnos como máximo.

**Teórico y real.** El USD que registra el laboratorio es el precio de lista que informa la CLI (`total_cost_usd`). En una cuenta de suscripción no es lo que se paga: lo real es el porcentaje del plan. La corrida lee la cuota de Claude y de Codex antes y después (`<salida>.quota.jsonl`, por `ai_quota`). Si el proveedor no responde, queda el motivo y no se estima nada.

**Comando** (no ejecutado):

```
CODEFLOW_HDP_LAB=1 CODEFLOW_HDP_LAB_MODELS=haiku \
CODEFLOW_HDP_LAB_SPLIT=held-out CODEFLOW_HDP_LAB_UNCOVERED=1 \
CODEFLOW_HDP_LAB_TASKS=order-event-delivery,download-handler,ledger-transfer \
CODEFLOW_HDP_LAB_ARMS=ANV CODEFLOW_HDP_LAB_NORMATIVE=1 CODEFLOW_HDP_LAB_RUNS=3 \
CODEFLOW_HDP_LAB_CORRECTIONS=1 CODEFLOW_HDP_LAB_MAX_TRIALS=27 CODEFLOW_HDP_LAB_MAX_USD=1.80 \
CODEFLOW_CLAUDE_TURN_BUDGET_USD=0.05 CODEFLOW_HDP_LAB_OUT=/tmp/hdp-pilot.jsonl \
cargo test --lib evals::hdp_lab::tests::live_trials -- --ignored --nocapture
```

El comando anterior de este documento no habría corrido nada: le faltaban `_SPLIT=held-out` (las tres tareas son reservadas) y `_UNCOVERED=1` (`download-handler` espera una unidad que la biblioteca no tiene y que no se agrega). El brazo N entrega el perfil normativo y no depende de esa unidad.

Para el modelo local, cuando se autorice la descarga: `CODEFLOW_HDP_LAB_MODELS=local CODEFLOW_HDP_LAB_VALIDATED=1 CODEFLOW_EVAL=1 CODEFLOW_EVAL_BACKEND=<bundled|ollama|openai> CODEFLOW_EVAL_MODEL=<id>`, con los mismos filtros.

**Columnas del informe** (`render_normative`): resuelta, conforme, MUST violados al inicio y al final, cobertura, FP, FN, tokens nuevos y de caché, tokens de HDP, correcciones, segundos y USD.

## Cobertura de la biblioteca

Generada con `node src-tauri/src/standards/validate-units.mjs --inventory` el 2026-12-09.

| Ola | Dominios | Reglas |
|---|---|---|
| 1 | seguridad, errores, TypeScript, pruebas, Tokio | 25 |
| 2 | datos y seguridad (SQL, SSRF, validación, migraciones, SQLite, paginación, N+1, concurrencia optimista) | 70 |
| 3 | sistemas distribuidos y Node (idempotencia, outbox, leases, colas, carreras, event loop, reintentos, streams) | 66 |
| 4 | lenguajes y frameworks (TS async, Java, Python, React, NestJS, tests deterministas, evolución de APIs, Rust) | 75 |
| 5 | práctica de ingeniería (API, código limpio, SOLID, patrones, capas, estructura, dependencias, depuración, benchmarks) | 53 |
| | **total** | **289** (151 MUST / MUST NOT, antes 167) |

Base de cada regla según la [auditoría](hdp-rule-audit.md): 148 con fuente verificada, 89 convención, 49 justificación técnica y 3 política del proyecto.

## Cobertura del perfil

Una prueba con un repositorio TypeScript de dos archivos muestra el perfil de un primer turno que pide un endpoint:

- **Obligatorias** desde el principio: HDP-SEC-002, HDP-SEC-003, HDP-SEC-006, HDP-ERR-001, HDP-TEST-001, HDP-TEST-002, HDP-TEST-004 y HDP-TS-003.
- **Condicionales:** HDP-SEC-001 (SQL), hasta que aparece la consulta.
- **No aplican:** las reglas de Rust y Tokio.

Las cifras con la biblioteca entera y los catálogos sintéticos están en «Rendimiento».

## Rendimiento

Medido el 2026-12-09 en un build **debug**; un build release es más rápido, así que son cotas superiores. Se mide el perfil completo: evidencia, clasificación, precedencia, render y planificación, no un paso suelto.

**Compilación** (`profile_latency_on_synthetic_catalogs`):

| Catálogo | Compilar | Con caché | Render | Nivel y tamaño del primer turno |
|---|---|---|---|---|
| Biblioteca real, repositorio TypeScript (232 reglas de 34 estándares aplicables) | 29 ms | — | <1 ms | Full, 13 457 caracteres (22 obligatorias, 97 condicionales como ids, 18 recomendadas como ids) |
| 100 sintéticas | 9 ms | 5 ms | 0,07 ms | Full, 4 453 caracteres |
| 500 sintéticas | 45 ms | 21 ms | 0,2 ms | Full, 16 703 caracteres |
| 1000 sintéticas | 90 ms | 42 ms | 0,4 ms | Full, 32 128 caracteres (150 obligatorias) |
| 5000 sintéticas | 464 ms | 204 ms | 3 ms | Partial: 750 obligatorias no caben en 200k tokens; se nombran las que faltan |

**El primer turno, corregido.** Antes se decía que el primer turno TypeScript había bajado de ≈10k a ≈3,8k tokens (11 557 caracteres). Medido de nuevo, hoy pesa **13 457 caracteres (≈4,5k tokens)**, con 22 obligatorias en lugar de 26. La cifra anterior no se había vuelto a medir tras los últimos cambios de la biblioteca y del render. La comparación mide solo el bloque HDP, no el turno entero, y cuenta tokens como caracteres/3, no con un tokenizador.

**Coste por turno** (`hdp_cost_across_stacks_sizes_and_turns`; caracteres del bloque HDP, ≈tokens = caracteres/3):

| Stack | Primero | Reanudado sin cambios | El cambio trae una operación | Tras compactar · otra cuenta · motor sin sesión | Pregunta de solo lectura |
|---|---|---|---|---|---|
| TypeScript (2 archivos) | 13 457 | 0 | delta 7 227 | 22 863 | delta 3 167 |
| TypeScript (300 archivos) | 13 457 | 0 | delta 7 227 | 22 863 | delta 3 167 |
| Rust + Tokio | 8 606 | 0 | delta 3 837 | 13 923 | delta 1 223 |
| Python + FastAPI | 8 310 | 0 | delta 3 329 | 18 988 | delta 1 223 |
| Java + Spring | 8 571 | 0 | delta 4 377 | 15 263 | delta 1 223 |
| Espacio de trabajo TS + Rust | 21 896 | — | — | — | — |

- Sobre 35 turnos, el bloque HDP mide p50 8 606 caracteres (≈2,9k tokens) y p95 22 863 (≈7,6k).
- En 110 turnos, compilar y planificar tarda p50 12,9 ms y p95 46,5 ms, con un máximo de 63,6 ms.
- El tamaño del repositorio (2 o 300 archivos) no cambia el perfil.
- Lo caro es volver a decirlo entero: tras compactar, al cambiar de cuenta o en cada turno de un motor sin sesión, el perfil pesa más que el primero, porque ya incluye las operaciones que aparecieron.

**Turnos reanudados.** La compilación corre fuera del hilo async (`spawn_blocking`) y sin el lock de la base de datos.

**Embedder.**

- Los MUST no lo usan.
- El tiempo de la recuperación semántica de guías está en hdp-retrieval-and-pilot.md §9.
- Antes, las pruebas ignoradas que lo iniciaban dejaban el proceso vivo, porque vive en un estático. Ahora lo apaga `embedder::StopOnDrop`.

## Pruebas del cierre

Tres clases de evidencia, que no se mezclan:

| Clase | Qué se hizo | Resultado |
|---|---|---|
| **Automatizadas** (crate y frontend) | suite completa del crate, vitest, `tsc`, validador de la biblioteca, conformidad Rust/JS | ver abajo |
| **CLI real, sin cuota** | opencode 2.4.6 contra un servidor local que imita la API del modelo: turno retenido por ACP (antes y después de la corrección), `run --standalone`, reanudación de sesión, modos que anuncia el servidor | el defecto se reprodujo y la corrección se observó; ningún modelo real decidió nada |
| **CLI real, con cuota** | ninguna | — (piloto y continuidad: esperan confirmar el tope) |
| **App instalada** | ninguna | — (7.8 y 11.6) |

Además, el motor `local` del laboratorio corrió de punta a punta contra un servidor guionado: el brazo A envió 1 374 caracteres sin HDP, el N 11 398 con el perfil, y el oráculo juzgó ambos. Prueba el camino, no a un modelo.

- **Suite completa del crate (corrida final, con las correcciones de la revisión independiente):** 5 683 pasan, 0 fallan, 150 ignoradas. `tsc --noEmit` limpio; vitest: 4 559 pasan, 2 omitidas, 0 fallan.
- **Las seis pruebas «de entorno»** pasaron esta vez dentro de la suite: el sandbox de esta sesión sí permitió `sandbox-exec` y `ps`. Siguen agrupadas en un comando para una terminal normal:

  ```
  bash scripts/hdp-env-tests.sh
  ```

- **Frontend:** `tsc` sin errores; vitest 4 559 pasan, 2 omitidas que no son de HDP.
- **Biblioteca:** `validate-units.mjs` → all valid; conformidad Rust/JS en `standards::tests`.
- **Latencia con 8 conversaciones a la vez:** p95 44,4 ms (12.1).
- **Pruebas de autorización de excepciones y de retención:** ninguna está ignorada, con `.skip` ni filtrada; se corrieron explícitamente y pasan (`an_exception_is_scoped_explained_and_about_a_known_rule`, `an_expired_exception_is_listed_but_no_longer_applies`, `repository_text_never_relaxes_an_invariant_but_an_approved_exception_does`, `retention_never_removes_the_only_evidence_of_what_a_session_was_given`, `continuing_with_incomplete_coverage_is_a_recorded_decision_about_what_was_missing`, vitest «never lets a model lift its own HDP hold or approve its own exception», entre otras). Las únicas ignoradas de esas áreas son mediciones.
- **Revisión independiente:** un agente nuevo recibió el diff integrado y acceso al código, los contratos y las fuentes. No encontró ninguna vía por la que un turno retenido escriba; los defectos importantes que sí encontró están corregidos (abajo).

## Defectos encontrados en el cierre

| Defecto | Gravedad | Cómo se encontró | Corrección | Evidencia |
|---|---|---|---|---|
| En opencode por ACP (el transporte por defecto), un turno retenido «solo texto» corría con el agente normal: escribió en el repositorio por la shell, por ruta absoluta y sin pedir permiso | crítico (5.5) | CLI real contra API guionada | agente propio sin herramientas, obligatorio; la app niega todo permiso a un turno solo texto; si el modo no existe, corre la CLI | `a_text_only_turn_over_acp_runs_as_the_text_agent_with_every_tool_denied`, `a_text_only_turn_is_refused_every_tool_it_asks_for`, rama ACP de `a_held_turn_leaves_no_way…`; repetido con la CLI real |
| opencode 2.x: `run` usaba el servicio de fondo, que ignora la configuración por ejecución («Agent not found») | importante | CLI real | `--standalone` cuando la ejecución trae configuración propia; la sesión se reanuda | `a_run_with_a_config_of_its_own_runs_standalone_on_2x_only`; CLI real |
| La carpeta vacía se presentaba como garantía de solo lectura en gemini/agy, cline y custom | importante (honestidad) | lectura del código | las notas dicen «not isolation» / «no hold» y qué queda (el aviso de brecha) | `the_read_only_hold_says_how_it_is_kept_on_each_engine` |
| El patrón «demostrado» de TLS rechazaba comentarios, cadenas, `jwt.decode(verify=False)` y pruebas de Rust en `#[cfg(test)]` | importante | revisión independiente | patrón más estrecho, solo en código, y los módulos y carpetas de prueba no demuestran | `a_match_that_is_not_product_code_is_a_warning_not_a_refusal` |
| Por ACP el rechazo no llevaba motivo, opencode cortaba el turno y se gastaba el «una vez» incluso si la política iba a negar igual | importante | revisión independiente | por ACP el contenido solo advierte; la política del turno se evalúa antes | código y notas de capacidades |
| La caché guardaba fallos (un test intermitente quedaba fijo) y resolvía el programa con otro `PATH` | importante | revisión independiente | solo se guardan los `passed`; el programa y los runtimes se resuelven como corre el check | prueba de reutilización de `harness::verify` |
| El comando del piloto no habría elegido ninguna tarea | importante | corrida con el motor local | `_SPLIT=held-out` y `_UNCOVERED=1` en el comando | sección del piloto |
| El tope de 2,7 USD suponía dos turnos en todos los brazos | menor | revisión del cálculo | tabla de turnos por brazo; techo 1,80 + un intento | sección del piloto |
| Vencimiento de excepciones en UTC; revocar sin comprobar el repositorio; brazo local sin el texto de HDP al corregir; prueba de SQLite con Node viejo | menor | revisión independiente | corregidos | pruebas de `standards::exceptions` y `standards::tests` |

## Mantenimiento evolutivo

No son críticos ni bloquean la publicación. Quedan fuera del cierre; no se abre otra iniciativa por ellos.

- 2.6: fuentes externas para las 22 reglas de convención o política (no existen; basta la decisión documentada).
- 2.7: revisión de las reglas críticas por una persona ajena.
- 2.8: Go, C# y Kotlin.
- 3.9: el alcance de requisitos como condición del contrato.
- 5.7: segmentar un perfil que no cabe, si algún repositorio real llega a Partial.
- 6.9: compactación en gemini, opencode, cline y custom (los motores no la informan).
- 7.7: Claude Code abierto aparte recibe solo el puntero (límite de 4096 caracteres de sus instrucciones MCP).
- 8.9: checks del proyecto recortados por archivo.
- 8.10: detectores multilínea o semánticos (hoy 1 de 29 roturas del oráculo).
- 9.7: verificar submódulos.
- 12.3: precalentar el embedder.
- Pre-intercepción: mostrar `content_events` en la interfaz; hoy solo vive en memoria y la verificación posterior dice lo mismo.
- `content_check` toma el candado de la base mientras lee el catálogo en frío (420–580 ms la primera vez).
- La caché de evidencias no mira las variables heredadas del proceso (constantes durante una sesión) y confía en lo que el perfil declara hermético.
- `download-handler` espera la unidad `path-traversal-file-access`, que no existe; la biblioteca no se amplía.

## Pendientes que bloquean la publicación «estable» (no ocultos)

- **7.8 y 11.6 (críticos):** un turno real en la app instalada: retenido, continuar, delta, compactación, cambio de cuenta, cola, dirección y reconstrucción en el panel. Unos 12 turnos de Haiku (techo 0,60 USD) y una persona, o control de pantalla.
- **12.4 (crítico), 12.5 y 12.6:** el piloto A/N/V. Hasta entonces el cumplimiento observado (indicador 6) **no está medido** y HDP no puede afirmar que mejora el cumplimiento de los modelos.
- **gemini/agy y cline:** su retención no se observó con la CLI real.
