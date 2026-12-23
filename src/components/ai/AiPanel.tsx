import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ResizeHandle } from "../common/ResizeHandle";
import { AssistantInbox } from "./AssistantInbox";
import { AnalysisDocument } from "./AnalysisDocument";
import { CheckpointsModal } from "./CheckpointsModal";
import { PanelChat } from "./PanelChat";
import { BesideHeader, PanelTabStrip } from "./PanelTabStrip";
import { PrDocument } from "./PrDocument";
import { WorkspaceChat } from "./WorkspaceChat";
import { useHeldChatTabKeys } from "../../lib/chatIslands";
import { useChatLineageStore } from "../../state/chatLineageStore";
import { useChatStore } from "../../state/chatStore";
import { EMPTY_TABS, INBOX_KEY, NO_WORKSPACE, useAiPanelStore, type PanelTab } from "../../state/aiPanelStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { PANEL_COLLAPSE_BEYOND, PANEL_MIN, reachesMax, restoreWidth, SPLIT_MIN, splitFits, useMaxPanelWidth } from "./panelSize";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { newAssistantChat } from "../../lib/assistantKeys";
import { ownsChatKey } from "../chat/chatKeys";

/** The panel while shut — see the root of `AiPanel`. `visibility` takes it out of painting, hit
 *  testing and the tab order without touching its layout. */
const COLLAPSED = { width: 0, paddingRight: 0, visibility: "hidden" } as const;

/**
 * How many tab bodies stay mounted (hidden) besides the one on screen.
 *
 * The three most recently visited — which is what makes switching between them instant and
 * lossless for everything that lives in a component rather than a store: a comment thread list that
 * took a round trip to load, a discard being composed, the exact scroll offset (a chat's excepted:
 * coming back to a conversation lands on its newest turn — see `PanelChat`). Tabs further back
 * rebuild from their view state (`aiPanelStore.view`), which keeps what matters: segment, open
 * cards, selection, the run being read.
 */
const KEEP_ALIVE = 3;

/**
 * The assistant — a rail beside whatever view is showing, holding the Inbox and one tab per open
 * conversation, pull request review or change analysis.
 *
 * What is on screen is exactly `aiPanelStore`'s active tab for this workspace. There is no longer a
 * precedence between a link review, a selected PR, an analysis flag and the chat — which was how a
 * click could change a store and nothing on screen — and no body is torn down just because another
 * one is being looked at.
 *
 * Rendered by App.tsx inside an `AnimatePresence`, so mount/unmount slides the panel in and out.
 */
export function AiPanel({ hidden = false }: { hidden?: boolean } = {}) {
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId) ?? NO_WORKSPACE;
  const allTabs = useAiPanelStore((s) => s.tabsByWorkspace[workspaceId] ?? EMPTY_TABS);
  const storedActive = useAiPanelStore((s) => s.activeByWorkspace[workspaceId] ?? INBOX_KEY);
  // A conversation in a chat island is there, not here: its tab is not drawn while the island is
  // open, and comes back when it closes (`lib/chatIslands`).
  const held = useHeldChatTabKeys();
  const tabs = useMemo(() => (held.size === 0 ? allTabs : allTabs.filter((tab) => !held.has(tab.key))), [allTabs, held]);
  const activeKey = held.has(storedActive) ? INBOX_KEY : storedActive;
  // A second tab beside it, while the panel may be wide enough for two.
  const storedBeside = useAiPanelStore((s) => s.besideByWorkspace[workspaceId]);
  const roomForTwo = splitFits(useMaxPanelWidth());
  const besideTab = roomForTwo && storedBeside !== activeKey ? (tabs.find((tab) => tab.key === storedBeside) ?? null) : null;
  const besideKey = besideTab?.key ?? null;
  useEffect(() => {
    if (workspaceId !== NO_WORKSPACE) void useChatLineageStore.getState().load(workspaceId);
  }, [workspaceId]);
  const tabsByWorkspace = useAiPanelStore((s) => s.tabsByWorkspace);
  const load = useAiPanelStore((s) => s.load);
  const activeProject = useWorkspaceStore((s) => s.activeProject());

  useEffect(() => {
    void load(workspaceId);
  }, [workspaceId, load]);

  // Conversations shown in a tab — in any workspace — are never collapsed out of memory: the tab
  // would go blank under the user. See `chatStore.setPinned`.
  useEffect(() => {
    const ids = Object.values(tabsByWorkspace)
      .flat()
      .flatMap((tab) => (tab.kind === "chat" ? [tab.conversationId] : []));
    useChatStore.getState().setPinned(ids);
  }, [tabsByWorkspace]);

  // The bodies kept mounted: the one on screen plus the most recently visited, as long as their tab
  // is still open. Per workspace, since each has its own strip.
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    setRecent((previous) => [`${workspaceId}|${activeKey}`, ...previous.filter((key) => key !== `${workspaceId}|${activeKey}`)].slice(0, KEEP_ALIVE + 1));
  }, [workspaceId, activeKey]);
  const open = useMemo(() => new Set([INBOX_KEY, ...tabs.map((tab) => tab.key)]), [tabs]);
  const mounted = useMemo(() => {
    const keys = recent
      .filter((entry) => entry.startsWith(`${workspaceId}|`))
      .map((entry) => entry.slice(workspaceId.length + 1))
      .filter((key) => open.has(key));
    return [...new Set([activeKey, ...(besideKey ? [besideKey] : []), ...keys])];
  }, [recent, workspaceId, open, activeKey, besideKey]);

  // The easing that opens and closes the panel is off while dragging, or the edge would swim after
  // the pointer instead of tracking it.
  const [checkpointsOpen, setCheckpointsOpen] = useState(false);

  // The panel's keys that are about the panel rather than one chat in it: ⌘N a new chat (the kind
  // in front — see `newAssistantChat`), ⌘P the Inbox's search, where every conversation is listed.
  const rootRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "chat.newConversation": (event) => {
        if (hidden || !ownsChatKey(rootRef.current, event)) return false;
        newAssistantChat();
      },
      "chat.searchConversations": (event) => {
        if (hidden || !ownsChatKey(rootRef.current, event)) return false;
        useAiPanelStore.getState().focus(INBOX_KEY, workspaceId);
        // Two frames: one for the Inbox to be shown, one for its list (and the box) to be drawn.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const field = rootRef.current?.querySelector<HTMLInputElement>("[data-inbox-search]");
            field?.focus();
            field?.select();
          }),
        );
      },
    },
    { root: rootRef },
  );

  return (
    // A sheet beside the rail. It slides in with the rail over the view and is laid out once it lands
    // (`AiEdge` in `App.tsx`): the width tween it used to open with relaid out the whole window on
    // every frame.
    // `pt-px`: room for the sheet's outside ring under this wrapper's `overflow-hidden` — the work
    // column's reason, in `App.tsx`. Flush, the panel's top edge was clipped away.
    //
    // No room before the handle, and the sheet sits flush after it. The sheet's hairline is a ring
    // drawn one pixel outside its box, so the handle's one pixel of layout is exactly the column
    // that ring paints — the glow and the grip light the edge that moves (user report, 2026-09-26,
    // when the gap sat between them instead). The gap that used to stand before the handle
    // (`pl-1.5`) is gone too: the rail already keeps its own room either side, and the extra 6px
    // left more space between the rail and the chat than between the view and the rail (user
    // report, 2026-10-08: "deja en común el más pequeño").
    // Shut, it is collapsed rather than removed or `display: none`: no width, nothing painted, nothing
    // focusable — but the sheet inside keeps its own width, so its contents stay laid out as they will
    // be seen. `display: none` made the first frame of every open lay the whole transcript out again
    // and fire every size observer in it (the tab strip, the chat's follow-the-bottom), which is what
    // still caught the slide (user report, 2026-11-18). Now opening is the width animation alone —
    // see `AiEdge` in `App.tsx`.
    // `data-shortcut-scope="chat"`: the chat keys (⌃Tab, ⌘N, ⌘F…) work here as in the Chat app, with
    // the focus in the panel. `data-chat-surface` tells the two apart when both are on screen
    // (`components/chat/chatKeys`).
    <div
      aria-hidden={hidden || undefined}
      style={hidden ? COLLAPSED : undefined}
      className="flex shrink-0 overflow-hidden pr-1.5 pb-1.5 pt-px"
      ref={rootRef}
      data-shortcut-scope="chat"
      data-chat-surface="panel"
    >
      <SizedSheet anchored={!hidden} split={besideKey !== null}>
        <PanelTabStrip
          workspaceId={workspaceId}
          tabs={tabs}
          activeKey={activeKey}
          onOpenCheckpoints={activeProject ? () => setCheckpointsOpen(true) : null}
        />
        <div className="relative min-h-0 flex-1">
          {mounted.map((key) => (
            <div
              key={`${workspaceId}|${key}`}
              hidden={key !== activeKey && key !== besideKey}
              className={`absolute flex flex-col ${
                besideKey === null ? "inset-0" : key === besideKey ? "bottom-0 left-1/2 right-0 top-8 border-l border-[var(--cf-border)]" : "inset-y-0 left-0 right-1/2"
              }`}
            >
              <TabBody
                tabKey={key}
                tab={tabs.find((tab) => tab.key === key) ?? null}
                workspaceId={workspaceId}
                active={key === activeKey || key === besideKey}
              />
            </div>
          ))}
          {besideTab && <BesideHeader tab={besideTab} workspaceId={workspaceId} />}
        </div>
      </SizedSheet>
      {checkpointsOpen && activeProject && (
        <CheckpointsModal repoPath={activeProject.local_path} onClose={() => setCheckpointsOpen(false)} />
      )}
    </div>
  );
}

/**
 * The sheet's width and the handle that drags it — the only part of the panel that depends on the
 * window's size.
 *
 * Its own component so that a window resize re-renders this and nothing under it. The ceiling is half
 * the window, so it moves on every `resize` event of a drag, and when it lived in `AiPanel` each one
 * rebuilt the whole panel — the chat transcript, the inbox — on the main thread in the middle of the
 * live resize: the rail and the panel trailed behind the window's edge instead of riding it. The
 * contents arrive as `children`, elements `AiPanel` built, so re-rendering here hands React the very
 * same elements and it skips them.
 */
function SizedSheet({ children, anchored, split }: { children: ReactNode; anchored: boolean; split: boolean }) {
  // With two tabs side by side it is another panel, with a width of its own to come back to.
  const sizeKey = split ? "aiPanelSplitWidth" : "aiPanelWidth";
  const least = split ? SPLIT_MIN : PANEL_MIN;
  const wide = useAiPanelStore((s) => s.wide);
  const storedWidth = useLayoutStore((s) => s.sizes[sizeKey]);
  const maxWidth = useMaxPanelWidth();
  // Wide is half the window — the most a panel may take. Otherwise what was chosen, clamped only
  // while the window is too small to honour it — and never under the floor, for a width saved
  // before the floor was raised.
  const width = wide ? maxWidth : Math.min(Math.max(storedWidth, least), maxWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  /** The width on record when the drag began: where the header's restore button goes back to if
   *  this drag ends at the top. */
  const dragFrom = useRef(storedWidth);
  return (
    <>
      <ResizeHandle
        axis="x"
        value={width}
        min={least}
        max={maxWidth}
        invert
        onDragChange={(dragging) => {
          if (dragging) dragFrom.current = useLayoutStore.getState().sizes[sizeKey];
        }}
        onChange={(w) => {
          // A drag to the edge is the same as the header's maximize: the panel goes wide, and the
          // width it had before the drag stays on record for the restore button. Anything short of
          // the edge is choosing a width, which takes it out of wide mode.
          const panel = useAiPanelStore.getState();
          if (reachesMax(w, maxWidth)) {
            if (!panel.wide) panel.toggleWide();
            const back = reachesMax(dragFrom.current, maxWidth) ? restoreWidth(maxWidth) : dragFrom.current;
            setSize(sizeKey, back);
            return;
          }
          if (panel.wide) panel.toggleWide();
          setSize(sizeKey, w);
        }}
        onCommit={() => commitSize(sizeKey, useLayoutStore.getState().sizes[sizeKey])}
        // Past the floor the panel shuts, as the rail's assistant button does, rather than holding
        // a width its contents fold up in. It reopens at the width it had when the drag began.
        collapseBeyond={PANEL_COLLAPSE_BEYOND}
        onCollapse={() => {
          const back = Math.max(least, dragFrom.current);
          setSize(sizeKey, back);
          commitSize(sizeKey, back);
          if (useUiStore.getState().aiPanelOpen) useUiStore.getState().toggleAiPanel();
        }}
        seamless
      />
      <aside
        style={{ width }}
        // Only while open: collapsed, the sheet still has its size, and the tour and the settings
        // frame would take a shut panel for an open one.
        data-tour={anchored ? "ai-panel" : undefined}
        // No `border-l`, and no margin: the handle to its left sits on this sheet's own hairline.
        className="cf-sheet flex shrink-0 flex-col"
      >
        {children}
      </aside>
    </>
  );
}

/**
 * One tab's body. Memoised: `AiPanel` re-renders on every repository switch (it reads the active
 * project for the checkpoints button) and on every change to any workspace's tabs, and each of those
 * redrew every kept-alive body — a long transcript, the Inbox — to show what was already there. Its
 * props are the tab's key, the tab object itself (stable for as long as the tab is) and two
 * primitives, and every body reads what it shows from its own stores, so skipping it cannot leave
 * one stale.
 */
const TabBody = memo(function TabBody({
  tabKey,
  tab,
  workspaceId,
  active,
}: {
  tabKey: string;
  tab: PanelTab | null;
  workspaceId: string;
  active: boolean;
}) {
  if (tabKey === INBOX_KEY || !tab) return <AssistantInbox workspaceId={workspaceId} />;
  switch (tab.kind) {
    case "chat":
      return (
        <PanelChat
          tabKey={tab.key}
          projectId={tab.projectId}
          conversationId={tab.conversationId}
          fresh={Boolean(tab.fresh)}
          active={active}
        />
      );
    case "pr":
      return <PrDocument tabKey={tab.key} target={{ kind: "project", projectId: tab.projectId }} pr={tab.pr} session={null} />;
    case "prLink":
      return (
        <PrDocument
          tabKey={tab.key}
          target={{ kind: "link", url: tab.session.url, workspaceId: tab.session.workspaceId }}
          pr={tab.session.pr}
          session={tab.session}
        />
      );
    case "analysis":
      return <AnalysisDocument tabKey={tab.key} projectId={tab.projectId} jobId={tab.jobId} />;
    case "wsChat":
      return (
        <WorkspaceChat
          tabKey={tab.key}
          workspaceId={tab.workspaceId}
          conversationId={tab.conversationId}
          fresh={Boolean(tab.fresh)}
          focusChainId={tab.focusChainId ?? null}
          active={active}
        />
      );
  }
});
