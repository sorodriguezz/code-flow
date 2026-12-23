<div align="center">

<img src="src-tauri/icons/128x128@2x.png" width="88" alt="CodeFlow" />

# CodeFlow

### Un espacio de trabajo de escritorio para todo el recorrido de un cambio, del requisito a lo que corre en producción, con la IA que tú elijas.

Escribe el requisito, diseña la pantalla, cambia el código, verifícalo, míralo correr y documéntalo
en una sola app nativa. Catorce apps comparten un workspace con tus repositorios: revisa el pull
request y mira su build; prueba el endpoint, consulta la base de datos, mira dentro del broker y
entra a la máquina o al contenedor donde corre, sin salir de la ventana. **Tú decides qué modelo
hace qué.**

![versión](https://img.shields.io/badge/versión-3.0.27-6C5CE7)
![plataforma](https://img.shields.io/badge/plataforma-Windows%20%7C%20macOS-2D3436)
![proveedores](https://img.shields.io/badge/IA-7%20motores-00B894)
![idiomas](https://img.shields.io/badge/idiomas-EN%20%7C%20ES-0984E3)

[English](README.md) · **Español**

<img src="docs/screenshots/windows.png" alt="El repositorio en la ventana principal y el cliente de API en una ventana propia" width="900" />

<sub>El repositorio en la ventana principal, y el cliente de API sacado a una ventana propia.</sub>

</div>

---

CodeFlow reúne en un solo sitio lo que normalmente está repartido entre un cliente de Git, la web de
GitHub/GitLab/Azure DevOps, un tablero de Jira, monday o Azure, un cliente REST, una herramienta de
bases de datos, un explorador de brokers, un cliente SSH, un panel de contenedores, un visor de
métricas, logs y trazas, una herramienta de diseño, una app de notas y una terminal aparte. Un cambio suele pasar por todos: nace en un requisito o en una reunión, se
vuelve una historia y un diseño, pasa a una rama y a un pull request, se verifica y termina
documentado. CodeFlow le da a cada uno de esos pasos su propia app y lleva la cuenta de cómo se
conectan entre sí.

**Dos cosas la distinguen.** No te casa con un proveedor de IA: usa varios a la vez y dale cada
tarea al modelo que le venga bien, incluido uno **local** si tu código no puede salir de tu máquina.
Y no es un cliente de Git con extras: Git es una de sus partes, no el centro. El rail del costado
tiene catorce apps, casi todas del workspace y no de un repositorio en particular; cada
repositorio suma sus propias pestañas, y cualquier app o repositorio puede sacarse a una ventana
propia.

## 🧩 Un workspace: las apps y las pestañas

Cada icono del rail es una app completa, no un panel. Casi todas pertenecen al **workspace**, así que
cambiar de cliente cambia a la vez los repositorios, las colecciones, las conexiones, las notas y los
diseños — y ninguna se filtra a la ventana del cliente siguiente. Cuatro son las mismas en cualquier
workspace: Llavero, Chat, Contenedores y Herramientas.

**Las apps del rail**

| App | Qué es |
|---|---|
| **Cliente de API** | Colecciones, entornos y peticiones — REST · GraphQL · WS · gRPC · MQTT · SSE |
| **Bases de datos** | Conexiones, consolas y datos — 66 bases de datos, de SQLite a Snowflake — los brokers de mensajería (Kafka, RabbitMQ, NATS y Event Hubs) y archivos Parquet, CSV o JSON consultados con SQL |
| **Agentes** | Roles con su propio modelo, y las tareas, cadenas y equipos en los que trabajan |
| **Especificación** | Documentación, historias, criterios de aceptación y pruebas, escritas aquí y publicadas donde tu equipo las lee |
| **Remoto** | Hosts SSH con sus shells, túneles, archivos y pantallas, más almacenamiento en S3 y Azure |
| **Notas** | Cuadernos en Markdown con etiquetas, plantillas, panel de IA y reuniones grabadas |
| **Diagramas** | Diagramas de flujo, ER, pizarras y Mermaid — DBML, draw.io completo y «Dibujar con IA» en todos |
| **Llavero** | Contraseñas, claves, tarjetas y documentos, cifrados con una contraseña maestra |
| **Chat** | Conversaciones con tus CLI de IA en una sola lista, con o sin repositorio |
| **Flujos** | Automatizaciones con nodos: horarios, scripts, APIs e IA |
| **Arquitectura** | La arquitectura de un sistema como documento: dibujada, revisada, simulada y explicada |
| **Diseño** | Diseño UI/UX con IA: pantallas con layout real, tokens, componentes y prototipo, exportado a React (beta) |
| **Contenedores** | Docker, Podman, Kubernetes y Azure en esta máquina |
| **Herramientas** | Una caja de herramientas para desarrollo: codificadores, JWT, formateadores y generadores, todo local |

**Las pestañas de un repositorio**

| Pestaña | Qué muestra |
|---|---|
| **Grafo** | El historial de commits y lo que cambió cada uno |
| **Cambios** | Preparar, confirmar y descartar, con una revisión de IA de lo que aún no está en un commit |
| **Editor** | Monaco con servidores de lenguaje, notebooks, depuración, terminales y servicios |
| **Revisor** | Qué se verificó en el commit en el que estás, y el pipeline de build, tests, SonarQube y Quality Gate corriendo en tu máquina |
| **Mapa** | Los archivos y las declaraciones del repositorio, y quién usa qué |
| **Variables** | Los archivos de variables del repositorio lado a lado: qué falta en cuál, qué está vacío y qué lee el código sin que ninguno lo declare |
| **Pipelines** | Las ejecuciones de CI del host enlazado: grafo, logs, aprobaciones, artefactos |

Pipelines aparece solo en los repositorios enlazados a un host que tiene CI, y la pestaña Revisor se
enciende desde Ajustes. Alrededor de las apps y las pestañas está lo que no es ni una cosa ni la
otra: los pull requests, el panel de terminal y servicios, la wiki escrita desde el código, veinte
generadores de proyectos, los respaldos cifrados, la **Pregunta rápida** con un atajo y **Codi**, el
asistente de voz.

## 🧵 Hilo: qué está atado a qué

Un cambio deja piezas en varias apps: la reunión donde se decidió, la historia, el diseño, la rama,
el pull request, los controles, la documentación. **Hilo** muestra cómo se conectan esas piezas,
partiendo desde cualquiera de ellas.

- **Lo relacionado, en cada cosa.** Una nota, una historia, un diseño, un documento de arquitectura,
  un ticket, una tarjeta del tablero y un pull request muestran lo que tienen ligado, sea del tipo
  que sea: la reunión de la que salió una nota, el ticket con el que se publicó una historia, la
  rama y el pull request donde se trabaja, su revisión, el entorno donde se probó, la tarea, la
  cadena o el equipo que lo implementó, y los chats que lo citaron. Cada una se abre con un clic en
  su app, aunque esté en otro workspace.
- **«Ver recorrido» dibuja el camino completo** en columnas — Origen, Requisito, Diseño, Código,
  Verificación y Documentación — hasta tres pasos de distancia. Una etapa sin nada se ve vacía, así
  que una historia sin diseño, o código que nadie verificó, quedan a la vista.
- **«Vincular» ata dos cosas a mano.** Busca por nombre entre las historias, diseños, tickets,
  ramas, pull requests, notas, diagramas, tareas y chats del workspace, y también entre
  repositorios, commits, corridas de pipeline, flujos, colecciones y peticiones del cliente de API
  y conexiones de base de datos. El vínculo aparece en las dos cosas y se quita desde cualquiera. Lo que otra app ya guarda (la rama de un ticket, la reunión
  de una nota) aparece solo.
- **Solo se guardan hechos.** Un chat que cita una nota, una historia, un diseño, un documento de
  arquitectura, otro chat o un artefacto deja registro de eso, y también uno que crea un diseño o propone cambios sobre él. No se adivina nada,
  y un vínculo que descartas no vuelve a aparecer.
- **Cita lo que quieres que el chat lea.** `@historia:` trae una historia por su clave del tablero
  o por su título, con su descripción y sus criterios de aceptación, y `@arquitectura:` un documento
  de Arquitectura con su contenido. «Implementa @historia:ABC-5 según @arquitectura:Citas» no
  necesita una búsqueda previa.
- **Los chats pueden seguir el hilo**, y en un turno que puede actuar también pueden vincular dos
  cosas. Ese vínculo se marca «Vinculado por una IA» y lo puedes quitar. Lo de otro workspace y los
  cuadernos «solo local» quedan fuera, igual que con las notas.
- **«Copiar vínculo»** le da a cada cosa una dirección `codeflow://open?ref=…` para pegar en un
  ticket, un documento o un mensaje. Al abrirla, CodeFlow muestra esa cosa en el workspace donde
  esté.

## 🧭 Tu espacio: el rail ordenado para tu trabajo

Catorce apps son más de las que hacen falta en un día normal. **Ajustes › Apariencia › Tu espacio**
ordena el rail para un tipo de trabajo, y nunca se desinstala nada.

- **Nueve perfiles de trabajo**: Fullstack, Backend, Frontend, Arquitectura, DevOps / Plataforma,
  QA, Diseño, Datos y Liderazgo técnico. Cada uno decide qué apps se ven y en qué orden.
- **Un punto de partida, no un modo.** Si después mueves u ocultas algo, el perfil pasa a
  «Personalizado».
- **Oculta una app** con clic derecho › «Ocultar del riel». Las apps ocultas quedan a un clic bajo
  «Más apps», y la paleta de comandos, los vínculos y los atajos las siguen abriendo.
- **La paleta de comandos busca contenido, no solo comandos.** Desde dos letras encuentra por nombre
  las notas, reuniones, diseños, diagramas, historias, tickets, tareas y chats del workspace, y los
  abre.

## 🪟 Ventanas propias

Una ventana es un gran sitio para trabajar y uno malo para comparar. Cualquier app del rail — o
cualquier repositorio — puede sacarse a una ventana propia: el cliente de API en una pantalla, la base
de datos en otra, y el repositorio que estás editando en el medio.

- **Separar mueve, nunca duplica.** No hay forma de pedir dos ventanas sobre lo mismo, así que nunca
  acabas con dos editores sobre un archivo pisándose en silencio. El icono del rail pasa a ser el
  camino *de vuelta* a esa ventana.
- **Cada ventana mantiene su propio workspace.** Cambiar de cliente en una no arrastra a las demás.
- **Solo la ventana principal maneja los relojes** — el sondeo, la comprobación de actualizaciones, la
  agenda de respaldos — así que cuatro ventanas no significan cuatro de todo.
- **Sin tope de cantidad**: abre las que tu máquina aguante. En macOS, el panel de CPU y memoria de
  la barra de estado lista las ventanas abiertas con lo que ocupa cada una.

**Varias apps en una ventana.** «Disposición» pone hasta cuatro apps a la vez: lado a lado, una sobre
otra, una grande con el resto al lado o abajo, o en cuadrícula. Se guardan con nombre. Depende del
tamaño de la ventana y no del monitor: si no caben, esperan arriba y vuelven al agrandarla.

## ✨ Un vistazo

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/ai-settings.png" alt="Proveedores de IA" /></td>
    <td width="50%"><img src="docs/screenshots/api-client.png" alt="Cliente de API" /></td>
  </tr>
  <tr>
    <td align="center"><b>IA</b> — seis motores detectados, un modelo por tarea</td>
    <td align="center"><b>Cliente de API</b> — seis protocolos, OAuth 2.0, mTLS y respuestas en vivo</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/diagrams.png" alt="Editor de esquemas DBML" /></td>
    <td width="50%"><img src="docs/screenshots/pipelines.png" alt="Pipelines de CI" /></td>
  </tr>
  <tr>
    <td align="center"><b>Diagramas</b> — un esquema en texto, dibujado mientras escribes</td>
    <td align="center"><b>Pipelines</b> — la ejecución como grafo: lánzala, apruébala, guarda sus artefactos</td>
  </tr>
</table>

## 🧠 La IA, a tu manera

Seis motores que tú conectas, más un séptimo que viene dentro de la app. CodeFlow **detecta cuáles
tienes instalados** y te dice lo que falta, en vez de dejarte adivinando por qué algo no funciona.

<img src="docs/screenshots/ai-settings.png" alt="Ajustes de proveedores de IA" width="880" />

| Proveedor | Cómo funciona | Ideal para |
|---|---|---|
| **Claude Code** | CLI, con herramientas | Revisiones profundas y aplicar correcciones |
| **Codex** | CLI, con herramientas | Tu suscripción de ChatGPT, no créditos de API |
| **Gemini** | CLI (Antigravity), con herramientas | Una buena alternativa con cuenta de Google |
| **Grok** | CLI, con herramientas | Retoma la conversación exacta, no «la última» |
| **Open Code** | CLI, cualquier modelo que configures | Mezclar proveedores como quieras |
| **Cline** | CLI, con herramientas — 🔒 **local** vía Ollama, o cualquier API a la que lo apuntes | Privacidad total sin conexión, u OpenAI / OpenRouter / Groq / Azure con herramientas |

**Cline es además la puerta a cualquier endpoint compatible con OpenAI.** `cline auth openai` — o
cualquier base URL compatible configurada dentro — llega a los mismos servicios que llegaría una
casilla de API key, y llega *con herramientas*, así que corregir un hallazgo también funciona ahí.

### ⚡ Autocompletado que nunca sale de tu máquina

El séptimo motor no es un proveedor que instalas — **viene en el instalador**. Un `llama-server`
recortado va dentro de la app (22 MB en macOS, 38 MB en Windows) y escribe texto fantasma en el
editor mientras tecleas.

- **El modelo lo eliges y lo descargas una vez**, desde el catálogo en **Ajustes › Editor** — un 0.5B
  responde en menos de 200 ms en un portátil, y los grandes están ahí cuando los quieras. Las
  descargas se reanudan si se cae la conexión.
- **Perezoso por diseño**: el motor arranca con la primera sugerencia y se apaga cuando dejas de
  programar. Nada corre de fondo por haberlo instalado.
- **Sin conexión, gratis y tuyo.** Sin API key, sin factura por tokens, sin una línea de código
  saliendo de la máquina — útil incluso los días en que tu proveedor se cae.

### Un motor distinto para cada tarea

Aquí está la diferencia: no eliges «una IA» — eliges **quién hace qué**. Una fila por acción: qué
motor la ejecuta y qué se le dice.

<img src="docs/screenshots/ai-tasks.png" alt="Un motor por cada acción de IA" width="880" />


| Tarea | Por ejemplo… |
|---|---|
| Mensaje de commit | Un modelo local: instantáneo, gratis, nunca sale de tu máquina |
| Análisis pre-commit | Algo rápido, porque corre en cada cambio |
| Revisión de pull request | El más capaz que tengas — aquí es donde se nota |
| Descripción del PR | El que mejor escriba |
| Corregir hallazgos | Uno con acceso a herramientas, para que edite los archivos |
| Resolver conflictos | El que prefieras, local incluido |

Todo lo que quede en **«heredar»** usa tu proveedor por defecto, así que puedes ignorar la tabla
entera si un solo modelo hace todo lo que necesitas. Y cambias de modelo **en dos clics** desde el
propio chat, sin pasar por Ajustes.

### Lo que hace por ti

- **Chatea con tu repo** — lee archivos, busca en el código y consulta el estado de Git para
  responderte.
- **Mensajes de commit** escritos a partir de lo que tienes preparado.
- **Análisis pre-commit** — encuentra bugs y vulnerabilidades en todo lo que aún no confirmaste,
  preparado o no, con una puerta de calidad para fiabilidad, seguridad y mantenibilidad.
- **Corrige hallazgos en un clic** — la IA aplica el cambio en tu copia de trabajo.
- **Resuelve conflictos** — la propuesta de la IA es una acción más del editor de conflictos a tres
  vías: se escribe en el resultado para que la revises y la edites, y ⌘Z la deshace.
- **Crea pull requests** con título y descripción generados a partir del diff.
- **Plantillas personalizables** para las cinco acciones, compartidas entre proveedores.

> 🔒 **¿Código que no puede salir de la empresa?** Pon Cline como proveedor, apúntalo a un modelo
> local (`cline auth ollama`) y todo lo anterior corre en tu máquina, sin conexión y sin coste por
> token — corregir hallazgos incluido, porque Cline maneja el modelo en vez de solo completar texto.

### Dos suscripciones, lado a lado

Claude Code, Codex, Grok y Open Code pueden tener **varias cuentas** cada uno — personal y trabajo, o
dos planes — y usarlas **a la vez**. Añade una en **Ajustes › Asistente de IA › Cuentas**: CodeFlow
abre una terminal *como* esa cuenta y ejecuta el inicio de sesión del propio CLI, así que nunca ve
una contraseña ni un token. Luego eliges con qué cuenta trabaja cada tarea, espacio de trabajo,
agente o chat; los límites y el uso se muestran por cuenta. Gemini guarda una sola sesión por equipo,
así que ahí es un cambio rápido de cuenta.

### Lo que te está costando

Un medidor en Ajustes mantiene **gasto y cuota del plan separados**, porque son preguntas distintas
con respuestas distintas: cuánto te han facturado por tokens, y cuánto del cupo de una suscripción se
ha comido el trabajo de hoy. Los proveedores que publican un límite lo muestran; los que no, lo dicen
claramente en vez de inventarse un número.

### Nada se pierde por mirar a otro lado

Todo lo que la IA arranca vive en segundo plano, no en la pantalla que lo lanzó.

- **Varias conversaciones a la vez**, sin tope: pregunta en una, abre otra y pregunta ahí mientras la
  primera sigue pensando.
- **Cambiar de chat, abrir un pull request o cerrar el panel no cancela nada.** La respuesta aterriza
  en la conversación que la pidió, esté en pantalla o no.
- **Actividad lo lista todo mientras corre** — chats, revisiones de PR, análisis pre-commit y
  correcciones — con la cuenta de cuántos siguen vivos. Un clic te devuelve donde estabas, con el log
  en vivo y el botón de detener todavía ahí.
- **El cronómetro dice la verdad**: cuenta desde que arrancó la tarea, no desde que volviste a
  mirarla.
- **Una ejecución que deja de responder se detiene** tras los minutos que elijas, y un aviso de cuota
  agotada te dice cuándo la renueva el proveedor.

### El chat del repositorio y el del workspace

El panel del asistente tiene dos chats — uno por repositorio y uno del workspace entero — con la
misma caja para escribir.

- **El chat de workspace ve el código**: recibe el archivo y la selección del editor, entiende
  `@repo/símbolo`, `@repo:cambios`, `@repo:rama` y `@commit:`, y consulta el mapa de código de cada
  repositorio a su alcance. «Aplicar al archivo» escribe en el repositorio que nombra el bloque.
- **Cita lo que tengas**: escribir `@` muestra todas las categorías — archivos, notas, historias,
  diseños, `@ticket:`, `@pr:`, `@pipeline:`, `@request:`. Una petición citada nunca lleva su
  dirección ni sus credenciales.
- **`!` ejecuta un comando y el modelo lee lo que imprimió**: `!pnpm test` corre en el
  repositorio y adjunta el comando y su salida a tu próximo mensaje; ⌘Enter lo envía de inmediato.
  En el chat del workspace, un chip (o `/repo`) elige el repositorio. Mientras corre, la franja sobre
  la caja muestra sus últimas líneas, cuánto lleva y Detener.
- **Otros prefijos**: `&` deja un comando corriendo en la terminal, `#123` apunta a un PR, work
  item, commit o ejecución del CI que el modelo lee antes de responder, `+postit`, `+note`, `+task`
  y `+prompt` guardan el texto sin enviarlo, y `?` hace una pregunta rápida aparte sin tocar la
  conversación. Las palabras de los comandos van siempre en inglés.
- **Comandos `:` para cada app, con sugerencias paso a paso**: `:app [isle] [WORKSPACE] [acción]
  [nombre]`. Por ejemplo, `:notes isle TRANSPORTE open Diario`, `:remote shell prod`, `:flows run
  Deploy`, `:db connect Ventas`, `:container kubernetes pods`, `:keys generate` o `:tools jwt`. Cada
  app tiene sus acciones, y `back` la devuelve de su isla. `:repo api changes` abre un repositorio de
  cualquier workspace en esa pestaña, `:ws` cambia de workspace, `:settings` abre Ajustes y `:term`
  maneja la terminal. En cada paso se sugiere la siguiente palabra, con tus notas, hosts o flujos
  reales. Tab completa y Enter ejecuta, en el chat y en la paleta de comandos.
- **Repositorios de otro workspace en su ventana**: el menú de cada workspace tiene «Abrir
  repositorio en ventana ›», y la paleta los lista al escribir su nombre, sin cambiar de workspace.
- **Comandos que actúan aquí**: `/goal` (con `!comando`, el chat sigue hasta que pase), `/btw` (una
  pregunta al margen que se responde aparte, sin entrar al historial),
  `/diff`, `/status`, `/problems`, `/term`, `/run`, `/test`, `/pr`, `/ci`, `/logs`, `/repo` y
  `/mcp` (consultar un servidor MCP a través del modelo, o ejecutar directo una de sus
  herramientas). El menú `/` marca lo nuevo y lista los prefijos al pie.
- **Contexto fijado**: un archivo, una nota o unas instrucciones que un chat tiene presentes sin
  volver a pegarlas. Viajan una vez por sesión del motor, y de nuevo solo si cambian.
- **Adjuntos con número en el texto**: una imagen, un documento o cualquier archivo que adjuntas,
  pegas o arrastras aparece arriba de la caja y deja su marcador `[[1]]`, `[[2]]`… donde estaba el
  cursor. Así puedes escribir «haz que [[1]] cuadre con [[2]]» sin nombrar archivos. El marcador se ve
  en color y se borra entero si tocas cualquier parte. Quitar el adjunto borra su marcador, borrar el marcador quita el adjunto, y los demás se renumeran. En el
  mensaje enviado, cada marcador muestra el archivo al pasar el mouse.
- **Una aprobación dice qué chat la pide**, y aparece en la ventana donde está ese chat.
- **«Preguntar al chat»** desde el árbol de archivos, Cambios, un log, un resultado de base de
  datos, una respuesta del cliente de API o una nota. Deja el texto en la caja; nunca lo envía solo.
- **Las referencias se abren**: un `ruta:línea` de una respuesta lleva al editor en esa línea.
- **«Qué puede hacer este turno»** dice, junto al modelo, si puede leer el código, editar,
  ejecutar comandos, usar las herramientas de la app y navegar. **«Ver lo enviado»** muestra lo
  que CodeFlow puso alrededor de tu pregunta, y cuánto pesa cada parte.
- **Cambia de proveedor a mitad de la conversación**, fija y archiva chats, y guarda una pregunta
  como prompt para todo el workspace.

### Un chat propio

La app **Chat** reúne tus conversaciones con los CLIs de IA en una sola lista — fijadas, con
búsqueda, agrupadas en proyectos con sus propias instrucciones y documentos — y no se mueve cuando
cambias de workspace.

- **Con o sin repositorio.** Sin uno, activa la generación de archivos y construye lo que le pidas —
  una hoja de cálculo, una presentación, un PDF — justo debajo de la respuesta, listo para guardar.
- **"Solo texto" es una garantía en Claude Code, Codex y Grok**: lo imponen sus propios CLIs. En
  Gemini, Open Code y Cline es una petición, y el chat lo dice en vez de prometerlo.
- **Exporta cualquier conversación** en Markdown o JSON, con o sin el proceso del modelo.
- **Pregunta rápida** abre una caja de una línea hacia la IA encima de la app en la que estés, con el
  atajo que elijas.

## 🤖 Agentes que siguen trabajando cuando tú no

Un agente es un **rol con su propio motor**: un nombre, un modelo e instrucciones permanentes,
escritas una vez y reutilizadas. El documentador en un modelo barato, el revisor en el mejor que
tengas — sin tocar tus ajustes globales. Es la misma lista que usa el selector de agentes del chat,
así que no hay dos listas que mantener sincronizadas.

- **Comparte agentes y equipos configurados.** Exporta desde sus tarjetas o desde el editor de un
  equipo a un archivo `.codeflow.json`. El equipo incluye sus agentes, jerarquía, flujo y reglas.
  Usa **Importar** en la vista correspondiente, revisa las instrucciones y los comandos, y vincula
  los repositorios con los de tu workspace. Se crean copias nuevas; las cuentas y credenciales no
  viajan y no se ejecuta ninguna tarea al importar.
- **Tareas** — dale a un agente un objetivo y un repositorio, y vete. Sigue corriendo mientras cambias
  de vista o de workspace, y espera en **Tu turno** cuando necesita una respuesta tuya.
- **Cadenas** — varios agentes en fila, cada uno recibiendo el trabajo del anterior: arquitecto →
  implementador → revisor. Pon una **puerta** en cualquier paso y la cadena se detiene para mostrarte
  el mensaje exacto que va a enviar, que puedes editar antes de que salga.
- **Revisa lo que hizo** contra el diff real de ese repositorio, igual que revisarías tu propio
  trabajo.
- **Comenta el diff y devuélveselo.** La pestaña **Cambios** de cada tarea lista lo que tocó, y un
  clic en cualquier línea del diff deja un comentario ahí. Se acumulan, y «Enviar revisión» los pone
  delante del agente como el siguiente turno — no hay un segundo canal hacia un agente, así que una
  revisión se escribe en la conversación como cualquier otra cosa que digas. Una tarea en su propio
  worktree también se revisa aquí, que es el único lugar donde sus cambios se pueden leer.
- **Corre varios agentes sobre un mismo objetivo.** Marca más agentes en el diálogo de nueva tarea y
  cada uno recibe el mismo objetivo en un worktree propio, todos marcados como una carrera. La
  carrera se abre en columnas — agente, rama, estado y el diff que produjo cada uno — con una línea
  de entrada que corre un comando en **todos** los worktrees a la vez (`pnpm test` en tres árboles,
  lado a lado en el banco). «Quedarme con esta» descarta las demás; no se mergea nada, y la rama que
  quedó es para las vistas git.
- **Sube de modelo a mitad de conversación** cuando el trabajo resulta más difícil de lo que parecía.
- **Un paso que falla se reintenta, y luego pasa a tus manos.** Se reenvía hasta tres veces,
  esperando más cada vez; después la cadena **se detiene y espera** — reintentar, saltar o abortar.
  Si se acaba la cuota, o el CLI cerró sesión o no está instalado, la cadena **se pausa** en su
  lugar, sin gastar un intento: reanúdala tú, o deja que siga sola a la hora en que el proveedor dice
  que se renueva la cuota. Una cadena se detiene a las 128 ejecuciones de pasos, así que nada entra en
  bucle para siempre.

> ⚠️ Los agentes editan tu copia de trabajo **de verdad**. Cada turno toma un punto de restauración
> antes de empezar — restaurable desde la vista de la propia tarea — y solo corre un agente por
> repositorio a la vez. Pero son tus archivos, no un sandbox. Para trabajar en paralelo, reparte el
> trabajo entre repositorios.

## ⌨️ `cf`: el comando del agente

Un agente que corre en una terminal de CodeFlow ya puede hacer todo lo que puede un shell. Lo que no
puede es alcanzar lo que solo tiene la app — la ventana, lo que la app corre, lo que sabe y lo que
guarda —, así que `cf` lo hace. `cf help` lista todo; al agente solo se le dice eso, así que veinte
verbos no cuestan nada en los turnos que usan dos.

```sh
cf ask "¿borro la columna?"         # bloquea; sale 0 con Sí y 1 con No, imprime lo que escribas
cf choose "¿qué base?" postgres sqlite   # bloquea; imprime la opción que elijas
cf notify "los tests pasan"         # una línea en la app, estés donde estés
cf done "migración lista"           # la tarjeta del agente pasa a Listo y te avisa
cf review                           # el diff de la tarea dueña de esta carpeta
cf open src/app.ts:42               # ese archivo, en esa línea, en el editor

cf logs api --tail 50               # lo que imprimió un servicio que corre la app
cf restart api && cf wait api       # reiniciarlo y esperar a que esté listo
cf term tests                       # la salida reciente de otra terminal

cf symbol PaymentService            # el mapa del código: definiciones, usos, esquemas, el mapa del proyecto
cf search "¿cómo se emite un reembolso?"   # el código, los docs y las notas del proyecto, ordenados
cf remember "nunca mockeamos la base"      # un recuerdo propuesto: los modelos lo leen cuando lo apruebes
cf task "agregar rate limiting"     # una tarea en borrador para un agente del equipo
cat build.log | cf llm "¿por qué falló?"   # el modelo local, para el trabajo barato; nada sale de la máquina

cf db "Réplica prod" "select count(*) from orders"   # una conexión guardada, sin mostrar su contraseña
cf http "Facturación/Facturas/Listar"                # una petición guardada, enviada con su entorno
cf secret "GitHub token" -- 'gh api user -H "Authorization: token $GITHUB_TOKEN"'
cf secret --ask API_PASSWORD -- 'curl -u "tienda:$API_PASSWORD" https://api.example.com'   # la escribes tú, el agente no la ve
```

`cf ask` es el que cambia cómo trabaja un agente: `cf ask "¿sigo?" && rm -rf dist` es una frase que
un shell entiende, y la pregunta aparece delante de ti con la ventana traída al frente. Con Claude Code
la app va más allá: un hook detiene todo comando de shell destructivo — un borrado recursivo, un push
forzado, `git reset --hard`, un `DROP TABLE`, un publish — hasta que lo apruebes, se acuerde o no el
agente de preguntar.

**Las credenciales guardadas se usan, nunca se entregan.** `cf db`, `cf http` y `cf secret` esperan tu
aprobación en la ventana, mostrando el SQL, la petición o el comando exactos. La app conecta, envía o
ejecuta por su cuenta y devuelve el resultado sin la credencial: una entrada del Llavero llega al
entorno del comando, nunca al agente. Una lectura de base de datos o una petición concreta se pueden
permitir por el resto de la sesión de una terminal; las escrituras y el Llavero se preguntan siempre.
Con `--ask` el valor no tiene que estar guardado: se abre una caja para que lo escribas y eliges si se
usa una vez, queda en memoria durante ese chat o se guarda en el Llavero. Lo que el comando haga con el
valor depende del comando: si lo escribe en un archivo, queda donde el agente puede leerlo.

**Los chats de IA reciben lo mismo, sin shell.** El modelo de un chat corre sin terminal, así que en
vez de `cf` recibe el servidor MCP propio de la app durante su turno: el mapa del código, el
conocimiento y los recuerdos, el log de un servicio, la salida de otra terminal y el modelo local en
todo chat — y, en un chat que puede actuar (fuera del modo plan), reiniciar un servicio, abrir un
archivo, avisarte, proponer un recuerdo o una tarea, y el mismo uso aprobado de conexiones de base de
datos, peticiones API y entradas del Llavero guardadas.

Solo le responde a los shells que esta app abrió (llevan un token en su entorno) y escucha en loopback
y en ningún otro sitio.

## 📏 Estándares con los que programa la IA (HDP)

Un modelo que escribe código en tu repositorio debería seguir las reglas del repositorio, no sus
propias costumbres. **HDP** es opcional y viene apagado: se enciende en **Ajustes › Herramientas de
IA › HDP**, para todo un workspace o para un repositorio, y el ajuste del repositorio manda.

- **Estándares de ingeniería, según el stack**: código limpio, SOLID, arquitectura en capas,
  patrones de diseño, manejo de errores, seguridad, testing, depuración, diseño de APIs,
  dependencias y SQL, más guías de TypeScript, NestJS, React, Java, Python y Rust: más de 250
  reglas, cada una con identificador, versión, severidad (MUST, SHOULD, …) y fuentes.
- **Las reglas que aplican llegan solas.** Cada turno de ingeniería (chat, panel, equipos, flujos
  que trabajan en un repositorio, agente local) lleva las obligaciones que aplican a ese trabajo,
  las que aplicarán cuando el trabajo llegue a ellas y las recomendaciones. El modelo no tiene que
  acordarse de buscarlas. Si el trabajo pasa a algo nuevo (una consulta SQL, una llamada saliente),
  el turno siguiente recibe las reglas que eso vuelve obligatorias. Una sesión retomada solo recibe
  lo que cambió, o nada. Si las obligaciones no caben en el contexto del modelo, CodeFlow las
  compacta y nombra las que faltan; con el modo estricto (por defecto) ese turno queda en solo
  lectura hasta que elijas continuar con cobertura incompleta. Con HDP apagado no se envía nada de
  esto.
- **Las reglas del repositorio pesan, pero no sobre una regla obligatoria.** `AGENTS.md`,
  `CLAUDE.md` y las skills del propio repositorio (`.ai/skills/`) ganan sobre las convenciones y
  recomendaciones de HDP, y los estándares ganan sobre copiar código existente con malas prácticas.
  El texto de un repositorio no puede saltarse un MUST de seguridad o de política: solo puede una
  excepción que una persona aprueba en **Ajustes › HDP › Reglas**, para ciertos archivos y con un
  motivo.
- **Cada archivo en su lugar.** CodeFlow aprende del propio repositorio dónde vive cada tipo de
  archivo y se lo dice a la IA. Si crea uno fuera de esa estructura, la detiene una vez y le dice
  dónde van sus pares.
- **Una revisión al terminar.** Antes de dar el cambio por listo, la IA lo revisa contra los puntos
  «No hagas» y «Verifica» de los estándares que aplican a los archivos que tocó.
- **Los checks que apruebas corren solos, y cada regla se verifica.** El lint, los tipos y los tests
  del repositorio corren en una copia aislada después de cada turno que cambia archivos, y el cambio
  exacto del turno se contrasta con cada regla que aplica, con esos checks y con detectores de
  patrones que distinguen lo nuevo de la deuda que ya estaba. Una coincidencia se informa como
  posible incumplimiento para revisar, no como veredicto, y se dice lo que no se pudo verificar.
  Una tarjeta encima del chat muestra lo que encontraron, y la IA lo recibe una sola vez, en su
  siguiente turno. El perfil de calidad lo
  aprueba una persona y se guarda en CodeFlow y no en el repositorio, salvo que el repositorio ya
  traiga su propio `.harness/quality.yaml`.
- **Tus propios estándares.** La biblioteca permite ver, editar y restaurar cualquier estándar y
  crear los de tu equipo, y en cada repositorio puedes apagar los que no quieras.
- **Reglas de arquitectura que se comprueban solas**, sin IA: qué módulo no puede importar de
  cuál, capas que solo miran hacia abajo, módulos que no deben importarse en círculo. Cada una con
  su motivo, y bloquea o solo avisa. «Probar» muestra qué imports las rompen hoy y «Proponer desde
  el código» sugiere las primeras. Corren con los demás controles, la IA las conoce mientras
  programa, y solo una persona las guarda y las aprueba.

## 🎙️ Codi: la app, por voz

**Codi** es el asistente de voz: le dices lo que necesitas, lo hace en cualquier parte de la app y
te responde en voz alta. Su ventana es pequeña y se queda encima de las demás. Muestra lo que
escuchó, lo que hizo y lo que respondió, y también acepta órdenes escritas.

- **Tres formas de escuchar**: por su nombre («Codi, abre flujos»), en conversación mientras su
  ventana está abierta, o mientras mantienes una tecla.
- **El audio no sale de tu máquina.** Escucha con un modelo que corre en tu equipo, Parakeet o
  Whisper. Una orden clara se ejecuta al instante; una frase que hay que entender va al modelo
  local y, si hace falta, al proveedor que elegiste para Codi, que solo puede usar las acciones de
  CodeFlow. Con **Solo local**, nada sale del equipo.
- **Órdenes y preguntas.** Abrir una app, cambiar de repositorio, hacer pull, reiniciar un
  contenedor, sacar el chat a una ventana; o preguntar cuántos contenedores están corriendo y cómo
  terminó el último pipeline de un repositorio. Lo que no se deshace, como un push, siempre te lo
  confirma.
- **Investiga en segundo plano.** Una pregunta sobre el código de un repositorio se busca dentro
  del repositorio, con su mapa y sin cambiar nada, y te la responde cuando la tiene.
- **Narra los tours guiados** y pasa de paso solo: dile «siguiente», «atrás», «pausa» o «termina el
  tour».
- **Obedece solo lo que dices o escribes en su ventana.** Lo que lee en pantallas, logs o código
  son datos, no órdenes, y nunca dice una contraseña, un token ni una clave.

## 🌳 Git, visualmente

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/graph.png" alt="Grafo de commits" /></td>
    <td width="50%"><img src="docs/screenshots/changes.png" alt="Cambios y diff" /></td>
  </tr>
</table>

- **Grafo de commits** con ramas, para leer el historial de un vistazo — y **bisect** desde el mismo
  grafo.
- **Preparar, confirmar y descartar** archivos enteros o solo las líneas que elijas en el diff (clic,
  arrastrar o Mayús-clic sobre los números de línea); diff **unificado o lado a lado**, seleccionable
  para copiar.
- **Ramas, remotos, tags y stashes** a mano: agrega o quita un remoto, publica una rama, sube o borra
  tags, borra una rama en el remoto.
- **Deshaz la última operación** cuando te equivocas — o vuelve a cualquier punto del reflog, que se
  te muestra antes de ejecutarse y deja una ref de respaldo.
- **Haz pull a tu manera** — merge, rebase o solo fast-forward, recordado por repositorio — y cuando
  un push es rechazado, **force with lease**, que se niega si alguien subió algo que todavía no
  bajaste.
- **Un editor de conflictos a tres vías** (lo nuestro · base · lo de ellos), venga de donde venga el
  conflicto: un merge, un rebase, un cherry-pick o un revert.
- **Submódulos y worktrees**, cada uno se puede abrir como proyecto propio.
- **Se respetan tus hooks, la firma de commits (GPG o SSH) y Git LFS**: cuando un repositorio los usa,
  los commits pasan por el propio git. ¿Todavía no configuraste nombre ni email? Un formulario lo
  hace, para este repositorio o para todos.
- **Fetch automático en segundo plano**: siempre sabes cuántos commits llevas por delante o por
  detrás.
- **Clonar repositorios, o empezar uno desde veinte generadores** — de React a Spring Boot a Rust, un
  formulario cada uno —, abrir varios proyectos y agruparlos en **workspaces**.
- **Escaneo de secretos antes de cada commit** — reglas deterministas, sin enviar nada a ningún
  sitio.
- **Esconde el ruido**: clic derecho sobre cualquier cosa del árbol para ocultarla de *tu* vista — un
  filtro por repositorio que nunca toca el disco ni llega a un commit.

## 📝 Un editor que no es un añadido

<img src="docs/screenshots/editor.png" alt="El editor integrado" width="880" />

El mismo Monaco que ya conoces, conectado al repositorio que tiene alrededor.

- **Autocompletado local** mientras escribes, desde el motor incluido en la app — sin key, sin red.
- **Ir a definición, hover y diagnósticos** a través del language server del proyecto en el que
  estás — todos los diagnósticos en un panel de **Problemas**, con una revisión de TypeScript de todo
  el proyecto a un clic, y **Buscar todas las referencias** (⇧⌥F12) listadas ahí también.
- **Renombra en todo el proyecto**, estén los archivos abiertos o no, con un punto de restauración
  antes de tocar nada en disco.
- **Ir a la implementación y a la definición de tipo** (⌘F12), y **Buscar todas las
  implementaciones** listadas en el mismo panel que las referencias.
- **Los refactors del compilador** —extraer una función o una constante, mover una declaración a un
  archivo nuevo y el resto de los de TypeScript— desde la bombilla, ⌘. o ⌃⇧R, y **Organizar imports**
  con ⇧⌥O.
- **Mover o renombrar un archivo en el explorador arregla los imports que apuntan a él** —los de
  TypeScript, y los de cualquier language server que lo pida (las líneas `mod` de rust-analyzer)—
  con un punto de restauración antes.
- **Inlay hints**: los tipos que infiere el compilador y los nombres de parámetro de los argumentos
  literales, en gris junto al código; un interruptor en **Ajustes › Editor › Visualización**.
- **Formatea con el Prettier del propio repositorio** cuando lo tiene, al guardar si quieres;
  **Guardar todo** con ⌘⌥S.
- **Notebooks de Jupyter** que se abren como notebooks — celdas, salidas ricas (tablas, imágenes,
  errores) y kernels reales, incluido el `.venv` del proyecto. La IA genera, explica, corrige o
  documenta una celda como un diff que aceptas, y el archivo sigue en el formato de Jupyter, así que
  sus diffs en git se leen bien. Para ejecutar celdas hace falta Python con `ipykernel`, y la app
  ofrece instalarlo.
- **Blame en línea** sobre la línea del cursor: quién la tocó por última vez, cuándo y en qué commit.
- **Editores divididos**, borradores que sobreviven a un reinicio, snippets, anidado de archivos y
  reglas de iconos propias.
- **Pestañas flotantes**: arrastra una pestaña fuera de la ventana —o «Abrir en ventana flotante» en
  su menú— y se convierte en una ventana propia que puedes llevar a otro monitor y **anclar siempre
  encima**. El archivo se mueve con sus cambios sin guardar, y vuelve al editor al cerrarla.
- **Ajuste de línea** (⌥Z): las líneas largas siguen debajo, al ancho del editor.
- **Se da cuenta de lo que cambia por debajo**: un archivo editado en disco mientras está abierto
  ofrece comparar, recargar o sobrescribir, y al salir te pregunta por lo que no guardaste. Las
  imágenes se abren como vista previa.
- **Vista previa de Markdown y de diagramas** al lado del código fuente.
- **Ejecutar y depurar** con el Debug Adapter Protocol — breakpoints (también condicionales),
  logpoints, breakpoints de excepción, expresiones en Inspección y las variables de cualquier frame.
- **Una terminal y un dock de servicios** en el mismo panel: los *servicios* son del workspace, porque
  un sistema abarca varios repositorios, y las *terminales* son del repositorio donde se abrieron. Los
  servicios arrancan en orden de dependencias y cada uno espera una señal real — un puerto que abre,
  una sonda HTTP que responde o una línea que aparece en el log. Leen los archivos `.env` que les
  indiques y usan el virtualenv o el wrapper de Maven/Gradle del propio proyecto; las terminales
  buscan (⌘F), abren enlaces y en Windows muestran cada distribución de WSL como perfil.

### Terminales que aportan

El panel de agentes tiene un **banco**: pestañas de shells en mosaico, divididas como quieras, y un
panel que no tiene por qué ser un shell.

- **Disposiciones guardadas.** «dev» es un server, un watcher de tests y un agente — una carpeta y un
  comando por panel, nombrados una vez y abiertos con un clic. Nada arranca solo: una disposición
  levanta procesos, y hacerlo porque apareció una ventana es una ayuda que nadie pidió.
- **Los scripts del propio repositorio** están en el mismo menú, resueltos con el gestor de paquetes
  que ese repositorio usa de verdad.
- **Un panel puede ser un diff.** Lo que quieres al lado del shell que corre los tests es el diff del
  que van los tests, no un segundo shell — así que un panel puede llevar los cambios de la tarea
  abierta, con el mismo cromo y sin proceso detrás.
- **La salida vuelve al agente.** Un shell parado en el worktree de una tarea sabe de quién es el
  trabajo que está probando: «Enviar a «tarea»» le entrega el comando, su código de salida y su
  salida a ese agente como el siguiente turno, que es el bucle que antes era un copiar y pegar.
- **Un comando, todos los worktrees.** Desde una carrera, una línea escrita una vez abre un panel por
  worktree con el shell ya parado en él.

## 🔬 Revisor: qué se verificó, y el pipeline de calidad en tu máquina

La pestaña **Revisor** tiene dos mitades. **Estado del commit**, donde abre, responde si el commit
en el que estás fue verificado. **Revisión** corre en tu máquina el pipeline de calidad del
proyecto — build, tests, SonarQube y Quality Gate — tal como lo corre un servidor de CI.

**Estado del commit**

Los controles corren en muchos lugares, y casi todos sus resultados se mostraban una vez y se
perdían. Aquí queda el último resultado de cada uno, lo haya corrido quien lo haya corrido.

- **Todos los controles en un solo lugar**: los controles de HDP, la revisión, las pruebas, el
  informe de dependencias, la revisión de secretos antes de un commit, la revisión de un pull
  request, lo que un agente revisor dijo del trabajo de otro, la comparación de un diseño con la
  página construida y los cambios en los contratos de API.
- **Atado a un commit.** Una corrida en un commit anterior o en otra rama lo dice, y no cuenta ni a
  favor ni en contra del actual. El repositorio queda «Verificado» solo cuando todos los controles
  esperados corrieron en este commit y ninguno falló.
- **Documentación al día**: un control encuentra lo que los documentos dicen y ya no es cierto —
  enlaces e imágenes rotos, secciones que ya no existen, rutas y nombres de código que salieron
  del código — en el Markdown del repositorio y en las notas y documentos de arquitectura que lo
  citan. Sin IA y sin salir del equipo. Si git sabe a dónde se movió un archivo, «Aplicar» escribe
  la ruta nueva.
- **«Verificar todo»** corre los controles esperados que faltan — secretos, documentación,
  controles de HDP, pruebas, revisión y dependencias — uno tras otro, con el progreso a la vista y sin impedir que
  sigas trabajando. Cada control tiene además su «Correr ahora». Si uno no está configurado, lo
  dice y lleva a donde se arregla; los que necesitan que elijas algo quedan listados como «Los
  corres tú», con el camino a donde se inician.
- **Una sola escala para todos los hallazgos**: Bloqueante, Alta, Media, Baja o Info, sin importar
  la escala que use la herramienta que lo encontró. Los hallazgos se filtran por severidad y por
  texto, y los que nombran un archivo lo abren en el editor.
- **Un historial por control**: cada corrida queda guardada con su rama y su commit, para ver cuándo
  empezó a fallar algo.
- **A la vista antes de abrir un pull request.** El formulario muestra qué controles corrieron en
  el commit que vas a publicar, cómo terminaron y cuáles faltan. Informa y no bloquea.
- **«Workspace» lee lo mismo entre repositorios.** Junto a «Repositorio», muestra cada repositorio
  del workspace con el resultado de sus controles y su último pipeline, los que tienen algo mal
  primero, y las verificaciones que no pertenecen a un repositorio: corridas de colección del
  cliente de API, escaneos de imágenes de contenedores y revisiones de diseño. No consulta la red:
  lee lo que la app ya sabe.
- **Un modelo puede leer los resultados, no escribirlos.** Un chat puede consultarlos, pero no
  dejar anotado que algo pasó sin haberlo corrido.

**Revisión**

- **Etapas que se pueden leer**: Preparar, Compilar, Tests, SonarQube y Quality Gate, cada una con
  su estado y su log. Puede seguir a SonarQube aunque fallen los tests, para que el informe salga
  completo.
- **Un SonarQube local**, que se descarga cuando lo pides y se verifica contra sumas fijadas. Solo
  esta máquina puede acceder a él, y se detiene tras el tiempo de inactividad que elijas.
- **Hallazgos, tests y cobertura**, cada uno en su pestaña: los hallazgos por severidad y con el
  archivo a un clic, cada caso de prueba con su resultado, y los archivos con más líneas sin cubrir.
- **Las reglas y el gate los eliges tú**: los perfiles por defecto de SonarQube, un conjunto más
  estricto de CodeFlow, todas las reglas para una auditoría, o los perfiles de calidad copiados del
  SonarQube Server de tu empresa o de SonarQube Cloud. Nunca se publica nada en ellos.
- **Un informe de dependencias** en la misma pestaña: paquetes desactualizados, vulnerabilidades
  conocidas y licencias por revisar, de un repositorio o de todo el workspace.
- **Cada revisión queda guardada**, con el commit que analizó.

## 🗺️ Mapa: el repositorio, por lo que declara

La pestaña **Mapa** lee el repositorio y dibuja sus archivos y lo que declara cada uno, para
orientarte en código que no escribiste.

- **Todo el proyecto o carpeta por carpeta**, con cuántos archivos y declaraciones tiene cada una.
- **Busca una función o una clase por su nombre.**
- **Qué declara un archivo, qué importa y quién lo importa**, con los paquetes de los que depende.
- **«Quién lo usa»** lista los usos de una declaración en todo el repositorio.
- **Doble clic abre el archivo en el editor.**
- **La IA puede tener el mismo mapa.** Un ajuste les entrega a los motores que trabajan en un
  repositorio la búsqueda de símbolos, los usos y el esquema de cada archivo, servidos por CodeFlow
  en esta máquina.

## 🌱 Variables: los archivos de configuración, lado a lado

La pestaña **Variables** encuentra los archivos de configuración del repositorio — `.env`,
`appsettings`, `launchSettings`, Compose, Spring, YAML y JSON — y pone sus variables lado a lado, una
columna por archivo.

- **Los problemas, marcados en la variable**: falta en algunos archivos, no está en el ejemplo, está
  solo en uno, o está vacía. Un filtro muestra solo esas.
- **Lo que lee el código.** Una variable que el código lee y ningún archivo define, o que falta en
  el archivo de ejemplo, aparece en la lista, y también las que nada en el código parece leer.
- **Agrega una variable que falta** a un archivo desde esa lista, y abre cualquier archivo en el
  editor.
- **Mueve un secreto al Llavero.** El valor pasa al llavero y en el archivo queda una referencia en
  su lugar. Cuando Servicios inicia el repositorio, lee el valor del Llavero y lo entrega como
  variable de entorno.
- **Tú eliges qué archivos se leen**: patrones, archivos agregados a mano y archivos que se ignoran.

## 🚦 La build que viene detrás del push

<img src="docs/screenshots/pipelines.png" alt="Pipelines" width="880" />

Una pestaña **Pipelines** aparece en los repositorios enlazados a un host que tiene CI — **GitHub
Actions**, **GitLab CI**, **Azure Pipelines** y **Bitbucket Pipelines** — y se mantiene lejos de los
que no, en vez de mostrar una pantalla vacía.

- **Ejecuciones de más nueva a más antigua**, con estado, rama, commit, duración y **la fecha y hora
  de cada una**, filtrables por rama y por estado.
- **Una ejecución no es una lista de jobs, es una cascada** — el grafo muestra qué corrió realmente en
  paralelo y qué estuvo esperando, que es donde se fueron los minutos de verdad.
- **Logs de cada job en la app**, con ANSI intacto, para que una build en rojo no te mande a una
  pestaña del navegador.
- **En vivo mientras está en vivo**: una build corriendo se refresca sola y el tiempo transcurrido
  sigue contando.
- **Lanza una ejecución a mano** — un workflow de GitHub con sus inputs, un pipeline de GitLab con
  variables, un pipeline de Azure con parámetros, un pipeline personalizado de Bitbucket con sus
  variables — desde un formulario leído del propio archivo del pipeline, confirmado con la rama a la
  vista.
- **Responde a lo que está esperando**: aprueba o rechaza una revisión de entorno de GitHub, un
  despliegue a un entorno protegido de GitLab o una aprobación de Azure, y lanza un job manual de
  GitLab — cada uno marcado en la lista y en el grafo.
- **Artefactos** listados con su tamaño y vencimiento, y guardados con una barra de progreso que
  puedes detener.

## 🔀 Pull requests, sin salir de la app

- Conecta **GitHub**, **GitLab**, **Bitbucket** y **Azure DevOps** — todos a la vez, si lo necesitas.
  Varias cuentas por host, también.
- **Revisa un PR pegando solo su enlace** (⇧⌘L): CodeFlow deduce a cuál de tus repos pertenece —
  incluso a uno de otro workspace — y arranca la revisión.
- ¿El repo no está en tu máquina? **Revísalo igual, sin clonar**: el diff se lee desde la API del
  host. Esa es una revisión más superficial (el modelo no ve el resto del código), así que también
  puedes clonarlo en un clic para la completa.
- **Lista, revisa y comenta** PRs; **apruébalos, pide cambios, ciérralos o fusiónalos** — con los
  métodos de merge que el host permite, y en Azure DevOps *complétalos* junto con sus work items
  vinculados — y mira sus **checks de CI** sin salir del PR.
- **La revisión se planifica antes de gastar nada**: CodeFlow recorta cada archivo hasta los símbolos
  que el PR toca — el método entero, numerado, con `>` marcando lo que cambió y `-` lo que borró —
  reparte el trabajo entre varios revisores en paralelo y, junto a ellos, corre una pasada entre
  archivos buscando lo que ningún revisor de un solo archivo puede ver: firmas que dejaron atrás a
  quien las llama, esquemas que se separaron. El panel muestra qué leería y cuánto costaría
  aproximadamente una revisión antes de lanzarla, y un PR enorme pregunta primero.
- **Los revisores leen el commit del propio PR**: lo que abren fuera de su bundle sale de una copia de
  solo lectura del head del PR, nunca de la rama que tengas activa, y a cada uno se le cuenta solo lo
  de sus archivos — menos tokens, menos ruido.
- **Los hallazgos se comprueban antes de que los leas**: cada uno cita la línea de la que habla, y uno
  cuya cita no está en el archivo se descarta (o su ubicación se corrige a donde está el código); según
  el nivel, los graves reciben una segunda mirada que intenta refutarlos. Un revisor que falla se dice
  en el reporte, y nunca hace que un hallazgo parezca corregido.
- **Tres niveles de profundidad** (básico · completo · ultra) con un contrato real y no una sugerencia:
  umbral de confianza, severidades reportadas, lentes activas, paralelismo, esfuerzo de razonamiento y
  qué severidades se verifican. Todo se edita en Ajustes →
  Revisión → Motor, se aplica en código y se congela en cada revisión guardada, para que una antigua
  siga diciendo qué reglas la produjeron.
- **Memoria que se consulta, no solo se guarda**: lo que ya se descartó sobre esos mismos archivos en
  otros PRs vuelve como contexto, y quién más en el repositorio referencia los símbolos que estás
  tocando llega como pista para cambios de contrato.
- **Crea un PR** con título y descripción de la IA, también como borrador.
- Publica los comentarios de la **revisión de la IA** directamente en el pull request, y ve ítem por
  ítem cuáles llegaron — en GitHub como una sola review, con sugerencias de un clic cuando el arreglo
  es exacto, editados antes si quieres, el resumen actualizado en su lugar en vez de acumularse, y los
  hilos de los hallazgos corregidos cerrados por ti. **Corregir con IA** puede verificarse con tu type
  check o build, y tiene un intento más si lo rompe.

## 📄 De un documento a un backlog — y al código

La parte del trabajo que suele comerse una reunión: convertir una especificación que nadie ha leído en
historias que alguien pueda construir. Funciona en cuatro direcciones, y todas comparten tu workspace,
tu conexión al tablero y tus repositorios.

### Escribir

Pega un texto o un enlace, suelta un archivo, o elige páginas de wiki o archivos del repositorio, y
recibe un conjunto de historias de usuario — narrativa, criterios de aceptación en **Gherkin** listos para
Cucumber, una estimación, etiquetas y las preguntas que la documentación dejó sin responder.

- **Cada historia se puntúa localmente, sin ningún modelo de por medio.** La narrativa tiene sus tres
  partes, ningún escenario tiene dos «Cuando», cada criterio es testeable, la estimación está en la
  escala de Fibonacci. Es una comprobación en la que merece la pena confiar precisamente porque es la
  misma siempre — no una opinión que cambia en la siguiente ejecución.
- **Verifica contra tu código.** Cada criterio recibe un veredicto — ya existe, a medias, falta, sin
  determinar — respaldado por el archivo y la línea que lo demuestran. Así descubres qué está ya
  construido antes de planificarlo por segunda vez.
- **Exporta un archivo `.feature`** al repositorio, para que QA ejecute los criterios en vez de
  leerlos.
- **Publica** las historias que elijas en **Azure Boards**, **Jira** o **monday.com** — todos
  conectados a la vez, un tablero elegido por conjunto. En Azure llevan su área, iteración y
  etiquetas; en Jira sus labels y estimación; en monday, las columnas que tu tablero tenga de verdad,
  y el panel te dice cuáles emparejó antes de publicar.
- Todo es editable antes de eso: corrige un título, reescribe un escenario, descarta una historia. Los
  cambios se guardan solos, y generar de nuevo conserva las que elijas. Y publicar no congela una historia: una que ya está en el
  tablero se actualiza ahí desde su borrador, después de un antes y después de lo que va a cambiar.

### Revisar

Para una historia, bug o ítem que **ya existe** en el tablero. Pega su enlace — un work item de Azure,
un `PROJ-123` de Jira, un ítem de monday — o búscalo, elige los repositorios que toca y pide
propuestas:

1. **Descripción** — reescrita con lo que le falta, o los pasos para reproducir si es un bug.
2. **Criterios** — los escenarios que nadie escribió, o una versión mejor de los que ya tiene.
3. **Tareas** — el desglose en trabajo de desarrollo y QA, consciente de las tareas que ya tiene para
   no proponerlas dos veces.

A la izquierda está lo que tiene el tablero y a la derecha la propuesta. Aceptas, editas o descartas
cada una. Nada llega al tablero por su cuenta: antes de publicar ves exactamente qué va a cambiar.

### Construir

Una historia no tiene por qué quedarse en el tablero. Dásela a una cadena de agentes y se convierte en
una rama:

- **Una historia, de uno a muchos repositorios.** Un cambio que abarca una API, un front y un esquema
  es una sola ejecución, no tres que tienes que mantener sincronizadas a mano.
- **Dos fases con una puerta humana en medio.** Primero planifica y te enseña el plan; no se escribe
  nada hasta que tú lo digas. En Claude Code, Codex y Grok es el propio CLI el que mantiene la
  planificación en solo lectura; en Gemini, Open Code y Cline se le pide que lo haga.
- Termina donde termina tu propio trabajo — en tu copia de trabajo, con un diff que leer.

### Probar

Cada historia lleva sus **casos de prueba** bajo los criterios, y de ahí sale la evidencia:

- **Generar casos** propone casos por criterio — unitarios, de integración, de punta a punta o
  manuales. Cada propuesta la aceptas, la editas o la descartas; también puedes escribir uno a mano.
- **Escribir la prueba** le pasa un caso aceptado al chat del repositorio, que la escribe con
  Playwright, Vitest o Jest siguiendo las convenciones del repositorio.
- **Correr** ejecuta la prueba de un caso o las de toda la historia: pasa o falla por caso, con la
  salida de lo que falló. Queda como evidencia de la historia y del commit, en el Hilo y en
  Revisor › «Estado del commit». Los casos manuales los marca una persona, con una nota.
- **Reportar defecto**, desde un caso que falla, crea el ticket en el tablero con la historia, el
  criterio, los pasos, la salida y el commit.
- **Cobertura por criterio**: cuántos pasan en este commit, cuántos fallan, cuántos no se probaron
  aquí y cuántos no tienen caso. Un resultado solo vale para el commit en que corrió.

### Wiki

La dirección contraria: lee el código y escribe la documentación técnica que las otras tres partes
dan por hecho que alguien escribió.

- **Por repositorio** — cómo se construye, se configura, se ejecuta en local y se despliega, incluidas
  sus variables de entorno, integraciones y base de datos.
- **Por workspace** — cómo encajan varios repositorios como sistema: quién llama a quién, los contratos
  entre ellos y dónde están acoplados.

Sale como Markdown editable, y se publica en tu wiki cuando dice lo que quieres decir — nunca encima
de una edición que alguien hizo ahí mientras tanto: eso se vuelve una pregunta, no un cambio perdido.

## 🖌️ Diseño: pantallas con layout real

La app **Diseño** sirve para pantallas, flujos UX y un design system, hechos con IA o a mano. Lo
que dibujas es layout real — flex, grid y tokens — así que el lienzo, el prototipo, la revisión de
accesibilidad y el código exportado muestran lo mismo. Está en beta.

- **Genera con tus propios modelos.** Describe una pantalla, un flujo o un cambio a lo
  seleccionado, con una captura o un boceto de referencia si lo tienes. La propuesta llega como una
  lista de cambios que ves en el lienzo y aceptas completa, en parte o nada.
- **Un editor para dibujar**: frames, formas, texto, botones, campos, imágenes e íconos, con auto
  layout, guías magnéticas, un inspector que muestra los tokens por su nombre, una variación por
  ancho de pantalla, y deshacer para todo.
- **Un design system**: tokens de color, tipografía, espaciado, radios y sombras con modo claro y
  oscuro, que se pueden extraer de las variables CSS o del tema de Tailwind de un repositorio, y
  componentes con variantes e instancias que siguen al original.
- **Flujos UX y un prototipo** navegable con clics. El prototipo también se abre en una ventana
  aparte, que se actualiza sola mientras sigues diseñando.
- **Dos revisiones**: una de accesibilidad sin IA (contraste, tamaño de los objetivos táctiles,
  tamaño de texto, campos sin etiqueta, imágenes sin texto alternativo) y una crítica UX con IA
  cuyos arreglos llegan como propuesta.
- **Comparar con lo construido.** «Comparar» toma la pantalla abierta y la dirección de la página
  real — un servicio que levantaste, una vista previa, una página desplegada — y dibuja las dos al
  mismo ancho. Lista dónde la página se aparta del diseño: textos que faltan, otra tipografía,
  colores fuera de la paleta, tamaños fuera de la escala. Las capturas se ven lado a lado o
  superpuestas, «Preguntar a la IA» suma lo que una medición no ve, y el resultado queda en Revisor › «Estado del
  commit».
- **Tres formas de llevarlo a un proyecto.** «Implementar» manda el diseño al chat del repositorio,
  que lo construye con los componentes propios del repositorio; «Exportar código» genera React con
  CSS Modules o Tailwind; «Adjuntar al repo» guarda el diseño como un archivo junto al código. Un
  archivo o un frame de Figma se importa pegando su enlace. Nada se commitea por ti.

## 🛰️ Un cliente de API, integrado

Prueba el endpoint que acabas de cambiar sin cambiar de app — en la misma ventana que el commit que lo
cambió.

<img src="docs/screenshots/api-client.png" alt="Cliente de API" width="880" />

- **Seis protocolos**: REST, GraphQL (con introspección del esquema), WebSocket, Socket.IO, gRPC (desde
  un archivo `.proto` o por reflexión del servidor) y MQTT — y Server-Sent Events, evento por evento a
  medida que llegan.
- **Colecciones, carpetas y entornos**, con variables resueltas en todas partes — URL, cabeceras, body
  y autenticación.
- **La autenticación hace el baile por ti**: OAuth 2.0 — Authorization Code (también con PKCE), Client
  Credentials, Password e Implicit, con la redirección del navegador capturada en una dirección local
  de loopback — y **certificados de cliente** para mTLS, `.p12` o PEM, incluidas claves cifradas.
- **Scripts previos y tests** en JavaScript, para que un login alimente la llamada siguiente. Un
  script que llega en una importación o en una colección compartida espera tu aprobación antes de
  correr por primera vez.
- **Trae lo que ya tienes**: importa desde Postman, Bruno, Insomnia (v4 y v5), Datadog (pruebas de API),
  OpenAPI/Swagger, HAR, archivos .http o un comando cURL pelado. Exporta de vuelta a Postman, Bruno, Datadog,
  OpenAPI o al formato propio de CodeFlow.
- **Ejecuta una colección entera** y lee el resultado como un informe.
- **Compara dos versiones de un contrato.** «Comparar contrato…» lee OpenAPI o Swagger 2, GraphQL y
  Protobuf, y clasifica cada cambio en «Rompe», «A saber» o «No rompe», según quién envía y quién
  recibe. Compara dos versiones de un archivo del repositorio, un archivo contra lo que hoy sirve
  una dirección, o dos textos pegados. Cuando algo se quita, busca quién lo sigue escribiendo en
  los demás repositorios del workspace, y si una rama toca un contrato, el formulario del pull
  request lo muestra.
- **Verifica una colección contra un contrato.** El modo «Contra una colección» dice qué
  solicitudes el contrato no describe, cuáles ya no lo cumplen y por qué, y qué operaciones no
  ejercita ninguna solicitud. Al comparar dos versiones, cada cambio que rompe nombra las
  solicitudes que alcanza.
- **Genera el código** de una petición en el lenguaje en el que trabajas.
- **Comparte una colección con tu equipo** a través de **tu propio** proyecto de Supabase. Los valores
  secretos nunca salen de tu máquina — solo viajan sus nombres — y tampoco tus valores actuales: tus
  compañeros reciben los valores iniciales y las `{{referencias}}`. Un proyecto instalado con un
  script antiguo te lo avisa, y su fila copia el nuevo para que lo ejecutes.

## 🗄️ Tus bases de datos, en la misma ventana

La consulta que necesitas comprobar está a una pestaña de la migración que acabas de escribir.

- **66 bases de datos**, la lista que ofrece DataGrip. Con **soporte completo**, mediante drivers
  incluidos en la app: PostgreSQL y su familia (Supabase, Aurora, CockroachDB, Greenplum,
  YugabyteDB), MySQL, MariaDB, TiDB, SQL Server y Azure SQL, Oracle, SQLite, InterSystems IRIS,
  MongoDB y DocumentDB, y Redis. Con **soporte básico**, recorridas a través del propio driver JDBC de
  la base de datos: Snowflake, BigQuery, Redshift, Athena, DynamoDB, Databricks, Db2, ClickHouse,
  Trino, Presto, Hive, Spark, Cassandra, DuckDB, H2, Derby, HSQLDB, Firebird, Vertica, Teradata, SAP
  HANA, Exasol, Spanner, Elasticsearch, InfluxDB, Sybase y más.
- **Drivers, como los tiene DataGrip** — una lista de Drivers junto a tus orígenes de datos. Un driver
  JDBC se descarga la primera vez que una conexión lo necesita («Configuración incompleta — Descargar
  archivos del driver», al probar o conectar), y cada archivo se verifica contra el hash que fija el
  catálogo; el runtime de Java sobre el que corren llega una sola vez, con el primero. Cambia la clase
  de un driver, agrega tus propios .jar o plantillas de URL, define las propiedades de conexión con
  las que parte cada origen de datos y las opciones de la JVM, o agrega un driver propio. El
  instalador no lleva nada de Java.
- **Recorre el árbol** — esquemas, tablas, vistas, rutinas, secuencias, columnas, índices y claves.
- **Consola SQL** con historial, `EXPLAIN`, un formateador (⇧⌥F) y resultados exportables — la página
  en pantalla o todas las filas. Cada consola es una sesión propia, y te avisa cuando está dentro de
  una transacción. Los resultados van debajo o al lado del editor, y se pueden fijar para comparar.
- **Busca en todo lo conectado**: tablas, vistas, columnas y rutinas, sin abrir el árbol.
- **Producción pregunta antes de escribir**: cuántas filas cambian y si falta el WHERE. En los motores
  que lo permiten, puedes ejecutar y confirmar después.
- **Importa un CSV** a una tabla, todo en una transacción — o conserva lo que entra y lista lo que no.
- **Edita filas en una grilla**: los cambios se preparan en local y ves las sentencias exactas antes de
  que se ejecute nada. Se filtra desde la columna o la celda, sin escribir SQL.
- **Lee el DDL** de cualquier objeto, y el **diagrama del esquema** con sus claves foráneas.
- **Conexiones de solo lectura** para las que no debes tocar por accidente — rechazadas antes de enviar
  nada en todos los motores SQL, y además impuestas por el servidor en PostgreSQL — y un **túnel SSH**
  cuando la base de datos está detrás de un bastión.
- **Inicio de sesión con Microsoft Entra ID** para Azure SQL y Azure Database for PostgreSQL, con tu
  sesión de Azure CLI o con una entidad de servicio.
- Las contraseñas van al **llavero del sistema** — también la que escribas dentro de una URL de
  conexión — nunca a la base de datos de la app.

### Archivos de datos: SQL sobre un Parquet, un CSV o un JSON

Al pie del explorador, **Archivos de datos** abre un Parquet, CSV/TSV o JSON/NDJSON (también `.gz`
y `.zst`), o una carpeta de ellos como una sola tabla, y lo consulta con SQL sin importarlo a
ninguna base.

- **Vista previa, esquema y consola**: cada archivo abierto es una tabla, así que puedes unir
  varios. La misma grilla, el mismo gráfico y el mismo editor que la consola de bases de datos.
- **Perfilar** un archivo o el resultado de una consulta — nulos, distintos, mínimo y máximo, media
  y cuartiles, valores más frecuentes e histograma por columna — y **exportar** el resultado a CSV,
  Parquet o JSON.
- **Funciona con DuckDB**: usa el que tengas instalado (1.2 o posterior) o, si lo pides, descarga
  uno y lo verifica contra su huella SHA-256. Tus archivos no salen del equipo.
- **Solo lee**, salvo que actives «Permitir cambios» para esa sesión: una sentencia de lectura, sin
  abrir otros archivos, la red ni extensiones.

## 📨 Mensajería: mirar dentro de un broker

**Mensajería** muestra lo que viaja entre servicios cuando no es una petición. Es la otra mitad de
Bases de datos: el selector «Datos | Mensajería» está arriba del explorador, y la paleta de
comandos también la abre.

- **Kafka, RabbitMQ, NATS (JetStream) y Azure Event Hubs**: temas, colas o streams, con cuántos
  mensajes tiene cada uno, cuántos están entregados sin confirmar y cuántos consumidores hay.
- **Los mensajes se leen sin sacarlos**: clave, cabeceras, hora y cuerpo, con el JSON ordenado.
- **Colas muertas a la vista**: se marcan, suben al principio cuando tienen mensajes y se pueden
  filtrar. Cada cola de RabbitMQ dice a dónde van los mensajes que rechaza.
- **Consumidores**: en RabbitMQ, quién consume cada cola y desde qué conexión; en NATS, lo que a
  cada consumidor le falta por recibir, lo que tiene sin confirmar y lo reentregado.
- **Grupos de consumo y retraso en Kafka y Event Hubs**: cada grupo con su estado, sus miembros y
  su retraso total, y por tema y partición el offset confirmado, el último y quién la lee. Un
  grupo con retraso y sin miembros se marca «Nadie está leyendo»; uno cuyo retraso creció entre
  dos lecturas, «Creciendo». Solo lectura: no se mueven offsets ni se borran grupos.
- **Publicar, reenviar y vaciar.** «Reenviar» publica una copia del mensaje que estás viendo —
  desde una cola muerta propone la cola de origen — y deja el original donde está. «Vaciar» pide
  confirmación.
- **La contraseña va al llavero del sistema, y cada conexión nace cerrada para los modelos.** En
  «Leer», un chat puede listar canales y leer mensajes; publicar o vaciar exige «Leer y publicar»
  y tu aprobación cada vez.

## 📐 Esquemas que puedes escribir, dibujar y probar

Un esquema escrito en **DBML** se dibuja mientras tecleas — y el dibujo no es de solo lectura.

<img src="docs/screenshots/dbml.png" alt="Diagrama de esquema DBML" width="880" />

- **Editar con un clic.** Renombra una tabla, añade una columna, traza una relación desde el lienzo o
  desde el inspector. Cada gesto se aplica como una **edición de texto**, así que ⌘Z lo deshace como si
  fuera una pulsación y tus comentarios, líneas en blanco y formato sobreviven intactos.
- **Pruébalo con filas reales.** La superficie **Datos** construye una SQLite efímera a partir del
  diagrama, te da una grilla para llenarla a mano — las claves foráneas se vuelven selectores sobre
  filas padre reales — y una consola SQL libre sin protecciones de producción, porque aquí
  `DELETE FROM usuarios` es algo que escribes a diario. Una barra de deriva te avisa cuando el diagrama
  se ha movido por debajo de los datos.
- **Genera el SQL** de tu motor, **importa un esquema existente** y **compáralo** con el archivo en
  disco, con el último commit o con una versión guardada — con la migración `ALTER` entre los dos,
  para PostgreSQL o MySQL.
- **Un archivo `.dbml` del repositorio es el mismo documento.** Ábrelo desde el editor y el archivo en
  disco sigue siendo el medio: el diagrama lo escribe, el editor lo escribe, ninguno recarga sobre
  trabajo sin guardar, y una ventana de diagramas separada oye el guardado que acaba de hacer el
  editor.

Junto a eso, el editor completo de **draw.io** va embebido en la app — todas las bibliotecas de formas,
sin conexión — para los diagramas de flujo, C4 y secuencia que no son una base de datos. Exporta a PNG,
SVG o PDF.

## 🏛️ Arquitectura: el sistema como documento

La app **Arquitectura** guarda la arquitectura de un sistema como un documento: lo dibujas, o lo
generas desde lo que ya existe, y después lo revisas, lo simulas y le haces preguntas.

- **Dibújala o genérala.** Arrastra componentes a un lienzo — genéricos y los de Azure, AWS y
  Google Cloud, con zonas para agruparlos — o deja que la IA los proponga a partir de fuentes:
  repositorios (Compose, Kubernetes, Terraform, OpenAPI, ADRs, sin leer nunca el `.env`),
  documentos, un brief, o una cuenta cloud en solo lectura, donde nada se ejecuta hasta que
  autorizas los comandos.
- **Revisar** aplica reglas en cada cambio — puntos únicos de falla, datos expuestos, HTTP sin
  cifrar — y dice cómo corregir cada una.
- **Simular** sube el tráfico y apaga componentes para ver qué hace cola o falla. Las cifras que no
  vienen de una fuente se marcan como estimadas.
- **Preguntar** conversa con un modelo que lee el documento entero.
- **Las decisiones y los riesgos viven junto al dibujo.** Un registro de decisión tiene su
  contexto, las opciones puntuadas contra criterios con peso, la elegida y cuándo revisarla; los
  riesgos se miden por impacto y probabilidad.
- **Exporta** a SVG, PNG, PDF o `.arch.json`, o guarda el documento en un repositorio para que viaje
  con su código.

## 🔁 Flujos: automatizaciones como un grafo

Un **flujo** es un grafo: lo arranca un disparador y cada nodo le pasa sus items al siguiente. Los
nodos reutilizan el cliente de API y las conexiones de bases de datos del workspace, y los de IA
corren con tus suscripciones o con un modelo local.

- **Disparadores**: un horario, un webhook, una carpeta vigilada, un evento de un repositorio, o a
  mano. Un flujo activo arranca solo mientras CodeFlow está abierto o en la bandeja, y una corrida
  que necesita tu aprobación se puede responder desde el teléfono.
- **Nodos en nueve familias**: disparadores, IA, código, red, datos, lógica, transformar, archivos
  y el propio CodeFlow.
- **Córrelo y míralo.** Cada nodo se marca cuando termina y los cables dicen cuántos items pasaron.
  Un nodo se abre en tres columnas — lo que entró, lo que le dices, lo que salió — con datos reales
  de la última ejecución, y «Probar paso» corre solo ese nodo.
- **Cada ejecución queda guardada con sus datos**, las últimas 100 por flujo, con una cascada de
  cuánto tardó cada nodo.
- **Descríbelo y un modelo lo escribe.** La propuesta se dibuja sobre el lienzo, marcando lo nuevo,
  lo cambiado y lo quitado, para que la aceptes o la descartes.
- **Se comparte sin secretos.** Un flujo viaja como un archivo JSON con sus credenciales por nombre.
  Uno que llega de afuera muestra lo que ejecutaría, y no se puede activar hasta que confíes en él.

## 🖥️ Las máquinas donde corre tu código

Un cliente SSH que sabe que vive al lado de tus repositorios, en el mismo workspace que ellos.

- **Sesiones de terminal por SSH**, con tus llaves o con contraseña, y **hosts importados de tu
  `~/.ssh/config`** en vez de escritos otra vez. Un host que no conoces te pide revisar su huella antes
  de confiar en él, una llave ed25519 nueva está a un clic, y las shells siguen corriendo cuando
  cambias de workspace.
- **Archivos en ambos sentidos por SFTP, FTP/FTPS y SMB**, para que sacar un log de un servidor no sea
  un cambio de contexto — tú decides cuando un archivo ya existe, y cualquier transferencia se puede
  cancelar. En macOS una contraseña guardada también abre sesión en el explorador de archivos y en
  los túneles.
- **Reenvío de puertos** para la base de datos, el depurador o la app de staging detrás de un bastión.
- **Escritorios remotos**: VNC en una pestaña junto a la terminal, por el mismo túnel SSH, o en tu
  propio visor — y RDP, que se abre en el cliente de Escritorio remoto de tu sistema.
- **Almacenamiento en la nube en el mismo árbol**: Azure **Blob**, **Queue**, **Table** y **File
  shares**, y **Amazon S3** — recorre buckets y contenedores, sube, descarga y borra, con la clave de la
  cuenta en el llavero del sistema y nunca en la conexión que guardaste.

## 📦 Contenedores: los motores de esta máquina

La app **Contenedores** trabaja con Docker, Podman, Kubernetes y Azure en esta máquina. Es la misma
en cualquier workspace, porque un motor corre en el equipo y no en un proyecto.

- **Contenedores, imágenes, volúmenes, redes y proyectos de Compose**, con el log, la terminal y la
  inspección de cada contenedor. El detalle de un contenedor dice qué debilita su aislamiento y
  cómo arreglarlo.
- **Entornos por rama.** Corre varias ramas del mismo sistema a la vez, cada una con su propio
  checkout, contenedores, red, volúmenes y puertos, a partir de un devcontainer o de un archivo
  Compose.
- **Un catálogo de servicios.** Con un clic levantas PostgreSQL, MySQL, SQL Server, MongoDB,
  Valkey, Keycloak, Mailpit, MinIO, Azurite, RabbitMQ, Redpanda, WireMock, Qdrant, Jaeger o Grafana
  LGTM. Las bases de datos aparecen solas como conexiones en Bases de datos, las contraseñas se
  generan y quedan en el Llavero, y los puertos se publican solo en esta máquina.
- **Sandboxes para agentes.** El trabajo de un agente corre en un contenedor aislado con su propio
  worktree, usuario no root, raíz de solo lectura y la red que elijas, y guarda su evidencia:
  comandos, pruebas, el diff final, el informe de política y el escaneo de la imagen.
- **Políticas de seguridad por workspace**: prohibir contenedores privilegiados y el socket del
  motor, exigir usuario no root y límites, bloquear imágenes con vulnerabilidades críticas. Los
  escaneos de imágenes quedan guardados, y dos de ellos se pueden comparar.
- **Kubernetes y Helm**: clústeres locales con kind, k3d o minikube, clústeres de Azure AKS a
  través de Azure CLI, y releases de Helm con su historial, sus valores y la opción de revertir.

## 🔭 Investigar: la telemetría de un servicio

Desde un contenedor, una carga de Kubernetes o la paleta de comandos, **Investigar** muestra las
métricas, los logs y las trazas de un servicio en un tramo de tiempo, de 15 minutos a 7 días. Lee
de las fuentes que guardes en el workspace — Prometheus (o lo que hable su API), Loki, Tempo y
Jaeger — y no es un tablero: no guarda paneles ni alertas.

- **Métricas**: peticiones por segundo, proporción que falló y duración de las lentas (p95). Cada
  gráfico muestra el PromQL con que se consultó, que puedes reescribir ahí mismo, y los mismos
  valores se ven como tabla.
- **Logs**: las líneas del servicio, las más nuevas primero, con su gravedad. Busca un texto,
  quédate con una gravedad o escribe el LogQL.
- **Trazas**: las más lentas primero y las fallidas marcadas. Al elegir una ves su cascada, cada
  span bajo el que lo llamó.
- **«Crear runbook»** deja una nota con lo que se vio y tres apartados para completar, que puedes
  relacionar con la historia, el ticket o el pull request del incidente.
- **Cada fuente guarda su token en el llavero del sistema y nace cerrada para los modelos.** Si la
  abres, un chat solo lee.

## 📓 Notas, al lado del código que explican

Cuadernos en Markdown para lo que se escribe *alrededor* del trabajo — la decisión, el runbook, el
postmortem — con plantillas para los documentos que escribes más de una vez y un panel de IA que
redacta y reescribe sin salir de la página. **Por workspace**, para que las notas de un cliente no
aparezcan en la ventana de otro. Las notas borradas esperan en una papelera de la que se pueden
restaurar, renombrar una ofrece actualizar cada `[[enlace]]` hacia ella, y una nota o un cuaderno
entero se exporta a HTML o PDF — mientras que los archivos `.md` se importan en sentido contrario.

### Reuniones, grabadas en la nota

Una reunión se puede grabar directo en una nota: la transcripción con quién dijo qué, y una IA que
escribe el resumen o el acta.

- **«Reunión ahora»** crea la nota, la abre y empieza a grabar en un solo paso, como videollamada o
  presencial. La app también puede sugerir tomar notas cuando Teams, Zoom o una llamada en el
  navegador empieza a usar el micrófono.
- **Se prepara en tres pasos**: la primera vez, «Preparar reuniones» pide los permisos, descarga
  solo el modelo esencial y te deja probar el audio; al terminar graba. «Antes de grabar» vuelve a
  aparecer cuando cambia el micrófono o la salida.
- **El micrófono y la salida se cambian sin detener la grabación**: la barra de la reunión tiene
  las dos listas. La salida puede seguir a la del sistema o quedar fijada en unos audífonos.
- **Se transcribe en este equipo**, con Whisper o Parakeet, salvo que elijas un servicio en la
  nube. Los cuadernos marcados «solo local» siempre se transcriben aquí.
- **Las voces se separan** en Persona 1, Persona 2…, y se reconocen las que guardaste.
- **«Preparar reunión»** pregunta de qué trata y arma una nota con el objetivo, tus preguntas y las
  decisiones que necesitas, completada con tus notas y reuniones anteriores sobre ese tema, cada
  línea con un enlace a la nota de la que salió.
- **Las reuniones que se continúan quedan relacionadas.** Una nota muestra qué reunión continúa,
  qué se resolvió desde entonces y qué sigue pendiente.
- **El audio se queda en este equipo.** Los respaldos llevan el texto.
- **Las reuniones se ordenan solas** en «Reuniones › mes › día», sin tocar tus otros cuadernos.
- **Compartir una nota con un compañero**: un archivo `.cfnote` con el texto y la transcripción de
  sus reuniones, sin audio ni relaciones, que el otro importa en su CodeFlow.

## 🔑 Llavero, un gestor de contraseñas en la app

Las credenciales que el trabajo necesita, en la ventana donde ocurre el trabajo — no en un archivo de
texto en el escritorio.

- **Una contraseña maestra**, estirada con Argon2id, que desenvuelve una clave que sella cada ítem con
  AES-256-GCM. Cambia la contraseña y se re-envuelven 32 bytes: no puede quedarse a medias y dejar el
  resto recifrado.
- **Sin verificador guardado.** Una contraseña incorrecta no consigue desenvolver la clave, y eso *es*
  la comprobación — no hay nada en disco que diga cómo es la respuesta correcta.
- **Se bloquea solo** al cabo de un rato, y comprueba al usar y no solo por temporizador — un portátil
  dormido no corre temporizadores, así que despierta bloqueado.
- Ítems, carpetas, adjuntos y un registro de auditoría de qué se abrió y cuándo.
- **Tuyo para llevártelo**: expórtalo como un `.cfkeyring` cifrado, adjuntos incluidos, o como el JSON
  o CSV que importan Bitwarden y la mayoría de los gestores de contraseñas. Las exportaciones de
  Bitwarden y 1Password se importan en sentido contrario.

## 🧰 Herramientas: utilidades de desarrollo, todo local

Los trabajos chicos de un día cualquiera — decodificar un token, formatear un payload, generar un
ID — resueltos dentro de la app. Todo corre en local y nada sale de la máquina.

- **Una portada que te orienta**: pegas cualquier dato y te dice en qué herramienta abrirlo; debajo
  están todas como tarjetas por categoría — codificar, JWT, formatear y convertir, texto,
  generadores, tiempo, red y web, números, certificados y cifrado.
- **Cada herramienta explica para qué sirve**: un encabezado con su descripción, «Cargar ejemplo»
  para probarla sin datos a mano, paneles con una línea que dice qué va ahí y, donde ayuda a
  elegir, una guía plegable «¿Cuál conviene usar?».
- **Resultados con contexto**: tamaño, tiempo, copiar por fila o todos, y un aviso cuando un
  algoritmo no sirve para seguridad.
- **Pegar y detectar.** Un botón lee el portapapeles, reconoce qué hay — un JWT, un JSON, un
  timestamp, un cron, Base64, un UUID, una URL, un certificado, un hash — y abre la herramienta
  que corresponde con el contenido ya cargado.
- **Envía la salida de una herramienta a otra**: un Base64 decodificado directo al formateador de
  JSON.
- **Las favoritas y las últimas que abriste** quedan arriba de la lista, y la búsqueda se recorre
  con las flechas.

## 📱 Tu teléfono, cuando no estás en la máquina

Enciende el servidor de control remoto en Ajustes, apunta la cámara del teléfono al código QR que
muestra — o escribe los seis dígitos — y la app tiene una segunda pantalla: sin tienda de apps, sin
cuenta, sin nada publicado en internet.

- **Lo que te espera, primero**: un resumen con todo lo que necesita una respuesta — el plan de un
  equipo, una tarea que pide tu sí, la pregunta de un agente, el gate de una cadena, la aprobación de
  un flujo, un servicio caído — y el contador en la pestaña que lo suma todo.
- **Tus equipos, de principio a fin**: dale una tarea a un equipo, conversa con él, lee el diff de
  lo que te pide aprobar, aprueba o rechaza cada decisión, responde las preguntas de sus agentes,
  reintenta o salta una tarea, pausa o detén la corrida.
- **Tus notas**: búscalas, léelas con su formato, crea una y edítala — sin pisar lo que cambió en el
  escritorio.
- **Tus contenedores**: cuáles están arriba, las últimas líneas de su registro, e iniciar, detener o
  reiniciar cada uno.
- **Mira lo que está corriendo**: tareas y cadenas de agentes, en vivo, y cuánto queda de cada plan
  de IA y cuándo se reinicia.
- **Revisa un pull request**, lee el repositorio y sigue chateando con el asistente.
- **Más que mirar**: pipelines (ejecuciones, jobs, reejecutar y cancelar), servicios (iniciar,
  detener, reiniciar), stashes (aplicar y sacar) y tus notificaciones.
- **Una terminal en tu máquina**, si lo permites — con su propio interruptor, apagado salvo que lo
  enciendas.
- **Cifrado por defecto**: el teléfono habla con tu máquina por HTTPS, con un certificado creado en esa
  misma máquina. La primera vez el teléfono avisa — compara una vez la huella que muestra con la del
  escritorio. Los teléfonos que ya estaban emparejados se trasladan solos.
- **Una conexión inestable no duplica una acción**: cada cambio que envía el teléfono lleva una clave,
  así que reintentar tras un timeout recibe la primera respuesta en vez de repetirlo.
- **Cada dispositivo con su acceso**: completo o de solo lectura — para la tablet que solo muestra
  cómo va todo, o el teléfono que prestas — y revocable uno a uno desde el escritorio.
- **Un registro de lo que hicieron**: cada commit, push, aprobación o intento rechazado de un
  dispositivo queda anotado en el escritorio, también después de cerrar la app.
- **Administrar la función solo se hace en la máquina**: un teléfono emparejado no puede abrir una
  ventana de emparejamiento, mover el puerto, cambiar su propio acceso ni revocar al de al lado.

## 🛟 Copias de seguridad que se pueden restaurar

- **Cifradas con una frase de paso que eliges tú**, y todo en un solo archivo: ajustes, conexiones,
  colecciones, notas, diagramas, revisiones, trabajo de agentes y — si quieres — tus credenciales.
- **Programadas y al salir**, conservando el número de copias que pidas.
- **Donde tú digas**: una carpeta, **Google Drive** o **OneDrive**.
- **La app nunca borra tus repositorios ni tus copias** — ni un reinicio de fábrica, ni el
  desinstalador. Viven en tu propia carpeta y ahí se quedan.

## 🔒 Seguridad y privacidad

- **Escaneo de secretos antes de cada commit** — detecta API keys, tokens y llaves privadas, y te para
  a tiempo. Reglas deterministas, sin enviar nada a ningún sitio.
- Tus **tokens y contraseñas viven en el llavero del sistema**, nunca en texto plano — los tokens de
  hosting de Git, las contraseñas de bases de datos, de brokers y de fuentes de telemetría, y cada
  credencial de API: campos de autenticación, variables secretas, frases de paso de certificados y
  tokens OAuth. El almacén de cookies del cliente de API se sella en reposo con una clave guardada
  ahí, y su historial se guarda sin las credenciales que llevaba cada petición.
- **Una Content-Security-Policy estricta** en las ventanas propias de la app: un script colado en una
  página no tiene dónde ejecutarse.
- **Datos por usuario.** La base de datos, los ajustes y la bóveda viven en los datos de aplicación de
  tu propia cuenta, donde otra cuenta de la misma máquina no puede leerlos.
- **Dos maneras de estar totalmente sin conexión**: Cline sobre Ollama para el trabajo conversacional, y
  el motor incluido para el autocompletado. Tu código nunca sale de la máquina.
- Es una app de escritorio: sin cuenta en la nube, sin telemetría. El único servidor es el que enciendes
  tú para tu teléfono, en tu propia red, y que vuelves a apagar.

## 🎨 Hazla tuya

- Temas **claro, oscuro o del sistema**, con el color de acento que elijas.
- Interfaz en **español e inglés**.
- **Un tour guiado en el primer arranque** que recorre la app pantalla por pantalla — y que puedes
  dejar y retomar, porque cada paso recuerda dónde estaba.
- **El rail de apps se ordena a tu gusto**: mantén pulsado un icono y muévelo, para que los espacios en
  los que vives queden bajo tu pulgar.
- **Una paleta de comandos** (⇧⌘P) y **atajos reasignables** para todo lo que haces dos veces.
- **Plantillas de prompt** para commit, análisis, revisión, descripción de PR y conflictos — y para
  escribir historias, verificarlas y generar documentación, para que el backlog salga con el estilo de
  tu equipo.
- Las de **revisión de PR** son seis, una por cada parte del motor: las lentes, la profundidad de cada
  nivel, el revisor paralelo, la pasada entre archivos y el resumen final. Los números no se escriben
  dentro — llegan desde la pestaña Motor mediante marcadores tipo `{{MIN_CONFIANZA}}`, así que
  reescribir la redacción nunca puede descuadrar la instrucción y el filtro que la aplica.
- Por workspace: **contexto de revisión**, **instrucciones (.md)** y **Skills**: se buscan en skills.sh, se generan con IA (cloud o local) a partir de un repositorio, documentos, páginas web o texto, y se importan o descargan como `.skill`.
- **Un historial completo** de lo que ha hecho la IA — fallos incluidos, para que mañana sepas qué pasó.

## ⚙️ Primeros pasos

**1. Abre tu repositorio**
Pulsa **+** en la barra lateral y elige una carpeta con un repositorio Git. Repite las veces que
quieras y agrúpalos en workspaces.

**2. Elige tu asistente de IA**
**Ajustes › Asistente de IA › Proveedores** muestra los seis motores con su estado (*Disponible* / *No
encontrado*). Despliega el que quieras, comprueba su binario y elige un modelo. Márcalo como **por
defecto** y listo.

**3. Enciende el autocompletado (opcional)**
**Ajustes › Editor** descarga un modelo de completado una vez y el editor empieza a sugerir. El motor
ya está instalado — no hay nada más que configurar, y nada sale de tu máquina.

**4. Afínalo por tarea (opcional)**
En **Modelo por tarea**, dale a cada acción un motor distinto. Todo empieza en «heredar», así que solo
tocas lo que quieras cambiar.

**5. Conecta tu plataforma (opcional)**
En **Ajustes › Hosting Git**, conecta **GitHub**, **GitLab**, **Bitbucket** (un token de API de
Atlassian, o un access token de workspace o de repositorio) o **Azure DevOps** para ver y revisar pull
requests y mirar sus pipelines — y, en Azure DevOps, para leer wikis. **Jira** y **monday.com** se
conectan en la misma pantalla — no alojan código, así que aparecen para tu backlog y no para los pull
requests. Los tokens se guardan en el llavero de tu sistema operativo, nunca en la base de datos de la
app.

> 💡 ¿Quieres probarlo sin cuenta? Instala [Ollama](https://ollama.com), ejecuta
> `ollama pull qwen2.5-coder`, luego `npm install -g cline` y `cline auth ollama`. Selecciona **Cline**
> en Ajustes con el modelo `ollama/qwen2.5-coder`. Sin cuentas, sin claves.

## 💾 Descarga

Disponible para **Windows** y **macOS**. Consigue la última versión en
**[Releases](../../releases)**, ejecuta el instalador y ábrelo — el primer arranque pide un paso
más, [mira abajo](#primer-arranque-de-una-build-sin-firmar). La app **se actualiza sola** cuando
llega una versión nueva.

Cerrar la ventana puede dejarla en la bandeja, para que tus terminales, servicios y tareas de IA sigan
vivos — o cerrarla de verdad; lo eliges en Ajustes, y también puede abrirse al iniciar sesión. ¿Algo
anda mal? **Ajustes › Acerca de y diagnóstico** copia la versión y los datos del sistema para un
reporte de bug.

### Primer arranque de una build sin firmar

Las builds de CodeFlow no están firmadas con un certificado de pago de Apple ni de Microsoft, así que
cada sistema pregunta una vez:

- **macOS** no la abre la primera vez. Ve a **Ajustes del Sistema › Privacidad y seguridad**, haz
  clic en **Abrir igualmente** junto al aviso sobre CodeFlow y confirma — o ejecuta una vez
  `xattr -dr com.apple.quarantine /Applications/CodeFlow.app`.
- **Windows** SmartScreen muestra *Windows protegió su PC*. Haz clic en **Más información › Ejecutar
  de todas formas**.

Las actualizaciones siguen verificadas sin certificado de pago: el actualizador integrado instala un
paquete solo después de comprobar su firma de actualización con la clave pública que trae la app. Y
como descarga fuera del navegador, macOS no vuelve a preguntar.

## 🌐 Idiomas

Español e inglés, intercambiables en cualquier momento desde **Ajustes › General**.

## 📜 Licencia

CodeFlow es software de **código visible, no de código abierto** — mira [`LICENSE`](LICENSE) (con
[traducción informativa al español](LICENSE.es.md)).

- **Úsala, gratis.** Descárgala desde [Releases](../../releases) y úsala para lo que quieras,
  personal o en el trabajo, en tantas máquinas como quieras. Lo que construyas con ella es tuyo: la
  licencia no reclama nada sobre tu código, tus datos ni tus resultados.
- **Lee el código y manda pull requests** — mira [CONTRIBUTING.md](CONTRIBUTING.md).
- **Lo que no puedes hacer:** redistribuirla, modificarla, bifurcarla hacia tu propio producto,
  venderla, ofrecerla como servicio alojado, ni usar su código para entrenar un modelo.

CodeFlow también distribuye código que no escribió: crates de Rust, paquetes de npm, bibliotecas de C
compiladas dentro de la app y unos cuantos runtimes empaquetados en los instaladores, cada uno con su
propia licencia. [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) los lista con sus licencias y
lleva los avisos que algunas de esas licencias exigen, incluido dónde conseguir el código fuente de
los componentes MPL-2.0. Los drivers de bases de datos y el runtime de Java que la app descarga cuando
una conexión los necesita no se distribuyen, y quedan bajo los términos de sus fabricantes. Es un
archivo generado: `pnpm notices` lo reconstruye y `pnpm notices:check` falla cuando se ha quedado
obsoleto.

Copyright © 2026 Sebastián Rodríguez Zapata. Todos los derechos reservados.

---

<div align="center">
<sub>Hecho para quien quiere seguir un cambio de punta a punta sin cambiar de app. 💜</sub>
</div>
