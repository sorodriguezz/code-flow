import { create } from "zustand";
import { repoFromArgs, trackUsage } from "../lib/usageTracker";
import * as api from "../lib/tauri/commands";
import { pushErrorToast, useToastStore } from "./toastStore";
import {
  followNotification,
  notify,
  registerNotificationAction,
  resolveNotification,
  type NotificationTarget,
} from "./notificationStore";
import { confirmAction, confirmFlow } from "./confirmStore";
import { promptAction } from "./promptStore";
import { useGitDialogStore } from "./gitDialogStore";
import { reportCommitFailure } from "./gitOutputStore";
import { useLanguageStore } from "./languageStore";
import { useUiStore } from "./uiStore";
import { useWorkspaceStore } from "./workspaceStore";
import { translations, type TranslationKey } from "../lib/i18n/translations";
import {
  describeGitError,
  GIT_ERROR,
  hasTag,
  isReadRace,
  looksLikeGitUrl,
  operationLabel,
  remoteFailure,
  stoppedOperation,
} from "../lib/gitErrors";
import {
  clearRemoteProgress,
  reduceRemoteProgress,
  type RemoteProgressMap,
} from "../lib/remoteProgress";
import type { GitRemoteProgressEvent } from "../types/domain";
import * as gitApi from "../lib/tauri/gitCommands";
import { commitFilterActive, logFilterOf, NO_COMMIT_FILTER, type CommitFilter } from "../lib/commitFilter";
import type { LineSelection } from "../lib/tauri/gitCommands";
import type {
  BranchInfo,
  CommitInfo,
  ConflictFile,
  FileDiffInfo,
  HunkRef,
  OperationKind,
  RemoteInfo,
  RepoStatusInfo,
  StashInfo,
} from "../types/domain";

/**
 * How many commits a page of history holds.
 *
 * 500 was the old hard ceiling for the whole graph; it is a sensible *page*. Small enough that the
 * first screen arrives immediately, large enough that nobody pages through a week of work.
 */
const COMMIT_PAGE = 500;

interface RepoState {
  repoPath: string | null;
  status: RepoStatusInfo | null;
  branches: BranchInfo[];
  commits: CommitInfo[];
  /**
   * Whether the walk had more behind the last page.
   *
   * The graph used to ask for a flat 500 and stop there, with nothing on screen saying so — on any
   * repository with real history, everything older than those 500 commits was unreachable from
   * inside the app. This is what the "load more" row keys off.
   */
  commitsHasMore: boolean;
  /**
   * The graph's filter box.
   *
   * Session state, deliberately not persisted: a filter is something you are doing, and a graph
   * that opens tomorrow already showing three commits out of four thousand is a graph that looks
   * broken. Matched against the message, the author and the hash — see `matchesCommit`.
   */
  commitQuery: string;
  /**
   * The graph's scope and filters, applied by the backend's walk (see `list_commits_page`'s
   * `filter`) — unlike `commitQuery`, which narrows what is loaded. Session state, and reset when
   * the repository changes: a path or an author belongs to the repository it was typed for.
   */
  commitFilter: CommitFilter;
  /** True while a *further* page is arriving, so the button can say so without the whole table
   *  going back to skeletons. */
  commitsLoadingMore: boolean;
  unpushedCommits: CommitInfo[];
  stashes: StashInfo[];
  remotes: RemoteInfo[];
  selectedCommitId: string | null;
  /**
   * Every unstaged/untracked file's diff, at `LIST_DIFF_CONTEXT_LINES` of context — a *list*, not
   * a renderable whole-file diff. Read for what changed, where, and by how much: the Changes
   * lists, `firstChangedLine`, the editor's changed-line gutter markers, the change map.
   *
   * **Nothing that rebuilds a complete file text may read this** — see `lib/diffText.ts`. Those
   * callers ask `getFileDiff` for the one file they are showing, at full context.
   */
  workingDiff: FileDiffInfo[];
  /** The staged side of the same thing, under the same rule — see `workingDiff` above. */
  stagedDiff: FileDiffInfo[];
  commitDiff: FileDiffInfo[];
  /**
   * Whether `commitDiff` is still on its way, as distinct from being empty.
   *
   * `commitDiff: []` cannot tell those two apart, and once the graph started drawing the file list
   * *inline* under the selected commit that difference became visible: without this, expanding a
   * row showed "no files changed" for as long as the fetch took and then replaced it with the
   * files, which reads as the wrong answer followed by the right one. An empty commit
   * (`--allow-empty`) is a real thing, so the empty state has to stay reachable — it just has to
   * mean it.
   */
  commitDiffLoading: boolean;
  /**
   * Which of the selected commit's files is open in the diff panel, or `null` for none.
   *
   * Selecting a *commit* no longer opens a diff. It expands the row into its file list and stops
   * there, because "what did this commit touch" and "what did it do to this file" are two
   * questions, and answering the second one for four hundred files at once — which is what the
   * panel used to do — is how you get a scroll bar instead of an answer.
   */
  selectedCommitPath: string | null;
  /**
   * That one file's change, at full context.
   *
   * `getCommitFileDiff`, not a `find` over `commitDiff`: the list is fetched at
   * `LIST_DIFF_CONTEXT_LINES` and the split view rebuilds both file texts from the hunks it is
   * given, so a diff out of the list cannot be shown side by side. Same rule `workingDiff` is
   * under — see the note there.
   */
  commitFileDiff: FileDiffInfo | null;
  commitFileDiffLoading: boolean;
  busy: boolean;
  error: string | null;
  checkingOutBranch: string | null;
  /** Which of fetch/pull/push is currently running, if any — the three are mutually
   * exclusive so the status bar can show a single loader and block the other two. */
  remoteOp: "fetch" | "pull" | "push" | null;
  /**
   * The branch `remoteOp` was aimed at, when it was aimed at one in particular — `null` for the
   * status bar's three buttons, which always mean "here".
   *
   * Only the branch list needs it, and it needs it for a reason the global flag cannot cover: the
   * rows are all disabled together while any remote op runs, so without a name the spinner would
   * have to go on every row or on none of them.
   */
  remoteOpBranch: string | null;
  /** `remoteOp` is the background fetch (timer, or opening a menu): no progress UI, and the stop
   *  button never cancels it. */
  remoteOpSilent: boolean;
  /** Latest git meter per repository path, while a user-started fetch/pull/push runs there. */
  remoteProgress: RemoteProgressMap;
  /** Feeds `git:remote-progress` in; dropped for a silent op. */
  applyRemoteProgress: (event: GitRemoteProgressEvent) => void;
  /** Stops the user's running fetch/pull/push in the open repository. Never touches a silent one. */
  cancelRemoteOp: () => Promise<void>;
  /**
   * The operation git has half done — a merge, revert, cherry-pick or rebase stopped for the user —
   * or `null`. With `conflicts`, what decides whether the conflicts banner is on screen: it used to
   * key off a merge alone, so a conflicted revert, cherry-pick or rebase left the repository stuck
   * with nothing on screen saying so.
   */
  operation: OperationKind | null;
  /** Continue/abort go through the git CLI — a rebase, or a sequence started from a terminal. */
  operationSequenced: boolean;
  /** The message git prepared for the operation's commit — what Continue offers to commit with. */
  operationMessage: string | null;
  /** Unresolved paths, read from the index whatever the state — see `operation`. */
  conflicts: ConflictFile[];
  commitsLoading: boolean;
  /** True from the moment a repo is selected until every piece of its sidebar data
   * (branches, stashes, remotes, merge state…) has landed — lets the sidebar show one
   * skeleton and reveal everything together instead of each section popping in as its
   * own fetch happens to resolve. */
  projectLoading: boolean;

  setRepoPath: (path: string | null) => Promise<void>;
  refreshAll: (options?: RefreshOptions) => Promise<void>;
  refreshStatus: (options?: RefreshOptions) => Promise<void>;
  refreshBranches: () => Promise<void>;
  refreshCommits: (options?: RefreshOptions) => Promise<void>;
  loadMoreCommits: () => Promise<void>;
  setCommitQuery: (query: string) => void;
  setCommitFilter: (filter: CommitFilter) => Promise<void>;
  refreshUnpushedCommits: () => Promise<void>;
  refreshStashes: () => Promise<void>;
  refreshRemotes: () => Promise<void>;
  refreshMergeState: () => Promise<void>;
  selectCommit: (id: string | null) => Promise<void>;
  /** Opens one of the selected commit's files in the diff panel; `null` closes it. */
  selectCommitFile: (path: string | null) => Promise<void>;

  mergeBranch: (branchName: string) => Promise<import("../types/domain").MergeOutcome | null>;
  resolveConflict: (relPath: string, side: "ours" | "theirs") => Promise<void>;
  markConflictResolved: (relPath: string) => Promise<void>;
  /** The banner's Continue for whatever `operation` is: commits a merge, revert or cherry-pick with
   * `message`, or has git continue a rebase. */
  continueOperation: (message?: string) => Promise<void>;
  /** The banner's Abort — only the paths the operation wrote go back. Confirmed here. */
  abortOperation: () => Promise<void>;

  stageFile: (filePath: string) => Promise<void>;
  unstageFile: (filePath: string) => Promise<void>;
  stageAll: () => Promise<void>;
  unstageAll: () => Promise<void>;
  discardFile: (filePath: string) => Promise<void>;
  discardAll: () => Promise<void>;
  /**
   * The same three verbs at hunk scope, for the editor's inline change peek.
   *
   * They take the hunk the peek was *drawn from* rather than a line range, because the backend
   * recomputes the diff and matches on that hunk's content — see `HunkRef`. `LIST_DIFF_CONTEXT_LINES`
   * is supplied here rather than by the caller so there is exactly one place that decides it, which
   * is the whole reason it is passed over the wire at all: a hunk's boundaries are a function of the
   * context it was produced at, and a caller that passed a different number would get every action
   * refused as stale with nothing to explain it.
   */
  stageHunk: (hunk: HunkRef) => Promise<void>;
  unstageHunk: (hunk: HunkRef) => Promise<void>;
  discardHunk: (hunk: HunkRef) => Promise<void>;
  /**
   * The same three verbs for a selection of lines — the Changes screen's gutter. Unlike the hunk
   * verbs these need no context number: the backend recomputes at zero context and finds each line
   * by its sign, number and text (see `git/lines.rs`). Discard is confirmed by the caller, which knows
   * how many lines it is about to throw away.
   */
  stageLines: (selection: LineSelection) => Promise<boolean>;
  unstageLines: (selection: LineSelection) => Promise<boolean>;
  discardLines: (selection: LineSelection) => Promise<boolean>;
  /**
   * Resolves whether the commit landed — the message box is only cleared when it did. A commit that
   * failed for want of a name and email opens the identity form and retries once it is filled in.
   */
  /** `amend`: replace the last commit with the index and this message (an empty one keeps the old).
   *  `repoPath`: the repository the commit was asked for, read when the user clicked — the commit
   *  runs there however the active one has moved since, and is cancelled rather than retried if
   *  the identity form was answered with a different repository on screen. */
  commitChanges: (message: string, opts?: { amend?: boolean; repoPath?: string }) => Promise<boolean>;

  checkoutBranch: (name: string) => Promise<void>;
  checkoutDetached: (refname: string) => Promise<void>;
  /** `alreadyConfirmed` is for the one caller that asks its own, more contextual question first
   * (the AI finding card, jumping to a PR's branch) — everywhere else confirms here. */
  checkoutRemoteBranch: (remoteBranch: string, alreadyConfirmed?: boolean) => Promise<void>;
  /** Creates the local tracking branch for a remote one without switching to it, and refreshes
   * the list so the branch appears among the local ones. */
  trackRemoteBranch: (remoteBranch: string) => Promise<void>;
  createBranch: (name: string, startPoint?: string) => Promise<void>;
  deleteBranch: (name: string, isRemote: boolean) => Promise<void>;
  setBranchLocked: (name: string, locked: boolean) => Promise<void>;
  setRemoteUrl: (name: string, url: string) => Promise<void>;
  /** Resolves whether the remote was added. */
  addRemote: (name: string, url: string) => Promise<boolean>;
  /** Confirmed here: the remote-tracking branches go with it. */
  removeRemote: (name: string) => Promise<void>;
  undoCommit: (commitId: string) => Promise<void>;

  stashSave: (message?: string, includeUntracked?: boolean) => Promise<void>;
  stashApply: (index: number) => Promise<void>;
  stashPop: (index: number) => Promise<void>;
  stashDrop: (index: number) => Promise<void>;
  renameStash: (index: number, newMessage: string) => Promise<void>;

  /**
   * `auto` is the auto-fetch timer's fetch: a failure is reported once and then kept quiet until a
   * fetch works again — see `autoFetchFailing`.
   */
  fetch: (options?: { auto?: boolean }) => Promise<void>;
  /**
   * The same fetch, run because the user moved around rather than because they asked for one.
   *
   * Files no notification, raises no toast and does not touch `error` — see `lib/backgroundFetch`,
   * which owns *when* this runs and is the only thing that should be calling it.
   */
  fetchSilently: () => Promise<void>;
  pull: () => Promise<void>;
  /**
   * Fetch and pull aimed at a named branch rather than at HEAD — what the branch list's per-row
   * buttons run, so a branch can be brought up to date without leaving the one you are on.
   *
   * Through the same `remoteOp` mutex as the three above: two `git` processes on one working copy
   * contend for the same ref lockfiles whichever branch each was aimed at.
   */
  fetchBranch: (name: string) => Promise<void>;
  pullBranch: (name: string) => Promise<void>;
  /** `repoPath`: the repository the push was asked for. Every step of a push reads the active
   *  repository's branches and status, so one aimed at a repository that is no longer active is
   *  cancelled, with a toast naming it, rather than pushed from whatever is on screen now. */
  push: (setUpstream?: boolean, opts?: { repoPath?: string }) => Promise<void>;
}

/**
 * How a refresh was asked for.
 *
 * `silent` is for the refreshes nobody asked for — the filesystem watcher's, which fires on every
 * save, every `git` command run in a terminal, every branch switch made outside the app. Those are
 * *polling*, not actions, and an action's indicators are the wrong vocabulary for them: `busy`
 * disables the commit button and the whole sidebar's remote controls, and `commitsLoading` swaps
 * the commit table for skeleton rows. Flashing either because a file changed on disk reads as the
 * app doing something the user did not ask for, and it happens several times a second while a
 * build is running.
 *
 * It is *only* the indicators that are suppressed. Errors still land in `error` and still raise a
 * toast, because a background refresh that fails is exactly the case where nothing else on screen
 * would say so. Every user-initiated path leaves the option off and behaves as it always has.
 *
 * There is a second, larger reason: one `refreshAll` is eleven separate `set()` calls resolving
 * from independent awaits in different microtasks, which React cannot batch — so each one is its
 * own render pass over the commit table. Dropping the `busy` pair and the `commitsLoading` pair
 * takes that from eleven to seven for the watcher's case.
 */
interface RefreshOptions {
  silent?: boolean;
}

/** Returns whether `fn` got through. Almost every caller ignores it — the toast and `error` are
 * the report — but the remote operations need to know, because they also file a notification and
 * "Push finished" on a failed push would be a lie.
 *
 * `silent` skips the `busy` pair only — see `RefreshOptions`. The failure path is untouched. */
/**
 * Which status refresh is the newest — the interlock that stops a stale one repainting the panel.
 *
 * `refreshStatus` fires from two places that do not coordinate: the file watcher, on its own clock,
 * and every mutating action, right after it finishes. Both read three things concurrently and then
 * write all three, so a watcher tick that started *before* a discard could easily land *after* the
 * refresh that discard triggered — putting the row the user just cleared straight back on screen,
 * with the file already gone from disk. From the outside that is indistinguishable from "discard
 * didn't work", which is exactly how it was reported.
 *
 * A module-level counter rather than a field on the store: it is an implementation detail of one
 * action, nothing renders from it, and putting it in state would re-render every subscriber twice
 * per refresh for a number none of them read.
 */
let statusRun = 0;

/** Whether two answers of the backend say the same thing. Plain data off the IPC bridge. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  for (const key of keys) if (!sameData(left[key], right[key])) return false;
  return true;
}

async function guarded(
  set: (partial: Partial<RepoState>) => void,
  fn: () => Promise<void>,
  options?: RefreshOptions & {
    /** `fn` only reads the repository, so libgit2 losing a race with the filesystem is not a
     *  failure — see `reportReadFailure`. Never set for a user's own action. */
    read?: boolean;
  },
): Promise<boolean> {
  const silent = options?.silent === true;
  // Read once: the action belongs to the repository it started in, whichever is shown when it ends.
  const path = useRepoStore.getState().repoPath;
  if (!silent) {
    beginBusy(path);
    set({ error: null });
  }
  try {
    await fn();
    return true;
  } catch (e) {
    // The watcher's hot path goes through here (`refreshStatus`), so this is where a delete used to
    // become a red toast: libgit2 losing a race with the filesystem is not a failure to report, and
    // it must not leave the banner's `error` set either — the refresh that follows the deletion is
    // correct. See `reportReadFailure`. Reads only: a Stage all or a commit that hit the same race
    // did not do what was asked, and swallowing that made the click look like it did nothing.
    if (options?.read && isReadRace(e)) return false;
    const message = describeError(e);
    set({ error: message });
    pushErrorToast(message);
    return false;
  } finally {
    if (!silent) endBusy(path);
  }
}

/**
 * "repo · branch" for a remote operation's notification line.
 *
 * Read *before* the operation runs, not after: an auto-fetch can finish long after the user has
 * switched projects, and a notification that named the repository they happen to be looking at now
 * would be pointing at the wrong one.
 */
function notificationDetail(state: Pick<RepoState, "repoPath" | "status">): string {
  const repo = state.repoPath?.split(/[/\\]/).filter(Boolean).pop() ?? "";
  const branch = state.status?.current_branch ?? "";
  return [repo, branch].filter(Boolean).join(" · ");
}

/** A repository's folder name — what a toast calls it. */
export function repoDisplayName(repoPath: string): string {
  return repoPath.split(/[/\\]/).filter(Boolean).pop() ?? repoPath;
}

/**
 * Where a commit was aimed when the user clicked: the repository, and the branch (or detached
 * HEAD) checked out in it.
 *
 * A commit is not one call. The secret scan, the secret gate, the pushed-amend confirm and the
 * identity form all wait on something, and the repository on screen can change during any of
 * them. Read at the click and checked before each step that writes, so an operation started in
 * one repository ends there or is cancelled — it never lands on the one switched to.
 */
export interface CommitTarget {
  repoPath: string;
  branch: string | null;
  detached: boolean;
}

export function commitTargetOf(state: Pick<RepoState, "repoPath" | "status">): CommitTarget | null {
  if (!state.repoPath) return null;
  return {
    repoPath: state.repoPath,
    branch: state.status?.current_branch ?? null,
    detached: state.status?.is_detached ?? false,
  };
}

/** What moved since `target` was read: another repository is active, another branch is checked
 *  out in the same one, or nothing (`null`). A status not loaded yet is not a branch change. */
export function commitTargetDrift(
  target: CommitTarget,
  state: Pick<RepoState, "repoPath" | "status">,
): "repo" | "branch" | null {
  if (state.repoPath !== target.repoPath) return "repo";
  const status = state.status;
  if (!status) return null;
  if (status.is_detached !== target.detached) return "branch";
  if (!target.detached && (status.current_branch ?? null) !== target.branch) return "branch";
  return null;
}

/**
 * The same line for an operation aimed at a branch that need not be the one checked out.
 *
 * The branch list can now fetch and pull a branch you are not standing on, and a notification
 * built from [`notificationDetail`] would name HEAD — the one branch the operation did *not*
 * touch.
 */
function branchNotificationDetail(state: Pick<RepoState, "repoPath">, branch: string): string {
  const repo = state.repoPath?.split(/[/\\]/).filter(Boolean).pop() ?? "";
  return [repo, branch].filter(Boolean).join(" · ");
}

/**
 * Which workspace the repository a remote operation runs against belongs to.
 *
 * Read alongside [`notificationDetail`] and for the same reason: a fetch that also runs on a timer
 * can land long after the user has moved to another workspace entirely, and a notification filed
 * under wherever they are *now* would say a branch of workspace A was fetched while sitting in B's
 * list — and send them nowhere useful when clicked.
 *
 * By path rather than by project id, because a path is all this store is ever told: `App` drives it
 * with `setRepoPath(project.local_path)`, so the string compared here is the very one the project
 * row supplied. `null` for a checkout that belongs to no loaded workspace — a repository the user
 * has not opened this session, or one opened outside the project list — which is the honest answer
 * and renders as such.
 */
function repoWorkspaceId(state: Pick<RepoState, "repoPath">): string | null {
  const path = state.repoPath;
  if (!path) return null;
  for (const [workspaceId, projects] of Object.entries(useWorkspaceStore.getState().projectsByWorkspace)) {
    if (projects.some((p) => p.local_path === path)) return workspaceId;
  }
  return null;
}

/** The project row whose checkout is `path` — what a git notification's target opens. */
function repoProjectId(path: string): string | undefined {
  for (const projects of Object.values(useWorkspaceStore.getState().projectsByWorkspace)) {
    const project = projects.find((p) => p.local_path === path);
    if (project) return project.id;
  }
  return undefined;
}

function gitTarget(path: string, view: "graph" | "changes" = "graph"): NotificationTarget {
  return { view, projectId: repoProjectId(path) };
}

/**
 * Whether the user is looking at `path` right now: it is the repository shown and the window is
 * on screen. A remote op they clicked is answered on screen then (toast, counters, graph), so its
 * notification is a record, not a second card; one that lands after they moved on is news.
 */
function repoOnScreen(get: () => RepoState, path: string): boolean {
  return get().repoPath === path && (typeof document === "undefined" || document.visibilityState === "visible");
}

/** HEAD's branch and how far behind its upstream it is, from a branch list; `null` when unknown. */
function headBehind(branches: readonly BranchInfo[]): { name: string; upstream: string; behind: number } | null {
  const head = branches.find((b) => b.is_head);
  if (!head?.upstream) return null;
  return { name: head.name, upstream: head.upstream, behind: head.behind };
}

/**
 * After a fetch: when the branch checked out gained commits upstream, one row saying so — the only
 * thing a fetch has to tell. "Fetch finished" on every tick of the timer was the loudest noise in
 * the bell; nothing new is no news. Keyed per branch, so the next fetch that brings more replaces
 * the row with the new total instead of stacking.
 */
async function reportUpstream(
  get: () => RepoState,
  path: string,
  before: ReturnType<typeof headBehind>,
  workspaceId: string | null,
): Promise<void> {
  if (!before) return;
  const branches = get().repoPath === path ? get().branches : await api.listBranches(path).catch(() => null);
  const after = branches ? headBehind(branches) : null;
  if (!after || after.name !== before.name || after.behind <= before.behind) return;
  notify({
    source: "git",
    titleKey: "notifications.gitUpstreamCommits",
    params: { n: after.behind, upstream: after.upstream },
    detail: repoDisplayName(path),
    status: "info",
    key: `upstream:${path}:${after.name}`,
    target: gitTarget(path),
    actions: [{ id: GIT_PULL_ACTION, labelKey: "notifications.gitPullAction", primary: true, data: { repoPath: path } }],
    workspaceId,
  });
}

const GIT_PULL_ACTION = "git.pull";

/** Translates outside of React (this store isn't a component) using whatever language is
 * currently selected — same lookup `useT()` does, just without the hook. */
function translate(key: TranslationKey, params?: Record<string, string>): string {
  const language = useLanguageStore.getState().language;
  const raw: string = translations[language][key] ?? translations.en[key] ?? key;
  if (!params) return raw;
  return Object.entries(params).reduce((acc, [name, value]) => acc.split(`{${name}}`).join(value), raw);
}

/**
 * How long a background fetch may keep the remote buttons disabled — see `fetchSilently`.
 *
 * Far above any fetch that is merely slow (a large repository over a bad connection is seconds,
 * not tens of them), because releasing the lock early on a fetch that is still running is the one
 * thing this is trying not to do. It is a bound on the pathological case, not a deadline.
 */
const SILENT_FETCH_LOCK_MS = 45_000;

/**
 * When the background fetch currently out there started, or `null` when there is none.
 *
 * Keeps two of them from overlapping, which `remoteOp` alone stopped doing the moment the watchdog
 * above was introduced: past the timeout the lock is gone but the `git` process is not.
 *
 * A timestamp and not a boolean, and that is the whole point. The case this exists for is a fetch
 * whose promise never settles — a flag cleared in a `finally` would never be cleared at all, and
 * the failure would not be a stuck button but background fetching quietly never happening again
 * for the rest of the session, with nothing on screen to say so. Held for as long as the lock is,
 * so at worst a hung fetch costs one interval and then the feature carries on around it.
 */
let silentFetchStartedAt: number | null = null;

/**
 * How much context `workingDiff`/`stagedDiff` are fetched with.
 *
 * These two are refreshed by the filesystem watcher — on every save, every `git` run in a terminal,
 * every build that touches a file — and at the backend's default (1,000,000 context lines, i.e. the
 * whole file) that was measured on this repository at ~1.84 MB of JSON for 19 KB of real `git diff`,
 * ~95x, because every source line crosses IPC as two heap strings. Serialized in Rust, parsed into
 * ~16,700 objects, ~4-5 MB of V8 heap, and thrown away on the next tick.
 *
 * 3 is git's own default, and it is enough for everything that reads these arrays: the changed
 * lines themselves (`+`/`-` with their line numbers) are present at *any* context, so the file
 * lists, the per-file stats, `firstChangedLine`, the editor's changed-line decorations and the
 * change map all see exactly what they saw before. Not 0 — that would still satisfy those callers
 * but leaves an array that is no longer a diff anyone could read, and the few lines it saves are
 * not the ones that cost anything.
 *
 * What it is *not* enough for is rebuilding a whole file from its hunks (`reconstructSides`), which
 * at this context would render almost the entire file as deleted. Every caller that does that —
 * the Changes screen's diff pane, the editor's diff tab — now fetches `getFileDiff` for the single
 * file it is showing, at full context. That is the trade: whole-file context is still available
 * everywhere it was, it is just paid for one file at a time instead of for the whole changeset on
 * every watcher tick.
 *
 * Exported because it is no longer only a fetch parameter: the per-hunk commands (`stageHunk`,
 * `unstageHunk`, `discardHunk`) take it back down again, since a hunk's boundaries are a function of
 * the context it was produced at and the backend has to recompute the *same* hunks in order to
 * recognise the one the user pointed at. Passing it rather than writing `3` in Rust as well is what
 * keeps the two from drifting apart — the failure mode of drift here is not a wrong number on screen
 * but every per-hunk action refusing itself as stale.
 */
export const LIST_DIFF_CONTEXT_LINES = 3;

/** Set by the Rust side on the one checkout failure that has a way out — see
 * `CHECKOUT_CONFLICT_PREFIX` in `src-tauri/src/git/branch.rs`. */
const CHECKOUT_CONFLICT_PREFIX = GIT_ERROR.checkoutConflict;

/** Turns the tagged errors the git layer raises into something worth reading. Every store action
 * reports through here, so a lock refusal explains itself no matter which route hit it — the
 * status bar's push button, a keyboard shortcut, or the sidebar's merge action. The mapping itself
 * lives in `lib/gitErrors`, where it is tested and where the graph's own actions reach it too. */
function describeError(e: unknown): string {
  return describeGitError(e, translate);
}

/**
 * Reports a failure that happened while **reading** the repository, and says nothing when it is
 * libgit2 losing a race with the filesystem.
 *
 * Deleting a file — or a whole repository — while a refresh is in flight makes libgit2 raise "file
 * changed before we could read it" (see `isReadRace`). Nothing is wrong: the deletion is what
 * triggers the watcher, and the read that follows it is correct. Reporting the losing read put a red
 * toast on an ordinary delete, for a state the app had already recovered from.
 *
 * Only for reads. A user's own action — a commit, a checkout, a push — reports whatever it hit.
 */
function reportReadFailure(e: unknown): void {
  if (isReadRace(e)) return;
  pushErrorToast(describeError(e));
}

/** The branch a merge/stash would land on, named the way the confirmation should say it. */
function currentTargetLabel(get: () => RepoState): string {
  return get().status?.current_branch ?? translate("statusbar.detachedHead");
}

/** Runs a checkout and, when uncommitted work is what blocks it, offers to stash that work
 * and retry rather than just reporting the failure — the same escape hatch you'd reach for
 * by hand. Declining still surfaces the original error. */
async function checkoutGuarded(
  set: (partial: Partial<RepoState>) => void,
  get: () => RepoState,
  target: string,
  run: () => Promise<void>,
) {
  const { repoPath } = get();
  if (!repoPath) return;

  // Leaving a branch that has no commits yet destroys it, and git says nothing on the way past.
  //
  // An unborn branch exists only as the line in `.git/HEAD` — no `refs/heads/<name>` is written
  // until the first commit. A checkout overwrites that line, and there is nothing left behind to
  // return to: `git checkout <name>` afterwards fails with "pathspec did not match", and the reflog
  // has no entry either, because a ref that never existed was never updated. It is the one branch
  // in the list that a switch can silently spend.
  //
  // Asked here rather than at the three call sites, for the reason the merge and stash
  // confirmations give: one funnel, so no caller can skip the question. The target side of the
  // diagram is the branch being left, because the side at risk is the one being left — the only
  // confirmation in this app where that is true, and precisely what makes it worth drawing.
  const status = get().status;
  const leaving =
    status && !status.is_detached && status.head_oid === null ? status.current_branch : null;
  if (leaving && leaving !== target) {
    const confirmed = await confirmFlow({
      flow: {
        kind: "checkout",
        source: target,
        target: leaving,
        note: translate("confirm.leaveUnbornNote", { name: leaving }),
      },
      message: translate("confirm.leaveUnbornTitle", { name: leaving }),
      confirmLabel: translate("confirm.leaveUnbornConfirm"),
      danger: true,
    });
    if (!confirmed) return;
  }

  beginBusy(repoPath);
  set({ checkingOutBranch: target, error: null });
  try {
    try {
      await run();
    } catch (e) {
      if (!String(e).includes(CHECKOUT_CONFLICT_PREFIX)) throw e;
      const stash = await confirmAction(
        translate("checkout.blockedByChanges", { name: target }),
        false,
        translate("checkout.stashAndSwitch"),
      );
      if (!stash) throw e;
      await api.stashSave(repoPath, translate("checkout.autoStashMessage", { name: target }), true);
      await run();
      useToastStore.getState().pushToast(translate("checkout.changesStashed"), "info");
    }
    await get().refreshAll();
  } catch (e) {
    const message = describeError(e);
    set({ error: message });
    pushErrorToast(message);
  } finally {
    endBusy(repoPath);
    set({ checkingOutBranch: null });
  }
}

/** Apply/pop/drop differ only in wording, tone and whether the stash survives, so the three
 * confirmations are built from one table rather than three near-copies. */
const STASH_CONFIRMS = {
  apply: { kind: "stash-apply", danger: false },
  pop: { kind: "stash-pop", danger: false },
  drop: { kind: "stash-drop", danger: true },
} as const;

async function confirmStashAction(
  get: () => RepoState,
  op: keyof typeof STASH_CONFIRMS,
  index: number,
): Promise<boolean> {
  const { kind, danger } = STASH_CONFIRMS[op];
  // The list is keyed by git's own stash index, and a stale one would confirm the wrong entry —
  // fall back to naming the slot rather than showing an empty pill.
  const source = get().stashes.find((s) => s.index === index)?.message ?? `stash@{${index}}`;
  const target = op === "drop" ? translate("confirm.stashDropTarget") : currentTargetLabel(get);
  return confirmFlow({
    flow: { kind, source, target, note: translate(`confirm.${op}StashNote`, { target }) },
    message: translate(`confirm.${op}StashTitle`, { source }),
    confirmLabel: translate(`confirm.${op}StashConfirm`),
    danger,
  });
}

/**
 * Repositories whose fetch has failed and already said so.
 *
 * The auto-fetch timer runs every interval whether or not the network is there, and a laptop on a
 * train used to get the same "could not reach the remote" toast — and the same entry in the bell —
 * every thirty seconds. Now the first failure is reported and the timer's later ones are not, until
 * a fetch (of any kind) gets through again and clears the entry. A fetch the user asked for always
 * reports: they are looking for the answer.
 *
 * Per repository, because a remote whose credentials expired is a different fact from the network
 * being down, and switching to a repository that also fails is worth one sentence of its own.
 */
const autoFetchFailing = new Set<string>();

/**
 * After a run that left the repository mid-operation — a pull that stopped on conflicts, a rebase
 * that did: reload so the conflicts banner appears, go to Changes where it is drawn, and say why in
 * one line. An error toast would have been the wrong register; nothing failed, there is work to do.
 */
async function landOnConflicts(get: () => RepoState, kind: OperationKind): Promise<void> {
  await get()
    .refreshAll()
    .catch(reportReadFailure);
  useUiStore.getState().setActiveView("changes");
  useToastStore
    .getState()
    .pushToast(translate("conflicts.stoppedToast", { operation: operationLabel(kind, translate) }), "info");
}

/** The user stopped a running fetch/pull/push (`gitCancelRemoteOp`): a stop, never a failure. */
const wasCancelled = (e: unknown) => remoteFailure(e) === "cancelled";

/** «Cancelado», quietly — an info toast, no error banner, no notification-centre failure. */
const toastCancelled = () => useToastStore.getState().pushToast(translate("git.opCancelled"), "info");

/** The op settled: the lock and this repository's progress go together. */
/**
 * The fetch/pull/push running in each repository, and how many `busy` actions each has in flight.
 *
 * The store's `remoteOp`/`remoteOpBranch`/`remoteOpSilent` and `busy` used to *be* the lock, and the
 * store has one of each per window — so a push in one repository greyed out Commit, Pull and Push
 * in every repository the user switched to until it came back, and its `finally` then cleared
 * whatever the repository on screen had running (user, 2026-11-05: «se bloquea el commitear,
 * pushear/pull del resto. Debería ser por separado»). These maps are the lock now, keyed by path;
 * the store's fields are only the on-screen repository's view of them, re-derived on every switch.
 */
interface RemoteRun {
  op: "fetch" | "pull" | "push";
  branch: string | null;
  silent: boolean;
}
const remoteRuns = new Map<string, RemoteRun>();
const busyRuns = new Map<string, number>();

/** The store's remote fields for `path`: its own run, or none. */
function remoteFieldsOf(path: string | null): Pick<RepoState, "remoteOp" | "remoteOpBranch" | "remoteOpSilent"> {
  const run = path ? remoteRuns.get(path) : undefined;
  return { remoteOp: run?.op ?? null, remoteOpBranch: run?.branch ?? null, remoteOpSilent: run?.silent ?? false };
}

/** Whether `path` has a fetch, pull or push of its own running — the guard every remote op checks. */
function remoteRunning(path: string): boolean {
  return remoteRuns.has(path);
}

function beginRemote(
  set: (partial: Partial<RepoState>) => void,
  get: () => RepoState,
  path: string,
  op: RemoteRun["op"],
  options?: { branch?: string | null; silent?: boolean },
): void {
  remoteRuns.set(path, { op, branch: options?.branch ?? null, silent: options?.silent ?? false });
  if (get().repoPath === path) set(remoteFieldsOf(path));
}

/** The run in `path` is over: its lock and meter go, and the screen follows when it shows `path`. */
function endRemote(set: (fn: (s: RepoState) => Partial<RepoState>) => void, path: string): void {
  remoteRuns.delete(path);
  set((s) => ({
    ...(s.repoPath === path ? remoteFieldsOf(path) : {}),
    remoteProgress: clearRemoteProgress(s.remoteProgress, path),
  }));
}

/** One more `busy` action in `path`; `busy` on screen when `path` is the repository shown. */
function beginBusy(path: string | null): void {
  if (path) busyRuns.set(path, (busyRuns.get(path) ?? 0) + 1);
  if (!path || useRepoStore.getState().repoPath === path) useRepoStore.setState({ busy: true });
}

function endBusy(path: string | null): void {
  if (path) {
    const left = (busyRuns.get(path) ?? 1) - 1;
    if (left > 0) busyRuns.set(path, left);
    else busyRuns.delete(path);
  }
  const shown = useRepoStore.getState().repoPath;
  if (!path || shown === path) useRepoStore.setState({ busy: busyOf(shown) });
}

function busyOf(path: string | null): boolean {
  return path ? (busyRuns.get(path) ?? 0) > 0 : false;
}

/**
 * A repository changed while another one was on screen: its row in the projects panel
 * (`repoSummaryStore`) is told by event, since that store reads this one, and the snapshot kept for
 * coming back to it is dropped — it predates the change, and showing it would put the old ahead/
 * behind counts back on screen.
 */
function touchedElsewhere(path: string): void {
  snapshots.delete(path);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("cf:repo-touched", { detail: { path } }));
}

type PullOutcome = "pulled" | "failed" | "cancelled" | "conflicts";

/**
 * A pull, and the three things it can come back with that are not a plain failure.
 *
 * - **Diverged.** git ≥ 2.33 will not pull a branch that has commits of its own until it is told
 *   whether to merge or rebase, and says so in a paragraph of `hint:` lines nobody could act on from
 *   here. So the user is asked — merge, rebase or fast-forward only, optionally remembered for the
 *   repository — and the pull is run again with that answer.
 * - **Stopped on conflicts** (from either answer): the banner takes over — see `landOnConflicts`.
 * - **Anything else** is reported as before.
 *
 * `run` is the pull as the caller aims it (HEAD, or a named branch — which for HEAD is the same
 * pull); the retry with a mode only ever concerns HEAD, since that is the only branch git pulls
 * rather than fast-forwards.
 */
async function runPull(
  set: (partial: Partial<RepoState>) => void,
  get: () => RepoState,
  repoPath: string,
  run: () => Promise<void>,
  refresh: () => Promise<void>,
): Promise<PullOutcome> {
  beginBusy(repoPath);
  set({ error: null });
  try {
    try {
      await run();
    } catch (e) {
      if (!hasTag(e, GIT_ERROR.pullDiverged)) throw e;
      const head = get().branches.find((b) => b.is_head);
      const branch = head?.name ?? get().status?.current_branch ?? "HEAD";
      const choice = await useGitDialogStore.getState().askPullChoice(branch, head?.upstream ?? "");
      if (!choice) return "cancelled";
      await api.gitPullWith(repoPath, choice.mode, choice.remember);
    }
    await refresh();
    return "pulled";
  } catch (e) {
    const stopped = stoppedOperation(e);
    if (stopped) {
      await landOnConflicts(get, stopped);
      return "conflicts";
    }
    if (wasCancelled(e)) {
      // Killed mid-way, a pull can leave MERGE_HEAD or a rebase behind: re-read, and the conflicts
      // banner (which keys off that state) takes it from there.
      toastCancelled();
      await refresh().catch(() => {});
      return "cancelled";
    }
    const message = describeError(e);
    set({ error: message });
    // Off screen, the notification the caller files is the whole report — see `repoOnScreen`.
    if (repoOnScreen(get, repoPath)) pushErrorToast(message);
    return "failed";
  } finally {
    endBusy(repoPath);
  }
}

/**
 * What a pull files once it settled. Pulled or failed: a record when the user is looking at the
 * repository (they clicked it; the toast and the graph answered), news when they moved on. Stopped
 * on conflicts: a row waiting on them until the conflicts are gone — see `refreshMergeState`. A
 * cancelled choice is their own answer and files nothing.
 */
function reportPull(
  get: () => RepoState,
  repoPath: string,
  outcome: PullOutcome,
  detail: string,
  workspaceId: string | null,
): void {
  if (outcome === "cancelled") return;
  if (outcome === "conflicts") {
    notify({
      source: "git",
      titleKey: "notifications.gitPullConflicts",
      status: "action",
      detail,
      key: `${PULL_CONFLICTS_KEY}${repoPath}`,
      target: gitTarget(repoPath, "changes"),
      actions: [{ id: "follow", labelKey: "notifications.gitResolveConflicts", primary: true }],
      workspaceId,
    });
    return;
  }
  const ok = outcome === "pulled";
  notify({
    source: "git",
    titleKey: ok ? "notifications.gitPulled" : "notifications.gitPullFailed",
    status: ok ? "success" : "error",
    detail,
    target: gitTarget(repoPath),
    seenHere: repoOnScreen(get, repoPath),
    workspaceId,
  });
}

const PULL_CONFLICTS_KEY = "pullConflicts:";

type PushOutcome = "pushed" | "failed" | "cancelled";

/**
 * A repository with no remote, published the way VS Code does it — on any host this app is connected
 * to (GitHub, GitLab, Bitbucket, Azure DevOps): a dialog asks for the account, the owner, the name
 * and the visibility, the repository is created, added as `origin` and the branch pushed with the
 * account's saved credential. `false` — nothing done — when no account is connected or the user
 * chose to type a URL instead, and the caller asks for one as before. A dismissed dialog throws
 * `PUBLISH_CANCELLED`, which `runPush` reads as such.
 */
async function publishToHost(get: () => RepoState, repoPath: string): Promise<boolean> {
  let targets: api.PublishTarget[];
  try {
    targets = await api.publishTargets();
  } catch {
    return false;
  }
  if (!Array.isArray(targets) || targets.length === 0) return false;
  const folder = repoPath.split(/[\\/]/).filter(Boolean).pop() ?? "repo";
  const answer = await useGitDialogStore.getState().askPublish(targets, folder);
  if (answer === "manual") return false;
  if (answer === null) throw PUBLISH_CANCELLED;
  await api.addRemote(repoPath, "origin", answer.cloneUrl);
  await get().refreshRemotes();
  await api.publishPush(repoPath, answer.provider, answer.account);
  return true;
}

const PUBLISH_CANCELLED = "PUBLISH_CANCELLED";

/**
 * A push, and the two refusals it can answer instead of just reporting.
 *
 * - **No remote at all**, when publishing: the repository was never connected to anything, so the
 *   user is asked for a URL, it is added as `origin`, and the publish goes ahead.
 * - **Rejected as not a fast-forward**: the branch was rewritten (an amend of a pushed commit) or the
 *   remote has commits this one does not. Offered a force push — only ever *with lease*, behind a
 *   danger confirmation that names the branch and the remote. The lease is what refuses if somebody
 *   pushed commits the user has not pulled, so the answer to "the remote moved" is never to erase it.
 */
async function runPush(
  set: (partial: Partial<RepoState>) => void,
  get: () => RepoState,
  repoPath: string,
  setUpstream: boolean,
): Promise<PushOutcome> {
  // A repository with no commit yet has nothing to publish: offered the first commit, of everything
  // in the folder, the way VS Code does it — a freshly generated project is the usual one.
  const head = get().branches.find((b) => b.is_head);
  if (setUpstream && (!head || head.target === null) && get().status?.current_branch && !get().status?.is_detached) {
    const ok = await confirmAction(translate("publish.firstCommit"), false, translate("publish.firstCommitConfirm"));
    if (!ok) return "cancelled";
    try {
      await api.stageAll(repoPath);
    } catch (e) {
      pushErrorToast(describeError(e));
      return "failed";
    }
    if (!(await get().commitChanges("Initial commit"))) return "failed";
  }
  // No `busy`: a push writes nothing a stage, a commit or a checkout reads, and holding them for
  // the length of a network round trip was half of what made a push feel like it froze the app.
  // Fetch, pull and another push are still held — by `remoteRuns`.
  set({ error: null });
  try {
    try {
      await api.gitPush(repoPath, setUpstream);
    } catch (e) {
      if (setUpstream && hasTag(e, GIT_ERROR.noRemote) && (await publishToHost(get, repoPath))) {
        // Created on the host, added as origin and pushed — `publishToHost`.
      } else if (setUpstream && hasTag(e, GIT_ERROR.noRemote)) {
        const url = await promptAction(translate("publish.remotePrompt"), {
          placeholder: "https://example.com/owner/repo.git",
          confirmLabel: translate("publish.remoteConfirm"),
          validate: (value) => (looksLikeGitUrl(value) ? null : translate("remote.urlInvalid")),
        });
        if (!url) return "cancelled";
        await api.addRemote(repoPath, "origin", url);
        await get().refreshRemotes();
        await api.gitPush(repoPath, true, true);
      } else if (hasTag(e, GIT_ERROR.pushRejected)) {
        const head = get().branches.find((b) => b.is_head);
        const branch = head?.name ?? get().status?.current_branch ?? "HEAD";
        const remote = head?.upstream ?? get().remotes[0]?.name ?? "origin";
        const force = await confirmAction(
          translate("push.forceConfirmMessage", { branch, remote }),
          true,
          translate("push.forceConfirm"),
        );
        if (!force) return "cancelled";
        await api.gitPushForceWithLease(repoPath);
      } else {
        throw e;
      }
    }
    // The lists on screen are the shown repository's: a push that lands after a switch updates the
    // row of the one it was for instead of re-reading the wrong one.
    if (get().repoPath === repoPath) await Promise.all([get().refreshBranches(), get().refreshUnpushedCommits()]);
    else touchedElsewhere(repoPath);
    return "pushed";
  } catch (e) {
    if (e === PUBLISH_CANCELLED) return "cancelled";
    if (wasCancelled(e)) {
      toastCancelled();
      return "cancelled";
    }
    const message = describeError(e);
    set({ error: message });
    if (repoOnScreen(get, repoPath)) pushErrorToast(message);
    return "failed";
  }
}

/**
 * What each repository looked like when it was last left, so that coming back to it is instant.
 *
 * Switching used to wipe the store and read the next repository from nothing, every time: the graph
 * went back to skeletons, the projects panel unfolded a placeholder, and only then did the
 * repository arrive — the old one gone, a gap, the new one late ("se ve raro y feo la transición",
 * user report, 2026-10-01). One visited this session now comes back as it was left and is re-read
 * quietly underneath, the way a file-watcher tick updates it in place; only a first visit still
 * loads from nothing.
 *
 * Kept only for a repository whose load had finished — a half-read one would come back as an empty
 * graph with no skeleton saying it is still on its way — and dropped when re-reading it fails, so a
 * repository that broke while it was away shows the failure rather than its old self. In memory and
 * a handful at most, the longest-unvisited going first: a page of history is a few hundred rows.
 */
type RepoSnapshot = Pick<
  RepoState,
  | "status"
  | "branches"
  | "commits"
  | "commitsHasMore"
  | "unpushedCommits"
  | "stashes"
  | "remotes"
  | "workingDiff"
  | "stagedDiff"
  | "operation"
  | "operationSequenced"
  | "operationMessage"
  | "conflicts"
>;

const SNAPSHOT_LIMIT = 8;
const snapshots = new Map<string, RepoSnapshot>();

/** What a repository holds before anything has been read from it. */
const UNREAD: RepoSnapshot = {
  status: null,
  branches: [],
  commits: [],
  commitsHasMore: false,
  unpushedCommits: [],
  stashes: [],
  remotes: [],
  workingDiff: [],
  stagedDiff: [],
  operation: null,
  operationSequenced: false,
  operationMessage: null,
  conflicts: [],
};

function rememberRepo(state: RepoState): void {
  const path = state.repoPath;
  if (!path || state.projectLoading || state.commitsLoading || !state.status) return;
  // A filtered history is not this repository's history: coming back (filters reset) must not
  // show it as if it were.
  if (commitFilterActive(state.commitFilter)) return;
  snapshots.delete(path);
  snapshots.set(path, {
    status: state.status,
    branches: state.branches,
    commits: state.commits,
    commitsHasMore: state.commitsHasMore,
    unpushedCommits: state.unpushedCommits,
    stashes: state.stashes,
    remotes: state.remotes,
    workingDiff: state.workingDiff,
    stagedDiff: state.stagedDiff,
    operation: state.operation,
    operationSequenced: state.operationSequenced,
    operationMessage: state.operationMessage,
    conflicts: state.conflicts,
  });
  for (const oldest of snapshots.keys()) {
    if (snapshots.size <= SNAPSHOT_LIMIT) break;
    snapshots.delete(oldest);
  }
}

export const useRepoStore = create<RepoState>((set, get) => ({
  repoPath: null,
  status: null,
  branches: [],
  commits: [],
  commitsHasMore: false,
  commitQuery: "",
  commitFilter: NO_COMMIT_FILTER,
  commitsLoadingMore: false,
  unpushedCommits: [],
  stashes: [],
  remotes: [],
  selectedCommitId: null,
  workingDiff: [],
  stagedDiff: [],
  commitDiff: [],
  commitDiffLoading: false,
  selectedCommitPath: null,
  commitFileDiff: null,
  commitFileDiffLoading: false,
  busy: false,
  error: null,
  checkingOutBranch: null,
  remoteOp: null,
  remoteOpBranch: null,
  remoteOpSilent: false,
  remoteProgress: {},
  operation: null,
  operationSequenced: false,
  operationMessage: null,
  conflicts: [],
  commitsLoading: false,
  projectLoading: false,

  setRepoPath: async (path) => {
    const left = get();
    // A real switch keeps the repository being left, for coming back to — see `snapshots`. The same
    // path again (re-reading a repository just initialised) is a reload, and starts from nothing.
    if (left.repoPath !== path) rememberRepo(left);
    const kept = path && path !== left.repoPath ? snapshots.get(path) : undefined;
    set({
      repoPath: path,
      ...(kept ?? UNREAD),
      // The lock and the spinners are the new repository's own — see `remoteRuns`.
      ...remoteFieldsOf(path),
      busy: busyOf(path),
      projectLoading: Boolean(path) && !kept,
      // The repository being left owned these; whatever it still had in flight lands nowhere now.
      commitsLoading: false,
      commitsLoadingMore: false,
      commitFilter: NO_COMMIT_FILTER,
      selectedCommitId: null,
      commitDiff: [],
      commitDiffLoading: false,
      selectedCommitPath: null,
      commitFileDiff: null,
      commitFileDiffLoading: false,
    });
    if (path) {
      try {
        if (kept) {
          // Already on screen as it was left: re-read underneath, without a skeleton anywhere.
          await get().refreshAll({ silent: true });
        } else {
          // The projects panel's own reads first. It used to wait for all seven, so the slow half —
          // a page of history, the working tree's diffs — held the tree under the row on a
          // placeholder long after branches, stashes and remotes had arrived.
          const panel = Promise.all([
            get().refreshBranches(),
            get().refreshStashes(),
            get().refreshRemotes(),
            get().refreshMergeState(),
          ]).finally(() => {
            if (get().repoPath === path) set({ projectLoading: false });
          });
          await Promise.all([panel, get().refreshStatus(), get().refreshCommits(), get().refreshUnpushedCommits()]);
        }
      } catch (e) {
        snapshots.delete(path);
        // A listing that throws must not leave the panel showing skeletons forever — the same rule
        // `refreshCommits` states for its own table, which this half of the load was missing.
        //
        // `refreshAll` is seven calls in a `Promise.all`, so any one of them rejecting used to skip
        // the line below and leave `projectLoading` stuck at `true`: the repository's whole section
        // of the sidebar sat on placeholder bars until the app was restarted. Silently, too — the
        // only caller discards the promise (`void setRepoPath(...)` in `App`), so the rejection went
        // nowhere. A repository that genuinely can't be read now says which part failed and stops
        // pretending to load.
        //
        // The other six still ran and still wrote what they fetched: `Promise.all` doesn't cancel
        // its siblings. So this is a partial load reported as one, not a load abandoned.
        reportReadFailure(e);
      } finally {
        // Guards against a stale resolution: if the user already switched to another repo
        // while this fetch was in flight, don't clear the new repo's loading state.
        if (get().repoPath === path) set({ projectLoading: false });
      }
    }
  },

  refreshAll: async (options) => {
    await Promise.all([
      get().refreshStatus(options),
      get().refreshBranches(),
      get().refreshCommits(options),
      get().refreshUnpushedCommits(),
      get().refreshStashes(),
      get().refreshRemotes(),
      get().refreshMergeState(),
    ]);
  },

  refreshStatus: async (options) => {
    const { repoPath } = get();
    if (!repoPath) return;
    // Claimed before the awaits below, so a slower run started earlier cannot write over a faster
    // one started later — see `statusRun`.
    const token = ++statusRun;
    await guarded(
      set,
      async () => {
        // Narrow context on purpose — see `LIST_DIFF_CONTEXT_LINES`. This is the watcher's hot
        // path, and whole-file context here was shipping megabytes of JSON per tick for a pair of
        // arrays nobody renders a file out of.
        const [status, workingDiff, stagedDiff] = await Promise.all([
          api.getStatus(repoPath),
          api.getWorkingDiff(repoPath, LIST_DIFF_CONTEXT_LINES),
          api.getStagedDiff(repoPath, LIST_DIFF_CONTEXT_LINES),
        ]);
        // Stale by the time it landed: something newer has already asked, and this answer describes
        // a repository that has since changed. Dropping it is the whole point of the token.
        if (token !== statusRun || get().repoPath !== repoPath) return;
        // The watcher asks again every couple of seconds while files churn, and on every return to
        // the window; most answers say what the last one said. Each part keeps the value it had
        // when it reads the same, so the views that select it — the Changes list, the editor, both
        // mounted whether or not they are on screen — are not rendered again for nothing.
        const before = get();
        const next = {
          status: sameData(before.status, status) ? before.status : status,
          workingDiff: sameData(before.workingDiff, workingDiff) ? before.workingDiff : workingDiff,
          stagedDiff: sameData(before.stagedDiff, stagedDiff) ? before.stagedDiff : stagedDiff,
        };
        if (next.status === before.status && next.workingDiff === before.workingDiff && next.stagedDiff === before.stagedDiff) return;
        set(next);
      },
      { ...options, read: true },
    );
  },

  refreshBranches: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    const branches = await api.listBranches(repoPath);
    // Every read below checks the same way: an answer for the repository just left lands nowhere.
    if (get().repoPath !== repoPath) return;
    set({ branches });
  },

  refreshCommits: async (options) => {
    const { repoPath } = get();
    if (!repoPath) return;
    // Silent refreshes never touch `commitsLoading`: the skeleton belongs to "you asked for this
    // and it hasn't arrived", not to a watcher tick — see `RefreshOptions`.
    const silent = options?.silent === true;
    if (!silent) set({ commitsLoading: true });
    try {
      // A refresh re-reads only as much as is already on screen, rounded up to a page: a watcher
      // tick must not silently throw away four pages the user scrolled to, and must not re-fetch
      // ten thousand commits either.
      const shown = Math.max(get().commits.length, COMMIT_PAGE);
      const filter = get().commitFilter;
      const page = await api.listCommitsPage(repoPath, filter.scope !== "current", 0, shown, logFilterOf(filter));
      if (get().commitFilter !== filter) return;
      // `commitsLoading` is the next repository's now (the switch reset it), so it is left alone.
      if (get().repoPath !== repoPath) return;
      const commits = page.commits;
      const commitsHasMore = page.has_more;
      // One write, not two. `commits` and `commitsLoading` used to land in separate `set()` calls
      // either side of a `finally`, and because the table re-renders on both that was three render
      // passes per refresh over up to 500 rows. Merged, the success path is two.
      set(silent ? { commits, commitsHasMore } : { commits, commitsHasMore, commitsLoading: false });
    } catch (e) {
      // The old `finally` cleared the flag on the failure path too, and it still has to: a listing
      // that throws must not leave the table showing skeletons forever — this repository's table.
      if (!silent && get().repoPath === repoPath) set({ commitsLoading: false });
      throw e;
    }
  },

  /**
   * Appends the next page of history.
   *
   * Guarded against overlapping calls: the "load more" row is at the bottom of a long scroll and is
   * easy to hit twice, and two pages arriving for the same `skip` would duplicate every row.
   */
  loadMoreCommits: async () => {
    const { repoPath, commits, commitsLoadingMore, commitsHasMore, commitFilter } = get();
    if (!repoPath || commitsLoadingMore || !commitsHasMore) return;
    set({ commitsLoadingMore: true });
    try {
      const page = await api.listCommitsPage(
        repoPath,
        commitFilter.scope !== "current",
        commits.length,
        COMMIT_PAGE,
        logFilterOf(commitFilter),
      );
      if (get().repoPath !== repoPath) return;
      if (get().commitFilter !== commitFilter) {
        set({ commitsLoadingMore: false });
        return;
      }
      set((state) => ({
        // Re-read from the store rather than closing over `commits`: a watcher refresh may have
        // replaced the list while this page was in flight, and concatenating onto the stale copy
        // would resurrect commits that are no longer there.
        commits: [...state.commits, ...page.commits],
        commitsHasMore: page.has_more,
        commitsLoadingMore: false,
      }));
    } catch (e) {
      set({ commitsLoadingMore: false });
      throw e;
    }
  },

  setCommitQuery: (commitQuery) => set({ commitQuery }),

  setCommitFilter: async (commitFilter) => {
    // From the top: the pages already loaded belong to the old filter.
    set({ commitFilter, commits: [], commitsHasMore: false, selectedCommitId: null, commitDiff: [], selectedCommitPath: null, commitFileDiff: null });
    await get().refreshCommits();
  },

  refreshUnpushedCommits: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    const unpushedCommits = await api.listUnpushedCommits(repoPath);
    if (get().repoPath !== repoPath) return;
    set({ unpushedCommits });
  },

  refreshStashes: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    const stashes = await api.listStashes(repoPath);
    if (get().repoPath !== repoPath) return;
    set({ stashes });
  },

  refreshRemotes: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    const remotes = await api.listRemotes(repoPath);
    if (get().repoPath !== repoPath) return;
    set({ remotes });
  },

  refreshMergeState: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    // Conflicts are read whatever the state — see `operation`. One call for all four fields, so the
    // banner never draws a revert's title over a merge's message.
    const state = await api.getOperationState(repoPath);
    if (get().repoPath !== repoPath) return;
    set({
      operation: state.kind,
      operationSequenced: state.sequenced,
      operationMessage: state.message,
      conflicts: state.conflicts.map((path) => ({ path })),
    });
    // The pull that stopped on conflicts is no longer waiting once none are left (resolved, or the
    // merge aborted).
    if (state.conflicts.length === 0) resolveNotification(`${PULL_CONFLICTS_KEY}${repoPath}`);
  },

  mergeBranch: async (branchName) => {
    const { repoPath } = get();
    if (!repoPath) return null;
    // Which branch moves is the whole question here, and the answer isn't the one you clicked —
    // so it's confirmed with the direction drawn out, from every caller.
    const target = currentTargetLabel(get);
    const confirmed = await confirmFlow({
      flow: {
        kind: "merge",
        source: branchName,
        target,
        note: translate("confirm.mergeNote", { source: branchName, target }),
      },
      message: translate("confirm.mergeTitle", { source: branchName, target }),
      confirmLabel: translate("confirm.mergeConfirm"),
    });
    if (!confirmed) return null;

    let outcome: import("../types/domain").MergeOutcome | null = null;
    await guarded(set, async () => {
      outcome = await api.mergeBranch(repoPath, branchName);
      await get().refreshAll();
    });
    return outcome;
  },

  resolveConflict: async (relPath, side) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.resolveConflictSide(repoPath, relPath, side);
      await Promise.all([get().refreshMergeState(), get().refreshStatus()]);
    });
  },

  markConflictResolved: async (relPath) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.markConflictResolved(repoPath, relPath);
      await Promise.all([get().refreshMergeState(), get().refreshStatus()]);
    });
  },

  continueOperation: async (message) => {
    const { repoPath } = get();
    if (!repoPath) return;
    beginBusy(repoPath);
    set({ error: null });
    try {
      try {
        await api.continueOperation(repoPath, message);
      } catch (e) {
        if (!hasTag(e, GIT_ERROR.identityMissing)) throw e;
        // The same missing name a commit can hit — this is a commit too.
        if (!(await useGitDialogStore.getState().askIdentity())) return;
        await api.continueOperation(repoPath, message);
      }
    } catch (e) {
      // A rebase that continued into the next conflicting commit stopped again: not a failure, and
      // the banner is already where the user is looking.
      if (stoppedOperation(e)) {
        useToastStore.getState().pushToast(describeError(e), "info");
      } else {
        const text = describeError(e);
        set({ error: text });
        if (!reportCommitFailure(e)) pushErrorToast(text);
      }
    } finally {
      endBusy(repoPath);
    }
    // Either way: a continue that failed half-way (a rebase) has still moved things.
    await get().refreshAll().catch(reportReadFailure);
  },

  abortOperation: async () => {
    const { repoPath, operation } = get();
    if (!repoPath || !operation) return;
    const confirmed = await confirmAction(
      translate("conflicts.abortOperationConfirm", { operation: operationLabel(operation, translate) }),
      true,
      translate("conflicts.abort"),
    );
    if (!confirmed) return;
    await guarded(set, async () => {
      await api.abortOperation(repoPath);
      await get().refreshAll();
    });
  },

  selectCommit: async (id) => {
    const { repoPath } = get();
    // The open file goes with the commit it belonged to. Keeping it would leave the panel showing
    // `src/main.rs` as of the commit you just navigated away from, under a header naming the new
    // one — and the path may not even exist in this commit.
    set({
      selectedCommitId: id,
      commitDiff: [],
      commitDiffLoading: Boolean(repoPath && id),
      selectedCommitPath: null,
      commitFileDiff: null,
      commitFileDiffLoading: false,
    });
    if (!repoPath || !id) return;
    try {
      const commitDiff = await api.getCommitDiff(repoPath, id);
      // The selection is re-read *after* the await and compared against the id this call was made
      // for, because a click on another commit does not cancel this fetch — it only starts a second
      // one, and two fetches of very different sizes finish in whatever order they finish in. Land
      // this one unconditionally and clicking a 400-file merge and then a one-line fix leaves the
      // merge's diff sitting under the fix's header. Whoever selected last owns the panel.
      if (get().selectedCommitId !== id) return;
      set({ commitDiff });
    } finally {
      // In `finally` so a failed fetch clears the flag too: the expanded row would otherwise
      // shimmer for the rest of the session. Guarded the same way, so a superseded call can't
      // switch off a spinner that now belongs to a newer one.
      if (get().selectedCommitId === id) set({ commitDiffLoading: false });
    }
  },

  selectCommitFile: async (path) => {
    const { repoPath, selectedCommitId } = get();
    set({ selectedCommitPath: path, commitFileDiff: null, commitFileDiffLoading: path !== null });
    if (!repoPath || !selectedCommitId || !path) return;
    try {
      const commitFileDiff = await api.getCommitFileDiff(repoPath, selectedCommitId, path);
      // Both halves of the identity are re-checked after the await, for the reason `selectCommit`
      // writes down: clicking down a file list faster than the fetches return would otherwise
      // leave whichever one happened to be slowest on screen under someone else's header.
      const now = get();
      if (now.selectedCommitId !== selectedCommitId || now.selectedCommitPath !== path) return;
      set({ commitFileDiff });
    } finally {
      const now = get();
      if (now.selectedCommitId === selectedCommitId && now.selectedCommitPath === path) {
        set({ commitFileDiffLoading: false });
      }
    }
  },

  stageFile: async (filePath) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.stageFile(repoPath, filePath);
      await get().refreshStatus();
    });
  },

  unstageFile: async (filePath) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.unstageFile(repoPath, filePath);
      await get().refreshStatus();
    });
  },

  stageAll: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.stageAll(repoPath);
      await get().refreshStatus();
    });
  },

  unstageAll: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.unstageAll(repoPath);
      await get().refreshStatus();
    });
  },

  discardFile: async (filePath) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.discardFileChanges(repoPath, filePath);
      await get().refreshStatus();
    });
  },

  discardAll: async () => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.discardAllChanges(repoPath);
      await get().refreshStatus();
    });
  },

  /*
   * The three per-hunk actions, shaped exactly like their whole-file neighbours above: `guarded` for
   * the `busy` interlock and the error toast, then a `refreshStatus` that rebuilds `workingDiff` and
   * `stagedDiff`.
   *
   * That last line is what makes the gutter, the peek and the Changes panel agree afterwards without
   * any of them being told: all three read those two arrays, so one refresh re-colours the markers,
   * re-derives the hunk list the open peek is indexed into, and re-lists the file in the panel. It is
   * also why the peek does not have to raise its own event — the same rule every action in this store
   * already follows.
   *
   * `busy` matters more here than anywhere else in this file, and it is the *only* shared interlock
   * these have: `ChangesPanel`'s own `pending` is local component state, so a click in the editor's
   * gutter bypasses it entirely and could otherwise land in the middle of a `stageAll`.
   */
  stageHunk: async (hunk) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.stageHunk(repoPath, hunk, LIST_DIFF_CONTEXT_LINES);
      await get().refreshStatus();
    });
  },

  unstageHunk: async (hunk) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.unstageHunk(repoPath, hunk, LIST_DIFF_CONTEXT_LINES);
      await get().refreshStatus();
    });
  },

  discardHunk: async (hunk) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.discardHunk(repoPath, hunk, LIST_DIFF_CONTEXT_LINES);
      await get().refreshStatus();
    });
  },

  // The line verbs, on the same `guarded` + `refreshStatus` shape as the hunk ones — the refresh is
  // what re-draws the pane without the lines that moved. They resolve whether the write happened, so
  // the pane can clear its selection only when there is nothing left to act on.
  stageLines: async (selection) => {
    const { repoPath } = get();
    if (!repoPath) return false;
    return guarded(set, async () => {
      await gitApi.stageLines(repoPath, selection);
      await get().refreshStatus();
    });
  },

  unstageLines: async (selection) => {
    const { repoPath } = get();
    if (!repoPath) return false;
    return guarded(set, async () => {
      await gitApi.unstageLines(repoPath, selection);
      await get().refreshStatus();
    });
  },

  discardLines: async (selection) => {
    const { repoPath } = get();
    if (!repoPath) return false;
    return guarded(set, async () => {
      await gitApi.discardLines(repoPath, selection);
      await get().refreshStatus();
    });
  },

  commitChanges: async (message, opts) => {
    const repoPath = opts?.repoPath ?? get().repoPath;
    if (!repoPath) return false;
    // Not `guarded`: that swallows the outcome, and the caller clears the message box on it — a
    // commit that failed used to take the message down with it.
    let committed = false;
    beginBusy(repoPath);
    set({ error: null });
    try {
      const run = () => (opts?.amend ? api.amendCommit(repoPath, message) : api.commitChanges(repoPath, message));
      try {
        await run();
      } catch (e) {
        if (!hasTag(e, GIT_ERROR.identityMissing)) throw e;
        // git has no name or email to sign with. Ask for them — the message is still in the box —
        // and retry once they are saved, instead of showing libgit2's sentence about a config key.
        if (!(await useGitDialogStore.getState().askIdentity())) return false;
        // The form may have been answered with another repository on screen — and may have saved
        // the identity there. Cancel rather than commit into a repository the user has left.
        if (opts?.repoPath && get().repoPath !== repoPath) {
          pushErrorToast(translate("changes.commitCancelledRepo", { repo: repoDisplayName(repoPath) }));
          return false;
        }
        await run();
      }
      committed = true;
      // The lists on screen are the active repository's; re-reading them for a commit made
      // elsewhere would answer for the wrong one.
      if (get().repoPath === repoPath) await get().refreshAll();
      // Another repository's row in the projects panel (`repoSummaryStore`) — told by event, since
      // that store reads this one.
      else touchedElsewhere(repoPath);
      return true;
    } catch (e) {
      const text = describeError(e);
      set({ error: text });
      // A hook that refused, or `git commit` failing, has more to say than a toast holds — the dialog
      // shows all of it, and the message stays in the box for the retry.
      if (!reportCommitFailure(e)) pushErrorToast(text);
      // A refresh that failed after the commit landed still means the commit landed.
      return committed;
    } finally {
      endBusy(repoPath);
    }
  },

  checkoutBranch: async (name) => {
    const { repoPath } = get();
    if (!repoPath) return;
    // A branch can be checked out in one working copy at a time: one another worktree holds is not
    // switched to here (git refuses), it is opened where it is.
    const holder = ((await gitApi.listWorktrees(repoPath).catch(() => [])) ?? []).find((w) => w.branch === name && !w.is_current && !w.prunable);
    if (holder) {
      const open = await confirmAction(translate("branches.heldByWorktree", { name, path: holder.path }), false, translate("branches.openHolder"));
      if (open) {
        const { openPathAsProject, worktreeProjectName } = await import("../lib/openAsProject");
        await openPathAsProject(holder.path, null, holder.is_main ? undefined : worktreeProjectName(holder.path));
      }
      return;
    }
    await checkoutGuarded(set, get, name, () => api.checkoutLocalBranch(repoPath, name));
  },

  checkoutDetached: async (refname) => {
    const { repoPath } = get();
    if (!repoPath) return;
    const confirmed = await confirmFlow({
      flow: {
        kind: "detach",
        source: refname,
        target: translate("statusbar.detachedHead"),
        note: translate("confirm.detachNote"),
      },
      message: translate("confirm.detachTitle", { name: refname }),
      confirmLabel: translate("confirm.detachConfirm"),
    });
    if (!confirmed) return;

    await checkoutGuarded(set, get, refname, () => api.checkoutDetached(repoPath, refname));

    // Detaching leaves no branch marked as head, so the branch list — the place you were just
    // looking — goes quiet and the switch reads as a no-op. Name the commit HEAD landed on.
    const status = get().status;
    if (status?.is_detached && status.head_oid) {
      useToastStore
        .getState()
        .pushToast(translate("checkout.detachedAt", { sha: status.head_oid.slice(0, 7) }), "info");
    }
  },

  checkoutRemoteBranch: async (remoteBranch, alreadyConfirmed = false) => {
    const { repoPath } = get();
    if (!repoPath) return;
    // Everything after the remote name: `origin/feature/x` tracks a local `feature/x`.
    const local = remoteBranch.split("/").slice(1).join("/") || remoteBranch;
    if (!alreadyConfirmed) {
      const confirmed = await confirmFlow({
        flow: {
          kind: "checkout",
          source: remoteBranch,
          target: local,
          note: translate("confirm.checkoutRemoteNote", { local }),
        },
        message: translate("confirm.checkoutRemoteTitle", { name: remoteBranch }),
        confirmLabel: translate("confirm.checkoutRemoteConfirm"),
      });
      if (!confirmed) return;
    }
    await checkoutGuarded(set, get, remoteBranch, async () => {
      await api.checkoutRemoteTracking(repoPath, remoteBranch);
    });
  },

  trackRemoteBranch: async (remoteBranch) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      const local = await api.trackRemoteBranch(repoPath, remoteBranch);
      await get().refreshBranches();
      // Nothing on screen moves except one new row in a list the user may not be looking at —
      // this modal's local group can be scrolled past — so the toast is what says it worked.
      useToastStore.getState().pushToast(translate("branchModal.broughtLocal", { name: local }), "success");
    });
  },

  createBranch: async (name, startPoint) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.createBranch(repoPath, name, startPoint);
      await get().refreshBranches();
    });
  },

  deleteBranch: async (name, isRemote) => {
    const { repoPath } = get();
    if (!repoPath) return;
    // Counted before asking, because the number *is* the question. The delete itself is always
    // `-D`, so this is the only place "not fully merged" gets said: commits that neither HEAD nor
    // the branch's upstream has, which go with the branch. A count that cannot be read falls back to
    // the ordinary note rather than blocking the delete.
    const unmerged = isRemote ? 0 : await api.branchUnmergedCount(repoPath, name).catch(() => 0);
    // A branch checked out in a linked worktree cannot go while the worktree stands (git refuses
    // with "current HEAD of a linked repository"): the worktree goes first, said up front.
    const holder = isRemote
      ? undefined
      : ((await gitApi.listWorktrees(repoPath).catch(() => [])) ?? []).find((w) => !w.is_main && w.branch === name && !w.prunable);
    const baseNote =
      unmerged === 0
        ? translate("confirm.deleteBranchNote")
        : unmerged === 1
          ? translate("confirm.deleteBranchUnmergedNoteOne")
          : translate("confirm.deleteBranchUnmergedNote", { n: String(unmerged) });
    const note = holder ? `${translate("confirm.deleteBranchWorktreeNote", { path: holder.path })} ${baseNote}` : baseNote;
    const confirmed = await confirmFlow({
      flow: {
        kind: "branch-delete",
        source: name,
        target: translate("confirm.deleteBranchTarget"),
        note,
      },
      message: translate("confirm.deleteBranchTitle", { name }),
      confirmLabel: translate("confirm.deleteBranchConfirm"),
      danger: true,
    });
    if (!confirmed) return;
    if (holder) {
      try {
        await gitApi.removeWorktree(repoPath, holder.path, false);
      } catch (e) {
        if (!hasTag(e, GIT_ERROR.worktreeDirty)) {
          useToastStore.getState().pushToast(String(e), "error");
          return;
        }
        const force = await confirmAction(translate("worktrees.removeDirtyConfirm", { path: holder.path }), true, translate("worktrees.removeForce"));
        if (!force) return;
        await gitApi.removeWorktree(repoPath, holder.path, true);
      }
    }
    await guarded(set, async () => {
      await api.deleteBranch(repoPath, name, isRemote);
      await get().refreshBranches();
    });
  },

  setBranchLocked: async (name, locked) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.setBranchLocked(repoPath, name, locked);
      await get().refreshBranches();
    });
  },

  setRemoteUrl: async (name, url) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.setRemoteUrl(repoPath, name, url);
      await get().refreshRemotes();
    });
  },

  addRemote: async (name, url) => {
    const { repoPath } = get();
    if (!repoPath) return false;
    return guarded(set, async () => {
      await api.addRemote(repoPath, name, url);
      await get().refreshRemotes();
    });
  },

  removeRemote: async (name) => {
    const { repoPath } = get();
    if (!repoPath) return;
    const confirmed = await confirmAction(
      translate("sidebar.removeRemoteConfirm", { name }),
      true,
      translate("sidebar.removeRemote"),
    );
    if (!confirmed) return;
    await guarded(set, async () => {
      await api.removeRemote(repoPath, name);
      // Its remote-tracking branches went with it, and every upstream that pointed at it.
      await Promise.all([get().refreshRemotes(), get().refreshBranches()]);
    });
  },

  undoCommit: async (commitId) => {
    const { repoPath, commits } = get();
    if (!repoPath) return;
    const commit = commits.find((c) => c.id === commitId);
    if (!commit || commit.parent_ids.length === 0) return;
    await guarded(set, async () => {
      await api.resetToCommit(repoPath, commit.parent_ids[0], "mixed");
      await get().refreshAll();
    });
  },

  stashSave: async (message, includeUntracked = false) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.stashSave(repoPath, message, includeUntracked);
      await get().refreshAll();
    });
  },

  // Apply, pop and drop all write to the working tree or throw stashed work away, so each is
  // confirmed here rather than at the button — viewing and renaming a stash change nothing and
  // stay immediate.
  stashApply: async (index) => {
    const { repoPath } = get();
    if (!repoPath) return;
    if (!(await confirmStashAction(get, "apply", index))) return;
    await guarded(set, async () => {
      await api.stashApply(repoPath, index);
      await get().refreshStatus();
    });
  },

  stashPop: async (index) => {
    const { repoPath } = get();
    if (!repoPath) return;
    if (!(await confirmStashAction(get, "pop", index))) return;
    await guarded(set, async () => {
      await api.stashPop(repoPath, index);
      await get().refreshAll();
    });
  },

  stashDrop: async (index) => {
    const { repoPath } = get();
    if (!repoPath) return;
    if (!(await confirmStashAction(get, "drop", index))) return;
    await guarded(set, async () => {
      await api.stashDrop(repoPath, index);
      await get().refreshStashes();
    });
  },

  renameStash: async (index, newMessage) => {
    const { repoPath } = get();
    if (!repoPath) return;
    await guarded(set, async () => {
      await api.renameStash(repoPath, index, newMessage);
      await get().refreshStashes();
    });
  },

  fetch: async (options) => {
    const { repoPath } = get();
    if (!repoPath || remoteRunning(repoPath)) return;
    const auto = !!options?.auto;
    // `auto` is the timer's fetch: silent, so no progress UI and nothing for the stop button.
    beginRemote(set, get, repoPath, "fetch", { silent: auto });
    // Captured before the work: a fetch is the one remote op that also runs on a timer, so by the
    // time it lands the user may well be looking at a different repository than the one it was for
    // — and, just as often, at a different workspace.
    const where = notificationDetail(get());
    const workspaceId = repoWorkspaceId(get());
    const before = headBehind(get().branches);
    try {
      await api.gitFetch(repoPath);
      // Only the fetch somebody asked for: the timed one is `silentFetch` and would drown the rest.
      trackUsage("git", "fetch", {}, workspaceId, repoFromArgs({ repoPath }));
      autoFetchFailing.delete(repoPath);
      if (get().repoPath === repoPath) await get().refreshBranches();
      else touchedElsewhere(repoPath);
      await reportUpstream(get, repoPath, before, workspaceId);
    } catch (e) {
      if (wasCancelled(e)) {
        if (!auto) toastCancelled();
        return;
      }
      // The timer's fetch says it once — see `autoFetchFailing`.
      const alreadyReported = autoFetchFailing.has(repoPath);
      autoFetchFailing.add(repoPath);
      if (auto && alreadyReported) return;
      const message = describeError(e);
      set({ error: message });
      if (auto) {
        // Nobody clicked anything: no toast, one row that regroups with the next time it breaks.
        notify({
          source: "git",
          titleKey: "notifications.gitFetchFailing",
          status: "warning",
          detail: where,
          key: `fetchFailing:${repoPath}`,
          target: gitTarget(repoPath),
          workspaceId,
        });
        return;
      }
      pushErrorToast(message);
      notify({
        source: "git",
        titleKey: "notifications.gitFetchFailed",
        status: "error",
        detail: where,
        target: gitTarget(repoPath),
        seenHere: repoOnScreen(get, repoPath),
        workspaceId,
      });
    } finally {
      endRemote(set, repoPath);
    }
  },

  fetchSilently: async () => {
    // A previous background fetch that has already handed the status bar back but has not come
    // home — see `silentFetchStartedAt`.
    if (silentFetchStartedAt !== null && Date.now() - silentFetchStartedAt < SILENT_FETCH_LOCK_MS) {
      return;
    }
    const { repoPath } = get();
    if (!repoPath || remoteRunning(repoPath)) return;
    silentFetchStartedAt = Date.now();
    const before = headBehind(get().branches);
    // Through the same `remoteOp` mutex as the other three rather than around it. Two `git`
    // processes on one working copy contend for the same ref lockfiles, and the one that would
    // lose that race here is a pull the user is watching — so a background fetch waits its turn
    // exactly like the timed one already does, and what makes it *silent* is everything below.
    beginRemote(set, get, repoPath, "fetch", { silent: true });

    // …but it does not get to hold that turn forever. `git fetch` against a host that is neither
    // reachable nor refusing — a VPN that dropped, a server behind a black hole — sits in a TCP
    // connect with no deadline of its own, and until this change nothing reached the remote
    // unless the user asked it to. Now that arriving anywhere fetches, a single hung process
    // would leave Pull and Push greyed out for the rest of the session, with nothing on screen
    // saying why. So the lock is given up on a timer whether or not `git` has come back.
    //
    // Only the *lock* is released — the fetch itself is left to finish or die on its own, and
    // `backgroundFetch` will not start another while it is still out there. Releasing early costs
    // at worst the ref-lock contention described above, in the one case where the alternative is
    // a window whose remote buttons never come back.
    let released = false;
    const release = () => {
      // Whoever gets here first wins, and only while the lock is still the one this took: past
      // the timeout it may already belong to a pull the user started in the meantime, and
      // clearing that would re-enable the buttons underneath their own running operation.
      if (released) return;
      released = true;
      const run = remoteRuns.get(repoPath);
      if (run?.op === "fetch" && run.silent) endRemote(set, repoPath);
    };
    const watchdog = setTimeout(release, SILENT_FETCH_LOCK_MS);

    try {
      // A repository with no remote has nothing to fetch from, and this runs often enough that
      // spawning `git fetch origin` to be told so on every click is worth one local read to
      // avoid. Read lazily rather than from the state captured above: this fires alongside the
      // `refreshAll` that a repository switch starts, so the list has usually not landed yet.
      if (get().remotes.length === 0) await get().refreshRemotes();
      if (get().remotes.length === 0 || get().repoPath !== repoPath) return;
      await api.gitFetch(repoPath);
      // The remote answered: the next timed failure is news again.
      autoFetchFailing.delete(repoPath);
      // Switching repository is one of the things that *starts* a background fetch, so landing
      // back here for a repo the user has already left is ordinary rather than exceptional —
      // and `refreshBranches` reads whatever `repoPath` is now, which would file the new
      // repository's branches as this fetch's answer.
      if (get().repoPath !== repoPath) return;
      await get().refreshBranches();
      await reportUpstream(get, repoPath, before, repoWorkspaceId(get()));
    } catch {
      // Swallowed on purpose, and the whole difference from `fetch` above. Nobody aimed this at
      // the remote — it came from opening a menu — so a laptop on a train would otherwise answer
      // every click with a toast about a host it cannot reach, and fill the bell with the same
      // failure a hundred times over. The ahead/behind counts simply stay as they were.
    } finally {
      clearTimeout(watchdog);
      release();
      silentFetchStartedAt = null;
    }
  },

  pull: async () => {
    const { repoPath } = get();
    if (!repoPath || remoteRunning(repoPath)) return;
    beginRemote(set, get, repoPath, "pull");
    const where = notificationDetail(get());
    const workspaceId = repoWorkspaceId(get());
    try {
      const outcome = await runPull(set, get, repoPath, () => api.gitPull(repoPath), () =>
        // A pull that lands after a switch re-reads the repository it was for, not the one shown.
        get().repoPath === repoPath ? get().refreshAll() : Promise.resolve(touchedElsewhere(repoPath)),
      );
      reportPull(get, repoPath, outcome, where, workspaceId);
    } finally {
      endRemote(set, repoPath);
    }
  },

  fetchBranch: async (name) => {
    const { repoPath } = get();
    if (!repoPath || remoteRunning(repoPath)) return;
    beginRemote(set, get, repoPath, "fetch", { branch: name });
    const detail = branchNotificationDetail(get(), name);
    const workspaceId = repoWorkspaceId(get());
    const before = headBehind(get().branches);
    try {
      await api.gitFetchBranch(repoPath, name);
      if (get().repoPath === repoPath) await get().refreshBranches();
      else touchedElsewhere(repoPath);
      // Like `fetch`: no "fetched" row — the branch list already moved in front of the user.
      await reportUpstream(get, repoPath, before, workspaceId);
    } catch (e) {
      if (wasCancelled(e)) {
        toastCancelled();
        return;
      }
      const message = describeError(e);
      set({ error: message });
      const onScreen = repoOnScreen(get, repoPath);
      if (onScreen) pushErrorToast(message);
      notify({
        source: "git",
        titleKey: "notifications.gitFetchFailed",
        status: "error",
        detail,
        target: gitTarget(repoPath),
        seenHere: onScreen,
        workspaceId,
      });
    } finally {
      endRemote(set, repoPath);
    }
  },

  pullBranch: async (name) => {
    const { repoPath } = get();
    if (!repoPath || remoteRunning(repoPath)) return;
    // Read before the work, because the answer decides how much has to be reloaded afterwards and
    // the pull itself can change it.
    const isHead = get().branches.some((b) => b.name === name && b.is_head);
    beginRemote(set, get, repoPath, "pull", { branch: name });
    const detail = branchNotificationDetail(get(), name);
    const workspaceId = repoWorkspaceId(get());
    try {
      const outcome = await runPull(
        set,
        get,
        repoPath,
        () => api.gitPullBranch(repoPath, name),
        // Pulling the branch you are standing on rewrites the working tree, so everything the
        // screen shows is stale. Any other branch only moved a ref: the list is the whole change.
        () =>
          get().repoPath !== repoPath
            ? Promise.resolve(touchedElsewhere(repoPath))
            : isHead
              ? get().refreshAll()
              : get().refreshBranches(),
      );
      reportPull(get, repoPath, outcome, detail, workspaceId);
    } finally {
      endRemote(set, repoPath);
    }
  },

  push: async (setUpstream = false, opts) => {
    const { repoPath } = get();
    if (opts?.repoPath && opts.repoPath !== repoPath) {
      pushErrorToast(translate("changes.pushCancelledRepo", { repo: repoDisplayName(opts.repoPath) }));
      return;
    }
    if (!repoPath || remoteRunning(repoPath)) return;
    beginRemote(set, get, repoPath, "push");
    const where = notificationDetail(get());
    const workspaceId = repoWorkspaceId(get());
    try {
      const outcome = await runPush(set, get, repoPath, setUpstream);
      // Declining the URL or the force push is the user's answer, not a failure worth filing.
      if (outcome === "cancelled") return;
      const ok = outcome === "pushed";
      // Publishing a branch and pushing to one it already tracks are different enough events that
      // the notification names them differently — the first created something upstream.
      // The user clicked it: on screen, the counters and (for a failure) the toast already answered.
      notify({
        source: "git",
        titleKey: setUpstream
          ? ok
            ? "notifications.gitPublished"
            : "notifications.gitPublishFailed"
          : ok
            ? "notifications.gitPushed"
            : "notifications.gitPushFailed",
        status: ok ? "success" : "error",
        detail: where,
        target: gitTarget(repoPath),
        seenHere: repoOnScreen(get, repoPath),
        workspaceId,
      });
    } finally {
      endRemote(set, repoPath);
    }
  },

  applyRemoteProgress: (event) => {
    // Silent or not is the run's own, in the repository the meter is for — not whatever the
    // repository on screen happens to be doing.
    const run = remoteRuns.get(event.repoPath);
    const silent = run ? run.silent : event.repoPath === get().repoPath && get().remoteOpSilent;
    if (silent) return;
    set((s) => ({ remoteProgress: reduceRemoteProgress(s.remoteProgress, event) }));
  },

  cancelRemoteOp: async () => {
    // The store's fields are the shown repository's run (see `remoteRuns`), which is the one the
    // stop button is drawn for.
    const { repoPath, remoteOp, remoteOpSilent } = get();
    if (!repoPath || !remoteOp || remoteOpSilent) return;
    // Rejects the running call with `GIT_REMOTE: cancelled`, which its own catch settles quietly.
    await api.gitCancelRemoteOp(repoPath).catch(() => []);
  },
}));

// «Pull» on the "new commits upstream" row. The row may be for a repository that is not on screen:
// it is brought forward first, and pulled only once it is the one shown — the store's pull acts on
// the shown repository, and pulling another one blind would be a surprise.
registerNotificationAction(GIT_PULL_ACTION, async (item, action) => {
  const path = action.data?.repoPath;
  if (!path) return;
  if (useRepoStore.getState().repoPath !== path) await followNotification(item);
  if (useRepoStore.getState().repoPath === path) await useRepoStore.getState().pull();
});
