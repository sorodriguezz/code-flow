import { describe, expect, it } from "vitest";
import { TOOL_INPUT, toolById } from "./catalog";
import { TOOL_HELP, toolHelp } from "./help";

describe("TOOL_HELP", () => {
  it("only describes tools the catalog has", () => {
    for (const id of Object.keys(TOOL_HELP)) expect(toolById(id), id).toBeDefined();
  });

  it("gives every guide row a cell per column", () => {
    for (const [id, help] of Object.entries(TOOL_HELP)) {
      for (const row of help.guide?.rows ?? []) expect(row.length, id).toBe(help.guide!.columns.length);
    }
  });

  // «Cargar ejemplo» that leaves the tool's main input empty looks like a button that did nothing.
  it("fills the tool's main input with its example", () => {
    for (const [id, help] of Object.entries(TOOL_HELP)) {
      if (!help.example || typeof help.example === "function") continue;
      const field = TOOL_INPUT[id]?.field;
      if (field) expect(help.example[field], id).toBeTruthy();
    }
  });

  it("answers with nothing, rather than failing, for a tool without an entry", () => {
    expect(toolHelp("ports")).toEqual({});
  });
});
