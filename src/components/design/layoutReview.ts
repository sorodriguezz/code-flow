/**
 * The composition half of «Revisión»: `layoutCheck` run on the screens as the canvas draws them,
 * turned into the same findings the accessibility review gives, so both show and go to the AI
 * together.
 */
import type { DesignA11yFinding, DesignDoc } from "../../types/design";
import { allScreens } from "../../lib/design/tree";
import { layoutCheck, type LayoutFinding } from "../../lib/design/layoutCheck";

type Labels = (key: string, vars?: Record<string, string | number>) => string;

const SEVERITY: Record<LayoutFinding["kind"], DesignA11yFinding["severity"]> = {
  overflow: "error",
  clipped: "error",
  overlap: "error",
  crowded: "warning",
  offscreen: "error",
  target: "warning",
  measure: "info",
};

/** What the canvas shows wrong in each drawn screen, or in `only`. */
export function layoutFindings(doc: DesignDoc, l: Labels, only?: string | null): DesignA11yFinding[] {
  const out: DesignA11yFinding[] = [];
  for (const screen of allScreens(doc)) {
    if (only && screen.id !== only) continue;
    const el = document.querySelector(`[data-node-id="${CSS.escape(screen.root.id)}"]`);
    if (!el) continue;
    const report = layoutCheck(el);
    for (const f of report.findings) {
      out.push({ severity: SEVERITY[f.kind], rule: `layout-${f.kind}`, screen: screen.id, node: f.id || null, message: `${l(`design.layout.${f.kind}`)}: ${f.detail}` });
    }
    // A flat type scale: most of the text at one size, with enough text to tell.
    if (report.texts >= 12 && report.flatness > 0.55) {
      const [size] = Object.entries(report.sizes).sort((a, b) => b[1] - a[1])[0] ?? ["?"];
      out.push({ severity: "warning", rule: "layout-flat", screen: screen.id, node: null, message: l("design.layout.flat", { pct: Math.round(report.flatness * 100), size }) });
    }
  }
  return out;
}
