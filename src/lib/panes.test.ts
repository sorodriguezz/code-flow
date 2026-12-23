import { describe, expect, it } from "vitest";
import { dragDivider, fitCount, layoutPanes, PANE_GAP, PANE_MIN_WIDTH, PANE_MODES, readPanes, trackParts, visiblePanes } from "./panes";

const KEYS = ["changes", "editor", "notes", "chat"];

describe("panes", () => {
  it("fits by the room there is, not by how many were asked for", () => {
    expect(fitCount("columns", 4, 5000, 1300)).toBe(4);
    expect(fitCount("columns", 4, 1900, 1300)).toBe(3);
    expect(fitCount("columns", 4, 900, 1300)).toBe(1);
    expect(fitCount("rows", 4, 900, 1000)).toBe(3);
    expect(fitCount("mainBelow", 4, 1250, 700)).toBe(3);
    expect(fitCount("grid", 4, 1300, 500)).toBe(2);
    expect(fitCount("single", 4, 5000, 1300)).toBe(1);
  });

  it("keeps the app being worked in on screen and names the ones that wait", () => {
    expect(visiblePanes("columns", KEYS, "chat", 1300, 900)).toEqual({ shown: ["changes", "chat"], waiting: ["editor", "notes"] });
    expect(visiblePanes("columns", KEYS, "chat", 700, 900)).toEqual({ shown: ["chat"], waiting: ["changes", "editor", "notes"] });
    expect(visiblePanes("single", KEYS, "chat", 5000, 900)).toEqual({ shown: ["chat"], waiting: [] });
  });

  it("covers the area without overlaps in every arrangement", () => {
    for (const mode of PANE_MODES) {
      for (let count = 2; count <= 4; count++) {
        if (mode === "single") continue;
        const [w, h] = [3001, 1501];
        const { rects, dividers } = layoutPanes(mode, count, w, h, {});
        expect(rects).toHaveLength(count);
        for (const r of rects) {
          expect(r.x >= 0 && r.y >= 0 && r.x + r.w <= w && r.y + r.h <= h, `${mode} ${count}`).toBe(true);
        }
        const area = [...rects, ...dividers.map((d) => d.rect)].reduce((sum, r) => sum + r.w * r.h, 0);
        // The two borders of a grid of four cross once.
        expect(area, `${mode} ${count}`).toBe(w * h + (mode === "grid" && count === 4 ? PANE_GAP * PANE_GAP : 0));
      }
    }
  });

  it("moves a border and stops at the smallest an app is worked in", () => {
    const { dividers } = layoutPanes("columns", 3, 3000, 900, {});
    const parts = trackParts("cols", "columns", 3);
    const moved = layoutPanes("columns", 3, 3000, 900, dragDivider({}, "columns", dividers[0], parts, 200)).rects;
    expect(moved[0].w).toBeGreaterThan(moved[1].w + 300);
    const far = layoutPanes("columns", 3, 3000, 900, dragDivider({}, "columns", dividers[0], parts, 5000)).rects;
    expect(far[1].w).toBeGreaterThanOrEqual(PANE_MIN_WIDTH - 5);
    expect(far[2].w).toBeCloseTo(moved[2].w, -1);
  });

  it("reads back only what still makes sense", () => {
    const known = (key: string) => KEYS.includes(key);
    expect(readPanes("nope", known).mode).toBe("single");
    expect(readPanes(null, known).keys).toEqual([]);
    const back = readPanes(
      JSON.stringify({ mode: "rows", keys: ["changes", "gone", "changes", "notes"], maxWidth: 123, terminalSide: true, saved: [{ id: "a", name: "A", mode: "grid", keys: ["chat"] }, { id: 1 }] }),
      known,
    );
    expect(back).toMatchObject({ mode: "rows", keys: ["changes", "notes"], maxWidth: 0, terminalSide: true });
    expect(back.saved).toEqual([{ id: "a", name: "A", mode: "grid", keys: ["chat"], shares: {} }]);
    expect(readPanes(JSON.stringify({ mode: "rows", keys: ["changes", "gone"] }), known).mode).toBe("single");
  });
});
