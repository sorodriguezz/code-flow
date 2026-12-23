import { create } from "zustand";
import {
  addStoryDraft,
  countStoryDrafts,
  createStoryBatch,
  deleteStoryBatch,
  deleteStoryDraft,
  duplicateStoryBatch,
  generateStories,
  getStoryBatch,
  listStoryBatches,
  previewStoryBoardUpdate,
  publishStories,
  findStoryDuplicates,
  renameStoryBatch,
  saveStoryDraft,
  setStoryBatchAnswers,
  setStoryBatchInstructions,
  setStoryBatchSource,
  setStoryBatchTarget,
  setStoryBatchFeatureProject,
  setStoryBatchVerifyProjects,
  specRestore,
  specSnapshot,
  updateStoryOnBoard,
  verifyStories,
  writeStoryFeatureFile,
} from "../lib/tauri/commands";
import { featureFileName, parseCriteria, toFeatureFile } from "../lib/gherkin";
import { boardLabelKey } from "../lib/boardLabel";
import { useConfirmStore } from "./confirmStore";
import { flushEdits } from "../lib/pendingEdits";
import { offerUndo, removeWithUndo } from "../components/stories/shared/undo";
import { isCancellation, newRunId, useAiRunStore } from "./aiRunStore";
import { translate } from "./languageStore";
import { pushErrorToast, useToastStore } from "./toastStore";
import { notify } from "./notificationStore";
import { useUiStore } from "./uiStore";
import { viewOnScreen } from "../lib/notifyOnScreen";
import type {
  BoardProvider,
  CriterionVerdict,
  QuestionAnswer,
  StoryBatch,
  StoryBatchCounts,
  StoryDraft,
  StorySourceKind,
} from "../types/domain";
import { registerIslandApp } from "../lib/islandSync";

/** How much of the source names a batch until the user renames it. */
const TITLE_MAX = 64;

export function batchTitleFrom(source: string): string {
  const oneLine = source.replace(/\s+/g, " ").trim();
  return oneLine.length > TITLE_MAX ? `${oneLine.slice(0, TITLE_MAX)}…` : oneLine;
}

/** The acceptance criteria as the card edits them. Lives in `lib/gherkin` with everything else
 * that reads a criterion, and is re-exported here because this is where the rest of the app has
 * always imported it from. */
export { parseCriteria };

/** The batch's open questions, same encoding. */
export const parseOpenQuestions = parseCriteria;

/** The repositories the batch's criteria are checked against, same encoding. */
export const parseVerifyProjectIds = parseCriteria;

/** The answers given to the batch's open questions. Tolerant like the rest: a row that can't be read
 * yields none, because a corrupt answer is worth exactly as much as no answer and must not take the
 * screen down with it. */
export function parseQuestionAnswers(raw: string): QuestionAnswer[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is QuestionAnswer =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as QuestionAnswer).question === "string" &&
        typeof (entry as QuestionAnswer).answer === "string",
    );
  } catch {
    return [];
  }
}

/** The per-criterion verdicts of the last check against the code, positionally aligned with the
 * story's criteria. An unreadable row yields none rather than throwing: a corrupt verdict is worth
 * exactly as much as no verdict, and it must not take the card down with it. */
export function parseVerdicts(json: string): CriterionVerdict[] {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is CriterionVerdict => typeof v === "object" && v !== null && "verdict" in v);
  } catch {
    return [];
  }
}

/** Everything one story card can edit. Kept apart from `StoryDraft` because the row also carries
 * what the *host* decided (`work_item_id`, `status`), which the card never writes. */
export interface StoryEdits {
  title: string;
  narrative: string;
  description: string;
  acceptanceCriteria: string[];
  priority: number;
  storyPoints: number;
  /** Hours. A different question from the points: points size the story against the backlog,
   *  hours are what a sprint's capacity is planned against. `0` publishes without one. */
  originalEstimate: number;
  tags: string;
  notes: string;
}

export function editsFrom(story: StoryDraft): StoryEdits {
  return {
    title: story.title,
    narrative: story.narrative,
    description: story.description,
    acceptanceCriteria: parseCriteria(story.acceptance_criteria),
    priority: story.priority,
    storyPoints: story.story_points,
    originalEstimate: story.original_estimate,
    tags: story.tags,
    notes: story.notes,
  };
}

/** What a batch publishes into. Held together because the four fields are read and written as one
 * decision — see `set_story_batch_target` on the backend. */
export interface BoardsTarget {
  provider: BoardProvider;
  /** The Azure organization, or the Jira site. */
  org: string;
  project: string;
  workItemType: string;
  /** Azure only. Both stay empty on a Jira target, which has no such concept. */
  areaPath: string;
  iterationPath: string;
  tags: string;
}

/** The board a batch publishes to. An empty column is a batch that predates Jira, and Azure is what
 * it meant — the same rule the backend applies (`BoardProvider::parse`), so the two cannot disagree
 * about an old row.
 *
 * Written as "anything stored, or Azure when nothing is" rather than as a list of the boards this
 * knows: the previous form named Jira and sent everything else to Azure, so adding monday to the
 * picker gave a board that could be chosen, was saved, and then read back as Azure — the panel
 * snapping to Azure DevOps the instant it was selected. A board added next will not repeat it. */
export function providerOf(batch: StoryBatch): BoardProvider {
  return batch.board_provider || "azure";
}

export function targetFrom(batch: StoryBatch): BoardsTarget {
  return {
    provider: providerOf(batch),
    org: batch.ado_org,
    project: batch.ado_project,
    workItemType: batch.work_item_type,
    areaPath: batch.area_path,
    iterationPath: batch.iteration_path,
    tags: batch.tags,
  };
}

/** A batch has a target once it names a host, a project and a type — the three neither board will
 * create a work item without. Area and iteration are genuinely optional even on Azure: left blank,
 * the project's own defaults apply, which is usually what a team wants. */
export function isPublishable(batch: StoryBatch): boolean {
  // An issue tracker's "type" is an optional label: none publishes a plain issue.
  const labelled = ["github", "gitlab", "linear"].includes(providerOf(batch));
  return (
    batch.ado_org.trim() !== "" && batch.ado_project.trim() !== "" && (labelled || batch.work_item_type.trim() !== "")
  );
}

/** The five steps of a set, in order. */
export const STORY_STEPS = ["source", "questions", "stories", "check", "publish"] as const;
export type StoryStep = (typeof STORY_STEPS)[number];

export type StoryPart = "story" | "criteria" | "tests";

/** The questions nobody has answered yet: neither on the set's answer sheet nor blank on it. */
export function unanswered(batch: Pick<StoryBatch, "open_questions" | "question_answers">): string[] {
  const answered = new Set(parseQuestionAnswers(batch.question_answers).map((qa) => qa.question.trim()));
  return parseOpenQuestions(batch.open_questions).filter((question) => !answered.has(question.trim()));
}

/** Where a set opens: on what it is waiting for. */
export function firstStep(batch: StoryBatch, stories: number): StoryStep {
  return stories === 0 && batch.generated_at === "" ? "source" : "stories";
}

const NO_STORIES: StoryDraft[] = [];
const NO_SELECTION: string[] = [];

interface StoriesState {
  workspaceId: string | null;
  batches: StoryBatch[];
  /** Loaded lazily, per batch — the list only needs the rows above. */
  storiesByBatch: Record<string, StoryDraft[]>;
  /** Which stories the next publish covers, per batch. Seeded with everything unpublished. */
  selectionByBatch: Record<string, string[]>;
  /** The run id of a generation in flight, per batch — also the "is it running?" flag and what
   * the stop button cancels. */
  runByBatch: Record<string, string>;
  /** The same, for a verification against the code. Kept apart from `runByBatch` because the two
   * are genuinely independent runs with their own buttons: they touch different things (one reads
   * documentation, the other a working copy) and neither has any reason to block the other. */
  verifyRunByBatch: Record<string, string>;
  /** When each run in flight began, keyed by run id rather than by batch so a generation and a
   * verification of the same batch don't overwrite each other. Runs outlive the view that started
   * them — see `setWorkspace` — so without this the elapsed time restarted from zero every time the
   * batch was reopened, which reads as a stalled run rather than a long one. */
  runStartedAt: Record<string, number>;
  /** Which batches are mid-publish, keyed by batch — same shape and same reasoning as `runByBatch`.
   *
   * It was one slot for the whole store, which meant "somebody, somewhere, is publishing". Every
   * other batch's Publish button stayed enabled and drawn as ready while `publish` returned at its
   * first line: a click that looked like it worked and wrote nothing. And the slot outlived a
   * workspace switch without ever matching a batch id there, so the next workspace got the silent
   * half of that on every row at once — no button drawn busy, and no publish possible either.
   *
   * Kept across `setWorkspace` for the same reason `runByBatch` is: the key is a batch UUID and the
   * value is a fact about a write still in flight, not about the screen. */
  publishingByBatch: Record<string, true>;
  selectedId: string | null;
  loading: boolean;
  /** Why the list could not be read. Empty when it was, which is what tells «no sets» from «unknown». */
  loadError: string;
  /** The same, per set. A set with one here has stories this screen has not seen. */
  detailErrors: Record<string, string>;
  /** What the list says about the sets nobody has opened yet. */
  counts: Record<string, StoryBatchCounts>;
  stepByBatch: Record<string, StoryStep>;
  /** The story on screen, per set. */
  openStoryByBatch: Record<string, string>;
  /** Which part of a story is open; the same one from story to story, which is how they are gone
   *  through. */
  storyPart: StoryPart;
  /** Whether the set's last change reached the disk. Absent: nothing changed yet. */
  saveByBatch: Record<string, "saving" | "saved" | "error">;
  /** The set as it was before its last generation, while the app stays open. */
  previousByBatch: Record<string, string>;
  /** How far the publish in flight has got. */
  publishProgress: Record<string, { done: number; total: number }>;
  /** What each story looks like on the board already, per set. */
  duplicatesByBatch: Record<string, Record<string, string>>;

  setWorkspace: (id: string | null) => Promise<void>;
  /** Reads the list again, keeping what is open. */
  reload: () => Promise<void>;
  select: (batchId: string | null) => Promise<void>;
  /** Reads one set again; resolves to whether it could. */
  loadBatch: (batchId: string) => Promise<boolean>;
  setStep: (batchId: string, step: StoryStep) => void;
  openStory: (batchId: string, storyId: string | null) => void;
  setStoryPart: (part: StoryPart) => void;
  /** Runs the save that failed last once more. */
  retrySave: (batchId: string) => void;
  create: (input: {
    projectId: string | null;
    title: string;
    sourceKind: StorySourceKind;
    sourceRef: string;
    sourceText: string;
    instructions: string;
  }) => Promise<StoryBatch>;
  rename: (batchId: string, title: string) => Promise<void>;
  remove: (batchId: string) => Promise<void>;
  duplicate: (batchId: string) => Promise<void>;
  setSource: (batchId: string, text: string) => Promise<void>;
  setTarget: (batchId: string, target: BoardsTarget) => Promise<void>;
  setInstructions: (batchId: string, instructions: string) => Promise<void>;
  /** The whole answer sheet at once. Blank answers are dropped rather than stored empty. */
  setAnswers: (batchId: string, answers: QuestionAnswer[]) => Promise<void>;
  setVerifyProjects: (batchId: string, projectIds: string[]) => Promise<void>;
  /** `null` leaves the export falling back to the first repository of the set. */
  setFeatureProject: (batchId: string, projectId: string | null) => Promise<void>;
  /** How many stories come out is the documentation's business, not the caller's — see the
   *  "CUÁNTAS HISTORIAS" block in the prompt. There is deliberately no count to pass. */
  /** `keep`: the unpublished stories to leave as they are. Everything else unpublished is replaced,
   *  and `goBack` undoes it. */
  generate: (batchId: string, agent?: { provider: string; model: string }, keep?: string[]) => Promise<void>;
  /** Puts back the stories the last generation replaced. */
  goBack: (batchId: string) => Promise<void>;
  /**
   * "Update on the board": shows what would change on a published story's item (against the item as
   * it is now), and on a yes writes the draft over it. Editing a published story used to change
   * only the draft.
   */
  updateOnBoard: (batchId: string, storyId: string) => Promise<void>;
  stop: (batchId: string) => Promise<void>;
  verify: (batchId: string, storyIds?: string[]) => Promise<void>;
  stopVerify: (batchId: string) => Promise<void>;
  exportFeature: (batchId: string) => Promise<string | null>;
  /** Adds an empty story and opens it. Resolves to its id. */
  addStory: (batchId: string) => Promise<string | null>;
  saveStory: (batchId: string, storyId: string, edits: StoryEdits) => Promise<void>;
  removeStory: (batchId: string, storyId: string) => Promise<void>;
  /** Looks on the board for stories like these, and takes the ones it finds out of the selection. */
  findDuplicates: (batchId: string) => Promise<void>;
  publish: (batchId: string) => Promise<void>;
  toggleSelected: (batchId: string, storyId: string) => void;
  selectAll: (batchId: string, selected: boolean) => void;
  storiesFor: (batchId: string | null) => StoryDraft[];
  selectionFor: (batchId: string | null) => string[];
}

/** What a person did to an unpublished story, which is what decides whether replacing it loses
 * anything: wrote it, edited it, or nothing. Rows from before the two were recorded go by their
 * dates. */
export function handOf(batch: Pick<StoryBatch, "generated_at">, story: StoryDraft): "added" | "edited" | null {
  if (story.origin === "hand") return "added";
  if (story.edited_at) return "edited";
  const generatedAt = Date.parse(batch.generated_at);
  if (!Number.isFinite(generatedAt) || Date.parse(story.created_at) > generatedAt) return "added";
  return Date.parse(story.updated_at) > Date.parse(story.created_at) && story.status !== "error" && !story.verified_at
    ? "edited"
    : null;
}

/** Everything that isn't already published — the default selection, and the only thing a publish
 * can act on. */
function publishableIds(stories: StoryDraft[]): string[] {
  return stories.filter((story) => story.work_item_id === 0).map((story) => story.id);
}

/**
 * The user-stories workspace: the batches derived from documentation, the stories inside the open
 * one, and the Azure Boards target each publishes to.
 *
 * Batch rows load with the workspace; a batch's stories load when it is opened, because the list
 * only ever shows the row. A generation in flight is keyed by batch rather than global: two
 * batches can be generating at once (they touch nothing shared — no working copy, no engine lease),
 * and switching between them must not take the spinner with it.
 */
export const useStoriesStore = create<StoriesState>((set, get) => ({
  workspaceId: null,
  batches: [],
  storiesByBatch: {},
  selectionByBatch: {},
  runByBatch: {},
  verifyRunByBatch: {},
  runStartedAt: {},
  publishingByBatch: {},
  selectedId: null,
  loading: false,
  loadError: "",
  detailErrors: {},
  counts: {},
  stepByBatch: {},
  openStoryByBatch: {},
  storyPart: "story",
  saveByBatch: {},
  previousByBatch: {},
  publishProgress: {},
  duplicatesByBatch: {},

  setWorkspace: async (id) => {
    if (get().workspaceId === id) return;
    await flushEdits();
    // Runs still in flight are kept, everything else is dropped — batch ids are UUIDs, so nothing
    // collides across workspaces, and a generation does not stop because the user looked elsewhere.
    // A publish in flight is listed here for exactly the same reason: it is a fact about a batch,
    // not about the screen, and dropping it would re-enable the button over a write still going.
    set((s) => ({
      workspaceId: id,
      batches: [],
      storiesByBatch: {},
      selectionByBatch: {},
      runByBatch: s.runByBatch,
      verifyRunByBatch: s.verifyRunByBatch,
      runStartedAt: s.runStartedAt,
      publishingByBatch: s.publishingByBatch,
      selectedId: null,
      loading: id !== null,
      loadError: "",
      detailErrors: {},
      counts: {},
    }));
    if (id) await get().reload();
  },

  reload: async () => {
    const id = get().workspaceId;
    if (!id) return;
    set({ loading: true });
    try {
      const [batches, counts] = await Promise.all([listStoryBatches(id), countStoryDrafts(id).catch(() => [])]);
      set((s) =>
        s.workspaceId === id
          ? { batches, counts: Object.fromEntries(counts.map((c) => [c.batch_id, c])), loading: false, loadError: "" }
          : s,
      );
    } catch (e: unknown) {
      // Said, not shown as an empty list: «no sets» over sets that exist invites starting again.
      set((s) => (s.workspaceId === id ? { loading: false, loadError: String(e) } : s));
    }
  },

  select: async (batchId) => {
    if (batchId !== get().selectedId) await flushEdits();
    set({ selectedId: batchId });
    if (!batchId || get().storiesByBatch[batchId]) return;
    await get().loadBatch(batchId);
  },

  loadBatch: async (batchId) => {
    try {
      const detail = await getStoryBatch(batchId);
      if (!detail) throw new Error(translate("stories.gone"));
      set((s) => {
        const { [batchId]: _error, ...detailErrors } = s.detailErrors;
        const before = s.storiesByBatch[batchId];
        const left = publishableIds(detail.stories);
        return {
          detailErrors,
          // The row is refreshed too: it may have been generated in a session that has since been
          // reloaded, and the list's copy would be the pre-generation one.
          batches: s.batches.map((b) => (b.id === batchId ? detail.batch : b)),
          storiesByBatch: { ...s.storiesByBatch, [batchId]: detail.stories },
          // Read again, the ticks stay as the person left them; what was not there comes in ticked.
          selectionByBatch: {
            ...s.selectionByBatch,
            [batchId]: before
              ? left.filter((id) => (s.selectionByBatch[batchId] ?? []).includes(id) || !before.some((b) => b.id === id))
              : left,
          },
        };
      });
      return true;
    } catch (e: unknown) {
      set((s) => ({ detailErrors: { ...s.detailErrors, [batchId]: String(e) } }));
      return false;
    }
  },

  setStep: (batchId, step) => set((s) => ({ stepByBatch: { ...s.stepByBatch, [batchId]: step } })),
  openStory: (batchId, storyId) =>
    set((s) => ({ openStoryByBatch: { ...s.openStoryByBatch, [batchId]: storyId ?? "" } })),
  setStoryPart: (storyPart) => set({ storyPart }),
  retrySave: (batchId) => failedSaves.get(batchId)?.(),


  storiesFor: (batchId) => (batchId ? (get().storiesByBatch[batchId] ?? NO_STORIES) : NO_STORIES),
  selectionFor: (batchId) => (batchId ? (get().selectionByBatch[batchId] ?? NO_SELECTION) : NO_SELECTION),

  create: async ({ projectId, title, sourceKind, sourceRef, sourceText, instructions }) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) throw new Error("no workspace");
    const batch = await createStoryBatch(
      workspaceId,
      projectId,
      title.trim() || batchTitleFrom(sourceRef || sourceText),
      sourceKind,
      sourceRef,
      sourceText,
      instructions,
    );
    set((s) => ({
      batches: [batch, ...s.batches],
      selectedId: batch.id,
      storiesByBatch: { ...s.storiesByBatch, [batch.id]: [] },
      selectionByBatch: { ...s.selectionByBatch, [batch.id]: [] },
    }));
    return batch;
  },

  rename: async (batchId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    set((s) => ({ batches: s.batches.map((b) => (b.id === batchId ? { ...b, title: trimmed } : b)) }));
    await track(set, batchId, () => renameStoryBatch(batchId, trimmed));
  },

  remove: async (batchId) => {
    // Stop them first: neither run holds a working copy the deletion would strand, but leaving one
    // alive would strand a spinner with no row to draw it on and no button left to cancel it.
    const runId = get().runByBatch[batchId];
    if (runId) await useAiRunStore.getState().cancel(runId);
    const verifyRunId = get().verifyRunByBatch[batchId];
    if (verifyRunId) await useAiRunStore.getState().cancel(verifyRunId);
    await flushEdits();
    const title = get().batches.find((b) => b.id === batchId)?.title ?? "";
    const wasOpen = get().selectedId === batchId;
    await removeWithUndo({
      kind: "batch",
      id: batchId,
      message: translate("stories.batchRemoved", { title }),
      remove: async () => {
        await deleteStoryBatch(batchId);
        set((s) => {
          const { [batchId]: _stories, ...storiesByBatch } = s.storiesByBatch;
          const { [batchId]: _selection, ...selectionByBatch } = s.selectionByBatch;
          return {
            batches: s.batches.filter((b) => b.id !== batchId),
            storiesByBatch,
            selectionByBatch,
            selectedId: s.selectedId === batchId ? null : s.selectedId,
          };
        });
      },
      restored: async () => {
        await get().reload();
        if (wasOpen && get().batches.some((b) => b.id === batchId)) await get().select(batchId);
      },
    });
  },

  duplicate: async (batchId) => {
    const batch = get().batches.find((b) => b.id === batchId);
    if (!batch) return;
    await flushEdits();
    try {
      const copy = await duplicateStoryBatch(batchId, translate("stories.copyOf", { title: batch.title }));
      if (get().workspaceId !== copy.workspace_id) return;
      set((s) => ({ batches: [copy, ...s.batches] }));
      await get().select(copy.id);
    } catch (e: unknown) {
      pushErrorToast(String(e));
    }
  },

  setTarget: async (batchId, target) => {
    set((s) => ({
      batches: s.batches.map((b) =>
        b.id === batchId
          ? {
              ...b,
              board_provider: target.provider,
              ado_org: target.org,
              ado_project: target.project,
              work_item_type: target.workItemType,
              area_path: target.areaPath,
              iteration_path: target.iterationPath,
              tags: target.tags,
            }
          : b,
      ),
    }));
    await track(set, batchId, () =>
      setStoryBatchTarget(
        batchId,
        target.provider,
        target.org,
        target.project,
        target.workItemType,
        target.areaPath,
        target.iterationPath,
        target.tags,
      ),
    );
  },

  setInstructions: async (batchId, instructions) => {
    set((s) => ({
      batches: s.batches.map((b) => (b.id === batchId ? { ...b, instructions } : b)),
    }));
    await track(set, batchId, () => setStoryBatchInstructions(batchId, instructions));
  },

  setSource: async (batchId, text) => {
    set((s) => ({ batches: s.batches.map((b) => (b.id === batchId ? { ...b, source_text: text } : b)) }));
    await track(set, batchId, () => setStoryBatchSource(batchId, text));
  },

  generate: async (batchId, agent, keep = []) => {
    // A set whose stories did not load is one this would empty without anybody having seen them.
    if (get().runByBatch[batchId] || !get().storiesByBatch[batchId]) return;
    const runId = newRunId("stories");
    // The run's home, read off the batch and read before anything is awaited.
    //
    // It is the batch's own `workspace_id` rather than the route the rest of the app uses, and that
    // is forced: `StoryBatch.project_id` is nullable — a batch derived from a wiki names no
    // repository at all — so resolving the workspace through the project would answer `null` for
    // exactly the batches that have no other way home. `activeWorkspaceId` is deliberately nowhere
    // in this chain: a generation routinely outlives the screen it was started from, and by the time
    // it lands that value names wherever the user wandered to instead.
    const batch = get().batches.find((b) => b.id === batchId);
    const startedIn = batch?.workspace_id ?? get().workspaceId;
    const where = batch?.title ?? "";
    // Before the invoke, or the first lines the engine prints have nowhere to land.
    useAiRunStore.getState().start(runId, {
      kindKey: "agents.liveKindStories",
      detail: where,
      workspaceId: startedIn,
      target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
    });
    set((s) => ({
      runByBatch: { ...s.runByBatch, [batchId]: runId },
      runStartedAt: { ...s.runStartedAt, [runId]: Date.now() },
      batches: s.batches.map((b) =>
        b.id === batchId ? { ...b, status: "generating" as const, last_error: "" } : b,
      ),
    }));

    try {
      await flushEdits();
      const replaced = get().storiesFor(batchId).filter((story) => story.work_item_id === 0 && !keep.includes(story.id));
      const copy = replaced.length > 0 ? await specSnapshot("batch", batchId) : null;
      const detail = await generateStories(batchId, runId, agent, keep);
      if (copy) {
        set((s) => ({ previousByBatch: { ...s.previousByBatch, [batchId]: copy } }));
        if (get().workspaceId === startedIn) {
          offerUndo(translate("stories.regenerated", { n: detail.stories.length }), () => get().goBack(batchId), translate("stories.goBack"));
        }
      }
      set((s) => ({
        batches: s.batches.map((b) => (b.id === batchId ? detail.batch : b)),
        storiesByBatch: { ...s.storiesByBatch, [batchId]: detail.stories },
        selectionByBatch: { ...s.selectionByBatch, [batchId]: publishableIds(detail.stories) },
      }));
      notify({
        source: "stories",
        titleKey: "notifications.storiesGenerated",
        workspaceId: startedIn,
        target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
        params: { n: detail.stories.length },
        status: "success",
        detail: where,
        seenHere: batchOnScreen(get, batchId, startedIn),
      });
    } catch (e: unknown) {
      const cancelled = isCancellation(e);
      // A run the user stopped is not news — they were there, they stopped it. Only a genuine
      // failure is worth finding in the panel afterwards. One card: the toast where the batch is
      // on screen (the row then only records it), the row's own card anywhere else — the raw toast
      // it used to raise unconditionally could land over another workspace.
      if (!cancelled) {
        const seen = batchOnScreen(get, batchId, startedIn);
        if (seen) pushErrorToast(String(e));
        notify({
          source: "stories",
          titleKey: "notifications.storiesGenerateFailed",
          workspaceId: startedIn,
          target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
          status: "error",
          detail: where,
          seenHere: seen,
        });
      }
      set((s) => ({
        batches: s.batches.map((b) =>
          b.id === batchId
            ? {
                ...b,
                // A stopped run leaves the batch exactly as it was — the backend already restored
                // the row, and treating it as a failure would put an error on a non-event.
                status: !cancelled
                  ? ("error" as const)
                  : b.generated_at !== "" || (s.storiesByBatch[batchId] ?? []).length > 0
                    ? ("ready" as const)
                    : ("draft" as const),
                last_error: cancelled ? "" : String(e),
              }
            : b,
        ),
      }));
    } finally {
      useAiRunStore.getState().finish(runId);
      set((s) => {
        const { [batchId]: _done, ...runByBatch } = s.runByBatch;
        const { [runId]: _started, ...runStartedAt } = s.runStartedAt;
        return { runByBatch, runStartedAt };
      });
    }
  },

  stop: async (batchId) => {
    const runId = get().runByBatch[batchId];
    if (!runId) return;
    await useAiRunStore.getState().cancel(runId);
  },

  goBack: async (batchId) => {
    const copy = get().previousByBatch[batchId];
    if (!copy || get().runByBatch[batchId]) return;
    try {
      await flushEdits();
      await specRestore(copy);
      set((s) => {
        const { [batchId]: _used, ...previousByBatch } = s.previousByBatch;
        return { previousByBatch };
      });
      await get().loadBatch(batchId);
      useToastStore.getState().pushToast(translate("stories.wentBack"), "success");
    } catch (e: unknown) {
      pushErrorToast(String(e));
    }
  },

  updateOnBoard: async (batchId, storyId) => {
    const batch = get().batches.find((b) => b.id === batchId);
    const story = get().storiesFor(batchId).find((s) => s.id === storyId);
    if (!batch || !story || story.work_item_id === 0) return;
    const board = translate(boardLabelKey(batch.board_provider));
    const label = story.work_item_key || `#${story.work_item_id}`;
    try {
      const changes = await previewStoryBoardUpdate(storyId);
      if (changes.length === 0) {
        useToastStore.getState().pushToast(translate("stories.boardUpToDate", { board }), "success");
        return;
      }
      const items = changes.map((change) =>
        change.field === "title"
          ? translate("stories.boardChangeTitle", { before: change.before, after: change.after })
          : change.field === "estimate"
            ? translate("stories.boardChangeEstimate", { before: change.before || "—", after: change.after })
            : translate("stories.boardChangeContent"),
      );
      const ok = await useConfirmStore.getState().ask({
        message: translate("stories.updateOnBoardConfirm", { id: label, board }),
        danger: true,
        confirmLabel: translate("stories.updateOnBoard"),
        items,
      });
      if (!ok) return;
      await updateStoryOnBoard(storyId);
      useToastStore.getState().pushToast(translate("stories.boardUpdated", { id: label, board }), "success");
    } catch (e: unknown) {
      pushErrorToast(String(e));
    }
  },

  setAnswers: async (batchId, answers) => {
    const kept = answers
      .map((qa) => ({ question: qa.question.trim(), answer: qa.answer.trim() }))
      .filter((qa) => qa.question !== "" && qa.answer !== "");
    set((s) => ({
      batches: s.batches.map((b) =>
        b.id === batchId ? { ...b, question_answers: JSON.stringify(kept) } : b,
      ),
    }));
    await track(set, batchId, () => setStoryBatchAnswers(batchId, kept));
  },

  setVerifyProjects: async (batchId, projectIds) => {
    const json = JSON.stringify(projectIds);
    set((s) => ({
      batches: s.batches.map((b) => {
        if (b.id !== batchId) return b;
        // A destination that just left the set stops being one: keeping it would write the
        // `.feature` into a repository the user can no longer see listed here.
        const feature = b.feature_project_id && projectIds.includes(b.feature_project_id)
          ? b.feature_project_id
          : null;
        return { ...b, verify_project_ids: json, feature_project_id: feature };
      }),
    }));
    await track(set, batchId, () => setStoryBatchVerifyProjects(batchId, projectIds));
  },

  setFeatureProject: async (batchId, projectId) => {
    set((s) => ({
      batches: s.batches.map((b) => (b.id === batchId ? { ...b, feature_project_id: projectId } : b)),
    }));
    await track(set, batchId, () => setStoryBatchFeatureProject(batchId, projectId));
  },

  /**
   * Checks the criteria against the repository's code.
   *
   * Nothing on the batch is set to a "verifying" state the way a generation sets `status`: this run
   * writes verdicts onto stories and leaves the batch itself alone, so a failure has no half-state
   * to restore. The previous verdicts stay exactly as they were until new ones land, which is what
   * makes stopping the run a non-event rather than a loss.
   */
  verify: async (batchId, storyIds = []) => {
    if (get().verifyRunByBatch[batchId]) return;
    const runId = newRunId("story-verify");
    // Stamped off the batch row, before the await, for the reasons spelled out in `generate`: the
    // batch's repository set is optional, its workspace is not, and where this run lives has to be
    // decided while the answer is still knowable.
    const batch = get().batches.find((b) => b.id === batchId);
    const startedIn = batch?.workspace_id ?? get().workspaceId;
    const where = batch?.title ?? "";
    useAiRunStore.getState().start(runId, {
      kindKey: "agents.liveKindVerify",
      detail: where,
      workspaceId: startedIn,
      target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
    });
    set((s) => ({
      verifyRunByBatch: { ...s.verifyRunByBatch, [batchId]: runId },
      runStartedAt: { ...s.runStartedAt, [runId]: Date.now() },
    }));

    try {
      await flushEdits();
      const detail = await verifyStories(batchId, runId, storyIds);
      set((s) => ({
        batches: s.batches.map((b) => (b.id === batchId ? detail.batch : b)),
        storiesByBatch: { ...s.storiesByBatch, [batchId]: detail.stories },
      }));
      notify({
        source: "stories",
        titleKey: "notifications.storiesVerified",
        workspaceId: startedIn,
        target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
        status: "success",
        detail: where,
        seenHere: batchOnScreen(get, batchId, startedIn),
      });
    } catch (e: unknown) {
      if (!isCancellation(e)) {
        const seen = batchOnScreen(get, batchId, startedIn);
        if (seen) pushErrorToast(String(e));
        notify({
          source: "stories",
          titleKey: "notifications.storiesVerifyFailed",
          workspaceId: startedIn,
          target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
          status: "error",
          detail: where,
          seenHere: seen,
        });
      }
    } finally {
      useAiRunStore.getState().finish(runId);
      set((s) => {
        const { [batchId]: _done, ...verifyRunByBatch } = s.verifyRunByBatch;
        const { [runId]: _started, ...runStartedAt } = s.runStartedAt;
        return { verifyRunByBatch, runStartedAt };
      });
    }
  },

  stopVerify: async (batchId) => {
    const runId = get().verifyRunByBatch[batchId];
    if (!runId) return;
    await useAiRunStore.getState().cancel(runId);
  },

  /** Writes the set's Gherkin into `<repo>/features/`. Returns the path it landed on, or `null`
   * when it couldn't be written — the caller reports either outcome. */
  exportFeature: async (batchId) => {
    const batch = get().batches.find((b) => b.id === batchId);
    if (!batch) return null;
    const stories = get().storiesFor(batchId);
    try {
      return await writeStoryFeatureFile(batchId, featureFileName(batch), toFeatureFile(batch, stories));
    } catch (e: unknown) {
      pushErrorToast(String(e));
      return null;
    }
  },

  addStory: async (batchId) => {
    const story = await addStoryDraft(batchId).catch((e: unknown) => {
      pushErrorToast(String(e));
      return null;
    });
    if (!story) return null;
    set((s) => ({
      openStoryByBatch: { ...s.openStoryByBatch, [batchId]: story.id },
      storyPart: "story",
      stepByBatch: { ...s.stepByBatch, [batchId]: "stories" },
      storiesByBatch: { ...s.storiesByBatch, [batchId]: [...(s.storiesByBatch[batchId] ?? []), story] },
      selectionByBatch: {
        ...s.selectionByBatch,
        [batchId]: [...(s.selectionByBatch[batchId] ?? []), story.id],
      },
    }));
    return story.id;
  },

  saveStory: async (batchId, storyId, edits) => {
    await track(set, batchId, async () => {
      const saved = await saveStoryDraft(storyId, edits);
      if (!saved) return;
      set((s) => ({
        storiesByBatch: {
          ...s.storiesByBatch,
          [batchId]: (s.storiesByBatch[batchId] ?? []).map((story) => (story.id === storyId ? saved : story)),
        },
      }));
    });
  },

  removeStory: async (batchId, storyId) => {
    await flushEdits();
    const story = get().storiesFor(batchId).find((s) => s.id === storyId);
    await removeWithUndo({
      kind: "story",
      id: storyId,
      message: translate("stories.storyRemoved", { title: story?.title || translate("stories.untitled") }),
      remove: async () => {
        await deleteStoryDraft(storyId);
        set((s) => {
          const stories = s.storiesByBatch[batchId] ?? [];
          const at = stories.findIndex((one) => one.id === storyId);
          const left = stories.filter((one) => one.id !== storyId);
          return {
            storiesByBatch: { ...s.storiesByBatch, [batchId]: left },
            openStoryByBatch: { ...s.openStoryByBatch, [batchId]: (left[at] ?? left[at - 1])?.id ?? "" },
            selectionByBatch: {
              ...s.selectionByBatch,
              [batchId]: (s.selectionByBatch[batchId] ?? []).filter((id) => id !== storyId),
            },
          };
        });
      },
      restored: async () => {
        await get().loadBatch(batchId);
        get().openStory(batchId, storyId);
      },
    });
  },

  findDuplicates: async (batchId) => {
    const batch = get().batches.find((b) => b.id === batchId);
    const ids = publishableIds(get().storiesFor(batchId));
    if (!batch || !isPublishable(batch) || ids.length === 0) return;
    // A check that cannot run (no network, a token without search rights) says nothing: it does not
    // stand in the way of a publish.
    const found = await findStoryDuplicates(batchId, ids).catch(() => null);
    if (!found) return;
    const labels = Object.fromEntries(
      found.map((dupe) => [
        dupe.story_id,
        dupe.matches
          .map((match) =>
            match.id === 0
              ? translate("stories.dupeHere", { title: match.title })
              : `${match.key || `#${match.id}`} «${match.title}»${match.state ? ` · ${match.state}` : ""}`,
          )
          .join(", "),
      ]),
    );
    set((s) => {
      const known = s.duplicatesByBatch[batchId] ?? {};
      return {
        duplicatesByBatch: { ...s.duplicatesByBatch, [batchId]: labels },
        // Only what is newly found loses its tick: one the person ticked again knowing stays.
        selectionByBatch: {
          ...s.selectionByBatch,
          [batchId]: (s.selectionByBatch[batchId] ?? []).filter((id) => !(id in labels) || id in known),
        },
      };
    });
  },

  publish: async (batchId) => {
    // Per batch, not store-wide: the guard and the button it disables have to be asking the same
    // question, and "is anything publishing?" is not it.
    if (get().publishingByBatch[batchId]) return;
    await flushEdits();
    const ids = get().selectionFor(batchId);
    if (ids.length === 0) return;
    const progress = (done: number) =>
      set((s) => ({ publishProgress: { ...s.publishProgress, [batchId]: { done, total: ids.length } } }));
    set((s) => ({ publishingByBatch: { ...s.publishingByBatch, [batchId]: true as const } }));
    progress(0);
    let published = 0;
    let failed = 0;
    try {
      // One at a time, so each story says how it went as it goes and one the board refuses does not
      // decide for the rest.
      for (const [at, id] of ids.entries()) {
        const outcome = await publishStories(batchId, [id]);
        published += outcome.published;
        failed += outcome.failed;
        set((s) => ({
          storiesByBatch: { ...s.storiesByBatch, [batchId]: outcome.stories },
          // A published story leaves the selection; one that failed stays in it, to be tried again.
          selectionByBatch: {
            ...s.selectionByBatch,
            [batchId]: (s.selectionByBatch[batchId] ?? []).filter((one) => publishableIds(outcome.stories).includes(one)),
          },
        }));
        progress(at + 1);
      }
      if (failed > 0) {
        pushErrorToast(translate("stories.publishedPartial", { ok: String(published), failed: String(failed) }));
      } else {
        const board = translate(boardLabelKey(get().batches.find((b) => b.id === batchId)?.board_provider));
        useToastStore
          .getState()
          .pushToast(translate("stories.publishedOk", { n: String(published), board }), "success");
      }
    } catch (e: unknown) {
      pushErrorToast(String(e));
      // What got through before it stopped is on the board, and has to be told apart from the rest.
      await get().loadBatch(batchId);
    } finally {
      // Only this batch's key. Another publish may have started while this one was in flight — they
      // touch nothing shared — and clearing the map would hand that one's button back early.
      set((s) => {
        const { [batchId]: _done, ...publishingByBatch } = s.publishingByBatch;
        const { [batchId]: _progress, ...publishProgress } = s.publishProgress;
        return { publishingByBatch, publishProgress };
      });
    }
  },

  toggleSelected: (batchId, storyId) =>
    set((s) => {
      const current = s.selectionByBatch[batchId] ?? [];
      const next = current.includes(storyId)
        ? current.filter((id) => id !== storyId)
        : [...current, storyId];
      return { selectionByBatch: { ...s.selectionByBatch, [batchId]: next } };
    }),

  selectAll: (batchId, selected) =>
    set((s) => ({
      selectionByBatch: {
        ...s.selectionByBatch,
        // "All" means all *publishable*: a published story can't be in a selection the publish
        // button acts on, so offering it checked would promise something that won't happen.
        [batchId]: selected ? publishableIds(s.storiesByBatch[batchId] ?? []) : [],
      },
    })),
}));

/** The save that failed last, per set, for «Reintentar». */
const failedSaves = new Map<string, () => void>();
const inFlight = new Map<string, number>();

/** One write to a set, with its state on screen: saving while any is going, and what failed kept so
 * it can be tried again. Never throws. */
async function track(
  set: (change: (s: StoriesState) => Partial<StoriesState>) => void,
  batchId: string,
  write: () => Promise<unknown>,
): Promise<void> {
  const say = (state: "saving" | "saved" | "error") =>
    set((s) => ({ saveByBatch: { ...s.saveByBatch, [batchId]: state } }));
  inFlight.set(batchId, (inFlight.get(batchId) ?? 0) + 1);
  say("saving");
  let failure: unknown = null;
  try {
    await write();
  } catch (e: unknown) {
    failure = e;
    failedSaves.set(batchId, () => {
      failedSaves.delete(batchId);
      void track(set, batchId, write);
    });
    pushErrorToast(String(e));
  }
  const left = (inFlight.get(batchId) ?? 1) - 1;
  inFlight.set(batchId, left);
  if (failure !== null || failedSaves.has(batchId)) say("error");
  else if (left === 0) say("saved");
}

/** Batches the island added while Historias was out, read again on the way back — see
 *  `lib/islandSync`. Through `setWorkspace`, which keeps the runs still in flight. */
registerIslandApp(["stories"], {
  isLoaded: () => useStoriesStore.getState().workspaceId !== null,
  reload: async () => {
    const { workspaceId: id, selectedId: selected } = useStoriesStore.getState();
    await useStoriesStore.getState().setWorkspace(null);
    await useStoriesStore.getState().setWorkspace(id);
    if (selected && useStoriesStore.getState().batches.some((batch) => batch.id === selected)) void useStoriesStore.getState().select(selected);
  },
});

/** The batch is the one open in the stories section on screen, in the workspace it ran in. */
function batchOnScreen(get: () => StoriesState, batchId: string, workspaceId: string | null): boolean {
  const state = get();
  if (state.selectedId !== batchId || state.workspaceId !== workspaceId) return false;
  return viewOnScreen("stories") && useUiStore.getState().storiesMode === "batches";
}
