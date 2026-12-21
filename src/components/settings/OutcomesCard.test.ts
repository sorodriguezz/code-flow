import { describe, expect, it } from "vitest";
import { percent } from "./OutcomesCard";

describe("the outcomes card's shares", () => {
  it("never shows a share without its denominator", () => {
    expect(percent(1, 2)).toBe("50 %");
    expect(percent(2, 5)).toBe("40 %");
    expect(percent(0, 0)).toBe("—");
    expect(percent(0, 3)).toBe("0 %");
  });
});
