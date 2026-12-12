import { useEffect, useRef, useState } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import type { ShortcutHandler } from "../../lib/shortcutTypes";
import type { ShortcutId } from "../../lib/shortcuts";
import { BookText, CircleHelp, ClipboardList, ScanSearch } from "lucide-react";
import { StoryBatchList } from "./StoryBatchList";
import { StoryBatchDetail } from "./StoryBatchDetail";
import { StoryTargetPanel } from "./StoryTargetPanel";
import { NewStoryBatchModal } from "./NewStoryBatchModal";
import { WorkItemReviewView } from "./WorkItemReviewView";
import { WikiView } from "./WikiView";
import { ActivePill } from "../common/ActivePill";
import { iconButtonClass } from "../common/Button";
import { segItemClass, segTrackClass } from "../common/recipes";
import { Tooltip } from "../common/Tooltip";
import { ChromeSlot } from "../layout/ChromeSlot";
import { StoriesHelpModal } from "./StoriesHelpModal";
import { CARD } from "../api/panelChrome";
import { EmptyState } from "../common/EmptyState";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { useLayoutStore } from "../../state/layoutStore";
import { useStoriesStore } from "../../state/storiesStore";
import { useUiStore } from "../../state/uiStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useT } from "../../state/languageStore";

/**
 * The three directions this section runs in.
 *
 * Peers, not a screen and two detours. **Redactar** derives a backlog from documentation.
 * **Revisar** takes a work item that already exists and asks what it is missing. **Wiki** runs the
 * other way round again — it reads the code and writes the documentation the first two assume
 * somebody wrote. They share the workspace, the Azure connection and the repositories, and a team
 * moves between them inside one session, which is what makes them tabs rather than three places to
 * navigate to.
 */
const MODES = [
  { id: "batches" as const, labelKey: "stories.tabBatches" as const, icon: ClipboardList },
  { id: "review" as const, labelKey: "stories.tabReview" as const, icon: ScanSearch },
  { id: "wiki" as const, labelKey: "stories.tabWiki" as const, icon: BookText },
];

const LIST_MIN = 240;
const LIST_MAX = 460;
const RAIL_MIN = 280;
const RAIL_MAX = 460;

/**
 * The user-stories workspace: documentation in, a reviewed backlog out, Azure Boards at the end.
 *
 * Three flush columns, the same shape as the agent console and the API client — the batches on the
 * left, the open batch's stories in the middle, and the Azure Boards target as a rail on the right.
 *
 * The rail is a rail and not a modal because its four fields are *dependent* (project → work item
 * type → area → iteration, each list fetched from the one above) and because they are read while
 * the stories are being reviewed, not once at the end: seeing "User Story · Fabrikam\Web · Sprint
 * 14" while editing a criterion is what stops a batch being published into the wrong team's board.
 *
 * Scoped to the workspace, not to a repository: a requirement is written before the code that
 * satisfies it, so this screen has to work in a workspace with no project open at all.
 */
export function StoriesView() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const selectedId = useStoriesStore((s) => s.selectedId);
  const targetOpen = useStoriesStore((s) => s.targetOpen);
  const listWidth = useLayoutStore((s) => s.sizes.storiesListWidth);
  const listFold = useCollapsiblePanel("storiesListWidth");
  const railWidth = useLayoutStore((s) => s.sizes.storiesRailWidth);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);

  const [composing, setComposing] = useState(false);
  // In `uiStore` rather than here, so a notification can open the tab its run belongs to.
  const mode = useUiStore((s) => s.storiesMode);
  const setMode = useUiStore((s) => s.setStoriesMode);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    void useStoriesStore.getState().setWorkspace(workspaceId);
  }, [workspaceId]);

  // The view's keys. Scoped to the view by the registry: it stays mounted once opened, and a handler
  // whose element is off screen is not asked — so ⌘N here never opens the new-batch dialog while
  // the user is looking at a diff.
  const root = useRef<HTMLDivElement>(null);
  const cycle = (by: number) => {
    const at = MODES.findIndex((m) => m.id === useUiStore.getState().storiesMode);
    setMode(MODES[(at + by + MODES.length) % MODES.length].id);
  };
  const handlers: Partial<Record<ShortcutId, ShortcutHandler>> = {
    "stories.nextMode": () => cycle(1),
    "stories.prevMode": () => cycle(-1),
  };
  if (mode === "batches") {
    handlers["stories.new"] = () => {
      if (composing || useUiStore.getState().settingsOpen) return false;
      setComposing(true);
    };
  }
  if (mode !== "wiki") {
    // Only the wiki has a page to save. Elsewhere the key is taken and does nothing, rather than
    // falling through to the global ⌘S, which would save a file the Editor has open behind this.
    handlers["stories.save"] = () => {};
  }
  useShortcutHandlers(handlers, { root, enabled: !!workspaceId });

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <EmptyState
          icon={ClipboardList}
          title={t("stories.noWorkspace")}
          subtitle={t("stories.noWorkspaceHint")}
        />
      </div>
    );
  }

  return (
    <>
      <div ref={root} className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        {/* The three modes are the level of the *app* — which direction you are working in — so
            they sit in the title row beside the app's name ("CodeFlow › Especificación"), through
            `ChromeSlot`, instead of in a strip of their own that pushed every pane down 45px. A
            satellite window has no title row to hold them, and there they keep their strip.

            The shared segmented control: a track, a raised thumb that slides (every mode stays
            mounted as a button so it has something to slide between — see `ActivePill`), the
            panes below not, because each keeps its own store and switching away and back has to
            find the work still there. The help button rides along: the manual covers all three
            modes, and the limits that matter most — the review never writes to Azure, the session
            is not saved — belong to the workspace, not to whichever mode is on screen. Icon only,
            with its name on the tooltip and as the accessible name. */}
        <ChromeSlot
          view="stories"
          inPlace={(controls) => (
            <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3">
              {controls}
            </div>
          )}
        >
          <div data-tour="stories-modes" role="group" aria-label={t("tabbar.stories")} className={segTrackClass()}>
            {MODES.map(({ id, labelKey, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                aria-pressed={mode === id}
                className={segItemClass(mode === id)}
              >
                {mode === id && <ActivePill layoutId="cf-stories-mode-pill" variant="raised" />}
                <span className="relative flex items-center gap-1.5">
                  <Icon size={13} />
                  {t(labelKey)}
                </span>
              </button>
            ))}
          </div>
          <Tooltip label={t("stories.help")} description={t("stories.helpHint")}>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              aria-label={t("stories.help")}
              className={iconButtonClass({ size: "sm" })}
            >
              <CircleHelp size={15} />
            </button>
          </Tooltip>
        </ChromeSlot>

        {mode === "wiki" ? (
          <WikiView />
        ) : mode === "review" ? (
          <WorkItemReviewView />
        ) : (
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {listFold.collapsed ? (
              <CollapsedPanelBar label={t("stories.batches")} title={t("common.expandPanel")} onExpand={listFold.expand} />
            ) : (
              <>
                <StoryBatchList width={listWidth} onNewBatch={() => setComposing(true)} />
                <ResizeHandle
                  axis="x"
                  value={listWidth}
                  min={LIST_MIN}
                  max={LIST_MAX}
                  onChange={(value) => setSize("storiesListWidth", value)}
                  onCommit={(value) => commitSize("storiesListWidth", value)}
                  {...listFold.handleProps}
                />
              </>
            )}

            {/* Keyed on the batch: every bit of local state in the detail pane — which card is open,
                which criterion is being edited — belongs to one batch and must not survive a switch. */}
            <div className={`flex min-w-0 flex-1 flex-col overflow-hidden ${CARD}`}>
              {selectedId ? (
                <StoryBatchDetail key={selectedId} batchId={selectedId} />
              ) : (
                <EmptyState
                  icon={ClipboardList}
                  title={t("stories.selectBatch")}
                  subtitle={t("stories.selectBatchHint")}
                />
              )}
            </div>

            {targetOpen && selectedId && (
              <>
                <ResizeHandle
                  axis="x"
                  value={railWidth}
                  min={RAIL_MIN}
                  max={RAIL_MAX}
                  invert
                  onChange={(value) => setSize("storiesRailWidth", value)}
                  onCommit={(value) => commitSize("storiesRailWidth", value)}
                />
                <StoryTargetPanel key={selectedId} batchId={selectedId} width={railWidth} />
              </>
            )}
          </div>
        )}
      </div>

      {composing && <NewStoryBatchModal onClose={() => setComposing(false)} />}
      {helpOpen && <StoriesHelpModal onClose={() => setHelpOpen(false)} />}
    </>
  );
}
