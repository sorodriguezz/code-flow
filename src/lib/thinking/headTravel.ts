/**
 * Where the travelling head goes: the choices and the jump, without the page (`traveller.ts` moves it).
 *
 * One follows the user over every window. Each window tells the others what it has, and all of them come to the same answer
 * from the same facts, so no window has to be in charge.
 */

/** A question calls it for this long; an answer may take hours. */
export const ASK_MS = 20_000;
/** Nobody has touched the app for this long: it goes round the jobs. */
export const AWAY_MS = 45_000;
export const TOUR_MS = 8_000;
/** Between jumps, unless the user does something. */
export const STAY_MS = 1_200;

/** What a place is worth: the job itself, what stands for it (a tab, a workspace), the status bar's count. */
export const RANK = { work: 3, perch: 2, status: 1 } as const;
export type SeatRank = keyof typeof RANK;

export interface WindowSummary {
  label: string;
  /** On screen: neither hidden nor minimised. */
  shown: boolean;
  /** The best place it has in sight; 0 for none. */
  rank: number;
  /** When a question in sight was put; 0 for none. */
  askAt: number;
  /** The last time somebody worked in it: a click or a key. */
  usedAt: number;
  /** The last time the pointer moved over it, too. */
  seenAt: number;
  /** The jobs in sight. */
  jobs: number;
  /** The jobs it has, in sight or not. */
  busy: number;
  /** On the screen. */
  box: { x: number; y: number; w: number; h: number };
}

const by = <T>(list: T[], ...keys: ((item: T) => number | string)[]): T | undefined =>
  [...list].sort((a, b) => {
    for (const key of keys) {
      const x = key(a);
      const y = key(b);
      if (x !== y) return x > y ? -1 : 1;
    }
    return 0;
  })[0];

export interface Whereabouts {
  /** `null`: at home, on the rail. */
  label: string | null;
  /** Going round the jobs: which one of that window's. */
  turn: number | null;
}

export function chooseWindow(windows: readonly WindowSummary[], now: number): Whereabouts {
  const open = windows.filter((w) => w.shown && w.rank > 0);
  const asking = by(open.filter((w) => w.askAt && now - w.askAt < ASK_MS), (w) => w.askAt, (w) => w.label);
  if (asking) return { label: asking.label, turn: null };
  const seen = Math.max(0, ...windows.map((w) => w.seenAt));
  const jobs = open.reduce((n, w) => n + w.jobs, 0);
  if (jobs > 1 && now - seen > AWAY_MS) {
    let turn = Math.floor(now / TOUR_MS) % jobs;
    for (const w of [...open].sort((a, b) => (a.label < b.label ? -1 : 1))) {
      if (turn < w.jobs) return { label: w.label, turn };
      turn -= w.jobs;
    }
  }
  return { label: by(open, (w) => w.rank, (w) => w.usedAt, (w) => w.label)?.label ?? null, turn: null };
}

export interface SeatFacts {
  rank: number;
  askAt: number;
  /** How far up from the last thing touched the two meet: 0 is inside it. */
  distance: number;
  /** It is there now. */
  current: boolean;
  born: number;
}

/** Of a window's places in sight: the question, then the job, nearest to what the user last touched. */
export function chooseSeat<T extends SeatFacts>(seats: readonly T[], now: number): T | undefined {
  const asking = by(seats.filter((s) => s.askAt && now - s.askAt < ASK_MS), (s) => s.askAt);
  return asking ?? by([...seats], (s) => s.rank, (s) => -s.distance, (s) => Number(s.current), (s) => s.born);
}

export interface Point {
  x: number;
  y: number;
}
export interface Spot extends Point {
  /** The size of the place, in CSS pixels. */
  px: number;
}

const SQUAT_MS = 140;
const LAND_MS = 240;
const MARGIN = 14;

/** Just past the edge of a `w` × `h` window, going from `a` toward `b`. */
export function pastEdge(a: Point, b: Point, w: number, h: number, by = 26): Point {
  const dx = b.x - a.x || 0.01;
  const dy = b.y - a.y || 0.01;
  const k = Math.max(0, Math.min(dx > 0 ? (w - a.x) / dx : -a.x / dx, dy > 0 ? (h - a.y) / dy : -a.y / dy));
  const far = Math.hypot(dx, dy);
  return { x: a.x + dx * k + (dx / far) * by, y: a.y + dy * k + (dy / far) * by };
}

export interface JumpFrame extends Spot {
  /** Its height, 1 as it is: under it squatting and landing, over it in the air. */
  tall: number;
  over: boolean;
}

/** The jump `ms` milliseconds in: a squat, an arc and a landing. `through`: one end is past the edge of the window, so it does not slow down there. */
export function jumpAt(ms: number, from: Spot, to: Spot, through: "in" | "out" | null = null): JumpFrame {
  const squat = through === "in" ? 0 : SQUAT_MS;
  const far = Math.hypot(to.x - from.x, to.y - from.y);
  const fly = through ? 320 : Math.min(680, 320 + far * 0.5);
  if (ms < squat) return { ...from, tall: 1 - 0.24 * Math.sin(((ms / squat) * Math.PI) / 2), over: false };
  const q = (ms - squat) / fly;
  if (q < 1) {
    const high = Math.max(6, Math.min(through ? 26 : Math.min(84, 22 + far * 0.2), Math.min(from.y, to.y) - MARGIN));
    const along = through ? q : 0.5 - Math.cos(Math.PI * q) / 2;
    return {
      x: from.x + (to.x - from.x) * along,
      y: from.y + (to.y - from.y) * along - high * 4 * q * (1 - q),
      px: from.px + (to.px - from.px) * q,
      tall: 1 + 0.18 * Math.cos(Math.PI * q) ** 2,
      over: false,
    };
  }
  if (through === "out") return { ...to, tall: 1, over: true };
  const land = (ms - squat - fly) / LAND_MS;
  return land >= 1 ? { ...to, tall: 1, over: true } : { ...to, tall: 1 - 0.22 * Math.sin(Math.PI * land) * (1 - land * 0.4), over: false };
}
