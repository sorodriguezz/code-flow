import { useEffect, useMemo, useState } from "react";
import { Coins, Gauge, Layers, Loader2, Zap } from "lucide-react";
import { AI_PROVIDERS } from "../../lib/aiProviders";
import { aiUsageStats } from "../../lib/tauri/commands";
import { compactTokens, formatCost } from "../../lib/usageFormat";
import { translate, useLanguageStore, useT } from "../../state/languageStore";
import { useAccountName, useAiAccountsStore } from "../../state/aiAccountsStore";
import type { AccountNamer } from "../../lib/aiAccounts";
import type { AccountStat, ModelStat, ProviderStat, TaskStat, UsageStats } from "../../types/domain";
import type { TranslationKey } from "../../lib/i18n/translations";
import { Select, type SelectOption } from "../common/Select";
import { Segmented } from "../common/Segmented";
import { ProviderGlyph } from "../ai/ProviderGlyph";
import { SentBreakdownCard } from "./SentBreakdownCard";
import { OutcomesCard } from "./OutcomesCard";

/** The windows the picker offers, in hours. Mirrors nothing on the backend — it takes whatever it
 * is given and buckets accordingly — so the set is a product decision, not a constraint. */
const WINDOWS = [
  { hours: 5, labelKey: "usage.window5h" },
  { hours: 24, labelKey: "usage.window24h" },
  { hours: 24 * 7, labelKey: "usage.window7d" },
  { hours: 24 * 30, labelKey: "usage.window30d" },
] as const;

/** Every provider gets a stable colour so the chart, the split bar and the table agree about who is
 * who. Indexed off the catalogue rather than off the data, which reorders itself by usage. */
const SERIES_COLOURS = [
  "var(--cf-accent)",
  "#22c55e",
  "#f59e0b",
  "#0ea5e9",
  "#a855f7",
  "#ef4444",
  "#14b8a6",
];

/** The small uppercase heading over each card. */
export const SECTION_LABEL = "text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]";

function colourFor(provider: string): string {
  const at = AI_PROVIDERS.findIndex((candidate) => candidate.id === provider);
  return SERIES_COLOURS[(at === -1 ? AI_PROVIDERS.length : at) % SERIES_COLOURS.length];
}

export function providerLabel(provider: string): string {
  // The hybrid task's local execution: not an engine of the list (nothing to install or sign in
  // to), but spend this screen should still name rather than print as an id.
  if (provider === "local-exec") return translate("localexec.title");
  return AI_PROVIDERS.find((candidate) => candidate.id === provider)?.label ?? provider;
}

/** The backend's filter spelling for one account: `provider|id`, and `provider|` for the system one. */
const usageKey = (stat: Pick<AccountStat, "provider" | "account_id">) => `${stat.provider}|${stat.account_id ?? ""}`;

function accountRowLabel(stat: Pick<AccountStat, "provider" | "account_id">, nameOf: AccountNamer) {
  return `${providerLabel(stat.provider)} · ${nameOf(stat.provider, stat.account_id)}`;
}

function tokensOf(stat: ProviderStat): number {
  return stat.input_tokens + stat.output_tokens + stat.cache_read_tokens + stat.cache_write_tokens;
}

/**
 * What every engine has spent, over a window you choose.
 *
 * The screen the status-bar meter defers to. Same data and the same honesty about it — measured
 * spend, never a fraction of a plan — but a screen can afford four windows, a shape over time, and
 * the per-model split that says *why* one engine costs what it does.
 *
 * The chart is inline SVG. There is no chart library in this project and one bar chart does not
 * justify adding one; what it costs instead is the geometry below, which is about fifteen lines.
 */
export function UsageStatsSection() {
  const t = useT();
  const locale = useLanguageStore((s) => (s.language === "es" ? "es-ES" : "en-US"));
  const [hours, setHours] = useState<number>(24 * 7);
  const [stats, setStats] = useState<UsageStats | null>(null);
  const [loading, setLoading] = useState(true);
  /** `""` is every account; otherwise one, as `provider|id`. */
  const [account, setAccount] = useState("");
  const accounts = useAiAccountsStore((s) => s.accounts);
  const accountsLoaded = useAiAccountsStore((s) => s.loaded);
  const ensureAccounts = useAiAccountsStore((s) => s.ensure);
  const nameOf = useAccountName();

  useEffect(() => {
    void ensureAccounts();
  }, [ensureAccounts]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    aiUsageStats(hours, account || null)
      .then((answer) => {
        // Guarded twice: by the unmount flag, and by the window the answer says it is about. The
        // picker is faster than the query, and a slow answer for 30 days landing under the 5-hour
        // heading is the one bug this screen can have that nobody would notice.
        if (live && answer.window_hours === hours) setStats(answer);
      })
      .catch(() => {
        if (live) setStats(null);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [hours, account]);

  // Only where there is something to tell apart: an install with one login per CLI, and no history
  // from an account since removed, reads exactly as it did before accounts existed.
  const byAccount = stats?.accounts ?? [];
  const showAccounts = accountsLoaded && (accounts.length > 0 || byAccount.some((row) => row.account_id));
  const accountOptions: SelectOption[] = [
    { value: "", label: t("usage.allAccounts") },
    ...byAccount.map((row) => ({
      value: usageKey(row),
      label: accountRowLabel(row, nameOf),
      leading: <ProviderGlyph providerId={row.provider} size={13} />,
    })),
  ];
  // The picked account can have spent nothing in a newly picked window; it stays selectable
  // rather than the filter silently resetting under the user.
  if (account && !accountOptions.some((option) => option.value === account)) {
    const [provider, id] = account.split("|");
    accountOptions.push({
      value: account,
      label: accountRowLabel({ provider, account_id: id || null }, nameOf),
      leading: <ProviderGlyph providerId={provider} size={13} />,
    });
  }

  const totals = useMemo(() => {
    const providers = stats?.providers ?? [];
    return providers.reduce(
      (acc, p) => ({
        tokens: acc.tokens + tokensOf(p),
        input: acc.input + p.input_tokens,
        output: acc.output + p.output_tokens,
        cached: acc.cached + p.cache_read_tokens + p.cache_write_tokens,
        cost: acc.cost + p.cost_usd,
        costed: acc.costed + p.costed_runs,
        runs: acc.runs + p.runs,
      }),
      { tokens: 0, input: 0, output: 0, cached: 0, cost: 0, costed: 0, runs: 0 },
    );
  }, [stats]);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          options={WINDOWS.map((window) => ({ value: String(window.hours), label: t(window.labelKey) }))}
          value={String(hours)}
          onChange={(value) => setHours(Number(value))}
          layoutId="cf-set-usage-window"
        />
        {loading && <Loader2 size={13} className="animate-spin text-[var(--cf-text-muted)]" />}
        {showAccounts && (
          <div className="ml-auto w-[210px]">
            <Select
              size="sm"
              ariaLabel={t("usage.accountFilter")}
              value={account}
              onChange={setAccount}
              options={accountOptions}
            />
          </div>
        )}
      </div>

      {!stats || totals.runs === 0 ? (
        <p className="px-3 py-6 text-center text-[12px] text-[var(--cf-text-muted)]">
          {t(loading ? "usage.statsLoading" : "usage.quietWindow")}
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile icon={Layers} label={t("usage.totalTokens")} value={compactTokens(totals.tokens)} />
            <Tile icon={Zap} label={t("usage.runs")} value={String(totals.runs)} />
            <Tile
              icon={Coins}
              label={t("usage.totalCost")}
              value={totals.costed > 0 ? formatCost(totals.cost) : t("usage.noCost")}
              // Said on the tile rather than in a footnote: the number is a sum over the runs that
              // reported a price, and how many of the window's runs those were changes what it means.
              note={
                totals.costed > 0 && totals.costed < totals.runs
                  ? t("usage.costedOf", { n: totals.costed, total: totals.runs })
                  : undefined
              }
            />
            <Tile
              icon={Gauge}
              label={t("usage.cacheShare")}
              value={`${Math.round((totals.cached / Math.max(totals.tokens, 1)) * 100)}%`}
              note={t("usage.cacheShareNote")}
            />
          </div>

          <Chart stats={stats} locale={locale} />

          <ProviderSplit providers={stats.providers} total={totals.tokens} />

          {showAccounts && !account && <AccountTable rows={byAccount} nameOf={nameOf} />}

          <ModelTable models={stats.models} />

          <TaskTable tasks={stats.tasks} />
        </>
      )}

      <SentBreakdownCard hours={hours} />

      <OutcomesCard hours={hours} />

      {stats?.since && (
        <p className="text-[11px] text-[var(--cf-text-muted)]">
          {t("usage.since", { date: new Date(stats.since).toLocaleString(locale) })}
        </p>
      )}
    </section>
  );
}

export function Tile({
  icon: Icon,
  label,
  value,
  note,
}: {
  icon: typeof Gauge;
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <div className="rounded-lg border border-[var(--cf-border)] px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--cf-text-muted)]">
        <Icon size={12} className="shrink-0" />
        <span className="min-w-0 break-words leading-snug">{label}</span>
      </div>
      <p className="mt-0.5 text-[17px] font-semibold tabular-nums">{value}</p>
      {note && <p className="text-[11px] leading-snug text-[var(--cf-text-muted)]">{note}</p>}
    </div>
  );
}

const CHART_HEIGHT = 120;

/**
 * Which buckets carry a label under the chart, and what it says. Each window marks the boundary a
 * reader counts in: hours inside a short window, days across a week, every fifth day across a
 * month (counted back from today, so today is always labelled). Local time, except a whole-day
 * column: the backend aligns buckets in UTC, so a day column starts at 21:00 the evening before in
 * Chile and would carry yesterday's date — it is named by its UTC date, the day it holds.
 */
function axisTicks(stats: UsageStats, locale: string): { at: number; label: string }[] {
  const minutes = stats.bucket_minutes;
  const day = (d: Date) => d.toLocaleDateString(locale, { weekday: "short", day: "numeric" });
  const ticks: { at: number; label: string }[] = [];
  stats.series.forEach((bucket, at) => {
    const start = new Date(bucket.start);
    if (minutes >= 60 * 24) {
      if ((stats.series.length - 1 - at) % 5 === 0) {
        ticks.push({ at, label: start.toLocaleDateString(locale, { day: "numeric", month: "short", timeZone: "UTC" }) });
      }
      return;
    }
    if (minutes >= 60 * 6) {
      const before = new Date(start.getTime() - minutes * 60_000);
      if (before.toDateString() !== start.toDateString()) ticks.push({ at, label: day(start) });
      return;
    }
    if (start.getMinutes() !== 0) return;
    const every = minutes >= 60 ? 4 : 1;
    if (start.getHours() % every !== 0) return;
    ticks.push({
      at,
      label: start.getHours() === 0 ? day(start) : start.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }),
    });
  });
  return ticks;
}

/** One bucket in full — the day always, and the hours it covers unless it is a whole day. */
function bucketRange(iso: string, minutes: number, locale: string): string {
  const start = new Date(iso);
  if (minutes >= 60 * 24) {
    return start.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  }
  const date = start.toLocaleDateString(locale, { weekday: "short", day: "numeric", month: "short" });
  const clock = (d: Date) => d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  return `${date}, ${clock(start)}–${clock(new Date(start.getTime() + minutes * 60_000))}`;
}

/**
 * Tokens over the window, one bar per bucket.
 *
 * Scaled to the busiest bucket, which is the only honest scale available: there is no quota to
 * measure against, so the chart answers "when was I busy" rather than "how close am I to a limit".
 * The bars are drawn as a percentage of the width so the SVG resizes with the pane without a
 * measurement pass; the labelled boundaries get a faint guide line so a bar can be read against
 * the day or hour it falls in.
 */
function Chart({ stats, locale }: { stats: UsageStats; locale: string }) {
  const t = useT();
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(stats.peak_tokens, 1);
  const count = Math.max(stats.series.length, 1);
  const width = 100 / count;
  const ticks = useMemo(() => axisTicks(stats, locale), [stats, locale]);

  const at = hover !== null ? stats.series[hover] : null;

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <div className="mb-1.5 flex items-baseline gap-2">
        <span className={SECTION_LABEL}>{t("usage.overTime")}</span>
        <span className="ml-auto min-w-0 truncate text-[11px] tabular-nums text-[var(--cf-text-muted)]">
          {at
            ? `${bucketRange(at.start, stats.bucket_minutes, locale)} · ${compactTokens(at.tokens)} · ${t("usage.runsN", { n: at.runs })}`
            : t("usage.peakN", { n: compactTokens(stats.peak_tokens) })}
        </span>
      </div>

      <svg
        viewBox={`0 0 100 ${CHART_HEIGHT}`}
        preserveAspectRatio="none"
        className="h-[120px] w-full"
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <line
            key={tick.at}
            x1={tick.at * width}
            x2={tick.at * width}
            y1={0}
            y2={CHART_HEIGHT}
            stroke="var(--cf-border)"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <line x1={0} x2={100} y1={CHART_HEIGHT} y2={CHART_HEIGHT} stroke="var(--cf-border)" vectorEffect="non-scaling-stroke" />
        {stats.series.map((bucket, at) => {
          const height = (bucket.tokens / peak) * (CHART_HEIGHT - 4);
          return (
            <g key={bucket.start} onMouseEnter={() => setHover(at)}>
              {/* A full-height transparent bar behind each column: an empty bucket has no bar to
                  hover, and the gaps are exactly what somebody reading a sparse window points at. */}
              <rect x={at * width} y={0} width={width} height={CHART_HEIGHT} fill="transparent" />
              <rect
                x={at * width + width * 0.15}
                y={CHART_HEIGHT - height}
                width={width * 0.7}
                height={height}
                rx={0.4}
                fill="var(--cf-accent)"
                opacity={hover === null || hover === at ? 0.9 : 0.4}
              />
            </g>
          );
        })}
      </svg>

      {/* Each label starts at its guide line; one too close to the right edge ends there instead. */}
      <div className="relative mt-1 h-[14px] text-[10.5px] tabular-nums text-[var(--cf-text-muted)]">
        {ticks.map((tick) => {
          const left = tick.at * width;
          return (
            <span
              key={tick.at}
              className="absolute top-0 whitespace-nowrap"
              style={left > 88 ? { right: `${100 - left}%`, paddingRight: 3 } : { left: `${left}%`, paddingLeft: 3 }}
            >
              {tick.label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Who the tokens went to, as one stacked bar plus a legend that carries the numbers. */
function ProviderSplit({ providers, total }: { providers: ProviderStat[]; total: number }) {
  const t = useT();
  if (providers.length === 0) return null;

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("usage.byProvider")}</p>

      <div className="flex h-2 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
        {providers.map((provider) => (
          <div
            key={provider.provider}
            title={providerLabel(provider.provider)}
            style={{
              width: `${(tokensOf(provider) / Math.max(total, 1)) * 100}%`,
              background: colourFor(provider.provider),
            }}
          />
        ))}
      </div>

      <div className="mt-2 space-y-1.5">
        {providers.map((provider) => {
          const tokens = tokensOf(provider);
          return (
            <div key={provider.provider} className="flex items-center gap-1.5 text-[12px]">
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ background: colourFor(provider.provider) }}
              />
              <span className="min-w-0 flex-1 break-words leading-snug">{providerLabel(provider.provider)}</span>
              <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">
                {t("usage.runsN", { n: provider.runs })}
              </span>
              <span className="w-14 shrink-0 text-right tabular-nums">{compactTokens(tokens)}</span>
              <span className="w-16 shrink-0 text-right tabular-nums text-[var(--cf-text-muted)]">
                {provider.costed_runs > 0 ? formatCost(provider.cost_usd) : t("usage.noCost")}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Which login spent it — the split that says whether the second subscription is pulling its
 * weight. Unfiltered on the backend, so it stays whole whichever account the screen is narrowed to;
 * it is hidden while narrowed, where it would be a table of one. */
function AccountTable({ rows, nameOf }: { rows: AccountStat[]; nameOf: AccountNamer }) {
  const t = useT();
  if (rows.length === 0) return null;
  const peak = Math.max(...rows.map((row) => row.tokens), 1);

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("usage.byAccount")}</p>
      <div className="space-y-1.5">
        {rows.map((row) => (
          <div key={usageKey(row)}>
            <div className="flex items-center gap-1.5 text-[12px]">
              <ProviderGlyph providerId={row.provider} size={12} />
              <span className="min-w-0 flex-1 break-words leading-snug">{accountRowLabel(row, nameOf)}</span>
              <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">
                {t("usage.runsN", { n: row.runs })}
              </span>
              <span className="w-14 shrink-0 text-right tabular-nums">{compactTokens(row.tokens)}</span>
              <span className="w-16 shrink-0 text-right tabular-nums text-[var(--cf-text-muted)]">
                {row.costed_runs > 0 ? formatCost(row.cost_usd) : t("usage.noCost")}
              </span>
            </div>
            <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.max((row.tokens / peak) * 100, 2)}%`, background: colourFor(row.provider) }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Which part of the app spent it.
 *
 * The one breakdown that can be read for a *gap* rather than a total: every other table here answers
 * "where did my tokens go", and none of them can answer "is my PR review being counted at all". A
 * feature that ran and is missing from this list is a hole in the meter, and now it is visible
 * instead of having to be reasoned about.
 */
function TaskTable({ tasks }: { tasks: TaskStat[] }) {
  const t = useT();
  if (tasks.length === 0) return null;
  const peak = Math.max(...tasks.map((task) => task.tokens), 1);

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("usage.byTask")}</p>
      <div className="space-y-1.5">
        {tasks.map((task) => (
          <div key={task.task || "unknown"}>
            <div className="flex items-center gap-1.5 text-[12px]">
              <span className="min-w-0 flex-1 break-words leading-snug">{taskLabel(task.task, t)}</span>
              <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">
                {t("usage.runsN", { n: task.runs })}
              </span>
              <span className="w-14 shrink-0 text-right tabular-nums">{compactTokens(task.tokens)}</span>
              <span className="w-16 shrink-0 text-right tabular-nums text-[var(--cf-text-muted)]">
                {task.costed_runs > 0 ? formatCost(task.cost_usd) : t("usage.noCost")}
              </span>
            </div>
            <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
              <div
                className="h-full rounded-full bg-[var(--cf-accent-fill)]"
                style={{ width: `${Math.max((task.tokens / peak) * 100, 2)}%` }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The `ai::task` ids, as something to read. An id with no entry is shown raw rather than hidden —
 * a flow added on the Rust side should show up here the day it starts spending, not the day
 * somebody remembers to translate it. */
const TASK_LABELS: Record<string, TranslationKey> = {
  chat: "usage.task.chat",
  inline: "usage.task.inline",
  "note-write": "usage.task.noteWrite",
  notebook: "usage.task.notebook",
  commit: "usage.task.commit",
  analyze: "usage.task.analyze",
  "review-pr": "usage.task.reviewPr",
  "fix-finding": "usage.task.fixFinding",
  "pr-description": "usage.task.prDescription",
  "comment-reply": "usage.task.commentReply",
  conflict: "usage.task.conflict",
  stories: "usage.task.stories",
  "stories-verify": "usage.task.storiesVerify",
  "story-tests": "usage.task.storyTests",
  "work-item-review": "usage.task.workItemReview",
  "repo-doc": "usage.task.repoDoc",
  "workspace-doc": "usage.task.workspaceDoc",
  "repair-json": "usage.task.repairJson",
  "chat-title": "usage.task.chatTitle",
  "side-question": "usage.task.sideQuestion",
  flows: "usage.task.flows",
  "flow-build": "usage.task.flowBuild",
  "repo-diagram": "usage.task.repoDiagram",
  "logs-analyze": "usage.task.logsAnalyze",
  "api-explain": "usage.task.apiExplain",
  "api-tests": "usage.task.apiTests",
  "api-request": "usage.task.apiRequest",
  "skill-write": "usage.task.skillWrite",
  "db-assist": "usage.task.dbAssist",
  "diagram-draw": "usage.task.diagramDraw",
  "diagram-rows": "usage.task.diagramRows",
  "pipeline-analyze": "usage.task.pipelineAnalyze",
  "hybrid-execute": "usage.task.hybridExecute",
  meetings: "usage.task.meetings",
  worklog: "worklog.usageTask",
  "spoken-summary": "usage.task.spokenSummary",
  "team-call": "usage.task.teamCall",
  codi: "usage.task.codi",
  "codi-research": "usage.task.codiResearch",
  "codi-answer": "usage.task.codiAnswer",
  "codi-read": "usage.task.codiRead",
  architecture: "usage.task.architecture",
  design: "usage.task.design",
  other: "usage.task.other",
};

export function taskLabel(id: string, t: (key: TranslationKey) => string): string {
  if (id === "") return t("usage.task.unlabelled");
  const key = TASK_LABELS[id];
  return key ? t(key) : id;
}

/** The per-model split — where an engine routed across two models stops reading as one average. */
function ModelTable({ models }: { models: ModelStat[] }) {
  const t = useT();
  if (models.length === 0) return null;
  const peak = Math.max(...models.map((model) => model.tokens), 1);

  return (
    <div className="rounded-lg border border-[var(--cf-border)] p-3">
      <p className={`mb-1.5 ${SECTION_LABEL}`}>{t("usage.byModel")}</p>
      <div className="space-y-1.5">
        {models.map((model) => (
          <div key={`${model.provider}/${model.model}`}>
            <div className="flex items-center gap-1.5 text-[12px]">
              <span className="min-w-0 flex-1 truncate">
                {/* The model is the row; the engine is the qualifier, because two engines can be
                    pointed at the same model id and the pair is what identifies a row. */}
                {model.model ? <span className="font-mono">{model.model}</span> : t("usage.modelUnnamed")}
                <span className="ml-1.5 text-[11px] text-[var(--cf-text-muted)]">
                  {providerLabel(model.provider)}
                </span>
              </span>
              <span className="shrink-0 tabular-nums text-[var(--cf-text-muted)]">
                {t("usage.runsN", { n: model.runs })}
              </span>
              <span className="w-14 shrink-0 text-right tabular-nums">{compactTokens(model.tokens)}</span>
              <span className="w-16 shrink-0 text-right tabular-nums text-[var(--cf-text-muted)]">
                {model.costed_runs > 0 ? formatCost(model.cost_usd) : t("usage.noCost")}
              </span>
            </div>
            <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-[var(--cf-press)]">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.max((model.tokens / peak) * 100, 2)}%`,
                  background: colourFor(model.provider),
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
