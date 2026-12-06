import { describe, expect, it } from "vitest";
import { MAX_PINS, PIN_TEXT_CHARS, addPin, chatPinsKey, cleanPinPath, parseChatPins, pinLabel, removePin, type ChatPin } from "./chatPins";

describe("cleanPinPath", () => {
  it("keeps a path inside the repository", () => {
    expect(cleanPinPath("./docs\\orders.md")).toBe("docs/orders.md");
    expect(cleanPinPath(" src/app.ts ")).toBe("src/app.ts");
  });

  it("refuses what is absolute or climbs out", () => {
    for (const path of ["/etc/hosts", "~/notes.md", "C:\\work\\a.ts", "../other/a.ts", "src/../../a.ts", "", "  "]) {
      expect(cleanPinPath(path)).toBeNull();
    }
  });
});

describe("parseChatPins", () => {
  it("reads what the composer saved and drops what it cannot read", () => {
    const raw = JSON.stringify([
      { kind: "text", text: "  Answer briefly  " },
      { kind: "file", path: "docs/orders.md", projectId: "p1" },
      { kind: "file", path: "../secret" },
      { kind: "note", noteId: "n1", title: "Plan" },
      { kind: "other" },
      7,
    ]);
    expect(parseChatPins(raw)).toEqual([
      { kind: "text", text: "Answer briefly" },
      { kind: "file", path: "docs/orders.md", projectId: "p1" },
      { kind: "note", noteId: "n1", title: "Plan" },
    ]);
  });

  it("answers no pins for a missing or broken row", () => {
    expect(parseChatPins(null)).toEqual([]);
    expect(parseChatPins("{")).toEqual([]);
    expect(parseChatPins('{"kind":"text"}')).toEqual([]);
  });

  it("files a conversation's pins under its own key", () => {
    expect(chatPinsKey("c1")).toBe("chat_pins:c1");
  });
});

describe("addPin", () => {
  const file: ChatPin = { kind: "file", path: "src/app.ts" };

  it("adds a pin and keeps the order", () => {
    expect(addPin([file], { kind: "note", noteId: "n1", title: "Plan" })).toEqual([file, { kind: "note", noteId: "n1", title: "Plan" }]);
  });

  it("replaces the instructions instead of stacking them", () => {
    const pins = addPin([{ kind: "text", text: "old" }, file], { kind: "text", text: "new" });
    expect(pins).toEqual([{ kind: "text", text: "new" }, file]);
  });

  it("does not pin the same file twice, but tells two repositories apart", () => {
    expect(addPin([file], file)).toEqual([file]);
    expect(addPin([{ ...file, projectId: "a" }], { ...file, projectId: "b" })).toHaveLength(2);
  });

  it("refuses an empty pin, a path outside the repository and a full chat", () => {
    expect(addPin([], { kind: "text", text: "   " })).toBeNull();
    expect(addPin([], { kind: "file", path: "/etc/hosts" })).toBeNull();
    const full = Array.from({ length: MAX_PINS }, (_, i): ChatPin => ({ kind: "file", path: `f${i}.ts` }));
    expect(addPin(full, { kind: "file", path: "one-more.ts" })).toBeNull();
  });

  it("cuts instructions at the limit", () => {
    const pins = addPin([], { kind: "text", text: "x".repeat(PIN_TEXT_CHARS + 10) });
    expect(pins?.[0]).toEqual({ kind: "text", text: "x".repeat(PIN_TEXT_CHARS) });
  });
});

describe("removePin and pinLabel", () => {
  it("removes by position", () => {
    expect(removePin([{ kind: "text", text: "a" }, { kind: "file", path: "b.ts" }], 0)).toEqual([{ kind: "file", path: "b.ts" }]);
  });

  it("names a pin in a few words", () => {
    expect(pinLabel({ kind: "file", path: "src/orders/list.ts" })).toBe("list.ts");
    expect(pinLabel({ kind: "file", path: "src/orders/list.ts" }, "api")).toBe("api/list.ts");
    expect(pinLabel({ kind: "note", noteId: "n1", title: "Plan" })).toBe("Plan");
    expect(pinLabel({ kind: "text", text: "Answer in Spanish\nand briefly" })).toBe("Answer in Spanish");
    expect(pinLabel({ kind: "text", text: "y".repeat(60) })).toBe(`${"y".repeat(40)}…`);
  });
});
