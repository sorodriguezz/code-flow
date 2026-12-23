import { readableBlocks } from "../../lib/chatBlocks";
import { plainReply } from "../../lib/followUps";
import { isMac } from "../../lib/platform";
import { isTypingTarget } from "../../lib/keys";
import { usePreferencesStore } from "../../state/preferencesStore";
import { writeClipboardText } from "../../lib/clipboard";
import { translate } from "../../state/languageStore";
import { useToastStore } from "../../state/toastStore";

/**
 * The keys every chat composer shares, and the test that tells two chats on screen apart.
 *
 * # Sending
 *
 * Enter sends and ⇧Enter breaks the line, in every composer — the Chat app's, the assistant's, the
 * agents' and the teams'. Ajustes › IA can make ⌘Enter (Ctrl+Enter) the send key instead, for people
 * who write long messages and send them by accident; Enter is then a new line. Long text boxes — a
 * task's description, a team's brief — always send with ⌘Enter, since a new line is what Enter is
 * for in them.
 *
 * Never while an input method is composing: there Enter accepts a candidate, and sending then posts
 * half a word. `isComposing` says so; `keyCode === 229` is the same thing on the WebKit builds that
 * report it that way instead.
 */

/** The fields of a key event these helpers read — a DOM event or React's. */
interface KeyLike {
  key: string;
  keyCode: number;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
}

/** Whether an input method has this key (a candidate being accepted), so it is not the app's. */
export function isImeKey(event: KeyLike): boolean {
  return Boolean(event.nativeEvent?.isComposing ?? event.isComposing) || event.keyCode === 229;
}

/**
 * Whether a keydown in a composer sends it.
 *
 * `chat` (the default) follows the setting: Enter, or only ⌘Enter when it is on. `long` is a text box
 * where Enter is a new line whatever the setting — it sends with ⌘Enter only. ⌘Enter sends in both,
 * so the key that works everywhere is the same one.
 */
export function isSendKey(event: KeyLike, kind: "chat" | "long" = "chat"): boolean {
  if (event.key !== "Enter" || isImeKey(event)) return false;
  const mac = isMac();
  const mod = mac ? event.metaKey : event.ctrlKey;
  // The other modifier (⌃ on a Mac, the Windows key elsewhere) and Alt are not a send.
  if (event.altKey || (mac ? event.ctrlKey : event.metaKey)) return false;
  if (event.shiftKey) return false;
  if (kind === "long" || usePreferencesStore.getState().chatSendWithModEnter) return mod;
  return true;
}

/**
 * Whether a chat key belongs to the chat holding `element`.
 *
 * The Chat app (`data-chat-surface="view"`) and the assistant panel (`"panel"`) can be on screen at
 * once and answer the same keys. The one the focus is in has them; with the focus nowhere in
 * particular (on `<body>` after a click on empty space) it is the Chat app's, the screen being looked
 * at — the panel's keys need the focus in the panel.
 */
export function ownsChatKey(element: Element | null, event: KeyboardEvent): boolean {
  if (!element || !element.isConnected) return false;
  const target = event.target instanceof Element ? event.target : null;
  const mine = element.closest("[data-chat-surface]");
  const focused = target?.closest("[data-chat-surface]") ?? null;
  if (focused) return focused === mine;
  return mine?.getAttribute("data-chat-surface") === "view";
}

/**
 * Whether Escape is free for "stop the answer": the focus is not in a text field (the composers
 * stop on Escape themselves, after their own menus), and no menu or popover is open over the chat —
 * closing one must not also stop the turn under it.
 */
export function escapeIsFree(event: KeyboardEvent): boolean {
  if (isTypingTarget(event.target)) return false;
  // The trigger of what is open holds the focus after the click that opened it (a chip's popover).
  if (event.target instanceof Element && event.target.closest('[aria-expanded="true"]')) return false;
  if (typeof document === "undefined") return true;
  return !document.querySelector('[role="menu"], [role="listbox"], [role="dialog"], [aria-modal="true"], [aria-haspopup][aria-expanded="true"]');
}

/**
 * ⌘⇧C: the last finished answer of a transcript, onto the clipboard — the text, as the answer's own
 * copy button takes it. Answers whether there was one.
 */
export function copyLastAnswer(messages: readonly { role: string; content: string; isError?: boolean }[]): boolean {
  const last = [...messages].reverse().find((message) => message.role === "assistant" && !message.isError && message.content.trim());
  if (!last) return false;
  void writeClipboardText(readableBlocks(plainReply(last.content))).then(
    () => useToastStore.getState().pushToast(translate("chat.copied"), "success"),
    (error: unknown) => useToastStore.getState().pushToast(String(error)),
  );
  return true;
}
