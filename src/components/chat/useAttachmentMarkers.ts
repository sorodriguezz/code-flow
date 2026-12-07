import { useRef, type RefObject } from "react";
import type { ChatAttachment } from "../../lib/tauri/chatCommands";
import { caretOutside, dropMarkers, insertMarker, resolveEdit } from "../../lib/attachmentMarkers";

/**
 * A composer's attachments and their `[[n]]` markers kept together (`lib/attachmentMarkers`): each
 * file staged puts its marker in the text where the caret was, the chip's × takes the marker out,
 * and deleting the marker from the text removes the file — the later ones renumbered either way.
 * One rule for every composer that takes files: the assistant's two chats and the Chat app.
 */
/** What never belongs in a message box: controls but tab and line breaks, U+FFFC, U+FFFD, private-use and unassigned. */
const NOT_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFC\uFFFD\p{Co}\p{Cn}]/gu;

export function useAttachmentMarkers({
  boxRef,
  draft,
  setDraft,
  staged,
  remove,
}: {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  /** The draft as it is now — read at call time, not from the render that made the handler. */
  draft: () => string;
  /** Writes the draft; `caret` is where the caret should land. */
  setDraft: (text: string, caret: number) => void;
  staged: ChatAttachment[];
  remove: (id: string) => void;
}) {
  const stagedRef = useRef(staged);
  stagedRef.current = staged;
  /** Where the caret was last, to tell which way an arrow walked into a marker. */
  const lastCaret = useRef<number | null>(null);

  const moveCaret = (caret: number, focus: boolean) =>
    requestAnimationFrame(() => {
      const box = boxRef.current;
      if (!box) return;
      if (focus) box.focus();
      box.setSelectionRange(caret, caret);
    });

  /** Where the next marker goes: the caret, which the box keeps while a menu or a drop has focus. */
  const caretNow = () => {
    const box = boxRef.current;
    const text = draft();
    return box && box.value === text ? box.selectionStart : text.length;
  };

  /**
   * Runs each attempt in turn; every one that staged a file (answered something truthy) puts its
   * marker after the previous one. The caret is read once, before the first file lands.
   */
  const attachAll = async (attempts: readonly (() => Promise<unknown>)[]) => {
    let at = caretNow();
    let count = stagedRef.current.length;
    for (const attempt of attempts) {
      if (!(await attempt())) continue;
      const placed = insertMarker(draft(), at, ++count);
      setDraft(placed.text, placed.caret);
      moveCaret(placed.caret, true);
      at = placed.caret;
    }
  };

  /** The chip's ×: the file goes, and its marker with it. */
  const removeStaged = (id: string) => {
    const n = stagedRef.current.findIndex((file) => file.id === id) + 1;
    remove(id);
    if (n === 0) return;
    const text = dropMarkers(draft(), [n]);
    setDraft(text, Math.min(caretNow(), text.length));
  };

  /**
   * The box's change. A marker is one piece: deleting any part of it deletes all of it and removes
   * its file, and text typed inside it lands after it (`resolveEdit`).
   */
  const edit = (typed: string, typedCaret: number) => {
    // Only text gets in: a character no font draws — a control, the object-replacement mark a drop
    // or a system suggestion can leave, a private-use or unassigned code point — came in as a row of
    // empty boxes after a file was dropped (user report, 2026-12-07).
    const next = typed.replace(NOT_TEXT, "");
    const caret = typedCaret - (typed.slice(0, typedCaret).length - typed.slice(0, typedCaret).replace(NOT_TEXT, "").length);
    if (next !== typed) moveCaret(caret, false);
    const resolved = resolveEdit(draft(), next, stagedRef.current.length);
    if (!resolved) {
      setDraft(next, caret);
      lastCaret.current = caret;
      return;
    }
    for (const n of resolved.lost) {
      const file = stagedRef.current[n - 1];
      if (file) remove(file.id);
    }
    setDraft(resolved.text, resolved.caret);
    lastCaret.current = resolved.caret;
    moveCaret(resolved.caret, false);
  };

  /**
   * The caret moved (a click, an arrow): never left inside a marker. Walking left it lands before
   * the marker, otherwise after it, so arrows step over `[[n]]` as over one character. Answers where
   * the caret is.
   */
  const snap = (box: HTMLTextAreaElement) => {
    const { selectionStart: start, selectionEnd: end } = box;
    if (start === end) {
      const outside = caretOutside(box.value, start, stagedRef.current.length, lastCaret.current);
      if (outside !== null) {
        box.setSelectionRange(outside, outside);
        lastCaret.current = outside;
        return outside;
      }
    }
    lastCaret.current = start;
    return start;
  };

  return { attachAll, removeStaged, edit, snap };
}
