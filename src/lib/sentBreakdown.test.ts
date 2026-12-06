import { describe, expect, it } from "vitest";
import { sentBreakdown, sentDays } from "./sentBreakdown";
import type { SentTotal } from "./tauri/commands";

const total = (kind: string, chars: number, extra: Partial<SentTotal> = {}): SentTotal => ({
  provider: "claude",
  task: "chat",
  kind,
  runs: 1,
  chars,
  heldRuns: 0,
  heldChars: 0,
  ...extra,
});

describe("what the app added, by kind", () => {
  it("sums a kind over engines and features, heaviest first", () => {
    const breakdown = sentBreakdown([
      total("rules", 300),
      total("context", 4_000, { provider: "codex" }),
      total("context", 6_000, { task: "review-pr", runs: 2 }),
    ]);
    expect(breakdown.rows.map((row) => [row.kind, row.chars, row.runs])).toEqual([
      ["context", 10_000, 3],
      ["rules", 300, 1],
    ]);
    expect(breakdown.added).toBe(10_300);
  });

  it("keeps the question apart: it is what the rest is read against, not something added", () => {
    const breakdown = sentBreakdown([total("question", 500), total("system", 1_500)]);
    expect(breakdown.rows.map((row) => row.kind)).toEqual(["system"]);
    expect(breakdown.question).toBe(500);
    expect(breakdown.added).toBe(1_500);
  });

  it("says how much the sessions kept from being sent again", () => {
    const breakdown = sentBreakdown([total("context", 1_000, { heldRuns: 3, heldChars: 3_000 }), total("rules", 0, { runs: 0, heldRuns: 2, heldChars: 600 })]);
    expect(breakdown.held).toBe(3_600);
    expect(breakdown.heldShare).toBe(78);
    // Held every time it came up: still a row, so the saving has a name.
    expect(breakdown.rows.map((row) => row.kind)).toEqual(["context", "rules"]);
  });

  it("is empty when nothing ran", () => {
    expect(sentBreakdown([])).toEqual({ rows: [], added: 0, question: 0, held: 0, heldShare: 0 });
  });
});

describe("the days asked for", () => {
  it("is a whole day for anything shorter, and the window otherwise", () => {
    expect(sentDays(5)).toBe(1);
    expect(sentDays(24)).toBe(1);
    expect(sentDays(24 * 7)).toBe(7);
    expect(sentDays(24 * 30)).toBe(30);
  });
});
