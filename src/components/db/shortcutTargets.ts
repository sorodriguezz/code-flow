import { isTypingTarget } from "../../lib/keys";

/**
 * Where a keystroke landed, for the data area's shortcut handlers to decline on.
 *
 * A handler that returns `false` lets the key go on — to the next command on it, or to whatever has
 * the focus — so these are what let ⌘F stay Monaco's find inside a body editor while it searches the
 * response everywhere else, or ⌥⇧F type its glyph in an ordinary field while it formats the SQL.
 */

function element(event: Event): Element | null {
  const target = event.target;
  return typeof Element !== "undefined" && target instanceof Element ? target : null;
}

/** The keystroke is inside a Monaco editor (its text area, not a find or rename box). */
export function inMonaco(event: Event): boolean {
  const el = element(event);
  return !!el?.closest(".monaco-editor") && !el.closest(".monaco-inputbox");
}

/** The keystroke is in a text field that is not a code editor — an input, a textarea, Monaco's own
 *  find box. Those keep their keys. */
export function inPlainField(event: Event): boolean {
  return isTypingTarget(event.target) && !inMonaco(event);
}

/** Text is selected somewhere on the page, so ⌘C is the browser's copy and not a grid's. */
export function hasTextSelection(): boolean {
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  return !!selection && !selection.isCollapsed && selection.toString().length > 0;
}

/** The element a handler's root ref points at contains the keystroke's target. */
export function within(root: { current: Element | null }, event: Event): boolean {
  const el = element(event);
  return !!el && !!root.current?.contains(el);
}

/** Tab-strip cycling: the id `step` places away from `current` in `order`, wrapping round. */
export function cycleId(order: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (order.length < 2) return null;
  const at = current ? order.indexOf(current) : -1;
  const next = at < 0 ? 0 : (at + step + order.length) % order.length;
  return order[next] === current ? null : order[next];
}

/** Rows as tab-separated lines, NULL spelled out — what «Copiar filas» in the row menu writes. */
export function rowsAsTsv(rows: readonly (readonly (string | null)[])[]): string {
  return rows.map((row) => row.map((value) => (value === null ? "NULL" : value)).join("\t")).join("\n");
}
