/**
 * The canvas: every screen of the page as an artboard, and the components below them, on an
 * infinite surface. Wheel pans, ⌘/Ctrl + wheel zooms, dragging the background (or with space held)
 * pans.
 *
 * Like Figma:
 * - **Drawing.** With a tool other than «select» (V F R O T, or the toolbar), a drag on a screen
 *   draws the node — a click places it at its default size. Drawn on a screen or in a frame without
 *   auto layout, it stays where it was drawn (free: `position: absolute`, x and y); drawn in a frame
 *   with auto layout, it joins its flow where it was drawn. The tool goes back to «select».
 * - **Moving.** A free node moves with the pointer (⇧ keeps it on one axis); a node in a flow is
 *   reordered — before or after the node it is let go on, or into a frame when let go on the middle
 *   of one, with a line showing where.
 * - **Sizing.** Eight handles around the selected node; on a free node the top and left ones move
 *   its x and y too. The size is shown while dragging.
 * - **Text.** A double click on a text (or a button's label) edits it where it is.
 *
 * A click picks a node (⇧ adds to the selection); dragging a screen's title moves the screen. An
 * edit made at a width other than the screen's own goes to that width's override, as the inspector
 * does. While a proposal is open the canvas shows the document as it would be, outlined in the
 * accent colour, and nothing on it can be changed.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { isModClick, isTypingTarget } from "../../lib/keys";
import { useShortcutHandlers } from "../../lib/shortcutHandlers";
import { isShiftedZero } from "../../lib/shortcutCatalog/docs";
import type { DesignDoc, DesignNode, DesignScreen, StyleMap } from "../../types/design";
import { AiCursor } from "./AiCursor";
import { useDesignStore, useShownDoc } from "../../state/designStore";
import { useT } from "../../state/languageStore";
import { useDesignFonts } from "./useDesignFonts";
import { usesOf } from "../../lib/design/components";
import { asInstanceRoot, tokenVars, screenOfNode, findInDoc, findNode, dropPlacement, parentOf, type DropWhere } from "../../lib/design/tree";
import { defaultSize, isAutoLayout, makeNode, numberOf } from "../../lib/design/tools";
import { intersects, snapMove, snapResize, type Guide } from "../../lib/design/snap";
import { DesignNodeView } from "./DesignRenderer";
import { ContextMenu, type MenuItem } from "../common/ContextMenu";
import { menuTargets, nodeMenu } from "./designActions";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 4;
/** How far the pointer goes before a press becomes a drag. */
const DRAG_PX = 4;
/** How close, in screen pixels, a box has to come to a line to be pulled onto it. */
const SNAP_PX = 6;

type Box = { x: number; y: number; w: number; h: number };

/** The width an edit of this screen goes to: an override when the canvas shows another width. */
function breakpointFor(screen: DesignScreen | null | undefined): number | undefined {
  const bp = useDesignStore.getState().breakpoint;
  return bp && screen && bp !== screen.width ? bp : undefined;
}

/** A node's layout as it is at the width shown: the base with that width's override over it. */
export function layoutAt(node: DesignNode, bp: number | undefined): StyleMap {
  return { ...(node.layout ?? {}), ...(bp ? (node.overrides?.[String(bp)]?.layout ?? {}) : {}) };
}

function listen(move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) {
  const done = (e: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", done);
    up(e);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", done);
}

export function DesignCanvas() {
  const t = useT();
  const doc = useShownDoc();
  const preview = useDesignStore((s) => s.preview);
  const zoom = useDesignStore((s) => s.zoom);
  const pan = useDesignStore((s) => s.pan);
  const selection = useDesignStore((s) => s.selection);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const activeScreen = useDesignStore((s) => s.activeScreen);
  const wireframe = useDesignStore((s) => s.wireframe);
  const dark = useDesignStore((s) => s.dark);
  const tool = useDesignStore((s) => s.tool);
  const editingText = useDesignStore((s) => s.editingText);
  const setView = useDesignStore((s) => s.setView);
  const select = useDesignStore((s) => s.select);
  const setScreen = useDesignStore((s) => s.setScreen);
  const apply = useDesignStore((s) => s.apply);
  const surface = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [space, setSpace] = useState(false);
  const [drag, setDrag] = useState<{ screen: string; dx: number; dy: number } | null>(null);
  /** A node being reordered: where it would land, drawn in the world's coordinates. */
  const [drop, setDrop] = useState<{ box: Box; line: boolean } | null>(null);
  /** A node being drawn, in the world's coordinates, and its size in design pixels. */
  const [rubber, setRubber] = useState<Box | null>(null);
  /** A drag in progress (move, draw, resize): the selection box steps aside. */
  const [busy, setBusy] = useState(false);
  /** Magnetic guides while moving or resizing, in the world's coordinates. */
  const [guides, setGuides] = useState<Guide[]>([]);
  /** The selection rectangle being drawn over the background. */
  const [marquee, setMarquee] = useState<Box | null>(null);
  /** The right-click menu: on a node, what it can do; on a screen's empty area, the screen's. */
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const openMenu = (e: React.MouseEvent, screen: DesignScreen) => {
    e.preventDefault();
    e.stopPropagation();
    if (preview || !doc) return;
    if (useDesignStore.getState().tool !== "select") useDesignStore.getState().setTool("select");
    const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
    const id = el?.dataset.nodeId && findNode(screen.root, el.dataset.nodeId) ? el.dataset.nodeId : screen.root.id;
    setScreen(screen.id);
    const items = nodeMenu(t, menuTargets(id));
    if (items.length) setMenu({ x: e.clientX, y: e.clientY, items });
  };
  const dragged = useRef(false);

  const vars = useMemo(() => (doc ? tokenVars(doc, dark) : {}), [doc, dark]);
  const editingComponent = useDesignStore((s) => s.editingComponent);
  const editComponent = useDesignStore((s) => s.editComponent);
  const editingComp = editingComponent ? (doc?.components.find((c) => c.id === editingComponent) ?? null) : null;
  const editingUses = useMemo(() => {
    if (!doc || !editingComponent) return 0;
    const u = usesOf(doc, editingComponent);
    return u.ids.length + u.inComponents;
  }, [doc, editingComponent]);
  // Opened: the view goes to its artboard, at a size it can be worked on.
  useEffect(() => {
    if (!editingComponent) return;
    const frame = requestAnimationFrame(() => {
      const el = world.current?.querySelector(`[data-component-artboard="${CSS.escape(editingComponent)}"]`) as HTMLElement | null;
      const box = surface.current?.getBoundingClientRect();
      if (!el || !box) return;
      const { zoom: z, pan: p } = useDesignStore.getState();
      const r = el.getBoundingClientRect();
      const w = r.width / z;
      const h = r.height / z;
      const next = Math.max(0.25, Math.min(1.5, (box.width * 0.6) / w, (box.height * 0.6) / h));
      // Where its top-left sits in the world, then placed at the centre of the surface.
      const wx = (r.left - box.left - p.x) / z;
      const wy = (r.top - box.top - p.y) / z;
      setView({ zoom: next, pan: { x: box.width / 2 - (wx + w / 2) * next, y: box.height / 2 - (wy + h / 2) * next } });
    });
    return () => cancelAnimationFrame(frame);
  }, [editingComponent, setView]);
  useDesignFonts(doc);

  // Space held: the next drag pans.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement) && !(e.target instanceof HTMLTextAreaElement)) setSpace(true);
    };
    const up = (e: KeyboardEvent) => e.code === "Space" && setSpace(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  // Wheel: pan, or zoom around the pointer with ⌘/Ctrl (and the trackpad's pinch, which sends ctrlKey).
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { zoom: z, pan: p } = useDesignStore.getState();
      // shortcut-lint-ok: a trackpad pinch arrives as ctrlKey on every platform.
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * Math.exp(-e.deltaY * 0.01)));
        setView({ zoom: next, pan: { x: mx - ((mx - p.x) * next) / z, y: my - ((my - p.y) * next) / z } });
      } else {
        setView({ pan: { x: p.x - e.deltaX, y: p.y - e.deltaY } });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [setView]);

  /**
   * The canvas keys (`canvas.*`, live with this surface focused — it declares `canvas.design`):
   * zoom about the middle of the view, fit everything, and 100 %.
   */
  const zoomAround = (next: number) => {
    const el = surface.current;
    if (!el) return;
    const { zoom: z, pan: p } = useDesignStore.getState();
    const n = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    const mx = el.clientWidth / 2;
    const my = el.clientHeight / 2;
    setView({ zoom: n, pan: { x: mx - ((mx - p.x) * n) / z, y: my - ((my - p.y) * n) / z } });
  };
  const zoomToFit = () => {
    const el = surface.current;
    const w = world.current;
    if (!el || !w) return;
    let box: Box | null = null;
    for (const child of Array.from(w.children)) {
      if (!(child instanceof HTMLElement) || child.tagName === "STYLE") continue;
      const b = toWorld(child.getBoundingClientRect());
      if (b.w <= 0 && b.h <= 0) continue;
      if (!box) {
        box = b;
        continue;
      }
      const x: number = Math.min(box.x, b.x);
      const y: number = Math.min(box.y, b.y);
      box = { x, y, w: Math.max(box.x + box.w, b.x + b.w) - x, h: Math.max(box.y + box.h, b.y + b.h) - y };
    }
    if (!box) return;
    const pad = 48;
    const n = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((el.clientWidth - pad * 2) / Math.max(1, box.w), (el.clientHeight - pad * 2) / Math.max(1, box.h), 1)));
    setView({ zoom: n, pan: { x: (el.clientWidth - box.w * n) / 2 - box.x * n, y: (el.clientHeight - box.h * n) / 2 - box.y * n } });
  };
  useShortcutHandlers(
    {
      "canvas.zoomIn": () => zoomAround(useDesignStore.getState().zoom * 1.25),
      "canvas.zoomOut": () => zoomAround(useDesignStore.getState().zoom / 1.25),
      "canvas.zoomFit": zoomToFit,
      "canvas.zoom100": (event) => {
        if (!isShiftedZero(event)) return false;
        zoomAround(1);
      },
    },
    { root: surface },
  );
  /** A press on the canvas gives it the focus, so its keys (Enter, zoom) have somewhere to land. */
  const focusSurface = (e: RPointerEvent) => {
    const el = surface.current;
    if (!el || isTypingTarget(e.target) || el.contains(document.activeElement)) return;
    el.focus({ preventScroll: true });
  };

  const nodeEl = (id: string) => world.current?.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;

  /** A screen rectangle in the world's coordinates (what the overlays are drawn in). */
  const toWorld = (r: DOMRect | { left: number; top: number; width: number; height: number }): Box => {
    const wr = world.current!.getBoundingClientRect();
    const z = useDesignStore.getState().zoom;
    return { x: (r.left - wr.left) / z, y: (r.top - wr.top) / z, w: r.width / z, h: r.height / z };
  };

  const startPan = (e: RPointerEvent) => {
    const start = { x: e.clientX, y: e.clientY, pan: useDesignStore.getState().pan };
    listen(
      (ev) => setView({ pan: { x: start.pan.x + ev.clientX - start.x, y: start.pan.y + ev.clientY - start.y } }),
      () => {},
    );
  };

  const onSurfaceDown = (e: RPointerEvent) => {
    const background = e.target === surface.current || e.target === world.current;
    if (e.button === 1 || space) return startPan(e);
    if (!background || e.button !== 0) return;
    // The background: a click lets go of the selection, a drag draws a selection rectangle (the
    // view moves with the wheel or the trackpad, space + drag, or the middle button).
    if (!e.shiftKey) select([]);
    startMarquee(e, null);
  };

  /**
   * A selection rectangle: what it touches is selected — the nodes placed on the screens (the
   * children of each screen's root), or, started inside a screen, that screen's. ⇧ adds to what was
   * selected.
   */
  const startMarquee = (e: RPointerEvent, only: DesignScreen | null) => {
    if (!doc || useDesignStore.getState().tool !== "select") return;
    const origin = { x: e.clientX, y: e.clientY };
    const before = e.shiftKey ? useDesignStore.getState().selection : [];
    let active = false;
    let rect: Box | null = null;
    listen(
      (ev) => {
        if (!active && Math.abs(ev.clientX - origin.x) + Math.abs(ev.clientY - origin.y) < DRAG_PX) return;
        active = true;
        rect = toWorld({ left: Math.min(origin.x, ev.clientX), top: Math.min(origin.y, ev.clientY), width: Math.abs(ev.clientX - origin.x), height: Math.abs(ev.clientY - origin.y) });
        setMarquee(rect);
        const caught: string[] = [];
        let first: string | null = null;
        for (const sc of only ? [only] : doc.pages.flatMap((p) => p.screens))
          for (const c of sc.root.children ?? []) {
            const el = nodeEl(c.id);
            if (el && intersects(rect, toWorld(el.getBoundingClientRect()))) {
              caught.push(c.id);
              first ??= sc.id;
            }
          }
        select([...before.filter((x) => !caught.includes(x)), ...caught]);
        if (first) setScreen(first);
      },
      () => {
        setMarquee(null);
        if (active) {
          dragged.current = true;
          setTimeout(() => (dragged.current = false), 0);
        }
      },
    );
  };

  /** The boxes a node in `frame` lines up with: the frame (the artboard, for a screen's root) and its other children. */
  const snapTargets = (screen: DesignScreen, frame: DesignNode, skip: Set<string>): Box[] => {
    const own = frame.id === screen.root.id ? (world.current?.querySelector(`[data-screen-id="${CSS.escape(screen.id)}"]`) as HTMLElement | null) : nodeEl(frame.id);
    const out: Box[] = own ? [toWorld(own.getBoundingClientRect())] : [];
    for (const c of frame.children ?? []) {
      if (skip.has(c.id)) continue;
      const el = nodeEl(c.id);
      if (el) out.push(toWorld(el.getBoundingClientRect()));
    }
    return out;
  };

  const pick = (e: React.MouseEvent) => {
    if (dragged.current) {
      dragged.current = false;
      e.stopPropagation();
      return;
    }
    if (space || !doc || useDesignStore.getState().tool !== "select") return;
    const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
    if (!el) return;
    e.stopPropagation();
    const id = el.dataset.nodeId!;
    const s = screenOfNode(doc, id);
    if (s) setScreen(s.id);
    // A click on the screen's empty area selects nothing (startNodeDrag already let go).
    if (s?.root.id === id) return;
    if (e.shiftKey) select(selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id]);
    else select([id]);
  };

  const onOver = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
    setHover(el?.dataset.nodeId ?? null);
  };

  /** A double click on a text — or on a frame with a label, a button — edits it in place. */
  const onDouble = (e: React.MouseEvent, screen: DesignScreen) => {
    if (preview) return;
    const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
    const node = el ? findNode(screen.root, el.dataset.nodeId!) : null;
    if (node && (node.type === "text" || (node.type === "frame" && typeof node.props?.text === "string"))) {
      e.stopPropagation();
      select([node.id]);
      useDesignStore.getState().editText(node.id);
    }
  };

  /** The innermost frame of the screen under the pointer, skipping `skip` and what is inside it. */
  const frameAt = (screen: DesignScreen, clientX: number, clientY: number, skip?: Set<string>): DesignNode => {
    for (const el of document.elementsFromPoint(clientX, clientY)) {
      const id = (el as HTMLElement).closest?.("[data-node-id]")?.getAttribute("data-node-id");
      if (!id || skip?.has(id)) continue;
      const node = findNode(screen.root, id);
      if (node?.type === "frame") return node;
    }
    return screen.root;
  };

  /** A point in a frame's own coordinates (from its padding edge), in design pixels. */
  const pointIn = (frame: DesignNode, clientX: number, clientY: number) => {
    const el = nodeEl(frame.id);
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    const z = useDesignStore.getState().zoom;
    return { x: (clientX - r.left) / z - el.clientLeft, y: (clientY - r.top) / z - el.clientTop };
  };

  /**
   * Drawing with a tool. The node goes into the innermost frame under where the drag started: at
   * the place drawn when that frame has no auto layout (a screen never lays its children out for
   * this: it is the artboard, as in Figma), into its flow otherwise.
   */
  const startDraw = (e: RPointerEvent, screen: DesignScreen) => {
    const current = useDesignStore.getState().tool;
    if (current === "select" || e.button !== 0 || space || preview) return;
    e.stopPropagation();
    e.preventDefault();
    setScreen(screen.id);
    const parent = frameAt(screen, e.clientX, e.clientY);
    const origin = { x: e.clientX, y: e.clientY };
    let last = origin;
    setBusy(true);
    listen(
      (ev) => {
        last = { x: ev.clientX, y: ev.clientY };
        if (Math.abs(last.x - origin.x) + Math.abs(last.y - origin.y) < DRAG_PX) return setRubber(null);
        setRubber(toWorld({ left: Math.min(origin.x, last.x), top: Math.min(origin.y, last.y), width: Math.abs(last.x - origin.x), height: Math.abs(last.y - origin.y) }));
      },
      () => {
        setRubber(null);
        setBusy(false);
        const z = useDesignStore.getState().zoom;
        const drew = Math.abs(last.x - origin.x) + Math.abs(last.y - origin.y) >= DRAG_PX;
        const size = drew ? { w: Math.round(Math.abs(last.x - origin.x) / z), h: Math.round(Math.abs(last.y - origin.y) / z) } : defaultSize(current);
        const node = makeNode(current);
        const layout: StyleMap = { ...(node.layout ?? {}) };
        if (size.w > 0) layout.width = Math.max(1, size.w);
        if (size.h > 0) layout.height = Math.max(1, size.h);
        const corner = drew ? { x: Math.min(origin.x, last.x), y: Math.min(origin.y, last.y) } : origin;
        const flow = isAutoLayout(parent) && parent.id !== screen.root.id;
        let index: number | undefined;
        if (flow) {
          // Where it was drawn along the frame's direction: after the children whose middle is before it.
          const row = parent.layout?.direction === "row";
          const kids = (parent.children ?? []).map((c) => nodeEl(c.id)?.getBoundingClientRect()).filter(Boolean) as DOMRect[];
          index = kids.filter((r) => (row ? r.left + r.width / 2 < corner.x : r.top + r.height / 2 < corner.y)).length;
        } else {
          const at = pointIn(parent, corner.x, corner.y);
          Object.assign(layout, { position: "absolute", x: Math.round(at.x), y: Math.round(at.y) });
        }
        node.layout = layout;
        const store = useDesignStore.getState();
        store.setTool("select");
        void apply([{ op: "add_node", parent: parent.id, index, node }]).then((o) => {
          if (!o[0]?.ok) return;
          select([node.id]);
          if (current === "text") useDesignStore.getState().editText(node.id);
        });
      },
    );
  };

  /**
   * Pressing a node with «select». It becomes a drag after a few pixels, so a click still picks. A
   * free node follows the pointer; a node in a flow is reordered (see the module note).
   */
  const startNodeDrag = (e: RPointerEvent, screen: DesignScreen) => {
    if (space || e.button !== 0 || preview || !doc) return;
    if (useDesignStore.getState().tool !== "select") return startDraw(e, screen);
    const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
    const id = el?.dataset.nodeId;
    if (!id || id === screen.root.id) {
      // The screen's empty area is a background: a click lets go of the selection, a drag selects
      // with a rectangle (the screen itself is selected from its title).
      if (!e.shiftKey) select([]);
      setScreen(screen.id);
      return startMarquee(e, screen);
    }
    if (!id || !findNode(screen.root, id) || useDesignStore.getState().editingText === id) return;
    const node = findNode(screen.root, id)!;
    const bp = breakpointFor(screen);
    const layout = layoutAt(node, bp);
    const origin = { x: e.clientX, y: e.clientY };
    let active = false;
    const begin = () => {
      active = true;
      dragged.current = true;
      setBusy(true);
      if (!useDesignStore.getState().selection.includes(id)) select([id]);
      setScreen(screen.id);
    };

    if (layout.position === "absolute") {
      // What moves: this node, or every free node of the selection on this screen when it is one of them.
      const sel = useDesignStore.getState().selection;
      const group = (sel.includes(id) && sel.length > 1 ? sel : [id]).filter((g) => {
        const n = findNode(screen.root, g);
        return n && layoutAt(n, bp).position === "absolute";
      });
      if (!group.includes(id)) group.push(id);
      const els = group.map((g) => nodeEl(g));
      const starts = group.map((g) => {
        const l = layoutAt(findNode(screen.root, g)!, bp);
        return { x: numberOf(l.x), y: numberOf(l.y) };
      });
      const skip = new Set<string>();
      for (const g of group) {
        const walk = (n: DesignNode) => {
          skip.add(n.id);
          (n.children ?? []).forEach(walk);
        };
        walk(findNode(screen.root, g)!);
      }
      const parent0 = parentOf(screen.root, id) ?? screen.root;
      const self = nodeEl(id);
      const box0 = self ? toWorld(self.getBoundingClientRect()) : { x: 0, y: 0, w: 0, h: 0 };
      // Several nodes move as their bounding box.
      const groupBox = els.reduce<Box | null>((acc, el) => {
        if (!el) return acc;
        const b = toWorld(el.getBoundingClientRect());
        if (!acc) return b;
        const x = Math.min(acc.x, b.x);
        const y = Math.min(acc.y, b.y);
        return { x, y, w: Math.max(acc.x + acc.w, b.x + b.w) - x, h: Math.max(acc.y + acc.h, b.y + b.h) - y };
      }, null) ?? box0;
      let target: DesignNode = parent0;
      let targets = snapTargets(screen, parent0, skip);
      let d = { x: 0, y: 0 };
      let landing: { x: number; y: number } | null = null;
      listen(
        (ev) => {
          if (!active && Math.abs(ev.clientX - origin.x) + Math.abs(ev.clientY - origin.y) < DRAG_PX) return;
          if (!active) begin();
          const z = useDesignStore.getState().zoom;
          d = { x: (ev.clientX - origin.x) / z, y: (ev.clientY - origin.y) / z };
          if (ev.shiftKey) {
            if (Math.abs(d.x) > Math.abs(d.y)) d.y = 0;
            else d.x = 0;
          }
          // One node may change frame: the innermost one under the pointer.
          if (group.length === 1) {
            for (const el of els) if (el) el.style.pointerEvents = "none";
            const over = frameAt(screen, ev.clientX, ev.clientY, skip);
            if (over.id !== target.id) {
              target = over;
              targets = snapTargets(screen, over, skip);
            }
            if (target.id !== parent0.id) {
              const tel = target.id === screen.root.id ? (world.current?.querySelector(`[data-screen-id="${CSS.escape(screen.id)}"]`) as HTMLElement | null) : nodeEl(target.id);
              if (tel) setDrop({ box: toWorld(tel.getBoundingClientRect()), line: false });
            } else setDrop(null);
          }
          // ⌘/Ctrl held: no guides, for a free placement.
          if (!isModClick(ev)) {
            const snapped = snapMove({ ...groupBox, x: groupBox.x + d.x, y: groupBox.y + d.y }, targets, SNAP_PX / z);
            d = { x: d.x + snapped.dx, y: d.y + snapped.dy };
            setGuides(snapped.guides);
          } else setGuides([]);
          d = { x: Math.round(d.x), y: Math.round(d.y) };
          for (const el of els) if (el) el.style.translate = `${d.x}px ${d.y}px`;
          landing = { x: box0.x + d.x, y: box0.y + d.y };
        },
        () => {
          // Where the node landed in the frame it was let go on, read before the preview goes.
          let inTarget: { x: number; y: number } | null = null;
          if (active && target.id !== parent0.id && self) {
            const r = self.getBoundingClientRect();
            inTarget = pointIn(target, r.left, r.top);
          }
          for (const el of els) {
            if (!el) continue;
            el.style.translate = "";
            el.style.pointerEvents = "";
          }
          setBusy(false);
          setGuides([]);
          setDrop(null);
          void landing;
          if (active && inTarget && target.id !== parent0.id) {
            if (isAutoLayout(target) && target.id !== screen.root.id) {
              // Into a frame with auto layout: it joins the flow where it was let go.
              const row = target.layout?.direction === "row";
              const r = self!.getBoundingClientRect();
              const kids = (target.children ?? []).map((c) => nodeEl(c.id)?.getBoundingClientRect()).filter(Boolean) as DOMRect[];
              const index = kids.filter((k) => (row ? k.left + k.width / 2 < r.left + r.width / 2 : k.top + k.height / 2 < r.top + r.height / 2)).length;
              void apply([
                { op: "move_node", id, parent: target.id, index },
                { op: "update_node", id, layout: { position: null, x: null, y: null } as never },
              ]);
            } else {
              void apply([
                { op: "move_node", id, parent: target.id },
                { op: "update_node", id, breakpoint: bp, layout: { x: Math.round(inTarget.x), y: Math.round(inTarget.y) } },
              ]);
            }
          } else if (active && (d.x || d.y)) {
            void apply(group.map((g, i) => ({ op: "update_node" as const, id: g, breakpoint: bp, layout: { x: starts[i].x + d.x, y: starts[i].y + d.y } })));
          }
          if (active) setTimeout(() => (dragged.current = false), 0);
        },
      );
      return;
    }

    let place: { parent: string; index: number } | null = null;
    /** Let go on the bare background of the screen or of a frame without auto layout: it stays there, free. */
    let loose: DesignNode | null = null;
    const moving = nodeEl(id);
    const inside = new Set<string>();
    const collect = (n: DesignNode) => {
      inside.add(n.id);
      (n.children ?? []).forEach(collect);
    };
    collect(node);
    listen(
      (ev) => {
        if (!active && Math.abs(ev.clientX - origin.x) + Math.abs(ev.clientY - origin.y) < DRAG_PX + 1) return;
        if (!active) begin();
        const w = world.current;
        if (!w) return;
        // The node follows the pointer, faded, while it is placed.
        const z = useDesignStore.getState().zoom;
        if (moving) {
          moving.style.translate = `${(ev.clientX - origin.x) / z}px ${(ev.clientY - origin.y) / z}px`;
          moving.style.opacity = "0.6";
          moving.style.pointerEvents = "none";
        }
        const under = document.elementsFromPoint(ev.clientX, ev.clientY);
        // The root only measures what it holds; the rest of the artboard below it is its background too.
        const onScreen = under.some((x) => (x as HTMLElement).dataset?.screenId === screen.id);
        const hit =
          under
            .map((x) => (x as HTMLElement).closest?.("[data-node-id]") as HTMLElement | null)
            .find((x) => x && !inside.has(x.dataset.nodeId!) && findNode(screen.root, x.dataset.nodeId!)) ?? (onScreen ? nodeEl(screen.root.id) : null);
        if (!hit) {
          place = null;
          loose = null;
          setDrop(null);
          return;
        }
        const targetId = hit.dataset.nodeId!;
        const target = findNode(screen.root, targetId)!;
        loose = null;
        const r = hit.getBoundingClientRect();
        const parent = parentOf(screen.root, targetId);
        const parentEl = parent ? nodeEl(parent.id) : null;
        const ps = parentEl ? getComputedStyle(parentEl) : null;
        const row = ps ? ps.display.includes("flex") && ps.flexDirection.startsWith("row") : false;
        const along = row ? (ev.clientX - r.left) / Math.max(1, r.width) : (ev.clientY - r.top) / Math.max(1, r.height);
        let where: DropWhere;
        if (targetId === screen.root.id || (target.type === "frame" && along > 0.25 && along < 0.75)) where = "inside";
        else where = along < 0.5 ? "before" : "after";
        if (where === "inside" && (targetId === screen.root.id || !isAutoLayout(target))) {
          // Over the background of the screen, or of a frame that does not lay its children out.
          loose = target;
          place = null;
          const area = targetId === screen.root.id ? (w.querySelector(`[data-screen-id="${CSS.escape(screen.id)}"]`) as HTMLElement | null)?.getBoundingClientRect() ?? r : r;
          setDrop({ box: toWorld(area), line: false });
          return;
        }
        place = dropPlacement(screen.root, id, targetId, where);
        if (!place) {
          setDrop(null);
          return;
        }
        const box = toWorld(r);
        if (where === "inside") setDrop({ box, line: false });
        else if (row) setDrop({ box: { x: where === "before" ? box.x - 1 : box.x + box.w - 1, y: box.y, w: 2, h: box.h }, line: true });
        else setDrop({ box: { x: box.x, y: where === "before" ? box.y - 1 : box.y + box.h - 1, w: box.w, h: 2 }, line: true });
      },
      (ev) => {
        setDrop(null);
        setBusy(false);
        let freeAt: { x: number; y: number; w: number; h: number } | null = null;
        if (active && loose && moving) {
          // Where the faded node is now, in the frame it was let go on.
          const r = moving.getBoundingClientRect();
          const at = pointIn(loose, r.left, r.top);
          const z = useDesignStore.getState().zoom;
          freeAt = { x: Math.round(at.x), y: Math.round(at.y), w: Math.round(r.width / z), h: Math.round(r.height / z) };
        }
        if (moving) {
          moving.style.translate = "";
          moving.style.opacity = "";
          moving.style.pointerEvents = "";
        }
        void ev;
        if (active && loose && freeAt) {
          const sized: StyleMap = { position: "absolute", x: freeAt.x, y: freeAt.y };
          // A size that came from the flow (fill, hug) is kept as what it measured.
          if (typeof layout.width !== "number") sized.width = freeAt.w;
          if (typeof layout.height !== "number") sized.height = freeAt.h;
          const parentNow = parentOf(screen.root, id);
          void apply([
            ...(parentNow?.id !== loose.id ? [{ op: "move_node" as const, id, parent: loose.id }] : []),
            { op: "update_node", id, breakpoint: bp, layout: sized },
          ]);
        } else if (active && place) void apply([{ op: "move_node", id, parent: place.parent, index: place.index }]);
        // The click that follows a drag is the drag's, not a pick; one that never comes must not eat the next.
        if (active) setTimeout(() => (dragged.current = false), 0);
      },
    );
  };

  const moveScreen = (e: RPointerEvent, s: DesignScreen) => {
    e.stopPropagation();
    setScreen(s.id);
    const start = { x: e.clientX, y: e.clientY };
    let last = { dx: 0, dy: 0 };
    listen(
      (ev) => {
        const z = useDesignStore.getState().zoom;
        last = { dx: (ev.clientX - start.x) / z, dy: (ev.clientY - start.y) / z };
        setDrag({ screen: s.id, ...last });
      },
      () => {
        setDrag(null);
        if (Math.abs(last.dx) + Math.abs(last.dy) > 2) void apply([{ op: "update_screen", id: s.id, x: Math.round(s.x + last.dx), y: Math.round(s.y + last.dy) }]);
      },
    );
  };

  if (!doc) return null;
  const screens = doc.pages.flatMap((p) => p.screens);
  const bottom = screens.reduce((m, s) => Math.max(m, s.y + (s.height ?? 844)), 0) + 160;
  const drawing = tool !== "select";

  const outline = [
    // A screen's root is the whole artboard: its background fills it, not just its content.
    "[data-screen-id]>[data-node-id]{min-height:inherit}",
    ...selection.map((id) => `[data-node-id="${CSS.escape(id)}"]{outline:2px solid var(--cf-accent);outline-offset:-1px}`),
    hover && !selection.includes(hover) && !drawing ? `[data-node-id="${CSS.escape(hover)}"]{outline:1px solid color-mix(in srgb, var(--cf-accent) 60%, transparent);outline-offset:-1px}` : "",
    editingText ? `[data-node-id="${CSS.escape(editingText)}"]{-webkit-text-fill-color:transparent}` : "",
  ].join("\n");

  return (
    <div
      ref={surface}
      className="relative min-h-0 flex-1 overflow-hidden bg-[var(--cf-sunken)] outline-none"
      style={{ cursor: space ? "grab" : drawing ? "crosshair" : "default", backgroundImage: "radial-gradient(circle, color-mix(in srgb, var(--cf-text) 14%, transparent) 1px, transparent 1px)", backgroundSize: `${20 * zoom}px ${20 * zoom}px`, backgroundPosition: `${pan.x}px ${pan.y}px` }}
      onPointerDownCapture={focusSurface}
      onPointerDown={onSurfaceDown}
      tabIndex={-1}
      data-shortcut-scope="canvas.design"
      data-testid="design-canvas"
    >
      <style>{outline}</style>
      <AiCursor surface={surface} />
      <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        {screens.map((s) => {
          const offset = drag?.screen === s.id ? drag : { dx: 0, dy: 0 };
          const width = activeScreen === s.id && breakpoint ? breakpoint : s.width;
          return (
            <div key={s.id} className="absolute" style={{ left: s.x + offset.dx, top: s.y + offset.dy, width }}>
              <div
                className={`mb-2 flex cursor-move select-none items-baseline gap-2 whitespace-nowrap text-[13px] ${activeScreen === s.id ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]"}`}
                style={{ fontSize: 13 / zoom, transformOrigin: "left bottom" }}
                onPointerDown={(e) => moveScreen(e, s)}
                onClick={() => {
                  setScreen(s.id);
                  select([s.root.id]);
                }}
              >
                <span className="font-medium">{s.name}</span>
                <span className="opacity-70">{width}px</span>
              </div>
              <div
                className="relative select-none overflow-hidden shadow-[0_2px_12px_rgba(0,0,0,0.12)]"
                data-screen-id={s.id}
                style={{
                  ...vars,
                  width,
                  minHeight: s.height ?? 200,
                  background: "var(--color-background, #fff)",
                  color: "var(--color-text, #111)",
                  fontFamily: "var(--font-body, system-ui, sans-serif)",
                  outline: preview ? "2px dashed var(--cf-accent)" : undefined,
                  colorScheme: dark ? "dark" : "light",
                  cursor: drawing ? "crosshair" : undefined,
                }}
                onClickCapture={pick}
                onPointerDown={(e) => startNodeDrag(e, s)}
                onDoubleClick={(e) => onDouble(e, s)}
                onContextMenu={(e) => openMenu(e, s)}
                onMouseOver={onOver}
                onMouseLeave={() => setHover(null)}
              >
                <ScreenBody doc={doc} screen={s} width={width} wireframe={wireframe} />
              </div>
            </div>
          );
        })}
        {editingComp && (
          // The component open on its own artboard («Editar» in the Componentes tab): picked and
          // edited like a screen's nodes; what changes reaches every use of it.
          <div className="absolute left-0" style={{ top: bottom }} data-component-artboard={editingComp.id}>
            <div className="mb-2 flex items-center gap-3 text-[var(--cf-text-muted)]" style={{ fontSize: 13 / zoom }}>
              <span>
                <span className="text-[var(--cf-accent)]">◇ {editingComp.name}</span> · {t("design.editingComponent", { count: editingUses })}
              </span>
              <button
                type="button"
                className="rounded-md bg-[var(--cf-accent)] font-medium text-[var(--cf-on-accent,#fff)]"
                style={{ fontSize: 12 / zoom, padding: `${4 / zoom}px ${10 / zoom}px` }}
                onClick={() => editComponent(null)}
              >
                {t("design.componentDone")}
              </button>
            </div>
            <div
              className="inline-block min-w-[240px] p-10 outline outline-2 outline-[var(--cf-accent)]"
              style={{ ...vars, background: "var(--color-background, #fff)", fontFamily: "var(--font-body, system-ui, sans-serif)", color: "var(--color-text, #111)", colorScheme: dark ? "dark" : "light" }}
              onClickCapture={pick}
              onMouseOver={onOver}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (preview) return;
                const el = (e.target as HTMLElement).closest("[data-node-id]") as HTMLElement | null;
                const id = el?.dataset.nodeId ?? editingComp.root.id;
                select([id]);
                const items = nodeMenu(t, [id]);
                if (items.length) setMenu({ x: e.clientX, y: e.clientY, items });
              }}
            >
              <DesignNodeView node={asInstanceRoot(editingComp.root)} ctx={{ doc, width: 1440, base: 0, editing: true, wireframe }} parentFlex={false} />
            </div>
          </div>
        )}
        {selection.length === 1 && !preview && !busy && !editingText && (
          <SelectionBox
            id={selection[0]}
            doc={doc}
            world={world}
            onBusy={setBusy}
            onGuides={setGuides}
            targetsFor={(found) => {
              if (!found.screen) return [];
              const parent = parentOf(found.screen.root, found.node.id) ?? found.screen.root;
              return snapTargets(found.screen, parent, new Set([found.node.id]));
            }}
          />
        )}
        {editingText && <TextEditor id={editingText} doc={doc} world={world} />}
        {drop && (
          <div
            className={`pointer-events-none absolute ${drop.line ? "bg-[var(--cf-accent)]" : "rounded-sm border-2 border-[var(--cf-accent)] bg-[color-mix(in_srgb,var(--cf-accent)_8%,transparent)]"}`}
            style={{ left: drop.box.x, top: drop.box.y, width: drop.box.w, height: drop.box.h, ...(drop.line ? { minWidth: 2 / zoom, minHeight: 2 / zoom } : {}) }}
          />
        )}
        {guides.map((g, i) => (
          <div
            key={i}
            className="pointer-events-none absolute bg-[#ff2d87]"
            style={g.axis === "x" ? { left: g.at, top: g.from, width: 1 / zoom, height: g.to - g.from } : { left: g.from, top: g.at, width: g.to - g.from, height: 1 / zoom }}
          />
        ))}
        {marquee && (
          <div
            className="pointer-events-none absolute border-[var(--cf-accent)] bg-[color-mix(in_srgb,var(--cf-accent)_10%,transparent)]"
            style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, borderWidth: 1 / zoom, borderStyle: "solid" }}
            data-testid="design-marquee"
          />
        )}
        {rubber && (
          <>
            <div className="pointer-events-none absolute border border-[var(--cf-accent)] bg-[color-mix(in_srgb,var(--cf-accent)_10%,transparent)]" style={{ left: rubber.x, top: rubber.y, width: rubber.w, height: rubber.h, borderWidth: 1 / zoom }} />
            <SizeLabel x={rubber.x + rubber.w / 2} y={rubber.y + rubber.h} zoom={zoom} text={`${Math.round(rubber.w)} × ${Math.round(rubber.h)}`} />
          </>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

function ScreenBody({ doc, screen, width, wireframe }: { doc: DesignDoc; screen: DesignScreen; width: number; wireframe: boolean }) {
  return <DesignNodeView node={screen.root} ctx={{ doc, width, base: screen.width, editing: true, wireframe }} parentFlex={false} />;
}

function SizeLabel({ x, y, zoom, text }: { x: number; y: number; zoom: number; text: string }) {
  return (
    <div
      className="pointer-events-none absolute whitespace-nowrap rounded bg-[var(--cf-accent-fill)] text-[var(--cf-on-accent)]"
      style={{ left: x, top: y + 6 / zoom, transform: "translateX(-50%)", fontSize: 11 / zoom, padding: `${1 / zoom}px ${4 / zoom}px` }}
    >
      {text}
    </div>
  );
}

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = (typeof HANDLES)[number];

/**
 * The selected node's box: its size under it, and eight handles. A handle drags the node's size
 * live; on a free node the north and west ones move its corner too. A screen's root has no handles
 * — the screen's own size is set in the inspector.
 */
function SelectionBox({
  id,
  doc,
  world,
  onBusy,
  onGuides,
  targetsFor,
}: {
  id: string;
  doc: DesignDoc;
  world: React.RefObject<HTMLDivElement | null>;
  onBusy: (b: boolean) => void;
  onGuides: (g: Guide[]) => void;
  targetsFor: (found: NonNullable<ReturnType<typeof findInDoc>>) => Box[];
}) {
  const zoom = useDesignStore((s) => s.zoom);
  const breakpoint = useDesignStore((s) => s.breakpoint);
  const apply = useDesignStore((s) => s.apply);
  const [box, setBox] = useState<Box | null>(null);
  const [live, setLive] = useState<Box | null>(null);

  const measure = useCallback(() => {
    const w = world.current;
    const el = w?.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (!w || !el) return setBox(null);
    const wr = w.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const z = useDesignStore.getState().zoom;
    setBox({ x: (r.left - wr.left) / z, y: (r.top - wr.top) / z, w: r.width / z, h: r.height / z });
  }, [id, world]);

  useLayoutEffect(() => {
    measure();
  }, [measure, doc, zoom, breakpoint]);

  const found = findInDoc(doc, id);
  if (!box || !found) return null;
  const isRoot = found.screen?.root.id === id || found.component?.root.id === id;

  const start = (e: RPointerEvent, handle: Handle) => {
    e.stopPropagation();
    e.preventDefault();
    const el = world.current?.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (!el) return;
    const bp = breakpointFor(found.screen);
    const layout = layoutAt(found.node, bp);
    const free = layout.position === "absolute";
    const x0 = numberOf(layout.x);
    const y0 = numberOf(layout.y);
    const before = { width: el.style.width, height: el.style.height, left: el.style.left, top: el.style.top, flexGrow: el.style.flexGrow };
    const s = { x: e.clientX, y: e.clientY };
    let next = { w: Math.round(box.w), h: Math.round(box.h), x: x0, y: y0 };
    const targets = targetsFor(found);
    onBusy(true);
    listen(
      (ev) => {
        const z = useDesignStore.getState().zoom;
        const dx = (ev.clientX - s.x) / z;
        const dy = (ev.clientY - s.y) / z;
        let w = box.w;
        let h = box.h;
        let x = x0;
        let y = y0;
        if (handle.includes("e")) w = box.w + dx;
        if (handle.includes("s")) h = box.h + dy;
        if (handle.includes("w")) {
          w = box.w - dx;
          if (free) x = x0 + (box.w - Math.max(1, w));
        }
        if (handle.includes("n")) {
          h = box.h - dy;
          if (free) y = y0 + (box.h - Math.max(1, h));
        }
        if (ev.shiftKey && handle.length === 2) {
          // ⇧ on a corner keeps the proportions.
          const ratio = box.w / Math.max(1, box.h);
          if (Math.abs(dx) > Math.abs(dy)) h = w / ratio;
          else w = h * ratio;
        } else if (!isModClick(ev)) {
          // The dragged edges are pulled onto the frame's and the neighbours' lines.
          const ex = handle.includes("e") ? "right" : handle.includes("w") ? "left" : undefined;
          const ey = handle.includes("s") ? "bottom" : handle.includes("n") ? "top" : undefined;
          const now = { x: box.x + (ex === "left" ? box.w - w : 0), y: box.y + (ey === "top" ? box.h - h : 0), w, h };
          const snapped = snapResize(now, targets, SNAP_PX / z, { x: ex, y: ey });
          if (ex === "right") w += snapped.dx;
          if (ex === "left") {
            w -= snapped.dx;
            if (free) x += snapped.dx;
          }
          if (ey === "bottom") h += snapped.dy;
          if (ey === "top") {
            h -= snapped.dy;
            if (free) y += snapped.dy;
          }
          onGuides(snapped.guides);
        }
        next = { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)), x: Math.round(x), y: Math.round(y) };
        el.style.width = `${next.w}px`;
        el.style.height = `${next.h}px`;
        el.style.flexGrow = "0";
        if (free) {
          el.style.left = `${next.x}px`;
          el.style.top = `${next.y}px`;
        }
        setLive({ x: box.x + (free ? next.x - x0 : handle.includes("w") ? box.w - next.w : 0), y: box.y + (free ? next.y - y0 : handle.includes("n") ? box.h - next.h : 0), w: next.w, h: next.h });
      },
      () => {
        setLive(null);
        onBusy(false);
        onGuides([]);
        const patch: StyleMap = {};
        if (handle !== "n" && handle !== "s") patch.width = next.w;
        if (handle !== "e" && handle !== "w") patch.height = next.h;
        if (free) {
          if (next.x !== x0) patch.x = next.x;
          if (next.y !== y0) patch.y = next.y;
        }
        // What was drawn live goes right before the new document is drawn, so React's own write
        // of the new size lands last (restoring after it would put the old size back).
        void apply([{ op: "update_node", id, breakpoint: bp, layout: patch }], { beforeCommit: () => Object.assign(el.style, before) }).then(() => measure());
      },
    );
  };

  const b = live ?? box;
  const size = 8 / zoom;
  const pos = (h: Handle) => ({
    left: h.includes("w") ? b.x : h.includes("e") ? b.x + b.w : b.x + b.w / 2,
    top: h.includes("n") ? b.y : h.includes("s") ? b.y + b.h : b.y + b.h / 2,
  });
  const cursor: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };
  return (
    <>
      <div className="pointer-events-none absolute border-[var(--cf-accent)]" style={{ left: b.x, top: b.y, width: b.w, height: b.h, borderWidth: 1 / zoom, borderStyle: "solid" }} />
      {!isRoot &&
        HANDLES.map((h) => (
          <div
            key={h}
            data-handle={h}
            className="absolute rounded-[1px] border-[var(--cf-accent)] bg-white"
            style={{ ...pos(h), width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, borderWidth: 1 / zoom, borderStyle: "solid", cursor: cursor[h] }}
            onPointerDown={(e) => start(e, h)}
          />
        ))}
      <SizeLabel x={b.x + b.w / 2} y={b.y + b.h} zoom={zoom} text={`${Math.round(b.w)} × ${Math.round(b.h)}`} />
    </>
  );
}

/**
 * A text edited where it is: a field over the node, in the node's own type, that grows with what is
 * written. Enter (or a click away) keeps it, ⇧Enter is a new line, Escape leaves it as it was.
 */
function TextEditor({ id, doc, world }: { id: string; doc: DesignDoc; world: React.RefObject<HTMLDivElement | null> }) {
  const apply = useDesignStore((s) => s.apply);
  const editText = useDesignStore((s) => s.editText);
  const zoom = useDesignStore((s) => s.zoom);
  const found = findInDoc(doc, id);
  const [text, setText] = useState(String(found?.node.props?.text ?? ""));
  const [place, setPlace] = useState<{ box: Box; font: React.CSSProperties } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);

  useLayoutEffect(() => {
    const w = world.current;
    const el = w?.querySelector(`[data-node-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    if (!w || !el) return;
    const wr = w.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const z = useDesignStore.getState().zoom;
    const cs = getComputedStyle(el);
    setPlace({
      box: { x: (r.left - wr.left) / z, y: (r.top - wr.top) / z, w: r.width / z, h: r.height / z },
      font: { fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight as never, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, textAlign: cs.textAlign as never, padding: cs.padding, color: cs.color },
    });
  }, [id, world, zoom]);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [place === null]);

  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    editText(null);
    if (keep && found && text !== String(found.node.props?.text ?? "")) void apply([{ op: "update_node", id, props: { text } }]);
  };

  if (!found || !place) return null;
  return (
    <textarea
      ref={field}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        e.target.style.height = "auto";
        e.target.style.height = `${e.target.scrollHeight}px`;
      }}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
      }}
      onPointerDown={(e) => e.stopPropagation()}
      data-testid="design-text-editor"
      className="absolute resize-none overflow-hidden border-0 bg-transparent outline outline-2 outline-[var(--cf-accent)]"
      style={{ left: place.box.x, top: place.box.y, width: Math.max(place.box.w, 40), minHeight: place.box.h, ...place.font, margin: 0 }}
    />
  );
}
