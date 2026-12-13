import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";

/**
 * How the floating notices look and move (Ajustes › Notificaciones › Apariencia): the toasts and the
 * bell's cards. Where they appear is `noticePositionStore`; this is everything else.
 *
 * The user builds the look piece by piece (2026-12-12: «la gracia es que el usuario arme las tarjetas
 * como él quiera»): surface, colour accent, icon, corners, size, width, shadow, hairline, title colour,
 * detail, time and the ×, each chosen apart. The seven looks of the first mockup are starting points
 * (`NOTICE_PRESETS`), and any set of pieces can be saved under a name. The toasts and the cards share
 * one set unless the user splits them.
 *
 * The default is what the app always drew — the goo card («Clásico») with its own «Desplegar»
 * motion, no timer line — so nobody's screen changes until they choose.
 */

export type NoticeShape = "goo" | "card";
export type NoticeSurface = "solid" | "glass" | "tint" | "inverse";
export type NoticeAccent = "none" | "stripe" | "border" | "glow";
export type NoticeIcon = "soft" | "solid" | "glyph" | "none";
export type NoticeRadius = "square" | "soft" | "round" | "xl" | "pill";
export type NoticeDensity = "compact" | "normal" | "roomy";
export type NoticeWidth = "narrow" | "normal" | "wide";
export type NoticeShadow = "none" | "soft" | "strong";
export type NoticeClose = "always" | "hover";

/** One notice's look, piece by piece. */
export interface NoticePieces {
  /** The goo card is a shape of its own: of the rest, only `titleTone` and `close` apply to it. */
  shape: NoticeShape;
  surface: NoticeSurface;
  accent: NoticeAccent;
  icon: NoticeIcon;
  radius: NoticeRadius;
  density: NoticeDensity;
  /** Cards only: a toast is as wide as its words. */
  width: NoticeWidth;
  shadow: NoticeShadow;
  border: boolean;
  /** The title in the notice's colour instead of the text's. */
  titleTone: boolean;
  /** Cards only: the line under the title. */
  detail: boolean;
  /** Cards only: when it arrived. */
  time: boolean;
  close: NoticeClose;
}

export type NoticePieceKey = keyof NoticePieces;

/** Every value each piece takes, in the order Settings offers them. */
export const PIECE_OPTIONS: { [K in NoticePieceKey]: readonly NoticePieces[K][] } = {
  shape: ["goo", "card"],
  surface: ["solid", "glass", "tint", "inverse"],
  accent: ["none", "stripe", "border", "glow"],
  icon: ["soft", "solid", "glyph", "none"],
  radius: ["square", "soft", "round", "xl", "pill"],
  density: ["compact", "normal", "roomy"],
  width: ["narrow", "normal", "wide"],
  shadow: ["none", "soft", "strong"],
  border: [true, false],
  titleTone: [false, true],
  detail: [true, false],
  time: [true, false],
  close: ["always", "hover"],
};

const CARD: NoticePieces = {
  shape: "card",
  surface: "solid",
  accent: "none",
  icon: "soft",
  radius: "round",
  density: "normal",
  width: "normal",
  shadow: "soft",
  border: true,
  titleTone: false,
  detail: true,
  time: true,
  close: "always",
};

export type NoticePresetId = "classic" | "card" | "stripe" | "glass" | "tone" | "inverse" | "compact";

/** The seven looks of the first mockup, now starting points. */
export const NOTICE_PRESETS: Record<NoticePresetId, NoticePieces> = {
  classic: { ...CARD, shape: "goo", titleTone: true, time: false, close: "hover" },
  card: { ...CARD },
  stripe: { ...CARD, accent: "stripe", icon: "glyph", radius: "square" },
  glass: { ...CARD, surface: "glass", radius: "xl" },
  tone: { ...CARD, surface: "tint", icon: "solid" },
  inverse: { ...CARD, surface: "inverse", radius: "xl", shadow: "strong" },
  compact: { ...CARD, icon: "glyph", radius: "soft", density: "compact", width: "narrow", detail: false },
};
export const NOTICE_PRESET_IDS = Object.keys(NOTICE_PRESETS) as NoticePresetId[];

export interface SavedNoticeStyle {
  id: string;
  name: string;
  pieces: NoticePieces;
}

export type NoticeMotion = "unfold" | "slide" | "side" | "fade" | "pop" | "spring" | "none";
export type NoticeSpeed = "calm" | "normal" | "fast";
export type NoticeGrouping = "list" | "deck";
export type NoticeKindKey = "cards" | "toasts";
/** The two levels that can wear pieces of their own: errors and warnings, and what waits on the user. */
export type NoticeLevelKey = "important" | "waiting";
/** What the builder is editing. */
export type NoticeTarget = NoticeKindKey | NoticeLevelKey;

export type NoticeDuration = "short" | "normal" | "long";
export type NoticePalette = "standard" | "colorblind" | "custom";
export type NoticeToneKey = "success" | "error" | "warning" | "info" | "action";
export type NoticeTextSize = "small" | "normal" | "large";
export type NoticeOffset = "near" | "normal" | "far";
export type NoticeGap = "tight" | "normal" | "loose";
export type NoticeClick = "go" | "dismiss" | "nothing";

export interface FocusSchedule {
  on: boolean;
  /** "HH:MM", local time. A range that crosses midnight («22:00 → 08:00») is the night between. */
  from: string;
  to: string;
}

export interface NoticeAppearance {
  /** The toasts use the cards' pieces. */
  linked: boolean;
  cards: NoticePieces;
  toasts: NoticePieces;
  /** The starting point the current pieces came from, named while they are «Personalizado». */
  basedOn: string;
  saved: SavedNoticeStyle[];
  motion: NoticeMotion;
  speed: NoticeSpeed;
  grouping: NoticeGrouping;
  /** A thin line along the bottom that shows how long the notice has left (not on the goo card). */
  progress: boolean;

  /* By importance (2026-12-12): errors and warnings, and what waits on the user, with pieces of their own. */
  byLevel: boolean;
  important: NoticePieces;
  waiting: NoticePieces;

  /* How long and how many. */
  duration: NoticeDuration;
  /** Errors stay until closed. */
  errorsSticky: boolean;
  /** Cards and toasts on screen at once, each kind: 1–5. */
  maxVisible: number;
  /** Identical toasts drawn as one with ×N. */
  groupRepeats: boolean;

  /* Colours: the theme's, a palette for colour blindness (blue/orange), or one per tone. */
  palette: NoticePalette;
  colors: Partial<Record<NoticeToneKey, string>>;

  /* Text and room. */
  textSize: NoticeTextSize;
  offset: NoticeOffset;
  gap: NoticeGap;

  /* What the hand does. */
  clickAction: NoticeClick;
  swipe: boolean;

  /* Presenting: titles only — no detail, no workspace — so a shared screen says no more than it must. */
  presentation: boolean;
  presentationWithFocus: boolean;
  focusSchedule: FocusSchedule;
}

export const NOTICE_MOTIONS: readonly NoticeMotion[] = ["unfold", "slide", "side", "fade", "pop", "spring", "none"];
export const NOTICE_SPEEDS: readonly NoticeSpeed[] = ["calm", "normal", "fast"];
export const NOTICE_GROUPINGS: readonly NoticeGrouping[] = ["list", "deck"];

export const NOTICE_DURATIONS: readonly NoticeDuration[] = ["short", "normal", "long"];
export const NOTICE_PALETTES: readonly NoticePalette[] = ["standard", "colorblind", "custom"];
export const NOTICE_TONES: readonly NoticeToneKey[] = ["success", "error", "warning", "info", "action"];
export const NOTICE_TEXT_SIZES: readonly NoticeTextSize[] = ["small", "normal", "large"];
export const NOTICE_OFFSETS: readonly NoticeOffset[] = ["near", "normal", "far"];
export const NOTICE_GAPS: readonly NoticeGap[] = ["tight", "normal", "loose"];
export const NOTICE_CLICKS: readonly NoticeClick[] = ["go", "dismiss", "nothing"];
export const MAX_VISIBLE_RANGE = { min: 1, max: 5 } as const;

/**
 * What the levels start from the first time they are split off: the cards' pieces (a built card when
 * the cards are the goo one, which has no accent to show), with a stripe for errors and a glow for
 * what waits — different at a glance, so the switch shows what it did.
 */
export function seedLevels(cards: NoticePieces): Pick<NoticeAppearance, "important" | "waiting"> {
  const base = cards.shape === "goo" ? NOTICE_PRESETS.card : cards;
  return { important: { ...base, accent: "stripe" }, waiting: { ...base, accent: "glow" } };
}

export const APPEARANCE_DEFAULTS: NoticeAppearance = {
  linked: true,
  cards: { ...NOTICE_PRESETS.classic },
  toasts: { ...NOTICE_PRESETS.classic },
  basedOn: "classic",
  saved: [],
  motion: "unfold",
  speed: "normal",
  grouping: "list",
  progress: false,
  byLevel: false,
  ...seedLevels(NOTICE_PRESETS.classic),
  duration: "normal",
  errorsSticky: false,
  maxVisible: 3,
  groupRepeats: true,
  palette: "standard",
  colors: {},
  textSize: "normal",
  offset: "normal",
  gap: "normal",
  clickAction: "go",
  swipe: false,
  presentation: false,
  presentationWithFocus: false,
  focusSchedule: { on: false, from: "22:00", to: "08:00" },
};

/** The fields kept in the one `notification_behavior` row. */
export const BEHAVIOR_FIELDS = [
  "duration",
  "errorsSticky",
  "maxVisible",
  "groupRepeats",
  "palette",
  "colors",
  "textSize",
  "offset",
  "gap",
  "clickAction",
  "swipe",
  "presentation",
  "presentationWithFocus",
  "focusSchedule",
] as const;
export type NoticeBehaviorField = (typeof BEHAVIOR_FIELDS)[number];
export type NoticeBehavior = Pick<NoticeAppearance, NoticeBehaviorField>;

/** Groups of settings that each have a «Restablecer». */
export const RESET_GROUPS = {
  style: ["linked", "cards", "toasts", "basedOn", "byLevel", "important", "waiting"],
  colors: ["palette", "colors"],
  text: ["textSize"],
  place: ["offset", "gap"],
  motion: ["motion", "speed"],
  timing: ["duration", "errorsSticky", "maxVisible"],
  stacking: ["grouping", "groupRepeats"],
  hand: ["clickAction", "swipe", "progress"],
  presenting: ["presentation", "presentationWithFocus", "focusSchedule"],
} as const satisfies Record<string, readonly (keyof NoticeAppearance)[]>;
export type NoticeResetGroup = keyof typeof RESET_GROUPS;

const KEYS = {
  style: "notification_style",
  saved: "notification_styles_saved",
  /** Read only: the single look the first version stored, carried into pieces. */
  legacyLook: "notification_look",
  motion: "notification_motion",
  speed: "notification_speed",
  grouping: "notification_grouping",
  progress: "notification_progress",
  behavior: "notification_behavior",
} as const;

/** How much longer or shorter than «Normal» each speed makes every motion. */
export const SPEED_FACTOR: Record<NoticeSpeed, number> = { calm: 1.6, normal: 1, fast: 0.6 };

/** The pieces a kind of notice draws with — and, by importance, those of its level when it has one. */
export function piecesFor(
  appearance: Pick<NoticeAppearance, "linked" | "cards" | "toasts"> & Partial<Pick<NoticeAppearance, "byLevel" | "important" | "waiting">>,
  kind: NoticeKindKey,
  tone?: string,
): NoticePieces {
  if (appearance.byLevel && tone) {
    if ((tone === "error" || tone === "warning") && appearance.important) return appearance.important;
    if (tone === "action" && kind === "cards" && appearance.waiting) return appearance.waiting;
  }
  return kind === "cards" || appearance.linked ? appearance.cards : appearance.toasts;
}

/** Which target a notice of this kind and tone is drawn from — what the builder dims around. */
export function targetOf(appearance: Pick<NoticeAppearance, "linked" | "byLevel">, kind: NoticeKindKey, tone: string): NoticeTarget {
  if (appearance.byLevel && (tone === "error" || tone === "warning")) return "important";
  if (appearance.byLevel && tone === "action" && kind === "cards") return "waiting";
  return appearance.linked ? "cards" : kind;
}

/** The pieces the builder edits for a target. */
export function piecesOfTarget(appearance: NoticeAppearance, target: NoticeTarget): NoticePieces {
  if (target === "important") return appearance.important;
  if (target === "waiting") return appearance.waiting;
  return piecesFor(appearance, target);
}

/** How long each notice stays, in ms, before the timer runs out; errors and warnings get longer. */
export const DURATION_MS: Record<NoticeDuration, { plain: number; serious: number }> = {
  short: { plain: 4000, serious: 6000 },
  normal: { plain: 6000, serious: 8000 },
  long: { plain: 10000, serious: 14000 },
};

/** How long a notice of this tone stays; `Infinity` for an error that waits to be closed. */
export function noticeDuration(appearance: Pick<NoticeAppearance, "duration" | "errorsSticky">, tone: string): number {
  if (tone === "error" && appearance.errorsSticky) return Infinity;
  const { plain, serious } = DURATION_MS[appearance.duration];
  return tone === "error" || tone === "warning" ? serious : plain;
}

/** The palette for colour blindness: Okabe–Ito's blue, vermillion and orange, told apart without red/green. */
export const COLORBLIND_COLORS: Partial<Record<NoticeToneKey, string>> = {
  success: "#3a8fd9",
  error: "#d55e00",
  warning: "#e69f00",
};

/** The colour each tone takes, when it is not the theme's. */
export function toneColors(appearance: Pick<NoticeAppearance, "palette" | "colors">): Partial<Record<NoticeToneKey, string>> {
  if (appearance.palette === "colorblind") return COLORBLIND_COLORS;
  if (appearance.palette === "custom") return appearance.colors;
  return {};
}

export const TEXT_SCALE: Record<NoticeTextSize, number> = { small: 0.92, normal: 1, large: 1.14 };
/** Added to the dock's distance from the edges. */
const OFFSET_PX: Record<NoticeOffset, number> = { near: -6, normal: 0, far: 20 };
const GAP_PX: Record<NoticeGap, number> = { tight: 6, normal: 12, loose: 20 };

/** The `--cf-toast-*` name the goo card reads a tone's colour from. */
const TOAST_VAR: Record<NoticeToneKey, string> = {
  success: "--cf-toast-success",
  error: "--cf-toast-danger",
  warning: "--cf-toast-warning",
  info: "--cf-toast-info",
  action: "--cf-toast-action",
};

/**
 * The colours, text size and room as CSS variables on the document: every notice — built, goo, the
 * bell's badges, the preview in Settings — reads them, so nothing has to be passed down.
 */
export function applyNoticeVariables(appearance: NoticeAppearance, root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement): void {
  if (!root) return;
  const colors = toneColors(appearance);
  for (const tone of NOTICE_TONES) {
    const color = colors[tone];
    if (color) {
      root.style.setProperty(`--cf-notice-c-${tone}`, color);
      root.style.setProperty(TOAST_VAR[tone], color);
    } else {
      root.style.removeProperty(`--cf-notice-c-${tone}`);
      root.style.removeProperty(TOAST_VAR[tone]);
    }
  }
  root.style.setProperty("--cf-notice-scale", String(TEXT_SCALE[appearance.textSize]));
  root.style.setProperty("--cf-notice-offset", `${OFFSET_PX[appearance.offset]}px`);
  root.style.setProperty("--cf-notice-stack-gap", `${GAP_PX[appearance.gap]}px`);
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const minutesOf = (time: string) => {
  const match = TIME.exec(time);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

/** Whether `now` falls in the schedule's range; one that crosses midnight is the night between. */
export function inFocusSchedule(schedule: FocusSchedule, now: Date): boolean {
  if (!schedule.on) return false;
  const from = minutesOf(schedule.from);
  const to = minutesOf(schedule.to);
  if (from === null || to === null || from === to) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/** Keeps every known behaviour field, each falling back on its own when stored wrong. */
export function sanitizeBehavior(raw: unknown): NoticeBehavior {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const d = APPEARANCE_DEFAULTS;
  const pick = <T,>(value: unknown, options: readonly T[], fallback: T): T => (options.includes(value as T) ? (value as T) : fallback);
  const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
  const colorsRaw = source.colors && typeof source.colors === "object" ? (source.colors as Record<string, unknown>) : {};
  const colors: Partial<Record<NoticeToneKey, string>> = {};
  for (const tone of NOTICE_TONES) {
    const value = colorsRaw[tone];
    if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) colors[tone] = value;
  }
  const scheduleRaw = source.focusSchedule && typeof source.focusSchedule === "object" ? (source.focusSchedule as Record<string, unknown>) : {};
  const max = Number(source.maxVisible);
  return {
    duration: pick(source.duration, NOTICE_DURATIONS, d.duration),
    errorsSticky: bool(source.errorsSticky, d.errorsSticky),
    maxVisible: Number.isInteger(max) && max >= MAX_VISIBLE_RANGE.min && max <= MAX_VISIBLE_RANGE.max ? max : d.maxVisible,
    groupRepeats: bool(source.groupRepeats, d.groupRepeats),
    palette: pick(source.palette, NOTICE_PALETTES, d.palette),
    colors,
    textSize: pick(source.textSize, NOTICE_TEXT_SIZES, d.textSize),
    offset: pick(source.offset, NOTICE_OFFSETS, d.offset),
    gap: pick(source.gap, NOTICE_GAPS, d.gap),
    clickAction: pick(source.clickAction, NOTICE_CLICKS, d.clickAction),
    swipe: bool(source.swipe, d.swipe),
    presentation: bool(source.presentation, d.presentation),
    presentationWithFocus: bool(source.presentationWithFocus, d.presentationWithFocus),
    focusSchedule: {
      on: bool(scheduleRaw.on, d.focusSchedule.on),
      from: typeof scheduleRaw.from === "string" && TIME.test(scheduleRaw.from) ? scheduleRaw.from : d.focusSchedule.from,
      to: typeof scheduleRaw.to === "string" && TIME.test(scheduleRaw.to) ? scheduleRaw.to : d.focusSchedule.to,
    },
  };
}

export function samePieces(a: NoticePieces, b: NoticePieces): boolean {
  return (Object.keys(PIECE_OPTIONS) as NoticePieceKey[]).every((key) => a[key] === b[key]);
}

/** Which starting point — built in or saved — these pieces are exactly, if any. */
export function matchStyle(pieces: NoticePieces, saved: readonly SavedNoticeStyle[]): string | null {
  const preset = NOTICE_PRESET_IDS.find((id) => samePieces(NOTICE_PRESETS[id], pieces));
  if (preset) return preset;
  return saved.find((style) => samePieces(style.pieces, pieces))?.id ?? null;
}

/** Keeps every known piece, each falling back on its own when stored wrong. */
export function sanitizePieces(raw: unknown, fallback: NoticePieces): NoticePieces {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...fallback } as Record<NoticePieceKey, unknown>;
  for (const key of Object.keys(PIECE_OPTIONS) as NoticePieceKey[]) {
    const value = source[key];
    if ((PIECE_OPTIONS[key] as readonly unknown[]).includes(value)) out[key] = value;
  }
  return out as unknown as NoticePieces;
}

const parseJson = (text: string | null | undefined): unknown => {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** Reads the stored rows back, falling back to the default for anything unknown. */
export function parseAppearance(stored: Record<string, string | null | undefined>): NoticeAppearance {
  const pick = <T extends string>(value: string | null | undefined, options: readonly T[], fallback: T): T =>
    options.includes(value as T) ? (value as T) : fallback;

  // Before pieces there was one look for both kinds: start from it.
  const legacy = stored[KEYS.legacyLook] as NoticePresetId | null | undefined;
  const legacyPieces = legacy && legacy in NOTICE_PRESETS ? NOTICE_PRESETS[legacy] : null;
  const base = legacyPieces ?? APPEARANCE_DEFAULTS.cards;

  const style = parseJson(stored[KEYS.style]) as Partial<Record<string, unknown>> | undefined;
  const cards = sanitizePieces(style?.cards, base);
  const linked = typeof style?.linked === "boolean" ? style.linked : true;
  const toasts = sanitizePieces(style?.toasts, cards);
  const basedOn = typeof style?.basedOn === "string" ? style.basedOn : legacy && legacyPieces ? legacy : APPEARANCE_DEFAULTS.basedOn;
  const byLevel = typeof style?.byLevel === "boolean" ? style.byLevel : false;
  const seeded = seedLevels(cards);
  const important = sanitizePieces(style?.important, seeded.important);
  const waiting = sanitizePieces(style?.waiting, seeded.waiting);

  const savedRaw = parseJson(stored[KEYS.saved]);
  const saved: SavedNoticeStyle[] = Array.isArray(savedRaw)
    ? savedRaw.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const { id, name, pieces } = entry as Record<string, unknown>;
        if (typeof id !== "string" || typeof name !== "string" || !name.trim()) return [];
        return [{ id, name: name.slice(0, 40), pieces: sanitizePieces(pieces, CARD) }];
      })
    : [];

  const progress = stored[KEYS.progress];
  return {
    ...sanitizeBehavior(parseJson(stored[KEYS.behavior])),
    linked,
    cards,
    toasts,
    basedOn,
    byLevel,
    important,
    waiting,
    saved,
    motion: pick(stored[KEYS.motion], NOTICE_MOTIONS, APPEARANCE_DEFAULTS.motion),
    speed: pick(stored[KEYS.speed], NOTICE_SPEEDS, APPEARANCE_DEFAULTS.speed),
    grouping: pick(stored[KEYS.grouping], NOTICE_GROUPINGS, APPEARANCE_DEFAULTS.grouping),
    progress: progress === "true" ? true : progress === "false" ? false : APPEARANCE_DEFAULTS.progress,
  };
}

/* ------------------------------- Share a look ------------------------------- */

const CODE_PREFIX = "CFAVISOS1:";

/** The look as one line of text: a prefix, then the JSON in base64 (names may be any language). */
export function encodeStyleCode(look: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(look));
  let binary = "";
  bytes.forEach((byte) => (binary += String.fromCharCode(byte)));
  return CODE_PREFIX + btoa(binary);
}

interface DecodedLook {
  look: Pick<NoticeAppearance, "linked" | "cards" | "toasts" | "byLevel" | "important" | "waiting">;
  cards: NoticePieces;
  saved: { name: string; pieces: NoticePieces }[];
}

/** Reads a pasted code back, or null when it is not one (or broken). Unknown pieces fall back one by one. */
export function decodeStyleCode(code: string): DecodedLook | null {
  const text = code.trim();
  if (!text.startsWith(CODE_PREFIX)) return null;
  let raw: unknown;
  try {
    const binary = atob(text.slice(CODE_PREFIX.length));
    raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const cards = sanitizePieces(source.cards, APPEARANCE_DEFAULTS.cards);
  const seeded = seedLevels(cards);
  const saved = Array.isArray(source.saved)
    ? source.saved.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const { name, pieces } = entry as Record<string, unknown>;
        if (typeof name !== "string" || !name.trim()) return [];
        return [{ name: name.trim().slice(0, 40), pieces: sanitizePieces(pieces, CARD) }];
      })
    : [];
  return {
    cards,
    saved,
    look: {
      linked: typeof source.linked === "boolean" ? source.linked : true,
      cards,
      toasts: sanitizePieces(source.toasts, cards),
      byLevel: source.byLevel === true,
      important: sanitizePieces(source.important, seeded.important),
      waiting: sanitizePieces(source.waiting, seeded.waiting),
    },
  };
}

interface NoticeAppearanceState extends NoticeAppearance {
  init: () => Promise<void>;
  /** Motion, speed, grouping, the timer line. */
  set: (change: Partial<Pick<NoticeAppearance, "motion" | "speed" | "grouping" | "progress">>) => Promise<void>;
  /** The pieces of one target (both kinds while linked), and where they came from when a starting point. */
  setPieces: (target: NoticeTarget, pieces: NoticePieces, basedOn?: string) => Promise<void>;
  setLinked: (linked: boolean) => Promise<void>;
  setByLevel: (byLevel: boolean) => Promise<void>;
  saveStyle: (name: string, pieces: NoticePieces) => Promise<SavedNoticeStyle>;
  deleteStyle: (id: string) => Promise<void>;
  setBehavior: (change: Partial<NoticeBehavior>) => Promise<void>;
  /** Back to the defaults for one group of settings; the saved styles are kept. */
  reset: (group: NoticeResetGroup) => Promise<void>;
  /** The look as a code to paste into another CodeFlow. */
  exportCode: () => string;
  /** Applies a pasted code: its styles join the saved ones, and its look becomes the current one. */
  importCode: (code: string) => Promise<{ ok: true; added: number } | { ok: false }>;
}

export const useNoticeAppearanceStore = create<NoticeAppearanceState>((set, get) => {
  const persistStyle = () => {
    const { linked, cards, toasts, basedOn, byLevel, important, waiting } = get();
    return setSetting(KEYS.style, JSON.stringify({ linked, cards, toasts, basedOn, byLevel, important, waiting }));
  };
  const persistBehavior = () => {
    const state = get();
    const behavior = Object.fromEntries(BEHAVIOR_FIELDS.map((key) => [key, state[key]]));
    return setSetting(KEYS.behavior, JSON.stringify(behavior));
  };
  return {
    ...APPEARANCE_DEFAULTS,
    init: async () => {
      let stored: Record<string, string | null> = {};
      try {
        stored = (await getSettings(Object.values(KEYS))) as Record<string, string | null>;
      } catch {
        // No backend (a test, a probe page): the defaults stand.
      }
      set(parseAppearance(stored ?? {}));
    },
    set: async (change) => {
      set(change);
      await Promise.all(
        (Object.entries(change) as [keyof typeof change, string | boolean][]).map(([key, value]) =>
          setSetting(KEYS[key], String(value)),
        ),
      );
    },
    setPieces: async (target, pieces, basedOn) => {
      if (target === "important" || target === "waiting") {
        set({ [target]: pieces });
      } else {
        const { linked } = get();
        set({
          ...(linked ? { cards: pieces, toasts: pieces } : target === "cards" ? { cards: pieces } : { toasts: pieces }),
          ...(basedOn ? { basedOn } : {}),
        });
      }
      await persistStyle();
    },
    setByLevel: async (byLevel) => {
      set({ byLevel });
      await persistStyle();
    },
    setBehavior: async (change) => {
      set(change);
      await persistBehavior();
    },
    reset: async (group) => {
      const keys = RESET_GROUPS[group] as readonly (keyof NoticeAppearance)[];
      const defaults = Object.fromEntries(keys.map((key) => [key, APPEARANCE_DEFAULTS[key]])) as Partial<NoticeAppearance>;
      // The levels start again from the cards as they now are.
      if (group === "style") Object.assign(defaults, seedLevels(APPEARANCE_DEFAULTS.cards));
      set(defaults);
      const loose = keys.filter((key) => key in KEYS) as (keyof typeof KEYS)[];
      await Promise.all([
        persistStyle(),
        persistBehavior(),
        ...loose.map((key) => setSetting(KEYS[key], String(APPEARANCE_DEFAULTS[key as keyof NoticeAppearance]))),
      ]);
    },
    exportCode: () => {
      const { linked, cards, toasts, byLevel, important, waiting, saved } = get();
      return encodeStyleCode({ linked, cards, toasts, byLevel, important, waiting, saved: saved.map(({ name, pieces }) => ({ name, pieces })) });
    },
    importCode: async (code) => {
      const parsed = decodeStyleCode(code);
      if (!parsed) return { ok: false };
      const known = get().saved;
      const fresh = parsed.saved
        .filter((style) => !known.some((mine) => samePieces(mine.pieces, style.pieces)))
        .map((style, index) => ({ id: `mine-${(Date.now() + index).toString(36)}`, name: style.name, pieces: style.pieces }));
      const basedOn = matchStyle(parsed.cards, [...known, ...fresh]) ?? get().basedOn;
      set({ ...parsed.look, saved: [...known, ...fresh], basedOn });
      await Promise.all([setSetting(KEYS.saved, JSON.stringify(get().saved)), persistStyle()]);
      return { ok: true, added: fresh.length };
    },
    setLinked: async (linked) => {
      // Linking again: the toasts take the cards' pieces, which is what the user was looking at.
      set(linked ? { linked, toasts: get().cards } : { linked });
      await persistStyle();
    },
    saveStyle: async (name, pieces) => {
      const style: SavedNoticeStyle = { id: `mine-${Date.now().toString(36)}`, name: name.trim().slice(0, 40), pieces };
      set({ saved: [...get().saved, style], basedOn: style.id });
      await Promise.all([setSetting(KEYS.saved, JSON.stringify(get().saved)), persistStyle()]);
      return style;
    },
    deleteStyle: async (id) => {
      set({ saved: get().saved.filter((style) => style.id !== id) });
      await setSetting(KEYS.saved, JSON.stringify(get().saved));
    },
  };
});

void useNoticeAppearanceStore.getState().init();
applyNoticeVariables(useNoticeAppearanceStore.getState());
useNoticeAppearanceStore.subscribe((state) => applyNoticeVariables(state));
// Chosen in the main window's Settings; a repository window follows. See `lib/settingsSync`.
watchSettings(Object.values(KEYS), () => useNoticeAppearanceStore.getState().init());
