import type { CSSProperties } from "react";
import type { DesignComponent, DesignDoc, DesignNode, DesignScreen, StyleMap } from "../../types/design";

/**
 * The design tree on the canvas: finding nodes, and turning a node's layout and style into the CSS
 * the canvas and the prototype draw with — the same reading `design/export.rs` writes to code, so
 * what is drawn is what is exported. Tokens become CSS variables set on the screen's frame.
 */

export function findNode(root: DesignNode, id: string): DesignNode | null {
  if (root.id === id) return root;
  for (const c of root.children ?? []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

export function findInDoc(doc: DesignDoc, id: string): { node: DesignNode; screen: DesignScreen | null; component: DesignComponent | null } | null {
  for (const p of doc.pages)
    for (const s of p.screens) {
      const n = findNode(s.root, id);
      if (n) return { node: n, screen: s, component: null };
    }
  for (const c of doc.components) {
    const n = findNode(c.root, id);
    if (n) return { node: n, screen: null, component: c };
  }
  return null;
}

export function parentOf(root: DesignNode, id: string): DesignNode | null {
  for (const c of root.children ?? []) {
    if (c.id === id) return root;
    const hit = parentOf(c, id);
    if (hit) return hit;
  }
  return null;
}

export function allScreens(doc: DesignDoc): DesignScreen[] {
  return doc.pages.flatMap((p) => p.screens);
}

export function screenOf(doc: DesignDoc, id: string): DesignScreen | null {
  return allScreens(doc).find((s) => s.id === id) ?? null;
}

/** The screen a node id belongs to. */
export function screenOfNode(doc: DesignDoc, id: string): DesignScreen | null {
  return allScreens(doc).find((s) => findNode(s.root, id)) ?? null;
}

export const kebab = (s: string) => s.replace(/[A-Z]/g, (c, i) => (i ? "-" : "") + c.toLowerCase()).replace(/[^a-z0-9-]/gi, "-");

export const tokenVar = (group: string, name: string) => `--${group}-${kebab(name)}`;

const TOKEN_RE = /\{([A-Za-z]+)\.([A-Za-z0-9_-]+)\}/g;

/** `{color.primary}` → `var(--color-primary)`; numbers get `px` where CSS needs a length. */
export function cssValue(prop: string, v: unknown): string | number | undefined {
  if (v === null || v === undefined) return undefined;
  if (typeof v === "number") {
    const unitless = ["opacity", "fontWeight", "lineHeight", "zIndex", "flexGrow", "flexShrink", "flex", "order", "aspectRatio"];
    return unitless.includes(prop) || v === 0 ? v : `${v}px`;
  }
  if (typeof v === "string") return v.replace(TOKEN_RE, (_m, g: string, n: string) => `var(${tokenVar(g, n)})`);
  return String(v);
}

/** The CSS variables of every token, light or dark. */
export function tokenVars(doc: DesignDoc, dark: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [group, tokens] of Object.entries(doc.tokens ?? {}))
    for (const [name, t] of Object.entries(tokens)) {
      const v = dark && t.dark !== undefined && t.dark !== null ? t.dark : t.value;
      out[tokenVar(group, name)] = String(cssValue("", v) ?? "");
    }
  return out;
}

/** A token reference's value, followed through other references. */
export function resolveToken(doc: DesignDoc, v: unknown, dark = false): unknown {
  let cur = v;
  for (let i = 0; i < 8; i++) {
    if (typeof cur !== "string") return cur;
    const m = /^\{([A-Za-z]+)\.([A-Za-z0-9_-]+)\}$/.exec(cur.trim());
    if (!m) return cur;
    const t = doc.tokens?.[m[1]]?.[m[2]];
    if (!t) return undefined;
    cur = dark && t.dark !== undefined && t.dark !== null ? t.dark : t.value;
  }
  return undefined;
}

const ALIGN: Record<string, string> = { start: "flex-start", end: "flex-end", between: "space-between", around: "space-around" };

/** The layout and style of a node, at a screen width, as React CSS. */
export function nodeCss(node: DesignNode, opts: { width: number; base: number; parentFlex: boolean; parentRow?: boolean; variant?: StyleMap | null }): CSSProperties {
  const layout: StyleMap = { ...(node.layout ?? {}) };
  const style: StyleMap = { ...(node.style ?? {}) };
  // Overrides apply from their breakpoint up (when above the base) or down (when below), as in the export.
  const bps = Object.keys(node.overrides ?? {})
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  let hidden = false;
  for (const bp of bps) {
    const applies = bp >= opts.base ? opts.width >= bp : opts.width <= bp;
    if (!applies) continue;
    const o = node.overrides![String(bp)];
    Object.assign(layout, o.layout ?? {});
    Object.assign(style, o.style ?? {});
    if (o.hidden) hidden = true;
  }
  if (opts.variant) Object.assign(style, opts.variant);
  const css: Record<string, unknown> = {};
  const display = layout.display;
  if (display === "flex") {
    css.display = "flex";
    css.flexDirection = layout.direction ?? "column";
  } else if (display === "grid") {
    css.display = "grid";
    const cols = layout.columns;
    if (typeof cols === "number") css.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
    else if (cols) css.gridTemplateColumns = cssValue("", cols);
  } else if (display === "absolute") {
    css.position = "relative";
  }
  if (layout.gap !== undefined) css.gap = cssValue("gap", layout.gap);
  if (layout.padding !== undefined) css.padding = cssValue("padding", layout.padding);
  if (typeof layout.align === "string") css.alignItems = ALIGN[layout.align] ?? layout.align;
  if (typeof layout.justify === "string") css.justifyContent = ALIGN[layout.justify] ?? layout.justify;
  if (layout.wrap !== undefined) css.flexWrap = layout.wrap === true ? "wrap" : layout.wrap === false ? "nowrap" : layout.wrap;
  for (const key of ["width", "height"] as const) {
    const v = layout[key];
    if (v === "fill") {
      if (opts.parentFlex && opts.parentRow) {
        // Along a row it takes its share; across it, the row's height. `alignSelf` only for the
        // height: on the width it undid the row's `align` (bars of a chart hung from the top).
        if (key === "width") {
          css.flexGrow = 1;
          css.flexShrink = 1;
          css.flexBasis = 0;
          css.minWidth = 0;
        } else css.alignSelf = "stretch";
      } else if (opts.parentFlex) {
        css.alignSelf = "stretch";
        if (key === "width") css.width = "100%";
        else css.flexGrow = 1;
      } else css[key] = "100%";
    } else if (v === "hug") css[key] = "fit-content";
    else if (v !== undefined && v !== null) css[key] = cssValue(key, v);
  }
  for (const key of ["minWidth", "maxWidth", "minHeight", "maxHeight"]) if (layout[key] !== undefined) css[key] = cssValue(key, layout[key]);
  if (layout.grow !== undefined) css.flexGrow = layout.grow;
  if (layout.position === "absolute") {
    css.position = "absolute";
    if (layout.x !== undefined) css.left = cssValue("left", layout.x);
    if (layout.y !== undefined) css.top = cssValue("top", layout.y);
  }
  for (const [k, v] of Object.entries(style)) {
    if (v === null || v === undefined) continue;
    css[k] = cssValue(k, v);
  }
  if (hidden) css.display = "none";
  return css as CSSProperties;
}

/** Whether a CSS property of an input node paints its field (fill, border, radius, padding, the typed text's color) rather than the labelled block. The export splits the same way. */
export function isFieldProp(prop: string): boolean {
  return prop === "color" || prop === "boxShadow" || /^(background|border|padding|outline)/.test(prop);
}

/** An input node's CSS split between the block (place, size, label) and its field. */
export function splitInputCss(css: CSSProperties): { block: CSSProperties; field: CSSProperties } {
  const block: Record<string, unknown> = {};
  const field: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(css)) (isFieldProp(k) ? field : block)[k] = v;
  return { block: block as CSSProperties, field: field as CSSProperties };
}

/** A component's root as an instance draws it: the instance holds the place, so the root keeps none of its own. */
export function asInstanceRoot(root: DesignNode): DesignNode {
  const l = root.layout;
  if (!l || (l.position === undefined && l.x === undefined && l.y === undefined)) return root;
  const { position: _p, x: _x, y: _y, ...layout } = l;
  return { ...root, layout };
}

export function iconName(name: unknown): string {
  return String(name ?? "circle")
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
}

/** A fresh, readable id for a node added by hand. */
export function newNodeId(prefix = "n"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

/** Ids of every node of a subtree, in order. */
export function subtreeIds(node: DesignNode): string[] {
  return [node.id, ...(node.children ?? []).flatMap(subtreeIds)];
}

/** Where a dragged node lands, relative to the node it was dropped on. */
export type DropWhere = "before" | "after" | "inside";

/**
 * The `move_node` a drop makes: the parent and the index the node goes to, counted as the backend
 * counts them — after the node has left its old place, so moving a node down in its own frame does
 * not land one past where it was dropped. `null` when the drop means nothing (onto itself, into
 * itself or one of its own children, beside a screen's root, inside something that is not a frame).
 */
export function dropPlacement(root: DesignNode, dragId: string, targetId: string, where: DropWhere): { parent: string; index: number } | null {
  if (dragId === targetId || dragId === root.id) return null;
  const dragged = findNode(root, dragId);
  if (!dragged || findNode(dragged, targetId)) return null;
  const target = findNode(root, targetId);
  if (!target) return null;
  if (where === "inside") {
    if (target.type !== "frame") return null;
    const kids = (target.children ?? []).filter((c) => c.id !== dragId);
    return { parent: target.id, index: kids.length };
  }
  const parent = parentOf(root, targetId);
  if (!parent) return null;
  const siblings = (parent.children ?? []).filter((c) => c.id !== dragId);
  const at = siblings.findIndex((c) => c.id === targetId);
  const index = where === "before" ? at : at + 1;
  // Dropped where it already is: nothing to do.
  if ((parent.children ?? []).findIndex((c) => c.id === dragId) === index) return null;
  return { parent: parent.id, index };
}
