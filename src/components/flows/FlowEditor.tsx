import "@xyflow/react/dist/style.css";
import "./flows.css";

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type EdgeTypes,
  type NodeChangeset,
  type NodeTypes,
} from "@xyflow/react";
import { ChevronDown, ClipboardPaste, Copy, CopyPlus, Globe, History, KeyRound, Layers, Map as MapIcon, MoreHorizontal, Network, Palette, PanelTop, Pencil, Pin, PinOff, Play, Plus, Power, Redo2, Scan, Scissors, ScrollText, Search, Settings2, ShieldAlert, Square, StepForward, StickyNote, Trash2, Undo2, Users, X, ZoomIn, ZoomOut } from "lucide-react";
import { AiSparkles } from "../common/AiGlyph";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { Button, iconButtonClass } from "../common/Button";
import { Segmented } from "../common/Segmented";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { VersionHistoryModal } from "../common/VersionHistoryModal";
import { toolbarClass } from "../common/recipes";
import {
  CanvasActionsContext,
  FlowEdgeView,
  FlowNodeView,
  NoteNodeView,
  type CanvasActions,
  type CfNode,
  type FlowCanvasNode,
  type NoteNode,
} from "./FlowNodes";
import { NodePalette } from "./NodePalette";
import { FlowAiPanel } from "./FlowAiPanel";
import { FlowShareDialog, ShareConflictDialog } from "./FlowShareDialog";
import { useFlowShareStore } from "../../state/flowShareStore";
import { FlowSettingsDialog } from "./FlowSettingsDialog";
import { ExecutionsView } from "./ExecutionsView";
import { FlowTestsView } from "./FlowTestsView";
import { RunLog } from "./RunLog";
import { NODE_STATUS_KEY, formatDuration, itemsLabel, nodeTime } from "./runFormat";
import {
  addNode,
  addNote,
  autoLayout,
  baseOutputCount,
  colorNotes,
  connect,
  connectionKey,
  connectionProblem,
  copyFragment,
  freshParams,
  hasErrorOutput,
  inputCount,
  moveElements,
  noteColor,
  outputCount,
  parseSpec,
  pasteFragment,
  serializeSpec,
  portLabels,
  portText,
  removeElements,
  renameNode,
  setNodeDisabled,
  updateNote,
  type FlowConnection,
  type FlowFragment,
  type FlowSpec,
} from "../../lib/flows/spec";
import {
  flowsClearVersions,
  flowsDeleteVersion,
  flowsListVersions,
  flowsVersionContent,
  type FlowNodeDescriptor,
  flowsPublishedNodes,
  flowsDebugResume,
  flowsMissingPrograms,
} from "../../lib/tauri/flowsCommands";
import { diffSpecs } from "../../lib/flows/diff";
import { useConnectors } from "../../lib/flows/connectorList";
import { nodeIssues } from "../../lib/flows/nodeIssues";
import { paletteEntries, publishedEntries, serviceOf, type PaletteEntry, type PublishedNode } from "../../lib/flows/paletteEntries";
import type { TranslationKey } from "../../lib/i18n/translations";
import { useFlowRunsStore, type FlowPause } from "../../state/flowRunsStore";
import { useFlowVaultStore } from "../../state/flowVaultStore";
import { useFlowsStore } from "../../state/flowsStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useLanguageStore, useT } from "../../state/languageStore";
import { promptAction } from "../../state/promptStore";
import { pushErrorToast } from "../../state/toastStore";
import { useLiveNow } from "../../lib/useLiveNow";
import { useUiStore } from "../../state/uiStore";
import { chordLabel, isModClick, isTypingTarget } from "../../lib/keys";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isShiftedZero } from "../../lib/shortcutCatalog/docs";
import { bindingFor, useShortcutsStore } from "../../state/shortcutsStore";
import { familyColor } from "../../lib/flows/nodeIcons";
import { DRAG_THRESHOLD } from "../../lib/pointerDrag";

const NODE_TYPES: NodeTypes = { cf: FlowNodeView, note: NoteNodeView };
const EDGE_TYPES: EdgeTypes = { cf: FlowEdgeView };

/**
 * React Flow's keys, all off while Flujos is not on screen — these four, and `deleteKeyCode`, which
 * its own prop switches off.
 *
 * It listens for them on `window` and `document`, not on its pane, and this view stays mounted while
 * hidden — so a canvas nobody could see still answered the keyboard everywhere else in the app.
 * Backspace pressed outside a text field in another view deleted the nodes left selected here, and
 * Space-to-pan swallowed the spaces typed into any editable it did not recognise as a field.
 */
const KEYS_OFF_SCREEN = {
  panActivationKeyCode: null,
  selectionKeyCode: null,
  multiSelectionKeyCode: null,
  zoomActivationKeyCode: null,
} as const;

/** The node inspector and its form arrive the first time a node is opened. */
const NodeInspector = lazy(() => import("./NodeInspector"));

/** Statuses after which a node's output counts are real. */
const HAS_OUTPUT = new Set(["success", "error", "pinned", "reused", "disabled"]);

/** How far a paste lands from what was copied, per paste — so three pastes are three visible copies
 *  rather than one stack. */
const PASTE_STEP = 40;

/** What was last copied, across flows. The system clipboard gets a JSON copy too, for pasting into a
 *  note or a message; the canvas never reads it back — on macOS that read puts a native "Paste"
 *  prompt on screen, which is not what ⌘V on a canvas should do. */
let clipboard: { fragment: FlowFragment; pastes: number } | null = null;

/** A descriptor for a type this build does not know — a row Rust would refuse, so only reachable
 *  from a hand-edited database. Drawn plain, rather than left out, so it can be seen and deleted. */
const unknownDescriptor = (typeId: string): FlowNodeDescriptor => ({
  typeId,
  family: "logic",
  icon: "box",
  inputs: 1,
  outputs: 1,
  inputLabels: [],
  outputLabels: [],
  milestone: 1,
  params: [],
  group: "",
});

/** Port names: a digit or a letter is shown as itself, a user's name as written, a word through the
 *  translations — `portText`. */
const portLabel = (label: string, t: ReturnType<typeof useT>) => portText(label, (key) => t(key as TranslationKey));

/** A selection with React Flow's select changes applied — the same set back when nothing moved. */
function applySelects(before: Set<string>, selects: { id: string; selected: boolean }[]): Set<string> {
  const next = new Set(before);
  for (const { id, selected } of selects) {
    if (selected) next.add(id);
    else next.delete(id);
  }
  const same = next.size === before.size && [...next].every((id) => before.has(id));
  return same ? before : next;
}

/**
 * The canvas of the open flow. Lazy: this module is the only one that imports @xyflow/react, so the
 * library arrives the first time a flow is opened rather than with the app.
 */
export function FlowEditor() {
  const draftId = useFlowsStore((s) => s.draft?.id ?? null);
  if (!draftId) return null;
  // Keyed by the flow, so selection, measurements and the viewport start over with each one.
  return (
    <ReactFlowProvider key={draftId}>
      <Editor />
    </ReactFlowProvider>
  );
}

function Editor() {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const spec = useFlowsStore((s) => s.draft?.spec ?? null);
  const draftId = useFlowsStore((s) => s.draft?.id ?? "");
  const dirty = useFlowsStore((s) => s.draft?.dirty ?? false);
  const saving = useFlowsStore((s) => s.saving);
  const savedAt = useFlowsStore((s) => s.savedAt);
  const catalog = useFlowsStore((s) => s.catalog);
  const catalogMap = useFlowsStore((s) => s.catalogMap);
  const connectors = useConnectors();
  // What an unfinished node is missing — its credential checked against the workspace's.
  const credentials = useFlowVaultStore((s) => s.credentials);
  const credentialIds = useMemo(() => new Set(credentials.map((c) => c.id)), [credentials]);
  // Flows published as nodes («Mis nodos»), read again whenever the workspace's flows change.
  const workspaceForPalette = useWorkspaceStore((s) => s.activeWorkspaceId);
  const flowsVersion = useFlowsStore((s) => s.flows.map((flow) => `${flow.id}:${flow.version}`).join(","));
  const [published, setPublished] = useState<PublishedNode[]>([]);
  useEffect(() => {
    if (!workspaceForPalette) return;
    let alive = true;
    void flowsPublishedNodes(workspaceForPalette)
      .then((rows) => alive && setPublished(rows))
      .catch(() => alive && setPublished([]));
    return () => {
      alive = false;
    };
  }, [workspaceForPalette, flowsVersion]);
  // What the palette lists — node types, and one entry per service in Apps.
  const entries = useMemo(() => {
    const all = paletteEntries(
      catalog,
      connectors,
      (d) => t(`flows.node.${d.typeId}` as TranslationKey),
      (d) => t(`flows.nodeDesc.${d.typeId}` as TranslationKey),
      (typeId, service) => t(`flows.appDesc.${typeId}.${service}` as TranslationKey),
      (label) => (language === "es" ? label.es : label.en),
    );
    const mine = publishedEntries(published, catalogMap.get("logic.subflow"), draftId);
    if (mine.length === 0) return all;
    const at = all.findIndex((entry) => entry.descriptor.family === "logic");
    return at < 0 ? [...all, ...mine] : [...all.slice(0, at), ...mine, ...all.slice(at)];
  }, [catalog, connectors, t, language, published, catalogMap, draftId]);
  const meta = useFlowsStore((s) => s.flows.find((flow) => flow.id === s.draft?.id) ?? null);
  const canUndo = useFlowsStore((s) => s.past.length > 0);
  const canRedo = useFlowsStore((s) => s.future.length > 0);
  const { screenToFlowPosition, fitView, setCenter, getZoom, getIntersectingNodes, zoomIn, zoomOut, zoomTo } = useReactFlow();
  const live = useFlowRunsStore((s) => s.current[draftId]);
  const paused = useFlowRunsStore((s) => s.paused[draftId]);
  /** Programs the flow's script nodes name that this computer lacks (a shell, Python, Node), by
   *  node — a flow made on another machine says so before its first run fails on them. */
  const [missing, setMissing] = useState<Map<string, string>>(new Map());
  const specText = useMemo(() => (spec ? serializeSpec(spec) : ""), [spec]);
  useEffect(() => {
    if (!specText) return;
    let live = true;
    const timer = window.setTimeout(() => {
      void flowsMissingPrograms(specText)
        .then((list) => live && setMissing(new Map(list.map((entry) => [entry.nodeId, entry.program]))))
        .catch(() => {});
    }, 600);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [specText]);
  const pins = useFlowRunsStore((s) => s.pins[draftId]);
  const openWaits = useFlowRunsStore((s) => s.waits);
  // The nodes of the run on screen that are parked waiting for someone.
  const waitingNodes = useMemo(
    () => new Set(openWaits.filter((wait) => wait.runId === live?.run.id).map((wait) => wait.nodeId)),
    [openWaits, live?.run.id],
  );
  const inspector = useFlowRunsStore((s) => s.inspector);
  // `activeView` is "flows" in a detached Flujos window too — `AppWindow` writes it there.
  const onScreen = useUiStore((s) => s.activeView === "flows");
  const logOpen = useFlowRunsStore((s) => s.logOpen);
  const pane = useFlowRunsStore((s) => s.pane);
  const running = live?.run.status === "running";
  // Only while the canvas is on screen: it is the only thing that draws this clock.
  const now = useLiveNow(running && onScreen, 500);
  // The AI builder: its window, and a proposal drawn over the canvas as changes until answered.
  const aiRun = useFlowsStore((s) => s.aiByFlow[draftId]);
  const [aiOpen, setAiOpen] = useState(false);
  const share = useFlowShareStore((s) => s.shares[draftId]);
  const [shareDialog, setShareDialog] = useState<"share" | "conflict" | null>(null);
  const proposal = aiRun?.status === "ready" ? aiRun.proposal : null;
  const diff = useMemo(() => (spec && proposal ? diffSpecs(spec, proposal.spec) : null), [spec, proposal]);
  const shown = diff?.shown ?? spec;

  // What this flow ran last, painted on the canvas; and its pins.
  useEffect(() => {
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    if (draftId && workspaceId) void useFlowRunsStore.getState().loadFlow(draftId, workspaceId);
    useFlowRunsStore.getState().openInspector(null);
  }, [draftId]);

  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [edgeSelection, setEdgeSelection] = useState<Set<string>>(() => new Set());
  /** The note whose palette is open — see `CanvasActions.noteColorFor`. */
  const [noteColorFor, setNoteColorFor] = useState<string | null>(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const edgeSelectionRef = useRef(edgeSelection);
  edgeSelectionRef.current = edgeSelection;
  const measured = useRef(new Map<string, { width: number; height: number }>());
  const [measureTick, setMeasureTick] = useState(0);
  /** A note dragged on its own carries what lies wholly inside it — a frame around a group: where
   *  each of those started, and where the note did. */
  const carried = useRef<{ note: string; start: Map<string, [number, number]>; from: [number, number] } | null>(null);
  const [minimap, setMinimap] = useState(() => {
    try {
      return localStorage.getItem("cf.flows.minimap") === "1";
    } catch {
      return false;
    }
  });
  const palette = useFlowsStore((s) => s.palette);
  const setPalette = useFlowsStore((s) => s.setPalette);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  /**
   * How much the toolbar has to give up to fit. Everything in it used to stay at full size, so a
   * narrow editor (the sidebar and the chat open beside it) cut the right end off — the switch and
   * Run went first (user report, 2026-12-07). Narrower, the switch drops its word; narrower still,
   * the save status goes and the editing tools fold into a "⋯" menu. Undo, redo, the assistant and
   * Run always stay.
   */
  const [toolbarWidth, setToolbarWidth] = useState(Infinity);
  const toolbarObserver = useRef<ResizeObserver | null>(null);
  const toolbarRef = useCallback((element: HTMLElement | null) => {
    toolbarObserver.current?.disconnect();
    toolbarObserver.current = null;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setToolbarWidth(entry.contentRect.width));
    observer.observe(element);
    toolbarObserver.current = observer;
  }, []);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);

  const edit = useCallback((next: FlowSpec | null, history = true) => {
    if (next) useFlowsStore.getState().edit(next, { history });
  }, []);
  const current = () => useFlowsStore.getState().draft?.spec ?? null;

  // ---------- nodes and edges, derived from the document ----------

  /** Per-id cache, so an element whose document entry, selection and measurement did not change
   *  keeps its object — which is what lets React Flow skip re-adopting it on every drag frame. */
  const nodeCache = useRef(new Map<string, { key: unknown[]; node: FlowCanvasNode }>());
  const nodes = useMemo<FlowCanvasNode[]>(() => {
    if (!shown) return [];
    const next = new Map<string, { key: unknown[]; node: FlowCanvasNode }>();
    const same = (a: unknown[], b: unknown[]) => a.length === b.length && a.every((v, i) => v === b[i]);
    const out: FlowCanvasNode[] = [];
    for (const item of shown.nodes) {
      const selected = selection.has(item.id);
      const size = measured.current.get(item.id);
      const descriptor = catalogMap.get(item.type);
      // A proposal on screen is not what the last run ran: no run marks over it.
      const record = diff ? undefined : live?.nodes[item.id];
      const pinned = pins?.[item.id] !== undefined;
      const waiting = waitingNodes.has(item.id);
      const mark = diff?.nodes.get(item.id);
      // Only a running node's clock moves; every other node keeps its cached object.
      const time = record ? nodeTime(record, now) : "";
      const lacking = missing.get(item.id);
      const issue = [
        ...(descriptor ? nodeIssues(item, connectors, credentialIds, (label) => (language === "es" ? label.es : label.en), t, descriptor.params.find((p) => p.name === "call")?.default) : []),
        ...(lacking ? [t("flows.missingProgram", { program: lacking })] : []),
      ].join("\n");
      const pausedHere = paused?.nodeId === item.id;
      const key = [item, selected, size, descriptor, language, record, pinned, waiting, mark, time, issue, pausedHere];
      const cached = nodeCache.current.get(item.id);
      if (cached && same(cached.key, key)) {
        out.push(cached.node);
        next.set(item.id, cached);
        continue;
      }
      const d = descriptor ?? unknownDescriptor(item.type);
      const labels = portLabels(item, d);
      const node: CfNode = {
        id: item.id,
        type: "cf",
        position: { x: item.pos[0], y: item.pos[1] },
        selected,
        measured: size,
        data: {
          descriptor: d,
          name: item.name,
          typeLabel: descriptor ? t(`flows.node.${item.type}` as TranslationKey) : item.type,
          disabled: item.disabled === true,
          inputLabels: labels.inputs.map((label) => portLabel(label, t)),
          outputLabels: [
            ...labels.outputs.map((label) => portLabel(label, t)),
            ...(hasErrorOutput(item, descriptor)
              ? [...Array.from({ length: labels.outputs.length === 0 ? baseOutputCount(item, d) : 0 }, () => ""), t("flows.port.error")]
              : []),
          ],
          inputs: inputCount(item, d),
          outputs: outputCount(item, descriptor),
          logo: d.family === "apps" ? serviceOf(item.type, item.params ?? {}) : "",
          errorPort: hasErrorOutput(item, descriptor),
          run: record
            ? {
                status: record.status,
                error: record.error,
                waiting,
                title: waiting
                  ? t("flows.status.waiting")
                  : record.error
                  ? `${t(NODE_STATUS_KEY[record.status])}: ${record.error}`
                  : `${t(NODE_STATUS_KEY[record.status])}${HAS_OUTPUT.has(record.status) ? ` · ${itemsLabel(t, record.itemsOut.reduce((a, b) => a + b, 0))}` : ""}${
                      record.durationMs !== null ? ` · ${formatDuration(record.durationMs)}` : ""
                    }`,
              }
            : null,
          time,
          pinned,
          pinnedTitle: t("flows.inspector.pinned"),
          issue,
          diff: mark,
          diffTitle: mark ? t(`flows.builder.${mark}` as TranslationKey) : "",
          breakpoint: item.settings?.breakpoint === true,
          pausedHere,
        },
      };
      out.push(node);
      next.set(item.id, { key, node });
    }
    for (const note of shown.notes) {
      const selected = selection.has(note.id);
      const size = measured.current.get(note.id);
      const key = [note, selected, size, language, !!diff];
      const cached = nodeCache.current.get(note.id);
      if (cached && same(cached.key, key)) {
        out.push(cached.node);
        next.set(note.id, cached);
        continue;
      }
      const node: NoteNode = {
        id: note.id,
        type: "note",
        position: { x: note.pos[0], y: note.pos[1] },
        width: note.size[0],
        height: note.size[1],
        selected,
        measured: size,
        // Under the nodes: a note annotates the flow, it must never sit on top of a port — nor, as a
        // frame, over what it holds. React Flow lifts a selected element by 1000; a selected note
        // starts that much lower so it lands where it was.
        zIndex: selected ? -1001 : -1,
        data: { text: note.text, placeholder: t("flows.notePlaceholder"), color: noteColor(note), locked: !!diff },
      };
      out.push(node);
      next.set(note.id, { key, node });
    }
    nodeCache.current = next;
    return out;
    // `measureTick` is the signal that `measured` (a ref) changed.
  }, [shown, diff, selection, measureTick, catalogMap, language, t, live, pins, waitingNodes, now, connectors, credentialIds, paused, missing]);

  const edges = useMemo<Edge[]>(
    () =>
      (shown?.connections ?? []).map((c) => {
        const id = connectionKey(c);
        const record = diff ? undefined : live?.nodes[c.from];
        const count = record && HAS_OUTPUT.has(record.status) ? record.itemsOut[c.out] : undefined;
        const source = shown?.nodes.find((n) => n.id === c.from);
        const mark = diff?.connections.get(id);
        const descriptor = source ? catalogMap.get(source.type) : undefined;
        const fromErrorPort = !!source && hasErrorOutput(source, descriptor) && c.out === (descriptor?.outputs ?? 0);
        return {
          id,
          type: "cf",
          source: c.from,
          sourceHandle: `o${c.out}`,
          target: c.to,
          targetHandle: `i${c.in}`,
          selected: edgeSelection.has(id),
          // A proposal is answered from the builder's window, not edited on the canvas.
          deletable: !diff,
          label: count !== undefined && count > 0 ? itemsLabel(t, count) : undefined,
          labelBgPadding: [5, 2] as [number, number],
          labelBgBorderRadius: 4,
          className: `${count ? "has-items" : ""} ${fromErrorPort ? "is-error-edge" : ""} ${mark ? `is-diff-${mark}` : ""}`,
        };
      }),
    [shown, diff, edgeSelection, live, catalogMap, t],
  );

  // A proposal arriving is looked at whole.
  useEffect(() => {
    if (diff) requestAnimationFrame(() => void fitView({ padding: 0.25, maxZoom: 1, duration: 200 }));
    // Once per proposal, not per render of it.
  }, [proposal]);

  // ---------- React Flow's changes, written back into the document ----------

  const onNodesChange = useCallback((changeset: NodeChangeset<FlowCanvasNode>) => {
    const changes = [...changeset];
    const doc = current();
    if (!doc) return;
    const notes = new Set(doc.notes.map((n) => n.id));
    const positions = new Map<string, [number, number]>();
    const sizes = new Map<string, [number, number]>();
    const removeNodes: string[] = [];
    const removeNotes: string[] = [];
    const selects: { id: string; selected: boolean }[] = [];
    let remeasured = false;
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        positions.set(change.id, [Math.round(change.position.x), Math.round(change.position.y)]);
      } else if (change.type === "dimensions" && change.dimensions) {
        const before = measured.current.get(change.id);
        if (!before || before.width !== change.dimensions.width || before.height !== change.dimensions.height) {
          measured.current.set(change.id, { width: change.dimensions.width, height: change.dimensions.height });
          remeasured = true;
        }
        if (change.resizing !== undefined && notes.has(change.id)) {
          sizes.set(change.id, [Math.round(change.dimensions.width), Math.round(change.dimensions.height)]);
        }
      } else if (change.type === "select") {
        selects.push({ id: change.id, selected: change.selected });
      } else if (change.type === "remove") {
        (notes.has(change.id) ? removeNotes : removeNodes).push(change.id);
      }
    }
    // A frame on the move: what it holds keeps its place inside it.
    const carry = carried.current;
    const framed = carry ? positions.get(carry.note) : undefined;
    if (carry && framed) {
      const [dx, dy] = [framed[0] - carry.from[0], framed[1] - carry.from[1]];
      for (const [id, [x, y]] of carry.start) if (!positions.has(id)) positions.set(id, [x + dx, y + dy]);
    }
    let next = doc;
    if (positions.size) next = moveElements(next, positions);
    for (const [id, size] of sizes) next = updateNote(next, id, { size });
    // Frames of a gesture: its undo step was recorded when it started (`checkpoint`).
    if (next !== doc) useFlowsStore.getState().edit(next, { history: false });
    if (removeNodes.length || removeNotes.length) {
      const after = current();
      if (after) useFlowsStore.getState().edit(removeElements(after, { nodes: removeNodes, notes: removeNotes }));
    }
    if (remeasured) setMeasureTick((tick) => tick + 1);
    // Applied to the latest selection rather than to the one the last render saw: a click can land
    // in the same tick as a programmatic `select` (a node just added), and a set computed from a
    // stale ref would quietly put the old selection back.
    if (selects.length) setSelection((before) => applySelects(before, selects));
  }, []);

  const onEdgesChange = useCallback((changeset: EdgeChangeset<Edge>) => {
    const changes = [...changeset];
    const removed: string[] = [];
    const selects: { id: string; selected: boolean }[] = [];
    for (const change of changes) {
      if (change.type === "select") selects.push({ id: change.id, selected: change.selected });
      else if (change.type === "remove") removed.push(change.id);
    }
    const doc = current();
    if (removed.length && doc) useFlowsStore.getState().edit(removeElements(doc, { connections: removed }));
    if (selects.length) setEdgeSelection((before) => applySelects(before, selects));
  }, []);

  const toConnection = (c: Connection | Edge): FlowConnection => ({
    from: c.source,
    out: Number((c.sourceHandle ?? "o0").slice(1)) || 0,
    to: c.target,
    in: Number((c.targetHandle ?? "i0").slice(1)) || 0,
  });

  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      const doc = current();
      return !!doc && connectionProblem(doc, catalogMap, toConnection(c)) === null;
    },
    [catalogMap],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      const doc = current();
      if (doc) edit(connect(doc, catalogMap, toConnection(c)));
    },
    [catalogMap, edit],
  );

  const checkpoint = useCallback(() => useFlowsStore.getState().checkpoint(), []);

  /** A drag begins: its undo step, and — a note dragged alone — what the note frames. */
  const startDrag = useCallback(
    (_: unknown, node: FlowCanvasNode, dragged: FlowCanvasNode[]) => {
      checkpoint();
      carried.current = null;
      const doc = current();
      const note = node.type === "note" && dragged.length <= 1 ? doc?.notes.find((n) => n.id === node.id) : undefined;
      if (!doc || !note) return;
      const [left, top] = note.pos;
      const [right, bottom] = [left + note.size[0], top + note.size[1]];
      const start = new Map<string, [number, number]>();
      const inside = (id: string, [x, y]: [number, number], fallback: { width: number; height: number }) => {
        const size = measured.current.get(id) ?? fallback;
        if (x >= left && y >= top && x + size.width <= right && y + size.height <= bottom) start.set(id, [x, y]);
      };
      for (const item of doc.nodes) inside(item.id, item.pos, { width: 64, height: 64 });
      for (const other of doc.notes) if (other.id !== note.id) inside(other.id, other.pos, { width: other.size[0], height: other.size[1] });
      if (start.size) carried.current = { note: note.id, start, from: [left, top] };
    },
    [checkpoint],
  );

  /** One connection out — the canvas's remove button and the connection's menu. */
  const removeConnection = useCallback(
    (id: string) => {
      const doc = current();
      if (doc) edit(removeElements(doc, { connections: [id] }));
      // Keys are rebuilt from the ends, so the same wire drawn again would come back selected.
      setEdgeSelection((before) => {
        if (!before.has(id)) return before;
        const next = new Set(before);
        next.delete(id);
        return next;
      });
    },
    [edit],
  );

  const actions = useMemo<CanvasActions>(
    () => ({
      beginGesture: checkpoint,
      commitNoteText: (id, text) => {
        const doc = current();
        if (doc) edit(updateNote(doc, id, { text }));
      },
      removeConnection,
      removeConnectionLabel: t("flows.removeConnection"),
      setNoteColor: (id, color) => {
        const doc = current();
        if (!doc) return;
        // The whole selection when the note is part of it, like the menu's other commands.
        const chosen = selectionRef.current;
        const ids = chosen.has(id) ? doc.notes.filter((n) => chosen.has(n.id)).map((n) => n.id) : [id];
        edit(colorNotes(doc, ids, color));
      },
      noteColorFor,
      setNoteColorFor,
      noteColorLabel: t("flows.noteColor"),
      noteColorNoneLabel: t("flows.noteColorNone"),
    }),
    [checkpoint, edit, removeConnection, noteColorFor, t],
  );

  // ---------- commands ----------

  const selectedNodes = () => {
    const doc = current();
    return doc ? doc.nodes.filter((n) => selectionRef.current.has(n.id)).map((n) => n.id) : [];
  };
  const selectedNotes = () => {
    const doc = current();
    return doc ? doc.notes.filter((n) => selectionRef.current.has(n.id)).map((n) => n.id) : [];
  };

  const select = (ids: string[]) => {
    setSelection(new Set(ids));
    setEdgeSelection(new Set());
  };

  /** What ⌘F finds: every node by its name, its type and its service, every note by its text. */
  const findables = useMemo<Findable[]>(() => {
    if (!spec) return [];
    const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    return [
      ...spec.nodes.map((n) => {
        const typeLabel = catalogMap.has(n.type) ? t(`flows.node.${n.type}` as TranslationKey) : n.type;
        const service = serviceOf(n.type, n.params ?? {});
        return { id: n.id, label: n.name, detail: typeLabel, words: fold([n.name, typeLabel, n.type, service].join(" ")) };
      }),
      ...spec.notes.map((note) => ({ id: note.id, label: note.text.split("\n")[0].slice(0, 60) || t("flows.find.note"), detail: t("flows.find.note"), words: fold(note.text) })),
    ];
  }, [spec, catalogMap, t]);

  /** Shows one element: selected, and the view centred on it. */
  const goTo = useCallback(
    (id: string) => {
      const doc = current();
      const node = doc?.nodes.find((n) => n.id === id);
      const note = doc?.notes.find((n) => n.id === id);
      const pos = node?.pos ?? note?.pos;
      if (!pos) return;
      const size = measured.current.get(id) ?? (note ? { width: note.size[0], height: note.size[1] } : { width: 64, height: 64 });
      setSelection(new Set([id]));
      setEdgeSelection(new Set());
      void setCenter(pos[0] + size.width / 2, pos[1] + size.height / 2, { zoom: Math.max(getZoom(), 0.9), duration: 250 });
    },
    [setCenter, getZoom],
  );

  const viewportCenter = (): [number, number] => {
    const rect = wrapper.current?.getBoundingClientRect();
    if (!rect) return [0, 0];
    const point = screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
    return [point.x - 32, point.y - 32];
  };

  const copySelection = (): FlowFragment | null => {
    const doc = current();
    const nodeIds = selectedNodes();
    const noteIds = selectedNotes();
    if (!doc || (nodeIds.length === 0 && noteIds.length === 0)) return null;
    const fragment = copyFragment(doc, nodeIds, noteIds);
    clipboard = { fragment, pastes: 0 };
    void navigator.clipboard?.writeText(JSON.stringify(fragment)).catch(() => {});
    return fragment;
  };

  const pasteInto = (fragment: FlowFragment, step: number) => {
    const doc = current();
    if (!doc) return;
    const pasted = pasteFragment(doc, fragment, catalogMap, [PASTE_STEP * step, PASTE_STEP * step]);
    if (pasted.nodeIds.length + pasted.noteIds.length === 0) return;
    edit(pasted.spec);
    select([...pasted.nodeIds, ...pasted.noteIds]);
  };

  const paste = () => {
    if (!clipboard) return;
    clipboard.pastes += 1;
    pasteInto(clipboard.fragment, clipboard.pastes);
  };

  const deleteSelection = () => {
    const doc = current();
    if (!doc) return;
    edit(
      removeElements(doc, {
        nodes: selectedNodes(),
        notes: selectedNotes(),
        connections: [...edgeSelectionRef.current],
      }),
    );
    select([]);
  };

  const duplicateSelection = () => {
    const doc = current();
    if (!doc) return;
    const nodeIds = selectedNodes();
    const noteIds = selectedNotes();
    if (nodeIds.length + noteIds.length === 0) return;
    pasteInto(copyFragment(doc, nodeIds, noteIds), 1);
  };

  const toggleDisabled = () => {
    const doc = current();
    const ids = selectedNodes();
    if (!doc || ids.length === 0) return;
    const allOff = doc.nodes.filter((n) => ids.includes(n.id)).every((n) => n.disabled);
    edit(setNodeDisabled(doc, ids, !allOff));
  };

  const renameNodeById = (id: string) => {
    const doc = current();
    const node = doc?.nodes.find((n) => n.id === id);
    if (!doc || !node) return;
    void promptAction(t("flows.renameNodePrompt"), {
      initial: node.name,
      confirmLabel: t("flows.rename"),
      validate: (value) => {
        const latest = current();
        if (!latest || !value.trim()) return null;
        return renameNode(latest, id, value) ? null : t("flows.nameTaken", { name: value.trim() });
      },
    }).then((value) => {
      const latest = current();
      if (value && latest) edit(renameNode(latest, id, value));
    });
  };

  /**
   * Adds a node from the palette. Where it lands, in order: where the palette was opened from (a
   * right-click on the canvas); beside the one selected node, wired to its first output when that is
   * a legal connection — the way a flow is usually grown, left to right; or the middle of the view.
   */
  const placeNode = (entry: PaletteEntry) => {
    const doc = current();
    if (!doc) return;
    const typeId = entry.descriptor.typeId;
    const anchorId = selectedNodes().length === 1 ? selectedNodes()[0] : null;
    const anchor = anchorId ? doc.nodes.find((n) => n.id === anchorId) : undefined;
    const at: [number, number] = palette?.at ?? (anchor ? [anchor.pos[0] + 200, anchor.pos[1]] : viewportCenter());
    const added = addNode(doc, typeId, entry.name, at, { ...freshParams(entry.descriptor.params ?? []), ...entry.preset });
    let next = added.spec;
    if (!palette?.at && anchor) {
      const wired = connect(next, catalogMap, { from: anchor.id, out: 0, to: added.id, in: 0 });
      if (wired) next = wired;
    }
    edit(next);
    select([added.id]);
    // The palette stays open — a flow is built from it, node after node. A drop point from the
    // canvas's menu is used once.
    if (palette?.at) setPalette({ at: null });
  };

  /** The client point is on the drawing itself — not the AI window, the inspector or the zoom
   *  controls laid over it — and the canvas is taking edits. */
  const canvasAt = (x: number, y: number): boolean => {
    const host = wrapper.current;
    const under = document.elementFromPoint(x, y);
    return !diff && !!host && !!under && host.contains(under) && !!under.closest(".react-flow");
  };

  /** A node dragged in from the palette, centred where it was let go — on the grid, unwired. */
  const dropNode = (entry: PaletteEntry, x: number, y: number) => {
    const doc = current();
    if (!doc || !canvasAt(x, y)) return;
    const point = screenToFlowPosition({ x, y });
    const snap = (n: number) => Math.round(n / 10) * 10;
    const added = addNode(doc, entry.descriptor.typeId, entry.name, [snap(point.x - 32), snap(point.y - 32)], {
      ...freshParams(entry.descriptor.params ?? []),
      ...entry.preset,
    });
    edit(added.spec);
    select([added.id]);
  };

  const addNoteAt = (at: [number, number] | null) => {
    const doc = current();
    if (!doc) return;
    const added = addNote(doc, at ?? viewportCenter());
    edit(added.spec);
    select([added.id]);
  };

  const tidy = () => {
    const doc = current();
    if (!doc) return;
    edit(autoLayout(doc));
    // After React Flow has the new positions.
    requestAnimationFrame(() => void fitView({ padding: 0.25, maxZoom: 1, duration: 200 }));
  };

  // ---------- running ----------

  /** Every run reads the saved flow, so the open edit is saved first. */
  const runFlow = async (mode: Parameters<ReturnType<typeof useFlowRunsStore.getState>["start"]>[1], trigger?: string) => {
    await useFlowsStore.getState().flush();
    if (useFlowsStore.getState().draft?.dirty) return;
    void useFlowRunsStore.getState().start(draftId, mode, trigger ?? null);
  };

  const triggers = useMemo(
    () => (spec?.nodes ?? []).filter((n) => catalogMap.get(n.type)?.family === "trigger" && !n.disabled),
    [spec, catalogMap],
  );

  const openTriggerMenu = (event: ReactMouseEvent) => {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setMenu({
      x: rect.left,
      y: rect.bottom + 4,
      items: triggers.map((trigger) => ({
        label: t("flows.run.from", { name: trigger.name }),
        icon: Play,
        onClick: () => void runFlow({ kind: "full" }, trigger.id),
      })),
    });
  };

  const pinOutput = async (nodeId: string) => {
    const run = useFlowRunsStore.getState().current[draftId]?.run;
    if (!run) return;
    const { flowsRunNodeData } = await import("../../lib/tauri/flowsCommands");
    const data = await flowsRunNodeData(run.id, nodeId, 5000).catch(() => null);
    if (data) void useFlowRunsStore.getState().pin(draftId, nodeId, data.outputs);
  };

  // ---------- keyboard ----------

  /**
   * The canvas's keys, through the registry. The canvas ones (`canvas.*`, `flows.disableNode`…)
   * are live only with the drawing focused — `canvas.flows` is declared on the React Flow element,
   * not on the inspector, the AI window or the zoom controls beside it — and the dispatcher keeps
   * the bare ones out of fields. ⌘Enter, ⇧⌘Enter, ⌃Tab are the view's.
   *
   * Every handler stands down, as the old listener did, while the inspector is open (it answers
   * ⌘Enter itself) and while a proposal is on the canvas (it is answered from its window, not
   * edited underneath it). Declining lets the key go on: ⌘C in a field is the field's copy.
   */
  const runChord = bindingFor("flows.run", useShortcutsStore((s) => s.overrides));
  const blocked = () => {
    if (useFlowRunsStore.getState().inspector) return true;
    const flowId = useFlowsStore.getState().draft?.id ?? "";
    return useFlowsStore.getState().aiByFlow[flowId]?.status === "ready";
  };
  /** For the ⌘ keys, which fire in fields too: there they are the field's. */
  const edits = (event: KeyboardEvent) => !blocked() && !isTypingTarget(event.target);
  const single = () => {
    const ids = selectedNodes();
    return ids.length === 1 ? ids[0] : null;
  };
  /** ⌃Tab: the toolbar's three tabs, in order — editor, executions, tests. */
  const stepPane = (by: number) => {
    const panes = ["editor", "executions", "tests"] as const;
    const at = panes.indexOf(useFlowRunsStore.getState().pane as (typeof panes)[number]);
    useFlowRunsStore.getState().setPane(panes[(Math.max(at, 0) + by + panes.length) % panes.length]);
  };
  useShortcutHandlers(
    {
      "canvas.undo": (event) => {
        if (!edits(event)) return false;
        useFlowsStore.getState().undo();
      },
      "canvas.redo": (event) => {
        if (!edits(event)) return false;
        useFlowsStore.getState().redo();
      },
      "canvas.copy": (event) => edits(event) && copySelection() !== null,
      "canvas.cut": (event) => {
        if (!edits(event) || copySelection() === null) return false;
        deleteSelection();
      },
      "canvas.paste": (event) => {
        if (!edits(event) || !clipboard) return false;
        paste();
      },
      "canvas.duplicate": (event) => {
        if (!edits(event)) return false;
        duplicateSelection();
      },
      "canvas.selectAll": (event) => {
        if (!edits(event)) return false;
        const doc = current();
        select(doc ? [...doc.nodes.map((n) => n.id), ...doc.notes.map((n) => n.id)] : []);
      },
      "canvas.addNode": () => {
        if (blocked()) return false;
        const store = useFlowsStore.getState();
        store.setPalette(store.palette ? null : { at: null });
      },
      "canvas.tidy": () => {
        if (blocked()) return false;
        tidy();
      },
      "canvas.zoomIn": () => void zoomIn({ duration: 120 }),
      "canvas.zoomOut": () => void zoomOut({ duration: 120 }),
      "canvas.zoomFit": () => void fitView({ padding: 0.25, maxZoom: 1, duration: 200 }),
      "canvas.zoom100": (event) => {
        if (!isShiftedZero(event)) return false;
        void zoomTo(1, { duration: 200 });
      },
      "flows.disableNode": () => {
        if (blocked() || selectedNodes().length === 0) return false;
        toggleDisabled();
      },
      "flows.pinOutput": () => {
        const id = single();
        if (blocked() || !id) return false;
        if (useFlowRunsStore.getState().pins[draftId]?.[id] !== undefined) void useFlowRunsStore.getState().unpin(draftId, id);
        else if (useFlowRunsStore.getState().current[draftId]?.nodes[id]) void pinOutput(id);
        else return false;
      },
      "flows.addNote": () => {
        if (blocked()) return false;
        addNoteAt(null);
      },
      // From the drawing or the toolbar; in a field (the AI window's, say) the key is the field's.
      "flows.run": (event) => {
        if (!edits(event)) return false;
        void runFlow({ kind: "full" });
      },
      "flows.testNode": (event) => {
        const id = single();
        if (!edits(event) || !id || running) return false;
        void runFlow({ kind: "step", node: id });
      },
      "flows.nextMode": () => stepPane(1),
      "flows.prevMode": () => stepPane(-1),
    },
    { root: wrapper },
  );

  /** Puts the focus on the drawing when it is pressed, so its keys have somewhere to land — React
   *  Flow's pane is not focusable on its own, and a press on it would leave the focus where it was. */
  const focusCanvas = (event: React.PointerEvent) => {
    const target = event.target as Element;
    const canvas = wrapper.current?.querySelector<HTMLElement>(".react-flow");
    if (!canvas || !canvas.contains(target) || isTypingTarget(target)) return;
    if (!canvas.contains(document.activeElement)) canvas.focus({ preventScroll: true });
  };

  // ---------- menus ----------

  const openPaneMenu = (event: ReactMouseEvent | MouseEvent) => {
    event.preventDefault();
    openPaneMenuAt(event.clientX, event.clientY);
  };

  const openPaneMenuAt = (x: number, y: number) => {
    const point = screenToFlowPosition({ x, y });
    const at: [number, number] = [point.x - 32, point.y - 32];
    setMenu({
      x,
      y,
      items: [
        { label: t("flows.addNode"), icon: Plus, onClick: () => setPalette({ at }) },
        { label: t("flows.addNote"), icon: StickyNote, onClick: () => addNoteAt(at) },
        { label: t("flows.paste"), icon: ClipboardPaste, onClick: paste, disabled: !clipboard, separated: true },
        {
          label: t("flows.selectAll"),
          onClick: () => {
            const doc = current();
            select(doc ? [...doc.nodes.map((n) => n.id), ...doc.notes.map((n) => n.id)] : []);
          },
        },
        { label: t("flows.tidy"), icon: Network, onClick: tidy, separated: true },
      ],
    });
  };

  /** A connection's menu: it is selected, like a node under a right-click, and can be taken out. */
  const openEdgeMenu = (event: ReactMouseEvent, id: string) => {
    event.preventDefault();
    setSelection(new Set());
    setEdgeSelection(new Set([id]));
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [{ label: t("flows.removeConnection"), icon: Trash2, danger: true, onClick: () => removeConnection(id) }],
    });
  };

  const openSelectionMenu = (event: ReactMouseEvent, single: string | null) => {
    event.preventDefault();
    const doc = current();
    const ids = selectedNodes();
    const disabled = !!doc && ids.length > 0 && doc.nodes.filter((n) => ids.includes(n.id)).every((n) => n.disabled);
    const items: MenuItem[] = [];
    if (single && doc?.notes.some((n) => n.id === single)) {
      // Opens the dot's palette, on this note — one palette, two ways in.
      items.push({ label: t("flows.noteColor"), icon: Palette, onClick: () => setNoteColorFor(single) });
    }
    if (single && doc?.nodes.some((n) => n.id === single)) {
      const isTriggerNode = catalogMap.get(doc.nodes.find((n) => n.id === single)?.type ?? "")?.family === "trigger";
      const isPinned = useFlowRunsStore.getState().pins[draftId]?.[single] !== undefined;
      const hasOutput = !!useFlowRunsStore.getState().current[draftId]?.nodes[single];
      items.push(
        { label: t("flows.open"), icon: PanelTop, onClick: () => useFlowRunsStore.getState().openInspector(single) },
        {
          label: isTriggerNode ? t("flows.inspector.runTrigger") : t("flows.inspector.testStep"),
          icon: Play,
          disabled: running,
          onClick: () => void runFlow({ kind: "step", node: single }),
        },
        {
          label: t("flows.run.upTo"),
          icon: StepForward,
          disabled: running || isTriggerNode,
          onClick: () => void runFlow({ kind: "upTo", node: single }),
        },
        isPinned
          ? { label: t("flows.inspector.unpin"), icon: PinOff, onClick: () => void useFlowRunsStore.getState().unpin(draftId, single) }
          : { label: t("flows.run.pinOutput"), icon: Pin, disabled: !hasOutput, onClick: () => void pinOutput(single) },
        { label: t("flows.rename"), icon: Pencil, onClick: () => renameNodeById(single), separated: true },
      );
    }
    items.push(
      { label: t("flows.duplicate"), icon: CopyPlus, onClick: duplicateSelection },
      { label: t("flows.copy"), icon: Copy, onClick: () => void copySelection() },
      {
        label: t("flows.cut"),
        icon: Scissors,
        onClick: () => {
          if (copySelection()) deleteSelection();
        },
      },
    );
    if (ids.length > 0) {
      items.push({
        label: disabled ? t("flows.enableNode") : t("flows.disableNode"),
        icon: Power,
        onClick: toggleDisabled,
        separated: true,
      });
    }
    items.push({ label: t("flows.delete"), icon: Trash2, danger: true, onClick: deleteSelection, separated: true });
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  /** Several things selected, right-clicked: what can be done to all of them at once — no more. */
  const openMultiMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: t("flows.duplicate"), icon: CopyPlus, onClick: duplicateSelection },
        { label: t("flows.copy"), icon: Copy, onClick: () => void copySelection() },
        { label: t("flows.delete"), icon: Trash2, danger: true, onClick: deleteSelection, separated: true },
      ],
    });
  };

  /** The menu for a right-click on `node`: the group's when it is one of several selected, its own otherwise. */
  const openNodeMenu = (event: ReactMouseEvent, node: string) => {
    const chosen = selectionRef.current;
    if (chosen.has(node) && chosen.size > 1) return openMultiMenu(event);
    if (!chosen.has(node)) {
      select([node]);
      // The menu is built now, before the render that selection brings — it must already count it.
      selectionRef.current = new Set([node]);
    }
    openSelectionMenu(event, node);
  };

  // ---------- selecting with the right button ----------

  /**
   * A right-button press on the empty canvas (the user's ask, 2026-10-06): released where it was
   * pressed it is the canvas menu, as always; dragged, it draws the selection box, and what lies
   * wholly inside is selected (added to the selection with Shift, ⌘ or Ctrl) — no menu, the group
   * simply stays selected until a click elsewhere. Shift + left drag still selects too.
   *
   * **The menu waits for the release.** macOS fires `contextmenu` on the *press*, before anyone can
   * know a drag is coming, so while a right press is down the canvas menu is held back and opened
   * on release only if the pointer stayed put. Windows fires it after the release — then a drag
   * that just ended is what `rightDragEnded` swallows, wherever that `contextmenu` lands.
   */
  const rightPress = useRef<{ x: number; y: number; additive: boolean; dragged: boolean; menuAt: { x: number; y: number } | null } | null>(null);
  const rightDragEnded = useRef(false);
  const [marquee, setMarquee] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  /** True when this `contextmenu` belongs to a right drag that just ended — it is eaten. */
  const swallowDragMenu = (event: ReactMouseEvent | MouseEvent): boolean => {
    if (!rightDragEnded.current) return false;
    rightDragEnded.current = false;
    event.preventDefault();
    return true;
  };

  const selectInside = (x0: number, y0: number, x1: number, y1: number, additive: boolean) => {
    const a = screenToFlowPosition({ x: Math.min(x0, x1), y: Math.min(y0, y1) });
    const b = screenToFlowPosition({ x: Math.max(x0, x1), y: Math.max(y0, y1) });
    const inside = getIntersectingNodes({ x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y }, false).map((node) => node.id);
    select(additive ? [...new Set([...selectionRef.current, ...inside])] : inside);
  };

  // The window's listeners call through this, so they always reach this render's functions.
  const rightDrag = useRef({ selectInside, openPaneMenuAt });
  rightDrag.current = { selectInside, openPaneMenuAt };
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const press = rightPress.current;
      if (!press || (event.buttons & 2) === 0) return;
      if (!press.dragged) {
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD) return;
        press.dragged = true;
        setMenu(null);
      }
      setMarquee({ x0: press.x, y0: press.y, x1: event.clientX, y1: event.clientY });
    };
    const up = (event: PointerEvent) => {
      const press = rightPress.current;
      if (!press || event.button !== 2) return;
      rightPress.current = null;
      if (press.dragged) {
        rightDragEnded.current = true;
        setMarquee(null);
        rightDrag.current.selectInside(press.x, press.y, event.clientX, event.clientY, press.additive);
      } else if (press.menuAt) {
        rightDrag.current.openPaneMenuAt(press.menuAt.x, press.menuAt.y);
      }
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
    };
  }, []);

  // ---------- render ----------

  if (!spec) return null;

  /** The word beside the switch goes first, then the tools fold into the menu — see `toolbarWidth`. */
  const toolbarCompact = toolbarWidth < 1040;
  const toolbarTight = toolbarWidth < 920;
  /** The last step: Run keeps its triangle and drops its word (its tooltip still has it). */
  const toolbarNarrow = toolbarWidth < 660;
  const openToolsMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const items: MenuItem[] = [
      ...(pane === "editor"
        ? [
            { label: t("flows.addNote"), icon: StickyNote, onClick: () => addNoteAt(null) },
            { label: t("flows.tidy"), icon: Network, disabled: spec.nodes.length < 2, onClick: tidy },
            { label: t("flows.history"), icon: History, onClick: () => setHistoryOpen(true) },
            { label: t("flows.settingsDialog.title"), icon: Settings2, onClick: () => setSettingsOpen(true) },
            { label: t("flows.log.title"), icon: ScrollText, onClick: () => useFlowRunsStore.getState().setLogOpen(!logOpen) },
          ]
        : []),
      { label: t("flows.vault.title"), icon: KeyRound, separated: pane === "editor", onClick: () => useFlowVaultStore.getState().openDialog("variables") },
    ];
    setMenu({ x: box.left, y: box.bottom + 4, items });
  };

  const status = saving ? t("flows.saving") : dirty ? t("flows.unsaved") : savedAt ? t("flows.saved") : "";

  const names = Object.fromEntries(spec.nodes.map((n) => [n.id, n.name]));
  const startedAt = live ? Date.parse(live.run.startedAt) : 0;

  return (
    <CanvasActionsContext.Provider value={actions}>
      <div className="flex h-full min-h-0 flex-col">
        <header ref={toolbarRef} className={toolbarClass} data-tour="flows-toolbar">
          <button
            type="button"
            className="min-w-[56px] truncate rounded-md px-1 text-[14px] font-semibold text-[var(--cf-text)] hover:bg-[var(--cf-hover)]"
            title={t("flows.rename")}
            onClick={() => {
              if (!meta) return;
              void promptAction(t("flows.renamePrompt"), { initial: meta.name, confirmLabel: t("flows.rename") }).then(
                (value) => value && void useFlowsStore.getState().renameFlow(meta.id, value),
              );
            }}
          >
            {meta?.name ?? ""}
          </button>
          {meta?.scope === "global" && (
            <span className="shrink-0 text-[var(--cf-text-muted)]" title={t("flows.global")}>
              <Globe size={13} />
            </span>
          )}
          {meta?.scope === "shared" && (
            <span className="shrink-0 text-[var(--cf-text-muted)]" title={t("scope.sharedBadge")}>
              <Layers size={13} />
            </span>
          )}
          {!toolbarTight && <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">{status}</span>}
          <span className="flex-1" />
          <Segmented
            options={[
              { value: "editor", label: t("flows.pane.editor") },
              { value: "executions", label: t("flows.pane.executions") },
              { value: "tests", label: t("flows.pane.tests") },
            ]}
            value={pane}
            onChange={(next) => useFlowRunsStore.getState().setPane(next)}
            layoutId="flows-pane"
            size="sm"
            ariaLabel={t("flows.pane.label")}
          />
          <span className="flex-1" />
          {/* The icon buttons sit at toolbar spacing: at the header's own 8 px gaps they no longer
              fit beside the run controls on a laptop-width editor, and the flow's name paid for it. */}
          <span className="flex shrink-0 items-center gap-0.5">
          {pane === "editor" && (
            <>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={`${t("flows.undo")} (⌘Z)`}
                aria-label={t("flows.undo")}
                disabled={!canUndo}
                onClick={() => useFlowsStore.getState().undo()}
              >
                <Undo2 size={15} />
              </button>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={`${t("flows.redo")} (⇧⌘Z)`}
                aria-label={t("flows.redo")}
                disabled={!canRedo}
                onClick={() => useFlowsStore.getState().redo()}
              >
                <Redo2 size={15} />
              </button>
              <span className="mx-1 h-[18px] w-px shrink-0 bg-[var(--cf-border)]" />
              {!toolbarTight && (
              <>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={t("flows.addNote")}
                aria-label={t("flows.addNote")}
                onClick={() => addNoteAt(null)}
              >
                <StickyNote size={15} />
              </button>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={t("flows.tidy")}
                aria-label={t("flows.tidy")}
                disabled={spec.nodes.length < 2}
                onClick={tidy}
              >
                <Network size={15} />
              </button>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={t("flows.history")}
                aria-label={t("flows.history")}
                onClick={() => setHistoryOpen(true)}
              >
                <History size={15} />
              </button>
              <button
                type="button"
                className={iconButtonClass({ size: "sm" })}
                title={t("flows.settingsDialog.title")}
                aria-label={t("flows.settingsDialog.title")}
                onClick={() => setSettingsOpen(true)}
              >
                <Settings2 size={15} />
              </button>
              <button
                type="button"
                className={iconButtonClass({ size: "sm", active: logOpen })}
                title={t("flows.log.title")}
                aria-label={t("flows.log.title")}
                aria-pressed={logOpen}
                onClick={() => useFlowRunsStore.getState().setLogOpen(!logOpen)}
                data-tour="flows-log-toggle"
              >
                <ScrollText size={15} />
              </button>
              </>
              )}
            </>
          )}
          {toolbarTight ? (
            <button
              type="button"
              className={iconButtonClass({ size: "sm", active: logOpen })}
              title={t("flows.moreTools")}
              aria-label={t("flows.moreTools")}
              aria-haspopup="menu"
              onClick={openToolsMenu}
            >
              <MoreHorizontal size={15} />
            </button>
          ) : (
          <button
            type="button"
            className={iconButtonClass({ size: "sm" })}
            title={t("flows.vault.title")}
            aria-label={t("flows.vault.title")}
            onClick={() => useFlowVaultStore.getState().openDialog("variables")}
          >
            <KeyRound size={15} />
          </button>
          )}
          {pane === "editor" && (
            <button
              type="button"
              className={iconButtonClass({ size: "sm", active: aiOpen || !!aiRun })}
              title={t("flows.builder.button")}
              aria-label={t("flows.builder.button")}
              aria-expanded={aiOpen || aiRun?.status === "ready"}
              onClick={() => setAiOpen((open) => !open)}
              data-tour="flows-ai"
            >
              {/* While the model works with its window closed, the orb is where the run shows. The
                  sparkles, not the wand: they are the assistant's own mark everywhere else, and this
                  opens the assistant (user, 2026-10-08: "el real de IA, que es la estrella"). */}
              {aiRun?.status === "running" && !aiOpen ? <ThinkingOrb size="sm" /> : <AiSparkles size={15} />}
            </button>
          )}
          </span>
          <span className="mx-0.5 h-[18px] w-px shrink-0 bg-[var(--cf-border)]" />
          {share?.conflict ? (
            <button
              type="button"
              className="flex h-[24px] shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-[var(--cf-warning)] hover:bg-[var(--cf-hover)]"
              title={t("flows.share.conflictHint")}
              onClick={() => setShareDialog("conflict")}
            >
              <Users size={13} />
              {t("flows.share.conflictChip")}
            </button>
          ) : (
            share && (
              <button
                type="button"
                className={`${iconButtonClass({ size: "sm" })} ${share.lastError ? "text-[var(--cf-warning)]" : ""}`}
                title={share.lastError || t("flows.share.shared")}
                aria-label={t("flows.share.title")}
                onClick={() => setShareDialog("share")}
              >
                <Users size={15} />
              </button>
            )
          )}
          {meta && !meta.trusted && (
            <button
              type="button"
              className="flex h-[24px] shrink-0 items-center gap-1 rounded-md px-1.5 text-[11.5px] font-medium text-[var(--cf-warning)] hover:bg-[var(--cf-hover)]"
              title={t("flows.trust.chipHint")}
              onClick={() => useFlowRunsStore.getState().askTrust(meta.id)}
            >
              <ShieldAlert size={13} />
              {t("flows.trust.chip")}
            </button>
          )}
          {meta && (
            <ActiveSwitch
              flowId={meta.id}
              active={meta.active}
              automatic={triggers.some((n) => n.type !== "trigger.manual")}
              trusted={meta.trusted}
              compact={toolbarCompact}
            />
          )}
          {running ? (
            <Button variant="danger-ghost" size="sm" onClick={() => void useFlowRunsStore.getState().stop(draftId)} data-tour="flows-run">
              <Square size={11} />
              {t("flows.run.stop")}
              <span className="tabular-nums opacity-75">{formatDuration(Math.max(0, now - startedAt))}</span>
            </Button>
          ) : (
            <span className="flex shrink-0 items-center" data-tour="flows-run">
              <Button
                variant="primary"
                size="sm"
                className={triggers.length > 1 ? "rounded-r-none" : ""}
                disabled={triggers.length === 0}
                title={triggers.length === 0 ? t("flows.run.needsTrigger") : runChord ? `${t("flows.run.run")} (${chordLabel(runChord)})` : t("flows.run.run")}
                onClick={() => void runFlow({ kind: "full" })}
              >
                <Play size={12} />
                {toolbarNarrow ? <span className="sr-only">{t("flows.run.run")}</span> : t("flows.run.run")}
              </Button>
              {triggers.length > 1 && (
                <Button
                  variant="primary"
                  size="sm"
                  className="rounded-l-none border-l border-[color-mix(in_oklab,var(--cf-on-accent)_25%,transparent)] px-1.5"
                  aria-label={t("flows.run.chooseTrigger")}
                  title={t("flows.run.chooseTrigger")}
                  onClick={openTriggerMenu}
                >
                  <ChevronDown size={12} />
                </Button>
              )}
            </span>
          )}
        </header>

        {pane === "tests" ? (
          <FlowTestsView />
        ) : pane === "executions" ? (
          <ExecutionsView />
        ) : (
          <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {missing.size > 0 && (
              <div className="flex shrink-0 items-center gap-2 border-b border-[color-mix(in_oklab,var(--cf-warning)_35%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-warning)_8%,var(--cf-surface))] px-3 py-1.5 text-[12px] text-[var(--cf-warning)]">
                <span className="min-w-0 flex-1 truncate">
                  {t("flows.missingPrograms", { list: [...new Set(missing.values())].join(", ") })}
                </span>
              </div>
            )}
            <div
              ref={wrapper}
              className="relative min-h-0 flex-1"
              data-tour="flows-canvas"
              onPointerDownCapture={focusCanvas}
              onPointerDown={(event) => {
                rightDragEnded.current = false;
                if (event.button !== 2 || diff) return;
                const target = event.target as Element;
                if (!target.closest(".react-flow__pane") || target.closest(".react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__minimap")) return;
                rightPress.current = { x: event.clientX, y: event.clientY, additive: event.shiftKey || isModClick(event), dragged: false, menuAt: null };
              }}
            >
              <ReactFlow<FlowCanvasNode, Edge>
                className="cf-flow-canvas outline-none"
                // The canvas keys' scope — see "keyboard" above — and focusable, so it can hold it.
                data-shortcut-scope="canvas.flows"
                tabIndex={-1}
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                edgeTypes={EDGE_TYPES}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onConnect={onConnect}
                isValidConnection={isValidConnection}
                onNodeDragStart={startDrag}
                onNodeDragStop={() => (carried.current = null)}
                onSelectionDragStart={checkpoint}
                // A proposal is looked at, not edited: it is answered from the builder's window.
                nodesDraggable={!diff}
                nodesConnectable={!diff}
                elementsSelectable={!diff}
                onNodeDoubleClick={(_, node) => !diff && node.type === "cf" && useFlowRunsStore.getState().openInspector(node.id)}
                onPaneContextMenu={(event) => {
                  if (diff) return event.preventDefault();
                  if (swallowDragMenu(event)) return;
                  const press = rightPress.current;
                  if (press) {
                    // macOS, on the press: a drag may be starting — the release decides.
                    event.preventDefault();
                    press.menuAt = { x: event.clientX, y: event.clientY };
                    return;
                  }
                  openPaneMenu(event);
                }}
                onNodeContextMenu={(event, node) => {
                  if (diff) return event.preventDefault();
                  if (swallowDragMenu(event)) return;
                  openNodeMenu(event, node.id);
                }}
                onSelectionContextMenu={(event) => {
                  if (diff) return event.preventDefault();
                  if (swallowDragMenu(event)) return;
                  if (selectionRef.current.size > 1) openMultiMenu(event);
                  else openSelectionMenu(event, null);
                }}
                onEdgeContextMenu={(event, edge) => {
                  if (diff) return event.preventDefault();
                  if (swallowDragMenu(event)) return;
                  openEdgeMenu(event, edge.id);
                }}
                onPaneClick={() => setMenu(null)}
                fitView
                fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
                minZoom={0.2}
                maxZoom={2}
                snapToGrid
                snapGrid={[10, 10]}
                deleteKeyCode={!onScreen || inspector || diff ? null : ["Backspace", "Delete"]}
                {...(onScreen ? {} : KEYS_OFF_SCREEN)}
                zoomOnDoubleClick={false}
                connectionRadius={26}
                proOptions={{ hideAttribution: true }}
              >
                <Background variant={BackgroundVariant.Dots} gap={20} size={1.3} />
                {minimap && (
                  <MiniMap<FlowCanvasNode>
                    className="cf-flow-minimap"
                    pannable
                    zoomable
                    nodeBorderRadius={6}
                    nodeColor={(node) => (node.type === "note" ? (node.data.color || "var(--cf-note-default, #f5e27a)") : familyColor(node.data.descriptor.family))}
                    ariaLabel={t("flows.minimap.label")}
                  />
                )}
              </ReactFlow>
              {marquee && wrapper.current && (() => {
                const box = wrapper.current.getBoundingClientRect();
                return (
                  <div
                    className="cf-flow-marquee"
                    style={{
                      left: Math.min(marquee.x0, marquee.x1) - box.left,
                      top: Math.min(marquee.y0, marquee.y1) - box.top,
                      width: Math.abs(marquee.x1 - marquee.x0),
                      height: Math.abs(marquee.y1 - marquee.y0),
                    }}
                  />
                );
              })()}
              <div className="absolute bottom-3 left-3 z-10 flex items-center gap-2">
                <ZoomControls />
                <CanvasTools
                  onScreen={onScreen && !inspector}
                  findables={findables}
                  onGo={goTo}
                  minimap={minimap}
                  onMinimap={(next) => {
                    setMinimap(next);
                    try {
                      localStorage.setItem("cf.flows.minimap", next ? "1" : "0");
                    } catch {
                      // Private window: the choice lasts this session.
                    }
                  }}
                />
              </div>
              {(aiOpen || aiRun?.status === "ready") && <FlowAiPanel flowId={draftId} diff={diff} onClose={() => setAiOpen(false)} />}
              {inspector && !diff && spec.nodes.some((n) => n.id === inspector) && (
                <Suspense fallback={null}>
                  <NodeInspector nodeId={inspector} onClose={() => useFlowRunsStore.getState().openInspector(null)} />
                </Suspense>
              )}
            </div>
            {paused && <PauseBar pause={paused} name={names[paused.nodeId] ?? paused.nodeId} />}
            {logOpen && <RunLog lines={live?.logs ?? []} names={names} onClose={() => useFlowRunsStore.getState().setLogOpen(false)} />}
          </div>
          {/* Docked beside the canvas, not over it — see `NodePalette`. */}
          <NodePalette
            entries={entries}
            expanded={palette !== null}
            disabled={diff !== null}
            onPick={placeNode}
            canDropAt={canvasAt}
            onDropAt={dropNode}
            onExpand={() => setPalette({ at: null })}
            onCollapse={() => setPalette(null)}
          />
          </div>
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}

      {settingsOpen && <FlowSettingsDialog onClose={() => setSettingsOpen(false)} />}
      {shareDialog === "share" && <FlowShareDialog flowId={draftId} onClose={() => setShareDialog(null)} />}
      {shareDialog === "conflict" && <ShareConflictDialog flowId={draftId} onClose={() => setShareDialog(null)} />}

      {historyOpen && meta && (
        <VersionHistoryModal
          title={meta.name}
          listVersions={() => flowsListVersions(draftId)}
          readVersion={(versionId) => flowsVersionContent(versionId)}
          deleteVersion={(versionId) => flowsDeleteVersion(versionId)}
          clearVersions={() => flowsClearVersions(draftId)}
          onRestore={async (content) => {
            try {
              edit(parseSpec(content));
              await useFlowsStore.getState().flush();
            } catch (error) {
              pushErrorToast(t("flows.unreadable", { detail: String(error) }));
            }
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </CanvasActionsContext.Provider>
  );
}

/**
 * Active or paused: whether the flow's automatic triggers listen. A flow with only a manual trigger
 * has nothing to switch on, and says so instead of failing.
 */
function ActiveSwitch({
  flowId,
  active,
  automatic,
  trusted,
  compact = false,
}: {
  flowId: string;
  active: boolean;
  automatic: boolean;
  trusted: boolean;
  /** Only the switch, without «Activo»/«Pausado» — a narrow toolbar. The hint still says which. */
  compact?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={active}
      disabled={busy || (!active && (!automatic || !trusted))}
      title={
        active
          ? t("flows.active.onHint")
          : !trusted
            ? t("flows.trust.activateHint")
            : automatic
              ? t("flows.active.offHint")
              : t("flows.active.noTrigger")
      }
      data-tour="flows-active"
      onClick={async () => {
        setBusy(true);
        await useFlowsStore.getState().setActive(flowId, !active);
        setBusy(false);
      }}
      className="flex h-[26px] shrink-0 items-center gap-2 rounded-md px-1.5 text-[12px] font-medium text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-45"
    >
      <span
        className="relative h-[16px] w-[28px] shrink-0 rounded-full transition-colors"
        style={{ background: active ? "var(--cf-success)" : "var(--cf-border-strong)" }}
      >
        <span
          className="absolute left-0 top-[2px] h-3 w-3 rounded-full bg-[var(--cf-surface)] shadow-sm transition-transform"
          style={{ transform: `translateX(${active ? 14 : 2}px)` }}
        />
      </span>
      {compact ? (
        <span className="sr-only">{active ? t("flows.active.on") : t("flows.active.off")}</span>
      ) : active ? (
        t("flows.active.on")
      ) : (
        t("flows.active.off")
      )}
    </button>
  );
}

/** Zoom out · percentage · zoom in · fit. Its own component so the viewport subscription that keeps
 *  the percentage live re-renders four buttons, not the canvas. */
function ZoomControls() {
  const t = useT();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { zoom } = useViewport();
  const overrides = useShortcutsStore((s) => s.overrides);
  const hint = (id: "canvas.zoomIn" | "canvas.zoomOut" | "canvas.zoomFit", label: string) => {
    const chord = bindingFor(id, overrides);
    return chord ? `${label} (${chordLabel(chord)})` : label;
  };
  const button = iconButtonClass({ size: "sm" });
  return (
    <div className="flex items-center gap-px rounded-[9px] bg-[var(--cf-surface)] p-[3px] shadow-[var(--cf-shadow-lift),0_0_0_1px_var(--cf-border)]">
      <button type="button" className={button} title={hint("canvas.zoomOut", t("flows.zoomOut"))} aria-label={t("flows.zoomOut")} onClick={() => void zoomOut({ duration: 120 })}>
        <ZoomOut size={14} />
      </button>
      <span className="w-10 text-center text-[11px] tabular-nums text-[var(--cf-text-muted)]">{Math.round(zoom * 100)} %</span>
      <button type="button" className={button} title={hint("canvas.zoomIn", t("flows.zoomIn"))} aria-label={t("flows.zoomIn")} onClick={() => void zoomIn({ duration: 120 })}>
        <ZoomIn size={14} />
      </button>
      <button
        type="button"
        className={button}
        title={hint("canvas.zoomFit", t("flows.fit"))}
        aria-label={t("flows.fit")}
        onClick={() => void fitView({ padding: 0.25, maxZoom: 1, duration: 200 })}
      >
        <Scan size={14} />
      </button>
    </div>
  );
}

interface Findable {
  id: string;
  label: string;
  detail: string;
  /** Name, type, service and text, folded (no case, no accents). */
  words: string;
}

/**
 * ⌘F on the canvas — find a node or a note and go to it (Enter: the next, ⇧Enter: the one before,
 * Esc: close) — and the minimap's switch. Folded to one magnifier until asked for.
 */
function CanvasTools({
  onScreen,
  findables,
  onGo,
  minimap,
  onMinimap,
}: {
  onScreen: boolean;
  findables: Findable[];
  onGo: (id: string) => void;
  minimap: boolean;
  onMinimap: (next: boolean) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  /** The match on screen; -1 until Enter first goes to one. */
  const [at, setAt] = useState(-1);
  const field = useRef<HTMLInputElement>(null);
  const button = iconButtonClass({ size: "sm" });
  const matches = useMemo(() => {
    const wanted = query.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
    return wanted ? findables.filter((f) => wanted.split(/\s+/).every((word) => f.words.includes(word))) : [];
  }, [query, findables]);

  // ⌘F: find on the canvas — not in a code editor or a terminal, which have their own find.
  const overrides = useShortcutsStore((s) => s.overrides);
  const findChord = bindingFor("flows.find", overrides);
  useShortcutHandlers(
    {
      "flows.find": (event) => {
        if (event.target instanceof Element && event.target.closest(".monaco-editor, .xterm")) return false;
        setOpen(true);
        requestAnimationFrame(() => {
          field.current?.focus();
          field.current?.select();
        });
      },
    },
    { enabled: onScreen },
  );

  const close = () => {
    setOpen(false);
    setQuery("");
    setAt(-1);
  };
  const step = (by: number) => {
    if (!matches.length) return;
    const next = at < 0 ? (by > 0 ? 0 : matches.length - 1) : (at + by + matches.length) % matches.length;
    setAt(next);
    onGo(matches[next].id);
  };
  const current = at >= 0 ? matches[at] : undefined;

  return (
    <div className="flex items-center gap-px rounded-[9px] bg-[var(--cf-surface)] p-[3px] shadow-[var(--cf-shadow-lift),0_0_0_1px_var(--cf-border)]">
      {open ? (
        <span className="flex items-center gap-1 pl-1.5">
          <Search size={13} className="shrink-0 text-[var(--cf-text-faint)]" />
          <input
            ref={field}
            value={query}
            autoFocus
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(-1);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                step(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                close();
              }
            }}
            placeholder={t("flows.find.placeholder")}
            aria-label={t("flows.find.placeholder")}
            title={current ? `${current.label} · ${current.detail}` : undefined}
            className="h-[24px] w-[150px] bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
          />
          <span className="min-w-[30px] text-right text-[11px] tabular-nums text-[var(--cf-text-faint)]">
            {query.trim() ? (at >= 0 ? `${at + 1}/${matches.length}` : `${matches.length}`) : ""}
          </span>
          <button type="button" className={button} title={t("flows.find.close")} aria-label={t("flows.find.close")} onClick={close}>
            <X size={13} />
          </button>
        </span>
      ) : (
        <button
          type="button"
          className={button}
          title={findChord ? `${t("flows.find.open")} (${chordLabel(findChord)})` : t("flows.find.open")}
          aria-label={t("flows.find.open")}
          onClick={() => setOpen(true)}
        >
          <Search size={14} />
        </button>
      )}
      <button
        type="button"
        className={`${button} ${minimap ? "text-[var(--cf-accent)]" : ""}`}
        title={minimap ? t("flows.minimap.hide") : t("flows.minimap.show")}
        aria-label={minimap ? t("flows.minimap.hide") : t("flows.minimap.show")}
        aria-pressed={minimap}
        onClick={() => onMinimap(!minimap)}
      >
        <MapIcon size={14} />
      </button>
    </div>
  );
}

/**
 * A run held before a node (a breakpoint, or «Paso»): which node, what it is about to get, and the
 * three ways on — run on to the next breakpoint, run this node and hold before the next, or stop.
 */
function PauseBar({ pause, name }: { pause: FlowPause; name: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const answer = (action: "continue" | "step" | "stop") => void flowsDebugResume(pause.runId, action);
  return (
    <div className="shrink-0 border-t border-[color-mix(in_oklab,var(--cf-danger)_35%,var(--cf-border))] bg-[color-mix(in_oklab,var(--cf-danger)_6%,var(--cf-surface))] px-3 py-1.5">
      <div className="flex items-center gap-2 text-[12px]">
        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--cf-danger)]" />
        <button type="button" onClick={() => setOpen((v) => !v)} className="min-w-0 flex-1 truncate text-left text-[var(--cf-text)]">
          {t("flows.debug.pausedAt", { node: name, n: pause.items })}
        </button>
        <Button size="sm" variant="primary" onClick={() => answer("continue")}>
          {t("flows.debug.continue")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => answer("step")}>
          {t("flows.debug.step")}
        </Button>
        <Button size="sm" variant="danger-ghost" onClick={() => answer("stop")}>
          {t("flows.debug.stop")}
        </Button>
      </div>
      {open && (
        <pre className="mt-1.5 max-h-48 overflow-auto rounded-md bg-[var(--cf-sunken)] p-2 font-mono text-[11px] text-[var(--cf-text-muted)]">
          {JSON.stringify(pause.sample, null, 2)}
          {pause.items > pause.sample.length ? `\n… ${pause.items - pause.sample.length}` : ""}
        </pre>
      )}
    </div>
  );
}
