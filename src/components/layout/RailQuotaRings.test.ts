import { describe, expect, it } from "vitest";
import { ringArcs } from "./RailQuotaRings";

const pieces = (d: string) => (d.match(/M/g) ?? []).length;
/** Every y coordinate a path visits, in the 36-unit box whose centre is at 18. */
const ys = (d: string) => [...d.matchAll(/(?:M|A[\d.]+ [\d.]+ 0 \d \d )([\d.]+) ([\d.]+)/g)].map((m) => Number(m[2]));

describe("ringArcs", () => {
  it("draws five blocks for the session and ten for the longer window", () => {
    const arcs = ringArcs(100, 100);
    expect(pieces(arcs.session.track)).toBe(5);
    expect(pieces(arcs.long.track)).toBe(10);
    expect(pieces(arcs.session.fill)).toBe(5);
    expect(pieces(arcs.long.fill)).toBe(10);
  });

  it("fills what is left: nothing left, nothing filled", () => {
    const arcs = ringArcs(0, 0);
    expect(arcs.session.fill).toBe("");
    expect(arcs.long.fill).toBe("");
  });

  it("fills a window block by block", () => {
    expect(pieces(ringArcs(40, 0).session.fill)).toBe(2);
    expect(pieces(ringArcs(0, 35).long.fill)).toBe(4);
  });

  it("keeps the session on top and the cut above the middle", () => {
    const arcs = ringArcs(100, 100);
    expect(Math.max(...ys(arcs.session.track))).toBeLessThan(18);
    // The longer window reaches above the centre line on both sides: the cut is not at the middle.
    expect(Math.min(...ys(arcs.long.track))).toBeLessThan(18);
  });
});
