import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import {
  flowsActiveRuns,
  flowsCancelRun,
  flowsClearRuns,
  flowsDeleteRun,
  flowsGetRun,
  flowsListPins,
  flowsListRuns,
  flowsPinNode,
  flowsRun,
  flowsRunForm,
  flowsRunLog,
  flowsListWaits,
  flowsTriggerStatus,
  flowsUnpinNode,
  flowsDecideWait,
  type FlowWait,
  type FlowAgentEvent,
  type FlowAiEvent,
  type FlowOpenEvent,
  type FlowTerminalEvent,
  type FlowArmedView,
  type FlowLogEvent,
  type FlowLogLine,
  type FlowNodeEvent,
  type FlowNotifyEvent,
  type FlowRunDetail,
  type FlowRunForm,
  type FlowRunMode,
  type FlowRunNodeRow,
  type FlowRunRow,
} from "../lib/tauri/flowsCommands";
import { isMainWindow } from "../lib/windowIdentity";
import { useAiRunStore } from "./aiRunStore";
import { translate, useLanguageStore } from "./languageStore";
import {
  notify,
  registerNotificationAction,
  resolveNotification,
  useNotificationStore,
  type NotificationAction,
} from "./notificationStore";
import { pushErrorToast } from "./toastStore";
import { useWorkspaceStore } from "./workspaceStore";
import { humanizeRaw } from "../lib/rawErrors";

/**
 * Flujos' runs, as the window sees them: the run each flow's canvas paints, the executions list,
 * pinned output, and which panels are open around the canvas.
 *
 * Kept apart from `flowsStore`, which is about editing one document: a run belongs to a flow, not
 * to the open draft, and it goes on — and keeps sending events — after the flow is closed, the view
 * is left or the workspace changes. So everything here is keyed by flow id and filed from the
 * event's own `flowId`, never from "whatever is open" (the run-isolation rule).
 */

/** The log lines a run keeps in memory; the file on disk has the rest. */
const LOG_LIMIT = 5000;

export interface LiveRun {
  run: FlowRunRow;
  nodes: Record<string, FlowRunNodeRow>;
  logs: FlowLogLine[];
}

interface History {
  rows: FlowRunRow[];
  loading: boolean;
  /** Whether an older page may exist. */
  more: boolean;
}

export type FlowPane = "editor" | "executions" | "tests" | "schedule" | "tables" | "failures";

/** A run held at a breakpoint — `runs::Paused`. */
export interface FlowPause {
  runId: string;
  flowId: string;
  nodeId: string;
  items: number;
  sample: unknown[];
}

interface FlowRunsState {
  /** Runs held at a breakpoint, by flow id. */
  paused: Record<string, FlowPause>;
  /** Per flow: the run its canvas shows — the newest this window started, saw arrive, or loaded. */
  current: Record<string, LiveRun>;
  /** Per flow: pinned output, node id → ports. */
  pins: Record<string, Record<string, unknown[][]>>;
  history: Record<string, History>;
  /** Run details the executions view opened. */
  details: Record<string, FlowRunDetail>;
  pane: FlowPane;
  logOpen: boolean;
  /** The node open in the inspector, if any. */
  inspector: string | null;
  /** The execution selected in the executions view. */
  selectedRun: string | null;
  /** The node selected in an execution's waterfall. */
  selectedRunNode: string | null;
  /** What the active flows of the workspace on screen listen for. */
  triggers: FlowArmedView[];
  /** The workspace's runs waiting for someone — approvals, calls, times — oldest first. */
  waits: FlowWait[];
  /** A flow whose commands are up for review before it may run — and the run to start once trusted. */
  trustPrompt: { flowId: string; then: { mode: FlowRunMode; trigger: string | null; input?: Record<string, unknown> | null } | null } | null;
  askTrust: (flowId: string | null, then?: { mode: FlowRunMode; trigger: string | null; input?: Record<string, unknown> | null } | null) => void;
  /** A run waiting for its form (`FlowRunFormDialog`): the manual trigger it starts from has fields. */
  formPrompt: { flowId: string; mode: FlowRunMode; trigger: string | null; form: FlowRunForm } | null;
  answerForm: (values: Record<string, unknown> | null) => void;

  /** `input` is the form's answers; left out, a run whose trigger has a form asks for it first. */
  start: (flowId: string, mode: FlowRunMode, trigger?: string | null, input?: Record<string, unknown> | null) => Promise<FlowRunRow | null>;
  stop: (flowId: string) => Promise<void>;
  /** What a flow needs when it opens: its pins and its newest run (to paint). */
  loadFlow: (flowId: string, workspaceId: string) => Promise<void>;
  loadHistory: (flowId: string, older?: boolean) => Promise<void>;
  loadRun: (runId: string) => Promise<FlowRunDetail | null>;
  deleteRun: (flowId: string, runId: string) => Promise<void>;
  clearRuns: (flowId: string) => Promise<void>;
  pin: (flowId: string, nodeId: string, ports: unknown[][]) => Promise<void>;
  unpin: (flowId: string, nodeId: string) => Promise<void>;
  setPane: (pane: FlowPane) => void;
  setLogOpen: (open: boolean) => void;
  openInspector: (nodeId: string | null) => void;
  selectRun: (runId: string | null, nodeId?: string | null) => void;
  selectRunNode: (nodeId: string | null) => void;
  loadTriggers: () => Promise<void>;
  loadWaits: () => Promise<void>;
}

/** Runs this window started: their failures get a toast here, everyone else's only a notification. */
const startedHere = new Set<string>();

const isRunning = (run: FlowRunRow | undefined) => run?.status === "running";

export const useFlowRunsStore = create<FlowRunsState>((set, get) => ({
  paused: {},
  current: {},
  pins: {},
  history: {},
  details: {},
  pane: "editor",
  logOpen: false,
  inspector: null,
  selectedRun: null,
  selectedRunNode: null,
  triggers: [],
  waits: [],
  trustPrompt: null,
  askTrust: (flowId, then = null) => set({ trustPrompt: flowId ? { flowId, then } : null }),

  formPrompt: null,
  answerForm: (values) => {
    const prompt = get().formPrompt;
    set({ formPrompt: null });
    // Dismissed: nothing runs.
    if (prompt && values) void get().start(prompt.flowId, prompt.mode, prompt.trigger, values);
  },

  start: async (flowId, mode, trigger, input) => {
    if (isRunning(get().current[flowId]?.run)) return null;
    // Every way a person starts a run comes through here, so every one of them asks for the form —
    // the plan decides which trigger a run starts from, so the backend says which form that is.
    if (input === undefined) {
      const form = await flowsRunForm(flowId, mode, trigger ?? null).catch(() => null);
      if (form) {
        set({ formPrompt: { flowId, mode, trigger: trigger ?? null, form } });
        return null;
      }
    }
    try {
      const run = await flowsRun(flowId, mode, trigger ?? null, input ?? null);
      startedHere.add(run.id);
      adoptRun(run);
      return run;
    } catch (error) {
      const text = String(error);
      // Somebody else's commands: they are shown first, and the run starts once they are trusted.
      if (text === "untrusted") {
        // The form's answers wait with the run, so trusting it does not ask for them again.
        set({ trustPrompt: { flowId, then: { mode, trigger: trigger ?? null, input: input ?? null } } });
        return null;
      }
      pushErrorToast(text.includes("no-trigger") ? translate("flows.run.noTrigger") : text);
      return null;
    }
  },

  stop: async (flowId) => {
    const run = get().current[flowId]?.run;
    if (!run || !isRunning(run)) return;
    await flowsCancelRun(run.id).catch((error) => pushErrorToast(String(error)));
  },

  loadFlow: async (flowId, workspaceId) => {
    try {
      const [pins, newest, active] = await Promise.all([
        flowsListPins(flowId),
        get().current[flowId] ? Promise.resolve([] as FlowRunRow[]) : flowsListRuns(flowId, 1),
        flowsActiveRuns(workspaceId),
      ]);
      set((state) => ({ pins: { ...state.pins, [flowId]: pins } }));
      const running = active.find((run) => run.flowId === flowId);
      const pick = running ?? newest[0];
      if (!pick || get().current[flowId]?.run.id === pick.id) return;
      const [detail, logs] = await Promise.all([flowsGetRun(pick.id), flowsRunLog(pick.id).catch(() => [])]);
      if (!detail) return;
      // Something newer may have arrived by event while this was loading.
      const now = get().current[flowId];
      if (now && now.run.startedAt > detail.run.startedAt) return;
      set((state) => ({
        current: {
          ...state.current,
          [flowId]: {
            run: detail.run,
            nodes: Object.fromEntries(detail.nodes.map((node) => [node.nodeId, node])),
            logs: logs.slice(-LOG_LIMIT),
          },
        },
      }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  loadHistory: async (flowId, older) => {
    const existing = get().history[flowId];
    if (existing?.loading) return;
    const before = older && existing?.rows.length ? existing.rows[existing.rows.length - 1].startedAt : null;
    set((state) => ({
      history: { ...state.history, [flowId]: { rows: existing?.rows ?? [], loading: true, more: existing?.more ?? true } },
    }));
    try {
      const rows = await flowsListRuns(flowId, 50, before);
      set((state) => {
        const previous = older ? state.history[flowId]?.rows ?? [] : [];
        const merged = [...previous, ...rows.filter((row) => !previous.some((p) => p.id === row.id))];
        return { history: { ...state.history, [flowId]: { rows: merged, loading: false, more: rows.length === 50 } } };
      });
    } catch (error) {
      set((state) => ({ history: { ...state.history, [flowId]: { rows: existing?.rows ?? [], loading: false, more: false } } }));
      pushErrorToast(String(error));
    }
  },

  loadRun: async (runId) => {
    try {
      const detail = await flowsGetRun(runId);
      if (detail) set((state) => ({ details: { ...state.details, [runId]: detail } }));
      return detail;
    } catch (error) {
      pushErrorToast(String(error));
      return null;
    }
  },

  deleteRun: async (flowId, runId) => {
    try {
      await flowsDeleteRun(runId);
      set((state) => {
        const history = state.history[flowId];
        const details = { ...state.details };
        delete details[runId];
        const current = { ...state.current };
        if (current[flowId]?.run.id === runId) delete current[flowId];
        return {
          details,
          current,
          selectedRun: state.selectedRun === runId ? null : state.selectedRun,
          history: history
            ? { ...state.history, [flowId]: { ...history, rows: history.rows.filter((row) => row.id !== runId) } }
            : state.history,
        };
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  clearRuns: async (flowId) => {
    try {
      await flowsClearRuns(flowId);
      set((state) => {
        const current = { ...state.current };
        if (current[flowId] && !isRunning(current[flowId].run)) delete current[flowId];
        const kept = (state.history[flowId]?.rows ?? []).filter((row) => isRunning(row));
        return {
          current,
          selectedRun: null,
          history: { ...state.history, [flowId]: { rows: kept, loading: false, more: false } },
        };
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  pin: async (flowId, nodeId, ports) => {
    try {
      await flowsPinNode(flowId, nodeId, ports);
      set((state) => ({ pins: { ...state.pins, [flowId]: { ...(state.pins[flowId] ?? {}), [nodeId]: ports } } }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  unpin: async (flowId, nodeId) => {
    try {
      await flowsUnpinNode(flowId, nodeId);
      set((state) => {
        const pins = { ...(state.pins[flowId] ?? {}) };
        delete pins[nodeId];
        return { pins: { ...state.pins, [flowId]: pins } };
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  setPane: (pane) => set({ pane, inspector: pane === "executions" ? null : get().inspector }),
  setLogOpen: (logOpen) => set({ logOpen }),
  openInspector: (inspector) => set({ inspector }),
  selectRun: (selectedRun, nodeId) => set({ selectedRun, selectedRunNode: nodeId ?? null }),
  selectRunNode: (selectedRunNode) => set({ selectedRunNode }),
  loadTriggers: async () => {
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    try {
      const triggers = await flowsTriggerStatus(workspaceId);
      if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) set({ triggers });
    } catch {
      // The view shows what it had; the next change tries again.
    }
  },

  loadWaits: async () => {
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    if (!workspaceId) {
      set({ waits: [] });
      return;
    }
    try {
      const waits = await flowsListWaits(workspaceId);
      if (isMainWindow()) syncWaitRows(workspaceId, waits);
      if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) set({ waits });
    } catch {
      // As above: what is on screen stays until the next change.
    }
  },
}));

/** A run row arrived: it becomes its flow's current run if it is that run or a newer one. */
function adoptRun(run: FlowRunRow): void {
  useFlowRunsStore.setState((state) => {
    const existing = state.current[run.flowId];
    let current = state.current;
    if (!existing || existing.run.id === run.id) {
      current = { ...state.current, [run.flowId]: { run, nodes: existing?.nodes ?? {}, logs: existing?.logs ?? [] } };
    } else if (run.startedAt >= existing.run.startedAt) {
      current = { ...state.current, [run.flowId]: { run, nodes: {}, logs: [] } };
    }
    const history = state.history[run.flowId];
    const rows = history
      ? history.rows.some((row) => row.id === run.id)
        ? history.rows.map((row) => (row.id === run.id ? run : row))
        : [run, ...history.rows]
      : undefined;
    const detail = state.details[run.id];
    return {
      current,
      history: rows && history ? { ...state.history, [run.flowId]: { ...history, rows } } : state.history,
      details: detail ? { ...state.details, [run.id]: { ...detail, run } } : state.details,
    };
  });
}

/** A run's error in a line, in plain words: the engine's own can be a page of output. */
function shortError(raw: string): string {
  const line = (raw ?? "").trim().split("\n").find((part) => part.trim()) ?? "";
  const said = humanizeRaw(line.trim(), useLanguageStore.getState().language === "es");
  return said.length > 200 ? `${said.slice(0, 199)}…` : said;
}

function settled(run: FlowRunRow): void {
  startedHere.delete(run.id);
  // A run nobody started by hand speaks when its flow says so.
  if (run.notify) {
    if (!isMainWindow() || run.notify === "never") return;
    if (run.status === "error" || (run.notify === "always" && run.status === "success")) {
      const failed = run.status === "error";
      notify({
        source: "flows",
        workspaceId: run.workspaceId,
        titleKey: failed ? "flows.run.failedTitle" : "flows.run.doneTitle",
        params: { flow: run.flowName },
        detail: failed ? shortError(run.error) : undefined,
        status: failed ? "error" : "success",
        target: { view: "flows" },
      });
    }
    return;
  }
  if (run.status === "error") {
    const node = run.errorNode
      ? useFlowRunsStore.getState().current[run.flowId]?.nodes[run.errorNode]?.nodeName ?? run.errorNode
      : "";
    const error = shortError(run.error);
    const detail = node ? `${node}: ${error}` : error;
    // One card, even for a run started here: a run can take long enough to walk away from, and
    // the canvas already paints the failed node for whoever stayed.
    if (isMainWindow()) {
      notify({
        source: "flows",
        workspaceId: run.workspaceId,
        titleKey: "flows.run.failedTitle",
        params: { flow: run.flowName },
        detail,
        status: "error",
        target: { view: "flows" },
      });
    }
  } else if (run.status === "success" && isMainWindow() && (run.durationMs ?? 0) >= 30_000) {
    // A long run finished — the kind somebody walks away from.
    notify({
      source: "flows",
      workspaceId: run.workspaceId,
      titleKey: "flows.run.doneTitle",
      params: { flow: run.flowName },
      status: "success",
      target: { view: "flows" },
    });
  }
}

// ------------------------------------------------------------------------------- notifications
//
// A run waiting on a person — an approval, a form, a team's answer — is an `action` row, resolved
// when the wait closes (decided here, on another device, expired, the run stopped). A wait for a
// call or a time waits on nothing the person does, and files nothing.

const WAIT_PREFIX = "flowWait:";
const waitKey = (wait: Pick<FlowWait, "runId" | "id">) => `${WAIT_PREFIX}${wait.runId}:${wait.id}`;
const waitsOnPerson = (wait: FlowWait) => wait.kind === "approval" || wait.kind === "form" || wait.kind === "team";

function fileWait(wait: FlowWait): void {
  registerWaitActions();
  const approval = wait.kind === "approval";
  const actions: NotificationAction[] = approval
    ? [
        { id: "flowWaitApprove", labelKey: "notifications.needs.approve", primary: true, data: { id: wait.id } },
        { id: "flowWaitReject", labelKey: "notifications.needs.reject", data: { id: wait.id } },
        { id: "follow", labelKey: "notifications.needs.review" },
      ]
    : [{ id: "follow", labelKey: "notifications.needs.review", primary: true }];
  notify({
    source: "flows",
    workspaceId: wait.workspaceId,
    titleKey: approval ? "flows.wait.notifyTitle" : "notifications.needs.flowWaiting",
    params: { flow: wait.flowName },
    detail: wait.message || wait.nodeName,
    status: "action",
    key: waitKey(wait),
    // There is no way to name one flow's run in a target yet: Flujos is as close as it gets.
    target: { view: "flows" },
    actions,
    deadline: wait.expiresAt ? Date.parse(wait.expiresAt) || undefined : undefined,
  });
}

/** After a full read of a workspace's open waits: what is open and was never filed is filed (an
 *  event this window missed), and what this workspace's rows wait on that is no longer open leaves. */
function syncWaitRows(workspaceId: string, waits: FlowWait[]): void {
  const live = new Set(waits.map(waitKey));
  const items = useNotificationStore.getState().items;
  for (const wait of waits) {
    if (waitsOnPerson(wait) && !items.some((item) => item.key === waitKey(wait))) fileWait(wait);
  }
  for (const item of items) {
    const key = item.key;
    if (!key?.startsWith(WAIT_PREFIX) || item.status !== "action" || item.resolvedAt !== undefined) continue;
    if (item.workspaceId === workspaceId && !live.has(key)) resolveNotification(key);
  }
}

let waitActionsRegistered = false;

function registerWaitActions(): void {
  if (waitActionsRegistered) return;
  waitActionsRegistered = true;
  const decide = (decision: "approved" | "rejected") => async (_item: unknown, action: NotificationAction) => {
    const id = action.data?.id;
    if (!id) return;
    // `already-decided` is another device getting there first: the `flows:wait` it sent settles
    // the row either way.
    await flowsDecideWait(id, decision).catch((error: unknown) => {
      if (!String(error).includes("already-decided")) pushErrorToast(String(error));
    });
  };
  registerNotificationAction("flowWaitApprove", decide("approved"));
  registerNotificationAction("flowWaitReject", decide("rejected"));
}

let listening = false;

/** Subscribes this window to run events. Idempotent; called by the view on mount. */
export function ensureFlowRunEvents(): void {
  if (listening) return;
  listening = true;
  void listen<FlowRunRow>("flows:run", (event) => {
    const run = event.payload;
    adoptRun(run);
    if (run.status !== "running") {
      settled(run);
      // A run that ended is held nowhere.
      useFlowRunsStore.setState((state) => {
        if (state.paused[run.flowId]?.runId !== run.id) return {};
        const { [run.flowId]: _, ...rest } = state.paused;
        return { paused: rest };
      });
    }
  });
  void listen<FlowPause>("flows:paused", (event) => {
    const pause = event.payload;
    useFlowRunsStore.setState((state) => ({ paused: { ...state.paused, [pause.flowId]: pause } }));
  });
  void listen<{ runId: string; flowId: string }>("flows:resumed", (event) => {
    const { flowId, runId } = event.payload;
    useFlowRunsStore.setState((state) => {
      if (state.paused[flowId]?.runId !== runId) return {};
      const { [flowId]: _, ...rest } = state.paused;
      return { paused: rest };
    });
  });
  void listen<FlowNodeEvent>("flows:node", (event) => {
    const { flowId, runId, node } = event.payload;
    useFlowRunsStore.setState((state) => {
      const live = state.current[flowId];
      const detail = state.details[runId];
      const next: Partial<FlowRunsState> = {};
      if (live && live.run.id === runId) {
        next.current = { ...state.current, [flowId]: { ...live, nodes: { ...live.nodes, [node.nodeId]: node } } };
      }
      if (detail) {
        const nodes = detail.nodes.some((n) => n.nodeId === node.nodeId)
          ? detail.nodes.map((n) => (n.nodeId === node.nodeId ? node : n))
          : [...detail.nodes, node];
        next.details = { ...state.details, [runId]: { ...detail, nodes } };
      }
      return next;
    });
  });
  void listen<FlowLogEvent>("flows:log", (event) => {
    const { flowId, runId, lines } = event.payload;
    useFlowRunsStore.setState((state) => {
      const live = state.current[flowId];
      if (!live || live.run.id !== runId) return {};
      const logs = [...live.logs, ...lines];
      return { current: { ...state.current, [flowId]: { ...live, logs: logs.length > LOG_LIMIT ? logs.slice(-LOG_LIMIT) : logs } } };
    });
  });
  let triggerTimer: ReturnType<typeof setTimeout> | undefined;
  // A flow that is on but could not be armed when the app started (a credential gone, a port taken): its trigger is not
  // listening, and nothing else says so.
  void listen<{ flowId: string; name: string; error: string }>("flows:arm-failed", (event) => {
    if (!isMainWindow()) return;
    const { flowId, name, error } = event.payload;
    notify({
      source: "flows",
      workspaceId: useWorkspaceStore.getState().activeWorkspaceId,
      titleKey: "notifications.needs.flowArmFailed",
      params: { flow: name || flowId },
      detail: shortError(error),
      status: "warning",
      key: `flowArm:${flowId}`,
      target: { view: "flows" },
    });
  });
  void listen("flows:triggers", () => {
    if (triggerTimer) clearTimeout(triggerTimer);
    triggerTimer = setTimeout(() => void useFlowRunsStore.getState().loadTriggers(), 250);
  });
  useWorkspaceStore.subscribe((state, previous) => {
    if (state.activeWorkspaceId !== previous.activeWorkspaceId) {
      void useFlowRunsStore.getState().loadTriggers();
      void useFlowRunsStore.getState().loadWaits();
    }
  });
  void useFlowRunsStore.getState().loadTriggers();
  void useFlowRunsStore.getState().loadWaits();
  // A run started or stopped waiting for someone. An approval that opens is also a notification:
  // it is a question, and the person it is for may be in another app.
  void listen<FlowWait>("flows:wait", (event) => {
    const wait = event.payload;
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    if (wait.workspaceId === workspaceId) {
      useFlowRunsStore.setState((state) => ({
        waits: wait.decidedAt ? state.waits.filter((w) => w.id !== wait.id) : [...state.waits.filter((w) => w.id !== wait.id), wait],
      }));
    }
    if (!isMainWindow()) return;
    if (wait.decidedAt) resolveNotification(waitKey(wait));
    else if (waitsOnPerson(wait)) fileWait(wait);
  });
  // An AI node's model call is about to start: every window lists it under the flow's name, before
  // the engine's own banner would file it as a run nobody here started.
  void listen<FlowAiEvent>("flows:ai", (event) => {
    const { runId, flowName, workspaceId, node } = event.payload;
    useAiRunStore.getState().adopt(runId, {
      kindKey: "flows.aiRunKind",
      detail: `${flowName} · ${node}`,
      workspaceId,
      target: { view: "flows" },
    });
  });
  // A flow filed a chain in Agents. Chains are driven by the main window and only there; marked as
  // driven from outside so a window closed to the tray still advances it — the flow asked.
  void listen<FlowAgentEvent>("flows:agent", (event) => {
    if (!isMainWindow()) return;
    const { chainId, aborted } = event.payload;
    void import("./chainStore").then(async ({ useChainStore }) => {
      const chains = useChainStore.getState();
      if (aborted) {
        await chains.abort(chainId).catch(() => {});
        return;
      }
      await chains.reloadChains().catch(() => {});
      await useChainStore.getState().pump(chainId, { remote: true });
    });
  });
  // A flow asked to show one of the app's views (URLs, files and folders open from Rust).
  void listen<FlowOpenEvent>("flows:open", (event) => {
    if (!isMainWindow()) return;
    const { kind, target } = event.payload;
    if (kind === "view" && target) {
      void import("./uiStore").then(({ useUiStore }) => useUiStore.getState().setActiveView(target as never));
    }
  });
  // A flow asked for a terminal the user can watch: a tab of the repository's (or the active one's)
  // dock, running the command.
  void listen<FlowTerminalEvent>("flows:terminal", (event) => {
    if (!isMainWindow()) return;
    const { command, cwd, projectId, title } = event.payload;
    void Promise.all([import("./terminalStore"), import("./workspaceStore")]).then(([{ useTerminalStore }, { useWorkspaceStore }]) => {
      const project = projectId || useWorkspaceStore.getState().activeProjectId || "";
      if (!project) return;
      void useTerminalStore.getState().runCommand(project, { cwd, command, reuseKey: `flow:${title}`, title });
    });
  });
  void listen<FlowNotifyEvent>("flows:notify", (event) => {
    if (!isMainWindow()) return;
    const { workspaceId, title, body } = event.payload;
    notify({
      source: "flows",
      workspaceId,
      titleKey: "flows.notifyTitle",
      params: { title },
      detail: body,
      status: "info",
      target: { view: "flows" },
    });
  });
}
