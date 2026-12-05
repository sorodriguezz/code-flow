/**
 * How the AIs on one design keep out of each other's way (user, 2026-12-04: «y como puedes mejorar
 * eso» — about several AIs working at once with no notion of each other).
 *
 * - Zones: each AI at work holds the nodes it was sent with (the selection), or else the nodes its
 *   answer is touching so far. They are outlined in its colour, and every new request is told about
 *   the others' zones so it works outside them.
 * - Collisions: two pending proposals that change, move or remove the same nodes collide; the card
 *   says with which one and marks the lines.
 * - «Adaptar»: what failed to apply when a proposal was accepted goes back to an AI with the reason,
 *   to be redone on the design as it is now.
 *
 * All pure: the panel and the canvas call these with what the store holds.
 */
import type { DesignDoc, DesignNode, DesignOp, DesignProposal } from "../../types/design";
import { touchedIds } from "../../lib/design/streamOps";

function find(doc: DesignDoc, id: string): DesignNode | null {
  const walk = (n: DesignNode): DesignNode | null => {
    if (n.id === id) return n;
    for (const c of n.children ?? []) {
      const hit = walk(c);
      if (hit) return hit;
    }
    return null;
  };
  for (const page of doc.pages) for (const s of page.screens) {
    const hit = walk(s.root);
    if (hit) return hit;
  }
  return null;
}

/** How a node is named to a model: its name (or kind) and its id. */
export function nodeLabel(doc: DesignDoc, id: string): string {
  const n = find(doc, id);
  if (!n) return id;
  const text = typeof n.props?.text === "string" ? ` «${n.props.text.slice(0, 30)}»` : "";
  return `${n.name ?? n.type}${text} (id ${id})`;
}

export interface BusyAgent {
  label: string;
  prompt: string;
  zone: string[];
}

/**
 * What a new request is told about the AIs already at work: who, on what, and which nodes not to
 * touch. Empty with nobody else at work.
 */
export function busyNote(doc: DesignDoc, others: BusyAgent[]): string {
  if (!others.length) return "";
  const lines = others.map((o) => {
    const asked = o.prompt ? ` — le pidieron: «${o.prompt.slice(0, 160)}»` : "";
    const zone = o.zone.length ? `\n  Nodos que está usando: ${o.zone.map((id) => nodeLabel(doc, id)).join("; ")}` : "\n  Aún no se sabe en qué nodos trabaja: evita lo que le pidieron.";
    return `- ${o.label}${asked}${zone}`;
  });
  return [
    "=== OTRAS IA TRABAJANDO AHORA EN ESTE DISEÑO ===",
    "No modifiques, muevas ni borres los nodos que usan ni lo que contienen; trabaja fuera de ellos. Si tu pedido necesita uno, crea lo tuyo al lado.",
    ...lines,
  ].join("\n");
}

/** Every node under `id` in the design, itself included. */
function subtree(doc: DesignDoc, id: string): string[] {
  const n = find(doc, id);
  if (!n) return [id];
  const out: string[] = [];
  const walk = (x: DesignNode) => {
    out.push(x.id);
    (x.children ?? []).forEach(walk);
  };
  walk(n);
  return out;
}

/** The nodes one operation lays claim to: what it touches, and everything under what it removes. */
function claimsOf(doc: DesignDoc, op: DesignOp): string[] {
  const ids = touchedIds(op);
  return op.op === "remove_node" ? ids.flatMap((id) => subtree(doc, id)) : ids;
}

export interface Collisions {
  /** Operation index → the proposals it collides with. */
  byOp: Map<number, string[]>;
  /** Other proposal → how many of this one's operations collide with it. */
  against: Map<string, number>;
}

/** Where `proposal` collides with the other pending proposals on the design as it is. */
export function collisions(doc: DesignDoc, proposal: DesignProposal, others: DesignProposal[]): Collisions {
  const byOp = new Map<number, string[]>();
  const against = new Map<string, number>();
  const theirs = others.filter((o) => o.id !== proposal.id).map((o) => ({ id: o.id, claims: new Set(o.ops.flatMap((op) => claimsOf(doc, op))) }));
  if (!theirs.length) return { byOp, against };
  proposal.ops.forEach((op, i) => {
    const mine = claimsOf(doc, op);
    if (!mine.length) return;
    const hit = theirs.filter((t) => mine.some((id) => t.claims.has(id))).map((t) => t.id);
    if (!hit.length) return;
    byOp.set(i, hit);
    for (const id of hit) against.set(id, (against.get(id) ?? 0) + 1);
  });
  return { byOp, against };
}

export interface Leftover {
  proposalId: string;
  prompt: string;
  ops: DesignOp[];
  errors: string[];
}

/** What an AI is given to redo the operations that failed: each one, and why it failed. */
export function adaptNote(left: Leftover): string {
  return [
    "=== CAMBIOS QUE NO SE PUDIERON APLICAR ===",
    `Venían de una propuesta${left.prompt ? ` para «${left.prompt.slice(0, 200)}»` : ""}. El diseño cambió desde entonces (otra propuesta se aceptó antes), así que fallaron.`,
    "Rehazlos sobre el diseño tal como está ahora, con la misma intención: usa los ids que existen hoy, y si lo que tocaban ya no está, ponlo donde corresponda. No repitas lo que ya está hecho.",
    ...left.ops.map((op, i) => `- ${JSON.stringify(op)}\n  Falló: ${left.errors[i] || "sin detalle"}`),
  ].join("\n");
}

export interface Section {
  id: string;
  name: string;
}

/** What the first engine of «Repartir entre IAs» is asked for: the skeleton alone. */
export function structureNote(engines: number): string {
  const most = Math.max(2, Math.min(6, engines * 2));
  return [
    "=== TRABAJO REPARTIDO ENTRE IA: PASO 1, LA ESTRUCTURA ===",
    `Esta vez haz SOLO la estructura: la pantalla (nueva, o la actual si el pedido es sobre ella) y, como hijos directos de su raíz, entre 2 y ${most} frames vacíos, uno por sección (cabecera, hero, formulario, pie…).`,
    "Cada frame con un nombre claro de lo que contendrá, su layout (dirección, ancho, alto aproximado, padding, gap) y su fondo. Sin contenido dentro: textos, botones e imágenes los pondrán después otras IA, una por sección, al mismo tiempo.",
  ].join("\n");
}

/** What each engine of «Repartir entre IAs» is told about its part. */
export function sectionNote(mine: Section, all: Section[]): string {
  const others = all.filter((s) => s.id !== mine.id).map((s) => `«${s.name}» (id ${s.id})`);
  return [
    "=== TRABAJO REPARTIDO ENTRE IA: TU SECCIÓN ===",
    `Te toca solo la sección «${mine.name}» (id ${mine.id}), que está seleccionada. Llénala con el contenido que pide el pedido para esa parte: agrega los nodos dentro de ella (parent ${mine.id}) y ajusta su layout si hace falta.`,
    others.length ? `Otras IA llenan a la vez las demás secciones: ${others.join(", ")}. No las toques, ni nada fuera de tu sección.` : "",
    "Mantén el estilo del resto del diseño (tokens, tipografía, colores).",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * The sections the structure pass left: the children of the screen it added, or else the frames it
 * added to screens that were already there. And the screen they are in, when it is a new one.
 */
export function sectionsOf(before: DesignDoc, after: DesignDoc): { screen: string | null; sections: Section[] } {
  const oldScreens = new Set(before.pages.flatMap((p) => p.screens.map((s) => s.id)));
  const had = new Set<string>();
  const walk = (n: DesignNode, out: Set<string>) => {
    out.add(n.id);
    (n.children ?? []).forEach((c) => walk(c, out));
  };
  for (const page of before.pages) for (const s of page.screens) walk(s.root, had);
  const named = (n: DesignNode): Section => ({ id: n.id, name: n.name ?? n.type });
  for (const page of after.pages)
    for (const s of page.screens) {
      if (oldScreens.has(s.id)) continue;
      const kids = (s.root.children ?? []).filter((c) => c.type === "frame");
      if (kids.length) return { screen: s.id, sections: kids.map(named) };
    }
  const sections: Section[] = [];
  const scan = (n: DesignNode) => {
    for (const c of n.children ?? []) {
      if (!had.has(c.id)) {
        if (c.type === "frame") sections.push(named(c));
      } else scan(c);
    }
  };
  for (const page of after.pages) for (const s of page.screens) if (oldScreens.has(s.id)) scan(s.root);
  return { screen: null, sections };
}
