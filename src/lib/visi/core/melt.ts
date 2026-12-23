// The melt into a ball and back: how far it has gone, how the ball spins down
// and jiggles, and where the waves on it are. No React, no DOM.
import { BALL } from "./data.ts";

const STEP = 1 / 120;
/** A wave sets off this far before the ball, along its own way, in radii. */
const START = -1.25;
/** An accent's wave sets off this far before the ball, at the figure's edge. */
const RIPPLE_START = -1.05;
/** How far past the last spike a wave's front has to be before it counts as off the figure, in radii. */
const CLEAR = 0.02;
/** The fastest a wave is hurried off the figure to make room for an accent's, in radii a second, and how long past its beat an accent's wave may still set off. */
const HURRY = 8;
const RIPPLE_LATE = 0.1;

/**
 * A wave crossing the ball: the way it runs, and where its front is along that way, in radii.
 * `fast` is set on a wave an accent has sent or hurried: it runs that many times the feeling's pace.
 */
export type Wave = { x: number; y: number; z: number; front: number; fast?: number };

export type Melt = {
  /** 0 the figure, 1 the ball. */
  amount: number;
  speed: number;
  /** How far through its spin the forming ball is, 0 to 1. */
  spin: number;
  spinSpeed: number;
  /** True once the spin has run out. A whole number of turns looks the same as none, so it is put back to 0. */
  spun: boolean;
  /** The spin as the shader wants it: a share of the full turns, held off until the ball is nearly round. */
  turned: number;
  /** The jiggle. Above 0 the ball stands taller, below 0 it sits wider. */
  wobble: number;
  wobbleSpeed: number;
  /** The newest wave, then the one before it, which is still leaving the ball. */
  waves: [Wave, Wave];
  heading: number;
  /** Where the newest of the figure's own waves has got to. An accent's wave can take that wave's place in `waves`. */
  lead: number;
};

/** The way a wave runs. `up` at 1 sends it up from the base, at -1 down from the crown, at 0 from wherever `heading` says. */
const wayFor = (heading: number, up = 0): Omit<Wave, "front"> => {
  const lean = 0.35 * Math.sin(heading * 1.7);
  const flat = Math.sqrt(1 - lean * lean);
  const free = { x: Math.cos(heading) * flat, y: Math.sin(heading) * flat, z: lean };
  const bias = Math.abs(up);
  const x = free.x * (1 - bias) + 0.18 * Math.sin(heading) * bias;
  const y = free.y * (1 - bias) + Math.sign(up) * bias;
  const z = free.z * (1 - bias) + 0.1 * bias;
  const size = Math.hypot(x, y, z) || 1;
  return { x: x / size, y: y / size, z: z / size };
};

export function newMelt(): Melt {
  return {
    amount: 0,
    speed: 0,
    spin: 0,
    spinSpeed: 0,
    spun: false,
    turned: 0,
    wobble: 0,
    wobbleSpeed: 0,
    waves: [
      { ...wayFor(0.4), front: START },
      { ...wayFor(0.4), front: 99 },
    ],
    heading: 0.4,
    lead: START,
  };
}

/** One step of a spring. A damping of 1 settles without overshooting, less than 1 rings. */
function settle(value: number, speed: number, target: number, hz: number, damping: number, dt: number) {
  const w = 2 * Math.PI * hz;
  const next = speed + (w * w * (target - value) - 2 * damping * w * speed) * dt;
  return [value + next * dt, next] as const;
}

const smooth = (low: number, high: number, x: number) => {
  const t = Math.min(Math.max((x - low) / (high - low), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * How far a spike can answer a wave early or late, in radii. `rag` is how ragged the front is and `gap` the angle
 * between spikes. The sums are the shader's (`waveLift()` in ball-glsl.ts).
 */
const reachOf = (rag: number, gap: number) => rag * (0.11 + 1.2 * gap);

/** True for a wave that lifts no spike anywhere: its front has not come on yet, or its last raised spike has dropped. */
function clear(wave: Wave, length: number, rag: number, gap: number) {
  const reach = reachOf(rag, gap) + CLEAR;
  return wave.front <= -1 - reach || wave.front >= 1 + 1.1 * length + reach;
}

/** Which of the two waves can be replaced without a spike dropping at once: the older when both can, or -1 for neither. */
function spare(melt: Melt, length: number, rag: number, gap: number) {
  return clear(melt.waves[1], length, rag, gap) ? 1 : clear(melt.waves[0], length, rag, gap) ? 0 : -1;
}

/**
 * Moves the waves on by `dt` seconds. `pace` is radii a second. `length` is
 * how far behind its front a wave keeps the spikes up, in radii. `up` biases
 * where the next wave comes from. `rag` and `gap` are the front's raggedness
 * and the angle between spikes. They are read only while an accent's wave is among the two.
 */
export function rolling(melt: Melt, pace: number, length: number, up: number, often: number, dt: number, rag = 1, gap: number = BALL.spikeGap) {
  for (const wave of melt.waves) wave.front += dt * pace * (wave.fast ?? 1);
  melt.lead += dt * pace;
  // The next wave sets off once this one is well across. It waits long enough
  // that the wave before has left the ball, since only two are drawn.
  // A feeling that sends few waves lets each run well clear before the next.
  const setOff = Math.max(BALL.waveGap, 0.55 * length + 0.02) + (1 - often) * 1.8;
  const next = () => {
    melt.heading += 2.4;
    melt.lead = START;
    // Each wave setting off gives the finished ball a small knock, so it never sits quite still.
    if (melt.amount >= 1) melt.wobbleSpeed -= BALL.waveKnock;
    return { ...wayFor(melt.heading, up), front: START };
  };
  if (melt.waves[0].fast === undefined && melt.waves[1].fast === undefined) {
    // Both are the figure's own, and the older has left by now.
    if (melt.waves[0].front >= setOff) melt.waves = [next(), melt.waves[0]];
  } else if (melt.lead >= setOff) {
    // An accent's wave is among them. The figure's next wave waits for one of the two to be off the figure.
    const slot = spare(melt, length, rag, gap);
    if (slot >= 0) melt.waves = [next(), melt.waves[1 - slot]];
  }
}

/** An accent's wave: seconds until its beat, whether the head's stroke has begun, the way it runs (up 1 from the base, -1 from the crown, or across 1 or -1), and how many times the feeling's pace it runs at. */
export type Ripple = { wait: number; begun: boolean; up: number; across: number; fast: number };

/**
 * Sets an accent's wave off on its beat, from the side the head moved from. Only two waves are drawn. It takes
 * the place of one that is off the figure. When neither is, the one furthest across is hurried off from the start
 * of the head's stroke, at 8 radii a second at most, and the accent's wave sets off once it has gone. A wave too far
 * from the edge to be off a tenth of a second past the beat is left alone. Call it after `rolling`. True once the wave has set off.
 */
export function rippling(melt: Melt, ripple: Ripple, length: number, rag: number, gap: number, dt: number) {
  const slot = spare(melt, length, rag, gap);
  if (slot >= 0) {
    if (ripple.wait > 0) return false;
    const way = ripple.across !== 0 ? wayFor(ripple.across > 0 ? 0 : Math.PI) : wayFor(melt.heading, ripple.up);
    melt.waves = [{ ...way, front: Math.min(RIPPLE_START, -1 - reachOf(rag, gap) - CLEAR), fast: ripple.fast }, melt.waves[1 - slot]];
    return true;
  }
  if (!ripple.begun) return false;
  const leaving = melt.waves[0].front >= melt.waves[1].front ? melt.waves[0] : melt.waves[1];
  const left = 1 + 1.1 * length + reachOf(rag, gap) + CLEAR - leaving.front;
  if (left > HURRY * (ripple.wait + RIPPLE_LATE)) return false;
  // It covers an even share of what is left each step, and is off on the beat when that is slow enough.
  leaving.front += Math.min(ripple.wait > 0 ? left * Math.min(1, dt / ripple.wait) : left, HURRY * dt);
  leaving.fast = leaving.fast ?? 1;
  return false;
}

/**
 * Advances the melt by `dt` seconds. `held` fixes it part of the way, for
 * screenshots. `interest` is the figure's interest in the pointer, 0 to 1.
 * `stir` is how fast it is turning to the pointer. `pace`, `length` and `up` are the waves'.
 * `back` is the share of the spin a settled ball turns back through as it opens: one turn over the number of spins, or 0 for no spin.
 * `rag` and `gap` are the waves' too (see `rolling`).
 */
export function melting(
  melt: Melt,
  toBall: boolean,
  held: number | null,
  still: boolean,
  interest: number,
  stir: number,
  pace: number,
  length: number,
  up: number,
  often: number,
  dt: number,
  back = 0.5,
  rag = 1,
  gap: number = BALL.spikeGap,
) {
  const target = toBall ? 1 : 0;
  if (held !== null) {
    melt.amount = held;
    melt.spin = held;
    melt.wobble = 0;
  } else if (still) {
    melt.amount = target;
    melt.spin = 0;
    melt.wobble = 0;
    melt.spun = toBall;
  } else {
    if (!toBall && melt.spun) {
      // A settled ball turns back through one turn while it opens. The two overlap, as the spin and the gathering do on the way in.
      // A whole turn looks the same as none, so the spin starts again from one turn's share.
      melt.spun = false;
      melt.spin = Math.min(1, Math.max(0, back));
      melt.spinSpeed = 0;
    }
    const steps = Math.max(1, Math.ceil(dt / STEP));
    for (let i = 0; i < steps; i++) {
      // The change runs at a steady pace, easing in and out. A spring would
      // start fast and creep to a stop, which reads as something thick.
      const wanted = Math.max(-BALL.pace, Math.min(BALL.pace, (target - melt.amount) * BALL.landing));
      melt.speed += (wanted - melt.speed) * Math.min(1, (dt / steps) * BALL.ease);
      melt.amount += melt.speed * (dt / steps);
      // The spin runs the same way at its own pace, and lands a little more slowly.
      const turning = Math.max(-BALL.spinPace, Math.min(BALL.spinPace, ((melt.spun ? 0 : target) - melt.spin) * BALL.spinLanding));
      melt.spinSpeed += (turning - melt.spinSpeed) * Math.min(1, (dt / steps) * BALL.ease);
      melt.spin += melt.spinSpeed * (dt / steps);
      // Turning back stops at the front. Run past, the ball would turn forward again for a moment.
      if (!toBall && melt.spin < 0) {
        melt.spin = 0;
        melt.spinSpeed = 0;
      }
      // The jiggle chases how fast the shape is changing, loosely. When the
      // change stops it swings past rest and rings down, as a blob of water does.
      // Turning to the pointer flattens it a little too.
      [melt.wobble, melt.wobbleSpeed] = settle(
        melt.wobble,
        melt.wobbleSpeed,
        BALL.wobblePush * melt.speed - BALL.stirPush * Math.min(stir, 4),
        BALL.wobbleHz,
        BALL.wobbleDamping,
        dt / steps,
      );
    }
    // The change only ever approaches its end. Close enough is put exactly there, so the figure at rest is whole.
    if (Math.abs(melt.amount - target) < 0.0015 && Math.abs(melt.speed) < 0.01) {
      melt.amount = target;
      melt.speed = 0;
    }
    if (toBall && !melt.spun && melt.spin > 0.9985) {
      melt.spun = true;
      melt.spin = 0;
      melt.spinSpeed = 0;
    }
  }
  melt.amount = Math.min(Math.max(melt.amount, 0), 1);
  // Held off until the ball is nearly round, so the head itself never spins.
  melt.turned = melt.spin * smooth(0.45, 0.9, melt.amount);

  // The waves keep crossing, faster with more interest.
  if (!still) rolling(melt, pace * (1 + 0.6 * interest), length, up, often, dt, rag, gap);
  else {
    melt.waves = [{ ...wayFor(0.4), front: 0.15 }, { ...wayFor(0.4), front: 99 }];
    melt.lead = 0.15;
  }
}
