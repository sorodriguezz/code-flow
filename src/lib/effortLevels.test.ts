import { describe, expect, it } from "vitest";
import { fitEffort } from "./effortLevels";

describe("fitEffort", () => {
  it("keeps a level the model has", () => {
    expect(fitEffort("xhigh", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
  });
  it("steps down to the strongest level below", () => {
    expect(fitEffort("max", ["low", "medium", "high", "xhigh"])).toBe("xhigh");
    expect(fitEffort("medium", ["low", "high"])).toBe("low");
  });
  it("takes the weakest when nothing is below", () => {
    expect(fitEffort("low", ["high", "max"])).toBe("high");
  });
  it("leaves the CLI's own setting alone, and has nothing for a model without steps", () => {
    expect(fitEffort("", ["low"])).toBe("");
    expect(fitEffort("high", [])).toBeNull();
  });
});
