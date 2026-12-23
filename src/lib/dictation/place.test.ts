import { describe, expect, it } from "vitest";
import { BAR_HEIGHT, placeBar, placeMic } from "./place";

const view = { width: 1000, height: 800 };
/** A panel over an action bar that starts at 700. */
const clip = { left: 0, top: 100, right: 600, bottom: 700 };
const area = (top: number, height = 110) => ({ left: 20, top, right: 580, bottom: top + height });

describe("the dictation bar", () => {
  it("sits inside a text area, at its foot", () => {
    const at = placeBar(area(300), clip, view, true);
    expect(at.top + BAR_HEIGHT).toBeLessThan(410);
    expect(at.top).toBeGreaterThan(300);
    expect(at.left + at.width).toBeLessThanOrEqual(580);
  });

  it("never leaves the field's own panel, however far the field scrolled", () => {
    for (const top of [-500, 60, 650, 690, 1500]) {
      const at = placeBar(area(top), clip, view, true);
      expect(at.top).toBeGreaterThanOrEqual(clip.top);
      expect(at.top + BAR_HEIGHT).toBeLessThanOrEqual(clip.bottom);
    }
  });

  it("goes over a one-line field when there is no room under it", () => {
    expect(placeBar(area(300, 30), clip, view, false).top).toBe(336);
    expect(placeBar(area(660, 30), clip, view, false).top).toBeLessThan(660 - BAR_HEIGHT);
  });

  it("stays on screen when its field is gone", () => {
    const at = placeBar(null, clip, view, true);
    expect(at.top + BAR_HEIGHT).toBeLessThan(view.height);
    expect(at.left).toBeGreaterThan(0);
  });
});

describe("the corner microphone", () => {
  it("follows the part of the field that shows", () => {
    expect(placeMic(area(300), clip)?.top).toBe(380);
    expect(placeMic(area(640), clip)?.top).toBe(670);
  });

  it("is not drawn over what covers the field", () => {
    expect(placeMic(area(690), clip)).toBeNull();
    expect(placeMic(area(900), clip)).toBeNull();
  });
});
