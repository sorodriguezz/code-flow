# Evolución del conocimiento de ingeniería de HDP

## Línea base

Revisión de origen `11331f2f` de `main`, confirmada contra `origin/main`. La implementación se hizo sobre el árbol de trabajo existente. Los 20 estándares iniciales sumaban 31.044 caracteres renderizados y el catálogo real de CodeFlow mostraba 15 aplicables. Con el estimador de tres caracteres por token se midieron 1.468 tokens para el catálogo ampliado y se estimaron 595 para el resumen de chat.

| Sonda original | Extractos | Criterios directos |
| --- | ---: | ---: |
| Kafka idempotencia consumidor | 3 | 0/2 |
| SQLite UPSERT transacción | 2 | 0/1 |
| Rust Tokio spawn_blocking | 0 | 0/1 |
| React useEffect hidratación | 4 | 1/2 |

El resultado es cobertura de recuperación con una rúbrica manual, sin inferencia. Los criterios son unicidad durable, confirmación posterior al commit, garantía de conflicto de SQLite, cancelación de trabajo bloqueante iniciado, limpieza de efectos y consistencia de hidratación.

El [catálogo original](../src-tauri/src/standards/mod.rs) cubre principios de diseño, layout, errores, APIs, testing, seguridad, SQL y dependencias. TypeScript y Java tienen material intermedio sobre runtime y concurrencia. NestJS, React y Python dan principalmente convenciones. Las [skills de Architecture](../src-tauri/src/architecture/skills_table.rs) ya contienen ADR, outbox, consistencia, resiliencia, particionamiento y seguridad. Quedan pendientes unidades específicas de motores SQL, runtimes, compatibilidad de API, seguridad y rendimiento.

### Estándares en la revisión de origen

Los tokens estiman el cuerpo original a razón de tres caracteres, redondeados hacia arriba. Cada cuerpo se obtenía con `standards_get`. En el inicio de chat se enviaba la descripción según stack y configuración. `standards_review` usaba los patrones de archivos para orientar la revisión. El apartado «Verifica» de cada estándar era una lista para el lector. La ubicación tenía un comprobador propio. El servidor deduplicaba principalmente por ID y conversación, de modo que una compactación o sesión nueva podía perder texto previamente entregado. Los controles aprobados de Verification eran una vía independiente. [Catálogo](../src-tauri/src/standards/mod.rs) · [Herramientas y deduplicación](../src-tauri/src/standards/tools.rs)

| Estándar original | Tokens | Profundidad y criterio comprobable | Principal brecha |
| --- | ---: | --- | --- |
| `api-design` | 386 | Convenciones HTTP y DTO. El contrato y casos negativos admiten pruebas | Semántica exacta por método y evolución compatible |
| `clean-code` | 546 | Nombres, cohesión y código muerto. Lint puede respaldar una parte | Decisiones verificables de cohesión y el costo de abstraer |
| `debugging` | 422 | Método general y prueba de regresión reproducible | Diagnóstico de carreras, latencia o causalidad distribuida |
| `dependencies` | 376 | Elección de paquetes y lockfile. Auditoría con herramientas del stack | Compatibilidad transitiva, binaria y de licencias por caso |
| `design-patterns` | 561 | Señales y contraejemplos breves. La aplicabilidad requiere contexto | Guías pequeñas por problema, con alternativas y sus costos |
| `error-handling` | 479 | Errores tipados y bordes. Pruebas de propagación y de contrato | Errores parciales, cancelación y ownership del reintento |
| `java-concurrency` | 576 | Memoria, visibilidad, interrupción, executors y virtual threads | Compatibilidad por JDK y semántica de pinning |
| `java-testing` | 504 | Maven, Gradle, Testcontainers y ArchUnit. Ejecución comprobable | Aislamiento, paralelismo y configuración por versión |
| `java-transactions` | 546 | Proxy, lazy loading, N+1, aislamiento y locks | Efectos observables ante rollback y comportamiento de motores concretos |
| `layered-architecture` | 590 | Dirección de dependencias y responsabilidades. Se puede comparar con el grafo | Elección proporcional y contrastes con puertos y slices |
| `nestjs` | 609 | Convenciones de módulos, DI, DTO y excepciones | Ciclo de vida, alcances y transportes por versión |
| `project-structure` | 667 | Reglas de ubicación derivadas del repo. Tiene comprobación determinista | Casos ambiguos de ownership y repos compuestos |
| `python` | 433 | Convenciones de tipos, paquetes, excepciones y recursos | Runtime, asincronía y compatibilidad por versión |
| `react` | 485 | Estado, efectos, keys, componentes y accesibilidad. Algunas reglas admiten lint | Hidratación, Strict Mode y cleanup con oráculos propios |
| `security` | 480 | Validación, consultas parametrizadas, permisos y secretos. Algunos controles admiten escáneres | Amenazas y verificadores por superficie y plataforma |
| `solid-design` | 506 | Principios con contraejemplos. La valoración es contextual | Evidencia del costo del acoplamiento y alternativas sencillas |
| `sql-data-access` | 412 | Consultas, índices y migraciones. Planes y tests son observables | Locks, aislamiento y rollback real por motor y versión |
| `testing` | 469 | Pruebas orientadas a comportamiento y regresión. Oráculos observables | Pruebas de propiedades, contratos y fallos entre sistemas |
| `typescript-async` | 536 | Event loop, promesas, cancelación y concurrencia | Garantías de Node, deadlines y límites de cancelación |
| `typescript-types` | 524 | Uniones, narrowing y validación de bordes. Type checks y fixtures de entrada | Varianza, inferencia y efectos de opciones del compilador |

Los conceptos introductorios de estas fichas suelen estar cubiertos por modelos entrenados en software. Su valor local depende de conectarlos con el repositorio y sus comprobaciones. Se corrigieron tres ambigüedades del piloto sobre semántica HTTP, finalización de callbacks de Node y versiones de pinning en virtual threads. La retrocompatibilidad de migraciones y la ejecutabilidad de los bloques de verificación siguen dependiendo de tecnología, política y evidencia del proyecto. [APIs](../src-tauri/src/standards/library/api-design.md) · [TypeScript](../src-tauri/src/standards/library/typescript-async.md) · [Java](../src-tauri/src/standards/library/java-concurrency.md)

## Matriz de cobertura y taxonomía

Los dominios de la taxonomía agrupan unidades recuperables. Los IDs históricos siguen siendo válidos y las skills de Architecture conservan sus decisiones y plantillas por repositorio. [Biblioteca](../src-tauri/src/standards/library/) · [Skills de Architecture](../src-tauri/src/architecture/skills_table.rs)

| Dominio | Cobertura original | Cobertura insuficiente | Sin unidad dedicada en el catálogo original |
| --- | --- | --- | --- |
| Fundamentos | Concurrencia en Java, modelo asíncrono de JS | Complejidad, memoria y scheduling fuera de ejemplos puntuales | Algoritmos, estructuras de datos, OS, redes y representación |
| Ingeniería de software | Clean code, SOLID, errores, dependencias, APIs y layout | Contratos verificables y compatibilidad en cambios reales | Evolución de bibliotecas y migración de contratos |
| Arquitectura y patrones | Capas, patrones y skills de ADR, integración y sistemas distribuidos | Evidencia, alternativas y costo de aplicar un patrón al proyecto | Fichas de aplicabilidad de arquitecturas concretas |
| Sistemas distribuidos | Skills de mensajería, outbox, consistencia, resiliencia y particionamiento | Fronteras transaccionales, semántica de entrega e invariantes | Inbox transaccional, deadlines y reanudación tras fallos como piezas recuperables por separado |
| Persistencia | Acceso SQL, transacciones Java y skills de persistencia | Isolation, planes y estrategias de migración por motor | Unidades versionadas de SQLite, PostgreSQL y otros motores |
| Lenguajes | TypeScript, Java y convenciones de Python | Modelos de ejecución, recursos y diferencias entre versiones | Unidades de Rust, Go, C#, C/C++, Kotlin y Swift |
| Frameworks y runtimes | NestJS, React y contexto de Node en TypeScript | Ciclos de vida, rendimiento, cancelación e integración por versión | Tokio, Tauri y otros frameworks como unidades propias |
| Testing y calidad | Testing general, Java, depuración y HDP Verification | Oráculos de comportamiento, arquitectura y pruebas de recuperación | Contratos, propiedades, mutación y testing de fallos como unidades |
| Seguridad | Estándar general y skills de arquitectura defensiva | Controles verificables por plataforma y versiones | Unidades específicas de autenticación, autorización y cadena de suministro |
| Rendimiento | Diagnóstico general, paginación y referencias a I/O | Mediciones representativas y coste de decisiones | Profiling, colas, contención y latencias de cola |
| DevOps, infraestructura y SRE | Skills de Architecture en observabilidad y resiliencia | Recuperación y políticas comprobables de despliegue | Guías versionadas de plataformas e infraestructura |
| Frontend e interfaces | React y convenciones de componentes | Hidratación, accesibilidad y comportamiento en errores | Unidades de DOM semántico, estados e internacionalización |
| Ingeniería de IA | El core implementa Knowledge Engine, MCP y compactación | Convertir comportamiento observado en conocimiento portable | Unidades explícitas de recuperación, contexto y herramientas |

El piloto cubre tres faltantes con unidades de consumidor idempotente, reintentos en Node y trabajo bloqueante en Tokio. Los ejemplos delimitan el efecto que se protege, los fallos que deben reproducirse y los costos de cada decisión.

## Entrega y verificación

- Un estándar sigue siendo Markdown editable. El bloque opcional `unit` tiene dominio, SemVer, señales de intención agrupadas, compatibilidad de paquetes, invariante, fuentes y fecha de revisión. Puede declarar unidades relacionadas, checks sugeridos y una consulta de referencias. Al editarlo cambia su hash. [Selector y formato](../src-tauri/src/standards/selection.rs)
- Cada grupo de señales debe coincidir. El selector usa los tags del checkout y, cuando corresponde, la dependencia resuelta del paquete relevante. Una versión ausente no habilita la unidad versionada. La entrega automática está limitada a tres unidades. Los chats entregan invariantes, con texto adicional cuando la ruta no ofrece herramientas. La consulta explícita aprovecha la normalización léxica de Knowledge Engine. [Manifiestos](../src-tauri/src/deps/manifests/mod.rs) · [Consulta HDP](../src-tauri/src/standards/tools.rs)
- La lectura explícita valida el repositorio y los estándares activados. La deduplicación de resultados correctos queda acotada al turno identificado y tiene en cuenta repositorio, checkout, ID y hash. Ante la falta de una identidad fiable, la herramienta vuelve a entregar el contenido. Las restricciones de implementación se adjuntan de nuevo y el agente local conserva sus restricciones activas en el sistema al compactar durante el turno. Un turno nuevo vuelve a seleccionar sus unidades según la petición. Las sesiones externas tienen retención propia. Queda pendiente evaluar continuaciones breves tras compactar.
- El agente local adapta los esquemas y el despacho de las mismas herramientas de HDP. `verify_changes` requiere permiso para actuar. Las lecturas del fallback CLI de Gemini y Grok dependen del modo y del transporte disponible. Los CLI personalizados tienen la entrega de texto. [Herramientas locales](../src-tauri/src/local_agent/tools.rs) · [Registro MCP](../src-tauri/src/codemap/mcp.rs)
- `standards_get` con un ID aplicable y `references: true` puede buscar pasajes en repositorios de referencia permitidos. El material se trata como evidencia externa con procedencia. Las reglas del proyecto activo tienen precedencia. [Ámbito de referencias](../src-tauri/src/refrepos.rs) · [Recuperación](../src-tauri/src/knowledge/mod.rs)
- `standards_review` devuelve ubicación y listas de revisión. `verify_changes` muestra digest del candidato y resultados por comprobación, incluidos los que quedaron sin verificar, con cobertura cuando está disponible. Las sugerencias de una unidad jamás aprueban un comando. [Evidencia](../src-tauri/src/harness/evidence.rs) · [Arquitectura](../src-tauri/src/harness/architecture.rs)

### Compatibilidad de transporte

Las cuatro lecturas de HDP son `standards_get`, `standards_search`, `standards_structure` y `standards_review`. `verify_changes` queda sujeto a un turno y un repositorio con permiso para actuar. Esta tabla indica cómo los adapta CodeFlow. El proveedor conserva control sobre las herramientas ofrecidas al modelo y la retención de sesiones. [Chat de workspace](../src-tauri/src/commands/chat_cmd.rs) · [Chat de repositorio](../src-tauri/src/commands/claude_cmd.rs) · [MCP](../src-tauri/src/codemap/mcp.rs)

| Ruta | Entrega de conocimiento | Verificación |
| --- | --- | --- |
| Claude Code y Codex | Cuatro lecturas por MCP en una ruta con servidor HDP | MCP en turnos habilitados para actuar |
| OpenCode y Cline | Configuración de MCP por turno. La exposición en plan depende del cliente | MCP en turnos habilitados para actuar |
| Gemini y Grok | MCP en integraciones y modos compatibles. Los turnos que no usan ese transporte reciben texto pertinente | MCP cuando la ruta de escritura ofrece el servidor |
| Agente local | Mismos esquemas y despacho desde sus herramientas locales. El invariante queda en el sistema al compactar | Despacho local con permiso de escritura |
| CLI personalizado | Texto pertinente al turno | Comprobaciones aprobadas desde CodeFlow |

## Experimento local reproducible

El runner reutiliza la ejecución de tareas del evaluador de CodeFlow. Usa repositorios efímeros, dependencias de Node incorporadas y oráculos de comportamiento independientes. El corpus piloto cubre deduplicación tras rollback, reintentos con deadline y compatibilidad sin un patrón nuevo. Los brazos se alternan por tarea y repetición. A usa solo la petición. B reproduce el contexto del HDP anterior para el agente local. C añade la selección con invariantes. D da acceso adicional a una referencia sintética sobre la bandeja de entrada a través de Knowledge Engine.

Ejecutar desde `src-tauri/` con un directorio de datos de prueba, el runtime local preparado y el modelo descargado en su catálogo.

```bash
CODEFLOW_EVAL=1 CODEFLOW_EVAL_MODEL=qwen3-4b-instruct-2507 \
CODEFLOW_EVAL_CTX=8192 CODEFLOW_HDP_EVAL_ARMS=ABCD \
CODEFLOW_HDP_EVAL_RUNS=1 CODEFLOW_HDP_EVAL_OUT=/tmp/codeflow-hdp.json \
cargo test --lib engineering_abcd -- --ignored --nocapture
```

Cada observación almacena el resultado, los IDs esperados y entregados, la procedencia de la referencia, el tamaño asignable a HDP, los tokens de la inferencia y los tiempos de selección y ejecución. Una repetición permite depurar el diseño. Para una decisión de despliegue, repetir con más modelos y tareas reservadas, medir partidas con y sin herramientas y revisar costo por tarea completada. Las tareas de concurrencia real, arquitectura, optimización de consultas, seguridad y contratos siguen siendo cobertura pendiente del corpus.

La línea base del agente local con Qwen3 4B Instruct Q4_K_M, ventana de 8.192 y una repetición dio estos resultados. Los tokens de inferencia acumulan los pasos del agente. Los de HDP estiman el texto adicional una vez por tarea. Los tiempos reflejan la máquina de prueba durante esa ejecución.

| Brazo | Tareas aprobadas | Tokens de inferencia registrados | Tokens estimados de HDP | Segundos de ejecución |
| --- | ---: | ---: | ---: | ---: |
| A | 1/3 | 35.315 | 0 | 131,49 |
| B | 1/3 | 70.407 | 1.611 | 209,52 |
| C | 1/3 | 32.940 parciales | 1.880 | 253,78 |
| D | 1/3 | 72.725 | 1.995 | 258,57 |

Los cuatro brazos solo aprobaron la tarea reservada sobre compatibilidad. C y D seleccionaron las dos unidades esperadas en las dos tareas pertinentes y ninguna en la tarea reservada. Solo D recibió un pasaje de referencia, `durable-inbox.md:1-2`. La selección de C tardó entre 12 y 108 ms. La selección y referencia de D tardó entre 82 y 189 ms. Los tiempos de A/B y C/D vienen de dos invocaciones en la misma máquina, con distinta carga concurrente, y son descriptivos.

C agotó el presupuesto efectivo de entrada en la tarea de reintentos. El ejecutor no devolvió los tokens de esa tarea abortada. Las demás tareas fallidas no satisficieron el oráculo o no dejaron un candidato que se pudiera cargar. B se midió durante el ajuste de una línea introductoria de su reproducción del HDP anterior. El piloto permite observar la pertinencia de la selección en este corpus. La mejora de calidad y el ahorro de tokens siguen por demostrar.

## Recuperación y pruebas manuales

El benchmark de CodeMap de la revisión de origen documentaba `retrieval-absent` con Qwen3 Embedding. Se reprodujo en el árbol de trabajo con el embedder real, antes del ajuste. Cuatro consultas con respuesta resultaron correctas y la consulta sin respuesta devolvió README, código, ADR y notas sin evidencia pertinente. Se mantiene el umbral de coseno. La nueva comprobación exige evidencia de una de las alternativas técnicas explícitamente nombradas para los pasajes semánticos en preguntas que contraponen opciones. Tras el ajuste pasaron las cinco consultas del benchmark, incluida la multilingüe. La abstención semántica en preguntas generales queda pendiente. [Benchmark de CodeMap](../src-tauri/src/knowledge/code_bench.rs) · [Filtro](../src-tauri/src/knowledge/mod.rs)

Para un overlay sin medición, la colección base queda fuera de los candidatos antes de ordenar, tanto en el índice léxico como en el vectorial. Se sigue informando cobertura parcial. Hay una regresión con más candidatos de la colección base que el presupuesto de recuperación, y una prueba existente que modifica dos veces un fichero de un worktree.

Quedan pendientes las comprobaciones de extremo a extremo con la UI instalada y una cuenta real para «Enviar ahora» mientras un turno espera subagentes, la segunda cuenta de Claude durante un turno largo, los párrafos de Codex en vivo y un agente que edita un worktree mientras se recupera contexto. Los resultados automatizados de componentes y el benchmark no equivalen a esas sesiones.

La marca de pausa del panel de repositorio vive en la base local. Se excluye del respaldo porque guarda una sesión del proveedor y puede programar una reanudación para una cuenta de esta instalación. Restaurar esos identificadores y temporizadores en otra instalación podría reanudar trabajo con un contexto o una cuenta distintos.

En la máquina de prueba, el chequeo de avisos de terceros difiere del archivo versionado por `fsevents 2.3.3`, presente como dependencia opcional en macOS. Los lockfiles quedaron intactos y el workflow de chequeo corre en Linux. [Generador](../scripts/build-third-party-notices.mjs) · [Workflow](../.github/workflows/check.yml)

La suite del frontend pasó con 4.527 pruebas y dos omitidas por su configuración. También pasaron TypeScript, traducciones, el control de bytes y `git diff --check`. En la compilación final pasaron las 39 pruebas de Knowledge Engine y las 17 enfocadas en HDP, pausa, formato en vivo y cobertura del respaldo.

La ejecución completa de Rust anterior a la corrección final de procedencia dio 5.544 pruebas aprobadas, 140 omitidas y tres fallos. La prueba de procedencia pasó en la compilación final. La prueba de la ubicación histórica de datos pasó por separado al quitar el `CODEFLOW_HOME` temporal. La prueba de sockets de Jupyter falló también aislada al no observar la salida de una ejecución. [Ubicación de datos](../src-tauri/src/paths.rs) · [Prueba de Jupyter](../src-tauri/src/jupyter/kernel.rs)

Los cambios se concentran en el catálogo y sus unidades, la preparación de contexto en ambos chats, los adaptadores local y MCP, el ranking de Knowledge Engine, los resultados de Verification, el evaluador local, la pausa y su selector de subagentes, y los temas del editor. [Catálogo](../src-tauri/src/standards/mod.rs) · [Unidades](../src-tauri/src/standards/library/) · [Evaluador](../src-tauri/src/evals/hdp.rs) · [Knowledge Engine](../src-tauri/src/knowledge/mod.rs) · [Verification](../src-tauri/src/harness/evidence.rs) · [Pausa](../src-tauri/src/chat_pause.rs) · [Proveedores](../src/components/settings/ProvidersSection.tsx) · [Temas](../src/components/settings/ThemeSettings.tsx) · [Changelog](../CHANGELOG.md)

## Criterios y siguientes iteraciones

1. Repetir A/B/C/D con semillas, modelos y ventanas explícitas. Ampliar oráculos a concurrencia, SQL, arquitectura, seguridad defensiva y contratos. Registrar éxito, brechas de selección, contexto, latencias y recursos antes de ampliar el catálogo.
2. Comprobar las cuatro rutas manuales y validar reentrega de invariantes y fallbacks con proveedores instalados. Las pruebas automáticas deben cubrir cambios de sesión, checkout, reglas y compactación del agente local.
3. Agregar unidades versionadas a partir de casos donde el benchmark muestre carencias. Cada unidad debe tener condiciones de uso, compromisos, fuente primaria y una comprobación reproducible de su afirmación central.
4. Conectar reglas a comprobaciones aprobadas conforme existan analizadores fiables. Las observaciones contextuales quedan en la revisión. Medir latencia del selector, costo por tarea resuelta y falsos positivos de los buscadores antes de extender la recuperación.
