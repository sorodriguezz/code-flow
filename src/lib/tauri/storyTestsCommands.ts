import { invoke } from "@tauri-apps/api/core";
import type { CaseKind, StoryCases, StoryCoverage } from "../../types/storyTests";

/** A story's test cases with its coverage and how its repositories test. */
export const storyCasesList = (storyId: string) => invoke<StoryCases>("story_cases_list", { storyId });

/** The coverage of every story of a set, in numbers. */
export const storyCasesOverview = (batchId: string) => invoke<StoryCoverage[]>("story_cases_overview", { batchId });

/** «Generar casos»: an engine proposes cases per criterion; they wait for a person. */
export const storyCasesGenerate = (storyId: string, runId: string) =>
  invoke<StoryCases>("story_cases_generate", { storyId, runId, agentProvider: null, agentModel: null });

/** Accepts or discards proposals. */
export const storyCasesDecide = (storyId: string, caseIds: string[], accept: boolean) => invoke<StoryCases>("story_cases_decide", { storyId, caseIds, accept });

/** Writes a case by hand (`caseId` null) or rewrites one. */
export const storyCasesSave = (storyId: string, caseId: string | null, edit: { criterionIndex: number; title: string; steps: string; kind: CaseKind }) =>
  invoke<StoryCases>("story_cases_save", { storyId, caseId, ...edit });

export const storyCasesDelete = (storyId: string, caseId: string) => invoke<StoryCases>("story_cases_delete", { storyId, caseId });

/** Notes that cases were handed to a repository's chat to be written as tests. */
export const storyCasesRequestWrite = (storyId: string, caseIds: string[], projectId: string) => invoke<StoryCases>("story_cases_request_write", { storyId, caseIds, projectId });

/** Records a case's test file by hand; an empty path takes it away. */
export const storyCasesSetFile = (storyId: string, caseId: string, projectId: string, testPath: string) => invoke<StoryCases>("story_cases_set_file", { storyId, caseId, projectId, testPath });

/** Finds the test files a chat wrote for the story's cases and records them. */
export const storyCasesLocate = (storyId: string) => invoke<StoryCases>("story_cases_locate", { storyId });

/** Runs the tests of the cases named — or of every accepted case with a test — and keeps the evidence. */
export const storyCasesRun = (storyId: string, caseIds: string[]) => invoke<StoryCases>("story_cases_run", { storyId, caseIds });

export const storyCasesStop = (storyId: string) => invoke<void>("story_cases_stop", { storyId });

/** Marks a case passed or failed by hand, with a note: evidence recorded as a person's. */
export const storyCasesMark = (storyId: string, caseId: string, passed: boolean, note: string) => invoke<StoryCases>("story_cases_mark", { storyId, caseId, passed, note });

/** Creates the defect on the set's board and links it to the story and the commit. */
export const storyCasesReportDefect = (storyId: string, caseId: string, title: string, body: string, workItemType: string | null) =>
  invoke<StoryCases>("story_cases_report_defect", { storyId, caseId, title, body, workItemType });
