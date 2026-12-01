import * as api from "./tauri/commands";
import type { PrAction, PostFindingItem } from "./tauri/commands";
import { isCancellation } from "../state/aiRunStore";
import type {
  JobHistoryEntry,
  MergeChoice,
  MergeOptions,
  PrChecks,
  PrDecision,
  PrCommentThread,
  PublishOutcome,
  PullRequestSummary,
  ThreadCloseOutcome,
  WorkspaceActivityEntry,
} from "../types/domain";

/**
 * Where a pull request under review lives.
 *
 * The PR panel used to assume a project: a row in the database, a clone on disk, a git remote.
 * That assumption is what forced a link-only review into a modal of its own, with none of the
 * things a review needs — decisions, comment threads, an Activity trail.
 *
 * Splitting the *target* out from the panel removes the assumption. Every operation a review
 * performs on its PR is either a host call (comments, decisions, publishing) — which only ever
 * needed coordinates and a token — or a local one (the diff, applying a fix), and only the second
 * kind needs a clone. So both targets answer the same questions, and one panel serves both.
 */
export type PrTarget =
  | { kind: "project"; projectId: string }
  /** A PR reached by link with nothing checked out: the diff comes from the host's API. */
  | { kind: "link"; url: string; workspaceId: string };

/** Prefix marking an Activity bucket that belongs to a workspace rather than to a project — what
 * tells the stores to read and write `workspace_activity` instead of `job_history`. */
const WORKSPACE_BUCKET = "workspace:";

/** The Activity bucket of a workspace: where everything reviewed from a link is filed. */
export function workspaceActivityKey(workspaceId: string): string {
  return `${WORKSPACE_BUCKET}${workspaceId}`;
}

/** Whether a bucket key names a workspace (see [`workspaceActivityKey`]) rather than a project. */
export function isWorkspaceBucket(key: string): boolean {
  return key.startsWith(WORKSPACE_BUCKET);
}

/** The workspace a bucket key names, or `null` if it names a project. */
export function workspaceIdFromBucket(key: string): string | null {
  return isWorkspaceBucket(key) ? key.slice(WORKSPACE_BUCKET.length) : null;
}

/**
 * The key this target's jobs, chat history and resolutions are filed under.
 *
 * A project uses its own id, so nothing about existing history changes. A link session is filed
 * under its **workspace**: the PR belongs to a repository this machine doesn't have, so there is
 * no project to attach it to, but there is a workspace — and that's the scope at which the review
 * stays useful. It shows in Activity whichever repository of that workspace is open, and stops
 * showing on switching to another one.
 *
 * A workspace bucket therefore holds reviews of *several* repositories, and a PR number only
 * identifies a PR within one repo — which is why anything addressing a single pull request inside
 * a bucket goes through [`targetPrKey`] rather than the bucket plus a number.
 */
export function targetKey(target: PrTarget): string {
  return target.kind === "project" ? target.projectId : workspaceActivityKey(target.workspaceId);
}

/** Identifies one pull request across every bucket: a link PR by its URL (unique by
 * construction), a project's PR by project + number. */
export function targetPrKey(target: PrTarget, prId: number): string {
  return target.kind === "project" ? `${target.projectId}:${prId}` : `pr-link:${target.url}`;
}

/** A link session can't reach the working copy, so anything that edits files is off the table. */
export function targetProjectId(target: PrTarget): string | undefined {
  return target.kind === "project" ? target.projectId : undefined;
}

export function listCommentThreads(target: PrTarget, prId: number): Promise<PrCommentThread[]> {
  return target.kind === "project"
    ? api.listPrCommentThreads(target.projectId, prId)
    : api.prLinkCommentThreads(target.url);
}

/** Closes one of the PR's comment threads on the host, optionally replying on it first. Needs no
 * working copy either way — it's a host call, so a link session answers and closes a conversation
 * exactly like a project does. */
export function resolveCommentThread(
  target: PrTarget,
  prId: number,
  threadId: number,
  reply: { body: string | null; wontFix: boolean },
): Promise<ThreadCloseOutcome> {
  return target.kind === "project"
    ? api.resolvePrCommentThread(target.projectId, prId, threadId, reply.body, reply.wontFix)
    : api.prLinkResolveCommentThread(target.url, threadId, reply.body, reply.wontFix);
}

export function reviewDecision(target: PrTarget, prId: number): Promise<PrDecision> {
  return target.kind === "project" ? api.prReviewDecision(target.projectId, prId) : api.prLinkDecision(target.url);
}

/**
 * Records the decision on the host and returns the PR as it reports it afterwards, plus the
 * persisted Activity row it was filed under — both targets settle the same way. The row lands in
 * `job_history` for a project and in `workspace_activity` for a link session, which is the only
 * difference and one the caller doesn't have to care about: [`targetKey`] already points both at
 * the right bucket.
 */
export async function actOnPr(
  target: PrTarget,
  prId: number,
  action: PrAction,
): Promise<{ pr: PullRequestSummary; activity: JobHistoryEntry | WorkspaceActivityEntry }> {
  if (target.kind === "link") return api.actOnPrLink(target.url, target.workspaceId, action);
  return api.actOnPullRequest(target.projectId, prId, action);
}

/** The account an approval would be cast as, for the confirmation to name — `null` when the host
 * cannot say. */
export function approvalAccount(target: PrTarget): Promise<string | null> {
  return target.kind === "project" ? api.prApprovalAccount({ projectId: target.projectId }) : api.prApprovalAccount({ url: target.url });
}

/**
 * Approves because a review passed — the same host call as {@link actOnPr}'s approve, plus the
 * backend's re-check of the run's gate and the record of who approved in that run's memory. Settles
 * the same way: the PR as the host reports it and the Activity row it was filed under.
 */
export async function approveFromReview(
  target: PrTarget,
  prId: number,
  runId: string | null,
  account: string | null,
): Promise<{ pr: PullRequestSummary; activity: JobHistoryEntry | WorkspaceActivityEntry }> {
  const outcome =
    target.kind === "project"
      ? await api.approvePrFromReview({ projectId: target.projectId, prId, runId, account })
      : await api.approvePrFromReview({ url: target.url, workspaceId: target.workspaceId, prId, runId, account });
  // The run's meta changed (it now names who approved), so a phone showing it is stale.
  if (target.kind === "project" && outcome.recorded) api.notifyStateChange("reviews", target.projectId);
  return outcome;
}

/** Re-reads the PR itself, so a header settles onto the host's answer rather than a guess. Read
 * directly by number: the project's list is one page of open pull requests, and the one on screen
 * may be closed, merged or simply older than that page. */
export async function refreshPr(target: PrTarget, prId: number): Promise<PullRequestSummary | null> {
  if (target.kind === "link") return api.prLinkPullRequest(target.url);
  return api.getPullRequest(target.projectId, prId);
}

/**
 * Publishes the chosen findings and says, item by item, what happened — a partial publish resolves
 * with the failures in it rather than rejecting, because what did land is on the pull request (and,
 * for a project, in the run's memory) either way.
 */
export function postFindings(
  target: PrTarget,
  prId: number,
  runId: string,
  items: PostFindingItem[],
  postSummary: boolean,
  summary: string | null,
  /** Close the threads of the run's resolved findings too — the panel's publish does; a decision
   * note does not. */
  closeResolved = false,
): Promise<PublishOutcome> {
  // A link review keeps its memory by repository now: the run is reconciled against exactly like a
  // project's (a run saved before that has no memory, and the backend publishes it the old way).
  if (target.kind !== "project")
    return api.postPrLinkReviewComment(target.url, items, postSummary, summary, runId || null, closeResolved);
  const projectId = target.projectId;
  const notify = () => api.notifyStateChange("reviews", projectId);
  return api.publishPrReview(projectId, prId, runId, items, postSummary, summary, closeResolved).then(
    // Publishing rewrites the run's saved findings — each one gains the host thread it was posted
    // under — so a phone holding that review is now showing findings it would offer to publish
    // again. Only the project-backed half emits: a link review saves no run, so there is nothing
    // for another client to be stale about.
    (outcome) => {
      notify();
      return outcome;
    },
    (e: unknown) => {
      notify();
      throw e;
    },
  );
}

/** How the PR can be merged from here — asked when the merge step opens. */
export function mergeOptions(target: PrTarget, prId: number): Promise<MergeOptions> {
  return target.kind === "project" ? api.prMergeOptions(target.projectId, prId) : api.prLinkMergeOptions(target.url);
}

/** Merges the PR on its host; like a decision, it comes back with the Activity row it was filed as. */
export async function merge(
  target: PrTarget,
  prId: number,
  choice: MergeChoice,
): Promise<{ pr: PullRequestSummary; merged: boolean; warning: string | null; activity: JobHistoryEntry | WorkspaceActivityEntry }> {
  if (target.kind === "link") return api.mergePrLink(target.url, target.workspaceId, choice);
  return api.mergePullRequest(target.projectId, prId, choice);
}

/** The checks on the PR's head commit. */
export function checks(target: PrTarget, prId: number): Promise<PrChecks> {
  return target.kind === "project" ? api.prChecks(target.projectId, prId) : api.prLinkChecks(target.url);
}

/**
 * Runs the review. The project-backed one diffs the local clone; the link-backed one reads the diff
 * from the host's API — a weaker review, on purpose, and the panel says so. Both remember the run:
 * a link review's memory is kept by repository, and the project picks it up once the repo is cloned.
 */
export function review(
  target: PrTarget,
  prId: number,
  jobId: string,
  level: string,
  force = false,
  engine: { provider: string; model: string; account?: string | null } | null = null,
  effort = "",
): Promise<string> {
  // A review with no clone builds no plan, but its first run asks the same promotion question a
  // project's does (answered with `force`, like a project's "review anyway"). Only the project half
  // emits: a phone lists a project's reviews, not the workspace's link ones.
  const agent = engine ? { ...engine, prompt: "" } : null;
  if (target.kind !== "project") return api.reviewPrFromLink(target.url, jobId, level, target.workspaceId, agent, force, effort);
  const projectId = target.projectId;
  return api.reviewPullRequest(projectId, prId, jobId, level, force, agent, effort).then(
    (result) => {
      api.notifyStateChange("reviews", projectId);
      return result;
    },
    (e: unknown) => {
      // Both outcomes, not just the success: a review that fails still writes its `job_history`
      // row with the error in it, so a phone's copy of that history is exactly as out of date
      // either way. The mirror of what `remotectl/server.rs` does for a review a phone started —
      // including the two exceptions, which are the two failures that write *nothing*: a run the
      // user stopped, and a repository somebody else's turn already holds.
      if (!isCancellation(e) && !api.isRepoBusy(e)) api.notifyStateChange("reviews", projectId);
      throw e;
    },
  );
}
