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
  /** Architecture rules the repository has, and whether a person approved them as they are. */
  architectureRules: number;
  architectureApproved: boolean;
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

/** Mirrors `standards::verifiers::RuleVerdict`. */
export interface HdpRuleVerdict {
  rule: string;
  severity: "MUST" | "MUST_NOT" | "SHOULD" | "SHOULD_NOT" | "MAY";
  statement: string;
  state: "verified-passed" | "verified-failed" | "partial" | "not-automatable" | "not-checked" | "not-applicable" | "valid-exception" | "stale";
  findings: { verifier: string; kind: string; change: "new" | "worsened" | "preexisting" | "fixed"; file?: string; line?: number; excerpt: string; note: string }[];
  ran: string[];
  notRun: string[];
  note: string;
}

/** Mirrors `harness::evidence::TurnCheck`. */
export interface HdpTurnCheck {
  repository: string;
  checks: "passed" | "failed" | "error" | "none";
  failures: string;
  layout: { file: string; message: string }[];
  at: string;
  rules?: { verdicts: HdpRuleVerdict[]; limitations: string[]; at: string };
}

export const hdpTurnCheck = (conversationId: string) => invoke<HdpTurnCheck | null>("harness_turn_check", { conversationId });
export const hdpDismissTurnCheck = (conversationId: string) => invoke<void>("harness_dismiss_turn_check", { conversationId });

/** Mirrors `standards::active::TurnCoverage`: how the normative profile reached the last turn. */
export interface HdpTurnCoverage {
  project: string;
  revision: number;
  contentHash: string;
  kind: "full" | "delta" | "held" | "rebuild";
  coverage: { state: "complete" } | { state: "incomplete"; missing: string[] };
  tier: "full" | "compact" | "partial";
  mandatory: number;
  conditional: number;
  recommended: number;
  chars: number;
  writesHeld: boolean;
  /** How the hold was enforced: the CLI's own read-only mode, or no repository at all. */
  hold: "engine" | "text-only" | null;
  /** Files a held turn changed anyway. */
  breached: string[];
  /** The turn wrote under an incompleteness the person accepted. */
  acceptedIncomplete: boolean;
  compacted: boolean;
  confirmed: boolean;
  at: string;
}

export const hdpProfileStatus = (conversationId: string) => invoke<HdpTurnCoverage | null>("harness_profile_status", { conversationId });
/** Records the person's decision; accepting returns the obligations it covers. */
export const hdpAcceptIncomplete = (conversationId: string, accepted: boolean) => invoke<string[]>("harness_accept_incomplete", { conversationId, accepted });
export const hdpGetStrict = (projectId: string) => invoke<boolean>("harness_get_strict", { projectId });
export const hdpSetStrict = (projectId: string, strict: boolean) => invoke<void>("harness_set_strict", { projectId, strict });

/** Mirrors `standards::capabilities::ProviderCapabilities`. */
export interface HdpProviderCapabilities {
  provider: string;
  capabilities: { id: string; evidence: "code-inspection" | "simulated" | "real-cli" | "installed-app" | "unsupported" | "unchecked"; note: string }[];
}

export const hdpCapabilities = () => invoke<HdpProviderCapabilities[]>("harness_capabilities");

/** Mirrors `standards::exceptions::Exception`. */
export interface HdpException {
  id: string;
  projectId: string;
  ruleId: string;
  scope: string;
  reason: string;
  approvedBy: string;
  createdAt: string;
}

/** Mirrors `standards::exceptions::Listed`: an expired exception is still listed, and no longer applies. */
export interface HdpListedException extends HdpException {
  expiresAt: string | null;
  expired: boolean;
}

export const hdpListExceptions = (projectId: string) => invoke<HdpListedException[]>("harness_list_exceptions", { projectId });
/** `expiresAt`: `YYYY-MM-DD` (through the end of that day, UTC) or RFC 3339; `null` until revoked. */
export const hdpApproveException = (projectId: string, ruleId: string, scope: string, reason: string, expiresAt: string | null = null) =>
  invoke<HdpException>("harness_approve_exception", { projectId, ruleId, scope, reason, expiresAt });
export const hdpRevokeException = (projectId: string, exceptionId: string) => invoke<void>("harness_revoke_exception", { projectId, exceptionId });

/** Mirrors `harness::evidence::summarize`. */
export interface HdpChecksSummary {
  verdict: "PASSED" | "FAILED" | "ERROR";
  checks: { passed: number; failed: { check: string; status: string; mandatory: boolean }[]; notApplicable: number };
  findings: { check: string; message: string; file?: string; actual?: string; action?: string }[];
  next: string;
}

export const hdpRunChecks = (projectId: string) => invoke<HdpChecksSummary>("harness_run_checks", { projectId });

/** Mirrors `standards::architecture::Rule`. Which of `from`, `to`, `among` and `layers` a rule uses is its kind's. */
export type ArchRuleKind = "forbid" | "only" | "acyclic" | "layers";

export interface ArchRule {
  name: string;
  kind: ArchRuleKind;
  from: string[];
  to: string[];
  among: string[];
  /** Top first. */
  layers: string[][];
  reason: string;
  severity: "blocking" | "advisory";
}

export interface ArchRuleSet {
  /** A name for one or more globs, so a rule reads «orders» and not a path. */
  modules: Record<string, string[]>;
  rules: ArchRule[];
}

/** Mirrors `harness::architecture::Status`. */
export interface ArchRulesStatus {
  projectId: string;
  text: string;
  digest: string;
  location: "codeflow" | "repository";
  path: string;
  error: string | null;
  rules: ArchRuleSet;
  approved: boolean;
  approvedBy: string;
  approvedAt: string;
  /** A person approved rules here and the file is gone or different. */
  changed: boolean;
}

export interface ArchViolation {
  rule: string;
  kind: ArchRuleKind;
  severity: "blocking" | "advisory";
  file: string;
  line: number | null;
  imported: string;
  spec: string;
  message: string;
  detail: string;
  reason: string;
}

/** Mirrors `standards::architecture::Outcome`. */
export interface ArchOutcome {
  violations: ArchViolation[];
  more: number;
  files: number;
  imports: number;
  /** Files per language whose imports the code map resolves. */
  languages: Record<string, number>;
  /** Files of languages whose imports it does not read: no rule says anything about them. */
  unread: number;
  millis: number;
}

/** Mirrors `standards::architecture::Proposal`. Its rules come without a reason. */
export interface ArchProposal {
  base: string;
  modules: Record<string, string[]>;
  /** `[importer, imported, files]`, the most used first. */
  uses: [string, string, number][];
  cycles: string[][];
  rules: ArchRule[];
}

export const hdpArchRules = (projectId: string) => invoke<ArchRulesStatus>("harness_get_architecture", { projectId });
/** «Probar»: `rules` are the ones being edited; without them, the saved ones. Saves nothing. */
export const hdpCheckArchRules = (projectId: string, rules: ArchRuleSet | null) => invoke<ArchOutcome>("harness_check_architecture", { projectId, rules });
export const hdpProposeArchRules = (projectId: string) => invoke<ArchProposal>("harness_propose_architecture", { projectId });
/** Saves and approves the rules as written. `place` moves them into the repository or out of it. */
export const hdpSaveArchRules = (projectId: string, rules: ArchRuleSet, place: "repository" | "codeflow" | null) =>
  invoke<ArchRulesStatus>("harness_save_architecture", { projectId, rules, place });
export const hdpApproveArchRules = (projectId: string, digest: string) => invoke<void>("harness_approve_architecture", { projectId, digest });
