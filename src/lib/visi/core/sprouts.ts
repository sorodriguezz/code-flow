// What grows out of the head: one pool of strokes that every feeling shares.
// A feeling says where each should root on the head's outline, which way it
// points and how long it is. Each stroke rides there on its own loose spring,
// so going from one feeling to another the same strokes run round the head
// and pool into the new shapes. shader.ts draws them. No React, no DOM.
import { SPROUT_HEAD } from "./data.ts";
import type { Feeling } from "./feelings.ts";
import { INSET, OVAL_WIDE, crownAt, pullAt, type Figure } from "./parts/figure.ts";

/** How many strokes there are. Angry uses every one. Fewer shapes share them out. */
export const BLOBS = 13;

/** The springs. hz is how fast each rings, damping how soon it settles (1 would not overshoot). */
const SPRING = {
  /** Round the head's outline. */
  place: { hz: 1.25, damping: 0.42 },
  /** Which way it points. */
  aim: { hz: 3.4, damping: 0.35 },
  /** How long it is. */
  length: { hz: 3.8, damping: 0.32 },
} as const;
/** How fast the widths ease, a second. */
const WIDTH_RATE = 9;
/** How far a tip trails behind a root that is running round the head, in radians for each radian a second. */
const TRAIL = 0.13;
/** A spike in a row stands at most this many times the feeling's spike height above the head under it. The row's tips aim for one level line, and on a crown that falls away fast the outer spikes would be long. At 3 the tips are level on Pebble, Small, Big, Block and Capsule and dip at the ends on Dome and Tall. */
const ROW_MOST = 3;
/** Below this share of their full size the sprouts are left in. */
const LEAST = 0.01;
/** A blend of feelings holds its sprouts in below the first share of `sprout`, and has them fully out by the second. A trace of Angry in another feeling then grows nothing. */
const OUT_FROM = 0.2;
const OUT_BY = 0.8;

type Blob = {
  /** Where its root is, in radians round the head from the crown. Negative is the figure's right. */
  place: number;
  placeSpeed: number;
  /** Which way it points, in radians away from straight out of the head. */
  aim: number;
  aimSpeed: number;
  length: number;
  lengthSpeed: number;
  /** Half-width at the root and at the tip, in units. */
  root: number;
  tip: number;
};

export type Sprouts = { blobs: Blob[] };

export function newSprouts(): Sprouts {
  return { blobs: Array.from({ length: BLOBS }, () => ({ place: 0, placeSpeed: 0, aim: 0, aimSpeed: 0, length: 0, lengthSpeed: 0, root: 0, tip: 0 })) };
}

type Wanted = { place: number; aim: number; length: number; root: number; tip: number };

const fract = (v: number) => v - Math.floor(v);
const hash = (a: number, b: number) => fract(Math.sin(a * 127.1 + b * 311.7) * 43758.5453);
const smooth = (from: number, to: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** The same angle, written between minus a half turn and a half turn. */
const wrapped = (angle: number) => angle - 2 * Math.PI * Math.round(angle / (2 * Math.PI));

/** The oval the roots sit on, for a head this much wider and taller than it rests. */
function ovalFor(figure: Figure, wide: number, tall: number) {
  const top = figure.pivot + (figure.half - figure.pivot) * tall;
  const bottom = figure.pivot - (figure.half + figure.pivot) * tall;
  const inset = INSET * figure.half;
  return { top, x: OVAL_WIDE * figure.wide * wide, y: 0.5 * (top - bottom) - inset, middle: 0.5 * (top + bottom), inset };
}

type Oval = ReturnType<typeof ovalFor>;

/** How much larger or smaller than the head the sprouts were sized on this head is. */
const sizeOf = (figure: Figure) => Math.sqrt(figure.wide * figure.half) / SPROUT_HEAD;

/** Where a root at `place` round the head is: on the oval, drawn in towards the head's middle where the head is narrower than the oval. */
function rootAt(figure: Figure, oval: Oval, place: number) {
  const pull = pullAt(figure, place);
  return { x: Math.sin(place) * oval.x * pull, y: oval.middle + Math.cos(place) * oval.y * pull };
}

/** The place round the head whose root is `x` off the middle line, on the upper half. */
function placeAbove(figure: Figure, oval: Oval, x: number) {
  const side = Math.sign(x);
  const plain = Math.asin(Math.max(-0.99, Math.min(0.99, x / oval.x)));
  if (pullAt(figure, plain) >= 1) return plain;
  let low = 0;
  let high = Math.PI / 2;
  for (let step = 0; step < 20; step++) {
    const middle = 0.5 * (low + high);
    if (rootAt(figure, oval, middle).x < Math.abs(x)) low = middle;
    else high = middle;
  }
  return side * 0.5 * (low + high);
}

/**
 * Angry's row: thin spikes straight up across the whole top of the head, tips
 * on one level line. Flares run out along the row from the middle, and each
 * spike flickers on its own clock. `out` is how far they have come out, 0 to
 * 1: each spike's height above the head is that share of its full height.
 */
function rowFor(to: Feeling, clock: number, figure: Figure, wide: number, tall: number, out: number): Wanted[] {
  const count = Math.max(1, Math.round(to.sproutCount));
  const oval = ovalFor(figure, wide, tall);
  const size = sizeOf(figure);
  const half = figure.wide * wide;
  // The row is as wide as the feeling asks, or as wide as the roots can reach on a head that narrows upwards.
  const reach = Math.min(to.sproutSpread * half, (0.97 * rootAt(figure, oval, Math.PI / 2).x * count) / Math.max(count - 1, 1));
  const pitch = (2 * reach) / count;
  const beat = clock * to.sproutBeat;
  const row: Wanted[] = [];
  for (let k = 0; k < count; k++) {
    const n = k - 0.5 * (count - 1);
    const x = n * pitch;
    const place = placeAbove(figure, oval, x);
    const rootY = rootAt(figure, oval, place).y;
    // Where the top of the head is under this spike.
    const skin = figure.pivot + (crownAt(figure, Math.abs(x) / wide) - figure.pivot) * tall;
    const flare = 0.5 + 0.5 * Math.sin(beat * 0.6 - Math.abs(n) * 0.9);
    const flick = 0.5 * flare * flare * flare + 0.3 * Math.sin(beat * 1.3 + n * 2.4) + 0.2 * Math.sin(beat * 2.9 + n * 5.1);
    const high = to.sproutTall * size * (1 + flick);
    const tipY = skin + Math.min(Math.max(oval.top + high - skin, 0), ROW_MOST * high) * out;
    const length = Math.max(tipY - rootY, 0);
    // The stroke tapers from the root, which is inside the head, so it is made wider there to be the asked width at the skin.
    const root = Math.min(to.sproutFat * size, 0.48 * pitch) * Math.min(length / Math.max(tipY - skin, 0.004), 4);
    // Straight up, with a sway of the tip.
    row.push({ place, aim: -place + 0.1 * Math.sin(beat * 0.5 + n * 1.7), length, root, tip: 0 });
  }
  return row;
}

/**
 * A fan of shapes round one point on the head. They quiver evenly, or each
 * jerks to a new length and lean at odd moments on its own clock.
 */
function fanFor(to: Feeling, clock: number, figure: Figure, out: number): Wanted[] {
  const count = Math.max(1, Math.min(BLOBS, Math.round(to.sproutCount)));
  const beat = clock * to.sproutBeat;
  const size = sizeOf(figure);
  // Short sprouts are thinner too. At full width a short one would be a bump.
  const slim = Math.pow(out, 0.75);
  const fan: Wanted[] = [];
  for (let k = 0; k < count; k++) {
    const n = k - 0.5 * (count - 1);
    const tick = beat * 0.33 + n * 0.37 + 0.6 * Math.sin(beat * 0.11 + n);
    const jerk = mix(hash(Math.floor(tick), n + 9), hash(Math.floor(tick) + 1, n + 9), smooth(0, 0.18, fract(tick)));
    const quiver = mix(Math.sin(beat + n * 2.1), 2 * jerk - 1, to.sproutJolt);
    const lean = mix(0.12 * Math.sin(beat * 0.5 + n * 1.9), 0.5 * (hash(Math.floor(tick + 0.4), n + 31) - 0.5), to.sproutJolt);
    const place = to.sproutAt + n * to.sproutSpread;
    // They splay a little wider than they are rooted, and bend over when they droop.
    const way = to.sproutAt + n * to.sproutSpread * 1.25 + lean;
    const heading = Math.atan2(Math.sin(way) + 0.9 * to.sproutDroop, Math.cos(way) - 0.7 * to.sproutDroop);
    const length = to.sproutTall * size * out * (0.85 + 0.25 * Math.sin(n * 4.1 + 1)) * (1 + mix(0.1, 0.55, to.sproutJolt) * quiver) + INSET * figure.half;
    fan.push({ place: wrapped(place), aim: wrapped(heading - place), length, root: to.sproutFat * size * slim, tip: to.sproutBud * size * slim });
  }
  return fan;
}

/**
 * What each stroke should be for this feeling. The shapes are put in order
 * round the head from the figure's right to its left and the strokes shared
 * out in that order, so none has to cross another to get to its place. A
 * shape under the chin is reached down both sides.
 */
function wantedFor(to: Feeling, clock: number, figure: Figure, wide: number, tall: number, out: number): Wanted[] {
  const shapes = (to.sproutUp >= 0.5 ? rowFor(to, clock, figure, wide, tall, out) : fanFor(to, clock, figure, out)).sort((a, b) => a.place - b.place);
  const round: Wanted[] = [];
  const under = shapes.filter((shape) => Math.abs(shape.place) > Math.PI - 0.05);
  for (const shape of under) round.push({ ...shape, place: -Math.PI });
  for (const shape of shapes) if (!under.includes(shape)) round.push(shape);
  for (const shape of under) round.push({ ...shape, place: Math.PI });
  return Array.from({ length: BLOBS }, (_, i) => round[Math.min(round.length - 1, Math.floor(((i + 0.5) / BLOBS) * round.length))]);
}

/** One step of a spring towards `to`. Returns the new value and speed. */
function sprung(value: number, speed: number, to: number, hz: number, damping: number, dt: number): [number, number] {
  const w = 2 * Math.PI * hz;
  const next = speed + (w * w * (to - value) - 2 * damping * w * speed) * dt;
  return [value + next * dt, next];
}

/**
 * Moves the strokes on by `dt` seconds towards what the feeling asks.
 * `wide` and `tall` are the head's size as shares of its resting size.
 * `grow` scales how far the sprouts come out, 0 to 1. `still` puts them
 * there at once.
 */
export function sprouting(sprouts: Sprouts, to: Feeling, clock: number, figure: Figure, wide: number, tall: number, grow: number, still: boolean, dt: number) {
  const amount = smooth(OUT_FROM, OUT_BY, to.sprout) * Math.min(1, Math.max(0, grow));
  const out = amount > LEAST;
  const wanted = out ? wantedFor(to, clock, figure, wide, tall, amount) : null;
  // In small equal steps, so a slow frame cannot throw a spring.
  const steps = still ? 1 : Math.max(1, Math.ceil(dt * 120));
  const step = dt / steps;
  sprouts.blobs.forEach((blob, i) => {
    // With none wanted it sinks into the head where it stands.
    const want = wanted ? wanted[i] : { place: blob.place, aim: blob.aim, length: 0, root: blob.root, tip: blob.tip };
    if (still || (blob.length < 0.004 && blob.lengthSpeed <= 0 && out)) {
      // Starting from nothing it comes up in its place. It has nowhere to run from.
      blob.place = want.place;
      blob.aim = want.aim;
      blob.root = want.root;
      blob.tip = want.tip;
      blob.placeSpeed = blob.aimSpeed = 0;
      if (still) {
        blob.length = want.length;
        blob.lengthSpeed = 0;
        return;
      }
    }
    // Each stroke's springs are a little faster or slower than its neighbours', so the row never moves as one.
    const own = 1 + 0.22 * Math.sin(i * 2.4 + 1);
    for (let s = 0; s < steps; s++) {
      [blob.place, blob.placeSpeed] = sprung(blob.place, blob.placeSpeed, want.place, SPRING.place.hz * own, SPRING.place.damping, step);
      [blob.aim, blob.aimSpeed] = sprung(blob.aim, blob.aimSpeed, want.aim, SPRING.aim.hz * own, SPRING.aim.damping, step);
      [blob.length, blob.lengthSpeed] = sprung(blob.length, blob.lengthSpeed, want.length, SPRING.length.hz * own, SPRING.length.damping, step);
      if (blob.length < 0) {
        blob.length = 0;
        blob.lengthSpeed = 0;
      }
    }
    const keep = Math.exp(-dt * WIDTH_RATE);
    blob.root = want.root + (blob.root - want.root) * keep;
    blob.tip = want.tip + (blob.tip - want.tip) * keep;
  });
}

/**
 * Writes where each stroke is on screen, in units from the head's place: its
 * root and tip into `ends` and its two half-widths into `fat`. `turn` is the
 * head's yaw, pitch and roll as the shader gets them. `shrink` draws them back
 * in, 1 to 0. Returns how fast the strokes are running, 0 to 1, or -1 when
 * none is out.
 */
export function sproutsOut(sprouts: Sprouts, figure: Figure, turn: readonly [number, number, number], wide: number, tall: number, shrink: number, ends: number[], fat: number[]) {
  const oval = ovalFor(figure, wide, tall);
  // The head's turn, as turnMatrix() in shader.ts builds it. Only what moves a point in the head's middle plane is needed.
  const cy = Math.cos(turn[0]);
  const sy = -Math.sin(turn[0]);
  const cp = Math.cos(turn[1]);
  const sp = -Math.sin(turn[1]);
  const cr = Math.cos(turn[2]);
  const sr = Math.sin(turn[2]);
  const xx = cr * cy;
  const xy = -cr * sy * sp - sr * cp;
  const yx = sr * cy;
  const yy = -sr * sy * sp + cr * cp;
  const onScreen = (x: number, y: number, at: number) => {
    ends[at] = x * xx + (y - figure.pivot) * yx;
    ends[at + 1] = x * xy + (y - figure.pivot) * yy + figure.pivot;
  };
  let running = 0;
  let longest = 0;
  sprouts.blobs.forEach((blob, i) => {
    const length = blob.length * shrink;
    const { x: rootX, y: rootY } = rootAt(figure, oval, blob.place);
    // The tip trails behind a root that is running.
    const way = blob.place + blob.aim - Math.max(-1.1, Math.min(1.1, TRAIL * blob.placeSpeed));
    onScreen(rootX, rootY, i * 4);
    onScreen(rootX + Math.sin(way) * length, rootY + Math.cos(way) * length, i * 4 + 2);
    const speed = Math.min(1, Math.abs(blob.placeSpeed) / 4);
    // A stroke with no length left is all inside the head. It thins away there, so it cannot show past the outline.
    const there = Math.min(1, length / oval.inset);
    fat[i * 2] = blob.root * there;
    // A running tip swells into a drop, as far as the stroke stands clear of the head.
    fat[i * 2 + 1] = (blob.tip + 0.012 * speed * Math.min(1, Math.max(0, length - oval.inset) / 0.03)) * there;
    running = Math.max(running, speed);
    longest = Math.max(longest, length);
  });
  return longest > 0.002 ? running : -1;
}
