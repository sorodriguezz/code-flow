import { describe, expect, it } from "vitest";
import type { EngineCompaction } from "./engineCompaction";
import { compactionFigures, parseEngineCompaction, sinceEngineCompaction } from "./engineCompaction";

describe("parseEngineCompaction", () => {
  it("reads the stored JSON and an already parsed value", () => {
    const stored = '{"trigger":"auto","preTokens":152000,"postTokens":9100}';
    expect(parseEngineCompaction(stored)).toEqual({ trigger: "auto", preTokens: 152000, postTokens: 9100 });
    expect(parseEngineCompaction({ trigger: "manual" })).toEqual({ trigger: "manual", preTokens: null, postTokens: null });
  });

  it("drops what is absent or malformed", () => {
    expect(parseEngineCompaction(null)).toBeUndefined();
    expect(parseEngineCompaction("")).toBeUndefined();
    expect(parseEngineCompaction("{not json")).toBeUndefined();
    expect(parseEngineCompaction('{"preTokens":3}')).toBeUndefined();
  });
});

describe("compactionFigures", () => {
  it("says before and after only when both are known", () => {
    expect(compactionFigures({ trigger: "auto", preTokens: 152000, postTokens: 9100 })).toBe("152k → 9.1k");
    expect(compactionFigures({ trigger: "manual", preTokens: 152000, postTokens: null })).toBeNull();
  });
});

describe("sinceEngineCompaction", () => {
  const turns = [
    { content: "a" },
    { content: "b", engineCompaction: { trigger: "auto", preTokens: 150000, postTokens: 9000 } },
    { content: "c" },
  ];

  it("counts from the latest compaction of a live session, on top of what it kept", () => {
    const { messages, base } = sinceEngineCompaction(turns, true);
    expect(messages.map((m) => m.content)).toEqual(["b", "c"]);
    expect(base).toBe(9000);
  });

  it("counts everything for a fresh session or a thread that never compacted", () => {
    expect(sinceEngineCompaction(turns, false)).toEqual({ messages: turns, base: 0 });
    const never: { content: string; engineCompaction?: EngineCompaction }[] = [{ content: "a" }];
    expect(sinceEngineCompaction(never, true).base).toBe(0);
  });
});
