/**
 * The pósits' formatting (user, 2026-12-16: «negritas, tachado, lista y cosas así»), kept as a small
 * Markdown in the note's same `text`, so what was written before reads as it did, the backup copies
 * the same string, and a note stays plain text wherever it is read.
 *
 * Only what the toolbar makes:
 *
 * - blocks: a paragraph, a title (`# `), a list (`- `), a numbered list (`1. `), a task (`- [ ] ` and
 *   `- [x] `), nested two spaces a level;
 * - marks: `**bold**`, `*italic*`, `~~struck~~` and `` `code` ``. A backslash keeps a character as
 *   written.
 *
 * `toHtml` builds the editor's HTML from the text, escaping everything that is not one of those, so
 * a note never carries markup of its own; `toMarkdown` reads the edited DOM back. The DOM side takes
 * a minimal node shape, so it is tested without a browser.
 */

// ------------------------------------------------------------------------------------ text → HTML

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Characters a backslash keeps as written. */
const ESCAPABLE = /\\([\\*~`#\-+[\]().!_])/g;
const HOLD_OPEN = "";
const HOLD_CLOSE = "";

/** One line's marks, as HTML. */
export function inlineHtml(source: string): string {
  // Escaped characters step aside first, so they never open or close a mark.
  const held: string[] = [];
  const text = source.replace(ESCAPABLE, (_, ch: string) => {
    held.push(ch);
    return `${HOLD_OPEN}${held.length - 1}${HOLD_CLOSE}`;
  });
  const restore = (s: string) => s.replace(/(\d+)/g, (_, i: string) => escapeHtml(held[Number(i)] ?? ""));
  return text
    .split(/(`[^`]+`)/)
    .map((part) => {
      if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
        return `<code>${restore(escapeHtml(part.slice(1, -1)))}</code>`;
      }
      const html = escapeHtml(part)
        .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<b>$1</b>")
        .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<s>$1</s>")
        .replace(/(^|[^*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?!\*)/g, "$1<i>$2</i>");
      return restore(html);
    })
    .join("");
}

type Line =
  | { kind: "p"; text: string }
  | { kind: "h"; text: string }
  | { kind: "item"; list: "ul" | "ol" | "tasks"; depth: number; text: string; checked?: boolean };

function readLine(raw: string): Line {
  const indent = /^[ \t]*/.exec(raw)?.[0] ?? "";
  const depth = Math.floor(indent.replace(/\t/g, "  ").length / 2);
  const rest = raw.slice(indent.length);
  let m = /^[-*+] \[( |x|X)\] ?(.*)$/.exec(rest);
  if (m) return { kind: "item", list: "tasks", depth, text: m[2], checked: m[1] !== " " };
  m = /^[-*+] (.*)$/.exec(rest);
  if (m) return { kind: "item", list: "ul", depth, text: m[1] };
  m = /^\d+[.)] (.*)$/.exec(rest);
  if (m) return { kind: "item", list: "ol", depth, text: m[1] };
  m = /^#{1,6} (.*)$/.exec(raw);
  if (m) return { kind: "h", text: m[1] };
  return { kind: "p", text: raw };
}

const listOpen = (list: "ul" | "ol" | "tasks") => (list === "tasks" ? '<ul data-tasks="">' : `<${list}>`);
const listClose = (list: "ul" | "ol" | "tasks") => (list === "ol" ? "</ol>" : "</ul>");

/** The editor's HTML for a note's text. Empty text gives an empty editor (its placeholder shows). */
export function toHtml(text: string): string {
  if (!text) return "";
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map(readLine);
  let html = "";
  // The lists open at each depth, innermost last.
  const open: ("ul" | "ol" | "tasks")[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) html += `</li>${listClose(open.pop()!)}`;
  };
  for (const line of lines) {
    if (line.kind !== "item") {
      closeTo(0);
      html += line.kind === "h" ? `<h3>${inlineHtml(line.text) || "<br>"}</h3>` : `<div>${inlineHtml(line.text) || "<br>"}</div>`;
      continue;
    }
    // A list never jumps more than one level in.
    const depth = Math.min(line.depth, open.length);
    // Back out of deeper lists; a different kind of list at this level starts a new one.
    if (open.length > depth + 1) closeTo(depth + 1);
    if (open.length === depth + 1 && open[depth] !== line.list) closeTo(depth);
    if (open.length === depth + 1) {
      html += "</li>";
    } else {
      html += listOpen(line.list);
      open.push(line.list);
    }
    const checked = line.list === "tasks" ? ` data-checked="${line.checked ? "true" : "false"}"` : "";
    html += `<li${checked}>${inlineHtml(line.text) || "<br>"}`;
  }
  closeTo(0);
  return html;
}

// ------------------------------------------------------------------------------------ DOM → text

/** What the reader needs of a DOM node — real nodes fit it, and so do the tests' fakes. */
export interface NodeLike {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<NodeLike>;
  getAttribute?: (name: string) => string | null;
  style?: { fontWeight?: string; fontStyle?: string; textDecoration?: string; textDecorationLine?: string };
}

const TEXT = 3;
const ELEMENT = 1;
const kids = (node: NodeLike) => Array.from(node.childNodes);

/** A written character that would otherwise read as a mark. */
const escapeText = (text: string) => text.replace(/([\\*~`])/g, "\\$1");

/** `**`, keeping the edges' spaces outside so the marks still read as marks. */
function wrap(inner: string, mark: string): string {
  const core = inner.trim();
  if (!core) return inner;
  const lead = inner.slice(0, inner.length - inner.trimStart().length);
  const trail = inner.slice(inner.trimEnd().length);
  return `${lead}${mark}${core}${mark}${trail}`;
}

const isBlock = (name: string) => /^(DIV|P|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE)$/.test(name);

/** A run of inline content, as Markdown. Line breaks inside a block come back as spaces in a list
 *  item (a Markdown line is one item) and as new lines elsewhere. */
function inline(nodes: NodeLike[], inItem: boolean): string {
  let out = "";
  nodes.forEach((node, index) => {
    if (node.nodeType === TEXT) {
      out += escapeText((node.textContent ?? "").replace(/ /g, " ").replace(/​/g, ""));
      return;
    }
    if (node.nodeType !== ELEMENT) return;
    const name = node.nodeName.toUpperCase();
    if (name === "BR") {
      // The browser's placeholder at a block's end is not a line.
      if (index < nodes.length - 1) out += inItem ? " " : "\n";
      return;
    }
    if (name === "UL" || name === "OL") return; // a nested list is its own lines
    if (name === "CODE") {
      const code = (node.textContent ?? "").replace(/`/g, "'");
      out += code ? `\`${code}\`` : "";
      return;
    }
    let inner = inline(kids(node), inItem);
    const style = node.style ?? {};
    const bold = name === "B" || name === "STRONG" || /^(bold|[6-9]00)$/.test(style.fontWeight ?? "");
    const italic = name === "I" || name === "EM" || style.fontStyle === "italic";
    const struck =
      name === "S" || name === "STRIKE" || name === "DEL" || /line-through/.test(`${style.textDecoration ?? ""} ${style.textDecorationLine ?? ""}`);
    if (struck) inner = wrap(inner, "~~");
    if (italic) inner = wrap(inner, "*");
    if (bold) inner = wrap(inner, "**");
    out += inner;
  });
  return out;
}

/** A paragraph's text that would read as a list, a task or a title is kept as written. */
const guardLineStart = (text: string) => text.replace(/^(\s*)([-*+#]|\d+[.)])(?= )/, "$1\\$2");

function listLines(list: NodeLike, depth: number, out: string[]) {
  const name = list.nodeName.toUpperCase();
  const tasks = name === "UL" && list.getAttribute?.("data-tasks") != null;
  let n = 0;
  for (const child of kids(list)) {
    const childName = child.nodeName.toUpperCase();
    if (childName === "UL" || childName === "OL") {
      // Indenting can put a list straight inside a list.
      listLines(child, depth + 1, out);
      continue;
    }
    if (childName !== "LI") continue;
    n += 1;
    const pad = "  ".repeat(depth);
    const prefix = tasks ? `- [${child.getAttribute?.("data-checked") === "true" ? "x" : " "}] ` : name === "OL" ? `${n}. ` : "- ";
    out.push(`${pad}${prefix}${inline(kids(child), true).trim()}`);
    for (const nested of kids(child)) {
      const nestedName = nested.nodeName.toUpperCase();
      if (nestedName === "UL" || nestedName === "OL") listLines(nested, depth + 1, out);
    }
  }
}

/** The note's text for the editor's DOM. */
export function toMarkdown(root: NodeLike): string {
  const out: string[] = [];
  // Inline content straight under the root (the browser's first line, before any block).
  let loose: NodeLike[] = [];
  const flush = () => {
    if (!loose.length) return;
    for (const line of inline(loose, false).split("\n")) out.push(guardLineStart(line));
    loose = [];
  };
  for (const node of kids(root)) {
    const name = node.nodeType === ELEMENT ? node.nodeName.toUpperCase() : "";
    if (!isBlock(name)) {
      loose.push(node);
      continue;
    }
    flush();
    if (name === "UL" || name === "OL") listLines(node, 0, out);
    else if (/^H[1-6]$/.test(name)) out.push(`# ${inline(kids(node), true).trim()}`);
    else {
      // A block can hold a list of its own (a paste, or the browser's own nesting).
      if (kids(node).some((k) => isBlock(k.nodeName.toUpperCase()))) {
        out.push(...toMarkdown(node).split("\n"));
        continue;
      }
      for (const line of inline(kids(node), false).split("\n")) out.push(guardLineStart(line));
    }
  }
  flush();
  // No trailing empty lines: the browser leaves one behind after a deletion.
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  return out.join("\n");
}
