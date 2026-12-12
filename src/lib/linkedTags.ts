import type * as Monaco from "monaco-editor";

/**
 * Linked editing for tags outside HTML: renaming `<Card>` renames its `</Card>` as it is typed, in
 * JSX/TSX, XML, Vue and Svelte — what VS Code's `editor.linkedEditing` does there. Monaco's HTML
 * worker already answers for `html`; this answers for the rest, from the text alone.
 */

interface Tag {
  name: string;
  /** Offsets of the name itself. */
  start: number;
  end: number;
  closing: boolean;
  selfClosing: boolean;
}

/** Past this a file is not scanned on every caret move. */
const MAX_TEXT = 400_000;

/** Every tag in `text`, in order. A `<` right after an identifier is a generic (`useState<T>`) or a
 *  comparison, not a tag (a `</` always is one); quotes and `{…}` inside a tag are stepped over to find its `>`. */
export function scanTags(text: string): Tag[] {
  const tags: Tag[] = [];
  const opener = /<(\/?)([A-Za-z][\w.:-]*)/g;
  for (let match = opener.exec(text); match; match = opener.exec(text)) {
    const closing = match[1] === "/";
    // Only an opening `<` can be a generic; `</` is a closing tag wherever it stands (`in</b>`).
    const before = text[match.index - 1] ?? "";
    if (!closing && /[\w$)\]]/.test(before)) continue;
    const start = match.index + 1 + match[1].length;
    const end = start + match[2].length;
    let i = end;
    let depth = 0;
    let quote: string | null = null;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth <= 0) break;
    }
    if (i >= text.length) continue;
    tags.push({ name: match[2], start, end, closing, selfClosing: !closing && text[i - 1] === "/" });
    opener.lastIndex = i + 1;
  }
  return tags;
}

/** The two name ranges `[start, end)` to edit together for a caret at `offset`, or `null`. */
export function linkedTagRanges(text: string, offset: number): [number, number][] | null {
  if (text.length > MAX_TEXT) return null;
  const tags = scanTags(text);
  const stack: Tag[] = [];
  for (const tag of tags) {
    if (tag.selfClosing) continue;
    if (!tag.closing) {
      stack.push(tag);
      continue;
    }
    // Pop to the nearest open tag of this name; an unmatched closing tag pairs with nothing.
    const at = stack.map((open) => open.name).lastIndexOf(tag.name);
    if (at < 0) continue;
    const open = stack[at];
    stack.length = at;
    for (const side of [open, tag]) {
      if (offset >= side.start && offset <= side.end) {
        return [
          [open.start, open.end],
          [tag.start, tag.end],
        ];
      }
    }
  }
  return null;
}

/**
 * The closing tag to insert after a `>` just typed at `offset` (the index right after it), or
 * `null` — VS Code's `autoClosingTags` for JSX/TSX, Vue and Svelte, where Monaco closes nothing.
 *
 * Only an opening tag that this `>` ends: not a self-closing one (`<br />`), not a closing one, not
 * an arrow (`=>`) or a comparison, not a TS generic — `useState<T>` is already skipped by
 * `scanTags` (a `<` right after an identifier), and `<T,>` / `<T extends U>`, the two ways a TSX
 * arrow function declares one, are refused here. Nothing either when the same closing tag already
 * follows the caret.
 */
export function autoCloseTagAt(text: string, offset: number): string | null {
  if (text[offset - 1] !== ">" || text[offset - 2] === "/" || text[offset - 2] === "=") return null;
  // A window is enough: a tag is never thousands of characters long, and the scan stays cheap.
  const from = Math.max(0, offset - 4000);
  const tags = scanTagEnds(text.slice(from, offset));
  const last = tags[tags.length - 1];
  if (!last || last.closing || last.selfClosing || last.gt !== offset - from - 1) return null;
  // A tag written in a `//` comment is text, not markup.
  const lt = from + last.start - 1;
  const lineStart = text.lastIndexOf("\n", lt) + 1;
  if (/\/\/|^\s*\*/.test(text.slice(lineStart, lt))) return null;
  const inside = text.slice(from + last.end, offset - 1);
  if (/^\s*(,|extends\b)/.test(inside)) return null;
  const close = `</${last.name}>`;
  if (text.startsWith(close, offset)) return null;
  return last.name;
}

/** `scanTags`, keeping where each tag's `>` is. */
function scanTagEnds(text: string): (Tag & { gt: number })[] {
  const out: (Tag & { gt: number })[] = [];
  const opener = /<(\/?)([A-Za-z][\w.:-]*)/g;
  for (let match = opener.exec(text); match; match = opener.exec(text)) {
    const closing = match[1] === "/";
    const before = text[match.index - 1] ?? "";
    if (!closing && /[\w$)\]]/.test(before)) continue;
    const start = match.index + 1 + match[1].length;
    const end = start + match[2].length;
    let i = end;
    let depth = 0;
    let quote: string | null = null;
    for (; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth <= 0) break;
    }
    if (i >= text.length) continue;
    out.push({ name: match[2], start, end, closing, selfClosing: !closing && text[i - 1] === "/", gt: i });
    opener.lastIndex = i + 1;
  }
  return out;
}

/** Files whose tags `autoCloseTagAt` closes — the ones Monaco's own HTML support does not reach. */
export const AUTO_CLOSE_TAG_FILES = /\.(jsx|tsx|vue|svelte)$/i;

let installed = false;

export function installLinkedTags(monaco: typeof Monaco): void {
  if (installed) return;
  installed = true;
  const files = /\.(jsx|tsx|xml|svg|vue|svelte|xaml|csproj|plist)$/i;
  monaco.languages.registerLinkedEditingRangeProvider(["javascript", "typescript", "xml", "vue", "svelte"], {
    provideLinkedEditingRanges: (model, position) => {
      if (!files.test(model.uri.path)) return undefined;
      const ranges = linkedTagRanges(model.getValue(), model.getOffsetAt(position));
      if (!ranges) return undefined;
      return {
        ranges: ranges.map(([start, end]) => {
          const from = model.getPositionAt(start);
          const to = model.getPositionAt(end);
          return new monaco.Range(from.lineNumber, from.column, to.lineNumber, to.column);
        }),
        wordPattern: /[A-Za-z][\w.:-]*/,
      };
    },
  });
}
