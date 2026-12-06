import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { addPin, chatPinsKey, CHAT_PINS_PREFIX, parseChatPins, removePin, type ChatPin } from "../lib/chatPins";

/**
 * Each conversation's pinned context (`lib/chatPins`): read when its composer first shows, written
 * as the user pins and unpins. A settings row, so the backend reads the same thing when a turn
 * starts and every window — the panel, a chat in a window of its own — shows the same pins.
 */
interface ChatPinsState {
  byChat: Record<string, ChatPin[]>;
  ensureLoaded: (conversationId: string) => void;
  /** `false` when the pin is unusable or the chat already holds as many as it may. */
  add: (conversationId: string, pin: ChatPin) => boolean;
  remove: (conversationId: string, index: number) => void;
  /** A deleted conversation leaves no pins behind. */
  forget: (conversationId: string) => void;
}

export const NO_PINS: ChatPin[] = [];

const loading = new Set<string>();

function read(conversationId: string): void {
  void getSetting(chatPinsKey(conversationId))
    .then((raw) => useChatPinsStore.setState((s) => ({ byChat: { ...s.byChat, [conversationId]: parseChatPins(raw) } })))
    .catch(() => {});
}

function write(conversationId: string, pins: ChatPin[]): void {
  useChatPinsStore.setState((s) => ({ byChat: { ...s.byChat, [conversationId]: pins } }));
  void setSetting(chatPinsKey(conversationId), JSON.stringify(pins)).catch(() => {});
}

export const useChatPinsStore = create<ChatPinsState>((_set, get) => ({
  byChat: {},

  ensureLoaded: (conversationId) => {
    if (loading.has(conversationId)) return;
    loading.add(conversationId);
    read(conversationId);
  },

  add: (conversationId, pin) => {
    const next = addPin(get().byChat[conversationId] ?? NO_PINS, pin);
    if (!next) return false;
    write(conversationId, next);
    return true;
  },

  remove: (conversationId, index) => write(conversationId, removePin(get().byChat[conversationId] ?? NO_PINS, index)),

  forget: (conversationId) => {
    // Its row may hold pins this window never loaded (a chat deleted from the list unopened).
    void getSetting(chatPinsKey(conversationId))
      .then((raw) => {
        if (parseChatPins(raw).length > 0) write(conversationId, []);
      })
      .catch(() => {});
  },
}));

// Another window pinned or unpinned: this one shows the same.
watchSettings(
  (key) => key.startsWith(CHAT_PINS_PREFIX),
  () => {
    for (const conversationId of loading) read(conversationId);
  },
);
