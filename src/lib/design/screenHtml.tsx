/**
 * One screen of a design as a page of its own, drawn by the same renderer as the canvas
 * (`DesignNodeView`), so a photo of it is what a person sees in «Diseño». The design bench
 * photographs these, and the AI's visual review looks at them.
 */
import { renderToStaticMarkup } from "react-dom/server";
import type { DesignDoc, DesignScreen } from "../../types/design";
import { DesignNodeView } from "../../components/design/DesignRenderer";
import { allScreens, tokenVars } from "./tree";
import { fontLinks } from "./fonts";

/** `fonts: false` draws as the app did before it loaded typefaces: for the bench's «before». */
export function screenHtml(doc: DesignDoc, screen: DesignScreen, dark: boolean, opts: { fonts?: boolean } = {}): string {
  const vars = tokenVars(doc, dark);
  const body = renderToStaticMarkup(
    <div
      data-screen-id={screen.id}
      style={{
        ...vars,
        width: screen.width,
        minHeight: screen.height ?? 600,
        background: "var(--color-background,#fff)",
        color: "var(--color-text,#111)",
        fontFamily: "var(--font-body, system-ui, sans-serif)",
        colorScheme: dark ? "dark" : "light",
      }}
    >
      <DesignNodeView node={screen.root} ctx={{ doc, width: screen.width, base: screen.width }} parentFlex={false} />
    </div>,
  );
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(screen.name)}</title>${opts.fonts === false ? "" : fontLinks(doc)}<style>html,body{margin:0;background:${dark ? "#0b0b0d" : "#fff"}}body{width:${screen.width}px}</style></head><body>${body}</body></html>`;
}

/** The screens worth a photo: those with something in them. */
export function drawnScreens(doc: DesignDoc): DesignScreen[] {
  return allScreens(doc).filter((s) => (s.root.children ?? []).length > 0);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
