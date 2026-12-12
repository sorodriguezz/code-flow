import { describe, expect, it } from "vitest";
import {
  applyFixes,
  countMessages,
  disableComment,
  eslintCanLint,
  fixesForRule,
  toMarkers,
  toProblems,
  type EslintMessage,
} from "./eslint";

const msg = (over: Partial<EslintMessage>): EslintMessage => ({
  ruleId: "no-var",
  severity: 2,
  message: "Unexpected var.",
  line: 1,
  column: 1,
  endLine: 1,
  endColumn: 4,
  fatal: false,
  fix: null,
  suggestions: [],
  ...over,
});

const lines = (text: string) => {
  const all = text.split("\n");
  return { getLineCount: () => all.length, getLineMaxColumn: (n: number) => all[n - 1].length + 1 };
};

describe("eslintCanLint", () => {
  it("asks about script and component files only", () => {
    for (const path of ["a.js", "src/b.tsx", "c.mjs", "d.vue", "e.svelte", "f.cts"]) expect(eslintCanLint(path)).toBe(true);
    for (const path of ["a.css", "b.json", "README.md", "types.d.ts", "x.d.mts", "Makefile"]) expect(eslintCanLint(path)).toBe(false);
  });
});

describe("toMarkers", () => {
  it("maps severities, links the rule to its docs and keeps the range", () => {
    const [marker] = toMarkers([msg({ fix: { range: [0, 3], text: "let" } })], { "no-var": { docsUrl: "https://x/no-var", fixable: true } }, lines("var a = 1;"));
    expect(marker).toEqual({
      startLineNumber: 1,
      startColumn: 1,
      endLineNumber: 1,
      endColumn: 4,
      message: "Unexpected var.",
      severity: "error",
      source: "eslint",
      code: { value: "no-var", target: "https://x/no-var" },
    });
  });

  it("underlines to the end of the line when ESLint gives no end, and clamps past the text", () => {
    const [parse, past] = toMarkers(
      [
        msg({ ruleId: null, fatal: true, severity: 2, line: 2, column: 3, endLine: null, endColumn: null, message: "Parsing error" }),
        msg({ severity: 1, line: 9, column: 1, endLine: 9, endColumn: 1 }),
      ],
      {},
      lines("const a = 1;\nlet = ;"),
    );
    expect(parse).toMatchObject({ startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 8, severity: "error" });
    expect(parse.code).toBeUndefined();
    expect(past).toMatchObject({ startLineNumber: 2, endLineNumber: 2, severity: "warning", code: "no-var" });
    expect(past.endColumn).toBeGreaterThan(past.startColumn);
  });
});

describe("toProblems and counts", () => {
  it("lists every message for the Problems panel", () => {
    const messages = [msg({ fix: { range: [0, 3], text: "let" } }), msg({ severity: 1, ruleId: "eqeqeq", endLine: null, endColumn: null })];
    expect(toProblems(messages)).toEqual([
      { line: 1, column: 1, endLine: 1, endColumn: 4, severity: "error", message: "Unexpected var.", code: "no-var", source: "eslint" },
      { line: 1, column: 1, endLine: 1, endColumn: 1, severity: "warning", message: "Unexpected var.", code: "eqeqeq", source: "eslint" },
    ]);
    expect(countMessages(messages)).toEqual({ errors: 1, warnings: 1, fixable: 1 });
  });
});

describe("fixesForRule", () => {
  it("keeps one rule's fixes in order and drops the ones that overlap", () => {
    const text = "var a; var b; var c;";
    const fixes = fixesForRule(
      [
        msg({ fix: { range: [14, 17], text: "let" } }),
        msg({ fix: { range: [0, 3], text: "let" } }),
        msg({ fix: { range: [1, 5], text: "X" } }),
        msg({ ruleId: "other", fix: { range: [7, 10], text: "const" } }),
        msg({ fix: null }),
      ],
      "no-var",
    );
    expect(fixes.map((f) => f.range[0])).toEqual([0, 14]);
    expect(applyFixes(text, fixes)).toBe("let a; var b; let c;");
  });
});

describe("disableComment", () => {
  it("writes the comment the file's syntax needs, indented like the line", () => {
    expect(disableComment("    var a = 1;", null, "no-var", "a.ts")).toEqual({ kind: "insert", text: "    // eslint-disable-next-line no-var" });
    expect(disableComment("      <img src={x} />", "    <div>", "jsx-a11y/alt-text", "Card.tsx")).toEqual({
      kind: "insert",
      text: "      {/* eslint-disable-next-line jsx-a11y/alt-text */}",
    });
    expect(disableComment("  <img :src=\"x\">", null, "vue/no-v-html", "A.vue")).toEqual({
      kind: "insert",
      text: "  <!-- eslint-disable-next-line vue/no-v-html -->",
    });
  });

  it("extends a comment that is already there instead of stacking another", () => {
    expect(disableComment("  var a;", "  // eslint-disable-next-line eqeqeq", "no-var", "a.js")).toEqual({
      kind: "replace",
      text: "  // eslint-disable-next-line eqeqeq, no-var",
    });
    expect(disableComment("  <b/>", "  {/* eslint-disable-next-line react/no-x */}", "no-var", "a.jsx")).toEqual({
      kind: "replace",
      text: "  {/* eslint-disable-next-line react/no-x, no-var */}",
    });
    expect(disableComment("  var a;", "  // eslint-disable-next-line no-var", "no-var", "a.js")).toEqual({
      kind: "replace",
      text: "  // eslint-disable-next-line no-var",
    });
  });
});
