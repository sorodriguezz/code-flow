import { describe, expect, it } from "vitest";
import { ago, firstLine, leaving, leavingAt, ordered } from "./clipboardHistory";
import type { ClipItem } from "./tauri/clipboardHistoryCommands";

const clip = (id: string, extra: Partial<ClipItem> = {}): ClipItem => ({
  id,
  kind: "text",
  text: id,
  truncated: false,
  chars: id.length,
  source: null,
  at: 0,
  pinned: false,
  image: null,
  expiresAt: null,
  ...extra,
});

describe("clipboardHistory", () => {
  it("reads ages in minutes, hours and days", () => {
    expect(ago(0, 30_000).key).toBe("clip.ago.now");
    expect(ago(0, 5 * 60_000)).toEqual({ key: "clip.ago.min", n: 5 });
    expect(ago(0, 3 * 3_600_000)).toEqual({ key: "clip.ago.hour", n: 3 });
    expect(ago(0, 50 * 3_600_000)).toEqual({ key: "clip.ago.day", n: 2 });
  });

  it("names the one the next copy pushes out: the oldest loose one, once the loose ones fill the limit", () => {
    const nine = Array.from({ length: 9 }, (_, i) => clip(String(i)));
    // Pinned ones do not count: nine loose and one pinned still leave room for a tenth.
    expect(leaving([...nine, clip("p", { pinned: true })])).toBeNull();
    const ten = [...nine, clip("9"), clip("p", { pinned: true })];
    expect(leaving(ten)?.id).toBe("9");
    expect(leaving(nine, 5)?.id).toBe("8");
    expect(leaving(ten.map((c) => ({ ...c, pinned: true })))).toBeNull();
  });

  it("shows the pinned first, each group in its own order", () => {
    const items = [clip("a"), clip("b", { pinned: true }), clip("c"), clip("d", { pinned: true })];
    expect(ordered(items).map((c) => c.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("says which loose ones leave when the limit goes down", () => {
    const items = [clip("a"), clip("p", { pinned: true }), clip("b"), clip("c"), clip("d")];
    expect([...leavingAt(items, 2)]).toEqual(["c", "d"]);
    expect(leavingAt(items, 10).size).toBe(0);
  });

  it("names an item by its first non-empty line, or a picture by its size", () => {
    expect(firstLine(clip("a", { text: "\n  hola  \nmundo" }))).toBe("hola");
    expect(firstLine(clip("b", { kind: "image", image: { width: 4, height: 3, bytes: 1, file: "/x.png" } }))).toBe("4 × 3");
  });
});
