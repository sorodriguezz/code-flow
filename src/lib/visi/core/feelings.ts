// The feelings: for each one a gradient of its own, the shape of the eyes,
// how the head and shoulders change shape, and how it moves. Numbers only.
// The figure never jumps between them. Every number eases to the chosen
// feeling's, so two feelings in a row pass through shapes in between.
// No React, no DOM.
import { BODY_PATCHES, HEAD_RAMP } from "./data.ts";
import type { Rgb } from "./types.ts";

export const FEELING_NAMES = ["calm", "warm", "curious", "unsure", "delighted", "startled", "angry", "deflated", "docile", "disdainful", "neutral"] as const;
export type FeelingName = (typeof FEELING_NAMES)[number];

export type Feeling = {
  /** Head colours from crown to chin, flattened. */
  ramp: number[];
  /** One colour for each patch of the body, flattened. */
  body: number[];
  /** Eye width and height as shares of the head's own eye. */
  eyeWide: number;
  eyeTall: number;
  /** Degrees the outer corner is raised by, from the head's own tilt. Below 0 it is lowered. Each head takes its own share of this. */
  eyeTilt: number;
  /** Eye size as a share of the head's own. */
  eyeSize: number;
  /** How much larger the right eye is than the left. */
  uneven: number;
  /** The upper lid: its height above the eye's middle and how much higher it is at the outer corner, both as shares of the resting eye's half height over 1.22. 2 is out of the way. */
  lidTop: number;
  lidTopLean: number;
  /** The lower lid: its depth below the eye's middle, and how much higher it is at the outer corner. 2 is out of the way. */
  lidBottom: number;
  lidBottomLean: number;
  /** How bright the light round the eyes is, as a share of the glow setting. */
  glow: number;
  /** Where the eyes rest on the face, -1 to 1 each way. */
  gazeX: number;
  gazeY: number;
  /** Head width and height, and shoulder width, as shares of the figure's own. */
  headWide: number;
  headTall: number;
  shoulders: number;
  /** How far the jaw fills out towards the head's fullest jaw, 0 to 1. */
  chin: number;
  /** How far the shoulders drop, in units. Below 0 they hunch up. */
  sag: number;
  /** How far the head lifts, in units. Below 0 it sinks. */
  lift: number;
  /** Radians the head tips forward, and rolls to its left. */
  nod: number;
  roll: number;
  /** How far it leans towards the viewer, as extra size. */
  lean: number;
  /**
   * What grows out of the head: seven sprouts fanned round a point on its outline.
   * sprout: how far out they have come, 0 to 1. sproutAt: where on the head the fan is
   * centred, in radians from the crown (3.14 is the chin). sproutSpread: radians between
   * neighbours. sproutTall and sproutFat: length and width at the root, in units on a
   * head of the size SPROUT_HEAD in data.ts. sproutBud: the roundness of the tip, in the
   * same units. 0 is a point. sproutBeat: how fast they quiver. sproutDroop: how far they
   * bend over, 0 to 1.
   */
  sprout: number;
  sproutAt: number;
  sproutSpread: number;
  sproutTall: number;
  sproutFat: number;
  sproutBud: number;
  sproutBeat: number;
  sproutDroop: number;
  /** How many of the seven there are. */
  sproutCount: number;
  /** 0 fans them out. 1 stands them straight up with their tips level, like a flat top. */
  sproutUp: number;
  /** 0 quivers them evenly. 1 jerks each to a new length and lean at odd moments. */
  sproutJolt: number;
  /**
   * The fine spikes all over the head and body. fur: how tall they stand, as a share of
   * the fur setting. furPace: how fast a wave's front runs, in ball radii a second. furLength:
   * how far behind the front they stay up. furUp: 1 sends every wave up from the base,
   * -1 down from the crown, 0 lets each come from a new side.
   */
  fur: number;
  furPace: number;
  furLength: number;
  furUp: number;
  /** How ragged a wave's front is. 1 is the ball's own. 0 is a clean line. */
  furRag: number;
  /** How far apart the spikes are, as a share of the spike size setting. Below 1 is finer. */
  furFine: number;
  /** How soon the next wave follows. 1 is back to back, 0 leaves a long quiet gap. */
  furOften: number;
  /** How the colours travel: speed across and up the figure, and how hard they swirl. */
  flowX: number;
  flowY: number;
  swirl: number;
  /** What the colours' speed is multiplied by. 1 in every feeling. An activity changes it. */
  flowPace: number;
  /** Degrees the colours are turned round the colour wheel. 0 in every feeling. An activity sets it. */
  hue: number;
  /** The share of an activity's turn of the colours this feeling takes. */
  hueTake: number;
  /** Movement that keeps going: a bounce, a darting of the eyes, a tremble, each 0 to 1. */
  bounce: number;
  dart: number;
  tremble: number;
  /** The push it gets on arriving at this feeling. Above 0 it stretches tall first, below 0 it squashes. */
  pop: number;
};

/** Turns a colour round the wheel by `degrees`, the same sum the shader used for its hue control. */
export function turned(color: Rgb, degrees: number): Rgb {
  const [r, g, b] = color;
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const i = 0.596 * r - 0.274 * g - 0.322 * b;
  const q = 0.211 * r - 0.523 * g + 0.312 * b;
  const a = (degrees * Math.PI) / 180;
  const i2 = Math.cos(a) * i - Math.sin(a) * q;
  const q2 = Math.sin(a) * i + Math.cos(a) * q;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return [clamp(y + 0.956 * i2 + 0.621 * q2), clamp(y - 0.272 * i2 - 0.647 * q2), clamp(y - 1.106 * i2 + 1.703 * q2)];
}

/** Which part of the body each patch in BODY_PATCHES colours: 0 the chest, 1 the shoulders, 2 the base. */
const PATCH_PART = [0, 0, 0, 0, 1, 1, 1, 2, 2, 2];
/** How much paler or deeper each patch is than its part's colour, so the body is not three flat bands. */
const PATCH_SHADE = [0, 0.12, 0.12, -0.04, 0, 0.1, -0.08, 0.06, -0.06, 0];

/** The body's patches from three colours: chest, shoulders, base. */
export function bodyFrom(chest: Rgb, shoulders: Rgb, base: Rgb): number[] {
  const parts = [chest, shoulders, base];
  return PATCH_PART.flatMap((part, i) => parts[part].map((v) => Math.min(1, Math.max(0, v + PATCH_SHADE[i]))));
}

const EYES_OPEN = { eyeWide: 1, eyeTall: 1, eyeTilt: 0, eyeSize: 1, uneven: 0, lidTop: 2, lidTopLean: 0, lidBottom: 2, lidBottomLean: 0, glow: 1, gazeX: 0, gazeY: 0 };
const AT_REST = { headWide: 1, headTall: 1, shoulders: 1, chin: 0, sag: 0, lift: 0, nod: 0, roll: 0, lean: 0, sprout: 0, sproutAt: 0, sproutSpread: 0.3, sproutTall: 0.08, sproutFat: 0.02, sproutBud: 0, sproutBeat: 4, sproutDroop: 0, sproutCount: 7, sproutUp: 0, sproutJolt: 0, fur: 0.5, furPace: 0.6, furLength: 0.6, furUp: 0, furRag: 1, furFine: 1, furOften: 0.8, flowX: 0.5, flowY: 0.5, swirl: 0.2, flowPace: 1, hue: 0, hueTake: 1, bounce: 0, dart: 0, tremble: 0, pop: 0 };

export const FEELINGS: Record<FeelingName, Feeling> = {
  // Blues, deep at the crown and pale at the chin.
  calm: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.2, 0.3, 0.78, 0.22, 0.42, 0.9, 0.26, 0.55, 0.96, 0.36, 0.68, 0.98, 0.5, 0.8, 0.99, 0.68, 0.9, 1],
    body: bodyFrom([0.55, 0.8, 0.98], [0.36, 0.56, 0.94], [0.34, 0.4, 0.86]),
    // Low spikes and unhurried waves from every side. The colours drift up and across.
    fur: 0.5,
    furPace: 0.6,
    furLength: 0.6,
  },
  // Lilac down to yellow. The lower lids rise as cheeks push them when smiling and cut the bottom of each eye off flat, on every head.
  warm: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: HEAD_RAMP.flat(),
    body: BODY_PATCHES.flatMap((patch) => [...patch.color]),
    eyeWide: 1.18,
    eyeTilt: -19,
    eyeSize: 1.12,
    lidBottom: 0.3,
    lidBottomLean: 0.2,
    headWide: 1.05,
    headTall: 0.98,
    chin: 0.25,
    shoulders: 1.02,
    sag: 0.012,
    nod: 0.04,
    roll: 0.06,
    lean: 0.02,
    pop: -0.5,
    // Soft low waves. The colours rise slowly.
    fur: 0.4,
    furPace: 0.4,
    furRag: 0.6,
    furFine: 1.1,
    furOften: 0.5,
    furLength: 0.9,
    flowX: 0.2,
    flowY: 0.7,
    swirl: 0.3,
  },
  // Violet through cyan to lime. The head tips over and one eye opens wider than the other.
  curious: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.72, 0.55, 0.96, 0.55, 0.55, 0.98, 0.4, 0.7, 0.98, 0.34, 0.86, 0.9, 0.46, 0.92, 0.7, 0.76, 0.96, 0.45],
    body: bodyFrom([0.6, 0.94, 0.58], [0.4, 0.78, 0.94], [0.62, 0.56, 0.96]),
    eyeWide: 1.05,
    eyeTall: 1.14,
    eyeTilt: -13,
    eyeSize: 1.1,
    uneven: 0.32,
    headTall: 1.04,
    shoulders: 0.97,
    sag: -0.008,
    lift: 0.01,
    nod: 0.03,
    roll: 0.24,
    lean: 0.04,
    pop: 0.5,
    // Quick narrow waves, each from a new side. The colours run sideways.
    fur: 0.9,
    furPace: 1.1,
    furFine: 0.9,
    furOften: 0.7,
    furLength: 0.35,
    flowX: 1.6,
    flowY: 0.3,
    swirl: 0.3,
  },
  // Greyed mauve and sage. The brows pinch, the eyes dart between two places and the shoulders give a little.
  unsure: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.74, 0.73, 0.8, 0.69, 0.66, 0.82, 0.66, 0.7, 0.78, 0.68, 0.77, 0.71, 0.74, 0.81, 0.64, 0.82, 0.83, 0.6],
    body: bodyFrom([0.76, 0.8, 0.64], [0.68, 0.7, 0.8], [0.64, 0.66, 0.84]),
    eyeTall: 0.96,
    eyeTilt: -21,
    uneven: 0.12,
    lidTop: 0.7,
    lidTopLean: -0.3,
    headWide: 0.98,
    headTall: 0.98,
    chin: 0.1,
    shoulders: 0.94,
    sag: 0.02,
    lift: -0.01,
    nod: 0.03,
    roll: -0.09,
    lean: -0.02,
    dart: 1,
    pop: -0.3,
    // Short choppy ripples that change side each time. The colours swirl one way and back.
    fur: 0.8,
    furPace: 0.9,
    furRag: 3,
    furFine: 0.9,
    furOften: 0.9,
    furLength: 0.22,
    flowX: -0.6,
    flowY: 0.2,
    swirl: 0.9,
  },
  // Hot pink to bright yellow. The lower lids cut the eyes off flat near their middle, the cheeks widen and it bounces.
  delighted: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [1, 0.56, 0.76, 1, 0.45, 0.6, 1, 0.5, 0.4, 1, 0.66, 0.25, 1, 0.83, 0.2, 1, 0.95, 0.36],
    body: bodyFrom([1, 0.86, 0.26], [1, 0.58, 0.36], [1, 0.48, 0.66]),
    eyeWide: 1.25,
    eyeTall: 1.1,
    eyeTilt: -25,
    eyeSize: 1.28,
    lidBottom: 0.05,
    lidBottomLean: 0.3,
    headWide: 1.1,
    headTall: 1.02,
    chin: 0.4,
    shoulders: 1.04,
    sag: -0.03,
    lift: 0.02,
    nod: -0.04,
    lean: 0.05,
    bounce: 1,
    pop: 1,
    // Tall quick waves running up. The colours swirl fast.
    fur: 1.2,
    furPace: 1.4,
    furRag: 1.2,
    furFine: 1.1,
    furOften: 1,
    furLength: 0.7,
    furUp: 1,
    flowX: 0.8,
    flowY: 1.4,
    swirl: 1.2,
  },
  // Blanched: near white through ice blue to pale yellow. Everything pulls up and narrow, and the eyes go huge and round.
  startled: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.96, 0.98, 1, 0.8, 0.93, 1, 0.7, 0.9, 0.98, 0.8, 0.95, 0.86, 0.95, 0.97, 0.7, 1, 0.95, 0.56],
    body: bodyFrom([0.96, 0.96, 0.7], [0.76, 0.92, 0.96], [0.86, 0.9, 1]),
    eyeWide: 1.08,
    eyeTall: 1.24,
    eyeTilt: -25,
    eyeSize: 1.5,
    headWide: 0.93,
    headTall: 1.15,
    shoulders: 0.9,
    sag: -0.05,
    lift: 0.03,
    nod: -0.06,
    lean: -0.03,
    // Short fine spikes standing straight up, like hair on end.
    sprout: 1,
    sproutSpread: 0.2,
    sproutTall: 0.07,
    sproutFat: 0.024,
    sproutBeat: 26,
    pop: 1.6,
    // Every wave shoots up from the base, and the crown's spikes jerk about.
    sproutJolt: 1,
    fur: 1.7,
    furPace: 2.6,
    furRag: 2.6,
    furFine: 0.8,
    furOften: 1,
    furLength: 0.3,
    furUp: 1,
    flowX: 0,
    flowY: 3,
    swirl: 0.2,
  },
  // Red, with the heat at the top. The head squashes wide and drops between hunched shoulders, the lids
  // slant down to the middle, big spikes stand on the crown and it trembles.
  angry: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [1, 0.8, 0.26, 1, 0.5, 0.15, 0.98, 0.28, 0.12, 0.9, 0.14, 0.14, 0.79, 0.08, 0.2, 0.62, 0.05, 0.22],
    body: bodyFrom([0.8, 0.1, 0.16], [0.93, 0.24, 0.12], [0.6, 0.06, 0.24]),
    eyeWide: 1.15,
    eyeTall: 1.05,
    eyeTilt: -25,
    eyeSize: 1.3,
    lidTop: 0.42,
    lidTopLean: 0.42,
    lidBottom: 2,
    headWide: 1.14,
    headTall: 0.94,
    chin: 0.55,
    shoulders: 1.06,
    sag: -0.045,
    lift: -0.02,
    nod: 0.1,
    lean: 0.05,
    tremble: 0.5,
    pop: -1,
    // Sudden waves come up from the base and end in a row of big pointed spikes
    // that stand straight up from the crown. Cross more than fierce. The colours rush upwards like heat.
    sprout: 1,
    sproutSpread: 0.8,
    sproutTall: 0.03,
    sproutFat: 0.009,
    sproutCount: 13,
    sproutBud: 0,
    sproutBeat: 9,
    sproutUp: 1,
    fur: 1.8,
    furPace: 2.2,
    furRag: 1.6,
    furFine: 1.5,
    furOften: 1,
    furLength: 0.5,
    furUp: 1,
    flowX: 0,
    flowY: 2.4,
    swirl: 0.15,
    // Red a third of the way round the wheel is orange or pink. Angry takes a small share of an activity's turn and stays red.
    hueTake: 0.38,
  },
  // Slate and dull blue. The head sinks and tips, the shoulders slide down and narrow, the lids hang at the outer corners.
  deflated: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.5, 0.56, 0.7, 0.46, 0.52, 0.68, 0.42, 0.5, 0.66, 0.42, 0.52, 0.62, 0.46, 0.56, 0.6, 0.52, 0.6, 0.6],
    body: bodyFrom([0.5, 0.58, 0.6], [0.44, 0.5, 0.64], [0.4, 0.44, 0.6]),
    eyeWide: 1.1,
    eyeTall: 0.8,
    eyeTilt: 5,
    eyeSize: 0.95,
    lidTop: 0.3,
    lidTopLean: -0.4,
    gazeY: -0.9,
    headWide: 0.97,
    headTall: 0.94,
    chin: 0.5,
    shoulders: 0.88,
    sag: 0.06,
    lift: -0.045,
    nod: 0.2,
    roll: 0.1,
    lean: -0.04,
    // Drops hanging off the jaw.
    sproutCount: 3,
    sprout: 1,
    sproutAt: 3.1416,
    sproutSpread: 0.34,
    sproutTall: 0.008,
    sproutFat: 0.012,
    sproutBud: 0.016,
    sproutBeat: 1.3,
    pop: -0.8,
    // Hardly any spikes, in slow waves that run downwards. The colours sink.
    fur: 0.25,
    furPace: 0.3,
    furRag: 0.5,
    furFine: 1.3,
    furOften: 0.1,
    furLength: 0.8,
    furUp: -1,
    flowX: 0,
    flowY: -0.5,
    swirl: 0,
  },
  // Soft greens, sea green at the crown and pale spring green at the chin. Small round eyes look up from a bowed head, and the shoulders give a little.
  docile: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.3, 0.68, 0.52, 0.36, 0.74, 0.54, 0.45, 0.8, 0.56, 0.56, 0.86, 0.6, 0.68, 0.9, 0.66, 0.8, 0.95, 0.74],
    body: bodyFrom([0.72, 0.92, 0.68], [0.44, 0.78, 0.58], [0.34, 0.66, 0.56]),
    eyeTall: 0.84,
    eyeSize: 0.85,
    gazeY: 0.45,
    headWide: 0.99,
    headTall: 0.98,
    chin: 0.2,
    shoulders: 0.95,
    sag: 0.018,
    lift: -0.012,
    nod: 0.12,
    lean: -0.03,
    pop: -0.3,
    // Low, long waves at a slow pace from any side. The colours hardly move.
    fur: 0.35,
    furPace: 0.35,
    furRag: 0.4,
    furFine: 1.1,
    furOften: 0.4,
    furLength: 1.1,
    flowX: 0.15,
    flowY: 0.3,
    swirl: 0.1,
  },
  // Purple, deep at the crown and lilac at the chin. The head tips back and a level upper lid shuts the top half of each eye.
  disdainful: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.36, 0.22, 0.58, 0.44, 0.23, 0.6, 0.53, 0.25, 0.62, 0.62, 0.3, 0.64, 0.7, 0.4, 0.7, 0.78, 0.54, 0.8],
    body: bodyFrom([0.72, 0.46, 0.74], [0.5, 0.26, 0.62], [0.36, 0.22, 0.52]),
    eyeWide: 1.2,
    // The outer corners are lowered a little, so the level lid reads as a look down the nose on the heads whose eyes take a share of a feeling's tilt.
    eyeTilt: -15,
    eyeSize: 1.05,
    lidTop: 0.15,
    gazeY: -0.3,
    headTall: 1.02,
    chin: 0.1,
    shoulders: 1.03,
    lift: 0.012,
    nod: -0.1,
    lean: -0.02,
    pop: 0.3,
    // Slow waves with a clean front roll down from the crown, far apart. The colours slide down.
    fur: 0.6,
    furPace: 0.35,
    furRag: 0.3,
    furFine: 1.2,
    furOften: 0.2,
    furLength: 0.5,
    furUp: -1,
    flowX: 0,
    flowY: -0.25,
    swirl: 0.05,
  },
  // Wheat, deeper at the crown and pale at the chin. Round open eyes, the head as it is drawn, even waves.
  neutral: {
    ...EYES_OPEN,
    ...AT_REST,
    ramp: [0.72, 0.64, 0.46, 0.76, 0.68, 0.5, 0.8, 0.73, 0.54, 0.84, 0.78, 0.59, 0.88, 0.83, 0.65, 0.92, 0.88, 0.72],
    body: bodyFrom([0.9, 0.85, 0.66], [0.82, 0.75, 0.56], [0.74, 0.66, 0.5]),
    // A little wider than the head's own eye.
    eyeWide: 1.19,
    eyeSize: 1.05,
    // Low waves at an even pace from any side.
    fur: 0.5,
    furPace: 0.7,
    furRag: 0.8,
    furOften: 0.6,
    furLength: 0.6,
    flowX: 0.4,
    flowY: 0.4,
    swirl: 0.15,
    // Wheat holds little colour, and a turn shows less on it. Neutral takes more of an activity's turn.
    hueTake: 1.4,
  },
};


/** A copy that can be eased towards other feelings. */
export function copyFeeling(from: Feeling): Feeling {
  return { ...from, ramp: [...from.ramp], body: [...from.body] };
}

/** Writes every number and colour of `from` into `out`. */
export function copyInto(from: Feeling, out: Feeling): Feeling {
  for (const key of Object.keys(from) as (keyof Feeling)[]) {
    const value = from[key];
    if (typeof value === "number") (out[key] as number) = value;
    else {
      const list = out[key] as number[];
      for (let i = 0; i < value.length; i++) list[i] = value[i];
    }
  }
  return out;
}

/**
 * The shapes of the head, shoulders and eyes. In an eased change the head's and
 * shoulders' run a little past the new shape and settle back, as something
 * poured does. The rest ease without running past.
 */
const LOOSE: (keyof Feeling)[] = ["headWide", "headTall", "shoulders", "chin", "sag", "lift", "nod", "roll", "lean", "eyeWide", "eyeTall", "eyeTilt", "eyeSize", "uneven", "lidTop", "lidTopLean", "lidBottom", "lidBottomLean"];
/** Each feeling and each activity layer has its own spring velocities. */
type Fields = Partial<Omit<Feeling, "ramp" | "body">>;
const SPEEDS = new WeakMap<Fields, Fields>();

/** The feeling's numbers that are colours. */
const COLOURS = ["ramp", "body"] as const;

/** The eyes' numbers. In an eased change they set off first. */
const EYES: ReadonlySet<keyof Feeling> = new Set(["eyeWide", "eyeTall", "eyeTilt", "eyeSize", "uneven", "lidTop", "lidTopLean", "lidBottom", "lidBottomLean", "gazeX", "gazeY"]);
/** How fast each colour is moving in an eased change. */
const COLOUR_SPEEDS = new WeakMap<Feeling, Record<(typeof COLOURS)[number], number[]>>();
/**
 * An eased change of feeling. Every number starts from rest, speeds up and slows into its place: slow in and slow out
 * (Thomas and Johnston). The parts overlap. The eyes go first and are there in two thirds of the time, the shapes of the
 * head and shoulders follow and run a little past, and the colours come last and take a quarter longer.
 */
export const EASED = {
  /** A spring that does not run past is within a twentieth of its place this many of its own time units after it sets off. */
  settle: 4.74,
  /** How many times as fast the eyes, the shapes and the colours go as the rest. */
  eyes: 1.5,
  shapes: 1.15,
  colours: 0.8,
  /** Under 1. The shapes run past by about a twentieth and come back. */
  shapeDamping: 0.7,
  /** The seconds a change takes when the call does not say, and the shortest and longest a call may ask for. */
  over: 0.7,
  least: 0.2,
  most: 2,
} as const;

/** Moves a number on a spring for `dt` seconds in `steps` equal steps. Returns its place and speed. */
function sprung(value: number, speed: number, target: number, w: number, damping: number, dt: number, steps: number) {
  const step = dt / steps;
  for (let i = 0; i < steps; i++) {
    // The damping is taken at the end of the step. Taken at the start, a fast spring shakes.
    speed = (speed + w * w * (target - value) * step) / (1 + 2 * damping * w * step);
    value += speed * step;
  }
  return [value, speed] as const;
}

/** Move a set of fields from its current position and velocity. */
export function easeNumbers(now: Fields, to: Fields, dt: number, over: number) {
  if (dt <= 0) return;
  const base = EASED.settle / Math.max(0.05, over);
  let speeds = SPEEDS.get(now);
  if (!speeds) SPEEDS.set(now, (speeds = {}));
  const steps = Math.max(1, Math.ceil(dt * 240));
  for (const key of Object.keys(to) as (keyof Fields)[]) {
    const target = to[key];
    const current = now[key];
    if (typeof target !== "number" || current === undefined || (current === target && !speeds[key])) continue;
    const shape = LOOSE.includes(key) && !EYES.has(key);
    const w = base * (EYES.has(key) ? EASED.eyes : shape ? EASED.shapes : 1);
    const [value, speed] = sprung(current, speeds[key] ?? 0, target, w, shape ? EASED.shapeDamping : 1, dt, steps);
    now[key] = value;
    speeds[key] = speed;
  }
}

/** Moves every number and colour towards the new feeling, starting at the current velocity. */
export function feelEased(now: Feeling, to: Feeling, dt: number, over: number) {
  if (dt <= 0) return;
  easeNumbers(now, to, dt, over);
  const base = EASED.settle / Math.max(0.05, over);
  const steps = Math.max(1, Math.ceil(dt * 240));
  let colours = COLOUR_SPEEDS.get(now);
  if (!colours) COLOUR_SPEEDS.set(now, (colours = { ramp: [], body: [] }));
  for (const key of COLOURS) {
    const list = now[key];
    const target = to[key];
    for (let i = 0; i < target.length; i++) {
      const [value, speed] = sprung(list[i], colours[key][i] ?? 0, target[i], base * EASED.colours, 1, dt, steps);
      list[i] = value;
      colours[key][i] = speed;
    }
  }
}

/** A still goes straight to the target and leaves no motion for the next frame. */
export function settleFeeling(now: Feeling, to: Feeling) {
  copyInto(to, now);
  SPEEDS.delete(now);
  COLOUR_SPEEDS.delete(now);
}

export function settleNumbers(now: Fields, to: Fields) {
  Object.assign(now, to);
  SPEEDS.delete(now);
}

/**
 * The colours as they are at this moment. A held feeling's gradient is never
 * still: each colour swings a little way round the colour wheel at its own beat.
 * `turn` is degrees every colour is turned by as well.
 */
export function drifting(colours: number[], clock: number, swing: number, out: number[], turn = 0) {
  for (let i = 0; i < colours.length; i += 3) {
    const n = i / 3;
    const angle = turn + swing * (Math.sin(clock * 0.47 + n * 1.3) + 0.6 * Math.sin(clock * 0.83 + n * 2.9));
    const [r, g, b] = turned([colours[i], colours[i + 1], colours[i + 2]], angle);
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
  return out;
}
