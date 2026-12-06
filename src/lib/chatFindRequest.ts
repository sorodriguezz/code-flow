/**
 * «Open this chat at what I searched for»: a search result in the assistant's Inbox opens its chat
 * with the find bar already on the words that matched, at the first place they appear.
 *
 * The chat may not be mounted when the result is clicked — its tab opens and its transcript is read
 * from disk after — so the request is left here for the chat to take when it can, and announced for
 * one that is already on screen.
 */
export const CHAT_FIND_EVENT = "cf:chat-find";

const pending = new Map<string, string>();

/** Asks the chat of `conversationId` to open its find bar on `query`. A blank query asks nothing. */
export function requestChatFind(conversationId: string, query: string): void {
  const text = query.trim();
  if (!text) return;
  pending.set(conversationId, text);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CHAT_FIND_EVENT, { detail: conversationId }));
}

/** The query waiting for `conversationId`, taken — it is asked once. */
export function takeChatFind(conversationId: string): string | null {
  const text = pending.get(conversationId) ?? null;
  pending.delete(conversationId);
  return text;
}
