import { Marked } from "marked";
import DOMPurify from "dompurify";
import { chatLocalFile } from "./chatLocalFiles";

const LOCAL_IMAGE_ATTRIBUTE = "data-cf-local-image";
const LOCAL_LINK_ATTRIBUTE = "data-cf-local-file";
const LOCAL_LINK_CLASS = "cf-local-file";
const ESCAPE_PATTERN = /[&<>"']/g;
const ESCAPED_CHARACTERS: Record<string, string> = {
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
};
const SANITIZE_OPTIONS = { ADD_ATTR: ["target", LOCAL_IMAGE_ATTRIBUTE, LOCAL_LINK_ATTRIBUTE] };
const RELATIVE_ROOT = ".";

function escapeAttribute(value: string): string {
  return value.replace(ESCAPE_PATTERN, (character) => ESCAPED_CHARACTERS[character]);
}

const chatParser = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    link(token) {
      const local = chatLocalFile(token.href, RELATIVE_ROOT);
      if (!local) return false;
      const href = escapeAttribute(token.href);
      const text = this.parser.parseInline(token.tokens);
      return `<span class="${LOCAL_LINK_CLASS}" ${LOCAL_LINK_ATTRIBUTE}="${href}" title="${href}">${text}</span>`;
    },
    image(token) {
      const local = chatLocalFile(token.href, RELATIVE_ROOT);
      if (!local) return false;
      const href = escapeAttribute(token.href);
      const alt = escapeAttribute(token.text);
      return `<img ${LOCAL_IMAGE_ATTRIBUTE}="${href}" alt="${alt}">`;
    },
  },
});

/**
 * How much rendered HTML is kept, counted in characters of source plus output — a few long
 * transcripts' worth. Past it the entries used longest ago go first.
 */
const RENDERED_BUDGET = 4_000_000;

/**
 * Sanitised HTML by Markdown source, most recently used last (a `Map` keeps insertion order).
 *
 * Every bubble renders its answer through here when it mounts, and bubbles mount far more often
 * than answers change: opening a chat, coming back to one, a tab put back in the assistant panel,
 * a workspace switch that remounts the panel's chats (`AiPanel` keeps only the current
 * workspace's alive). `marked` plus DOMPurify is a few hundred microseconds per answer — measured
 * 2026-12-09 at ~30 ms per 120 answers for `marked` alone, before the sanitiser's DOM parse — and a
 * long chat paid all of it again on every one of those mounts, on the main thread, in the click
 * that opened it. The output is a pure function of the source (the parser and the sanitiser's
 * options are fixed at module load, and nothing adds hooks), so the second render of the same text
 * is the first one's string.
 */
const rendered = new Map<string, string>();
let renderedSize = 0;

export function renderChatMarkdown(source: string): string {
  const kept = rendered.get(source);
  if (kept !== undefined) {
    rendered.delete(source);
    rendered.set(source, kept);
    return kept;
  }
  const html = DOMPurify.sanitize(chatParser.parse(source, { async: false }), SANITIZE_OPTIONS);
  rendered.set(source, html);
  renderedSize += source.length + html.length;
  for (const [oldest, output] of rendered) {
    if (renderedSize <= RENDERED_BUDGET) break;
    rendered.delete(oldest);
    renderedSize -= oldest.length + output.length;
  }
  return html;
}
