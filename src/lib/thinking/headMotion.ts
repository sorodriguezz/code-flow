import type { FeelingName } from "../visi/core/feelings.ts";
import type { ThinkingActivity } from "./activity";
import { listenLevel } from "./listen";
import { voiceLevel } from "./voice";

/**
 * What a head does in each state: one gesture that shows the work, so reading, searching and writing are told apart without
 * the words beside them. Pure tables; `head.ts` plays them.
 */
export type HeadState =
  | "idle"
  | "think"
  | "read"
  | "search"
  | "work"
  | "run"
  | "delegate"
  | "write"
  | "speak"
  | "listen"
  | "ask"
  | "wake"
  | "quiet"
  | "stop"
  | "done"
  | "failed";

/** The state a run's activity is drawn in. Without one: at rest where there is no run (`resting`), thinking where there is. */
export function headState(activity: ThinkingActivity | undefined, resting = false): HeadState {
  if (activity?.failed) return "failed";
  if (activity?.done) return "done";
  if (activity?.stopping) return "stop";
  if (activity?.quiet) return "quiet";
  if (activity?.cue) return activity.cue.kind;
  switch (activity?.phase) {
    case undefined:
      return resting ? "idle" : "think";
    case "start":
    case "plan":
      return "think";
    case "tool":
    case "edit":
      return "work";
    default:
      return activity!.phase as HeadState;
  }
}

export interface Look {
  x: number;
  y: number;
}
/** How the whole head moves: shares of its size, and degrees. */
export interface Body {
  x?: number;
  y?: number;
  sx?: number;
  sy?: number;
  r?: number;
}
export interface HeadAct {
  feel: FeelingName | null;
  /** Where it looks at `t` seconds, right and up, −1 to 1; `null` for straight ahead. */
  at?: (t: number) => Look | null;
  body?: (t: number) => Body;
  /** Played once from its start, for this many seconds, and held there. The rest go round and round. */
  once?: number;
  /** The looks it goes through, each from its second on, and how long it takes to put it on. */
  stages?: readonly (readonly [number, FeelingName | null, number])[];
  /** Said or asked to somebody: it looks at the pointer where there is one. */
  toYou?: boolean;
}

const wave = (t: number, every: number) => Math.sin((t / every) * Math.PI * 2);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const GLANCES = [[-0.42, 0.25], [0.38, -0.3], [0.05, 0.4], [-0.4, -0.32], [0.42, 0.18], [-0.08, -0.35]] as const;
const GLANCE_S = 0.55;

export const HEAD_ACTS: Record<HeadState, HeadAct> = {
  // Nothing to do but notice you.
  idle: { feel: null, at: () => ({ x: 0, y: 0 }), body: (t) => ({ sy: 1 + 0.015 * wave(t, 3.4) }) },
  // Looks for the answer up in the air, to one side and then the other.
  think: { feel: "calm", at: (t) => ({ x: (t % 6 < 3 ? 0.36 : -0.36) + 0.05 * wave(t, 1.7), y: 0.62 }), body: (t) => ({ y: -0.02 * wave(t, 3) }) },
  // Line after line, down the page, and back to the top.
  read: {
    feel: "calm",
    at: (t) => {
      const line = Math.floor((t % 5.4) / 1.8);
      const k = (t % 1.8) / 1.8;
      return { x: k < 0.82 ? -0.36 + (0.72 * k) / 0.82 : 0.36 - (0.72 * (k - 0.82)) / 0.18, y: -0.05 - 0.22 * line };
    },
  },
  // Here, there, up, down: quick looks, none of them for long.
  search: {
    feel: "calm",
    at: (t) => {
      const [x, y] = GLANCES[Math.floor(t / GLANCE_S) % GLANCES.length];
      return { x, y };
    },
    body: (t) => {
      const i = Math.floor(t / GLANCE_S);
      const side = (n: number) => Math.sign(Math.round(GLANCES[n % GLANCES.length][0] * 3));
      const k = clamp01((t % GLANCE_S) / 0.2);
      return { x: 0.05 * (side(i + GLANCES.length - 1) * (1 - k) + side(i) * k) };
    },
  },
  // Set going, and watched: still but for an even beat.
  run: {
    feel: "docile",
    at: () => ({ x: 0, y: 0 }),
    body: (t) => {
      const k = (t % 1.1) / 1.1;
      const beat = Math.exp(-5 * k) * Math.min(1, k * 14);
      return { sx: 1 + 0.11 * beat, sy: 1 + 0.11 * beat };
    },
  },
  // Turns to one of its helpers and nods the job over, then to the other.
  delegate: {
    feel: "warm",
    at: (t) => ({ x: 0.44 * helper(t), y: 0.05 - 0.35 * nod(t) }),
    body: (t) => ({ x: 0.06 * helper(t), y: 0.06 * nod(t) }),
  },
  // Its name: a start; shakes the sleep off; and comes close, all yours.
  wake: {
    feel: "startled",
    once: 2.9,
    stages: [[0, "startled", 0.2], [0.75, "calm", 0.35], [1.6, "delighted", 0.5], [2.5, null, 0.6]],
    at: (t) => (t < 0.75 ? { x: 0, y: 0.35 } : t < 1.6 ? { x: 0.42 * Math.sin((t - 0.75) * 22) * (1 - (t - 0.75) / 0.85), y: 0 } : null),
    body: (t) => {
      if (t < 0.75) {
        const jump = Math.sin(Math.min(1, t / 0.5) * Math.PI);
        return { y: -0.2 * jump, sy: 1 + 0.14 * jump, sx: 1 - 0.06 * jump };
      }
      if (t < 1.6) return { r: 6 * Math.sin((t - 0.75) * 22) * (1 - (t - 0.75) / 0.85) };
      const near = clamp01((t - 1.6) / 0.45) * clamp01((2.9 - t) / 0.4);
      return { sx: 1 + 0.08 * near, sy: 1 + 0.08 * near };
    },
  },
  // What it was doing slows down, and it sinks to rest.
  stop: {
    feel: "disdainful",
    once: 2.4,
    at: (t) => {
      const left = Math.max(0, 1 - t / 2.2);
      return { x: 0.36 * left * Math.sin(t * 9 * (0.35 + 0.65 * left)), y: -0.1 - 0.45 * (1 - left) };
    },
    body: (t) => {
      const k = clamp01(t / 2.4);
      return { y: 0.09 * k, sy: 1 - 0.1 * k, sx: 1 + 0.03 * k };
    },
  },
  // Busy with its hands: a knock here, a knock there.
  work: {
    feel: "warm",
    at: (t) => ({ x: t % 2.4 < 1.2 ? -0.34 : 0.34, y: -0.38 }),
    body: (t) => {
      const k = (t % 0.6) / 0.6;
      const hit = k < 0.35 ? k / 0.35 : 1 - (k - 0.35) / 0.65;
      return { y: 0.07 * hit - 0.03, sy: 1 - 0.07 * hit, sx: 1 + 0.05 * hit };
    },
  },
  // Eyes on the paper, a small dip for each word along the line.
  write: {
    feel: "docile",
    at: (t) => {
      const k = (t % 3.2) / 3.2;
      return { x: k < 0.9 ? -0.3 + (0.6 * k) / 0.9 : 0.3 - (0.6 * (k - 0.9)) / 0.1, y: -0.66 };
    },
    body: (t) => {
      const k = (t % 3.2) / 3.2;
      return { x: k < 0.9 ? -0.05 + 0.11 * k : 0.05 - (k - 0.9), y: 0.025 * Math.max(0, wave(t, 0.36)) };
    },
  },
  // To your face, opening with every syllable.
  speak: {
    feel: "warm",
    toYou: true,
    at: () => ({ x: 0, y: 0 }),
    body: () => {
      const v = voiceLevel();
      return { y: -0.03 * v, sy: 1 + 0.1 * v, sx: 1 - 0.035 * v };
    },
  },
  // Comes closer with its eyes wide open, taking your voice in.
  listen: {
    feel: null,
    toYou: true,
    body: () => {
      const v = listenLevel();
      return { sx: 1.05 + 0.04 * v, sy: 1.05 - 0.03 * v };
    },
  },
  // Its head to one side, waiting for you.
  ask: {
    feel: "calm",
    toYou: true,
    at: () => ({ x: 0, y: 0.12 }),
    body: (t) => {
      const k = t % 4.4;
      const tilt = clamp01(k / 0.4) * clamp01((3 - k) / 0.5);
      return { r: 9 * tilt, y: -0.03 * tilt };
    },
  },
  // Dozing: lids half down, breathing slowly.
  quiet: {
    feel: "disdainful",
    at: () => ({ x: 0, y: -0.5 }),
    body: (t) => {
      const breath = wave(t, 4.2);
      return { y: 0.05, sy: 0.95 + 0.035 * breath, sx: 1.02 - 0.015 * breath };
    },
  },
  // Two hops, and a smile.
  done: {
    feel: "delighted",
    once: 0.9,
    at: () => ({ x: 0, y: 0.1 }),
    body: (t) => {
      const hop = t < 0.9 ? Math.abs(Math.sin((t / 0.45) * Math.PI)) * (t < 0.45 ? 1 : 0.55) : 0;
      return { y: -0.15 * hop, sy: 1 + 0.05 * hop, sx: 1 - 0.03 * hop };
    },
  },
  // A slow «no», and its head down.
  failed: {
    feel: "deflated",
    once: 1.8,
    at: (t) => ({ x: 0.42 * Math.sin((t / 0.6) * Math.PI) * Math.max(0, 1 - t / 1.8), y: -0.45 }),
    body: () => ({ y: 0.05, sy: 0.96 }),
  },
};

function helper(t: number): number {
  return t % 4 < 2 ? -1 : 1;
}
function nod(t: number): number {
  const k = t % 2;
  return k > 0.6 && k < 1.5 ? Math.max(0, Math.sin(((k - 0.6) / 0.45) * Math.PI)) : 0;
}

/** What a start may be cut short by: a head called while it had nothing better to do plays its waking to the end. */
export const WAITS_FOR_WAKE: readonly HeadState[] = ["idle", "listen", "think"];
