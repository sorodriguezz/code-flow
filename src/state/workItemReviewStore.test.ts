import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardWorkItem, WorkItemReviewRow } from "../types/domain";

/** The board and the database, as the review sees them: what is written is what is read back. */
let calls: { name: string; args: Record<string, unknown> }[] = [];
let board: Record<number, BoardWorkItem> = {};
let rows: WorkItemReviewRow[] = [];
/** What a command does instead of answering, by its name. */
let broken: Record<string, (args: Record<string, unknown>) => unknown> = {};

const sent = (name: string) => calls.filter((call) => call.name === name);

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (name: string, args: Record<string, unknown> = {}) => {
    calls.push({ name, args });
    if (broken[name]) return broken[name](args);
    if (name === "board_get_work_item") return structuredClone(board[args.id as number]);
    if (name === "board_update_work_item") {
      const item = board[args.id as number];
      if (typeof args.description === "string") item.description_html = args.description;
      if (Array.isArray(args.acceptanceCriteria)) item.acceptance_criteria_html = html(args.acceptanceCriteria as string[]);
      return null;
    }
    if (name === "board_create_child_tasks") {
      return { created: (args.tasks as unknown[]).map((_, at) => ({ id: 100 + at, key: "", url: "" })), error: null };
    }
    if (name === "list_work_item_reviews") return structuredClone(rows);
    if (name === "save_work_item_review") {
      const row = {
        id: args.id,
        workspace_id: args.workspaceId,
        ado_org: args.org,
        work_item_id: args.workItemId,
        work_item_type: args.workItemType,
        work_item_url: args.workItemUrl,
        title: args.title,
        payload: args.payload,
        engine: "",
        model: "",
        version: "",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      } as WorkItemReviewRow;
      rows = [row, ...rows.filter((each) => each.id !== row.id)];
      return null;
    }
    if (name === "delete_work_item_review") {
      rows = rows.filter((row) => row.id !== args.id);
      return null;
    }
    if (name === "spec_snapshot") return JSON.stringify(rows.find((row) => row.id === args.id));
    if (name === "spec_restore") {
      const copy = Object.values(args).find((value) => typeof value === "string") as string;
      rows = [JSON.parse(copy) as WorkItemReviewRow, ...rows];
    }
    return null;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
// The sanitiser needs a page.
vi.mock("../lib/markdown", () => ({ renderMarkdown: (text: string) => `<p>${text}</p>` }));
vi.mock("./notificationStore", () => ({ notify: () => {} }));

const html = (criteria: string[]) => `<ul>${criteria.map((text) => `<li>${text}</li>`).join("")}</ul>`;

const { payloadOf, useWorkItemReviewStore } = await import("./workItemReviewStore");
const { useToastStore } = await import("./toastStore");
const { useWorkspaceStore } = await import("./workspaceStore");
const store = useWorkItemReviewStore.getState;

function itemOf(id: number, more: Partial<BoardWorkItem> = {}): BoardWorkItem {
  return {
    id,
    url: `https://dev.azure.com/org/Web/_workitems/edit/${id}`,
    key: "",
    work_item_type: "User Story",
    title: `Ítem ${id}`,
    state: "New",
    team_project: "Web",
    container_id: "",
    description_html: "<p>Lo de siempre</p>",
    repro_steps_html: "",
    system_info_html: "",
    acceptance_criteria_html: html(["Uno", "Dos"]),
    effort: 0,
    effort_field: "",
    tags: "",
    area_path: "",
    iteration_path: "",
    children: [],
    ...more,
  };
}

const jira = itemOf(7, { key: "WEB-7", url: "https://example.atlassian.net/browse/WEB-7", container_id: "WEB" });
const JIRA = { provider: "jira" as const, org: "https://example.atlassian.net", id: 7, key: "WEB-7" };
const AZURE = { provider: "azure" as const, org: "org", id: 5 };
const saved = (id: string) => payloadOf(rows.find((row) => row.id === id)!)!;
const toasts = () => useToastStore.getState().toasts;

beforeEach(async () => {
  broken = {};
  rows = [];
  board = { 5: itemOf(5), 7: structuredClone(jira) };
  useWorkspaceStore.setState({ activeWorkspaceId: "w1" });
  await store().closeOpen();
  rows = [];
  useWorkItemReviewStore.setState({ history: [], historyError: "", runsBySession: {}, loading: false });
  useToastStore.setState({ toasts: [] });
  calls = [];
});
afterEach(() => vi.useRealTimers());

describe("where a review writes", () => {
  it("names the item's own board", async () => {
    await store().openForItem(JIRA);
    store().addDescription();
    store().editDescription("Otra");

    expect(await store().publish(["description"])).toBe("published");

    expect(sent("board_update_work_item")[0].args).toMatchObject({ provider: "jira", key: "WEB-7", org: JIRA.org });
    const said = toasts().map((toast) => toast.message).join(" ");
    expect(said).toContain("Jira");
    expect(said).not.toContain("Azure");
  });

  it("goes back to the board and key it was saved with, whatever was on screen before", async () => {
    const first = await store().openForItem(JIRA);
    await store().openForItem(AZURE);
    expect(store().provider).toBe("azure");

    expect(await store().openById(first!)).toBe(true);

    expect(store()).toMatchObject({ provider: "jira", itemKey: "WEB-7", org: JIRA.org });
  });

  it("works the board out of the link of a session saved before it was recorded", async () => {
    const id = await store().openForItem(JIRA);
    await store().closeOpen();
    const { provider: _provider, itemKey: _key, item, ...old } = saved(id!);
    rows[0].payload = JSON.stringify({ ...old, version: 2, item: { ...item, key: "" } });
    await store().loadHistory();

    await store().openById(id!);

    expect(store()).toMatchObject({ provider: "jira", itemKey: "WEB-7" });
  });

  it("does not follow the organisation chosen to search in", async () => {
    await store().openForItem(AZURE);
    store().setLookupOrg("otra");
    store().addCriterion();
    store().editCriterionProposal(store().proposedCriteria[0].id, { gherkin: "Tres" });
    await store().publish(["criteria"]);
    expect(sent("board_update_work_item")[0].args.org).toBe("org");
  });
});

describe("opening", () => {
  it("saves what was typed before showing another review", async () => {
    const first = await store().openForItem(AZURE);
    store().addDescription();
    store().editDescription("A medio escribir");

    await store().openForItem(JIRA);

    expect(saved(first!).proposedDescription?.description).toBe("A medio escribir");
    expect(saved(store().sessionId).proposedDescription).toBeNull();
  });

  it("stays where it is when that save fails", async () => {
    const first = await store().openForItem(AZURE);
    const second = await store().openForItem(JIRA);
    store().addDescription();
    broken.save_work_item_review = () => Promise.reject(new Error("disk full"));

    expect(await store().openById(first!)).toBe(false);

    expect(store().sessionId).toBe(second);
    expect(store().proposedDescription).not.toBeNull();
    broken = {};
  });

  it("reuses the review an item already has, even before the list was read", async () => {
    const first = await store().openForItem(AZURE);
    await store().closeOpen();
    useWorkItemReviewStore.setState({ history: [] });

    expect(await store().openForItem({ ...AZURE, org: "ORG" })).toBe(first);
    expect(rows).toHaveLength(1);
  });

  it("starts another once that one is closed", async () => {
    const first = await store().openForItem(AZURE);
    await store().closeReview(first!);
    expect(await store().openForItem(AZURE)).not.toBe(first);
  });

  it("keeps the list and says why when the saved reviews cannot be read", async () => {
    await store().openForItem(AZURE);
    broken.list_work_item_reviews = () => Promise.reject(new Error("locked"));

    await store().loadHistory();
    expect(store().history).toHaveLength(1);
    expect(store().historyError).toContain("locked");

    broken = {};
    await store().loadHistory();
    expect(store().historyError).toBe("");
  });
});

describe("publishing", () => {
  /** A rewrite of the first criterion, and a description. */
  async function decided() {
    const id = await store().openForItem(AZURE);
    store().addDescription();
    store().editDescription("Nueva");
    const criterion = store().addCriterion(0);
    store().editCriterionProposal(criterion, { gherkin: "Uno mejor" });
    return id!;
  }

  it("takes what landed out of what is waiting, and does not send it again", async () => {
    const id = await decided();

    await store().publish(["criteria"]);
    expect(store().proposedCriteria).toEqual([]);
    expect(store().criteria).toEqual(["Uno mejor", "Dos"]);
    expect(store().proposedDescription?.decision).toBe("accepted");
    expect(saved(id).proposedCriteria).toEqual([]);

    calls = [];
    await store().publish(["description", "criteria", "tasks"]);
    const writes = sent("board_update_work_item");
    expect(writes).toHaveLength(1);
    expect(writes[0].args.acceptanceCriteria ?? null).toBeNull();
    expect(store().status).toBe("open");
  });

  it("says nothing was published when it was not", async () => {
    await decided();
    broken.board_update_work_item = () => Promise.reject(new Error("no permission"));

    expect(await store().publish(["description"])).toBe("failed");

    expect(store().published).toEqual({});
    expect(store().publishErrors.description).toContain("no permission");
    expect(store().proposedDescription?.decision).toBe("accepted");
    expect(toasts().filter((toast) => /Publicad|Published/.test(toast.message))).toEqual([]);
  });

  it("publishes the parts that can be when one fails", async () => {
    await decided();
    broken.board_update_work_item = (args) => {
      if (args.acceptanceCriteria) return Promise.reject(new Error("rule"));
      board[5].description_html = args.description as string;
      return null;
    };

    expect(await store().publish(["description", "criteria"])).toBe("failed");

    expect(Object.keys(store().published)).toEqual(["description"]);
    expect(Object.keys(store().publishErrors)).toEqual(["criteria"]);
    expect(store().proposedDescription).toBeNull();
    expect(store().proposedCriteria).toHaveLength(1);
  });

  it("sends only the tasks that were not created", async () => {
    await store().openForItem(AZURE);
    for (const title of ["A", "B", "C"]) store().editTaskProposal(store().addTask("dev", "plain"), { title });
    broken.board_create_child_tasks = () => ({ created: [{ id: 100, key: "", url: "" }], error: "throttled" });

    expect(await store().publish(["tasks"])).toBe("failed");
    expect(store().proposedTasks.map((task) => task.title)).toEqual(["B", "C"]);
    expect(store().publishErrors.tasks).toContain("throttled");

    broken = {};
    calls = [];
    expect(await store().publish(["tasks"])).toBe("published");
    const tasks = sent("board_create_child_tasks")[0].args.tasks as { title: string }[];
    expect(tasks.map((task) => task.title)).toEqual(["B", "C"]);
  });

  it("writes nothing over a change somebody made on the board, until told to", async () => {
    await decided();
    board[5].description_html = "<p>La cambió otra persona</p>";

    expect(await store().publish(["description"])).toBe("changed");
    expect(sent("board_update_work_item")).toEqual([]);

    expect(await store().publish(["description"], true)).toBe("published");
    expect(sent("board_update_work_item")).toHaveLength(1);
  });

  it("asks again when it changed once more after the person agreed", async () => {
    await decided();
    board[5].description_html = "<p>Un cambio</p>";
    expect(await store().checkBoard()).toEqual(["description"]);
    board[5].description_html = "<p>Otro cambio</p>";

    expect(await store().publish(["description"], true)).toBe("changed");
    expect(sent("board_update_work_item")).toEqual([]);
  });

  it("brings the board's version keeping what was decided", async () => {
    await decided();
    board[5].acceptance_criteria_html = html(["Cero", "Uno", "Dos"]);
    expect(await store().checkBoard()).toEqual(["criteria"]);

    expect(await store().bringBoard()).toBe(true);
    expect(store().criteria).toEqual(["Cero", "Uno", "Dos"]);
    expect(store().proposedCriteria[0]).toMatchObject({ replaces: 2, decision: "accepted" });

    expect(await store().publish(["criteria"])).toBe("published");
    expect(sent("board_update_work_item")[0].args.acceptanceCriteria).toEqual(["Cero", "Uno mejor", "Dos"]);
  });

  it("does not empty the criteria field", async () => {
    await store().openForItem(AZURE);
    store().toggleRemovedCriterion(0);
    store().toggleRemovedCriterion(1);
    expect(await store().publish(["criteria"])).toBe("failed");
    expect(sent("board_update_work_item")).toEqual([]);
  });
});

describe("deciding", () => {
  it("lets one accepted rewrite stand for each criterion", async () => {
    await store().openForItem(AZURE);
    const first = store().addCriterion(0);
    const second = store().addCriterion(0);
    const decisions = () => Object.fromEntries(store().proposedCriteria.map((c) => [c.id, c.decision]));
    expect(decisions()).toEqual({ [first]: "", [second]: "accepted" });
    store().decideCriterion(first, "accepted");
    expect(decisions()).toEqual({ [first]: "accepted", [second]: "" });
  });

  it("changes nothing in a closed review", async () => {
    const id = await store().openForItem(AZURE);
    await store().closeReview(id!);
    store().addDescription();
    expect(store().proposedDescription).toBeNull();
    await store().reopen(id!);
    store().addDescription();
    expect(store().proposedDescription).not.toBeNull();
  });
});

describe("ending and deleting", () => {
  it("offers a closed review back", async () => {
    const id = await store().openForItem(AZURE);
    await store().closeReview(id!);
    expect(saved(id!).status).toBe("closed");

    await toasts()[0].action?.run();
    await vi.waitFor(() => expect(saved(id!).status).toBe("open"));
  });

  it("offers a deleted review back, and no late save brings it back by itself", async () => {
    const id = await store().openForItem(AZURE);
    store().addDescription();

    expect(await store().removeSession(id!)).toBe(true);
    expect(store().item).toBeNull();
    expect(store().history).toEqual([]);
    expect(rows).toEqual([]);

    await toasts()[0].action?.run();
    await vi.waitFor(() => expect(store().sessionId).toBe(id));
    expect(store().proposedDescription).not.toBeNull();
  });
});

describe("saving", () => {
  it("says it could not, keeps what was typed, and tries again when asked", async () => {
    const id = await store().openForItem(AZURE);
    broken.save_work_item_review = () => Promise.reject(new Error("disk full"));
    store().addDescription();
    await store().saveNow();
    expect(store()).toMatchObject({ dirty: true, saving: false });
    expect(store().saveError).toContain("disk full");

    broken = {};
    await store().saveNow();
    expect(store()).toMatchObject({ dirty: false, saveError: "" });
    expect(saved(id!).proposedDescription).not.toBeNull();
  });
});

describe("a run", () => {
  it("files its answer in the review it was asked from, not in the one on screen", async () => {
    const first = await store().openForItem(AZURE);
    let answer: (value: unknown) => void = () => {};
    broken.review_work_item = () => new Promise((resolve) => (answer = resolve));
    const run = store().run("description");
    await vi.waitFor(() => expect(sent("review_work_item")).toHaveLength(1));
    await store().openForItem(JIRA);

    answer({
      review: { stage: "description", description: "Propuesta", rationale: "", evidence: [], criteria: [], tasks: [] },
      engine: "claude",
      model: "m",
      version: "1",
      elapsed_ms: 1,
      repos_read: 0,
    });
    await run;

    expect(store().proposedDescription).toBeNull();
    expect(saved(first!).proposedDescription).toMatchObject({ description: "Propuesta" });
    expect(saved(first!).provider).toBe("azure");
  });
});
