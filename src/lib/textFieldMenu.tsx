import { createRoot, type Root } from "react-dom/client";
import { Clipboard, Copy, Scissors } from "lucide-react";
import { ContextMenu, type MenuItem } from "../components/common/ContextMenu";
import { translate } from "../state/languageStore";
import { clipboardReadText } from "./tauri/commands";
import { writeClipboardText } from "./clipboard";

/**
 * The app's own menu for a right-click in a text field: Cortar, Copiar, Pegar — nothing else.
 *
 * The platform's menu used to open there (`contextMenuGuard` let it through so right-click-paste kept
 * working): on macOS that is Writing Tools, Spelling and Grammar, Substitutions, Font, Speech,
 * Paragraph Direction and AutoFill, in the system's look, over a pósit (2026-12-14: "no debería
 * mostrarse ese menú… quizás un copiar, cortar o pegar pero no más que eso y en un menú propio de la
 * app").
 *
 * The edits go through `execCommand("insertText" | "delete")` on the field itself, so they land as
 * typing does: React's `onChange` fires and ⌘Z undoes them. Paste reads the system clipboard through
 * the app (`clipboard_read_text`) rather than `navigator.clipboard`, whose read in WebKit raises the
 * system's own «Pegar» bubble first — another native control in the way.
 */

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function close(): void {
  root?.render(<></>);
}

/** The selection in `field` when the menu opened: offsets in an input or a textarea (some input
 *  types have none), a range in an editable element. */
type Held = { start: number | null; end: number | null; range: Range | null; text: string };

function hold(field: Field): Held {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    let start: number | null = null;
    let end: number | null = null;
    try {
      start = field.selectionStart;
      end = field.selectionEnd;
    } catch {
      // `email`, `number`… have no selection API.
    }
    const text = start !== null && end !== null ? field.value.slice(start, end) : (window.getSelection()?.toString() ?? "");
    return { start, end, range: null, text };
  }
  const selection = window.getSelection();
  const range = selection && selection.rangeCount > 0 && field.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
  return { start: null, end: null, range, text: range?.toString() ?? "" };
}

/** Puts the caret and selection back where the menu found them — clicking the menu took focus. */
function restore(field: Field, held: Held): void {
  field.focus();
  if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && held.start !== null && held.end !== null) {
    try {
      field.setSelectionRange(held.start, held.end);
    } catch {
      // No selection API on this type: the caret stays where focus put it.
    }
  } else if (held.range) {
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(held.range);
  }
}

function editable(field: Field): boolean {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) return !field.readOnly && !field.disabled;
  return field.isContentEditable;
}

/** The three entries, for `field` as it is when the menu opens. */
export function textFieldItems(field: Field, held: Held): MenuItem[] {
  const writable = editable(field);
  const selected = held.text.length > 0;
  return [
    {
      label: translate("editor.cut"),
      icon: Scissors,
      disabled: !writable || !selected,
      onClick: () => {
        void writeClipboardText(held.text).then(() => {
          restore(field, held);
          document.execCommand("delete");
        });
      },
    },
    {
      label: translate("editor.copy"),
      icon: Copy,
      disabled: !selected,
      onClick: () => void writeClipboardText(held.text),
    },
    {
      label: translate("editor.paste"),
      icon: Clipboard,
      disabled: !writable,
      onClick: () => {
        void clipboardReadText()
          .then((text) => {
            if (!text) return;
            restore(field, held);
            document.execCommand("insertText", false, text);
          })
          .catch(() => {});
      },
    },
  ];
}

/** Opens the menu at the pointer for a right-click in `field`. */
export function openTextFieldMenu(field: Field, x: number, y: number): void {
  if (!host) {
    host = document.createElement("div");
    host.dataset.textFieldMenu = "";
    document.body.appendChild(host);
    root = createRoot(host);
  }
  const held = hold(field);
  root?.render(<ContextMenu key={`${x}:${y}:${Date.now()}`} x={x} y={y} items={textFieldItems(field, held)} onClose={close} />);
}
