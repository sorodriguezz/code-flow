// A visi: its state as one plain JSON object, and the calls that change it.
// Three channels. The resting mood holds. A feeling plays over it and can
// return to it. Activity is what it is doing, apart from how it feels.
// An accent, the voice's loudness and the length of a change of feeling are
// kept beside the state. They last one move or change many times a second. No React, no DOM.
import { ACCENT_NAMES, canAccent, type AccentAsk, type AccentName } from "./accents.ts";
import { ACTIVITY_NAMES, type Activity } from "./activities.ts";
import { feelingsWith, type Colours } from "./colours.ts";
import { SPIKINESS, WORK_WAIT } from "./data.ts";
import { EASED, type Feeling, type FeelingName } from "./feelings.ts";
import { PAD_POINTS, padFor } from "./pad.ts";
import { BODIES, type BodyName } from "./parts/bodies.ts";
import { FIGURES, allowed, type Character, type FigureName, type Pair } from "./parts/figure.ts";
import { HEADS, type HeadName } from "./parts/heads.ts";
import type { Pad } from "./types.ts";

export type Form = "figure" | "ball";

/** Everything about a visi, as JSON. It can cross a websocket or sit in a database. */
export type VisiState = {
  head: HeadName;
  body: BodyName;
  /** The feeling it rests in and returns to after a held feeling. */
  restingMood: Pad;
  /** The feeling playing over the resting mood, or null. `until` is when it returns to the resting mood, in milliseconds since 1970, or null to stay. */
  feeling: (Pad & { until: number | null }) | null;
  activity: Activity;
  form: Form;
  /** How tall the spikes stand on the figure and on the ball, 0 to 1. */
  spikiness: number;
};

/** A set of changes made as one. A part left out stays as it is. */
export type Preset = {
  /** The feeling to play over the resting mood: a name or a point. */
  feeling?: FeelingName | Pad;
  /** Seconds the feeling plays before it returns to the resting mood. It needs a feeling. */
  hold?: number;
  activity?: Activity;
  /** How tall the spikes stand, 0 to 1. */
  spikiness?: number;
  figure?: FigureName;
  head?: HeadName;
  body?: BodyName;
};

/** A figure, a head and a body, or a figure with `head` or `body` replacing that part of it. `Name` is the names of its presets. */
export type VisiOptions<Name extends string = never> = Character & {
  /** The feeling it rests in and returns to after a held feeling: a name or a point. Neutral when left out. */
  restingMood?: FeelingName | Pad;
  /** Working gathers the figure into the ball, once it has gone on for a moment. On when left out. */
  ballWhileWorking?: boolean;
  /** How tall the spikes stand, 0 to 1. */
  spikiness?: number;
  /** The head and eyes follow the pointer. On when left out. Off, they rest facing front. */
  followPointer?: boolean;
  /** Changes to the feelings' colours. A feeling's own colours come first, then the turn, then the tint. */
  colours?: Colours;
  /** Presets by name, for `load`. Each is checked when the visi is made. */
  presets?: Record<Name, Preset>;
};

export type VisiStore<Name extends string = never> = {
  /** The state as it is now. A new object after every change. */
  readonly state: VisiState;
  /** Calls `listener` after every change. Returns the call that stops it. */
  subscribe: (listener: () => void) => () => void;
  /**
   * Play a named feeling or a point. Pass null to return to the resting mood.
   */
  feel: (feeling: FeelingName | Pad | null, options?: {
    /** Seconds from this call until the return to the resting mood begins. */
    hold?: number;
    /** Seconds to ease into the feeling, from 0.2 to 2. Defaults to 0.7. */
    over?: number;
    /** Gradually quiet repeated bouncing, trembling and eye darts after the transition. Off by default. */
    settleMotion?: boolean;
  }) => void;
  /** Changes the feeling it rests in. */
  setRestingMood: (mood: FeelingName | Pad) => void;
  /** Each sets the activity. A call that sets the activity it already has is dropped. */
  idle: () => void;
  listen: () => void;
  think: () => void;
  speak: () => void;
  /** Running a tool or searching. The ball shows once it has lasted `WORK_WAIT` seconds. */
  work: () => void;
  /**
   * While speaking, ask for any accent or leave out the kind to let Visi pick.
   * While listening, ask for `soft-nod`, `tilt`, `shake` or `glance` by name.
   * Accents only show on the figure. Changing activity cancels pending accents.
   * Throws for an unknown kind or a wrong setting.
   */
  accent: (kind?: AccentName, settings?: AccentSettings) => void;
  /**
   * Says how loud the voice is just now, from 0 to 1. The app measures it and calls this as the sound plays. The figure moves with it on every word while speaking.
   * Null hands the voice back to the figure, which moves to a rhythm of its own while speaking. Every change of activity does the same.
   * It is not part of `state` and calls no listener.
   */
  voice: (level: number | null) => void;
  /** Switches between the figure and the ball by hand. */
  form: (form: Form) => void;
  /** Changes the character: a figure, a head, a body, or a figure with one part replaced. Parts left out stay. The feeling stays. Throws when the pair is not allowed. */
  character: (character: { figure?: FigureName; head?: HeadName; body?: BodyName }) => void;
  /** Changes how tall the spikes stand, 0 to 1. */
  setSpikiness: (spikiness: number) => void;
  /** Makes a set of changes as one change: a preset's name, an object of the same shape, or a whole state read from `state`. Throws for an unknown name or a wrong part. */
  load: (preset: Name | Preset | VisiState) => void;
};

/** What a call to `accent` may set for that one accent. `size` and `speed` multiply the accent's own, on top of the feeling's. At speed 2 it lasts half as long. `side` is the way a sideways move goes, from the viewer. Left out, each one goes the other way from the last. */
export type AccentSettings = {
  /** From 0 to 3. At 0 nothing shows. */
  size?: number;
  /** From 0.25 to 4. */
  speed?: number;
  side?: "left" | "right";
  /**
   * Seconds until the main movement starts, up to 2. The accent uses that time for its wind-up.
   * Leave it out to start the main movement at once.
   */
  lead?: number;
};
/** The largest an accent's `size` may be. */
const SIZE_MOST = 3;
/** The longest an accent's `lead` may be, in seconds. */
const LEAD_MOST = 2;
const SETTINGS = ["size", "speed", "side", "lead"];

/**
 * What the render loop reads about a visi that is not in its state. `live` is what lasts one move or changes many times
 * a second: the voice's loudness or null, the seconds the change of feeling under way takes, and who is told of each accent asked for.
 */
export type Made = {
  followPointer: boolean;
  feelings: Record<FeelingName, Feeling>;
  live: {
    voice: number | null;
    over: number;
    settleAt: number | null;
    turn: number;
    asked: Set<(ask: AccentAsk) => void>;
  };
};
const MADE = new WeakMap<object, Made>();
/** How a visi was made. Undefined for a plain object with a state. */
export const madeOf = (visi: object): Made | undefined => MADE.get(visi);

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** The head and body a character asks for. A part left out comes from the figure, then from `now`. Throws when a part is missing, a name is unknown or the pair is not allowed. */
function pairFor(asked: { figure?: FigureName; head?: HeadName; body?: BodyName }, now?: Pair): Pair {
  if (asked.figure !== undefined && !(asked.figure in FIGURES)) throw new Error(`visi: no figure named "${asked.figure}"`);
  const named = asked.figure === undefined ? undefined : FIGURES[asked.figure];
  const head = asked.head ?? named?.head ?? now?.head;
  const body = asked.body ?? named?.body ?? now?.body;
  if (head === undefined || body === undefined) throw new Error("visi: createVisi needs a figure, or a head and a body");
  if (!(head in HEADS)) throw new Error(`visi: no head named "${head}"`);
  if (!(body in BODIES)) throw new Error(`visi: no body named "${body}"`);
  if (!allowed(head, body)) throw new Error(`visi: ${clash(head, body)}`);
  return { head, body };
}

const clash = (head: string, body: string) => `the ${head} head cannot sit on the ${body} body: its neck is too wide to end inside that head`;
const own = (table: object, name: unknown): boolean => typeof name === "string" && Object.prototype.hasOwnProperty.call(table, name);
const shown = (value: unknown) => (typeof value === "string" ? `"${value}"` : String(value));

/** What `load` takes as an object: a preset's parts, and the parts only a whole state has. */
type Loadable = Omit<Preset, "feeling"> & { feeling?: FeelingName | Pad | (Pad & { until: number | null }) | null; restingMood?: FeelingName | Pad; form?: Form };
const PARTS = ["feeling", "hold", "activity", "spikiness", "figure", "head", "body", "restingMood", "form"];

/** Throws when a preset or a state cannot be loaded. `where` names it in the error. A head or a body given alone is checked against the other part when it is loaded. */
function check(asked: unknown, where: string): asserts asked is Loadable {
  if (asked === null || typeof asked !== "object" || Array.isArray(asked)) throw new Error(`visi: ${where} must be an object`);
  const wrong = (problem: string) => new Error(`visi: in ${where}, ${problem}`);
  const given = asked as Record<string, unknown>;
  for (const part of Object.keys(given)) if (!PARTS.includes(part)) throw wrong(`there is no part named "${part}"`);
  const feeling = (part: string, value: unknown) => {
    if (typeof value === "string") {
      if (!own(PAD_POINTS, value)) throw wrong(`no feeling named "${value}"`);
      return;
    }
    const point = value as Record<string, unknown> | null;
    const numbers = point !== null && typeof point === "object" && [point.pleasure, point.arousal, point.dominance].every((axis) => typeof axis === "number" && Number.isFinite(axis));
    if (!numbers) throw wrong(`${part} must be a feeling's name or a point in pleasure, arousal and dominance`);
    if (point.until !== undefined && point.until !== null && !(typeof point.until === "number" && Number.isFinite(point.until))) throw wrong(`${part}.until is ${shown(point.until)}. It must be a time in milliseconds or null`);
  };
  if (given.feeling !== undefined && given.feeling !== null) feeling("feeling", given.feeling);
  if (given.restingMood !== undefined) feeling("restingMood", given.restingMood);
  const { hold, activity, spikiness, form, figure, head, body } = given;
  if (hold !== undefined) {
    if (!(typeof hold === "number" && Number.isFinite(hold) && hold >= 0)) throw wrong(`hold is ${shown(hold)}. It must be a number of seconds, 0 or more`);
    if (given.feeling === undefined || given.feeling === null) throw wrong("hold needs a feeling to hold");
  }
  if (activity !== undefined && !(ACTIVITY_NAMES as readonly unknown[]).includes(activity)) throw wrong(`no activity named ${shown(activity)}`);
  if (spikiness !== undefined && !(typeof spikiness === "number" && Number.isFinite(spikiness))) throw wrong(`spikiness is ${shown(spikiness)}. It must be a number`);
  if (form !== undefined && form !== "figure" && form !== "ball") throw wrong(`no form named ${shown(form)}`);
  if (figure !== undefined && !own(FIGURES, figure)) throw wrong(`no figure named ${shown(figure)}`);
  if (head !== undefined && !own(HEADS, head)) throw wrong(`no head named ${shown(head)}`);
  if (body !== undefined && !own(BODIES, body)) throw wrong(`no body named ${shown(body)}`);
  const named = figure === undefined ? undefined : FIGURES[figure as FigureName];
  const pair = { head: (head ?? named?.head) as HeadName | undefined, body: (body ?? named?.body) as BodyName | undefined };
  if (pair.head !== undefined && pair.body !== undefined && !allowed(pair.head, pair.body)) throw wrong(clash(pair.head, pair.body));
}

/** The resting mood as a point. Neutral when it is left out. */
function restingFor(mood: FeelingName | Pad | undefined): Pad {
  return padFor(mood ?? "neutral");
}

export function createVisi<Name extends string = never>(options: VisiOptions<Name>): VisiStore<Name> {
  // A call from plain JavaScript can leave the options out.
  const pair = pairFor(options ?? {});
  const balls = options.ballWhileWorking ?? true;
  const feelings = feelingsWith(options.colours);
  const presets: Record<string, Loadable> = {};
  if (options.presets !== undefined) {
    if (options.presets === null || typeof options.presets !== "object" || Array.isArray(options.presets)) throw new Error("visi: presets must be an object of presets by name");
    for (const [name, preset] of Object.entries(options.presets)) {
      check(preset, `preset "${name}"`);
      presets[name] = { ...preset };
    }
  }
  let state: VisiState = {
    head: pair.head,
    body: pair.body,
    restingMood: restingFor(options?.restingMood),
    feeling: null,
    activity: "idle",
    form: "figure",
    spikiness: unit(options.spikiness ?? SPIKINESS),
  };
  const listeners = new Set<() => void>();
  let returning: ReturnType<typeof setTimeout> | null = null;
  const live: Made["live"] = { voice: null, over: EASED.over, settleAt: null, turn: 0, asked: new Set() };

  /** Makes a change. `over` is the seconds a change of feeling takes from here on. */
  const change = (next: Partial<VisiState>, over: number = EASED.over, settleMotion = false) => {
    // Track even a brief interruption between frames. Each canvas discards the previous turn's accents.
    if (next.activity !== undefined && next.activity !== state.activity) {
      live.voice = null;
      live.turn++;
    }
    // A resting mood only changes the visible feeling when nothing is playing over it.
    if (next.feeling !== undefined || (next.restingMood !== undefined && state.feeling === null)) {
      live.over = over;
      // A second view mounted later joins the same part of the gesture.
      live.settleAt = settleMotion && next.feeling ? Date.now() + over * 1000 : null;
    }
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  };
  let gathering: ReturnType<typeof setTimeout> | null = null;
  /** The change that sets an activity. It books the ball for working, and leaving working brings the figure back. */
  const acting = (activity: Activity): Partial<VisiState> => {
    if (gathering) clearTimeout(gathering);
    gathering = null;
    if (!balls) return { activity };
    if (activity === "working") {
      // The ball comes after a wait. A quick tool call would begin the melt and reverse it.
      if (state.form !== "ball") {
        gathering = setTimeout(() => {
          gathering = null;
          change({ form: "ball" });
        }, WORK_WAIT * 1000);
      }
      return { activity };
    }
    return { activity, form: state.activity === "working" ? "figure" : state.form };
  };
  const act = (activity: Activity) => {
    // A call that changes nothing is dropped. A stream can call `speak()` on every word, and the wait before the ball keeps running.
    if (activity !== state.activity) change(acting(activity));
  };
  /** The change that plays a feeling until a time, or for good when `until` is null. It books the return to the resting mood. A null feeling returns at once. */
  const playing = (feeling: FeelingName | Pad | null, until: number | null): Partial<VisiState> => {
    if (returning) clearTimeout(returning);
    returning = null;
    if (feeling === null) return { feeling: null };
    if (until !== null) {
      returning = setTimeout(() => {
        returning = null;
        change({ feeling: null });
      }, Math.max(0, until - Date.now()));
    }
    return { feeling: { ...padFor(feeling), until } };
  };

  const visi: VisiStore<Name> = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    feel(feeling, held) {
      const { hold, over, settleMotion } = held ?? {};
      if (over !== undefined && !(typeof over === "number" && Number.isFinite(over))) throw new Error(`visi: in feel(), over is ${shown(over)}. It must be a number of seconds`);
      if (settleMotion !== undefined && typeof settleMotion !== "boolean") throw new Error("visi: in feel(), settleMotion must be true or false");
      const duration = over === undefined ? EASED.over : Math.min(EASED.most, Math.max(EASED.least, over));
      change(playing(feeling, hold === undefined ? null : Date.now() + hold * 1000), duration, settleMotion);
    },
    setRestingMood(mood) {
      change({ restingMood: padFor(mood) });
    },
    idle: () => act("idle"),
    listen: () => act("listening"),
    think: () => act("thinking"),
    speak: () => act("speaking"),
    work: () => act("working"),
    accent(kind, settings) {
      if (kind !== undefined && !(ACCENT_NAMES as readonly unknown[]).includes(kind)) throw new Error(`visi: no accent named ${shown(kind)}. The accents are ${ACCENT_NAMES.join(", ")}`);
      const wrong = (problem: string) => new Error(`visi: in accent(), ${problem}`);
      if (settings !== undefined && (settings === null || typeof settings !== "object" || Array.isArray(settings))) throw wrong("the settings must be an object with any of size, speed, side and lead");
      const given = (settings ?? {}) as Record<string, unknown>;
      for (const part of Object.keys(given)) if (!SETTINGS.includes(part)) throw wrong(`there is no setting named "${part}". The settings are size, speed, side and lead`);
      const { size, speed, side, lead } = given;
      if (size !== undefined && !(typeof size === "number" && Number.isFinite(size) && size >= 0)) throw wrong(`size is ${shown(size)}. It must be a number, 0 or more`);
      if (speed !== undefined && !(typeof speed === "number" && Number.isFinite(speed) && speed > 0)) throw wrong(`speed is ${shown(speed)}. It must be a number above 0`);
      if (side !== undefined && side !== "left" && side !== "right") throw wrong(`side is ${shown(side)}. It must be "left" or "right"`);
      if (lead !== undefined && !(typeof lead === "number" && Number.isFinite(lead) && lead >= 0)) throw wrong(`lead is ${shown(lead)}. It must be a number of seconds, 0 or more`);
      if (state.form !== "figure" || !canAccent(state.activity, kind)) return;
      const ask: AccentAsk = { which: kind ?? "any", options: {} };
      if (size !== undefined) ask.options.size = Math.min(SIZE_MOST, size);
      if (speed !== undefined) ask.options.speed = speed;
      if (side !== undefined) ask.options.side = side === "left" ? -1 : 1;
      if (lead !== undefined) ask.lead = Math.min(LEAD_MOST, lead);
      for (const told of live.asked) told(ask);
    },
    voice(level) {
      if (level !== null && !(typeof level === "number" && Number.isFinite(level))) throw new Error(`visi: voice() was given ${shown(level)}. It takes a number from 0 to 1, or null`);
      live.voice = level === null ? null : unit(level);
    },
    form(form) {
      if (gathering) clearTimeout(gathering);
      gathering = null;
      change({ form });
    },
    character(character) {
      const { head, body } = pairFor(character, state);
      change({ head, body });
    },
    setSpikiness(spikiness) {
      change({ spikiness: unit(spikiness) });
    },
    load(preset) {
      let asked: Loadable;
      if (typeof preset === "string") {
        if (!own(presets, preset)) throw new Error(`visi: no preset named "${preset}"`);
        asked = presets[preset];
      } else {
        check(preset, "load()");
        asked = preset;
      }
      // A pair that is not allowed throws here, before anything changes.
      const next: Partial<VisiState> = pairFor(asked, state);
      if (asked.restingMood !== undefined) next.restingMood = padFor(asked.restingMood);
      if (asked.spikiness !== undefined) next.spikiness = unit(asked.spikiness);
      if (asked.feeling !== undefined) {
        const saved = asked.feeling !== null && typeof asked.feeling === "object" && "until" in asked.feeling ? (asked.feeling.until ?? null) : null;
        const until = asked.hold !== undefined ? Date.now() + asked.hold * 1000 : saved;
        // A saved feeling whose time has passed has returned to the resting mood.
        Object.assign(next, playing(until !== null && until <= Date.now() && asked.hold === undefined ? null : asked.feeling, until));
      }
      if (asked.form !== undefined) {
        // A form given is set as it is, as `form()` sets it, and no ball is booked.
        if (gathering) clearTimeout(gathering);
        gathering = null;
        next.form = asked.form;
        if (asked.activity !== undefined) next.activity = asked.activity;
      } else if (asked.activity !== undefined && asked.activity !== state.activity) Object.assign(next, acting(asked.activity));
      change(next);
    },
  };
  MADE.set(visi, { followPointer: options.followPointer ?? true, feelings, live });
  return visi;
}
