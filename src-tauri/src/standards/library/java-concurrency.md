---
id: java-concurrency
title: Concurrencia en Java
description: Decidir quién es dueño de cada estado mutable. Visibilidad y atomicidad del modelo de memoria, executors acotados, interrupción y virtual threads.
applies: [java, kotlin]
files: ["*.java", "*.kt"]
origin: hdp
domain: languages.java
rules:
  - id: "HDP-JCONC-001"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Para cada estado mutable compartido deja explícita la regla que lo protege (@GuardedBy, nombre o comentario): confinado a un hilo, inmutable, lock con nombre o estructura concurrente. volatile da visibilidad, no atomicidad."
    rationale: "Sin una relación happens-before una escritura puede no verse en otro hilo, y count++ sobre un volatile pierde actualizaciones."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "JLS 17.4.5 leído: unlock/lock, escritura/lectura volatile, Thread.start y join crean happens-before; sin él hay data race. count++ lo deduzco de que ++ es lectura+escritura (no atómico). Aclaré que «declara» es dejar explícita la regla, no una anotación obligatoria. No pude ejecutar Java (no hay JRE) para medir la pérdida de actualizaciones." }
    sources:
      - { url: "https://docs.oracle.com/javase/specs/jls/se21/html/jls-17.html", title: "JLS 17: Threads and Locks", kind: "specification", claim: "Una escritura a un campo volatile, el unlock de un monitor, Thread.start y Thread.join establecen relaciones happens-before.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JCONC-002"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Trata check-then-act y read-modify-write sobre estado compartido como un solo paso atómico: ConcurrentHashMap.computeIfAbsent o merge, compareAndSet o un lock que cubra ambos pasos; HashMap.computeIfAbsent no es atómico."
    rationale: "Dos hilos pueden intercalarse entre la comprobación y la acción y ambos actuar sobre una premisa ya falsa."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "test", verifiers: ["check:unit", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Javadoc de ConcurrentHashMap leído: computeIfAbsent es atómico, función corta que no modifica el mapa. La regla nombraba computeIfAbsent sin decir que solo lo es en mapas concurrentes; lo precisé. Fuente sustituida por una que sí respalda la afirmación." }
    sources:
      - { url: "https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/ConcurrentHashMap.html", title: "ConcurrentHashMap (Java SE 21)", kind: "official", claim: "computeIfAbsent se ejecuta de forma atómica; la función debe ser corta y no modificar el mapa.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JCONC-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "convention"
    statement: "Propaga la interrupción: restaura el flag con Thread.currentThread().interrupt() o relanza InterruptedException; nunca la tragues."
    rationale: "Tragar la interrupción impide que el hilo o el executor se detengan al cerrar y oculta la petición de cancelación."
    applies: { all: ["stack:java"], any: ["operation:error-handling", "operation:resource-management"] }
    exceptions:
      - { id: "thread-terminates", when: "el hilo termina justo ahí (return desde run) y nadie más consulta su flag", requires: "que el return sea la respuesta deliberada a la interrupción" }
    verification: { mode: "contextual", verifiers: ["contextual:review", "structural:empty-catch"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Tutorial y Javadoc de Thread leídos: la excepción limpia el flag, así que tragarla pierde la petición. El tutorial NO dice «debe detenerse» (deja la respuesta al programador), así que corregí el claim. Añadí excepción: el tutorial mismo hace return desde run al interrumpirse. Sigue siendo convención de CodeFlow (MUST), no invariante del lenguaje." }
    sources:
      - { url: "https://docs.oracle.com/javase/tutorial/essential/concurrency/interrupt.html", title: "Java Tutorials: Interrupts", kind: "official", claim: "Por convención, un método que sale lanzando InterruptedException limpia el estado de interrupción; el hilo interrumpido debe cooperar con su propia interrupción.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/Thread.html", title: "Thread (Java SE 21)", kind: "official", claim: "Al lanzar InterruptedException desde sleep/join/wait el estado de interrupción se limpia.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JCONC-004"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No anides dos locks en distinto orden en distintos lugares: fija un orden global de adquisición y respétalo."
    rationale: "Dos hilos que toman A y B en orden opuesto se bloquean mutuamente para siempre."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    exceptions:
      - { id: "timed-try-lock", when: "se usa tryLock con tiempo límite y marcha atrás en vez de bloquear", requires: "que el fallo de adquisición libere lo ya tomado y se reintente o se informe" }
      - { id: "never-nested", when: "los locks nunca se mantienen a la vez", requires: "que cada lock se libere antes de tomar el otro" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Tutorial de Oracle sobre deadlock leído: respalda la definición y el cruce de monitores; NO menciona orden global (esa prescripción es doctrina estándar, no citada). Precisé «anida» (solo importa si se mantienen a la vez) y añadí excepciones tryLock con timeout y locks no anidados. Invariante: el interbloqueo cruzado es reproducible por construcción. No pude ejecutar Java." }
    sources:
      - { url: "https://docs.oracle.com/javase/tutorial/essential/concurrency/deadlock.html", title: "Java Tutorials: Deadlock", kind: "official", claim: "Deadlock: dos o más hilos bloqueados para siempre esperándose entre sí; el ejemplo cruza dos métodos synchronized.", status: "verified", reviewed_at: "2026-12-09" }
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "El orden de adquisición de locks es único en todo el código.", status: "policy" }
  - id: "HDP-JCONC-005"
    version: "2.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No compartas entre hilos objetos no thread-safe como SimpleDateFormat o un EntityManager de la factory; crea uno por uso, sincroniza externamente o usa una alternativa segura (DateTimeFormatter)."
    rationale: "Estos objetos guardan estado interno mutable: el uso concurrente produce resultados corruptos o excepciones intermitentes."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    exceptions:
      - { id: "shared-em-proxy", when: "es el EntityManager compartido (proxy transaccional) que el contenedor o Spring inyectan con @PersistenceContext", requires: "que sea el proxy, no un EntityManager extendido ni uno creado a mano" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Javadoc de SimpleDateFormat y guía JPA de Spring leídos. Subí a invariante: compartirlo sin sincronizar es un defecto en cualquier proyecto (la doc lo dice). Corregí un falso positivo: el EntityManager inyectado por Spring es un proxy compartido y seguro, así que añadí esa excepción. Alternativa precisada como DateTimeFormatter." }
    sources:
      - { url: "https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/text/SimpleDateFormat.html", title: "SimpleDateFormat (Java SE 21)", kind: "official", claim: "Los formatos de fecha no están sincronizados: se recomienda una instancia por hilo o sincronización externa; DateTimeFormatter es la alternativa inmutable y segura.", status: "verified", reviewed_at: "2026-12-09" }
      - { url: "https://docs.spring.io/spring-framework/reference/data-access/orm/jpa.html", title: "Spring Framework: JPA", kind: "official", claim: "Las instancias de EntityManager no son thread-safe; el EntityManager compartido inyectado con @PersistenceContext es un proxy thread-safe.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JCONC-006"
    version: "1.1.0"
    severity: "SHOULD"
    authority: "recommendation"
    statement: "Crea cada executor con cola acotada, nombre de hilos y cierre ordenado (shutdown y awaitTermination, o try-with-resources desde JDK 19); no uses colas ilimitadas ni lo dejes sin cerrar."
    rationale: "Una cola sin límite convierte la sobrecarga en falta de memoria, y un executor sin cierre retiene hilos y recursos."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    exceptions:
      - { id: "virtual-thread-per-task", when: "el executor es de un hilo virtual por tarea (sin cola)", requires: "que la concurrencia se limite con otro mecanismo (p. ej. Semaphore) si hace falta" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "Javadoc de ThreadPoolExecutor y ExecutorService leídos: cola ilimitada admite crecimiento sin tope, acotada evita agotamiento; ExecutorService.close() existe desde 19. Añadí cierre por try-with-resources y la excepción de executors por hilo virtual, que no tienen cola. SHOULD/recomendación se mantiene." }
    sources:
      - { url: "https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/concurrent/ThreadPoolExecutor.html", title: "ThreadPoolExecutor (Java SE 21)", kind: "official", claim: "Una cola ilimitada admite crecimiento sin tope si las tareas llegan más rápido de lo que se procesan; la cola acotada ayuda a evitar el agotamiento de recursos.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-JCONC-007"
    version: "1.0.0"
    severity: "SHOULD_NOT"
    authority: "convention"
    statement: "No arregles una carrera con Thread.sleep, un reintento o un synchronized más amplio que no puedas justificar; identifica el estado compartido y protégelo."
    rationale: "Un sleep o un lock ancho oculta la carrera hasta que cambia el timing o la carga, y suma contención sin explicar la causa."
    applies: { all: ["stack:java"], any: ["file:*.java", "file:*.kt"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "codeflow-convention", outcome: "confirmed", note: "Política de ingeniería de CodeFlow: no se arregla una carrera alterando el timing. Es razonamiento de primeros principios (un sleep no crea happens-before) y no necesita fuente externa. SHOULD_NOT/convención es proporcionado." }
    sources:
      - { title: "Convención de ingeniería de CodeFlow", kind: "codeflow", claim: "Una carrera se corrige protegiendo el estado, no alterando el timing.", status: "policy" }
---
# Concurrencia en Java

Propósito: código correcto en un hilo no dice nada sobre dos. Decide quién es dueño de cada
estado mutable antes de cambiar cómo se usa.

## Contexto

El modelo de memoria no promete que una escritura de un hilo se vea en otro sin una relación
happens-before: escritura `volatile` y lectura posterior, liberar y tomar el mismo monitor,
`Thread.start`/`join`. Los campos `final` tienen garantías especiales de inicialización cuando el objeto no escapa del constructor. `volatile` da
visibilidad, no atomicidad: `count++` sobre un volatile pierde actualizaciones. Un objeto
retenido por un campo estático, una caché sin expulsión o un listener nunca removido es una
fuga de memoria en la JVM.

## Haz

- Lista el estado mutable compartido y, para cada uno, la regla que lo protege: confinado a
  un hilo, inmutable, protegido por un lock con nombre, o en una estructura concurrente.
- Trata check-then-act y read-modify-write como un solo paso: `computeIfAbsent`,
  `compareAndSet`, o un lock que cubra ambos.
- Publica objetos de forma segura: campos `final`, o referencia `volatile`/con lock.
- Cada executor con cola acotada, nombre y cierre (`shutdown` + `awaitTermination`, o try-with-resources desde JDK 19). Propaga la interrupción: restaura el flag
  o relanza; nunca te tragues `InterruptedException`.
- Virtual threads para I/O bloqueante según la versión instalada. En JDK 21, bloquear dentro de `synchronized` puede retener el carrier; JDK 24 (JEP 491) lo corrige, y el pinning que queda es el de métodos `native` y funciones foráneas. Mide el pinning restante y la contención del monitor.

## No hagas

- Arreglar una carrera con `Thread.sleep`, un reintento o un `synchronized` más amplio que no puedes justificar.
- Anidar dos locks en distinto orden en distintos lugares.
- Compartir `SimpleDateFormat`, un `EntityManager` u otro objeto no thread-safe.

## Verifica

Reproduce con un test que arranque las operaciones en competencia a la vez (latch, muchas
iteraciones) y compruebe un invariante.
