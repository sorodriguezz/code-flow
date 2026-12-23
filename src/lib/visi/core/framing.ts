import { SPROUT_HEAD, SPROUTS_FULL } from "./data.ts";
import type { Feeling } from "./feelings.ts";
import type { Figure } from "./parts/figure.ts";
import type { Size } from "./types.ts";

function smooth(from: number, to: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Head and shoulders filling a short window: the crown near its top, the chest cut by its bottom edge where the bust starts to fade. */
export function shouldersFrame(size: Size, figure: Figure) {
  // Room for a nod, a lean and the push of a new feeling.
  const above = 0.1;
  // A small head is not blown up to the size of a large one.
  const span = Math.max(figure.half + figure.half, 0.28) + above + 0.32;
  const unit = Math.min(size.height / span, size.width / (2 * figure.widest + 0.06));
  return { unit, lift: Math.min(size.height / unit, span) / 2 - above - figure.half };
}

type Portrait = {
  amount: number;
  radius: number;
  feel: Feeling;
  spikiness: number;
};

/** CSS pixels per figure unit and the head's height above the centre in figure units. */
export function faceFrame(size: Size, figure: Figure, { amount, radius, feel, spikiness }: Portrait) {
  // Keep a fixed scale through turns. Only change it as the head rounds into the ball.
  const half = Math.max(figure.wide, figure.half);
  const shape = smooth(0.48, 0.9, amount);
  const reach = half / 0.73;
  const frame = reach + (radius / 0.66 - reach) * shape;
  // Frame the tallest flicker throughout a feeling. A wide row needs more room on a turn.
  const length = feel.sproutTall * Math.sqrt(figure.wide * figure.half) / SPROUT_HEAD;
  const crown = figure.half * feel.headTall + 2 * length + (0.2 + 0.12 * feel.sproutUp) * half;
  const out = smooth(0.2, 0.8, feel.sprout) * Math.min(1, spikiness / SPROUTS_FULL) * (1 - smooth(0, 0.3, amount));
  const extra = Math.max(0, crown - reach) * out;
  return { unit: Math.min(size.width, size.height) / (2 * (frame + 0.6 * extra)), lift: -0.4 * extra };
}
