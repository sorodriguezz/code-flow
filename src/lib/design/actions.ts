/**
 * The edits behind the right-click menu and the keys that mirror it (copy, paste, duplicate, layer
 * order, group, ungroup), as `DesignOp`s built from the document — no DOM, so they are tested here
 * and the canvas and the layers list share them.
 *
 * Copies get fresh ids before they go out, so the caller knows what to select afterwards; a free
 * copy lands 16 px down and right of where it was, so it is seen rather than hidden under the
 * original.
 */
import type { DesignDoc, DesignNode, DesignOp, DesignScreen, StyleMap } from "../../types/design";
import { findInDoc, findNode, newNodeId, parentOf } from "./tree";
import { isAutoLayout, numberOf } from "./tools";

/** How far a copy of a free node lands from where its original is. */
export const PASTE_OFFSET = 16;

/** The layout at a width: the base with that width's override over it. */
function layoutAt(node: DesignNode, bp: number | undefined): StyleMap {
  return { ...(node.layout ?? {}), ...(bp ? (node.overrides?.[String(bp)]?.layout ?? {}) : {}) };
}

/** A copy with new ids all the way down. */
export function withFreshIds(node: DesignNode): DesignNode {
  return { ...structuredClone(node), id: newNodeId(), children: node.children?.map(withFreshIds) };
}

/** Free (`position: absolute`) at the base width. */
const free = (n: DesignNode) => n.layout?.position === "absolute";

/** The nodes of `ids` that can be edited as nodes: in a screen or component, not a root. A node inside another selected one is left out, so it is not copied or moved twice. */
export function editable(doc: DesignDoc, ids: string[]): { node: DesignNode; parent: DesignNode; root: DesignNode; screen: DesignScreen | null }[] {
  const out: { node: DesignNode; parent: DesignNode; root: DesignNode; screen: DesignScreen | null }[] = [];
  const nodes = ids.map((id) => findInDoc(doc, id)?.node).filter((n): n is DesignNode => !!n);
  for (const id of ids) {
    const found = findInDoc(doc, id);
    const root = found?.screen?.root ?? found?.component?.root;
    if (!found || !root || root.id === id) continue;
    if (nodes.some((n) => n.id !== id && n.id !== root.id && findNode(n, id))) continue;
    const parent = parentOf(root, id);
    if (parent) out.push({ node: found.node, parent, root, screen: found.screen });
  }
  return out;
}

/** A copy for `parent`: fresh ids; free copies move by the offset, or join the flow of an auto-layout frame. */
function copyFor(node: DesignNode, parent: DesignNode, root: DesignNode, offset: boolean): DesignNode {
  const copy = withFreshIds(node);
  const layout: StyleMap = { ...(copy.layout ?? {}) };
  if (isAutoLayout(parent) && parent.id !== root.id) {
    delete layout.position;
    delete layout.x;
    delete layout.y;
  } else if (free(copy) && offset) {
    layout.x = numberOf(layout.x) + PASTE_OFFSET;
    layout.y = numberOf(layout.y) + PASTE_OFFSET;
  }
  copy.layout = layout;
  return copy;
}

/**
 * Copies of `nodes` put by `target`: inside it when it is a screen's root or a frame with auto
 * layout (at its end), otherwise right after it in its frame — a rectangle is a frame too, and
 * pasting into the shape you had selected would hide the copy in it. The ids the copies got, in order.
 */
export function pasteOps(doc: DesignDoc, nodes: DesignNode[], target: string | null, opts: { offset: boolean }): { ops: DesignOp[]; ids: string[] } | null {
  if (!target || nodes.length === 0) return null;
  const found = findInDoc(doc, target);
  const root = found?.screen?.root ?? found?.component?.root;
  if (!found || !root) return null;
  const inside = found.node.id === root.id || (found.node.type === "frame" && isAutoLayout(found.node));
  const parent = inside ? found.node : parentOf(root, target);
  if (!parent) return null;
  const index = parent === found.node ? (parent.children?.length ?? 0) : (parent.children ?? []).findIndex((c) => c.id === target) + 1;
  const copies = nodes.map((n) => copyFor(n, parent, root, opts.offset));
  return { ops: copies.map((node, i) => ({ op: "add_node", parent: parent.id, index: index + i, node })), ids: copies.map((c) => c.id) };
}

/** Each selected node copied right after itself, in the same frame. */
export function duplicateOps(doc: DesignDoc, ids: string[]): { ops: DesignOp[]; ids: string[] } {
  const ops: DesignOp[] = [];
  const out: string[] = [];
  // From the last to the first, so each index still points where it did when it is applied.
  for (const { node, parent, root } of byPlace(editable(doc, ids)).reverse()) {
    const copy = copyFor(node, parent, root, true);
    ops.push({ op: "add_node", parent: parent.id, index: (parent.children ?? []).findIndex((c) => c.id === node.id) + 1, node: copy });
    out.push(copy.id);
  }
  return { ops, ids: out };
}

/** In the order they sit in their frames. */
function byPlace<T extends { node: DesignNode; parent: DesignNode }>(items: T[]): T[] {
  return [...items].sort((a, b) => (a.parent.id === b.parent.id ? (a.parent.children ?? []).indexOf(a.node) - (b.parent.children ?? []).indexOf(b.node) : 0));
}

export type Order = "front" | "forward" | "backward" | "back";

/**
 * Layer order: later in a frame is drawn over what comes before (and, in a flow, comes after it).
 * The index is counted after the node leaves its place, as `move_node` counts it.
 */
export function orderOps(doc: DesignDoc, ids: string[], to: Order): DesignOp[] {
  const ops: DesignOp[] = [];
  // Toward the end, the last goes first; toward the start, the first: a run of selected layers keeps its order.
  const items = byPlace(editable(doc, ids));
  for (const { node, parent } of to === "front" || to === "backward" ? items : items.reverse()) {
    const n = parent.children?.length ?? 0;
    const at = (parent.children ?? []).findIndex((c) => c.id === node.id);
    const index = to === "front" ? n - 1 : to === "back" ? 0 : to === "forward" ? Math.min(n - 1, at + 1) : Math.max(0, at - 1);
    if (index !== at) ops.push({ op: "move_node", id: node.id, parent: parent.id, index });
  }
  return ops;
}

/** Whether the layer can move that way (for greying out a menu entry). */
export function canOrder(doc: DesignDoc, ids: string[], to: Order): boolean {
  return orderOps(doc, ids, to).length > 0;
}

/**
 * The selection put in a new frame, where the first of them was. Free nodes keep their place on
 * the screen: the frame is their bounding box and they are placed inside it. Nodes in a flow go
 * into a column frame in their order. All of them must share one parent.
 */
export function groupOps(doc: DesignDoc, ids: string[], bp: number | undefined, name: string, sizeOf: (id: string) => { w: number; h: number } | null): { ops: DesignOp[]; id: string } | null {
  const items = editable(doc, ids);
  if (items.length === 0) return null;
  const parent = items[0].parent;
  if (items.some((i) => i.parent.id !== parent.id)) return null;
  const kids = parent.children ?? [];
  items.sort((a, b) => kids.indexOf(a.node) - kids.indexOf(b.node));
  const index = kids.indexOf(items[0].node);
  const id = newNodeId();
  const allFree = items.every((i) => layoutAt(i.node, bp).position === "absolute");
  const ops: DesignOp[] = [];
  if (allFree) {
    const boxes = items.map((i) => {
      const l = layoutAt(i.node, bp);
      const size = sizeOf(i.node.id);
      return { id: i.node.id, x: numberOf(l.x), y: numberOf(l.y), w: typeof l.width === "number" ? l.width : (size?.w ?? 0), h: typeof l.height === "number" ? l.height : (size?.h ?? 0) };
    });
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - x;
    const h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
    ops.push({ op: "add_node", parent: parent.id, index, node: { id, type: "frame", name, layout: { position: "absolute", x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) } } });
    boxes.forEach((b, i) => {
      ops.push({ op: "move_node", id: b.id, parent: id, index: i });
      ops.push({ op: "update_node", id: b.id, breakpoint: bp, layout: { x: Math.round(b.x - x), y: Math.round(b.y - y) } });
    });
  } else {
    ops.push({ op: "add_node", parent: parent.id, index, node: { id, type: "frame", name, layout: { display: "flex", direction: "column", gap: "{spacing.sm}" } } });
    items.forEach((i, k) => ops.push({ op: "move_node", id: i.node.id, parent: id, index: k }));
  }
  return { ops, id };
}

/** A frame's children put where the frame was, the frame removed. Free children keep their place on the screen. */
export function ungroupOps(doc: DesignDoc, frameId: string, bp: number | undefined): { ops: DesignOp[]; ids: string[] } | null {
  const [item] = editable(doc, [frameId]);
  if (!item || item.node.type !== "frame" || !item.node.children?.length) return null;
  const { node, parent } = item;
  const at = (parent.children ?? []).findIndex((c) => c.id === node.id);
  const frame = layoutAt(node, bp);
  const frameFree = frame.position === "absolute";
  const parentFlow = isAutoLayout(parent) && parent.id !== item.root.id;
  const ops: DesignOp[] = [];
  const ids: string[] = [];
  (node.children ?? []).forEach((c, i) => {
    ops.push({ op: "move_node", id: c.id, parent: parent.id, index: at + i });
    const l = layoutAt(c, bp);
    if (parentFlow) {
      if (l.position === "absolute") ops.push({ op: "update_node", id: c.id, breakpoint: bp, layout: { position: null, x: null, y: null } });
    } else if (l.position === "absolute" && frameFree) {
      ops.push({ op: "update_node", id: c.id, breakpoint: bp, layout: { x: numberOf(l.x) + numberOf(frame.x), y: numberOf(l.y) + numberOf(frame.y) } });
    }
    ids.push(c.id);
  });
  ops.push({ op: "remove_node", id: node.id });
  return { ops, ids };
}

/** A whole screen copied, placed by the backend beside the others. */
export function duplicateScreenOp(doc: DesignDoc, screenId: string, name: string): DesignOp | null {
  const page = doc.pages.find((p) => p.screens.some((s) => s.id === screenId));
  const screen = page?.screens.find((s) => s.id === screenId);
  if (!page || !screen) return null;
  const index = page.screens.indexOf(screen) + 1;
  return { op: "add_screen", page: page.id, index, screen: { ...structuredClone(screen), id: newNodeId("screen"), name, x: 0, y: 0, root: withFreshIds(screen.root) } };
}
