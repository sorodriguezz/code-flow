import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { withThemeTransition } from "../lib/themeTransition";
import { watchSettings } from "../lib/settingsSync";
import {
  codeFontStackFor,
  ensureFontLoaded,
  findFont,
  uiFontStackFor,
  DEFAULT_CODE_FONT,
  DEFAULT_UI_FONT,
  type FontKind,
} from "../lib/fonts";

/**
 * The interface and code faces — Ajustes › Apariencia › Fuentes. See `lib/fonts.ts` for the
 * catalogue and why two CSS variables are enough to repaint the whole app.
 *
 * Applied by rewriting `--font-sans` / `--font-mono` on `<html>`, the same way `accentStore`
 * rewrites `--cf-accent`; a default is applied by *removing* the override, so the stylesheet's own
 * value is what stands when nothing was chosen.
 *
 * The choice is mirrored in `localStorage` so a window's first paint is already in the right face:
 * the settings row is an async round-trip to Rust, and a frame of Instrument Sans before Geist is
 * exactly the flash this avoids. The settings row stays the truth; the mirror is only a head start.
 */

const UI_KEY = "ui_font";
const CODE_KEY = "code_font";
const MIRROR_KEY = "cf-fonts";

interface FontState {
  uiFontId: string;
  codeFontId: string;
  init: () => Promise<void>;
  /** Re-reads the rows after another window wrote them — see `lib/settingsSync`. */
  sync: () => Promise<void>;
  setFont: (kind: FontKind, id: string) => Promise<void>;
}

function readMirror(): { ui: string; code: string } {
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    const parsed = raw ? (JSON.parse(raw) as { ui?: unknown; code?: unknown }) : {};
    return {
      ui: findFont("ui", typeof parsed.ui === "string" ? parsed.ui : null).id,
      code: findFont("code", typeof parsed.code === "string" ? parsed.code : null).id,
    };
  } catch {
    return { ui: DEFAULT_UI_FONT, code: DEFAULT_CODE_FONT };
  }
}

function writeMirror(ui: string, code: string) {
  try {
    localStorage.setItem(MIRROR_KEY, JSON.stringify({ ui, code }));
  } catch {
    // Storage full or disabled: the next start just paints one frame in the default face.
  }
}

function applyToDocument(ui: string, code: string) {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  if (ui === DEFAULT_UI_FONT) style.removeProperty("--font-sans");
  else style.setProperty("--font-sans", uiFontStackFor(ui));
  if (code === DEFAULT_CODE_FONT) style.removeProperty("--font-mono");
  else style.setProperty("--font-mono", codeFontStackFor(code));
}

/** Loads both faces, then puts them on the document — loaded first, so nothing is drawn in a
 *  fallback and then re-laid out a moment later. */
async function loadAndApply(ui: string, code: string, transition: boolean) {
  await Promise.all([ensureFontLoaded(findFont("ui", ui)), ensureFontLoaded(findFont("code", code))]);
  const commit = () => {
    useFontStore.setState({ uiFontId: ui, codeFontId: code });
    applyToDocument(ui, code);
    writeMirror(ui, code);
  };
  if (transition) withThemeTransition(commit);
  else commit();
}

const mirrored = readMirror();

export const useFontStore = create<FontState>((_set, get) => ({
  uiFontId: mirrored.ui,
  codeFontId: mirrored.code,

  init: async () => {
    const stored = await getSettings([UI_KEY, CODE_KEY]).catch(() => null);
    if (!stored) return;
    await loadAndApply(findFont("ui", stored[UI_KEY]).id, findFont("code", stored[CODE_KEY]).id, false);
  },

  sync: async () => {
    const stored = await getSettings([UI_KEY, CODE_KEY]).catch(() => null);
    if (!stored) return;
    const ui = findFont("ui", stored[UI_KEY]).id;
    const code = findFont("code", stored[CODE_KEY]).id;
    if (ui === get().uiFontId && code === get().codeFontId) return;
    // The same curtain the main window drew for the same change — see `setFont`.
    await loadAndApply(ui, code, true);
  },

  setFont: async (kind, id) => {
    const option = findFont(kind, id);
    const key = kind === "ui" ? UI_KEY : CODE_KEY;
    const current = kind === "ui" ? get().uiFontId : get().codeFontId;
    // Re-picking the face in force: persisted, but no curtain over an identical window.
    if (current !== option.id) {
      const ui = kind === "ui" ? option.id : get().uiFontId;
      const code = kind === "code" ? option.id : get().codeFontId;
      // Wiped across the window like the accent: a face change re-lays out every line of text.
      await loadAndApply(ui, code, true);
    }
    await setSetting(key, option.id).catch(() => undefined);
  },
}));

/**
 * Called once per window before React renders: puts the mirrored choice on the document
 * synchronously, then reconciles with the settings rows.
 */
export function startFonts() {
  const { uiFontId, codeFontId } = useFontStore.getState();
  applyToDocument(uiFontId, codeFontId);
  // Kick the faces' files off now; the stack already names them, so text swaps in as they land.
  void ensureFontLoaded(findFont("ui", uiFontId));
  void ensureFontLoaded(findFont("code", codeFontId));
  void useFontStore.getState().init();
}

/** The interface stack in force, as a family string (for canvas `font` and editors that want a name). */
export function useUiFontStack(): string {
  return uiFontStackFor(useFontStore((s) => s.uiFontId));
}

/** The code stack in force, as a family string — Monaco and xterm measure by name, not by `var()`. */
export function useCodeFontStack(): string {
  return codeFontStackFor(useFontStore((s) => s.codeFontId));
}

/** Non-React reads of the same, for code that measures outside a render. */
export function currentUiFontStack(): string {
  return uiFontStackFor(useFontStore.getState().uiFontId);
}

export function currentCodeFontStack(): string {
  return codeFontStackFor(useFontStore.getState().codeFontId);
}

// Picked in Settings, which only the main window has. See `lib/settingsSync`.
watchSettings([UI_KEY, CODE_KEY], () => useFontStore.getState().sync());
