import { create } from "zustand";
import { flowsAppEvent } from "../lib/tauri/flowsCommands";
import { broadcast } from "../lib/windowBus";
import { isMainWindow } from "../lib/windowIdentity";
import { listen } from "@tauri-apps/api/event";
import {
  abortChain,
  approveChainGate,
  claimNextChainStep,
  completeChainStep,
  runChainStepCheck,
  createAgentChain,
  createContinuationChain,
  aiClassifyFailure,
  chainExtraLap,
  chainUseBackup,
  createStoryChain,
  deleteChain,
  deleteChainTemplate,
  getChainDetail,
  getSetting,
  harvestChainStep,
  listAgentChains,
  listGatedChains,
  listParkedChains,
  listChainTemplates,
  listWorkspaceChainSteps,
  listScheduledResumes,
  notifyStateChange,
  resumeChain,
  rerunChainFrom,
  retryChainStep,
  setChainGroup,
  setChainPinned,
  setChainResumeAt,
  setChainStepInput,
  setChainStepSkipped,
  skipChainStep,
  upsertChainTemplate,
} from "../lib/tauri/commands";
import { AUTO_RESUME_QUOTA_KEY, isEnginePause, isReviewerStop, quotaResumeAt } from "../lib/chainPause";
import {
  approveHybridPlan,
  createHybridTask,
  upsertHybridTemplate,
  type HybridCheck,
  type HybridItemEdit,
} from "../lib/tauri/hybridCommands";
import { onTurnSettled } from "./agentEvents";
import { deleteWithUndo } from "../lib/undoableDelete";
import { useAgentsStore } from "./agentsStore";
import { newRunId, useAiRunStore } from "./aiRunStore";
import { translate } from "./languageStore";
import {
  notify,
  reconcileNotifications,
  registerNotificationAction,
  resolveNotification,
  useNotificationStore,
  type NotificationAction,
  type NotificationTarget,
} from "./notificationStore";
import { pushErrorToast, useToastStore } from "./toastStore";
import { useWorkspaceStore } from "./workspaceStore";
import type { TranslationKey } from "../lib/i18n/translations";
import type {
  AgentChain,
  AgentChainStep,
  ChainDetail,
  ChainRepo,
  ChainStepBrief,
  GatedChain,
  ParkedChain,
  ChainTemplate,
  HybridTemplateConfig,
  NewChainStep,
  NewStoryWorkItem,
} from "../types/domain";

/** What `approve_chain_gate` answers when the step the caller named is not the one the chain is
 *  parked at. A wire constant — it must match `queries::GATE_MOVED`. */
const GATE_MOVED = "chain.gateMoved";

/** How often a step whose run outlived the webview is re-checked for its turn landing. */
const HARVEST_POLL_MS = 5_000;
/** After this long with no turn on disk, a recovered step is given up on and its run stopped. */
const STEP_TIMEOUT_MS = 45 * 60_000;
/** The first wait before a failed turn is sent again; it doubles per attempt already spent. A
 * provider having a bad minute (`529 Overloaded`) is the case this is for, and re-sending into it
 * the instant it answers is how three attempts used to be spent in as many seconds. */
const RETRY_BACKOFF_MS = 15_000;
const RETRY_BACKOFF_MAX_MS = 120_000;
/** How long a chain whose repository was busy waits before asking again, when nothing else frees
 * it sooner. An agent turn settling in that repository wakes it at once (see `onTurnSettled`); this
 * is for the lease holders that announce nothing — a panel chat, a commit message, a wiki run. */
const BUSY_RECHECK_MS = 30_000;
/** `setTimeout`'s ceiling (2^31-1 ms, about 24.8 days). A longer wait is re-armed when it fires. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The chain scheduler.
 *
 * It is deliberately thin. Every decision — is the repository still there, is the next step gated,
 * whose turn is it, is the plan finished — is made by `claim_next_chain_step` inside one
 * transaction on the backend; this store's whole job is to ask, carry out the answer, and report
 * back. That split is what makes the feature survive being killed: the driver is frontend code
 * that can die between any two lines, so nothing may exist in an engine that is not already
 * recorded on disk.
 *
 * It also never dispatches on its own initiative. A chain moves when the user starts it, when a
 * turn in its repository settles (which is the only moment a blocked chain can become unblocked),
 * or when the user approves a gate. Hidden in the tray it only carries on what a person set moving
 * (see `inMotion`): an agent turn edits a real working copy, and a plan nobody started in this
 * session must not wake up with nothing on screen.
 */
interface ChainState {
  workspaceId: string | null;
  chains: AgentChain[];
  /** Reusable plans. Configuration, so they load with the workspace and never carry run state. */
  templates: ChainTemplate[];
  /** Steps of whichever chain is open, keyed by chain id. Only the open one is loaded. */
  stepsByChain: Record<string, AgentChainStep[]>;
  /** Every chain's steps, slim — what the task list needs to draw a chain as a group and to give
   * its icon a state. `stepsByChain` stays the full, single-chain load the detail pane reads. */
  briefsByChain: Record<string, ChainStepBrief[]>;
  /** The repository set of whichever chains have been opened. Loaded with the detail, like the
   * steps: the list draws a count, which rides on the chain row itself. */
  reposByChain: Record<string, ChainRepo[]>;
  selectedId: string | null;
  /** The template open in the middle column, if any. Mutually exclusive with a chain and a task. */
  selectedTemplateId: string | null;
  /** True while the window is hidden to the tray — nothing dispatches then. */
  background: boolean;
  /**
   * Every plan parked on a human decision, **across every workspace**.
   *
   * The one thing in this store that is not scoped to `workspaceId`, and the exception is the
   * point. Everything else here feeds the Agents view, which shows one workspace; this feeds the
   * status bar, which is the app's single answer to "is anything waiting on me?" — and a gate is a
   * plan that has *stopped*. Scoped like the rest, a plan parked in workspace A vanished from that
   * bar the moment the user looked at B, and when it was the only row the indicator unmounted
   * altogether. Each gate is also an `action` row in the notification centre (`syncGateRows`),
   * resolved when the gate clears by any path — this list is what both read.
   *
   * Read whole from the backend rather than filtered out of `chains`, since `chains` holds one
   * workspace by construction. Deliberately **not** cleared by `setWorkspace`.
   */
  gatedChains: GatedChain[];
  /** Plans parked on the person for another reason than a gate. See `ParkedChain`. */
  parkedChains: ParkedChain[];
  /** Re-reads the cross-workspace gate list. Cheap and idempotent; called wherever a chain's status
   *  can have changed, local or remote. */
  refreshGates: () => Promise<void>;

  setWorkspace: (id: string | null) => Promise<void>;
  select: (chainId: string | null) => Promise<void>;
  /** Opens a template in the middle column. Mirrors `select`, including which store clears which. */
  selectTemplate: (templateId: string | null) => void;
  refresh: (chainId: string) => Promise<void>;
  /** Re-reads the whole chain list and its step briefs for the workspace already loaded, keeping
   *  the selection. The list-level counterpart to `refresh`, which reloads a single chain.
   *
   *  Same reason as `agentsStore.reloadTasks`: `setWorkspace(currentId)` early-returns, and
   *  forcing it past that throws away `selectedId`, `stepsByChain` and every harvest timer with
   *  it. Used when the rows moved underneath a view nobody navigated — a gate approved from a
   *  phone (see `state:invalidate` in `App.tsx`). */
  reloadChains: () => Promise<void>;
  create: (input: {
    /** The whole repository set, first one first. */
    projectIds: string[];
    title: string;
    goal: string;
    steps: NewChainStep[];
    agentProjectId: string;
    start: boolean;
  }) => Promise<ChainDetail>;
  /** A story run: 2N steps built in Rust from the work item, parked before the first one that
   * writes anything. */
  createStory: (input: {
    projectIds: string[];
    title: string;
    notes: string;
    analystAgentId: string;
    implementerAgentId: string;
    agentProjectId: string;
    workItem: NewStoryWorkItem;
    start: boolean;
  }) => Promise<ChainDetail>;
  /** A hybrid run: a subscription agent plans and reviews, the local model writes. Several
   * repositories make one plan across them; `directFiles` a direct run (no plan, no review). The
   * steps and the frozen configuration are built in Rust — see `create_hybrid_task`. */
  createHybrid: (input: {
    projectIds: string[];
    title: string;
    goal: string;
    plannerAgentId: string;
    agentProjectId: string;
    gate: boolean;
    start: boolean;
    directFiles?: string[] | null;
    overrides?: { review_mode?: string; delegate?: string; checks?: string[] } | null;
  }) => Promise<ChainDetail>;
  /**
   * Approves a story run's plan: which repositories go ahead, and with what written into each.
   *
   * The order is the whole of it. Dropping a repository takes its step out of `pending` *before*
   * the gate is approved, so `approve_chain_gate` — which acts on whatever is pending next — can
   * never clear a gate onto a step the user just said no to. With every repository dropped there is
   * nothing pending left and the chain lands on `done`, which is the honest outcome of "none of
   * these need to change".
   */
  approvePlan: (
    chainId: string,
    decisions: Array<{ stepId: string; include: boolean; input: string }>,
  ) => Promise<void>;
  /**
   * Advances a chain by at most one step. Safe to call repeatedly and concurrently.
   *
   * `remote: true` means a person asked for this from somewhere other than this window — a phone
   * approving a gate — and it is what lets the step run with the window hidden in the tray. A pump
   * made while the window is on screen earns the same, for the rest of the plan's run. See
   * `inMotion` and the `background` guard inside.
   *
   * The chain does **not** have to belong to the loaded workspace. It is claimed and run by id, and
   * a chain from anywhere else is deliberately not filed into this window's lists — see
   * [`applyChain`] and `refresh`.
   */
  pump: (chainId: string, opts?: { remote?: boolean }) => Promise<void>;
  /**
   * Clears the gate the chain is parked at.
   *
   * `stepId` is the step whose gate the caller drew, checked by the backend against the step the
   * chain is actually waiting on. Pass it from anything showing a gate; omit it only when the caller
   * has just rewritten the step set itself and its copy of the statuses is deliberately behind
   * disk — see `approvePlan`.
   */
  approve: (chainId: string, input: string, stepId?: string) => Promise<void>;
  /** A hybrid run's plan gate: the edits, the ticked checks and the note in one atomic answer, then
   *  the same refresh-and-move `approve` does. False when the gate had moved or the call failed. */
  approveHybrid: (input: { chainId: string; stepId: string; edits: HybridItemEdit[]; checks: HybridCheck[]; note: string }) => Promise<boolean>;
  skip: (chainId: string) => Promise<void>;
  retry: (chainId: string) => Promise<void>;
  /** "Do that again, but…" — back to one step, carrying the user's own words, and moving. */
  rerunFrom: (chainId: string, stepIndex: number, note: string) => Promise<void>;
  /** `unattended` is an automatic resume firing: the user asked for it in advance, which is the same
   * exemption from the tray guard a phone's tap gets — see `pump`. */
  resume: (chainId: string, opts?: { unattended?: boolean }) => Promise<void>;
  /**
   * Arms (an instant in ms) or disarms (`null`) the automatic resume of a chain paused on its
   * engine. Consent to one pause: the backend drops it on any transition and on a restart.
   */
  setAutoResume: (chainId: string, at: number | null) => Promise<void>;
  /** A chain a reviewer parked goes back to the worker once more (see `chain_extra_lap`). */
  extraLap: (chainId: string, stepId: string) => Promise<void>;
  abort: (chainId: string) => Promise<void>;
  remove: (chainId: string) => Promise<void>;
  /** Deletes a plan with an Undo card instead of a confirmation. See `deleteWithUndo`. */
  removeWithUndo: (chainId: string) => void;
  /** Stops anything live and aborts every chain of a repository that is about to be deleted. */
  abortForProject: (projectId: string) => Promise<void>;
  /** Files the chain under an `AgentProject`, or unfiles it with `""` — a folder, not the
   * repository the steps run in. */
  setGroup: (chainId: string, agentProjectId: string) => Promise<void>;
  setPinned: (chainId: string, pinned: boolean) => Promise<void>;
  /** Drops a deleted folder's id off every chain that pointed at it. */
  forgetProject: (agentProjectId: string) => void;

  reloadTemplates: () => Promise<void>;
  /** Returns the saved template, or `null` when there is no workspace to save it into. Callers need
   * the id back: without it, a second save from the same dialog creates a second template rather
   * than overwriting the one it just made. */
  saveTemplate: (input: {
    id?: string;
    name: string;
    description: string;
    steps: NewChainStep[];
  }) => Promise<ChainTemplate | null>;
  /** Saves a hybrid task's setup as a template — `null` when there is no workspace to save into. */
  saveHybridTemplate: (input: {
    id?: string;
    name: string;
    description: string;
    config: HybridTemplateConfig;
  }) => Promise<ChainTemplate | null>;
  removeTemplate: (id: string) => Promise<void>;
  /** Seeds a chain from a finished task: step 1 is that task, already done. */
  continueFrom: (input: {
    sourceTaskId: string;
    title: string;
    goal: string;
    steps: NewChainStep[];
    agentProjectId: string;
    start: boolean;
  }) => Promise<ChainDetail>;
}

/** One advance per chain at a time. A second `pump` while one is in flight would claim the same
 * step twice — the backend would refuse the second, but the wasted round trip is avoidable. */
const inFlight = new Set<string>();

/**
 * Chains a person has set moving, and which keep moving with the window hidden in the tray.
 *
 * # Why the flag outlives the click that set it
 *
 * `background` stops this window starting engines nobody asked for while it is hidden in the tray —
 * a launch at login straight into the tray loads every workspace, and a plan left queued from a
 * past session must not wake up and rewrite a working copy with nothing on screen. But a plan the
 * user started, approved or resumed *was* asked for, and it used to stop at the next step the moment
 * the window was closed to the tray: the step in flight finished, `settleStep`'s pump found
 * `background` set, and a ten-step plan left running over lunch had done one step by the afternoon.
 * The same holds for a gate approved from a phone, which is where this set started.
 *
 * So any pump made while the window is on screen — or for a phone, or by an automatic resume the
 * user armed in advance — marks the chain, and the mark stays until the chain stops on its own: the
 * next thing that parks it (a gate, a failure, the end of the plan, a stop) clears it, and only a
 * person's next answer re-marks it. What the tray still holds back is exactly what nobody asked for
 * in this session. The run itself stays visible: the status bar and the tray's own activity show it,
 * and the phone can stop it.
 */
const inMotion = new Set<string>();
/**
 * Poll timers for steps adopted after a reload, keyed by step id.
 *
 * The chain id travels with the timer rather than being looked up in `stepsByChain`. That lookup is
 * what used to tie harvesting to the loaded workspace — `stepsByChain` holds one workspace, so
 * "which timers belong to this chain?" stopped being answerable the moment the user looked
 * elsewhere, and the blunt answer was to stop all of them on every switch. Two extra words per
 * entry buy the question an answer that does not depend on where anybody is standing.
 */
const harvesting = new Map<string, { timer: ReturnType<typeof setInterval>; chainId: string }>();

/**
 * Stops every timer one chain owns.
 *
 * Harvesting is pure recovery bookkeeping — it exists to collect the result of a run that outlived
 * a webview reload — and it only ever cleared itself from inside its own callback, when the run it
 * was watching finished. A step the user aborts or deletes never reaches that branch, so its timer
 * kept firing every four seconds for the rest of the session, holding its closure and spending an
 * IPC round trip and a database read each time on a chain that no longer exists. Nothing is lost by
 * stopping those: there is no result left to collect, and `adoptRunningSteps` re-adopts cleanly if
 * the chain is resumed, since its guard is `harvesting.has(step.id)`.
 *
 * **Aborting is the only reason to stop one from outside.** Changing workspace is not — see the note
 * in `setWorkspace` — and a timer whose step has been deleted needs nobody: `harvestChainStep`
 * answers `gone` and it clears itself, which is what covers a chain destroyed in a workspace this
 * window is not holding.
 *
 * Asked of the timers rather than of `stepsByChain`: that map holds the workspace on screen, so it
 * answers "no steps" for a chain aborted from anywhere else, which is exactly the case where a
 * timer would be left behind.
 */
function stopHarvestingForChain(chainId: string): void {
  for (const [stepId, entry] of harvesting) {
    if (entry.chainId !== chainId) continue;
    clearInterval(entry.timer);
    harvesting.delete(stepId);
  }
}

/** Which cross-workspace gate read is the current one. See `refreshGates`. */
let gatesSeq = 0;

/**
 * Chains sitting out a wait before their next claim, by chain id.
 *
 * Two waits, told apart by `busy`. A failed turn is re-sent after a backoff rather than the instant
 * it failed; a turn refused because somebody else holds the repository is re-asked after
 * `BUSY_RECHECK_MS`, or as soon as an agent turn in that repository settles. Before these, both
 * went straight back to `pump`: a busy repository bounced the step three times in a row and failed
 * the plan while the user typed in another task, and an overloaded provider got its three attempts
 * in the same second.
 *
 * Held here rather than on disk because a wait is a scheduling detail of this window's driver, not
 * state anybody else reads: the row stays `queued`, which is the truth, and a reload that forgets
 * the wait costs one early claim, not a wrong answer.
 */
const held = new Map<string, { until: number; busy: boolean; timer: ReturnType<typeof setTimeout> }>();

/** Automatic-resume timers, by chain id. See `armResumes`. */
const resumeTimers = new Map<string, ReturnType<typeof setTimeout>>();

function release(chainId: string): void {
  const entry = held.get(chainId);
  if (!entry) return;
  clearTimeout(entry.timer);
  held.delete(chainId);
}

function forgetTimers(chainId: string): void {
  release(chainId);
  const timer = resumeTimers.get(chainId);
  if (timer !== undefined) clearTimeout(timer);
  resumeTimers.delete(chainId);
}

/** How long to wait before re-sending a turn that failed on its `attempts`th try. */
export function retryDelay(attempts: number): number {
  const spent = Math.max(1, Math.floor(attempts));
  return Math.min(RETRY_BACKOFF_MS * 2 ** (spent - 1), RETRY_BACKOFF_MAX_MS);
}

export const useChainStore = create<ChainState>((set, get) => ({
  workspaceId: null,
  chains: [],
  gatedChains: [],
  parkedChains: [],
  templates: [],
  stepsByChain: {},
  briefsByChain: {},
  reposByChain: {},
  selectedId: null,
  selectedTemplateId: null,
  background: false,

  setWorkspace: async (id) => {
    if (get().workspaceId === id) return;
    // **Harvesting deliberately survives this.**
    //
    // Every timer used to be cleared here, on the grounds that `stepsByChain` was about to be
    // thrown away and a poller would be watching a step this store could no longer name. That was
    // true of the *bookkeeping* and false of the *work*: a harvest timer is how the result of a run
    // that outlived a webview reload gets collected at all, and killing it meant a plan recovered
    // that way simply stopped advancing for as long as the user was looking at another workspace —
    // silently, since an adopted step has no live promise and nothing else to report it. Which
    // workspace is on screen is not a fact about whether a result is worth collecting.
    //
    // What made it safe to keep is that the callback writes nothing workspace-scoped without a
    // guard of its own: `refresh` declines a chain the loaded list does not hold, `applyChain`'s
    // `map` simply matches nothing, and `pump` is workspace-agnostic by design (it is what advances
    // a chain on a phone's behalf). The one thing that did depend on `stepsByChain` — finding a
    // chain's timers in order to stop them — now travels with the timer instead.
    set({
      workspaceId: id,
      chains: [],
      templates: [],
      stepsByChain: {},
      briefsByChain: {},
      reposByChain: {},
      selectedId: null,
      selectedTemplateId: null,
    });
    // Before the early return below, and unscoped: the gate list spans every workspace, so it is
    // just as true for a switch to none as for a switch to another one — and this is the call that
    // populates it at boot.
    void get().refreshGates();
    // Same reasoning for the automatic resumes: armed in whichever workspace, fired from this one.
    void armResumes(get);
    if (!id) return;
    const [chains, templates, briefs] = await Promise.all([
      listAgentChains(id).catch(() => [] as AgentChain[]),
      listChainTemplates(id).catch(() => [] as ChainTemplate[]),
      listWorkspaceChainSteps(id).catch(() => [] as ChainStepBrief[]),
    ]);
    set((s) => (s.workspaceId === id ? { chains, templates, briefsByChain: groupBriefs(briefs) } : s));
    // Recovery first, and deliberately *before* the guard below.
    //
    // A step left running by a webview reload has no live promise anywhere; adopting it is how its
    // result gets collected at all, and `adoptRunningSteps` guards its own workspace-scoped write.
    // Three loads and a workspace switch is one keystroke, so skipping this because the user moved
    // during the load would leave that step with nobody watching for it until they came back — the
    // same silent stall that clearing the timers on every switch used to cause.
    for (const chain of chains) {
      if (chain.status === "running") void adoptRunningSteps(chain.id, id, get, set);
    }
    // Starting engines is the other half, and that one *is* worth withholding. `chains` may be a
    // list this store has already decided not to hold, and a queued chain pumped for a workspace
    // nobody is in launches a model against a working copy on the strength of a keystroke the user
    // has already taken back.
    if (get().workspaceId !== id) return;
    // A chain left `running` by a killed session was already demoted to `paused` by
    // `recover_after_restart`; one that is `queued` here is one the user resumed and then closed
    // the view on, so it is picked up rather than left looking about to start.
    for (const chain of chains) {
      if (chain.status === "queued") void get().pump(chain.id);
    }
  },

  select: async (chainId) => {
    // The template goes whatever the argument is: `select(null)` is how a task takes the column,
    // so leaving a template behind would put two things in it.
    set({ selectedId: chainId, selectedTemplateId: null });
    // Exactly one thing occupies the middle column. Cleared from here rather than the other way
    // round because this store may depend on the task store and not the reverse.
    if (chainId) useAgentsStore.setState({ selectedId: null });
    if (chainId) await get().refresh(chainId);
  },

  selectTemplate: (templateId) => {
    set({ selectedTemplateId: templateId, selectedId: null });
    if (templateId) useAgentsStore.setState({ selectedId: null });
  },

  refreshGates: async () => {
    // Sequenced, because this is fired from several places at once — a chain settling, a list
    // reload and a workspace switch can all land within a tick of each other, and two reads
    // resolving out of order would leave the older answer on screen. The counter is bookkeeping,
    // not state: nothing renders it.
    const seq = ++gatesSeq;
    const [gates, parked] = await Promise.all([
      listGatedChains().catch(() => null),
      listParkedChains().catch(() => null),
    ]);
    // A read that did not come back leaves the previous answer standing rather than emptying the
    // bar. "Nothing is waiting on you" is a claim, and one failed query is not grounds for making
    // it — the row the user would stop seeing is the one they most need.
    if (seq !== gatesSeq) return;
    if (gates) set({ gatedChains: gates });
    if (parked) set({ parkedChains: parked });
    if (isMainWindow()) {
      if (gates) syncGateRows(gates);
      if (parked) syncParkedRows(parked);
    }
  },

  reloadChains: async () => {
    const id = get().workspaceId;
    if (!id) return;
    const [chains, briefs] = await Promise.all([
      listAgentChains(id).catch(() => [] as AgentChain[]),
      listWorkspaceChainSteps(id).catch(() => [] as ChainStepBrief[]),
    ]);
    // Templates are deliberately not re-read: nothing reachable from a phone can edit one, so
    // asking for them would be a query per invalidation that can never come back different.
    set((s) => (s.workspaceId === id ? { chains, briefsByChain: groupBriefs(briefs) } : s));
    // Outside the guard above, because the gate list is not this workspace's: whatever moved the
    // chains may well have parked — or freed — a plan somewhere else.
    void get().refreshGates();
  },

  refresh: async (chainId) => {
    // A chain this window's list does not hold belongs to another workspace, and it is here only
    // because a phone asked for it to be advanced (see `pump`). Reading its steps would be a round
    // trip whose answer goes into `stepsByChain` — the map the detail pane draws for the workspace
    // that *is* loaded — so it is skipped rather than filed somewhere it does not belong.
    if (!get().chains.some((c) => c.id === chainId)) return;
    const detail = await getChainDetail(chainId).catch(() => null);
    if (!detail) return;
    set((s) => ({
      chains: s.chains.map((c) => (c.id === chainId ? detail.chain : c)),
      stepsByChain: { ...s.stepsByChain, [chainId]: detail.steps },
      briefsByChain: { ...s.briefsByChain, [chainId]: detail.steps.map(briefOf) },
      reposByChain: { ...s.reposByChain, [chainId]: detail.repos },
    }));
  },

  create: async ({ projectIds, title, goal, steps, agentProjectId, start }) => {
    // Read before the await, never after: this is the workspace the plan was authored in, and it is
    // the only moment at which that is still an observable fact. See `adoptDetail`.
    const startedIn = get().workspaceId;
    const detail = await createAgentChain(projectIds, title, goal, steps, agentProjectId);
    adoptDetail(detail, startedIn, set);
    // Created parked, then queued in a separate call: nothing in this app starts an engine as a
    // side effect of writing a row.
    if (start) {
      await resumeChain(detail.chain.id).then((chain) => chain && applyChain(chain, set));
      void get().pump(detail.chain.id);
    }
    return detail;
  },

  createStory: async ({
    projectIds,
    title,
    notes,
    analystAgentId,
    implementerAgentId,
    agentProjectId,
    workItem,
    start,
  }) => {
    const startedIn = get().workspaceId;
    const detail = await createStoryChain({
      projectIds,
      title,
      notes,
      analystAgentId,
      implementerAgentId,
      agentProjectId,
      workItem,
    });
    adoptDetail(detail, startedIn, set);
    if (start) {
      await resumeChain(detail.chain.id).then((chain) => chain && applyChain(chain, set));
      void get().pump(detail.chain.id);
    }
    return detail;
  },

  createHybrid: async ({ projectIds, title, goal, plannerAgentId, agentProjectId, gate, start, directFiles, overrides }) => {
    const startedIn = get().workspaceId;
    const detail = await createHybridTask({
      project_ids: projectIds,
      title,
      goal,
      planner_agent_id: plannerAgentId,
      agent_project_id: agentProjectId,
      gate,
      direct_files: directFiles ?? null,
      overrides: overrides ?? null,
    });
    adoptDetail(detail, startedIn, set);
    if (start) {
      await resumeChain(detail.chain.id).then((chain) => chain && applyChain(chain, set));
      void get().pump(detail.chain.id);
    }
    return detail;
  },

  approvePlan: async (chainId, decisions) => {
    // Sequential, and dropped before kept: `approve_chain_gate` reads "the next pending step", so
    // every no has to be off the board before the yes is recorded.
    for (const decision of decisions.filter((d) => !d.include)) {
      await setChainStepSkipped(decision.stepId, true).catch(() => undefined);
    }
    const kept = decisions.filter((d) => d.include);
    for (const decision of kept) {
      // Re-included: a repository the user had unticked and then thought better of is still
      // `skipped` on disk, and a step that is not pending is one the input write below ignores.
      await setChainStepSkipped(decision.stepId, false).catch(() => undefined);
      await setChainStepInput(decision.stepId, decision.input).catch(() => undefined);
    }
    // `""`, deliberately: the message for the gated step was just written by the loop above, and
    // approving with an empty input is what tells the backend to send exactly that.
    //
    // And no step id, equally deliberately: the loop above just moved several steps in and out of
    // `pending` on disk, and this store's copy of their statuses is a plan ago. Naming a step from
    // it would name one this call itself had skipped, and the precondition would refuse the very
    // approval it exists to protect. Nothing is lost — this dialog *is* the read of the gate, and
    // it was open across the writes.
    await get().approve(chainId, "");
  },

  pump: async (chainId, opts) => {
    // # The single most important guard in the multi-window work
    //
    // This function *claims* a step: it asks the backend for the next one, marks it running and
    // launches an engine against a real working copy. Two windows running it would both claim —
    // the backend refuses the second, so nothing is corrupted, but the round trip is wasted and,
    // worse, whichever window lost the race would sit watching for output that is being produced
    // on behalf of the other's claim.
    //
    // So exactly one window advances chains, and it is the main one — which is also the window
    // that is always open, and the only one with a status bar to show the run in. A satellite with
    // a genuine reason to advance a chain (its Agents view has a start button and gates to
    // approve) asks for it instead.
    if (!isMainWindow()) {
      broadcast({ kind: "pump", chainId });
      return;
    }
    // Recorded before either guard, and that ordering matters twice over. What follows may leave the
    // chain queued for `settleStep` to pick up minutes from now, by which time the tap that
    // authorised it is long over — and an approval that lands while this chain is already mid-advance
    // returns at the very next line, which would otherwise throw the authorisation away with it.
    if (opts?.remote || !get().background) inMotion.add(chainId);
    // A chain sitting out a wait is claimed by its own timer when the wait is over. Every other
    // door into here — a turn settling in the repository, the window coming back, a workspace
    // load — would otherwise walk straight past the backoff it is observing.
    const wait = held.get(chainId);
    if (wait && wait.until > Date.now()) return;
    if (inFlight.has(chainId)) return;
    // The tray guard. `background` exists so a hidden window does not start engines nobody asked
    // for; a plan a person set moving — here before the window was hidden, or from a phone — is not
    // that, and keeps going until it parks. See `inMotion`.
    if (get().background && !inMotion.has(chainId)) return;
    inFlight.add(chainId);
    let stepId: string | null = null;
    try {
      // Minted here because the claim records it before the run exists — that is what lets a
      // recovered step be matched back to the turn it produced.
      const runId = newRunId("agent");
      const claim = await claimNextChainStep(chainId, runId);
      applyChain(claim.chain, set);
      if (claim.kind !== "run" || !claim.task || !claim.step) {
        // "Nothing to run" is not "nothing happened": the claim may have frozen a gate's message
        // onto its step, failed one for an unroutable agent, or marked the plan finished. Applying
        // only the chain would leave the pane showing a gate with no message in it.
        //
        // It is also where a remotely driven chain stops moving, so the mark goes with it: whatever
        // parked it wants a person again, and that person's next answer re-marks it.
        inMotion.delete(chainId);
        await get().refresh(chainId);
        return;
      }
      stepId = claim.step.id;
      // The task list is the loaded workspace's, and a chain pumped for a phone need not be from it.
      // Adopting a foreign row would put a task in the tree whose repository is not in the workspace
      // the tree is drawn for; `runTurn` is handed the row directly instead, which is all it needed
      // the store for.
      const agents = useAgentsStore.getState();
      const foreign = claim.task.workspace_id !== agents.workspaceId;
      if (!foreign) agents.adopt(claim.task);
      // Both copies of the step, or the tree would draw the running step as still pending for as
      // long as the turn takes — the next write to either is `settleStep`, minutes later.
      set((s) => ({
        stepsByChain: {
          ...s.stepsByChain,
          [chainId]: (s.stepsByChain[chainId] ?? []).map((step) =>
            step.id === claim.step!.id ? claim.step! : step,
          ),
        },
        briefsByChain: {
          ...s.briefsByChain,
          [chainId]: (s.briefsByChain[chainId] ?? []).map((brief) =>
            brief.id === claim.step!.id ? briefOf(claim.step!) : brief,
          ),
        },
      }));

      await useAgentsStore.getState().runTurn(claim.task.id, claim.message, {
        runId,
        // Only when the store has no row of its own to find — see `foreign` above.
        task: foreign ? claim.task : undefined,
        // The plan, not the step. Both are true of this run, and the plan is the one worth
        // offering: it is where the whole sequence is readable, and the step's own task is one
        // click further in from there.
        about: {
          kindKey: "agents.liveKindChain",
          detail: claim.chain.title || claim.chain.goal,
          // A chain carries no workspace of its own — every one of its queries reaches the
          // workspace through the project. The task the step runs as does, and it is the same one.
          workspaceId: claim.task.workspace_id,
          target: {
            view: "agents",
            projectId: claim.step.project_id,
            select: { kind: "chain", id: chainId },
          },
        },
        onSettle: (outcome) => {
          void settleStep(claim.step!.id, chainId, outcome, get, set);
        },
      });
    } catch (e) {
      // The claim itself failed, or the turn threw somewhere `runTurn` does not cover. A step
      // already marked dispatched must not be left that way: back to `pending`, chain `queued`.
      if (stepId) {
        const chain = await completeChainStep(stepId, "requeue", "", String(e)).catch(() => null);
        if (chain) applyChain(chain, set);
      }
    } finally {
      inFlight.delete(chainId);
    }
  },

  approve: async (chainId, input, stepId) => {
    release(chainId);
    // The one command here that can be refused on a precondition, so the one that has to say so.
    // Every caller invokes this as a bare `void`, and a rejection would be an unhandled one — which
    // is the worst possible shape for "your click did nothing": no message, no reload, and a pane
    // still showing the gate it just failed to clear.
    const chain = await approveChainGate(chainId, input, stepId).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      // A refused precondition comes back as a translation key, the same convention `last_reason`
      // uses and for the same reason — the language is the reader's, not the writer's. Anything
      // else is a real failure and is shown as it arrived.
      pushErrorToast(message === GATE_MOVED ? translate("chain.gateMoved") : message);
      return null;
    });
    if (chain) applyChain(chain, set);
    // The refresh runs either way, and it is the point of the refusal: nothing was written, so the
    // gate that is actually open is the one this re-read brings back.
    await get().refresh(chainId);
    if (chain) void get().pump(chainId);
  },

  approveHybrid: async (input) => {
    release(input.chainId);
    // Refused the same way, and for the same reason, as `approve` above.
    const chain = await approveHybridPlan(input).catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      pushErrorToast(message === GATE_MOVED ? translate("chain.gateMoved") : message);
      return null;
    });
    if (chain) applyChain(chain, set);
    await get().refresh(input.chainId);
    if (chain) void get().pump(input.chainId);
    return chain !== null;
  },

  skip: async (chainId) => {
    release(chainId);
    const chain = await skipChainStep(chainId);
    if (chain) applyChain(chain, set);
    await get().refresh(chainId);
    void get().pump(chainId);
  },

  retry: async (chainId) => {
    // A person asking now does not wait out a backoff the plan set itself.
    release(chainId);
    const chain = await retryChainStep(chainId);
    if (chain) applyChain(chain, set);
    await get().refresh(chainId);
    void get().pump(chainId);
  },

  rerunFrom: async (chainId, stepIndex, note) => {
    const chain = await rerunChainFrom(chainId, stepIndex, note);
    if (chain) applyChain(chain, set);
    await get().refresh(chainId);
    if (chain?.status === "queued") void get().pump(chainId);
  },

  resume: async (chainId, opts) => {
    forgetTimers(chainId);
    const chain = await resumeChain(chainId);
    if (chain) applyChain(chain, set);
    void get().pump(chainId, { remote: opts?.unattended });
  },

  extraLap: async (chainId, stepId) => {
    forgetTimers(chainId);
    const chain = await chainExtraLap(chainId, stepId).catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (!chain) return;
    applyChain(chain, set);
    void get().pump(chainId);
  },

  setAutoResume: async (chainId, at) => {
    const seconds = at === null ? 0 : Math.max(1, Math.floor(at / 1000));
    const chain = await setChainResumeAt(chainId, seconds).catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (chain) applyChain(chain, set);
    await armResumes(get);
  },

  abort: async (chainId) => {
    // Every timer this chain owns, before anything else: an aborted step has no result to harvest,
    // and a poller left behind here is one that never stops (see `stopHarvestingForChain`).
    stopHarvestingForChain(chainId);
    forgetTimers(chainId);
    // "Stop" is the one answer that cannot be followed by another step, so whoever was driving this
    // remotely is no longer driving anything.
    inMotion.delete(chainId);
    // Stop the live step first, or the engine keeps editing a working copy for a plan that no
    // longer exists — the same reason `agentsStore.remove` cancels before deleting.
    const step = (get().stepsByChain[chainId] ?? []).find((s) => s.status === "running");
    if (step?.run_id) await useAiRunStore.getState().cancel(step.run_id);
    const chain = await abortChain(chainId);
    if (chain) applyChain(chain, set);
    await get().refresh(chainId);
  },

  remove: async (chainId) => {
    await get().abort(chainId);
    forgetTimers(chainId);
    // The step tasks go with the chain now — the backend deletes them in the same transaction, and
    // hands back which ones so the task list can forget them here rather than keep drawing rows for
    // work whose plan is gone.
    const orphaned = await deleteChain(chainId);
    if (orphaned.length > 0) useAgentsStore.getState().forget(orphaned);
    resolveChainRows(chainId);
    set((s) => {
      const { [chainId]: _dropped, ...stepsByChain } = s.stepsByChain;
      const { [chainId]: _droppedBriefs, ...briefsByChain } = s.briefsByChain;
      const { [chainId]: _droppedRepos, ...reposByChain } = s.reposByChain;
      return {
        chains: s.chains.filter((c) => c.id !== chainId),
        stepsByChain,
        briefsByChain,
        reposByChain,
        selectedId: s.selectedId === chainId ? null : s.selectedId,
        // Dropped here as well, so a deleted plan stops asking for an answer. The list above is
        // this workspace's; this one is every workspace's, and a chain deleted while parked at a
        // gate would otherwise keep an amber row in the status bar that leads to nothing. Filtered
        // rather than re-read: the row is gone, and that is knowable without a round trip.
        gatedChains: s.gatedChains.filter((g) => g.chain_id !== chainId),
      };
    });
  },

  removeWithUndo: (chainId) => {
    const chain = get().chains.find((candidate) => candidate.id === chainId);
    if (!chain) return;
    const at = get().chains.findIndex((candidate) => candidate.id === chainId);
    const wasSelected = get().selectedId === chainId;
    // A plan still moving is stopped **now**: an agent must not keep editing behind a deleted plan.
    void get().abort(chainId);
    deleteWithUndo({
      message: translate("agents.chainDeleted", { name: chain.title }),
      // Only the lists are filtered: the steps stay in memory so that the real deletion, and an Undo,
      // both find the plan whole.
      hide: () =>
        set((s) => ({
          chains: s.chains.filter((candidate) => candidate.id !== chainId),
          selectedId: s.selectedId === chainId ? null : s.selectedId,
          gatedChains: s.gatedChains.filter((gate) => gate.chain_id !== chainId),
          parkedChains: s.parkedChains.filter((parked) => parked.chain_id !== chainId),
        })),
      restore: () => {
        set((s) => {
          if (s.chains.some((candidate) => candidate.id === chainId)) return {};
          const chains = [...s.chains];
          chains.splice(Math.min(at, chains.length), 0, chain);
          return { chains, selectedId: wasSelected ? chainId : s.selectedId };
        });
        void get().refreshGates();
      },
      commit: () => get().remove(chainId),
    });
  },

  abortForProject: async (projectId) => {
    // Every chain with a step in that repository, not only the ones whose *primary* it is. The
    // database cascades the latter away with the project; the former survive it, and one of them
    // could have a turn running in the working copy that is about to disappear.
    const touched = (chainId: string) =>
      (get().briefsByChain[chainId] ?? []).some((brief) => brief.project_id === projectId);
    const doomed = get().chains.filter(
      (c) => (c.project_id === projectId || touched(c.id)) && !isTerminal(c.status),
    );
    for (const chain of doomed) await get().abort(chain.id);
    set((s) => ({ chains: s.chains.filter((c) => c.project_id !== projectId) }));
    // The database cascades these away with the project; the stores would otherwise keep showing
    // them until the next workspace reload, with a stop button pointing at nothing.
    useAgentsStore.setState((s) => {
      const doomedTasks = new Set(s.tasks.filter((task) => task.project_id === projectId).map((task) => task.id));
      if (doomedTasks.size === 0) return s;
      return {
        tasks: s.tasks.filter((task) => !doomedTasks.has(task.id)),
        live: Object.fromEntries(Object.entries(s.live).filter(([id]) => !doomedTasks.has(id))),
        selectedId: s.selectedId && doomedTasks.has(s.selectedId) ? null : s.selectedId,
      };
    });
    // The gate list is deliberately *not* refreshed here. The chains this repository takes with it
    // go by database cascade, which has not happened yet — the caller deletes the row after this
    // returns — so a read from here would faithfully report every one of them as still waiting.
    // `removeProject` fires it on the other side of the delete instead.
  },

  // Filing and pinning leave `updated_at` alone on both sides — the list is ordered by it, and
  // neither says anything about the plan itself.
  setGroup: async (chainId, agentProjectId) => {
    const chain = get().chains.find((c) => c.id === chainId);
    if (!chain || chain.agent_project_id === agentProjectId) return;
    set((s) => ({
      chains: s.chains.map((c) => (c.id === chainId ? { ...c, agent_project_id: agentProjectId } : c)),
    }));
    await setChainGroup(chainId, agentProjectId);
  },

  setPinned: async (chainId, pinned) => {
    const chain = get().chains.find((c) => c.id === chainId);
    if (!chain || chain.pinned === pinned) return;
    set((s) => ({ chains: s.chains.map((c) => (c.id === chainId ? { ...c, pinned } : c)) }));
    await setChainPinned(chainId, pinned);
  },

  // The delete already unfiled these rows on disk. This is the copy on screen, and it is the
  // caller's to run — `agentsStore.removeProject` cannot reach in here, the dependency between the
  // two stores only runs the other way.
  forgetProject: (agentProjectId) =>
    set((s) => ({
      chains: s.chains.map((c) =>
        c.agent_project_id === agentProjectId ? { ...c, agent_project_id: "" } : c,
      ),
    })),

  reloadTemplates: async () => {
    const id = get().workspaceId;
    if (!id) return;
    const templates = await listChainTemplates(id).catch(() => [] as ChainTemplate[]);
    set((s) => (s.workspaceId === id ? { templates } : s));
  },

  saveTemplate: async ({ id, name, description, steps }) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    const saved = await upsertChainTemplate(id, workspaceId, name, description, steps);
    await get().reloadTemplates();
    return saved;
  },

  saveHybridTemplate: async ({ id, name, description, config }) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return null;
    const saved = await upsertHybridTemplate(id, workspaceId, name, description, config);
    await get().reloadTemplates();
    return saved;
  },

  removeTemplate: async (id) => {
    await deleteChainTemplate(id);
    set((s) => ({ templates: s.templates.filter((template) => template.id !== id) }));
  },

  continueFrom: async ({ sourceTaskId, title, goal, steps, agentProjectId, start }) => {
    const startedIn = get().workspaceId;
    const detail = await createContinuationChain(sourceTaskId, title, goal, steps, agentProjectId);
    adoptDetail(detail, startedIn, set);
    // The seeded step is already `done`, so starting goes straight to the agent the user picked —
    // it never re-runs the task it came from.
    if (start) {
      const chain = await resumeChain(detail.chain.id);
      if (chain) applyChain(chain, set);
      void get().pump(detail.chain.id);
    }
    return detail;
  },
}));

type SetState = (partial: Partial<ChainState> | ((s: ChainState) => Partial<ChainState>)) => void;

function isTerminal(status: AgentChain["status"]): boolean {
  return status === "done" || status === "aborted";
}

/** The slim step the tree draws with, taken off a full row rather than re-read: whoever already
 * holds the detail holds a newer copy than another workspace-wide query would return. */
function briefOf(step: AgentChainStep): ChainStepBrief {
  return {
    id: step.id,
    chain_id: step.chain_id,
    step_index: step.step_index,
    agent_name: step.agent_name,
    instruction: step.instruction,
    gate: step.gate,
    task_id: step.task_id,
    status: step.status,
    project_id: step.project_id,
    project_name: step.project_name,
    phase: step.phase,
  };
}

/** Files a freshly created chain into all four maps and opens it.
 *
 * Filtered rather than blindly prepended: the workspace subscription can have reloaded the list
 * while the create was in flight, and a chain listed twice is a duplicate React key — which does
 * not fail loudly, it silently drops one of the two.
 *
 * `startedIn` is the workspace the create was launched from, read before its await. Every caller
 * reaches here after a round trip, and the authoring modal does not block the app: `workspace.next`
 * / `workspace.prev` (Mod+Alt+PageDown/PageUp) and the command palette both render above it, so the
 * user can genuinely be standing somewhere else by the time the chain comes back. Filing it anyway
 * prepended one workspace's plan into another's list, gave it `selectedId`, and — with `start: true`
 * — pumped it in front of somebody who never asked for it, naming repositories they cannot see. The
 * chain itself still runs; `pump` claims by id and is deliberately workspace-agnostic. What this
 * refuses is drawing it in a list that claims to be a different workspace's. */
function adoptDetail(detail: ChainDetail, startedIn: string | null, set: SetState) {
  set((s) =>
    s.workspaceId !== startedIn
      ? s
      : {
          chains: [detail.chain, ...s.chains.filter((c) => c.id !== detail.chain.id)],
          stepsByChain: { ...s.stepsByChain, [detail.chain.id]: detail.steps },
          briefsByChain: { ...s.briefsByChain, [detail.chain.id]: detail.steps.map(briefOf) },
          reposByChain: { ...s.reposByChain, [detail.chain.id]: detail.repos },
          selectedId: detail.chain.id,
          // A chain started from a template is authored with that template still open; the new chain
          // is what the user is now looking at.
          selectedTemplateId: null,
        },
  );
}

// ------------------------------------------------------------------------------- notifications
//
// What waits on the person — a gate, a pause on the engine, a reviewer that stopped the loop — is an
// `action` row (a spent quota, which may resume by itself, a `warning`), filed from the two
// cross-workspace lists `refreshGates` reads: every local transition and every phone's
// (`state:invalidate` → `reloadChains`) ends in that read, so a gate approved anywhere leaves the bell
// through the same `reconcile`. Main window only.

const GATE_PREFIX = "chainGate:";
/** Stopped by the reviewer: accept, one more lap, or stop. */
const STOPPED_PREFIX = "chainStopped:";
/** Parked on an engine the person has to fix: signed out, no CLI, local model down. */
const ENGINE_PREFIX = "chainEngine:";
/** Parked on a spent quota — not blocked on the person when the automatic resume is armed. */
const QUOTA_PREFIX = "chainQuota:";
/** How long a quota pause must last before it is said: a backup provider usually takes the step
 *  within a beat (`afterQuotaPark`), and that one is not news. */
const QUOTA_SETTLE_MS = 5_000;

const gateKey = (gate: GatedChain) => `${GATE_PREFIX}${gate.chain_id}:${gate.step_id ?? ""}`;

/** Gate keys and parked chains as the last read had them; `null` before the first read. A wait seen
 *  at the first read is filed only when nothing was ever filed for it — it may have been answered
 *  in a previous session, and opening the app is not news. */
let knownGates: Set<string> | null = null;
let knownParked: Map<string, string> | null = null;

function hasRow(key: string): boolean {
  return useNotificationStore.getState().items.some((item) => item.key === key);
}

function chainTarget(chainId: string, projectId: string): NotificationTarget {
  return { view: "agents", projectId: projectId || undefined, select: { kind: "chain", id: chainId } };
}

function syncGateRows(gates: GatedChain[]): void {
  registerChainActions();
  const live = gates.map(gateKey);
  gates.forEach((gate, index) => {
    const key = live[index];
    const fresh = knownGates ? !knownGates.has(key) : !hasRow(key);
    if (!fresh) return;
    // Only an ordinary plan's gate is a plain "go on"; a story run's plan and a hybrid run's are
    // reviewed in their own dialog, with choices a button cannot make.
    const plain = !gate.kind || gate.kind === "chain";
    const actions: NotificationAction[] = [{ id: "follow", labelKey: "notifications.needs.review", primary: true }];
    if (plain) {
      actions.push({
        id: "chainGateApprove",
        labelKey: "notifications.needs.approve",
        data: { chainId: gate.chain_id, stepId: gate.step_id ?? "" },
        phone: { kind: "chainGate", id: gate.chain_id, gate: gate.step_id || undefined, approve: true },
      });
    }
    notify({
      source: "agents",
      // The chain's own home (see `GatedChain.workspace_id`), not the step's repository's.
      workspaceId: gate.workspace_id,
      titleKey: "notifications.needs.chainGate",
      detail: gate.title || gate.goal,
      status: "action",
      key,
      target: chainTarget(gate.chain_id, gate.project_id),
      actions,
    });
  });
  knownGates = new Set(live);
  reconcileNotifications(GATE_PREFIX, live);
}

function parkedKey(parked: ParkedChain): string {
  if (isReviewerStop(parked.reason)) return `${STOPPED_PREFIX}${parked.chain_id}`;
  if (parked.reason === "chain.pausedQuota") return `${QUOTA_PREFIX}${parked.chain_id}`;
  return `${ENGINE_PREFIX}${parked.chain_id}`;
}

function fileParked(parked: ParkedChain): void {
  const key = parkedKey(parked);
  const quota = key.startsWith(QUOTA_PREFIX);
  const titleKey = isReviewerStop(parked.reason)
    ? "notifications.needs.chainStopped"
    : quota
      ? "notifications.needs.chainQuota"
      : parked.reason === "chain.pausedAuth"
        ? "notifications.needs.chainSignIn"
        : "notifications.needs.chainEngine";
  const name = parked.title || parked.goal;
  const why = isReviewerStop(parked.reason) || isEnginePause(parked.reason) ? translate(parked.reason as TranslationKey) : "";
  notify({
    source: "agents",
    workspaceId: parked.workspace_id,
    titleKey,
    detail: why ? `${name} — ${why}` : name,
    status: quota ? "warning" : "action",
    key,
    target: chainTarget(parked.chain_id, parked.project_id),
    actions: [{ id: "follow", labelKey: "notifications.needs.review", primary: true }],
  });
}

function syncParkedRows(parked: ParkedChain[]): void {
  const previous = knownParked;
  for (const entry of parked) {
    const key = parkedKey(entry);
    const fresh = previous ? previous.get(entry.chain_id) !== entry.reason : !hasRow(key);
    if (!fresh) continue;
    if (key.startsWith(QUOTA_PREFIX) && previous) {
      setTimeout(() => {
        const still = useChainStore.getState().parkedChains.some((p) => p.chain_id === entry.chain_id && p.reason === entry.reason);
        if (still) fileParked(entry);
      }, QUOTA_SETTLE_MS);
    } else {
      fileParked(entry);
    }
  }
  knownParked = new Map(parked.map((entry) => [entry.chain_id, entry.reason]));
  const live = parked.map(parkedKey);
  reconcileNotifications(STOPPED_PREFIX, live);
  reconcileNotifications(ENGINE_PREFIX, live);
}

/** A deleted chain stops waiting on anyone. */
function resolveChainRows(chainId: string): void {
  for (const item of useNotificationStore.getState().items) {
    const key = item.key;
    if (!key || item.status !== "action" || item.resolvedAt !== undefined) continue;
    if (key.startsWith(`${GATE_PREFIX}${chainId}:`) || key === `${STOPPED_PREFIX}${chainId}` || key === `${ENGINE_PREFIX}${chainId}`) {
      resolveNotification(key);
    }
  }
}

let chainActionsRegistered = false;

function registerChainActions(): void {
  if (chainActionsRegistered) return;
  chainActionsRegistered = true;
  registerNotificationAction("chainGateApprove", async (_item, action) => {
    const chainId = action.data?.chainId;
    if (!chainId) return;
    // `""` sends the message frozen at the gate, as the detail pane's approve does untouched; the
    // step goes with it as the precondition, so a gate that moved on is refused, not forced.
    await useChainStore.getState().approve(chainId, "", action.data?.stepId || undefined);
  });
}

/** Buckets the workspace-wide load by chain. The backend already ordered it by chain then step
 * index, so each bucket comes out in step order. */
function groupBriefs(briefs: ChainStepBrief[]): Record<string, ChainStepBrief[]> {
  const byChain: Record<string, ChainStepBrief[]> = {};
  for (const brief of briefs) (byChain[brief.chain_id] ??= []).push(brief);
  return byChain;
}

/**
 * Files a chain row that just moved, and tells the phones it moved.
 *
 * # Why the notification lives here and not at the seven callers
 *
 * Every way a chain changes on this side ends in this function: approve, skip, retry, resume,
 * abort, rerun, the claim that starts a step, and `settleStep` when one finishes. That makes it the
 * one place where "the chain is not what your copy says" is unambiguously true, and the one place
 * that cannot be forgotten when an eighth path is added.
 *
 * The gap it closes is the whole of the desktop→phone direction for chains. `approve_chain_gate` is
 * pure SQL and the executor is right here in the webview, so a chain advancing at the desk moved no
 * bytes on disk and printed nothing a phone was subscribed to — the Agents tab kept showing a gate
 * that had been answered, until somebody switched tabs.
 *
 * # Why an unknown chain is dropped rather than inserted
 *
 * `chains` means "the chains of the loaded workspace" — `reloadChains` reads exactly that and
 * `setWorkspace` empties it. Since `pump` now runs chains from *any* workspace on behalf of a phone,
 * inserting whatever came back would draw another workspace's plan in a list that claims to be this
 * one's, with no briefs behind it and no way for the user to reach the repository it names.
 *
 * Nothing loses a row to this: the one caller that files a genuinely new chain is `create`, and it
 * goes through `adoptDetail` first — every other caller is acting on a chain that is already on
 * screen. The notification is unconditional either way, because a chain did move.
 */
function applyChain(chain: AgentChain, set: SetState) {
  set((s) => ({
    chains: s.chains.map((c) => (c.id === chain.id ? chain : c)),
  }));
  // Every local chain transition passes through here, which makes it the one place worth asking the
  // gate question from: a plan that just parked has to appear in the status bar, and one whose gate
  // was just answered has to leave it. The `map` above cannot serve for either, because it only
  // ever touches the workspace this window has loaded — and `pump` advances chains belonging to
  // others on a phone's behalf, so `chain` here is not always one of them.
  void useChainStore.getState().refreshGates();
  notifyStateChange("chains");
}

/**
 * A step has just parked its chain on a spent quota. First choice is not to wait: if the user named a
 * backup provider, that one takes the step and the plan goes on at once (`chain_use_backup`, which
 * also decides who is allowed to). Only when nobody can does the chain stay parked, and then the
 * automatic resume takes over.
 */
async function afterQuotaPark(
  chain: AgentChain,
  stepId: string,
  message: string,
  get: () => ChainState,
  set: SetState,
): Promise<void> {
  if (chain.status !== "paused" || chain.last_reason !== "chain.pausedQuota") return;
  const moved = await chainUseBackup(stepId).catch(() => null);
  if (!moved) return armQuotaResume(chain, message, get);
  applyChain(moved, set);
  const step = (await getChainDetail(chain.id).catch(() => null))?.steps.find((candidate) => candidate.id === stepId);
  if (step) {
    useToastStore
      .getState()
      .pushToast(translate("chain.usedBackupToast", { provider: step.provider, model: step.model }), "info");
  }
  void get().pump(chain.id);
}

/**
 * Arms the automatic resume of a chain that has just parked on its quota. See `quotaResumeAt` for
 * what makes it safe to do without asking each time. Best effort: a failure here leaves the chain
 * exactly as it was — parked, with the checkbox in its banner for the user to tick.
 */
async function armQuotaResume(chain: AgentChain, message: string, get: () => ChainState): Promise<void> {
  if (chain.status !== "paused" || chain.last_reason !== "chain.pausedQuota") return;
  try {
    const enabled = (await getSetting(AUTO_RESUME_QUOTA_KEY).catch(() => null)) !== "false";
    if (!enabled) return;
    const failure = await aiClassifyFailure(message);
    const at = quotaResumeAt(chain, failure, Date.now(), enabled);
    if (at !== null) await get().setAutoResume(chain.id, at);
  } catch {
    /* parked is a fine place to stay */
  }
}

/** Reports a finished step and, when the chain is ready to move again, moves it. */
async function settleStep(
  stepId: string,
  chainId: string,
  outcome: { kind: "ok"; text: string } | { kind: "error"; message: string; busy: boolean } | { kind: "cancelled" },
  get: () => ChainState,
  set: SetState,
) {
  let chain: AgentChain | null = null;
  if (outcome.kind === "ok") {
    // The turn answered. Whether that counts as having *worked* is the check's to say, and it is
    // the one fact in a chain no agent authored — so it is asked before the step is recorded, not
    // after. A step with no check comes back `ran: false` and the line below is what it always was.
    //
    // A check that throws is treated as no check at all rather than as a failure: the command
    // itself already reports a missing binary or an unreadable directory as a failed verdict, so
    // anything reaching here is the IPC call breaking, and failing the step for that would punish
    // the agent for the app's problem.
    const verdict = await runChainStepCheck(stepId).catch(() => null);
    chain = verdict?.ran && !verdict.passed
      ? await completeChainStep(stepId, "check_failed", outcome.text, verdict.output).catch(() => null)
      : await completeChainStep(stepId, "done", outcome.text, "").catch(() => null);
  } else if (outcome.kind === "cancelled") {
    chain = await completeChainStep(stepId, "cancelled", "", "chain.stopped").catch(() => null);
  } else if (outcome.busy) {
    // Never a failure: the turn did not run. Back in the queue, costing the step nothing, and held
    // until whoever has the repository lets go of it (see `held` and `onTurnSettled`).
    chain = await completeChainStep(stepId, "requeue", "", "chain.repoBusy").catch(() => null);
  } else {
    chain = await completeChainStep(stepId, "error", "", outcome.message).catch(() => null);
  }
  if (chain) applyChain(chain, set);
  // A plan that parked on a spent quota carries on by itself once the window reopens, when the
  // standing consent is on and the provider said exactly when.
  if (chain && outcome.kind === "error" && !outcome.busy) void afterQuotaPark(chain, stepId, outcome.message, get, set);
  // The chain row did not come back, but the *step* still moved — and a phone with the chain detail
  // open is reading step rows, not the chain's. `applyChain` is the only other notifier, so without
  // this the one case where it did not run would go out silently.
  else notifyStateChange("chains");
  await get().refresh(chainId);
  // The plan reaching its end, as opposed to one of its steps. Each turn already files its own
  // "agent task finished" through `agentsStore`, but a ten-step chain is the longest-running thing
  // in the app and "they are all done" is the only one of those eleven notifications the user was
  // actually waiting for. `aborted` is the user's own stop, so it stays silent like every other
  // cancelled run. A gate and a pause that waits on the person (engine, reviewer) are filed from
  // the cross-workspace lists instead (`syncGateRows`, `syncParkedRows`), so they can be resolved.
  if (chain && (chain.status === "done" || chain.status === "failed")) {
    // The flows that start when a chain ends ("Evento de CodeFlow"). Best effort: a refusal here
    // must not stop the notification below.
    void flowsAppEvent("agentChainFinished", {
      chainId: chain.id,
      title: chain.title,
      status: chain.status,
      projectId: chain.project_id,
    }).catch(() => {});
  }
  if (chain && (chain.status === "done" || chain.status === "failed")) {
    notify({
      source: "agents",
      titleKey: chain.status === "done" ? "notifications.chainDone" : "notifications.chainFailed",
      // A chain carries no workspace column of its own — every one of its queries reaches the
      // workspace through the first repository of its set — so this is where the stamp comes from,
      // the same route `pump` uses for the run itself. It answers `null` for a workspace this
      // session has never loaded the projects of, and the target below is what repairs that: the
      // project id outranks the stamp in `enterWorkspace`, so a row filed under nothing still lands
      // on the right plan once the workspace it belongs to has been resolved from the repository.
      workspaceId: useWorkspaceStore.getState().workspaceOfProject(chain.project_id),
      target: { view: "agents", projectId: chain.project_id, select: { kind: "chain", id: chain.id } },
      status: chain.status === "done" ? "success" : "error",
      detail: chain.title,
    });
  }
  // Only `queued` continues, and this line is also the whole of the retry loop: a turn that failed
  // with attempts left comes back from `complete_chain_step` as `queued` rather than `failed`, so
  // it is picked up here like any other move. Which attempt it is on is counted in Rust, by the
  // claim — this side never decides to retry, it only carries out a chain that is ready to move.
  // A gate, an exhausted step or a stop all still wait for the user.
  //
  // `remote` carries whatever the last person to ask said, so a plan set moving here or from a phone
  // keeps going with the window in the tray for the whole of its remaining steps rather than for one. It
  // is cleared here the moment the chain stops on something a person has to answer.
  //
  // A turn that failed or bounced is not re-sent on the spot: it waits (see `held`), and its own
  // timer claims it when the wait is over.
  if (chain?.status === "queued" && outcome.kind === "error") {
    const attempts = get().stepsByChain[chainId]?.find((step) => step.id === stepId)?.attempts ?? 1;
    hold(chainId, outcome.busy ? BUSY_RECHECK_MS : retryDelay(attempts), outcome.busy, get);
  } else if (chain?.status === "queued") {
    void get().pump(chainId, { remote: inMotion.has(chainId) });
  } else {
    inMotion.delete(chainId);
  }
}

/** Parks a queued chain for `ms` and claims it when the wait is over — see `held`. The remote mark
 * is left as it was, so a plan a phone is driving keeps going after the wait as it did before it. */
function hold(chainId: string, ms: number, busy: boolean, get: () => ChainState): void {
  release(chainId);
  const timer = setTimeout(() => {
    held.delete(chainId);
    void get().pump(chainId, { remote: inMotion.has(chainId) });
  }, ms);
  held.set(chainId, { until: Date.now() + ms, busy, timer });
}

/**
 * (Re)arms one timer per automatic resume the user has asked for, across every workspace.
 *
 * Read whole from the backend each time — the rows are the consent, and the backend drops one on
 * any move of its chain — so a timer here is only ever a reminder to go and look. When it fires,
 * the row is read again and only a chain still armed and due is resumed: a plan resumed by hand and
 * paused again for another reason must not be moved by a timer set for the first pause.
 *
 * Main window only, like everything else that dispatches.
 */
async function armResumes(get: () => ChainState): Promise<void> {
  if (!isMainWindow()) return;
  const scheduled = await listScheduledResumes().catch(() => null);
  if (!scheduled) return;
  const due = new Map(scheduled.map((entry) => [entry.chain_id, entry.resume_at * 1000]));
  for (const [chainId, timer] of resumeTimers) {
    if (due.has(chainId)) continue;
    clearTimeout(timer);
    resumeTimers.delete(chainId);
  }
  for (const [chainId, at] of due) {
    const existing = resumeTimers.get(chainId);
    if (existing !== undefined) clearTimeout(existing);
    const wait = Math.min(Math.max(0, at - Date.now()), MAX_TIMER_MS);
    resumeTimers.set(
      chainId,
      setTimeout(() => {
        resumeTimers.delete(chainId);
        void (async () => {
          // A wait longer than a timer can hold is re-armed rather than taken early.
          if (Date.now() < at - 1_000) return armResumes(get);
          const still = await listScheduledResumes().catch(() => []);
          const entry = still.find((candidate) => candidate.chain_id === chainId);
          if (!entry || entry.resume_at * 1000 > Date.now() + 1_000) return;
          await get().resume(chainId, { unattended: true });
        })();
      }, wait),
    );
  }
}

/**
 * Steps still marked `running` with no live run behind them — the webview reloaded while the Rust
 * side kept going.
 *
 * They are **not** cancelled: the old turn still holds the repository's lease and will still write
 * its row when it finishes, so the work is waiting to be collected rather than lost. It is polled
 * for until it lands, or until the step has been out there long enough that something is clearly
 * wrong, at which point the run is stopped and the chain parks.
 */
async function adoptRunningSteps(
  chainId: string,
  startedIn: string | null,
  get: () => ChainState,
  set: SetState,
) {
  const detail = await getChainDetail(chainId).catch(() => null);
  if (!detail) return;
  // The read is a round trip and the user may have left in the middle of it, so the two halves of
  // this function part company here.
  //
  // `stepsByChain` is the detail pane's map for the workspace that *is* loaded, so writing another
  // workspace's steps into it would put a chain on screen that does not belong there — the guard
  // stays, and the pane fills in again the next time that workspace is opened.
  //
  // The timers below are the other half, and they are not workspace state at all: they are how the
  // result of a run that outlived a webview reload gets collected. Skipping them because the user
  // walked away mid-load is how a recovered plan used to sit still until somebody came back to
  // watch it. Nothing here needs to be watched.
  if (get().workspaceId === startedIn) {
    set((s) => ({ stepsByChain: { ...s.stepsByChain, [chainId]: detail.steps } }));
  }
  for (const step of detail.steps) {
    if (step.status !== "running" || harvesting.has(step.id)) continue;
    if (useAiRunStore.getState().active[step.run_id]) continue;
    // Measured from the last moment the backend said the run was alive, not from the step's
    // `updated_at`, which is as old as the claim: a hybrid run's local execution can legitimately
    // outlast the timeout, and it is not stuck for being long.
    let lastAlive = Date.parse(step.updated_at);
    /** Polls in a row that found the run neither alive nor landed. */
    let quietPolls = 0;
    const timer = setInterval(() => {
      void (async () => {
        const outcome = await harvestChainStep(step.id).catch(() => null);
        if (outcome?.alive) {
          lastAlive = Date.now();
          quietPolls = 0;
          return;
        }
        // Nothing left to wait for: the step was deleted with its chain, or cascaded away with the
        // repository the chain was filed under — from any workspace, by anyone, including a phone.
        // This is the only stop that does not need somebody to come and ask for it, which is what
        // makes it the right one now that a timer outlives the workspace it was armed in.
        if (outcome?.gone) {
          clearInterval(timer);
          harvesting.delete(step.id);
          return;
        }
        const chain = outcome?.chain ?? null;
        if (chain) {
          clearInterval(timer);
          harvesting.delete(step.id);
          applyChain(chain, set);
          await get().refresh(chainId);
          if (chain.status === "queued") void get().pump(chainId);
          return;
        }
        // Neither running nor landed, twice in a row: the run ended without a turn to collect — it was
        // stopped. Once is not enough, because the turn's row is written just after the run ends.
        if (outcome) quietPolls += 1;
        if (quietPolls >= 2 || Date.now() - lastAlive > STEP_TIMEOUT_MS) {
          clearInterval(timer);
          harvesting.delete(step.id);
          const ended = quietPolls >= 2;
          if (step.run_id && !ended) await useAiRunStore.getState().cancel(step.run_id);
          const parked = await completeChainStep(step.id, "cancelled", "", ended ? "chain.stopped" : "chain.timedOut").catch(
            () => null,
          );
          if (parked) applyChain(parked, set);
          await get().refresh(chainId);
        }
      })();
    }, HARVEST_POLL_MS);
    harvesting.set(step.id, { timer, chainId });
  }
}

/**
 * Wiring, at module scope on purpose.
 *
 * The Agents view is only mounted once the user has visited it, so anything hung off a component
 * effect would leave chains frozen for a session spent in the Graph — and the whole point is that
 * they keep going while you are elsewhere.
 */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId !== previous.activeWorkspaceId) {
    void useChainStore.getState().setWorkspace(state.activeWorkspaceId);
  }
});

/**
 * Everything below drains the queue, and only the main window may.
 *
 * `pump` refuses in a satellite anyway (see its own note), so this is belt as well as braces — but
 * the braces matter: without it a satellite would keep a full copy of the queue-draining machinery
 * running, sending one refused broadcast per settled turn per window. The guard is read once, at
 * module scope, because a window never changes what it is.
 */
if (isMainWindow()) {
  /** The app's first real queue: after *any* agent turn in a repository — chained or hand-typed —
   * every chain waiting on that repository gets another go.
   *
   * "Waiting on that repository" is a question about the chain's *steps*, not about the chain: on a
   * multi-repo plan the next step routinely runs somewhere other than the repository the chain is
   * filed under, and matching on `chain.project_id` alone left those parked until something else
   * happened to nudge them. A chain whose briefs have not loaded yet is pumped anyway — the claim
   * refuses whatever is not runnable, so the cost of asking is one round trip. */
  onTurnSettled((projectId) => {
    const store = useChainStore.getState();
    for (const chain of store.chains) {
      if (chain.status !== "queued") continue;
      const briefs = store.briefsByChain[chain.id];
      const waiting =
        chain.project_id === projectId ||
        briefs === undefined ||
        briefs.some((brief) => brief.project_id === projectId && brief.status === "pending");
      if (!waiting) continue;
      // A chain waiting for this repository to free up is exactly what this turn settling is news
      // for, so its wait ends now. A backoff after a failure is not: the provider has not got any
      // better because somebody else's turn finished.
      if (held.get(chain.id)?.busy) release(chain.id);
      void store.pump(chain.id);
    }
  });

  // Hiding the window does not stop the webview, so without this a plan nobody started in this
  // session would launch engines with nothing on screen. Plans already moving carry on — `inMotion`.
  void listen("app:background", () => useChainStore.setState({ background: true }));
  void listen("app:foreground", () => {
    useChainStore.setState({ background: false });
    const store = useChainStore.getState();
    for (const chain of store.chains) {
      if (chain.status === "queued") void store.pump(chain.id);
    }
  });
}
