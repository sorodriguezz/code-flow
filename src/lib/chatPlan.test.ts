import { describe, expect, it } from "vitest";
import { activePlan, adjustMessage, freshPlanState, planProgress, readPlanState, segmentMessage, segmentStatus, segmentsOf, splitPlan, type PlanState } from "./chatPlan";

const block = (body: unknown, tag = "plan") => `Enfoque.\n\n\`\`\`${tag}\n${JSON.stringify(body)}\n\`\`\``;
const STEPS = { pasos: [{ titulo: "Uno", detalle: "a", archivos: ["a.ts"] }, { titulo: "Dos" }, { titulo: "Tres" }] };
const WORDS = { runAll: "TODO", runSome: "SOLO", stopAfter: "ALTO", comment: "Nota" };
const planOf = (text: string) => splitPlan(text).plan!;
const state = (change: (s: PlanState) => void = () => {}) => {
  const fresh = freshPlanState(planOf(block(STEPS)));
  change(fresh);
  return fresh;
};
const user = (content: string) => ({ role: "user", content });
const answer = (extra = {}) => ({ role: "assistant", content: "ok", ...extra });

describe("splitPlan", () => {
  it("takes the block out of the text and reads its steps", () => {
    const { text, plan } = splitPlan(block(STEPS));
    expect(text).toBe("Enfoque.");
    expect(plan?.steps[0]).toEqual({ title: "Uno", detail: "a", files: ["a.ts"] });
  });
  it("reads what a model writes instead: English keys, bare strings, a json fence", () => {
    expect(planOf(block({ steps: [{ title: "A", description: "b", files: "x" }] })).steps[0]).toEqual({ title: "A", detail: "b", files: ["x"] });
    expect(planOf(block(["A", "B"])).steps).toHaveLength(2);
    expect(planOf(block(STEPS, "json")).steps).toHaveLength(3);
  });
  it("leaves alone a block that is broken, unfinished or somebody else's", () => {
    for (const text of ["```plan\n{nope\n```", "```plan\n{\"pasos\": [", block({ steps: ["a", "b"] }, "json"), block({ steps: [{ name: "checkout" }] }, "json"), block({ pasos: [] })])
      expect(splitPlan(text)).toEqual({ text, plan: null });
  });
  it("names the same plan the same, and another one differently", () => {
    expect(planOf(block(STEPS)).key).toBe(planOf(`otra cosa\n${block(STEPS)}`).key);
    expect(planOf(block({ pasos: ["Uno"] })).key).not.toBe(planOf(block({ pasos: ["Dos"] })).key);
  });
});

describe("the run", () => {
  it("cuts at each pause, and not after the last step", () => {
    const s = state((x) => ((x.steps[0].pauseAfter = true), (x.steps[2].pauseAfter = true)));
    expect(segmentsOf(s.steps).map((g) => g.length)).toEqual([1, 2]);
    expect(segmentsOf(s.steps, true).map((g) => g.length)).toEqual([3]);
  });
  it("says to stop only when more comes after, and carries the comments", () => {
    const s = state((x) => (x.steps[0].comment = "ojo"));
    const first = segmentMessage(s, s.steps.slice(0, 1), true, WORDS);
    expect(first).toContain("SOLO");
    expect(first).toContain("ALTO");
    expect(first).toContain("Nota: ojo");
    expect(segmentMessage(s, s.steps.slice(1), false, WORDS)).toContain("2. Dos");
    expect(segmentMessage(s, s.steps, false, WORDS)).toMatch(/^TODO/);
    expect(adjustMessage(s, "AJUSTA", "Nota")).toContain("Nota: ojo");
  });
  it("reads how each stretch went off the transcript", () => {
    const segment = { ids: ["s1"], text: "va" };
    expect(segmentStatus([], segment)).toBe("missing");
    expect(segmentStatus([user("va")], segment)).toBe("running");
    expect(segmentStatus([user("va"), answer()], segment)).toBe("done");
    expect(segmentStatus([user("va"), answer({ isError: true })], segment)).toBe("failed");
    expect(segmentStatus([user("va"), answer({ isCancelled: true })], segment)).toBe("stopped");
  });
  it("waits after a stretch, stops at one that failed, and goes back with the conversation", () => {
    const s = state((x) => (x.sent = [{ ids: ["s1"], text: "va" }]));
    const at = (messages: ReturnType<typeof answer>[], sending = false) => planProgress(s, messages, sending);
    expect(at([user("va"), answer()]).phase).toBe("paused");
    expect(at([user("va"), answer()]).pending.map((p) => p.id)).toEqual(["s2", "s3"]);
    expect(at([user("va")], true).phase).toBe("running");
    const failed = at([user("va"), answer({ isError: true })]);
    expect(failed.phase).toBe("failed");
    expect(failed.retry).toBe(s.sent[0]);
    // Rewound past it: as if it had never been sent.
    expect(at([]).phase).toBe("review");
    s.sent[0].settled = true;
    expect(at([user("va"), answer({ isError: true })]).phase).toBe("paused");
    // Settled or not, a stretch no longer in the transcript was undone.
    expect(at([]).phase).toBe("review");
  });
});

it("reads a stored state, and falls back to the plan when it is malformed", () => {
  const plan = planOf(block(STEPS));
  const s = state((x) => (x.steps[1].comment = "hola"));
  expect(readPlanState(JSON.parse(JSON.stringify(s)), plan)).toEqual(s);
  for (const bad of [null, {}, { steps: 1, sent: [] }, { steps: [], sent: [] }]) expect(readPlanState(bad, plan)).toEqual(freshPlanState(plan));
});

it("the active plan is the last one written, not one in an answer that failed", () => {
  const messages = [user("x"), { role: "assistant", content: block(STEPS) }, user("y"), { role: "assistant", content: block({ pasos: ["Z"] }), isError: true }];
  expect(activePlan(messages)?.index).toBe(1);
});
