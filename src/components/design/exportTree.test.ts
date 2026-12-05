import { describe, expect, it } from "vitest";
import { initiallyOpen, marksReplaced, treeRows } from "./exportTree";

const paths = ["tokens.css", "components/Boton.tsx", "components/Boton.module.css", "components/Campo.tsx", "assets/logo.svg", "Ingreso.tsx"];
const entries = marksReplaced(paths, ["src/design/components/Boton.tsx", "src/design/Ingreso.tsx"]);

describe("marksReplaced", () => {
  it("matches the preview's folder-prefixed paths to the files", () => {
    expect(entries.filter((e) => e.replaces).map((e) => e.path)).toEqual(["components/Boton.tsx", "Ingreso.tsx"]);
  });
});

describe("treeRows", () => {
  it("lists folders first with their counts, files only when open, then the top files", () => {
    const rows = treeRows(entries, { query: "", filter: "all", open: new Set(["components"]) });
    expect(rows.map((r) => (r.kind === "folder" ? `[${r.name} ${r.count}/${r.replacing}]` : r.name))).toEqual([
      "[assets 1/0]",
      "[components 3/1]",
      "Boton.tsx",
      "Boton.module.css",
      "Campo.tsx",
      "tokens.css",
      "Ingreso.tsx",
    ]);
  });

  it("opens the folders a search finds something in", () => {
    const rows = treeRows(entries, { query: "campo", filter: "all", open: new Set() });
    expect(rows.map((r) => (r.kind === "folder" ? r.key : r.path))).toEqual(["components", "components/Campo.tsx"]);
  });

  it("filters by what writing does to each file", () => {
    const replace = treeRows(entries, { query: "", filter: "replace", open: new Set(["components"]) });
    expect(replace.filter((r) => r.kind === "file").map((r) => (r.kind === "file" ? r.path : ""))).toEqual(["components/Boton.tsx", "Ingreso.tsx"]);
    const fresh = treeRows(entries, { query: "", filter: "fresh", open: new Set() });
    expect(fresh.some((r) => r.kind === "file" && r.replaces)).toBe(false);
  });

  it("nests folders inside folders", () => {
    const rows = treeRows(marksReplaced(["a/b/c.tsx"], []), { query: "", filter: "all", open: new Set(["a", "a/b"]) });
    expect(rows.map((r) => `${r.depth}:${r.kind === "folder" ? r.key : r.path}`)).toEqual(["0:a", "1:a/b", "2:a/b/c.tsx"]);
  });
});

describe("initiallyOpen", () => {
  it("opens every folder of a short export and none of a long one", () => {
    expect([...initiallyOpen(paths)].sort()).toEqual(["assets", "components"]);
    expect(initiallyOpen(paths, 3).size).toBe(0);
  });
});
