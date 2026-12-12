import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "./tauri/commands";
import { watchSettings } from "./settingsSync";
import { setKeycapOverrides } from "./keys";
import { isMac } from "./platform";

/**
 * Which keyboard the key caps are drawn for — **display only**.
 *
 * A chord's base key is stored as the character the user's layout types (`eventToChords`), so ⌘/
 * means "⌘ and whatever key types `/`" on every keyboard and matching never needs to know the layout.
 * What does need it is the drawing: on a Spanish or Latin American keyboard `/` is Shift+7, and a
 * cheat sheet that says ⌘/ sends the reader looking for a key their keyboard does not have. With one
 * of those layouts the key caps say ⌘⇧7 instead (`setKeycapOverrides` in `lib/keys`).
 *
 * Only the characters that sit on the same key in both Spanish (Spain) and Latin American layouts,
 * on the Mac and on Windows, are redrawn — the shifted digits and `, . - +` — and nothing whose place
 * differs between layouts or needs AltGr/⌥ (`[ ] \ { } @ #` stay as the character).
 */
export type KeyboardLayout = "us" | "es" | "latam";
export type KeyboardLayoutPreference = "auto" | KeyboardLayout;

const KEY = "keyboard_layout";

/** Shifted characters on the Spanish and Latin American layouts, by the key they are on. */
const SHIFTED_ON: Record<string, string> = {
  "!": "1",
  '"': "2",
  $: "4",
  "%": "5",
  "&": "6",
  "/": "7",
  "(": "8",
  ")": "9",
  "=": "0",
  ";": ",",
  ":": ".",
  _: "-",
  "*": "+",
};

/** The base-key drawings for a layout — empty for the US one. */
export function keycapOverridesFor(layout: KeyboardLayout | null, mac: boolean = isMac()): Record<string, string> {
  if (layout !== "es" && layout !== "latam") return {};
  const out: Record<string, string> = {};
  for (const [char, key] of Object.entries(SHIFTED_ON)) out[char] = mac ? `⇧${key}` : `Shift+${key}`;
  // Only Latin American has # on Shift+3; Spain has · there and # behind AltGr.
  if (layout === "latam") out["#"] = mac ? "⇧3" : "Shift+3";
  return out;
}

/** macOS's input source id (`com.apple.keylayout.Spanish-ISO`) → the layouts drawn here. */
export function layoutFromMacId(id: string | null | undefined): KeyboardLayout | null {
  if (!id) return null;
  const name = id.toLowerCase();
  if (name.includes("latinamerican")) return "latam";
  if (name.includes("spanish")) return "es";
  if (/\.(us|abc|usextended|usinternational-pc|british|british-pc)$/.test(name)) return "us";
  return null;
}

/** A browser layout map (`navigator.keyboard.getLayoutMap()`, Windows) → the layouts drawn here. */
export function layoutFromMap(map: { get(code: string): string | undefined }): KeyboardLayout | null {
  const semicolon = map.get("Semicolon");
  if (semicolon === ";") return "us";
  if (semicolon !== "ñ") return null;
  // Both Spanish layouts have ñ there; the key left of 1 tells them apart.
  const backquote = map.get("Backquote");
  if (backquote === "º") return "es";
  if (backquote === "|") return "latam";
  return null;
}

async function detect(): Promise<KeyboardLayout | null> {
  try {
    if (isMac()) return layoutFromMacId(await invoke<string | null>("detect_keyboard_layout"));
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } })
      .keyboard;
    if (!keyboard?.getLayoutMap) return null;
    return layoutFromMap(await keyboard.getLayoutMap());
  } catch {
    return null;
  }
}

function parse(raw: string | null): KeyboardLayoutPreference {
  return raw === "us" || raw === "es" || raw === "latam" ? raw : "auto";
}

interface KeyboardLayoutState {
  preference: KeyboardLayoutPreference;
  /** What the system says the keyboard is, when it says — `null` before asking or when it cannot. */
  detected: KeyboardLayout | null;
  loaded: boolean;
  init: () => Promise<void>;
  setPreference: (next: KeyboardLayoutPreference) => Promise<void>;
  /** Asks the system again — the user may have switched input source since. */
  redetect: () => Promise<void>;
}

function apply(state: Pick<KeyboardLayoutState, "preference" | "detected">) {
  setKeycapOverrides(keycapOverridesFor(effectiveLayout(state)));
}

/** The layout the key caps are drawn for. */
export function effectiveLayout(state: Pick<KeyboardLayoutState, "preference" | "detected">): KeyboardLayout | null {
  return state.preference === "auto" ? state.detected : state.preference;
}

let initialised: Promise<void> | null = null;

export const useKeyboardLayoutStore = create<KeyboardLayoutState>((set, get) => ({
  preference: "auto",
  detected: null,
  loaded: false,

  init: () => {
    initialised ??= (async () => {
      const raw = await getSetting(KEY).catch(() => null);
      set({ preference: parse(raw), loaded: true });
      apply(get());
      await get().redetect();
    })();
    return initialised;
  },

  setPreference: async (next) => {
    set({ preference: next });
    apply(get());
    await setSetting(KEY, next).catch(() => {});
  },

  redetect: async () => {
    const detected = await detect();
    set({ detected });
    apply(get());
  },
}));

watchSettings([KEY], async () => {
  const raw = await getSetting(KEY).catch(() => null);
  useKeyboardLayoutStore.setState({ preference: parse(raw) });
  apply(useKeyboardLayoutStore.getState());
});
