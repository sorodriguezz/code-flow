import { useEffect, useMemo, useState } from "react";
import { aiSentStats, type SentTotal } from "../../lib/tauri/commands";
import { sentBreakdown, sentDays } from "../../lib/sentBreakdown";
import { compactTokens } from "../../lib/usageFormat";
import { useT } from "../../state/languageStore";
import { SENT_KIND_KEY } from "../chat/SentTurnDialog";
import { SECTION_LABEL } from "./UsageStatsSection";

/**
 * What CodeFlow itself put around the questions of the window, by kind of block.
 *
 * The rest of the screen is what the engines reported spending, most of which is theirs: their
 * own prompt, their tools, the files they read. This is the part a setting of the app changes —
 * a context that could be on demand, a long set of rules, memories — so it is the one place the
 * screen says what to do about the number above it. Characters, as in the chat's «Ver lo enviado»:
 * the two read against each other.
 */
export function SentBreakdownCard({ hours }: { hours: number }) {
  const t = useT();
  const days = sentDays(hours);
  const [totals, setTotals] = useState<{ days: number; rows: SentTotal[] } | null>(null);

  useEffect(() => {
    let live = true;
    aiSentStats(days)
      .then((rows) => {
        if (live) setTotals({ days, rows });
      })
      .catch(() => {
        if (live) setTotals(null);
      });
    return () => {
      live = false;
    };
  }, [days]);

  const breakdown = useMemo(() => sentBreakdown(totals?.days === days ? totals.rows : []), [totals, days]);
  if (breakdown.rows.length === 0) return null;
  const peak = Math.max(...breakdown.rows.map((row) => row.chars), 1);
  const span = days === 1 ? t("usage.sent.today") : t("usage.sent.days", { n: days });

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1 ${SECTION_LABEL}`}>{t("usage.sent.title")}</p>
      <p className="mb-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">{t("usage.sent.lead", { span })}</p>
      <div className="space-y-1.5">
        {breakdown.rows.map((row) => {
          const key = SENT_KIND_KEY[row.kind];
          return (
            <div key={row.kind}>
              <div className="flex items-center gap-1.5 text-[12px]">
                <span className="min-w-0 flex-1 break-words leading-snug">{key ? t(key) : row.kind}</span>
                {row.heldChars > 0 && (
                  <span className="shrink-0 tabular-nums text-[var(--cf-text-faint)]">{t("usage.sent.held", { chars: compactTokens(row.heldChars) })}</span>
                )}
                <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">{t("usage.runsN", { n: row.runs })}</span>
                <span className="w-14 shrink-0 text-right tabular-nums">{compactTokens(row.chars)}</span>
              </div>
              <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
                <div className="h-full rounded-full bg-[var(--cf-accent-fill)]" style={{ width: `${row.chars > 0 ? Math.max((row.chars / peak) * 100, 2) : 0}%` }} />
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[11.5px] leading-snug text-[var(--cf-text-muted)]">
        {t("usage.sent.summary", { added: compactTokens(breakdown.added), question: compactTokens(breakdown.question) })}
        {breakdown.held > 0 && ` ${t("usage.sent.saved", { held: compactTokens(breakdown.held), percent: breakdown.heldShare })}`}
      </p>
    </div>
  );
}
