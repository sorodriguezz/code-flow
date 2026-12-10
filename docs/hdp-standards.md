# HDP: estándares normativos y verificación (2026-12-09)

HDP deja de ser una guía que el modelo consulta si quiere. Ahora es el conjunto de obligaciones que CodeFlow le entrega solo, en cada turno de ingeniería, y contra las que verifica el cambio después. Este documento cubre la arquitectura, las decisiones, las políticas y los límites. La matriz de madurez está en [hdp-maturity.md](hdp-maturity.md). El formato de las unidades sigue en [hdp-unit-format.md](hdp-unit-format.md), y la recuperación semántica en [hdp-retrieval-and-pilot.md](hdp-retrieval-and-pilot.md).

## 1. Punto de partida (auditoría)

Antes de este cambio:

- **Entrega opcional.** Un chat recibía las reglas núcleo y los ids de los estándares. El modelo debía llamar a `standards_get` para leer cualquier obligación, y nada garantizaba que lo hiciera.
- **Precedencia lineal.** «Las reglas del repositorio ganan a los estándares». Un AGENTS.md podía, por texto, desactivar un MUST de seguridad.
- **Selección por señales y embeddings.** Elegía la guía útil para la pregunta (unidades v2). No decía qué obligaciones aplicaban al cambio mientras éste ocurría.
- **Verificación sin reglas.** Corrían los checks aprobados (lint, tipos, tests) y el layout de archivos nuevos. Ninguna regla se verificaba como tal.
- **Sin identidad.** Los estándares no tenían reglas con id, versión ni hash. No había forma de decir «esta obligación ya la tiene la sesión» ni «cambió desde el turno anterior».

## 2. Modelo de regla (contrato v2 extendido, no una tercera representación)

Las reglas viven en la cabecera de los mismos archivos de `standards/library/`, en `rules:`. El contrato está en `unit-contract.json › rules` y lo leen igual Rust (`standards/rules.rs`) y JS (`validate-units.mjs`). Una prueba exige que ambos acepten y rechacen las mismas variantes y calculen el mismo hash (`rust_and_javascript_agree_on_rules_and_their_hashes`).

**Campos de una regla:**

| Campo | Contenido |
|---|---|
| `id` | `HDP-<ÁREA>-NNN` |
| `version` | semver |
| `severity` | MUST · MUST_NOT · SHOULD · SHOULD_NOT · MAY |
| `authority` | invariant · policy · convention · recommendation · preference |
| `statement` | ≤280 recomendados, 480 de tope |
| `rationale` | ≤900 caracteres |
| `applies` | `all` / `any` / `none` sobre `stack:`, `package:<n>@<semver>`, `file:<glob>`, `operation:<id>` y `signals` |
| `exceptions` | `{id, when, requires}` |
| `related`, `supersedes`, `conflicts` | ids de otras reglas |
| `verification` | `{mode, verifiers, coverage}` |
| `sources` | `{url, title, kind, claim, version, reviewed_at, status}`, con status `verified`, `unverified` o `policy` |

**Coherencia severidad–autoridad.** MUST y MUST NOT exigen invariant, policy o convention. SHOULD, SHOULD NOT y MAY exigen convention, recommendation o preference.

**Hash de contenido.** Es el sha256 del JSON canónico (claves ordenadas, escritor propio porque `serde_json` conserva el orden de inserción) de los campos que obligan: id, version, severity, authority, statement, applies, exceptions, supersedes y conflicts. La justificación y las fuentes no cambian la obligación y no la cambian de hash. Los espacios no se normalizan, porque dentro de una expresión o de código pueden significar algo.

**Validación de la biblioteca** (`library_problems`):

- ids repetidos;
- referencias colgantes en related, supersedes o conflicts;
- ciclos de supersesión;
- reglas sin dominio.

Una regla con problemas se excluye y se dice en el perfil («Rules CodeFlow refused to load»), nunca en silencio.

## 3. Aplicabilidad (tres valores)

`standards/applicability.rs` clasifica cada regla como **aplicable**, **no aplicable** o **incierta**, con sus razones y lo que falta por ver. Lo hace sobre la evidencia del turno:

- el stack del repositorio;
- los paquetes declarados y sus versiones resueltas;
- los archivos activos, mencionados y tocados en la conversación;
- las operaciones detectadas en la pregunta, las rutas y el código añadido (`operations.json`: sql, shell-command, outbound-http, …);
- los símbolos del CodeMap;
- las señales de la unidad.

Dos fases:

- **Trabajo** (antes y durante). Una operación o un archivo que todavía no aparece es *incierto*: la obligación queda «condicional», porque el trabajo puede llegar a ella.
- **Verificación** (después). Lo que no aparece en el candidato *no aplica*.

**Paquetes:**

| Situación | Resultado |
|---|---|
| Versión resuelta que cumple el rango | sí |
| Declarado sin versión resuelta | incierto |
| No declarado | no |

**Perfil dinámico.** `active::record_change` registra lo que el agente cambió en cada turno (archivos y líneas añadidas, siguiendo renombres). El siguiente perfil de la misma conversación se recompila con eso: una consulta SQL que aparece a mitad del trabajo vuelve obligatoria HDP-SEC-001 sin que cambie HEAD. El hash del perfil incluye toda la evidencia, así que un perfil en caché no se reutiliza cuando la evidencia cambió.

## 4. Precedencia y excepciones (no lineal)

`standards/precedence.rs` ordena por autoridad, alcance y procedencia:

1. Una **excepción aprobada en CodeFlow** (persona, alcance de archivos, motivo) o una **excepción que la propia regla nombra** es lo único que deja de lado un MUST de autoridad invariant o policy.
2. Las **reglas del repositorio** (AGENTS.md, CLAUDE.md, skills) y las **instrucciones del usuario** pueden relajar convenciones y recomendaciones, nunca un MUST de invariant o policy.
3. El **texto incidental** del repositorio (comentarios, README, código existente) no relaja nada.
4. Entre dos reglas en conflicto:
   - gana la de mayor autoridad;
   - a igual autoridad, la obligatoria sobre la orientativa;
   - después, la más específica.

   Lo que no se resuelve así queda **sin resolver**, a la vista en el perfil («tell the user before acting on either»).

Las reglas núcleo 1 y 4 se reescribieron en consecuencia:

- La regla 1 dice que el repositorio gana a las convenciones de HDP, no a un MUST de invariant o policy.
- La regla 4 dice que las obligaciones llegan con el turno; `standards_get` da profundidad, no obligaciones.

**Excepciones** (`standards/exceptions.rs`, tabla `hdp_exceptions`):

- Las aprueba una persona en Ajustes › HDP › Reglas.
- Tienen regla, alcance (glob) y motivo. Se rechazan los alcances globales y las reglas desconocidas.
- Viajan en el perfil junto a su regla.
- En la verificación, un hallazgo dentro del alcance es una «excepción válida», no un incumplimiento.
- Se incluyen en el respaldo de la app.
- Pueden tener fecha de vencimiento (opcional). Un día `AAAA-MM-DD` vale hasta el fin de ese día en la zona horaria local. Una vencida deja de aplicar en todas partes y sigue visible, tachada. Una fecha ilegible cuenta como vencida.
- Solo se revocan desde su propio repositorio.

## 5. Entrega, presupuesto y modo estricto

`standards/active.rs` compila el **ActiveStandardsProfile**: las reglas en cubetas, más las supersesiones, los conflictos, las excepciones, los estándares apagados y los rechazados.

**Cubetas:**

| Cubeta | Qué contiene |
|---|---|
| obligatoria | MUST aplicable |
| condicional | MUST incierto: el perfil conservador inicial |
| recomendada | SHOULD, SHOULD NOT y MAY aplicables |
| incierta | el resto |

El perfil tiene revisión y hash, y se persiste solo como referencias (`hdp_profile_revisions`: id, versión, hash y cubeta, sin texto).

**Presupuesto.** Se calcula sobre la ventana real del modelo (`ai::context_window_for`, con 32k de respaldo) y lo ya ocupado según lo último que informó la sesión:

```
caracteres = min(ventana/8, ventana − usado − 8k de salida) × 3
```

La reserva va primero a las obligaciones. Los niveles, en orden:

- **Full:** obligatorias completas, condicionales completas y recomendadas (como ids si son más de 8).
- **Compact:** solo ids y enunciados de las obligatorias, más los ids de las condicionales agrupados por lo que las activaría.
- **Compact desnudo:** como Compact, sin los ids de las condicionales.
- **Partial:** las obligatorias que caben, y la lista explícita de las que no («Coverage incomplete … Do not present this work as HDP-conformant»).

Nunca se recorta una obligación en silencio. El presupuesto semántico (ventana/8) es distinto del límite físico del contexto (ventana − usado − salida).

**Modo estricto** (activo por defecto, por repositorio, en Ajustes › HDP › Reglas). Si la cobertura es incompleta y el turno iba a escribir, el turno queda **retenido**: el modelo explica qué haría y no cambia archivos. Cómo se retiene depende del motor (`ai::grant_chat_access` lleva la retención a la invocación):

| Motor | Cómo se impide escribir |
|---|---|
| claude | `--tools` solo de lectura y `--strict-mcp-config` |
| codex | `--sandbox read-only`; los servidores MCP del usuario se bloquean por nombre |
| grok | `--tools` con lista permitida y `--deny MCPTool` |
| agente local | no se le ofrecen herramientas de escritura y las llamadas se rechazan (`write_file`, `edit_file`, `run_command`, `run_check`, sandbox) |
| opencode | **solo texto** con un agente propio que tiene todas las herramientas denegadas por las reglas de permisos de opencode, por ACP y por `run --standalone`. Si el agente no se puede activar, el turno no corre por ACP. Observado con la CLI real 2.4.6 contra una API de modelo guionada |
| gemini/agy, cline | **solo texto** en una carpeta vacía propia (agy con `--sandbox`; por ACP la app niega todo lo que pida). **No es aislamiento**: una herramienta que el motor use sin preguntar puede llegar al repositorio por ruta absoluta. No observado con la CLI real |
| custom | **sin retención**: corre en una carpeta vacía y se le pide no escribir; nada lo impide |

En todos los motores sin retención impuesta, un archivo que cambie igual durante un turno retenido se informa como brecha (`note_breach`).

La prueba `a_held_turn_leaves_no_way_to_change_the_files_on_any_engine` revisa los argumentos de cada motor, por línea de comandos y por ACP. `a_held_chat_turn_tries_every_way_to_change_a_file_and_none_works` intenta cada vía de escritura del agente local y comprueba que el archivo no cambió.

Sobre el compositor aparece «Continuar con cobertura incompleta». **Aceptar es una decisión acotada y registrada** (`active::decide_incomplete`):

- cubre solo las obligaciones que faltaban en el último turno, no las que falten después;
- queda en `hdp_decisions` (`ACCEPT_INCOMPLETE` o `REVOKE_INCOMPLETE`, con quién decidió);
- el modelo no puede tomarla: el catálogo de la app marca `harness_accept_incomplete`, `harness_set_strict` y `harness_approve_exception` como bloqueados para `app_call`.

Lo que se haga con cobertura aceptada nunca se presenta como conforme.

## 6. Deduplicación y continuidad

La identidad de una entrega se compone de:

- espacio de trabajo y conversación;
- alcance (repositorio y ruta);
- proveedor y cuenta;
- sesión;
- generación del contexto de esa sesión;
- revisión del perfil.

**Qué se envía:**

| Situación | Envío |
|---|---|
| Sesión nueva o desconocida | **Full** |
| La sesión reanudada tiene exactamente este perfil, en esta generación | **Nada** («held») |
| Cambió algo | **Delta** con listas explícitas, ver abajo |
| Un delta pesa más del 60 % del perfil | **Full**, con «This profile replaces every earlier HDP profile» |
| Una regla se invirtió (MUST ↔ MUST NOT) | **Rebuild**, ver abajo |

Las listas de un delta: *Now applies*, *Changed* (con la severidad y la versión anteriores), *Superseded*, *Retired from the library* y *No longer applies*. Cierran con «everything else of rN still holds». No se supone que el proveedor borre las reglas viejas.

Un **Rebuild** entrega el perfil completo con la frase de reemplazo. En el chat, además, no se guarda la sesión: el turno siguiente abre una nueva con la transcripción. En el panel del repositorio queda una marca de reconstrucción que toma el turno siguiente, y solo ese (`a_rebuild_mark_is_taken_by_the_next_turn_and_only_by_it`).

Una obligación que cambia entre turnos se nombra en el delta (`an_obligation_that_changes_between_turns_is_said_by_name`). Una regla que la biblioteca rechaza aparece en el perfil como rechazada, no desaparece.

**Confirmación.** Una entrega es un *intento* (`hdp_deliveries`, estado `attempted`). Pasa a *confirmada* solo si respondió la misma sesión a la que se envió. Si respondió otra sesión a un delta o a un «held», es *perdida*: lo que se omitió no está allí y el turno siguiente envía Full. No se registra «confirmada» con un solo intento.

**Compactación:**

- Claude informa `compact_boundary` en su stream, también a mitad de un turno; `claude::compacted_sessions` lo lee. Una caída brusca del contexto informado cuenta igual.
- Cualquiera de las dos abre una generación nueva: nada se considera retenido y el perfil se vuelve a decir entero en el punto seguro siguiente, que es el próximo turno.
- Los motores sin sesión (agente local, Cline) reciben el perfil completo en cada turno.
- Un turno interrumpido, o una compactación a mitad de uno, no deja nada por retenido. Tras reiniciar la app solo se considera que tiene el perfil la sesión que lo recibió.

**Traspaso.** Al cambiar de cuenta, modelo o proveedor, la nota de estado del trabajo añade:

- el perfil de la última entrega: revisión, hash, cuántas obligatorias, cobertura y si hubo compactación;
- las reglas que el último cambio puede romper, marcadas «sobre los archivos de entonces» si los archivos cambiaron después.

La sesión nueva recibe el perfil completo en su primer turno.

**Retención.**

- Revisiones: se conservan las últimas 20 por conversación y alcance, salvo las que referencia la evidencia viva.
- Entregas: 90 días, conservando siempre la última confirmada.
- Ante la duda, se vuelve a entregar.

## 7. Superficies y proveedores

| Superficie | Perfil con el turno | Delta / held | Retención de escrituras (estricto) | Verificación posterior |
|---|---|---|---|---|
| Chat de repositorio y de espacio de trabajo (app Chat) | sí | sí, si el motor reanuda sesiones | sí | sí |
| Panel del repositorio | sí | sí | sí | sí |
| Miembros de equipos y rutinas que ponen equipos a trabajar | sí, por el panel | sí | sí | sí |
| Pasos de historias e híbridos | sí, por el panel | sí | sí | sí, con conversación |
| Nodos de IA de flujos con carpeta de repositorio | sí | sí, con la sesión del nodo | sí (el nodo deja de editar) | sí |
| Agente local | sí, en su contexto protegido | no: perfil completo cada turno | sí | sí |
| Chats sin repositorio y no de ingeniería | no | — | — | — |

La matriz por proveedor está en `standards/capabilities.rs` (comando `harness_capabilities`). Tiene nueve capacidades por motor, y cada una trae la evidencia más fuerte que hay para ella:

| Nivel | Significa |
|---|---|
| `code-inspection` | implementada, leída en el código y cubierta por pruebas del crate |
| `simulated` | ejercida de punta a punta contra un motor guionado |
| `real-cli` | observada con la CLI real, fuera de la app |
| `installed-app` | observada en la app instalada |
| `unsupported` | el motor, o CodeFlow sobre él, no la tiene |
| `unchecked` | puede existir y nadie lo revisó |

`agy` no es una fila propia: es el motor gemini. Abreviaturas de la tabla: **CI** = code-inspection, **CLI** = real-cli, **—** = unsupported, **?** = unchecked.

| Capacidad | claude | codex | gemini/agy | grok | opencode | cline | agente local | custom |
|---|---|---|---|---|---|---|---|---|
| Inyección inicial | CI | CI | CI | CI | CI | CI | CI | CI |
| Entrega incremental (delta/held) | CI | CI | CI | CI | CI | — | — | CI si nombra sesiones |
| Confirmación de recepción | CI | CI | CI | CI | CI | — | — | CI si nombra sesiones |
| Dirigir un turno en curso | CLI | CLI | CLI | ? | — | — | — | — |
| Observar herramientas | CI | CI | CI | — | CI | — | CI | — |
| Pre-intercepción (layout y contenido) | CI, con permisos | — | CI (ACP, contenido solo advierte) | — | CI (ACP, contenido solo advierte) | — | CI (`write_file`, `edit_file`) | — |
| Retención de solo lectura | CI, impuesta | CI, impuesta | CI, no es aislamiento | CI, impuesta | **CLI** (API guionada) | CI, no es aislamiento | CI, impuesta | — |
| Verificación posterior | CI | CI | CI | CI | CI | CI | CI | CI |
| Detección de compactación | CI (`compact_boundary`) | CI (caída del contexto) | — | CI (caída del contexto) | — | — | CI (sin sesión) | — |

Los `real-cli` son dirigir un turno (medido el 2026-12-01 con la CLI en macOS) y la retención de opencode (2026-12-09, CLI real contra una API de modelo guionada, sin cuota). Ninguna capacidad es `installed-app`. La prueba `nothing_is_claimed_beyond_what_was_seen_and_no_engine_promises_prevention_of_content` impide que la matriz diga más de lo visto.

**Dirigir no es interceptar.** La pre-intercepción revisa las líneas nuevas de una escritura solo donde CodeFlow ve la llamada antes de que ocurra:

- en Claude, solo en turnos que piden permisos (no con acceptEdits ni «Completo»);
- en los motores ACP, cuando el motor pide permiso;
- en el `write_file` y el `edit_file` del agente local.

Ahí distingue dos cosas:

- **Incumplimiento demostrado:** el texto por sí solo es el incumplimiento (`rejectUnauthorized: false` en código, una directiva `@ts-ignore`), fuera de pruebas, de una regla MUST que aplica y sin excepción vigente. Se rechaza una vez, diciendo por qué; el segundo intento pasa. Por ACP no se rechaza: su respuesta no lleva motivo y opencode corta el turno, así que ahí también es advertencia.
- **Posible incumplimiento:** cualquier otra coincidencia sintáctica. Nunca se rechaza: el agente local la recibe con el resultado de la herramienta; en Claude y ACP queda solo en memoria y la verificación posterior la informa.

**Rutas de escritura que HDP no controla** (solo se verifican después del turno): la shell (`cat >`, `sed -i`, `tee`, scripts, generadores, gestores de paquetes), el `apply_patch` de Codex, los turnos que no piden permiso (acceptEdits, «Completo»), editores fuera de CodeFlow, git (checkout, stash, merge, rebase), los servidores MCP del usuario, los subagentes, y todas las escrituras de codex, grok, cline y custom.

HDP **no promete prevención**: detecta después del turno.

## 8. Verificación regla por regla

`standards/verifiers.rs` se ejecuta tras cada turno que cambió archivos, sobre el **candidato congelado**. El candidato es el árbol exacto, incluidos los archivos sin seguimiento que no están ignorados, escrito con un índice temporal (`candidate::digest`). Se compara contra el estado con que empezó el turno.

**Estados:**

| Estado | Cuándo |
|---|---|
| verified-passed | todo lo que la regla pide se comprobó y pasó (coverage full, sin verificadores pendientes) |
| verified-failed | una violación **demostrada**: un check o una política que falló |
| partial | una coincidencia sintáctica (*posible* violación), o lo que corrió no cubre la regla entera |
| not-automatable | solo la lectura de una persona o de un modelo puede decidir |
| not-checked | el verificador que la regla nombra no corrió |
| not-applicable | la regla no aplica al candidato |
| valid-exception | el hallazgo cae en una excepción aprobada |
| stale | la evidencia es de otro candidato |

**Detección no es violación.** Un patrón (concatenación en SQL, un secreto escrito, un `any`) produce una *posible violación* que hay que leer. La ausencia de un patrón no es «pasó».

**Precisión del juicio:**

- Una regla que el cambio volvió aplicable (por ejemplo, porque añadió un paquete) se juzga sobre ese candidato.
- Una regla suspendida no se juzga.
- Un resultado incierto queda como `not-checked`, no como pasó.
- Un diagnóstico se atribuye a la regla que lo nombra.
- Los informes de otro candidato se ignoran.
- El detector de SQL no marca una línea que solo interpola identificadores de una lista permitida (`TABLAS[x]`, `COLUMNAS.nombre`). Una concatenación con comillas, también con backtick, se sigue marcando.

**Contra el oráculo** (las 30 tareas del laboratorio): de 29 versiones rotas, los verificadores detectaron 1. Dieron 28 falsos negativos y 0 falsos positivos tras el arreglo del SQL. Comprueban sola, de forma automática, del orden de 1 de cada 5 obligaciones aplicables. El resto queda para `standards_review` o una persona (ver [hdp-maturity.md](hdp-maturity.md#verificación-contra-el-oráculo)).

**Verificadores** (registro en `unit-contract.json › verifiers`, cada uno con tipo, alcance y si demuestra):

| Tipo | Qué hace | Ejemplos |
|---|---|---|
| `check:*` | reutiliza los checks aprobados del perfil de calidad; no hay un segundo linter | typecheck, lint, unit, integration |
| `policy:*` | aplica las políticas del motor de verificación | TEST-004 (archivos protegidos), SCOPE-001 |
| `diagnostic:*` | lee los códigos de las herramientas del proyecto en su salida; no cambia sus configuraciones | `@typescript-eslint/no-explicit-any`, `clippy::await_holding_lock`, … |
| `structural:*` | busca patrones en las líneas que el turno añadió o cambió | sql-concatenation, hardcoded-secret, ts-any, rust-blocking-in-async (solo dentro de `async fn`), deleted-test, … |
| `contextual:review` | queda para `standards_review` o una persona | — |

Un verificador declara su **alcance** (símbolo, archivo, módulo, repositorio o sistema).

**Ratchet.** Cada hallazgo es *nuevo*, *empeorado*, *preexistente* o *corregido* respecto al estado base. La huella es regla + archivo + extracto normalizado + ocurrencia, y sigue los renombres. La deuda vieja no bloquea; la nueva sí se informa.

**Identidad de la verificación.** La forman:

- el repositorio y el worktree;
- el commit base y el digest del candidato;
- el hash del perfil;
- el hash de la configuración de verificadores (contrato más perfil aprobado);
- la huella del entorno: SO, arquitectura, y digests de lockfiles y configuraciones *dentro del árbol*.

Si los archivos cambian después del congelado, la evidencia queda **ligada al candidato original** y se muestra como de entonces; nunca se reasigna. La verificación de checks marca `G0-CANDIDATE stale` cuando hubo ediciones durante la corrida.

**Materialización** (`candidate::materialize_tree`, con `git archive` del árbol). Las dependencias ignoradas se enlazan. Los submódulos no son parte del candidato y se informa como limitación.

**Lo que ve la persona y el modelo:**

- El aviso HDP sobre el compositor lista las reglas incumplidas o posiblemente incumplidas, con archivo, línea, extracto y qué verificadores no corrieron.
- El turno siguiente recibe una vez el mismo resumen.
- La nota de traspaso lo lleva a la sesión nueva.

## 9. Herramientas del modelo

- `standards_get` acepta ids de regla (`HDP-SEC-001`) con `depth`:
  - **1:** el porqué y las excepciones;
  - **2** (por omisión): además, cuándo aplica, sus relaciones y cómo se verifica;
  - **3:** además, las fuentes y el procedimiento del estándar.

  Cada entrega se deduplica por hash y profundidad dentro del turno.
- `standards_review` y `verify_changes` siguen como antes.

## 10. Biblioteca

El inventario se genera con `node src-tauri/src/standards/validate-units.mjs --inventory`. Muestra la cobertura por dominio y, por regla: severidad, autoridad, verificación y fuentes verificadas. Las olas y sus cifras están en [hdp-maturity.md](hdp-maturity.md#cobertura-de-la-biblioteca).

La auditoría regla por regla de las 289 está en [hdp-rule-audit.md](hdp-rule-audit.md):

- 151 son obligatorias, antes 167;
- cada regla trae su revisión, con base y resultado;
- ninguna regla crítica descansa en una afirmación sin verificar (`every_shipped_rule_was_reviewed_and_no_critical_one_rests_on_an_unverified_claim`).

## 11. Riesgos y lo que no se ha probado

- **Nada de esto se probó en la app real con una CLI real.** Cubren el comportamiento las pruebas unitarias y de integración del crate:
  - el perfil activo, deltas, compactación, cambio de sesión, inversión de severidad, presupuesto y estricto;
  - detectores, ratchet con renombre, test borrado, estados y evidencia obsoleta;
  - conformidad Rust/JS;
  - excepciones y persistencia.
- **Coste en tokens.** Medido con `hdp_cost_across_stacks_sizes_and_turns` (ignorada, sin modelo), en 35 turnos de cinco stacks y un espacio de trabajo de dos repositorios:
  - p50 8.606 caracteres (≈2,9k tokens) y p95 22.863 (≈7,6k);
  - un turno reanudado retenido cuesta 0;
  - tras compactar, cambiar de cuenta o en un motor sin sesión se vuelve a pagar el perfil entero.

  Los tokens son caracteres/3, no un tokenizador. Detalle en hdp-maturity.md.
- **Verificación débil frente al oráculo.** 1 de 29 roturas detectada. La verificación posterior informa, pero no sustituye la revisión.
- **Detectores sintácticos.** Pueden dar falsos positivos, por eso son «posibles». Y pierden lo que no está en una sola línea.
- **Retención en motores de solo texto.** En opencode la impone su sistema de permisos (observado con la CLI real). En gemini/agy y cline la carpeta vacía no es aislamiento, y custom no tiene retención: un cambio igual se informa, pero no se impide.
- **Pre-intercepción.** Solo donde CodeFlow ve la llamada antes; solo dos detectores pueden demostrar; no es prevención.
- **Caché de evidencias.** En memoria; solo checks herméticos según el perfil aprobado, solo resultados `passed`. Un check declarado `unit` que use una base local se reutilizaría.
- **Embedder.** Se inicia con el primer uso, se para tras 120 s sin uso y al cerrar la app, y al abrirla se barren los huérfanos. Las pruebas que lo inician lo paran al terminar (`embedder::StopOnDrop`).
- **Seis pruebas del crate dependen del entorno** (`sandbox-exec` anidado y `ps`). En el cierre pasaron; para correrlas fuera de un agente: `bash scripts/hdp-env-tests.sh`.
