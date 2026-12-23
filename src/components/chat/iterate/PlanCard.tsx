import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, ChevronDown, CirclePause, ListTodo, Loader2, MessageSquare, Pencil, Play, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { buttonClass } from "../../common/Button";
import { fieldClass } from "../../common/recipes";
import { commentCount, freshPlanState, segmentsOf, type ChatPlan, type ChatPlanStep, type PlanStepState } from "../../../lib/chatPlan";
import { isModClick } from "../../../lib/keys";
import { useT } from "../../../state/languageStore";
import { useChatIterationContext, type ActivePlanControls } from "./context";

export const CARD = "mt-1 min-w-0 overflow-hidden rounded-[10px] bg-[var(--cf-surface-raised)] text-[12.5px] shadow-[inset_0_0_0_1px_var(--cf-border)]";
const AREA = fieldClass({ className: "w-full resize-y py-1.5 leading-snug !h-auto" });

/**
 * The plan an answer ends with (`lib/chatPlan`). The conversation's latest one is the user's to work
 * on — comment, edit, reorder and remove steps, mark where to stop — and to run, stretch by stretch;
 * an earlier one folds into a line.
 */
export function PlanCard({ plan }: { plan: ChatPlan }) {
  const active = useChatIterationContext()?.plan ?? null;
  return active && active.key === plan.key ? <LivePlan plan={plan} controls={active} /> : <PastPlan plan={plan} />;
}

function PastPlan({ plan }: { plan: ChatPlan }) {
  const t = useT();
  const inChat = useChatIterationContext() !== null;
  const [open, setOpen] = useState(!inChat);
  return (
    <div className={CARD}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full min-w-0 items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-[var(--cf-hover)]">
        <ListTodo size={13} className="shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0 flex-1 truncate font-medium text-[var(--cf-text)]">{t(plan.steps.length === 1 ? "iterate.plan.titleOne" : "iterate.plan.title", { n: plan.steps.length })}</span>
        {inChat && <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">{t("iterate.plan.earlier")}</span>}
        <ChevronDown size={11} className={`shrink-0 text-[var(--cf-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <ol className="space-y-1.5 border-t border-[var(--cf-border)] px-2.5 py-2">
          {plan.steps.map((step, i) => (
            <li key={i} className="flex min-w-0 gap-2">
              <StepMark n={i + 1} />
              <StepText step={step} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function StepMark({ n, state }: { n: number; state?: "done" | "running" | "failed" }) {
  if (state === "done")
    return (
      <span className="mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-[color-mix(in_oklab,var(--cf-success)_16%,transparent)] text-[var(--cf-success)]">
        <Check size={11} />
      </span>
    );
  if (state === "running")
    return (
      <span className="mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center text-[var(--cf-accent)]">
        <Loader2 size={13} className="animate-spin" />
      </span>
    );
  return (
    <span
      className={`mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full font-mono text-[10.5px] font-semibold ${
        state === "failed" ? "text-[var(--cf-danger)] shadow-[inset_0_0_0_1px_var(--cf-danger)]" : "text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border)]"
      }`}
    >
      {n}
    </span>
  );
}

function StepText({ step, muted = false }: { step: ChatPlanStep; muted?: boolean }) {
  return (
    <div className="min-w-0 flex-1 select-text [overflow-wrap:anywhere]">
      <p className={`font-medium leading-snug ${muted ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>{step.title}</p>
      {step.detail && <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-snug text-[var(--cf-text-muted)]">{step.detail}</p>}
      {step.files.length > 0 && (
        <p className="mt-1 flex min-w-0 flex-wrap gap-1">
          {step.files.map((file) => (
            <span key={file} title={file} className="max-w-full truncate rounded bg-[var(--cf-hover)] px-1.5 py-px font-mono text-[10.5px] text-[var(--cf-text-muted)]">
              {file}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

function StepAction({ label, onClick, disabled, on, danger, children }: { label: string; onClick: () => void; disabled?: boolean; on?: boolean; danger?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={`flex h-6 w-6 items-center justify-center rounded-md hover:bg-[var(--cf-hover)] disabled:opacity-35 ${
        on ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"
      } ${danger ? "hover:text-[var(--cf-danger)]" : "hover:text-[var(--cf-text)]"}`}
    >
      {children}
    </button>
  );
}

type Writing = { id: string; what: "edit" | "comment" } | null;

function LivePlan({ plan, controls }: { plan: ChatPlan; controls: ActivePlanControls }) {
  const t = useT();
  const { state, progress, canAct } = controls;
  const [open, setOpen] = useState(true);
  const [writing, setWriting] = useState<Writing>(null);
  const { steps } = state;
  const isPending = (step: PlanStepState | undefined) => !!step && progress.pending.some((p) => p.id === step.id);
  const comments = commentCount({ ...state, steps: progress.pending });
  const stretches = segmentsOf(progress.pending);
  const paused = progress.phase === "paused";
  const touched = state.sent.length === 0 && JSON.stringify(freshPlanState(plan).steps) !== JSON.stringify(steps);

  const update = (id: string, change: Partial<PlanStepState>) => controls.change({ ...state, steps: steps.map((s) => (s.id === id ? { ...s, ...change } : s)) });
  const move = (index: number, by: -1 | 1) => {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    controls.change({ ...state, steps: next });
  };
  const add = () => {
    const id = crypto.randomUUID();
    controls.change({ ...state, steps: [...steps, { id, title: t("iterate.plan.newStep"), detail: "", files: [], comment: "", pauseAfter: false }] });
    setWriting({ id, what: "edit" });
  };

  const status =
    progress.phase === "running"
      ? t("iterate.plan.running")
      : progress.phase === "done"
        ? t("iterate.plan.done")
        : progress.phase === "failed"
          ? t("iterate.plan.failed")
          : t("iterate.plan.progress", { done: progress.doneIds.size, total: steps.length });

  return (
    <section className={CARD} aria-label={t("iterate.plan.title", { n: steps.length })}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full min-w-0 items-center gap-1.5 px-2.5 py-1.5 text-left hover:bg-[var(--cf-hover)]">
        <ListTodo size={13} className="shrink-0 text-[var(--cf-accent)]" />
        <span className="min-w-0 flex-1 truncate font-semibold text-[var(--cf-text)]">{t(steps.length === 1 ? "iterate.plan.titleOne" : "iterate.plan.title", { n: steps.length })}</span>
        <span role="status" className={`shrink-0 text-[11px] ${progress.phase === "failed" ? "text-[var(--cf-danger)]" : progress.phase === "done" ? "text-[var(--cf-success)]" : "text-[var(--cf-text-muted)]"}`}>
          {progress.phase === "review" ? t("iterate.plan.review") : status}
        </span>
        <ChevronDown size={11} className={`shrink-0 text-[var(--cf-text-muted)] transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <>
          <ol className="border-t border-[var(--cf-border)] px-2.5 py-1">
            {steps.map((step, i) => {
              const pending = isPending(step);
              const mark = progress.doneIds.has(step.id) ? "done" : progress.currentIds.has(step.id) ? (progress.phase === "running" ? "running" : "failed") : undefined;
              const editing = writing?.id === step.id ? writing.what : null;
              return (
                <li key={step.id} className="border-b border-[var(--cf-border)] py-1.5 last:border-b-0">
                  <div className="flex min-w-0 gap-2">
                    <StepMark n={i + 1} state={mark} />
                    {editing === "edit" ? (
                      <StepForm step={step} onCancel={() => setWriting(null)} onSave={(change) => (update(step.id, change), setWriting(null))} />
                    ) : (
                      <StepText step={step} muted={mark === "done"} />
                    )}
                  </div>
                  {step.comment && editing !== "comment" && (
                    <button
                      type="button"
                      disabled={!pending}
                      onClick={() => setWriting({ id: step.id, what: "comment" })}
                      className="ml-[26px] mt-1 flex max-w-full items-start gap-1.5 rounded-md bg-[var(--cf-accent-soft)] px-2 py-1 text-left text-[12px] leading-snug text-[var(--cf-text)]"
                    >
                      <MessageSquare size={11} className="mt-0.5 shrink-0 text-[var(--cf-accent)]" />
                      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{step.comment}</span>
                    </button>
                  )}
                  {editing === "comment" && (
                    <CommentForm
                      className="ml-[26px] mt-1"
                      label={t("iterate.plan.commentStep", { n: i + 1 })}
                      initial={step.comment}
                      onCancel={() => setWriting(null)}
                      onSave={(comment) => (update(step.id, { comment }), setWriting(null))}
                    />
                  )}
                  {pending && !editing && (
                    <div className="ml-[20px] mt-0.5 flex flex-wrap items-center">
                      <StepAction label={t("iterate.plan.commentStep", { n: i + 1 })} on={!!step.comment} onClick={() => setWriting({ id: step.id, what: "comment" })}>
                        <MessageSquare size={12} />
                      </StepAction>
                      <StepAction label={t("iterate.plan.editStep", { n: i + 1 })} onClick={() => setWriting({ id: step.id, what: "edit" })}>
                        <Pencil size={12} />
                      </StepAction>
                      <StepAction label={t("iterate.plan.up", { n: i + 1 })} disabled={!isPending(steps[i - 1])} onClick={() => move(i, -1)}>
                        <ArrowUp size={12} />
                      </StepAction>
                      <StepAction label={t("iterate.plan.down", { n: i + 1 })} disabled={!isPending(steps[i + 1])} onClick={() => move(i, 1)}>
                        <ArrowDown size={12} />
                      </StepAction>
                      <StepAction label={t("iterate.plan.pauseHint")} on={step.pauseAfter} disabled={i === steps.length - 1} onClick={() => update(step.id, { pauseAfter: !step.pauseAfter })}>
                        <CirclePause size={12} />
                      </StepAction>
                      <StepAction label={t("iterate.plan.remove", { n: i + 1 })} danger disabled={steps.length === 1} onClick={() => controls.change({ ...state, steps: steps.filter((s) => s.id !== step.id) })}>
                        <Trash2 size={12} />
                      </StepAction>
                    </div>
                  )}
                  {pending && step.pauseAfter && i < steps.length - 1 && (
                    <div className="mt-1 flex items-center gap-2 text-[11px] font-medium text-[var(--cf-warning)]">
                      <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_45%,transparent)]" />
                      <CirclePause size={11} className="shrink-0" />
                      {t("iterate.plan.pause")}
                      <span className="h-px flex-1 bg-[color-mix(in_oklab,var(--cf-warning)_45%,transparent)]" />
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {progress.phase !== "running" && (
            <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--cf-border)] px-2.5 py-2">
              {progress.phase === "failed" ? (
                <>
                  <button type="button" disabled={!canAct} onClick={controls.retry} className={buttonClass({ variant: "primary", size: "sm" })}>
                    <RotateCcw size={11} />
                    {t("iterate.plan.retry")}
                  </button>
                  <button type="button" disabled={!canAct} onClick={controls.settle} className={buttonClass({ size: "sm" })}>
                    <Check size={11} />
                    {t("iterate.plan.settle")}
                  </button>
                </>
              ) : (
                stretches.length > 0 && (
                  <>
                    <button type="button" disabled={!canAct || writing !== null} onClick={() => controls.run()} className={buttonClass({ variant: "primary", size: "sm" })}>
                      <Play size={11} />
                      {t(paused ? "iterate.plan.continue" : stretches.length > 1 ? "iterate.plan.runToPause" : "assistant.runPlan")}
                    </button>
                    {stretches.length > 1 && (
                      <button type="button" disabled={!canAct || writing !== null} onClick={() => controls.run(true)} className={buttonClass({ size: "sm" })}>
                        {t("iterate.plan.runAll")}
                      </button>
                    )}
                    {comments > 0 && (
                      <button type="button" disabled={!canAct || writing !== null} onClick={controls.adjust} title={t("iterate.plan.adjustHint")} className={buttonClass({ size: "sm" })}>
                        <MessageSquare size={11} />
                        {t("iterate.plan.adjust", { n: comments })}
                      </button>
                    )}
                  </>
                )
              )}
              <button type="button" onClick={add} className={buttonClass({ variant: "ghost", size: "sm" })}>
                <Plus size={11} />
                {t("iterate.plan.add")}
              </button>
              {touched && (
                <button type="button" onClick={() => (setWriting(null), controls.change(freshPlanState(plan)))} className={buttonClass({ variant: "ghost", size: "sm" })}>
                  {t("iterate.plan.reset")}
                </button>
              )}
              {stretches.length > 1 && <span className="text-[11px] text-[var(--cf-text-faint)]">{t("iterate.plan.turns", { n: stretches.length })}</span>}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function StepForm({ step, onSave, onCancel }: { step: PlanStepState; onSave: (change: Partial<PlanStepState>) => void; onCancel: () => void }) {
  const t = useT();
  const [title, setTitle] = useState(step.title);
  const [detail, setDetail] = useState(step.detail);
  const save = () => title.trim() && onSave({ title: title.trim(), detail: detail.trim() });
  return (
    <form
      className="min-w-0 flex-1 space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} aria-label={t("iterate.plan.stepTitle")} className={fieldClass({ size: "sm", className: "w-full" })} />
      <textarea rows={3} value={detail} onChange={(e) => setDetail(e.target.value)} placeholder={t("iterate.plan.stepDetail")} aria-label={t("iterate.plan.stepDetail")} className={AREA} />
      <div className="flex gap-1.5">
        <button type="submit" disabled={!title.trim()} className={buttonClass({ variant: "primary", size: "sm" })}>
          {t("common.save")}
        </button>
        <button type="button" onClick={onCancel} className={buttonClass({ variant: "ghost", size: "sm" })}>
          {t("common.cancel")}
        </button>
      </div>
    </form>
  );
}

/** A comment being written — on a step of the plan, or on lines a turn changed. Empty takes it away. */
export function CommentForm({ label, initial = "", onSave, onCancel, className = "" }: { label: string; initial?: string; onSave: (text: string) => void; onCancel: () => void; className?: string }) {
  const t = useT();
  const [text, setText] = useState(initial);
  const save = () => (text.trim() || initial ? onSave(text.trim()) : onCancel());
  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <textarea
        autoFocus
        rows={2}
        value={text}
        aria-label={label}
        placeholder={label}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          } else if (e.key === "Enter" && isModClick(e) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            save();
          }
        }}
        className={`${AREA} text-[12px]`}
      />
      <div className="flex gap-1.5">
        <button type="button" onClick={save} className={buttonClass({ variant: "primary", size: "sm" })}>
          {t("common.save")}
        </button>
        <button type="button" onClick={onCancel} aria-label={t("common.cancel")} className={buttonClass({ variant: "ghost", size: "sm" })}>
          <X size={11} />
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
