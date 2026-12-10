import { describe, expect, it } from "vitest";
import { parseChatSubagents, subagentsArg } from "./chatSubagents";

describe("chatSubagents", () => {
  it("keeps only the valid parts of a stored choice", () => {
    expect(parseChatSubagents({ model: "haiku", max: 2 })).toEqual({ model: "haiku", max: 2 });
    expect(parseChatSubagents({ model: "gpt-5", max: 3 })).toEqual({ max: 3 });
    expect(parseChatSubagents({ model: "inherit", max: 500 })).toEqual({ model: "inherit" });
    expect(parseChatSubagents({ model: 1, max: "2" })).toBeNull();
    expect(parseChatSubagents("haiku")).toBeNull();
    expect(parseChatSubagents(null)).toBeNull();
  });

  it("sends nothing when the conversation chose nothing", () => {
    expect(subagentsArg(undefined)).toBeNull();
    expect(subagentsArg({ model: undefined, max: undefined })).toBeNull();
    expect(subagentsArg({ max: 0 })).toEqual({ model: undefined, max: 0 });
    expect(subagentsArg({ model: "opus" })).toEqual({ model: "opus", max: undefined });
  });
});
