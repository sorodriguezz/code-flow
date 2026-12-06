import type { DataColumnProfile } from "../tauri/dataFilesCommands";

/**
 * How a profile's figures are written and drawn. The numbers themselves come from DuckDB
 * (`datasource/datafiles/profile.rs`); nothing here measures, it only words.
 */

/** A statistic as DuckDB printed it, without the tail of a float nobody reads:
 *  `257.88762500000007` is `257.8876`. Anything that is not a long decimal is left as it came —
 *  a date, a 20-digit integer, a word. */
export function shortStat(value: string | null): string | null {
  if (value === null) return null;
  if (!/^-?\d+\.\d{5,}(?:e[+-]?\d+)?$/i.test(value)) return value;
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  const digits = Math.abs(number) >= 1 ? 4 : 6;
  return String(Number(number.toFixed(digits)));
}

/** `12.5` for 12.5 %, `<0.1` for the few that would round to nothing, `0` only for none. */
export function percentText(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return "0";
  const percent = (part * 100) / whole;
  if (percent < 0.1) return "<0.1";
  if (percent > 99.9 && part < whole) return ">99.9";
  return String(Number(percent.toFixed(1)));
}

/** Each bin as a share of the tallest, 0–1 — a bar's height. A bin with anything in it is never
 *  drawn as nothing. */
export function barHeights(bins: number[]): number[] {
  const tallest = Math.max(0, ...bins);
  if (tallest === 0) return bins.map(() => 0);
  return bins.map((count) => (count === 0 ? 0 : Math.max(count / tallest, 0.04)));
}

const DAY = 86_400;

/** Seconds since 1970 as a date — with the time of day when the whole range is short enough for
 *  it to matter. */
function temporalText(seconds: number, span: number): string {
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return String(seconds);
  const iso = date.toISOString();
  return span >= 2 * DAY ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function numberText(value: number, span: number): string {
  // Enough decimals to tell two neighbouring edges apart, and no more.
  const step = span / 12;
  const decimals = step >= 1 || step === 0 ? 0 : Math.min(6, Math.ceil(-Math.log10(step)) + 1);
  return String(Number(value.toFixed(decimals)));
}

/** The values a bin covers, as its two edges. */
export function binRange(histogram: NonNullable<DataColumnProfile["histogram"]>, index: number, temporal: boolean): [string, string] {
  const { lo, hi, bins } = histogram;
  const span = hi - lo;
  const width = bins.length > 0 ? span / bins.length : 0;
  const from = lo + width * index;
  const to = index === bins.length - 1 ? hi : lo + width * (index + 1);
  return temporal ? [temporalText(from, span), temporalText(to, span)] : [numberText(from, span), numberText(to, span)];
}

/** Whether a column holds one value per row — an identifier — which is why its "most frequent
 *  values" are all ones and not worth a list. */
export function isUnique(column: DataColumnProfile): boolean {
  return column.count > 1 && column.distinct !== null && column.distinctExact && column.distinct === column.count;
}

/** Whether a column says nothing: every value NULL, or the same value in every row. */
export function isConstant(column: DataColumnProfile): boolean {
  return column.count === 0 || column.distinct === 1;
}
