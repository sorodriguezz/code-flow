import { create } from "zustand";

/**
 * A query handed to the Search panel from elsewhere — «Buscar en todo»'s «Llevar al panel Buscar».
 * The nonce lets the same query be handed over twice; the panel takes it and clears it.
 */
interface SearchSeedState {
  seed: { query: string; nonce: number } | null;
  send: (query: string) => void;
  take: () => void;
}

export const useSearchSeedStore = create<SearchSeedState>((set, get) => ({
  seed: null,
  send: (query) => set({ seed: { query, nonce: (get().seed?.nonce ?? 0) + 1 } }),
  take: () => set({ seed: null }),
}));
