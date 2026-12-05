# Novedades de CodeFlow

<!--
Lo que escribas aquí es lo que ven los usuarios en la ventana «Novedades» al aparecer una
actualización (y el cuerpo del release en GitHub). Escríbelo para ellos: qué pueden hacer ahora,
qué mejoró, qué se arregló. Solo el impacto en la app: sin nombres de archivos ni de módulos,
sin referencias a una organización, sus paquetes o herramientas internas, y sin datos personales.

Cómo usarlo:
- Antes de subir la versión en package.json, pon ese número exacto en la sección «Sin publicar»
  o agrega una sección nueva si no existe:
  `## 2.9.5` (también vale `## [2.9.5]` o `## v2.9.5`, con ` — fecha` opcional detrás).
- Dentro, usa las secciones que apliquen y omite las vacías:
  ### ✨ Nuevo · ### 🚀 Mejorado · ### 🐛 Corregido · ### ⚠️ Importante
- Si falta la sección de la versión, el release se publica igual con los mensajes de commit
  y el workflow deja un aviso.
-->

## 2.9.27

### ✨ Nuevo

- **Diseño: la IA revisa lo que dibujó antes de entregarlo.** Cuando llega una propuesta, la app dibuja sus pantallas con el mismo motor del lienzo, les saca una foto y mide lo que se ve: textos que no caben o se cortan, elementos encimados o fuera de la pantalla, botones demasiado pequeños y una jerarquía plana. Después, una segunda pasada de la IA, pensada para encontrar fallas y no para crear, recibe las fotos, las medidas y el pedido, y arregla lo que encuentra. Esos arreglos se suman a la propuesta solo si no empeoran las medidas. La tarjeta dice qué encontró y cuántas cosas arregló, o que descartó los arreglos. Hay una sola vuelta por propuesta; «Pulir otra vez», en la tarjeta, hace otra cuando la pides. Se enciende o apaga con el ícono del ojo bajo el cuadro del pedido. Sigue siendo una propuesta que aceptas entera, en parte o no.
- **Diseño: «2 direcciones».** Con el ícono de flechas cruzadas bajo el cuadro del pedido, el mismo pedido sale dos veces con direcciones de arte opuestas: una sobria y otra con más carácter. Llegan como dos propuestas y tú eliges; la app no elige sola.
- **Diseño: una dirección de arte que se recuerda.** En un diseño nuevo, la IA define primero su dirección: personalidad, para quién es, plataforma, paleta, tipografía, geometría, densidad, el elemento protagonista y qué evitar. Después la sigue en cada pedido de ese diseño. La ves y la editas arriba en la pestaña Tokens, como «Dirección de arte», y viaja con el diseño cuando está adjunto al repositorio.
- **Diseño: tipografías reales.** El lienzo, la ventana de prototipo y el código exportado cargan 24 familias de Google Fonts (sans, serif, mono y de titulares), y la IA elige entre ellas, así que la tipografía que propone es la que ves. Una fuente fuera de esa lista se marca en la revisión, porque se vería con la del sistema.

- **Diseño: el inspector dice qué es cada valor.** Los tokens ya no aparecen como `{spacing.md}`: se muestran por su nombre y su valor («md 16px»). Cada campo tiene un menú con la apariencia de la app, con los tokens de su grupo y opciones con nombre: Llenar o Ajustar para el ancho y el alto, Normal a Negrita para el peso, bordes Fino, Grueso o Discontinuo, y opacidad en porcentaje. Un campo vacío dice qué significa dejarlo así: «Sin relleno», «Automático», «Heredado», «Sin límite». Al escribir un valor sobre un token se parte del valor real, no de las llaves. La opacidad acepta «50» o «50%». Etiqueta, alinear texto, tipo de campo, variante e interacciones usan el selector de la app en lugar del del sistema.
- **Diseño: importar tokens desde los archivos que entregan los diseñadores.** En la pestaña Tokens, «Desde un archivo de tokens» lee el JSON que exporta Figma desde Variables (formato W3C, un archivo por modo) y el de Tokens Studio. Trae colores, espaciados, radios, tamaños, fuentes y sombras, y junta los valores de claro y oscuro en el mismo token. Una referencia a otro token sigue siendo referencia si ese token también entra. Antes de importar ves la lista con casillas, y si algo quedó fuera, por ejemplo duraciones u opacidades, te lo dice. El selector de repositorio de esa pestaña ahora es el de la app. En la tabla de colores, claro y oscuro tienen cada uno su muestra, y al hacer clic en ella se abre el selector de color. Si un color no tiene valor oscuro, su muestra aparece atenuada con el texto «igual que claro», porque en modo oscuro se usa el mismo color.
- **Diseño: varias IA a la vez, cada una con su cursor.** Puedes enviar otro pedido mientras el primero sigue trabajando, incluso con otro modelo: cambias el modelo y envías. Cada IA aparece en el lienzo con su nombre y su color, y coloca sus propios elementos mientras escribe. Cada pedido tiene su tarjeta con su botón para detenerlo, y cada uno deja su propia propuesta para revisar.
- **Diseño: editar varios elementos a la vez.** Con varios elementos seleccionados, el inspector muestra lo que tienen en común (tamaño, relleno, separación, colores, tipografía, radio, borde, sombra, opacidad, alineación y, si todos son texto, el texto). Lo que cambies se aplica a todos. Donde los valores no coinciden aparece «Mixto».
- **Diseño: la IA dibuja a la vista.** Mientras el modelo escribe su respuesta, la pantalla se va armando en el lienzo: su cursor, con su nombre, arrastra y suelta cada elemento apenas está escrito, sin esperar a que termine. Antes de que aparezca el primero, el cursor recorre la pantalla bosquejando dónde irán las cosas. Con los motores que no transmiten la respuesta por partes, la propuesta se arma igual frente a ti cuando llega. Después la revisas y la aceptas como siempre. Con el movimiento desactivado no se muestra la animación.
- **Diseño: zonas reservadas para cada IA.** Cada IA que trabaja marca en el lienzo, con su color, la zona que ocupa: lo que tenías seleccionado al enviarle el pedido o, si no había nada seleccionado, lo que va tocando su respuesta. Cada pedido nuevo recibe las zonas de las otras IA, con la indicación de no tocarlas y trabajar fuera de ellas.
- **Diseño: aviso de choques entre propuestas.** Si dos propuestas pendientes cambian, mueven o borran los mismos elementos, la tarjeta lo dice («3 cambios chocan con la propuesta de Codex») y marca esos cambios en ámbar. Cada propuesta muestra también qué IA la hizo, con su color, y con varias pendientes aparece «Aceptar todas».
- **Diseño: «Adaptar con IA».** Si al aceptar una propuesta algunos cambios no se pueden aplicar, por ejemplo porque otra propuesta aceptada antes movió o borró lo que tocaban, quedan en una tarjeta. Desde ahí una IA los rehace sobre el diseño tal como está, con la misma intención, o los descartas.
- **Diseño: «Repartir entre IAs».** Con el botón de repartir en el cuadro del pedido eliges dos o tres modelos. El primero arma la estructura (la pantalla y una sección vacía por cada parte), que se acepta sola. Después cada sección va a uno de los modelos elegidos y todos trabajan a la vez, cada uno en su sección, con su cursor. Quedan propuestas separadas para revisar.
- **Diseño: Codex también dibuja a la vista.** Los pedidos a Codex en Diseño ahora transmiten la respuesta mientras se escribe, así que su cursor arma la pantalla en vivo igual que el de Claude. Si el servidor de Codex no arranca, el pedido sigue por el camino de siempre y la propuesta se arma cuando llega.

### 🚀 Mejorado

- **Diseño: los componentes tienen su propia pestaña.** El panel izquierdo tiene dos pestañas, Capas y Componentes; ya no quedan al final de un árbol de capas largo. Cada componente aparece como una tarjeta con su vista previa, cuántas veces se usa y en qué pantallas. Desde la tarjeta puedes ver sus usos (selecciona sus instancias), editarlo, insertarlo en el frame seleccionado, renombrarlo o borrarlo. La galería diminuta bajo las pantallas desaparece: al editar un componente, se abre solo, en su propia mesa de trabajo del lienzo; los cambios llegan a todos sus usos, y con «Listo» o Esc vuelves. Cuando la IA crea componentes, les pone un nombre que dice su papel; si dos tienen el mismo nombre, el segundo pasa a llamarse «Botón 2».

- **Diseño: diseños con identidad propia en vez de la plantilla de siempre.** Un diseño nuevo ya no hereda sin más el azul y la tipografía de los tokens iniciales: mientras sigan sin tocar se tratan como provisionales, y la IA define una paleta, una escala tipográfica y unos radios para ese producto. Si importaste tokens del repositorio, de Figma o de un archivo, esos mandan. Las guías que sigue la IA se reescribieron: elegir la plataforma según el producto (una herramienta de trabajo se diseña para escritorio y no a 390 px), una escala tipográfica con pesos y alto de línea, un protagonista por pantalla, tarjetas solo para objetos, color con intención y modo oscuro diseñado, y una lista de lo genérico que evitar. Tampoco inventa direcciones de fotos que no existen: deja la imagen vacía para «Generar imagen».
- **Diseño: «Accesibilidad» pasa a ser «Revisión».** Además de la accesibilidad, revisa la composición: textos que se desbordan o se cortan, elementos encimados, botones pequeños, líneas demasiado largas, jerarquía plana, espaciados fuera del ritmo, colores escritos sin token, demasiados radios distintos y fuentes que no se pueden cargar. «Corregir con IA» se encarga de todo eso.
- **Diseño: la IA ve las imágenes de referencia con Claude.** Antes, las imágenes que adjuntabas a un pedido en Diseño no le llegaban a Claude y nadie avisaba. Ahora Claude puede leerlas, solo esas, igual que en los chats.

- **Diseño: «Exportar código» preparado para muchos archivos.** Los archivos se ven como un árbol de carpetas, que se pliegan y dicen cuántos archivos tienen y cuántos reemplazan, en vez de una pestaña por archivo. Hay un buscador y filtros «Nuevos» y «Reemplazan». Cada archivo dice si es nuevo o si reemplaza uno del repositorio, y con la casilla de cada archivo o carpeta puedes dejarlo fuera, para no pisar un archivo tuyo. El código ocupa casi todo el ancho, y abajo un resumen dice cuántos archivos se escribirán.
- **Diseño: «Adjuntar al repo» más claro.** La pestaña explica en tres puntos qué significa adjuntar: viaja con el código, el chat del repositorio lo encuentra y se mantienen al día. La ruta muestra el repositorio delante, y un pequeño árbol muestra dónde quedará el archivo. Si en esa ruta ya hay otro archivo, lo avisa mientras escribes, en vez de fallar al apretar el botón, y también avisa si la ruta no termina en `.cfdesign.json`. Los selectores de repositorio y de estilos de este diálogo ahora son los de la app, no los del sistema.
- **Nuevo color de acento: Naranja.** Se elige en Ajustes → Apariencia. En el tema oscuro es un naranja quemado con texto oscuro encima; en el claro, el mismo tono más profundo para que el texto blanco se lea bien.
- **Diseño: paneles laterales plegables.** Las capas, a la izquierda, y el inspector, los tokens y la IA, a la derecha, se pliegan a una barra delgada para dejarle más espacio al lienzo. Desde la barra derecha vuelves directo a cualquiera de sus pestañas y ves cuántas propuestas te esperan. Con ⌘. pliegas o abres ambos paneles, y el estado se recuerda.
- **Chats: avisan cuando compactan.** Cuando una conversación llega a su límite de contexto y se resume para poder seguir, el turno lo dice («Compactando la conversación…») en vez de quedarse en silencio o parecer colgado. Vale tanto para la compactación de CodeFlow antes de enviar como para la del propio Claude a mitad de un turno, en los chats de repositorio, de workspace y del espacio de chat.
- **Navegador en la barra lateral: un ícono con vida.** Es un globo de color que gira despacio y se ilumina al pasar el cursor, a tono con los demás íconos animados de la barra.

### 🐛 Corregido

- **Diseño: ahora se puede borrar un componente que está en uso.** Antes, borrarlo fallaba si alguna pantalla lo usaba, que es casi siempre. Ahora la app pide confirmación y sus usos quedan como elementos normales, con el mismo aspecto, el mismo texto y la misma variante. Se deshace con ⌘Z.
- **Diseño: dos propuestas que crean un componente con el mismo id ya no se mezclan.** Al aceptar la segunda, su componente recibe un id propio, y sus instancias apuntan a él y no al componente de la primera.

- **Diseño: aceptar una propuesta mientras la IA la revisa ya no da error.** Si la revisión visual termina después de que aceptaste, sus arreglos llegan como una propuesta nueva para revisar; si la rechazaste, la revisión se descarta sin avisos. Mientras revisa, la tarjeta lo dice. Con «2 direcciones», cada tarjeta indica si es la sobria o la expresiva.
- **Diseño: «Llenar» dentro de una fila ya no rompe la alineación.** Un elemento con ancho «Llenar» dentro de una fila ignoraba la alineación de esa fila: las barras de un gráfico alineadas abajo se dibujaban colgando desde arriba, y algunas filas se salían de su contenedor. Ahora, en una fila, «Llenar» reparte el ancho entre los elementos y, para el alto, ocupa el alto de la fila. En el lienzo, en el prototipo y en el código exportado.
- **Diseño: los botones y enlaces de texto ya no muestran el borde y el fondo del navegador.** En el lienzo y en el código exportado, un texto con etiqueta de botón o enlace se ve como se diseñó.

- **Diseño: el pedido a la IA se ve mientras trabaja.** Al enviarlo, el cuadro de texto queda libre y el pedido aparece arriba con «Diseñando…» hasta que llega la propuesta. Si falla, el texto vuelve al cuadro. El cuadro del pedido ahora es igual al del chat del repositorio: dentro van adjuntar imagen, enviar y «Detener»; debajo, en una sola fila, el modelo y los íconos de «Repartir», «Crítica UX» y «Accesibilidad». También se quitaron las sugerencias fijas de pedidos y la lista «Decididas», que no permitía hacer nada, y la explicación del panel vacío quedó en una línea.
- **Diseño: ya se pueden borrar los componentes.** Antes no había forma de quitar un componente. Ahora lo borras desde su tarjeta en la pestaña Componentes, con el clic derecho o con Suprimir mientras lo editas.
- **Diseño: al ver una propuesta aceptada en parte, los cambios que fallarían se marcan en la línea correcta.** Antes, con algunos cambios desmarcados, el aviso rojo podía caer sobre otro cambio.

## 2.9.26

### ✨ Nuevo

- **HDP ahora le enseña a la IA a programar bien.** Con HDP activo en un repositorio, la IA trabaja con estándares de ingeniería: código limpio, SOLID, arquitectura en capas, patrones de diseño (cuándo sí y cuándo no), manejo de errores, seguridad, testing, depuración, diseño de APIs, dependencias y SQL, más guías de TypeScript, NestJS, React, Java y Python. Los de HDP vienen traducidos al español y CodeFlow agrega los que faltaban. Solo recibe los que corresponden al stack del repositorio.
  - **Sin gastar tokens de más.** La IA recibe un índice corto (cerca de 1.000 tokens en un repositorio NestJS) y abre el estándar completo solo cuando va a escribir ese tipo de código, una vez por conversación. Si lo pide de nuevo, se le recuerda que ya lo tiene.
  - **Las reglas del repositorio mandan.** `AGENTS.md`, `CLAUDE.md` y las skills del propio repositorio (`.ai/skills/`) aparecen en el índice y ganan sobre los estándares. Los estándares ganan sobre copiar código existente con malas prácticas.
  - **Cada archivo en su lugar.** CodeFlow aprende del propio repositorio dónde vive cada tipo de archivo (controladores, servicios, tests, componentes, hooks) y se lo dice a la IA. Si intenta crear un archivo fuera de esa estructura, una carpeta nueva en la raíz o código suelto, CodeFlow la detiene una vez y le dice dónde van sus pares. Si insiste en la misma ruta, la deja pasar.
  - **Revisión al terminar, una sola vez.** Antes de dar el cambio por listo, la IA lo revisa contra los puntos «No hagas» y «Verifica» de los estándares que aplican a los archivos que tocó. Si llama a la revisión otra vez sin haber cambiado nada, recibe una línea y no se repite.
  - **Tus propios estándares.** En Ajustes › Herramientas de IA › HDP, la biblioteca permite ver, editar y restaurar cualquier estándar, y crear los de tu equipo. En cada repositorio puedes apagar los que no quieras, ver la estructura que la IA recibe y configurar los checks.

### ⚠️ Importante

- **HDP deja de tener tareas, presupuesto de tokens, admisión de dependencias, mapa de sistema, contratos y conjuntos de cambios.** Ya no aparece «Subir presupuesto» ni «tarea sin verificar», y un turno nunca se detiene por presupuesto. De HDP se quedan los estándares y la verificación con checks reales: los checks que apruebes (lint, tipos, tests) corren solos, en una copia aislada, después de cada turno que cambia archivos. Si encuentran algo, o si quedó un archivo fuera de la estructura, una tarjeta encima del chat lo muestra, se puede descartar, y la IA lo recibe una sola vez en su siguiente turno.

### 🚀 Mejorado

- **HDP: el perfil de calidad ya no se guarda en el repositorio.** «Escribir la propuesta» lo guarda en CodeFlow, para ese repositorio, y nunca aparece en Cambios ni llega a un commit o a un push. Los worktrees de los equipos usan el mismo perfil. Si un repositorio ya trae su propio `.harness/quality.yaml`, se sigue usando ese, y la tarjeta dice de dónde se lee.

### 🐛 Corregido

- **Diseño: el color de un campo de texto pinta el campo.** En un campo con etiqueta, el relleno, el borde, el radio, el padding y el color del texto ahora se aplican al campo, no al bloque completo de etiqueta y campo. La posición, el tamaño y la tipografía de la etiqueta siguen en el bloque. El código React exportado hace lo mismo: el campo tiene su propia clase.
- **Diseño: «Convertir en componente» deja el componente donde estaba.** El componente se dibujaba corrido de su lugar, con la selección vacía en el sitio original, y en la sección «Componentes» quedaba fuera de su tarjeta. Esto pasaba con todos los tipos de nodo. Ahora el componente no guarda la posición del nodo: esa posición queda solo en la instancia. Los diseños que ya tenían componentes así también se ven y se exportan bien.
- **Respaldos: incluyen los diseños y los checks aprobados de HDP.** Al restaurar un respaldo se perdían los documentos de Diseño, sus propuestas y las aprobaciones de checks de cada repositorio. Los diseños viajan con el interruptor «Diagramas», y las aprobaciones viajan con la configuración.

## 2.9.25

### ✨ Nuevo

- **Redis en Azure con Microsoft Entra ID.** Las conexiones a Azure Cache for Redis y Azure Managed Redis ahora pueden iniciar sesión como Azure SQL y PostgreSQL: con tu sesión de Azure CLI (`az login`), sin guardar ninguna clave, o con un service principal. Sirve para las cachés que tienen desactivadas las claves de acceso. El usuario se toma del token, el token se renueva solo antes de vencer y la sesión sigue abierta más allá de la hora. La conexión siempre va cifrada. Si Redis rechaza el token, el mensaje te dice que revises la política de acceso a datos de la caché en Azure.
- **Más bases de datos de Azure con Microsoft Entra ID.** Azure Database for MySQL y Azure DocumentDB (Cosmos DB for MongoDB vCore) ahora también inician sesión con tu sesión de Azure CLI o con un service principal, sin claves guardadas. En MySQL el usuario es tu cuenta de Entra (o el que escribas). En DocumentDB la identidad se toma del token y el driver lo renueva cuando vence. Siempre por TLS.
- **Azure Storage en Remoto: tenant y service principal.** Las cuentas de Azure Storage que usan Microsoft Entra ID permiten indicar el tenant, útil si tu cuenta está en varios, y pueden iniciar sesión como aplicación (service principal), con el secreto en el llavero del sistema.
- **El chat puede crear conexiones de base de datos.** Pídele «crea la conexión a este Redis» o «agrega la base de datos de QA» y la arma con lo que ya sabe: servidor, puerto, base de datos, usuario, cifrado, ambiente y carpeta. Antes de guardarla te muestra la configuración exacta y espera tu aprobación, también en modo «Completo». También puede crear conexiones a Redis en Azure con Microsoft Entra ID. La contraseña nunca pasa por el chat: después la escribes tú en la conexión y queda en el llavero del sistema. Las conexiones de producción quedan en solo lectura salvo que digas otra cosa, y la nueva conexión aparece en la lista sin recargar.
- **HDP integrado en CodeFlow (opcional).** Una forma gobernada de que los agentes cambien código. Se activa en Ajustes › Herramientas de IA › HDP, para todo un workspace o por repositorio; el ajuste del repositorio manda. Con HDP apagado nada cambia. Con HDP activo:
  - **Perfil de calidad aprobado por una persona.** CodeFlow propone los checks del repositorio (pruebas, lint, tipos) en `.harness/quality.yaml` y tú lo apruebas. La aprobación queda ligada a ese archivo exacto: si alguien lo edita, hay que aprobarlo de nuevo.
  - **Un veredicto que sale de checks reales.** El chat abre una tarea al empezar un cambio y al final la verifica. Los checks corren sobre una copia exacta de los archivos, aislados y sin red. El resultado (PASSED, FAILED o ERROR) queda guardado como evidencia, y deja de estar vigente apenas cambia un archivo. Una tarjeta encima del cuadro del chat avisa si la tarea quedó sin verificar y permite verificarla con un botón.
  - **Las pruebas de aceptación no se tocan.** Una escritura en un archivo protegido por la tarea, o fuera de las rutas que puede cambiar, se rechaza antes de hacerse, también en modo «Completo».
  - **Admisión de dependencias.** Antes de instalar un paquete (npm, pnpm, yarn, bun, cargo, pip, uv, poetry) se revisa que exista, que no sea un nombre parecido a uno popular, su antigüedad, su licencia y sus vulnerabilidades conocidas. Si no hay evidencia suficiente, no se instala.
  - **Presupuesto por tarea.** Cada tarea se clasifica por complejidad, alcance y riesgo, y recibe un presupuesto de tokens. Cada turno reserva su parte antes de empezar. Con Claude, el turno se detiene en el momento en que se agota el presupuesto, no al terminar; con los demás motores, al terminar el turno. Un turno que falla sin informar su consumo queda «sin confirmar» hasta que lo liberes. Con el presupuesto agotado, el chat lo dice encima del cuadro de texto y te deja subirlo ahí mismo.
  - **Verificación aunque el agente la olvide.** Si un turno termina con archivos cambiados y sin verificar, CodeFlow corre los checks por su cuenta, sin gastar tokens, y en el turno siguiente le dice al agente qué falló. Los agentes que corren en las terminales de CodeFlow reciben un recordatorio al terminar si dejaron la tarea sin verificar.
  - **También en terminales y otros motores.** La protección de archivos y la admisión de dependencias también se aplican a los agentes que corren en las terminales de CodeFlow y a los chats con Antigravity, Grok y OpenCode. Con Codex, que no pide permisos antes de escribir, el cambio queda marcado como fallido en la verificación.
  - **Equipos.** Un ítem de trabajo solo se da por terminado si pasa los checks aprobados del repositorio, y la definición de terminado siempre bloquea. Si el equipo corre sus checks en contenedores, los de HDP también; si el contenedor no puede correr, el equipo se detiene y te pregunta, sin culpar al miembro.
  - **Sistema.** Muestra cómo se relacionan los repositorios del workspace (paquetes, contratos declarados, llamadas a APIs), el orden en que conviene cambiarlos y las versiones guardadas de cada contrato OpenAPI.

  Aprobar, activar, subir presupuestos y entregar son decisiones tuyas: ningún agente puede hacerlas. Los archivos del repositorio son los mismos que usa HDP por su cuenta, así que un equipo puede seguir usando HDP sin CodeFlow. Si el repositorio ya trae el servidor de HDP, CodeFlow lo apaga en sus chats mientras HDP esté activo aquí, para que el agente no vea las herramientas dos veces.
- **Diseño (beta): una app de UX/UI con IA.** Una nueva app en la barra lateral (⌘⌥Z) para diseñar pantallas, flujos y un design system. Lo que dibujas es layout real (flex, grid y tokens), así que el lienzo, el prototipo, la revisión de accesibilidad y el código exportado muestran lo mismo.
  - **Generar con IA, con tus modelos.** Describe una pantalla, un flujo o un cambio a lo seleccionado. Funciona con cualquier motor que uses en CodeFlow, y el modelo se elige en Ajustes › Tareas de IA › Diseño. Puedes adjuntar una captura o un boceto como referencia. Lo que propone la IA llega como una lista de cambios: lo ves en el lienzo antes de decidir y aceptas todo, una parte o nada.
  - **Editor como Figma.**
    - **Dibujar:** herramientas para seleccionar (V), frame (F), rectángulo (R), elipse (O) y texto (T), más botón, campo, imagen e ícono. Arrastras en la pantalla para dibujar, o haces clic para el tamaño por defecto.
    - **Dónde queda:** lo que dibujas queda donde lo pusiste. Dentro de un frame con auto layout, se suma a su flujo.
    - **Mover:** arrastra un elemento para moverlo, con ⇧ para un solo eje, o usa las flechas (⇧ para 10 px). Sobre otro elemento se reordena, con una línea que muestra dónde queda. Si lo sueltas sobre el fondo, queda libre ahí. Un elemento libre que sueltas dentro de otro frame pasa a ese frame en el mismo lugar, o se suma a su flujo si tiene auto layout.
    - **Seleccionar varios:** arrastra sobre el fondo para seleccionar con un recuadro (⇧ suma a la selección) y mueve todo lo seleccionado de una vez. La vista se desplaza con la rueda o el trackpad, con espacio + arrastrar o con el botón del medio.
    - **Guías magnéticas:** al mover o cambiar el tamaño, el elemento se alinea con los bordes y centros de los demás y del frame, con guías rosadas a la vista. Con ⌘ lo pones libre, sin guías.
    - **Cambiar el tamaño:** con 8 manijas, con la medida a la vista y ⇧ para mantener la proporción.
    - **Texto:** doble clic (o Enter) en un texto o en la etiqueta de un botón para editarlo en el lienzo.
    - **Clic derecho:** en el lienzo y en la lista de capas, un menú con copiar, cortar, pegar, duplicar, el orden de las capas (al frente, adelante, atrás, al fondo), agrupar en un frame y sacar del frame, seleccionar el frame que lo contiene o su contenido, renombrar, convertir en componente y borrar. Sobre el fondo de una pantalla o sobre su nombre en la lista: pegar, seleccionar todo, renombrar, duplicar y borrar la pantalla. También con teclas: ⌘C, ⌘X, ⌘V, ⌘D, ⌘A, ⌘] y ⌘[ (con ⇧, al frente o al fondo), ⌥⌘G para agrupar y ⇧⌘G para sacar del frame. Un clic en el fondo blanco de la pantalla quita la selección.
    - **Inspector:** posición X/Y con «en el flujo» o «libre», auto layout y alineación con botones, colores con selector, y números que se cambian arrastrando su etiqueta o con ↑/↓. Un valor que viene de un token se muestra con su nombre y lo que vale (por ejemplo «md 16px»), y se edita con un clic.
    - **El fondo de una pantalla la cubre entera,** en el lienzo, en el prototipo y en el código exportado.
    - **Responsive y deshacer:** para el responsive, editas en otro ancho y eso queda como una variación de esa pantalla. Todo se deshace.
  - **Imágenes con IA.** En una imagen, «Generar con IA» la dibuja con el modelo de imágenes de OpenAI o de Google Gemini, usando tu propia clave de API (queda en el almacén de secretos, nunca en el diseño). La imagen se achica antes de guardarse en el diseño, y al exportar sale como archivo aparte que el componente importa.
  - **Design system.** Tokens de color, tipografía, espaciado, radios y sombras, con modo claro y oscuro. Se pueden extraer de un repositorio, desde sus variables CSS, el tema de Tailwind o su config. Incluye componentes con variantes e instancias que se actualizan al cambiar el original.
  - **Flujos UX y prototipo.** Un mapa del flujo con las pantallas y sus pasos, una vista de wireframe y un prototipo navegable con clics. El prototipo también se abre en una ventana aparte, que se actualiza sola mientras sigues diseñando.
  - **Accesibilidad y crítica UX.** Una revisión sin IA de contraste, tamaño de los objetivos táctiles, tamaño de texto, campos sin etiqueta e imágenes sin texto alternativo. Además, una crítica UX con IA cuyos arreglos también llegan como propuesta.
  - **Importar desde Figma.** Pega el enlace de un archivo o de un frame y llega como una página nueva, con auto layout, textos, rellenos, componentes y estilos de color. Pide un token personal de Figma, que queda en el almacén de secretos.
  - **Llevarlo a un proyecto.** Tienes tres formas:
    - «Implementar» manda el diseño al chat del repositorio, que lo construye con los componentes y estilos propios del repositorio.
    - «Exportar código» genera React con CSS Modules o Tailwind (según el repositorio) y tokens en CSS. Antes de escribir los archivos en la carpeta que elijas, puedes ver cada uno.
    - «Adjuntar al repo» guarda el diseño como archivo del repositorio, y los cambios de un lado siguen al otro.

    Nada se commitea.
  - **Los chats también diseñan.** Los chats de repositorios y workspaces pueden listar, leer y exportar los diseños, y proponer cambios que llegan a la app para que los revises. Nunca se aplican solos. Escribe `@diseño:` en el chat para citar un diseño: viaja con la pregunta, así que «implementa @diseño:Login» funciona de inmediato.

### 🚀 Mejorado

- **Un chat nuevo se puede pasar a una ventana antes de preguntar nada.** En el chat de repositorios y en el de workspaces ya no aparece «Pregunta algo en este chat antes de pasarlo a una ventana». Puedes arrastrar la pestaña fuera de la ventana o usar «Abrir en una isla» apenas lo abres, y se llevan el borrador, el modelo, el nivel de razonamiento, el modo plan y los permisos. Si escribes ahí y luego cierras la ventana, la conversación vuelve completa a su pestaña.

## 2.9.24

### ✨ Nuevo

- **El asistente usa el Navegador de CodeFlow como lo usarías tú.** Ya no solo abre una página y lee su texto. En la pestaña que tienes abierta, con tu sesión iniciada, ahora puede ver qué controles hay, hacer clic, escribir en campos (también en formularios de React), elegir opciones, pulsar teclas, desplazarse y medir cuánto se desplaza la página o un panel interno, esperar a que algo aparezca, tomar capturas y ejecutar JavaScript. Lo ves trabajar: la pestaña pasa al frente, el elemento que toca se resalta un instante y la barra dice qué hizo. Para actuar necesita un turno que pueda hacer cambios; en modo plan o restringido solo mira.
- **El chat trabaja en el Navegador como un desarrollador con DevTools.** Además de lo anterior, el chat de repositorios y workspaces ahora puede:
  - abrir, cambiar y cerrar pestañas;
  - hacer clic derecho, doble clic o clic en un punto exacto (un canvas, un mapa), pasar el puntero por encima y arrastrar (listas ordenables, tableros, deslizadores);
  - subir archivos del repositorio a un formulario o soltarlos en una zona de carga;
  - inspeccionar un elemento: su caja, estilos calculados, atributos, qué lo tapa y su HTML;
  - leer y cambiar cookies (también las HttpOnly), localStorage, sessionStorage, IndexedDB, Cache Storage y service workers;
  - simular respuestas de la API, hacerlas fallar o retrasarlas para probar estados de error, listas vacías o redes lentas;
  - ver la página con tamaño de teléfono, tablet o escritorio. La barra muestra el tamaño y con un clic vuelve a ocupar la ventana;
  - medir el rendimiento: tiempos de carga, LCP, CLS, tareas largas, cuadros por segundo y los recursos más lentos;
  - decidir qué responder a los avisos (alert, confirm, prompt). Mientras actúa, los acepta solo para que la página no se quede detenida;
  - esperar a que algo desaparezca, a que cambie la dirección o a que la red quede quieta;
  - capturar la página completa o un solo elemento.

  Los valores que parecen credenciales le llegan ocultos. No sube archivos de fuera del repositorio ni secretos (.env, llaves). En modo plan o restringido solo puede mirar.
- **Red y consola en el Navegador.** Un botón nuevo abre bajo la página la lista de peticiones (estado, método, tipo, tamaño y tiempo) y la consola (mensajes, errores con su traza, promesas rechazadas, archivos que no cargaron). Puedes filtrar y abrir cada llamada para ver sus cabeceras y cuerpos. El registro se mantiene al cambiar de página. El asistente lee lo mismo, con las credenciales ocultas.
- **Inspeccionar.** Un botón (o ⌥⌘I) abre el inspector del sistema para la página, con elementos, consola, red y fuentes, como en Chrome. También aparece en el clic derecho de la página.

### 🐛 Corregido

- **Cerrar o devolver una ventana ya no cierra la app entera en macOS.** Si la página tenía un desplazamiento pendiente (una tabla que seguía deslizándose, un clic que movió algo), cerrar la ventana podía hacer caer toda la app. Afectaba a islas, chats y editores flotantes, Codi y las pestañas del navegador. Ahora la ventana desaparece al instante y se libera un momento después.
- **Un archivo que cambia mientras se calculan los cambios ya no cierra la app.** Si un agente, un build o un formateador reescribía un archivo justo cuando la app calculaba su diff, la app podía caerse. Ahora ese cálculo falla sin más y la siguiente actualización lee el archivo como quedó.
- **El panel de notificaciones tiene un tamaño razonable.** Antes ocupaba todo el alto de la ventana. Ahora muestra unas seis notificaciones y el resto se desplaza.
- **Los menús contextuales largos ya no se salen por abajo de la ventana.** En una ventana baja, el menú de un repositorio dejaba sus últimas opciones fuera de alcance. Ahora nunca es más alto que la ventana y se desplaza.

### 🚀 Mejorado

- **«Copiar diagnóstico» incluye los últimos cierres inesperados.** Junto al registro van los informes de fallo que macOS guardó en las últimas dos semanas, resumidos: qué falló y dónde. Y al abrir la app después de un cierre inesperado, el registro anota qué pasó, o que macOS no guardó informe (salida forzada, cuelgue o corte de energía).

## 2.9.23

### 🚀 Mejorado

- **Sabes cuándo el modelo tomó tu mensaje.** Los mensajes que escribes mientras responde llevan ticks, como en una app de mensajería: uno mientras esperan en la cola y dos cuando ya se entregaron al turno en curso. Cuando el modelo lo lee, el mensaje pasa bajo tu pregunta con dos ticks de color y «Visto».

- **Bajo cada respuesta, solo lo que cambió a la vista.** Ya no aparecen las filas «Archivos» y «Consultó». Los archivos modificados siguen en la tarjeta de cambios, y todo lo demás se junta en el desplegable de fuentes de la línea del modelo: el contexto que le dio la app, los archivos que leyó y lo que consultó (notas, referencias, web, comandos…). La cifra suma todo, y cada grupo conserva su detalle.

### 🐛 Corregido

- **Sacar una app a una isla ya no borra lo que tenías en pantalla.** En el cliente de API, la respuesta de la petición que acabas de hacer sigue ahí al abrirlo en ventana flotante, junto con los ejemplos abiertos, el panel en que estabas, los mensajes de WebSocket/MQTT, el esquema de GraphQL y la consola. En el cliente de bases de datos pasa lo mismo con los resultados, los planes, la conversación con el asistente y las ediciones sin guardar de cada pestaña. Al devolver la isla, todo eso vuelve también a la ventana principal. Lo que estaba en curso en ese momento (un envío, una consulta, una conexión abierta) no se traslada: hay que repetirlo o reconectar.
- **Las imágenes de un mensaje añadido mientras respondía se ven.** Al pasar el mouse por una captura adjunta a ese mensaje aparece la imagen, como en una pregunta normal, en vez de la ruta del archivo.
- **«Escribiendo», «Pensando» y los demás estados vuelven a tener su brillo animado.** Después de cambiar de un estado a otro, la palabra quedaba fija en vez de recorrerla el degradado.

## 2.9.22

### ✨ Nuevo

- **El chat enciende Docker.** Si le pides «enciende Docker y levanta X», o si para algo que le pediste necesita el motor y lo encuentra apagado, el chat del repositorio o del workspace lo enciende. Funciona con Docker Desktop, OrbStack, Colima, una máquina de Podman o Rancher Desktop, igual que «Iniciar» en Contenedores. Después espera a que responda y sigue con lo pedido. Solo en turnos que pueden actuar: en modo plan no lo hace. Un motor que ocultaste a la IA en Contenedores no se enciende.

### 🚀 Mejorado

- **Abrir una terminal nueva ya no se traba cuando hay agentes trabajando en otras.** Las terminales que no estás mirando reciben lo que imprime su programa en lotes, unas veces por segundo, en vez de procesar cada redibujo de un agente al instante. Así no compiten con el clic. Al volver a una de ellas aparece al día, y el aviso de «comando largo terminado» sigue llegando. La terminal nueva se muestra de inmediato y su dibujo acelerado por GPU se prepara justo después.
- **Un chat nuevo de un clic.** En la Bandeja, el botón «Nuevo chat» abre directamente un chat donde estás mirando: el repositorio abierto en «Este repo» o todo el workspace en «Workspace». La flecha de al lado tiene el resto de las opciones. En el menú «+», «Nuevo chat en (repositorio)» y «Nuevo chat del workspace» quedan arriba y a un clic; los demás repositorios están en «Chat en otro repositorio…».

### 🐛 Corregido

- **«Compartir con espacios de trabajo…» funciona en una isla.** En una app abierta en ventana flotante (cliente de API, notas, bases de datos), la opción no abría nada. Ahora muestra el selector igual que en la ventana principal.
- **Los enlaces a Ajustes funcionan desde una isla.** «Compartir esta colección» y los demás accesos a Ajustes desde una ventana flotante traen al frente la ventana principal y abren ahí la sección correspondiente.

## 2.9.21

### 🚀 Mejorado

- **La cola dice cuándo el modelo va a leer tu mensaje.** Junto a «En cola» aparece «lo lee en su próximo paso, o sale al terminar» cuando el mensaje se le ofreció al turno en curso, en vez de explicarlo solo al pasar el mouse. Claude lee un mensaje solo cuando vuelve una herramienta: si ya está escribiendo la respuesta final, el mensaje sale apenas termine.

### 🐛 Corregido

- **Las preguntas de una respuesta se pueden contestar después de compactar.** Cuando una respuesta terminaba con preguntas y la conversación se compactaba justo después (sola, al pasar el límite, o con `/compact`), las opciones quedaban apagadas y no había cómo responder. Ahora la compactación no cuenta como un mensaje nuevo: la tarjeta sigue activa hasta que respondas o escribas otra cosa.
- **Ya no aparece un «Subagente · Falló» que no existía.** Al retomar una conversación de Claude cuyo turno anterior se detuvo con un comando corriendo en segundo plano, el aviso de que ese comando quedó sin terminar se mostraba como un subagente fallido del turno nuevo, sin nombre. Ahora no se dibuja, y si aparece en el registro se lee como un comando en segundo plano.

## 2.9.20

### ✨ Nuevo

- **El modelo puede leer lo que escribes mientras trabaja.** En el chat del repositorio, en el del espacio de trabajo y en la app de chat, un mensaje que mandas mientras el modelo responde se encola como siempre, pero ahora también se le ofrece al turno en curso: con Claude, Codex y Antigravity el modelo lo lee al terminar su paso actual y lo tiene en cuenta en esa misma respuesta, sin esperar a que termine.
  - Los mensajes ofrecidos llevan un rayo en la cola; los que el modelo leyó pasan a tu pregunta como «Añadido mientras respondía», también en el teléfono y al exportar la conversación.
  - Pueden llevar archivos adjuntos y una skill, como cualquier mensaje. Los comandos (`/compact`, `/clear`) siguen esperando a que termine el turno.
  - Si el modelo termina antes de dar otro paso, el mensaje sale como el siguiente, igual que antes. Con Claude, un mensaje que llega justo cuando termina se responde a continuación en la misma respuesta.
  - Quitar o editar un mensaje ofrecido lo retira del turno si el modelo todavía no lo recibió.
  - Con OpenCode y los demás proveedores la cola funciona como siempre.

### 🚀 Mejorado

- **Codex en el chat escribe la respuesta mientras la genera** y muestra cuánto contexto ocupa la conversación, en vez de aparecer entera al final.
- **Los nombres largos del explorador ya no se montan sobre la M o la U.** Un nombre que no cabe se corta con «…» (el nombre completo aparece al pasar el mouse) y la letra del estado de git queda siempre visible a la derecha, en vez de que el explorador se desplace hacia el lado y la letra flote encima del texto.
- **Al seleccionar texto en el chat del panel ya no aparecen «Explicar», «Mejorar» y «Acortar».** Quedan «Responder esto» y «Enviar a un subchat»; la app de chat mantiene las cinco acciones.

### 🐛 Corregido

- **Codex vuelve a recordar la conversación entre mensajes.** Con las versiones recientes de Codex cada mensaje del chat empezaba una sesión nueva, sin lo que se había hablado antes.
- **La revisión de un turno ya no dice «su punto de restauración se descartó» cuando el turno borró una carpeta entera.** Bastaba con que uno de los archivos del turno estuviera en una carpeta eliminada para que se ocultaran todos los demás. Ahora ese archivo aparece como eliminado y los otros se revisan normalmente; si un archivo no se puede leer, el error queda en su fila.
- **«Deshacer todo» y «Descartar» devuelven los archivos de una carpeta que el turno eliminó,** creando la carpeta de nuevo. Antes fallaban con un error y no restauraban nada.

## 2.9.19

### 🚀 Mejorado

- **OpenCode: «solo lectura» ahora es una garantía, no un pedido.** El líder de un equipo, un revisor, una investigación o el modo plan del chat corren en OpenCode con un agente propio de CodeFlow que no tiene herramientas para escribir. Antes, con la configuración que OpenCode trae de fábrica, un turno de solo lectura podía crear o borrar archivos sin que nadie se lo impidiera.
- **Un comando rechazado ya no tumba el turno en OpenCode.** Si en un turno de solo lectura el modelo intenta algo que cambia el proyecto (`rm`, `git commit`, redirigir a un archivo…), recibe «permiso denegado» y sigue trabajando con lo que sí puede hacer, en vez de que el turno entero termine en error y gaste un intento del agente.
- **Límites del plan OpenCode Go con OpenCode 2.x.** El panel de límites y los anillos de la barra lateral vuelven a mostrar la ventana de 5 horas, la semanal y la mensual de OpenCode Go. Con OpenCode 2 aparecía «Este plan no publica límites» aunque la cuenta tuviera Go, porque esa versión guarda la sesión en otro lugar; ahora CodeFlow le pregunta los límites al propio OpenCode. También vale para el tope de sesión por corrida de los equipos.
- **El chat llega a Azure DevOps aunque los repositorios del espacio de trabajo no estén ahí.** Con una organización conectada en Ajustes, el chat puede consultar sus repositorios, ramas, archivos, pull requests y Boards desde cualquier espacio de trabajo; antes solo veía esa herramienta si algún repositorio del espacio era de Azure DevOps, y respondía que no tenía acceso. Si no se nombra la organización, usa la conectada.
- **Wikis de Azure DevOps en el chat.** El chat puede listar las wikis de un proyecto y leer una página con sus subpáginas.
- **El chat puede crear y cambiar cosas en Azure DevOps.** Crear un work item (con su padre, responsable, criterios y etiquetas), cambiarle el estado, el responsable o la descripción, comentarlo; escribir una página de wiki; abrir un pull request (como borrador, salvo que se pida otra cosa) o comentarlo. Con permisos «Restringido», CodeFlow muestra qué va a crear o cambiar y espera tu aprobación, una vez por tipo de cambio si eliges «siempre»; con «Completo» lo hace directamente. En modo plan y en turnos de solo lectura no está disponible. Una página de wiki que ya existe no se reemplaza si el modelo no lo pide expresamente.
- **El registro de un turno de OpenCode muestra qué leyó y qué ejecutó.** Cada paso aparece con su archivo o su comando, en vez de «read» o «shell» repetido.

### 🐛 Corregido

- **OpenCode (Zen y Go) ya no se detiene como «en un bucle» al leer varios archivos o ejecutar varios comandos.** Los agentes y el chat del repositorio con OpenCode cortaban el turno con «repetía la misma llamada (Read read)» aunque cada lectura fuera de un archivo distinto; lo mismo pasaba con seis comandos seguidos, aunque fueran diferentes.
- **En una fase de plan o de revisión, OpenCode puede mirar el proyecto.** Comandos que solo consultan (`ls`, `git status`, `git branch`, `git log`, `git diff`, `cat`, `grep`…) ya no se rechazan, tampoco encadenados, en un bucle sobre archivos o descartando errores con `2>/dev/null`; cualquier cosa que escriba o cambie algo sigue bloqueada en un turno de solo lectura.
- **El trabajo de un agente que hizo su propio commit ya no se pierde.** Si un miembro del equipo commiteaba sus cambios por su cuenta, CodeFlow lo contaba como «terminó sin cambiar ningún archivo», no lo integraba y la corrida terminaba atascada. Ahora ese commit es su entrega: se revisa y se integra como cualquier otra.

## 2.9.18

### 🚀 Mejorado

- **Ordenar las pestañas de Database.** Las pestañas de tablas, consolas y diagramas se pueden arrastrar para cambiarlas de orden, igual que las del editor. El orden se mantiene al reiniciar la app.
- **Compartir con algunos espacios de trabajo, no solo con todos.** Las libretas de notas, las colecciones del cliente de API, las conexiones y grupos de Database y los flujos tienen en su menú «Compartir con espacios de trabajo…»; las variables y credenciales de la bóveda de flujos, en el botón de personas de cada una. Se eligen los espacios que lo ven, o «Todos», que incluye los que crees después. Lo compartido así se marca con un ícono de personas en vez del globo.
  - **Lo que se crea dentro hereda la elección:** una sub-libreta, una nota o una conexión creada dentro de un grupo compartido llega a los mismos espacios.
  - **Si se elimina el espacio donde vive,** pasa a otro de los espacios con que estaba compartido.
  - **Codi encuentra las notas compartidas** desde cada espacio con que se compartieron, no solo desde el de origen.
  - **Un flujo compartido** se puede usar desde esos espacios como subflujo o herramienta, en el chat y con sus disparadores; un flujo de esos espacios también puede usar una credencial o variable compartida con ellos.
- **Elegir a mano dónde está una herramienta.** En Ajustes › Instalaciones, una herramienta que CodeFlow no encuentra (Python, Docker, Node, un CLI de IA…) tiene «Elegir ubicación…»: se elige el archivo del programa y toda la app lo usa desde ese momento, aunque el archivo tenga otro nombre (por ejemplo `python3.12`). Se puede olvidar para que vuelva a buscarlo solo.
- **Leer un ticket de «Entrada» antes de tomarlo.** En el tablero de Agentes, un clic en un ticket de Azure DevOps, Jira u otro tablero abre su contenido: descripción, criterios de aceptación, comentarios, estado, sprint y a quién está asignado, con botones para abrirlo en el tablero original o pasarlo a Pendientes. Al tomarlo, la tarjeta trae la descripción y los criterios (antes llegaba solo el título), así que también los agentes los ven.
- **Agentes, más ordenado.** Sin funciones nuevas: lo que ya había, puesto en su sitio.
  - **Tablero:** las columnas se reparten el ancho de la ventana (antes «Hecho» quedaba cortada y había que desplazarse hacia el lado), y la «Entrada» se puede plegar a una franja con su contador para dejarle el espacio a las columnas.
  - **En vivo:** las corridas se agrupan en «Te esperan», «En marcha» y «Terminadas» en vez de una sola rejilla mezclada, y cada tarjeta dice hace cuánto se movió, su avance, sus turnos y quiénes trabajan. Dentro de una corrida, el botón para volver está en el encabezado (una barra menos), los controles que cambian su rumbo (Pausar, Cancelar) quedan separados de los demás, y el cuadro para escribir al equipo tiene todo el ancho en vez de un campo donde no cabía ni el texto de ayuda.
  - **Rutinas:** agrupadas en «Activas», «Apagadas» y «Solo a mano», con las que fallaron primero, y cada una con el ícono de lo que la dispara (horario, pull request, pipeline).
  - **Taller:** la pestaña «Todo el trabajo» se llama «Tareas y flujos», porque las corridas de equipo no están ahí sino en «En vivo»; cada fila dice de qué tipo es y hace cuánto se movió.
  - **En todas:** la barra de búsqueda y filtros mide lo mismo en cada espacio (la página saltaba unos píxeles al cambiar), y la franja de agentes de abajo solo dice «arrástralos a una tarjeta» en el Tablero.
- **El diagnóstico registra todos los errores.** Hasta ahora al log solo llegaban los fallos inesperados; los errores que la app sí mostraba («no se pudo descargar», «falló el comando») no dejaban rastro. Ahora queda escrito cada aviso de error, cada comando que falla (con su nombre, nunca con sus datos) y cada error interno, sin contraseñas ni tokens. En Ajustes › General › «Acerca de y diagnóstico» hay una lista de **Errores recientes** con hora, para leerlos o copiar uno solo, y «Copiar diagnóstico» incluye los últimos 100 errores y avisos de todo el log, no solo sus últimas líneas.
  - La lista ya no se llena con el aviso inofensivo del navegador «ResizeObserver loop…», que era casi la mitad de los «errores» de un log real.
- **El respaldo automático ya no vuelve a comprimir lo que no cambió.** Con las carpetas de los repositorios incluidas, cada respaldo (cada media hora y al cerrar) empaquetaba y comprimía todos los repositorios de nuevo, cambiaran o no: minutos de trabajo cada vez, y el respaldo al cerrar nunca alcanzaba a terminar en sus 10 segundos. Ahora:
  - Cada repositorio comprimido se recuerda y se reutiliza mientras su carpeta siga igual; solo se vuelve a comprimir el que cambió.
  - Si no cambió nada, el respaldo lo sabe mirando las carpetas, sin leer ni comprimir archivos, y termina ahí.
  - La lectura de la base de datos se hace con una conexión aparte: el resto de la app ya no queda esperando un cuarto de segundo cada media hora.
  - El log dice cuánto tardó cada respaldo y en qué (leer, comprimir, sellar, escribir), y si el de cierre no alcanza, en qué paso iba.
  - Los repositorios comprimidos se guardan en la carpeta de caché de la app, así que ocupan disco (más o menos lo que pesa el respaldo).
- **Los modelos de OpenCode dicen quién los cobra.** OpenCode ofrece los mismos modelos por dos vías: «opencode-go/…» es la suscripción Go y «opencode/…» es Zen, que se paga por uso. En la lista se veían como el mismo modelo repetido. Ahora cada uno dice «Go (suscripción)», «Zen (pago por uso)», «Zen (gratis)» o el proveedor que conectaste, y la lista los agrupa: primero Go, luego Zen, luego los demás.
- **Los agentes ven el tablero y mueven tarjetas.** Los agentes (en un equipo, en el chat de un repositorio o del espacio de trabajo, y el modelo local de la app) pueden ver el tablero de Agentes: las tarjetas por columna, a quién están asignadas, el trabajo que salió de cada una y, al abrir una, su descripción, criterios y subtareas. Si su turno puede actuar, también pueden moverlas de columna (lista, en curso, revisión, hecha), y el tablero se actualiza solo. Crear, editar y borrar tarjetas sigue siendo tuyo. En una llamada con el equipo, los agentes conocen las tarjetas abiertas y pueden pedir moverlas.
- **Recorrer colecciones y carpetas en el cliente de API.** Al hacer clic en una colección o carpeta, su configuración se abre en una pestaña de vista previa (en cursiva) que se reemplaza con la siguiente que abras, así recorrer el árbol ya no deja una pestaña por carpeta. La pestaña queda fija si la editas, si le haces doble clic o si la abres desde «Configuración» en el menú «…».
- **Elegir cómo se revisa un pull request antes de empezar.** Al revisar desde un enlace, el diálogo ahora deja elegir la profundidad, el proveedor y el modelo, y el esfuerzo, también al revisar sin clonar o al clonar y revisar. El esfuerzo también se puede elegir junto al botón de revisar en el panel del PR; si no eliges uno, se usa el de la profundidad en Ajustes › Revisión.

### 🐛 Corregido

- **Sin scroll horizontal en las columnas del tablero.** La columna «Entrada» (y las demás) se podía desplazar hacia los lados y cortaba las tarjetas por la izquierda. Ahora un título largo o sin espacios se parte en varias líneas, y un tipo de ticket largo se recorta con «…».
- **«Insufficient balance» en OpenCode con el plan Go casi sin usar.** Un agente configurado con un modelo «opencode/…» (Zen, pago por uso) fallaba en cada pedido aunque la cuenta tuviera Go, y el error se leía como cuota agotada. Ahora el error dice qué modelo se pidió y que la suscripción solo cubre los «opencode-go/…», y el acta de una llamada ya no muestra el texto interno «QUOTA_EXCEEDED::».
- **OpenCode 2.x: fallaban las llamadas que no van por ACP.** La versión 2 cambió los parámetros de `opencode run` (ya no existen `--dir` ni `--dangerously-skip-permissions`), así que esas llamadas —las de salida estructurada— devolvían el texto de ayuda del programa como error. CodeFlow usa ahora los parámetros de la versión instalada.
- **El menú «Modelo para el chat» quedaba flotando.** Al abrirlo por primera vez listaba todos los motores, luego quitaba los que no están instalados y el menú, más corto, se quedaba separado del botón. Ahora los motores se comprueban antes de abrirlo y el menú se recoloca si cambia de alto.
- **El log decía «CodeFlow 0.1.0» en todas las versiones.** La primera línea de cada sesión, y el nombre con que la app se identifica ante otros servicios, usaban una versión que nunca se actualizó. Ahora dicen la versión real.
- **Importar entornos en el cliente de API.** Al importar un archivo que solo trae entornos, como un entorno exportado desde Postman, la ventana mostraba «0 peticiones» y parecía que no se había importado nada. Ahora indica cuántos entornos y variables se crean, y el entorno importado queda seleccionado para usarlo de inmediato.
- **Importar carpetas en el cliente de API.** Elegir o arrastrar una carpeta solo funcionaba si era exactamente una colección de Bruno; ahora:
  - **Exportaciones:** una carpeta con archivos de Postman (colecciones y entornos, como los de la exportación masiva), Insomnia, OpenAPI o HAR se importa archivo por archivo. Los archivos que no son de una API se omiten y se indica cuántos fueron.
  - **Colecciones de Bruno dentro de la carpeta:** si están más abajo, por ejemplo en la carpeta `bruno/` de un repositorio, cada una se importa como su propia colección, con sus entornos. Antes quedaba como una carpeta dentro de otra colección y sus entornos se perdían.
  - **Subcarpetas sin permiso de lectura:** ya no hacen fallar la importación completa; se omiten.
- **Un equipo se pausaba solo diciendo «La detuviste».** Cuando un turno se cortaba sin que nadie lo detuviera, CodeFlow lo tomaba como si lo hubieras detenido tú y pausaba el equipo. Pasaba con OpenCode, que termina el turno por su cuenta tras negarle un permiso o con un error del modelo, y también con Claude. Ahora solo cuenta como detención la del botón Detener, abortar el equipo o cerrar la app; lo demás queda como un error con su motivo, el equipo sigue según sus reintentos y el registro de la app anota de dónde vino el corte. Además, «Último error» ya no muestra textos internos como `team.stopped`.
- **La llamada con el equipo pedía descargar un modelo y la descarga fallaba.** El modelo que escucha (Parakeet) fue reemplazado en su servidor y la verificación de la app rechazaba el archivo nuevo, después de bajar los casi 500 MB. Ahora se descarga bien; si un archivo vuelve a cambiar en el servidor, se avisa antes de descargarlo. Descargar un modelo de dictado desde Ajustes trae también el detector de voz, que la llamada necesita para escuchar.
- **El chat del equipo abría una ventana vacía** («Esta ventana no tiene nada que mostrar») en versiones anteriores de macOS, habituales en Mac con Intel. La dirección de la ventana llevaba caracteres que esas versiones no aceptan.
- **Mac con Intel: solo se ofrece lo que funciona ahí.** Instalar una voz que necesita Python fallaba con «This machine has no Python 3.10 or newer…»: CodeFlow ahora trae su propio Python también para Mac con Intel. Lo que necesita motores que ya no existen para Intel ya no aparece en esos equipos, en vez de ofrecerse y fallar: las voces naturales (Pocket TTS), la clonación de voz y el entrenamiento de modelos (Aprendizaje › Entrenamiento). El resto funciona igual: el modelo local, Piper, Kokoro, el dictado, las reuniones y Sonar.
- **Clonar una voz con XTTS no se instalaba bien.** Faltaba el motor (PyTorch) en la instalación, así que XTTS no funcionaba en ningún equipo; ahora se instala con él.
- **Modelos de OpenCode.** Si la lista de modelos de un CLI no se puede leer, Ajustes › Proveedores muestra por qué, en vez de mostrar unos ejemplos sin avisar, y la lista de OpenCode ignora avisos o colores que el CLI imprima junto a los modelos.
- **Líneas de JSON en el progreso de una revisión.** El panel de progreso de la revisión de un PR (y el registro de cualquier ejecución con Claude) mostraba a veces una línea enorme de JSON (`{"type":"system","subtype":"init",…}`): un evento demasiado largo que se cortaba y dejaba de poder leerse. Ahora se muestra lo que dice —el modelo, o el texto del agente— o se omite.
- **Avisos de actualización de los CLI de IA.** Algunas actualizaciones nunca se avisaban:
  - **OpenCode** publica dos líneas de versiones a la vez (1.x y 2.x) y CodeFlow comparaba una 2.x con la 1.x de npm; ahora busca la última de la misma línea que tienes instalada, y al actualizar instala esa versión exacta.
  - **Grok** se numera distinto en npm; ahora se le pregunta a Grok mismo si hay versión nueva.
  - **Antigravity (agy)** no publica en ningún lado cuál es su última versión, así que no se puede avisar; ahora Ajustes › Proveedores tiene «Actualizar Gemini», que lo actualiza con su propio comando y dice si ya estaba al día.
  - **Con la app abierta varios días**, la revisión solo ocurría al abrirla; ahora se repite mientras está abierta (como máximo cada 12 horas).
- **Codi y las preguntas sobre un repositorio.** Si preguntabas mientras la app procesaba el conocimiento en segundo plano, Codi podía responder «No pude empezar a revisar…» porque el índice tardaba demasiado. Ahora responde con lo que encuentra por palabras y deja la búsqueda por significado para cuando termine ese proceso.
- **Aviso «sin clon local» en la revisión de un PR.** Los nombres de repositorio largos de Azure DevOps se encimaban con el botón «Clonarlo para la revisión completa». Ahora el nombre pasa a la línea siguiente.
- **Contador de la Bandeja.** Podía mostrar «1» sin nada pendiente: un PR revisado desde un enlace quedaba guardado sin su enlace. Esas entradas se descartan, el contador cuenta lo mismo que muestra la lista y la revisión usa siempre el enlace con el que se encontró el PR.

## 2.9.17

### ✨ Nuevo

- **Instalaciones en Configuración › Aplicación.** Detecta qué herramientas tienes y permite instalar Git, los CLI de IA, Ollama, Azure CLI, Docker y otras dependencias. La lista se divide en seis submenús y puedes buscar en todos. Si una función necesita una herramienta, su aviso te lleva a la entrada correspondiente. La instalación de Git se trasladó desde Comportamiento Git.
- **Estado de las credenciales en Integraciones.** CodeFlow comprueba periódicamente si el proveedor sigue aceptando el token o la clave. Cuando conoce la fecha de vencimiento, te avisa desde tres días antes. Al vencer, la cuenta se marca como vencida y dejan de enviarse esos recordatorios. Si el proveedor rechaza la credencial, Integraciones lo muestra. Puedes registrar la fecha y hora en un calendario si el proveedor no la informa.
- **Grafo de datos en el editor.** Abre archivos CSV, JSON, XML y YAML como un grafo en toda el área del editor o al lado del código. Puedes plegar ramas, buscar claves o valores, inspeccionar nodos y ajustar el zoom mientras editas.

### 🚀 Mejorado

- **Ayudas al pasar el cursor.** Se quitaron los tooltips que repetían los nombres del menú de Integraciones y el que aparecía sobre los paneles plegados.

### 🐛 Corregido

- **Codi y la sección Instalaciones.** Ahora entiende «instalaciones» o «herramientas instaladas» para abrir esa sección de Configuración en español.
- **Conexiones del grafo de datos.** Las líneas entre nodos siguen visibles al alternar entre la vista de código y la vista de grafo.

## 2.9.15

### 🚀 Mejorado

- **Cliente de API.** La edición masiva muestra el formato y un ejemplo en parámetros, cabeceras y cuerpos de formulario. Los botones de las colecciones quedan más juntos y copiar un fragmento cambia el icono a un visto bueno sin mover el selector.
- **Apariencia y terminal.** Se retiró el ajuste de densidad de la interfaz. La terminal mantiene el fondo translúcido y mejora el contraste de los colores y el texto atenuado, incluido el de Claude Code y Codex.
- **Bandeja del asistente.** Los títulos de los chats se leen directamente en la lista. El botón de subchats conserva su ayuda para mostrar u ocultar conversaciones.

### 🐛 Corregido

- **Cuerpos JSON del cliente de API.** El editor valida las plantillas con variables como `{{contadores}}` y conserva los marcadores al formatear. Las variables nuevas definidas en el script previo se sustituyen antes de enviar el cuerpo.
- **Conocimiento del espacio de trabajo.** La carga empieza al entrar en Motores de IA, recupera los datos de la última consulta al volver al espacio y puede leer el índice mientras se actualiza. Si ocurre un error de carga, puedes reintentar desde el panel.
- **Explorador del editor.** Un clic marca una sola fila. Al cambiar o cerrar una pestaña, el Explorador despliega y marca el archivo activo. Si cierras la última, se limpia la selección. Las letras de estado de Git quedan visibles al desplazarte de lado y se muestran sin recuadro.
- **Ramas y espacios de trabajo.** Puedes elegir una rama haciendo clic en su fila completa. Se retiraron los tooltips que repetían el nombre de la rama. «Renombrar» abre el campo de edición desde el menú contextual del espacio de trabajo.

## 2.9.14

### ✨ Nuevo
- **Historial por versión.** En Ajustes › General › Novedades puedes elegir una versión y leer qué cambió.

### 🚀 Mejorado
- **Consumo y límites abre directamente en tus cuentas.** Los proveedores empiezan plegados. Cada límite alinea el nombre, el porcentaje, la barra y la cuenta regresiva, con la fecha y hora local de reinicio debajo. El buscador queda fijo al desplazarte y los filtros de proveedor, estado y orden usan los selectores de CodeFlow. Desde «Mostrar en barra lateral» puedes elegir qué cuentas aparecen allí.
- **Cuotas más frecuentes en OpenCode Go, Gemini y Grok.** Cada proveedor se consulta aproximadamente cada 30 segundos mientras la ventana de CodeFlow está visible, aunque cierres «Consumo y límites». Las lecturas se pausan al ocultar la ventana y se reanudan cuando vuelves.
- **Las llamadas usan el acento de la app.** El borde de quien habla, la onda de voz y los indicadores siguen el tema de CodeFlow en la sala, la bandeja y la barra de estado. La etiqueta «En vivo» conserva el verde.

### 🐛 Corregido
- **Herramientas durante una llamada.** Los agentes pueden usar Bash y otras herramientas según los permisos de su equipo y su rol. El acta distingue lo que se completó durante la llamada de las tareas pendientes.
- **Pull requests en el teléfono.** Un dispositivo con acceso completo puede vincular automáticamente un repositorio a partir de su remoto de Git y la conexión guardada en el escritorio. Si falta completar la configuración, el teléfono indica dónde hacerlo.
- **Bandeja del asistente.** Se quitó «Mover al Chat» de las acciones que aparecen al pasar el cursor por los chats en las listas del espacio de trabajo y del repositorio.
- **Selección de color de los agentes.** El borde de selección se ve completo junto al borde del editor.
- **Preguntas y acuerdos del equipo.** Las opciones largas se ajustan en varias líneas en el canal y en «Te necesitan». La respuesta libre tiene su propio campo y «Recordar acuerdo» queda dentro de la tarjeta.
- **Actividad y tareas de las corridas.** El tiempo y «Detener» pasan a otra fila cuando falta espacio. En el tablero, cada tarea tiene dos líneas para el título y una fila propia para el estado. Pasa el cursor para leer completos los títulos largos y los nombres de las herramientas.

## 2.9.13

### ✨ Nuevo
- **Tus equipos, desde el teléfono.** El control remoto muestra ahora las corridas de los equipos del espacio, con las que te esperan arriba. Al abrir una ves qué te pregunta —el plan del líder con sus tareas, la tarea que necesita tu sí, la integración, un cambio de impacto con los archivos que toca— y respondes con los mismos dos botones que en el escritorio, cada uno diciendo qué hace. También respondes las preguntas de los agentes (con sus opciones a un toque), les dejas una nota, reintentas o saltas una tarea, y pausas o detienes la corrida.
- **Dale una tarea a un equipo desde el teléfono.** En la vista Equipos, cada equipo tiene «Dar una tarea»: escribes el encargo, eliges los repositorios y la corrida empieza con los miembros, el presupuesto y las aprobaciones que el equipo ya tiene configurados, sobre la rama que cada repositorio tiene en el escritorio. Pide confirmación antes de iniciar.
- **Conversa con un equipo desde el teléfono.** «Conversar» abre la misma conversación del escritorio: ves quién responde en cada momento, con el formato de las respuestas, puedes detener una respuesta en curso y empezar una conversación nueva.
- **Lee los cambios antes de decidir.** Las decisiones de una corrida que dependen de un cambio —una tarea que pide tu sí, un cambio de impacto, una revisión que no aprobó, la integración final— tienen ahora «Ver los cambios»: el diff de la tarea, o lo que cada repositorio traería a su rama, archivo por archivo. También está en cada tarea terminada.
- **Notas en el teléfono.** Nueva pestaña Notas: tus notas con buscador (títulos al escribir, contenido desde tres letras) y filtro por libro, la nota con su formato, y puedes crear una, editarla y anclarla. Si la nota cambió en el escritorio mientras la editabas, el teléfono te avisa en vez de pisarla. Las notas que reflejan un archivo de un repositorio se leen, y se editan en el escritorio.
- **Contenedores en el teléfono.** La pestaña Agentes tiene una vista Contenedores: los que hay en el equipo agrupados por proyecto de Compose, con su estado y puertos, las últimas líneas de su registro, e iniciar, reiniciar o detener cada uno (detener pide confirmación).
- **«Resumen»: lo que te espera, en una sola lista.** La pestaña Agentes del teléfono abre en un resumen con todo lo que necesita una respuesta —equipos, cadenas, aprobaciones de flujos y servicios caídos— y, debajo, lo que está en marcha. Si no hay nada, lo dice. Las vistas de la pestaña (Resumen, Equipos, Cadenas, Corridas, Servicios, Contenedores, Flujos) se eligen en una fila que se desliza.
- **Uso y límites en el teléfono.** Cuánto llevas consumido de cada plan de IA y cuándo se reinicia, con los mismos colores de aviso del escritorio. Abrir la pantalla no consulta a ningún proveedor: muestra la última lectura del escritorio.
- **Emparejar con solo escanear.** Mientras hay un emparejamiento abierto, el código QR de Ajustes › Control remoto lleva también el código: apuntas la cámara y el dispositivo queda emparejado, sin escribir los seis dígitos ni un nombre. Escribir el código sigue funcionando.
- **Dispositivos de solo lectura.** Cada dispositivo emparejado puede quedar en «Solo lectura» desde Ajustes › Control remoto › Dispositivos: ve todo, pero no puede hacer commits, aprobar, responder ni abrir un terminal. Vale desde su siguiente acción, el dispositivo se entera al instante y lo muestra arriba en todas sus pantallas.
- **Registro de actividad de los dispositivos.** Ajustes › Control remoto › Actividad guarda lo que hizo cada dispositivo —commits, push, aprobaciones, lo que falló y lo que se le negó por ser de solo lectura— y se conserva al cerrar la app.
- **Cuánta memoria ocupa cada ventana.** El panel de CPU y memoria de la barra de estado lista ahora las ventanas abiertas —la principal, las apps y repositorios separados, los chats y la llamada— con lo que ocupa cada una, de mayor a menor. Disponible en macOS.

### 🚀 Mejorado
- **Sin límite de ventanas.** Ya no hay un máximo de apps, repositorios y editores abiertos en ventanas propias: puedes abrir las que tu equipo aguante. El ajuste «Ventanas a la vez» desaparece de Ajustes › General.
- **El contador de la pestaña Agentes cuenta todo lo que te espera.** Antes solo sumaba las cadenas; ahora incluye las decisiones y preguntas de los equipos, las aprobaciones de flujos y los servicios caídos.
- **Las acciones de equipos hechas desde un dispositivo se avisan en el escritorio**, como ya pasaba con los commits y las cadenas.

### 🐛 Corregido
- **Aprobaciones de flujos que no aparecían al abrir el teléfono.** El aviso de una aprobación pendiente solo se cargaba al entrar a la vista Flujos, así que al desbloquear el teléfono no había ninguna señal de que algo esperaba. Ahora se lee al conectar y al reconectar.
- **Decidir o iniciar un flujo dos veces tras una conexión cortada.** Si la respuesta se perdía y volvías a pulsar, la acción podía repetirse. Ahora el reintento recibe el resultado del primer intento, como el resto de las acciones.
- **Las decisiones e inicios de flujos hechos desde un dispositivo no se avisaban en el escritorio.** Ahora aparecen en el centro de notificaciones.

## 2.9.12

### ✨ Nuevo
- **Tú das la palabra, como en una reunión.** Si le hablas a un agente y, mientras piensa o revisa el código, le preguntas otra cosa a otro, ya nadie se pisa: quien responde lo último que dijiste habla en cuanto tiene su respuesta, y los demás levantan la mano cuando terminan y esperan. Les das la palabra pulsando su mano o diciéndolo —«adelante, QA», «te escucho, Arquitecto», o solo «el siguiente»—. Cuando hay más de uno esperando, cada mano lleva su número según quién terminó primero, y una franja sobre la transcripción los muestra en orden. Si lo que iba a decir ya no hace falta, puedes bajarle la mano.
- **Los chats y la llamada son ventanas de verdad.** La llamada con el equipo, el chat de cada equipo y el de cada agente se abren ahora en su propia ventana del sistema: la puedes llevar a otro monitor, dejarla al lado de CodeFlow y tener varias abiertas a la vez, cada una con su tamaño y en el lugar donde la dejaste. Se redimensionan desde cualquier borde o esquina, con un margen cómodo de agarrar. Al minimizarlas siguen quedando abajo en CodeFlow, en la misma ficha de siempre, que dice qué está haciendo el equipo y avisa cuando respondió.
- **«Consumo y límites» con resumen.** El panel del medidor de la barra de estado se abre ahora en una pestaña Resumen que responde de un vistazo cuánta capacidad tienes, qué cuentas están por agotarse y cuáles se recuperan primero: cuántas cuentas hay disponibles y cuántas en uso crítico, un anillo con la disponibilidad, el estado de cada proveedor con un segmento por cuenta, las que requieren atención y los próximos reinicios. La pestaña Cuentas muestra cada cuenta agrupada por proveedor, con buscador, filtros por proveedor y estado, y orden por uso, nombre o reinicio. Desde el mismo panel eliges qué cuentas muestran su anillo en la barra lateral.
- **Estados en vez de promedios.** Cada cuenta se clasifica por su uso —disponible, consumo moderado, próximo al límite (desde 80 %), crítico (desde 95 %), agotado o sin información— y nunca se promedian porcentajes de proveedores distintos. Un límite propio de un modelo no marca la cuenta como agotada si todavía se puede usar con otros: aparece aparte, señalado como «Solo este modelo».
- **Sala de llamada rediseñada.** Quien lidera el equipo aparece en grande y, a su lado, solo quienes han entrado en la conversación: la tarjeta de cada agente aparece cuando le hablas, cuando se pone a pensar o cuando pide la palabra, en vez de mostrar al equipo entero de una vez. Una línea dice cuántos más están escuchando y lleva a la lista completa. En lugar de una foto, cada agente muestra el logo de su proveedor, para ver de un vistazo qué modelo está hablando; cuando alguien habla, su tarjeta queda enmarcada en verde, el logo se difumina y en su lugar se ve la onda de su voz. Lo que se dice está en la transcripción, no repetido en las tarjetas, y los nombres largos ya no cambian el tamaño de una tarjeta. Bajo los participantes hay pestañas de Transcripción —con buscador y un botón para copiarla— y de Participantes, con el modelo, la cuenta y la voz de cada uno, y un botón para hablarle a cualquiera. El menú «…» de cada tarjeta permite hablarle, darle la palabra o bajarle la mano.

### 🚀 Mejorado
- **El medidor avisa con los mismos umbrales.** El porcentaje junto al medidor y las barras de Límites del plan pasan a amarillo desde el 80 % y a rojo desde el 95 %, igual que los estados del panel.
- **Cerrar es terminar.** Al cerrar la ventana de un chat, lo que el equipo o el agente estaba respondiendo se detiene, en vez de seguir figurando como en curso; para que siga trabajando sin tenerlo a la vista, minimízala. Al colgar una llamada también se detiene lo que los agentes aún estaban pensando o revisando: lo único que continúa es la corrida del equipo, cuando se acordó trabajo.

### 🐛 Corregido
- **El equipo ya no se responde a sí mismo por los altavoces.** Sin audífonos, la respuesta completa de un agente podía volver por el micrófono y tomarse como algo dicho por ti —sobre todo cuando empezaba nombrándose a sí mismo—. Ahora lo que se oye se compara con lo que los agentes estaban diciendo en ese momento, y lo que es su propia voz se descarta aunque alguna palabra se haya entendido distinto.
- **Tareas que quedaban «en curso» después de una llamada.** Cuando un agente iba a revisar el código durante una llamada, esa revisión podía seguir apareciendo entre las ejecuciones en curso aunque ya hubiera terminado, incluso tras cerrar la llamada.

## 2.9.11

### ✨ Nuevo
- **Llama a tu equipo.** Cada equipo tiene ahora un botón «Llamar», junto a «Chat». Abre una sala con una tarjeta por participante —tú y cada agente— donde ves quién habla, quién está pensando y quién fue a revisar el código, con la transcripción en directo debajo. Le hablas al equipo y te responde en voz alta: «DBA, ¿cómo ves la base?» va directo a ese agente, «¿qué opina el equipo?» abre una ronda breve, y una réplica sin nombre la contesta quien habló último. El líder modera y puede darle la palabra a un compañero.
- **Al colgar, el equipo se pone a hacerlo.** Cuando cuelgas —o dices «háganlo»— el líder resume en voz alta lo acordado y la sala muestra el acta: acuerdos, tareas con su responsable y lo que quedó sin decidir. Si se acordó trabajo, una cuenta regresiva de ocho segundos lo convierte en una corrida del equipo, que puedes cancelar o adelantar con «Empezar ya». La corrida trabaja en ramas aparte y conserva las aprobaciones del equipo. Si no se acordó nada, queda solo el acta. La conversación y el acta se guardan en el historial de chats del equipo.
- **Cada agente con su propia voz, y voces naturales.** En una llamada cada agente habla con una voz distinta, para distinguirlos al oído. Desde Ajustes › Voz y sonido › Modelos puedes instalar las voces naturales: un solo modelo de voz en tu equipo con 27 voces realmente distintas, en español y en inglés, que funciona sin tarjeta gráfica y sin enviar nada fuera. Una vez instaladas, las llamadas las reparten solas entre los agentes y cada agente puede tener una fija en su editor. Sin ellas, se reparten las voces descargadas y del sistema, y cuando hay más agentes que voces la misma se repite con un tono apenas distinto.
- **Respuestas al ritmo de una conversación.** Al conversar, cada agente responde con el modelo rápido de su proveedor y empieza a hablar mientras todavía escribe la respuesta, cuando su proveedor lo permite. Cuando hace falta mirar el repositorio lo dice, va a revisarlo con su propio modelo mientras la llamada sigue y pide la palabra al volver. Lo que sabe del avance —qué corridas hay en marcha y en qué está cada miembro— lo responde con datos reales, no de memoria.
- **Interrumpir es natural.** La mano, la barra espaciadora o decir «esperen» detienen a quien esté hablando. Con «Uso audífonos» basta con hablar encima; sin audífonos, mientras un agente habla solo cuenta lo que empieza con un nombre, para que la sala no se responda a sí misma por los altavoces.
- **La llamada no te ocupa la pantalla.** La sala es una ventana flotante que se mueve, se redimensiona y se minimiza a una ficha abajo que dice quién está hablando. Mientras dure, la barra de estado muestra «En llamada» desde cualquier vista y te lleva de vuelta; cuando el equipo empieza a trabajar fuera de tu vista, la campana y una notificación te avisan.
- **Elige el micrófono desde la llamada.** Junto al botón del micrófono, una flecha abre la lista de micrófonos; al elegir otro, la llamada sigue escuchando con ese sin colgar. Es la misma elección de Ajustes › Voz y sonido.
- **Sabes con qué responde cada agente, y lo eliges.** Cada tarjeta muestra el logo de su proveedor, el modelo con el que conversa y la cuenta que usa; al pasar el cursor dice también con qué modelo revisa el código y trabaja. Abajo en la sala, «Conversan con» cambia entre el modelo rápido de cada proveedor y el propio de cada agente, y vale desde lo siguiente que digan. Para fijar el de un agente en particular, su editor tiene «Modelo en las llamadas».
- **Ajustes propios para las llamadas.** Ajustes › Voz y sonido tiene ahora «Llamadas»: el modelo que transcribe lo que dices en una llamada (ya no es el de Codi), de dónde salen las voces de los agentes —descargadas, del sistema o de un servicio— y con qué modelo conversan. Lo que es de cada agente, su voz y su modelo para conversar, se sigue eligiendo en su editor.
- **Voces de la llamada a tu gusto.** En Ajustes › Voz y sonido › Llamadas ves las voces que se van a repartir entre los agentes y puedes oír cada una con un clic. Para las voces que no son las naturales eliges además la velocidad con la que hablan en una llamada, aparte de la velocidad de la lectura en voz alta. El reparto automático usa solo voces de persona: las voces sintéticas del sistema quedan fuera, aunque se pueden elegir a mano para un agente.
- **Las voces naturales también leen en voz alta y hablan por Codi.** Las mismas 27 voces de las llamadas se pueden elegir ahora en Ajustes › Voz y sonido › Lectura en voz alta (con el motor «Descargada») y como voz de Codi. Aparecen además en Modelos, junto a las otras voces, donde también se instalan y se quitan. La instalación trae el idioma de la app; el otro idioma se descarga solo la primera vez que eliges una de estas voces para él, y mientras tanto lee la voz de siempre. El motor se libera de la memoria tras diez minutos sin hablar.
- **Salas de equipos grandes que se leen.** Con muchos agentes las tarjetas se compactan, los nombres largos ocupan dos líneas en vez de cortarse y la transcripción conserva la mitad de la ventana.
- **También sin micrófono.** Si falta el modelo que escucha, la sala ofrece descargarlo con un botón; mientras tanto, o si prefieres no hablar, puedes escribir y el equipo te responde igual con voz.
- **Equipos desde el panel del asistente.** La Bandeja tiene una pestaña «Equipos» con los equipos del workspace: desde ahí conversas con un equipo o lo llamas sin salir de lo que estás viendo, retomas sus conversaciones anteriores —chats y llamadas— y eliminas las que ya no quieras. Si hay una llamada en curso, aparece arriba con «Volver» y «Colgar».
- **Los chats y la llamada flotan sobre toda la app.** Las ventanas de chat de equipo y la llamada ya no viven solo en Agentes: se quedan abiertas, o minimizadas abajo, mientras cambias de vista, con su borrador y su respuesta en curso. Los avisos de un chat de equipo abren su ventana donde estés, sin llevarte a Agentes.
- **Chat flotante con un agente.** Conversar con un agente desde Agentes abre su propia ventana flotante: vuelve a la última conversación en vez de empezar una vacía cada vez, guarda su historial y avisa en su ficha cuando el agente respondió.
- **Notas y reuniones que se enlazan entre ellas.** Las notas y reuniones que tratan de lo mismo ahora se relacionan solas: sobre cada nota aparece una línea con la reunión que continúa, las que la continúan y las que se le parecen, y al lado «Relacionadas» explica por qué. Se comparan por sus palabras —y por lo que se dijo en la reunión— sin usar IA, cada vez que abres o editas una nota.
- **Qué se resolvió y qué sigue pendiente.** Con «Analizar con IA» —o sola, después de que la IA escribe el resumen o el acta de una reunión— la relación dice si una reunión es continuación de otra, qué de lo que quedó abierto en la anterior ya se resolvió y qué sigue pendiente; las coincidencias de palabras que no tienen que ver se descartan. También puedes enlazar dos notas a mano o quitar una relación, y lo que decides no se deshace. Se desactiva en Ajustes › Voz y sonido › Reuniones.
- **Los modelos conocen esas relaciones.** Cuando un modelo o un agente lee una nota, recibe con ella las notas relacionadas: de cuál es continuación, cuáles la continúan, qué se resolvió entre ellas y qué sigue abierto, para que pueda seguir el hilo de una conversación anterior. Las notas que escriben los agentes se enlazan al crearse, y las de un cuaderno solo-local nunca se nombran a un modelo en la nube.
- **Las relaciones en el grafo de notas.** El grafo dibuja con línea punteada las notas relacionadas, además de los enlaces que escribes a mano.
- **Permisos de los agentes, por equipo.** En el editor de cada equipo, «Permisos y aislamiento» permite elegir cómo trabajan sus agentes: «Restringido» (el de siempre y el que trae todo equipo: lo destructivo espera tu sí) o «Completo» (no preguntan nada, ni siquiera dentro de un script), pensado para una prueba de concepto o un repositorio desechable. Vale para las corridas y para el chat con el equipo, y la corrida lo avisa al empezar. Solo se elige ahí: un equipo creado desde el chat o importado de un archivo empieza restringido.
- **Una nota que ya empieza grabando la reunión.** En Notas, el menú junto a «Nueva nota» tiene «Reunión ahora», como videollamada o presencial: crea la nota, la abre y empieza a grabar en un solo paso.
- **Preparar una reunión antes de entrar, con lo que ya se habló.** «Preparar reunión» pregunta de qué trata y crea una nota con el objetivo, lo que ya sabes, las preguntas que quieres hacer, las decisiones que necesitas y los riesgos que plantear. Mientras la lees, un modelo revisa tus notas y reuniones anteriores sobre ese tema y completa esas secciones: lo que ya se acordó, las preguntas por lo que quedó pendiente o sin responsable, y lo que falta decidir, cada línea con la nota de la que salió y un enlace a ella. No reemplaza nada de lo que escribas, y se puede repetir con clic derecho sobre la nota. Si ninguna nota habla del tema, no se consulta ningún modelo; las notas de libros «solo local» nunca se envían a un servicio. La reunión se graba después desde esa misma nota, así que la transcripción y el resumen quedan junto a tus preguntas. La plantilla «Preparar reunión» también aparece en el selector de plantillas, incluso en los workspaces que ya tenías.
- **Las notas con fecha se ordenan solas por mes.** Las reuniones, sus preparaciones, la nota del día y los resúmenes Daily / Semanal se guardan en un libro por mes («Noviembre 2026») dentro del libro al que pertenecen. Las reuniones nuevas van al libro donde ya guardas la mayoría de tus reuniones, se llame como se llame. Y con clic derecho en cualquier libro, «Organizar por mes» reparte sus notas sueltas en libros por mes.

### 🚀 Mejorado
- **Elige el micrófono al empezar una reunión.** La barra desde la que inicias una reunión en Notas tiene ahora la lista de micrófonos, junto al medidor: al cambiarlo, el medidor pasa a mostrar lo que oye el nuevo, así compruebas que es el correcto antes de grabar. Es la misma elección de Ajustes › Voz y sonido, y un micrófono recién conectado aparece al volver a la ventana.
- **Codi y la lectura en voz alta no se cruzan con una llamada.** Mientras hablas con un equipo, Codi no toma lo que dices como una orden y las notificaciones no se leen encima de los agentes.
- **Las voces suenan más limpias.** El audio de las voces descargadas ya no pierde nitidez al pasar por el altavoz: desaparece el timbre metálico que tenían, sobre todo en las eses y las consonantes. Vale para la lectura en voz alta y para las llamadas.
- **Los motores de IA quedan a la vista en Ajustes.** «Conexión con el agente» y «Scripts de CodeFlow» ahora vienen plegados y muestran en una línea lo que tienes elegido; se abren con un clic. Así la lista de motores ya no queda una pantalla más abajo.
- **Filas que responden al clic completo en la Bandeja del asistente.** En «Artefactos», un clic en cualquier parte de la fila abre el artefacto, no solo sobre su título. En «Equipos», un clic en la fila de un equipo muestra u oculta sus conversaciones.
- **Con permisos «Completo», los scripts también hacen todo.** En un turno con permisos completos —en el chat o en un equipo que los tenga— los scripts de CodeFlow ya no rechazan las acciones que borran o sobrescriben: las ejecutan sin preguntar, como ya hacía ese turno con cada acción por separado. Con «Restringido» nada cambia: esas acciones no corren dentro de un script y esperan tu sí de una en una.

### 🐛 Corregido
- **Open Code ya no aparece «Sin sesión» teniendo una sesión iniciada.** Con Open Code 2, Ajustes mostraba la cuenta como desconectada aunque estuviera conectada, porque esa versión cambió la forma de consultar sus sesiones. Ahora se reconoce en las versiones nuevas y en las anteriores.
- **Las rutinas con un Orquestador ya aparecen en Rutinas.** Un flujo que ponía a trabajar a un agente líder con ayudantes no salía en la lista de Agentes › Rutinas. Ahora aparece, con el líder y sus ayudantes, y las que recorren una lista con un solo agente muestran quién es.

## 2.9.10

### ✨ Nuevo
- **Rutinas en Agentes.** Nuevo espacio «Rutinas» con los agentes y equipos que trabajan solos: por horario, cuando se abre un pull request, cuando falla un pipeline o a mano. Las rutinas se siguen armando en Flujos; aquí ves cuáles tienes, qué las inicia, quién trabaja en cada una, cómo terminó la última corrida y cuántas fallaron en el mes, y puedes activarlas o apagarlas sin salir de Agentes.
- **Definición de hecho en cada tarea de un equipo.** Al abrir una tarea ves, en una sola lista, qué respalda que esté terminada y quién lo dice: lo que el agente declara de cada criterio de aceptación, lo que CodeFlow comprobó corriendo las pruebas (y sobre qué commit), la revisión de otro miembro y si el cambio ya está integrado. Lo declarado y lo comprobado se distinguen a simple vista, y lo que no tiene evidencia queda marcado.
- **Tú decides qué cuenta como hecho.** En la política de cada equipo, «Qué cuenta como hecho» ofrece tres niveles: la palabra del agente, avisar cuando falta evidencia (por defecto) o exigirla, en cuyo caso la tarea vuelve al agente. Un trabajo que no cambia ningún archivo ahora tiene que decir por qué: ya cumplía lo pedido, no hacía falta o no pudo.
- **El estado real de cada tarea.** Una tarea ya no dice «Trabajando» cuando todavía espera su turno ni cuando el agente terminó y se están corriendo las pruebas: ahora se lee «En cola» y «Verificando», en la lista de tareas, en los carriles de cada miembro y en el encabezado de la corrida.
- **Verificaciones de equipo aisladas en un contenedor.** En cada equipo, «Aislamiento y garantías» te deja elegir dónde corren las pruebas y la instalación de dependencias: en tu equipo, como hasta ahora, o en un contenedor. Aislada, cada verificación corre sobre una copia del código, sin red, sin permisos de administrador y con límites de memoria y procesos; nada de lo que haga llega a tu carpeta ni a tus dependencias instaladas. Funciona con Node, Rust, Go y Python, o con la imagen que indiques. Si el motor de contenedores no está en marcha, la corrida se detiene y te pregunta: reintentar aislado o, solo si tú lo decides, verificar en tu equipo. Los equipos nuevos empiezan aislados cuando hay un motor en marcha; los que ya tenías no cambian.
- **Sabes qué garantiza cada proveedor antes de lanzar.** El mismo panel muestra, miembro por miembro, si su proveedor impone de verdad el «solo lectura» y si publica su consumo. Un revisor que podría escribir, o un agente cuyo gasto nadie mide, quedan señalados. Eliges si la corrida lo ignora, lo avisa en el canal o no empieza hasta que lo corrijas.
- **Compara equipos con la misma tarea.** En Taller › «Comparar equipos», dale la misma tarea a entre dos y cuatro equipos desde el mismo commit. Cada uno trabaja en su propia rama, sin integrar nada, y al terminar se corren las mismas pruebas sobre cada resultado. Ves lado a lado cuántas verificaciones pasó cada uno, cuántas tareas entregó, cuánto tuvo que rehacer, qué costó, cuánto tardó y el tamaño del cambio, con el mejor valor de cada fila marcado.
- **Bifurca una corrida.** Desde una corrida o desde una de sus tareas, «Bifurcar» empieza otra corrida a partir de ese punto, con otro objetivo o con otro equipo. La nueva sabe qué estaba hecho y planifica solo lo que falta, trabaja en una rama propia y no toca la corrida original ni su rama destino.
- **Bandejas por agente.** En Agentes, la pestaña «Bandejas» muestra qué tiene cada agente entre manos en todas las corridas y en el tablero: lo que espera tu respuesta por él, en qué trabaja ahora, qué sigue y los mensajes que aún no leyó. Los agentes con algo que te espera aparecen primero, y cada fila abre la corrida, la conversación o la tarjeta.
- **Pídele un equipo al chat.** Desde el chat de un repositorio o del workspace puedes pedir «arma un equipo para esto» o «¿qué equipo necesito aquí?». El asistente mira primero lo que tiene el workspace —sus repositorios con su stack y sus pruebas, los agentes y equipos que ya existen, y los proveedores y modelos disponibles en tu equipo— y con eso crea el equipo completo: los puestos, quién lidera, qué repositorio toca cada uno, las verificaciones, la revisión y la política. Reutiliza tus agentes cuando sirven y crea los que falten, cada uno con instrucciones propias del workspace. Antes de guardar se comprueba todo: no acepta proveedores que no tienes instalados, modelos que no existen, repositorios ajenos al workspace ni agentes con instrucciones genéricas, y si algo falla no se crea nada. Además le dice al asistente qué tan bien encaja el equipo con el workspace y qué lo mejoraría: instrucciones que no nombran carpetas ni comandos reales, dos puestos para el mismo trabajo, varios escribiendo sin que nadie revise, una verificación que arranca un servidor y nunca termina. Al terminar aparece un aviso con «Abrir equipo», y nada corre hasta que tú lo lances. En modo plan, o con un asistente que solo puede leer, el equipo queda como propuesta: la revisas puesto por puesto, con las instrucciones de cada agente nuevo, y la creas o la descartas con un clic desde el aviso o desde Agentes › Equipos. Funciona también con el modelo local de CodeFlow.

### 🚀 Mejorado
- **El chat de equipo es ahora una ventana flotante.** Antes se abría como un panel lateral que tapaba el organigrama o la corrida y no dejaba abrir nada más mientras estaba abierto. Ahora es una ventana que mueves desde su cabecera, redimensionas desde los bordes y maximizas con un botón o con doble clic, y lo que hay detrás sigue a la vista y se puede usar. Al minimizarla queda como una ficha abajo a la derecha que dice quién está trabajando; cuando el equipo termina, la ficha se enciende con «Respondió», la campana guarda el aviso y aparece una notificación con «Abrir chat». Puedes tener un chat por equipo, la conversación conserva lo que estabas escribiendo al minimizar, y la ventana recuerda dónde y de qué tamaño la dejaste.
- **Las conversaciones de un equipo se pueden eliminar.** No había forma de borrar un chat de equipo: el historial solo dejaba cambiar de uno a otro. Ahora el historial de la cabecera es un menú que muestra cada conversación con su antigüedad y cuántos mensajes tiene, y cada fila lleva una papelera. Eliminar pide confirmación y borra los mensajes y lo que cada miembro respondió; los cambios que el equipo hizo en los repositorios se conservan. Si borras la que tienes abierta, la ventana pasa a la más reciente de las otras, y se cierra cuando era la última. Una conversación que el equipo está respondiendo no se puede eliminar hasta detenerla. El menú también ofrece «Nueva conversación», y en ventanas estrechas queda reducido a un icono.
- **Cancelar una corrida detiene también lo que estaba en cola.** Los turnos que esperaban su cupo ya no arrancan después de cancelar, y las carpetas de trabajo se quitan solo cuando los agentes se detuvieron de verdad.
- **El presupuesto considera lo que está en curso.** Antes de iniciar otro turno, la corrida reserva lo que cuestan los que ya corren, según lo que ha costado cada turno hasta ese momento, en vez de mirar solo lo gastado. Cuando lo que queda no alcanza, te pregunta con los números a la vista.
- **Entregas en varios repositorios, todo o nada hasta donde git lo permite.** Antes de integrar el primero, la corrida comprueba que todos pueden integrarse; si uno choca con su rama destino, se resuelve antes de entregar cualquiera. Si aun así uno falla, el aviso dice cuáles quedaron integrados.
- **Las pruebas corren con las dependencias correctas.** Si un agente agrega o cambia una dependencia, se reinstalan antes de verificar su trabajo, en vez de reutilizar la instalación anterior.
- **Las ramas de un sub-líder dicen cómo cerraron.** Una rama con tareas fallidas o canceladas se marca como incompleta, y una en la que no terminó ninguna se marca como fallida, en vez de aparecer como hecha.
- **Al reabrir CodeFlow, las corridas retoman mejor.** Un turno que estaba en cola no gasta intento, y el agente de un turno interrumpido sabe que su carpeta puede tener cambios a medias antes de seguir. Una integración que se cortó a mitad no se repite si ya había quedado hecha.
- **El límite de turnos a la vez cuenta también los que esperan,** así dos corridas no reclaman el mismo cupo.
- **Un agente que entra en bucle se detiene solo.** Con Gemini, Grok y opencode, si el agente repite la misma llamada una y otra vez sin cambiar nada, CodeFlow corta el turno y dice qué estaba repitiendo, en vez de dejarlo gastar hasta el límite de tiempo. En un equipo cuenta como un intento, y el siguiente recibe el motivo.

### 🐛 Corregido
- **Las credenciales del cliente de API ya no llegan al asistente.** Al pedirle al asistente que ubicara una request guardada, podía leer en claro la contraseña de una autenticación puesta en la propia request (por ejemplo un Basic Auth), aunque al enviarla sí se le ocultaba. Ahora todo lo que el asistente lee del cliente de API llega con las credenciales tapadas: contraseñas, tokens, variables marcadas como secretas, cabeceras `Authorization` y `Cookie`, contraseñas dentro de una URL y la clave de los certificados, también en pestañas abiertas sin guardar. Si el asistente modifica una request, la credencial guardada se conserva. Si usaste el asistente con requests que llevaban credenciales propias, conviene rotarlas.
- **El chat de equipo ya no muestra «Archivos adjuntos a este mensaje» sin archivos.** Cada mensaje enviado a un equipo quedaba con esa frase debajo aunque no llevara ningún adjunto. Ahora solo aparece cuando hay archivos, y los mensajes anteriores también se ven limpios.
- **Una respuesta tardía ya no cierra el intento equivocado.** Si detenías un turno y la tarea volvía a empezar, el resultado del turno anterior podía darla por terminada.
- **Una tarea que depende de otra que no existe ya no arranca sola.** Si el plan del líder nombra una dependencia inexistente, se le pide corregirlo; si no puede, la tarea queda marcada y tú decides si sigue sin ella o se omite.
- **Un fallo al preparar la carpeta de una tarea ya no gasta un intento del agente ni la deja detenida.** CodeFlow lo reintenta solo y, si no lo consigue, la corrida te lo muestra con el motivo.
- **Una corrida ya no desaparece de «En vivo» por un error momentáneo.** Sigue en pantalla con su último estado y un aviso para reintentar.
- **Los problemas internos al mover una corrida ahora se ven.** Antes la corrida podía quedar detenida sin explicación; ahora se pausa con el motivo en el canal.
- **Corridas compartidas:** si no se podía registrar lo que entregó otra persona, la tarea quedaba «trabajando» para siempre.
- **Los mensajes entre miembros se dan por entregados cuando el agente los leyó,** no antes: si su turno falla, los recibe de nuevo en el siguiente.

## 2.9.9

### ✨ Nuevo
- **Gemini, Grok y opencode más rápidos, con un agente que queda abierto.** CodeFlow ahora se conecta a estos tres por ACP, el protocolo con el que los usan los editores, en vez de abrir un programa nuevo en cada mensaje. El agente queda abierto entre turnos: en Gemini, un turno que antes tardaba unos 5 segundos ahora tarda unos 2. Las conversaciones que ya tenías siguen funcionando, y si el agente no arranca, ese turno usa la forma de siempre sin que tengas que hacer nada.
- **Gemini, Grok y opencode escriben la respuesta en vivo.** El texto aparece a medida que el agente lo escribe, igual que con Claude, en vez de llegar entero al final. También ves su razonamiento mientras piensa.
- **Ves lo que hace Gemini mientras trabaja.** La actividad del chat muestra cada archivo que lee o edita y cada comando que ejecuta, igual que con Claude.
- **Las herramientas de CodeFlow llegan a Gemini y Grok sin tocar tu repositorio.** Antes se escribía un archivo de configuración dentro del proyecto durante el turno; ahora se le entregan directamente al agente. También funcionan en los turnos de solo lectura, y los scripts de CodeFlow ya pueden actuar en Gemini y Grok con los permisos del turno.
- **CodeFlow responde los permisos de estos agentes.** Cuando Gemini, Grok u opencode piden permiso para editar o ejecutar algo, CodeFlow aplica las mismas reglas que con Claude: en un turno de solo lectura no se escribe nada, los comandos peligrosos te piden confirmación y «Completo» no pregunta. Si un agente se detiene porque se le negó algo, el chat te dice qué fue.
- **Cuota de Grok en el medidor de uso.** Ahora ves cuánto llevas usado de la semana de Grok, cuándo se reinicia y tu plan. Se actualiza al abrir el panel, igual que la de Gemini.
- **Ajuste «Conexión con el agente»** en Ajustes › Proveedores, para elegir entre ACP (recomendado) y la CLI clásica en Gemini, Grok y opencode.
- **Mira cuántos tokens ahorran los scripts del asistente.** Al abrir un script en el chat ves cuánto leyó y cuánto le llegó al modelo. En Ajustes › Proveedores, junto a los scripts de CodeFlow, un resumen de los últimos 30 días compara lo que leyeron los scripts con lo que le entregaron al modelo, y cuánto trae en promedio cada llamada suelta. Son estimaciones según el tamaño de las respuestas, no lo que factura el proveedor.
- **Contenedores: entornos por rama.** Nueva página «Entornos» para correr varias ramas del mismo sistema a la vez, cada una con su propio checkout, contenedores, red, volúmenes y puertos. CodeFlow propone cómo correr el repositorio (devcontainer o Compose), copia los `.env` que no están en git y elige un desplazamiento de puertos libre. Cada entorno se puede iniciar, detener, reconstruir, clonar a otra rama, respaldar y restaurar sus volúmenes, o eliminar sin perder cambios sin commitear. Los devcontainer corren con la CLI de Dev Containers si está instalada, o directamente aplicando `runArgs`, `mounts`, `workspaceMount`, `initializeCommand` y las opciones de build, revisados contra la política de seguridad; con la CLI los puertos también se desplazan. Si hay `features` sin la CLI, el diálogo te muestra cómo instalarla o te deja correr sin ellas, y CodeFlow te pide confirmar el `initializeCommand` antes de ejecutarlo en tu equipo, otra vez si la rama lo cambia.
- **Contenedores: catálogo de servicios.** Levanta en un clic PostgreSQL, MySQL, SQL Server, MongoDB, Valkey, Keycloak, Mailpit, MinIO, Azurite, RabbitMQ, Redpanda, WireMock, Qdrant, Jaeger o Grafana LGTM. Las bases de datos aparecen solas como conexiones en Base de datos y Keycloak como entorno y preset OAuth2 en el cliente API. Las contraseñas se generan y quedan en el Llavero, nunca en el archivo, y los puertos se publican solo en este equipo. Levantar un stack se ve en vivo en el panel de tareas, espera los healthchecks cuando el motor lo admite, y las conexiones se crean solo si terminó bien; si lo cancelas o falla, el stack queda con su error para levantarlo de nuevo.
- **Contenedores: sandboxes para agentes.** Nueva página «Sandboxes»: el trabajo de un agente corre en un contenedor aislado con su propio worktree, usuario no root, sin capacidades, raíz de solo lectura, límites y la red que elijas (sin red, interna o internet). Cada sandbox guarda su evidencia (comandos con su resultado, pruebas, diff final, informe de política y escaneo de la imagen), exportable a Markdown. Los agentes que trabajan en ese worktree (Claude Code, Codex, opencode, Cline, Antigravity, Grok y el agente local de CodeFlow) reciben herramientas para ejecutar, leer y escribir solo dentro de su sandbox; los turnos de plan o de solo lectura no pueden ejecutar ni escribir.
- **Políticas de seguridad por workspace.** Prohíbe contenedores privilegiados, rutas del sistema y el socket del motor; exige usuario no root, límites e imágenes firmadas; bloquea imágenes con vulnerabilidades críticas y restringe internet. Se aplican a los sandboxes, a los flujos que lo pidan y como aviso al ejecutar un contenedor, donde lo prohibido bloquea el botón.
- **Historias → ambiente de ingeniería.** Desde una historia, «Crear ambiente de ingeniería» crea la rama, el worktree y un sandbox enlazados a ella.
- **Kubernetes local y Helm.** Crea clústeres con kind, k3d o minikube desde «Agregar clúster → Local», e inícialos, detenlos o elimínalos desde la página de clústeres. En cada clúster, Helm: releases con su estado, historial, valores y manifiesto; actualizar, revertir, desinstalar e instalar charts desde repositorios.
- **Contenedores: seguridad al ejecutar.** «Ejecutar contenedor» tiene una sección Seguridad (usuario, solo lectura, capacidades, sin nuevos privilegios, seccomp, tmpfs, límite de procesos y memoria compartida) con un botón de perfil endurecido, y un healthcheck propio o apagado.
- **Contenedores: endurecimiento y cambios.** El detalle de un contenedor muestra qué debilita su aislamiento (modo privilegiado, socket del motor montado, red del host, root, sin límites…) con cómo arreglarlo, y qué archivos agregó, cambió o borró respecto de su imagen.
- **Contenedores: más acciones.** Etiquetar, publicar y guardar imágenes como archivo, y cargarlas desde uno; crear una imagen desde un contenedor, exportar su sistema de archivos y conectarlo o desconectarlo de una red.
- **Escaneos de vulnerabilidades guardados.** Cada análisis de una imagen queda en su historial (los últimos 20) y dos de ellos se comparan para ver qué se corrigió y qué apareció. También puedes exportar el SBOM de la imagen en CycloneDX o SPDX con Trivy o Syft.
- **Revisión del Dockerfile** con hadolint al construir una imagen, si está instalado.

### 🚀 Mejorado
- **Kiri se detecta como motor de contenedores**, con su nombre, y se puede iniciar desde la app. El selector de contextos Docker muestra qué motor hay detrás de cada uno.
- **La cuota de Codex se sigue viendo aunque falle la lectura rápida.** Si la forma habitual de leerla falla, CodeFlow se la pregunta directamente a Codex (como mucho una vez cada 30 minutos), en vez de dejar el medidor vacío.
- **Los scripts del asistente gastan menos contexto.** El resumen que recibe el modelo después de un script ya no lista cada llamada con su duración: agrupa las que salieron bien («service_log ×10») y solo detalla las que fallaron. El detalle completo sigue en la tarjeta del chat.
- **El asistente elige mejor cuándo usar un script.** Si una llamada suelta trae una respuesta grande, se le sugiere usar un script la próxima vez para filtrar solo lo necesario, y no solo cuando la respuesta llega cortada o se encadenan muchas llamadas.
- **Tope de llamadas por turno para los scripts.** Además del límite de cada script, todos los scripts de un mismo turno comparten un máximo de 200 llamadas, así que el asistente no puede encadenar scripts sin fin.

### 🐛 Corregido
- **Antigravity y Grok ya no ven más de la cuenta al revisar material ajeno.** Cuando corrían por CLI sobre el diff de un pull request, un log de CI o una historia del tablero, recibían las herramientas de lectura de la app (la salida de otras terminales, los logs de servicios, su sandbox). Ahora reciben solo el mapa del código, el conocimiento y las memorias, igual que los demás agentes en esas tareas.
- **Detener un script del asistente lo corta en el acto.** Antes, si el script estaba esperando una acción de la app, esa acción seguía corriendo hasta tres minutos más después de pulsar Detener, y podía pasarse del límite de 5 minutos. Ahora se cancela de inmediato y ninguna espera pasa del tiempo que le queda al script.
- **Un script que insiste después de su límite de llamadas se detiene.** Antes podía seguir intentándolo hasta agotar el tiempo y llenaba la actividad del chat de intentos rechazados. Ahora, si sigue llamando después del aviso, termina en ese momento.
- **Más acciones piden tu aprobación.** Ejecutar código en un notebook o en el depurador, aplicar un manifiesto a un clúster, subir ramas o etiquetas, publicar mensajes MQTT, enviar peticiones desde el cliente de API, subir archivos a un servidor remoto, leer mensajes de una cola (eso los consume) y eliminar o detener a la fuerza contenedores o pods ya no corren sin preguntarte. Tampoco dentro de un script.
- **El asistente ya no puede salirse del workspace con rutas engañosas.** Las rutas con `..` o con enlaces simbólicos que apuntan fuera de tus repositorios ahora se rechazan.
- **Los mensajes de error de la app ya no exponen secretos al asistente.** Se les quitan los secretos guardados igual que a las respuestas, y también a los que tienen comillas o saltos de línea, que antes podían pasar.
- **Los modelos locales ya no reciben instrucciones para una herramienta que no tienen.** Con los scripts activados, se les pedía usar una herramienta de llamada individual que no les está disponible, y eso causaba intentos fallidos.

## 2.9.8

### 🚀 Mejorado
- **Los enlaces del chat se abren en el Navegador de CodeFlow.** Un enlace en una respuesta (por ejemplo, las fuentes al final) ya no te saca de la app: se abre en una pestaña del Navegador, y desde ahí puedes pasarlo a tu navegador con «Abrir en tu navegador». Si prefieres ir directo a tu navegador, haz clic con Shift.

### 🐛 Corregido
- **⌘Z, ⌘⇧Z, ⌘A y ⌘W vuelven a funcionar en el editor y en el resto de la app (macOS).** Desde la versión anterior, deshacer, rehacer y seleccionar todo no hacían nada en el editor de código, y ⌘W cerraba la ventana completa en vez de la pestaña. Ahora cada atajo hace lo que corresponde donde está el cursor, también en el menú Edición.
- **El texto que el asistente escribe mientras trabaja ya no sale todo junto.** Cada vez que retoma después de usar una herramienta empieza un párrafo nuevo, en vez de pegarse a la frase anterior («…el repo.Ahora la configuración…»).
- **No más líneas de código crudo en la actividad del asistente.** Cuando una herramienta devolvía un resultado muy largo, la lista de pasos mostraba fragmentos de datos internos en vez de ocultarlos.

## 2.9.7

### ✨ Nuevo
- **Scripts de CodeFlow para el asistente.** Cuando una tarea necesita muchas llamadas a la app (revisar varios servicios y reiniciar los caídos, cruzar datos, filtrar una respuesta grande), el asistente puede escribir un script corto que hace todas esas llamadas en un entorno aislado de este equipo y le devuelve solo el resultado. Son menos idas y vueltas y menos tokens. Para una o dos llamadas sigue usando la herramienta de siempre.
- **El script se ve en el chat como un paso que se abre:** cada llamada con su resultado y su duración, el código que escribió el asistente (con un botón para copiarlo), lo que devolvió y, si algo falló, en qué llamada y por qué. Si falla, se abre solo.
- **Un ajuste por proveedor** en Ajustes › Proveedores: «Automático» o «Apagado». Viene encendido para Claude, Codex, opencode, Cline, Gemini y Grok (en Gemini y Grok el script solo puede consultar) y apagado para los modelos locales. Los comandos destructivos nunca corren dentro de un script: siguen pidiendo tu aprobación uno por uno.

### 🚀 Mejorado
- **«Consultó» agrupa todo lo que el asistente hizo en la app** (buscar comandos, llamarlos y los scripts) bajo «CodeFlow», en vez de mostrarlo como un conector aparte.

### 🐛 Corregido
- **Los chats del workspace ya no desaparecen de la Bandeja.** En un workspace con un solo repositorio, o sin ninguno (por ejemplo, después de quitar el único que tenía), la Bandeja no mostraba los chats del workspace, y al cerrar su pestaña no había forma de volver a abrirlos. Ahora siempre aparecen. Una Bandeja vacía lo dice, en vez de quedar en blanco.
- **Quitar un repositorio ya no borra sus chats.** Antes, quitar un repositorio de CodeFlow borraba todas las conversaciones que tuviste en él. Ahora siguen en la Bandeja del workspace, marcadas con «(quitado)» junto al nombre del repositorio, y se pueden abrir para leerlas. Duran hasta que las borres o elimines el workspace. Si vuelves a agregar la misma carpeta al workspace, sus chats vuelven a ese repositorio y puedes seguirlos.
- **Borrar un workspace no deja basura.** Sus chats ya se borraban con él; ahora también se borran de inmediato las carpetas en disco de esos chats (los archivos que generaron, las imágenes adjuntas y la carpeta de trabajo del workspace).
- **Servicios creados por el asistente aparecen al instante.** Cuando el asistente crea, edita o borra un servicio o un grupo, el panel Servicios se actualiza solo; ya no hace falta recargar la ventana ni cambiar de workspace. Lo mismo pasa si un servicio del workspace se levanta desde fuera de la ventana.

## 2.9.6

### ✨ Nuevo
- **Herramientas: pegar y detectar.** Un botón lee el portapapeles, reconoce qué hay (un JWT, un JSON, un timestamp, un cron, Base64, un UUID, una URL, un certificado, un hash bcrypt…) y abre la herramienta que corresponde con el contenido ya cargado. Si pegas o escribes datos en la búsqueda, también ofrece «Abrir en…».
- **Herramientas: enviar a otra herramienta.** La salida de cualquier herramienta se puede mandar como entrada a otra: por ejemplo, un Base64 decodificado directo al formateador de JSON.
- **Diez herramientas nuevas:** bcrypt (generar y verificar), códigos TOTP para probar 2FA (también desde un enlace `otpauth://`), Base32, Base58, formatear y minificar HTML, CSS y JavaScript, diff de JSON por estructura (el orden de las claves no cuenta), validar un JSON contra su JSON Schema, convertir entre `.env` y JSON, ver la fecha de creación dentro de un ObjectId, un Snowflake o un ULID, y leer un código QR desde una imagen o una captura pegada.

### 🚀 Mejorado
- **Herramientas más cómodas:** las favoritas (con la estrella de cada fila) y las últimas que abriste aparecen arriba de la lista. La búsqueda se recorre con las flechas y Enter abre la marcada. La lista se puede ensanchar y, si la arrastras más allá de su mínimo, se pliega a una barra.
- **Panel del asistente que no se deforma:** el panel ya no se puede angostar hasta que su contenido se encime; si sigues arrastrando el borde más allá del mínimo, el panel se oculta, igual que con su botón en la barra lateral, y al volver a abrirlo recupera el ancho que tenía. En un panel angosto, la insignia «Plan», los artefactos y «Compartir» muestran solo su ícono.
- **Historial del chat del workspace más limpio:** los chats se agrupan por día («Hoy», «Ayer», la fecha) y cada uno ocupa una sola línea con su hora; el chat abierto se marca con un punto y el botón de borrar aparece al pasar el mouse.
- **Menos botones en el chat del workspace:** se quitó «Nuevo chat del workspace»; para eso están el subchat y el «+» de las pestañas.
- **Pregunta rápida con esquinas redondeadas,** como la ventana de CodeFlow.
- **Lista de puntos de interrupción más legible:** cada fila muestra primero el archivo y la línea, y después la carpeta en gris. La fila usa todo el ancho y los botones de editar, convertir en logpoint y quitar aparecen al pasar el mouse.
- **Marcadores, solo marcadores:** el panel «Marcadores» ya no repite los puntos de interrupción, que tienen su lista en «Ejecutar y depurar».
- **Captura de código más grande:** la ventana de captura crece con el tamaño de la ventana de CodeFlow, así se ven bien las líneas largas.
- **Pipelines con lista plegable:** si arrastras el borde de la lista de ejecuciones más allá de su mínimo, se pliega a una barra delgada, igual que en el cliente de API o en base de datos. Un clic en la barra la vuelve a abrir.
- **Proyectos y Configuración se pliegan al arrastrar:** si llevas el borde de la lista de proyectos o del menú de Configuración más allá de su mínimo, se pliegan a su barra de íconos, igual que con su botón. Al abrirlos de nuevo recuperan el ancho que tenían. Además, los dos tienen un ancho mínimo un poco mayor, para que los nombres no se corten tanto.
- **«Nuevo conjunto de historias» más amplio:** la ventana se adapta al tamaño de la pantalla, así las fuentes caben en una línea y la lista de páginas de la wiki muestra más a la vez.
- **Importar de la wiki sin adivinar la ruta:** al elegir la wiki aparece la lista de sus páginas. Escribe para filtrarla o haz clic en la que quieras; pegar la URL de la página sigue funcionando. Si el proyecto tiene una sola wiki, se elige sola.
- **Revisar un work item eligiéndolo de una lista:** en «Revisar», el campo de búsqueda muestra tus work items abiertos al hacer clic, y al escribir busca por título o número en toda la organización. Un selector de proyecto, al lado de la organización, acota la lista a uno solo y recuerda tu elección. Un clic lo carga; pegar el enlace sigue funcionando.
- **«Cómo funciona» más grande:** la guía de Especificación se adapta al tamaño de la ventana.

### 🐛 Corregido
- En el encabezado del chat del workspace, «10 repos» ya no queda montado bajo la insignia «Plan · solo lectura».
- En el editor, un breakpoint en una línea larga que se ajusta en varias filas ya no muestra un punto por fila, sino uno solo.
- En la captura de código, la vista previa ya no deforma el texto: si la imagen no cabe, se achica entera y mantiene sus proporciones.
- En Herramientas, los botones «Pegar» pegan con un solo clic: ya no aparece la burbuja «Paste» del sistema pidiendo confirmar.
- En Herramientas, «Copiar» ya no falla en silencio: si el sistema rechaza la copia, lo intenta por otra vía y avisa si tampoco funciona.
- En los diálogos de contenedores, «Pegar variables» pega con un solo clic, sin la burbuja «Paste» del sistema.

## 2.9.5

### 🚀 Mejorado
- **Chat más fácil de leer:** las listas de las respuestas vuelven a tener viñetas, los subtítulos se distinguen del texto y las tablas ya no cortan palabras a la mitad. Cada respuesta termina en una sola línea con el modelo, la hora y las fuentes de contexto («2 fuentes ▾»). La versión, los tokens y el costo aparecen al pasar el mouse. Hay más espacio antes de cada pregunta nueva, y el texto se desvanece en los bordes en vez de cortarse.
- **Encabezado del chat más compacto:** «Compartir» y «Unirse con un link» están ahora en un menú de la barra superior, así el chat gana una fila.
- **Maximizar el panel al arrastrar:** si llevas el borde del panel hasta el tope, queda maximizado y el botón de arriba cambia a «restaurar». Al restaurar, vuelve al ancho que tenía antes.
- **Preguntas del chat más ágiles:** cuando la IA hace una sola pregunta, un clic en la opción (o su número en el teclado) la responde, sin pasar por «Responder». Las opciones se muestran como una lista numerada, y «Otra respuesta» se envía con Enter. Con varias preguntas, el progreso y el envío quedan en una sola línea al final.
- **Preguntas anteriores plegadas:** las preguntas ya respondidas ocupan una sola línea que se despliega al hacer clic. Si respondiste con una de las opciones, la línea la muestra.
- **Bandeja renovada:**
  - El alcance, la búsqueda, «Analizar cambios» y un botón «Nuevo» quedan en una sola fila, y los filtros pasan a pestañas con cuántos hay de cada tipo.
  - En un panel ancho cada actividad ocupa una línea, con el título, el repositorio y la hora en columnas, así entran casi el doble.
  - Los repositorios aparecen con un nombre corto («DataSync» en vez de «Dev.Agenda.Node.DataSync»), y los chats del workspace tienen su propio ícono.
  - Los PRs muestran el número aparte, un título limpio y lo último que hiciste con ellos (revisado, aprobado, cambios pedidos o cerrado).
  - Los subchats se despliegan desde junto al título, y la fecha queda fija arriba mientras bajas.
- **Cambios del turno más claros:**
  - Lo que una respuesta cambió en tus repositorios aparece dentro de la respuesta, en una sola tarjeta aunque haya tocado varios repositorios. Plegada ya muestra los primeros archivos.
  - Al desplegarla, cada repositorio es una línea con su total de líneas y cada archivo indica si es nuevo, modificado o eliminado. Los repositorios con muchos archivos muestran los primeros y un «Ver más».
  - El diff de cada bloque muestra los números de línea.
  - «Deshacer todo» deja todo como estaba antes del turno, en todos los repositorios, y siempre pide confirmación. Lo mismo al descartar un repositorio completo.
- **«Enviar a un subchat»:** al seleccionar texto de una respuesta, el botón que antes abría un chat nuevo sin relación ahora crea un subchat del chat actual, con el texto citado listo para enviar.
- **Artefactos más compactos:** la tarjeta de un artefacto se ajusta a su contenido, muestra el tipo en palabras («Página · 200 líneas») y se abre al hacer clic en cualquier parte. La lista de artefactos del chat pasó de una franja propia a un botón en la barra superior.

## 2.9.4

### ✨ Nuevo
- **Aprobar el PR desde la revisión:** si la última revisión pasó su Quality Gate de forma concluyente, puedes aprobar el pull request con un clic. Antes de enviar, CodeFlow te muestra con qué cuenta se aprobará, y la memoria de la revisión guarda quién aprobó, cuándo y con qué gate.
- **Métricas de revisión:** nueva pestaña con el Quality Gate por mes, los hallazgos nuevos por severidad, los hallazgos abiertos por repositorio, los falsos positivos por revisor y por categoría, y el costo por revisión. Se puede filtrar por repositorio y por fechas.
- **Deuda técnica:** ahora puedes marcar un hallazgo como deuda técnica aceptada, siempre con un motivo. Deja de contar para el gate, pero sigue visible en cada revisión y se da por saldado cuando una revisión lo encuentra corregido. Opcionalmente, cada revisión también revisa la deuda aceptada en otros PRs del mismo repositorio.
- **Reglas automáticas antes de la IA:** un primer análisis marca en las líneas agregadas secretos (siempre enmascarados), restos de depuración, tests enfocados, dependencias nuevas y archivos .env. Además hay reglas que revisan la configuración de entornos, cambios de esquema de base de datos sin migración, versiones de Node vulnerables o sin soporte, y dependencias que se pueden actualizar. Cada regla se activa o desactiva por separado, y ninguna puede hacer fallar una revisión.
- **Lo que el equipo decide en el PR ahora cuenta:** si el equipo cierra un hilo (por ejemplo como "won't fix") o responde "Falso positivo: …" en el PR, la siguiente revisión lo aplica sola. Si el veredicto no está claro, se te ofrece aplicarlo con un clic. También puedes reabrir un hallazgo.
- **Varios enlaces de PR a la vez:** pega varios enlaces (uno por línea, separados por comas o dentro de un texto) y ábrelos o revísalos todos juntos. Cada uno se abre en su propia pestaña.
- **Respaldos livianos:** incluir las carpetas de los repositorios ahora es opcional. Puedes elegir cuáles incluir y ver cuánto pesa cada una. Al restaurar, los repositorios que quedaron fuera se pueden clonar desde su remoto, uno a uno o todos a la vez, y vuelven a su rama.

### 🚀 Mejorado
- **Respaldos más pequeños:** los repositorios se guardan comprimidos. Ya no incluyen lo que ignora el .gitignore del repositorio ni los archivos .env locales; las plantillas como .env.example sí se incluyen, y todo lo que git versiona se incluye siempre.
- **Motor de revisión más ajustable:** aviso cuando la cobertura de código que publica el CI (Azure DevOps o GitLab) queda bajo un umbral, sin bloquear el gate. Calibración por repositorio: se pide más confianza en las categorías que el equipo descarta seguido. Y CodeFlow pregunta antes de revisar PRs de promoción entre ramas largas (develop → main, release/*).
- **Revisiones por enlace con memoria:** las revisiones de un PR sin clon local ahora se guardan por repositorio. Las iteraciones, el seguimiento de hilos y las marcas funcionan igual que en un proyecto, y si después clonas el repositorio, sus revisiones continúan desde ahí.
- **Re-revisiones más claras:** un hallazgo resuelto ahora muestra qué lo resolvió y el código que lo corrige. Los hallazgos nuevos sobre código que no cambió quedan marcados como "tardíos", y el informe trae una sección "Lo que está bien".

### 🐛 Corregido
- **Hilos cerrados por error:** un hallazgo ya no se marca como resuelto (ni se cierra su hilo en el PR) solo porque el modelo no lo repitió. Ahora un revisor tiene que confirmar que está corregido.
- **Índice de conocimiento:** ya no se pierde al usar "Liberar caché" ni con las limpiezas del sistema. "Vaciar índice" conserva los vectores ya calculados, así que no hay que esperar horas para volver a vectorizar. Además, la vectorización ya no se queda trabada con textos muy largos (por ejemplo SVG o base64 incrustados).
- **Clonar repositorios privados:** al clonar o sincronizar, si git no tiene credenciales o el remoto las rechaza, CodeFlow reintenta con la cuenta que conectaste para ese servidor.

### ⚠️ Importante
- Los respaldos hechos con esta versión no se pueden abrir en versiones anteriores de CodeFlow. Los respaldos antiguos se siguen importando sin problema.
