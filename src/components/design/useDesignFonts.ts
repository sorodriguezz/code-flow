/**
 * Loads the typefaces a design uses (from the list in `lib/design/fonts.ts`) into the page that
 * draws it — the canvas, the prototype window — so a design set in Fraunces is seen in Fraunces and
 * not in the system's font. One `<link>` per page, replaced when the families change.
 */
import { useEffect, useMemo } from "react";
import type { DesignDoc } from "../../types/design";
import { fontsUrl, usedFamilies } from "../../lib/design/fonts";

const LINK_ID = "cf-design-fonts";

export function useDesignFonts(doc: DesignDoc | null | undefined): void {
  const url = useMemo(() => (doc ? fontsUrl(usedFamilies(doc)) : null), [doc]);
  useEffect(() => {
    if (!url) return;
    let link = document.getElementById(LINK_ID) as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement("link");
      link.id = LINK_ID;
      link.rel = "stylesheet";
      document.head.appendChild(link);
    }
    // Families only accumulate while the page is open: one design's fonts never vanish from under
    // another drawn beside it.
    if (link.href !== url) link.href = url;
  }, [url]);
}
