/**
 * A chart of one measure over time: thin lines from zero, a recessive grid, and a crosshair that
 * reads every series at the moment under the pointer (or under the arrow keys). One series needs
 * no legend — the panel's title names it; two or more always get one. Colours are handed out in a
 * fixed order (`--cf-series-*`) and a ninth series is not drawn rather than given an invented one.
 */
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { SLOTS, clock, formatValue, nearestIndex, seriesColor, seriesName, stretches, ticks } from "../../lib/observe/model";
import type { ObserveSeries, ObserveUnit } from "../../lib/tauri/observeCommands";
import { useLanguageStore, useT } from "../../state/languageStore";

const MARGIN = { left: 48, right: 14, top: 8, bottom: 20 };

function path(points: [number, number][], x: (t: number) => number, y: (v: number) => number): string {
  return points.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
}

export function SeriesChart({ series, unit, minutes, label, height = 132, busy = false }: { series: ObserveSeries[]; unit: ObserveUnit; minutes: number; label: string; height?: number; busy?: boolean }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const drawn = useMemo(() => series.filter((one) => one.points.length > 0).slice(0, SLOTS), [series]);
  const left = series.length - drawn.length;
  const scale = useMemo(() => {
    const times = drawn.flatMap((one) => [one.points[0][0], one.points[one.points.length - 1][0]]);
    const values = drawn.flatMap((one) => one.points.map((point) => point[1])).filter(Number.isFinite);
    const from = Math.min(...times);
    const to = Math.max(...times);
    const marks = ticks(values.length ? Math.max(...values) : 0);
    // The series with the most points is the one the crosshair walks along.
    const guide = drawn.reduce<ObserveSeries | null>((best, one) => (!best || one.points.length > best.points.length ? one : best), null);
    const gap = guide && guide.points.length > 1 ? (to - from) / (guide.points.length - 1) : 60;
    return { from, to: to > from ? to : from + 1, marks, top: marks[marks.length - 1], guide, gap };
  }, [drawn]);

  if (drawn.length === 0) return <div ref={box} style={{ height }} className="flex items-center justify-center text-[11.5px] text-[var(--cf-text-faint)]">{t("observe.chart.empty")}</div>;

  const inner = Math.max(10, width - MARGIN.left - MARGIN.right);
  const x = (time: number) => MARGIN.left + ((time - scale.from) / (scale.to - scale.from)) * inner;
  const y = (value: number) => MARGIN.top + (1 - Math.min(1, Math.max(0, value / scale.top))) * (height - MARGIN.top - MARGIN.bottom);
  const floor = y(0);
  // Zero is zero in every unit: «0 µs» at the foot of an axis of seconds reads as a different scale.
  const tickText = (value: number) => (value === 0 ? "0" : formatValue(value, unit === "rps" ? "" : unit, locale));

  const at = (time: number | null) =>
    time === null
      ? []
      : drawn.map((one, slot) => {
          const index = nearestIndex(one.points, time);
          const point = one.points[index];
          // A series with nothing near that moment says nothing, rather than its closest value.
          return point && Math.abs(point[0] - time) <= scale.gap * 1.5 ? { slot, name: seriesName(one.labels), point } : null;
        });
  const read = at(hover);

  const onMove = (event: PointerEvent<SVGRectElement>) => {
    const guide = scale.guide;
    if (!guide) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const time = scale.from + ((event.clientX - bounds.left) / Math.max(1, bounds.width)) * (scale.to - scale.from);
    setHover(guide.points[nearestIndex(guide.points, time)][0]);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const guide = scale.guide;
    if (!guide) return;
    if (event.key === "Escape") return setHover(null);
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const now = hover === null ? guide.points.length - 1 : nearestIndex(guide.points, hover);
    const next = Math.min(guide.points.length - 1, Math.max(0, now + (event.key === "ArrowRight" ? 1 : -1)));
    setHover(guide.points[next][0]);
  };

  const hoverX = hover === null ? 0 : x(hover);
  const flip = hoverX > MARGIN.left + inner * 0.6;

  return (
    <div className="min-w-0">
      <div
        ref={box}
        tabIndex={0}
        role="img"
        aria-label={label}
        onKeyDown={onKey}
        onFocus={() => scale.guide && setHover(scale.guide.points[scale.guide.points.length - 1][0])}
        onBlur={() => setHover(null)}
        className={`relative rounded-md outline-none transition-opacity duration-150 focus-visible:shadow-[0_0_0_2px_var(--cf-focus)] ${busy ? "opacity-50" : ""}`}
        style={{ height }}
      >
        {width > 0 && (
          <svg width={width} height={height} className="block">
            {scale.marks.map((mark) => (
              <g key={mark}>
                <line x1={MARGIN.left} x2={MARGIN.left + inner} y1={y(mark)} y2={y(mark)} stroke="var(--cf-border)" strokeWidth={1} />
                <text x={MARGIN.left - 6} y={y(mark) + 3} textAnchor="end" fontSize={10} fill="var(--cf-text-faint)" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {tickText(mark)}
                </text>
              </g>
            ))}
            {[0, 0.25, 0.5, 0.75, 1].map((share) => (
              <text key={share} x={MARGIN.left + inner * share} y={height - 5} textAnchor={share === 0 ? "start" : share === 1 ? "end" : "middle"} fontSize={10} fill="var(--cf-text-faint)" style={{ fontVariantNumeric: "tabular-nums" }}>
                {clock(scale.from + (scale.to - scale.from) * share, minutes, locale)}
              </text>
            ))}
            {drawn.map((one, slot) => {
              const parts = stretches(one.points);
              const last = one.points[one.points.length - 1];
              return (
                <g key={slot}>
                  {drawn.length === 1 && parts.map((part, i) => part.length > 1 && <path key={`a${i}`} d={`${path(part, x, y)}L${x(part[part.length - 1][0]).toFixed(1)},${floor}L${x(part[0][0]).toFixed(1)},${floor}Z`} fill={seriesColor(slot)} opacity={0.1} />)}
                  {parts.map((part, i) =>
                    part.length > 1 ? (
                      <path key={i} d={path(part, x, y)} fill="none" stroke={seriesColor(slot)} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    ) : (
                      // One reading with nothing either side of it: a dot, since there is no line to draw.
                      <circle key={i} cx={x(part[0][0])} cy={y(part[0][1])} r={2} fill={seriesColor(slot)} />
                    ),
                  )}
                  {drawn.length <= 4 && hover === null && <circle cx={x(last[0])} cy={y(last[1])} r={4} fill={seriesColor(slot)} stroke="var(--cf-surface)" strokeWidth={2} />}
                </g>
              );
            })}
            {hover !== null && (
              <g pointerEvents="none">
                <line x1={hoverX} x2={hoverX} y1={MARGIN.top} y2={floor} stroke="var(--cf-border-strong)" strokeWidth={1} />
                {read.map((entry) => entry && <circle key={entry.slot} cx={x(entry.point[0])} cy={y(entry.point[1])} r={4} fill={seriesColor(entry.slot)} stroke="var(--cf-surface)" strokeWidth={2} />)}
              </g>
            )}
            <rect x={MARGIN.left} y={0} width={inner} height={height - MARGIN.bottom} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
          </svg>
        )}
        {hover !== null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-[120px] max-w-[320px] rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-2 py-1.5 text-[11.5px] shadow-[var(--cf-shadow)]"
            style={flip ? { right: width - hoverX + 10 } : { left: hoverX + 10 }}
          >
            <div className="pb-0.5 text-[10.5px] text-[var(--cf-text-faint)]">{clock(hover, minutes, locale)}</div>
            {read.map(
              (entry) =>
                entry && (
                  <div key={entry.slot} className="flex min-w-0 items-center gap-1.5">
                    <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: seriesColor(entry.slot) }} />
                    <span className="shrink-0 font-semibold text-[var(--cf-text)]" style={{ fontVariantNumeric: "tabular-nums" }}>
                      {formatValue(entry.point[1], unit, locale)}
                    </span>
                    {drawn.length > 1 && <span className="truncate text-[var(--cf-text-muted)]">{entry.name}</span>}
                  </div>
                ),
            )}
          </div>
        )}
      </div>
      {drawn.length > 1 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 pl-[48px] pt-1 text-[11px] text-[var(--cf-text-muted)]">
          {drawn.map((one, slot) => (
            <span key={slot} className="flex min-w-0 max-w-[260px] items-center gap-1.5">
              <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: seriesColor(slot) }} />
              <span className="truncate">{seriesName(one.labels) || `#${slot + 1}`}</span>
            </span>
          ))}
          {left > 0 && <span className="text-[var(--cf-text-faint)]">{t("observe.chart.notDrawn", { count: left })}</span>}
        </div>
      )}
    </div>
  );
}

/** The same values as rows: what the chart shows, for whoever would rather read than aim. */
export function SeriesTable({ series, unit, minutes }: { series: ObserveSeries[]; unit: ObserveUnit; minutes: number }) {
  const t = useT();
  const locale = useLanguageStore((s) => s.language);
  const drawn = series.filter((one) => one.points.length > 0).slice(0, SLOTS);
  const rows = useMemo(() => {
    const times = [...new Set(drawn.flatMap((one) => one.points.map((point) => point[0])))].sort((a, b) => b - a).slice(0, 300);
    const lookup = drawn.map((one) => new Map(one.points));
    return times.map((time) => ({ time, values: lookup.map((map) => map.get(time)) }));
  }, [drawn]);
  if (drawn.length === 0) return <div className="py-6 text-center text-[11.5px] text-[var(--cf-text-faint)]">{t("observe.chart.empty")}</div>;
  return (
    <div className="max-h-[170px] overflow-auto rounded-md border border-[var(--cf-border)]">
      <table className="w-full border-collapse text-[11.5px]" style={{ fontVariantNumeric: "tabular-nums" }}>
        <thead className="sticky top-0 bg-[var(--cf-surface-raised)] text-left text-[var(--cf-text-muted)]">
          <tr>
            <th className="px-2 py-1 font-medium">{t("observe.chart.time")}</th>
            {drawn.map((one, slot) => (
              <th key={slot} className="px-2 py-1 font-medium">
                <span className="flex items-center gap-1.5">
                  <span className="h-[2px] w-3 shrink-0 rounded-full" style={{ background: seriesColor(slot) }} />
                  <span className="max-w-[220px] truncate">{seriesName(one.labels) || t("observe.chart.value")}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.time} className="border-t border-[var(--cf-border)]">
              <td className="px-2 py-[3px] text-[var(--cf-text-muted)]">{clock(row.time, minutes, locale)}</td>
              {row.values.map((value, slot) => (
                <td key={slot} className="px-2 py-[3px] text-[var(--cf-text)]">
                  {value === undefined ? "—" : formatValue(value, unit, locale)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
