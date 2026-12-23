// How the character attends to a pointer or an explicit target. No React, no DOM.
//
// Nothing here is a state machine. Interest rises with pointer movement and
// falls with stillness, attention drifts to the pointer as fast as interest
// allows, and the eyes, head and body each chase attention on a spring of
// their own. The eyes are quickest, so they arrive first.
import { BLINK_LENGTH, EYE_SPEED, FIT } from "./data.ts";
import type { Mind, Size, Spring, Temperament, Vec } from "./types.ts";

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const STEP = 1 / 120;

/** Pixels in one figure unit. The shader uses the same sum. */
export function unitPx({ width, height }: Size) {
  return Math.min(height * FIT.height, width * FIT.width);
}

/** The head's centre on screen, in CSS pixels from the top left. `lift` is how far above the window's middle it sits, in units. */
export function headCentre(size: Size, lift: number) {
  return { x: size.width / 2, y: size.height / 2 - lift * unitPx(size) };
}

/** A pointer position as shares of the reach from the head, up and right positive. */
export function seenFrom(pointer: Vec | null, size: Size, lift: number): Vec | null {
  if (!pointer) return null;
  const centre = headCentre(size, lift);
  const reach = Math.max(1, size.width, size.height) / 2;
  return {
    x: clamp((pointer.x - centre.x) / reach, -1, 1),
    y: clamp((centre.y - pointer.y) / reach, -1, 1),
  };
}

/** Keep the direction of a distant element, even when both coordinates exceed the reach of the head. */
export function towards(point: Vec, size: Size, lift: number): Vec {
  const centre = headCentre(size, lift);
  const x = point.x - centre.x;
  const y = centre.y - point.y;
  const reach = Math.max(size.width / 2, size.height / 2, Math.abs(x), Math.abs(y), 1);
  return { x: x / reach, y: y / reach };
}

/** Moves `from` towards `to`, closing the same share of the gap in equal times. */
export function approach(from: number, to: number, dt: number, rate: number) {
  return to + (from - to) * Math.exp(-dt * rate);
}

/** One step of a damped spring. Returns the new value and speed. */
function spring(value: number, speed: number, target: number, { hz, damping }: Spring, pace: number, dt: number) {
  const w = 2 * Math.PI * hz * pace;
  const nextSpeed = speed + (w * w * (target - value) - 2 * damping * w * speed) * dt;
  return [value + nextSpeed * dt, nextSpeed] as const;
}

function springVec(value: Vec, speed: Vec, target: Vec, how: Spring, pace: number, dt: number) {
  [value.x, speed.x] = spring(value.x, speed.x, target.x, how, pace, dt);
  [value.y, speed.y] = spring(value.y, speed.y, target.y, how, pace, dt);
}

export function newMind(): Mind {
  return {
    seen: null,
    drift: { x: 0, y: 0 },
    interest: 0,
    focus: { x: 0, y: 0 },
    head: { x: 0, y: 0 },
    headSpeed: { x: 0, y: 0 },
    gaze: { x: 0, y: 0 },
    gazeSpeed: { x: 0, y: 0 },
    body: { x: 0, y: 0 },
    bodySpeed: { x: 0, y: 0 },
    tilt: 0,
    openLeft: 1,
    openRight: 1,
  };
}

function tick(mind: Mind, seen: Vec | null, t: Temperament, lids: readonly [number, number], pace: number, dt: number, target: Vec | null) {
  // How fast the pointer is moving, smoothed over a few frames.
  const moved = seen && mind.seen ? { x: (seen.x - mind.seen.x) / dt, y: (seen.y - mind.seen.y) / dt } : { x: 0, y: 0 };
  mind.drift.x = approach(mind.drift.x, moved.x, dt, 18);
  mind.drift.y = approach(mind.drift.y, moved.y, dt, 18);
  mind.seen = seen ? { ...seen } : null;
  const speed = Math.min(Math.hypot(mind.drift.x, mind.drift.y), 3);

  // Movement raises interest. Stillness lets it sink to its resting level.
  const floor = seen || target ? t.rest : 0;
  mind.interest += (t.notice * speed * (1 - mind.interest) - t.bore * (mind.interest - floor)) * dt;
  mind.interest = clamp(mind.interest, 0, 1);

  // Attention goes to the pointer, a little ahead of it, as far and as fast as interest allows.
  const held = clamp(mind.interest / 0.3, 0, 1);
  const want = target ?? (seen
    ? { x: (seen.x + mind.drift.x * t.lead) * held, y: (seen.y + mind.drift.y * t.lead) * held }
    : { x: 0, y: 0 });
  // A deliberate look starts immediately. A pointer has to attract attention first.
  const rate = t.focusRate * pace * (target ? 2 : 0.2 + mind.interest);
  mind.focus.x = approach(mind.focus.x, clamp(want.x, -1.2, 1.2), dt, rate);
  mind.focus.y = approach(mind.focus.y, clamp(want.y, -1.2, 1.2), dt, rate);

  // The head and body go part of the way. The eyes cover what the head has not.
  springVec(mind.head, mind.headSpeed, { x: mind.focus.x * t.head.gain, y: mind.focus.y * t.head.gain }, t.head, pace, dt);
  springVec(mind.body, mind.bodySpeed, { x: mind.focus.x * t.body.gain, y: mind.focus.y * t.body.gain }, t.body, pace, dt);
  const look = {
    x: clamp((mind.focus.x - mind.head.x) * 2.2, -1, 1),
    y: clamp((mind.focus.y - mind.head.y) * 2.2, -1, 1),
  };
  springVec(mind.gaze, mind.gazeSpeed, look, t.eyes, pace, dt);

  // The head tips towards what it is looking at.
  mind.tilt = approach(mind.tilt, t.tilt * mind.interest * clamp(mind.focus.x * 3, -1, 1), dt, 3 * pace);

  // The lids come down faster than they go up.
  mind.openLeft = approach(mind.openLeft, lids[0], dt, lids[0] < mind.openLeft ? EYE_SPEED.shut : EYE_SPEED.open);
  mind.openRight = approach(mind.openRight, lids[1], dt, lids[1] < mind.openRight ? EYE_SPEED.shut : EYE_SPEED.open);
}

/** Advances the mind by `dt` seconds in small equal steps, so the springs stay steady. */
export function think(
  mind: Mind,
  seen: Vec | null,
  temperament: Temperament,
  lids: readonly [number, number],
  pace: number,
  dt: number,
  target: Vec | null = null,
) {
  if (dt <= 0) return;
  const steps = Math.max(1, Math.ceil(dt / STEP));
  for (let i = 0; i < steps; i++) tick(mind, target ? null : seen, temperament, lids, pace, dt / steps, target);
}

export type Blinker = { next: number; until: number };

export function newBlinker(now: number, gap: readonly [number, number], random = Math.random): Blinker {
  return { next: now + gap[0] + random() * (gap[1] - gap[0]), until: 0 };
}

/** Shuts the eyes now, for a blink that something set off, and books the next one of its own no sooner than the shortest gap. */
export function blinkNow(blinker: Blinker, now: number, gap: readonly [number, number]) {
  blinker.until = now + BLINK_LENGTH;
  blinker.next = Math.max(blinker.next, now + gap[0]);
}

/** True while the eyes are shut for a blink. Schedules the next one. */
export function blinking(blinker: Blinker, now: number, gap: readonly [number, number], random = Math.random) {
  // A change of temperament can leave a blink booked far ahead.
  if (blinker.next - now > gap[1]) blinker.next = newBlinker(now, gap, random).next;
  if (now >= blinker.next) {
    blinker.until = now + BLINK_LENGTH;
    blinker.next = newBlinker(now, gap, random).next;
  }
  return now < blinker.until;
}
