/**
 * The AI looks at what it drew and fixes it, once, before anyone decides (user, 2026-12-04: «que la
 * IA vea lo que diseñó»). A proposal's screens are drawn by the canvas's own renderer and
 * photographed in a headless browser, `layoutCheck` measures them, and a second request — told to
 * find faults, not to create — gets the photos, the measures, the art direction and the original
 * ask. Its fixes join the proposal only when they do not make the measures worse; either way, what
 * it found is written on the proposal. It stays one proposal, accepted whole, in part, or not at all.
 */
import type { DesignDoc, DesignOp, DesignProposal, DesignScreen } from "../../types/design";
import { designAmendProposal, designCapture, designGenerate, designPreviewOps, designProposalPreview, designProposals } from "../../lib/tauri/designCommands";
import { drawnScreens, screenHtml } from "../../lib/design/screenHtml";
import { layoutCheck, type LayoutReport } from "../../lib/design/layoutCheck";
import { allScreens, screenOfNode } from "../../lib/design/tree";
import { touchedIds } from "../../lib/design/streamOps";

/** Kinds of finding that are faults of the drawing itself, the ones a fix must not add to. */
const FAULTS = new Set(["overflow", "clipped", "overlap", "crowded", "offscreen"]);

/** At most this many screens photographed per review. */
const MAX_SCREENS = 3;

export interface ReviewOutcome {
  found: string;
  fixed: number;
  /** The fixes made the measures worse and were left out. */
  discarded: boolean;
  /** The person decided while it looked: the fixes came as a proposal of their own, or not at all. */
  late?: "accepted" | "rejected";
}

/** Where the proposal stands now: the person may decide while the review looks. */
async function statusOf(designId: string, id: string): Promise<string | undefined> {
  return (await designProposals(designId)).find((p) => p.id === id)?.status;
}

/** The screens a proposal draws on: new ones, and those holding what it adds or changes. */
export function screensOf(doc: DesignDoc, ops: DesignOp[], fallback: string | null): DesignScreen[] {
  const ids = new Set<string>();
  for (const op of ops) {
    if (op.op === "add_screen" && op.screen.id) ids.add(op.screen.id);
    for (const id of touchedIds(op)) {
      const s = screenOfNode(doc, id);
      if (s) ids.add(s.id);
    }
  }
  if (!ids.size && fallback) ids.add(fallback);
  const drawn = new Set(drawnScreens(doc).map((s) => s.id));
  return allScreens(doc)
    .filter((s) => ids.has(s.id) && drawn.has(s.id))
    .slice(0, MAX_SCREENS);
}

async function photograph(doc: DesignDoc, screens: DesignScreen[]): Promise<Array<{ screen: DesignScreen; path: string; report: LayoutReport | null }>> {
  const check = layoutCheck.toString();
  return Promise.all(
    screens.map(async (screen) => {
      const shot = await designCapture(screenHtml(doc, screen, false), screen.width, check);
      return { screen, path: shot.path, report: (shot.report as LayoutReport | null) ?? null };
    }),
  );
}

const faults = (reports: Array<{ report: LayoutReport | null }>) => reports.reduce((n, r) => n + (r.report?.findings.filter((f) => FAULTS.has(f.kind)).length ?? 0), 0);

/** What the measures say, short, for the reviewing model. */
function measured(shots: Array<{ screen: DesignScreen; report: LayoutReport | null }>) {
  return shots.map(({ screen, report }) => ({
    pantalla: `${screen.name} (${screen.id}, ${screen.width}px)`,
    hallazgos: report?.findings.slice(0, 30) ?? [],
    tamañosDeTexto: report?.sizes ?? {},
    jerarquíaPlana: report ? `${Math.round(report.flatness * 100)}% del texto en el tamaño más usado` : "",
  }));
}

export async function reviewProposal(args: {
  designId: string;
  proposal: DesignProposal;
  ask: string;
  screen: string | null;
  provider?: string | null;
  runId?: string;
  labels: { found: (text: string, fixed: number) => string; discarded: (text: string, count: number) => string; clean: string };
}): Promise<ReviewOutcome> {
  const start = await statusOf(args.designId, args.proposal.id);
  if (start === "rejected") return { found: "", fixed: 0, discarded: false, late: "rejected" };
  // Already accepted: the design holds the proposal, which must not be laid on it a second time.
  const pending = start === "pending";
  const { doc } = pending ? await designProposalPreview(args.proposal.id, null) : await designPreviewOps(args.designId, []);
  const screens = screensOf(doc, args.proposal.ops, args.screen);
  if (!screens.length) return { found: "", fixed: 0, discarded: false };
  const before = await photograph(doc, screens);
  const extra = JSON.stringify({ pedido: args.ask, resumenDeLaPropuesta: args.proposal.summary, medido: measured(before) }, null, 1);
  const answer = await designGenerate({
    id: args.designId,
    mode: "review",
    prompt: "",
    screen: screens[0].id,
    extra,
    images: before.map((b) => b.path),
    runId: args.runId,
    provider: args.provider ?? null,
    base: pending ? args.proposal.id : null,
  });
  const found = answer.summary.trim();
  // Decided while it looked (user, 2026-12-04): rejected, it ends here; accepted, its fixes are
  // weighed on the design as it is now and come as a proposal of their own (`amend_proposal`).
  const status = await statusOf(args.designId, args.proposal.id);
  if (status === "rejected") return { found, fixed: 0, discarded: false, late: "rejected" };
  const late = status && status !== "pending" ? ("accepted" as const) : undefined;
  if (!answer.ops.length) {
    if (late) return { found, fixed: 0, discarded: false, late };
    await designAmendProposal(args.proposal.id, [], found ? args.labels.found(found, 0) : args.labels.clean);
    return { found, fixed: 0, discarded: false };
  }
  // The fixes are weighed on the drawing: kept only if they do not add faults.
  const after = await designPreviewOps(args.designId, late ? answer.ops : [...args.proposal.ops, ...answer.ops]);
  const shotsAfter = await photograph(after.doc, screens.map((s) => allScreens(after.doc).find((x) => x.id === s.id) ?? s));
  if (faults(shotsAfter) > faults(before)) {
    if (!late) await designAmendProposal(args.proposal.id, [], args.labels.discarded(found, answer.ops.length));
    return { found, fixed: 0, discarded: true, late };
  }
  await designAmendProposal(args.proposal.id, answer.ops, args.labels.found(found, answer.ops.length));
  return { found, fixed: answer.ops.length, discarded: false, late };
}
