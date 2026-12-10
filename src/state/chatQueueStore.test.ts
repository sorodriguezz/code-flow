import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EMPTY_QUEUE,
  chatQueueKey,
  dropChatQueue,
  enqueueChatMessage,
  holdChatQueue,
  queueHold,
  queuedAttachmentIds,
  queuedMessages,
  releaseChatQueue,
  requeueChatMessageFirst,
  shiftChatQueue,
  takeQueuedChatMessage,
  useChatQueueStore,
} from "./chatQueueStore";
import type { ChatAttachment } from "../lib/tauri/chatCommands";
import { cancelQuotaResume, scheduleQuotaResume } from "./quotaResumeStore";

/**
 * The queue both chats share. What is pinned here is the part the two surfaces must agree on —
 * order, what "held" stops, and what lets it go again — because each store only decides *when* to
 * advance and relies on these for everything else.
 */

const KEY = chatQueueKey("chat", "c-1");

function file(id: string): ChatAttachment {
  return { id, name: id, path: `/tmp/${id}`, bytes: 1, isImage: false };
}

const texts = (key = KEY) => queuedMessages(key).map((item) => item.text);

beforeEach(() => {
  useChatQueueStore.setState({ items: {}, held: {} });
});

describe("the queue", () => {
  it("hands messages back in the order they were written", () => {
    enqueueChatMessage(KEY, { text: "one" });
    enqueueChatMessage(KEY, { text: "two" });
    enqueueChatMessage(KEY, { text: "three" });
    expect(shiftChatQueue(KEY)?.text).toBe("one");
    expect(shiftChatQueue(KEY)?.text).toBe("two");
    expect(texts()).toEqual(["three"]);
  });

  it("keeps each conversation's queue, and each surface's, apart", () => {
    enqueueChatMessage(KEY, { text: "here" });
    enqueueChatMessage(chatQueueKey("chat", "c-2"), { text: "elsewhere" });
    enqueueChatMessage(chatQueueKey("panel", "c-1"), { text: "the panel's" });
    expect(shiftChatQueue(chatQueueKey("chat", "c-2"))?.text).toBe("elsewhere");
    expect(texts()).toEqual(["here"]);
    expect(texts(chatQueueKey("panel", "c-1"))).toEqual(["the panel's"]);
  });

  it("gives nothing back while held, and everything once released", () => {
    enqueueChatMessage(KEY, { text: "one" });
    holdChatQueue(KEY, "error");
    expect(shiftChatQueue(KEY)).toBeNull();
    expect(texts()).toEqual(["one"]);
    releaseChatQueue(KEY);
    expect(shiftChatQueue(KEY)?.text).toBe("one");
  });

  it("never holds an empty queue — the mark would hold back the next message written", () => {
    holdChatQueue(KEY, "stopped");
    expect(queueHold(KEY)).toBeNull();
  });

  it("lets a held queue go when something new is written, and puts the new one last", () => {
    enqueueChatMessage(KEY, { text: "old" });
    holdChatQueue(KEY, "error");
    enqueueChatMessage(KEY, { text: "new" });
    expect(queueHold(KEY)).toBeNull();
    expect(texts()).toEqual(["old", "new"]);
  });

  it("puts a message that never ran back first, without touching the hold", () => {
    enqueueChatMessage(KEY, { text: "second" });
    holdChatQueue(KEY, "error");
    requeueChatMessageFirst(KEY, { text: "first" });
    expect(texts()).toEqual(["first", "second"]);
    expect(queueHold(KEY)).toBe("error");
  });

  it("takes one message out by id, and clears the hold once nothing is left", () => {
    const one = enqueueChatMessage(KEY, { text: "one" });
    const two = enqueueChatMessage(KEY, { text: "two" });
    holdChatQueue(KEY, "stopped");
    expect(takeQueuedChatMessage(KEY, one.id)?.text).toBe("one");
    expect(queueHold(KEY)).toBe("stopped");
    expect(takeQueuedChatMessage(KEY, two.id)?.text).toBe("two");
    expect(queueHold(KEY)).toBeNull();
    expect(takeQueuedChatMessage(KEY, "gone")).toBeNull();
  });

  it("forgets a deleted conversation's queue and says what was in it", () => {
    enqueueChatMessage(KEY, { text: "one", attachments: [file("a.pdf")] });
    holdChatQueue(KEY, "error");
    expect(dropChatQueue(KEY).map((item) => item.text)).toEqual(["one"]);
    expect(queuedMessages(KEY)).toBe(EMPTY_QUEUE);
    expect(queueHold(KEY)).toBeNull();
  });

  it("knows which files its messages are carrying", () => {
    enqueueChatMessage(KEY, { text: "one", attachments: [file("a.pdf"), file("b.png")] });
    enqueueChatMessage(KEY, { text: "two" });
    expect([...queuedAttachmentIds(KEY)].sort()).toEqual(["a.pdf", "b.png"]);
  });

  it("answers the same empty list for every empty queue", () => {
    // A selector returning a fresh `[]` would re-render every subscriber on each store write.
    expect(queuedMessages(KEY)).toBe(EMPTY_QUEUE);
    const only = enqueueChatMessage(KEY, { text: "one" });
    takeQueuedChatMessage(KEY, only.id);
    expect(queuedMessages(KEY)).toBe(EMPTY_QUEUE);
  });
});

describe("persistence", () => {
  const PANEL = chatQueueKey("panel", "c-9");

  async function freshModule(stored: string | null) {
    vi.resetModules();
    const writes: string[] = [];
    vi.doMock("../lib/tauri/commands", () => ({
      getSetting: vi.fn(async () => stored),
      setSetting: vi.fn(async (_k: string, v: string) => {
        writes.push(v);
      }),
    }));
    const mod = await import("./chatQueueStore");
    return { mod, writes };
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("../lib/tauri/commands");
  });

  it("round-trips a panel queue and brings it back held", async () => {
    vi.useFakeTimers();
    const first = await freshModule(null);
    first.mod.enqueueChatMessage(PANEL, { text: "one", skill: { name: "s" } as never, attachments: [file("a.png")] });
    first.mod.enqueueChatMessage(chatQueueKey("chat", "x"), { text: "chat app, persisted too" });
    await vi.advanceTimersByTimeAsync(500);
    const written = JSON.parse(first.writes[first.writes.length - 1]);
    expect(Object.keys(written).sort()).toEqual(["chat:x", PANEL].sort());

    const second = await freshModule(first.writes[first.writes.length - 1]);
    await second.mod.restoreChatQueue(PANEL, [file("a.png")]);
    expect(second.mod.queuedMessages(PANEL).map((i) => i.text)).toEqual(["one"]);
    expect(second.mod.queuedMessages(PANEL)[0].attachments?.map((f) => f.id)).toEqual(["a.png"]);
    expect(second.mod.queueHold(PANEL)).toBe("restored");
    // Held: nothing leaves the queue by itself.
    expect(second.mod.shiftChatQueue(PANEL)).toBeNull();
    second.mod.releaseChatQueue(PANEL);
    expect(second.mod.shiftChatQueue(PANEL)?.text).toBe("one");
  });

  it("drops attachments whose staged copy is gone, and keeps them when the list cannot be read", async () => {
    const raw = JSON.stringify({
      [PANEL]: [{ id: "q1", text: "hi", queuedAt: 1, attachments: [file("keep"), file("gone")] }],
    });
    const a = await freshModule(raw);
    await a.mod.restoreChatQueue(PANEL, [file("keep")]);
    expect(a.mod.queuedMessages(PANEL)[0].attachments?.map((f) => f.id)).toEqual(["keep"]);
    const b = await freshModule(raw);
    await b.mod.restoreChatQueue(PANEL, null);
    expect(b.mod.queuedMessages(PANEL)[0].attachments).toHaveLength(2);
  });

  it("caps messages per chat and chats overall, and ignores a corrupt blob", async () => {
    const { mod } = await freshModule(null);
    const many = Array.from({ length: mod.MAX_QUEUED_PER_CHAT + 10 }, (_, i) => ({ id: `q${i}`, text: `m${i}`, queuedAt: i }));
    const chats = Object.fromEntries(
      Array.from({ length: mod.MAX_QUEUED_CHATS + 10 }, (_, i) => [`panel:c${i}`, [{ id: `q${i}`, text: "t", queuedAt: 100 + i }]]),
    );
    const out = JSON.parse(mod.serializeChatQueues({ [PANEL]: many as never, ...(chats as Record<string, never>) }));
    expect(Object.keys(out)).toHaveLength(mod.MAX_QUEUED_CHATS);
    const only = JSON.parse(mod.serializeChatQueues({ [PANEL]: many as never }));
    expect(only[PANEL]).toHaveLength(mod.MAX_QUEUED_PER_CHAT);

    const bad = await freshModule("{not json");
    await bad.mod.restoreChatQueue(PANEL, []);
    expect(bad.mod.queuedMessages(PANEL)).toEqual([]);
  });

  it("writes a new message at once and never clobbers another window's queue", async () => {
    vi.useFakeTimers();
    const disk = { value: null as string | null };
    const windowOver = async () => {
      vi.resetModules();
      vi.doMock("../lib/tauri/commands", () => ({
        getSetting: vi.fn(async () => disk.value),
        setSetting: vi.fn(async (_k: string, v: string) => {
          disk.value = v;
        }),
      }));
      return import("./chatQueueStore");
    };
    const a = await windowOver();
    const b = await windowOver();
    await a.loadChatQueues();
    await b.loadChatQueues();
    a.enqueueChatMessage(PANEL, { text: "no uses Redis" });
    // Added: on disk without waiting for the debounce.
    await vi.advanceTimersByTimeAsync(1);
    expect(Object.keys(JSON.parse(disk.value ?? "{}"))).toEqual([PANEL]);
    b.enqueueChatMessage("panel:other", { text: "otra cosa" });
    await vi.advanceTimersByTimeAsync(1);
    const stored = JSON.parse(disk.value ?? "{}") as Record<string, { text: string }[]>;
    expect(Object.keys(stored).sort()).toEqual([PANEL, "panel:other"].sort());
    expect(stored[PANEL][0].text).toBe("no uses Redis");
    // Emptying a queue in one window removes just that one from disk.
    const item = a.queuedMessages(PANEL)[0];
    a.takeQueuedChatMessage(PANEL, item.id);
    await vi.advanceTimersByTimeAsync(500);
    expect(Object.keys(JSON.parse(disk.value ?? "{}"))).toEqual(["panel:other"]);
  });

  it("keeps an unconfirmed delivery marked across a restart", async () => {
    const raw = JSON.stringify({ [PANEL]: [{ id: "q1", text: "usa SQLite", queuedAt: 1, delivery: "uncertain" }] });
    const { mod } = await freshModule(raw);
    await mod.restoreChatQueue(PANEL, []);
    expect(mod.queuedMessages(PANEL)[0].delivery).toBe("uncertain");
  });

  it("does not restore over what was queued this session", async () => {
    const raw = JSON.stringify({ [PANEL]: [{ id: "old", text: "old", queuedAt: 1 }] });
    const { mod } = await freshModule(raw);
    mod.enqueueChatMessage(PANEL, { text: "new" });
    await mod.restoreChatQueue(PANEL, []);
    expect(mod.queuedMessages(PANEL).map((i) => i.text)).toEqual(["new"]);
    expect(mod.queueHold(PANEL)).toBeNull();
  });
});

describe("a turn that closes without confirming what it was handed", () => {
  it("keeps the message queued, marked, and not offered to that turn again as read", async () => {
    vi.resetModules();
    let emit: (event: unknown) => void = () => {};
    vi.doMock("../lib/tauri/commands", () => ({ getSetting: vi.fn(async () => null), setSetting: vi.fn(async () => {}), chatSteer: vi.fn(async () => true), chatUnsteer: vi.fn(async () => true) }));
    vi.doMock("../lib/tauri/events", () => ({
      onAiSteer: vi.fn(async (handler: (event: unknown) => void) => {
        emit = handler;
        return () => {};
      }),
    }));
    const mod = await import("./chatQueueStore");
    const key = mod.chatQueueKey("chat", "c1");
    mod.registerSteerSurface({ keyOfRun: (run) => (run === "r1" ? key : null), onAbsorbed: () => {} });
    mod.ensureSteerListener();
    await vi.waitFor(() => expect(emit).not.toBe(undefined));
    const handed = mod.enqueueChatMessage(key, { text: "usa SQLite" });
    const never = mod.enqueueChatMessage(key, { text: "y pruebas" });
    await mod.offerQueueToTurn(key, "r1");
    expect(mod.queuedMessages(key).every((item) => item.steeredTo === "r1")).toBe(true);
    emit({ run_id: "r1", status: "closed", uncertain: [handed.id] });
    const [first, second] = mod.queuedMessages(key);
    expect([first.id, first.delivery, first.steeredTo]).toEqual([handed.id, "uncertain", undefined]);
    expect([second.id, second.delivery]).toEqual([never.id, undefined]);
    vi.doUnmock("../lib/tauri/events");
    vi.doUnmock("../lib/tauri/commands");
  });
});

describe("a chat waiting for its plan's limit", () => {
  const LIMIT_REOPENS_AT = 1;
  const FAILED_QUESTION = "the one the limit refused";

  afterEach(() => cancelQuotaResume(KEY));

  it("keeps what is written meanwhile behind the refused message, and lets it go once it resumes", () => {
    scheduleQuotaResume({
      queueKey: KEY,
      surface: "repoChat",
      conversationId: "c-1",
      ownerId: "p-1",
      at: LIMIT_REOPENS_AT,
      retry: { text: FAILED_QUESTION },
    });
    enqueueChatMessage(KEY, { text: "written while waiting" });

    const whileWaiting = shiftChatQueue(KEY);
    cancelQuotaResume(KEY);
    const afterResume = shiftChatQueue(KEY);

    expect(whileWaiting).toBeNull();
    expect(afterResume?.text).toBe("written while waiting");
  });
});
