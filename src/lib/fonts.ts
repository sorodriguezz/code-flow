/**
 * The faces the app can be drawn in — Ajustes › Apariencia › Fuentes (user, 2026-12-07: «al menos
 * 8 fuentes para que se usen completamente en la app… elegantes, profesionales y modernas, no tan
 * retro»).
 *
 * Two independent choices: the interface face (`--font-sans`) and the code face (`--font-mono`).
 * Nearly everything in the app reaches its face through those two variables — the `font-sans` /
 * `font-mono` utilities and `body` in `index.css` — so rewriting them on `:root` (see `fontStore`)
 * repaints the whole window. The few places that need a family *name* rather than a variable
 * (Monaco, xterm, the grid's canvas measurement) read `uiFontStack` / `codeFontStack` instead.
 *
 * Every face is a variable font from the bundle (`@fontsource-variable/*`), never the network.
 * Only the two defaults are imported up front (`main.tsx`, `satellite.tsx`); the rest arrive as a
 * code-split CSS chunk the first time they are chosen or previewed, so a face nobody picked costs
 * nothing at runtime. Left out on purpose: the "designer" grotesques (Space Grotesk, Outfit, Sora),
 * which read retro or blur at the 12px the chrome is set in.
 */

export type FontKind = "ui" | "code";

export interface FontOption {
  id: string;
  /** Shown as is: a typeface's name is not translated. */
  name: string;
  /** The `@font-face` family the package declares; `null` for the system face. */
  family: string | null;
  /** Fetches the face's `@font-face` rules. Resolves at once for the faces bundled up front. */
  load: () => Promise<unknown>;
}

const none = () => Promise.resolve();

/** The tail every interface stack ends in — the platform's own UI face. */
export const SANS_FALLBACK = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", sans-serif';
/** The tail every code stack ends in. */
export const MONO_FALLBACK = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';

export const UI_FONTS: FontOption[] = [
  { id: "instrument-sans", name: "Instrument Sans", family: "Instrument Sans Variable", load: none },
  {
    id: "inter",
    name: "Inter",
    family: "Inter Variable",
    load: () => Promise.all([import("@fontsource-variable/inter/wght.css"), import("@fontsource-variable/inter/wght-italic.css")]),
  },
  {
    id: "geist",
    name: "Geist",
    family: "Geist Variable",
    load: () => Promise.all([import("@fontsource-variable/geist/wght.css"), import("@fontsource-variable/geist/wght-italic.css")]),
  },
  {
    id: "ibm-plex-sans",
    name: "IBM Plex Sans",
    family: "IBM Plex Sans Variable",
    load: () =>
      Promise.all([import("@fontsource-variable/ibm-plex-sans/wght.css"), import("@fontsource-variable/ibm-plex-sans/wght-italic.css")]),
  },
  {
    id: "manrope",
    name: "Manrope",
    family: "Manrope Variable",
    load: () => import("@fontsource-variable/manrope/wght.css"),
  },
  {
    id: "plus-jakarta-sans",
    name: "Plus Jakarta Sans",
    family: "Plus Jakarta Sans Variable",
    load: () =>
      Promise.all([
        import("@fontsource-variable/plus-jakarta-sans/wght.css"),
        import("@fontsource-variable/plus-jakarta-sans/wght-italic.css"),
      ]),
  },
  {
    id: "dm-sans",
    name: "DM Sans",
    family: "DM Sans Variable",
    load: () => Promise.all([import("@fontsource-variable/dm-sans/wght.css"), import("@fontsource-variable/dm-sans/wght-italic.css")]),
  },
  {
    id: "figtree",
    name: "Figtree",
    family: "Figtree Variable",
    load: () => Promise.all([import("@fontsource-variable/figtree/wght.css"), import("@fontsource-variable/figtree/wght-italic.css")]),
  },
  {
    id: "onest",
    name: "Onest",
    family: "Onest Variable",
    load: () => import("@fontsource-variable/onest/wght.css"),
  },
  {
    id: "mona-sans",
    name: "Mona Sans",
    family: "Mona Sans Variable",
    load: () => Promise.all([import("@fontsource-variable/mona-sans/wght.css"), import("@fontsource-variable/mona-sans/wght-italic.css")]),
  },
  // The platform's own face — SF Pro on macOS, Segoe UI Variable on Windows. Nothing to load.
  { id: "system", name: "System", family: null, load: none },
];

export const CODE_FONTS: FontOption[] = [
  { id: "jetbrains-mono", name: "JetBrains Mono", family: "JetBrains Mono Variable", load: none },
  {
    id: "geist-mono",
    name: "Geist Mono",
    family: "Geist Mono Variable",
    load: () => Promise.all([import("@fontsource-variable/geist-mono/wght.css"), import("@fontsource-variable/geist-mono/wght-italic.css")]),
  },
  {
    id: "fira-code",
    name: "Fira Code",
    family: "Fira Code Variable",
    load: () => import("@fontsource-variable/fira-code/wght.css"),
  },
  {
    id: "cascadia-code",
    name: "Cascadia Code",
    family: "Cascadia Code Variable",
    load: () =>
      Promise.all([import("@fontsource-variable/cascadia-code/wght.css"), import("@fontsource-variable/cascadia-code/wght-italic.css")]),
  },
  {
    id: "source-code-pro",
    name: "Source Code Pro",
    family: "Source Code Pro Variable",
    load: () =>
      Promise.all([import("@fontsource-variable/source-code-pro/wght.css"), import("@fontsource-variable/source-code-pro/wght-italic.css")]),
  },
  {
    id: "roboto-mono",
    name: "Roboto Mono",
    family: "Roboto Mono Variable",
    load: () =>
      Promise.all([import("@fontsource-variable/roboto-mono/wght.css"), import("@fontsource-variable/roboto-mono/wght-italic.css")]),
  },
];

export const DEFAULT_UI_FONT = "instrument-sans";
export const DEFAULT_CODE_FONT = "jetbrains-mono";

export function fontsFor(kind: FontKind): FontOption[] {
  return kind === "ui" ? UI_FONTS : CODE_FONTS;
}

export function defaultFontId(kind: FontKind): string {
  return kind === "ui" ? DEFAULT_UI_FONT : DEFAULT_CODE_FONT;
}

/** The option for `id`, or the default when it names nothing (a face dropped in a later version). */
export function findFont(kind: FontKind, id: string | null | undefined): FontOption {
  const list = fontsFor(kind);
  return list.find((option) => option.id === id) ?? list.find((option) => option.id === defaultFontId(kind))!;
}

/**
 * A face's full stack. The defaults keep the static family name after the variable one, exactly as
 * `index.css` writes them, so the stack in force before anyone opens this setting is byte-for-byte
 * the one the stylesheet ships.
 */
export function fontStack(kind: FontKind, option: FontOption): string {
  const fallback = kind === "ui" ? SANS_FALLBACK : MONO_FALLBACK;
  if (!option.family) return `system-ui, ${fallback}`;
  const bare = option.family.replace(/ Variable$/, "");
  return `"${option.family}", "${bare}", ${fallback}`;
}

export function uiFontStackFor(id: string | null | undefined): string {
  return fontStack("ui", findFont("ui", id));
}

export function codeFontStackFor(id: string | null | undefined): string {
  return fontStack("code", findFont("code", id));
}

/**
 * Loads a face and waits until the webview can draw it. Importing the CSS only *declares* the
 * `@font-face`; the file is fetched the first time something asks for it, and Monaco / xterm /
 * canvas measure whatever is there at that moment — so ask for it explicitly before switching.
 * Guarded, because the test environment has no `FontFaceSet`.
 */
export async function ensureFontLoaded(option: FontOption): Promise<void> {
  await option.load().catch(() => undefined);
  if (!option.family || typeof document === "undefined" || !document.fonts) return;
  await Promise.all([
    document.fonts.load(`400 13px "${option.family}"`),
    document.fonts.load(`600 13px "${option.family}"`),
    document.fonts.load(`italic 400 13px "${option.family}"`),
  ]).catch(() => undefined);
}
