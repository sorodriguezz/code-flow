// The activities: what the figure is doing, apart from how it feels. The app
// sets the activity. Listening, thinking and speaking are each a layer on the
// feeling: a turn of its colours round the colour wheel, a change to how fast
// they flow, a change to the eyes and the head, and a change to the feeling's
// own waves. Working gathers the figure into the ball. No React, no DOM.
import { copyInto, type Feeling } from "./feelings.ts";

export const ACTIVITY_NAMES = ["idle", "listening", "thinking", "speaking", "working"] as const;
export type Activity = (typeof ACTIVITY_NAMES)[number];

/** The feeling's numbers a layer adds to: the eyes' tilt and where they look, the head's tip, roll, lean and lift with the shoulders' drop, and the colours' swirl. */
const ADDED = ["eyeTilt", "gazeX", "gazeY", "nod", "roll", "lean", "lift", "sag", "swirl"] as const;
/** The feeling's numbers a layer multiplies: the eyes' width, height, size and glow, and the shoulders' width. */
const SCALED = ["eyeWide", "eyeTall", "eyeSize", "glow", "shoulders"] as const;
/** The feeling's wave numbers a layer multiplies: the fine spikes' height, pace, raggedness and fineness, and a wave's length. */
const WAVES = ["fur", "furPace", "furRag", "furFine", "furLength"] as const;

/**
 * What an activity lays on the feeling. A layer holds no lid numbers. A lid at
 * 2 is out of the way, and a number added to it would shut the eyes.
 */
export type Layer = {
  /** Degrees the feeling's own colours are turned round the colour wheel. A feeling takes its own share of this (`hueTake`). */
  hue: number;
  /** What the speed of the colours' flow and swirl is multiplied by. */
  flow: number;
  /** Added to the feeling's numbers. */
  add: Partial<Record<(typeof ADDED)[number], number>>;
  /** The feeling's numbers are multiplied by these. */
  times: Partial<Record<(typeof SCALED)[number], number>>;
  /** The feeling's own waves are multiplied by these. One left out is 1. */
  waves: Partial<Record<(typeof WAVES)[number], number>>;
};

/** The layers. Idle and working have none. */
export const LAYERS: Record<Activity, Layer | null> = {
  idle: null,
  // The colours turn one way and slow down. It leans in with tall, wide-open eyes. The feeling's waves stand about a third taller and run at three tenths of their pace.
  listening: {
    hue: 40,
    flow: 0.4,
    add: { eyeTilt: -15, nod: 0.07, lean: 0.07, lift: 0.01, sag: -0.008 },
    times: { eyeWide: 1.08, eyeTall: 1.14, eyeSize: 1.2, shoulders: 0.98 },
    waves: { fur: 1.35, furPace: 0.3 },
  },
  // The colours turn the other way, quicken and swirl. The eyes go up and to one side and the head follows a little. The feeling's waves are a little lower, faster and shorter.
  thinking: {
    hue: -40,
    flow: 1.5,
    add: { eyeTilt: -11, gazeX: 0.9, gazeY: 1.3, nod: -0.1, roll: 0.1, swirl: 0.5 },
    times: { eyeSize: 0.96, shoulders: 0.98 },
    waves: { fur: 0.8, furPace: 1.6, furLength: 0.6 },
  },
  // The colours turn half as far as thinking's and flow fastest. The eyes open a little and brighten and the head comes forward. The feeling's waves are hardly changed.
  speaking: {
    hue: -20,
    flow: 2.5,
    add: { nod: 0.02, lean: 0.03, lift: 0.006 },
    times: { eyeTall: 1.05, eyeSize: 1.1, glow: 1.4 },
    waves: { fur: 1.05, furPace: 1.1 },
  },
  working: null,
};

type Values = Pick<Feeling, "hue" | "flowPace" | (typeof ADDED)[number] | (typeof SCALED)[number] | (typeof WAVES)[number]>;

/** Include the defaults so every offset and multiplier can ease back to rest. */
function valuesFor(activity: Activity) {
  const layer = LAYERS[activity];
  const values = { hue: layer?.hue ?? 0, flowPace: layer?.flow ?? 1 } as Values;
  for (const key of ADDED) values[key] = layer?.add[key] ?? 0;
  for (const key of SCALED) values[key] = layer?.times[key] ?? 1;
  for (const key of WAVES) values[key] = layer?.waves[key] ?? 1;
  return values;
}

export const ACTIVITY_VALUES = Object.fromEntries(ACTIVITY_NAMES.map((name) => [name, valuesFor(name)])) as Record<Activity, Values>;

/** Apply the activity at its current strength to the feeling as it is now. */
export function layered(feeling: Feeling, activity: Activity | Values, out: Feeling): Feeling {
  copyInto(feeling, out);
  const values = typeof activity === "string" ? ACTIVITY_VALUES[activity] : activity;
  out.hue += values.hue * out.hueTake;
  out.flowPace *= values.flowPace;
  for (const key of ADDED) out[key] += values[key];
  for (const key of SCALED) out[key] *= values[key];
  for (const key of WAVES) out[key] *= values[key];
  return out;
}
