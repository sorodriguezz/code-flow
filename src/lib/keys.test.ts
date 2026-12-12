import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The keystroke reader against the keyboards the app is used with: US, Spanish (Spain) and Latin
 * American, on macOS and on Windows. The events are what each platform's WebKit/WebView2 reports —
 * `key` is the character the layout typed, `code` the physical position.
 */

let mac = true;
vi.mock("./platform", () => ({ isMac: () => mac }));

const { eventToChords, eventToChord, watchModifierKeys, chordLabel, isBindable, fightsText } = await import("./keys");

interface Press {
  key: string;
  code: string;
  meta?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  altGraph?: boolean;
}

function event({ key, code, meta = false, ctrl = false, alt = false, shift = false, altGraph = false }: Press): KeyboardEvent {
  return {
    key,
    code,
    metaKey: meta,
    ctrlKey: ctrl,
    altKey: alt,
    shiftKey: shift,
    target: null,
    getModifierState: (name: string) => name === "AltGraph" && altGraph,
  } as unknown as KeyboardEvent;
}

afterEach(() => {
  mac = true;
});

describe("macOS", () => {
  it("reads letters and digits by position", () => {
    expect(eventToChord(event({ key: "p", code: "KeyP", meta: true, shift: true }))).toBe("Mod+Shift+P");
    expect(eventToChord(event({ key: "1", code: "Digit1", meta: true }))).toBe("Mod+1");
  });

  it("reads punctuation by the character the layout typed", () => {
    // US ⌘/ and Spanish ⌘⇧7 are the same intent and the same chord.
    expect(eventToChord(event({ key: "/", code: "Slash", meta: true }))).toBe("Mod+/");
    expect(eventToChord(event({ key: "/", code: "Digit7", meta: true, shift: true }))).toBe("Mod+/");
    // Spanish ⌘⌥+ types `]`: indent, as ⌘] is on a US keyboard.
    expect(eventToChord(event({ key: "]", code: "BracketRight", meta: true, alt: true }))).toBe("Mod+]");
  });

  it("reads a ⌥ glyph outside ASCII by position, never as a key name", () => {
    // US ⌥⌘[ reports `“`; it used to be recorded as ⌘“.
    expect(eventToChords(event({ key: "“", code: "BracketLeft", meta: true, alt: true }))).toEqual(["Mod+Alt+["]);
    // ⌥⌘E on a Spanish Mac reports `´`.
    expect(eventToChords(event({ key: "´", code: "KeyE", meta: true, alt: true }))).toEqual(["Mod+Alt+E"]);
    // ⌥Z (word wrap) reports `Ω`; ⌥⇧F (format) reports `Ï`.
    expect(eventToChords(event({ key: "Ω", code: "KeyZ", alt: true }))).toEqual(["Alt+Z"]);
    expect(eventToChords(event({ key: "Ï", code: "KeyF", alt: true, shift: true }))).toEqual(["Alt+Shift+F"]);
  });

  it("gives ⌘⌥ and a digit both readings on a Latin Mac, position first", () => {
    // Spanish/Latin ⌥1 types `|`: the rail's first app, or ⌘| for whoever bound that.
    expect(eventToChords(event({ key: "|", code: "Digit1", meta: true, alt: true }))).toEqual(["Mod+Alt+1", "Mod+|"]);
    // On a US Mac ⌥1 is `¡`, and only the position means anything.
    expect(eventToChords(event({ key: "¡", code: "Digit1", meta: true, alt: true }))).toEqual(["Mod+Alt+1"]);
  });

  it("keeps ⌃ as its own modifier", () => {
    expect(eventToChord(event({ key: "-", code: "Minus", ctrl: true }))).toBe("Ctrl+-");
    expect(eventToChord(event({ key: "_", code: "Minus", ctrl: true, shift: true }))).toBe("Ctrl+_");
    expect(eventToChord(event({ key: "`", code: "Backquote", ctrl: true }))).toBe("Ctrl+`");
    expect(eventToChord(event({ key: "i", code: "KeyI", meta: true, ctrl: true }))).toBe("Mod+Ctrl+I");
    expect(eventToChord(event({ key: "g", code: "KeyG", ctrl: true, shift: true }))).toBe("Ctrl+Shift+G");
  });

  it("refuses dead keys and lone modifiers", () => {
    expect(eventToChords(event({ key: "Meta", code: "MetaLeft", meta: true }))).toEqual([]);
    expect(eventToChord(event({ key: "Dead", code: "KeyN", meta: true, alt: true }))).toBe("Mod+Alt+N");
  });
});

describe("Windows", () => {
  it("reads Ctrl as Mod and refuses the Windows key", () => {
    mac = false;
    expect(eventToChord(event({ key: "/", code: "Slash", ctrl: true }))).toBe("Mod+/");
    expect(eventToChord(event({ key: "/", code: "Digit7", ctrl: true, shift: true }))).toBe("Mod+/");
    expect(eventToChords(event({ key: "e", code: "KeyE", meta: true }))).toEqual([]);
  });

  it("treats AltGr as typing", () => {
    mac = false;
    expect(eventToChords(event({ key: "€", code: "KeyE", ctrl: true, alt: true, altGraph: true }))).toEqual([]);
    expect(eventToChords(event({ key: "@", code: "KeyQ", ctrl: true, alt: true, altGraph: true }))).toEqual([]);
  });

  it("tells the left Ctrl+Alt from AltGr when it is watching the Alt keys", () => {
    mac = false;
    const listeners: Record<string, (e: KeyboardEvent) => void> = {};
    const fakeWindow = {
      addEventListener: (type: string, fn: (e: KeyboardEvent) => void) => (listeners[type] = fn),
      removeEventListener: () => {},
    } as unknown as Window;
    const stop = watchModifierKeys(fakeWindow);
    try {
      // Left Alt held: Windows still says AltGraph, and the layout still makes `€` — but it is a
      // shortcut, read by position.
      listeners.keydown(event({ key: "Alt", code: "AltLeft", alt: true }));
      expect(eventToChords(event({ key: "€", code: "KeyE", ctrl: true, alt: true, altGraph: true }))).toEqual(["Mod+Alt+E"]);
      expect(eventToChords(event({ key: "@", code: "KeyQ", ctrl: true, alt: true, altGraph: true }))).toEqual(["Mod+Alt+Q"]);
      listeners.keyup(event({ key: "Alt", code: "AltLeft" }));
      // Right Alt: AltGr, text.
      listeners.keydown(event({ key: "AltGraph", code: "AltRight", ctrl: true, alt: true }));
      expect(eventToChords(event({ key: "€", code: "KeyE", ctrl: true, alt: true, altGraph: true }))).toEqual([]);
    } finally {
      stop();
    }
  });

  it("keeps Alt on symbols, where it does not change the character", () => {
    mac = false;
    expect(eventToChord(event({ key: "1", code: "Digit1", alt: true }))).toBe("Alt+1");
    expect(eventToChord(event({ key: "ArrowLeft", code: "ArrowLeft", alt: true }))).toBe("Alt+ArrowLeft");
  });
});

describe("display and recording", () => {
  it("draws a sequence as its keystrokes", () => {
    expect(chordLabel("Mod+K Mod+S")).toBe("⌘K ⌘S");
    mac = false;
    expect(chordLabel("Mod+K S")).toBe("Ctrl+K S");
  });

  it("draws the plus key", () => {
    expect(chordLabel("Mod++")).toBe("⌘+");
  });

  it("lets the later keys of a sequence be bare, but not the first", () => {
    expect(isBindable("Ctrl+Shift+G P")).toBe(true);
    expect(isBindable("P")).toBe(false);
    expect(isBindable("F5")).toBe(true);
  });
});

describe("what fights a text field", () => {
  it("lets ⌘ chords and F-keys through everywhere", () => {
    expect(fightsText("Mod+S")).toBe(false);
    expect(fightsText("F2")).toBe(false);
  });

  it("on the Mac keeps ⌥ and the Emacs ⌃ keys for the field, and lets other ⌃ chords through", () => {
    expect(fightsText("Alt+ArrowLeft")).toBe(true);
    expect(fightsText("Ctrl+A")).toBe(true);
    expect(fightsText("Ctrl+G")).toBe(false);
    expect(fightsText("Ctrl+-")).toBe(false);
  });

  it("on Windows lets Alt with a digit through, but not Alt with an arrow", () => {
    mac = false;
    expect(fightsText("Alt+1")).toBe(false);
    expect(fightsText("Alt+ArrowLeft")).toBe(true);
  });
});
