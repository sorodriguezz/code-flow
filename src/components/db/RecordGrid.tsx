import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Copy, ExternalLink, Eye, EyeOff, Maximize2, Pin, PinOff } from "lucide-react";
import {
  CELL_ACTION,
  CellEditor,
  MIN_COLUMN_WIDTH,
  preview,
  referenceLabel,
  type ResultGridProps,
} from "./ResultGrid";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import {
  arrangeColumns,
  EMPTY_LAYOUT,
  moveColumn,
  toggleHidden,
  togglePinned,
  type ColumnLayout,
} from "../../lib/db/gridColumns";
import { useDbModalStore } from "../../state/dbModalStore";
import { fieldFacts, recordModel } from "../../lib/db/engineModel";
import { useT } from "../../state/languageStore";
import { useFrameThrottle } from "../../lib/frameThrottle";
import { isModClick } from "../../lib/keys";

/**
 * The same result, read down the page instead of across it.
 *
 * A grid is the right shape for scanning many rows of a few columns and the wrong one for reading a
 * single row of forty — which is most of what a real table looks like. Here the axes are swapped:
 * the field names run down the left, one column per record runs across, and a record is read the way
 * a form is. Comparing two of them is looking at two adjacent columns rather than dragging a
 * horizontal scrollbar and holding the first one in your head.
 *
 * It takes the *same props* as [`ResultGrid`], deliberately — editing, staged changes, deleted rows,
 * selection, foreign keys and the cell expander all behave identically, because this is a way of
 * looking at the data and not a different feature. The panel switches between the two and nothing
 * else changes.
 *
 * The windowing runs the other way round for the same reason it exists at all: it is the *records*
 * that number in the hundreds here, so the horizontal axis is what gets sliced.
 */

const FIELD_HEIGHT = 24;
const HEADER_HEIGHT = 26;
const DEFAULT_FIELD_WIDTH = 170;
const DEFAULT_RECORD_WIDTH = 260;
/** Records rendered either side of the viewport, so a fast sideways scroll doesn't flash gaps. */
const OVERSCAN = 4;

export function RecordGrid({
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
  primaryKeys,
  foreignKeys,
  onFollowForeignKey,
  bottomInset = 0,
  fieldWidth: fieldWidthProp,
  onFieldWidth,
  recordWidth: recordWidthProp,
  onRecordWidth,
  columnLayout,
  onColumnLayout,
}: ResultGridProps) {
  const t = useT();
  const model = recordModel(engine);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const onScrollLeft = useFrameThrottle(setScrollLeft);
  const [viewportWidth, setViewportWidth] = useState(800);
  // Controlled when the caller supplies them, self-managed otherwise: this grid is also used from
  // modals with no tab to hang a width on, and `null` from a tab that has never been dragged means
  // the same thing as "no prop" — take the default.
  const [localFieldWidth, setLocalFieldWidth] = useState(DEFAULT_FIELD_WIDTH);
  const [localRecordWidth, setLocalRecordWidth] = useState(DEFAULT_RECORD_WIDTH);
  const fieldWidth = fieldWidthProp ?? localFieldWidth;
  const recordWidth = recordWidthProp ?? localRecordWidth;
  const applyFieldWidth = onFieldWidth ?? setLocalFieldWidth;
  const applyRecordWidth = onRecordWidth ?? setLocalRecordWidth;
  const [editing, setEditing] = useState<{ row: number; column: string } | null>(null);
  const openModal = useDbModalStore((s) => s.openDbModal);
  // The same column layout the grid keeps (hidden, pinned, moved), so a field hidden or moved in
  // one view is hidden or moved in the other — read down the page here: pinned fields go to the top.
  const [localLayout, setLocalLayout] = useState<ColumnLayout>(EMPTY_LAYOUT);
  const layout = columnLayout ?? localLayout;
  const applyLayout = (next: ColumnLayout) => (onColumnLayout ? onColumnLayout(next) : setLocalLayout(next));
  const [fieldMenu, setFieldMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const names = useMemo(() => columns.map((column) => column.name), [columns]);
  const fieldOrder = useMemo(() => {
    const { pinned, rest } = arrangeColumns(names, layout);
    return [...pinned, ...rest];
  }, [names, layout]);
  const sweep = useRecordSweep({ scrollRef, fieldWidth, recordWidth, count: rows.length, onSelectRange });

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setViewportWidth(element.clientWidth));
    observer.observe(element);
    setViewportWidth(element.clientWidth);
    return () => observer.disconnect();
  }, []);

  // A new result invalidates the scroll position, exactly as it does in the grid: record 90 of the
  // last page is nowhere in this one.
  useEffect(() => {
    scrollRef.current?.scrollTo({ left: 0 });
    setScrollLeft(0);
    setEditing(null);
  }, [columns, rows]);

  const total = rows.length + insertedRows.length;
  const first = Math.max(0, Math.floor(scrollLeft / recordWidth) - OVERSCAN);
  const last = Math.min(total, Math.ceil((scrollLeft + viewportWidth) / recordWidth) + OVERSCAN);
  const visible = useMemo(
    () => Array.from({ length: Math.max(0, last - first) }, (_, index) => first + index),
    [first, last],
  );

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
    if (row >= rows.length) onEditInserted?.({ row: row - rows.length, column, value: raw });
    else onEdit?.({ row, column, value: raw });
    setEditing(null);
  };

  /** Right-click on a field name: the grid's column menu, turned on its side (user report,
   * 2026-11-19: in «Fichas» the right-click lost «copiar nombre» and the rest). */
  const fieldMenuFor = (columnIndex: number): MenuItem[] => {
    const name = columns[columnIndex].name;
    const isPinned = layout.pinned.includes(name);
    const hiddenCount = layout.hidden.filter((entry) => names.includes(entry)).length;
    return [
      { label: t("db.grid.hideColumn"), icon: EyeOff, onClick: () => applyLayout(toggleHidden(layout, name)) },
      {
        label: isPinned ? t("db.grid.unpinColumn") : t("db.grid.pinTop"),
        icon: isPinned ? PinOff : Pin,
        onClick: () => applyLayout(togglePinned(layout, name)),
      },
      ...(!isPinned
        ? [
            { label: t("db.grid.moveUp"), icon: ArrowUp, onClick: () => applyLayout(moveColumn(names, layout, name, -1)) },
            { label: t("db.grid.moveDown"), icon: ArrowDown, onClick: () => applyLayout(moveColumn(names, layout, name, 1)) },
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

  /** The gap standing in for the records scrolled off to the left, so the visible ones land in the
   * right place without every one of them being rendered. */
  const leadingGap = first * recordWidth;

  return (
    // `isolate` for the same reason as in the row view: the pinned field column and the record
    // headers are layered against each other, and that ordering has no business outranking the
    // chrome around the panel.
    //
    // Focusable and scoped like `ResultGrid`'s root, so the grid's keys (⌘C, ⌥←/→, ⌘⌫) work here too.
    <div
      ref={scrollRef}
      tabIndex={-1}
      data-shortcut-scope="db.grid"
      className="isolate h-full min-h-0 overflow-auto outline-none"
      // Coalesced to one write per painted frame — `scrollLeft` decides which record columns are
      // rendered, so a horizontal fling was costing several discarded renders per frame.
      onScroll={(e) => onScrollLeft(e.currentTarget.scrollLeft)}
      onPointerMove={sweep.move}
      onPointerUp={sweep.end}
      onPointerCancel={sweep.end}
    >
      <div style={{ width: fieldWidth + total * recordWidth, minWidth: "100%" }}>
        {/* The record headers, pinned to the top. */}
        <div
          className="sticky top-0 z-20 flex bg-[var(--cf-surface)]"
          style={{ height: HEADER_HEIGHT }}
        >
          <div
            className="sticky left-0 z-30 flex shrink-0 items-center border-b border-r border-[var(--cf-border)] bg-[var(--cf-surface)] px-2 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--cf-text-muted)]"
            style={{ width: fieldWidth }}
          >
            {t("db.field")}
            <Resizer width={fieldWidth} onChange={applyFieldWidth} />
          </div>
          <div style={{ width: leadingGap }} className="shrink-0" />
          {visible.map((row) => {
            const inserted = row >= rows.length;
            const selected = !inserted && (selectedRows?.has(row) ?? false);
            return (
              <div
                key={row}
                onContextMenu={(e) => {
                  // Claimed before the menu is decided, so the record strip cannot fall through to
                  // the webview's own menu either. A locally appended record still has no row menu
                  // — it is not in the database yet, so "copy this record" and "delete it" have
                  // nothing to act on — but "no menu" and "the browser's menu" are different
                  // answers, and only the first one is ours to give.
                  e.preventDefault();
                  if (!onRowContextMenu || inserted) return;
                  onRowContextMenu(row, e);
                }}
                onPointerDown={(e) => {
                  if (inserted || !onSelectRow || e.button !== 0) return;
                  onSelectRow(row, { range: e.shiftKey, toggle: isModClick(e) });
                  // The sweep cancels the press's default, focus included — see `ResultGrid`.
                  if (!scrollRef.current?.contains(document.activeElement)) {
                    scrollRef.current?.focus({ preventScroll: true });
                  }
                  if (!e.shiftKey) sweep.start(e, row, isModClick(e));
                }}
                title={inserted ? t("db.discardRow") : t("db.selectRowHint")}
                style={{ width: recordWidth }}
                className={`relative flex shrink-0 select-none items-center gap-1 border-b border-r border-[var(--cf-border)] px-2 text-[11px] ${
                  inserted
                    ? "bg-[color-mix(in_oklab,var(--cf-success)_18%,var(--cf-surface))] text-[var(--cf-text)]"
                    : selected
                      ? "bg-[color-mix(in_oklab,var(--cf-accent)_22%,var(--cf-surface))] font-semibold text-[var(--cf-text)]"
                      : "text-[var(--cf-text-muted)] hover:text-[var(--cf-text)]"
                } ${onSelectRow && !inserted ? "cursor-pointer" : ""}`}
              >
                <span className="min-w-0 flex-1 truncate tabular-nums">
                  {inserted ? t("db.newRecord") : t("db.recordN", { n: String(row + 1) })}
                </span>
                {inserted && onRemoveInserted && (
                  <button
                    onClick={() => onRemoveInserted(row - rows.length)}
                    title={t("db.discardRow")}
                    className="shrink-0 text-[var(--cf-danger)] hover:underline"
                  >
                    ✕
                  </button>
                )}
                <Resizer width={recordWidth} onChange={applyRecordWidth} />
              </div>
            );
          })}
        </div>

        {/* One flow row per field. The name cell is `sticky left-0`, which is what keeps the labels
            on screen however far right the records are scrolled. */}
        {fieldOrder.map((columnIndex) => {
          const column = columns[columnIndex];
          const facts = fieldFacts(model, column, { primaryKeys, foreignKeys });
          return (
          <div key={`${column.name}-${columnIndex}`} className="flex" style={{ height: FIELD_HEIGHT }}>
            <div
              className="sticky left-0 z-10 flex shrink-0 items-center gap-1 border-b border-r border-[var(--cf-border)] bg-[var(--cf-surface)] px-2"
              style={{ width: fieldWidth }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setFieldMenu({ x: e.clientX, y: e.clientY, items: fieldMenuFor(columnIndex) });
              }}
            >
              <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--cf-text)]">
                {column.name}
              </span>
              {facts.identity && model.identity && (
                <span
                  title={t(model.identity.label)}
                  className="shrink-0 text-[10.5px] font-bold text-[var(--cf-accent)]"
                >
                  {model.identity.badge}
                </span>
              )}
              {/* The type shares this line: there is no second line to give it here, and a record of
                  forty fields would be twice as tall for no more meaning. */}
              {facts.type && (
                <span
                  title={facts.typeFromRecord ? t("db.typeFromRecord") : undefined}
                  className={`max-w-[42%] shrink-0 truncate text-[10.5px] text-[var(--cf-text-muted)] ${
                    facts.typeFromRecord ? "italic" : ""
                  }`}
                >
                  {facts.type}
                </span>
              )}
              {facts.reference && onFollowForeignKey && (
                <button
                  type="button"
                  onClick={() => onFollowForeignKey(facts.reference!, null)}
                  title={t("db.openReferencedTable", {
                    table: referenceLabel(facts.reference),
                  })}
                  className="shrink-0 text-[var(--cf-text-muted)] hover:text-[var(--cf-accent)]"
                >
                  <ExternalLink size={10} />
                </button>
              )}
            </div>
            <div style={{ width: leadingGap }} className="shrink-0" />
            {visible.map((row) => {
              const inserted = row >= rows.length;
              const deleted = deletedRows?.has(row) ?? false;
              const selected = !inserted && (selectedRows?.has(row) ?? false);
              const value = valueAt(row, columnIndex);
              const isChanged = inserted || (changed?.has(`${row}:${column.name}`) ?? false);
              const isEditing = editing?.row === row && editing.column === column.name;
              const editable = inserted ? Boolean(onEditInserted) : Boolean(onEdit);
              return (
                <div
                  key={row}
                  onContextMenu={(e) => {
                    // The same claim as `ResultGrid`'s, and for the same reason — see the comment
                    // there. The record layout transposes the grid, so the element under the
                    // pointer is a different one, but a cell being edited is the same `<input>`
                    // and the guard treats it the same way.
                    e.preventDefault();
                    if (!onCellContextMenu) return;
                    e.stopPropagation();
                    onCellContextMenu(row, column.name, e);
                  }}
                  onDoubleClick={() => editable && setEditing({ row, column: column.name })}
                  onClick={(e) => {
                    if (!facts.reference || !onFollowForeignKey || !isModClick(e)) return;
                    e.preventDefault();
                    onFollowForeignKey(facts.reference, value);
                  }}
                  style={{ width: recordWidth }}
                  className={`group/cell flex shrink-0 items-center border-b border-r border-[var(--cf-border)] px-2 ${
                    isChanged && !inserted
                      ? "bg-[var(--cf-warning)]/[0.12]"
                      : inserted
                        ? "bg-[var(--cf-success)]/[0.07]"
                        : selected
                          ? "bg-[color-mix(in_oklab,var(--cf-accent)_10%,transparent)]"
                          : ""
                  } ${deleted ? "line-through opacity-60" : ""}`}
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
                      {/* Offered on every value, for the reason spelled out in `ResultGrid`: the
                          column's width decides what is readable, not the value's length. */}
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
                      {facts.reference && onFollowForeignKey && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onFollowForeignKey(facts.reference!, value);
                          }}
                          title={t("db.followForeignKey", {
                            table: referenceLabel(facts.reference),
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
            })}
          </div>
          );
        })}
        {/* Room past the last field for the selection bar — see `bottomInset` in `ResultGrid`. */}
        {bottomInset > 0 && <div aria-hidden style={{ height: bottomInset }} />}
      </div>
      {fieldMenu && (
        <ContextMenu x={fieldMenu.x} y={fieldMenu.y} items={fieldMenu.items} onClose={() => setFieldMenu(null)} />
      )}
    </div>
  );
}

/**
 * Press-and-drag record selection, the sideways twin of the grid's `useRowSweep`.
 *
 * Same reasoning, one axis over: records are windowed here, so the sweep converts the pointer's x
 * into a record index rather than waiting for events from headers that may not be rendered — and
 * the whole drag runs off one animation frame loop, so a move costs a ref write and the selection
 * updates once per frame instead of once per pointer event.
 */
function useRecordSweep({
  scrollRef,
  fieldWidth,
  recordWidth,
  count,
  onSelectRange,
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>;
  fieldWidth: number;
  recordWidth: number;
  count: number;
  onSelectRange?: (from: number, to: number, additive: boolean) => void;
}) {
  const state = useRef<{
    anchor: number;
    additive: boolean;
    clientX: number;
    last: number;
    time: number;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const latest = useRef({ fieldWidth, recordWidth, count, onSelectRange });
  latest.current = { fieldWidth, recordWidth, count, onSelectRange };

  const stop = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };

  useEffect(() => stop, []);

  const tick = (now: number) => {
    const current = state.current;
    const element = scrollRef.current;
    if (!current || !element) {
      frame.current = null;
      return;
    }
    const elapsed = Math.min(64, current.time === 0 ? 16 : now - current.time);
    current.time = now;

    const box = element.getBoundingClientRect();
    const before = box.left + latest.current.fieldWidth - current.clientX;
    const after = current.clientX - box.right;
    const past = before > 0 ? -before : after > 0 ? after : 0;
    if (past !== 0) {
      // Faster than the vertical sweep's, because a record is ten times as wide as a row is tall
      // and the same speed in pixels would feel like wading.
      const speed = Math.sign(past) * Math.min(4000, 400 + Math.abs(past) * 30);
      element.scrollLeft += (speed * elapsed) / 1000;
    }

    const x = current.clientX - box.left + element.scrollLeft - latest.current.fieldWidth;
    const record = Math.min(
      latest.current.count - 1,
      Math.max(0, Math.floor(x / latest.current.recordWidth)),
    );
    if (record !== current.last) {
      current.last = record;
      latest.current.onSelectRange?.(current.anchor, record, current.additive);
    }
    frame.current = requestAnimationFrame(tick);
  };

  return {
    start: (e: React.PointerEvent, record: number, additive: boolean) => {
      if (!onSelectRange) return;
      e.preventDefault();
      // On the scroll container, not the header that was pressed: that header unmounts as soon as
      // the sweep scrolls it out of the window, and capture would die with it.
      scrollRef.current?.setPointerCapture?.(e.pointerId);
      state.current = { anchor: record, additive, clientX: e.clientX, last: record, time: 0 };
      stop();
      frame.current = requestAnimationFrame(tick);
    },
    move: (e: React.PointerEvent) => {
      if (state.current) state.current.clientX = e.clientX;
    },
    end: () => {
      state.current = null;
      stop();
    },
  };
}

/** The seam on the right of a header, dragged to resize. Invisible until hovered, like the grid's. */
function Resizer({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  return (
    <div
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (!start.current) return;
        onChange(Math.max(MIN_COLUMN_WIDTH, start.current.width + (e.clientX - start.current.x)));
      }}
      onPointerUp={() => {
        start.current = null;
      }}
      className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-[var(--cf-accent)]/40"
    />
  );
}
