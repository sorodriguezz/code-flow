import { create } from "zustand";
import type { Project } from "../types/domain";
import type { QualitySource } from "../types/quality";
import { planVerify, reviewRanTests, type SkipReason, type VerifyAsk, type VerifyFacts, type VerifyLane, type VerifyStep } from "../lib/quality/verify";
import { scanStagedSecrets } from "../lib/tauri/commands";
import { hdpRunChecks, hdpStatus } from "../lib/tauri/harnessCommands";
import { docsCheckRun } from "../lib/tauri/docsCheckCommands";
import { runTestCommand } from "../lib/testRun";
import { useDepsStore } from "./depsStore";
import { overviewOf, useQualityStore } from "./qualityStore";
import { EMPTY_PROJECT_CONFIG, effectiveCommands, useReviewerStore } from "./reviewerStore";
import { notify } from "./notificationStore";
import { projectViewOnScreen, workspaceOfProject } from "../lib/notifyGaps";

/**
 * «Verificar todo»: the expected checks of one repository, started one press at a time and
 * followed while they run.
 *
 * Here rather than in the screen that has the button because a press outlives it: the tests and
 * the review take minutes, and the person is meant to go on working — in another tab, another
 * repository — while they run. A press belongs to the repository it was made on, like a review.
 *
 * Nothing is recorded from here. Each check keeps its own result where it always did
 * (`quality` in Rust), and `quality:changed` puts it on screen; this only says, meanwhile, which
 * one is running, which is waiting and which was left out and why.
 */

/** `stopped`: the press was stopped before this one started, or its review was cancelled. */
export type StepState = "queued" | "running" | "done" | "failed" | "skipped" | "stopped";

export interface StepProgress {
  source: QualitySource;
  state: StepState;
  skip: SkipReason | null;
  /** What the check answered when it could not even start. */
  error: string;
}

export interface VerifyBatch {
  /** Still gathering what it needs to know, or running a step. */
  running: boolean;
  stopping: boolean;
  steps: StepProgress[];
}

interface VerifyState {
  batches: Record<string, VerifyBatch>;
  start: (project: Project, ask: VerifyAsk) => Promise<void>;
  /** Starts nothing further; a review of this press that is running is cancelled, the other
   *  checks have no way to be interrupted and run to their end. */
  stop: (projectId: string) => void;
  /** Puts away the list of a press that ended. */
  dismiss: (projectId: string) => void;
}

/** What `planVerify` needs to know about the repository, asked where each thing is kept. */
async function factsOf(project: Project): Promise<VerifyFacts> {
  const reviewer = useReviewerStore.getState();
  await Promise.all([
    reviewer.status ? null : reviewer.refresh().catch(() => {}),
    // The detected commands: the tab loads them when it shows this repository, but a press can
    // come from a repository whose review was never opened.
    reviewer.suggestions[project.id] ? null : reviewer.loadProject(project).catch(() => {}),
  ]);
  const standards = await hdpStatus(project.workspace_id)
    .then((status) => status.repositories.find((repo) => repo.projectId === project.id))
    .catch(() => undefined);
  const now = useReviewerStore.getState();
  return {
    // Architecture rules a person approved are a check of their own: they run with or without a profile.
    hdp: !standards?.enabled ? "off" : standards.approved || (standards.architectureApproved && standards.architectureRules > 0) ? "ready" : "unapproved",
    testCommand: effectiveCommands(now.projectConfigs[project.id] ?? EMPTY_PROJECT_CONFIG, now.suggestions[project.id]).test,
    reviewerInstalled: now.status?.install.ready ?? false,
    reviewerBusy: now.activeProjectId !== null,
    depsBusy: useDepsStore.getState().analyzing[project.id] ?? false,
  };
}

/**
 * Starts the review and waits for its report. The store's `run` returns as soon as the backend
 * took it; the end arrives as an event, which may land before or after that — so what is waited
 * for is a report of a run that is not the one that was there before.
 */
async function review(project: Project): Promise<StepState> {
  const before = useReviewerStore.getState().runs[project.id]?.runId ?? null;
  await useReviewerStore.getState().run(project);
  return new Promise((resolve) => {
    const settle = (): boolean => {
      const run = useReviewerStore.getState().runs[project.id];
      if (!run?.summary || run.runId === before) return false;
      resolve(run.summary.status === "cancelled" ? "stopped" : "done");
      return true;
    };
    if (settle()) return;
    const off = useReviewerStore.subscribe(() => {
      if (settle()) off();
    });
  });
}

/** Runs one check to its end. A check that ran and failed is `done`: what it found is its result,
 *  kept by the check itself. Only one that could not start rejects. */
async function runStep(project: Project, source: QualitySource, facts: VerifyFacts): Promise<StepState> {
  if (source === "secrets") await scanStagedSecrets(project.local_path);
  else if (source === "docs") await docsCheckRun(project.id);
  else if (source === "hdp") await hdpRunChecks(project.id);
  else if (source === "tests") await runTestCommand(project.local_path, "", facts.testCommand.trim());
  else if (source === "deps") await useDepsStore.getState().analyze(project.id);
  else if (source === "reviewer") return review(project);
  return "done";
}

export const useVerifyStore = create<VerifyState>((set, get) => {
  const patch = (projectId: string, change: (batch: VerifyBatch) => VerifyBatch) =>
    set((state) => {
      const batch = state.batches[projectId];
      return batch ? { batches: { ...state.batches, [projectId]: change(batch) } } : state;
    });
  const mark = (projectId: string, source: QualitySource, state: StepState, error = "") =>
    patch(projectId, (batch) => ({ ...batch, steps: batch.steps.map((step) => (step.source === source ? { ...step, state, error } : step)) }));

  const runLane = async (project: Project, steps: VerifyStep[], lane: VerifyLane, facts: VerifyFacts) => {
    // Whether the review of this press ran to a report — an older one says nothing about now.
    let reviewed = false;
    for (const step of steps) {
      if (step.lane !== lane || step.skip) continue;
      if (get().batches[project.id]?.stopping) {
        mark(project.id, step.source, "stopped");
        continue;
      }
      // The review of this press already ran the tests and kept their result: not again.
      if (step.within === "reviewer" && reviewed && reviewRanTests(useReviewerStore.getState().runs[project.id]?.summary?.tests)) {
        mark(project.id, step.source, "done");
        continue;
      }
      mark(project.id, step.source, "running");
      try {
        const ended = await runStep(project, step.source, facts);
        if (step.source === "reviewer") reviewed = ended === "done";
        mark(project.id, step.source, ended);
      } catch (error) {
        mark(project.id, step.source, "failed", String(error));
      }
    }
  };

  /**
   * One line for the whole press, filed when it ends: «Verificar todo» runs for minutes and its steps
   * used to end in silence, each kept only in its own check. A step that ran and found problems is
   * read from what it kept (the quality runs); one that could not start is `failed` here.
   */
  const summarize = async (project: Project) => {
    const steps = (get().batches[project.id]?.steps ?? []).filter((step) => !step.skip);
    if (steps.length === 0) return;
    await useQualityStore.getState().load(project.id).catch(() => {});
    const runs = overviewOf(useQualityStore.getState(), project.id)?.runs ?? [];
    const found = steps.filter((step) => step.state === "done" && runs.some((run) => run.source === step.source && !run.stale && !run.elsewhere && run.status !== "passed")).length;
    const broken = steps.filter((step) => step.state === "failed").length;
    const stopped = steps.filter((step) => step.state === "stopped").length;
    const failed = found + broken;
    notify({
      source: "reviewer",
      workspaceId: workspaceOfProject(project.id),
      titleKey: failed > 0 ? "notifications.gaps.verifyFailed" : stopped > 0 ? "notifications.gaps.verifyStopped" : "notifications.gaps.verifyPassed",
      params: { failed, total: steps.length, stopped },
      detail: project.name,
      status: failed > 0 ? "error" : stopped > 0 ? "warning" : "success",
      target: { view: "reviewer", projectId: project.id },
      key: `verify:${project.id}`,
      // The batch's own list shows every step's end to someone looking at it.
      seenHere: projectViewOnScreen("reviewer", project.id),
    });
  };

  return {
    batches: {},

    start: async (project, ask) => {
      if (get().batches[project.id]?.running) return;
      set((state) => ({ batches: { ...state.batches, [project.id]: { running: true, stopping: false, steps: [] } } }));
      try {
        const [facts] = await Promise.all([factsOf(project), useQualityStore.getState().load(project.id)]);
        const runs = overviewOf(useQualityStore.getState(), project.id)?.runs ?? [];
        const steps = planVerify(runs, ask, facts);
        patch(project.id, (batch) => ({
          ...batch,
          steps: steps.map((step) => ({ source: step.source, state: step.skip ? "skipped" : "queued", skip: step.skip, error: "" })),
        }));
        await Promise.all([runLane(project, steps, "local", facts), runLane(project, steps, "network", facts)]);
        await summarize(project);
      } finally {
        patch(project.id, (batch) => ({ ...batch, running: false, stopping: false }));
      }
    },

    stop: (projectId) => {
      const batch = get().batches[projectId];
      if (!batch?.running) return;
      patch(projectId, (current) => ({ ...current, stopping: true }));
      if (batch.steps.some((step) => step.source === "reviewer" && step.state === "running")) void useReviewerStore.getState().cancel(projectId).catch(() => {});
    },

    dismiss: (projectId) =>
      set((state) => {
        if (state.batches[projectId]?.running) return state;
        const { [projectId]: _gone, ...batches } = state.batches;
        return { batches };
      }),
  };
});
