import { describe, expect, it } from "vitest";
import type { LinkCard, LinkThread } from "../../types/links";
import { pathTo } from "./ThreadView";

const card = (ref: string): LinkCard => ({ ref, kind: "note", stage: "origin", title: ref, subtitle: "", state: "", workspaceId: "w1", projectId: null, url: "", nav: {} });
const node = (ref: string, from: string, depth: number) => ({ card: card(ref), depth, from, rel: "derived" as const, via: "" });

describe("how a thing in the thread is reached", () => {
  const thread: LinkThread = {
    root: card("note:plan"),
    nodes: [node("story:s1", "note:plan", 1), node("ticket:t", "story:s1", 2), node("backlog:k1", "ticket:t", 3)],
    truncated: false,
  };

  it("walks back to the start", () => {
    expect(pathTo(thread, "backlog:k1")).toEqual(["note:plan", "story:s1", "ticket:t", "backlog:k1"]);
    expect(pathTo(thread, "story:s1")).toEqual(["note:plan", "story:s1"]);
    expect(pathTo(thread, "note:plan")).toEqual(["note:plan"]);
  });

  it("does not spin on a loop in what it was handed", () => {
    const looped: LinkThread = { root: card("a:1"), nodes: [node("b:1", "c:1", 1), node("c:1", "b:1", 2)], truncated: false };
    expect(pathTo(looped, "b:1").length).toBeLessThanOrEqual(2);
  });
});
