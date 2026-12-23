/**
 * The manual of Especificación: how to work with it and what it does not do. Static, not stored per
 * workspace, picked by the app's language.
 */

export const STORIES_GUIDE_ES = `# Especificación — Manual

Una sola lista reúne lo que tienes en el espacio de trabajo: **conjuntos de historias**, **revisiones** de ítems del tablero y **documentos** de la wiki. Cada fila dice en qué está. Los filtros **Redactar**, **Revisar** y **Wiki** muestran solo un tipo.

Sin nada abierto, el inicio muestra lo que espera por ti y las tres formas de empezar. **Nuevo** (\`Ctrl/⌘+N\`) ofrece lo mismo.

## Escribir historias

Un conjunto tiene cinco pasos. Puedes saltar a cualquiera cuando quieras.

1. **Fuente** — pega un texto o un enlace, suelta un archivo, o elige páginas de la wiki o archivos del repositorio. Si el enlace es de un ítem del tablero, te ofrece revisarlo. Aquí también van las indicaciones para la IA.
2. **Preguntas** — lo que el documento no aclara. Responde lo que sepas, o agrega aclaraciones propias, y **Actualizar historias** las usa.
3. **Historias** — una a la vez, con su texto, sus criterios y sus pruebas. Todo se guarda solo mientras escribes.
4. **Comprobar** — compara cada criterio con el código de los repositorios que elijas: ya existe, está a medias, falta o no se pudo determinar, con el archivo y la línea. Es opcional.
5. **Publicar** — eliges el tablero y ves qué se publica. Cada historia dice si salió bien; si una falla, reintentas solo esa.

**Generar de nuevo** muestra qué historias se reemplazan y cuáles conservar. Las que editaste o escribiste a mano vienen marcadas para conservarse, las publicadas no se tocan, y después puedes **volver a las anteriores** mientras la app siga abierta.

La **calidad de redacción** es una comprobación local, sin IA: que la historia tenga sus partes, que un escenario no tenga dos «Cuando», que haya criterios.

Los criterios se exportan como **archivo \`.feature\`** de Cucumber, dentro del repositorio si quieres.

### De la historia a la prueba

Cada historia abierta tiene una parte **Pruebas**, junto a sus criterios.

1. **Generar casos** propone casos por cada criterio — unitarios, de integración, de punta a punta o manuales. Son propuestas: cada una se acepta, se edita o se descarta, y también puedes escribir un caso a mano.
2. **Escribir la prueba** le pasa un caso aceptado al chat del repositorio, que la escribe con Playwright, Vitest o Jest siguiendo las convenciones del repositorio. Si el repositorio prueba con otra cosa, lo dice. El archivo se encuentra solo, por una marca en un comentario, o lo indicas tú.
3. **Correr** ejecuta el archivo de un caso, o los de toda la historia, y guarda el resultado como evidencia: aparece en la «Verificación» de la historia en Hilo y en Revisor › «Estado del commit».
4. Un caso **manual** lo marcas tú como pasa o falla, con una nota. Queda registrado como marcado por una persona.
5. **Reportar defecto**, desde un caso que falla, crea el ticket en el tablero del conjunto con la historia, el criterio, los pasos y la salida, y lo vincula a la historia y al commit.

Un resultado vale para el commit en que corrió: después de un commit nuevo, el caso dice «pasó en un commit anterior» y el criterio vuelve a «sin probar en este commit» hasta que lo corras otra vez. Un criterio sin casos aceptados aparece como «sin cubrir».

## Revisar un ítem

Para historias, bugs o cualquier ítem que ya esté en el tablero.

1. Búscalo, elige uno asignado a ti, o pega su enlace o su número.
2. Elige qué lee la IA: repositorios y notas del espacio. Sin repositorios, revisa solo el texto.
3. Pide propuestas de **descripción**, **criterios** o **tareas**. A la izquierda está lo que tiene el tablero y a la derecha la propuesta.
4. Acepta, edita o descarta cada una. También puedes escribir las tuyas.
5. **Revisar y publicar** muestra qué va a cambiar. Solo se publica lo que marques.

Si alguien cambió el ítem en el tablero después de que lo leíste, te avisa antes de escribir. Puedes traer lo nuevo o reemplazarlo.

## Documentar

Un documento se escribe en blanco o con la IA, que lee el código:

- **Repositorio** — cómo se levanta, se configura y se despliega una cosa.
- **Workspace** — cómo encajan varios repositorios. Se escribe a partir de sus documentos, no del código.

También puedes traer una página que ya existe. Se guarda solo, y al publicar eliges la página de la wiki una vez. **Crear historias** abre un conjunto con ese texto como fuente.

## Deshacer

Eliminar no pregunta: aparece un aviso con **Deshacer** durante unos segundos. En el tablero y en la wiki no se borra nada.

## Límites — léelos

**Los criterios se publican todos juntos.** En el tablero son un solo campo: publicar escribe la lista completa como la ves. Un criterio que quites desaparece del ítem. Las tareas se crean como ítems hijos y nunca se borran.

**Ninguna corrida ve dos repositorios a la vez.** Se leen de a uno y los hallazgos se juntan. Una inconsistencia **entre** repositorios no se detecta así.

**La IA lee el repositorio, nunca lo modifica.** Si un agente lo está usando, la corrida espera o te avisa.

**Un bug guarda su texto en «Pasos para reproducir»** en Azure DevOps, no en la descripción. La revisión usa el campo correcto.

**Una historia publicada no se vuelve a crear.** Si la editas después, **Actualizar en el tablero** muestra qué cambia y la actualiza.

**Publicar en la wiki reemplaza la página.** Si alguien la editó desde la última vez, no se escribe nada y tú eliges qué versión queda.

**La IA se equivoca.** El archivo y la línea están para que lo compruebes.`;

export const STORIES_GUIDE_EN = `# Specification — Manual

One list holds what you have in the workspace: **sets of stories**, **reviews** of board items and wiki **documents**. Each row says where it stands. The **Write**, **Review** and **Wiki** filters show one kind only.

With nothing open, the home screen shows what is waiting for you and the three ways to begin. **New** (\`Ctrl/⌘+N\`) offers the same.

## Write stories

A set has five steps. You can jump to any of them at any time.

1. **Source** — paste a text or a link, drop a file, or choose wiki pages or repository files. If the link is a board item, it offers to review it. Instructions for the AI go here too.
2. **Questions** — what the document leaves open. Answer what you know, or add clarifications of your own, and **Update stories** uses them.
3. **Stories** — one at a time, with its text, its criteria and its tests. Everything saves itself as you type.
4. **Check** — compares each criterion with the code of the repositories you choose: already there, half done, missing or undetermined, with the file and line. It is optional.
5. **Publish** — you choose the board and see what gets published. Each story says how it went; if one fails, you retry only that one.

**Generate again** shows which stories are replaced and which are kept. The ones you edited or wrote by hand come ticked to be kept, published ones are not touched, and afterwards you can **go back to the earlier ones** while the app stays open.

The **writing quality** is a local check, with no AI: that the story has its parts, that a scenario does not carry two "When" steps, that there are criteria.

Criteria export as a Cucumber **\`.feature\` file**, inside the repository if you want.

### From the story to the test

Every open story has a **Tests** part, beside its criteria.

1. **Generate cases** proposes cases for each criterion — unit, integration, end to end or manual. They are proposals: each one is accepted, edited or discarded, and you can also write a case by hand.
2. **Write the test** hands an accepted case to the repository's chat, which writes it with Playwright, Vitest or Jest following the repository's conventions. When the repository tests with something else, it says so. The file is found by itself, by a marker in a comment, or you name it.
3. **Run** runs one case's file, or those of the whole story, and keeps the result as evidence: it shows in the story's «Verification» in Thread and in Reviewer › «Commit status».
4. A **manual** case is marked passed or failed by you, with a note. It is kept as marked by a person.
5. **Report defect**, from a failing case, creates the ticket on the set's board with the story, the criterion, the steps and the output, and links it to the story and the commit.

A result holds for the commit it ran on: after a new commit the case says «passed on an earlier commit» and the criterion goes back to «not proved on this commit» until you run it again. A criterion with no accepted case shows as «not covered».

## Review an item

For stories, bugs, or any item already on the board.

1. Search for it, pick one assigned to you, or paste its link or number.
2. Choose what the AI reads: repositories and workspace notes. With no repositories, it reviews the text alone.
3. Ask for proposals of **description**, **criteria** or **tasks**. The left side is what the board has and the right side is the proposal.
4. Accept, edit or discard each one. You can also write your own.
5. **Review and publish** shows what will change. Only what you tick is published.

If somebody changed the item on the board after you read it, you are told before anything is written. You can bring in the new version or replace it.

## Document

A document starts blank or is written by the AI, which reads the code:

- **Repository** — how one thing is run, configured and deployed.
- **Workspace** — how several repositories fit together. It is written from their documents, not from code.

You can also bring in a page that already exists. It saves itself, and you choose its wiki page once, when publishing. **Create stories** opens a set with that text as its source.

## Undo

Deleting does not ask: a notice with **Undo** stays for a few seconds. Nothing is deleted from the board or the wiki.

## Limits — read them

**Criteria are published all together.** On the board they are a single field: publishing writes the whole list as you see it. A criterion you remove disappears from the item. Tasks are created as child items and are never deleted.

**No run ever sees two repositories at once.** They are read one at a time and the findings are put together. An inconsistency **between** repositories is not found this way.

**The AI reads the repository and never changes it.** If an agent is using it, the run waits or tells you.

**A bug keeps its text in "Repro Steps"** on Azure DevOps, not in the description. The review uses the right field.

**A published story is not created again.** If you edit it later, **Update on the board** shows what changes and updates it.

**Publishing to the wiki replaces the page.** If somebody edited it since the last time, nothing is written and you choose which version stays.

**The AI makes mistakes.** The file and line are there for you to check.`;
