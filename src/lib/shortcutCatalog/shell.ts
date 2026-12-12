import { defineShortcuts } from "../shortcutTypes";
import { useTerminalStore } from "../../state/terminalStore";
import { usePostitsStore } from "../../state/postitsStore";

/**
 * The shell (tab strip, rail, status bar, cheat sheet)'s commands. See `lib/shortcuts.ts` for the core ones and `lib/shortcutTypes.ts`
 * for what each field means.
 */
export const SHELL_SHORTCUTS = defineShortcuts([
  {
    // «Pósits»: the title bar's sticky-note button. ⌥⌘P — P for pósit, and the ⌥⌘ family the other
    // whole-app panels use (⌥⌘N notifications). Free everywhere but Remoto, where ⌥⌘P types the
    // stored password and, being more specific, keeps the key; the button still works there. Not
    // ⌘⇧M/⌘⇧U/⌘⇧H (VS Code's Problems, Output and Replace in files, which the editor wants), ⌥⌘D or
    // ⌥⌘H (macOS's Dock and Hide others), nor ⌥⌘E or ⌥⌘Q (Ctrl+Alt is AltGr on Windows, and those
    // type € and @ on Spanish and Latin American keyboards).
    id: "postits.toggle",
    group: "postits",
    scope: "global",
    label: { es: "Mostrar u ocultar los pósits", en: "Show or hide the sticky notes" },
    defaultChord: "Mod+Alt+P",
    run: () => usePostitsStore.getState().toggle(),
  },
  {
    // Over the pósits only (the overlay declares the scope and handles it): there ⌘N is the one
    // "new" that makes sense, and it never reaches the view underneath.
    id: "postits.new",
    group: "postits",
    scope: "postits",
    label: { es: "Nuevo pósit", en: "New sticky note" },
    defaultChord: "Mod+N",
  },
  {
    // The status bar's bell. Its panel is the bell's own state, so the bell registers the handler
    // (`NotificationBell`); with no bell on screen there is nothing to open and the key falls through.
    id: "shell.notifications",
    group: "panels",
    scope: "global",
    label: { es: "Notificaciones", en: "Notifications" },
    defaultChord: "Mod+Alt+N",
  },
  {
    // The bottom dock's «Servicios» panel — the status bar's running-services badge, from the
    // keyboard, and a way in while nothing runs (the badge only shows when something does).
    id: "shell.services",
    group: "panels",
    scope: "global",
    label: { es: "Panel de servicios", en: "Services panel" },
    defaultChord: "Mod+Alt+J",
    run: () => useTerminalStore.getState().toggleDock("services"),
  },
]);
