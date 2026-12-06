import type { DataFileFormat, DataFileInfo } from "../tauri/dataFilesCommands";

/**
 * What the data-files area remembers per workspace: the files that are open as tables, the ones
 * that were (so reopening last week's export is one click), and the console's text.
 *
 * Paths and names only. Nothing a file holds is kept — a schema, a preview and a profile are read
 * again from the file, which may have changed since.
 */

/** A file or folder that is open as a table. */
export interface OpenDataFile {
  id: string;
  table: string;
  path: string;
  format: DataFileFormat;
  folder: boolean;
}

/** One that was opened before and is not open now. */
export interface RecentDataFile {
  path: string;
  format: DataFileFormat;
  folder: boolean;
}

export interface SavedDataFiles {
  open: OpenDataFile[];
  recent: RecentDataFile[];
  sql: string;
}

export const MAX_RECENT = 12;

const FORMATS: readonly DataFileFormat[] = ["parquet", "csv", "json"];

const isFormat = (value: unknown): value is DataFileFormat => FORMATS.includes(value as DataFileFormat);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** The stored JSON as a session, dropping whatever is not the shape it should be: a setting can
 *  be from an older version, or half-written. */
export function parseSaved(raw: string | null): SavedDataFiles {
  const empty: SavedDataFiles = { open: [], recent: [], sql: "" };
  if (!raw) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!isRecord(parsed)) return empty;
  const open: OpenDataFile[] = [];
  for (const entry of Array.isArray(parsed.open) ? parsed.open : []) {
    if (!isRecord(entry)) continue;
    const { id, table, path, format, folder } = entry;
    if (typeof id !== "string" || typeof table !== "string" || typeof path !== "string" || !isFormat(format)) continue;
    if (!table || !path || open.some((other) => other.id === id || other.path === path)) continue;
    open.push({ id, table, path, format, folder: folder === true });
  }
  const recent: RecentDataFile[] = [];
  for (const entry of Array.isArray(parsed.recent) ? parsed.recent : []) {
    if (!isRecord(entry)) continue;
    const { path, format, folder } = entry;
    if (typeof path !== "string" || !path || !isFormat(format)) continue;
    if (recent.some((other) => other.path === path) || open.some((other) => other.path === path)) continue;
    recent.push({ path, format, folder: folder === true });
  }
  return { open, recent: recent.slice(0, MAX_RECENT), sql: typeof parsed.sql === "string" ? parsed.sql : "" };
}

/** The recents after `closed` stopped being open: it goes first, and the list keeps its length. */
export function withRecent(recent: RecentDataFile[], closed: RecentDataFile): RecentDataFile[] {
  return [closed, ...recent.filter((entry) => entry.path !== closed.path)].slice(0, MAX_RECENT);
}

/** The recents once `path` is open again. */
export function withoutRecent(recent: RecentDataFile[], path: string): RecentDataFile[] {
  return recent.filter((entry) => entry.path !== path);
}

/** The last part of a path, on either kind of separator — what a file is called in a list. */
export function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/** The folder a path is in, shortened to its last two parts — enough to tell two `orders.csv` apart. */
export function parentHint(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  return parts.slice(-3, -1).join("/");
}

/** `SELECT` to start a console from, naming the table that was just opened. */
export function starterQuery(table: string): string {
  return `SELECT *\nFROM ${quoteIfNeeded(table)}\nLIMIT 100;`;
}

/** A table name as SQL takes it: bare when it can be, quoted otherwise. */
export function quoteIfNeeded(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/** Why a table cannot be called `name`, as a translation key — or `null` when it can. */
export function tableNameProblem(name: string, others: string[]): "datafiles.name.empty" | "datafiles.name.taken" | "datafiles.name.reserved" | null {
  const trimmed = name.trim();
  if (!trimmed) return "datafiles.name.empty";
  if (trimmed.toLowerCase().startsWith("cf_")) return "datafiles.name.reserved";
  if (others.some((other) => other.toLowerCase() === trimmed.toLowerCase())) return "datafiles.name.taken";
  return null;
}

/** A default file name for an export: the table the statement reads when it is one of the open
 *  ones, else `result`. */
export function exportName(sql: string, tables: string[], extension: string): string {
  const lower = sql.toLowerCase();
  const named = tables.find((table) => new RegExp(`\\b${table.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(lower));
  return `${named ?? "result"}.${extension}`;
}

/** What an inspected path becomes when it is opened. */
export function opened(info: DataFileInfo, id: string): OpenDataFile {
  return { id, table: info.table, path: info.path, format: info.format, folder: info.folder };
}
