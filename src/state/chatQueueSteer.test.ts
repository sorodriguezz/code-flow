import { beforeEach, describe, expect, it, vi } from "vitest";

const steerCalls: { runId: string; id: string; text: string; extra?: { files?: string[]; filesIn?: string; conversationId?: string; skill?: unknown } }[] = [];
let accept = (_text: string) => true;

vi.mock("../lib/tauri/commands", () => ({
  getSetting: vi.fn(async () => null),
  setSetting: vi.fn(async () => {}),
  chatSteer: vi.fn(async (runId: string, id: string, text: string, extra?: (typeof steerCalls)[number]["extra"]) => {
    steerCalls.push({ runId, id, text, extra });
    return accept(text);
  }),
  chatUnsteer: vi.fn(async () => false),
}));

import {
  chatQueueKey,
  enqueueChatMessage,
  holdChatQueue,
  offerQueueToTurn,
  queuedMessages,
  retractQueued,
  serializeChatQueues,
  settleSteers,
  useChatQueueStore,
} from "./chatQueueStore";

/** Messages offered to a running turn (`steer.rs`): in order, plain text only, and never lost. */

const KEY = chatQueueKey("panel", "c-1");

beforeEach(() => {
  useChatQueueStore.setState({ items: {}, held: {} });
  steerCalls.length = 0;
  accept = () => true;
});

describe("offering the queue to a running turn", () => {
  it("offers in order and marks what the turn accepted", async () => {
    enqueueChatMessage(KEY, { text: "one" });
    enqueueChatMessage(KEY, { text: "two" });
    await offerQueueToTurn(KEY, "run-1");
    expect(steerCalls.map((c) => c.text)).toEqual(["one", "two"]);
    expect(queuedMessages(KEY).map((m) => m.steeredTo)).toEqual(["run-1", "run-1"]);
    // Offering again sends nothing twice.
    await offerQueueToTurn(KEY, "run-1");
    expect(steerCalls).toHaveLength(2);
  });

  it("stops at a refusal, and at a message that is not plain text", async () => {
    enqueueChatMessage(KEY, { text: "one" });
    enqueueChatMessage(KEY, { text: "/compact", command: { id: "compact", args: "" } });
    enqueueChatMessage(KEY, { text: "three" });
    await offerQueueToTurn(KEY, "run-1");
    expect(steerCalls.map((c) => c.text)).toEqual(["one"]);

    useChatQueueStore.setState({ items: {}, held: {} });
    steerCalls.length = 0;
    accept = () => false;
    enqueueChatMessage(KEY, { text: "a" });
    enqueueChatMessage(KEY, { text: "b" });
    await offerQueueToTurn(KEY, "run-2");
    expect(steerCalls.map((c) => c.text)).toEqual(["a"]);
    expect(queuedMessages(KEY).every((m) => !m.steeredTo)).toBe(true);
  });

  it("offers nothing from a held queue", async () => {
    enqueueChatMessage(KEY, { text: "one" });
    holdChatQueue(KEY, "error");
    await offerQueueToTurn(KEY, "run-1");
    expect(steerCalls).toHaveLength(0);
  });

  it("settles a reply: read ones leave, unread ones wait for the next turn", async () => {
    const one = enqueueChatMessage(KEY, { text: "one" });
    enqueueChatMessage(KEY, { text: "two" });
    await offerQueueToTurn(KEY, "run-1");
    const late = settleSteers(KEY, "run-1", [{ id: one.id, text: "one" }]);
    expect(late).toEqual(["one"]);
    expect(queuedMessages(KEY).map((m) => [m.text, m.steeredTo])).toEqual([["two", undefined]]);
    // Already gone (its event was handled): nothing to add twice.
    expect(settleSteers(KEY, "run-1", [{ id: one.id, text: "one" }])).toEqual([]);
  });

  it("never persists an offer, and takes one back through the backend", async () => {
    const item = enqueueChatMessage(KEY, { text: "one" });
    await offerQueueToTurn(KEY, "run-1");
    expect(serializeChatQueues(useChatQueueStore.getState().items)).not.toContain("steeredTo");
    expect(await retractQueued({ ...item, steeredTo: "run-1" })).toBe(false);
    expect(await retractQueued(item)).toBe(true);
  });

  it("hands files and a skill over with where to find the files, and holds files with nowhere to look", async () => {
    const file = { id: "f1", name: "log.txt", path: "/x/f1", bytes: 1, isImage: false };
    enqueueChatMessage(KEY, { text: "see this", attachments: [file], skill: { name: "review", source: "app", path: null } });
    await offerQueueToTurn(KEY, "run-1");
    expect(steerCalls).toHaveLength(0);
    await offerQueueToTurn(KEY, "run-1", { filesIn: "repo", conversationId: "c-1" });
    expect(steerCalls[0].extra).toMatchObject({ files: ["f1"], filesIn: "repo", conversationId: "c-1", skill: { name: "review" } });
  });
});
