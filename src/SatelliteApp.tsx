import { Suspense, lazy, useEffect, useState, type ReactElement } from "react";
import { FolderGit2, Unlink } from "lucide-react";
import { ActivePill } from "./components/common/ActivePill";
import { EmptyState } from "./components/common/EmptyState";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { SatelliteTitleBar } from "./components/layout/SatelliteTitleBar";
import { ToastContainer } from "./components/common/Toast";
import { DictationOverlay } from "./components/dictation/DictationOverlay";
import { TitleTooltips } from "./components/common/TitleTooltips";
import { ConfirmModal } from "./components/common/ConfirmModal";
import { useObserveStore } from "./state/observeStore";
import { PromptModal } from "./components/common/PromptModal";
import { AgentAskModal } from "./components/agents/AgentAskModal";
import { startAgentCli } from "./state/agentCliStore";
import { ScopeShareModal } from "./components/common/ScopeShareModal";
import { ViewSkeleton } from "./components/common/ViewSkeleton";
import { DockSlot } from "./components/services/DockSlot";
import { useAccentStore } from "./state/accentStore";
import { useFileNestingStore } from "./state/fileNestingStore";
import { useCsvStore } from "./state/csvStore";
import { useThinkingDesignStore } from "./state/thinkingDesignStore";
import { useGlassStore } from "./state/glassStore";
import { useMotionStore } from "./state/motionStore";
import { usePowerSaveStore } from "./state/powerSaveStore";
import { useLanguageOverrideStore } from "./state/languageOverrideStore";
import { useIconRulesStore } from "./state/iconRulesStore";
import { useLanguageStore, useT } from "./state/languageStore";
import { useLayoutStore } from "./state/layoutStore";
import { FitArea } from "./components/common/FitArea";
import { CENTER_MIN } from "./lib/panelFit";
import { usePreferencesStore } from "./state/preferencesStore";
import { useRepoStore } from "./state/repoStore";
import { useTerminalStore } from "./state/terminalStore";
import { useThemeStore } from "./state/themeStore";
import { useUiStore, type ApiWorkspace, type MainView } from "./state/uiStore";
import { useWindowStore } from "./state/windowStore";
import { useWorkspaceStore } from "./state/workspaceStore";
import { useShortcutsStore } from "./state/shortcutsStore";
import { useAiProviderStore } from "./state/aiProviderStore";
import { getProject, startWatching, stopWatching } from "./lib/tauri/commands";
import { followRepoChanges } from "./lib/repoRefresh";
import { pipelinesAvailable, useVcsConnectionsStore } from "./state/vcsConnectionsStore";
import { MAIN_LABEL, WINDOW } from "./lib/windowIdentity";
import { startSatelliteUsageTracking } from "./lib/usageTracker";
import { startCodiBus } from "./lib/codi/bus";
import { startWindowBoundsTracking } from "./lib/windowControls";
import { useFloatingEditorShortcuts, useRemoteActionShortcuts } from "./lib/useGlobalShortcuts";
import { parseFileIslandRef } from "./lib/editorIslands";
import { onWindowMessage, sendTo } from "./lib/windowBus";
import { listenForReturnRequests } from "./lib/islandReturn";
import { showMainWindow } from "./lib/tauri/windows";
import { showDiagramHere } from "./lib/dbmlBridge";
import { showNoteHere } from "./lib/notesBridge";
import { showChatHere } from "./lib/chatBridge";
import { pushErrorToast } from "./state/toastStore";
import { SwitcherLock } from "./components/layout/SwitcherLock";
import { MultiDiffHost } from "./components/git/MultiDiffHost";
import { parseChatIslandRef } from "./lib/chatIslandSync";
import { chatTabKey, wsChatTabKey } from "./state/aiPanelStore";

/**
 * The whole of a satellite window.
 *
 * # What is deliberately not here
 *
 * No sidebar, no app rail, no tab bar, no settings, no command palette, no guided tour, no
 * notification centre, no update checker. Not as an economy — as the definition: a satellite holds
 * one thing, and every one of those is a way to make it hold something else. They are also the
 * heaviest part of the shell, so leaving them out is what makes a second window cost tens of
 * megabytes rather than the whole app again. `window.html` is a separate Vite entry so this is
 * enforced by the bundle rather than by discipline (see `vite.config.ts`).
 *
 * # What it follows
 *
 * **Nothing — it holds its own workspace.** An app window opens on the workspace of the window it
 * was opened from and from then on shows whatever its own title-bar picker is pointed at; it does
 * not move when the main window does (see `useSatelliteBoot`). A **repository** window's workspace
 * is its repository's, derived rather than chosen (see `RepoWindow`); if the repository is removed,
 * the window says so and waits rather than closing.
 *
 * What does cross the boundary: the workspace list itself (a workspace created, renamed or deleted
 * elsewhere — `workspaceStore`'s `workspaces` listener), settings (`settingsSync`), and, for a
 * repository window, the repository changing on disk — its own watcher (`RepoWindow`).
 */

const ApiView = lazy(() => import("./components/api/ApiView").then((m) => ({ default: m.ApiView })));
const AgentsView = lazy(() => import("./components/crew/CrewView").then((m) => ({ default: m.CrewView })));
const StoriesView = lazy(() => import("./components/stories/StoriesView").then((m) => ({ default: m.StoriesView })));
// Where a meeting started on this island gets ready to record (`meetingSetupState`).
const MeetingSetupHost = lazy(() => import("./components/notes/meetings/MeetingSetup").then((m) => ({ default: m.MeetingSetupHost })));
const RemoteView = lazy(() => import("./components/remote/RemoteView").then((m) => ({ default: m.RemoteView })));
const NotesView = lazy(() => import("./components/notes/NotesView").then((m) => ({ default: m.NotesView })));
const VaultView = lazy(() => import("./components/vault/VaultView").then((m) => ({ default: m.VaultView })));
const DiagramsView = lazy(() =>
  import("./components/diagrams/DiagramsView").then((m) => ({ default: m.DiagramsView })),
);
const ToolboxView = lazy(() => import("./components/toolbox/ToolboxView").then((m) => ({ default: m.ToolboxView })));
const ContainersView = lazy(() => import("./components/containers/ContainersView").then((m) => ({ default: m.ContainersView })));
const FlowsView = lazy(() => import("./components/flows/FlowsView").then((m) => ({ default: m.FlowsView })));
const ArchitectureView = lazy(() =>
  import("./components/architecture/ArchitectureView").then((m) => ({ default: m.ArchitectureView })),
);
const DesignView = lazy(() => import("./components/design/DesignView").then((m) => ({ default: m.DesignView })));
const PrototypeWindow = lazy(() => import("./components/design/PrototypeWindow").then((m) => ({ default: m.PrototypeWindow })));
/** `design-prototype:<id>` — kept here rather than imported, so the window's bundle does not pull
 *  Design in until the window is one. Same prefix as `components/design/PrototypeWindow`. */
const prototypeDesignOf = (refId: string) => (refId.startsWith("design-prototype:") ? refId.slice("design-prototype:".length) || null : null);
const ChatView = lazy(() => import("./components/chat/ChatView").then((m) => ({ default: m.ChatView })));
const QuickAskWindow = lazy(() =>
  import("./components/chat/QuickAskWindow").then((m) => ({ default: m.QuickAskWindow })),
);
// Its own chunk, and small: the voice assistant's window draws a face, two switches and a log.
const CodiWindow = lazy(() => import("./components/codi/CodiWindow").then((m) => ({ default: m.CodiWindow })));
const AttentionWindow = lazy(() => import("./components/layout/AttentionWindow").then((m) => ({ default: m.AttentionWindow })));
const ResizeHandles = lazy(() => import("./components/crew/float/ResizeHandles").then((m) => ({ default: m.ResizeHandles })));
const FloatWindow = lazy(() => import("./components/crew/float/FloatWindow").then((m) => ({ default: m.FloatWindow })));
const BrowserWindow = lazy(() => import("./components/browser/BrowserWindow").then((m) => ({ default: m.BrowserWindow })));
const PanelChat = lazy(() => import("./components/ai/PanelChat").then((m) => ({ default: m.PanelChat })));
const WorkspaceChat = lazy(() => import("./components/ai/WorkspaceChat").then((m) => ({ default: m.WorkspaceChat })));
const GraphView = lazy(() => import("./components/git/GraphView").then((m) => ({ default: m.GraphView })));
const ChangesPanel = lazy(() => import("./components/git/ChangesPanel").then((m) => ({ default: m.ChangesPanel })));
const EditorView = lazy(() => import("./components/editor/EditorView").then((m) => ({ default: m.EditorView })));
const PipelinesView = lazy(() =>
  import("./components/pipelines/PipelinesView").then((m) => ({ default: m.PipelinesView })),
);
// The same bottom panel the main window has, minus its services half — a satellite may not start
// processes. See `ServicesDock`.
const ServicesDock = lazy(() =>
  import("./components/services/ServicesDock").then((m) => ({ default: m.ServicesDock })),
);

/**
 * The rail apps a window can hold, keyed by the id the rail uses.
 *
 * The same ids `AppRail` builds its buttons from, because they are what the window's identity is
 * written in — `sat-app-api_requests` is the API client's window on any machine, in any language,
 * across restarts.
 */
const APP_VIEWS: Record<string, { view: MainView; workspace?: ApiWorkspace; render: () => ReactElement }> = {
  "api:requests": { view: "api", workspace: "requests", render: () => <ApiView /> },
  "api:database": { view: "api", workspace: "database", render: () => <ApiView /> },
  agents: { view: "agents", render: () => <AgentsView /> },
  stories: { view: "stories", render: () => <StoriesView /> },
  remote: { view: "remote", render: () => <RemoteView /> },
  notes: { view: "notes", render: () => <NotesView /> },
  diagrams: { view: "diagrams", render: () => <DiagramsView /> },
  flows: { view: "flows", render: () => <FlowsView /> },
  architecture: { view: "architecture", render: () => <ArchitectureView /> },
  design: { view: "design", render: () => <DesignView /> },
  toolbox: { view: "toolbox", render: () => <ToolboxView /> },
  containers: { view: "containers", render: () => <ContainersView /> },
  vault: { view: "vault", render: () => <VaultView /> },
  chat: { view: "chat", render: () => <ChatView /> },
};

/** The four tabs a repository window carries — the same set, and the same order, as the main
 *  window's tab bar. Pipelines is conditional there and conditional here for the same reason (see
 *  `RepoWindow`, which filters it with the main window's `pipelinesAvailable`). */
const REPO_TABS: { id: MainView; labelKey: "tabbar.graph" | "tabbar.changes" | "tabbar.editor" | "tabbar.pipelines"; render: () => ReactElement }[] = [
  { id: "graph", labelKey: "tabbar.graph", render: () => <GraphView /> },
  { id: "changes", labelKey: "tabbar.changes", render: () => <ChangesPanel /> },
  { id: "editor", labelKey: "tabbar.editor", render: () => <EditorView /> },
  { id: "pipelines", labelKey: "tabbar.pipelines", render: () => <PipelinesView /> },
];

/**
 * Settings, asked for from an island, opened where Settings is: the main window.
 *
 * Only the main window draws the settings panel, so a view that opened it here — «Compartir esta
 * colección» in a floating API client, «Configuración» of a tree, any «abrir ajustes» link — set a
 * flag nothing read, and the click did nothing. The flag is put back and the request goes to the
 * main window, brought forward, on the same section and tab.
 */
function useSettingsInMainWindow(): void {
  useEffect(
    () =>
      useUiStore.subscribe((state, previous) => {
        if (!state.settingsOpen || previous.settingsOpen) return;
        const section = state.settingsSection;
        const tab = (section === "api" ? state.apiSettingsTab : state.settingsTab) ?? "";
        useUiStore.setState({ settingsOpen: false });
        void showMainWindow()
          .catch(() => {})
          .then(() => sendTo(MAIN_LABEL, { kind: "open-settings", to: MAIN_LABEL, section, tab }))
          .catch((e: unknown) => pushErrorToast(String(e)));
      }),
    [],
  );
}

/** Everything a view needs to be able to read, and nothing the shell needed. */
function useSatelliteBoot(): boolean {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  useSettingsInMainWindow();

  useEffect(() => {
    void (async () => {
      await Promise.all([
        useThemeStore.getState().init(),
        useLayoutStore.getState().init(),
        usePreferencesStore.getState().init(),
        useLanguageStore.getState().init(),
        useAccentStore.getState().init(),
        useTerminalStore.getState().init(),
        useAiProviderStore.getState().init(),
        useShortcutsStore.getState().init(),
        useIconRulesStore.getState().init(),
        useFileNestingStore.getState().init(),
        useCsvStore.getState().init(),
        useThinkingDesignStore.getState().init(),
        useGlassStore.getState().init(),
        useMotionStore.getState().init(),
        usePowerSaveStore.getState().init(),
        // Settings › Estadísticas: what is done in this window (actions, chats, shortcuts), not time.
        Promise.resolve(startSatelliteUsageTracking(WINDOW.satellite?.kind ?? "app")),
        useLanguageOverrideStore.getState().init(),
        // The satellite draws its own title bar too, so the maximize button needs the same
        // rectangle tracking the main window's does.
        startWindowBoundsTracking(),
        useWindowStore.getState().init(),
        // Chat islands: the panel hides what they hold and takes it back (`lib/chatIslands`).
        WINDOW.satellite?.kind === "chat"
          ? import("./lib/chatIslands").then((m) => m.installChatIslands())
          : Promise.resolve(),
        // A chat island answers what other chats ask of its conversation (`lib/chatDelegate`).
        WINDOW.satellite?.kind === "chat" ? import("./lib/chatDelegate").then((m) => m.installChatDelegate()) : Promise.resolve(),
        // And shows the approvals its own conversation's turns ask for, here rather than in the main
        // window (`lib/askRouting`); `startAgentCli` subscribes to nothing else outside the main one.
        WINDOW.satellite?.kind === "chat" ? Promise.resolve(startAgentCli()) : Promise.resolve(),
        // Whether the repository's Pipelines tab exists — the main window's rule, read here too.
        useVcsConnectionsStore.getState().refresh(),
        // Lands on the workspace of the window it was opened from — see `workspaceStore`'s
        // `opener`. So a window detached while main sits on "Tienda" opens on "Tienda", and from
        // then on it holds whatever *it* is pointed at.
        useWorkspaceStore.getState().loadWorkspaces(),
      ]);
      // Spent. A reload of this window is not another "open it from there", so it must come back to
      // what it was switched to since, which its own key has.
      if (WINDOW.openedIn) {
        const url = new URL(window.location.href);
        url.searchParams.delete("ws");
        window.history.replaceState(window.history.state, "", url);
      }
      useAccentStore.getState().apply(useThemeStore.getState().resolved);
      setReady(true);
      // «Codi»'s actions for what this window holds — see `lib/codi/actions`. Not the ask box, which
      // holds a question rather than a screen of the app, nor Codi's own window, which holds Codi.
      const kind = WINDOW.satellite?.kind;
      if (kind && kind !== "quick" && kind !== "codi" && kind !== "float") startCodiBus();
    })().catch((cause: unknown) => {
      // Effects are outside React's error boundaries. Re-throw during render so a failed boot
      // offers the existing reload screen instead of leaving the loading skeleton forever.
      setError(cause instanceof Error ? cause : new Error(String(cause)));
    });
  }, []);

  /**
   * **This window does not follow the main one.**
   *
   * It used to: a `workspace` message on the bus moved every satellite. That made a detached window
   * a view onto whatever the shell happened to be showing, which is the opposite of what a second
   * window is for — you detach Notes precisely so you can keep it on one workspace while you go and
   * look at another. Each window now holds its own, chosen from its title bar and recorded under
   * its own key.
   *
   * Every time it is *opened* it opens where it was opened from — the workspace travels in its query
   * string, not on the bus — and a tray restore brings it back to the one it recorded. That happens
   * once, at boot, and is why the `workspace` bus message has no listener left at all.
   *
   * The one thing that must still cross the boundary is the workspace list: a workspace created or
   * renamed elsewhere belongs in this window's picker, and a window left pointing at a deleted one
   * would list rows nothing owns. `state:invalidate`'s `workspaces` frame carries both, and
   * `workspaceStore` answers it at module scope — in this window as in every other.
   */

  if (error) throw error;
  return ready;
}

/** The window that holds one app from the rail. */
function AppWindow({ refId }: { refId: string }) {
  const entry = APP_VIEWS[refId];
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const t = useT();

  // The view reads which sub-tool to show from `uiStore` — the API tab holds two — so the window's
  // identity is written there once rather than threaded through as a prop the main window never
  // passes.
  useEffect(() => {
    if (!entry) return;
    useUiStore.setState({
      activeView: entry.view,
      ...(entry.workspace ? { apiWorkspace: entry.workspace } : {}),
    });
  }, [entry]);

  /**
   * A schema opened from a repository in another window, when this is *the* Diagrams window.
   *
   * The reason it is here rather than in `SatelliteApp`: the message names a diagram, and only the
   * window that holds the Diagrams app can show one. Every other satellite ignores it, which is
   * what the `refId` guard says. See `lib/dbmlBridge.ts` for who sends it and why the workspace
   * travels with the id.
   */
  /** The main window's rail asked this island to come back (its corner button on the app). */
  useEffect(() => listenForReturnRequests(), []);

  /** `:notes isle TRANSPORTE` with this island already open: it turns to that workspace, as its own
   *  title-bar picker would. */
  useEffect(
    () =>
      onWindowMessage((message) => {
        if (message.kind !== "island-workspace" || message.to !== WINDOW.label) return;
        const store = useWorkspaceStore.getState();
        if (store.activeWorkspaceId !== message.workspaceId) store.setActiveWorkspace(message.workspaceId);
      }),
    [],
  );

  /** A `:` verb for this app (`:notes open Diario`): this window holds the app's stores, so it is
   *  the one that runs it. */
  useEffect(
    () =>
      onWindowMessage((message) => {
        if (message.kind !== "app-verb" || message.to !== WINDOW.label) return;
        void import("./lib/appVerbs").then((m) => m.runAppVerb(message.call));
      }),
    [],
  );

  /** Up and on a workspace: a verb typed together with `isle` (`:notes isle open Diario`) waits in
   *  the main window for this before it is sent. */
  const ready = workspaceId !== null && workspaceId !== "";
  useEffect(() => {
    if (ready) void sendTo(MAIN_LABEL, { kind: "app-verb-ready", to: MAIN_LABEL, refId });
  }, [ready, refId]);

  useEffect(() => {
    if (refId !== "diagrams") return;
    return onWindowMessage((message) => {
      if (message.kind !== "open-diagram" || message.to !== WINDOW.label) return;
      void showDiagramHere(message.workspaceId, message.diagramId).catch((e: unknown) =>
        pushErrorToast(String(e)),
      );
    });
  }, [refId]);

  /** «Tomar notas» on a call the main window noticed, when this is *the* Notes window. */
  useEffect(() => {
    if (refId !== "notes") return;
    return onWindowMessage((message) => {
      if (message.kind !== "meeting-take-notes" || message.to !== WINDOW.label) return;
      void import("./components/notes/meetings/MeetingSuggestion")
        .then(({ takeNotesHere }) => takeNotesHere(message.app))
        .catch((e: unknown) => pushErrorToast(String(e)));
    });
  }, [refId]);

  /** A note sent from a repository's Markdown file, when this is *the* Notes window — the same
   *  arrangement as the diagram above. See `lib/notesBridge.ts`. */
  useEffect(() => {
    if (refId !== "notes") return;
    return onWindowMessage((message) => {
      if (message.kind !== "open-note" || message.to !== WINDOW.label) return;
      void showNoteHere(message.workspaceId, message.noteId).catch((e: unknown) =>
        pushErrorToast(String(e)),
      );
    });
  }, [refId]);

  /**
   * A conversation handed over by the hotkey ask box, when this is *the* chat window.
   *
   * The same shape, one app along: the message names a conversation and only the window holding the
   * chat workspace can show one, which is what the `refId` guard says. The ask box routes to this
   * window in preference to the shell whenever it exists — detaching the chat is the user saying
   * this is where chats happen, and opening a second copy in the shell is the duplication the whole
   * multi-window design rules out. See `lib/chatBridge.ts`.
   */
  useEffect(() => {
    if (refId !== "chat") return;
    return onWindowMessage((message) => {
      if (message.kind !== "open-chat" || message.to !== WINDOW.label) return;
      void showChatHere(message.conversationId).catch((e: unknown) => pushErrorToast(String(e)));
    });
  }, [refId]);

  // A design's prototype, in a window of its own — not an app of the rail, so not in `APP_VIEWS`.
  const prototypeOf = prototypeDesignOf(refId);
  if (prototypeOf) {
    return (
      <ErrorBoundary resetKey={refId}>
        <Suspense fallback={<ViewSkeleton />}>
          <PrototypeWindow designId={prototypeOf} />
        </Suspense>
      </ErrorBoundary>
    );
  }

  if (!entry) {
    return <EmptyState icon={Unlink} title={t("windows.unknownApp")} subtitle={refId} />;
  }
  if (!workspaceId) {
    return <EmptyState icon={FolderGit2} title={t("common.noProjectOpen")} />;
  }

  return (
    <ErrorBoundary resetKey={refId}>
      <FitArea center={CENTER_MIN[entry.view]}>
        <Suspense fallback={<ViewSkeleton />}>{entry.render()}</Suspense>
      </FitArea>
      {refId === "notes" && (
        <Suspense fallback={null}>
          <MeetingSetupHost />
        </Suspense>
      )}
    </ErrorBoundary>
  );
}

/** The window that holds one repository: the same four tabs, its own terminal dock. */
function RepoWindow({ projectId }: { projectId: string }) {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) =>
    s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined,
  );
  const setActiveProject = useWorkspaceStore((s) => s.setActiveProject);
  const setRepoPath = useRepoStore((s) => s.setRepoPath);
  const [tab, setTab] = useState<MainView>("graph");
  const t = useT();
  // Fetch, pull and push, and only those three — see `useRemoteActionShortcuts`. They are the
  // chords the buttons in this window's title bar advertise, so they have to work in it.
  useRemoteActionShortcuts();

  const project = projects?.find((p) => p.id === projectId) ?? null;

  // Points this window's own copy of `repoStore` at the repository it holds. Per-window state over
  // a process-wide git engine: two windows on two repositories are two `repoStore`s and one Rust
  // side, which is exactly the split that makes a second window cheap.
  useEffect(() => {
    if (!project) return;
    setActiveProject(project.id);
    void setRepoPath(project.local_path);
  }, [project, setActiveProject, setRepoPath]);

  // Watches the repository this window holds, the way the main window watches its active one. It
  // never did: `start_watching` was called from `App` alone, so an edit made anywhere but here — an
  // agent, a terminal, a phone — never reached this window's Changes, graph or editor. The claim is
  // this window's own (the backend derives it from the window's label), so the main window leaving
  // the same repository cannot stop it, and the backend releases it if the window is destroyed.
  const repoPath = project?.local_path ?? null;
  useEffect(() => {
    if (!repoPath) return;
    void startWatching(repoPath).catch((e: unknown) => pushErrorToast(String(e)));
    const stopFollowing = followRepoChanges(() => repoPath);
    return () => {
      stopFollowing();
      void stopWatching(repoPath).catch(() => {});
    };
  }, [repoPath]);

  // The main window's rule for the Pipelines tab: only for a repository linked to a connected host.
  // This window drew it for every repository, where it opened on an error.
  const connections = useVcsConnectionsStore();
  const pipelinesOpen = pipelinesAvailable(project, connections);
  const tabs = pipelinesOpen ? REPO_TABS : REPO_TABS.filter(({ id }) => id !== "pipelines");
  useEffect(() => {
    if (tab === "pipelines" && !pipelinesOpen) setTab("graph");
  }, [tab, pipelinesOpen]);

  /**
   * A repository window's workspace is **its repository's**, not a choice.
   *
   * This window opens on whatever workspace was last recorded for it, which on a first boot is the
   * main window's — and that is routinely not the one holding this repository. So when the project
   * is not in the loaded list, ask the backend which workspace owns it and go there. `followWorkspace`
   * rather than `setActiveWorkspace`: the answer was derived, not picked, and recording it would
   * mean re-detaching this window silently rewrote where it opens.
   *
   * This is also why a repository window has no workspace picker: the picker would be offering to
   * put the window somewhere its own contents are not.
   */
  useEffect(() => {
    if (project || !workspaceId || !projects) return;
    let cancelled = false;
    void getProject(projectId)
      .then((row) => {
        if (cancelled || !row || row.workspace_id === workspaceId) return;
        void useWorkspaceStore.getState().followWorkspace(row.workspace_id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project, projectId, projects, workspaceId]);

  // The repository is not in this workspace and the backend does not know it either — it has been
  // removed. Waiting rather than closing: the window is cheap and the row may come back.
  if (workspaceId && projects && !project) {
    return (
      <div className="cf-sheet min-h-0 flex-1">
        <EmptyState
          icon={FolderGit2}
          title={t("windows.repoElsewhereTitle")}
          subtitle={t("windows.repoElsewhereBody")}
        />
      </div>
    );
  }

  if (!project)
    return (
      <div className="cf-sheet min-h-0 flex-1">
        <ViewSkeleton />
      </div>
    );

  return (
    <div className="flex h-full min-h-0 flex-col gap-1.5">
      {/* On the frame, above the sheet, in the main window's tab recipe: the same lifted sheet marks
          the open tab in both windows. */}
      <div className="-mt-1 flex shrink-0 items-center gap-0.5">
        {tabs.map(({ id, labelKey }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={`relative flex h-7 items-center rounded-md px-2.5 text-[13px] font-medium transition-colors ${
              tab === id
                ? "text-[var(--cf-text)]"
                : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            }`}
          >
            {tab === id && <ActivePill layoutId="cf-satellite-tab" variant="raised" />}
            <span className="relative">{t(labelKey)}</span>
          </button>
        ))}
      </div>
      {/* Same rule as the main window: a tab that has been opened stays mounted so switching away
          does not kill what is running in it — the editor's models, a pipeline's polling. Never
          visited, never mounted. */}
      <div className="cf-sheet cf-ambient-bg min-h-[120px] flex-1">
        <RepoTabs tab={tab} />
      </div>
      {/* Kept mounted once opened, as in the main window — see `DockSlot`. */}
      <DockSlot>
        <ServicesDock />
      </DockSlot>
    </div>
  );
}

const InvestigateHost = lazy(() => import("./components/observe/InvestigateDialog").then((m) => ({ default: m.InvestigateHost })));

/** «Investigar», asked for from an island holding Containers: it opens here, over that island. */
function Investigating() {
  const asked = useObserveStore((state) => state.request !== null);
  if (!asked) return null;
  return (
    <Suspense fallback={null}>
      <InvestigateHost />
    </Suspense>
  );
}

function RepoTabs({ tab }: { tab: MainView }) {
  const [visited, setVisited] = useState<Set<MainView>>(new Set(["graph"]));
  useEffect(() => {
    setVisited((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  }, [tab]);

  return (
    <>
      {REPO_TABS.filter(({ id }) => visited.has(id)).map(({ id, render }) => (
        <div key={id} className={tab === id ? "h-full cf-panel-in" : "hidden"}>
          <FitArea center={CENTER_MIN[id]}>
            <ErrorBoundary resetKey={id}>
              <Suspense fallback={<ViewSkeleton />}>{render()}</Suspense>
            </ErrorBoundary>
          </FitArea>
        </div>
      ))}
    </>
  );
}

/**
 * The window that holds one file torn out of the main window's editor — a floating editor, VS
 * Code's floating editor window. See `lib/editorIslands` for how its buffer gets here and back.
 *
 * Built like `RepoWindow` underneath, and much lighter on top: its project is its file's, derived
 * rather than chosen (and not recorded — see `workspaceStore`), its `repoStore` reads the working
 * tree for the change marks and nothing more, and it watches the repository so a file changed on
 * disk under it is noticed here as it is in the main window.
 */
function FileWindow({ refId }: { refId: string }) {
  const target = parseFileIslandRef(refId);
  const projectId = target?.projectId ?? null;
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) =>
    s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined,
  );
  const t = useT();
  // Save, Save All, close and word wrap from anywhere in the window — see the hook.
  useFloatingEditorShortcuts();

  const project = projectId ? (projects?.find((p) => p.id === projectId) ?? null) : null;
  /** Whether the store already says this window's project. The editor is not mounted before it
   *  does: it reads its project from the store, and a child's effects run before this component's —
   *  mounted any earlier, it would claim its file from whichever project the store happened to hold
   *  (the workspace load picks one of its own). */
  const settled = useWorkspaceStore((s) => project !== null && s.activeProjectId === project.id);

  // The editor reads its project from the workspace store, as everywhere else. Set without being
  // recorded: `setActiveProject` would write a settings row under this window's label, which is one
  // per file. The view is the Editor's, which is what its file watcher and its commands check.
  useEffect(() => {
    if (!project) return;
    useWorkspaceStore.setState({ activeProjectId: project.id });
    useUiStore.setState({ activeView: "editor" });
    useRepoStore.setState({ repoPath: project.local_path });
    void useRepoStore.getState().refreshStatus({ silent: true });
  }, [project]);

  // Its own claim on the repository's watcher, as a repository window makes: released with the
  // window, whatever the main window does with the same repository.
  const repoPath = project?.local_path ?? null;
  useEffect(() => {
    if (!repoPath) return;
    void startWatching(repoPath).catch(() => {});
    const stopFollowing = followRepoChanges(() => repoPath, { statusOnly: true });
    return () => {
      stopFollowing();
      void stopWatching(repoPath).catch(() => {});
    };
  }, [repoPath]);

  // Opened on the main window's workspace, which is normally the file's. When it is not, go where
  // the file is — derived, not picked, exactly as `RepoWindow` does.
  useEffect(() => {
    if (project || !projectId || !workspaceId || !projects) return;
    let cancelled = false;
    void getProject(projectId)
      .then((row) => {
        if (cancelled || !row || row.workspace_id === workspaceId) return;
        void useWorkspaceStore.getState().followWorkspace(row.workspace_id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [project, projectId, projects, workspaceId]);

  if (!target) {
    return (
      <div className="cf-sheet min-h-0 flex-1">
        <EmptyState icon={Unlink} title={t("windows.unknownApp")} subtitle={refId} />
      </div>
    );
  }
  if (workspaceId && projects && !project) {
    return (
      <div className="cf-sheet min-h-0 flex-1">
        <EmptyState icon={FolderGit2} title={t("windows.repoElsewhereTitle")} subtitle={t("windows.repoElsewhereBody")} />
      </div>
    );
  }
  if (!project || !settled) {
    return (
      <div className="cf-sheet min-h-0 flex-1">
        <ViewSkeleton />
      </div>
    );
  }
  return (
    <div className="cf-sheet min-h-0 flex-1 overflow-hidden">
      <ErrorBoundary resetKey={refId}>
        <Suspense fallback={<ViewSkeleton />}>
          <FitArea center={CENTER_MIN.editor}>
            <EditorView island={{ path: target.path }} />
          </FitArea>
        </Suspense>
      </ErrorBoundary>
    </div>
  );
}

/** The chat island on the conversation it shows now: the one it opened on, until the main window
 *  turns it to another (`lib/chatIslands`' `turnIsland`) — then its own entry in the satellites
 *  list says which. */
function OwnChatWindow() {
  const opened = WINDOW.satellite?.refId ?? "";
  const refId = useWindowStore((s) => s.satellites.find((satellite) => satellite.label === WINDOW.label)?.ref_id ?? opened);
  return <ChatWindow refId={refId} />;
}

/**
 * One assistant conversation in a window of its own — a chat island (`lib/chatIslands`). Its
 * workspace is the conversation's, derived as a repository window derives its own: a repository chat
 * goes where its repository is, a workspace chat to its workspace.
 */
function ChatWindow({ refId }: { refId: string }) {
  const ref = parseChatIslandRef(refId);
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) =>
    s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined,
  );
  const t = useT();
  const projectId = ref?.surface === "panel" ? ref.projectId : null;
  const project = projectId ? (projects?.find((p) => p.id === projectId) ?? null) : null;

  useEffect(() => {
    if (!ref || !workspaceId) return;
    if (ref.surface === "ws") {
      if (ref.workspaceId !== workspaceId) void useWorkspaceStore.getState().followWorkspace(ref.workspaceId);
      return;
    }
    if (!projects || project) return;
    let cancelled = false;
    void getProject(ref.projectId)
      .then((row) => {
        if (cancelled || !row || row.workspace_id === workspaceId) return;
        void useWorkspaceStore.getState().followWorkspace(row.workspace_id);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ref?.surface, ref?.conversationId, workspaceId, projects, project]);

  // The chat reads its repository from the store, as in the panel. Set, not recorded.
  useEffect(() => {
    if (project) useWorkspaceStore.setState({ activeProjectId: project.id });
  }, [project]);

  if (!ref) {
    return <EmptyState icon={Unlink} title={t("windows.unknownApp")} subtitle={refId} />;
  }
  const ready = ref.surface === "ws" ? workspaceId === ref.workspaceId : project !== null;
  if (!ready) return <ViewSkeleton />;
  return (
    <ErrorBoundary resetKey={refId}>
      <Suspense fallback={<ViewSkeleton />}>
        {ref.surface === "panel" ? (
          <PanelChat
            tabKey={chatTabKey(ref.conversationId)}
            projectId={ref.projectId}
            conversationId={ref.conversationId}
            fresh={false}
            active
          />
        ) : (
          <WorkspaceChat
            tabKey={wsChatTabKey(ref.conversationId)}
            workspaceId={ref.workspaceId}
            conversationId={ref.conversationId}
            fresh={false}
            focusChainId={null}
            active
          />
        )}
      </Suspense>
    </ErrorBoundary>
  );
}

/**
 * The quick-ask window: one composer, one answer, and nothing else at all.
 *
 * It is a satellite by construction — a second webview with none of the shell — but it is not a
 * satellite in the sense the other two are, which is why it does not go through `AppWindow`. The
 * others hold *a screen of the app*, so they carry the title bar, write their identity into
 * `uiStore`, and refuse to render until a workspace is known. This one holds a question. It is
 * summoned by a global hotkey on top of whatever the user was doing, is expected to be gone a few
 * seconds later, and a chrome bar above it would be most of its height.
 *
 * It does dispatch its own turn, and that is not a violation of the `isMainWindow()` rule — it is
 * what the rule actually says. Those guards exist around the things that *run in a webview and
 * outlive the call*: the chain executor, the service pollers, the git watchers. One `chat_send` is
 * none of those. The turn runs in the Rust process either way, so routing it through the main
 * window would move the `invoke` and nothing else, at the cost of a window-bus round trip on the
 * one surface whose whole promise is that it answers immediately. `AgentsView` in a satellite
 * already works this way.
 *
 * What keeps the main window authoritative is `aiRunStore.start`, which broadcasts `run-started`
 * before it does any local bookkeeping. The status bar is the only place in the app that claims to
 * list everything running, and it hears about a turn asked here exactly as it hears about one asked
 * anywhere else — so a run started from the ask box is visible, and stoppable, from the main window.
 */
function QuickWindow({ refId }: { refId: string }) {
  return (
    <ErrorBoundary resetKey={refId}>
      <Suspense fallback={<ViewSkeleton />}>
        <QuickAskWindow />
      </Suspense>
    </ErrorBoundary>
  );
}

export default function SatelliteApp() {
  const ready = useSatelliteBoot();
  const spec = WINDOW.satellite;

  /**
   * The narrowed union, which is the point: `SatelliteKind` in `lib/windowIdentity` admits all three
   * kinds `windows.rs` can build, so a fourth one added on the Rust side and forgotten here is a
   * compile error at the branches below rather than a window that paints a skeleton forever. That is
   * not hypothetical — `quick` was exactly that failure until `parseIdentity` learned to admit it.
   */
  const kind = spec?.kind ?? null;

  // No title bar, no modals: see `QuickWindow`. Everything below it belongs to a window that is
  // holding a screen, and this one is holding a question. Toasts do stay: a turn that fails to start
  // reports through them, and without a renderer here that error was said to nobody (720 px wide is
  // room enough for a card).
  if (ready && spec && kind === "quick") {
    return (
      // One sheet and no frame, so see-through it is a single layer — see `.cf-glass-solo`.
      // Rounded like Codi's: the window clips to `CODI_CORNER_RADIUS` (`windows.rs`), the sheet
      // draws the same curve and its hairline — see `.cf-round-shell`.
      <div className="cf-round-shell cf-glass-solo flex h-screen flex-col overflow-hidden">
        <QuickWindow refId={spec.refId} />
        <ToastContainer />
        <TitleTooltips />
      </div>
    );
  }

  // «Te necesitan»: frameless, always on top, one sheet — see `AttentionWindow`.
  if (ready && spec && kind === "attention") {
    return (
      <div className="cf-glass-solo flex h-screen flex-col overflow-hidden">
        <ErrorBoundary resetKey={spec.refId}>
          <Suspense fallback={<ViewSkeleton />}>
            <AttentionWindow />
          </Suspense>
        </ErrorBoundary>
        <ToastContainer />
        <TitleTooltips />
      </div>
    );
  }

  // Codi's window: frameless like the ask box, its own strip to drag and close by — see
  // `CodiWindow`. Toasts and the confirm dialog stay: a microphone the system refused is offered its
  // privacy page through the same dialog dictation uses (`reportMicError`). Mounted before the boot
  // is done too, so the strip and its close button are there from the first frame — a frameless
  // window has no other way out — and the body waits for `ready`.
  if (spec && kind === "codi") {
    return (
      <div className="cf-round-shell cf-glass-solo flex h-screen flex-col overflow-hidden">
        <ErrorBoundary resetKey={spec.refId}>
          <Suspense fallback={<ViewSkeleton />}>
            <CodiWindow ready={ready} />
          </Suspense>
        </ErrorBoundary>
        <ToastContainer />
        <ConfirmModal />
        <TitleTooltips />
      </div>
    );
  }

  // A conversation with a team or an agent, or the call, floating: frameless like Codi's, carried
  // by the header of what it holds (`FloatWindow`). Mounted once the boot is done — it reads its
  // workspace's agents — over the same hosts a window that holds a screen has: what a chat opens
  // (a diff, a confirmation, dictation) opens here.
  if (spec && kind === "float") {
    return (
      <div className="cf-round-shell cf-glass-solo flex h-screen flex-col overflow-hidden">
        <ErrorBoundary resetKey={spec.refId}>
          <Suspense fallback={<ViewSkeleton />}>{ready ? <FloatWindow /> : <ViewSkeleton />}</Suspense>
        </ErrorBoundary>
        <Suspense fallback={null}><ResizeHandles /></Suspense>
        <ToastContainer />
        <MultiDiffHost />
        <ConfirmModal />
        <DictationOverlay shortcut />
        <PromptModal />
        <TitleTooltips />
      </div>
    );
  }

  // «Navegador»: its own bar is the whole window this webview draws — the page is a native webview
  // under it (`browser_window.rs`). Mounted before the boot is done, like Codi's: the bar is what
  // the page is laid under, and the page may already be loading.
  if (spec && kind === "browser") {
    return (
      <ErrorBoundary resetKey={spec.refId}>
        <Suspense fallback={<div className="cf-frame h-screen" />}>
          <BrowserWindow />
        </Suspense>
      </ErrorBoundary>
    );
  }

  return (
    // The frame and its sheets, as in the main window: the title row sits on the frame's tone and
    // what the window holds is a sheet inset from its edges. A repository window adds its tab row
    // on the frame and the terminal dock as a second sheet, both inside `RepoWindow`.
    <div className="cf-frame flex h-screen flex-col overflow-hidden">
      <SatelliteTitleBar />
      <div className="flex min-h-0 flex-1 flex-col px-1.5 pb-1.5">
        {!ready || !spec ? (
          <div className="cf-sheet min-h-0 flex-1">
            <ViewSkeleton />
          </div>
        ) : kind === "app" ? (
          <div className="cf-sheet min-h-0 flex-1">
            <AppWindow refId={spec.refId} />
          </div>
        ) : kind === "file" ? (
          <FileWindow refId={spec.refId} />
        ) : kind === "chat" ? (
          <div className="cf-sheet flex min-h-0 flex-1 flex-col overflow-hidden">
            <OwnChatWindow />
          </div>
        ) : (
          <RepoWindow projectId={spec.refId} />
        )}
      </div>
      {/* What the views actually reach for — the share picker too: «Compartir con espacios de
          trabajo…» is in every tree's menu (API, notas, bases de datos), and an island without it
          opened nothing. Everything else the main window mounts at its root
          — the palette, the settings panel, the tour, the notification cards — belongs to the shell
          this window does not have. */}
      <Investigating />
      <ToastContainer />
      <MultiDiffHost />
      <ConfirmModal />
      <DictationOverlay shortcut />
      <PromptModal />
      {/* A chat in its own window answers its own approvals — see `agentCliStore`. */}
      {kind === "chat" && <AgentAskModal />}
      <ScopeShareModal />
      <TitleTooltips />
      {/* An app island switches its own workspace with the lock; a repository window holds one
          repository and gets none (see `SwitcherLock`). */}
      {kind === "app" && !prototypeDesignOf(spec?.refId ?? "") && <SwitcherLock repos={false} />}
    </div>
  );
}
