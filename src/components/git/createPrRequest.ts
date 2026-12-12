import { create } from "zustand";
import type { Project } from "../../types/domain";

/**
 * «Crear pull request» asked for from the keyboard (⌃⇧G R) — the project it is for, while the dialog
 * is up. The sidebar's "+" keeps its own dialog; this one is for when that section is folded, off
 * screen or not mounted at all, which is most of the time. `CreatePrHost` draws it.
 *
 * A `.ts` of its own, with no component in it, so the shortcut catalog can import it without pulling
 * the dialog (and everything it imports) into `lib/shortcuts`.
 */
export const useCreatePrRequest = create<{
  project: Project | null;
  open: (project: Project) => void;
  close: () => void;
}>((set) => ({
  project: null,
  open: (project) => set({ project }),
  close: () => set({ project: null }),
}));
