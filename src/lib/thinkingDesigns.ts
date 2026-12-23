import type { TranslationKey } from "./i18n/translations";
import type { HeadName } from "./visi/core/parts/heads.ts";

/**
 * How the thinking mark looks: a head (`lib/thinking/head`), one for the whole app, that goes where the user is.
 *
 * The twenty-one designs before it are kept, drawing and all; Settings offers the ones named here beside the heads. Whoever
 * had picked one that is not sees a head, and finds it still picked if it is ever added — the row is never rewritten.
 */
export const OFFERED_DESIGNS: readonly EarlierDesign[] = ["r2d2", "ghost", "rocky"];

export type ThinkingDesign = "head" | EarlierDesign;

export type EarlierDesign =
  | "sphere"
  | "orb"
  | "walle"
  | "bot"
  | "blob"
  | "axolotl"
  | "plasma"
  | "wave"
  | "liquid"
  | "crystal"
  | "cat"
  | "rocky"
  | "ghost"
  | "crab"
  | "baymax"
  | "r2d2"
  | "calcifer"
  | "cloud"
  | "bulb"
  | "alien"
  | "nutcracker";

export type ThinkingDesignKind = "css" | "canvas" | "head";

export const DEFAULT_THINKING_DESIGN: ThinkingDesign = "head";
/** What stands in for a head where one cannot be drawn (no WebGL). */
export const FALLBACK_DESIGN: EarlierDesign = "sphere";

/** The heads to choose from, the default first. */
export const THINKING_HEADS: readonly { id: HeadName; labelKey: TranslationKey }[] = [
  { id: "big", labelKey: "thinking.head.big" },
  { id: "small", labelKey: "thinking.head.small" },
  { id: "capsule", labelKey: "thinking.head.capsule" },
  { id: "block", labelKey: "thinking.head.block" },
  { id: "pebble", labelKey: "thinking.head.pebble" },
  { id: "drop", labelKey: "thinking.head.drop" },
  { id: "dome", labelKey: "thinking.head.dome" },
  { id: "loaf", labelKey: "thinking.head.loaf" },
];
export const DEFAULT_THINKING_HEAD: HeadName = "big";

export function storedThinkingHead(value: unknown): HeadName {
  return THINKING_HEADS.find((head) => head.id === value)?.id ?? DEFAULT_THINKING_HEAD;
}

const DEFAULT_FINISH_MS = 900;
const NUTCRACKER_FINISH_MS = 1600;
const CHARACTER_FINISH_MS = 1600;
/** Two hops and a smile. */
const HEAD_FINISH_MS = 1600;
const STRING_TYPE = "string";
const CSS_KIND: ThinkingDesignKind = "css";

export const THINKING_DESIGNS: readonly {
  id: EarlierDesign;
  labelKey: TranslationKey;
  kind: ThinkingDesignKind;
  finishMs?: number;
  voice?: true;
}[] = [
  { id: "sphere", labelKey: "thinking.sphere", kind: "canvas" },
  { id: "orb", labelKey: "thinking.orb", kind: "canvas", finishMs: 1400, voice: true },
  { id: "walle", labelKey: "thinking.walle", kind: "canvas", finishMs: CHARACTER_FINISH_MS, voice: true },
  { id: "bot", labelKey: "thinking.bot", kind: "css" },
  { id: "blob", labelKey: "thinking.blob", kind: "css" },
  { id: "axolotl", labelKey: "thinking.axolotl", kind: "canvas", finishMs: 1500, voice: true },
  { id: "plasma", labelKey: "thinking.plasma", kind: "css" },
  { id: "wave", labelKey: "thinking.wave", kind: "canvas", finishMs: 1400, voice: true },
  { id: "liquid", labelKey: "thinking.liquid", kind: "canvas", finishMs: 1400 },
  { id: "crystal", labelKey: "thinking.crystal", kind: "canvas", finishMs: 1750 },
  { id: "cat", labelKey: "thinking.cat", kind: "canvas", finishMs: 1600 },
  { id: "rocky", labelKey: "thinking.rocky", kind: "canvas", finishMs: 1650 },
  { id: "ghost", labelKey: "thinking.ghost", kind: "canvas", finishMs: 1500 },
  { id: "crab", labelKey: "thinking.crab", kind: "canvas", finishMs: 1600 },
  { id: "baymax", labelKey: "thinking.baymax", kind: "canvas", finishMs: CHARACTER_FINISH_MS, voice: true },
  { id: "r2d2", labelKey: "thinking.r2d2", kind: "canvas", finishMs: CHARACTER_FINISH_MS, voice: true },
  { id: "calcifer", labelKey: "thinking.calcifer", kind: "canvas", finishMs: CHARACTER_FINISH_MS, voice: true },
  { id: "cloud", labelKey: "thinking.cloud", kind: "canvas", finishMs: 1500, voice: true },
  { id: "bulb", labelKey: "thinking.bulb", kind: "canvas", finishMs: 1500, voice: true },
  { id: "alien", labelKey: "thinking.alien", kind: "canvas", finishMs: 1500, voice: true },
  { id: "nutcracker", labelKey: "thinking.nutcracker", kind: "canvas", finishMs: NUTCRACKER_FINISH_MS, voice: true },
];

export function isThinkingDesign(value: unknown): value is EarlierDesign {
  return THINKING_DESIGNS.some((design) => design.id === value);
}

const SUCCESSORS: Readonly<Record<string, EarlierDesign>> = { tars: "baymax", star: "cat", panda: "baymax", pixels: "rocky", network: "axolotl", spark: "calcifer", halo: "walle", moon: "baymax", atom: "r2d2" };

export function storedThinkingDesign(value: unknown, offered: readonly EarlierDesign[] = OFFERED_DESIGNS): ThinkingDesign {
  const design = readDesign(value);
  return design !== "head" && offered.includes(design) ? design : DEFAULT_THINKING_DESIGN;
}

function readDesign(value: unknown): ThinkingDesign {
  const current = isThinkingDesign(value);
  if (current) return value;
  const text = typeof value === STRING_TYPE;
  if (!text) return DEFAULT_THINKING_DESIGN;
  const key = value as string;
  const knownSuccessor = Object.prototype.hasOwnProperty.call(SUCCESSORS, key);
  if (!knownSuccessor) return DEFAULT_THINKING_DESIGN;
  const successor = SUCCESSORS[key];
  if (successor) return successor;
  return DEFAULT_THINKING_DESIGN;
}

export function thinkingDesignKind(design: ThinkingDesign): ThinkingDesignKind {
  if (design === "head") return "head";
  const entry = THINKING_DESIGNS.find((candidate) => candidate.id === design);
  return entry?.kind ?? CSS_KIND;
}

export function thinkingSpeaksItself(design: ThinkingDesign): boolean {
  const entry = THINKING_DESIGNS.find((candidate) => candidate.id === design);
  return design === "head" || !!entry?.voice;
}

export function thinkingFinishMs(design: ThinkingDesign): number {
  const entry = THINKING_DESIGNS.find((candidate) => candidate.id === design);
  return design === "head" ? HEAD_FINISH_MS : (entry?.finishMs ?? DEFAULT_FINISH_MS);
}
