import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, FileWarning, GitBranch, GitCompare, History, Undo2, Workflow, X } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { EmptyState } from "../common/EmptyState";
import { ResizeHandle } from "../common/ResizeHandle";
import { CollapsedPanelBar, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { ViewSkeleton } from "../common/ViewSkeleton";
import { DiagramExplorer } from "./DiagramExplorer";
import { DiagramGallery } from "./DiagramGallery";
import { DrawioFrame } from "./DrawioFrame";
import { ArchifyViewer, currentArchifyExporter } from "./ArchifyViewer";
import { ArchifyRefineControls } from "./ArchifyRefineControls";
/**
 * The schema editor, behind a `lazy` boundary for the reason `NoteEditor` puts Monaco behind one:
 * it carries the code editor and four panels, and a workspace of drawings should not pay for it.
 * `DrawioFrame` needs no such treatment — its weight is an iframe, which is already only fetched
 * when one is mounted.
 */
const DbmlWorkbench = lazy(() =>
  import("../dbml/DbmlWorkbench").then((module) => ({ default: module.DbmlWorkbench })),
);
/**
 * The whiteboard editor, behind the same boundary and for a bigger version of the same reason:
 * Excalidraw is a few megabytes of editor, and nobody who never opens a whiteboard should load it.
 */
/** Mermaid's editor: Monaco and a preview, with Mermaid itself loaded on first use. */
const MermaidEditor = lazy(() =>
  import("./MermaidEditor").then((module) => ({ default: module.MermaidEditor })),
);
const ExcalidrawEditor = lazy(() => {
  // Before the import starts, never after: see `pointExcalidrawAtBundledFonts`.
  pointExcalidrawAtBundledFonts();
  return import("./ExcalidrawEditor").then((module) => ({ default: module.ExcalidrawEditor }));
});
import { DiagramAiPanel } from "./DiagramAiPanel";
import { ExportImageModal } from "./ExportImageModal";
import { VersionHistoryModal } from "../common/VersionHistoryModal";
import {
  diagramsClearVersions,
  diagramsDeleteVersion,
  diagramsGetDiagram,
  diagramsListVersions,
  diagramsVersionContent,
} from "../../lib/tauri/diagramsCommands";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { CARD, ICON_BUTTON } from "./diagramsChrome";
import { relativeTime } from "../notes/notesChrome";
import { FORMAT_ARCHIFY, FORMAT_DBML, FORMAT_EXCALIDRAW, FORMAT_MERMAID } from "../../lib/diagrams/doc";
import { saveBytes } from "../../lib/diagrams/exportFile";
import { archifyDocKind } from "../../lib/diagrams/archify/ir";
import { presetNames, viewerLabels } from "../../lib/diagrams/archify/labels";
import { renderArchifyPage } from "../../lib/diagrams/archify/render";
import { archifyFileSuffix, archifySourceFile } from "../../lib/diagrams/archify/sourceFile";
import { useThemeStore } from "../../state/themeStore";
import { pointExcalidrawAtBundledFonts } from "../../lib/diagrams/excalidrawAssets";
import { ensureDiagramsStoreLoaded, useDiagramsStore } from "../../state/diagramsStore";
import type { ImageExportFormat } from "../../lib/diagrams/exportOptions";
import { useLayoutStore } from "../../state/layoutStore";
import { promptAction } from "../../state/promptStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../state/toastStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { confirmAction } from "../../state/confirmStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";

/**
 * The Diagrams workspace's shell: the explorer, and whichever surface the selection calls for.
 *
 * It sits in the app rail below Notes rather than in the tab bar, for the same reason every app on
 * that rail does — a diagram belongs to the workspace, not to whichever repository happens to be
 * selected. An architecture drawing describes the system, not a checkout.
 *
 * **The editor is mounted only while a diagram is open.** That is the memory strategy, and it is
 * the same one `NotesView` uses for Monaco, applied to something an order of magnitude heavier:
 * booting draw.io costs ~25 MB of JavaScript, and going back to the gallery gives all of it back.
 * See `DrawioFrame`.
 *
 * The unsaved edit is written by `flush` on every path that could drop it — closing the diagram,
 * switching workspace, hiding the window, leaving the view.
 */
export function DiagramsView() {
  const workspaceId = useDiagramsStore((s) => s.workspaceId);
  const loading = useDiagramsStore((s) => s.loading);
  const activeId = useDiagramsStore((s) => s.activeId);
  const closeDiagram = useDiagramsStore((s) => s.closeDiagram);
  const createTemplate = useDiagramsStore((s) => s.createTemplate);
  const requestExport = useDiagramsStore((s) => s.requestExport);
  const undoLastGeneration = useDiagramsStore((s) => s.undoLastGeneration);
  /** A boolean, not the document: this component must not re-render when the drawing changes. */
  const canUndoGeneration = useDiagramsStore((s) => s.undoGeneration !== null);
  /**
   * Whether the open diagram has a generation waiting to be looked at. A boolean for the same
   * reason as the one above it — the graph itself would re-render this component for nothing.
   *
   * It exists because a result now outlives the window that asked for it: a run followed from
   * another workspace lands the user on the right diagram with the answer parked and *nothing on
   * screen saying so*, since the AI window closed with the workspace it was opened in. This is
   * what says so, and re-opens the window on the preview rather than applying anything itself.
   */
  const hasParkedGeneration = useDiagramsStore(
    (s) => s.activeId !== null && s.aiByDiagram[s.activeId]?.status === "ready",
  );
  // Booleans and a string, deliberately, and not `s.draft`. The draft object is replaced on every
  // edit, so subscribing to it would re-render this component — and therefore the whole explorer
  // beside it — once per stroke of the pen.
  const dirty = useDiagramsStore((s) => s.draft?.dirty ?? false);
  const saving = useDiagramsStore((s) => s.saving);
  const savedAt = useDiagramsStore((s) => s.savedAt);
  const openTitle = useDiagramsStore(
    (s) => s.diagrams.find((d) => d.id === s.activeId)?.title ?? "",
  );
  /**
   * The file the open diagram mirrors, or `""` — see `lib/dbmlBridge.ts`.
   *
   * A string rather than the diagram, for the same reason every other selector in this component
   * is a scalar: subscribing to the row would re-render the explorer beside the canvas every time
   * a save folded new metadata into the list.
   */
  const originPath = useDiagramsStore(
    (s) => s.diagrams.find((d) => d.id === s.activeId)?.origin_path ?? "",
  );
  const originProjectId = useDiagramsStore(
    (s) => s.diagrams.find((d) => d.id === s.activeId)?.origin_project_id ?? "",
  );
  const fileError = useDiagramsStore((s) => s.fileError);
  const fileConflict = useDiagramsStore((s) => s.fileConflict);
  /**
   * Which editor the open diagram calls for.
   *
   * Read from the *row* rather than from the draft, so it is known before the document arrives —
   * the editor is mounted on `activeId`, and waiting for `draft.format` would flash the drawing
   * editor over a schema for as long as the fetch takes.
   */
  const openFormat = useDiagramsStore(
    (s) => s.diagrams.find((d) => d.id === s.activeId)?.format ?? "",
  );
  const isSchema = openFormat === FORMAT_DBML;
  const isWhiteboard = openFormat === FORMAT_EXCALIDRAW;
  const isArchify = openFormat === FORMAT_ARCHIFY;
  const isMermaid = openFormat === FORMAT_MERMAID;

  const sidebarWidth = useLayoutStore((s) => s.sizes.diagramsSidebarWidth);

  const sidebarFold = useCollapsiblePanel("diagramsSidebarWidth");
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const language = useLanguageStore((s) => s.language);
  const t = useT();
  // In the store rather than here, so the guided tour can put this window on screen for the step
  // that is about it. See `aiOpen` in `diagramsStore`.
  const aiOpen = useDiagramsStore((s) => s.aiOpen);
  const setAiOpen = useDiagramsStore((s) => s.setAiOpen);
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(
    null,
  );
  /**
   * The format whose picture options are being edited, or `null` for "no dialog".
   *
   * Local state, like `exportMenu` beside it, and for the same reason: nothing outside this
   * component has any say in whether the dialog is up, and a store field would be one more thing
   * to remember to clear on a workspace switch. It also costs nothing here — this component's
   * selectors are picked so that drawing on the canvas does not re-render it (see above), and a
   * boolean that changes twice per export does not undo that.
   */
  const [optionsFor, setOptionsFor] = useState<ImageExportFormat | null>(null);
  /** The version-history dialog. Local: nothing outside this view opens it. */
  const [historyOpen, setHistoryOpen] = useState(false);
  const activeTitle = useDiagramsStore(
    (s) => s.diagrams.find((entry) => entry.id === s.activeId)?.title ?? "",
  );
  /** The other architecture an archify map is being held against, if a comparison is on. */
  const [compare, setCompare] = useState<{ id: string; title: string; doc: string } | null>(null);
  useEffect(() => setCompare(null), [activeId]);

  useEffect(() => {
    void ensureDiagramsStoreLoaded();
  }, []);

  // The unsaved edit, written when the view goes away — a workspace switch, a window close, the
  // user navigating to another app on the rail. `flush` is a no-op when nothing is dirty, so this
  // costs nothing in the common case and is the difference between losing a shape and not in the
  // uncommon one.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void useDiagramsStore.getState().flush();
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      void useDiagramsStore.getState().flush();
      // The AI window does not survive leaving the app, which is what it did for free while this
      // was component state. It focuses its box as it opens, so a panel left up in March would
      // otherwise take the caret the next time this view is walked into.
      useDiagramsStore.getState().setAiOpen(false);
    };
  }, []);

  /**
   * The schema workbench's three callbacks, stable.
   *
   * `DbmlWorkbench` is memoised, and this view re-renders on every save cycle — `dirty`, `saving`
   * and `savedAt` all flip per edit — so three arrows built inline were enough to re-render the
   * whole workbench, canvas and all, twice for every keystroke that got saved. The template action
   * goes through a ref because it reads the title of the render that runs it.
   */
  const saveAsTemplateRef = useRef<() => void>(() => {});
  const schemaSaveAsTemplate = useCallback(() => saveAsTemplateRef.current(), []);
  const schemaAskAi = useCallback(() => setAiOpen(true), [setAiOpen]);
  const schemaOlderVersions = useCallback(() => setHistoryOpen(true), []);

  /**
   * The view's keys. The ones that need what is defined further down (the export menus) go through
   * `exportKey`, set on each render below the early return.
   *
   * The drawing editors keep their own keys: draw.io's live in its frame and never reach this page,
   * and Excalidraw answers its own (⌘D, ⇧⌘S…) before these do — the view's scope is asked after the
   * page has had its say. In the Mermaid source, Monaco's `code` keys come first (⌘D, ⌘I there are
   * the editor's).
   */
  const root = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const exportKey = useRef<(() => boolean) | null>(null);
  const clickInSidebar = (selector: string, then?: (el: HTMLElement) => void) => {
    if (sidebarFold.collapsed) sidebarFold.expand();
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(selector);
      if (el) (then ?? ((target) => target.click()))(el);
    });
  };
  useShortcutHandlers(
    {
      // The explorer's «+», which opens the template picker («blank» is its first entry).
      "diagrams.new": () => clickInSidebar('[data-tour="diagrams-new"]'),
      "diagrams.goTo": () =>
        clickInSidebar('[data-tour="diagrams-search"] input', (el) => {
          el.focus();
          (el as HTMLInputElement).select();
        }),
      "diagrams.ai": () => {
        const store = useDiagramsStore.getState();
        if (store.activeId === null || isArchify) return false;
        store.setAiOpen(!store.aiOpen);
      },
      "diagrams.export": () => exportKey.current?.() ?? false,
      "diagrams.duplicate": () => {
        const id = useDiagramsStore.getState().activeId;
        if (id === null) return false;
        void useDiagramsStore
          .getState()
          .duplicateDiagram(id)
          .then((copy) => copy && void useDiagramsStore.getState().openDiagram(copy));
      },
      "diagrams.save": () => void useDiagramsStore.getState().flush(),
      // Back to the gallery from an open diagram; from the gallery, the app's own back.
      "nav.back": () => {
        if (useDiagramsStore.getState().activeId === null) return false;
        void closeDiagram();
      },
    },
    { root, enabled: workspaceId !== null },
  );

  if (workspaceId === null) {
    return (
      <EmptyState
        icon={Workflow}
        title={t("diagrams.noWorkspaceTitle")}
        subtitle={t("diagrams.noWorkspaceSubtitle")}
      />
    );
  }

  /**
   * Saves the open diagram as a template.
   *
   * The draft is read at call time rather than subscribed to: this component deliberately does not
   * re-render per stroke (see the selectors above), so a subscribed copy would be one edit stale.
   */
  const saveAsTemplate = () => {
    const draft = useDiagramsStore.getState().draft;
    if (!draft) return;
    void promptAction(t("diagrams.saveTemplatePrompt"), {
      initial: openTitle,
      confirmLabel: t("diagrams.saveAsTemplate"),
    }).then(async (name) => {
      if (!name) return;
      await createTemplate(name, "", "workflow", draft.doc, draft.format, []);
      useToastStore.getState().pushToast(t("diagrams.templateSaved"), "success");
    });
  };
  saveAsTemplateRef.current = saveAsTemplate;

  /** `at` is in window coordinates — see `injectToolbarButtons`, which translates them out of the
   *  iframe so the menu lands under the pointer. */
  const openExportMenu = (at: { x: number; y: number }) => {
    // The editor's own file last, after the three pictures: it is the one that leaves with the
    // diagram still editable — `.drawio` for a drawing, `.excalidraw` for a whiteboard — so it reads
    // as "or take the whole thing elsewhere" rather than as a fourth image. It is also the only one
    // that exports on the click, which is why it is the only label without an ellipsis — the three
    // pictures open the options dialog first, and the file has nothing to ask about because nothing
    // is rendered for it. `ContextMenu` closes itself before running this, so the menu is not left
    // hanging behind the dialog.
    const own = isWhiteboard ? ("excalidraw" as const) : ("drawio" as const);
    setExportMenu({
      x: at.x,
      y: at.y,
      items: [
        ...(["png", "svg", "pdf"] as const).map((format) => ({
          label: t(`diagrams.exportAs.${format}`),
          onClick: () => setOptionsFor(format),
        })),
        { label: t(`diagrams.exportAs.${own}`), onClick: () => requestExport({ format: own }) },
      ],
    });
  };

  /**
   * An archify diagram's way out: the page itself, its two pictures, and the file archify's own CLI
   * renders. The pictures come from the viewer on screen (it is the one that has drawn them), so they
   * are the diagram as it looks — and are absent for a page archify rendered, which cannot be asked.
   *
   * The draft is read on the click, like `saveAsTemplate` does, and the HTML the user saves is the
   * page they are looking at except for one thing: its sources become links, which the sandboxed
   * frame in here could not follow.
   */
  const openArchifyExportMenu = (at: { x: number; y: number }) => {
    const draft = useDiagramsStore.getState().draft;
    if (!draft) return;
    const name = openTitle || t("diagrams.untitled");
    const found = archifyDocKind(draft.doc, name);
    const exporter = currentArchifyExporter();
    const done = (saved: boolean) => saved && pushSuccessToast(t("diagrams.exported"));
    const text = (body: string, format: "html" | "archify", file: string) =>
      void saveBytes(new TextEncoder().encode(body), format, file).then(done).catch((e) => pushErrorToast(String(e)));
    setExportMenu({
      x: at.x,
      y: at.y,
      items: [
        {
          label: t("diagrams.exportAs.html"),
          disabled: found.kind === "invalid",
          onClick: () => {
            const scheme = useThemeStore.getState().resolved;
            const page = renderArchifyPage(draft.doc, {
              title: name,
              language,
              theme: scheme,
              labels: (mode) => viewerLabels(t, mode),
              presetNames: presetNames(t),
              linkSources: true,
              embed: false,
            });
            if (page.kind !== "invalid") text(page.html, "html", name);
          },
        },
        ...(found.kind === "document"
          ? [
              {
                label: t("diagrams.exportAs.svg"),
                disabled: !exporter,
                onClick: () =>
                  void exporter
                    ?.svg()
                    .then((svg) => saveBytes(new TextEncoder().encode(svg), "svg", name))
                    .then(done)
                    .catch((e) => pushErrorToast(String(e))),
              },
              {
                label: t("diagrams.exportAs.png"),
                disabled: !exporter,
                onClick: () =>
                  void exporter
                    ?.png()
                    .then((png) => saveBytes(png, "png", name))
                    .then(done)
                    .catch((e) => pushErrorToast(String(e))),
              },
              {
                label: t("diagrams.exportAs.archify"),
                separated: true,
                onClick: () => text(archifySourceFile(draft.doc, found.ir), "archify", `${name}.${archifyFileSuffix(found.ir)}`),
              },
            ]
          : []),
      ],
    });
  };

  /**
   * "Compare with…": the other architecture maps of this workspace, to pick one from. Only for an
   * architecture — that is what archify compares — and only when there is a second one to pick.
   */
  const openCompareMenu = (at: { x: number; y: number }) => {
    const store = useDiagramsStore.getState();
    const draft = store.draft;
    const here = draft ? archifyDocKind(draft.doc, openTitle) : null;
    if (!draft || here?.kind !== "document" || here.ir.diagram_type !== "architecture") return;
    const others = store.diagrams.filter((d) => d.format === FORMAT_ARCHIFY && d.id !== draft.id);
    const choose = async (id: string, title: string) => {
      const row = await diagramsGetDiagram(id);
      const found = row ? archifyDocKind(row.doc, title) : null;
      if (!row || found?.kind !== "document" || found.ir.diagram_type !== "architecture") {
        pushErrorToast(t("diagrams.compareNone"));
        return;
      }
      setCompare({ id, title, doc: row.doc });
    };
    setExportMenu({
      x: at.x,
      y: at.y,
      items: others.length
        ? others.map((d) => ({ label: d.title || t("diagrams.untitled"), onClick: () => void choose(d.id, d.title) }))
        : [{ label: t("diagrams.compareNone"), disabled: true, onClick: () => {} }],
    });
  };

  exportKey.current = () => {
    // Under the header's right end: a key press has no button to hang the menu from.
    const box = headerRef.current?.getBoundingClientRect();
    const at = { x: box ? Math.max(box.left, box.right - 220) : 200, y: box ? box.bottom + 4 : 80 };
    if (activeId === null || compare) return false;
    if (isArchify) openArchifyExportMenu(at);
    else if (isMermaid || isSchema) return false; // their own toolbars' menus answer it
    else openExportMenu(at);
    return true;
  };

  const status = saving
    ? t("diagrams.saving")
    : dirty
      ? t("diagrams.unsaved")
      : savedAt
        ? t("diagrams.savedAt", { when: relativeTime(savedAt, language) })
        : "";

  return (
    <div ref={root} className={`flex h-full min-h-0 ${CARD}`} data-tour="diagrams-view">
      {sidebarFold.collapsed ? (
        <CollapsedPanelBar label={t("diagrams.title")} title={t("common.expandPanel")} onExpand={sidebarFold.expand} />
      ) : (
        <>
          <div
            style={{ width: sidebarWidth }}
            className="flex shrink-0 flex-col border-r border-[var(--cf-border)]"
          >
            {loading ? <ViewSkeleton /> : <DiagramExplorer />}
          </div>

          <ResizeHandle
            axis="x"
            value={sidebarWidth}
            min={200}
            max={480}
            onChange={(value) => setSize("diagramsSidebarWidth", value)}
            onCommit={(value) => commitSize("diagramsSidebarWidth", value)}
            {...sidebarFold.handleProps}
          />
        </>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {activeId === null ? (
          <DiagramGallery />
        ) : (
          <>
            {/* The one strip of CodeFlow's own chrome over the editor. Everything below it is
                draw.io's UI, which cannot be restyled — so this bar carries the two things the
                editor has no way to say: which diagram this is, and whether it is saved. */}
            <header ref={headerRef} className="flex shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-2 py-1.5">
              <button
                type="button"
                className={ICON_BUTTON}
                title={t("diagrams.backToGallery")}
                aria-label={t("diagrams.backToGallery")}
                onClick={() => void closeDiagram()}
              >
                <ArrowLeft size={14} />
              </button>
              {/* No history button here any more, in either editor. It used to be this one, wedged
                  between the back arrow and the title — the far end of the window from every other
                  thing you can do to the document, and the only action of ours that was not in a
                  toolbar. Both editors now carry it in their own: the schema workbench opens its
                  change list, whose foot reaches the saved versions, and draw.io gets an injected
                  button next to the sparkle (see `DrawioFrame`). */}
              {/* Only while undoing the generation is still what the user would mean by "undo".
                  It disappears on the next real edit — see `clearGenerationUndo`. draw.io's own
                  ⌘Z cannot do this: a `load` resets its undo stack. */}
              {canUndoGeneration && (
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title={t("diagrams.undoGeneration")}
                  aria-label={t("diagrams.undoGeneration")}
                  onClick={() => undoLastGeneration()}
                  // The tour has a step about this button. It is conditional, so that step lists
                  // the editor pane behind it as a fallback — see `DIAGRAMS_TOUR`.
                  data-tour="diagrams-undo"
                >
                  <Undo2 size={14} />
                </button>
              )}
              {/* The parked answer's way back onto the screen, and conditional for the same reason
                  the undo button beside it is: it is here only while there is something waiting on
                  this diagram, and gone the moment it is applied or replaced. It *opens the
                  window* rather than applying — nothing goes onto the canvas unread. */}
              {hasParkedGeneration && !aiOpen && (
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title={t("diagrams.ai.apply")}
                  aria-label={t("diagrams.ai.apply")}
                  onClick={() => setAiOpen(true)}
                >
                  <AiSparkles size={14} />
                </button>
              )}
              <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
                {openTitle || (
                  <span className="italic text-[var(--cf-text-muted)]">
                    {t("diagrams.untitled")}
                  </span>
                )}
              </span>
              {/* Before the save status, and that order is the point: "where this document lives"
                  is the fact the status is *about* for a linked diagram — saving it writes a file
                  in somebody's working tree. A diagram made in the app has no chip at all. */}
              {originPath && activeId && (
                <LinkedFileChip
                  diagramId={activeId}
                  path={originPath}
                  projectId={originProjectId}
                  fileError={fileError}
                  conflict={fileConflict === activeId}
                  schema={isSchema}
                />
              )}
              {status && (
                <span className="shrink-0 text-[10.5px] text-[var(--cf-text-muted)]">{status}</span>
              )}
              {/* An archify map has no editor toolbar to carry the export button the other two
                  formats put in theirs, so it lives here, at the end of the bar. */}
              {isArchify && !compare && <ArchifyRefineControls diagramId={activeId} title={openTitle} />}
              {isArchify && compare && (
                <button
                  type="button"
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--cf-accent-line)] bg-[var(--cf-accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--cf-accent)]"
                  title={t("diagrams.compareExit")}
                  onClick={() => setCompare(null)}
                >
                  {t("diagrams.compareWith", { title: compare.title || t("diagrams.untitled") })}
                  <X size={11} />
                </button>
              )}
              {isArchify && !compare && (
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title={t("diagrams.compare")}
                  aria-label={t("diagrams.compare")}
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    openCompareMenu({ x: box.left, y: box.bottom + 4 });
                  }}
                >
                  <GitCompare size={14} />
                </button>
              )}
              {isArchify && (
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title={t("archify.history")}
                  aria-label={t("archify.history")}
                  onClick={() => setHistoryOpen(true)}
                >
                  <History size={14} />
                </button>
              )}
              {isArchify && (
                <button
                  type="button"
                  className={ICON_BUTTON}
                  title={t("diagrams.export")}
                  aria-label={t("diagrams.export")}
                  onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    openArchifyExportMenu({ x: box.left, y: box.bottom + 4 });
                  }}
                >
                  <Download size={14} />
                </button>
              )}
            </header>
            {/* Keyed on the diagram, so switching from one to another rebuilds the frame rather
                than reusing an editor that already holds the previous document. draw.io takes its
                document once, at `init`, and has no "replace everything" that also resets the undo
                history — which a different diagram must. */}
            {/* `relative`, because the AI panel positions itself against this box — the editor
                pane — rather than against the window. Dragging it can then be clamped to the canvas
                it is written about. */}
            <div className="relative min-h-0 flex-1">
              {/* The one place the format decides anything. The three editors take the same
                  callbacks and write through the same store; what differs is the dialect they
                  read — see `types/diagrams.ts`. The schema workbench carries its own toolbar, so
                  it needs no `onExport`; draw.io's and Excalidraw's open this view's menu from a
                  button in their own toolbars. An archify map is not edited here at all — it is
                  shown, and its export button is in the bar above. Anything else is a drawing:
                  that was the only format before there were two. */}
              {isArchify ? (
                <ArchifyViewer
                  key={activeId}
                  diagramId={activeId}
                  title={openTitle || t("diagrams.untitled")}
                  compareWith={compare?.doc ?? null}
                />
              ) : isSchema ? (
                <Suspense fallback={<ViewSkeleton />}>
                  <DbmlWorkbench
                    key={activeId}
                    diagramId={activeId}
                    onSaveAsTemplate={schemaSaveAsTemplate}
                    onAskAi={schemaAskAi}
                    onOlderVersions={schemaOlderVersions}
                  />
                </Suspense>
              ) : isMermaid ? (
                <Suspense fallback={<ViewSkeleton />}>
                  <MermaidEditor
                    key={activeId}
                    diagramId={activeId}
                    onSaveAsTemplate={saveAsTemplate}
                    onHistory={() => setHistoryOpen(true)}
                    onAskAi={() => setAiOpen(true)}
                  />
                </Suspense>
              ) : isWhiteboard ? (
                <Suspense fallback={<ViewSkeleton />}>
                  <ExcalidrawEditor
                    key={activeId}
                    diagramId={activeId}
                    onSaveAsTemplate={saveAsTemplate}
                    onExport={openExportMenu}
                    onAskAi={() => setAiOpen(true)}
                    onHistory={() => setHistoryOpen(true)}
                  />
                </Suspense>
              ) : (
                <DrawioFrame
                  key={activeId}
                  diagramId={activeId}
                  onSaveAsTemplate={saveAsTemplate}
                  onExport={openExportMenu}
                  onAskAi={() => setAiOpen(true)}
                  onHistory={() => setHistoryOpen(true)}
                />
              )}
              {/* Keyed on the diagram for the same reason the frame above it is, and told which
                  one it is drawing for rather than reading "whatever is open" when its answer
                  lands. Without the key, an instruction typed about one diagram — and the busy
                  chrome around it — would straddle a switch to the next; without `diagramId`, a
                  generation could only ever be applied to the diagram that happened to be open
                  when it came back. */}
              {aiOpen && !isArchify && (
                <DiagramAiPanel
                  key={activeId}
                  diagramId={activeId}
                  onClose={() => setAiOpen(false)}
                />
              )}
            </div>
          </>
        )}
      </div>

      {exportMenu && (
        <ContextMenu
          x={exportMenu.x}
          y={exportMenu.y}
          items={exportMenu.items}
          onClose={() => setExportMenu(null)}
        />
      )}

      {optionsFor && <ExportImageModal format={optionsFor} onClose={() => setOptionsFor(null)} />}

      {historyOpen && activeId && (
        <VersionHistoryModal
          title={activeTitle}
          listVersions={() => diagramsListVersions(activeId)}
          readVersion={(versionId) => diagramsVersionContent(versionId)}
          deleteVersion={(versionId) => diagramsDeleteVersion(versionId)}
          clearVersions={() => diagramsClearVersions(activeId)}
          // Through `editDoc` and then `flush`, not a direct write: `editDoc` is what the draw.io
          // frame is reloaded from, and `flush` is what records the pre-restore drawing as a
          // version on the way past. See the same pair in `NoteEditor`.
          onRestore={async (doc) => {
            useDiagramsStore.getState().editDoc(doc);
            await useDiagramsStore.getState().flush();
            await useDiagramsStore.getState().openDiagram(activeId);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

/**
 * Where a linked diagram's document actually lives, and the way to stop it living there.
 *
 * Drawn only for a diagram with an `origin_path`, which is only ever a schema opened from a
 * repository. It exists because the bridge is otherwise invisible and its consequence is not:
 * editing here writes a file in a working tree, and a user who does not know that is a user
 * surprised by a dirty repository. So the chip is a statement of what saving does, and the tooltip
 * spells it out.
 *
 * **Warning-coloured when the file could not be read** — which is not a failure and is usually a
 * branch that does not have that schema. The diagram stays open on what it last read, and saying
 * so is better than either a toast (about something the user did not do) or silence (which would
 * let them believe the file they are looking at is on disk).
 *
 * Clicking it offers exactly one thing: cutting the link. Not "sync now", because there is nothing
 * a button could do that opening the diagram does not already do; and not "open the file", because
 * this window may be a satellite with no editor in it.
 */
function LinkedFileChip({
  diagramId,
  path,
  projectId,
  fileError,
  conflict,
  schema,
}: {
  diagramId: string;
  path: string;
  projectId: string;
  fileError: string;
  /** The file changed on disk under an unsaved edit — the save is waiting on the user's answer. */
  conflict: boolean;
  /** A DBML diagram, which can be compared with the file rather than only reloaded or overwritten. */
  schema: boolean;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The repository's name as the workspace knows it. Empty for a project that has since been
   *  removed — the link is then dead, which the tooltip says by naming no repository. */
  const repo = useWorkspaceStore(
    (s) =>
      (s.activeWorkspaceId ? s.projectsByWorkspace[s.activeWorkspaceId] : undefined)?.find(
        (p) => p.id === projectId,
      )?.name ?? "",
  );
  const broken = fileError !== "" || conflict;

  const unlink = async () => {
    // `danger: false` — nothing is destroyed by this. The diagram keeps its document, its
    // history and its place; only the syncing stops, and re-linking is the same button in
    // the editor it came from.
    const ok = await confirmAction(t("diagrams.unlinkConfirm", { path }), false);
    if (!ok) return;
    await useDiagramsStore.getState().unlinkFile(diagramId);
    useToastStore.getState().pushToast(t("diagrams.unlinked"), "info");
  };

  return (
    <>
      <button
        type="button"
        onClick={(event) => setMenu({ x: event.clientX, y: event.clientY })}
        title={
          conflict
            ? `${t("editor.diskChanged")} — ${path}`
            : broken
            ? `${fileError}\n${t("diagrams.linkedMissingHint")}`
            : // Without a repository name — a project removed from the workspace since — the "in
              // {repo}" half would read as a sentence with a hole in it. The path alone is still
              // the true and useful half.
              `${repo ? t("diagrams.linkedTo", { path, repo }) : path}\n${t("diagrams.linkedHint")}`
        }
        aria-label={t("diagrams.linked")}
        className={`flex min-w-0 max-w-[280px] shrink items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] transition-colors ${
          broken
            ? "border-[var(--cf-warning)] text-[var(--cf-warning)]"
            : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:border-[var(--cf-accent)] hover:text-[var(--cf-text)]"
        }`}
      >
        {broken ? <FileWarning size={11} className="shrink-0" /> : <GitBranch size={11} className="shrink-0" />}
        {/* The path from the right, which is where a `.dbml` file differs: `db/schema.dbml` and
            `services/billing/db/schema.dbml` share every leading segment and none of the trailing
            ones. `direction: rtl` elides at the *start*, and the isolate keeps the slashes from
            being reordered with it. */}
        <span className="min-w-0 truncate" style={{ direction: "rtl" }}>
          <bdi>{path}</bdi>
        </span>
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            // While a save is waiting on "changed on disk", the chip carries the question's answers.
            ...(conflict
              ? [
                  ...(schema
                    ? [
                        {
                          label: t("editor.diskCompare"),
                          onClick: () => useDiagramsStore.getState().requestCompare(diagramId, "disk"),
                        },
                      ]
                    : []),
                  {
                    label: t("editor.diskReload"),
                    onClick: () => void useDiagramsStore.getState().resolveFileConflict("reload"),
                  },
                  {
                    label: t("editor.diskOverwrite"),
                    danger: true,
                    onClick: () => void useDiagramsStore.getState().resolveFileConflict("overwrite"),
                  },
                ]
              : []),
            { label: t("diagrams.unlink"), danger: true, separated: conflict, onClick: () => void unlink() },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
