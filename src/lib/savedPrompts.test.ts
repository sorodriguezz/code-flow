import { describe, expect, it } from "vitest";
import { matchPrompts, parseSavedPrompts, promptName, suggestPromptName, upsertPrompt } from "./savedPrompts";

describe("promptName", () => {
  it("makes one lowercase token out of what was typed", () => {
    expect(promptName("  /Revisión de Código!  ")).toBe("revision-de-codigo");
    expect(promptName("tests")).toBe("tests");
  });

  it("refuses an empty name and the app's own commands", () => {
    expect(promptName("   ")).toBeNull();
    expect(promptName("¿?")).toBeNull();
    expect(promptName("/clear")).toBeNull();
    expect(promptName("Compact")).toBeNull();
  });

  it("suggests a name from the first words", () => {
    expect(suggestPromptName("Explain this module and list its risks, please")).toBe("explain-this-module-and");
    expect(suggestPromptName("")).toBe("");
  });
});

describe("parseSavedPrompts", () => {
  it("reads a stored list and drops what is malformed or repeated", () => {
    const json = JSON.stringify([
      { name: "review", text: "Review the changes", savedAt: 5 },
      { name: "Review", text: "again" },
      { name: "empty", text: "  " },
      { name: 3, text: "x" },
      "nonsense",
      { name: "plan", text: "Write a plan" },
    ]);
    expect(parseSavedPrompts(json)).toEqual([
      { name: "review", text: "Review the changes", savedAt: 5 },
      { name: "plan", text: "Write a plan", savedAt: 0 },
    ]);
  });

  it("reads nothing from a missing or broken row", () => {
    expect(parseSavedPrompts(null)).toEqual([]);
    expect(parseSavedPrompts("{")).toEqual([]);
    expect(parseSavedPrompts('{"a":1}')).toEqual([]);
  });
});

describe("upsertPrompt and matchPrompts", () => {
  const list = [
    { name: "review", text: "a", savedAt: 1 },
    { name: "pre-review", text: "b", savedAt: 2 },
    { name: "plan", text: "c", savedAt: 3 },
  ];

  it("replaces a prompt of the same name and puts the newest first", () => {
    const next = upsertPrompt(list, { name: "plan", text: "new", savedAt: 9 });
    expect(next.map((p) => p.name)).toEqual(["plan", "review", "pre-review"]);
    expect(next[0].text).toBe("new");
  });

  it("matches by what was typed, names that start with it first", () => {
    expect(matchPrompts(list, "rev").map((p) => p.name)).toEqual(["review", "pre-review"]);
    expect(matchPrompts(list, "").length).toBe(3);
    expect(matchPrompts(list, "zzz")).toEqual([]);
  });
});
