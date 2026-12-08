import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import {
  applyThemeVars,
  composeScheme,
  findSyntax,
  findTheme,
  monacoThemeName,
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  OWN_SYNTAX,
  type CodeTheme,
} from "../lib/codeThemes";
import { withThemeTransition } from "../lib/themeTransition";
import { watchSettings } from "../lib/settingsSync";
import { isGlassPainted } from "../lib/windowGlass";
import { useAccentStore } from "./accentStore";
import type { ThemePreference } from "../types/domain";

interface ThemeState {
  preference: ThemePreference;
  resolved: "light" | "dark";
  /** Chosen scheme per mode. Kept separately because a palette built for a dark background is
   * unreadable on a light one — switching modes swaps schemes rather than recoloring one. */
  darkThemeId: string;
  lightThemeId: string;
  /** Whose code colours each mode uses: another scheme of either mode, or `OWN_SYNTAX` — the
   *  scheme's own. See `composeScheme`. */
  darkSyntaxId: string;
  lightSyntaxId: string;
  /** The scheme in force right now, as Monaco knows it — what every editor passes as `theme`. */
  monacoTheme: string;
  init: () => Promise<void>;
  /** Re-reads the three rows after another window wrote one — see `lib/settingsSync`. */
  sync: () => Promise<void>;
  setPreference: (pref: ThemePreference) => Promise<void>;
  setThemeId: (mode: "light" | "dark", id: string) => Promise<void>;
  setSyntaxId: (mode: "light" | "dark", id: string) => Promise<void>;
  /** Re-picks the Monaco theme after the window turned see-through or opaque — the scheme is the
   *  same, but a see-through window gets its variant with the backgrounds cleared. */
  syncMonacoTheme: () => void;
}

const SETTING_KEY = "theme_preference";
const DARK_KEY = "code_theme_dark";
const LIGHT_KEY = "code_theme_light";
const DARK_SYNTAX_KEY = "code_syntax_dark";
const LIGHT_SYNTAX_KEY = "code_syntax_light";

type SchemeIds = Pick<ThemeState, "resolved" | "darkThemeId" | "lightThemeId" | "darkSyntaxId" | "lightSyntaxId">;

/**
 * The scheme a mode is painted with — its surfaces, with the syntax picked for it. What everything
 * that colours code reads (editor, terminal, notebooks, chat and note code blocks), so a syntax
 * picked apart from the scheme reaches all of them. Cached in `composeScheme`: the same picks give
 * the same object, so it is safe to return from a store selector.
 */
export function activeScheme(state: SchemeIds, mode: "light" | "dark" = state.resolved): CodeTheme {
  return mode === "dark"
    ? composeScheme(state.darkThemeId, state.darkSyntaxId, "dark")
    : composeScheme(state.lightThemeId, state.lightSyntaxId, "light");
}

/** `activeScheme` for the mode on screen, as a hook. */
export function useActiveScheme(): CodeTheme {
  return useThemeStore((s) => activeScheme(s));
}

/** A stored syntax id, or the scheme's own when it names no shipped scheme. Either mode's: a syntax
 * is not tied to the mode it is used in (see `composeScheme`). */
function syntaxOf(raw: string | undefined): string {
  if (!raw) return OWN_SYNTAX;
  return findSyntax(raw) ? raw : OWN_SYNTAX;
}

function systemPrefersDark(): boolean {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function resolve(pref: ThemePreference): "light" | "dark" {
  return pref === "system" ? (systemPrefersDark() ? "dark" : "light") : pref;
}

/** The three rows, read in one round trip, with the defaults `init` and `sync` both fall back to. */
async function readStored(): Promise<{
  preference: ThemePreference;
  darkThemeId: string;
  lightThemeId: string;
  darkSyntaxId: string;
  lightSyntaxId: string;
} | null> {
  // One round-trip for the three keys, not a `Promise.all` of three. The parallelism was
  // imaginary: `get_setting` takes the database mutex per key, so the Rust end served them one
  // after another — and this read is on the critical path of the very first paint, since the
  // window shows a default palette until it lands. `getSettings` omits absent keys, so unset falls
  // through to the defaults below exactly as a `null` from `getSetting` did.
  const stored = await getSettings([SETTING_KEY, DARK_KEY, LIGHT_KEY, DARK_SYNTAX_KEY, LIGHT_SYNTAX_KEY]).catch(() => null);
  if (!stored) return null;
  const raw = stored[SETTING_KEY];
  return {
    preference: raw === "light" || raw === "dark" || raw === "system" ? raw : "system",
    darkThemeId: findTheme(stored[DARK_KEY] ?? DEFAULT_DARK_THEME, "dark").id,
    lightThemeId: findTheme(stored[LIGHT_KEY] ?? DEFAULT_LIGHT_THEME, "light").id,
    darkSyntaxId: syntaxOf(stored[DARK_SYNTAX_KEY]),
    lightSyntaxId: syntaxOf(stored[LIGHT_SYNTAX_KEY]),
  };
}

/** Applies a mode + its chosen scheme in one go: the `data-theme` attribute (which the CSS
 * defaults and every `dark:` variant key off), the scheme's own variables on top, and finally the
 * accent — whose hex differs per mode, and which `applyThemeVars` deliberately leaves alone because
 * the accent picker owns it.
 *
 * The accent belongs in here rather than in the effect that used to be its only caller: an effect
 * runs a frame after the swap, which was a brief flash of the wrong accent, and — now that the swap
 * is photographed for the wipe — would be a whole frozen half-second of it. */
function applyToDocument(ids: SchemeIds): string {
  const { resolved } = ids;
  document.documentElement.dataset.theme = resolved;
  const theme = activeScheme(ids);
  applyThemeVars(theme);
  useAccentStore.getState().apply(resolved);
  return monacoThemeName(theme.id, isGlassPainted());
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  preference: "system",
  resolved: resolve("system"),
  darkThemeId: DEFAULT_DARK_THEME,
  lightThemeId: DEFAULT_LIGHT_THEME,
  darkSyntaxId: OWN_SYNTAX,
  lightSyntaxId: OWN_SYNTAX,
  // `isGlassPainted` already, not only after `glassStore` boots: a window built see-through has its
  // `data-glass` from `glass.rs`'s first-paint script before any module runs.
  monacoTheme: monacoThemeName(
    resolve("system") === "dark" ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME,
    isGlassPainted(),
  ),

  init: async () => {
    const stored = (await readStored()) ?? {
      preference: "system" as const,
      darkThemeId: DEFAULT_DARK_THEME,
      lightThemeId: DEFAULT_LIGHT_THEME,
      darkSyntaxId: OWN_SYNTAX,
      lightSyntaxId: OWN_SYNTAX,
    };
    const resolved = resolve(stored.preference);
    const monacoTheme = applyToDocument({ ...stored, resolved });
    set({ ...stored, resolved, monacoTheme });

    window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (get().preference !== "system") return;
      const next = resolve("system");
      // Wiped, exactly as a deliberate switch is. The OS flipping at sunset is the one theme change
      // nobody asked for, and having it announce itself is the difference between "the app changed"
      // and "something went wrong with the app".
      withThemeTransition(() => {
        set({ resolved: next, monacoTheme: applyToDocument({ ...get(), resolved: next }) });
      });
    });
  },

  sync: async () => {
    const stored = await readStored();
    if (!stored) return;
    const resolved = resolve(stored.preference);
    const current = get();
    const showing = activeScheme(current).id;
    const next = activeScheme({ ...stored, resolved }).id;

    // Nothing on screen moves — "System" picked while the OS already agrees, or a scheme chosen for
    // the mode this window is not in. Remembered without a curtain, for the reason `setPreference`
    // gives: a wipe over an identical window reads as a stutter.
    if (resolved === current.resolved && next === showing) {
      set(stored);
      return;
    }

    // Only the syntax moved: the frame keeps its colours, so no curtain — see `setSyntaxId`.
    const frame = (ids: SchemeIds) => (ids.resolved === "dark" ? ids.darkThemeId : ids.lightThemeId);
    if (resolved === current.resolved && frame({ ...stored, resolved }) === frame(current)) {
      set({ ...stored, resolved, monacoTheme: applyToDocument({ ...stored, resolved }) });
      return;
    }

    // Wiped, like the main window's own switch — this window is changing colour for the same reason
    // and at the same moment, and should look like it.
    withThemeTransition(() => {
      set({ ...stored, resolved, monacoTheme: applyToDocument({ ...stored, resolved }) });
    });
  },

  setPreference: async (preference) => {
    const resolved = resolve(preference);
    const paint = () => {
      const monacoTheme = applyToDocument({ ...get(), resolved });
      set({ preference, resolved, monacoTheme });
    };

    // Only a change of *mode* is wiped. Picking "System" while already dark, or moving between the
    // three buttons without the resolved mode changing, repaints nothing — half a second of curtain
    // over an identical window would read as a stutter, not as an effect.
    if (resolved === get().resolved) {
      paint();
    } else {
      withThemeTransition(paint);
    }

    await setSetting(SETTING_KEY, preference);
  },

  setThemeId: async (mode, id) => {
    const theme = findTheme(id, mode);
    const remember = () =>
      set(mode === "dark" ? { darkThemeId: theme.id } : { lightThemeId: theme.id });

    // Only repaints when the edited mode is the one on screen — picking a dark scheme while in
    // light mode stores the choice for later instead of flashing it. When it does repaint, every
    // surface in the window takes a new colour, which is the same event as flipping the mode and
    // gets the same curtain; the choice itself is remembered inside the wipe so the card's ring
    // moves in the photograph the new colours arrive with, rather than a frame ahead of them.
    if (get().resolved === mode) {
      withThemeTransition(() => {
        remember();
        set({ monacoTheme: applyToDocument(get()) });
      });
    } else {
      remember();
    }

    await setSetting(mode === "dark" ? DARK_KEY : LIGHT_KEY, theme.id);
  },

  setSyntaxId: async (mode, id) => {
    const syntaxId = syntaxOf(id);
    const remember = () => set(mode === "dark" ? { darkSyntaxId: syntaxId } : { lightSyntaxId: syntaxId });
    // Only the code changes colour — the frame keeps its surfaces — so no curtain: editors and
    // terminals recolour in place, as they do when a token colour is edited anywhere else.
    remember();
    if (get().resolved === mode) set({ monacoTheme: applyToDocument(get()) });
    await setSetting(mode === "dark" ? DARK_SYNTAX_KEY : LIGHT_SYNTAX_KEY, syntaxId);
  },

  syncMonacoTheme: () => {
    const next = monacoThemeName(activeScheme(get()).id, isGlassPainted());
    if (next !== get().monacoTheme) set({ monacoTheme: next });
  },
}));

// Light/dark and the two schemes are picked in Settings, which only the main window has — so a
// detached window learns about them here or not at all. See `lib/settingsSync`.
watchSettings([SETTING_KEY, DARK_KEY, LIGHT_KEY, DARK_SYNTAX_KEY, LIGHT_SYNTAX_KEY], () =>
  useThemeStore.getState().sync(),
);
