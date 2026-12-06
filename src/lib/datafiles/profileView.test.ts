import { describe, expect, it } from "vitest";
import { barHeights, binRange, isConstant, isUnique, percentText, shortStat } from "./profileView";
import type { DataColumnProfile } from "../tauri/dataFilesCommands";

const column = (over: Partial<DataColumnProfile>): DataColumnProfile => ({
  name: "c",
  typeName: "BIGINT",
  kind: "number",
  count: 100,
  nulls: 0,
  nullPercent: 0,
  distinct: 10,
  distinctExact: true,
  min: null,
  max: null,
  mean: null,
  std: null,
  q25: null,
  q50: null,
  q75: null,
  top: [],
  histogram: null,
  ...over,
});

describe("shortStat", () => {
  it("drops the tail of a float and leaves everything else alone", () => {
    expect(shortStat("257.88762500000007")).toBe("257.8876");
    expect(shortStat("0.30000000000000004")).toBe("0.3");
    expect(shortStat("0.000012345678")).toBe("0.000012");
    expect(shortStat("-12.500000001")).toBe("-12.5");
    expect(shortStat("500.5")).toBe("500.5");
    expect(shortStat("12345678901234567890")).toBe("12345678901234567890");
    expect(shortStat("2024-02-14 02:38:24")).toBe("2024-02-14 02:38:24");
    expect(shortStat("customer_0")).toBe("customer_0");
    expect(shortStat(null)).toBeNull();
  });
});

describe("percentText", () => {
  it("never rounds a few to none, nor almost all to all", () => {
    expect(percentText(200, 1000)).toBe("20");
    expect(percentText(125, 1000)).toBe("12.5");
    expect(percentText(1, 1_000_000)).toBe("<0.1");
    expect(percentText(999_999, 1_000_000)).toBe(">99.9");
    expect(percentText(1000, 1000)).toBe("100");
    expect(percentText(0, 1000)).toBe("0");
    expect(percentText(5, 0)).toBe("0");
  });
});

describe("barHeights", () => {
  it("scales to the tallest bin and keeps a small one visible", () => {
    expect(barHeights([50, 100, 0, 1])).toEqual([0.5, 1, 0, 0.04]);
    expect(barHeights([0, 0])).toEqual([0, 0]);
    expect(barHeights([])).toEqual([]);
  });
});

describe("binRange", () => {
  it("names a number's bin by its edges, with the decimals the width needs", () => {
    const whole = { lo: 0, hi: 1200, bins: new Array(12).fill(1) };
    expect(binRange(whole, 0, false)).toEqual(["0", "100"]);
    expect(binRange(whole, 11, false)).toEqual(["1100", "1200"]);
    const small = { lo: 0, hi: 1, bins: new Array(10).fill(1) };
    expect(binRange(small, 3, false)).toEqual(["0.3", "0.4"]);
    // One value in every row: the range is that value.
    expect(binRange({ lo: 7, hi: 7, bins: [5] }, 0, false)).toEqual(["7", "7"]);
  });

  it("names a date's bin by dates, with the hour only when the range is short", () => {
    const quarter = { lo: 1_704_067_200, hi: 1_711_756_800, bins: new Array(12).fill(1) };
    expect(binRange(quarter, 0, true)[0]).toBe("2024-01-01");
    expect(binRange(quarter, 11, true)[1]).toBe("2024-03-30");
    const day = { lo: 1_704_067_200, hi: 1_704_110_400, bins: new Array(12).fill(1) };
    expect(binRange(day, 0, true)).toEqual(["2024-01-01 00:00", "2024-01-01 01:00"]);
  });
});

describe("what a column is", () => {
  it("recognises an identifier and a column that says nothing", () => {
    expect(isUnique(column({ count: 100, distinct: 100 }))).toBe(true);
    expect(isUnique(column({ count: 100, distinct: 100, distinctExact: false }))).toBe(false);
    expect(isUnique(column({ count: 100, distinct: 7 }))).toBe(false);
    expect(isUnique(column({ count: 1, distinct: 1 }))).toBe(false);
    expect(isConstant(column({ count: 0, distinct: 0 }))).toBe(true);
    expect(isConstant(column({ distinct: 1 }))).toBe(true);
    expect(isConstant(column({ distinct: 2 }))).toBe(false);
  });
});
