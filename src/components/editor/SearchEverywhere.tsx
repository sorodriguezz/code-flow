import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { loader } from "@monaco-editor/react";
import type { editor as MonacoEditor } from "monaco-editor";
import { Clock, CornerDownLeft, Filter, Hash, History, Loader2, PanelRight, Search, Zap } from "lucide-react";
import {
  listDependencyFiles,
  listRepoFiles,
  readFileText,
  searchRepo,
  type SearchHit,
} from "../../lib/tauri/commands";
import { codemapFind } from "../../lib/tauri/codemapCommands";
import { queryWorkspaceSymbols } from "../../lib/lsp/workspaceSymbols";
import { languageForPath } from "../../lib/monacoLanguage";
import {
  cycleTab,
  groupAll,
  highlightRuns,
  loadRecentQueries,
  matchLabel,
  parseQuery,
  passesLanguages,
  previewWindow,
  rankFiles,
  rememberQuery,
  topLanguages,
  type FileResult,
  type SearchTab,
} from "../../lib/searchEverywhere";
import { buildPaletteItems, paletteSourcesNow } from "../../lib/paletteItems";
import { SHORTCUT_COMMANDS, shortcutName, type ShortcutCommand } from "../../lib/shortcuts";
import { bindingFor, useShortcutsStore } from "../../state/shortcutsStore";
import { chordLabel, isModClick } from "../../lib/keys";
import { useShortcutChord } from "../../lib/useShortcutHint";
import { useDialog } from "../../lib/useFocusTrap";
import { useVscodeExcludes } from "../../lib/vscodeSettings";
import { useRecentFilesStore } from "../../state/recentFilesStore";
import { useRepoStore } from "../../state/repoStore";
import { useT } from "../../state/languageStore";
import { FileGlyph } from "../common/FileGlyph";
import { Kbd, iconButtonClass } from "../common/Button";
import { Checkbox } from "../common/Checkbox";
import "./searchEverywhere.css";

/** How long typing pauses before the symbol index and the text search are asked. */
const SYMBOL_DEBOUNCE_MS = 120;
const TEXT_DEBOUNCE_MS = 200;
/** Text search wants a little to go on: a one-letter query matches every file in the repository. */
const TEXT_MIN = 2;
/** …and a little more in «Todo», where it runs on every word typed next to the other three kinds. */
const TEXT_MIN_ALL = 3;
/** Rows a single tab draws. Ranking covers everything; nobody scrolls past this — they type more. */
const MAX_ROWS = 60;

const NO_RECENT: string[] = [];

/** The files of a repository from the last opening — drawn at once, then refreshed underneath. */
const fileCache = new Map<string, string[]>();
const dependencyCache = new Map<string, string[]>();
/** Recently previewed files' text, so arrowing back and forth reads each file once. */
const textCache = new Map<string, string>();
const TEXT_CACHE_MAX = 24;
/** Their coloured lines too, by file and window: colouring a whole file is the slow part. */
const htmlCache = new Map<string, string[] | null>();
/**
 * How many lines the preview holds around the row's line: the whole file for any ordinary one, so
 * it can be scrolled for more context, and a window of this many in a huge one.
 */
const PREVIEW_LINES = 3000;

/** Session-wide, like the other palettes' toggles: whether the preview pane is up. */
let previewShown = true;

interface SymbolRow {
  name: string;
  kind: string;
  path: string;
  line: number;
  column?: number;
  parent?: string;
  /** `null` for the Map's index, else the language server's id. */
  source: string | null;
  hits: number[];
  score: number;
}

interface ActionRow {
  key: string;
  label: string;
  hits: number[];
  chord: string | null;
  group: string;
  run: () => void;
}

type Row =
  | { kind: "file"; file: FileResult; dependency: boolean }
  | { kind: "symbol"; symbol: SymbolRow }
  | { kind: "text"; hit: SearchHit; query: string }
  | { kind: "action"; action: ActionRow }
  | { kind: "line"; line: number; column?: number }
  | { kind: "recent"; query: string };

interface Section {
  key: string;
  title: string | null;
  /** The tab a «+N más» sends to. */
  moreTab?: SearchTab;
  more?: number;
  rows: Row[];
}

/** The Monaco editor that had the caret when the box opened — what an editor action runs on. */
function focusedEditor(): MonacoEditor.ICodeEditor | null {
  const monaco = loader.__getMonacoInstance();
  if (!monaco) return null;
  return monaco.editor.getEditors().find((e: MonacoEditor.ICodeEditor) => e.hasTextFocus() || e.hasWidgetFocus()) ?? null;
}

/** Commands that make no sense from inside this box: itself, and the two palettes it replaces. */
const SELF = new Set(["editor.searchEverywhere", "editor.goToFile", "editor.goToSymbol"]);

/** The catalog's commands this box can run from here: app-wide ones with a `run`, the Editor's own,
 *  and — when the box was opened from the code — the editor actions, run on that editor. */
function runnableCommands(editor: MonacoEditor.ICodeEditor | null): ShortcutCommand[] {
  return SHORTCUT_COMMANDS.filter((command) => {
    if (command.informational || SELF.has(command.id)) return false;
    const inCode = command.scope === "code" || command.scope.startsWith("code.");
    if (inCode) return !!editor && !!command.monacoCommand;
    return (command.scope === "global" || command.scope === "editor") && !!command.run;
  });
}

export interface SearchEverywhereRequest {
  tab: SearchTab;
  nonce: number;
}

export function SearchEverywhere({
  repoPath,
  request,
  activePath,
  onOpenFile,
  onOpenAt,
  onOpenSide,
  onClose,
}: {
  repoPath: string;
  /** Which tab to show; a new nonce while open switches to it (⌘P, ⌘T or ⇧⇧ pressed again). */
  request: SearchEverywhereRequest;
  /** The file on screen — what `:42` goes to a line of. */
  activePath: string | null;
  onOpenFile: (path: string) => void;
  onOpenAt: (path: string, line: number, column?: number) => void;
  onOpenSide: (path: string, line?: number) => void;
  onClose: () => void;
}) {
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useDialog(boxRef, true, onClose);

  const [tab, setTab] = useState<SearchTab>(request.tab);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [deps, setDeps] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [languages, setLanguages] = useState<ReadonlySet<string>>(new Set());
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [preview, setPreview] = useState(previewShown);
  const [recentQueries, setRecentQueries] = useState<string[]>(loadRecentQueries);
  // Read during the first render, before the input takes the focus away from the code.
  const [editor] = useState(focusedEditor);

  useEffect(() => {
    setTab(request.tab);
    setActive(0);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [request.tab, request.nonce]);

  const parsed = useMemo(() => parseQuery(query), [query]);
  const shownTab: SearchTab = parsed.tab ?? tab;
  const text = parsed.text;

  // ── Files ────────────────────────────────────────────────────────────────────────────────────
  const [files, setFiles] = useState<string[] | null>(() => fileCache.get(repoPath) ?? null);
  useEffect(() => {
    let live = true;
    listRepoFiles(repoPath)
      .then((found) => {
        fileCache.set(repoPath, found);
        if (live) setFiles(found);
      })
      .catch(() => live && setFiles((current) => current ?? []));
    return () => {
      live = false;
    };
  }, [repoPath]);
  const [dependencyFiles, setDependencyFiles] = useState<string[] | null>(() => dependencyCache.get(repoPath) ?? null);
  useEffect(() => {
    if (!deps || dependencyFiles) return;
    let live = true;
    listDependencyFiles(repoPath)
      .then((found) => {
        dependencyCache.set(repoPath, found);
        if (live) setDependencyFiles(found);
      })
      .catch(() => live && setDependencyFiles([]));
    return () => {
      live = false;
    };
  }, [deps, dependencyFiles, repoPath]);

  const recentFiles = useRecentFilesStore((s) => s.byRepo[repoPath] ?? NO_RECENT);
  useEffect(() => {
    void useRecentFilesStore.getState().init();
  }, []);
  const status = useRepoStore((s) => s.status);
  const changed = useMemo(() => {
    const paths = new Set<string>();
    if (!status) return paths;
    for (const list of [status.staged, status.unstaged, status.untracked, status.conflicted]) {
      for (const entry of list) paths.add(entry.path);
    }
    return paths;
  }, [status]);

  const languageChips = useMemo(() => topLanguages(files ?? []), [files]);

  const fileRows = useMemo<Row[]>(() => {
    if (!files) return [];
    const keep = (path: string) => passesLanguages(path, languages) && (!onlyChanged || changed.has(path));
    const own = rankFiles(files.filter(keep), text, { recent: recentFiles, changed, max: MAX_ROWS }).map(
      (file): Row => ({ kind: "file", file, dependency: false }),
    );
    if (!deps || !dependencyFiles || !text || onlyChanged) return own;
    const theirs = rankFiles(dependencyFiles.filter(keep), text, { max: MAX_ROWS }).map(
      (file): Row => ({ kind: "file", file, dependency: true }),
    );
    // The project's own files first: a dependency's file of the same name is almost never the one.
    return [...own, ...theirs].slice(0, MAX_ROWS);
  }, [files, dependencyFiles, deps, text, recentFiles, changed, languages, onlyChanged]);

  // ── Symbols: the Map's index and the running language servers, merged ─────────────────────────
  const wantsSymbols = !!text && (shownTab === "all" || shownTab === "symbols");
  const [symbols, setSymbols] = useState<{ query: string; rows: SymbolRow[]; loading: boolean }>({ query: "", rows: [], loading: false });
  useEffect(() => {
    if (!wantsSymbols) return;
    let live = true;
    setSymbols((current) => ({ ...current, loading: true }));
    const timer = setTimeout(() => {
      const fromMap = codemapFind(repoPath, text).catch(() => []);
      const fromServers = queryWorkspaceSymbols(repoPath, text, { limit: 200 }).catch(() => []);
      void Promise.all([fromMap, fromServers]).then(([mapped, served]) => {
        if (!live) return;
        const seen = new Set<string>();
        const rows: SymbolRow[] = [];
        const add = (row: Omit<SymbolRow, "hits" | "score">) => {
          const key = `${row.name}\u0000${row.path}\u0000${row.line}`;
          if (seen.has(key)) return;
          const match = matchLabel(text, row.name);
          if (!match) return;
          seen.add(key);
          rows.push({ ...row, hits: match.hits, score: match.score });
        };
        for (const hit of mapped) add({ name: hit.name, kind: hit.kind, path: hit.path, line: hit.start, parent: hit.parent, source: null });
        for (const hit of served) add({ name: hit.name, kind: hit.kind, path: hit.path, line: hit.line, column: hit.column, parent: hit.container, source: hit.source });
        rows.sort((a, b) => b.score - a.score || a.path.length - b.path.length);
        setSymbols({ query: text, rows: rows.slice(0, MAX_ROWS), loading: false });
      });
    }, SYMBOL_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wantsSymbols, text, repoPath]);
  const symbolRows = useMemo<Row[]>(
    () =>
      wantsSymbols && symbols.query === text
        ? symbols.rows.filter((s) => passesLanguages(s.path, languages) && (!onlyChanged || changed.has(s.path))).map((symbol) => ({ kind: "symbol" as const, symbol }))
        : [],
    [wantsSymbols, symbols, text, languages, onlyChanged, changed],
  );

  // ── Text: the find-in-project backend, asked once typing pauses; a slower, older answer never
  //    lands over a newer one ─────────────────────────────────────────────────────────────────────
  const excludes = useVscodeExcludes(repoPath, "search");
  const textMin = shownTab === "all" ? TEXT_MIN_ALL : TEXT_MIN;
  const wantsText = text.length >= textMin && (shownTab === "all" || shownTab === "text");
  const [textHits, setTextHits] = useState<{ key: string; hits: SearchHit[]; truncated: boolean; loading: boolean }>({ key: "", hits: [], truncated: false, loading: false });
  const textKey = `${parsed.mode}\u0000${text}`;
  useEffect(() => {
    if (!wantsText) return;
    let live = true;
    setTextHits((current) => ({ ...current, loading: true }));
    const timer = setTimeout(() => {
      searchRepo(
        repoPath,
        text,
        { caseSensitive: parsed.mode === "exact", wholeWord: false, regex: false, include: "", exclude: excludes.join(",") },
        shownTab === "all" ? 40 : 300,
      )
        .then((outcome) => live && setTextHits({ key: textKey, hits: outcome.hits, truncated: outcome.truncated, loading: false }))
        .catch(() => live && setTextHits({ key: textKey, hits: [], truncated: false, loading: false }));
    }, TEXT_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [wantsText, textKey, text, parsed.mode, repoPath, excludes, shownTab]);
  const textRows = useMemo<Row[]>(
    () =>
      wantsText && textHits.key === textKey
        ? textHits.hits
            .filter((hit) => passesLanguages(hit.path, languages) && (!onlyChanged || changed.has(hit.path)))
            .slice(0, MAX_ROWS)
            .map((hit) => ({ kind: "text" as const, hit, query: text }))
        : [],
    [wantsText, textHits, textKey, text, languages, onlyChanged, changed],
  );

  // ── Actions: the command palette's rows and the shortcut catalog's runnable commands ───────────
  const overrides = useShortcutsStore((s) => s.overrides);
  const allActions = useMemo(() => {
    const out: Omit<ActionRow, "hits">[] = [];
    const seen = new Set<string>();
    for (const item of buildPaletteItems(paletteSourcesNow(t))) {
      if (item.group !== "actions" && item.group !== "views" && item.group !== "tools" && item.group !== "settings") continue;
      out.push({ key: item.key, label: item.label, chord: item.keys?.join("") ?? null, group: item.group, run: item.onSelect });
      seen.add(item.label.toLowerCase());
    }
    for (const command of runnableCommands(editor)) {
      const label = shortcutName(command);
      if (!label || seen.has(label.toLowerCase())) continue;
      seen.add(label.toLowerCase());
      const binding = bindingFor(command.id, overrides);
      out.push({
        key: `command:${command.id}`,
        label,
        chord: binding ? chordLabel(binding) : null,
        group: "command",
        run: () => {
          const inCode = command.scope === "code" || command.scope.startsWith("code.");
          if (inCode && editor && command.monacoCommand) {
            editor.focus();
            editor.trigger("cf-search-everywhere", command.monacoCommand, null);
          } else command.run?.();
        },
      });
    }
    return out;
  }, [t, editor, overrides]);
  const actionRows = useMemo<Row[]>(() => {
    if (shownTab !== "all" && shownTab !== "actions") return [];
    if (!text) return shownTab === "actions" ? allActions.slice(0, MAX_ROWS).map((a) => ({ kind: "action" as const, action: { ...a, hits: [] } })) : [];
    const scored: { action: ActionRow; score: number }[] = [];
    for (const action of allActions) {
      const match = matchLabel(text, action.label);
      if (match) scored.push({ action: { ...action, hits: match.hits }, score: match.score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, MAX_ROWS).map(({ action }) => ({ kind: "action" as const, action }));
  }, [allActions, text, shownTab]);

  // ── What the list shows ───────────────────────────────────────────────────────────────────────
  const tabTitle = useCallback(
    (which: SearchTab) =>
      t(
        which === "all"
          ? "searchEverywhere.tabAll"
          : which === "files"
            ? "searchEverywhere.tabFiles"
            : which === "symbols"
              ? "searchEverywhere.tabSymbols"
              : which === "text"
                ? "searchEverywhere.tabText"
                : "searchEverywhere.tabActions",
      ),
    [t],
  );

  const sections = useMemo<Section[]>(() => {
    if (parsed.mode === "help") return [];
    if (parsed.mode === "line") {
      if (!activePath || !parsed.line) return [];
      return [{ key: "line", title: null, rows: [{ kind: "line", line: parsed.line, column: parsed.column }] }];
    }
    if (!text) {
      if (shownTab === "files" || shownTab === "all") {
        const out: Section[] = [{ key: "recent", title: t("searchEverywhere.recentFiles"), rows: fileRows.slice(0, shownTab === "all" ? 6 : MAX_ROWS) }];
        if (shownTab === "all" && recentQueries.length > 0) {
          out.push({ key: "queries", title: t("searchEverywhere.recentSearches"), rows: recentQueries.map((q) => ({ kind: "recent" as const, query: q })) });
        }
        return out.filter((s) => s.rows.length > 0);
      }
      if (shownTab === "actions") return [{ key: "actions", title: null, rows: actionRows }];
      return [];
    }
    if (shownTab === "all") {
      return groupAll({ files: fileRows, symbols: symbolRows, text: textRows, actions: actionRows }).map((section) => ({
        key: section.tab,
        title: tabTitle(section.tab),
        moreTab: section.tab,
        more: section.more,
        rows: section.rows,
      }));
    }
    const rows = shownTab === "files" ? fileRows : shownTab === "symbols" ? symbolRows : shownTab === "text" ? textRows : actionRows;
    return [{ key: shownTab, title: null, rows }];
  }, [parsed, activePath, text, shownTab, fileRows, symbolRows, textRows, actionRows, recentQueries, t, tabTitle]);

  const flat = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const current = flat[Math.min(active, flat.length - 1)] ?? null;

  useEffect(() => setActive(0), [query, shownTab, deps, languages, onlyChanged]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const counts: Record<SearchTab, number | null> = text
    ? {
        all: fileRows.length + symbolRows.length + textRows.length + actionRows.length,
        files: fileRows.length,
        symbols: wantsSymbols ? symbolRows.length : null,
        text: wantsText ? textRows.length : null,
        actions: actionRows.length || (shownTab === "all" || shownTab === "actions" ? 0 : null),
      }
    : { all: null, files: null, symbols: null, text: null, actions: null };

  const loading =
    (wantsSymbols && (symbols.loading || symbols.query !== text)) || (wantsText && (textHits.loading || textHits.key !== textKey)) || files === null;

  // ── Acting on a row ───────────────────────────────────────────────────────────────────────────
  const open = (row: Row | null, side: boolean) => {
    if (!row) return;
    if (row.kind === "recent") {
      setQuery(row.query);
      return;
    }
    if (text) setRecentQueries(rememberQuery(query));
    onClose();
    switch (row.kind) {
      case "file":
        if (side) onOpenSide(row.file.path);
        else onOpenFile(row.file.path);
        break;
      case "symbol":
        if (side) onOpenSide(row.symbol.path, row.symbol.line);
        else onOpenAt(row.symbol.path, row.symbol.line, row.symbol.column);
        break;
      case "text":
        if (side) onOpenSide(row.hit.path, row.hit.line_no);
        else onOpenAt(row.hit.path, row.hit.line_no);
        break;
      case "line":
        if (activePath) onOpenAt(activePath, row.line, row.column);
        break;
      case "action":
        // After the box is gone, so whatever the action opens — a dialog, the focus in the editor —
        // is not fighting the box's own focus restore.
        requestAnimationFrame(() => row.action.run());
        break;
    }
  };

  const switchTab = (next: SearchTab) => {
    setTab(next);
    // A prefix pins a tab; choosing another one means the prefix no longer says what is wanted.
    if (parsed.tab || parsed.mode === "line" || parsed.mode === "help") setQuery(text);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, flat.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "PageDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 10, flat.length - 1));
    } else if (e.key === "PageUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 10, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // ⌘↵ on a Mac, Ctrl+Enter elsewhere: beside the code that is open.
      open(current, isModClick(e));
    } else if (e.key === "Tab") {
      e.preventDefault();
      switchTab(cycleTab(shownTab, e.shiftKey ? -1 : 1));
    }
  };

  const ownChord = useShortcutChord()("editor.searchEverywhere");
  const filesChord = useShortcutChord()("editor.goToFile");
  const symbolsChord = useShortcutChord()("editor.goToSymbol");

  const previewTarget =
    current?.kind === "file"
      ? { path: current.file.path, line: 1, mark: false }
      : current?.kind === "symbol"
        ? { path: current.symbol.path, line: current.symbol.line, mark: true }
        : current?.kind === "text"
          ? { path: current.hit.path, line: current.hit.line_no, mark: true }
          : current?.kind === "line" && activePath
            ? { path: activePath, line: current.line, mark: true }
            : null;

  // Portalled for the reason spelled out on `FilePalette`: the editor sits in an isolated stacking
  // context, and only from `document.body` does the veil cover the app's chrome.
  // Centred in the window both ways: pinned near the top it sat over the editor's tabs and left the
  // lower half empty on a tall screen (user, 2026-12-16). Its height is fixed, so typing does not
  // move it.
  return createPortal(
    <div className="cf-se-veil fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4" onMouseDown={onClose}>
      <div
        ref={boxRef}
        role="dialog"
        aria-label={t("searchEverywhere.title")}
        // The keys that open it stay live inside it: ⌘P, ⌘T and ⇧⇧ switch the tab rather than
        // being swallowed by the dialog guard.
        data-shortcut-owner="editor.searchEverywhere editor.goToFile editor.goToSymbol"
        onMouseDown={(e) => e.stopPropagation()}
        className="cf-se-box flex h-[min(640px,80vh)] w-[min(1040px,calc(100vw-2rem))] flex-col overflow-hidden rounded-[14px] border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] shadow-[var(--cf-shadow-modal)]"
      >
        {/* Tabs and the toggles */}
        <div className="flex h-11 shrink-0 items-stretch gap-0.5 border-b border-[var(--cf-border)] pl-3 pr-2" role="tablist">
          {(["all", "files", "symbols", "text", "actions"] as const).map((which) => {
            const on = shownTab === which;
            const count = counts[which];
            return (
              <button
                key={which}
                role="tab"
                aria-selected={on}
                tabIndex={-1}
                onClick={() => switchTab(which)}
                className={`relative flex items-center gap-1.5 px-3 text-[13px] font-medium transition-colors ${
                  on ? "text-[var(--cf-text)]" : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                }`}
              >
                {tabTitle(which)}
                {count !== null && <span className="text-[11px] tabular-nums text-[var(--cf-text-faint)]">{count}</span>}
                {on && <span className="absolute inset-x-2.5 -bottom-px h-0.5 rounded-full bg-[var(--cf-accent)]" />}
              </button>
            );
          })}
          <div className="flex-1" />
          <label className="flex cursor-pointer items-center gap-2 px-2 text-[12px] text-[var(--cf-text-muted)]" title={t("searchEverywhere.includeDepsHint")}>
            <Checkbox checked={deps} onChange={(next) => setDeps(next)} />
            {t("searchEverywhere.includeDeps")}
          </label>
          <span className="mx-1.5 my-3 w-px bg-[var(--cf-border)]" />
          <button
            onClick={() => setFiltersOpen((v) => !v)}
            aria-pressed={filtersOpen || languages.size > 0 || onlyChanged}
            aria-label={t("searchEverywhere.filters")}
            title={t("searchEverywhere.filters")}
            className={iconButtonClass({ size: "md", active: filtersOpen || languages.size > 0 || onlyChanged, className: "self-center" })}
          >
            <Filter size={15} />
          </button>
          <button
            onClick={() => {
              previewShown = !preview;
              setPreview(!preview);
            }}
            aria-pressed={preview}
            aria-label={t("searchEverywhere.preview")}
            title={t("searchEverywhere.preview")}
            className={iconButtonClass({ size: "md", active: preview, className: "self-center" })}
          >
            <PanelRight size={15} />
          </button>
        </div>

        {/* The box */}
        <div className="flex h-[50px] shrink-0 items-center gap-2.5 border-b border-[var(--cf-border)] px-4">
          {loading ? (
            <Loader2 size={16} className="shrink-0 animate-spin text-[var(--cf-text-faint)]" />
          ) : (
            <Search size={16} className="shrink-0 text-[var(--cf-accent)]" />
          )}
          {parsed.tab && (
            <span className="shrink-0 rounded-md bg-[var(--cf-accent-soft)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--cf-accent)]">
              {parsed.mode === "exact" ? `"…"` : tabTitle(parsed.tab)}
            </span>
          )}
          <input
            ref={inputRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label={t("searchEverywhere.title")}
            placeholder={t("searchEverywhere.placeholder")}
            className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-[var(--cf-text-faint)]"
            spellCheck={false}
          />
          <span className="shrink-0 text-[12px] text-[var(--cf-text-faint)]">
            {t("searchEverywhere.prefixHint", { key: "?" })}
          </span>
        </div>

        {filtersOpen && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--cf-border)] bg-[var(--cf-sunken)] px-4 py-2.5">
            <span className="mr-1 text-[12px] text-[var(--cf-text-faint)]">{t("searchEverywhere.language")}</span>
            {languageChips.map((language) => {
              const on = languages.has(language);
              return (
                <Chip
                  key={language}
                  on={on}
                  onClick={() => {
                    const next = new Set(languages);
                    if (on) next.delete(language);
                    else next.add(language);
                    setLanguages(next);
                  }}
                >
                  {language}
                </Chip>
              );
            })}
            <span className="mx-1.5 h-4 w-px bg-[var(--cf-border)]" />
            <Chip on={onlyChanged} onClick={() => setOnlyChanged((v) => !v)}>
              {t("searchEverywhere.onlyChanged")}
            </Chip>
          </div>
        )}

        <div className="flex min-h-0 flex-1">
          <div ref={listRef} className="min-w-0 flex-1 overflow-y-auto py-1.5" role="listbox" aria-label={t("searchEverywhere.title")}>
            {parsed.mode === "help" ? (
              <div className="grid grid-cols-[48px_1fr] gap-y-3 px-5 py-3 text-[13px] text-[var(--cf-text-muted)]">
                <b className="font-mono text-[var(--cf-text)]">/</b>
                <span>{t("searchEverywhere.helpActions")}</span>
                <b className="font-mono text-[var(--cf-text)]">#</b>
                <span>{t("searchEverywhere.helpSymbols")}</span>
                <b className="font-mono text-[var(--cf-text)]">:</b>
                <span>{t("searchEverywhere.helpLine")}</span>
                <b className="font-mono text-[var(--cf-text)]">"</b>
                <span>{t("searchEverywhere.helpExact")}</span>
              </div>
            ) : parsed.mode === "line" && (!activePath || !parsed.line) ? (
              <p className="px-5 py-8 text-center text-[13px] text-[var(--cf-text-muted)]">
                {activePath ? t("searchEverywhere.lineNumber") : t("searchEverywhere.noFileOpen")}
              </p>
            ) : flat.length === 0 && text && !loading ? (
              <div className="px-5 py-12 text-center text-[13px] text-[var(--cf-text-muted)]">
                <p>{t("searchEverywhere.empty", { query: text })}</p>
                <p className="mt-1 text-[12px] text-[var(--cf-text-faint)]">{t("searchEverywhere.emptyHint")}</p>
              </div>
            ) : shownTab === "text" && text.length > 0 && text.length < TEXT_MIN ? (
              <p className="px-5 py-8 text-center text-[13px] text-[var(--cf-text-muted)]">{t("searchEverywhere.typeMore", { n: TEXT_MIN })}</p>
            ) : (
              (() => {
                let index = 0;
                return sections.map((section) => (
                  <div key={section.key}>
                    {section.title && (
                      <div className="flex items-center justify-between px-[18px] pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]">
                        <span>{section.title}</span>
                        {!!section.more && section.moreTab && (
                          <button
                            tabIndex={-1}
                            onClick={() => switchTab(section.moreTab!)}
                            className="text-[11px] font-normal normal-case tracking-normal text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                          >
                            {t("searchEverywhere.more", { n: section.more })}
                          </button>
                        )}
                      </div>
                    )}
                    {section.rows.map((row) => {
                      const i = index++;
                      return (
                        <ResultRow
                          key={rowKey(row, i)}
                          row={row}
                          active={i === Math.min(active, flat.length - 1)}
                          onHover={() => setActive(i)}
                          onOpen={(side) => open(row, side)}
                          labels={{ map: t("searchEverywhere.fromMap"), dependency: t("searchEverywhere.dependency"), changed: t("searchEverywhere.changed"), goToLine: (n) => t("searchEverywhere.goToLine", { n }), activePath }}
                        />
                      );
                    })}
                  </div>
                ));
              })()
            )}
            {shownTab === "text" && textHits.truncated && textHits.key === textKey && (
              <p className="px-5 py-2 text-[11.5px] text-[var(--cf-text-faint)]">{t("searchEverywhere.truncated")}</p>
            )}
          </div>
          {preview && (
            <div className="flex w-[42%] max-w-[460px] shrink-0 flex-col border-l border-[var(--cf-border)] bg-[var(--cf-sunken)]">
              {current?.kind === "action" ? (
                <div className="flex flex-col gap-3 p-4 text-[13px] text-[var(--cf-text-muted)]">
                  <span className="text-[var(--cf-text)]">{current.action.label}</span>
                  <span className="text-[12px] text-[var(--cf-text-faint)]">{t("searchEverywhere.action")}</span>
                  {current.action.chord && <Kbd>{current.action.chord}</Kbd>}
                </div>
              ) : previewTarget ? (
                <Preview repoPath={repoPath} path={previewTarget.path} line={previewTarget.line} mark={previewTarget.mark} empty={t("searchEverywhere.noPreview")} />
              ) : null}
            </div>
          )}
        </div>

        <div className="flex h-[34px] shrink-0 items-center gap-4 border-t border-[var(--cf-border)] px-4 text-[11.5px] text-[var(--cf-text-faint)]">
          <span className="flex items-center gap-1.5">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t("searchEverywhere.keysMove")}
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>↵</Kbd>
            {t("searchEverywhere.keysOpen")}
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>{chordLabel("Mod+Enter")}</Kbd>
            {t("searchEverywhere.keysSide")}
          </span>
          <span className="flex items-center gap-1.5">
            <Kbd>Tab</Kbd>
            {t("searchEverywhere.keysTab")}
          </span>
          <span className="flex-1" />
          <span className="truncate">
            {[
              ownChord && `${ownChord} ${tabTitle("all")}`,
              filesChord && `${filesChord} ${tabTitle("files")}`,
              symbolsChord && `${symbolsChord} ${tabTitle("symbols")}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function rowKey(row: Row, i: number): string {
  switch (row.kind) {
    case "file":
      return `f:${row.file.path}`;
    case "symbol":
      return `s:${row.symbol.path}:${row.symbol.line}:${row.symbol.name}:${i}`;
    case "text":
      return `t:${row.hit.path}:${row.hit.line_no}:${i}`;
    case "action":
      return `a:${row.action.key}`;
    case "line":
      return "line";
    case "recent":
      return `r:${row.query}`;
  }
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={on}
      className={`h-6 rounded-full border px-2.5 text-[12px] transition-colors ${
        on
          ? "border-[color-mix(in_oklab,var(--cf-accent)_50%,transparent)] bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
          : "border-[var(--cf-border)] text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
      }`}
    >
      {children}
    </button>
  );
}

function Highlighted({ text, hits, className = "" }: { text: string; hits: readonly number[]; className?: string }) {
  return (
    <span className={`whitespace-pre ${className}`}>
      {highlightRuns(text, hits).map((run, i) =>
        run.hit ? (
          <span key={i} className="font-bold text-[var(--cf-accent)]">
            {run.text}
          </span>
        ) : (
          <span key={i}>{run.text}</span>
        ),
      )}
    </span>
  );
}

/** The text of a hit's line with the query marked — the first occurrence, case folded. */
function TextLine({ line, query }: { line: string; query: string }) {
  const trimmed = line.trim();
  const at = query ? trimmed.toLowerCase().indexOf(query.toLowerCase()) : -1;
  const hits = at < 0 ? [] : Array.from({ length: query.length }, (_, i) => at + i);
  const shown = trimmed.length > 120 ? trimmed.slice(0, 120) + "…" : trimmed;
  return <Highlighted text={shown} hits={hits.filter((i) => i < shown.length)} className="font-mono text-[12px]" />;
}

const ResultRow = memo(function ResultRow({
  row,
  active,
  onHover,
  onOpen,
  labels,
}: {
  row: Row;
  active: boolean;
  onHover: () => void;
  onOpen: (side: boolean) => void;
  labels: { map: string; dependency: string; changed: string; goToLine: (n: number) => string; activePath: string | null };
}) {
  let body: ReactNode;
  switch (row.kind) {
    case "file":
      body = (
        <>
          <FileGlyph path={row.file.path} />
          <Highlighted text={row.file.name} hits={row.file.hits} className="shrink-0 text-[13px] text-[var(--cf-text)]" />
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-faint)]">{row.file.dir}</span>
          {row.dependency && <span className="shrink-0 rounded px-1.5 text-[10.5px] text-[var(--cf-text-faint)] ring-1 ring-[var(--cf-border)]">{labels.dependency}</span>}
          {row.file.changed && (
            <span className="shrink-0 text-[11px] font-bold text-[var(--cf-warning)]" title={labels.changed}>
              M
            </span>
          )}
          {row.file.recent && <Clock size={11} className="shrink-0 text-[var(--cf-text-faint)]" />}
        </>
      );
      break;
    case "symbol":
      body = (
        <>
          <span className="w-[64px] shrink-0 truncate font-mono text-[10.5px] uppercase tracking-wide text-[var(--cf-text-faint)]">{row.symbol.kind}</span>
          <span className="shrink-0 text-[13px] text-[var(--cf-text)]">
            {row.symbol.parent ? <span className="text-[var(--cf-text-muted)]">{row.symbol.parent}.</span> : null}
            <Highlighted text={row.symbol.name} hits={row.symbol.hits} />
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-faint)]">
            {row.symbol.path}:{row.symbol.line}
          </span>
          <span className="shrink-0 text-[11px] text-[var(--cf-text-faint)]">{row.symbol.source ?? labels.map}</span>
        </>
      );
      break;
    case "text": {
      const name = row.hit.path.slice(row.hit.path.lastIndexOf("/") + 1);
      body = (
        <>
          <FileGlyph path={row.hit.path} size={12} />
          <span className="min-w-0 flex-1 truncate text-[var(--cf-text-muted)]">
            <TextLine line={row.hit.line} query={row.query} />
          </span>
          <span className="shrink-0 font-mono text-[11px] text-[var(--cf-text-faint)]">
            {name}:{row.hit.line_no}
          </span>
        </>
      );
      break;
    }
    case "action":
      body = (
        <>
          <Zap size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
          <Highlighted text={row.action.label} hits={row.action.hits} className="min-w-0 flex-1 truncate text-[13px] text-[var(--cf-text)]" />
          {row.action.chord && <Kbd>{row.action.chord}</Kbd>}
        </>
      );
      break;
    case "line":
      body = (
        <>
          <Hash size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
          <span className="shrink-0 text-[13px] font-medium text-[var(--cf-text)]">{labels.goToLine(row.line)}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[var(--cf-text-faint)]">{labels.activePath}</span>
          <CornerDownLeft size={12} className="shrink-0 text-[var(--cf-text-faint)]" />
        </>
      );
      break;
    case "recent":
      body = (
        <>
          <History size={14} className="shrink-0 text-[var(--cf-text-faint)]" />
          <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--cf-text-muted)]">{row.query}</span>
        </>
      );
      break;
  }
  return (
    <button
      tabIndex={-1}
      role="option"
      aria-selected={active}
      data-active={active}
      onMouseMove={active ? undefined : onHover}
      onClick={(e) => onOpen(isModClick(e))}
      className={`mx-2 flex h-[34px] w-[calc(100%-1rem)] items-center gap-2.5 rounded-lg px-2.5 text-left ${
        active ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"
      }`}
    >
      {body}
    </button>
  );
});

/**
 * The file around the row's line, coloured by Monaco's own tokenizer (`colorize`, no editor
 * instance), the line marked and scrolled into view. The pane scrolls, both ways, through the whole
 * file (up to `PREVIEW_LINES` around the line), for more context than the first screen. Read and
 * coloured once per file (`textCache`, `htmlCache`), and only after the arrows settle for a moment,
 * so holding ↓ through a list does not read every file on the way.
 */
function Preview({ repoPath, path, line, mark, empty }: { repoPath: string; path: string; line: number; mark: boolean; empty: string }) {
  const [shown, setShown] = useState<{ path: string; line: number; start: number; html: string[] | null; plain: string[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      const cacheKey = `${repoPath}\u0000${path}`;
      let text = textCache.get(cacheKey);
      if (text === undefined) {
        try {
          text = await readFileText(repoPath, path);
        } catch {
          text = "";
        }
        textCache.set(cacheKey, text);
        if (textCache.size > TEXT_CACHE_MAX) textCache.delete(textCache.keys().next().value as string);
      }
      if (!live) return;
      const { start, lines } = previewWindow(text, line, PREVIEW_LINES / 2);
      const htmlKey = `${cacheKey}\u0000${start}\u0000${lines.length}`;
      let html = htmlCache.get(htmlKey);
      if (html === undefined) {
        html = null;
        const monaco = loader.__getMonacoInstance();
        if (monaco && text) {
          try {
            const out: string = await monaco.editor.colorize(lines.join("\n"), languageForPath(path), { tabSize: 2 });
            html = out.split(/<br\s*\/?>/);
          } catch {
            html = null;
          }
          htmlCache.set(htmlKey, html);
          if (htmlCache.size > TEXT_CACHE_MAX) htmlCache.delete(htmlCache.keys().next().value as string);
        }
      }
      if (live) setShown({ path, line, start, html, plain: lines });
    }, 60);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [repoPath, path, line]);

  // Each new file or line opens with its line a third of the way down, as the first screen did.
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box || !shown) return;
    const row = box.querySelector<HTMLElement>(`[data-line="${shown.line}"]`);
    box.scrollLeft = 0;
    box.scrollTop = row ? Math.max(0, row.offsetTop - box.clientHeight / 3) : 0;
  }, [shown]);

  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] px-3.5 text-[12px]">
        <FileGlyph path={path} size={12} />
        <span className="font-semibold text-[var(--cf-text)]">{name}</span>
        <span className="min-w-0 truncate text-[var(--cf-text-faint)]">{path}</span>
      </div>
      {!shown || shown.path !== path ? null : shown.plain.length === 0 || (shown.plain.length === 1 && !shown.plain[0]) ? (
        <p className="p-4 text-[12px] text-[var(--cf-text-faint)]">{empty}</p>
      ) : (
        <div ref={scrollRef} className="cf-se-code relative min-h-0 flex-1 overflow-auto py-2 font-mono text-[12px] leading-5">
          <div className="min-w-full w-max">
          {shown.plain.map((plain, i) => {
            const n = shown.start + i;
            const on = mark && n === line;
            return (
              <div
                key={n}
                data-line={n}
                className={`flex ${on ? "bg-[var(--cf-accent-soft)] shadow-[inset_2px_0_0_var(--cf-accent)]" : ""}`}
              >
                <span className={`w-11 shrink-0 select-none pr-3 text-right ${on ? "text-[var(--cf-text)]" : "text-[var(--cf-text-faint)]"}`}>{n}</span>
                {shown.html?.[i] !== undefined ? (
                  // Monaco's colorizer escapes the text it is given; what comes back is its own markup.
                  <span className="whitespace-pre" dangerouslySetInnerHTML={{ __html: shown.html[i] }} />
                ) : (
                  <span className="whitespace-pre text-[var(--cf-text)]">{plain}</span>
                )}
              </div>
            );
          })}
          </div>
        </div>
      )}
    </>
  );
}
