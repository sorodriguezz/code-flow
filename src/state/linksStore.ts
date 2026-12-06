import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { LinkHint, LinkNeighbor } from "../types/links";
import { linksAdd, linksDismiss, linksList, linksRemove } from "../lib/tauri/linksCommands";
import { pushErrorToast } from "./toastStore";

/**
 * «Relacionado»: what each thing on screen is tied to, by reference. A panel asks for its thing
 * once; `links:changed` (a link made here, by a chat or in another window) refreshes whichever
 * of the things it names is being shown.
 */

export interface LinksEntry {
  workspaceId: string | null;
  items: LinkNeighbor[];
  loading: boolean;
  loaded: boolean;
}

interface LinksState {
  byRef: Record<string, LinksEntry>;
  load: (ref: string, workspaceId: string | null) => Promise<void>;
  /** Stops following a thing: nothing shows it any more. */
  drop: (ref: string) => void;
  add: (a: string, b: string, workspaceId: string, opts?: { note?: string; aHint?: LinkHint; bHint?: LinkHint }) => Promise<boolean>;
  /** Takes a link away: one made by hand is removed, one the app made is dismissed for good. */
  unlink: (item: LinkNeighbor) => Promise<void>;
  refresh: (refs: string[]) => void;
}

/** The newest request per reference: an older answer arriving late is not shown. */
const asked = new Map<string, number>();
let serial = 0;

export const useLinksStore = create<LinksState>((set, get) => ({
  byRef: {},

  load: async (ref, workspaceId) => {
    const turn = ++serial;
    asked.set(ref, turn);
    const before = get().byRef[ref];
    set((s) => ({ byRef: { ...s.byRef, [ref]: { workspaceId, items: before?.items ?? [], loaded: before?.loaded ?? false, loading: true } } }));
    try {
      const items = await linksList(ref, workspaceId);
      if (asked.get(ref) !== turn || !get().byRef[ref]) return;
      set((s) => ({ byRef: { ...s.byRef, [ref]: { workspaceId, items, loading: false, loaded: true } } }));
    } catch {
      // Not a reference the app knows, or nothing to read: an empty panel, not an error.
      if (asked.get(ref) !== turn || !get().byRef[ref]) return;
      set((s) => ({ byRef: { ...s.byRef, [ref]: { workspaceId, items: [], loading: false, loaded: true } } }));
    }
  },

  drop: (ref) => {
    asked.delete(ref);
    set((s) => {
      if (!(ref in s.byRef)) return s;
      const byRef = { ...s.byRef };
      delete byRef[ref];
      return { byRef };
    });
  },

  add: async (a, b, workspaceId, opts) => {
    try {
      await linksAdd(a, b, workspaceId, opts);
      return true;
    } catch (error) {
      pushErrorToast(String(error));
      return false;
    }
  },

  unlink: async (item) => {
    if (!item.linkId) return;
    try {
      if (item.origin === "manual" || item.origin === "ai") await linksRemove(item.linkId);
      else await linksDismiss(item.linkId);
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  refresh: (refs) => {
    const { byRef, load } = get();
    for (const ref of refs) {
      const entry = byRef[ref];
      if (entry) void load(ref, entry.workspaceId);
    }
  },
}));

let listening = false;
/** Follows `links:changed`, once for the window. */
export function watchLinks() {
  if (listening) return;
  listening = true;
  void listen<{ refs?: string[] }>("links:changed", (event) => {
    useLinksStore.getState().refresh(event.payload?.refs ?? []);
  });
}
