import { describe, expect, it } from "vitest";
import { BAR_WIDTH, fitPanels, fitShell, type FitPanel } from "./panelFit";

const list: FitPanel = { id: "list", side: "left", want: 300, min: 220 };
const details: FitPanel = { id: "details", side: "right", want: 420, min: 300 };

describe("fitPanels", () => {
  it("draws every panel at its width when there is room", () => {
    expect(fitPanels(1400, 480, [list, details])).toEqual({ widths: { list: 300, details: 420 }, folded: [] });
  });

  it("narrows before folding, and never under the minimum", () => {
    const { widths, folded } = fitPanels(1050, 480, [list, details]);
    expect(folded).toEqual([]);
    expect(widths.list).toBeGreaterThanOrEqual(220);
    expect(widths.details).toBeGreaterThanOrEqual(300);
    expect(1050 - widths.list - widths.details).toBeGreaterThanOrEqual(480);
  });

  it("folds the right panel before the list", () => {
    const { folded, widths } = fitPanels(800, 480, [list, details]);
    expect(folded).toEqual(["details"]);
    expect(800 - BAR_WIDTH - widths.list).toBeGreaterThanOrEqual(480);
  });

  it("folds everything when nothing fits", () => {
    expect(fitPanels(520, 480, [list, details]).folded.sort()).toEqual(["details", "list"]);
  });

  it("folds a pinned panel last", () => {
    expect(fitPanels(850, 480, [list, { ...details, pinned: 0 }]).folded).toEqual(["list"]);
  });

  it("keeps the last one pinned when two pins compete", () => {
    expect(fitPanels(850, 480, [{ ...list, pinned: 1 }, { ...details, pinned: 0 }]).folded).toEqual(["list"]);
    expect(fitPanels(800, 480, [{ ...list, pinned: 0 }, { ...details, pinned: 1 }]).folded).toEqual(["details"]);
  });

  it("leaves alone what the user shut", () => {
    const { folded, widths } = fitPanels(1400, 480, [{ ...list, shut: true }, details]);
    expect(folded).toEqual([]);
    expect(widths).toEqual({ details: 420 });
  });

  it("brings back a panel that fits once a bigger one folded", () => {
    const small: FitPanel = { id: "small", side: "right", want: 120, min: 100 };
    // The outermost right panel goes first; the bigger one alone was enough.
    expect(fitPanels(480 + BAR_WIDTH + 100, 480, [details, small]).folded).toEqual(["details"]);
  });

  it("follows a drag up to the room there is", () => {
    expect(fitPanels(800, 480, [{ ...list, want: 460 }]).widths.list).toBe(320);
  });
});

describe("fitShell", () => {
  const both = { projects: true, assistant: true };
  it("changes nothing in a wide window", () => {
    expect(fitShell(1920, 480, both, "list")).toEqual({ foldProjects: false, floatAssistant: false });
  });
  it("folds the projects when that is enough to keep the assistant", () => {
    expect(fitShell(1260, 480, both, "list")).toEqual({ foldProjects: true, floatAssistant: false });
  });
  it("floats the assistant and keeps the app's list", () => {
    expect(fitShell(1100, 480, both, "list")).toEqual({ foldProjects: false, floatAssistant: true });
  });
  it("keeps the assistant beside when asked to", () => {
    expect(fitShell(1100, 480, both, "assistant")).toEqual({ foldProjects: true, floatAssistant: false });
    expect(fitShell(900, 480, both, "assistant").floatAssistant).toBe(true);
  });
  it("folds the projects at half a laptop screen", () => {
    expect(fitShell(760, 480, { projects: true, assistant: false }, "list").foldProjects).toBe(true);
  });
});
