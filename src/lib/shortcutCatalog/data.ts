import { defineShortcuts } from "../shortcutTypes";

/**
 * The data area's commands: the API client (`api`) and the database workspace (`db`). See
 * `lib/shortcuts.ts` for the core ones (`api.send`, `db.newConsole`, `db.objectSearch`, `db.refresh`,
 * `db.connections`, `db.filter`, `db.apply`, `db.askAi`, `editor.save`, `editor.closeTab`) and
 * `lib/shortcutTypes.ts` for what each field means.
 *
 * None of these has a `run`: every one acts on state that lives in the component that draws it — the
 * request being edited, the console's Monaco model, the grid's selection — so each is a handler
 * registered by that component (`useShortcutHandlers`). A key pressed with nothing to act on falls
 * through, exactly as an unbound one would.
 *
 * The scopes, from the outside in:
 *
 * - `api` and `db` are the two workspaces' view scopes.
 * - `api.body` wraps the request's body and query editors, and `db.console` the SQL console's
 *   toolbar and editor. Both are Monaco editors, and a declared scope ranks above the automatic
 *   `code` one: without it, ⌘Enter there would be VS Code's "insert line below" instead of Send/Run.
 * - `db.grid` is a result grid (`ResultGrid`, `RecordGrid`), `db.explorer` the connections tree and
 *   `db.records` the one-record-per-column dialog.
 */
export const DATA_SHORTCUTS = defineShortcuts([
  // ── API client ──────────────────────────────────────────────────────────────────────────────
  {
    id: "api.newRequest",
    group: "api", scope: "api",
    label: { es: "Nueva petición", en: "New request" },
    defaultChord: "Mod+N",
  },
  {
    id: "api.environment",
    group: "api", scope: "api",
    label: { es: "Cambiar de entorno", en: "Change environment" },
    defaultChord: "Mod+E",
  },
  {
    id: "api.cancel",
    group: "api", scope: "api",
    label: { es: "Cancelar el envío", en: "Cancel the request" },
    defaultChord: "Escape",
  },
  {
    id: "api.formatBody",
    group: "api", scope: "api",
    label: { es: "Formatear el body", en: "Format the body" },
    defaultChord: "Alt+Shift+F",
    // ⌥⇧F types a glyph on a Mac, so the typing guard would hold it back inside the body editor —
    // the one place it is meant for. The handler declines in an ordinary field, where the glyph wins.
    allowInText: true,
  },
  {
    id: "api.copyResponse",
    group: "api", scope: "api",
    label: { es: "Copiar la respuesta", en: "Copy the response" },
    defaultChord: "Mod+Shift+C",
  },
  {
    id: "api.copyCurl",
    group: "api", scope: "api",
    label: { es: "Copiar como cURL", en: "Copy as cURL" },
    // ⌥⌘C on a Mac, Ctrl+Alt+C on Windows.
    defaultChord: "Mod+Alt+C",
  },
  {
    id: "api.findInResponse",
    group: "api", scope: "api",
    label: { es: "Buscar en la respuesta", en: "Find in the response" },
    defaultChord: "Mod+F",
  },
  {
    id: "api.goToRequest",
    group: "api", scope: "api",
    label: { es: "Ir a una petición", en: "Go to a request" },
    defaultChord: "Mod+P",
  },
  {
    id: "api.duplicate",
    group: "api", scope: "api",
    label: { es: "Duplicar la petición", en: "Duplicate the request" },
    defaultChord: "Mod+D",
  },
  {
    id: "api.reopenTab",
    group: "api", scope: "api",
    label: { es: "Reabrir la pestaña cerrada", en: "Reopen the closed tab" },
    defaultChord: "Mod+Shift+T",
  },
  {
    id: "api.nextTab",
    group: "api", scope: "api",
    label: { es: "Pestaña siguiente", en: "Next tab" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "api.prevTab",
    group: "api", scope: "api",
    label: { es: "Pestaña anterior", en: "Previous tab" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },
  {
    id: "api.explain",
    group: "api", scope: "api",
    label: { es: "Explicar la respuesta con IA", en: "Explain the response with AI" },
    defaultChord: "Mod+I",
  },
  {
    id: "api.exportResponse",
    group: "api", scope: "api",
    label: { es: "Guardar la respuesta en un archivo", en: "Save the response to a file" },
    defaultChord: "Mod+Shift+S",
  },

  // ── Database: the console ───────────────────────────────────────────────────────────────────
  {
    id: "db.run",
    group: "database", scope: "db.console",
    label: { es: "Ejecutar la sentencia", en: "Run the statement" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "db.runAll",
    group: "database", scope: "db.console",
    label: { es: "Ejecutar todo", en: "Run all" },
    defaultChord: "Mod+Shift+Enter",
  },
  {
    id: "db.cancel",
    group: "database", scope: "db",
    label: { es: "Cancelar la consulta", en: "Cancel the query" },
    defaultChord: "Escape",
  },
  {
    id: "db.format",
    group: "database", scope: "db",
    label: { es: "Formatear SQL", en: "Format SQL" },
    defaultChord: "Alt+Shift+F",
    // See `api.formatBody`: the console is a Monaco editor, which is a text field to the guard.
    allowInText: true,
  },
  {
    id: "db.explain",
    group: "database", scope: "db",
    label: { es: "Explicar el plan", en: "Explain the plan" },
    defaultChord: "Mod+Shift+E",
  },
  {
    id: "db.changeScope",
    group: "database", scope: "db",
    label: { es: "Cambiar de base de datos o esquema", en: "Change database or schema" },
    defaultChord: "Mod+E",
  },
  {
    id: "db.revert",
    group: "database", scope: "db",
    label: { es: "Revertir (ROLLBACK o cambios de la grilla)", en: "Revert (ROLLBACK or grid changes)" },
    defaultChord: "Mod+Alt+Backspace",
  },
  {
    id: "db.nextTab",
    group: "database", scope: "db",
    label: { es: "Pestaña siguiente", en: "Next tab" },
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
  },
  {
    id: "db.prevTab",
    group: "database", scope: "db",
    label: { es: "Pestaña anterior", en: "Previous tab" },
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
  },

  // ── Database: results ───────────────────────────────────────────────────────────────────────
  {
    id: "db.export",
    group: "database", scope: "db",
    label: { es: "Exportar resultados", en: "Export results" },
    defaultChord: "Mod+Shift+S",
  },
  {
    id: "db.newRow",
    group: "database", scope: "db",
    label: { es: "Nueva fila", en: "New row" },
    defaultChord: "Mod+Shift+N",
  },
  {
    id: "db.find",
    group: "database", scope: "db",
    label: { es: "Buscar en el resultado", en: "Find in the result" },
    defaultChord: "Mod+F",
  },
  {
    id: "db.deleteRows",
    group: "database", scope: "db",
    label: { es: "Marcar las filas seleccionadas para borrar", en: "Mark the selected rows for deletion" },
    // Bare keys: the typing guard keeps them out of every field, which is what the hand-written
    // listener this replaced checked for by tag name.
    defaultChord: ["Delete", "Backspace"],
  },
  {
    id: "db.setNull",
    group: "database", scope: "db.grid",
    label: { es: "Poner NULL en la celda", en: "Set the cell to NULL" },
    defaultChord: ["Mod+Backspace", "Mod+Delete"],
  },
  {
    id: "db.copyRows",
    group: "database", scope: "db.grid",
    label: { es: "Copiar las filas seleccionadas", en: "Copy the selected rows" },
    defaultChord: "Mod+C",
  },
  {
    id: "db.nextPage",
    group: "database", scope: "db.grid",
    label: { es: "Página siguiente", en: "Next page" },
    defaultChord: "Alt+ArrowRight",
  },
  {
    id: "db.prevPage",
    group: "database", scope: "db.grid",
    label: { es: "Página anterior", en: "Previous page" },
    defaultChord: "Alt+ArrowLeft",
  },

  // ── Database: the explorer and the record view ──────────────────────────────────────────────
  {
    id: "db.newConnection",
    group: "database", scope: "db.explorer",
    label: { es: "Nueva conexión", en: "New connection" },
    defaultChord: "Mod+Shift+N",
  },
  {
    id: "db.moveConnectionUp",
    group: "database", scope: "db.explorer",
    label: { es: "Subir la conexión", en: "Move the connection up" },
    defaultChord: "Alt+ArrowUp",
  },
  {
    id: "db.moveConnectionDown",
    group: "database", scope: "db.explorer",
    label: { es: "Bajar la conexión", en: "Move the connection down" },
    defaultChord: "Alt+ArrowDown",
  },
  {
    id: "db.recordsSearch",
    group: "database", scope: "db.records",
    label: { es: "Buscar un campo", en: "Find a field" },
    defaultChord: "/",
  },
]);
