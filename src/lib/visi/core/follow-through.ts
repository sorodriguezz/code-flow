// What an accent does to the figure beyond its head, eyes and shoulders: the colours' travel and the push on it,
// and the offsets the trailing spring lays on what is drawn. The render loop runs these,
// and scripts/accents-test.mjs runs them in Node. No React, no DOM.
import { accentPause, accentPush, accentRipple, accenting, rippleDone, type Accents, type Layers } from "./accents.ts";
import { BALL } from "./data.ts";
import type { Feeling } from "./feelings.ts";
import { rippling, rolling, type Melt, type Wave } from "./melt.ts";

/** How far the colours have travelled across, up and round, counted up frame by frame. */
export type Flowed = { x: number; y: number; swirl: number };

/**
 * Counts `moving` seconds of the colours' travel into `flowed`. An activity sets the pace through the feeling
 * and an accent gives it a short push. `flow` is the flow setting.
 */
export function flowing(flowed: Flowed, feel: Feeling, flow: number, accents: Accents, moving: number) {
  const pace = moving * feel.flowPace * flow * (1 + accentPush(accents));
  flowed.x += pace * feel.flowX;
  flowed.y += pace * feel.flowY;
  flowed.swirl += pace * (0.4 + feel.swirl);
}

/** The colours' travel as drawn: the travel counted so far with the follow-through's slide on top. With no accent it is the travel exactly. */
export function drawnFlow(flowed: Flowed, layers: Layers, out: Flowed): Flowed {
  out.x = flowed.x + layers.flowX;
  out.y = flowed.y + layers.flowY;
  out.swirl = flowed.swirl + layers.swirl;
  return out;
}

/**
 * Where a wave's front is drawn: its own place with the follow-through's slide of the raised spikes on top.
 * A spike is up by how far the front is past it along the wave's way. Sliding the spikes by a distance moves
 * the front by that distance along the way. With no accent it is the front exactly.
 */
export function drawnFront(wave: Wave, layers: Layers) {
  return wave.front + layers.slideX * wave.x + layers.slideY * wave.y;
}

/** An accent's wave: how fast its front crosses the figure at neutral, in ball radii a second, the slowest feeling's pace it is worked out against, and how many seconds past its beat it is given up. */
export const RIPPLE = { pace: 4, slowest: 0.2, late: 0.12 } as const;

/** The size of the feeling's waves as the shaders draw them: how far behind its front a wave keeps the spikes up in radii, how ragged the front is, and the angle between spikes. */
export function waveShape(feel: Feeling, waveLength: number, spikeSize: number) {
  return { length: (feel.furLength * waveLength) / 0.6, rag: feel.furRag, gap: BALL.spikeGap * spikeSize * feel.furFine };
}

/**
 * Sends the wave of the accent in flight across the figure on its beat, and hurries a wave out of its way from the
 * start of the head's stroke. Its front runs at 4 radii a second times the root of the accent's speed, whatever the
 * feeling's own pace. Call it after the waves have been moved on. A wave that still has no room 0.12 seconds
 * past its beat is given up.
 */
export function rippleOn(accents: Accents, melt: Melt, feel: Feeling, shape: { length: number; rag: number; gap: number }, dt: number) {
  const due = accentRipple(accents);
  if (!due) return;
  const fast = (RIPPLE.pace * Math.sqrt(due.speed)) / Math.max(feel.furPace, RIPPLE.slowest);
  if (rippling(melt, { ...due, fast }, shape.length, shape.rag, shape.gap, dt) || due.wait < -RIPPLE.late) rippleDone(accents);
}

/** What moves on while a figure that only speaks is stepped: its accents, its waves, its clock and its colours' travel. */
export type Speaking = { accents: Accents; melt: Melt; flowed: Flowed; clock: number };

/**
 * One step of a figure that is speaking and doing nothing else: the accents, the pause they lay on the figure's own
 * motion, the colours' travel, the feeling's waves and the accent's wave, in the order the render loop runs them.
 * The Node test steps the figure with this.
 */
export function speakingStep(run: Speaking, feel: Feeling, settings: { flow: number; waveLength: number; spikeSize: number }, dt: number) {
  accenting(run.accents, dt);
  const share = 1 - accentPause(run.accents);
  run.clock += dt * share;
  flowing(run.flowed, feel, settings.flow, run.accents, dt * share);
  const shape = waveShape(feel, settings.waveLength, settings.spikeSize);
  rolling(run.melt, feel.furPace * share, shape.length, feel.furUp, feel.furOften, dt, shape.rag, shape.gap);
  rippleOn(run.accents, run.melt, feel, shape, dt);
}
