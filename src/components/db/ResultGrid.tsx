import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  Filter,
  Maximize2,
  Pin,
  PinOff,
  X,
  type LucideIcon,
} from "lucide-react";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isModClick } from "../../lib/keys";
import { inMonaco } from "./shortcutTargets";
import {
  arrangeColumns,
  EMPTY_LAYOUT,
  findCells,
  moveColumn,
  summarize,
  toggleHidden,
  togglePinned,
  type ColumnLayout,
} from "../../lib/db/gridColumns";
import { Checkbox } from "../common/Checkbox";
import { ColumnResizer, MIN_COLUMN_WIDTH, useRowSweep } from "../common/gridBits";
import { useDbModalStore } from "../../state/dbModalStore";
import { useT } from "../../state/languageStore";
import { fieldFacts, recordModel } from "../../lib/db/engineModel";
import type { DbColumn, DbForeignKey, DbKind } from "../../types/database";

/** `schema.table.column`, for the tooltips that say where an arrow leads. */
export function referenceLabel(key: DbForeignKey): string {
  const table = key.ref_schema ? `${key.ref_schema}.${key.ref_table}` : key.ref_table;
  return `${table}.${key.ref_column}`;
}

/**
 * The result grid — read-only or editable, one implementation.
 *
 * Three things it is deliberate about:
 *
 * 1. **NULL is not empty.** A NULL cell renders as a dim italic `NULL`, an empty string renders as
 *    nothing at all, and they are never drawn the same. Everything downstream (the generated
 *    `UPDATE`, the CSV export, the copied cell) keeps the distinction, so the grid has to be where
 *    the user can see it.
 *
 * 2. **It windows rows and columns rather than virtualizing them.** A fixed row height and a slice
 *    around the scroll position is ~40 lines and handles the tens of thousands of rows a page limit
 *    allows. A virtualization library would handle millions, which this grid never shows — the page
 *    limit exists precisely so it doesn't have to. Columns are windowed the same way, against a
 *    prefix-sum of the (draggable) widths, with a spacer div standing in for the run off each side;
 *    a 200-column result was reconciling ~28,000 elements per scroll event before that, because the
 *    window covered the rows but every one of them still rendered every column.
 *
 * 3. **Editing is staged.** `onEdit` records a pending value; nothing here writes to a database.
 *    Changed cells are tinted, deleted rows struck through, and new rows marked — so "what am I
 *    about to save" is answerable by looking.
 */

export const ROW_HEIGHT = 26;
/** Two lines with room between them: the name, and the type under it. At the old 28px the type was
 * absolutely positioned into whatever space the name left, which was none — they touched. */
const HEADER_HEIGHT = 40;
/** Rows rendered above and below the viewport, so a fast scroll doesn't flash empty space. */
const OVERSCAN = 12;
/** Columns rendered left and right of the viewport, for the same reason — and because the scroll
 * position is now only sampled once per frame, so a fast horizontal fling is always a frame behind
 * where the pointer already is. Three is enough at any column width the resizer allows. */
const COLUMN_OVERSCAN = 3;
/** Wide enough for five digits and, when the panel asks for one, a select-all box over them. */
const GUTTER_WIDTH = 52;
/** Re-exported: `RecordGrid` reads it from here, and the seam it belongs to now lives beside the
 *  other grid mechanics in `common/gridBits` so all three grids drag the same way. */
export { MIN_COLUMN_WIDTH };
const DEFAULT_COLUMN_WIDTH = 160;
/** Beyond this a cell is shown truncated with an expander — a 40KB JSON document in a 26px row is
 * unreadable, and laying it out costs more than reading it. */
export const CELL_PREVIEW_LIMIT = 300;

/**
 * The icon buttons a cell reveals on hover — expand the value, follow its foreign key. Each is a 14px
 * target around its 10px glyph with 2px before it: bare glyphs with no gap sat flush against each
 * other and against the value (user report: "esos iconos juntos").
 *
 * Collapsed to zero width until the cell is hovered or the button has keyboard focus. Reserving
 * their room on every cell cut every value short by up to 32px for buttons nobody was looking at
 * (user report: the columns gave up space "desde el inicio"); now only the hovered cell's value
 * makes way. Zero width rather than `hidden`, so Tab still reaches them. The cell itself has no
 * `gap` for the same reason: a gap is paid even beside a zero-width child.
 * Shared with the record layout, which draws the same two buttons.
 */
export const CELL_ACTION =
  "inline-flex w-0 shrink-0 items-center justify-center overflow-hidden rounded-[3px] text-[var(--cf-text-muted)] opacity-0 transition-colors hover:bg-[var(--cf-hover)] hover:text-[var(--cf-accent)] focus-visible:ml-0.5 focus-visible:w-auto focus-visible:p-0.5 focus-visible:opacity-100 group-hover/cell:ml-0.5 group-hover/cell:w-auto group-hover/cell:p-0.5 group-hover/cell:opacity-100";

export interface GridEdit {
  row: number;
  column: string;
  value: string | null;
}

/** One button in a row's pinned action strip — see `ResultGridProps.rowActions`. */
export interface GridRowAction {
  /** Stable across renders, so React keeps the button rather than rebuilding the strip on hover. */
  id: string;
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface ResultGridProps {
  /**
   * Whose rules these fields are read by. Required rather than optional: a grid that guesses is a
   * grid that draws `PK` on a MongoDB document, which is the thing `lib/db/engineModel` exists to
   * stop. Both layouts take it, so the two never disagree about what a field is.
   */
  engine: DbKind;
  columns: DbColumn[];
  rows: (string | null)[][];
  /** The value to show for a cell, when a staged edit should win over `rows`. */
  displayValue?: (row: number, column: string) => string | null;
  /** Set to make the grid editable. Called with the new value; `null` means NULL. */
  onEdit?: (edit: GridEdit) => void;
  /** Cells whose value differs from the server's, as `rowIndex:column` keys. */
  changed?: Set<string>;
  /** Rows staged for deletion. */
  deletedRows?: Set<number>;
  /** Rows appended locally, rendered after the server's, with their own indexing. */
  insertedRows?: (string | null)[][];
  onEditInserted?: (edit: GridEdit) => void;
  onRemoveInserted?: (row: number) => void;
  /** Right-clicking a row calls this; the caller decides what the menu holds. */
  onRowContextMenu?: (row: number, event: React.MouseEvent) => void;
  /**
   * Right-clicking a *cell* calls this, with the column under the pointer.
   *
   * Separate from `onRowContextMenu` because the two answer different questions — "this record" vs
   * "this value" — and because only this one can be built without knowing what the grid is showing:
   * copy, cut, paste and set-NULL are the same four actions on every engine, and `cellMenuItems`
   * builds them. A caller that sets this takes over the cell entirely; one that doesn't still gets
   * its row menu, because the event is left to bubble.
   */
  onCellContextMenu?: (row: number, column: string, event: React.MouseEvent) => void;
  /**
   * Selected rows, by index into `rows`.
   *
   * The selection lives with the caller rather than here: what it is *for* — export these, delete
   * these, read these one field per line — belongs to the panel around the grid, and a selection the
   * grid owned privately would have to be mirrored out of it anyway.
   */
  selectedRows?: Set<number>;
  /**
   * A click on a row's number. Set this to make the gutter selectable.
   *
   * The modifiers are reported rather than resolved, because the anchor a shift-click extends from
   * is part of the selection the caller owns. `range` is shift, `toggle` is ⌘/Ctrl — the two
   * conventions every list on both platforms already uses.
   */
  onSelectRow?: (row: number, modifiers: { range: boolean; toggle: boolean }) => void;
  /**
   * A run of rows swept out by dragging down the gutter, reported continuously while the pointer
   * moves. `additive` means the drag began with ⌘/Ctrl held, so it adds to what was already there.
   *
   * Separate from `onSelectRow` because a drag is not a series of clicks: it has one anchor and one
   * moving end, and re-deriving that from per-row events would make dragging back up the gutter
   * *extend* the selection instead of shrinking it.
   */
  onSelectRange?: (from: number, to: number, additive: boolean) => void;
  /** The gutter's header box: every row, or none. */
  onSelectAllRows?: (selected: boolean) => void;
  /**
   * Clicking a column header sorts by it, when set.
   *
   * `additive` is ⇧ (or ⌘/Ctrl): add this column to the sort instead of replacing it. The caller
   * decides what a click *means* — the grid only reports which column and whether the modifier was
   * down, because the cycle through ascending, descending and unsorted belongs to whoever holds
   * the sort.
   */
  onSort?: (column: string, additive: boolean) => void;
  /** Filter entries for one column: behind the arrow in its header, and first in its menu. */
  filterMenu?: (column: string) => MenuItem[];
  /** Columns with a filter on, whose arrow stays lit. */
  filteredColumns?: readonly string[];
  /** A column to scroll to and mark, once per `nonce` — a search that found it. */
  focusColumn?: { name: string; nonce: number } | null;
  /** The sort keys in order, so a column can show both its direction and its place in the sort. */
  sort?: { column: string; descending: boolean }[];
  /** Marks primary-key columns, which the header shows and the editor relies on. */
  primaryKeys?: Set<string>;
  /** Columns that point at another table, keyed by column name. */
  foreignKeys?: Map<string, DbForeignKey>;
  /**
   * Buttons pinned to the right of every server row, revealed on hover.
   *
   * Here rather than only in the context menu because these are the actions a document store's grid
   * is *read* for — edit, copy, clone, delete one record — and a menu you have to know is there is
   * not an affordance. The grid asks the caller what a row's buttons are rather than holding a list
   * of its own: what they do depends on the engine and on what the panel has staged, and neither is
   * anything a grid can know.
   *
   * Inserted rows get none: an inserted row exists only in this tab, and every one of these actions
   * is about a record the server has.
   */
  rowActions?: (row: number) => GridRowAction[];
  /**
   * Follow a foreign key. `value` is the cell's, or `null` for "the whole referenced table" — which
   * is what the header's arrow means.
   *
   * Both are their own affordance rather than a plain click, because a plain click on a header
   * already sorts and a plain click on a cell already selects it for editing. Taking either over
   * would trade a thing the user does constantly for one they do occasionally. Cmd/Ctrl-clicking a
   * cell follows it too, for when it *is* the thing being done constantly.
   */
  onFollowForeignKey?: (key: DbForeignKey, value: string | null) => void;
  /**
   * Room left under the last row, in pixels, for something floating over the bottom of the grid —
   * the panel's selection bar. Without it the last rows sit under the bar with no way to scroll
   * them out from under it (user report: the bar covered the last record).
   */
  bottomInset?: number;
  /**
   * The row the user last picked, kept clear of `bottomInset` — see the effect that reads it.
   * `null` when there is nothing to keep clear.
   */
  keepClear?: number | null;
  /**
   * Column widths, controlled by the caller so they can be remembered per tab.
   *
   * Optional, with a local fallback: this grid is also used from modals that have no tab to hang a
   * width on, and those keep the old self-managed behaviour by simply not passing these.
   */
  widths?: Record<string, number>;
  onWidths?: (next: Record<string, number>) => void;
  /** The record view's two gutters, controlled the same way and for the same reason. `null` means
   * "use the default" — the shape the tab record stores before anything has been dragged. */
  fieldWidth?: number | null;
  onFieldWidth?: (next: number) => void;
  recordWidth?: number | null;
  onRecordWidth?: (next: number) => void;
  /**
   * Hidden, pinned and reordered columns (see `lib/db/gridColumns`), controlled like `widths` so a
   * tab can remember them; self-managed when not passed.
   */
  columnLayout?: ColumnLayout;
  onColumnLayout?: (next: ColumnLayout) => void;
}

export function ResultGrid({
  engine,
  columns,
  rows,
  displayValue,
  onEdit,
  changed,
  deletedRows,
  insertedRows = [],
  onEditInserted,
  onRemoveInserted,
  onRowContextMenu,
  onCellContextMenu,
  selectedRows,
  onSelectRow,
  onSelectRange,
  onSelectAllRows,
  onSort,
  filterMenu,
  filteredColumns,
  focusColumn = null,
  sort,
  primaryKeys,
  foreignKeys,
  rowActions,
  onFollowForeignKey,
  bottomInset = 0,
  keepClear = null,
  widths: widthsProp,
  onWidths,
  columnLayout,
  onColumnLayout,
}: ResultGridProps) {
  const t = useT();
  const model = recordModel(engine);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);
  const [viewportWidth, setViewportWidth] = useState(1200);
  // Controlled when the caller supplies them, self-managed otherwise — see `widths` on the props.
  const [localWidths, setLocalWidths] = useState<Record<string, number>>({});
  const widths = widthsProp ?? localWidths;
  const [localLayout, setLocalLayout] = useState<ColumnLayout>(EMPTY_LAYOUT);
  const layout = columnLayout ?? localLayout;
  const applyLayout = (next: ColumnLayout) => (onColumnLayout ? onColumnLayout(next) : setLocalLayout(next));
  /** The cell last clicked — what the footer summarises, and where ⌘F's matches are counted from. */
  const [active, setActive] = useState<{ row: number; column: number } | null>(null);
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  /** ⌘F inside the grid: the bar, what is typed in it, and which match is current. */
  const [find, setFind] = useState<{ text: string; at: number } | null>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const hovered = useRef(false);
  const applyWidth = (column: string, width: number) => {
    if (onWidths) onWidths({ ...widths, [column]: width });
    else setLocalWidths((current) => ({ ...current, [column]: width }));
  };
  const [editing, setEditing] = useState<{ row: number; column: string; inserted: boolean } | null>(
    null,
  );
  const openModal = useDbModalStore((s) => s.openDbModal);
  const sweep = useRowSweep({
    scrollRef,
    headerHeight: HEADER_HEIGHT,
    rowHeight: ROW_HEIGHT,
    rowCount: rows.length,
    onSelectRange,
  });

  // The viewport's height decides how many rows to render, its width how many columns, and neither
  // is known until layout.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => {
      setViewportHeight(element.clientHeight);
      setViewportWidth(element.clientWidth);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  // Scroll is sampled once per animation frame, not once per event.
  //
  // WebView2 fires `scroll` at the pointing device's rate — 60-120Hz on a precision trackpad, and
  // faster still during a fling — and each event used to push the position straight into state, so
  // a wide result reconciled its whole window two or three times per frame for scroll positions
  // nobody ever saw painted. The overscan above absorbs the frame of latency this costs.
  const scrollFrame = useRef<number | null>(null);
  useEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
  }, []);
  const handleScroll = () => {
    if (scrollFrame.current !== null) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      // Read off the element, not off the event: by the time the frame runs the synthetic event is
      // long gone and `currentTarget` is null.
      const element = scrollRef.current;
      if (!element) return;
      setScrollTop(element.scrollTop);
      setScrollLeft(element.scrollLeft);
    });
  };

  // The room `bottomInset` leaves was not enough on its own: picking a row near the bottom of the
  // screen raises the selection bar right over that row (user report, twice), and the room only
  // helped someone who then thought to scroll. So a picked row the bar would cover is scrolled just
  // clear of it. A row already off screen is left where it is — scrolling to it would be a jump
  // nobody asked for.
  //
  // Never while the button is still down: the sweep re-reads the row under the pointer every frame,
  // so scrolling under a held press would extend the selection by itself. The scroll waits for the
  // release instead, and it is keyed on the row and the inset, never on the selection — during a
  // sweep the picked row is the anchor and stays put.
  const pressing = useRef(false);
  const clearPending = useRef(false);
  const keepClearRef = useRef({ keepClear, bottomInset });
  keepClearRef.current = { keepClear, bottomInset };
  const scrollPickedClear = () => {
    clearPending.current = false;
    const element = scrollRef.current;
    const { keepClear: row, bottomInset: inset } = keepClearRef.current;
    if (!element || inset <= 0 || row === null) return;
    const viewportBottom = element.scrollTop + element.clientHeight;
    const rowBottom = HEADER_HEIGHT + (row + 1) * ROW_HEIGHT;
    const clearLine = viewportBottom - inset;
    if (rowBottom > clearLine && rowBottom - ROW_HEIGHT < viewportBottom) {
      element.scrollTop += rowBottom - clearLine;
    }
  };
  useLayoutEffect(() => {
    if (pressing.current) clearPending.current = true;
    else scrollPickedClear();
  }, [keepClear, bottomInset]);
  const endPress = () => {
    sweep.end();
    pressing.current = false;
    if (clearPending.current) scrollPickedClear();
  };

  // A new result invalidates the scroll position: row 8000 of the previous page is nowhere in this
  // one, and leaving the viewport there shows a blank grid over real data.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setScrollTop(0);
    setEditing(null);
    setActive(null);
  }, [columns, rows]);

  // ⌘F while the grid has the focus or the pointer — the result's own search instead of the
  // webview's, which only sees the rows that happen to be rendered. A registered command
  // (`db.find`) rather than a `window` listener comparing `e.key`, so it can be rebound; declined
  // inside a code editor, whose find is its own, and anywhere the grid is not what the key is about.
  useShortcutHandlers(
    {
      "db.find": (event) => {
        const root = rootRef.current;
        if (!root || inMonaco(event)) return false;
        if (event.target instanceof Element && event.target.closest(".xterm")) return false;
        if (!hovered.current && !root.contains(document.activeElement)) return false;
        setFind((current) => current ?? { text: "", at: 0 });
        requestAnimationFrame(() => {
          findRef.current?.focus();
          findRef.current?.select();
        });
      },
    },
    { root: rootRef },
  );

  const widthOf = (column: string) => widths[column] ?? DEFAULT_COLUMN_WIDTH;
  // Which columns are drawn, and where — see `lib/db/gridColumns`. `restColumns` scroll and are
  // windowed; `pinnedColumns` stay beside the row numbers.
  const names = useMemo(() => columns.map((column) => column.name), [columns]);
  const { pinned: pinnedColumns, rest: restColumns } = useMemo(() => arrangeColumns(names, layout), [names, layout]);
  // Prefix sum of the column widths: `offsets[i]` is where column `i` starts, `offsets[length]` is
  // the whole run. Recomputed only when the columns or a dragged width change — the horizontal
  // window is derived from it on every scroll frame, and doing it by summing the widths there would
  // be the O(n²) this exists to avoid.
  const { offsets, columnsWidth } = useMemo(() => {
    const acc = new Array<number>(restColumns.length + 1);
    let total = 0;
    for (let index = 0; index < restColumns.length; index += 1) {
      acc[index] = total;
      total += widths[columns[restColumns[index]].name] ?? DEFAULT_COLUMN_WIDTH;
    }
    acc[restColumns.length] = total;
    return { offsets: acc, columnsWidth: total };
  }, [columns, restColumns, widths]);
  const pinnedWidth = pinnedColumns.reduce((sum, index) => sum + widthOf(columns[index].name), 0);
  const totalRows = rows.length + insertedRows.length;
  // Server rows only: an inserted row exists nowhere yet, so "select everything" can't include one.
  const allSelected = rows.length > 0 && (selectedRows?.size ?? 0) >= rows.length;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(
    totalRows,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const visible = useMemo(
    () => Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index),
    [first, last],
  );

  /**
   * The horizontal window: which columns are near the viewport, and how much dead width stands in
   * for the ones on either side.
   *
   * The spacers are what keep the grid honest. Every row and the header render the *same* pair, so
   * a header cell and the cells under it sit at the same x; and because the two spacers plus the
   * rendered run always add up to `columnsWidth`, the scrollable width — and therefore the length
   * of the horizontal scrollbar — is exactly what it was when every column was drawn.
   *
   * The gutter is sticky, so it covers the first `GUTTER_WIDTH` pixels of the scrolled content
   * rather than adding to them; the visible run of columns starts that far in.
   */
  const { firstColumn, lastColumn, leftSpacer, rightSpacer } = useMemo(() => {
    const viewLeft = scrollLeft - GUTTER_WIDTH;
    const viewRight = viewLeft + viewportWidth - pinnedWidth;
    const count = restColumns.length;
    let start = 0;
    while (start < count - 1 && offsets[start + 1] <= viewLeft) start += 1;
    let end = start;
    while (end < count && offsets[end] < viewRight) end += 1;
    start = Math.max(0, start - COLUMN_OVERSCAN);
    end = Math.min(count, Math.max(end + COLUMN_OVERSCAN, Math.min(count, start + 1)));
    // A cell being edited stays mounted even if the user scrolls its column out of the window:
    // unmounting the input blurs it, and blur commits the draft. Scrolling sideways must not save.
    if (editing) {
      const index = restColumns.findIndex((column) => columns[column].name === editing.column);
      if (index >= 0) {
        start = Math.min(start, index);
        end = Math.max(end, index + 1);
      }
    }
    return {
      firstColumn: start,
      lastColumn: end,
      leftSpacer: offsets[start],
      rightSpacer: columnsWidth - offsets[end],
    };
  }, [columns, restColumns, offsets, columnsWidth, scrollLeft, viewportWidth, pinnedWidth, editing]);
  const windowColumns = restColumns.slice(firstColumn, lastColumn);

  // A column asked for by name (the explorer's search) comes into view once its rows are here.
  const revealRef = useRef<((row: number, columnIndex: number) => void) | null>(null);
  const focusIndex = focusColumn ? names.indexOf(focusColumn.name) : -1;
  useEffect(() => {
    if (focusIndex >= 0) revealRef.current?.(0, focusIndex);
  }, [focusColumn?.nonce, focusIndex]);

  if (columns.length === 0) {
    return (
      <p className="flex h-full items-center justify-center text-[12px] text-[var(--cf-text-muted)]">
        {t(recordModel(engine).counts.empty)}
      </p>
    );
  }

  const valueAt = (row: number, columnIndex: number): string | null => {
    const column = columns[columnIndex]?.name ?? "";
    if (row >= rows.length) return insertedRows[row - rows.length]?.[columnIndex] ?? null;
    if (displayValue) return displayValue(row, column);
    return rows[row]?.[columnIndex] ?? null;
  };

  const commit = (row: number, columnIndex: number, raw: string | null) => {
    const column = columns[columnIndex]?.name ?? "";
    const edit: GridEdit = { row, column, value: raw };
    if (row >= rows.length) onEditInserted?.({ ...edit, row: row - rows.length });
    else onEdit?.(edit);
    setEditing(null);
  };

  const drawn = [...pinnedColumns, ...restColumns];
  const matches = find && find.text ? findCells(totalRows, drawn, valueAt, find.text) : [];
  const current = matches.length > 0 && find ? matches[((find.at % matches.length) + matches.length) % matches.length] : null;
  const matchKeys = new Set(matches.map((match) => `${match.row}:${match.column}`));

  /** Brings a cell into view: vertically centred, and horizontally only when it scrolls at all. */
  const reveal = (row: number, columnIndex: number) => {
    const element = scrollRef.current;
    if (!element) return;
    const top = HEADER_HEIGHT + row * ROW_HEIGHT;
    if (top < element.scrollTop + HEADER_HEIGHT || top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTop = Math.max(0, top - element.clientHeight / 2);
    }
    const at = restColumns.indexOf(columnIndex);
    if (at >= 0) {
      const left = offsets[at];
      const right = left + widthOf(columns[columnIndex].name);
      const visibleLeft = element.scrollLeft;
      const visibleRight = element.scrollLeft + element.clientWidth - GUTTER_WIDTH - pinnedWidth;
      if (left < visibleLeft || right > visibleRight) element.scrollLeft = Math.max(0, left - 40);
    }
  };
  revealRef.current = reveal;
  const step = (direction: 1 | -1) => {
    if (!find || matches.length === 0) return;
    const at = find.at + direction;
    setFind({ ...find, at });
    const match = matches[((at % matches.length) + matches.length) % matches.length];
    setActive(match);
    reveal(match.row, match.column);
  };

  const headerMenuFor = (columnIndex: number): MenuItem[] => {
    const name = columns[columnIndex].name;
    const isPinned = layout.pinned.includes(name);
    const hiddenCount = layout.hidden.filter((entry) => names.includes(entry)).length;
    const filters = filterMenu?.(name) ?? [];
    return [
      ...filters,
      { label: t("db.grid.hideColumn"), icon: EyeOff, separated: filters.length > 0, onClick: () => applyLayout(toggleHidden(layout, name)) },
      {
        label: isPinned ? t("db.grid.unpinColumn") : t("db.grid.pinColumn"),
        icon: isPinned ? PinOff : Pin,
        onClick: () => applyLayout(togglePinned(layout, name)),
      },
      ...(!isPinned
        ? [
            { label: t("db.grid.moveLeft"), icon: ArrowLeft, onClick: () => applyLayout(moveColumn(names, layout, name, -1)) },
            { label: t("db.grid.moveRight"), icon: ArrowRight, onClick: () => applyLayout(moveColumn(names, layout, name, 1)) },
          ]
        : []),
      {
        label: t("db.grid.showColumns"),
        icon: Eye,
        separated: true,
        disabled: hiddenCount === 0,
        onClick: () => {},
        children:
          hiddenCount === 0
            ? undefined
            : [
                { label: t("db.grid.showAll", { n: String(hiddenCount) }), onClick: () => applyLayout({ ...layout, hidden: [] }) },
                ...layout.hidden
                  .filter((entry) => names.includes(entry))
                  .map((entry) => ({ label: entry, onClick: () => applyLayout(toggleHidden(layout, entry)) })),
              ],
      },
      ...(layout.order.length > 0 || layout.pinned.length > 0
        ? [{ label: t("db.grid.resetLayout"), onClick: () => applyLayout(EMPTY_LAYOUT) }]
        : []),
      { label: t("db.copyName"), icon: Copy, separated: true, onClick: () => void navigator.clipboard.writeText(name) },
    ];
  };

  const headerCell = (columnIndex: number) => {
    const column = columns[columnIndex];
              const sortIndex = sort?.findIndex((key) => key.column === column.name) ?? -1;
              const sortKey = sortIndex >= 0 ? sort?.[sortIndex] : undefined;
              const facts = fieldFacts(model, column, { primaryKeys, foreignKeys });
              return (
              <div
                key={`${column.name}-${columnIndex}`}
                style={{ width: widthOf(column.name) }}
                className={`group/head relative flex shrink-0 flex-col justify-center border-r border-[var(--cf-border)] ${
                  focusColumn?.name === column.name ? "bg-[var(--cf-accent-soft)] shadow-[inset_0_-2px_0_var(--cf-accent)]" : ""
                }`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setHeaderMenu({ x: e.clientX, y: e.clientY, items: headerMenuFor(columnIndex) });
                }}
              >
                {/*
                  The sort button *is* the cell — full width, full height.

                  It used to be a content-sized element inside a padded box, which meant the header
                  you saw and the header you could click were different rectangles: the two lines of
                  padding and the whole type row below the name did nothing, so sorting a column
                  meant hitting its name rather than its header. The visual box has to be the target,
                  or the target has to be found by trial.

                  It lies *under* the header's content rather than holding it, so the foreign-key
                  arrow can sit in the name's line — left of the sort arrow — as a button of its own:
                  one button cannot hold another. The content lets clicks through to it; only that
                  arrow takes them. (It used to float over the cell's corner, right where the sort
                  arrow is drawn, and the two landed on top of each other.)
                */}
                <button
                  type="button"
                  onClick={(e) => onSort?.(column.name, e.shiftKey || isModClick(e))}
                  disabled={!onSort}
                  title={onSort ? t("db.sortHint") : column.name}
                  aria-label={column.name}
                  className="absolute inset-0 disabled:cursor-default"
                />
                <div className="pointer-events-none relative flex h-full w-full min-w-0 flex-col justify-center gap-[3px] px-2 py-1 text-left">
                  <span className="flex w-full min-w-0 items-center gap-1">
                    <span className="min-w-0 flex-1 truncate text-[11px] font-semibold leading-none text-[var(--cf-text)]">
                      {column.name}
                    </span>
                    {facts.identity && model.identity && (
                      <span
                        title={t(model.identity.label)}
                        className="shrink-0 text-[10.5px] font-bold leading-none text-[var(--cf-accent)]"
                      >
                        {model.identity.badge}
                      </span>
                    )}
                    {/* The way to the referenced table, beside the name and before any sort arrow.
                        Its tooltip names the destination — the only place that table is spelled
                        out. */}
                    {facts.reference && onFollowForeignKey && (
                      <button
                        type="button"
                        onClick={() => onFollowForeignKey(facts.reference!, null)}
                        title={t("db.openReferencedTable", {
                          table: referenceLabel(facts.reference),
                        })}
                        className="pointer-events-auto flex shrink-0 items-center text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
                      >
                        <ExternalLink size={10} />
                      </button>
                    )}
                    {sortKey && (
                      <span className="flex shrink-0 items-center text-[var(--cf-accent)]">
                        {sortKey.descending ? <ArrowDown size={10} /> : <ArrowUp size={10} />}
                        {/* Which key this is, when there is more than one — an arrow on three
                            columns says nothing about which of them breaks the tie. */}
                        {(sort?.length ?? 0) > 1 && (
                          <span className="text-[10.5px] font-bold leading-none tabular-nums">
                            {sortIndex + 1}
                          </span>
                        )}
                      </span>
                    )}
                    {filterMenu && (
                      <button
                        type="button"
                        onClick={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setHeaderMenu({ x: rect.left, y: rect.bottom + 6, items: filterMenu(column.name) });
                        }}
                        title={t("db.filterBy", { column: column.name })}
                        aria-label={t("db.filterBy", { column: column.name })}
                        className={`pointer-events-auto flex h-4 w-4 shrink-0 items-center justify-center rounded-[3px] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-accent)] focus-visible:opacity-100 group-hover/head:opacity-100 ${
                          filteredColumns?.includes(column.name) ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)] opacity-50"
                        }`}
                      >
                        {filteredColumns?.includes(column.name) ? <Filter size={10} /> : <ChevronDown size={11} />}
                      </button>
                    )}
                  </span>
                  {/* The type under the name: it is what decides whether a value will be accepted,
                      and the thing you check before typing into a cell. Inside the button rather
                      than beside it, so the line it occupies sorts like the rest of the header. */}
                  {facts.type && (
                    <span
                      // Italic when it came off a value rather than a declaration: on a document
                      // store this is the type of the first document that had the field, and saying
                      // it as flatly as a column type would be claiming the rest agree.
                      className={`min-w-0 truncate text-[10.5px] leading-none text-[var(--cf-text-muted)] ${
                        facts.typeFromRecord ? "italic" : ""
                      }`}
                    >
                      {facts.type}
                    </span>
                  )}
                </div>
                <ColumnResizer
                  width={widthOf(column.name)}
                  onChange={(width) => applyWidth(column.name, width)}
                />
              </div>
              );
  };

  const bodyCell = (row: number, columnIndex: number, inserted: boolean, deleted: boolean) => {
    const column = columns[columnIndex];
                    const value = valueAt(row, columnIndex);
                    const isChanged =
                      inserted || (changed?.has(`${row}:${column.name}`) ?? false);
                    const isEditing =
                      editing?.row === row && editing.column === column.name;
                    const editable = inserted ? Boolean(onEditInserted) : Boolean(onEdit);
                    return (
                      <div
                        key={`${column.name}-${columnIndex}`}
                        style={{ width: widthOf(column.name) }}
                        onContextMenu={(e) => {
                          // Claimed unconditionally, before anything is decided about menus. A cell
                          // being edited is a real `<input>`, and `contextMenuGuard` stands down on
                          // text fields so the OS editing menu survives in ordinary form boxes — so
                          // without this the webview's own menu opens over the grid. `preventDefault`
                          // is what tells the guard this right-click has an owner.
                          e.preventDefault();
                          // No cell menu wired: let it bubble, so a grid whose caller only built a
                          // row menu still gets that row menu.
                          if (!onCellContextMenu) return;
                          e.stopPropagation();
                          onCellContextMenu(row, column.name, e);
                        }}
                        onDoubleClick={() =>
                          editable && setEditing({ row, column: column.name, inserted })
                        }
                        onClick={(e) => {
                          setActive({ row, column: columnIndex });
                          // The shortcut for a click that would otherwise only select the cell.
                          // Plain clicks are left alone — see `onFollowForeignKey`.
                          const key = foreignKeys?.get(column.name);
                          if (!key || !onFollowForeignKey || !isModClick(e)) return;
                          e.preventDefault();
                          onFollowForeignKey(key, value);
                        }}
                        className={`group/cell relative flex shrink-0 items-center border-r border-[var(--cf-border)] px-2 ${
                          isChanged && !inserted ? "bg-[var(--cf-warning)]/[0.12]" : ""
                        } ${deleted ? "line-through decoration-[var(--cf-danger)] opacity-70" : ""} ${
                          current && current.row === row && current.column === columnIndex
                            ? "bg-[color-mix(in_oklab,var(--cf-warning)_45%,transparent)]"
                            : matchKeys.has(`${row}:${columnIndex}`)
                              ? "bg-[color-mix(in_oklab,var(--cf-warning)_18%,transparent)]"
                              : ""
                        } ${
                          active && active.row === row && active.column === columnIndex
                            ? "outline outline-1 -outline-offset-1 outline-[var(--cf-accent)]"
                            : ""
                        }`}
                      >
                        {isEditing ? (
                          <CellEditor
                            value={value}
                            onCommit={(next) => commit(row, columnIndex, next)}
                            onCancel={() => setEditing(null)}
                          />
                        ) : (
                          <>
                            <span
                              className={`min-w-0 flex-1 truncate font-mono text-[12px] ${
                                value === null
                                  ? "italic text-[var(--cf-text-muted)]"
                                  : "text-[var(--cf-text)]"
                              }`}
                            >
                              {value === null ? "NULL" : preview(value)}
                            </span>
                            {/* On every value that has one, not only on the ones past
                                `CELL_PREVIEW_LIMIT`. What makes a cell unreadable is the column
                                being narrower than its contents, and that is a width the user drags
                                — an 80-character JSON in a 200px column is cut off just as
                                thoroughly as a 4000-character one, and used to offer no way in. The
                                button costs nothing when it isn't needed: it takes no width until
                                the cell is hovered — see `CELL_ACTION`. */}
                            {value !== null && (
                              <button
                                onClick={() =>
                                  openModal({
                                    kind: "cell",
                                    column: column.name,
                                    type: column.type_name,
                                    value,
                                    editable,
                                    onSave: editable
                                      ? (next) => commit(row, columnIndex, next)
                                      : undefined,
                                  })
                                }
                                title={t("db.expandCell")}
                                className={CELL_ACTION}
                              >
                                <Maximize2 size={10} />
                              </button>
                            )}
                            {/* On hover rather than always: one arrow per foreign-key cell, on
                                every row, would be a column of arrows competing with the data. */}
                            {foreignKeys?.get(column.name) && onFollowForeignKey && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onFollowForeignKey(foreignKeys.get(column.name)!, value);
                                }}
                                title={t("db.followForeignKey", {
                                  table: referenceLabel(foreignKeys.get(column.name)!),
                                })}
                                className={CELL_ACTION}
                              >
                                <ExternalLink size={10} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    );
  };

  return (
    // `isolate` keeps the grid's own layers — the sticky header, the pinned row-number gutter —
    // inside the grid. They are ordered against each other, not against the rest of the app, and
    // left un-isolated they climb into the page's stacking context and paint over whatever chrome
    // sits alongside the panel, the resize seams included.
    //
    // Focusable (`tabIndex={-1}`, out of the Tab order) and a shortcut scope of its own: a click on a
    // cell — a plain `div` — puts the focus here, which is what makes the grid's keys (⌘C on the
    // picked rows, ⌥←/→ through the pages, ⌘⌫ for NULL) mean the grid and nothing else.
    <div
      ref={rootRef}
      tabIndex={-1}
      data-shortcut-scope="db.grid"
      className="relative isolate flex h-full min-h-0 flex-col overflow-hidden outline-none"
      onPointerEnter={() => {
        hovered.current = true;
      }}
      onPointerLeave={() => {
        hovered.current = false;
      }}
    >
      {find && (
        <div className="absolute right-3 top-[44px] z-20 flex items-center gap-1 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-raised)] px-1.5 py-1 shadow-[var(--cf-shadow)]">
          <input
            ref={findRef}
            value={find.text}
            placeholder={t("db.grid.find")}
            spellCheck={false}
            onChange={(e) => setFind({ text: e.target.value, at: 0 })}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setFind(null);
              }
            }}
            className="w-[180px] bg-transparent text-[12px] text-[var(--cf-text)] outline-none placeholder:text-[var(--cf-text-muted)]"
          />
          <span className="min-w-[52px] text-right text-[11px] tabular-nums text-[var(--cf-text-muted)]">
            {find.text
              ? matches.length === 0
                ? t("db.grid.noMatches")
                : `${(((find.at % matches.length) + matches.length) % matches.length) + 1}/${matches.length}${matches.length >= 5000 ? "+" : ""}`
              : ""}
          </span>
          <button type="button" onClick={() => step(-1)} title={t("db.grid.previous")} className="text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
            <ChevronUp size={13} />
          </button>
          <button type="button" onClick={() => step(1)} title={t("db.grid.next")} className="text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
            <ChevronDown size={13} />
          </button>
          <button type="button" onClick={() => setFind(null)} title={t("common.close")} className="text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]">
            <X size={13} />
          </button>
        </div>
      )}
      {/* The sweep's move/up land here rather than on the row that was pressed: capture is held by
          this element, because it is the one that survives the windowing. */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={handleScroll}
        onPointerDownCapture={() => {
          pressing.current = true;
        }}
        onPointerMove={sweep.move}
        onPointerUp={endPress}
        onPointerCancel={endPress}
      >
        <div style={{ minWidth: "100%", width: "max-content" }}>
          {/* Sticky so the column names survive scrolling a thousand rows — the single most useful
              thing a grid can do for a wide table. */}
          <div
            className="sticky top-0 z-10 flex border-b border-[var(--cf-border)] bg-[var(--cf-surface)]"
            style={{ height: HEADER_HEIGHT }}
          >
            {/* The corner over the row numbers: all or none, the way the gutter's own header
                behaves in every grid that lets you select rows.

                From a *partial* selection it clears instead of completing. Someone who has picked
                three rows and reaches for this box is undoing that pick — the one who wanted every
                row would have hit the box while it was still empty. It also makes the control
                reversible: none → all → none returns you where you started, where
                some → all → none has quietly thrown the three rows away. */}
            <div
              className="sticky left-0 z-10 flex shrink-0 items-center justify-center border-r border-[var(--cf-border)] bg-[var(--cf-surface)]"
              style={{ width: GUTTER_WIDTH }}
            >
              {onSelectAllRows && rows.length > 0 && (
                <Checkbox
                  checked={allSelected}
                  indeterminate={!allSelected && (selectedRows?.size ?? 0) > 0}
                  onChange={(on) =>
                    onSelectAllRows(!allSelected && (selectedRows?.size ?? 0) > 0 ? false : on)
                  }
                />
              )}
            </div>
            {/* Pinned columns, then the one that stands in for the columns scrolled off the left — see
                the horizontal window. */}
            {pinnedColumns.length > 0 && (
              <div className="sticky z-[9] flex shrink-0 bg-[var(--cf-surface)] shadow-[1px_0_0_var(--cf-border)]" style={{ left: GUTTER_WIDTH }}>
                {pinnedColumns.map((columnIndex) => headerCell(columnIndex))}
              </div>
            )}
            {leftSpacer > 0 && <div className="shrink-0" style={{ width: leftSpacer }} />}
            {windowColumns.map((columnIndex) => headerCell(columnIndex))}
            {/* …and for the ones off the right, so the header is exactly as wide as the rows. */}
            {rightSpacer > 0 && <div className="shrink-0" style={{ width: rightSpacer }} />}
          </div>

          {/* Rows are positioned absolutely, so `bottomInset` is plain empty room past the last. */}
          <div style={{ height: totalRows * ROW_HEIGHT + bottomInset, position: "relative" }}>
            {visible.map((row) => {
              const inserted = row >= rows.length;
              const deleted = deletedRows?.has(row) ?? false;
              const selected = !inserted && (selectedRows?.has(row) ?? false);
              return (
                <div
                  key={row}
                  onContextMenu={(e) => {
                    if (!onRowContextMenu) return;
                    e.preventDefault();
                    onRowContextMenu(row, e);
                  }}
                  style={{
                    position: "absolute",
                    top: row * ROW_HEIGHT,
                    height: ROW_HEIGHT,
                    display: "flex",
                    minWidth: "100%",
                  }}
                  className={`group/row border-b border-[var(--cf-border)] ${
                    inserted
                      ? "bg-[var(--cf-success)]/[0.07]"
                      : deleted
                        ? "bg-[var(--cf-danger)]/[0.08]"
                        : selected
                          ? "bg-[color-mix(in_oklab,var(--cf-accent)_13%,transparent)]"
                          : "hover:bg-[var(--cf-hover)]"
                  }`}
                >
                  {/* The row number, pinned: the anchor for "the third row" in any conversation
                      about a result, where insert/delete state is marked — and, when the panel
                      wants a selection, the handle you click to build one. */}
                  <div
                    className={`sticky left-0 z-[5] flex shrink-0 items-stretch justify-end gap-1 border-r border-[var(--cf-border)] text-[10.5px] tabular-nums ${
                      selected
                        ? "bg-[color-mix(in_oklab,var(--cf-accent)_22%,var(--cf-surface))] font-semibold text-[var(--cf-text)]"
                        : "bg-[var(--cf-surface)] text-[var(--cf-text-muted)]"
                    }`}
                    style={{ width: GUTTER_WIDTH }}
                  >
                    {inserted && onRemoveInserted ? (
                      <button
                        onClick={() => onRemoveInserted(row - rows.length)}
                        title={t("db.discardRow")}
                        className="pl-1.5 text-[var(--cf-danger)] hover:underline"
                      >
                        ✕
                      </button>
                    ) : null}
                    {inserted || !onSelectRow ? (
                      <span
                        className={`flex items-center pr-1.5 ${inserted ? "font-semibold text-[var(--cf-success)]" : ""}`}
                      >
                        {inserted ? "+" : row + 1}
                      </span>
                    ) : (
                      <button
                        type="button"
                        // Click, ⇧-click for a run and ⌘/Ctrl-click to pick rows apart — the same
                        // grammar as every file list — *and* press-and-drag to sweep a range out.
                        // The sweep can't work off the rows themselves, because this grid only
                        // renders the ones near the viewport and a drag would fall through the gaps;
                        // it reads the pointer's y instead. See `useRowSweep`.
                        onPointerDown={(e) => {
                          onSelectRow(row, {
                            range: e.shiftKey,
                            toggle: isModClick(e),
                          });
                          // The sweep cancels the press's default, focus included: put it on the
                          // grid by hand, so ⌘C copies the rows just picked.
                          if (!rootRef.current?.contains(document.activeElement)) {
                            rootRef.current?.focus({ preventScroll: true });
                          }
                          if (!e.shiftKey) sweep.start(e, row, isModClick(e));
                        }}
                        title={t("db.selectRowHint")}
                        // The button *is* the gutter cell — full width, full height, and it owns the
                        // padding, the same rule the column headers follow. It used to be a
                        // content-sized element in a padded box, so the number was clickable and the
                        // rest of the box was not: two thirds of a target that looks like one target.
                        className="flex h-full flex-1 cursor-pointer select-none items-center justify-end px-1.5"
                      >
                        {row + 1}
                      </button>
                    )}
                  </div>
                  {pinnedColumns.length > 0 && (
                    <div
                      className={`sticky z-[4] flex shrink-0 shadow-[1px_0_0_var(--cf-border)] ${
                        selected
                          ? "bg-[color-mix(in_oklab,var(--cf-accent)_13%,var(--cf-surface))]"
                          : "bg-[var(--cf-surface)]"
                      }`}
                      style={{ left: GUTTER_WIDTH }}
                    >
                      {pinnedColumns.map((columnIndex) => bodyCell(row, columnIndex, inserted, deleted))}
                    </div>
                  )}
                  {leftSpacer > 0 && <div className="shrink-0" style={{ width: leftSpacer }} />}
                  {windowColumns.map((columnIndex) => bodyCell(row, columnIndex, inserted, deleted))}
                  {rightSpacer > 0 && <div className="shrink-0" style={{ width: rightSpacer }} />}
                  {/* Pinned to the right edge and revealed on hover, so a hundred rows of buttons
                      never compete with the data — and pinned rather than trailing the last column,
                      because on a table wider than the panel a trailing strip is somewhere off
                      screen.

                      The track is zero-width and the strip hangs off it, so a row is exactly as
                      wide as its columns: a strip that took real width would make every row wider
                      than the header above it, and the grid would scroll a hundred pixels past its
                      own last column. `pointer-events-none` on the track lets a click land on the
                      cell underneath when no button is under the pointer. */}
                  {!inserted && rowActions && (
                    <div className="pointer-events-none sticky right-0 z-[6] ml-auto w-0">
                      <div className="pointer-events-auto absolute right-0 top-0 flex h-full items-center gap-0.5 rounded-l-md border-y border-l border-[var(--cf-border)] bg-[var(--cf-surface)] px-1 opacity-0 shadow-[var(--cf-shadow)] transition-opacity focus-within:opacity-100 group-hover/row:opacity-100">
                        {rowActions(row).map((action) => (
                          <button
                            key={action.id}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              action.onClick();
                            }}
                            title={action.label}
                            aria-label={action.label}
                            disabled={action.disabled}
                            className={`flex h-[18px] w-[18px] items-center justify-center rounded text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${
                              action.danger
                                ? "hover:text-[var(--cf-danger)]"
                                : "hover:text-[var(--cf-text)]"
                            }`}
                          >
                            <action.icon size={11} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {active && active.column < columns.length && !editing && (
        <SummaryBar
          column={columns[active.column].name}
          values={(selectedRows && selectedRows.size > 0 ? [...selectedRows] : Array.from({ length: totalRows }, (_, i) => i)).map(
            (row) => valueAt(row, active.column),
          )}
          scoped={(selectedRows?.size ?? 0) > 0}
          onClose={() => setActive(null)}
        />
      )}
      {headerMenu && (
        <ContextMenu x={headerMenu.x} y={headerMenu.y} items={headerMenu.items} onClose={() => setHeaderMenu(null)} />
      )}
    </div>
  );
}

/**
 * What the active column adds up to — over the selected rows when there are any, every row on the
 * page otherwise. Numbers get sum, average and the extremes; text gets the extremes alphabetically.
 * Each figure copies itself on click, which is what a figure in a footer is usually wanted for.
 */
function SummaryBar({
  column,
  values,
  scoped,
  onClose,
}: {
  column: string;
  values: (string | null)[];
  scoped: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const summary = useMemo(() => summarize(values), [values]);
  const figures: [string, string | number | null][] = [
    [t("db.grid.count"), summary.count],
    [t("db.grid.nulls"), summary.nulls],
    [t("db.grid.distinct"), summary.distinct],
    [t("db.grid.sum"), summary.sum],
    [t("db.grid.avg"), summary.avg],
    [t("db.grid.min"), summary.min],
    [t("db.grid.max"), summary.max],
  ];
  return (
    <div className="flex shrink-0 items-center gap-3 overflow-x-auto border-t border-[var(--cf-border)] px-2 py-[3px] text-[11px] text-[var(--cf-text-muted)]">
      <span className="shrink-0 font-semibold text-[var(--cf-text)]" title={scoped ? t("db.grid.overSelection") : t("db.grid.overPage")}>
        {column}
        {scoped ? " ·" : ""}
        {scoped && <span className="ml-1 font-normal text-[var(--cf-text-muted)]">{t("db.grid.selection")}</span>}
      </span>
      {figures
        .filter(([, value]) => value !== null)
        .map(([label, value]) => (
          <button
            key={label}
            type="button"
            onClick={() => void navigator.clipboard.writeText(String(value))}
            title={t("db.copy")}
            className="flex shrink-0 items-center gap-1 rounded px-1 hover:bg-[var(--cf-hover)]"
          >
            <span>{label}</span>
            <span className="max-w-[180px] truncate font-mono tabular-nums text-[var(--cf-text)]">{String(value)}</span>
          </button>
        ))}
      <button type="button" onClick={onClose} title={t("common.close")} className="ml-auto shrink-0 hover:text-[var(--cf-text)]">
        <X size={11} />
      </button>
    </div>
  );
}

/** Long values are shown as one line: a newline inside a 26px row would be invisible anyway, and
 * seeing `\n` is how you know it's there. */
export function preview(value: string): string {
  const flat = value.replace(/\n/g, "\\n").replace(/\t/g, "\\t");
  return flat.length > CELL_PREVIEW_LIMIT ? `${flat.slice(0, CELL_PREVIEW_LIMIT)}…` : flat;
}

/**
 * The in-cell editor.
 *
 * `⌘⌫` sets NULL — it has to be reachable, because "clear this cell" and "set this cell to NULL" are
 * different edits and a text box can only express the first. Escape cancels, Enter commits, and blur
 * commits too, since clicking another cell is a natural way to mean "done".
 */
export function CellEditor({
  value,
  onCommit,
  onCancel,
}: {
  value: string | null;
  onCommit: (value: string | null) => void;
  onCancel: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(value ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // ⌘⌫ commits NULL — the one value a text box cannot type. A registered command (`db.setNull`), so
  // it can be rebound; only while this editor has the focus, which leaves ⌘⌫ to every other field.
  useShortcutHandlers(
    {
      "db.setNull": () => {
        if (document.activeElement !== inputRef.current) return false;
        onCommit(null);
      },
    },
    { root: inputRef },
  );

  return (
    <input
      ref={inputRef}
      value={draft}
      title={t("db.cellEditorHint")}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit(draft);
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      className="h-full w-full min-w-0 border-0 bg-[var(--cf-field)] px-0 font-mono text-[12px] text-[var(--cf-text)] outline-none ring-1 ring-inset ring-[var(--cf-accent)]"
    />
  );
}

