import { invoke } from "./invoke";
import type { DbColumn } from "../../types/database";

/**
 * IPC for data files in the database app — Parquet, CSV/TSV and JSON/NDJSON opened as tables and
 * asked in SQL through DuckDB (`src-tauri/src/datasource/datafiles`).
 *
 * There is no connection behind these: every call names the files it is about (`sources`), and the
 * backend starts DuckDB for that one call. A run that takes long is given a `runId` so
 * `dataFilesCancel` can stop it.
 */

export type DataFileFormat = "parquet" | "csv" | "json";

/** One opened file — or a folder read as one table — and the name the SQL calls it. */
export interface DataFileSource {
  table: string;
  path: string;
  format: DataFileFormat;
}

export interface DataEngineDownload {
  version: string;
  file: string;
  url: string;
  size: number;
}

export interface DataEngineStatus {
  available: boolean;
  path: string | null;
  version: string | null;
  /** `path`: the user's own `duckdb`; `downloaded`: the copy this app fetched. */
  origin: "path" | "downloaded" | null;
  /** The version of a `duckdb` on PATH that is too old to be used. */
  outdated: string | null;
  minimum: string;
  /** `null` on a system DuckDB publishes no build for. */
  download: DataEngineDownload | null;
  downloaded: boolean;
}

export interface DataEngineProgress {
  phase: "downloading" | "extracting" | "done" | "failed" | "cancelled";
  done: number;
  total: number;
  error?: string;
}

/** The event `dataFilesInstall` reports progress on. */
export const DATA_ENGINE_EVENT = "datafiles:install";

export interface DataFileInfo {
  path: string;
  folder: boolean;
  format: DataFileFormat;
  files: number;
  bytes: number;
  table: string;
}

export interface DataFileFound {
  path: string;
  relative: string;
  format: DataFileFormat;
  bytes: number;
}

export interface DataTableSchema {
  table: string;
  columns: DbColumn[];
  rowCount: number | null;
  /** One per column; `null` for a column the count did not reach. */
  nulls: (number | null)[] | null;
}

export interface DataQueryResult {
  columns: DbColumn[];
  /** `null` is NULL; `""` is an empty string. */
  rows: (string | null)[][];
  truncated: boolean;
  durationMs: number;
}

export type DataColumnKind = "number" | "temporal" | "boolean" | "text" | "other";

export interface DataColumnProfile {
  name: string;
  typeName: string;
  kind: DataColumnKind;
  count: number;
  nulls: number;
  nullPercent: number;
  distinct: number | null;
  distinctExact: boolean;
  min: string | null;
  max: string | null;
  mean: string | null;
  std: string | null;
  q25: string | null;
  q50: string | null;
  q75: string | null;
  top: { value: string; count: number }[];
  /** Equal-width bins from `lo` to `hi`; seconds since 1970 for a temporal column. */
  histogram: { lo: number; hi: number; bins: number[] } | null;
}

export interface DataProfile {
  totalRows: number;
  measuredRows: number;
  sampled: boolean;
  totalColumns: number;
  columns: DataColumnProfile[];
  durationMs: number;
}

export type DataExportFormat = "csv" | "parquet" | "json";

export interface DataExported {
  path: string;
  bytes: number;
  durationMs: number;
}

export const dataFilesStatus = () => invoke<DataEngineStatus>("datafiles_status");

export const dataFilesInstall = () => invoke<DataEngineStatus>("datafiles_install");

export const dataFilesInstallCancel = () => invoke<void>("datafiles_install_cancel");

export const dataFilesUninstall = () => invoke<DataEngineStatus>("datafiles_uninstall");

export const dataFilesInspect = (path: string, taken: string[]) =>
  invoke<DataFileInfo>("datafiles_inspect", { path, taken });

export const dataFilesFind = (root: string) => invoke<DataFileFound[]>("datafiles_find", { root });

export const dataFilesDescribe = (runId: string, sources: DataFileSource[], table: string, counts: boolean) =>
  invoke<DataTableSchema>("datafiles_describe", { runId, sources, table, counts });

/** One statement that reads, held to `sources`. */
export const dataFilesQuery = (runId: string, sources: DataFileSource[], sql: string, maxRows: number) =>
  invoke<DataQueryResult>("datafiles_query", { runId, sources, sql, maxRows });

/** A script that may change things — only for a session the user switched to allow it. */
export const dataFilesExecute = (runId: string, sources: DataFileSource[], sql: string, maxRows: number) =>
  invoke<DataQueryResult>("datafiles_execute", { runId, sources, sql, maxRows });

export const dataFilesProfile = (
  runId: string,
  sources: DataFileSource[],
  target: { table: string } | { sql: string },
  full: boolean,
) => invoke<DataProfile>("datafiles_profile", { runId, sources, ...target, full });

export const dataFilesCancel = (runId: string) => invoke<void>("datafiles_cancel", { runId });

/** Resolves to `null` when the save dialog was dismissed. */
export const dataFilesExport = (
  runId: string,
  sources: DataFileSource[],
  sql: string,
  format: DataExportFormat,
  defaultName: string,
) => invoke<DataExported | null>("datafiles_export", { runId, sources, sql, format, defaultName });
