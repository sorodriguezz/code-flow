import { describe, expect, it } from "vitest";
import { buildPlan } from "./AiCursor";
import { compactionSignal } from "../../lib/agentLog";
import type { DesignDoc, DesignNode } from "../../types/design";

const node = (id: string, children: DesignNode[] = []): DesignNode => ({ id, type: "frame", children });
const doc = (screens: Array<{ id: string; root: DesignNode }>): DesignDoc =>
  ({ pages: [{ id: "p", name: "P", screens: screens.map((s) => ({ ...s, name: s.id, width: 390, breakpoints: [], x: 0, y: 0 })) }], components: [], tokens: {}, flows: [] }) as unknown as DesignDoc;

describe("buildPlan", () => {
  it("drops a new screen first, then its nodes top-down, then touches changed ones", () => {
    const before = doc([{ id: "s1", root: node("r1", [node("a")]) }]);
    const after = doc([
      { id: "s1", root: node("r1", [node("a"), node("b", [node("b1")])]) },
      { id: "s2", root: node("r2", [node("c")]) },
    ]);
    const plan = buildPlan(before, after, [{ op: "update_node", id: "a", style: { color: "red" } }]);
    expect(plan.map((x) => `${x.screen ? "screen:" : x.touch ? "touch:" : ""}${x.id}`)).toEqual(["b", "b1", "screen:s2", "r2", "c", "touch:a"]);
  });

  it("drops deep trees by their upper levels when they are too big to place one by one", () => {
    const leaves = Array.from({ length: 60 }, (_, i) => node(`leaf${i}`));
    const before = doc([{ id: "s1", root: node("r1") }]);
    const after = doc([{ id: "s1", root: node("r1", [node("box", leaves)]) }]);
    const plan = buildPlan(before, after, []);
    expect(plan.map((x) => x.id)).toEqual(["box"]);
  });
});

describe("compactionSignal", () => {
  it("reads Claude Code's compaction status lines", () => {
    expect(compactionSignal('{"type":"system","subtype":"status","status":"compacting","session_id":"s"}')).toBe(true);
    expect(compactionSignal('{"type":"system","subtype":"status","status":null,"compact_result":"success"}')).toBe(false);
    expect(compactionSignal('{"type":"system","subtype":"compact_boundary","compact_metadata":{}}')).toBe(false);
    expect(compactionSignal('{"type":"assistant","message":{"content":[{"type":"text","text":"compacting"}]}}')).toBe(null);
    expect(compactionSignal("plain compact text")).toBe(null);
  });
});
