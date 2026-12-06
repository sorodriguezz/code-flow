/**
 * «Investigar», the parts that are arithmetic: which source answers what, the scale of a chart,
 * how a number is written, where a span sits in its trace, and the runbook an investigation
 * leaves behind.
 */
import type { ObserveKind, ObserveLogLine, ObservePanel, ObserveSeries, ObserveSource, ObserveSpec, ObserveTrace, ObserveTraceSummary, ObserveUnit } from "../tauri/observeCommands";

export const KINDS: ObserveKind[] = ["prometheus", "loki", "tempo", "jaeger"];
export const KIND_LABEL: Record<ObserveKind, string> = { prometheus: "Prometheus", loki: "Loki", tempo: "Tempo", jaeger: "Jaeger" };
/** Where a local one of each listens. */
export const KIND_ADDRESS: Record<ObserveKind, string> = { prometheus: "http://localhost:9090", loki: "http://localhost:3100", tempo: "http://localhost:3200", jaeger: "http://localhost:16686" };

export type Signal = "metrics" | "logs" | "traces";
export const SIGNALS: Signal[] = ["metrics", "logs", "traces"];
export const SIGNAL_OF: Record<ObserveKind, Signal> = { prometheus: "metrics", loki: "logs", tempo: "traces", jaeger: "traces" };

export function blankSpec(kind: ObserveKind): ObserveSpec {
  return { url: KIND_ADDRESS[kind], auth: "", user: "", tenant: "", aiAccess: "" };
}

export function sourcesFor(sources: ObserveSource[], signal: Signal): ObserveSource[] {
  return sources.filter((source) => SIGNAL_OF[source.kind] === signal);
}

/** The source a tab asks: the one picked, while it is still there, or the first of its kind. */
export function sourceFor(sources: ObserveSource[], signal: Signal, picked?: string | null): ObserveSource | null {
  const mine = sourcesFor(sources, signal);
  return mine.find((source) => source.id === picked) ?? mine[0] ?? null;
}

/** The stretches of time offered, in minutes. */
export const RANGES = [15, 60, 360, 1440, 10080] as const;
export function rangeLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${minutes / 60} h`;
  return `${minutes / 1440} d`;
}

/**
 * The service a container most likely is, among the ones the sources know: its own name, or its
 * name without what Compose and Kubernetes add around it (`shop-orders-1`, `orders-7d9f8b6c5-x2x`).
 */
export function guessService(name: string, services: string[]): string | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  const exact = services.find((service) => service.toLowerCase() === wanted);
  if (exact) return exact;
  const parts = wanted.split(/[-_./]/).filter(Boolean);
  let best: string | null = null;
  for (const service of services) {
    const low = service.toLowerCase();
    if (low.length < 3) continue;
    const whole = parts.includes(low) || wanted.startsWith(`${low}-`) || wanted.endsWith(`-${low}`) || wanted.includes(`-${low}-`) || wanted.includes(`_${low}_`);
    if (whole && (!best || service.length > best.length)) best = service;
  }
  return best;
}

// ------------------------------------------------------------------------------------- numbers

function plain(value: number, digits: number, locale?: string): string {
  return value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** A length of time, from microseconds to minutes, in the unit that reads best. */
export function formatDuration(ms: number, locale?: string): string {
  if (!Number.isFinite(ms)) return "—";
  if (ms < 1) return `${plain(ms * 1000, 0, locale)} µs`;
  if (ms < 1000) return `${plain(ms, ms < 100 ? 1 : 0, locale)} ms`;
  if (ms < 60_000) return `${plain(ms / 1000, 2, locale)} s`;
  return `${plain(ms / 60_000, 1, locale)} min`;
}

/** A value of a chart with its unit: `12.4 /s`, `2.5 %`, `120 ms`. */
export function formatValue(value: number, unit: ObserveUnit, locale?: string): string {
  if (!Number.isFinite(value)) return "—";
  if (unit === "ms") return formatDuration(value, locale);
  if (unit === "ratio") {
    const percent = value * 100;
    return `${plain(percent, percent < 1 ? 2 : 1, locale)} %`;
  }
  const abs = Math.abs(value);
  const text = abs >= 10_000 ? `${plain(value / 1000, 1, locale)}K` : plain(value, abs < 10 ? 2 : abs < 100 ? 1 : 0, locale);
  return unit === "rps" ? `${text} /s` : text;
}

/** Round numbers from zero to just past `max`, about `count` of them apart. */
export function ticks(max: number, count = 4): number[] {
  if (!(max > 0) || !Number.isFinite(max)) return [0, 1];
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((candidate) => candidate >= raw - 1e-12) ?? 10 * power;
  const out: number[] = [];
  for (let value = 0; value < max + step - 1e-9; value += step) out.push(Number(value.toPrecision(12)));
  return out;
}

/** What a series is called: its labels, without the metric's own name. */
export function seriesName(labels: Record<string, string>): string {
  const pairs = Object.entries(labels).filter(([key]) => key !== "__name__");
  if (pairs.length === 0) return labels.__name__ ?? "";
  return pairs.map(([key, value]) => `${key}="${value}"`).join(", ");
}

/** The index of the point closest in time to `at`. */
export function nearestIndex(points: [number, number][], at: number): number {
  if (points.length === 0) return -1;
  let low = 0;
  let high = points.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (points[mid][0] < at) low = mid;
    else high = mid;
  }
  return Math.abs(points[low][0] - at) <= Math.abs(points[high][0] - at) ? low : high;
}

/**
 * A series as the stretches it was measured over. Where the source has nothing for a while the
 * line stops and starts again: joined across, it would draw values nobody measured.
 */
export function stretches(points: [number, number][]): [number, number][][] {
  if (points.length < 2) return points.length ? [points] : [];
  const gaps = points.slice(1).map((point, i) => point[0] - points[i][0]).sort((a, b) => a - b);
  const usual = gaps[gaps.length >> 1];
  const out: [number, number][][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    if (points[i][0] - points[i - 1][0] > usual * 2.5) out.push([]);
    out[out.length - 1].push(points[i]);
  }
  return out;
}

/** The last value of a panel's first series. */
export function lastValue(series: ObserveSeries[]): number | null {
  const points = series[0]?.points;
  return points && points.length ? points[points.length - 1][1] : null;
}

export function peakValue(series: ObserveSeries[]): number | null {
  const values = series.flatMap((one) => one.points.map((point) => point[1])).filter(Number.isFinite);
  return values.length ? Math.max(...values) : null;
}

/** The hour of a point, and its day too when the chart spans more than one. */
export function clock(seconds: number, minutes: number, locale?: string): string {
  const date = new Date(seconds * 1000);
  const time = date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  if (minutes <= 1440) return time;
  return `${date.toLocaleDateString(locale, { day: "2-digit", month: "2-digit" })} ${time}`;
}

/** A log line's moment — it comes in nanoseconds, as text — in milliseconds. */
export function logMillis(at: string): number {
  return at.length > 6 ? Number(at.slice(0, -6)) : 0;
}

// --------------------------------------------------------------------------------------- traces

/** How many series or services get a colour of their own. The next ones share a neutral one. */
export const SLOTS = 8;
export function seriesColor(slot: number): string {
  return slot < SLOTS ? `var(--cf-series-${slot + 1})` : "var(--cf-text-faint)";
}

/** The colour slot of each name, by the order they first appear: it follows the name, not its rank. */
export function slotsOf(names: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const name of names) if (!out.has(name)) out.set(name, Math.min(out.size, SLOTS));
  return out;
}

export interface WaterfallRow {
  /** Where the span starts and how wide it is, in hundredths of the trace. */
  left: number;
  width: number;
}

/** Where each span sits along its trace. */
export function waterfall(trace: ObserveTrace): WaterfallRow[] {
  const whole = Math.max(trace.durationMs, 1e-6);
  return trace.spans.map((span) => {
    const left = Math.min(100, Math.max(0, (span.offsetMs / whole) * 100));
    return { left, width: Math.min(100 - left, Math.max(0, (span.durationMs / whole) * 100)) };
  });
}

// -------------------------------------------------------------------------------------- runbook

export interface Investigation {
  service: string;
  minutes: number;
  /** When it was looked at, already written out. */
  at: string;
  panels: { title: string; panel: ObservePanel | null }[];
  logQuery: string;
  lines: ObserveLogLine[];
  traces: ObserveTraceSummary[];
}

export interface RunbookWords {
  title: string;
  window: string;
  metrics: string;
  last: string;
  peak: string;
  logs: string;
  traces: string;
  failed: string;
  nothing: string;
  happened: string;
  done: string;
  next: string;
}

/**
 * What was seen, as a note: the numbers with the query each came from, the lines that say
 * something went wrong, the slow and the failed traces — and three headings left for the person.
 */
export function runbook(seen: Investigation, words: RunbookWords, locale?: string): string {
  const out: string[] = [`# ${words.title}: ${seen.service}`, "", `${words.window}: ${rangeLabel(seen.minutes)} · ${seen.at}`, ""];
  out.push(`## ${words.metrics}`, "");
  const drawn = seen.panels.filter((entry) => entry.panel && entry.panel.series.length > 0);
  if (drawn.length === 0) out.push(words.nothing, "");
  for (const { title, panel } of drawn) {
    if (!panel) continue;
    const last = lastValue(panel.series);
    const peak = peakValue(panel.series);
    out.push(`- **${title}** — ${words.last} ${last === null ? "—" : formatValue(last, panel.unit, locale)}, ${words.peak} ${peak === null ? "—" : formatValue(peak, panel.unit, locale)}`, `  \`${panel.expr}\``);
  }
  if (drawn.length) out.push("");
  out.push(`## ${words.logs}`, "");
  const bad = seen.lines.filter((line) => line.level === "error" || line.level === "warn").slice(0, 12);
  if (seen.logQuery) out.push(`\`${seen.logQuery}\``, "");
  if (bad.length === 0) out.push(words.nothing, "");
  else out.push("```", ...bad.map((line) => `${new Date(logMillis(line.at)).toISOString()} ${line.line.slice(0, 400)}`), "```", "");
  out.push(`## ${words.traces}`, "");
  const shown = [...seen.traces].sort((a, b) => Number(b.error) - Number(a.error) || b.durationMs - a.durationMs).slice(0, 8);
  if (shown.length === 0) out.push(words.nothing, "");
  else out.push(...shown.map((trace) => `- \`${trace.id}\` — ${trace.root || trace.service} · ${formatDuration(trace.durationMs, locale)}${trace.error ? ` · ${words.failed}` : ""}`), "");
  out.push(`## ${words.happened}`, "", "", `## ${words.done}`, "", "", `## ${words.next}`, "");
  return out.join("\n");
}
