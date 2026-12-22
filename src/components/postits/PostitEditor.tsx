import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Bold, Code, Heading, Italic, List, ListOrdered, ListTodo, Strikethrough, type LucideIcon } from "lucide-react";
import { useT } from "../../state/languageStore";
import { isMac } from "../../lib/platform";
import { codeHtml, codeText, plainLines, toHtml, toMarkdown } from "../../lib/postitMarkdown";

/**
 * A pósit's text with formatting (user, 2026-12-16): bold, italic, struck, a title, lists, tasks
 * and code, from a bar under the note while it is being written, from the keys, or by typing the
 * Markdown at a line's start («- », «1. », «[] », «# »). What is kept is the Markdown
 * (`lib/postitMarkdown`), in the note's same text.
 *
 * The field is the browser's own editable block, left to itself while typing: React writes its HTML
 * once, and again only when the text changes from outside (a restore, another window). Each edit is
 * read back to Markdown and handed to `onChange`.
 */

type Tool = "bold" | "italic" | "strike" | "title" | "bullet" | "number" | "task" | "code";

const mod = (event: { metaKey: boolean; ctrlKey: boolean }) => (isMac() ? event.metaKey : event.ctrlKey);

/** The block the caret is in, directly under the editor or a list item. */
function blockAt(root: HTMLElement): HTMLElement | null {
  const sel = window.getSelection();
  let node: Node | null = sel?.anchorNode ?? null;
  if (!node || !root.contains(node)) return null;
  while (node && node !== root) {
    if (node instanceof HTMLElement && /^(DIV|P|H[1-6]|LI|PRE)$/.test(node.nodeName)) return node;
    node = node.parentNode;
  }
  return null;
}

/** The list the caret is in, if any. */
function listAt(root: HTMLElement): HTMLElement | null {
  const block = blockAt(root);
  const list = block?.closest("ul, ol");
  return list instanceof HTMLElement && root.contains(list) ? list : null;
}

/** Whether the selection sits inside an element of `name`. */
function inside(root: HTMLElement, name: string): HTMLElement | null {
  let node: Node | null = window.getSelection()?.anchorNode ?? null;
  while (node && node !== root) {
    if (node instanceof HTMLElement && node.nodeName === name) return node;
    node = node.parentNode;
  }
  return null;
}

const isLine = (node: Node) => node instanceof HTMLElement && /^(DIV|P|H[1-6]|UL|OL|PRE|BLOCKQUOTE)$/.test(node.nodeName);

/** The whole lines a selection touches, as the editor's own children — the caret's one when nothing
 *  is selected. Words straight under the editor (the browser's first line) go together. */
function linesOf(root: HTMLElement, range: Range): ChildNode[] {
  const all = Array.from(root.childNodes);
  let picked = all.filter((node) => range.intersectsNode(node));
  // A selection that ends at the very start of a line (a triple click) does not take that line.
  const last = picked[picked.length - 1];
  if (picked.length > 1 && isLine(last)) {
    const lead = document.createRange();
    lead.setStart(last, 0);
    lead.setEnd(range.endContainer, range.endOffset);
    if (last.contains(range.endContainer) && lead.toString() === "") picked = picked.slice(0, -1);
  }
  if (picked.length === 0) return [];
  let from = all.indexOf(picked[0]);
  let to = all.indexOf(picked[picked.length - 1]);
  while (from > 0 && !isLine(all[from]) && !isLine(all[from - 1]) && all[from - 1].nodeName !== "BR") from -= 1;
  while (to < all.length - 1 && !isLine(all[to]) && all[to].nodeName !== "BR" && !isLine(all[to + 1])) to += 1;
  return all.slice(from, to + 1);
}

function caretAt(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** Whole lines into one block of code, their breaks and indentation as they were. */
function toCodeBlock(lines: ChildNode[], code: string) {
  const holder = document.createElement("div");
  holder.innerHTML = codeHtml(code);
  const pre = holder.firstChild as HTMLElement;
  lines[0].before(pre);
  lines.forEach((node) => node.remove());
  const text = pre.firstChild;
  if (text) caretAt(text, code.length);
}

/** A block of code back into lines of the note. */
function fromCodeBlock(pre: HTMLElement) {
  const made = codeText(pre)
    .split("\n")
    .map((line) => {
      const div = document.createElement("div");
      if (line) div.textContent = line;
      else div.append(document.createElement("br"));
      return div;
    });
  pre.replaceWith(...made);
  caretAt(made[made.length - 1], made[made.length - 1].childNodes.length);
}

/** Types `text` into a block of code as it is: left to the browser, a new line would split it. */
function typeInCode(pre: HTMLElement, text: string) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const rest = document.createRange();
  rest.selectNodeContents(pre);
  rest.setStart(range.endContainer, range.endOffset);
  // A new line at the very end is only drawn when something follows it.
  const tail = text.endsWith("\n") && rest.toString() === "" ? "\n" : "";
  const node = document.createTextNode(text + tail);
  range.insertNode(node);
  caretAt(node, text.length);
}

/** Enter on the empty last line of a block of code leaves it, for a line under it. */
function leaveCode(pre: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel?.isCollapsed || !sel.anchorNode) return false;
  const before = document.createRange();
  before.selectNodeContents(pre);
  before.setEnd(sel.anchorNode, sel.anchorOffset);
  const after = document.createRange();
  after.selectNodeContents(pre);
  after.setStart(sel.anchorNode, sel.anchorOffset);
  if (!before.toString().endsWith("\n") || after.toString().replace("\n", "") !== "") return false;
  pre.textContent = before.toString().slice(0, -1) || "\n";
  const div = document.createElement("div");
  div.append(document.createElement("br"));
  pre.after(div);
  caretAt(div, 0);
  return true;
}

export function PostitEditor({
  id,
  text,
  onChange,
  editorRef,
}: {
  id: string;
  text: string;
  onChange: (next: string) => void;
  /** Gets the editable block, for the board to focus a new note. */
  editorRef?: { current: HTMLDivElement | null };
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  /** The text this field last handed on: the same coming back is our own edit, not a new value. */
  const emitted = useRef<string | null>(null);
  const [active, setActive] = useState<Record<Tool, boolean>>({} as Record<Tool, boolean>);

  // The HTML, written when the text did not come from this field.
  useEffect(() => {
    const el = box.current;
    if (!el || text === emitted.current) return;
    el.innerHTML = toHtml(text);
    emitted.current = text;
  }, [text]);

  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = box.current;
    return () => {
      editorRef.current = null;
    };
  }, [editorRef]);

  /** Which tools light up for the caret's place. */
  const refreshActive = () => {
    const el = box.current;
    if (!el || !el.contains(window.getSelection()?.anchorNode ?? null)) return;
    const list = listAt(el);
    setActive({
      bold: document.queryCommandState("bold"),
      italic: document.queryCommandState("italic"),
      strike: document.queryCommandState("strikeThrough"),
      title: blockAt(el)?.nodeName === "H3",
      bullet: list?.nodeName === "UL" && !list.hasAttribute("data-tasks"),
      number: list?.nodeName === "OL",
      task: !!list?.hasAttribute("data-tasks"),
      code: !!inside(el, "CODE") || !!inside(el, "PRE"),
    });
  };

  // `refreshActive` reads only refs and a state setter, so the first one serves for good.
  useEffect(() => {
    document.addEventListener("selectionchange", refreshActive);
    return () => document.removeEventListener("selectionchange", refreshActive);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Tidies what the browser left and hands the text on. */
  const emit = () => {
    const el = box.current;
    if (!el) return;
    // A task the browser split off a checked one starts unchecked; one with no mark gets one.
    el.querySelectorAll("ul[data-tasks] > li").forEach((li) => {
      const empty = (li.textContent ?? "").trim() === "";
      if (!li.hasAttribute("data-checked") || empty) li.setAttribute("data-checked", "false");
    });
    // Lists the browser made outside a task list carry no checks.
    el.querySelectorAll("ul:not([data-tasks]) > li[data-checked], ol > li[data-checked]").forEach((li) => li.removeAttribute("data-checked"));
    const next = toMarkdown(el);
    // An emptied field goes back to truly empty, so its placeholder shows.
    if (next === "" && el.innerHTML !== "") el.innerHTML = "";
    emitted.current = next;
    onChange(next);
    refreshActive();
  };

  const run = (tool: Tool) => {
    const el = box.current;
    if (!el) return;
    el.focus();
    document.execCommand("styleWithCSS", false, "false");
    const list = listAt(el);
    // Nothing but code goes in a block of code: the other formats would be written into it.
    if (tool !== "code" && inside(el, "PRE")) return;
    switch (tool) {
      case "bold":
        document.execCommand("bold");
        break;
      case "italic":
        document.execCommand("italic");
        break;
      case "strike":
        document.execCommand("strikeThrough");
        break;
      case "title":
        document.execCommand("formatBlock", false, blockAt(el)?.nodeName === "H3" ? "<div>" : "<h3>");
        break;
      case "bullet":
        if (list?.hasAttribute("data-tasks")) list.removeAttribute("data-tasks");
        else document.execCommand("insertUnorderedList");
        break;
      case "number":
        document.execCommand("insertOrderedList");
        break;
      case "task":
        if (list?.hasAttribute("data-tasks")) {
          document.execCommand("insertUnorderedList");
        } else {
          if (!list || list.nodeName === "OL") document.execCommand("insertUnorderedList");
          const made = listAt(el);
          made?.setAttribute("data-tasks", "");
        }
        break;
      case "code": {
        const code = inside(el, "CODE");
        if (code) {
          code.replaceWith(...Array.from(code.childNodes));
          break;
        }
        const block = inside(el, "PRE");
        if (block) {
          fromCodeBlock(block);
          break;
        }
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) break;
        const range = sel.getRangeAt(0);
        // Several lines, or a line with only the caret in it, make a block that keeps them as they
        // are; part of a line is a mark in it. They used to be run together into one mark.
        const lines = linesOf(el, range);
        const holder = document.createElement("div");
        holder.append(...lines.map((node) => node.cloneNode(true)));
        const whole = plainLines(holder);
        if (sel.isCollapsed || (whole.includes("\n") && (lines.length > 1 || range.toString().includes("\n") || range.cloneContents().querySelector("br, li")))) {
          if (lines.length > 0) {
            toCodeBlock(lines, whole);
          } else {
            const line = document.createElement("div");
            el.append(line);
            toCodeBlock([line], "");
          }
          break;
        }
        const wrap = document.createElement("code");
        wrap.textContent = range.toString();
        range.deleteContents();
        range.insertNode(wrap);
        sel.removeAllRanges();
        const after = document.createRange();
        after.setStartAfter(wrap);
        after.collapse(true);
        sel.addRange(after);
        break;
      }
    }
    emit();
  };

  /** «- », «1. », «[] » or «# » typed at a line's start turns it into that block. */
  const markdownAtLineStart = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const el = box.current;
    const sel = window.getSelection();
    if (!el || !sel || !sel.isCollapsed || sel.rangeCount === 0) return false;
    const block = blockAt(el);
    const range = document.createRange();
    range.setStart(block ?? el, 0);
    range.setEnd(sel.anchorNode!, sel.anchorOffset);
    const before = range.toString();
    const tool: Tool | null =
      before === "-" || before === "*" ? "bullet" : /^\d+\.$/.test(before) ? "number" : before === "[]" || before === "[ ]" ? "task" : before === "#" ? "title" : null;
    if (!tool || (tool !== "title" && listAt(el))) return false;
    event.preventDefault();
    range.deleteContents();
    run(tool);
    return true;
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key.toLowerCase();
    let tool: Tool | null = null;
    if (mod(event) && !event.altKey) {
      if (key === "b" && !event.shiftKey) tool = "bold";
      else if (key === "i" && !event.shiftKey) tool = "italic";
      else if (key === "x" && event.shiftKey) tool = "strike";
      else if (key === "e" && !event.shiftKey) tool = "code";
      else if (key === "h" && event.shiftKey) tool = "title";
    }
    if (tool) {
      event.preventDefault();
      event.stopPropagation();
      run(tool);
      return;
    }
    const code = event.key === "Enter" && !event.nativeEvent.isComposing && box.current ? inside(box.current, "PRE") : null;
    if (code) {
      event.preventDefault();
      if (!leaveCode(code)) typeInCode(code, "\n");
      emit();
      return;
    }
    // Three backquotes and Enter open a block of code, as in any Markdown.
    if (event.key === "Enter" && box.current && !event.nativeEvent.isComposing) {
      const sel = window.getSelection();
      const lines = sel?.isCollapsed && sel.rangeCount > 0 ? linesOf(box.current, sel.getRangeAt(0)) : [];
      if (lines.length > 0 && !listAt(box.current) && lines.map((node) => node.textContent ?? "").join("").trim() === "```") {
        event.preventDefault();
        toCodeBlock(lines, "");
        emit();
        return;
      }
    }
    if (event.key === " " && !inside(box.current ?? document.body, "PRE") && !event.metaKey && !event.ctrlKey && !event.altKey && markdownAtLineStart(event)) return;
    if (event.key === "Tab" && !event.shiftKey && box.current) {
      const pre = inside(box.current, "PRE");
      if (pre) {
        event.preventDefault();
        typeInCode(pre, "  ");
        emit();
        return;
      }
    }
    // Tab nests a list item (Shift+Tab takes it out); outside a list it moves on, as it did.
    if (event.key === "Tab" && box.current && listAt(box.current)) {
      event.preventDefault();
      document.execCommand(event.shiftKey ? "outdent" : "indent");
      emit();
    }
  };

  /** A click on a task's box ticks it. The box is drawn in the item's left padding. */
  const onMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    const li = (event.target as HTMLElement).closest("ul[data-tasks] > li");
    if (!(li instanceof HTMLElement)) return;
    const rect = li.getBoundingClientRect();
    if (event.clientX - rect.left > 22) return;
    event.preventDefault();
    li.setAttribute("data-checked", li.getAttribute("data-checked") === "true" ? "false" : "true");
    emit();
  };

  const keys = (letter: string, shift = false) => (isMac() ? `⌘${shift ? "⇧" : ""}${letter}` : `Ctrl+${shift ? "Shift+" : ""}${letter}`);
  const tools: { tool: Tool; icon: LucideIcon; label: string; gap?: boolean }[] = [
    { tool: "bold", icon: Bold, label: t("postits.fmt.bold", { key: keys("B") }) },
    { tool: "italic", icon: Italic, label: t("postits.fmt.italic", { key: keys("I") }) },
    { tool: "strike", icon: Strikethrough, label: t("postits.fmt.strike", { key: keys("X", true) }) },
    { tool: "title", icon: Heading, label: t("postits.fmt.title", { key: keys("H", true) }), gap: true },
    { tool: "bullet", icon: List, label: t("postits.fmt.bullet") },
    { tool: "number", icon: ListOrdered, label: t("postits.fmt.number") },
    { tool: "task", icon: ListTodo, label: t("postits.fmt.task") },
    { tool: "code", icon: Code, label: t("postits.fmt.code", { key: keys("E") }), gap: true },
  ];

  return (
    <>
      <div
        ref={box}
        data-no-initial-focus
        data-postit-editor={id}
        className="cf-postit-text"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline
        aria-label={t("postits.title")}
        data-placeholder={t("postits.placeholder")}
        spellCheck={false}
        onInput={emit}
        onKeyDown={onKeyDown}
        onMouseDown={onMouseDown}
        onPaste={(event) => {
          // Plain text only: a paste never brings another page's markup in.
          event.preventDefault();
          const text = event.clipboardData.getData("text/plain");
          const pre = box.current ? inside(box.current, "PRE") : null;
          if (pre) {
            typeInCode(pre, text.replace(/\r\n?/g, "\n"));
            emit();
            return;
          }
          document.execCommand("insertText", false, text);
        }}
        onDrop={(event) => event.preventDefault()}
      />
      <div role="toolbar" aria-label={t("postits.fmt.toolbar")} className="cf-postit-bar">
        {tools.map(({ tool, icon: Icon, label, gap }) => (
          <span key={tool} className="contents">
            {gap && <span aria-hidden className="cf-postit-bar-gap" />}
            <button
              type="button"
              data-no-initial-focus
              aria-label={label}
              title={label}
              aria-pressed={!!active[tool]}
              // Keeps the caret and the selection in the text.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => run(tool)}
              className="cf-postit-bar-btn"
            >
              <Icon size={15} strokeWidth={2.1} aria-hidden />
            </button>
          </span>
        ))}
      </div>
    </>
  );
}
