import { describe, expect, it } from "vitest";
import { asksForMain, forgottenBy, heldByIsland, isForIsland, type AskChat } from "./askRouting";

const chat = (conversationId: string, kind: AskChat["kind"] = "workspace"): AskChat => ({ kind, conversationId, workspaceId: "w1" });
const none = new Set<string>();

describe("asksForMain", () => {
  const terminal = { id: "a1" };
  const panel = { id: "a2", chat: chat("c-panel", "repo") };
  const island = { id: "a3", chat: chat("c-island") };
  const pending = [terminal, panel, island];
  const islands = new Set(["c-island"]);

  it("shows everything when no chat has a window of its own", () => {
    expect(asksForMain(pending, none, none, none)).toEqual(pending);
  });

  it("waits for the chat's own window before showing its question", () => {
    expect(asksForMain(pending, islands, none, none)).toEqual([terminal, panel]);
  });

  it("leaves the question to the window that took it", () => {
    expect(asksForMain(pending, islands, new Set(["a3"]), new Set(["a3"]))).toEqual([terminal, panel]);
  });

  it("takes the question back when its window never took it", () => {
    expect(asksForMain(pending, islands, none, new Set(["a3"]))).toEqual(pending);
  });

  it("takes the question back when its window closes, claimed or not", () => {
    expect(asksForMain(pending, none, new Set(["a3"]), none)).toEqual(pending);
  });

  it("keeps a question that was already here when its chat moves to a window of its own", () => {
    // It arrived with the chat in the panel, so it was `waited` from the start; the new window
    // never heard of it and claims nothing.
    const early = { id: "a4", chat: chat("c-moved") };
    const waited = new Set(["a4"]);
    expect(asksForMain([early], none, none, waited)).toEqual([early]);
    expect(asksForMain([early], new Set(["c-moved"]), none, waited)).toEqual([early]);
  });

  it("takes back what a window had taken when its page starts over", () => {
    const claimed = new Set(["a3"]);
    const waited = new Set<string>();
    expect(asksForMain(pending, islands, claimed, waited)).toEqual([terminal, panel]);
    for (const id of forgottenBy(pending, "c-island")) {
      claimed.delete(id);
      waited.add(id);
    }
    expect(asksForMain(pending, islands, claimed, waited)).toEqual(pending);
  });

  it("keeps the order questions arrived in", () => {
    const late = { id: "a0", chat: chat("c-island") };
    expect(asksForMain([late, terminal], islands, none, new Set(["a0"])).map((ask) => ask.id)).toEqual(["a0", "a1"]);
  });
});

describe("heldByIsland and isForIsland", () => {
  it("never hands a question with no chat to a chat's window", () => {
    expect(heldByIsland({ id: "a1" }, new Set(["c1"]))).toBe(false);
    expect(isForIsland({ id: "a1" }, "c1")).toBe(false);
  });

  it("gives a chat's window only its own conversation's questions", () => {
    expect(isForIsland({ id: "a1", chat: chat("c1") }, "c1")).toBe(true);
    expect(isForIsland({ id: "a1", chat: chat("c2") }, "c1")).toBe(false);
    expect(isForIsland({ id: "a1", chat: chat("c1") }, null)).toBe(false);
  });
});
