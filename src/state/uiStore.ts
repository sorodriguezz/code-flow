import { create } from "zustand";
import type { HostingProvider } from "../lib/vcsProviders";
import type { ApiSettingsTab } from "./apiModalStore";
// Type-only, so this does not close the loop with `lib/shortcuts`, which imports this store to run
// its commands. Erased at compile time; there is no runtime cycle.
import type { ShortcutGroup } from "../lib/shortcuts";

/** `api`, `agents`, `stories`, `remote`, `notes`, `diagrams`, `vault` and `chat` are the odd ones
 * out: the built-in API client, the agent console, the user-stories workspace, the SSH host
 * manager, the Markdown notebook, the diagram library, the keyring and the chat workspace all
 * render whether or not a project is open (see `App.tsx`), and all eight are reached from the app
 * rail down the right edge rather than from the tab bar.
 *
 * Six of them are scoped to the *workspace*. The keyring is not — it is global, and its list merely
 * narrows by workspace. See `vaultStore`'s closing comment for why that difference matters. */
export type MainView =
  | "graph"
  | "changes"
  | "editor"
  /** The CI/CD screen. Repository-scoped like the three above it, and the only one of them
   * that is **conditional**: it exists only while the repository is linked to a host that is
   * connected. See `pipelinesAvailable` and the guard in `App.tsx`. */
  | "pipelines"
  /** The Revisor: where the commit in view stands across every check («Estado del commit»), and
   * the project's quality pipeline — build, tests, SonarQube, Quality Gate. Repository-scoped and
   * conditional like Pipelines, for another reason: it exists only while the user has switched it on
   * in Settings › Revisor. See `reviewerEnabled` and the guard in `App.tsx`. */
  | "reviewer"
  /** «Mapa» — the repository's folders, files and the imports between them, from the same map the
   *  agents read (`codemap`). Repository-scoped like Graph, Changes and Editor, and unconditional. */
  | "codemap"
  /** «Entorno» — the repository's env files side by side, and what its code reads. Repository-scoped
   *  and unconditional, like Mapa; see `components/env`. */
  | "env"
  | "api"
  | "agents"
  | "stories"
  | "remote"
  | "notes"
  | "diagrams"
  /** Flujos — node-based automations. Workspace-scoped and rail-reached like the seven above; see
   *  `components/flows`. */
  | "flows"
  /** Arquitectura — architecture documents as JSON, with review, simulation, decisions and AI.
   *  Workspace-scoped and rail-reached like Diagramas, whose table it shares; see
   *  `components/architecture`. */
  | "architecture"
  /** Diseño — UI/UX design driven by AI: screens as real layout, tokens, components, flows and a
   *  prototype, exported to React and attachable to a repository. Workspace-scoped and rail-reached
   *  like Arquitectura; see `components/design`. */
  | "design"
  /** Herramientas — the local developer toolbox (encoders, JWT, formatters, generators…). Not
   *  scoped to anything: rail-reached like the apps above, renders with no project open; see
   *  `components/toolbox`. */
  | "toolbox"
  /** Contenedores — Docker, Podman, Kubernetes and Azure, found on this machine. Machine-wide like
   *  the toolbox: rail-reached, renders with no project open. It lived in the bottom dock until
   *  2026-11-19, when it moved to an app of its own (user: «tiene muchas funcionalidades»); see
   *  `components/containers/ContainersView`. */
  | "containers"
  | "vault"
  /**
   * The chat workspace — the odd one among the odd ones, and for a different reason than the vault.
   *
   * It is reached from the rail and it renders with no project open, like the seven above it. But
   * where the vault is global *because a secret outlives the workspace it was typed in*, chat is
   * global because of a deliberate product decision about the shape of the list: **one flat
   * conversation list, ChatGPT's model**, not one list per workspace. A `workspace_id` is still
   * written on every conversation — backup groups by it, and the run-isolation stamp needs it — but
   * the sidebar does not filter on it, so switching workspace does not change what you can see.
   *
   * The consequence to keep in mind when touching this: a conversation is *not* guaranteed to be
   * about the repository, or about any repository. A repo-less conversation is now the default
   * case, which is why this id has to be in `WORKSPACE_VIEWS` in `App.tsx` — see the argument
   * there — and why the chat's own commands treat `projectId: null` as ordinary rather than as a
   * missing precondition.
   */
  | "chat";

/** The views that are the open repository's — its tabs — as against the workspace's apps. */
export const REPO_VIEWS: MainView[] = ["graph", "changes", "editor", "reviewer", "codemap", "env", "pipelines"];

/**
 * Views that were retired, and where what they showed lives now. A view's name also arrives from
 * outside the type system — a flow's «open a view» node saved earlier, a notification kept from
 * another run, a link — and one that names nothing mounted would leave the window blank.
 *
 * `quality` was «Calidad», a tab of its own in the first days of 3.0: it is the Revisor's first
 * screen now, «Estado del commit».
 */
const RETIRED_VIEWS: Record<string, MainView> = { quality: "reviewer" };

/** The view a name stands for today. */
export function liveView(view: string): MainView {
  return RETIRED_VIEWS[view] ?? (view as MainView);
}

/** The three directions the stories section works in. Its own sub-tab, one level under the view. */
export type StoriesMode = "batches" | "review" | "wiki";
/** What the list of Especificación shows: everything, or one of its three kinds. */
export type StoriesFilter = "all" | StoriesMode;

export type SettingsSectionId =
  | "appearance"
  | "general"
  | "keybindings"
  | "editor"
  | "projects"
  | "git"
  | "terminal"
  | "azure"
  | "claude"
  | "backup"
  | "installations"
  | "remote"
  /** The password manager's own settings — auto-lock, clipboard, generator defaults. They used to
   *  live in a modal inside the vault, which is the one place a setting is looked for last. */
  | "vault"
  /** What the app tells you about, and how loudly. Split out of the notification bell's popover,
   *  where a global preference had no business hiding. */
  | "notifications"
  /** The Revisor's switch, the local SonarQube server, the rules and the connected servers. */
  | "reviewer"
  | "review"
  /** What listens and what speaks: microphone, speaker, Whisper models and voices, dictation,
   *  meetings and the reading aloud. Out of the AI section, where three of its panes used to sit. */
  | "voice"
  /** Codi, the voice assistant: listening, thinking, its voice, the desktop, routines, privacy. */
  | "codi"
  /** Which engine does each AI action and what it is told — a section of its own, one pane per area. */
  | "tasks"
  /** Skills and MCP servers: what a model may use beside reading and writing code. */
  | "tools"
  /** The database client's drivers, which otherwise live only inside «Orígenes de datos». */
  | "databases"
  /** Reference repositories: other code bases cloned as memory for the AI surfaces. */
  | "references"
  /** How the app is used — apps, time, AI by area, git — globally and per workspace. */
  | "statistics"
  | "api";

/**
 * The two workspaces inside the API tab.
 *
 * `requests` is the Postman-style client, `database` the DataGrip-style one. They share a tab
 * because they share a *scope*: both belong to the workspace and neither follows the selected
 * repository, which is exactly what the note at the top of `TabBar` is about. Splitting them into
 * two main tabs would put a workspace-scoped tab next to three repo-scoped ones twice over.
 */
export type ApiWorkspace = "requests" | "database";

/**
 * Which half of «Bases de datos» is on screen: the data sources, or the brokers («Mensajería»).
 *
 * Not a third `ApiWorkspace`: a workspace is a rail app with a window of its own, and the person who
 * asked for the broker explorer did not ask for one more of those (2026-12-05). It is a section of
 * the databases explorer, chosen from the same switch as «Explorador» and «Historial».
 */
export type DatabasePart = "data" | "messaging";

/** The rail's key for a view: the API tab's two halves are two apps. */
export function viewKeyOf(view: MainView, workspace: ApiWorkspace): string {
  return view === "api" ? `api:${workspace}` : view;
}

/** Whether a view can be seen in this window — the one being worked in, or one beside it. */
export function viewShown(
  ui: { activeView: MainView; apiWorkspace: ApiWorkspace; beside: string[] },
  view: MainView,
  workspace?: ApiWorkspace,
): boolean {
  if (ui.activeView === view && (workspace === undefined || ui.apiWorkspace === workspace)) return true;
  return ui.beside.some((key) => (workspace ? key === `${view}:${workspace}` : key === view || key.startsWith(`${view}:`)));
}

/** `viewShown` as a hook. */
export function useViewShown(view: MainView, workspace?: ApiWorkspace): boolean {
  return useUiStore((s) => viewShown(s, view, workspace));
}

/** Which group the command palette lists. Scoped openings come from the keyboard shortcuts —
 * "switch repository" wants a list of repositories, not everything the app can do. */
export type PaletteScope = "all" | "workspaces" | "projects";

interface UiState {
  activeView: MainView;
  /**
   * Every app on screen when the window shows more than one at once (`panesStore`), by the key the
   * rail knows it by — `activeView` is the one being worked in and is among them. Empty with one app
   * on screen. Whether an app *can be seen* is asked through `viewShown`; `activeView` alone answers
   * where the keyboard is.
   */
  beside: string[];
  /**
   * The repository tab last on screen — what going back to the repository from an app returns to.
   * It always went to the graph, so an hour in the editor, a minute in Notas and back left the
   * editor behind (user report, 2026-10-20). Kept by the subscription at the end of this file,
   * whatever set the view. In memory only: a restart opens on the graph, as it always has.
   */
  lastRepoView: MainView;
  /** Back from an app to the repository, on the tab it was left on. */
  returnToRepo: () => void;
  /**
   * Which stories sub-tab is showing.
   *
   * Here rather than in the view's own `useState` because something outside it has to be able to
   * open it: a notification saying the wiki page finished has to land the user *on the wiki*, and
   * a completion that drops you on whichever tab you happened to leave open is a completion you
   * have to go looking for.
   */
  storiesMode: StoriesMode;
  storiesFilter: StoriesFilter;
  /** Settings is a modal overlaid on top of the current view, not a view itself — closing
   * it just reveals whatever was already showing underneath. */
  settingsOpen: boolean;
  settingsSection: SettingsSectionId;
  /** Which provider tab the "Integrations" settings section should open on — lets a "needs a
   * GitHub token" hint deep-link straight to the GitHub form instead of the default Azure one.
   * Wider than `VcsProvider` because Jira lives on that screen too without hosting any code. */
  settingsHostingProvider: HostingProvider;
  /** Repo-relative path the Editor tab should jump to open next; consumed once then cleared. */
  pendingEditorPath: string | null;
  /** 1-based line to reveal in that file — set when the jump came from a search hit, so the
   * editor lands on the match instead of at the top of the file. */
  pendingEditorLine: number | null;
  /** A page the editor should open as a tab of its own (`lib/webPreview.ts`); consumed once. The
   *  nonce lets the same address be asked for twice in a row. */
  pendingWebPage: { url: string; nonce: number } | null;
  /** The AI panel (PRs / open questions / change analysis) is a persistent left-docked panel,
   * not a tab — it stays mounted and scoped to whatever project is active regardless of which
   * main view or project the user switches to. */
  aiPanelOpen: boolean;
  /** The command palette and the shortcuts cheat sheet live here rather than as local state in
   * the title bar / editor, because keyboard shortcuts have to reach them from anywhere. */
  commandPaletteOpen: boolean;
  commandPaletteScope: PaletteScope;
  shortcutsModalOpen: boolean;
  /**
   * Which groups the cheat sheet should list, or `null` for all of them.
   *
   * Opened with ⌘⌥K it is the whole keyboard — every group, which is what a cheat sheet asked for
   * from nowhere in particular should be. Opened from a button that belongs to one screen it is a
   * question about *that* screen, and answering it with six sections means scrolling past five to
   * reach the one you asked about.
   */
  shortcutsModalGroups: ShortcutGroup[] | null;
  /** Branch picking has its own modal (it checks out, rather than just navigating), so it gets
   * its own flag instead of a palette scope. */
  branchSwitcherOpen: boolean;
  /** "Review a PR from its link" — reachable from the assistant's "+" menu, the command palette
   * and a shortcut, none of which own the modal, so it lives here and is rendered once at the app
   * root. */
  prLinkModalOpen: boolean;
  /** The link the modal opens with — the PR already on screen when it was opened from that PR's
   *  "clone it after all". `null` means the modal looks at the clipboard instead. */
  prLinkModalUrl: string | null;
  /** "Clone a repository", lifted out of the sidebar's local state so the command palette can open
   *  it too — the sidebar still owns the modal and renders it. */
  cloneModalOpen: boolean;
  /** The project initializer — new projects from a framework template. Rendered once at the app
   *  root (`App.tsx`); opened from the projects panel and the command palette. */
  projectInitOpen: boolean;
  /** Which sub-tab the API client's settings section should open on, when asked for a specific one. */
  apiSettingsTab: ApiSettingsTab | undefined;
  /** Which of the API tab's two workspaces is on screen. */
  apiWorkspace: ApiWorkspace;
  /** Inside «Bases de datos»: the data sources or the brokers. */
  databasePart: DatabasePart;
  /**
   * A nonce bumped every time something asks for the chat composer to take the caret.
   *
   * A counter rather than a boolean, and a counter rather than a ref handed around, for the reason
   * `apiCommandStore` keeps a nonce: pressing ⌘L twice in a row has to focus twice, and two
   * identical requests are one unchanged value to a store subscriber. The composer watches this and
   * calls `focus()` on each change; nothing has to be consumed or cleared, so a composer that is
   * not mounted yet simply misses a request it could not have honoured anyway.
   *
   * It lives here rather than in a command store of its own because `⌘L` is not shared with a
   * second owner the way `⌘S` is — there is exactly one composer per window — and because the
   * shortcut has to switch view *and* focus in one move, which is two writes to this store.
   */
  chatComposerFocus: number;
  setActiveView: (view: MainView) => void;
  setStoriesMode: (mode: StoriesMode) => void;
  setStoriesFilter: (filter: StoriesFilter) => void;
  /** Opens the stories section on a given sub-tab, in one move. */
  openStories: (mode: StoriesMode) => void;
  /**
   * The sub-tab a section should open on, consumed once and then cleared.
   *
   * Generic — a bare string rather than a union per section — because the settings search can land
   * on any pane in the window and would otherwise need a typed opener per section. The section that
   * reads it validates the value against its own tab list, so a stale id from a renamed pane falls
   * back to the first tab instead of rendering nothing. `apiSettingsTab` stays as it is: it is a
   * public entry point used from the API client itself, not just from search.
   */
  settingsTab: string | null;
  openSettings: (section: SettingsSectionId, hostingProvider?: HostingProvider) => void;
  /** Opens a section straight onto one of its panes — what a search result does when picked. */
  openSettingsAt: (section: SettingsSectionId, tab: string) => void;
  clearSettingsTab: () => void;
  /**
   * Opens the settings window on the API client's section, optionally on one of its sub-tabs.
   *
   * Its own action rather than a second argument to `openSettings`, because the sub-tab only means
   * anything for one section and threading it through the general opener would put an `api`-shaped
   * parameter on every call site that has nothing to do with the API client.
   */
  openApiSettings: (tab?: ApiSettingsTab) => void;
  setApiWorkspace: (workspace: ApiWorkspace) => void;
  /** Opens the API tab straight onto one of its workspaces — for the command palette and shortcuts,
   * which have to both switch view and pick a side. */
  openApiWorkspace: (workspace: ApiWorkspace) => void;
  setDatabasePart: (part: DatabasePart) => void;
  /** Opens «Bases de datos» on its «Mensajería» section — for the palette, the shortcut and Codi. */
  openMessaging: () => void;
  /**
   * Opens the chat workspace and asks its composer for the caret, in one move.
   *
   * Both halves matter: `chat.placeholder` has promised "⌘L to focus chat" in both dictionaries
   * since long before anything implemented it, and a chord that focused a composer on a screen you
   * are not looking at would be a stranger promise still.
   */
  focusChatComposer: () => void;
  toggleSettings: () => void;
  closeSettings: () => void;
  openInEditor: (relPath: string, line?: number) => void;
  clearPendingEditorPath: () => void;
  /** Opens a page — the user's own, see `lib/webPreview.ts` — as a tab of the editor. */
  openWebInEditor: (url: string) => void;
  clearPendingWebPage: () => void;
  toggleAiPanel: () => void;
  openAiPanel: () => void;
  openCommandPalette: (scope?: PaletteScope) => void;
  /** Re-pressing the same shortcut closes the palette; a *different* scope re-scopes the open
   * one instead, so ⌘O → ⌘⇧O doesn't require closing it in between. */
  toggleCommandPalette: (scope?: PaletteScope) => void;
  closeCommandPalette: () => void;
  /** `groups` narrows the sheet to those sections; omitted, it shows the whole keyboard. */
  toggleShortcutsModal: (groups?: ShortcutGroup[]) => void;
  closeShortcutsModal: () => void;
  toggleBranchSwitcher: () => void;
  closeBranchSwitcher: () => void;
  openPrLinkModal: (url?: string) => void;
  openCloneModal: () => void;
  closeCloneModal: () => void;
  openProjectInit: () => void;
  closeProjectInit: () => void;
  togglePrLinkModal: () => void;
  closePrLinkModal: () => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  activeView: "graph",
  beside: [],
  lastRepoView: "graph",
  // A conditional tab that has gone meanwhile (Pipelines, Revisor) is App's to send to the graph.
  returnToRepo: () => set({ activeView: get().lastRepoView, settingsOpen: false }),
  storiesMode: "batches",
  storiesFilter: "all",
  settingsOpen: false,
  settingsSection: "general",
  settingsHostingProvider: "azure",
  settingsTab: null,
  apiSettingsTab: undefined,
  apiWorkspace: "requests",
  databasePart: "data",
  chatComposerFocus: 0,
  pendingEditorPath: null,
  pendingEditorLine: null,
  pendingWebPage: null,
  aiPanelOpen: false,
  commandPaletteOpen: false,
  commandPaletteScope: "all",
  shortcutsModalOpen: false,
  shortcutsModalGroups: null,
  branchSwitcherOpen: false,
  prLinkModalOpen: false,
  prLinkModalUrl: null,
  cloneModalOpen: false,
  projectInitOpen: false,
  setActiveView: (view) => set({ activeView: liveView(view), settingsOpen: false }),
  setStoriesMode: (mode) => set({ storiesMode: mode }),
  setStoriesFilter: (filter) => set({ storiesFilter: filter }),
  // Settings closed too: it covers the whole app, and landing behind it looks like nothing
  // happened. Same reason `setActiveView` does it.
  openStories: (mode) => set({ activeView: "stories", storiesMode: mode, settingsOpen: false }),
  openSettings: (section, hostingProvider) =>
    set((s) => ({
      settingsOpen: true,
      settingsSection: section,
      settingsHostingProvider: hostingProvider ?? s.settingsHostingProvider,
      // Cleared, not carried: opening a section from the nav means "show me this section", and
      // landing on whichever pane a search picked half an hour ago is not that.
      settingsTab: null,
    })),
  openSettingsAt: (section, tab) =>
    set({ settingsOpen: true, settingsSection: section, settingsTab: tab }),
  clearSettingsTab: () => set({ settingsTab: null }),
  openApiSettings: (tab) =>
    set({ settingsOpen: true, settingsSection: "api", apiSettingsTab: tab }),
  setApiWorkspace: (apiWorkspace) => set({ apiWorkspace }),
  openApiWorkspace: (apiWorkspace) =>
    set({ activeView: "api", apiWorkspace, settingsOpen: false }),
  setDatabasePart: (databasePart) => set({ databasePart }),
  openMessaging: () =>
    set({ activeView: "api", apiWorkspace: "database", databasePart: "messaging", settingsOpen: false }),
  // Settings closed for the same reason `setActiveView` closes it: it covers the whole app, and a
  // composer focused behind it takes the keystrokes nobody can see the effect of.
  focusChatComposer: () =>
    set((s) => ({
      activeView: "chat",
      settingsOpen: false,
      chatComposerFocus: s.chatComposerFocus + 1,
    })),
  toggleSettings: () => set((s) => ({ settingsOpen: !s.settingsOpen })),
  closeSettings: () => set({ settingsOpen: false }),
  openInEditor: (relPath, line) =>
    set({
      activeView: "editor",
      pendingEditorPath: relPath,
      pendingEditorLine: line ?? null,
      settingsOpen: false,
    }),
  clearPendingEditorPath: () => set({ pendingEditorPath: null, pendingEditorLine: null }),
  openWebInEditor: (url) =>
    set((s) => ({
      activeView: "editor",
      pendingWebPage: { url, nonce: (s.pendingWebPage?.nonce ?? 0) + 1 },
      settingsOpen: false,
    })),
  clearPendingWebPage: () => set({ pendingWebPage: null }),
  toggleAiPanel: () => set((s) => ({ aiPanelOpen: !s.aiPanelOpen })),
  openAiPanel: () => set({ aiPanelOpen: true }),
  openCommandPalette: (scope = "all") => set({ commandPaletteOpen: true, commandPaletteScope: scope }),
  toggleCommandPalette: (scope = "all") =>
    set((s) => ({
      commandPaletteOpen: !(s.commandPaletteOpen && s.commandPaletteScope === scope),
      commandPaletteScope: scope,
    })),
  closeCommandPalette: () => set({ commandPaletteOpen: false }),
  // The scope is set on the way *open*, so reopening from a different button re-scopes rather than
  // inheriting where it was last opened from.
  toggleShortcutsModal: (groups) =>
    set((s) => ({
      shortcutsModalOpen: !s.shortcutsModalOpen,
      shortcutsModalGroups: s.shortcutsModalOpen ? null : (groups ?? null),
    })),
  closeShortcutsModal: () => set({ shortcutsModalOpen: false, shortcutsModalGroups: null }),
  toggleBranchSwitcher: () => set((s) => ({ branchSwitcherOpen: !s.branchSwitcherOpen })),
  closeBranchSwitcher: () => set({ branchSwitcherOpen: false }),
  openPrLinkModal: (url) => set({ prLinkModalOpen: true, prLinkModalUrl: url?.trim() || null }),
  openCloneModal: () => set({ cloneModalOpen: true }),
  closeCloneModal: () => set({ cloneModalOpen: false }),
  openProjectInit: () => set({ projectInitOpen: true }),
  closeProjectInit: () => set({ projectInitOpen: false }),
  togglePrLinkModal: () => set((s) => ({ prLinkModalOpen: !s.prLinkModalOpen, prLinkModalUrl: null })),
  closePrLinkModal: () => set({ prLinkModalOpen: false, prLinkModalUrl: null }),
}));

// Every way the view changes — an action, a shortcut, the tour's direct `setState` — passes here.
useUiStore.subscribe((state, previous) => {
  // A retired view written straight onto the store is sent on, like one `setActiveView` is handed.
  if (liveView(state.activeView) !== state.activeView) {
    useUiStore.setState({ activeView: liveView(state.activeView) });
    return;
  }
  if (state.activeView !== previous.activeView && REPO_VIEWS.includes(state.activeView) && state.lastRepoView !== state.activeView) {
    useUiStore.setState({ lastRepoView: state.activeView });
  }
});
