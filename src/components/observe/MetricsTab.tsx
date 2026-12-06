/**
 * The three questions about a service — how much it is asked, how much of that fails, how long
 * the slow requests take — as three charts on the same stretch of time, one measure each. Every
 * chart shows the PromQL it came from, and that query can be rewritten in place: a number nobody
 * can check is not evidence.
 */
import { useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw, Table2 } from "lucide-react";
import { iconButtonClass } from "../common/Button";
import { Tooltip } from "../common/Tooltip";
import { fieldClass } from "../common/recipes";
import { formatValue, lastValue } from "../../lib/observe/model";
import { observeGetMetrics, observeGetRed, type ObservePanel, type ObserveRed } from "../../lib/tauri/observeCommands";
import { useLanguageStore, useT } from "../../state/languageStore";
import type { TranslationKey } from "../../lib/i18n/translations";
import { SeriesChart, SeriesTable } from "./SeriesChart";

type PanelKey = "rate" | "errors" | "duration";
const PANELS: { key: PanelKey; title: TranslationKey; unit: ObservePanel["unit"] }[] = [
  { key: "rate", title: "observe.metrics.rate", unit: "rps" },
  { key: "errors", title: "observe.metrics.errors", unit: "ratio" },
  { key: "duration", title: "observe.metrics.duration", unit: "ms" },
];

const blank = (unit: ObservePanel["unit"]): ObservePanel => ({ expr: "", unit, series: [], error: null });

export function MetricsTab({ sourceId, service, minutes, tick, onPanels }: { sourceId: string; service: string; minutes: number; tick: number; onPanels: (panels: Record<PanelKey, ObservePanel> | null) => void }) {
  const t = useT();
  const [red, setRed] = useState<ObserveRed | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // What the person rewrote: the query a panel is now asked with, and what it answered.
  const [own, setOwn] = useState<Partial<Record<PanelKey, ObservePanel>>>({});
  const ownRef = useRef(own);
  ownRef.current = own;
  const report = useRef(onPanels);
  report.current = onPanels;

  useEffect(() => {
    if (!service.trim()) {
      setRed(null);
      setError("");
      return;
    }
    let alive = true;
    setBusy(true);
    setError("");
    const rewritten = ownRef.current;
    void Promise.all([
      observeGetRed(sourceId, service, minutes).then(
        (answer) => ({ answer, why: "" }),
        (why) => ({ answer: null, why: String(why) }),
      ),
      // A rewritten query is asked again over the new stretch, not dropped.
      ...PANELS.map(async ({ key, unit }) => {
        const mine = rewritten[key];
        if (!mine) return null;
        try {
          return [key, { ...mine, unit, series: await observeGetMetrics(sourceId, mine.expr, minutes), error: null }] as const;
        } catch (why) {
          return [key, { ...mine, unit, series: [], error: String(why) }] as const;
        }
      }),
    ]).then(([first, ...rest]) => {
      if (!alive) return;
      setRed(first.answer);
      setError(first.why);
      setOwn(Object.fromEntries(rest.filter((entry) => entry !== null)));
      setBusy(false);
    });
    return () => {
      alive = false;
    };
  }, [sourceId, service, minutes, tick]);

  const panelOf = (key: PanelKey, unit: ObservePanel["unit"]): ObservePanel => own[key] ?? red?.[key] ?? blank(unit);
  useEffect(() => {
    report.current(red || Object.keys(own).length ? { rate: panelOf("rate", "rps"), errors: panelOf("errors", "ratio"), duration: panelOf("duration", "ms") } : null);
  }, [red, own]);

  const ask = async (key: PanelKey, unit: ObservePanel["unit"], expr: string) => {
    const text = expr.trim();
    if (!text) {
      setOwn(({ [key]: _gone, ...rest }) => rest);
      return;
    }
    setBusy(true);
    try {
      const series = await observeGetMetrics(sourceId, text, minutes);
      setOwn((current) => ({ ...current, [key]: { expr: text, unit, series, error: null } }));
    } catch (why) {
      setOwn((current) => ({ ...current, [key]: { expr: text, unit, series: [], error: String(why) } }));
    } finally {
      setBusy(false);
    }
  };

  if (!service.trim()) return <p className="px-1 py-8 text-center text-[12px] text-[var(--cf-text-faint)]">{t("observe.pickService")}</p>;

  return (
    <div className="flex flex-col gap-4">
      {red && (
        <p className="text-[11.5px] text-[var(--cf-text-faint)]">
          {t("observe.metrics.from", { recipe: red.recipe })} · <span className="font-mono">{red.selector}</span>
        </p>
      )}
      {error && <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-2 text-[12px] text-[var(--cf-text-muted)]">{error}</p>}
      {PANELS.map(({ key, title, unit }) => (
        <MetricPanel key={key} title={t(title)} panel={panelOf(key, unit)} rewritten={Boolean(own[key])} minutes={minutes} busy={busy} onAsk={(expr) => void ask(key, unit, expr)} onReset={() => setOwn(({ [key]: _gone, ...rest }) => rest)} />
      ))}
      {busy && !red && !error && (
        <div className="flex items-center justify-center gap-2 py-2 text-[12px] text-[var(--cf-text-muted)]">
          <Loader2 size={13} className="animate-spin" />
          {t("observe.loading")}
        </div>
      )}
    </div>
  );
}

function MetricPanel({ title, panel, rewritten, minutes, busy, onAsk, onReset }: { title: string; panel: ObservePanel; rewritten: boolean; minutes: number; busy: boolean; onAsk: (expr: string) => void; onReset: () => void }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const [expr, setExpr] = useState(panel.expr);
  const [table, setTable] = useState(false);
  useEffect(() => setExpr(panel.expr), [panel.expr]);
  const last = lastValue(panel.series);
  const several = panel.series.length > 1;

  return (
    <section className="min-w-0">
      <header className="flex items-baseline gap-2 pb-1">
        <h3 className="text-[12.5px] font-semibold text-[var(--cf-text)]">{title}</h3>
        {/* With several series there is no one «now»: the legend and the crosshair say each. */}
        {last !== null && !several && <span className="text-[13px] font-semibold text-[var(--cf-text)]">{formatValue(last, panel.unit, locale)}</span>}
        {last !== null && !several && <span className="text-[11px] text-[var(--cf-text-faint)]">{t("observe.metrics.now")}</span>}
        <span className="ml-auto flex items-center gap-0.5 self-center">
          {rewritten && (
            <Tooltip label={t("observe.metrics.reset")}>
              <button type="button" aria-label={t("observe.metrics.reset")} onClick={onReset} className={iconButtonClass({ size: "xs" })}>
                <RotateCcw size={12} />
              </button>
            </Tooltip>
          )}
          <Tooltip label={table ? t("observe.chart.asChart") : t("observe.chart.asTable")}>
            <button type="button" aria-label={table ? t("observe.chart.asChart") : t("observe.chart.asTable")} aria-pressed={table} onClick={() => setTable((on) => !on)} className={iconButtonClass({ size: "xs", active: table })}>
              <Table2 size={12} />
            </button>
          </Tooltip>
        </span>
      </header>
      {panel.error ? (
        <p className="rounded-md bg-[var(--cf-sunken)] px-3 py-5 text-center text-[12px] text-[var(--cf-text-muted)]">{panel.error}</p>
      ) : table ? (
        <SeriesTable series={panel.series} unit={panel.unit} minutes={minutes} />
      ) : (
        <SeriesChart series={panel.series} unit={panel.unit} minutes={minutes} busy={busy} label={last === null ? title : `${title}: ${formatValue(last, panel.unit, locale)}`} />
      )}
      <input
        value={expr}
        spellCheck={false}
        placeholder={t("observe.metrics.promql")}
        aria-label={`${title} · PromQL`}
        onChange={(event) => setExpr(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onAsk(expr);
        }}
        className={fieldClass({ size: "sm", className: "mt-1.5 w-full font-mono !text-[11px]" })}
      />
    </section>
  );
}
