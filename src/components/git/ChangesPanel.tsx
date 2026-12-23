import { CollapsedPanelBar, PanelSeam, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Columns2,
  FileText,
  Files,
  FolderTree,
  GitCommitHorizontal,
  List,
  ListMinus,
  ListPlus,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Undo2,
  Copy,
  History,
  Check,
  Boxes,
  GitMerge,
  EyeOff,
  GitCompareArrows,
  HardDrive,
  Search,
  Space,
  UploadCloud,
  UserPlus,
  X,
  MessageSquareText,
} from "lucide-react";
import { Checkbox } from "../common/Checkbox";
import {
  extensionPatternFor,
  ignorePatternFor,
  messageHistory,
  person,
  readMessageHistory,
  rememberMessage,
  withIgnored,
  withTrailer,
} from "../../lib/commitMessage";
import { useRevisionCompareStore } from "../../state/revisionCompareStore";
import { AiSparkles } from "../common/AiGlyph";
import type { LucideIcon } from "lucide-react";
import {
  commitTargetDrift,
  commitTargetOf,
  repoDisplayName,
  useRepoStore,
  type CommitTarget,
} from "../../state/repoStore";
import { commitTargetLabel } from "../../lib/commitTargetLabel";
import { useBlameStore } from "../../state/blameStore";
import { useCommitDraft, useCommitDraftStore } from "../../state/commitDraftStore";
import { useLayoutStore } from "../../state/layoutStore";
import { DiffView } from "./DiffView";
import type { DiffSides } from "./BinaryDiff";
import { EmptyState } from "../common/EmptyState";
import { Button } from "../common/Button";
import { FileGlyph } from "../common/FileGlyph";
import { CollapsibleSection } from "../common/CollapsibleSection";
import { BouncingDots } from "../common/BouncingDots";
import {
  generateCommitMessage,
  getEffectiveIdentity,
  getFileDiff,
  getStagedDiff,
  headCommitMessage,
  readFileText,
  scanStagedSecrets,
  writeFileText,
} from "../../lib/tauri/commands";
import { ChatModelPicker } from "../ai/ChatModelPicker";
import { diffToText } from "../../lib/diffText";
import { parseClaudeError, quotaRetryText } from "../../lib/claudeError";
import { confirmAction } from "../../state/confirmStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../state/toastStore";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { ThinkingOrb } from "../common/ThinkingOrb";
import { FileHistoryModal } from "./FileHistoryModal";
import { fileStatusColor, fileStatusLabelKey, fileStatusLetter } from "../../lib/fileStatus";
import { buildFileTree, type FileTreeNode } from "../../lib/buildFileTree";
import { splitPath } from "../../lib/splitPath";
import { useLanguageStore, useT } from "../../state/languageStore";
import { notify } from "../../state/notificationStore";
import { viewOnScreen } from "../../lib/notifyOnScreen";
import { ConflictsBanner } from "./ConflictsBanner";
import { SecretScanModal } from "./SecretScanModal";
import { useUiStore } from "../../state/uiStore";
import { askInRepoChat, openAnalysis } from "../../lib/aiPanelNav";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { isCancellation, newRunId, useAiRunStore } from "../../state/aiRunStore";
import { usePreferencesStore } from "../../state/preferencesStore";
import { riseDelay } from "../../lib/rise";
import { useMinimumSpin } from "../../lib/useMinimumSpin";
import { useGitToolsStore } from "../../state/gitToolsStore";
import { useConflictEditorStore } from "../../state/conflictEditorStore";
import { RepoFeaturesBadge } from "./RepoFeaturesBadge";
import { actionButtonClass } from "./actionButton";
import type { DiffStaging } from "./StagingDiff";
import { gitLfsTrack, type SubmoduleInfo } from "../../lib/tauri/gitCommands";
import type { FileDiffInfo, FileStatusEntry, SecretHit } from "../../types/domain";
import { useMultiDiffStore } from "../../state/multiDiffStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import type { ShortcutHandler } from "../../lib/shortcutTypes";
import type { ShortcutId } from "../../lib/shortcuts";

const LIST_MIN = 220;

/** The commands the panel answers. Listed once so the hook above the early return can register them
 *  all, whatever the render below it decides they do. */
const PANEL_KEYS = [
  "git.commit",
  "git.commitAndPush",
  "git.generateMessage",
  "git.toggleStage",
  "git.openFileDiff",
  "git.discardFile",
  "git.stageAll",
  "git.unstageAll",
] as const satisfies readonly ShortcutId[];
const LIST_MAX = 520;

/** 1-based line of the first change in a file's diff, so opening it in the editor lands on the
 * change instead of at the top of the file. A deleted line has no counterpart on the new side —
 * fall back to the first line the hunk does map, and to the file top when it maps none. */
function firstChangedLine(files: FileDiffInfo[]): number | undefined {
  for (const file of files) {
    for (const hunk of file.hunks) {
      const changed = hunk.lines.find((l) => l.origin !== " " && l.new_lineno !== null);
      if (changed?.new_lineno) return changed.new_lineno;
      const anchor = hunk.lines.find((l) => l.new_lineno !== null);
      if (anchor?.new_lineno) return anchor.new_lineno;
    }
  }
  return undefined;
}

/**
 * A cheap identity for "this file's change, as git currently sees it right now".
 *
 * The store's `workingDiff`/`stagedDiff` are rebuilt from scratch on every watcher tick, so their
 * objects have a fresh identity several times a second even when nothing about the file moved.
 * Keying the full-context fetch below on that identity would put an IPC round trip on every tick —
 * exactly the cost this whole change exists to remove. So the fetch is keyed on the *content* of
 * the change instead: every added and removed line verbatim, plus the hunk headers that place them.
 * Two ticks that found the same diff produce the same string and nothing is refetched; any real
 * edit changes it and the pane reloads.
 *
 * Context lines are deliberately left out — they are what the narrow diff is missing, so including
 * them would make the signature depend on the very thing it cannot see.
 *
 * (`EditorPane` carries its own copy of this for its diff tab. Worth lifting into `lib/diffText.ts`
 * if a third caller ever appears.)
 */
function diffSignature(file: FileDiffInfo | undefined): string | null {
  if (!file) return null;
  const parts: string[] = [file.status, file.new_path ?? "", file.old_path ?? ""];
  for (const hunk of file.hunks) {
    parts.push(hunk.header);
    for (const line of hunk.lines) {
      if (line.origin !== " ") parts.push(`${line.origin}${line.old_lineno ?? ""}:${line.new_lineno ?? ""}:${line.content}`);
    }
  }
  return parts.join("\0");
}

/** A commit as the user asked for it, read at the click and carried through every await after it. */
interface CommitRequest {
  target: CommitTarget;
  message: string;
  amend: boolean;
  after: "none" | "push";
}

/** What the pre-commit secret scan answered: nothing found, something found, or no answer at all. */
type SecretScanOutcome =
  | { kind: "clean" }
  | { kind: "hits"; hits: SecretHit[] }
  | { kind: "unverified"; error: string };

function classifySecretScan(hits: SecretHit[]): SecretScanOutcome {
  return hits.length > 0 ? { kind: "hits", hits } : { kind: "clean" };
}

function UnpushedCommitsSection() {
  const unpushedCommits = useRepoStore((s) => s.unpushedCommits);
  const undoCommit = useRepoStore((s) => s.undoCommit);
  const busy = useRepoStore((s) => s.busy);
  const t = useT();

  if (unpushedCommits.length === 0) return null;

  return (
    <div className="mb-3">
      <CollapsibleSection
        icon={GitCommitHorizontal}
        title={t("changes.unpushedCommits", { n: unpushedCommits.length })}
        defaultOpen
      >
        <p className="mb-1.5 px-1 text-[11px] text-[var(--cf-text-muted)]">{t("changes.unpushedHint")}</p>
        <div className="space-y-0.5">
          {unpushedCommits.map((c, i) => (
            <div
              key={c.id}
              style={riseDelay(i)}
              className="cf-rise flex items-center gap-2 rounded-md px-1.5 py-1 text-[12px] hover:bg-[var(--cf-hover)]"
            >
              <span className="flex-1 min-w-0 truncate">{c.summary}</span>
              <span className="shrink-0 font-mono text-[10.5px] text-[var(--cf-text-muted)]">{c.short_id}</span>
              <button
                type="button"
                disabled={i !== 0 || busy}
                title={i === 0 ? t("changes.undoThis") : t("changes.undoAboveFirst")}
                aria-label={t("changes.undoThis")}
                onClick={async () => {
                  if (await confirmAction(t("changes.undoConfirm", { summary: c.summary }))) {
                    void undoCommit(c.id);
                  }
                }}
                className={actionButtonClass("danger", { onRow: true, className: "-my-0.5" })}
              >
                <RotateCcw size={12} />
              </button>
            </div>
          ))}
        </div>
      </CollapsibleSection>
    </div>
  );
}

interface RowAction {
  icon: LucideIcon;
  title: string;
  onClick: () => void;
  danger?: boolean;
  /** This specific action is the one currently in flight — swaps its icon for a spinner. */
  pending?: boolean;
  /** A *different* action (on this row or another) is in flight — dims and blocks clicks
   * so two git-index-mutating actions can never race each other. */
  disabled?: boolean;
}

/**
 * The glyph for "discard" on one file: what the action actually does to it.
 *
 * On a tracked file it puts the index's copy back, so it is the undo arrow — the hook-shaped one
 * VS Code uses, not the circular `RotateCcw`, which reads as "reload". A trash can there read as
 * "delete this file" (user report, 2026-09-26). On an untracked file there is nothing to go back
 * to and `discard_file_changes` deletes it from disk, so there the trash can is the honest one.
 */
function discardIcon(entry: FileStatusEntry): LucideIcon {
  return entry.status === "untracked" ? Trash2 : Undo2;
}

/** The little box on a row that is a submodule, with what it records and what is checked out. */
function SubmoduleMarker({ submodule }: { submodule: SubmoduleInfo }) {
  const t = useT();
  const short = (id: string | null) => (id ? id.slice(0, 7) : "—");
  const lines = [
    t("submodules.marker"),
    t("submodules.recorded", { sha: short(submodule.recorded_oid) }),
    t("submodules.checkedOut", { sha: short(submodule.checked_out_oid) }),
  ];
  if (submodule.dirty) lines.push(t("submodules.dirty"));
  return (
    <span title={lines.join("\n")} className="flex shrink-0 items-center text-[var(--cf-text-faint)]">
      <Boxes size={11} />
    </span>
  );
}

function FileRow({
  entry,
  selected,
  onSelect,
  actions,
  depth = 0,
  at = 0,
  displayName,
  onContextMenu,
  submodule,
  windowed = false,
  staged,
}: {
  entry: FileStatusEntry;
  /** Which of the two lists the row is in — what the keyboard's row key is made of. */
  staged: boolean;
  selected: boolean;
  onSelect: () => void;
  actions: RowAction[];
  /** Set when the row is a submodule: the change is "checked out at another commit", not a text
   *  diff, and the marker says so — see `SubmodulesSection`. */
  submodule?: SubmoduleInfo;
  /** Right-click. The hover buttons are the same verbs; this is where the ones that do not fit on
   *  a 26px row live — copy the path, open the file's history, reveal it on disk. */
  onContextMenu?: (event: React.MouseEvent) => void;
  /** Tree mode nests files under their directory, so indent by depth instead of showing
   * the full path — and show just the filename, since the path is implied by the nesting. */
  depth?: number;
  /** Place in the list it arrives with, which is all the entry animation needs to stagger. */
  at?: number;
  displayName?: string;
  /** Drawn by `WindowedRows`: built only near the viewport, so it never rises in — it would rise
   *  again every time it scrolled back into view. */
  windowed?: boolean;
}) {
  const t = useT();
  // Tree mode already draws the folders as rows above this one, so there is nothing left for the
  // path half to say; the flat list is the only place it has to be spelled out.
  const { dir, name } = displayName ? { dir: "", name: displayName } : splitPath(entry.path);
  return (
    <div
      data-change-row={rowKey(entry.path, staged)}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      /**
       * Only the first `RISE_ROWS` rise in, and no row here carries `content-visibility`.
       *
       * These rows used to have both, and together they were the scroll lag (user report,
       * 2026-11-12: «demora en cargar los cambios si hago scroll»). A row the browser skipped never
       * started its animation; it started it the moment the scroll brought it into view — so every
       * row you scrolled to sat invisible (`backwards` fill) for up to the stagger's 360ms and then
       * faded up, in both directions, and the list always looked a beat behind the scrollbar.
       *
       * What `content-visibility` was there for — a branch switch landing thousands of rows — is
       * `WindowedRows`' job now: from `WINDOW_FROM` rows on the list is windowed and this branch is
       * never taken. Below that, every row is built anyway, and laying out a few hundred 26px rows
       * at mount is cheap; painting them all up front is what makes scrolling instant.
       */
      style={{
        ...(depth ? { paddingLeft: depth * 14 } : null),
        ...(windowed ? { height: ROW_HEIGHT } : rises(at) ? riseDelay(at) : null),
      }}
      className={`${!windowed && rises(at) ? "cf-rise " : ""}group flex items-center gap-2 rounded-md px-2 py-1 text-[13px] cursor-pointer ${
        selected ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"
      }`}
    >
      {/* The shared letter and colour (`lib/fileStatus`): `?` untracked, `U` only for a conflict —
          this list used to take the first letter of the English word, so "U" meant untracked here
          and conflicted in the commit list one tab away. */}
      <span
        title={t(fileStatusLabelKey(entry.status))}
        className="w-4 shrink-0 text-center font-mono text-[11px] font-bold"
        style={{ color: fileStatusColor(entry.status) }}
      >
        {fileStatusLetter(entry.status)}
      </span>
      <FileGlyph path={entry.path} />
      {/* The name at full contrast and the folders behind it dimmed, in that order: the row is read
          for the filename, and the path is what tells two files called `index.ts` apart — needed,
          but not the thing you look at first.

          Which half gives up its width is the whole trick. Both truncate, and the path is weighted
          to shrink about ten thousand times faster than the name, so narrowing the panel eats the
          path from its end — `src/components/g…` — and only ever reaches the filename once there is
          no path left to take. Flexbox does the measuring, which is what makes it react to every
          way a row's width changes at once: dragging the list's resize handle, the diff pane opening
          beside it, the editor dock's own handle, and the window itself. */}
      <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono" title={entry.path}>
        <span className="min-w-0 truncate text-[12px]">{name}</span>
        {submodule && <SubmoduleMarker submodule={submodule} />}
        {dir && (
          <span className="min-w-0 shrink-[9999] truncate text-[11px] text-[var(--cf-text-muted)]">
            {dir}
          </span>
        )}
      </span>
      {/* 22px squares edge to edge (`actionButtonClass`), and the strip keeps the clicks that land
          on it — the rounded corners' slivers included — so no pixel among the actions belongs to
          the row and opens the diff. `-my-0.5` lets the squares use the row's padding and keeps it
          26px. Shown on hover, while one of them runs, and while one has keyboard focus.

          Hidden, it takes no width at all — not even the row's gap (`-ml-2`) — so the path runs to
          the row's edge (user report, 2026-10-22: a blank strip at the end of every row, in both
          lists and in the editor's Changes). On hover the path gives the room back by truncating,
          as a list in VS Code does. Collapsed rather than `display: none`, so Tab still reaches the
          buttons and `focus-within` opens the strip. */}
      <span
        onClick={(e) => e.stopPropagation()}
        className={`-my-0.5 flex shrink-0 items-center ${
          actions.some((a) => a.pending)
            ? "opacity-100"
            : "-ml-2 w-0 overflow-hidden opacity-0 focus-within:ml-0 focus-within:w-auto focus-within:overflow-visible focus-within:opacity-100 group-hover:ml-0 group-hover:w-auto group-hover:overflow-visible group-hover:opacity-100"
        }`}
      >
        {actions.map((action, i) => (
          <button
            key={i}
            type="button"
            title={action.title}
            aria-label={action.title}
            disabled={action.disabled}
            onClick={(e) => {
              e.stopPropagation();
              action.onClick();
            }}
            className={actionButtonClass(action.danger ? "danger" : "accent", { onRow: true })}
          >
            {action.pending ? <Loader2 size={13} className="animate-spin" /> : <action.icon size={13} />}
          </button>
        ))}
      </span>
    </div>
  );
}

/** A row's identity in the DOM, for the keyboard: which list, and which file. */
function rowKey(path: string, staged: boolean): string {
  return `${staged ? "staged" : "working"}:${path}`;
}

/** One row's height in the change lists — what `WindowedRows` lays them out by. */
const ROW_HEIGHT = 26;
/** From this many rows a list is windowed. Below it every row is built, and rises in as before. */
const WINDOW_FROM = 300;
/** Rows built beyond each edge of the viewport, so a fast scroll does not show blank space. */
const OVERSCAN = 20;
/** How many rows of an unwindowed list rise in when it arrives — a tall screenful. The rest are
 *  simply there: they are off screen at mount, and an animation nobody sees is only cost. */
const RISE_ROWS = 40;
const rises = (at: number) => at < RISE_ROWS;

/**
 * A long list, built only where it can be seen. `content-visibility` already spared the browser
 * the layout of rows far off screen, but React still built every one — a branch switch that lands
 * twenty thousand changed files was twenty thousand rows of components before the first frame.
 * Here the list is a box of its full height, and only the rows inside the scroller's viewport (plus
 * `OVERSCAN`) exist; scrolling swaps them. Rows are a fixed `ROW_HEIGHT`, which is what makes the
 * arithmetic exact.
 *
 * The scroller is the panel's, shared with the other section and whatever sits above this one, so
 * the visible range is worked out from where this box is inside it on each scroll and resize.
 *
 * It arrives as an element, not a ref. A ref to it was read in this component's layout effect, and
 * when the panel and the list mount in the same commit — opening Cambios with 300 or more files
 * already there, staged or not — React has not attached the parent's ref yet when a child's layout
 * effect runs: the effect found `null`, returned without listening, and nothing ever ran it again.
 * The list stayed on its first 80 rows, and scrolling past them showed one row and then nothing
 * (user report, 2026-11-19: «abajo dice 380 pero visualmente solo muestra un archivo»). As state,
 * the element's arrival is itself a render, and the effect runs again with it.
 */
function WindowedRows({
  count,
  scroller,
  keyOf,
  render,
}: {
  count: number;
  scroller: HTMLDivElement | null;
  keyOf: (index: number) => string;
  render: (index: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState<[number, number]>([0, Math.min(count, 80)]);
  useLayoutEffect(() => {
    const element = box.current;
    if (!scroller || !element) return;
    const measure = () => {
      const top = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(-top / ROW_HEIGHT) - OVERSCAN);
      const last = Math.min(count, Math.max(first, Math.ceil((scroller.clientHeight - top) / ROW_HEIGHT) + OVERSCAN));
      setRange((prev) => (prev[0] === first && prev[1] === last ? prev : [first, last]));
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    // The box too: what sits above it in the shared scroller (the other section, the unpushed
    // commits) can grow or shrink with no scroll or resize of the scroller to say so.
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    for (const child of scroller.children) observer.observe(child);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [count, scroller]);
  const rows: ReactNode[] = [];
  for (let index = range[0]; index < Math.min(range[1], count); index++) {
    rows.push(
      <div key={keyOf(index)} style={{ position: "absolute", top: index * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}>
        {render(index)}
      </div>,
    );
  }
  return (
    <div ref={box} style={{ position: "relative", height: count * ROW_HEIGHT }}>
      {rows}
    </div>
  );
}

/** A tree flattened to the rows it shows, folded folders' contents left out — what `WindowedRows`
 *  draws in tree mode. */
type TreeRow = { node: FileTreeNode; depth: number };

function flattenTree(nodes: FileTreeNode[], collapsed: Set<string>, depth = 0, out: TreeRow[] = []): TreeRow[] {
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.type !== "file" && !collapsed.has(node.path)) flattenTree(node.children, collapsed, depth + 1, out);
  }
  return out;
}

function FileTreeSection({
  entries,
  isSelected,
  onSelectEntry,
  buildActions,
  onContextMenu,
  submoduleOf,
  scroller,
  staged,
}: {
  scroller: HTMLDivElement | null;
  /** Which list this is — the Staged one or Changes. */
  staged: boolean;
  entries: FileStatusEntry[];
  isSelected: (entry: FileStatusEntry) => boolean;
  onSelectEntry: (entry: FileStatusEntry) => void;
  buildActions: (entry: FileStatusEntry) => RowAction[];
  onContextMenu?: (event: React.MouseEvent, entry: FileStatusEntry) => void;
  submoduleOf: (path: string) => SubmoduleInfo | undefined;
}) {
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const tree = useMemo(() => buildFileTree(entries), [entries]);

  const toggleDir = (path: string) =>
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const flat = useMemo(() => flattenTree(tree, collapsedDirs), [tree, collapsedDirs]);
  const windowed = flat.length >= WINDOW_FROM;

  const fileRow = (node: Extract<FileTreeNode, { type: "file" }>, depth: number, at: number) => (
    <FileRow
      key={node.entry.path}
      entry={node.entry}
      staged={staged}
      selected={isSelected(node.entry)}
      onSelect={() => onSelectEntry(node.entry)}
      actions={buildActions(node.entry)}
      onContextMenu={(event) => onContextMenu?.(event, node.entry)}
      depth={depth}
      at={at}
      displayName={node.name}
      submodule={submoduleOf(node.entry.path)}
      windowed={windowed}
    />
  );

  const folderRow = (node: Exclude<FileTreeNode, { type: "file" }>, depth: number, at: number) => {
    const collapsed = collapsedDirs.has(node.path);
    return (
      <div
        onClick={() => toggleDir(node.path)}
        style={{ paddingLeft: depth * 14, ...(windowed ? { height: ROW_HEIGHT } : riseDelay(at)) }}
        className={`${windowed ? "" : "cf-rise "}flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)]`}
      >
        {collapsed ? <ChevronRight size={12} className="shrink-0" /> : <ChevronDown size={12} className="shrink-0" />}
        {/* The same glyph the explorer draws for this folder, rather than a plain outline: a
            folder icon the user chose a rule for should look like itself wherever it appears. */}
        <FileGlyph path={node.path} isFolder open={!collapsed} size={12} />
        <span className="truncate">{node.name}</span>
      </div>
    );
  };

  if (windowed) {
    return (
      <WindowedRows
        count={flat.length}
        scroller={scroller}
        keyOf={(index) => {
          const { node } = flat[index];
          return node.type === "file" ? `f:${node.entry.path}` : `d:${node.path}`;
        }}
        render={(index) => {
          const { node, depth } = flat[index];
          return node.type === "file" ? fileRow(node, depth, 0) : folderRow(node, depth, 0);
        }}
      />
    );
  }

  const renderNode = (node: FileTreeNode, depth: number, at: number): React.ReactNode => {
    if (node.type === "file") return fileRow(node, depth, at);
    const collapsed = collapsedDirs.has(node.path);
    return (
      <div key={node.path}>
        {folderRow(node, depth, at)}
        {!collapsed && node.children.map((child, index) => renderNode(child, depth + 1, index))}
      </div>
    );
  };

  return <>{tree.map((node, index) => renderNode(node, 0, index))}</>;
}

/**
 * The Changes screen: staged and unstaged lists, the row actions that move files between them,
 * and the commit box.
 *
 * Rendered in two places, and the callbacks are what tell them apart. On its own screen it takes
 * no props and owns the whole flow — clicking a row opens that file's diff in the pane beside the
 * list. Docked in the editor (`EditorView`'s right panel) it gets `onOpenFile`/`onOpenDiff` and
 * hands both off instead: the editor already *is* a place to read a file, so a diff pane squeezed
 * into a 300px dock would be a worse copy of the one next door. Everything else — the sections,
 * the stage/discard buttons, the AI message, the secret scan — is the same component either way,
 * which is the point of doing it with two props rather than a second panel.
 */
export function ChangesPanel({
  onOpenFile,
  onOpenDiff,
  activePath,
  headerAction,
}: {
  /** Open this file in the editor, at its first changed line. Its presence is what puts the panel
   * in docked mode: rows navigate instead of selecting, and the built-in diff pane never opens. */
  onOpenFile?: (path: string, line?: number) => void;
  /** Open this file's before/after side-by-side view. Only offered alongside `onOpenFile`. */
  onOpenDiff?: (path: string) => void;
  /** Docked only: the editor's active file, in the same repo-relative form `onOpenFile` takes. The
   *  highlighted row follows it — and lets go when that file is closed or another tab is in front. */
  activePath?: string | null;
  /**
   * A control for the container, rendered at the end of the header row.
   *
   * The editor's dock uses it for its own close button. That button used to live in a rail beside
   * the panel, which cost a permanent 36px column of nothing down the full height of the window
   * and held the panel off the edge it's docked to. A panel's close control belongs in the panel.
   */
  headerAction?: ReactNode;
} = {}) {
  const docked = !!onOpenFile;
  const repoPath = useRepoStore((s) => s.repoPath);
  const status = useRepoStore((s) => s.status);
  const workingDiff = useRepoStore((s) => s.workingDiff);
  const stagedDiff = useRepoStore((s) => s.stagedDiff);
  const stageFile = useRepoStore((s) => s.stageFile);
  const unstageFile = useRepoStore((s) => s.unstageFile);
  const stageAll = useRepoStore((s) => s.stageAll);
  const unstageAll = useRepoStore((s) => s.unstageAll);
  const discardFile = useRepoStore((s) => s.discardFile);
  const discardAll = useRepoStore((s) => s.discardAll);
  const markConflictResolved = useRepoStore((s) => s.markConflictResolved);
  const busy = useRepoStore((s) => s.busy);
  const operation = useRepoStore((s) => s.operation);
  const conflicts = useRepoStore((s) => s.conflicts);
  const submodules = useGitToolsStore((s) => s.submodules);
  const openConflictEditor = useConflictEditorStore((s) => s.open);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);

  const [selected, setSelected] = useState<{ path: string; staged: boolean } | null>(null);
  const listFold = useCollapsiblePanel("changesListWidth", selected !== null);
  const clearSelection = useCallback(() => setSelected(null), []);
  const [viewMode, setViewMode] = useState<"list" | "tree">("list");
  /**
   * Local, rather than the store's `busy`.
   *
   * `busy` is set by every guarded repo action there is — a stage, a discard, a push — so binding
   * the spinner to it would have this button spin for work it did not start, and stop spinning
   * when something else finished. It is the *button's* own round trip that it reports.
   *
   * Floored, and through the same hook the explorer's Refresh uses, so the two buttons in the same
   * window behave identically rather than one of them looking alive only because its work happens
   * to be slower.
   */
  const [refreshing, runRefreshing] = useMinimumSpin();
  const openInEditor = useUiStore((s) => s.openInEditor);
  /** The box, its «generating» lock and the AI error belong to the repository, not to this panel —
   *  the panel stays mounted across a switch (see `commitDraftStore`). */
  const { message, aiBusy, aiError } = useCommitDraft(repoPath);
  const setMessage = useCallback(
    (next: string | ((current: string) => string)) => {
      if (!repoPath) return;
      useCommitDraftStore
        .getState()
        .patch(repoPath, (d) => ({ message: typeof next === "function" ? next(d.message) : next }));
    },
    [repoPath],
  );
  /** The list's filter (VS Code's Source Control filter): rows whose path contains it, either list. */
  const [filter, setFilter] = useState("");
  /** The lists' scroller — what a windowed list measures its visible rows against. State, not a
   *  ref: see `WindowedRows`. */
  const [listScroller, setListScroller] = useState<HTMLDivElement | null>(null);
  /** «Enmendar el último commit»: the button replaces HEAD with the index and the message. */
  const [amend, setAmend] = useState(false);
  /** `git diff -w` in the pane beside the list — read only: nothing is staged by line from it. */
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  /** Where ↑ is in the message history; `-1` is the box's own text. */
  const historyAt = useRef(-1);
  /** What runs after the commit, picked in the button's menu: nothing, or a push of the branch.
   *  Up here with the other hooks: below the `!status` early return it was skipped while a
   *  workspace switch had no status yet, and React threw "Rendered fewer hooks than expected". */
  const afterCommit = useRef<"none" | "push">("none");
  const [commitMenu, setCommitMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  /** The right-click menu on a changed file, and where to draw it. */
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  /** The file whose history is open, if any. */
  const [historyPath, setHistoryPath] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  /** The secret gate: the commit it is holding, and why — hits, or a scan that could not run. */
  const [secretGate, setSecretGate] = useState<{
    request: CommitRequest;
    scan: Exclude<SecretScanOutcome, { kind: "clean" }>;
  } | null>(null);
  const secretScanEnabled = usePreferencesStore((s) => s.secretScanEnabled);
  const [pending, setPending] = useState<{ path: string; kind: "stage" | "unstage" | "discard" | "all" } | null>(
    null,
  );
  const t = useT();

  // Feedback for the row action buttons is otherwise invisible until refreshStatus() comes
  // back (stage/unstage/discard all trigger a full status+diff refresh) — set the pending
  // state synchronously on click so the button shows a spinner immediately, and block the
  // other git-mutating buttons meanwhile so two of them can never race the same index.
  const runAction = async (path: string, kind: "stage" | "unstage" | "discard" | "all", fn: () => Promise<void>) => {
    setPending({ path, kind });
    try {
      await fn();
    } finally {
      setPending(null);
    }
  };

  /**
   * Everything the "Changes" section lists — conflicted files first, in their own colour and letter.
   *
   * They used to be missing from it altogether: `get_status` has always put a conflicted path in a
   * bucket of its own, and this list only read the other two, so outside a merge (where the banner
   * at least named them) a conflicted file was simply nowhere on screen.
   */
  const unstagedAndUntracked = useMemo(
    () => [...(status?.conflicted ?? []), ...(status?.unstaged ?? []), ...(status?.untracked ?? [])],
    [status],
  );

  /**
   * The selected file's entry in the store's bulk arrays. **Not what the diff pane renders** — those
   * arrays are fetched at a narrow context now (see `LIST_DIFF_CONTEXT_LINES` in `repoStore`), and
   * the pane's split mode rebuilds whole file texts out of the hunks, which at three lines of
   * context would draw almost the entire file as deleted. This is only here to notice that the
   * file's change has actually moved, so the full-context copy below can be refetched.
   */
  const selectedNarrow = useMemo(() => {
    if (!selected) return undefined;
    const pool = selected.staged ? stagedDiff : workingDiff;
    return pool.find((f) => (f.new_path ?? f.old_path) === selected.path);
  }, [selected, stagedDiff, workingDiff]);
  const selectedSignature = useMemo(() => diffSignature(selectedNarrow), [selectedNarrow]);
  /** The submodule a row's path is, if it is one — for the marker, and to keep line picking off it. */
  const submoduleOf = useCallback(
    (path: string) => (submodules.length === 0 ? undefined : submodules.find((sm) => sm.path === path)),
    [submodules],
  );
  const selectedIsSubmodule = selected ? submoduleOf(selected.path) !== undefined : false;
  /**
   * What makes the pane's diff stageable line by line and hunk by hunk. Keyed on the signature, not on
   * `selectedNarrow` itself: the narrow array is rebuilt on every watcher tick, and `DiffView` is
   * memoised on its props — a fresh object per tick would redraw a whole file's diff for a change
   * that did not happen. The hunks inside only matter when the signature moves.
   */
  const staging = useMemo<DiffStaging | undefined>(
    () =>
      // A whitespace-blind diff is not the change on disk: its hunks cannot be staged or discarded.
      selected && !ignoreWhitespace
        ? { staged: selected.staged, path: selected.path, narrow: selectedNarrow, pickable: !selectedIsSubmodule }
        : undefined,
    [selected, selectedSignature, selectedIsSubmodule, ignoreWhitespace],
  );

  /** Where a binary change's two sides are read: HEAD → index for a staged one, index → disk for
   *  one that is not. */
  const diffSides = useMemo<DiffSides | undefined>(
    () => (repoPath && selected ? { repoPath, old: selected.staged ? "HEAD" : "INDEX", new: selected.staged ? "INDEX" : "WORKDIR" } : undefined),
    [repoPath, selected],
  );

  /** The selected file at full file context, straight from git — `null` while it is on its way,
   * `[]` when that path has no diff on that side any more (staged, discarded or committed out from
   * under the row, which `DiffView` already draws as "no changes"). */
  const [selectedDiff, setSelectedDiff] = useState<FileDiffInfo[] | null>(null);
  /** Why the selected file's diff could not be read — kept apart from `[]`, which means the file
   *  really has no change on that side. Cleared by the next fetch that answers. */
  const [diffError, setDiffError] = useState<string | null>(null);
  /**
   * Bumped by the refresh button, and only by it.
   *
   * The fetch below already re-runs whenever the file's change moves, which covers everything the
   * watcher can see. This covers what it cannot: a file that has dropped out of the narrow arrays
   * has no signature at all, and a binary file's signature never moves however much its bytes do —
   * so for those two the content-derived key is a constant, and the pane would go on showing what
   * it fetched when the row was first clicked.
   */
  const [diffNonce, setDiffNonce] = useState(0);

  /** Set when the selection crosses to the other list on its own — see the effect below — so the
   *  blanking here leaves the diff on screen standing until the other side's copy lands. */
  const followed = useRef(false);

  // Blanking is keyed on the *selection* alone, and refetching on the selection plus the signature.
  // That split is what keeps both halves of the feel right: picking a different file must never
  // leave the previous file's diff on screen while the new one is in flight, but a watcher tick on
  // the file you are already reading refetches underneath the pane without flashing it away.
  useEffect(() => {
    if (followed.current) {
      followed.current = false;
      return;
    }
    setSelectedDiff(null);
    setDiffError(null);
  }, [selected]);

  /**
   * Keeps the selection on its file as the file moves between the two lists, and drops it only when
   * the file has no change on either side any more.
   *
   * Staging the file you are reading takes it out of "Changes" and into "Staged", and this used to
   * read that as the file going away: the pane closed under the button that had just been pressed,
   * at the one moment you most want to see what you did. Now the selection crosses over with it — the
   * row lights up in the other list, and the pane shows the same file from that side. Unstaging walks
   * it back the same way. The diff already on screen stays up while the other side's copy is fetched:
   * for a whole file that was staged it is the very same change, and blanking it would flash nothing
   * between two identical pictures.
   *
   * Dropping is still needed for everything else that empties a row: the discard-all button
   * hand-patches that case a few hundred lines down, but the editor's change peek stages and discards
   * from the gutter, so a file can leave `status` entirely without this panel's `setSelected` ever being
   * called — leaving the pane holding "no changes" for a file with none, and the whole layout still
   * pinned to `listWidth` for a diff nobody can act on.
   *
   * Keyed on `status` rather than on the diff arrays because it is asking about *existence*, not about
   * content — a watcher tick that only changed some lines leaves the row exactly where it was, and this
   * effect finds the path and does nothing.
   */
  useEffect(() => {
    if (!selected) return;
    const staged = status?.staged ?? [];
    const working = [...(status?.conflicted ?? []), ...(status?.unstaged ?? []), ...(status?.untracked ?? [])];
    const listed = (pool: FileStatusEntry[]) => pool.some((entry) => entry.path === selected.path);
    if (listed(selected.staged ? staged : working)) return;
    if (listed(selected.staged ? working : staged)) {
      followed.current = true;
      setSelected({ path: selected.path, staged: !selected.staged });
    } else {
      setSelected(null);
    }
  }, [status, selected]);

  useEffect(() => {
    if (!repoPath || !selected) return;
    const { path, staged } = selected;
    let cancelled = false;
    // One file, at the whole-file context this pane has always been fed — the cost that used to be
    // paid for every changed file on every refresh is now paid for the one being looked at.
    getFileDiff(repoPath, path, staged, ignoreWhitespace)
      .then((file) => {
        if (cancelled) return;
        setDiffError(null);
        setSelectedDiff(file ? [file] : []);
      })
      .catch((e) => {
        // Not a toast on top of whatever else just went wrong with the repository — the pane says
        // it in place, with a retry. Never `[]`: that is "no changes", and a file whose diff could
        // not be read is not a file without differences.
        if (cancelled) return;
        setSelectedDiff(null);
        setDiffError(String(e));
      });
    return () => {
      cancelled = true;
    };
    // `diffNonce` is deliberately here and *not* on the blanking effect above: adding it there
    // would make the refresh button flash this pane empty for the length of a round trip.
  }, [repoPath, selected, selectedSignature, diffNonce, ignoreWhitespace]);
  /** The diff pane's own switch for it, beside its view mode — memoised, as `DiffView` asks. */
  const diffToolbar = useMemo(
    () => (
      <button
        type="button"
        onClick={() => setIgnoreWhitespace((v) => !v)}
        aria-pressed={ignoreWhitespace}
        title={t(ignoreWhitespace ? "changes.whitespaceShown" : "changes.whitespaceIgnored")}
        aria-label={t("changes.ignoreWhitespace")}
        className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${
          ignoreWhitespace
            ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
            : "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
        }`}
      >
        <Space size={13} />
      </button>
    ),
    [ignoreWhitespace],
  );

  // Open the file in the app's own Editor tab (at the first changed line) instead of handing it
  // to the OS default app — the point is to inspect the change in place, not to leave the app.
  // Docked, the editor is already on screen and hands us the opener, so it takes the file straight
  // into the group the user is working in rather than switching views to reach itself.
  const openFile = (relPath: string, staged: boolean) => {
    const pool = staged ? stagedDiff : workingDiff;
    const files = pool.filter((f) => (f.new_path ?? f.old_path) === relPath);
    const line = firstChangedLine(files);
    if (onOpenFile) onOpenFile(relPath, line);
    else openInEditor(relPath, line);
  };

  /** What clicking the row itself does. Selecting drives the diff pane beside the list, which
   * only exists on the standalone screen; docked, the click is the "open it" gesture. */
  const selectRow = (entry: FileStatusEntry, staged: boolean) => {
    if (docked) {
      setCursor({ path: entry.path, staged });
      openFile(entry.path, staged);
    } else setSelected({ path: entry.path, staged });
  };

  /** Leads every row's actions. On the standalone screen the row click already opens the diff
   * beside the list, so the odd one out is "open the file"; docked those swap over — the click
   * opens the file, and this is how you get to the before/after. */
  const leadAction = (entry: FileStatusEntry, staged: boolean): RowAction =>
    docked
      ? { icon: Columns2, title: t("changes.openDiff"), onClick: () => onOpenDiff?.(entry.path) }
      : { icon: Code2, title: t("changes.openInEditor"), onClick: () => openFile(entry.path, staged) };

  // Above the early return below: a hook after it is skipped while there is no status, and React
  // throws (#300) the moment the panel goes from one render to the other.
  /** ↑ / ↓ in the message box walk the messages committed before — VS Code's input history. Only
   *  from an empty box or one still showing a history entry, so ↑ inside a message moves the caret. */
  const history = useMemo(
    () =>
      repoPath
        ? messageHistory(
            readMessageHistory(repoPath),
            useRepoStore.getState().commits.slice(0, 50).map((commit) => commit.summary),
          )
        : [],
    // Re-read whenever the box empties — a commit just landed and added one.
    [repoPath, message === ""],
  );
  /**
   * The row the keyboard acts on (Space, Enter, ⌘⌫, ↑/↓). On the standalone screen it is the
   * selection — the row whose diff is beside the list. Docked, a click opens the file rather than
   * selecting it, so the row is remembered here instead.
   */
  const [cursor, setCursor] = useState<{ path: string; staged: boolean } | null>(null);
  /* Docked, the highlight is the file in front in the editor. A clicked row used to stay lit after
     its tab was closed, with nothing of it open (user report, 2026-12-14). Only a change of the
     active file moves it, so ↑/↓ still walk the list without opening anything. */
  useEffect(() => {
    if (!docked) return;
    setCursor((prev) => {
      if (!activePath) return null;
      if (prev?.path === activePath) return prev;
      const listed = (pool: FileStatusEntry[] | undefined) => pool?.some((entry) => entry.path === activePath) ?? false;
      if (listed(unstagedAndUntracked)) return { path: activePath, staged: false };
      if (listed(status?.staged)) return { path: activePath, staged: true };
      return null;
    });
    // Not on every status tick: a row walked to with the keys would be pulled back to the tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docked, activePath]);
  const current = docked ? cursor : selected;
  const isCurrent = (path: string, staged: boolean) => current?.path === path && current.staged === staged;
  const panelRoot = useRef<HTMLDivElement>(null);
  const diffPane = useRef<HTMLDivElement>(null);
  /** What each key does, filled in below the early return — where the panel's actions are — and read
   *  through here, because the hook has to sit above it. */
  const keys = useRef<Partial<Record<ShortcutId, ShortcutHandler>>>({});
  const panelHandlers = useMemo(
    () =>
      Object.fromEntries(
        PANEL_KEYS.map((id) => [id, (event: KeyboardEvent) => keys.current[id]?.(event) ?? false]),
      ) as Partial<Record<ShortcutId, ShortcutHandler>>,
    [],
  );
  useShortcutHandlers(panelHandlers, { root: panelRoot });
  keys.current = {};

  if (!status) {
    return <EmptyState icon={FileText} title={t("changes.noRepo")} />;
  }

  const needle = filter.trim().toLowerCase();
  const matchesFilter = (entry: FileStatusEntry) => !needle || entry.path.toLowerCase().includes(needle);
  const stagedShown = needle ? status.staged.filter(matchesFilter) : status.staged;
  const workingShown = needle ? unstagedAndUntracked.filter(matchesFilter) : unstagedAndUntracked;

  const buildStagedActions = (entry: FileStatusEntry): RowAction[] => {
    const isPending = pending?.path === entry.path;
    const blocked = pending !== null && !isPending;
    return [
      leadAction(entry, true),
      {
        icon: Minus,
        title: t("changes.unstage"),
        onClick: () => runAction(entry.path, "unstage", () => unstageFile(entry.path)),
        pending: isPending && pending?.kind === "unstage",
        disabled: blocked,
      },
    ];
  };

  const buildUnstagedActions = (entry: FileStatusEntry): RowAction[] => {
    const isPending = pending?.path === entry.path;
    const blocked = pending !== null && !isPending;
    // A conflicted file has one verb of its own — marking it resolved, which stages what is on disk
    // — and no discard: the backend refuses that for a conflict, and a button that can only fail is
    // worse than no button. Keeping one side wholesale lives in the conflicts banner above.
    if (entry.status === "conflicted") {
      return [
        leadAction(entry, false),
        {
          icon: GitMerge,
          title: t("conflictEditor.open"),
          onClick: () => openConflictEditor(entry.path),
          disabled: blocked,
        },
        {
          icon: Check,
          title: t("conflicts.markResolved"),
          onClick: () => runAction(entry.path, "stage", () => markConflictResolved(entry.path)),
          pending: isPending && pending?.kind === "stage",
          disabled: blocked,
        },
      ];
    }
    return [
      leadAction(entry, false),
      {
        icon: Plus,
        title: t("changes.stage"),
        onClick: () => runAction(entry.path, "stage", () => stageFile(entry.path)),
        pending: isPending && pending?.kind === "stage",
        disabled: blocked,
      },
      {
        icon: discardIcon(entry),
        title: t("changes.discardChanges"),
        danger: true,
        onClick: async () => {
          if (await confirmAction(t("changes.discardConfirm", { path: entry.path }))) {
            void runAction(entry.path, "discard", () => discardFile(entry.path));
          }
        },
        pending: isPending && pending?.kind === "discard",
        disabled: blocked,
      },
    ];
  };

  /**
   * Right-click on a changed file.
   *
   * The row's hover buttons already carry stage/unstage/discard — a menu that repeated only those
   * would be a second way to press the same three buttons. What is here that is not there is
   * everything a 26px row has no room for: the path, the file's own history, and the file on disk.
   */
  const openFileMenu = (event: React.MouseEvent, entry: FileStatusEntry, staged: boolean) => {
    event.preventDefault();
    const items: MenuItem[] = [
      {
        label: staged ? t("changes.unstage") : t("changes.stage"),
        icon: staged ? Minus : Plus,
        onClick: () =>
          staged
            ? void runAction(entry.path, "unstage", () => unstageFile(entry.path))
            : void runAction(entry.path, "stage", () => stageFile(entry.path)),
      },
      {
        label: t("changes.openInEditor"),
        icon: Code2,
        onClick: () => openFile(entry.path, staged),
      },
      {
        label: t("changes.menuHistory"),
        icon: History,
        separated: true,
        onClick: () => setHistoryPath(entry.path),
      },
      // VS Code's "Open Changes with…": the file on disk against HEAD, or against a branch picked
      // in the dialog. Not for one deleted from disk, which has no "now" side to show.
      ...(repoPath && entry.status !== "deleted"
        ? [
            {
              label: t("changes.compareHead"),
              icon: GitCompareArrows,
              onClick: () => useRevisionCompareStore.getState().open(repoPath, entry.path, "HEAD"),
            },
            {
              label: t("changes.compareBranch"),
              icon: GitCompareArrows,
              onClick: () => useRevisionCompareStore.getState().open(repoPath, entry.path, null),
            },
          ]
        : []),
      // The repository's chat, pointed at this file's change: `@cambios` brings the diff, the file's
      // mention says which part of it the question is about. Left in the box, never sent.
      ...(repoPath && projectAt(repoPath)
        ? [
            {
              label: t("chat.askAboutThis"),
              icon: MessageSquareText,
              onClick: () => {
                const where = projectAt(repoPath);
                if (where) askInRepoChat(where.projectId, `${t("chat.askChangedFile")} @${entry.path} (@${useLanguageStore.getState().language === "es" ? "cambios" : "changes"}) `);
              },
            },
          ]
        : []),
      {
        label: t("changes.menuCopyPath"),
        icon: Copy,
        onClick: () => {
          void navigator.clipboard
            .writeText(entry.path)
            .then(() => pushSuccessToast(t("common.copied")))
            .catch((e: unknown) => pushErrorToast(String(e)));
        },
      },
    ];

    // Only where it means something: a staged file's change is already in the index, and
    // "discard" on it would be the wrong verb for `git restore --staged`. Nor on a conflict, which
    // the backend refuses to discard — see `buildUnstagedActions`.
    if (!staged && entry.status !== "conflicted") {
      items.push({
        label: t("changes.discardChanges"),
        icon: discardIcon(entry),
        danger: true,
        separated: true,
        onClick: () =>
          void (async () => {
            if (await confirmAction(t("changes.discardConfirm", { path: entry.path }))) {
              void runAction(entry.path, "discard", () => discardFile(entry.path));
            }
          })(),
      });
    }

    // An untracked file can be ignored instead: itself, or every file with its extension.
    if (!staged && entry.status === "untracked") {
      const byExtension = extensionPatternFor(entry.path);
      items.push({
        label: t("changes.ignoreFile"),
        icon: EyeOff,
        separated: true,
        onClick: () => void addToGitignore(ignorePatternFor(entry.path)),
      });
      if (byExtension) {
        items.push({
          label: t("changes.ignoreExtension", { pattern: byExtension }),
          icon: EyeOff,
          onClick: () => void addToGitignore(byExtension),
        });
      }
    }

    // Every file of this kind through Git LFS from now on — what a large asset added by mistake
    // wants before it is committed. Deleted files have nothing to store.
    const lfsPattern = entry.status === "deleted" ? null : extensionPatternFor(entry.path);
    if (repoPath && lfsPattern) {
      items.push({
        label: t("changes.lfsTrack", { pattern: lfsPattern }),
        icon: HardDrive,
        separated: true,
        onClick: () =>
          void gitLfsTrack(repoPath, lfsPattern)
            .then(async () => {
              await useRepoStore.getState().refreshStatus();
              void useGitToolsStore.getState().refreshLight();
              pushSuccessToast(t("changes.lfsTracked", { pattern: lfsPattern }));
            })
            .catch((e: unknown) => pushErrorToast(String(e))),
      });
    }

    setFileMenu({ x: event.clientX, y: event.clientY, items });
  };

  /** One line more in the repository's root `.gitignore` (created if there is none). */
  const addToGitignore = async (pattern: string) => {
    if (!repoPath) return;
    try {
      const current = await readFileText(repoPath, ".gitignore").catch(() => "");
      const next = withIgnored(current, pattern);
      if (next !== current) await writeFileText(repoPath, ".gitignore", next);
      await useRepoStore.getState().refreshStatus();
      pushSuccessToast(t("changes.ignored", { pattern }));
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  const generateWithAi = async () => {
    if (!repoPath) return;
    // Everything below writes to this repository's draft, whichever one is open when it answers.
    const target = repoPath;
    const { patch } = useCommitDraftStore.getState();
    patch(target, { aiError: null, aiBusy: true });
    // Read before the first await: the account a commit runs as can depend on the workspace, and
    // the chip beside Commit resolved it against this one — and the status bar's row has to keep
    // naming where the work belongs after the user has moved on.
    const { activeWorkspaceId: workspaceId, activeProject } = useWorkspaceStore.getState();
    const project = activeProject();
    // The id is what makes this run exist to the rest of the app: without one the backend's
    // `ai_runs::scoped` short-circuits — no registry entry, no output, nothing to stop — and the
    // status bar never listed it, the same gap the pull request description had.
    const runId = newRunId("commit-msg");
    const branch = status.current_branch;
    useAiRunStore.getState().start(runId, {
      kindKey: "agents.liveKindCommit",
      detail: [project?.name ?? repoPath.split(/[\\/]/).filter(Boolean).pop(), branch].filter(Boolean).join(" · "),
      workspaceId,
      // The message lands in this panel's box, not in the assistant — the row leads back to the
      // repository and no further.
      target: project ? { projectId: project.id } : undefined,
    });
    try {
      // Deliberately **not** the store's `stagedDiff`. That one is fetched at three lines of
      // context (see `LIST_DIFF_CONTEXT_LINES` in `repoStore`), and handing the model keyhole views
      // of each change instead of the surrounding code is a real, silent downgrade in the messages
      // it writes — a perf change has no business costing that. So this one caller still pays for
      // whole-file context, once, on an explicit click, rather than several times a second.
      const full = await getStagedDiff(target);
      const text = await generateCommitMessage(diffToText(full), runId, workspaceId);
      patch(target, { message: text });
      announceCommitMessage(target, workspaceId, "success");
    } catch (e) {
      // Stopped from the status bar: a decision, not a failure — the box keeps what it had.
      if (!isCancellation(e)) {
        patch(target, { aiError: parseClaudeError(String(e)) });
        announceCommitMessage(target, workspaceId, "error");
      }
    } finally {
      useAiRunStore.getState().finish(runId);
      patch(target, { aiBusy: false });
    }
  };

  /**
   * Re-read the repository from disk, because the user asked.
   *
   * `refreshAll` and not `refreshStatus`: the reason to reach for this is "the app is out of step
   * with the repository", and a working copy that drifted has very often had its branch, its
   * stash list or its commit graph drift with it — refreshing only the file lists would answer
   * half the question and leave the other half looking just as stale as before the click.
   *
   * Deliberately *not* silent, unlike the watcher's own refreshes: this one was asked for, so the
   * indicators an action is entitled to are the right ones to show.
   */
  const forceRefresh = () =>
    runRefreshing(async () => {
      await useRepoStore.getState().refreshAll();
      // Blame is keyed on `headOid` and nothing else, so a working copy that drifted underneath
      // us — the case this button exists for — leaves every cached annotation answering for a
      // commit that may no longer be HEAD. Eight entries at most; dropping them costs one
      // recomputation of whatever happens to be on screen.
      useBlameStore.getState().clear();
      // And the pane beside the list, which holds its own full-context copy of the selected file.
      setDiffNonce((n) => n + 1);
    });

  /**
   * Whether the repository and branch a commit was aimed at are still the ones checked out. When
   * they are not, the step is cancelled with a toast naming the repository — `phase` says whether
   * the commit itself was cancelled or only the push after a commit that already landed.
   */
  const stillOnTarget = (target: CommitTarget, phase: "commit" | "push"): boolean => {
    const drift = commitTargetDrift(target, useRepoStore.getState());
    if (!drift) return true;
    const repo = repoDisplayName(target.repoPath);
    const branch = target.detached ? t("statusbar.detachedHead") : (target.branch ?? "");
    const message =
      phase === "commit"
        ? t(drift === "repo" ? "changes.commitCancelledRepo" : "changes.commitCancelledBranch", { repo, branch })
        : t(drift === "repo" ? "changes.pushCancelledRepo" : "changes.pushCancelledBranch", { repo, branch });
    // Left for another repository: the card is also the way back to the one the commit was for,
    // where the message is still in its box. A branch that moved has nowhere to go back to.
    const back = drift === "repo" ? projectAt(target.repoPath) : null;
    useToastStore.getState().pushToast(
      message,
      "error",
      back
        ? {
            action: {
              label: t("changes.backToRepo", { repo }),
              run: () => {
                void useWorkspaceStore
                  .getState()
                  .focusProject(back.workspaceId, back.projectId)
                  .then(() => useUiStore.getState().setActiveView("changes"));
              },
            },
            lifetimeMs: 10_000,
          }
        : undefined,
    );
    return false;
  };

  /** Clears the box only when the commit landed. It used to clear it unconditionally, so a commit
   * that failed — a hook, a missing identity, a conflict still in the index — took the message the
   * user had just written down with it.
   *
   * Everything it acts on comes from `request`, read at the click — never from the store or this
   * render, which may belong to a repository the user switched to while the scan ran. */
  const performCommit = async (request: CommitRequest) => {
    const { target } = request;
    if (!stillOnTarget(target, "commit")) return;
    const committed = await useRepoStore
      .getState()
      .commitChanges(request.message, { amend: request.amend, repoPath: target.repoPath });
    if (!committed) return;
    if (request.message) rememberMessage(target.repoPath, request.message);
    useCommitDraftStore.getState().patch(target.repoPath, { message: "" });
    setAmend(false);
    historyAt.current = -1;
    if (request.after === "push") {
      if (!stillOnTarget(target, "push")) return;
      const repo = useRepoStore.getState();
      const head = repo.branches.find((branch) => branch.is_head && !branch.is_remote);
      // A branch with no upstream is published — the first push sets it, as VS Code's does.
      await repo.push(!head?.upstream, { repoPath: target.repoPath });
    }
  };

  /** «Enmendar»: the box takes the last commit's message when it is empty, so the amend corrects it
   *  rather than retyping it. An amend of a pushed commit is said before it happens. */
  const toggleAmend = async (on: boolean) => {
    setAmend(on);
    if (!on || !repoPath) return;
    if (!message.trim()) {
      const last = await headCommitMessage(repoPath).catch(() => "");
      setMessage(last.trim());
    }
  };
  const confirmPushedAmend = async (): Promise<boolean> => {
    const repo = useRepoStore.getState();
    const head = repo.branches.find((branch) => branch.is_head && !branch.is_remote);
    const headId = repo.status?.head_oid ?? null;
    const pushed = !!head?.upstream && !!headId && !repo.unpushedCommits.some((c) => c.id === headId);
    if (!pushed) return true;
    return confirmAction(t("graph.amendPushedConfirm", { upstream: head?.upstream ?? "" }), true, t("graph.menuAmend"));
  };

  const onMessageKey = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || event.altKey || event.metaKey || event.ctrlKey) return;
    const showing = historyAt.current >= 0 ? history[historyAt.current] : null;
    if (message.trim() && message !== showing) return;
    const box = event.currentTarget;
    // Inside a multi-line entry, the arrows move between its lines until they reach its edge.
    if (event.key === "ArrowUp" && box.value.slice(0, box.selectionStart).includes("\n")) return;
    if (event.key === "ArrowDown" && box.value.slice(box.selectionEnd).includes("\n")) return;
    const next = historyAt.current + (event.key === "ArrowUp" ? 1 : -1);
    if (next >= history.length || next < -1) return;
    event.preventDefault();
    historyAt.current = next;
    setMessage(next < 0 ? "" : history[next]);
  };

  /** The trailers menu: Signed-off-by as you, Co-authored-by any recent author of the repository. */
  const openTrailers = async (event: React.MouseEvent) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!repoPath) return;
    const me = await getEffectiveIdentity(repoPath).catch(() => null);
    const mine = me?.email?.toLowerCase() ?? "";
    const authors = new Map<string, string>();
    for (const commit of useRepoStore.getState().commits) {
      const email = commit.author_email.trim();
      if (!email || email.toLowerCase() === mine || authors.has(email.toLowerCase())) continue;
      authors.set(email.toLowerCase(), person(commit.author_name, email));
      if (authors.size >= 15) break;
    }
    const items: MenuItem[] = [];
    if (me?.name && me.email) {
      const line = `Signed-off-by: ${person(me.name, me.email)}`;
      items.push({ label: t("changes.signOff"), icon: Check, onClick: () => setMessage((m) => withTrailer(m, line)) });
    }
    [...authors.values()].forEach((who, i) =>
      items.push({
        label: t("changes.coAuthor", { who }),
        icon: UserPlus,
        separated: i === 0 && items.length > 0,
        onClick: () => setMessage((m) => withTrailer(m, `Co-authored-by: ${who}`)),
      }),
    );
    if (items.length === 0) items.push({ label: t("changes.noAuthors"), disabled: true, onClick: () => {} });
    setCommitMenu({ x: rect.left, y: rect.top - 4, items });
  };

  // The pre-commit secret scan (when enabled), then the commit. Hits hold the commit behind the
  // SecretScanModal; a scan that itself errors must not block committing either, but it is not a
  // clean scan — the same modal says the changes could not be checked and offers Retry or «commit
  // anyway», instead of committing as if nothing had been looked at.
  const scanThenCommit = async (request: CommitRequest) => {
    if (secretScanEnabled) {
      setScanning(true);
      let scan: SecretScanOutcome;
      try {
        scan = classifySecretScan(await scanStagedSecrets(request.target.repoPath));
      } catch (e) {
        scan = { kind: "unverified", error: String(e) };
      } finally {
        setScanning(false);
      }
      if (scan.kind !== "clean") {
        setSecretGate({ request, scan });
        return;
      }
    }
    await performCommit(request);
  };

  /** Commit entry point. The repository, branch, message, amend flag and what runs afterwards are
   *  all read here, at the click — see `CommitTarget`. */
  const handleCommit = async () => {
    const target = commitTargetOf(useRepoStore.getState());
    const after = afterCommit.current;
    afterCommit.current = "none";
    if (!target) return;
    const request: CommitRequest = { target, message: message.trim(), amend, after };
    if (request.amend) {
      if (!(await confirmPushedAmend())) return;
      if (!stillOnTarget(target, "commit")) return;
    }
    await scanThenCommit(request);
  };

  /** The keyboard's row, if it is still listed where it was. */
  const currentEntry = (): { entry: FileStatusEntry; staged: boolean } | null => {
    if (!current) return null;
    const entry = (current.staged ? status.staged : unstagedAndUntracked).find((e) => e.path === current.path);
    return entry ? { entry, staged: current.staged } : null;
  };
  /** A key that landed on a control inside the list is that control's: Space and Enter press a button. */
  const onControl = (event: KeyboardEvent) =>
    event.target instanceof Element && !!event.target.closest("button, a, input, textarea, select");
  /** The Commit button's own test — the keys commit exactly when the button would. */
  const commitReady = !busy && !aiBusy && !scanning && (amend ? true : !!message.trim() && status.staged.length > 0);

  keys.current = {
    "git.commit": () => {
      if (!commitReady) return false;
      afterCommit.current = "none";
      void handleCommit();
    },
    "git.commitAndPush": () => {
      if (!commitReady) return false;
      afterCommit.current = "push";
      void handleCommit();
    },
    "git.generateMessage": () => {
      if (aiBusy) return;
      if (status.staged.length === 0) {
        useToastStore.getState().pushToast(t("changes.stageFirst"), "info");
        return;
      }
      void generateWithAi();
    },
    "git.toggleStage": (event) => {
      if (onControl(event)) return false;
      const at = currentEntry();
      if (!at) return false;
      if (pending !== null) return;
      const { entry, staged } = at;
      if (staged) void runAction(entry.path, "unstage", () => unstageFile(entry.path));
      else if (entry.status === "conflicted") void runAction(entry.path, "stage", () => markConflictResolved(entry.path));
      else void runAction(entry.path, "stage", () => stageFile(entry.path));
      // The selection follows the file across on its own (see the effect above); the docked row is
      // moved by hand.
      if (docked) setCursor({ path: entry.path, staged: !staged });
    },
    "git.openFileDiff": (event) => {
      if (onControl(event)) return false;
      const at = currentEntry();
      if (!at) return false;
      if (docked) {
        if (!onOpenDiff) return false;
        onOpenDiff(at.entry.path);
        return;
      }
      // The diff is already beside the list for the selected row: Enter takes the focus into it, so
      // ⌥F5 and the arrow keys go on from there.
      setSelected({ path: at.entry.path, staged: at.staged });
      requestAnimationFrame(() => diffPane.current?.focus());
    },
    "git.discardFile": (event) => {
      if (onControl(event)) return false;
      const at = currentEntry();
      if (!at || at.staged || at.entry.status === "conflicted") return false;
      if (pending !== null) return;
      const { entry } = at;
      void (async () => {
        if (await confirmAction(t("changes.discardConfirm", { path: entry.path }))) {
          void runAction(entry.path, "discard", () => discardFile(entry.path));
        }
      })();
    },
    // ⌃⇧G A / Q with the panel on screen: through the panel, so its own button shows the spinner.
    // With nothing to do, the catalog's fallback says so.
    "git.stageAll": () => {
      if (status.unstaged.length + status.untracked.length === 0) return false;
      if (pending !== null) return;
      void runAction("__stage_all__", "all", () => stageAll());
    },
    "git.unstageAll": () => {
      if (status.staged.length === 0) return false;
      if (pending !== null) return;
      void runAction("__unstage_all__", "all", () => unstageAll());
    },
  };

  /** ↑/↓ in the focused list walk its rows, in the order they are drawn — the tree's too. */
  const onListKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.target !== event.currentTarget) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-change-row]")];
    if (rows.length === 0) return;
    event.preventDefault();
    const down = event.key === "ArrowDown";
    const at = current ? rows.findIndex((row) => row.dataset.changeRow === rowKey(current.path, current.staged)) : -1;
    const next = at === -1 ? (down ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, at + (down ? 1 : -1)));
    const raw = rows[next].dataset.changeRow ?? "";
    const split = raw.indexOf(":");
    const pick = { path: raw.slice(split + 1), staged: raw.slice(0, split) === "staged" };
    if (docked) setCursor(pick);
    else setSelected(pick);
    rows[next].scrollIntoView({ block: "nearest" });
  };

  return (
    <div ref={panelRoot} data-shortcut-scope="git.changes" className="flex h-full min-h-0 flex-col">
      {/* Whenever git has something half done *or* the index holds conflicts — not only during a
          merge, which left a conflicted revert, cherry-pick, rebase or stash pop invisible. */}
      {(operation !== null || conflicts.length > 0) && <ConflictsBanner />}
      <div className="relative flex min-h-0 flex-1">
      {/* Fixed-width only while it has a neighbour. With no file selected there is no diff pane to
          share the row with, so the list takes the whole width rather than leaving a placeholder
          where the diff would have been. */}
      <div
        {...(selected ? listFold.panelProps : {})}
        hidden={selected !== null && listFold.collapsed}
        className={`flex flex-col overflow-hidden bg-[var(--cf-surface)] ${
          selected ? "shrink-0" : "min-w-0 flex-1"
        }`}
      >
        <div className="flex items-center justify-between gap-1.5 border-b border-[var(--cf-border)] px-3 py-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-[12px] font-semibold text-[var(--cf-text-muted)]">
              {t("changes.changes")}
            </span>
            <RepoFeaturesBadge />
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {/* The way back when the watcher has not seen something.
                Everything here normally arrives on its own — `App.tsx` refreshes the repository on
                every `repo:fs-changed` — but the watcher is not a promise. It drops whole trees by
                name (`IGNORED_DIRS` in `watcher.rs`), and a working copy on a network share, an
                SMB mount or a container bind mount produces no filesystem events at all on macOS.
                In any of those the panel is showing a repository that has moved on with no way to
                say so, which is exactly the state a manual refresh exists for. */}
            <button
              onClick={() => {
                if (repoPath) useMultiDiffStore.getState().open({ kind: "working", repoPath });
              }}
              disabled={!repoPath || !status || status.staged.length + unstagedAndUntracked.length === 0}
              title={t("changes.openAll")}
              aria-label={t("changes.openAll")}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-40"
            >
              <Files size={12} />
            </button>
            {/* The whole of what is uncommitted, asked about in the repository's chat: `@cambios`
                brings the diff when the turn runs. Left in the box, never sent. */}
            <button
              onClick={() => {
                const where = repoPath ? projectAt(repoPath) : null;
                if (where) askInRepoChat(where.projectId, `${t("chat.askChanges")} @${useLanguageStore.getState().language === "es" ? "cambios" : "changes"} `);
              }}
              disabled={!repoPath || !status || status.staged.length + unstagedAndUntracked.length === 0}
              title={`${t("chat.askAboutThis")} — ${t("chat.askAboutThisHint")}`}
              aria-label={t("chat.askAboutThis")}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-40"
            >
              <MessageSquareText size={12} />
            </button>
            <button
              onClick={() => void forceRefresh()}
              disabled={refreshing}
              title={`${t("changes.refresh")} — ${t("changes.refreshHint")}`}
              aria-label={t("changes.refresh")}
              className="flex h-[22px] w-[22px] items-center justify-center rounded-md text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)] disabled:opacity-40"
            >
              <RefreshCw size={12} className={refreshing ? "animate-spin" : undefined} />
            </button>
            <div className="flex items-center gap-0.5 rounded-md border border-[var(--cf-border)] p-0.5">
              <button
                onClick={() => setViewMode("list")}
                title={t("changes.listView")}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-md ${
                  viewMode === "list"
                    ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                    : "text-[var(--cf-text-muted)]"
                }`}
              >
                <List size={12} />
              </button>
              <button
                onClick={() => setViewMode("tree")}
                title={t("changes.treeView")}
                className={`flex h-[22px] w-[22px] items-center justify-center rounded-md ${
                  viewMode === "tree"
                    ? "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]"
                    : "text-[var(--cf-text-muted)]"
                }`}
              >
                <FolderTree size={12} />
              </button>
            </div>
            {/* Last in the row, so "close this panel" sits where a panel's close control belongs —
                see `headerAction`. Nothing on the standalone screen passes one. */}
            {headerAction}
          </div>
        </div>

        {(status.staged.length + unstagedAndUntracked.length > 0 || filter) && (
          <div className="border-b border-[var(--cf-border)] px-2 py-1.5">
            <div className="flex h-[24px] items-center gap-1.5 rounded-md border border-[var(--cf-border)] px-2 focus-within:border-[var(--cf-accent)]">
              <Search size={11} className="shrink-0 text-[var(--cf-text-faint)]" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && filter) {
                    e.preventDefault();
                    e.stopPropagation();
                    setFilter("");
                  }
                }}
                placeholder={t("changes.filter")}
                aria-label={t("changes.filter")}
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--cf-text-faint)]"
              />
              {filter && (
                <button type="button" onClick={() => setFilter("")} aria-label={t("common.close")} className="shrink-0 text-[var(--cf-text-faint)] hover:text-[var(--cf-text)]">
                  <X size={11} />
                </button>
              )}
            </div>
          </div>
        )}
        {/* Focusable, so the keys for the selected row (Space, Enter, ⌘⌫) and ↑/↓ have somewhere to
            land: a click on a row focuses the list. */}
        <div
          ref={setListScroller}
          tabIndex={0}
          data-shortcut-scope="git.changes.list"
          aria-label={t("changes.changes")}
          onKeyDown={onListKey}
          className="flex-1 overflow-auto p-2 outline-none"
        >
          <UnpushedCommitsSection />

          <div className="mb-3">
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase text-[var(--cf-text-muted)]">
                {t("changes.staged")} ({status.staged.length})
              </span>
              {status.staged.length > 0 && (
                <button
                  type="button"
                  onClick={() => runAction("__unstage_all__", "all", () => unstageAll())}
                  disabled={pending !== null && pending.path !== "__unstage_all__"}
                  title={t("changes.unstageAll")}
                  aria-label={t("changes.unstageAll")}
                  className={actionButtonClass("accent")}
                >
                  {pending?.path === "__unstage_all__" ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <ListMinus size={13} />
                  )}
                </button>
              )}
            </div>
            {viewMode === "tree" ? (
              <FileTreeSection
                entries={stagedShown}
                isSelected={(entry) => isCurrent(entry.path, true)}
                staged
                onSelectEntry={(entry) => selectRow(entry, true)}
                buildActions={(entry) => buildStagedActions(entry)}
                onContextMenu={(event, entry) => openFileMenu(event, entry, true)}
                submoduleOf={submoduleOf}
                scroller={listScroller}
              />
            ) : stagedShown.length >= WINDOW_FROM ? (
              <WindowedRows
                count={stagedShown.length}
                scroller={listScroller}
                keyOf={(index) => stagedShown[index].path}
                render={(index) => {
                  const entry = stagedShown[index];
                  return (
                    <FileRow
                      entry={entry}
                      windowed
                      staged
                      selected={isCurrent(entry.path, true)}
                      onSelect={() => selectRow(entry, true)}
                      actions={buildStagedActions(entry)}
                      onContextMenu={(event) => openFileMenu(event, entry, true)}
                      submodule={submoduleOf(entry.path)}
                    />
                  );
                }}
              />
            ) : (
              stagedShown.map((entry, at) => (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  at={at}
                  staged
                  selected={isCurrent(entry.path, true)}
                  onSelect={() => selectRow(entry, true)}
                  actions={buildStagedActions(entry)}
                  onContextMenu={(event) => openFileMenu(event, entry, true)}
                  submodule={submoduleOf(entry.path)}
                />
              ))
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="text-[11px] font-semibold uppercase text-[var(--cf-text-muted)]">
                {t("changes.changes")} ({unstagedAndUntracked.length})
              </span>
              <div className="flex items-center gap-1">
                {/* The 🛡 and its engine as one control: the shield runs the analysis, the chevron
                    beside it changes the `analyze` row of the routing (`AiTask::Analyze`'s key, the
                    task the run actually goes through) without a trip to Settings. Both halves name
                    that engine on hover — worth it because a failed run fails as `failed to launch
                    'opencode'`, a binary the user never chose by that name. */}
                {unstagedAndUntracked.length > 0 && (
                  <ChatModelPicker
                    task="analyze"
                    variant="split"
                    liveModel={null}
                    chatActive={false}
                    title={t("changes.analyzeModelHint")}
                    tour="changes-analyze"
                    action={{
                      icon: <ShieldCheck size={13} />,
                      label: t("analyze.button"),
                      onClick: () => {
                        // Its own tab in the assistant — whatever else is open there stays open.
                        const projectId = useWorkspaceStore.getState().activeProjectId;
                        if (projectId) openAnalysis(projectId, { run: true });
                      },
                    }}
                  />
                )}
                {unstagedAndUntracked.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      // Conflicted rows are not counted: discarding all skips them (the banner
                      // owns them), and the number should be what actually goes.
                      const discardable = unstagedAndUntracked.filter((e) => e.status !== "conflicted").length;
                      const ok = await confirmAction(
                        t("changes.discardAllConfirm", { n: discardable }),
                        true,
                        t("changes.discardAll"),
                      );
                      if (!ok) return;
                      // The selected file may be one of the ones about to vanish — drop the
                      // selection rather than leaving the diff pane on a file that no longer differs.
                      if (selected && !selected.staged) setSelected(null);
                      void runAction("__discard_all__", "all", () => discardAll());
                    }}
                    disabled={pending !== null && pending.path !== "__discard_all__"}
                    title={t("changes.discardAll")}
                    aria-label={t("changes.discardAll")}
                    className={actionButtonClass("danger")}
                  >
                    {pending?.path === "__discard_all__" ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <Undo2 size={13} />
                    )}
                  </button>
                )}
                {unstagedAndUntracked.length > 0 && (
                  <button
                    type="button"
                    onClick={() => runAction("__stage_all__", "all", () => stageAll())}
                    disabled={pending !== null && pending.path !== "__stage_all__"}
                    title={t("changes.stageAll")}
                    aria-label={t("changes.stageAll")}
                    className={actionButtonClass("accent")}
                  >
                    {pending?.path === "__stage_all__" ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <ListPlus size={13} />
                    )}
                  </button>
                )}
              </div>
            </div>
            {viewMode === "tree" ? (
              <FileTreeSection
                entries={workingShown}
                isSelected={(entry) => isCurrent(entry.path, false)}
                staged={false}
                onSelectEntry={(entry) => selectRow(entry, false)}
                buildActions={(entry) => buildUnstagedActions(entry)}
                onContextMenu={(event, entry) => openFileMenu(event, entry, false)}
                submoduleOf={submoduleOf}
                scroller={listScroller}
              />
            ) : workingShown.length >= WINDOW_FROM ? (
              <WindowedRows
                count={workingShown.length}
                scroller={listScroller}
                keyOf={(index) => workingShown[index].path}
                render={(index) => {
                  const entry = workingShown[index];
                  return (
                    <FileRow
                      entry={entry}
                      windowed
                      staged={false}
                      selected={isCurrent(entry.path, false)}
                      onSelect={() => selectRow(entry, false)}
                      actions={buildUnstagedActions(entry)}
                      onContextMenu={(event) => openFileMenu(event, entry, false)}
                      submodule={submoduleOf(entry.path)}
                    />
                  );
                }}
              />
            ) : (
              workingShown.map((entry, at) => (
                <FileRow
                  key={entry.path}
                  entry={entry}
                  at={at}
                  staged={false}
                  selected={isCurrent(entry.path, false)}
                  onSelect={() => selectRow(entry, false)}
                  actions={buildUnstagedActions(entry)}
                  onContextMenu={(event) => openFileMenu(event, entry, false)}
                  submodule={submoduleOf(entry.path)}
                />
              ))
            )}
          </div>
        </div>

        <div className="border-t border-[var(--cf-border)] p-2">
          <div className="relative" data-shortcut-scope="git.changes.message">
            <textarea
              value={message}
              onChange={(e) => {
                setMessage(e.target.value);
                historyAt.current = -1;
              }}
              onKeyDown={onMessageKey}
              placeholder={amend ? t("changes.amendPlaceholder") : t("changes.commitMessage")}
              rows={3}
              disabled={aiBusy}
              className="w-full resize-none rounded-md border border-[var(--cf-border)] bg-transparent px-2 py-1.5 pr-12 text-[13px] outline-none focus:border-[var(--cf-accent)] disabled:opacity-50"
            />
            {/* The ✨ and its engine as one control, the same as the 🛡 above: the glyph writes the
                message, the chevron changes the `commit` row of the routing (`AiTask::Commit`'s key,
                what `generate_commit_message` loads its config from). Both halves name that engine
                on hover — "why is this message suddenly terrible" is a question about the model far
                more often than about the diff. The engine used to be a second control beside Commit,
                which read as an option of the commit itself rather than of this button. */}
            <ChatModelPicker
              task="commit"
              variant="split"
              liveModel={null}
              chatActive={false}
              title={t("changes.commitModelHint")}
              className="absolute right-1 top-1"
              action={{
                // The orb, not a spinner: this is a model writing the message.
                icon: aiBusy ? <ThinkingOrb size="sm" /> : <AiSparkles size={13} />,
                label: status.staged.length === 0 ? t("changes.stageFirst") : t("changes.generateWithAi"),
                onClick: () => void generateWithAi(),
                disabled: aiBusy || status.staged.length === 0,
              }}
            />
          </div>
          {aiError &&
            (aiError.isQuotaExceeded ? (
              <div className="mt-1.5 flex items-start gap-2 rounded-md bg-[color-mix(in_oklab,var(--cf-warning)_14%,transparent)] px-2 py-1.5 text-[11px] text-[var(--cf-text)]">
                <Clock size={13} className="mt-0.5 shrink-0 text-[var(--cf-warning)]" />
                <span className="min-w-0">
                  {aiError.kind === "billing" ? t("ai.billingMessage") : t("changes.quotaMessage")}{" "}
                  {quotaRetryText(aiError, t)}
                  {/* The provider's own words: "resets 12am (…)" is the fact that matters here. */}
                  <span className="mt-0.5 block break-words text-[var(--cf-text-muted)]">{aiError.message}</span>
                </span>
              </div>
            ) : (
              <p className="mt-1 text-[11px] text-[var(--cf-danger)]">{aiError.message}</p>
            ))}
          <div className="mt-1.5 flex items-center gap-2 px-0.5">
            <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--cf-text-muted)]" title={t("changes.amendHint")}>
              <Checkbox checked={amend} onChange={(on) => void toggleAmend(on)} />
              {t("changes.amend")}
            </label>
            <span className="flex-1" />
            <button
              type="button"
              onClick={(e) => void openTrailers(e)}
              title={t("changes.trailers")}
              aria-label={t("changes.trailers")}
              aria-haspopup="menu"
              className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            >
              <UserPlus size={13} />
            </button>
          </div>
          {/* Commit, and beside it the rest of VS Code's commit menu: commit and push, amend. An amend
              may run with nothing staged — then it rewrites the message alone. */}
          {(() => {
            const canCommit = !busy && !aiBusy && !scanning && (amend ? true : !!message.trim() && status.staged.length > 0);
            return (
              <div className="mt-2 flex">
                <button
                  disabled={!canCommit}
                  onClick={() => {
                    afterCommit.current = "none";
                    void handleCommit();
                  }}
                  className="flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-l-md bg-[var(--cf-accent-fill)] py-1.5 text-[13px] font-medium text-[var(--cf-on-accent)] disabled:opacity-40"
                >
                  {scanning && <Loader2 size={13} className="animate-spin" />}
                  {scanning ? t("secrets.scanning") : amend ? t("changes.amendCommit") : t("changes.commit")}{" "}
                  {!scanning && status.staged.length > 0 ? `(${status.staged.length})` : ""}
                </button>
                <button
                  type="button"
                  disabled={!canCommit}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setCommitMenu({
                      x: rect.right - 220,
                      y: rect.top - 4,
                      items: [
                        {
                          label: amend ? t("changes.amendAndPush") : t("changes.commitAndPush"),
                          icon: UploadCloud,
                          onClick: () => {
                            afterCommit.current = "push";
                            void handleCommit();
                          },
                        },
                        {
                          label: amend ? t("changes.amendOff") : t("changes.amendLast"),
                          icon: GitCommitHorizontal,
                          onClick: () => void toggleAmend(!amend),
                        },
                      ],
                    });
                  }}
                  aria-label={t("changes.commitMore")}
                  title={t("changes.commitMore")}
                  aria-haspopup="menu"
                  className="flex w-7 shrink-0 items-center justify-center rounded-r-md border-l border-[color-mix(in_oklab,var(--cf-on-accent)_25%,transparent)] bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)] disabled:opacity-40"
                >
                  <ChevronDown size={13} />
                </button>
              </div>
            );
          })()}
          {/* Where Commit will land — the same repo and branch `handleCommit` captures at the click. */}
          {repoPath && (
            <div
              className="mt-1 truncate px-0.5 text-[11px] text-[var(--cf-text-muted)]"
              title={repoPath}
            >
              {"→ "}
              {commitTargetLabel(
                { repoPath, branch: status.current_branch ?? null, detached: status.is_detached ?? false },
                repoDisplayName(repoPath),
                t("statusbar.detachedHead"),
              )}
            </div>
          )}
        </div>
      </div>

      {selected && (
        <>
          {listFold.collapsed ? (
            <CollapsedPanelBar label={t("tabbar.changes")} title={t("common.expandPanel")} onExpand={listFold.expand} />
          ) : (
          <PanelSeam
            fold={listFold}
            axis="x"
            value={listFold.width}
            min={LIST_MIN}
            max={LIST_MAX}
            onChange={(w) => setSize("changesListWidth", w)}
            onCommit={(w) => commitSize("changesListWidth", w)}
          />
          )}

          <div ref={diffPane} tabIndex={-1} className="min-h-0 flex-1 overflow-hidden bg-[var(--cf-surface)] outline-none">
            {/* The same wait the stash diff shows while its own fetch is out — a file's diff is a
                round trip now rather than a slice of an array the watcher already paid for, and a
                pane that blanks for it would read as broken. `null` is "on its way", `[]` is
                "nothing to show", which `DiffView` draws as its own empty state. */}
            {diffError ? (
              <EmptyState
                icon={AlertTriangle}
                title={t("changes.diffLoadFailed")}
                subtitle={diffError}
                action={
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => {
                        setDiffError(null);
                        setDiffNonce((n) => n + 1);
                      }}
                    >
                      <RefreshCw size={12} />
                      {t("changes.diffRetry")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={clearSelection}>
                      {t("common.close")}
                    </Button>
                  </div>
                }
              />
            ) : selectedDiff ? (
              <DiffView files={selectedDiff} onClose={clearSelection} staging={staging} toolbarExtra={diffToolbar} sides={diffSides} />
            ) : (
              <div className="flex h-full items-center justify-center">
                <BouncingDots />
              </div>
            )}
          </div>
        </>
      )}
      </div>
      {secretGate && (
        <SecretScanModal
          hits={secretGate.scan.kind === "hits" ? secretGate.scan.hits : []}
          unverified={
            secretGate.scan.kind === "unverified"
              ? { repo: repoDisplayName(secretGate.request.target.repoPath), error: secretGate.scan.error }
              : undefined
          }
          onCancel={() => setSecretGate(null)}
          onCommitAnyway={async () => {
            const { request } = secretGate;
            setSecretGate(null);
            await performCommit(request);
          }}
          onRetry={
            secretGate.scan.kind === "unverified"
              ? async () => {
                  const { request } = secretGate;
                  setSecretGate(null);
                  if (stillOnTarget(request.target, "commit")) await scanThenCommit(request);
                }
              : undefined
          }
        />
      )}

      {fileMenu && (
        <ContextMenu x={fileMenu.x} y={fileMenu.y} items={fileMenu.items} onClose={() => setFileMenu(null)} />
      )}
      {commitMenu && (
        <ContextMenu x={commitMenu.x} y={commitMenu.y} items={commitMenu.items} onClose={() => setCommitMenu(null)} />
      )}

      {historyPath && <FileHistoryModal path={historyPath} onClose={() => setHistoryPath(null)} />}
    </div>
  );
}

/** The workspace and project a repository path is registered as, if it is one. */
/**
 * A generated commit message landed — said where the user is, not only where the box is.
 *
 * It used to say nothing: the message appeared in the box of the repository it was for, which is
 * exactly the one the user had left while the model thought (user, 2026-11-05: «al generar commit
 * con IA y me pongo en otro repositorio no avisa»). So it is filed in the notification centre, whose
 * card leads back to that repository's Changes. On the repository itself, on screen, the box filling
 * in is the news: the row is only a record. (It used to add a toast with the way back as well — two
 * cards for one event.)
 */
function announceCommitMessage(repoPath: string, workspaceId: string | null, status: "success" | "error"): void {
  const repo = repoDisplayName(repoPath);
  const where = projectAt(repoPath);
  notify({
    source: "changes",
    titleKey: status === "success" ? "notifications.commitMessageReady" : "notifications.commitMessageFailed",
    status,
    detail: repo,
    workspaceId: where?.workspaceId ?? workspaceId,
    target: where ? { projectId: where.projectId, view: "changes" } : undefined,
    seenHere: useRepoStore.getState().repoPath === repoPath && viewOnScreen("changes"),
  });
}

function projectAt(repoPath: string): { workspaceId: string; projectId: string } | null {
  const normal = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  for (const [workspaceId, projects] of Object.entries(useWorkspaceStore.getState().projectsByWorkspace)) {
    const project = (projects ?? []).find((p) => normal(p.local_path) === normal(repoPath));
    if (project) return { workspaceId, projectId: project.id };
  }
  return null;
}
