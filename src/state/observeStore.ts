/**
 * «Investigar» is asked for from several places — a container, a Kubernetes workload, the palette
 * — and opens over whatever is on screen. This holds what was asked: which service, if any.
 */
import { create } from "zustand";

interface ObserveState {
  /** `null` while closed. `service` is what the asker called it; the dialog matches it to a known one. */
  request: { service: string } | null;
  open: (service?: string) => void;
  close: () => void;
}

export const useObserveStore = create<ObserveState>((set) => ({
  request: null,
  open: (service = "") => set({ request: { service } }),
  close: () => set({ request: null }),
}));

export const openInvestigate = (service?: string) => useObserveStore.getState().open(service);
