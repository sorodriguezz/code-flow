// The engine's settings and fixed numbers. No React, no DOM.
import type { Rgb } from "./types.ts";

/** Settings of the look that are the same for every figure. */
export type Params = {
  /** How tall the fine spikes on the head and body stand at Spikes 1, as a share of FUR_HEIGHT. */
  fur: number;
  /** How fast the colours travel, as a share of each feeling's own speed. */
  flow: number;
  /** The ball's size as a share of BALL.radius. */
  ballSize: number;
  /** How far apart the fine spikes are, as a share of BALL.spikeGap. */
  spikeSize: number;
  /** How far behind a wave's front the spikes stay up, in ball radii. */
  waveLength: number;
  /** Whole turns the ball makes as it forms. */
  spins: number;
  /** Chin roundness, 0 to 1. At CHIN_DRAWN the jaw is the head's own, as drawn. Above it the jaw fills out, and it is at its fullest at 1. A feeling adds to it. */
  chin: number;
  /** Eye glow, 0 to 1.5. */
  glow: number;
  /** Edge softness. 0.5 is a fade 0.0025 units wide. */
  soft: number;
};

// The defaults. How tall the spikes stand is SPIKINESS below, and each head's
// depth is in parts/heads.ts.
export const DEFAULTS: Params = {
  fur: 0.4,
  flow: 0.2,
  ballSize: 0.7,
  spikeSize: 1.3,
  waveLength: 0.6,
  spins: 2,
  chin: 0.45,
  glow: 0.7,
  soft: 0.5,
};

/** The chin roundness at which a head is exactly as drawn. */
export const CHIN_DRAWN = 0.45;

/**
 * Where spikiness starts: how tall the spikes stand on the figure and on the
 * ball, as a share of their full height.
 */
export const SPIKINESS = 0.3;
/** At this spikiness and above, what grows out of the head is at its full size. Below it the sprouts shrink with the setting, and at 0 there are none. */
export const SPROUTS_FULL = 0.3;
/** At this spikiness and above, a spike pales what it stands on by its full amount. Below it the paling fades with the setting, down to none at 0. */
export const PALING_FULL = 0.1;

/** One figure unit in pixels is the smaller of these shares of the window. */
export const FIT = { height: 0.92, width: 1.15 } as const;

/** Head colours from crown to chin. Warm wears them as they are and Calm wears them turned round the colour wheel. */
export const HEAD_RAMP: readonly Rgb[] = [
  [0.74, 0.6, 0.8],
  [0.74, 0.4, 0.62],
  [0.94, 0.36, 0.5],
  [0.96, 0.4, 0.4],
  [0.97, 0.55, 0.22],
  [1, 0.9, 0.12],
];

const ORANGE: Rgb = [0.97, 0.5, 0.13];
const YELLOW: Rgb = [1, 0.86, 0.25];

/** A soft patch of colour on the flat body. */
export type Patch = {
  /** Sideways from the middle line, as a share of the body's widest half-width. */
  x: number;
  /** Units below the body's top. */
  depth: number;
  /** Units, on a body 0.34 wide at its widest. Narrower bodies get smaller patches. */
  radius: number;
  color: Rgb;
};

/** The flat body's colour is a blend of these patches. */
export const BODY_PATCHES: readonly Patch[] = [
  { x: 0, depth: 0.03, radius: 0.05, color: ORANGE },
  { x: -0.25, depth: 0.03, radius: 0.035, color: YELLOW },
  { x: 0.25, depth: 0.03, radius: 0.035, color: YELLOW },
  { x: 0, depth: 0.11, radius: 0.085, color: ORANGE },
  { x: -0.62, depth: 0.21, radius: 0.12, color: [0.64, 0.55, 0.84] },
  { x: 0.77, depth: 0.22, radius: 0.11, color: [0.72, 0.64, 0.88] },
  { x: 0.3, depth: 0.25, radius: 0.085, color: [0.8, 0.76, 0.42] },
  { x: -0.53, depth: 0.33, radius: 0.13, color: [0.5, 0.62, 0.86] },
  { x: 0.3, depth: 0.35, radius: 0.12, color: [0.56, 0.82, 0.62] },
  { x: 0, depth: 0.47, radius: 0.16, color: [0.5, 0.82, 0.86] },
];
/** The widest half-width of the body the patch sizes were set on. */
export const PATCH_BODY = 0.34;

/**
 * The ball the figure gathers into. Lengths are in figure units.
 * `centre` is measured from the head's centre: the ball forms where the head is.
 */
export const BALL = {
  centre: { x: 0, y: 0 },
  /** At ball size 1. */
  radius: 0.125,
  /** Angle between neighbouring spikes at spike size 1, in radians. */
  spikeGap: 0.045,
  /** How far the tallest spike stands out at Spikes 1, as a share of the radius. */
  spikeHeight: 0.2,
  /** How much of the change happens in a second at full pace, how sharply it eases in, and how sharply it lands. */
  pace: 0.78,
  ease: 7,
  landing: 6,
  /** How much of the spin happens in a second at full pace, and how sharply it lands. */
  spinPace: 0.6,
  spinLanding: 5,
  /** The jiggle: how fast it rings, how soon it dies away (1 would not ring at all), and how hard a change of shape pushes it. */
  wobbleHz: 2.3,
  wobbleDamping: 0.17,
  wobblePush: 0.55,
  /** How much turning to the pointer flattens the ball, and the knock each new wave gives it. */
  stirPush: 0.07,
  waveKnock: 2.2,
  /** How fast a wave's front crosses the ball at no interest and at full interest, in radii a second. */
  wavePace: [0.8, 1.5],
  /** Where a wave's front has to be before the next sets off, in radii from the middle. */
  waveGap: 0.2,
  /** The eyes on the ball reach at most this share of its radius from its middle. */
  eyeReach: 0.64,
  /** The eyes' centres sit at most this share of the radius above or below the ball's middle. */
  eyeRise: 0.2,
} as const;

/** How long a blink holds the eyes shut, in seconds. */
export const BLINK_LENGTH = 0.11;
/** How fast the eyes shut and how fast they open, per second. A blink closes faster than it opens (Trutoiu 2011). */
export const EYE_SPEED = { shut: 30, open: 12 } as const;

/** How far the eyes slide across the face at full gaze, as shares of the head's widest half-width and of its half height. */
export const GAZE_REACH = { x: 0.108, y: 0.048 } as const;
/** How far the shoulders sway at full body turn, in figure units. */
export const BODY_SWAY = 0.035;
/** How much larger the figure gets when it leans all the way in. */
export const LEAN_ZOOM = 0.06;
/** How far the head pushes out towards what it looks at, in figure units. */
export const HEAD_REACH = { x: 0.03, y: 0.022 } as const;

/** A held feeling's colours keep moving: degrees each swings round the colour wheel, how far the head's bands slide as a share of the ramp, and how far the body's patches wander in units. */
export const DRIFT = { swing: 24, slide: 0.2, wander: 0.1 } as const;
/** The squash and stretch on arriving at a feeling: how fast it rings, how soon it dies away, and how hard the push is. */
export const POP = { hz: 3.1, damping: 0.3, kick: 9 } as const;
/** A move this far in pleasure, arousal and dominance gets the whole push. Shorter moves get a share. */
export const POP_REACH = 0.5;
/** The push is at its full size for a change of feeling this many seconds long or shorter, and smaller in proportion for a longer one. */
export const POP_FULL = 0.35;

/** How fast the head follows the pointer. */
export const PACE = 1.15;
/** How tall a spike on the body or the head stands at fur 1, in units. */
export const FUR_HEIGHT = 0.022;
/** Seconds one figure takes to ease into another. */
export const MORPH_TIME = 0.5;
/** Seconds of working before the figure gathers into the ball. Work that ends sooner never shows the ball. */
export const WORK_WAIT = 0.6;
/** The size of head the sprouts' lengths were set on: the root of its widest half-width times its half height. */
export const SPROUT_HEAD = 0.155;
