import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { useT } from "../../state/languageStore";
import { isMac } from "../../lib/platform";
import { toHtml, toMarkdown } from "../../lib/postitMarkdown";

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
    if (node instanceof HTMLElement && /^(DIV|P|H[1-6]|LI)$/.test(node.nodeName)) return node;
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
      code: !!inside(el, "CODE"),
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
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0 || sel.isCollapsed) break;
        const range = sel.getRangeAt(0);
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
    if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey && markdownAtLineStart(event)) return;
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
  const tools: { tool: Tool; glyph: string; label: string; className?: string; gap?: boolean }[] = [
    { tool: "bold", glyph: "B", label: t("postits.fmt.bold", { key: keys("B") }), className: "font-extrabold" },
    { tool: "italic", glyph: "I", label: t("postits.fmt.italic", { key: keys("I") }), className: "italic font-serif" },
    { tool: "strike", glyph: "S", label: t("postits.fmt.strike", { key: keys("X", true) }), className: "line-through" },
    { tool: "title", glyph: "H", label: t("postits.fmt.title", { key: keys("H", true) }), className: "font-bold", gap: true },
    { tool: "bullet", glyph: "•", label: t("postits.fmt.bullet"), className: "text-[17px]" },
    { tool: "number", glyph: "1.", label: t("postits.fmt.number"), className: "font-mono text-[11px]" },
    { tool: "task", glyph: "☐", label: t("postits.fmt.task"), className: "text-[15px]" },
    { tool: "code", glyph: "`", label: t("postits.fmt.code", { key: keys("E") }), className: "font-mono", gap: true },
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
          document.execCommand("insertText", false, event.clipboardData.getData("text/plain"));
        }}
        onDrop={(event) => event.preventDefault()}
      />
      <div role="toolbar" aria-label={t("postits.fmt.toolbar")} className="cf-postit-bar">
        {tools.map(({ tool, glyph, label, className, gap }) => (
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
              className={`cf-postit-bar-btn ${className ?? ""}`}
            >
              {glyph}
            </button>
          </span>
        ))}
      </div>
    </>
  );
}
