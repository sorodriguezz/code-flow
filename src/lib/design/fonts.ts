/**
 * The typefaces a design can use and actually show: each is loaded from Google Fonts on the canvas,
 * the prototype, the photos of the design bench and the exported code. A family not on this list is
 * drawn in the next one of its stack — usually the system's — so a design that names one would not
 * look like what the AI chose. The same list goes to the AI (`src-tauri/src/design/fonts.rs`).
 */
import type { DesignDoc } from "../../types/design";

/** Family → the `wght` axis or weights Google serves for it. */
export const DESIGN_FONTS: Record<string, string> = {
  // Sans
  Inter: "300..800",
  Manrope: "300..800",
  "DM Sans": "300..800",
  "Plus Jakarta Sans": "300..800",
  Outfit: "300..800",
  Sora: "300..800",
  "Space Grotesk": "300..700",
  "IBM Plex Sans": "300;400;500;600;700",
  "Work Sans": "300..800",
  Figtree: "300..800",
  Onest: "300..800",
  // Serif
  Fraunces: "300..800",
  "Playfair Display": "400..800",
  Lora: "400..700",
  "Source Serif 4": "300..800",
  "Instrument Serif": "400",
  Newsreader: "300..800",
  "DM Serif Display": "400",
  // Mono
  "JetBrains Mono": "300..800",
  "IBM Plex Mono": "300;400;500;600;700",
  "Space Mono": "400;700",
  // Display
  "Bricolage Grotesque": "300..800",
  Syne: "400..800",
  Unbounded: "300..800",
};

/** The families of the list a CSS `font-family` value names, in its order. */
export function familiesIn(value: unknown): string[] {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((f) => f.trim().replace(/^["']|["']$/g, ""))
    .filter((f) => f in DESIGN_FONTS);
}

/** Every listed family a design uses, in its tokens or in a node's style. */
export function usedFamilies(doc: DesignDoc): string[] {
  const out = new Set<string>();
  for (const t of Object.values(doc.tokens?.font ?? {})) {
    familiesIn(t.value).forEach((f) => out.add(f));
    familiesIn(t.dark).forEach((f) => out.add(f));
  }
  const walk = (n: { style?: Record<string, unknown>; children?: unknown[] }) => {
    familiesIn(n.style?.fontFamily).forEach((f) => out.add(f));
    (n.children as (typeof n)[] | undefined)?.forEach(walk);
  };
  for (const p of doc.pages ?? []) for (const s of p.screens ?? []) walk(s.root as never);
  for (const c of doc.components ?? []) walk(c.root as never);
  return [...out];
}

/** The Google Fonts stylesheet URL for some families, or null when there are none. */
export function fontsUrl(families: string[]): string | null {
  if (!families.length) return null;
  const parts = families.map((f) => {
    const w = DESIGN_FONTS[f];
    return `family=${f.replace(/ /g, "+")}:wght@${w}`;
  });
  return `https://fonts.googleapis.com/css2?${parts.join("&")}&display=swap`;
}

/** `<link>` tags that load what a design uses, for a page of its own. */
export function fontLinks(doc: DesignDoc): string {
  const url = fontsUrl(usedFamilies(doc));
  return url ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link rel="stylesheet" href="${url}">` : "";
}
