import { invoke } from "./invoke";
import type { QualityApiCase, QualityFinding, QualityOverview, QualityRun, QualitySource, QualityWorkspace } from "../../types/quality";

/** «Estado del commit» — mirrors `commands::quality_cmd`. */

/** The last run of each source on a repository, read against `branch` (or the one checked out). */
export const qualityLatest = (projectId: string, branch: string | null = null) => invoke<QualityOverview>("quality_list_latest", { projectId, branch });
/** «Estado del commit» across a workspace: its repositories, and the checks that belong to none. */
export const qualityWorkspace = (workspaceId: string) => invoke<QualityWorkspace>("quality_list_workspace", { workspaceId });
/** What one run found, worst first. */
export const qualityFindings = (runId: string, projectId: string | null, workspaceId: string | null = null) =>
  invoke<QualityFinding[]>("quality_list_findings", { runId, projectId, workspaceId });
/** A source's runs on a repository, newest first. */
export const qualityHistory = (projectId: string, source: QualitySource, limit: number | null = null) =>
  invoke<QualityRun[]>("quality_list_history", { projectId, source, limit });
/** Keeps a collection run of the API client. */
export const qualityRecordApiRun = (workspaceId: string, projectId: string | null, collection: string, cases: QualityApiCase[]) =>
  invoke<QualityRun | null>("quality_record_api_run", { workspaceId, projectId, collection, cases });
