/** «De la historia a la prueba» — mirrors `src-tauri/src/story_tests`. */

export const CASE_KINDS = ["unit", "integration", "e2e", "manual"] as const;
export type CaseKind = (typeof CASE_KINDS)[number];

export type CaseStatus = "proposed" | "accepted";
export type CaseResult = "" | "passed" | "failed" | "error";

/** How a case finds its criterion in the list as it is now. */
export type CaseTie = "exact" | "drifted" | "orphan";
/** How a case's last result stands against the commit its repository is on. */
export type CaseStanding = "none" | "current" | "stale";
export type CriterionState = "uncovered" | "unproven" | "passing" | "failing";

export type RunnerKind = "playwright" | "vitest" | "jest";

export interface StoryTestCase {
  id: string;
  storyId: string;
  seq: number;
  /** The criterion it was written for: its place then (0-based) and its text then. */
  criterionIndex: number;
  criterionText: string;
  title: string;
  steps: string;
  kind: CaseKind;
  status: CaseStatus;
  origin: "ai" | "person";
  projectId: string;
  /** The test file, relative to its repository; empty until it is written and found. */
  testPath: string;
  writeRequestedAt: string;
  result: CaseResult;
  resultBy: "" | "runner" | "person";
  resultNote: string;
  resultOutput: string;
  resultCommand: string;
  resultBranch: string;
  resultSha: string;
  /** The working copy had uncommitted changes when it ran. */
  resultDirty: boolean;
  resultAt: string;
  resultRunId: string;
  defectUid: string;
  defectKey: string;
  defectUrl: string;
  defectAt: string;
  createdAt: string;
  updatedAt: string;
  tie: CaseTie;
  /** The criterion it belongs to now (0-based), or null when that criterion is gone. */
  criterion: number | null;
  standing: CaseStanding;
}

export interface CriterionCoverage {
  index: number;
  text: string;
  state: CriterionState;
  /** Accepted cases tied to it. */
  cases: number;
  /** Proposals nobody decided on yet. */
  proposed: number;
  /** One of its cases was written for a text it no longer has. */
  drifted: boolean;
}

export interface CoverageSummary {
  criteria: number;
  passing: number;
  failing: number;
  unproven: number;
  uncovered: number;
  cases: number;
  proposed: number;
  orphans: number;
}

export interface TestRunner {
  kind: RunnerKind;
  /** The folder of the package that has it, relative to the repository; empty for its root. */
  cwd: string;
  exec: string;
}

/** One repository of the story's set: where it stands and how it tests. */
export interface RepoTests {
  projectId: string;
  name: string;
  branch: string;
  sha: string;
  runners: TestRunner[];
  /** What it tests with instead, when it has none of the runners CodeFlow can run. */
  other: string[];
  /** The kinds of case it can run. */
  runs: CaseKind[];
}

export interface StoryCases {
  storyId: string;
  cases: StoryTestCase[];
  criteria: CriterionCoverage[];
  summary: CoverageSummary;
  repos: RepoTests[];
  /** Ids of the cases whose recorded test file is no longer on disk. */
  missingFiles: string[];
  running: boolean;
}

export interface StoryCoverage {
  storyId: string;
  summary: CoverageSummary;
}
