import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/windowIdentity", () => ({ isMainWindow: () => true }));

// No DOM in these tests: a plain in-memory `localStorage`, there before the store module reads it.
vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
});

import {
  flushPostits,
  layoutPostit,
  parsePostits,
  placeNew,
  POSTIT_COLORS,
  POSTIT_MIN,
  POSTITS_STORAGE_KEY,
  toShare,
  usePostitsStore,
} from "./postitsStore";

beforeEach(() => {
  usePostitsStore.setState({ notes: [], colorSeq: 0, open: false, focusId: null });
  localStorage.clear();
});

describe("parsePostits", () => {
  it("reads nothing out of anything that is not a stored board", () => {
    expect(parsePostits(null).notes).toEqual([]);
    expect(parsePostits("not json").notes).toEqual([]);
    expect(parsePostits('{"notes":3}').notes).toEqual([]);
  });

  it("keeps good notes, drops broken and repeated ones, and holds values in range", () => {
    const raw = JSON.stringify({
      colorSeq: 4,
      notes: [
        { id: "a", fx: 2, fy: -1, w: 9999, h: 10, color: -1, text: "hola", z: 3 },
        { id: "a", fx: 0.5, fy: 0.5, w: 200, h: 200, color: 0, text: "dup", z: 1 },
        { fx: 0.5 },
        { id: "b", text: 7 },
      ],
    });
    const { notes, colorSeq } = parsePostits(raw);
    expect(colorSeq).toBe(4);
    expect(notes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(notes[0]).toMatchObject({ fx: 1, fy: 0, w: 640, h: POSTIT_MIN.h, color: POSTIT_COLORS - 1, text: "hola" });
    expect(notes[1].text).toBe("");
  });
});

describe("layout follows the window", () => {
  const note = { fx: 0.9, fy: 0.5, w: 240, h: 200 };

  it("keeps a note inside a smaller window and puts it back in a bigger one", () => {
    const wide = layoutPostit(note, 1600, 1000);
    const narrow = layoutPostit(note, 700, 500);
    expect(narrow.x + narrow.w).toBeLessThanOrEqual(700 - 8);
    expect(narrow.y + narrow.h).toBeLessThanOrEqual(500 - 8);
    expect(layoutPostit(note, 1600, 1000)).toEqual(wide);
  });

  it("draws a note bigger than the window smaller without changing what is stored", () => {
    const box = layoutPostit({ fx: 0.5, fy: 0, w: 600, h: 600 }, 400, 300);
    expect(box.w).toBe(400 - 16);
    expect(box.h).toBe(300 - 16);
  });

  it("turns a place on screen into a share and back", () => {
    const share = toShare(300, 120, 240, 1200, 800);
    expect(layoutPostit({ ...share, w: 240, h: 200 }, 1200, 800)).toMatchObject({ x: 300, y: 120 });
  });

  it("puts a new note under the pointer, inside the window", () => {
    const share = placeNew(0, 1200, 800, { x: 600, y: 400 });
    expect(layoutPostit({ ...share, w: 240, h: 200 }, 1200, 800)).toMatchObject({ x: 480, y: 384 });
    const edge = layoutPostit({ ...placeNew(0, 1200, 800, { x: 1199, y: 799 }), w: 240, h: 200 }, 1200, 800);
    expect(edge.x + edge.w).toBeLessThanOrEqual(1192);
    expect(edge.y + edge.h).toBeLessThanOrEqual(792);
  });
});

describe("the store", () => {
  it("adds notes in turn colours, on top, and asks for the caret", () => {
    const { add } = usePostitsStore.getState();
    const first = add(1200, 800);
    const second = add(1200, 800);
    const { notes, focusId } = usePostitsStore.getState();
    expect(notes.map((n) => n.color)).toEqual([0, 1]);
    expect(notes[1].z).toBeGreaterThan(notes[0].z);
    expect(focusId).toBe(second);
    expect(first).not.toBe(second);
  });

  it("takes a note away and brings it back where it was", () => {
    const { add } = usePostitsStore.getState();
    const ids = [add(1200, 800), add(1200, 800), add(1200, 800)];
    const removed = usePostitsStore.getState().remove(ids[1]);
    expect(removed?.index).toBe(1);
    expect(usePostitsStore.getState().notes.map((n) => n.id)).toEqual([ids[0], ids[2]]);
    usePostitsStore.getState().restore(removed!.note, removed!.index);
    expect(usePostitsStore.getState().notes.map((n) => n.id)).toEqual(ids);
  });

  it("raises the note touched last", () => {
    const { add } = usePostitsStore.getState();
    const a = add(1200, 800);
    add(1200, 800);
    usePostitsStore.getState().front(a);
    const notes = usePostitsStore.getState().notes;
    expect(notes.find((n) => n.id === a)!.z).toBe(Math.max(...notes.map((n) => n.z)));
  });

  it("opens and closes, and closing writes the board at once", () => {
    usePostitsStore.getState().toggle();
    expect(usePostitsStore.getState().open).toBe(true);
    const id = usePostitsStore.getState().add(1200, 800);
    usePostitsStore.getState().update(id, { text: "solo texto" });
    usePostitsStore.getState().toggle();
    expect(usePostitsStore.getState().open).toBe(false);
    expect(parsePostits(localStorage.getItem(POSTITS_STORAGE_KEY)).notes[0].text).toBe("solo texto");
  });

  it("batches writes while typing", () => {
    vi.useFakeTimers();
    try {
      const id = usePostitsStore.getState().add(1200, 800);
      for (const text of ["h", "ho", "hol", "hola"]) usePostitsStore.getState().update(id, { text });
      expect(localStorage.getItem(POSTITS_STORAGE_KEY)).toBeNull();
      vi.advanceTimersByTime(500);
      expect(parsePostits(localStorage.getItem(POSTITS_STORAGE_KEY)).notes[0].text).toBe("hola");
    } finally {
      flushPostits();
      vi.useRealTimers();
    }
  });
});
