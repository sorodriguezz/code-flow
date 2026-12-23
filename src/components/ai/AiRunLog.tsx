import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AppWindow,
  Brain,
  Check,
  ChevronRight,
  Cpu,
  Globe,
  Library,
  Loader2,
  MessagesSquare,
  NotebookText,
  Pencil,
  Plug,
  RotateCcw,
  Square,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import { turnActivity, type ActivityGroup, type ActivityKind } from "../../lib/turnActivity";
import { useAiRunStore, type AiRunLine } from "../../state/aiRunStore";
import { buttonClass } from "../common/Button";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import type { RunPhase } from "../../lib/thinking/activity";
import { parseRunSteps, phaseOfSteps, phaseOfTool, touchedFiles, withDurations, type RunStep } from "../../lib/runSteps";
import { latestPlan } from "../../lib/runPlan";
import { canOpenRepoFile, openRepoFile } from "../../lib/openRepoFile";
import { openInCodeFlow } from "../../lib/webPreview";
import { PlanChecklist } from "./PlanChecklist";
import { ScriptStep } from "./ScriptStep";
import { lanesOf, shortModel, type SubagentLane } from "../../lib/subagentLanes";
import { useAccountName, useProviderAccounts } from "../../state/aiAccountsStore";

/**
 * A run, while it runs — and what it left behind afterwards.
 *
 * This is the whole "what is the model doing right now" surface, and it is **one** card wherever a
 * run is shown: the chats, the assistant panel, agent tasks, chains, reviews, stories, the pipeline
 * and container log analyses. Running, it has three parts:
 *
 * - **The gutter** holds the thinking mark (the design picked in Settings). It is told the phase,
 *   so a mark that can (the dot globe, the orb, the waves) lights up by what is happening.
 * - **The headline** is that phase in one word — Pensando, Leyendo, Editando… — read off the newest
 *   line the CLI printed (`lib/runSteps`), never cycled for effect. Beside it the engine, and on
 *   the right the elapsed time and the step count: the evidence that it is alive.
 * - **The feed** under it is the reasoning (when the engine streams it) and every step as a row,
 *   following its tail under a fade at both edges, the newest row pulsing while it runs.
 *
 * Finished (`running` false, a recorded `lines`), it folds into one quiet line — "Pensó 15 s ·
 * 5 pasos" — that opens to the same rows, wrapped and selectable: the reason anyone opens it is to
 * take a path or a stack trace out of it.
 *
 * A run that delegated (Claude Code's `Task`/`Agent`) draws its sub-agents as **lanes** under the
 * feed (`lib/subagentLanes`): one per sub-agent, its short description, the step it is on and a bar
 * for its span of the run, so the ones running side by side read as side by side. Their steps leave
 * the main feed — they are the lanes' — and a lane opens to them on a click. A lane that is done
 * folds to its one line (user's ask, 2026-10-26).
 *
 * `runId` is the id the caller minted and passed to the backend — what ties these lines, the timer
 * and the stop button to this particular run.
 */
export function AiRunLog({
  runId,
  lines: explicitLines,
  running,
  startedAt,
  label,
  durationMs,
  thinking,
  answering = false,
  density = "panel",
  showStop = true,
  onRetry,
  processesDocked,
  children,
  defaultOpen = false,
}: {
  /** The live run to follow. Omit when passing `lines` — a stored trace has no live run to stop. */
  runId?: string;
  /** A finished run's recorded trace, replayed instead of read from the live store. */
  lines?: AiRunLine[];
  /** Drives the stop button, the timer and the mark — a finished run keeps its log. */
  running: boolean;
  /** When the run actually began. Runs outlive the view that started them, so without this the
   * timer measured how long this card had been mounted — a run left in the background and
   * reopened five minutes later came back reading 0:00 and counting up from there. */
  startedAt?: number | null;
  /** Overrides the running headline with what the caller knows the run *is* ("Generating stories"),
   *  or a finished trace's line when there is no duration to say. */
  label?: string;
  /** A finished run's duration: the folded line then reads "Thought for 15 s". */
  durationMs?: number;
  /** The model's reasoning, streamed live or stored with the turn — shown at the top of the feed. */
  thinking?: string;
  /** The answer itself is streaming now: the headline says so, whatever the last step was. */
  answering?: boolean;
  /** `reading` is the chat workspace's column (larger mark and type); `panel` everything else. */
  density?: "reading" | "panel";
  /**
   * Whether this card draws its own Stop.
   *
   * The run is always stoppable; the question is who says so. In the AI panel and the agent tasks
   * this card is the only thing on screen that knows a run exists, so it has to carry the control.
   * In a chat it does not: the composer's send button has already become Stop, two centimetres
   * below and in the place the user's hand is. Two buttons for one action in one view read as two
   * different actions, so the chat passes `false` and keeps the one that is where you are typing.
   */
  showStop?: boolean;
  /** Stop this run and ask the same thing again — offered when the run has gone quiet, beside Stop,
   *  by the surfaces that know what "the same thing" is (the chats). */
  onRetry?: () => void;
  /** The surface follows the turn's background processes itself (`BackgroundDock`), limit and stop
   *  included: the quiet bar leaves them to it. */
  processesDocked?: boolean;
  /** Running only: drawn in the card's column under the feed — the chats put the answer being
   *  written here, so it sits beside the mark that is writing it. */
  children?: ReactNode;
  /** Finished only: start unfolded (a lazily read trace, opened by the click that fetched it). */
  defaultOpen?: boolean;
}) {
  const liveLines = useAiRunStore((s) => (runId ? s.linesByRun[runId] : undefined));
  const lines = explicitLines ?? liveLines;
  const allSteps = useMemo(() => parseRunSteps(lines), [lines]);
  const { lanes } = useMemo(() => lanesOf(lines), [lines]);
  const steps = useMemo(() => {
    const base = lanes.length > 0 ? parseRunSteps(mainFeedOf(lines)).filter((step) => !step.sub) : allSteps;
    // A live run's last step is still going: measured to now (as of this render), not left unmeasured.
    const lastAt = base.reduce((latest, step) => Math.max(latest, step.at ?? 0), 0);
    return withDurations(base, running ? Date.now() : lastAt);
  }, [allSteps, lanes, lines, running]);
  const laneSpan = { lanes, stepTotal: allSteps.length };
  // The agent's own plan, pinned above the run: where it is, without reading its whole log.
  const plan = useMemo(() => latestPlan(lines), [lines]);

  if (!running) {
    if (allSteps.length === 0 && !thinking?.trim()) return null;
    return (
      <>
        {plan && <PlanChecklist plan={plan} compact />}
        <FinishedRun
          steps={steps}
          laneSpan={laneSpan}
          thinking={thinking}
          durationMs={durationMs}
          label={label}
          density={density}
          defaultOpen={defaultOpen}
        />
      </>
    );
  }
  return (
    <>
    {plan && <PlanChecklist plan={plan} compact />}
    <LiveRun
      runId={runId}
      steps={steps}
      laneSpan={laneSpan}
      startedAt={startedAt ?? null}
      label={label}
      thinking={thinking}
      answering={answering}
      density={density}
      showStop={showStop}
      onRetry={onRetry}
      processesDocked={processesDocked}
    >
      {children}
    </LiveRun>
    </>
  );
}

/**
 * The lines as the main feed shows them once there are sub-agent lanes: without the rows that only
 * say a sub-agent started or ended — its `Agent`/`Task` call, "Subagente: «…»", "Subagente terminó".
 * The lanes say all of that, and saying it twice made the feed twice as long. Only the lines that
 * open or end a lane are looked at, so the main agent's own notes stay.
 */
function mainFeedOf(lines: readonly AiRunLine[] | undefined): AiRunLine[] {
  if (!lines) return [];
  return lines.map((line) => {
    if (!line.lanes?.some((mark) => mark.kind !== "step")) return line;
    const rows = line.text.split("\n").filter((row) => {
      if (row.startsWith("· ")) return false;
      const tool = /^⏵ ([^:]+?)(?::|$)/.exec(row);
      return !tool || phaseOfTool(tool[1].trim()) !== "delegate";
    });
    return { ...line, text: rows.join("\n") };
  });
}

const PHASE_LABEL: Record<RunPhase, TranslationKey> = {
  start: "ai.phaseStart",
  think: "ai.phaseThink",
  plan: "ai.phasePlan",
  read: "ai.phaseRead",
  search: "ai.phaseSearch",
  tool: "ai.phaseTool",
  edit: "ai.phaseEdit",
  run: "ai.phaseRun",
  delegate: "ai.phaseDelegate",
  write: "ai.phaseWrite",
  work: "ai.phaseWork",
  speak: "ai.phaseSpeak",
  listen: "ai.phaseListen",
};

type StepStatus = "run" | "ok" | "wait" | "stop";

/** A run's sub-agent lanes, and every step the run took — the main feed's and the lanes' — for the
 *  count beside the timer. */
interface LaneSpan {
  lanes: SubagentLane[];
  stepTotal: number;
}

function LiveRun({
  runId,
  steps,
  laneSpan,
  startedAt,
  label,
  thinking,
  answering,
  density,
  showStop,
  onRetry,
  processesDocked,
  children,
}: {
  runId?: string;
  steps: RunStep[];
  laneSpan: LaneSpan;
  startedAt: number | null;
  label?: string;
  thinking?: string;
  answering: boolean;
  density: "reading" | "panel";
  showStop: boolean;
  onRetry?: () => void;
  /** The surface follows the turn's background processes itself (`BackgroundDock`), limit and stop
   *  included: the quiet bar leaves them to it. */
  processesDocked?: boolean;
  children?: ReactNode;
}) {
  const t = useT();
  const reading = density === "reading";
  const cancelling = useAiRunStore((s) => (runId ? (s.cancelling[runId] ?? false) : false));
  const cancel = useAiRunStore((s) => s.cancel);
  const subagents = useAiRunStore((s) => (runId ? s.subagentsByRun[runId] : undefined));
  const idleLimit = useAiRunStore((s) => (runId ? (s.engineByRun[runId]?.idleLimitSecs ?? null) : null));
  /** The conversation is being summarised to fit the context window — quiet, and it can take a
   *  minute, so it is said in the headline instead of letting the run read as stalled. */
  const compacting = useAiRunStore((s) => (runId ? (s.compactingByRun[runId] ?? false) : false));
  const elapsed = useElapsed(startedAt);
  const quietFor = useQuiet(steps.length + (thinking?.length ?? 0), elapsed);
  /** Open unless the reader folded it. */
  const [folded, setFolded] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);

  // Which arrived last, reasoning or a step — Claude interleaves them, and the headline should say
  // "Pensando" while the reasoning grows and go back to the step when the next tool is called.
  const [lead, setLead] = useState<"think" | "steps">("steps");
  useEffect(() => {
    if (thinking) setLead("think");
  }, [thinking]);
  useEffect(() => {
    if (steps.length > 0) setLead("steps");
  }, [steps.length]);

  // Not while stopping: a run being killed is expected to say nothing, and announcing that as a
  // stall would be the app worrying about something it is doing itself.
  const quiet = !cancelling && !compacting && quietFor >= QUIET_AFTER_SECONDS;
  // Silence with a sub-agent out is the run working — its own output waits for theirs — so it is
  // said as that, in the ordinary colour, rather than as a stall.
  const tasks = subagents ? Object.values(subagents) : [];
  const open = tasks.filter((task) => !task.background);
  const lanes = laneSpan.lanes;
  const liveLanes = lanes.filter((lane) => lane.status === "live").length;
  const delegating = open.length > 0 || liveLanes > 0;
  const latest = open[open.length - 1];
  // Work the turn left in the background — a shell it started and did not wait for. Claude Code
  // answers and then keeps the run open until that work ends, saying nothing meanwhile; that is
  // said as the wait it is, soon, rather than four minutes later as a stall.
  const background = tasks.length - open.length;
  const waiting = background > 0 && !delegating && !cancelling && quietFor >= BACKGROUND_AFTER_SECONDS;
  // What the watchdog still allows, mirroring `gone_quiet`: three times the limit while a sub-agent
  // or a background task is out. Said, so a quiet run reads as something that ends by itself — not
  // a clock that runs on.
  const allowed = idleLimit === null ? null : idleLimit * (delegating || background > 0 ? SUBAGENT_IDLE_FACTOR : 1);
  const autoStopIn = allowed === null ? null : Math.max(0, allowed - quietFor);

  const phase: RunPhase = answering
    ? "write"
    : delegating
      ? "delegate"
      : lead === "think" && thinking
        ? "think"
        : phaseOfSteps(steps);
  const stalled = quiet && !delegating && background === 0;

  const headline = cancelling
    ? { id: "stopping", text: t("ai.stopping"), tone: "muted" as const }
    : compacting
      ? { id: "compacting", text: t("ai.compacting"), tone: "live" as const }
    : stalled
      ? { id: "quiet", text: t("ai.quietFor", { time: formatElapsed(quietFor) }), tone: "warn" as const }
      : quiet && delegating
        ? { id: "subagents", text: t("ai.subagentsWorking", { n: Math.max(open.length, liveLanes) }), tone: "live" as const }
        : waiting
          ? { id: "background", text: t("ai.backgroundWaiting", { n: background }), tone: "live" as const }
          : label
          ? { id: "label", text: label, tone: "live" as const }
          : { id: phase, text: t(PHASE_LABEL[phase]), tone: "live" as const };

  const lastIndex = steps.length - 1;
  const lastStatus: StepStatus = cancelling ? "stop" : stalled ? "wait" : "run";
  const hasFeed = steps.length > 0 || !!thinking?.trim() || (delegating && !!latest) || lanes.length > 0;
  const hasStepFeed = steps.length > 0 || !!thinking?.trim() || (delegating && !!latest && lanes.length === 0);
  const showFeed = hasFeed && !folded;
  const quietBar = quiet && runId && !(processesDocked && background > 0) && (onRetry || !showStop || (autoStopIn !== null && autoStopIn > 0));

  // Follow the tail, the way a terminal does — reasoning and steps arrive faster than they can be
  // read, and a box pinned to the top shows the same four lines for a minute.
  useLayoutEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [steps.length, thinking, showFeed, latest?.progress]);

  return (
    <div className={`cf-fade-in grid grid-cols-[auto_minmax(0,1fr)] ${reading ? "gap-x-3" : "gap-x-2.5"}`}>
      <div className={`flex items-center justify-center ${reading ? "h-8 w-8" : "h-7 w-[22px]"}`}>
        <ThinkingOrb
          size={reading ? "card" : "md"}
          activity={{ phase, quiet: stalled, stopping: cancelling }}
        />
      </div>
      <div className="min-w-0 space-y-2">
        <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${reading ? "min-h-8" : "min-h-7"}`}>
          <button
            type="button"
            onClick={() => setFolded((v) => !v)}
            disabled={!hasFeed}
            title={waiting ? t("ai.backgroundHint") : quiet ? (delegating ? t("ai.subagentsHint") : t("ai.quietHint")) : headline.text}
            aria-expanded={hasFeed ? showFeed : undefined}
            className="flex min-w-0 flex-auto items-center gap-1.5 text-left"
          >
            <SwapLabel id={headline.id} text={headline.text} tone={headline.tone} size={reading ? "text-[14px]" : "text-[13px]"} />
            {/* The lanes' count lives here, so the lanes need no title row of their own. */}
            {lanes.length > 0 && headline.id !== "subagents" && (
              <span className={`min-w-0 truncate text-[var(--cf-text-faint)] ${reading ? "text-[13px]" : "text-[12px]"}`}>
                · {laneCount(t, lanes.length)}
              </span>
            )}
            <RunEngineChip runId={runId} />
            {hasFeed && (
              <ChevronRight
                size={13}
                className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-200 ${showFeed ? "rotate-90" : ""}`}
              />
            )}
          </button>
          <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
            <span className="min-w-0 font-mono text-[11px] tabular-nums text-[var(--cf-text-faint)]">
              {formatElapsed(elapsed)}
              {reading && laneSpan.stepTotal > 0 && ` · ${stepCount(t, laneSpan.stepTotal)}`}
            </span>
            {runId && showStop && (
              <button
                type="button"
                onClick={() => void cancel(runId)}
                disabled={cancelling}
                title={t("ai.stopRun")}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                <Square size={10} className="fill-current" />
                {cancelling ? t("ai.stopping") : t("ai.stop")}
              </button>
            )}
          </div>
        </div>

        {compacting && !cancelling && (
          <div
            role="status"
            className={`cf-fade-in flex items-start gap-2 rounded-xl border border-[color-mix(in_srgb,var(--cf-accent)_35%,transparent)] bg-[var(--cf-accent-soft)] px-3 py-2 leading-snug text-[var(--cf-text)] ${reading ? "text-[13px]" : "text-[11.5px]"}`}
          >
            <Loader2 size={reading ? 14 : 12} className="mt-[2px] shrink-0 animate-spin text-[var(--cf-accent)]" />
            <span>{t("ai.compactingHint")}</span>
          </div>
        )}
        {((showFeed && hasStepFeed) || quietBar) && (
          <div className="overflow-hidden rounded-xl border border-[var(--cf-border)] bg-[var(--cf-sunken)]">
            {showFeed && hasStepFeed && (
              <div
                ref={feedRef}
                className={`cf-run-feed select-text overflow-y-auto ${reading ? "max-h-36 px-3.5 py-3" : "max-h-28 px-3 py-2.5"}`}
              >
                {thinking?.trim() && (
                  // Italic: the reasoning is the model talking to itself, and the slant is what
                  // keeps it from reading as part of the reply that follows.
                  <p
                    className={`mb-1.5 whitespace-pre-wrap italic leading-[1.65] text-[var(--cf-text-muted)] ${
                      reading ? "text-[13px]" : "text-[11.5px]"
                    }`}
                  >
                    {thinking.trim()}
                  </p>
                )}
                <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
                  {steps.map((step, i) => (
                    <StepRow
                      key={i}
                      step={step}
                      status={i === lastIndex ? lastStatus : "ok"}
                      slowest={slowestOf(steps)}
                      compact={!reading}
                    />
                  ))}
                  {/* The lanes say this better, one per sub-agent, where there are lanes. */}
                  {delegating && latest && lanes.length === 0 && (
                    <StepRow
                      step={{
                        kind: "note",
                        tool: "",
                        arg: `${latest.description}${latest.progress ? ` · ${latest.progress}` : ""}`,
                        text: "",
                        sub: true,
                        error: false,
                      }}
                      status="run"
                      compact={!reading}
                    />
                  )}
                </ul>
              </div>
            )}
            {/* What can be done about a quiet run, where the question arises: when it ends by
                itself, and the ways to end it now. Stop joins Retry here where the header has
                none (the chats, whose composer has its own) — beside Retry it is a choice between
                the two, not a second copy of one action. */}
            {quietBar && (
              <div
                className={`flex flex-wrap items-center gap-2 px-3 py-2 ${showFeed && hasStepFeed ? "border-t border-[var(--cf-border)]" : ""}`}
              >
                <span className="min-w-0 flex-1 text-[11px] text-[var(--cf-text-muted)]">
                  {autoStopIn !== null && autoStopIn > 0 ? t("ai.autoStopIn", { time: formatElapsed(autoStopIn) }) : null}
                </span>
                {onRetry && (
                  <button
                    onClick={onRetry}
                    disabled={cancelling}
                    title={t("ai.retryRunHint")}
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                  >
                    <RotateCcw size={11} />
                    {t("ai.retryRun")}
                  </button>
                )}
                {!showStop && (
                  <button
                    onClick={() => void cancel(runId)}
                    disabled={cancelling}
                    title={t("ai.stopRun")}
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                  >
                    <Square size={10} className="fill-current" />
                    {t("ai.stop")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {showFeed && lanes.length > 0 && (
          <SubagentLanes lanes={lanes} running compact={!reading} />
        )}

        {children}
      </div>
    </div>
  );
}

/** The longest measured step, or `undefined` when none was measured. */
function slowestOf(steps: RunStep[]): number | undefined {
  let longest = 0;
  for (const step of steps) if (step.ms !== undefined && step.ms > longest) longest = step.ms;
  return longest > 0 ? longest : undefined;
}

/** A finished run: one line that opens to the reasoning and every step, wrapped and selectable. */
function FinishedRun({
  steps,
  laneSpan,
  thinking,
  durationMs,
  label,
  density,
  defaultOpen,
}: {
  steps: RunStep[];
  laneSpan: LaneSpan;
  thinking?: string;
  durationMs?: number;
  label?: string;
  density: "reading" | "panel";
  defaultOpen: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(defaultOpen);
  const reading = density === "reading";
  const { lanes, stepTotal } = laneSpan;
  const count = stepTotal > 0 ? stepCount(t, stepTotal) : null;
  const delegated = lanes.length > 0 ? laneCount(t, lanes.length) : null;
  const headline =
    durationMs !== undefined && durationMs > 0
      ? [t("ai.thoughtFor", { time: formatThoughtTime(durationMs) }), count, delegated].filter(Boolean).join(" · ")
      : [label ?? (stepTotal > 0 ? t("ai.traceSteps", { n: stepTotal }) : t("ai.runOutput")), delegated].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`flex max-w-full items-center gap-1.5 rounded-md py-0.5 text-left text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text)] ${
          reading ? "text-[13px]" : "text-[12px]"
        }`}
      >
        <span className="truncate">{headline}</span>
        <ChevronRight size={13} className={`shrink-0 transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && (
        <div
          className={`cf-fade-in mt-1.5 max-h-72 select-text overflow-y-auto rounded-xl border border-[var(--cf-border)] bg-[var(--cf-sunken)] ${
            reading ? "px-3.5 py-3" : "px-3 py-2.5"
          }`}
        >
          {thinking?.trim() && (
            <p
              className={`mb-1.5 whitespace-pre-wrap italic leading-[1.65] text-[var(--cf-text-muted)] ${
                reading ? "text-[13px]" : "text-[11.5px]"
              }`}
            >
              {thinking.trim()}
            </p>
          )}
          <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
            {steps.map((step, i) => (
              <StepRow key={i} step={step} status="ok" compact wrap slowest={slowestOf(steps)} />
            ))}
          </ul>
          {lanes.length > 0 && (
            <div className={steps.length > 0 || thinking?.trim() ? "mt-2" : ""}>
              <SubagentLanes lanes={lanes} running={false} compact />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A run's sub-agents, one line each: what it was asked (the short description) — and, while it
 * works, the step it is on after it — its type, and how it is going, said in a word and drawn as the
 * row's bottom edge: a segment sweeping while it works, green once it finished, red if it failed.
 * One line a sub-agent, and the count in the run's headline rather than a title row: the chat is
 * for the answer. A click opens a lane's steps.
 */
function SubagentLanes({ lanes, running, compact }: { lanes: SubagentLane[]; running: boolean; compact: boolean }) {
  const t = useT();
  const [opened, setOpened] = useState<Record<string, boolean>>({});
  return (
    <ul
      className="cf-fade-in grid min-w-0 grid-cols-[minmax(0,1fr)] overflow-hidden rounded-xl border border-[var(--cf-border)]"
      title={t("ai.lanesHint")}
    >
      {lanes.map((lane, i) => {
        // A lane the run never heard the end of is not working any more once the run is over.
        const live = running && lane.status === "live";
        const open = opened[lane.id] ?? false;
        const last = lane.steps[lane.steps.length - 1];
        // Over without a word of its end: the run stopped (or was stopped) before it reported.
        const unfinished = !running && lane.status === "live";
        const state = live
          ? { label: t("ai.laneLive"), color: "text-[var(--cf-accent)]", fill: "cf-runstep-live bg-[var(--cf-accent)]" }
          : unfinished
            ? { label: t("ai.laneUnfinished"), color: "text-[var(--cf-text-faint)]", fill: "bg-[var(--cf-border-strong)]" }
            : lane.status === "failed"
              ? { label: t("ai.laneFailed"), color: "text-[var(--cf-danger)]", fill: "bg-[var(--cf-danger)]" }
              : { label: t("ai.laneDone"), color: "text-[var(--cf-success)]", fill: "bg-[var(--cf-success)]" };
        return (
          <li key={lane.id} className={i > 0 ? "border-t border-[var(--cf-border)]" : ""}>
            <button
              type="button"
              onClick={() => setOpened((current) => ({ ...current, [lane.id]: !open }))}
              aria-expanded={open}
              disabled={lane.steps.length === 0}
              className={`relative flex w-full min-w-0 items-center gap-2 text-left transition-colors hover:bg-[var(--cf-hover)] disabled:hover:bg-transparent ${
                compact ? "px-3 py-1.5" : "px-3.5 py-2"
              }`}
            >
              {/* A small head of its own while it works: the run's divides, and they join again (`traveller`). */}
              {live ? (
                <ThinkingOrb size="sm" seat="mate" activity={LANE_WORKS} />
              ) : (
                <span className={`mx-1 h-1.5 w-1.5 shrink-0 rounded-full ${state.fill}`} />
              )}
              <span className={`min-w-0 flex-1 truncate text-[var(--cf-text)] ${compact ? "text-[12px]" : "text-[13px]"}`}>
                {lane.description || t("ai.laneUnnamed")}
                {live && (
                  // Codex reports no steps of a sub-agent: it is working, and that is all it says.
                  <span className="font-mono text-[11px] text-[var(--cf-text-faint)]">
                    {" · "}
                    {last?.replace(/^⏵ /, "") ?? t("ai.phaseWork")}
                  </span>
                )}
              </span>
              {lane.type && (
                <span className="shrink-0 rounded-md bg-[var(--cf-hover)] px-1.5 font-mono text-[10px] leading-[18px] text-[var(--cf-text-muted)]">
                  {lane.type}
                </span>
              )}
              {lane.model && (
                // The model it ran on, as its steps report it (Claude Code): what the setting
                // «Modelo de los subagentes» changes, read back where it can be checked.
                <span
                  title={lane.model}
                  className="shrink-0 rounded-md bg-[var(--cf-hover)] px-1.5 font-mono text-[10px] leading-[18px] text-[var(--cf-text-muted)]"
                >
                  {shortModel(lane.model)}
                </span>
              )}
              <span className="shrink-0 text-[11px] tabular-nums">
                <span className={state.color}>{state.label}</span>
                {!live && lane.steps.length > 0 && (
                  <span className="text-[var(--cf-text-faint)]"> · {stepCount(t, lane.steps.length)}</span>
                )}
              </span>
              {lane.steps.length > 0 && (
                <ChevronRight
                  size={12}
                  className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-200 ${open ? "rotate-90" : ""}`}
                />
              )}
              {/* The row's bottom edge: moving while it works, full once it is over. */}
              <span className="absolute inset-x-0 bottom-0 block h-[2px] overflow-hidden bg-[var(--cf-border)]">
                {live ? (
                  <span className="cf-lane-progress absolute inset-y-0 left-0 w-1/3 bg-[var(--cf-accent)]" />
                ) : (
                  <span className={`absolute inset-0 ${state.fill}`} />
                )}
              </span>
            </button>
            {open && (
              <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] select-text px-3 pb-2 pl-6">
                {lane.steps.map((row, j) => (
                  <li
                    key={j}
                    className={`truncate font-mono text-[11px] leading-[1.6] text-[var(--cf-text-muted)] ${
                      live && j === lane.steps.length - 1 ? "text-[var(--cf-text)]" : ""
                    }`}
                    title={row}
                  >
                    {row.replace(/^⏵ /, "")}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const LANE_WORKS = { phase: "work" } as const;

const STATUS_KEY: Record<StepStatus, TranslationKey> = {
  run: "ai.stepRunning",
  ok: "ai.stepDone",
  wait: "ai.stepWaiting",
  stop: "ai.stepStopped",
};

/**
 * One row of the feed. A tool call is the tool and what it was called on, in mono, with a dot that
 * says how it went; the model's own words and the CLI's statuses are plain text under a faint dot.
 * `compact` drops the status word (narrow panels), `wrap` lets long lines wrap (finished traces).
 */
function StepRow({
  step,
  status,
  compact,
  wrap,
  slowest,
}: {
  step: RunStep;
  status: StepStatus;
  compact?: boolean;
  wrap?: boolean;
  /** The longest step of the run, for the bar's scale: the slowest reads full width. */
  slowest?: number;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const dot =
    step.error
      ? "bg-[var(--cf-warning)]"
      : status === "run"
        ? "cf-runstep-live bg-[var(--cf-accent)]"
        : status === "wait"
          ? "bg-[var(--cf-warning)]"
          : status === "stop" || step.kind !== "tool"
            ? "bg-[var(--cf-border-strong)]"
            : "bg-[var(--cf-success)]";
  const clip = wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate";
  // A CodeFlow script is one step that opens into its calls — drawn by the app's own records.
  if (step.script) {
    return (
      <li className="cf-runstep-in min-w-0 py-[2px]">
        <ScriptStep script={step.script} live={status === "run" || status === "wait"} reading={!compact} />
      </li>
    );
  }
  return (
    <li className={`cf-runstep-in flex min-w-0 gap-2 py-[3px] leading-[1.45] ${wrap ? "items-start" : "items-center"}`}>
      {/* The dot copies the line as it was printed — the command a tool ran — for pasting somewhere. */}
      <button
        type="button"
        title={copied ? t("ai.stepCopied") : t("ai.stepCopy")}
        aria-label={t("ai.stepCopy")}
        onClick={() => {
          const line = step.kind === "tool" ? [step.tool, step.arg].filter(Boolean).join(" ") : step.arg || step.text;
          void navigator.clipboard?.writeText(line).then(
            () => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            },
            () => undefined,
          );
        }}
        className={`flex h-3 w-3 shrink-0 cursor-copy items-center justify-center rounded-full hover:bg-[var(--cf-hover)] ${wrap ? "mt-[3px]" : ""}`}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${copied ? "bg-[var(--cf-accent)] ring-2 ring-[var(--cf-accent)]/40" : dot}`} />
      </button>
      {step.sub && <span className="shrink-0 font-mono text-[11px] text-[var(--cf-text-faint)]">↳</span>}
      {step.kind === "tool" ? (
        <span className="flex min-w-0 flex-1 gap-2 font-mono text-[11.5px]">
          <span title={step.tool} className={`min-w-0 font-medium text-[var(--cf-text)] ${step.arg ? "max-w-[60%]" : ""} ${clip}`}>
            {step.tool}
          </span>
          {step.arg && <span title={step.arg} className={`min-w-0 flex-1 text-[var(--cf-text-muted)] ${clip}`}>{step.arg}</span>}
        </span>
      ) : (
        <span
          className={`min-w-0 flex-1 text-[12px] ${clip} ${
            step.error ? "font-mono text-[11px] text-[var(--cf-warning)]" : step.kind === "note" ? "text-[var(--cf-text-faint)]" : "text-[var(--cf-text-muted)]"
          }`}
        >
          {step.arg}
        </span>
      )}
      {step.kind === "tool" && step.ms !== undefined && step.ms >= 1000 && (
        <span className="relative flex shrink-0 items-center gap-1 font-mono text-[10px] text-[var(--cf-text-faint)]" title={`${step.ms} ms`}>
          <span
            aria-hidden
            className="h-1 rounded-full bg-[var(--cf-accent)] opacity-60"
            style={{ width: `${Math.max(3, Math.round((Math.min(step.ms, slowest ?? step.ms) / (slowest ?? step.ms)) * 36))}px` }}
          />
          {formatThoughtTime(step.ms)}
        </span>
      )}
      {!compact && step.kind === "tool" && (
        <span
          className={`shrink-0 text-[10px] uppercase tracking-[0.06em] ${
            status === "run" ? "cf-text-shimmer" : status === "wait" ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-faint)]"
          }`}
        >
          {t(STATUS_KEY[status])}
        </span>
      )}
    </li>
  );
}

/**
 * The headline, swapping words the way the orb component does: the old one rises and blurs out as
 * the new one rises in. Keyed on `id` rather than the text, so a headline whose words tick (the
 * quiet timer) updates in place instead of animating every second.
 */
function SwapLabel({ id, text, tone, size }: { id: string; text: string; tone: "live" | "warn" | "muted"; size: string }) {
  const [shown, setShown] = useState({ id, text, tone, n: 0 });
  const [leaving, setLeaving] = useState<typeof shown | null>(null);
  if (shown.id !== id) {
    // Derived during render — React's pattern for state that follows a prop's previous value.
    setLeaving(shown);
    setShown({ id, text, tone, n: shown.n + 1 });
  } else if (shown.text !== text || shown.tone !== tone) {
    setShown({ ...shown, text, tone });
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(null), 280);
    return () => clearTimeout(timer);
  }, [leaving]);
  const toneClass = (value: typeof tone) =>
    value === "live" ? "cf-text-shimmer" : value === "warn" ? "text-[var(--cf-warning)]" : "text-[var(--cf-text-muted)]";
  return (
    <span className={`relative inline-grid min-w-0 grid-cols-[minmax(0,1fr)] font-semibold ${size}`}>
      {leaving && (
        <span key={`out-${leaving.n}`} aria-hidden className="cf-run-label-out truncate [grid-area:1/1]">
          <span className={toneClass(leaving.tone)}>{leaving.text}</span>
        </span>
      )}
      {/* The swap moves the outer span and the shimmer sweeps the inner one: one animation per
          element. Both on one element left the word a still gradient once the swap had played. */}
      <span key={`in-${shown.n}`} className={`truncate [grid-area:1/1] ${shown.n > 0 ? "cf-run-label-in" : ""}`}>
        <span className={toneClass(shown.tone)}>{shown.text}</span>
      </span>
    </span>
  );
}

/**
 * The files a finished turn read or changed, as numbered chips under its answer — its sources.
 * Clicking one opens it in the editor when it is a file of one of the app's repositories
 * (`lib/openRepoFile`); a path outside them — a temp file, something in the home folder — has no
 * editor to open in, and its path is copied instead, as every chip's used to be.
 */
export function RunFileChips({
  lines,
  density = "panel",
  exclude,
  bare = false,
  projectId = null,
}: {
  lines?: AiRunLine[];
  density?: "reading" | "panel";
  /** Files drawn elsewhere — the turn's changes card — and so left out here. */
  exclude?: (path: string) => boolean;
  /** Inside the sources panel, which names the group itself: no «Archivos» label in the row. */
  bare?: boolean;
  /** The repository a relative path is read against — the chat's own, when it has one. */
  projectId?: string | null;
}) {
  const t = useT();
  const files = useMemo(
    () => touchedFiles(parseRunSteps(lines), bare ? SOURCE_FILES_LIMIT : undefined).filter((file) => !exclude?.(file.path)),
    [lines, bare, exclude],
  );
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  if (files.length === 0) return null;
  const reading = density === "reading";
  return (
    <div className="cf-fade-in flex flex-wrap items-center gap-1.5">
      {!bare && (
        <span className="mr-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--cf-text-faint)]">
          {t("ai.touchedFiles")}
        </span>
      )}
      {files.map((file, i) => (
        <button
          key={file.path}
          type="button"
          title={canOpenRepoFile(file.path, projectId) ? t("ai.touchedFileOpen", { path: file.path }) : t("ai.touchedFileCopy", { path: file.path })}
          onClick={() => {
            if (openRepoFile(file.path, undefined, projectId)) return;
            void navigator.clipboard?.writeText(file.path).then(() => setCopied(file.path), () => undefined);
          }}
          className={`inline-flex max-w-[16rem] items-center gap-1.5 rounded-full py-0 pl-1 pr-2 font-mono text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] transition-colors hover:bg-[var(--cf-hover)] ${
            reading ? "h-6 text-[11.5px]" : "h-[22px] text-[10.5px]"
          }`}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--cf-surface-raised)] text-[9.5px] text-[var(--cf-text-muted)]">
            {copied === file.path ? <Check size={9} className="text-[var(--cf-success)]" /> : i + 1}
          </span>
          <span className="truncate">{file.path.split(/[\\/]/).pop()}</span>
          {file.edited && (
            <Pencil size={10} className="shrink-0 text-[var(--cf-warning)]" aria-label={t("ai.touchedFileEdited")} />
          )}
        </button>
      ))}
    </div>
  );
}

/** How many files the sources panel lists: it is opened to be read, unlike the old row under every
 *  answer, which stopped at eight. */
const SOURCE_FILES_LIMIT = 60;

/**
 * What a finished turn drew on besides the context it was given, counted for the «N fuentes» line:
 * the files it read (those the changes card shows left out) and every call of «Consultó».
 */
export function turnSourceCounts(lines: AiRunLine[] | undefined, exclude?: (path: string) => boolean): { files: number; consulted: number } {
  if (!lines || lines.length === 0) return { files: 0, consulted: 0 };
  const steps = parseRunSteps(lines);
  return {
    files: touchedFiles(steps, SOURCE_FILES_LIMIT).filter((file) => !exclude?.(file.path)).length,
    consulted: turnActivity(steps).reduce((sum, group) => sum + group.count, 0),
  };
}

const ACTIVITY_ICON: Record<ActivityKind, LucideIcon> = {
  memory: Brain,
  notes: NotebookText,
  reference: Library,
  chats: MessagesSquare,
  web: Globe,
  connector: Plug,
  app: AppWindow,
  command: SquareTerminal,
};

const ACTIVITY_LABEL: Record<ActivityKind, TranslationKey> = {
  memory: "ai.activity.memory",
  notes: "ai.activity.notes",
  reference: "ai.activity.reference",
  chats: "ai.activity.chats",
  web: "ai.activity.web",
  connector: "ai.activity.connector",
  app: "ai.activity.app",
  command: "ai.activity.command",
};

/**
 * «Consultó»: where a finished turn went besides the repository's files — memories, notes, reference
 * repositories, other chats, the web, connectors, the app's services, and the commands it ran — one
 * chip per kind with how many calls. A chip opens the list of what each call was about, selectable,
 * so «¿de dónde sacó eso?» is answered without opening the whole run log. See `lib/turnActivity`.
 */
export function RunActivityChips({
  lines,
  density = "panel",
  bare = false,
}: {
  lines?: AiRunLine[];
  density?: "reading" | "panel";
  /** Inside the sources panel, which names the group itself: no «Consultó» label in the row. */
  bare?: boolean;
}) {
  const t = useT();
  const groups = useMemo(() => turnActivity(parseRunSteps(lines)), [lines]);
  const [open, setOpen] = useState<string | null>(null);
  if (groups.length === 0) return null;
  const reading = density === "reading";
  const keyOf = (group: ActivityGroup) => (group.kind === "connector" ? `connector:${group.source}` : group.kind);
  const shown = groups.find((group) => keyOf(group) === open) ?? null;
  return (
    <div className="cf-fade-in flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        {!bare && (
          <span className="mr-0.5 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--cf-text-faint)]">{t("ai.activity.title")}</span>
        )}
        {groups.map((group) => {
          const key = keyOf(group);
          const Icon = ACTIVITY_ICON[group.kind];
          const label = group.kind === "connector" && group.source ? group.source : t(ACTIVITY_LABEL[group.kind]);
          const active = open === key;
          return (
            <button
              key={key}
              type="button"
              aria-expanded={active}
              title={group.items.slice(0, 12).join("\n")}
              onClick={() => setOpen(active ? null : key)}
              className={`inline-flex max-w-[16rem] items-center gap-1.5 rounded-full py-0 pl-1.5 pr-2 text-[var(--cf-text)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)] transition-colors hover:bg-[var(--cf-hover)] ${
                active ? "bg-[var(--cf-hover)]" : ""
              } ${reading ? "h-6 text-[11.5px]" : "h-[22px] text-[10.5px]"}`}
            >
              <Icon size={reading ? 12 : 11} className="shrink-0 text-[var(--cf-text-muted)]" />
              <span className="truncate">{label}</span>
              <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">{group.count}</span>
            </button>
          );
        })}
      </div>
      {shown && shown.items.length > 0 && (
        <ul className="max-h-40 select-text overflow-y-auto rounded-md px-2 py-1 font-mono text-[10.5px] leading-relaxed text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border)]">
          {shown.items.map((item) => {
            // A page it read is one click away; anything else is what the call was about, as text.
            const url = /^https?:\/\/\S+$/i.test(item.trim()) ? item.trim() : null;
            return (
              <li key={item} className="truncate" title={item}>
                {url ? (
                  <button type="button" onClick={() => openInCodeFlow(url)} className="max-w-full truncate text-left text-[var(--cf-accent)] hover:underline">
                    {item}
                  </button>
                ) : (
                  item
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * The engine and model behind a running turn, as a quiet chip: `Claude · opus-4.5`.
 *
 * Reads the run's own announcement rather than the settings: which provider and model a task gets
 * is decided by per-task routing, so the answer belongs to the run, not to the screen showing it.
 * Renders nothing until the backend has said (a run has no engine for its first instant) and
 * nothing at all for a stored trace with no live run.
 *
 * The model id is shown as the CLI takes it, only stripped of a provider prefix (`anthropic/…`,
 * `openai/…`) that repeats what the engine name already said. An empty model means nothing was
 * forced and the CLI is picking its own default — the chip then names the engine alone, because
 * printing a model this app didn't choose would be a guess presented as fact.
 */
export function RunEngineChip({ runId }: { runId?: string }) {
  const t = useT();
  const engine = useAiRunStore((s) => (runId ? (s.engineByRun[runId] ?? null) : null));
  const accountNameOf = useAccountName();
  const accounts = useProviderAccounts(engine?.providerId);
  if (!engine) return null;
  const { engine: name, model } = engine;
  // Which account answers, only where there is more than the CLI's own to tell apart.
  const account = accounts.length > 0 ? accountNameOf(engine.providerId, engine.accountId) : null;
  const short = model.includes("/") ? model.slice(model.lastIndexOf("/") + 1) : model;
  return (
    // The composer's engine chip at run size: the same pill and hairline, so "what answers" reads
    // the same before the run and during it.
    <span
      title={[model ? `${name} · ${model}` : t("ai.engineDefaultModel", { engine: name }), account].filter(Boolean).join(" · ")}
      className="inline-flex h-5 min-w-0 shrink items-center gap-1 overflow-hidden rounded-full px-2 text-[11px] font-medium text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border-strong)]"
    >
      <Cpu size={11} className="shrink-0" />
      <span className="truncate">{[short ? `${name} · ${short}` : name, account].filter(Boolean).join(" · ")}</span>
    </span>
  );
}

/**
 * How long a run may print nothing before the card says so.
 *
 * Four minutes, and the number is chosen against the *quietest* engine rather than the chattiest.
 * Every CLI here emits an event stream while it works — steps, tool calls, reasoning — so silence
 * is not how any of them behave normally, not even the ones that withhold the reply itself until
 * the end. What it does look like is a run blocked before it ever reached the model: an MCP server
 * that never completed its handshake, an auth flow waiting for a browser nobody can open in a
 * headless run. Those hang indefinitely, because nothing in `ai.rs` times a child out — `Stop` is
 * the only way out and this is the only thing that will tell you to reach for it.
 *
 * Generous on purpose. The cost of being late is a few more minutes of an already-wasted wait; the
 * cost of being early is crying stall on a model that was thinking.
 */
const QUIET_AFTER_SECONDS = 240;

/** Seconds of silence, with background work out, before the card says it is waiting on it — long
 *  enough that a turn still writing its answer is not interrupted by the label. */
const BACKGROUND_AFTER_SECONDS = 8;

/** `ai_runs::SUBAGENT_IDLE_FACTOR`: how many times the silence the watchdog allows while a sub-agent
 *  is out. Mirrored so the countdown says what the backend will actually do. */
const SUBAGENT_IDLE_FACTOR = 3;

/**
 * Seconds since the run last showed a sign of life — a line, or more reasoning.
 *
 * Measured two ways, deliberately. A run that has shown **nothing** has been quiet for its whole
 * life, so that one is simply the elapsed time and is exact — and it is also the case this exists
 * for. Once something has arrived the clock restarts from when this card *saw* it, which
 * under-reports for a card that adopted a run already in flight: it cannot know when the last line
 * landed, and under-reporting silence is the only direction that never invents it.
 *
 * `elapsed` is passed in rather than timed again — it already ticks once a second, which is the
 * beat this needs, and a second interval would only duplicate it.
 */
function useQuiet(signs: number, elapsed: number): number {
  const since = useRef(Date.now());
  useEffect(() => {
    since.current = Date.now();
  }, [signs]);
  if (signs === 0) return elapsed;
  return Math.max(0, Math.floor((Date.now() - since.current) / 1000));
}

/** Seconds since the run started, ticking while it does. Counted from `startedAt` when the caller
 * knows it — mount time is only a fallback for a run whose start nobody recorded. */
function useElapsed(startedAt: number | null): number {
  const [mountedAt] = useState(() => Date.now());
  const started = startedAt ?? mountedAt;
  const [seconds, setSeconds] = useState(() => Math.max(0, Math.floor((Date.now() - started) / 1000)));
  useEffect(() => {
    const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [started]);
  return seconds;
}

/** `m:ss` under an hour, `h:mm:ss` over it — a review that runs that long has earned the extra field. */
function formatElapsed(seconds: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  if (seconds < 3600) return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`;
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
}

/** "1 paso", "5 pasos" — the one step is said in the singular. */
function stepCount(t: ReturnType<typeof useT>, n: number): string {
  return n === 1 ? t("ai.stepOne") : t("ai.stepsN", { n: String(n) });
}

/** "1 subagente", "3 subagentes". */
function laneCount(t: ReturnType<typeof useT>, n: number): string {
  return n === 1 ? t("ai.laneOne") : t("ai.lanesN", { n: String(n) });
}

/** "15 s", "2 min 05 s" — a duration said as one, for the folded line of a finished run. */
export function formatThoughtTime(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  if (total < 60) return `${total} s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return seconds ? `${minutes} min ${String(seconds).padStart(2, "0")} s` : `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
