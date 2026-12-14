import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { DesignDoc, DesignNode, DesignOp, DesignOutcome, DesignProposal, DesignRow, DesignSummary } from "../types/design";
import {
  designApplyOps,
  designCreate,
  designDelete,
  designGet,
  designList,
  designProposalDecide,
  designProposalPreview,
  designProposals,
  designRename,
  designSave,
} from "../lib/tauri/designCommands";
import { allScreens } from "../lib/design/tree";
import { pushErrorToast } from "./toastStore";

/**
 * «Diseño»'s state: the workspace's designs, the open one, what is selected, and the proposals
 * waiting for review. Every change goes through Rust (`design_apply_ops`); undo keeps whole
 * documents, which are small, and saves one back.
 */

export type DesignMode = "design" | "flow" | "prototype";
/** What a drag on the canvas does: pick and move (`select`), or draw a new node of that kind. */
export type DesignTool = "select" | "frame" | "rect" | "ellipse" | "text" | "image" | "button" | "input" | "icon";

/** An AI at work on the canvas: who it is and the colour its cursor is drawn in. */
export interface AiAgent {
  label: string;
  color: string;
  /** What it was asked, and for what: a design request, a critique or an accessibility fix. */
  prompt: string;
  kind: "edit" | "critique" | "a11y";
  /** The nodes it was sent with (the selection): its reserved zone. Empty: the zone is whatever its
   *  answer touches (`zoneOf` in `liveRuns`). */
  zone: string[];
}

/** Who wrote a proposal on this canvas, for its card and its cursor. */
export interface ProposalAuthor {
  label: string;
  color: string;
}

/** Operations of an accepted proposal that did not apply — kept so an AI can redo them («Adaptar»). */
export interface DesignLeftover {
  proposalId: string;
  prompt: string;
  ops: DesignOp[];
  errors: string[];
}

interface PreviewState {
  proposalId: string;
  accept: number[] | null;
  doc: DesignDoc;
  outcomes: DesignOutcome[];
}

interface DesignState {
  workspaceId: string | null;
  list: DesignSummary[];
  current: DesignRow | null;
  proposals: DesignProposal[];
  activeScreen: string | null;
  selection: string[];
  /** `null`: the screen's base width. */
  breakpoint: number | null;
  mode: DesignMode;
  tool: DesignTool;
  /** A text node being edited in place on the canvas. */
  editingText: string | null;
  wireframe: boolean;
  dark: boolean;
  zoom: number;
  pan: { x: number; y: number };
  past: DesignDoc[];
  future: DesignDoc[];
  preview: PreviewState | null;
  busy: boolean;
  /** The AIs designing right now from the «IA» side, by run id: the engine's name and the colour
   *  of its cursor on the canvas (`AiCursor`). Several can run at once. */
  aiAgents: Record<string, AiAgent>;
  setAiAgent: (runId: string, agent: AiAgent | null) => void;
  /** Who wrote each proposal made from this panel, by proposal id. */
  proposalAuthors: Record<string, ProposalAuthor>;
  setProposalAuthor: (proposalId: string, author: ProposalAuthor) => void;
  /** What failed when proposals were accepted, waiting for «Adaptar» or «Descartar». */
  leftovers: DesignLeftover[];
  /** The component open on its own artboard over the canvas («Editar» in the Componentes tab). */
  editingComponent: string | null;
  editComponent: (id: string | null) => void;
  dismissLeftover: (proposalId: string) => void;
  /** What the AI has written so far, drawn while its answer streams in — before it is a proposal. */
  liveDoc: DesignDoc | null;
  setLiveDoc: (doc: DesignDoc | null) => void;
  /** What «Copiar» or «Cortar» took: copies of the nodes, pasted with fresh ids. */
  clipboard: DesignNode[];

  load: (workspaceId: string | null) => Promise<void>;
  open: (id: string | null) => Promise<void>;
  create: (name: string, width?: number) => Promise<void>;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  /** `beforeCommit` runs right before the new document is drawn (or on failure), so a live
   *  preview written straight onto the DOM can be taken away without fighting React's own write. */
  apply: (ops: DesignOp[], opts?: { quiet?: boolean; beforeCommit?: () => void }) => Promise<DesignOutcome[]>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  select: (ids: string[]) => void;
  setClipboard: (nodes: DesignNode[]) => void;
  setScreen: (id: string | null) => void;
  setBreakpoint: (bp: number | null) => void;
  setMode: (mode: DesignMode) => void;
  setTool: (tool: DesignTool) => void;
  editText: (id: string | null) => void;
  setView: (v: Partial<Pick<DesignState, "zoom" | "pan" | "wireframe" | "dark">>) => void;
  refreshProposals: () => Promise<void>;
  previewProposal: (id: string | null, accept?: number[] | null) => Promise<void>;
  decide: (id: string, accept: number[] | null) => Promise<void>;
  replace: (row: DesignRow) => void;
}

const HISTORY = 100;

export const useDesignStore = create<DesignState>((set, get) => ({
  workspaceId: null,
  list: [],
  current: null,
  proposals: [],
  activeScreen: null,
  selection: [],
  breakpoint: null,
  mode: "design",
  tool: "select",
  editingText: null,
  wireframe: false,
  dark: false,
  zoom: 0.75,
  pan: { x: 60, y: 60 },
  past: [],
  future: [],
  preview: null,
  clipboard: [],
  busy: false,
  aiAgents: {},
  setAiAgent: (runId, agent) =>
    set((s) => {
      const { [runId]: _gone, ...rest } = s.aiAgents;
      return { aiAgents: agent ? { ...rest, [runId]: agent } : rest };
    }),
  liveDoc: null,
  setLiveDoc: (doc) => set({ liveDoc: doc }),
  proposalAuthors: {},
  setProposalAuthor: (proposalId, author) => set((s) => ({ proposalAuthors: { ...s.proposalAuthors, [proposalId]: author } })),
  leftovers: [],
  editingComponent: null,
  editComponent: (id) => set({ editingComponent: id, selection: id ? [] : get().selection }),
  dismissLeftover: (proposalId) => set((s) => ({ leftovers: s.leftovers.filter((l) => l.proposalId !== proposalId) })),

  load: async (workspaceId) => {
    if (!workspaceId) {
      set({ workspaceId: null, list: [], current: null });
      return;
    }
    const changed = get().workspaceId !== workspaceId;
    set({ workspaceId });
    try {
      const list = await designList(workspaceId);
      set({ list });
      if (changed) set({ current: null, proposals: [], selection: [], past: [], future: [], preview: null, liveDoc: null, leftovers: [], editingComponent: null });
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  open: async (id) => {
    if (!id) {
      set({ current: null, proposals: [], selection: [], past: [], future: [], preview: null, liveDoc: null, leftovers: [], editingComponent: null, activeScreen: null });
      return;
    }
    try {
      const row = await designGet(id);
      const first = allScreens(row.doc)[0]?.id ?? null;
      set({ current: row, selection: [], past: [], future: [], preview: null, liveDoc: null, activeScreen: first, breakpoint: null, mode: "design" });
      await get().refreshProposals();
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  create: async (name, width) => {
    const ws = get().workspaceId;
    if (!ws) return;
    try {
      const row = await designCreate(ws, name, width);
      await get().load(ws);
      await get().open(row.id);
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  rename: async (id, name) => {
    await designRename(id, name).catch((e) => pushErrorToast(String(e)));
    const cur = get().current;
    if (cur?.id === id) set({ current: { ...cur, name } });
    await get().load(get().workspaceId);
  },

  remove: async (id) => {
    await designDelete(id).catch((e) => pushErrorToast(String(e)));
    if (get().current?.id === id) await get().open(null);
    await get().load(get().workspaceId);
  },

  apply: async (ops, opts) => {
    const cur = get().current;
    if (!cur || ops.length === 0) {
      opts?.beforeCommit?.();
      return [];
    }
    try {
      const { design, outcomes } = await designApplyOps(cur.id, ops);
      const changed = outcomes.some((o) => o.ok);
      opts?.beforeCommit?.();
      set((s) => ({
        current: design,
        past: changed ? [...s.past, cur.doc].slice(-HISTORY) : s.past,
        future: changed ? [] : s.future,
      }));
      const failed = outcomes.filter((o) => !o.ok);
      if (failed.length && !opts?.quiet) pushErrorToast(failed.map((f) => f.error).join("\n"));
      return outcomes;
    } catch (e) {
      opts?.beforeCommit?.();
      pushErrorToast(String(e));
      return [];
    }
  },

  undo: async () => {
    const { current, past } = get();
    if (!current || past.length === 0) return;
    const prev = past[past.length - 1];
    try {
      const row = await designSave(current.id, prev);
      set((s) => ({ current: row, past: s.past.slice(0, -1), future: [current.doc, ...s.future].slice(0, HISTORY) }));
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  redo: async () => {
    const { current, future } = get();
    if (!current || future.length === 0) return;
    const next = future[0];
    try {
      const row = await designSave(current.id, next);
      set((s) => ({ current: row, future: s.future.slice(1), past: [...s.past, current.doc].slice(-HISTORY) }));
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  select: (ids) => set({ selection: ids }),
  setClipboard: (nodes) => set({ clipboard: structuredClone(nodes) }),
  setScreen: (id) => set({ activeScreen: id }),
  setBreakpoint: (bp) => set({ breakpoint: bp }),
  setMode: (mode) => set({ mode, tool: "select", editingText: null }),
  setTool: (tool) => set({ tool, editingText: null }),
  editText: (id) => set({ editingText: id }),
  setView: (v) => set(v),

  refreshProposals: async () => {
    const cur = get().current;
    if (!cur) return;
    try {
      set({ proposals: await designProposals(cur.id) });
    } catch {
      /* a list that cannot load stays as it was */
    }
  },

  previewProposal: async (id, accept = null) => {
    if (!id) {
      set({ preview: null });
      return;
    }
    try {
      const { doc, outcomes } = await designProposalPreview(id, accept);
      set({ preview: { proposalId: id, accept, doc, outcomes } });
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  decide: async (id, accept) => {
    const cur = get().current;
    if (!cur) return;
    const proposal = get().proposals.find((p) => p.id === id);
    try {
      const applied = await designProposalDecide(id, accept);
      if (applied) {
        set((s) => ({ current: applied.design, past: [...s.past, cur.doc].slice(-HISTORY), future: [] }));
        const failed = applied.outcomes.filter((o) => !o.ok);
        // Outcomes count the operations applied — the chosen ones, in order.
        const chosen = proposal ? (accept ? accept.map((i) => proposal.ops[i]) : proposal.ops) : [];
        const ops = failed.map((f) => chosen[f.index]).filter(Boolean);
        if (proposal && ops.length) {
          const left = { proposalId: id, prompt: proposal.prompt, ops, errors: failed.filter((f) => chosen[f.index]).map((f) => f.error ?? "") };
          set((s) => ({ leftovers: [...s.leftovers.filter((l) => l.proposalId !== id), left] }));
        } else if (failed.length) pushErrorToast(failed.map((f) => f.error).join("\n"));
      }
      set({ preview: null });
      await get().refreshProposals();
      await get().load(get().workspaceId);
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  replace: (row) => set({ current: row }),
}));

/** The document shown: the proposal's preview while one is open, the AI's answer while it streams
 *  in, the design otherwise. */
export const useShownDoc = (): DesignDoc | null =>
  useDesignStore((s) => s.preview?.doc ?? s.liveDoc ?? s.current?.doc ?? null);

// A chat that proposed changes, or attached a design, tells every window.
let listening = false;
export function listenForDesignChanges(): void {
  if (listening) return;
  listening = true;
  void listen<{ workspaceId?: string | null; designId?: string | null }>("design:changed", (e) => {
    const s = useDesignStore.getState();
    // Without a workspace (a model's call made outside one) it is taken as this one's.
    if (s.workspaceId && (!e.payload.workspaceId || e.payload.workspaceId === s.workspaceId)) void s.load(s.workspaceId);
    if (e.payload.designId && e.payload.designId === s.current?.id) void s.refreshProposals();
  }).catch(() => {
    listening = false;
  });
}
