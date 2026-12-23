import { defineShortcuts } from "../shortcutTypes";

/**
 * The docs area's commands: Notas, Historias, Diagramas and the canvases (Arquitectura, Diseño,
 * Flujos, and the Mermaid preview). See `lib/shortcuts.ts` for the core ones and
 * `lib/shortcutTypes.ts` for what each field means.
 *
 * # Scopes, and why most of them are the view's
 *
 * A view's commands live in the view's scope (`notes`, `diagrams`…), which ranks *below* the `code`
 * scope Monaco adds on its own: ⌘F in a Mermaid source is Monaco's find, not the gallery's search.
 * Where a surface must win over Monaco — the note editor's formatting keys, a flow's code field —
 * it declares a scope of its own (`notes.editor`, `flows.code`) on its element, and the declared
 * scope ranks first.
 *
 * # Canvases
 *
 * `canvas` is the scope of the keys every canvas shares (zoom, undo, add a node, tidy, the
 * clipboard). Each canvas declares `canvas.<name>` on the element that takes the focus — the React
 * Flow pane, the Design surface, the Mermaid preview — so its bare keys (Tab, D, P, ⇧1) fire only
 * with that canvas focused, and never in a field inside it (the dispatcher's typing guard). The
 * canvas registers the handlers; one that is off screen is not asked.
 */
export const DOCS_SHORTCUTS = defineShortcuts([
  /* ---------------------------------------------------------------- Notas */
  {
    id: "notes.new",
    group: "notes",
    scope: "notes",
    label: { es: "Nueva nota", en: "New note" },
    defaultChord: "Mod+N",
  },
  {
    id: "notes.daily",
    group: "notes",
    scope: "notes",
    label: { es: "Nota del día", en: "Daily note" },
    defaultChord: "Mod+K D",
  },
  {
    id: "notes.search",
    group: "notes",
    scope: "notes",
    label: { es: "Buscar notas", en: "Search notes" },
    defaultChord: "Mod+P",
  },
  {
    id: "notes.searchContent",
    group: "notes",
    scope: "notes",
    label: { es: "Buscar en el contenido de las notas", en: "Search note contents" },
    defaultChord: "Mod+Shift+F",
  },
  {
    // In the view's scope, so it beats the global `editor.save` — which, from Notas, used to save
    // whichever file the Editor had open behind it as well.
    id: "notes.save",
    group: "notes",
    scope: "notes",
    label: { es: "Guardar la nota", en: "Save note" },
    defaultChord: "Mod+S",
  },
  {
    id: "notes.preview",
    group: "notes",
    scope: "notes",
    label: { es: "Vista previa", en: "Preview" },
    defaultChord: "Mod+Shift+V",
  },
  {
    id: "notes.previewSide",
    group: "notes",
    scope: "notes",
    label: { es: "Vista previa al lado", en: "Preview to the side" },
    defaultChord: "Mod+K V",
  },
  {
    id: "notes.outline",
    group: "notes",
    scope: "notes",
    label: { es: "Esquema de títulos", en: "Headings outline" },
    defaultChord: "Mod+Shift+O",
  },
  {
    id: "notes.ai",
    group: "notes",
    scope: "notes",
    label: { es: "Escribir con IA", en: "Write with AI" },
    defaultChord: "Mod+Shift+I",
  },
  {
    id: "notes.recordMeeting",
    group: "notes",
    scope: "notes",
    label: { es: "Grabar reunión", en: "Record meeting" },
    defaultChord: "Mod+Shift+R",
  },
  /*
   * The formatting marks, in the note editor's own scope: declared on the editor's column, so it
   * ranks above Monaco's `code` keys (⌘I, ⌘K…) and far above the global ⌘B that folds the sidebar.
   * The toolbar reads its hints from these.
   */
  {
    id: "notes.bold",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Negrita", en: "Bold" },
    defaultChord: "Mod+B",
  },
  {
    id: "notes.italic",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Cursiva", en: "Italic" },
    defaultChord: "Mod+I",
  },
  {
    id: "notes.link",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Enlace", en: "Link" },
    defaultChord: "Mod+K",
  },
  {
    id: "notes.strike",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Tachado", en: "Strikethrough" },
    defaultChord: "Mod+Shift+X",
  },
  {
    id: "notes.inlineCode",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Código en línea", en: "Inline code" },
    defaultChord: "Mod+E",
  },
  {
    // Typed, not pressed: Monaco's completion offers the notes after `[[` (`NoteMonaco`). Listed so
    // it can be found.
    id: "notes.reference",
    group: "notes",
    scope: "notes.editor",
    label: { es: "Referenciar una nota (escribiendo)", en: "Reference a note (while typing)" },
    defaultChord: "[ [",
    informational: true,
  },

  /* ------------------------------------------------------------- Historias */
  {
    id: "stories.nextMode",
    group: "stories",
    scope: "stories",
    label: { es: "Siguiente filtro de la lista (Todo, Redactar, Revisar, Wiki)", en: "Next list filter (All, Write, Review, Wiki)" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "stories.prevMode",
    group: "stories",
    scope: "stories",
    label: { es: "Filtro anterior de la lista", en: "Previous list filter" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    id: "stories.new",
    group: "stories",
    scope: "stories",
    label: { es: "Nuevo (historias, revisión o documento)", en: "New (stories, review or document)" },
    defaultChord: "Mod+N",
  },
  {
    id: "stories.find",
    group: "stories",
    scope: "stories",
    label: { es: "Buscar", en: "Search" },
    defaultChord: "Mod+F",
  },
  {
    id: "stories.ai",
    group: "stories",
    scope: "stories",
    label: { es: "Escribir con IA (wiki)", en: "Write with AI (wiki)" },
    defaultChord: "Mod+I",
  },
  {
    id: "stories.export",
    group: "stories",
    scope: "stories",
    label: { es: "Exportar el conjunto", en: "Export the set" },
    defaultChord: "Mod+Shift+S",
  },
  {
    id: "stories.copyFeature",
    group: "stories",
    scope: "stories",
    label: { es: "Copiar el feature", en: "Copy the feature" },
    defaultChord: "Mod+Shift+C",
  },
  {
    // What is still being typed. With nothing open it is taken and does nothing, rather than
    // reaching the global ⌘S and saving a file the Editor has open behind this view.
    id: "stories.save",
    group: "stories",
    scope: "stories",
    label: { es: "Guardar ahora", en: "Save now" },
    defaultChord: "Mod+S",
  },

  /* ------------------------------------------------------------- Diagramas */
  {
    id: "diagrams.new",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Nuevo diagrama", en: "New diagram" },
    defaultChord: "Mod+N",
  },
  {
    id: "diagrams.goTo",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Ir a un diagrama", en: "Go to a diagram" },
    defaultChord: "Mod+P",
  },
  {
    id: "diagrams.ai",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Dibujar con IA", en: "Draw with AI" },
    defaultChord: "Mod+I",
  },
  {
    id: "diagrams.export",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Exportar el diagrama", en: "Export the diagram" },
    defaultChord: "Mod+Shift+S",
  },
  {
    id: "diagrams.duplicate",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Duplicar el diagrama", en: "Duplicate the diagram" },
    defaultChord: "Mod+D",
  },
  {
    id: "diagrams.save",
    group: "diagrams",
    scope: "diagrams",
    label: { es: "Guardar el diagrama", en: "Save the diagram" },
    defaultChord: "Mod+S",
  },

  /* --------------------------------------------------------------- Lienzos */
  {
    id: "canvas.zoomIn",
    group: "canvas",
    scope: "canvas",
    label: { es: "Acercar", en: "Zoom in" },
    defaultChord: "Mod+=",
  },
  {
    id: "canvas.zoomOut",
    group: "canvas",
    scope: "canvas",
    label: { es: "Alejar", en: "Zoom out" },
    defaultChord: "Mod+-",
  },
  {
    // ⇧1 arrives as `!` on US, Spanish and Latin American keyboards alike.
    id: "canvas.zoomFit",
    group: "canvas",
    scope: "canvas",
    label: { es: "Encajar todo", en: "Zoom to fit" },
    defaultChord: "!",
  },
  {
    // ⇧0: `)` on a US keyboard, `=` on Spanish and Latin American ones. The `=` reading declines
    // without Shift, so a bare `=` on a US keyboard does nothing (see `isShiftedZero`).
    id: "canvas.zoom100",
    group: "canvas",
    scope: "canvas",
    label: { es: "Zoom al 100 %", en: "Zoom to 100%" },
    defaultChord: [")", "="],
  },
  {
    id: "canvas.undo",
    group: "canvas",
    scope: "canvas",
    label: { es: "Deshacer en el lienzo", en: "Undo on the canvas" },
    defaultChord: "Mod+Z",
  },
  {
    id: "canvas.redo",
    group: "canvas",
    scope: "canvas",
    label: { es: "Rehacer en el lienzo", en: "Redo on the canvas" },
    defaultChord: { mac: "Mod+Shift+Z", win: "Mod+Y" },
  },
  {
    id: "canvas.addNode",
    group: "canvas",
    scope: "canvas",
    label: { es: "Agregar nodo (Arquitectura, Flujos)", en: "Add a node (Architecture, Flows)" },
    defaultChord: "Tab",
  },
  {
    id: "canvas.tidy",
    group: "canvas",
    scope: "canvas",
    label: { es: "Ordenar el lienzo", en: "Tidy up the canvas" },
    defaultChord: "Alt+Shift+F",
  },
  {
    id: "canvas.duplicate",
    group: "canvas",
    scope: "canvas",
    label: { es: "Duplicar la selección", en: "Duplicate the selection" },
    defaultChord: "Mod+D",
  },
  {
    id: "canvas.copy",
    group: "canvas",
    scope: "canvas",
    label: { es: "Copiar la selección", en: "Copy the selection" },
    defaultChord: "Mod+C",
  },
  {
    id: "canvas.cut",
    group: "canvas",
    scope: "canvas",
    label: { es: "Cortar la selección", en: "Cut the selection" },
    defaultChord: "Mod+X",
  },
  {
    id: "canvas.paste",
    group: "canvas",
    scope: "canvas",
    label: { es: "Pegar en el lienzo", en: "Paste on the canvas" },
    defaultChord: "Mod+V",
  },
  {
    id: "canvas.selectAll",
    group: "canvas",
    scope: "canvas",
    label: { es: "Seleccionar todo el lienzo", en: "Select everything on the canvas" },
    defaultChord: "Mod+A",
  },

  // Arquitectura
  {
    id: "architecture.nextLens",
    group: "canvas",
    scope: "architecture",
    label: { es: "Arquitectura: siguiente lente", en: "Architecture: next lens" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "architecture.prevLens",
    group: "canvas",
    scope: "architecture",
    label: { es: "Arquitectura: lente anterior", en: "Architecture: previous lens" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },

  // Diseño. The editing keys are the view's, not the canvas's: they worked from anywhere in Diseño
  // outside a field before the registry, and still do. Only Enter / ⇧Enter need the canvas focused.
  {
    id: "design.nextMode",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: siguiente modo", en: "Design: next mode" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "design.prevMode",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: modo anterior", en: "Design: previous mode" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    id: "design.togglePanels",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: ocultar o mostrar los paneles", en: "Design: hide or show the panels" },
    defaultChord: ["Mod+.", "Mod+\\"],
  },
  {
    id: "design.prototype",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: abrir el prototipo", en: "Design: open the prototype" },
    defaultChord: "Mod+Alt+Enter",
  },
  {
    // Inside Diseño this wins over the global ⌥⌘K of the cheat sheet, which is still on `?`.
    id: "design.createComponent",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: crear componente", en: "Design: create component" },
    defaultChord: "Mod+Alt+K",
  },
  {
    id: "design.renameLayer",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: renombrar capa", en: "Design: rename layer" },
    defaultChord: "Mod+R",
  },
  {
    id: "design.undo",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: deshacer", en: "Design: undo" },
    defaultChord: "Mod+Z",
  },
  {
    id: "design.redo",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: rehacer", en: "Design: redo" },
    defaultChord: { mac: "Mod+Shift+Z", win: "Mod+Y" },
  },
  {
    id: "design.copy",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: copiar", en: "Design: copy" },
    defaultChord: "Mod+C",
  },
  {
    id: "design.cut",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: cortar", en: "Design: cut" },
    defaultChord: "Mod+X",
  },
  {
    id: "design.paste",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: pegar", en: "Design: paste" },
    defaultChord: "Mod+V",
  },
  {
    id: "design.duplicate",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: duplicar", en: "Design: duplicate" },
    defaultChord: "Mod+D",
  },
  {
    id: "design.selectAll",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: seleccionar todo", en: "Design: select all" },
    defaultChord: "Mod+A",
  },
  {
    // By character: ⌘] is the key that types `]` on the user's layout, whatever its position.
    id: "design.bringForward",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: traer adelante", en: "Design: bring forward" },
    defaultChord: "Mod+]",
  },
  {
    id: "design.sendBackward",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: enviar atrás", en: "Design: send backward" },
    defaultChord: "Mod+[",
  },
  {
    // Figma's ⌥⌘] — ⇧⌘] cannot be written as a chord (⇧ on a symbol is part of the character).
    id: "design.bringToFront",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: traer al frente", en: "Design: bring to front" },
    defaultChord: "Mod+Alt+]",
  },
  {
    id: "design.sendToBack",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: enviar al fondo", en: "Design: send to back" },
    defaultChord: "Mod+Alt+[",
  },
  {
    id: "design.frameSelection",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: enmarcar la selección", en: "Design: frame the selection" },
    defaultChord: "Mod+Alt+G",
  },
  {
    id: "design.ungroup",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: sacar del marco", en: "Design: take out of the frame" },
    defaultChord: "Mod+Shift+G",
  },
  {
    id: "design.toolSelect",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: herramienta seleccionar", en: "Design: select tool" },
    defaultChord: "V",
  },
  {
    id: "design.toolFrame",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: herramienta marco", en: "Design: frame tool" },
    defaultChord: ["F", "A"],
  },
  {
    id: "design.toolRect",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: herramienta rectángulo", en: "Design: rectangle tool" },
    defaultChord: "R",
  },
  {
    id: "design.toolEllipse",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: herramienta elipse", en: "Design: ellipse tool" },
    defaultChord: "O",
  },
  {
    id: "design.toolText",
    group: "canvas",
    scope: "design",
    label: { es: "Diseño: herramienta texto", en: "Design: text tool" },
    defaultChord: "T",
  },
  {
    id: "design.selectChildren",
    group: "canvas",
    scope: "canvas.design",
    label: { es: "Diseño: seleccionar los hijos (o editar el texto)", en: "Design: select the children (or edit the text)" },
    defaultChord: "Enter",
  },
  {
    id: "design.selectParent",
    group: "canvas",
    scope: "canvas.design",
    label: { es: "Diseño: seleccionar el padre", en: "Design: select the parent" },
    defaultChord: "Shift+Enter",
  },

  // Flujos
  {
    id: "flows.run",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: ejecutar (o probar el nodo abierto)", en: "Flows: run (or test the open node)" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "flows.testNode",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: probar el nodo", en: "Flows: test the node" },
    defaultChord: "Mod+Shift+Enter",
  },
  {
    id: "flows.save",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: guardar", en: "Flows: save" },
    defaultChord: "Mod+S",
  },
  {
    id: "flows.find",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: buscar en el lienzo", en: "Flows: find on the canvas" },
    defaultChord: "Mod+F",
  },
  {
    id: "flows.nextMode",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: siguiente pestaña (editor, ejecuciones, pruebas)", en: "Flows: next tab (editor, executions, tests)" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "flows.prevMode",
    group: "canvas",
    scope: "flows",
    label: { es: "Flujos: pestaña anterior", en: "Flows: previous tab" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    id: "flows.disableNode",
    group: "canvas",
    scope: "canvas.flows",
    label: { es: "Flujos: desactivar o activar el nodo", en: "Flows: disable or enable the node" },
    defaultChord: "D",
  },
  {
    id: "flows.pinOutput",
    group: "canvas",
    scope: "canvas.flows",
    label: { es: "Flujos: fijar o soltar la salida del nodo", en: "Flows: pin or unpin the node's output" },
    defaultChord: "P",
  },
  {
    id: "flows.addNote",
    group: "canvas",
    scope: "canvas.flows",
    label: { es: "Flujos: agregar una nota", en: "Flows: add a note" },
    defaultChord: "Shift+S",
  },
]);

/**
 * Whether a keystroke that reached `canvas.zoom100` is really ⇧0. Its `=` binding is ⇧0 on Spanish
 * and Latin American keyboards; on a US keyboard `=` is a key of its own, and pressing it bare must
 * not reset the zoom. Handlers return `false` (decline) when this says no.
 */
export function isShiftedZero(event: KeyboardEvent): boolean {
  return event.key !== "=" || event.shiftKey;
}
