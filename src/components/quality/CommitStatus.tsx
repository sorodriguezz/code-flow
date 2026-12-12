/**
 * «Estado del commit» — the Revisor's first screen: where the commit that is checked out stands.
 *
 * Every part of the app that checks code keeps its result in one place (`quality` in Rust): the
 * standards checks, the review, the tests, the dependency report, the secret scan, a pull
 * request's review, a reviewer agent's verdict. This screen reads the last run of each **against
 * the commit in view**: a run on an older commit or on another branch is shown as that, and proves
 * nothing about this one either way.
 *
 * It was a tab of its own, «Calidad», for a few days of 3.0: a list of results that live in other
 * tabs, with nothing to do about the ones that were missing — the person it was built for found
 * no use for it (2026-12-05). What it lacked is the button: «Verificar todo» starts the expected
 * checks that have not run on this commit (`verifyStore`), and the list is where they land.
 *
 * Left, the checks: the ones that ran, the expected ones that have not, and the ones only a
 * person can start. Right, what the chosen run found, narrowed by severity and by words, its
 * history — a square a run — and the way to the screen the check belongs to.
 *
 * «Workspace», beside «Repositorio» in the toolbar, reads the same across every repository of
 * the workspace (`QualityWorkspace`).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isTypingTarget } from "../../lib/keys";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  Clock,
  GitBranch,
  GitCommitHorizontal,
  LoaderCircle,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";
import { Button, iconButtonClass } from "../common/Button";
import { ContextMenu } from "../common/ContextMenu";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { Segmented } from "../common/Segmented";
import { QualityWorkspace } from "./QualityWorkspace";
import { chipClass, fieldClass, rowClass, sectionLabelClass } from "../common/recipes";
import { useLanguageStore, useT, type Translate } from "../../state/languageStore";
import { useUiStore } from "../../state/uiStore";
import { useEditorPanelStore } from "../../state/editorPanelStore";
import { historyOf, overviewOf, useQualityStore, watchQuality } from "../../state/qualityStore";
import { openReview, useReviewerViewStore } from "../../state/reviewerViewStore";
import { useVerifyStore, type StepProgress, type StepState, type VerifyBatch } from "../../state/verifyStore";
import { ago } from "../../lib/relativeAgo";
import {
  EXPECTED,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
  SEVERITY_TONE,
  SOURCE_HINT,
  SOURCE_ICON,
  SOURCE_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  countsShown,
  filterFindings,
  shortSha,
  total,
  verdictOf,
  type Verdict,
} from "../../lib/quality/model";
import { HOME, HOME_LABEL, SKIP_FIX, SKIP_LABEL, manualPending, pendingCount, type Home, type SkipFix, type VerifyAsk } from "../../lib/quality/verify";
import type { Project } from "../../types/domain";
import type { QualityFinding, QualityRun, QualityRunView, QualitySeverity, QualitySource } from "../../types/quality";
import type { TranslationKey } from "../../lib/i18n/translations";
import { appliable, docPlace } from "../../lib/quality/docs";
import { docsCheckApplyFix, docsCheckExternal } from "../../lib/tauri/docsCheckCommands";
import { showArchitectureHere } from "../../lib/dbmlBridge";
import { showNoteHere } from "../../lib/notesBridge";
import { confirmAction } from "../../state/confirmStore";
import { pushErrorToast, pushSuccessToast } from "../../state/toastStore";

const VERDICT_LABEL: Record<Verdict, TranslationKey> = {
  passed: "quality.verdict.passed",
  failed: "quality.verdict.failed",
  error: "quality.verdict.error",
  unverified: "quality.verdict.unverified",
};

const VERDICT_TONE = { passed: "ok", failed: "bad", error: "warn", unverified: "neutral" } as const;

/** The sources whose findings name a file of the repository, so a click opens it in the editor. */
const IN_FILES = new Set<QualitySource>(["hdp", "reviewer", "secrets", "docs", "pr_review", "agents", "deps", "contract"]);

const STATE_LABEL: Record<Exclude<StepState, "skipped">, TranslationKey> = {
  queued: "quality.verify.state.queued",
  running: "quality.verify.state.running",
  done: "quality.verify.state.done",
  failed: "quality.verify.state.failed",
  stopped: "quality.verify.state.stopped",
};

const FIX_LABEL: Record<SkipFix, TranslationKey> = {
  hdpSettings: "quality.skipFix.hdpSettings",
  reviewConfig: "quality.skipFix.reviewConfig",
  reviewerSettings: "quality.skipFix.reviewerSettings",
};

function StatusGlyph({ status, size = 13 }: { status: QualityRun["status"] | null; size?: number }) {
  if (status === "passed") return <CircleCheck size={size} className="shrink-0 text-[var(--cf-success)]" />;
  if (status === "failed") return <CircleAlert size={size} className="shrink-0 text-[var(--cf-danger)]" />;
  if (status === "error") return <TriangleAlert size={size} className="shrink-0 text-[var(--cf-warning)]" />;
  return <CircleDashed size={size} className="shrink-0 text-[var(--cf-text-faint)]" />;
}

function when(iso: string, language: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "" : ago(time / 1000, language);
}

/** What a check answered when it could not start. The two that refuse a second run at once say
 *  only `busy`, which is said here the way their own screens say it. */
function errorText(t: Translate, step: StepProgress): string {
  if (!step.error.startsWith("busy")) return step.error;
  return t(step.source === "reviewer" ? "reviewer.busy" : step.source === "deps" ? "quality.skip.depsBusy" : "quality.verify.state.failed");
}

/** Goes to the screen a check belongs to. */
function openHome(home: Home): void {
  const ui = useUiStore.getState();
  if (home === "review") openReview("issues");
  else if (home === "deps") openReview("deps");
  else if (home === "editorTests") {
    useEditorPanelStore.setState({ open: true, tab: "tests" });
    ui.setActiveView("editor");
  } else if (home === "changes") ui.setActiveView("changes");
  else if (home === "hdp") ui.openSettingsAt("tools", "hdp");
  else if (home === "api") ui.openApiWorkspace("requests");
  else ui.setActiveView(home);
}

/** Goes to where a check that was left out is set up. */
function openFix(fix: SkipFix): void {
  if (fix === "hdpSettings") useUiStore.getState().openSettingsAt("tools", "hdp");
  else if (fix === "reviewerSettings") useUiStore.getState().openSettings("reviewer");
  else openReview("issues", true);
}

/** `lead` is the Revisor's own switch between its two screens, drawn first in the toolbar. */
export function CommitStatus({ project, lead }: { project: Project; lead: ReactNode }) {
  const t = useT();
  const language = useLanguageStore((s) => s.language);
  const overview = useQualityStore((s) => overviewOf(s, project.id));
  const loading = useQualityStore((s) => s.loading[`${project.id}\u0000`]);
  const scope = useReviewerViewStore((s) => s.scope);
  const picked = useReviewerViewStore((s) => s.source);
  const batch = useVerifyStore((s) => s.batches[project.id]);
  const [reload, setReload] = useState(0);
  const [menu, setMenu] = useState<DOMRect | null>(null);

  useEffect(() => {
    watchQuality();
  }, []);
  useEffect(() => {
    void useQualityStore.getState().load(project.id);
  }, [project.id]);

  const runs = useMemo(() => overview?.runs ?? [], [overview]);
  const never = useMemo(() => EXPECTED.filter((source) => !runs.some((run) => run.source === source)), [runs]);
  const manual = useMemo(() => manualPending(runs), [runs]);
  // The check that was open stays open across repositories when the other one lists it too;
  // otherwise the first of the list.
  const listed = picked !== null && (runs.some((run) => run.source === picked) || never.includes(picked) || manual.includes(picked));
  const selected = listed ? picked : (runs[0]?.source ?? never[0] ?? null);
  const selectedRun = runs.find((run) => run.source === selected) ?? null;
  const verdict = verdictOf(runs);
  const pending = pendingCount(runs);
  const busy = batch?.running ?? false;
  const stepOf = (source: QualitySource) => batch?.steps.find((step) => step.source === source);

  const pick = (source: QualitySource) => useReviewerViewStore.getState().setSource(source);
  const verify = (ask: VerifyAsk) => void useVerifyStore.getState().start(project, ask);
  const refresh = () => (scope === "workspace" ? setReload((n) => n + 1) : void useQualityStore.getState().load(project.id));

  // The strip's buttons from the keyboard (scope `quality`): ⌘Enter is «Verificar» — the missing
  // checks, or with none missing the menu that offers running them all again, as the press does —
  // Esc stops a verification under way, ⌘R reads the results again.
  const rootRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "quality.verify": () => {
        if (scope !== "repo" || busy) return false;
        if (pending > 0) return verify("missing");
        const button = rootRef.current?.querySelector<HTMLElement>('[data-tour="verify-all"]');
        if (button) setMenu(button.getBoundingClientRect());
      },
      "quality.stop": (event) => {
        // Not a field's Escape (a filter box clears itself), and nothing to stop when nothing runs.
        if (scope !== "repo" || !busy || batch?.stopping || isTypingTarget(event.target)) return false;
        useVerifyStore.getState().stop(project.id);
      },
      "quality.refresh": () => refresh(),
    },
    { root: rootRef },
  );

  return (
    // Focusable as a whole, so a click anywhere on the screen keeps its keys in scope.
    <div ref={rootRef} data-shortcut-scope="quality" tabIndex={-1} className="flex h-full min-h-0 flex-col outline-none" data-tour="commit-status">
      {/* The Revisor's own strip, to the pixel: the switch in `lead` must not move between its two screens. */}
      <div className="flex h-11 min-w-0 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3">
        {lead}
        <Segmented
          size="sm"
          layoutId="cf-quality-scope"
          ariaLabel={t("quality.scope.label")}
          value={scope}
          onChange={(next) => useReviewerViewStore.getState().setScope(next)}
          options={[
            { value: "repo", label: t("quality.scope.repo") },
            { value: "workspace", label: t("quality.scope.workspace") },
          ]}
        />
        {scope === "repo" && overview && (
          <>
            <span className={chipClass("neutral", "min-w-0")}>
              <GitBranch size={11} className="shrink-0" />
              <span className="truncate">{overview.branch || t("quality.detached")}</span>
            </span>
            {overview.sha && (
              <span className="flex shrink-0 items-center gap-1 font-mono text-[11px] text-[var(--cf-text-muted)]">
                <GitCommitHorizontal size={12} />
                {shortSha(overview.sha)}
              </span>
            )}
            <Tooltip label={t(`quality.verdictHint.${verdict}` as TranslationKey)}>
              <span className={chipClass(VERDICT_TONE[verdict])}>{t(VERDICT_LABEL[verdict])}</span>
            </Tooltip>
          </>
        )}
        <span className="flex-1" />
        <Tooltip label={t("quality.refresh")}>
          <button type="button" aria-label={t("quality.refresh")} className={iconButtonClass()} onClick={refresh}>
            {loading ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          </button>
        </Tooltip>
        {scope === "repo" &&
          (busy ? (
            <Tooltip label={t("quality.verify.stopHint")}>
              <Button size="sm" disabled={batch?.stopping} onClick={() => useVerifyStore.getState().stop(project.id)}>
                <Square size={11} />
                {t("quality.verify.stop")}
              </Button>
            </Tooltip>
          ) : (
            <span className="flex shrink-0 items-center gap-px">
              <Tooltip label={pending > 0 ? t("quality.verify.allHint", { n: pending }) : t("quality.verify.allDoneHint")}>
                {/* With nothing missing the press does not guess: it offers the one thing left
                    to choose, running everything again. */}
                <Button
                  size="sm"
                  variant="primary"
                  className="rounded-r-none"
                  data-tour="verify-all"
                  onClick={(event) => (pending > 0 ? verify("missing") : setMenu(event.currentTarget.getBoundingClientRect()))}
                >
                  <Play size={12} />
                  {t("quality.verify.all")}
                </Button>
              </Tooltip>
              <Tooltip label={t("quality.verify.more")}>
                <Button
                  size="sm"
                  variant="primary"
                  className="rounded-l-none px-1"
                  aria-label={t("quality.verify.more")}
                  aria-haspopup="menu"
                  onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}
                >
                  <ChevronDown size={12} />
                </Button>
              </Tooltip>
            </span>
          ))}
        {menu && (
          <ContextMenu
            x={menu.left}
            y={menu.bottom + 4}
            anchor={{ top: menu.top, bottom: menu.bottom, left: menu.left, right: menu.right, align: "end" }}
            onClose={() => setMenu(null)}
            items={[
              { label: t("quality.verify.missing", { n: pending }), icon: Play, disabled: pending === 0, onClick: () => verify("missing") },
              { label: t("quality.verify.again"), icon: RotateCw, onClick: () => verify("all") },
            ]}
          />
        )}
      </div>

      {scope === "workspace" ? (
        <QualityWorkspace reload={reload} onOpenRepo={() => useReviewerViewStore.getState().setScope("repo")} />
      ) : !overview ? null : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-[340px] shrink-0 flex-col overflow-y-auto border-r border-[var(--cf-border)] p-2">
            {batch && <VerifyProgress projectId={project.id} batch={batch} onPick={pick} />}
            <div role="listbox" aria-label={t("reviewer.section.status")} className="flex flex-col">
              {runs.map((run) => (
                <SourceRow key={run.source} run={run} selected={selected === run.source} running={stepOf(run.source)?.state === "running"} language={language} onPick={() => pick(run.source)} />
              ))}
              {never.length > 0 && (
                <>
                  <p className={`${sectionLabelClass} mt-3 px-2 pb-1`}>{t("quality.neverRan")}</p>
                  {never.map((source) => (
                    <NeverRow key={source} source={source} selected={selected === source} running={stepOf(source)?.state === "running"} onPick={() => pick(source)} />
                  ))}
                </>
              )}
              {manual.length > 0 && (
                <>
                  <p className={`${sectionLabelClass} mt-3 px-2 pb-1`}>{t("quality.manual")}</p>
                  {manual.map((source) => (
                    <NeverRow key={source} source={source} selected={selected === source} running={false} onPick={() => pick(source)} />
                  ))}
                </>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            {selectedRun ? (
              <RunDetail key={selectedRun.source} projectId={project.id} latest={selectedRun} language={language} busy={busy} onRerun={EXPECTED.includes(selectedRun.source) ? () => verify({ only: selectedRun.source }) : undefined} />
            ) : selected && EXPECTED.includes(selected) ? (
              <EmptyState
                icon={SOURCE_ICON[selected]}
                title={t(SOURCE_LABEL[selected])}
                subtitle={t(SOURCE_HINT[selected])}
                action={
                  <span className="flex flex-col items-center gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => verify({ only: selected })}>
                      {stepOf(selected)?.state === "running" ? <LoaderCircle size={12} className="animate-spin" /> : <Play size={12} />}
                      {t(stepOf(selected)?.state === "running" ? "quality.running" : "quality.runNow")}
                    </Button>
                    <SkipNote step={stepOf(selected)} />
                  </span>
                }
              />
            ) : selected ? (
              <EmptyState
                icon={SOURCE_ICON[selected]}
                title={t(SOURCE_LABEL[selected])}
                subtitle={`${t(SOURCE_HINT[selected])} ${t("quality.manualNote")}`}
                action={<HomeLink source={selected} />}
              />
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

/** Why the last press left a check out, and the way to where that is put right. */
function SkipNote({ step }: { step: StepProgress | undefined }) {
  const t = useT();
  if (!step) return null;
  if (step.state === "failed") return <span className="max-w-[320px] text-[11.5px] text-[var(--cf-danger)] [overflow-wrap:anywhere]">{errorText(t, step)}</span>;
  if (!step.skip) return null;
  const fix = SKIP_FIX[step.skip];
  return (
    <span className="flex max-w-[320px] flex-col items-center gap-1 text-[11.5px] text-[var(--cf-text-muted)]">
      {t(SKIP_LABEL[step.skip])}
      {fix && (
        <button type="button" className="text-[var(--cf-accent)] hover:underline" onClick={() => openFix(fix)}>
          {t(FIX_LABEL[fix])}
        </button>
      )}
    </span>
  );
}

/** The way to the screen a check belongs to — where its whole detail is, or where it is started. */
function HomeLink({ source }: { source: QualitySource }) {
  const t = useT();
  const home = HOME[source];
  if (!home) return null;
  return (
    <Button size="sm" variant="ghost" onClick={() => openHome(home)}>
      {t(HOME_LABEL[home])}
      <ArrowUpRight size={12} />
    </Button>
  );
}

function StepGlyph({ state }: { state: StepState }) {
  if (state === "running") return <LoaderCircle size={13} className="shrink-0 animate-spin text-[var(--cf-accent)]" />;
  if (state === "done") return <CircleCheck size={13} className="shrink-0 text-[var(--cf-text-muted)]" />;
  if (state === "failed") return <TriangleAlert size={13} className="shrink-0 text-[var(--cf-warning)]" />;
  if (state === "queued") return <Clock size={13} className="shrink-0 text-[var(--cf-text-faint)]" />;
  return <CircleSlash size={13} className="shrink-0 text-[var(--cf-text-faint)]" />;
}

/**
 * The press under way, or the last one: each check it took on and where it is. A step that is
 * `done` says only that the check ran to its end — what it found is the row below, read from what
 * the check itself kept.
 */
function VerifyProgress({ projectId, batch, onPick }: { projectId: string; batch: VerifyBatch; onPick: (source: QualitySource) => void }) {
  const t = useT();
  return (
    <div className="mb-2 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-2 py-1.5" data-testid="verify-progress">
      <div className="flex items-center gap-1.5 px-1 text-[12px] font-medium text-[var(--cf-text)]">
        {batch.running && <LoaderCircle size={12} className="shrink-0 animate-spin text-[var(--cf-accent)]" />}
        <span className="min-w-0 flex-1 truncate">{t(batch.running ? (batch.steps.length === 0 ? "quality.verify.preparing" : "quality.verify.running") : "quality.verify.finished")}</span>
        {!batch.running && (
          <Tooltip label={t("quality.verify.dismiss")}>
            <button type="button" aria-label={t("quality.verify.dismiss")} className={iconButtonClass({ size: "xs" })} onClick={() => useVerifyStore.getState().dismiss(projectId)}>
              <X size={12} />
            </button>
          </Tooltip>
        )}
      </div>
      {!batch.running && batch.steps.length === 0 && <p className="px-1 pt-0.5 text-[11.5px] text-[var(--cf-text-muted)]">{t("quality.verify.nothing")}</p>}
      <ul className="mt-0.5">
        {batch.steps.map((step) => {
          const fix = step.skip ? SKIP_FIX[step.skip] : null;
          return (
            <li key={step.source} className="flex min-w-0 flex-col px-1 py-[3px]">
              <span className="flex min-w-0 items-center gap-1.5">
                <StepGlyph state={step.state} />
                <button type="button" className="min-w-0 truncate text-left text-[12px] text-[var(--cf-text)] hover:underline" onClick={() => onPick(step.source)}>
                  {t(SOURCE_LABEL[step.source])}
                </button>
                <span className="flex-1" />
                {step.state !== "skipped" && <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">{t(STATE_LABEL[step.state])}</span>}
              </span>
              {step.skip && (
                <span className="pl-[19px] text-[11px] leading-snug text-[var(--cf-text-muted)]">
                  {t(SKIP_LABEL[step.skip])}
                  {fix && (
                    <>
                      {" · "}
                      <button type="button" className="text-[var(--cf-accent)] hover:underline" onClick={() => openFix(fix)}>
                        {t(FIX_LABEL[fix])}
                      </button>
                    </>
                  )}
                </span>
              )}
              {step.state === "failed" && step.error && <span className="pl-[19px] text-[11px] leading-snug text-[var(--cf-danger)] [overflow-wrap:anywhere]">{errorText(t, step)}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SourceRow({ run, selected, running, language, onPick }: { run: QualityRunView; selected: boolean; running: boolean; language: string; onPick: () => void }) {
  const t = useT();
  const Icon = SOURCE_ICON[run.source];
  const counts = countsShown(run.counts);
  // What a run on another commit says is drawn muted: it is not about what is in view.
  const apart = run.stale || run.elsewhere;
  return (
    <button type="button" role="option" aria-selected={selected} onClick={onPick} className={rowClass(selected, `flex w-full flex-col gap-1 rounded-md px-2 py-2 text-left ${apart ? "opacity-70" : ""}`)}>
      <span className="flex w-full items-center gap-2">
        <Icon size={14} className="shrink-0 text-[var(--cf-text-muted)]" />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--cf-text)]">{t(SOURCE_LABEL[run.source])}</span>
        {running ? <LoaderCircle size={13} className="shrink-0 animate-spin text-[var(--cf-accent)]" /> : <StatusGlyph status={run.status} />}
      </span>
      {run.summary && <span className="w-full truncate pl-[22px] font-mono text-[11px] text-[var(--cf-text-muted)]">{run.summary}</span>}
      <span className="flex w-full flex-wrap items-center gap-1 pl-[22px]">
        {counts.map(({ severity, count }) => (
          <span key={severity} className={chipClass(SEVERITY_TONE[severity])}>
            {count} {t(SEVERITY_LABEL[severity]).toLowerCase()}
          </span>
        ))}
        <span className="text-[11px] text-[var(--cf-text-faint)]">{when(run.createdAt, language)}</span>
        {run.stale && <span className="text-[11px] text-[var(--cf-warning)]">· {t("quality.stale", { sha: shortSha(run.sha) })}</span>}
        {run.elsewhere && <span className="min-w-0 truncate text-[11px] text-[var(--cf-warning)]">· {t("quality.elsewhere", { branch: run.branch })}</span>}
      </span>
    </button>
  );
}

function NeverRow({ source, selected, running, onPick }: { source: QualitySource; selected: boolean; running: boolean; onPick: () => void }) {
  const t = useT();
  const Icon = SOURCE_ICON[source];
  return (
    <button type="button" role="option" aria-selected={selected} onClick={onPick} className={rowClass(selected, "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left")}>
      <Icon size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
      <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--cf-text-muted)]">{t(SOURCE_LABEL[source])}</span>
      {running ? <LoaderCircle size={13} className="shrink-0 animate-spin text-[var(--cf-accent)]" /> : <StatusGlyph status={null} />}
    </button>
  );
}

/** What the chosen source's run found, and its history. `latest` is the run the list shows; a
 *  square of the history opens an older one in its place. `onRerun` only for the checks a press
 *  can start. */
function RunDetail({ projectId, latest, language, busy, onRerun }: { projectId: string; latest: QualityRunView; language: string; busy: boolean; onRerun?: () => void }) {
  const t = useT();
  const history = useQualityStore((s) => historyOf(s, projectId, latest.source));
  const [openId, setOpenId] = useState(latest.id);
  const run: QualityRun = history?.find((kept) => kept.id === openId) ?? latest;
  const findings = useQualityStore((s) => s.findings[run.id]);
  const [severities, setSeverities] = useState<ReadonlySet<QualitySeverity>>(new Set());
  const [text, setText] = useState("");

  useEffect(() => {
    void useQualityStore.getState().loadHistory(projectId, latest.source);
  }, [projectId, latest.source, latest.id]);
  // A newer run arrived while an older one was not being looked at: follow it.
  useEffect(() => setOpenId(latest.id), [latest.id]);
  useEffect(() => {
    void useQualityStore.getState().loadFindings(run.id, projectId);
  }, [run.id, projectId]);

  const shown = useMemo(() => filterFindings(findings ?? [], severities, text), [findings, severities, text]);
  const counts = countsShown(run.counts);
  const toggle = (severity: QualitySeverity) =>
    setSeverities((now) => {
      const next = new Set(now);
      if (!next.delete(severity)) next.add(severity);
      return next;
    });

  return (
    <>
      <div className="flex shrink-0 flex-col gap-2 border-b border-[var(--cf-border)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="shrink-0 text-[14px] font-semibold text-[var(--cf-text)]">{t(SOURCE_LABEL[run.source])}</h3>
          <span className={chipClass(STATUS_TONE[run.status])}>{t(STATUS_LABEL[run.status])}</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--cf-text-muted)]">
            {when(run.createdAt, language)}
            {run.branch ? ` · ${run.branch}` : ""}
            {run.sha ? ` · ${shortSha(run.sha)}` : ""}
          </span>
          {onRerun && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={onRerun}>
              <RotateCw size={12} />
              {t("quality.verify.rerun")}
            </Button>
          )}
          {run.source === "docs" && <ExternalLinksButton projectId={projectId} />}
          <HomeLink source={run.source} />
        </div>
        {run.summary && <p className="font-mono text-[12px] text-[var(--cf-text-muted)]">{run.summary}</p>}
        {history && history.length > 1 && (
          <div className="flex items-center gap-2">
            <span className={sectionLabelClass}>{t("quality.history")}</span>
            {/* Oldest on the left, as time reads; each square is a kept run of this source. */}
            <div className="flex flex-wrap items-center gap-[3px]">
              {[...history].reverse().map((kept) => (
                <Tooltip key={kept.id} label={`${t(STATUS_LABEL[kept.status])} · ${when(kept.createdAt, language)}${kept.sha ? ` · ${shortSha(kept.sha)}` : ""}${total(kept.counts) ? ` · ${total(kept.counts)}` : ""}`}>
                  <button
                    type="button"
                    aria-label={`${t(STATUS_LABEL[kept.status])} · ${when(kept.createdAt, language)}`}
                    aria-pressed={kept.id === run.id}
                    onClick={() => setOpenId(kept.id)}
                    className={`h-3.5 w-2.5 rounded-[2px] transition-transform hover:scale-110 ${kept.id === run.id ? "outline outline-2 outline-offset-1 outline-[var(--cf-accent)]" : ""}`}
                    style={{ background: kept.status === "passed" ? "var(--cf-success)" : kept.status === "failed" ? "var(--cf-danger)" : "var(--cf-warning)" }}
                  />
                </Tooltip>
              ))}
            </div>
          </div>
        )}
        {total(run.counts) > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {counts.map(({ severity, count }) => (
              <button key={severity} type="button" aria-pressed={severities.has(severity)} onClick={() => toggle(severity)} className={chipClass(severities.size === 0 || severities.has(severity) ? SEVERITY_TONE[severity] : "neutral", "cursor-pointer")}>
                {count} {t(SEVERITY_LABEL[severity]).toLowerCase()}
              </button>
            ))}
            <span className="flex-1" />
            <label className="relative flex items-center">
              <Search size={12} className="pointer-events-none absolute left-2 text-[var(--cf-text-faint)]" />
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t("quality.filter")} aria-label={t("quality.filter")} className={fieldClass({ size: "sm", className: "w-[220px] pl-7" })} />
            </label>
          </div>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {!findings ? null : findings.length === 0 ? (
          <EmptyState icon={run.status === "passed" ? CircleCheck : CircleAlert} title={t(run.status === "passed" ? "quality.noFindings" : "quality.noFindingsFailed")} />
        ) : shown.length === 0 ? (
          <EmptyState icon={Search} title={t("quality.noMatch")} />
        ) : (
          <ul className="divide-y divide-[var(--cf-border)]">
            {shown.map((finding, index) => (
              <FindingRow key={`${finding.rule}:${finding.path}:${finding.line ?? ""}:${index}`} finding={finding} openable={IN_FILES.has(run.source)} docsOf={run.source === "docs" && run.id === latest.id ? { projectId, workspaceId: run.workspaceId } : undefined} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

/**
 * «Comprobar también enlaces externos»: the one step of the documents' check that leaves the
 * computer, so it is never part of a press of «Verificar todo» — it is asked for here, and says
 * first what will be sent.
 */
function ExternalLinksButton({ projectId }: { projectId: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    if (!(await confirmAction(t("quality.docs.externalBody"), false, t("quality.docs.externalConfirm")))) return;
    setBusy(true);
    try {
      const report = await docsCheckExternal(projectId);
      pushSuccessToast(t(report.dead > 0 ? "quality.docs.externalDead" : "quality.docs.externalClean", { checked: report.checked, dead: report.dead, unsure: report.unsure, skipped: report.skipped }));
    } catch (error) {
      pushErrorToast(String(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void check()}>
      {busy ? <LoaderCircle size={12} className="animate-spin" /> : null}
      {t(busy ? "quality.docs.externalBusy" : "quality.docs.external")}
    </Button>
  );
}

/** `docsOf`: the finding is of the last run of «Documentación» — its place may be a note or an
 *  architecture document, and a fix git vouches for can be applied from here. */
function FindingRow({ finding, openable, docsOf }: { finding: QualityFinding; openable: boolean; docsOf?: { projectId: string; workspaceId: string } }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const more = finding.detail.trim() !== "" || finding.fix.trim() !== "";
  const outside = docsOf ? docPlace(finding.path) : null;
  const place =
    outside?.kind === "note"
      ? `${t("quality.docs.openNote")}${finding.line ? ` · ${t("quality.docs.line", { line: finding.line })}` : ""}`
      : outside?.kind === "arch"
        ? t("quality.docs.openArch")
        : finding.path
          ? `${finding.path}${finding.line ? `:${finding.line}` : ""}`
          : "";
  const openPlace = () => {
    if (docsOf && outside?.kind === "note") void showNoteHere(docsOf.workspaceId, outside.id).catch((error: unknown) => pushErrorToast(String(error)));
    else if (docsOf && outside?.kind === "arch") void showArchitectureHere(docsOf.workspaceId, outside.id).catch((error: unknown) => pushErrorToast(String(error)));
    else useUiStore.getState().openInEditor(finding.path, finding.line ?? undefined);
  };
  const fix = docsOf ? appliable(finding) : null;
  const apply = () => {
    if (!docsOf || !fix) return;
    setApplying(true);
    // The check runs again once the line is written, and the list follows the new run.
    void docsCheckApplyFix(docsOf.projectId, fix.path, fix.line, fix.from, fix.to)
      .catch((error: unknown) => pushErrorToast(String(error)))
      .finally(() => setApplying(false));
  };
  return (
    <li className="px-4 py-2">
      <div className="flex min-w-0 items-start gap-2">
        <button type="button" disabled={!more} aria-expanded={more ? open : undefined} aria-label={finding.title} onClick={() => setOpen((o) => !o)} className="mt-[3px] shrink-0 text-[var(--cf-text-faint)] disabled:opacity-0">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <Tooltip label={t(SEVERITY_LABEL[finding.severity])}>
          <span className="mt-[6px] h-2 w-2 shrink-0 rounded-full" style={{ background: SEVERITY_COLOR[finding.severity] }} />
        </Tooltip>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-[var(--cf-text)] [overflow-wrap:anywhere]">{finding.title}</p>
          <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            {finding.rule && <span className="font-mono text-[11px] text-[var(--cf-text-faint)]">{finding.rule}</span>}
            {place &&
              (openable ? (
                <button type="button" className={`min-w-0 truncate text-[11px] text-[var(--cf-accent)] hover:underline ${outside && outside.kind !== "file" ? "" : "font-mono"}`} onClick={openPlace}>
                  {place}
                </button>
              ) : (
                <span className="min-w-0 truncate font-mono text-[11px] text-[var(--cf-text-muted)]">{place}</span>
              ))}
          </p>
          {open && (
            <div className="mt-1.5 space-y-1.5">
              {finding.detail.trim() && <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-[var(--cf-hover)] p-2 font-mono text-[11px] leading-relaxed text-[var(--cf-text-muted)] [overflow-wrap:anywhere]">{finding.detail}</pre>}
              {finding.fix.trim() && (
                <p className="text-[12px] text-[var(--cf-text)]">
                  <span className="font-medium">{t("quality.fix")}: </span>
                  {finding.fix}
                  {fix && (
                    <Button size="sm" variant="secondary" className="ml-2 align-middle" disabled={applying} onClick={apply} aria-label={t("quality.docs.applyLabel", { from: fix.from, to: fix.to })}>
                      {t(applying ? "quality.docs.applying" : "quality.docs.apply")}
                    </Button>
                  )}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </li>
  );
}
