import type { RefObject } from "react";
import { markerSpans } from "../../lib/attachmentMarkers";
import { useMirrorLayer } from "./useComposerGhost";

/**
 * Turns off the system's inline suggestions in a box (WebKit's `writingsuggestions`, which React's
 * types do not know yet, so it is spread). In a box whose text this layer draws they were hidden,
 * and → took them in as characters no font draws (user report, 2026-12-07).
 */
export const NO_WRITING_SUGGESTIONS = { writingsuggestions: "false" } as Record<string, string>;

/** Whether `text` holds a marker of one of the `staged` files — when the box hands its text to the layer. */
export function hasMarkers(text: string, staged: number): boolean {
  return staged > 0 && markerSpans(text, staged).length > 0;
}

/**
 * The text of a box that holds attachments' `[[n]]` markers, drawn with the markers in colour.
 *
 * A textarea draws its text in one colour. So while there is a marker, the textarea's own text is
 * made transparent (`hasMarkers`) and this layer, *behind* it with the same metrics
 * (`useMirrorLayer`), draws every character: the text as the box would, each marker in the accent
 * on a pill. The caret, the selection and the clicks stay the textarea's, on top — nothing covers
 * them. The pill only grows up and down (an inline element's vertical padding moves no text); to
 * the sides its room is the space on each side, which stays the width of a space.
 *
 * Put it in the textarea's `relative` wrapper *before* the textarea, which must be `relative` too.
 */
export function MarkerOverlay({ boxRef, text, staged }: { boxRef: RefObject<HTMLTextAreaElement | null>; text: string; staged: number }) {
  const spans = staged > 0 ? markerSpans(text, staged) : [];
  const { layerRef, style } = useMirrorLayer(boxRef, spans.length > 0, text);
  if (spans.length === 0) return null;
  const parts: { text: string; marker: boolean }[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push({ text: text.slice(at, span.start), marker: false });
    parts.push({ text: text.slice(span.start, span.end), marker: true });
    at = span.end;
  }
  if (at < text.length) parts.push({ text: text.slice(at), marker: false });
  return (
    <div
      ref={layerRef}
      aria-hidden
      className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words text-[var(--cf-text)]"
      style={style}
    >
      {parts.map((part, index) =>
        part.marker ? (
          // Same weight as the text around it: a bolder glyph is wider, and the caret would drift off.
          <span
            key={index}
            className="rounded-[4px] py-[1px] text-[var(--cf-accent)]"
            style={{ background: "color-mix(in oklab, var(--cf-accent) 18%, transparent)" }}
          >
            {part.text}
          </span>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
      {/* A last line break is a line the textarea shows; a layer would drop it without something on it. */}
      {text.endsWith("\n") && " "}
    </div>
  );
}
