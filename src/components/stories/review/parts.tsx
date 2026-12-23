import { useState } from "react";
import { Check, Clock, Copy, Cpu, FlaskConical, FolderGit2, Gauge, Timer, Wrench, X } from "lucide-react";
import { iconButtonClass } from "../../common/Button";
import { useT } from "../../../state/languageStore";
import { pushErrorToast, useToastStore } from "../../../state/toastStore";
import { effortLabel, useWorkItemReviewStore } from "../../../state/workItemReviewStore";
import type { TranslationKey } from "../../../lib/i18n/translations";
import type { BoardWorkItem, WorkItemReviewStage } from "../../../types/domain";

/** The small pieces of the review screen: what an item, a proposal and a run say about themselves. */

export const review = useWorkItemReviewStore.getState;

/** Whether the open session takes changes: not one that ended, nor one being written to the board. */
export const useEditable = () => useWorkItemReviewStore((s) => s.status === "open" && s.publishing === null);

type Translate = ReturnType<typeof useT>;

export function counted(t: Translate, n: number, one: TranslationKey, many: TranslationKey): string {
  return t(n === 1 ? one : many, { n });
}

export function copyText(text: string, done: string): void {
  void navigator.clipboard
    .writeText(text)
    .then(() => useToastStore.getState().pushToast(done, "success"))
    .catch((e: unknown) => pushErrorToast(String(e)));
}

export function CopyButton({ text }: { text: string }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={() => copyText(text, t("huReview.copied"))}
      title={t("huReview.copy")}
      aria-label={t("huReview.copy")}
      className={iconButtonClass({ size: "xs" })}
    >
      <Copy size={12} />
    </button>
  );
}

/**
 * How a child task's state is coloured. Azure states are free strings per process template — and
 * per language — so this matches the families rather than the exact words, and stays quiet for
 * anything it does not recognise: an unknown state is not news, just a state.
 */
export function stateTone(state: string): string {
  if (/clos|done|complet|resolv|cerrad|resuelt|termin/i.test(state))
    return "border-[color-mix(in_oklab,var(--cf-success)_45%,transparent)] bg-[color-mix(in_oklab,var(--cf-success)_10%,transparent)] text-[var(--cf-success)]";
  if (/activ|progress|doing|curso|desarrollo/i.test(state))
    return "border-[color-mix(in_oklab,var(--cf-accent)_45%,transparent)] bg-[color-mix(in_oklab,var(--cf-accent)_10%,transparent)] text-[var(--cf-accent)]";
  if (/remov|elimin/i.test(state))
    return "border-[color-mix(in_oklab,var(--cf-danger)_45%,transparent)] bg-[color-mix(in_oklab,var(--cf-danger)_10%,transparent)] text-[var(--cf-danger)]";
  return "border-[var(--cf-border)] bg-transparent text-[var(--cf-text-muted)]";
}

/** Where a proposal came from, shown only when more than one repository was read. */
export function RepoChip({ repo }: { repo: string }) {
  if (!repo) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--cf-border)] px-1.5 text-[10.5px] text-[var(--cf-text-muted)]">
      <FolderGit2 size={9} />
      {repo}
    </span>
  );
}

/** The DEV/QA marker, one shape wherever a task is drawn. */
export function KindChip({ kind }: { kind: "dev" | "qa" }) {
  const t = useT();
  return (
    <span
      title={kind === "qa" ? t("huReview.qaTask") : t("huReview.devTask")}
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${
        kind === "qa"
          ? "bg-[color-mix(in_oklab,var(--cf-warning)_14%,transparent)] text-[var(--cf-warning)]"
          : "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
      }`}
    >
      {kind === "qa" ? <FlaskConical size={11} /> : <Wrench size={11} />}
    </span>
  );
}

/** What produced a section's proposals: the last of its stages that ran. */
export function Provenance({ stages }: { stages: WorkItemReviewStage[] }) {
  const t = useT();
  const provenance = useWorkItemReviewStore((s) => s.provenance);
  const at = [...stages].reverse().map((stage) => provenance[stage]).find(Boolean);
  if (!at) return null;

  const seconds = at.elapsed_ms / 1000;
  const took = seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
  const grounding =
    at.repos_read > 0 ? t("huReview.groundedIn").replace("{n}", String(at.repos_read)) : t("huReview.groundedInNone");

  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10.5px] text-[var(--cf-text-muted)]">
      <Cpu size={10} className="shrink-0" />
      <span className="font-mono">{at.model || at.engine}</span>
      {at.version && (
        <span className="font-mono opacity-70">
          {at.engine} {at.version}
        </span>
      )}
      <span aria-hidden>·</span>
      <span className="inline-flex items-center gap-1">
        <Timer size={10} />
        {took}
      </span>
      <span aria-hidden>·</span>
      <span>{grounding}</span>
    </p>
  );
}

/**
 * The story's own estimate, read at a glance and changed in place.
 *
 * Confirmed with a tick, abandoned with a cross, and neither is decoration: this writes to a work
 * item other people are looking at, so a field that saved on blur would publish every number the
 * user typed on the way to the one they meant. Enter and Escape do the same two things, because a
 * one-field form should not need the mouse.
 */
export function EffortChip({ item, editable }: { item: BoardWorkItem; editable: boolean }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const label = effortLabel(item) || t("huReview.effortUnset");

  if (draft === null) {
    return (
      <button
        type="button"
        disabled={!editable}
        onClick={() => setDraft(item.effort ? String(item.effort) : "")}
        title={editable ? t("huReview.effortEdit") : undefined}
        className="inline-flex items-center gap-1 rounded border border-transparent px-1 py-px transition-colors hover:border-[var(--cf-field-border)] hover:text-[var(--cf-text)] disabled:cursor-default disabled:hover:border-transparent disabled:hover:text-inherit"
      >
        <Gauge size={11} />
        {label}
      </button>
    );
  }

  const commit = () => {
    void review().setEffort(Number(draft) || 0);
    setDraft(null);
  };

  return (
    <span className="inline-flex items-center gap-1 rounded border border-[var(--cf-accent)] px-1 py-px">
      <Gauge size={11} className="shrink-0" />
      <input
        autoFocus
        type="number"
        min={0}
        step={0.5}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
        aria-label={t("huReview.effortEdit")}
        className="w-12 border-0 bg-transparent p-0 text-right font-mono text-[11px] tabular-nums text-[var(--cf-text)] outline-none"
      />
      <button
        type="button"
        onClick={commit}
        title={t("huReview.effortConfirm")}
        aria-label={t("huReview.effortConfirm")}
        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md hover:text-[var(--cf-success)] hover:bg-[var(--cf-hover)]"
      >
        <Check size={11} />
      </button>
      <button
        type="button"
        onClick={() => setDraft(null)}
        title={t("huReview.effortCancel")}
        aria-label={t("huReview.effortCancel")}
        className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-md hover:text-[var(--cf-danger)] hover:bg-[var(--cf-hover)]"
      >
        <X size={11} />
      </button>
    </span>
  );
}

/**
 * What the board plans a task with: how long, how urgent, and what kind of work it is.
 * The kind is shown, not edited: it comes from the run that made the task, and the title already says it.
 */
export function PlanningRow({
  priority,
  hours,
  kind,
  readOnly,
  onPriority,
  onHours,
}: {
  priority: number;
  hours: number;
  kind: "dev" | "qa";
  readOnly: boolean;
  onPriority: (value: number) => void;
  onHours: (value: number) => void;
}) {
  const t = useT();

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-[var(--cf-text-muted)]">
      <PlanField
        icon={Clock}
        label={t("huReview.estimate")}
        hint={t("huReview.estimateHint")}
        value={hours}
        unit={t("huReview.hoursShort")}
        step={0.5}
        readOnly={readOnly}
        onChange={(v) => onHours(Math.max(0, v))}
      />
      <PlanField
        icon={Gauge}
        label={t("stories.fieldPriority")}
        hint={t("huReview.priorityHint")}
        value={priority}
        prefix="P"
        step={1}
        readOnly={readOnly}
        onChange={(v) => onPriority(Math.min(4, Math.max(0, Math.round(v))))}
      />

      <span
        title={t("huReview.activityHint")}
        className="ml-auto shrink-0 rounded-full border border-[var(--cf-border)] px-1.5 py-px font-mono text-[10.5px]"
      >
        {kind === "qa" ? "Testing · QA" : "Development · DEV"}
      </span>
    </div>
  );
}

/**
 * One planning number, as a chip that reads as a single value.
 *
 * The input is sized to its digits rather than to a column, so nothing it carries — the `P` in
 * front, the `h` behind — drifts away from the number as the value changes. `0` shows as an
 * em dash: zero is not a number anybody typed, it is the field being unset, and rendering it as
 * `0` invites publishing it as one.
 */
function PlanField({
  icon: Icon,
  label,
  hint,
  value,
  unit,
  prefix,
  step,
  readOnly,
  onChange,
}: {
  icon: typeof Clock;
  label: string;
  hint: string;
  value: number;
  unit?: string;
  prefix?: string;
  step: number;
  readOnly: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label
      title={hint}
      className="inline-flex items-center gap-1 rounded border border-transparent px-1 py-0.5 font-mono text-[11px] tabular-nums text-[var(--cf-text)] transition-colors hover:border-[var(--cf-field-border)] focus-within:border-[var(--cf-accent)]"
    >
      <Icon size={10} className="shrink-0 text-[var(--cf-text-muted)]" />
      {prefix && <span className="text-[var(--cf-text-muted)]">{prefix}</span>}
      <input
        type="number"
        min={0}
        step={step}
        readOnly={readOnly}
        value={value > 0 ? value : ""}
        placeholder="—"
        onChange={(e) => onChange(Number(e.target.value) || 0)}
        aria-label={label}
        // `field-sizing` grows the box with its content where it is supported, and the width is the
        // floor everywhere else — either way the unit stays against the digits.
        className="w-[2.25rem] [field-sizing:content] min-w-[1.5rem] max-w-[3.5rem] border-0 bg-transparent p-0 text-right outline-none placeholder:text-[var(--cf-text-muted)]"
      />
      {unit && <span className="text-[var(--cf-text-muted)]">{unit}</span>}
    </label>
  );
}
