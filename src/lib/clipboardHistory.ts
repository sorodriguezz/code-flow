import type { TranslationKey } from "./i18n/translations";
import {
  clipboardHistoryCopy,
  clipboardHistoryGet,
  type ClipItem,
} from "./tauri/clipboardHistoryCommands";

/**
 * What the clipboard tray and the quick-paste list share: how a kind is named and coloured, how old
 * a copy reads, and where a picked or dropped item goes (`deliver`).
 */

export const KIND_LABEL: Record<ClipItem["kind"], TranslationKey> = {
  text: "clip.kind.text",
  code: "clip.kind.code",
  command: "clip.kind.command",
  link: "clip.kind.link",
  json: "clip.kind.json",
  path: "clip.kind.path",
  color: "clip.kind.color",
  image: "clip.kind.image",
  secret: "clip.kind.secret",
};

export const KIND_COLOR: Record<ClipItem["kind"], string> = {
  text: "var(--cf-text-muted)",
  code: "var(--cf-accent)",
  command: "var(--cf-success)",
  link: "var(--cf-accent-pair)",
  json: "var(--cf-accent)",
  path: "var(--cf-success)",
  color: "var(--cf-warning)",
  image: "var(--cf-warning)",
  secret: "var(--cf-danger)",
};

/** The kinds shown in a monospaced box. */
export const MONO_KINDS = new Set<ClipItem["kind"]>([
  "code",
  "command",
  "json",
  "path",
]);

export function ago(
  at: number,
  now: number,
): { key: TranslationKey; n: number } {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return { key: "clip.ago.now", n: 0 };
  if (minutes < 60) return { key: "clip.ago.min", n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { key: "clip.ago.hour", n: hours };
  return { key: "clip.ago.day", n: Math.floor(hours / 24) };
}

/** One line that names an item — the quick-paste row, the "next one out" notice. */
export function firstLine(item: ClipItem): string {
  if (item.image) return `${item.image.width} × ${item.image.height}`;
  return (
    item.text
      .split("\n")
      .find((line) => line.trim())
      ?.trim() ?? ""
  );
}

/** The one that the next copy pushes out: the oldest not pinned, once the ten are full. */
export function leaving(items: ClipItem[], limit = 10): ClipItem | null {
  if (items.filter((item) => !item.pinned).length < limit) return null;
  for (let i = items.length - 1; i >= 0; i--)
    if (!items[i].pinned) return items[i];
  return null;
}

/** The order the strip and quick paste show: pinned first, so a pinned copy keeps its key (⌘1, ⌘2…)
 *  whatever is copied after it; then the rest, newest first. Each group keeps the backend's order. */
export function ordered(items: ClipItem[]): ClipItem[] {
  return [...items.filter((item) => item.pinned), ...items.filter((item) => !item.pinned)];
}

/** The loose copies that would leave if the limit went down to `limit`: the oldest past it. Pinned
 *  ones never leave (`clipboard_history::trim`). */
export function leavingAt(items: ClipItem[], limit: number): Set<string> {
  const out = new Set<string>();
  let loose = 0;
  for (const item of items) {
    if (item.pinned) continue;
    loose += 1;
    if (loose > limit) out.add(item.id);
  }
  return out;
}

/** The range the user can pick the limit from, and the picks offered as buttons. */
export const KEEP_MIN = 3;
export const KEEP_MAX = 100;
export const KEEP_PRESETS = [5, 10, 20, 50] as const;

/** The field a text can be typed into at `el`: an input, a text area, an editable block, the
 *  editor's or a terminal's own input, or the box of a chat composer under it. */
export function editableAt(el: Element | null): HTMLElement | null {
  if (!el) return null;
  const direct = el.closest<HTMLElement>(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]), textarea, [contenteditable=""], [contenteditable="true"]',
  );
  if (direct) return direct;
  const monaco = el.closest(".monaco-editor");
  if (monaco)
    return monaco.querySelector<HTMLElement>("textarea, .native-edit-context");
  const xterm = el.closest(".xterm");
  if (xterm)
    return xterm.querySelector<HTMLElement>("textarea.xterm-helper-textarea");
  const chat = el.closest("[data-cf-chat-drop]");
  if (chat) return chat.querySelector<HTMLElement>("textarea");
  return null;
}

/** Types `text` where the caret is in `target`, as typing would — so React, the editor and the
 *  terminal all see an ordinary input. */
function typeInto(target: HTMLElement, text: string): boolean {
  target.focus();
  try {
    if (document.execCommand("insertText", false, text)) return true;
  } catch {
    // Some fields refuse the command; the fallback below writes the value directly.
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  ) {
    target.setRangeText(
      text,
      target.selectionStart ?? target.value.length,
      target.selectionEnd ?? target.value.length,
      "end",
    );
    target.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }
  return false;
}

/**
 * Where an item goes when it is let go over `at` (a drag from the tray) or picked for `at` (the
 * quick-paste list, opened from that field):
 *
 * - a picture or a file over a chat's box or a terminal: attached there (`cf-explorer-drop`, the
 *   explorer's own in-app drop);
 * - a text over anything that takes typing: typed there;
 * - anything else: put back on the system clipboard, ready for ⌘V.
 *
 * A secret goes nowhere: it was never kept.
 */
export async function deliver(
  item: ClipItem,
  at: Element | null,
): Promise<"attached" | "typed" | "copied" | "refused"> {
  if (item.kind === "secret") return "refused";
  const host =
    at?.closest("[data-cf-chat-drop], [data-cf-terminal-drop]") ?? null;
  const file = item.image?.file ?? (item.kind === "path" ? item.text : null);
  if (file && host) {
    host.dispatchEvent(new CustomEvent("cf-explorer-drop", { detail: [file] }));
    return "attached";
  }
  if (!item.image) {
    const target = editableAt(at);
    if (target) {
      const text = item.truncated
        ? await clipboardHistoryGet(item.id)
        : item.text;
      if (typeInto(target, text)) return "typed";
    }
  }
  await clipboardHistoryCopy(item.id);
  return "copied";
}
