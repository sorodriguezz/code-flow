/**
 * Where «Dictar» draws itself around a field it does not belong to.
 *
 * The bar and the corner microphone float over the window, so nothing stops them from landing on
 * whatever sits next to the field — a panel's buttons, another panel — once the field has scrolled.
 * Both are therefore held inside `clip`: the part of the window the field's own scrollers show.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const BAR_HEIGHT = 40;
/** The corner microphone with its chooser. */
export const MIC_WIDTH = 44;
const MIC_HEIGHT = 24;
const GAP = 6;
/** What a text area grows by while it records, so the bar covers none of its text. */
export const BAR_ROOM = BAR_HEIGHT + 2 * GAP;

export function intersect(a: Box, b: Box): Box {
  return { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** The recording's bar: inside a text area, beside a one-line field, and at the edge of the field's
 *  own panel while it is scrolled away. With no field on screen (`null`), at the foot of the window:
 *  an open microphone always shows its way out. */
export function placeBar(field: Box | null, clip: Box, view: { width: number; height: number }, multiline: boolean): { left: number; top: number; width: number } {
  if (!field) {
    const width = Math.min(440, view.width - 16);
    return { left: (view.width - width) / 2, top: view.height - BAR_HEIGHT - 44, width };
  }
  const width = Math.min(clamp(field.right - field.left - 2 * GAP, 240, 560), view.width - 16);
  const below = field.bottom + GAP;
  const wanted = multiline ? field.bottom - BAR_HEIGHT - GAP : below + BAR_HEIGHT <= clip.bottom ? below : field.top - BAR_HEIGHT - GAP;
  const top = Math.max(clip.top + GAP, Math.min(wanted, clip.bottom - BAR_HEIGHT - GAP));
  return { left: clamp(field.left + GAP, 8, view.width - width - 8), top: clamp(top, 8, view.height - BAR_HEIGHT - 8), width };
}

/** The microphone in the field's corner — `null` when too little of the field shows to hold it. */
export function placeMic(field: Box, clip: Box): { left: number; top: number } | null {
  const seen = intersect(field, clip);
  if (seen.right - seen.left < MIC_WIDTH + GAP || seen.bottom - seen.top < MIC_HEIGHT) return null;
  const single = field.bottom - field.top < 44;
  const top = single ? field.top + (field.bottom - field.top - MIC_HEIGHT) / 2 : seen.bottom - MIC_HEIGHT - GAP;
  if (top < seen.top || top + MIC_HEIGHT > seen.bottom) return null;
  return { left: seen.right - MIC_WIDTH - GAP, top };
}

/** The scrollers (and anything else that cuts its content) `element` is inside of. */
export function clippers(element: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  let node: HTMLElement | null = element;
  while (node && getComputedStyle(node).position !== "fixed" && (node = node.parentElement) && node !== document.body) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== "visible" || overflowY !== "visible") out.push(node);
  }
  return out;
}
