/**
 * Magnetic guides, as Figma's: a box being moved (or an edge being dragged) is pulled onto the edges
 * and centres of its frame and of the nodes beside it when it comes within a few pixels of one, and
 * a guide is drawn where it lined up. Everything here is in the same units (the canvas world's
 * design pixels); the caller turns its threshold into them.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A line drawn where two boxes lined up: vertical (`x`) or horizontal (`y`), from one end to the other. */
export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}

const xs = (r: Rect) => [r.x, r.x + r.w / 2, r.x + r.w];
const ys = (r: Rect) => [r.y, r.y + r.h / 2, r.y + r.h];

/** The smallest pull of `lines` onto a line of `targets`, within `threshold`. */
function closest(lines: number[], targets: Rect[], along: (r: Rect) => number[], threshold: number): { delta: number; at: number } | null {
  let best: { delta: number; at: number } | null = null;
  for (const t of targets)
    for (const c of along(t))
      for (const m of lines) {
        const delta = c - m;
        if (Math.abs(delta) <= threshold && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, at: c };
      }
  return best;
}

/** The guides for a box once placed: every line of it that sits on a line of a target. */
function guidesFor(box: Rect, targets: Rect[], axes: { x: boolean; y: boolean }): Guide[] {
  const out: Guide[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  for (const t of targets) {
    if (axes.x)
      for (const c of xs(t))
        if (xs(box).some((m) => near(m, c))) out.push({ axis: "x", at: c, from: Math.min(box.y, t.y), to: Math.max(box.y + box.h, t.y + t.h) });
    if (axes.y)
      for (const c of ys(t))
        if (ys(box).some((m) => near(m, c))) out.push({ axis: "y", at: c, from: Math.min(box.x, t.x), to: Math.max(box.x + box.w, t.x + t.w) });
  }
  return out;
}

/** A moved box pulled onto the targets: how much more to move it, and the guides to draw. */
export function snapMove(box: Rect, targets: Rect[], threshold: number): { dx: number; dy: number; guides: Guide[] } {
  const sx = closest(xs(box), targets, xs, threshold);
  const sy = closest(ys(box), targets, ys, threshold);
  const dx = sx?.delta ?? 0;
  const dy = sy?.delta ?? 0;
  const placed = { ...box, x: box.x + dx, y: box.y + dy };
  return { dx, dy, guides: guidesFor(placed, targets, { x: !!sx, y: !!sy }) };
}

/**
 * A box being resized: the edges being dragged (`right`/`left`, `bottom`/`top`) pulled onto the
 * targets. Answers how much to add to each dragged edge, and the guides.
 */
export function snapResize(box: Rect, targets: Rect[], threshold: number, edges: { x?: "left" | "right"; y?: "top" | "bottom" }): { dx: number; dy: number; guides: Guide[] } {
  const sx = edges.x ? closest([edges.x === "left" ? box.x : box.x + box.w], targets, xs, threshold) : null;
  const sy = edges.y ? closest([edges.y === "top" ? box.y : box.y + box.h], targets, ys, threshold) : null;
  const dx = sx?.delta ?? 0;
  const dy = sy?.delta ?? 0;
  const placed = {
    x: edges.x === "left" ? box.x + dx : box.x,
    y: edges.y === "top" ? box.y + dy : box.y,
    w: box.w + (edges.x === "left" ? -dx : edges.x === "right" ? dx : 0),
    h: box.h + (edges.y === "top" ? -dy : edges.y === "bottom" ? dy : 0),
  };
  return { dx, dy, guides: guidesFor(placed, targets, { x: !!sx, y: !!sy }) };
}

/** Whether two boxes overlap — what a selection rectangle catches. */
export function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
