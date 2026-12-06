/**
 * Which window shows a question an agent is waiting on.
 *
 * A question of a chat turn says which chat it comes from (`agentcli::origin` in the backend). That
 * chat may be a tab of the main window's panel or a window of its own; the question belongs where
 * the chat is, so the user answers it looking at the conversation that asked.
 *
 * The rule is written so a question can never be left with no window showing it — a shell is
 * blocked on the answer:
 *
 * - The main window shows every question, except one whose chat is in a window of its own **and**
 *   that window has said it took it (`claimed`). A window that does not say so within
 *   {@link CLAIM_GRACE_MS} — it was still opening, it is gone — loses the question back to the main
 *   window (`waited`).
 * - When the chat's window closes, its conversation leaves `islands` and its questions are the main
 *   window's again.
 * - A question that arrived while its chat was in the main window is the main window's for good
 *   (`waited` from the start): a window the chat moves to later never heard of it. The same when a
 *   chat's window starts its page over: what the page before it had taken is `waited` again.
 * - A question answered anywhere is taken down everywhere (the backend says so), so one shown twice
 *   after a slow claim is still answered once.
 */

/** The chat a question comes from, as the backend sends it. */
export interface AskChat {
  /** The assistant's chat of one repository, the workspace chat, or a conversation of the Chat app. */
  kind: "repo" | "workspace" | "chat";
  conversationId: string;
  workspaceId: string;
  projectId?: string;
}

interface Routed {
  id: string;
  chat?: AskChat;
}

/** How long the main window waits for a chat's own window to take a question before showing it. */
export const CLAIM_GRACE_MS = 1_500;

/** Whether a chat's own window is the one that should show `ask`. */
export function heldByIsland(ask: Routed, islands: ReadonlySet<string>): boolean {
  return ask.chat !== undefined && islands.has(ask.chat.conversationId);
}

/** The questions the main window shows, oldest first. */
export function asksForMain<T extends Routed>(
  pending: readonly T[],
  islands: ReadonlySet<string>,
  claimed: ReadonlySet<string>,
  waited: ReadonlySet<string>,
): T[] {
  return pending.filter((ask) => {
    if (!heldByIsland(ask, islands)) return true;
    if (claimed.has(ask.id)) return false;
    return waited.has(ask.id);
  });
}

/** Whether a chat's own window takes `ask`: only a question of the conversation it holds. */
export function isForIsland(ask: Routed, conversationId: string | null): boolean {
  return conversationId !== null && ask.chat?.conversationId === conversationId;
}

/** The questions of `conversationId` a window that started its page over no longer has: their ids,
 *  for the main window to show again. */
export function forgottenBy(pending: readonly Routed[], conversationId: string): string[] {
  return pending.filter((ask) => ask.chat?.conversationId === conversationId).map((ask) => ask.id);
}
