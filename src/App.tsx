import { Suspense, lazy, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from "react";
import { ShortcutSequenceOverlay } from "./components/layout/ShortcutSequenceOverlay";
import type { ApiSettingsTab } from "./state/apiModalStore";
import { useObserveStore } from "./state/observeStore";
import { usePostitsStore } from "./state/postitsStore";
import { isRemoteActionKey } from "./lib/remoteActions";
import { SharedChatJoinHost } from "./components/ai/SharedChat";
import { FolderGit2, GitBranchPlus, Loader2, Trash2, Unlink } from "lucide-react";
import { useT } from "./state/languageStore";
import { TitleBar } from "./components/layout/TitleBar";
import { Sidebar } from "./components/layout/Sidebar";
import { AppRail } from "./components/layout/AppRail";
import { StatusBar } from "./components/layout/StatusBar";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { KeepScroll } from "./components/common/KeepScroll";
import { listenToAppMenu } from "./lib/menuBridge";
import { installQuitGuard } from "./lib/quitGuard";
import { installCloseNotice } from "./lib/closeNotice";
import { AddDependencyModal } from "./components/editor/AddDependencyModal";
import { GraphView } from "./components/git/GraphView";
import { ChangesPanel } from "./components/git/ChangesPanel";
import { AiPanel } from "./components/ai/AiPanel";
import { useTeamChatWindowStore } from "./state/teamChatWindowStore";
import { useTeamCallStore } from "./state/teamCallStore";
import { DockSlot } from "./components/services/DockSlot";
import { beginEdgeResize, slideTiming, useEdgeSlide, type EdgeSlide } from "./lib/useEdgeSlide";
import { PUT_AWAY_VIEWS, viewsToPutAway } from "./lib/viewLifetime";
import { SwitcherLock } from "./components/layout/SwitcherLock";
import { SwitchMotion } from "./components/layout/SwitchMotion";
import { UpdateNotesModal } from "./components/layout/UpdateNotesModal";
import { RequirementsModal } from "./components/layout/RequirementsModal";
import { DataDirsNotice } from "./components/layout/DataDirsNotice";
import { useDataDirsStore } from "./state/dataDirsStore";
import { UpdateAlert } from "./components/layout/UpdateAlert";
import { ClipboardTray } from "./components/clipboard/ClipboardTray";
import { ClipboardQuickPaste } from "./components/clipboard/ClipboardQuickPaste";
import { EmptyState } from "./components/common/EmptyState";
import { ToastContainer } from "./components/common/Toast";
import { DictationOverlay } from "./components/dictation/DictationOverlay";
import { MeetingSuggestion } from "./components/notes/meetings/MeetingSuggestion";
import { MeetingSetupHost } from "./components/notes/meetings/MeetingSetup";
import { TitleTooltips } from "./components/common/TitleTooltips";
import { NotificationPopups } from "./components/layout/NotificationPopups";
import { CliUpdateCards } from "./components/layout/CliUpdateCards";
import { CreatedCards } from "./components/layout/CreatedCards";
import { startCliUpdateCheck } from "./state/cliUpdatesStore";
import { startChatPauseTimer } from "./lib/chatPauseTimer";
import { ConfirmModal } from "./components/common/ConfirmModal";
import { PromptModal } from "./components/common/PromptModal";
import { ScopeShareModal } from "./components/common/ScopeShareModal";
import { LinksHost } from "./components/links/LinksHost";
import { AgentAskModal } from "./components/agents/AgentAskModal";
import { RevisionCompareHost } from "./components/git/RevisionCompareHost";
import { TourOverlay } from "./components/tour/TourOverlay";
import { DialogSkeleton, PaletteSkeleton, SettingsSkeleton, ViewSkeleton } from "./components/common/ViewSkeleton";
import { useThemeStore } from "./state/themeStore";
import { useUiStore, type MainView } from "./state/uiStore";
import { pipelinesAvailable, useVcsConnectionsStore } from "./state/vcsConnectionsStore";
import { startIntegrationCredentialMonitor } from "./state/integrationCredentialStore";
import { useWorkspaceStore } from "./state/workspaceStore";
import { useMissingProjectsStore, useProjectNotARepo } from "./state/missingProjectsStore";
import { useWindowStore } from "./state/windowStore";
import { installChatIslands } from "./lib/chatIslands";
import { useLocalAiStore } from "./state/localAiStore";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { restoreSatellites } from "./lib/tauri/windows";
import { onWindowMessage } from "./lib/windowBus";
import { installIslandHost } from "./lib/editorIslands";
import { showDiagramHere } from "./lib/dbmlBridge";
import { showNoteHere } from "./lib/notesBridge";
import { showChatHere } from "./lib/chatBridge";
import { WINDOW } from "./lib/windowIdentity";
import { useLayoutStore } from "./state/layoutStore";
import { usePanesStore, paneTarget } from "./state/panesStore";
import { startShellFit, useDockBeside, useShellFitStore } from "./state/shellFitStore";
import { layoutPanes, PANE_HEADER } from "./lib/panes";
import { CENTER_MIN } from "./lib/panelFit";
import { FitArea } from "./components/common/FitArea";
import { PaneBorders, PaneHeader } from "./components/layout/Panes";
import { useRepoStore } from "./state/repoStore";
import { usePreferencesStore } from "./state/preferencesStore";
import { useAiProviderStore } from "./state/aiProviderStore";
import { useLanguageStore } from "./state/languageStore";
import { useAccentStore } from "./state/accentStore";
import { useFetchTimerStore } from "./state/fetchTimerStore";
import { useUpdateStore, CHECK_INTERVAL_MS } from "./state/updateStore";
import { useNavigationStore } from "./state/navigationStore";
import { useTerminalStore } from "./state/terminalStore";
import { useShortcutsStore } from "./state/shortcutsStore";
import { useIconRulesStore } from "./state/iconRulesStore";
import { useFileNestingStore } from "./state/fileNestingStore";
import { useCsvStore } from "./state/csvStore";
import { useThinkingDesignStore } from "./state/thinkingDesignStore";
import { useGlassStore } from "./state/glassStore";
import { useMotionStore } from "./state/motionStore";
import { saving, usePowerSaveStore } from "./state/powerSaveStore";
import { startDepsAlerts } from "./state/depsStore";
import { startAgentCli } from "./state/agentCliStore";
import { startCodiBus } from "./lib/codi/bus";
import { startTerminalAgents } from "./state/terminalAgentStore";
import { useLanguageOverrideStore } from "./state/languageOverrideStore";
import { useTourStore } from "./state/tourStore";
import { useRequirementsStore } from "./state/requirementsStore";
import { startUsageTracking } from "./lib/usageTracker";
import { useBlameStore } from "./state/blameStore";
import { useChainStore } from "./state/chainStore";
import { useAgentsStore } from "./state/agentsStore";
import { followTarget, notify, type NotificationTarget } from "./state/notificationStore";
import { pushErrorToast, pushSuccessToast } from "./state/toastStore";
import { confirmAction } from "./state/confirmStore";
import type { Project } from "./types/domain";
import { useJobsStore } from "./state/jobsStore";
import { useAiRunStore } from "./state/aiRunStore";
import { watchBackgroundLimits } from "./state/backgroundWatch";
import { useChatHistoryStore } from "./state/activityStore";
import { useChatStore } from "./state/chatStore";
import { useGlobalShortcuts } from "./lib/useGlobalShortcuts";
import { useExitPresence } from "./lib/useExitPresence";
import { modalExitMs } from "./lib/motion";
import { startWindowBoundsTracking } from "./lib/windowControls";
import { backgroundFetch } from "./lib/backgroundFetch";
import { startWatching, stopWatching } from "./lib/tauri/commands";
import { isOwnOrigin, onAppForeground, onRepoFsChanged, onStateInvalidate, onTrayOpenApp, type StateInvalidateEvent } from "./lib/tauri/events";
import { openRailAppFromTray } from "./lib/railApps";
import { buttonClass } from "./components/common/Button";
import { MultiDiffHost } from "./components/git/MultiDiffHost";

/**
 * Everything below is split out of the entry chunk rather than compiled into it.
 *
 * The app already knew *when* each of these first becomes visible — `visited` below, and the
 * `xxxOpen` flags at the bottom of `App` — but until now knowing that bought nothing: every one
 * of them was a static import, so xterm, noVNC, the whole settings tree and every view's worth of
 * components were parsed and evaluated before the first frame of the graph could paint, on every
 * launch, whether or not the user ever opened them.
 *
 * Monaco used to be the one this did *not* fix — `main.tsx` imported `lib/monacoSetup` for its side
 * effects and that module imports `monaco-editor` at the top level, so the editor was a static
 * dependency of the entry however lazily `EditorView` was mounted. That is fixed now, and it took
 * four cuts rather than one: `main.tsx`, `apiStore` (which is reached from this file), the split
 * pane of `DiffView` (extracted to `SplitFileDiff`, because `DiffView` itself is static here and
 * unified mode needs no editor) and `ConflictResolveModal` (lazy from `ConflictsBanner`). Any one
 * of them left in place holds the whole 4 MB chunk on the boot path, so if you find yourself
 * adding a static `@monaco-editor/react` import to something reachable from this file, that is the
 * invariant you are breaking — check `dist/index.html` for a `monaco-*.js` modulepreload.
 *
 * `React.lazy` moves that cost to the moment the thing is actually asked for. Two rules go with
 * it and neither is optional:
 *
 *  1. One `<Suspense>` per view, *inside* each view's own `<div key>`. A single boundary wrapped
 *     around `MainContent` would unmount the entire subtree while any one chunk loaded — which is
 *     precisely the teardown of live terminal sessions and API WebSocket/MQTT connections that the
 *     never-unmount policy documented in `MainContent` exists to prevent.
 *  2. Graph and Changes stay static. `uiStore` starts on "graph", so making them lazy would only
 *     buy a skeleton flash on every launch.
 */
const EditorView = lazy(() => import("./components/editor/EditorView").then((m) => ({ default: m.EditorView })));
const PipelinesView = lazy(() =>
  import("./components/pipelines/PipelinesView").then((m) => ({ default: m.PipelinesView })),
);
const ReviewerView = lazy(() =>
  import("./components/reviewer/ReviewerView").then((m) => ({ default: m.ReviewerView })),
);
const CodeMapView = lazy(() => import("./components/codemap/CodeMapView").then((m) => ({ default: m.CodeMapView })));
const EnvView = lazy(() => import("./components/env/EnvView").then((m) => ({ default: m.EnvView })));
const ApiDatabaseView = lazy(() => import("./components/api/ApiView").then((m) => ({ default: m.ApiDatabaseView })));
const ApiView = lazy(() => import("./components/api/ApiView").then((m) => ({ default: m.ApiView })));
const AgentsView = lazy(() => import("./components/crew/CrewView").then((m) => ({ default: m.CrewView })));
const StoriesView = lazy(() => import("./components/stories/StoriesView").then((m) => ({ default: m.StoriesView })));
const RemoteView = lazy(() => import("./components/remote/RemoteView").then((m) => ({ default: m.RemoteView })));
const NotesView = lazy(() => import("./components/notes/NotesView").then((m) => ({ default: m.NotesView })));
const VaultView = lazy(() => import("./components/vault/VaultView").then((m) => ({ default: m.VaultView })));
const DiagramsView = lazy(() =>
  import("./components/diagrams/DiagramsView").then((m) => ({ default: m.DiagramsView })),
);
const FlowsView = lazy(() => import("./components/flows/FlowsView").then((m) => ({ default: m.FlowsView })));
const ArchitectureView = lazy(() =>
  import("./components/architecture/ArchitectureView").then((m) => ({ default: m.ArchitectureView })),
);
const DesignView = lazy(() => import("./components/design/DesignView").then((m) => ({ default: m.DesignView })));
const ChatView = lazy(() => import("./components/chat/ChatView").then((m) => ({ default: m.ChatView })));
const InvestigateHost = lazy(() => import("./components/observe/InvestigateDialog").then((m) => ({ default: m.InvestigateHost })));
const FloatShelf = lazy(() => import("./components/crew/teams/TeamChatWindow").then((m) => ({ default: m.FloatShelf })));
const ToolboxView = lazy(() => import("./components/toolbox/ToolboxView").then((m) => ({ default: m.ToolboxView })));
const ContainersView = lazy(() => import("./components/containers/ContainersView").then((m) => ({ default: m.ContainersView })));

const loadServicesDock = () =>
  import("./components/services/ServicesDock").then((m) => ({ default: m.ServicesDock }));
const loadSettingsView = () =>
  import("./components/settings/SettingsView").then((m) => ({ default: m.SettingsView }));
const loadCommandPalette = () =>
  import("./components/layout/CommandPalette").then((m) => ({ default: m.CommandPalette }));
const loadShortcutsModal = () =>
  import("./components/layout/ShortcutsModal").then((m) => ({ default: m.ShortcutsModal }));
const loadBranchSwitcherModal = () =>
  import("./components/layout/BranchSwitcherModal").then((m) => ({ default: m.BranchSwitcherModal }));
const loadOpenPrLinkModal = () =>
  import("./components/layout/OpenPrLinkModal").then((m) => ({ default: m.OpenPrLinkModal }));

/** «Pósits» — warmed, so the first ⌥⌘P opens it on the spot. */
const loadPostitsOverlay = () =>
  import("./components/postits/PostitsOverlay").then((m) => ({ default: m.PostitsOverlay }));
const ServicesDock = lazy(loadServicesDock);
const PostitsOverlay = lazy(loadPostitsOverlay);
const SettingsView = lazy(loadSettingsView);
const CommandPalette = lazy(loadCommandPalette);
const ShortcutsModal = lazy(loadShortcutsModal);
const BranchSwitcherModal = lazy(loadBranchSwitcherModal);
const OpenPrLinkModal = lazy(loadOpenPrLinkModal);
/** The project initializer. Not warmed: it is opened by a click, never by a reflex, and its chunk
 *  carries the framework logos. */
const ProjectInitModal = lazy(() =>
  import("./components/scaffold/ProjectInitModal").then((m) => ({ default: m.ProjectInitModal })),
);

/**
 * The chunks above that open from a keystroke, warmed once the app has finished starting.
 *
 * These six are the ones where a Suspense fallback would actually be *noticed*: Ctrl+K and the
 * terminal toggle are reflexes, and a skeleton between the key and the panel would read as the
 * app being slower than it was. Fetching them on an idle callback after boot costs nothing the
 * user can feel — the main thread is already free by then — and means the fallback is only ever
 * reached in the pathological case where the key is pressed inside the first idle window.
 *
 * The heavy views are deliberately *not* in this list. Monaco alone is hundreds of milliseconds
 * of parse; doing that speculatively is how an idle callback turns into a dropped keystroke. They
 * pay for themselves on first open, behind a skeleton, which is strictly better than the
 * synchronous freeze they used to cause at launch.
 */
const WARM_CHUNKS = [
  loadServicesDock,
  loadSettingsView,
  loadCommandPalette,
  loadShortcutsModal,
  loadBranchSwitcherModal,
  loadOpenPrLinkModal,
  loadPostitsOverlay,
];

/**
 * How long the filesystem watcher has to go quiet before the working tree is re-read, and before
 * the rest of the repository is.
 *
 * Trailing edge, both of them, and never leading. `src-tauri/src/watcher.rs` carries the scar:
 * a plain leading-edge throttle there emitted the first event of a burst and dropped the rest,
 * which lost every file but the first when an agent's Edit tool wrote several in a row, and left
 * the app showing a state that had never existed. A trailing edge can be late but it cannot be
 * wrong — the timer only ever fires after the last event, so what it reads is the final state.
 */
const FS_NEAR_WAIT_MS = 600;
const FS_FAR_WAIT_MS = 3000;
/**
 * ...and the ceiling on each, because the watcher does not always go quiet. It emits at most once
 * per 400ms for as long as files keep landing, so a checkout or an `npm install` that runs for ten
 * seconds would reset a 600ms timer twenty-five times in a row and refresh nothing at all until it
 * finished — a regression on the old behaviour, not an optimisation of it. Past the ceiling the
 * refresh happens whether or not the burst has stopped, and the trailing timer is re-armed after
 * it, so the last event is still read once things do settle.
 */
const FS_NEAR_MAX_WAIT_MS = 2000;
const FS_FAR_MAX_WAIT_MS = 10000;

type Debounced = { (): void; cancel: () => void };

/** Trailing-edge debounce with a maximum wait. See the constants above for why it is both. */
function trailingDebounce(fn: () => void, waitMs: number, maxWaitMs: number): Debounced {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // When the current burst started, so the ceiling is measured from the *first* event of it and
  // not from the last — which is the whole difference between a max-wait and a longer debounce.
  let burstStartedAt = 0;
  const reset = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    burstStartedAt = 0;
  };
  return Object.assign(
    () => {
      const now = Date.now();
      if (burstStartedAt === 0) burstStartedAt = now;
      if (timer !== undefined) clearTimeout(timer);
      const remaining = burstStartedAt + maxWaitMs - now;
      timer = setTimeout(() => {
        reset();
        fn();
      }, Math.max(0, Math.min(waitMs, remaining)));
    },
    { cancel: reset },
  );
}

interface ShellView {
  id: MainView;
  /** The rail's key, where it is not the view's own name: the API tab holds two apps. */
  key?: string;
  /** Built only while it is on screen — it keeps nothing that its store does not. */
  onlyShown?: boolean;
  render: () => ReactElement;
}

const PROJECT_VIEWS: ShellView[] = [
  { id: "graph", render: () => <GraphView /> },
  { id: "changes", render: () => <ChangesPanel /> },
  { id: "editor", render: () => <EditorView /> },
  // Repository-scoped like the three above it: a run belongs to a repo, and clicking a different
  // repository reloads everything here. The tab that opens it is conditional — see `TabBar` — but
  // membership of this list is not, because the guard below has to be able to leave it.
  { id: "pipelines", render: () => <PipelinesView /> },
  // The Revisor, conditional on a setting rather than on a host — same guard below, same reason.
  { id: "reviewer", render: () => <ReviewerView /> },
  { id: "codemap", render: () => <CodeMapView /> },
  { id: "env", render: () => <EnvView /> },
];

/** Views that aren't about a repository, so the "no project open" empty state must not swallow
 * them — but that do belong to a workspace. The API client owns the workspace's
 * collections/environments and is expected to be usable before any repo has been added to it;
 * the agent console owns the workspace's agent roster, which is likewise defined before there is
 * anything for an agent to work on. The user-stories workspace is the clearest case of all: a
 * requirement is written *before* the code that satisfies it, and often before the repo exists.
 * The Remote workspace owns the machines a workspace deploys to, which likewise don't change when
 * you click a different repository. And Notes is the clearest case after the stories: the decision
 * you wrote down last March is about the system, not about a checkout. Diagrams is the same case
 * one step further out: an architecture drawing describes the system, and a repository is one of
 * the boxes in it.
 *
 * Chat is the case that makes this list load-bearing rather than tidy. A conversation bound to a
 * repository is now the *exception*: the common one is a question with no checkout behind it at
 * all — how does this protocol work, draft me a migration, what did we decide about retries — and
 * that is exactly the question you have when no project is open, or when the one that is open is
 * not the one you are asking about. Leaving it out of this list would put the "no project open"
 * empty state in front of the one screen whose entire premise is that it does not need one, which
 * is not a degraded feature but the absence of the feature. It is here on the same footing as the
 * vault below it — membership buys the exemption from the empty state, not a claim about scoping —
 * and its own scoping is stranger than the vault's: see the note on `MainView` in `uiStore`. */
const WORKSPACE_VIEWS: ShellView[] = [
  // The workspace read across its repositories — by definition not about the selected one.
  { id: "api", key: "api:requests", render: () => <ApiView requestsOnly /> },
  { id: "api", key: "api:database", onlyShown: true, render: () => <ApiDatabaseView /> },
  { id: "agents", render: () => <AgentsView /> },
  { id: "stories", render: () => <StoriesView /> },
  { id: "remote", render: () => <RemoteView /> },
  { id: "notes", render: () => <NotesView /> },
  { id: "diagrams", render: () => <DiagramsView /> },
  // Automations: a flow describes the system around the code, like a diagram does, and is made
  // before — and outlives — any one repository it touches.
  { id: "flows", render: () => <FlowsView /> },
  // Architecture documents, like diagrams: about the system, made before any one repository.
  { id: "architecture", render: () => <ArchitectureView /> },
  // Designs, like architecture documents: about the product, made before any one repository.
  { id: "design", render: () => <DesignView /> },
  // The toolbox needs no repository at all — a JWT is decoded the same with or without one.
  { id: "toolbox", render: () => <ToolboxView /> },
  // Machine-wide like the toolbox: an engine runs on this computer with or without a project.
  { id: "containers", render: () => <ContainersView /> },
  // In this list because it renders with no project open, not because it follows the workspace —
  // the keyring is global. Membership here is what exempts a view from the "no project" empty
  // state, and the gate is `workspaceId !== null`, which is true whenever the app is usable.
  { id: "vault", render: () => <VaultView /> },
  // Last, and here for the argument in the note above: the conversation list is flat and global,
  // so nothing about this view narrows when the workspace changes — but it must survive "no
  // project open", which is what this list is for.
  { id: "chat", render: () => <ChatView /> },
];

/**
 * What the window shows when the open repository's `.git` has been deleted out from under it.
 *
 * The case this answers used to be the worst-behaved state in the app, precisely because nothing
 * about it looked broken: the folder is still in the sidebar, still selectable, still full of the
 * user's files — and every view over it fails, one error toast per refresh, none of them saying
 * the thing that is actually wrong. `missingProjectsStore` now names it, the sidebar row stops
 * offering to open it, and this is what stands in for the views while it is in that state.
 *
 * **It replaces the project views rather than covering them**, which is what takes the failing
 * refreshes off the screen instead of leaving them running behind a banner. Nothing durable is
 * lost to the unmount: shell sessions live in the Rust process and the terminal dock is outside
 * this component, and unsaved editor buffers are drafts on disk (see `lib/editorDrafts`). The
 * workspace views — the API client, the agent console, notes — are untouched, because they are
 * not about a repository and there is nothing wrong with them.
 *
 * Two ways out, and both are the sidebar's, repeated here because the sidebar is not where the
 * user is looking when this appears.
 */
function NotARepoPanel({ project }: { project: Project }) {
  const initRepo = useMissingProjectsStore((s) => s.initRepo);
  const removeProject = useWorkspaceStore((s) => s.removeProject);
  const [initializing, setInitializing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const t = useT();

  const init = async () => {
    const ok = await confirmAction(
      t("common.initRepoConfirm", { path: project.local_path }),
      false,
      t("common.initRepo"),
    );
    if (!ok) return;
    setInitializing(true);
    try {
      await initRepo(project.local_path);
      // The panel is about to be replaced by the views it stood in for — the store's own re-check
      // is what takes this project out of `notARepo`, and `initRepo` awaits it before returning.
      // So `repoStore` is asked to read the repository that now exists, which it last failed to.
      await useRepoStore.getState().setRepoPath(project.local_path);
      pushSuccessToast(t("common.initRepoDone", { name: project.name }));
    } catch (err) {
      pushErrorToast(String(err));
      setInitializing(false);
    }
  };

  const remove = async () => {
    if (!(await confirmAction(t("settings.removeProjectConfirm", { name: project.name })))) return;
    setRemoving(true);
    try {
      await removeProject(project.id, project.workspace_id);
      // No `setRemoving(false)`: the project this panel is about is gone, and so is the panel.
    } catch (err) {
      pushErrorToast(String(err));
      setRemoving(false);
    }
  };

  const busy = initializing || removing;

  return (
    <EmptyState
      icon={Unlink}
      title={t("common.notARepoTitle", { name: project.name })}
      subtitle={t("common.notARepoBody")}
      action={
        <div className="flex items-center gap-2">
          <button
            onClick={() => void init()}
            disabled={busy}
            className={buttonClass({ variant: "primary" })}
          >
            {initializing ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <GitBranchPlus size={13} />
            )}
            {t("common.initRepo")}
          </button>
          <button
            onClick={() => void remove()}
            disabled={busy}
            className={buttonClass({ variant: "danger-ghost" })}
          >
            {removing ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            {t("common.removeFromList")}
          </button>
        </div>
      }
    />
  );
}

const REMOTE_GIT_ACTIONS = new Set([
  "remote.action.commit",
  "remote.action.push",
  "remote.action.pull",
  "remote.action.fetch",
  "remote.action.checkout",
  "remote.action.branch",
  "remote.action.stashApplied",
  "remote.action.stashPopped",
]);

const REMOTE_CHAIN_ACTIONS = new Set([
  "remote.action.gateApproved",
  "remote.action.stepSkipped",
  "remote.action.chainAborted",
  "remote.action.chainResumed",
  "remote.action.stepRetried",
]);

/**
 * Where a row about something a phone did takes you: the result it produced, the repository it
 * touched, the chain it moved. Without one the row is inert — "it says it happened and nothing
 * happens".
 */
function remoteActionTarget(e: StateInvalidateEvent): NotificationTarget | undefined {
  if (e.job && e.project) return { openAiPanel: true, projectId: e.project, select: { kind: "job", id: e.job } };
  const action = e.action ?? "";
  if (REMOTE_GIT_ACTIONS.has(action) && e.project) {
    return { view: "graph", projectId: e.project };
  }
  if (REMOTE_CHAIN_ACTIONS.has(action) && e.chain) return { view: "agents", select: { kind: "chain", id: e.chain } };
  if (action === "remote.action.chat" && e.project && e.conversation) {
    return { openAiPanel: true, projectId: e.project, select: { kind: "chatConversation", id: e.conversation } };
  }
  return undefined;
}

/** Whether the view on screen is the repository's rather than the workspace's — `SwitchMotion` brings
 *  the view into focus on a repository switch only when the switch changed what it shows. */
function repoViewShown(): boolean {
  return usePanesStore.getState().shown.some((key) => PROJECT_VIEWS.some(({ id }) => id === key));
}

/**
 * A view with its boundaries, built once and handed back the same: dragging a border between two apps
 * re-renders this level on every frame, and the very same element is what tells React that nothing
 * under it changed.
 */
const viewBodies = new Map<string, ReactElement>();
function viewBody(key: string, id: MainView, render: () => ReactElement): ReactElement {
  let body = viewBodies.get(key);
  if (!body) {
    body = (
      <ErrorBoundary resetKey={id}>
        <Suspense fallback={<ViewSkeleton />}>{render()}</Suspense>
      </ErrorBoundary>
    );
    viewBodies.set(key, body);
  }
  return body;
}

function MainContent() {
  const activeView = useUiStore((s) => s.activeView);
  const project = useWorkspaceStore((s) => s.activeProject());
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const connections = useVcsConnectionsStore();
  // What is on screen: one app, or the ones of the arrangement that fit (`panesStore`).
  const shown = usePanesStore((s) => s.shown);
  const mode = usePanesStore((s) => s.mode);
  const area = usePanesStore((s) => s.area);
  const shares = usePanesStore((s) => s.shares);
  const views = useMemo(() => [...new Set(shown.map((key) => paneTarget(key).view))], [shown]);
  const [visited, setVisited] = useState<Set<MainView>>(new Set());
  const t = useT();

  const boardRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = boardRef.current;
    if (!el) return;
    const { setArea } = usePanesStore.getState();
    const box = el.getBoundingClientRect();
    setArea(Math.round(box.width), Math.round(box.height));
    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[entries.length - 1].contentRect;
      setArea(Math.round(width), Math.round(height));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setVisited((prev) => (views.every((view) => prev.has(view)) ? prev : new Set([...prev, ...views])));
  }, [views]);

  // The views that hold nothing alive are put away once they have been out of sight a good while
  // (`lib/viewLifetime`): when each was last on screen, and a look once a minute — only while one
  // of them is mounted and hidden, so an app that never opened them has no timer for it.
  const lastSeen = useRef(new Map<MainView, number>());
  useEffect(() => {
    const seen = lastSeen.current;
    return () => {
      for (const view of views) seen.set(view, Date.now());
    };
  }, [views]);
  const anyToPutAway = [...visited].some((view) => !views.includes(view) && PUT_AWAY_VIEWS.has(view));
  useEffect(() => {
    if (!anyToPutAway) return;
    const timer = window.setInterval(() => {
      const onScreen = usePanesStore.getState().shown.map((key) => paneTarget(key).view);
      setVisited((prev) => {
        const gone = viewsToPutAway(prev, onScreen, lastSeen.current, Date.now());
        if (gone.length === 0) return prev;
        const next = new Set(prev);
        for (const view of gone) next.delete(view);
        return next;
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [anyToPutAway]);

  // The workspace's embedding backlog, worked through in the background when the app opens and when
  // the workspace changes — not only when a search happens to need it (user, 2026-11-09). Half a
  // minute in, so launch is not competing with it; battery saving pauses it (`knowledge::vectorize`).
  useEffect(() => {
    if (!workspaceId) return;
    const timer = window.setTimeout(() => {
      void import("./lib/tauri/knowledgeCommands").then(({ knowledgeVectorizeBacklog }) => knowledgeVectorizeBacklog(workspaceId)).catch(() => undefined);
    }, 30_000);
    return () => window.clearTimeout(timer);
  }, [workspaceId]);

  /**
   * The way out of a tab that stopped existing.
   *
   * Pipelines is the app's first conditional view: click a repository that isn't linked to a
   * connected host and its tab is gone, but `activeView` still says `"pipelines"` — which would
   * leave the window showing a view with no tab lit and no way back except guessing.
   *
   * Written as an effect over *state* rather than as a guard inside `setActiveView`, and that
   * distinction is the point: `lib/tour/stage.ts` sets `activeView` with `useUiStore.setState`
   * directly, bypassing every action on the store. A guard in the action would not cover the tour;
   * this does, because it only reads where we ended up.
   */
  const pipelinesOpen = pipelinesAvailable(project, connections);
  useEffect(() => {
    if (activeView === "pipelines" && !pipelinesOpen) useUiStore.getState().setActiveView("graph");
  }, [activeView, pipelinesOpen]);
  // The Revisor switched off in Settings while its tab was open — or reached by a shortcut or a
  // notification after it was. Back to the graph rather than a screen with no tab lit.
  //
  // Straight onto the store, not through `setActiveView`: that action also closes Settings, and the
  // usual way here is the switch in Settings › Revisor, which must stay open while the tab behind it
  // goes (user report, 2026-10-10).
  const reviewerEnabled = usePreferencesStore((s) => s.reviewerEnabled);
  useEffect(() => {
    if (activeView === "reviewer" && !reviewerEnabled) useUiStore.setState({ activeView: "graph" });
  }, [activeView, reviewerEnabled]);
  // The same two, for an arrangement they are part of: they leave their place while they are gone.
  useEffect(() => {
    usePanesStore.getState().setUnavailable([...(pipelinesOpen ? [] : ["pipelines"]), ...(reviewerEnabled ? [] : ["reviewer"])]);
  }, [pipelinesOpen, reviewerEnabled]);

  // Scroll offsets are remembered per workspace and repository — see `KeepScroll`.
  const scrollScope = `${workspaceId ?? "-"}:${project?.id ?? "-"}`;

  // Unconditional, and with an empty path when there is no project — a hook cannot be called
  // behind the early returns below, and `""` is in no verdict, so it answers `false`.
  const openProjectNotARepo = useProjectNotARepo(project?.local_path ?? "");

  // What stands in for the repository's views when there is none to show, or when the open one has
  // lost its `.git` (`NotARepoPanel`). It takes their place rather than covering them, and only
  // theirs: an app of the workspace beside it is not about the repository.
  const repoStandIn = !project ? (
    <EmptyState icon={FolderGit2} title={t("common.noProjectOpen")} subtitle={t("common.openProjectHint")} />
  ) : openProjectNotARepo ? (
    <NotARepoPanel project={project} />
  ) : null;

  const several = shown.length > 1;
  const { rects, dividers } = layoutPanes(mode, shown.length, area.width, area.height, shares);
  /** Where an app is drawn: the whole sheet, or its part of it under a header of its own. */
  const place = (key: string): CSSProperties | undefined => {
    if (!several) return undefined;
    const rect = rects[shown.indexOf(key)];
    return rect && { position: "absolute", left: rect.x, top: rect.y + PANE_HEADER, width: rect.w, height: Math.max(0, rect.h - PANE_HEADER) };
  };
  const firstRepoPane = shown.find((key) => PROJECT_VIEWS.some(({ id }) => id === key));

  // Once a view has been opened it stays mounted (just hidden) so switching tabs doesn't kill
  // in-progress state — the Terminal's shell session, and now also the API client's live
  // WebSocket/MQTT connections and unsaved request drafts, all of which would otherwise be
  // torn down every time you tabbed away. Views never opened yet aren't mounted at all.
  //
  // `cf-panel-in` on the shown one: leaving `display: none` restarts a CSS animation, so the view
  // fades in on every switch with no state, no effect and no re-render to drive it — opacity only, so
  // the compositor does the whole thing and the geometry the tour measures never moves.
  //
  // The `<Suspense>` is *per view*, inside the per-view `<div>`, and must stay that way: one
  // boundary hoisted up here would cover every mounted view at once, so the first open of any
  // lazy view would replace all of them with a fallback — unmounting exactly the sessions and
  // sockets the paragraph above exists to keep alive.
  const draw = ({ id, key = id, onlyShown, render }: ShellView) => {
    const visible = shown.includes(key);
    if (onlyShown && !visible) return null;
    return (
      <KeepScroll
        key={key}
        active={visible}
        scope={scrollScope}
        className={visible ? "h-full overflow-hidden cf-panel-in" : "hidden"}
        style={visible ? place(key) : undefined}
        onEnter={several ? () => usePanesStore.getState().focusPane(key) : undefined}
      >
        <FitArea center={CENTER_MIN[id]}>
          {viewBody(key, id, render)}
        </FitArea>
      </KeepScroll>
    );
  };

  return (
    <div ref={boardRef} data-pane-board className="relative h-full min-h-0">
      {/* One boundary per view, inside the loop rather than around it — the same reasoning as the
          `Suspense` it wraps. Hoisted out, a throw in any view would replace *every* mounted view
          with one fallback, unmounting the terminals and sockets these stay-mounted divs exist to
          keep alive. Here, a broken screen is a recoverable panel and the shell around it — the
          sidebar, the tab bar, the status bar — keeps working, so there is somewhere to walk to. */}
      {repoStandIn
        ? firstRepoPane && (
            <div className="h-full" style={place(firstRepoPane)}>
              {repoStandIn}
            </div>
          )
        : PROJECT_VIEWS.filter(({ id }) => visited.has(id)).map(draw)}
      {workspaceId !== null && WORKSPACE_VIEWS.filter(({ id }) => visited.has(id)).map(draw)}
      {several && shown.map((key, index) => <PaneHeader key={key} paneKey={key} index={index} rect={rects[index]} />)}
      {several && <PaneBorders mode={mode} count={shown.length} dividers={dividers} />}
    </div>
  );
}

/**
 * The shell's parts that take no props, memoised.
 *
 * `App` subscribes to a dozen UI flags — the palette, the AI panel, the dock, every modal's open flag
 * — and each flip re-rendered everything under it: the 2,400-line sidebar and every mounted view,
 * for a palette opening on top of them. None of these take props, and each reads what it shows
 * through its own store subscriptions (checked: no `getState()` read on a render path), so skipping
 * them when only `App` changed cannot leave one stale.
 */
/**
 * The shelf the floating chats and the call fold down to (`crew/teams/TeamChatWindow`) — each is a
 * window of the system's of its own (`crew/float/FloatWindow`). Fetched and mounted the first time
 * there is one and kept from then on. Boot does not pay for it.
 */
const FloatingChats = memo(function FloatingChats() {
  const wanted = useTeamChatWindowStore((s) => s.windows.length > 0);
  const calling = useTeamCallStore((s) => s.call !== null);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    if (wanted || calling) setMounted(true);
  }, [wanted, calling]);
  if (!mounted) return null;
  return (
    <ErrorBoundary resetKey="floating-chats">
      <Suspense fallback={null}>
        <FloatShelf />
      </Suspense>
    </ErrorBoundary>
  );
});

const ShellTitleBar = memo(TitleBar);
const ShellSidebar = memo(Sidebar);
const ShellMainContent = memo(MainContent);
const ShellAppRail = memo(AppRail);
const ShellStatusBar = memo(StatusBar);
/**
 * The AI panel takes no props either, and is the heaviest of them: a chat transcript, the inbox, a
 * pull request. `AiEdge` renders twice on every toggle — once for `aiPanelOpen`, once more to enter
 * `sliding` — and both used to rebuild that whole tree inside the very frames the slide starts in, so
 * the first stretch of the close (the fastest one, on this easing) was dropped and the panel seemed to
 * hold its width and then snap shut.
 */
const ShellAiPanel = memo(AiPanel);

/**
 * The AI panel's way in and out: it grows by its real width, in the flow, and the work column gives
 * way to it frame by frame — so what the view centres or pins to its right edge travels with the
 * edge (user report, 2026-10-10: the editor's changes strip and its centred hint "se cortan" when the
 * panel slid over the view and the layout caught up once it landed). Its sheet keeps its own width
 * throughout, so its contents are uncovered, never reflowed; a terminal in the dock waits for the
 * width it lands on (`edgeMoving`). See `useEdgeSlide`.
 */
function slideAiPanel(edge: HTMLElement | null, opening: boolean): EdgeSlide | null {
  const panel = edge?.lastElementChild;
  if (!edge || !panel || edge.childElementCount < 2) return null;
  const width = panel.getBoundingClientRect().width;
  // The padding moves with the width. The panel is `border-box` with `pr-1.5`, and a width under its
  // own padding computes to the padding: "0px" held a 6px strip of nothing beside the view until the
  // panel unmounted, and opening started with that strip already there — the gap that stood empty for
  // a moment and then collapsed.
  const padding = getComputedStyle(panel).paddingRight;
  const shut = { width: "0px", paddingRight: "0px" };
  const full = { width: `${width}px`, paddingRight: padding };
  const settle = beginEdgeResize();
  return { animations: [panel.animate(opening ? [shut, full] : [full, shut], slideTiming())], settle };
}

/** The window's right edge: the app rail, and the AI panel beside it while it is open. */
function AiEdge() {
  const open = useUiStore((s) => s.aiPanelOpen);
  const edgeRef = useRef<HTMLDivElement>(null);
  const phase = useEdgeSlide(open, (opening) => slideAiPanel(edgeRef.current, opening));
  /**
   * Built once and kept, hidden, while shut — and built ahead of the first open, a moment after the
   * window is up.
   *
   * It used to mount on every open: the tab strip, a chat's whole transcript, the inbox, all built
   * in the commit the slide starts from, so the panel stood still for that long and then moved —
   * the hitch on opening that closing never had (user report, 2026-11-18). Shut, it is collapsed to
   * no width and not painted, its contents still laid out at their own width — see `AiPanel` — so
   * opening is only the slide. Nothing in it keys off being mounted — "seen" reads `aiPanelOpen`.
   */
  const [built, setBuilt] = useState(open);
  useEffect(() => {
    if (open) setBuilt(true);
  }, [open]);
  useEffect(() => {
    if (built) return;
    // WebKit has no `requestIdleCallback`: a timer late enough to stay out of the boot's way.
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (idle) {
      const id = idle(() => setBuilt(true), { timeout: 5000 });
      return () => (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(() => setBuilt(true), 2500);
    return () => window.clearTimeout(timer);
  }, [built]);
  // No room beside the work: it opens over it, and a press on the work puts it away.
  const float = useShellFitStore((s) => s.floatAssistant);
  useEffect(() => {
    if (!open || !float) return;
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-shell-work]")) useUiStore.setState({ aiPanelOpen: false });
    };
    window.addEventListener("pointerdown", onPress, true);
    return () => window.removeEventListener("pointerdown", onPress, true);
  }, [open, float]);
  return (
    <div ref={edgeRef} data-assistant-float={float || undefined} className={`flex shrink-0 ${float ? "relative z-20" : ""}`}>
      <ShellAppRail />
      {(built || phase !== "closed") && <ShellAiPanel key="ai-panel" hidden={phase === "closed"} />}
    </div>
  );
}

export default function App() {
  const initTheme = useThemeStore((s) => s.init);
  const initLayout = useLayoutStore((s) => s.init);
  const initPreferences = usePreferencesStore((s) => s.init);
  const initLanguage = useLanguageStore((s) => s.init);
  const initAccent = useAccentStore((s) => s.init);
  const initTerminal = useTerminalStore((s) => s.init);
  const initAiProvider = useAiProviderStore((s) => s.init);
  const initShortcuts = useShortcutsStore((s) => s.init);
  const initIconRules = useIconRulesStore((s) => s.init);
  const initFileNesting = useFileNestingStore((s) => s.init);
  const initTour = useTourStore((s) => s.init);
  const initRequirements = useRequirementsStore((s) => s.init);
  // What a repository or workspace switch moves at the full motion level — see `SwitchMotion`.
  const columnRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const project = useWorkspaceStore((s) => s.activeProject());
  const setRepoPath = useRepoStore((s) => s.setRepoPath);
  const autoFetchSeconds = usePreferencesStore((s) => s.autoFetchSeconds);
  const activeView = useUiStore((s) => s.activeView);
  // Subscribed to for the background fetch below and nothing else: the API tab is two tools behind
  // one view, so opening the database side from the rail is an arrival that `activeView` alone
  // cannot see.
  const apiWorkspace = useUiStore((s) => s.apiWorkspace);
  const commandPaletteOpen = useUiStore((s) => s.commandPaletteOpen);
  const investigating = useObserveStore((s) => s.request !== null);
  const commandPaletteScope = useUiStore((s) => s.commandPaletteScope);
  const closeCommandPalette = useUiStore((s) => s.closeCommandPalette);
  const shortcutsModalOpen = useUiStore((s) => s.shortcutsModalOpen);
  const postitsOpen = usePostitsStore((s) => s.open);
  // Kept on screen through its fade-out, so closing is as smooth as opening.
  const postitsShown = useExitPresence(postitsOpen, modalExitMs);
  const closeShortcutsModal = useUiStore((s) => s.closeShortcutsModal);
  const branchSwitcherOpen = useUiStore((s) => s.branchSwitcherOpen);
  const closeBranchSwitcher = useUiStore((s) => s.closeBranchSwitcher);
  const prLinkModalOpen = useUiStore((s) => s.prLinkModalOpen);
  const closePrLinkModal = useUiStore((s) => s.closePrLinkModal);
  const projectInitOpen = useUiStore((s) => s.projectInitOpen);
  const closeProjectInit = useUiStore((s) => s.closeProjectInit);
  // Read here, not only inside `SettingsView`, because the panel is a lazy chunk now and this is
  // the flag that decides whether that chunk is ever asked for. See the render below.
  const settingsOpen = useUiStore((s) => s.settingsOpen);
  /** Settings stays mounted for its way out once closed — `SettingsView` plays it while mounted
   *  with `settingsOpen` false. It used to just vanish (user report, 2026-11-12). */
  const settingsMounted = useExitPresence(settingsOpen, modalExitMs);

  useGlobalShortcuts();

  // A narrow window: what the shell gives up so the work is not squeezed (`shellFitStore`).
  useEffect(() => startShellFit(), []);
  const maxWidth = usePanesStore((s) => s.maxWidth);
  const dockBeside = useDockBeside();
  useLayoutEffect(() => {
    const el = columnRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => useShellFitStore.getState().setColumn(Math.round(entries[entries.length - 1].contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    (async () => {
      // What `initRequirements` decides: whether the guided tour is allowed to open itself.
      //
      // It used to be awaited *ahead* of the batch, alone, purely so its answer would be in hand
      // before `initTour` ran inside it. That serialised a whole round trip in front of the entire
      // boot for a single boolean. It runs in the batch now and hands its answer to `initTour`
      // *after* the batch instead — which states the same ordering more strongly than being one of
      // ten concurrent promises ever did. On every launch but the first of an installation this is
      // a single settings read that returns immediately anyway; only on that first launch does it
      // cost a `git --version` and a file write. See `requirementsStore`.
      let clearToTour = true;
      await Promise.all([
        initRequirements().then((ok) => {
          clearToTour = ok && clearToTour;
        }),
        // The v1.19 layout verdict, in the batch for the same reason and gating the same thing.
        //
        // It has to be here rather than left to `DataDirsNotice`'s own effect. A blocking verdict
        // means the migration copied nothing, which means the app booted on a scratch database,
        // which means there is no `requirements_checked` row and no `tour_completed` row — so
        // `initRequirements` re-runs, finds all three directories perfectly writable (they are; the
        // migration failed for some other reason), and returns `true`. Eleven hundred milliseconds
        // later the 32-step tour would open at `z-[100000]` directly over the unclosable screen the
        // user was supposed to read, and walk them through an empty app.
        useDataDirsStore
          .getState()
          .load()
          .then(() => {
            const status = useDataDirsStore.getState().status;
            if (status && !status.ok) clearToTour = false;
          }),
        initTheme(),
        // What it shows at once, right after the layout it is part of.
        initLayout().then(() => usePanesStore.getState().load()),
        initPreferences(),
        initLanguage(),
        initAccent(),
        initTerminal(),
        initAiProvider(),
        initShortcuts(),
        // Read with the rest of the look-and-feel settings: the explorer paints its first tree
        // within a frame or two of this batch, and rules arriving after it would repaint every row.
        initIconRules(),
        // Same batch and the same argument, one step stronger: file nesting decides which rows
        // exist at a directory's own indent, so arriving late would not just recolour the first
        // tree, it would rearrange it in front of the user. Nothing per repository to go with it —
        // a pattern names filenames, not paths.
        initFileNesting(),
        // How delimited files are coloured. With the rest of the editor's look, so a `.csv` restored
        // into a tab at boot opens in its columns rather than as plain text that recolours a beat later.
        useCsvStore.getState().init(),
        // How the thinking mark is drawn. With the rest of the look, so an orb already running when the
        // window opens does not switch design a beat later.
        useThinkingDesignStore.getState().init(),
        // Whether the window is see-through, and how much. With the look, though a window that opens
        // see-through was already stamped before its first paint (`glass.rs`) — this is the re-read
        // that keeps it right from here on.
        useGlassStore.getState().init(),
        // How much the app moves. With the look, before the first panel has anything to animate.
        useMotionStore.getState().init(),
        // Battery saving, after the motion level it may cap (`powerSaveStore`).
        usePowerSaveStore.getState().init(),
        // `cf`'s three listeners and the focus it reports back. One socket's worth of plumbing,
        // already bound by the time the window appears — see `agentCliStore`.
        Promise.resolve(startAgentCli()),
        // «Codi»'s actions: this window registers what it can do and answers `codi:act`. Returns at
        // once — the catalogue loads behind the first paint (see `lib/codi/bus`).
        Promise.resolve(startCodiBus()),
        // The agents in the app's terminals, followed from the start: a turn that ends while the
        // user is in another view is exactly the one worth a notification.
        Promise.resolve(startTerminalAgents()),
        // The daily check for new advisories on what the repositories use («Salud de dependencias»);
        // its first tick waits a few minutes, so this only arms it.
        Promise.resolve(startDepsAlerts()),
        // A new version of an AI CLI, offered top right once, a little after launch.
        Promise.resolve(startCliUpdateCheck()),
        // «Continuar sola cuando se reinicie el límite» on a paused chat (`chatPauseTimer`).
        Promise.resolve(startChatPauseTimer()),
        // Settings › Estadísticas: which app is in front and for how long, batched (`usageTracker`).
        Promise.resolve(startUsageTracking()),
        useLanguageOverrideStore.getState().init(),
        // Starts before the user can reach the maximize button, so the size the window opened at is
        // already recorded as somewhere to restore to.
        startWindowBoundsTracking(),
        // Which VCS hosts are connected. In this batch because the Pipelines tab appears and
        // disappears based on the answer, and a tab that shows up a second after the window does
        // reads as a glitch. Three `get_setting` reads against the local database.
        useVcsConnectionsStore.getState().refresh(),
        // Which apps and repositories are already in windows of their own. In this batch for the
        // same reason: the rail marks them, and an icon that changes state a second after the
        // window opens reads as a glitch. Only ever non-empty after a reload of the main window
        // with satellites still up.
        useWindowStore.getState().init(),
        // Chat islands: the panel hides what they hold and takes it back (`lib/chatIslands`).
        Promise.resolve(installChatIslands()),
        // One chat asking another to continue (`lib/chatDelegate`): main holds every chat no island does.
        import("./lib/chatDelegate").then((m) => m.installChatDelegate()),
        // `:` commands typed in an island: main carries them out (`lib/appCommandRun`).
        import("./lib/appCommandRun").then((m) => m.installAppCommands()),
      ]);
      useAccentStore.getState().apply(useThemeStore.getState().resolved);
      // Reads whether the guided tour has already been run, and — if it hasn't — arms the
      // first-launch opening. Deliberately *after* the batch: the tour rearranges panels, and it
      // must not start before the layout and language it rearranges have loaded.
      void initTour({ autoOpen: clearToTour });
      startIntegrationCredentialMonitor();
      // Last, and only once there is nothing left to do: pull in the chunks that open from a
      // keystroke, so the first Ctrl+K of the session doesn't have to wait for one. Idle rather
      // than immediate — this must never be what the first frame is waiting on.
      const warm = () => {
        for (const load of WARM_CHUNKS) void load().catch(() => {});
      };
      if ("requestIdleCallback" in window) {
        window.requestIdleCallback(warm, { timeout: 4000 });
      } else {
        setTimeout(warm, 2000);
      }
    })();
  }, [
    initTheme,
    initLayout,
    initPreferences,
    initLanguage,
    initAccent,
    initTerminal,
    initAiProvider,
    initShortcuts,
    initIconRules,
    initFileNesting,
    initTour,
    initRequirements,
  ]);

  // The accent used to be re-applied from here, on a `[resolved, accentId]` effect. Both writers
  // already do it themselves — `applyToDocument` in `themeStore` and `setAccent` in `accentStore`,
  // in the same synchronous block as the colours they belong to — so all this added was a *root*
  // subscription to two stores that change during a theme wipe. Every light/dark flip and every
  // accent pick therefore re-rendered the whole component tree, synchronously, inside
  // `withThemeTransition`'s `flushSync` — which is the browser's deadline for photographing the
  // new state and starting the wipe. Boot is covered by the explicit `apply` after the init batch.

  // Single source of truth for which repo the git engine points at — covers manual
  // sidebar clicks *and* the auto-selected first project on load/reload, which
  // previously left branches/commits empty until the user re-clicked it.
  useEffect(() => {
    void setRepoPath(project?.local_path ?? null);
    // Which icon profile the explorer draws this repository with. Scoped here and not to the
    // workspace because the collision profiles exist for is per checkout: the Angular app and the
    // Nest API can sit in one workspace and still disagree about what `*.service.ts` is. Only the
    // *selection* is per repo — the profiles themselves are global — so this swaps a preference
    // rather than dropping any state.
    void useIconRulesStore.getState().setRepo(project?.local_path ?? null);
  }, [project?.local_path, setRepoPath]);

  // No workspace-switch effect for the API client, the database workspace, Notes, Diagrams or
  // Remote. Every one of those keeps the rule — and the guard that keeps its first load lazy — in a
  // `useWorkspaceStore.subscribe` at the bottom of its own store, the way `docsStore` and
  // `chainStore` always did.
  //
  // Two bugs pushed the last three out of here, and they are the same bug seen twice. `diagramsStore`
  // was added after this effect was written, never got its line, and filed every drawing made after a
  // switch under the workspace it was first opened in — a rule kept in `App` is a rule the next store
  // is shipped without. Then the three that *were* here turned out to be main-window-only for exactly
  // the reason an effect in this file is: a satellite holds its own workspace and picks it from its own
  // title bar, so a detached database, API or Remote window changed workspace and went on showing the
  // previous one's tree with nothing on screen saying why. A subscription lives in whichever webview
  // loaded the store, so it is right in both windows at once.

  // Keeps track of which registered repositories are still on disk. A folder moved or deleted from
  // outside CodeFlow used to leave a row that still looked openable and, opened, pointed the git
  // engine at nothing; those rows are struck out and reduced to a remove button instead. The store
  // re-checks when the project list changes and when the window comes back — no timer: the change
  // it is watching for is one the user makes by hand and then comes here to see the result of.
  useEffect(() => useMissingProjectsStore.getState().watch(), []);

  /**
   * A window that went away mid-completion.
   *
   * `foreignThinking` is a set of labels rather than a count precisely so this sweep is possible: a
   * satellite closed while its editor had a request in flight never sends the `busy: false` that
   * would clear it, and the orb in the bar would stay lit for the rest of the session. The list of
   * open windows changing is the one signal that says a label is now meaningless.
   */
  const satellites = useWindowStore((s) => s.satellites);
  useEffect(() => {
    const open = new Set(satellites.map((s) => s.label));
    for (const label of useLocalAiStore.getState().foreignThinking) {
      if (!open.has(label)) useLocalAiStore.getState().setForeignThinking(label, false);
    }
  }, [satellites]);

  /**
   * What the other windows say.
   *
   * The main window is the only one that has to listen to all of it, because it is the only one
   * that owns something on everybody's behalf: the status bar that claims to list every model
   * running, and the agent-chain executor. See `lib/windowBus`.
   */
  // Floating editors hand their files to this window and take them back — whatever view is on
  // screen, which is why it is installed here and not by the editor. See `lib/editorIslands`.
  useEffect(() => installIslandHost(), []);

  useEffect(
    () =>
      onWindowMessage((message, from) => {
        switch (message.kind) {
          case "run-started":
            // A model started in a satellite. Registered here as a real run, not a placeholder:
            // the process is in Rust and its `ai:output-batch` events already reach this window,
            // so the row names it, fills with its output and can stop it.
            useAiRunStore.getState().adopt(message.runId, message.about ?? undefined);
            break;
          case "run-finished":
            useAiRunStore.getState().settle(message.runId);
            break;
          case "pump":
            // A satellite asking for a chain to be advanced. This window is the only one that may
            // — see the guard at the top of `pump`.
            void useChainStore.getState().pump(message.chainId);
            break;
          case "completion":
            // Inline completion thinking in another window. The orb in this bar is the app's only
            // claim about what models are doing, and it has to cover every window or it is a claim
            // about this one.
            useLocalAiStore.getState().setForeignThinking(from, message.busy);
            break;
          case "focus-main":
            // A satellite is closing and handing its contents back. Coming forward is what makes
            // that read as "returned here" rather than "thrown away".
            void getCurrentWindow().setFocus();
            break;
          case "open-diagram":
            // A schema opened from a repository, in a window that has no Diagrams app of its own.
            // The shell has one, so it shows it — crossing workspace if the diagram is in another,
            // because the user asked for *this* diagram. See `lib/dbmlBridge.ts`.
            //
            // Addressed, and the check is not a formality: with Diagrams detached this frame is for
            // that window, and obeying it here would draw a second Diagrams view over the rail this
            // window has already handed away.
            if (message.to !== WINDOW.label) break;
            void showDiagramHere(message.workspaceId, message.diagramId).catch((e: unknown) =>
              pushErrorToast(String(e)),
            );
            break;
          case "open-note":
            // "Send to Notes" from a window without the Notes app — the same rule as above, one app
            // along. See `lib/notesBridge.ts`.
            if (message.to !== WINDOW.label) break;
            void showNoteHere(message.workspaceId, message.noteId).catch((e: unknown) =>
              pushErrorToast(String(e)),
            );
            break;
          case "open-settings":
            // Codi's window asking for one of its panes («IA › Codi», from its mode chip).
            // It has already brought this window forward (`showMainWindow`); this opens the pane.
            if (message.to !== WINDOW.label) break;
            // The API section keeps its sub-tab apart (`apiSettingsTab`) — an island's
            // «Compartir esta colección» lands on «Colaboración».
            if (message.section === "api") useUiStore.getState().openApiSettings((message.tab || undefined) as ApiSettingsTab | undefined);
            else useUiStore.getState().openSettingsAt(message.section, message.tab);
            break;
          case "open-chain":
            // The «Te necesitan» window pointing at a plan that is waiting.
            if (message.to !== WINDOW.label) break;
            void followTarget(message.workspaceId, {
              view: "agents",
              projectId: message.projectId || undefined,
              select: { kind: "chain", id: message.chainId },
            }).catch((e: unknown) => pushErrorToast(String(e)));
            break;
          case "open-chat":
            // "Open in CodeFlow" in the hotkey ask box, in the ordinary case where the chat
            // workspace has not been detached. Addressed for the same reason the line above is:
            // with the chat on its own window that frame is for *that* window, and obeying it here
            // would draw a second chat over the rail this one has already handed away.
            if (message.to !== WINDOW.label) break;
            void showChatHere(message.conversationId).catch((e: unknown) =>
              pushErrorToast(String(e)),
            );
            break;
        }
      }),
    [],
  );

  // Looks for a newer release: once on launch, then every hour for as long as the app is open.
  // The focus listener is the catch-up for a machine that slept through several ticks — a
  // laptop reopened on Monday would otherwise keep Friday's answer until the next hour was up.
  // Every one of these is silent unless it finds something; see `checkNow`.
  useEffect(() => {
    void useUpdateStore.getState().loadCurrentVersion();
    void useUpdateStore.getState().checkNow();
    const id = setInterval(() => void useUpdateStore.getState().checkNow(), CHECK_INTERVAL_MS);
    const onFocus = () => {
      const { lastCheckedAt } = useUpdateStore.getState();
      if (lastCheckedAt === null || Date.now() - lastCheckedAt >= CHECK_INTERVAL_MS) {
        void useUpdateStore.getState().checkNow();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Records every view/project change onto the back/forward history. `nav.back` and `nav.forward`
  // just replay entries from this stack — they were a pair of chevrons in the title bar until those
  // came out, and the stack is what the shortcuts have always been driving.
  useEffect(() => {
    useNavigationStore.getState().push({ view: activeView, projectId: project?.id ?? null });
  }, [activeView, project?.id]);

  // Watch the active project's working tree so external changes — an edit made in the
  // embedded Editor, in VS Code, from a terminal `git` command, anything — show up in
  // Changes/Graph automatically instead of only after the app's own git actions.
  useEffect(() => {
    const path = project?.local_path;
    if (!path) return;
    // A watcher that never armed is indistinguishable from a repository where nothing happens:
    // `start_watching` really can fail — a poisoned registry lock, `recommended_watcher` itself,
    // or the recursive `.watch()` on a network share or a container bind mount — and discarding
    // the rejection meant Changes and the Editor simply stopped keeping up, for the rest of the
    // session, with nothing on screen to say why. The toast at least names the state that the
    // manual refresh buttons exist for.
    void startWatching(path).catch((e) => pushErrorToast(String(e)));
    return () => {
      void stopWatching(path);
      // The blame cache holds eight files at most, so a project left behind would otherwise sit in
      // slots the project you switched to wants. Not a correctness fix — every key carries its own
      // repository path, so a stale entry can never be served to the wrong repo — which is why it
      // rides along with the watcher teardown instead of being wired up on its own.
      useBlameStore.getState().clear();
    };
  }, [project?.local_path]);

  // A quit the user asked for (tray, ⌘Q, Settings) waits on this window to ask about unsaved work —
  // this window's and every satellite's. See `lib/quitGuard.ts` and `quit_guard.rs`.
  useEffect(() => installQuitGuard(), []);

  // The first close of this window says where the app is going — the tray — before it goes, and
  // offers to quit instead. See `lib/closeNotice.ts` and `tray::close_action`.
  useEffect(() => installCloseNotice(), []);

  // A shared database connection clicked outside the app (`codeflow://connection?…`) opens the import
  // dialog here, whatever view is on screen. See `lib/db/shareLinks.ts`.
  useEffect(() => {
    void import("./lib/db/shareLinks").then(({ startConnectionShareLinks }) => startConnectionShareLinks());
  }, []);
  // A thing's own link (`codeflow://open?ref=…`, «Copiar vínculo») opens that thing. See
  // `lib/links/deepLinks.ts`.
  useEffect(() => {
    void import("./lib/links/deepLinks").then(({ startOpenLinks }) => startOpenLinks());
  }, []);
  // An invitation to a shared workspace chat (`codeflow://chat-join?…`) opens the join dialog. See
  // `lib/sharedChatLinks.ts`.
  useEffect(() => {
    void import("./lib/sharedChatLinks").then(({ startSharedChatLinks }) => startSharedChatLinks());
  }, []);
  // Shared «Equipo» runs need their rounds whether or not their page is open: the owner's round is
  // what hands seats' work off, a guest's is what shows them a task to accept.
  const sharedRunsWorkspace = useWorkspaceStore((s) => s.activeWorkspaceId);
  useEffect(() => {
    if (!sharedRunsWorkspace) return;
    void import("./state/sharedRunStore").then(({ useSharedRunStore }) => useSharedRunStore.getState().load(sharedRunsWorkspace));
  }, [sharedRunsWorkspace]);

  useEffect(() => {
    // Everything the working tree changing implies, still refreshed — an external change can just
    // as easily be a branch switch, a stash or a merge, all of which used to go stale until
    // something else happened to trigger a refresh. What changed is *when*, not *whether*.
    //
    // The near timer carries what the user is looking at while files land: the status lists and
    // the merge/conflict state. The far one carries what only moves when something bigger
    // happened — the commit list, branches, stashes, remotes, and the unpushed count that hangs
    // off the commit list. Splitting them is what stops a branch switch, which touches a few
    // thousand files, from firing seven git invocations per burst tick for as long as it runs.
    //
    // Silent, both of them. This is exactly what `RefreshOptions` was written for and nothing had
    // ever passed it: these run on every save, every `git` command in a terminal, every branch
    // switch, several times a second while a build writes — and showing them with an *action's*
    // indicators greys out the commit button and re-renders the commit table because a file
    // changed on disk, which reads as the app doing something nobody asked it to.
    //
    // It silences the `state:invalidate` path below too, and that is right there as well: a stage
    // performed from a paired phone is somebody else's action, and this window reflecting it
    // should look like the list updating, not like this window being busy.
    //
    // Errors are *not* suppressed — see `RefreshOptions`. A background refresh that fails still
    // sets `error` and still raises a toast, which is the one case where nothing else on screen
    // would say so.
    const refreshNear = trailingDebounce(
      () => {
        void useRepoStore.getState().refreshStatus({ silent: true });
        void useRepoStore.getState().refreshMergeState();
      },
      FS_NEAR_WAIT_MS,
      FS_NEAR_MAX_WAIT_MS,
    );
    const refreshFar = trailingDebounce(
      () => {
        const repo = useRepoStore.getState();
        void repo.refreshCommits({ silent: true });
        void repo.refreshUnpushedCommits();
        void repo.refreshBranches();
        void repo.refreshStashes();
        void repo.refreshRemotes();
      },
      FS_FAR_WAIT_MS,
      FS_FAR_MAX_WAIT_MS,
    );
    // Attaches the run-event listeners before anything can need them.
    //
    // `aiRunStore` used to subscribe lazily, from its own `start` — fine while every run in the
    // app began with a local `start` call, and wrong the moment one could begin somewhere else. A
    // review or a chat turn launched from a paired phone reaches the same engine through the same
    // code, but this window never calls `start` for it, so with the old lazy subscription a
    // desktop that had not itself run anything was not listening: the engine banner, the live
    // output and the completion event all arrived with nobody attached. That is why a phone-started
    // review showed no working row and left no trace here.
    useAiRunStore.getState().init();
    const stopBackgroundWatch = watchBackgroundLimits();

    // The macOS menu bar's items — ⌘, for settings, Help, "Check for Updates". The menu itself is
    // built in Rust because AppKit resolves its key equivalents before the webview sees them; what
    // the items *mean* lives in `menuBridge`. A no-op on Windows and Linux, where no such menu is
    // installed and the event is never emitted.
    let stopMenu: (() => void) | undefined;
    void listenToAppMenu().then((unlisten) => {
      stopMenu = unlisten;
    });

    const unlisten = onRepoFsChanged((e) => {
      const activePath = useWorkspaceStore.getState().activeProject()?.local_path;
      if (e.repo_path !== activePath) return;
      refreshNear();
      // Five git reads — commits, unpushed, branches, stashes, remotes — that only a change under
      // `.git` can make stale. A build or an agent writing source files is not one.
      if (e.git_meta !== false) refreshFar();
    });

    // The same refreshes, for the changes no watcher can see.
    //
    // A phone driving this install (`src-tauri/src/remotectl/`) runs the same commands the buttons
    // here run, so most of its work is already covered: it moves bytes on disk and the watcher
    // above fires. What it does *not* cover is anything whose only effect is a row — approving a
    // chain gate, pinning a task — and `state:invalidate` is the backend saying so explicitly.
    //
    // `repo` deliberately reuses the two debouncers rather than refreshing directly: this effect
    // owns how often the repository views may be re-read, and a second policy for the same data
    // would be one to keep in step. The other two domains have no burst behaviour to smooth —
    // one gate approval is one event — so they reload straight away.
    const unlistenInvalidate = onStateInvalidate(async (e) => {
      // This window's own change, coming back through the global emit that carried it to the
      // phones. Acting on it would mean reloading each store on top of the write that is still
      // settling into it — a chain list re-read mid-`applyChain`, a chat history reloaded while the
      // optimistic bubble is up. The comment on `origin` claimed this filter existed long before it
      // did; adding the desktop as an emitter is what made its absence matter.
      // Per window since satellites stamp their own origin (`WINDOW_ORIGIN`): a change made in a
      // detached window is somebody else's here, and used to be dropped as this window's echo.
      if (isOwnOrigin(e.origin)) return;

      switch (e.domain) {
        case "repo":
          refreshNear();
          refreshFar();
          break;
        // A chain moved somewhere else — almost always a gate answered from a phone.
        //
        // **Reloading is only half of it, and it was the half that did nothing.** `approve_chain_gate`
        // is pure SQL: it clears the gate and puts the chain back to `queued`, and that is where the
        // chain sits forever unless somebody claims its next step. The claimer is `chainStore.pump`,
        // and it lives here, in this window — so a gate answered from the sofa used to redraw the
        // Agents tab with the gate gone and then leave the plan parked until the user walked back to
        // the desk. This is the line that finishes the action.
        case "chains": {
          const store = useChainStore.getState();
          // `reloadChains` reads the *loaded* workspace and discards everything else, so for a chain
          // belonging elsewhere it would be a round trip whose answer cannot contain the row that
          // moved. The id is what advances it; the list is what this window draws.
          const here = !e.workspace || e.workspace === store.workspaceId;
          // Outside the `here` guard, and that is the point of it: the gate list spans every
          // workspace, so a plan parked — or freed — by a phone working somewhere else is exactly
          // the case the status bar has to keep up with. `reloadChains` asks for this too, so the
          // `here` branch below does not repeat it.
          if (!here) void store.refreshGates();
          if (here) {
            await store.reloadChains();
            // The open chain as well as the list: the gate that was just answered is very likely
            // the one on screen, and the list carries the chain row without its steps.
            const selected = store.selectedId;
            if (selected) void store.refresh(selected);
          }
          // The chain that actually moved, `remote` because it did: somebody asked for this from
          // another device, and that is what earns the exemption from the tray guard. It is pumped
          // by id and not out of the list, which is the whole reason the frame carries one — a chain
          // in another workspace is not in any list this window holds.
          if (e.chain) void useChainStore.getState().pump(e.chain, { remote: true });
          // And anything else here that is ready to move. A phone's action can unblock a chain it
          // did not name — finishing one plan frees the repository a second was queued on — and this
          // is the same sweep `app:foreground` runs. **Not** `remote`: nobody asked about these, so
          // they keep the tray guard, and a client too old to name its chain lands here.
          if (here) {
            for (const chain of useChainStore.getState().chains) {
              if (chain.status === "queued" && chain.id !== e.chain) {
                void useChainStore.getState().pump(chain.id);
              }
            }
          }
          break;
        }
        case "tasks":
          void useAgentsStore.getState().reloadTasks();
          break;
        // A review or an analysis run from a phone. Both write a `job_history` row on the Rust
        // side exactly as the desktop's own do — `review_pull_request` and
        // `analyze_working_changes` each call `add_job_history` themselves — so the result is
        // already durable by the time this arrives. What was missing was anyone re-reading it:
        // `jobsStore` is filled from the database at load and then only ever appended to by
        // *this* window's own jobs, which a remote run is not.
        // `refresh` and not `load`: `load` runs once per bucket by design (the AI panel calls it
        // on every mount) and returns immediately for any project whose panel has been opened, so
        // it could never pick up a row written by another device. See `jobsStore.refresh`.
        //
        // Awaited, and that ordering is load-bearing: the notification below carries a target that
        // selects this job, and `showJobInAiPanel` looks it up in `byProject` and returns silently
        // when it is absent. Raising the notification first would produce a row that does nothing
        // when tapped — which is the same "it says it happened and nothing happens" in a smaller
        // shape.
        case "reviews":
          if (e.project) await useJobsStore.getState().refresh(e.project);
          break;
        // A chat turn sent from a phone. The Activity list is what gains a row — a new
        // conversation, or a newer timestamp on an existing one — and it is loaded per project
        // and then cached, so without this the panel keeps showing the list as it was when the
        // panel was opened.
        //
        // The open transcript gets the turn too, when the frame says which conversation it belongs
        // to. This used to be the Activity row alone, on the reasoning that rewriting a transcript
        // under somebody would move what they are reading — true of a *reload*, and the reason
        // `chatStore.reconcile` appends instead and refuses to touch a conversation mid-turn. What
        // the old behaviour actually produced was a chat you could hold a conversation in from your
        // phone while the desk showed only your half of it.
        case "chat":
          if (e.project) {
            void useChatHistoryStore.getState().load(e.project);
            if (e.conversation) void useChatStore.getState().reconcile(e.project, e.conversation);
          }
          break;
      }

      // Refreshing silently was not enough: work appearing on screen with no explanation reads as
      // the app doing something on its own. The backend names the actions worth surfacing (see
      // `announce_for` in `remotectl/dispatch.rs`) — the many that are not, like staging a file or
      // a keystroke in a shell, arrive with no `action` and pass through here unremarked.
      if (e.action && isRemoteActionKey(e.action)) {
        notify({
          source: "remote",
          titleKey: e.action,
          // The device is the subject of the sentence, which is why it is the detail rather than
          // part of the key: "iPhone de Sebastián" is user data and is never translated.
          detail: e.device,
          // A review or an analysis that failed still files its row and still arrives here, so the
          // row it raises has to say which of the two happened. Anything without a status is a
          // success, which is what every emitter used to mean by saying nothing.
          status: e.status === "error" ? "error" : "info",
          // Somewhere to *go*, when the action produced something to look at. Without this the
          // row is inert — which is most of what "it says it happened and nothing happens" meant.
          // The job id is the one the run filed its output under, so selecting it opens the very
          // review or analysis the phone asked for.
          target: remoteActionTarget(e),
          // Whatever the frame itself says, and nothing more. Only `Invalidate::Chains` carries a
          // workspace today (see `StateInvalidateEvent.workspace`), so most of these are honestly
          // `null`: the action happened on a phone, and this window has no business deciding it
          // belongs to whichever workspace happens to be in front of it here. Where a project *is*
          // named the target carries it, which is the route the notification centre already uses to
          // recover a workspace on its own.
          workspaceId: e.workspace ?? null,
        });
      }
    });

    return () => {
      stopBackgroundWatch();
      refreshNear.cancel();
      refreshFar.cancel();
      void unlisten.then((f) => f());
      void unlistenInvalidate.then((f) => f());
      stopMenu?.();
    };
  }, []);

  // Background auto-fetch with a live countdown, gated on a user-configured interval
  // (min 10s, 0 = off). Ticks every second so the status bar can show "next fetch in Ns".
  useEffect(() => {
    if (!autoFetchSeconds || !project?.local_path) {
      useFetchTimerStore.getState().setRemaining(null);
      return;
    }
    useFetchTimerStore.getState().setRemaining(autoFetchSeconds);
    const id = setInterval(() => {
      // Hidden or minimised, the clock stands still — no fetch and no status-bar re-render each
      // second for nobody. Coming back fetches anyway (the `focus` / `app:foreground` handler below).
      if (document.visibilityState !== "visible") return;
      const remaining = useFetchTimerStore.getState().remainingSeconds;
      if (remaining === null) return;
      if (remaining <= 1) {
        // `auto`: a failure is reported once, not on every tick while offline — see `autoFetchFailing`.
        // Battery saving from Fuerte pauses the clock's fetch; the countdown just starts over.
        if (!saving(2)) void useRepoStore.getState().fetch({ auto: true });
        useFetchTimerStore.getState().setRemaining(autoFetchSeconds);
      } else {
        useFetchTimerStore.getState().setRemaining(remaining - 1);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [autoFetchSeconds, project?.local_path]);

  // Arriving somewhere fetches, quietly.
  //
  // The countdown above is the same fetch on a clock; this is the same fetch on the user. Opening
  // the app, picking a repository in the sidebar, opening a tool from the rail or a tab from the
  // bar — each is a moment where an ahead/behind count is about to be read, and reading one that
  // was true ten minutes ago is how "nothing to pull" turns out to be wrong. Declared *after* the
  // effect that calls `setRepoPath`, so by the time this runs the store already points at the
  // repository being arrived at rather than the one being left.
  //
  // No interval of its own, no cleanup: `backgroundFetch` owns how often this is allowed to
  // actually reach the remote, precisely because these are clicks and clicks come in bursts.
  useEffect(() => {
    backgroundFetch();
  }, [project?.local_path, activeView, apiWorkspace]);

  // And coming back to the window, through both of the doors that has.
  //
  // `focus` is alt-tab and clicking the app after a spell in a browser. `app:foreground` is the
  // close button's other half — the window was hidden to the tray, the webview kept running and
  // never lost focus, so there is no `focus` to wait for. Either way the repository has been out
  // of sight for a while, which is exactly when it is most likely to have moved.
  useEffect(() => {
    // One `git status` on the way back in, on top of the remote fetch.
    //
    // The watcher stops emitting entirely while the window is hidden or minimised and no phone is
    // attached (see `watched()` in `watcher.rs`), so a repository edited from another editor while
    // this one sat in the tray comes back describing itself as it was when the window went away.
    // `backgroundFetch` alone never covered it: it reaches `fetchSilently`, which touches remotes
    // and branches and never the working copy. Silent, because arriving somewhere is not an
    // action — and cheap enough to pay for on every front.
    const onReturn = () => {
      backgroundFetch();
      void useRepoStore.getState().refreshStatus({ silent: true });
    };
    window.addEventListener("focus", onReturn);
    /**
     * The tray restore, and only the tray restore, puts the satellites back.
     *
     * Hiding to the tray closes them (`windows::close_all`) because a satellite with no main window
     * is an app the user cannot navigate — so bringing the app back has to undo that, or the close
     * button quietly becomes a way to lose your windows.
     *
     * Deliberately **not** on `focus`, and deliberately not at boot. `focus` is alt-tab, which
     * closed nothing and must therefore reopen nothing. Boot is the case this used to get wrong: a
     * fresh launch opened every window the previous session had, before the user had done anything.
     * Draining on the Rust side means a second foreground cannot reopen what has been closed since.
     */
    const unlisten = onAppForeground(() => {
      onReturn();
      void restoreSatellites().catch(() => 0);
    });
    // The tray's «Apps»: an island opened while this window stays in the tray. Not a return, so
    // it restores nothing else.
    const unlistenTray = onTrayOpenApp((key) => void openRailAppFromTray(key));
    return () => {
      window.removeEventListener("focus", onReturn);
      void unlisten.then((f) => f());
      void unlistenTray.then((f) => f());
    };
  }, []);

  return (
    <div className="cf-frame flex h-screen flex-col overflow-hidden">
      <ShellTitleBar />
      {/* `overflow-hidden` is load-bearing, not tidiness.
          This row is `min-h-0` so the column inside it can shrink, but nothing was clipping that
          column's *content*. With the terminal dock dragged tall, `min-h-[120px]` on the view above
          it plus the dock's own height can exceed the row, and the excess was painted below the
          row's bottom edge — straight under the status bar, which is a later sibling and therefore
          paints on top. The symptom was the shell's last line disappearing behind the bar. */}
      <div
        className="mx-auto flex min-h-0 w-full flex-1 overflow-hidden"
        // On a very wide monitor the user may keep everything together in the middle.
        style={maxWidth ? { maxWidth } : undefined}
      >
        <ShellSidebar />
        {/* The work column: the view is a sheet, and the dock under it is a second one, 6px apart —
            the frame shows between them. See the note atop `index.css`.

            `pt-px` is the room for the sheet's hairline, which `.cf-sheet` draws as a ring *outside*
            its box. Flush against the top of this row, whose `overflow-hidden` clips at exactly
            that line, the ring's top edge was cut away: the two rounded corners still curved down
            into view and then stopped dead, so the sheet looked tucked under the title bar with its
            top edge missing in the middle (user report). The AI panel's wrapper does the same. */}
        <div ref={columnRef} data-shell-work className={`flex min-w-0 flex-1 gap-1.5 pb-1.5 pt-px ${dockBeside ? "flex-row" : "flex-col"}`}>
          {/* A floor, not `min-h-0`, now that the terminal dock below yields space instead of
              overflowing: without one, a dock taller than the window would win the whole column
              and leave the view it docks *into* at zero height. This is the point past which the
              dock shrinks instead. Still far below the content's own height, so the item shrinks
              freely — which is all `min-h-0` was ever here for. */}
          <div ref={sheetRef} data-tour="main-content" className="cf-sheet cf-ambient-bg min-h-[120px] min-w-0 flex-1">
            <ShellMainContent />
            {/* Over whichever view is showing, and no view's own: a chat with a team or an agent, or
                a call, started from the assistant's panel floats here, and one started in Agents is
                still here after walking away. The sheet is the positioning parent and clips it
                (`.cf-ambient-bg` is `relative` and isolates; `.cf-sheet` hides overflow). */}
            <FloatingChats />
          </div>
          {/* The dock appears and goes; it no longer grows from zero height. Animating a height
              re-laid the whole column out on every frame — the view above it included — which is
              the most expensive thing a toggle can ask of the page. Mounted once and then hidden
              rather than unmounted, so opening it again is instant — see `DockSlot`. Its chunk is
              in `WARM_CHUNKS`, fetched on the first idle callback after boot. */}
          <DockSlot>
            <ServicesDock />
          </DockSlot>
        </div>
        {/* Between the view and the chat, and a sibling of both: the workspace's apps are a column
            of the window, and the terminal dock — which lives *inside* the column above — rises
            without pushing it around. The rail and the AI panel slide in and out together; see
            `AiEdge`. */}
        <AiEdge />
      </div>
      {/* The update notice hangs off the top edge of the status bar, so it's anchored to the bar
          itself instead of to a viewport offset that would have to be kept in sync by hand. */}
      {/* `shrink-0`: the bar is a fixed 24px strip and must never be squeezed by a tall dock above
          it. As a plain flex item it had `flex-shrink: 1`, so with the column overflowing it was
          the bar that gave way — which is the other half of the last line ending up underneath it. */}
      {/* «Portapapeles»: a row of the column, so opening it pushes the work up rather than covering
          the composer or the editor's last lines. */}
      <ClipboardTray />
      <div className="relative shrink-0">
        <UpdateAlert />
        <div className="mx-auto w-full" style={maxWidth ? { maxWidth } : undefined}>
          <ShellStatusBar />
        </div>
      </div>
      {/* Mounted at the top rather than inside the editor: the request comes from a CodeLens, which
          reaches React through a Monaco command id rather than through the component tree, and the
          dialog outlives whichever pane raised it. It draws nothing until the store holds a target. */}
      <AddDependencyModal />
      {/* Gated on `settingsOpen` here rather than mounted always and returning `null` from inside,
          which is what it used to do. The two are equivalent — a component that returns `null`
          renders no children either — and the gate is what lets the panel be a lazy chunk at all:
          rendered unconditionally it would be fetched at boot, which is the whole cost being
          avoided. Checked before moving it: the Escape handler inside `SettingsView` already
          starts with `if (!open) return`, so it never listened while closed and nothing about the
          Escape key changes. */}
      {settingsMounted && (
        <Suspense fallback={<SettingsSkeleton />}>
          <SettingsView />
        </Suspense>
      )}
      {/* All five are reachable from the keyboard anywhere in the app, so they're mounted at the
          root rather than inside whichever panel happens to have a button for them. A boundary
          each, never a shared one — a shared boundary would blank whichever of them was already
          open while another loaded. Each stand-in sits where its dialog will (`DialogSkeleton`):
          the backdrop and anchor are copied from the dialog, so keep them in step. */}
      {investigating && (
        <Suspense fallback={null}>
          <InvestigateHost />
        </Suspense>
      )}
      {commandPaletteOpen && (
        <Suspense fallback={<PaletteSkeleton />}>
          <CommandPalette scope={commandPaletteScope} onClose={closeCommandPalette} />
        </Suspense>
      )}
      {/* Draws nothing until its chord is held — see `SwitcherLock`. */}
      <SwitcherLock />
      {/* Draws nothing until the repository or the workspace changes at the full motion level. */}
      <SwitchMotion column={columnRef} sheet={sheetRef} showsRepo={repoViewShown} />
      <ShortcutSequenceOverlay />
      {/* Quick paste (⌃⌘V · Alt+Shift+V): draws nothing until opened. */}
      <ClipboardQuickPaste />
      {/* «Pósits»: the sticky-note board over the whole window — this window only, never a
          satellite's. See `state/postitsStore`. */}
      {postitsShown && (
        <Suspense fallback={null}>
          <PostitsOverlay closing={!postitsOpen} />
        </Suspense>
      )}
      {shortcutsModalOpen && (
        <Suspense fallback={<DialogSkeleton overlayClass="items-center bg-black/40 p-6" />}>
          <ShortcutsModal onClose={closeShortcutsModal} />
        </Suspense>
      )}
      {branchSwitcherOpen && (
        <Suspense fallback={<DialogSkeleton overlayClass="items-center bg-black/30" />}>
          <BranchSwitcherModal onClose={closeBranchSwitcher} />
        </Suspense>
      )}
      <MultiDiffHost />
      {prLinkModalOpen && (
        <Suspense
          fallback={<DialogSkeleton overlayClass="items-start bg-black/30 pt-24" panelClass="w-[480px] bg-[var(--cf-surface-raised)]" />}
        >
          <OpenPrLinkModal onClose={closePrLinkModal} />
        </Suspense>
      )}
      {projectInitOpen && (
        <Suspense
          fallback={
            <DialogSkeleton
              overlayClass="items-center bg-black/30 p-4"
              panelClass="h-[680px] max-h-[90vh] w-[1000px] max-w-[94vw] bg-[var(--cf-surface)]"
            />
          }
        >
          <ProjectInitModal onClose={closeProjectInit} />
        </Suspense>
      )}
      {/* Owns its own open flag rather than one in uiStore: nothing but the update badge and the
          Settings panel ever opens it, and both go through the update store already. */}
      <UpdateNotesModal />
      {/* Only ever drawn on the first launch of an installation, and only if that launch found
          something broken. Silent on a clean machine and on every launch after. */}
      <RequirementsModal />
      {/* After it, and drawn above it: a data directory that cannot be written is a smaller
          problem than a database that is not the user's. See `DataDirsNotice`. */}
      <DataDirsNotice />
      <ToastContainer />
      {/* «Dictar» for the AI fields without a microphone of their own; asleep until one has focus. */}
      <DictationOverlay />
      {/* «¿Tomar notas de esta reunión?» when a call app takes the microphone — it only asks. */}
      <MeetingSuggestion />
      <MeetingSetupHost />
      {/* Watches the notification store rather than being pushed to, so every `notify` gets a card
          — including the ones a paired phone raises, which no call site here knows about. */}
      <NotificationPopups />
      {/* A newer version of an AI CLI, with one click to install it. See `cliUpdatesStore`. */}
      <CliUpdateCards />
      <CreatedCards />
      <ConfirmModal />
      <PromptModal />
      <ScopeShareModal />
      {/* «Hilo»: the thread someone asked to see, and the ear for links that change. */}
      <LinksHost />
      <SharedChatJoinHost />
      {/* A question an agent asked with `cf ask`. Beside the other two because it is the same kind
          of thing: a process is blocked on the answer. See `agentCliStore`. */}
      <AgentAskModal />
      <RevisionCompareHost />
      {/* Every plain `title` in the window, drawn as the app's own tooltip — see the component. */}
      <TitleTooltips />
      {/* Last, and above everything: the guided tour dims the whole window and drives the panels
          above from its own steps, so it has to outrank every modal it walks the user through. */}
      <TourOverlay />
    </div>
  );
}
