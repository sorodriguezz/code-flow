import { describe, expect, it } from "vitest";
import type { MainView } from "../state/uiStore";
import { PUT_AWAY_AFTER_MS, PUT_AWAY_VIEWS, viewsToPutAway } from "./viewLifetime";

const mounted = (...views: MainView[]) => new Set<MainView>(views);

describe("views put away out of sight", () => {
  it("puts away a listed view only once it has been hidden long enough", () => {
    const seen = new Map<MainView, number>([["toolbox", 1_000], ["codemap", 1_000]]);
    expect(viewsToPutAway(mounted("toolbox", "codemap", "editor"), ["editor"], seen, 1_000 + PUT_AWAY_AFTER_MS - 1)).toEqual([]);
    expect(viewsToPutAway(mounted("toolbox", "codemap", "editor"), ["editor"], seen, 1_000 + PUT_AWAY_AFTER_MS).sort()).toEqual(["codemap", "toolbox"]);
  });

  it("never touches the view on screen, nor one that holds something alive", () => {
    const long = PUT_AWAY_AFTER_MS * 10;
    const seen = new Map<MainView, number>([["toolbox", 0], ["editor", 0], ["api", 0], ["agents", 0], ["remote", 0]]);
    expect(viewsToPutAway(mounted("toolbox", "editor", "api", "agents", "remote"), ["toolbox"], seen, long)).toEqual([]);
    expect(viewsToPutAway(mounted("toolbox", "editor", "api", "agents", "remote"), ["editor"], seen, long)).toEqual(["toolbox"]);
    for (const kept of ["editor", "api", "agents", "remote", "notes", "design", "diagrams", "architecture", "stories", "containers", "pipelines"] as MainView[]) {
      expect(PUT_AWAY_VIEWS.has(kept), kept).toBe(false);
    }
  });

  it("leaves alone a view it never saw leave", () => {
    expect(viewsToPutAway(mounted("env"), ["editor"], new Map(), Number.MAX_SAFE_INTEGER)).toEqual([]);
  });
});
