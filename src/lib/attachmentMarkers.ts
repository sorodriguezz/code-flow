/**
 * The `[[n]]` markers of a chat's attachments: when a file is attached, its chip goes above the box
 * and its marker into the text where the caret was, so a message can say «haz que [[1]] cuadre con
 * [[2]]». The two go together both ways: removing the chip takes its marker out of the text, and
 * deleting the marker from the text removes the file. `n` is the file's place among the staged
 * attachments, counted from 1, so the others are renumbered whenever one goes.
 *
 * Only a number is a marker: `[[Título]]` stays a link to a note.
 */

const ANY_MARKER = /\[\[(\d+)\]\]/g;

export const marker = (n: number) => `[[${n}]]`;

/** The attachment numbers the text mentions. */
export function markersIn(text: string): Set<number> {
  const found = new Set<number>();
  for (const match of text.matchAll(ANY_MARKER)) found.add(Number(match[1]));
  return found;
}

/** `text` with each marker of a file in `files` written as that file's name, for plain-text places
 *  such as a tooltip; a marker with no file behind it stays as it is. */
export function markersAsNames(text: string, files: readonly { name: string }[]): string {
  return text.replace(ANY_MARKER, (whole, digits: string) => {
    const file = files[Number(digits) - 1];
    return file ? `[${file.name}]` : whole;
  });
}

/**
 * `text` with the marker of attachment `n` put at `at`, spaced from the words around it, and where
 * the caret goes: right after it, ready for the next word or the next marker.
 */
export function insertMarker(text: string, at: number, n: number): { text: string; caret: number } {
  const place = Math.max(0, Math.min(at, text.length));
  const before = text.slice(0, place);
  const after = text.slice(place);
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const trail = after.length > 0 && /^\s/.test(after) ? "" : " ";
  const inserted = `${lead}${marker(n)}${trail}`;
  return { text: before + inserted + after, caret: place + inserted.length };
}

/** Every marker above `from` moved by `by`: `[[3]]` → `[[2]]` when one before it went. */
function renumber(text: string, from: number, by: number): string {
  return text.replace(ANY_MARKER, (whole, digits: string) => {
    const n = Number(digits);
    return n > from ? marker(n + by) : whole;
  });
}

/**
 * `text` without the markers of the attachments `gone` (numbers as they were before any went),
 * taking one space with each, and with the markers after them renumbered.
 */
export function dropMarkers(text: string, gone: readonly number[]): string {
  // From the highest down: renumbering after a higher one never moves a lower one still to drop.
  const order = [...new Set(gone)].sort((a, b) => b - a);
  let out = text;
  for (const n of order) {
    const own = marker(n).replace(/[[\]]/g, "\\$&");
    out = out.replace(new RegExp(`${own} `, "g"), "").replace(new RegExp(` ?${own}`, "g"), "");
    out = renumber(out, n, -1);
  }
  return out;
}

/** Where each marker of a staged file sits in `text`: `[start, end)`, end past the closing `]]`. */
export interface MarkerSpan {
  n: number;
  start: number;
  end: number;
}

export function markerSpans(text: string, staged: number): MarkerSpan[] {
  const spans: MarkerSpan[] = [];
  for (const match of text.matchAll(ANY_MARKER)) {
    const n = Number(match[1]);
    if (n >= 1 && n <= staged) spans.push({ n, start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

/**
 * What an edit of the box makes of the markers, which are one piece: a deletion that touches any
 * part of `[[n]]` takes all of it — never leaving `[[n]` behind — and its file; text typed or
 * pasted inside one lands after it. `null` when the edit touched no marker and stands as it is.
 * Otherwise the text to write, the caret, and the files whose markers went (numbers before the
 * renumbering, which has been done).
 */
export function resolveEdit(before: string, next: string, staged: number): { text: string; caret: number; lost: number[] } | null {
  if (before === next) return null;
  const spans = markerSpans(before, staged);
  if (spans.length === 0) return null;
  // The one stretch the edit replaced: what both versions share at the front and at the back.
  const shortest = Math.min(before.length, next.length);
  let front = 0;
  while (front < shortest && before[front] === next[front]) front += 1;
  let back = 0;
  while (back < shortest - front && before[before.length - 1 - back] === next[next.length - 1 - back]) back += 1;
  const cutStart = front;
  const cutEnd = before.length - back;
  const typed = next.slice(front, next.length - back);

  if (cutEnd === cutStart) {
    // Only typed: inside a marker it goes after it, anywhere else it stands.
    const inside = spans.find((span) => span.start < cutStart && cutStart < span.end);
    if (!inside) return null;
    const text = before.slice(0, inside.end) + typed + before.slice(inside.end);
    return { text, caret: inside.end + typed.length, lost: [] };
  }
  const hit = spans.filter((span) => span.start < cutEnd && span.end > cutStart);
  if (hit.length === 0) return null;
  const start = Math.min(cutStart, ...hit.map((span) => span.start));
  const end = Math.max(cutEnd, ...hit.map((span) => span.end));
  let text = before.slice(0, start) + typed + before.slice(end);
  let caret = start + typed.length;
  // The marker's own spaces: one left where it was, none at the very start.
  if (text[caret] === " " && (caret === 0 || text[caret - 1] === " ")) text = text.slice(0, caret) + text.slice(caret + 1);
  const lost = [...new Set(hit.map((span) => span.n))];
  const head = dropMarkers(text.slice(0, caret), lost);
  text = dropMarkers(text, lost);
  caret = Math.min(head.length, text.length);
  return { text, caret, lost };
}

/**
 * A caret that landed inside a marker, put outside it — after it, or before it when it came from
 * the right (an arrow walking left), so the marker reads as one character. `null` when it is fine.
 */
export function caretOutside(text: string, caret: number, staged: number, from: number | null): number | null {
  const inside = markerSpans(text, staged).find((span) => span.start < caret && caret < span.end);
  if (!inside) return null;
  return from !== null && from >= inside.end ? inside.start : inside.end;
}

/** Every marker moved up by `by`: the text that follows files put back in front of these. */
export function shiftMarkers(text: string, by: number): string {
  return by === 0 ? text : renumber(text, 0, by);
}
