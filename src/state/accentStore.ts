import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { withAccentTransition } from "../lib/themeTransition";
import { watchSettings } from "../lib/settingsSync";
import { isMac } from "../lib/platform";
import { accentPair } from "../lib/accentPair";

export interface AccentOption {
  id: string;
  label: string;
  light: string;
  dark: string;
}

// Curated, not freeform, and each option is a *pair* chosen for contrast rather than one hue at two
// brightnesses. The light shade carries white text at ≥ 4.5:1 on Papel (six of the old 500s did
// not — cyan was 2.4:1); the dark shade is the lifted 400 and carries the dark ink `--cf-on-accent`
// switches to on Nocturno, since white on every one of these measured under 3:1. Names are shown
// through `t("accent.<id>")`; `label` stays as the fallback.
export const ACCENT_OPTIONS: AccentOption[] = [
  { id: "indigo", label: "Indigo", light: "#5457e0", dark: "#818cf8" },
  { id: "blue", label: "Blue", light: "#2563d9", dark: "#60a5fa" },
  { id: "cyan", label: "Cyan", light: "#0e7490", dark: "#22d3ee" },
  { id: "teal", label: "Teal", light: "#0f766e", dark: "#2dd4bf" },
  { id: "green", label: "Green", light: "#15803d", dark: "#4ade80" },
  { id: "amber", label: "Amber", light: "#b45309", dark: "#fbbf24" },
  // A burnt orange, asked for by name (2026-12-04): the dark shade is the colour itself, #e05a2a,
  // with dark ink at 5.3:1; white on it is only 3.7:1, so Papel takes the same hue deeper.
  { id: "orange", label: "Orange", light: "#c2410c", dark: "#e05a2a" },
  { id: "rose", label: "Rose", light: "#e11d48", dark: "#fb7185" },
  { id: "purple", label: "Purple", light: "#9333ea", dark: "#c084fc" },
  // The hue the first eight left out: everything between purple and rose. Fuchsia is the one warm
  // pink that survives being a button fill — pink-500 and rose-400 both fall under 4.5:1 against
  // the white text that sits on `--cf-accent`.
  { id: "magenta", label: "Magenta", light: "#c026d3", dark: "#e879f9" },
  // The one that isn't a hue at all. Every other option tints the whole window with an opinion, and
  // some people want the chrome to stay out of the way of the code — which is also what makes this
  // the only accent that cannot clash with an editor theme, since it agrees with all of them.
  { id: "graphite", label: "Graphite", light: "#475569", dark: "#94a3b8" },
  { id: "neon-purple", label: "Neon purple", light: "#6e0be0", dark: "#bf5cff" },
  { id: "neon-green", label: "Neon green", light: "#297000", dark: "#53fc18" },
  { id: "neon-pink", label: "Neon pink", light: "#ba006d", dark: "#ff46b5" },
];

const KEY = "accent_color";
const DEFAULT_ID = "indigo";

// The neon glow (SynthWave '84's, in VS Code): a halo around every place the accent lands, and only
// there. macOS only and dark mode only — on Papel a glow is a smudge — so the switch is kept as the
// user left it and simply not painted where it can't look right.
const NEON_KEY = "accent_neon";
const NEON_LEVEL_KEY = "accent_neon_level";
export const DEFAULT_NEON_LEVEL = 60;

function clampNeonLevel(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_NEON_LEVEL;
  return Math.min(100, Math.max(0, Math.round(n)));
}

function currentResolved(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

/** Writes (or clears) `data-neon` and `--cf-neon` on `<html>`; the CSS does the rest. */
function paintNeon(enabled: boolean, level: number, resolvedTheme: "light" | "dark"): void {
  const root = document.documentElement;
  if (enabled && level > 0 && resolvedTheme === "dark" && isMac()) {
    root.dataset.neon = "";
    root.style.setProperty("--cf-neon", String(level / 100));
  } else {
    delete root.dataset.neon;
    root.style.removeProperty("--cf-neon");
  }
}

function findOption(id: string): AccentOption {
  return ACCENT_OPTIONS.find((o) => o.id === id) ?? ACCENT_OPTIONS[0];
}

interface AccentState {
  accentId: string;
  /** Neon glow on the accent. Off unless asked for; only painted on macOS in dark mode. */
  neon: boolean;
  /** 0–100, how bright the glow is. Kept while off. */
  neonLevel: number;
  setNeon: (enabled: boolean) => Promise<void>;
  setNeonLevel: (level: number) => Promise<void>;
  /** Paints a level without saving it: the slider while it is dragged. */
  previewNeon: (level: number) => void;
  init: () => Promise<void>;
  /** Re-reads the row after another window wrote it — see `lib/settingsSync`. */
  sync: () => Promise<void>;
  setAccent: (id: string, resolvedTheme: "light" | "dark") => Promise<void>;
  apply: (resolvedTheme: "light" | "dark") => void;
}

export const useAccentStore = create<AccentState>((set, get) => ({
  accentId: DEFAULT_ID,
  neon: false,
  neonLevel: DEFAULT_NEON_LEVEL,

  init: async () => {
    const rows = await getSettings([KEY, NEON_KEY, NEON_LEVEL_KEY]).catch(() => ({}) as Record<string, string>);
    const stored = rows[KEY];
    if (stored && ACCENT_OPTIONS.some((o) => o.id === stored)) {
      set({ accentId: stored });
    }
    set({
      neon: rows[NEON_KEY] === "1",
      neonLevel: rows[NEON_LEVEL_KEY] !== undefined ? clampNeonLevel(rows[NEON_LEVEL_KEY]) : DEFAULT_NEON_LEVEL,
    });
  },

  setNeon: async (enabled) => {
    set({ neon: enabled });
    paintNeon(enabled, get().neonLevel, currentResolved());
    await setSetting(NEON_KEY, enabled ? "1" : "0");
  },

  setNeonLevel: async (level) => {
    const value = clampNeonLevel(level);
    set({ neonLevel: value });
    paintNeon(get().neon, value, currentResolved());
    await setSetting(NEON_LEVEL_KEY, String(value));
  },

  previewNeon: (level) => {
    paintNeon(get().neon, clampNeonLevel(level), currentResolved());
  },

  sync: async () => {
    const rows = await getSettings([KEY, NEON_KEY, NEON_LEVEL_KEY]).catch(() => undefined);
    if (rows === undefined) return;
    const neon = rows[NEON_KEY] === "1";
    const neonLevel = rows[NEON_LEVEL_KEY] !== undefined ? clampNeonLevel(rows[NEON_LEVEL_KEY]) : DEFAULT_NEON_LEVEL;
    if (neon !== get().neon || neonLevel !== get().neonLevel) {
      set({ neon, neonLevel });
      paintNeon(neon, neonLevel, currentResolved());
    }
    const stored = rows[KEY] ?? null;
    const id = stored && ACCENT_OPTIONS.some((o) => o.id === stored) ? stored : DEFAULT_ID;
    if (id === get().accentId) return;
    // The mode this window is painted in, read off the document rather than the theme store: that
    // store imports this one, and `data-theme` is what `applyToDocument` writes it to anyway.
    const resolved = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    // The same curtain the main window drew for the same change — see `setAccent`.
    withAccentTransition(() => {
      set({ accentId: id });
      get().apply(resolved);
    });
  },

  setAccent: async (id, resolvedTheme) => {
    // Wiped across the window, exactly as the light/dark switch is: the accent is on something in
    // every band of the app — the active tab, the selection pills, the send button, half the icons
    // — so changing it is a repaint of the whole window and deserves the same curtain rather than
    // a frame where all of it changes at once.
    //
    // Re-picking the colour already in force is not, though: a half-second of curtain over an
    // identical window reads as a stutter. Still persisted, since the click is harmless.
    if (get().accentId === id) {
      await setSetting(KEY, id);
      return;
    }

    withAccentTransition(() => {
      set({ accentId: id });
      get().apply(resolvedTheme);
    });
    await setSetting(KEY, id);
  },

  apply: (resolvedTheme) => {
    const option = findOption(get().accentId);
    const hex = resolvedTheme === "dark" ? option.dark : option.light;
    document.documentElement.style.setProperty("--cf-accent", hex);
    // The plan-limit rings' second colour, the weekly window's (`lib/accentPair`).
    document.documentElement.style.setProperty("--cf-accent-pair", accentPair(hex));
    paintNeon(get().neon, get().neonLevel, resolvedTheme);
  },
}));

// Picked in Settings, which only the main window has. See `lib/settingsSync`.
watchSettings([KEY, NEON_KEY, NEON_LEVEL_KEY], () => useAccentStore.getState().sync());
