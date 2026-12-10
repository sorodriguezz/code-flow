import { describe, expect, it } from "vitest";
import { choiceOn, parseChatSubagents, subagentCaps, subagentsArg } from "./chatSubagents";

describe("chatSubagents", () => {
  it("keeps only the valid parts of a stored choice", () => {
    expect(parseChatSubagents({ model: "haiku", max: 2 })).toEqual({ model: "haiku", max: 2 });
    expect(parseChatSubagents({ model: "gpt-5", max: 3 })).toEqual({ max: 3 });
    expect(parseChatSubagents({ model: "inherit", max: 500 })).toEqual({ model: "inherit" });
    expect(parseChatSubagents({ model: 1, max: "2" })).toBeNull();
    expect(parseChatSubagents("haiku")).toBeNull();
    expect(parseChatSubagents(null)).toBeNull();
  });

  it("keeps a model of another provider with the provider it belongs to", () => {
    expect(parseChatSubagents({ model: "gpt-6.2-luna", modelProvider: "codex" })).toEqual({ model: "gpt-6.2-luna", modelProvider: "codex" });
    expect(parseChatSubagents({ model: "a b", modelProvider: "codex" })).toBeNull();
    expect(parseChatSubagents({ off: true })).toEqual({ off: true });
  });

  it("sends nothing when the conversation chose nothing", () => {
    expect(subagentsArg(undefined)).toBeNull();
    expect(subagentsArg({ model: undefined, max: undefined })).toBeNull();
    expect(subagentsArg({ max: 0 })).toEqual({ model: undefined, modelProvider: undefined, max: 0, off: undefined });
    expect(subagentsArg({ model: "opus" })).toEqual({ model: "opus", modelProvider: undefined, max: undefined, off: undefined });
  });

  it("shows on each provider only what that provider can take", () => {
    expect(subagentCaps("gemini")).toBeNull();
    const codex = { model: "gpt-6.2-luna", modelProvider: "codex", max: 2 };
    expect(choiceOn(codex, "codex")).toEqual({ model: "gpt-6.2-luna", modelProvider: "codex", max: 2, off: undefined });
    expect(choiceOn(codex, "claude").model).toBeUndefined();
    expect(choiceOn(codex, "opencode")).toEqual({ model: undefined, modelProvider: undefined, max: undefined, off: undefined });
    expect(choiceOn({ off: true }, "grok").off).toBe(true);
  });
});
