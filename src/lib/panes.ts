/**
 * Several apps in one window: how the room is shared out between them.
 *
 * Everything here is measured on the area the apps are drawn in, never on the monitor. A 49-inch
 * screen with the app in a small window has room for one; a laptop closed under a wide monitor may
 * have it for four. What does not fit waits, and comes back when the area grows.
 */

export const PANE_MODES = ["single", "columns", "rows", "mainSide", "mainBelow", "grid"] as const;
export type PaneMode = (typeof PANE_MODES)[number];

export const MAX_PANES = 4;
/** The smallest an app is still worked in. */
export const PANE_MIN_WIDTH = 560;
export const PANE_MIN_HEIGHT = 300;
/** The strip over each app: its name, its menu. */
export const PANE_HEADER = 32;
/** The border between two apps, which is what is dragged. */
export const PANE_GAP = 5;

export interface PaneRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A border that can be dragged. `index` is the cut it moves within its `track`. */
export interface PaneDivider {
  axis: "x" | "y";
  track: "main" | "rest" | "cols" | "rows";
  index: number;
  rect: PaneRect;
  /** The length its fractions are of. */
  span: number;
}

/**
 * Where the borders stand, as shares that add up to 1. One list per track and number of parts, so
 * three columns and two columns each remember their own.
 */
export type PaneShares = Record<string, number[]>;

export function shareKey(mode: PaneMode, track: PaneDivider["track"], parts: number): string {
  return `${mode}:${track}:${parts}`;
}

function sharesOf(shares: PaneShares, mode: PaneMode, track: PaneDivider["track"], parts: number): number[] {
  const kept = shares[shareKey(mode, track, parts)];
  if (kept?.length === parts && kept.every((n) => Number.isFinite(n) && n > 0)) {
    const sum = kept.reduce((a, b) => a + b, 0);
    return kept.map((n) => n / sum);
  }
  if (track === "main") return [0.6, 0.4];
  return Array.from({ length: parts }, () => 1 / parts);
}

/** Cuts `length` in parts of at least `min` where that is possible, `PANE_GAP` between them. */
function cut(length: number, shares: readonly number[], min: number): { at: number; size: number }[] {
  const room = Math.max(0, length - PANE_GAP * (shares.length - 1));
  const floor = Math.min(min, room / shares.length);
  const sizes = shares.map((share) => Math.max(floor, room * share));
  // What the floors took is given back by the ones above theirs.
  let extra = sizes.reduce((a, b) => a + b, 0) - room;
  while (extra > 0.5) {
    const givers = sizes.filter((size) => size > floor + 0.5).length;
    if (givers === 0) break;
    const each = extra / givers;
    for (let i = 0; i < sizes.length; i++) {
      if (sizes[i] <= floor + 0.5) continue;
      const given = Math.min(each, sizes[i] - floor);
      sizes[i] -= given;
      extra -= given;
    }
  }
  const out: { at: number; size: number }[] = [];
  let at = 0;
  for (let i = 0; i < sizes.length; i++) {
    const from = Math.round(at);
    at += sizes[i];
    const to = i === sizes.length - 1 ? length : Math.round(at);
    out.push({ at: from, size: Math.max(0, to - from) });
    at += PANE_GAP;
  }
  return out;
}

/** How many of `count` apps fit in the area under this arrangement — never less than one. */
export function fitCount(mode: PaneMode, count: number, width: number, height: number): number {
  const cols = (n: number) => n * PANE_MIN_WIDTH + (n - 1) * PANE_GAP <= width;
  const rows = (n: number) => n * PANE_MIN_HEIGHT + (n - 1) * PANE_GAP <= height;
  const fits = (n: number): boolean => {
    if (n <= 1) return true;
    switch (mode) {
      case "single":
        return false;
      case "columns":
        return cols(n);
      case "rows":
        return rows(n);
      case "mainSide":
        return cols(2) && rows(n - 1);
      case "mainBelow":
        return rows(2) && cols(n - 1);
      case "grid":
        return n === 2 ? cols(2) : cols(2) && rows(2);
    }
  };
  let n = Math.min(count, MAX_PANES);
  while (n > 1 && !fits(n)) n -= 1;
  return Math.max(1, n);
}

/**
 * The apps on screen, in order, and the ones waiting for room. The one being worked in is always
 * shown: when it would be left out it takes the place of the last that fits.
 */
export function visiblePanes(
  mode: PaneMode,
  keys: readonly string[],
  focused: string,
  width: number,
  height: number,
): { shown: string[]; waiting: string[] } {
  if (mode === "single" || keys.length < 2) return { shown: [focused], waiting: [] };
  const n = fitCount(mode, keys.length, width, height);
  const shown = keys.slice(0, n);
  if (!shown.includes(focused) && keys.includes(focused)) shown[n - 1] = focused;
  return { shown, waiting: keys.filter((key) => !shown.includes(key)) };
}

/** Each app's rectangle, in the order they were given, and the borders between them. */
export function layoutPanes(
  mode: PaneMode,
  count: number,
  width: number,
  height: number,
  shares: PaneShares,
): { rects: PaneRect[]; dividers: PaneDivider[] } {
  if (count <= 1 || mode === "single") return { rects: [{ x: 0, y: 0, w: width, h: height }], dividers: [] };

  const dividers: PaneDivider[] = [];
  const between = (
    axis: "x" | "y",
    track: PaneDivider["track"],
    parts: { at: number; size: number }[],
    across: { at: number; size: number },
    span: number,
  ) => {
    for (let index = 0; index < parts.length - 1; index++) {
      const at = parts[index].at + parts[index].size;
      dividers.push({
        axis,
        track,
        index,
        span,
        rect:
          axis === "x"
            ? { x: at, y: across.at, w: PANE_GAP, h: across.size }
            : { x: across.at, y: at, w: across.size, h: PANE_GAP },
      });
    }
  };
  const whole = { w: { at: 0, size: width }, h: { at: 0, size: height } };
  const cols = (track: PaneDivider["track"], parts: number, length = width) =>
    cut(length, sharesOf(shares, mode, track, parts), PANE_MIN_WIDTH);
  const rows = (track: PaneDivider["track"], parts: number) =>
    cut(height, sharesOf(shares, mode, track, parts), PANE_MIN_HEIGHT);

  if (mode === "columns" || (mode === "grid" && count === 2)) {
    const parts = cols("cols", count);
    between("x", "cols", parts, whole.h, width);
    return { rects: parts.map((p) => ({ x: p.at, y: 0, w: p.size, h: height })), dividers };
  }
  if (mode === "rows") {
    const parts = rows("rows", count);
    between("y", "rows", parts, whole.w, height);
    return { rects: parts.map((p) => ({ x: 0, y: p.at, w: width, h: p.size })), dividers };
  }
  if (mode === "mainSide") {
    const [main, side] = cols("main", 2);
    const rest = rows("rest", count - 1);
    between("x", "main", [main, side], whole.h, width);
    between("y", "rest", rest, side, height);
    return {
      rects: [{ x: main.at, y: 0, w: main.size, h: height }, ...rest.map((p) => ({ x: side.at, y: p.at, w: side.size, h: p.size }))],
      dividers,
    };
  }
  if (mode === "mainBelow") {
    const [main, below] = rows("main", 2);
    const rest = cols("rest", count - 1);
    between("y", "main", [main, below], whole.w, height);
    between("x", "rest", rest, below, width);
    return {
      rects: [{ x: 0, y: main.at, w: width, h: main.size }, ...rest.map((p) => ({ x: p.at, y: below.at, w: p.size, h: below.size }))],
      dividers,
    };
  }
  // Grid of three or four: two columns, and with three the last one takes its row whole.
  const [left, right] = cols("cols", 2);
  const [top, bottom] = rows("rows", 2);
  between("x", "cols", [left, right], count === 3 ? top : whole.h, width);
  between("y", "rows", [top, bottom], whole.w, height);
  const rects: PaneRect[] = [
    { x: left.at, y: top.at, w: left.size, h: top.size },
    { x: right.at, y: top.at, w: right.size, h: top.size },
  ];
  if (count === 3) rects.push({ x: 0, y: bottom.at, w: width, h: bottom.size });
  else {
    rects.push({ x: left.at, y: bottom.at, w: left.size, h: bottom.size });
    rects.push({ x: right.at, y: bottom.at, w: right.size, h: bottom.size });
  }
  return { rects, dividers };
}

/** The shares after dragging a border by `delta` pixels. Neither side goes under its smallest. */
export function dragDivider(
  shares: PaneShares,
  mode: PaneMode,
  divider: Pick<PaneDivider, "axis" | "track" | "index" | "span">,
  parts: number,
  delta: number,
): PaneShares {
  const now = sharesOf(shares, mode, divider.track, parts);
  const min = (divider.axis === "x" ? PANE_MIN_WIDTH : PANE_MIN_HEIGHT) / Math.max(1, divider.span);
  const { index } = divider;
  const both = now[index] + now[index + 1];
  const floor = Math.min(min, both / 2);
  const first = Math.min(both - floor, Math.max(floor, now[index] + delta / Math.max(1, divider.span)));
  const next = now.slice();
  next[index] = first;
  next[index + 1] = both - first;
  return { ...shares, [shareKey(mode, divider.track, parts)]: next };
}

/** How many parts a border's track is cut in, with `count` apps on screen. */
export function trackParts(track: PaneDivider["track"], mode: PaneMode, count: number): number {
  if (track === "main") return 2;
  if (track === "rest") return count - 1;
  return mode === "grid" && count > 2 ? 2 : count;
}

export interface SavedPanes {
  id: string;
  name: string;
  mode: PaneMode;
  keys: string[];
  shares: PaneShares;
}

/** The arrangements that come with the app. Names are translated where they are shown. */
export const PANE_PRESETS: { id: "code" | "data" | "review" | "design" | "team"; mode: PaneMode; keys: string[] }[] = [
  { id: "code", mode: "columns", keys: ["changes", "editor", "api:requests"] },
  { id: "data", mode: "columns", keys: ["api:requests", "api:database", "containers"] },
  { id: "review", mode: "columns", keys: ["stories", "changes", "reviewer"] },
  { id: "design", mode: "columns", keys: ["stories", "design", "editor"] },
  { id: "team", mode: "columns", keys: ["notes", "agents", "changes"] },
];

export const PANE_MAX_WIDTHS = [0, 2560, 3600] as const;

export interface PanesRecord {
  mode: PaneMode;
  keys: string[];
  shares: PaneShares;
  saved: SavedPanes[];
  maxWidth: number;
  terminalSide: boolean;
}

export const EMPTY_PANES: PanesRecord = { mode: "single", keys: [], shares: {}, saved: [], maxWidth: 0, terminalSide: false };

const isMode = (value: unknown): value is PaneMode => PANE_MODES.includes(value as PaneMode);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function readKeys(value: unknown, known: (key: string) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((key): key is string => typeof key === "string" && known(key)))].slice(0, MAX_PANES);
}

function readShares(value: unknown): PaneShares {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number[]] => Array.isArray(entry[1]) && entry[1].every((n) => typeof n === "number" && n > 0),
    ),
  );
}

/** What was stored, with anything unreadable or no longer existing left out. */
export function readPanes(raw: string | null | undefined, known: (key: string) => boolean): PanesRecord {
  let value: unknown;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  if (!isRecord(value)) return EMPTY_PANES;
  const keys = readKeys(value.keys, known);
  return {
    mode: isMode(value.mode) && keys.length > 1 ? value.mode : "single",
    keys,
    shares: readShares(value.shares),
    saved: (Array.isArray(value.saved) ? value.saved : []).flatMap((entry: unknown) => {
      if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.name !== "string" || !isMode(entry.mode)) return [];
      const saved = readKeys(entry.keys, known);
      return saved.length === 0 ? [] : [{ id: entry.id, name: entry.name, mode: entry.mode, keys: saved, shares: readShares(entry.shares) }];
    }),
    maxWidth: PANE_MAX_WIDTHS.includes(value.maxWidth as never) ? (value.maxWidth as number) : 0,
    terminalSide: value.terminalSide === true,
  };
}
