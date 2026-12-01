import { create } from "zustand";

/**
 * The «Compartir con espacios de trabajo…» picker, asked for from any tree's context menu.
 *
 * A store rather than a component each tree renders, for the reason `promptStore` gives: the menu
 * entry is built by `scopeMenuItems`, a plain function, and one dialog mounted once in `App` is the
 * only way every tree gets the same one.
 */
export interface ScopeShareRequest {
  /** What is being shared, for the heading. */
  name: string;
  /** The rows whose current list the picker starts from (several for a database group). */
  rowIds: string[];
  /** The workspace the row lives in: always on the list, so it is shown ticked and locked. */
  home: string;
  /** The row's scope now — a global row opens on «todos». */
  scope: "workspace" | "global" | "shared";
  /** «Todos, también los que crees después». */
  onAll: () => void;
  /** These workspaces (the home among them). Only the home means «solo aquí». */
  onSome: (workspaces: string[]) => void;
}

interface ScopeShareState {
  request: ScopeShareRequest | null;
  open: (request: ScopeShareRequest) => void;
  close: () => void;
}

export const useScopeShareStore = create<ScopeShareState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
