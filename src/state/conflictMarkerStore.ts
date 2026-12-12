import { create } from "zustand";

/**
 * How many conflict blocks each open file still has in its buffer — by model URI.
 *
 * Written by `conflictLens`, which parses every editor model as it changes; read by the editor's
 * Conflicts panel, which uses it to say "2 left in the file" and to hold "mark resolved" back
 * while the buffer still has markers. Every open file is listed, at 0 when it has none — the panel
 * tells "open and clean" apart from "not open".
 */
interface ConflictMarkerState {
  counts: Record<string, number>;
  set: (uri: string, count: number) => void;
  remove: (uri: string) => void;
}

export const useConflictMarkerStore = create<ConflictMarkerState>((set, get) => ({
  counts: {},
  set: (uri, count) => {
    const counts = get().counts;
    if (counts[uri] === count) return;
    set({ counts: { ...counts, [uri]: count } });
  },
  remove: (uri) => {
    const counts = get().counts;
    if (!(uri in counts)) return;
    const next = { ...counts };
    delete next[uri];
    set({ counts: next });
  },
}));
