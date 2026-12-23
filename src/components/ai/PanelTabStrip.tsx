import { splitFits, togglePanelMax, useMaxPanelWidth, usePanelAtMax } from "./panelSize";
import { ContextMenu } from "../common/ContextMenu";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Columns2,
  CornerDownRight,
  FolderGit2,
  Clock,
  GitPullRequest,
  Inbox,
  Link2,
  Loader2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Pin,
  Plus,
  RotateCcw,
  ShieldCheck,
  X,
  Layers,
  type LucideIcon,
} from "lucide-react";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { ActiveMarker } from "../common/ActivePill";
import { Kbd, buttonClass, iconButtonClass } from "../common/Button";
import { popoverClass } from "../common/recipes";
import { Tooltip } from "../common/Tooltip";
import { jobPrUrl } from "../../lib/activityEntries";
import { workspaceActivityKey } from "../../lib/prTarget";
import { openAnalysis, openNewChat, openWorkspaceChat, useChangesToAnalyze } from "../../lib/aiPanelNav";
import { useWorkspaceChatStore } from "../../state/workspaceChatStore";
import { useRepoQueueStore } from "../../lib/repoQueue";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { menuRowClass, useDismiss, useElementWidth } from "./docParts";
import { EMPTY_JOBS, useJobsStore } from "../../state/jobsStore";
import { useChatStore } from "../../state/chatStore";
import { useChatHistoryStore } from "../../state/activityStore";
import { usePrStore } from "../../state/prStore";
import { usePrWatchStore, EMPTY_TRACKED, needKey } from "../../state/prWatchStore";
import { INBOX_KEY, NO_WORKSPACE, useAiPanelStore, type PanelTab } from "../../state/aiPanelStore";
import { EMPTY_LINKS, nestByLineage, parentMap, useChatLineageStore } from "../../state/chatLineageStore";
import type { ChatLink } from "../../lib/tauri/chatLineage";
import { chatTabBusy, chatTabDetachable, openChatIsland } from "../../lib/chatIslands";
import { TEAR_THRESHOLD_PX, outsideViewport } from "../../lib/chatIslandSync";
import { pushErrorToast } from "../../state/toastStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";
import { useChatMarksStore } from "../../state/chatMarksStore";
import type { Project, PullRequestSummary } from "../../types/domain";

const EMPTY_PRS: PullRequestSummary[] = [];
const EMPTY_PROJECTS: Project[] = [];

/**
 * The top of the assistant: the Inbox, one tab per open thing, and the three controls that act on
 * the panel itself (open something new, wide mode, close).
 *
 * A tab says what it is (its kind's icon), where it is at (the orb while a model works on it — and
 * only there — a clock while it waits for its repository, a dot when a result landed that you have
 * not looked at, a ring when that result is a failure) and — when it belongs to another repository
 * of the workspace — which one. Tabs other than the one on screen shrink to that icon once the
 * strip would overflow; the name is in the tooltip.
 *
 * "Would overflow" is measured, not counted: wide mode is half the window, so no tab count holds
 * for every screen, and a count let the last tab end up cut in half at the strip's edge.
 */
export function PanelTabStrip({
  workspaceId,
  tabs,
  activeKey,
  onOpenCheckpoints,
}: {
  workspaceId: string;
  tabs: PanelTab[];
  activeKey: string;
  onOpenCheckpoints: (() => void) | null;
}) {
  const t = useT();
  const chord = useShortcutChord();
  // What the panel *is*, not which mode was last clicked: dragged to the edge (or squeezed there by
  // a smaller window) it is maximized, and the button offers to restore it.
  const wide = usePanelAtMax();
  const closePanel = useUiStore((s) => s.toggleAiPanel);
  const stripRef = useRef<HTMLDivElement>(null);
  const stripWidth = useElementWidth(stripRef);
  const [compact, setCompact] = useState(false);
  const holds = `${activeKey}|${tabs.map((tab) => tab.key).join(",")}`;
  /** The active tab's marker slides between this strip's tabs by `layoutId`, so the id is this
   *  strip's own: a second strip on screen sharing it would send the bar flying from one to the
   *  other. */
  const instance = useId();
  // A subchat's tab follows its parent's, marked as one (`chatLineageStore`).
  const links = useChatLineageStore((s) => s.byWorkspace[workspaceId] ?? EMPTY_LINKS);
  const nested = useMemo(() => nestTabs(tabs, links), [tabs, links]);
  const markId = `cf-assistant-tab-mark-${instance}`;

  // Names first, icons only if the names do not fit. Both passes land before the browser paints, so
  // neither is ever seen. `namesNeed` is how wide the names were when they did not fit: the strip
  // goes back to names when it grows to that, not on every width it passes through. Resetting on any
  // change meant two renders and two forced layouts per frame while the panel was dragged narrower
  // — names, measure, icons, again — which is a good part of why the drag lagged (user report,
  // 2026-11-18).
  const namesNeed = useRef(0);
  useLayoutEffect(() => {
    namesNeed.current = 0;
    setCompact(false);
  }, [holds]);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (compact && strip && strip.clientWidth >= namesNeed.current) setCompact(false);
  }, [compact, stripWidth]);
  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip || compact) return;
    const overflows = () => strip.scrollWidth > strip.clientWidth + 1;
    const toIcons = () => {
      namesNeed.current = strip.scrollWidth;
      setCompact(true);
    };
    if (overflows()) {
      toIcons();
      return;
    }
    // A name can also grow on its own — a conversation's title arriving from disk. The tabs
    // themselves, not the strip's children: each sits inside its tooltip's `display: contents`
    // wrapper, which has no box to observe.
    const observer = new ResizeObserver(() => {
      if (overflows()) toIcons();
    });
    for (const tab of Array.from(strip.querySelectorAll('[role="tab"]'))) observer.observe(tab);
    return () => observer.disconnect();
  }, [compact, holds, stripWidth]);

  // Keep the tab on screen in view when the strip scrolls — without moving anything but the strip.
  useEffect(() => {
    const strip = stripRef.current;
    const tab = strip?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!strip || !tab) return;
    if (tab.offsetLeft < strip.scrollLeft) strip.scrollLeft = tab.offsetLeft - 4;
    else if (tab.offsetLeft + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = tab.offsetLeft + tab.offsetWidth - strip.clientWidth + 4;
    }
  }, [activeKey, tabs.length]);

  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--cf-border)] px-1.5">
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t("assistant.tabs")}
        className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <InboxTab workspaceId={workspaceId} active={activeKey === INBOX_KEY} compact={compact && activeKey !== INBOX_KEY} markId={markId} />
        {nested.map(({ item: tab, depth }) => (
          <TabButton
            key={tab.key}
            tab={tab}
            workspaceId={workspaceId}
            active={tab.key === activeKey}
            compact={compact && tab.key !== activeKey}
            markId={markId}
            depth={depth}
          />
        ))}
      </div>
      <BesideButton workspaceId={workspaceId} tabs={tabs} activeKey={activeKey} />
      <NewMenu workspaceId={workspaceId} onOpenCheckpoints={onOpenCheckpoints} />
      <HeaderButton
        icon={wide ? Minimize2 : Maximize2}
        label={wide ? t("assistant.narrow") : t("assistant.wide")}
        onClick={togglePanelMax}
      />
      <HeaderButton icon={X} label={t("assistant.closePanel")} onClick={closePanel} chord={chord("panel.ai")} />
    </div>
  );
}

/** Two tabs at once: the one used before this one opens beside it, where the panel can be wide enough. */
function BesideButton({ workspaceId, tabs, activeKey }: { workspaceId: string; tabs: PanelTab[]; activeKey: string }) {
  const t = useT();
  const fits = splitFits(useMaxPanelWidth());
  const beside = useAiPanelStore((s) => s.besideByWorkspace[workspaceId]);
  const setBeside = useAiPanelStore((s) => s.setBeside);
  const on = beside !== undefined && beside !== activeKey && tabs.some((tab) => tab.key === beside);
  if (!fits || (!on && !tabs.some((tab) => tab.key !== activeKey))) return null;
  const toggle = () => {
    if (on) return setBeside(null, workspaceId);
    const { lastUsed } = useAiPanelStore.getState();
    const next = tabs.filter((tab) => tab.key !== activeKey).sort((a, b) => (lastUsed[b.key] ?? 0) - (lastUsed[a.key] ?? 0))[0];
    if (next) setBeside(next.key, workspaceId);
  };
  return <HeaderButton icon={Columns2} label={t(on ? "aiPanel.closeBeside" : "aiPanel.openBeside")} onClick={toggle} active={on} />;
}

/** The name over the tab shown beside the active one, and its way out. */
export function BesideHeader({ tab, workspaceId }: { tab: PanelTab; workspaceId: string }) {
  const t = useT();
  const title = useTabTitle(tab);
  return (
    <div className="absolute left-1/2 right-0 top-0 flex h-8 items-center gap-1 border-b border-l border-[var(--cf-border)] pl-3 pr-1.5">
      <span title={title} className="min-w-0 flex-1 truncate text-[12px] font-medium text-[var(--cf-text)]">
        {title}
      </span>
      <HeaderButton icon={X} label={t("aiPanel.closeBeside")} onClick={() => useAiPanelStore.getState().setBeside(null, workspaceId)} />
    </div>
  );
}

/** One of the three controls that act on the panel itself. Tooltips open downward: above the strip
 *  is the window's title row. */
function HeaderButton({
  icon: Icon,
  label,
  onClick,
  chord,
  active = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  active?: boolean;
  /** The key combination that does the same, shown as a key cap in the tooltip. */
  chord?: string | null;
}) {
  return (
    <Tooltip label={label} side="bottom" trailing={chord ? <Kbd>{chord}</Kbd> : undefined}>
      <button onClick={onClick} aria-label={label} className={iconButtonClass({ size: "sm", active })}>
        <Icon size={15} />
      </button>
    </Tooltip>
  );
}

/** How many things wait on the user in this workspace: pending decisions plus unread results. */
function useNeedsCount(workspaceId: string): number {
  const tracked = usePrWatchStore((s) => s.byWorkspace[workspaceId] ?? EMPTY_TRACKED);
  const unread = useAiPanelStore((s) => s.unread);
  return useMemo(() => {
    const keys = new Set(Object.entries(unread).filter(([, m]) => m.workspaceId === workspaceId).map(([key]) => key));
    for (const pr of tracked) {
      const key = needKey(pr);
      if (key) keys.add(key);
    }
    return keys.size;
  }, [tracked, unread, workspaceId]);
}

function InboxTab({ workspaceId, active, compact, markId }: { workspaceId: string; active: boolean; compact: boolean; markId: string }) {
  const t = useT();
  const count = useNeedsCount(workspaceId);
  const focus = useAiPanelStore((s) => s.focus);
  const loadWatch = usePrWatchStore((s) => s.load);
  useEffect(() => {
    void loadWatch(workspaceId);
  }, [workspaceId, loadWatch]);
  return (
    <TabShell
      active={active}
      markId={markId}
      title={t("assistant.inbox")}
      onSelect={() => focus(INBOX_KEY, workspaceId)}
      icon={<Inbox size={14} className="shrink-0" />}
      label={compact ? null : t("assistant.inbox")}
      trailing={
        count > 0 ? (
          <span className="flex h-[17px] min-w-[17px] items-center justify-center rounded-[5px] bg-[var(--cf-accent-soft)] px-[5px] text-[11px] font-semibold tabular-nums text-[var(--cf-accent)] shadow-[inset_0_0_0_1px_var(--cf-accent-line)]">
            {count}
          </span>
        ) : null
      }
    />
  );
}

function TabShell({
  active,
  markId,
  title,
  onSelect,
  onClose,
  icon,
  label,
  dot,
  trailing,
  onPointerDown,
  tearing,
  beside = false,
  onContextMenu,
}: {
  active: boolean;
  /** The strip's `layoutId` for the active tab's marker — see `PanelTabStrip`. */
  markId: string;
  title: string;
  onSelect: () => void;
  onClose?: () => void;
  icon: ReactNode;
  label: string | null;
  dot?: "unread" | "error" | null;
  trailing?: ReactNode;
  /** A chat tab's tear-out gesture — see `useTearOut`. */
  onPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  /** Being dragged, and past the window's edge: letting go opens the island. */
  tearing?: "drag" | "out" | null;
  /** Shown beside the active one. */
  beside?: boolean;
  onContextMenu?: (e: ReactMouseEvent) => void;
}) {
  const t = useT();
  return (
    <Tooltip label={title} side="bottom">
      <div
        role="tab"
        tabIndex={0}
        aria-selected={active}
        aria-label={title}
        onClick={onSelect}
        onPointerDown={onPointerDown}
        onContextMenu={onContextMenu}
        onAuxClick={(e: ReactMouseEvent) => {
          // Middle click closes, the way it does in every tabbed thing.
          if (e.button === 1 && onClose) {
            e.preventDefault();
            onClose();
          }
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          } else if ((e.key === "Delete" || e.key === "Backspace") && onClose) {
            e.preventDefault();
            onClose();
          }
        }}
        className={`group relative flex h-[30px] max-w-[190px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors duration-100 ${
          tearing === "out" ? "opacity-50 outline-dashed outline-1 outline-[var(--cf-accent)]" : tearing === "drag" ? "opacity-70" : ""
        } ${
          active
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
            : beside
              ? "bg-[var(--cf-hover)] text-[var(--cf-text)]"
              : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        {/* The fill, and a short bar in the accent at the tab's start — the mark the window's view
            tabs wear beside their pill (user ask, 2026-10-01). The Inbox wears it too when it is
            the tab on screen. */}
        {active && <ActiveMarker layoutId={markId} color="var(--cf-accent-fill)" className="left-0 inset-y-1.5" />}
        <span className="relative flex shrink-0 items-center">
          {icon}
          {/* Told apart by shape, not by colour — a rose accent and the danger red are one colour
              to most eyes: a filled dot for a result nobody has looked at, a ring for a failure. */}
          {dot === "unread" && (
            <span
              role="img"
              aria-label={t("assistant.unread")}
              className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-[var(--cf-accent-fill)] ring-2 ring-[var(--cf-surface)]"
            />
          )}
          {dot === "error" && (
            <span
              role="img"
              aria-label={t("assistant.failed")}
              className="absolute -right-[5px] -top-[5px] h-[9px] w-[9px] rounded-full border-[1.5px] border-[var(--cf-danger)] bg-[var(--cf-surface)]"
            />
          )}
        </span>
        {label && <span className="min-w-0 truncate">{label}</span>}
        {trailing}
        {onClose && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title={t("assistant.closeTab")}
            aria-label={t("assistant.closeTab")}
            className={`-mr-1.5 h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-press)] hover:text-[var(--cf-text)] ${
              active ? "flex" : "hidden group-hover:flex"
            }`}
          >
            <X size={13} />
          </button>
        )}
      </div>
    </Tooltip>
  );
}

/** The strip's order: each subchat's tab right after its parent's (and its parent's earlier
 *  subchats), everything else as it was opened. Pure. */
export function nestTabs(tabs: readonly PanelTab[], links: readonly ChatLink[]) {
  const parents = parentMap(links);
  return nestByLineage(tabs, (tab) => (tab.kind === "chat" || tab.kind === "wsChat" ? tab.conversationId : tab.key), parents);
}

const NO_PINS: Record<string, number> = {};

function TabButton({
  tab,
  workspaceId,
  active,
  compact,
  markId,
  depth = 0,
}: {
  tab: PanelTab;
  workspaceId: string;
  active: boolean;
  compact: boolean;
  markId: string;
  /** How far under another conversation's tab this one hangs — a subchat's is marked. */
  depth?: number;
}) {
  const t = useT();
  const focus = useAiPanelStore((s) => s.focus);
  const close = useAiPanelStore((s) => s.close);
  const mark = useAiPanelStore((s) => s.unread[tab.key] ?? null);
  const activeProjectId = useWorkspaceStore((s) => s.activeProjectId);
  const projectId = tab.kind === "prLink" || tab.kind === "wsChat" ? null : tab.projectId;
  const projectName = useWorkspaceStore((s) =>
    projectId ? (Object.values(s.projectsByWorkspace).flat().find((p) => p.id === projectId)?.name ?? "") : "",
  );
  const status = useTabStatus(tab);
  // A pinned chat's tab says so: it is the one the tab limit never closes.
  const pinned = useChatMarksStore((s) =>
    tab.kind === "chat" || tab.kind === "wsChat" ? tab.conversationId in (s.byWorkspace[workspaceId]?.pinned ?? NO_PINS) : false,
  );

  const base = useTabTitle(tab);
  // Another repository's tab says which one, since the panel no longer follows the repository.
  const foreign = projectId !== null && projectId !== activeProjectId && projectName;
  const title = foreign ? `${projectName} · ${base}` : base;
  const Icon: LucideIcon =
    tab.kind === "chat"
      ? MessageSquare
      : tab.kind === "wsChat"
        ? Layers
        : tab.kind === "pr"
          ? GitPullRequest
          : tab.kind === "prLink"
            ? Link2
            : ShieldCheck;
  // The orb is the tab's icon while a model works on what it shows — the one tab that carries it.
  const glyph =
    status === "running" ? (
      <ThinkingOrb size="sm" seat="perch" />
    ) : status === "queued" ? (
      <Clock size={14} className="shrink-0 text-[var(--cf-warning)]" />
    ) : (
      <Icon size={14} className="shrink-0" />
    );
  const icon =
    depth > 0 ? (
      <span className="flex items-center gap-0.5" aria-label={t("assistant.subchat")}>
        <CornerDownRight size={11} className="shrink-0 text-[var(--cf-text-faint)]" />
        {glyph}
      </span>
    ) : (
      glyph
    );
  const short = tab.kind === "pr" ? `#${tab.prId}` : tab.kind === "prLink" ? `#${tab.session.pr.id}` : null;
  const tear = useTearOut(tab, base);
  const label = compact ? null : active ? title : (short ?? base);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const beside = useAiPanelStore((s) => s.besideByWorkspace[workspaceId] === tab.key);
  const roomForTwo = splitFits(useMaxPanelWidth());
  const setBeside = useAiPanelStore((s) => s.setBeside);
  return (
    <>
    <TabShell
      beside={beside && roomForTwo}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
      }}
      active={active}
      markId={markId}
      title={title}
      onSelect={() => focus(tab.key, workspaceId)}
      onClose={() => close(tab.key, workspaceId)}
      icon={icon}
      label={label}
      dot={mark && status === "idle" ? (mark.status === "error" ? "error" : "unread") : null}
      trailing={pinned ? <Pin size={10} role="img" aria-label={t("chat.pinnedGroup")} className="shrink-0 text-[var(--cf-text-faint)]" /> : undefined}
      onPointerDown={tear.onPointerDown}
      tearing={tear.state}
    />
      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          onClose={() => setMenuAt(null)}
          items={[
            ...(roomForTwo
              ? [
                  beside
                    ? { label: t("aiPanel.closeBeside"), icon: Columns2, onClick: () => setBeside(null, workspaceId) }
                    : { label: t("aiPanel.openBeside"), icon: Columns2, onClick: () => setBeside(tab.key, workspaceId) },
                ]
              : []),
            { label: t("assistant.closeTab"), icon: X, onClick: () => close(tab.key, workspaceId) },
          ]}
        />
      )}
    </>
  );
}

/**
 * A chat tab dragged out past the window's edge opens as a chat island where it was let go — the
 * editor's file-tab gesture (`EditorTabs`), with the button's rule (`chatTabDetachable`). Pointer
 * events, so `screenX/Y` are logical screen px as `open_satellite` wants them (the physical-px trap
 * is the OS drag-drop event's, not these). The click a drag ends with is swallowed.
 */
function useTearOut(tab: PanelTab, title: string): {
  onPointerDown?: (e: ReactPointerEvent<HTMLDivElement>) => void;
  state: "drag" | "out" | null;
} {
  const t = useT();
  const [state, setState] = useState<"drag" | "out" | null>(null);
  if (tab.kind !== "chat" && tab.kind !== "wsChat") return { state: null };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const from = { x: e.clientX, y: e.clientY };
    const element = e.currentTarget;
    const pointerId = e.pointerId;
    let started = false;
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < TEAR_THRESHOLD_PX) return;
        started = true;
        try {
          // So the release out there still arrives here.
          element.setPointerCapture(pointerId);
        } catch {
          // The window listeners carry the gesture regardless.
        }
        document.body.style.cursor = "grabbing";
      }
      setState(outsideViewport(ev.clientX, ev.clientY, window.innerWidth, window.innerHeight) ? "out" : "drag");
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (!started) return;
      document.body.style.cursor = "";
      setState(null);
      // The click that follows the release is not a selection.
      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      const out = ev.type === "pointerup" && outsideViewport(ev.clientX, ev.clientY, window.innerWidth, window.innerHeight);
      if (!out) return;
      if (!chatTabDetachable(tab)) {
        pushErrorToast(chatTabBusy(tab) ? t("assistant.islandBusy") : t("assistant.islandNotYet"));
        return;
      }
      void openChatIsland(tab, title || t("assistant.newChat"), { x: ev.screenX, y: ev.screenY });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  return { onPointerDown, state };
}

/** What a tab is called — the same words its document or conversation uses. */
function useTabTitle(tab: PanelTab): string {
  const t = useT();
  const liveTitle = useChatStore((s) => (tab.kind === "chat" ? s.byConversation[tab.conversationId]?.title : undefined));
  const wsTitle = useWorkspaceChatStore((s) => (tab.kind === "wsChat" ? s.byConversation[tab.conversationId]?.title : undefined));
  const storedTitle = useChatHistoryStore((s) =>
    tab.kind === "chat" ? s.byProject[tab.projectId]?.find((c) => c.session_id === tab.conversationId)?.title : undefined,
  );
  switch (tab.kind) {
    case "chat":
      return storedTitle || liveTitle || t("assistant.newChat");
    case "pr":
      return `#${tab.pr.id} ${tab.pr.title}`;
    case "prLink":
      return `#${tab.session.pr.id} ${tab.session.repoLabel} · ${tab.session.pr.title}`;
    case "analysis":
      return t("analyze.title");
    case "wsChat":
      return wsTitle || t("assistant.wsChat");
  }
}

/** Whether a model is working on what a tab shows, or waiting for its repository to do so. */
function useTabStatus(tab: PanelTab): "running" | "queued" | "idle" {
  const bucket =
    tab.kind === "prLink"
      ? workspaceActivityKey(tab.session.workspaceId)
      : tab.kind === "chat" || tab.kind === "wsChat"
        ? null
        : tab.projectId;
  const jobs = useJobsStore((s) => (bucket ? (s.byProject[bucket] ?? EMPTY_JOBS) : EMPTY_JOBS));
  const chat = useChatStore((s) => (tab.kind === "chat" ? s.byConversation[tab.conversationId] : undefined));
  const wsChat = useWorkspaceChatStore((s) => (tab.kind === "wsChat" ? s.byConversation[tab.conversationId] : undefined));
  const queued = useRepoQueueStore((s) => s.queued);
  let runId: string | null = null;
  if (tab.kind === "chat") runId = chat?.sending ? chat.runId : null;
  else if (tab.kind === "wsChat") runId = wsChat?.sending ? wsChat.runId : null;
  else {
    const running = jobs.find(
      (job) =>
        job.status === "running" &&
        (tab.kind === "analysis"
          ? job.kind === "analyze-changes"
          : job.kind === "pr-review" &&
            (tab.kind === "prLink" ? jobPrUrl(job) === tab.session.url : job.meta.prId === tab.prId && jobPrUrl(job) === null)),
    );
    runId = running?.id ?? null;
  }
  if (!runId) return "idle";
  return queued[runId] ? "queued" : "running";
}

/**
 * "+" — a new chat, a change analysis, a pull request to review, or a restore point to go back to.
 * All of it for the repository on screen; a PR from anywhere else comes in through its link.
 */
function NewMenu({ workspaceId, onOpenCheckpoints }: { workspaceId: string; onOpenCheckpoints: (() => void) | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  return (
    <div ref={ref} className="relative shrink-0">
      <Tooltip label={t("assistant.openNew")} side="bottom" disabled={open}>
        <button
          onClick={() => setOpen((v) => !v)}
          // The main tour's pull-request step points here: "From a link…" in this menu is the way in
          // that stayed when the projects panel's glasses gave their place to the project initializer.
          data-tour="ai-new"
          aria-label={t("assistant.openNew")}
          aria-haspopup="menu"
          aria-expanded={open}
          className={iconButtonClass({ size: "sm", active: open })}
        >
          <Plus size={16} />
        </button>
      </Tooltip>
      {open && (
        <div role="menu" className={`absolute right-0 top-full z-40 mt-1 w-72 ${popoverClass}`}>
          <NewMenuItems workspaceId={workspaceId} onClose={() => setOpen(false)} onOpenCheckpoints={onOpenCheckpoints} />
        </div>
      )}
    </div>
  );
}

/**
 * «Nuevo chat ▾» at the head of the Inbox: a split button. The button itself opens a chat at once
 * where the Inbox is looking — the repository on screen under «Este repo», the whole workspace under
 * «Workspace» — and the chevron opens the «+» menu's items (another repository, an analysis, a
 * review). Getting a chat used to take the menu, then «Nuevo chat», then a list with the workspace
 * at its very bottom (user ask, 2026-12-02: "un acceso más rápido").
 */
export function InboxNewMenu({ workspaceId, scope }: { workspaceId: string; scope: "repo" | "workspace" }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  const project = useWorkspaceStore((s) => s.activeProject());
  const inWorkspace = useWorkspaceStore((s) => (project ? s.workspaceOfProject(project.id) === workspaceId : false));
  const repo = scope === "repo" && project && inWorkspace ? project : null;
  const canWorkspace = workspaceId !== NO_WORKSPACE;
  const quick = repo
    ? { label: t("assistant.newChatIn", { name: repo.name }), run: () => openNewChat(repo.id) }
    : canWorkspace
      ? { label: t("assistant.newWorkspaceChat"), run: () => openWorkspaceChat(workspaceId) }
      : project && inWorkspace
        ? { label: t("assistant.newChatIn", { name: project.name }), run: () => openNewChat(project.id) }
        : null;
  return (
    <div ref={ref} className="relative flex shrink-0">
      <button
        onClick={() => (quick ? quick.run() : setOpen(true))}
        title={quick?.label ?? t("assistant.openNew")}
        aria-label={quick?.label ?? t("assistant.openNew")}
        className={`${buttonClass({ variant: "primary", size: "sm" })} rounded-r-none`}
      >
        <Plus size={13} />
        <span className="hidden @[26rem]:inline">{t("assistant.newChat")}</span>
      </button>
      <button
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("assistant.openNew")}
        aria-label={t("assistant.openNew")}
        className={`${buttonClass({ variant: "primary", size: "sm" })} rounded-l-none border-l border-l-[color-mix(in_srgb,white_25%,transparent)] px-1.5`}
      >
        <ChevronDown size={12} />
      </button>
      {open && (
        <div role="menu" className={`absolute right-0 top-full z-40 mt-1 w-72 ${popoverClass}`}>
          <NewMenuItems workspaceId={workspaceId} onClose={() => setOpen(false)} onOpenCheckpoints={null} preferWorkspace={scope === "workspace"} />
        </div>
      )}
    </div>
  );
}

/** What «+» and «Nuevo» offer: a chat (asking where), an analysis, a review — of the open pull
 *  requests or from a link — and the restore points where there are some. */
function NewMenuItems({
  workspaceId,
  onClose,
  onOpenCheckpoints,
  preferWorkspace = false,
}: {
  workspaceId: string;
  onClose: () => void;
  onOpenCheckpoints: (() => void) | null;
  /** Lists the workspace's chat first — the Inbox looking at the whole workspace. */
  preferWorkspace?: boolean;
}) {
  const t = useT();
  const project = useWorkspaceStore((s) => s.activeProject());
  const inWorkspace = useWorkspaceStore((s) => (project ? s.workspaceOfProject(project.id) === workspaceId : false));
  const projectId = project && inWorkspace ? project.id : null;
  const changes = useChangesToAnalyze(projectId);
  const [chatScope, setChatScope] = useState(false);
  const repoCount = useWorkspaceStore((s) => (s.projectsByWorkspace[workspaceId] ?? EMPTY_PROJECTS).length);
  /** Whether «Chat en otro repositorio…» would list anything beyond the row above it. */
  const otherRepos = repoCount > (projectId ? 1 : 0);
  const repoRow =
    projectId && project ? (
      <MenuItem
        key="repo"
        icon={FolderGit2}
        label={t("assistant.newChatIn", { name: project.name })}
        onClick={() => {
          onClose();
          openNewChat(projectId);
        }}
      />
    ) : null;
  const workspaceRow =
    workspaceId !== NO_WORKSPACE ? (
      <MenuItem
        key="workspace"
        icon={Layers}
        label={t("assistant.newWorkspaceChat")}
        detail={t("assistant.wsChatDetail")}
        onClick={() => {
          onClose();
          openWorkspaceChat(workspaceId);
        }}
      />
    ) : null;
  return (
    <>
      {/* The two chats asked for most, one click each — the repository on screen and the whole
          workspace — and every other repository behind «Chat en otro repositorio…». The workspace
          used to sit at the bottom of a list the menu first had to unfold (user, 2026-12-02). */}
      {(preferWorkspace ? [workspaceRow, repoRow] : [repoRow, workspaceRow])}
      {otherRepos && (
        <MenuItem
          icon={MessageSquare}
          label={t(projectId ? "assistant.chatOtherRepo" : "assistant.chatInRepo")}
          onClick={() => setChatScope((v) => !v)}
          trailing={<ChevronDown size={12} className={`text-[var(--cf-text-muted)] ${chatScope ? "rotate-180" : ""}`} />}
        />
      )}
      {otherRepos && chatScope && (
        <div className="pl-4">
          <ChatScopeOptions workspaceId={workspaceId} project={projectId ? project : null} onPicked={onClose} />
        </div>
      )}
      <MenuItem
        icon={ShieldCheck}
        label={t("assistant.analyze")}
        // In a menu the reason is read, not hovered for: it takes the repository's line.
        detail={changes === 0 ? t("analyze.nothingToAnalyze") : project?.name}
        disabled={!projectId || changes === 0}
        onClick={() => {
          onClose();
          if (projectId) openAnalysis(projectId, { run: true });
        }}
      />
      <div className="mx-1 my-[5px] h-px bg-[var(--cf-border)]" />
      {projectId && <PrPicker projectId={projectId} onPicked={onClose} />}
      <MenuItem
        icon={Link2}
        label={t("assistant.reviewFromLink")}
        onClick={() => {
          onClose();
          useUiStore.getState().openPrLinkModal();
        }}
      />
      {onOpenCheckpoints && (
        <>
          <div className="mx-1 my-[5px] h-px bg-[var(--cf-border)]" />
          <MenuItem
            icon={RotateCcw}
            label={t("assistant.restorePoints")}
            onClick={() => {
              onClose();
              onOpenCheckpoints();
            }}
          />
        </>
      )}
    </>
  );
}

function MenuItem({
  icon: Icon,
  label,
  detail,
  disabled,
  onClick,
  trailing,
}: {
  icon: LucideIcon;
  label: string;
  detail?: string;
  disabled?: boolean;
  onClick: () => void;
  trailing?: ReactNode;
}) {
  return (
    <button role="menuitem" onClick={onClick} disabled={disabled} className={menuRowClass()}>
      <Icon size={15} className="mt-0.5 shrink-0 text-[var(--cf-text-muted)]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-[var(--cf-text)]">{label}</span>
        {detail && <span className="block truncate text-[12px] text-[var(--cf-text-muted)]">{detail}</span>}
      </span>
      {trailing && <span className="mt-0.5 shrink-0">{trailing}</span>}
    </button>
  );
}

/**
 * Where a new chat goes: any repository of the workspace — the one on screen first — or every
 * repository of it at once. A chat for a repository is filed under that repository, whichever one
 * the sidebar has selected.
 */
function ChatScopeOptions({
  workspaceId,
  project,
  onPicked,
}: {
  workspaceId: string;
  /** The repository on screen, when it is this workspace's. */
  project: Project | null;
  onPicked: () => void;
}) {
  const t = useT();
  const projects = useWorkspaceStore((s) => s.projectsByWorkspace[workspaceId] ?? EMPTY_PROJECTS);
  // The repository on screen and the workspace have rows of their own above — see `NewMenuItems`.
  const repos = useMemo(() => (project ? projects.filter((p) => p.id !== project.id) : projects), [project, projects]);
  /**
   * A search over the repositories, once there are enough of them to scroll: a workspace of a dozen
   * `Dev.Agenda.Node.*` names was a list to read top to bottom, all starting with the same words
   * (user report, 2026-11-18). Focused as the menu opens; ↑ ↓ walk the matches, Enter opens the one
   * marked, Escape clears the search before it closes the menu.
   */
  const searchable = repos.length > SEARCH_FROM;
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => {
    const needle = fold(query.trim());
    if (!needle) return repos;
    // Any word of the name starting with it first, then anywhere in it: "core" finds `….Core` before
    // `AgendaCoreLegacy`.
    const hits = repos.filter((repo) => fold(repo.name).includes(needle));
    const starts = (name: string) => fold(name).split(/[^a-z0-9]+/).some((word) => word.startsWith(needle));
    return [...hits.filter((repo) => starts(repo.name)), ...hits.filter((repo) => !starts(repo.name))];
  }, [repos, query]);
  useEffect(() => setAt(0), [query]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const pick = (repo: Project) => {
    onPicked();
    openNewChat(repo.id);
  };

  return (
    <>
      {searchable && (
        <div className="px-1.5 pb-1 pt-0.5">
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setAt((i) => Math.min(matches.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setAt((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                const repo = matches[at];
                if (repo) pick(repo);
              } else if (e.key === "Escape" && query) {
                // The menu closes on the next Escape, not this one.
                e.stopPropagation();
                setQuery("");
              }
            }}
            placeholder={t("assistant.searchRepos")}
            aria-label={t("assistant.searchRepos")}
            spellCheck={false}
            className="h-7 w-full rounded-md bg-[var(--cf-field)] px-2 text-[12.5px] text-[var(--cf-text)] outline-none shadow-[inset_0_0_0_1px_var(--cf-border)] placeholder:text-[var(--cf-text-faint)] focus:shadow-[inset_0_0_0_1px_var(--cf-accent)]"
          />
        </div>
      )}
      <div ref={listRef} className="max-h-60 overflow-y-auto">
        {matches.length === 0 ? (
          <p className="px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{t("assistant.noRepoMatch")}</p>
        ) : (
          matches.map((repo, index) => (
            <div
              key={repo.id}
              data-index={index}
              onMouseEnter={() => searchable && setAt(index)}
              className={searchable && index === at ? "rounded-md bg-[var(--cf-hover)]" : undefined}
            >
              <MenuItem icon={FolderGit2} label={repo.name} onClick={() => pick(repo)} />
            </div>
          ))
        )}
      </div>
    </>
  );
}

/** Past this many repositories the new-chat list gets a search box — see `ChatScopeOptions`. */
const SEARCH_FROM = 5;

/** Lowercase, without accents — what the repository search compares. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** The repository's open pull requests, fetched when the menu first shows them. */
function PrPicker({ projectId, onPicked }: { projectId: string; onPicked: () => void }) {
  const t = useT();
  const prs = usePrStore((s) => s.prsByProject[projectId] ?? EMPTY_PRS);
  const loading = usePrStore((s) => s.loadingProjectId === projectId);
  const loadPullRequests = usePrStore((s) => s.loadPullRequests);
  const loaded = usePrStore((s) => projectId in s.prsByProject);
  useEffect(() => {
    if (!loaded) void loadPullRequests(projectId);
  }, [loaded, loadPullRequests, projectId]);
  const open = prs.filter((pr) => pr.status === "open" || pr.status === "draft").slice(0, 8);
  return (
    <div>
      <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
        {t("assistant.reviewPr")}
      </p>
      {loading && open.length === 0 && (
        <p className="flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
          <Loader2 size={13} className="animate-spin" />
          {t("assistant.loadingPrs")}
        </p>
      )}
      {!loading && open.length === 0 && <p className="px-2.5 py-1.5 text-[12px] text-[var(--cf-text-faint)]">{t("assistant.noOpenPrs")}</p>}
      {open.map((pr) => (
        <MenuItem
          key={pr.id}
          icon={GitPullRequest}
          label={`#${pr.id} ${pr.title}`}
          detail={`@${pr.author} · ${pr.source_branch}`}
          onClick={() => {
            onPicked();
            useAiPanelStore.getState().open({ kind: "pr", projectId, pr });
          }}
        />
      ))}
    </div>
  );
}

