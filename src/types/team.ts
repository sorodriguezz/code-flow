/**
 * «Equipo» — mirrors of `src-tauri/src/team/mod.rs`. See `.claude/plans/agent-team.md`.
 */

import type { AgentTask } from "./domain";

export type TeamCheckKind = "unit" | "integration" | "e2e" | "lint" | "other";

export interface TeamCheck {
  /** A project id, or `"*"` for every repository of the run. */
  repo: string;
  command: string;
  /** `agent`: only told to the members, who run it themselves; the app does not. */
  when: "item" | "final" | "agent";
  /** What the members are told it is. Missing on checks saved before kinds existed: `other`. */
  kind?: TeamCheckKind;
  /** The user's own name for it; empty reads as the kind's. */
  label?: string;
  /** Members add or update tests of this kind for what they change. */
  write?: boolean;
}

export interface TeamReviewPolicy {
  enabled: boolean;
  reviewer: string;
  /** Members whose work is reviewed; empty is every member that edits. */
  of: string[];
  exigence: "correct" | "polished";
  laps: number;
}

export interface TeamPolicy {
  approve_plan: boolean;
  approve_code: "never" | "first" | "each";
  approve_merge: boolean;
  questions: "allow" | "plan" | "never";
  commit: "item" | "squash" | "none";
  commit_style: "conventional" | "free";
  /** `pr`: the run publishes its branch and opens a pull request into the target. */
  integrate: "merge" | "branch" | "pr";
  /** With `integrate: "pr"`, the pull request opens as a draft. */
  pr_draft: boolean;
  push: boolean;
  /** A member id, `author` or `user`. */
  conflicts: string;
  checks: TeamCheck[];
  auto_checks?: boolean;
  impact_approval?: boolean;
  impact_paths?: string[];
  review: TeamReviewPolicy;
  max_parallel: number;
  max_attempts: number;
  max_dispatches: number;
  lead_rounds: number;
  lead_final_check: boolean;
  cleanup: boolean;
  /** Who may message whom: `open` (anyone), `tree` (manager and reports), `tree_siblings` (also siblings). */
  comms: "open" | "tree" | "tree_siblings";
  /** Notes one item may post; `0` no limit. */
  max_notes_per_item: number;
  /** A member's question for you climbs its chain of command first; only the lead asks you. */
  escalate_questions: boolean;
  sub_lead_rounds: number;
  /** Budgets for the run; `0` no limit. */
  budget_usd: number;
  budget_tokens: number;
  /** Agent-minutes: the sum of the items' running time. */
  budget_minutes: number;
  budget_warn_pct: number;
  ping_pong_laps: number;
  /** The most of an engine plan's window (Claude, Codex, Gemini, opencode) one run may use, in points; `0` no limit. */
  max_session_pct: number;
  /** Agent-minutes for members on engines with no published quota (Grok, Cline…); `0` no limit. */
  unmetered_minutes: number;
  /** Let the decision layer settle finite choices before paying a planner turn. */
  decider: boolean;
  /** «Una pasada por agente»: one planning round, one attempt, no review laps or last look. */
  single_pass: boolean;
  /** A test that already failed the same way before the change: `ignore` lets the task through
   *  with it noted, `fix` makes the member fix it too. */
  baseline_failures?: "ignore" | "fix";
  /** Wall-clock minutes one turn may run before it is stopped; `0` is no limit. */
  turn_minutes: number;
  /** What «done» asks for beyond the member saying so: `off`, `warn` (flagged) or `block` (the
   *  task goes back to the member). */
  dod?: TeamDod;
  /** Where the app runs the checks: `off` (this computer) or `checks` (each in a container, on a
   *  copy of the tree). */
  sandbox?: TeamSandbox;
  /** The image the checks run in; empty picks one from what the repository is. */
  sandbox_image?: string;
  /** What a run does about a member whose provider cannot be held to what the team needs of it. */
  guarantees?: TeamDod;
  /** What a member's turn may do without asking: `restricted` (destructive commands and app
   *  actions wait for your yes, as the chat's «Restringido») or `full` (the chat's «Completo»:
   *  nothing is asked). Only set here, in the team's editor. */
  permissions?: TeamPermissions;
}

export type TeamPermissions = "restricted" | "full";

export type TeamDod = "off" | "warn" | "block";
export type TeamSandbox = "off" | "checks";

export interface TeamMember {
  id: string;
  agent_id: string;
  name: string;
  role: string;
  edits: boolean;
  max_parallel: number;
  run_in: "headless" | "terminal";
  repos: string[];
  escalate_to: string;
  /** The member it answers to; `""` is the lead. */
  reports_to: string;
  /** A sub-lead: plans and delegates inside its branch. */
  leads: boolean;
  /** A leader that also takes work itself. */
  hands_on: boolean;
  /** Members it may message whatever `comms` says. */
  talks_to: string[];
  /** Same-provider models a retry climbs, cheapest first. */
  model_ladder: string[];
  /** The advisor: never assigned work, called at three moments. */
  advisor: boolean;
  icon: string;
  color: string;
}

export interface TeamPlanStep {
  key: string;
  member: string;
  /** `"*"` every repository, `""` the first, else a project id. */
  repo: string;
  kind: "work" | "investigate";
  title: string;
  instruction: string;
  depends_on: string[];
}

export interface Team {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  /** Member id, or `""` for a fixed plan. */
  lead: string;
  policy: TeamPolicy;
  plan: TeamPlanStep[];
  members: TeamMember[];
  created_at: string;
  updated_at: string;
}

export interface TeamMemberSnap extends TeamMember {
  provider: string;
  model: string;
  effort: string;
  prompt: string;
  account_id?: string | null;
}

export interface TeamChat {
  id: string;
  workspaceId: string;
  projectId: string;
  projectName: string;
  teamId: string;
  teamName: string;
  teamUpdatedAt: string;
  leadId: string;
  taskId: string;
  members: TeamMemberSnap[];
  policy: TeamPolicy;
  status: "idle" | "running" | "cancelling" | "error";
  activeMemberId: string;
  activeRunId: string;
  error: string;
  revision: number;
  createdAt: string;
  /** The repository each member works in, by member id. `projectId` above is the lead's; chats
   *  from before team chats belonged to the workspace have none, and everyone works there. */
  memberRepos?: Record<string, { id: string; name: string }>;
}

export interface TeamChatMessage {
  id: string;
  role: "user" | "assistant";
  memberId: string;
  memberName: string;
  content: string;
  provider: string;
  model: string;
  traceId: string | null;
  responseTimeMs: number;
  createdAt: string;
  suggestRun?: boolean;
}

export interface TeamChatState {
  chat: TeamChat;
  task: AgentTask;
  messages: TeamChatMessage[];
}

export const TEAM_CHAT_BATCH_PREFIX = "team-chat:";
export function teamChatIdOf(task: { batch_id?: string }): string | null {
  const batch = task.batch_id ?? "";
  if (!batch.startsWith(TEAM_CHAT_BATCH_PREFIX)) return null;
  return batch.slice(TEAM_CHAT_BATCH_PREFIX.length).split(":")[0] || null;
}

export type TeamRunStatus = "running" | "gated" | "paused" | "done" | "failed" | "aborted";

export interface TeamRun {
  id: string;
  workspace_id: string;
  team_id: string;
  team_name: string;
  title: string;
  goal: string;
  status: TeamRunStatus;
  /** `plan`, `item:<id>`, `merge`, `review:<id>`, `stuck:<id>`. */
  gate: string;
  gate_note: string;
  lead: string;
  lead_rounds_used: number;
  lead_done: boolean;
  dispatches: number;
  last_reason: string;
  agent_project_id: string;
  pinned: boolean;
  created_at: string;
  updated_at: string;
  policy: TeamPolicy;
  members: TeamMemberSnap[];
}

export interface TeamRunRepo {
  run_id: string;
  project_id: string;
  name: string;
  local_path: string;
  target_branch: string;
  integration_branch: string;
  integration_path: string;
  status: "ready" | "landing" | "merged" | "left" | "pr" | "failed";
  /** The pull request the run opened for this repository. */
  pr_url: string;
  last_error: string;
  position: number;
}

export type TeamItemKind = "plan" | "final" | "answer" | "work" | "investigate" | "review" | "integrate" | "delegate" | "advise" | "amend";
export type TeamItemStatus = "pending" | "gated" | "running" | "waiting" | "done" | "error" | "cancelled" | "skipped" | "delegated";

export interface TeamItem {
  id: string;
  run_id: string;
  key: string;
  member_id: string;
  member_name: string;
  project_id: string;
  kind: TeamItemKind;
  title: string;
  instruction: string;
  depends_on: string[];
  status: TeamItemStatus;
  approved: boolean;
  task_id: string;
  worktree_path: string;
  branch: string;
  commit_sha: string;
  merged: boolean;
  output_text: string;
  attempts: number;
  last_error: string;
  feedback: string;
  round: number;
  lap: number;
  ref_item: string;
  run_in: "headless" | "terminal";
  terminal_session: string;
  created_at: string;
  updated_at: string;
  started_at: string;
  finished_at: string;
  /** The delegate item whose sub-lead planned this one. */
  parent: string;
  /** The model this attempt runs on when it is not the member's own. */
  model: string;
  intelligence?: {
    paths: string[];
    criteria: string[];
    evidence: TeamEvidence[];
    recovery: { kind: "quota" | "auth_required" | "cli_missing" | "cli_busy" | "overloaded" | "other"; provider: string; model: string; resume_at: number | null } | null;
    substitute: string | null;
    amendment?: {
      summary: string;
      cancel: string[];
      items: { key: string; title: string; member_id: string; project_id: string; replaces: string; criteria: string[] }[];
    } | null;
    contract_specs?: { name: string; path: string }[];
    published_contracts?: { name: string; path: string; version: string; text: string }[];
    used_contracts?: Record<string, string>;
    impact?: { files: string[]; diff: string; version: string; reasons?: string[] } | null;
    approved_tests?: string;
    /** Where a `running` item really is: `queued` for a slot, `running`, or `verifying` its checks. */
    phase?: "" | "queued" | "running" | "verifying";
    /** Keys the plan made it depend on that no task has: it does not start until that is decided. */
    missing_deps?: string[];
    /** How a closed sub-lead's branch ended. */
    outcome?: "" | "completed" | "partial" | "failed" | "cancelled";
    /** What a work turn that changed no file said about it; `undeclared` when it said nothing. */
    no_change?: "" | "already_satisfied" | "no_changes_required" | "unable" | "undeclared";
    infra_failures?: number;
    /** Why its checks could not run isolated; the item waits for the user while this is set. */
    sandbox_hold?: string;
  };
}

/** One piece of evidence on an item: the member's own report of a criterion (`agent`), or a
 *  command the app ran itself and read the exit of (`check`). */
export interface TeamEvidence {
  label: string;
  result: "passed" | "failed" | "regression" | "preexisting" | "reported" | "unverified" | (string & {});
  detail: string;
  source?: "agent" | "check" | "";
  /** The commit a check's result is about. */
  sha?: string;
  /** The image a check ran in when it ran isolated; empty when it ran on this computer. */
  sandbox?: string;
}

/** The «provider» of a recovery that waits on the app itself (a folder it could not prepare). */
export const INFRA_PROVIDER = "codeflow:infra";

export type TeamMessageKind =
  | "plan"
  | "decision"
  | "handoff"
  | "question"
  | "answer"
  | "note"
  | "finding"
  | "status"
  | "merge"
  | "advice"
  | "error";

export interface TeamMessage {
  id: string;
  run_id: string;
  item_id: string;
  /** A member id, `user`, `system`. */
  from_id: string;
  from_name: string;
  /** A member id, `lead`, `user`, `all`. */
  to_id: string;
  to_name: string;
  kind: TeamMessageKind;
  body: string;
  options: string[];
  answer: string;
  answered_at: string;
  delivered: boolean;
  created_at: string;
}

export interface TeamRunState {
  run: TeamRun;
  repos: TeamRunRepo[];
  items: TeamItem[];
  messages: TeamMessage[];
  memories?: TeamMemory[];
}

export interface TeamMemory {
  message_id: string;
  run_id: string;
  project_id: string;
  body: string;
}

export interface TeamRecommendation {
  project_id: string;
  role: string;
  kind: TeamItemKind;
  route: { provider: string; model: string; effort: string };
  completed: number;
  attempted: number;
  first_pass: number;
  quota_blocks: number;
  median_seconds: number;
  run_ids: string[];
}

export interface TeamPrDraft {
  title: string;
  body: string;
  source: string;
  target: string;
}

export interface TeamDispatch {
  item: TeamItem;
  task: AgentTask | null;
  message: string;
  cwd: string;
  runIn: "headless" | "terminal";
  provider: string;
  model: string;
  effort: string;
  title: string;
}

/** Prefix of `agent_tasks.batch_id` for a team item's task. */
export const TEAM_TASK_BATCH_PREFIX = "team:";

export function isTeamTask(task: { batch_id?: string }): boolean {
  return (task.batch_id ?? "").startsWith(TEAM_TASK_BATCH_PREFIX);
}

/** The policy defaults, the same as `team::Policy::default`. */
export function defaultPolicy(): TeamPolicy {
  return {
    approve_plan: true,
    approve_code: "never",
    approve_merge: true,
    questions: "allow",
    commit: "item",
    commit_style: "conventional",
    integrate: "merge",
    pr_draft: true,
    push: false,
    conflicts: "author",
    checks: [],
    // On for new teams: a team nobody set up still tells its members the repository's tests.
    auto_checks: true,
    impact_approval: false,
    impact_paths: [],
    review: { enabled: false, reviewer: "", of: [], exigence: "correct", laps: 3 },
    max_parallel: 3,
    max_attempts: 3,
    max_dispatches: 24,
    lead_rounds: 3,
    lead_final_check: true,
    cleanup: true,
    comms: "open",
    max_notes_per_item: 4,
    escalate_questions: false,
    sub_lead_rounds: 2,
    budget_usd: 0,
    budget_tokens: 0,
    budget_minutes: 0,
    budget_warn_pct: 80,
    ping_pong_laps: 3,
    max_session_pct: 30,
    unmetered_minutes: 60,
    decider: true,
    baseline_failures: "ignore",
    single_pass: true,
    turn_minutes: 30,
    dod: "warn",
    sandbox: "off",
    sandbox_image: "",
    guarantees: "warn",
    permissions: "restricted",
  };
}

export type PolicyPreset = "autonomous" | "supervised" | "stepwise";

/** The three starting points. Each one is only the approval fields; everything else is kept. */
export function applyPreset(policy: TeamPolicy, preset: PolicyPreset): TeamPolicy {
  switch (preset) {
    case "autonomous":
      return { ...policy, approve_plan: false, approve_code: "never", approve_merge: true, questions: "plan" };
    case "supervised":
      return { ...policy, approve_plan: true, approve_code: "never", approve_merge: true, questions: "allow" };
    case "stepwise":
      return { ...policy, approve_plan: true, approve_code: "each", approve_merge: true, questions: "allow" };
  }
}

export function presetOf(policy: TeamPolicy): PolicyPreset | null {
  for (const preset of ["autonomous", "supervised", "stepwise"] as const) {
    const p = applyPreset(policy, preset);
    if (
      p.approve_plan === policy.approve_plan &&
      p.approve_code === policy.approve_code &&
      p.approve_merge === policy.approve_merge &&
      p.questions === policy.questions
    ) {
      return preset;
    }
  }
  return null;
}

export function emptyMember(): TeamMember {
  return {
    id: crypto.randomUUID(),
    agent_id: "",
    name: "",
    role: "",
    edits: true,
    max_parallel: 1,
    run_in: "headless",
    repos: [],
    escalate_to: "",
    reports_to: "",
    leads: false,
    hands_on: false,
    talks_to: [],
    model_ladder: [],
    advisor: false,
    icon: "",
    color: "",
  };
}

export function emptyTeam(workspaceId: string): Team {
  return {
    id: "",
    workspace_id: workspaceId,
    name: "",
    description: "",
    lead: "",
    policy: defaultPolicy(),
    plan: [],
    members: [],
    created_at: "",
    updated_at: "",
  };
}

/** Whether a run still wants the user or is still working. */
export function runIsLive(run: TeamRun): boolean {
  return run.status === "running" || run.status === "gated" || run.status === "paused";
}

/** The dependencies of an item that no task of the run answers to. */
export function danglingDeps(item: TeamItem, items: TeamItem[]): string[] {
  const missing = [...(item.intelligence?.missing_deps ?? [])];
  for (const dep of item.depends_on) if (!items.some((other) => other.id === dep)) missing.push(dep.slice(0, 8));
  return missing;
}

export function recoveryNeedsUser(state: TeamRunState | undefined): TeamItem[] {
  return state?.items.filter((item) => item.status === "waiting" && item.intelligence?.recovery?.resume_at === null) ?? [];
}

/** What the live view shows beyond the items — `team/metrics.rs`. */
export interface TeamMemberMetrics {
  member_id: string;
  name: string;
  usd: number;
  tokens: number;
  minutes: number;
  done: number;
  failed: number;
  running: number;
  attempts: number;
}

export interface TeamAlert {
  kind: "budget_warn" | "budget_hit" | "ping_pong" | "stalled" | "idle";
  members: string[];
  item_id: string;
  value: number;
}

export interface TeamRunMetrics {
  usd: number;
  tokens: number;
  minutes: number;
  budget_usd: number;
  budget_tokens: number;
  budget_minutes: number;
  running: number;
  members: TeamMemberMetrics[];
  edges: { from: string; to: string; count: number }[];
  alerts: TeamAlert[];
}

/**
 * An item's `last_error` as shown: the engine files some of its own reasons as a translation key
 * (`team.stopped`), which read as code when shown verbatim («Último error: team.stopped»).
 */
export function errorText(error: string, translate: (key: string) => string): string {
  if (!/^team\.[A-Za-z0-9_.]+$/.test(error)) return error;
  const said = translate(error);
  return said && said !== error ? said : error;
}
