import type { ReactNode } from "react";
import { AiRunLog } from "../../ai/AiRunLog";
import { EmptyState } from "../../common/EmptyState";
import { useT } from "../../../state/languageStore";
import { useStoriesStore } from "../../../state/storiesStore";
import type { LucideIcon } from "lucide-react";

export const AREA_CLASS =
  "w-full resize-y rounded-md border border-[var(--cf-field-border)] bg-[var(--cf-field)] px-2.5 py-1.5 text-[13px] leading-relaxed text-[var(--cf-text)] outline-none transition-[border-color,box-shadow] duration-100 placeholder:text-[var(--cf-text-faint)] focus:border-[var(--cf-accent)] focus:shadow-[0_0_0_3px_color-mix(in_oklab,var(--cf-accent)_20%,transparent)] read-only:opacity-70 disabled:opacity-60";

/** The column every step but the stories one is read in: wide enough for a form, never a line too
 * long to follow. */
export function StepPage({ children }: { children: ReactNode }) {
  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[920px] space-y-6 px-4 py-4 @2xl:px-6">{children}</div>
    </div>
  );
}

export function StepSection({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 flex-auto text-[14px] font-semibold text-[var(--cf-text)]">{title}</h3>
        {action}
      </div>
      {hint && <p className="-mt-1.5 max-w-[72ch] text-[12px] leading-snug text-[var(--cf-text-muted)]">{hint}</p>}
      {children}
    </section>
  );
}

export function LabeledField({ label, hint, className = "", children }: { label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <div className={className} title={hint}>
      <p className="mb-1 text-[12px] font-medium text-[var(--cf-text-muted)]">{label}</p>
      {children}
    </div>
  );
}

/** Rows with a hairline between them, for the lists of a step. */
export const ROWS_CLASS =
  "divide-y divide-[var(--cf-border)] overflow-hidden rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)]";

export function StepEmpty({ icon, title, subtitle, action }: { icon: LucideIcon; title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <EmptyState icon={icon} title={title} subtitle={subtitle} action={action} />
    </div>
  );
}

/** What a run of this set is doing: engine, model, time and its stop button, all from the run's own
 * announcement. */
export function SetRun({ batchId, kind }: { batchId: string; kind: "generate" | "verify" }) {
  const t = useT();
  const runId = useStoriesStore((s) => (kind === "generate" ? s.runByBatch : s.verifyRunByBatch)[batchId]);
  const startedAt = useStoriesStore((s) => (runId ? (s.runStartedAt[runId] ?? null) : null));
  const some = useStoriesStore((s) => (s.storiesByBatch[batchId]?.length ?? 0) > 0);
  if (!runId) return null;
  return (
    <div className="shrink-0 border-b border-[var(--cf-border)] px-3 py-2">
      <AiRunLog
        runId={runId}
        running
        startedAt={startedAt}
        label={t(kind === "verify" ? "stories.verifyingTitle" : some ? "stories.regeneratingTitle" : "stories.generatingTitle")}
      />
      {kind === "generate" && some && (
        <p className="mt-1.5 text-[11.5px] text-[var(--cf-text-muted)]">{t("stories.readOnlyWhileGenerating")}</p>
      )}
    </div>
  );
}
