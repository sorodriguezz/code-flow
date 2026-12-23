import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { AGENT_COLORS, type AgentColor } from "../lib/agents/agentColors";
import { DEFAULT_THINKING_DESIGN, DEFAULT_THINKING_HEAD, storedThinkingDesign, storedThinkingHead, type ThinkingDesign } from "../lib/thinkingDesigns";
import type { HeadName } from "../lib/visi/core/parts/heads.ts";

const KEY = "ai_thinking_design";
const ACCESSORIES_KEY = "ai_thinking_accessories";
const HEAD_KEY = "ai_thinking_head";
const COLOR_KEY = "ai_thinking_head_color";
const KEYS = [KEY, ACCESSORIES_KEY, HEAD_KEY, COLOR_KEY];
const OFF = "off";
const ON = "on";

interface ThinkingDesignState {
  /** How every `ThinkingOrb` in this window is drawn. */
  design: ThinkingDesign;
  accessories: boolean;
  head: HeadName;
  /** One of the agents' colours; `null` for the app's accent. */
  headColor: AgentColor | null;
  /** This window could not draw a head: no WebGL. */
  headless: boolean;
  setHead: (head: HeadName) => Promise<void>;
  setHeadColor: (color: AgentColor | null) => Promise<void>;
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
  head: DEFAULT_THINKING_HEAD,
  headColor: null,
  headless: false,

  init: async () => {
    const stored = await getSettings(KEYS).catch(() => undefined);
    if (!stored) return;
    const design = storedThinkingDesign(stored[KEY]);
    // Off until the user turns them on in Settings.
    const accessories = stored[ACCESSORIES_KEY] === ON;
    const headColor = AGENT_COLORS.find((color) => color === stored[COLOR_KEY]) ?? null;
    set({ design, accessories, head: storedThinkingHead(stored[HEAD_KEY]), headColor });
  },

  setHead: async (head) => {
    set({ head });
    await setSetting(HEAD_KEY, head);
  },

  setHeadColor: async (headColor) => {
    set({ headColor });
    await setSetting(COLOR_KEY, headColor ?? "accent");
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
