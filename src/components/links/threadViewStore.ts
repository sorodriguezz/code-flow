import { create } from "zustand";
import type { LinkHint } from "../../types/links";

/** The thread on screen, if any: one for the window, opened from wherever a thing is shown. */
export interface ThreadAsk {
  ref: string;
  workspaceId: string | null;
  /** What the screen that opened it calls the thing, for a ticket, a branch or a pull request. */
  hint?: LinkHint;
}

interface ThreadViewState {
  open: ThreadAsk | null;
  show: (ask: ThreadAsk) => void;
  close: () => void;
}

export const useThreadViewStore = create<ThreadViewState>((set) => ({
  open: null,
  show: (ask) => set({ open: ask }),
  close: () => set({ open: null }),
}));
