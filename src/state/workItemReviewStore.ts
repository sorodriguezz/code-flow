import { create } from "zustand";
import {
  boardCreateChildTasks,
  boardGetWorkItem,
  boardParseItemRef,
  boardUpdateWorkItem,
  deleteWorkItemReview,
  listWorkItemReviews,
  reviewWorkItem,
  saveWorkItemReview,
} from "../lib/tauri/commands";
import { offerUndo, removeWithUndo } from "../components/stories/shared/undo";
import { parseClaudeError } from "../lib/claudeError";
import { loadJiraConnections } from "../lib/jiraConnections";
import { renderMarkdown } from "../lib/markdown";
import { htmlToText, splitCriteriaHtml, storyPayload } from "../lib/workItemHtml";
import { boardLabelKey } from "../lib/boardLabel";
import {
  PUBLISH_PARTS,
  addressOf,
  afterCriteriaPublished,
  changedParts,
  followCriteria,
  hasPart,
  isRewrite,
  mergedCriteria,
  newCriterion,
  newTask,
  stagedOf,
  withLegacyDraft,
  type CriterionProposal,
  type Decision,
  type DescriptionProposal,
  type LegacyDraft,
  type PublishPart,
  type Reviewed,
  type TaskProposal,
} from "../lib/workItemReview";
import { isCancellation, newRunId, useAiRunStore } from "./aiRunStore";
import { translate } from "./languageStore";
import { pushErrorToast, useToastStore } from "./toastStore";
import { useUiStore, viewShown } from "./uiStore";
import { notify } from "./notificationStore";
import type { TranslationKey } from "../lib/i18n/translations";
import { useWorkspaceStore } from "./workspaceStore";
import type {
  BoardProvider,
  BoardWorkItem,
  InvestVerdict,
  ProposedCriterion,
  ProposedTask,
  ReviewFinding,
  ReviewProvenance,
  WorkItemKind,
  WorkItemReviewResult,
  WorkItemReviewRow,
  WorkItemReviewStage,
} from "../types/domain";

/**
 * What each stage says when it lands in the notification centre.
 *
 * Per stage rather than one generic "review finished": these runs are minutes long and a user who
 * fired the criteria and went to read code needs the panel to tell them *which* of the four came
 * back, not merely that something did.
 */
const STAGE_NOTIFICATION: Record<WorkItemReviewStage, TranslationKey> = {
  analyze: "notifications.huAnalyzed",
  description: "notifications.huDescription",
  criteria: "notifications.huCriteria",
  tasks: "notifications.huTasks",
  tasksqa: "notifications.huTasksQa",
};

/**
 * A review session over one item that is already on the board.
 *
 * **What the board says, and what is proposed for it.** The description, the criteria and the tasks
 * each hold the item's own value as it was read and the proposals for it. A proposal is accepted or
 * discarded where it stands, and what is accepted is what goes out when the person publishes:
 * nothing else in this store writes to the board, except the estimate.
 *
 * **Sessions are saved from the moment the item loads**, before any AI has run, and every change
 * after that updates the same row. Reviewing the item again once this one is closed starts another.
 *
 * **A session is addressed by its own row.** The board it belongs to and the item's key are part of
 * what is saved; nothing about where a write lands is taken from what was on screen before.
 */

/**
 * Whether this is judged as a story or as a defect.
 *
 * Matched on the type *name*, because that is all the API gives that is stable across process
 * templates and languages — a Spanish-language project reports "Error" where an English one reports
 * "Bug". Anything unrecognised is reviewed as a story: the story checklist asked of a Feature is
 * merely a stretch, while the bug checklist asked of a requirement is nonsense.
 */
export function kindOf(workItemType: string): WorkItemKind {
  return /bug|error|defect|incidencia|defecto/i.test(workItemType) ? "bug" : "story";
}

/** The estimate as the process itself names it, or an empty string when nobody estimated it. */
export function effortLabel(item: BoardWorkItem): string {
  if (!item.effort) return "";
  const unit = item.effort_field.split(".").pop() ?? "";
  const name = unit === "StoryPoints" ? "story points" : unit === "Size" ? "size" : "effort";
  // Whole numbers print whole: "5 story points", not "5.0".
  return `${Number.isInteger(item.effort) ? item.effort : item.effort.toFixed(1)} ${name}`;
}

/** The analysis stage's answer. Only ever read now, out of sessions saved by earlier builds. */
export interface StoryAnalysis {
  summary: string;
  invest: InvestVerdict[];
  findings: ReviewFinding[];
}

/**
 * How far along a session is. Only `open` can be changed. `published` was how a session ended
 * until 3.0.26, when publishing stopped closing it; those rows read as closed ones that went out.
 */
export type ReviewStatus = "open" | "closed" | "published";

type Published = Partial<Record<PublishPart, { at: string; count: number }>>;

/** A session as it goes to the database and comes back. Read by later builds, so every field is
 * optional on the way in. */
export interface ReviewSessionPayload {
  version: 1 | 2 | 3;
  status: ReviewStatus;
  provider: BoardProvider;
  itemKey: string;
  title: string;
  description: string;
  reproSteps: string;
  criteria: string[];
  /** The item as it was read: what the screen shows and what a later change is measured against. */
  item: BoardWorkItem | null;
  readAt: string;
  analysis: StoryAnalysis | null;
  proposedDescription: DescriptionProposal | null;
  proposedCriteria: CriterionProposal[];
  proposedTasks: TaskProposal[];
  removedCriteria: number[];
  /** How many proposals each stage came back with, which is how "ran and found nothing" stays
   *  distinguishable from "never run". */
  producedByStage: Partial<Record<WorkItemReviewStage, number>>;
  /** Versions 1 and 2 only. */
  draft?: LegacyDraft;
  published: Published;
  projectIds: string[];
  useContext: boolean;
  provenance: Partial<Record<WorkItemReviewStage, ReviewProvenance>>;
}

/** Where an item is, as a story of a set or a link says it. */
export interface ReviewItemRef {
  provider: BoardProvider;
  org: string;
  project?: string;
  id: number;
  key?: string;
  url?: string;
}

/** How a publish ended. `changed`: the board says something else than what was read, and nothing
 * was written. */
export type PublishOutcome = "published" | "failed" | "changed";

/**
 * The saved Jira site, when there is exactly one.
 *
 * `null` for none and for several — both mean the same thing here, which is that the app must not
 * pick. Loading the wrong site's `WEB-12` is not an error the user would notice: it is a different
 * team's issue with a plausible title.
 */
async function theOneJiraSite(): Promise<string | null> {
  const connections = await loadJiraConnections().catch(() => []);
  return connections.length === 1 ? connections[0].site : null;
}

/** The skeleton a hand-added task starts from, in the app's language: it is published as it reads.
 * The prefix is the one the generated tasks carry, so the two sort together on the board. */
function taskSkeleton(kind: "dev" | "qa", flavour: "plain" | "gherkin"): TaskProposal {
  const detailKey: TranslationKey =
    kind === "dev"
      ? "huReview.taskTemplateDev"
      : flavour === "gherkin"
        ? "huReview.taskTemplateQaGherkin"
        : "huReview.taskTemplateQaList";
  return newTask(kind, kind === "qa" ? "[QA] " : "", translate(detailKey));
}

interface WorkItemReviewState extends Reviewed {
  /** What the user pasted: a link, a bare id, or a Jira key. */
  input: string;
  /** The Azure organisation a bare number is looked up in. Not the open item's: choosing where to
   *  search must never change where a review is published. */
  lookupOrg: string;
  /** The organisation or site of the open item. */
  org: string;
  provider: BoardProvider;
  /** The board's own name for the item (`PROJ-123`). Empty on Azure, where the id is the address. */
  itemKey: string;
  /** The repositories the review reads. None is a real choice: the item is judged on its text. */
  projectIds: string[];
  /** Whether the workspace's saved context notes travel with the item. */
  useContext: boolean;
  loading: boolean;
  error: string;
  item: BoardWorkItem | null;
  /** When the item was last read from its board. */
  readAt: string;

  /** The item as text. What the board says, never edited here. */
  title: string;
  description: string;
  /** A bug's steps, a different field from the description on Azure. */
  reproSteps: string;

  analysis: StoryAnalysis | null;
  producedByStage: Partial<Record<WorkItemReviewStage, number>>;
  /**
   * Run ids in flight, by session and then by stage. Keyed by session because a run outlives the
   * screen it was started from: its answer is filed into the saved session (`landOffScreen`).
   */
  runsBySession: Record<string, Partial<Record<WorkItemReviewStage, string>>>;
  provenance: Partial<Record<WorkItemReviewStage, ReviewProvenance>>;
  published: Published;
  /** The part being written to the board, if any. Nothing can be edited meanwhile. */
  publishing: PublishPart | null;
  /** Why each part that failed to publish did, until the next try. */
  publishErrors: Partial<Record<PublishPart, string>>;
  /** The item as the board has it now, when it is not what was read. */
  boardNow: BoardWorkItem | null;
  status: ReviewStatus;

  /** The open session's row id; empty with nothing open. */
  sessionId: string;
  /** The workspace the open session is filed under, which is not always the active one: leaving a
   *  workspace saves its session after the switch. */
  workspaceId: string | null;
  history: WorkItemReviewRow[];
  /** Why the saved reviews could not be read. The ones already listed stay. */
  historyError: string;

  /** A change the last completed write did not cover. */
  dirty: boolean;
  saving: boolean;
  saveError: string;
  savedAt: string | null;

  setInput: (input: string) => void;
  setLookupOrg: (org: string) => void;
  /** Writes the estimate straight to the board: a number said out loud, not a proposal. */
  setEffort: (effort: number) => Promise<void>;
  toggleProject: (projectId: string) => void;
  setUseContext: (useContext: boolean) => void;

  /** Opens a review of what is in `input`, and answers its session. `null` when it could not. */
  load: () => Promise<string | null>;
  /** Opens the review of one item: the one it already has open, or a new one. */
  openForItem: (ref: ReviewItemRef) => Promise<string | null>;
  /** Opens a saved session. `false` when it is gone, or what is open could not be saved first. */
  openById: (sessionId: string) => Promise<boolean>;
  /** Leaves nothing open. `false` when what is open could not be saved: it stays. */
  closeOpen: () => Promise<boolean>;

  run: (stage: WorkItemReviewStage) => Promise<void>;
  /** `both` is two runs, development then QA. */
  runTasks: (scope: "dev" | "qa" | "both") => Promise<void>;
  stop: (stage: WorkItemReviewStage) => Promise<void>;
  /** Cancels every stage still running for one session, on screen or not. */
  stopSession: (sessionId: string) => Promise<void>;

  decideDescription: (decision: Decision) => void;
  /** Accepting a rewrite puts back to undecided any other accepted rewrite of the same criterion. */
  decideCriterion: (id: string, decision: Decision) => void;
  decideTask: (id: string, decision: Decision) => void;
  /** Decides every proposal of a part nobody has decided on yet. */
  decideRest: (part: "criteria" | "tasks", decision: Decision) => void;
  editDescription: (description: string) => void;
  editCriterionProposal: (id: string, patch: Partial<CriterionProposal>) => void;
  editTaskProposal: (id: string, patch: Partial<TaskProposal>) => void;
  /** Starts a description by hand, from the one the board has. */
  addDescription: () => void;
  /** Adds a criterion written by hand, or a rewrite of the item's own at `at`. Answers its id. */
  addCriterion: (at?: number) => string;
  /** Adds a task written by hand, with the skeleton its kind expects. Answers its id. */
  addTask: (kind: "dev" | "qa", flavour: "plain" | "gherkin") => string;
  /** Takes one of the item's own criteria out of what will be published, or puts it back. */
  toggleRemovedCriterion: (at: number) => void;
  /** Removes a proposal written by hand, with undo. The AI's are discarded instead. */
  removeProposal: (part: PublishPart, id: string) => void;
  /** Swaps the proposed description with the one a newer run replaced. */
  swapDescription: () => void;

  /** Re-reads the item. Answers which parts the board changed; throws when it cannot be read. */
  checkBoard: () => Promise<PublishPart[]>;
  /** Puts what the board has now in the board's column, keeping every decision. */
  bringBoard: () => Promise<boolean>;
  /**
   * Writes the accepted proposals of `parts` to the board. Each part that lands leaves what is
   * waiting, so trying again only sends the rest. `overwrite` is the person's answer to the change
   * `boardNow` shows, and holds for that change alone.
   */
  publish: (parts: PublishPart[], overwrite?: boolean) => Promise<PublishOutcome>;

  /** Ends a session, keeping everything in it. With undo. */
  closeReview: (sessionId: string) => Promise<void>;
  reopen: (sessionId: string) => Promise<void>;
  /** Deletes a session, with undo. */
  removeSession: (sessionId: string) => Promise<boolean>;
  persist: () => Promise<void>;
  /** Writes now instead of when the typing stops. */
  saveNow: () => Promise<void>;
  loadHistory: () => Promise<void>;
}

const EMPTY = {
  error: "",
  item: null as BoardWorkItem | null,
  readAt: "",
  title: "",
  description: "",
  reproSteps: "",
  criteria: [] as string[],
  analysis: null as StoryAnalysis | null,
  proposedDescription: null as DescriptionProposal | null,
  proposedCriteria: [] as CriterionProposal[],
  proposedTasks: [] as TaskProposal[],
  removedCriteria: [] as number[],
  producedByStage: {} as Partial<Record<WorkItemReviewStage, number>>,
  provenance: {} as Partial<Record<WorkItemReviewStage, ReviewProvenance>>,
  published: {} as Published,
  publishing: null as PublishPart | null,
  publishErrors: {} as Partial<Record<PublishPart, string>>,
  boardNow: null as BoardWorkItem | null,
  status: "open" as ReviewStatus,
  provider: "azure" as BoardProvider,
  org: "",
  itemKey: "",
  sessionId: "",
  workspaceId: null as string | null,
  dirty: false,
  saving: false,
  saveError: "",
  savedAt: null as string | null,
};
// `runsBySession` is deliberately not in there: what is in flight stays so across every switch.

/** A session that has ended takes no changes, and neither does one being written to the board. */
function editable(s: Pick<WorkItemReviewState, "status" | "publishing" | "item">): boolean {
  return Boolean(s.item) && s.status === "open" && s.publishing === null;
}

/** Stable, so the selector below answers the same reference on every miss. */
const NO_RUNS: Partial<Record<WorkItemReviewStage, string>> = {};

/** What is generating for the session on screen. */
export const stagesRunning = (s: WorkItemReviewState): Partial<Record<WorkItemReviewStage, string>> =>
  s.runsBySession[s.sessionId] ?? NO_RUNS;

export const isSessionRunning = (
  runs: Record<string, Partial<Record<WorkItemReviewStage, string>>>,
  sessionId: string,
): boolean => Object.keys(runs[sessionId] ?? NO_RUNS).length > 0;

/** Everything a run needs to know about the session that started it, taken before the invoke: by the
 * time it answers the screen may be showing another one. */
interface RunSession {
  id: string;
  workspaceId: string;
  title: string;
  kind: WorkItemKind;
  projectIds: string[];
  useContext: boolean;
}

/** Sessions deleted while something could still write them. The save is an upsert, so a late one
 * would bring the row back. */
const deletedSessions = new Set<string>();

/** Bumped by every request to show something else. A slow one that is no longer the last gives up. */
let switching = 0;

export const useWorkItemReviewStore = create<WorkItemReviewState>((set, get) => {
  /** One change to the open session, saved when the typing stops. */
  const change = (make: (s: WorkItemReviewState) => Partial<WorkItemReviewState>) => {
    if (!editable(get())) return;
    set(make);
    saveSoon();
  };

  return {
    input: "",
    lookupOrg: "",
    projectIds: [],
    useContext: false,
    loading: false,
    history: [],
    historyError: "",
    runsBySession: {},
    ...EMPTY,

    setInput: (input) => set({ input }),
    setLookupOrg: (lookupOrg) => set({ lookupOrg }),
    toggleProject: (projectId) =>
      change((s) => ({
        projectIds: s.projectIds.includes(projectId)
          ? s.projectIds.filter((id) => id !== projectId)
          : [...s.projectIds, projectId],
      })),
    setUseContext: (useContext) => change(() => ({ useContext })),

    setEffort: async (effort) => {
      const s = get();
      if (!s.item || !editable(s)) return;
      const value = Number.isFinite(effort) ? Math.max(0, effort) : 0;
      if (value === s.item.effort) return;
      try {
        // Where this item already keeps its estimate. Empty on one that never had any, and the
        // backend then picks the first field its process offers.
        await boardUpdateWorkItem({ ...addressed(s), effort: value, effortField: s.item.effort_field });
      } catch (e: unknown) {
        pushErrorToast(String(e));
        return;
      }
      useToastStore.getState().pushToast(translate("huReview.effortSaved"), "success");
      if (get().sessionId !== s.sessionId) return;
      set((now) => (now.item ? { item: { ...now.item, effort: value } } : now));
      saveSoon();
    },

    // ---------- deciding ----------

    decideDescription: (decision) =>
      change((s) => ({ proposedDescription: s.proposedDescription && { ...s.proposedDescription, decision } })),
    decideCriterion: (id, decision) =>
      change((s) => {
        const chosen = s.proposedCriteria.find((c) => c.id === id);
        if (!chosen) return {};
        const rewrites = decision === "accepted" && isRewrite(chosen, s.criteria.length);
        return {
          proposedCriteria: s.proposedCriteria.map((c) =>
            c.id === id
              ? { ...c, decision }
              : rewrites && c.replaces === chosen.replaces && c.decision === "accepted"
                ? { ...c, decision: "" as Decision }
                : c,
          ),
          removedCriteria: rewrites ? s.removedCriteria.filter((at) => at !== chosen.replaces - 1) : s.removedCriteria,
        };
      }),
    decideTask: (id, decision) =>
      change((s) => ({ proposedTasks: s.proposedTasks.map((task) => (task.id === id ? { ...task, decision } : task)) })),
    decideRest: (part, decision) => {
      const s = get();
      if (part === "tasks") {
        change(() => ({ proposedTasks: s.proposedTasks.map((task) => (task.decision ? task : { ...task, decision })) }));
        return;
      }
      for (const c of s.proposedCriteria) if (!c.decision) get().decideCriterion(c.id, decision);
    },
    editDescription: (description) =>
      change((s) => ({ proposedDescription: s.proposedDescription && { ...s.proposedDescription, description } })),
    editCriterionProposal: (id, patch) =>
      change((s) => ({ proposedCriteria: s.proposedCriteria.map((c) => (c.id === id ? { ...c, ...patch } : c)) })),
    editTaskProposal: (id, patch) =>
      change((s) => ({ proposedTasks: s.proposedTasks.map((task) => (task.id === id ? { ...task, ...patch } : task)) })),

    addDescription: () =>
      change((s) =>
        s.proposedDescription
          ? {}
          : {
              proposedDescription: {
                description: isBugItem(s.item) ? s.reproSteps : s.description,
                rationale: "",
                evidence: [],
                decision: "accepted",
                hand: true,
              },
            },
      ),
    addCriterion: (at) => {
      const s = get();
      const added = newCriterion(at === undefined ? "" : (s.criteria[at] ?? ""), at === undefined ? 0 : at + 1);
      change((now) => ({
        proposedCriteria: [
          ...now.proposedCriteria.map((c) =>
            at !== undefined && c.replaces === at + 1 && c.decision === "accepted" ? { ...c, decision: "" as Decision } : c,
          ),
          added,
        ],
        removedCriteria: now.removedCriteria.filter((held) => held !== at),
      }));
      return added.id;
    },
    addTask: (kind, flavour) => {
      const added = taskSkeleton(kind, flavour);
      change((s) => ({ proposedTasks: [...s.proposedTasks, added] }));
      return added.id;
    },
    toggleRemovedCriterion: (at) =>
      change((s) =>
        s.removedCriteria.includes(at)
          ? { removedCriteria: s.removedCriteria.filter((held) => held !== at) }
          : {
              removedCriteria: [...s.removedCriteria, at],
              proposedCriteria: s.proposedCriteria.map((c) =>
                c.replaces === at + 1 && c.decision === "accepted" ? { ...c, decision: "" as Decision } : c,
              ),
            },
      ),
    removeProposal: (part, id) => {
      const s = get();
      if (!editable(s)) return;
      const session = s.sessionId;
      if (part === "description") {
        const gone = s.proposedDescription;
        if (!gone) return;
        change(() => ({ proposedDescription: gone.previous ?? null }));
        offerUndo(translate("rev.descriptionRemoved"), () => undone(session, () => ({ proposedDescription: gone })));
      } else if (part === "criteria") {
        const at = s.proposedCriteria.findIndex((c) => c.id === id);
        if (at < 0) return;
        const gone = s.proposedCriteria[at];
        change((now) => ({ proposedCriteria: now.proposedCriteria.filter((c) => c.id !== id) }));
        offerUndo(translate("rev.criterionRemoved"), () =>
          undone(session, (held) => ({ proposedCriteria: insertAt(held.proposedCriteria ?? [], at, gone) })),
        );
      } else {
        const at = s.proposedTasks.findIndex((task) => task.id === id);
        if (at < 0) return;
        const gone = s.proposedTasks[at];
        change((now) => ({ proposedTasks: now.proposedTasks.filter((task) => task.id !== id) }));
        offerUndo(translate("rev.taskRemoved"), () =>
          undone(session, (held) => ({ proposedTasks: insertAt(held.proposedTasks ?? [], at, gone) })),
        );
      }
    },
    swapDescription: () =>
      change((s) => {
        const now = s.proposedDescription;
        if (!now?.previous) return {};
        const { previous, ...rest } = now;
        return { proposedDescription: { ...previous, previous: rest } };
      }),

    // ---------- opening ----------

    load: async () => {
      const { input, lookupOrg } = get();
      if (!input.trim() || get().loading) return null;
      set({ loading: true, error: "" });
      try {
        const ref = await boardParseItemRef(input);
        // A bare reference carries no host. Azure's falls back to the organisation chosen for the
        // search; a Jira key to the one saved site, when there is exactly one. Anything else is
        // asked for: looking in the wrong place finds a different item with a plausible title.
        const resolved = ref.org ?? (ref.provider === "jira" ? await theOneJiraSite() : lookupOrg.trim());
        if (!resolved) {
          throw new Error(
            translate(
              ref.provider === "jira"
                ? "huReview.jiraSiteMissing"
                : ref.provider === "monday"
                  ? "huReview.mondayLinkNeeded"
                  : "huReview.orgMissing",
            ),
          );
        }
        return await openItem({ provider: ref.provider, org: resolved, id: ref.id, key: ref.key });
      } catch (e: unknown) {
        set({ error: e instanceof Error ? e.message : String(e) });
        return null;
      } finally {
        set({ loading: false });
      }
    },

    openForItem: async (ref) => {
      if (get().loading) return null;
      set({ loading: true, error: "" });
      try {
        return await openItem(ref);
      } catch (e: unknown) {
        pushErrorToast(e instanceof Error ? e.message : String(e));
        return null;
      } finally {
        set({ loading: false });
      }
    },

    openById: async (sessionId) => {
      const mine = ++switching;
      if (get().sessionId === sessionId) return true;
      if (!(await leave())) return false;
      const find = () => get().history.find((row) => row.id === sessionId);
      if (!find()) await get().loadHistory();
      if (mine !== switching) return false;
      const row = find();
      if (!row) {
        // Deleted since, or filed under another workspace: said, rather than an empty screen.
        pushErrorToast(get().historyError || translate("huReview.sessionGone"));
        return false;
      }
      show(row);
      return true;
    },

    closeOpen: async () => {
      switching += 1;
      const leaving = get().sessionId;
      if (!get().item) return true;
      if (!(await leave())) return false;
      // Something else may have claimed the screen while the save was in flight.
      if (get().sessionId === leaving) set({ ...EMPTY });
      return true;
    },

    // ---------- the runs ----------

    run: async (stage) => {
      const request = captureRun(get(), stage);
      if (request) await runFor(request.session, stage, request.input);
    },

    runTasks: async (scope) => {
      // Captured once: the second half of `both` must not depend on what is on screen by then.
      const request = captureRun(get(), "tasks");
      if (!request) return;
      // One after the other: the two lease the same repositories.
      if (scope !== "qa") {
        const stopped = await runFor(request.session, "tasks", request.input);
        if (stopped) return;
      }
      if (scope !== "dev") await runFor(request.session, "tasksqa", request.input);
    },

    stop: async (stage) => {
      const runId = stagesRunning(get())[stage];
      if (runId) await useAiRunStore.getState().cancel(runId);
    },

    stopSession: async (sessionId) => {
      for (const runId of Object.values(get().runsBySession[sessionId] ?? {})) {
        if (runId) await useAiRunStore.getState().cancel(runId).catch((e: unknown) => pushErrorToast(String(e)));
      }
    },

    // ---------- the board ----------

    checkBoard: async () => {
      const s = get();
      if (!s.item) return [];
      const now = await readBoard(s);
      if (get().sessionId !== s.sessionId) return [];
      const changed = changedParts(s.item, now);
      set({ boardNow: changed.length > 0 ? now : null });
      return changed;
    },

    bringBoard: async () => {
      const s = get();
      if (!editable(s)) return false;
      try {
        const now = await readBoard(s);
        if (get().sessionId !== s.sessionId || !editable(get())) return false;
        set((held) => adopted(held, now, false));
        saveSoon();
        return true;
      } catch (e: unknown) {
        pushErrorToast(parseClaudeError(String(e)).message);
        return false;
      }
    },

    publish: (parts, overwrite = false) => {
      if (publishJob) return publishJob;
      publishJob = publishNow(parts, overwrite).finally(() => {
        publishJob = null;
      });
      return publishJob;
    },

    // ---------- ending, and coming back ----------

    closeReview: async (sessionId) => {
      await publishJob;
      await get().stopSession(sessionId);
      if (await setStatus(sessionId, "closed")) {
        offerUndo(translate("huReview.closedToast"), () => get().reopen(sessionId));
      }
    },
    reopen: async (sessionId) => {
      await setStatus(sessionId, "open");
    },

    removeSession: async (sessionId) => {
      const onScreen = get().sessionId === sessionId;
      if (onScreen && !(await leave())) return false;
      await get().stopSession(sessionId);
      return removeWithUndo({
        kind: "review",
        id: sessionId,
        message: translate("rev.removed"),
        remove: async () => {
          deletedSessions.add(sessionId);
          try {
            await deleteWorkItemReview(sessionId);
          } catch (e: unknown) {
            deletedSessions.delete(sessionId);
            throw e;
          }
          if (get().sessionId === sessionId) {
            cancelSave();
            set({ ...EMPTY });
          }
          set((s) => ({ history: s.history.filter((row) => row.id !== sessionId) }));
        },
        restored: async () => {
          deletedSessions.delete(sessionId);
          await get().loadHistory();
          if (onScreen && !get().item) await get().openById(sessionId);
        },
      });
    },

    // ---------- saving ----------

    persist: () => {
      const s = get();
      const workspaceId = s.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId;
      if (!s.item || !s.sessionId || !workspaceId || deletedSessions.has(s.sessionId)) return Promise.resolve();
      // The edit this write covers: anything typed while it is in flight leaves the session dirty.
      const covering = edits;
      set({ saving: true });
      const mine = (patch: Partial<WorkItemReviewState>) => {
        if (get().sessionId === s.sessionId) set(patch);
      };
      // One at a time, in the order they were asked for: an older copy must not land last.
      const write = writing.catch(() => {}).then(() => writeRow(rowOf(s, workspaceId, get().history)));
      writing = write;
      return write.then(
        () => mine({ saving: false, saveError: "", dirty: edits !== covering, savedAt: new Date().toISOString() }),
        (e: unknown) => {
          mine({ saving: false, dirty: true, saveError: String(e) });
          throw e;
        },
      );
    },

    saveNow: async () => {
      cancelSave();
      await get()
        .persist()
        .catch((e: unknown) => pushErrorToast(String(e)));
    },

    loadHistory: async () => {
      const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
      if (!workspaceId) return;
      try {
        const history = await listWorkItemReviews(workspaceId);
        if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) {
          set({ history: history ?? [], historyError: "" });
        }
      } catch (e: unknown) {
        // What is already listed stays: an empty list would say there is nothing saved.
        if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) set({ historyError: String(e) });
      }
    },
  };
});

// ---------- helpers ----------

const store = () => useWorkItemReviewStore.getState();

/**
 * One key gone, without mutating what the rest of the state still points at.
 *
 * `NoInfer` on the key so the map's own key type wins: without it, `without(byStage, "tasks")`
 * narrows the whole record to `Record<"tasks", …>` and the next call in the chain is rejected for
 * naming a stage the first one just legislated out of existence.
 */
function without<K extends string, V>(held: Partial<Record<K, V>>, key: NoInfer<K>): Partial<Record<K, V>> {
  const { [key]: _gone, ...rest } = held;
  return rest as Partial<Record<K, V>>;
}

function insertAt<T>(list: T[], at: number, value: T): T[] {
  return [...list.slice(0, at), value, ...list.slice(at)];
}

/** What was decided about a saved proposal, absent on one that comes from a run. */
function decided(proposal: object): { decision?: Decision; hand?: boolean } {
  const held = proposal as { decision?: Decision; hand?: boolean };
  return { decision: held.decision ?? "", hand: held.hand ?? false };
}

/** A proposal as the screen holds it, with whatever an older build or a model left out. */
function asCriterionProposal(criterion: ProposedCriterion | CriterionProposal): CriterionProposal {
  return {
    format: criterion.format ?? "gherkin",
    gherkin: criterion.gherkin ?? "",
    checklist: criterion.checklist ?? "",
    rationale: criterion.rationale ?? "",
    replaces: criterion.replaces ?? 0,
    evidence: criterion.evidence ?? [],
    repo: criterion.repo ?? "",
    // Absent on a run from a build before criteria were titled, and on a model that skipped it.
    title: (criterion.title ?? "").trim(),
    slice: (criterion.slice ?? "").trim(),
    risk: (criterion.risk ?? "").trim(),
    id: "id" in criterion && criterion.id ? criterion.id : crypto.randomUUID(),
    ...decided(criterion),
    pick:
      "pick" in criterion && criterion.pick
        ? criterion.pick
        : criterion.format === "checklist"
          ? "checklist"
          : "gherkin",
  };
}

function asTaskProposal(task: ProposedTask | TaskProposal): TaskProposal {
  return {
    kind: task.kind === "qa" ? "qa" : "dev",
    title: task.title ?? "",
    detail: task.detail ?? "",
    what: task.what ?? "",
    how: task.how ?? "",
    why: task.why ?? "",
    evidence: task.evidence ?? [],
    repo: task.repo ?? "",
    // A run from a build before tasks were estimated, or a model that skipped the field, leaves
    // these absent — `0` is the "unset" both of them already mean everywhere downstream.
    estimate_hours: Number.isFinite(task.estimate_hours) ? task.estimate_hours : 0,
    priority: Number.isFinite(task.priority) ? task.priority : 0,
    id: "id" in task && task.id ? task.id : crypto.randomUUID(),
    ...decided(task),
  };
}

const isBugItem = (item: BoardWorkItem | null) => Boolean(item) && kindOf(item?.work_item_type ?? "") === "bug";

/** How a write addresses the open item. All three identifiers travel and the backend uses the one
 * its board needs: Jira the key, Azure the id, monday the board and the id. */
function addressed(s: WorkItemReviewState) {
  const item = s.item as BoardWorkItem;
  return {
    provider: s.provider,
    org: s.org.trim(),
    project: item.container_id || item.team_project.trim(),
    id: item.id,
    key: item.key || s.itemKey,
  };
}

function readBoard(s: WorkItemReviewState): Promise<BoardWorkItem> {
  const at = addressed(s);
  return boardGetWorkItem(at.provider, at.org, at.id, at.key);
}

// ---------- rows ----------

/** What a saved row holds, whatever build wrote it. `null` when it cannot be read at all. */
export function payloadOf(row: Pick<WorkItemReviewRow, "payload">): Partial<ReviewSessionPayload> | null {
  try {
    const parsed: unknown = JSON.parse(row.payload);
    return parsed && typeof parsed === "object" ? (parsed as Partial<ReviewSessionPayload>) : null;
  } catch {
    return null;
  }
}

/** The decisions a payload holds, with an earlier build's draft folded into them. */
export function reviewedOf(payload: Partial<ReviewSessionPayload>): Reviewed {
  return withLegacyDraft(
    {
      criteria: payload.criteria ?? [],
      proposedDescription: payload.proposedDescription ?? null,
      proposedCriteria: (payload.proposedCriteria ?? []).map(asCriterionProposal),
      proposedTasks: (payload.proposedTasks ?? []).map(asTaskProposal),
      removedCriteria: payload.removedCriteria ?? [],
    },
    // What a published session had staged is already on the board.
    payload.status === "published" ? null : payload.draft,
  );
}

function rowOf(s: WorkItemReviewState, workspaceId: string, history: WorkItemReviewRow[]): WorkItemReviewRow {
  const item = s.item as BoardWorkItem;
  const payload: ReviewSessionPayload = {
    version: 3,
    status: s.status,
    provider: s.provider,
    itemKey: item.key || s.itemKey,
    title: s.title,
    description: s.description,
    reproSteps: s.reproSteps,
    criteria: s.criteria,
    item,
    readAt: s.readAt,
    analysis: s.analysis,
    proposedDescription: s.proposedDescription,
    proposedCriteria: s.proposedCriteria,
    proposedTasks: s.proposedTasks,
    removedCriteria: s.removedCriteria,
    producedByStage: s.producedByStage,
    published: s.published,
    projectIds: s.projectIds,
    useContext: s.useContext,
    provenance: s.provenance,
  };
  // Whichever stage ran last names the engine on the row.
  const latest = Object.values(s.provenance).slice(-1)[0];
  const now = new Date().toISOString();
  return {
    id: s.sessionId,
    workspace_id: workspaceId,
    ado_org: s.org,
    work_item_id: item.id,
    work_item_type: item.work_item_type,
    work_item_url: item.url,
    title: s.title,
    payload: JSON.stringify(payload),
    engine: latest?.engine ?? "",
    model: latest?.model ?? "",
    version: latest?.version ?? "",
    created_at: history.find((row) => row.id === s.sessionId)?.created_at ?? now,
    updated_at: now,
  };
}

/** Saves a row and puts it in the list, without reading every saved review back. */
async function writeRow(row: WorkItemReviewRow): Promise<void> {
  if (deletedSessions.has(row.id)) return;
  await saveWorkItemReview({
    id: row.id,
    workspaceId: row.workspace_id,
    org: row.ado_org,
    workItemId: row.work_item_id,
    workItemType: row.work_item_type,
    workItemUrl: row.work_item_url,
    title: row.title,
    payload: row.payload,
    engine: row.engine,
    model: row.model,
    version: row.version,
  });
  if (deletedSessions.has(row.id) || useWorkspaceStore.getState().activeWorkspaceId !== row.workspace_id) return;
  useWorkItemReviewStore.setState((s) => ({ history: [row, ...s.history.filter((held) => held.id !== row.id)] }));
}

/** Puts a saved session on screen exactly as it was left. Nothing is read from the board: what was
 * judged stays, and `checkBoard` says when it is no longer what the board has. */
function show(row: WorkItemReviewRow) {
  const read = payloadOf(row);
  // One that cannot be read still opens with what its row carries.
  if (!read) pushErrorToast(translate("huReview.historyUnreadable"));
  const payload = read ?? {};
  useWorkItemReviewStore.setState({
    ...EMPTY,
    ...addressOf(row, payload),
    ...reviewedOf(payload),
    sessionId: row.id,
    workspaceId: row.workspace_id || useWorkspaceStore.getState().activeWorkspaceId,
    org: row.ado_org,
    input: "",
    // A copy that could not be read is not written over.
    status: read ? (payload.status ?? "open") : "closed",
    item: payload.item ?? {
      id: row.work_item_id,
      url: row.work_item_url,
      key: "",
      container_id: "",
      work_item_type: row.work_item_type,
      title: payload.title ?? row.title,
      state: "",
      team_project: "",
      description_html: "",
      repro_steps_html: "",
      system_info_html: "",
      acceptance_criteria_html: "",
      effort: 0,
      effort_field: "",
      tags: "",
      area_path: "",
      iteration_path: "",
      children: [],
    },
    readAt: payload.readAt || row.created_at,
    title: payload.title ?? row.title,
    description: payload.description ?? "",
    reproSteps: payload.reproSteps ?? "",
    analysis: payload.analysis ?? null,
    producedByStage: payload.producedByStage ?? {},
    provenance: payload.provenance ?? {},
    projectIds: payload.projectIds ?? [],
    useContext: payload.useContext ?? false,
    published: payload.published ?? {},
    savedAt: row.updated_at,
  });
}

/** Opens the review an item already has open, or reads the item and starts one. */
async function openItem(ref: ReviewItemRef): Promise<string | null> {
  const mine = ++switching;
  if (!(await leave())) return null;
  const same = (held: { provider: BoardProvider; org: string; id: number; key: string }) =>
    held.provider === ref.provider &&
    held.org.toLowerCase() === ref.org.trim().toLowerCase() &&
    (ref.key && held.key ? held.key.toLowerCase() === ref.key.toLowerCase() : ref.id > 0 && held.id === ref.id);
  // Asked for from another screen, before the saved reviews were ever read: without them the item
  // would get a second review.
  if (store().history.length === 0 || store().historyError) await store().loadHistory();
  if (mine !== switching) return null;
  const held = store().history.find((row) => {
    const payload = payloadOf(row);
    if (!payload || (payload.status ?? "open") !== "open") return false;
    const at = addressOf(row, payload);
    return same({ provider: at.provider, org: row.ado_org, id: row.work_item_id, key: at.itemKey });
  });
  if (held) {
    if (mine !== switching) return null;
    if (store().sessionId !== held.id) show(held);
    useWorkItemReviewStore.setState({ input: "" });
    return held.id;
  }

  const item = await boardGetWorkItem(ref.provider, ref.org.trim(), ref.id, ref.key);
  if (mine !== switching) return null;
  const sessionId = crypto.randomUUID();
  useWorkItemReviewStore.setState({
    ...EMPTY,
    sessionId,
    workspaceId: useWorkspaceStore.getState().activeWorkspaceId,
    input: "",
    org: ref.org.trim(),
    provider: ref.provider,
    // The key the item actually has: every later write is addressed by it.
    itemKey: item.key || ref.key || "",
    item,
    readAt: new Date().toISOString(),
    title: item.title,
    ...proseOf(item),
    criteria: splitCriteriaHtml(item.acceptance_criteria_html),
  });
  await store()
    .persist()
    .catch((e: unknown) => pushErrorToast(String(e)));
  return sessionId;
}

const proseOf = (item: BoardWorkItem) => ({
  description: htmlToText(item.description_html),
  reproSteps: htmlToText(item.repro_steps_html),
});

/**
 * Makes sure the open session is on disk before something else takes the screen. `false` when it
 * could not be saved: leaving then would lose it.
 */
async function leave(): Promise<boolean> {
  await publishJob?.catch(() => {});
  const s = store();
  if (!s.item) return true;
  try {
    // Again if something was typed during the write.
    for (let tries = 0; tries < 3 && (saveTimer || store().dirty); tries += 1) {
      cancelSave();
      await store().persist();
    }
    await writing;
    return true;
  } catch (e: unknown) {
    pushErrorToast(String(e));
    return false;
  }
}

/** Changes a saved session that may or may not be the one on screen. */
async function amend(
  sessionId: string,
  make: (payload: Partial<ReviewSessionPayload>) => Partial<ReviewSessionPayload>,
): Promise<boolean> {
  const s = store();
  if (s.sessionId === sessionId && s.item) {
    const { item, ...held } = s;
    useWorkItemReviewStore.setState(make({ ...held, item }) as Partial<WorkItemReviewState>);
    edits += 1;
    cancelSave();
    await store().persist();
    return true;
  }
  const row = s.history.find((held) => held.id === sessionId);
  const payload = row && payloadOf(row);
  if (!row || !payload) {
    pushErrorToast(translate("huReview.sessionGone"));
    return false;
  }
  await writeRow({
    ...row,
    payload: JSON.stringify({ ...payload, ...make(payload) }),
    updated_at: new Date().toISOString(),
  });
  return true;
}

/** `amend` for an undo card, which has nothing to do with the answer. */
async function undone(...args: Parameters<typeof amend>): Promise<void> {
  await amend(...args);
}

async function setStatus(sessionId: string, status: ReviewStatus): Promise<boolean> {
  try {
    return await amend(sessionId, () => ({ status }));
  } catch (e: unknown) {
    pushErrorToast(String(e));
    return false;
  }
}

// ---------- publishing ----------

let publishJob: Promise<PublishOutcome> | null = null;

/** The board's version of the item put in the board's column, with every decision kept. */
function adopted(s: WorkItemReviewState, now: BoardWorkItem, wroteCriteria: boolean): Partial<WorkItemReviewState> {
  const read = splitCriteriaHtml(now.acceptance_criteria_html);
  const seen = { item: now, readAt: new Date().toISOString(), title: now.title || s.title, boardNow: null, ...proseOf(now) };
  // Right after writing them the positions are already the new ones. A board that split the field
  // some other way keeps the texts that were sent, or the decisions left would point elsewhere.
  if (wroteCriteria) return { ...seen, criteria: read.length === s.criteria.length ? read : s.criteria };
  return { ...seen, criteria: read, ...followCriteria(s, read) };
}

async function publishNow(wanted: PublishPart[], overwrite: boolean): Promise<PublishOutcome> {
  const start = store();
  if (!editable(start) || !start.item) return "failed";
  if (!start.org.trim()) {
    pushErrorToast(translate("huReview.orgMissing"));
    return "failed";
  }
  const parts = PUBLISH_PARTS.filter((part) => wanted.includes(part) && hasPart(stagedOf(start), part));
  if (parts.length === 0) {
    pushErrorToast(translate("rev.nothingStaged"));
    return "failed";
  }
  const patch = (next: Partial<WorkItemReviewState>) => useWorkItemReviewStore.setState(next);
  const fail = (part: PublishPart, e: unknown) =>
    patch({ publishErrors: { ...store().publishErrors, [part]: parseClaudeError(String(e)).message } });

  patch({ publishing: parts[0], publishErrors: {} });
  const done: PublishPart[] = [];
  try {
    let now: BoardWorkItem;
    try {
      now = await readBoard(start);
    } catch (e: unknown) {
      for (const part of parts) fail(part, e);
      return "failed";
    }
    // Tasks are added, so another one appearing is no conflict. The other two replace a field.
    const replaced = (list: PublishPart[]) => list.filter((part) => part !== "tasks" && parts.includes(part));
    if (replaced(changedParts(start.item, now)).length > 0) {
      const seen = store().boardNow;
      if (!overwrite || !seen || replaced(changedParts(seen, now)).length > 0) {
        patch({ boardNow: now });
        return "changed";
      }
    }

    for (const part of parts) {
      patch({ publishing: part });
      try {
        const error = await writePart(part);
        if (error) fail(part, error);
        else done.push(part);
      } catch (e: unknown) {
        fail(part, e);
      }
    }
    // Read back so the next publish is measured against what is there now. Best effort: without it
    // that one only warns about a change that was this.
    if (Object.keys(store().published).length > 0) {
      const after = await readBoard(store()).catch(() => null);
      if (after) patch(adopted(store(), after, done.includes("criteria")));
    }
    return done.length === parts.length ? "published" : "failed";
  } finally {
    patch({ publishing: null });
    edits += 1;
    cancelSave();
    await store()
      .persist()
      .catch((e: unknown) => pushErrorToast(String(e)));
    if (done.length === parts.length) {
      const id = start.sessionId;
      useToastStore
        .getState()
        .pushToast(translate("huReview.published", { board: translate(boardLabelKey(start.provider)) }), "success", {
          action: { label: translate("huReview.closeReview"), run: () => void store().closeReview(id) },
        });
    }
  }
}

/**
 * Writes one part and takes what landed out of what is waiting. Answers why it stopped, when only
 * some of the tasks were created: those are gone from the list and the rest are still in it.
 *
 * A bug's prose goes to its steps to reproduce: they are different fields, and the bug form does
 * not show the description.
 */
async function writePart(part: PublishPart): Promise<string | null> {
  const s = store();
  const staged = stagedOf(s);
  const at = addressed(s);
  const landed = (count: number, next: Partial<WorkItemReviewState>) =>
    useWorkItemReviewStore.setState({
      ...next,
      published: { ...store().published, [part]: { at: new Date().toISOString(), count } },
    });

  if (part === "description") {
    const text = staged.description as string;
    // Rendered here, where the Markdown parser and the sanitiser are.
    const html = renderMarkdown(text);
    const bug = isBugItem(s.item);
    await boardUpdateWorkItem({ ...at, proseIsHtml: true, ...(bug ? { reproSteps: html } : { description: html }) });
    landed(1, { proposedDescription: null, ...(bug ? { reproSteps: text } : { description: text }) });
    return null;
  }

  if (part === "criteria") {
    const criteria = mergedCriteria(s.criteria, staged.criteria, staged.removed);
    // Publishing none would blank the field on a board other people read.
    if (criteria.length === 0) throw new Error(translate("rev.noCriteriaLeft"));
    await boardUpdateWorkItem({ ...at, acceptanceCriteria: criteria });
    landed(staged.criteria.length + staged.removed.length, afterCriteriaPublished(s, staged.criteria, staged.removed));
    return null;
  }

  if (!at.project) throw new Error(translate("huReview.noTeamProject"));
  const { key, id, ...where } = at;
  const { created, error } = await boardCreateChildTasks({
    ...where,
    parentId: id,
    parentKey: key,
    // Azure's hierarchy is a link, so "Task" is the type that means it. Jira's client resolves the
    // project's own sub-task type, and monday's sub-items have none.
    workItemType: s.provider === "jira" ? "Sub-task" : "Task",
    tasks: staged.tasks.map((task) => ({
      title: task.title.trim(),
      detail: task.detail,
      kind: task.kind,
      priority: task.priority,
      estimateHours: task.estimate_hours,
    })),
  });
  const there = new Set(staged.tasks.slice(0, created.length).map((task) => task.id));
  if (there.size > 0) {
    landed(there.size, { proposedTasks: s.proposedTasks.filter((task) => !there.has(task.id)) });
  }
  return error;
}

/**
 * The active workspace, read at call time rather than held in this store.
 *
 * The run uses that workspace's prompts and skills, so reading it as the run starts is
 * what keeps a session opened before a workspace switch from running against the old one.
 */
function activeWorkspaceId(): string | null {
  const id = useWorkspaceStore.getState().activeWorkspaceId;
  if (!id) pushErrorToast(translate("huReview.noWorkspace"));
  return id;
}

// ---------- saving ----------

let saveTimer: ReturnType<typeof setTimeout> | null = null;
/** Bumped by every change. What a write covers is the value it read when it started. */
let edits = 0;
/** The last write asked for. The next one waits for it. */
let writing: Promise<void> = Promise.resolve();

/** A save once the typing stops: every edit is worth keeping, not every keystroke is worth a write. */
function saveSoon() {
  edits += 1;
  useWorkItemReviewStore.setState({ dirty: true });
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    // Said by the header, which also offers to try again.
    void store().persist().catch(() => {});
  }, 800);
}

function cancelSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
}

// ---------- running ----------

/** Everything a run needs, read in one go before anything is dispatched. `null` when there is
 * nothing to run. */
function captureRun(
  state: WorkItemReviewState,
  stage: WorkItemReviewStage,
): { session: RunSession; input: string } | null {
  if (!state.item || !editable(state) || !state.sessionId) return null;
  if (stagesRunning(state)[stage]) return null;
  const workspaceId = activeWorkspaceId();
  if (!workspaceId) return null;
  return {
    session: {
      id: state.sessionId,
      workspaceId,
      title: state.title,
      kind: kindOf(state.item.work_item_type),
      projectIds: state.projectIds,
      useContext: state.useContext,
    },
    input: storyPayload({
      title: state.title,
      workItemType: state.item.work_item_type,
      effort: effortLabel(state.item),
      description: state.description,
      reproSteps: state.reproSteps,
      systemInfo: htmlToText(state.item.system_info_html),
      criteria: state.criteria,
      tasks: state.item.children.map((child) => ({ title: child.title, state: child.state })),
    }),
  };
}

/** The proposals a finished stage contributes, in the shape the session payload stores them. */
interface StageOutcome {
  produced: number;
  proposedDescription?: DescriptionProposal | null;
  addedCriteria?: CriterionProposal[];
  addedTasks?: TaskProposal[];
}

/**
 * What a stage's answer amounts to, independent of where it is about to be written.
 *
 * Split out so the on-screen path and the saved-session path apply *the same* rules — description
 * replaces, criteria and tasks append — rather than two copies that drift.
 */
function outcomeOf(review: WorkItemReviewResult["review"]): StageOutcome {
  if (review.stage === "description") {
    const produced = review.description.trim() ? 1 : 0;
    return {
      produced,
      proposedDescription: produced
        ? { description: review.description, rationale: review.rationale, evidence: review.evidence }
        : null,
    };
  }
  if (review.stage === "criteria") {
    return { produced: review.criteria.length, addedCriteria: review.criteria.map(asCriterionProposal) };
  }
  if (review.stage === "tasks") {
    return { produced: review.tasks.length, addedTasks: review.tasks.map(asTaskProposal) };
  }
  return { produced: 0 };
}

/**
 * A stage's answer over what a session already had. The same on screen and in a saved row.
 *
 * Criteria and tasks are added: a second run is a second opinion. A description is replaced, and
 * the one it replaces stays within reach, since it may be one a person had already accepted.
 */
function withOutcome(
  held: Pick<Reviewed, "proposedDescription" | "proposedCriteria" | "proposedTasks"> &
    Pick<WorkItemReviewState, "producedByStage" | "provenance">,
  stage: WorkItemReviewStage,
  outcome: StageOutcome,
  provenance: ReviewProvenance,
) {
  const before = held.proposedDescription;
  return {
    proposedDescription: outcome.proposedDescription
      ? { ...outcome.proposedDescription, previous: before ? { ...before, previous: null } : null }
      : before,
    proposedCriteria: [...held.proposedCriteria, ...(outcome.addedCriteria ?? [])],
    proposedTasks: [...held.proposedTasks, ...(outcome.addedTasks ?? [])],
    // By the stage that was asked for: the QA run reports itself as `tasks`.
    producedByStage: { ...held.producedByStage, [stage]: outcome.produced },
    provenance: { ...without(held.provenance, stage), [stage]: provenance },
  };
}

/** One stage, start to finish, on behalf of `session` rather than of the screen. Answers whether it
 * did not finish. */
async function runFor(session: RunSession, stage: WorkItemReviewStage, storyText: string): Promise<boolean> {
  const runId = newRunId("hu-review");
  const target = { view: "stories" as const, storiesMode: "review" as const, select: { kind: "reviewSession" as const, id: session.id } };
  // Before the invoke, or the first lines the engine prints have nowhere to land.
  useAiRunStore.getState().start(runId, {
    kindKey: "agents.liveKindReview",
    detail: session.title,
    workspaceId: session.workspaceId,
    target,
  });
  useWorkItemReviewStore.setState((s) => ({
    runsBySession: { ...s.runsBySession, [session.id]: { ...(s.runsBySession[session.id] ?? {}), [stage]: runId } },
  }));

  try {
    const result = await reviewWorkItem({
      workspaceId: session.workspaceId,
      projectIds: session.projectIds,
      stage,
      kind: session.kind,
      storyText,
      useContext: session.useContext,
      runId,
    });
    // Is this still the run the session waits on, rather than is the session on screen.
    if (store().runsBySession[session.id]?.[stage] !== runId) return true;

    const { review, ...provenance } = result;
    const outcome = outcomeOf(review);
    // A publish under way reads what is staged; the answer waits for it to end.
    await publishJob?.catch(() => {});
    const onScreen = store().sessionId === session.id;
    if (onScreen) {
      if (store().status === "open") {
        useWorkItemReviewStore.setState((s) => withOutcome(s, stage, outcome, provenance));
        edits += 1;
        void store()
          .persist()
          .catch((e: unknown) => pushErrorToast(String(e)));
      }
    } else {
      await landOffScreen(session, stage, outcome, provenance);
    }

    notify({
      source: "review",
      titleKey: STAGE_NOTIFICATION[stage],
      target,
      params: { n: outcome.produced },
      status: "success",
      detail: session.title,
      workspaceId: session.workspaceId,
      // The proposals landed in front of the user: a record, not a second announcement.
      seenHere: onScreen && reviewTabOnScreen(),
    });
    return false;
  } catch (e: unknown) {
    // A stopped run is not a failure: nothing was written.
    if (!isCancellation(e)) {
      const watching = store().sessionId === session.id && reviewTabOnScreen();
      if (watching) pushErrorToast(parseClaudeError(String(e)).message);
      notify({
        source: "review",
        titleKey: "notifications.huFailed",
        target,
        status: "error",
        detail: session.title,
        workspaceId: session.workspaceId,
        seenHere: watching,
      });
    }
    return true;
  } finally {
    useAiRunStore.getState().finish(runId);
    useWorkItemReviewStore.setState((s) => {
      const stages = without(s.runsBySession[session.id] ?? {}, stage);
      const { [session.id]: _done, ...others } = s.runsBySession;
      return { runsBySession: Object.keys(stages).length > 0 ? { ...others, [session.id]: stages } : others };
    });
  }
}

/** Files a finished stage into a session that is not on screen, by reading its row and writing it
 * back: the session on screen and its save state are not touched. */
async function landOffScreen(
  session: RunSession,
  stage: WorkItemReviewStage,
  outcome: StageOutcome,
  provenance: ReviewProvenance,
): Promise<void> {
  if (deletedSessions.has(session.id)) return;
  // Whatever the screen still owed that session goes first.
  await writing.catch(() => {});
  const rows = await listWorkItemReviews(session.workspaceId);
  const row = rows.find((r) => r.id === session.id);
  const payload = row && payloadOf(row);
  // Gone, or unreadable: merging would replace a record nobody can read with an invented one.
  if (!row || !payload) return;
  // Closed while the run was in flight.
  if ((payload.status ?? "open") !== "open") return;

  // Reopened during the read above: the screen owns it now.
  if (store().sessionId === session.id) {
    useWorkItemReviewStore.setState((s) => withOutcome(s, stage, outcome, provenance));
    edits += 1;
    void store()
      .persist()
      .catch((e: unknown) => pushErrorToast(String(e)));
    return;
  }

  const next = withOutcome(
    {
      proposedDescription: payload.proposedDescription ?? null,
      proposedCriteria: payload.proposedCriteria ?? [],
      proposedTasks: payload.proposedTasks ?? [],
      producedByStage: payload.producedByStage ?? {},
      provenance: payload.provenance ?? {},
    },
    stage,
    outcome,
    provenance,
  );
  await writeRow({
    ...row,
    payload: JSON.stringify({ ...payload, ...next }),
    engine: provenance.engine,
    model: provenance.model,
    version: provenance.version,
    updated_at: new Date().toISOString(),
  });
}

/**
 * A review belongs to the workspace it was opened in, so switching workspace puts it down: saved,
 * and off the screen. At module scope because the view is not always mounted when it happens. What
 * is generating goes on and files itself where it was started.
 */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId === previous.activeWorkspaceId) return;
  // The old workspace's list must not be offered in the new one, not even while it loads.
  useWorkItemReviewStore.setState({ history: [], historyError: "" });
  const leaving = store().sessionId;
  void (async () => {
    if (await leave()) {
      if (store().sessionId === leaving) useWorkItemReviewStore.setState({ ...EMPTY });
    }
    await store().loadHistory();
  })();
});

/** The review tab of the stories section is what the window shows, with the window visible. */
function reviewTabOnScreen(): boolean {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  const ui = useUiStore.getState();
  return !ui.settingsOpen && viewShown(ui, "stories") && ui.storiesMode === "review";
}
