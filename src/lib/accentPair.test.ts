import { describe, expect, it } from "vitest";
import { ACCENT_OPTIONS } from "../state/accentStore";
import { accentPair, toOklch } from "./accentPair";

const hueGap = (a: number, b: number) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

describe("accentPair", () => {
  const shades = ACCENT_OPTIONS.flatMap((o) => [o.light, o.dark]);

  it("lands every accent's pair in the cool band, away from the warning yellows and reds", () => {
    for (const shade of shades) {
      const { h } = toOklch(accentPair(shade));
      expect(h, `${shade} → ${accentPair(shade)}`).toBeGreaterThanOrEqual(149);
      expect(h, `${shade} → ${accentPair(shade)}`).toBeLessThanOrEqual(321);
    }
  });

  it("gives a pair that is a different colour from its accent, not the accent again", () => {
    for (const shade of shades) {
      const accent = toOklch(shade);
      const pair = toOklch(accentPair(shade));
      // A grey accent has no hue to tell apart: its pair is told apart by being a colour at all.
      if (accent.c < 0.05) expect(pair.c).toBeGreaterThan(0.05);
      else expect(hueGap(accent.h, pair.h), `${shade} → ${accentPair(shade)}`).toBeGreaterThanOrEqual(40);
    }
  });

  it("keeps the accent's lightness, so the two read as one family", () => {
    for (const shade of shades) {
      expect(Math.abs(toOklch(shade).l - toOklch(accentPair(shade)).l), shade).toBeLessThan(0.03);
    }
  });

  it("pairs green with a sky blue", () => {
    const { h } = toOklch(accentPair("#4ade80"));
    expect(h).toBeGreaterThan(190);
    expect(h).toBeLessThan(240);
  });

  it("leaves what isn't a hex colour alone", () => {
    expect(accentPair("var(--x)")).toBe("var(--x)");
  });
});
