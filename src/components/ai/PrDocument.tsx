import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCheck,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  GitMerge,
  Link2,
  Loader2,
  MessageSquareShare,
  PencilLine,
  RefreshCw,
  Search,
  ShieldCheck,
  SkipForward,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
  type LucideIcon,
} from "lucide-react";
import { AiGlyph } from "../common/AiGlyph";
import { buttonClass, iconButtonClass } from "../common/Button";
import { chipClass, popoverClass } from "../common/recipes";
import { Tooltip } from "../common/Tooltip";
import { CONFIRM_POST_KEYS, POSTED_KEYS, VIEW_ON_KEYS } from "../../lib/providerLabels";
import {
  discardPrFinding,
  discardPrLinkFinding,
  getPrChangesSinceReview,
  getReviewRun,
  notifyStateChange,
  previewPrReview,
  REVIEW_SKIPPED,
  type ReviewPreview,
} from "../../lib/tauri/commands";
import {
  approvalAccount,
  listCommentThreads,
  mergeOptions as loadMergeOptions,
  resolveCommentThread,
  targetKey,
  targetPrKey,
  targetProjectId,
  type PrTarget,
} from "../../lib/prTarget";
import { tallyPublish } from "../../lib/prOutcomes";
import {
  approvalBlocker,
  describeApprovalError,
  hidesApproval,
  isGateInconclusive,
  recordedApproval,
  type RecordedApproval,
} from "../../lib/prApproval";
import { runCostLine } from "../../lib/runCost";
import { splitReportSummary, type ReportSummary } from "../../lib/findingGroups";
import { isReviewNote } from "../../lib/reviewRunMeta";
import { reviewedHead, reviewFreshness, sameCommit } from "../../lib/reviewFreshness";
import {
  buildFixpack,
  computeQualityGatePassed,
  formatDecisionComment,
  formatFindingAsComment,
  formatSummaryComment,
  parseAnalysis,
  SEVERITY_LABELS,
  type AnalysisFinding,
  type SummaryMemory,
  summaryMemoryOf,
} from "../../lib/parseAnalysis";
import { jobPrUrl } from "../../lib/activityEntries";
import { useIsQueued } from "../../lib/repoQueue";
import { Checkbox } from "../common/Checkbox";
import { Markdown } from "../common/Markdown";
import { Select, type SelectItems } from "../common/Select";
import {
  FindingDetail,
  InlineMarkdown,
  QualityGateBadges,
  isDiscarded,
  type DiscardOptions,
  type FindingMark,
} from "./FindingCard";
import { FindingsPane, FixSelectionBar, ResolvedFindings, useFixSelection } from "./FindingsPane";
import { PrCommentCard, PrCommentsSkeleton } from "./PrCommentCard";
import { PrChecksChip, PrChecksList, usePrChecks } from "./PrChecks";
import { RelatedChips } from "../links/RelatedChips";
import { ReviewFreshness } from "./ReviewFreshness";
import { AiRunLog } from "./AiRunLog";
import { AiErrorBanner } from "./AiErrorBanner";
import { ReviewEffortTag, ReviewEngineTag } from "./ReviewEngineTag";
import { ReviewLevelSelector } from "./ReviewLevelSelector";
import {
  ActionBar,
  DocHeader,
  GroupLabel,
  PrDecisionState,
  PrStateChip,
  RunMenu,
  SegmentBar,
  SPLIT_MIN_WIDTH,
  menuRowClass,
  relativeTime,
  textAreaClass,
  useCopy,
  useDismiss,
  useElementHeight,
  useElementWidth,
  type RunChoice,
} from "./docParts";
import { EMPTY_JOBS, useJobsStore, type Job } from "../../state/jobsStore";
import { postedKey, usePrStore, type LinkPrSession, type ReviewLevel } from "../../state/prStore";
import { usePrWatchStore } from "../../state/prWatchStore";
import { EMPTY_RESOLUTIONS, useResolutionsStore } from "../../state/resolutionsStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useUiStore } from "../../state/uiStore";
import { useAiPanelStore, type DocSegment, type TabView } from "../../state/aiPanelStore";
import { confirmAction, confirmFlow } from "../../state/confirmStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { useT } from "../../state/languageStore";
import type { NotificationTarget } from "../../state/notificationStore";
import type {
  MergeChoice,
  MergeMethod,
  MergeOptions,
  PrCommentThread,
  PublishOutcome,
  PullRequestSummary,
  VcsProvider,
} from "../../types/domain";

const EMPTY_VIEW: TabView = {};
interface RunFacts {
  /** The run these belong to: they load after the document moves to it. */
  runId: string | null;
  /** Part of the PR went unreviewed — no grounds for approving. */
  incomplete: boolean;
  /** Who approved it from here, if anyone did. */
  approval: RecordedApproval | null;
  /** The commit it reviewed; `null` for a run that recorded none. */
  head: string | null;
}
const NO_RUN_FACTS: RunFacts = { runId: null, incomplete: false, approval: null, head: null };
const EMPTY_FLAGS: Record<string, boolean> = {};
const EMPTY_FINDINGS: AnalysisFinding[] = [];
const EMPTY_IDS: string[] = [];
const EMPTY_FILTER: NonNullable<TabView["findingFilter"]> = {};
const EMPTY_EDITS: Record<string, string> = {};
const LEVELS: ReviewLevel[] = ["basico", "completo", "ultra"];

/** Below this many findings the list is short enough to read whole — no filter bar. */
const FILTER_MIN_FINDINGS = 4;

/**
 * A run that finished without producing a review: the plan stopped to ask (a draft, a merged PR),
 * decided there was nothing to do, or saw the same head commit as last time. Each is an *answer*,
 * not a review — so it is said in a banner and never takes the place of the findings it would
 * otherwise have hidden.
 */
function runNote(job: Job): { again: boolean; text: string } | null {
  const text = job.result;
  if (!text) return null;
  if (text.startsWith(REVIEW_SKIPPED)) return { again: true, text: text.slice(REVIEW_SKIPPED.length) };
  if (!isReviewNote(text)) return null;
  // The banner has its own mark; the text's emoji only said which kind of answer it is.
  return { again: text.startsWith("🔁"), text: text.replace(/^(🔁|⏭\uFE0F?)\s*/u, "") };
}

const DELTA_TONE = {
  new: "bg-[var(--cf-accent)]",
  kept: "bg-[var(--cf-warning)]",
  resolved: "bg-[var(--cf-text-faint)]",
} as const;

/**
 * What the review concluded, on one card: the gate, the reviewer's opening sentence, and — on a
 * re-review — what is new, what persists and what got fixed, each a click from its findings. The
 * rest of the report waits folded; what qualifies the whole of it (a part nobody read) never does.
 */
function ReviewResult({
  report,
  open,
  change,
  showing,
  onShow,
  onResolved,
  badges,
  freshness,
  footer,
}: {
  report: ReportSummary;
  /** Starts unfolded: with no findings, the report is all there is to read. */
  open: boolean;
  change: { added: number; kept: number; resolved: number } | null;
  showing: "new" | "kept" | null;
  onShow: (delta: "new" | "kept") => void;
  onResolved: () => void;
  badges: ReactNode;
  /** Whether it read the PR's latest commit. */
  freshness: ReactNode;
  footer: ReactNode;
}) {
  const t = useT();
  const parts = change
    ? ([
        ["new", change.added, t("doc.deltaNew"), () => onShow("new")],
        ["kept", change.kept, t("doc.deltaKept"), () => onShow("kept")],
        ["resolved", change.resolved, t("doc.deltaResolved"), onResolved],
      ] as const)
    : [];
  return (
    <div className="rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface-raised)]">
      <div className="space-y-2.5 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-1.5">{badges}</div>
        {freshness}
        {report.warnings.map((warning) => (
          <p key={warning} className="flex select-text items-start gap-1.5 text-[12px] text-[var(--cf-text)]">
            <AlertTriangle size={13} className="mt-[3px] shrink-0 text-[var(--cf-warning)]" />
            <InlineMarkdown text={warning} className="cf-markdown-inline" />
          </p>
        ))}
        {report.lead && (
          <p className="max-w-[80ch] select-text text-[13px] leading-relaxed">
            <InlineMarkdown text={report.lead} className="cf-markdown-inline" />
          </p>
        )}
        {change && (
          <div className="space-y-1.5">
            <div aria-hidden className="flex h-1.5 gap-0.5">
              {parts.map(([kind, n]) => n > 0 && <span key={kind} className={`rounded-full ${DELTA_TONE[kind]}`} style={{ flexGrow: n }} />)}
            </div>
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-[var(--cf-text-muted)]">
              <span>{t("doc.sincePrevious")}</span>
              {parts.map(([kind, n, label, go]) => (
                <button
                  key={kind}
                  onClick={go}
                  disabled={n === 0}
                  aria-pressed={kind === "resolved" ? undefined : showing === kind}
                  className="flex items-center gap-1.5 underline-offset-4 enabled:hover:text-[var(--cf-text)] enabled:hover:underline aria-pressed:text-[var(--cf-text)] aria-pressed:underline"
                >
                  <span aria-hidden className={`h-2 w-2 rounded-full ${DELTA_TONE[kind]}`} />
                  <span>
                    <b className="font-semibold tabular-nums text-[var(--cf-text)]">{n}</b> {label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <details open={open} className="group/report border-t border-[var(--cf-border)]">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-1.5 text-[12px] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] [&::-webkit-details-marker]:hidden">
          <ChevronRight size={12} className="shrink-0 transition-transform group-open/report:rotate-90" />
          {t("doc.fullSummary")}
        </summary>
        <div className="space-y-2.5 px-3 pb-3">
          {report.body && <Markdown source={report.body} className="cf-markdown-preview" />}
          {report.facts.length > 0 && (
            <ul className="select-text space-y-0.5 text-[12px] text-[var(--cf-text-muted)]">
              {report.facts.map((fact) => (
                <li key={fact}>
                  <InlineMarkdown text={fact} className="cf-markdown-inline" />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">{footer}</div>
        </div>
      </details>
    </div>
  );
}

/**
 * One pull request's review, as a document.
 *
 * `target` is the whole difference between a PR from a project's own list and one opened from a
 * pasted link with nothing cloned: the operations that act on the *host* — comment threads,
 * decisions, publishing — are identical, and the two that need a working copy (a diff built from
 * local git, applying a fix to a file) are not offered without one.
 *
 * What changed from the section this replaces is the shape, and the three rules behind it:
 *
 * - **A run never hides a result.** A re-review used to become the thing on screen the moment it
 *   started, and for the minutes it ran the findings it was re-checking were gone. The run now sits
 *   above the last review, which stays readable (dimmed) until the new one lands — and then the
 *   strip says what changed. Every earlier review is one menu away.
 * - **One scroll, one step at a time.** Human comments and AI findings are segments, not a stack
 *   where one pushed the other below the fold, and the bottom bar offers what the current step
 *   allows: review, then publish, then decide — the checkboxes exist only while choosing what to
 *   publish, next to the button that uses them.
 * - **Nothing lives only in the component.** Which segment, which cards are open, what is ticked,
 *   the run being read: all in the tab's view state, so a tab switch costs nothing.
 */
export function PrDocument({
  tabKey,
  target,
  pr,
  session,
}: {
  tabKey: string;
  target: PrTarget;
  pr: PullRequestSummary;
  /** Set for a PR reviewed from its link — the repository label and clone URL it carries. */
  session: LinkPrSession | null;
}) {
  const t = useT();
  const projectId = targetProjectId(target);
  const bucket = targetKey(target);
  // What this document *addresses*, as opposed to the bucket it reads from: a link review's bucket
  // is its whole workspace, shared with every other repository reached by link.
  const prKey = targetPrKey(target, pr.id);
  const linkOnly = target.kind === "link";
  const linkUrl = target.kind === "link" ? target.url : null;

  const view = useAiPanelStore((s) => s.view[tabKey] ?? EMPTY_VIEW);
  const setView = useCallback((patch: Partial<TabView>) => useAiPanelStore.getState().setView(tabKey, patch), [tabKey]);
  const segment: DocSegment = view.segment ?? "findings";

  const reviewPr = usePrStore((s) => s.reviewPr);
  const reviewLevel = usePrStore((s) => s.reviewLevel);
  const setReviewLevel = usePrStore((s) => s.setReviewLevel);
  const postReview = usePrStore((s) => s.postReview);
  const actOnPr = usePrStore((s) => s.actOnPr);
  const posting = usePrStore((s) => s.postingByPr[prKey] ?? false);
  const prActionBusy = usePrStore((s) => s.prActionBusy[prKey] ?? null);
  const merging = usePrStore((s) => s.mergingByPr[prKey] ?? false);
  const mergePr = usePrStore((s) => s.mergePr);
  const decision = usePrStore((s) => s.decisionByPr[prKey] ?? "none");
  const loadPrDecision = usePrStore((s) => s.loadPrDecision);
  const refreshPr = usePrStore((s) => s.refreshPr);

  // The workspace this review belongs to — the one holding the repository, not the one on screen:
  // everything downstream of it (the watchlist row, what a comment card starts) outlives the render.
  const projectWorkspaceId = useWorkspaceStore((s) => (projectId ? s.workspaceOfProject(projectId) : null));
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const watchWorkspaceId = target.kind === "link" ? target.workspaceId : (projectWorkspaceId ?? activeWorkspaceId);

  const resolutions = useResolutionsStore((s) =>
    projectId ? (s.byProject[projectId] ?? EMPTY_RESOLUTIONS) : EMPTY_RESOLUTIONS,
  );
  const loadResolutions = useResolutionsStore((s) => s.load);
  useEffect(() => {
    if (projectId) void loadResolutions(projectId);
  }, [projectId, loadResolutions]);

  // ── Runs ────────────────────────────────────────────────────────────────────────────────────
  const loadJobs = useJobsStore((s) => s.load);
  useEffect(() => {
    void loadJobs(bucket);
  }, [bucket, loadJobs]);
  const jobs = useJobsStore((s) => s.byProject[bucket] ?? EMPTY_JOBS);
  // Newest first, like the bucket. A link bucket holds every repository reached by link, so the
  // URL identifies this PR there; in a project bucket the number does.
  const runs = useMemo(
    () =>
      jobs.filter(
        (j) =>
          j.kind === "pr-review" && (linkUrl !== null ? jobPrUrl(j) === linkUrl : j.meta.prId === pr.id && jobPrUrl(j) === null),
      ),
    [jobs, linkUrl, pr.id],
  );
  const runningJob = runs.find((j) => j.status === "running") ?? null;
  const doneRuns = useMemo(() => runs.filter((j) => j.status === "done"), [runs]);
  const reviews = useMemo(() => doneRuns.filter((j) => !runNote(j)), [doneRuns]);
  const pinned = view.runId ? (reviews.find((j) => j.id === view.runId) ?? null) : null;
  const displayJob = pinned ?? reviews[0] ?? null;
  const previousReview = pinned ? null : (reviews[1] ?? null);
  // The newest run that did not produce a review, when it is newer than the one on screen: a failure,
  // a stop, or an answer like "nothing changed" — said above the review, never instead of it.
  const newestSettled = runs.find((j) => j.status !== "running") ?? null;
  const settledAfter =
    !pinned && newestSettled && newestSettled !== displayJob && (!displayJob || newestSettled.createdAt > displayJob.createdAt)
      ? newestSettled
      : null;
  const settledNote = settledAfter?.status === "done" ? runNote(settledAfter) : null;
  const queued = useIsQueued(runningJob?.id);

  // Rows past the first page arrive without their text; the ones this document reads fetch their own.
  const hydrateResult = useJobsStore((s) => s.hydrateResult);
  useEffect(() => {
    for (const job of [displayJob, previousReview, settledAfter]) {
      if (job && job.status === "done" && job.result === null) void hydrateResult(job.projectId, job.id);
    }
  }, [displayJob, previousReview, settledAfter, hydrateResult]);

  const hydrating = displayJob !== null && displayJob.result === null;
  const reviewText = displayJob?.result ?? null;
  const parsed = useMemo(() => (reviewText ? parseAnalysis(reviewText) : null), [reviewText]);
  const findings = parsed?.findings ?? EMPTY_FINDINGS;
  const report = useMemo(() => splitReportSummary(parsed?.summary ?? ""), [parsed?.summary]);

  const iterations = useMemo<RunChoice[]>(() => {
    const oldestFirst = [...reviews].reverse();
    return oldestFirst
      .map((job, at) => ({
        id: job.id,
        label: t("doc.reviewN", { n: at + 1 }),
        detail: [
          relativeTime(job.createdAt, t),
          typeof job.meta.level === "string" ? t(`pr.level.${job.meta.level}` as never) : null,
        ]
          .filter(Boolean)
          .join(" · "),
      }))
      .reverse();
  }, [reviews, t]);
  const displayNumber = displayJob ? iterations.length - iterations.findIndex((run) => run.id === displayJob.id) : 0;

  // ── The reviewer's memory of this PR ───────────────────────────────────────────────────────
  // Which findings earlier iterations closed, and the scope and depth this run ran at. Only a
  // project-backed review keeps memory (a link session has no run to save).
  const [runMemory, setRunMemory] = useState<SummaryMemory | null>(null);
  /** What the run's meta says beyond the summary's memory. */
  const [runFacts, setRunFacts] = useState<RunFacts>(NO_RUN_FACTS);
  const runId = displayJob?.id ?? null;
  const memoryReqRef = useRef(0);
  const loadRunMemory = useCallback(async () => {
    const token = ++memoryReqRef.current;
    // A link review keeps memory too (by repository); one saved before it did simply has no run,
    // and reads as null — the session-only behaviour below.
    if (!runId) {
      setRunMemory(null);
      setRunFacts(NO_RUN_FACTS);
      return;
    }
    try {
      const run = await getReviewRun(runId);
      if (!run || memoryReqRef.current !== token) return;
      setRunMemory(summaryMemoryOf(run));
      let meta: Record<string, unknown> | null = null;
      try {
        meta = JSON.parse(run.meta) as Record<string, unknown>;
      } catch {
        meta = null;
      }
      setRunFacts({
        runId,
        incomplete: meta?.incomplete === true,
        approval: recordedApproval(meta),
        head: reviewedHead(meta),
      });
    } catch {
      // The summary simply loses its "already fixed" half — never a reason to break the review.
    }
  }, [runId]);
  useEffect(() => {
    setRunMemory(null);
    void loadRunMemory();
  }, [loadRunMemory]);
  /** A link review with no saved run (one made before link reviews kept memory): what it published
   * is only known for this session. Every other review reads it from its memory. */
  const sessionOnly = linkOnly && runMemory === null;

  const marks = useMemo(() => {
    const map = new Map<string, FindingMark>();
    for (const f of runMemory?.all ?? []) {
      map.set(f.id, {
        estado: f.estado,
        motivo: f.motivo_descarte,
        // What the PR's own threads said: a state taken from them, or a verdict offered to apply.
        syncedVia: f.sincronizado_desde_hilo ? (f.sincronizado_via ?? "texto") : null,
        prVerdict: f.veredicto_pr ?? null,
        posted: f.thread_id != null,
        publishedNow: runMemory !== null && runMemory.iter > 0 && f.publicado_en_iter === runMemory.iter,
      });
    }
    return map;
  }, [runMemory]);
  /** The findings that still stand: what the gate judges, what gets published, what the summary
   * counts. Rejected ones stay in the list (dimmed, undoable) but stop counting. */
  const activeFindings = useMemo(() => findings.filter((f) => !isDiscarded(marks.get(f.id))), [findings, marks]);
  const activeParsed = useMemo(() => (parsed ? { ...parsed, findings: activeFindings } : null), [parsed, activeFindings]);

  /** On a re-review, which findings are new and which the review before already reported. */
  const deltas = useMemo(() => {
    const map = new Map<string, "new" | "kept">();
    if (!runMemory || runMemory.iter < 2) return map;
    for (const f of runMemory.all) {
      if (f.delta === "nuevo") map.set(f.id, "new");
      else if (f.delta === "persiste") map.set(f.id, "kept");
    }
    return map;
  }, [runMemory]);

  // ── Filtering the list ───────────────────────────────────────────────────────────────────
  // A view only: what is published, counted and gated is never what happens to be on screen.
  const findingFilter = view.findingFilter ?? EMPTY_FILTER;
  const filterOn = (findingFilter.severities?.length ?? 0) > 0 || Boolean(findingFilter.file) || Boolean(findingFilter.delta) || Boolean(findingFilter.query?.trim());
  const shown = useMemo(() => {
    if (!filterOn) return findings;
    const query = findingFilter.query?.trim().toLowerCase() ?? "";
    return findings.filter(
      (f) =>
        (!findingFilter.severities?.length || findingFilter.severities.includes(f.severityLabel)) &&
        (!findingFilter.file || f.location?.file === findingFilter.file) &&
        (!findingFilter.delta || deltas.get(f.id) === findingFilter.delta) &&
        (!query ||
          [f.id, f.category, f.subtitle, f.why, f.suggestion, f.location?.file ?? ""].some((s) => s.toLowerCase().includes(query))),
    );
  }, [findings, findingFilter, filterOn, deltas]);
  const commentEdits = view.commentEdits ?? EMPTY_EDITS;
  const [editingComment, setEditingComment] = useState<string | null>(null);
  const fileOptions = useMemo(
    () => [...new Set(findings.map((f) => f.location?.file).filter((f): f is string => Boolean(f)))].sort(),
    [findings],
  );

  // ── What a first review would cost ───────────────────────────────────────────────────────
  // Measured from the refs on disk (no fetch), for the level picked — so "ultra" on a big PR is a
  // choice made knowing its price. Only for a project review with nothing on screen yet.
  const [preview, setPreview] = useState<ReviewPreview | null>(null);
  const wantsPreview = target.kind === "project" && reviews.length === 0 && !runningJob;
  useEffect(() => {
    if (!wantsPreview || !projectId) {
      setPreview(null);
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      previewPrReview(projectId, pr.id, reviewLevel)
        .then((next) => {
          if (live) setPreview(next);
        })
        .catch(() => {
          if (live) setPreview(null);
        });
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [wantsPreview, projectId, pr.id, reviewLevel]);

  // What changed since the review before this one, counted over what still stands so the numbers
  // match the list. Only a review with memory keeps its finding ids stable across iterations (the
  // memory reconciles them), so only there is the comparison honest.
  const change = useMemo(() => {
    if (deltas.size === 0 || !runMemory) return null;
    const count = (kind: "new" | "kept") => activeFindings.filter((f) => deltas.get(f.id) === kind).length;
    return { added: count("new"), kept: count("kept"), resolved: runMemory.resolved.filter((f) => f.resuelto_en_iter === runMemory.iter).length };
  }, [deltas, runMemory, activeFindings]);
  const resolvedList = useMemo(
    () =>
      [...(runMemory?.resolved ?? [])]
        .sort((a, b) => (b.resuelto_en_iter ?? 0) - (a.resuelto_en_iter ?? 0))
        .map((f) => ({ id: f.id, title: f.subtitulo, file: f.archivo, how: f.resolucion ?? null })),
    [runMemory],
  );

  // ── Selection for publishing ──────────────────────────────────────────────────────────────
  const deselected = view.deselected ?? EMPTY_FLAGS;
  const selecting = Boolean(view.selecting) && !pinned && !runningJob;
  const includeSummary = view.includeSummary ?? true;
  const postedRun = usePrStore((s) => (displayJob ? (s.postedByPr[postedKey(prKey, displayJob.id)] ?? false) : false));
  const postedFindings = usePrStore((s) =>
    displayJob ? (s.postedFindingsByRun[postedKey(prKey, displayJob.id)] ?? EMPTY_IDS) : EMPTY_IDS,
  );
  // What this very review already put on the pull request: offered again, a finding opened a moment
  // ago would get a "sigue presente" reply on its own new thread. A review with memory reads it from
  // there; a link review saved without one keeps the ids that landed this session.
  const publishable = useMemo(
    () =>
      activeFindings.filter((f) => (sessionOnly ? !postedFindings.includes(f.id) : !marks.get(f.id)?.publishedNow)),
    [activeFindings, sessionOnly, postedFindings, marks],
  );
  const chosen = publishable.filter((f) => !deselected[f.id]);
  // What is left to publish: a project review knows per finding (its memory has the thread); a
  // link review knows what landed this session, and whether the whole run went out.
  const unpublished = sessionOnly
    ? postedRun
      ? 0
      : activeFindings.filter((f) => !postedFindings.includes(f.id)).length
    : activeFindings.filter((f) => !marks.get(f.id)?.posted).length;
  // Nothing left to publish: every finding is on the PR, or this run was published. A clean run
  // that has not been published still offers its summary — the one thing worth posting then.
  const nothingLeft = unpublished === 0 && (postedRun || activeFindings.length > 0);

  // ── Discarding a finding ──────────────────────────────────────────────────────────────────
  const [discardingId, setDiscardingId] = useState<string | null>(null);
  const discardFinding = async (findingId: string, estado: string, opts: DiscardOptions) => {
    if (!displayJob || (!projectId && target.kind !== "link")) return;
    setDiscardingId(findingId);
    try {
      const outcome =
        target.kind === "link"
          ? await discardPrLinkFinding(
              target.url,
              target.workspaceId,
              displayJob.id,
              findingId,
              estado,
              opts.motivo || undefined,
              opts.scopeRepo,
              opts.notifyHost,
            )
          : await discardPrFinding(
              projectId ?? "",
              pr.id,
              displayJob.id,
              findingId,
              estado,
              opts.motivo || undefined,
              opts.scopeRepo,
              opts.notifyHost,
            );
      // Publishing something just called a non-defect is exactly what the mark is meant to
      // prevent, so the selection follows the ruling.
      const next = { ...deselected };
      if (estado === "abierto") delete next[findingId];
      else next[findingId] = true;
      setView({ deselected: next });
      if (outcome.host_error) pushErrorToast(t("finding.discardHostFailed", { error: outcome.host_error }));
      else if (outcome.rule_added) useToastStore.getState().pushToast(t("finding.discardRuleAdded"), "success");
      else if (outcome.host_notified) useToastStore.getState().pushToast(t("finding.discardHostNotified"), "success");
      await loadRunMemory();
      // The only way another client (a paired phone) hears about the ruling.
      if (projectId) notifyStateChange("reviews", projectId);
    } catch (e) {
      pushErrorToast(String(e));
    } finally {
      setDiscardingId(null);
    }
  };

  const runReview = (level?: ReviewLevel, force = false) =>
    reviewPr(target, pr, { level, force, session });

  const publish = async () => {
    if (!activeParsed || !displayJob) return;
    if (chosen.length === 0 && !includeSummary) return;
    const confirmKey = chosen.length === 0 ? "pr.confirmPostSummaryOnly" : CONFIRM_POST_KEYS[pr.provider];
    if (!(await confirmAction(t(confirmKey, { id: pr.id, n: chosen.length }), false))) return;
    const items = chosen.map((f) => ({
      // The id is what finds the finding's own thread — two findings of one category in one file
      // used to land on the first one's.
      id: f.id,
      file: f.location?.file ?? null,
      category: f.category,
      // What the human rewrote, when they did; otherwise the finding in this host's terms (a
      // replacement becomes a one-click suggestion where the host has them).
      content: commentEdits[f.id]?.trim() || formatFindingAsComment(f, pr.provider),
      location: f.location,
    }));
    // `chosen`, not every finding: the summary describes what actually gets posted — plus what the
    // memory says this PR already closed.
    const summaryBody = includeSummary
      ? formatSummaryComment(activeParsed, new Date().toISOString().slice(0, 10), chosen, runMemory)
      : null;
    let outcome: PublishOutcome;
    try {
      outcome = await postReview(target, pr.id, displayJob.id, items, includeSummary, summaryBody);
    } catch {
      return; // Nothing could even be attempted (no token, no host) — already said by the store.
    }
    // Said exactly as it happened. A partial publish is not a failed one: what landed is on the pull
    // request and in the memory, and the choosing stays open with only the rest left to send — the
    // landed ones drop out of it, and so does a summary that already went.
    const tally = tallyPublish(outcome);
    const landed = tally.opened + tally.followedUp + (outcome.summary_posted ? 1 : 0);
    if (tally.failed === 0) {
      useToastStore
        .getState()
        .pushToast(
          tally.fallback > 0
            ? t("pr.publishedFallback", { n: tally.fallback })
            : outcome.summary_updated
              ? t("pr.summaryUpdated")
              : t("pr.publishedAll"),
          "success",
        );
      setView({ selecting: false, commentEdits: {} });
    } else if (landed > 0) {
      pushErrorToast(t("pr.publishPartial", { ok: landed, failed: tally.failed, error: tally.firstError ?? "" }));
      setView({ selecting: true, ...(outcome.summary_posted ? { includeSummary: false } : {}) });
    } else {
      pushErrorToast(t("pr.publishFailed", { error: tally.firstError ?? "" }));
    }
    if (tally.warning) pushErrorToast(t("pr.publishWarning", { error: tally.warning }));
    // Posting gives each finding its thread, and the thread is what a later "false positive" replies on.
    await loadRunMemory();
  };

  // ── Deciding ──────────────────────────────────────────────────────────────────────────────
  useEffect(() => {
    void loadPrDecision(target, pr.id);
    // `target` is rebuilt by the caller; what matters is the pull request it addresses.
  }, [loadPrDecision, prKey]);
  const prClosed = pr.status === "merged" || pr.status === "closed";
  const commentOnDecide = view.commentOnDecide ?? true;
  const willComment = commentOnDecide && Boolean(parsed) && Boolean(displayJob);

  // Read when the merge step opens, never before: two host requests nobody needs until then.
  const loadMerge = useCallback(
    () => loadMergeOptions(target, pr.id),
    // `target` is rebuilt by the caller; what matters is the pull request it addresses.
    [prKey],
  );

  const doPrAction = (action: "approve" | "request_changes" | "close") => {
    const note =
      willComment && displayJob
        ? {
            runId: displayJob.id,
            body: formatDecisionComment(
              action,
              new Date().toISOString().slice(0, 10),
              activeParsed,
              runMemory,
              // What was fixed from here since the review ran: corrected, not accepted.
              activeFindings.filter((f) => resolutions[`job:${displayJob.id}:${f.id}`]).map((f) => f.id),
            ),
          }
        : null;
    void actOnPr(target, pr.id, action, note);
  };
  const decide = async (action: "approve" | "request_changes" | "close") => {
    if (action === "approve") {
      const warning = await unreviewedWarning();
      if (warning && !(await confirmAction(warning, false, t("pr.approveAnyway")))) return;
    }
    doPrAction(action);
  };

  // ── Approving because the review passed ───────────────────────────────────────────────────
  // Its own action rather than the decision menu's approve: that one is a decision the human takes
  // whatever the review said; this one is offered only when the latest review's gate passed —
  // conclusively, on a complete review — and records in that run's memory who approved. Nothing is
  // published with it: approving and commenting are separate acts.
  const gatePassed = useMemo(
    () => computeQualityGatePassed(activeFindings, runMemory?.gatePolicy),
    [activeFindings, runMemory?.gatePolicy],
  );
  const approvalBlock =
    displayJob && parsed && !hydrating
      ? approvalBlocker({
          gatePassed,
          inconclusive: isGateInconclusive(reviewText),
          incomplete: runFacts.incomplete,
          prStatus: pr.status,
          decision,
          stale: Boolean(pinned) || Boolean(runningJob),
        })
      : "stale";
  const [approvalAsking, setApprovalAsking] = useState(false);
  const approveFromReview = async () => {
    if (!displayJob) return;
    const runIdNow = displayJob.id;
    setApprovalAsking(true);
    let account: string | null;
    let warning: string | null;
    try {
      // Asked right before the confirmation, never cached: the account is what the person is
      // agreeing to approve as, and a token can be swapped in Settings at any moment.
      [account, warning] = await Promise.all([approvalAccount(target), unreviewedWarning()]);
    } catch (e) {
      pushErrorToast(describeApprovalError(String(e), t));
      return;
    } finally {
      setApprovalAsking(false);
    }
    const message = t("pr.approveFromReviewConfirm", {
      id: String(pr.id),
      title: pr.title,
      account: account ?? t("pr.approveAccountUnknown"),
    });
    const asked = warning ? `${warning} ${message}` : message;
    if (!(await confirmAction(asked, false, t(warning ? "pr.approveAnyway" : "pr.approveFromReviewConfirmButton")))) return;
    const ok = await actOnPr(target, pr.id, "approve", null, { runId: runIdNow, account });
    // The run's meta now names who approved; read it back so the header says so.
    if (ok) await loadRunMemory();
  };

  // ── Waiting on me ─────────────────────────────────────────────────────────────────────────
  // Kept on the "needs you" list for as long as it waits on me, written on every look so the
  // snapshot stays current, and reconciled against the host so a settled PR leaves by itself.
  useEffect(() => {
    if (!watchWorkspaceId) return;
    const watch = usePrWatchStore.getState();
    if (prClosed || decision === "approved") {
      watch.untrack(watchWorkspaceId, prKey);
      return;
    }
    watch.track({
      key: prKey,
      kind: target.kind,
      projectId: target.kind === "project" ? target.projectId : undefined,
      url: target.kind === "link" ? target.url : undefined,
      cloneUrl: session?.cloneUrl,
      workspaceId: watchWorkspaceId,
      prId: pr.id,
      title: pr.title,
      repoLabel: session?.repoLabel ?? "",
      pr,
      decision: decision === "changes_requested" ? "changes_requested" : "none",
      reviewed: Boolean(displayJob),
      at: Date.now(),
    });
    // The snapshot only needs rewriting when one of the things it holds changes.
  }, [prKey, watchWorkspaceId, pr.status, pr.title, decision, prClosed, Boolean(displayJob)]);

  // ── The conversation on the host ──────────────────────────────────────────────────────────
  // Refetched every time the PR is opened rather than cached: it changes outside CodeFlow.
  const [threads, setThreads] = useState<PrCommentThread[]>([]);
  const [threadsLoading, setThreadsLoading] = useState(true);
  const threadsReqRef = useRef(0);
  const loadThreads = useCallback(() => {
    const token = ++threadsReqRef.current;
    setThreadsLoading(true);
    return listCommentThreads(target, pr.id)
      .then((list) => {
        if (threadsReqRef.current === token) setThreads(list);
      })
      .catch(() => {
        if (threadsReqRef.current === token) setThreads([]);
      })
      .finally(() => {
        if (threadsReqRef.current === token) setThreadsLoading(false);
      });
  }, [prKey]);
  useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const resolveThread = async (threadId: number, reply: { body: string | null; wontFix: boolean }) => {
    try {
      const outcome = await resolveCommentThread(target, pr.id, threadId, reply);
      if (outcome.resolved) {
        setThreads((list) => list.filter((thread) => thread.id !== threadId));
        useToastStore.getState().pushToast(t(outcome.replied ? "pr.threadRepliedAndResolved" : "pr.threadResolved"), "success");
      } else {
        pushErrorToast(
          outcome.replied ? t("pr.threadRepliedNotResolved", { error: outcome.error ?? "" }) : (outcome.error ?? t("pr.threadNotResolved")),
        );
      }
      return outcome;
    } catch (e) {
      pushErrorToast(String(e));
      return null;
    }
  };

  // The document's own scroll box — also how the checks tell whether this document is the one on
  // screen (the assistant keeps a few mounted but hidden).
  const scrollRef = useRef<HTMLDivElement>(null);
  const checks = usePrChecks(target, pr.id, prKey, scrollRef);

  // ── Did the review read what is there now ─────────────────────────────────────────────────
  // The checks already name the PR's head commit, and are re-read on focus and by ↻.
  const reviewedSha = runFacts.runId === runId ? runFacts.head : null;
  const headSha = checks.data?.head_sha ?? null;
  const freshness =
    prClosed || pinned || runningJob ? null : reviewFreshness({ reviewed: reviewedSha, head: headSha, failed: checks.error !== null });
  // A run that just ended read a newer head than the one last seen here: ask again before saying
  // anything, or the review that caught up would open by calling itself out of date.
  const [recheckingHead, setRecheckingHead] = useState(false);
  const wasRunning = useRef(false);
  const isRunning = runningJob !== null;
  const reloadChecks = checks.reload;
  useEffect(() => {
    if (wasRunning.current && !isRunning) {
      setRecheckingHead(true);
      void reloadChecks().finally(() => setRecheckingHead(false));
    }
    wasRunning.current = isRunning;
  }, [isRunning, reloadChecks]);
  /** Asked of the host right before approving, never read off the screen: a teammate can push while
   * this document is open. */
  const unreviewedWarning = async (): Promise<string | null> => {
    if (!reviewedSha) return null;
    const now = await checks.reload();
    if (!now) return t("pr.approveUnknownHead");
    return now.head_sha && !sameCommit(now.head_sha, reviewedSha) ? t("pr.approveUnreviewed") : null;
  };

  // Everything this document reads from the host, re-read at once: the PR, your decision, the open
  // conversation and the checks — one question ("what does it look like now"), stale together.
  const [refreshing, setRefreshing] = useState(false);
  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshPr(target, pr.id), loadPrDecision(target, pr.id), loadThreads(), checks.reload()]);
    } finally {
      setRefreshing(false);
    }
  };

  // Where the work this document starts leads back to: this PR's tab.
  const docTarget: NotificationTarget | undefined = projectId
    ? { openAiPanel: true, projectId, select: { kind: "pullRequest", id: `${projectId}::${pr.id}` } }
    : displayJob
      ? { openAiPanel: true, select: { kind: "job", id: displayJob.id } }
      : undefined;

  const openLocation = projectId
    ? (file: string, line: number) => {
        const workspace = useWorkspaceStore.getState();
        // A tab can show another repository's PR; the file to open is that repository's.
        if (workspace.activeProjectId !== projectId) workspace.setActiveProject(projectId);
        useUiStore.getState().openInEditor(file, line);
      }
    : undefined;

  // ── Layout ────────────────────────────────────────────────────────────────────────────────
  const width = useElementWidth(scrollRef);
  // Restored once, saved on the way out — never per scroll event, which would re-render on every
  // frame of a scroll.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && view.scroll) el.scrollTop = view.scroll;
    return () => {
      const top = scrollRef.current?.scrollTop;
      if (top !== undefined) useAiPanelStore.getState().setView(tabKey, { scroll: top });
    };
  }, [tabKey]);

  const split = segment === "findings" && width >= SPLIT_MIN_WIDTH && findings.length > 0 && !hydrating;
  const height = useElementHeight(scrollRef);
  const fixSelection = useFixSelection({
    tabKey,
    projectId: projectId ?? null,
    prSourceBranch: pr.source_branch,
    findings: activeFindings,
    keyOf: (finding) => (displayJob ? `job:${displayJob.id}:${finding.id}` : ""),
    available: displayJob !== null && !pinned && !runningJob && !hydrating && !selecting,
  });
  const picked = shown.find((f) => f.id === view.picked) ?? shown[0] ?? null;
  const [fixpackCopied, copyFixpack] = useCopy();
  const [linkCopied, copyLink] = useCopy();

  const detailOf = (finding: AnalysisFinding) => (
    <FindingDetail
      key={finding.id}
      finding={finding}
      projectId={projectId}
      prSourceBranch={pr.source_branch}
      resolutionKey={displayJob ? `job:${displayJob.id}:${finding.id}` : undefined}
      mark={marks.get(finding.id) ?? null}
      onOpenLocation={openLocation}
      // Only a review with a saved run can record the ruling — every project review, and a link
      // review since link reviews keep memory; an older one would take the click and forget it.
      onDiscard={
        (projectId || (linkOnly && runMemory !== null)) && displayJob && !pinned
          ? (estado: string, opts: DiscardOptions) => void discardFinding(finding.id, estado, opts)
          : undefined
      }
      discarding={discardingId === finding.id}
    />
  );

  const selectBox = (finding: AnalysisFinding) =>
    selecting ? (
      <span className="mt-2 shrink-0" title={t("pr.selectToPost")}>
        {isDiscarded(marks.get(finding.id)) ? (
          <span className="block h-3.5 w-3.5" />
        ) : !publishable.includes(finding) ? (
          <span title={t("pr.publishedThisRun")} className="block">
            <Check size={14} className="text-[var(--cf-success)]" />
          </span>
        ) : (
          <span className="flex flex-col items-center gap-1">
            <Checkbox
              checked={!deselected[finding.id]}
              onChange={() => {
                const next = { ...deselected };
                if (next[finding.id]) delete next[finding.id];
                else next[finding.id] = true;
                setView({ deselected: next });
              }}
            />
            <Tooltip label={t("doc.editComment")}>
              <button
                onClick={() => setEditingComment((id) => (id === finding.id ? null : finding.id))}
                aria-label={t("doc.editComment")}
                aria-pressed={editingComment === finding.id}
                className={iconButtonClass({
                  size: "xs",
                  className: commentEdits[finding.id] ? "text-[var(--cf-accent)]" : undefined,
                })}
              >
                <PencilLine size={12} />
              </button>
            </Tooltip>
          </span>
        )}
      </span>
    ) : null;

  /** The comment a finding will be published as, open for rewriting — while choosing what to publish. */
  const commentEditor = (finding: AnalysisFinding) =>
    selecting && editingComment === finding.id ? (
      <div className="space-y-1 px-3.5 pb-2">
        <textarea
          data-ai-input
          value={commentEdits[finding.id] ?? formatFindingAsComment(finding, pr.provider)}
          onChange={(e) => setView({ commentEdits: { ...commentEdits, [finding.id]: e.target.value } })}
          rows={8}
          autoFocus
          className={textAreaClass}
        />
        <div className="flex items-center justify-end gap-1.5">
          {commentEdits[finding.id] !== undefined && (
            <button
              onClick={() => {
                const { [finding.id]: _dropped, ...rest } = commentEdits;
                setView({ commentEdits: rest });
              }}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {t("doc.restoreComment")}
            </button>
          )}
          <button onClick={() => setEditingComment(null)} className={buttonClass({ variant: "secondary", size: "sm" })}>
            <Check size={13} />
            {t("common.close")}
          </button>
        </div>
      </div>
    ) : null;

  /** What the list shows, as the one value its menu holds. */
  const showing = findingFilter.delta
    ? `delta:${findingFilter.delta}`
    : findingFilter.file
      ? `file:${findingFilter.file}`
      : findingFilter.severities?.length
        ? `severity:${findingFilter.severities[0]}`
        : "";
  const show = (value: string) => {
    const [kind, ...rest] = value.split(":");
    const what = rest.join(":");
    setView({
      detailOpen: false,
      findingFilter: {
        query: findingFilter.query,
        ...(kind === "delta" ? { delta: what as "new" | "kept" } : kind === "file" ? { file: what } : kind === "severity" ? { severities: [what] } : {}),
      },
    });
  };
  const groupBy = view.groupBy ?? "severity";
  const showOptions: SelectItems = [
    { value: "", label: t("doc.showAll") },
    ...(deltas.size > 0
      ? [{ label: t("doc.showState"), options: [{ value: "delta:new", label: t("doc.stateNew") }, { value: "delta:kept", label: t("doc.stateKept") }] }]
      : []),
    {
      label: t("doc.showSeverity"),
      options: SEVERITY_LABELS.map((label) => ({ label, n: findings.filter((f) => f.severityLabel === label).length }))
        .filter(({ n }) => n > 0)
        .map(({ label, n }) => ({ value: `severity:${label}`, label: `${label} (${n})` })),
    },
    ...(fileOptions.length > 1 ? [{ label: t("doc.showFile"), options: fileOptions.map((file) => ({ value: `file:${file}`, label: file })) }] : []),
  ];
  /** What to show, how to group it and a search — only once the list is long enough to need them. */
  const filterBar =
    findings.length >= FILTER_MIN_FINDINGS ? (
      <div className="flex flex-wrap items-center gap-1.5">
        <Select size="compact" style={{ width: "auto" }} className="max-w-[14rem]" value={showing} onChange={show} options={showOptions} ariaLabel={t("doc.show")} />
        <Select
          size="compact"
          style={{ width: "auto" }}
          value={groupBy}
          onChange={(by) => setView({ groupBy: by as "severity" | "file" })}
          options={[
            { value: "severity", label: t("doc.bySeverity") },
            { value: "file", label: t("doc.byFile") },
          ]}
          ariaLabel={t("doc.groupBy")}
        />
        <label className="flex h-[26px] min-w-[8rem] flex-1 items-center gap-1.5 rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2 text-[12px] focus-within:border-[var(--cf-accent)]">
          <Search size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
          <input
            value={findingFilter.query ?? ""}
            onChange={(e) => setView({ findingFilter: { ...findingFilter, query: e.target.value } })}
            placeholder={t("doc.filterSearch")}
            aria-label={t("doc.filterSearch")}
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-faint)]"
          />
        </label>
        {filterOn && (
          <>
            <span className="text-[11px] tabular-nums text-[var(--cf-text-faint)]">
              {t("doc.filterShown", { n: shown.length, total: findings.length })}
            </span>
            <Tooltip label={t("doc.filterClear")}>
              <button onClick={() => setView({ findingFilter: {} })} aria-label={t("doc.filterClear")} className={iconButtonClass({ size: "xs" })}>
                <X size={12} />
              </button>
            </Tooltip>
          </>
        )}
      </div>
    ) : null;

  /** Reading one finding in a narrow panel: it has the whole of it, and what sits above waits. */
  const readingOne = !split && Boolean(view.detailOpen) && !selecting && picked !== null;

  const findingsBody = (() => {
    if (!displayJob) {
      if (runningJob) return null;
      return <p className="px-1 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("doc.noReviewYet")}</p>;
    }
    if (hydrating) {
      return (
        <p className="flex items-center justify-center gap-1.5 py-6 text-[12px] text-[var(--cf-text-muted)]">
          <Loader2 size={13} className="animate-spin" />
          {t("doc.loadingReview")}
        </p>
      );
    }
    if (findings.length === 0) {
      return (
        <p className="mx-3 flex items-center gap-2 text-[12px] text-[var(--cf-text)]">
          <CheckCheck size={14} className="shrink-0 text-[var(--cf-success)]" />
          {resolvedList.length > 0 ? t("pr.allResolved", { n: resolvedList.length }) : t("analyze.noFindings")}
        </p>
      );
    }
    if (shown.length === 0) {
      return <p className="px-1 py-6 text-center text-[12px] text-[var(--cf-text-faint)]">{t("doc.filterNone")}</p>;
    }
    return (
      <FindingsPane
        findings={shown}
        groupBy={groupBy}
        split={split}
        height={height}
        picked={picked}
        open={readingOne}
        setView={setView}
        selection={fixSelection}
        marks={marks}
        deltas={deltas}
        stale={Boolean(runningJob)}
        leading={selecting ? selectBox : undefined}
        below={commentEditor}
        detail={detailOf}
      />
    );
  })();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DocHeader
        tabs={
          <SegmentBar
            layoutId={`doc-segment-${tabKey}`}
            value={segment}
            onChange={(next) => setView({ segment: next })}
            segments={[
              { id: "findings", label: t("doc.findings"), count: displayJob && !hydrating ? activeFindings.length : null },
              ...(resolvedList.length > 0 || segment === "resolved"
                ? [{ id: "resolved" as const, label: t("doc.resolved"), count: resolvedList.length }]
                : []),
              { id: "comments", label: t("doc.comments"), count: threadsLoading ? null : threads.length },
            ]}
          />
        }
      >
        <div className="flex items-start gap-1">
          <p className="min-w-0 flex-1 pt-0.5 text-[14px] font-semibold leading-snug">
            <span className="mr-1.5 font-mono text-[12px] font-medium tabular-nums text-[var(--cf-text-faint)]">#{pr.id}</span>
            <span className="select-text">{pr.title}</span>
          </p>
          <Tooltip label={t("pr.refreshAllHint")}>
            <button
              onClick={() => void refreshAll()}
              disabled={refreshing}
              aria-label={t("pr.refreshAllHint")}
              className={iconButtonClass({ size: "sm" })}
            >
              <RefreshCw size={15} className={refreshing ? "animate-spin" : undefined} />
            </button>
          </Tooltip>
          <Tooltip label={linkCopied ? t("sidebar.prLinkCopied") : t("sidebar.prCopyLink")}>
            <button
              onClick={() => copyLink(pr.url)}
              aria-label={t("sidebar.prCopyLink")}
              className={iconButtonClass({ size: "sm" })}
            >
              {linkCopied ? <Check size={15} className="text-[var(--cf-success)]" /> : <Link2 size={15} />}
            </button>
          </Tooltip>
          <Tooltip label={t(VIEW_ON_KEYS[pr.provider])}>
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer"
              aria-label={t(VIEW_ON_KEYS[pr.provider])}
              className={iconButtonClass({ size: "sm" })}
            >
              <ExternalLink size={15} />
            </a>
          </Tooltip>
        </div>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-[var(--cf-text-faint)]">
          <PrStateChip status={pr.status} decision={decision} />
          <span>@{pr.author}</span>
          <span aria-hidden>·</span>
          <span className="min-w-0 truncate font-mono text-[11px]">
            {pr.source_branch} → {pr.target_branch}
          </span>
          <PrChecksChip
            data={checks.data}
            error={checks.error}
            open={Boolean(view.checksOpen)}
            onToggle={() => setView({ checksOpen: !view.checksOpen })}
          />
          {session && (
            <span className={chipClass("neutral", "min-w-0")}>
              <Link2 size={12} className="shrink-0" />
              <span className="truncate">{session.repoLabel}</span>
            </span>
          )}
          {/* «Hilo»: its ticket and branch, the story and the note it came from. A pull request
              reviewed from a link belongs to no repository here, so it has no thread. */}
          {projectId && <RelatedChips compact target={`pr:${projectId}:${pr.id}`} workspaceId={projectWorkspaceId} hint={{ title: `PR #${pr.id} · ${pr.title}`, url: "" }} />}
        </div>
      </DocHeader>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
        <div className={readingOne && segment === "findings" ? "hidden" : "space-y-2.5 p-3"}>
          {linkOnly && session && <LinkReviewNotice session={session} />}

          {view.checksOpen && checks.data && checks.data.checks.length > 0 && (
            <PrChecksList
              data={checks.data}
              loading={checks.loading}
              onRefresh={() => void checks.reload()}
              projectId={projectId}
              provider={pr.provider}
            />
          )}

          {pinned && (
            <div className="flex items-center gap-2 rounded-lg bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] py-1.5 pl-3 pr-1.5 text-[12px] text-[var(--cf-text)]">
              <span className="min-w-0 flex-1">{t("doc.readOnlyReview", { n: displayNumber })}</span>
              <button onClick={() => setView({ runId: null })} className={buttonClass({ variant: "secondary", size: "sm" })}>
                {t("doc.backToLatest")}
              </button>
            </div>
          )}

          {runningJob && (
            <div className="space-y-1.5">
              {queued && (
                <p className="flex items-center gap-1.5 text-[11px] text-[var(--cf-warning)]">
                  <Loader2 size={12} className="animate-spin" />
                  {queued.holder ? t("assistant.queuedBehind", { holder: queued.holder }) : t("assistant.queuedUnknown")}
                </p>
              )}
              <AiRunLog
                runId={runningJob.id}
                running
                startedAt={runningJob.createdAt}
              />
              {displayJob && segment === "findings" && (
                <p className="px-0.5 text-[11px] text-[var(--cf-text-faint)]">{t("doc.whileRunning", { n: displayNumber })}</p>
              )}
            </div>
          )}

          {!runningJob && settledAfter?.status === "cancelled" && (
            <p className="flex items-center gap-2 rounded-lg border border-dashed border-[var(--cf-border-strong)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">
              <Square size={12} className="shrink-0 fill-current" />
              {t("ai.runStopped")}
            </p>
          )}
          {!runningJob && settledAfter?.status === "error" && settledAfter.error && (
            <div className="space-y-1">
              <AiErrorBanner error={settledAfter.error} compact />
              {displayJob && <p className="px-0.5 text-[11px] text-[var(--cf-text-faint)]">{t("doc.showingEarlier")}</p>}
            </div>
          )}
          {!runningJob && settledNote && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg bg-[var(--cf-hover)] py-1.5 pl-3 pr-1.5 text-[12px] text-[var(--cf-text)]">
              <SkipForward size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
              <p className="min-w-[12rem] flex-1 select-text break-words">
                <InlineMarkdown text={settledNote.text} className="cf-markdown-inline" />
              </p>
              {/* "Same commit, nothing new" is an answer too — and re-running it anyway (another
                  level, after editing the prompts) is the human's call to make. */}
              {settledNote.again && !prClosed && (
                <button onClick={() => runReview(undefined, true)} className={buttonClass({ variant: "secondary", size: "sm" })}>
                  {t("pr.reviewAnyway")}
                </button>
              )}
            </div>
          )}

          {segment === "findings" && displayJob && parsed && !hydrating && (
            <ReviewResult
              report={report}
              open={findings.length === 0}
              change={change}
              showing={findingFilter.delta ?? null}
              onShow={(delta) => show(findingFilter.delta === delta ? "" : `delta:${delta}`)}
              onResolved={() => setView({ segment: "resolved" })}
              badges={
                <>
                  <QualityGateBadges grades={parsed.grades} findings={activeFindings} blocking={runMemory?.gatePolicy} />
                  {runFacts.approval && <ApprovalRecordChip approval={runFacts.approval} />}
                  <RunMenu
                    runs={iterations}
                    current={displayJob.id}
                    latestId={reviews[0]?.id ?? null}
                    onPick={(id) => setView({ runId: id, selecting: false, detailOpen: false })}
                  />
                </>
              }
              freshness={
                freshness && reviewedSha && (
                  <ReviewFreshness
                    freshness={freshness}
                    checking={recheckingHead}
                    reviewed={reviewedSha}
                    head={headSha}
                    loadChanges={projectId ? (head) => getPrChangesSinceReview(projectId, pr, reviewedSha, head) : null}
                    onReview={() => runReview()}
                    onRetry={() => void checks.reload()}
                  />
                )
              }
              footer={
                <>
                  {/* What this run spent — kept with the run, where the global meter can only say
                      "review-pr" without which review it was. */}
                  {runMemory?.cost && (
                    <p className="text-[11px] tabular-nums text-[var(--cf-text-muted)]" title={t("pr.costHint")}>
                      {t("pr.costTitle")}: {runCostLine(runMemory.cost, t)}
                    </p>
                  )}
                  {findings.length > 0 && activeParsed && (
                    <button
                      onClick={() => copyFixpack(buildFixpack(activeParsed, pr.id))}
                      title={t("pr.fixpackHint")}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      {fixpackCopied ? <Check size={13} className="text-[var(--cf-success)]" /> : <Copy size={13} />}
                      {t("pr.fixpack")}
                    </button>
                  )}
                </>
              }
            />
          )}
          {segment === "findings" && displayJob && !hydrating && filterBar}
          {segment === "resolved" && <ResolvedFindings findings={resolvedList} />}

          {segment === "comments" &&
            (threadsLoading ? (
              <PrCommentsSkeleton label={t("pr.loadingComments")} />
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-1">
                  <GroupLabel>{threads.length > 0 ? t("pr.openComments", { n: threads.length }) : t("pr.noComments")}</GroupLabel>
                  <Tooltip label={t("pr.refreshComments")}>
                    <button
                      onClick={() => void loadThreads()}
                      aria-label={t("pr.refreshComments")}
                      className={iconButtonClass({ size: "xs" })}
                    >
                      <RefreshCw size={13} />
                    </button>
                  </Tooltip>
                </div>
                {threads.map((thread) => (
                  <PrCommentCard
                    key={thread.id}
                    thread={thread}
                    projectId={projectId}
                    workspaceId={watchWorkspaceId}
                    prSourceBranch={pr.source_branch}
                    resolutionKey={`pr:${pr.id}:thread:${thread.id}`}
                    draftKey={`reply:${prKey}:${thread.id}`}
                    target={docTarget}
                    onResolveThread={(reply) => resolveThread(thread.id, reply)}
                  />
                ))}
              </div>
            ))}
        </div>
        {segment === "findings" && findingsBody}
      </div>

      {/* One layout for every step — see `ActionBar`: what qualifies the step on the left, its
          primary at the right edge. */}
      <ActionBar>
        {pinned ? (
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--cf-text-muted)]">{t("doc.readOnly")}</span>
            <button onClick={() => setView({ runId: null })} className={buttonClass({ variant: "primary", size: "md" })}>
              {t("doc.backToLatest")}
            </button>
          </div>
        ) : projectId && fixSelection.chosen.length > 0 ? (
          <FixSelectionBar selection={fixSelection} total={activeFindings.length} projectId={projectId} />
        ) : prClosed ? (
          // Nothing left to decide, for anyone: the settled state stands where the decision was.
          <div className="flex justify-end">
            <PrDecisionState status={pr.status} decision={decision} />
          </div>
        ) : selecting ? (
          <div className="flex items-center gap-2">
            <span className="shrink-0 text-[12px] font-semibold tabular-nums">
              {t("doc.selectedOf", { n: chosen.length, total: publishable.length })}
            </span>
            <label className="flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]" title={t("pr.postSummaryHint")}>
              <Checkbox checked={includeSummary} onChange={(value) => setView({ includeSummary: value })} />
              <span className="truncate">{t("pr.postSummary")}</span>
            </label>
            <span className="flex-1" />
            <button onClick={() => setView({ selecting: false })} className={buttonClass({ variant: "ghost", size: "md" })}>
              {t("common.cancel")}
            </button>
            <button
              onClick={() => void publish()}
              disabled={posting || (chosen.length === 0 && !includeSummary)}
              className={buttonClass({ variant: "primary", size: "md" })}
            >
              {posting && <Loader2 size={14} className="animate-spin" />}
              {posting ? t("chat.posting") : t("chat.postToPr")}
            </button>
          </div>
        ) : !displayJob ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="shrink-0 text-[12px] text-[var(--cf-text-muted)]">{t("pr.levelLabel")}</span>
            <ReviewLevelSelector value={reviewLevel} onChange={setReviewLevel} disabled={Boolean(runningJob)} />
            <ReviewEngineTag />
            <ReviewEffortTag disabled={Boolean(runningJob)} />
            {preview && !runningJob && <PreviewEstimate preview={preview} />}
            {/* `ml-auto` keeps it at the right edge when a narrow panel wraps it onto a line of
                its own, instead of letting it fall back under the selector. */}
            <button
              onClick={() => runReview()}
              disabled={Boolean(runningJob)}
              className={buttonClass({ variant: "primary", size: "md", className: "ml-auto" })}
            >
              {runningJob ? <Loader2 size={14} className="animate-spin" /> : <AiGlyph size={14} onFill />}
              {runningJob ? t("chat.reviewing") : t("chat.reviewWithClaude")}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <ReReviewButton disabled={Boolean(runningJob)} level={reviewLevel} onRun={(level) => runReview(level)} />
            <ReviewEngineTag />
            <ReviewEffortTag disabled={Boolean(runningJob)} />
            <span className="flex-1" />
            {/* The title rides on a wrapper: a disabled recipe button takes no pointer events, and
                "already on the pull request" is exactly what the disabled one has to say. */}
            <span className="flex min-w-0" title={nothingLeft ? t(POSTED_KEYS[pr.provider]) : t("doc.publishHint")}>
              <button
                onClick={() => setView({ selecting: true, segment: "findings", detailOpen: false })}
                disabled={Boolean(runningJob) || posting || nothingLeft}
                className={buttonClass({ variant: "secondary", size: "md", className: "min-w-0 !shrink" })}
              >
                {posting ? (
                  <Loader2 size={14} className="shrink-0 animate-spin" />
                ) : nothingLeft ? (
                  <Check size={14} className="shrink-0 text-[var(--cf-success)]" />
                ) : (
                  <MessageSquareShare size={14} className="shrink-0" />
                )}
                <span className="truncate">
                  {unpublished > 0 ? t("doc.publishN", { n: unpublished }) : nothingLeft ? t("doc.published") : t("doc.publish")}
                </span>
              </button>
            </span>
            {!hidesApproval(approvalBlock) && (
              // The title rides on a wrapper for the same reason the publish button's does: a
              // disabled button takes no pointer events, and "why not" is what it has to say.
              <span
                className="flex min-w-0"
                title={
                  approvalBlock === "inconclusive"
                    ? t("pr.approveFromReviewInconclusive")
                    : approvalBlock === "incomplete"
                      ? t("pr.approveFromReviewIncomplete")
                      : t("pr.approveFromReviewHint")
                }
              >
                <button
                  onClick={() => void approveFromReview()}
                  aria-label={t("pr.approveFromReview")}
                  disabled={approvalBlock !== null || prActionBusy !== null || approvalAsking || merging}
                  className={buttonClass({ variant: "secondary", size: "md", className: "min-w-0 !shrink" })}
                >
                  {approvalAsking || prActionBusy === "approve" ? (
                    <Loader2 size={14} className="shrink-0 animate-spin" />
                  ) : (
                    <ShieldCheck size={14} className="shrink-0 text-[var(--cf-success)]" />
                  )}
                  <span className="hidden truncate @[34rem]:inline">{t("pr.approveFromReview")}</span>
                </button>
              </span>
            )}
            {/* Offered after approving too: merging is the step that follows an approval, and the
                approval itself shows in the header's chip and at the top of the menu. */}
            <DecideMenu
              decision={decision}
              busy={prActionBusy ?? (merging ? "merge" : null)}
              willComment={commentOnDecide}
              canComment={Boolean(parsed)}
              onToggleComment={() => setView({ commentOnDecide: !commentOnDecide })}
              onAct={(action) => void decide(action)}
              merge={{
                provider: pr.provider,
                prId: pr.id,
                sourceBranch: pr.source_branch,
                targetBranch: pr.target_branch,
                load: loadMerge,
                onMerge: (choice) => void mergePr(target, pr.id, choice),
              }}
            />
          </div>
        )}
      </ActionBar>
    </div>
  );
}

/** The secondary button's surface, for the two halves of the split button below. */
const SPLIT_HALF =
  "inline-flex h-7 items-center bg-[var(--cf-surface)] text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] transition-colors duration-100 hover:bg-[color-mix(in_oklab,var(--cf-text)_4%,var(--cf-surface))] disabled:pointer-events-none disabled:opacity-45";

/**
 * Re-runs the review at the current depth; the chevron picks another depth for this run. Its words
 * show once the bar has room for them — a panel at its narrowest keeps the glyph and the tooltip.
 */
function ReReviewButton({
  disabled,
  level,
  onRun,
}: {
  disabled: boolean;
  level: ReviewLevel;
  onRun: (level: ReviewLevel) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => setOpen(false));
  return (
    <div ref={ref} className="relative flex shrink-0">
      <button
        onClick={() => onRun(level)}
        disabled={disabled}
        title={`${t("pr.reviewAgain")} · ${t(`pr.level.${level}` as never)}`}
        aria-label={t("pr.reviewAgain")}
        className={`${SPLIT_HALF} gap-1.5 rounded-l-md px-2.5 text-[13px] font-medium`}
      >
        <RefreshCw size={14} className="shrink-0" />
        <span className="hidden @[28rem]:inline">{t("pr.reviewAgain")}</span>
      </button>
      <button
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t("pr.levelLabel")}
        className={`${SPLIT_HALF} -ml-px w-6 justify-center rounded-r-md text-[var(--cf-text-muted)]`}
      >
        <ChevronUp size={13} />
      </button>
      {open && (
        <div role="menu" className={`absolute bottom-full left-0 z-30 mb-1.5 w-52 ${popoverClass}`}>
          <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
            {t("pr.reviewAgain")}
          </p>
          {LEVELS.map((choice) => (
            <button
              key={choice}
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onRun(choice);
              }}
              className="flex h-[30px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-[var(--cf-text)] transition-colors duration-100 hover:bg-[var(--cf-hover)]"
            >
              <span className="w-3.5 shrink-0 text-[var(--cf-accent)]">{choice === level && <Check size={14} />}</span>
              {t(`pr.level.${choice}` as never)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const ACTION_TONES = {
  success: "text-[var(--cf-success)]",
  warning: "text-[var(--cf-warning)]",
  danger: "text-[var(--cf-danger)]",
  accent: "text-[var(--cf-accent)]",
} as const;

type DecideAction = "approve" | "request_changes" | "close" | "merge";

/** What the menu needs to offer merging: which host (its words differ — Azure "completes"), the
 * branches the confirmation draws, how to read the options, and what to do with the choice. */
interface MergeProps {
  provider: VcsProvider;
  prId: number;
  sourceBranch: string;
  targetBranch: string;
  load: () => Promise<MergeOptions>;
  onMerge: (choice: MergeChoice) => void;
}

/**
 * Approve · request changes · merge · close, as one menu — confirmed inside it.
 *
 * Three buttons sat in the footer at all times, each behind a modal confirm. The decision is the
 * last step, not a permanent strip of chrome, and a second step inside the menu is confirmation
 * enough without covering the review with a dialog. What rides along — the summary comment — is a
 * toggle right there, so publishing to someone else's PR is never a surprise.
 *
 * The first click arms the option; the armed option opens into a block that says what is about to
 * happen — what the host will record, and whether the summary goes with it — with its own Confirm.
 * It used to arm by rewording the item in place and wait for a second click on the same spot, which
 * looked like nothing had happened until the words were read.
 *
 * Merging is the one step that also goes through the app's danger confirmation: it cannot be taken
 * back from here, and the confirmation draws which branch goes into which.
 */
function DecideMenu({
  decision,
  busy,
  willComment,
  canComment,
  onToggleComment,
  onAct,
  merge,
}: {
  decision: string;
  busy: string | null;
  willComment: boolean;
  canComment: boolean;
  onToggleComment: () => void;
  onAct: (action: "approve" | "request_changes" | "close") => void;
  merge: MergeProps | null;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<DecideAction | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setConfirming(null);
  }, []);
  useDismiss(ref, open, close);
  const mergeVerb = merge?.provider === "azure" ? t("pr.complete") : t("pr.merge");

  const items: { action: DecideAction; icon: LucideIcon; tone: keyof typeof ACTION_TONES; label: string; hint: string }[] = [
    ...(decision === "approved"
      ? []
      : [{ action: "approve" as const, icon: ThumbsUp, tone: "success" as const, label: t("pr.approve"), hint: t("doc.approveHint") }]),
    ...(decision === "changes_requested"
      ? []
      : [{ action: "request_changes" as const, icon: ThumbsDown, tone: "warning" as const, label: t("pr.requestChanges"), hint: t("doc.requestChangesHint") }]),
    ...(merge
      ? [
          {
            action: "merge" as const,
            icon: GitMerge,
            tone: "accent" as const,
            label: mergeVerb,
            hint: t("doc.mergeHint", { target: merge.targetBranch }),
          },
        ]
      : []),
    { action: "close", icon: Ban, tone: "danger", label: t("pr.close"), hint: t("doc.closeHint") },
  ];

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        onClick={() => (open ? close() : setOpen(true))}
        disabled={busy !== null}
        aria-haspopup="menu"
        aria-expanded={open}
        className={buttonClass({ variant: "primary", size: "md" })}
      >
        {busy ? <Loader2 size={14} className="animate-spin" /> : null}
        {t("doc.decide")}
        {/* Up, because that is where the menu opens: the bar is at the bottom of the panel. */}
        <ChevronUp size={13} />
      </button>
      {open && (
        <div role="menu" className={`absolute bottom-full right-0 z-30 mb-1.5 w-[296px] ${popoverClass}`}>
          {decision === "changes_requested" && (
            <p className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-[var(--cf-warning)]">
              <ThumbsDown size={12} className="shrink-0" />
              {t("pr.stateChangesRequested")}
            </p>
          )}
          {decision === "approved" && (
            <p className="flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-[var(--cf-success)]">
              <ThumbsUp size={12} className="shrink-0" />
              {t("pr.stateApproved")}
            </p>
          )}
          {items.map((item) => {
            const Icon = item.icon;
            if (confirming === item.action && item.action === "merge" && merge) {
              return (
                <MergePanel
                  key="merge"
                  merge={merge}
                  verb={mergeVerb}
                  onCancel={() => setConfirming(null)}
                  onClose={close}
                />
              );
            }
            if (confirming === item.action && item.action !== "merge") {
              const action = item.action;
              return (
                <div
                  key={item.action}
                  role="group"
                  aria-label={item.label}
                  className="my-0.5 rounded-md bg-[var(--cf-accent-soft)] px-2.5 py-2"
                >
                  <p className="flex items-center gap-2.5 text-[13px] font-semibold text-[var(--cf-text)]">
                    <Icon size={15} className={`shrink-0 ${ACTION_TONES[item.tone]}`} />
                    {item.label}
                  </p>
                  <p className="ml-[25px] mt-1 text-[12px] leading-snug text-[var(--cf-text-muted)]">
                    {item.hint}
                    {willComment && canComment && ` · ${t("doc.confirmWithComment")}`}
                  </p>
                  <div className="ml-[25px] mt-2 flex items-center gap-1.5">
                    {/* Focus lands here, so the keyboard path is what it always was: Enter to
                        arm, Enter again to act. */}
                    <button
                      autoFocus
                      onClick={() => {
                        close();
                        onAct(action);
                      }}
                      aria-label={t("doc.confirmAction", { action: item.label.toLowerCase() })}
                      className={buttonClass({ variant: "primary", size: "sm" })}
                    >
                      {t("common.confirm")}
                    </button>
                    <button onClick={() => setConfirming(null)} className={buttonClass({ variant: "ghost", size: "sm" })}>
                      {t("common.cancel")}
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <button key={item.action} role="menuitem" onClick={() => setConfirming(item.action)} className={menuRowClass()}>
                <Icon size={15} className={`mt-0.5 shrink-0 ${ACTION_TONES[item.tone]}`} />
                <span className="min-w-0">
                  <span className="block text-[13px] text-[var(--cf-text)]">{item.label}</span>
                  <span className="block text-[12px] text-[var(--cf-text-muted)]">{item.hint}</span>
                </span>
              </button>
            );
          })}
          {canComment && (
            <>
              <div className="mx-1 my-1 h-px bg-[var(--cf-border)]" />
              <label
                className="flex h-[30px] cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[12px] text-[var(--cf-text-muted)] transition-colors duration-100 hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                title={t("pr.commentOnDecisionHint")}
              >
                <Checkbox checked={willComment} onChange={onToggleComment} />
                {t("pr.commentOnDecision")}
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** How ready the host says the pull request is, as a tone for the line that says it. */
const READINESS_TONE: Record<MergeOptions["readiness"], string> = {
  clean: "text-[var(--cf-success)]",
  conflicts: "text-[var(--cf-danger)]",
  behind: "text-[var(--cf-warning)]",
  blocked: "text-[var(--cf-danger)]",
  approvals: "text-[var(--cf-warning)]",
  checks_pending: "text-[var(--cf-warning)]",
  checks_failing: "text-[var(--cf-danger)]",
  draft: "text-[var(--cf-warning)]",
  closed: "text-[var(--cf-text-muted)]",
  unknown: "text-[var(--cf-text-muted)]",
};

/**
 * The merge step, armed inside the decision menu: what the host says about merging now, the methods
 * it allows (only those — a GitLab project's method is fixed, and says so), the switches that ride
 * along, and the button that hands over to the danger confirmation.
 *
 * Nothing is blocked on readiness: the host decides, and a stale "has conflicts" must not stop a
 * merge that would now go through. The line is there so a refusal is never a surprise.
 */
function MergePanel({
  merge,
  verb,
  onCancel,
  onClose,
}: {
  merge: MergeProps;
  verb: string;
  onCancel: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [options, setOptions] = useState<MergeOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [method, setMethod] = useState<MergeMethod | null>(null);
  const [squash, setSquash] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [transition, setTransition] = useState(true);
  const { load } = merge;

  useEffect(() => {
    let alive = true;
    load()
      .then((next) => {
        if (!alive) return;
        setOptions(next);
        setMethod(next.default_method ?? next.methods[0] ?? null);
        setSquash(next.squash === "always" || next.squash === "default_on");
        setDeleteBranch(next.can_delete_source_branch && next.delete_source_branch_default);
        setTransition(next.transition_work_items ?? true);
      })
      .catch((e: unknown) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [load]);

  const confirm = async () => {
    if (!options || !method) return;
    const choice: MergeChoice = {
      method,
      deleteSourceBranch: options.can_delete_source_branch && deleteBranch,
      squash: options.squash ? squash : null,
      transitionWorkItems: options.transition_work_items === null ? null : transition,
    };
    const note = [
      t(`pr.mergeMethod.${method}` as never),
      choice.squash ? t("pr.mergeSquash") : null,
      choice.deleteSourceBranch ? t("pr.mergeDeleteBranch", { branch: merge.sourceBranch }) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    // The menu goes first: the confirmation is its own modal, and a click in it is a click outside.
    onClose();
    const ok = await confirmFlow({
      flow: { kind: "merge", source: merge.sourceBranch, target: merge.targetBranch, note },
      message: t(merge.provider === "azure" ? "pr.confirmComplete" : "pr.confirmMerge", {
        id: merge.prId,
        target: merge.targetBranch,
      }),
      danger: true,
      confirmLabel: verb,
    });
    if (ok) merge.onMerge(choice);
  };

  return (
    <div role="group" aria-label={verb} className="my-0.5 space-y-2 rounded-md bg-[var(--cf-accent-soft)] px-2.5 py-2">
      <p className="flex items-center gap-2.5 text-[13px] font-semibold text-[var(--cf-text)]">
        <GitMerge size={15} className="shrink-0 text-[var(--cf-accent)]" />
        {verb}
      </p>
      {error ? (
        <p className="ml-[25px] break-words text-[12px] text-[var(--cf-danger)]">{t("pr.mergeOptionsFailed", { error })}</p>
      ) : !options ? (
        <p className="ml-[25px] flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
          <Loader2 size={12} className="animate-spin" />
          {t("pr.mergeLoading")}
        </p>
      ) : (
        <div className="ml-[25px] space-y-2">
          <p
            className={`flex items-center gap-1.5 text-[12px] ${READINESS_TONE[options.readiness] ?? READINESS_TONE.unknown}`}
            title={options.readiness_detail ?? undefined}
          >
            {options.readiness === "clean" ? <Check size={12} className="shrink-0" /> : <AlertTriangle size={12} className="shrink-0" />}
            {t(`pr.mergeReady.${options.readiness}` as never, { target: merge.targetBranch })}
          </p>
          {options.methods.length > 1 ? (
            <div
              role="radiogroup"
              aria-label={t("pr.mergeMethodLabel")}
              title={options.methods_known ? undefined : t("pr.mergeMethodsUnknown")}
              className="flex flex-wrap gap-1"
            >
              {options.methods.map((choice) => (
                <button
                  key={choice}
                  role="radio"
                  aria-checked={method === choice}
                  onClick={() => setMethod(choice)}
                  className={`h-6 rounded-md px-2 text-[12px] font-medium transition-colors duration-100 ${
                    method === choice
                      ? "bg-[var(--cf-surface)] text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-accent)]"
                      : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
                  }`}
                >
                  {t(`pr.mergeMethod.${choice}` as never)}
                </button>
              ))}
            </div>
          ) : (
            method && (
              <p className="text-[12px] text-[var(--cf-text-muted)]" title={t("pr.mergeFixedByProject")}>
                {t(`pr.mergeMethod.${method}` as never)}
              </p>
            )
          )}
          {options.squash && options.squash !== "never" && (
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <Checkbox checked={squash} onChange={setSquash} disabled={options.squash === "always"} />
              {t("pr.mergeSquash")}
            </label>
          )}
          {options.can_delete_source_branch && (
            <label className="flex min-w-0 cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <Checkbox checked={deleteBranch} onChange={setDeleteBranch} />
              <span className="truncate">{t("pr.mergeDeleteBranch", { branch: merge.sourceBranch })}</span>
            </label>
          )}
          {options.transition_work_items !== null && (
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--cf-text-muted)]">
              <Checkbox checked={transition} onChange={setTransition} />
              {t("pr.mergeTransitionWorkItems")}
            </label>
          )}
        </div>
      )}
      <div className="ml-[25px] flex items-center gap-1.5">
        <button
          autoFocus
          onClick={() => void confirm()}
          disabled={!options || !method}
          className={buttonClass({ variant: "danger", size: "sm" })}
        >
          {verb}
        </button>
        <button onClick={onCancel} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

/**
 * What a link-only review says about itself: which repository the PR is in (nothing else on screen
 * says so), what it cannot see, and the way out — cloning it.
 */
/** One quiet line beside the level picker: how much the review would read and roughly send. The
 *  detail — what the number does and does not include — is the tooltip, not more text. */
function PreviewEstimate({ preview }: { preview: ReviewPreview }) {
  const t = useT();
  const tokens = Math.max(1, Math.round(preview.inputTokens / 1000));
  const hint = [
    t("pr.previewHint"),
    preview.degraded > 0 ? t("pr.previewDegraded", { n: preview.degraded }) : null,
    preview.skip ? preview.skip.reason : null,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <Tooltip label={hint}>
      <span className={chipClass(preview.skip?.requiresConfirmation || preview.degraded > 0 ? "warn" : "neutral", "tabular-nums")}>
        {t("pr.previewEstimate", { files: preview.files + preview.deleted, passes: preview.passes, tokens })}
      </span>
    </Tooltip>
  );
}

/**
 * Who approved this pull request from CodeFlow on the strength of this review, and when — read from
 * the run's memory. A person, always: the chip exists so the record never reads as if the reviewer
 * had approved anything.
 */
function ApprovalRecordChip({ approval }: { approval: RecordedApproval }) {
  const t = useT();
  const who = approval.account ?? t("pr.approveAccountUnknown");
  const when = approval.approvedAt.slice(0, 16).replace("T", " ");
  return (
    <span className={chipClass("ok", "min-w-0")} title={t("pr.approvalRecordedHint", { account: who, date: when })}>
      <ShieldCheck size={12} className="shrink-0" />
      <span className="truncate">{t("pr.approvalRecorded", { account: who })}</span>
    </span>
  );
}

function LinkReviewNotice({ session }: { session: LinkPrSession }) {
  const t = useT();
  const openCloneOffer = useUiStore((s) => s.openPrLinkModal);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-dashed border-[var(--cf-border-strong)] py-1.5 pl-3 pr-1.5">
      <Link2 size={13} className="shrink-0 text-[var(--cf-text-faint)]" />
      {/* `overflow-wrap: anywhere`: an Azure DevOps label is one long word to the browser
          (`Org_Name_Y_Otro/Dev.Repo.Name`), which overflowed into the button beside it. */}
      <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-[var(--cf-text-muted)] [overflow-wrap:anywhere]" title={t("prLink.quickNote")}>
        <span className="font-medium text-[var(--cf-text)]">{session.repoLabel}</span> · {t("doc.noLocalClone")}
      </p>
      <button
        // This PR's own link, not whatever is on the clipboard: the offer is about the review on
        // screen, and the clipboard may well hold another PR from the same batch.
        onClick={() => openCloneOffer(session.url)}
        className="inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[12px] font-medium text-[var(--cf-accent)] transition-colors duration-100 hover:bg-[var(--cf-accent-soft)]"
      >
        {t("prLink.cloneInstead")}
      </button>
    </div>
  );
}
