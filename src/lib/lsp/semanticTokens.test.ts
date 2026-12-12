import { describe, expect, it } from "vitest";
import { remapSemanticTokens, SEMANTIC_LEGEND } from "./semanticTokens";

const idx = (name: string) => SEMANTIC_LEGEND.tokenTypes.indexOf(name);

describe("remapSemanticTokens", () => {
  const legend = { tokenTypes: ["function", "lifetimeish", "parameter", "macro"], tokenModifiers: ["mutable"] };

  it("maps each server type to the legend's name and clears modifiers", () => {
    // line 0 col 4 len 3 function, then same line col 10 len 1 parameter (mod 1)
    const out = remapSemanticTokens([0, 4, 3, 0, 0, 0, 6, 1, 2, 1], legend);
    expect([...out]).toEqual([0, 4, 3, idx("function"), 0, 0, 6, 1, idx("variable"), 0]);
  });

  it("drops a type with no counterpart and rebases the next token on the last one kept", () => {
    // t1: line 1 col 2; dropped: line 1 col 8; t3: line 1 col 12 (delta 4 from dropped)
    const out = remapSemanticTokens([1, 2, 3, 0, 0, 0, 6, 2, 1, 0, 0, 4, 5, 3, 0], legend);
    expect([...out]).toEqual([1, 2, 3, idx("function"), 0, 0, 10, 5, idx("function"), 0]);
  });

  it("rebases across lines when the dropped token started a line", () => {
    // t1 line 0 col 1; dropped on line 2 col 5; t3 on line 2 col 9 → delta line 2, char 9 (absolute)
    const out = remapSemanticTokens([0, 1, 2, 0, 0, 2, 5, 1, 1, 0, 0, 4, 2, 2, 0], legend);
    expect([...out]).toEqual([0, 1, 2, idx("function"), 0, 2, 9, 2, idx("variable"), 0]);
  });

  it("ignores a trailing partial group", () => {
    expect([...remapSemanticTokens([0, 1, 2, 0, 0, 1, 2], legend)]).toEqual([0, 1, 2, idx("function"), 0]);
  });
});
