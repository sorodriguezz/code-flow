import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Bot, Check, ChevronRight, Loader2, RotateCcw, Square, X } from "lucide-react";
import { clock, lastLine, QUIET_SECS, runningTasks, span, waitOf, type BackgroundStatus, type BackgroundTask } from "../../lib/backgroundTasks";
import { chatBackgroundStop, chatBackgroundWait } from "../../lib/tauri/commands";
import { useAiRunStore } from "../../state/aiRunStore";
import { useT } from "../../state/languageStore";
import { buttonClass } from "../common/Button";
import "./backgroundDock.css";

const ORDER: Record<BackgroundStatus, number> = { failed: 0, running: 1, stopped: 2, ok: 3 };
/** How long «¿Detener?» waits for its second click. */
const SURE_MS = 4000;

/**
 * The processes a turn left running, over the composer (user, 2026-12-22): what they are and how
 * they go, how long they are waited for, and a stop for each. Folded to two lines unless opened,
 * and folded again when a message is sent — the chat goes on meanwhile. It is there while the run
 * is, and leaves with it once the assistant has reported back.
 */
export function BackgroundDock({ runId, onRestart }: { runId: string | null | undefined; onRestart?: () => void }) {
  const state = useAiRunStore((s) => (runId ? s.backgroundByRun[runId] : undefined));
  const idleLimit = useAiRunStore((s) => (runId ? (s.engineByRun[runId]?.idleLimitSecs ?? null) : null));
  const running = runningTasks(state);
  if (!runId || !state || state.tasks.length === 0 || (running.length === 0 && !state.followed)) return null;
  // One dock per run: what was open in the last one is not this one's.
  return <Dock key={runId} runId={runId} idleLimit={idleLimit} onRestart={onRestart} />;
}

function Dock({ runId, idleLimit, onRestart }: { runId: string; idleLimit: number | null; onRestart?: () => void }) {
  const t = useT();
  const state = useAiRunStore((s) => s.backgroundByRun[runId]);
  const [open, setOpen] = useState(false);
  const [limitOpen, setLimitOpen] = useState(false);
  const [shown, setShown] = useState<string | null>(null);
  const [stopping, setStopping] = useState<Record<string, true>>({});
  const [sure, ask] = useSure();
  const now = useNow();

  // A message sent folds it: the conversation is what is being looked at.
  const read = state?.read ?? 0;
  useEffect(() => {
    if (read === 0) return;
    setOpen(false);
    setLimitOpen(false);
  }, [read]);

  if (!state) return null;
  const running = runningTasks(state);
  const one = running.length === 1 ? running[0] : null;
  const wait = waitOf(state, idleLimit, now);
  const waiting = running.length > 0;
  const calm = waiting && !wait.last && wait.quiet >= QUIET_SECS;
  const count = (status: BackgroundStatus) => state.tasks.filter((task) => task.status === status).length;
  const failed = count("failed");
  const longest = Math.max(0, ...running.map((task) => (now - task.startedAt) / 1000));

  const stop = (tasks: BackgroundTask[]) => {
    setStopping((before) => ({ ...before, ...Object.fromEntries(tasks.map((task) => [task.id, true as const])) }));
    void Promise.all(tasks.map((task) => chatBackgroundStop(runId, task.id).catch(() => false))).then((stopped) => {
      // A run that cannot stop them one by one is stopped whole; what it answered is kept.
      if (stopped.every((ok) => !ok) && tasks.length === running.length) void useAiRunStore.getState().cancel(runId);
      if (stopped.some((ok) => !ok)) setStopping({});
    });
  };
  const setLimit = (seconds: number | null) =>
    // One already used up would end it on the click: the count starts again.
    void chatBackgroundWait(runId, seconds === null ? null : Math.max(1, Math.round(seconds / 60)), seconds !== null && wait.quiet >= seconds * 0.9).catch(() => false);

  const tally: ReactNode[] = [];
  if (failed > 0) tally.push(<span key="failed" className="font-semibold text-[var(--cf-danger)]">{failed === 1 ? t("ai.bg.failedOne") : t("ai.bg.failedN", { n: failed })}</span>);
  if (count("ok") > 0) tally.push(<span key="ok">{count("ok") === 1 ? t("ai.bg.okOne") : t("ai.bg.okN", { n: count("ok") })}</span>);
  if (count("stopped") > 0) tally.push(<span key="stopped">{count("stopped") === 1 ? t("ai.bg.stoppedOne") : t("ai.bg.stoppedN", { n: count("stopped") })}</span>);
  if (calm) tally.push(<span key="quiet">{t("ai.bg.quiet", { time: span(wait.quiet) })}</span>);
  if (one && lastLine(one)) tally.push(<code key="line" className="font-mono text-[0.95em]">{lastLine(one)}</code>);
  else if (running.length > 1) tally.push(<span key="names">{running.map((task) => task.label).join(", ")}</span>);

  const title = one ? one.label || one.command : running.length > 1 ? t("ai.bg.count", { n: running.length }) : t("ai.bg.done");
  const rows = [...state.tasks].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const limits = wait.base === null ? [] : [wait.base, wait.base * 2];
  const allStopping = waiting && running.every((task) => stopping[task.id]);

  return (
    <section className="cf-bgdock cf-fade-in" data-last={wait.last || undefined} aria-label={title ?? undefined}>
      <div className="flex min-h-[46px] items-center gap-1.5 py-1.5 pl-1.5 pr-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          title={open ? t("ai.bg.hide") : t("ai.bg.show")}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1 py-0.5 text-left hover:bg-[var(--cf-hover)]"
        >
          <ChevronRight size={13} className={`shrink-0 text-[var(--cf-text-faint)] transition-transform duration-200 ${open ? "rotate-90" : ""}`} />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--cf-text)]">{title}</span>
              {longest > 0 && <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--cf-text-muted)]">{clock(longest)}</span>}
              <span className="cf-bgdock-pips" aria-hidden>
                {state.tasks.slice(-12).map((task) => (
                  <i key={task.id} data-status={task.status} />
                ))}
              </span>
            </span>
            <span className="block min-h-[17px] truncate text-[11.5px] leading-[17px] text-[var(--cf-text-muted)]">
              {tally.map((piece, i) => (
                <span key={i}>
                  {i > 0 && " · "}
                  {piece}
                </span>
              ))}
            </span>
          </span>
        </button>
        {limits.length > 0 && waiting && !wait.last && (wait.quiet >= QUIET_SECS || limitOpen || state.limitSecs === null) && (
          <button
            type="button"
            onClick={() => setLimitOpen((value) => !value)}
            aria-expanded={limitOpen}
            title={t("ai.bg.limitHint")}
            className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-lg px-2 text-[11.5px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] aria-expanded:bg-[var(--cf-hover)] aria-expanded:text-[var(--cf-text)]"
          >
            <span className="cf-bgdock-ring" style={share(wait.left === null ? 1 : wait.left / (wait.limit || 1))} aria-hidden />
            {wait.left === null ? t("ai.bg.noLimit") : span(wait.left)}
          </button>
        )}
        {waiting && !wait.last && (
          <button
            type="button"
            disabled={allStopping}
            onClick={() => ask("all", () => stop(running))}
            className={buttonClass({ variant: sure === "all" ? "danger" : "ghost", size: "sm" })}
          >
            {allStopping ? t("ai.stopping") : sure === "all" ? t("ai.bg.stopSure") : one ? t("ai.bg.stop") : t("ai.bg.stopAll")}
          </button>
        )}
      </div>

      <Fold open={limitOpen && waiting && !wait.last}>
        <div className="border-t border-[var(--cf-border)] bg-[var(--cf-sunken)] px-3 pb-2 pt-2.5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="min-w-0 flex-[1_1_190px] text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
              <span className="block text-[12px] font-semibold text-[var(--cf-text)]">{t("ai.bg.limit")}</span>
              {wait.left === null ? t("ai.bg.limitNoneText") : t("ai.bg.limitText", { quiet: span(wait.quiet), left: span(wait.left) })}
            </span>
            <span role="group" aria-label={t("ai.bg.limit")} className="inline-flex gap-0.5 rounded-lg bg-[var(--cf-hover)] p-0.5">
              {[...limits, null].map((seconds) => (
                <button
                  key={String(seconds)}
                  type="button"
                  aria-pressed={wait.limit === seconds}
                  onClick={() => setLimit(seconds)}
                  className="h-6 whitespace-nowrap rounded-md px-2.5 text-[11.5px] font-medium text-[var(--cf-text-muted)] hover:text-[var(--cf-text)] aria-pressed:bg-[var(--cf-surface-raised)] aria-pressed:text-[var(--cf-text)] aria-pressed:shadow-[0_1px_2px_rgb(0_0_0/0.16)]"
                >
                  {seconds === null ? t("ai.bg.noLimit") : span(seconds)}
                </button>
              ))}
            </span>
          </div>
          <div className={`mt-2.5 h-1 overflow-hidden rounded-full bg-[var(--cf-border)] ${wait.limit === null ? "opacity-40" : ""}`}>
            <div className="h-full rounded-full bg-[var(--cf-text-muted)] transition-[width] duration-500" style={{ width: `${wait.limit ? Math.min(100, (wait.quiet / wait.limit) * 100) : 0}%` }} />
          </div>
          {onRestart && (
            <button
              type="button"
              onClick={() => ask("restart", onRestart)}
              title={t("ai.bg.restartHint")}
              className={`mt-1.5 flex items-center gap-1.5 rounded-md py-1 text-[11.5px] ${sure === "restart" ? "text-[var(--cf-danger)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"}`}
            >
              <RotateCcw size={11} />
              {sure === "restart" ? t("ai.bg.restartSure") : t("ai.bg.restart")}
            </button>
          )}
        </div>
      </Fold>

      <Fold open={wait.last}>
        <div role="status" className="cf-bgdock-last flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <span className="cf-bgdock-count" style={share((wait.left ?? 0) / wait.lastCall)}>
            <span>{clock(wait.left ?? 0)}</span>
          </span>
          <span className="min-w-0 flex-[1_1_150px] text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
            <span className="block text-[12.5px] font-semibold text-[var(--cf-text)]">{t("ai.bg.lastTitle")}</span>
            {one ? t("ai.bg.lastOne", { name: one.label, time: span(wait.quiet) }) : t("ai.bg.lastN", { time: span(wait.quiet) })}
          </span>
          <span className="ml-auto flex items-center gap-1.5">
            <button type="button" disabled={allStopping} onClick={() => stop(running)} className={buttonClass({ variant: "secondary", size: "sm" })}>
              {allStopping ? t("ai.stopping") : t("ai.bg.stop")}
            </button>
            <button
              type="button"
              onClick={() => void chatBackgroundWait(runId, Math.max(1, Math.round((wait.limit ?? 3600) / 60)), true).catch(() => false)}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {t("ai.bg.wait", { time: span(wait.limit ?? 3600) })}
            </button>
          </span>
        </div>
      </Fold>

      <Fold open={open}>
        <ul className="max-h-[38vh] overflow-y-auto border-t border-[var(--cf-border)] py-1">
          {rows.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              now={now}
              shown={shown === task.id}
              onShow={() => setShown((id) => (id === task.id ? null : task.id))}
              sure={sure === task.id}
              stopping={!!stopping[task.id]}
              onStop={() => ask(task.id, () => stop([task]))}
            />
          ))}
        </ul>
      </Fold>
    </section>
  );
}

function TaskRow({ task, now, shown, onShow, sure, stopping, onStop }: { task: BackgroundTask; now: number; shown: boolean; onShow: () => void; sure: boolean; stopping: boolean; onStop: () => void }) {
  const t = useT();
  const live = task.status === "running";
  return (
    <li>
      <div className="flex min-h-[32px] items-center gap-1.5 pr-2 hover:bg-[var(--cf-hover)]">
        <button type="button" onClick={onShow} aria-expanded={shown} className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-3 text-left text-[12px]">
          <TaskMark status={task.status} />
          {task.agent && <Bot size={12} className="shrink-0 text-[var(--cf-text-muted)]" aria-label={t("ai.bg.agent")} />}
          <span className="min-w-0 max-w-[55%] shrink-0 truncate text-[var(--cf-text)]">{task.label || task.command}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-muted)]">{lastLine(task)}</span>
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--cf-text-muted)]">{clock(((task.endedAt ?? now) - task.startedAt) / 1000)}</span>
        </button>
        {live ? (
          <button
            type="button"
            disabled={stopping}
            onClick={onStop}
            title={t("ai.bg.stopOne", { name: task.label })}
            aria-label={sure ? t("ai.bg.stopSure") : t("ai.bg.stopOne", { name: task.label })}
            className={`flex h-[24px] shrink-0 items-center justify-center rounded-md px-1.5 text-[11px] font-medium ${
              sure ? "bg-[color-mix(in_oklab,var(--cf-danger)_14%,transparent)] text-[var(--cf-danger)]" : "min-w-[24px] text-[var(--cf-text-muted)] hover:text-[var(--cf-danger)]"
            }`}
          >
            {stopping ? <Loader2 size={11} className="animate-spin" /> : sure ? t("ai.bg.stopSure") : <Square size={9} className="fill-current" />}
          </button>
        ) : (
          <span className="w-6 shrink-0" />
        )}
      </div>
      <Fold open={shown}>
        <div className="mx-3 mb-2 mt-0.5 space-y-1.5 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-sunken)] px-2.5 py-2 font-mono text-[11px] leading-relaxed">
          {task.command && <p className="select-text whitespace-pre-wrap break-all text-[var(--cf-text)]">$ {task.command}</p>}
          {shown && <Tail text={task.tail} empty={t("ai.bg.noOutput")} />}
        </div>
      </Fold>
    </li>
  );
}

/** The output, kept at its end as it grows unless it was scrolled up. */
function Tail({ text, empty }: { text: string; empty: string }) {
  const box = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (box.current && follow.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  return (
    <pre
      ref={box}
      onScroll={(event) => {
        const el = event.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-40 select-text overflow-auto whitespace-pre-wrap break-all text-[var(--cf-text-muted)]"
    >
      {text.trimEnd() || empty}
    </pre>
  );
}

export function TaskMark({ status }: { status: BackgroundStatus }) {
  const t = useT();
  const label = t(`ai.bg.status.${status}` as const);
  if (status === "running") return <Loader2 size={13} aria-label={label} className="shrink-0 animate-spin text-[var(--cf-accent)]" />;
  if (status === "ok") return <Check size={13} aria-label={label} className="shrink-0 text-[var(--cf-success)]" />;
  if (status === "failed") return <X size={13} aria-label={label} className="shrink-0 text-[var(--cf-danger)]" />;
  return <Square size={10} aria-label={label} className="mx-[1.5px] shrink-0 fill-current text-[var(--cf-text-faint)]" />;
}

/** What unfolds by growing. Closed, nothing in it takes the focus. */
function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div className="cf-bgdock-fold" data-open={open || undefined} inert={!open}>
      <div>{children}</div>
    </div>
  );
}

const share = (of: number): CSSProperties => ({ "--share": `${Math.round(Math.max(0, Math.min(1, of)) * 1000) / 10}%` }) as CSSProperties;

/** A second click on the same button within a few seconds is the yes. */
function useSure(): [string | null, (id: string, yes: () => void) => void] {
  const [sure, setSure] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [
    sure,
    (id, yes) => {
      window.clearTimeout(timer.current);
      if (sure === id) {
        setSure(null);
        yes();
        return;
      }
      setSure(id);
      timer.current = window.setTimeout(() => setSure(null), SURE_MS);
    },
  ];
}

function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}
