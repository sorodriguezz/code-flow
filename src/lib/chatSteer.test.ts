import { describe, expect, it } from "vitest";
import { appendSteer, flattenSteers, splitSteers, STEER_MARK } from "./chatSteer";

describe("chatSteer", () => {
  it("splits what the backend joined", () => {
    // The same shape `steer::with_steers` files.
    const stored = `fix it${STEER_MARK}also the tests${STEER_MARK}and docs`;
    expect(splitSteers(stored)).toEqual({ question: "fix it", steers: ["also the tests", "and docs"] });
  });

  it("leaves a plain question alone", () => {
    expect(splitSteers("hola")).toEqual({ question: "hola", steers: [] });
  });

  it("appends and flattens", () => {
    const joined = appendSteer(appendSteer("a", " b "), "c");
    expect(splitSteers(joined).steers).toEqual(["b", "c"]);
    expect(flattenSteers(joined)).toBe("a\n\nb\n\nc");
  });
});
