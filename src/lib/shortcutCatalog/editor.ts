import { defineShortcuts } from "../shortcutTypes";

/**
 * The editor area's commands: the code (Monaco), the Editor's own chrome, the explorer, the debugger,
 * notebooks and the terminal. See `lib/shortcuts.ts` for the core ones (`editor.save`,
 * `editor.closeTab`, `editor.find`, `debug.*`, …) and `lib/shortcutTypes.ts` for what each field
 * means.
 *
 * The keys are VS Code's, on purpose and nearly everywhere: the user asked for the editor to behave
 * as close to it as possible, and the people who reach for these keys learnt them there.
 *
 * # Scopes
 *
 * - `code`: inside a Monaco editor (the dispatcher adds it on its own). A command here with a
 *   `monacoCommand` is triggered on the focused editor. Monaco's own built-in ids work on every
 *   editor in the app; a `cf-…` id is one only the Editor's panes register (`EditorPane`), so in the
 *   SQL console, a request body or a notebook cell the key falls through to whatever that host binds
 *   itself — which is why ⌘Enter, ⌘⇧Enter and ⌥⌘Enter go through `cf-…` wrappers here.
 * - `editor`: the Editor view (tabs, groups, panels) — handlers in `EditorView`.
 * - `explorer`: the file tree, declared on its root (`FileTree`).
 * - `notebook` / `notebook.command`: a Jupyter notebook, and its list in command mode (`NotebookView`).
 * - `terminal`: inside xterm (added by the dispatcher). Handlers in `TerminalPane`.
 *
 * # ⌘K
 *
 * Inside Monaco the dispatcher takes ⌘K as the start of a sequence, ahead of Monaco's own table — so
 * every ⌘K chord the editor answers has to be listed here, or it stops working. The ones VS Code
 * users press are.
 */
export const EDITOR_SHORTCUTS = defineShortcuts([
  // ── ESLint ──────────────────────────────────────────────────────────────────────────────────
  {
    // No chord of its own: it is in the lightbulb, the status line's ESLint menu and this list, and
    // "fix on save" covers the habit. Anyone who wants one records it in Settings.
    id: "editor.eslintFixAll",
    group: "editor",
    scope: "code",
    label: { es: "Corregir todo con ESLint", en: "Fix all with ESLint" },
    defaultChord: null,
    monacoCommand: "cf-eslint-fix-all",
  },
  // ── Navigation in the code ───────────────────────────────────────────────────────────────────
  {
    id: "editor.goToSymbolInFile",
    group: "editor",
    scope: "code",
    label: { es: "Ir a símbolo del archivo", en: "Go to symbol in file" },
    defaultChord: "Mod+Shift+O",
    monacoCommand: "editor.action.quickOutline",
  },
  {
    id: "editor.findNext",
    group: "editor",
    scope: "code",
    label: { es: "Buscar siguiente", en: "Find next" },
    defaultChord: { mac: "Mod+G", win: "F3" },
    monacoCommand: "editor.action.nextMatchFindAction",
  },
  {
    id: "editor.findPrevious",
    group: "editor",
    scope: "code",
    label: { es: "Buscar anterior", en: "Find previous" },
    defaultChord: { mac: "Mod+Shift+G", win: "Shift+F3" },
    monacoCommand: "editor.action.previousMatchFindAction",
  },
  {
    id: "editor.replace",
    group: "editor",
    scope: "code",
    label: { es: "Reemplazar", en: "Replace" },
    defaultChord: { mac: "Mod+Alt+F", win: "Mod+H" },
    monacoCommand: "editor.action.startFindReplaceAction",
  },
  {
    id: "editor.goToDefinition",
    group: "editor",
    scope: "code",
    label: { es: "Ir a la definición", en: "Go to definition" },
    defaultChord: "F12",
    monacoCommand: "editor.action.revealDefinition",
  },
  {
    id: "editor.peekDefinition",
    group: "editor",
    scope: "code",
    label: { es: "Ver la definición", en: "Peek definition" },
    defaultChord: "Alt+F12",
    monacoCommand: "editor.action.peekDefinition",
  },
  {
    id: "editor.definitionAside",
    group: "editor",
    scope: "code",
    label: { es: "Abrir la definición al lado", en: "Open definition to the side" },
    defaultChord: "Mod+K F12",
    monacoCommand: "editor.action.revealDefinitionAside",
  },
  {
    id: "editor.goToReferences",
    group: "editor",
    scope: "code",
    label: { es: "Ir a las referencias", en: "Go to references" },
    defaultChord: "Shift+F12",
    monacoCommand: "editor.action.goToReferences",
  },
  {
    id: "editor.goToImplementation",
    group: "editor",
    scope: "code",
    label: { es: "Ir a las implementaciones", en: "Go to implementations" },
    defaultChord: "Mod+F12",
    monacoCommand: "editor.action.goToImplementation",
  },
  {
    id: "editor.callHierarchy",
    group: "editor",
    scope: "code",
    label: { es: "Jerarquía de llamadas", en: "Call hierarchy" },
    defaultChord: "Alt+Shift+H",
    monacoCommand: "cf-call-hierarchy",
  },
  {
    id: "editor.jumpToBracket",
    group: "editor",
    scope: "code",
    label: { es: "Saltar al corchete", en: "Go to bracket" },
    defaultChord: "Mod+|",
    monacoCommand: "editor.action.jumpToBracket",
  },
  {
    id: "editor.nextProblem",
    group: "editor",
    scope: "code",
    label: { es: "Siguiente problema", en: "Next problem" },
    defaultChord: "F8",
    monacoCommand: "editor.action.marker.nextInFiles",
  },
  {
    id: "editor.prevProblem",
    group: "editor",
    scope: "code",
    label: { es: "Problema anterior", en: "Previous problem" },
    defaultChord: "Shift+F8",
    monacoCommand: "editor.action.marker.prevInFiles",
  },
  {
    id: "editor.showHover",
    group: "editor",
    scope: "code",
    label: { es: "Mostrar la información del símbolo", en: "Show hover" },
    defaultChord: "Mod+K Mod+I",
    monacoCommand: "editor.action.showHover",
  },

  // ── Editing ──────────────────────────────────────────────────────────────────────────────────
  {
    // Through our own action: ⌘Enter is what the SQL console, a request body, a flow field and a
    // notebook cell run with, and a `cf-…` id is one only the Editor's panes have, so there the key
    // falls through to them.
    id: "editor.insertLineBelow",
    group: "editor",
    scope: "code",
    label: { es: "Insertar línea abajo", en: "Insert line below" },
    defaultChord: "Mod+Enter",
    monacoCommand: "cf-insert-line-after",
  },
  {
    id: "editor.insertLineAbove",
    group: "editor",
    scope: "code",
    label: { es: "Insertar línea arriba", en: "Insert line above" },
    defaultChord: "Mod+Shift+Enter",
    monacoCommand: "cf-insert-line-before",
  },
  {
    id: "editor.copyLineUp",
    group: "editor",
    scope: "code",
    label: { es: "Copiar línea arriba", en: "Copy line up" },
    defaultChord: "Alt+Shift+ArrowUp",
    monacoCommand: "editor.action.copyLinesUpAction",
  },
  {
    id: "editor.copyLineDown",
    group: "editor",
    scope: "code",
    label: { es: "Copiar línea abajo", en: "Copy line down" },
    defaultChord: "Alt+Shift+ArrowDown",
    monacoCommand: "editor.action.copyLinesDownAction",
  },
  {
    // Characters, not positions: `]` is ⌥ of another key on a Latin American Mac, and this is what
    // makes ⌘] indent there too (Monaco's own binding looked for the US key and found nothing).
    id: "editor.indent",
    group: "editor",
    scope: "code",
    label: { es: "Indentar", en: "Indent line" },
    defaultChord: "Mod+]",
    monacoCommand: "editor.action.indentLines",
  },
  {
    id: "editor.outdent",
    group: "editor",
    scope: "code",
    label: { es: "Desindentar", en: "Outdent line" },
    defaultChord: "Mod+[",
    monacoCommand: "editor.action.outdentLines",
  },
  {
    // ⌥⇧A is read by position under Option, so it works on a Spanish Mac too, where it types `Å`.
    id: "editor.blockComment",
    group: "editor",
    scope: "code",
    label: { es: "Comentar bloque", en: "Toggle block comment" },
    defaultChord: "Alt+Shift+A",
    monacoCommand: "editor.action.blockComment",
  },
  {
    id: "editor.addComment",
    group: "editor",
    scope: "code",
    label: { es: "Comentar líneas", en: "Add line comment" },
    defaultChord: "Mod+K Mod+C",
    monacoCommand: "editor.action.addCommentLine",
  },
  {
    id: "editor.removeComment",
    group: "editor",
    scope: "code",
    label: { es: "Descomentar líneas", en: "Remove line comment" },
    defaultChord: "Mod+K Mod+U",
    monacoCommand: "editor.action.removeCommentLine",
  },
  {
    id: "editor.formatSelection",
    group: "editor",
    scope: "code",
    label: { es: "Formatear la selección", en: "Format selection" },
    defaultChord: "Mod+K Mod+F",
    monacoCommand: "editor.action.formatSelection",
  },
  {
    id: "editor.trimWhitespace",
    group: "editor",
    scope: "code",
    label: { es: "Quitar espacios al final", en: "Trim trailing whitespace" },
    defaultChord: "Mod+K Mod+X",
    monacoCommand: "editor.action.trimTrailingWhitespace",
  },
  {
    id: "editor.triggerSuggest",
    group: "editor",
    scope: "code",
    label: { es: "Sugerencias", en: "Trigger suggest" },
    // ⌥Esc beside ⌃Space on the Mac, because ⌃Space is usually the system's input-source switch.
    defaultChord: { mac: ["Ctrl+Space", "Alt+Escape"], win: "Mod+Space" },
    monacoCommand: "editor.action.triggerSuggest",
  },
  {
    // No key: Monaco's ⌘⇧Space is dictation's here (`dictation.toggle`), and taken off Monaco's own
    // table in `lib/monacoSetup` so it reaches it. Assignable, and in the palette.
    id: "editor.parameterHints",
    group: "editor",
    scope: "code",
    label: { es: "Mostrar los parámetros", en: "Trigger parameter hints" },
    defaultChord: null,
    monacoCommand: "editor.action.triggerParameterHints",
  },
  {
    id: "editor.quickFix",
    group: "editor",
    scope: "code",
    label: { es: "Arreglo rápido", en: "Quick fix" },
    defaultChord: "Mod+.",
    monacoCommand: "editor.action.quickFix",
  },
  {
    id: "editor.renameSymbol",
    group: "editor",
    scope: "code",
    label: { es: "Renombrar símbolo", en: "Rename symbol" },
    defaultChord: "F2",
    monacoCommand: "editor.action.rename",
  },

  // ── Selection and cursors ────────────────────────────────────────────────────────────────────
  {
    // ⌘L inside the code; everywhere else it is the chat (`chat.focusComposer`). The more specific
    // scope wins, so neither has to know about the other.
    id: "editor.expandLineSelection",
    group: "editor",
    scope: "code",
    label: { es: "Seleccionar línea", en: "Expand line selection" },
    defaultChord: "Mod+L",
    monacoCommand: "expandLineSelection",
  },
  {
    id: "editor.selectAllOccurrences",
    group: "editor",
    scope: "code",
    label: { es: "Seleccionar todas las coincidencias", en: "Select all occurrences" },
    defaultChord: ["Mod+Shift+L", "Mod+F2"],
    monacoCommand: "editor.action.selectHighlights",
  },
  {
    id: "editor.cursorAbove",
    group: "editor",
    scope: "code",
    label: { es: "Cursor arriba", en: "Add cursor above" },
    defaultChord: "Mod+Alt+ArrowUp",
    monacoCommand: "editor.action.insertCursorAbove",
  },
  {
    id: "editor.cursorBelow",
    group: "editor",
    scope: "code",
    label: { es: "Cursor abajo", en: "Add cursor below" },
    defaultChord: "Mod+Alt+ArrowDown",
    monacoCommand: "editor.action.insertCursorBelow",
  },
  {
    id: "editor.expandSelection",
    group: "editor",
    scope: "code",
    label: { es: "Ampliar selección", en: "Expand selection" },
    defaultChord: { mac: "Mod+Ctrl+Shift+ArrowRight", win: "Alt+Shift+ArrowRight" },
    monacoCommand: "editor.action.smartSelect.expand",
  },
  {
    id: "editor.shrinkSelection",
    group: "editor",
    scope: "code",
    label: { es: "Reducir selección", en: "Shrink selection" },
    defaultChord: { mac: "Mod+Ctrl+Shift+ArrowLeft", win: "Alt+Shift+ArrowLeft" },
    monacoCommand: "editor.action.smartSelect.shrink",
  },

  // ── Folding ──────────────────────────────────────────────────────────────────────────────────
  {
    id: "editor.fold",
    group: "editor",
    scope: "code",
    label: { es: "Plegar", en: "Fold" },
    // ⇧ on a bracket is a brace, which is how Windows reads Ctrl+Shift+[.
    defaultChord: { mac: "Mod+Alt+[", win: "Mod+{" },
    monacoCommand: "editor.fold",
  },
  {
    id: "editor.unfold",
    group: "editor",
    scope: "code",
    label: { es: "Desplegar", en: "Unfold" },
    defaultChord: { mac: "Mod+Alt+]", win: "Mod+}" },
    monacoCommand: "editor.unfold",
  },
  {
    id: "editor.foldAll",
    group: "editor",
    scope: "code",
    label: { es: "Plegar todo", en: "Fold all" },
    defaultChord: "Mod+K Mod+0",
    monacoCommand: "editor.foldAll",
  },
  {
    id: "editor.unfoldAll",
    group: "editor",
    scope: "code",
    label: { es: "Desplegar todo", en: "Unfold all" },
    defaultChord: "Mod+K Mod+J",
    monacoCommand: "editor.unfoldAll",
  },
  {
    id: "editor.toggleFold",
    group: "editor",
    scope: "code",
    label: { es: "Plegar o desplegar", en: "Toggle fold" },
    defaultChord: "Mod+K Mod+L",
    monacoCommand: "editor.toggleFold",
  },

  // ── Running and debugging from the code ──────────────────────────────────────────────────────
  {
    id: "editor.toggleBreakpoint",
    group: "editor",
    scope: "code",
    label: { es: "Punto de interrupción", en: "Toggle breakpoint" },
    defaultChord: "F9",
    monacoCommand: "cf-toggle-breakpoint",
  },
  {
    id: "editor.runSelectionInTerminal",
    group: "editor",
    scope: "code",
    label: { es: "Ejecutar la selección en la terminal", en: "Run selection in terminal" },
    defaultChord: "Mod+Alt+Enter",
    monacoCommand: "cf-run-in-terminal",
  },
  {
    id: "editor.runTestAtCursor",
    group: "editor",
    scope: "code",
    label: { es: "Correr el test en el cursor", en: "Run test at cursor" },
    defaultChord: "Mod+; C",
    monacoCommand: "cf-run-test-at",
  },
  {
    id: "editor.runTestFile",
    group: "editor",
    scope: "code",
    label: { es: "Correr los tests del archivo", en: "Run tests in file" },
    defaultChord: "Mod+; F",
    monacoCommand: "cf-run-test-file",
  },
  {
    id: "editor.runTestLast",
    group: "editor",
    scope: "code",
    label: { es: "Correr de nuevo el último test", en: "Rerun last test run" },
    defaultChord: "Mod+; L",
    monacoCommand: "cf-run-test-last",
  },

  // ── The Editor's chrome: tabs, groups, files ─────────────────────────────────────────────────
  {
    id: "editor.markdownPreview",
    group: "editor",
    scope: "editor",
    label: { es: "Vista previa de Markdown", en: "Markdown preview" },
    defaultChord: "Mod+Shift+V",
  },
  {
    id: "editor.changeLanguage",
    group: "editor",
    scope: "editor",
    label: { es: "Cambiar el lenguaje del archivo", en: "Change language mode" },
    defaultChord: "Mod+K M",
  },
  {
    id: "editor.closeAll",
    group: "editor",
    scope: "editor",
    label: { es: "Cerrar todas las pestañas", en: "Close all tabs" },
    defaultChord: "Mod+K Mod+W",
  },
  {
    id: "editor.closeOthers",
    group: "editor",
    scope: "editor",
    label: { es: "Cerrar las demás pestañas", en: "Close other tabs" },
    defaultChord: "Mod+Alt+T",
  },
  {
    id: "editor.closeSaved",
    group: "editor",
    scope: "editor",
    label: { es: "Cerrar las pestañas guardadas", en: "Close saved tabs" },
    defaultChord: "Mod+K U",
  },
  {
    id: "editor.pinTab",
    group: "editor",
    scope: "editor",
    label: { es: "Fijar o soltar la pestaña", en: "Pin or unpin tab" },
    defaultChord: "Mod+K Shift+Enter",
  },
  {
    id: "editor.copyPath",
    group: "editor",
    scope: "editor",
    label: { es: "Copiar la ruta del archivo", en: "Copy path of active file" },
    defaultChord: { mac: "Mod+Alt+C", win: "Alt+Shift+C" },
  },
  {
    id: "editor.copyRelativePath",
    group: "editor",
    scope: "editor",
    label: { es: "Copiar la ruta relativa", en: "Copy relative path of active file" },
    defaultChord: { mac: "Mod+Alt+Shift+C", win: "Mod+K Mod+Shift+C" },
  },
  {
    id: "editor.revealInFinder",
    group: "editor",
    scope: "editor",
    label: { es: "Mostrar el archivo en Finder o el Explorador", en: "Reveal active file in Finder / Explorer" },
    defaultChord: "Mod+K R",
  },
  {
    id: "editor.focusLeftGroup",
    group: "editor",
    scope: "editor",
    label: { es: "Ir a la mitad izquierda del editor", en: "Focus left editor group" },
    defaultChord: "Mod+K Mod+ArrowLeft",
  },
  {
    id: "editor.focusRightGroup",
    group: "editor",
    scope: "editor",
    label: { es: "Ir a la mitad derecha del editor", en: "Focus right editor group" },
    defaultChord: "Mod+K Mod+ArrowRight",
  },

  // ── The explorer ─────────────────────────────────────────────────────────────────────────────
  // Only with the focus in the tree (`data-shortcut-scope="explorer"` on `FileTree`), so ⌘C and ⌘V
  // go on copying text everywhere else.
  {
    id: "explorer.copy",
    group: "editor",
    scope: "explorer",
    label: { es: "Copiar los archivos seleccionados", en: "Copy selected files" },
    defaultChord: "Mod+C",
  },
  {
    id: "explorer.cut",
    group: "editor",
    scope: "explorer",
    label: { es: "Cortar los archivos seleccionados", en: "Cut selected files" },
    defaultChord: "Mod+X",
  },
  {
    id: "explorer.paste",
    group: "editor",
    scope: "explorer",
    label: { es: "Pegar archivos", en: "Paste files" },
    defaultChord: "Mod+V",
  },
  {
    id: "explorer.collapseAll",
    group: "editor",
    scope: "explorer",
    label: { es: "Plegar todas las carpetas", en: "Collapse folders in explorer" },
    defaultChord: "Mod+K Mod+0",
  },

  // ── Notebooks ────────────────────────────────────────────────────────────────────────────────
  {
    id: "notebook.runAll",
    group: "editor",
    scope: "notebook",
    label: { es: "Notebook: ejecutar todo", en: "Notebook: run all" },
    defaultChord: "Mod+Shift+Enter",
  },
  // Jupyter's command mode: the list has the focus, not a cell's editor. Bare letters there, which
  // the dispatcher keeps away from text fields and from the cells' editors on its own.
  {
    id: "notebook.interrupt",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: interrumpir", en: "Notebook: interrupt kernel" },
    defaultChord: "I I",
  },
  {
    id: "notebook.restart",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: reiniciar el kernel", en: "Notebook: restart kernel" },
    defaultChord: "0 0",
  },
  {
    id: "notebook.insertAbove",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: celda arriba", en: "Notebook: insert cell above" },
    defaultChord: "A",
  },
  {
    id: "notebook.insertBelow",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: celda abajo", en: "Notebook: insert cell below" },
    defaultChord: "B",
  },
  {
    id: "notebook.deleteCell",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: borrar la celda", en: "Notebook: delete cell" },
    defaultChord: "D D",
  },
  {
    id: "notebook.undoDelete",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: deshacer el borrado", en: "Notebook: undo cell deletion" },
    defaultChord: "Z",
  },
  {
    id: "notebook.toMarkdown",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: celda a Markdown", en: "Notebook: change cell to Markdown" },
    defaultChord: "M",
  },
  {
    id: "notebook.toCode",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: celda a código", en: "Notebook: change cell to code" },
    defaultChord: "Y",
  },
  {
    id: "notebook.toRaw",
    group: "editor",
    scope: "notebook.command",
    label: { es: "Notebook: celda sin formato", en: "Notebook: change cell to raw" },
    defaultChord: "R",
  },

  // ── The terminal ─────────────────────────────────────────────────────────────────────────────
  // Live with the focus in xterm, taken in the capture phase ahead of xterm itself — which is what
  // lets ⌘K clear here while it starts a sequence everywhere else.
  {
    id: "terminal.find",
    group: "terminal",
    scope: "terminal",
    label: { es: "Buscar en la terminal", en: "Find in terminal" },
    defaultChord: "Mod+F",
  },
  {
    id: "terminal.clear",
    group: "terminal",
    scope: "terminal",
    label: { es: "Limpiar la terminal", en: "Clear terminal" },
    // Not Ctrl+K on Windows: that is the line editor's "kill to end of line".
    defaultChord: { mac: "Mod+K", win: "Mod+Shift+K" },
  },
  {
    // `+` too, which is the unshifted key on the Spanish and German layouts. A `=` that took Shift to
    // type (⇧0 there) is declined in `TerminalPane` — that is the 0 key, not the zoom key.
    id: "terminal.zoomIn",
    group: "terminal",
    scope: "terminal",
    label: { es: "Agrandar la letra de la terminal", en: "Terminal: increase font size" },
    defaultChord: ["Mod+=", "Mod++"],
  },
  {
    id: "terminal.zoomOut",
    group: "terminal",
    scope: "terminal",
    label: { es: "Achicar la letra de la terminal", en: "Terminal: decrease font size" },
    defaultChord: "Mod+-",
  },
  {
    id: "terminal.zoomReset",
    group: "terminal",
    scope: "terminal",
    label: { es: "Letra de la terminal a su tamaño", en: "Terminal: reset font size" },
    defaultChord: "Mod+0",
  },
  {
    id: "terminal.prevCommand",
    group: "terminal",
    scope: "terminal",
    label: { es: "Ir al comando anterior", en: "Scroll to previous command" },
    defaultChord: "Mod+ArrowUp",
  },
  {
    id: "terminal.nextCommand",
    group: "terminal",
    scope: "terminal",
    label: { es: "Ir al comando siguiente", en: "Scroll to next command" },
    defaultChord: "Mod+ArrowDown",
  },
  {
    // Ctrl+V pastes on Windows as well — Windows Terminal's and conhost's habit. Unbind it and the
    // shell gets it back.
    id: "terminal.copy",
    group: "terminal",
    scope: "terminal",
    label: { es: "Copiar en la terminal", en: "Terminal: copy selection" },
    defaultChord: { mac: "Mod+C", win: "Mod+Shift+C" },
  },
  {
    id: "terminal.paste",
    group: "terminal",
    scope: "terminal",
    label: { es: "Pegar en la terminal", en: "Terminal: paste" },
    defaultChord: { mac: "Mod+V", win: ["Mod+Shift+V", "Mod+V"] },
  },
  {
    // Ctrl+Shift+5 on Windows: Shift on a digit is the symbol it types, `%`.
    id: "terminal.split",
    group: "terminal",
    scope: "terminal",
    label: { es: "Dividir la terminal", en: "Split terminal" },
    defaultChord: { mac: "Mod+\\", win: "Mod+%" },
  },
  {
    id: "terminal.close",
    group: "terminal",
    scope: "terminal",
    label: { es: "Cerrar la terminal", en: "Kill terminal" },
    // Not Ctrl+W on Windows, which the shell uses to delete a word.
    defaultChord: { mac: "Mod+W", win: "Mod+Shift+W" },
  },
  {
    id: "terminal.next",
    group: "terminal",
    scope: "terminal",
    label: { es: "Terminal siguiente", en: "Next terminal" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "terminal.prev",
    group: "terminal",
    scope: "terminal",
    label: { es: "Terminal anterior", en: "Previous terminal" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    id: "terminal.copyLastOutput",
    group: "terminal",
    scope: "terminal",
    label: { es: "Copiar la salida del último comando", en: "Copy last command output" },
    defaultChord: { mac: "Mod+Shift+C", win: "Mod+Alt+C" },
  },
  {
    // Ctrl+Shift+I on Windows: Ctrl+I is Tab to a shell.
    id: "terminal.askAi",
    group: "terminal",
    scope: "terminal",
    label: { es: "Preguntarle a la IA por la salida", en: "Ask AI about the output" },
    defaultChord: { mac: "Mod+I", win: "Mod+Shift+I" },
  },
]);
