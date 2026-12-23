import type { WorkspaceAgent } from "../../types/domain";

export interface TrialRun {
  agent: WorkspaceAgent;
  goal: string;
}

export interface TrialDeps {
  createTask: (input: { projectId: string; agent: WorkspaceAgent; goal: string; worktree: boolean; batch: string }) => Promise<{ id: string }>;
  sendTask: (taskId: string, goal: string) => boolean;
  newBatch: () => string;
}

/**
 * «Probar dos»: two alternatives built at once, each in a worktree of its own, to be compared in the
 * race view. Not a race of `launch.ts` — there several agents do one thing; here each run has its
 * own goal, and one agent may well do both. Both tasks exist before either is sent, so a failed
 * create never leaves half a trial running. Nothing is merged.
 */
export async function launchTrial(projectId: string, runs: readonly TrialRun[], deps: TrialDeps): Promise<string> {
  const batch = deps.newBatch();
  const created: { id: string; goal: string }[] = [];
  for (const run of runs) {
    const task = await deps.createTask({ projectId, agent: run.agent, goal: run.goal, worktree: true, batch });
    created.push({ id: task.id, goal: run.goal });
  }
  for (const task of created) deps.sendTask(task.id, task.goal);
  return batch;
}
