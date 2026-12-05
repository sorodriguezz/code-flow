/**
 * Reading «Diseño»'s AI answer while it is still being written: `{ "summary": …, "ops": [ … ] }`
 * arrives a few characters at a time, and every operation that is already whole can be drawn on
 * the canvas before the rest exists. See `AiCursor` and `design_preview_ops`.
 */
import type { DesignNode } from "../../types/design";

/**
 * The operations of `text` that are complete so far, in order. Scans for the `"ops"` array and cuts
 * out each top-level object once its braces close — strings (and their escapes) skipped, so a `}`
 * inside a text is not an end. An object that does not parse is left out; the scan goes on.
 */
export function completeOps(text: string): unknown[] {
  return readOps(text).complete;
}

/**
 * The complete operations, and the one still being written read as far as it goes: cut at the last
 * point where everything before is whole (before a comma, after a closed value, after an opened
 * array) and closed there. A screen written as one `add_screen` with its whole tree inside — the
 * usual answer — then shows up as it grows rather than all at once at its end. `partial` is `null`
 * when nothing of it reads yet.
 */
export function readOps(text: string): { complete: unknown[]; partial: unknown } {
  const complete = scanComplete(text);
  const rest = complete.rest >= 0 ? text.slice(complete.rest) : "";
  const open = rest.indexOf("{");
  return { complete: complete.ops, partial: open >= 0 ? closePartial(rest.slice(open)) : null };
}

function closePartial(fragment: string): unknown {
  const stack: string[] = [];
  let inString = false;
  let cut: { at: number; closers: string } | null = null;
  const closers = () => stack.slice().reverse().join("");
  for (let i = 0; i < fragment.length; i++) {
    const ch = fragment[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") {
      stack.push("]");
      cut = { at: i + 1, closers: closers() };
    } else if (ch === "}" || ch === "]") {
      stack.pop();
      if (!stack.length) return null; // whole: not partial (a complete op the scan will take)
      cut = { at: i + 1, closers: closers() };
    } else if (ch === ",") cut = { at: i, closers: closers() };
  }
  if (!cut) return null;
  try {
    const value = JSON.parse(fragment.slice(0, cut.at) + cut.closers) as { op?: unknown };
    return value && typeof value.op === "string" ? value : null;
  } catch {
    return null;
  }
}

function scanComplete(text: string): { ops: unknown[]; rest: number } {
  const key = text.search(/"ops"\s*:\s*\[/);
  if (key < 0) return { ops: [], rest: -1 };
  let i = text.indexOf("[", key) + 1;
  const out: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let rest = i;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        try {
          out.push(JSON.parse(text.slice(start, i + 1)));
        } catch {
          /* not an operation; the rest still is */
        }
        start = -1;
        rest = i + 1;
      }
    } else if (ch === "]" && depth === 0) return { ops: out, rest: -1 };
  }
  return { ops: out, rest };
}

/**
 * Gives every node the AI added without an id one derived from where it sits — the operation's index
 * and the path down to it. The backend would invent a random one, and then each redraw of the
 * growing answer would hand the same node a new id and the canvas would build it again. `tag` keeps
 * two AIs answering at once from naming their nodes alike.
 */
export function withStableIds(ops: unknown[], tag = ""): unknown[] {
  const fill = (node: unknown, path: string) => {
    if (!node || typeof node !== "object") return;
    const n = node as Partial<DesignNode> & { children?: unknown[] };
    if (typeof n.id !== "string" || !n.id) n.id = `ai${tag}_${path}`;
    (n.children ?? []).forEach((child, i) => fill(child, `${path}_${i}`));
  };
  return ops.map((raw, i) => {
    if (!raw || typeof raw !== "object") return raw;
    const op = structuredClone(raw) as Record<string, unknown>;
    const screen = op.screen as { id?: string; root?: unknown } | undefined;
    const component = op.component as { root?: unknown } | undefined;
    if (op.node) fill(op.node, `${i}`);
    if (screen) {
      if (typeof screen.id !== "string" || !screen.id) screen.id = `ai${tag}_s${i}`;
      fill(screen.root, `${i}r`);
    }
    if (component?.root) fill(component.root, `${i}c`);
    return op;
  });
}

/** Every node and screen id an operation adds or touches — whose work it is, on the canvas. */
export function idsOfOp(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const op = raw as Record<string, unknown>;
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as { id?: unknown; children?: unknown[] };
    if (typeof n.id === "string") out.push(n.id);
    (n.children ?? []).forEach(walk);
  };
  if (typeof op.id === "string") out.push(op.id);
  walk(op.node);
  const screen = op.screen as { id?: unknown; root?: unknown } | undefined;
  if (screen) {
    if (typeof screen.id === "string") out.push(screen.id);
    walk(screen.root);
  }
  walk((op.component as { root?: unknown } | undefined)?.root);
  return out;
}

/**
 * The nodes already in the design that an operation works on: what it changes, removes or moves,
 * where it moves or adds something to. What it creates is not here (see `idsOfOp`). This is what an
 * AI "occupies" while it works, and what two proposals collide on.
 */
export function touchedIds(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const op = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? [v] : []);
  switch (op.op) {
    case "update_node":
    case "remove_node":
    case "set_interactions":
      return str(op.id);
    case "move_node":
      return [...str(op.id), ...str(op.parent)];
    case "add_node":
      return str(op.parent);
    case "make_component":
      return str(op.node);
    default:
      return [];
  }
}
