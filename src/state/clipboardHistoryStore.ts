import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import {
  CLIPBOARD_CHANGED,
  clipboardHistoryLimit,
  clipboardHistoryList,
  clipboardHistorySetLimit,
  type ClipItem,
} from "../lib/tauri/clipboardHistoryCommands";

/**
 * «Portapapeles»: the last things copied (how many: `limit`, the user's pick) (`clipboard_history.rs`), the bottom tray that shows
 * them and the quick-paste list (⌃⌘V · Alt+Shift+V). The ten live in the backend; this keeps the copy on screen
 * and refreshes it on the backend's event — no polling here.
 */
interface ClipboardHistoryState {
  items: ClipItem[];
  /** How many loose copies are kept (3–100); pinned ones come on top. */
  limit: number;
  setLimit: (limit: number) => Promise<void>;
  trayOpen: boolean;
  /** The quick-paste list, with the field it was opened from (where a pick is typed). */
  quick: { target: HTMLElement | null } | null;
  refresh: () => Promise<void>;
  /** Loads once and listens for changes for the life of the window. */
  start: () => void;
  toggleTray: () => void;
  setTray: (open: boolean) => void;
  openQuick: () => void;
  closeQuick: () => void;
}

let started = false;

export const useClipboardHistoryStore = create<ClipboardHistoryState>(
  (set, get) => ({
    items: [],
    limit: 10,
    setLimit: async (limit) => {
      set({ limit: await clipboardHistorySetLimit(limit) });
    },
    trayOpen: false,
    quick: null,
    refresh: async () => {
      try {
        const [items, limit] = await Promise.all([clipboardHistoryList(), clipboardHistoryLimit()]);
        set({ items, limit });
      } catch {
        // The backend's watch is not up yet (a recovery launch): the tray stays empty.
      }
    },
    start: () => {
      if (started) return;
      started = true;
      void get().refresh();
      void listen(CLIPBOARD_CHANGED, () => void get().refresh());
    },
    toggleTray: () => {
      get().start();
      set((s) => ({ trayOpen: !s.trayOpen }));
    },
    setTray: (open) => set({ trayOpen: open }),
    openQuick: () => {
      get().start();
      const active = document.activeElement;
      set({
        quick: {
          target:
            active instanceof HTMLElement && active !== document.body
              ? active
              : null,
        },
      });
    },
    closeQuick: () => set({ quick: null }),
  }),
);
