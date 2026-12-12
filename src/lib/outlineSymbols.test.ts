import { describe, expect, it } from "vitest";
import {
  filterOutline,
  flattenOutline,
  normalizeSymbols,
  siblingsAt,
  sortOutline,
  symbolChainAt,
  type RawDocumentSymbol,
} from "./outlineSymbols";

const range = (a: number, b: number, c = 1, d = 99) => ({ startLineNumber: a, startColumn: c, endLineNumber: b, endColumn: d });

const RAW: RawDocumentSymbol[] = [
  {
    name: "main",
    kind: 11,
    range: range(10, 20),
    children: [
      { name: "cache", kind: 12, range: range(11, 11, 5, 40) },
      { name: "hits", kind: 12, range: range(12, 12, 5, 40) },
    ],
  },
  {
    name: "Store",
    kind: 10,
    range: range(2, 6),
    selectionRange: { startLineNumber: 2, startColumn: 11 },
    children: [{ name: "get", kind: 5, range: range(3, 3, 5, 50) }],
  },
];

describe("outline symbols", () => {
  const tree = normalizeSymbols(RAW);

  it("orders every level by position and keeps the name's position", () => {
    expect(tree.map((s) => s.name)).toEqual(["Store", "main"]);
    expect(tree[0].nameColumn).toBe(11);
    expect(tree[1].children.map((s) => s.name)).toEqual(["cache", "hits"]);
  });

  it("gives the chain of symbols holding a position, outermost first", () => {
    expect(symbolChainAt(tree, 12, 10).map((s) => s.name)).toEqual(["main", "hits"]);
    expect(symbolChainAt(tree, 15, 1).map((s) => s.name)).toEqual(["main"]);
    expect(symbolChainAt(tree, 8, 1)).toEqual([]);
    // Before the column the variable starts at, only the function holds it.
    expect(symbolChainAt(tree, 11, 2).map((s) => s.name)).toEqual(["main"]);
  });

  it("filters keeping the parents of a match, ignoring case and accents", () => {
    const out = filterOutline(tree, "HIT");
    expect(out.map((s) => s.name)).toEqual(["main"]);
    expect(out[0].children.map((s) => s.name)).toEqual(["hits"]);
    expect(filterOutline(normalizeSymbols([{ name: "acción", kind: 11, range: range(1, 2) }]), "accion")).toHaveLength(1);
    expect(filterOutline(tree, "  ")).toHaveLength(2);
    expect(filterOutline(tree, "zzz")).toEqual([]);
  });

  it("sorts by name at every level, and flattens with depth", () => {
    const byName = sortOutline(tree, "name");
    expect(byName.map((s) => s.name)).toEqual(["main", "Store"]);
    expect(flattenOutline(byName).map((r) => `${r.depth}:${r.symbol.name}`)).toEqual(["0:main", "1:cache", "1:hits", "0:Store", "1:get"]);
  });

  it("names the siblings a crumb offers", () => {
    const chain = symbolChainAt(tree, 12, 10);
    expect(siblingsAt(tree, chain, 0).map((s) => s.name)).toEqual(["Store", "main"]);
    expect(siblingsAt(tree, chain, 1).map((s) => s.name)).toEqual(["cache", "hits"]);
  });
});
