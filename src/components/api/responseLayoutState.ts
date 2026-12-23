import { create } from "zustand";
import { getSetting, setSetting } from "../../lib/tauri/commands";

/**
 * Whether the response sits beside the request instead of below it. One choice for every request,
 * remembered. It is a preference and not a promise: where the two do not fit side by side the
 * builder stacks them, and puts them back when there is room.
 */

const KEY = "api_response_side";

/** Under this width of editor plus response, two columns leave neither readable. */
export const SIDE_BY_SIDE_MIN = 800;

let chosen = false;
let loading: Promise<void> | null = null;

export const useResponseLayoutStore = create<{ side: boolean; setSide: (side: boolean) => void }>((set) => ({
  side: false,
  setSide: (side) => {
    chosen = true;
    set({ side });
    void setSetting(KEY, side ? "1" : "0").catch(() => {});
  },
}));

export function ensureResponseLayoutLoaded(): void {
  if (loading) return;
  loading = getSetting(KEY)
    .then((stored) => {
      if (!chosen && stored === "1") useResponseLayoutStore.setState({ side: true });
    })
    .catch(() => {});
}
