---
id: security
title: Seguridad
description: Entrada siempre no confiable, consultas parametrizadas, sin secretos en el código, autorización en el servidor y datos sensibles protegidos en logs y respuestas.
applies: [all]
origin: codeflow
domain: security
rules:
  - id: "HDP-SEC-001"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No construyas SQL ni comandos del sistema concatenando datos no confiables: usa consultas parametrizadas y APIs que reciben los argumentos por separado; un identificador dinámico (tabla, columna, orden) sale de una lista permitida. Una ruta de archivo con datos no confiables se resuelve y se confina a un directorio base."
    rationale: "La concatenación convierte datos en instrucciones: la base de datos o la shell ejecutan lo que el atacante escribió. Parametrizar separa datos de código; lo que no se puede parametrizar se limita a valores conocidos."
    applies: { any: ["operation:sql", "operation:shell-command", "operation:file-path-access"] }
    related: ["HDP-SEC-007", "HDP-SQLID-001"]
    verification: { mode: "static", verifiers: ["structural:sql-concatenation", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP SQLi (consultas parametrizadas como defensa principal; nombres de tabla, columna y orden con lista permitida de valores fijos) y CWE-89/78 leídos. La parte de rutas no estaba respaldada: añadí CWE-22 (leído) y reformulé: una ruta no se parametriza, se resuelve y se confina. El detector structural:sql-concatenation solo cubre SQL; el resto va por lectura." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html", title: "SQL Injection Prevention Cheat Sheet", kind: "standard", claim: "Las consultas parametrizadas son la defensa principal; nombres de tabla, columna y orden usan opciones fijas de la aplicación.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/89.html", title: "CWE-89: SQL Injection", kind: "standard", claim: "Neutralización incorrecta de elementos especiales en un comando SQL.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/78.html", title: "CWE-78: OS Command Injection", kind: "standard", claim: "Neutralización incorrecta de elementos especiales en un comando del sistema operativo.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/22.html", title: "CWE-22: Path Traversal", kind: "standard", claim: "El producto usa entrada externa para construir una ruta que debería quedar bajo un directorio restringido sin neutralizar los elementos especiales, y la ruta puede resolver fuera de él.", status: "verified", reviewed_at: "2026-12-09" }
  - id: "HDP-SEC-002"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No escribas secretos (contraseñas, tokens, claves, cadenas de conexión) en el código, en pruebas, en fixtures ni en logs: léelos del gestor de secretos o de la configuración del entorno que usa el proyecto."
    rationale: "Un secreto en el código viaja con cada copia, commit y log, y no se puede revocar sin cambiar el código. Fuera del repositorio se rota y se audita."
    exceptions:
      - { id: "obvious-placeholder", when: "un valor ficticio y evidente en una prueba o un ejemplo", requires: "que no sea una credencial válida de ningún entorno" }
    verification: { mode: "static", verifiers: ["structural:hardcoded-secret"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "CWE-798 y OWASP Secrets Management leídos: los secretos incrustados en el código fuente son una debilidad reconocida y la gestión centralizada los evita. Excepción de marcador evidente razonable. El detector structural:hardcoded-secret es parcial (asignaciones con literal de 8+ caracteres)." }
    sources:
      - { url: "https://cwe.mitre.org/data/definitions/798.html", title: "CWE-798: Use of Hard-coded Credentials", kind: "standard", claim: "Las credenciales escritas en el código son una debilidad reconocida.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html", title: "Secrets Management Cheat Sheet", kind: "standard", claim: "Los secretos escritos en el código fuente son un riesgo que la gestión de secretos evita.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-SEC-003"
    version: "1.1.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Comprueba la autorización en el servidor en cada operación sobre un recurso: que quien llama pueda hacer esa acción sobre ese recurso concreto, no solo que esté autenticado; un control en el cliente no cuenta."
    rationale: "Autenticar dice quién es; autorizar dice qué puede hacer con qué. Sin la comprobación por recurso, cualquier usuario válido accede a datos ajenos cambiando un identificador."
    applies: { any: ["operation:http-handler"] }
    exceptions:
      - { id: "public-by-design", when: "el recurso o endpoint es público por diseño (salud del servicio, documentación, contenido sin dueño)", requires: "que la decisión sea explícita y que no exponga datos de un usuario o tenant concreto" }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP Authorization Cheat Sheet leída: nunca confiar en controles de acceso del cliente; validar permisos en cada petición. CWE-862 (falta de autorización) leída. Añadí la excepción de recursos públicos por diseño, que faltaba y hacía el MUST inaplicable a /health o a documentación. No leí la hoja de IDOR: la parte «sobre ese recurso concreto» se apoya en CWE-862 y en el principio de mínimo privilegio." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html", title: "Authorization Cheat Sheet", kind: "standard", claim: "Nunca se debe confiar en controles de acceso del lado del cliente.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/862.html", title: "CWE-862: Missing Authorization", kind: "standard", claim: "Falta de comprobación de autorización.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-SEC-004"
    version: "1.0.0"
    severity: "MUST"
    authority: "invariant"
    statement: "Valida en el servidor los datos que llegan de fuera (tipo, tamaño, formato, valores permitidos) antes de usarlos."
    rationale: "Todo lo que cruza el borde del programa puede estar mal formado o ser hostil; validarlo una vez en el borde evita que cada capa lo asuma correcto."
    applies: { any: ["operation:external-input"] }
    related: ["HDP-TS-002", "HDP-VALID-001"]
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP Input Validation leída: validar en el servidor aunque el navegador valide también, preferir lista permitida, aplicar límites de tamaño antes de parsear. Relacionada con HDP-VALID-001 (que concreta cómo: parsear una vez en el borde)." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html", title: "Input Validation Cheat Sheet", kind: "standard", claim: "La validación se hace del lado del servidor y preferentemente con listas permitidas.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-SEC-005"
    version: "1.1.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No registres en logs contraseñas, tokens, identificadores de sesión, claves ni datos personales sensibles (salud, identificadores oficiales como el RUT): registra identificadores opacos o datos enmascarados; el resto de datos personales, solo si hacen falta y minimizados."
    rationale: "Los logs se copian, se retienen y los leen más personas que los datos originales; lo sensible que entra en ellos se filtra fuera de sus controles."
    applies: { any: ["operation:logging"] }
    verification: { mode: "contextual", verifiers: ["contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "corrected", note: "OWASP Logging Cheat Sheet leída: no registrar directamente contraseñas, tokens de acceso, valores de identificación de sesión (hashearlos si hace falta), claves, cadenas de conexión ni datos personales sensibles (salud, identificadores gubernamentales); para datos personales no sensibles (nombres, teléfonos, correos) recomienda considerar desidentificación. El enunciado prohibía todo dato personal; lo ajusté a la fuente. El cuerpo conserva la regla más estricta de CodeFlow para correos." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html", title: "Logging Cheat Sheet", kind: "standard", claim: "Contraseñas, identificadores de sesión y datos personales sensibles no se registran directamente.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/532.html", title: "CWE-532: Insertion of Sensitive Information into Log File", kind: "standard", claim: "Escribir información sensible en archivos de log.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-SEC-006"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No desactives la validación de certificados TLS ni evalúes como código datos externos (eval, new Function)."
    rationale: "Sin validar el certificado cualquiera en la red se hace pasar por el servidor; evaluar datos como código entrega la ejecución a quien los escribió."
    exceptions:
      - { id: "self-signed-test", when: "una prueba local contra un certificado autofirmado que la propia prueba genera", requires: "que el código de producción no pueda tomar ese camino" }
    verification: { mode: "static", verifiers: ["structural:tls-verification-off", "structural:dynamic-eval"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "CWE-295 y CWE-95 leídas. La regla agrupa dos prohibiciones distintas; el detector structural:dynamic-eval marca cualquier eval( o new Function( (posible violación a leer: eval de una constante no es inyección), por eso coverage partial. Excepción de prueba local autofirmada razonable." }
    sources:
      - { url: "https://cwe.mitre.org/data/definitions/295.html", title: "CWE-295: Improper Certificate Validation", kind: "standard", claim: "Validación incorrecta de certificados.", status: "verified", reviewed_at: "2026-12-08" }
      - { url: "https://cwe.mitre.org/data/definitions/95.html", title: "CWE-95: Eval Injection", kind: "standard", claim: "Neutralización incorrecta de directivas en código evaluado dinámicamente.", status: "verified", reviewed_at: "2026-12-08" }
  - id: "HDP-SEC-007"
    version: "1.0.0"
    severity: "MUST_NOT"
    authority: "invariant"
    statement: "No insertes HTML construido con datos no confiables (dangerouslySetInnerHTML, innerHTML, v-html) sin sanitizarlo con una biblioteca probada."
    rationale: "El navegador ejecuta lo que llega como HTML; sin sanitizar, un dato del usuario se vuelve un script en la sesión de otro."
    applies: { any: ["operation:html-rendering"] }
    verification: { mode: "static", verifiers: ["structural:html-injection-sink", "contextual:review"], coverage: "partial" }
    review: { reviewed_at: "2026-12-09", basis: "verified-source", outcome: "confirmed", note: "OWASP XSS Prevention leída: recomienda DOMPurify para sanear HTML y cita dangerouslySetInnerHTML sin sanear como escotilla insegura; también aconseja evitar sinks como innerHTML y usar textContent. El enunciado se limita a HTML con datos no confiables, así que HTML estático no cae. El detector marca también asignaciones triviales (innerHTML = ''): posible violación a leer." }
    sources:
      - { url: "https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html", title: "Cross Site Scripting Prevention Cheat Sheet", kind: "standard", claim: "El HTML no confiable se sanitiza (p. ej. DOMPurify); dangerouslySetInnerHTML de React es una vía de riesgo.", status: "verified", reviewed_at: "2026-12-08" }
---
# Seguridad

Propósito: que el cambio no abra una puerta. La mayoría de las vulnerabilidades son entradas
confiadas, secretos expuestos o permisos que no se revisan.

## Haz

- Trata toda entrada externa como no confiable: valida tipo, tamaño y formato en el borde.
- Usa consultas parametrizadas o el ORM. Nunca concatenes entrada en SQL, comandos de shell,
  rutas de archivo ni HTML.
- Revisa autorización en el servidor, en cada operación: que el usuario pueda hacer eso sobre
  ese recurso, no solo que esté autenticado.
- Lee secretos de variables de entorno o del gestor de secretos del proyecto.
- Escapa la salida según el contexto (HTML, atributos, URLs). En React, nada de
  `dangerouslySetInnerHTML` con datos del usuario.
- Limita lo que devuelves: solo los campos que el cliente necesita.

## No hagas

- Escribir contraseñas, tokens, connection strings o claves en el código, en tests o en logs.
- Registrar datos personales o de salud (RUT, diagnósticos, correos) en logs.
- Desactivar validaciones TLS, CORS abierto a `*` con credenciales, o `eval` de datos externos.
- Confiar en validaciones hechas solo en el frontend.
- Agregar dependencias sin revisar que estén mantenidas y sin vulnerabilidades conocidas.

## Verifica

- Hay un test que envía entrada inválida o maliciosa y ve el rechazo.
- Un usuario sin permiso recibe 403/404 en el endpoint cambiado.
- `git diff` no contiene secretos ni datos personales reales.
