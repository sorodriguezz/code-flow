import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoryBatch, StoryDraft } from "../types/domain";

/** What the stories screen must never do without the person: lose their work, or write to a board. */

type Handler = (args: Record<string, unknown>) => unknown;
let handlers: Record<string, Handler> = {};
let calls: string[] = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push(name);
    const handler = handlers[name];
    return handler ? handler(args) : null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("./notificationStore", () => ({ notify: () => {} }));

const { handOf, useStoriesStore } = await import("./storiesStore");
const { useConfirmStore } = await import("./confirmStore");
const { useToastStore } = await import("./toastStore");

const GENERATED = "2026-09-20T10:00:00Z";

function story(id: string, patch: Partial<StoryDraft> = {}): StoryDraft {
  return {
    id,
    batch_id: "b1",
    seq: 0,
    title: `Historia ${id}`,
    narrative: "",
    description: "",
    acceptance_criteria: "[]",
    priority: 0,
    story_points: 0,
    original_estimate: 0,
    tags: "",
    notes: "",
    work_item_id: 0,
    work_item_key: "",
    work_item_url: "",
    verify_status: "",
    verify_summary: "",
    verify_criteria: "[]",
    verified_at: "",
    status: "draft",
    last_error: "",
    created_at: GENERATED,
    updated_at: GENERATED,
    ...patch,
  } as StoryDraft;
}

const batch = { id: "b1", generated_at: GENERATED, board_provider: "jira" } as unknown as StoryBatch;

/** Waits for the confirmation the store is awaiting. */
async function asked() {
  for (let i = 0; i < 50; i++) {
    const request = useConfirmStore.getState().request;
    if (request) return request;
    await Promise.resolve();
  }
  throw new Error("nothing was asked");
}

beforeEach(() => {
  handlers = {};
  calls = [];
  useToastStore.setState({ toasts: [] });
  useConfirmStore.setState({ request: null });
});

describe("handOf", () => {
  it("tells what a person wrote or changed from what a generation left", () => {
    expect(handOf(batch, story("untouched", { origin: "ai" }))).toBeNull();
    expect(handOf(batch, story("edited", { origin: "ai", edited_at: "2026-09-21T09:00:00Z" }))).toBe("edited");
    expect(handOf(batch, story("mine", { origin: "hand" }))).toBe("added");
  });
});

describe("a set that did not load", () => {
  it("says so, and is not generated over", async () => {
    handlers.get_story_batch = () => {
      throw new Error("disk");
    };
    useStoriesStore.setState({ batches: [batch], storiesByBatch: {}, detailErrors: {} });
    await useStoriesStore.getState().select("b1");
    expect(useStoriesStore.getState().detailErrors.b1).toContain("disk");
    await useStoriesStore.getState().generate("b1");
    expect(calls).not.toContain("generate_stories");

    handlers.get_story_batch = () => ({ batch, stories: [story("a")] });
    await useStoriesStore.getState().loadBatch("b1");
    expect(useStoriesStore.getState().detailErrors.b1).toBeUndefined();
    expect(useStoriesStore.getState().storiesFor("b1")).toHaveLength(1);
  });

  it("keeps the list it had when reading it again fails", async () => {
    handlers.list_story_batches = () => {
      throw new Error("disk");
    };
    useStoriesStore.setState({ workspaceId: "w1", batches: [batch], loadError: "" });
    await useStoriesStore.getState().reload();
    expect(useStoriesStore.getState().loadError).toContain("disk");
    expect(useStoriesStore.getState().batches).toHaveLength(1);
  });
});

describe("generate", () => {
  beforeEach(() => {
    useStoriesStore.setState({
      workspaceId: "w1",
      batches: [{ ...batch, workspace_id: "w1", status: "ready" } as StoryBatch],
      storiesByBatch: { b1: [story("a"), story("mine", { origin: "hand" })] },
      previousByBatch: {},
      runByBatch: {},
    });
  });

  it("keeps what it is told to, and can go back to the stories it replaced", async () => {
    let kept: unknown;
    handlers.spec_snapshot = () => "copy";
    handlers.generate_stories = (args) => {
      kept = args.keep;
      return { batch, stories: [story("mine", { origin: "hand" }), story("new")] };
    };
    await useStoriesStore.getState().generate("b1", undefined, ["mine"]);
    expect(kept).toEqual(["mine"]);
    expect(useStoriesStore.getState().previousByBatch.b1).toBe("copy");

    let restored: unknown;
    handlers.spec_restore = (args) => {
      restored = args.snapshot;
      return null;
    };
    handlers.get_story_batch = () => ({ batch, stories: [story("a"), story("mine")] });
    await useStoriesStore.getState().goBack("b1");
    expect(restored).toBe("copy");
    expect(useStoriesStore.getState().storiesFor("b1").map((s) => s.id)).toEqual(["a", "mine"]);
    expect(useStoriesStore.getState().previousByBatch.b1).toBeUndefined();
  });

  it("does not start over stories it could not copy", async () => {
    handlers.spec_snapshot = () => {
      throw new Error("disk");
    };
    await useStoriesStore.getState().generate("b1");
    expect(calls).not.toContain("generate_stories");
    expect(useStoriesStore.getState().storiesFor("b1")).toHaveLength(2);
  });
});

describe("publish", () => {
  beforeEach(() => {
    useStoriesStore.setState({
      workspaceId: "w1",
      batches: [{ ...batch, ado_org: "o", ado_project: "p", work_item_type: "Story" } as StoryBatch],
      storiesByBatch: { b1: [story("a"), story("b"), story("c")] },
      selectionByBatch: { b1: ["a", "b"] },
      duplicatesByBatch: {},
      publishingByBatch: {},
    });
  });

  it("goes one story at a time, and leaves ticked only the one that failed", async () => {
    let rows = useStoriesStore.getState().storiesFor("b1");
    const asked: unknown[] = [];
    handlers.publish_stories = (args) => {
      const [id] = args.storyIds as string[];
      asked.push(args.storyIds);
      const ok = id === "b";
      rows = rows.map((s) => (s.id !== id ? s : ok ? { ...s, work_item_id: 9 } : { ...s, status: "error" as const }));
      return { published: ok ? 1 : 0, failed: ok ? 0 : 1, stories: rows };
    };
    await useStoriesStore.getState().publish("b1");
    expect(asked).toEqual([["a"], ["b"]]);
    expect(useStoriesStore.getState().selectionFor("b1")).toEqual(["a"]);
    expect(useStoriesStore.getState().publishingByBatch.b1).toBeUndefined();
  });

  it("unticks what looks repeated once, and respects a tick put back", async () => {
    handlers.find_story_duplicates = () => [{ story_id: "a", matches: [{ id: 4, key: "WEB-4", title: "Igual", state: "" }] }];
    await useStoriesStore.getState().findDuplicates("b1");
    expect(useStoriesStore.getState().selectionFor("b1")).toEqual(["b"]);
    expect(useStoriesStore.getState().duplicatesByBatch.b1.a).toContain("WEB-4");
    useStoriesStore.getState().toggleSelected("b1", "a");
    await useStoriesStore.getState().findDuplicates("b1");
    expect(useStoriesStore.getState().selectionFor("b1")).toContain("a");
  });
});

describe("updateOnBoard", () => {
  beforeEach(() => {
    useStoriesStore.setState({
      batches: [batch],
      storiesByBatch: { b1: [story("s1", { work_item_id: 101, work_item_key: "WEB-7" })] },
    });
  });

  it("says the board is up to date instead of writing the same thing again", async () => {
    handlers.preview_story_board_update = () => [];
    await useStoriesStore.getState().updateOnBoard("b1", "s1");
    expect(calls).not.toContain("update_story_on_board");
    expect(useToastStore.getState().toasts.map((toast) => toast.message).join(" ")).toContain("Jira");
  });

  it("lists what would change, and writes only on a yes", async () => {
    handlers.preview_story_board_update = () => [
      { field: "title", before: "Viejo", after: "Nuevo" },
      { field: "content", before: "", after: "" },
    ];
    const first = useStoriesStore.getState().updateOnBoard("b1", "s1");
    const request = await asked();
    expect(request.danger).toBe(true);
    expect(request.message).toContain("WEB-7");
    expect(request.items?.[0]).toContain("Nuevo");
    useConfirmStore.getState().respond(false);
    await first;
    expect(calls).not.toContain("update_story_on_board");

    const second = useStoriesStore.getState().updateOnBoard("b1", "s1");
    await asked();
    useConfirmStore.getState().respond(true);
    await second;
    expect(calls).toContain("update_story_on_board");
  });

  it("does nothing for a story that was never published", async () => {
    useStoriesStore.setState({ storiesByBatch: { b1: [story("s1")] } });
    await useStoriesStore.getState().updateOnBoard("b1", "s1");
    expect(calls).toEqual([]);
  });
});
