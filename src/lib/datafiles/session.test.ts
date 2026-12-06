import { describe, expect, it } from "vitest";
import {
  MAX_RECENT,
  baseName,
  exportName,
  parentHint,
  parseSaved,
  quoteIfNeeded,
  starterQuery,
  tableNameProblem,
  withRecent,
  withoutRecent,
} from "./session";

describe("parseSaved", () => {
  it("reads what was stored", () => {
    const saved = parseSaved(
      JSON.stringify({
        open: [{ id: "a", table: "orders", path: "/data/orders.parquet", format: "parquet", folder: false }],
        recent: [{ path: "/data/logs", format: "csv", folder: true }],
        sql: "select 1",
      }),
    );
    expect(saved.open).toEqual([{ id: "a", table: "orders", path: "/data/orders.parquet", format: "parquet", folder: false }]);
    expect(saved.recent).toEqual([{ path: "/data/logs", format: "csv", folder: true }]);
    expect(saved.sql).toBe("select 1");
  });

  it("starts empty from nothing, from text that is not JSON and from another shape", () => {
    const empty = { open: [], recent: [], sql: "" };
    expect(parseSaved(null)).toEqual(empty);
    expect(parseSaved("{")).toEqual(empty);
    expect(parseSaved("[1, 2]")).toEqual(empty);
    expect(parseSaved(JSON.stringify({ open: "no", recent: 3, sql: 4 }))).toEqual(empty);
  });

  it("drops entries it cannot use and never lists a file twice", () => {
    const saved = parseSaved(
      JSON.stringify({
        open: [
          { id: "a", table: "orders", path: "/d/orders.parquet", format: "parquet" },
          { id: "b", table: "again", path: "/d/orders.parquet", format: "parquet" },
          { id: "c", table: "", path: "/d/x.csv", format: "csv" },
          { id: "d", table: "sheet", path: "/d/x.xlsx", format: "xlsx" },
          null,
        ],
        recent: [
          { path: "/d/orders.parquet", format: "parquet" },
          { path: "/d/old.csv", format: "csv" },
          { path: "/d/old.csv", format: "csv" },
          { path: 7, format: "csv" },
        ],
      }),
    );
    expect(saved.open.map((entry) => entry.id)).toEqual(["a"]);
    expect(saved.open[0].folder).toBe(false);
    // Open already, so not also "recent".
    expect(saved.recent).toEqual([{ path: "/d/old.csv", format: "csv", folder: false }]);
  });

  it("keeps the recents to their length", () => {
    const recent = Array.from({ length: 40 }, (_, i) => ({ path: `/d/${i}.csv`, format: "csv" }));
    expect(parseSaved(JSON.stringify({ recent })).recent).toHaveLength(MAX_RECENT);
  });
});

describe("recents", () => {
  const entry = (path: string) => ({ path, format: "csv" as const, folder: false });

  it("puts what was just closed first, once", () => {
    const list = withRecent([entry("/a.csv"), entry("/b.csv")], entry("/b.csv"));
    expect(list.map((item) => item.path)).toEqual(["/b.csv", "/a.csv"]);
    const full = Array.from({ length: MAX_RECENT }, (_, i) => entry(`/${i}.csv`));
    expect(withRecent(full, entry("/new.csv"))).toHaveLength(MAX_RECENT);
  });

  it("forgets a file once it is open again", () => {
    expect(withoutRecent([entry("/a.csv"), entry("/b.csv")], "/a.csv").map((item) => item.path)).toEqual(["/b.csv"]);
  });
});

describe("names", () => {
  it("names a path by its last part, on either separator", () => {
    expect(baseName("/data/sales/orders.parquet")).toBe("orders.parquet");
    expect(baseName("C:\\data\\logs\\")).toBe("logs");
    expect(baseName("orders.csv")).toBe("orders.csv");
    expect(parentHint("/home/ana/data/sales/orders.parquet")).toBe("data/sales");
    expect(parentHint("C:\\data\\orders.csv")).toBe("C:/data");
    expect(parentHint("orders.csv")).toBe("");
  });

  it("quotes a table name only when it has to", () => {
    expect(quoteIfNeeded("orders_2024")).toBe("orders_2024");
    expect(quoteIfNeeded("Orders")).toBe('"Orders"');
    expect(quoteIfNeeded('my "table"')).toBe('"my ""table"""');
    expect(starterQuery("orders")).toBe("SELECT *\nFROM orders\nLIMIT 100;");
  });

  it("says why a table cannot have a name", () => {
    expect(tableNameProblem("  ", [])).toBe("datafiles.name.empty");
    expect(tableNameProblem("Orders", ["orders"])).toBe("datafiles.name.taken");
    expect(tableNameProblem("cf_things", [])).toBe("datafiles.name.reserved");
    expect(tableNameProblem("orders", ["customers"])).toBeNull();
  });

  it("names an export after the table it reads", () => {
    expect(exportName("select * from Orders where x", ["customers", "orders"], "csv")).toBe("orders.csv");
    expect(exportName("select 1", ["orders"], "parquet")).toBe("result.parquet");
    // `reorders` is not `orders`.
    expect(exportName("select * from reorders", ["orders"], "json")).toBe("result.json");
    expect(exportName("select * from t", ["a.b(c"], "csv")).toBe("result.csv");
  });
});
