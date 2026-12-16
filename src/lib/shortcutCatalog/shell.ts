import { defineShortcuts } from "../shortcutTypes";
import { useTerminalStore } from "../../state/terminalStore";
import { usePostitsStore } from "../../state/postitsStore";
import { useClipboardHistoryStore } from "../../state/clipboardHistoryStore";
import { answerWaitingNotice, dismissAllNotices, openLastNotice } from "../noticeCommands";
import { togglePresentation } from "../noticePresentation";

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
    // «Portapapeles»: the last ten copies, typed into the field that has the focus. Three keys, not
    // four (user, 2026-12-15). ⌃⌘V on macOS: free, and V for paste. Alt+Shift+V on Windows, where
    // Ctrl+Alt+V is Codi's (⌥⌘V) and Ctrl+Shift+V is the terminal's paste.
    id: "clipboard.quickPaste",
    group: "panels",
    scope: "global",
    label: { es: "Pegado rápido (últimos 10 copiados)", en: "Quick paste (last 10 copies)" },
    defaultChord: { mac: "Mod+Ctrl+V", win: "Alt+Shift+V" },
    run: () => useClipboardHistoryStore.getState().openQuick(),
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
    // Focus mode: the bell keeps recording, nothing interrupts except what is waiting on the user.
    // Registered by the bell (`NotificationBell`), like the panel above.
    id: "shell.notificationsFocus",
    group: "panels",
    scope: "global",
    label: { es: "Modo concentración", en: "Focus mode" },
    defaultChord: "Mod+Alt+Shift+N",
  },
  {
    // The floating notices (2026-12-12, Ajustes › Notificaciones). ⌥⌘⇧ like focus mode beside them;
    // X for close. What waits on an answer stays: closing it would lose the question.
    id: "notices.dismissAll",
    group: "panels",
    scope: "global",
    label: { es: "Cerrar todos los avisos", en: "Close all notices" },
    defaultChord: "Mod+Alt+Shift+X",
    run: () => dismissAllNotices(),
  },
  {
    // What the newest notification is about, card on screen or not.
    id: "notices.openLast",
    group: "panels",
    scope: "global",
    label: { es: "Abrir el último aviso", en: "Open the latest notice" },
    defaultChord: "Mod+Alt+Shift+G",
    run: () => openLastNotice(),
  },
  {
    // Answering is unbound until the user binds it: a stray chord must never approve something.
    id: "notices.approve",
    group: "panels",
    scope: "global",
    label: { es: "Aprobar lo que espera", en: "Approve what is waiting" },
    defaultChord: null,
    run: () => answerWaitingNotice(true),
  },
  {
    id: "notices.reject",
    group: "panels",
    scope: "global",
    label: { es: "Rechazar lo que espera", en: "Reject what is waiting" },
    defaultChord: null,
    run: () => answerWaitingNotice(false),
  },
  {
    // Presentation mode: notices say their title only. H for hide.
    id: "notices.presentation",
    group: "panels",
    scope: "global",
    label: { es: "Modo presentación de avisos", en: "Notice presentation mode" },
    defaultChord: "Mod+Alt+Shift+H",
    run: () => togglePresentation(),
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
