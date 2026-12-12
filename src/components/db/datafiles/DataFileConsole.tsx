import { useEffect, useMemo, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import type { editor as MonacoEditorNS, languages as MonacoLanguages } from "monaco-editor";
import { BarChart3, Check, Download, FolderOpen, Loader2, Play, ScanSearch, Square, Table2, TriangleAlert, X } from "lucide-react";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { Checkbox } from "../../common/Checkbox";
import { ContextMenu, type MenuItem } from "../../common/ContextMenu";
import { Segmented } from "../../common/Segmented";
import { Select } from "../../common/Select";
import { Tooltip } from "../../common/Tooltip";
import { useT } from "../../../state/languageStore";
import { useShortcutHandlers } from "../../../lib/shortcutHandlers";
import { useThemeStore } from "../../../state/themeStore";
import { ROW_LIMITS, useDataFilesStore } from "../../../state/dataFilesStore";
import { monaco } from "../../../lib/monacoSetup";
import { statementAt } from "../../../lib/db/statements";
import { formatBytes } from "../../../lib/db/drivers";
import { DATA_FILE_CONSOLE_PATH, dataFileSuggestions, isDataFileConsole } from "../../../lib/datafiles/completion";
import { revealInFileManager } from "../../../lib/tauri/commands";
import { EDITOR_OPTIONS } from "../SqlConsolePanel";
import { ResultChart } from "../ResultChart";
import { ResultGrid } from "../ResultGrid";
import { formatCount, formatDuration } from "../dbChrome";
import { DataFileErrorBox } from "./DataFileErrorBox";
import { ProfileView } from "./ProfileView";

let completionsInstalled = false;

/**
 * Table and column names while typing, from what the open files have already shown — registered
 * once, and silent for every model that is not this console's.
 */
function installDataFileCompletions(): void {
  if (completionsInstalled) return;
  completionsInstalled = true;
  const provider: MonacoLanguages.CompletionItemProvider = {
    provideCompletionItems(model, position) {
      if (!isDataFileConsole(model.uri.toString())) return { suggestions: [] };
      const state = useDataFilesStore.getState();
      const known = state.open.map((entry) => ({
        table: entry.table,
        columns: state.schemas[entry.id]?.data?.columns ?? state.previews[entry.id]?.data?.columns ?? [],
      }));
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      return {
        suggestions: dataFileSuggestions(known).map((entry) => ({
          label: { label: entry.label, description: entry.detail },
          kind: entry.kind === "table" ? monaco.languages.CompletionItemKind.Struct : monaco.languages.CompletionItemKind.Field,
          insertText: entry.insert,
          // Tables first: after FROM or JOIN they are what is being looked for, and there are few.
          sortText: `${entry.kind === "table" ? "0" : "1"}${entry.label}`,
          range,
        })),
      };
    },
  };
  monaco.languages.registerCompletionItemProvider("sql", provider);
}

type ResultView = "rows" | "chart" | "profile";

/**
 * The SQL console over the open files: every one of them is a table, so two can be joined.
 *
 * The database console's editor, grid and chart, without what belongs to a connection — there is
 * no transaction to hold, no scope to pick. What it runs is one statement that reads, unless the
 * switch beside Run says this session may change things.
 */
export function DataFileConsole() {
  const t = useT();
  const monacoTheme = useThemeStore((s) => s.monacoTheme);
  const open = useDataFilesStore((s) => s.open);
  const sql = useDataFilesStore((s) => s.sql);
  const result = useDataFilesStore((s) => s.result);
  const ranSql = useDataFilesStore((s) => s.ranSql);
  const ranReadOnly = useDataFilesStore((s) => s.ranReadOnly);
  const maxRows = useDataFilesStore((s) => s.maxRows);
  const allowChanges = useDataFilesStore((s) => s.allowChanges);
  const exporting = useDataFilesStore((s) => s.exporting);
  const exported = useDataFilesStore((s) => s.exported);
  const exportError = useDataFilesStore((s) => s.exportError);
  const profile = useDataFilesStore((s) => s.profiles.console);
  const store = useDataFilesStore.getState();

  const editorRef = useRef<MonacoEditorNS.IStandaloneCodeEditor | null>(null);
  const [view, setView] = useState<ResultView>("rows");
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  useEffect(() => installDataFileCompletions(), []);
  // A new result is looked at as rows first, whatever the last one was being looked at as.
  useEffect(() => setView("rows"), [result.data]);

  /** What Run sends: the selection, else the statement the caret is in — or, when this session
   *  may change things, the whole script, which is what such a session is for. */
  const runRef = useRef<() => void>(() => {});
  runRef.current = () => {
    const state = useDataFilesStore.getState();
    const editor = editorRef.current;
    const model = editor?.getModel();
    const text = model?.getValue() ?? state.sql;
    const selection = editor?.getSelection();
    const selected = model && selection && !selection.isEmpty() ? model.getValueInRange(selection) : "";
    let statement = selected.trim();
    if (!statement) {
      const offset = model && editor ? model.getOffsetAt(editor.getPosition() ?? { lineNumber: 1, column: 1 }) : 0;
      statement = state.allowChanges ? text.trim() : (statementAt(text, offset, "sql")?.text ?? "");
    }
    if (statement) void state.run(statement);
  };

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
  };

  const limitOptions = useMemo(
    () => ROW_LIMITS.map((rows) => ({ value: String(rows), label: t("db.rowsN", { n: formatCount(rows) }) })),
    [t],
  );

  const data = result.data;
  const hasRows = !!data && data.columns.length > 0;
  const canReuse = !!ranSql && ranReadOnly && hasRows && !result.loading;

  const openExportMenu = (event: React.MouseEvent<HTMLButtonElement>) => openExportMenuAt(event.currentTarget.getBoundingClientRect());
  const openExportMenuAt = (box: DOMRect) => {
    setMenu({
      x: box.left,
      y: box.bottom + 4,
      items: [
        { label: t("datafiles.export.csv"), onClick: () => void store.exportResult("csv") },
        { label: t("datafiles.export.parquet"), onClick: () => void store.exportResult("parquet") },
        { label: t("datafiles.export.json"), onClick: () => void store.exportResult("json") },
      ],
    });
  };

  /**
   * The console's keys, the same commands as the database console's: ⌘Enter runs (it was a Monaco
   * `addCommand`, invisible to the keybindings screen and not rebindable), Esc stops a run, ⌘⇧S opens
   * the export menu. `db.console` on the root puts them ahead of the editor's own keys.
   */
  const rootRef = useRef<HTMLDivElement>(null);
  useShortcutHandlers(
    {
      "db.run": () => {
        if (open.length === 0 && !allowChanges) return false;
        runRef.current();
      },
      "db.cancel": () => {
        if (!result.loading) return false;
        store.stop(result.runId);
      },
      "db.export": () => {
        const box = rootRef.current?.getBoundingClientRect();
        if (!canReuse || exporting || !box) return false;
        openExportMenuAt(new DOMRect(box.right - 200, box.top + 4, 0, 0));
      },
    },
    { root: rootRef },
  );

  return (
    <div ref={rootRef} data-shortcut-scope="db.console" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--cf-border)] px-3 py-1.5">
        {result.loading ? (
          <button type="button" onClick={() => store.stop(result.runId)} className={buttonClass({ size: "sm" })}>
            <Square size={12} />
            {t("datafiles.stop")}
          </button>
        ) : (
          <Tooltip label={t("datafiles.console.runHint")}>
            <button
              type="button"
              disabled={open.length === 0 && !allowChanges}
              onClick={() => runRef.current()}
              className={buttonClass({ size: "sm", variant: "primary" })}
            >
              <Play size={12} />
              {t("db.run")}
            </button>
          </Tooltip>
        )}
        <label className="flex items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
          {t("db.limit")}
          <Select
            size="sm"
            value={String(maxRows)}
            onChange={(value) => store.setMaxRows(Number(value))}
            options={limitOptions}
            ariaLabel={t("db.limit")}
          />
        </label>
        <Tooltip label={t("datafiles.console.allowChanges")} description={t("datafiles.console.allowChangesHint")}>
          <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]">
            <Checkbox checked={allowChanges} onChange={(checked) => store.setAllowChanges(checked)} />
            {t("datafiles.console.allowChanges")}
          </label>
        </Tooltip>
      </div>

      {allowChanges && (
        <p className="flex shrink-0 items-start gap-1.5 border-b border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-warning)_12%,transparent)] px-3 py-1.5 text-[12px] leading-snug text-[var(--cf-text)]">
          <TriangleAlert size={13} className="mt-[2px] shrink-0 text-[var(--cf-warning)]" aria-hidden />
          {t("datafiles.console.changesOn")}
        </p>
      )}

      <div className="h-[34%] min-h-[110px] shrink-0 border-b border-[var(--cf-border)]">
        <Editor
          height="100%"
          path={DATA_FILE_CONSOLE_PATH}
          language="sql"
          value={sql}
          theme={monacoTheme}
          onChange={(value) => store.setSql(value ?? "")}
          onMount={handleMount}
          options={EDITOR_OPTIONS}
        />
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        {result.loading ? (
          <span className="flex items-center gap-1.5" role="status">
            <Loader2 size={12} className="animate-spin" />
            {t("db.running")}
          </span>
        ) : data ? (
          <>
            <span className="tabular-nums">{t("db.rowsN", { n: formatCount(data.rows.length) })}</span>
            <span className="tabular-nums text-[var(--cf-text-faint)]">{formatDuration(data.durationMs)}</span>
            {data.truncated && (
              <Tooltip label={t("datafiles.console.truncatedHint", { n: formatCount(data.rows.length) })}>
                <span className="rounded bg-[color-mix(in_oklab,var(--cf-warning)_16%,transparent)] px-1.5 py-px text-[11px] text-[var(--cf-text)]">
                  {t("db.truncated")}
                </span>
              </Tooltip>
            )}
          </>
        ) : (
          <span className="text-[var(--cf-text-faint)]">
            {open.length === 0 ? t("datafiles.console.noTables") : t("datafiles.console.tables", { names: open.map((entry) => entry.table).join(", ") })}
          </span>
        )}
        {hasRows && (
          <div className="ml-auto flex items-center gap-1.5">
            <Segmented<ResultView>
              size="sm"
              layoutId="datafiles-result-view"
              ariaLabel={t("datafiles.console.resultView")}
              value={view}
              onChange={(next) => {
                setView(next);
                if (next === "profile" && canReuse && !profile?.data && !profile?.loading) void store.runProfile("console");
              }}
              options={[
                { value: "rows", icon: Table2, title: t("datafiles.console.rows") },
                { value: "chart", icon: BarChart3, title: t("db.chart.toggle") },
                { value: "profile", icon: ScanSearch, title: t("datafiles.profile.result"), disabled: !canReuse },
              ]}
            />
            <button
              type="button"
              disabled={!canReuse || exporting}
              onClick={openExportMenu}
              aria-haspopup="menu"
              className={buttonClass({ size: "sm" })}
            >
              {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
              {t("db.export")}
            </button>
          </div>
        )}
      </div>

      {(exported || exportError) && (
        <div className="shrink-0 px-3 pb-1.5">
          {exportError ? (
            <div className="flex items-start gap-1.5">
              <DataFileErrorBox error={exportError} className="min-w-0 flex-1" />
              <button type="button" aria-label={t("common.close")} onClick={() => store.dismissExported()} className={iconButtonClass({ size: "xs" })}>
                <X size={12} />
              </button>
            </div>
          ) : (
            exported && (
              <p className="flex items-center gap-1.5 rounded-md bg-[var(--cf-hover)] px-2 py-1 text-[12px] text-[var(--cf-text)]" role="status">
                <Check size={13} className="shrink-0 text-[var(--cf-success)]" aria-hidden />
                <span className="min-w-0 flex-1 truncate" title={exported.path}>
                  {t("db.exported", { path: exported.path })}
                </span>
                <span className="shrink-0 tabular-nums text-[var(--cf-text-faint)]">{formatBytes(exported.bytes)}</span>
                <Tooltip label={t("datafiles.side.reveal")}>
                  <button
                    type="button"
                    aria-label={t("datafiles.side.reveal")}
                    onClick={() => void revealInFileManager(exported.path).catch(() => {})}
                    className={iconButtonClass({ size: "xs" })}
                  >
                    <FolderOpen size={12} />
                  </button>
                </Tooltip>
                <button type="button" aria-label={t("common.close")} onClick={() => store.dismissExported()} className={iconButtonClass({ size: "xs" })}>
                  <X size={12} />
                </button>
              </p>
            )
          )}
        </div>
      )}

      <div className="min-h-0 flex-1">
        {result.error ? (
          <div className="h-full overflow-auto p-3">
            <DataFileErrorBox error={result.error} />
          </div>
        ) : !data ? (
          <div className="flex h-full items-center justify-center p-6 text-center">
            <p className="max-w-[32rem] text-[12px] leading-relaxed text-[var(--cf-text-faint)]">
              {result.loading ? t("db.running") : t("datafiles.console.empty")}
            </p>
          </div>
        ) : !hasRows ? (
          <div className="flex h-full flex-col items-center justify-center gap-1 p-6 text-center">
            <p className="text-[13px] text-[var(--cf-text-muted)]">{t("db.statementOk")}</p>
            <p className="max-w-[30rem] text-[12px] text-[var(--cf-text-faint)]">{t("db.statementOkHint")}</p>
          </div>
        ) : view === "chart" ? (
          <ResultChart columns={data.columns} rows={data.rows} />
        ) : view === "profile" ? (
          <ProfileView
            run={profile}
            subject={t("datafiles.profile.thisResult")}
            onRun={(full) => void store.runProfile("console", full)}
            onStop={() => store.stop(profile?.runId ?? null)}
          />
        ) : (
          // SQLite's reading of the cells — text as it came, nothing engine-specific to decode.
          <ResultGrid engine="sqlite" columns={data.columns} rows={data.rows} />
        )}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
