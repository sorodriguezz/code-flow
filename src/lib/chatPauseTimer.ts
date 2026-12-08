import { chatPausesDue } from "./tauri/chatCommands";
import { repoChatPausesDue } from "./tauri/commands";
import { useChatStore } from "../state/chatStore";
import { isMainWindow } from "./windowIdentity";
import { useConversationStore } from "../state/conversationStore";

/** How often the main window asks which paused chats are due. */
const LOOK_EVERY_MS = 30_000;

/**
 * «Continuar sola cuando se reinicie el límite»: carries on each paused chat whose time has come
 * (`chat_pause.rs`), in the chat workspace and in a repository's assistant. Only in the main window, so two windows never carry on the same chat; a chat
 * whose time came while the app was closed carries on a few seconds after it opens.
 *
 * The time is disarmed before the turn starts: a turn that fails (the limit not back after all)
 * leaves the chat for the user, rather than being tried again every 30 seconds.
 */
export function startChatPauseTimer() {
  if (!isMainWindow()) return;
  const look = async () => {
    const due = await chatPausesDue().catch(() => [] as string[]);
    for (const id of due) {
      const store = useConversationStore.getState();
      await store.armPause(id, 0).catch(() => {});
      void store.continuePaused(id);
    }
    const repoDue = await repoChatPausesDue().catch(() => [] as { projectId: string; conversationId: string }[]);
    for (const { projectId, conversationId } of repoDue) {
      const store = useChatStore.getState();
      await store.armPause(conversationId, 0).catch(() => {});
      void store.continuePaused(projectId, conversationId);
    }
  };
  setTimeout(() => void look(), 10_000);
  setInterval(() => void look(), LOOK_EVERY_MS);
}
