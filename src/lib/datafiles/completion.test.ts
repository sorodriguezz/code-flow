import { describe, expect, it } from "vitest";
import { dataFileSuggestions, isDataFileConsole, DATA_FILE_CONSOLE_PATH } from "./completion";

describe("dataFileSuggestions", () => {
  it("offers every open table, then every known column with its type and table", () => {
    const got = dataFileSuggestions([
      { table: "orders", columns: [{ name: "id", type_name: "BIGINT" }, { name: "total", type_name: "DOUBLE" }] },
      { table: "customers", columns: [{ name: "id", type_name: "BIGINT" }] },
    ]);
    expect(got.map((entry) => `${entry.kind}:${entry.label}`)).toEqual([
      "table:orders",
      "table:customers",
      "column:id",
      "column:total",
      "column:id",
    ]);
    expect(got[2].detail).toBe("BIGINT · orders");
    expect(got[4].detail).toBe("BIGINT · customers");
  });

  it("quotes what a statement could not hold bare", () => {
    const got = dataFileSuggestions([{ table: "2024 sales", columns: [{ name: "Unit Price", type_name: "" }] }]);
    expect(got[0].insert).toBe('"2024 sales"');
    expect(got[1].insert).toBe('"Unit Price"');
    expect(got[1].detail).toBe("2024 sales");
  });

  it("has nothing to offer before a file is open", () => {
    expect(dataFileSuggestions([])).toEqual([]);
  });
});

describe("isDataFileConsole", () => {
  it("knows its own model and no other", () => {
    expect(isDataFileConsole(DATA_FILE_CONSOLE_PATH)).toBe(true);
    expect(isDataFileConsole("cf-db:/console/a.sql")).toBe(false);
  });
});
