// Shared shapes of data. No React, no DOM.

export type Rgb = readonly [number, number, number];

export type Vec = { x: number; y: number };
export type Size = { width: number; height: number };

/** A value that chases a target like a weight on a spring. */
export type Spring = { hz: number; damping: number };

/** A point in pleasure, arousal and dominance, each -1 to 1. */
export type Pad = { pleasure: number; arousal: number; dominance: number };

/** One personality's way of attending to the pointer. */
export type Temperament = {
  /** How fast interest rises with pointer speed. */
  notice: number;
  /** How fast interest falls each second while the pointer is still. */
  bore: number;
  /** The interest a still pointer keeps. */
  rest: number;
  /** Seconds it looks ahead along the pointer's path. */
  lead: number;
  /** How fast attention moves to the pointer at full interest, per second. */
  focusRate: number;
  eyes: Spring;
  /** `gain` is the share of the way the head or body goes. */
  head: Spring & { gain: number };
  body: Spring & { gain: number };
  /** Radians the head tips sideways at full interest. */
  tilt: number;
  /** Shortest and longest seconds between blinks. */
  blinkGap: readonly [number, number];
  /** How far it leans towards the viewer at full interest, 0 to 1. */
  leanIn: number;
};

/** Everything that moves, with the speed of each sprung part. */
export type Mind = {
  /** Pointer last seen, as shares of the reach from the head. Null when there is none. */
  seen: Vec | null;
  /** Smoothed pointer velocity, in reaches per second. */
  drift: Vec;
  interest: number;
  /** Where attention is, in the same units as `seen`. */
  focus: Vec;
  head: Vec;
  headSpeed: Vec;
  /** Where the eyes sit on the face, -1 to 1 each way. */
  gaze: Vec;
  gazeSpeed: Vec;
  body: Vec;
  bodySpeed: Vec;
  tilt: number;
  openLeft: number;
  openRight: number;
};
