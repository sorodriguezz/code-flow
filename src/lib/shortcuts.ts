import { useUiStore, type ApiWorkspace, type MainView } from "../state/uiStore";
import { toggleProjects } from "../state/shellFitStore";
import { usePanesStore } from "../state/panesStore";
import { useWorkspaceStore } from "../state/workspaceStore";
import { useMissingProjectsStore } from "../state/missingProjectsStore";
import { useWindowStore } from "../state/windowStore";
import { useTerminalStore } from "../state/terminalStore";
import { useNavigationStore } from "../state/navigationStore";
import { useEditorCommandStore } from "../state/editorCommandStore";
import { useDebugStore } from "../state/debugStore";
import { useEditorDisplayStore } from "../state/editorDisplayStore";
import { useApiCommandStore } from "../state/apiCommandStore";
import { useDbCommandStore } from "../state/dbCommandStore";
import { useDbStore } from "../state/dbStore";
import { useDbModalStore } from "../state/dbModalStore";
import { usePreferencesStore } from "../state/preferencesStore";
import { useDictationStore } from "../state/dictationStore";
import { speechStop } from "./tauri/speechCommands";
import { codiOpenWindow } from "./tauri/codiCommands";
import { fetchNow, pullNow, pushNow } from "./gitActions";
import type { TranslationKey } from "./i18n/translations";
import { showBrowser } from "./webPreview";
import { isTypingTarget } from "./keys";
import { translate, useLanguageStore } from "../state/languageStore";
import { goToRailApp, goToRepoTab } from "./positionalViews";
import { defineShortcuts, type InlineLabel, type ShortcutDef } from "./shortcutTypes";

export { defineShortcuts };
import { GIT_SHORTCUTS } from "./shortcutCatalog/git";
import { EDITOR_SHORTCUTS } from "./shortcutCatalog/editor";
import { DATA_SHORTCUTS } from "./shortcutCatalog/data";
import { AI_SHORTCUTS } from "./shortcutCatalog/ai";
import { DOCS_SHORTCUTS } from "./shortcutCatalog/docs";
import { PLATFORM_SHORTCUTS } from "./shortcutCatalog/platform";
import { SHELL_SHORTCUTS } from "./shortcutCatalog/shell";

/**
 * The Settings › Atajos panel, and the cheat-sheet section, a command is listed under. One per app
 * (or per kind of surface), so "what can I press in Notas" has one place to look.
 */
export type ShortcutGroup =
  | "general"
  | "panels"
  | "postits"
  | "views"
  | "navigation"
  | "workspace"
  | "editor"
  | "terminal"
  | "git"
  | "pipelines"
  | "reviewer"
  | "codemap"
  | "api"
  | "database"
  | "chat"
  | "agents"
  | "vault"
  | "notes"
  | "stories"
  | "diagrams"
  | "canvas"
  | "containers"
  | "remote"
  | "toolbox"
  | "quality"
  | "codi"
  | "settings";

/** A command as the rest of the app sees it — see `ShortcutDef` for what each field means. */
export interface ShortcutCommand extends ShortcutDef {
  id: ShortcutId;
  group: ShortcutGroup;
}


export const SHORTCUT_GROUP_LABELS: Record<ShortcutGroup, TranslationKey | InlineLabel> = {
  general: "shortcuts.groupGeneral",
  panels: "shortcuts.groupPanels",
  postits: { es: "Pósits", en: "Sticky notes" },
  views: "shortcuts.groupViews",
  navigation: "shortcuts.navigation",
  workspace: "shortcuts.groupWorkspace",
  editor: "shortcuts.groupEditor",
  terminal: { es: "Terminal", en: "Terminal" },
  git: "shortcuts.groupGit",
  pipelines: "tabbar.pipelines",
  reviewer: "tabbar.reviewer",
  codemap: { es: "Mapa y Entorno", en: "Map and Environment" },
  api: "api.title",
  database: "shortcuts.groupDatabase",
  chat: "tabbar.chat",
  agents: { es: "Agentes", en: "Agents" },
  vault: "tabbar.vault",
  notes: { es: "Notas", en: "Notes" },
  stories: { es: "Historias", en: "Stories" },
  diagrams: { es: "Diagramas", en: "Diagrams" },
  canvas: { es: "Lienzos", en: "Canvases" },
  containers: { es: "Contenedores y servicios", en: "Containers and services" },
  remote: { es: "Remoto", en: "Remote" },
  toolbox: { es: "Herramientas", en: "Toolbox" },
  quality: { es: "Calidad", en: "Quality" },
  codi: { es: "Codi", en: "Codi" },
  settings: { es: "Ajustes", en: "Settings" },
};

/**
 * A command's name, or a group's, in the language the app is in. Commands carry either a key into
 * the translation files (`labelKey`) or their two names inline (`label`); this reads both.
 */
export function shortcutName(
  label: { labelKey?: TranslationKey; label?: InlineLabel } | TranslationKey | InlineLabel,
): string {
  const language = useLanguageStore.getState().language;
  if (typeof label === "string") return translate(label);
  if ("es" in label && "en" in label) return language === "es" ? label.es : label.en;
  const def = label as { labelKey?: TranslationKey; label?: InlineLabel };
  if (def.label) return language === "es" ? def.label.es : def.label.en;
  return def.labelKey ? translate(def.labelKey) : "";
}

/**
 * The screens, in the order the keyboard walks them.
 *
 * A destination is a view *and*, for the two that share one, which workspace inside it — the API
 * client and the database are both `activeView: "api"`, so naming only the view isn't enough to say
 * where to go. It used to be a plain `MainView[]`, which meant `setActiveView("api")` from the
 * database left `apiWorkspace` where it was and the screen didn't move: ⌘4 and ⌘5 were two numbers
 * for whichever of the two you had open last.
 */
const VIEW_ORDER: { view: MainView; workspace?: ApiWorkspace }[] = [
  { view: "graph" },
  { view: "changes" },
  { view: "editor" },
  { view: "api", workspace: "requests" },
  { view: "api", workspace: "database" },
  { view: "agents" },
  { view: "stories" },
  // `remote` is deliberately absent and has been since it shipped — it holds live sessions, and
  // cycling into it with a keystroke meant for a document view is not obviously wanted. Notes and
  // Diagrams are here because they are document views like the six above them.
  { view: "notes" },
  { view: "diagrams" },
  // Chat belongs with the document views above rather than with the two absentees below: it holds
  // no live session the way `remote` does and puts no lock screen up the way the vault does, and
  // arriving in it by accident costs the reader exactly a transcript they can read. It is last
  // because it is the newest, and because cycling is how the rail's apps are discovered.
  { view: "chat" },
  // Flujos, newest, last — the same argument chat makes above it.
  { view: "flows" },
  // Arquitectura, newer still, after it for the same reason.
  { view: "architecture" },
  // Diseño, newer still.
  { view: "design" },
  // Herramientas, newest of all.
  { view: "toolbox" },
  // The keyring is deliberately absent, for a sharper version of `remote`'s reason: cycling into it
  // by accident would put a lock screen — or worse, an open vault — on screen in the middle of
  // moving between documents. It has its own chord.
];

/** Goes to a destination, using whichever setter can express it. */
function goTo(destination: { view: MainView; workspace?: ApiWorkspace }): void {
  const ui = useUiStore.getState();
  if (destination.workspace) ui.openApiWorkspace(destination.workspace);
  else ui.setActiveView(destination.view);
}

function cycleView(delta: number): void {
  const { activeView, apiWorkspace } = useUiStore.getState();
  const index = VIEW_ORDER.findIndex(
    (entry) =>
      entry.view === activeView &&
      (entry.workspace === undefined || entry.workspace === apiWorkspace),
  );
  goTo(VIEW_ORDER[(index + delta + VIEW_ORDER.length) % VIEW_ORDER.length]);
}

/**
 * Replays a history entry — shared with the title bar's back/forward chevrons so both routes
 * apply an entry the same way.
 *
 * **Only entries this workspace can show.** The history spans every workspace the window has been
 * in, and replaying a project from another one used to leave the window on "no project open" with
 * that project's id saved as where it opens next. Crossing back into the other workspace was the
 * alternative, and the more surprising one: switching workspace is a deliberate move, and ⌥← quietly
 * undoing it — sidebar, rail and all — is not what "back" means to someone who just made it. So the
 * entries that cannot be shown here are walked over (see `historyStep`), and the keys go on meaning
 * "where I was in this workspace". An entry with no project — a workspace app — is always fine.
 */
export function goHistory(direction: "back" | "forward"): void {
  const entry = useNavigationStore
    .getState()
    [direction]((candidate) => !candidate.projectId || openableProjectId(candidate.projectId));
  if (!entry) return;
  useUiStore.getState().setActiveView(entry.view);
  if (entry.projectId) useWorkspaceStore.getState().setActiveProject(entry.projectId);
}

/**
 * Whether this window can open `project` right now: in the active workspace, on disk, still a
 * repository, and not moved out into a window of its own. The sidebar refuses the same ones — see
 * `missingProjectsStore` — and a keystroke that landed on one would point the git engine where the
 * row itself will not.
 */
/** A repository this window can open: on disk, still a repository, and not out in a window of its own. */
export function openable(project: { id: string; local_path: string }): boolean {
  const { missing, notARepo } = useMissingProjectsStore.getState();
  const { satellites } = useWindowStore.getState();
  return (
    !missing.has(project.local_path) &&
    !notARepo.has(project.local_path) &&
    !satellites.some((s) => s.kind === "repo" && s.ref_id === project.id)
  );
}

function openableProjectId(projectId: string): boolean {
  const { activeWorkspaceId, projectsByWorkspace } = useWorkspaceStore.getState();
  const project = activeWorkspaceId
    ? projectsByWorkspace[activeWorkspaceId]?.find((p) => p.id === projectId)
    : undefined;
  return !!project && openable(project);
}

/**
 * Opens a SQL console on the connection the keystroke most likely meant.
 *
 * In order: the one behind the tab you are looking at, then any connection that is already open,
 * then the first one configured. With none at all the console would have nothing to run against, so
 * the shortcut opens the data sources dialog instead — landing somewhere useful beats doing nothing
 * and looking broken.
 */
function newDbConsole(): void {
  const db = useDbStore.getState();
  const active = db.tabs.find((tab) => tab.id === db.activeTabId);
  const connectionId =
    active?.connectionId ?? db.connected[0] ?? db.connections[0]?.id ?? null;
  useUiStore.getState().openApiWorkspace("database");
  if (!connectionId) {
    useDbModalStore.getState().openDbModal({ kind: "connections" });
    return;
  }
  db.newConsole(connectionId);
}

/**
 * Saves whatever the screen is showing: the open request in the API client, otherwise the file in
 * the editor.
 *
 * One chord, two owners, because ⌘S means the same thing in both and `activeChords` only keeps one
 * command per chord — a second registry entry for the API client would silently lose the binding to
 * this one, and the settings screen would list two rows fighting over ⌘S.
 *
 * The API client is offered it first and answers whether it took it, so the fallback is not a guess
 * about which view is up. The editor's own bus does the same check on its side (see
 * `editorCommandStore.send`), which is why a ⌘S pressed anywhere else stays a no-op rather than
 * saving a file nobody is looking at.
 */
function saveActive(): void {
  if (useApiCommandStore.getState().send("save")) return;
  useEditorCommandStore.getState().send("save");
}

function cycleProject(delta: number): void {
  const { activeWorkspaceId, projectsByWorkspace, activeProjectId, setActiveProject } =
    useWorkspaceStore.getState();
  const all = activeWorkspaceId ? projectsByWorkspace[activeWorkspaceId] ?? [] : [];
  // A repository that cannot be opened is not a stop on the way round — whether its folder is gone,
  // its folder has stopped being a repository, or this window has moved it out into a window of its
  // own (cycling onto that would select a repository whose views are not here at all).
  const projects = all.filter(openable);
  if (projects.length === 0) return;
  const index = projects.findIndex((p) => p.id === activeProjectId);
  const next = index < 0 ? 0 : (index + delta + projects.length) % projects.length;
  // Covers both "there is only one repository" and "the cycle came back to where it started".
  if (projects[next].id === activeProjectId) return;
  setActiveProject(projects[next].id);
}

function cycleWorkspace(delta: number): void {
  const { workspaces, activeWorkspaceId, setActiveWorkspace } = useWorkspaceStore.getState();
  if (workspaces.length < 2) return;
  const index = workspaces.findIndex((w) => w.id === activeWorkspaceId);
  const next = index < 0 ? 0 : (index + delta + workspaces.length) % workspaces.length;
  setActiveWorkspace(workspaces[next].id);
}

/**
 * Every keyboard-reachable app action, with the default binding it ships with.
 *
 * The defaults deliberately avoid everything Monaco itself claims (⌘F, ⌘G, ⌘D, ⌘/, ⌘Z, ⇧⌘K, ⇧⌘L,
 * ⌥↑/↓, ⌃⌥↑/↓, ⇧⌘←/→) and the handful the editor chrome owns (⌘S, ⌘W, ⌘I, ⌘PgUp/PgDn) — all of
 * them listed in `EDITOR_RESERVED` below, which is now only what is genuinely not ours to rebind.
 * Nothing here is a bare letter with only ⌘/Ctrl either, so copy/paste/select-all stay untouched.
 */
const CORE_SHORTCUTS = defineShortcuts([
  {
    id: "app.commandPalette",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdCommandPalette",
    defaultChord: "Mod+Shift+P",
    run: () => useUiStore.getState().toggleCommandPalette("all"),
  },
  {
    id: "app.settings",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdSettings",
    defaultChord: "Mod+,",
    run: () => useUiStore.getState().toggleSettings(),
  },
  {
    id: "app.shortcuts",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdShortcuts",
    defaultChord: ["Mod+Alt+K", "?"],
    run: () => useUiStore.getState().toggleShortcutsModal(),
  },
  {
    // «Dictar»: starts in the AI field that has the focus, and a second press writes the text.
    // Anywhere else it does nothing — and nothing at all until dictation is installed.
    id: "dictation.toggle",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdDictate",
    defaultChord: "Mod+Shift+Space",
    run: () => useDictationStore.getState().toggle(),
  },
  {
    // «Callar»: the reading aloud stops, and nothing it was about to say is said. Through the
    // command rather than the store — nothing here needs to know what was being said.
    id: "speech.stop",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdHush",
    // A letter, not ⌥⌘. as it was: on macOS Option turns `.` into `≥`, so that chord never matched.
    defaultChord: "Mod+Alt+X",
    run: () => void speechStop().catch(() => {}),
  },
  {
    // «Codi»: its window, opened or brought forward. V for «voz» — a letter, so Option cannot turn
    // it into a symbol on macOS, and free on both platforms (⌥⌘V is Finder's own, in Finder only).
    id: "codi.open",
    group: "general", scope: "global",
    labelKey: "shortcuts.cmdCodi",
    defaultChord: "Mod+Alt+V",
    run: () => void codiOpenWindow().catch(() => {}),
  },

  {
    id: "panel.sidebar",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdSidebar",
    defaultChord: "Mod+B",
    // Through the store's action rather than a raw `setState`: this is the user asking for the
    // panel to be a given size, which is exactly the decision `toggleFlag` writes to disk. The
    // tour moves the same flag and deliberately does *not* go through here — see `applyStage`.
    run: () => toggleProjects(),
  },
  {
    id: "panel.ai",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdAiPanel",
    defaultChord: "Mod+Shift+A",
    run: () => useUiStore.getState().toggleAiPanel(),
  },
  {
    id: "panel.terminal",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdTerminal",
    defaultChord: { mac: ["Mod+J", "Ctrl+`"], win: ["Mod+J", "Mod+`"] },
    run: () => useTerminalStore.getState().togglePanel(),
  },
  // «Navegador», with a new tab's address ready (`lib/webPreview`'s `showBrowser`) — the rail's
  // globe, from the keyboard.
  {
    id: "browser.new",
    group: "panels", scope: "global",
    labelKey: "browser.railButton",
    defaultChord: "Mod+Shift+Y",
    run: () => showBrowser(),
  },
  // Several apps at once: the menu that arranges them, and the walk from one to the next — F6, which
  // is what that key has always done in windows split in panes.
  {
    id: "panes.menu",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdPanes",
    defaultChord: "Mod+Alt+W",
    run: () => usePanesStore.getState().setMenuOpen(!usePanesStore.getState().menuOpen),
  },
  {
    id: "panes.next",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdPaneNext",
    defaultChord: "F6",
    run: () => usePanesStore.getState().step(1),
  },
  {
    id: "terminal.new",
    group: "panels", scope: "global",
    labelKey: "shortcuts.cmdTerminalNew",
    // Mod+J with Shift: that one shows and hides the dock, this one puts a shell in it. Not VS Code's
    // ⌃⇧`, which it was — Shift on a symbol key is the character, not a modifier (`eventToChord`
    // reads ⇧` as `~`), so "Mod+Shift+`" was a chord no keypress could produce.
    defaultChord: "Mod+Shift+J",
    run: () => {
      // A shell is opened *in* a repository — there's no sensible cwd without one, and the `+`
      // button in the dock is disabled for the same reason.
      const project = useWorkspaceStore.getState().activeProject();
      if (!project) return;
      // No profile id: that's what makes this honour the default chosen in Settings › Terminal,
      // resolved back in `shell_profiles::choose` (requested → configured → platform default).
      // `openNew` raises the dock itself, so this works with the panel closed.
      void useTerminalStore.getState().openNew(project.id, project.local_path);
    },
  },

  {
    id: "view.graph",
    group: "views", scope: "global",
    labelKey: "shortcuts.cmdViewGraph",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("graph"),
  },
  {
    id: "view.changes",
    group: "views", scope: "global",
    labelKey: "shortcuts.cmdViewChanges",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("changes"),
  },
  {
    id: "view.editor",
    group: "views", scope: "global",
    labelKey: "shortcuts.cmdViewEditor",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("editor"),
  },
  {
    id: "view.api",
    group: "views", scope: "global",
    labelKey: "tabbar.api",
    defaultChord: null,
    run: () => useUiStore.getState().openApiWorkspace("requests"),
  },
  {
    id: "view.database",
    group: "views", scope: "global",
    labelKey: "db.title",
    defaultChord: null,
    run: () => useUiStore.getState().openApiWorkspace("database"),
  },
  {
    // A section of «Bases de datos», not an app. No default chord: ⌘1–⌘9 are taken, and the
    // palette and the switch at the head of the databases explorer reach it.
    id: "view.messaging",
    group: "views", scope: "global",
    labelKey: "tabbar.messaging",
    defaultChord: null,
    run: () => useUiStore.getState().openMessaging(),
  },
  {
    id: "view.agents",
    group: "views", scope: "global",
    labelKey: "tabbar.agents",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("agents"),
  },
  {
    id: "view.stories",
    group: "views", scope: "global",
    labelKey: "tabbar.stories",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("stories"),
  },
  {
    id: "view.notes",
    group: "views", scope: "global",
    labelKey: "tabbar.notes",
    // Mod+1 through Mod+7 are taken by the views above; 8 is the next free one.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("notes"),
  },
  {
    id: "view.diagrams",
    group: "views", scope: "global",
    labelKey: "tabbar.diagrams",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("diagrams"),
  },
  {
    id: "view.vault",
    group: "views", scope: "global",
    labelKey: "tabbar.vault",
    // Mod+1..7 are the views above, Mod+8 notes, Mod+9 diagrams — 0 is the last free digit.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("vault"),
  },
  {
    // The rail has had a Remote button since that workspace shipped; this list had no way to reach
    // it, which made it the one app you could only open with the mouse.
    id: "view.remote",
    group: "views", scope: "global",
    labelKey: "tabbar.remote",
    // The digits are all spoken for (Mod+1..0 above), so the two views added here take Mod+Shift
    // with the letter of the thing they open.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("remote"),
  },
  {
    id: "view.chat",
    group: "chat", scope: "global",
    labelKey: "tabbar.chat",
    // Mod+1..Mod+0 are *all* spoken for — graph through stories take 1..7, notes 8, diagrams 9 and
    // the vault 0 — so this follows Remote and Pipelines into Mod+Shift with a letter. H rather
    // than the obvious C: Mod+Shift+C is the editor's CodeSnap, and the next letter of "chat" is
    // Remote's Mod+Shift+M twice over. H is in the word, and nothing else wants it.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("chat"),
  },
  {
    // The automations app. Every digit is taken and so are its obvious letters (⌘⇧F finds in
    // files, ⌘⌥F filters the database tree), so it follows the Revisor into Mod+Alt with the W of
    // "workflow" — a letter AltGr does not turn into a character on the Spanish or German layouts.
    id: "view.flows",
    group: "views", scope: "global",
    labelKey: "tabbar.flows",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("flows"),
  },
  {
    // Arquitectura. Digits and the obvious letters are taken (⌘⌥A is the AI panel, ⌘⌥R refreshes
    // the database tree), so U — free everywhere, and a letter AltGr leaves alone on the Spanish and
    // German layouts.
    id: "view.architecture",
    group: "views", scope: "global",
    labelKey: "tabbar.architecture",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("architecture"),
  },
  {
    // Diseño. ⌘⌥D hides the Dock and the obvious letters are taken, so Z — free everywhere here.
    id: "view.design",
    group: "views", scope: "global",
    labelKey: "tabbar.design",
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("design"),
  },
  {
    /**
     * Focus the composer — the app keeping a promise it has been printing for releases.
     *
     * `chat.placeholder` reads "⌘L to focus chat" in English and "⌘L para enfocar el chat" in
     * Spanish, and until now nothing anywhere bound ⌘L: the placeholder sat in the AI panel's
     * textarea and in the mobile chat screen telling the user about a keystroke that did nothing.
     * The chord is genuinely free (⌘⇧L is the vault's lock, ⌘L itself is claimed by no one), so the
     * fix is to implement the promise rather than to edit the string and lose the affordance.
     *
     * It is a *view* switch as well as a focus, which is why it goes through the store's own
     * action: focusing a composer on a screen the user is not looking at would be a stranger
     * outcome than doing nothing. See `focusChatComposer` in `uiStore` for why the request travels
     * as a nonce.
     */
    id: "chat.focusComposer",
    group: "chat", scope: "global",
    labelKey: "shortcuts.cmdFocusChatComposer",
    defaultChord: { mac: ["Mod+Ctrl+I", "Mod+L"], win: ["Mod+Alt+I", "Mod+L"] },
    // By context: the Chat app's composer inside the Chat app (and when the assistant shows no
    // chat), the assistant's own chat — a repository's or the workspace's — when one is on screen
    // beside another view. See `focusComposerByContext`.
    run: () => void import("./assistantKeys").then((keys) => keys.focusComposerByContext()),
  },
  /*
   * The assistant's chats from the keyboard. One family — ⌘⌥⇧ and a letter or Page Up/Down — on
   * chords nothing else in this registry, Monaco's table or the system claims: A is the
   * assistant's letter (⌘⇧A shows it, ⌘⌥A asks it from the editor), P is plan mode's, and the
   * Page keys walk tabs everywhere else here (editor tabs, projects, workspaces). The module is
   * loaded on first use: it reaches the chat stores, which the boot path has no need of.
   */
  {
    id: "assistant.newChat",
    group: "chat", scope: "global",
    labelKey: "shortcuts.cmdAssistantNewChat",
    defaultChord: "Mod+Alt+Shift+A",
    run: () => void import("./assistantKeys").then((keys) => keys.newAssistantChat()),
  },
  {
    id: "assistant.nextTab",
    group: "chat", scope: "chat",
    labelKey: "shortcuts.cmdAssistantNextTab",
    defaultChord: { mac: "Ctrl+Tab", win: "Mod+Tab" },
    run: () => void import("./assistantKeys").then((keys) => keys.cycleAssistantTab(1)),
  },
  {
    id: "assistant.prevTab",
    group: "chat", scope: "chat",
    labelKey: "shortcuts.cmdAssistantPrevTab",
    defaultChord: { mac: "Ctrl+Shift+Tab", win: "Mod+Shift+Tab" },
    run: () => void import("./assistantKeys").then((keys) => keys.cycleAssistantTab(-1)),
  },
  {
    id: "assistant.planMode",
    group: "chat", scope: "global",
    labelKey: "shortcuts.cmdAssistantPlanMode",
    defaultChord: "Mod+Alt+Shift+P",
    run: () => void import("./assistantKeys").then((keys) => keys.toggleAssistantPlan()),
  },
  {
    // Conditional, unlike every other view: the tab only exists on a repository linked to a host
    // with CI. The shortcut is registered unconditionally and the run is what checks — a binding
    // that appears and disappears from the cheat sheet with the selected repository is worse than
    // one that occasionally says why it did nothing.
    id: "view.pipelines",
    group: "views", scope: "global",
    labelKey: "tabbar.pipelines",
    // Not Mod+Shift+P: that is the command palette's, listed first, so this one shipped dead — and
    // the Shortcuts pane greeted everyone with a conflict warning they had not caused.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("pipelines"),
  },
  {
    // Conditional on a setting: while the Revisor is off, the chord opens the place that turns it on
    // rather than doing nothing — the way to the tab is the same as the way to the switch.
    id: "view.reviewer",
    group: "views", scope: "global",
    labelKey: "tabbar.reviewer",
    // G for the Quality Gate. Not Q, which AltGr turns into "@" on Spanish and German layouts.
    defaultChord: null,
    run: () =>
      usePreferencesStore.getState().reviewerEnabled
        ? useUiStore.getState().setActiveView("reviewer")
        : useUiStore.getState().openSettings("reviewer"),
  },
  {
    id: "view.codemap",
    group: "views", scope: "global",
    labelKey: "tabbar.codemap",
    // O for overview — M (map) is the meetings recorder's.
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("codemap"),
  },
  {
    id: "view.env",
    group: "views", scope: "global",
    labelKey: "tabbar.env",
    // Y: E, V and D are taken (and ⌘⌥D hides the Dock on macOS).
    defaultChord: null,
    run: () => useUiStore.getState().setActiveView("env"),
  },
  {
    id: "view.next",
    group: "views", scope: "global",
    labelKey: "shortcuts.cmdViewNext",
    defaultChord: "Mod+Alt+ArrowRight",
    run: () => cycleView(1),
  },
  {
    id: "view.prev",
    group: "views", scope: "global",
    labelKey: "shortcuts.cmdViewPrev",
    defaultChord: "Mod+Alt+ArrowLeft",
    run: () => cycleView(-1),
  },

  /*
   * The Editor's own actions.
   *
   * These used to be a `keydown` listener inside `EditorView` comparing `e.key` to literals, which
   * meant the four most-used things in the editor were the only shortcuts in the app nobody could
   * rebind — and they were listed under "reserved" as though they belonged to Monaco, which they
   * never did. They run through the same registry as everything else now; what is still genuinely
   * Monaco's is what remains in `EDITOR_RESERVED`.
   *
   * Every default here carries Mod deliberately. A chord without it is suppressed while the caret
   * is in a text field — Monaco included — which is exactly where an editor shortcut is pressed.
   * F-keys are the exception the handler makes, so F11 is bindable by hand if that is the habit.
   */
  {
    // JetBrains' «Search Everywhere»: files, symbols, text and actions in one box. ⇧⇧ — a double tap
    // of Shift alone, watched by `lib/modifierTap` — because that is where JetBrains users reach for
    // it, and it takes no chord from anything. ⌘P and ⌘T open the same box on their own tabs.
    id: "editor.searchEverywhere",
    group: "editor", scope: "global",
    label: { es: "Buscar en todo", en: "Search everywhere" },
    defaultChord: "Shift Shift",
    run: () => useEditorCommandStore.getState().send("searchEverywhere"),
  },
  {
    id: "editor.goToFile",
    group: "editor", scope: "global",
    labelKey: "editor.goToFile",
    defaultChord: "Mod+P",
    run: () => useEditorCommandStore.getState().send("goToFile"),
  },
  {
    // VS Code's «Open Recent» for files: the files last opened in this repository. Not ⌘E (Monaco's
    // "find with selection" on a Mac) nor Ctrl+R (the webview's reload).
    id: "editor.openRecent",
    group: "editor", scope: "global",
    labelKey: "editor.openRecent",
    defaultChord: "Mod+Alt+R",
    run: () => useEditorCommandStore.getState().send("openRecent"),
  },
  {
    id: "editor.explorer",
    group: "editor", scope: "global",
    labelKey: "editor.explorer",
    defaultChord: "Mod+Shift+E",
    run: () => useEditorCommandStore.getState().send("explorer"),
  },
  {
    id: "editor.findInProject",
    group: "editor", scope: "global",
    labelKey: "editor.searchInProject",
    defaultChord: "Mod+Shift+F",
    run: () => useEditorCommandStore.getState().send("findInProject"),
  },
  {
    id: "editor.anchors",
    group: "editor", scope: "global",
    labelKey: "anchors.title",
    // Not Mod+Shift+M, which the Remote view claims first (see `view.remote`).
    defaultChord: "Mod+Alt+M",
    run: () => useEditorCommandStore.getState().send("anchors"),
  },
  {
    id: "editor.bookmarks",
    group: "editor", scope: "global",
    labelKey: "bookmarks.title",
    defaultChord: "Mod+Alt+Shift+B",
    run: () => useEditorCommandStore.getState().send("bookmarks"),
  },
  {
    id: "editor.debug",
    group: "editor", scope: "global",
    labelKey: "debug.title",
    // Not ⇧⌘D, which VS Code uses for this — that is `git.pull` here, and a shortcut people press
    // all day outranks matching another app's letter. Nor ⌥⌘D, which it was: macOS keeps that one
    // system-wide for hiding the Dock, so on a Mac the press never reached the app.
    defaultChord: "Mod+Shift+D",
    run: () => useEditorCommandStore.getState().send("debug"),
  },
  {
    // The Outline panel, in the dock on the right. Not ⌥⌘O, which is the workspace switcher's; the
    // ⇧ makes it the Outline's the way it makes ⌥⌘⇧B the bookmarks'.
    id: "editor.outline",
    group: "editor", scope: "global",
    labelKey: "editor.outline",
    defaultChord: "Mod+Alt+Shift+O",
    run: () => useEditorCommandStore.getState().send("outline"),
  },
  {
    // The Changes panel, the Outline's neighbour in the dock, in the same ⌥⌘⇧ shape: D for diff,
    // since ⌥⌘⇧C is the editor's and ⌃⇧G (VS Code's) starts the git sequences here.
    id: "editor.changes",
    group: "editor", scope: "global",
    labelKey: "editor.toggleChanges",
    defaultChord: "Mod+Alt+Shift+D",
    run: () => useEditorCommandStore.getState().send("changes"),
  },
  /**
   * The debugger's own keys, the ones every IDE shares (user request, 2026-11-18: «algo más completo
   * de debug»): F5 continues, ⇧F5 stops, F10 / F11 / ⇧F11 step over, into and out. Each does nothing
   * without a session — and the steps nothing unless it is paused — so the keys are free otherwise.
   */
  {
    id: "debug.continue",
    group: "editor", scope: "editor",
    labelKey: "debug.continue",
    defaultChord: "F5",
    run: () => {
      const debug = useDebugStore.getState();
      if (debug.status === "paused") void debug.resume();
    },
  },
  {
    id: "debug.stop",
    group: "editor", scope: "editor",
    labelKey: "debug.stop",
    defaultChord: "Shift+F5",
    run: () => {
      const debug = useDebugStore.getState();
      if (debug.status !== "idle") void debug.stop();
    },
  },
  {
    id: "debug.stepOver",
    group: "editor", scope: "editor",
    labelKey: "debug.stepOver",
    defaultChord: "F10",
    run: () => {
      const debug = useDebugStore.getState();
      if (debug.status === "paused") void debug.step("over");
    },
  },
  {
    id: "debug.stepInto",
    group: "editor", scope: "editor",
    labelKey: "debug.stepInto",
    defaultChord: "F11",
    run: () => {
      const debug = useDebugStore.getState();
      if (debug.status === "paused") void debug.step("into");
    },
  },
  {
    id: "debug.stepOut",
    group: "editor", scope: "editor",
    labelKey: "debug.stepOut",
    defaultChord: "Shift+F11",
    run: () => {
      const debug = useDebugStore.getState();
      if (debug.status === "paused") void debug.step("out");
    },
  },
  {
    id: "editor.bookmarkToggle",
    group: "editor", scope: "editor",
    labelKey: "bookmarks.toggle",
    defaultChord: "Mod+Alt+B",
    run: () => useEditorCommandStore.getState().send("bookmarkToggle"),
  },
  {
    id: "editor.splitRight",
    group: "editor", scope: "editor",
    labelKey: "editor.splitRight",
    defaultChord: "Mod+\\",
    run: () => useEditorCommandStore.getState().send("splitRight"),
  },
  // Under, in the same column. ⌘⌥J: ⌘⇧\ would be a Shift on a symbol (`|` on most layouts), and the
  // arrows with ⌘⌥ are Monaco's add-cursor and, on some Windows machines, the screen rotation.
  {
    id: "editor.splitDown",
    group: "editor", scope: "editor",
    labelKey: "editor.splitDown",
    defaultChord: "Mod+K Mod+\\",
    run: () => useEditorCommandStore.getState().send("splitDown"),
  },
  // VS Code's own two: a symbol of the whole repository by name, and the tab closed last.
  {
    id: "editor.goToSymbol",
    group: "editor", scope: "global",
    labelKey: "editor.goToSymbol",
    defaultChord: "Mod+T",
    run: () => useEditorCommandStore.getState().send("goToSymbol"),
  },
  {
    id: "editor.reopenClosed",
    group: "editor", scope: "global",
    labelKey: "editor.reopenClosed",
    defaultChord: "Mod+Shift+T",
    run: () => useEditorCommandStore.getState().send("reopenClosed"),
  },
  {
    id: "editor.codeSnap",
    group: "editor", scope: "editor",
    labelKey: "codesnap.action",
    defaultChord: "Mod+Shift+C",
    run: () => useEditorCommandStore.getState().send("codeSnap"),
  },

  /*
   * Walk the open file's uncommitted hunks — ⌥F5 forward, ⇧⌥F5 back — opening the inline change peek
   * at each stop, which is what VS Code binds Go to Next/Previous Change to. Matching it is the same
   * argument `F2` above makes: the muscle memory is already there.
   *
   * A function key because the two places it has to work are the two hardest to bind for. Monaco ships
   * `F7`/`F8`/`F12` and their shifted variants, and Monaco handles its own chord first and
   * `preventDefault`s it — so a bare function key it claims is silently dead in the editor, which is
   * the only place "next change" means anything. And a chord without ⌘/Ctrl is otherwise suppressed
   * while the caret is in a text field, which `isTypingTarget` counts the code editor as; `Alt` plus a
   * function key clears that twice over.
   *
   * ⌥F5 is free on both counts — the whole registry has exactly one function key today (`F2`), and
   * Monaco's own table does not reach F5.
   *
   * `Alt+Shift+F5`, not `Shift+Alt+F5`: modifiers are stored in `eventToChord`'s order (Mod, Ctrl, Alt,
   * Shift) and a chord written any other way is a string no keypress will ever produce.
   */
  {
    id: "editor.nextChange",
    group: "editor", scope: "editor",
    labelKey: "shortcuts.nextChange",
    defaultChord: "Alt+F5",
    run: () => useEditorCommandStore.getState().send("nextChange"),
  },
  {
    id: "editor.prevChange",
    group: "editor", scope: "editor",
    labelKey: "shortcuts.prevChange",
    defaultChord: "Alt+Shift+F5",
    run: () => useEditorCommandStore.getState().send("prevChange"),
  },

  /*
   * The explorer's four, all acting on the row the tree has focused.
   *
   * ⇧⌘N and ⌥⇧⌘N pair on purpose — one letter, the folder variant wearing the extra modifier — and
   * neither is taken. `F2` is the rename key in every file manager and IDE worth matching, and it
   * is the one kind of chord that can be bound bare: a function key produces no text, so it fires
   * with the caret in a field instead of typing into it. ⌘⌫ is the platform's own "move to trash",
   * which is exactly what this does.
   */
  {
    id: "editor.newFile",
    group: "editor", scope: "global",
    labelKey: "editor.newFile",
    defaultChord: "Mod+N",
    run: () => useEditorCommandStore.getState().send("newFile"),
  },
  {
    id: "editor.newFolder",
    group: "editor", scope: "global",
    labelKey: "editor.newFolder",
    defaultChord: "Mod+Shift+N",
    run: () => useEditorCommandStore.getState().send("newFolder"),
  },
  {
    id: "editor.renamePath",
    group: "editor", scope: "explorer",
    labelKey: "editor.rename",
    defaultChord: "F2",
    // Never from a field: the explorer's own name box keeps its keys.
    run: (e) => {
      if (isTypingTarget(e?.target ?? null)) return false;
      useEditorCommandStore.getState().send("renamePath");
    },
  },
  {
    id: "editor.deletePath",
    group: "editor", scope: "explorer",
    labelKey: "editor.delete",
    defaultChord: { mac: "Mod+Backspace", win: "Delete" },
    // Never from a field: the explorer's own name box keeps its keys.
    run: (e) => {
      if (isTypingTarget(e?.target ?? null)) return false;
      useEditorCommandStore.getState().send("deletePath");
    },
  },

  /*
   * The editor's own keys — everything that used to be `EDITOR_RESERVED`.
   *
   * They were unrebindable for two different reasons, and both are now dealt with rather than
   * documented. The first four were hard-coded `keydown` listeners inside `EditorView` comparing
   * `e.key` to literals — the same shape this file already replaced once for the file-tree actions,
   * and the same fix: they send through `editorCommandStore` like every other editor action. The
   * rest are **Monaco's**, and are carried by `monacoCommand` into `installEditorShortcuts`, which
   * rewrites the editor's own keybinding table to match whatever the user set here.
   *
   * The defaults are unchanged, and deliberately: they are VS Code's, which is the point of them.
   * What changes is that somebody who wants their JetBrains or Vim muscle memory back can now have
   * it, and the settings screen tells them when a choice collides instead of a fixed list of chords
   * nobody could move.
   */
  {
    id: "editor.save",
    group: "editor", scope: "global",
    labelKey: "editor.save",
    defaultChord: "Mod+S",
    // Not the editor's alone, despite the group it is listed under: see `saveActive`.
    run: saveActive,
    /**
     * And an editor action as well, which is what makes ⌘S reliable *with the caret in the code*.
     *
     * `run` above reaches the file through two hops — a store, then whichever group `EditorView`
     * believes is active — and every one of its conditions (the Editor being the visible view, the
     * active group ref pointing where you think it does) is a way for a press to land on nothing.
     * With focus in an editor, `installEditorShortcuts` dispatches to this action instead, and the
     * pane saves *its own* file. The registry still owns the chord, so rebinding moves both.
     */
    monacoCommand: "cf-save",
  },
  /**
   * Every unsaved tab of the project, through the same checked save — `saveAll` in `EditorView`.
   *
   * ⌘⌥S because it is VS Code's on macOS (and Ctrl+Alt+S where Mod is Ctrl), and free here: nothing
   * in this registry, Monaco's table or the macOS menu claims it. A plain `run`, not a Monaco action:
   * it is about every tab, so it has to work with the caret anywhere — which the Mod chord does.
   */
  {
    id: "editor.saveAll",
    group: "editor", scope: "global",
    labelKey: "editor.saveAll",
    defaultChord: { mac: "Mod+Alt+S", win: "Mod+K S" },
    run: () => useEditorCommandStore.getState().send("saveAll"),
  },
  /**
   * Format the document.
   *
   * Monaco ships this on ⇧⌥F and it was reachable — but only in the languages something can format,
   * and when nothing can it does nothing at all, silently, which reads as a broken key rather than
   * as a missing formatter. Routed through an action of ours so the key is rebindable like every
   * other, and so the silence can be answered (see `cf-format` in `EditorPane`), and so the
   * repository's own Prettier goes first.
   *
   * `Alt+Shift+F`, in `eventToChord`'s order. It was written `Shift+Alt+F`, which no keypress ever
   * produces — so the chord never reached `cf-format` at all, and ⇧⌥F fell through to Monaco's own
   * binding of the same key, bypassing everything this action adds.
   */
  {
    id: "editor.formatDocument",
    group: "editor", scope: "code",
    labelKey: "shortcuts.formatDocument",
    defaultChord: "Alt+Shift+F",
    monacoCommand: "cf-format",
  },
  /**
   * Every reference to the symbol under the caret, across the project, listed in the panel under
   * the editor — see `findReferences`. ⇧⌥F12 is VS Code's; Monaco's own ⇧F12 still opens its peek.
   */
  {
    id: "editor.findReferences",
    group: "editor", scope: "code",
    labelKey: "editor.findReferences",
    defaultChord: "Alt+Shift+F12",
    monacoCommand: "cf-find-references",
  },
  /**
   * Organize Imports — the compiler's: unused imports out, the rest merged per module and sorted
   * (`tsRefactors`).
   *
   * ⇧⌥O because it is VS Code's, and because it is already Monaco's own chord for the action that
   * runs it: `editor.action.organizeImports` asks the code action providers for
   * `source.organizeImports` and applies the one answer. Listed here so it moves like every other
   * editor key — and on macOS, where ⌥⇧O types `Ø` and no recorded chord can match it, Monaco's own
   * binding of the physical key is still there to catch it (the reason `editor.toggleWordWrap` gives).
   */
  {
    id: "editor.organizeImports",
    group: "editor", scope: "code",
    labelKey: "editor.organizeImports",
    defaultChord: "Alt+Shift+O",
    monacoCommand: "editor.action.organizeImports",
  },
  /**
   * Word wrap on and off — the Editor's preference (`editorDisplayStore`), not one pane's.
   *
   * ⌥Z because it is VS Code's, and free here: no command in this table and nothing in Monaco's
   * claims it. Two owners like ⌘S: with the caret in the code `installEditorShortcuts` hands it to
   * `cf-toggle-word-wrap` on that editor; anywhere else in the Editor — the tree, a tab — `run` flips
   * the same switch. A chord without ⌘ is held back while typing in a field, so it never eats a `z`.
   */
  {
    id: "editor.toggleWordWrap",
    group: "editor", scope: "code",
    labelKey: "editor.toggleWordWrap",
    defaultChord: "Alt+Z",
    monacoCommand: "cf-toggle-word-wrap",
    run: () => void useEditorDisplayStore.getState().toggleWordWrap(),
  },
  {
    id: "editor.closeTab",
    group: "editor", scope: "global",
    labelKey: "editor.closeTab",
    defaultChord: { mac: "Mod+W", win: ["Mod+W", "Mod+F4"] },
    // Two owners, one chord — exactly like ⌘S above, and for the same reason: `activeChords` keeps
    // one command per chord, so a second registry entry for the API client would silently lose its
    // binding to this one. The API client is offered it first and says whether it took it; its
    // `send` returns false unless the requests workspace is on screen.
    run: () => {
      if (useApiCommandStore.getState().send("closeTab")) return;
      useEditorCommandStore.getState().send("closeTab");
    },
  },
  {
    id: "editor.nextTab",
    group: "editor", scope: "editor",
    labelKey: "shortcuts.nextTab",
    defaultChord: { mac: ["Mod+Alt+ArrowRight", "Ctrl+Tab"], win: ["Mod+PageDown", "Mod+Tab"] },
    run: () => useEditorCommandStore.getState().send("nextTab"),
  },
  {
    id: "editor.prevTab",
    group: "editor", scope: "editor",
    labelKey: "shortcuts.prevTab",
    defaultChord: { mac: ["Mod+Alt+ArrowLeft", "Ctrl+Shift+Tab"], win: ["Mod+PageUp", "Mod+Shift+Tab"] },
    run: () => useEditorCommandStore.getState().send("prevTab"),
  },
  // Registered on the Monaco instance rather than on `window`, so it only fires with the caret in
  // the code — but the chord it is registered *with* now comes from here.
  {
    id: "editor.inlineEdit",
    group: "editor", scope: "code",
    labelKey: "shortcuts.inlineEdit",
    defaultChord: "Mod+I",
    monacoCommand: "cf-inline-edit",
  },
  // The selection to the repository's chat as an `@path:lines` mention. ⌘⌥A ("ask"): free in this
  // registry and in Monaco's table, and typeable on every layout (no symbol under it).
  {
    id: "editor.askChat",
    group: "editor", scope: "code",
    labelKey: "editor.askChat",
    defaultChord: "Mod+Alt+A",
    monacoCommand: "cf-ask-chat",
  },
  /**
   * Paste JSON as Code — the clipboard's JSON as types for the file's language (see
   * `components/editor/pasteJsonAsCode`).
   *
   * No key by default since 3.0.13: ⌘⇧V, which the quicktype extension uses, is VS Code's Markdown
   * preview (`editor.markdownPreview`), and the preview is the far more common reach. It stays in
   * the palette and can be bound in Settings.
   */
  {
    id: "editor.pasteJsonAsCode",
    group: "editor", scope: "code",
    labelKey: "pasteJson.action",
    defaultChord: null,
    monacoCommand: "cf-paste-json",
  },
  { id: "editor.find", group: "editor", scope: "code", labelKey: "shortcuts.findInFile", defaultChord: "Mod+F", monacoCommand: "actions.find" },
  { id: "editor.goToLine", group: "editor", scope: "code", labelKey: "shortcuts.goToLine", defaultChord: { mac: "Ctrl+G", win: "Mod+G" }, monacoCommand: "editor.action.gotoLine" },
  { id: "editor.toggleComment", group: "editor", scope: "code", labelKey: "shortcuts.toggleComment", defaultChord: "Mod+/", monacoCommand: "editor.action.commentLine" },
  {
    id: "editor.selectNextOccurrence",
    group: "editor", scope: "code",
    labelKey: "shortcuts.selectNextOccurrence",
    defaultChord: "Mod+D",
    monacoCommand: "editor.action.addSelectionToNextFindMatch",
  },
  {
    id: "editor.moveLineUp",
    group: "editor", scope: "code",
    labelKey: "shortcuts.moveLineUp",
    defaultChord: "Alt+ArrowUp",
    monacoCommand: "editor.action.moveLinesUpAction",
  },
  {
    id: "editor.moveLineDown",
    group: "editor", scope: "code",
    labelKey: "shortcuts.moveLineDown",
    defaultChord: "Alt+ArrowDown",
    monacoCommand: "editor.action.moveLinesDownAction",
  },
  {
    id: "editor.deleteLine",
    group: "editor", scope: "code",
    labelKey: "shortcuts.deleteLine",
    defaultChord: "Mod+Shift+K",
    monacoCommand: "editor.action.deleteLines",
  },
  { id: "editor.undo", group: "editor", scope: "code", labelKey: "shortcuts.undo", defaultChord: "Mod+Z", monacoCommand: "undo" },

  /*
   * The database workspace's actions.
   *
   * Scoped to `db` since 3.0.13, which is what lets them use the verbs every app shares — ⌘N new
   * console, ⌘P find a table (as ⌘P finds a file in the editor), ⌘R refresh, ⌘I ask the AI — instead
   * of the `Mod+Alt+…` letters they had to hide behind while every key was global.
   */
  {
    id: "db.newConsole",
    group: "database", scope: "db",
    labelKey: "db.newConsole",
    defaultChord: "Mod+N",
    run: newDbConsole,
  },
  {
    id: "db.connections",
    group: "database", scope: "db",
    labelKey: "db.dataSources",
    defaultChord: "Mod+Alt+C",
    run: () => {
      useUiStore.getState().openApiWorkspace("database");
      useDbModalStore.getState().openDbModal({ kind: "connections" });
    },
  },
  {
    id: "db.objectSearch",
    group: "database", scope: "db",
    labelKey: "db.objectSearch",
    defaultChord: "Mod+P",
    run: () => {
      useUiStore.getState().openApiWorkspace("database");
      useDbModalStore.getState().openDbModal({ kind: "objectSearch" });
    },
  },
  {
    id: "db.refresh",
    group: "database", scope: "db",
    labelKey: "db.refresh",
    defaultChord: "Mod+R",
    run: () => useDbCommandStore.getState().send("refresh"),
  },
  {
    id: "db.filter",
    group: "database", scope: "db",
    labelKey: "db.filter",
    defaultChord: "Mod+Alt+F",
    run: () => useDbCommandStore.getState().send("filter"),
  },
  {
    id: "db.apply",
    group: "database", scope: "db",
    labelKey: "db.apply",
    defaultChord: "Mod+Alt+Enter",
    run: () => useDbCommandStore.getState().send("apply"),
  },
  // ⌘I, the same "AI on what is in front of you" as the editor's ⌘I — the two are in different
  // scopes now, so they no longer collide.
  {
    id: "db.askAi",
    group: "database", scope: "db",
    labelKey: "db.askAi",
    defaultChord: "Mod+I",
    run: () => useDbCommandStore.getState().send("askAi"),
  },

  {
    id: "nav.back",
    group: "navigation", scope: "global",
    labelKey: "titlebar.goBack",
    defaultChord: { mac: "Ctrl+-", win: "Alt+ArrowLeft" },
    run: () => goHistory("back"),
  },
  {
    id: "nav.forward",
    group: "navigation", scope: "global",
    labelKey: "titlebar.goForward",
    defaultChord: { mac: "Ctrl+_", win: "Alt+ArrowRight" },
    run: () => goHistory("forward"),
  },

  {
    id: "project.switcher",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdProjectSwitcher",
    defaultChord: "Mod+O",
    run: () => useUiStore.getState().toggleCommandPalette("projects"),
  },
  {
    id: "project.next",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdProjectNext",
    defaultChord: "Mod+Shift+PageDown",
    run: () => cycleProject(1),
  },
  {
    id: "project.prev",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdProjectPrev",
    defaultChord: "Mod+Shift+PageUp",
    run: () => cycleProject(-1),
  },
  {
    id: "workspace.switcher",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdWorkspaceSwitcher",
    defaultChord: "Mod+Alt+O",
    run: () => useUiStore.getState().toggleCommandPalette("workspaces"),
  },
  {
    id: "workspace.next",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdWorkspaceNext",
    defaultChord: "Mod+Alt+PageDown",
    run: () => cycleWorkspace(1),
  },
  {
    id: "workspace.prev",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdWorkspacePrev",
    defaultChord: "Mod+Alt+PageUp",
    run: () => cycleWorkspace(-1),
  },
  {
    id: "branch.switcher",
    group: "workspace", scope: "global",
    labelKey: "shortcuts.cmdBranchSwitcher",
    defaultChord: "Mod+Shift+B",
    run: () => useUiStore.getState().toggleBranchSwitcher(),
  },

  {
    id: "git.fetch",
    group: "git", scope: "global",
    labelKey: "statusbar.fetch",
    defaultChord: { mac: "Ctrl+Shift+G F", win: "Mod+Shift+G F" },
    run: fetchNow,
  },
  {
    id: "git.pull",
    group: "git", scope: "global",
    labelKey: "statusbar.pull",
    defaultChord: { mac: "Ctrl+Shift+G P", win: "Mod+Shift+G P" },
    run: pullNow,
  },
  {
    id: "git.push",
    group: "git", scope: "global",
    labelKey: "statusbar.push",
    defaultChord: { mac: "Ctrl+Shift+G U", win: "Mod+Shift+G U" },
    run: pushNow,
  },
  {
    id: "pr.fromLink",
    group: "git", scope: "global",
    labelKey: "prLink.menuItem",
    defaultChord: null,
    run: () => useUiStore.getState().togglePrLinkModal(),
  },

  /*
   * The API client's two.
   *
   * They existed before this — as a `keydown` listener inside `ApiView` comparing `e.key` to
   * "Enter" and "w" — which is to say they worked and could not be seen: not in the cheat sheet,
   * not in the keybindings screen, and not rebindable. `send` returns false when the requests
   * workspace is not on screen, so the chord falls through exactly as an unbound one would.
   */
  {
    id: "api.send",
    group: "api", scope: "api",
    labelKey: "api.send",
    defaultChord: "Mod+Enter",
    run: () => {
      useApiCommandStore.getState().send("send");
    },
  },
  {
    id: "vault.lock",
    group: "vault", scope: "global",
    labelKey: "vault.lock",
    // Deliberately not a bare chord: locking throws away the in-memory key, and every unsaved
    // entry with it. Mod+Alt+L: "lock" on a chord nothing else claims — Mod+Shift+K was the editor's
    // delete-line, listed first, so the lock never fired, and Mod+Shift+L opens a PR from its link.
    defaultChord: "Mod+Alt+L",
    run: () => {
      void import("../state/vaultStore").then(({ useVaultStore }) => {
        if (useVaultStore.getState().unlocked) void useVaultStore.getState().lock();
      });
    },
  },
  {
    id: "tab.1",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 1 del repositorio", en: "Repository tab 1" },
    defaultChord: "Mod+1",
    run: () => goToRepoTab(1),
  },
  {
    id: "tab.2",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 2 del repositorio", en: "Repository tab 2" },
    defaultChord: "Mod+2",
    run: () => goToRepoTab(2),
  },
  {
    id: "tab.3",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 3 del repositorio", en: "Repository tab 3" },
    defaultChord: "Mod+3",
    run: () => goToRepoTab(3),
  },
  {
    id: "tab.4",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 4 del repositorio", en: "Repository tab 4" },
    defaultChord: "Mod+4",
    run: () => goToRepoTab(4),
  },
  {
    id: "tab.5",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 5 del repositorio", en: "Repository tab 5" },
    defaultChord: "Mod+5",
    run: () => goToRepoTab(5),
  },
  {
    id: "tab.6",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 6 del repositorio", en: "Repository tab 6" },
    defaultChord: "Mod+6",
    run: () => goToRepoTab(6),
  },
  {
    id: "tab.7",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 7 del repositorio", en: "Repository tab 7" },
    defaultChord: "Mod+7",
    run: () => goToRepoTab(7),
  },
  {
    id: "tab.8",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 8 del repositorio", en: "Repository tab 8" },
    defaultChord: "Mod+8",
    run: () => goToRepoTab(8),
  },
  {
    id: "tab.9",
    group: "views",
    scope: "global",
    label: { es: "Pestaña 9 del repositorio", en: "Repository tab 9" },
    defaultChord: "Mod+9",
    run: () => goToRepoTab(9),
  },
  {
    id: "rail.1",
    group: "views",
    scope: "global",
    label: { es: "App 1 del riel", en: "Rail app 1" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+1", win: "Alt+1" },
    allowInText: true,
    run: () => goToRailApp(1),
  },
  {
    id: "rail.2",
    group: "views",
    scope: "global",
    label: { es: "App 2 del riel", en: "Rail app 2" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+2", win: "Alt+2" },
    allowInText: true,
    run: () => goToRailApp(2),
  },
  {
    id: "rail.3",
    group: "views",
    scope: "global",
    label: { es: "App 3 del riel", en: "Rail app 3" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+3", win: "Alt+3" },
    allowInText: true,
    run: () => goToRailApp(3),
  },
  {
    id: "rail.4",
    group: "views",
    scope: "global",
    label: { es: "App 4 del riel", en: "Rail app 4" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+4", win: "Alt+4" },
    allowInText: true,
    run: () => goToRailApp(4),
  },
  {
    id: "rail.5",
    group: "views",
    scope: "global",
    label: { es: "App 5 del riel", en: "Rail app 5" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+5", win: "Alt+5" },
    allowInText: true,
    run: () => goToRailApp(5),
  },
  {
    id: "rail.6",
    group: "views",
    scope: "global",
    label: { es: "App 6 del riel", en: "Rail app 6" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+6", win: "Alt+6" },
    allowInText: true,
    run: () => goToRailApp(6),
  },
  {
    id: "rail.7",
    group: "views",
    scope: "global",
    label: { es: "App 7 del riel", en: "Rail app 7" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+7", win: "Alt+7" },
    allowInText: true,
    run: () => goToRailApp(7),
  },
  {
    id: "rail.8",
    group: "views",
    scope: "global",
    label: { es: "App 8 del riel", en: "Rail app 8" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+8", win: "Alt+8" },
    allowInText: true,
    run: () => goToRailApp(8),
  },
  {
    id: "rail.9",
    group: "views",
    scope: "global",
    label: { es: "App 9 del riel", en: "Rail app 9" },
    // ⌘⌥ on the Mac; plain Alt on Windows, where Alt with a digit types nothing and is what every
    // tabbed program there uses for "the Nth one".
    defaultChord: { mac: "Mod+Alt+9", win: "Alt+9" },
    allowInText: true,
    run: () => goToRailApp(9),
  },
  {
    // VS Code's ⌘K ⌘S, beside ⌘⌥K and «?», which open the cheat sheet: this one opens the screen
    // where the keys are changed.
    id: "app.keybindings",
    group: "general",
    scope: "global",
    label: { es: "Editar los atajos", en: "Edit keyboard shortcuts" },
    defaultChord: "Mod+K Mod+S",
    run: () => useUiStore.getState().openSettings("keybindings"),
  },
  {
    // VS Code's «Source Control»: Changes is this app's. And the first key of every git sequence —
    // ⌃⇧G then P pulls — so it shows the list of letters while it waits (see the dispatcher).
    id: "git.openChanges",
    group: "git",
    scope: "global",
    label: { es: "Control de código (Cambios)", en: "Source control (Changes)" },
    defaultChord: { mac: "Ctrl+Shift+G", win: "Mod+Shift+G" },
    run: () => {
      if (!useWorkspaceStore.getState().activeProject()) return false;
      useUiStore.getState().setActiveView("changes");
    },
  },
  {
    // ⌘R in Graph and Changes: "refresh" is what ⌘R means in every app here, and for a repository
    // that is a fetch. Not the old ⌘⇧R, which belongs to Monaco's refactor menu.
    id: "git.refreshView",
    group: "git",
    scope: "git",
    label: { es: "Actualizar (fetch)", en: "Refresh (fetch)" },
    defaultChord: "Mod+R",
    run: () => void fetchNow(),
  },
]);

/**
 * Every command, from every catalog file. The core above holds the app-wide ones; each area keeps
 * its own in `lib/shortcutCatalog/<area>.ts`, so adding a key to Notes does not mean editing the
 * same thousand lines as adding one to the database.
 */
const ALL_SHORTCUTS = [
  ...CORE_SHORTCUTS,
  ...GIT_SHORTCUTS,
  ...EDITOR_SHORTCUTS,
  ...DATA_SHORTCUTS,
  ...AI_SHORTCUTS,
  ...DOCS_SHORTCUTS,
  ...PLATFORM_SHORTCUTS,
  ...SHELL_SHORTCUTS,
];

/** Every command id there is — the union of the literal ids in every catalog. */
export type ShortcutId = (typeof ALL_SHORTCUTS)[number]["id"];

export const SHORTCUT_COMMANDS: readonly ShortcutCommand[] = ALL_SHORTCUTS as readonly ShortcutCommand[];

export const SHORTCUT_BY_ID = new Map<string, ShortcutCommand>(SHORTCUT_COMMANDS.map((c) => [c.id, c]));

