import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { GripHorizontal, Maximize2, Minimize2, X } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { DiagramPreview } from "./DiagramPreview";
import { DbmlCanvas } from "../dbml/DbmlCanvas";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { DictationBar, DictationMic, useDictatingHere } from "../dictation/DictationControls";
import { registerDictationSend } from "../../state/dictationStore";
import { diagramsDrawWithAi } from "../../lib/tauri/diagramsCommands";
import { documentOutline, graphToMxGraph, parseAiGraph } from "../../lib/diagrams/aiLayout";
import { isCancellation, newRunId, useAiRunStore } from "../../state/aiRunStore";
import { FORMAT_DBML, FORMAT_EXCALIDRAW, FORMAT_MERMAID } from "../../lib/diagrams/doc";
import { renderMermaid } from "../../lib/diagrams/mermaidRuntime";
import { useThemeStore } from "../../state/themeStore";
import { sceneOutline } from "../../lib/diagrams/excalidraw";
import { pointExcalidrawAtBundledFonts } from "../../lib/diagrams/excalidrawAssets";
import { readLayout } from "../../lib/dbml/layout";
import { EMPTY_SCHEMA, type DbmlSchema } from "../../lib/dbml/types";
import { useDiagramsStore, type DiagramAiResult } from "../../state/diagramsStore";
import { notify } from "../../state/notificationStore";
import { viewOnScreen } from "../../lib/notifyOnScreen";
import { pushErrorToast } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import { buttonClass } from "../common/Button";

/** The routing row this runs under — `AiTask::Diagram` on the Rust side. */
const TASK = "diagram";

/** Where the window opens: inset from the editor's top-right corner. */
const MARGIN = 12;

/**
 * Asks an engine for a diagram to add to the canvas.
 *
 * **A floating window over the editor, not a modal**, for the reason `NoteAiPanel` gives: the
 * instruction is written *about* what is underneath it, and a full-screen dialog covers the one
 * thing the user needs to look at. So there is no backdrop, the editor stays live behind it, and
 * the window can be dragged out of the way by its header.
 *
 * **Nothing is applied until it has been read.** What comes back is validated, laid out, and shown
 * as a summary — how many shapes, and what they say — with an explicit button to put it on the
 * canvas. A generate button on a document somebody cares about is only safe if the answer can be
 * looked at first, and if what it does is *add* rather than replace. It appends: the existing
 * drawing is never overwritten.
 *
 * **Undo is the app's, not the editor's.** Applying a generation replaces the editor's document,
 * which resets draw.io's own undo stack — `⌘Z` will not take it back out. `diagramsStore` keeps the
 * document as it was and the view offers an undo button until the next real edit.
 *
 * **The engine is picked on the `diagram` row**, as in Notes: it routes through that task like
 * every other AI call in the app, and the chip here writes the same row Settings shows
 * (`ChatModelPicker`) — a second door to one setting, not a second setting.
 *
 * **It speaks both of the workspace's dialects.** A drawing's answer is a graph, previewed by
 * `DiagramPreview` and merged as mxGraph cells; a schema's is DBML, previewed by the same canvas
 * the workbench draws on and merged by `mergeDbml`. Which one is asked for is the diagram's own
 * `format`, read below — the window itself is the same window, opened from the same sparkle.
 *
 * **The run is not this component's**, which is the thing that changed. It belongs to the diagram,
 * in `diagramsStore.aiByDiagram`, and this window is a view over that entry — so closing it, going
 * back to the gallery or changing workspace no longer destroys a generation in flight or an answer
 * waiting to be applied. Coming back to the diagram finds both, Stop button included. See
 * `DiagramAiRun`.
 */
export function DiagramAiPanel({ diagramId, onClose }: { diagramId: string; onClose: () => void }) {
  const applyGenerated = useDiagramsStore((s) => s.applyGenerated);
  const settleAiRun = useDiagramsStore((s) => s.settleAiRun);
  /** This diagram's run, and only this diagram's. A stable object reference, so a generation on
   *  another diagram does not re-render this one's window. */
  const run = useDiagramsStore((s) => s.aiByDiagram[diagramId]);
  /** Whether the canvas this window belongs to is actually loaded and is actually this diagram —
   *  the same pair `applyGenerated` checks before it writes, read here so the button can say so
   *  instead of being pressed for nothing. */
  const canApply = useDiagramsStore((s) => s.draft?.id === diagramId);
  const title = useDiagramsStore((s) => s.diagrams.find((d) => d.id === diagramId)?.title ?? "");
  /** The dialect this diagram is written in, which decides what is asked for and how it is shown. */
  const format = useDiagramsStore((s) => s.diagrams.find((d) => d.id === diagramId)?.format ?? "");
  const isSchema = format === FORMAT_DBML;
  /** A whiteboard is asked for the same graph a drawing is; only how it is written out differs. */
  const isWhiteboard = format === FORMAT_EXCALIDRAW;
  /** A Mermaid diagram is asked for its whole source again, which replaces the code. */
  const isMermaid = format === FORMAT_MERMAID;
  const dark = useThemeStore((s) => s.resolved === "dark");
  const t = useT();

  const [instruction, setInstruction] = useState("");
  /** Whether the preview is drawn at a readable size and scrolled, rather than fitted to the panel.
   *  Reset with every new answer: a zoom that outlived the diagram it was set for would open the
   *  next generation halfway down a picture nobody has seen the top of yet. */
  const [zoomed, setZoomed] = useState(false);
  const busy = run?.status === "running";
  /** The validated answer, waiting to be applied. `null` until one arrives. */
  const result = run?.status === "ready" ? run.result : null;
  /**
   * The generated DBML, parsed, for the preview.
   *
   * Held here rather than in the store, and re-derived on mount: the store keeps the *document*,
   * which is the thing that has to survive this window being closed. A parsed schema is a
   * derivative of it and re-parsing costs a millisecond, while storing it would put a whole model
   * into a map that outlives every workspace switch.
   */
  const [preview, setPreview] = useState<DbmlSchema>(EMPTY_SCHEMA);
  useEffect(() => {
    if (result?.format !== "dbml") {
      setPreview(EMPTY_SCHEMA);
      return;
    }
    let cancelled = false;
    void import("../../lib/dbml/parse").then((module) => {
      if (!cancelled) setPreview(module.parseDbml(result.dbml));
    });
    return () => {
      cancelled = true;
    };
  }, [result]);

  /** The generated Mermaid, drawn, for the preview — re-rendered on mount like the DBML above. */
  const [mermaidSvg, setMermaidSvg] = useState("");
  useEffect(() => {
    if (result?.format !== "mermaid") {
      setMermaidSvg("");
      return;
    }
    let cancelled = false;
    renderMermaid(result.source, dark).then(
      (svg) => !cancelled && setMermaidSvg(svg),
      () => !cancelled && setMermaidSvg(""),
    );
    return () => {
      cancelled = true;
    };
  }, [result, dark]);
  const mermaidPreview = useMemo(() => ({ __html: mermaidSvg }), [mermaidSvg]);

  const panel = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  /** Null until the window is dragged: it sits at its default corner, laid out by the browser, so
   *  a pane resize keeps it in the corner instead of stranding it at coordinates from a wider one. */
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  /** Keeps the window inside the editor pane. Called while dragging and whenever the pane resizes. */
  const clamp = useCallback((x: number, y: number) => {
    const element = panel.current;
    const parent = element?.offsetParent as HTMLElement | null;
    if (!element || !parent) return { x, y };
    const maxX = Math.max(0, parent.clientWidth - element.offsetWidth);
    const maxY = Math.max(0, parent.clientHeight - element.offsetHeight);
    return { x: Math.min(Math.max(0, x), maxX), y: Math.min(Math.max(0, y), maxY) };
  }, []);

  useLayoutEffect(() => {
    const parent = panel.current?.offsetParent as HTMLElement | null;
    if (!parent || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setPos((current) => (current ? clamp(current.x, current.y) : null));
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, [clamp]);

  const onDragStart = (event: React.PointerEvent<HTMLDivElement>) => {
    const element = panel.current;
    if (!element || event.button !== 0) return;
    // Never from a control inside the header. `setPointerCapture` retargets the rest of the gesture
    // to the element that took it — the `click` included — so a header that captures on every
    // pointerdown swallows its own close button's click.
    if ((event.target as Element).closest("button")) return;
    drag.current = { dx: event.clientX - element.offsetLeft, dy: event.clientY - element.offsetTop };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onDragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setPos(clamp(event.clientX - drag.current.dx, event.clientY - drag.current.dy));
  };

  const onDragEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  useEffect(() => {
    setZoomed(false);
  }, [run?.runId]);

  useEffect(() => {
    // Escape closes even mid-generation, and so does the ✕ — both used to be refused while busy.
    // They were, back when closing this window was the same thing as throwing the run away; now
    // the run lives on the diagram, so leaving is just leaving. The Stop button is what stops it,
    // and it is here again the moment the window is re-opened.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The model menu owns Escape first: dismissing the list of engines must not close the
      // window with the instruction in it.
      if (document.querySelector('[role="menu"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const submit = async () => {
    if (!instruction.trim() || busy) return;
    const state = useDiagramsStore.getState();
    const draft = state.draft;
    // The window is drawn over an open diagram, so these disagree only when the store moved
    // underneath it — a workspace switched from the palette while the instruction was being
    // typed. Refusing beats generating an outline of one drawing into another.
    if (draft?.id !== diagramId) return;
    const id = newRunId("diagram-ai");
    // The stamp, taken before the first await and quoted by everything below rather than re-read
    // at the end: a run that outlives the screen it was started from — which every one of these
    // now can — has to be able to say which workspace's diagram it drew into. `startAiRun` is also
    // what refuses a second run on this diagram, so nothing is dispatched until it has agreed.
    const started = state.startAiRun(diagramId, id);
    if (!started) return;
    const workspaceId = started.workspaceId;
    /**
     * Whether a toast still has an audience.
     *
     * A toast is for the workspace you are standing in. This run can finish minutes after the user
     * walked away from it, and a red bar over another workspace about a diagram they cannot see
     * from there is noise — the notification carries `workspaceId` and is the channel that can
     * take them back. The store's own workspace is what is compared, never the active one: that is
     * the value that changed underneath us.
     */
    const stillInWorkspace = () => useDiagramsStore.getState().workspaceId === workspaceId;
    /** The diagram is the one open, on screen: the result (or the failure's toast) is seen there. */
    const watching = () =>
      stillInWorkspace() && useDiagramsStore.getState().activeId === diagramId && viewOnScreen("diagrams");
    /** The answer, if one arrives. Parked against the diagram in the `finally`. */
    let answer: DiagramAiResult | null = null;
    useAiRunStore.getState().start(id, {
      kindKey: isSchema ? "diagrams.ai.runKindSchema" : "diagrams.ai.runKind",
      detail: title,
      workspaceId,
      // Which makes the status-bar row clickable from anywhere: `followTarget` crosses into the
      // workspace above and opens this diagram. Without it the row could only say a run existed.
      target: { view: "diagrams", select: { kind: "diagram", id: diagramId } },
    });
    try {
      const raw = await diagramsDrawWithAi({
        title,
        // For a drawing: labels, never the document — see `documentOutline`, and `sceneOutline` for
        // a whiteboard. For a schema: the DBML itself, minus the layout comment, because DBML *is*
        // names and there is no geometry in it to spend the engine's context on.
        // For Mermaid: the source itself, which is what the answer has to be a new version of.
        outline: isMermaid
          ? draft.doc
          : isSchema
          ? readLayout(draft.doc).source
          : isWhiteboard
            ? sceneOutline(draft.doc)
            : documentOutline(draft.doc),
        instruction: instruction.trim(),
        format,
        runId: id,
        workspaceId,
      });
      const parsed = isMermaid
        ? await validateMermaid(raw, dark)
        : isSchema
          ? await validateDbml(raw)
          : asDrawing(parseAiGraph(raw));
      if ("error" in parsed) {
        // A model answering with something unusable is an ordinary outcome, so it is a message in
        // the panel rather than a thrown error: the instruction is still there to be adjusted.
        //
        // **Recorded in the bell all the same**, which it was not: the toast is the only place this
        // was ever said, and a toast is gone in seconds. A run that spent tokens and drew nothing is
        // exactly what the bell is for — and leaving it out made the two ways this can fail behave
        // differently for no reason a user could see. The reason travels in `detail`, because "could
        // not draw the diagram" on its own does not say whether to retry or to reword.
        const seen = watching();
        if (seen) pushErrorToast(t(`diagrams.ai.error.${parsed.error}`));
        notify({
          source: "diagrams",
          titleKey: "notifications.diagramDrawFailed",
          target: { view: "diagrams", select: { kind: "diagram", id: diagramId } },
          status: "error",
          detail: `${title} · ${t(`diagrams.ai.error.${parsed.error}`)}`,
          workspaceId,
          seenHere: seen,
        });
        return;
      }
      answer = parsed.result;
      notify({
        source: "diagrams",
        titleKey: "notifications.diagramDrawn",
        target: { view: "diagrams", select: { kind: "diagram", id: diagramId } },
        status: "success",
        detail: title,
        workspaceId,
        seenHere: watching(),
      });
    } catch (error) {
      // Stopping it yourself is not a failure worth a red toast.
      if (!isCancellation(error)) {
        const seen = watching();
        if (seen) pushErrorToast(String(error));
        notify({
          source: "diagrams",
          titleKey: "notifications.diagramDrawFailed",
          target: { view: "diagrams", select: { kind: "diagram", id: diagramId } },
          status: "error",
          detail: title,
          workspaceId,
          seenHere: seen,
        });
      }
    } finally {
      useAiRunStore.getState().finish(id);
      // Into the store, not into this component: by now the window may well be gone — closed,
      // left behind by a trip to the gallery, unmounted by a workspace switch — and `setResult`
      // on an unmounted panel is how a finished generation used to disappear while its
      // notification went on claiming it existed. `settleAiRun` files it against the diagram, or
      // clears the slot when there is nothing to keep.
      useDiagramsStore.getState().settleAiRun(diagramId, id, answer);
    }
  };

  const apply = async () => {
    if (run?.status !== "ready" || !canApply) return;
    // Each dialect is handed the document its own merge understands. For a drawing, the id prefix
    // is what keeps a generated shape from landing on a hand-drawn one with the same name —
    // draw.io's merge matches on id, and a collision replaces silently. Timestamped rather than
    // counted, so two generations in one session cannot collide with each other either. A schema
    // needs no such prefix: `mergeDbml` matches on declared *names*, and a name that already exists
    // is a table the user has already written, which is exactly the one not to overwrite. A
    // whiteboard needs none either: Excalidraw gives every converted element a fresh id, and the
    // converter is loaded here rather than with this panel because it brings the editor with it —
    // already in memory by now, since a whiteboard is open.
    const result = run.result;
    if (isWhiteboard) pointExcalidrawAtBundledFonts();
    const doc =
      result.format === "mermaid"
        ? result.source
        : result.format === "dbml"
        ? result.dbml
        : isWhiteboard
          ? (await import("../../lib/diagrams/excalidrawGraph")).graphToExcalidraw(result.graph)
          : graphToMxGraph(result.graph, `ai${Date.now().toString(36)}_`);
    const landed = applyGenerated(diagramId, doc);
    // Nothing is consumed until it is actually on the canvas. This window can be up over a diagram
    // whose document has not arrived yet — `openDiagram` sets `activeId` at once and fetches the
    // row afterwards, which is precisely the state following one of these notifications in from
    // another workspace lands in, and the header's own button can open this window during it. In
    // that gap `applyGenerated` writes nothing; dropping the entry anyway would throw away the
    // generation the user came back for and close the only window that could say so.
    if (!landed) return;
    // Consumed: it is on the canvas now, and the undo button in the header is what takes it back
    // out. Addressed by run id so this cannot clear a generation started since.
    settleAiRun(diagramId, run.runId, null);
    onClose();
  };

  // «Dictar» drawn in the window's own footer, like the chat composers — the floating pill sat over
  // the window's edge and read as something stuck on top of it (user report). Stop-and-send is
  // Generate, run from the render that holds the transcript.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => registerDictationSend(field.current, () => void submitRef.current()), []);
  const dictating = useDictatingHere(field);

  return (
    <div
      ref={panel}
      data-tour="diagrams-ai"
      // Wider than it was: the window now carries a rendered preview, and 340px of it was a
      // picture too small to answer the question it exists to answer.
      className="absolute z-30 w-[392px] overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow)]"
      style={pos ? { left: pos.x, top: pos.y } : { right: MARGIN, top: MARGIN }}
    >
      <div
        className="flex cursor-grab items-center gap-2 border-b border-[var(--cf-border)] px-2.5 py-1.5 text-[11px] text-[var(--cf-accent)] active:cursor-grabbing"
        onPointerDown={onDragStart}
        onPointerMove={onDragMove}
        onPointerUp={onDragEnd}
        onPointerCancel={onDragEnd}
      >
        <GripHorizontal size={12} className="text-[var(--cf-text-muted)]" />
        <AiSparkles size={12} />
        <span className="flex-1 font-medium">{t("diagrams.ai.title")}</span>
        {/* Not disabled while busy — see the Escape handler for why closing is no longer the same
            thing as abandoning the run. */}
        <button
          type="button"
          onClick={onClose}
          aria-label={t("diagrams.close")}
          className="text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex flex-col gap-2 p-2.5">
        <textarea
          data-ai-input="inline"
          ref={field}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter breaks the line. A one-line instruction is the common case
            // and reaching for a button for it is a step too many. Not mid-composition (an IME's Enter).
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void submit();
            }
          }}
          rows={3}
          autoFocus
          disabled={busy}
          placeholder={t(
            isMermaid ? "diagrams.ai.mermaidPlaceholder" : isSchema ? "diagrams.ai.dbmlPlaceholder" : "diagrams.ai.placeholder",
          )}
          className="w-full resize-none rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 py-1.5 text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-muted)] focus:border-[var(--cf-accent)] disabled:opacity-60"
        />

        {result && (
          <div className="flex flex-col gap-1.5 rounded-md border border-[var(--cf-border)] bg-[var(--cf-field)] p-2">
            <div className="flex items-center gap-1.5">
              <span className="flex-1 truncate text-[10.5px] font-medium uppercase tracking-wide text-[var(--cf-text-muted)]">
                {result.format === "mermaid"
                  ? t("diagrams.ai.previewMermaid", { kind: mermaidKind(result.source) })
                  : result.format === "dbml"
                  ? t("diagrams.ai.previewSchema", {
                      tables: String(preview.tables.length),
                      refs: String(preview.refs.length),
                    })
                  : t("diagrams.ai.preview", {
                      shapes: String(result.graph.nodes.length),
                      arrows: String(result.graph.edges.length),
                    })}
              </span>
              <button
                type="button"
                onClick={() => setZoomed((on) => !on)}
                title={t(zoomed ? "diagrams.ai.previewFit" : "diagrams.ai.previewZoom")}
                aria-label={t(zoomed ? "diagrams.ai.previewFit" : "diagrams.ai.previewZoom")}
                className="shrink-0 text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
              >
                {zoomed ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              </button>
            </div>
            {/* **The picture, not the list of labels.** This is the moment the decision is made,
                and "did it understand the question?" is a question about the shape of the thing —
                where it branches, what ended up inside the boundary, which way the arrow points.
                It is `layoutGraph`'s own output, so what is drawn here is what lands on the canvas.

                Fitted by default and scrolled at a readable size behind the button above: a
                fifteen-node diagram fitted into a 340px panel has legible geometry and illegible
                text, and both halves are worth being able to look at. */}
            <div
              className={`rounded border border-[var(--cf-border)] bg-[var(--cf-surface)] ${
                zoomed ? "max-h-[260px] overflow-auto p-1" : "h-[168px] p-1"
              }`}
            >
              {result.format === "mermaid" ? (
                // The same renderer the editor draws with, so this is what the code will look like.
                <div
                  className={
                    zoomed
                      ? "cf-mermaid-preview [&>svg]:!max-w-none"
                      : "cf-mermaid-preview flex h-full w-full items-center justify-center [&>svg]:!h-full [&>svg]:!max-w-full"
                  }
                  dangerouslySetInnerHTML={mermaidPreview}
                />
              ) : result.format === "dbml" ? (
                // The same canvas the workbench draws on, read-only and un-selectable: a preview
                // rendered by a second renderer would be a picture of something other than what
                // Add-to-canvas is about to produce.
                <DbmlCanvas
                  schema={preview}
                  positions={{}}
                  selected={null}
                  onSelect={() => {}}
                  mode="keys"
                  density="compact"
                  className="h-full w-full"
                />
              ) : (
                <DiagramPreview
                  graph={result.graph}
                  zoom={zoomed ? 0.62 : undefined}
                  className={zoomed ? "block" : "h-full w-full"}
                />
              )}
            </div>
          </div>
        )}

        {dictating ? (
          <div className="flex min-h-[26px] items-center">
            <DictationBar />
          </div>
        ) : (
        <div className="flex min-h-[26px] items-center gap-2">
          <div className="min-w-0 flex-1">
            <ChatModelPicker task={TASK} liveModel={null} chatActive={false} />
          </div>

          {!busy && <DictationMic field={field} className="h-6 w-6" iconSize={13} />}
          {busy ? (
            <>
              <ThinkingOrb size="sm" />
              {/* Re-attachable: `run` comes from the store, so this button is here again when the
                  window is re-opened over a diagram whose generation is still going. It was the
                  only stop control this run ever had, and it used to leave with the panel. */}
              <button
                type="button"
                onClick={() => run && void useAiRunStore.getState().cancel(run.runId)}
                className="rounded-md border border-[var(--cf-field-border)] px-2 py-1 text-[11px] text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)]"
              >
                {t("diagrams.ai.cancel")}
              </button>
            </>
          ) : result ? (
            <>
              {/* The way past an answer you do not want. It matters now that the answer outlives
                  the window: closing and re-opening used to be how you got the Generate button
                  back, and that is exactly the gesture that must no longer throw the result away.
                  Generating again takes this diagram's slot, which is what discards it. */}
              <button
                type="button"
                onClick={() => void submit()}
                disabled={!instruction.trim()}
                className="rounded-md border border-[var(--cf-field-border)] px-2 py-1 text-[11px] text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)] disabled:opacity-40"
              >
                {t("diagrams.ai.generate")}
              </button>
              <button
                type="button"
                onClick={() => void apply()}
                // Off while the document it would draw into has not arrived. `openDiagram` sets
                // `activeId` at once and fetches the row afterwards, and following one of these
                // notifications in from another workspace lands squarely in that gap — where
                // `applyGenerated` writes nothing and returns false. A button that silently does
                // nothing reads as a broken generation; a disabled one reads as "not yet", which is
                // what it is, and it becomes live on its own a moment later.
                disabled={!canApply}
                className={buttonClass({ variant: "primary", size: "sm" })}
              >
                {t(isMermaid ? "diagrams.ai.applyMermaid" : "diagrams.ai.apply")}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => void submit()}
              disabled={!instruction.trim()}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {t("diagrams.ai.generate")}
            </button>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

/**
 * `parseAiGraph`'s answer in the shape the panel works in.
 *
 * The graph parser predates there being two dialects and returns `{ graph }`; everything downstream
 * now takes a tagged `DiagramAiResult`. Tagging it here rather than changing `parseAiGraph` keeps
 * the layout module — which knows nothing about diagrams having formats — unaware of it still.
 */
function asDrawing(
  parsed: ReturnType<typeof parseAiGraph>,
): { result: DiagramAiResult } | { error: "empty" | "json" | "nodes" } {
  return "error" in parsed ? parsed : { result: { format: "mxgraph", graph: parsed.graph } };
}

/**
 * The generated DBML, checked before it is offered.
 *
 * The same contract `parseAiGraph` has for the drawing dialect: a discriminated result, never a
 * throw, with an error key the panel can turn into a sentence. Nothing reaches the canvas that has
 * not been through the *real* parser first — an unparseable schema appended to a working one takes
 * the working one down with it, since DBML is all-or-nothing.
 */
async function validateDbml(
  raw: string,
): Promise<{ result: DiagramAiResult } | { error: "empty" | "dbml" | "tables" }> {
  const text = raw.trim();
  if (!text) return { error: "empty" };
  const { parseDbml } = await import("../../lib/dbml/parse");
  const parsed = parseDbml(text);
  if (parsed.error) return { error: "dbml" };
  if (parsed.tables.length === 0 && parsed.enums.length === 0) return { error: "tables" };
  return { result: { format: "dbml", dbml: text } };
}

/**
 * The generated Mermaid, checked before it is offered: the reply with any fence taken off, and
 * rendered once by the real renderer — what will not draw is not offered. Same contract as
 * `validateDbml`.
 */
async function validateMermaid(raw: string, dark: boolean): Promise<{ result: DiagramAiResult } | { error: "empty" | "mermaid" }> {
  const text = raw
    .trim()
    .replace(/^```[\w-]*\n/, "")
    .replace(/\n?```$/, "")
    .trim();
  if (!text) return { error: "empty" };
  try {
    await renderMermaid(text, dark);
  } catch {
    return { error: "mermaid" };
  }
  return { result: { format: "mermaid", source: `${text}\n` } };
}

/** The diagram's type as its source declares it — the first word of the first line that is not a comment. */
function mermaidKind(source: string): string {
  const line = source.split("\n").find((each) => each.trim() && !each.trim().startsWith("%%")) ?? "";
  return line.trim().split(/\s+/)[0] || "Mermaid";
}
