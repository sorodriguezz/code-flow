import { WINDOW } from "./windowIdentity";
import { windowOnScreen } from "./notifyOnScreen";
import { parseChatIslandRef } from "./chatIslandSync";
import { parseClaudeError } from "./claudeError";
import { chatTabKey, isTabVisible, wsChatTabKey } from "../state/aiPanelStore";

/**
 * What the chat stores need to file a turn's notification honestly: whether the conversation is the
 * one on screen (then the answer was read as it landed, and a card would only repeat it), and
 * whether a failure was the CLI's login rather than the model.
 */

export { windowOnScreen };

/** The conversation this window is a chat island of, if it is one. */
function islandConversation(): string | null {
  const satellite = WINDOW.satellite;
  if (satellite?.kind !== "chat") return null;
  return parseChatIslandRef(satellite.refId)?.conversationId ?? null;
}

/**
 * Whether an assistant conversation (a repository chat, `panel`, or a workspace chat, `ws`) is on
 * screen: in a chat island, the island's own; in the main window, the panel open on its tab.
 */
export function assistantChatOnScreen(surface: "panel" | "ws", conversationId: string, workspaceId: string | null): boolean {
  if (!windowOnScreen()) return false;
  const island = islandConversation();
  if (island !== null) return island === conversationId;
  const key = surface === "panel" ? chatTabKey(conversationId) : wsChatTabKey(conversationId);
  return isTabVisible(key, workspaceId);
}

/** A turn that failed because the CLI's login expired or was never there (`SignInCard`). */
export function isSignInFailure(raw: string): boolean {
  return parseClaudeError(raw).setup?.kind === "not-signed-in";
}

/** Grouping keys, one per conversation, shared by the three chat stores. */
export const chatReplyKey = (conversationId: string) => `chatReply:${conversationId}`;
export const sessionPauseKey = (conversationId: string) => `sessionPause:${conversationId}`;
export const quotaResumeKey = (conversationId: string) => `quotaResume:${conversationId}`;
export const signInKey = (conversationId: string) => `signIn:${conversationId}`;
