import { describe, expect, it } from "vitest";
import { ago, firstLine, leaving } from "./clipboardHistory";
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

  it("names the one the next copy pushes out: the oldest not pinned, once there are ten", () => {
    const nine = Array.from({ length: 9 }, (_, i) => clip(String(i)));
    expect(leaving(nine)).toBeNull();
    const ten = [...nine, clip("9", { pinned: true })];
    expect(leaving(ten)?.id).toBe("8");
    expect(leaving(ten.map((c) => ({ ...c, pinned: true })))).toBeNull();
  });

  it("names an item by its first non-empty line, or a picture by its size", () => {
    expect(firstLine(clip("a", { text: "\n  hola  \nmundo" }))).toBe("hola");
    expect(firstLine(clip("b", { kind: "image", image: { width: 4, height: 3, bytes: 1, file: "/x.png" } }))).toBe("4 × 3");
  });
});
