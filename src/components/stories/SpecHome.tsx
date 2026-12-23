import { BookOpen, ListChecks, ScanSearch, type LucideIcon } from "lucide-react";
import { buttonClass } from "../common/Button";
import { useT } from "../../state/languageStore";
import type { SpecRow } from "./shared/specRow";
import { LoadFailed } from "./shared/LoadFailed";
import { KIND_ICON, useSpecLoad } from "./SpecList";

/** With nothing open: what waits for the person, and the three ways to begin. */
export function SpecHome({
  rows,
  listShown,
  onStories,
  onReview,
  onDocument,
}: {
  rows: SpecRow[];
  /** The list is beside it, and already says when something did not load. */
  listShown: boolean;
  onStories: () => void;
  onReview: () => void;
  onDocument: () => void;
}) {
  const t = useT();
  const load = useSpecLoad();
  const due = rows.filter((row) => row.todo);
  const starts: { icon: LucideIcon; label: string; hint: string; run: () => void }[] = [
    { icon: ListChecks, label: t("stories.writeStories"), hint: t("spec.startStoriesHint"), run: onStories },
    { icon: ScanSearch, label: t("spec.startReview"), hint: t("spec.startReviewHint"), run: onReview },
    { icon: BookOpen, label: t("spec.startDocument"), hint: t("spec.startDocumentHint"), run: onDocument },
  ];
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-6 px-5 py-6">
        {load.error && !listShown && <LoadFailed title={t("spec.listFailed")} detail={load.error} onRetry={load.retry} />}
        {due.length > 0 && (
          <section className="space-y-2.5">
            <h2 className="text-[16px] font-semibold text-[var(--cf-text)]">{t("spec.yourTurn")}</h2>
            <ul className="divide-y divide-[var(--cf-border)] rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface)]">
              {due.map((row) => {
                const Icon = KIND_ICON[row.kind];
                return (
                  <li key={`${row.kind}:${row.id}`} className="flex items-center gap-2.5 px-3 py-2">
                    <Icon size={15} className="shrink-0 text-[var(--cf-text-muted)]" />
                    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
                      <span className="max-w-full truncate text-[13px] font-medium text-[var(--cf-text)]">
                        {row.ref && <span className="mr-1.5 font-mono text-[12px] font-normal text-[var(--cf-text-muted)]">{row.ref}</span>}
                        {row.title}
                      </span>
                      <span className={`text-[12.5px] ${row.tone === "error" ? "text-[var(--cf-danger)]" : "text-[var(--cf-text-muted)]"}`}>{row.state}</span>
                    </span>
                    <button type="button" onClick={row.todo!.open} aria-label={`${row.todo!.label}: ${row.title}`} className={buttonClass({ variant: "secondary", size: "sm" })}>
                      {row.todo!.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <section className="space-y-2.5">
          <h2 className="text-[16px] font-semibold text-[var(--cf-text)]">{t("spec.startNew")}</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-2.5">
            {starts.map(({ icon: Icon, label, hint, run }) => (
              <button
                key={label}
                type="button"
                onClick={run}
                className="grid content-start gap-1.5 rounded-[10px] border border-[var(--cf-border)] bg-[var(--cf-surface)] px-3.5 py-3 text-left transition-colors duration-100 hover:border-[var(--cf-accent)] hover:bg-[var(--cf-accent-soft)]"
              >
                <Icon size={18} className="text-[var(--cf-accent)]" />
                <span className="text-[13px] font-semibold text-[var(--cf-text)]">{label}</span>
                <span className="text-[12.5px] leading-snug text-[var(--cf-text-muted)]">{hint}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
