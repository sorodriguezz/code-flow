import { create } from "zustand";

/**
 * Which conflicted file the three-way editor is open on.
 *
 * Opened from two places — a row of the conflicts banner and a conflicted row of the Changes list —
 * and drawn once, by the banner (which is on screen whenever there is a conflict to open). `ai` asks
 * the editor to start the AI proposal as it opens: the banner's "AI" button always did that, and
 * keeps doing it, only now the proposal lands in the editor's result pane for review.
 */
interface ConflictEditorState {
  path: string | null;
  ai: boolean;
  /**
   * The mounted places that can draw the modal, oldest first — `ConflictModalHost`. Only the first
   * draws it. The banner is in every Changes panel, and the Changes screen and the editor's Changes
   * dock can both be mounted (the screen stays mounted once visited); the modal is portalled, so
   * each of them drawing it stacked two editors on the same file. The editor itself is a host too,
   * for the «Comparar» lens over a conflict when no Changes panel is mounted at all.
   */
  hosts: number[];
  open: (path: string, ai?: boolean) => void;
  close: () => void;
  claimHost: (id: number) => void;
  releaseHost: (id: number) => void;
}

export const useConflictEditorStore = create<ConflictEditorState>((set) => ({
  path: null,
  ai: false,
  hosts: [],
  open: (path, ai = false) => set({ path, ai }),
  close: () => set({ path: null, ai: false }),
  claimHost: (id) => set((s) => (s.hosts.includes(id) ? s : { hosts: [...s.hosts, id] })),
  releaseHost: (id) => set((s) => ({ hosts: s.hosts.filter((h) => h !== id) })),
}));
