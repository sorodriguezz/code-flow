import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { getSetting, setSetting } from "../lib/tauri/commands";
import {
  DATA_ENGINE_EVENT,
  dataFilesCancel,
  dataFilesDescribe,
  dataFilesExecute,
  dataFilesExport,
  dataFilesInspect,
  dataFilesInstall,
  dataFilesInstallCancel,
  dataFilesProfile,
  dataFilesQuery,
  dataFilesStatus,
  dataFilesUninstall,
  type DataEngineProgress,
  type DataEngineStatus,
  type DataExportFormat,
  type DataExported,
  type DataFileSource,
  type DataProfile,
  type DataQueryResult,
  type DataTableSchema,
} from "../lib/tauri/dataFilesCommands";
import {
  exportName,
  opened,
  parseSaved,
  starterQuery,
  tableNameProblem,
  withRecent,
  withoutRecent,
  type OpenDataFile,
  type RecentDataFile,
  type SavedDataFiles,
} from "../lib/datafiles/session";
import { wasCancelled } from "../lib/datafiles/errors";
import { useWorkspaceStore } from "./workspaceStore";

/**
 * «Archivos de datos» in the database app: Parquet, CSV and JSON files open as tables.
 *
 * Its own store rather than more of `dbStore`, because nothing here is a connection: there is no
 * session to open or lose, no credential, no transaction — a file is asked a question and the
 * program that answered is gone (`datasource/datafiles`). What the two share is the screen: the
 * same explorer column, the same grid and chart.
 *
 * Per workspace, like the connections: which files are open, which were, and the console's text
 * (`lib/datafiles/session`). What a file *holds* is never kept — it is read again when looked at.
 */

export type DataFilesView = "preview" | "schema" | "profile";

/** What the main area shows: one of the open tables, or the console over all of them. */
export type DataFilesFocus = { kind: "table"; id: string } | { kind: "console" };

/** One question in flight or answered. `runId` is there while it can still be stopped. */
export interface DataRun<T> {
  loading: boolean;
  runId: string | null;
  data: T | null;
  /** The backend's error as it came — `readDataFileError` words it. */
  error: string | null;
}

const idle = <T,>(): DataRun<T> => ({ loading: false, runId: null, data: null, error: null });

export const PREVIEW_ROWS = 500;
export const ROW_LIMITS = [100, 500, 1000, 5000, 20000];

interface DataFilesState {
  workspaceId: string | null;
  loaded: boolean;

  /** `null` until it has been asked — the area shows nothing about DuckDB before that. */
  engine: DataEngineStatus | null;
  installing: boolean;
  progress: DataEngineProgress | null;
  installError: string | null;

  open: OpenDataFile[];
  recent: RecentDataFile[];
  focus: DataFilesFocus | null;
  view: DataFilesView;
  /** A path being read before it becomes a table, and what went wrong with the last one. */
  opening: boolean;
  openError: string | null;

  previews: Record<string, DataRun<DataQueryResult>>;
  schemas: Record<string, DataRun<DataTableSchema>>;
  /** Whether a schema's rows and NULLs are still being counted. */
  counting: Record<string, boolean>;
  /** By table id, or `console` for the last result's. */
  profiles: Record<string, DataRun<DataProfile>>;

  sql: string;
  /** The statement the result on screen came from — what «Perfilar» and «Exportar» act on. */
  ranSql: string | null;
  /** Whether that statement ran as a read. A script run with changes allowed is neither profiled
   *  nor exported: both run it again, and it may not be something to run twice. */
  ranReadOnly: boolean;
  result: DataRun<DataQueryResult>;
  maxRows: number;
  /** The user's switch: this session may run anything, not only reads. Never remembered. */
  allowChanges: boolean;
  exporting: boolean;
  exported: DataExported | null;
  exportError: string | null;

  init: (workspaceId: string) => Promise<void>;
  refreshEngine: () => Promise<void>;
  install: () => Promise<void>;
  cancelInstall: () => void;
  uninstall: () => Promise<void>;

  openPath: (path: string) => Promise<void>;
  close: (id: string) => void;
  rename: (id: string, table: string) => boolean;
  forgetRecent: (path: string) => void;
  focusTable: (id: string) => void;
  focusConsole: (sql?: string) => void;
  setView: (view: DataFilesView) => void;

  loadPreview: (id: string, force?: boolean) => Promise<void>;
  loadSchema: (id: string, force?: boolean) => Promise<void>;
  runProfile: (key: string, full?: boolean) => Promise<void>;
  stop: (runId: string | null) => void;

  setSql: (sql: string) => void;
  setMaxRows: (rows: number) => void;
  setAllowChanges: (allow: boolean) => void;
  run: (statement: string) => Promise<void>;
  exportResult: (format: DataExportFormat) => Promise<void>;
  dismissExported: () => void;
}

const settingKey = (workspaceId: string) => `data_files:${workspaceId}`;

const sourcesOf = (open: OpenDataFile[]): DataFileSource[] =>
  open.map(({ table, path, format }) => ({ table, path, format }));

const newId = () => crypto.randomUUID();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

/** Writes the session down a moment after it last changed: the console's text changes on every key. */
function persistSoon() {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const { workspaceId, loaded, open, recent, sql } = useDataFilesStore.getState();
    if (!workspaceId || !loaded) return;
    const saved: SavedDataFiles = { open, recent, sql };
    void setSetting(settingKey(workspaceId), JSON.stringify(saved)).catch(() => {});
  }, 400);
}

export const useDataFilesStore = create<DataFilesState>((set, get) => {
  /** Runs one question and files its answer under `key`, unless the table it was about is gone or
   *  a newer question took its place. */
  async function ask<T>(
    read: () => DataRun<T> | undefined,
    write: (run: DataRun<T>) => void,
    start: (runId: string) => Promise<T>,
  ): Promise<void> {
    const runId = newId();
    write({ loading: true, runId, data: read()?.data ?? null, error: null });
    try {
      const data = await start(runId);
      if (read()?.runId === runId) write({ loading: false, runId: null, data, error: null });
    } catch (error) {
      if (read()?.runId !== runId) return;
      // Stopped by the user: what was there before stays, and nothing is reported.
      const stopped = wasCancelled(error);
      write({ loading: false, runId: null, data: stopped ? read()?.data ?? null : null, error: stopped ? null : String(error) });
    }
  }

  return {
    workspaceId: null,
    loaded: false,
    engine: null,
    installing: false,
    progress: null,
    installError: null,
    open: [],
    recent: [],
    focus: null,
    view: "preview",
    opening: false,
    openError: null,
    previews: {},
    schemas: {},
    counting: {},
    profiles: {},
    sql: "",
    ranSql: null,
    ranReadOnly: true,
    result: idle(),
    maxRows: 1000,
    allowChanges: false,
    exporting: false,
    exported: null,
    exportError: null,

    init: async (workspaceId) => {
      if (get().workspaceId === workspaceId) return;
      // Whatever was running belonged to the other workspace's files.
      const before = get();
      for (const run of [...Object.values(before.previews), ...Object.values(before.schemas), ...Object.values(before.profiles), before.result]) {
        if (run.runId) void dataFilesCancel(run.runId).catch(() => {});
      }
      set({
        workspaceId,
        loaded: false,
        open: [],
        recent: [],
        focus: null,
        view: "preview",
        openError: null,
        previews: {},
        schemas: {},
        counting: {},
        profiles: {},
        sql: "",
        ranSql: null,
        ranReadOnly: true,
        result: idle(),
        allowChanges: false,
        exported: null,
        exportError: null,
      });
      const saved = parseSaved(await getSetting(settingKey(workspaceId)).catch(() => null));
      if (get().workspaceId !== workspaceId) return;
      set({
        loaded: true,
        open: saved.open,
        recent: saved.recent,
        sql: saved.sql,
        focus: saved.open.length > 0 ? { kind: "table", id: saved.open[0].id } : null,
      });
    },

    refreshEngine: async () => {
      try {
        set({ engine: await dataFilesStatus() });
      } catch (error) {
        set({ installError: String(error) });
      }
    },

    install: async () => {
      if (get().installing) return;
      set({ installing: true, installError: null, progress: null });
      try {
        set({ engine: await dataFilesInstall(), installing: false, progress: null });
      } catch (error) {
        const cancelled = String(error) === "cancelled";
        set({ installing: false, progress: null, installError: cancelled ? null : String(error) });
      }
    },

    cancelInstall: () => {
      void dataFilesInstallCancel().catch(() => {});
    },

    uninstall: async () => {
      try {
        set({ engine: await dataFilesUninstall() });
      } catch (error) {
        set({ installError: String(error) });
      }
    },

    openPath: async (path) => {
      const already = get().open.find((entry) => entry.path === path);
      if (already) {
        get().focusTable(already.id);
        return;
      }
      set({ opening: true, openError: null });
      try {
        const info = await dataFilesInspect(path, get().open.map((entry) => entry.table));
        const entry = opened(info, newId());
        // Asked twice while the first was being read (a double click): one table, not two.
        const raced = get().open.find((other) => other.path === entry.path);
        if (raced) {
          set({ opening: false });
          get().focusTable(raced.id);
          return;
        }
        set((s) => ({
          opening: false,
          open: [...s.open, entry],
          recent: withoutRecent(s.recent, entry.path),
          // The first file ever opened leaves a statement to run in the console, so the SQL side
          // does not open on an empty page.
          sql: s.sql.trim() ? s.sql : starterQuery(entry.table),
        }));
        persistSoon();
        get().focusTable(entry.id);
      } catch (error) {
        set({ opening: false, openError: String(error) });
      }
    },

    close: (id) => {
      const state = get();
      const entry = state.open.find((other) => other.id === id);
      if (!entry) return;
      for (const run of [state.previews[id], state.schemas[id], state.profiles[id]]) {
        if (run?.runId) void dataFilesCancel(run.runId).catch(() => {});
      }
      const open = state.open.filter((other) => other.id !== id);
      const drop = <T,>(record: Record<string, T>) => {
        const { [id]: _gone, ...rest } = record;
        return rest;
      };
      const focused = state.focus?.kind === "table" && state.focus.id === id;
      set({
        open,
        recent: withRecent(state.recent, { path: entry.path, format: entry.format, folder: entry.folder }),
        previews: drop(state.previews),
        schemas: drop(state.schemas),
        counting: drop(state.counting),
        profiles: drop(state.profiles),
        focus: focused ? (open.length > 0 ? { kind: "table", id: open[0].id } : null) : state.focus,
      });
      persistSoon();
    },

    rename: (id, table) => {
      const state = get();
      const name = table.trim();
      const others = state.open.filter((entry) => entry.id !== id).map((entry) => entry.table);
      if (tableNameProblem(name, others) !== null) return false;
      set({ open: state.open.map((entry) => (entry.id === id ? { ...entry, table: name } : entry)) });
      persistSoon();
      return true;
    },

    forgetRecent: (path) => {
      set((s) => ({ recent: withoutRecent(s.recent, path) }));
      persistSoon();
    },

    focusTable: (id) => {
      if (!get().open.some((entry) => entry.id === id)) return;
      set({ focus: { kind: "table", id } });
    },

    focusConsole: (sql) => {
      set((s) => ({ focus: { kind: "console" }, sql: sql ?? s.sql }));
      if (sql !== undefined) persistSoon();
    },

    setView: (view) => set({ view }),

    loadPreview: async (id, force = false) => {
      const entry = get().open.find((other) => other.id === id);
      const current = get().previews[id];
      if (!entry || current?.loading || (!force && (current?.data || current?.error))) return;
      await ask(
        () => get().previews[id],
        (run) => set((s) => (s.open.some((other) => other.id === id) ? { previews: { ...s.previews, [id]: run } } : s)),
        // Only this file, not the session: a preview must not fail because another file is gone.
        (runId) => dataFilesQuery(runId, sourcesOf([entry]), `SELECT * FROM "${entry.table.replace(/"/g, '""')}"`, PREVIEW_ROWS),
      );
    },

    loadSchema: async (id, force = false) => {
      const entry = get().open.find((other) => other.id === id);
      const current = get().schemas[id];
      if (!entry || current?.loading || (!force && (current?.data || current?.error))) return;
      const write = (run: DataRun<DataTableSchema>) =>
        set((s) => (s.open.some((other) => other.id === id) ? { schemas: { ...s.schemas, [id]: run } } : s));
      // The columns first, which is instant; then the counts, which read the whole file.
      await ask(() => get().schemas[id], write, (runId) => dataFilesDescribe(runId, sourcesOf([entry]), entry.table, false));
      if (!get().schemas[id]?.data) return;
      set((s) => ({ counting: { ...s.counting, [id]: true } }));
      const runId = newId();
      set((s) => ({ schemas: { ...s.schemas, [id]: { ...s.schemas[id], runId } } }));
      try {
        const counted = await dataFilesDescribe(runId, sourcesOf([entry]), entry.table, true);
        if (get().schemas[id]?.runId === runId) write({ loading: false, runId: null, data: counted, error: null });
      } catch {
        // The columns are still right; the counts are simply not there.
        if (get().schemas[id]?.runId === runId) set((s) => ({ schemas: { ...s.schemas, [id]: { ...s.schemas[id], runId: null } } }));
      } finally {
        set((s) => ({ counting: { ...s.counting, [id]: false } }));
      }
    },

    runProfile: async (key, full = false) => {
      const state = get();
      if (state.profiles[key]?.loading) return;
      const write = (run: DataRun<DataProfile>) => set((s) => ({ profiles: { ...s.profiles, [key]: run } }));
      if (key === "console") {
        const statement = state.ranSql;
        if (!statement || !state.ranReadOnly) return;
        await ask(() => get().profiles[key], write, (runId) => dataFilesProfile(runId, sourcesOf(state.open), { sql: statement }, full));
        return;
      }
      const entry = state.open.find((other) => other.id === key);
      if (!entry) return;
      await ask(() => get().profiles[key], write, (runId) => dataFilesProfile(runId, sourcesOf([entry]), { table: entry.table }, full));
    },

    stop: (runId) => {
      if (runId) void dataFilesCancel(runId).catch(() => {});
    },

    setSql: (sql) => {
      set({ sql });
      persistSoon();
    },

    setMaxRows: (maxRows) => set({ maxRows }),

    setAllowChanges: (allowChanges) => set({ allowChanges }),

    run: async (statement) => {
      const state = get();
      if (state.result.loading || !statement.trim()) return;
      const sources = sourcesOf(state.open);
      const start = state.allowChanges ? dataFilesExecute : dataFilesQuery;
      // A new result: the last one's profile is about rows that are no longer on screen.
      set((s) => {
        const { console: _stale, ...profiles } = s.profiles;
        return { profiles, ranSql: statement, ranReadOnly: !state.allowChanges, exported: null, exportError: null };
      });
      await ask(
        () => get().result,
        (run) => set({ result: run }),
        (runId) => start(runId, sources, statement, state.maxRows),
      );
    },

    exportResult: async (format) => {
      const state = get();
      if (!state.ranSql || !state.ranReadOnly || state.exporting) return;
      set({ exporting: true, exported: null, exportError: null });
      try {
        const name = exportName(state.ranSql, state.open.map((entry) => entry.table), format);
        const exported = await dataFilesExport(newId(), sourcesOf(state.open), state.ranSql, format, name);
        set({ exporting: false, exported });
      } catch (error) {
        set({ exporting: false, exportError: wasCancelled(error) ? null : String(error) });
      }
    },

    dismissExported: () => set({ exported: null, exportError: null }),
  };
});

/** Loaded when the area is first looked at, never at startup: a workspace that does not open a
 *  data file pays nothing for the feature — not a read, not a look for DuckDB. */
export function ensureDataFilesLoaded(): void {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
  if (workspaceId === null) return;
  void useDataFilesStore.getState().init(workspaceId);
  if (useDataFilesStore.getState().engine === null) void useDataFilesStore.getState().refreshEngine();
}

// Follows the workspace once it has been loaded for one; before that there is nothing to follow.
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId === previous.activeWorkspaceId || state.activeWorkspaceId === null) return;
  if (useDataFilesStore.getState().workspaceId === null) return;
  void useDataFilesStore.getState().init(state.activeWorkspaceId);
});

let listening = false;

/** Subscribes to the download's progress, once. Called by the panel that shows it. */
export function listenToDataEngine(): void {
  if (listening) return;
  listening = true;
  void listen<DataEngineProgress>(DATA_ENGINE_EVENT, (event) => {
    useDataFilesStore.setState({ progress: event.payload });
  }).catch(() => {
    listening = false;
  });
}
