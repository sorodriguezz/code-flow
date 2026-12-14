import type { ThinkingDesign } from "../thinkingDesigns";
import { phaseGroup, thinkingState, type ThinkingActivity } from "./activity";
import type { OrbSize } from "./ticker";

export const ACCESSORY = {
  think: "bulb",
  read: "book",
  work: "laptop",
  write: "notebook",
  speak: "microphone",
  listen: "headphones",
  quiet: "pillow",
  done: "stamp",
  failed: "document",
} as const;

export type Accessory = (typeof ACCESSORY)[keyof typeof ACCESSORY];

const SMALL = "sm";
const STOPPING = "stopping";
const RUN = "run";
const SPEAK = "speak";

export function accessoryFor(activity: ThinkingActivity | undefined, size: OrbSize): Accessory | undefined {
  if (!activity || size === SMALL) return;
  const state = thinkingState(activity);
  if (state === STOPPING) return;
  if (state !== RUN) return ACCESSORY[state];
  if (!activity.phase) return;
  if (activity.phase === SPEAK) return ACCESSORY.speak;
  const group = phaseGroup(activity.phase);
  return ACCESSORY[group];
}

type Anchor = readonly [bottom: number, earRadius: number, scale: number, shift: number];

const ANCHORS: Record<ThinkingDesign, Anchor> = {
  sphere: [15, 21, 1, 0],
  orb: [15, 20, 1, 0],
  walle: [13, 15, .88, 1],
  bot: [14, 19, .96, 0],
  blob: [13, 18, .91, 0],
  axolotl: [9, 13, .78, 0],
  plasma: [15, 20, 1, 0],
  wave: [5, 20, .89, 0],
  liquid: [10, 14, .83, 0],
  crystal: [14, 18, .91, 0],
  cat: [13, 17, .91, 0],
  rocky: [11, 17, .89, 0],
  ghost: [12, 14, .84, -2],
  crab: [11, 17, .9, 0],
  baymax: [13, 16, .85, 0],
  r2d2: [13, 14, .86, 0],
  calcifer: [14, 16, .9, 0],
  cloud: [9, 16, .85, -1],
  bulb: [12, 13, .8, 0],
  alien: [13, 15, .86, 0],
  nutcracker: [13, 13, .8, 0],
};

const CENTER = 32;
const RAISED_CENTER = 27;
const EAR_RADIUS = 18;
const EAR_HEIGHT = 21;
const HEADBAND_CLEARANCE = 3;
const WAVE = "wave";
const WAVE_HEIGHT = 12;
const MIC_OFFSET = 2;
const LIGHT_OFFSET = 3;
const LIGHT_HEIGHT = 18;
const LIGHT_LIMIT = 22;
const LIGHT_SCALE = .86;

export function placement(design: ThinkingDesign, accessory: Accessory) {
  const [bottom, radius, scale, shift] = ANCHORS[design];
  const x = CENTER + shift;
  const y = RAISED_CENTER + bottom;
  switch (accessory) {
    case ACCESSORY.listen: {
      const height = design === WAVE ? WAVE_HEIGHT : radius + HEADBAND_CLEARANCE;
      return `translate(${x} ${CENTER}) scale(${radius / EAR_RADIUS} ${height / EAR_HEIGHT})`;
    }
    case ACCESSORY.think: {
      const offset = Math.min(LIGHT_LIMIT, radius + LIGHT_OFFSET);
      return `translate(${x + offset} ${LIGHT_HEIGHT}) scale(${LIGHT_SCALE})`;
    }
    case ACCESSORY.speak:
      return `translate(${x + radius - MIC_OFFSET} ${y}) scale(${scale})`;
    default:
      return `translate(${x} ${y}) scale(${scale})`;
  }
}
