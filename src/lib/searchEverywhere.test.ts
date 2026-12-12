import { describe, expect, it } from "vitest";
import {
  cycleTab,
  groupAll,
  highlightRuns,
  languageOf,
  matchLabel,
  parseQuery,
  passesLanguages,
  previewWindow,
  rankFiles,
  topLanguages,
} from "./searchEverywhere";

describe("parseQuery", () => {
  it("reads the prefixes", () => {
    expect(parseQuery("/organizar")).toEqual({ tab: "actions", text: "organizar", mode: "normal" });
    expect(parseQuery("#LspClient")).toEqual({ tab: "symbols", text: "LspClient", mode: "normal" });
    expect(parseQuery('"use client"')).toEqual({ tab: "text", text: "use client", mode: "exact" });
    expect(parseQuery('"half typed')).toEqual({ tab: "text", text: "half typed", mode: "exact" });
    expect(parseQuery("?")).toEqual({ tab: null, text: "", mode: "help" });
    expect(parseQuery("layout")).toEqual({ tab: null, text: "layout", mode: "normal" });
  });

  it("goes to a line, with or without a column, and waits for the number", () => {
    expect(parseQuery(":42")).toMatchObject({ mode: "line", line: 42, column: undefined });
    expect(parseQuery(":42:7")).toMatchObject({ mode: "line", line: 42, column: 7 });
    expect(parseQuery(":")).toMatchObject({ mode: "line", line: undefined });
    expect(parseQuery(":abc").mode).toBe("normal");
  });
});

describe("matchLabel", () => {
  it("prefers a prefix, then a substring, then word starts", () => {
    const prefix = matchLabel("lay", "layoutPostit")!;
    const inside = matchLabel("lay", "relayout")!;
    expect(prefix.score).toBeGreaterThan(inside.score);
    expect(prefix.hits).toEqual([0, 1, 2]);
  });

  it("finds camelCase by its humps", () => {
    const m = matchLabel("upS", "usePostitsStore")!;
    expect(m.hits).toEqual([0, 3, 10]);
    expect(matchLabel("xyz", "usePostitsStore")).toBeNull();
  });

  it("splits a label into runs for drawing", () => {
    expect(highlightRuns("layout", [0, 1])).toEqual([
      { text: "la", hit: true },
      { text: "yout", hit: false },
    ]);
  });
});

describe("rankFiles", () => {
  const paths = ["src/state/postitsStore.ts", "src/components/postits/PostitsOverlay.tsx", "README.md", "src/lib/fuzzyPath.ts"];

  it("ranks by the quick-open score and marks the name's matched letters", () => {
    const rows = rankFiles(paths, "postitsstore", { max: 10 });
    expect(rows[0].path).toBe("src/state/postitsStore.ts");
    expect(rows[0].hits.length).toBe("postitsstore".length);
  });

  it("with no query, lists the recent files and then the changed ones", () => {
    const rows = rankFiles(paths, "", { recent: ["README.md"], changed: new Set(["src/lib/fuzzyPath.ts", "gone.ts"]), max: 10 });
    expect(rows.map((r) => r.path)).toEqual(["README.md", "src/lib/fuzzyPath.ts"]);
    expect(rows[0].recent).toBe(true);
    expect(rows[1].changed).toBe(true);
  });

  it("caps the rows", () => {
    expect(rankFiles(paths, "s", { max: 2 })).toHaveLength(2);
  });
});

describe("languages", () => {
  it("names a file's language and filters by it", () => {
    expect(languageOf("a/b/App.tsx")).toBe("TSX");
    expect(languageOf("Makefile")).toBeNull();
    expect(passesLanguages("x.rs", new Set(["Rust"]))).toBe(true);
    expect(passesLanguages("x.ts", new Set(["Rust"]))).toBe(false);
    expect(passesLanguages("Makefile", new Set())).toBe(true);
  });

  it("orders the chips by how many files each language has", () => {
    expect(topLanguages(["a.ts", "b.ts", "c.rs", "d.md", "e.ts", "f.rs"], 2)).toEqual(["TypeScript", "Rust"]);
  });
});

describe("groupAll", () => {
  it("keeps each kind's first rows, counts the rest and drops empty kinds", () => {
    const sections = groupAll(
      { files: [1, 2, 3, 4, 5, 6], symbols: [], text: [1], actions: [1, 2, 3, 4] },
      { files: 4, symbols: 4, text: 3, actions: 3 },
    );
    expect(sections.map((s) => [s.tab, s.rows.length, s.more])).toEqual([
      ["files", 4, 2],
      ["text", 1, 0],
      ["actions", 3, 1],
    ]);
  });
});

describe("cycleTab and previewWindow", () => {
  it("wraps around the tabs both ways", () => {
    expect(cycleTab("actions", 1)).toBe("all");
    expect(cycleTab("all", -1)).toBe("actions");
  });

  it("centres the preview on the line, inside the file", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join("\n");
    const { start, lines } = previewWindow(text, 50, 10);
    expect(start).toBe(45);
    expect(lines[50 - start]).toBe("line 50");
    expect(previewWindow("a\nb", 9, 10)).toEqual({ start: 1, lines: ["a", "b"] });
  });
});
