// The heads. A head is data: 512 half-widths from chin to crown, its half
// height, its depth, the point it turns about, and its eyes. No React, no DOM.
import type { Feeling, FeelingName } from "../feelings.ts";

/** How many half-widths describe a head or a body. */
export const SAMPLES = 512;

/** A head's eyes. They belong to the head and are designed with it. */
export type Eyes = {
  /** Centre of the right eye from the head's middle, in units. The left eye mirrors it. */
  x: number;
  y: number;
  /** Half-width and half-height of the open eye at rest, in units. */
  halfWide: number;
  halfTall: number;
  /** Degrees the outer corner is lowered by at rest. */
  tilt: number;
  /** 0 is an oval. 1 is a pill with round ends. */
  pill: number;
  /** The share of a feeling's tilt these eyes take. Tall pills and round eyes take none. */
  swing: number;
};

export type Head = {
  name: string;
  /** Half the head's height, in units. The head's middle is the origin. */
  half: number;
  /** Half-widths at 512 even heights from the chin to the crown, in units. */
  widths: readonly number[];
  /** The same head with its fullest jaw. Feelings that round the chin blend towards it. */
  full: readonly number[];
  /** The widest half-width. */
  wide: number;
  /** Depth of each level slice as a share of its width. */
  depth: number;
  /** How far the slices' middles drift back from jaw to crown, as a share of the widest half-width. */
  drift: number;
  /** Height of the point the head turns about, in units from its middle. The neck ends here in a round cap. */
  pivot: number;
  eyes: Eyes;
  /** This head's own numbers for a feeling. They replace the shared ones. */
  feelings?: Partial<Record<FeelingName, Partial<Feeling>>>;
};

/**
 * A head drawn as a stretched circle. `mid` is the height of the widest point,
 * -1 chin to 1 crown. `low` and `high` set the curve below and above it: 2 is
 * round, more is squarer, nearer 1 is pointed.
 */
type Shape = { half: number; wide: number; mid: number; low: number; high: number };

function widthsFor(shape: Shape): number[] {
  const out: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const y = -1 + (2 * i) / (SAMPLES - 1);
    const below = y < shape.mid;
    const u = Math.min(1, below ? (shape.mid - y) / (shape.mid + 1) : (y - shape.mid) / (1 - shape.mid));
    const n = below ? shape.low : shape.high;
    out.push(shape.wide * Math.pow(Math.max(0, 1 - Math.pow(u, n)), 1 / n));
  }
  return out;
}

/** How much squarer the jaw's curve is at its fullest. */
const FULL_JAW = 1.1;

type Spec = Shape & {
  name: string;
  depth: number;
  /** The turning point as a share of the half height, from the middle. */
  pivot: number;
  /** The eyes: centre as shares of the half-width and half height, then width, height and tilt. */
  eyes: { fx: number; fy: number; w: number; h: number; tilt: number; pill: number; swing: number };
};

function head(spec: Spec): Head {
  return {
    name: spec.name,
    half: spec.half,
    widths: widthsFor(spec),
    full: widthsFor({ ...spec, low: spec.low + FULL_JAW }),
    wide: spec.wide,
    depth: spec.depth,
    drift: 0,
    pivot: spec.pivot * spec.half,
    eyes: {
      x: spec.eyes.fx * spec.wide,
      y: spec.eyes.fy * spec.half,
      halfWide: spec.eyes.w / 2,
      halfTall: spec.eyes.h / 2,
      tilt: spec.eyes.tilt,
      pill: spec.eyes.pill,
      swing: spec.eyes.swing,
    },
  };
}

// The eye sets. `w` and `h` are the whole eye's width and height.
const TALL_PILLS = { fy: 0.05, w: 0.03, h: 0.052, tilt: 0, pill: 1, swing: 0 };
const SMALL_WIDE_SET = { fx: 0.58, fy: -0.15, w: 0.022, h: 0.022, tilt: 0, pill: 1, swing: 0 };
const LEVEL_BARS = { fx: 0.49, fy: 0.15, w: 0.052, h: 0.036, tilt: 0, pill: 1, swing: 0.5 };
const ROUND_AND_BIG = { fx: 0.42, fy: -0.05, w: 0.058, h: 0.062, tilt: 0, pill: 1, swing: 0 };
const LONG_PILLS = { fx: 0.5, fy: 0.15, w: 0.052, h: 0.1, tilt: 0, pill: 1, swing: 0 };
const ROUND = { fx: 0.45, fy: -0.15, w: 0.08, h: 0.08, tilt: 0, pill: 1, swing: 0 };
const SMALL_NEAR_ROUND = { fx: 0.6, fy: 0, w: 0.052, h: 0.06, tilt: 0, pill: 1, swing: 0 };

/** Depth of every head as a share of its width. */
const DEPTH = 1.1;

export const HEADS = {
  small: head({ name: "Small", half: 0.105, wide: 0.115, mid: -0.1, low: 2.1, high: 2.0, depth: DEPTH, pivot: -0.24, eyes: SMALL_WIDE_SET }),
  // Its turning point is 0.110 units above its chin, on a line fitted to the other heads' turning points: 0.042 plus 0.36 of the half height.
  capsule: head({ name: "Capsule", half: 0.19, wide: 0.105, mid: 0, low: 3.2, high: 3.2, depth: DEPTH, pivot: -0.42, eyes: LONG_PILLS }),
  big: head({ name: "Big", half: 0.17, wide: 0.16, mid: -0.15, low: 2.3, high: 2.1, depth: DEPTH, pivot: -0.41, eyes: ROUND_AND_BIG }),
  block: head({ name: "Block", half: 0.12, wide: 0.125, mid: 0.6, low: 2.6, high: 2.95, depth: DEPTH, pivot: -0.3, eyes: LEVEL_BARS }),
  pebble: head({ name: "Pebble", half: 0.115, wide: 0.16, mid: -0.1, low: 1.9, high: 1.8, depth: DEPTH, pivot: -0.26, eyes: { ...TALL_PILLS, fx: 0.41 } }),
  drop: head({ name: "Drop", half: 0.17, wide: 0.12, mid: -0.35, low: 2.2, high: 1.55, depth: DEPTH, pivot: -0.42, eyes: { ...TALL_PILLS, fx: 0.4 } }),
  dome: head({ name: "Dome", half: 0.13, wide: 0.135, mid: -0.7, low: 5, high: 2.0, depth: DEPTH, pivot: -0.35, eyes: ROUND }),
  // Its turning point leaves 0.0598 of room for a neck, as Small has.
  loaf: head({ name: "Loaf", half: 0.095, wide: 0.19, mid: 0, low: 3.2, high: 3.2, depth: DEPTH, pivot: -0.16, eyes: SMALL_NEAR_ROUND }),
} as const satisfies Record<string, Head>;

export type HeadName = keyof typeof HEADS;
export const HEAD_NAMES = Object.keys(HEADS) as HeadName[];
