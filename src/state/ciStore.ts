import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import * as api from "../lib/tauri/commands";
import { notify } from "./notificationStore";
import { usePreferencesStore } from "./preferencesStore";
import { useUiStore, viewShown } from "./uiStore";
import { useWorkspaceStore } from "./workspaceStore";
import type {
  ArtifactDownloadEvent,
  JobLog,
  PipelineArtifact,
  PipelineJob,
  PipelineRun,
  PipelineRunDetail,
  StartPipelineRequest,
} from "../types/domain";
import type { DeclaredStages } from "../lib/pipelineGraph";
import { saving } from "./powerSaveStore";

/**
 * The Pipelines tab's state: runs, their jobs, their logs, and the polling that keeps the live
 * ones live.
 *
 * Two things about this store are worth reading before changing it.
 *
 * **Everything is keyed by more than an id.** A run number repeats across repositories exactly the
 * way a pull request's `#42` does — `prStore` documents that bug at length after a `#42` in one
 * repository lit up the `#42` in another — and with three providers in play it is worse: a GitLab
 * pipeline id and an Azure build id are both small integers from the same range. So every map in
 * here is keyed by [`runKey`], which carries the project and the provider as well.
 *
 * **The polling is the only one of its kind in this app.** Pull requests are not polled at all;
 * they are fetched when you unfold the section and when you press refresh. A CI screen cannot work
 * that way — the whole point is watching something finish — so this is the first thing in CodeFlow
 * that repeatedly hits a third-party API on a timer. It is therefore also the first that can
 * plausibly exhaust a rate limit, which is why the cadence drops when nothing is running, stops
 * entirely when the window isn't visible, and backs off geometrically per project after a failure.
 */

/** `${projectId}:${provider}:${runId}` — see the note above about `#42`. */
export function runKey(projectId: string, run: Pick<PipelineRun, "provider" | "id">): string {
  return `${projectId}:${run.provider}:${run.id}`;
}

/** The same, for a job inside a run. */
function jobKey(projectId: string, job: Pick<PipelineJob, "provider" | "run_id" | "id">): string {
  return `${projectId}:${job.provider}:${job.run_id}:${job.id}`;
}

/** The same, for an artifact of a run — what a download is filed under. */
export function artifactKey(
  projectId: string,
  run: Pick<PipelineRun, "provider" | "id">,
  artifactId: string,
): string {
  return `${runKey(projectId, run)}:${artifactId}`;
}

/** How the run's structure was worked out, so the panel can say. See `pipelineGraph.ts`. */
export type GraphMode = "graph" | "waterfall";

/** One artifact download, from the moment it is asked for until it lands, fails or is stopped. */
export interface ArtifactDownload {
  /** The id the backend's `ci:artifact` progress events carry. */
  transferId: string;
  done: number;
  /** `null` when the host doesn't say how big it is — the bar is then indeterminate. */
  total: number | null;
  state: "running" | "done" | "failed" | "cancelled";
  error?: string;
  /** Where the user chose to save it. */
  path: string;
  /** The user pressed stop. The backend's error for it is "download cancelled"; this is what lets
   *  the row say "stopped" rather than print that as a failure. */
  stopping?: boolean;
}

interface Selection {
  projectId: string;
  runId: string;
  provider: PipelineRun["provider"];
  /** `null` while the detail is still loading and no job has been chosen yet. */
  jobId: string | null;
}

interface CiState {
  /** Newest first, as the host returned them. */
  runsByProject: Record<string, PipelineRun[]>;
  /** Which project's list is in flight — one at a time, since only one repository is on screen. */
  loadingProjectId: string | null;
  /** `""` means "no error", the same convention `prStore.loadErrorByProject` uses. */
  errorByProject: Record<string, string>;
  /** Whether a project has ever been loaded, so an empty list can be told from an unopened one. */
  fetchedProjects: Record<string, boolean>;

  detailByRun: Record<string, PipelineRunDetail>;
  detailBusy: Record<string, boolean>;
  detailError: Record<string, string>;

  logByJob: Record<string, JobLog>;
  logBusy: Record<string, boolean>;
  logError: Record<string, string>;

  /** The `needs:` of a GitHub run's workflow, once read off disk. `null` means "tried and
   *  couldn't" — a distinct state from "not tried", which is the key being absent. */
  needsByRun: Record<string, Map<string, string[]> | null>;
  /**
   * The `dependsOn:` and declared job names of an Azure run's pipeline file, once read off disk.
   * Same "`null` means tried and couldn't" contract as {@link needsByRun}.
   *
   * Deliberately a second field rather than a shared one: that map is keyed by *job display name*
   * and feeds the job graph, this one is keyed by *stage ref name* and feeds the stage board. One
   * handed to the wrong consumer would match nothing — or, worse, match something.
   */
  stagesByRun: Record<string, DeclaredStages | null>;

  selection: Selection | null;
  /** Per project, not global. A branch name only means anything inside one repository, and a
   *  filter carried across would fetch `release/1.18` from a repo that has never had it —
   *  while the chips, which read the *active* project, showed "all branches". */
  branchFilterByProject: Record<string, string | null>;
  /**
   * Every branch this project has been *seen* running something on, accumulated across loads.
   *
   * Accumulated rather than derived from `runsByProject` on the spot, and the difference only
   * shows once you use it: the branch filter is applied by the host, so narrowing to `release/1.4`
   * refetches and the list then contains nothing but `release/1.4` runs. Derived, the picker would
   * lose every other branch the moment you picked one — the classic dropdown that eats its own
   * options. This set only grows, so the way back is always on the menu.
   */
  branchesSeenByProject: Record<string, string[]>;
  statusFilter: PipelineRun["status"] | null;
  /** Workflow / event / who-ran-it, per project and applied here — like the status filter, no host
   *  offers all three as a query. `""` is "any". */
  runFiltersByProject: Record<string, RunFilters>;
  /** How many runs a project's list holds: {@link PAGE} until «Cargar más» asks for another page. */
  limitByProject: Record<string, number>;
  graphMode: GraphMode;

  /** Runs the failure analysis has been asked about: the AI run id it was given, so the panel can
   *  subscribe, plus the answer once there is one. Keyed by job, because a run can fail in more
   *  than one job and each is its own question. */
  analysisByJob: Record<string, { aiRunId: string; startedAt: number; text?: string; error?: string }>;

  /** A run's artifacts, keyed by [`runKey`]. Fetched when the list is opened, never polled. */
  artifactsByRun: Record<string, PipelineArtifact[]>;
  artifactsBusy: Record<string, boolean>;
  artifactsError: Record<string, string>;
  /** Downloads, keyed by [`artifactKey`]. Kept after they end, so reopening the list shows how
   *  the last one went. */
  downloads: Record<string, ArtifactDownload>;

  load: (projectId: string, options?: { quiet?: boolean }) => Promise<void>;
  /**
   * Opens a run. `refresh` re-reads its detail even when the cached copy says it has finished —
   * which is what a gate that was just answered, or a run that was just re-run under the same id,
   * needs: the cache is exactly what the action has made stale.
   */
  selectRun: (
    projectId: string,
    run: Pick<PipelineRun, "id" | "provider"> & Partial<Pick<PipelineRun, "status">>,
    options?: { refresh?: boolean },
  ) => Promise<void>;
  /**
   * Starts a run by hand and opens it. Resolves to the new run's id — or to `null` when the host
   * started it without saying which it was, in which case it is looked for on the list in the
   * background and opened when it shows up. Throws what the host refused with.
   */
  startRun: (
    projectId: string,
    provider: PipelineRun["provider"],
    request: StartPipelineRequest,
    definitionPath: string | null,
  ) => Promise<string | null>;
  loadArtifacts: (projectId: string, run: Pick<PipelineRun, "id" | "provider">) => Promise<void>;
  downloadArtifact: (
    projectId: string,
    run: Pick<PipelineRun, "id" | "provider">,
    artifact: PipelineArtifact,
    destination: string,
  ) => Promise<void>;
  cancelDownload: (key: string) => void;
  selectJob: (jobId: string) => Promise<void>;
  /** Opens a run by its [`runKey`] — the shape a notification carries. */
  openByKey: (key: string) => Promise<void>;
  setBranchFilter: (projectId: string, branch: string | null) => void;
  setStatusFilter: (status: PipelineRun["status"] | null) => void;
  setRunFilter: (projectId: string, patch: Partial<RunFilters>) => void;
  /** One more page of history, up to {@link MAX_RUNS}. */
  loadMore: (projectId: string) => Promise<void>;
  setGraphMode: (mode: GraphMode) => void;
  rememberNeeds: (key: string, needs: Map<string, string[]> | null) => void;
  rememberStages: (key: string, stages: DeclaredStages | null) => void;
  setAnalysis: (key: string, patch: Partial<CiState["analysisByJob"][string]>) => void;
  /** Removes the entry outright. `setAnalysis` merges, so it can never empty one — and an
   *  entry left behind with no `text` and no `error` reads as "still running" forever, which
   *  also hides the button that would start it again. */
  clearAnalysis: (key: string) => void;
  /** Ref-counted watcher. Returns its own teardown, so a component does
   *  `useEffect(() => watch(), [watch])` — the shape `powerStore` and `systemLoadStore` use. */
  watch: () => () => void;
}

/** How many runs a page asks for. One screen of scrolling; more is a rate limit spent on history. */
const PAGE = 50;
/** The most «Cargar más» reaches: the backends stop at ten pages of 50 whatever they are asked. */
export const MAX_RUNS = 500;

export interface RunFilters {
  workflow: string;
  event: string;
  actor: string;
}

export const NO_RUN_FILTERS: RunFilters = { workflow: "", event: "", actor: "" };

/** Whether a run passes the client-side filters. */
export function matchesRunFilters(run: PipelineRun, filters: RunFilters): boolean {
  return (
    (!filters.workflow || run.name === filters.workflow) &&
    (!filters.event || run.event === filters.event) &&
    (!filters.actor || run.actor === filters.actor)
  );
}

/**
 * A poll's first page laid over a longer list «Cargar más» built.
 *
 * Only the first page is re-read on a poll — re-reading ten pages every five seconds to keep history
 * nobody is looking at fresh would spend the rate limit on nothing. So the page replaces what it
 * covers and the older tail is kept: everything not in the page and created before its oldest run.
 */
export function mergeHead(fresh: PipelineRun[], existing: PipelineRun[] | undefined): PipelineRun[] {
  if (!existing || existing.length <= fresh.length || fresh.length === 0) return fresh;
  const ids = new Set(fresh.map((run) => `${run.provider}:${run.id}`));
  const oldest = fresh.reduce((min, run) => (run.created_at < min ? run.created_at : min), fresh[0].created_at);
  const tail = existing.filter((run) => !ids.has(`${run.provider}:${run.id}`) && run.created_at < oldest);
  return [...fresh, ...tail];
}

/**
 * How often a live run is re-read, in seconds, and what it may be set to.
 *
 * A setting rather than a constant because the right answer is about the host, not about the app:
 * five seconds is 720 requests an hour against a GitHub rate limit of 5,000, which is fine for one
 * person and not fine for a machine watching four repositories on a shared token. The list is short
 * and named so nobody can type 1.
 */
export const PIPELINE_POLL_CHOICES = [5, 10, 15, 30, 60] as const;
export const DEFAULT_PIPELINE_POLL = 5;

/** Every 5 s by default while something is moving — fast enough that a job finishing feels
 *  immediate. Overridden by `pipeline_poll_seconds`; see `PIPELINE_POLL_CHOICES`. */
const LIVE_MS = 5_000;
/** Every 30 s when nothing is. A new push is the only thing that can change the list, and it
 *  arrives from outside the app. */
const IDLE_MS = 30_000;
/** The live cadence's floor for a Bitbucket repository. Bitbucket allows about a thousand API
 *  requests an hour — a fifth of GitHub's — and a live run costs three a poll (the list, the run,
 *  its steps), so five seconds would spend the hour's allowance in under half of it. */
const BITBUCKET_LIVE_MS = 15_000;
/** The interval actually runs at the fast rate and counts; a second timer that has to be rebuilt
 *  on every `visibilitychange` is what `api/sync.ts` explains it avoided doing. */
const TICK_MS = LIVE_MS;
/** Hidden or minimised, live runs are polled this many times slower, and never under a minute
 *  apart: enough to hear about a finished build from the tray without spending the rate limit. */
const HIDDEN_FACTOR = 4;
const HIDDEN_MIN_MS = 60_000;

const BACKOFF_BASE_MS = 10_000;
const BACKOFF_MAX_MS = 5 * 60_000;

// --- module-scope watcher state, exactly as powerStore/systemLoadStore hold theirs -------------
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * The user's polling interval, in milliseconds.
 *
 * Read straight from the preferences store rather than mirrored here: it changes rarely, and a
 * second copy is a second thing to keep in step. Falls back to the default for a value from a
 * future build that this one does not offer.
 */
function pollIntervalMs(): number {
  const seconds = usePreferencesStore.getState().pipelinePollSeconds;
  const valid = (PIPELINE_POLL_CHOICES as readonly number[]).includes(seconds);
  return (valid ? seconds : DEFAULT_PIPELINE_POLL) * 1000;
}
let watchers = 0;
let sinceLastPoll = 0;
/** Consecutive failures per project, and the moment each is allowed to try again. */
const failures = new Map<string, number>();
const nextAttempt = new Map<string, number>();
/** Projects with a round still in flight. Kept per project rather than as one boolean so a slow
 *  poll in one repository does not delay the first poll after switching to another. */
const polling = new Set<string>();
/**
 * The status each run was last seen in, so a *change* can be told from a first sighting.
 *
 * Module scope rather than store state on purpose: it is bookkeeping about what has already been
 * announced, not something any component renders, and putting it in the store would re-render
 * every subscriber on each poll for no visible reason.
 */
const lastSeenStatus = new Map<string, PipelineRun["status"]>();

function isLive(run: Pick<PipelineRun, "status">): boolean {
  return run.status === "running" || run.status === "queued";
}

/**
 * How far the host's clock and ours may disagree when a started run is looked for by its creation
 * time. Generous: the cost of too wide a window is matching a run that someone else dispatched on
 * the same workflow and ref in the same minute, and the known-ids filter already rules out anything
 * that was on the list before the click.
 */
const CLOCK_SKEW_MS = 60_000;
/** How long to wait between looks for a started run that the host didn't name, and how many looks. */
export const DISPATCH_POLL_MS = 2_000;
export const DISPATCH_ATTEMPTS = 6;

/** `refs/heads/main` and `main` are the same branch to a run list, which only ever says `main`. */
function shortRef(reference: string): string {
  const trimmed = reference.trim();
  if (trimmed.startsWith("refs/heads/")) return trimmed.slice("refs/heads/".length);
  if (trimmed.startsWith("refs/tags/")) return trimmed.slice("refs/tags/".length);
  return trimmed;
}

/**
 * The run a `workflow_dispatch` just started, found the way a person would find it: new since the
 * click, triggered by `workflow_dispatch`, on that ref, from that workflow file — the newest if
 * several qualify.
 *
 * Only needed where the host doesn't say. github.com answers a dispatch with the run's id; an older
 * GitHub Enterprise Server answers `204` and nothing else, and until the run appears on a list page
 * nothing links the click to it.
 */
export function findDispatchedRun(
  runs: PipelineRun[],
  known: ReadonlySet<string>,
  want: { ref: string; path: string | null; since: number },
): PipelineRun | undefined {
  const branch = shortRef(want.ref);
  // A run's `path` can carry the ref it was read at — GitHub's own reference shows
  // `.github/workflows/build.yml@main` — while the workflow list never does. The file is the match.
  const fileOf = (path: string | null) => (path ?? "").split("@")[0];
  const candidates = runs.filter((run) => {
    if (known.has(run.id) || run.event !== "workflow_dispatch" || run.branch !== branch) return false;
    if (want.path && fileOf(run.definition_path) !== fileOf(want.path)) return false;
    const created = Date.parse(run.created_at);
    return Number.isNaN(created) || created >= want.since - CLOCK_SKEW_MS;
  });
  return candidates.sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0))[0];
}

/** `setTimeout` as a promise, for the dispatch look-ups — kept apart so tests can run it on fake
 *  timers. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The one `ci:artifact` listener, subscribed the first time a download starts and kept for the life
 * of the window: downloads outlive the dialog that started them, and their progress has to land
 * whether or not anything is looking.
 */
let progressListener: Promise<unknown> | null = null;

function listenForProgress(): void {
  if (progressListener) return;
  progressListener = listen<ArtifactDownloadEvent>("ci:artifact", (event) => {
    const { id, done, total } = event.payload;
    useCiStore.setState((s) => {
      const entry = Object.entries(s.downloads).find(([, download]) => download.transferId === id);
      if (!entry) return {};
      const [key, download] = entry;
      // A progress event that arrives after the command returned must not reopen a finished row.
      if (download.state !== "running") return {};
      return { downloads: { ...s.downloads, [key]: { ...download, done, total: total ?? download.total } } };
    });
  }).catch(() => {
    // No event bridge (a test, a preview): the download still resolves; only the bar stays still.
    progressListener = null;
  });
}

function newTransferId(): string {
  return `ci-artifact-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Announces a run that finished while the user was looking somewhere else.
 *
 * Three rules, each of which exists because of a specific way this goes wrong:
 *
 *  1. **A first sighting is never news.** Without this, opening the tab on a repository with a
 *     year of history announces every failure in it at once — and `notificationStore` caps at 100
 *     items, so that would also throw away everything else in the bell.
 *  2. **Only transitions into a finished state count.** `queued → running` is not an event anybody
 *     wants a row for.
 *  3. **The workspace is captured before the await, not after.** `notify` requires it and gives it
 *     no default, because defaulting to "wherever the user is now" filed twenty-one kinds of
 *     finished work under whatever workspace they had wandered into. A poll takes seconds; the
 *     user can absolutely have switched during one.
 */
function announceTransitions(projectId: string, runs: PipelineRun[], workspaceId: string | null): void {
  for (const run of runs) {
    const key = runKey(projectId, run);
    const before = lastSeenStatus.get(key);
    lastSeenStatus.set(key, run.status);
    if (before === undefined || before === run.status) continue;
    if (isLive(run)) continue;

    const failed = run.status === "failed";
    const warned = run.status === "warning";
    if (!failed && !warned && run.status !== "success") continue;

    notify({
      source: "ci",
      workspaceId,
      status: failed ? "error" : warned ? "info" : "success",
      titleKey: failed
        ? "pipelines.notifyFailed"
        : warned
          ? "pipelines.notifyWarning"
          : "pipelines.notifySucceeded",
      params: { name: run.name, branch: run.branch },
      detail: run.commit_title ?? run.commit_sha.slice(0, 7),
      target: { view: "pipelines", projectId, select: { kind: "pipelineRun", id: key } },
      // One row per pipeline: a flaky one going red, green, red regroups instead of stacking.
      key: `pipeline:${projectId}:${run.definition_path || run.name}`,
      actions: failed ? [{ id: "follow", labelKey: "notifications.ciViewRun", primary: true }] : undefined,
      seenHere: runOnScreen(projectId, run, failed),
    });
  }
}

/**
 * Whether the user watched this run finish: the Pipelines tab of its repository on screen — and, for
 * a failure, that very run open. A red row in a list is not a failure read; the open run's is.
 */
function runOnScreen(projectId: string, run: PipelineRun, failed: boolean): boolean {
  if (typeof document === "undefined" || document.visibilityState !== "visible") return false;
  const ui = useUiStore.getState();
  if (ui.settingsOpen || !viewShown(ui, "pipelines")) return false;
  if (useWorkspaceStore.getState().activeProjectId !== projectId) return false;
  if (!failed) return true;
  const selection = useCiStore.getState().selection;
  return selection?.projectId === projectId && selection.runId === run.id && selection.provider === run.provider;
}

/**
 * The known branches, plus whatever this page of runs added — sorted, deduplicated, blanks dropped.
 *
 * Returns the array it was given, unchanged, when the page brought nothing new. That identity is
 * the point: `load` runs on a poll every few seconds, and a fresh array each time would re-render
 * the branch picker of a repository where nothing has happened since the last tick.
 */
function mergeBranches(known: string[] | undefined, runs: PipelineRun[]): string[] {
  const set = new Set(known ?? []);
  const before = set.size;
  for (const run of runs) {
    const branch = run.branch.trim();
    if (branch) set.add(branch);
  }
  return set.size === before && known ? known : [...set].sort((a, b) => a.localeCompare(b));
}

export const useCiStore = create<CiState>((set, get) => ({
  runsByProject: {},
  loadingProjectId: null,
  errorByProject: {},
  fetchedProjects: {},
  detailByRun: {},
  detailBusy: {},
  detailError: {},
  logByJob: {},
  logBusy: {},
  logError: {},
  needsByRun: {},
  stagesByRun: {},
  selection: null,
  branchFilterByProject: {},
  branchesSeenByProject: {},
  statusFilter: null,
  runFiltersByProject: {},
  limitByProject: {},
  graphMode: "graph",
  analysisByJob: {},
  artifactsByRun: {},
  artifactsBusy: {},
  artifactsError: {},
  downloads: {},

  /**
   * Reloads a project's runs.
   *
   * `quiet` is what the poll passes: no spinner, and a failure is remembered rather than shown.
   * A background refresh that fails is not the user's problem — `prStore.refreshPr` and the whole
   * of `backgroundFetch` take the same line — and a toast every 30 seconds from a laptop that
   * closed its lid is worse than the silence.
   */
  load: async (projectId, options = {}) => {
    const quiet = options.quiet === true;
    if (!quiet) set({ loadingProjectId: projectId });
    // Captured before the await: a poll round outlives the user's attention span for switching
    // workspaces, and a notification filed under the wrong one is unfindable.
    const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
    const branch = get().branchFilterByProject[projectId] ?? null;

    try {
      const limit = get().limitByProject[projectId] ?? PAGE;
      // A poll re-reads the first page only and keeps the older history it already has.
      const fetched = await api.listPipelineRuns(projectId, branch, quiet ? PAGE : limit);
      const runs = quiet ? mergeHead(fetched, get().runsByProject[projectId]) : fetched;
      failures.delete(projectId);
      nextAttempt.delete(projectId);
      announceTransitions(projectId, runs, workspaceId);
      set((s) => ({
        runsByProject: {
          ...s.runsByProject,
          // Merged, not replaced. The list response cannot reach the "passed with warnings"
          // verdict for GitHub or GitLab — only the detail can (see `refine_run_status`) — so a
          // plain overwrite would flip an amber row back to green on the very next poll, five
          // seconds after opening it. `raw_status` is what the provider itself said and is left
          // untouched by the refinement, so it is the discriminant; `finished_at` guards against a
          // re-run of the same id inheriting a stale verdict.
          [projectId]: runs.map((run) => {
            const refined = s.detailByRun[runKey(projectId, run)]?.run;
            if (refined && refined.raw_status === run.raw_status && refined.finished_at === run.finished_at) {
              return refined;
            }
            // Who ran it never changes for a run, and GitLab's listing never says: a name learnt
            // from the detail stays on the row instead of vanishing at the next poll.
            return run.actor === null && refined?.actor ? { ...run, actor: refined.actor } : run;
          }),
        },
        branchesSeenByProject: {
          ...s.branchesSeenByProject,
          [projectId]: mergeBranches(s.branchesSeenByProject[projectId], runs),
        },
        errorByProject: { ...s.errorByProject, [projectId]: "" },
        fetchedProjects: { ...s.fetchedProjects, [projectId]: true },
      }));
    } catch (e) {
      const count = (failures.get(projectId) ?? 0) + 1;
      failures.set(projectId, count);
      nextAttempt.set(
        projectId,
        Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** (count - 1), BACKOFF_MAX_MS),
      );
      set((s) => ({
        errorByProject: { ...s.errorByProject, [projectId]: String(e) },
        fetchedProjects: { ...s.fetchedProjects, [projectId]: true },
      }));
    } finally {
      // Only ever clears its own load, so a manual refresh started during a slow one doesn't get
      // its spinner switched off by the other one landing. Same guard as `prStore`'s.
      if (!quiet) {
        set((s) => (s.loadingProjectId === projectId ? { loadingProjectId: null } : {}));
      }
    }
  },

  selectRun: async (projectId, run, options = {}) => {
    const key = runKey(projectId, run);
    const previous = get().selection;
    const cached = get().detailByRun[key];

    // Re-selecting the run that is *already open* is what the poll does every five seconds while
    // something is running, and it must not take the user's job away from them. Without this the
    // selection snapped back to `pickInterestingJob` on every tick — which also reset the log
    // pane's scroll position and cleared whatever was typed in its search box, because those are
    // keyed on the selected job. Only a genuinely different run starts on the interesting one.
    const keepJobId =
      previous &&
      previous.projectId === projectId &&
      previous.runId === run.id &&
      previous.provider === run.provider &&
      previous.jobId &&
      cached?.jobs.some((job) => job.id === previous.jobId)
        ? previous.jobId
        : null;
    set({ selection: { projectId, runId: run.id, provider: run.provider, jobId: keepJobId } });

    if (cached) {
      void get().selectJob(keepJobId ?? pickInterestingJob(cached.jobs)?.id ?? "");
      // Still refetched underneath: a run that was running when it was last opened has moved on.
      //
      // And refetched when the *list* says it is moving while the cached copy says it is done —
      // which is a finished run that was re-run under its own id (GitHub's re-run keeps the id).
      // Trusting the cache there kept the old jobs on screen through the whole second attempt,
      // because every poll asked the same question of the same stale copy.
      const revived = run.status !== undefined && isLive({ status: run.status }) && !isLive(cached.run);
      if (!isLive(cached.run) && !revived && !options.refresh) return;
    }

    set((s) => ({ detailBusy: { ...s.detailBusy, [key]: true } }));
    try {
      const detail = await api.pipelineRunDetail(projectId, run.id);
      set((s) => ({
        detailByRun: { ...s.detailByRun, [key]: detail },
        detailError: { ...s.detailError, [key]: "" },
        // The list's copy of this run is replaced by the detail's. This is not redundant: for
        // GitHub and GitLab the "succeeded with warnings" verdict cannot be reached from the list
        // response at all, so the row is corrected the moment the run is opened. See
        // `refine_run_status` in `ci/github.rs`.
        runsByProject: {
          ...s.runsByProject,
          [projectId]: (s.runsByProject[projectId] ?? []).map((r) =>
            r.id === detail.run.id && r.provider === detail.run.provider ? detail.run : r,
          ),
        },
      }));
      // Only if the user hasn't moved on: a slow detail landing after they clicked another run
      // must not drag the selection back.
      const now = get().selection;
      if (now && now.projectId === projectId && now.runId === run.id && now.jobId === null) {
        const job = pickInterestingJob(detail.jobs);
        if (job) void get().selectJob(job.id);
      }
    } catch (e) {
      set((s) => ({ detailError: { ...s.detailError, [key]: String(e) } }));
    } finally {
      set((s) => (s.detailBusy[key] ? { detailBusy: { ...s.detailBusy, [key]: false } } : {}));
    }
  },

  selectJob: async (jobId) => {
    const selection = get().selection;
    if (!selection || !jobId) return;
    set({ selection: { ...selection, jobId } });

    const detail =
      get().detailByRun[runKey(selection.projectId, { provider: selection.provider, id: selection.runId })];
    const job = detail?.jobs.find((j) => j.id === jobId);
    if (!job) return;

    const key = jobKey(selection.projectId, job);
    // A finished job's log never changes, so it is fetched once. A running one is refetched every
    // time it is selected — and the poll below reselects it, which is what makes a live log grow.
    if (get().logByJob[key] && job.status !== "running") return;
    if (get().logBusy[key]) return;

    set((s) => ({ logBusy: { ...s.logBusy, [key]: true } }));
    try {
      const log = await api.fetchPipelineJobLog(
        selection.projectId,
        selection.runId,
        job.id,
        job.log_ref,
      );
      set((s) => ({
        logByJob: { ...s.logByJob, [key]: log },
        logError: { ...s.logError, [key]: "" },
      }));
    } catch (e) {
      set((s) => ({ logError: { ...s.logError, [key]: String(e) } }));
    } finally {
      set((s) => ({ logBusy: { ...s.logBusy, [key]: false } }));
    }
  },

  openByKey: async (key) => {
    // `${projectId}:${provider}:${runId}` — the project id is a UUID and carries no colons, and
    // the provider is one of three fixed words, so the split is unambiguous from the left.
    const [projectId, provider, ...rest] = key.split(":");
    const runId = rest.join(":");
    if (!projectId || !runId) return;

    let run = get().runsByProject[projectId]?.find((r) => r.id === runId && r.provider === provider);
    if (!run) {
      await get().load(projectId);
      run = get().runsByProject[projectId]?.find((r) => r.id === runId && r.provider === provider);
    }
    // A run that has aged off the first page is still openable: the detail command reaches any run
    // by id. It has to go *through* `selectRun` to do it — setting the selection alone leaves a
    // pane that says "pick a run" forever, because nothing else in this store asks for a detail.
    // Which is exactly the path a week-old analysis followed from Activity takes.
    await get().selectRun(projectId, run ?? { id: runId, provider: provider as PipelineRun["provider"] });
  },

  setBranchFilter: (projectId, branch) => {
    // Another branch's history starts again at one page.
    set((s) => ({
      branchFilterByProject: { ...s.branchFilterByProject, [projectId]: branch },
      limitByProject: { ...s.limitByProject, [projectId]: PAGE },
    }));
    // The filter is applied by the host, not here, so changing it is a refetch. Manual, so it
    // clears any backoff the last failure left behind — the user asking again is a good reason to
    // stop waiting.
    failures.delete(projectId);
    nextAttempt.delete(projectId);
    void get().load(projectId);
  },

  setStatusFilter: (status) => set({ statusFilter: status }),
  setRunFilter: (projectId, patch) =>
    set((s) => ({
      runFiltersByProject: {
        ...s.runFiltersByProject,
        [projectId]: { ...(s.runFiltersByProject[projectId] ?? NO_RUN_FILTERS), ...patch },
      },
    })),
  loadMore: async (projectId) => {
    const current = get().limitByProject[projectId] ?? PAGE;
    if (current >= MAX_RUNS) return;
    set((s) => ({ limitByProject: { ...s.limitByProject, [projectId]: Math.min(current + PAGE, MAX_RUNS) } }));
    await get().load(projectId);
  },
  setGraphMode: (mode) => set({ graphMode: mode }),

  clearAnalysis: (key) =>
    set((s) => {
      if (!(key in s.analysisByJob)) return {};
      const next = { ...s.analysisByJob };
      delete next[key];
      return { analysisByJob: next };
    }),

  rememberNeeds: (key, needs) =>
    set((s) => (key in s.needsByRun ? {} : { needsByRun: { ...s.needsByRun, [key]: needs } })),

  // Write-once, exactly like `rememberNeeds`: the file is read at most once per run, not once per
  // render, and a re-read could only ever disagree with the board already on screen.
  rememberStages: (key, stages) =>
    set((s) => (key in s.stagesByRun ? {} : { stagesByRun: { ...s.stagesByRun, [key]: stages } })),

  setAnalysis: (key, patch) =>
    set((s) => {
      const previous = s.analysisByJob[key] ?? { aiRunId: "", startedAt: Date.now() };
      return { analysisByJob: { ...s.analysisByJob, [key]: { ...previous, ...patch } } };
    }),

  startRun: async (projectId, provider, request, definitionPath) => {
    // Everything already on the list is, by definition, not the run about to start. Taken before
    // the request, because a fast host can have the new run on the list by the time it answers.
    const known = new Set((get().runsByProject[projectId] ?? []).map((run) => run.id));
    const since = Date.now();
    const started = await api.startPipeline(projectId, request);

    // The user asking is a good reason to stop waiting out a backoff, the same as a refresh.
    failures.delete(projectId);
    nextAttempt.delete(projectId);

    if (started.run_id) {
      await get().load(projectId, { quiet: true });
      await get().selectRun(projectId, { id: started.run_id, provider });
      return started.run_id;
    }

    // The host started it without saying which run it is. Looked for in the background, so the
    // dialog can close on "started" instead of holding the user for the dozen seconds a runner
    // queue can take to put the run on a page. Asked by the ref rather than through the store's
    // filtered list: the branch filter on screen may be another branch entirely, and the new run
    // would never appear in it.
    const before = get().selection;
    void (async () => {
      for (let attempt = 0; attempt < DISPATCH_ATTEMPTS; attempt += 1) {
        await pause(DISPATCH_POLL_MS);
        const runs = await api.listPipelineRuns(projectId, shortRef(request.ref), 20).catch(() => []);
        const found = findDispatchedRun(runs, known, { ref: request.ref, path: definitionPath, since });
        if (!found) continue;
        await get().load(projectId, { quiet: true });
        // Only if the user is still where they were: a run found ten seconds later must not pull
        // the pane away from whatever they have opened since.
        const now = get().selection;
        const untouched =
          now?.projectId === before?.projectId && now?.runId === before?.runId && now?.provider === before?.provider;
        if (untouched) await get().selectRun(projectId, found);
        return;
      }
      await get().load(projectId, { quiet: true });
    })();
    return null;
  },

  loadArtifacts: async (projectId, run) => {
    const key = runKey(projectId, run);
    if (get().artifactsBusy[key]) return;
    set((s) => ({ artifactsBusy: { ...s.artifactsBusy, [key]: true } }));
    try {
      const artifacts = await api.listPipelineArtifacts(projectId, run.id);
      set((s) => ({
        artifactsByRun: { ...s.artifactsByRun, [key]: artifacts },
        artifactsError: { ...s.artifactsError, [key]: "" },
      }));
    } catch (e) {
      set((s) => ({ artifactsError: { ...s.artifactsError, [key]: String(e) } }));
    } finally {
      set((s) => ({ artifactsBusy: { ...s.artifactsBusy, [key]: false } }));
    }
  },

  downloadArtifact: async (projectId, run, artifact, destination) => {
    const key = artifactKey(projectId, run, artifact.id);
    // One download per artifact at a time: a second click on a running row would race the first to
    // the same `.part` file.
    if (get().downloads[key]?.state === "running") return;
    const transferId = newTransferId();
    listenForProgress();
    set((s) => ({
      downloads: {
        ...s.downloads,
        [key]: { transferId, done: 0, total: artifact.size_bytes, state: "running", path: destination },
      },
    }));
    const patch = (next: Partial<ArtifactDownload>) =>
      set((s) => {
        const current = s.downloads[key];
        // Replaced by a newer download of the same artifact: this one's ending is not news.
        if (!current || current.transferId !== transferId) return {};
        return { downloads: { ...s.downloads, [key]: { ...current, ...next } } };
      });
    try {
      const written = await api.downloadPipelineArtifact(projectId, run.id, artifact.id, destination, transferId);
      patch({ state: "done", done: written, total: written });
    } catch (e) {
      const stopping = get().downloads[key]?.stopping === true;
      patch(stopping ? { state: "cancelled" } : { state: "failed", error: String(e) });
      if (!stopping) throw e;
    }
  },

  cancelDownload: (key) => {
    const download = get().downloads[key];
    if (!download || download.state !== "running") return;
    set((s) => ({ downloads: { ...s.downloads, [key]: { ...download, stopping: true } } }));
    void api.cancelPipelineArtifactDownload(download.transferId).catch(() => {});
  },

  watch: () => {
    watchers += 1;
    const tick = () => {
      // Hidden or minimised, a live run is still followed — slower (see `HIDDEN_FACTOR`): a build
      // that finishes while the app sits in the tray is what the system notification is for. The
      // interval is left running rather than torn down and rebuilt — the same choice `powerStore`
      // and `api/sync.ts` both document.
      const hidden = document.visibilityState !== "visible";
      // The view is never unmounted, only hidden (`App.tsx` keeps visited views mounted), so
      // "am I on screen" has to be asked rather than assumed from being mounted.
      const onTab = !hidden && viewShown(useUiStore.getState(), "pipelines");

      const projectId = useWorkspaceStore.getState().activeProjectId;
      if (!projectId) return;
      if (Date.now() < (nextAttempt.get(projectId) ?? 0)) return;

      const runs = useCiStore.getState().runsByProject[projectId] ?? [];
      const anyLive = runs.some(isLive);
      /**
       * **Off the tab, this keeps polling — but only for work that is actually moving.**
       *
       * Being on the Pipelines tab used to be a hard precondition, and that quietly disabled the
       * one feature the poll exists for. `announceTransitions` runs inside `load`, so a run
       * finishing is only ever noticed by a poll; no poll, no notification. Which meant the bell
       * could only tell you a build had finished while you were *watching the build finish*. The
       * elapsed times went the same way — they are recomputed from `now`, which is restamped when a
       * poll lands — so leaving the tab froze every clock on it until you came back.
       *
       * A live run is the whole justification and also the whole bound: nothing running, nothing
       * polled, and a repository whose Pipelines tab has never been opened has no run list to call
       * live, so it is never fetched behind the user's back. Twenty minutes of release at five
       * seconds a poll is 240 requests against GitHub's 5,000/hour — the cost of the answer to
       * "tell me when it's done".
       *
       * Hidden, the same rule at a quarter of the pace (at least a minute apart): a finished run
       * reaches the operating system's notifications with the window in the tray, and `wake`
       * forces a poll the moment it comes back.
       */
      // Battery saving at Máximo: off the tab, not even a live run is followed — back on the tab,
      // the polling picks up again.
      if (!onTab && (!anyLive || saving(3))) return;
      sinceLastPoll += TICK_MS;
      const liveMs = runs.some((r) => r.provider === "bitbucket") ? Math.max(LIVE_MS, BITBUCKET_LIVE_MS) : LIVE_MS;
      const interval = anyLive ? liveMs : IDLE_MS;
      if (sinceLastPoll < (hidden ? Math.max(interval * HIDDEN_FACTOR, HIDDEN_MIN_MS) : interval)) return;
      // A round that hasn't landed yet must not be joined by another. Azure's job logs are fetched
      // one timeline record at a time, so a single tick there can outlast the five seconds until
      // the next — and without this the requests stack against a host that rate-limits. Returning
      // before the counter is reset keeps its credit, so the tick after the answer lands polls
      // immediately rather than waiting out another full interval.
      if (polling.has(projectId)) return;
      sinceLastPoll = 0;

      polling.add(projectId);
      void useCiStore
        .getState()
        .load(projectId, { quiet: true })
        .finally(() => polling.delete(projectId));

      // The open run is refreshed alongside the list while it is still moving, so its jobs and its
      // log grow on screen instead of freezing at whatever they were when it was opened. Only while
      // the tab is on screen: off it, the list alone answers "has it finished yet", and a job log
      // nobody can see is a request spent on nothing.
      if (!onTab) return;
      const selection = useCiStore.getState().selection;
      if (!selection || selection.projectId !== projectId) return;
      const open = runs.find((r) => r.id === selection.runId && r.provider === selection.provider);
      if (open && isLive(open)) void useCiStore.getState().selectRun(projectId, open);
    };

    if (!timer) {
      sinceLastPoll = TICK_MS; // so the first tick after mounting polls immediately
      // Read at subscribe time rather than captured at module load, so changing it in Settings
      // takes effect the next time the tab is opened rather than on the next restart.
      timer = setInterval(tick, pollIntervalMs());
      document.addEventListener("visibilitychange", wake);
      window.addEventListener("focus", wake);
    }
    tick();

    return () => {
      watchers -= 1;
      if (watchers > 0 || !timer) return;
      clearInterval(timer);
      timer = undefined;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  },
}));

/** Coming back to the window is the moment the answer is most likely to be stale. */
function wake(): void {
  if (document.visibilityState !== "visible") return;
  sinceLastPoll = IDLE_MS;
}

/**
 * The job a run should open on.
 *
 * The first failure, because that is the reason anybody opens a red run. Then the first thing
 * still running, because that is the reason anybody opens a live one. Otherwise the first job,
 * which for a green run is as good an answer as any.
 */
export function pickInterestingJob(jobs: PipelineJob[]): PipelineJob | undefined {
  return (
    jobs.find((j) => j.status === "failed") ??
    jobs.find((j) => j.status === "running") ??
    jobs.find((j) => j.status === "warning") ??
    jobs[0]
  );
}

/** The selected run's detail, or `undefined` while it loads. */
export function selectedDetail(state: CiState): PipelineRunDetail | undefined {
  const s = state.selection;
  return s ? state.detailByRun[`${s.projectId}:${s.provider}:${s.runId}`] : undefined;
}

/**
 * Whether the selected run's detail is on its way, and what went wrong if it isn't coming.
 *
 * Separate selectors rather than fields on `selectedDetail`, because the thing they answer is what
 * `undefined` cannot: a pane handed `detail === undefined` has no way to tell "nobody has picked a
 * run" from "the run you just clicked is still loading", and it used to guess the first — so the
 * whole right-hand side sat there saying *pick a run* about the run whose row was already
 * highlighted two inches to the left.
 */
export function selectedDetailBusy(state: CiState): boolean {
  const s = state.selection;
  return s ? state.detailBusy[`${s.projectId}:${s.provider}:${s.runId}`] === true : false;
}

export function selectedDetailError(state: CiState): string {
  const s = state.selection;
  return s ? (state.detailError[`${s.projectId}:${s.provider}:${s.runId}`] ?? "") : "";
}

/** The key the selected job's log and analysis are filed under. */
export function selectedJobKey(state: CiState): string | null {
  const s = state.selection;
  return s && s.jobId ? `${s.projectId}:${s.provider}:${s.runId}:${s.jobId}` : null;
}

/**
 * Reopens a stored failure analysis: the Pipelines tab, on the run and the job it was about.
 *
 * Lives here rather than in either of the two Activity lists that call it, because both would
 * otherwise carry a copy of the same four steps — and because the coordinates it reads
 * (`pipelineRunKey`, `pipelineJobId`) are written by `analyze_pipeline_failure` against this
 * store's own key format.
 *
 * A row whose meta predates this (or whose run has since been deleted on the host) opens the tab
 * and stops there, which is most of where the user was going.
 */
export async function openPipelineAnalysis(job: {
  projectId: string;
  meta: Record<string, unknown>;
}): Promise<void> {
  const key = job.meta.pipelineRunKey;
  const jobId = job.meta.pipelineJobId;
  const { useUiStore: ui } = await import("./uiStore");
  const { useWorkspaceStore: ws } = await import("./workspaceStore");
  // The repository first: this view reads everything off the *active* project, so opening the tab
  // before switching would show another repo's runs for a frame and then reload. The workspace is
  // found rather than assumed — an Activity list spans every workspace, so the row being followed
  // is routinely not in the one on screen.
  if (ws.getState().activeProjectId !== job.projectId) {
    const owner = Object.entries(ws.getState().projectsByWorkspace).find(([, projects]) =>
      projects.some((project) => project.id === job.projectId),
    );
    if (owner) await ws.getState().focusProject(owner[0], job.projectId);
    else ws.getState().setActiveProject(job.projectId);
  }
  ui.getState().setActiveView("pipelines");
  if (typeof key !== "string") return;
  await useCiStore.getState().openByKey(key);
  if (typeof jobId === "string") await useCiStore.getState().selectJob(jobId);
}
