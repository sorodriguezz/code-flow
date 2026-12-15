import { useMemo, useState } from "react";
import { AlertTriangle, Fingerprint, Loader2, RefreshCw, ScanSearch, Search, Square, X } from "lucide-react";
import { LoadingDots } from "../../common/BouncingDots";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { fieldClass } from "../../common/recipes";
import { Tooltip } from "../../common/Tooltip";
import { useT } from "../../../state/languageStore";
import type { DataRun } from "../../../state/dataFilesStore";
import type { DataColumnProfile, DataProfile } from "../../../lib/tauri/dataFilesCommands";
import { barHeights, binRange, isConstant, isUnique, percentText, shortStat } from "../../../lib/datafiles/profileView";
import { formatCount, formatDuration } from "../dbChrome";
import { DataFileErrorBox } from "./DataFileErrorBox";

/**
 * A table's profile: one card per column.
 *
 * Nothing is measured until it is asked for — profiling reads the whole file — so the view opens
 * on what «Perfilar» will do and a button. While it runs it can be stopped; when it sampled, the
 * line above the cards says how many rows the figures are about, and offers every row.
 */
export function ProfileView({
  run,
  subject,
  onRun,
  onStop,
}: {
  run: DataRun<DataProfile> | undefined;
  /** What is being profiled, for the opening sentence: a table's name, or "this result". */
  subject: string;
  onRun: (full: boolean) => void;
  onStop: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const profile = run?.data ?? null;

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!profile || !needle) return profile?.columns ?? [];
    return profile.columns.filter((column) => column.name.toLowerCase().includes(needle) || column.typeName.toLowerCase().includes(needle));
  }, [profile, query]);

  if (run?.loading && !profile) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="flex items-center gap-2 text-[13px] text-[var(--cf-text-muted)]" role="status">
          <LoadingDots />
          {t("datafiles.profile.running", { name: subject })}
        </p>
        <p className="max-w-[30rem] text-[12px] leading-snug text-[var(--cf-text-faint)]">{t("datafiles.profile.runningHint")}</p>
        <button type="button" onClick={onStop} className={buttonClass({ size: "sm" })}>
          <Square size={12} />
          {t("datafiles.stop")}
        </button>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <ScanSearch size={22} className="text-[var(--cf-text-faint)]" aria-hidden />
        <p className="max-w-[34rem] text-[13px] leading-relaxed text-[var(--cf-text-muted)]">{t("datafiles.profile.intro", { name: subject })}</p>
        {run?.error && <DataFileErrorBox error={run.error} />}
        <button type="button" onClick={() => onRun(false)} className={buttonClass({ variant: "primary" })}>
          <ScanSearch size={14} />
          {run?.error ? t("datafiles.profile.retry") : t("datafiles.profile.run")}
        </button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--cf-border)] px-3 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <span className="tabular-nums">
          {t("datafiles.profile.summary", { rows: formatCount(profile.totalRows), columns: formatCount(profile.totalColumns) })}
        </span>
        <span className="tabular-nums text-[var(--cf-text-faint)]">{formatDuration(profile.durationMs)}</span>
        {profile.sampled && (
          <span className="flex min-w-0 items-center gap-1.5 rounded-md bg-[color-mix(in_oklab,var(--cf-warning)_14%,transparent)] px-1.5 py-0.5 text-[var(--cf-text)]">
            <AlertTriangle size={12} className="shrink-0 text-[var(--cf-warning)]" aria-hidden />
            <span className="min-w-0">{t("datafiles.profile.sampled", { n: formatCount(profile.measuredRows) })}</span>
            <button
              type="button"
              disabled={run?.loading}
              onClick={() => onRun(true)}
              className="shrink-0 rounded px-1 font-medium text-[var(--cf-accent)] underline-offset-2 hover:underline disabled:opacity-50"
            >
              {t("datafiles.profile.useAllRows")}
            </button>
          </span>
        )}
        {profile.columns.length < profile.totalColumns && (
          <span className="text-[var(--cf-text-faint)]">
            {t("datafiles.profile.someColumns", { n: formatCount(profile.columns.length), total: formatCount(profile.totalColumns) })}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1.5">
          {run?.loading && (
            <>
              <Loader2 size={12} className="animate-spin" aria-hidden />
              <button type="button" onClick={onStop} className={buttonClass({ size: "sm", variant: "ghost" })}>
                <Square size={12} />
                {t("datafiles.stop")}
              </button>
            </>
          )}
          <div className="relative">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--cf-text-faint)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("datafiles.profile.filter")}
              aria-label={t("datafiles.profile.filter")}
              className={fieldClass({ size: "sm", className: "w-44 pl-7 pr-6" })}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("db.clearSearch")}
                className={iconButtonClass({ size: "xs", className: "absolute right-0.5 top-[2px]" })}
              >
                <X size={12} />
              </button>
            )}
          </div>
          <Tooltip label={t("datafiles.profile.again")}>
            <button
              type="button"
              aria-label={t("datafiles.profile.again")}
              disabled={run?.loading}
              // The way it was measured last time: a profile of every row is not swapped for a sample.
              onClick={() => onRun(!profile.sampled)}
              className={iconButtonClass({ size: "sm" })}
            >
              <RefreshCw size={13} />
            </button>
          </Tooltip>
        </div>
      </div>
      {run?.error && (
        <div className="shrink-0 px-3 pt-2">
          <DataFileErrorBox error={run.error} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {shown.length === 0 ? (
          <p className="py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("datafiles.profile.noMatch")}</p>
        ) : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(270px,1fr))] gap-3">
            {shown.map((column, index) => (
              <ColumnCard key={`${column.name}:${index}`} column={column} measured={profile.measuredRows} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="truncate text-[10px] uppercase tracking-[0.05em] text-[var(--cf-text-faint)]">{label}</dt>
      <dd className="truncate text-[12px] tabular-nums text-[var(--cf-text)]">{value}</dd>
    </div>
  );
}

function ColumnCard({ column, measured }: { column: DataColumnProfile; measured: number }) {
  const t = useT();
  const unique = isUnique(column);
  const constant = isConstant(column);
  const dash = "—";
  const numeric = column.kind === "number" || column.kind === "temporal";

  return (
    <li className="flex min-w-0 flex-col gap-2.5 rounded-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-3">
      <div className="flex min-w-0 items-baseline gap-2">
        <h3 className="min-w-0 truncate text-[13px] font-semibold text-[var(--cf-text)]" title={column.name}>
          {column.name}
        </h3>
        <span className="min-w-0 shrink-[2] truncate font-mono text-[11px] text-[var(--cf-text-faint)]" title={column.typeName}>
          {column.typeName}
        </span>
        {unique && (
          <Tooltip label={t("datafiles.profile.uniqueHint")}>
            <span className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-[var(--cf-text-muted)]">
              <Fingerprint size={11} aria-hidden />
              {t("datafiles.profile.unique")}
            </span>
          </Tooltip>
        )}
      </div>

      {/* How full the column is, as a bar and as the two numbers it is made of. */}
      <div>
        <div
          className="flex h-1.5 overflow-hidden rounded-full bg-[var(--cf-hover)]"
          role="img"
          aria-label={t("datafiles.profile.fillAria", { percent: percentText(column.count, measured) })}
        >
          <div className="h-full rounded-full bg-[var(--cf-accent)]" style={{ width: `${measured > 0 ? (column.count * 100) / measured : 0}%` }} />
        </div>
        <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2">
          <Stat label={t("datafiles.profile.values")} value={formatCount(column.count)} />
          <Stat
            label={t("datafiles.profile.nulls")}
            value={column.nulls === 0 ? "0" : `${formatCount(column.nulls)} · ${percentText(column.nulls, measured)}%`}
          />
          <Stat
            label={t("datafiles.profile.distinct")}
            value={column.distinct === null ? dash : `${column.distinctExact ? "" : "≈ "}${formatCount(column.distinct)}`}
            title={column.distinctExact ? undefined : t("datafiles.profile.distinctEstimate")}
          />
          {!constant && (
            <>
              <Stat label={t("datafiles.profile.min")} value={shortStat(column.min) ?? dash} title={column.min ?? undefined} />
              <Stat label={t("datafiles.profile.max")} value={shortStat(column.max) ?? dash} title={column.max ?? undefined} />
              {numeric && <Stat label={t("datafiles.profile.mean")} value={shortStat(column.mean) ?? dash} title={column.mean ?? undefined} />}
              {numeric && (
                <>
                  <Stat label={t("datafiles.profile.q25")} value={shortStat(column.q25) ?? dash} title={column.q25 ?? undefined} />
                  <Stat label={t("datafiles.profile.median")} value={shortStat(column.q50) ?? dash} title={column.q50 ?? undefined} />
                  <Stat label={t("datafiles.profile.q75")} value={shortStat(column.q75) ?? dash} title={column.q75 ?? undefined} />
                </>
              )}
            </>
          )}
        </dl>
      </div>

      {constant ? (
        <p className="text-[11px] leading-snug text-[var(--cf-text-faint)]">
          {column.count === 0 ? t("datafiles.profile.allNull") : t("datafiles.profile.constant", { value: column.top[0]?.value ?? column.min ?? "" })}
        </p>
      ) : (
        <>
          {column.histogram && <Histogram column={column} />}
          {!unique && column.top.length > 0 && <TopValues column={column} />}
        </>
      )}
    </li>
  );
}

/**
 * A number's or a date's distribution: equal-width bins, each a bar from the baseline.
 *
 * One series, so one hue — the accent — and no legend; the two ends of the axis are labelled and
 * each bar says its range and count on hover and to a screen reader, so nothing is told by
 * colour or height alone.
 */
function Histogram({ column }: { column: DataColumnProfile }) {
  const t = useT();
  const histogram = column.histogram;
  if (!histogram) return null;
  const temporal = column.kind === "temporal";
  const heights = barHeights(histogram.bins);
  const first = binRange(histogram, 0, temporal)[0];
  const last = binRange(histogram, histogram.bins.length - 1, temporal)[1];
  return (
    <figure className="m-0">
      <figcaption className="mb-1 text-[10px] uppercase tracking-[0.05em] text-[var(--cf-text-faint)]">{t("datafiles.profile.distribution")}</figcaption>
      <ol className="flex h-12 items-end gap-[2px] border-b border-[var(--cf-border)]" aria-label={t("datafiles.profile.distribution")}>
        {histogram.bins.map((count, index) => {
          const [from, to] = binRange(histogram, index, temporal);
          const label = t("datafiles.profile.bin", { from, to, n: formatCount(count) });
          return (
            <Tooltip key={index} label={`${from} – ${to}`} description={t("db.rowsN", { n: formatCount(count) })}>
              <li className="flex h-full min-w-0 flex-1 items-end" aria-label={label}>
                <span
                  className="block w-full rounded-t-[3px] bg-[var(--cf-accent)] opacity-80 transition-opacity hover:opacity-100"
                  style={{ height: `${heights[index] * 100}%` }}
                />
              </li>
            </Tooltip>
          );
        })}
      </ol>
      <div className="mt-1 flex justify-between gap-2 text-[10px] tabular-nums text-[var(--cf-text-faint)]">
        <span className="min-w-0 truncate">{first}</span>
        <span className="min-w-0 truncate">{last}</span>
      </div>
    </figure>
  );
}

/** The values that come up most, each with its count and the share of the rows it is. */
function TopValues({ column }: { column: DataColumnProfile }) {
  const t = useT();
  const most = Math.max(1, ...column.top.map((entry) => entry.count));
  return (
    <div>
      <p className="mb-1 text-[10px] uppercase tracking-[0.05em] text-[var(--cf-text-faint)]">{t("datafiles.profile.top")}</p>
      <ol className="flex flex-col gap-1">
        {column.top.map((entry, index) => (
          <li key={index} className="relative flex h-[18px] items-center gap-2 overflow-hidden rounded-[3px] px-1 text-[11px]">
            <span
              aria-hidden
              className="absolute inset-y-0 left-0 rounded-[3px] bg-[color-mix(in_oklab,var(--cf-accent)_18%,transparent)]"
              style={{ width: `${(entry.count * 100) / most}%` }}
            />
            <span className="relative min-w-0 flex-1 truncate font-mono text-[var(--cf-text)]" title={entry.value}>
              {entry.value === "" ? <span className="text-[var(--cf-text-faint)]">{t("datafiles.profile.emptyText")}</span> : entry.value}
            </span>
            <span className="relative shrink-0 tabular-nums text-[var(--cf-text-muted)]">
              {formatCount(entry.count)} · {percentText(entry.count, column.count)}%
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
