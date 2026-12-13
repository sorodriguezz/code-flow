import { create } from "zustand";
import {
  storyCasesDecide,
  storyCasesDelete,
  storyCasesGenerate,
  storyCasesList,
  storyCasesLocate,
  storyCasesMark,
  storyCasesOverview,
  storyCasesReportDefect,
  storyCasesRequestWrite,
  storyCasesRun,
  storyCasesSave,
  storyCasesSetFile,
  storyCasesStop,
} from "../lib/tauri/storyTestsCommands";
import type { CaseKind, CoverageSummary, StoryCases } from "../types/storyTests";
import { isCancellation, newRunId, useAiRunStore } from "./aiRunStore";
import { useStoriesStore } from "./storiesStore";
import { pushErrorToast } from "./toastStore";
import { notify, type NotificationInput } from "./notificationStore";
import { errorDetail, viewOnScreen } from "../lib/notifyGaps";

/**
 * A story's test cases as its card shows them, and each story's coverage for the collapsed card.
 *
 * Every change goes to the backend and comes back as the story's whole view, already read against
 * its criteria and the commit its repository is on — so nothing here decides what «pasa en este
 * commit» means; it only keeps the last answer.
 */
interface StoryTestsState {
  byStory: Record<string, StoryCases>;
  /** Batch → story → coverage, for the cards that are closed. */
  overview: Record<string, Record<string, CoverageSummary>>;
  /** Story → the id of the run proposing its cases. */
  generating: Record<string, string>;
  generatingSince: Record<string, number>;
  /** The stories whose tests are running. */
  running: Record<string, boolean>;
  /** The stories with a quick change on its way (accept, save, mark…). */
  busy: Record<string, boolean>;

  load: (batchId: string, storyId: string) => Promise<void>;
  loadOverview: (batchId: string) => Promise<void>;
  generate: (batchId: string, storyId: string) => Promise<void>;
  stopGenerate: (storyId: string) => Promise<void>;
  decide: (batchId: string, storyId: string, caseIds: string[], accept: boolean) => Promise<void>;
  save: (batchId: string, storyId: string, caseId: string | null, edit: { criterionIndex: number; title: string; steps: string; kind: CaseKind }) => Promise<boolean>;
  remove: (batchId: string, storyId: string, caseId: string) => Promise<void>;
  requestWrite: (batchId: string, storyId: string, caseIds: string[], projectId: string) => Promise<boolean>;
  setFile: (batchId: string, storyId: string, caseId: string, projectId: string, testPath: string) => Promise<boolean>;
  locate: (batchId: string, storyId: string) => Promise<void>;
  run: (batchId: string, storyId: string, caseIds: string[]) => Promise<void>;
  stopRun: (storyId: string) => Promise<void>;
  mark: (batchId: string, storyId: string, caseId: string, passed: boolean, note: string) => Promise<boolean>;
  reportDefect: (batchId: string, storyId: string, caseId: string, title: string, body: string, workItemType: string | null) => Promise<boolean>;
}

function without<T>(map: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _gone, ...rest } = map;
  return rest;
}

/**
 * How a story's generation or run ended, filed against its batch. Quiet when that batch is the one
 * open in Historias — its cards already show the result to the person looking.
 */
function batchNotice(batchId: string, storyId: string) {
  return (input: Pick<NotificationInput, "titleKey" | "params" | "status"> & { detail?: string }) => {
    const stories = useStoriesStore.getState();
    const batch = stories.batches.find((b) => b.id === batchId);
    const story = stories.storiesFor(batchId).find((s) => s.id === storyId);
    const name = story?.title ?? batch?.title;
    notify({
      ...input,
      source: "stories",
      workspaceId: batch?.workspace_id ?? stories.workspaceId,
      detail: input.detail ? [name, input.detail].filter(Boolean).join(" — ") : name,
      target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
      key: `storyCases:${storyId}`,
      seenHere: stories.selectedId === batchId && viewOnScreen("stories"),
    });
  };
}

export const useStoryTestsStore = create<StoryTestsState>((set, get) => {
  /** Keeps a story's view, and its numbers where the closed cards read them. */
  const keep = (batchId: string, view: StoryCases) =>
    set((s) => ({
      byStory: { ...s.byStory, [view.storyId]: view },
      overview: { ...s.overview, [batchId]: { ...(s.overview[batchId] ?? {}), [view.storyId]: view.summary } },
    }));

  /** One quick change: the story is marked busy while it is on its way, and a refusal is said. */
  const change = async (batchId: string, storyId: string, call: () => Promise<StoryCases>): Promise<boolean> => {
    set((s) => ({ busy: { ...s.busy, [storyId]: true } }));
    try {
      keep(batchId, await call());
      return true;
    } catch (e: unknown) {
      pushErrorToast(String(e));
      return false;
    } finally {
      set((s) => ({ busy: without(s.busy, storyId) }));
    }
  };

  return {
    byStory: {},
    overview: {},
    generating: {},
    generatingSince: {},
    running: {},
    busy: {},

    load: async (batchId, storyId) => {
      try {
        keep(batchId, await storyCasesList(storyId));
      } catch (e: unknown) {
        pushErrorToast(String(e));
      }
    },

    loadOverview: async (batchId) => {
      try {
        const rows = await storyCasesOverview(batchId);
        set((s) => ({ overview: { ...s.overview, [batchId]: Object.fromEntries(rows.map((row) => [row.storyId, row.summary])) } }));
      } catch {
        // The badges are an addition to the card: a set that cannot be read for them still opens.
      }
    },

    generate: async (batchId, storyId) => {
      const announce = batchNotice(batchId, storyId);
      if (get().generating[storyId]) return;
      const runId = newRunId("story-cases");
      const stories = useStoriesStore.getState();
      const batch = stories.batches.find((b) => b.id === batchId);
      const story = stories.storiesFor(batchId).find((s) => s.id === storyId);
      useAiRunStore.getState().start(runId, {
        kindKey: "agents.liveKindStoryCases",
        detail: story?.title ?? batch?.title ?? "",
        workspaceId: batch?.workspace_id ?? stories.workspaceId,
        target: { view: "stories", storiesMode: "batches", select: { kind: "batch", id: batchId } },
      });
      set((s) => ({ generating: { ...s.generating, [storyId]: runId }, generatingSince: { ...s.generatingSince, [storyId]: Date.now() } }));
      try {
        const cases = await storyCasesGenerate(storyId, runId);
        keep(batchId, cases);
        announce({ titleKey: "notifications.gaps.storyCasesGenerated", params: { count: cases.summary.proposed }, status: "success" });
      } catch (e: unknown) {
        // A model's run of minutes: filed where it can be followed back to, not an expiring toast.
        if (!isCancellation(e)) announce({ titleKey: "notifications.gaps.storyCasesGenerateFailed", detail: errorDetail(e), status: "error" });
      } finally {
        useAiRunStore.getState().finish(runId);
        set((s) => ({ generating: without(s.generating, storyId), generatingSince: without(s.generatingSince, storyId) }));
      }
    },

    stopGenerate: async (storyId) => {
      const runId = get().generating[storyId];
      if (runId) await useAiRunStore.getState().cancel(runId);
    },

    decide: async (batchId, storyId, caseIds, accept) => {
      await change(batchId, storyId, () => storyCasesDecide(storyId, caseIds, accept));
    },

    save: (batchId, storyId, caseId, edit) => change(batchId, storyId, () => storyCasesSave(storyId, caseId, edit)),

    remove: async (batchId, storyId, caseId) => {
      await change(batchId, storyId, () => storyCasesDelete(storyId, caseId));
    },

    requestWrite: (batchId, storyId, caseIds, projectId) => change(batchId, storyId, () => storyCasesRequestWrite(storyId, caseIds, projectId)),

    setFile: (batchId, storyId, caseId, projectId, testPath) => change(batchId, storyId, () => storyCasesSetFile(storyId, caseId, projectId, testPath)),

    locate: async (batchId, storyId) => {
      await change(batchId, storyId, () => storyCasesLocate(storyId));
    },

    run: async (batchId, storyId, caseIds) => {
      if (get().running[storyId]) return;
      set((s) => ({ running: { ...s.running, [storyId]: true } }));
      const announce = batchNotice(batchId, storyId);
      try {
        const cases = await storyCasesRun(storyId, caseIds);
        keep(batchId, cases);
        const { passing, failing } = cases.summary;
        announce({ titleKey: failing > 0 ? "notifications.gaps.storyCasesRunFailing" : "notifications.gaps.storyCasesRunPassed", params: { passing, failing }, status: failing > 0 ? "error" : "success" });
      } catch (e: unknown) {
        announce({ titleKey: "notifications.gaps.storyCasesRunError", detail: errorDetail(e), status: "error" });
        // What ran before the refusal is kept: the card shows it.
        void get().load(batchId, storyId);
      } finally {
        set((s) => ({ running: without(s.running, storyId) }));
      }
    },

    stopRun: async (storyId) => {
      await storyCasesStop(storyId).catch((e: unknown) => pushErrorToast(String(e)));
    },

    mark: (batchId, storyId, caseId, passed, note) => change(batchId, storyId, () => storyCasesMark(storyId, caseId, passed, note)),

    reportDefect: (batchId, storyId, caseId, title, body, workItemType) => change(batchId, storyId, () => storyCasesReportDefect(storyId, caseId, title, body, workItemType)),
  };
});
