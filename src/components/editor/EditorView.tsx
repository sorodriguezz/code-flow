import { PanelSeam, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as monaco from "monaco-editor";
// Stated here as well as in `EditorPane`, because this view reaches Monaco directly (model lookups
// for the code snapshot, below) and does so from module scope's point of view *before* any pane has
// mounted. Idempotent — see the note in `monacoSetup`.
import "../../lib/monacoSetup";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  Bookmark,
  Bug,
  FileCode,
  Files,
  FileSearch,
  FolderInput,
  GitBranch,
  GitMerge,
  Keyboard,
  ListTree,
  Palette,
  Search,
  Tags,
} from "lucide-react";
import { FileTree, parentDir, type ExplorerCommand } from "./FileTree";
import { IconProfilePanel } from "./IconProfilePanel";
import { FilePalette } from "./FilePalette";
import { SearchEverywhere, type SearchEverywhereRequest } from "./SearchEverywhere";
import { CompareFilesModal } from "./CompareFilesModal";
import { useCompareStore } from "../../state/compareStore";
import { useEditorStatusStore } from "../../state/editorStatusStore";
import { mentionedPaths, setEditorContextProvider, type EditorContextPayload } from "../../lib/editorContext";
import { SearchPanel } from "./SearchPanel";
import { AnchorsPanel } from "./AnchorsPanel";
import { BookmarksPanel } from "./BookmarksPanel";
import { CodeSnapModal, type CodeSnapTarget } from "./CodeSnapModal";
import { DebugPanel } from "./DebugPanel";
import {
  clearFullDiffCache,
  EditorPane,
  type DiskAction,
  type OpenTab,
  type RevealRequest,
  type ViewMode,
} from "./EditorPane";
import { EditorStatusLine } from "./EditorStatusLine";
import { EditorBottomPanel } from "./EditorBottomPanel";
import { formatModel } from "./formatDocument";
import { ChangesPanel } from "../git/ChangesPanel";
import { fixWithEslintBeforeSave } from "./useEslint";
import { ConflictModalHost } from "../git/ConflictModalHost";
import { OutlinePanel } from "./OutlinePanel";
import { ConflictsPanel } from "./ConflictsPanel";
import { MODEL_SCHEME, modelPathFor, relPathFromModelUri } from "../../lib/editorModel";
import { setDefinitionContext } from "../../lib/goToDefinition";
import { syncClose, syncOpen, syncSave } from "../../lib/lsp/client";
import {
  closeAllInGroups,
  closePathsInGroup,
  closeGroupInGroups,
  closeTabInGroups,
  dropIntoSplit,
  moveTabInGroups,
  newGroup,
  openInGroups,
  retargetInGroups,
  splitGroups,
  togglePinInGroups,
  type EditorGroup,
} from "../../lib/editorGroups";
import { relativeInside } from "../../lib/folderPath";
import {
  copyIntoRepo,
  readEditorFile,
  statEditorFile,
  writeEditorFile,
  writeFileBytes,
  type DiskVersion,
} from "../../lib/tauri/commands";
import { freeScratchPath, isScratchPath, scratchName, scratchPath } from "../../lib/scratchTabs";
import { clearDrafts, readDrafts, updateDrafts, writeDrafts, type EditorDraft } from "../../lib/editorDrafts";
import {
  claimFromMain,
  dropStash,
  fileIslandRef,
  islandHolding,
  islandPaths,
  openInMainWindow,
  recallIsland,
  refreshStash,
  registerIslandHost,
  returnToMain,
  showInIsland,
  stashForIsland,
  takeReturns,
  useFileIslandStore,
  useIslandInbox,
} from "../../lib/editorIslands";
import { MAIN_LABEL, WINDOW } from "../../lib/windowIdentity";
import { onWindowMessage } from "../../lib/windowBus";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onWindowClosing } from "../../lib/windowClose";
import { useWindowStore } from "../../state/windowStore";
import {
  describePath,
  failedLoad,
  isChangedOnDisk,
  isUnmappable,
  isWritable,
  loadedFrom,
  sameLoadedState,
  sweepStep,
  type LoadedFile,
} from "../../lib/editorFiles";
import { notifyUnsavedChanged, registerUnsavedProvider, type UnsavedItem } from "../../lib/unsavedWork";
import { applyTextEdits, registerWorkspaceEditHost } from "../../lib/workspaceEdit";
import { formatWithPrettier, prettierCanFormat } from "../../lib/formatting";
import { useProblemsStore } from "../../state/problemsStore";
import { useEditorPanelStore } from "../../state/editorPanelStore";
import { useEditorFormatStore } from "../../state/editorFormatStore";
import { useLiveStore } from "../../state/liveStore";
import { useEditorDisplayStore } from "../../state/editorDisplayStore";
import { useRecentFilesStore } from "../../state/recentFilesStore";
import { applySaveRules, editorConfigFor, forgetEditorConfigs, saveRulesFor } from "../../lib/editorConfig";
import { VSCODE_SETTINGS_FILE, useVscodeSettingsStore, vscodeSettingsForFile, type FileEditorSettings } from "../../lib/vscodeSettings";
import { languageForPath } from "../../lib/monacoLanguage";
import { VSCODE_EXTENSIONS_FILE, forgetRecommendedServers } from "../../lib/vscodeExtensions";
import { isNotebookPath, registerNotebookHost } from "../../lib/notebook/host";
import { notebookActions } from "../../state/notebookStore";
import {
  editorAfterSwitch,
  isDirtyBuffer as isDirtyTab,
  parkedAfterSwitch,
  type ParkedEditor as ParkedEditorOf,
} from "../../lib/parkedEditors";
import { editorShape, recallEditor, rememberEditor, type RememberedEditor } from "../../lib/editorMemory";
import { onRepoFsChanged } from "../../lib/tauri/events";
import { isDiagramPath, openFileInDiagrams } from "../../lib/dbmlBridge";
import { sendToNotes } from "../../lib/notesBridge";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { useActiveScheme, useThemeStore } from "../../state/themeStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useRepoStore } from "../../state/repoStore";
import { useUiStore, useViewShown } from "../../state/uiStore";
import { addressLabel, openInBrowserWindow } from "../../lib/webPreview";
import { previewFileUrl } from "../../lib/tauri/browserCommands";
import { useDebugStore, normalizePath } from "../../state/debugStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { useBookmarkStore } from "../../state/bookmarkStore";
import { useEditorCommandStore } from "../../state/editorCommandStore";
import type { TabDrag, TabDropTarget } from "../../state/tabDragStore";
import { useTreeDragStore } from "../../state/treeDragStore";
import { chooseAction, confirmAction } from "../../state/confirmStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";
import { ActiveMarker, ActivePill } from "../common/ActivePill";
import { ResizeHandle } from "../common/ResizeHandle";
import { EmptyState } from "../common/EmptyState";
import { Tooltip } from "../common/Tooltip";
import { iconButtonClass, Kbd } from "../common/Button";
import { explorerClass, inspectorClass } from "../common/recipes";
import { useT } from "../../state/languageStore";
import { useShortcutChord } from "../../lib/useShortcutHint";
import type { ShortcutId } from "../../lib/shortcuts";
import { elementAtDropPoint } from "../../lib/useImageDrop";
import type { FileDiffInfo, Project } from "../../types/domain";

/**
 * How long after the last keystroke the unsaved buffers are journalled.
 *
 * Generous on purpose. This is crash recovery, not autosave: nobody is waiting on the write,
 * and the cost of losing the last two seconds of typing to a force-quit is nothing next to the
 * cost of a SQLite round trip per keystroke.
 */
const DRAFT_DEBOUNCE_MS = 2000;

const TREE_MIN = 200;
const TREE_MAX = 480;
/** The docked Changes panel. Wider floor than the file tree: its rows carry a status letter, a
 * path and three action buttons, and the commit box under them has to fit a message. */
const CHANGES_MIN = 240;
const CHANGES_MAX = 560;
/** The Problems / results panel under the groups: a few rows at least, and never more than the
 *  code it sits under could spare. */
const PANEL_MIN = 96;
const PANEL_MAX = 640;
/** The shut dock: one 28px button with a little air — the same width as the activity rail on the
 * other side of the code, so the two edges of the editor read as a pair. */
const RAIL_W = 40;

/** What the right-hand dock can show — one at a time, like the side bar on the left. */
type RightPanel = "changes" | "outline" | "conflicts";

/** What the column beside the rail can show — one panel at a time, the way VS Code's side bar does. */
type SidePanel = "files" | "search" | "anchors" | "bookmarks" | "debug" | "icons";

/**
 * An activity-rail button. At rest it is the shared icon button; the selected one hands its fill to
 * the `ActivePill` behind it, which is what slides between the five instead of blinking — so it
 * keeps only the accent ink, and the pill is the whole of its background.
 */
function railButtonClass(selected: boolean): string {
  return selected
    ? "relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--cf-accent)]"
    : iconButtonClass({ size: "md", className: "relative" });
}
const GROUP_MAX = 2000;
/** Matches the `w-px` on `ResizeHandle`, which the even-split maths has to account for. */
const HANDLE_WIDTH = 1;
/**
 * Hard floor on a group's width — the bug this fixes was worth the constant.
 *
 * A pane's tab strip can shrink to nothing, but the toolbar beside it (split, close group, save)
 * cannot: it's `shrink-0`, so once the pane is narrower than the toolbar the buttons overflow and
 * get clipped by the pane's own `overflow-hidden`. Splitting a few times used to produce panes
 * you could no longer split *or close* — the controls were still there, just painted outside the
 * box. Below this width the row scrolls horizontally instead, which keeps every control reachable
 * however many times you split.
 */
const GROUP_MIN = 320;

/**
 * The shortest a stacked pane gets.
 *
 * Its width twin above is about controls being reachable; this one is about the pane still being an
 * editor: a tab strip, the breadcrumb under it, and enough lines left over to read. Below that a
 * split is a worse way of showing nothing.
 */
const ROW_MIN = 140;

/** A tab for a file whose text is still on its way. */
function loadingTab(path: string, preview: boolean): OpenTab {
  return {
    path,
    content: "",
    originalContent: "",
    loading: true,
    viewMode: "code",
    preview,
    compare: null,
    version: null,
    notice: null,
    readOnly: null,
    encoding: null,
    diskChanged: false,
    diskText: null,
  };
}

/**
 * A remembered editor (`lib/editorMemory`) as the editor to show: every tab loading, to be read
 * again from disk — the effect keyed on `restoredParked` does the reading.
 */
function editorFromMemory(memory: RememberedEditor): { tabs: OpenTab[]; groups: EditorGroup[]; activeGroupId: string } {
  return {
    tabs: memory.tabs.map((tab) => ({ ...loadingTab(tab.path, tab.preview), viewMode: tab.viewMode as OpenTab["viewMode"] })),
    groups: memory.groups,
    activeGroupId: memory.activeGroupId,
  };
}

/**
 * A read laid over a tab: the buffer becomes what is on disk and every mark of a difference goes. A
 * diff that was comparing the buffer against the disk falls back to the code — there is nothing
 * left between the two to show.
 */
function withLoaded(tab: OpenTab, loaded: LoadedFile): OpenTab {
  return {
    ...tab,
    content: loaded.content,
    originalContent: loaded.content,
    version: loaded.version,
    notice: loaded.notice,
    readOnly: loaded.readOnly,
    encoding: loaded.encoding,
    loading: false,
    diskChanged: false,
    diskText: null,
    viewMode: tab.diskText !== null && tab.viewMode === "diff" ? "code" : tab.viewMode,
  };
}

/**
 * A project's editor, set aside when the window moved to another project with unsaved tabs in it —
 * see `lib/parkedEditors` for the rules.
 *
 * Switching projects used to empty the editor outright — dirty buffers included, without a word, and
 * with the draft journal's pending write cancelled by the same switch. The switch cannot be refused
 * from here: it arrives from the sidebar, the palette, a shortcut, a PR link, a workspace change, all
 * through the workspace store. So nothing is thrown away when it happens. The tabs are parked, exactly
 * as they were, the journal is written at once, and the user is asked right after: save them all,
 * discard them, or cancel — which takes the window back to where the work is, and the parked editor
 * comes back with it, groups, splits and undo history intact.
 */
type ParkedEditor = ParkedEditorOf<OpenTab, Project>;

/**
 * How a save went. `conflict`: the file changed on disk since it was read, and nothing was written.
 * `skipped`: not a writable buffer — a notice, read-only text, a tab still loading.
 */
type SaveOutcome = "saved" | "clean" | "conflict" | "failed" | "skipped";

/**
 * Writes a window's unsaved buffers into the repository's crash journal.
 *
 * One row per repository, and since floating editors (`lib/editorIslands`) it can have two writers:
 * the main window and a floating window holding one of the repository's files. Each replaces only
 * what it owns. A floating editor owns its one file; the main window owns everything but the files
 * floating editors hold — and while none does, it writes the row whole, as it always has, with no
 * read in front of the write.
 */
function journalDrafts(
  islandPath: string | null,
  repoPath: string,
  projectId: string,
  drafts: EditorDraft[],
): Promise<void> {
  if (islandPath !== null) return updateDrafts(repoPath, (path) => path !== islandPath, drafts);
  const held = islandPaths(projectId);
  return held.size > 0 ? updateDrafts(repoPath, (path) => held.has(path), drafts) : writeDrafts(repoPath, drafts);
}

/** Where a floating editor opens when a tab is let go at `screen`: its title bar under the pointer,
 *  kept on the screen this window is on when that is where the pointer was. */
function islandPlacement(screen: { x: number; y: number }): { x: number; y: number } {
  const x = screen.x - 160;
  const y = screen.y - 22;
  const display = window.screen as Screen & { availLeft?: number; availTop?: number };
  const left = display.availLeft ?? 0;
  const top = display.availTop ?? 0;
  const inside =
    screen.x >= left && screen.x < left + display.availWidth && screen.y >= top && screen.y < top + display.availHeight;
  if (!inside) return { x, y };
  // The window's own default size (`open_satellite`), so the whole of it lands on the screen.
  return {
    x: Math.max(left, Math.min(x, left + display.availWidth - 820)),
    y: Math.max(top, Math.min(y, top + display.availHeight - 600)),
  };
}

/**
 * The Editor — and, with `island`, the whole of a floating editor window (`SatelliteApp`'s
 * `FileWindow`): one file torn out of the main window, with no explorer, no rail and no docks
 * around it. The island's file arrives from the main window (`claimFromMain`) and goes back to it
 * when the window closes; anything else it is asked to open is opened in the main window. See
 * `lib/editorIslands` for why it moves rather than being copied.
 */
export function EditorView({ island }: { island?: { path: string } } = {}) {
  /** The file a floating editor holds, or `null` for the Editor everywhere else. */
  const islandPath = island?.path ?? null;
  /** Whether this editor can tear a tab off into a floating window: only the main window's, which
   *  is the one the floating windows hand their files back to. */
  const canDetach = islandPath === null && WINDOW.main;
  const t = useT();
  const chord = useShortcutChord();
  /** A registry chord as a key cap, for a tooltip's trailing slot — `undefined` when unbound. */
  const keyCap = (id: ShortcutId) => {
    const keys = chord(id);
    return keys ? <Kbd>{keys}</Kbd> : undefined;
  };
  const project = useWorkspaceStore((s) => s.activeProject());
  const status = useRepoStore((s) => s.status);
  const { changedPaths, changedDirs } = useMemo(() => {
    const map = new Map<string, string>();
    if (status) {
      // Untracked/unstaged first, then staged overwrites — an already-staged edit that's
      // since changed further should show its current (unstaged) status, not the stale one.
      for (const e of status.untracked) map.set(e.path, e.status);
      for (const e of status.unstaged) map.set(e.path, e.status);
      for (const e of status.staged) if (!map.has(e.path)) map.set(e.path, e.status);
    }
    // Every ancestor directory of a changed path, walked once here rather than rediscovered by
    // each directory row. The tree used to answer "does anything inside me differ?" by spreading
    // this map's keys into an array and scanning it — per directory row, per render — which on a
    // repo with a few hundred changed files was the most expensive thing the explorer did.
    const dirs = new Set<string>();
    for (const path of map.keys()) {
      let cut = path.lastIndexOf("/");
      while (cut > 0) {
        const dir = path.slice(0, cut);
        // Everything above an ancestor already in the set is in it too — the walk that put it
        // there went all the way up.
        if (dirs.has(dir)) break;
        dirs.add(dir);
        cut = dir.lastIndexOf("/");
      }
    }
    return { changedPaths: map, changedDirs: dirs };
  }, [status]);
  const resolved = useThemeStore((s) => s.resolved);
  const monacoTheme = useThemeStore((s) => s.monacoTheme);
  // The scheme Monaco is painting with, as data rather than as its registered name — the code
  // snapshot renders tokens itself and needs the palette, not the id.
  const activeCodeTheme = useActiveScheme();
  const workingDiff = useRepoStore((s) => s.workingDiff);
  const stagedDiff = useRepoStore((s) => s.stagedDiff);
  const activeView = useUiStore((s) => s.activeView);
  const pendingEditorPath = useUiStore((s) => s.pendingEditorPath);
  const pendingEditorLine = useUiStore((s) => s.pendingEditorLine);
  const clearPendingEditorPath = useUiStore((s) => s.clearPendingEditorPath);
  const pendingWebPage = useUiStore((s) => s.pendingWebPage);
  const clearPendingWebPage = useUiStore((s) => s.clearPendingWebPage);
  const panelHeight = useLayoutStore((s) => s.sizes.editorPanelHeight);
  // The three sized columns, for `ResizeHandle`'s `live`: a drag writes their size here and reaches
  // the store — and so a render of this component — once, when it ends.
  const treeColRef = useRef<HTMLDivElement>(null);
  const panelBoxRef = useRef<HTMLDivElement>(null);
  const changesColRef = useRef<HTMLDivElement>(null);
  const panelOpen = useEditorPanelStore((s) => s.open);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  /** Files with something uncommitted, counted the way the Changes tab counts them — one per
   * path, however many lists it appears in. Shown on the toggle so a closed panel still says
   * there's something in it. */
  const uncommittedCount = useMemo(() => {
    if (!status) return 0;
    const paths = new Set<string>();
    for (const list of [status.staged, status.unstaged, status.untracked, status.conflicted]) {
      for (const entry of list) paths.add(entry.path);
    }
    return paths.size;
  }, [status]);

  /**
   * What this editor starts as: the repository's remembered editor when there is one (see
   * `lib/editorMemory`), or nothing open. Mounting is not only the app starting — a workspace switch
   * unmounts every repository view for a moment (`App`), and this is how the editor survives that.
   * A floating editor holds the one file it was handed, never a remembered set.
   */
  const [initialEditor] = useState(() => {
    const memory = islandPath === null ? recallEditor(project?.local_path) : undefined;
    return memory ? editorFromMemory(memory) : null;
  });
  /** Every open file, once, however many groups are showing it. */
  const [tabs, setTabs] = useState<OpenTab[]>(() => initialEditor?.tabs ?? []);
  const [groups, setGroups] = useState<EditorGroup[]>(() => initialEditor?.groups ?? [newGroup()]);
  const [activeGroupId, setActiveGroupId] = useState<string>(() => initialEditor?.activeGroupId ?? groups[0].id);
  const [saving, setSaving] = useState(false);
  /** Editors set aside in projects this window has left with unsaved tabs — see `ParkedEditor`.
   *  Keyed by the project's local path, the key the draft journal files them under too. */
  const [parked, setParked] = useState<Record<string, ParkedEditor>>({});
  /** A project just left with unsaved tabs, waiting for the question the switch owes the user. */
  const [leaving, setLeaving] = useState<{ repoPath: string; to: string | null } | null>(null);
  /** Bumped when a parked or remembered editor comes back — see the effect that re-reads its
   *  unfinished tabs. Starts at 1 when the editor mounted with a remembered one. */
  const [restoredParked, setRestoredParked] = useState(() => (initialEditor ? 1 : 0));
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** The palette opened as «Abrir reciente»: the files last opened here, only. */
  const [paletteRecent, setPaletteRecent] = useState(false);
  /** «Buscar en todo» and the tab it opens on: ⇧⇧ the whole of it, ⌘P files, ⌘T symbols. */
  const [everywhere, setEverywhere] = useState<SearchEverywhereRequest | null>(null);
  const openEverywhere = useCallback(
    (tab: SearchEverywhereRequest["tab"]) => setEverywhere((current) => ({ tab, nonce: (current?.nonce ?? 0) + 1 })),
    [],
  );
  const comparePair = useCompareStore((s) => s.pair);
  /** Files whose last tab was closed, newest last — what ⌘⇧T opens again. Session-only, per window,
   *  and capped: nobody reopens the thirtieth tab back. Per repository — the editor stays mounted
   *  across a repo switch, and a path closed in one is not a tab of the next. */
  const closedRef = useRef<Record<string, string[]>>({});
  const [sidePanel, setSidePanel] = useState<SidePanel>("files");
  /**
   * Whether the panel column is put away — the activity bar's own gesture in VS Code (user ask,
   * 2026-10-03): pressing the icon of the panel that is open closes the column and gives its width
   * to the code, and pressing any icon brings it back showing that panel.
   *
   * Hidden rather than unmounted, so the tree comes back with the folders that were open and the
   * search with what it had found — the column is only out of sight. Session-only, like `sidePanel`.
   */
  const [sideHidden, setSideHidden] = useState(false);
  /** Counts the times a panel of that column was asked for, so it shows even where it had folded. */
  const [sideAsked, setSideAsked] = useState(0);
  /** Every road to a panel that is not the rail's own toggle — a shortcut, "reveal in explorer", the
   *  tree's commands — has to open the column as well, or it would switch a panel nobody can see. */
  const showSidePanel = useCallback((panel: SidePanel) => {
    setSidePanel(panel);
    setSideHidden(false);
    setSideAsked((n) => n + 1);
  }, []);
  // A service's debug session stopped at a breakpoint (`debugStore.wantsPanel`): the Debug panel
  // comes up beside the line, with the stack and the variables.
  const debugWantsPanel = useDebugStore((s) => s.wantsPanel);
  useEffect(() => {
    if (!debugWantsPanel) return;
    useDebugStore.getState().clearPanelRequest();
    showSidePanel("debug");
  }, [debugWantsPanel, showSidePanel]);
  /** The panel open on the right — Changes, Outline or Conflicts — or none. Closed by default and
   * session-only: each is a mode you step into, not a layout preference — the editor's resting
   * state is code. */
  const [rightPanel, setRightPanel] = useState<RightPanel | null>(null);
  // The two columns beside the code, given the room there is (`FitArea`): in a narrow one they fold,
  // and the rail that already opens them opens them over the code instead.
  const treeFold = useCollapsiblePanel("editorTreeWidth", !sideHidden, sideAsked);
  const rightFold = useCollapsiblePanel("editorChangesWidth", rightPanel !== null, rightPanel);
  /** Git has something half done, or files in conflict: the Conflicts button is on the rail. */
  const conflictCount = useRepoStore((s) => s.conflicts.length);
  const conflictsActive = useRepoStore((s) => s.conflicts.length > 0 || s.operation !== null);
  useEffect(() => {
    if (!conflictsActive) setRightPanel((panel) => (panel === "conflicts" ? null : panel));
  }, [conflictsActive]);
  /** The snapshot being composed, or `null` when the dialog is closed. */
  const [codeSnap, setCodeSnap] = useState<CodeSnapTarget | null>(null);
  /** Which group should jump where. Scoped to a group because "go to this search hit" means the
   * pane the user is working in, not every pane that happens to have the file open. */
  const [reveal, setReveal] = useState<{ groupId: string; request: RevealRequest } | null>(null);
  const revealNonce = useRef(0);
  /** A keybinding aimed at the explorer, on its way down to `FileTree` — same shape and same
   * reason as `reveal` above: the tree owns the focused row, so the request has to reach it. */
  const [explorerCommand, setExplorerCommand] = useState<{
    command: ExplorerCommand;
    nonce: number;
    path?: string;
  } | null>(null);
  const [tabSelectionVersion, setTabSelectionVersion] = useState(0);
  /** The folder a drag out of Finder/Explorer is currently hovering, or `null` when there is no
   * drop in flight over the editor. `""` is the project root. */
  const [dropDir, setDropDir] = useState<string | null>(null);
  /** Width of every group but the last, which flexes. Session-only: a split is a transient
   * arrangement, not a setting. */
  const [groupWidths, setGroupWidths] = useState<number[]>([]);
  /** Heights inside each column, keyed by column id: one entry per group except the last, which
   *  takes what is left. The row-wise twin of `groupWidths`. */
  const [groupHeights, setGroupHeights] = useState<Record<string, number[]>>({});
  const groupsRowRef = useRef<HTMLDivElement>(null);
  /** The focused pane's "capture a snapshot" function, re-registered whenever focus moves, so
   * the keyboard shortcut reaches the group the user is looking at even from outside the code. */
  const captureRef = useRef<(() => void) | null>(null);
  /** Same idea for "bookmark the line the caret is on" — only the pane holding the caret can. */
  const bookmarkToggleRef = useRef<(() => void) | null>(null);
  /** And for "go to the next/previous change": the hunks belong to the file, but the peek that shows
   *  one belongs to a pane, and two splits on the same file can be parked on different hunks. */
  const changeNavRef = useRef<((delta: number) => void) | null>(null);

  // Assigned during render, not in an effect: the callbacks below read them to decide what to do
  // *now*, and a ref that lagged a render would act on the previous tab or group.
  const tabsRef = useRef<OpenTab[]>(tabs);
  tabsRef.current = tabs;
  const groupsRef = useRef<EditorGroup[]>(groups);
  groupsRef.current = groups;
  const activeGroupIdRef = useRef(activeGroupId);
  activeGroupIdRef.current = activeGroupId;
  // Read by the tab commands, which arrive from the shortcut registry rather than from a listener
  // this component re-registers whenever the visible view changes.
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  // On screen is another question than being worked in: the editor may be beside another app.
  const onScreen = useViewShown("editor");
  const onScreenRef = useRef(onScreen);
  onScreenRef.current = onScreen;
  // Read by the file-drop listener, which is registered once and must not be torn down and
  // re-registered every time the open project changes.
  const projectRef = useRef(project);
  projectRef.current = project;
  const parkedRef = useRef(parked);
  parkedRef.current = parked;
  /**
   * The save in flight per path. A second ⌘S before the first has answered carried the version the
   * first one was about to replace, and the backend — rightly — refused it as a file changed on disk:
   * by our own hand. Saves of one file now queue behind each other, and the disk sweep leaves a file
   * alone while one is running.
   */
  const savesInFlight = useRef(new Map<string, Promise<SaveOutcome>>());
  /** Set once the user chose to quit without saving: the journal is cleared then, and nothing may
   *  write it again in the moment before the process ends. */
  const discardedRef = useRef(false);
  /** Numbers this view's own requests to the explorer, which share a channel with the keybinding
   * store's — see the guard in `FileTree`. */
  const dropNonce = useRef(0);

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) ?? groups[0],
    [groups, activeGroupId],
  );
  const activePath = activeGroup?.activePath ?? null;
  // The file in front is the most recent one opened — what «Abrir reciente» and ⌘P list first.
  useEffect(() => {
    if (project && activePath && !isScratchPath(activePath)) useRecentFilesStore.getState().touch(project.local_path, activePath);
  }, [project, activePath]);
  const activeTab = useMemo(() => tabs.find((tab) => tab.path === activePath) ?? null, [tabs, activePath]);
  const activeContent = activeTab?.content ?? "";

  /**
   * Every open file whose buffer has drifted from disk, as `{ path, content }`.
   *
   * The project search greps disk and this editor has no autosave, so between typing a word and
   * pressing save there is a window where the file the user is looking at is the one file the
   * search describes wrongly — at line numbers that have already moved. `SearchPanel` closes that
   * window by matching these itself and letting them override the backend's hits for the same path.
   *
   * This re-identifies on every keystroke, which is exactly why it is handed down as *data* and
   * never as a refresh trigger: the panel folds it into a `useMemo`, never into the effect that
   * calls `searchRepo`. Clean tabs are left out on purpose — for those, disk *is* the buffer, and
   * matching them here would re-scan every open file to arrive at the answer the backend just gave.
   */
  const dirtyBuffers = useMemo(
    () =>
      tabs
        // Not a scratch tab (`lib/scratchTabs`): it is no file of the project, so it is nothing the
        // project search describes, and nothing the drafts journal below could restore — a draft is
        // offered back only against the file it belongs to.
        .filter((tab) => !tab.loading && tab.content !== tab.originalContent && !isScratchPath(tab.path))
        .map((tab) => ({ path: tab.path, content: tab.content })),
    [tabs],
  );

  // `useT()` hands back a fresh function every render; callbacks that only need it to
  // build a message read it through this ref instead of taking it as a dependency and
  // re-identifying (and re-subscribing their listeners) on every keystroke.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  });

  /**
   * The crash-recovery journal for unsaved buffers.
   *
   * Debounced, and deliberately generously: this exists so a force-quit after a hang costs nothing,
   * not so every keystroke reaches SQLite. `DRAFT_DEBOUNCE_MS` after the last edit the whole dirty
   * set is written as one row — a write nobody is waiting on, which is why it is fire-and-forget.
   *
   * Note what is written: every dirty buffer, every time. A file that has just been saved is no
   * longer dirty, so it leaves the list on the next write and stops being offered back — which is
   * the only correct way to express "this one is done" in a whole-list row.
   */
  useEffect(() => {
    if (!project) return;
    const repoPath = project.local_path;
    const projectId = project.id;
    const id = window.setTimeout(() => {
      if (discardedRef.current) return;
      void journalDrafts(
        islandPath,
        repoPath,
        projectId,
        dirtyBuffers.map((buffer) => ({ path: buffer.path, content: buffer.content, at: Date.now() })),
      );
    }, DRAFT_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [project, dirtyBuffers, islandPath]);


  const activeAbsolutePath = useMemo(
    () => (project && activePath ? normalizePath(`${project.local_path}/${activePath}`) : null),
    [project, activePath],
  );
  const debugStatus = useDebugStore((s) => s.status);

  /**
   * Same "unstaged wins, else staged" priority as the file tree's own indicator, so the gutter/minimap
   * markers always match whatever status letter that file is showing there.
   *
   * It now says *which* side it found the file on, because the change peek has to: the same panel means
   * "stage this" over a working hunk and "unstage this" over a staged one, and offering to discard a
   * staged hunk would be two operations behind one button with a scope nobody can predict. Returning
   * the merged answer without saying where it came from is what made that unanswerable.
   *
   * `side` asks for one side only, for the peek: it can be reading a hunk on the side the gutter is not
   * showing, right after staging it from a file that still has unstaged changes.
   */
  const fileDiffFor = useCallback(
    (path: string, side?: "working" | "staged"): { file: FileDiffInfo; staged: boolean } | undefined => {
      const working = side === "staged" ? undefined : workingDiff.find((f) => (f.new_path ?? f.old_path) === path);
      if (working) return { file: working, staged: false };
      if (side === "working") return undefined;
      const staged = stagedDiff.find((f) => (f.new_path ?? f.old_path) === path);
      return staged ? { file: staged, staged: true } : undefined;
    },
    [workingDiff, stagedDiff],
  );

  const patchTab = useCallback((path: string, patch: Partial<OpenTab>) => {
    setTabs((prev) => prev.map((tab) => (tab.path === path ? { ...tab, ...patch } : tab)));
  }, []);

  /** A keystroke in a pane. Refused for a tab that is not a writable buffer — read-only text is
   *  read-only in Monaco too, so this is the backstop, not the gate. */
  const changeTab = useCallback((path: string, value: string) => {
    setTabs((prev) =>
      prev.map((tab) => (tab.path === path && isWritable(tab) ? { ...tab, content: value, preview: false } : tab)),
    );
  }, []);

  /**
   * Reads a file into its tab — what opening one does, and what a parked editor coming back does for
   * a tab it left in the middle of a read.
   *
   * What came back decides what the tab is: text to edit, or a notice — an error, a binary file, an
   * image, a file too large — with no buffer in it. An unreadable file used to open as an editable tab
   * *holding the error message*, one keystroke and a ⌘S away from writing that message over the file
   * it could not read.
   */
  const readInto = useCallback(async (path: string) => {
    const current = projectRef.current;
    if (!current) return;
    let loaded: LoadedFile;
    try {
      loaded = loadedFrom(await readEditorFile(current.local_path, path));
    } catch (e) {
      loaded = failedLoad(e);
    }
    // Another project's tab of the same name is not this file.
    if (projectRef.current?.local_path !== current.local_path) return;
    // Only over a tab still waiting for it. Two reads of one file can be in flight — a remembered
    // editor coming back starts one, and the draft journal restoring that same file waits on its
    // own (see below) — and the slower one must not land over a draft already laid on the first.
    setTabs((prev) => prev.map((tab) => (tab.path === path && tab.loading ? withLoaded(tab, loaded) : tab)));
  }, []);

  const openFile = useCallback(
    async (path: string, opts?: { pin?: boolean; groupId?: string }) => {
      if (!project) return;
      // A floating editor holds its one file. Anything else it is asked for — a go-to-definition
      // into another file, above all — opens where every other file is: the main window.
      if (islandPath !== null && path !== islandPath) {
        openInMainWindow(project.id, path);
        return;
      }
      // And the main window does not open a second copy of a file a floating editor holds: that
      // window comes forward instead, the way a rail icon whose app is elsewhere does.
      if (islandPath === null) {
        const holder = islandHolding(project.id, path);
        if (holder !== null) {
          showInIsland(holder);
          return;
        }
      }
      const pin = opts?.pin ?? false;
      const targetId = opts?.groupId ?? activeGroupIdRef.current;
      const alreadyOpen = tabsRef.current.some((tab) => tab.path === path);
      // A scratch buffer that has been closed is gone — there is no file to read it back from, so
      // a bookmark or a stale link aimed at one opens nothing rather than an error tab.
      if (isScratchPath(path) && !alreadyOpen) return;

      const outcome = openInGroups(groupsRef.current, targetId, path, pin, (p) =>
        Boolean(tabsRef.current.find((tab) => tab.path === p)?.preview),
      );
      setGroups(outcome.groups);
      setActiveGroupId(targetId);

      setTabs((prev) => {
        // An evicted preview only leaves the registry if no other group was showing it too.
        const kept = outcome.evictedFully ? prev.filter((tab) => tab.path !== outcome.evicted) : prev;
        if (alreadyOpen) return pin ? kept.map((tab) => (tab.path === path ? { ...tab, preview: false } : tab)) : kept;
        return [...kept, loadingTab(path, !pin)];
      });
      if (alreadyOpen) return;
      await readInto(path);
    },
    [project, readInto, islandPath],
  );

  /**
   * Opens `content` in a tab that is no file of the project — see `lib/scratchTabs`. Where the
   * explorer's "Generate Tree" puts its text.
   *
   * Pinned, never a preview: it is something the user asked to read, and a preview tab is recycled by
   * the next single click in the tree — which would take the only copy of the text with it. Asked for
   * the same name again, it refreshes that tab if the user has not typed in it, and opens a numbered
   * one beside it if they have.
   */
  const openScratch = useCallback((name: string, content: string) => {
    const targetId = activeGroupIdRef.current;
    const reusable = tabsRef.current.some(
      (tab) => tab.path === scratchPath(name) && tab.content === tab.originalContent,
    );
    const path = reusable
      ? scratchPath(name)
      : freeScratchPath(name, (candidate) => tabsRef.current.some((tab) => tab.path === candidate));
    const outcome = openInGroups(groupsRef.current, targetId, path, true, () => false);
    setGroups(outcome.groups);
    setActiveGroupId(targetId);
    const fresh: OpenTab = { ...loadingTab(path, false), content, originalContent: content, loading: false };
    setTabs((prev) =>
      prev.some((tab) => tab.path === path)
        ? prev.map((tab) => (tab.path === path ? fresh : tab))
        : [...prev, fresh],
    );
  }, []);

  /**
   * A blank tab to write in — a double-click on a group with nothing open, as in VS Code. A scratch
   * buffer like the one above: nothing exists on disk until ⌘S asks where it goes (`saveScratchAs`),
   * and the cursor is in it at once.
   */
  const newUntitled = useCallback((groupId: string) => {
    const path = freeScratchPath(tRef.current("editor.untitled"), (candidate) => tabsRef.current.some((tab) => tab.path === candidate));
    const outcome = openInGroups(groupsRef.current, groupId, path, true, () => false);
    setGroups(outcome.groups);
    setActiveGroupId(groupId);
    setTabs((prev) => [...prev, { ...loadingTab(path, false), content: "", originalContent: "", loading: false }]);
    revealNonce.current += 1;
    setReveal({ groupId, request: { path, line: 1, column: 1, nonce: revealNonce.current } });
  }, []);

  /**
   * A page in a tab of its own — the user's dev server, a file of the repository as a browser draws
   * it (`lib/webPreview`). A scratch tab like the two above, holding a `web` notice instead of text:
   * nothing to save, nothing on disk, gone when closed. The same address asked for again brings its
   * tab forward rather than opening a second one.
   */
  const openWeb = useCallback((url: string, name?: string) => {
    const targetId = activeGroupIdRef.current;
    const existing = tabsRef.current.find((tab) => tab.notice?.kind === "web" && tab.notice.url === url);
    const path = existing
      ? existing.path
      : freeScratchPath(name ?? addressLabel(url), (candidate) => tabsRef.current.some((tab) => tab.path === candidate));
    const outcome = openInGroups(groupsRef.current, targetId, path, true, () => false);
    setGroups(outcome.groups);
    setActiveGroupId(targetId);
    if (existing) return;
    setTabs((prev) => [...prev, { ...loadingTab(path, false), loading: false, notice: { kind: "web", url } }]);
  }, []);

  /**
   * A web tab's address bar went somewhere else: the tab now holds that address, and is named after
   * it — a scratch tab's path is its name, so the path changes, in the registry and in every group
   * showing it, the way a file's does when the explorer moves it (`handlePathMoved`).
   */
  const navigateWeb = useCallback((path: string, url: string) => {
    const next = freeScratchPath(addressLabel(url), (candidate) => candidate !== path && tabsRef.current.some((tab) => tab.path === candidate));
    setTabs((prev) => prev.map((tab) => (tab.path === path && tab.notice?.kind === "web" ? { ...tab, path: next, notice: { kind: "web", url } } : tab)));
    if (next === path) return;
    const rename = (p: string) => (p === path ? next : p);
    setGroups((prev) => prev.map((g) => ({ ...g, paths: g.paths.map(rename), activePath: g.activePath ? rename(g.activePath) : null })));
  }, []);

  /** The explorer's «Preview in browser»: the file (or a built site's folder) served and opened. */
  const previewInBrowser = useCallback(
    (path: string) => {
      const repoPath = projectRef.current?.local_path;
      if (!repoPath) return;
      void previewFileUrl(repoPath, path)
        .then((url) => openWeb(url, path.split("/").pop() || path))
        .catch((e: unknown) => pushErrorToast(String(e)));
    },
    [openWeb],
  );

  /** Keep the group refs current when another operation can run before React renders. */
  const commitGroups = useCallback((next: EditorGroup[], focusId = activeGroupIdRef.current) => {
    groupsRef.current = next;
    setGroups(next);
    const id = next.find((group) => group.id === focusId)?.id ?? next[0].id;
    if (id !== activeGroupIdRef.current) {
      activeGroupIdRef.current = id;
      setActiveGroupId(id);
    }
  }, []);

  /** Let the Explorer follow explicit tab selections and closes. */
  const commitTabSelection = useCallback((next: EditorGroup[], focusId?: string) => {
    commitGroups(next, focusId);
    setTabSelectionVersion((version) => version + 1);
  }, [commitGroups]);

  const setGroupActive = useCallback((groupId: string, path: string) => {
    const current = groupsRef.current;
    if (!current.some((group) => group.id === groupId && group.paths.includes(path))) return;
    const next = current.map((group) => (
      group.id === groupId && group.activePath !== path ? { ...group, activePath: path } : group
    ));
    commitTabSelection(next, groupId);
  }, [commitTabSelection]);

  const focusGroup = useCallback((groupId: string) => {
    if (activeGroupIdRef.current !== groupId) commitTabSelection(groupsRef.current, groupId);
  }, [commitTabSelection]);

  const closeTab = useCallback(async (groupId: string, path: string) => {
    const tab = tabsRef.current.find((item) => item.path === path);
    if (!tab) return;
    // Only the *last* view of a file is a real close — shutting one of two panes onto the same
    // buffer loses nothing, so it has no business asking.
    const viewCount = groupsRef.current.filter((g) => g.paths.includes(path)).length;
    if (viewCount <= 1 && tab.content !== tab.originalContent) {
      const ok = await confirmAction(
        tRef.current("editor.closeDirtyConfirm", { name: path.split("/").pop() ?? path }),
        true,
      );
      if (!ok) return;
    }
    // Closing a notebook stops its kernel (see the effect over `notebookPaths`), and one that is
    // still running something is asked about first.
    const repoPath = projectRef.current?.local_path;
    if (viewCount <= 1 && repoPath && isNotebookPath(path) && notebookActions.isBusy(repoPath, path)) {
      const ok = await confirmAction(
        tRef.current("notebook.closeBusyConfirm", { name: path.split("/").pop() ?? path }),
        true,
      );
      if (!ok) return;
    }
    // Re-read after the (awaited) confirm — groups can have moved on while the modal was up.
    const next = closeTabInGroups(groupsRef.current, groupId, path);
    if (next === groupsRef.current) return;
    commitTabSelection(next);
    // Out of every group means out of the registry — which is also what disposes its model.
    if (!next.some((g) => g.paths.includes(path))) {
      setTabs((prev) => prev.filter((item) => item.path !== path));
      if (!isScratchPath(path) && repoPath) {
        closedRef.current[repoPath] = [...(closedRef.current[repoPath] ?? []).filter((p) => p !== path), path].slice(-30);
      }
    }
  }, [commitTabSelection]);

  /**
   * Where a dragged tab lands.
   *
   * Three gestures, one handler, because the drag is one gesture and only the *aim* differs:
   * along its own strip is a reorder, onto another strip or the middle of a pane is a move, and
   * onto an **edge** is a split — the file opens beside or under what you aimed at. See `edgeOf`
   * in `EditorTabs` for how the bands are cut, and `dropIntoSplit` for the arithmetic.
   */
  const dropTab = useCallback((payload: TabDrag, target: TabDropTarget) => {
    const outcome =
      target.zone === "strip" || target.zone === "body"
        ? moveTabInGroups(groupsRef.current, payload, target.groupId, target.index)
        : dropIntoSplit(groupsRef.current, payload, target.groupId, target.zone);
    if (!outcome) return;
    setGroups(outcome.groups);
    setActiveGroupId(outcome.focusId);
  }, []);

  /** Splits a group's current file into a new group to its right and focuses it — see
   * `splitGroups` for why only the active file crosses over. */
  const splitGroup = useCallback((groupId?: string, path?: string, direction: "right" | "down" = "right") => {
    const outcome = splitGroups(groupsRef.current, groupId ?? activeGroupIdRef.current, path, direction);
    if (!outcome) return;
    setGroups(outcome.groups);
    setActiveGroupId(outcome.focusId);
  }, []);

  /** Pinning is what makes a peeked file stay: it also promotes the preview tab, so the pinned
   * tab isn't the one the next single-click in the tree recycles. */
  const togglePinned = useCallback(
    (groupId: string, path: string) => {
      setGroups((prev) => togglePinInGroups(prev, groupId, path));
      patchTab(path, { preview: false });
    },
    [patchTab],
  );

  /** Closes a group's unpinned tabs, asking once for the whole set rather than once per file —
   * the same bargain `closeGroup` strikes, and for the same reason: a queue of modals is not a
   * question, it's an obstacle. */
  const closeAllTabs = useCallback(async (groupId: string) => {
    const group = groupsRef.current.find((g) => g.id === groupId);
    // Pinned tabs sit out the sweep (see `closeAllInGroups`), so a strip of nothing but pinned tabs
    // has nothing to close — and nothing to confirm.
    const closing = group?.paths.filter((p) => !group.pinned.includes(p)) ?? [];
    if (closing.length === 0) return;
    // Only files this group is the last to show can lose anything — the rest survive in another
    // split with their edits intact.
    const unsaved = closing.filter(
      (p) =>
        groupsRef.current.filter((g) => g.paths.includes(p)).length <= 1 &&
        tabsRef.current.some((tab) => tab.path === p && tab.content !== tab.originalContent),
    );
    if (unsaved.length > 0) {
      const ok = await confirmAction(tRef.current("editor.closeAllDirtyConfirm", { n: unsaved.length }), true);
      if (!ok) return;
    }
    // Re-read after the (awaited) confirm, exactly as `closeTab` does.
    if (!groupsRef.current.some((g) => g.id === groupId && g.paths.some((path) => !g.pinned.includes(path)))) return;
    const next = closeAllInGroups(groupsRef.current, groupId);
    commitTabSelection(next);
    setTabs((prev) => prev.filter((tab) => next.some((g) => g.paths.includes(tab.path))));
  }, [commitTabSelection]);

  /**
   * Closes some of one group's tabs — the strip's «Cerrar otras / a la derecha / guardadas». Pinned
   * tabs sit out every one of them, as they do «Cerrar todas»; unsaved work only this group shows is
   * asked about first, the same question `closeAllTabs` asks.
   */
  const closeTabsWhere = useCallback(async (groupId: string, pick: (paths: string[], dirty: (p: string) => boolean) => string[]) => {
    const group = groupsRef.current.find((g) => g.id === groupId);
    if (!group) return;
    const dirty = (p: string) => tabsRef.current.some((tab) => tab.path === p && tab.content !== tab.originalContent);
    const closing = pick(group.paths, dirty).filter((p) => !group.pinned.includes(p));
    if (closing.length === 0) return;
    const unsaved = closing.filter((p) => groupsRef.current.filter((g) => g.paths.includes(p)).length <= 1 && dirty(p));
    if (unsaved.length > 0) {
      const ok = await confirmAction(tRef.current("editor.closeAllDirtyConfirm", { n: unsaved.length }), true);
      if (!ok) return;
    }
    const current = groupsRef.current.find((g) => g.id === groupId);
    const stillClosing = closing.filter((path) => current?.paths.includes(path) && !current.pinned.includes(path));
    if (stillClosing.length === 0) return;
    const next = closePathsInGroup(groupsRef.current, groupId, stillClosing);
    commitTabSelection(next);
    setTabs((prev) => prev.filter((tab) => next.some((g) => g.paths.includes(tab.path))));
  }, [commitTabSelection]);

  /** The absolute path, built the same way the file tree's own "Copy Path" builds it — the point
   * of copying one is to paste it outside this app, and two menus that disagree about what a path
   * looks like is one of them being wrong. */
  const copyPath = useCallback(
    (path: string) => {
      if (!project) return;
      void navigator.clipboard.writeText(`${project.local_path}/${path}`).catch((e) => pushErrorToast(String(e)));
    },
    [project],
  );

  /**
   * "Reveal in Explorer" on a tab: show the tree, then hand it the file.
   *
   * Two steps because the tree may not even be the panel on screen — the same pair the explorer's
   * keybindings make a few hundred lines down, for the same reason. It deliberately does *not*
   * make the file the active tab: the question the action answers is "where does this live",
   * which is one you can ask about a file you are not currently editing.
   */
  /**
   * What the last session was in the middle of, offered back on the way in.
   *
   * Restored *as dirty tabs*, never written to the files themselves: the buffer comes back exactly
   * as it was typed, the tab shows its unsaved dot, and saving it is still the user's decision. A
   * draft whose content now matches what is on disk is dropped silently — the work landed, and
   * re-opening a tab to show no change would be noise.
   *
   * Once per project, guarded by a ref rather than by a dependency list: `openFile` re-identifies
   * whenever the project does, and re-running this would re-open tabs the user had closed.
   */
  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    // A floating editor offers nothing back: its one file came from the main window with its edits
    // in it, and the journal is the main window's to restore from on the next launch.
    if (!project || islandPath !== null) return;
    const repoPath = project.local_path;
    if (restoredRef.current === repoPath) return;
    restoredRef.current = repoPath;
    let cancelled = false;
    void (async () => {
      const drafts = await readDrafts(repoPath, Date.now());
      if (cancelled || drafts.length === 0) return;
      const restored: string[] = [];
      for (const draft of drafts) {
        // Already open with unsaved text: a parked editor came back with this very buffer in it (see
        // `ParkedEditor`), and re-applying the journal over it would at best change nothing and
        // announce it anyway. Open and clean is a remembered editor (`lib/editorMemory`) that put the
        // file back without its text — the draft still belongs on it.
        const existing = tabsRef.current.find((tab) => tab.path === draft.path);
        if (existing && isDirtyTab(existing)) continue;
        // Or open in a floating editor, which has the buffer this entry is a copy of.
        if (islandHolding(project.id, draft.path) !== null) continue;
        // What the file holds now — which may have moved on, or may already be this exact text. A
        // file that is no longer text is not one a text draft can be laid over.
        const onDisk = await readEditorFile(repoPath, draft.path).catch(() => null);
        if (cancelled) return;
        if (onDisk?.kind !== "text" || onDisk.text === draft.content) continue;
        // A tab still reading the disk would lay that read over the draft the moment it landed: let
        // it land first. `readInto` only ever fills a tab that is still loading, so whichever of the
        // two reads answers first is the one that counts.
        if (tabsRef.current.find((tab) => tab.path === draft.path)?.loading) await readInto(draft.path);
        if (cancelled) return;
        await openFile(draft.path, { pin: true });
        if (cancelled) return;
        // `originalContent` stays whatever the file holds, so the tab is dirty against disk and the
        // diff gutter tells the truth about what would be written.
        patchTab(draft.path, { content: draft.content, preview: false });
        restored.push(draft.path);
      }
      if (cancelled || restored.length === 0) return;
      useToastStore
        .getState()
        .pushToast(tRef.current("editor.draftsRestored", { n: restored.length }), "info");
    })();
    return () => {
      cancelled = true;
    };
  }, [project, openFile, patchTab, readInto, islandPath]);

  const revealInTree = useCallback(
    (path: string) => {
      showSidePanel("files");
      setExplorerCommand({ command: "revealFile", path, nonce: dropNonce.current++ });
    },
    [showSidePanel],
  );

  const closeGroup = useCallback(async (groupId: string) => {
    const outcome = closeGroupInGroups(groupsRef.current, groupId);
    if (!outcome) return;
    // Files this group was the last to show go with it. Unsaved ones get the same question a
    // dirty tab gets — asked once for the group, rather than once per file.
    const unsaved = outcome.orphaned.filter((p) =>
      tabsRef.current.some((tab) => tab.path === p && tab.content !== tab.originalContent),
    );
    if (unsaved.length > 0) {
      const ok = await confirmAction(tRef.current("editor.closeGroupDirtyConfirm", { n: unsaved.length }), true);
      if (!ok) return;
    }
    const next = closeGroupInGroups(groupsRef.current, groupId);
    if (!next) return;
    commitTabSelection(next.groups, next.focusId);
    setTabs((prev) => prev.filter((tab) => next.groups.some((g) => g.paths.includes(tab.path))));
  }, [commitTabSelection]);

  /**
   * Save, on a scratch tab, is Save As: there is no file behind it to write back to, so the user picks
   * one — offered in the project's folder, which is where a tree of the project usually ends up.
   *
   * Saved inside the project, the tab becomes that file's, in the same slot: the next ⌘S writes it
   * back instead of asking again, as an untitled tab does in VS Code. Anywhere else it stays a buffer,
   * now clean — the editor cannot open a file outside the repository — and so does it when typing
   * went on while the dialog was up (swapping the tab would drop that typing) or when the file is
   * already open in another tab (the watcher brings that one up to date).
   */
  const saveScratchAs = useCallback(
    async (repoPath: string, path: string, text: string) => {
      try {
        const target = await saveDialog({ defaultPath: `${repoPath}/${scratchName(path)}` });
        if (!target) return;
        await writeFileBytes(target, new TextEncoder().encode(text));
        void useRepoStore.getState().refreshStatus();
        const relative = relativeInside(repoPath, target);
        const unchanged = tabsRef.current.find((item) => item.path === path)?.content === text;
        if (relative && unchanged && !tabsRef.current.some((item) => item.path === relative)) {
          groupsRef.current = retargetInGroups(groupsRef.current, path, relative);
          setGroups(groupsRef.current);
          setTabs((prev) => prev.map((item) => (item.path === path ? loadingTab(relative, false) : item)));
          await readInto(relative);
          return;
        }
        // Against the text that was written, not the tab's latest: typing done while the dialog was
        // up is still unsaved, and the dot has to go on saying so.
        setTabs((prev) => prev.map((item) => (item.path === path ? { ...item, originalContent: text } : item)));
      } catch (e) {
        pushErrorToast(String(e));
      }
    },
    [readInto],
  );

  /**
   * `setTabs`, with `tabsRef` brought up to date at once instead of at the next render — for writes
   * whose follow-up can run before React renders. A save queued behind another reads the version the
   * first one just wrote; the render's copy would still hold the old one, and the disk would refuse
   * the second save as a change nobody else made.
   */
  const commitTabs = useCallback((update: (prev: OpenTab[]) => OpenTab[]) => {
    tabsRef.current = update(tabsRef.current);
    setTabs(update);
  }, []);

  /**
   * Takes a file out of this editor without asking: out of every split showing it, then out of the
   * registry — which is also what disposes its model. Only for a file that is going somewhere, never
   * for one being closed: a floating editor took it, and its edits went with it.
   */
  const removeEverywhere = useCallback(
    (path: string) => {
      let next = groupsRef.current;
      for (;;) {
        const holder = next.find((g) => g.paths.includes(path));
        if (!holder) break;
        next = closeTabInGroups(next, holder.id, path);
      }
      commitGroups(next);
      commitTabs((prev) => prev.filter((tab) => tab.path !== path));
    },
    [commitGroups, commitTabs],
  );

  /**
   * Tears a tab off into a floating window of its own — dragged out of the window, or "Open in a
   * floating window" on its menu. `screen` is where it was let go, in screen pixels.
   *
   * The order is the handover's (see `lib/editorIslands`): the tab is stashed *before* the window is
   * asked for, so the window's claim on it can never arrive first; it leaves this editor only once
   * the window exists, so a refusal — the window limit — leaves it exactly where it was; and the
   * stash is refreshed on the way, so what was typed while the window was being built goes too.
   */
  const detachTab = useCallback(
    async (path: string, screen?: { x: number; y: number }) => {
      const current = projectRef.current;
      if (!canDetach || !current) return;
      const tab = tabsRef.current.find((item) => item.path === path);
      // A page torn off goes where a page has a window of its own: «Navegador», with back and forward.
      if (tab?.notice?.kind === "web") {
        openInBrowserWindow(tab.notice.url);
        removeEverywhere(path);
        return;
      }
      // A scratch buffer is no file the window could read back if it ever had to start from disk,
      // and a tab still loading has nothing to hand over yet.
      if (!tab || tab.loading || isScratchPath(path)) return;
      // The notebook's kernel lives with this editor's tab, and stops once the tab is gone — the
      // same question closing it asks.
      if (isNotebookPath(path) && notebookActions.isBusy(current.local_path, path)) {
        const ok = await confirmAction(
          tRef.current("editor.island.notebookBusy", { name: describePath(path).name }),
          true,
        );
        if (!ok) return;
      }
      stashForIsland(current.id, current.local_path, { ...tab, preview: false });
      const name = describePath(path).name;
      const opened = await useWindowStore
        .getState()
        .detach("file", fileIslandRef(current.id, path), `${name} — ${current.name}`, screen && islandPlacement(screen));
      if (!opened || projectRef.current?.id !== current.id) {
        dropStash(current.id, path);
        return;
      }
      const latest = tabsRef.current.find((item) => item.path === path);
      if (latest) refreshStash(current.id, { ...latest, preview: false });
      removeEverywhere(path);
    },
    [canDetach, removeEverywhere],
  );

  /**
   * The main window's half of a floating editor's claim, for a file that is not on its way out
   * already — a window put back from the tray asking again for the file it handed back when it was
   * put away. It is taken from wherever this editor has it: on screen, or parked with its project.
   */
  useEffect(() => {
    if (!canDetach) return;
    return registerIslandHost({
      take: (projectId, path) => {
        const current = projectRef.current;
        if (current?.id === projectId) {
          const tab = tabsRef.current.find((item) => item.path === path);
          if (!tab) return null;
          removeEverywhere(path);
          // Still loading: there is nothing of the user's in it, and the window reads the disk.
          return tab.loading ? null : { tab: { ...tab, preview: false }, repoPath: current.local_path };
        }
        const entry = Object.values(parkedRef.current).find((parkedEditor) => parkedEditor.project.id === projectId);
        const tab = entry?.tabs.find((item) => item.path === path);
        if (!entry || !tab) return null;
        const repoPath = entry.project.local_path;
        setParked((prev) => {
          const held = prev[repoPath];
          if (!held) return prev;
          let groups = held.groups;
          for (;;) {
            const holder = groups.find((g) => g.paths.includes(path));
            if (!holder) break;
            groups = closeTabInGroups(groups, holder.id, path);
          }
          const tabs = held.tabs.filter((item) => item.path !== path);
          const next = { ...prev };
          // A parked editor exists to keep unsaved work; with none left in it, it has nothing to keep.
          if (tabs.some(isDirtyTab)) {
            const activeGroupId = groups.some((g) => g.id === held.activeGroupId) ? held.activeGroupId : groups[0].id;
            next[repoPath] = { ...held, tabs, groups, activeGroupId };
          } else {
            delete next[repoPath];
          }
          return next;
        });
        return tab.loading ? null : { tab: { ...tab, preview: false }, repoPath };
      },
    });
  }, [canDetach, removeEverywhere]);

  /**
   * Files given back by floating editors, opened here as the tabs they were — unsaved edits, the
   * version they were read at, how they were being viewed. Only this project's; the rest wait in
   * the inbox for theirs (see `useIslandInbox`).
   */
  const returned = useIslandInbox((s) => s.returned);
  useEffect(() => {
    if (!canDetach || !project || !returned.some((entry) => entry.projectId === project.id)) return;
    for (const { tab } of takeReturns(project.id)) {
      const back: OpenTab = { ...tab, preview: false };
      const existing = tabsRef.current.find((item) => item.path === back.path);
      if (existing && isDirtyTab(existing)) {
        // Opened here meanwhile and typed into — two sets of edits to one file, and neither is this
        // editor's to throw away. The returned one opens beside it as a scratch buffer.
        if (isDirtyTab(back) && back.content !== existing.content) {
          openScratch(tRef.current("editor.island.copyName", { name: describePath(back.path).name }), back.content);
        }
        continue;
      }
      const outcome = openInGroups(groupsRef.current, activeGroupIdRef.current, back.path, true, () => false);
      commitGroups(outcome.groups);
      commitTabs((prev) =>
        prev.some((item) => item.path === back.path)
          ? prev.map((item) => (item.path === back.path ? back : item))
          : [...prev, back],
      );
    }
  }, [canDetach, project, returned, commitGroups, commitTabs, openScratch]);

  // ---------------- a floating editor's own life ----------------

  /** Set once this window's file has gone home — or there was none to send — so the close that
   *  follows is let through instead of sending it twice. */
  const givenBackRef = useRef(false);

  /**
   * Sends this window's file back to the main window. `true` once it is there, or when there was
   * nothing to send; `false` when the main window did not take it, and the buffer is still only here.
   */
  const giveBack = useCallback(
    async (reveal: boolean): Promise<boolean> => {
      if (givenBackRef.current) return true;
      const current = projectRef.current;
      // The file under whatever name it has now — a move recalled it under a new one.
      const tab = tabsRef.current.find((item) => item.path === islandPath) ?? tabsRef.current[0];
      // Still loading means still being claimed, and the main window still has its copy: a window
      // gone before taking it gives it back by going (see `installIslandHost`).
      if (!current || !tab || tab.loading) {
        givenBackRef.current = true;
        return true;
      }
      // Its document leaves the language servers before the tab leaves the window. They are the
      // main window's (this one only joined them — see `lib/lsp/client`), and the main window tells
      // them about the file again when the tab lands there; told twice about one open file, a
      // server may keep the stale copy. Said first, so it is already said when that happens.
      syncClose(tab.path);
      const ok = await returnToMain(current.id, current.local_path, tab, reveal);
      // A clean file unanswered for is still on disk, whole: nothing is lost by letting the window
      // go, and a main window that stopped answering must not leave one that cannot be closed.
      if (ok || !isDirtyTab(tab)) givenBackRef.current = true;
      if (!givenBackRef.current) {
        // Staying, with the file still open here: the servers hear about it again.
        const model = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, tab.path)));
        if (model && !model.isDisposed()) syncOpen(tab.path, model.getLanguageId(), model.getValue());
      }
      return givenBackRef.current;
    },
    [islandPath],
  );
  const giveBackRef = useRef(giveBack);
  giveBackRef.current = giveBack;

  /** The project the file was claimed in — set once, and what tells "the file was closed" apart from
   *  "the project went away" below. */
  const claimedInRef = useRef<string | null>(null);
  /** The claim: this window's file, from the main window that held it — or from disk when it held
   *  none. Shown loading until the answer is in, so nothing can be typed over a buffer on its way. */
  useEffect(() => {
    if (islandPath === null || !project || claimedInRef.current !== null) return;
    claimedInRef.current = project.id;
    const path = islandPath;
    commitGroups(openInGroups(groupsRef.current, activeGroupIdRef.current, path, true, () => false).groups);
    commitTabs(() => [loadingTab(path, false)]);
    void claimFromMain(project.id, path).then((tab) => {
      if (tab) commitTabs((prev) => prev.map((item) => (item.path === path ? { ...tab, preview: false } : item)));
      else void readInto(path);
    });
  }, [islandPath, project, commitGroups, commitTabs, readInto]);

  /**
   * Every way this window closes — its ✕, the OS's, the desk going to the tray — sends the file home
   * first. Its close guard is what holds the close until the page lets it go, which it does only once the main window has the tab: no answer, no close, and the window
   * stays with the buffer in it.
   */
  useEffect(() => {
    if (islandPath === null) return;
    // A guard of the window's one close (`lib/windowClose`): `false` keeps the window, with the
    // buffer still in it.
    return onWindowClosing(async () => {
      if (await giveBackRef.current(false)) return;
      pushErrorToast(tRef.current("editor.island.returnFailed"));
      return false;
    });
  }, [islandPath]);

  /** The file closed in here — its tab's ✕, ⌘W, deleted from the explorer — takes the window with
   *  it: a floating editor is that one file, and there is nothing to send back. */
  const hadTabRef = useRef(false);
  useEffect(() => {
    if (islandPath === null) return;
    if (tabs.length > 0) {
      hadTabRef.current = true;
      return;
    }
    // Emptied by the project going — removed from its workspace under this window — rather than by
    // the file closing: the editor parked whatever was unsaved (see `ParkedEditor`), and the window
    // stays to say where its repository went instead of closing on it.
    if (!hadTabRef.current || project?.id !== claimedInRef.current) return;
    givenBackRef.current = true;
    void getCurrentWindow()
      .close()
      .catch(() => {});
  }, [islandPath, tabs.length, project?.id]);

  /** What the window's title bar shows, and its "return" button. */
  const islandTab = islandPath !== null ? (tabs.find((tab) => tab.path === islandPath) ?? tabs[0] ?? null) : null;
  const islandDirty = islandTab ? isDirtyTab(islandTab) : false;
  const islandShown = islandTab?.path ?? islandPath;
  useEffect(() => {
    if (islandPath === null) return;
    useFileIslandStore.setState({ path: islandShown, dirty: islandDirty });
  }, [islandPath, islandShown, islandDirty]);
  useEffect(() => {
    if (islandPath === null) return;
    useFileIslandStore.setState({
      giveBack: async (reveal) => {
        if (await giveBackRef.current(reveal)) {
          await getCurrentWindow()
            .close()
            .catch(() => {});
        } else {
          pushErrorToast(tRef.current("editor.island.returnFailed"));
        }
      },
    });
    return () => useFileIslandStore.setState({ giveBack: null });
  }, [islandPath]);

  /** The question for a file that changed under its buffer. A ref because `save` asks it and the
   *  question's answers call `save` back — see `resolveDiskConflict`, assigned below. */
  const diskQuestionRef = useRef<(path: string) => void>(() => {});

  const saveNow = useCallback(
    async (path: string, force: boolean, interactive: boolean): Promise<SaveOutcome> => {
      // A save that waited behind another can run after the window moved to another project, where
      // `tabsRef` holds that project's tabs — and a tab of the same name there is not this file.
      if (!project || projectRef.current?.local_path !== project.local_path) return "skipped";
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!tab) return "skipped";
      // Before the "nothing changed" check, not after it: a tree fresh out of "Generate Tree" is clean,
      // and saving it as a file is exactly what someone pressing ⌘S on it wants. It needs a person to
      // pick where, so a save nobody is watching (the quit's "save all") cannot do it.
      if (isScratchPath(path)) {
        if (!interactive) return "failed";
        await saveScratchAs(project.local_path, path, tab.content);
        return "saved";
      }
      // A notice or read-only text has nothing of the user's to write — and writing a decoded Latin-1
      // file back as UTF-8 would change every accent in it.
      if (tab.loading || !isWritable(tab)) return "skipped";
      if (tab.content === tab.originalContent) return "clean";
      const text = tab.content;
      setSaving(true);
      try {
        // Checked against the version the buffer started from, so a file an agent, a pull or a
        // replace rewrote meanwhile is not silently overwritten. `force` is the user's "overwrite".
        const version = await writeEditorFile(project.local_path, path, text, force ? null : tab.version, tab.encoding);
        // The language servers are told too. `client_capabilities` asks for `didSave` and this is
        // the only place that can send it — without it `checkOnSave`, which the rust-analyzer entry
        // declares twice, never fires: the user gets one round of real cargo errors on workspace
        // load and never another, however often they save. gopls and Ruff lose their on-save pass
        // the same way.
        syncSave(path, text);
        commitTabs((prev) =>
          prev.map((item) =>
            item.path === path
              ? {
                  ...item,
                  originalContent: text,
                  version,
                  diskChanged: false,
                  diskText: null,
                  viewMode: item.diskText !== null && item.viewMode === "diff" ? "code" : item.viewMode,
                }
              : item,
          ),
        );
        // The Changes tab (and any conflict-resolution flow) reads git status from
        // repoStore, which has no way to know a file changed on disk outside of a git
        // command — refresh it explicitly so a save here shows up immediately there.
        void useRepoStore.getState().refreshStatus();
        return "saved";
      } catch (e) {
        if (isChangedOnDisk(e)) {
          commitTabs((prev) => prev.map((item) => (item.path === path ? { ...item, diskChanged: true } : item)));
          if (interactive) diskQuestionRef.current(path);
          return "conflict";
        }
        // Said out loud, and the buffer stays dirty: a save that failed quietly — a full disk, a
        // permission, a folder deleted under the file — looked exactly like one that worked.
        if (interactive) {
          pushErrorToast(
            isUnmappable(e)
              ? tRef.current("editor.saveUnmappable", { name: describePath(path).name, encoding: (tab.encoding ?? "").toUpperCase() })
              : tRef.current("editor.saveFailed", { name: describePath(path).name, error: String(e) }),
          );
        }
        return "failed";
      } finally {
        setSaving(false);
      }
    },
    [project, saveScratchAs, commitTabs],
  );

  /**
   * "Formatear al guardar": the buffer formatted — the repository's Prettier, else the language's
   * formatter (`formatDocument`) — right before the checked save below writes it. Only a dirty,
   * writable file of the project: formatting a clean file on ⌘S would turn a save that writes
   * nothing into one that rewrites the file.
   */
  const formatBeforeSave = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!current || !tab || tab.loading || !isWritable(tab) || !isDirtyTab(tab)) return;
      // A scratch buffer is no file to be formatted as, and a notebook is written in Jupyter's own
      // layout (see `lib/notebook`), which a JSON formatter would rewrite on every save.
      if (isScratchPath(path) || isNotebookPath(path)) return;
      // The repository's `.vscode/settings.json` decides first, for this file's language included.
      const language = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, path)))?.getLanguageId() ?? languageForPath(path);
      const own = await vscodeSettingsForFile(current.local_path, path, language).catch((): FileEditorSettings => ({}));
      // ESLint's fixes first, like VS Code's `codeActionsOnSave` before the formatter — and on its own
      // switch, so they run with "format on save" off too. Bounded (`fixWithEslintBeforeSave` gives up
      // after a few seconds) and silent when the repository has no ESLint or the switch is off.
      const lintModel = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, path)));
      if (lintModel) {
        await fixWithEslintBeforeSave(lintModel).catch(() => undefined);
        if (!lintModel.isDisposed() && projectRef.current?.local_path === current.local_path) {
          const fixed = lintModel.getValue();
          if (fixed !== tab.content) {
            commitTabs((prev) => prev.map((item) => (item.path === path && isWritable(item) ? { ...item, content: fixed } : item)));
          }
        }
      }
      if (!(own.formatOnSave ?? useEditorFormatStore.getState().formatOnSave)) return;
      try {
        const model = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, path)));
        let text: string | null = null;
        if (model) {
          await formatModel(model, current.local_path, path);
          if (!model.isDisposed()) text = model.getValue();
        } else if (prettierCanFormat(path)) {
          // A tab that has never been on screen has no model, and a bare text is Prettier's alone.
          const outcome = await formatWithPrettier(current.local_path, path, tab.content);
          if (outcome.kind === "formatted") text = outcome.text;
        }
        if (text === null || projectRef.current?.local_path !== current.local_path) return;
        const formatted = text;
        // Into the tab now rather than at the next render: the save that follows reads `tabsRef`.
        // Without a model, only over the text that was formatted — typing since then wins.
        commitTabs((prev) =>
          prev.map((item) =>
            item.path === path && isWritable(item) && (model !== null || item.content === tab.content)
              ? { ...item, content: formatted }
              : item,
          ),
        );
      } catch {
        // A formatter that failed has said so (`formatDocument`); the save goes ahead as typed.
      }
    },
    [commitTabs],
  );

  /**
   * VS Code's `files.trimTrailingWhitespace` / `files.insertFinalNewline`, and `.editorconfig`'s
   * `end_of_line` and the same two — editorconfig's word winning (`lib/editorConfig`). Applied to the
   * model as edits, so the caret stays put and one ⌘Z undoes them; a tab with no model gets the
   * text. Same reach as the format pass above: a dirty, writable file of the project.
   */
  const normalizeBeforeSave = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!current || !tab || tab.loading || !isWritable(tab) || !isDirtyTab(tab)) return;
      if (isScratchPath(path) || isNotebookPath(path)) return;
      const display = useEditorDisplayStore.getState();
      const config = display.editorConfig ? await editorConfigFor(current.local_path, path).catch(() => ({})) : {};
      // `.vscode/settings.json` over the preferences, `.editorconfig` over both.
      const language = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, path)))?.getLanguageId() ?? languageForPath(path);
      const own = await vscodeSettingsForFile(current.local_path, path, language).catch((): FileEditorSettings => ({}));
      const rules = saveRulesFor(
        path,
        {
          trimTrailingWhitespace: own.trimTrailingWhitespace ?? display.trimTrailingWhitespace,
          insertFinalNewline: own.insertFinalNewline ?? display.insertFinalNewline,
        },
        config,
      );
      if (rules.eol === null && own.eol) rules.eol = own.eol;
      if (!rules.trimTrailingWhitespace && !rules.insertFinalNewline && rules.eol === null) return;
      if (projectRef.current?.local_path !== current.local_path) return;
      const model = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(current, path)));
      let text: string;
      if (model && !model.isDisposed()) {
        const edits: monaco.editor.IIdentifiedSingleEditOperation[] = [];
        if (rules.trimTrailingWhitespace) {
          for (let line = 1; line <= model.getLineCount(); line++) {
            const content = model.getLineContent(line);
            const kept = content.replace(/[ \t]+$/, "").length;
            if (kept < content.length) edits.push({ range: new monaco.Range(line, kept + 1, line, content.length + 1), text: "" });
          }
        }
        const last = model.getLineCount();
        if (rules.insertFinalNewline && model.getValueLength() > 0 && model.getLineContent(last).length > 0) {
          const end = model.getLineMaxColumn(last);
          edits.push({ range: new monaco.Range(last, end, last, end), text: model.getEOL() });
        }
        if (edits.length > 0) model.pushEditOperations([], edits, () => null);
        if (rules.eol !== null && rules.eol !== "\r") {
          const wanted = rules.eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF;
          if (model.getEOL() !== rules.eol) model.pushEOL(wanted);
        }
        text = model.getValue();
      } else {
        text = applySaveRules(tab.content, rules);
      }
      if (text === tab.content) return;
      commitTabs((prev) => prev.map((item) => (item.path === path && isWritable(item) ? { ...item, content: text } : item)));
    },
    [commitTabs],
  );

  /** Saves one file — after any save of it already running, see `savesInFlight`. `interactive:
   *  false` is a save nobody is watching (the quit's "save all"): it reports, it never asks.
   *  `format` defaults to `interactive`: the quit's save writes what is there, and an overwrite of a
   *  file that changed on disk writes exactly the buffer the user chose to keep. */
  const save = useCallback(
    async (
      path: string,
      opts: { force?: boolean; interactive?: boolean; format?: boolean } = {},
    ): Promise<SaveOutcome> => {
      const before = savesInFlight.current.get(path);
      const interactive = opts.interactive ?? true;
      const run = (async () => {
        if (before) await before.catch(() => "failed");
        // Not on auto save (`format: false`), as in VS Code: trimming under a caret that is still
        // typing would eat the space just typed.
        if (!opts.force && (opts.format ?? interactive)) {
          await formatBeforeSave(path);
          await normalizeBeforeSave(path);
        }
        const outcome = await saveNow(path, opts.force ?? false, interactive);
        // A rule just changed: the next file opened or saved reads it again.
        if (outcome === "saved" && /(^|\/)\.editorconfig$/.test(path)) forgetEditorConfigs();
        const repo = projectRef.current?.local_path;
        if (outcome === "saved" && path === VSCODE_SETTINGS_FILE && repo) void useVscodeSettingsStore.getState().reload(repo);
        if (outcome === "saved" && path === VSCODE_EXTENSIONS_FILE && repo) forgetRecommendedServers(repo);
        return outcome;
      })();
      savesInFlight.current.set(path, run);
      try {
        return await run;
      } finally {
        if (savesInFlight.current.get(path) === run) savesInFlight.current.delete(path);
      }
    },
    [saveNow, formatBeforeSave, normalizeBeforeSave],
  );

  /**
   * Reads a tab's file again and makes the tab whatever came back: a notice's Retry, "open anyway"
   * (`allowLarge`), "reload from disk" — which is the buffer thrown away, on purpose — and the disk
   * sweep's refresh of a clean tab (`onlyIfClean`, which never touches unsaved edits).
   */
  const reloadTab = useCallback(
    async (path: string, opts: { allowLarge?: boolean; onlyIfClean?: boolean } = {}) => {
      const current = projectRef.current;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!current || !tab || isScratchPath(path)) return;
      // A notice has nothing on screen worth keeping while the read runs; text stays where it is
      // until the new text lands.
      if (tab.notice && !opts.onlyIfClean) patchTab(path, { loading: true });
      let loaded: LoadedFile;
      try {
        loaded = loadedFrom(
          await readEditorFile(current.local_path, path, opts.allowLarge ?? tab.readOnly?.kind === "large"),
        );
      } catch (e) {
        if (tab.notice) {
          loaded = failedLoad(e);
        } else {
          // Text stays as it is — a file deleted since is a reason to keep the buffer, not to lose it.
          if (!opts.onlyIfClean) pushErrorToast(String(e));
          return;
        }
      }
      // The window moved to another project while this was read, whose tab of the same name is not
      // this file.
      if (projectRef.current?.local_path !== current.local_path) return;
      const latest = tabsRef.current.find((item) => item.path === path);
      if (!latest) return;
      if (opts.onlyIfClean && (isDirtyTab(latest) || sameLoadedState(latest, loaded))) return;
      commitTabs((prev) =>
        prev.map((item) =>
          item.path === path && !(opts.onlyIfClean && isDirtyTab(item)) ? withLoaded(item, loaded) : item,
        ),
      );
    },
    [patchTab, commitTabs],
  );

  /**
   * The encoding item of the status line (`EditorFileActions`). Reopening reads the file again as
   * the encoding asked for — the buffer's unsaved changes are asked about first, since they are
   * thrown away. Saving writes the buffer in it now, whether or not it is dirty, and the tab keeps
   * it for every save after.
   */
  const reopenWithEncoding = useCallback(
    async (path: string, encoding: string) => {
      const current = projectRef.current;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!current || !tab || isScratchPath(path)) return;
      if (isDirtyTab(tab)) {
        const ok = await confirmAction(tRef.current("editor.status.reopenDirtyConfirm", { name: describePath(path).name }), true);
        if (!ok) return;
      }
      try {
        const loaded = loadedFrom(await readEditorFile(current.local_path, path, false, encoding));
        if (projectRef.current?.local_path !== current.local_path) return;
        commitTabs((prev) => prev.map((item) => (item.path === path ? withLoaded(item, loaded) : item)));
      } catch (e) {
        pushErrorToast(String(e));
      }
    },
    [commitTabs],
  );

  const saveWithEncoding = useCallback(
    async (path: string, encoding: string) => {
      const current = projectRef.current;
      const tab = tabsRef.current.find((item) => item.path === path);
      if (!current || !tab || tab.loading || !isWritable(tab) || isScratchPath(path)) return;
      const target = encoding === "utf-8" ? null : encoding;
      try {
        const version = await writeEditorFile(current.local_path, path, tab.content, tab.version, target);
        syncSave(path, tab.content);
        commitTabs((prev) =>
          prev.map((item) =>
            item.path === path ? { ...item, encoding: target, originalContent: tab.content, version, diskChanged: false } : item,
          ),
        );
        void useRepoStore.getState().refreshStatus();
      } catch (e) {
        if (isChangedOnDisk(e)) {
          diskQuestionRef.current(path);
          return;
        }
        pushErrorToast(
          isUnmappable(e)
            ? tRef.current("editor.saveUnmappable", { name: describePath(path).name, encoding: encoding.toUpperCase() })
            : tRef.current("editor.saveFailed", { name: describePath(path).name, error: String(e) }),
        );
      }
    },
    [commitTabs],
  );

  // What an AI turn about this project is told about the editor — see `lib/editorContext`. The
  // focused pane's file and caret come from the status line's store; the rest from Monaco's models.
  const contextProjectId = project?.id ?? null;
  useEffect(() => {
    if (!contextProjectId) return;
    setEditorContextProvider(contextProjectId, (message) => {
      const ours = monaco.editor.getModels().filter((model) => relPathFromModelUri(model.uri, contextProjectId) !== null);
      if (ours.length === 0) return null;
      const status = useEditorStatusStore.getState().status;
      const activeModel = status ? ours.find((model) => model.uri.toString() === monaco.Uri.parse(status.fileKey).toString()) : undefined;
      const activePath = activeModel ? relPathFromModelUri(activeModel.uri, contextProjectId) : null;
      let selection: NonNullable<EditorContextPayload["selection"]> | null = null;
      if (activeModel && activePath) {
        const editor = monaco.editor.getEditors().find((e) => e.getModel() === activeModel);
        const range = editor?.getSelection();
        if (range && !range.isEmpty()) {
          selection = { path: activePath, startLine: range.startLineNumber, endLine: range.endLineNumber, text: activeModel.getValueInRange(range) };
        }
      }
      // The active buffer and those the question names: the backend keeps the ones that differ
      // from the disk, so a saved file costs nothing.
      const wanted = new Set([...(activePath ? [activePath] : []), ...mentionedPaths(message)]);
      const unsaved = ours
        .map((model) => ({ model, path: relPathFromModelUri(model.uri, contextProjectId) ?? "" }))
        .filter(({ path }) => wanted.has(path))
        .slice(0, 4)
        .map(({ model, path }) => ({ path, content: model.getValue() }));
      const severity = (value: monaco.MarkerSeverity) =>
        value === monaco.MarkerSeverity.Error ? "error" : value === monaco.MarkerSeverity.Warning ? "warning" : value === monaco.MarkerSeverity.Info ? "info" : "hint";
      const diagnostics =
        activeModel && activePath
          ? monaco.editor
              .getModelMarkers({ resource: activeModel.uri })
              .filter((marker) => marker.severity >= monaco.MarkerSeverity.Warning)
              .slice(0, 40)
              .map((marker) => ({ path: activePath, line: marker.startLineNumber, severity: severity(marker.severity), message: marker.message }))
          : [];
      return { activePath, cursorLine: activePath ? (status?.line ?? null) : null, selection, unsaved, diagnostics };
    });
    return () => setEditorContextProvider(contextProjectId, null);
  }, [contextProjectId]);

  useEffect(() => {
    useEditorStatusStore.getState().setFileActions({
      reopenWithEncoding: (path, encoding) => void reopenWithEncoding(path, encoding),
      saveWithEncoding: (path, encoding) => void saveWithEncoding(path, encoding),
    });
    return () => useEditorStatusStore.getState().setFileActions(null);
  }, [reopenWithEncoding, saveWithEncoding]);

  /** "Compare": the file as it is on disk now, beside the buffer, in the diff view. */
  const compareWithDisk = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      if (!current) return;
      let text: string | null;
      try {
        const file = await readEditorFile(current.local_path, path);
        text = file.kind === "text" || file.kind === "legacy" ? file.text : null;
      } catch (e) {
        // Deleted since it was read: the disk side is nothing, which is exactly what to show.
        const now = await statEditorFile(current.local_path, path, null).catch(() => undefined);
        if (now !== null) {
          pushErrorToast(String(e));
          return;
        }
        text = "";
      }
      if (text === null) {
        pushErrorToast(tRef.current("editor.diskCompareUnavailable"));
        return;
      }
      if (projectRef.current?.local_path !== current.local_path) return;
      patchTab(path, { diskText: text, viewMode: "diff", compare: null, diskChanged: true });
    },
    [patchTab],
  );

  const diskAction = useCallback(
    (path: string, action: DiskAction) => {
      if (action === "overwrite") void save(path, { force: true });
      else if (action === "reload") void reloadTab(path);
      else void compareWithDisk(path);
    },
    [save, reloadTab, compareWithDisk],
  );

  /**
   * What a save the disk refused asks: compare the two, take the disk's copy (the buffer goes), or
   * write the buffer over it. Cancel leaves both as they are — the tab keeps its "changed on disk"
   * strip, with the same three answers on it for later.
   */
  const resolveDiskConflict = useCallback(
    async (path: string) => {
      const askedIn = projectRef.current?.local_path;
      const answer = await chooseAction({
        message: tRef.current("editor.diskConflict", { name: describePath(path).name }),
        danger: true,
        choices: [
          { id: "compare", label: tRef.current("editor.diskCompare"), variant: "primary" },
          { id: "reload", label: tRef.current("editor.diskReload") },
          { id: "overwrite", label: tRef.current("editor.diskOverwrite"), variant: "danger" },
        ],
      });
      // Answered after the window moved to another project: the tab is parked with its strip, and
      // the answer can wait for it — acting now would act on the other project's file of this name.
      if (projectRef.current?.local_path !== askedIn) return;
      if (answer === "compare" || answer === "reload" || answer === "overwrite") diskAction(path, answer);
    },
    [diskAction],
  );
  diskQuestionRef.current = (path) => void resolveDiskConflict(path);

  /**
   * "Guardar todo": every unsaved tab of this project — notebooks included, whose tab text *is* the
   * notebook — through the same checked save ⌘S uses, formatting and all.
   *
   * Nothing is asked per file on the way, so one conflict does not stop the rest: a file that
   * changed on disk is left unsaved with its strip on (Comparar / Recargar / Sobrescribir), and the
   * files that ended up that way are listed together once everything else is written. Scratch
   * buffers are left out — their save is a Save As, a dialog per tab — and so is read-only text,
   * which has nothing of the user's to write.
   */
  const saveAll = useCallback(async () => {
    const current = projectRef.current;
    if (!current) return;
    const dirty = tabsRef.current.filter((tab) => isDirtyTab(tab) && isWritable(tab) && !isScratchPath(tab.path));
    if (dirty.length === 0) return;
    const conflicts: string[] = [];
    const failed: string[] = [];
    for (const tab of dirty) {
      const outcome = await save(tab.path, { interactive: false, format: true });
      if (outcome === "conflict") conflicts.push(tab.path);
      else if (outcome === "failed") failed.push(tab.path);
    }
    if (projectRef.current?.local_path !== current.local_path) return;
    if (failed.length > 0) pushErrorToast(tRef.current("editor.saveAllFailed", { names: failed.join(", ") }));
    if (conflicts.length === 0) return;
    const answer = await chooseAction({
      message: tRef.current("editor.saveAllConflicts", { n: conflicts.length }),
      items: conflicts,
      danger: true,
      choices: [
        { id: "review", label: tRef.current("editor.saveAllReview"), variant: "primary" },
        { id: "overwrite", label: tRef.current("editor.saveAllOverwrite"), variant: "danger" },
      ],
    });
    if (projectRef.current?.local_path !== current.local_path) return;
    // Review: the first of them, whose strip holds the three answers — the others keep theirs.
    if (answer === "review") void openFile(conflicts[0], { pin: true });
    else if (answer === "overwrite") for (const path of conflicts) await save(path, { force: true, interactive: false });
  }, [save, openFile]);

  /**
   * Auto save (Settings › Editor › Archivos), VS Code's `files.autoSave` without the window variant:
   * `afterDelay` writes every dirty file a second after typing stops; `onFocusChange` writes a file
   * when its tab stops being the one in front, and everything when the window loses focus.
   *
   * Through the same checked save as ⌘S, never interactive: a file changed on disk keeps its strip
   * (Comparar / Recargar / Sobrescribir) instead of being overwritten or asking. No formatting —
   * reformatting under the caret a second after each pause would move the text being typed.
   */
  const autoSave = useEditorDisplayStore((s) => s.autoSave);
  const autoSaveDirty = useCallback(
    async (only?: string) => {
      const dirty = tabsRef.current.filter(
        (tab) => isDirtyTab(tab) && isWritable(tab) && !isScratchPath(tab.path) && (only === undefined || tab.path === only),
      );
      for (const tab of dirty) await save(tab.path, { interactive: false, format: false });
    },
    [save],
  );
  useEffect(() => {
    if (autoSave !== "afterDelay" || !tabs.some((tab) => isDirtyTab(tab) && isWritable(tab) && !isScratchPath(tab.path))) return;
    const timer = setTimeout(() => void autoSaveDirty(), 1000);
    return () => clearTimeout(timer);
  }, [autoSave, tabs, autoSaveDirty]);
  /**
   * Files open live in a shared session (`lib/collabLive`) save themselves, whatever the auto save
   * setting: their text is the shared document's, which other people change too, and this machine's
   * worktree must follow it — the sync round and the engine's turns read the disk. A file whose disk
   * changed under it (an agent wrote it) keeps its strip instead.
   */
  const livePaths = useLiveStore((s) => (project ? s.openFiles[project.id] : undefined));
  useEffect(() => {
    if (!livePaths?.length) return;
    const pending = tabs.filter((tab) => livePaths.includes(tab.path) && isDirtyTab(tab) && isWritable(tab) && !tab.diskChanged);
    if (pending.length === 0) return;
    const timer = setTimeout(() => {
      for (const tab of pending) void save(tab.path, { interactive: false, format: false });
    }, 600);
    return () => clearTimeout(timer);
  }, [livePaths, tabs, save]);
  const leftPathRef = useRef<string | null>(null);
  useEffect(() => {
    const left = leftPathRef.current;
    leftPathRef.current = activePath;
    if (autoSave === "onFocusChange" && left && left !== activePath) void autoSaveDirty(left);
  }, [autoSave, activePath, autoSaveDirty]);
  useEffect(() => {
    if (autoSave === "off") return;
    const onBlur = () => void autoSaveDirty();
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [autoSave, autoSaveDirty]);
  useEffect(() => {
    void useEditorDisplayStore.getState().init();
  }, []);

  /**
   * Hands a `.dbml` file to the Diagrams app as a diagram that stays in step with it.
   *
   * **Saved first, deliberately.** The diagram is a view of the file on disk, so opening it over an
   * unsaved buffer would show a schema the editor is not showing — and the first thing the diagram
   * autosaved would then be the *older* text, back over the user's edits. `save` is a no-op on a
   * clean tab, so the common press costs nothing. The button's tooltip says the file is saved.
   *
   * The workspace comes from the project rather than from whichever one the window is looking at:
   * the diagram belongs beside its repository, and a repository lives in exactly one workspace.
   */
  const openInDiagrams = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      if (!current) return;
      const workspaceId =
        useWorkspaceStore.getState().workspaceOfProject(current.id) ??
        useWorkspaceStore.getState().activeWorkspaceId;
      if (!workspaceId) return;
      // Not over a save that did not happen: the diagram would open on the older text on disk.
      const saved = await save(path);
      if (saved === "conflict" || saved === "failed") return;
      await openFileInDiagrams({ workspaceId, projectId: current.id, relPath: path });
    },
    [save],
  );

  /** "Send to Notes" on a Markdown file — the file tree's menu. The same order as the diagrams'
   *  button above: the open tab is saved first, or the note would start from the file as it was. */
  const sendFileToNotes = useCallback(
    async (path: string) => {
      const current = projectRef.current;
      if (!current) return;
      const workspaceId =
        useWorkspaceStore.getState().workspaceOfProject(current.id) ??
        useWorkspaceStore.getState().activeWorkspaceId;
      if (!workspaceId) return;
      const saved = await save(path);
      if (saved === "conflict" || saved === "failed") return;
      await sendToNotes({
        workspaceId,
        projectId: current.id,
        repoPath: current.local_path,
        relPath: path,
      });
    },
    [save],
  );

  /**
   * Save, close and the two tab moves used to be `keydown` listeners right here, comparing
   * `e.key` to `"s"`, `"w"` and `"PageUp"`. That is what made the four keys anyone uses most in
   * an editor the only ones in the app nobody could rebind — and it is the same shape this file
   * already moved away from once for the explorer's actions.
   *
   * They arrive through `editorCommandStore` now, from the same registry as everything else, so
   * the settings screen owns their chords and the duplicate check covers them. What is kept is the
   * gating: tab moves only mean something while the Editor is the visible view, because this panel
   * stays mounted in the background and closing an invisible file while somebody reads the graph
   * would be baffling.
   */
  const tabCommand = (command: "closeTab" | "nextTab" | "prevTab") => {
    if (activeViewRef.current !== "editor") return;
    const group = groupsRef.current.find((g) => g.id === activeGroupIdRef.current);
    if (!group) return;
    if (command === "closeTab") {
      if (group.activePath) void closeTab(group.id, group.activePath);
      return;
    }
    if (group.paths.length < 2 || !group.activePath) return;
    const index = group.paths.indexOf(group.activePath);
    const delta = command === "nextTab" ? 1 : -1;
    const target = group.paths[(index + delta + group.paths.length) % group.paths.length];
    setGroupActive(group.id, target);
  };

  // Otherwise switching projects leaves the previous repo's files open — everything else
  // (branch, file tree, status) points at the new repo. Done during render rather than in
  // an effect so the editor never paints one repo's tabs against another's tree.
  //
  // A project left with unsaved tabs is parked rather than emptied, and asked about right after (the
  // `leaving` effect below) — see `ParkedEditor` for why it cannot be asked before. A project coming
  // back gets its parked editor back, exactly as it was left.
  const [lastProject, setLastProject] = useState<Project | null>(project);
  const projectPath = project?.local_path ?? null;
  if (projectPath !== (lastProject?.local_path ?? null)) {
    const left = lastProject;
    const current = { tabs, groups, activeGroupId };
    const afterSwitch = editorAfterSwitch(parked, projectPath, () => newGroup());
    // No parked editor to come back to — the repository was left with nothing unsaved — so the
    // remembered one, when there is one: the same files and groups, read again from disk.
    const memory = afterSwitch.restored || islandPath !== null ? undefined : recallEditor(projectPath);
    const editor = memory ? editorFromMemory(memory) : afterSwitch.editor;
    const restored = afterSwitch.restored || memory !== undefined;
    setLastProject(project);
    setParked((prev) => parkedAfterSwitch(prev, current, left, projectPath));
    setTabs(editor.tabs);
    setGroups(editor.groups);
    setActiveGroupId(editor.activeGroupId);
    if (restored) setRestoredParked((n) => n + 1);
    if (left && tabs.some(isDirtyTab)) setLeaving({ repoPath: left.local_path, to: projectPath });
  } else if (project && project !== lastProject) {
    // The same repository under a fresher row (a rename, a link written by the backend): kept, so a
    // project parked later is named as it is called now.
    setLastProject(project);
  }

  /**
   * The editor's shape, remembered for its repository as it changes (see `lib/editorMemory`) — on
   * every change rather than at the switch, because the switch is not always seen: a workspace switch
   * unmounts this view, and the last thing it ran is the last thing it can have remembered.
   *
   * Keyed on what is remembered, not on `tabs`, which re-identifies on every keystroke. Scratch tabs
   * are left out: there is no file to read one back from.
   */
  const shapeKey = tabs.map((tab) => `${tab.path}\0${tab.preview}\0${tab.viewMode}`).join("\n");
  useEffect(() => {
    if (!project || islandPath !== null) return;
    rememberEditor(
      project.local_path,
      editorShape({ tabs: tabsRef.current, groups, activeGroupId }, (path) => !isScratchPath(path)),
    );
  }, [project?.local_path, islandPath, shapeKey, groups, activeGroupId]);

  // The diff cache is per repository by key, so once the project has changed nothing in it can be
  // hit again — it is pure residency, and an entry is a whole file's worth of `DiffLine` objects.
  // In an effect rather than in the render branch above: that branch runs during a render React may
  // discard, and twice under StrictMode.
  useEffect(() => clearFullDiffCache, [project?.local_path]);

  // Models outlive the editor (see `keepCurrentModel`), so a file leaving the registry has to
  // dispose its model explicitly or everything ever opened stays in memory. Keyed on *which*
  // files are open rather than on `tabs` itself, so this isn't swept on every keystroke.
  // Newline is the one character a path can't contain.
  const openPathsKey = tabs.map((tab) => tab.path).join("\n");
  const parkedKey = Object.entries(parked)
    .map(([repoPath, entry]) => `${repoPath}\n${entry.tabs.map((tab) => tab.path).join("\n")}`)
    .join("\n\n");
  useEffect(() => {
    if (!project) return;
    // Both sides go through `Uri.parse().toString()` so the comparison is against Monaco's
    // own normalization of the path rather than the raw string we handed it.
    const open = new Set(tabsRef.current.map((tab) => monaco.Uri.parse(modelPathFor(project, tab.path)).toString()));
    // A parked editor keeps its models: they are its undo history, and it comes back with it.
    for (const entry of Object.values(parkedRef.current)) {
      for (const tab of entry.tabs) open.add(monaco.Uri.parse(modelPathFor(entry.project, tab.path)).toString());
    }
    for (const model of monaco.editor.getModels()) {
      if (model.uri.scheme === MODEL_SCHEME && !open.has(model.uri.toString())) model.dispose();
    }
  }, [openPathsKey, parkedKey, project]);

  /** Forgets a parked editor — its tabs saved, or thrown away. */
  const dropParked = useCallback((repoPath: string) => {
    setParked((prev) => {
      if (!(repoPath in prev)) return prev;
      const next = { ...prev };
      delete next[repoPath];
      return next;
    });
  }, []);

  /**
   * Saves a parked editor's unsaved tabs where they are, without going back to the project — each
   * checked against the version it was read at, like any save. Resolves to what could not be saved: a
   * file that changed on disk meanwhile (marked, for when the project is opened again), a scratch
   * buffer (which only a Save As can place), a write that failed. Those stay parked.
   */
  const saveParked = useCallback(async (repoPath: string): Promise<string[]> => {
    const entry = parkedRef.current[repoPath];
    if (!entry) return [];
    const failed: string[] = [];
    const saved = new Map<string, { text: string; version: DiskVersion }>();
    const changed = new Set<string>();
    for (const tab of entry.tabs.filter(isDirtyTab)) {
      if (isScratchPath(tab.path) || !isWritable(tab)) {
        failed.push(isScratchPath(tab.path) ? scratchName(tab.path) : tab.path);
        continue;
      }
      try {
        const version = await writeEditorFile(repoPath, tab.path, tab.content, tab.version, tab.encoding);
        saved.set(tab.path, { text: tab.content, version });
      } catch (e) {
        if (isChangedOnDisk(e)) changed.add(tab.path);
        failed.push(tab.path);
      }
    }
    setParked((prev) => {
      const current = prev[repoPath];
      if (!current) return prev;
      const tabs = current.tabs.map((tab) => {
        const done = saved.get(tab.path);
        if (done && tab.content === done.text) {
          return { ...tab, originalContent: done.text, version: done.version, diskChanged: false };
        }
        return changed.has(tab.path) ? { ...tab, diskChanged: true } : tab;
      });
      const next = { ...prev };
      if (tabs.some(isDirtyTab)) next[repoPath] = { ...current, tabs };
      else delete next[repoPath];
      return next;
    });
    // The journal row says what is still unsaved there — which is only what just failed.
    if (!discardedRef.current) {
      void journalDrafts(
        null,
        repoPath,
        entry.project.id,
        entry.tabs
          .filter((tab) => isDirtyTab(tab) && !saved.has(tab.path) && !isScratchPath(tab.path))
          .map((tab) => ({ path: tab.path, content: tab.content, at: Date.now() })),
      );
    }
    return failed;
  }, []);

  /**
   * The question a project switch owes the user when it left unsaved tabs behind: save them all
   * where they are, discard them, or cancel — which goes back to the project, where the parked
   * editor is waiting. Cancel only goes back while the window is still on the project it switched
   * to: if the user has moved on again since, the tabs simply stay parked (nothing is lost, and the
   * quit question still knows about them).
   */
  const askAboutParked = useCallback(
    async (repoPath: string, switchedTo: string | null) => {
      const entry = parkedRef.current[repoPath];
      if (!entry) return;
      const dirty = entry.tabs.filter(isDirtyTab);
      // Journalled now: the switch cancelled the debounced write that would have covered these.
      if (!discardedRef.current) {
        void journalDrafts(
          null,
          repoPath,
          entry.project.id,
          dirty
            .filter((tab) => !isScratchPath(tab.path))
            .map((tab) => ({ path: tab.path, content: tab.content, at: Date.now() })),
        );
      }
      const answer = await chooseAction({
        message: tRef.current("editor.leaveDirty", { n: dirty.length, project: entry.project.name }),
        items: dirty.map((tab) => (isScratchPath(tab.path) ? scratchName(tab.path) : tab.path)),
        danger: true,
        choices: [
          { id: "save", label: tRef.current("editor.saveAll"), variant: "primary" },
          { id: "discard", label: tRef.current("editor.discardAll"), variant: "danger" },
        ],
      });
      if (answer === "save") {
        const failed = await saveParked(repoPath);
        if (failed.length > 0) {
          pushErrorToast(tRef.current("editor.saveAllFailed", { names: failed.join(", ") }));
        }
      } else if (answer === "discard") {
        dropParked(repoPath);
        // Not the whole row: a floating editor may hold one of this project's files, and its draft
        // is not among the tabs being thrown away.
        void journalDrafts(null, repoPath, entry.project.id, []);
      } else if (switchedTo === null || projectRef.current?.local_path === switchedTo) {
        // `null` is a workspace switch: it passes through "no project" before the workspace's own last
        // project is picked for it, and that pick is part of the same move, not the user moving on.
        const workspaces = useWorkspaceStore.getState();
        const workspaceId = workspaces.workspaceOfProject(entry.project.id);
        // A project removed since has nowhere to go back to; its tabs stay parked.
        if (workspaceId) void workspaces.focusProject(workspaceId, entry.project.id);
      }
    },
    [saveParked, dropParked],
  );

  useEffect(() => {
    if (!leaving) return;
    setLeaving(null);
    void askAboutParked(leaving.repoPath, leaving.to);
  }, [leaving, askAboutParked]);

  // A parked editor can come back holding a tab that was still being read when the window left: that
  // read finished while another project was showing and was dropped (see `readInto`). Read it again,
  // or the tab would wait on it forever.
  useEffect(() => {
    if (restoredParked === 0) return;
    for (const tab of tabsRef.current) if (tab.loading) void readInto(tab.path);
  }, [restoredParked, readInto]);

  /**
   * What a quit asks about — see `lib/unsavedWork.ts`: every dirty tab, this project's and every
   * parked one's. Registered once and read through refs, so the answer is the editor as it is when
   * the question comes.
   *
   * `saveAll` saves without asking anything (it runs inside the quit's own question): a file that
   * changed on disk is reported as not saved, and the app stays open with the buffer intact.
   */
  const saveRef = useRef(save);
  saveRef.current = save;
  const saveParkedRef = useRef(saveParked);
  saveParkedRef.current = saveParked;
  useEffect(
    () =>
      registerUnsavedProvider({
        id: "editor",
        unsaved: () => {
          const items: UnsavedItem[] = [];
          const add = (tab: OpenTab, projectName: string) => {
            if (!isDirtyTab(tab)) return;
            items.push({ label: isScratchPath(tab.path) ? scratchName(tab.path) : tab.path, detail: projectName });
          };
          const here = projectRef.current;
          if (here) for (const tab of tabsRef.current) add(tab, here.name);
          for (const entry of Object.values(parkedRef.current)) {
            for (const tab of entry.tabs) add(tab, entry.project.name);
          }
          return items;
        },
        saveAll: async () => {
          const failed: string[] = [];
          for (const tab of tabsRef.current.filter(isDirtyTab)) {
            const outcome = await saveRef.current(tab.path, { interactive: false });
            if (outcome !== "saved" && outcome !== "clean") {
              failed.push(isScratchPath(tab.path) ? scratchName(tab.path) : tab.path);
            }
          }
          for (const repoPath of Object.keys(parkedRef.current)) {
            failed.push(...(await saveParkedRef.current(repoPath)));
          }
          return failed;
        },
        discard: async () => {
          discardedRef.current = true;
          const repos = new Set(Object.keys(parkedRef.current));
          if (projectRef.current) repos.add(projectRef.current.local_path);
          await Promise.all([...repos].map((repoPath) => clearDrafts(repoPath)));
        },
      }),
    [],
  );
  // Which files are dirty, as one string: what changes when a file becomes dirty or clean — not on
  // every keystroke — which is when a satellite's report to the main window has to go out.
  const unsavedKey = [
    ...tabs.filter(isDirtyTab).map((tab) => tab.path),
    ...Object.entries(parked).flatMap(([repoPath, entry]) =>
      entry.tabs.filter(isDirtyTab).map((tab) => `${repoPath}:${tab.path}`),
    ),
  ].join("\n");
  useEffect(() => notifyUnsavedChanged(), [unsavedKey]);

  // The notebooks' way into their tabs — see `lib/notebook/host`. Through `commitTabs`, so a read
  // right after a write already sees it: a kernel's output and a keystroke can land in one tick.
  useEffect(() => {
    if (!project) return;
    return registerNotebookHost(project.local_path, {
      read: (path) => {
        const tab = tabsRef.current.find((item) => item.path === path);
        return tab && !tab.loading && isWritable(tab) ? tab.content : null;
      },
      write: (path, text) =>
        commitTabs((prev) =>
          prev.map((tab) => (tab.path === path && isWritable(tab) ? { ...tab, content: text, preview: false } : tab)),
        ),
    });
  }, [project, commitTabs]);

  /**
   * How a rename reaches the tabs — see `lib/workspaceEdit`. A file with a model is edited through
   * it, so the change is one Ctrl+Z away and every server hears about it through the document sync;
   * a tab that was never on screen has no model and takes the edit as text. Either way the tab goes
   * dirty, and nothing is written: the rename sits in the buffer like anything typed there.
   *
   * A dirty tab with no model is refused. The server planned the edit against a copy of the file it
   * was given, and it is only ever given models — so for that tab it read the disk, and the buffer
   * says something else.
   */
  useEffect(() => {
    if (!project) return;
    return registerWorkspaceEditHost(project.local_path, {
      isOpen: (path) => tabsRef.current.some((tab) => tab.path === path),
      applyToOpen: (path, edits) => {
        const tab = tabsRef.current.find((item) => item.path === path);
        if (!tab) throw new Error(tRef.current("editor.renameNotOpen"));
        if (tab.loading || !isWritable(tab)) throw new Error(tRef.current("editor.renameReadOnly"));
        const model = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(project, path)));
        let text: string;
        if (model) {
          model.pushStackElement();
          model.pushEditOperations(
            [],
            edits.map((edit) => ({ range: edit.range, text: edit.text })),
            () => null,
          );
          model.pushStackElement();
          text = model.getValue();
        } else {
          if (isDirtyTab(tab)) throw new Error(tRef.current("editor.renameUnseenBuffer"));
          text = applyTextEdits(tab.content, edits);
        }
        const next = text;
        commitTabs((prev) =>
          prev.map((item) => (item.path === path && isWritable(item) ? { ...item, content: next, preview: false } : item)),
        );
        return next;
      },
    });
  }, [project, commitTabs]);

  // Problems and the project check are about one project; a window that moved on has none of the
  // previous one's, and every server they came from was stopped with it.
  useEffect(() => {
    useProblemsStore.getState().clear();
    useEditorPanelStore.getState().setProjectCheck({ canCheckProject: false, checkingProject: false, tsUnavailable: null });
  }, [project?.local_path]);

  // "Formatear al guardar" and word wrap are read when the editor first needs them rather than at
  // boot.
  useEffect(() => {
    void useEditorFormatStore.getState().init();
    void useEditorDisplayStore.getState().init();
  }, []);

  // A notebook whose last tab closed has its kernel stopped. Keyed on the notebooks' paths alone, so
  // typing never runs it; a project the window left keeps its notebooks (they are parked).
  const notebookPaths = tabs
    .filter((tab) => isNotebookPath(tab.path))
    .map((tab) => tab.path)
    .join("\n");
  useEffect(() => {
    if (!project) return;
    notebookActions.syncOpenNotebooks(project.local_path, notebookPaths ? notebookPaths.split("\n") : []);
  }, [project, notebookPaths]);

  // Bookmarks are stored per project, so opening one is what decides which set is in force. The
  // store no-ops when the path hasn't changed, which is what makes this safe to run on a render
  // that only changed a tab.
  useEffect(() => {
    if (project) void useBookmarkStore.getState().load(project.local_path);
  }, [project]);

  // Reload open files from disk when they change externally — a terminal `git` command, an
  // edit in another editor, a branch checkout — instead of silently showing stale content
  // until the user happens to reopen them. Tabs with unsaved local edits are never reloaded, so
  // this never clobbers work in progress; the user's own edit wins until they save or discard it.
  //
  // Nor are they ignored any more. An agent, a pull or a project-wide replace rewriting a file under
  // a dirty tab used to leave no trace until ⌘S put the old buffer back over their work. Such a tab is
  // now marked (`diskChanged`), and the save itself is checked against the disk (see `saveNow`).
  //
  // Each tab is asked about with the version it holds, so a file whose timestamp and size have not
  // moved costs one `stat` and no read — this runs for every open tab on every watcher event.
  const syncOpenTabs = useCallback(() => {
    if (!project) return;
    const repoPath = project.local_path;
    for (const tab of tabsRef.current) {
      // A scratch tab has no file on disk to fall behind — see `lib/scratchTabs`. A file being saved
      // is about to move under its own tab, which is not news.
      if (tab.loading || isScratchPath(tab.path) || savesInFlight.current.has(tab.path)) continue;
      void statEditorFile(repoPath, tab.path, tab.version)
        .then((now) => {
          if (projectRef.current?.local_path !== repoPath || savesInFlight.current.has(tab.path)) return;
          const latest = tabsRef.current.find((item) => item.path === tab.path);
          if (!latest || latest.loading) return;
          // See `sweepStep`. `none` is the overwhelmingly common answer — the watcher fired for
          // *some* file in the repo and this one is byte for byte what the tab holds — and it must
          // not write state: rebuilding the `tabs` array re-renders this view, every `EditorPane`
          // (each holding a live Monaco instance) and the whole file tree, for no change.
          const step = sweepStep(latest, isDirtyTab(latest), now);
          if (step.kind === "mark") {
            commitTabs((prev) =>
              prev.map((item) =>
                // Against the latest state: a save may have landed while this was in flight.
                item.path === tab.path && isDirtyTab(item) && item.version === latest.version
                  ? { ...item, diskChanged: step.diskChanged, version: step.version }
                  : item,
              ),
            );
          } else if (step.kind === "stamp") {
            commitTabs((prev) =>
              prev.map((item) =>
                item.path === tab.path && item.version === latest.version ? { ...item, version: step.version } : item,
              ),
            );
          } else if (step.kind === "reload") {
            void reloadTab(tab.path, { onlyIfClean: true });
          }
        })
        .catch(() => {});
    }
  }, [project, commitTabs, reloadTab]);

  /** Set when the watcher fired for this repo while the Editor was off screen, so the sweep can be
   * deferred to the moment it comes back rather than run behind another view. */
  const missedFsChangeRef = useRef(false);
  /**
   * Bumped on every sweep, and handed to the tree so it re-lists too.
   *
   * The watcher only ever moved the *open tabs*. The explorer beside them was refreshed by one
   * thing — its own toolbar button — so a branch switch, a `git pull`, a generated file or an agent
   * writing into the working tree left the tree showing the directory as it used to be, and the
   * only way out was to keep pressing refresh. Same event, same deferral, one more consumer.
   */
  const [fsNonce, setFsNonce] = useState(0);
  const noteFsChange = useCallback(() => {
    syncOpenTabs();
    setFsNonce((n) => n + 1);
  }, [syncOpenTabs]);

  /**
   * The same sweep, asked for rather than observed.
   *
   * Three things go stale together here and three different mechanisms refresh them: the open
   * buffers by `syncOpenTabs`, the explorer's listings by the nonce, and every change decoration —
   * the tree's badges, the gutter markers, the diff tab — by `repoStore.status`/`workingDiff`,
   * which only `refreshStatus` rebuilds. The explorer's Refresh button used to drive the middle
   * one alone, so pressing it on a screen that looked stale left two thirds of it exactly as stale
   * as before, which is most of what "refresh does nothing" meant.
   *
   * Not silent: this one was asked for, unlike the watcher's.
   */
  const forceReload = useCallback(() => {
    noteFsChange();
    void useRepoStore.getState().refreshStatus();
  }, [noteFsChange]);

  useEffect(() => {
    if (!project) return;
    const unlisten = onRepoFsChanged((e) => {
      if (e.repo_path !== project.local_path) return;
      // This panel stays mounted behind every other view (that is what keeps its Monaco
      // instances and their undo stacks alive), so a `git` command run from the terminal tab
      // would otherwise re-read every open file while nobody is looking at any of them.
      if (!onScreenRef.current) {
        missedFsChangeRef.current = true;
        return;
      }
      noteFsChange();
    });
    return () => {
      void unlisten.then((f) => f());
    };
  }, [project, noteFsChange]);

  // The catch-up, and the reason the skip above is safe: coming back to the Editor runs the sweep
  // that was deferred while it was hidden. Without this, a file changed on disk from another tab
  // would sit stale in its pane until it was closed and reopened — which is exactly the bug the
  // sweep exists to prevent.
  useEffect(() => {
    if (!onScreen || !missedFsChangeRef.current) return;
    missedFsChangeRef.current = false;
    noteFsChange();
  }, [onScreen, noteFsChange]);

  /** The tree's two open gestures, as stable identities. Inline arrows here would re-identify on
   * every render of this view and defeat the `memo` on every row of `FileTree`. */
  const selectFileInTree = useCallback((path: string) => void openFile(path), [openFile]);
  const openFileInTree = useCallback((path: string) => void openFile(path, { pin: true }), [openFile]);

  /** Opens a file in the focused group and jumps to a position in it. */
  const openHit = useCallback(
    (path: string, line: number, column?: number) => {
      // The same two detours `openFile` takes, with the line carried along: another file from a
      // floating editor opens in the main window at that line, and a file a floating editor holds
      // is jumped to over there.
      const current = projectRef.current;
      if (current && islandPath !== null && path !== islandPath) {
        openInMainWindow(current.id, path, line, column);
        return;
      }
      if (current && islandPath === null) {
        const holder = islandHolding(current.id, path);
        if (holder !== null) {
          showInIsland(holder, line, column);
          return;
        }
      }
      revealNonce.current += 1;
      setReveal({
        groupId: activeGroupIdRef.current,
        request: { path, line, column, nonce: revealNonce.current },
      });
      void openFile(path, { pin: true });
    },
    [openFile, islandPath],
  );

  /** Opens a changed file's before/after in the focused group. A real tab rather than a dialog:
   * it's the same file the code tab shows, in the other of the two ways of reading it, so the
   * toolbar's diff toggle is the way back and the tab can be left open beside the others.
   *
   * `compare` picks *which* before/after: a commit's change to the file when a blame annotation was
   * clicked, or `null` — the default, and what the Changes panel means — for the working change.
   * Written explicitly rather than left alone, so opening the working diff of a file that is still
   * pointed at a commit from an earlier click shows the working change and not that commit. */
  const openDiffTab = useCallback(
    async (path: string, compare: OpenTab["compare"] = null) => {
      await openFile(path, { pin: true });
      patchTab(path, { viewMode: "diff", compare });
    },
    [openFile, patchTab],
  );

  /** A row click in the docked panel: the file, at its first change. Falls back to a plain open
   * for a file the diff couldn't place a line in — a new file, or one that's only been renamed. */
  const openChangedFile = useCallback(
    (path: string, line?: number) => {
      if (line) openHit(path, line);
      else void openFile(path, { pin: true });
    },
    [openHit, openFile],
  );

  /** Before the Conflicts panel marks a file resolved: an open buffer is saved, so what git stages
   *  is what is on screen. `false` — nothing is marked — when the save did not go through. */
  const saveBeforeResolve = useCallback(
    async (path: string) => {
      if (!tabsRef.current.some((tab) => tab.path === path)) return true;
      const outcome = await save(path, { format: false });
      return outcome !== "conflict" && outcome !== "failed";
    },
    [save],
  );

  // Ctrl/Cmd+click "go to definition" is registered globally on Monaco, so it needs telling which
  // repo it's looking at and how to open a file — both of which only the editor knows.
  useEffect(() => {
    if (!project) return;
    setDefinitionContext({ project, open: openHit });
    return () => setDefinitionContext(null);
  }, [project, openHit]);

  useEffect(() => {
    if (!pendingEditorPath) return;
    // An explicit "open this file" from elsewhere in the app is a deliberate navigation,
    // not a peek, so it gets a permanent tab rather than the preview slot.
    if (pendingEditorLine) openHit(pendingEditorPath, pendingEditorLine);
    else void openFile(pendingEditorPath, { pin: true });
    clearPendingEditorPath();
  }, [pendingEditorPath, pendingEditorLine, openFile, openHit, clearPendingEditorPath]);

  useEffect(() => {
    if (!pendingWebPage) return;
    openWeb(pendingWebPage.url);
    clearPendingWebPage();
  }, [pendingWebPage, openWeb, clearPendingWebPage]);

  /**
   * The editor's own shortcuts, arriving as requests rather than as keystrokes.
   *
   * This was a `keydown` listener comparing `e.key` to literals, which is why these were the only
   * actions in the app that couldn't be rebound. The chords now live in the shortcut registry with
   * everything else and post an `EditorCommand`; what is left here is what each one does.
   *
   * `codeSnap` goes through the focused pane's registered capture rather than Monaco's own action,
   * so it also works in preview-only mode, where there is no editor instance to have registered
   * anything. `bookmarkToggle` reaches the caret the same way.
   */
  const editorCommand = useEditorCommandStore((s) => s.request);
  useEffect(() => {
    if (!editorCommand) return;
    useEditorCommandStore.getState().consume();
    switch (editorCommand.command) {
      case "goToFile":
        openEverywhere("files");
        break;
      case "searchEverywhere":
        openEverywhere("all");
        break;
      case "openRecent":
        setPaletteRecent(true);
        setPaletteOpen(true);
        break;
      case "explorer": {
        // VS Code's ⌘⇧E: the explorer, with the file on screen marked in it.
        const current = groupsRef.current.find((g) => g.id === activeGroupIdRef.current)?.activePath;
        if (current && !isScratchPath(current)) revealInTree(current);
        else showSidePanel("files");
        break;
      }
      case "findInProject":
        showSidePanel("search");
        break;
      case "anchors":
        showSidePanel("anchors");
        break;
      case "bookmarks":
        showSidePanel("bookmarks");
        break;
      case "debug":
        showSidePanel("debug");
        break;
      case "outline":
        setRightPanel("outline");
        break;
      case "changes":
        setRightPanel("changes");
        break;
      case "splitRight":
        splitGroup();
        break;
      case "splitDown":
        splitGroup(undefined, undefined, "down");
        break;
      case "goToSymbol":
        openEverywhere("symbols");
        break;
      case "reopenClosed": {
        // The newest closed file that is not open again already.
        const open = new Set(groupsRef.current.flatMap((g) => g.paths));
        const repoPath = projectRef.current?.local_path;
        if (!repoPath) break;
        const stack = (closedRef.current[repoPath] ?? []).filter((p) => !open.has(p));
        const path = stack.pop();
        closedRef.current[repoPath] = stack;
        if (path) void openFile(path, { pin: true });
        break;
      }
      // The explorer's own commands: show the tree, then hand the request straight down. Nothing
      // up here knows which row is focused, and nothing up here should.
      case "newFile":
      case "newFolder":
      case "renamePath":
      case "deletePath":
        showSidePanel("files");
        setExplorerCommand({
          command:
            editorCommand.command === "renamePath"
              ? "rename"
              : editorCommand.command === "deletePath"
                ? "delete"
                : editorCommand.command,
          nonce: editorCommand.nonce,
        });
        break;
      case "codeSnap":
        captureRef.current?.();
        break;
      case "bookmarkToggle":
        bookmarkToggleRef.current?.();
        break;
      // Handed to the focused pane for the same reason the two above are: the peek is per-pane, so
      // only the pane the user is looking at can say which hunk "next" is next from.
      case "nextChange":
        changeNavRef.current?.(1);
        break;
      case "prevChange":
        changeNavRef.current?.(-1);
        break;
      // Save is not gated on the Editor being visible: a file with unsaved edits is worth saving
      // from wherever you happen to be looking, which is what the old listener did too.
      case "save": {
        const current = groupsRef.current.find((g) => g.id === activeGroupIdRef.current)?.activePath;
        if (current) void save(current);
        break;
      }
      case "saveAll":
        void saveAll();
        break;
      case "closeTab":
      case "nextTab":
      case "prevTab":
        tabCommand(editorCommand.command);
        break;
    }
  }, [editorCommand, splitGroup]);

  /**
   * The Editor's own keys from the shortcut registry (`shortcutCatalog/editor`, scope `editor`): what
   * VS Code does to tabs, groups and the file on screen, acting on the active group. Each declines
   * (`false`) when there is nothing for it to act on, so the key goes on to whoever else wants it.
   */
  const viewRootRef = useRef<HTMLDivElement>(null);
  const activeGroupNow = () => groupsRef.current.find((g) => g.id === activeGroupIdRef.current) ?? null;
  /** The file on screen in the active group, when it is a file of the repository. */
  const activeFileNow = () => {
    const path = activeGroupNow()?.activePath;
    return path && !isScratchPath(path) && !path.includes("://") ? path : null;
  };
  /** Moves to the group beside the active one and gives its code the keyboard. */
  const focusGroupBeside = (delta: -1 | 1): boolean => {
    const at = columns.findIndex((column) => column.groups.some((g) => g.id === activeGroupIdRef.current));
    const target = columns[at + delta]?.groups[0];
    if (at < 0 || !target) return false;
    focusGroup(target.id);
    requestAnimationFrame(() => {
      const pane = viewRootRef.current?.querySelector(`[data-editor-group="${CSS.escape(target.id)}"]`);
      monaco.editor
        .getEditors()
        .find((ed) => {
          const node = ed.getDomNode();
          return !!node && !!pane?.contains(node);
        })
        ?.focus();
    });
    return true;
  };
  /** A request from F5 for the Debug panel to start what it has picked — see `DebugPanel`. */
  const [debugStart, setDebugStart] = useState<number | null>(null);
  useShortcutHandlers(
    {
      "editor.markdownPreview": (event) => {
        // ⌘⇧V in a text field is the field's own paste-as-plain-text.
        const target = event.target;
        if (target instanceof HTMLElement && target.matches("input, textarea, [contenteditable='true']") && !target.closest(".monaco-editor")) {
          return false;
        }
        const path = activeFileNow();
        const tab = path ? tabsRef.current.find((item) => item.path === path) : undefined;
        if (!path || !tab || !/\.(md|markdown|mdx)$/i.test(path)) return false;
        patchTab(path, { viewMode: tab.viewMode === "preview" ? "code" : "preview", compare: null, diskText: null });
      },
      "editor.closeAll": () => {
        const group = activeGroupNow();
        if (!group) return false;
        void closeAllTabs(group.id);
      },
      "editor.closeOthers": () => {
        const group = activeGroupNow();
        const keep = group?.activePath;
        if (!group || !keep) return false;
        void closeTabsWhere(group.id, (paths) => paths.filter((p) => p !== keep));
      },
      "editor.closeSaved": () => {
        const group = activeGroupNow();
        if (!group) return false;
        void closeTabsWhere(group.id, (paths, dirty) => paths.filter((p) => !dirty(p)));
      },
      "editor.pinTab": () => {
        const group = activeGroupNow();
        if (!group?.activePath) return false;
        togglePinned(group.id, group.activePath);
      },
      "editor.copyPath": () => {
        const path = activeFileNow();
        if (!path) return false;
        copyPath(path);
      },
      "editor.copyRelativePath": () => {
        const path = activeFileNow();
        if (!path) return false;
        void navigator.clipboard.writeText(path).catch((e: unknown) => pushErrorToast(String(e)));
      },
      "editor.revealInFinder": () => {
        const path = activeFileNow();
        const root = projectRef.current?.local_path;
        if (!path || !root) return false;
        void revealItemInDir(`${root.replace(/[\\/]+$/, "")}/${path}`).catch((e: unknown) => pushErrorToast(String(e)));
      },
      "editor.focusLeftGroup": () => focusGroupBeside(-1),
      "editor.focusRightGroup": () => focusGroupBeside(1),
      // F5 as in VS Code: continue when paused, and *start* when nothing is running — the Debug panel
      // comes up and starts its picked configuration (or the file on screen). Running and not
      // paused, it is the core command's business, which leaves it alone.
      "debug.continue": () => {
        const debug = useDebugStore.getState();
        if (debug.status === "paused") {
          void debug.resume();
          return;
        }
        if (debug.status !== "idle" || islandPath !== null) return false;
        showSidePanel("debug");
        setDebugStart(Date.now());
      },
    },
    { root: viewRootRef },
  );

  /**
   * Dropping files and folders in from Finder or Explorer copies them into the project.
   *
   * The drop arrives on Tauri's native webview channel rather than as a DOM `drop` event: the
   * platform's own drag handler consumes those before the page ever sees them, which is the same
   * reason the tree's row dragging is pointer-driven. That channel is window-wide, so where the
   * files land is worked out here — the folder row under the pointer, a file row's folder, or the
   * project root anywhere else in the editor.
   *
   * A drop outside the editor resolves to nothing and is left alone. `elementFromPoint` is what
   * makes that hold without a list of exceptions: another tab isn't drawn, and a dialog over the
   * editor answers with its own backdrop rather than with the tree underneath it.
   */
  const importDropped = useCallback(
    async (destDir: string, sources: string[]) => {
      const repo = projectRef.current;
      if (!repo || sources.length === 0) return;
      try {
        const outcome = await copyIntoRepo(repo.local_path, destDir, sources);
        if (outcome.copied.length > 0) {
          // The tree is told where to look rather than asked to re-read itself: only one
          // directory changed, and it may well be one that was never expanded.
          setExplorerCommand({ command: "reveal", path: destDir, nonce: dropNonce.current++ });
          // Everything that landed is untracked, and both the tree's colouring and the Changes
          // tab read that from the store — refreshed here rather than waiting on the watcher.
          void useRepoStore.getState().refreshStatus();
          useToastStore.getState().pushToast(
            tRef.current("editor.dropCopied", {
              n: outcome.copied.length,
              dir: destDir || repo.name,
            }),
            "success",
          );
        }
        // Reported separately, and as an error: a name that was already taken is the one outcome
        // where what the user dropped is not what they now have.
        if (outcome.skipped.length > 0) {
          pushErrorToast(tRef.current("editor.dropSkipped", { names: outcome.skipped.join(", ") }));
        }
      } catch (e) {
        pushErrorToast(String(e));
      }
    },
    [],
  );
  const importDroppedRef = useRef(importDropped);
  importDroppedRef.current = importDropped;

  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let disposed = false;
    /** The destination for a drop at this point, or `null` if it isn't the editor's to take.
     * Positions come in physical pixels — the platform's, not the page's. */
    const dirAt = (px: number, py: number): string | null => {
      const el = elementAtDropPoint(px, py);
      if (!el?.closest("[data-cf-editor-drop]")) return null;
      const row = el.closest<HTMLElement>("[data-cf-treepath]");
      const path = row?.dataset.cfTreepath;
      if (path === undefined) return "";
      return row?.dataset.cfTreedir === "1" ? path : parentDir(path);
    };

    /** Both halves of the affordance move together: the banner below, and the ring the tree
     * already draws around a drop target — the same one its own row dragging lights up, so an
     * external drop aims exactly like an internal one. */
    const aimAt = (dir: string | null) => {
      setDropDir(dir);
      useTreeDragStore.getState().hover(dir);
    };

    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "leave") {
          aimAt(null);
          return;
        }
        const dir = dirAt(payload.position.x, payload.position.y);
        if (payload.type !== "drop") {
          aimAt(dir);
          return;
        }
        aimAt(null);
        if (dir !== null) void importDroppedRef.current(dir, payload.paths);
      })
      .then((fn) => {
        if (disposed) void fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      if (unlisten) void unlisten();
    };
  }, []);

  const registerCapture = useCallback((capture: () => void) => {
    captureRef.current = capture;
  }, []);

  const registerBookmarkToggle = useCallback((toggle: () => void) => {
    bookmarkToggleRef.current = toggle;
  }, []);

  const registerChangeNav = useCallback((nav: (delta: number) => void) => {
    changeNavRef.current = nav;
  }, []);

  const clearReveal = useCallback(() => setReveal(null), []);

  /** Tells the floating editors holding a path `match` accepts that the explorer moved it — `remap`
   *  gives the new path — or deleted it, when `remap` answers `null`. */
  const recallIslandsUnder = useCallback(
    (match: (path: string) => boolean, remap: (path: string) => string | null) => {
      const current = projectRef.current;
      if (!current || islandPath !== null) return;
      for (const path of islandPaths(current.id)) {
        if (!match(path)) continue;
        const label = islandHolding(current.id, path);
        if (label) recallIsland(label, remap(path));
      }
    },
    [islandPath],
  );

  /** Re-points open tabs after the explorer moves a file or folder, so a moved file keeps its
   * tab (and its unsaved edits) instead of leaving one aimed at a path that no longer exists.
   * Moving a *folder* re-points everything under it. The old Monaco model is left behind and
   * swept by the disposal effect, since the path — and therefore the model URI — changed. */
  /** A path is gone from disk. Any tab showing it — or, for a folder, anything under it — closes
   * without asking: there is nothing left to save it back to. */
  const handlePathRemoved = useCallback((removed: string) => {
    const gone = (p: string) => p === removed || p.startsWith(`${removed}/`);
    // A file a floating editor holds goes the same way there: it has nothing left to save to either.
    recallIslandsUnder(gone, () => null);
    const affected = tabsRef.current.map((tab) => tab.path).filter(gone);
    if (affected.length === 0) return;
    let next = groupsRef.current;
    for (const path of affected) {
      // A file open in two splits has to be closed in each of them.
      for (;;) {
        const holder = next.find((g) => g.paths.includes(path));
        if (!holder) break;
        next = closeTabInGroups(next, holder.id, path);
      }
    }
    setGroups(next);
    if (!next.some((g) => g.id === activeGroupIdRef.current)) setActiveGroupId(next[0].id);
    setTabs((prev) => prev.filter((tab) => !gone(tab.path)));
  }, [recallIslandsUnder]);

  const handlePathMoved = useCallback((from: string, to: string) => {
    const remap = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p);
    // A floating editor is named after its file, so it cannot follow a move: it comes home under
    // the new name, buffer and all, and lands here as a tab.
    recallIslandsUnder((p) => p === from || p.startsWith(`${from}/`), remap);
    setTabs((prev) => prev.map((tab) => ({ ...tab, path: remap(tab.path) })));
    setGroups((prev) =>
      prev.map((g) => ({
        ...g,
        paths: g.paths.map(remap),
        activePath: g.activePath ? remap(g.activePath) : null,
      })),
    );
  }, [recallIslandsUnder]);

  /**
   * What the main window says to a floating editor about its file: jump to a line (an open over
   * there landed on it), or the explorer moved or deleted it. A deleted file closes the way it does
   * there, without asking — there is nothing left to save it to. A moved one cannot stay: the window
   * is named after its file, so it goes home under the new name, edits and all.
   */
  useEffect(() => {
    if (islandPath === null) return;
    return onWindowMessage((message, from) => {
      if (from !== MAIN_LABEL) return;
      const path = tabsRef.current[0]?.path ?? islandPath;
      if (message.kind === "island-reveal") {
        openHit(path, message.line, message.column);
      } else if (message.kind === "island-recall") {
        if (message.movedTo === null) {
          handlePathRemoved(path);
          return;
        }
        const movedTo = message.movedTo;
        commitTabs((prev) => prev.map((tab) => (tab.path === path ? { ...tab, path: movedTo } : tab)));
        void giveBackRef.current(false).then((ok) => {
          if (ok) void getCurrentWindow().close().catch(() => {});
          else pushErrorToast(tRef.current("editor.island.returnFailed"));
        });
      }
    });
  }, [islandPath, openHit, handlePathRemoved, commitTabs]);

  /**
   * The flat group list as the grid it describes: columns in order, each holding its stack.
   *
   * Groups of one column are contiguous — `editorGroups` maintains that — so this is a single pass
   * that starts a new column whenever the id changes, and the list stays the single source of order
   * for everything else in this file.
   */
  const columns = useMemo(() => {
    const out: { id: string; groups: EditorGroup[] }[] = [];
    for (const group of groups) {
      const current = out[out.length - 1];
      if (current && current.id === group.column) current.groups.push(group);
      else out.push({ id: group.column, groups: [group] });
    }
    return out;
  }, [groups]);

  // Splitting (or closing) a group re-divides the row evenly, which is what VS Code does and the
  // only sane answer for an arbitrary number of panes: any other rule has to invent where the new
  // group's width came from. Widths are only reset when the *count* changes, so dragging a
  // boundary sticks until the next split.
  const columnCount = columns.length;
  useLayoutEffect(() => {
    const row = groupsRowRef.current;
    if (!row || columnCount < 2) {
      setGroupWidths([]);
      return;
    }
    // The drag handles sit between the panes and take real space out of the row.
    const share = (row.clientWidth - HANDLE_WIDTH * (columnCount - 1)) / columnCount;
    setGroupWidths(Array.from({ length: columnCount - 1 }, () => Math.max(GROUP_MIN, Math.floor(share))));
  }, [columnCount]);

  /**
   * The same even division down each column, and for the same reason.
   *
   * Keyed by *how the columns are stacked* rather than by the group count: a tab moving between two
   * panes that are already there changes neither, so the heights somebody dragged stay put, while
   * splitting or closing a pane re-divides the column it happened in.
   */
  const stacking = columns.map((column) => `${column.id}:${column.groups.length}`).join("|");
  useLayoutEffect(() => {
    const row = groupsRowRef.current;
    if (!row) return;
    const next: Record<string, number[]> = {};
    for (const column of columns) {
      if (column.groups.length < 2) continue;
      const share = (row.clientHeight - HANDLE_WIDTH * (column.groups.length - 1)) / column.groups.length;
      next[column.id] = Array.from({ length: column.groups.length - 1 }, () =>
        Math.max(ROW_MIN, Math.floor(share)),
      );
    }
    setGroupHeights(next);
    // `columns` is rebuilt on every group change; `stacking` is the part of it this cares about.
  }, [stacking]);

  /** The tab width Monaco resolved for the file being snapped, so an indented snapshot lines up
   * the way the editor showed it. */
  const snapTabSize = useMemo(() => {
    if (!codeSnap || !project) return 2;
    const model = monaco.editor.getModel(monaco.Uri.parse(modelPathFor(project, codeSnap.path)));
    return model?.getOptions().tabSize ?? 2;
  }, [codeSnap, project]);

  if (!project) {
    return <EmptyState icon={FileCode} title={t("editor.noProject")} />;
  }

  const renderGroup = (group: EditorGroup) => (
    <EditorPane
      key={group.id}
      groupId={group.id}
      project={project}
      // Registry lookup per path: tab order belongs to the group, file state is shared.
      tabs={group.paths.flatMap((p) => tabs.find((tab) => tab.path === p) ?? [])}
      pinnedPaths={group.pinned}
      activePath={group.activePath}
      focused={group.id === activeGroupId}
      monacoTheme={monacoTheme}
      themeMode={resolved}
      fileDiffFor={fileDiffFor}
      saving={saving}
      reveal={reveal?.groupId === group.id ? reveal.request : null}
      onRevealDone={clearReveal}
      onFocus={() => focusGroup(group.id)}
      onSelect={(path) => setGroupActive(group.id, path)}
      onClose={(path) => void closeTab(group.id, path)}
      onPin={(path) => patchTab(path, { preview: false })}
      onDropTab={dropTab}
      // Typing in a preview tab promotes it to a permanent one, exactly like VS Code.
      onChange={changeTab}
      // Leaving diff view forgets which commit was being compared. One rule in one place: without it,
      // a tab that once showed a commit's change would keep showing *that* commit every time the diff
      // toggle was pressed again, for the rest of the tab's life — and the toggle's promise is "the
      // change this file has", not "the last thing you clicked on in it". A comparison with the disk
      // is forgotten the same way.
      onViewMode={(path, mode: ViewMode) =>
        patchTab(path, mode === "diff" ? { viewMode: mode } : { viewMode: mode, compare: null, diskText: null })
      }
      onSave={() => group.activePath && void save(group.activePath)}
      onReload={(path, opts) => void reloadTab(path, opts)}
      onWebNavigate={navigateWeb}
      onDiskAction={diskAction}
      // Only for a diagram file. Not a disabled button on every other file — there is nothing to
      // explain about a bridge that does not apply, and a permanently greyed-out icon in a five-icon
      // toolbar is worse than an absent one.
      onOpenInDiagrams={
        isDiagramPath(group.activePath)
          ? () => group.activePath && void openInDiagrams(group.activePath)
          : null
      }
      onCodeSnap={setCodeSnap}
      // Lands in the pane that was clicked without being told which: the pane's capture-phase
      // `onMouseDown` made it the active group before Monaco's own mousedown ran, and `openDiffTab`
      // opens into the active group.
      onOpenCommitDiff={(path, compare) => void openDiffTab(path, compare)}
      registerCapture={registerCapture}
      registerBookmarkToggle={registerBookmarkToggle}
      registerChangeNav={registerChangeNav}
      // Always available — VS Code lets you keep splitting, and each press splits *this* group
      // rather than whichever one happens to hold focus. Not in a floating editor, which is its one
      // file and nothing beside it.
      onSplit={group.activePath && islandPath === null ? (down) => splitGroup(group.id, undefined, down ? "down" : "right") : null}
      onCloseGroup={groups.length > 1 ? () => closeGroup(group.id) : null}
      onNewUntitled={islandPath === null ? () => newUntitled(group.id) : null}
      // Dragged out of the window, a tab becomes a floating editor where it was let go — the main
      // window's editor only, the one floating editors hand their files back to.
      onDetach={canDetach ? (payload, screen) => void detachTab(payload.path, screen) : undefined}
      // Right-clicking a tab acts on *that* tab and *this* group, which is why these close over
      // the group rather than reading whichever one happens to have focus.
      tabMenu={{
        togglePinned: (path) => togglePinned(group.id, path),
        closeAll: () => void closeAllTabs(group.id),
        closeOthers: (path) => void closeTabsWhere(group.id, (paths) => paths.filter((p) => p !== path)),
        closeToRight: (path) => void closeTabsWhere(group.id, (paths) => paths.slice(paths.indexOf(path) + 1)),
        closeSaved: () => void closeTabsWhere(group.id, (paths, dirty) => paths.filter((p) => !dirty(p))),
        compareWithSaved: (path) => {
          const tab = tabsRef.current.find((item) => item.path === path);
          if (tab) useCompareStore.getState().compareWithSaved(path, tab.content);
        },
        isDirty: (path) => tabsRef.current.some((tab) => tab.path === path && tab.content !== tab.originalContent),
        copyPath,
        // A floating editor has no explorer to show the file in, and no room to split it into.
        revealInTree: islandPath === null ? revealInTree : undefined,
        splitRight: islandPath === null ? (path) => splitGroup(group.id, path) : undefined,
        splitDown: islandPath === null ? (path) => splitGroup(group.id, path, "down") : undefined,
        saveAll: () => void saveAll(),
        moveToWindow: canDetach ? (path, screen) => void detachTab(path, screen) : undefined,
        returnToMain:
          islandPath !== null ? () => void useFileIslandStore.getState().giveBack?.(true) : undefined,
      }}
    />
  );

  // A floating editor is its file and nothing else: no rail, no explorer, no docks, no status line —
  // the window's own title bar says what it holds. The snapshot stays, because its button does.
  if (islandPath !== null) {
    return (
      <div className="relative flex h-full min-h-0 flex-col">
        <div className="flex min-h-0 flex-1">
          {groups.map((group) => (
            <div key={group.id} className="flex min-h-0 min-w-0 flex-1">
              {renderGroup(group)}
            </div>
          ))}
        </div>
        {codeSnap && (
          <CodeSnapModal
            target={codeSnap}
            theme={activeCodeTheme}
            tabSize={snapTabSize}
            onClose={() => setCodeSnap(null)}
          />
        )}
      </div>
    );
  }

  return (
    // No header strip: the project and branch it used to repeat are already in the status bar,
    // and the row it occupied is worth more as editor.
    //
    // `data-cf-editor-drop` marks how far the file drop reaches: everything the editor draws, rail
    // and tree included. It is a marker rather than a handler because the drop is delivered by the
    // platform, off the DOM event path — see the listener above.
    <div ref={viewRootRef} data-cf-editor-drop className="relative flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        {/* Activity rail: the panel toggles up top, one-shot actions pinned to the bottom the
            way an editor keeps its settings gear there. */}
        <div
          data-tour="editor-rail"
          className="flex w-10 shrink-0 flex-col items-center gap-1 border-r border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-sunken)_55%,var(--cf-surface))] py-2"
        >
          {/* The chord in each tooltip comes from the binding registry, drawn as a key cap beside
              the name, never from a string next to the label: two of these used to carry a
              hand-written "(Ctrl+Shift+F)" that said Ctrl on a Mac and went stale the moment anyone
              rebound it. All five panels have a binding now, so every tooltip carries one — a rail
              where some glyphs answer "and the key?" and some don't is the surprise this avoids. (The icon
              panel is the one exception, and says why where it is listed.)
              `aria-label` stays the bare name — a screen reader announces the key from the
              binding, not from the accessible name. */}
          {(
            [
              { id: "files", shortcut: "editor.explorer", icon: Files, label: t("editor.explorer") },
              { id: "search", shortcut: "editor.findInProject", icon: Search, label: t("editor.searchInProject") },
              { id: "anchors", shortcut: "editor.anchors", icon: Tags, label: t("anchors.title") },
              { id: "bookmarks", shortcut: "editor.bookmarks", icon: Bookmark, label: t("bookmarks.title") },
              { id: "debug", shortcut: "editor.debug", icon: Bug, label: t("debug.title") },
              // Under the debugger, as asked: which icon pack this repository is drawn with. The one
              // panel with no chord of its own — a choice made now and then, not a place to go to.
              { id: "icons", shortcut: null, icon: Palette, label: t("icons.panelTitle") },
            ] as const
          ).map(({ id, icon: Icon, label, shortcut }) => {
            // With the column put away nothing is open, so nothing wears the mark — VS Code's
            // activity bar does the same, and a lit icon over an absent panel would be a lie.
            const open = !sideHidden && !treeFold.collapsed && sidePanel === id;
            return (
              // A full-width row around the button, so the marker can stand on the rail's own left
              // edge, where VS Code's activity bar marks the open view.
              <div key={id} className="relative flex w-full justify-center">
                {/* A bar in the accent beside the open panel, on top of its fill (user ask, 2026-10-01:
                    a vertical bar saying which one is selected) — the mark the view tabs and the
                    projects panel wear. Outside the tooltip: its `contents` wrapper takes its first
                    child for the control. The one-shot actions below are never "open" and get none. */}
                {open && (
                  <ActiveMarker layoutId="cf-editor-rail-mark" color="var(--cf-accent-fill)" className="left-0 inset-y-1.5" />
                )}
                <Tooltip side="right" label={label} trailing={shortcut ? keyCap(shortcut) : undefined}>
                  <button
                    // The open panel's own icon puts the column away; any other icon — or this one
                    // again — brings it back showing that panel.
                    data-fit-door="editorTreeWidth"
                    onClick={() => (!open ? showSidePanel(id) : treeFold.overlay ? treeFold.close() : setSideHidden(true))}
                    aria-label={label}
                    aria-pressed={open}
                    className={railButtonClass(open)}
                  >
                    {open && <ActivePill layoutId="cf-editor-rail-pill" />}
                    <Icon size={16} className="relative" />
                    {/* A live session is worth seeing from any panel — it's a running process. */}
                    {id === "debug" && debugStatus !== "idle" && (
                      <span
                        className={`absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ${
                          debugStatus === "paused" ? "bg-[var(--cf-warning)]" : "bg-[var(--cf-success)]"
                        }`}
                      />
                    )}
                  </button>
                </Tooltip>
              </div>
            );
          })}
          {/* The actions, below the panels. `mt-auto` is on the first of them and nowhere else —
              it is what opens the gap that separates them from the five views above, and a second
              one would split the cluster in half.

              Go to file leads them rather than getting a strip of its own: it's an action, not a
              panel, and it has to be reachable with no file open — which the tab bar isn't.

              Editing the icon rules stays a tab under Settings → Editor: the profiles are global
              (see `iconRulesStore`), a preference every repository shares. *Choosing* one is about
              this repository, which is why that part is back in the rail — the Icons panel above. */}
          <Tooltip side="right" label={t("editor.goToFile")} trailing={keyCap("editor.goToFile")}>
            <button
              onClick={() => openEverywhere("files")}
              aria-label={t("editor.goToFile")}
              className={iconButtonClass({ size: "md", className: "mt-auto" })}
            >
              <FileSearch size={16} />
            </button>
          </Tooltip>
          <Tooltip side="right" label={t("shortcuts.title")} trailing={keyCap("app.shortcuts")}>
            <button
              // Scoped: this button lives in the editor's own rail, so it answers for the editor.
              // The whole sheet is still a ⌘⌥K away.
              onClick={() => useUiStore.getState().toggleShortcutsModal(["editor"])}
              aria-label={t("shortcuts.title")}
              className={iconButtonClass({ size: "md" })}
            >
              <Keyboard size={16} />
            </button>
          </Tooltip>
        </div>
        <div
          ref={treeColRef}
          // Put away with `display`, not unmounted — see `sideHidden`. A class would have to win
          // against whatever `display` `explorerClass` sets, and an inline style simply does.
          {...treeFold.panelProps}
          style={{ ...treeFold.panelProps.style, display: sideHidden || treeFold.collapsed ? "none" : undefined }}
          data-tour="editor-tree"
          // The explorer column of the shared anatomy: a half-step into the sunken tone, with its
          // own hairline on the right — which is why the handle beside it draws none. The tree owns
          // its own scroll area (below its toolbar), so this wrapper only clips — scrolling it too
          // would carry the toolbar out of view.
          className={`${explorerClass} overflow-hidden`}
        >
          {/* Explorer, find-in-project, anchors or the debugger — same column VS Code uses for
              all of them, since each wants the width more than a file tree does. */}
          {sidePanel === "search" ? (
            <SearchPanel
              repoPath={project.local_path}
              fsNonce={fsNonce}
              dirtyBuffers={dirtyBuffers}
              onOpenHit={openHit}
              onOpenEditor={openScratch}
              onClose={() => showSidePanel("files")}
            />
          ) : sidePanel === "anchors" ? (
            <AnchorsPanel
              repoPath={project.local_path}
              activePath={activePath}
              activeContent={activeContent}
              onOpenAnchor={openHit}
            />
          ) : sidePanel === "bookmarks" ? (
            <BookmarksPanel onOpen={openHit} />
          ) : sidePanel === "icons" ? (
            <IconProfilePanel />
          ) : sidePanel === "debug" ? (
            <DebugPanel
              repoPath={project.local_path}
              suggestedProgram={activeAbsolutePath}
              startRequest={debugStart}
              onStartHandled={() => setDebugStart(null)}
              onOpenFile={openHit}
              onOpenFrame={(file, line) => {
                // Frames carry absolute paths; the editor opens repo-relative ones.
                const root = normalizePath(`${project.local_path}/`);
                const normalized = normalizePath(file);
                if (normalized.startsWith(root)) openHit(normalized.slice(root.length), line);
              }}
            />
          ) : (
            <FileTree
              repoPath={project.local_path}
              projectId={project.id}
              activePath={activePath}
              tabSelectionVersion={tabSelectionVersion}
              visible={onScreen && !sideHidden && !treeFold.collapsed}
              onSelectFile={selectFileInTree}
              onOpenFile={openFileInTree}
              onPathMoved={handlePathMoved}
              onPathRemoved={handlePathRemoved}
              command={explorerCommand}
              changedPaths={changedPaths}
              changedDirs={changedDirs}
              fsNonce={fsNonce}
              onRefresh={forceReload}
              onOpenScratch={openScratch}
              onOpenInDiagrams={openInDiagrams}
              onSendToNotes={sendFileToNotes}
              onPreviewInBrowser={previewInBrowser}
            />
          )}
        </div>
        {/* Nothing to resize while the column is put away; its width is kept for when it returns. */}
        {!sideHidden && !treeFold.collapsed && (
          <PanelSeam
            fold={treeFold}
            axis="x"
            value={treeFold.width}
            min={TREE_MIN}
            max={TREE_MAX}
            onChange={(w) => setSize("editorTreeWidth", w)}
            onCommit={(w) => commitSize("editorTreeWidth", w)}
            live={(w) => {
              if (treeColRef.current) treeColRef.current.style.width = `${w}px`;
            }}
            seamless
            // Put away, not folded to a bar: the rail beside it is already the way back.
            onCollapse={() => setSideHidden(true)}
          />
        )}
        {/* Every group but the last carries an explicit width; the last takes the remainder, so
            the row fills exactly and a drag only ever moves one boundary. `GROUP_MIN` is a real
            floor — past the point where the panes stop fitting, the row scrolls rather than
            squeezing controls out of reach. */}
        {/* The groups over the Problems / results panel, which spans the groups and nothing else:
            what it lists is about the code, and the tree beside it keeps its full height. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={groupsRowRef} className="flex min-h-0 min-w-0 flex-1 overflow-x-auto">
            {/* A row of columns, each a stack of panes — the two axes a tab can be dropped against.
                A column with one group in it is exactly the old layout, which is what every split
                made before this existed still looks like. */}
            {columns.map((column, i) => {
              const lastColumn = i === columns.length - 1;
              const heights = groupHeights[column.id] ?? [];
              return (
                <Fragment key={column.id}>
                  {i > 0 && (
                    <ResizeHandle
                      axis="x"
                      value={groupWidths[i - 1] ?? GROUP_MIN}
                      min={GROUP_MIN}
                      max={GROUP_MAX}
                      onChange={(w) => setGroupWidths((prev) => prev.map((v, k) => (k === i - 1 ? w : v)))}
                      onCommit={() => {}}
                    />
                  )}
                  <div
                    style={
                      lastColumn
                        ? { minWidth: GROUP_MIN }
                        : { width: groupWidths[i] ?? GROUP_MIN, minWidth: GROUP_MIN }
                    }
                    className={`flex min-w-0 flex-col ${lastColumn ? "flex-1" : "shrink-0"}`}
                  >
                    {column.groups.map((group, j) => {
                      const lastRow = j === column.groups.length - 1;
                      return (
                        <Fragment key={group.id}>
                          {j > 0 && (
                            <ResizeHandle
                              axis="y"
                              value={heights[j - 1] ?? ROW_MIN}
                              min={ROW_MIN}
                              max={GROUP_MAX}
                              onChange={(h) =>
                                setGroupHeights((prev) => ({
                                  ...prev,
                                  [column.id]: (prev[column.id] ?? []).map((v, k) => (k === j - 1 ? h : v)),
                                }))
                              }
                              onCommit={() => {}}
                            />
                          )}
                          <div
                            style={
                              lastRow
                                ? { minHeight: ROW_MIN }
                                : { height: heights[j] ?? ROW_MIN, minHeight: ROW_MIN }
                            }
                            className={`flex min-h-0 ${lastRow ? "flex-1" : "shrink-0"}`}
                          >
                            {renderGroup(group)}
                          </div>
                        </Fragment>
                      );
                    })}
                  </div>
                </Fragment>
              );
            })}
          </div>
          {panelOpen && (
            <>
              <ResizeHandle
                axis="y"
                value={panelHeight}
                min={PANEL_MIN}
                max={PANEL_MAX}
                // Anchored to the bottom, so dragging up — toward the code — has to grow it.
                invert
                onChange={(h) => setSize("editorPanelHeight", h)}
                onCommit={(h) => commitSize("editorPanelHeight", h)}
                live={(h) => {
                  if (panelBoxRef.current) panelBoxRef.current.style.height = `${h}px`;
                }}
              />
              <div ref={panelBoxRef} style={{ height: panelHeight }} className="flex min-h-0 shrink-0 flex-col">
                <EditorBottomPanel onOpen={openHit} repoPath={project.local_path} projectId={project.id} activeFile={activePath} />
              </div>
            </>
          )}
        </div>
        {/* The right-hand dock: a rail of panel buttons at the window's edge — Changes, Outline, and
            Conflicts while git has something half done — and the one open panel beside it (user
            ask, 2026-12-12). One panel at a time; the open one's button puts it away.

            Changes is the same panel the Changes screen is. Its rows open files here instead of
            into a diff pane of their own — see `ChangesPanel` — which is what makes it a companion
            to the editor rather than a second copy of a screen the app already has.

            The panel appears at its width with its contents fading in (`cf-panel-in`, opacity
            only): a width tween relaid out the whole window — Monaco included — on every frame. */}
        {rightPanel && !rightFold.collapsed && (
          <div className="cf-panel-in flex min-h-0 shrink-0">
            <PanelSeam
              fold={rightFold}
              axis="x"
              value={rightFold.width}
              min={CHANGES_MIN}
              max={CHANGES_MAX}
              // Anchored to the right, so dragging left — toward the code — has to grow it.
              invert
              onChange={(w) => setSize("editorChangesWidth", w)}
              onCommit={(w) => commitSize("editorChangesWidth", w)}
              live={(w) => {
                if (changesColRef.current) changesColRef.current.style.width = `${w}px`;
              }}
              onCollapse={() => setRightPanel(null)}
              // The inspector draws its own hairline on the left; a second one here, a pixel away,
              // read as a doubled edge.
              seamless
            />
            <div ref={changesColRef} {...rightFold.panelProps} className={`${inspectorClass} overflow-hidden`}>
              {rightPanel === "changes" ? (
                <ChangesPanel onOpenFile={openChangedFile} onOpenDiff={(path) => void openDiffTab(path)} activePath={activePath} />
              ) : rightPanel === "outline" ? (
                <OutlinePanel />
              ) : (
                <ConflictsPanel
                  projectId={project.id}
                  onOpen={(path) => void openFile(path, { pin: true })}
                  onBeforeResolve={saveBeforeResolve}
                />
              )}
            </div>
          </div>
        )}
        <div
          style={{ width: RAIL_W }}
          className="flex shrink-0 flex-col items-center gap-1 border-l border-[var(--cf-border)] bg-[color-mix(in_oklab,var(--cf-sunken)_55%,var(--cf-surface))] py-2"
        >
          {(
            [
              { id: "changes", icon: GitBranch, label: t("editor.toggleChanges"), shortcut: "editor.changes", badge: uncommittedCount, tone: "warning" },
              { id: "outline", icon: ListTree, label: t("editor.outline"), shortcut: "editor.outline", badge: 0, tone: "warning" },
              ...(conflictsActive
                ? [{ id: "conflicts", icon: GitMerge, label: t("editor.conflicts"), shortcut: null, badge: conflictCount, tone: "danger" }]
                : []),
            ] as const
          ).map(({ id, icon: Icon, label, shortcut, badge, tone }) => {
            const open = rightPanel === id && !rightFold.collapsed;
            return (
              <div key={id} className="relative flex w-full justify-center">
                {open && (
                  <ActiveMarker layoutId="cf-editor-rrail-mark" color="var(--cf-accent-fill)" className="right-0 inset-y-1.5" />
                )}
                <Tooltip side="left" label={label} trailing={shortcut ? keyCap(shortcut) : undefined}>
                  <button
                    data-fit-door="editorChangesWidth"
                    onClick={() => (rightPanel === id && rightFold.collapsed ? rightFold.expand() : setRightPanel(open ? null : (id as RightPanel)))}
                    aria-label={label}
                    aria-pressed={open}
                    className={railButtonClass(open)}
                  >
                    {open && <ActivePill layoutId="cf-editor-rrail-pill" />}
                    <Icon size={16} className="relative" />
                    {/* Only while shut: open, the panel itself is the count. The number in the
                        yellow the tab bar's «Cambios» counts in — red for conflicts — not a dot
                        that only says «some». */}
                    {!open && badge > 0 && (
                      <span
                        title={id === "changes" ? t("tabbar.uncommittedCount", { n: badge }) : undefined}
                        className={`absolute -right-1 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ${
                          tone === "danger"
                            ? "bg-[color-mix(in_oklab,var(--cf-danger)_22%,var(--cf-surface))] text-[var(--cf-danger)]"
                            : "bg-[color-mix(in_oklab,var(--cf-warning)_22%,var(--cf-surface))] text-[var(--cf-warning)]"
                        }`}
                      >
                        {badge > 99 ? "99+" : badge}
                      </span>
                    )}
                  </button>
                </Tooltip>
              </div>
            );
          })}
        </div>
        {/* The three-way editor, for the «Comparar» lens over a conflict in an open file — drawn here
            only when no Changes panel is mounted to draw it (see `ConflictModalHost`). */}
        <ConflictModalHost />
      </div>
      {/* The Editor's own status line — see `EditorStatusLine`. A row of this view, not of the app's
          status bar, because everything on it is about the file in front of you. */}
      <EditorStatusLine />
      {/* The drop affordance: an outline around what will take the files, and a banner naming the
          folder they will land in — named rather than merely lit, because the same gesture lands
          somewhere different depending on which row the pointer is over, and a copy that went to
          the wrong folder is only discovered later. Nothing is dimmed: the tree underneath is what
          the drop is being aimed with. `pointer-events-none` so this can never become what the
          next hit test finds under the cursor. */}
      {dropDir !== null && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-end justify-center pb-8 ring-2 ring-inset ring-[var(--cf-accent)]">
          <div className="flex items-center gap-2.5 rounded-lg border border-[var(--cf-accent)] bg-[var(--cf-surface-raised)] px-4 py-2.5 shadow-[var(--cf-shadow)]">
            <FolderInput size={16} className="shrink-0 text-[var(--cf-accent)]" />
            <span className="text-[13px] font-medium text-[var(--cf-text)]">
              {t("editor.dropHint", { dir: dropDir || project.name })}
            </span>
          </div>
        </div>
      )}
      {comparePair && (
        <CompareFilesModal
          repoPath={project.local_path}
          left={comparePair.left}
          right={comparePair.right}
          buffer={comparePair.buffer}
          label={comparePair.label}
        />
      )}
      {everywhere && (
        <SearchEverywhere
          repoPath={project.local_path}
          request={everywhere}
          activePath={activePath && !isScratchPath(activePath) ? activePath : null}
          onOpenFile={(path) => void openFile(path, { pin: true })}
          onOpenAt={(path, line, column) => openHit(path, line, column)}
          onOpenSide={(path, line) =>
            void openFile(path, { pin: true }).then(() => {
              splitGroup(undefined, path);
              if (line) requestAnimationFrame(() => openHit(path, line));
            })
          }
          onClose={() => setEverywhere(null)}
        />
      )}
      {paletteOpen && (
        <FilePalette
          repoPath={project.local_path}
          onPick={(path) => void openFile(path, { pin: true })}
          onClose={() => setPaletteOpen(false)}
          recentOnly={paletteRecent}
        />
      )}
      {codeSnap && (
        <CodeSnapModal
          target={codeSnap}
          theme={activeCodeTheme}
          tabSize={snapTabSize}
          onClose={() => setCodeSnap(null)}
        />
      )}
    </div>
  );
}
