import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { isMainWindow } from "../lib/windowIdentity";

/**
 * «Pósits»: sticky notes over the whole app, opened from the title bar or ⌥⌘P and put away again.
 *
 * Deliberately the smallest thing it can be. No settings, no formatting, no folders: plain text on
 * coloured paper, laid out by hand. Two rules shape where this lives:
 *
 * - **The main window only.** The overlay is mounted by `App`, and `toggle` refuses anywhere else.
 * - **Nothing the models can read.** The notes are worked on from this window's `localStorage`: not
 *   in the settings table (the chat's app gateway can read any key there with `get_setting`), not in
 *   a repository, not in any context the AI is handed.
 *
 * Each write is also mirrored to a table of its own (`postits.rs`), blocked from the chat's
 * `app_call` and from the phone, only so the notes travel with the backup (2026-12-12): a restored
 * or new computer arrived without them. At startup the database's copy wins when they differ —
 * that is a restore having happened — and a board that was never mirrored is mirrored then.
 */

export interface Postit {
  id: string;
  /**
   * Where it is, as a share of the window rather than in pixels, so the board follows the window: the
   * main window resizes, and a layout kept in pixels would leave notes stranded past the right edge
   * of a smaller one. `fx` is the note's horizontal centre over the window's width, `fy` its top edge
   * over the window's height — see `layoutPostit` for how that becomes a place on screen.
   */
  fx: number;
  fy: number;
  /** Its size in CSS px — notes keep their size; only where they sit follows the window. */
  w: number;
  h: number;
  /** Index into the overlay's palette. */
  color: number;
  text: string;
  /** Stacking order: the last one touched is on top. */
  z: number;
}

/** How many colours the overlay draws; a note's `color` is always below this. */
export const POSTIT_COLORS = 7;
export const POSTIT_SIZE = { w: 240, h: 200 };
export const POSTIT_MIN = { w: 180, h: 120 };
export const POSTIT_MAX = { w: 640, h: 640 };
/** The gap a note keeps from the window's edges. */
const EDGE = 8;

export const POSTITS_STORAGE_KEY = "cf.postits.v1";
const WRITE_DELAY_MS = 400;

interface Stored {
  notes: Postit[];
  colorSeq: number;
}

const finite = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const between = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** What was stored, or nothing for anything that is not it. Never throws. */
export function parsePostits(raw: string | null | undefined): Stored {
  if (!raw) return { notes: [], colorSeq: 0 };
  try {
    const value = JSON.parse(raw) as { notes?: unknown; colorSeq?: unknown } | null;
    if (!value || typeof value !== "object" || !Array.isArray(value.notes)) return { notes: [], colorSeq: 0 };
    const seen = new Set<string>();
    const notes: Postit[] = [];
    for (const entry of value.notes as unknown[]) {
      if (!entry || typeof entry !== "object") continue;
      const n = entry as Record<string, unknown>;
      if (typeof n.id !== "string" || !n.id || seen.has(n.id)) continue;
      seen.add(n.id);
      notes.push({
        id: n.id,
        fx: between(finite(n.fx, 0.5), 0, 1),
        fy: between(finite(n.fy, 0.2), 0, 1),
        w: Math.round(between(finite(n.w, POSTIT_SIZE.w), POSTIT_MIN.w, POSTIT_MAX.w)),
        h: Math.round(between(finite(n.h, POSTIT_SIZE.h), POSTIT_MIN.h, POSTIT_MAX.h)),
        color: ((Math.trunc(finite(n.color, 0)) % POSTIT_COLORS) + POSTIT_COLORS) % POSTIT_COLORS,
        text: typeof n.text === "string" ? n.text : "",
        z: Math.trunc(finite(n.z, notes.length + 1)),
      });
    }
    return { notes, colorSeq: Math.max(0, Math.trunc(finite(value.colorSeq, notes.length))) };
  } catch {
    return { notes: [], colorSeq: 0 };
  }
}

/**
 * Where a note is drawn in a window of `vw`×`vh`, in px: its share of the window turned back into a
 * place, then held inside the window. A note bigger than the window is drawn smaller (its stored size
 * is kept, so it is whole again in a bigger window). Nothing here is written back: shrinking the
 * window and growing it again puts every note exactly where it was.
 */
export function layoutPostit(
  note: Pick<Postit, "fx" | "fy" | "w" | "h">,
  vw: number,
  vh: number,
): { x: number; y: number; w: number; h: number } {
  const w = Math.max(POSTIT_MIN.w, Math.min(note.w, vw - EDGE * 2));
  const h = Math.max(POSTIT_MIN.h, Math.min(note.h, vh - EDGE * 2));
  return {
    x: Math.round(between(note.fx * vw - w / 2, EDGE, Math.max(EDGE, vw - w - EDGE))),
    y: Math.round(between(note.fy * vh, EDGE, Math.max(EDGE, vh - h - EDGE))),
    w,
    h,
  };
}

/** The share of the window a note drawn at `x`,`y` (px) and `w` wide stands for — `layoutPostit`'s inverse. */
export function toShare(x: number, y: number, w: number, vw: number, vh: number): { fx: number; fy: number } {
  return {
    fx: between((x + w / 2) / Math.max(1, vw), 0, 1),
    fy: between(y / Math.max(1, vh), 0, 1),
  };
}

/**
 * Where a new note goes. At the pointer when there is one (a double-click on the empty board: the
 * grab strip lands under the pointer), else near the middle of the window, each next one stepped down
 * and right so a run of ⌘N never stacks them exactly on top of each other.
 */
export function placeNew(count: number, vw: number, vh: number, at?: { x: number; y: number }): { fx: number; fy: number } {
  const { w, h } = POSTIT_SIZE;
  const step = count % 6;
  const x = at ? at.x - w / 2 : vw / 2 - w / 2 + (step - 2.5) * 28;
  const y = at ? at.y - 16 : Math.max(96, vh / 2 - h / 2 - 60) + (step - 2.5) * 28;
  return toShare(
    between(x, EDGE, Math.max(EDGE, vw - w - EDGE)),
    between(y, EDGE, Math.max(EDGE, vh - h - EDGE)),
    w,
    vw,
    vh,
  );
}

function readStored(): Stored {
  try {
    return parsePostits(typeof localStorage === "undefined" ? null : localStorage.getItem(POSTITS_STORAGE_KEY));
  } catch {
    return { notes: [], colorSeq: 0 };
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;

const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The backup's copy. Fire and forget: the board works from `localStorage` whatever this answers. */
function mirror(json: string) {
  if (!inTauri() || !isMainWindow()) return;
  invoke("postits_save", { data: json }).catch(() => {});
}

function write(state: Stored) {
  const json = JSON.stringify({ notes: state.notes, colorSeq: state.colorSeq });
  try {
    localStorage.setItem(POSTITS_STORAGE_KEY, json);
  } catch {
    // A full or unavailable store loses the last few keystrokes, never the app.
  }
  mirror(json);
}

/** Writes are batched: a burst of typing is one write, not one per key. */
function persistSoon() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    write(usePostitsStore.getState());
  }, WRITE_DELAY_MS);
}

/** Writes now whatever is waiting. On close, and when the window goes away. */
export function flushPostits() {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
  write(usePostitsStore.getState());
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `p${Date.now().toString(36)}${counter.toString(36)}`;
}

interface PostitsState extends Stored {
  open: boolean;
  /** The note a fresh creation should put the caret in; cleared once it has. */
  focusId: string | null;
  toggle: () => void;
  show: () => void;
  hide: () => void;
  add: (vw: number, vh: number, at?: { x: number; y: number }) => string;
  update: (id: string, patch: Partial<Omit<Postit, "id">>) => void;
  /** Takes a note away; returns it and where it was, for «Deshacer». */
  remove: (id: string) => { note: Postit; index: number } | null;
  restore: (note: Postit, index: number) => void;
  front: (id: string) => void;
  focused: () => void;
}

const topZ = (notes: Postit[]) => notes.reduce((top, n) => Math.max(top, n.z), 0);

const initial = readStored();

export const usePostitsStore = create<PostitsState>((set, get) => ({
  ...initial,
  open: false,
  focusId: null,
  toggle: () => (get().open ? get().hide() : get().show()),
  show: () => {
    if (!isMainWindow()) return;
    set({ open: true });
  },
  hide: () => {
    set({ open: false, focusId: null });
    flushPostits();
  },
  add: (vw, vh, at) => {
    const { notes, colorSeq } = get();
    const id = newId();
    const note: Postit = {
      id,
      ...placeNew(notes.length, vw, vh, at),
      ...POSTIT_SIZE,
      color: colorSeq % POSTIT_COLORS,
      text: "",
      z: topZ(notes) + 1,
    };
    set({ notes: [...notes, note], colorSeq: colorSeq + 1, focusId: id });
    persistSoon();
    return id;
  },
  update: (id, patch) => {
    set({ notes: get().notes.map((n) => (n.id === id ? { ...n, ...patch } : n)) });
    persistSoon();
  },
  remove: (id) => {
    const notes = get().notes;
    const index = notes.findIndex((n) => n.id === id);
    if (index < 0) return null;
    const note = notes[index];
    set({ notes: notes.filter((n) => n.id !== id), focusId: get().focusId === id ? null : get().focusId });
    persistSoon();
    return { note, index };
  },
  restore: (note, index) => {
    const notes = get().notes.filter((n) => n.id !== note.id);
    notes.splice(between(index, 0, notes.length), 0, note);
    set({ notes });
    persistSoon();
  },
  front: (id) => {
    const notes = get().notes;
    const top = topZ(notes);
    const target = notes.find((n) => n.id === id);
    if (!target || (target.z === top && notes.filter((n) => n.z === top).length === 1)) return;
    set({ notes: notes.map((n) => (n.id === id ? { ...n, z: top + 1 } : n)) });
    persistSoon();
  },
  focused: () => set({ focusId: null }),
}));

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushPostits);
  window.addEventListener("beforeunload", flushPostits);
}

/**
 * Lines the window's board up with the database's at startup. The two only differ after a restore
 * (the backup brought its board back) or on the first start of a build that mirrors, so: a row that
 * differs replaces the board, and no row at all means this board was never mirrored — it is then.
 * Skipped if the person already started editing, whose keystrokes win over anything.
 */
export async function syncPostitsWithDatabase(): Promise<void> {
  if (!inTauri() || !isMainWindow()) return;
  const before = usePostitsStore.getState();
  const local = JSON.stringify({ notes: before.notes, colorSeq: before.colorSeq });
  let stored: string | null = null;
  try {
    stored = await invoke<string | null>("postits_load");
  } catch {
    return;
  }
  const now = usePostitsStore.getState();
  if (timer || now.notes !== before.notes) return;
  if (stored === null) {
    if (before.notes.length > 0) mirror(local);
    return;
  }
  const parsed = parsePostits(stored);
  const canonical = JSON.stringify(parsed);
  if (canonical === local) return;
  usePostitsStore.setState({ notes: parsed.notes, colorSeq: parsed.colorSeq });
  try {
    localStorage.setItem(POSTITS_STORAGE_KEY, canonical);
  } catch {
    // The board in memory is right; the next write tries again.
  }
}

void syncPostitsWithDatabase();
