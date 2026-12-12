import { describe, expect, it } from "vitest";
import { applyConflictEdit, conflictEdit } from "./conflictInline";
import { parseConflicts, resolveBlock, type ConflictChoice } from "./conflictMarkers";

const CHOICES: ConflictChoice[] = ["ours", "theirs", "both-ours-first", "both-theirs-first"];

function check(text: string) {
  const blocks = parseConflicts(text);
  const lineCount = text.split(/\r?\n/).length;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  for (const block of blocks) {
    for (const choice of CHOICES) {
      const edit = conflictEdit(lineCount, block, choice, eol);
      expect(applyConflictEdit(text, edit)).toBe(resolveBlock(text, block, choice));
    }
  }
  return blocks.length;
}

describe("conflictEdit", () => {
  it("matches resolveBlock for a block in the middle, in every mode", () => {
    const text = ["top", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> feature", "bottom", ""].join("\n");
    expect(check(text)).toBe(1);
  });

  it("matches for a block that runs to the last line, with no newline after it", () => {
    const text = ["top", "<<<<<<< HEAD", "ours", "=======", "theirs", ">>>>>>> feature"].join("\n");
    expect(check(text)).toBe(1);
  });

  it("keeps CRLF line endings", () => {
    const text = ["a", "<<<<<<< HEAD", "x", "=======", "y", ">>>>>>> b", "c"].join("\r\n");
    expect(check(text)).toBe(1);
  });

  it("handles an empty side, and a block that is the whole file", () => {
    expect(check(["<<<<<<< HEAD", "=======", "only theirs", ">>>>>>> f"].join("\n"))).toBe(1);
    expect(check(["start", "<<<<<<< HEAD", "=======", ">>>>>>> f"].join("\n"))).toBe(1);
    expect(check(["<<<<<<< HEAD", "=======", ">>>>>>> f", "after"].join("\n"))).toBe(1);
  });

  it("resolves a diff3 block without leaving its base", () => {
    const text = ["<<<<<<< HEAD", "ours", "||||||| base", "base", "=======", "theirs", ">>>>>>> f", "end", ""].join("\n");
    expect(check(text)).toBe(1);
    const [block] = parseConflicts(text);
    expect(applyConflictEdit(text, conflictEdit(9, block, "theirs", "\n"))).toBe("theirs\nend\n");
  });
});
