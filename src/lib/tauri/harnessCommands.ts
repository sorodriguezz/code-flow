import { invoke } from "./invoke";

/**
 * «HDP» in CodeFlow (`src-tauri/src/harness`): a repository's quality profile approved by a
 * person, governed tasks with a token budget, a verdict from real checks bound to the files'
 * content, and the workspace as a system of repositories and contracts. Mirrors
 * `commands::harness_cmd`.
 */

export type HdpSource = "repository" | "workspace" | "default";

export interface HdpCheck {
  id: string;
  gate: string;
  command?: string | null;
  kind?: string | null;
  requiredFrom: string;
  provides: string[];
}

export interface HdpApproval {
  projectId: string;
  digest: string;
  approvedBy: string;
  approvedAt: string;
}

/** Mirrors `harness::profile::Status`. */
export interface HdpRepositoryStatus {
  projectId: string;
  repository: string;
  enabled: boolean;
  source: HdpSource;
  text: string;
  digest: string;
  error: string | null;
  approval: HdpApproval | null;
  approved: boolean;
  proposal: string | null;
  standaloneHdp: boolean;
  checks: HdpCheck[];
}

export interface HdpWorkspaceStatus {
  workspaceOn: boolean;
  repositories: HdpRepositoryStatus[];
}

export interface HdpTask {
  id: string;
  workspaceId: string;
  ref: string;
  objective: string;
  category: string;
  tier: number;
  scopeTier: number;
  risk: string;
  contract: unknown;
  budgetTokens: number;
  status: "open" | "verified" | "delivered" | "cancelled" | "blocked";
  origin: string;
  session: string;
  createdAt: string;
  updatedAt: string;
}

export interface HdpVerification {
  id: string;
  taskId: string;
  status: "passed" | "failed" | "error";
  candidates: Record<string, string>;
  report: HdpReport;
  createdAt: string;
}

export interface HdpFinding {
  policy: string;
  repository?: string;
  message: string;
  file?: string;
  line?: number;
  action?: string;
}

export interface HdpPolicyResult {
  policy: string;
  gate: string;
  repository?: string | null;
  status: "passed" | "failed" | "error" | "not-applicable";
  mandatory: boolean;
  findings: HdpFinding[];
  output?: string | null;
  metrics?: Record<string, number>;
}

export interface HdpReport {
  status: "passed" | "failed" | "error";
  results: HdpPolicyResult[];
}

export interface HdpTaskCard {
  task: HdpTask;
  budget: { budget: number; consumed: number; reserved: number; uncertain: number; available: number };
  evidence: { verification: HdpVerification | null; current: boolean; stale: string[] };
  summary: { verdict?: string } | null;
}

export interface HdpRelation {
  from: string;
  to: string;
  kind: string;
  source: string;
  contract?: string;
}

export interface HdpContract {
  id: string;
  provider: string;
  path: string;
  kind: string;
  consumers: string[];
  version: string;
}

export interface HdpSystem {
  graph: { repositories: string[]; relations: HdpRelation[]; contracts: HdpContract[]; gaps: string[] };
  order: string[];
  versions: Array<{ contract: string; versions: Array<[string, string, string]> }>;
}

export interface HdpChangeSet {
  id: string;
  ref: string;
  taskId: string;
  state: string;
  repos: Array<{ repository: string; state: string; digest: string; files: string[]; patch?: string | null; detail?: string | null }>;
  approvedBy: string | null;
  createdAt: string;
}

export interface HdpDependencyDecision {
  package: string;
  decision: "admitted" | "rejected" | "blocked";
  reasons: string[];
  registry: string;
  security: string;
  license?: string;
  recommended?: string;
  next: string;
}

export const hdpStatus = (workspaceId: string) => invoke<HdpWorkspaceStatus>("harness_status", { workspaceId });

/** `projectId` null: the workspace's switch. A repository's `state` is `on`, `off` or `inherit`. */
export const hdpSetEnabled = (workspaceId: string, projectId: string | null, state: "on" | "off" | "inherit") =>
  invoke<void>("harness_set_enabled", { workspaceId, projectId, state });

export const hdpWriteProfile = (projectId: string) => invoke<string>("harness_write_profile", { projectId });
export const hdpApproveProfile = (projectId: string, digest: string) => invoke<void>("harness_approve_profile", { projectId, digest });
export const hdpRevokeProfile = (projectId: string) => invoke<void>("harness_revoke_profile", { projectId });

export const hdpTasks = (workspaceId: string, session?: string) => invoke<HdpTaskCard[]>("harness_tasks", { workspaceId, session: session ?? null });
export const hdpVerifications = (taskId: string) => invoke<HdpVerification[]>("harness_verifications", { taskId });
export const hdpVerify = (taskId: string) => invoke<HdpTaskCard>("harness_run_checks", { taskId });
export const hdpRaiseBudget = (taskId: string, tokens: number) => invoke<void>("harness_raise_budget", { taskId, tokens });
export const hdpReleaseUncertain = (taskId: string) => invoke<number>("harness_release_uncertain", { taskId });
export const hdpSetTaskStatus = (taskId: string, status: "cancelled" | "open") => invoke<void>("harness_set_task_status", { taskId, status });
export const hdpUnverified = (workspaceId: string, conversationId: string) =>
  invoke<HdpTask | null>("harness_unverified", { workspaceId, conversationId });
export const hdpOpenFromSpec = (workspaceId: string, path: string) => invoke<HdpTask>("harness_open_from_spec", { workspaceId, path, profile: null });

export const hdpSystem = (workspaceId: string) => invoke<HdpSystem>("harness_system", { workspaceId });
export const hdpChangeSets = (workspaceId: string) => invoke<HdpChangeSet[]>("harness_changesets", { workspaceId });
export const hdpChangeSetStep = (
  workspaceId: string,
  step: "prepare" | "verify" | "approve" | "deliver" | "reconcile" | "abandon",
  ids: { taskId?: string; setId?: string; folder?: string },
) => invoke<HdpChangeSet | null>("harness_changeset_step", { workspaceId, step, taskId: ids.taskId ?? null, setId: ids.setId ?? null, folder: ids.folder ?? null });

export const hdpDependencyCheck = (pkg: string) => invoke<HdpDependencyDecision>("harness_dependency_check", { package: pkg });
