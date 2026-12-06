import { describe, expect, it } from "vitest";
import { MAX_SCREENS, PER_LOOK, batches } from "./visualReview";

describe("the visual review's looks", () => {
  it("shows the screens a few at a time, in order, leaving none out", () => {
    const screens = Array.from({ length: 8 }, (_, i) => `s${i}`);
    const looks = batches(screens);
    expect(looks.map((look) => look.length)).toEqual([PER_LOOK, PER_LOOK, 2]);
    expect(looks.flat()).toEqual(screens);
    expect(batches([])).toEqual([]);
    expect(batches(["a"])).toEqual([["a"]]);
  });

  it("looks at more than one run of screens", () => {
    expect(MAX_SCREENS).toBeGreaterThan(PER_LOOK);
    expect(MAX_SCREENS % PER_LOOK).toBe(0);
  });
});
