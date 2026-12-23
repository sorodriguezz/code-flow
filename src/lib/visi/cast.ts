import { hashOf } from "../agents/agentIcons";
import { BODY_NAMES, type BodyName } from "./core/parts/bodies.ts";
import { FIGURES, FIGURE_NAMES, allowed } from "./core/parts/figure.ts";
import { HEAD_NAMES, type HeadName } from "./core/parts/heads.ts";
import type { Colours } from "./core/colours.ts";
import type { FeelingName } from "./core/feelings.ts";

export interface FaceShape {
  head: HeadName;
  body: BodyName;
}

/** visi's own characters, each a head and a body drawn for one another. */
export const NAMED: FaceShape[] = FIGURE_NAMES.map((name) => ({ head: FIGURES[name].head, body: FIGURES[name].body }));
/** Every head on every body it can sit on. */
export const SHAPES: FaceShape[] = HEAD_NAMES.flatMap((head) => BODY_NAMES.filter((body) => allowed(head, body)).map((body) => ({ head, body })));

/** A face as an agent keeps it. */
export const faceKey = (shape: FaceShape): string => `${shape.head}/${shape.body}`;

/** The face `key` names; `null` for «Automático», and for one there is no longer. */
export function faceOfKey(key: string | undefined): FaceShape | null {
  return (key && SHAPES.find((shape) => faceKey(shape) === key)) || null;
}

/**
 * A face for each agent of a call: the one chosen for it, or one picked from its id, so an agent keeps its own from one call to the
 * next, unless somebody has chosen it or somebody before it on the team already has it — then the next one free. visi's seven
 * characters go first, and past them every other head and body.
 */
export function castFaces(agents: readonly { memberId: string; agentId: string; face?: string }[]): Map<string, FaceShape> {
  const out = new Map<string, FaceShape>();
  const worn = new Set<string>();
  // What somebody chose is theirs, whoever comes first: two that chose the same both have it.
  for (const agent of agents) {
    const chosen = faceOfKey(agent.face);
    if (!chosen) continue;
    worn.add(faceKey(chosen));
    out.set(agent.memberId, chosen);
  }
  for (const agent of agents) {
    if (out.has(agent.memberId)) continue;
    const hash = hashOf(agent.agentId);
    const free = (shapes: FaceShape[]) => shapes.map((_, i) => shapes[(hash + i) % shapes.length]).find((shape) => !worn.has(faceKey(shape)));
    const shape = free(NAMED) ?? free(SHAPES) ?? SHAPES[hash % SHAPES.length];
    worn.add(faceKey(shape));
    out.set(agent.memberId, shape);
  }
  return out;
}

/**
 * What a face shows while saying `text`: read from how the last sentence ends, never from what it
 * means — a guess at the meaning would smile over bad news.
 */
export function feelingOf(text: string): FeelingName {
  const end = text.trimEnd().replace(/["»”')\]]+$/, "").slice(-1);
  return end === "?" ? "curious" : end === "!" ? "delighted" : "warm";
}

/** `hex` turned `degrees` round the wheel, its lightness moved by `light` (−1 to 1). */
function shade(hex: string, degrees: number, light: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = Math.min(0.92, Math.max(0.12, (max + min) / 2 + light));
  const s = d ? d / (1 - Math.abs(max + min - 1)) : 0;
  const h = (!d ? 0 : max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + degrees + 360;
  const part = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(Math.min(1, Math.max(0, value)) * 255).toString(16).padStart(2, "0");
  };
  return `#${part(0)}${part(8)}${part(4)}`;
}

/**
 * The colours of a face, crown to chest, out of its agent's: neighbours of it on the wheel, so the
 * face is recognised by the colour its tile has. Each look keeps a tone of its own. Listening
 * turns the colours back round the wheel and thinking turns them on (`LAYERS`), so the look each is worn
 * with — `calm`, `curious`; `neutral` — starts as far the other way.
 */
export function faceColours(hex: string | undefined): Colours | undefined {
  if (!hex) return undefined;
  const from = (turn: number, light: number) => [shade(hex, turn - 30, light + 0.12), shade(hex, turn, light), shade(hex, turn + 25, light + 0.08), shade(hex, turn, light - 0.12)];
  return { feelings: { calm: from(38, 0), neutral: from(-38, 0), warm: from(8, 0.06), curious: from(28, 0.04), delighted: from(14, 0.1) } };
}
