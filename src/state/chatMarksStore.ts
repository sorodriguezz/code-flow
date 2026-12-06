import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { CHAT_MARKS_PREFIX, EMPTY_MARKS, chatMarksKey, forgetMarks, parseChatMarks, setArchived, setPinned, type ChatMarks } from "../lib/chatMarks";
import { registerTabPinnedProbe } from "./aiPanelStore";

/**
 * The assistant panel's pinned and archived chats, per workspace — see `lib/chatMarks`. One settings
 * row each, so every window (the main one, a chat island) lists the same thing.
 */
interface ChatMarksState {
  byWorkspace: Record<string, ChatMarks>;
  ensureLoaded: (workspaceId: string) => Promise<void>;
  pin: (workspaceId: string, conversationId: string, on: boolean) => void;
  archive: (workspaceId: string, conversationId: string, on: boolean) => void;
  /** A deleted conversation leaves no mark behind. */
  forget: (workspaceId: string, conversationId: string) => void;
}

const loads = new Map<string, Promise<void>>();

export const useChatMarksStore = create<ChatMarksState>((set, get) => {
  const write = (workspaceId: string, change: (marks: ChatMarks) => ChatMarks) => {
    const before = get().byWorkspace[workspaceId] ?? EMPTY_MARKS;
    const after = change(before);
    if (after === before) return;
    set((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: after } }));
    void setSetting(chatMarksKey(workspaceId), JSON.stringify(after)).catch(() => {});
  };
  return {
    byWorkspace: {},

    ensureLoaded: (workspaceId) => {
      let load = loads.get(workspaceId);
      if (!load) {
        load = getSetting(chatMarksKey(workspaceId))
          .catch(() => null)
          .then((raw) => {
            // A mark made while the row was being read is newer than the row.
            set((s) => (s.byWorkspace[workspaceId] ? s : { byWorkspace: { ...s.byWorkspace, [workspaceId]: parseChatMarks(raw) } }));
          });
        loads.set(workspaceId, load);
      }
      return load;
    },

    pin: (workspaceId, conversationId, on) => write(workspaceId, (marks) => setPinned(marks, conversationId, on, Date.now())),
    archive: (workspaceId, conversationId, on) => write(workspaceId, (marks) => setArchived(marks, conversationId, on, Date.now())),
    forget: (workspaceId, conversationId) => write(workspaceId, (marks) => forgetMarks(marks, conversationId)),
  };
});

/** Whether any loaded workspace has this conversation pinned. */
function isPinned(conversationId: string | null | undefined): boolean {
  if (!conversationId) return false;
  return Object.values(useChatMarksStore.getState().byWorkspace).some((marks) => conversationId in marks.pinned);
}

// A pinned chat's tab is outside the panel's tab cap — see `registerTabPinnedProbe`.
registerTabPinnedProbe(
  (tab) => (tab.kind === "chat" || tab.kind === "wsChat") && isPinned(tab.conversationId),
  (workspaceId) => useChatMarksStore.getState().ensureLoaded(workspaceId),
);

// Another window changed the marks: this one lists the same.
watchSettings(
  (key) => key.startsWith(CHAT_MARKS_PREFIX),
  () =>
    Promise.all(
      [...loads.keys()].map((workspaceId) =>
        getSetting(chatMarksKey(workspaceId))
          .catch(() => null)
          .then((raw) => useChatMarksStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: parseChatMarks(raw) } }))),
      ),
    ),
);
