import { defineShortcuts } from "../shortcutTypes";

/**
 * The platform area's commands — Contenedores, the services dock, Remoto, Herramientas, Calidad,
 * the new-project wizard, Ajustes and the Navegador window. See `lib/shortcuts.ts` for the core ones
 * and `lib/shortcutTypes.ts` for what each field means.
 *
 * None of these has a `run`: each one acts on something a mounted component holds (the container on
 * screen, the SFTP pane, the tool's output), so the component registers the handler
 * (`useShortcutHandlers`) and a key pressed where none is mounted does nothing.
 *
 * Scopes declared here that are not views: `services` (the services half of the bottom dock),
 * `containerForm` (a form of Contenedores that runs or confirms with ⌘Enter), `remote.sftp`,
 * `remoteFileEditor` and `remote.queue` (inside Remoto), `quality` (the checks screen of the
 * Revisor), `scaffold` (the new-project wizard), `settings` (the Settings dialog) and `browser`
 * (the Navegador window's bar).
 */

/** ⌃Tab on the Mac, Ctrl+Tab elsewhere — sections and sub-tabs, everywhere in the app. */
const NEXT_SECTION = { mac: "Ctrl+Tab", win: "Mod+Tab" } as const;
const PREV_SECTION = { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" } as const;

export const PLATFORM_SHORTCUTS = defineShortcuts([
  // ── Contenedores ────────────────────────────────────────────────────────────────────────────
  {
    id: "containers.toggle",
    group: "containers",
    scope: "containers",
    label: { es: "Iniciar o detener el contenedor", en: "Start or stop the container" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "containers.restart",
    group: "containers",
    scope: "containers",
    label: { es: "Reiniciar el contenedor", en: "Restart the container" },
    defaultChord: "Mod+Alt+R",
  },
  {
    id: "containers.nextTab",
    group: "containers",
    scope: "containers",
    label: { es: "Pestaña siguiente (Logs, Terminal, Stats…)", en: "Next tab (Logs, Terminal, Stats…)" },
    defaultChord: NEXT_SECTION,
  },
  {
    id: "containers.prevTab",
    group: "containers",
    scope: "containers",
    label: { es: "Pestaña anterior", en: "Previous tab" },
    defaultChord: PREV_SECTION,
  },
  {
    id: "containers.find",
    group: "containers",
    scope: "containers",
    label: { es: "Buscar en la lista", en: "Search the list" },
    defaultChord: "Mod+F",
  },
  {
    id: "containers.new",
    group: "containers",
    scope: "containers",
    label: { es: "Ejecutar un contenedor", en: "Run a container" },
    defaultChord: "Mod+N",
  },
  {
    id: "containers.refresh",
    group: "containers",
    scope: "containers",
    label: { es: "Actualizar contenedores", en: "Refresh containers" },
    defaultChord: "Mod+R",
  },
  {
    id: "containers.investigate",
    group: "containers",
    scope: "containers",
    label: { es: "Investigar (telemetría)", en: "Investigate (telemetry)" },
    defaultChord: "Mod+I",
  },
  {
    id: "containers.submit",
    group: "containers",
    scope: "containerForm",
    label: { es: "Ejecutar o confirmar el formulario", en: "Run or confirm the form" },
    defaultChord: "Mod+Enter",
  },
  // ── Servicios (the bottom dock) ─────────────────────────────────────────────────────────────
  {
    id: "services.toggle",
    group: "containers",
    scope: "services",
    label: { es: "Iniciar o detener el servicio", en: "Start or stop the service" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "services.restart",
    group: "containers",
    scope: "services",
    label: { es: "Reiniciar el servicio", en: "Restart the service" },
    defaultChord: "Mod+Alt+R",
  },
  {
    id: "services.new",
    group: "containers",
    scope: "services",
    label: { es: "Nuevo servicio", en: "New service" },
    defaultChord: "Mod+N",
  },
  {
    id: "services.debug",
    group: "containers",
    scope: "services",
    label: { es: "Depurar el servicio", en: "Debug the service" },
    defaultChord: "F5",
  },
  {
    id: "services.investigate",
    group: "containers",
    scope: "services",
    label: { es: "Investigar el servicio (telemetría)", en: "Investigate the service (telemetry)" },
    defaultChord: "Mod+I",
  },
  // ── Remoto ──────────────────────────────────────────────────────────────────────────────────
  {
    id: "remote.newConnection",
    group: "remote",
    scope: "remote",
    label: { es: "Nueva conexión", en: "New connection" },
    defaultChord: "Mod+N",
  },
  {
    id: "remote.searchHosts",
    group: "remote",
    scope: "remote",
    label: { es: "Buscar hosts", en: "Search hosts" },
    defaultChord: "Mod+P",
  },
  {
    id: "remote.quickConnect",
    group: "remote",
    scope: "remote",
    label: { es: "Conexión rápida", en: "Quick connect" },
    defaultChord: "Mod+L",
  },
  {
    id: "remote.openShell",
    group: "remote",
    scope: "remote",
    label: { es: "Abrir el host seleccionado (shell)", en: "Open the selected host (shell)" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "remote.closeSession",
    group: "remote",
    scope: "remote",
    label: { es: "Cerrar la sesión", en: "Close the session" },
    defaultChord: "Mod+W",
  },
  {
    id: "remote.nextSession",
    group: "remote",
    scope: "remote",
    label: { es: "Sesión siguiente", en: "Next session" },
    defaultChord: NEXT_SECTION,
  },
  {
    id: "remote.prevSession",
    group: "remote",
    scope: "remote",
    label: { es: "Sesión anterior", en: "Previous session" },
    defaultChord: PREV_SECTION,
  },
  {
    id: "remote.typePassword",
    group: "remote",
    scope: "remote",
    label: { es: "Escribir la contraseña", en: "Type the password" },
    defaultChord: "Mod+Alt+P",
  },
  {
    id: "remote.sftpUp",
    group: "remote",
    scope: "remote.sftp",
    label: { es: "SFTP: subir de carpeta", en: "SFTP: up a folder" },
    // As Finder (⌘↑) and the Windows Explorer (Alt+↑).
    defaultChord: { mac: "Mod+ArrowUp", win: "Alt+ArrowUp" },
  },
  {
    id: "remote.sftpNewFolder",
    group: "remote",
    scope: "remote.sftp",
    label: { es: "SFTP: nueva carpeta", en: "SFTP: new folder" },
    defaultChord: "Mod+Shift+N",
  },
  {
    id: "remote.sftpUpload",
    group: "remote",
    scope: "remote.sftp",
    label: { es: "SFTP: subir el archivo seleccionado", en: "SFTP: upload the selected file" },
    defaultChord: "Mod+U",
  },
  {
    id: "remote.saveFile",
    group: "remote",
    scope: "remoteFileEditor",
    label: { es: "Guardar el archivo remoto", en: "Save the remote file" },
    defaultChord: "Mod+S",
  },
  {
    id: "remote.queueSend",
    group: "remote",
    scope: "remote.queue",
    label: { es: "Enviar el mensaje a la cola", en: "Send the message to the queue" },
    defaultChord: "Mod+Enter",
  },
  // ── Herramientas ────────────────────────────────────────────────────────────────────────────
  {
    id: "toolbox.searchTool",
    group: "toolbox",
    scope: "toolbox",
    label: { es: "Buscar herramienta", en: "Search tools" },
    // ⌘F as well: it focused this box before the registry, and it is still "find in this view".
    defaultChord: ["Mod+P", "Mod+F"],
  },
  {
    id: "toolbox.detectClipboard",
    group: "toolbox",
    scope: "toolbox",
    label: { es: "Detectar del portapapeles", en: "Detect from the clipboard" },
    defaultChord: "Mod+Shift+V",
  },
  {
    id: "toolbox.copyOutput",
    group: "toolbox",
    scope: "toolbox",
    label: { es: "Copiar la salida", en: "Copy the output" },
    defaultChord: "Mod+Shift+C",
  },
  {
    id: "toolbox.clear",
    group: "toolbox",
    scope: "toolbox",
    label: { es: "Limpiar la entrada", en: "Clear the input" },
    // A complete binding in the view's scope, so it beats the global ⌘K sequences here.
    defaultChord: "Mod+K",
  },
  // ── Calidad ─────────────────────────────────────────────────────────────────────────────────
  {
    id: "quality.verify",
    group: "quality",
    scope: "quality",
    label: { es: "Verificar", en: "Verify" },
    defaultChord: "Mod+Enter",
  },
  {
    id: "quality.stop",
    group: "quality",
    scope: "quality",
    label: { es: "Detener la verificación", en: "Stop verifying" },
    defaultChord: "Escape",
  },
  {
    id: "quality.refresh",
    group: "quality",
    scope: "quality",
    label: { es: "Actualizar", en: "Refresh" },
    defaultChord: "Mod+R",
  },
  {
    id: "scaffold.create",
    group: "quality",
    scope: "scaffold",
    label: { es: "Crear el proyecto nuevo", en: "Create the new project" },
    defaultChord: "Mod+Enter",
  },
  // ── Ajustes ─────────────────────────────────────────────────────────────────────────────────
  {
    id: "settings.find",
    group: "settings",
    scope: "settings",
    label: { es: "Buscar en ajustes", en: "Search settings" },
    defaultChord: "Mod+F",
  },
  {
    id: "settings.nextSection",
    group: "settings",
    scope: "settings",
    label: { es: "Sección siguiente", en: "Next section" },
    defaultChord: NEXT_SECTION,
  },
  {
    id: "settings.prevSection",
    group: "settings",
    scope: "settings",
    label: { es: "Sección anterior", en: "Previous section" },
    defaultChord: PREV_SECTION,
  },
  // ── Navegador ───────────────────────────────────────────────────────────────────────────────
  {
    id: "browser.devtools",
    group: "panels",
    scope: "browser",
    label: { es: "Navegador: inspeccionar la página", en: "Browser: inspect the page" },
    // The system inspector's own keys: ⌥⌘I as Safari, Ctrl+Shift+I as Edge and Chrome.
    defaultChord: { mac: "Mod+Alt+I", win: "Mod+Shift+I" },
  },
]);
