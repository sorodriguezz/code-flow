import { useEffect, useRef, useState, type ReactNode } from "react";
import { beginEdgeResize } from "../../lib/useEdgeSlide";
import type { PaneLeaf, PaneNode } from "../../lib/bench/layout";
import { clampRatio } from "../../lib/bench/layout";

/**
 * Draws a tab's pane tree, with a draggable divider at every split.
 *
 * **Nested flex, one element per node**, rather than absolute rectangles computed from the tree.
 * Percentages compose on their own down the nesting, so a divider only ever has to know about the
 * one box it divides — which is what keeps a two-level arrangement (one pane left, two stacked
 * right) from needing any geometry at all.
 *
 * **The drag never reaches React until it is let go.** Ratios live in the store, and the store
 * persists every write to SQLite; a drag that wrote through on every pointermove would be sixty
 * round trips a second. Keeping the live ratio in component state avoided the round trips but still
 * rendered every pane under the split on each pointer event, with a layout read apiece. So the
 * divider writes the first half's `flex-basis` straight onto its element, once per frame, against
 * the box it measured when the drag began, and commits once on release: `onResize` is called
 * exactly once per gesture. The terminals under it fit once too, when the divider lands.
 */
export function PaneTree({
  node,
  path,
  onResize,
  renderPane,
}: {
  node: PaneNode;
  /** Where this node sits in the tree, as the `a`/`b` turns taken to reach it — the address the
   *  store's `setRatio` walks. The root is `""`. */
  path: string;
  onResize: (path: string, ratio: number) => void;
  /** Given the whole leaf, not just its id: a pane may be a shell or a view, and only the leaf says
   *  which — see `PaneView`. */
  renderPane: (pane: PaneLeaf) => ReactNode;
}) {
  if (node.kind === "leaf") return <>{renderPane(node)}</>;
  return (
    <Split node={node} path={path} onResize={onResize} renderPane={renderPane} />
  );
}

function Split({
  node,
  path,
  onResize,
  renderPane,
}: {
  node: Extract<PaneNode, { kind: "split" }>;
  path: string;
  onResize: (path: string, ratio: number) => void;
  renderPane: (pane: PaneLeaf) => ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef<HTMLDivElement>(null);
  /** Only whether a drag is in flight — what the divider's colour needs. The ratio itself is in `live`. */
  const [dragging, setDragging] = useState(false);
  /** The drag in flight: the box it divides, as measured when it began, and the newest ratio. */
  const live = useRef<{ start: number; span: number; ratio: number; frame: number; land: () => void } | null>(null);
  const row = node.dir === "row";

  const paint = () => {
    const drag = live.current;
    if (!drag) return;
    drag.frame = 0;
    if (firstRef.current) firstRef.current.style.flexBasis = `${drag.ratio * 100}%`;
  };

  const finish = (commit: boolean) => {
    const drag = live.current;
    if (!drag) return;
    live.current = null;
    cancelAnimationFrame(drag.frame);
    if (firstRef.current) firstRef.current.style.flexBasis = `${(commit ? drag.ratio : node.ratio) * 100}%`;
    if (commit && drag.ratio !== node.ratio) onResize(path, drag.ratio);
    setDragging(false);
    drag.land();
  };
  // A split removed mid-drag (its pane closed by a shortcut) must still land the edge it holds.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => () => finishRef.current(false), []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const box = boxRef.current?.getBoundingClientRect();
    const span = box ? (row ? box.width : box.height) : 0;
    if (!box || span < 1) return;
    // Captured, so the drag survives the pointer leaving the divider — which it does immediately,
    // since the divider is four pixels wide and the hand moves faster than that.
    e.currentTarget.setPointerCapture(e.pointerId);
    live.current = { start: row ? box.left : box.top, span, ratio: node.ratio, frame: 0, land: beginEdgeResize() };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = live.current;
    if (!drag) return;
    drag.ratio = clampRatio(((row ? e.clientX : e.clientY) - drag.start) / drag.span);
    if (!drag.frame) drag.frame = requestAnimationFrame(paint);
  };

  const onPointerUp = () => finish(true);

  return (
    <div ref={boxRef} className={`flex min-h-0 min-w-0 flex-1 ${row ? "flex-row" : "flex-col"}`}>
      <div ref={firstRef} style={{ flexBasis: `${node.ratio * 100}%` }} className="flex min-h-0 min-w-0 flex-shrink flex-grow-0">
        <PaneTree node={node.a} path={`${path ? `${path}.` : ""}a`} onResize={onResize} renderPane={renderPane} />
      </div>

      {/* The divider. One pixel of layout drawn in the border colour, with a grab area either side
          that costs none — the same trade `ResizeHandle` makes for the app's panel seams, and the
          same reason: a one-pixel target is unusable, and widening the line itself would put a grey
          band between two terminals. Goes accent while held so the pane edges are legible during
          the drag, when they are the only feedback there is. */}
      <div
        role="separator"
        aria-orientation={row ? "vertical" : "horizontal"}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={`group relative z-10 shrink-0 ${row ? "w-px cursor-col-resize" : "h-px cursor-row-resize"}`}
        style={{ background: dragging ? "var(--cf-accent)" : "var(--cf-border)" }}
      >
        <span
          aria-hidden
          className={`absolute ${row ? "inset-y-0 -left-1 -right-1" : "inset-x-0 -top-1 -bottom-1"}`}
        />
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <PaneTree node={node.b} path={`${path ? `${path}.` : ""}b`} onResize={onResize} renderPane={renderPane} />
      </div>
    </div>
  );
}
