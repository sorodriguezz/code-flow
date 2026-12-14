import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { DEFAULT_THINKING_DESIGN, storedThinkingDesign, type ThinkingDesign } from "../lib/thinkingDesigns";

const KEY = "ai_thinking_design";
const ACCESSORIES_KEY = "ai_thinking_accessories";
const KEYS = [KEY, ACCESSORIES_KEY];
const OFF = "off";
const ON = "on";

interface ThinkingDesignState {
  /** How every `ThinkingOrb` in this window is drawn. */
  design: ThinkingDesign;
  accessories: boolean;
  setAccessories: (enabled: boolean) => Promise<void>;
  /** Reads the row — at boot, and again when another window writes it. */
  init: () => Promise<void>;
  setDesign: (design: ThinkingDesign) => Promise<void>;
}

/**
 * The one setting behind the thinking mark's look.
 *
 * A store of its own rather than a field in `preferencesStore`, because of who reads it: every
 * `ThinkingOrb` subscribes, and the orb sits in two dozen components that should not pull the
 * preferences store's imports (the repository store among them) in behind a glyph.
 */
export const useThinkingDesignStore = create<ThinkingDesignState>((set) => ({
  design: DEFAULT_THINKING_DESIGN,
  accessories: false,

  init: async () => {
    const stored = await getSettings(KEYS).catch(() => undefined);
    if (!stored) return;
    const design = storedThinkingDesign(stored[KEY]);
    // Off until the user turns them on in Settings.
    const accessories = stored[ACCESSORIES_KEY] === ON;
    set({ design, accessories });
  },

  setAccessories: async (accessories) => {
    const value = accessories ? ON : OFF;
    set({ accessories });
    await setSetting(ACCESSORIES_KEY, value);
  },

  setDesign: async (design) => {
    set({ design });
    await setSetting(KEY, design);
  },
}));

// Picked in Settings, which only the main window has — and every detached window draws orbs too.
// See `lib/settingsSync`.
watchSettings(KEYS, () => useThinkingDesignStore.getState().init());
