import { describe, expect, it } from "vitest";
import { normalizeWorkspaceSymbols, symbolKindName } from "./workspaceSymbols";

describe("normalizeWorkspaceSymbols", () => {
  const repo = "/home/me/app";

  it("turns server answers into repo-relative, 1-based hits and drops what is outside the repo", () => {
    const hits = normalizeWorkspaceSymbols(
      repo,
      [
        { name: "Store", kind: 11, containerName: "", location: { uri: "file:///home/me/app/src/store.rs", range: { start: { line: 2, character: 4 }, end: { line: 2, character: 9 } } } },
        { name: "HashMap", kind: 23, location: { uri: "file:///home/me/.rustup/std/collections.rs", range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } } },
        { name: "main", kind: 12, containerName: "app", location: { uri: "file:///home/me/app/src/main.rs" } },
      ],
      "rust-analyzer",
    );
    expect(hits).toEqual([
      { name: "Store", kind: "interface", path: "src/store.rs", line: 3, column: 5, container: undefined, source: "rust-analyzer" },
      { name: "main", kind: "function", path: "src/main.rs", line: 1, column: 1, container: "app", source: "rust-analyzer" },
    ]);
  });

  it("lists a symbol two servers report once", () => {
    const seen = new Set<string>();
    const symbol = { name: "load", kind: 12, location: { uri: "file:///home/me/app/a.py", range: { start: { line: 4, character: 0 }, end: { line: 4, character: 4 } } } };
    expect(normalizeWorkspaceSymbols(repo, [symbol], "pyright", seen)).toHaveLength(1);
    expect(normalizeWorkspaceSymbols(repo, [symbol], "ruff", seen)).toHaveLength(0);
  });

  it("survives an empty or null answer", () => {
    expect(normalizeWorkspaceSymbols(repo, null, "gopls")).toEqual([]);
  });

  it("names kinds", () => {
    expect(symbolKindName(5)).toBe("class");
    expect(symbolKindName(23)).toBe("struct");
    expect(symbolKindName(undefined)).toBe("function");
  });
});
