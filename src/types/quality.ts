/** «Estado del commit» — mirrors `src-tauri/src/quality`. */

/** The one scale every source is read into, worst first. */
export const QUALITY_SEVERITIES = ["blocker", "high", "medium", "low", "info"] as const;
export type QualitySeverity = (typeof QUALITY_SEVERITIES)[number];

export type QualityStatus = "passed" | "failed" | "error";

/** What did the checking, in the order the view lists them (`quality::model::source::ALL`). */
export const QUALITY_SOURCES = ["hdp", "reviewer", "tests", "manual_tests", "api_tests", "deps", "secrets", "docs", "images", "pr_review", "agents", "design", "design_diff", "contract"] as const;
export type QualitySource = (typeof QUALITY_SOURCES)[number];

export interface QualityCounts {
  blocker: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

export interface QualityFinding {
  severity: QualitySeverity;
  /** The source's own name for what was broken, or empty. */
  rule: string;
  title: string;
  /** A file of the repository, a package, a screen; empty when it is about the whole. */
  path: string;
  line: number | null;
  detail: string;
  fix: string;
}

export interface QualityRun {
  id: string;
  workspaceId: string;
  projectId: string;
  source: QualitySource;
  /** What it was about, as a reference (`pr:p1:42`), or empty. */
  subject: string;
  branch: string;
  sha: string;
  status: QualityStatus;
  counts: QualityCounts;
  summary: string;
  createdAt: string;
}

/** A kept run, read against the commit in view. */
export interface QualityRunView extends QualityRun {
  /** Ran on this branch, on a commit that is no longer its tip. */
  stale: boolean;
  /** Never ran on this branch: its last run on another one. */
  elsewhere: boolean;
}

export interface QualityOverview {
  branch: string;
  sha: string;
  runs: QualityRunView[];
}

/** One repository of a workspace, with what was verified on the branch it is on. */
export interface QualityProjectOverview extends QualityOverview {
  projectId: string;
}

/** «Estado del commit» across a workspace: the repositories something ran on, and the checks that belong to none. */
export interface QualityWorkspace {
  projects: QualityProjectOverview[];
  loose: QualityRun[];
}

/** One request of an API client run, as `quality_record_api_run` takes it. */
export interface QualityApiCase {
  request: string;
  method?: string;
  status?: number | null;
  error?: string;
  tests?: { name: string; passed: boolean; error?: string }[];
}
