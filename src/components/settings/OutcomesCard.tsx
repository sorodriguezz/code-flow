import { useEffect, useState } from "react";
import { aiOutcomesReport, type OutcomeRow } from "../../lib/tauri/commands";
import { sentDays } from "../../lib/sentBreakdown";
import { compactTokens } from "../../lib/usageFormat";
import { useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { SECTION_LABEL } from "./UsageStatsSection";

/**
 * How the work of the window ended, by what CodeFlow checked itself (`harness::outcomes`) — never by
 * what a model answered. Each task counts once, by its latest checked turn; retries go beside it.
 * Coverage (verifiable over executed) and success (verified over verifiable) are told apart, each
 * with its denominator; a verdict about files that changed since is stale.
 * Only repositories with checks on (HDP) leave a record, and tokens only where the engine reported
 * them: the card says how many tasks that is rather than showing a zero.
 */
/** A share with no denominator is not a share: `—` rather than 0 % or 100 %. */
export const percent = (n: number, of: number) => (of > 0 ? `${Math.round((100 * n) / of)} %` : "—");

export function OutcomesCard({ hours }: { hours: number }) {
  const t = useT();
  const days = sentDays(hours);
  const [rows, setRows] = useState<OutcomeRow[] | null>(null);

  useEffect(() => {
    let live = true;
    aiOutcomesReport(days)
      .then((found) => live && setRows(found))
      .catch(() => live && setRows(null));
    return () => {
      live = false;
    };
  }, [days]);

  if (!rows || rows.length === 0) return null;
  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1 ${SECTION_LABEL}`}>{t("usage.outcomes.title")}</p>
      <p className="mb-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("usage.outcomes.lead")}</p>
      <table className="w-full border-collapse text-[12px]">
        <thead>
          <tr className="text-left text-[10.5px] text-[var(--cf-text-muted)]">
            <th className="pb-1 font-semibold">{t("usage.outcomes.colKind")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colExecuted")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colVerifiable")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colVerified")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colFailed")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colStale")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colWithoutEvidence")}</th>
            <th className="pb-1 text-right font-semibold">{t("usage.outcomes.colRetries")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.kind} className={`border-t border-[var(--cf-border)]/60 ${row.kind === "all" ? "font-semibold" : ""}`}>
              <td className="py-1 pr-2">{t(`usage.outcomes.kind.${row.kind}` as TranslationKey)}</td>
              <td className="py-1 text-right tabular-nums">{row.executed}</td>
              <td className="py-1 text-right tabular-nums">{row.verifiable}</td>
              <td className="py-1 text-right tabular-nums">{row.verified}</td>
              <td className="py-1 text-right tabular-nums">{row.failed}</td>
              <td className="py-1 text-right tabular-nums">{row.stale}</td>
              <td className="py-1 text-right tabular-nums">{row.withoutEvidence}</td>
              <td className="py-1 text-right tabular-nums">{row.retries}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows
        .filter((row) => row.kind === "all")
        .map((row) => (
          <p key="summary" className="mt-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
            {t("usage.outcomes.coverage", { verifiable: String(row.verifiable), executed: String(row.executed), pct: percent(row.verifiable, row.executed) })}{" "}
            {row.verifiable > 0
              ? t("usage.outcomes.success", { verified: String(row.verified), verifiable: String(row.verifiable), pct: percent(row.verified, row.verifiable) })
              : t("usage.outcomes.noSuccess")}{" "}
            {row.withUsage > 0
              ? t("usage.outcomes.usage", { n: String(row.withUsage), tasks: String(row.executed), input: compactTokens(row.inputTokens), output: compactTokens(row.outputTokens) })
              : t("usage.outcomes.noUsage")}
            {row.trimmed > 0 ? ` ${t("usage.outcomes.trimmed", { n: String(row.trimmed) })}` : ""}
          </p>
        ))}
    </div>
  );
}
