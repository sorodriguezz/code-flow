import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));

const { keycapOverridesFor, layoutFromMacId, layoutFromMap } = await import("./keyboardLayout");
const { bindingKeycapGroups, setKeycapOverrides } = await import("./keys");
const { hintFor } = await import("./positionalHints");

afterEach(() => setKeycapOverrides({}));

describe("the keyboard the key caps are drawn for", () => {
  it("reads macOS input sources and browser layout maps", () => {
    expect(layoutFromMacId("com.apple.keylayout.Spanish-ISO")).toBe("es");
    expect(layoutFromMacId("com.apple.keylayout.LatinAmerican")).toBe("latam");
    expect(layoutFromMacId("com.apple.keylayout.US")).toBe("us");
    expect(layoutFromMacId("com.apple.keylayout.German")).toBeNull();
    const map = (entries: Record<string, string>) => ({ get: (code: string) => entries[code] });
    expect(layoutFromMap(map({ Semicolon: "ñ", Backquote: "º" }))).toBe("es");
    expect(layoutFromMap(map({ Semicolon: "ñ", Backquote: "|" }))).toBe("latam");
    expect(layoutFromMap(map({ Semicolon: ";" }))).toBe("us");
  });

  it("draws / as ⇧7 on the Spanish layouts and leaves brackets alone", () => {
    const es = keycapOverridesFor("es", true);
    expect(es["/"]).toBe("⇧7");
    expect(es["["]).toBeUndefined();
    expect(es["#"]).toBeUndefined();
    expect(keycapOverridesFor("latam", false)["#"]).toBe("Shift+3");
    expect(keycapOverridesFor("us", true)).toEqual({});
    setKeycapOverrides(es);
    expect(bindingKeycapGroups("Mod+/")[0].slice(-1)[0]).toBe("⇧7");
  });
});

describe("the position numbers while a modifier is held", () => {
  const keys = (over: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }>) => ({
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it("shows the tabs for ⌘ and the rail for ⌘⌥ on the Mac", () => {
    expect(hintFor(keys({ metaKey: true }), true)).toBe("tabs");
    expect(hintFor(keys({ metaKey: true, altKey: true }), true)).toBe("rail");
    expect(hintFor(keys({ metaKey: true, shiftKey: true }), true)).toBeNull();
    expect(hintFor(keys({ ctrlKey: true }), true)).toBeNull();
  });

  it("shows the tabs for Ctrl and the rail for Alt on Windows", () => {
    expect(hintFor(keys({ ctrlKey: true }), false)).toBe("tabs");
    expect(hintFor(keys({ altKey: true }), false)).toBe("rail");
    expect(hintFor(keys({ ctrlKey: true, altKey: true }), false)).toBeNull();
  });
});
