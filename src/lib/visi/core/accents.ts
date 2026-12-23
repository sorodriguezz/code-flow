// An accent is a small movement while speaking or listening. Each accent
// lists the moments when a number gets a new place to go to. Each number
// moves on a spring of its own.
// Every number is an offset from the figure as it stands and rests at 0. A
// second accent fired during the first takes over from where each number is.
// The voice is here too: what the figure does on every word while it speaks.
// Each kind names its source in `why`. No React, no DOM.
import type { Activity } from "./activities.ts";
import { copyInto, type Feeling } from "./feelings.ts";

export const ACCENT_NAMES = ["up-nod", "hard-nod", "soft-nod", "small-beat", "eye-lead", "body-lift", "reverse", "gap", "hold", "take", "shake", "tilt", "look-away", "glance", "lean-in"] as const;
export type AccentName = (typeof ACCENT_NAMES)[number];
export const LISTENING_ACCENTS: readonly AccentName[] = ["soft-nod", "tilt", "shake", "glance"];

/** While listening, the app must ask for a gesture by name. */
export function canAccent(activity: Activity, kind?: AccentName) {
  return activity === "speaking" || (activity === "listening" && kind !== undefined && LISTENING_ACCENTS.includes(kind));
}

/** What a call asks for: one kind, or whichever the weights pick. */
export type AccentCall = AccentName | "any";
/**
 * What a call may set for one firing. `size` and `speed` multiply the accent's own, on top of the feeling's. At speed 2 it lasts half as long. `side` is the
 * way its sideways moves go: 1 to the viewer's right, -1 to the left. Left out, each firing goes the other way from the last.
 */
export type AccentOptions = { size?: number; speed?: number; side?: 1 | -1 };
/** An accent waiting to fire. `lead` is the time in seconds until the main movement starts. */
export type AccentAsk = { which: AccentCall; options: AccentOptions; lead?: number };

/** The numbers an accent moves. */
const CHANNELS = ["nod", "lift", "roll", "turn", "gazeX", "gazeY", "wide", "squint", "sag", "lean", "sway", "pause", "push"] as const;
type Channel = (typeof CHANNELS)[number];
/** The part of the figure each number belongs to. The parts of one accent set off on different frames. */
type Part = "head" | "eyes" | "body";
/** The numbers that move the figure sideways. They go the way of the firing's side. */
const SIDEWAYS: ReadonlySet<Channel> = new Set(["roll", "turn", "gazeX", "sway"]);
const PART: Record<Channel, Part | null> = { nod: "head", lift: "head", roll: "head", turn: "head", gazeX: "eyes", gazeY: "eyes", wide: "eyes", squint: "eyes", sag: "body", lean: "body", sway: "body", pause: null, push: null };

/** What each number is at size 1. */
export const ACCENT_FULL: Record<Channel, number> = {
  /** Radians the head tips forward. */
  nod: 0.065,
  /** Units the head rises. */
  lift: 0.01,
  /** Radians the head rolls to its left. */
  roll: 0.05,
  /** How far the head turns to the side, as a share of its full turn towards the pointer. */
  turn: 0.3,
  /** How far the eyes slide across and up, as a share of their reach. */
  gazeX: 1,
  gazeY: 1,
  /** How wide the eyes open. 1 is the take's wide eyes. */
  wide: 1,
  /** How far the eyes widen with a stroke up, or narrow with a stroke down when it is below 0. */
  squint: 1,
  /** Units the shoulders drop. Below 0 they rise. */
  sag: 0.014,
  /** How far the figure comes forward, as extra size. */
  lean: 0.012,
  /** Units the shoulders shift sideways. */
  sway: 0.012,
  /** The share of its own motion the figure stops. */
  pause: 1,
  /** The push on the colours' flow. */
  push: 1,
};

export const ACCENT = {
  /** The frames a second the moments are written in. */
  fps: 24,
  /** How fast a number goes to its place where a moment does not say, in cycles a second. It arrives without running past. */
  hz: 4.5,
  /** How fast a number goes back to rest. */
  settle: 2.2,
  /** The fastest any number goes, once the feeling has sped it up. */
  fastest: 20,
  /** Size by feeling: the share added at arousal 1, and the share added at arousal -1 with pleasure -1. See `accentFeel`. */
  sizeHigh: 0.8,
  sizeSad: 0.4,
  /** Speed by feeling: the share added at arousal 1, and the share the accent's length grows by at arousal -1. */
  fasterHigh: 1,
  slowerLow: 0.4,
  /** A firing's size and its length each vary by up to this share either way. */
  sizeSpread: 0.12,
  lengthSpread: 0.1,
  /** Wide eyes at 1: the shares added to the eyes' size and height, and how far both lids draw back, in eye radii. */
  wideSize: 0.2,
  wideTall: 0.08,
  wideLids: 0.5,
  /**
   * The eyes' part in a stroke: a slight widening on the way up and a slight narrowing on the way down. `squint` is how far they
   * go for a stroke of full size. At 1 they are `squintTall` taller and `squintSize` larger. They set off `squintAhead` seconds
   * before the head's stroke. A change of expression in the middle of a move goes unseen (Johnston note 8, Lasseter 1987), and a
   * brow raise leads an accent by 60 ms (Flecha-Garcia 2010). They go back `squintHold` frames after the main beat.
   */
  squint: 0.5,
  squintTall: 0.12,
  squintSize: 0.06,
  squintAhead: 0.06,
  squintHold: 2,
  squintHz: 5,
  /** Above 1. The eyes creep on towards their place until they are sent back, and are at their most after the head's low point. */
  squintDamping: 1.25,
  squintBack: 3,
  /** A blink that follows an accent comes this many frames after its main beat, as the head settles. */
  blinkAfter: 6,
  /** How many times its speed is added to the colours' flow at the top of a push, how fast the push comes and how fast it eases back. */
  flowPush: 3,
  pushHz: 7,
  pushBack: 1.8,
  /** How many frames a push lasts before it eases back. */
  pushFrames: 3,
  /**
   * The most an accent adds to the eyes, however large its size and the feeling make it: how far they slide, as a share of their reach,
   * and how wide they open. Up to the first number of each pair nothing is taken off. Past it the rest is eased in under the second.
   */
  gazeMost: [1.2, 2],
  wideMost: [1, 1.6],
  squintMost: [1, 1.5],
  /** The most an accent turns the head, as a share of its full turn. */
  turnMost: [0.6, 1],
  /** With nothing left to do and closer to rest than this share of its full size, a number is put at rest. */
  rest: 1e-4,
  /** The springs are stepped this many seconds at a time. */
  step: 1 / 240,
} as const;

/**
 * The follow-through: the loose parts of the figure trail the head's and body's own accent movement and settle after it.
 * One spring chases how far the head and body have travelled. Everything loose reads that spring. It lags the head,
 * goes further for a bigger accent and is at 0 when no accent is.
 */
export const FOLLOW = {
  /** The trailing spring: how fast it rings and how soon it settles. Under 1 it runs past rest and comes back. */
  hz: 2.0,
  damping: 0.5,
  /** The travel down is these shares of the nod, the lift (upwards) and the shoulders' drop, each as a share of its full size. */
  nod: 0.5,
  lift: 0.5,
  sag: 0.25,
  /** The travel across is these shares of the roll, the turn and the shoulders' shift. */
  roll: 0.5,
  turn: 0.5,
  sway: 0.5,
  /** Colours: how far the colour field slides at a trail of 1, in the units the colours' travel is counted in, and the share of that the swirl turns by. */
  colour: 0.12,
  swirl: 0.6,
  /** The most the colour field slides. Nothing is taken off below the first number. In the shaders 0.5 is 1.5 radians of a ripple of colour. */
  colourMost: [0.25, 0.5],
  /** Spikes: the share taller they stand at a swell of 1. The swell is a second spring that chases how far the head is from rest, whichever way. */
  fur: 0.2,
  /** The most the spikes grow, and the most they shrink when the swell runs past rest. Twice as tall at most, half as tall at least. */
  furMost: [0.5, 1],
  furLeast: [0.25, 0.5],
  /** Spikes: how far the waves' fronts slide at a trail of 1, in ball radii. The spikes that are up move with them. */
  front: 0.08,
  frontMost: [0.2, 0.35],
  /** With the head at rest and the trail closer to rest than this, the trail is put at rest. */
  rest: 1e-4,
} as const;

/**
 * The voice: what the figure does on every word while it speaks, with the accents on top. One number drives it, how loud
 * the voice is just now, 0 to 1. The app measures it and passes it in (`visi.voice()`). With none passed the figure
 * makes a voice with no words (`babble`). Four springs follow it at three paces.
 * - Each syllable: the fine spikes stand taller and the colours flow faster. The figure has no mouth, and this is what shows it speaking. An inference.
 * - Each word: the head dips a little with the loudness. Head motion follows the voice's pitch and loudness, and speech
 *   with the head held still was understood less well (Munhall 2004, one speaker).
 * - Each phrase: the head and shoulders rise, the figure comes forward and the head tips to one side. A phrase ends at
 *   half a second with no sound, and the next one tips the other way. In a longer silence all of it goes back. A phrase
 *   needs one overall movement with a beginning and an end, and the accents sit inside it (Larson, Dialogue).
 * Every size is multiplied by the feeling's size (`accentFeel`).
 * The springs follow the loudness times that size, so a change of feeling in mid-phrase is eased in.
 */
export const VOICE = {
  /** How fast the spikes and colours follow the loudness, the head follows it, and the phrase's pose comes and goes, in cycles a second. */
  hz: 6,
  headHz: 2.2,
  /** Under 1. The head runs a little past its place as a word ends and comes back. */
  headDamping: 0.6,
  phraseHz: 0.9,
  /** With no sound for this many seconds a phrase has ended, and the next one tips the other way. */
  breath: 0.5,
  /** Each syllable at full loudness: the share taller the fine spikes stand, and how many times its speed is added to the colours' flow. */
  fur: 0.14,
  push: 0.7,
  /** Each word at full loudness: radians the head dips and units it drops. */
  nod: 0.012,
  drop: 0.0015,
  /** Each phrase: units the head rises and the shoulders rise, the extra size the figure comes forward by, and radians the head tips. */
  rise: 0.004,
  shoulders: 0.004,
  lean: 0.006,
  roll: 0.02,
  /** A voice with no words: syllables a second, and the seconds each phrase lasts and the seconds of breath after it, in turn. For speaking with no loudness passed in. */
  babble: { syllables: 4.6, phrases: [2.3, 1.4, 3.1], breaths: [0.6, 0.55, 0.8] },
} as const;

/** `at` frames after its part sets off, a number is given `to` to go to, as a share of its full size. `hz` is how fast it goes. A `damping` below 1 lets it run past and come back. */
type Moment = { at: number; to: number; hz?: number; damping?: number };

type Accent = {
  /** What it is for: what it evokes, the source for that, and where in a line it belongs. */
  evokes: string;
  why: string;
  when: string;
  /** Frames each part waits after the accent fires. No two parts of one accent wait the same. */
  lag: { head: number; eyes: number; body: number };
  moves: Partial<Record<Exclude<Channel, "push" | "squint">, Moment[]>>;
  /**
   * The head's stroke, its main move: the frame it starts on after the head sets off, and the way it goes.
   * 1 is down, -1 is up and 0 is sideways. Null when the head makes none.
   */
  stroke: { at: number; way: 1 | 0 | -1 } | null;
  /**
   * The main beat: frames after the head sets off at which the head is at its low or turning point, at neutral.
   * Measured by scripts/accents-test.mjs. The colours get their push on it. Null for none.
   */
  beat: number | null;
  /** Each firing goes the other way from the last. */
  turns?: boolean;
  /** How likely a call that names no kind is to pick it, against the others. */
  weight: number;
  /** How many other accents fire before it may be picked again. */
  rest: number;
  /** How often a blink follows as the head settles, 0 to 1. The larger kinds have one. */
  blink?: number;
};

/** How fast a nod's head comes back from its low point. It is nine tenths back 240 ms after the return starts, at neutral. */
const BACK = 2.6;
const SOFT = ACCENT.settle;

// The nods follow the timing of spoken nods: about 165 ms of preparation, a stroke of 170 to 220 ms that ends
// inside the stressed syllable, and 230 to 250 ms of return (Esteve-Gibert 2017, Hömke 2018). Four frames are 167 ms.
export const ACCENTS: Record<AccentName, Accent> = {
  // The eyes go up. The head dips a little for four frames, then rises, and the shoulders follow it.
  "up-nod": {
    evokes: "Lift, openness, a bright or asking tone.",
    why: "Richard Williams's up accent. Graf 2002 found a small dip then a rise at the start of most sentences (one speaker). The asking tone is an inference.",
    when: "The first stress of a sentence. Questions.",
    lag: { eyes: 0, head: 2, body: 4 },
    stroke: { at: 4, way: -1 },
    beat: 8.5,
    weight: 2,
    rest: 1,
    moves: {
      gazeY: [{ at: 0, to: 0.5 }, { at: 11, to: 0 }],
      nod: [{ at: 0, to: 0.35, hz: 3 }, { at: 4, to: -1 }, { at: 8.5, to: 0, hz: BACK }],
      lift: [{ at: 0, to: -0.3, hz: 3 }, { at: 4, to: 1 }, { at: 8.5, to: 0, hz: BACK }],
      // The head tips to one side as it rises.
      roll: [{ at: 4, to: 0.35 }, { at: 8.5, to: 0, hz: BACK }],
      sag: [{ at: 4, to: -0.4 }, { at: 8.5, to: 0, hz: SOFT }],
    },
  },
  // The head lifts a little for four frames, drops past its place and comes back. The only accent that runs past.
  "hard-nod": {
    evokes: "Force and certainty.",
    why: "Williams's hard accent. Kelly: the biggest move of a line lands on its operative word.",
    when: "Once a line at most, on the word that matters most. High-arousal lines.",
    lag: { eyes: 0, head: 2, body: 3 },
    stroke: { at: 4, way: 1 },
    beat: 8,
    weight: 1.5,
    rest: 1,
    blink: 0.5,
    moves: {
      gazeY: [{ at: 0, to: -0.5 }, { at: 10, to: 0 }],
      nod: [{ at: 0, to: -0.15, hz: 3 }, { at: 4, to: 1, hz: 3.4, damping: 0.5 }, { at: 9, to: 0, hz: 3 }],
      lift: [{ at: 0, to: 0.15, hz: 3 }, { at: 4, to: -0.8, hz: 3.4, damping: 0.5 }, { at: 9, to: 0, hz: 3 }],
      sag: [{ at: 4, to: 0.5 }, { at: 9, to: 0, hz: SOFT }],
    },
  },
  // The head eases down at the slow end of a nod's timing and carries on back. The next one eases up.
  "soft-nod": {
    evokes: "Gentleness, agreement, thought.",
    why: "Williams's soft accent. Thomas and Johnston: the same head move played slowly reads as thoughtful.",
    when: "Mid-phrase, where the line keeps flowing. Calm, warm and deflated lines.",
    lag: { eyes: 0, head: 3, body: 5 },
    stroke: { at: 4, way: 1 },
    beat: 9.15,
    turns: true,
    weight: 2,
    rest: 1,
    moves: {
      gazeY: [{ at: 0, to: -0.3, hz: 3 }, { at: 12, to: 0, hz: 1.5 }],
      nod: [{ at: 0, to: -0.1, hz: 2.5 }, { at: 4, to: 0.7, hz: 3.2 }, { at: 9.1, to: 0, hz: 2.5 }],
      lift: [{ at: 0, to: 0.1, hz: 2.5 }, { at: 4, to: -0.5, hz: 3.2 }, { at: 9.1, to: 0, hz: 2.5 }],
      // It tips and turns a little to one side with the nod.
      roll: [{ at: 4, to: 0.4, hz: 3.2 }, { at: 9.1, to: 0, hz: 2.5 }],
      turn: [{ at: 4, to: 0.25, hz: 3.2 }, { at: 9.1, to: 0, hz: 2.5 }],
      sag: [{ at: 4, to: 0.3, hz: 2 }, { at: 9.1, to: 0, hz: 1.6 }],
    },
  },
  // A nod at two fifths of full size with no preparation, over in about 300 ms. The head alone.
  "small-beat": {
    evokes: "Rhythm, keeping time, no emphasis.",
    why: "Kelly: lesser stresses get a small head move. Graf 2002: about 40% of accents carry a clear nod.",
    when: "The other stressed words in a line.",
    lag: { eyes: 0, head: 1.5, body: 3 },
    stroke: { at: 0, way: 1 },
    beat: 3,
    weight: 3,
    rest: 1,
    moves: {
      nod: [{ at: 0, to: 0.4, hz: 5 }, { at: 3, to: 0, hz: 3.6 }],
      lift: [{ at: 0, to: -0.3, hz: 5 }, { at: 3, to: 0, hz: 3.6 }],
      // Each beat goes a little to the other side from the last.
      turn: [{ at: 0, to: 0.3, hz: 5 }, { at: 3, to: 0, hz: 3.6 }],
    },
  },
  // The eyes drop three frames before the head nods after them. The eyes' move is the nod's preparation.
  "eye-lead": {
    evokes: "Thought. It decided before it moved.",
    why: "Lasseter 1994: lead with the eyes. The Disney gaze robot.",
    when: "The start of a line or a change of thought.",
    lag: { eyes: 0, head: 3, body: 5 },
    stroke: { at: 0, way: 1 },
    beat: 4.5,
    weight: 1.5,
    rest: 1,
    moves: {
      gazeY: [{ at: 0, to: -1 }, { at: 9, to: 0, hz: 3 }],
      // The eyes go down and to one side, and the head turns after them.
      gazeX: [{ at: 0, to: 0.5 }, { at: 9, to: 0, hz: 3 }],
      turn: [{ at: 0, to: 0.45 }, { at: 4.5, to: 0, hz: BACK }],
      nod: [{ at: 0, to: 0.7 }, { at: 4.5, to: 0, hz: BACK }],
      lift: [{ at: 0, to: -0.5 }, { at: 4.5, to: 0, hz: BACK }],
      sag: [{ at: 0, to: 0.3 }, { at: 4.5, to: 0, hz: SOFT }],
    },
  },
  // The shoulders rise and the figure comes forward four frames before the head lifts.
  "body-lift": {
    evokes: "A breath in, energy gathering.",
    why: "Johnston note 7: the body lifts four frames before the word. Takayama 2011: showing forethought raised readability and appeal.",
    when: "Just before the main word of an excited line.",
    lag: { body: 0, eyes: 2, head: 4 },
    stroke: { at: 0, way: -1 },
    beat: 5,
    weight: 1.5,
    rest: 1,
    moves: {
      sag: [{ at: 0, to: -1 }, { at: 9, to: 0, hz: SOFT }],
      lean: [{ at: 0, to: 1 }, { at: 9, to: 0, hz: SOFT }],
      gazeY: [{ at: 0, to: 0.4 }, { at: 7, to: 0 }],
      nod: [{ at: 0, to: -0.6 }, { at: 5, to: 0, hz: SOFT }],
      lift: [{ at: 0, to: 0.8 }, { at: 5, to: 0, hz: SOFT }],
    },
  },
  // The shoulders and the head lean a little one way, flip to the other and ease back. The next one starts from the other side.
  reverse: {
    evokes: "A change of mind or attitude.",
    why: "Larson and Kelly: the strongest tool for a big emotional turn.",
    when: "The turn in a line. Once in a passage.",
    lag: { body: 0, eyes: 1, head: 3 },
    stroke: { at: 5, way: 0 },
    beat: 8.5,
    weight: 0.7,
    rest: 3,
    blink: 0.4,
    moves: {
      sway: [{ at: 0, to: -0.5 }, { at: 5, to: 1 }, { at: 24, to: 0, hz: 1 }],
      gazeX: [{ at: 0, to: -0.3 }, { at: 5, to: 0.6 }, { at: 14, to: 0, hz: 2 }],
      roll: [{ at: 0, to: -0.5 }, { at: 5, to: 1 }, { at: 24, to: 0, hz: 1 }],
      turn: [{ at: 0, to: -0.4 }, { at: 5, to: 0.8 }, { at: 24, to: 0, hz: 1 }],
    },
  },
  // The figure's own motion stops for a quarter of a second. On the release the eyes, the head and the shoulders lift a little, one after another.
  gap: {
    evokes: "Suspense, weight on the next word.",
    why: "Kelly: a pause just before the climax.",
    when: "Right before the single most important word.",
    lag: { eyes: 5, head: 7, body: 9 },
    stroke: { at: 0, way: -1 },
    beat: 4,
    weight: 1,
    rest: 2,
    moves: {
      pause: [{ at: 0, to: 1, hz: 8 }, { at: 6, to: 0, hz: 5 }],
      gazeY: [{ at: 0, to: 0.3 }, { at: 5, to: 0 }],
      nod: [{ at: 0, to: -0.35 }, { at: 4, to: 0, hz: SOFT }],
      lift: [{ at: 0, to: 0.4 }, { at: 4, to: 0, hz: SOFT }],
      sag: [{ at: 0, to: -0.25 }, { at: 4, to: 0, hz: SOFT }],
    },
  },
  // Accents stop for a beat. Most of the figure's own motion stops with them and a slow drift is left.
  hold: {
    evokes: "Sincerity. It lets the line land.",
    why: "Kelly on pause. Lasseter 1994: a full stop looks dead, so one part keeps drifting.",
    when: "After the line that matters most.",
    lag: { eyes: 0, head: 0, body: 0 },
    stroke: null,
    beat: null,
    weight: 0.6,
    rest: 3,
    moves: {
      pause: [{ at: 0, to: 0.85, hz: 3 }, { at: 20, to: 0, hz: 1.5 }],
    },
  },
  // A dip, a snap up to wide eyes held for about two frames, then a settle.
  take: {
    evokes: "Surprise.",
    why: "A. Williams 2020: dip, snap to a wide extreme for two frames, settle.",
    when: "A reaction to something unexpected. Rare.",
    lag: { eyes: 0, head: 2, body: 4 },
    stroke: { at: 4, way: -1 },
    beat: 8,
    weight: 0.4,
    rest: 3,
    blink: 0.6,
    moves: {
      gazeY: [{ at: 0, to: -0.5 }, { at: 5, to: 0.4 }, { at: 10, to: 0 }],
      wide: [{ at: 7, to: 1, hz: 8 }, { at: 11, to: 0, hz: 2.5 }],
      nod: [{ at: 0, to: 0.8 }, { at: 4, to: -1, hz: 8 }, { at: 8, to: 0, hz: 2 }],
      lift: [{ at: 0, to: -0.7 }, { at: 4, to: 1.2, hz: 8 }, { at: 8, to: 0, hz: 2 }],
      sag: [{ at: 0, to: 0.6 }, { at: 3, to: -0.8, hz: 8 }, { at: 7, to: 0, hz: SOFT }],
    },
  },
  // The gestures: moves with a meaning of their own, mostly sideways. A developer, or the model writing the line, asks for one by name.
  // The head turns one way, the other, part of the way back and home. The eyes stay on the viewer.
  shake: {
    evokes: "No. Also very, or not sure.",
    why: "McClave 2000: speakers' head movements carry meaning, with patterns for intensification and for uncertain statements (abstract read). Kendon 2002 on the head shake, not read.",
    when: "On the word that refuses or denies. On an intensifier.",
    lag: { eyes: 0, head: 0, body: 2 },
    stroke: { at: 0, way: 0 },
    beat: 2.5,
    weight: 0.8,
    rest: 2,
    moves: {
      turn: [{ at: 0, to: 0.7, hz: 6 }, { at: 2.5, to: -0.7, hz: 6 }, { at: 5.5, to: 0.4, hz: 6 }, { at: 8.5, to: 0, hz: 3 }],
      gazeX: [{ at: 0, to: -0.25, hz: 6 }, { at: 2.5, to: 0.25, hz: 6 }, { at: 5.5, to: -0.15, hz: 6 }, { at: 8.5, to: 0, hz: 3 }],
      sway: [{ at: 0, to: -0.2, hz: 4 }, { at: 2.5, to: 0.2, hz: 4 }, { at: 8.5, to: 0, hz: SOFT }],
    },
  },
  // The head tips to one side and lifts a little, stays there for about a third of a second and eases back. The shoulders shift the other way.
  tilt: {
    evokes: "A question, doubt, or fondness.",
    why: "Head tilts are reported to convey interest, uncertainty and questioning (a 2025 review of conversational head gestures, arXiv 2512.03636, snippet read). McClave 2000 links head movement to uncertain statements.",
    when: "A question. A line it is not sure of. A fond line.",
    lag: { eyes: 0, head: 1, body: 3 },
    stroke: { at: 0, way: 0 },
    beat: 6,
    weight: 1,
    rest: 2,
    moves: {
      roll: [{ at: 0, to: 1, hz: 3 }, { at: 14, to: 0, hz: 1.6 }],
      lift: [{ at: 0, to: 0.3, hz: 3 }, { at: 14, to: 0, hz: 1.6 }],
      gazeY: [{ at: 0, to: 0.2 }, { at: 12, to: 0 }],
      sway: [{ at: 0, to: -0.35, hz: 2.5 }, { at: 14, to: 0, hz: 1.4 }],
    },
  },
  // The eyes go up and to one side, the head turns after them three frames later, and the eyes come back before the head does.
  "look-away": {
    evokes: "Thinking. Searching for the word.",
    why: "Andrist 2013: speakers look away while they think, for about 3.5 seconds, starting before they speak. Lasseter 1994: the eyes lead the head.",
    when: "Just before an answer. Mid-line, at a word it has to find.",
    lag: { eyes: 0, head: 3, body: 6 },
    stroke: { at: 0, way: 0 },
    beat: 6,
    weight: 0.8,
    rest: 3,
    moves: {
      gazeX: [{ at: 0, to: 1 }, { at: 16, to: 0, hz: 3 }],
      gazeY: [{ at: 0, to: 0.6 }, { at: 16, to: 0, hz: 3 }],
      turn: [{ at: 0, to: 0.8, hz: 2.6 }, { at: 16, to: 0, hz: 2.2 }],
      nod: [{ at: 0, to: -0.3, hz: 2.6 }, { at: 16, to: 0, hz: 2.2 }],
      roll: [{ at: 0, to: 0.3, hz: 2.6 }, { at: 16, to: 0, hz: 2 }],
    },
  },
  // The eyes dart to one side, the head turns and dips after them and the shoulders shift that way. Each one goes to the other side from the last.
  glance: {
    evokes: "This one. That one. A place for each thing it names.",
    why: "McClave, Kim, Tamer and Mileff 2007: the head takes a new position for each item of a list, in four languages (abstract read). McClave 2000: the head points to what is talked about.",
    when: "Each item of a list. Each of two alternatives. A thing on the screen.",
    lag: { eyes: 0, head: 2, body: 4 },
    stroke: { at: 0, way: 0 },
    beat: 4.5,
    weight: 1,
    rest: 0,
    moves: {
      gazeX: [{ at: 0, to: 0.8 }, { at: 9, to: 0, hz: 3 }],
      turn: [{ at: 0, to: 0.7 }, { at: 10, to: 0, hz: 2.4 }],
      nod: [{ at: 0, to: 0.25 }, { at: 4.5, to: 0, hz: BACK }],
      sway: [{ at: 0, to: 0.4, hz: 3 }, { at: 10, to: 0, hz: 1.8 }],
    },
  },
  // The chin drops a little, and two frames later the figure comes forward and its shoulders rise. It stays close for about half a second and eases back.
  "lean-in": {
    evokes: "Interest, closeness, this matters.",
    why: "Mehrabian's work on immediacy lists a forward lean as a cue of liking and interest (not read). Larson: the body commits before the word.",
    when: "The word that matters in a warm or earnest line.",
    lag: { head: 0, eyes: 1, body: 2 },
    stroke: { at: 0, way: 1 },
    beat: 6,
    weight: 0.8,
    rest: 2,
    moves: {
      // The eyes open a little wider while it is close.
      wide: [{ at: 0, to: 0.25, hz: 4 }, { at: 15, to: 0, hz: 1.6 }],
      lean: [{ at: 0, to: 1, hz: 4 }, { at: 16, to: 0, hz: 1.5 }],
      sag: [{ at: 0, to: -0.3, hz: 4 }, { at: 16, to: 0, hz: 1.5 }],
      nod: [{ at: 0, to: 0.35, hz: 4 }, { at: 16, to: 0, hz: 1.6 }],
      lift: [{ at: 0, to: -0.2, hz: 4 }, { at: 16, to: 0, hz: 1.6 }],
    },
  },
};

/** A place a number has yet to be sent to: seconds after firing, the place, and the spring it goes on. */
type Due = { time: number; to: number; hz: number; damping: number };
type Spring = { value: number; speed: number; to: number; hz: number; damping: number; due: Due[] };

export type Accents = {
  /** Seconds since the last accent fired. */
  since: number;
  springs: Record<Channel, Spring>;
  /** Which way each accent that turns went last. */
  way: Partial<Record<AccentName, number>>;
  /** The side the last firing's sideways moves went to: 1 for the viewer's right, -1 for the left. */
  side: number;
  /** How many more accents fire before each may be picked again. */
  waits: Record<AccentName, number>;
  /** The trailing spring: where it is across and down, and how fast it is going. */
  trail: { x: number; y: number; vx: number; vy: number };
  /** The spikes' swell: a spring that chases how far the head and body are from rest. */
  swell: { value: number; speed: number };
  /**
   * The wave the accent in flight has yet to send across the figure: the seconds after firing its head's stroke starts and its
   * beat lands, the way it runs (up 1 from the base, -1 from the crown, or across 1 or -1) and the accent's speed. Null for none.
   */
  ripple: { from: number; at: number; up: number; across: number; speed: number } | null;
  /** Seconds after firing at which a blink follows the accent in flight. Null for none. */
  blink: number | null;
  /** The voice: how loud it is asked to be, or null for a voice with no words, how many times its full size it is shown at, and the springs that follow the loudness times that size. */
  voice: { level: number | null; amount: number; clock: number; quiet: number; side: number; quick: Follower; head: Follower; phrase: Follower; tilt: Follower };
};
type Follower = { value: number; speed: number };
const follower = (): Follower => ({ value: 0, speed: 0 });

export function newAccents(): Accents {
  const springs = {} as Record<Channel, Spring>;
  for (const channel of CHANNELS) springs[channel] = { value: 0, speed: 0, to: 0, hz: ACCENT.settle, damping: 1, due: [] };
  const waits = {} as Record<AccentName, number>;
  for (const name of ACCENT_NAMES) waits[name] = 0;
  return {
    since: 0,
    springs,
    way: {},
    side: -1,
    waits,
    trail: { x: 0, y: 0, vx: 0, vy: 0 },
    swell: { value: 0, speed: 0 },
    ripple: null,
    blink: null,
    voice: { level: 0, amount: 0, clock: 0, quiet: VOICE.breath, side: -1, quick: follower(), head: follower(), phrase: follower(), tilt: follower() },
  };
}

/**
 * Picks an accent for a call that names no kind: at random among the kinds written
 * here, by their weights, leaving out any that fired too lately. The same kind
 * never comes twice in a row. `among` keeps the pick to those kinds. At least
 * one of them must be free.
 */
export function pickAccent(state: Accents, random = Math.random, among: readonly AccentName[] = ACCENT_NAMES): AccentName {
  const free = among.filter((name) => state.waits[name] === 0);
  let roll = random() * free.reduce((sum, name) => sum + ACCENTS[name].weight, 0);
  for (const name of free) {
    roll -= ACCENTS[name].weight;
    if (roll < 0) return name;
  }
  return free[free.length - 1];
}

/** The part of a feeling an accent reads: its place on the pad, each -1 to 1. */
export type AccentFeeling = { pleasure: number; arousal: number };

/**
 * How large and how fast an accent is under a feeling, as multiples of neutral's.
 * High arousal makes it 1.8 times the size and twice as fast. Low arousal with
 * low pleasure makes it 1.4 times the size. Low arousal makes it slower, down
 * to 0.71 times the speed. The sizes are Busso 2007's head ranges for happy,
 * angry and sad speech against neutral (one actress). Speed follows arousal
 * alone: Saerbeck and Bartneck 2010 found that acceleration reads as arousal.
 * A whole accent is played at the speed: its moments come sooner and its springs
 * are stiffer by the same number.
 */
export function accentFeel({ pleasure, arousal }: AccentFeeling) {
  const clamp = (value: number) => Math.min(1, Math.max(-1, value));
  const high = Math.max(0, clamp(arousal));
  const low = Math.max(0, -clamp(arousal));
  const sad = low * Math.max(0, -clamp(pleasure));
  return { size: 1 + ACCENT.sizeHigh * high + ACCENT.sizeSad * sad, speed: (1 + ACCENT.fasterHigh * high) / (1 + ACCENT.slowerLow * low) };
}

/** Seconds after firing at which an accent's main beat lands, when it is played `length` times as long. Null for an accent with none. */
const accentBeat = (accent: Accent, length: number) => (accent.beat === null ? null : (accent.lag.head + accent.beat * length) / ACCENT.fps);

/** How fast a firing is played under a feeling when its call asks for `speed` times its own. A call's speed is kept between a quarter and four. */
const played = (feel: AccentFeeling, speed = 1) => accentFeel(feel).speed * Math.min(4, Math.max(0.25, speed));

/** Seconds of preparation under a feeling: from the head's set-off to the start of its stroke. `speed` is the call's own. */
export function accentPrepare(name: AccentName, feel: AccentFeeling, speed = 1) {
  const accent = ACCENTS[name];
  return accent.stroke ? accent.stroke.at / played(feel, speed) / ACCENT.fps : 0;
}

/** Seconds from the start of the head's stroke to the main beat under a feeling. 0 for an accent with no beat. */
export function accentStroke(name: AccentName, feel: AccentFeeling, speed = 1) {
  const accent = ACCENTS[name];
  return accent.beat === null ? 0 : (accent.beat - (accent.stroke?.at ?? 0)) / played(feel, speed) / ACCENT.fps;
}

/** Seconds from firing an accent to the start of its head's stroke when its preparation is played: the head's wait, then the preparation. `speed` is the call's own. */
export function accentWindUp(name: AccentName, feel: AccentFeeling, speed = 1) {
  return ACCENTS[name].lag.head / ACCENT.fps + accentPrepare(name, feel, speed);
}

/** Seconds between firing an accent and its main beat under a feeling. A firing's own variation of up to a tenth of its length either way is not known ahead. */
export function accentLead(name: AccentName, feel: AccentFeeling, speed = 1) {
  return accentBeat(ACCENTS[name], 1 / played(feel, speed)) ?? 0;
}

/**
 * Fires an accent. `feel` is the feeling's place on the pad. It sets the
 * accent's size and speed (`accentFeel`). Each firing varies its size and length a
 * little. `random` as null leaves that out, for frames that must repeat.
 * `grand` makes the whole accent grander: the head and the body move that many
 * times as far, and the eyes by its square root. The library fires every accent at 1.
 * At 0 nothing fires and the answer is false.
 * Every number keeps its place and speed and is given new places to go to.
 * `skip` leaves out that many seconds of the accent's start. Each part still
 * waits its own frames, and what it would have done in the skipped time after
 * that is left out: each number goes straight to the place it had been sent to by then.
 * As "preparation" it leaves out exactly this firing's preparation, whatever length the firing has, and the
 * head goes into its stroke as soon as its own wait is over. The library fires every accent that way.
 * `options` is what the call sets for this firing: its size, its speed and its side.
 */
export function fireAccent(state: Accents, name: AccentName, feel: AccentFeeling, random: (() => number) | null = Math.random, grand = 1, skip: number | "preparation" = 0, options: AccentOptions = {}) {
  const asked = Math.max(0, options.size ?? 1);
  if (!(grand > 0) || !(asked > 0)) return false;
  const accent = ACCENTS[name];
  const vary = (spread: number) => (random ? 1 + spread * (2 * random() - 1) : 1);
  const felt = accentFeel(feel);
  const size = felt.size * asked * vary(ACCENT.sizeSpread);
  const length = vary(ACCENT.lengthSpread) / played(feel, options.speed);
  const left = skip === "preparation" ? ((accent.stroke?.at ?? 0) * length) / ACCENT.fps : skip;
  // An accent with a sideways move goes to the side asked for, or to the other side from the last one.
  let side = 1;
  if (Object.keys(accent.moves).some((channel) => SIDEWAYS.has(channel as Channel))) side = state.side = options.side ?? -state.side;
  let way = 1;
  if (accent.turns) {
    way = -(state.way[name] ?? -1);
    state.way[name] = way;
  }
  state.since = 0;
  /** Seconds after firing for a moment `frames` after a part that waits `lag` frames sets off, with the skipped time taken off after the wait. */
  const after = (lag: number, frames: number) => lag / ACCENT.fps + Math.max(0, (frames * length) / ACCENT.fps - left);
  // On its beat the accent sends a wave across the figure from the side the head moved from: from the crown down for a
  // stroke down, from the base up for a stroke up. An accent that takes over replaces the wave of the one before.
  const beat = accent.beat === null ? null : after(accent.lag.head, accent.beat);
  state.ripple =
    beat === null || !accent.stroke
      ? null
      : {
          from: after(accent.lag.head, accent.stroke.at),
          at: beat,
          up: -accent.stroke.way * way,
          across: accent.stroke.way === 0 ? side : 0,
          speed: 1 / length,
        };
  // The larger kinds are followed by a blink some of the time. A firing with no variation has none.
  state.blink = beat !== null && accent.blink && random && random() < accent.blink ? beat + (ACCENT.blinkAfter * length) / ACCENT.fps : null;
  for (const channel of CHANNELS) {
    const spring = state.springs[channel];
    if (channel === "squint") {
      // The eyes widen for a stroke up and narrow for a stroke down, by the share of full size the head's stroke goes.
      // A kind with wide eyes of its own, a kind that leans sideways and a kind with no stroke leave them alone.
      const stroke = accent.stroke;
      const reach = stroke ? Math.abs(accent.moves.nod?.find((moment) => moment.at === stroke.at)?.to ?? 0) : 0;
      if (!stroke || beat === null || stroke.way === 0 || accent.moves.wide || reach === 0) {
        spring.due = [{ time: 0, to: 0, hz: ACCENT.settle, damping: 1 }];
        continue;
      }
      spring.due = [
        { time: Math.max(0, after(accent.lag.head, stroke.at) - ACCENT.squintAhead), to: -stroke.way * way * reach * ACCENT.squint * size * Math.sqrt(grand), hz: ACCENT.squintHz / length, damping: ACCENT.squintDamping },
        { time: after(accent.lag.head, (accent.beat ?? 0) + ACCENT.squintHold), to: 0, hz: ACCENT.squintBack / length, damping: 1 },
      ];
      continue;
    }
    if (channel === "push") {
      // The colours get a short push on the accent's main frame.
      const at = beat;
      spring.due = at === null ? [{ time: 0, to: 0, hz: ACCENT.pushBack, damping: 1 }] : [{ time: at, to: size, hz: ACCENT.pushHz, damping: 1 }, { time: at + (ACCENT.pushFrames * length) / ACCENT.fps, to: 0, hz: ACCENT.pushBack, damping: 1 }];
      continue;
    }
    const moments = accent.moves[channel];
    // A number this accent does not move goes back to rest.
    if (!moments) {
      spring.due = [{ time: 0, to: 0, hz: ACCENT.settle, damping: 1 }];
      continue;
    }
    const part = PART[channel];
    const lag = part ? accent.lag[part] : 0;
    // The pause is a share and keeps its size. Everything else takes the firing's size.
    const more = part === "eyes" ? Math.sqrt(grand) : grand;
    const scale = ACCENT_FULL[channel] * (channel === "pause" ? 1 : size * (SIDEWAYS.has(channel) ? side : way) * more);
    // What was skipped is not played. The last place skipped is where the number goes as its part sets off.
    const played = moments.filter((_moment, index) => index === moments.length - 1 || (moments[index + 1].at * length) / ACCENT.fps > left);
    spring.due = played.map((moment) => ({
      time: after(lag, moment.at),
      to: moment.to * scale,
      hz: Math.min(ACCENT.fastest, (moment.hz ?? ACCENT.hz) / length),
      damping: moment.damping ?? 1,
    }));
  }
  for (const other of ACCENT_NAMES) state.waits[other] = Math.max(0, state.waits[other] - 1);
  state.waits[name] = accent.rest;
  return true;
}

/** Accents asked for ahead of their word that have yet to fire: each with the seconds left until it does. */
export type Waiting = { name: AccentName; options: AccentOptions; wait: number }[];

/**
 * Takes an accent asked for `lead` seconds ahead of its word, so that the head's stroke starts as the word does.
 * With room for the whole preparation it waits in `waiting` and fires later with all of it. With less room it fires
 * now and leaves out the part of the preparation that does not fit. With no lead, or one shorter than the head's own
 * wait, it fires now with no preparation.
 */
export function askAccent(state: Accents, waiting: Waiting, name: AccentName, feel: AccentFeeling, lead: number | undefined, options: AccentOptions = {}, random: (() => number) | null = Math.random) {
  if (!lead || !(lead > 0)) return void fireAccent(state, name, feel, random, 1, "preparation", options);
  const whole = accentWindUp(name, feel, options.speed);
  if (lead >= whole) return void waiting.push({ name, options, wait: lead - whole });
  fireAccent(state, name, feel, random, 1, Math.min(accentPrepare(name, feel, options.speed), whole - lead), options);
}

/** Moves the waiting accents on by `dt` seconds and fires the ones that are due. A frame's own lateness comes off the start of the accent. */
export function dueAccents(state: Accents, waiting: Waiting, feel: AccentFeeling, dt: number, random: (() => number) | null = Math.random) {
  for (let i = 0; i < waiting.length; i++) {
    const next = waiting[i];
    next.wait -= dt;
    if (next.wait > 0) continue;
    waiting.splice(i--, 1);
    fireAccent(state, next.name, feel, random, 1, -next.wait, next.options);
  }
}

/** The wave the accent in flight has yet to send: seconds until its beat, and whether the head's stroke has begun. Null for none. */
export function accentRipple(state: Accents) {
  const ripple = state.ripple;
  return ripple ? { wait: ripple.at - state.since, begun: state.since >= ripple.from, up: ripple.up, across: ripple.across, speed: ripple.speed } : null;
}
/** The wave has set off, or been given up. */
export function rippleDone(state: Accents) {
  state.ripple = null;
}

/** True once, when the blink that follows the accent in flight is due. */
export function accentBlink(state: Accents) {
  if (state.blink === null || state.since < state.blink) return false;
  state.blink = null;
  return true;
}

/**
 * Says how loud the voice is just now, 0 to 1, or null for a voice with no words. `amount` is how many times its full
 * size the voice's movement is shown at: the feeling's size, in the library. Call it each frame while
 * the figure speaks, and with 0 when it does not.
 */
export function voicing(state: Accents, level: number | null, amount: number) {
  state.voice.level = level === null ? null : Math.min(1, Math.max(0, level));
  state.voice.amount = Math.max(0, amount);
}

/** How loud a voice with no words is, `clock` seconds in: a bump for each syllable, in phrases with a breath between. */
export function babble(clock: number) {
  const { syllables, phrases, breaths } = VOICE.babble;
  let into = clock % (phrases.reduce((sum, phrase) => sum + phrase, 0) + breaths.reduce((sum, breath) => sum + breath, 0));
  let turn = 0;
  while (into >= phrases[turn] + breaths[turn]) into -= phrases[turn] + breaths[turn++];
  if (into >= phrases[turn]) return 0;
  const bump = 0.5 - 0.5 * Math.cos(2 * Math.PI * syllables * into);
  return (0.75 + 0.25 * Math.sin(1.7 * clock)) * (0.4 + 0.6 * bump);
}

/** Moves a follower towards `to` for `step` seconds. */
function follow(spring: Follower, to: number, hz: number, damping: number, step: number) {
  const w = 2 * Math.PI * hz;
  spring.speed = (spring.speed + w * w * (to - spring.value) * step) / (1 + 2 * damping * w * step);
  spring.value += spring.speed * step;
}

/** What the voice adds to the head just now: radians it dips and tips, and units it rises. */
function voiceHead(state: Accents) {
  const { head, phrase, tilt } = state.voice;
  return { nod: VOICE.nod * head.value, lift: VOICE.rise * phrase.value - VOICE.drop * head.value, roll: VOICE.roll * tilt.value };
}

/** Sends every number back to rest from where it is when the activity changes. */
export function calmAccents(state: Accents) {
  state.ripple = null;
  state.blink = null;
  state.voice.level = 0;
  for (const channel of CHANNELS) {
    const spring = state.springs[channel];
    if (!spring.due.length && spring.to === 0) continue;
    spring.due = [];
    spring.to = 0;
    spring.hz = ACCENT.settle;
    spring.damping = 1;
  }
}

/** Puts every number at rest at once. For a still. */
export function restAccents(state: Accents) {
  calmAccents(state);
  for (const channel of CHANNELS) state.springs[channel].value = state.springs[channel].speed = 0;
  state.trail.x = state.trail.y = state.trail.vx = state.trail.vy = 0;
  state.swell.value = state.swell.speed = 0;
  const voice = state.voice;
  for (const spring of [voice.quick, voice.head, voice.phrase, voice.tilt]) spring.value = spring.speed = 0;
  voice.quiet = VOICE.breath;
}

/** How far the head and body have travelled under the accent and the voice, down and across. A full-size move is about 1. */
export function accentTravel(state: Accents) {
  const now = state.springs;
  const voice = voiceHead(state);
  return {
    down: (FOLLOW.nod * (now.nod.value + voice.nod)) / ACCENT_FULL.nod - (FOLLOW.lift * (now.lift.value + voice.lift)) / ACCENT_FULL.lift + (FOLLOW.sag * now.sag.value) / ACCENT_FULL.sag,
    across: (FOLLOW.roll * (now.roll.value + voice.roll)) / ACCENT_FULL.roll + (FOLLOW.turn * now.turn.value) / ACCENT_FULL.turn + (FOLLOW.sway * now.sway.value) / ACCENT_FULL.sway,
  };
}

/** Moves every number on by `dt` seconds, in small equal steps. */
export function accenting(state: Accents, dt: number) {
  if (dt <= 0) return;
  const steps = Math.ceil(dt / ACCENT.step);
  const step = dt / steps;
  for (let i = 0; i < steps; i++) {
    state.since += step;
    for (const channel of CHANNELS) {
      const spring = state.springs[channel];
      while (spring.due.length && spring.due[0].time <= state.since) {
        const next = spring.due.shift() as Due;
        spring.to = next.to;
        spring.hz = next.hz;
        spring.damping = next.damping;
      }
      const w = 2 * Math.PI * spring.hz;
      // The damping is taken at the end of the step. Taken at the start, a fast spring shakes.
      spring.speed = (spring.speed + w * w * (spring.to - spring.value) * step) / (1 + 2 * spring.damping * w * step);
      spring.value += spring.speed * step;
    }
    // The voice. Its springs follow how loud it is, and a phrase that starts after a breath tips the head the other way.
    const voice = state.voice;
    voice.clock += step;
    const loud = voice.level === null ? babble(voice.clock) : voice.level;
    if (loud > 0) {
      if (voice.quiet >= VOICE.breath) voice.side = -voice.side;
      voice.quiet = 0;
    } else voice.quiet += step;
    const talking = voice.quiet < VOICE.breath ? voice.amount : 0;
    follow(voice.quick, loud * voice.amount, VOICE.hz, 1, step);
    follow(voice.head, loud * voice.amount, VOICE.headHz, VOICE.headDamping, step);
    follow(voice.phrase, talking, VOICE.phraseHz, 1, step);
    follow(voice.tilt, talking * voice.side, VOICE.phraseHz, 1, step);
    // The trail chases where the head and body have got to.
    const { down, across } = accentTravel(state);
    const trail = state.trail;
    const w = 2 * Math.PI * FOLLOW.hz;
    trail.vx = (trail.vx + w * w * (across - trail.x) * step) / (1 + 2 * FOLLOW.damping * w * step);
    trail.vy = (trail.vy + w * w * (down - trail.y) * step) / (1 + 2 * FOLLOW.damping * w * step);
    trail.x += trail.vx * step;
    trail.y += trail.vy * step;
    // The swell chases how far that is, whichever way.
    const swell = state.swell;
    swell.speed = (swell.speed + w * w * (Math.sqrt(down * down + across * across) - swell.value) * step) / (1 + 2 * FOLLOW.damping * w * step);
    swell.value += swell.speed * step;
  }
  // A spring only ever approaches rest. Close enough is put exactly there.
  for (const channel of CHANNELS) {
    const spring = state.springs[channel];
    const near = ACCENT.rest * ACCENT_FULL[channel];
    if (!spring.due.length && spring.to === 0 && Math.abs(spring.value) < near && Math.abs(spring.speed) < 10 * near) spring.value = spring.speed = 0;
  }
  // The voice too, once it is silent.
  const voice = state.voice;
  if (voice.level === 0 && voice.quiet >= VOICE.breath)
    for (const spring of [voice.quick, voice.head, voice.phrase, voice.tilt]) if (Math.abs(spring.value) < ACCENT.rest && Math.abs(spring.speed) < 10 * ACCENT.rest) spring.value = spring.speed = 0;
  // The trail too, once the head and body are at rest.
  const { down, across } = accentTravel(state);
  const trail = state.trail;
  if (down === 0 && across === 0 && Math.max(Math.abs(trail.x), Math.abs(trail.y)) < FOLLOW.rest && Math.max(Math.abs(trail.vx), Math.abs(trail.vy)) < 10 * FOLLOW.rest) trail.x = trail.y = trail.vx = trail.vy = 0;
  const swell = state.swell;
  if (down === 0 && across === 0 && Math.abs(swell.value) < FOLLOW.rest && Math.abs(swell.speed) < 10 * FOLLOW.rest) swell.value = swell.speed = 0;
}

/** What the trail does to the loose parts just now. With the trail at rest every number is 0. */
export type Layers = {
  /** Added to how far the colours have travelled across, up and round. */
  flowX: number;
  flowY: number;
  swirl: number;
  /** What the fine spikes' height is multiplied by. 1 at rest. */
  fur: number;
  /** How far the spikes that are up slide across and up, in ball radii. */
  slideX: number;
  slideY: number;
};
export const newLayers = (): Layers => ({ flowX: 0, flowY: 0, swirl: 0, fur: 1, slideX: 0, slideY: 0 });

/**
 * Writes the follow-through into `out`. The colour field slides the way the head went, late, and comes back:
 * the slide is an offset on the colours' travel and is never added into it.
 * The fine spikes stand taller while the head is away from rest and dip a little under their height as it settles,
 * and the ones the waves have raised slide the way the head went, as the colours do.
 */
export function accentLayers(state: Accents, out: Layers): Layers {
  const { x, y } = state.trail;
  // The most is kept by how far the trail is from rest, across and down together. One way alone, it is that way's own.
  const far = Math.hypot(x, y);
  const kept = (each: number, most: readonly [number, number]) => (far > 0 ? held(each * far, most) / far : each);
  const colour = kept(FOLLOW.colour, FOLLOW.colourMost);
  const front = kept(FOLLOW.front, FOLLOW.frontMost);
  // More travel up moves the colours up, and the trail counts down as positive.
  out.flowX = colour * x;
  out.flowY = -colour * y;
  out.swirl = FOLLOW.swirl * out.flowY;
  const swell = FOLLOW.fur * state.swell.value;
  // The voice stands them taller on each syllable.
  out.fur = (1 + held(swell, swell < 0 ? FOLLOW.furLeast : FOLLOW.furMost)) * (1 + VOICE.fur * Math.max(0, state.voice.quick.value));
  out.slideX = front * x;
  out.slideY = -front * y;
  return out;
}

/** The share of its own motion the figure has stopped, 0 to 1. */
export const accentPause = (state: Accents) => Math.min(1, Math.max(0, state.springs.pause.value));
/** How many times its speed is added to the colours' flow just now. */
export const accentPush = (state: Accents) => ACCENT.flowPush * Math.max(0, state.springs.push.value) + VOICE.push * Math.max(0, state.voice.quick.value);
/**
 * The head's turn to the side with the accent's on top, as a share of its full turn towards the pointer. `own` is the turn it has
 * from the pointer. The two together go no further than a fifth of a turn past a full one, or past `own` when that is further. With no accent it is `own` exactly.
 */
export function accentTurn(state: Accents, own: number) {
  const free = Math.max(1, Math.abs(own));
  return held(own + held(state.springs.turn.value, ACCENT.turnMost), [free, free + 0.2]);
}
/** How far the shoulders have shifted sideways, in units. */
export const accentSway = (state: Accents) => state.springs.sway.value;

/**
 * Keeps a number under `most`, either side of 0. Up to `free` it is returned as it is.
 * Past that the rest is eased in: the number never reaches `most` and never turns a corner. 0 gives 0.
 */
export function held(value: number, [free, most]: readonly [number, number]) {
  const size = Math.abs(value);
  return size <= free ? value : Math.sign(value) * (free + (most - free) * Math.tanh((size - free) / (most - free)));
}

/** Writes a feeling with the accent's offsets on top into `out`. At rest `out` is the feeling exactly. */
export function accented(feeling: Feeling, state: Accents, out: Feeling): Feeling {
  copyInto(feeling, out);
  const now = state.springs;
  const wide = held(now.wide.value, ACCENT.wideMost);
  const squint = held(now.squint.value, ACCENT.squintMost);
  const voice = voiceHead(state);
  out.nod += now.nod.value + voice.nod;
  out.lift += now.lift.value + voice.lift;
  out.roll += now.roll.value + voice.roll;
  out.gazeX += held(now.gazeX.value, ACCENT.gazeMost);
  out.gazeY += held(now.gazeY.value, ACCENT.gazeMost);
  out.eyeSize *= (1 + ACCENT.wideSize * wide) * (1 + ACCENT.squintSize * squint);
  out.eyeTall *= (1 + ACCENT.wideTall * wide) * (1 + ACCENT.squintTall * squint);
  out.lidTop += ACCENT.wideLids * wide;
  out.lidBottom += ACCENT.wideLids * wide;
  out.sag += now.sag.value - VOICE.shoulders * state.voice.phrase.value;
  out.lean += now.lean.value + VOICE.lean * state.voice.phrase.value;
  return out;
}
