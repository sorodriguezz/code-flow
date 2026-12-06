/**
 * What was verified on the commit a pull request is about to be opened from — one line in the
 * form, before the draft switch: the sources that ran on that commit and how they ended, and the
 * expected ones that did not. It informs; it does not block: whether to open the pull request
 * with a failing check, or with none, stays the person's call.
 */
import { useEffect } from "react";
import { CircleAlert, CircleCheck, CircleDashed, ShieldCheck, TriangleAlert } from "lucide-react";
import { Tooltip } from "../common/Tooltip";
import { useT } from "../../state/languageStore";
import { openCommitStatus } from "../../state/reviewerViewStore";
import { overviewOf, useQualityStore, watchQuality } from "../../state/qualityStore";
import { SOURCE_LABEL, countsShown, current, missing, shortSha, SEVERITY_LABEL } from "../../lib/quality/model";

export function QualityStrip({ projectId, branch, onNavigate }: { projectId: string; branch: string; onNavigate?: () => void }) {
  const t = useT();
  const overview = useQualityStore((s) => (branch ? overviewOf(s, projectId, branch) : undefined));

  useEffect(() => {
    watchQuality();
  }, []);
  useEffect(() => {
    if (branch) void useQualityStore.getState().load(projectId, branch);
  }, [projectId, branch]);

  if (!branch || !overview) return null;
  const now = overview.runs.filter(current);
  const lacking = missing(overview.runs);
  const openView = () => {
    onNavigate?.();
    openCommitStatus();
  };

  return (
    <div className="mb-3 rounded-md border border-[var(--cf-border)] px-2.5 py-2" data-testid="quality-strip">
      <div className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <ShieldCheck size={12} className="shrink-0" />
        <span className="font-medium text-[var(--cf-text)]">{t("quality.pr.title")}</span>
        {overview.sha && <span className="font-mono text-[11px]">{shortSha(overview.sha)}</span>}
        <span className="flex-1" />
        <button type="button" className="shrink-0 text-[11.5px] text-[var(--cf-accent)] hover:underline" onClick={openView}>
          {t("quality.pr.open")}
        </button>
      </div>
      {now.length === 0 ? (
        <p className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]">
          <CircleDashed size={11} className="shrink-0" />
          {t("quality.pr.none")}
        </p>
      ) : (
        <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
          {now.map((run) => {
            const found = countsShown(run.counts)
              .map(({ severity, count }) => `${count} ${t(SEVERITY_LABEL[severity]).toLowerCase()}`)
              .join(", ");
            return (
              <li key={run.source}>
                <Tooltip label={[run.summary, found].filter(Boolean).join(" · ") || t(SOURCE_LABEL[run.source])}>
                  <span className="flex items-center gap-1 text-[11.5px] text-[var(--cf-text)]">
                    {run.status === "passed" ? (
                      <CircleCheck size={11} className="shrink-0 text-[var(--cf-success)]" />
                    ) : run.status === "failed" ? (
                      <CircleAlert size={11} className="shrink-0 text-[var(--cf-danger)]" />
                    ) : (
                      <TriangleAlert size={11} className="shrink-0 text-[var(--cf-warning)]" />
                    )}
                    {t(SOURCE_LABEL[run.source])}
                  </span>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      )}
      {lacking.length > 0 && now.length > 0 && (
        <p className="mt-1 text-[11.5px] text-[var(--cf-text-muted)]">{t("quality.pr.missing", { list: lacking.map((source) => t(SOURCE_LABEL[source])).join(", ") })}</p>
      )}
    </div>
  );
}
