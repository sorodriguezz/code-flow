import { invoke } from "./invoke";

/**
 * «HDP» in CodeFlow: the engineering standards an agent codes by (`src-tauri/src/standards`) and
 * the repository's checks a person approved (`src-tauri/src/harness`). Mirrors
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
  /** Where the profile is read from (or will be written to): CodeFlow's own data, or the repository's `.harness/quality.yaml`. */
  location: "codeflow" | "repository";
  standaloneHdp: boolean;
  checks: HdpCheck[];
}

export interface HdpWorkspaceStatus {
  workspaceOn: boolean;
  repositories: HdpRepositoryStatus[];
}

export const hdpStatus = (workspaceId: string) => invoke<HdpWorkspaceStatus>("harness_status", { workspaceId });

/** `projectId` null: the workspace's switch. A repository's state is `on`, `off` or `inherit`. */
export const hdpSetEnabled = (workspaceId: string, projectId: string | null, state: "on" | "off" | "inherit") =>
  invoke<void>("harness_set_enabled", { workspaceId, projectId, state });

export const hdpWriteProfile = (projectId: string) => invoke<string>("harness_write_profile", { projectId });
export const hdpApproveProfile = (projectId: string, digest: string) => invoke<void>("harness_approve_profile", { projectId, digest });
export const hdpRevokeProfile = (projectId: string) => invoke<void>("harness_revoke_profile", { projectId });

/** Mirrors `standards::Standard`. */
export interface Standard {
  id: string;
  title: string;
  description: string;
  applies: string[];
  files: string[];
  /** `hdp`, `codeflow` or `custom`. */
  origin: string;
  /** The whole file, front matter included, as a person edits it. */
  text: string;
  body: string;
  builtin: boolean;
  edited: boolean;
}

export interface RepoStandard {
  id: string;
  title: string;
  description: string;
  origin: string;
  on: boolean;
}

export interface RepoStandards {
  stack: string[];
  standards: RepoStandard[];
  repoSkills: { id: string; description: string; path: string }[];
  ruleFiles: string[];
  /** The layout as an agent is told it. */
  structure: string;
}

export const hdpRepoStandards = (projectId: string) => invoke<RepoStandards>("harness_get_repo_standards", { projectId });
export const hdpSetRepoStandard = (projectId: string, id: string, on: boolean) => invoke<void>("harness_set_repo_standard", { projectId, id, on });
export const hdpStandards = () => invoke<Standard[]>("harness_list_standards");
export const hdpSaveStandard = (text: string, replacing: string | null) => invoke<Standard>("harness_save_standard", { text, replacing });
export const hdpResetStandard = (id: string) => invoke<void>("harness_reset_standard", { id });
export const hdpStandardTemplate = () => invoke<string>("harness_get_standard_template");

/** Mirrors `harness::evidence::TurnCheck`. */
export interface HdpTurnCheck {
  repository: string;
  checks: "passed" | "failed" | "error" | "none";
  failures: string;
  layout: { file: string; message: string }[];
  at: string;
}

export const hdpTurnCheck = (conversationId: string) => invoke<HdpTurnCheck | null>("harness_turn_check", { conversationId });
export const hdpDismissTurnCheck = (conversationId: string) => invoke<void>("harness_dismiss_turn_check", { conversationId });

/** Mirrors `harness::evidence::summarize`. */
export interface HdpChecksSummary {
  verdict: "PASSED" | "FAILED" | "ERROR";
  checks: { passed: number; failed: { check: string; status: string; mandatory: boolean }[]; notApplicable: number };
  findings: { check: string; message: string; file?: string; actual?: string; action?: string }[];
  next: string;
}

export const hdpRunChecks = (projectId: string) => invoke<HdpChecksSummary>("harness_run_checks", { projectId });
