import type { ContextSource, EditorContextPayload } from "../editorContext";
import type { EngineCompaction } from "../engineCompaction";
import type { ChatSubagents } from "../chatSubagents";
import { invoke } from "./invoke";
import type {
  ToolInstallResult,
  ToolStatus,
  UsageEvent,
  UsageReport,
  UsageRawRow,
  ActivityLogEntry,
  AdoProject,
  AdoRepo,
  BoardWorkItem,
  AgentChain,
  ChainReviewInfo,
  ParkedChain,
  AgentProject,
  AgentTask,
  AgentTaskStatus,
  AutoLinkResult,
  ChainClaim,
  StepCheck,
  ChainDetail,
  ChainStepBrief,
  ChainTemplate,
  NewChainStep,
  NewStoryWorkItem,
  UsageStats,
  QuotaReport,
  PowerStatus,
  SystemLoad,
  BranchInfo,
  ChatConversationSummary,
  CommitInfo,
  CommitPage,
  TagInfo,
  FileBlame,
  FileDiffInfo,
  FileEntry,
  GatedChain,
  HarvestOutcome,
  EffectiveIdentity,
  GitIdentity,
  WorkItem,
  HunkRef,
  DiscardOutcome,
  FpSuppression,
  JobHistoryEntry,
  JobLog,
  MergeOutcome,
  OperationState,
  PullMode,
  NewProject,
  PrActionOutcome,
  PrCommentThread,
  PrDecision,
  PrDescriptionDraft,
  PrLinkActionOutcome,
  PrLinkResolution,
  Project,
  RemovedProject,
  PipelineAvailability,
  PipelineRun,
  PipelineRunDetail,
  PullRequestSummary,
  RemoteInfo,
  RepoStatusInfo,
  ReviewContext,
  SecretHit,
  ShellProfile,
  StashInfo,
  AdoWiki,
  AdoWikiPage,
  BoardItemType,
  BoardProvider,
  MondayBoardSchema,
  AdoClassificationNode,
  QuestionAnswer,
  StoryBatch,
  StoryBatchCounts,
  StoryBatchDetail,
  StoryBatchPrompt,
  StoryDraft,
  StoryPublishOutcome,
  StorySourceKind,
  Bench,
  BenchTab,
  BenchTerminal,
  TerminalAgent,
  ResumedTerminal,
  TerminalOpened,
  ThreadCloseOutcome,
  Requirement,
  ReviewRunDetail,
  ReviewRunSummary,
  Workspace,
  WorkspaceActivityEntry,
  WorkspaceAgent,
  WorkspaceSkill,
  WorkItemKind,
  WorkItemRef,
  WorkItemReviewResult,
  WorkItemReviewRow,
  WorkItemReviewStage,
} from "../../types/domain";
import type {
  AdoWikiPageDetail,
  AdoWikiPageRef,
  BoardItemRef,
  DocPage,
  DocResult,
  DocScope,
  RemoteActivity,
  RemoteDevice,
  RemoteNotice,
  RemoteTerminal,
  RemoteStatus,
  TurnUsage,
} from "../../types/domain";
import type { FindingLocation } from "../parseAnalysis";

// ---------- app lifecycle ----------

export const quitApp = () => invoke<void>("quit_app");

/** The main window saying it answers `app:quit-requested` (or, unloading, that it no longer
 *  does). See `quit_guard.rs` and `lib/quitGuard.ts`. */
export const quitGuardArm = (armed: boolean) => invoke<void>("quit_guard_arm", { armed });
/** "Heard the question" — sent before anything else, so a busy window is not taken for a frozen one. */
export const quitGuardAck = () => invoke<void>("quit_guard_ack");
/** The user chose to stay. */
export const quitGuardCancel = () => invoke<void>("quit_guard_cancel");
/** Ends the app for real: nothing was unsaved, or the user saved it or chose to lose it. */
export const quitAppConfirmed = () => invoke<void>("quit_app_confirmed");
/** The shell rendered: the boot watchdog's all-clear. Idempotent. See `boot_guard.rs`. */
export const bootReady = () => invoke<void>("boot_ready");

export const resetAppData = () => invoke<void>("reset_app_data");

/** What the app cannot do without: `git` on `PATH`, and three writable data directories. Called
 *  once per installation — see `requirementsStore` for the flag that keeps it that way. */
export const checkRequirements = () => invoke<Requirement[]>("check_requirements");

/** External tools and install routes. The check may read a login shell. */
export const toolSetupStatus = () => invoke<ToolStatus[]>("tool_setup_status");
/** Installs one with the command from `tool_setup.rs`; output streams as `tool-setup:progress`. */
export const toolSetupInstall = (id: string) => invoke<ToolInstallResult>("tool_setup_install", { id });
/** Where tool `id` lives, chosen by hand (`null` forgets it); answers every tool's status. */
export const toolSetupSetPath = (id: string, path: string | null) =>
  invoke<ToolStatus[]>("tool_setup_set_path", { id, path });

/** Settings › Estadísticas: a batch of counters, the context backend events go to, the report,
 *  the raw rows for «Exportar», and clearing a scope. `null` workspace/repo = all of them. */
export const usageRecord = (events: UsageEvent[]) => invoke<void>("usage_record", { events });
export const usageSetContext = (workspaceId: string | null, repo: string | null) =>
  invoke<void>("usage_set_context", { workspaceId, repo });
export const usageReport = (workspaceId: string | null, repo: string | null, days: number | null) =>
  invoke<UsageReport>("usage_report", { workspaceId, repo, days });
export const usageRows = (workspaceId: string | null, repo: string | null, days: number | null) =>
  invoke<UsageRawRow[]>("usage_rows", { workspaceId, repo, days });
export const usageClear = (workspaceId: string | null, repo: string | null) =>
  invoke<number>("usage_clear", { workspaceId, repo });

/** Where this install keeps its files, and whether the v1.19 layout change went cleanly. */
export type LayoutStatus = {
  /** `false` only when the app cannot be trusted to hold data. `LayoutNotice` blocks on it. */
  ok: boolean;
  /** `fresh` | `already` | `migrated` | `notPersistent` | `unknownOccupant` | `previouslyFailed`
   *  | `failed` | `sharedAccount`. Doubles as the translation-key fragment. */
  kind: string;
  /** The machine's own words, untranslated. Rendered verbatim, like `Requirement.detail`. */
  detail: string;
  stateDir: string;
  cacheDir: string;
  userDir: string;
  legacyDir: string;
  /** Pre-migration copies of the database still on disk, and their total size. */
  legacyCopies: string[];
  legacyCopyBytes: number;
};

/** The single source of truth for the app's directories.
 *
 *  Before this existed, the settings screen answered the same question by reproducing `paths.rs`'s
 *  platform branch in TSX — `platform === "windows" ? "C:\\CodeFlow" : "~/CodeFlow"` — a guess
 *  that happened to be right and would have gone on being displayed confidently after the v1.19
 *  layout change made it wrong. Ask the backend; it is the only thing that knows. */
export const appPaths = () => invoke<LayoutStatus>("app_paths");

/** Deletes the pre-migration copy of the database left in the old directory. Answers with the bytes
 *  freed. Never automatic: while that file exists, an unwanted migration is undone with a rename. */
export const deleteLegacyData = () => invoke<number>("delete_legacy_data");

/** Clears a recorded migration failure so the next launch tries again. Does not restart. */
export const retryLayoutMigration = () => invoke<void>("retry_layout_migration");

/** Records that this user was the only person using CodeFlow on this machine, releasing the
 *  shared-root check. A person has to answer this: nothing in the data can tell "two Windows
 *  accounts shared this folder" from "this PC has a second account that never opened CodeFlow". */
export const acknowledgeSharedRoot = () => invoke<void>("acknowledge_shared_root");

// ---------- workspaces / projects ----------

export const pickFolder = () => invoke<string | null>("pick_folder");

/** One git repository found inside a picked folder. */
export interface FoundRepo {
  name: string;
  path: string;
  /** Its `origin` (or first remote), read while scanning — what says whether this is a repository
   *  the workspace already holds somewhere else. `null` when it has no remote. */
  remote_url: string | null;
}

/** What a picked folder turned out to be — see `scan_folder`. */
export interface FolderScan {
  /** The folder is itself a repository root. */
  is_repo: boolean;
  /** The picked folder's own remote, when `is_repo`. Same thing `FoundRepo` carries, for the
   *  folder that is a repository itself rather than one holding them. */
  remote_url: string | null;
  /** Repositories directly inside it, one level down and no further. */
  repos: FoundRepo[];
  empty: boolean;
  /** The folder had more entries than the scan looks at, and the rest were skipped. */
  truncated: boolean;
}

/** Asks what a picked folder actually is before anything is registered against it. Bounded on
 *  purpose: it stats one level and stops. */
export const scanFolder = (path: string) => invoke<FolderScan>("scan_folder", { path });

/** What is wrong with a set of repository folders. See [`projectPathHealth`]. */
export interface ProjectPathHealth {
  /** Paths with no folder at them any more. */
  missing: string[];
  /** Paths whose folder is there but is no longer a git repository — its `.git` is gone. */
  not_a_repo: string[];
}

/**
 * Of these repository folders, the ones that are broken, and how.
 *
 * `local_path` is written once, when a project is added, and two different things can have
 * happened to it since: the folder was moved or deleted, or the folder is still there and its
 * `.git` is not. They are separate lists because they are separate offers — a folder that is gone
 * can only be taken off the list, one that stopped being a repository can also be initialised
 * again. Answers with the broken paths only, so the common case — everything healthy — is two
 * empty arrays rather than a parallel list of verdicts.
 *
 * Asked in one call for the whole list on purpose: this runs on window focus, and twenty round
 * trips per focus is twenty chances to stat a dead network mount one after another.
 */
export const projectPathHealth = (paths: string[]) =>
  invoke<ProjectPathHealth>("project_path_health", { paths });

/**
 * Creates a git repository in a folder that has stopped being one.
 *
 * Only ever called for a path [`projectPathHealth`] reported under `not_a_repo`; the backend
 * refuses a folder that is already a repository rather than reinitialising it, so a stale verdict
 * fails loudly instead of touching a live checkout.
 */
export const initRepository = (repoPath: string) =>
  invoke<void>("init_repository", { repoPath });

/** Why an incoming repository is the one the workspace already holds: literally the same folder,
 *  or a different folder cloned from the same remote. */
export type DuplicateReason = "path" | "remote";

/** The project already in the workspace that *is* the repository being added. */
export interface DuplicateProject {
  id: string;
  name: string;
  /** Where the copy already in the workspace lives — the point being that it is somewhere other
   *  than where the user is adding from. */
  local_path: string;
  reason: DuplicateReason;
}

/** A repository about to be added: where it is (or, for a clone, where it will be) and the remote
 *  it points at, for whichever of the two the caller knows first. */
export interface RepoCandidate {
  path: string;
  remote_url: string | null;
}

/**
 * For each candidate, the project of this workspace that already is that repository — `null` at
 * the positions with no match, lined up with what was asked.
 *
 * A workspace holds a repository once, and that is decided on the repository's *identity* rather
 * than its path: the same repository imported from `~/dev/api` and cloned into CodeFlow's own
 * `repos/api` is two folders and one repository. Ask before adding, so the refusal can name where
 * the copy already is — and, for a clone, before anything is downloaded.
 */
export const findDuplicateProjects = (workspaceId: string, candidates: RepoCandidate[]) =>
  invoke<(DuplicateProject | null)[]>("find_duplicate_projects", { workspaceId, candidates });

/** The default clone destination and the separator to append a name with.
 *
 *  The separator is sent rather than inferred: this used to build the path as `${baseDir}/${name}`,
 *  a forward slash onto a root that on Windows is `C:\\CodeFlow\\repos`, producing a mixed path
 *  that then lived in `projects.local_path` forever. */
export const defaultCloneDir = () =>
  invoke<{ root: string; separator: string }>("default_clone_dir");

export const createWorkspace = (name: string, icon: string, color: string) =>
  invoke<Workspace>("create_workspace", { name, icon, color });

export const listWorkspaces = () => invoke<Workspace[]>("list_workspaces");

/** Writes the order the workspaces are shown in. `ids` is the whole list, in order. */
export const reorderWorkspaces = (ids: string[]) => invoke<void>("reorder_workspaces", { ids });

export const deleteWorkspace = (id: string) => invoke<void>("delete_workspace", { id });

export const updateWorkspaceColor = (id: string, color: string) =>
  invoke<void>("update_workspace_color", { id, color });

export const renameWorkspace = (id: string, name: string) => invoke<void>("rename_workspace", { id, name });

/** `"initials"` or one of `WORKSPACE_ICONS` — see `WorkspaceGlyph`. */
export const updateWorkspaceIcon = (id: string, icon: string) => invoke<void>("update_workspace_icon", { id, icon });

/** The name a project is shown under; the folder keeps its own. */
export const renameProject = (id: string, name: string) => invoke<void>("rename_project", { id, name });

/** One line per repository for the projects panel — `git::summary`. */
export interface RepoSummary {
  path: string;
  branch: string | null;
  detached: boolean;
  changed: number;
  conflicted: number;
  ahead: number | null;
  behind: number | null;
  error: string | null;
}

export const repoSummaries = (paths: string[]) => invoke<RepoSummary[]>("repo_summaries", { paths });

export const createProject = (input: NewProject) => invoke<Project>("create_project", { input });

export const listProjects = (workspaceId: string) =>
  invoke<Project[]>("list_projects", { workspaceId });

export const getProject = (id: string) => invoke<Project | null>("get_project", { id });

/** Removes a repository from CodeFlow. Its chats stay, listed by {@link listRemovedProjects}. */
export const deleteProject = (id: string) => invoke<void>("delete_project", { id });

/** The repositories removed from a workspace whose chats are still kept, newest removal first. */
export const listRemovedProjects = (workspaceId: string) =>
  invoke<RemovedProject[]>("list_removed_projects", { workspaceId });

/** Writes the order the workspace's repositories are shown in. `ids` is the whole list, in order. */
export const reorderProjects = (workspaceId: string, ids: string[]) =>
  invoke<void>("reorder_projects", { workspaceId, ids });

export const moveProjectToWorkspace = (id: string, workspaceId: string) =>
  invoke<void>("move_project_to_workspace", { id, workspaceId });

export const updateProjectColor = (id: string, color: string) =>
  invoke<void>("update_project_color", { id, color });

// ---------- git: read ----------

export const getStatus = (repoPath: string) => invoke<RepoStatusInfo>("get_status", { repoPath });

/**
 * One page of history, and whether there is more behind it — a hard cap with no "load more" is a
 * history that silently stops.
 */
export const listCommitsPage = (
  repoPath: string,
  allRefs: boolean,
  skip: number,
  limit: number,
  filter: import("../commitFilter").LogFilter | null = null,
) => invoke<CommitPage>("list_commits_page", { repoPath, allRefs, skip, limit, filter });

/** Two revisions compared tree to tree; with `file`, that path alone at full context. */
export const getRevisionsDiff = (repoPath: string, from: string, to: string, file: string | null = null) =>
  invoke<FileDiffInfo[]>("get_revisions_diff", { repoPath, from, to, file });

/** One commit as a `git am`-able patch (`git format-patch -1 --stdout`). */
export const formatPatch = (repoPath: string, oid: string) => invoke<string>("format_patch", { repoPath, oid });

export const renameBranch = (repoPath: string, name: string, newName: string) =>
  invoke<void>("rename_branch", { repoPath, name, newName });

/** One line of an interactive rebase, oldest commit first. */
export interface RebaseStep {
  action: "pick" | "reword" | "squash" | "fixup" | "drop";
  oid: string;
  message?: string | null;
}

/** The commits a rebase from `base` would replay (`base..HEAD`), oldest first. */
export const rebasePlan = (repoPath: string, base: string) =>
  invoke<(CommitInfo & { message: string })[]>("rebase_plan", { repoPath, base });

export const rebaseInteractive = (repoPath: string, base: string, steps: RebaseStep[]) =>
  invoke<void>("rebase_interactive", { repoPath, base, steps });

/** `git rebase <upstream>` on the checked-out branch. */
export const rebaseOnto = (repoPath: string, upstream: string) => invoke<void>("rebase_onto", { repoPath, upstream });

/** Commits that touched one path, newest first. The complement of blame. */
export const fileHistory = (repoPath: string, relPath: string, limit: number) =>
  invoke<CommitInfo[]>("file_history", { repoPath, relPath, limit });

/** The last commit's message, so the amend dialog opens on it rather than on an empty box. */
export const headCommitMessage = (repoPath: string) =>
  invoke<string>("head_commit_message", { repoPath });

/** Replaces the last commit. The author and their date are preserved; the committer becomes you. */
export const amendCommit = (
  repoPath: string,
  message: string,
  authorName?: string | null,
  authorEmail?: string | null,
) => invoke<string>("amend_commit", { repoPath, message, authorName, authorEmail });

/** Applies the inverse of a commit and commits it. Refuses on a dirty tree. */
export const revertCommit = (
  repoPath: string,
  oid: string,
  authorName?: string | null,
  authorEmail?: string | null,
) => invoke<string>("revert_commit", { repoPath, oid, authorName, authorEmail });

/** Applies a commit from elsewhere on top of HEAD. `commitNow: false` leaves it staged. */
export const cherryPickCommit = (
  repoPath: string,
  oid: string,
  commitNow: boolean,
  authorName?: string | null,
  authorEmail?: string | null,
) => invoke<string>("cherry_pick_commit", { repoPath, oid, commitNow, authorName, authorEmail });

export const listTags = (repoPath: string) => invoke<TagInfo[]>("list_tags", { repoPath });

/** An empty `message` makes it a lightweight tag; anything else makes it annotated. */
export const createTag = (
  repoPath: string,
  name: string,
  oid: string,
  message: string,
  authorName?: string | null,
  authorEmail?: string | null,
) => invoke<void>("create_tag", { repoPath, name, oid, message, authorName, authorEmail });

export const deleteTag = (repoPath: string, name: string) =>
  invoke<void>("delete_tag", { repoPath, name });

export const listUnpushedCommits = (repoPath: string) =>
  invoke<CommitInfo[]>("list_unpushed_commits", { repoPath });

export const listBranches = (repoPath: string) => invoke<BranchInfo[]>("list_branches", { repoPath });

export const listStashes = (repoPath: string) => invoke<StashInfo[]>("list_stashes", { repoPath });

/** Every changed file, with `contextLines` of surrounding context per hunk.
 *
 * Omitting `contextLines` keeps the historical behaviour — near-unlimited context, i.e. the whole
 * file — which is what `reconstructSides` in `../diffText` needs to rebuild both sides of a file
 * from hunks alone. That is expensive: on a working tree with a few large touched files it turns
 * ~19 KB of real `git diff` into ~1.8 MB of JSON, because every line crosses IPC as two heap
 * strings. Callers that only need to *list* what changed should pass a small number and reach for
 * `getFileDiff` when the user actually opens a file.
 */
export const getWorkingDiff = (repoPath: string, contextLines?: number) =>
  invoke<FileDiffInfo[]>("get_working_diff", { repoPath, contextLines });

export const getStagedDiff = (repoPath: string, contextLines?: number) =>
  invoke<FileDiffInfo[]>("get_staged_diff", { repoPath, contextLines });

/** One file's diff at full context — the counterpart to a narrow `getWorkingDiff`/`getStagedDiff`.
 *
 * Split view, the editor's diff tab and an expanded row in Changes all reconstruct the two file
 * texts from hunks, so they need every line. Asking for one path keeps that whole-file cost to the
 * file being looked at instead of paying it for the entire changeset on every watcher tick.
 * Resolves to `null` when the path has no diff on that side.
 */
/** `ignoreWhitespace`: `git diff -w` — a diff to read, not to stage lines from. */
export const getFileDiff = (repoPath: string, path: string, staged: boolean, ignoreWhitespace = false) =>
  invoke<FileDiffInfo | null>("get_file_diff", { repoPath, path, staged, ignoreWhitespace });

/** A file at a revision (`HEAD`, a branch, a commit), or `null` when it is not there. */
export const fileAtRevision = (repoPath: string, revision: string, path: string) =>
  invoke<string | null>("file_at_revision", { repoPath, revision, path });

export const getCommitDiff = (repoPath: string, oid: string) =>
  invoke<FileDiffInfo[]>("get_commit_diff", { repoPath, oid });

/** One file's change in one commit, against that commit's first parent, at full context — what
 * clicking through from a blame annotation opens side by side.
 *
 * Not `getCommitDiff(...).find(...)`: that one returns every file the commit touched, and returns
 * them at three lines of context, which is not enough for `reconstructSides` to rebuild the two file
 * texts. Resolves to `null` when the commit didn't touch that path. */
export const getCommitFileDiff = (repoPath: string, oid: string, path: string) =>
  invoke<FileDiffInfo | null>("get_commit_file_diff", { repoPath, oid, path });

/** Who last changed each line of a file, as runs of lines.
 *
 * Pass `contents` — the editor's unsaved buffer — and lines the user has just typed come back with
 * `uncommitted: true` instead of inheriting the attribution of whatever used to sit at that line
 * number; it is `git blame --contents -`. Omit it to blame the file as committed, which is the only
 * form worth caching (see `state/blameStore.ts`), since a buffer blame is invalidated by every
 * keystroke. `contents ?? null` for the same reason as `createBranch`'s `startPoint`: tauri wants an
 * explicit null for a missing `Option`, not an absent key. */
export const getFileBlame = (repoPath: string, path: string, contents?: string) =>
  invoke<FileBlame>("get_file_blame", { repoPath, path, contents: contents ?? null });

// ---------- git: branches ----------

export const createBranch = (repoPath: string, name: string, startPoint?: string) =>
  invoke<void>("create_branch", { repoPath, name, startPoint: startPoint ?? null });

export const deleteBranch = (repoPath: string, name: string, isRemote: boolean) =>
  invoke<void>("delete_branch", { repoPath, name, isRemote });

/** Commits on a local branch that neither HEAD nor its upstream has — what deleting it would lose. */
export const branchUnmergedCount = (repoPath: string, name: string) =>
  invoke<number>("branch_unmerged_count", { repoPath, name });

export const setBranchLocked = (repoPath: string, name: string, locked: boolean) =>
  invoke<void>("set_branch_locked", { repoPath, name, locked });

export const checkoutLocalBranch = (repoPath: string, name: string) =>
  invoke<void>("checkout_local_branch", { repoPath, name });

export const checkoutDetached = (repoPath: string, refname: string) =>
  invoke<void>("checkout_detached", { repoPath, refname });

export const checkoutRemoteTracking = (repoPath: string, remoteBranch: string) =>
  invoke<string>("checkout_remote_tracking", { repoPath, remoteBranch });

/** The same local tracking branch `checkoutRemoteTracking` would make, without switching to it.
 * Returns the local branch's name; a name that is already taken locally is reused, not an error. */
export const trackRemoteBranch = (repoPath: string, remoteBranch: string) =>
  invoke<string>("track_remote_branch", { repoPath, remoteBranch });

export const resetToCommit = (repoPath: string, oid: string, mode: "soft" | "mixed" | "hard") =>
  invoke<void>("reset_to_commit", { repoPath, oid, mode });

// ---------- git: stash ----------

export const stashSave = (repoPath: string, message: string | undefined, includeUntracked: boolean) =>
  invoke<void>("stash_save", { repoPath, message: message ?? null, includeUntracked });

export const stashApply = (repoPath: string, index: number) =>
  invoke<void>("stash_apply", { repoPath, index });

export const stashPop = (repoPath: string, index: number) => invoke<void>("stash_pop", { repoPath, index });

export const stashDrop = (repoPath: string, index: number) =>
  invoke<void>("stash_drop", { repoPath, index });

export const renameStash = (repoPath: string, index: number, newMessage: string) =>
  invoke<void>("rename_stash", { repoPath, index, newMessage });

// ---------- git: staging / commit ----------

export const stageFile = (repoPath: string, filePath: string) =>
  invoke<void>("stage_file", { repoPath, filePath });

export const stageAll = (repoPath: string) => invoke<void>("stage_all", { repoPath });

export const unstageFile = (repoPath: string, filePath: string) =>
  invoke<void>("unstage_file", { repoPath, filePath });

export const unstageAll = (repoPath: string) => invoke<void>("unstage_all", { repoPath });

export const discardFileChanges = (repoPath: string, filePath: string) =>
  invoke<void>("discard_file_changes", { repoPath, filePath });

/** Reverts every unstaged change and deletes every untracked file. Staged content survives. */
export const discardAllChanges = (repoPath: string) => invoke<void>("discard_all_changes", { repoPath });

// ---------- git: one hunk at a time (the editor's inline change peek) ----------
//
// `contextLines` must be the context the hunk was *read* at — hunk boundaries are a function of it,
// so passing a different number makes the backend's fingerprint match nothing and every call refuse
// as stale. Pass `LIST_DIFF_CONTEXT_LINES` from `../../state/repoStore`, which is what
// `workingDiff`/`stagedDiff` were fetched with; it crosses the wire rather than being a constant on
// each side so there is exactly one number to change.
//
// None of these three builds a patch. `hunk` is the hunk the peek drew, handed back so
// `src-tauri/src/git/hunk.rs` can recognise it in a diff it recomputes for itself — see `HunkRef`.
// A hunk that has moved since the panel was drawn comes back rejected with a `HUNK_STALE: ` prefix
// and nothing on disk has changed, so the caller can just refresh and let the user look again.

/** Adds one hunk to the index. The working tree is not touched — this is `git add -p`. */
export const stageHunk = (repoPath: string, hunk: HunkRef, contextLines: number) =>
  invoke<void>("stage_hunk", { repoPath, hunk, contextLines });

/** Removes one hunk from the index. The working tree is not touched — this is `git reset -p`. */
export const unstageHunk = (repoPath: string, hunk: HunkRef, contextLines: number) =>
  invoke<void>("unstage_hunk", { repoPath, hunk, contextLines });

/** Throws one hunk of working-tree change away, restoring that region from the **index** — the same
 * contract as `discardFileChanges`, so a file that is staged and then edited keeps its staged part.
 * Nothing here is recoverable: no reflog, no stash, no restore point. Confirm before calling. */
export const discardHunk = (repoPath: string, hunk: HunkRef, contextLines: number) =>
  invoke<void>("discard_hunk", { repoPath, hunk, contextLines });

export const commitChanges = (
  repoPath: string,
  message: string,
  authorName?: string,
  authorEmail?: string,
) =>
  invoke<string>("commit", {
    repoPath,
    message,
    authorName: authorName ?? null,
    authorEmail: authorEmail ?? null,
  });

/** Scans the staged diff for hardcoded credentials. Empty array = clean. */
export const scanStagedSecrets = (repoPath: string) =>
  invoke<SecretHit[]>("scan_staged_secrets", { repoPath });

// ---------- git: remotes ----------

export const listRemotes = (repoPath: string) => invoke<RemoteInfo[]>("list_remotes", { repoPath });

export const setRemoteUrl = (repoPath: string, name: string, url: string) =>
  invoke<void>("set_remote_url", { repoPath, name, url });

export const addRemote = (repoPath: string, name: string, url: string) =>
  invoke<void>("add_remote", { repoPath, name, url });

/** `git remote remove`: the remote, its remote-tracking branches and every upstream pointing at it.
 * Local branches stay. */
export const removeRemote = (repoPath: string, name: string) =>
  invoke<void>("remove_remote", { repoPath, name });

// ---------- git: identity ----------

export const getGitIdentity = () => invoke<GitIdentity>("get_git_identity");

export const setGitIdentity = (name: string, email: string) =>
  invoke<void>("set_git_identity", { name, email });

/** A name and email for one repository only, in its own `.git/config`. */
export const setRepoGitIdentity = (repoPath: string, name: string, email: string) =>
  invoke<void>("set_repo_git_identity", { repoPath, name, email });

// ---------- git: merge / conflicts ----------

export const mergeBranch = (repoPath: string, branchName: string) =>
  invoke<MergeOutcome>("merge_branch", { repoPath, branchName });

export const resolveConflictSide = (repoPath: string, relPath: string, side: "ours" | "theirs") =>
  invoke<void>("resolve_conflict_side", { repoPath, relPath, side });

export const markConflictResolved = (repoPath: string, relPath: string) =>
  invoke<void>("mark_conflict_resolved", { repoPath, relPath });

/** Proposes an AI-merged version of a conflicted file. Returns the resolved content (no markers). */
export const resolveConflictWithAi = (repoPath: string, relPath: string, runId?: string) =>
  invoke<string>("resolve_conflict_with_ai", { repoPath, relPath, runId });

/** Which operation is half done, its unresolved paths (whatever the state) and its prepared message. */
export const getOperationState = (repoPath: string) =>
  invoke<OperationState>("get_operation_state", { repoPath });

/** Finishes the operation in progress: commits a merge, revert or cherry-pick with `message` (or the
 * prepared one), or runs `git <op> --continue` for a rebase or a sequence. */
export const continueOperation = (repoPath: string, message?: string) =>
  invoke<void>("continue_operation", { repoPath, message: message ?? null });

/** Undoes the operation in progress, touching only the paths it wrote — or `git <op> --abort`. */
export const abortOperation = (repoPath: string) => invoke<void>("abort_operation", { repoPath });

// ---------- terminal ----------

export const listShellProfiles = () => invoke<ShellProfile[]>("list_shell_profiles");

/** Omit `profileId` to open the configured default profile. The reply names the profile that
 * actually started, which is what the tab is titled after. */
/** `account` opens the shell *as* one account of an AI CLI: every `claude`/`codex`/`grok`/`opencode`
 * typed into it runs as that account. See `lib/aiAccounts.ts`. */
export const openTerminal = (cwd: string, profileId?: string, account?: { provider: string; accountId: string } | null) =>
  invoke<TerminalOpened>("open_terminal", {
    cwd,
    profileId,
    accountProvider: account?.provider ?? null,
    accountId: account?.accountId ?? null,
  });

export const writeTerminal = (id: string, data: string) => invoke<void>("write_terminal", { id, data });

export const resizeTerminal = (id: string, cols: number, rows: number) =>
  invoke<void>("resize_terminal", { id, cols, rows });

export const closeTerminal = (id: string) => invoke<void>("close_terminal", { id });
/** Per path, what it is on disk: 0 missing, 1 file, 2 directory (`~` expands; at most 64 per call). */
export const terminalPathKinds = (paths: string[]) => invoke<number[]>("terminal_path_kinds", { paths });
/** What a terminal is running in its foreground other than its shell — `null` at the prompt. Closing
 *  its tab ends it, so the tab asks first. */
export const terminalForeground = (id: string) => invoke<string | null>("terminal_foreground", { id });

/** Every terminal with an agent in it — later changes come as `terminal:agent`. */
export const terminalAgentStates = () => invoke<TerminalAgent[]>("terminal_agent_states");
/** Names the agent the window just typed into session `id`. */
export const terminalSetAgent = (id: string, agent: string) => invoke<boolean>("terminal_set_agent", { id, agent });
/** What a launched agent CLI is given: Claude's hooks file (`--settings`) and the note on `cf`, as a
 *  file for Claude (`--append-system-prompt-file`) and as text for the others. */
export const agentLaunchFiles = () => invoke<{ settings: string; note_file: string; note: string }>("agent_launch_files");
/** A worktree of its own for an agent run in a terminal — no task behind it. */
export const createAgentWorktree = (projectId: string, name: string) =>
  invoke<{ path: string; branch: string }>("create_agent_worktree", { projectId, name });

// ---------- terminal: the agent console's bench ----------

/**
 * The workspace's bench, live state included.
 *
 * Re-read every time the bench opens rather than trusted from the store, because the two facts it
 * carries go stale in opposite directions: the rows change only when the user edits them, and
 * `session_id` changes whenever a shell starts or exits — including while the bench was closed,
 * which is the state the whole feature is built around.
 */
export const listWorkspaceTerminals = (workspaceId: string) =>
  invoke<Bench>("list_workspace_terminals", { workspaceId });

/** Adds a shell to `tabId` and starts it. Omit `profileId` for the configured default. */
export const addWorkspaceTerminal = (workspaceId: string, tabId: string, cwd: string, profileId?: string) =>
  invoke<BenchTerminal>("add_workspace_terminal", { workspaceId, tabId, cwd, profileId });

/** A new, empty tab. Its layout is written once something is put in it. */
export const addBenchTab = (workspaceId: string) => invoke<BenchTab>("add_bench_tab", { workspaceId });

/** Records a tab's pane arrangement — the serialized tree from `lib/bench/layout`. */
export const setBenchLayout = (tabId: string, layout: string) =>
  invoke<void>("set_bench_layout", { tabId, layout });

export const renameBenchTab = (tabId: string, title: string) =>
  invoke<void>("rename_bench_tab", { tabId, title });

/** Closes a tab: every shell in it killed, every transcript in it forgotten. */
export const removeBenchTab = (tabId: string) => invoke<void>("remove_bench_tab", { tabId });

/**
 * Starts a shell for a row that has none. Idempotent: a row that is already attached hands back the
 * session it has rather than opening a second one.
 *
 * The transcript comes back with the session because resuming *rewrites* it — the backend appends a
 * terminal-mode reset and a rule to mark where the old process ended (see `RESET_TTY_MODES` in
 * `terminal_cmd.rs`). The caller's copy is stale the moment this returns, and a pane replaying that
 * stale copy is exactly the bug the reset was added for.
 */
export const resumeWorkspaceTerminal = (id: string) =>
  invoke<ResumedTerminal>("resume_workspace_terminal", { id });

export const renameWorkspaceTerminal = (id: string, title: string) =>
  invoke<void>("rename_workspace_terminal", { id, title });

/** Kills one terminal's shell and forgets its row and output. */
export const removeWorkspaceTerminal = (id: string) =>
  invoke<void>("remove_workspace_terminal", { id });

/** Empties the bench — every shell killed, every transcript forgotten. Irreversible. */
export const clearWorkspaceTerminals = (workspaceId: string) =>
  invoke<void>("clear_workspace_terminals", { workspaceId });

// ---------- git: remote (streamed) ----------

export const gitClone = (url: string, dest: string) => invoke<void>("git_clone", { url, dest });

export const gitFetch = (repoPath: string, remoteName?: string) =>
  invoke<void>("git_fetch", { repoPath, remoteName: remoteName ?? null });

/** Stops the fetch/pull/push running in `repoPath` (git's whole process tree). The call that started
 *  it rejects with `GIT_REMOTE: cancelled` — `remoteFailure(error) === "cancelled"` — which is a
 *  stop, not a failure. Resolves with the operation names signalled (empty: nothing was running). */
export const gitCancelRemoteOp = (repoPath: string) => invoke<string[]>("git_cancel_remote_op", { repoPath });

export const gitPull = (repoPath: string) => invoke<void>("git_pull", { repoPath });

/** A pull with the reconciliation spelled out — the answer to a `PULL_DIVERGED` refusal. `remember`
 * writes the choice to the repository's git config first. */
export const gitPullWith = (repoPath: string, mode: PullMode, remember: boolean) =>
  invoke<void>("git_pull_with", { repoPath, mode, remember });

/** One branch's remote-tracking ref, and nothing else — no working tree touched. */
export const gitFetchBranch = (repoPath: string, branch: string) =>
  invoke<void>("git_fetch_branch", { repoPath, branch });

/** Updates a branch from its upstream whether or not it is the one checked out: an ordinary pull
 * for the current branch, a fast-forward-only update in place for any other. */
export const gitPullBranch = (repoPath: string, branch: string) =>
  invoke<void>("git_pull_branch", { repoPath, branch });

/** `firstPublish`: the push right after the repository got its first remote — no branch lock then. */
export const gitPush = (repoPath: string, setUpstream: boolean, firstPublish = false) =>
  invoke<void>("git_push", { repoPath, setUpstream, firstPublish });

/** Publishes one branch by name — `push -u origin <branch>` — checked out or not. `gitPush` sends
 * HEAD, which is the wrong shape wherever the branch is picked from a list rather than stood on. */
export const gitPushBranch = (repoPath: string, branch: string) =>
  invoke<void>("git_push_branch", { repoPath, branch });

/** `push --force-with-lease --force-if-includes` — offered only after a push came back rejected. */
export const gitPushForceWithLease = (repoPath: string) =>
  invoke<void>("git_push_force_with_lease", { repoPath });

// ---------- settings ----------

export const getSetting = (key: string) => invoke<string | null>("get_setting", { key });

/** Many settings in one round-trip, for the callers that read a whole block of them at once.
 *
 * `getSetting` is one key, one command, one acquisition of the database mutex — so a store that
 * hydrates 30-odd keys pays 30 serialized round-trips at startup no matter how it batches them on
 * the JS side, because the Rust end queues them all behind the same lock. This takes the lock once.
 *
 * A key that was never set is simply absent from the map, exactly as `getSetting` answers `null`
 * for it, so a value deliberately stored as `""` stays distinguishable from one that is unset.
 */
export const getSettings = (keys: string[]) =>
  invoke<Record<string, string>>("get_settings", { keys });

export const setSetting = (key: string, value: string) => invoke<void>("set_setting", { key, value });

/** A workspace's git identity override, or `null` when it inherits the global one. */
export const getWorkspaceIdentity = (workspaceId: string) =>
  invoke<GitIdentity | null>("get_workspace_identity", { workspaceId });

/** Every workspace that overrides, as `[workspaceId, name, email]` — one read for the whole list. */
export const listWorkspaceIdentities = () =>
  invoke<[string, string, string][]>("list_workspace_identities");

/**
 * Sets or clears a workspace's identity and writes it into every repository it holds.
 *
 * Passing `null` for either field means "inherit the global identity", which also *removes* the
 * override from those repositories — but only where this app was the one that wrote it.
 *
 * Resolves with the repositories it could not write to, by name. An empty array is a clean apply.
 */
export const setWorkspaceIdentity = (workspaceId: string, name: string | null, email: string | null) =>
  invoke<string[]>("set_workspace_identity", { workspaceId, name, email });

/** What a repository will actually commit as, and which level of config supplied it. */
export const getEffectiveIdentity = (repoPath: string) =>
  invoke<EffectiveIdentity>("get_effective_identity", { repoPath });

/** The app-wide patterns whose branches come locked with no padlock clicked on them. Not a
 * `getSetting` call: the backend answers with the shipped defaults when nothing has been saved
 * yet, and re-seeds the cache the git-layer guards read. */
export const getLockedBranchRules = () => invoke<string[]>("get_locked_branch_rules");

/** Returns the list as actually stored — trimmed, blanks dropped, duplicates collapsed — so the
 * screen shows what the guards will use rather than what was typed. */
export const setLockedBranchRules = (rules: string[]) =>
  invoke<string[]>("set_locked_branch_rules", { rules });

export const defaultLockedBranchRules = () => invoke<string[]>("default_locked_branch_rules");

/** Models the given provider's CLI reports as available (e.g. `opencode models`). Empty for
 * providers whose CLI has no listing command — the caller falls back to a curated list. */
export const listAiModels = (provider: string, account?: string | null) =>
  invoke<string[]>("list_ai_models", { provider, account: account ?? null });

/** Opens an http(s) link in the default browser — e.g. a provider's billing page from its own
 * error message. Non-http schemes are rejected backend-side. */
export const openExternalUrl = (url: string) => invoke<void>("open_external_url", { url });

/** The statistics screen's whole payload for one window, in hours — and the only thing that reads
 * the recorded-spend table, now that the status bar draws quota alone. */
/** `account` narrows every breakdown but the per-account one to `provider|accountId` (`claude|` for
 * the system account). */
export const aiUsageStats = (windowHours: number, account?: string | null) =>
  invoke<UsageStats>("ai_usage_stats", { windowHours, account: account ?? null });

/** One piece of what a turn sent, as `ai_sent` counts it. `held`: left out because the engine's
 *  session already had this exact text — `chars` is then what was not sent. */
export interface SentBlock {
  kind: string;
  label: string;
  chars: number;
  held: boolean;
}

/** A conversation's last turn as it left the app (`ai_sent::Sent`). */
export interface SentTurn {
  at: string;
  provider: string;
  model: string;
  resumed: boolean;
  blocks: SentBlock[];
  text: string;
  truncated: boolean;
  /** What the turn's Context Compiler decided, piece by piece — chat turns only. */
  manifest?: SentManifest;
  /** Approved memories the turn delivered and counted as used (`ai_memory::mark_used`). */
  memoryUses?: number;
}

/** How much a piece of context matters (`context::compiler::Tier`). */
export type SentTier = "mandatory" | "essential" | "relevant" | "complementary" | "retrievable" | "historical" | "obsolete";
/** What the compiler did with it (`context::compiler::Status`). */
export type SentStatus = "sent" | "held" | "duplicate" | "withheld" | "deferred" | "dropped" | "obsolete";

/** One piece of context a turn offered, and the decision about it. Tokens are estimated. */
export interface SentEntry {
  kind: string;
  label: string;
  origin: string;
  tier: SentTier;
  scope: string;
  permission: string;
  validity: string;
  version: string;
  chars: number;
  sentChars: number;
  estTokens: number;
  dedupedChars: number;
  redactions: number;
  status: SentStatus;
  /** With `duplicate`, the piece that carries it; with `deferred`, the tool that reads it. */
  detail?: string;
}

export interface SentManifest {
  entries: SentEntry[];
  budgetChars: number;
  reservedChars: number;
  sentChars: number;
  savedChars: number;
  overBudget: boolean;
}

/** The last turn a conversation sent since the app started, or `null` when none has run. */
export const aiSentLast = (conversationId: string) => invoke<SentTurn | null>("ai_sent_last", { conversationId });

/** What CodeFlow itself added to the runs of the last `days` days, by engine, task and kind. */
export interface SentTotal {
  provider: string;
  task: string;
  kind: string;
  runs: number;
  chars: number;
  heldRuns: number;
  heldChars: number;
}

export const aiSentStats = (days: number) => invoke<SentTotal[]>("ai_sent_stats", { days });

/** How a kind of work ended over a window, by CodeFlow's own checks (`harness::outcomes::Row`).
 *  Each task once, by its latest checked turn; retries beside it. Tokens only where reported. */
/** `harness::outcomes::Row`: tasks, each once. Coverage is `verifiable / executed`, success
 *  `verified / verifiable`. */
export interface OutcomeRow {
  kind: "agent" | "chat" | "flow" | "all";
  executed: number;
  verifiable: number;
  verified: number;
  failed: number;
  stale: number;
  unverified: number;
  withoutEvidence: number;
  retries: number;
  trimmed: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  withUsage: number;
}

export const aiOutcomesReport = (days: number) => invoke<OutcomeRow[]>("ai_outcomes_report", { days });

/** How much of each provider's plan is left, read from the providers themselves.
 *
 * Never rejects as a whole: each provider carries its own error, because one engine being signed
 * out is no reason to stop showing another's remaining week. */
/** Who is asking. `"poll"` is the background timer and may not start a
 * provider's CLI — on Windows that flashes a console window, and a timer doing it unprompted is the
 * app interrupting whatever the user was doing. `"open"` is the panel being shown, `"refresh"` the
 * button (which also bypasses the backend cache). A provider-specific poll returns only its readings. */
export const BACKGROUND_QUOTA_PROVIDERS = ["gemini", "grok", "opencode"] as const;
export type BackgroundQuotaProvider = (typeof BACKGROUND_QUOTA_PROVIDERS)[number];
export type QuotaTrigger = "poll" | "open" | "refresh" | `${BackgroundQuotaProvider}_poll`;

export const aiQuotaStatus = (trigger: QuotaTrigger = "poll") =>
  invoke<QuotaReport>("ai_quota_status", { trigger });

/** Battery level and whether the machine is on mains. `null` on a machine with no battery — a
 * desktop — which the UI draws nothing for. A native read: no subprocess, so unlike the AI quota
 * this one is safe to poll on a timer. */
export const powerStatus = () => invoke<PowerStatus | null>("power_status");
/** The battery-saving level, 0–3, for what saves in the backend (`powerSaveStore`). */
export const powerSaveSet = (level: number) => invoke<void>("power_save_set", { level });

/** CPU, memory and disk for the machine, plus this app's own share of the first two. One refresh
 * behind both halves, so the bar and its panel always describe the same instant. Runs off the main
 * thread on the Rust side — it walks the process table, which is milliseconds, not microseconds. */
/** `detail` asks the backend for this app's own CPU/memory share, which is what makes it walk the
 *  whole process table. Only the hover panel draws those three figures, so only it asks — see
 *  `systemLoadStore`. The machine's own figures are in the answer either way. */
export const systemLoad = (detail: boolean) => invoke<SystemLoad>("system_load", { detail });

export interface ProviderStatus {
  available: boolean;
  /** Resolved path/endpoint when available; the missing binary name or connection error when not. */
  detail: string;
  /** What was actually checked — the configured binary path or endpoint. */
  binary: string;
}

/** Whether a provider's CLI is installed (or an HTTP provider's endpoint answers), for the Settings badge. */
export const checkAiProvider = (provider: string) =>
  invoke<ProviderStatus>("check_ai_provider", { provider });

// ---------- workspace prompts (review standard, PR description) ----------

/** `kind` is "review_standard" | "pr_description" — provider-independent, per-workspace. */
export const getWorkspacePrompt = (workspaceId: string, kind: string) =>
  invoke<string>("get_workspace_prompt", { workspaceId, kind });

export const setWorkspacePrompt = (workspaceId: string, kind: string, content: string) =>
  invoke<void>("set_workspace_prompt", { workspaceId, kind, content });

export const defaultWorkspacePrompt = (kind: string) =>
  invoke<string>("default_workspace_prompt", { kind });

// ---------- SDD/Harness agents ----------

export const listWorkspaceAgents = (workspaceId: string) =>
  invoke<WorkspaceAgent[]>("list_workspace_agents", { workspaceId });

/** The `--model` / reasoning arguments for an agent CLI started in a terminal — see
 *  `terminal_cmd::agent_cli_routing_args`. */
export const agentCliRoutingArgs = (provider: string, model: string, effort: string) =>
  invoke<string[]>("agent_cli_routing_args", { provider, model, effort });

/** Whether that terminal session can be given a reasoning level for this model. */
export const agentCliEffortSupport = (provider: string, model: string) =>
  invoke<boolean>("agent_cli_effort_support", { provider, model });

export const deleteWorkspaceAgent = (id: string) => invoke<void>("delete_workspace_agent", { id });

// ---------- agent tasks ----------

export const listAgentTasks = (workspaceId: string) =>
  invoke<AgentTask[]>("list_agent_tasks", { workspaceId });

/** `provider`/`prompt` are the agent's, snapshotted here on purpose — see `AgentTask`. */
export const createAgentTask = (
  workspaceId: string,
  projectId: string,
  agentId: string,
  agentName: string,
  provider: string,
  model: string,
  prompt: string,
  goal: string,
  title: string,
  agentProjectId: string,
  /** The agent's account preference, copied like its provider and model. */
  account?: string | null,
  /** Give the task a linked worktree of its own, on a new branch. */
  worktree?: boolean,
  /** The race this task belongs to — the same id on every task started from one goal, so their
   *  results can be compared. `null` for a task started on its own. */
  batch?: string | null,
) =>
  invoke<AgentTask>("create_agent_task", {
    workspaceId,
    projectId,
    agentId,
    agentName,
    provider,
    model,
    prompt,
    goal,
    title,
    agentProjectId,
    account: account ?? null,
    worktree: worktree ?? false,
    batch: batch ?? null,
  });

export const updateAgentTaskRun = (
  id: string,
  status: AgentTaskStatus,
  model: string,
  turns: number,
  lastError: string,
) => invoke<void>("update_agent_task_run", { id, status, model, turns, lastError });

/** Ignored by the backend once the task has turns — moving a repo out from under a conversation
 * that has already edited it is not something a stale screen gets to do. */
export const setAgentTaskProject = (id: string, projectId: string) =>
  invoke<void>("set_agent_task_project", { id, projectId });

export const renameAgentTask = (id: string, title: string) =>
  invoke<void>("rename_agent_task", { id, title });

/** Resolves to the worktree folder left in place because it still had changes, or null. */
export const deleteAgentTask = (id: string) => invoke<string | null>("delete_agent_task", { id });

// ---------- agent chains ----------

export const listAgentChains = (workspaceId: string) =>
  invoke<AgentChain[]>("list_agent_chains", { workspaceId });

/** Every plan waiting on a human, in every workspace — deliberately unscoped, for the status bar.
 *  See `GatedChain`. */
export const listGatedChains = () => invoke<GatedChain[]>("list_gated_chains");

export const getChainDetail = (chainId: string) =>
  invoke<ChainDetail | null>("get_chain_detail", { chainId });

/** `projectIds` is the whole repository set, first one first — it is what a step that names no
 * repository of its own falls back to, and what a step marked `ALL_REPOS` expands over. */
export const createAgentChain = (
  projectIds: string[],
  title: string,
  goal: string,
  steps: NewChainStep[],
  agentProjectId: string,
) => invoke<ChainDetail>("create_agent_chain", { projectIds, title, goal, steps, agentProjectId });

/** A story run: the work item, the repositories that might have to change, and the two agents that
 * will read them and then write them. The 2N-step plan is built in Rust — see `create_story_chain`
 * there for why the instructions are not a parameter. */
export const createStoryChain = (input: {
  projectIds: string[];
  title: string;
  notes: string;
  analystAgentId: string;
  implementerAgentId: string;
  agentProjectId: string;
  workItem: NewStoryWorkItem;
}) => invoke<ChainDetail>("create_story_chain", input);

/** Freezes what one step will be sent, ahead of the gate it sits behind — how the story review
 * approves a plan for six repositories in one press. Ignored once the step has left `pending`. */
export const setChainStepInput = (stepId: string, input: string) =>
  invoke<void>("set_chain_step_input", { stepId, input });

/** Takes one step out of the plan, or puts it back. Only ever moves between `pending` and
 * `skipped`. */
export const setChainStepSkipped = (stepId: string, skipped: boolean) =>
  invoke<void>("set_chain_step_skipped", { stepId, skipped });

/** Asks the backend what happens next *and* records it. Everything that could refuse has already
 * refused by the time this resolves; `kind: "run"` means a step is now marked dispatched on disk
 * and the caller is obliged to run it and report back. */
export const claimNextChainStep = (chainId: string, runId: string) =>
  invoke<ChainClaim>("claim_next_chain_step", { chainId, runId });

export const completeChainStep = (
  stepId: string,
  outcome: "done" | "error" | "cancelled" | "requeue" | "check_failed",
  outputText: string,
  reason: string,
) => invoke<AgentChain | null>("complete_chain_step", { stepId, outcome, outputText, reason });

/** Runs the step's declared check in its own repository. `ran: false` when it declares none, which
 * is the caller's cue to complete the step exactly as it always did. Never throws for a check that
 * merely failed — a non-zero exit is an answer, not an error. */
export const runChainStepCheck = (stepId: string) =>
  invoke<StepCheck>("run_chain_step_check", { stepId });

/** Runs the plan again from one step, with a note from the user folded into that step's opening
 * message. Works on a finished chain: its memory folder and every step's answer are still there, so
 * the second pass starts knowing what the first one learned. */
export const rerunChainFrom = (chainId: string, stepIndex: number, note: string) =>
  invoke<AgentChain | null>("rerun_chain_from", { chainId, stepIndex, note });

/** Clears the gate a chain is parked at.
 *
 * `stepId` is a **precondition**, not a target: it names the step the caller had on screen, and the
 * command refuses with `chain.gateMoved` when the chain has since moved past it. Pass it whenever
 * the gate was drawn from a step that is in memory — the alternative is a stale click clearing a
 * gate nobody read and forcing a chain that is mid-run back to `queued`. */
export const approveChainGate = (chainId: string, input: string, stepId?: string) =>
  invoke<AgentChain | null>("approve_chain_gate", { chainId, input, stepId: stepId ?? null });

export const skipChainStep = (chainId: string) => invoke<AgentChain | null>("skip_chain_step", { chainId });

export const retryChainStep = (chainId: string) => invoke<AgentChain | null>("retry_chain_step", { chainId });

/** A parked chain's step goes to the first entry of the user's backup list that can take it. `null` when none can. */
export const chainUseBackup = (stepId: string) => invoke<AgentChain | null>("chain_use_backup", { stepId });

/** The reviewers of a chain and the laps they have sent work back for. */
export const chainReviewInfo = (chainId: string) => invoke<ChainReviewInfo>("chain_review_info", { chainId });

/** One more lap for a chain a reviewer parked. `null` when the reviewer is already at its most laps. */
export const chainExtraLap = (chainId: string, stepId: string) =>
  invoke<AgentChain | null>("chain_extra_lap", { chainId, stepId });

/** Chains parked on something only the person can resolve, in every workspace. */
export const listParkedChains = () => invoke<ParkedChain[]>("list_parked_chains");

export const resumeChain = (chainId: string) => invoke<AgentChain | null>("resume_chain", { chainId });

export const abortChain = (chainId: string) => invoke<AgentChain | null>("abort_chain", { chainId });

/** Arms a paused chain's automatic resume at `resumeAt` (seconds since the epoch), or disarms it
 * with `0`. Only a chain paused on its engine takes one, and any move clears it — see
 * `queries::set_chain_resume_at`. */
export const setChainResumeAt = (chainId: string, resumeAt: number) =>
  invoke<AgentChain | null>("set_chain_resume_at", { chainId, resumeAt });

/** Every armed automatic resume, in every workspace — what the scheduler re-arms its timers from. */
export const listScheduledResumes = () =>
  invoke<{ chain_id: string; resume_at: number }[]>("list_scheduled_resumes");

/** Deletes the plan, the tasks its steps produced, and its memory folder. Returns the ids of those
 * tasks so the caller can drop the same rows out of its own list — they are gone from the database
 * by the time this resolves, and a list still holding them would be showing work that no longer
 * exists until the next workspace load. */
export const deleteChain = (chainId: string) => invoke<string[]>("delete_chain", { chainId });

/** For a step whose run outlived the webview. `chain` is null until its turn lands; `gone` says the
 *  step no longer exists, which is the poller's signal to stop rather than keep asking. */
export const harvestChainStep = (stepId: string) =>
  invoke<HarvestOutcome>("harvest_chain_step", { stepId });

/** "Carry on from here": a chain whose first step is `source` — already finished, its answer ready
 * to hand on. */
export const createContinuationChain = (
  sourceTaskId: string,
  title: string,
  goal: string,
  steps: NewChainStep[],
  agentProjectId: string,
) =>
  invoke<ChainDetail>("create_continuation_chain", {
    sourceTaskId,
    title,
    goal,
    steps,
    agentProjectId,
  });

// ---------- chain templates ----------

export const listChainTemplates = (workspaceId: string) =>
  invoke<ChainTemplate[]>("list_chain_templates", { workspaceId });

export const upsertChainTemplate = (
  id: string | undefined,
  workspaceId: string,
  name: string,
  description: string,
  steps: NewChainStep[],
) => invoke<ChainTemplate>("upsert_chain_template", { id: id ?? null, workspaceId, name, description, steps });

export const deleteChainTemplate = (id: string) => invoke<void>("delete_chain_template", { id });

/** The marker `send_chat_message` returns when another run already owns the working copy
 * (`ai_locks::BUSY_MARKER`). Not an engine failure and not the user's doing — the turn never ran,
 * so the honest response is to wait and try again, which is what a chain does automatically. */
export const REPO_BUSY_MARKER = "REPO_BUSY::";

export function isRepoBusy(error: unknown): boolean {
  return String(error).includes(REPO_BUSY_MARKER);
}

/** The refusal `analyze_working_changes` returns when the working tree holds nothing it would read
 * (`NOTHING_TO_ANALYZE_MARKER` in `claude_cmd.rs`). No engine ran and nothing was filed. */
export const NOTHING_TO_ANALYZE_MARKER = "NOTHING_TO_ANALYZE::";

// ---------- agent projects ----------

export const listAgentProjects = (workspaceId: string) =>
  invoke<AgentProject[]>("list_agent_projects", { workspaceId });

/** `id` null creates, otherwise the row is updated in place. A blank name is refused backend-side
 * with `agents.projectNameRequired`, which the caller renders translated. */
export const upsertAgentProject = (
  id: string | null,
  workspaceId: string,
  name: string,
  description: string,
  color: string,
) => invoke<AgentProject>("upsert_agent_project", { id, workspaceId, name, description, color });

/** The tasks and chains filed here survive: they only stop being filed. */
export const deleteAgentProject = (id: string) => invoke<void>("delete_agent_project", { id });

// Filing and pinning deliberately leave `updated_at` alone — the list is ordered by it, and moving
// a task into a folder is not work done on the task.
export const setAgentTaskGroup = (id: string, agentProjectId: string) =>
  invoke<void>("set_agent_task_group", { id, agentProjectId });

export const setAgentTaskPinned = (id: string, pinned: boolean) =>
  invoke<void>("set_agent_task_pinned", { id, pinned });

export const setAgentTaskPlanning = (id: string, priority: number, dueDate: string, labels: string[]) =>
  invoke<void>("set_agent_task_planning", { id, priority, dueDate, labels });

export const setAgentTaskArchived = (id: string, archived: boolean) =>
  invoke<void>("set_agent_task_archived", { id, archived });

export const setChainGroup = (chainId: string, agentProjectId: string) =>
  invoke<void>("set_chain_group", { chainId, agentProjectId });

export const setChainPinned = (chainId: string, pinned: boolean) =>
  invoke<void>("set_chain_pinned", { chainId, pinned });

/** Every chain's steps at once, stripped to what the task list draws — the tree needs all of them,
 * which the full rows of {@link getChainDetail} are far too heavy for. */
export const listWorkspaceChainSteps = (workspaceId: string) =>
  invoke<ChainStepBrief[]>("list_workspace_chain_steps", { workspaceId });

// ---------- review memory (review_runs) ----------

export const listReviewRuns = (workspaceId: string) =>
  invoke<ReviewRunSummary[]>("list_review_runs", { workspaceId });

export const getReviewRun = (id: string) => invoke<ReviewRunDetail | null>("get_review_run", { id });

/** What the review metrics view filters by — a repository key from {@link ReviewMetrics.repos} and
 * an inclusive `YYYY-MM-DD` range; anything left out is not filtered on. */
export interface ReviewMetricsFilter {
  repo?: string | null;
  from?: string | null;
  to?: string | null;
}

/** Severity label → count, always with all five keys (mirrors `review_metrics::SEVERITIES`). */
export type SeverityCounts = Record<string, number>;

export interface ReviewMetricsRate {
  key: string;
  findings: number;
  false_positives: number;
  rate: number;
}

export interface ReviewMetricsCount {
  key: string;
  count: number;
}

/** The aggregate of a workspace's saved review runs — see `src-tauri/src/review_metrics.rs` for
 * what is counted where (new findings per run, everything else from each PR's latest run). */
export interface ReviewMetrics {
  repos: { key: string; label: string; runs: number }[];
  total_runs: number;
  total_prs: number;
  gate_passed: number;
  gate_failed: number;
  approved: number;
  months: { month: string; runs: number; gate_passed: number; gate_failed: number; new_findings: SeverityCounts }[];
  by_repo: {
    key: string;
    label: string;
    runs: number;
    prs: number;
    open: SeverityCounts;
    runs_with_cost: number;
    total_cost_usd: number;
    avg_cost_usd: number | null;
  }[];
  top_categories: ReviewMetricsCount[];
  false_positive: ReviewMetricsRate;
  false_positive_by_engine: ReviewMetricsRate[];
  false_positive_by_category: ReviewMetricsRate[];
  by_state: ReviewMetricsCount[];
  resolved: number;
  cost: { runs_with_cost: number; total_cost_usd: number; avg_cost_usd: number | null; total_tokens: number };
  runs_by_level: ReviewMetricsCount[];
}

/** The review metrics of a workspace, computed on demand from its saved runs. */
export const reviewMetrics = (workspaceId: string, filter: ReviewMetricsFilter) =>
  invoke<ReviewMetrics>("review_metrics", { workspaceId, filter });

/** `estado` is "falso_positivo" | "ignorado" to mark, or "abierto" to clear the mark. */
/** The debt scan (per workspace, off by default): whether reviews also carry debt accepted in other
 * PRs of the same repository on the files they touch, and settle it when it is found fixed. */
export const getReviewDebtScan = (workspaceId: string) => invoke<boolean>("get_review_debt_scan", { workspaceId });
export const setReviewDebtScan = (workspaceId: string, enabled: boolean) =>
  invoke<void>("set_review_debt_scan", { workspaceId, enabled });

export const markReviewFinding = (runId: string, findingId: string, estado: string, motivo?: string) =>
  invoke<void>("mark_review_finding", { runId, findingId, estado, motivo: motivo ?? null });

/**
 * Rejects one finding of a saved review — the panel's "false positive" action, as opposed to
 * [`markReviewFinding`], which only writes the local mark.
 *
 * `estado` is "falso_positivo" | "ignorado" to reject, or "abierto" to undo. `scopeRepo` promotes
 * the judgement to a standing rule for the whole repository; `notifyHost` replies with the reason
 * on the finding's PR thread and closes it as *won't fix* (no-op when the finding was never
 * published). Neither optional effect can fail the mark itself.
 */
export const discardPrFinding = (
  projectId: string,
  prId: number,
  runId: string,
  findingId: string,
  estado: string,
  motivo: string | undefined,
  scopeRepo: boolean,
  notifyHost: boolean,
) =>
  invoke<DiscardOutcome>("discard_pr_finding", {
    projectId,
    prId,
    runId,
    findingId,
    estado,
    motivo: motivo ?? null,
    scopeRepo,
    notifyHost,
  });

/** [`discardPrFinding`] for a review reached by link: the run's memory is kept by repository, and
 * the reply (when asked for) goes to the PR the link names. */
export const discardPrLinkFinding = (
  url: string,
  workspaceId: string,
  runId: string,
  findingId: string,
  estado: string,
  motivo: string | undefined,
  scopeRepo: boolean,
  notifyHost: boolean,
) =>
  invoke<DiscardOutcome>("discard_pr_link_finding", {
    url,
    workspaceId,
    runId,
    findingId,
    estado,
    motivo: motivo ?? null,
    scopeRepo,
    notifyHost,
  });

/** Every standing false-positive rule in the workspace, across its repositories. */
export const listFpSuppressions = (workspaceId: string) =>
  invoke<FpSuppression[]>("list_fp_suppressions", { workspaceId });

/** Drops one rule — the finding it denied is reported again from the next review on. */
export const removeFpSuppression = (workspaceId: string, id: string) =>
  invoke<void>("remove_fp_suppression", { workspaceId, id });

export const deleteReviewRun = (id: string) => invoke<void>("delete_review_run", { id });

/** Deletes one PR's saved runs — a project's, or (with an empty `projectId`) the repository-only
 * runs a link review left, named by `workspaceId` + `repoKey`. */
export const deleteReviewRunsForPr = (projectId: string, prId: number, repo?: { workspaceId: string; repoKey: string }) =>
  invoke<void>("delete_review_runs_for_pr", { projectId, prId, workspaceId: repo?.workspaceId ?? null, repoKey: repo?.repoKey ?? null });

export const purgeWorkspaceReviewRuns = (workspaceId: string) =>
  invoke<void>("purge_workspace_review_runs", { workspaceId });

/** What an export wrote. `rules` is the standing false positives that travelled with it. */
export interface MemoryExportOutcome {
  runs: number;
  rules: number;
}

/** What an import found in a folder, and what it did with it. */
export interface MemoryImportOutcome {
  imported: number;
  /** Runs this install already had — the harmless case of importing the same folder twice. */
  alreadyPresent: number;
  rules: number;
  /** Repositories named by runs in the folder that no project here is linked to. Named rather than
   * counted, because the fix is to link that repository and import again. */
  unmatchedRepos: string[];
  /** Repositories no project here is linked to, whose runs landed by repository alone (like a link
   * review's) — picked up by the project the day it is linked. Absent from older backends. */
  repoOnly?: string[];
  /** Folders that looked like a run but couldn't be read back. */
  unreadable: number;
}

/**
 * Exports review memory to `destDir`, at one of three scopes: one run (`runId`), every run of one
 * repository (`projectId`), or — with neither — the whole workspace.
 *
 * The last two also carry the standing false positives in scope. A machine restored without those
 * re-argues every finding a human already dismissed, which is most of what this memory is worth.
 */
export const exportReviewRuns = (
  workspaceId: string,
  scope: { runId?: string; projectId?: string },
  destDir: string,
) =>
  invoke<MemoryExportOutcome>("export_review_runs", {
    workspaceId,
    id: scope.runId ?? null,
    projectId: scope.projectId ?? null,
    destDir,
  });

/**
 * Reads a folder written by {@link exportReviewRuns} back into this workspace.
 *
 * Runs are routed to the local project that *is* the repository each one names, so a run whose
 * repository isn't here is reported instead of filed against whatever project shares its id on the
 * machine that wrote it. Nothing already here is overwritten.
 */
export const importReviewRuns = (workspaceId: string, srcDir: string) =>
  invoke<MemoryImportOutcome>("import_review_runs", { workspaceId, srcDir });

export const listReviewContexts = (workspaceId: string) =>
  invoke<ReviewContext[]>("list_review_contexts", { workspaceId });

export const upsertReviewContext = (
  id: string | undefined,
  workspaceId: string,
  name: string,
  content: string,
  enabled: boolean,
  onDemand = false,
) =>
  invoke<ReviewContext>("upsert_review_context", {
    id: id ?? null,
    workspaceId,
    name,
    content,
    enabled,
    onDemand,
  });

export const deleteReviewContext = (id: string) => invoke<void>("delete_review_context", { id });

// ---------- workspace skills ----------

export const listWorkspaceSkills = (workspaceId: string) =>
  invoke<WorkspaceSkill[]>("list_workspace_skills", { workspaceId });

export const installWorkspaceSkill = (workspaceId: string, sourceRepo: string, skillName: string) =>
  invoke<WorkspaceSkill>("install_workspace_skill", { workspaceId, sourceRepo, skillName });

/** One skills.sh search result — see `src-tauri/src/skills_registry.rs`. */
export interface RegistrySkill {
  id: string;
  /** `owner/repo`, or a domain for a site-hosted source. */
  source: string;
  /** What `--skill` installs. */
  skillId: string;
  name: string;
  installs: number;
}

/** What a registry skill is for: its `SKILL.md` description and the start of its instructions. */
export interface RegistryDetail {
  description: string;
  preview: string;
  pageUrl: string;
  fileUrl: string | null;
}

export const skillsRegistrySearch = (query: string) => invoke<RegistrySkill[]>("skills_registry_search", { query });
export const skillsRegistryDescribe = (source: string, skillId: string) =>
  invoke<RegistryDetail>("skills_registry_describe", { source, skillId });

export const removeWorkspaceSkill = (id: string) => invoke<void>("remove_workspace_skill", { id });

export const setWorkspaceSkillEnabled = (id: string, enabled: boolean) =>
  invoke<void>("set_workspace_skill_enabled", { id, enabled });

export const createCustomSkill = (workspaceId: string, name: string, skillMd: string) =>
  invoke<WorkspaceSkill>("create_custom_skill", { workspaceId, name, skillMd });

export const importSkillFromFolder = (workspaceId: string, srcDir: string) =>
  invoke<WorkspaceSkill>("import_skill_from_folder", { workspaceId, srcDir });

/** Unpacks a `.skill` bundle — the zipped skill folder — into the workspace's skill store. */
export const importSkillFromFile = (workspaceId: string, filePath: string) =>
  invoke<WorkspaceSkill>("import_skill_from_file", { workspaceId, filePath });

/** A workspace skill written out as a `.skill` bundle at `destPath`; resolves to the path written. */
export const exportWorkspaceSkill = (workspaceId: string, skillName: string, destPath: string) =>
  invoke<string>("export_workspace_skill", { workspaceId, skillName, destPath });

/** What «Generar skill» writes a skill from — see `src-tauri/src/skill_builder.rs`. */
export type SkillSource =
  | { kind: "repo"; path: string }
  | { kind: "document"; path: string }
  | { kind: "url"; url: string }
  | { kind: "text"; text: string };

export interface SkillFile {
  path: string;
  content: string;
}

/** Something the backend fixed or found missing in a generated skill; `code` names it. */
export interface SkillDraftNote {
  code: "nameFixed" | "nameMissing" | "descriptionMissing" | "descriptionTrimmed" | "bodyLong" | "pathDropped" | "filesDropped";
  detail: string;
}

/** A generated skill, normalised but not saved. `files[0]` is `SKILL.md`. */
export interface SkillDraft {
  name: string;
  description: string;
  files: SkillFile[];
  notes: SkillDraftNote[];
}

export const skillGenerate = (args: {
  sources: SkillSource[];
  focus: string;
  language: string;
  runId: string;
  workspaceId: string | null;
}) => invoke<SkillDraft>("skill_generate", args);

export const defaultSkillTemplate = () => invoke<string>("default_skill_template");

/** One of the user's Claude Code plugins, and whether CodeFlow's chats keep it out
 *  (`claude::ChatPlugin`). */
export interface ClaudeChatPlugin {
  /** `name@marketplace` — the key `enabledPlugins` takes. */
  id: string;
  name: string;
  off: boolean;
}

/** The plugins a chat could load. The choice is the `claude_chat_plugins_off` setting, a JSON array
 *  of ids (`claude::CHAT_PLUGINS_OFF_KEY`). */
export const claudeChatPlugins = () => invoke<ClaudeChatPlugin[]>("claude_chat_plugins");
export const CLAUDE_CHAT_PLUGINS_OFF_KEY = "claude_chat_plugins_off";

/** The model Claude Code's sub-agents run on: `haiku`, `sonnet` or `opus`; unset is the main
 *  agent's (`claude::SUBAGENT_MODEL_KEY`, passed as `CLAUDE_CODE_SUBAGENT_MODEL`). */
export const CLAUDE_SUBAGENT_MODEL_KEY = "claude_subagent_model";

/** How many sub-agents a Claude run may have going at once; unset is no limit
 *  (`subagent_gate::MAX_KEY`, enforced by the `cf subagents` hook). */
export const CLAUDE_SUBAGENT_MAX_KEY = "claude_subagent_max";
export const CODEX_SUBAGENT_MODEL_KEY = "codex_subagent_model";
export const CODEX_SUBAGENT_MAX_KEY = "codex_subagent_max";

export const skillSaveDraft = (workspaceId: string, name: string, files: SkillFile[]) =>
  invoke<WorkspaceSkill>("skill_save_draft", { workspaceId, name, files });

/** A generated skill downloaded as a `.skill` without saving it; resolves to the path written. */
export const skillWriteBundle = (name: string, files: SkillFile[], destPath: string) =>
  invoke<string>("skill_write_bundle", { name, files, destPath });

export const listSkillFiles = (workspaceId: string, skillName: string) =>
  invoke<string[]>("list_skill_files", { workspaceId, skillName });

export const readSkillFile = (workspaceId: string, skillName: string, relPath: string) =>
  invoke<string>("read_skill_file", { workspaceId, skillName, relPath });

export const writeSkillFile = (workspaceId: string, skillName: string, relPath: string, content: string) =>
  invoke<void>("write_skill_file", { workspaceId, skillName, relPath, content });

export const deleteSkillFile = (workspaceId: string, skillName: string, relPath: string) =>
  invoke<void>("delete_skill_file", { workspaceId, skillName, relPath });

// ---------- secrets ----------

export const setAdoPat = (org: string, pat: string) => invoke<void>("set_ado_pat", { org, pat });

export const getAdoPat = (org: string) => invoke<string | null>("get_ado_pat", { org });

export const deleteAdoPat = (org: string) => invoke<void>("delete_ado_pat", { org });

export const setGithubToken = (host: string, token: string) =>
  invoke<void>("set_github_token", { host, token });

/** A host this app connects to, as the publish dialog names it. Mirrors `publish_cmd::PublishTarget`. */
export type PublishProvider = "github" | "gitlab" | "bitbucket" | "azure";
export interface PublishTarget {
  provider: PublishProvider;
  /** The host (GitHub, GitLab), the workspace (Bitbucket) or the organisation (Azure DevOps). */
  account: string;
  owners: { id: string; label: string }[];
  /** First the default; empty where the owner decides (Azure DevOps: the project's). */
  visibilities: string[];
  error: string | null;
}
/** Every connected account and where each can create a repository. */
export const publishTargets = () => invoke<PublishTarget[]>("publish_targets");
/** Creates an empty repository to publish into; answers where to push it. */
export const publishCreate = (provider: PublishProvider, account: string, owner: string, name: string, visibility: string) =>
  invoke<{ cloneUrl: string; webUrl: string }>("publish_create", { provider, account, owner, name, visibility });
/** The first push to that new `origin`, with the account's saved credential. */
export const publishPush = (repoPath: string, provider: PublishProvider, account: string) =>
  invoke<void>("publish_push", { repoPath, provider, account });

export const deleteGithubToken = (host: string) => invoke<void>("delete_github_token", { host });

/** GitLab tokens are keyed per host too — gitlab.com and one or more self-managed instances are a
 * normal thing to be connected to at once, and a token only ever works on the instance that
 * issued it. */
export const setGitlabToken = (host: string, token: string) =>
  invoke<void>("set_gitlab_token", { host, token });

export const deleteGitlabToken = (host: string) => invoke<void>("delete_gitlab_token", { host });

/** Validates a candidate or saved GitLab token and returns its username. */
export const gitlabAuthenticatedUser = (host: string, candidate?: string) =>
  invoke<string>("gitlab_authenticated_user", { host, candidate });

/** Checks a Bitbucket credential against a workspace **before** it is saved: who it acts as, and
 * which scopes it is missing. Rejects when it doesn't authenticate at all — nothing is stored. */
export const bitbucketVerifyCredential = (
  workspace: string,
  credential: import("../../types/domain").BitbucketCredential,
) => invoke<import("../../types/domain").BitbucketCheck>("bitbucket_verify_credential", { workspace, credential });

/** The same check for a workspace whose credential is already saved. */
export const bitbucketCheckWorkspace = (workspace: string) =>
  invoke<import("../../types/domain").BitbucketCheck>("bitbucket_check_workspace", { workspace });

/** Bitbucket credentials are keyed per workspace. Write and delete only: every Bitbucket call is
 * made from Rust, so nothing needs the token back in the webview. */
export const setBitbucketCredential = (
  workspace: string,
  credential: import("../../types/domain").BitbucketCredential,
) => invoke<void>("set_bitbucket_credential", { workspace, credential });

export const deleteBitbucketCredential = (workspace: string) =>
  invoke<void>("delete_bitbucket_credential", { workspace });

/** Validates a candidate or saved GitHub token and returns its login. */
export const githubAuthenticatedUser = (host: string, candidate?: string) =>
  invoke<string>("github_authenticated_user", { host, candidate });

// ---------- claude ----------

export const generateCommitMessage = (diff: string, runId?: string, workspaceId?: string | null) =>
  invoke<string>("generate_commit_message", { diff, runId, workspaceId: workspaceId ?? null });

/** Stops a run by the id it was started with. Resolves `false` when it had already finished. */
export const cancelAiRun = (runId: string) => invoke<boolean>("cancel_ai_run", { runId });
/** «Pausar»: stops the run like {@link cancelAiRun}, keeping what a chat turn needs to carry on. */
export const pauseAiRun = (runId: string) => invoke<boolean>("pause_ai_run", { runId });

/** The providers whose read-only mode their CLI enforces (`AiEngine::enforces_read_only`). Where a
 *  provider is missing, "text only" is a request, and the UI says so. Fixed per build. */
export const aiReadOnlyEngines = () => invoke<string[]>("ai_read_only_engines");

/** Mirrors `provider_caps::ProviderCaps` — the fields the UI reads. */
export interface ProviderCaps {
  id: string;
  label: string;
  inProcess: boolean;
  /** What CodeFlow scripts can do on this provider's runs (`app_run`): reads and changes, reads only, or nothing. */
  appScripts: "full" | "read" | "none";
  /** Scripts are on for it until the user says otherwise. */
  appScriptsDefault: boolean;
  /** It can run as an ACP agent server — Settings offers «ACP / CLI» for it. */
  acp: boolean;
  /** What the app can hold its turns to, as opposed to what it only asks of the model. */
  guarantees: { readOnly: boolean; metered: boolean; loopGuard: boolean; resumes: boolean };
}

/** Every provider's capabilities, in settings order. Fixed per build. */
export const providerCaps = () => invoke<ProviderCaps[]>("provider_caps");

/** The setting that switches CodeFlow scripts for one provider: `on` or `off`; unset is its default.
 *  Read by `app_script::enabled_for`. */
export const appScriptsKey = (providerId: string) => `app_scripts:${providerId}`;

/** The setting that picks how a provider's turns run: `acp` (an agent server, the default) or `cli`
 *  (one process per turn). Read by `acp::enabled_for`. */
export const agentTransportKey = (providerId: string) => `ai_transport:${providerId}`;

/** Mirrors `ai::AiFailure` — one failed run, classified. See `aiClassifyFailure`. */
export interface AiFailure {
  kind: "quota" | "auth_required" | "cli_missing" | "cli_busy" | "overloaded" | "other";
  /** The provider's own words, marker stripped — "…· resets 12am (America/Santiago)" survives. */
  message: string;
  /** When the window reopens, as the provider phrased it ("12am (America/Santiago)", "in 3 hours"). */
  resets: string | null;
  /** The same instant in epoch seconds, when the provider stated one exactly. */
  resets_at: number | null;
}

/** Classifies the error an AI run failed with, with the backend's one classifier
 *  (`ai::classify_failure`). Only ever pass it an error, never a reply. */
export const aiClassifyFailure = (error: string) => invoke<AiFailure>("ai_classify_failure", { error });

export type UserErrorKind =
  | "network"
  | "timeout"
  | "permission"
  | "auth"
  | "rate_limit"
  | "storage"
  | "not_found"
  | "conflict"
  | "service"
  | "unknown";

/** What kind of failure a message was, a code that is safe to paste into a report, and whether trying again can work. */
export interface UserError {
  kind: UserErrorKind;
  reference: string | null;
  retryable: boolean;
}

/** A provider's most recent failure, kept until it answers again. See `provider_state.rs`. */
export interface ProviderLastError {
  at: number;
  kind: string;
  general: string | null;
  reference: string | null;
  message: string;
}

export const providerLastError = (provider: string) =>
  invoke<ProviderLastError | null>("provider_last_error", { provider });
export const providerClearError = (provider: string) => invoke<void>("provider_clear_error", { provider });
export const providerDiagnostics = (provider: string) => invoke<string>("provider_diagnostics", { provider });

/** One AI CLI with a newer version. See `cli_updates.rs`. */
export interface CliUpdate {
  provider: string;
  label: string;
  binary: string;
  installed: string;
  latest: string;
}

export interface CliUpdateResult {
  provider: string;
  /** `current`: updated on request (no version to compare with) and it was already the newest. */
  outcome: "done" | "busy" | "failed" | "not_applied" | "broken" | "current";
  versionAfter: string;
  errorKind: UserErrorKind | null;
  reference: string | null;
  details: string;
}

export const cliUpdatesCheck = (force = false) => invoke<CliUpdate[]>("cli_updates_check", { force });
/** The installed AI CLIs updated on request only (Antigravity): `latest` is empty. */
export const cliUpdatesOnRequest = () => invoke<CliUpdate[]>("cli_updates_list_on_request");
export const cliUpdatesSkip = (provider: string, version: string) =>
  invoke<void>("cli_updates_skip", { provider, version });
export const cliUpdatesInstall = (provider: string, before: string) =>
  invoke<CliUpdateResult>("cli_updates_install", { provider, before });

/** `cf run` from outside the app: switch it on or off (persisted) and read where it stands. See `agentcli/automation.rs`. */
export const automationSetEnabled = (enabled: boolean) => invoke<boolean>("automation_set_enabled", { enabled });
export const automationStatus = () => invoke<[boolean, string]>("automation_status");

/** Where the app's disk space goes, and what it is safe to give back. See `storage.rs`. */
export const storageUsage = () =>
  invoke<{ categories: { id: string; path: string; bytes: number; files: number; clearable: boolean }[]; free_bytes: number; total_bytes: number }>("storage_usage");
/** Clears what the app rebuilds by itself (`cache`, old `logs`) and returns the bytes freed. */
export const storageClear = (id: string) => invoke<number>("storage_clear", { id });

export const userErrorClassify = (error: string) => invoke<UserError>("user_error_classify", { error });

export interface AiCheckpoint {
  id: string;
  /** Stable action key (`chat`, `fix-finding`, …) — translated in the UI, not here. */
  kind: string;
  /** Unix seconds. */
  created_at: number;
  /** Files that differ from the snapshot right now — exactly what restoring would put back. */
  changed_paths: string[];
}

export const listAiCheckpoints = (repoPath: string) =>
  invoke<AiCheckpoint[]>("list_ai_checkpoints", { repoPath });

/** The changed paths for a single checkpoint.
 *
 * `listAiCheckpoints` fills in `changed_paths` for every row, and each one costs a full working
 * tree walk with recursive untracked — so listing twenty checkpoints is twenty walks. This is the
 * per-row version, for a UI that computes them only for the row the user opens. */
export const aiCheckpointChangedPaths = (repoPath: string, checkpointId: string) =>
  invoke<string[]>("ai_checkpoint_changed_paths", { repoPath, checkpointId });

/** Restores the checkpoint's files. Returns the paths that were put back. */
export const restoreAiCheckpoint = (repoPath: string, checkpointId: string) =>
  invoke<string[]>("restore_ai_checkpoint", { repoPath, checkpointId });

export const deleteAiCheckpoint = (repoPath: string, checkpointId: string) =>
  invoke<void>("delete_ai_checkpoint", { repoPath, checkpointId });

export const defaultCommitTemplate = () => invoke<string>("default_commit_template");

export const defaultAnalyzeTemplate = () => invoke<string>("default_analyze_template");

export const defaultResolveConflictTemplate = () => invoke<string>("default_resolve_conflict_template");

/** The built-in prompt behind the `pipeline_template` setting — see `aiPrompts`. There is no
 *  `defaultPrDescriptionTemplate` beside these three: the PR description prompt is per workspace,
 *  so its default comes from `defaultWorkspacePrompt("pr_description")` like every other kind. */
export const defaultPipelineTemplate = () => invoke<string>("default_pipeline_template");
export const defaultSampleRowsTemplate = () => invoke<string>("default_sample_rows_template");

export const analyzeWorkingChanges = (projectId: string, jobId: string, agent?: ChatAgentOverride | null) =>
  invoke<string>("analyze_working_changes", {
    projectId,
    jobId,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
    agentPrompt: agent?.prompt ?? null,
  });

/** `verifyCommand`, when set, runs after the fix (the project's type check or build): a failure
 * gets the agent one repair turn with the command's output, and the result says how it ended. */
export const resolveFindingWithAi = (projectId: string, findingPrompt: string, runId?: string, verifyCommand?: string | null) =>
  invoke<string>("resolve_finding_with_ai", { projectId, findingPrompt, runId, verifyCommand: verifyCommand ?? null });

/** The project's verification command for "fix with AI": the one saved for it (setting
 * `fix_verify_command:<projectId>`), or what the Reviewer would build it with. Empty when neither. */
export const fixVerifyCommand = (projectId: string) => invoke<string>("fix_verify_command", { projectId });

export interface ChatReply {
  text: string;
  session_id: string | null;
  /** Model id the CLI reported for this turn, or `null` when it didn't report exactly one. */
  model: string | null;
  /** Provider id that answered this turn — the engine that actually ran, not the one currently
   * configured (they differ the moment the routing is changed mid-conversation). */
  provider: string;
  /** Version of the engine CLI, or `null` when it couldn't be read (HTTP engines have none). */
  engine_version: string | null;
  /** When the turn was recorded, RFC 3339 — taken from the persisted row, so the live timestamp
   * and the one on a reopened conversation are the same instant. */
  created_at: string;
  /** How long the engine took to answer, in milliseconds. */
  response_time_ms: number;
  /** The account that answered — `null` for the CLI's system account. */
  account_id?: string | null;
  /** The thread had a session and this turn started a fresh one because the account changed —
   * this chat does not replay history, so the panel says so. */
  account_changed?: boolean;
  /** What the turn changed on disk, as JSON `{"id", "paths"}` — see `parseTurnChanges`. */
  checkpoint?: string | null;
  /** What the engine held in context on the last step of this turn, when it reports it (Claude). */
  context_tokens?: number | null;
  /** Claude compacted its own session in this turn — `context_tokens` is what it kept. */
  engine_compaction?: EngineCompaction | null;
  /** What CodeFlow put in front of the engine besides the question — «Contexto usado». */
  context?: ContextSource[];
  /** The memory a "recuerda que…" in the question saved, approved. */
  learned_memory?: string | null;
  /** What that "recuerda que…" did — see `ai_memory::Remembered`. */
  learned_outcome?: "new" | "approved" | "updated" | "already_known" | null;
  /** What this turn spent, as the engine reported it. Absent/`null` when it reported nothing (not
   *  "free"). One turn's figure, not the conversation's. */
  usage?: TurnUsage | null;
  /** What the user wrote while this turn ran and the model read in it (`steer.rs`) — already filed
   *  with the question. Absent from an older backend. */
  steered?: { id: string; text: string }[];
}

/** `sessionId` is the engine's resume token; `conversationId` is *our* identity for the chat and
 * is what groups turns into one activity. See the Rust command's docs for why they're separate. */
/** When an SDD/Harness agent is active, its provider + model + prompt run this turn as that role.
 * `id` is carried for the UI to show which agent is selected; the backend only uses the rest. */
export interface ChatAgentOverride {
  id?: string;
  provider: string;
  model: string;
  prompt: string;
  /** The agent's account preference: `null`/absent automatic, `"system"`, or an account id. */
  account?: string | null;
}

/** Offers a queued message to the turn `runId` is running (`steer.rs`). `false`: it cannot take it
 *  (another engine, or the turn is over) and the message stays queued for the next turn. */
export const chatSteer = (
  runId: string,
  id: string,
  text: string,
  extra?: {
    /** Staged attachment ids the message carries, resolved in `filesIn`'s folder for `conversationId`. */
    files?: string[];
    filesIn?: "repo" | "chat";
    conversationId?: string;
    skill?: { name: string; source: string; path?: string | null } | null;
  },
) =>
  invoke<boolean>("chat_steer", {
    runId,
    id,
    text,
    files: extra?.files && extra.files.length > 0 ? extra.files : null,
    filesIn: extra?.filesIn ?? null,
    conversationId: extra?.conversationId ?? null,
    skill: extra?.skill ?? null,
  });

/** Takes back a message offered with {@link chatSteer}. `false`: it already reached the model. */
export const chatUnsteer = (runId: string, id: string) => invoke<boolean>("chat_unsteer", { runId, id });

/** Stops one of the processes a turn left in the background; the rest go on. `false`: that turn
 *  cannot stop them one by one (it is over, or its engine does not do it). */
export const chatBackgroundStop = (runId: string, taskId: string) => invoke<boolean>("chat_background_stop", { runId, taskId });

/** How long a turn waits on its processes without news: `minutes`, or as long as it takes with
 *  `null`. `restart` counts again from now. */
export const chatBackgroundWait = (runId: string, minutes: number | null, restart: boolean) =>
  invoke<boolean>("chat_background_wait", { runId, minutes, restart });


/** A repository conversation compacted: `summary` stands in for its first `turns` turns whenever
 *  the conversation is told to an engine again. */
export interface RepoChatCompaction {
  summary: string;
  through: string;
  turns: number;
  createdAt: string;
}

/**
 * Compacts a repository conversation on any engine: its engine writes a summary (on its fast model
 * when it names one) that replaces the earlier turns in what the next question is told. **Runs the
 * engine**, under the conversation's lease; deletes no message; {@link repoChatUncompact} undoes it.
 * `engine`: the one pinned in the panel, if any — otherwise the workspace's chat routing.
 */
export const repoChatCompact = (
  projectId: string,
  conversationId: string,
  engine?: { provider: string; model: string; account?: string | null } | null,
  runId?: string,
  guidance?: string,
) =>
  invoke<RepoChatCompaction>("repo_chat_compact", {
    projectId,
    conversationId,
    provider: engine?.provider ?? null,
    model: engine?.model ?? null,
    account: engine?.account ?? null,
    guidance: guidance?.trim() || null,
    runId: runId ?? null,
  });

/** Undoes a repository conversation's compaction: its turns are told in full again. Free. */
export const repoChatUncompact = (conversationId: string) => invoke<boolean>("repo_chat_uncompact", { conversationId });

/** A repository conversation's compaction, or `null`. */
export const repoChatCompaction = (conversationId: string) => invoke<RepoChatCompaction | null>("repo_chat_compaction", { conversationId });

/** A repository conversation's «Pausar» mark (`chat_pause.rs`), or `null` when it is not paused. */
export const repoChatPause = (conversationId: string) =>
  invoke<import("./chatCommands").ChatPause | null>("repo_chat_pause", { conversationId });
/** When a paused repository conversation carries on by itself (ms since the epoch), or `0`. */
export const repoChatPauseArm = (conversationId: string, resumeAt: number) =>
  invoke<void>("repo_chat_pause_arm", { conversationId, resumeAt });
/** Leaves a paused repository conversation as a stopped one. */
export const repoChatPauseClear = (conversationId: string) => invoke<void>("repo_chat_pause_clear", { conversationId });
/** The paused repository conversations whose time to carry on by itself has come. */
export const repoChatPausesDue = () =>
  invoke<{ projectId: string; conversationId: string }[]>("repo_chat_pauses_due");

/** `stream` asks a streaming engine (Claude) to write the reply to `ai:chat-delta` as it goes, keyed
 *  by `runId`. The phone never sets it: deltas are not forwarded to it, and the reply still arrives
 *  whole in the returned value either way. */
export const sendChatMessage = (
  projectId: string,
  message: string,
  sessionId: string | null,
  conversationId: string,
  runId?: string,
  agent?: ChatAgentOverride | null,
  stream?: boolean,
  /** A skill picked in the composer — see `chatSend`. */
  skill?: { name: string; source: string; path: string | null } | null,
  /** Ids of images staged for this turn (`repoChatAttachFile`/`Bytes`) — never paths. */
  attachments?: string[] | null,
  /** The composer's thinking level (`low`…`max`); empty or absent leaves the CLI's own default. */
  effort?: string | null,
  /** Plan mode: the turn runs read-only and answers with a plan. */
  plan?: boolean,
  /** The editor's state for this question — see `lib/editorContext`. */
  editor?: EditorContextPayload | null,
  /** The composer's permissions: `"full"` («Completo») asks nothing — see `lib/chatPermissions`. */
  permissions?: "full" | null,
  /** The composer's «Subagentes» — see `lib/chatSubagents`. */
  subagents?: ChatSubagents | null,
  /** Other repositories of the workspace this turn may read and change too (project ids), picked
   *  in the chat's «repos» chip. Absent or empty: only the chat's own. */
  repos?: string[] | null,
  /** Guide mode, sent with `plan`: the turn answers with a step-by-step for the person — see
   *  `lib/chatMode`. */
  guide?: boolean,
) =>
  invoke<ChatReply>("send_chat_message", {
    projectId,
    message,
    sessionId,
    conversationId,
    runId,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
    agentPrompt: agent?.prompt ?? null,
    agentAccount: agent?.account ?? null,
    stream: stream ?? null,
    skill: skill ?? null,
    attachments: attachments && attachments.length > 0 ? attachments : null,
    effort: effort || null,
    plan: plan ?? null,
    guide: guide || null,
    editor: editor ?? null,
    permissions: permissions ?? null,
    subagents: subagents ?? null,
    repos: repos && repos.length > 0 ? repos : null,
  });

// ---------- pull requests (Azure DevOps / GitHub / GitLab) ----------

/**
 * Checks an org + PAT pair against Azure DevOps *before* it is saved, resolving to the display
 * name of the account the token belongs to and rejecting with why it didn't work.
 *
 * The token is passed in rather than read from the keychain precisely so this can gate the save:
 * storing first would let a bad token overwrite a good one.
 */
export const adoVerifyPat = (org: string, pat: string) => invoke<string>("ado_verify_pat", { org, pat });

export const adoListProjects = (org: string) => invoke<AdoProject[]>("ado_list_projects", { org });

export const adoListRepos = (org: string, project: string) =>
  invoke<AdoRepo[]>("ado_list_repos", { org, project });

/** Auto-detects the PR host (Azure DevOps, GitHub or GitLab) straight from the repo's git remote. */
export const autoLinkProject = (projectId: string) =>
  invoke<AutoLinkResult>("auto_link_project", { projectId });

export const linkProjectAdo = (id: string, adoOrg: string, adoProject: string, adoRepoId: string) =>
  invoke<void>("link_project_ado", { id, adoOrg, adoProject, adoRepoId });

export const linkProjectGithub = (id: string, githubOwner: string, githubRepo: string, githubHost: string) =>
  invoke<void>("link_project_github", { id, githubOwner, githubRepo, githubHost });

/** Links a project to a GitLab project by its **full path**, groups and all
 * (`acme/backend/auth`) — the identifier GitLab's own API takes, and the reason there is no
 * owner/repo pair here the way there is for GitHub. */
export const linkProjectGitlab = (id: string, gitlabProject: string, gitlabHost: string) =>
  invoke<void>("link_project_gitlab", { id, gitlabProject, gitlabHost });

/** Links a project to a Bitbucket Cloud repository by workspace and repository slug. */
export const linkProjectBitbucket = (id: string, workspace: string, repo: string) =>
  invoke<void>("link_project_bitbucket", { id, workspace, repo });

/** Opens the project's repository home page (GitHub / GitLab / Azure DevOps) in the browser. */
export const openRepoInBrowser = (projectId: string) =>
  invoke<void>("open_repo_in_browser", { projectId });

/** One page of the repository's pull requests: `scope` open (the default) · closed · all, `page`
 * 1-based. The list used to be one page of every state, where an older open PR fell off the end. */
export const listPullRequestsPage = (projectId: string, scope: import("../../types/domain").PrListScope, page: number) =>
  invoke<import("../../types/domain").PrPage>("list_pull_requests_page", { projectId, scope, page });

/** One pull request, read directly from its host — however old, whatever its state. */
export const getPullRequest = (projectId: string, prId: number) =>
  invoke<PullRequestSummary>("get_pull_request", { projectId, prId });

// ---------------------------------------------------------------------------
// CI/CD pipelines
// ---------------------------------------------------------------------------
//
// All five dispatch on the same `linked_repo` the pull-request commands do, so nothing here
// takes a provider: the project already knows which host it belongs to, and having the UI say it
// a second time is how the two answers eventually disagree.

/**
 * Whether this repository should have a Pipelines tab at all, and against which host.
 *
 * The authoritative half of the gate. The tab itself is decided synchronously from
 * `pipelinesAvailable()` so it never flickers, but that helper re-implements `linked_repo`'s
 * provider precedence in TypeScript; this is the answer from the function that precedence
 * actually lives in, and it is what the view reports when the two could differ.
 */
export const pipelineAvailability = (projectId: string) =>
  invoke<PipelineAvailability>("pipeline_availability", { projectId });

/** The most recent runs, newest first. `branch` narrows to one ref; `limit` caps the page. */
export const listPipelineRuns = (projectId: string, branch: string | null, limit: number) =>
  invoke<PipelineRun[]>("list_pipeline_runs", { projectId, branch, limit });

/**
 * One run plus its jobs.
 *
 * The run comes back too, not just the jobs, because for two of the three providers the run's own
 * status can only be settled once the jobs are known — GitHub has no "passed with warnings" and
 * GitLab doesn't put it in the list response. The row in the list is corrected from this.
 */
/**
 * Runs a pipeline again.
 *
 * `failedOnly` is honoured where the host has a verb for it and ignored where its only retry verb
 * already means that — see `rerun_pipeline`. The UI names what it is about to do per provider
 * rather than offering one option that means three things.
 */
export const rerunPipeline = (projectId: string, runId: string, failedOnly: boolean) =>
  invoke<void>("rerun_pipeline", { projectId, runId, failedOnly });

/** Stops a run that is still going. */
export const cancelPipeline = (projectId: string, runId: string) =>
  invoke<void>("cancel_pipeline", { projectId, runId });

export const pipelineRunDetail = (projectId: string, runId: string) =>
  invoke<PipelineRunDetail>("pipeline_run_detail", { projectId, runId });

/** One job's log, as the host served it, capped at 5 MB. `logRef` is Azure's second identifier. */
export const fetchPipelineJobLog = (
  projectId: string,
  runId: string,
  jobId: string,
  logRef: string | null,
) => invoke<JobLog>("fetch_pipeline_job_log", { projectId, runId, jobId, logRef });

/** One problem actionlint found — `ci_cmd::WorkflowLint`. */
export interface ActionlintHit {
  message: string;
  filepath: string;
  line: number;
  column: number;
  kind: string;
}

/** actionlint over the repository's workflows; `null` when it is not installed here. */
export const ciActionlint = (repoPath: string) => invoke<ActionlintHit[] | null>("ci_actionlint", { repoPath });

/** One job's whole log (up to 200 MB) written to `destination`. Returns `[bytes, truncated]`. */
export const savePipelineJobLog = (
  projectId: string,
  runId: string,
  jobId: string,
  logRef: string | null,
  destination: string,
) => invoke<[number, boolean]>("save_pipeline_job_log", { projectId, runId, jobId, logRef, destination });

/**
 * Asks the AI why a job failed, with the log, the CI definition and the repository itself in
 * front of it.
 *
 * `aiRunId` is minted by the caller (`newRunId("pipeline")`) before the invoke, like every other
 * tracked run in this app: the backend cannot hand back an id the frontend needs in order to
 * subscribe to the events the run is already emitting.
 */
export const analyzePipelineFailure = (
  projectId: string,
  runId: string,
  jobId: string,
  logRef: string | null,
  aiRunId: string,
) => invoke<string>("analyze_pipeline_failure", { projectId, runId, jobId, logRef, aiRunId });

/** What the "Run pipeline" dialog opens with: the startable pipelines, the default branch, and
 *  GitHub's environments. Whether a workflow declares `workflow_dispatch` is read from its file. */
export const pipelineLaunchContext = (projectId: string) =>
  invoke<import("../../types/domain").PipelineLaunchContext>("pipeline_launch_context", { projectId });

/** A pipeline file as the host has it at `refName` — the fallback for a working copy without it.
 *  `null` when the host has no such file there. */
export const pipelineDefinitionFile = (projectId: string, path: string, refName: string | null) =>
  invoke<string | null>("pipeline_definition_file", { projectId, path, refName });

/** Starts a run by hand. `run_id` comes back when the host says which run it started. */
export const startPipeline = (projectId: string, request: import("../../types/domain").StartPipelineRequest) =>
  invoke<import("../../types/domain").StartedPipeline>("start_pipeline", { projectId, request });

/** Approves or rejects a gate of kind `approval`. The comment is required. */
export const reviewPipelineGate = (
  projectId: string,
  runId: string,
  gateId: string,
  approve: boolean,
  comment: string,
) => invoke<void>("review_pipeline_gate", { projectId, runId, gateId, approve, comment });

/** Starts a GitLab manual job, with job variables. */
export const playPipelineJob = (
  projectId: string,
  jobId: string,
  variables: import("../../types/domain").PipelineVariable[],
) => invoke<void>("play_pipeline_job", { projectId, jobId, variables });

/** A run's artifacts — asked for when the list is opened, never polled. */
export const listPipelineArtifacts = (projectId: string, runId: string) =>
  invoke<import("../../types/domain").PipelineArtifact[]>("list_pipeline_artifacts", { projectId, runId });

/**
 * Downloads one artifact to `destination` (from the save dialog), as the zip the host delivers.
 * Progress arrives on `ci:artifact` carrying `transferId`, minted by the caller before the invoke.
 * Resolves to the bytes written.
 */
export const downloadPipelineArtifact = (
  projectId: string,
  runId: string,
  artifactId: string,
  destination: string,
  transferId: string,
) =>
  invoke<number>("download_pipeline_artifact", { projectId, runId, artifactId, destination, transferId });

/** Stops a download at its next chunk; the partial file is removed. */
export const cancelPipelineArtifactDownload = (transferId: string) =>
  invoke<void>("cancel_pipeline_artifact_download", { transferId });

/** Resolves a pasted pull-request or merge-request URL — GitHub (including Enterprise), GitLab
 * (including self-managed) or Azure DevOps — into the PR plus the local repository it belongs to,
 * linking that repository to its host when it wasn't already, so the review runs with the
 * project's full context. */
export const resolvePrLink = (url: string) => invoke<PrLinkResolution>("resolve_pr_link", { url });

export const listPrCommentThreads = (projectId: string, prId: number) =>
  invoke<PrCommentThread[]>("list_pr_comment_threads", { projectId, prId });

/** Closes one comment thread on the host — Azure's "fixed", GitHub's resolved review thread —
 * leaving `body` on it first when given. `wontFix` closes it as *won't fix* instead of *fixed*
 * (Azure distinguishes the two; GitHub has one resolved state), which is what an answered-but-not-
 * applied comment actually is. */
export const resolvePrCommentThread = (
  projectId: string,
  prId: number,
  threadId: number,
  body: string | null,
  wontFix: boolean,
) => invoke<ThreadCloseOutcome>("resolve_pr_comment_thread", { projectId, prId, threadId, body, wontFix });

/** Drafts a reply to a PR comment thread with AI. `conversation` is the thread as text and `note`
 * the gist the reply should carry; returns prose for the user to edit — nothing is posted. */
/** `workspaceId` is the workspace the review is open in — what lets its default AI account apply. */
export const draftPrCommentReply = (conversation: string, note: string | null, runId: string, workspaceId?: string | null) =>
  invoke<string>("draft_pr_comment_reply", { conversation, note, runId, workspaceId: workspaceId ?? null });

/** `force` answers a skip that asked — a draft, a merged PR. Only ever set in reply to a
 * {@link REVIEW_SKIPPED} message the user chose to override; a review never assumes it. */
export const reviewPullRequest = (
  projectId: string,
  prId: number,
  jobId: string,
  level: string,
  force = false,
  agent?: ChatAgentOverride | null,
  /** How hard this review thinks (`low`…`max`); empty keeps the level's own. */
  effort = "",
) =>
  invoke<string>("review_pull_request", {
    projectId,
    prId,
    jobId,
    level,
    force,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
    agentPrompt: agent?.prompt ?? null,
    agentAccount: agent?.account ?? null,
    effort: effort || null,
  });

/** Prefix the backend puts on a review it stopped to ask about, so the panel can offer "review
 * anyway" instead of rendering a perfectly ordinary draft as a failure. Mirrors
 * `review_pipeline::SKIP_MARKER`. */
export const REVIEW_SKIPPED = "REVIEW_SKIPPED::";

/** What a review would read and roughly cost, measured from the refs already on disk — see
 * `review_pipeline::ReviewPreview`. An estimate: the review itself fetches first. */
export interface ReviewPreview {
  files: number;
  deleted: number;
  outOfScope: number;
  groups: number;
  /** Model invocations at most: reviewers, cross-file pass, closing pass. */
  passes: number;
  degraded: number;
  /** Tokens CodeFlow itself sends — not what the model reads on its own afterwards. */
  inputTokens: number;
  delta: boolean;
  skip: { reason: string; requiresConfirmation: boolean } | null;
}

export const previewPrReview = (projectId: string, prId: number, level: string) =>
  invoke<ReviewPreview>("preview_pr_review", { projectId, prId, level });

/** What a PR gained after the commit a review read (`git::diff::ChangesSince`). */
export interface PrChangesSince {
  /** Newest first, capped; `total_commits` counts them all. */
  commits: { short_id: string; summary: string; author: string; timestamp: number }[];
  total_commits: number;
  files: string[];
  /** The branch was rebased or force-pushed, so commits already read may come back as new. */
  rewritten: boolean;
}

/** Fetches only when the clone lacks `headSha`; no AI involved. */
export const getPrChangesSinceReview = (
  projectId: string,
  pr: { id: number; source_branch: string; target_branch: string },
  reviewedSha: string,
  headSha: string,
) =>
  invoke<PrChangesSince>("get_pr_changes_since_review", {
    projectId,
    prId: pr.id,
    sourceBranch: pr.source_branch,
    targetBranch: pr.target_branch,
    reviewedSha,
    headSha,
  });

/** One depth level as the settings screen edits it — every value resolved, so the screen shows
 * what a review will really run under even before anything is customised. */
export interface ReviewLevelSettings {
  level: string;
  minConfidence: number;
  minConfidenceBlocker: number;
  severities: string[];
  lenses: number[];
  subagents: boolean;
  nitpicks: boolean;
  filesPerGroup: number;
  maxGroups: number;
  crossFile: boolean;
  /** How hard the reviewers think: `low` · `medium` · `high` · `max`, or `""` for the CLI's default. */
  effort: string;
  /** The severities that get a second look (a refutation pass) before they are reported. */
  verify: string[];
  /** Below this % of lines covered by the PR's own CI, the report warns (non-blocking). `0` = never. */
  warnCodeCoverageBelowPct: number;
}

/** The workspace's whole PR review policy. The numbers the engine enforces and freezes into every
 * saved review — deliberately apart from the prompts, which are text handed to a model. */
/** The review's deterministic pass, per workspace: the pre-scan of the added lines (secrets, debug
 * leftovers, new dependencies, `.env` files) and the rules that hand the reviewers verified facts. */
export interface DeterministicConfig {
  prescan: boolean;
  rules: boolean;
  /** Per-rule switches by id; a rule absent here keeps its own default. */
  ruleOverrides: Record<string, boolean>;
}

/** One deterministic rule as `review::deterministic::RuleInfo` describes it. */
export interface ReviewRuleInfo {
  id: string;
  title: string;
  severity: string;
  categories: string[];
  paths: string[];
  levels: string[];
  enabledByDefault: boolean;
}

export interface ReviewEngineConfig {
  levels: ReviewLevelSettings[];
  qualityGate: { blockingSeverities: string[] };
  scope: { include: string[]; exclude: string[] };
  graph: { enabled: boolean; maxSymbols: number; maxCallers: number };
  bundles: { contextLines: number; maxLinesPerFile: number; maxKbPerGroup: number };
  workers: { maxParallel: number };
  /** The categories this repository keeps dismissing get a higher confidence bar — never a filter. */
  calibration: { enabled: boolean; minSamples: number; minRate: number; maxCategories: number; minConfidence: number };
  /** Pull requests that move reviewed work between long-lived branches ask before being reviewed. */
  triage: { promotion: { enabled: boolean; source: string[]; target: string[] } };
  /** The pre-scan and the deterministic rules — see `review::deterministic`. Optional on the way in
   * so a backend that predates them still loads. */
  deterministic?: DeterministicConfig;
  /** Every deterministic rule the backend knows. Read-only: ignored when saved. */
  ruleCatalog?: ReviewRuleInfo[];
  /** Every lens the catalog knows, as `[number, label]` — from the editable `review_lenses`
   * prompt, so the level editor offers them by name rather than by number. */
  lensCatalog: [number, string][];
}

export const getReviewEngineConfig = (workspaceId: string) =>
  invoke<ReviewEngineConfig>("get_review_engine_config", { workspaceId });

export const setReviewEngineConfig = (workspaceId: string, config: ReviewEngineConfig) =>
  invoke<void>("set_review_engine_config", { workspaceId, config });

export const resetReviewEngineConfig = (workspaceId: string) =>
  invoke<void>("reset_review_engine_config", { workspaceId });

/** Reviews a pull request from its link alone: the diff comes from the host's API, not from a
 * working copy. Weaker than {@link reviewPullRequest} by construction — the model sees the diff
 * but not the surrounding codebase. It is recorded in `workspace_activity` rather than job
 * history: no project to file it under, but the workspace it ran in outlives the session.
 * `jobId` doubles as the run id the CLI streams on, which is what makes the live log and the
 * stop button work. */
export const reviewPrFromLink = (
  url: string,
  jobId: string,
  level: string,
  workspaceId: string,
  agent?: ChatAgentOverride | null,
  /** The human already said "review it anyway" to the question a first review asked (a promotion). */
  force = false,
  /** How hard this review thinks (`low`…`max`); empty keeps the level's own. */
  effort = "",
) =>
  invoke<string>("review_pr_from_link", {
    url,
    jobId,
    level,
    workspaceId,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
    agentPrompt: agent?.prompt || null,
    agentAccount: agent?.account ?? null,
    force,
    effort: effort || null,
  });

/** One human-selected finding to post. `id` (its `F-NNN`) is what matches it to its stored finding
 * and thread; `file` + `category` are the fallback the backend uses when an item carries no id. */
export interface PostFindingItem {
  id: string;
  file: string | null;
  category: string;
  content: string;
  location: FindingLocation | null;
}

/** Posts the selected findings to the PR, reconciling threads (new / reply / resolve) against the
 * saved run (`runId`), plus an optional summary comment. Every item is attempted; the outcome says
 * item by item what landed, so a partial publish is never reported as nothing posted. */
export const publishPrReview = (
  projectId: string,
  prId: number,
  runId: string,
  items: PostFindingItem[],
  postSummary: boolean,
  summary: string | null,
  /** Also close, on the host, the threads of the findings this run holds as resolved. */
  closeResolved = false,
) =>
  invoke<import("../../types/domain").PublishOutcome>("publish_pr_review", {
    projectId,
    prId,
    runId,
    items,
    postSummary,
    summary,
    closeResolved,
  });

/** Posts the findings of a link-only review, addressed by URL. There's no saved run to reconcile
 * against, so each finding opens a fresh thread rather than continuing an earlier one. */
export const postPrLinkReviewComment = (
  url: string,
  items: PostFindingItem[],
  postSummary: boolean,
  summary: string | null,
  /** The saved run being published — link reviews keep memory, so a publish reconciles against it. */
  runId: string | null = null,
  closeResolved = false,
) =>
  invoke<import("../../types/domain").PublishOutcome>("post_pr_link_review_comment", {
    url,
    items,
    postSummary,
    summary,
    runId,
    closeResolved,
  });

export type PrAction = "approve" | "request_changes" | "close";

/** Approves / requests changes on / closes the PR on its host, returning the pull request as the
 * host reports it afterwards plus the Activity row the action was filed under. */
export const actOnPullRequest = (projectId: string, prId: number, action: PrAction, body?: string) =>
  invoke<PrActionOutcome>("act_on_pull_request", { projectId, prId, action, body });

/** What the signed-in user has already decided on this PR, read from the host. */
export const prReviewDecision = (projectId: string, prId: number) =>
  invoke<PrDecision>("pr_review_decision", { projectId, prId });

/** AI-drafts a PR title + body from the diff between two branches (no host call — local git). */
export const generatePrDescription = (
  projectId: string,
  sourceBranch: string,
  targetBranch: string,
  runId?: string,
) => invoke<PrDescriptionDraft>("generate_pr_description", { projectId, sourceBranch, targetBranch, runId });

/**
 * Work items a pull request could be linked to. Azure DevOps only — resolves to `[]` for a GitHub
 * or GitLab project rather than failing, so the picker can ask unconditionally.
 *
 * An empty `query` asks for the caller's own open items, which is the useful list before anything
 * has been typed.
 */
export const searchWorkItems = (projectId: string, query: string) =>
  invoke<WorkItem[]>("search_work_items", { projectId, query });
/** Work items in an Azure project — or the whole organisation when `project` is empty — by id or
 *  title; an empty query lists your open ones. */
export const adoSearchWorkItems = (org: string, project: string, query: string) =>
  invoke<WorkItem[]>("ado_search_work_items", { org, project: project || null, query });

/** Opens a PR on the project's linked host. Returns the created PR. */
export const createPullRequest = (
  projectId: string,
  title: string,
  description: string,
  sourceBranch: string,
  targetBranch: string,
  draft: boolean,
  /** Azure DevOps only; ignored elsewhere. Linking happens after the PR exists — a failed link is
   *  logged rather than failing the call, because by then the pull request is real. */
  workItemIds?: number[],
) =>
  invoke<PullRequestSummary>("create_pull_request", {
    projectId,
    title,
    description,
    sourceBranch,
    targetBranch,
    draft,
    workItemIds: workItemIds ?? null,
  });

// ---------- filesystem (embedded editor) ----------

export const listDir = (repoPath: string, subPath?: string) =>
  invoke<FileEntry[]>("list_dir", { repoPath, subPath: subPath ?? null });

export const readFileText = (repoPath: string, relPath: string) =>
  invoke<string>("read_file_text", { repoPath, relPath });

/** What the editor's gutter compares the buffer against: the file's index copy, or HEAD's when
 *  `staged`. `null` for a file git has no text copy of. See `git::diff::quick_diff_base`. */
export const quickDiffBase = (repoPath: string, filePath: string, staged: boolean) =>
  invoke<string | null>("quick_diff_base", { repoPath, filePath, staged });

/** One page of a file's bytes — the editor's hex view. `total` is the whole file's size. */
export const readFileBytes = (repoPath: string, relPath: string, offset: number, len: number) =>
  invoke<{ bytes: number[]; total: number }>("read_file_bytes", { repoPath, relPath, offset, len });

export const writeFileText = (repoPath: string, relPath: string, content: string) =>
  invoke<void>("write_file_text", { repoPath, relPath, content });

/** A file's bytes as the editor last read or wrote them — what a save checks the disk against.
 *  `hash` (SHA-256, hex) decides; it is empty for a file too large to be read. See
 *  `fsops::DiskVersion`. */
export interface DiskVersion {
  mtime_ms: number;
  size: number;
  hash: string;
}

/** A file as the editor opens it — only `text` is an editable buffer. See `fsops::EditorFile`. */
export type EditorFile =
  | { kind: "text"; text: string; version: DiskVersion }
  /** Another encoding, decoded to be edited and saved back in it (`encoding` on the write). */
  | { kind: "legacy"; text: string; encoding: string; version: DiskVersion }
  | { kind: "image"; mime: string; base64: string; version: DiskVersion }
  | { kind: "binary"; size: number; version: DiskVersion }
  /** Nothing read. `can_force`: "open anyway" is on offer. */
  | { kind: "tooLarge"; size: number; can_force: boolean; version: DiskVersion };

/** The editor's read. `allowLarge` is a tab's "open anyway", which raises the read cap. `encoding`
 *  is «Reopen with encoding»: the text read as that instead of what the bytes suggest. */
export const readEditorFile = (repoPath: string, relPath: string, allowLarge = false, encoding?: string | null) =>
  invoke<EditorFile>("read_editor_file", { repoPath, relPath, allowLarge, encoding: encoding ?? null });

/** The disk version of an open tab's file now, or `null` when nothing is there. `known` comes
 *  straight back, unread, while the file's timestamp and size still match it. */
export const statEditorFile = (repoPath: string, relPath: string, known: DiskVersion | null) =>
  invoke<DiskVersion | null>("stat_editor_file", { repoPath, relPath, known });

/** The editor's save: refuses (see `isChangedOnDisk` in `lib/editorFiles`) when the file is no
 *  longer the one `expected` describes; `expected: null` overwrites. Returns the version written. */
export const writeEditorFile = (
  repoPath: string,
  relPath: string,
  content: string,
  expected: DiskVersion | null,
  /** The file's encoding when it is not UTF-8 — `null` writes UTF-8. Refused with
   *  `unmappable-characters` when the text does not fit it. */
  encoding: string | null = null,
) => invoke<DiskVersion>("write_editor_file", { repoPath, relPath, content, expected, encoding });

/** Writes an exported binary to an absolute path — the one the user picked in a native save
 * dialog, which is what authorises writing outside the repo. */
/** A `.json` the user picked in the native open dialog (≤ 5 MB) — see `read_picked_json`. */
export const readPickedJson = (path: string) => invoke<string>("read_picked_json", { path });

export const writeFileBytes = (path: string, contents: Uint8Array) =>
  invoke<void>("write_file_bytes", { path, contents: Array.from(contents) });

/** Moves a file or folder into `destDir` (repo-relative; `""` is the repo root), keeping its
 * name. Returns the new repo-relative path. */
export const movePath = (repoPath: string, fromRel: string, destDir: string) =>
  invoke<string>("move_path", { repoPath, fromRel, destDir });

/** What an external drop landed, and what it deliberately didn't. */
export interface ImportOutcome {
  /** Repo-relative paths of everything copied in. */
  copied: string[];
  /** Names left alone because the destination already had one — never overwritten. */
  skipped: string[];
}

/** Copies files and folders from anywhere on disk into `destDir` (repo-relative; `""` is the repo
 * root) — what dragging a selection out of Finder/Explorer onto the editor does. `sources` are the
 * absolute paths the platform handed over with the drag. */
export const copyIntoRepo = (repoPath: string, destDir: string, sources: string[]) =>
  invoke<ImportOutcome>("copy_into_repo", { repoPath, destDir, sources });

/** Copies a file or folder that is already in the project — the *file*, not its path text — into
 * `destDir` (repo-relative; `""` is the root): the explorer's Copy then Paste. A name already taken
 * there gets VS Code's ` copy` suffix (`a copy.ts`, `a copy 2.ts`) rather than being overwritten.
 * Returns the new repo-relative path. */
export const copyPath = (repoPath: string, fromRel: string, destDir: string) =>
  invoke<string>("copy_path", { repoPath, fromRel, destDir });

/** Copies a file or folder from an absolute path anywhere on disk — another repository, another
 * window's explorer, the file manager's clipboard — into `destDir` (repo-relative; `""` is the
 * root), under a free ` copy` name when the name is taken. Returns the new repo-relative path. */
export const copyExternalPath = (repoPath: string, source: string, destDir: string) =>
  invoke<string>("copy_external_path", { repoPath, source, destDir });

/** The files on the system clipboard (copied in Finder/Explorer) and the clipboard's change
 * counter at the time — see `explorer_bridge.rs`. `stamp` is `null` where the platform has none. */
export interface SystemClipboardFiles {
  stamp: number | null;
  paths: string[];
}

export const systemClipboardFiles = () => invoke<SystemClipboardFiles>("system_clipboard_files");

/** The system clipboard's change counter alone, recorded by the explorer's own Copy. */
export const systemClipboardStamp = () => invoke<number | null>("system_clipboard_stamp");

/** Text on the system clipboard through the platform's own tool — `lib/clipboard.ts` falls back to
 *  these when the webview refuses `navigator.clipboard`. */
export const clipboardWriteText = (text: string) => invoke<void>("clipboard_write_text", { text });
export const clipboardReadText = () => invoke<string>("clipboard_read_text");

/** Which other window of the app is under the pointer, and where in its page (CSS pixels). */
export interface WindowPoint {
  label: string;
  x: number;
  y: number;
}

export const windowUnderCursor = () => invoke<WindowPoint | null>("window_under_cursor");

/** One line of a generated tree. See `fsops::dir_tree`. */
export interface TreeRow {
  /** Folders between this entry and the one the tree was generated on: 0 for its own contents. */
  depth: number;
  name: string;
  is_dir: boolean;
  /** The last of its siblings — drawn with `┗` rather than `┣`. */
  last: boolean;
}

/** A folder's structure as the rows the explorer's "Generate Tree" prints. */
export interface DirTree {
  /** The folder's own name, or the repository's for the root. */
  name: string;
  rows: TreeRow[];
  /** The walk stopped at `maxEntries`, so the rows end before the folder does. */
  truncated: boolean;
}

/** Walks `relDir` (`""` for the root) the way the explorer lists it, leaving out `hidden` (the
 * explorer's hidden entries) and not walking into folders git ignores. */
export const dirTree = (repoPath: string, relDir: string, hidden: string[], maxEntries: number) =>
  invoke<DirTree>("dir_tree", { repoPath, relDir, hidden, maxEntries });

/** Creates a folder, and any missing parents — so `a/b/c` typed into one box works in one go. */
export const createDir = (repoPath: string, relPath: string) =>
  invoke<void>("create_dir", { repoPath, relPath });

/** Creates an empty file, and any missing parent folders: `docs/api/spec.md` makes `docs` and
 * `docs/api` on the way. Refuses rather than truncating a file that already exists. */
export const createFile = (repoPath: string, relPath: string) =>
  invoke<void>("create_file", { repoPath, relPath });

/** Renames a file or folder in place, keeping it in the same parent. `newName` is a plain name —
 * no separators. Returns the new repo-relative path. */
export const renamePath = (repoPath: string, fromRel: string, newName: string) =>
  invoke<string>("rename_path", { repoPath, fromRel, newName });

/** Sends a file or folder to the OS trash, so a mis-aimed click is recoverable from Finder. */
/** One file of a chat turn: the checkpoint's copy and the one on disk (`null` = absent), or
 *  `binary` when either is not text. See `checkpoint_cmd::ai_checkpoint_file`. */
export interface TurnFile {
  before: string | null;
  after: string | null;
  binary: boolean;
  revision: string;
}

export const aiCheckpointFile = (repoPath: string, checkpointId: string, path: string) =>
  invoke<TurnFile>("ai_checkpoint_file", { repoPath, checkpointId, path });

export interface ReviewedEdit {
  path: string;
  expectedRevision: string;
  /** null restores the checkpoint; text discards one reviewed hunk. */
  content: string | null;
}

export interface AssistantChatHit {
  projectId: string;
  conversationId: string;
  snippet: string;
}

export const searchAssistantChats = (projectIds: string[], workspaceId: string | null, query: string) =>
  invoke<AssistantChatHit[]>("search_assistant_chats", { projectIds, workspaceId, query });

export const restoreAiCheckpointPaths = (repoPath: string, checkpointId: string, edits: ReviewedEdit[]) =>
  invoke<string[]>("restore_ai_checkpoint_paths", { repoPath, checkpointId, edits });

/** «Deshacer el turno»: every file a workspace-chat turn changed, in every repository, back to how it
 *  was before the turn. Validated in full before anything is written; reverts later edits to those
 *  files too. Returns the absolute paths it put back. */
export const restoreAiTurn = (parts: { repoPath: string; checkpointId: string; paths: string[] }[]) =>
  invoke<string[]>("restore_ai_turn", { parts });

/** What `restoreChatFiles` left to change one's mind with: `restoreAiTurn` takes it as it is. */
export interface RewindUndo {
  repoPath: string;
  checkpointId: string;
  paths: string[];
}

/** «Volver a este punto»: puts each file back as its restore point has it. Nothing is written when a
 *  point is gone or a file changed since `revision` was read (`CHECKPOINT_CONFLICT:`). */
export const restoreChatFiles = (parts: { repoPath: string; checkpointId: string; files: { path: string; revision: string }[] }[]) =>
  invoke<RewindUndo[]>("restore_chat_files", { parts });

/** A version of a file in the editor's local history (`local_history.rs`); `savedAt` in unix ms. */
export interface LocalVersion {
  id: string;
  savedAt: number;
  bytes: number;
}

export const localHistoryList = (repoPath: string, relPath: string) =>
  invoke<LocalVersion[]>("local_history_list", { repoPath, relPath });

export const localHistoryRead = (repoPath: string, relPath: string, id: string) =>
  invoke<string>("local_history_read", { repoPath, relPath, id });

export const deletePath = (repoPath: string, relPath: string) =>
  invoke<void>("delete_path", { repoPath, relPath });

export const openInDefaultApp = (repoPath: string, relPath: string) =>
  invoke<void>("open_in_default_app", { repoPath, relPath });

export const revealInFileManager = (path: string) => invoke<void>("reveal_in_file_manager", { path });

/** Every non-ignored file in the repo, repo-relative — the corpus "go to file" filters over. */
export const listRepoFiles = (repoPath: string) => invoke<string[]>("list_repo_files", { repoPath });

/** The files under the repo's dependency folders (`node_modules`, `.venv`, `vendor`) — gitignored, so
 * `listRepoFiles` never has them. What «Buscar en todo» adds with "include dependencies". */
export const listDependencyFiles = (repoPath: string) => invoke<string[]>("list_dependency_files", { repoPath });

export interface SearchHit {
  path: string;
  /** 1-based. */
  line_no: number;
  line: string;
}

export interface SearchOutcome {
  hits: SearchHit[];
  /** True when `maxResults` cut the list short. */
  truncated: boolean;
}

/** The find box's toggles. `include`/`exclude` are comma-separated globs; a pattern without a
 * slash matches by file name at any depth (`*.ts`). */
export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
}

export interface ReplaceOutcome {
  replacements: number;
  files: number;
  /** Snapshot taken before anything was written — restorable from the restore-points list. */
  checkpoint_id: string | null;
  /** Files that matched but were left alone because they are not UTF-8 (repo-relative). */
  skipped_not_utf8: string[];
}

export const searchRepo = (repoPath: string, query: string, options: SearchOptions, maxResults = 500) =>
  invoke<SearchOutcome>("search_repo", { repoPath, query, options, maxResults });

/** Rewrites every match, across the repo or within `onlyPath`. Writes to disk — the backend
 * checkpoints first so the whole thing can be undone as a unit. */
export const replaceInRepo = (
  repoPath: string,
  query: string,
  replacement: string,
  options: SearchOptions,
  onlyPath?: string | null,
) => invoke<ReplaceOutcome>("replace_in_repo", { repoPath, query, replacement, options, onlyPath: onlyPath ?? null });

/** Rewrites `selection` per `instruction` and returns the replacement text. Nothing is written
 * to disk — the editor applies it to its buffer, so it stays undoable. */
export const inlineEditWithAi = (
  relPath: string,
  fileContent: string,
  selection: string,
  instruction: string,
  runId?: string,
  /** The workspace of the file being edited — what lets its default AI account apply. */
  workspaceId?: string | null,
) =>
  invoke<string>("inline_edit_with_ai", {
    relPath,
    fileContent,
    selection,
    instruction,
    runId,
    workspaceId: workspaceId ?? null,
  });

// ---------- activity log (AI chat history / conversations) ----------

export const listChatConversations = (projectId: string, search?: string) =>
  invoke<ChatConversationSummary[]>("list_chat_conversations", { projectId, search: search ?? null });

/**
 * One conversation's turns, **without their traces** unless `withTrace` says otherwise.
 *
 * A trace reaches ~600 KB a turn, so the eager read moved up to ~18 MB per reopened conversation.
 * Read light, a turn that has a trace comes back with `trace: ""` — present, not sent — and `null`
 * when it has none; the bubble's disclosure fetches the one it is asked for through `getTurnTrace`
 * (see `lib/turnTrace.ts`).
 */
export const getChatConversation = (projectId: string, sessionId: string, withTrace = false) =>
  invoke<ActivityLogEntry[]>("get_chat_conversation", { projectId, sessionId, withTrace });

/** One turn's stored trace, by row id — an `activity_log` turn (repo chat, agent tasks) or a chat
 * workspace message alike. `null` when it has none. */
export const getTurnTrace = (id: string) => invoke<string | null>("get_turn_trace", { id });

export const deleteChatConversation = (projectId: string, sessionId: string) =>
  invoke<void>("delete_chat_conversation", { projectId, sessionId });

export const renameChatConversation = (projectId: string, sessionId: string, title: string) =>
  invoke<void>("rename_chat_conversation", { projectId, sessionId, title });

/** «Bifurcar desde aquí»: a new repository conversation, `newSessionId`, holding the turns of
 *  `sessionId` filed up to `through` (an answer's `created_at`). Returns how many were copied. */
export const branchChatConversation = (projectId: string, sessionId: string, newSessionId: string, through: string, title: string) =>
  invoke<number>("branch_chat_conversation", { projectId, sessionId, newSessionId, through, title });

/** «Editar y reenviar»: deletes the turn whose row is `rowId` (an answer's `ChatMessage.rowId`) and
 *  every turn after it, and drops the engine session the rest resume. Files those turns changed are
 *  not reverted. Resolves with how many turns were removed; refused (busy marker) while a turn runs. */
export const truncateChatFrom = (projectId: string, sessionId: string, rowId: string) =>
  invoke<number>("truncate_chat_from", { projectId, sessionId, rowId });

/** The panel's `/clear`, written down: the next question in this conversation starts a fresh engine
 *  session — whichever window or phone asks it, after a restart too, and in the chat workspace if
 *  the conversation moves there. */
export const resetChatContext = (projectId: string, sessionId: string) =>
  invoke<void>("reset_chat_context", { projectId, sessionId });

/** Where a conversation's `/clear`s fall: the turns (by position) whose question started over, and
 *  whether one is still waiting for its question. */
export interface ChatContextResets {
  turns: number[];
  pending: boolean;
}

export const chatContextResets = (projectId: string, sessionId: string) =>
  invoke<ChatContextResets>("chat_context_resets", { projectId, sessionId });

/** One project's job history, newest first.
 *
 * `limit`/`offset` page it. Omitting them returns the whole table, which is what this did before
 * paging existed — every PR review and analysis the project has ever run, each carrying its full
 * result text, in one IPC response. Callers that render a list should page; the store's
 * "load more" path is what keeps the older entries reachable. */
export const listJobHistory = (
  projectId: string,
  limit?: number,
  offset?: number,
  withResult?: boolean,
) => invoke<JobHistoryEntry[]>("list_job_history", { projectId, limit, offset, withResult });

/** One run's output text, by Activity row id, from whichever of the two tables holds it.
 *
 * The counterpart to `listJobHistory(..., withResult: false)`: a page that travels without its
 * result text is a page of rows the Activity list can draw and a body it can fetch when one is
 * opened. Same shape, and for the same reason, as `getTurnTrace` for conversation traces. */
export const getJobResult = (id: string) => invoke<string | null>("get_job_result", { id });

export const renameJobHistoryEntry = (id: string, label: string) => invoke<void>("rename_job_history_entry", { id, label });

export const deleteJobHistoryEntry = (id: string) => invoke<void>("delete_job_history_entry", { id });

// ---------- workspace activity (reviews of PRs with no repository here) ----------

/** Everything reviewed from a link in this workspace, newest first. Repository-agnostic by
 * design: these runs have no project, so they follow the workspace instead.
 *
 * Paged the same way as `listJobHistory`, and for the same reason. */
export const listWorkspaceActivity = (
  workspaceId: string,
  limit?: number,
  offset?: number,
  withResult?: boolean,
) => invoke<WorkspaceActivityEntry[]>("list_workspace_activity", { workspaceId, limit, offset, withResult });

export const renameWorkspaceActivityEntry = (id: string, label: string) =>
  invoke<void>("rename_workspace_activity_entry", { id, label });

export const deleteWorkspaceActivityEntry = (id: string) =>
  invoke<void>("delete_workspace_activity_entry", { id });

// ---------- debugger (Node / JavaScript) ----------

export interface StackFrame {
  id: string;
  name: string;
  /** Absolute path, or the raw script url for runtime internals. */
  file: string;
  /** 1-based. */
  line: number;
  scope_id: string | null;
  /** A frame of the async stack — the caller across an `await`. Openable, not evaluable. */
  is_async?: boolean;
}

export interface DebugVariable {
  name: string;
  value: string;
  /** Present when the value can be expanded. */
  object_id: string | null;
}

/** One breakpoint as a backend takes it: a line, optionally only when `condition` holds, or a
 * logpoint that prints `logMessage` (`{expression}` interpolated) instead of stopping. */
export interface BreakpointSpec {
  line: number;
  condition?: string;
  logMessage?: string;
}

/** A kind of exception a session can stop on — Node's two, or whatever an adapter offers. */
export interface ExceptionFilter {
  filter: string;
  label: string;
  /** On unless the user said otherwise. */
  default: boolean;
}

/** A session running without the panel having started it — the webview reloaded. */
export interface DebugSessionInfo {
  backend: "node" | "adapter";
  paused: { reason: string; frames: StackFrame[]; description: string | null } | null;
  exceptionFilters: ExceptionFilter[];
}

/** Launches `program` under Node with the inspector attached. `breakpoints` maps absolute file
 * paths to their breakpoints and is applied, with the exception filters, before the first
 * statement runs. */
export const debugStart = (
  cwd: string,
  program: string,
  args: string[],
  breakpoints: Record<string, BreakpointSpec[]>,
  exceptionFilters: string[],
  nodeBinary?: string,
) =>
  invoke<void>("debug_start", {
    cwd,
    program,
    args,
    breakpoints,
    exceptionFilters,
    nodeBinary: nodeBinary ?? null,
  });

/** Starts a session through a DAP adapter — every language other than Node. `launchConfig` is
 * that adapter's own launch object. `exceptionFilters` is `null` when the user never chose for
 * this adapter, which takes its defaults. Resolves with the filters the adapter offers. */
export const debugStartAdapter = (
  cwd: string,
  command: string,
  args: string[],
  launchConfig: Record<string, unknown>,
  breakpoints: Record<string, BreakpointSpec[]>,
  exceptionFilters: string[] | null,
) =>
  invoke<ExceptionFilter[]>("debug_start_adapter", {
    cwd,
    command,
    args,
    launchConfig,
    breakpoints,
    exceptionFilters,
  });

/** Attaches the Node debugger to a process that announced its inspector at `wsUrl` — a service run
 * in debug mode. Resolves `false` when that inspector is a launcher's (`pnpm`, a watcher), not the
 * program's, which announces its own next. */
export const debugAttach = (
  wsUrl: string,
  cwd: string,
  breakpoints: Record<string, BreakpointSpec[]>,
  exceptionFilters: string[],
) => invoke<string | null>("debug_attach", { wsUrl, cwd, breakpoints, exceptionFilters });
/** The script a Node inspector belongs to; `""` for a launcher's (`pnpm`, a CLI), `null` when it
 *  does not answer. */
export const debugInspectorTarget = (wsUrl: string) => invoke<string | null>("debug_inspector_target", { wsUrl });

export const debugStop = () => invoke<void>("debug_stop");
export const debugContinue = () => invoke<void>("debug_continue");
export const debugPause = () => invoke<void>("debug_pause");
export const debugStep = (kind: "over" | "into" | "out") => invoke<void>("debug_step", { kind });
export const debugSetBreakpoints = (breakpoints: Record<string, BreakpointSpec[]>) =>
  invoke<void>("debug_set_breakpoints", { breakpoints });
export const debugSetExceptionFilters = (filters: string[]) =>
  invoke<void>("debug_set_exception_filters", { filters });
export const debugProperties = (objectId: string) =>
  invoke<DebugVariable[]>("debug_properties", { objectId });
/** Every scope of a paused frame — any frame, not only the top one — as expandable rows. */
export const debugScopes = (frameId: string) => invoke<DebugVariable[]>("debug_scopes", { frameId });
/** `context`: `repl` for the console, `watch` for the watch list (never stops or prints), `hover` for
 *  the editor's hover (as `watch`, and refused outright when it would have side effects). */
export const debugEvaluate = (frameId: string, expression: string, context?: "repl" | "watch" | "hover") =>
  invoke<DebugVariable>("debug_evaluate", { frameId, expression, context: context ?? null });
export const debugIsRunning = () => invoke<boolean>("debug_is_running");
export const debugSession = () => invoke<DebugSessionInfo | null>("debug_session");
/** Which Python runs debugpy and which runs the program: the project's venv when it has one. */
export const debugPython = (cwd: string) =>
  invoke<{ adapter: string; interpreter: string }>("debug_python", { cwd });

// ---------------------------------------------------------------------------
// Language servers
// ---------------------------------------------------------------------------
//
// Two calls carry every feature — see `lsp_cmd.rs`. The backend is transport: the meaning of a
// `method` and its `params` lives in `lib/lsp/protocol.ts`, next to the Monaco types they become.

/** Launches a server and resolves with its `capabilities`. `sessionId` is `{projectId}:{serverId}`. */
export const lspStart = (
  sessionId: string,
  root: string,
  command: string,
  args: string[],
  initializationOptions: unknown,
  settings: unknown,
) => invoke<Record<string, unknown> | null>("lsp_start", { sessionId, root, command, args, initializationOptions, settings });

/** Every server this project started. */
export const lspStopProject = (projectId: string) => invoke<void>("lsp_stop_project", { projectId });

export const lspRequest = <T>(sessionId: string, method: string, params: unknown) =>
  invoke<T>("lsp_request", { sessionId, method, params });

export const lspNotify = (sessionId: string, method: string, params: unknown) =>
  invoke<void>("lsp_notify", { sessionId, method, params });

/** The editor's answer to a request the server made of it — `workspace/applyEdit`. */
export const lspRespond = (sessionId: string, id: unknown, result: unknown) =>
  invoke<void>("lsp_respond", { sessionId, id, result });

/** A running server's `capabilities`, or `null` when nothing runs under that id — for a window that
 *  joins a server rather than starting one (`lib/lsp/client`'s `startForProject`). */
export const lspCapabilities = (sessionId: string) =>
  invoke<Record<string, unknown> | null>("lsp_capabilities", { sessionId });

/** The version string a server printed, or a rejection naming what was missing. */
export const lspProbe = (command: string, args: string[]) =>
  invoke<string>("lsp_probe", { command, args });

// ---------- filesystem watcher ----------

export const startWatching = (repoPath: string) => invoke<void>("start_watching", { repoPath });

export const stopWatching = (repoPath: string) => invoke<void>("stop_watching", { repoPath });

// ---------- pull requests addressed by link (no local clone) ----------

/** The PR behind a link, re-read from its host. */
export const prLinkPullRequest = (url: string) =>
  invoke<PullRequestSummary>("pr_link_pull_request", { url });

/** The PR's existing comment threads, addressed by link. */
export const prLinkCommentThreads = (url: string) =>
  invoke<PrCommentThread[]>("pr_link_comment_threads", { url });

/** Replies to and closes one comment thread of the PR behind a link — see
 * {@link resolvePrCommentThread}, which this mirrors for a review with no clone. */
export const prLinkResolveCommentThread = (url: string, threadId: number, body: string | null, wontFix: boolean) =>
  invoke<ThreadCloseOutcome>("pr_link_resolve_comment_thread", { url, threadId, body, wontFix });

/** What the signed-in user has already decided on the PR behind a link. */
export const prLinkDecision = (url: string) => invoke<PrDecision>("pr_link_decision", { url });

/** Approve / request changes / close the PR behind a link. Returns it as the host now reports it,
 * plus the workspace Activity row the decision was filed under. */
export const actOnPrLink = (url: string, workspaceId: string, action: PrAction, body?: string) =>
  invoke<PrLinkActionOutcome>("act_on_pr_link", { url, workspaceId, action, body });

/** The account an approval of this PR would be cast as — named by the approval's confirmation
 * before anything is sent. `null` when the host cannot say (a Bitbucket access token is no person). */
export const prApprovalAccount = (target: { projectId?: string; url?: string }) =>
  invoke<string | null>("pr_approval_account", { projectId: target.projectId ?? null, url: target.url ?? null });

/** What approving on the strength of a review left behind (see `approve_pr_from_review`). */
export interface PrApprovalOutcome {
  pr: PullRequestSummary;
  activity: JobHistoryEntry | WorkspaceActivityEntry;
  account: string | null;
  /** Whether the run's memory now records who approved — false for a review with no saved run. */
  recorded: boolean;
}

/** Approves the PR because the review `runId` passed its Quality Gate, recording in that run's
 * memory who approved (`account`, as the confirmation named it), when, and under which gate. The
 * backend re-checks the gate against the run's findings as they stand now and refuses otherwise. */
export const approvePrFromReview = (args: {
  projectId?: string;
  url?: string;
  workspaceId?: string;
  prId: number;
  runId: string | null;
  account: string | null;
}) =>
  invoke<PrApprovalOutcome>("approve_pr_from_review", {
    projectId: args.projectId ?? null,
    url: args.url ?? null,
    workspaceId: args.workspaceId ?? null,
    prId: args.prId,
    runId: args.runId,
    account: args.account,
  });

/** How a pull request can be merged from here — methods, switches, and what the host says about
 * merging it now. Asked when the merge step opens, never before. */
export const prMergeOptions = (projectId: string, prId: number) =>
  invoke<import("../../types/domain").MergeOptions>("pr_merge_options", { projectId, prId });

/** Merges (on Azure DevOps: completes) the pull request. A refusal the user can act on comes back
 * prefixed with {@link MERGE_BLOCKED_MARKER} — see `parseMergeRefusal`. */
export const mergePullRequest = (projectId: string, prId: number, choice: import("../../types/domain").MergeChoice) =>
  invoke<import("../../types/domain").PrMergeOutcome>("merge_pull_request", { projectId, prId, choice });

export const prLinkMergeOptions = (url: string) =>
  invoke<import("../../types/domain").MergeOptions>("pr_link_merge_options", { url });

export const mergePrLink = (url: string, workspaceId: string, choice: import("../../types/domain").MergeChoice) =>
  invoke<import("../../types/domain").PrLinkMergeOutcome>("merge_pr_link", { url, workspaceId, choice });

/** The checks on a pull request's head commit, from whichever host it lives on. */
export const prChecks = (projectId: string, prId: number) =>
  invoke<import("../../types/domain").PrChecks>("pr_checks", { projectId, prId });

export const prLinkChecks = (url: string) => invoke<import("../../types/domain").PrChecks>("pr_link_checks", { url });

/** Prefix of a merge the host refused for a reason the user can act on (`ado::MERGE_BLOCKED_MARKER`):
 * `MERGE_BLOCKED::{kind}::{the host's words}`. */
export const MERGE_BLOCKED_MARKER = "MERGE_BLOCKED::";

// ---------- user stories: reading the source ----------

/** The wikis of one Azure DevOps project — a project wiki, plus any code wikis published from a
 * repo. Authenticated with the PAT saved for `org`. */
export const adoListWikis = (org: string, project: string) =>
  invoke<AdoWiki[]>("ado_list_wikis", { org, project });

/** Every page of a wiki, flattened and depth-tagged, in the order the wiki lists them. */
export const adoListWikiPages = (org: string, project: string, wiki: string) =>
  invoke<AdoWikiPage[]>("ado_list_wiki_pages", { org, project, wiki });

/** The selected pages' Markdown, concatenated under their own paths — one round trip for the
 * whole selection rather than one per page. */
export const adoWikiPagesContent = (org: string, project: string, wiki: string, paths: string[]) =>
  invoke<string>("ado_wiki_pages_content", { org, project, wiki, paths });

// ---------- user stories: the board target ----------

/** The kinds of work item the target project offers. Read from the host in both cases: which types
 * exist depends on the Azure process ("User Story" on Agile, "Product Backlog Item" on Scrum) or on
 * the Jira issue-type scheme, and neither is knowable from here. */
export const boardListItemTypes = (provider: BoardProvider, org: string, project: string) =>
  invoke<BoardItemType[]>("board_list_item_types", { provider, org, project });

/** The Jira projects the saved account can see. Azure's equivalent is `adoListProjects`, which the
 * pull-request side already had. */
export const jiraListProjects = (site: string) =>
  invoke<{ key: string; name: string }[]>("jira_list_projects", { site });

export const setJiraToken = (site: string, token: string) =>
  invoke<void>("set_jira_token", { site, token });

export const deleteJiraToken = (site: string) => invoke<void>("delete_jira_token", { site });

/** Who a monday.com token belongs to. The connect step: monday has one API host for everyone, so
 * the token is the whole identity and the slug it resolves to is what everything else is keyed by. */
export const mondayWhoami = (token: string) =>
  invoke<{ slug: string; name: string }>("monday_whoami", { token });

export const mondayListBoards = (slug: string) =>
  invoke<{ id: string; name: string }[]>("monday_list_boards", { slug });

/** Which of a board's columns were matched to a story's parts. Shown in the target panel, because a
 * detection the user can't see is one they can't correct. */
export const mondayBoardSchema = (slug: string, boardId: string) =>
  invoke<MondayBoardSchema>("monday_board_schema", { slug, boardId });

export const setMondayToken = (slug: string, token: string) =>
  invoke<void>("set_monday_token", { slug, token });

export const deleteMondayToken = (slug: string) => invoke<void>("delete_monday_token", { slug });

/** Who a Linear API key belongs to — its organisation's url key and name. */
export const linearWhoami = (token: string) => invoke<{ key: string; name: string }>("linear_whoami", { token });
export const linearListTeams = (key: string) => invoke<{ id: string; key: string; name: string }[]>("linear_list_teams", { key });
export const setLinearToken = (key: string, token: string) => invoke<void>("set_linear_token", { key, token });
export const deleteLinearToken = (key: string) => invoke<void>("delete_linear_token", { key });

/** Every published story of a batch read back from its board; each one's state is kept on it. */
export const storyBatchBoardStates = (batchId: string) =>
  invoke<{ story_id: string; state: string; error: string | null }[]>("story_batch_board_states", { batchId });

/** A PDF, Word or other document on disk, as Markdown — a story source. */
export const storySourceDocument = (path: string) => invoke<{ name: string; markdown: string }>("story_source_document", { path });
/** A web page's main content (or a linked document), as Markdown — a story source. */
export const storySourceUrl = (url: string) => invoke<{ name: string; markdown: string }>("story_source_url", { url });

/** The project's area or iteration tree, flattened, with each node's path already in the form the
 * work item field takes. */
export const adoListClassificationNodes = (org: string, project: string, structure: "areas" | "iterations") =>
  invoke<AdoClassificationNode[]>("ado_list_classification_nodes", { org, project, structure });

// ---------- user stories: batches ----------

export const listStoryBatches = (workspaceId: string) =>
  invoke<StoryBatch[]>("list_story_batches", { workspaceId });

export const getStoryBatch = (id: string) =>
  invoke<StoryBatchDetail | null>("get_story_batch", { id });

/** Creates the batch with its source already captured; the stories arrive when the generation
 * runs. `sourceText` is copied, not referenced — the wiki it came from will move on. */
export const createStoryBatch = (
  workspaceId: string,
  projectId: string | null,
  title: string,
  sourceKind: StorySourceKind,
  sourceRef: string,
  sourceText: string,
  instructions: string,
) =>
  invoke<StoryBatch>("create_story_batch", {
    workspaceId,
    projectId,
    title,
    sourceKind,
    sourceRef,
    sourceText,
    instructions,
  });

export const renameStoryBatch = (id: string, title: string) =>
  invoke<void>("rename_story_batch", { id, title });

/** One Azure Boards target per batch — "publish the selected stories" has to be a single
 * decision, not one dropdown per card. */
export const setStoryBatchTarget = (
  id: string,
  boardProvider: BoardProvider,
  adoOrg: string,
  adoProject: string,
  workItemType: string,
  areaPath: string,
  iterationPath: string,
  tags: string,
) =>
  invoke<void>("set_story_batch_target", {
    id,
    boardProvider,
    adoOrg,
    adoProject,
    workItemType,
    areaPath,
    iterationPath,
    tags,
  });

/** The extra instructions the *next* generation runs with. The captured source is untouched, which
 * is what makes re-running a comparison rather than a fresh start. */
export const setStoryBatchInstructions = (id: string, instructions: string) =>
  invoke<void>("set_story_batch_instructions", { id, instructions });

/** The text the stories come from, corrected by hand. The next generation reads this. */
export const setStoryBatchSource = (id: string, sourceText: string) =>
  invoke<void>("set_story_batch_source", { id, sourceText });

/** How many stories each set of the workspace has and how far they got, for the list. */
export const countStoryDrafts = (workspaceId: string) =>
  invoke<StoryBatchCounts[]>("count_story_drafts", { workspaceId });

/** Copies a set with its source, settings and stories, none of them published. */
export const duplicateStoryBatch = (id: string, title: string) =>
  invoke<StoryBatch>("duplicate_story_batch", { id, title });

export type SpecKind = "batch" | "story" | "doc" | "review";

/** A copy of one set, story, document or review as it is now, for undoing what comes next. */
export const specSnapshot = (kind: SpecKind, id: string) => invoke<string>("spec_snapshot", { kind, id });

/** Puts back what `specSnapshot` copied. Only adds what is missing; a set generated again since also
 * goes back to its previous stories. */
export const specRestore = (snapshot: string) => invoke<void>("spec_restore", { snapshot });

/** The answers to the set's open questions. The whole list is written at once — it is a form, and
 * half-saved forms are how two answers end up contradicting each other. Answers whose question has
 * since disappeared are kept: the documentation was still missing that fact. */
export const setStoryBatchAnswers = (id: string, answers: QuestionAnswer[]) =>
  invoke<void>("set_story_batch_answers", { id, answers });

/** The repositories whose code this set's acceptance criteria are checked against. An empty list
 * clears them. Not the same as the set's source repository: a backlog derived from a product wiki is
 * routinely verified against the services that implement it — plural, because one capability is
 * normally split across several of them. */
export const setStoryBatchVerifyProjects = (id: string, projectIds: string[]) =>
  invoke<void>("set_story_batch_verify_projects", { id, projectIds });

/** Which of those repositories the `.feature` file is written into. `null` falls back to the first
 * of the set. */
export const setStoryBatchFeatureProject = (id: string, projectId: string | null) =>
  invoke<void>("set_story_batch_feature_project", { id, projectId });

export const deleteStoryBatch = (id: string) => invoke<void>("delete_story_batch", { id });

/** Derives the batch's stories from the documentation it already holds. Re-runnable: stories
 * already published survive it, fresh proposals are appended after them. */
export const generateStories = (
  batchId: string,
  runId: string,
  agent?: { provider: string; model: string },
  /** Unpublished stories to leave as they are; the rest are replaced. */
  keep: string[] = [],
) =>
  invoke<StoryBatchDetail>("generate_stories", {
    keep,
    batchId,
    runId,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
  });

/** Exactly what the last generation sent to the model, rebuilt from the snapshot taken when it ran.
 * Falls back to today's template for sets generated before that snapshot existed, and says so. */
export const storyBatchPrompt = (id: string) =>
  invoke<StoryBatchPrompt>("story_batch_prompt", { id });

// ---------- user stories: one story ----------

export const addStoryDraft = (batchId: string) => invoke<StoryDraft>("add_story_draft", { batchId });

/** Saves the user's edits. Never touches `work_item_id` — editing a published story changes the
 * draft here, not the work item on Azure. */
export const saveStoryDraft = (
  id: string,
  fields: {
    title: string;
    narrative: string;
    description: string;
    acceptanceCriteria: string[];
    priority: number;
    storyPoints: number;
    /** Hours, next to the points rather than instead of them — Azure keeps both. `0` publishes
     *  the story without an Original Estimate. */
    originalEstimate: number;
    tags: string;
    notes: string;
  },
) =>
  invoke<StoryDraft>("save_story_draft", {
    id,
    title: fields.title,
    narrative: fields.narrative,
    description: fields.description,
    acceptanceCriteria: fields.acceptanceCriteria,
    priority: fields.priority,
    storyPoints: fields.storyPoints,
    originalEstimate: fields.originalEstimate,
    tags: fields.tags,
    notes: fields.notes,
  });

export const deleteStoryDraft = (id: string) => invoke<void>("delete_story_draft", { id });

/** Checks the set's acceptance criteria against the code of the repository it points at, and
 * files a verdict per criterion with the evidence behind it. Read-only: the engine is pointed at
 * the working copy to look, never to change it. `storyIds` empty means every story that has
 * criteria. */
export const verifyStories = (
  batchId: string,
  runId: string,
  storyIds: string[],
  agent?: { provider: string; model: string },
) =>
  invoke<StoryBatchDetail>("verify_stories", {
    batchId,
    runId,
    storyIds,
    agentProvider: agent?.provider ?? null,
    agentModel: agent?.model ?? null,
  });

/** Writes the set's Gherkin into `<repo>/features/<name>.feature`, in the repository the criteria
 * are verified against. Returns the absolute path it landed on. */
export const writeStoryFeatureFile = (batchId: string, fileName: string, contents: string) =>
  invoke<string>("write_story_feature_file", { batchId, fileName, contents });

/** Creates one work item per selected story. Already-published stories are skipped, and every
 * story is attempted even when an earlier one fails. */
export const publishStories = (batchId: string, storyIds: string[]) =>
  invoke<StoryPublishOutcome>("publish_stories", { batchId, storyIds });

/** An item already on the board. `id` 0 is an earlier story of the same selection instead. */
export interface ExistingBoardItem {
  id: number;
  key: string;
  title: string;
  state: string;
  url: string;
}

export interface StoryDuplicate {
  story_id: string;
  story_title: string;
  matches: ExistingBoardItem[];
}

/** The selected stories that look like items already on the board, read before a publish. */
export const findStoryDuplicates = (batchId: string, storyIds: string[]) =>
  invoke<StoryDuplicate[]>("find_story_duplicates", { batchId, storyIds });

/** One field "update on the board" would change on a published story's item. `content` is the
 * narrative, description and criteria together, too long to quote — its `before`/`after` are empty. */
export interface BoardFieldChange {
  field: "title" | "content" | "estimate";
  before: string;
  after: string;
}

/** What updating a published story's item would change, against the item as the board holds it
 * now. Empty when the board already says the same. */
export const previewStoryBoardUpdate = (storyId: string) =>
  invoke<BoardFieldChange[]>("preview_story_board_update", { storyId });

/** Writes a published story's current draft over its item — Azure Boards, Jira or monday. */
export const updateStoryOnBoard = (storyId: string) => invoke<void>("update_story_on_board", { storyId });

// ---------- reviewing a work item that is already on the board ----------

/** Resolves whatever was pasted — an Azure link or id, a Jira link or `PROJ-123` — into the host,
 * the project and the identifier it names, along with which board can act on it. */
export const boardParseItemRef = (input: string) =>
  invoke<WorkItemRef>("board_parse_item_ref", { input });

/** One work item and the children it already has. Both identifiers travel because the two boards
 * address an item differently: Azure by number, Jira by key. */
export const boardGetWorkItem = (provider: BoardProvider, org: string, id: number, key?: string) =>
  invoke<BoardWorkItem>("board_get_work_item", { provider, org, id, key });

/**
 * Runs one stage of the review against a repository.
 *
 * `storyText` is assembled here rather than in Rust: Azure's HTML becomes text in the frontend, and
 * sending anything else would judge a story the user never saw.
 */
export const reviewWorkItem = (input: {
  workspaceId: string;
  /** Zero or more. Each is read by its own engine run and the answers are merged in Rust; none
   *  judges the story on its text alone. */
  projectIds: string[];
  stage: WorkItemReviewStage;
  kind: WorkItemKind;
  storyText: string;
  /** Whether the workspace's review contexts travel with the story. */
  useContext: boolean;
  runId: string;
  agent?: { provider: string; model: string };
}) =>
  invoke<WorkItemReviewResult>("review_work_item", {
    workspaceId: input.workspaceId,
    projectIds: input.projectIds,
    stage: input.stage,
    kind: input.kind,
    storyText: input.storyText,
    useContext: input.useContext,
    runId: input.runId,
    agentProvider: input.agent?.provider,
    agentModel: input.agent?.model,
  });

/**
 * Writes reviewed text back onto the work item it came from.
 *
 * Every field is optional and omitting one leaves it alone — which is not the same as sending an
 * empty string, that being a real edit ("the user emptied this").
 */
export const boardUpdateWorkItem = (input: {
  provider: BoardProvider;
  org: string;
  /** The container the item lives in, as the host addresses it. Only monday needs it — a column
   *  write there is addressed by board *and* item — but it travels for all three. */
  project?: string;
  id: number;
  key?: string;
  title?: string;
  description?: string;
  reproSteps?: string;
  acceptanceCriteria?: string[];
  /** The estimate, in the unit the item's own process names it. `0` clears it; omitting the field
   *  leaves it alone. Send `effortField` with it — the item's own `effort_field` — so the value
   *  lands in the field the board already shows rather than in a second one nobody looks at. */
  effort?: number;
  effortField?: string;
  /** Whether `description`/`reproSteps` are already HTML. The review screen edits them as Markdown
   *  and renders them here, where the parser is; without this the backend escapes the marks and the
   *  board shows a paragraph starting with two hash characters. */
  proseIsHtml?: boolean;
}) => invoke<BoardItemRef>("board_update_work_item", input);

/** Creates the accepted tasks as children of the story, in order, stopping at the first failure.
 * `error` set means only the tasks in `created` exist: the ones after them were not created. */
export const boardCreateChildTasks = (input: {
  provider: BoardProvider;
  org: string;
  project: string;
  parentId: number;
  parentKey?: string;
  workItemType: string;
  /** `kind` picks the fields that say what kind of work it is (Azure's Activity, and the team's
   *  own "task type" field where the project has one). The planning numbers are whatever the user
   *  left on the card; `0` publishes without that field. */
  tasks: {
    title: string;
    detail: string;
    kind: "dev" | "qa";
    priority: number;
    estimateHours: number;
  }[];
}) => invoke<{ created: BoardItemRef[]; error: string | null }>("board_create_child_tasks", input);

// ---------- technical documentation ----------

export const listDocPages = (workspaceId: string) => invoke<DocPage[]>("list_doc_pages", { workspaceId });

export const createDocPage = (input: {
  workspaceId: string;
  /** The repository being documented; omit for a workspace-scope document. */
  projectId?: string;
  scope: DocScope;
  title: string;
}) => invoke<DocPage>("create_doc_page", input);

/**
 * Brings a page that already exists in the wiki into the app as a document.
 *
 * It lands with its target pointing back at where it came from, so the round trip works: read it,
 * edit it (or have the model rewrite it), publish it back over the same path. Nothing is written
 * to Azure here.
 */
export const importWikiPage = (input: {
  workspaceId: string;
  /** The repository the page is about; omit for a workspace-scope document. */
  projectId?: string;
  scope: DocScope;
  org: string;
  project: string;
  wikiId: string;
  wikiName: string;
  /** Wiki-absolute, starting with «/» — the exact path, as the wiki spells it. */
  path: string;
  /** Overrides the title taken from the last path segment. */
  title?: string;
}) => invoke<DocPage>("import_wiki_page", input);

/** One wiki page as Azure holds it right now — its Markdown and, when the host will give it up,
 *  who wrote it and when it last changed. */
export const adoWikiPageDetail = (org: string, project: string, wiki: string, path: string) =>
  invoke<AdoWikiPageDetail>("ado_wiki_page_detail", { org, project, wiki, path });

export const setDocPageContent = (id: string, content: string) =>
  invoke<void>("set_doc_page_content", { id, content });

export const setDocPageTitle = (id: string, title: string) => invoke<void>("set_doc_page_title", { id, title });

export const setDocPageTarget = (input: {
  id: string;
  org: string;
  project: string;
  wikiId: string;
  wikiName: string;
  pagePath: string;
  /** The version of the page the person chose to replace, so publishing over it asks nothing more. */
  seenEtag?: string;
}) => invoke<DocPage>("set_doc_page_target", input);

export const deleteDocPage = (id: string) => invoke<void>("delete_doc_page", { id });

/** Prefix of the error a wiki publish fails with when the page is not the version the document was
 * read from. A wire constant — it must match `boards::azure::WIKI_CONFLICT_MARKER`. */
export const WIKI_CONFLICT_MARKER = "WIKI_CONFLICT::";

/** Publishes a stored document to its configured wiki and records that it landed.
 *
 * Only over the version the document was read from (or last published); a page changed since
 * fails with `WIKI_CONFLICT_MARKER`. `overwrite` is the user's explicit answer to that. */
export const publishDocPage = (id: string, overwrite = false) =>
  invoke<AdoWikiPageRef>("publish_doc_page", { id, overwrite });

/** Replaces a document's body with the page as the wiki holds it now — the "reload" answer to a
 * publish conflict. */
export const reloadDocPageFromWiki = (id: string) => invoke<DocPage>("reload_doc_page_from_wiki", { id });

/** One document, re-read by id. `null` once it has been deleted. */
export const getDocPage = (id: string) => invoke<DocPage | null>("get_doc_page", { id });

/**
 * Generates a document's content by reading the code.
 *
 * For `workspace` scope this runs once per repository and then a synthesis pass — no single engine
 * run can see two checkouts, so the architecture document is written from the grounded ones.
 */
export const generateDocPage = (input: {
  workspaceId: string;
  docId: string;
  scope: DocScope;
  projectIds: string[];
  instructions: string;
  useContext: boolean;
  runId: string;
  agent?: { provider: string; model: string };
}) =>
  invoke<DocResult>("generate_doc_page", {
    workspaceId: input.workspaceId,
    docId: input.docId,
    scope: input.scope,
    projectIds: input.projectIds,
    instructions: input.instructions,
    useContext: input.useContext,
    runId: input.runId,
    agentProvider: input.agent?.provider,
    agentModel: input.agent?.model,
  });

/** The workspace's saved review sessions, newest first. */
export const listWorkItemReviews = (workspaceId: string) =>
  invoke<WorkItemReviewRow[]>("list_work_item_reviews", { workspaceId });

/** Saves a session under its own id, overwriting the previous save of that same session. */
export const saveWorkItemReview = (input: {
  id: string;
  workspaceId: string;
  org: string;
  workItemId: number;
  workItemType: string;
  workItemUrl: string;
  title: string;
  payload: string;
  engine: string;
  model: string;
  version: string;
}) => invoke<void>("save_work_item_review", input);

export const deleteWorkItemReview = (id: string) => invoke<void>("delete_work_item_review", { id });

// ---------------------------------------------------------------------------
// Remote control — driving this install from a phone on the same network
// ---------------------------------------------------------------------------
//
// Administering the server is deliberately desktop-only: none of these commands appear in the
// allowlist a paired device can reach (`src-tauri/src/remotectl/dispatch.rs`), so a phone cannot
// open a pairing window, move the port, or revoke the device sitting next to it.

/** Everything the settings panel draws, in one read. */
/** The answer to a question `cf ask` is waiting on: `yes` is what `cf` exits 0 on; `text` is printed. */
/** `always`: "allow in this terminal", read only where the question offered it. */
export const agentCliAnswer = (id: string, yes: boolean, text: string, always = false) =>
  invoke<void>("agentcli_answer", { id, yes, text, always });

/** The secrets typed for a question that asked for them, one per field. `keep`: `once`, `chat` or `vault`. */
export const agentCliSecretAnswer = (id: string, values: string[], keep: string) => invoke<void>("agentcli_secret_answer", { id, values, keep });

/** Keeps a pasted secret in memory for a chat (empty id: one not created yet), out of its message. */
export const agentCliSecretHold = (conversationId: string, name: string, value: string) =>
  invoke<void>("agentcli_secret_hold", { conversationId, name, value });

/** The names of the secrets a chat holds — never the values. */
export const agentCliSecretNames = (conversationId: string) => invoke<string[]>("agentcli_secret_names", { conversationId });

export const agentCliSecretForget = (conversationId: string, name: string) => invoke<void>("agentcli_secret_forget", { conversationId, name });

/** What the window has in focus, so `cf status` can answer. Pushed on change — see `agentCliStore`. */
export const agentCliFocus = (workspace: string, project: string, task: string) =>
  invoke<void>("agentcli_focus", { workspace, project, task });

export const remotectlStatus = () => invoke<RemoteStatus>("remotectl_status");

/** Turns the server on or off and records the choice for the next launch. Rejects with the bind
 *  error — a port already in use is the common one — so the toggle can report it. */
export const remotectlSetEnabled = (enabled: boolean) =>
  invoke<RemoteStatus>("remotectl_set_enabled", { enabled });

/** Rebinds immediately when the server is already up. */
export const remotectlSetPort = (port: number) => invoke<RemoteStatus>("remotectl_set_port", { port });

/** Opens a pairing window and returns the six digits to show. Rejects when the server is off,
 *  because a code for a door that is shut can only ever fail on the phone. */
export const remotectlStartPairing = () => invoke<string>("remotectl_start_pairing");

export const remotectlCancelPairing = () => invoke<void>("remotectl_cancel_pairing");

export const remotectlListDevices = () => invoke<RemoteDevice[]>("remotectl_list_devices");

/**
 * The shells paired devices have running on this machine right now.
 *
 * Live processes and nothing more — there is no stored row behind them, so this is empty after a
 * restart. Read on the same poll as the device list, because it answers the same question about the
 * same machine and a shell somebody left running is the more urgent half of it.
 */
export const remotectlListTerminals = () => invoke<RemoteTerminal[]>("remotectl_list_terminals");

/** Revokes one device and returns the list as it now stands, so the panel never re-reads. */
export const remotectlRevokeDevice = (id: string) =>
  invoke<RemoteDevice[]>("remotectl_revoke_device", { id });

/** The "I lost my phone" button. */
export const remotectlRevokeAll = () => invoke<RemoteDevice[]>("remotectl_revoke_all");

/** Grants or withdraws shell access for every paired device at once. Takes effect on the next
 *  request in both directions — nothing is cached and no session is torn down. */
export const remotectlSetAllowTerminal = (allowed: boolean) =>
  invoke<RemoteStatus>("remotectl_set_allow_terminal", { allowed });

/** Turns HTTPS on or off, restarting a running server on the same port. Paired devices keep their
 *  tokens; what changes for them is the address's scheme. */
export const remotectlSetTls = (enabled: boolean) => invoke<RemoteStatus>("remotectl_set_tls", { enabled });

/** Hands the notification centre, rendered, to the server for paired phones to read. Main window
 *  only — the backend ignores anybody else. Fire-and-forget, like `notifyStateChange`. */
export const remotectlPublishNotifications = (items: RemoteNotice[]) =>
  void invoke<void>("remotectl_publish_notifications", { items }).catch(() => undefined);

/** Removes one already-revoked device from the list for good. Cannot touch a live device — the
 *  backend's SQL is what guarantees that, so cutting off and forgetting stay two separate acts. */
export const remotectlForgetDevice = (id: string) =>
  invoke<RemoteDevice[]>("remotectl_forget_device", { id });

/** Clears every revoked row at once. */
export const remotectlForgetAllRevoked = () =>
  invoke<RemoteDevice[]>("remotectl_forget_all_revoked");

/**
 * Narrows one device to looking, or gives it back everything the allowlist offers. Takes effect on
 * the device's next request, closes the shells it had open when narrowed, and tells the phone.
 */
export const remotectlSetDeviceAccess = (id: string, readOnly: boolean) =>
  invoke<RemoteDevice[]>("remotectl_set_device_access", { id, readOnly });

/** What paired devices did on this machine, newest first — kept across restarts. */
export const remotectlListActivity = (limit = 100) =>
  invoke<RemoteActivity[]>("remotectl_list_activity", { limit });

export const remotectlClearActivity = () => invoke<void>("remotectl_clear_activity");

/**
 * Tells every connected phone that this window just changed something they hold a copy of.
 *
 * The outbound half of `state:invalidate`, and the direction that did not exist: a phone's actions
 * reached the desktop through `remotectl/server.rs`, and the desktop's reached nothing at all. A
 * gate approved here, a chat turn sent here, a finding dismissed here — none of them move a byte on
 * disk, so no watcher fires and every phone watching that chain sat on an answered gate.
 *
 * Fire-and-forget on purpose. Nothing the caller does depends on a phone hearing it, and awaiting
 * would put a round trip in front of the store write the user is waiting for. Errors are swallowed
 * for the same reason — the only one reachable is an unknown domain, which is a programming mistake
 * this file's own callers cannot make.
 *
 * `conversationId` is for `chat`, where a project holds dozens and "chat is stale" is not enough to
 * say whether the transcript on screen is the one that moved.
 */
export const notifyStateChange = (
  domain: "repo" | "chains" | "tasks" | "reviews" | "chat" | "workspaces",
  projectId?: string | null,
  conversationId?: string | null,
) =>
  void invoke<void>("notify_state_change", {
    domain,
    projectId: projectId ?? null,
    conversationId: conversationId ?? null,
  }).catch(() => undefined);

/** One connection between two repositories, read from their code. `via` is what carries it. */
export interface SystemLink {
  from: string;
  to: string;
  channel: "http" | "queue" | "timer";
  via: string;
  confidence: "verified" | "inferred" | "unresolved";
  from_at: string;
  to_at: string;
}

export interface SystemMap {
  cards: { name: string; path: string; role: string; role_reason: string }[];
  links: SystemLink[];
  unresolved: { from: string; via: string; at: string }[];
  shared: { kind: string; repos: string[] }[];
}

/** How the repositories connect, without a model: verified, inferred, or left unresolved. */
export const architectureScanSystem = (paths: string[]) => invoke<SystemMap>("architecture_scan_system", { paths });

/** A Mermaid sequence of what happens from one repository outward, or `null` when it calls nothing placed. */
export const architectureSequenceFrom = (paths: string[], start: string) =>
  invoke<string | null>("architecture_sequence_from", { paths, start });

// ── «Herramientas»: what the webview has no primitive for (`commands/toolbox_cmd.rs`) ──────────
export const toolboxBcryptHash = (password: string, cost: number) => invoke<string>("toolbox_bcrypt_hash", { password, cost });
export const toolboxBcryptVerify = (password: string, hash: string) => invoke<boolean>("toolbox_bcrypt_verify", { password, hash });
export const toolboxJsonSchemaValidate = (schema: string, document: string) =>
  invoke<{ path: string; message: string }[]>("toolbox_json_schema_validate", { schema, document });
export const toolboxJsonDiff = (left: string, right: string) =>
  invoke<{ path: string; op: "added" | "removed" | "changed"; from?: unknown; to?: unknown }[]>("toolbox_json_diff", { left, right });
/** `image` is the file's bytes in Base64. */
export const toolboxQrRead = (image: string) => invoke<string[]>("toolbox_qr_read", { image });

/** The workspaces rows are shared with, their home included — see `db::scope_shares`. */
export const scopeSharesOf = (rowIds: string[]) => invoke<string[]>("scope_list_shares", { rowIds });
