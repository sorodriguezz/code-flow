import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, CircleHelp, ClipboardList, Download, ListChecks, ScanSearch } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { CollapsedPanelBar, PanelSeam, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { ChromeSlot } from "../layout/ChromeSlot";
import { CARD } from "../api/panelChrome";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import type { ShortcutHandler } from "../../lib/shortcutTypes";
import type { ShortcutId } from "../../lib/shortcuts";
import { useDocsStore } from "../../state/docsStore";
import { useT } from "../../state/languageStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useStoriesStore } from "../../state/storiesStore";
import { useUiStore, useViewShown } from "../../state/uiStore";
import { useWorkItemReviewStore } from "../../state/workItemReviewStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { ReviewDetail } from "./review/ReviewDetail";
import { ReviewLookupDialog } from "./review/ReviewLookupDialog";
import { useReviewRows } from "./review/reviewRows";
import { BatchView } from "./sets/BatchView";
import { NewSetModal, type SetSeed } from "./sets/NewSetModal";
import { useSetRows } from "./setRows";
import { SPEC_FILTERS, SpecList } from "./SpecList";
import { SpecHome } from "./SpecHome";
import { goHome } from "./specOpen";
import { StoriesHelpModal } from "./StoriesHelpModal";
import { useDocRows } from "./wiki/docRows";
import { ImportWikiModal } from "./wiki/ImportWikiModal";
import { NewDocumentModal } from "./wiki/NewDocumentModal";
import { WikiDetail } from "./wiki/WikiDetail";

const LIST_MIN = 240;
const LIST_MAX = 460;

type Dialog = { kind: "set"; seed?: SetSeed } | { kind: "review"; initial?: string } | { kind: "document" } | { kind: "import" } | { kind: "help" };

/**
 * Especificación: from documentation to a backlog, from an item of the board to a better one, and
 * from code to documentation. One list holds the three, and the pane beside it shows whichever is
 * open — or, with nothing open, what is waiting for the person.
 *
 * `storiesMode` is the kind of what is open, so a notification or a link can name it; what the list
 * shows is its own filter.
 */
export function StoriesView() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const mode = useUiStore((s) => s.storiesMode);
  const batchId = useStoriesStore((s) => (s.selectedId && s.batches.some((b) => b.id === s.selectedId) ? s.selectedId : null));
  const docId = useDocsStore((s) => (s.selectedId && s.pages.some((p) => p.id === s.selectedId) ? s.selectedId : null));
  const reviewId = useWorkItemReviewStore((s) => (s.item ? s.sessionId : ""));
  const fold = useCollapsiblePanel("storiesListWidth");
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const close = () => setDialog(null);

  const sets = useSetRows();
  const reviews = useReviewRows();
  const docs = useDocRows();
  const rows = useMemo(() => [...sets, ...reviews, ...docs].sort((a, b) => Date.parse(b.when) - Date.parse(a.when)), [sets, reviews, docs]);

  useEffect(() => {
    void useStoriesStore.getState().setWorkspace(workspaceId);
    void useDocsStore.getState().setWorkspace(workspaceId);
    if (workspaceId) void useWorkItemReviewStore.getState().loadHistory();
  }, [workspaceId]);

  const onScreen = useViewShown("stories");
  useEffect(() => {
    if (!onScreen) setMenu(null);
  }, [onScreen]);

  const root = useRef<HTMLDivElement>(null);
  const cycle = (by: number) => {
    const ui = useUiStore.getState();
    const at = SPEC_FILTERS.findIndex((one) => one.id === ui.storiesFilter);
    ui.setStoriesFilter(SPEC_FILTERS[(at + by + SPEC_FILTERS.length) % SPEC_FILTERS.length].id);
  };
  const openKey =
    mode === "batches" && batchId ? `batch:${batchId}` : mode === "review" && reviewId ? `review:${reviewId}` : mode === "wiki" && docId ? `doc:${docId}` : "";
  const handlers: Partial<Record<ShortcutId, ShortcutHandler>> = {
    "stories.nextMode": () => cycle(1),
    "stories.prevMode": () => cycle(-1),
    "stories.new": () => {
      const box = root.current?.getBoundingClientRect();
      if (!box || dialog || useUiStore.getState().settingsOpen) return false;
      setMenu({ x: box.left + 12, y: box.top + 44 });
    },
  };
  if (!openKey) {
    // Taken with nothing to save, rather than falling through to the global ⌘S, which would save a
    // file the Editor has open behind this.
    handlers["stories.save"] = () => {};
  }
  useShortcutHandlers(handlers, { root, enabled: !!workspaceId });

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <EmptyState icon={ClipboardList} title={t("stories.noWorkspace")} subtitle={t("stories.noWorkspaceHint")} />
      </div>
    );
  }

  const newItems: MenuItem[] = [
    { label: t("spec.newStories"), icon: ListChecks, onClick: () => setDialog({ kind: "set" }) },
    { label: t("spec.newReview"), icon: ScanSearch, onClick: () => setDialog({ kind: "review" }) },
    { label: t("spec.newDocument"), icon: BookOpen, onClick: () => setDialog({ kind: "document" }) },
    { label: t("spec.newImport"), icon: Download, onClick: () => setDialog({ kind: "import" }) },
  ];
  const back = () => void goHome();

  return (
    <>
      <div ref={root} className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <ChromeSlot
          view="stories"
          inPlace={(controls) => <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3">{controls}</div>}
        >
          <Tooltip label={t("stories.help")} description={t("stories.helpHint")}>
            <button type="button" onClick={() => setDialog({ kind: "help" })} aria-label={t("stories.help")} className={iconButtonClass({ size: "sm" })}>
              <CircleHelp size={15} />
            </button>
          </Tooltip>
        </ChromeSlot>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {fold.collapsed ? (
            <CollapsedPanelBar label={t("tabbar.stories")} title={t("common.expandPanel")} onExpand={fold.expand} />
          ) : (
            <>
              <SpecList panel={fold.panelProps} rows={rows} openKey={openKey} home={!openKey} onHome={back} onNew={(x, y) => setMenu({ x, y })} />
              <PanelSeam
                fold={fold}
                axis="x"
                value={fold.width}
                min={LIST_MIN}
                max={LIST_MAX}
                onChange={(value) => setSize("storiesListWidth", value)}
                onCommit={(value) => commitSize("storiesListWidth", value)}
              />
            </>
          )}
          <div className={`flex min-w-0 flex-1 flex-col overflow-hidden ${CARD}`}>
            {!openKey ? (
              <SpecHome
                rows={rows}
                listShown={!fold.collapsed}
                onStories={() => setDialog({ kind: "set" })}
                onReview={() => setDialog({ kind: "review" })}
                onDocument={() => setDialog({ kind: "document" })}
              />
            ) : mode === "review" ? (
              <ReviewDetail key={reviewId} onBack={back} />
            ) : mode === "wiki" ? (
              <WikiDetail onBack={back} onCreateStories={(seed) => setDialog({ kind: "set", seed })} />
            ) : (
              <BatchView batchId={batchId!} onBack={back} />
            )}
          </div>
        </div>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={newItems} onClose={() => setMenu(null)} />}
      {dialog?.kind === "set" && <NewSetModal seed={dialog.seed} onClose={close} onReviewItem={(initial) => setDialog({ kind: "review", initial })} />}
      {dialog?.kind === "review" && (
        <ReviewLookupDialog
          initial={dialog.initial}
          onClose={close}
          onOpened={() => {
            useUiStore.getState().setStoriesMode("review");
            close();
          }}
        />
      )}
      {dialog?.kind === "document" && <NewDocumentModal onClose={close} onCreated={() => useUiStore.getState().setStoriesMode("wiki")} />}
      {dialog?.kind === "import" && <ImportWikiModal onClose={close} onImported={() => useUiStore.getState().setStoriesMode("wiki")} />}
      {dialog?.kind === "help" && <StoriesHelpModal onClose={close} />}
    </>
  );
}
