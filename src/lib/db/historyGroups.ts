import type { DbQueryHistoryEntry } from "../../types/database";

/** One line of the history: an entry, and how many times in a row it ran. */
export interface HistoryLine {
  entry: DbQueryHistoryEntry;
  /** Every id this line stands for, so deleting it deletes them all. */
  ids: string[];
}

export interface HistoryDay {
  /** Local `YYYY-MM-DD`; empty when the entry carries no readable date. */
  key: string;
  /** The day itself, for the caller to write in the user's language. */
  date: Date | null;
  lines: HistoryLine[];
}

export type HistoryFilter = "all" | "errors";

/** The stored timestamp as a date. SQLite's `YYYY-MM-DD HH:MM:SS` is UTC and says so nowhere. */
export function historyDate(ranAt: string): Date | null {
  const text = ranAt.trim();
  if (!text) return null;
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(text) ? `${text.replace(" ", "T")}Z` : text;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dayKey(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function groupHistory(
  history: readonly DbQueryHistoryEntry[],
  { query = "", filter = "all", connectionId = "" }: { query?: string; filter?: HistoryFilter; connectionId?: string } = {},
): HistoryDay[] {
  const needle = query.trim().toLowerCase();
  const days: HistoryDay[] = [];
  for (const entry of history) {
    if (filter === "errors" && !entry.error) continue;
    if (connectionId && entry.connection_id !== connectionId) continue;
    if (needle && !entry.statement.toLowerCase().includes(needle) && !entry.connection_name.toLowerCase().includes(needle)) continue;
    const date = historyDate(entry.ran_at);
    const key = date ? dayKey(date) : "";
    let day = days[days.length - 1];
    if (!day || day.key !== key) days.push((day = { key, date, lines: [] }));
    const last = day.lines[day.lines.length - 1];
    if (
      last &&
      last.entry.connection_id === entry.connection_id &&
      last.entry.database_name === entry.database_name &&
      last.entry.statement.trim() === entry.statement.trim() &&
      // A failure and a success are not the same line: the one that failed has to stay visible.
      Boolean(last.entry.error) === Boolean(entry.error)
    ) {
      last.ids.push(entry.id);
    } else day.lines.push({ entry, ids: [entry.id] });
  }
  return days;
}
