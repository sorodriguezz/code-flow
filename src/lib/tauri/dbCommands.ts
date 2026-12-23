import { invoke } from "./invoke";
import type {
  DbAiAnswer,
  DbAiHistoryTurn,
  DbColumn,
  DbRunOutcome,
  DbConnectionConfig,
  DbConnectionRow,
  DbConsole,
  DbDriverSettings,
  DbDriverStatus,
  DbDriversOverview,
  DbEditResult,
  DbForeignKey,
  DbExecContext,
  DbExecuteResult,
  DbGroupRow,
  DbKind,
  DbLane,
  DbTransactionState,
  DbNode,
  DbNodeRef,
  DbQueryHistoryEntry,
  DbQueryOptions,
  DbRowEdit,
  DbObjectInfo,
  DbSchemaDiagram,
  DbSchemaGroup,
  DbServerInfo,
  DbStatementResult,
  DbTableDataRequest,
  DbWorkspaceTree,
} from "../../types/database";

/**
 * IPC surface for the database workspace.
 *
 * Kept out of `commands.ts` for the same reason `apiCommands.ts` is: nothing here touches git or
 * takes a repo path. What it does take is a `workspaceId` on the calls that read or create a
 * connection or a history entry — those belong to a workspace. Anything addressed by its own id
 * doesn't: the row already knows which workspace it is in.
 *
 * **There is no `dbGetPassword`, on purpose.** A stored password lives in the OS keychain and is
 * read only by the Rust side when it connects. The webview can ask *whether* one is saved
 * (`dbHasPassword`) and can replace it (`dbSetPassword`), and that is the whole surface — a getter
 * would be the one call that could leak a database credential into a JS heap or a devtools session.
 */

// ---------- stored connections ----------

export const dbLoadTree = (workspaceId: string) =>
  invoke<DbWorkspaceTree>("db_load_tree", { workspaceId });

export const dbCreateConnection = (
  workspaceId: string,
  name: string,
  groupName: string,
  kind: string,
  spec: string,
  color: string,
) =>
  invoke<DbConnectionRow>("db_create_connection", {
    workspaceId,
    name,
    groupName,
    kind,
    spec,
    color,
  });

/** Saving also drops any open session: a host or SSL change must not keep answering from the old
 * server. */
/** `keepSession` leaves an open session alone — only for edits that change what the explorer lists
 * rather than what it is talking to. Omitted means "close it", which is the answer that can never
 * be wrong. See `db_update_connection`. */
export const dbUpdateConnection = (connection: DbConnectionRow, keepSession = false) =>
  invoke<void>("db_update_connection", { connection, keepSession });

export const dbDeleteConnection = (id: string) => invoke<void>("db_delete_connection", { id });

export const dbDuplicateConnection = (id: string) =>
  invoke<DbConnectionRow>("db_duplicate_connection", { id });

export const dbReorderConnections = (ids: string[]) =>
  invoke<void>("db_reorder_connections", { ids });

// ---------- groups ----------

/** Idempotent: creating a group that already exists returns the existing one. */
export const dbCreateGroup = (workspaceId: string, name: string) =>
  invoke<DbGroupRow>("db_create_group", { workspaceId, name });

/** Writes the order the folders are drawn in; `ids` is the whole list, in the order wanted. */
export const dbReorderGroups = (ids: string[]) => invoke<void>("db_reorder_groups", { ids });

/** Renaming onto an existing group merges the two rather than failing. */
export const dbRenameGroup = (workspaceId: string, from: string, to: string) =>
  invoke<void>("db_rename_group", { workspaceId, from, to });

/** Deletes the folder only. Its connections move to ungrouped — never deleted with it. */
export const dbDeleteGroup = (workspaceId: string, name: string) =>
  invoke<void>("db_delete_group", { workspaceId, name });

/** Files a connection under a group, or under none with an empty name. Leaves any open session
 *  alone: where a connection is filed says nothing about the server it talks to. */
export const dbSetConnectionGroup = (id: string, groupName: string) =>
  invoke<void>("db_set_connection_group", { id, groupName });

// ---------- scope ----------

/** Puts a connection on every workspace's shelf, or takes it back off. Leaves any open session and
 *  its SSH tunnel alone, for the same reason `dbSetConnectionGroup` does. */
export const dbSetConnectionScope = (id: string, global: boolean, workspaces: string[] | null = null) =>
  invoke<void>("db_set_connection_scope", { id, global, workspaces });

/** Moves a connection to another workspace and files it there. */
export const dbMoveConnectionToWorkspace = (id: string, workspaceId: string) =>
  invoke<void>("db_move_connection_to_workspace", { id, workspaceId });

/** Puts a group **and its member connections** on every workspace's shelf, or takes them back off.
 *  The members always travel with it — a group is a name, not a container, so one whose members
 *  stayed behind would render as an empty folder everywhere else. */
export const dbSetGroupScope = (
  workspaceId: string,
  name: string,
  global: boolean,
  workspaces: string[] | null = null,
) => invoke<void>("db_set_group_scope", { workspaceId, name, global, workspaces });

/** Moves a group and its members to another workspace. */
export const dbMoveGroupToWorkspace = (from: string, name: string, to: string) =>
  invoke<void>("db_move_group_to_workspace", { from, name, to });

// ---------- passwords ----------

/** An empty string clears the stored password. */
export const dbSetPassword = (connectionId: string, password: string) =>
  invoke<void>("db_set_password", { connectionId, password });

export const dbHasPassword = (connectionId: string) =>
  invoke<boolean>("db_has_password", { connectionId });

/**
 * Copies a share link for the connection *with* its keychain password straight to the clipboard —
 * the backend adds the password to `payload` (the settings, without it) and returns nothing, so the
 * password still never enters this heap. See `lib/db/connectionShare`.
 */
export const dbCopyShareLinkWithPassword = (connectionId: string, payload: unknown) =>
  invoke<void>("db_copy_share_link_with_password", { connectionId, payload });

/** A `codeflow://connection` link opened from outside, once; `null` when none is waiting. */
export const dbTakeSharedCredentialLink = () => invoke<string | null>("db_take_shared_credential_link");

// ---------- consoles ----------

export const dbCreateConsole = (
  connectionId: string,
  name: string,
  body: string,
  databaseName: string,
  schemaName: string,
) => invoke<DbConsole>("db_create_console", { connectionId, name, body, databaseName, schemaName });

export const dbUpdateConsole = (console: DbConsole) => invoke<void>("db_update_console", { console });

export const dbDeleteConsole = (id: string) => invoke<void>("db_delete_console", { id });

// ---------- history ----------

export const dbListHistory = (workspaceId: string, limit: number) =>
  invoke<DbQueryHistoryEntry[]>("db_list_history", { workspaceId, limit });

export const dbAddHistory = (entry: DbQueryHistoryEntry) =>
  invoke<DbQueryHistoryEntry>("db_add_history", { entry });

export const dbDeleteHistory = (id: string) => invoke<void>("db_delete_history", { id });

export const dbClearHistory = (workspaceId: string) =>
  invoke<void>("db_clear_history", { workspaceId });

// ---------- live connections ----------

/**
 * Opens a session and reports what answered.
 *
 * Pass `config` to test a form the user hasn't saved: there is no row to read and possibly no
 * keychain entry yet, so the typed values come down with the call and nothing is persisted or
 * cached. Without it, the saved connection is opened and kept for later queries.
 */
export const dbConnect = (
  connectionId: string,
  config?: DbConnectionConfig,
  database?: string,
) => invoke<DbServerInfo>("db_connect", { connectionId, config: config ?? null, database: database ?? null });

export const dbDisconnect = (connectionId: string) =>
  invoke<void>("db_disconnect", { connectionId });

/** Which connections currently hold an open session. */
export const dbConnected = () => invoke<string[]>("db_connected");

export const dbChildren = (connectionId: string, node: DbNodeRef) =>
  invoke<DbNode[]>("db_children", { connectionId, node });

/**
 * Every schema the connection can reach, grouped by database.
 *
 * Unlike `dbChildren` this ignores the connection's own schema filter — it feeds the control that
 * *sets* that filter, which would otherwise only ever be able to show you what you had already
 * chosen. Reads the saved settings, so a connection edited but not applied is listed as it was last
 * saved.
 */
export const dbSchemaCatalog = (connectionId: string) =>
  invoke<DbSchemaGroup[]>("db_schema_catalog", { connectionId });

/** `runId` is what `dbCancel` stops; generate a fresh one per run. `lane` is `"console"` for what a
 * console sends — its own session, where a transaction can stay open — and the app's own otherwise. */
export const dbExecute = (
  connectionId: string,
  sql: string,
  ctx: DbExecContext,
  runId: string,
  lane: DbLane = "work",
) => invoke<DbExecuteResult>("db_execute", { connectionId, sql, ctx, runId, lane });

export const dbExplain = (
  connectionId: string,
  sql: string,
  ctx: DbExecContext,
  runId: string,
  lane: DbLane = "work",
  // Measured plan (Postgres, MySQL 8.0.18+); refused by the backend for anything but a read.
  analyze = false,
) => invoke<string>("db_explain", { connectionId, sql, ctx, runId, lane, analyze });

/** Whether a console's session is inside a transaction right now. */
export const dbTransactionState = (connectionId: string, database: string | null) =>
  invoke<DbTransactionState>("db_transaction_state", { connectionId, database });

export const dbTableData = (connectionId: string, request: DbTableDataRequest, runId: string) =>
  invoke<DbStatementResult>("db_table_data", { connectionId, request, runId });

/** The expensive half of paging — a full scan on a large table — so it is asked for separately and
 * the rows can show before the total arrives. */
export const dbRowCount = (
  connectionId: string,
  node: DbNodeRef,
  filter: string,
  /** The same options the page was read with, so the total counts what the pages will show —
   * `null` on the engines that have none. */
  options: DbQueryOptions | null,
  runId: string,
) => invoke<number>("db_row_count", { connectionId, node, filter, options, runId });

/** The exact statements `dbApplyEdits` would run for these edits. Runs none of them. */
export const dbPreviewEdits = (connectionId: string, node: DbNodeRef, edits: DbRowEdit[]) =>
  invoke<string[]>("db_preview_edits", { connectionId, node, edits });

export const dbApplyEdits = (connectionId: string, node: DbNodeRef, edits: DbRowEdit[]) =>
  invoke<DbEditResult>("db_apply_edits", { connectionId, node, edits });

export const dbObjectDdl = (connectionId: string, node: DbNodeRef) =>
  invoke<string>("db_object_ddl", { connectionId, node });

export const dbForeignKeys = (connectionId: string, node: DbNodeRef) =>
  invoke<DbForeignKey[]>("db_foreign_keys", { connectionId, node });

/** A whole schema's structure for the diagram — two catalog queries, not two per table. Takes a
 * run id because on a large schema it is the slowest thing the workspace sends, and it has to be
 * cancellable. */
export const dbSchemaDiagram = (connectionId: string, node: DbNodeRef, runId: string) =>
  invoke<DbSchemaDiagram>("db_schema_diagram", { connectionId, node, runId });

/** Every object of one schema with its catalog metadata — the schema overview tab's whole content.
 * Takes a run id for the same reason the diagram does: on a schema with hundreds of tables the size
 * columns are the slow part, and it has to be possible to take it back. */
export const dbSchemaObjects = (connectionId: string, node: DbNodeRef, runId: string) =>
  invoke<DbObjectInfo[]>("db_schema_objects", { connectionId, node, runId });

export const dbCancel = (runId: string) => invoke<void>("db_cancel", { runId });
/** Whether a console statement would write — what a `prod` connection asks about first. */
/** A result as an `.xlsx`, through a save dialog; `null` when it was cancelled. */
export const dbSaveXlsx = (defaultName: string, columns: DbColumn[], rows: (string | null)[][]) =>
  invoke<string | null>("db_save_xlsx", { defaultName, columns, rows });
export const dbStatementWrites = (connectionId: string, sql: string) =>
  invoke<boolean>("db_statement_writes", { connectionId, sql });

/** Where an "export everything" reads from: a table under the grid's filter and sort, or one
 * statement from a console (run again on the console's own session — so it has to be a read). */
export type DbExportSource =
  | { kind: "table"; request: DbTableDataRequest }
  | { kind: "statement"; sql: string; ctx: DbExecContext };

/**
 * Writes every row — not the page on screen — to a file the user picks, straight from the driver.
 * Progress arrives as `db:export-progress` events (`{ run_id, rows }`); `dbCancel(runId)` stops it
 * and removes the partial file. `null` when the save dialog was dismissed.
 */
export const dbExportRows = (
  connectionId: string,
  source: DbExportSource,
  format: "csv" | "json",
  defaultName: string,
  runId: string,
) =>
  invoke<{ path: string; rows: number } | null>("db_export_rows", {
    connectionId,
    source,
    format,
    defaultName,
    runId,
  });

/** A CSV file's first rows, separator and header guess — for the import dialog. */
export interface DbCsvPreview {
  delimiter: string;
  has_header: boolean;
  first: (string | null)[];
  rows: (string | null)[][];
  columns: number;
}

export const dbCsvInspect = (path: string, delimiter: string | null, tableColumns: string[]) =>
  invoke<DbCsvPreview>("db_csv_inspect", { path, delimiter, tableColumns });

export interface DbImportRequest {
  node: DbNodeRef;
  path: string;
  delimiter: string;
  has_header: boolean;
  /** Per CSV column, the table column it goes into; `null` leaves it out. */
  mapping: (string | null)[];
  /** The target columns' types, in `mapping`'s order. */
  types: string[];
  skip_errors: boolean;
}

export interface DbImportOutcome {
  inserted: number;
  failures: { line: number; error: string }[];
  committed: boolean;
  read: number;
  failures_truncated: boolean;
}

/** Imports a CSV file into a table in one transaction. Progress arrives as `db:import-progress`
 * events; `dbCancel(runId)` stops it and rolls everything back. */
export const dbImportCsv = (connectionId: string, request: DbImportRequest, runId: string) =>
  invoke<DbImportOutcome>("db_import_csv", { connectionId, request, runId });

/** A tool a backup or restore needs that this machine lacks: its name, a command that installs it
 * on this OS, and the vendor's download page. */
export interface DbBackupMissingTool {
  tool: string;
  install: string;
  docs: string;
}

export interface DbBackupOutcome {
  path: string;
  bytes: number;
  durationMs: number;
}

/** One output line of a running backup or restore, as the `db:backup-progress` event. */
export interface DbBackupProgress {
  runId: string;
  line: string;
}

/** `null` when every tool the operation needs is installed (SQLite needs none). */
export const dbBackupCheck = (kind: DbKind, mode: "backup" | "restore") =>
  invoke<DbBackupMissingTool | null>("db_backup_check", { kind, mode });

/** Backs a database up to `path` with the engine's own tool. `format` is Postgres' `plain` or
 * `custom`. Output streams as `db:backup-progress`; `dbBackupCancel(runId)` stops it. */
export const dbBackupRun = (
  connectionId: string,
  database: string | null,
  path: string,
  format: "plain" | "custom" | null,
  runId: string,
) => invoke<DbBackupOutcome>("db_backup_run", { connectionId, database, path, format, runId });

/** Restores a backup file into a database. Refused on a read-only connection. */
export const dbRestoreRun = (connectionId: string, database: string | null, path: string, runId: string) =>
  invoke<DbBackupOutcome>("db_restore_run", { connectionId, database, path, runId });

export const dbBackupCancel = (runId: string) => invoke<void>("db_backup_cancel", { runId });

/**
 * Asks the console's AI assistant about the connected database.
 *
 * The schema is *not* sent from here: the backend reads it with the same driver the explorer uses,
 * scoped to the database and schema given. What travels from the webview is only what the webview
 * knows — the question, what is in the editor, and how the last run went — because everything else
 * would be a schema this side had to fetch and keep fresh for no reason.
 *
 * `runId` belongs to the AI run registry (`cancelAiRun`), not `dbCancel` — no statement is executed
 * here, so there is nothing on the database to stop.
 */
export const dbAiAssist = (
  connectionId: string,
  database: string | null,
  schema: string | null,
  question: string,
  editorSql: string,
  lastResults: DbRunOutcome[],
  history: DbAiHistoryTurn[],
  runId: string,
  /** The workspace the console is in, so its default AI account applies. */
  workspaceId?: string | null,
) =>
  invoke<DbAiAnswer>("db_ai_assist", {
    connectionId,
    database,
    schema,
    question,
    editorSql,
    lastResults,
    history,
    runId,
    workspaceId: workspaceId ?? null,
  });

/**
 * Writes the data grid's filter from a description — a WHERE condition, a Mongo filter or a Redis
 * MATCH pattern, whichever the connection speaks. Only the columns' names and types travel; the
 * backend adds the engine and its version. `currentFilter` lets a request refine what is applied.
 */
export const dbAiFilter = (
  connectionId: string,
  node: DbNodeRef,
  columns: { name: string; type_name: string }[],
  currentFilter: string,
  request: string,
  runId: string,
  workspaceId?: string | null,
) =>
  invoke<string>("db_ai_filter", {
    connectionId,
    node,
    columns,
    currentFilter,
    request,
    runId,
    workspaceId: workspaceId ?? null,
  });

// ---------- drivers ----------

/** Every JVM driver's files and whether they are on disk, and the Java runtime's. A `stat` per
 * file — cheap enough to ask again whenever the Drivers list is shown. */
export const dbDriversOverview = () => invoke<DbDriversOverview>("db_drivers_overview");

/** Opens the drivers' folder in the file manager, creating it first: it does not exist until the
 * first download, and a missing path is something the file manager refuses. */
export const dbDriversReveal = () => invoke<void>("db_drivers_reveal");

/** Downloads what a driver still lacks — the runtime first, then its files — reporting on
 * `db:driver-download` (see `onDbDriverDownload`). Answers with the driver's status after. */
export const dbDriverDownload = (driverId: string) =>
  invoke<DbDriverStatus>("db_driver_download", { driverId });

/** Deletes a driver's downloaded files, except those another driver shares. */
export const dbDriverDeleteFiles = (driverId: string) =>
  invoke<DbDriverStatus>("db_driver_delete_files", { driverId });

/** Deletes the downloaded Java runtime. The next JDBC connection asks to download it again. */
export const dbDriverDeleteRuntime = () => invoke<void>("db_driver_delete_runtime");

/** What the user changed about each driver, and the drivers they added. */
export const dbDriverSettings = () => invoke<DbDriverSettings[]>("db_driver_settings");

/** Replaces one driver's settings. Settings that change nothing are dropped by the backend. */
export const dbDriverSaveSettings = (settings: DbDriverSettings) =>
  invoke<void>("db_driver_save_settings", { settings });

/** Forgets a driver's changes — or, for one the user added, the driver itself. */
export const dbDriverDeleteSettings = (id: string) => invoke<void>("db_driver_delete_settings", { id });
