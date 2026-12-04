import { describe, expect, it } from "vitest";
import { intersects, snapMove, snapResize } from "./snap";

const frame = { x: 0, y: 0, w: 400, h: 800 };
const sibling = { x: 20, y: 100, w: 100, h: 50 };

describe("snapMove", () => {
  it("pulls a box onto the nearest edge or centre within the threshold", () => {
    // Left edge 3px right of the sibling's left edge, top far from anything.
    const s = snapMove({ x: 23, y: 300, w: 60, h: 40 }, [frame, sibling], 5);
    expect(s.dx).toBe(-3);
    expect(s.dy).toBe(0);
    expect(s.guides).toContainEqual({ axis: "x", at: 20, from: 100, to: 340 });
  });

  it("centres on the frame", () => {
    // Centre at 198 → the frame's centre 200.
    const s = snapMove({ x: 168, y: 377, w: 60, h: 40 }, [frame], 5);
    expect([s.dx, s.dy]).toEqual([2, 3]);
    expect(s.guides.map((g) => g.axis).sort()).toEqual(["x", "y"]);
  });

  it("leaves a box alone when nothing is near", () => {
    expect(snapMove({ x: 250, y: 333, w: 61, h: 41 }, [sibling], 5)).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe("snapResize", () => {
  it("pulls only the dragged edge", () => {
    // The right edge at 117 → the sibling's right edge 120; the left edge does not move.
    const s = snapResize({ x: 50, y: 300, w: 67, h: 40 }, [sibling], 5, { x: "right" });
    expect(s.dx).toBe(3);
    expect(s.dy).toBe(0);
    const left = snapResize({ x: 22, y: 300, w: 60, h: 40 }, [sibling], 5, { x: "left" });
    expect(left.dx).toBe(-2);
  });
});

describe("intersects", () => {
  it("catches what a rectangle touches", () => {
    expect(intersects({ x: 0, y: 0, w: 30, h: 120 }, sibling)).toBe(true);
    expect(intersects({ x: 0, y: 0, w: 10, h: 10 }, sibling)).toBe(false);
  });
});
