/**
 * Calidad, read across a workspace: how each of its repositories stands, without opening them one
 * by one.
 *
 * This was half of an app of its own, «Inicio», which also listed who was waiting for the person
 * and what was running. Those two already had a place («Te necesitan» and the status bar's
 * activity), so the app opened onto little more than a list of repositories — and the person it
 * was built for asked what it was for (2026-12-05). What it knew that nothing else showed is here:
 * every repository's verdict and last pipeline side by side, and the checks that belong to none.
 *
 * Pure, so the order of the rows and what one says are tested without a window.
 */
import type { PipelineRun, Project } from "../../types/domain";
import type { QualityProjectOverview } from "../../types/quality";
import { verdictOf, type Verdict } from "./model";

/** One repository of the workspace, with what is known about it without asking anybody. */
export interface WorkspaceRepo {
  project: Project;
  /** The branch its checks were read against; empty when nothing ever ran on it. */
  branch: string;
  /** `null` when no check was ever kept for it: there is nothing to say, which is not «unverified». */
  verdict: Verdict | null;
  /** Findings that stand in the way on the commit in view: blockers and highs. */
  blocking: number;
  /** Its newest pipeline run, when the Pipelines tab has fetched any this session. */
  pipeline: PipelineRun | null;
  /** When it was last opened here (epoch ms), `0` for never. */
  openedAt: number;
}

/** Whether a repository's row is one to look at first. */
export function troubled(repo: WorkspaceRepo): boolean {
  return repo.verdict === "failed" || repo.verdict === "error" || repo.pipeline?.status === "failed";
}

/**
 * The workspace's repositories: the ones with something wrong first, then by how recently each
 * was opened, then in the sidebar's order.
 */
export function repos(
  projects: readonly Project[],
  quality: readonly QualityProjectOverview[],
  runsByProject: Readonly<Record<string, PipelineRun[] | undefined>>,
  opened: Readonly<Record<string, number>>,
): WorkspaceRepo[] {
  const byProject = new Map(quality.map((overview) => [overview.projectId, overview]));
  const rows = projects.map((project, index) => {
    const overview = byProject.get(project.id);
    const now = overview?.runs.filter((run) => !run.stale && !run.elsewhere) ?? [];
    const repo: WorkspaceRepo = {
      project,
      branch: overview?.branch ?? "",
      verdict: overview ? verdictOf(overview.runs) : null,
      blocking: now.reduce((sum, run) => sum + run.counts.blocker + run.counts.high, 0),
      pipeline: runsByProject[project.id]?.[0] ?? null,
      openedAt: opened[project.id] ?? 0,
    };
    return { repo, index };
  });
  return rows
    .sort((a, b) => Number(troubled(b.repo)) - Number(troubled(a.repo)) || b.repo.openedAt - a.repo.openedAt || a.index - b.index)
    .map(({ repo }) => repo);
}

/** What a loose check was about, without the reference's kind: `api_collection:Orders` → `Orders`. */
export function looseSubject(subject: string): string {
  const cut = subject.indexOf(":");
  return cut < 0 ? subject : subject.slice(cut + 1);
}
