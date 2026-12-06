import { useEffect, useState } from "react";
import { FilePlus2, FolderPlus, Loader2, Pencil, RefreshCw, SquareTerminal, Table2 } from "lucide-react";
import { buttonClass, iconButtonClass } from "../../common/Button";
import { fieldClass, toolbarClass } from "../../common/recipes";
import { Segmented } from "../../common/Segmented";
import { Tooltip } from "../../common/Tooltip";
import { useT } from "../../../state/languageStore";
import { useDbStore } from "../../../state/dbStore";
import { PREVIEW_ROWS, ensureDataFilesLoaded, useDataFilesStore, type DataFilesView } from "../../../state/dataFilesStore";
import { tableNameProblem, type OpenDataFile } from "../../../lib/datafiles/session";
import { percentText } from "../../../lib/datafiles/profileView";
import { ResultGrid } from "../ResultGrid";
import { formatCount } from "../dbChrome";
import { DataFileConsole } from "./DataFileConsole";
import { DataFileErrorBox } from "./DataFileErrorBox";
import { FormatGlyph, pickDataFile, pickDataFolder } from "./DataFilesSidebar";
import { EngineSetup } from "./EngineSetup";
import { ProfileView } from "./ProfileView";

/**
 * The database app's main area while «Archivos de datos» is showing.
 *
 * In place of the connection tabs, not among them: a file is not a connection — nothing is
 * opened, held or closed on a server — so it does not belong in a strip whose every tab is one.
 */
export function DataFilesPanel() {
  const t = useT();
  const engine = useDataFilesStore((s) => s.engine);
  const open = useDataFilesStore((s) => s.open);
  const focus = useDataFilesStore((s) => s.focus);
  const openError = useDataFilesStore((s) => s.openError);
  const opening = useDataFilesStore((s) => s.opening);

  useEffect(() => ensureDataFilesLoaded(), []);

  // A connection tab opened from somewhere else — the command palette, the chat, a shortcut —
  // is what was asked for: the screen goes back to the tabs rather than keep it out of sight.
  useEffect(
    () =>
      useDbStore.subscribe((state, previous) => {
        if (state.activeTabId !== null && state.activeTabId !== previous.activeTabId && state.section === "files") {
          state.setSection("explorer");
        }
      }),
    [],
  );

  if (engine === null || !engine.available) return <EngineSetup />;

  const entry = focus?.kind === "table" ? (open.find((other) => other.id === focus.id) ?? null) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        {focus?.kind === "console" ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className={toolbarClass}>
              <SquareTerminal size={15} className="shrink-0 text-[var(--cf-text-faint)]" aria-hidden />
              <h2 className="min-w-0 truncate text-[13px] font-semibold text-[var(--cf-text)]">{t("datafiles.console")}</h2>
            </div>
            <div className="min-h-0 flex-1">
              <DataFileConsole />
            </div>
          </div>
        ) : entry ? (
          <TableView key={entry.id} entry={entry} />
        ) : (
          // The first time, and whenever nothing is open: what this is for and what opening does.
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <Table2 size={26} className="shrink-0 text-[var(--cf-text-faint)]" aria-hidden />
            <p className="max-w-[36rem] text-[13px] leading-relaxed text-[var(--cf-text-muted)]">{t("datafiles.empty")}</p>
            {openError && <DataFileErrorBox error={openError} className="max-w-[36rem]" />}
            <div className="flex items-center gap-2">
              <button type="button" disabled={opening} onClick={() => void pickDataFile()} className={buttonClass({ variant: "primary" })}>
                {opening ? <Loader2 size={14} className="animate-spin" /> : <FilePlus2 size={14} />}
                {t("datafiles.openFile")}
              </button>
              <button type="button" disabled={opening} onClick={() => void pickDataFolder()} className={buttonClass({ variant: "secondary" })}>
                <FolderPlus size={14} />
                {t("datafiles.openFolder")}
              </button>
            </div>
          </div>
        )}
      </div>
      {openError && (focus?.kind === "console" || entry) && (
        <div className="shrink-0 border-t border-[var(--cf-border)] p-2">
          <DataFileErrorBox error={openError} />
        </div>
      )}
      <EngineLine />
    </div>
  );
}

/** Which DuckDB is answering, in one faint line — and the way to remove the copy this app fetched. */
function EngineLine() {
  const t = useT();
  const engine = useDataFilesStore((s) => s.engine);
  if (!engine?.available) return null;
  return (
    <p className="flex shrink-0 items-center gap-2 border-t border-[var(--cf-border)] px-3 py-1 text-[11px] text-[var(--cf-text-faint)]">
      <span className="min-w-0 truncate" title={engine.path ?? undefined}>
        {t(engine.origin === "downloaded" ? "datafiles.engine.usingDownloaded" : "datafiles.engine.usingOwn", { version: engine.version ?? "" })}
      </span>
      {engine.origin === "downloaded" && (
        <button
          type="button"
          onClick={() => void useDataFilesStore.getState().uninstall()}
          className="shrink-0 rounded px-1 text-[var(--cf-text-muted)] underline-offset-2 hover:text-[var(--cf-text)] hover:underline"
        >
          {t("datafiles.engine.remove")}
        </button>
      )}
    </p>
  );
}

/** One open file: its name and where it is, then what it holds as a preview, a schema or a profile. */
function TableView({ entry }: { entry: OpenDataFile }) {
  const t = useT();
  const view = useDataFilesStore((s) => s.view);
  const profile = useDataFilesStore((s) => s.profiles[entry.id]);
  const store = useDataFilesStore.getState();

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={toolbarClass}>
        <span className="shrink-0 text-[var(--cf-text-faint)]">
          <FormatGlyph format={entry.format} folder={entry.folder} size={15} />
        </span>
        <TableName entry={entry} />
        <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--cf-text-faint)]" title={entry.path}>
          {entry.path}
        </span>
        <Segmented<DataFilesView>
          size="sm"
          layoutId="datafiles-table-view"
          ariaLabel={t("datafiles.view")}
          value={view}
          onChange={(next) => store.setView(next)}
          options={[
            { value: "preview", label: t("datafiles.view.preview") },
            { value: "schema", label: t("datafiles.view.schema") },
            { value: "profile", label: t("datafiles.view.profile") },
          ]}
        />
        <Tooltip label={t("datafiles.side.queryIt")} description={t("datafiles.queryItHint", { name: entry.table })}>
          <button type="button" onClick={() => store.focusConsole()} className={buttonClass({ size: "sm" })}>
            <SquareTerminal size={12} />
            SQL
          </button>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1">
        {view === "preview" ? (
          <PreviewPane entry={entry} />
        ) : view === "schema" ? (
          <SchemaPane entry={entry} />
        ) : (
          <ProfileView
            run={profile}
            subject={entry.table}
            onRun={(full) => void store.runProfile(entry.id, full)}
            onStop={() => store.stop(profile?.runId ?? null)}
          />
        )}
      </div>
    </div>
  );
}

/**
 * The name the SQL calls this file, and a pencil to change it.
 *
 * It is taken from the file's name when it is opened; two files called `data.csv` in two folders
 * are the case for renaming one.
 */
function TableName({ entry }: { entry: OpenDataFile }) {
  const t = useT();
  const others = useDataFilesStore((s) => s.open.filter((other) => other.id !== entry.id).map((other) => other.table).join("\n"));
  const [draft, setDraft] = useState<string | null>(null);

  if (draft === null) {
    return (
      <span className="flex min-w-0 shrink-0 items-center gap-1">
        <h2 className="max-w-[16rem] truncate text-[13px] font-semibold text-[var(--cf-text)]" title={t("datafiles.name.hint")}>
          {entry.table}
        </h2>
        <Tooltip label={t("datafiles.name.rename")} description={t("datafiles.name.hint")}>
          <button type="button" aria-label={t("datafiles.name.rename")} onClick={() => setDraft(entry.table)} className={iconButtonClass({ size: "xs" })}>
            <Pencil size={11} />
          </button>
        </Tooltip>
      </span>
    );
  }

  const problem = tableNameProblem(draft, others ? others.split("\n") : []);
  const commit = () => {
    if (problem === null && useDataFilesStore.getState().rename(entry.id, draft)) setDraft(null);
  };
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <input
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") setDraft(null);
        }}
        onBlur={() => (problem === null ? commit() : setDraft(null))}
        aria-label={t("datafiles.name.rename")}
        aria-invalid={problem !== null}
        className={fieldClass({ size: "sm", className: "w-44 font-mono" })}
      />
      {problem && (
        <span role="alert" className="text-[11px] text-[var(--cf-danger)]">
          {t(problem)}
        </span>
      )}
    </span>
  );
}

function PreviewPane({ entry }: { entry: OpenDataFile }) {
  const t = useT();
  const run = useDataFilesStore((s) => s.previews[entry.id]);
  const store = useDataFilesStore.getState();

  useEffect(() => {
    void useDataFilesStore.getState().loadPreview(entry.id);
  }, [entry.id]);

  if (run?.error) {
    return (
      <div className="flex h-full flex-col items-start gap-2 overflow-auto p-3">
        <DataFileErrorBox error={run.error} />
        <button type="button" onClick={() => void store.loadPreview(entry.id, true)} className={buttonClass({ size: "sm" })}>
          <RefreshCw size={12} />
          {t("datafiles.retry")}
        </button>
      </div>
    );
  }
  if (!run?.data) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--cf-text-muted)]" role="status">
        <Loader2 size={13} className="animate-spin" />
        {t("datafiles.reading", { name: entry.table })}
        {run?.runId && (
          <button type="button" onClick={() => store.stop(run.runId)} className={buttonClass({ size: "sm", variant: "ghost" })}>
            {t("datafiles.stop")}
          </button>
        )}
      </div>
    );
  }
  const data = run.data;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-3 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <span className="tabular-nums">
          {data.truncated
            ? t("datafiles.preview.first", { n: formatCount(PREVIEW_ROWS) })
            : t("datafiles.preview.all", { n: formatCount(data.rows.length) })}
        </span>
        <span className="tabular-nums text-[var(--cf-text-faint)]">{t("datafiles.columnsN", { n: formatCount(data.columns.length) })}</span>
        <Tooltip label={t("datafiles.reload")}>
          <button
            type="button"
            aria-label={t("datafiles.reload")}
            disabled={run.loading}
            onClick={() => void store.loadPreview(entry.id, true)}
            className={iconButtonClass({ size: "xs", className: "ml-auto" })}
          >
            {run.loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          </button>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1">
        {/* SQLite's reading of the cells — text as it came, nothing engine-specific to decode. */}
        <ResultGrid engine="sqlite" columns={data.columns} rows={data.rows} />
      </div>
    </div>
  );
}

function SchemaPane({ entry }: { entry: OpenDataFile }) {
  const t = useT();
  const run = useDataFilesStore((s) => s.schemas[entry.id]);
  const counting = useDataFilesStore((s) => s.counting[entry.id] ?? false);
  const store = useDataFilesStore.getState();

  useEffect(() => {
    void useDataFilesStore.getState().loadSchema(entry.id);
  }, [entry.id]);

  if (run?.error) {
    return (
      <div className="flex h-full flex-col items-start gap-2 overflow-auto p-3">
        <DataFileErrorBox error={run.error} />
        <button type="button" onClick={() => void store.loadSchema(entry.id, true)} className={buttonClass({ size: "sm" })}>
          <RefreshCw size={12} />
          {t("datafiles.retry")}
        </button>
      </div>
    );
  }
  if (!run?.data) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-[var(--cf-text-muted)]" role="status">
        <Loader2 size={13} className="animate-spin" />
        {t("datafiles.reading", { name: entry.table })}
      </div>
    );
  }
  const schema = run.data;
  const rows = schema.rowCount;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-3 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
        <span className="tabular-nums">{t("datafiles.columnsN", { n: formatCount(schema.columns.length) })}</span>
        {rows !== null ? (
          <span className="tabular-nums">{t("db.rowsN", { n: formatCount(rows) })}</span>
        ) : counting ? (
          <span className="flex items-center gap-1.5 text-[var(--cf-text-faint)]" role="status">
            <Loader2 size={11} className="animate-spin" />
            {t("datafiles.schema.counting")}
            <button type="button" onClick={() => store.stop(run.runId)} className="rounded px-1 underline-offset-2 hover:text-[var(--cf-text)] hover:underline">
              {t("datafiles.stop")}
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => void store.loadSchema(entry.id, true)}
            className="rounded px-1 text-[var(--cf-accent)] underline-offset-2 hover:underline"
          >
            {t("datafiles.schema.count")}
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead className="sticky top-0 bg-[var(--cf-surface)]">
            <tr className="border-b border-[var(--cf-border)] text-[11px] uppercase tracking-[0.05em] text-[var(--cf-text-faint)]">
              <th scope="col" className="w-10 py-1.5 pr-3 text-right font-medium">
                #
              </th>
              <th scope="col" className="py-1.5 pr-4 font-medium">
                {t("datafiles.schema.column")}
              </th>
              <th scope="col" className="py-1.5 pr-4 font-medium">
                {t("datafiles.schema.type")}
              </th>
              <th scope="col" className="py-1.5 text-right font-medium">
                {t("datafiles.profile.nulls")}
              </th>
            </tr>
          </thead>
          <tbody>
            {schema.columns.map((column, index) => {
              const nulls = schema.nulls?.[index] ?? null;
              return (
                <tr key={`${column.name}:${index}`} className="border-b border-[var(--cf-border)]/60">
                  <td className="py-1.5 pr-3 text-right tabular-nums text-[var(--cf-text-faint)]">{index + 1}</td>
                  <td className="py-1.5 pr-4 font-mono text-[var(--cf-text)]">{column.name}</td>
                  <td className="py-1.5 pr-4 font-mono text-[var(--cf-text-muted)]">{column.type_name}</td>
                  <td className="py-1.5 text-right tabular-nums text-[var(--cf-text-muted)]">
                    {nulls === null ? (
                      <span className="text-[var(--cf-text-faint)]">{counting ? "…" : "—"}</span>
                    ) : nulls === 0 ? (
                      "0"
                    ) : (
                      `${formatCount(nulls)}${rows ? ` · ${percentText(nulls, rows)}%` : ""}`
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
