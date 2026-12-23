import { describe, expect, it } from "vitest";
import type { DbDataTab } from "../../state/dbStore";
import { checkJson, prettyJson } from "./cellJson";
import { rankMatches } from "./explorerSearch";
import { clampSideWidth, resultsBeside } from "./resultsLayout";
import { stagedChanges } from "./stagedChanges";

const tab = (over: Partial<DbDataTab>) =>
  ({
    offset: 100,
    columns: [{ name: "id", column: { primary_key: true } }, { name: "estado" }],
    result: {
      columns: [{ name: "id", type_name: "int4" }, { name: "estado", type_name: "text" }],
      rows: [["7", "nuevo"], ["8", null]],
      documents: [],
    },
    pending: {},
    deleted: [],
    inserted: [],
    replaced: {},
    insertedDocs: [],
    ...over,
  }) as unknown as DbDataTab;

describe("staged changes in words", () => {
  it("follows the order the statements run in", () => {
    const changes = stagedChanges(tab({ pending: { "1:estado": "pagado", "0:estado": null }, deleted: [0], inserted: [[null, "nuevo"], [null, null]] }));
    expect(changes.map((change) => [change.kind, change.row])).toEqual([["update", "id 8"], ["delete", "id 7"], ["insert", ""]]);
    expect(changes[0].cells).toEqual([{ column: "estado", before: null, after: "pagado" }]);
    expect(changes[2].cells).toEqual([{ column: "estado", before: null, after: "nuevo" }]);
  });
  it("names a keyless row by its number in the table", () => {
    const keyless = tab({ pending: { "1:estado": "x" } });
    keyless.columns = [];
    expect(stagedChanges(keyless)[0].row).toBe("#102");
  });
});

describe("JSON in a cell", () => {
  it("blocks a broken document only where it has to be one", () => {
    expect(checkJson('{"a":1', "jsonb", '{"a":1}')).toBe("broken");
    expect(checkJson('{"a":1', "text", '{"a":1}')).toBe("broken");
    expect(checkJson("[nota] algo", "text", "hola")).toBeNull();
    expect(checkJson("12", "json", null)).toBe("ok");
  });
  it("never rewrites a number JavaScript cannot hold", () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('{"id":12345678901234567890}')).toBeNull();
  });
});

describe("the explorer's search", () => {
  it("puts whole names and beginnings first, and says how many there were", () => {
    const items = ["mi_pago", "repago", "pagos", "pago"].map((text) => ({ text }));
    expect(rankMatches(items, " PAGO ", 3)).toEqual({ items: [{ text: "pago" }, { text: "pagos" }, { text: "mi_pago" }], total: 4 });
    expect(rankMatches(items, "", 3).total).toBe(0);
  });
});

describe("where results go", () => {
  it("chooses by the console's own width, and never leaves half a column", () => {
    expect([resultsBeside("auto", 1499), resultsBeside("auto", 1500), resultsBeside("below", 3000), resultsBeside("side", 900), resultsBeside("side", 600)]).toEqual([
      false, true, false, true, false,
    ]);
    expect(clampSideWidth(2000, 1600)).toBe(1280);
    expect(clampSideWidth(100, 1600)).toBe(320);
  });
});
