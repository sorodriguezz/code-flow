import { useState } from "react";
import {
  Braces,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  FolderGit2,
  FolderOpen,
  History,
  Loader2,
  SquareTerminal,
  Table2,
  X,
} from "lucide-react";
import { rowClass, sectionLabelClass } from "../../common/recipes";
import { iconButtonClass } from "../../common/Button";
import { Tooltip } from "../../common/Tooltip";
import { ContextMenu, type MenuItem } from "../../common/ContextMenu";
import { useT } from "../../../state/languageStore";
import { useDataFilesStore } from "../../../state/dataFilesStore";
import { useWorkspaceStore } from "../../../state/workspaceStore";
import { apiPickFile } from "../../../lib/tauri/apiCommands";
import { pickFolder, revealInFileManager } from "../../../lib/tauri/commands";
import { dataFilesFind, type DataFileFormat, type DataFileFound } from "../../../lib/tauri/dataFilesCommands";
import { baseName, parentHint } from "../../../lib/datafiles/session";
import { formatBytes } from "../../../lib/db/drivers";
import type { Project } from "../../../types/domain";

/** Every extension the picker lets through — the formats DuckDB reads here, and the two
 *  compressions it reads them through. */
export const DATA_FILE_EXTENSIONS = ["parquet", "pq", "csv", "tsv", "tab", "psv", "json", "ndjson", "jsonl", "gz", "zst"];

export async function pickDataFile(): Promise<void> {
  const path = await apiPickFile(DATA_FILE_EXTENSIONS).catch(() => null);
  if (path) await useDataFilesStore.getState().openPath(path);
}

export async function pickDataFolder(): Promise<void> {
  const path = await pickFolder().catch(() => null);
  if (path) await useDataFilesStore.getState().openPath(path);
}

/** The glyph of what a table is read from: a folder, a JSON file, or a file of rows. */
export function FormatGlyph({ format, folder, size = 14 }: { format: DataFileFormat; folder: boolean; size?: number }) {
  if (folder) return <FolderOpen size={size} aria-hidden />;
  if (format === "json") return <Braces size={size} aria-hidden />;
  return <FileSpreadsheet size={size} aria-hidden />;
}

/** `PARQUET`, `CSV`, `JSON` — the faint word at the end of a row. */
function FormatWord({ format }: { format: DataFileFormat }) {
  return (
    <span className="shrink-0 text-[10px] font-medium uppercase tracking-[0.04em] text-[var(--cf-text-faint)]">{format}</span>
  );
}

/**
 * The explorer's column while «Archivos de datos» is showing: the tables that are open, the
 * console over them, the files opened before, and the data files of the workspace's repositories.
 *
 * A list rather than a tree: a file has no children worth a level — its columns are the schema
 * view's, one click away, with types and counts beside them.
 */
export function DataFilesSidebar() {
  const t = useT();
  const open = useDataFilesStore((s) => s.open);
  const recent = useDataFilesStore((s) => s.recent);
  const focus = useDataFilesStore((s) => s.focus);
  const opening = useDataFilesStore((s) => s.opening);
  const store = useDataFilesStore.getState();
  const workspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const projects = useWorkspaceStore((s) => (workspaceId ? s.projectsByWorkspace[workspaceId] : undefined)) ?? [];
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  return (
    <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5">
      {open.length > 0 && (
        <>
          <p className={sectionLabelClass}>{t("datafiles.side.open")}</p>
          <ul>
            {open.map((entry) => {
              const active = focus?.kind === "table" && focus.id === entry.id;
              return (
                <li key={entry.id} className="group relative">
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    title={entry.path}
                    onClick={() => store.focusTable(entry.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({
                        x: e.clientX,
                        y: e.clientY,
                        items: [
                          { label: t("datafiles.side.queryIt"), icon: SquareTerminal, onClick: () => store.focusConsole() },
                          { label: t("datafiles.side.reveal"), icon: FolderOpen, onClick: () => void revealInFileManager(entry.path).catch(() => {}) },
                          { label: t("datafiles.side.close"), icon: X, separated: true, onClick: () => store.close(entry.id) },
                        ],
                      });
                    }}
                    className={rowClass(active, "h-7 !gap-1.5 !px-1.5 !text-[12px] pr-7")}
                  >
                    <span className="flex w-3.5 shrink-0 justify-center text-[var(--cf-text-faint)]">
                      <FormatGlyph format={entry.format} folder={entry.folder} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{entry.table}</span>
                    <span className="group-hover:invisible group-focus-within:invisible">
                      <FormatWord format={entry.format} />
                    </span>
                  </button>
                  <Tooltip label={t("datafiles.side.close")}>
                    <button
                      type="button"
                      aria-label={t("datafiles.side.closeNamed", { name: entry.table })}
                      onClick={() => store.close(entry.id)}
                      className={iconButtonClass({
                        size: "xs",
                        className: "absolute right-1 top-[3px] opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
                      })}
                    >
                      <X size={12} />
                    </button>
                  </Tooltip>
                </li>
              );
            })}
            <li>
              <button
                type="button"
                aria-current={focus?.kind === "console" ? "true" : undefined}
                onClick={() => store.focusConsole()}
                className={rowClass(focus?.kind === "console", "h-7 !gap-1.5 !px-1.5 !text-[12px]")}
              >
                <span className="flex w-3.5 shrink-0 justify-center text-[var(--cf-text-faint)]">
                  <SquareTerminal size={14} aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate">{t("datafiles.console")}</span>
              </button>
            </li>
          </ul>
        </>
      )}

      {opening && (
        <p className="flex items-center gap-1.5 px-1.5 py-1.5 text-[12px] text-[var(--cf-text-muted)]">
          <Loader2 size={12} className="animate-spin" />
          {t("datafiles.side.opening")}
        </p>
      )}

      {recent.length > 0 && (
        <>
          <p className={sectionLabelClass}>
            <History size={11} aria-hidden />
            {t("datafiles.side.recent")}
          </p>
          <ul>
            {recent.map((entry) => (
              <li key={entry.path} className="group relative">
                <button
                  type="button"
                  title={entry.path}
                  onClick={() => void store.openPath(entry.path)}
                  className={rowClass(false, "h-7 !gap-1.5 !px-1.5 !text-[12px] pr-7")}
                >
                  <span className="flex w-3.5 shrink-0 justify-center text-[var(--cf-text-faint)]">
                    <FormatGlyph format={entry.format} folder={entry.folder} />
                  </span>
                  <span className="min-w-0 shrink truncate text-[var(--cf-text-muted)]">{baseName(entry.path)}</span>
                  <span className="min-w-0 flex-1 basis-0 truncate text-[11px] text-[var(--cf-text-faint)]">{parentHint(entry.path)}</span>
                </button>
                <Tooltip label={t("datafiles.side.forget")}>
                  <button
                    type="button"
                    aria-label={t("datafiles.side.forgetNamed", { name: baseName(entry.path) })}
                    onClick={() => store.forgetRecent(entry.path)}
                    className={iconButtonClass({
                      size: "xs",
                      className: "absolute right-1 top-[3px] opacity-0 focus-visible:opacity-100 group-hover:opacity-100",
                    })}
                  >
                    <X size={12} />
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        </>
      )}

      {projects.length > 0 && (
        <>
          <p className={sectionLabelClass}>{t("datafiles.side.repositories")}</p>
          {projects.map((project) => (
            <RepositoryFiles key={project.id} project={project} />
          ))}
        </>
      )}

      {open.length === 0 && recent.length === 0 && projects.length === 0 && !opening && (
        <p className="px-2 py-6 text-center text-[12px] leading-snug text-[var(--cf-text-faint)]">{t("datafiles.side.empty")}</p>
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

/**
 * One repository of the workspace and, once unfolded, the data files in it.
 *
 * Searched only when unfolded, and again each time: walking a repository is not free, and the
 * file someone just generated should be there the next time they look.
 */
function RepositoryFiles({ project }: { project: Project }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<{ loading: boolean; files: DataFileFound[] | null; error: string | null }>({
    loading: false,
    files: null,
    error: null,
  });
  const openPaths = useDataFilesStore((s) => s.open.map((entry) => entry.path).join("\n"));
  const store = useDataFilesStore.getState();

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (!next) return;
    setState((current) => ({ ...current, loading: true, error: null }));
    dataFilesFind(project.local_path)
      .then((files) => setState({ loading: false, files, error: null }))
      .catch((error) => setState({ loading: false, files: null, error: String(error) }));
  };

  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={toggle}
        title={project.local_path}
        className={rowClass(false, "h-7 !gap-1.5 !px-1.5 !text-[12px]")}
      >
        <span className="flex w-3.5 shrink-0 justify-center text-[var(--cf-text-faint)]">
          {state.loading ? <Loader2 size={12} className="animate-spin" /> : expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
        <FolderGit2 size={14} className="shrink-0 text-[var(--cf-text-faint)]" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        {expanded && state.files && (
          <span className="shrink-0 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{state.files.length}</span>
        )}
      </button>
      {expanded && state.error && <p className="py-1 pl-8 pr-2 text-[11px] text-[var(--cf-danger)]">{state.error}</p>}
      {expanded && state.files?.length === 0 && (
        <p className="py-1 pl-8 pr-2 text-[11px] leading-snug text-[var(--cf-text-faint)]">{t("datafiles.side.noneInRepository")}</p>
      )}
      {expanded && state.files && state.files.length > 0 && (
        <ul>
          {state.files.map((file) => {
            const isOpen = openPaths.split("\n").includes(file.path);
            return (
              <li key={file.path}>
                <button
                  type="button"
                  title={`${file.relative} · ${formatBytes(file.bytes)}`}
                  onClick={() => void store.openPath(file.path)}
                  className={rowClass(false, "h-7 !gap-1.5 !pl-7 !pr-1.5 !text-[12px]")}
                >
                  <span className="flex w-3.5 shrink-0 justify-center text-[var(--cf-text-faint)]">
                    {isOpen ? <Table2 size={14} aria-hidden /> : <FormatGlyph format={file.format} folder={false} />}
                  </span>
                  <span className={`min-w-0 shrink truncate ${isOpen ? "" : "text-[var(--cf-text-muted)]"}`}>{baseName(file.relative)}</span>
                  <span className="min-w-0 flex-1 basis-0 truncate text-[11px] text-[var(--cf-text-faint)]">
                    {file.relative.includes("/") ? file.relative.slice(0, file.relative.lastIndexOf("/")) : ""}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-[var(--cf-text-faint)]">{formatBytes(file.bytes)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
