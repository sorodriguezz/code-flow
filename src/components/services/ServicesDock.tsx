import { TreeGuide } from "../common/TreeGuide";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  CirclePlay,
  FolderGit2,
  Maximize2,
  Minimize2,
  Palette,
  Pencil,
  Plus,
  Radio,
  RotateCcw,
  SplitSquareHorizontal,
  SplitSquareVertical,
  SquareArrowOutUpRight,
  SquareArrowUpLeft,
  TerminalSquare,
  X,
} from "lucide-react";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { askInRepoChat } from "../../lib/aiPanelNav";
import { colorCss, iconFor, TERMINAL_COLORS, TERMINAL_ICONS } from "../terminal/terminalLook";
import { resizeAt } from "../../state/terminalLayout";
import { EmptyState } from "../common/EmptyState";
import { DockBodySkeleton } from "../common/ViewSkeleton";
import { ResizeHandle } from "../common/ResizeHandle";
import { TerminalPane } from "../terminal/TerminalPane";
import { ProfileMenu } from "../terminal/ProfileMenu";
import { confirmCloseTerminal } from "../terminal/confirmClose";
import { ServiceEditor } from "./ServiceEditor";
import { ServiceImportModal } from "./ServiceImportModal";
import { ServiceConsole } from "./ServiceConsole";
import { PortsPanel } from "./PortsPanel";
import { HeaderButton, PortsRow, SectionHeader, ServiceActions, ServiceList } from "./ServiceList";
import { MockServiceRows } from "../api/MockServiceRows";
import { useLayoutStore } from "../../state/layoutStore";
import { useDockBeside, useDockMaxHeight, useShellFitStore } from "../../state/shellFitStore";
import { useT } from "../../state/languageStore";
import { STATUS_TONE, useServicesStore } from "../../state/servicesStore";
import {
  activeGroup,
  activeGroupOf,
  registerTextReader,
  useTerminalStore,
  type DockView,
  type TerminalTab,
} from "../../state/terminalStore";
import { translate } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";
import { useAgentsStore } from "../../state/agentsStore";
import { buildCommandReport, tailLines, taskForCwd } from "../../lib/agents/terminalTask";
import { useShortcutHint } from "../../lib/useShortcutHint";
import { isMainWindow } from "../../lib/windowIdentity";
import { folderName, relativeInside } from "../../lib/folderPath";
import { useSwapFade } from "../../lib/useSwapFade";
import type { ServiceRow } from "../../types/services";
import type { Project } from "../../types/domain";

/** A stable empty list, so a workspace not loaded yet does not hand the dock a new array each render. */
const NO_PROJECTS: Project[] = [];

const MIN_HEIGHT = 140;
const MAX_HEIGHT = 720;
/** Beside the apps: the narrowest a shell is worth, and never more than half of the column. */
const MIN_SIDE_WIDTH = 420;

/**
 * The bottom panel: the shells of the repository on screen, and the services of the workspace —
 * two panels in one dock.
 *
 * # Two panels, one dock
 *
 * Services and terminals were one panel, services above and shells below, and it had grown heavy:
 * the user split it (2026-09-30). In the main window each is a panel of its own now, with its own
 * button at the foot of the projects panel (`SidebarFoot`), and the dock shows one of them at a time
 * (`terminalStore.dockView`). They still share this component, and that is the point of it: the
 * shells stay mounted for as long as the dock is open, whichever panel is showing, so a look at a
 * service's console and back finds a terminal exactly as it was — scrollback, the command still
 * running, all of it. Two docks would unmount one to show the other.
 *
 * Each panel's title row says what it is and carries its actions — "Terminales · repo" with `+` and
 * the shell menu, "Servicios" with detect / group / service — so neither list has a heading of its
 * own: the same word twice, one line apart, was a complaint once already.
 *
 * The scopes are what they were: a **service** belongs to the workspace, because the thing being
 * started is a system and a system spans repositories; a **terminal** belongs to the repository it
 * was opened in. But the list shows the terminals of *every* repository of the workspace, one
 * section each (user ask, 2026-11-02: switching repository just to see what another one's shell was
 * doing was too limiting). The pane area shows one repository's split — `terminalStore.dockProjectId`,
 * the one last focused — so a row of another repository shows its shell without switching the app.
 *
 * # In a satellite
 *
 * Services are main-window-only — one window may start processes (see `servicesStore`) — so a
 * repository window has the terminals alone, exactly as before the split: "Terminal" on top, and
 * the list's own "Terminales · repo" heading with its actions. The split was asked for the main
 * window.
 */

/** Kept out of the dock's own render so a burst of output in one pane cannot re-render the others:
 *  the props are ids, strings and a boolean, and every callback reaches the store by `getState`. */
const DockPane = memo(function DockPane({
  projectId,
  tabId,
  visible,
  title,
  cwd,
  replay,
}: {
  projectId: string;
  tabId: string;
  visible: boolean;
  title: string;
  cwd: string;
  replay?: string;
}) {
  const close = useCallback(() => {
    void confirmCloseTerminal(tabId).then((ok) => {
      if (ok) void useTerminalStore.getState().close(projectId, tabId);
    });
  }, [projectId, tabId]);
  // What the pane holds, for the restore snapshot — see `terminalStore.readTerminalText`.
  const textRef = useMemo<{ current: (() => string) | null }>(() => ({ current: null }), []);
  useEffect(() => registerTextReader(tabId, () => textRef.current?.() ?? ""), [tabId, textRef]);
  const dock = useMemo(
    () => ({
      cwd,
      title,
      projectId,
      onCwd: (next: string) => useTerminalStore.getState().setLiveCwd(tabId, next),
      onRestart: () => void useTerminalStore.getState().restart(projectId, tabId).catch((e: unknown) => pushErrorToast(String(e))),
      onNewHere: (here: string) =>
        void useTerminalStore.getState().openNew(projectId, here).catch((e: unknown) => pushErrorToast(String(e))),
      onAskAi: (text: string) =>
        askInRepoChat(projectId, `${translate("terminal.askAiPrompt")}\n\n\`\`\`\n${text.trim()}\n\`\`\`\n`),
      // Who is working where, asked at the moment the menu opens — see `taskForCwd` for why only a
      // task with a worktree of its own ever answers.
      agentHere: (here: string) => {
        const task = taskForCwd(useAgentsStore.getState().tasks, here);
        return task ? { id: task.id, title: task.title } : null;
      },
      onSendToAgent: (taskId: string, body: { command: string | null; exit: number | null; output: string }) => {
        const message = buildCommandReport(
          { ...body, output: tailLines(body.output) },
          {
            intro: translate("terminal.sendToAgentIntro"),
            exit: translate("terminal.sendToAgentExit", { code: String(body.exit ?? "") }),
            output: translate("terminal.sendToAgentOutput"),
          },
        );
        if (!message) return;
        // The store's own guards answer for themselves — a turn already running, another task
        // holding the repository — and each says so in a toast naming it.
        if (useAgentsStore.getState().send(taskId, message)) pushSuccessToast(translate("terminal.sentToAgent"));
      },
      broadcastTo: () => {
        const proj = useTerminalStore.getState().byProject[projectId];
        const group = proj?.groups.find((g) => g.ids.includes(tabId));
        return group?.broadcast ? group.ids : [];
      },
    }),
    [projectId, tabId, title, cwd],
  );
  return <TerminalPane sessionId={tabId} visible={visible} onClose={close} replay={replay} textRef={textRef} dock={dock} />;
});

/** What the services panel's pane shows: one service's console, or the machine's ports. `null`
 *  until something is picked. */
type ServiceSelection = { kind: "service"; id: string } | { kind: "ports" };

/** The editor's subject: a service to edit, or a new one filed under a group. */
type Editing = { service: ServiceRow | null; groupId: string | null };

export function ServicesDock() {
  const t = useT();
  const shortcutHint = useShortcutHint();
  const project = useWorkspaceStore((s) => s.activeProject());
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const byProject = useTerminalStore((s) => s.byProject);
  const dockProjectId = useTerminalStore((s) => s.dockProjectId);
  const workspaceProjects = useWorkspaceStore((s) => (workspaceId ? s.projectsByWorkspace[workspaceId] : undefined)) ?? NO_PROJECTS;
  const openNew = useTerminalStore((s) => s.openNew);
  const closeTab = useTerminalStore((s) => s.close);
  const focusTab = useTerminalStore((s) => s.focus);
  const rename = useTerminalStore((s) => s.rename);
  const dockView = useTerminalStore((s) => s.dockView);
  const hidePanel = useTerminalStore((s) => s.hidePanel);
  const maximized = useTerminalStore((s) => s.dockMaximized);
  /**
   * Whether the dock is on screen. It stays mounted once opened and closes by hiding: opening it
   * used to build every terminal it holds — an xterm and a GPU renderer each, every project's — in
   * the frame of the click, so the dock arrived late and all at once (user report, 2026-10-10:
   * "como que esperan que algo cargue antes de abrirse"). A hidden `TerminalPane` already lets its
   * renderer go and stops measuring (`visible`), so a closed dock costs little; what keeps working
   * in the background — the ports, a service's console — is unmounted
   * while it is closed and is cheap to bring back. See `App`, which keeps it mounted.
   */
  const open = useTerminalStore((s) => s.panelOpen);
  const toggleMaximized = useTerminalStore((s) => s.toggleDockMaximized);
  const height = useLayoutStore((s) => s.sizes.terminalPanelHeight);
  // Beside the apps where the window is wide enough and the user asked for it; under them, never
  // more than a third of a short window.
  const beside = useDockBeside();
  const tallest = useDockMaxHeight();
  const maxSide = useShellFitStore((s) => Math.max(MIN_SIDE_WIDTH, Math.round(s.column / 2)));
  const sideWidth = Math.min(maxSide, Math.max(MIN_SIDE_WIDTH, useLayoutStore((s) => s.sizes.terminalPanelWidth)));
  const servicesListWidth = useLayoutStore((s) => s.sizes.servicesListWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);

  const services = useServicesStore((s) => s.services);
  const runtimeMap = useServicesStore((s) => s.runtime);
  const loadServices = useServicesStore((s) => s.load);

  /** Services exist only where they can be started. See the note at the top. */
  const showServices = isMainWindow();
  /** The panel on screen — always the terminals in a satellite, which has nothing else. */
  /**
   * Deferred: the click is answered first — the sidebar's box slides at once, it reads the store
   * itself — and the panel it asked for is built after, in a render React can set aside for a frame.
   * Switching between Terminal and Servicios built the new list and pane in the click's
   * own frame, which is what stuttered (user report, 2026-11-18).
   */
  const view: DockView = useDeferredValue(showServices ? dockView : "terminal");
  /** What the body renders: the panel asked for while the dock is open, only the terminals (kept,
   *  hidden) while it is closed. */
  const shown: DockView = open ? view : "terminal";
  const bodyRef = useRef<HTMLDivElement>(null);
  useSwapFade(bodyRef, view);
  /**
   * The body's contents wait one painted frame after the dock first opens, with the dock's shape in
   * their place (`DockBodySkeleton`): the opening is drawn — and animates — before the terminals are
   * built, instead of after. Once, since the dock stays mounted from then on.
   */
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!open || ready) return;
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => setReady(true), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [open, ready]);
  const listKeyName = "servicesListWidth" as const;
  const listWidth = servicesListWidth;

  const [selection, setSelection] = useState<ServiceSelection | null>(null);
  /** The service whose console the pane shows, when that is what is picked. */
  const selectedId = selection?.kind === "service" ? selection.id : null;
  const setSelectedId = (id: string) => setSelection({ kind: "service", id });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [importing, setImporting] = useState(false);

  const activeProjectId = project?.id ?? null;
  /**
   * The repository whose split the pane area shows: the one the dock was last pointed at
   * (`dockProjectId`) while it is in this workspace and still has terminals, the active one otherwise.
   */
  const viewed =
    [dockProjectId, activeProjectId]
      .map((id) => (id ? workspaceProjects.find((p) => p.id === id) : undefined))
      .find((p) => p && (byProject[p.id]?.tabs.length ?? 0) > 0) ??
    project ??
    null;
  const viewedId = viewed?.id ?? null;
  const viewedProj = viewedId ? byProject[viewedId] : undefined;
  const visibleIds = activeGroup(viewedProj);
  const visibleGroup = activeGroupOf(viewedProj);
  const paneAreaRef = useRef<HTMLDivElement>(null);
  /** The list's sections: every repository of the workspace that has terminals, plus the active one
   *  even with none — its "open one" is where a first shell for it starts. Workspace order, so the
   *  sections do not jump around as the user switches repository. */
  const sections = workspaceProjects.filter((p) => p.id === activeProjectId || (byProject[p.id]?.tabs.length ?? 0) > 0);
  const workspaceTabCount = workspaceProjects.reduce((sum, p) => sum + (byProject[p.id]?.tabs.length ?? 0), 0);

  /** Switching repository shows its terminals when it has some; one with none leaves the other
   *  repository's shell on screen — watching it is the point of the workspace-wide list. */
  useEffect(() => {
    if (!activeProjectId) return;
    if ((useTerminalStore.getState().byProject[activeProjectId]?.tabs.length ?? 0) > 0) {
      useTerminalStore.getState().setDockProject(activeProjectId);
    }
  }, [activeProjectId]);

  useEffect(() => {
    if (showServices && workspaceId) void loadServices(workspaceId);
  }, [showServices, workspaceId, loadServices]);

  /**
   * Opening the terminal opens a shell, exactly as it did when this was the terminal dock.
   *
   * The reason to press ⌃` is to type a command, and "no terminals open — click + to start one" is
   * a button press standing between the user and that. Keyed on the project rather than on the tab
   * count, so closing the last terminal leaves it closed instead of spawning its replacement on the
   * spot — and so StrictMode's double-invoked effects cannot open two.
   *
   * The terminal panel only: opening the services is not asking for a shell, and one opened then
   * would also pull the dock over to the terminals (`openNew` shows them) — away from the services
   * that were just asked for.
   */
  const autoOpened = useRef(new Set<string>());
  useEffect(() => {
    // Open, too: the dock stays mounted while closed, and a project switched to then is not a shell
    // asked for — `openNew` would open the dock to show it.
    if (!open || view !== "terminal" || !project) return;
    const due = workspaceProjects.filter((p) => !autoOpened.current.has(p.id));
    if (due.length === 0) return;
    for (const p of due) autoOpened.current.add(p.id);
    const target = project;
    const store = useTerminalStore.getState();
    const hasTabs = (id: string) => (useTerminalStore.getState().byProject[id]?.tabs.length ?? 0) > 0;
    void (async () => {
      // Every repository's terminals from the last session come back, since the list shows them all:
      // the others behind what is on screen, the active one last so it is what the dock ends on.
      for (const p of due) {
        if (p.id === target.id || hasTabs(p.id)) continue;
        await store.restore(p.id, p.local_path, { background: true }).catch(() => false);
      }
      if (!due.some((p) => p.id === target.id) || hasTabs(target.id)) return;
      const restored = await store.restore(target.id, target.local_path);
      // A fresh shell only when the workspace has none at all: with another repository's shells in
      // the list, switching here is not asking for a new one — "open one" in its section is.
      if (!restored && !workspaceProjects.some((p) => hasTabs(p.id))) await openNew(target.id, target.local_path);
    })().catch((e: unknown) => pushErrorToast(String(e)));
  }, [activeProjectId, view, open, workspaceProjects]);

  /**
   * A shell in a folder picked from the disk — the subfolder three levels down that `+` (the
   * repository's root) cannot reach without a `cd`. The picker opens at the repository; anywhere
   * is allowed, it is a shell, and it is filed under this repository like every terminal here.
   */
  const openInFolder = async () => {
    // Captured before the dialog: the repository on screen can change while it is open.
    const target = viewed;
    if (!target) return;
    const picked = await openDialog({ directory: true, multiple: false, defaultPath: target.local_path });
    if (typeof picked !== "string") return;
    await openNew(target.id, picked).catch((e: unknown) => pushErrorToast(String(e)));
  };

  const [renaming, setRenaming] = useState<{ projectId: string; id: string } | null>(null);
  const renamingId = renaming?.id ?? null;
  const [renameValue, setRenameValue] = useState("");
  /** A terminal row's right-click menu. */
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; tab: TerminalTab; projectId: string } | null>(null);
  /** A row being dragged to another place in its repository's section, and the gap it would land in. */
  const [rowDrag, setRowDrag] = useState<{ projectId: string; id: string; index: number } | null>(null);

  /** Opens beside the focused terminal, in the folder it is in — what VS Code's split does. */
  const splitFrom = (projectId: string, tab: TerminalTab, dir: "row" | "column") => {
    focusTab(projectId, tab.id);
    void openNew(projectId, tab.liveCwd || tab.cwd, { split: true, splitDir: dir, profileId: tab.profileId }).catch((e: unknown) =>
      pushErrorToast(String(e)),
    );
  };

  /**
   * Drag a row to reorder the list. Pointer events rather than HTML5 drag-and-drop, which the
   * webview's own file-drop handling takes over on Windows; the explorer drags its rows the same way.
   */
  const beginRowDrag = (event: React.PointerEvent<HTMLElement>, projectId: string, tab: TerminalTab) => {
    if (event.button !== 0 || renamingId) return;
    const from = { x: event.clientX, y: event.clientY };
    let started = false;
    let index = -1;
    // Within its own repository's section: a terminal belongs to the repository it was opened in.
    const indexAt = (y: number) => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>(`[data-cf-term-row="${CSS.escape(projectId)}"]`));
      const at = rows.findIndex((row) => {
        const rect = row.getBoundingClientRect();
        return y < rect.top + rect.height / 2;
      });
      return at < 0 ? rows.length : at;
    };
    const onMove = (ev: PointerEvent) => {
      if (!started && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < 5) return;
      started = true;
      index = indexAt(ev.clientY);
      setRowDrag({ projectId, id: tab.id, index });
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setRowDrag(null);
      if (!started) return;
      const tabs = useTerminalStore.getState().byProject[projectId]?.tabs ?? [];
      const current = tabs.findIndex((entry) => entry.id === tab.id);
      // The gap is counted with the dragged row still in the list; taking it out shifts the rest up.
      const target = index > current ? index - 1 : index;
      if (current >= 0 && target !== current) useTerminalStore.getState().reorder(projectId, tab.id, target);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  /** The dividers of the split on screen: drag one and the two panes beside it trade room. */
  const beginResize = (event: React.PointerEvent<HTMLElement>, index: number) => {
    const area = paneAreaRef.current;
    const group = visibleGroup;
    if (!area || !group || !viewedId) return;
    event.preventDefault();
    const projectId = viewedId;
    const rect = area.getBoundingClientRect();
    const column = group.dir === "column";
    const start = column ? event.clientY : event.clientX;
    const span = column ? rect.height : rect.width;
    const sizes = group.sizes;
    const onMove = (ev: PointerEvent) => {
      const delta = ((column ? ev.clientY : ev.clientX) - start) / Math.max(1, span);
      useTerminalStore.getState().setGroupSizes(projectId, group.id, resizeAt(sizes, index, delta));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = column ? "row-resize" : "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const rowMenuItems = (projectId: string, tab: TerminalTab): MenuItem[] => {
    const store = useTerminalStore.getState();
    const group = byProject[projectId]?.groups.find((g) => g.ids.includes(tab.id));
    const inSplit = (group?.ids.length ?? 0) > 1;
    const onScreen = visibleIds.includes(tab.id);
    // Joining the split on screen only makes sense inside the same repository.
    const sameRepo = projectId === viewedId;
    return [
      { label: t("terminal.rename"), icon: Pencil, onClick: () => startRename(projectId, tab) },
      { label: t("terminal.splitRight"), icon: SplitSquareHorizontal, separated: true, onClick: () => splitFrom(projectId, tab, "row") },
      { label: t("terminal.splitDown"), icon: SplitSquareVertical, onClick: () => splitFrom(projectId, tab, "column") },
      ...(inSplit ? [{ label: t("terminal.detach"), icon: SquareArrowUpLeft, onClick: () => store.detachTab(projectId, tab.id) }] : []),
      ...(sameRepo && !onScreen && visibleIds.length > 0
        ? [{ label: t("terminal.joinSplit"), icon: SquareArrowOutUpRight, onClick: () => store.joinActive(projectId, tab.id) }]
        : []),
      ...(inSplit && group
        ? [
            {
              label: group.broadcast ? t("terminal.broadcastOff") : t("terminal.broadcastOn"),
              icon: Radio,
              onClick: () => store.toggleBroadcast(projectId, group.id),
            },
          ]
        : []),
      {
        label: t("terminal.look"),
        icon: Palette,
        separated: true,
        onClick: () => {},
        children: [
          { label: t("terminal.colorNone"), swatch: "transparent", checked: !tab.color, onClick: () => store.setLook(projectId, tab.id, { color: undefined, icon: tab.icon }) },
          ...TERMINAL_COLORS.map((color) => ({
            label: t(color.label),
            swatch: color.css,
            checked: tab.color === color.id,
            onClick: () => store.setLook(projectId, tab.id, { color: color.id, icon: tab.icon }),
          })),
        ],
      },
      {
        label: t("terminal.icon"),
        icon: iconFor(tab.icon),
        onClick: () => {},
        children: TERMINAL_ICONS.map((entry) => ({
          label: t(entry.label),
          icon: entry.icon,
          onClick: () => store.setLook(projectId, tab.id, { color: tab.color, icon: entry.id === "terminal" ? undefined : entry.id }),
        })),
      },
      { label: t("terminal.restart"), icon: RotateCcw, separated: true, onClick: () => void store.restart(projectId, tab.id) },
      {
        label: t("terminal.close"),
        icon: X,
        danger: true,
        onClick: () =>
          void confirmCloseTerminal(tab.id).then((ok) => {
            if (ok) void closeTab(projectId, tab.id);
          }),
      },
    ];
  };

  const startRename = (projectId: string, tab: TerminalTab) => {
    setRenaming({ projectId, id: tab.id });
    setRenameValue(tab.title);
  };

  const commitRename = () => {
    const target = renaming;
    setRenaming(null);
    if (target) rename(target.projectId, target.id, renameValue);
  };

  // Every terminal ever opened stays mounted, hidden unless the terminals are the panel on screen and
  // it belongs to the repository on screen and to its current split — so switching project, or
  // looking at the services, never kills a shell or loses its scrollback.
  const allPanes = Object.entries(byProject).flatMap(([projectId, proj]) =>
    proj.tabs.map((tab) => ({
      projectId,
      tab,
      visible: open && view === "terminal" && projectId === viewedId && visibleIds.includes(tab.id),
    })),
  );

  const selectedService = selectedId ? (services.find((s) => s.id === selectedId) ?? null) : null;

  /** The terminal panel's two ways in: a shell in the repository on screen, or one of the other
   *  shells (and "in a folder…"). In the panel's title row in the main window, in the list's heading
   *  in a satellite — see the note at the top. Each section of the list has its own `+` too. */
  const terminalActions = (
    <>
      <HeaderButton
        onClick={() => viewed && void openNew(viewed.id, viewed.local_path)}
        disabled={!viewed}
        label={shortcutHint("terminal.new", t("terminal.new"))}
      >
        <Plus size={11} />
      </HeaderButton>
      <ProfileMenu
        disabled={!viewed}
        onPick={(profileId) => viewed && void openNew(viewed.id, viewed.local_path, { profileId })}
        onOpenInFolder={() => void openInFolder()}
      />
    </>
  );
  /** Names the repository whose shell is on screen — no longer always the active one. */
  const terminalsLabel = viewed ? t("terminal.forRepo", { name: viewed.name }) : t("terminal.title");
  /** What the title row calls the panel. A satellite keeps the one name it always had, with the
   *  list's heading below it naming the repository. */
  const panelTitle =
    view === "services" ? t("services.title") : showServices ? terminalsLabel : t("terminal.panelTitle");

  // ⌘N in the services half of the dock: a new service, as its (+) does. Only while it is on screen.
  useShortcutHandlers(
    { "services.new": () => setEditing({ service: null, groupId: null }) },
    { root: bodyRef, enabled: open && shown === "services" && !!workspaceId },
  );

  // What the header says about this workspace's services at a glance — the reason to look below.
  const here = services.map((service) => runtimeMap[service.id]).filter(Boolean);
  const runningHere = here.filter((r) => r!.alive).length;
  const failedHere = here.filter((r) => r!.status === "failed").length;
  const firstFailed = services.find((service) => runtimeMap[service.id]?.status === "failed")?.id ?? null;
  const busyHere = here.some((r) => ["waiting", "starting", "stopping", "restarting"].includes(r!.status));

  return (
    <div
      // The second sheet of the work column, under the view. It opens at its height with its
      // contents fading in — not by animating `height`, which relaid out the window every frame.
      // Maximized, it grows a hundred times faster than the view above, which keeps only its floor.
      style={maximized ? { flex: "100 1 0%" } : beside ? { width: sideWidth } : { height: Math.min(height, tallest) }}
      data-tour="terminal-dock"
      // Shrinkable, and `min-h-0` with it: at `shrink-0` a panel taller than the room left in the
      // column overflows under the status bar, which paints on top — taking the prompt with it.
      // Hidden rather than unmounted when closed — see `open`. Shown again, `cf-panel-in` replays.
      className={`cf-sheet cf-panel-in relative min-h-0 flex-col ${beside && !maximized ? "shrink-0" : ""} ${open ? "flex" : "hidden"}`}
    >
      {/* No handle while maximized: dragging a height the dock is not using would do nothing. */}
      {!maximized && beside && (
        // Over the sheet's left edge: beside the apps the panel is a column, and its seam is upright.
        <div className="absolute inset-y-0 left-0 z-10 flex">
          <ResizeHandle
            axis="x"
            value={sideWidth}
            min={MIN_SIDE_WIDTH}
            max={maxSide}
            invert
            onChange={(w) => setSize("terminalPanelWidth", w)}
            onCommit={(w) => commitSize("terminalPanelWidth", w)}
            seamless
          />
        </div>
      )}
      {!maximized && !beside && (
        <ResizeHandle
          axis="y"
          value={Math.min(height, tallest)}
          min={MIN_HEIGHT}
          max={Math.min(MAX_HEIGHT, tallest)}
          invert
          onChange={(h) => setSize("terminalPanelHeight", h)}
          onCommit={(h) => commitSize("terminalPanelHeight", h)}
          seamless
        />
      )}

      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--cf-border)] px-2">
        {/* The panel on screen and what it covers — the one heading it has. The list below does not
            repeat it: "Servicios" twice, one line apart, was the complaint that once named the
            combined panel after neither half. */}
        {view === "services" ? (
          <CirclePlay size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        ) : (
          <TerminalSquare size={13} className="shrink-0 text-[var(--cf-text-muted)]" />
        )}
        {/* The name gives way last: capped rather than shrinkable, so a narrow dock cuts the summary
            beside it before it cuts "Servicios" — and a long repository name still ends in "…". */}
        <span className="mr-2 max-w-[60%] shrink-0 truncate text-[11px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
          {panelTitle}
        </span>

        {view === "services" && services.length > 0 && (runningHere > 0 || failedHere > 0) && (
          <span className="flex min-w-0 items-center gap-2.5 overflow-hidden whitespace-nowrap text-[11px] text-[var(--cf-text-muted)]">
            {runningHere > 0 && (
              <span className="flex items-center gap-1">
                <span
                  aria-hidden
                  className={`h-1.5 w-1.5 rounded-full ${busyHere ? "animate-pulse" : ""}`}
                  style={{ background: busyHere ? STATUS_TONE.starting : STATUS_TONE.ready }}
                />
                {runningHere === 1
                  ? t("services.summaryRunningOne")
                  : t("services.summaryRunning", { count: runningHere })}
              </span>
            )}
            {/* A way to the problem, not only a count of it: the console of the first one that
                failed is where "why" is answered. */}
            {firstFailed && (
              <button
                onClick={() => setSelectedId(firstFailed)}
                title={t("services.summaryFailedHint")}
                className="flex items-center gap-1 rounded px-1 text-[var(--cf-danger)] hover:bg-[color-mix(in_srgb,var(--cf-danger)_12%,transparent)]"
              >
                <span aria-hidden className="h-1.5 w-1.5 rounded-full" style={{ background: STATUS_TONE.failed }} />
                {t("services.summaryFailed", { count: failedHere })}
              </button>
            )}
          </span>
        )}

        <div className="flex-1" />

        {view === "terminal" && visibleGroup?.broadcast && viewedId && (
          <button
            onClick={() => useTerminalStore.getState().toggleBroadcast(viewedId, visibleGroup.id)}
            title={t("terminal.broadcastOff")}
            className="mr-1 flex items-center gap-1 rounded px-1.5 text-[11px] text-[var(--cf-warning)] hover:bg-[var(--cf-hover)]"
          >
            <Radio size={11} />
            {t("terminal.broadcasting")}
          </button>
        )}

        {showServices && view === "terminal" && terminalActions}

        {/* A ×, not the ⌄ it used to be: right after the shell menu's own ⌄ the two read as the same
            control twice (user report, 2026-10-01). × is how the assistant's header closes its
            panel too, and what VS Code's "Hide Panel" draws. */}
        <button
          onClick={toggleMaximized}
          title={maximized ? t("terminal.restoreDock") : t("terminal.maximizeDock")}
          aria-label={maximized ? t("terminal.restoreDock") : t("terminal.maximizeDock")}
          aria-pressed={maximized}
          className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
        >
          {maximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
        </button>
        <button
          onClick={hidePanel}
          title={t("terminal.hide")}
          className="ml-1 flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
        >
          <X size={13} />
        </button>
      </div>

      {/* Fades when the dock changes between Terminal, Services and Containers — see `useSwapFade`. */}
      {/* The services' keys (`services.*`) live here while the services are what the dock shows.
          Focusable as a whole, so a click on the console's chrome keeps the keys in this scope
          rather than dropping the focus to the page. */}
      <div
        ref={bodyRef}
        data-shortcut-scope={shown === "services" ? "services" : undefined}
        tabIndex={shown === "services" ? -1 : undefined}
        className="flex min-h-0 flex-1 outline-none"
      >
        {ready ? (
          <>
        {/* The list. Vertical rather than the strip of tabs this panel used to have, because a
            service needs a status dot, a port and a group above it — none of which fit on a tab. */}
        <div
          className="flex min-h-0 shrink-0 flex-col border-r border-[var(--cf-border)]"
          style={{ width: listWidth }}
        >
          {shown === "services" ? (
            <>
              {/* Detect, new group, new service: small, at the top of the column they act on — not in
                  the panel's title row, where they sat over the console and read as its controls.
                  Always, an empty list included: it is the empty state too (the two big worded
                  buttons it replaced were taken out at the user's ask, 2026-10-01). */}
              <div className="flex shrink-0 items-center justify-end gap-0.5 px-1.5 pt-1">
                <ServiceActions
                  size="sm"
                  onNew={(groupId) => setEditing({ service: null, groupId })}
                  onImport={() => setImporting(true)}
                />
              </div>
              {/* The services on top, scrolling on their own; the row into the machine's listening
                  ports pinned under them, at the foot of the column, whatever the list's length. */}
              {/* No bar: in a column this narrow it read as a stray line beside the rows (user, 2026-12-16).
                  The wheel and the trackpad still scroll it. */}
              <div className="cf-no-scrollbar min-h-0 flex-1 overflow-y-auto">
                <ServiceList
                  heading={false}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                  onEdit={(service) => setEditing({ service, groupId: service.group_id })}
                  onNew={(groupId) => setEditing({ service: null, groupId })}
                  onImport={() => setImporting(true)}
                />
                {/* The API client's collection mocks, under the services they are started with. */}
                <MockServiceRows />
              </div>
              <div className="flex shrink-0 flex-col border-t border-[var(--cf-border)]">
                <PortsRow selected={selection?.kind === "ports"} onSelect={() => setSelection({ kind: "ports" })} />
              </div>
            </>
          ) : (
            <div className={`cf-no-scrollbar min-h-0 flex-1 overflow-y-auto ${showServices ? "pt-1" : ""}`}>
              {!showServices && <SectionHeader icon={TerminalSquare} label={terminalsLabel} actions={terminalActions} />}
              {!project && (
                <p className="px-2.5 py-2 text-[11px] text-[var(--cf-text-muted)]">
                  {t("terminal.noProject")}
                </p>
              )}
              {/* One section per repository of the workspace with terminals — see the note at the top. */}
              {sections.map((section) => {
                const tabs = byProject[section.id]?.tabs ?? [];
                const isActive = section.id === activeProjectId;
                const onScreen = section.id === viewedId;
                return (
                  <div key={section.id} className="pb-1">
                    <div className="group/sec flex items-center gap-1.5 px-2 py-[2px] text-[11px] text-[var(--cf-text-muted)]">
                      <FolderGit2 size={11} className={`shrink-0 ${onScreen ? "text-[var(--cf-accent)]" : "opacity-60"}`} />
                      <span
                        className={`min-w-0 flex-1 truncate ${isActive ? "font-medium text-[var(--cf-text)]" : ""}`}
                        title={section.local_path}
                      >
                        {section.name}
                      </span>
                      {tabs.length > 0 && <span className="shrink-0 tabular-nums opacity-60">{tabs.length}</span>}
                      <span className="flex shrink-0 opacity-0 focus-within:opacity-100 group-hover/sec:opacity-100">
                        <RowButton
                          onClick={() =>
                            void openNew(section.id, section.local_path).catch((e: unknown) => pushErrorToast(String(e)))
                          }
                          label={t("terminal.newIn", { name: section.name })}
                        >
                          <Plus size={10} />
                        </RowButton>
                      </span>
                    </div>
                    {/* Said in the list, not only in the pane: a list with nothing in it reads as one
                        still loading. */}
                    {tabs.length === 0 && (
                      <button
                        onClick={() =>
                          void openNew(section.id, section.local_path).catch((e: unknown) => pushErrorToast(String(e)))
                        }
                        className={`${showServices ? "ml-4" : "ml-6"} py-0.5 text-left text-[11px] text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]`}
                      >
                        {t("terminal.noneOpen")}
                      </button>
                    )}
                    {tabs.map((tab, index) => {
                      const dragHere = rowDrag !== null && rowDrag.projectId === section.id;
                      const inSplit = onScreen && visibleIds.includes(tab.id);
                      return (
                        <TerminalRow
                          key={tab.id}
                          projectId={section.id}
                          tab={tab}
                          where={whereOf(section.local_path, tab.liveCwd || tab.cwd)}
                          inSplit={inSplit}
                          selected={inSplit}
                          dropBefore={dragHere && rowDrag.id !== tab.id && rowDrag.index === index}
                          dropAfter={dragHere && index === tabs.length - 1 && rowDrag.index > index}
                          dragging={rowDrag?.id === tab.id}
                          last={index === tabs.length - 1}
                          onDragStart={(event) => beginRowDrag(event, section.id, tab)}
                          onMenu={(event) => {
                            event.preventDefault();
                            setRowMenu({ x: event.clientX, y: event.clientY, tab, projectId: section.id });
                          }}
                          renaming={renamingId === tab.id}
                          renameValue={renameValue}
                          onRenameChange={setRenameValue}
                          onRenameStart={() => startRename(section.id, tab)}
                          onRenameCommit={commitRename}
                          onRenameCancel={() => setRenaming(null)}
                          onSelect={() => focusTab(section.id, tab.id)}
                          onSplit={() => splitFrom(section.id, tab, "row")}
                          onClose={() =>
                            void confirmCloseTerminal(tab.id).then((ok) => {
                              if (ok) void closeTab(section.id, tab.id);
                            })
                          }
                        />
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <ResizeHandle
          axis="x"
          value={listWidth}
          min={160}
          max={400}
          onChange={(w) => setSize(listKeyName, w)}
          onCommit={(w) => commitSize(listKeyName, w)}
        />

        {/* The pane area. Every terminal stays mounted here whichever panel is up; with the
            services on screen, a service's console or the ports mount on top of them. */}
        <div
          ref={paneAreaRef}
          className={`relative flex min-h-0 min-w-0 flex-1 ${view === "terminal" && visibleGroup?.dir === "column" ? "flex-col" : ""}`}
        >
          {shown === "services" ? (
            selection?.kind === "ports" ? (
              <PortsPanel onOpenService={setSelectedId} onClose={() => setSelection(null)} />
            ) : selectedService ? (
              <ServiceConsole
                key={selectedService.id}
                service={selectedService}
                onEdit={() => setEditing({ service: selectedService, groupId: selectedService.group_id })}
              />
            ) : services.length > 0 ? (
              <EmptyState icon={CirclePlay} title={t("services.pickOne")} />
            ) : null
          ) : !project ? (
            <div className="absolute inset-0">
              <EmptyState icon={TerminalSquare} title={t("terminal.noProject")} />
            </div>
          ) : workspaceTabCount === 0 ? (
            <div className="absolute inset-0">
              <EmptyState icon={TerminalSquare} title={t("terminal.emptyHint")} />
            </div>
          ) : null}
          {allPanes.map(({ projectId, tab, visible }) => {
            const at = visibleIds.indexOf(tab.id);
            const last = at === visibleIds.length - 1;
            const column = visibleGroup?.dir === "column";
            const color = colorCss(tab.color);
            return (
              <div
                key={tab.id}
                // The split's shares, as flex-grow over a zero basis — the dividers below move them.
                style={visible ? { flex: `${visibleGroup?.sizes[at] ?? 1} 1 0%` } : undefined}
                className={
                  visible
                    ? `relative flex min-h-0 min-w-0 flex-col ${last ? "" : column ? "border-b border-[var(--cf-border)]" : "border-r border-[var(--cf-border)]"} ${
                        visibleGroup?.broadcast ? "ring-1 ring-inset ring-[var(--cf-warning)]" : ""
                      }`
                    : "hidden"
                }
              >
                {/* A tab's colour, as a hairline across the top of its pane — enough to tell the red
                    one from the others at a glance without tinting what the shell prints. */}
                {color && <div aria-hidden className="h-[2px] shrink-0" style={{ background: color }} />}
                {/* The pane's own project, not the selected one: every project's terminals are
                    mounted here at once, and closing one from its menu has to reach the store under
                    the id it actually belongs to. */}
                <div className="min-h-0 flex-1">
                  <DockPane projectId={projectId} tabId={tab.id} visible={visible} title={tab.title} cwd={tab.cwd} replay={tab.replay} />
                </div>
              </div>
            );
          })}
          {/* The split's dividers, over the borders between its panes. */}
          {view === "terminal" &&
            visibleGroup &&
            visibleGroup.ids.length > 1 &&
            visibleGroup.sizes.slice(0, -1).map((_, index) => {
              const at = visibleGroup.sizes.slice(0, index + 1).reduce((sum, size) => sum + size, 0) * 100;
              const column = visibleGroup.dir === "column";
              return (
                <div
                  key={index}
                  onPointerDown={(event) => beginResize(event, index)}
                  className={`absolute z-10 ${column ? "left-0 right-0 h-1.5 -translate-y-1/2 cursor-row-resize" : "top-0 bottom-0 w-1.5 -translate-x-1/2 cursor-col-resize"} hover:bg-[color-mix(in_srgb,var(--cf-accent)_40%,transparent)]`}
                  style={column ? { top: `${at}%` } : { left: `${at}%` }}
                />
              );
            })}
        </div>
          </>
        ) : (
          <DockBodySkeleton listWidth={listWidth} />
        )}
      </div>

      {rowMenu && (
        <ContextMenu x={rowMenu.x} y={rowMenu.y} items={rowMenuItems(rowMenu.projectId, rowMenu.tab)} onClose={() => setRowMenu(null)} />
      )}

      {editing && workspaceId && (
        <ServiceEditor
          workspaceId={workspaceId}
          service={editing.service}
          initialGroupId={editing.groupId}
          onClose={() => setEditing(null)}
          onSaved={(saved) => setSelectedId(saved.id)}
        />
      )}
      {importing && workspaceId && (
        <ServiceImportModal
          workspaceId={workspaceId}
          onClose={() => setImporting(false)}
          onImported={(first) => first && setSelectedId(first.id)}
        />
      )}
    </div>
  );
}

/** Where a shell stands, as its row says it: nothing at the repository's root, where `+` opens every
 *  one of them; the path below it otherwise; the folder's own name when it is outside. */
function whereOf(root: string, cwd: string): string {
  const rel = relativeInside(root, cwd);
  return rel === null ? folderName(cwd) : rel;
}

/** One ad-hoc shell in the list. Everything the old tab strip's tab could do, in a row. */
function TerminalRow({
  projectId,
  tab,
  where,
  inSplit,
  selected,
  dropBefore,
  dropAfter,
  dragging,
  last,
  onDragStart,
  onMenu,
  renaming,
  renameValue,
  onRenameChange,
  onRenameStart,
  onRenameCommit,
  onRenameCancel,
  onSelect,
  onSplit,
  onClose,
}: {
  /** The repository the row's section is — what a drag reorders within. */
  projectId: string;
  tab: TerminalTab;
  /** The folder the shell was opened in, when it is not the repository's root — three shells all
   *  called `zsh` are told apart by where they stand. See `whereOf`. */
  where: string;
  /** Part of the split currently on screen — drawn on every member, not just the focused one, so a
   *  split reads as the pair it is. */
  inSplit: boolean;
  selected: boolean;
  /** A row being dragged would land above this one (or, on the last row, below it). */
  dropBefore: boolean;
  dropAfter: boolean;
  dragging: boolean;
  /** The section's last terminal: its tree line ends here (`└`) instead of running on (`├`). */
  last: boolean;
  onDragStart: (event: React.PointerEvent<HTMLElement>) => void;
  onMenu: (event: React.MouseEvent<HTMLElement>) => void;
  renaming: boolean;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameStart: () => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
  onSelect: () => void;
  onSplit: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const TabIcon = iconFor(tab.icon);
  const color = colorCss(tab.color);

  return (
    // The whole row selects, not just its text: the row is as tall as its action buttons and padded
    // on every side, and a click on that margin used to land on nothing. The button inside stays for
    // the keyboard — its click bubbles here — and the action buttons and the rename field stop theirs.
    <div
      data-cf-term-row={projectId}
      onClick={() => !renaming && onSelect()}
      onDoubleClick={() => !renaming && onRenameStart()}
      onPointerDown={(event) => !renaming && onDragStart(event)}
      onContextMenu={onMenu}
      className={`group/row relative flex cursor-pointer items-center gap-1.5 px-2 py-[3px] pl-6 text-[12px] ${
        selected
          ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
          : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]"
      } ${dragging ? "opacity-50" : ""}`}
    >
      {/* Under the section's folder icon (8px padding + half an 11px icon). */}
      <TreeGuide x={13} last={last} bleed={2} />
      {(dropBefore || dropAfter) && (
        <span
          aria-hidden
          className={`pointer-events-none absolute left-2 right-2 h-0.5 rounded bg-[var(--cf-accent)] ${dropBefore ? "top-0" : "bottom-0"}`}
        />
      )}
      {renaming ? (
        <input
          autoFocus
          value={renameValue}
          onChange={(e) => onRenameChange(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          onBlur={onRenameCommit}
          onKeyDown={(e) => {
            if (e.key === "Enter") onRenameCommit();
            else if (e.key === "Escape") onRenameCancel();
          }}
          className="min-w-0 flex-1 rounded-sm border border-[var(--cf-accent)] bg-transparent px-1 text-[12px] text-[var(--cf-text)] outline-none"
        />
      ) : (
        <>
          <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <TabIcon
              size={10}
              className={`shrink-0 ${color ? "" : inSplit ? "text-[var(--cf-accent)]" : "opacity-60"}`}
              style={color ? { color } : undefined}
            />
            <span className="min-w-0 flex-1 truncate" title={where ? `${tab.title} — ${tab.cwd}` : tab.title}>
              {tab.title}
              {where && <span className="ml-1.5 font-mono text-[11px] opacity-70">{where}</span>}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 focus-within:opacity-100 group-hover/row:opacity-100">
            <RowButton onClick={onSplit} label={t("terminal.split")}>
              <SplitSquareHorizontal size={10} />
            </RowButton>
            <RowButton onClick={onRenameStart} label={t("terminal.rename")}>
              <Pencil size={10} />
            </RowButton>
            <RowButton onClick={onClose} label={t("terminal.close")} danger>
              <X size={10} />
            </RowButton>
          </div>
        </>
      )}
    </div>
  );
}

function RowButton({
  onClick,
  label,
  danger,
  children,
}: {
  onClick: () => void;
  label: string;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onPointerDown={(e) => e.stopPropagation()}
      title={label}
      aria-label={label}
      className={`inline-flex h-[22px] w-[22px] items-center justify-center rounded-md hover:bg-[var(--cf-hover)] ${
        danger ? "hover:text-[var(--cf-danger)]" : "hover:text-[var(--cf-text)]"
      }`}
    >
      {children}
    </button>
  );
}
