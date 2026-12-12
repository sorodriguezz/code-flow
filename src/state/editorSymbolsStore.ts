import { create } from "zustand";
import type { OutlineSymbol } from "../lib/outlineSymbols";

/**
 * The focused pane's symbols, for the Outline panel.
 *
 * Written by the pane's path bar (`SymbolCrumbs`), which fetches them anyway for its own trail, and
 * held for **one** pane at a time — the focused one — the way `editorStatusStore` holds the status
 * line. `reveal` is that pane's: a click on a row moves its caret.
 */
export interface EditorSymbols {
  groupId: string;
  path: string;
  symbols: OutlineSymbol[];
  /** Set until the first answer arrives — "loading" rather than "no symbols". */
  pending: boolean;
  reveal: (line: number, column: number) => void;
}

interface EditorSymbolsState {
  current: EditorSymbols | null;
  publish: (entry: EditorSymbols) => void;
  /** Guarded: only clears if this group is the one being shown. */
  clear: (groupId: string) => void;
}

export const useEditorSymbolsStore = create<EditorSymbolsState>((set, get) => ({
  current: null,
  publish: (entry) => {
    const cur = get().current;
    if (cur && cur.groupId === entry.groupId && cur.path === entry.path && cur.symbols === entry.symbols && cur.pending === entry.pending && cur.reveal === entry.reveal) return;
    set({ current: entry });
  },
  clear: (groupId) => {
    if (get().current?.groupId === groupId) set({ current: null });
  },
}));
