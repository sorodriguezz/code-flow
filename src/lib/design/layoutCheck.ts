/**
 * What a drawn screen gets wrong that geometry can tell, with no model: text that spills out of its
 * box or gets cut, siblings drawn on top of each other, things outside the screen, targets too small
 * to press, lines too long to read, and a type scale that is flat. It runs on real DOM — a canvas
 * screen, or the page the design bench photographs — and points at each node by its id.
 *
 * Self-contained on purpose (no imports, no closures over this module): the bench sends its source
 * to a browser as it is.
 */

export interface LayoutFinding {
  kind: "overflow" | "clipped" | "overlap" | "crowded" | "offscreen" | "target" | "measure";
  id: string;
  detail: string;
}

export interface LayoutReport {
  findings: LayoutFinding[];
  /** Font sizes of the text, in px, and how many texts use each. */
  sizes: Record<string, number>;
  /** The share of texts at the most used size: near 1 is a flat hierarchy. */
  flatness: number;
  texts: number;
  colors: number;
}

export function layoutCheck(root: Element): LayoutReport {
  const findings: LayoutFinding[] = [];
  const screenBox = root.getBoundingClientRect();
  // The canvas draws zoomed: every measure is taken back to the design's own pixels.
  const k = (root as HTMLElement).offsetWidth ? screenBox.width / (root as HTMLElement).offsetWidth : 1;
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { left: r.left / k, right: r.right / k, top: r.top / k, bottom: r.bottom / k, width: r.width / k, height: r.height / k };
  };
  // Where an element's text actually sits: two cells that touch are not crowded if their text has air.
  // Only the text nodes: a range over the element would also count its children's boxes.
  const ink = (el: Element) => {
    const doc = el.ownerDocument;
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = doc.createRange();
    let left = Infinity;
    let right = -Infinity;
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!(t.textContent ?? "").trim()) continue;
      range.selectNodeContents(t);
      const r = range.getBoundingClientRect?.();
      if (!r || !r.width) continue;
      left = Math.min(left, r.left / k);
      right = Math.max(right, r.right / k);
    }
    return left < right ? { left, right } : box(el);
  };
  const screen = box(root);
  const mobile = screen.width <= 480;
  const idOf = (el: Element): string => el.getAttribute("data-node-id") ?? "";
  const nodes = Array.from(root.querySelectorAll("[data-node-id]"));
  const seen = new Set<string>();
  const add = (f: LayoutFinding) => {
    const key = `${f.kind}:${f.id}`;
    if (!seen.has(key) && findings.length < 80) {
      seen.add(key);
      findings.push(f);
    }
  };
  const ownText = (el: Element): string =>
    Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent ?? "")
      .join("")
      .trim();
  const sizes: Record<string, number> = {};
  const colors = new Set<string>();
  let texts = 0;
  for (const el of nodes) {
    const id = idOf(el);
    const r = box(el);
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || r.width === 0 || r.height === 0) continue;
    if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)") colors.add(cs.backgroundColor);
    const text = ownText(el);
    if (text) {
      texts++;
      const size = String(Math.round(parseFloat(cs.fontSize)));
      sizes[size] = (sizes[size] ?? 0) + 1;
      colors.add(cs.color);
      // The text is wider or taller than its box: it spills or, with overflow hidden, is cut.
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2) {
        add({ kind: cs.overflow === "hidden" || cs.textOverflow === "ellipsis" ? "clipped" : "overflow", id, detail: `«${text.slice(0, 40)}» no cabe en su caja` });
      }
      const chars = r.width / (parseFloat(cs.fontSize) * 0.5);
      if (text.length > 90 && chars > 85) add({ kind: "measure", id, detail: `líneas de ~${Math.round(chars)} caracteres` });
    }
    // A box whose content is wider than it (labels in a row pressed into each other), unless it
    // scrolls on purpose.
    if (!text && el.children.length > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== "auto" && cs.overflowX !== "scroll") {
      add({ kind: "overflow", id, detail: `su contenido mide ${el.scrollWidth}px en ${el.clientWidth}px` });
    }
    // Outside the screen, sideways (below is a long page, not a fault).
    if (r.right > screen.right + 1 || r.left < screen.left - 1) add({ kind: "offscreen", id, detail: `sale ${Math.round(Math.max(r.right - screen.right, screen.left - r.left))}px de la pantalla` });
    // Outside its parent's box, when the parent cuts.
    const parent = el.parentElement;
    if (parent && parent !== root && parent.hasAttribute("data-node-id")) {
      const pr = box(parent);
      const pcs = getComputedStyle(parent);
      if (pcs.overflow !== "visible" && cs.position !== "absolute" && (r.right > pr.right + 1 || r.bottom > pr.bottom + 1)) {
        add({ kind: "clipped", id, detail: `cortado por ${idOf(parent)}` });
      }
    }
    const tag = el.tagName.toLowerCase();
    const pressable = tag === "button" || tag === "a" || tag === "input" || cs.cursor === "pointer";
    const min = mobile ? 44 : 24;
    if (pressable && (r.height < min - 0.5 || r.width < min - 0.5)) add({ kind: "target", id, detail: `${Math.round(r.width)}×${Math.round(r.height)}px (mínimo ${min})` });
  }
  // Siblings in the flow that cover each other.
  const parents = new Set(nodes.map((n) => n.parentElement).filter((p): p is HTMLElement => !!p));
  for (const p of parents) {
    const kids = Array.from(p.children).filter((c) => c.hasAttribute("data-node-id") && getComputedStyle(c).position !== "absolute");
    for (let i = 0; i < kids.length; i++) {
      const a = box(kids[i]);
      if (!a.width || !a.height) continue;
      for (let j = i + 1; j < kids.length; j++) {
        const b = box(kids[j]);
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 2 && h > 2) add({ kind: "overlap", id: idOf(kids[j]), detail: `encima de ${idOf(kids[i])} (${Math.round(w)}×${Math.round(h)}px)` });
      }
      // Side by side with text in both and no air between the texts: they read as one word.
      const next = kids[i + 1];
      if (next && (kids[i].textContent ?? "").trim() && (next.textContent ?? "").trim()) {
        const b = box(next);
        const gapX = ink(next).left - ink(kids[i]).right;
        const sameLine = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
        if (sameLine && gapX >= -2 && gapX < 2) add({ kind: "crowded", id: idOf(next), detail: `pegado a ${idOf(kids[i])}, sin espacio entre ellos` });
      }
    }
  }
  const top = Math.max(0, ...Object.values(sizes));
  return { findings, sizes, flatness: texts ? top / texts : 0, texts, colors: colors.size };
}
