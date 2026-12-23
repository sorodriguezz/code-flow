import { describe, expect, it } from "vitest";
import { HEAD_NAMES } from "../visi/core/parts/heads.ts";
import { THINKING_HEADS } from "../thinkingDesigns";
import { HEAD_ACTS, headState, type HeadState } from "./headMotion";
import { AWAY_MS, TOUR_MS, chooseSeat, chooseWindow, jumpAt, pastEdge, type WindowSummary } from "./headTravel";

const NOW = 1_000_000_000;
const win = (label: string, over: Partial<WindowSummary> = {}): WindowSummary => ({
  label, shown: true, rank: 3, askAt: 0, usedAt: NOW - 1000, seenAt: NOW - 1000, jobs: 1, busy: 1, box: { x: 0, y: 0, w: 800, h: 600 }, ...over,
});

describe("which window has it", () => {
  it("is the one in use, and home when nothing works", () => {
    expect(chooseWindow([win("main"), win("sat-b", { usedAt: NOW })], NOW).label).toBe("sat-b");
    expect(chooseWindow([win("main", { rank: 0, jobs: 0 })], NOW)).toEqual({ label: null, turn: null });
  });

  it("is never one out of sight, and a job counts for more than the bar that counts them", () => {
    expect(chooseWindow([win("main", { rank: 1, jobs: 0, usedAt: NOW }), win("sat-b")], NOW).label).toBe("sat-b");
    expect(chooseWindow([win("main", { rank: 1, jobs: 0 }), win("sat-b", { shown: false })], NOW).label).toBe("main");
  });

  it("is the one with a question, for a while", () => {
    const list = [win("main", { usedAt: NOW }), win("sat-b", { askAt: NOW - 5_000 })];
    expect(chooseWindow(list, NOW).label).toBe("sat-b");
    expect(chooseWindow(list, NOW + 60_000 - AWAY_MS + 5_000).label).toBe("main");
  });

  it("goes round every job while nobody is there, and back when somebody is", () => {
    const away = NOW - AWAY_MS - 1;
    const list = [win("main", { jobs: 2, seenAt: away }), win("sat-b", { seenAt: away })];
    const stops = [0, 1, 2].map((n) => chooseWindow(list, NOW + n * TOUR_MS)).map((w) => `${w.label}:${w.turn}`);
    expect(new Set(stops)).toEqual(new Set(["main:0", "main:1", "sat-b:0"]));
    expect(chooseWindow([list[0], { ...list[1], seenAt: NOW, usedAt: NOW }], NOW)).toEqual({ label: "sat-b", turn: null });
  });

  it("is the same whoever works it out", () => {
    const list = [win("sat-a"), win("main"), win("sat-b")];
    expect(chooseWindow(list, NOW)).toEqual(chooseWindow([...list].reverse(), NOW));
  });
});

describe("which place in it", () => {
  const seat = (id: string, over = {}) => ({ id, rank: 3, askAt: 0, distance: 5, current: false, born: 1, ...over });
  it("is nearest to what was last touched, and where it already is when none is nearer", () => {
    expect(chooseSeat([seat("a", { current: true }), seat("b", { distance: 2 })], NOW)?.id).toBe("b");
    expect(chooseSeat([seat("a", { current: true }), seat("b", { born: 9 })], NOW)?.id).toBe("a");
    expect(chooseSeat([seat("tab", { rank: 2, distance: 0 }), seat("job")], NOW)?.id).toBe("job");
    expect(chooseSeat([seat("a", { distance: 0 }), seat("q", { askAt: NOW - 1 })], NOW)?.id).toBe("q");
    expect(chooseSeat([], NOW)).toBeUndefined();
  });
});

describe("the jump", () => {
  const from = { x: 100, y: 300, px: 32 };
  const to = { x: 500, y: 300, px: 14 };
  it("squats, goes over and lands on the place", () => {
    expect(jumpAt(0, from, to)).toMatchObject({ x: 100, y: 300, px: 32 });
    expect(jumpAt(100, from, to).tall).toBeLessThan(1);
    const middle = jumpAt(140 + 260, from, to);
    expect(middle.y).toBeLessThan(260);
    expect(jumpAt(5000, from, to)).toEqual({ ...to, tall: 1, over: true });
  });

  it("stays inside the window", () => {
    for (let ms = 0; ms < 1200; ms += 20) expect(jumpAt(ms, { ...from, y: 24 }, { ...to, y: 24 }).y).toBeGreaterThan(8);
  });

  it("leaves by the side the other window is on", () => {
    expect(pastEdge(from, { x: 3000, y: 300 }, 800, 600).x).toBeCloseTo(826);
    expect(pastEdge(from, { x: 100, y: -900 }, 800, 600).y).toBeCloseTo(-26);
  });
});

describe("what a head does", () => {
  it("follows the run, its end before anything else", () => {
    expect(headState(undefined)).toBe("think");
    expect(headState(undefined, true)).toBe("idle");
    expect(headState({ phase: "edit" })).toBe("work");
    expect(headState({ phase: "listen", cue: { kind: "wake", at: 1 } })).toBe("wake");
    expect(headState({ phase: "write", done: true, failed: true })).toBe("failed");
  });

  it("keeps its eyes and its body within its place, always", () => {
    for (const state of Object.keys(HEAD_ACTS) as HeadState[]) {
      const act = HEAD_ACTS[state];
      for (let t = 0; t < (act.once ?? 12); t += 0.05) {
        const at = act.at?.(t);
        if (at) expect(Math.max(Math.abs(at.x), Math.abs(at.y)), `${state} at ${t}`).toBeLessThan(0.7);
        const { x = 0, y = 0, sx = 1, sy = 1, r = 0 } = act.body?.(t) ?? {};
        for (const n of [x, y, sx - 1, sy - 1, r / 45]) expect(Math.abs(n), `${state} at ${t}`).toBeLessThan(0.25);
      }
    }
  });

  it("is offered with every head there is", () => {
    expect(THINKING_HEADS.map((head) => head.id).sort()).toEqual([...HEAD_NAMES].sort());
  });
});
