import { CollapsedPanelBar, PanelSeam, useCollapsiblePanel } from "../common/CollapsedPanelBar";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { create } from "zustand";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { computeGraphLayout, laneColor } from "../../lib/graphLayout";
import { useRepoStore } from "../../state/repoStore";
import { useLayoutStore } from "../../state/layoutStore";
import { confirmAction } from "../../state/confirmStore";
import { promptAction } from "../../state/promptStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "../../state/toastStore";
import { useUiStore } from "../../state/uiStore";
import * as api from "../../lib/tauri/commands";
import { describeGitError, stoppedOperation } from "../../lib/gitErrors";
import { DiffView } from "./DiffView";
import type { DiffSides } from "./BinaryDiff";
import { EmptyState } from "../common/EmptyState";
import { ResizeHandle } from "../common/ResizeHandle";
import { Tooltip } from "../common/Tooltip";
import { buttonClass, iconButtonClass } from "../common/Button";
import { fieldClass, toolbarClass } from "../common/recipes";
import {
  Archive,
  ChevronsDown,
  Cloud,
  Crosshair,
  GitBranch,
  History,
  Loader2,
  Pencil,
  Play,
  RotateCcw,
  Search,
  Tag,
  Trash2,
  Undo2,
  X,
  type LucideIcon,
} from "lucide-react";
import { useLanguageStore, useT } from "../../state/languageStore";
import { useWorkspaceStore } from "../../state/workspaceStore";
import { askInRepoChat, uncommittedFileCount } from "../../lib/aiPanelNav";
import { commitWebUrl, preferredRemoteUrl } from "../../lib/remoteWeb";
import { ago } from "../../lib/relativeAgo";
import { authorHue, initials } from "../../lib/authorMark";
import { narrowingCount } from "../../lib/commitFilter";
import { stashCommit, WORKING_ROW_ID, withPseudoRows, type PseudoRow } from "../../lib/graphRows";
import { CommitCompareModal } from "./CommitCompareModal";
import { InteractiveRebaseModal } from "./InteractiveRebaseModal";
import { GraphFilterButton, GraphScopePicker } from "./GraphFilters";
import { ContextMenu } from "../common/ContextMenu";
import { ensureFlowContextEntries, flowMenuItems } from "../../state/flowContextStore";
import { matchesCommit } from "../../lib/gitActions";
import { commitMenuItems, refMenuItems } from "./commitMenu";
import { useGitToolsStore } from "../../state/gitToolsStore";
import { reportCommitFailure } from "../../state/gitOutputStore";
import { BisectBanner } from "./BisectBanner";
import { ReflogModal } from "./ReflogModal";
import { reflogOpKey } from "../../lib/undoPlan";
import type { BisectState } from "../../lib/tauri/gitCommands";
import type { CommitInfo, StashInfo } from "../../types/domain";
import { Skeleton, SkeletonRows } from "../common/Skeleton";
import {
  FILE_STATUS_LETTER_CLASS,
  fileStatusColor,
  fileStatusLabelKey,
  fileStatusLetter,
} from "../../lib/fileStatus";
import type { CommitRef, FileDiffInfo, RefKind } from "../../types/domain";
import { useFrameThrottle } from "../../lib/frameThrottle";
import { useMultiDiffStore } from "../../state/multiDiffStore";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isModClick, isTypingTarget } from "../../lib/keys";

const ROW_HEIGHT = 30;
const LANE_WIDTH = 16;
const DOT_RADIUS = 4;
/** HEAD's dot: a ring, a step larger than the discs around it. "Where am I" is then answered by the
 *  graph itself and not only by a chip naming the checked-out branch — which on a detached HEAD no
 *  chip does. */
const HEAD_RADIUS = 5;
const DIFF_MIN = 280;
const DIFF_MAX = 900;
const COL_MIN = 50;
const COL_MAX = 600;
const COLUMN_GAP = 10; // matches Tailwind gap-2.5

/** Where lane 0 sits in from the table's left edge. The graph is the first column now, and a dot
 *  flush against the edge of the pane reads as clipped. */
const GRAPH_PAD = 10;
/** Where the graph's heading starts: over the left edge of lane 0's dot, the column's first ink —
 *  the way every other heading starts where its column's text does. At the header's own `pl-2` it
 *  sat six pixels short of the dots, over nothing in particular. */
const GRAPH_HEADING_INSET = GRAPH_PAD + LANE_WIDTH / 2 - DOT_RADIUS;
/** The graph heading's width until the header has been measured (see `graphHeadingWidth`): "Graph"
 *  and "Grafo" in the heading voice — 11px semibold, 0.06em tracking — both come to a little over
 *  42px in Instrument Sans. */
const GRAPH_HEADING_FALLBACK = 43;
/** The rows' right padding (`pr-3`). Part of the fixed width, so the slack stays a subtraction. */
const ROW_PAD_RIGHT = 12;
/** One file inside an expanded commit — shorter than a commit row, because it carries one line of
 *  monospace and no chips. */
const FILE_ROW_HEIGHT = 22;
/** Breathing room above and below an expanded commit's file list, so the first path doesn't sit
 *  flush against the row that owns it. */
const FILE_LIST_PAD = 4;
/** Where a file row's status letter starts: one small step in from the message column it hangs
 *  under, which is what makes the list read as *belonging to* that commit rather than as more rows
 *  in the same table. */
const FILE_INDENT = 8;
/**
 * Below this much message, the tags step aside — see `RefChips`.
 *
 * About the width of a summary and its two chips with the summary still readable. Measured against
 * the message column rather than the window, because what it protects is the message: widening the
 * author column or opening the diff beside the table eats the same room a small window does.
 */
const NARROW_MESSAGE = 420;

/** The least the message gives way to before the table scrolls sideways. */
const MESSAGE_FLOOR = 180;

/** A column heading: the app's section-label voice — 11px uppercase, faint — left-aligned over the
 *  cells it heads, where centred labels sat over left-aligned text and named the middle of nothing. */
const COLUMN_HEADING =
  "min-w-0 text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--cf-text-faint)]";

/** Rows kept rendered above and below the viewport, so a fast scroll never lands on empty space.
 *  Same idea, same number as the result grid's — see `db/ResultGrid`. */
const OVERSCAN = 12;

/**
 * The full date format of the date column's tooltip, built once for the module (the cell itself is
 * relative — "hace 2 h" — see `ago`).
 *
 * `toLocaleDateString(undefined, {…})` reads like it costs nothing and does not: every call hands
 * the engine a *fresh* options object, which it has to resolve into an `Intl.DateTimeFormat` from
 * scratch because it has no way to know it has seen these options before. This table draws two
 * dates per row and can hold five hundred rows, so that was a thousand format resolutions per
 * render — measured at 22-34ms, against 0.59ms with the two instances cached here.
 *
 * `undefined` as the locale is deliberate and must stay: these follow the *system* locale, not the
 * app's `languageStore`. Hoisting preserves that exactly; "fixing" it to the app language would be
 * a behaviour change nobody asked for.
 */
const FULL_DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "short" });

function formatFullDateTime(ts: number): string {
  return FULL_DATE_TIME.format(new Date(ts * 1000));
}

/** How many chips a row shows before the rest become a counter. They share the message's cell, and
 *  every chip past two is width the summary gives up for a name a hover can supply. */
const MAX_REF_CHIPS = 2;

/**
 * The glyph for each kind of ref. It says what the chip's colour says (see [`REF_HUE`]), on purpose:
 * a glyph survives colour-blindness and small type, which is where two hues start to converge.
 */
const REF_GLYPH: Record<RefKind, LucideIcon> = { branch: GitBranch, remote: Cloud, tag: Tag };

/**
 * The colour for each kind of ref: a local branch teal, a remote-tracking branch blue, a tag amber.
 *
 * Colour follows the *kind* again, not the lane (the user's call, 2026-09-25: "antes estaba más
 * colorido"). For a while each chip wore the colour of the graph line its commit sat on, and lane 0
 * is the accent — so on a history that is one line, which is most of them, every branch, remote and
 * tag came out the same accent pill and the chips said nothing a glance could pick up. The dot at
 * the start of the row still says which line it is.
 *
 * Fixed hues rather than accent-derived ones, for the schema legend's reason: they sit next to each
 * other on one row, so what they must be is distinct from each other whatever the accent is. The
 * values are theme tokens (`--cf-ref-*` in `index.css`), a darker shade on light and a lighter one
 * on dark, because they are read as text.
 */
const REF_HUE: Record<RefKind, string> = {
  branch: "var(--cf-ref-branch)",
  remote: "var(--cf-ref-remote)",
  tag: "var(--cf-ref-tag)",
};

/**
 * One ref, as a chip, in the colour of its kind — see [`REF_HUE`].
 *
 * **Three channels, and each answers what it is best at.**
 * - *Hue* — what it is: a branch, a remote-tracking branch, a tag. Doubled by the glyph.
 * - *Fill* — how present it is. A remote is an outline with no fill, because it is a record of where
 *   a branch stood on the server rather than a thing in this working copy, and a column where
 *   `origin/*` shouts as loudly as `main` is the column this replaces. The branch you are actually
 *   *on* fills harder and goes semibold — the answer to "where am I", which can only ever be true
 *   on one row.
 * - *Shape* — tags are pills, everything else a square-cornered chip.
 *
 * `title` rather than the app's own `Tooltip`: the name is *truncated*, not missing, so this is the
 * fallback case that `Tooltip`'s own note reserves for the platform's — and it is per-row in a list
 * that can run to a thousand commits, where a portalled component per chip is a cost with nothing
 * to show for it.
 *
 * `display` is the caller's, and it is the only display utility on the element: whether a chip is
 * drawn at all depends on how much room the message has (see [`RefChips`]), and two display classes
 * on one element are resolved by stylesheet order rather than by which one was meant.
 */
function RefChip({
  commitRef,
  isCurrent,
  display,
  onMenu,
}: {
  commitRef: CommitRef;
  isCurrent: boolean;
  display: string;
  onMenu: RefMenuOpener;
}) {
  const Icon = REF_GLYPH[commitRef.kind];
  const hue = REF_HUE[commitRef.kind];
  const outline = commitRef.kind === "remote";
  return (
    <span
      title={commitRef.name}
      onContextMenu={(event) => onMenu(commitRef, event)}
      className={`${display} h-[19px] min-w-0 max-w-[160px] shrink items-center gap-1 border px-1.5 font-mono text-[11px] ${
        commitRef.kind === "tag" ? "rounded-full" : "rounded-[4px]"
      } ${isCurrent ? "font-semibold" : "font-medium"}`}
      style={{
        // The kind's hue for the text, and washes of it for the box. Not a solid fill with white on
        // top, which is what the checked-out branch once got: at these lightnesses white is
        // comfortable on the blue and unreadable on the amber, and a treatment that depends on which
        // kind of ref it is would not be one treatment.
        color: hue,
        background: outline ? "transparent" : `color-mix(in oklab, ${hue} ${isCurrent ? 26 : 14}%, transparent)`,
        borderColor: `color-mix(in oklab, ${hue} ${outline || isCurrent ? 55 : 28}%, transparent)`,
      }}
    >
      <Icon size={11} className="shrink-0" />
      {/* The checked-out branch says so in words: a heavier chip alone was too quiet to tell it
          from the branch next to it. */}
      {isCurrent && (
        <span className="shrink-0 rounded-[3px] px-[3px] text-[9px] font-bold uppercase leading-[13px] tracking-wide" style={{ background: hue, color: "var(--cf-surface-solid, var(--cf-surface))" }}>
          HEAD
        </span>
      )}
      <span className="truncate">{commitRef.name}</span>
    </span>
  );
}

/** "+2", for the refs a row had no room to draw — named in its `title`. */
function RefOverflow({ refs, display }: { refs: CommitRef[]; display: string }) {
  return (
    <span
      title={refs.map((ref) => ref.name).join("\n")}
      className={`${display} shrink-0 items-center text-[11px] font-medium tabular-nums text-[var(--cf-text-faint)]`}
    >
      +{refs.length}
    </span>
  );
}

/**
 * A commit's refs, as chips at the end of its message.
 *
 * They used to have a column of their own: two hundred pixels on every row, empty on all but the
 * handful of commits that carry a branch or a tag, and taking that width from the one column with
 * something to say on every row. In the message's cell they cost nothing where there is nothing,
 * and where there is something they sit beside the words they label.
 *
 * **Tags step aside when the message runs short of room** — `data-narrow` on the scroll container,
 * set by the same observer that sizes the message (`NARROW_MESSAGE`). A branch is where work is
 * going on and a remote is where it was pushed; a tag is a milestone you already know about, and
 * of the three it is the one a cramped row can drop without hiding anything current. Nothing is
 * lost: the counter then includes them and its `title` names them.
 *
 * Both arrangements are rendered and CSS picks one, rather than the width being read into React:
 * the table is memoised precisely so that a drag of the pane beside it re-renders nothing, and a
 * width in state would hand every row a re-render per pointermove. Each chip carries the display
 * for its own case — drawn in both, drawn only while roomy, drawn only while narrow — and each
 * layout gets its own counter, so "+N" is always the number actually hidden.
 */
/** Opens the chip's own menu, in place of the row's. */
type RefMenuOpener = (ref: CommitRef, event: ReactMouseEvent) => void;

function RefChips({
  refs,
  currentBranch,
  onMenu,
}: {
  refs: CommitRef[];
  currentBranch: string | null;
  onMenu: RefMenuOpener;
}) {
  if (refs.length === 0) return null;
  const narrowShown = refs.filter((ref) => ref.kind !== "tag").slice(0, MAX_REF_CHIPS);
  const roomyHidden = refs.slice(MAX_REF_CHIPS);
  const narrowHidden = refs.filter((ref) => !narrowShown.includes(ref));
  return (
    <span className="flex min-w-0 max-w-[60%] shrink items-center gap-1 overflow-hidden">
      {refs.map((ref, index) => {
        const roomy = index < MAX_REF_CHIPS;
        const narrow = narrowShown.includes(ref);
        if (!roomy && !narrow) return null;
        return (
          <RefChip
            key={`${ref.kind}:${ref.name}`}
            commitRef={ref}
            isCurrent={ref.kind === "branch" && ref.name === currentBranch}
            onMenu={onMenu}
            display={
              roomy && narrow
                ? "inline-flex"
                : roomy
                  ? "inline-flex group-data-[narrow]/graph:hidden"
                  : "hidden group-data-[narrow]/graph:inline-flex"
            }
          />
        );
      })}
      {/* The overflow used to be silent: a commit with a branch, its remote and two tags on it
          showed two chips and no sign that it had four. A counter is smaller than a third chip and
          says the one thing the missing chips were there to say — that there is more here — with
          the names themselves a hover away. */}
      {roomyHidden.length > 0 && (
        <RefOverflow refs={roomyHidden} display="inline-flex group-data-[narrow]/graph:hidden" />
      )}
      {narrowHidden.length > 0 && (
        <RefOverflow refs={narrowHidden} display="hidden group-data-[narrow]/graph:inline-flex" />
      )}
    </span>
  );
}

type BisectMark = "candidate" | "first_bad" | "bad" | "good" | "skip";

/** Which commits a running bisect has something to say about — see `BisectChip`. */
function bisectMarks(bisect: BisectState | null): Map<string, BisectMark> {
  const marks = new Map<string, BisectMark>();
  if (!bisect?.active) return marks;
  for (const id of bisect.good) marks.set(id, "good");
  for (const id of bisect.skipped) marks.set(id, "skip");
  if (bisect.bad) marks.set(bisect.bad, "bad");
  if (bisect.candidate) marks.set(bisect.candidate, "candidate");
  if (bisect.first_bad) marks.set(bisect.first_bad, "first_bad");
  return marks;
}

const BISECT_HUE: Record<BisectMark, string> = {
  candidate: "var(--cf-warning)",
  first_bad: "var(--cf-danger)",
  bad: "var(--cf-danger)",
  good: "var(--cf-success)",
  skip: "var(--cf-text-faint)",
};

/** A bisect verdict on a commit, as a pill beside its refs — the candidate loudest. */
function BisectChip({ mark, t }: { mark: BisectMark; t: ReturnType<typeof useT> }) {
  const hue = BISECT_HUE[mark];
  return (
    <span
      className={`inline-flex h-[19px] shrink-0 items-center rounded-full border px-1.5 text-[11px] ${
        mark === "candidate" || mark === "first_bad" ? "font-semibold" : "font-medium"
      }`}
      style={{
        color: hue,
        borderColor: `color-mix(in oklab, ${hue} 55%, transparent)`,
        background: `color-mix(in oklab, ${hue} ${mark === "candidate" || mark === "first_bad" ? 22 : 10}%, transparent)`,
      }}
    >
      {t(`bisect.mark.${mark}` as Parameters<typeof t>[0])}
    </span>
  );
}

/**
 * One changed path inside an expanded commit, as `git status --short` writes it: a letter, then the
 * file.
 *
 * The letter carries the status on its own — colour *and* glyph, `fileStatusColor` and
 * `fileStatusLetter` — rather than the chip of translated text the diff panel puts above the file.
 * That chip is right where one file is the subject and has a header to itself; here the path is the
 * subject and there can be four hundred of them, and four hundred "Modificado" chips would push
 * every filename they annotate past the right edge. The word is still there, in the `title`.
 *
 * A rename shows both halves with an arrow between them, because "R" beside the new path alone is
 * the one status you cannot act on: it tells you a file moved and hides where it moved *from*.
 */
function CommitFileRow({
  file,
  top,
  left,
  width,
  selected,
  onSelect,
  t,
}: {
  file: FileDiffInfo;
  top: number;
  /** The message column's left edge: the list hangs under the summary of the commit it belongs to,
   *  clear of the lanes, which run on through the block to the commits below. */
  left: number;
  /** From there to the end of the table. The lanes are the first column now, so a deep path has
   *  nothing to run into on its right and can take the width the author and date leave. */
  width: string;
  selected: boolean;
  /** Opens this file in the diff panel. Passed the path the backend can find it by — see the note
   *  on `path` below. */
  onSelect: (path: string) => void;
  t: ReturnType<typeof useT>;
}) {
  // `new_path` first, `old_path` for a deletion. Either is enough: `get_commit_file_diff` matches
  // a delta on whichever side names the path, which is what makes a deleted file openable at all.
  const path = file.new_path ?? file.old_path ?? "";
  const label =
    file.status === "renamed" && file.old_path && file.new_path && file.old_path !== file.new_path
      ? `${file.old_path} → ${file.new_path}`
      : path;
  const color = fileStatusColor(file.status);
  return (
    <button
      type="button"
      onClick={() => onSelect(path)}
      aria-current={selected ? "page" : undefined}
      title={`${t(fileStatusLabelKey(file.status))} — ${label}`}
      style={{ position: "absolute", left, top, width, height: FILE_ROW_HEIGHT, paddingLeft: FILE_INDENT }}
      // The list-row selection every other list in the app wears: the accent wash, text unchanged.
      className={`flex items-center gap-2 rounded-md pr-2 text-left text-[12px] transition-colors duration-100 ${
        selected ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"
      }`}
    >
      <span style={{ color }} className={FILE_STATUS_LETTER_CLASS}>
        {fileStatusLetter(file.status)}
      </span>
      <span className="truncate font-mono text-[var(--cf-text)]">{label}</span>
    </button>
  );
}

/** An author's initials on their own colour — see `authorMark`. */
function AuthorMark({ name, email }: { name: string; email: string }) {
  const hue = authorHue(name, email);
  return (
    <span
      aria-hidden
      className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[8.5px] font-semibold tracking-[0.02em] text-white"
      style={{ background: `oklch(0.6 0.12 ${hue})` }}
    >
      {initials(name, email)}
    </span>
  );
}

/** «Ir a HEAD» from the toolbar, which sits outside the table: a request the table answers by
 *  selecting and scrolling to the commit. `nonce` so the same commit can be asked for twice. */
const useGraphJump = create<{ id: string | null; nonce: number; jumpTo: (id: string) => void }>((set) => ({
  id: null,
  nonce: 0,
  jumpTo: (id) => set((s) => ({ id, nonce: s.nonce + 1 })),
}));

/** Everything left of the diff panel: sticky column headers + the commit rows/graph SVG.
 * Memoized (and reading its own store slices rather than taking props) so dragging the diff
 * panel's resize handle — which only touches `graphDiffWidth` — doesn't force this
 * potentially long commit list to re-render on every pointermove tick. */
const CommitTable = memo(function CommitTable() {
  const allCommits = useRepoStore((s) => s.commits);
  const commitQuery = useRepoStore((s) => s.commitQuery);
  const commitsLoading = useRepoStore((s) => s.commitsLoading);
  const commitsHasMore = useRepoStore((s) => s.commitsHasMore);
  const commitsLoadingMore = useRepoStore((s) => s.commitsLoadingMore);
  const loadMoreCommits = useRepoStore((s) => s.loadMoreCommits);
  const status = useRepoStore((s) => s.status);
  const selectedCommitId = useRepoStore((s) => s.selectedCommitId);
  // The expanded row's file list, and the reason it costs nothing extra: selecting a commit already
  // fetches its diff for the panel on the right, so the inline list is the *paths* out of a payload
  // that is on its way regardless. No second command, no second round trip.
  const commitDiff = useRepoStore((s) => s.commitDiff);
  const commitDiffLoading = useRepoStore((s) => s.commitDiffLoading);
  const selectedCommitPath = useRepoStore((s) => s.selectedCommitPath);
  const selectCommitFile = useRepoStore((s) => s.selectCommitFile);
  const selectCommit = useRepoStore((s) => s.selectCommit);
  const undoCommit = useRepoStore((s) => s.undoCommit);
  // A running bisect marks its candidate and its verdicts on the rows — see `BisectChip`.
  const bisect = useGitToolsStore((s) => s.bisect);
  const bisectStart = useGitToolsStore((s) => s.bisectStart);
  const bisectMark = useGitToolsStore((s) => s.bisectMark);
  const marks = useMemo(() => bisectMarks(bisect), [bisect]);
  const colHash = useLayoutStore((s) => s.sizes.graphColHash);
  const colDate = useLayoutStore((s) => s.sizes.graphColDate);
  const colAuthor = useLayoutStore((s) => s.sizes.graphColAuthor);
  const colMessage = useLayoutStore((s) => s.sizes.graphColMessage);
  // `graphColRefs` is still in `layoutStore` and is simply no longer read: the refs are chips in the
  // message's cell now, not a column. A width saved for it by an older build sits there unused and
  // harmless — nothing else is keyed on it, so there is nothing to migrate.
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const stashes = useRepoStore((s) => s.stashes);
  const remotes = useRepoStore((s) => s.remotes);
  const commitFilter = useRepoStore((s) => s.commitFilter);
  const language = useLanguageStore((s) => s.language);
  const jumpNonce = useGraphJump((s) => s.nonce);
  const t = useT();

  /**
   * The rows the filter box leaves.
   *
   * Filtered here rather than in the store so the full history stays loaded — clearing the box has
   * to be instant, and re-fetching four pages because somebody deleted a character would be a
   * second of blank table for no reason. `computeGraphLayout` already drops an edge whose parent is
   * outside the list it was given, so a filtered graph loses its lines rather than drawing wrong
   * ones.
   */
  const commits = useMemo(
    () => (commitQuery.trim() ? allCommits.filter((c) => matchesCommit(c, commitQuery)) : allCommits),
    [allCommits, commitQuery],
  );
  const filtering = commitQuery.trim().length > 0;

  /** The row the context menu was opened on, and where to draw it. */
  const [menu, setMenu] = useState<{ commit: CommitInfo; x: number; y: number } | null>(null);
  /** A ref chip's menu, and a stash row's. */
  const [refMenu, setRefMenu] = useState<{ ref: CommitRef; x: number; y: number } | null>(null);
  const [stashMenu, setStashMenu] = useState<{ stash: StashInfo; x: number; y: number } | null>(null);
  /** Two commits being compared, older first. */
  const [compare, setCompare] = useState<{ from: CommitInfo; to: CommitInfo } | null>(null);
  /** The commit an interactive rebase starts after. */
  const [rebaseBase, setRebaseBase] = useState<CommitInfo | null>(null);
  const openRefMenu = useCallback<RefMenuOpener>((ref, event) => {
    event.preventDefault();
    event.stopPropagation();
    setRefMenu({ ref, x: event.clientX, y: event.clientY });
  }, []);

  /**
   * Anything staged or modified. Revert and cherry-pick refuse it — the backend does too, and this
   * is only so the menu can grey the entry and say why rather than failing a second after the click.
   */
  const dirty =
    (status?.staged.length ?? 0) > 0 ||
    (status?.unstaged.length ?? 0) > 0 ||
    (status?.conflicted.length ?? 0) > 0;

  /**
   * The four write operations behind the menu.
   *
   * Each one refreshes the history afterwards rather than mutating the list here: amend and revert
   * both change what HEAD is, and half the screen (the branch strip, the unpushed count, the status
   * bar) reads that from the same refresh.
   */
  const runAndRefresh = async (work: () => Promise<unknown>, done: string) => {
    const repoPath = useRepoStore.getState().repoPath;
    if (!repoPath) return;
    try {
      await work();
      await useRepoStore.getState().refreshAll();
      pushSuccessToast(done);
    } catch (e) {
      // A revert or cherry-pick that conflicted did not fail: it is in progress, stopped for the
      // user the way `git revert` stops. Reload so the conflicts banner appears, and go to it —
      // the history is not where that work continues.
      if (stoppedOperation(e)) {
        await useRepoStore
          .getState()
          .refreshAll()
          .catch(() => {});
        useUiStore.getState().setActiveView("changes");
        useToastStore.getState().pushToast(describeGitError(e, t), "info");
        return;
      }
      // An amend through `git commit --amend` that a hook refused: the dialog shows what it said.
      if (reportCommitFailure(e)) return;
      pushErrorToast(describeGitError(e, t));
    }
  };

  const openAmend = () => {
    void (async () => {
      const repoPath = useRepoStore.getState().repoPath;
      if (!repoPath) return;
      // A commit that is already on its upstream is somebody else's history too: amending rewrites
      // it, and the next push will be rejected until it is forced. Said before the rewrite, while
      // "no" still costs nothing. "On the upstream" is the branch tracking one and HEAD not being
      // among the commits it has yet to push.
      const repo = useRepoStore.getState();
      const branch = repo.branches.find((b) => b.is_head);
      const headId = repo.status?.head_oid ?? null;
      const pushed = !!branch?.upstream && !!headId && !repo.unpushedCommits.some((c) => c.id === headId);
      if (
        pushed &&
        !(await confirmAction(
          t("graph.amendPushedConfirm", { upstream: branch?.upstream ?? "" }),
          true,
          t("graph.menuAmend"),
        ))
      ) {
        return;
      }
      // Opens on the existing message rather than on an empty box: an amend is almost always a
      // correction to what is already there, and retyping it from memory is how the rest of it
      // gets lost.
      const current = await api.headCommitMessage(repoPath).catch(() => "");
      const message = await promptAction(t("graph.amendPrompt"), {
        initial: current.trim(),
        confirmLabel: t("graph.menuAmend"),
        validate: (value) => (value.trim() ? null : t("graph.amendEmpty")),
      });
      if (message === null) return;
      await runAndRefresh(() => api.amendCommit(repoPath, message), t("graph.amendDone"));
    })();
  };

  const openCreateBranch = (oid: string) => {
    void (async () => {
      const repoPath = useRepoStore.getState().repoPath;
      if (!repoPath) return;
      const name = await promptAction(t("graph.branchHerePrompt"), {
        placeholder: t("graph.branchHerePlaceholder"),
        confirmLabel: t("graph.menuBranchHere"),
        validate: (value) => (value.trim() ? null : t("graph.branchHereEmpty")),
      });
      if (!name) return;
      await runAndRefresh(
        () => useRepoStore.getState().createBranch(name, oid),
        t("graph.branchHereDone", { name }),
      );
    })();
  };

  const openTagModal = (oid: string) => {
    void (async () => {
      const repoPath = useRepoStore.getState().repoPath;
      if (!repoPath) return;
      const name = await promptAction(t("graph.tagPrompt"), {
        placeholder: t("graph.tagPlaceholder"),
        confirmLabel: t("graph.menuTag"),
        validate: (value) => (value.trim() ? null : t("graph.tagEmpty")),
      });
      if (!name) return;
      // A second box rather than one with a convention in it: an annotated tag and a lightweight
      // one are different objects, and "leave it blank for a plain tag" is the honest way to offer
      // the choice without a checkbox nobody reads.
      const message = await promptAction(t("graph.tagMessagePrompt", { name }), {
        placeholder: t("graph.tagMessagePlaceholder"),
        confirmLabel: t("graph.menuTag"),
      });
      if (message === null) return;
      await runAndRefresh(
        () => api.createTag(repoPath, name, oid, message),
        t("graph.tagDone", { name }),
      );
    })();
  };

  const revertHere = async (commit: CommitInfo) => {
    const repoPath = useRepoStore.getState().repoPath;
    if (!repoPath) return;
    const summary = commit.summary;
    if (!(await confirmAction(t("graph.revertConfirm", { summary }), false, t("graph.menuRevert")))) return;
    await runAndRefresh(() => api.revertCommit(repoPath, commit.id), t("graph.revertDone"));
  };

  const cherryPickHere = async (commit: CommitInfo) => {
    const repoPath = useRepoStore.getState().repoPath;
    if (!repoPath) return;
    const summary = commit.summary;
    if (!(await confirmAction(t("graph.cherryPickConfirm", { summary }), false, t("graph.menuCherryPick"))))
      return;
    await runAndRefresh(
      () => api.cherryPickCommit(repoPath, commit.id, true),
      t("graph.cherryPickDone"),
    );
  };

  const resetHere = async (commit: CommitInfo, mode: "soft" | "mixed" | "hard") => {
    const repoPath = useRepoStore.getState().repoPath;
    if (!repoPath) return;
    const message = t(`graph.resetConfirm.${mode}` as Parameters<typeof t>[0], { id: commit.short_id });
    if (!(await confirmAction(message, mode === "hard", t("graph.menuReset")))) return;
    await runAndRefresh(() => api.resetToCommit(repoPath, commit.id, mode), t("graph.resetDone", { id: commit.short_id }));
  };

  /** The web page of a commit on the repository's remote — `null` when no remote reads as one. */
  const webUrlOf = (commit: CommitInfo) => {
    const remote = preferredRemoteUrl(remotes);
    return remote ? commitWebUrl(remote, commit.id) : null;
  };

  /** The project this repository is, for the chat — only when the graph shows the active one. */
  const chatProject = () => {
    const project = useWorkspaceStore.getState().activeProject();
    return project && project.local_path === useRepoStore.getState().repoPath ? project : null;
  };

  const withPatch = async (commit: CommitInfo, use: (patch: string) => Promise<void>) => {
    const repoPath = useRepoStore.getState().repoPath;
    if (!repoPath) return;
    try {
      await use(await api.formatPatch(repoPath, commit.id));
    } catch (e) {
      pushErrorToast(describeGitError(e, t));
    }
  };
  const savePatch = (commit: CommitInfo) =>
    withPatch(commit, async (patch) => {
      const slug = commit.summary.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
      const path = await saveDialog({
        defaultPath: `${commit.short_id}${slug ? `-${slug}` : ""}.patch`,
        filters: [{ name: "Patch", extensions: ["patch", "diff"] }],
      });
      if (!path) return;
      await api.writeFileBytes(path, new TextEncoder().encode(patch));
      pushSuccessToast(t("graph.patchSaved"));
    });

  /** The verbs of a ref chip. Merge and rebase act on the checked-out branch. */
  const refActions = {
    checkout: (ref: CommitRef) => {
      const repo = useRepoStore.getState();
      if (ref.kind === "branch") void repo.checkoutBranch(ref.name);
      else if (ref.kind === "remote") void repo.checkoutRemoteBranch(ref.name);
      else void repo.checkoutDetached(`refs/tags/${ref.name}`);
    },
    merge: async (ref: CommitRef) => {
      const outcome = await useRepoStore.getState().mergeBranch(ref.name);
      if (outcome?.status === "conflicts") useUiStore.getState().setActiveView("changes");
    },
    rebaseOnto: async (ref: CommitRef) => {
      const repoPath = useRepoStore.getState().repoPath;
      if (!repoPath || !currentBranch) return;
      const ask = t("graph.rebaseOntoConfirm", { name: ref.name, current: currentBranch });
      if (!(await confirmAction(ask, false, t("graph.refRebaseShort")))) return;
      await runAndRefresh(() => api.rebaseOnto(repoPath, ref.name), t("rebase.done"));
    },
    rename: async (name: string) => {
      const repoPath = useRepoStore.getState().repoPath;
      if (!repoPath) return;
      const next = await promptAction(t("graph.renamePrompt", { name }), {
        initial: name,
        confirmLabel: t("graph.refRename"),
        validate: (value) => (value.trim() && value.trim() !== name ? null : t("graph.branchHereEmpty")),
      });
      if (!next) return;
      await runAndRefresh(() => api.renameBranch(repoPath, name, next.trim()), t("graph.renameDone", { name: next.trim() }));
    },
    push: async (ref: CommitRef) => {
      const repo = useRepoStore.getState();
      if (!repo.repoPath) return;
      if (ref.kind === "tag") return void useGitToolsStore.getState().pushTag(ref.name);
      if (ref.name === currentBranch) {
        const branch = repo.branches.find((b) => b.is_head);
        return void repo.push(!branch?.upstream);
      }
      const repoPath = repo.repoPath;
      await runAndRefresh(() => api.gitPushBranch(repoPath, ref.name), t("graph.pushDone", { name: ref.name }));
    },
    remove: (ref: CommitRef) => {
      if (ref.kind === "branch") void useRepoStore.getState().deleteBranch(ref.name, false);
      else if (ref.kind === "remote") void useGitToolsStore.getState().deleteRemoteBranch(ref.name);
      else void useGitToolsStore.getState().deleteTag(ref.name);
    },
  };

  /** Clipboard, with the same toast every other copy in the app uses. */
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushSuccessToast(t("common.copied"));
    } catch (e) {
      pushErrorToast(String(e));
    }
  };

  /**
   * The rows actually drawn: the history, plus the working tree's changes on top of HEAD and the
   * stashes on the commits they were made on (`withPseudoRows`). Left out while anything narrows the
   * list — a filtered history has no "on top of HEAD" to speak of.
   */
  const headId = status?.head_oid ?? null;
  const workingCount = status ? uncommittedFileCount(status) + status.conflicted.length : 0;
  const narrowed = filtering || narrowingCount(commitFilter) > 0;
  const shaped = useMemo(
    () =>
      narrowed
        ? { commits, pseudo: new Map<string, PseudoRow>(), side: new Set<string>() }
        : withPseudoRows(commits, { headId, workingCount, stashes }),
    [commits, narrowed, headId, workingCount, stashes],
  );
  const pseudo = shaped.pseudo;
  // Lane 0 — the accent — is kept for where you are: the working tree's row when it is on top of
  // HEAD, HEAD otherwise. Not for whichever branch moved last.
  const pinnedRow = shaped.pseudo.has(WORKING_ROW_ID) ? WORKING_ROW_ID : headId;
  const layout = useMemo(
    () => computeGraphLayout(shaped.commits, shaped.side, pinnedRow),
    [shaped, pinnedRow],
  );

  /**
   * Which row is open, and how much room its files take under it.
   *
   * **Expansion is selection.** There is deliberately no second piece of state for "which rows are
   * open": the row you have selected is the row whose files are on screen, which is also the row
   * whose diff is in the panel to the right, and clicking it again closes all three at once. One
   * open row is also what keeps the geometry below a subtraction — see `rowTop`.
   *
   * `Math.max(1, …)` because the block always has *something* to say. Zero files is two different
   * answers — the fetch is still out, or the commit really is empty (`--allow-empty`) — and both of
   * them are a line of text, so reserving a row for it means the list doesn't jump by one row's
   * height the moment the diff lands.
   */
  const expandedRow = useMemo(() => {
    if (!selectedCommitId) return null;
    const index = layout.rows.findIndex((r) => r.commit.id === selectedCommitId);
    return index === -1 ? null : index;
  }, [layout.rows, selectedCommitId]);
  const fileCount = expandedRow === null ? 0 : Math.max(1, commitDiff.length);
  const expandedHeight = expandedRow === null ? 0 : fileCount * FILE_ROW_HEIGHT + FILE_LIST_PAD * 2;
  /** Top of the file block: immediately under the commit row that owns it. */
  const blockTop = expandedRow === null ? 0 : (expandedRow + 1) * ROW_HEIGHT;
  /**
   * Where a row sits, once one of them has grown a list underneath it.
   *
   * Everything above the open row is exactly where it was; everything below is pushed down by the
   * whole block. That is the entire cost of variable-height rows here, and it is why only one row
   * may be open at a time: with two, this stops being an if and becomes a prefix sum, and the row
   * lookup below stops being a division and becomes a binary search.
   */
  const rowTop = (row: number) =>
    row * ROW_HEIGHT + (expandedRow !== null && row > expandedRow ? expandedHeight : 0);
  // From HEAD itself, not from whichever branch claims to be head: on a detached HEAD no branch
  // does, and deriving it from the branch list dropped the marker off the graph entirely just
  // when knowing where you are matters most.
  const headCommitId = status?.head_oid ?? null;
  // Null on a detached HEAD, which is the right answer rather than a missing one: no branch is
  // checked out, so no chip should be claiming to be the one you are on.
  const currentBranch = status?.is_detached ? null : (status?.current_branch ?? null);
  const hasRows = commits.length > 0;

  /**
   * The graph heading's own width — measured, because it is a word in the UI font and the user's
   * language, and the graph column's narrowest size is made of it (see `graphWidth`). A fixed 44px
   * guessed as "the heading's width" came out six pixels short of a heading that starts eight in,
   * so on a one-lane history "Grafo" ran on into the seam and all but touched "Mensaje" (user
   * report).
   *
   * Read before the first paint, then again whenever the word changes size — the font arriving
   * after that paint, a change of language. Re-run on `hasRows` because the header only exists once
   * there are rows: the empty and loading states return before it. A hidden view measures zero, and
   * that reading is dropped rather than letting the column fold onto its lanes.
   */
  const graphHeadingRef = useRef<HTMLSpanElement>(null);
  const [graphHeadingWidth, setGraphHeadingWidth] = useState(GRAPH_HEADING_FALLBACK);
  useLayoutEffect(() => {
    const el = graphHeadingRef.current;
    if (!el) return;
    const take = (width: number) => {
      if (width > 0) setGraphHeadingWidth(Math.ceil(width));
    };
    take(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => take(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasRows]);

  /**
   * The lane graph's column — the *first* column now, and the reason for most of this geometry.
   *
   * It used to be the last: the text columns ran left to right and the lanes came after the refs,
   * a message's width away from the summary they belong to — so reading "which line is this commit
   * on" meant carrying a row across the whole table by eye. Put first, lane and message read as one
   * thing, which is how every graph client people already know draws it. It also means the SVG sits
   * at a fixed `left: 0` instead of an offset `calc` that moved whenever a column was dragged.
   *
   * As wide as its lanes or as its heading, whichever needs more, and the heading is held to the
   * lanes' own clearance: the last lane's dot ends ten pixels short of the column's edge (the `+ 6`
   * past its slot), and the heading ends `COLUMN_GAP` short of it. So "Grafo" stands as far from
   * "Mensaje" as a commit's dot stands from its summary, and a graph wider than its heading is sized
   * by its lanes exactly as before. Header and rows both read this one number — the header's cell,
   * the rows' spacer, the SVG and `messageLeft` — so the columns cannot drift apart.
   */
  const graphWidth = Math.max(
    GRAPH_PAD + layout.laneCount * LANE_WIDTH + 6,
    GRAPH_HEADING_INSET + graphHeadingWidth + COLUMN_GAP,
  );
  /** Every row plus whatever the open one added — the scroll height, and the height the lane graph
   *  has to span so an edge crossing the open row stretches over its files instead of stopping at
   *  them. */
  const contentHeight = layout.rows.length * ROW_HEIGHT + expandedHeight;
  // The graph, three fixed text columns to the right of the message (which takes the slack), four
  // `gap-2.5` seams between the five, and the rows' right padding.
  const fixedWidth = graphWidth + colAuthor + colDate + colHash + COLUMN_GAP * 4 + ROW_PAD_RIGHT;

  /**
   * Message takes whatever the lane graph and the other three columns don't.
   *
   * A single-lane repository needs about 30px of graph, and the table used to end at the sum of its
   * fixed columns and leave the rest of the panel as background — four hundred pixels of nothing to
   * the right of one line of dots, while every message was cut off with an ellipsis. The one column
   * with something to do with more room is the message, so it gets the slack.
   *
   * Published as a CSS variable rather than held in state. This table is memoized precisely so that
   * dragging the diff panel beside it doesn't re-render several hundred rows on every pointermove
   * tick, and re-rendering just to announce a width would hand that back; `calc` reads it instead.
   * `data-narrow` rides along for the same reason — it is what lets the tags step aside (see
   * `RefChips`) with a CSS selector rather than a render.
   *
   * Declared up here, above the empty-state returns, because it is a hook: below them it ran on a
   * repository with commits and not on one without, which is a different number of hooks per render
   * and the one thing React cannot survive. Re-run on `hasRows` for the reason the viewport observer
   * below gives: the table mounts behind a skeleton, and on a single-lane history nothing else in the
   * dependency list changes when the rows arrive — the message stayed at its base width, short of the
   * pane, until the first column drag.
   */
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const publish = (available: number) => {
      // Floored, so the content can equal the viewport but never exceed it by a fraction and
      // summon a scrollbar that would change the width again.
      // In a small window the message gives way down to its floor before the table scrolls sideways:
      // a shorter summary beats a commit id that is out of sight.
      const message = Math.max(Math.min(colMessage, MESSAGE_FLOOR), Math.floor(available - fixedWidth));
      el.style.setProperty("--cf-graph-msg", `${message}px`);
      el.toggleAttribute("data-narrow", message < NARROW_MESSAGE);
    };
    publish(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => publish(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [fixedWidth, colMessage, hasRows]);

  /**
   * The window: which slice of the 500 rows is actually built.
   *
   * The table used to render every row the moment Graph was first opened — 500 rows of nine to
   * thirteen elements each, plus a circle and one to three SVG paths per row, all in one synchronous
   * pass, and then held for the rest of the session because `App` never unmounts a visited view.
   * A fixed row height means the slice around the scroll position is a subtraction, so this is the
   * same ~15 lines the result grid uses (`db/ResultGrid`) rather than a virtualization library.
   *
   * Deliberately *not* `content-visibility` here: that would skip the overscan rows too, which are
   * the entire point of the overscan.
   */
  const [scrollTop, setScrollTop] = useState(0);
  const onScrollTop = useFrameThrottle(setScrollTop);
  const [viewportHeight, setViewportHeight] = useState(600);
  // Re-runs on `hasRows` and not on `[]`: the empty and loading states return before the scroll
  // container exists, so on the first pass there is no element for the ref to have caught and an
  // observer created then would be observing nothing for the rest of the session — the window
  // would be stuck at the fallback height on a tall monitor and leave the bottom of the list blank.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    observer.observe(el);
    setViewportHeight(el.clientHeight);
    return () => observer.disconnect();
  }, [hasRows]);

  // Clamped the way the browser clamps its own `scrollTop`, because a shorter list can arrive
  // (switching to a repository with forty commits while parked at row 400) before the scroll event
  // that would correct the state. Without this the slice comes out empty and the graph reads as
  // broken for a frame.
  const maxScrollTop = Math.max(0, contentHeight - viewportHeight);
  const clampedScrollTop = Math.min(scrollTop, maxScrollTop);
  /**
   * The inverse of `rowTop`: which row is under a given offset.
   *
   * Three cases rather than one division, and the middle one is the interesting one — every offset
   * *inside* the open row's file block answers with the open row itself. That is what keeps the
   * commit whose files you are reading mounted while you scroll through them: a block taller than
   * the viewport would otherwise put its own header outside the window and unmount the row the
   * files hang from.
   */
  const rowAtOffset = (y: number) => {
    if (expandedRow === null || y < blockTop) return Math.floor(y / ROW_HEIGHT);
    if (y < blockTop + expandedHeight) return expandedRow;
    return Math.floor((y - expandedHeight) / ROW_HEIGHT);
  };
  const firstRow = Math.max(0, rowAtOffset(clampedScrollTop) - OVERSCAN);
  const lastRow = Math.min(
    layout.rows.length,
    rowAtOffset(clampedScrollTop + viewportHeight) + 1 + OVERSCAN,
  );
  const visibleRows = useMemo(
    () => layout.rows.slice(firstRow, lastRow),
    [layout.rows, firstRow, lastRow],
  );
  /**
   * Edges are windowed by *span*, not by endpoint — and that is the whole correctness question.
   *
   * A merge's curve can run from row 4 to row 380. Filtering on "does an endpoint fall inside the
   * window" would drop it while you are looking at row 200 and the line would simply stop in mid
   * air; keeping every edge whose row range *overlaps* the window keeps exactly the ones with any
   * ink on screen. The SVG itself stays full height, so every path keeps its absolute coordinates
   * and nothing has to be re-based against the window's first row.
   */
  const visibleEdges = useMemo(
    () =>
      layout.edges.filter(
        (edge) =>
          Math.max(edge.fromRow, edge.toRow) >= firstRow && Math.min(edge.fromRow, edge.toRow) < lastRow,
      ),
    [layout.edges, firstRow, lastRow],
  );

  /** Keeps row `index` on screen, under the sticky header — for selection moved by keyboard. */
  const revealRow = (index: number, middle = false) => {
    const el = scrollRef.current;
    if (!el) return;
    const top = index * ROW_HEIGHT;
    const header = ROW_HEIGHT;
    if (middle) el.scrollTop = Math.max(0, top - el.clientHeight / 3);
    else if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT + header > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT + header - el.clientHeight;
  };

  // «Ir a HEAD» from the toolbar: select it and bring it to the upper third.
  const jumpHandled = useRef(jumpNonce);
  useEffect(() => {
    if (jumpNonce === jumpHandled.current) return;
    jumpHandled.current = jumpNonce;
    const id = useGraphJump.getState().id;
    const index = layout.rows.findIndex((r) => r.commit.id === id);
    if (index === -1) {
      useToastStore.getState().pushToast(t("graph.headNotListed"), "info");
      return;
    }
    if (id !== selectedCommitId) void selectCommit(id);
    requestAnimationFrame(() => revealRow(index, true));
  }, [jumpNonce]);

  /**
   * ↑/↓ walk the commits (the working-tree row is not one), Enter opens the selected commit's first
   * file, Escape closes it. On the scroll container, so it works from wherever focus is in the table.
   */
  const onTableKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = layout.rows;
    const at = selectedCommitId ? rows.findIndex((r) => r.commit.id === selectedCommitId) : -1;
    const step = (from: number, by: number) => {
      for (let i = from + by; i >= 0 && i < rows.length; i += by) {
        if (rows[i].commit.id !== WORKING_ROW_ID) return i;
      }
      return -1;
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = at === -1 ? step(-1, 1) : step(at, event.key === "ArrowDown" ? 1 : -1);
      if (next === -1) return;
      void selectCommit(rows[next].commit.id);
      revealRow(next);
      // The row that had focus may scroll out of the window and unmount; the table keeps it.
      scrollRef.current?.focus({ preventScroll: true });
    } else if (event.key === "Enter" && at !== -1) {
      event.preventDefault();
      const first = commitDiff[0];
      if (first) void selectCommitFile(first.new_path ?? first.old_path ?? null);
    } else if (event.key === "Escape" && selectedCommitId) {
      event.preventDefault();
      event.stopPropagation();
      void selectCommit(null);
    }
  };

  /** The commit open in the table, when it is one — not the working tree's row, not a stash. */
  const openCommit = (): CommitInfo | null => {
    if (!selectedCommitId || pseudo.has(selectedCommitId)) return null;
    return layout.rows.find((r) => r.commit.id === selectedCommitId)?.commit ?? null;
  };
  /** Why a verb cannot run on this commit, said the way its menu entry says it. */
  const refuse = (label: string) => useToastStore.getState().pushToast(label, "info");

  /**
   * The table's keys. H with the table focused; the commit menu's verbs (no key by default, in the
   * palette and assignable) on the open commit, with the menu's own guards — a verb its entry would
   * grey out says why instead of running.
   */
  useShortcutHandlers(
    {
      "git.goToHead": () => {
        if (!headCommitId) return false;
        useGraphJump.getState().jumpTo(headCommitId);
      },
      "git.cherryPick": () => {
        const commit = openCommit();
        if (!commit || commit.id === headCommitId) return false;
        if (commit.parent_ids.length > 1) return refuse(t("graph.menuCherryPickMerge"));
        if (dirty) return refuse(t("graph.menuCherryPickDirty"));
        void cherryPickHere(commit);
      },
      "git.revert": () => {
        const commit = openCommit();
        if (!commit) return false;
        if (commit.parent_ids.length > 1) return refuse(t("graph.menuRevertMerge"));
        if (dirty) return refuse(t("graph.menuRevertDirty"));
        void revertHere(commit);
      },
      "git.tag": () => {
        const commit = openCommit();
        if (!commit) return false;
        openTagModal(commit.id);
      },
      "git.rebase": () => {
        const commit = openCommit();
        if (!commit || commit.id === headCommitId) return false;
        if (dirty) return refuse(t("graph.menuRebaseDirty"));
        setRebaseBase(commit);
      },
      "git.merge": () => {
        const commit = openCommit();
        if (!commit || !currentBranch) return false;
        // The commit's own branch, local before remote; never the one checked out, which is where
        // the merge lands.
        const ref =
          commit.refs.find((r) => r.kind === "branch" && r.name !== currentBranch) ??
          commit.refs.find((r) => r.kind === "remote");
        if (!ref) return false;
        void (async () => {
          const question = t("graph.refMerge", { name: ref.name, current: currentBranch });
          if (await confirmAction(question, false, "Merge")) await refActions.merge(ref);
        })();
      },
    },
    { root: scrollRef },
  );

  if (commits.length === 0 && commitsLoading) {
    return <SkeletonRows count={12} className="cf-fade-in" />;
  }

  if (commits.length === 0) {
    // Two different empty states, because they mean opposite things: an empty repository is a fact
    // about the repository, and an empty filter result is a fact about what you typed.
    return filtering ? (
      <EmptyState
        icon={Search}
        title={t("graph.noMatches", { query: commitQuery.trim() })}
        subtitle={t("graph.noMatchesHint")}
      />
    ) : narrowed ? (
      <EmptyState icon={Search} title={t("graph.noFilterMatches")} subtitle={t("graph.noFilterMatchesHint")} />
    ) : (
      <EmptyState icon={History} title={t("graph.noCommits")} subtitle={t("graph.noCommitsHint")} />
    );
  }

  // Left-to-right order: the lane graph, Message (with the refs as chips at its end), then Author,
  // Date and Commit. The graph leads so that a commit's line and its summary read together; the
  // three columns after the message are the ones you look up rather than read, and each has a known
  // pixel width, so the message's share stays a subtraction instead of a flex measurement.
  const trailingColumns = [
    { key: "graphColAuthor" as const, width: colAuthor, label: t("graph.colAuthor") },
    { key: "graphColDate" as const, width: colDate, label: t("graph.colDate") },
    { key: "graphColHash" as const, width: colHash, label: t("graph.colCommit") },
  ];

  // Coordinates local to the graph SVG, which is the table's first column and sits at `left: 0`.
  // `rowY` goes through `rowTop`, so an open row's files push the lanes below it down with the rows
  // they belong to and the line into the parent simply grows longer across the gap — rather than
  // the dots drifting off their rows the moment anything expands.
  const laneX = (lane: number) => GRAPH_PAD + lane * LANE_WIDTH + LANE_WIDTH / 2;
  const rowY = (row: number) => rowTop(row) + ROW_HEIGHT / 2;

  /**
   * The file block's own window, on the same principle as the rows'.
   *
   * A commit that touches four hundred files is a block nine thousand pixels tall, and expanding
   * one used to be a fair description of "build four hundred rows nobody asked to see". The block
   * keeps its full reserved height either way — only what is near the viewport is built. When the
   * block is nowhere near, `lastFile` lands at or below `firstFile` and the slice is empty.
   */
  const fileListTop = blockTop + FILE_LIST_PAD;
  const firstFile = Math.max(0, Math.floor((clampedScrollTop - fileListTop) / FILE_ROW_HEIGHT) - OVERSCAN);
  const lastFile = Math.min(
    commitDiff.length,
    Math.ceil((clampedScrollTop + viewportHeight - fileListTop) / FILE_ROW_HEIGHT) + OVERSCAN,
  );

  /** The fallback keeps the first paint honest, before the observer has run once. */
  const messageWidth = `var(--cf-graph-msg, ${colMessage}px)`;
  const tableWidth = `calc(${fixedWidth}px + ${messageWidth})`;
  /** Where the message column starts — and so where an expanded commit's files hang from. */
  const messageLeft = graphWidth + COLUMN_GAP;

  return (
    <div
      ref={scrollRef}
      // `group/graph` is what the ref chips' `group-data-[narrow]/graph:` classes key on; the
      // attribute itself is set by the width observer above.
      className="group/graph flex-1 overflow-auto outline-none"
      tabIndex={-1}
      // Its own scope, so the bare H (go to HEAD) is live only with the table focused.
      data-shortcut-scope="git.graph.table"
      onKeyDown={onTableKey}
      // One state write per painted frame rather than one per scroll event. `scrollTop` drives the
      // row windowing below, so an unthrottled fling asked React for two or three renders per frame
      // and threw all but the last away before anything reached the screen.
      onScroll={(e) => onScrollTop(e.currentTarget.scrollTop)}
    >
      <div
        className="sticky top-0 z-10 flex h-[30px] min-w-full items-center gap-2.5 border-b border-[var(--cf-border)] bg-[var(--cf-surface)] pr-3"
        style={{ width: tableWidth, willChange: "transform", contain: "paint" }}
      >
        {/* Starts over lane 0's dot, and is never truncated or squeezed (`shrink-0`): the column is
            sized to hold this word, from this span's own measured width — see `graphHeadingWidth`.
            A flex cell like the others, so it centres on its own line box and shares their
            baseline. */}
        <div style={{ width: graphWidth, paddingLeft: GRAPH_HEADING_INSET }} className="flex shrink-0 items-center">
          <span ref={graphHeadingRef} className={`${COLUMN_HEADING} shrink-0 whitespace-nowrap`}>
            {t("graph.colGraph")}
          </span>
        </div>
        {/* No handle on the column that fills: dragging it would change a base width that the slack
            immediately gives back, so the grip would move and nothing else would. Its width is set by
            the other three — widen Author and Message narrows to match. */}
        <div style={{ width: messageWidth }} className="flex min-w-0 shrink-0 items-center">
          <span className={`${COLUMN_HEADING} truncate`}>{t("graph.colMessage")}</span>
        </div>
        {trailingColumns.map((col) => (
          <div key={col.key} style={{ width: col.width }} className="flex min-w-0 shrink-0 items-center">
            {/* On the column's *left* edge, and inverted: these three are anchored to the right of
                the table, so the seam you pull is the one between a column and the message — drag
                it left and the column grows while the message gives the room back.

                `quiet`: these divide columns of a table, not panes of a layout. The default seam
                and grip are sized for the side of a panel, and in a header this short they came out
                as full-height bars heavier than the labels they sat between. */}
            <ResizeHandle
              quiet
              invert
              axis="x"
              value={col.width}
              min={COL_MIN}
              max={COL_MAX}
              onChange={(w) => setSize(col.key, w)}
              onCommit={(w) => commitSize(col.key, w)}
            />
            <span className={`${COLUMN_HEADING} truncate`}>{col.label}</span>
          </div>
        ))}
      </div>

      {/* The graph rises as one block rather than row by row: the lanes and the dots are a single
          SVG layer positioned against the rows, so a staggered row would slide out from under its
          own commit dot on the way in. */}
      <div
        className="cf-rise relative min-w-full"
        style={{ width: tableWidth, minHeight: contentHeight }}
      >
        {/* Above the rows, which is not where it was.
            Both layers are absolutely positioned at `z-index: auto`, so they painted in DOM order —
            and the rows are written after this, so every row background landed on top of the graph.
            Hovering got away with it because that wash is 3% black; selection did not, because
            `--cf-accent-soft` is an opaque colour, and it erased the lane and the dot of the one
            commit the user had just pointed at. The line stopping exactly where you are looking is
            the worst place for it to stop.
            `z-[1]` rather than a larger number: it only has to clear the rows beside it, and the
            column header above is `z-10` and has to keep winning when the list scrolls under it.
            Safe to raise precisely because it is `pointer-events-none` and transparent between its
            strokes — the row underneath is still the click target across its whole width, including
            the part of it this covers. */}
        <svg
          width={graphWidth}
          height={contentHeight}
          style={{ left: 0, top: 0 }}
          className="pointer-events-none absolute z-[1]"
        >
          {visibleEdges.map((edge) => {
            const x1 = laneX(edge.fromLane);
            const y1 = rowY(edge.fromRow);
            const x2 = laneX(edge.toLane);
            const y2 = rowY(edge.toRow);
            const color = laneColor(edge.fromLane);
            // Keyed by the four coordinates that *are* the edge rather than by its index in the
            // slice: the slice's indices shift under the window as you scroll, which would make
            // React rewrite every path on every scroll tick instead of the handful that changed.
            const key = `${edge.fromRow}:${edge.fromLane}>${edge.toRow}:${edge.toLane}`;
            if (x1 === x2) {
              return <line key={key} x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={2} />;
            }
            const midY = (y1 + y2) / 2;
            return (
              <path
                key={key}
                d={`M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`}
                stroke={color}
                strokeWidth={2}
                strokeLinecap="round"
                fill="none"
              />
            );
          })}
          {visibleRows.map((r) =>
            // The working tree: a dashed ring, work that is not a commit yet.
            pseudo.get(r.commit.id)?.kind === "working" ? (
              <circle
                key={r.commit.id}
                cx={laneX(r.lane)}
                cy={rowY(r.row)}
                r={HEAD_RADIUS}
                fill="var(--cf-surface-solid, var(--cf-surface))"
                stroke={laneColor(r.lane)}
                strokeWidth={1.5}
                strokeDasharray="2 2"
              />
            ) : pseudo.get(r.commit.id)?.kind === "stash" ? (
              // A stash: a square, set aside rather than on the line.
              <rect
                key={r.commit.id}
                x={laneX(r.lane) - DOT_RADIUS}
                y={rowY(r.row) - DOT_RADIUS}
                width={DOT_RADIUS * 2}
                height={DOT_RADIUS * 2}
                rx={1.5}
                fill="var(--cf-surface-solid, var(--cf-surface))"
                stroke="var(--cf-text-faint)"
                strokeWidth={1.5}
              />
            ) : // HEAD as a target — a halo, a ring and a dot in it — so it reads as "you are here"
            // rather than as one more commit. A bare ring was too close to the dashed working-tree
            // ring and, hollow, looked like a commit missing its dot (user's report, 2026-12-10).
            r.commit.id === headCommitId ? (
              <g key={r.commit.id}>
                <circle
                  cx={laneX(r.lane)}
                  cy={rowY(r.row)}
                  r={HEAD_RADIUS + 3}
                  fill={`color-mix(in oklab, ${laneColor(r.lane)} 22%, transparent)`}
                />
                <circle
                  cx={laneX(r.lane)}
                  cy={rowY(r.row)}
                  r={HEAD_RADIUS}
                  fill="var(--cf-surface-solid, var(--cf-surface))"
                  stroke={laneColor(r.lane)}
                  strokeWidth={2}
                />
                <circle cx={laneX(r.lane)} cy={rowY(r.row)} r={2.25} fill={laneColor(r.lane)} />
              </g>
            ) : (
              <circle key={r.commit.id} cx={laneX(r.lane)} cy={rowY(r.row)} r={DOT_RADIUS} fill={laneColor(r.lane)} />
            ),
          )}
          {/* The commit a bisect is testing wears a ring of its own, outside the dot, so it can be
              found in a long history at a glance. */}
          {visibleRows
            .filter((r) => marks.get(r.commit.id) === "candidate" || marks.get(r.commit.id) === "first_bad")
            .map((r) => (
              <circle
                key={`bisect:${r.commit.id}`}
                cx={laneX(r.lane)}
                cy={rowY(r.row)}
                r={HEAD_RADIUS + 3}
                fill="none"
                stroke={BISECT_HUE[marks.get(r.commit.id) as BisectMark]}
                strokeWidth={2}
              />
            ))}
        </svg>

        <div>
          {visibleRows.map((r) => {
            const isSelected = r.commit.id === selectedCommitId;
            const isHead = r.commit.id === headCommitId;
            const kind = pseudo.get(r.commit.id);
            const rowStyle = { position: "absolute" as const, left: 0, right: 0, top: rowTop(r.row), height: ROW_HEIGHT };
            // The working tree: one line saying how much is waiting, and a way to it.
            if (kind?.kind === "working") {
              return (
                <div key={r.commit.id} style={rowStyle} className="group transition-colors duration-100 hover:bg-[var(--cf-hover)]">
                  <button
                    type="button"
                    onClick={() => useUiStore.getState().setActiveView("changes")}
                    title={t("graph.workingOpen")}
                    className="flex h-full w-full items-center gap-2.5 pr-3 text-left text-[13px]"
                  >
                    <span style={{ width: graphWidth }} className="shrink-0" aria-hidden />
                    <span style={{ width: messageWidth }} className="flex min-w-0 shrink-0 items-center gap-2">
                      <span className="min-w-0 truncate italic text-[var(--cf-text-muted)]">{t("graph.workingRow")}</span>
                      <span className="shrink-0 rounded-full border border-[var(--cf-border)] px-1.5 text-[11px] tabular-nums text-[var(--cf-text-muted)]">
                        {t("graph.workingCount", { count: kind.count })}
                      </span>
                    </span>
                  </button>
                </div>
              );
            }
            const stash = kind?.kind === "stash" ? kind.stash : null;
            return (
              <div
                key={r.commit.id}
                // Absolutely placed at its own row offset rather than stacked in flow, because the
                // rows either side of the window are not built at all — the parent already reserves
                // the full `contentHeight`, so the scrollbar is the same length it has always been
                // and the row lands on its own dot in the SVG layer above.
                style={rowStyle}
                onContextMenu={(event) => {
                  event.preventDefault();
                  if (stash) {
                    setStashMenu({ stash, x: event.clientX, y: event.clientY });
                    return;
                  }
                  ensureFlowContextEntries();
                  setMenu({ commit: r.commit, x: event.clientX, y: event.clientY });
                }}
                // The open commit wears the selection every list in the app wears — the accent wash,
                // full bleed. It used to carry an accent ring as well, because the wash was a fixed
                // navy on the dark theme that could sit a few percent of lightness from the hover
                // tint; `--cf-accent-soft` follows the accent on both themes now, and a coloured
                // wash next to the neutral hover tint needs no second channel to be told apart.
                className={`group transition-colors duration-100 ${
                  isSelected ? "bg-[var(--cf-accent-soft)]" : "hover:bg-[var(--cf-hover)]"
                }`}
              >
                {/* The hit area is the row, not the text: the highlight says "this whole strip is
                    one commit", so the whole strip is the target — a few pixels below a line, or
                    past the last column, still lands on it. The graph's column is part of it too,
                    under the lanes (`pointer-events-none`), so clicking a dot opens its commit.
                    ⌘/Ctrl+click on another commit while one is open compares the two. */}
                <button
                  onClick={(event) => {
                    const open = selectedCommitId ? layout.rows.find((row) => row.commit.id === selectedCommitId) : null;
                    if (isModClick(event) && open && !isSelected && !stash && !pseudo.has(open.commit.id)) {
                      // Older first: the row further down the table.
                      setCompare(open.row > r.row ? { from: open.commit, to: r.commit } : { from: r.commit, to: open.commit });
                      return;
                    }
                    void selectCommit(isSelected ? null : r.commit.id);
                  }}
                  // The row *is* the disclosure control, so it is the thing that has to announce
                  // itself as one — not a second button with its own tab stop and its own small hit
                  // area beside a target that already does the same job across the whole row.
                  aria-expanded={isSelected}
                  className="flex h-full w-full items-center gap-2.5 pr-3 text-left text-[13px]"
                >
                  <span style={{ width: graphWidth }} className="shrink-0" aria-hidden />
                  <span style={{ width: messageWidth }} className="flex min-w-0 shrink-0 items-center gap-2">
                    {stash && (
                      <span className="inline-flex h-[19px] shrink-0 items-center gap-1 rounded-[4px] border border-[var(--cf-border)] px-1.5 font-mono text-[11px] text-[var(--cf-text-muted)]">
                        <Archive size={11} />
                        {`stash@{${stash.index}}`}
                      </span>
                    )}
                    <span className={`min-w-0 flex-1 truncate ${stash ? "text-[var(--cf-text-muted)]" : "text-[var(--cf-text)]"}`}>
                      {r.commit.summary}
                    </span>
                    {marks.has(r.commit.id) && <BisectChip mark={marks.get(r.commit.id) as BisectMark} t={t} />}
                    <RefChips refs={r.commit.refs} currentBranch={currentBranch} onMenu={openRefMenu} />
                  </span>
                  <span
                    style={{ width: colAuthor }}
                    className="flex min-w-0 shrink-0 items-center gap-1.5 text-[12px] text-[var(--cf-text-muted)]"
                    title={r.commit.author_email ? `${r.commit.author_name} <${r.commit.author_email}>` : undefined}
                  >
                    {!stash && <AuthorMark name={r.commit.author_name} email={r.commit.author_email} />}
                    <span className="min-w-0 truncate">{r.commit.author_name}</span>
                  </span>
                  <span
                    style={{ width: colDate }}
                    className="shrink-0 truncate text-[12px] tabular-nums text-[var(--cf-text-faint)]"
                    title={r.commit.timestamp ? formatFullDateTime(r.commit.timestamp) : undefined}
                  >
                    {r.commit.timestamp ? ago(r.commit.timestamp, language) : ""}
                  </span>
                  <span style={{ width: colHash }} className="shrink-0 truncate font-mono text-[12px] text-[var(--cf-text-faint)]">
                    {r.commit.short_id}
                  </span>
                </button>
                {/* Over the end of the row rather than beside it: the columns fill the table exactly,
                    so there is no spare width for it to take, and a control that appeared on hover
                    and *pushed* the hash would move the thing you were reading. The hash is left
                    aligned in its column, so the tail this sits over is empty. Revealed on hover and
                    on keyboard focus alike, which `hidden` could not do. */}
                {isHead && r.commit.parent_ids.length > 0 && (
                  <Tooltip label={t("graph.undoCommit")}>
                    <button
                      type="button"
                      aria-label={t("graph.undoCommit")}
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (await confirmAction(t("graph.undoConfirm"))) {
                          void undoCommit(r.commit.id);
                        }
                      }}
                      className="absolute right-1.5 top-1/2 inline-flex h-[22px] w-[22px] -translate-y-1/2 items-center justify-center rounded-md bg-[var(--cf-surface-raised)] text-[var(--cf-text-muted)] opacity-0 shadow-[0_0_0_1px_var(--cf-border)] transition-opacity duration-100 hover:text-[var(--cf-danger)] focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <RotateCcw size={13} />
                    </button>
                  </Tooltip>
                )}
              </div>
            );
          })}
        </div>

        {/* The open commit's files, in the gap `rowTop` opened for them.
            A sibling of the rows rather than a child of the one it belongs to, because that row is
            a fixed 30px box positioned by the same arithmetic as every other row, and nesting a
            variable-height list inside it would make its height a measurement instead. */}
        {expandedRow !== null && (
          <div style={{ position: "absolute", left: 0, right: 0, top: blockTop, height: expandedHeight }}>
            {commitDiffLoading ? (
              <div
                style={{
                  height: FILE_ROW_HEIGHT,
                  marginTop: FILE_LIST_PAD,
                  marginLeft: messageLeft,
                  paddingLeft: FILE_INDENT,
                }}
                className="flex items-center"
              >
                <Skeleton className="h-3 w-48 rounded" />
              </div>
            ) : commitDiff.length === 0 ? (
              // Reachable, and not a fallback for a slow fetch — `commitDiffLoading` above owns that
              // case. This is `git commit --allow-empty`, and a merge that resolved to no change.
              <div
                style={{
                  height: FILE_ROW_HEIGHT,
                  marginTop: FILE_LIST_PAD,
                  marginLeft: messageLeft,
                  paddingLeft: FILE_INDENT,
                }}
                className="flex items-center text-[12px] text-[var(--cf-text-muted)]"
              >
                {t("graph.noFilesChanged")}
              </div>
            ) : (
              commitDiff.slice(firstFile, lastFile).map((file, i) => (
                <CommitFileRow
                  // Keyed by the path, not by the index in the slice: the slice's indices shift
                  // under the window as you scroll, on the same reasoning as the edges' keys above.
                  key={`${file.old_path ?? ""}>${file.new_path ?? ""}`}
                  file={file}
                  top={FILE_LIST_PAD + (firstFile + i) * FILE_ROW_HEIGHT}
                  left={messageLeft}
                  width={`calc(${tableWidth} - ${messageLeft + ROW_PAD_RIGHT}px)`}
                  selected={(file.new_path ?? file.old_path) === selectedCommitPath}
                  // Clicking the open file again closes the panel, the same toggle the commit row
                  // itself has — otherwise the only way out of a diff is the panel's × button,
                  // which is nowhere near the thing you clicked to get there.
                  onSelect={(path) =>
                    void selectCommitFile(path === selectedCommitPath ? null : path)
                  }
                  t={t}
                />
              ))
            )}
          </div>
        )}

        {/* The end of the history, or the way to more of it.
            Inside the scrolling content and after the absolutely-positioned rows, so it sits below
            the last one at `contentHeight` — a button that floated over row four hundred would be
            unreachable without scrolling past everything. Hidden while filtering: "load more" next
            to a filtered list implies the next page is more matches, and it is not. */}
        {!filtering && commitsHasMore && (
          <div
            style={{ position: "absolute", left: 0, right: 0, top: contentHeight }}
            className="flex justify-center py-3"
          >
            <button
              type="button"
              onClick={() => void loadMoreCommits()}
              disabled={commitsLoadingMore}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {commitsLoadingMore ? <Loader2 size={13} className="animate-spin" /> : <ChevronsDown size={13} />}
              {commitsLoadingMore ? t("graph.loadingMore") : t("graph.loadMore")}
            </button>
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            ...commitMenuItems({
            commit: menu.commit,
            headCommitId,
            dirty,
            t,
            onCopyHash: (commit) => void copyText(commit.id),
            onOpenAllChanges: (commit) => {
              const repoPath = useRepoStore.getState().repoPath;
              if (repoPath) useMultiDiffStore.getState().open({ kind: "commit", repoPath, oid: commit.id, summary: commit.summary });
            },
            onCopyMessage: (commit) => void copyText(commit.summary),
            onBranchHere: (commit) => openCreateBranch(commit.id),
            onTag: (commit) => openTagModal(commit.id),
            onAmend: openAmend,
            onRevert: (commit) => void revertHere(commit),
            onCherryPick: (commit) => void cherryPickHere(commit),
            onReset: (commit, mode) => void resetHere(commit, mode),
            onCheckout: (commit) => void useRepoStore.getState().checkoutDetached(commit.id),
            onOpenOnRemote: webUrlOf(menu.commit)
              ? (commit) => {
                  const url = webUrlOf(commit);
                  if (url) void api.openExternalUrl(url).catch((e: unknown) => pushErrorToast(String(e)));
                }
              : undefined,
            onCopyLink: webUrlOf(menu.commit) ? (commit) => void copyText(webUrlOf(commit) ?? "") : undefined,
            onExplain: chatProject()
              ? (commit) => {
                  const project = chatProject();
                  if (project) askInRepoChat(project.id, t("graph.explainPrompt", { mention: `@commit:${commit.id}` }), { send: true });
                }
              : undefined,
            onSavePatch: (commit) => void savePatch(commit),
            onCopyPatch: (commit) => void withPatch(commit, (patch) => copyText(patch)),
            onRebaseFrom: (commit) => setRebaseBase(commit),
            compareWith:
              selectedCommitId && !pseudo.has(selectedCommitId)
                ? (layout.rows.find((row) => row.commit.id === selectedCommitId)?.commit ?? null)
                : null,
            onCompare: (a, b) => {
              const rowOf = (c: CommitInfo) => layout.rows.find((row) => row.commit.id === c.id)?.row ?? 0;
              setCompare(rowOf(a) > rowOf(b) ? { from: a, to: b } : { from: b, to: a });
            },
            bisectActive: bisect?.active ?? false,
            onBisect: (commit, verdict) => {
              if (bisect?.active) void bisectMark(verdict, commit.id);
              else if (verdict !== "skip") void bisectStart(verdict, commit.id);
            },
            }),
            // What active flows offer on a commit («Menú contextual» triggers).
            ...flowMenuItems("commit", null, () => ({
              sha: menu.commit.id,
              shortSha: menu.commit.short_id,
              summary: menu.commit.summary,
              author: menu.commit.author_name,
              authorEmail: menu.commit.author_email,
              date: new Date(menu.commit.timestamp * 1000).toISOString(),
              repoPath: useRepoStore.getState().repoPath,
            })),
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {refMenu && (
        <ContextMenu
          x={refMenu.x}
          y={refMenu.y}
          items={refMenuItems({
            commitRef: refMenu.ref,
            currentBranch,
            t,
            onCopyName: (name) => void copyText(name),
            onCheckout: refActions.checkout,
            onMerge: (ref) => void refActions.merge(ref),
            onRebaseOnto: (ref) => void refActions.rebaseOnto(ref),
            onRename: (name) => void refActions.rename(name),
            onPush: (ref) => void refActions.push(ref),
            onDelete: refActions.remove,
          })}
          onClose={() => setRefMenu(null)}
        />
      )}
      {stashMenu && (
        <ContextMenu
          x={stashMenu.x}
          y={stashMenu.y}
          items={[
            { label: t("graph.stashApply"), icon: Play, onClick: () => void useRepoStore.getState().stashApply(stashMenu.stash.index) },
            { label: t("graph.stashPop"), icon: Archive, onClick: () => void useRepoStore.getState().stashPop(stashMenu.stash.index) },
            {
              label: t("graph.stashRename"),
              icon: Pencil,
              onClick: () =>
                void (async () => {
                  const next = await promptAction(t("graph.stashRename"), { initial: stashMenu.stash.message });
                  if (next?.trim()) void useRepoStore.getState().renameStash(stashMenu.stash.index, next.trim());
                })(),
            },
            {
              label: t("graph.stashDrop"),
              icon: Trash2,
              danger: true,
              separated: true,
              onClick: () => void useRepoStore.getState().stashDrop(stashMenu.stash.index),
            },
          ]}
          onClose={() => setStashMenu(null)}
        />
      )}
      {compare && useRepoStore.getState().repoPath && (
        <CommitCompareModal
          repoPath={useRepoStore.getState().repoPath as string}
          from={compare.from}
          to={compare.to}
          onClose={() => setCompare(null)}
        />
      )}
      {rebaseBase && <InteractiveRebaseModal base={rebaseBase} onClose={() => setRebaseBase(null)} />}
    </div>
  );
});

/**
 * The whole screen: the commit table, and the diff of **one** file beside it.
 *
 * The panel used to open on the commit and show every file it touched, stacked. That is the view
 * for "read this commit end to end" and the wrong one for every other question — a release commit
 * put four hundred sticky headers in a 440px column and the file you wanted was somewhere in it.
 * Now the commit expands into its file list in the table, and the panel opens on the file you
 * click. One file, full context, nothing to scroll past.
 */
/**
 * The filter box above the history.
 *
 * Its own component so it can own the input's focus and still not re-render `CommitTable` on every
 * keystroke — the table is memoised and reads the query from the store, so typing costs one render
 * of this bar and one of the table, rather than one of everything between them.
 *
 * A filter rather than a jump-to-match: "which commits mention login" is the question people
 * actually have, and highlighting one match at a time in a list of four thousand answers a
 * different one.
 */
function GraphToolbar() {
  const t = useT();
  const undoPlan = useGitToolsStore((s) => s.undoPlan);
  const undoLast = useGitToolsStore((s) => s.undoLast);
  const pending = useGitToolsStore((s) => s.pending);
  const [reflogOpen, setReflogOpen] = useState(false);
  const headId = useRepoStore((s) => s.status?.head_oid ?? null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  // ⌘Z: the undo button beside it, which explains the operation and asks before it runs. Never in a
  // text field — the filter box's ⌘Z is the box's own undo.
  useShortcutHandlers(
    {
      "git.undoLast": (event) => {
        if (isTypingTarget(event.target)) return false;
        if (pending !== null) return;
        void undoLast();
      },
    },
    { root: toolbarRef },
  );
  const query = useRepoStore((s) => s.commitQuery);
  const setQuery = useRepoStore((s) => s.setCommitQuery);
  const total = useRepoStore((s) => s.commits.length);
  const shown = useRepoStore((s) =>
    s.commitQuery.trim() ? s.commits.filter((c) => matchesCommit(c, s.commitQuery)).length : s.commits.length,
  );

  return (
    <div ref={toolbarRef} className={toolbarClass}>
      {/* Capped rather than full width: a filter box that runs the width of a wide pane is a long
          way to travel back from with the eye, and nothing typed into it is that long. */}
      <div className="relative w-full min-w-0 max-w-[460px]">
        <Search
          size={13}
          className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--cf-text-faint)]"
        />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Escape clears rather than blurs: the box is one field on a screen with no other
            // keyboard mode, so the only thing Escape can usefully mean here is "never mind".
            if (e.key === "Escape" && query) {
              e.stopPropagation();
              setQuery("");
            }
          }}
          placeholder={t("graph.searchPlaceholder")}
          aria-label={t("graph.searchPlaceholder")}
          className={fieldClass({ size: "sm", className: "w-full pl-8 pr-7" })}
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery("")}
            aria-label={t("common.clear")}
            title={t("common.clear")}
            className="absolute right-0.5 top-1/2 flex h-[22px] w-[22px] -translate-y-1/2 items-center justify-center rounded-[5px] text-[var(--cf-text-muted)] transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {/* Only while filtering, and it says both numbers: "12" alone leaves you wondering whether
          that is all the history or all the matches. */}
      {query.trim() && (
        <span className="shrink-0 text-[12px] tabular-nums text-[var(--cf-text-faint)]">
          {t("graph.searchCount", { shown, total })}
        </span>
      )}
      <span className="flex-1" />
      <GraphScopePicker />
      <GraphFilterButton />
      <Tooltip label={t("graph.jumpHead")}>
        <button
          type="button"
          disabled={!headId}
          onClick={() => headId && useGraphJump.getState().jumpTo(headId)}
          aria-label={t("graph.jumpHead")}
          className={iconButtonClass({ size: "sm" })}
        >
          <Crosshair size={14} />
        </button>
      </Tooltip>
      {/* Undo whatever moved HEAD last, explained before it runs — and the record it reads from. */}
      <Tooltip label={undoPlan ? t("undo.buttonHint", { op: t(reflogOpKey(undoPlan.op)) }) : t("undo.nothing")}>
        <button
          type="button"
          disabled={!undoPlan || pending !== null}
          onClick={() => void undoLast()}
          aria-label={t("undo.button")}
          className={iconButtonClass({ size: "sm" })}
        >
          {pending === "undo" ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={14} />}
        </button>
      </Tooltip>
      <Tooltip label={t("reflog.title")}>
        <button
          type="button"
          onClick={() => setReflogOpen(true)}
          aria-label={t("reflog.title")}
          className={iconButtonClass({ size: "sm" })}
        >
          <History size={14} />
        </button>
      </Tooltip>
      {reflogOpen && <ReflogModal onClose={() => setReflogOpen(false)} />}
    </div>
  );
}

export function GraphView() {
  const commits = useRepoStore((s) => s.commits);
  const selectedCommitId = useRepoStore((s) => s.selectedCommitId);
  const selectedCommitPath = useRepoStore((s) => s.selectedCommitPath);
  const commitFileDiff = useRepoStore((s) => s.commitFileDiff);
  const commitFileDiffLoading = useRepoStore((s) => s.commitFileDiffLoading);
  const selectCommitFile = useRepoStore((s) => s.selectCommitFile);
  const setSize = useLayoutStore((s) => s.setSize);
  const commitSize = useLayoutStore((s) => s.commitSize);
  const t = useT();

  const stashes = useRepoStore((s) => s.stashes);
  // A stash row opens like a commit (git stores one): its diff is against the commit it was made on.
  const selectedCommit = useMemo(() => {
    const commit = commits.find((c) => c.id === selectedCommitId);
    if (commit) return commit;
    const stash = stashes.find((st) => st.oid === selectedCommitId);
    return stash ? stashCommit(stash) : null;
  }, [commits, stashes, selectedCommitId]);
  const open = selectedCommit !== null && selectedCommitPath !== null;
  // Where it does not fit beside the graph it opens over it, once per file picked.
  const diffFold = useCollapsiblePanel("graphDiffWidth", open, open ? `${selectedCommitId}:${selectedCommitPath}` : null);

  // Both handed to the memoised `DiffView`, so both have to keep their identity across the renders
  // this component makes on every tick of a drag of the panel's seam — a fresh arrow or a fresh
  // element there would rebuild the whole diff per pointermove, which is what the memo is for.
  const closeFile = useCallback(() => void selectCommitFile(null), [selectCommitFile]);
  const shortId = selectedCommit?.short_id;
  const summary = selectedCommit?.summary;
  const commitContext = useMemo(
    () =>
      shortId === undefined ? undefined : (
        <>
          <span className="font-mono text-[var(--cf-text-muted)]">{shortId}</span> — {summary}
        </>
      ),
    [shortId, summary],
  );

  // A binary change in a commit (or a stash) is read against its first parent.
  const repoPath = useRepoStore((s) => s.repoPath);
  const commitId = selectedCommit?.id;
  const commitSides = useMemo<DiffSides | undefined>(
    () => (repoPath && commitId ? { repoPath, old: `${commitId}^`, new: commitId } : undefined),
    [repoPath, commitId],
  );

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--cf-surface)]">
        <GraphToolbar />
        <BisectBanner />
        <CommitTable />
      </div>

      {open && diffFold.collapsed && (
        <CollapsedPanelBar side="right" label={t("graph.diffPane")} title={t("common.expandPanel")} onExpand={diffFold.expand} />
      )}
      {open && !diffFold.collapsed && (
        <>
          <PanelSeam fold={diffFold}
            axis="x"
            value={diffFold.width}
            min={DIFF_MIN}
            max={DIFF_MAX}
            invert
            onChange={(w) => setSize("graphDiffWidth", w)}
            onCommit={(w) => commitSize("graphDiffWidth", w)}
          />
          <div
            {...diffFold.panelProps}
            className="flex shrink-0 flex-col overflow-hidden bg-[var(--cf-surface)]"
          >
            {commitFileDiffLoading ? (
              <>
                {/* While the file is on its way, a bar the height of the diff's own toolbar, holding
                    what is already known — the path and the way out — so the close button is where
                    it will be once the diff lands, and the path doesn't blink out for a round trip.
                    `dir="rtl"` on a truncating path so it loses the *front*: a column of
                    `src/components/git/Gra…` names nothing, `…/git/GraphView.tsx` names the file. */}
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-[var(--cf-border)] pl-3 pr-2">
                  <span className="min-w-0 flex-1" title={selectedCommitPath}>
                    <span dir="rtl" className="block truncate text-left font-mono text-[12px] text-[var(--cf-text)]">
                      {`\u200e${selectedCommitPath}\u200e`}
                    </span>
                  </span>
                  <Tooltip label={t("graph.close")}>
                    <button
                      type="button"
                      onClick={closeFile}
                      aria-label={t("graph.close")}
                      className={iconButtonClass({ size: "xs" })}
                    >
                      <X size={14} />
                    </button>
                  </Tooltip>
                </div>
                <SkeletonRows count={10} className="cf-fade-in" />
              </>
            ) : (
              // `[]` and not "the file is missing": `DiffView`'s own empty state ("no changes") is
              // the honest reading of a delta with nothing in it, which is what a mode-only change
              // or a file the pathspec no longer matches comes back as.
              //
              // The diff's own toolbar carries the path, the view switch and the close button, and
              // the commit it came from rides on the line under it — one bar where there used to be
              // this panel's header, the diff's toolbar and a sticky file header, all three naming
              // the same file.
              <DiffView
                files={commitFileDiff ? [commitFileDiff] : []}
                onClose={closeFile}
                context={commitContext}
                sides={commitSides}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
