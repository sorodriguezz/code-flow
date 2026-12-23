import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The API client's refreshes, against a fake backend whose answers can be held back.
 *
 * What these hold down: a refresh asked in one workspace that answers after a switch is dropped,
 * rather than leaving the store saying B while holding A's collections, environments, history or
 * cookies — and the same after A → B → A, where the workspace id matches again but the answer was
 * asked under the first visit and would overwrite what the second one loaded.
 */

type Args = Record<string, unknown>;

/** Per command, the answers still to be released; a held call resolves only when the test says so. */
const held: Record<string, ((value: unknown) => void)[]> = {};
let holding: Set<string> = new Set();

/** What each command answers, as a function of its workspace — so a stale answer is recognisable. */
function answer(name: string, args: Args): unknown {
  const ws = String(args.workspaceId ?? "");
  switch (name) {
    case "api_load_tree":
      return { collections: [{ id: `col-${ws}`, name: ws }], folders: [], requests: [] };
    case "api_list_environments":
      return [{ id: `env-${ws}`, name: ws }];
    case "api_list_history_meta":
      return [{ id: `hist-${ws}` }];
    case "api_list_cookies":
      return [{ id: `cookie-${ws}` }];
    default:
      return null;
  }
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (name: string, args: Args = {}) => {
    if (holding.has(name)) {
      return new Promise((resolve) => {
        (held[name] ??= []).push(() => resolve(answer(name, args)));
      });
    }
    return Promise.resolve(answer(name, args));
  },
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

// `setWorkspace` refreshes the conflict list after loading; that store's own backend is not the
// subject here.
vi.mock("./collabStore", () => ({
  useCollabStore: { getState: () => ({ refresh: () => Promise.resolve() }) },
}));

const { useApiStore, requestDirty, sameValue, parseSpec } = await import("./apiStore");

/** Lets the next call to `name` hang until `release(name)`. */
const hold = (name: string) => holding.add(name);

/** Answers the oldest held call to `name`, then lets the microtasks it schedules run. */
async function release(name: string) {
  const resolve = held[name]?.shift();
  if (!resolve) throw new Error(`nothing held for ${name}`);
  resolve(undefined);
  await new Promise((r) => setTimeout(r, 0));
}

let resets = 0;

beforeEach(async () => {
  holding = new Set();
  for (const key of Object.keys(held)) delete held[key];
  // The store dedupes a switch to the workspace it is already loading or loaded (`pendingLoad`, a
  // module latch). Passing through a workspace no test uses is what makes each test's first switch
  // to A a real load.
  await useApiStore.getState().setWorkspace(`reset-${resets++}`);
  useApiStore.setState({
    workspaceId: null,
    loading: false,
    collections: [],
    environments: [],
    history: [],
    cookies: [],
  });
});

/** Every refresh, its command, and how to read what it wrote. */
const REFRESHES = [
  { name: "reloadTree", command: "api_load_tree", read: () => useApiStore.getState().collections[0]?.id, prefix: "col" },
  {
    name: "reloadEnvironments",
    command: "api_list_environments",
    read: () => useApiStore.getState().environments[0]?.id,
    prefix: "env",
  },
  { name: "reloadHistory", command: "api_list_history_meta", read: () => useApiStore.getState().history[0]?.id, prefix: "hist" },
  { name: "reloadCookies", command: "api_list_cookies", read: () => useApiStore.getState().cookies[0]?.id, prefix: "cookie" },
] as const;

describe("a refresh answering after a workspace switch", () => {
  for (const refresh of REFRESHES) {
    it(`${refresh.name}: drops A's answer once the store is on B`, async () => {
      await useApiStore.getState().setWorkspace("A");
      expect(refresh.read()).toBe(`${refresh.prefix}-A`);

      hold(refresh.command);
      const pending = useApiStore.getState()[refresh.name]();
      holding.delete(refresh.command);

      await useApiStore.getState().setWorkspace("B");
      expect(refresh.read()).toBe(`${refresh.prefix}-B`);

      await release(refresh.command);
      await pending;
      expect(useApiStore.getState().workspaceId).toBe("B");
      expect(refresh.read()).toBe(`${refresh.prefix}-B`);
    });

    it(`${refresh.name}: drops the first visit's answer after A → B → A`, async () => {
      await useApiStore.getState().setWorkspace("A");

      hold(refresh.command);
      const pending = useApiStore.getState()[refresh.name]();
      holding.delete(refresh.command);

      await useApiStore.getState().setWorkspace("B");
      await useApiStore.getState().setWorkspace("A");
      // What the second visit loaded, marked so the first visit's answer would be visible if taken.
      useApiStore.setState({
        collections: [{ id: "col-A2" } as never],
        environments: [{ id: "env-A2" } as never],
        history: [{ id: "hist-A2" } as never],
        cookies: [{ id: "cookie-A2" } as never],
      });

      await release(refresh.command);
      await pending;
      expect(refresh.read()).toBe(`${refresh.prefix}-A2`);
    });
  }

  it("still applies an answer when nothing moved", async () => {
    await useApiStore.getState().setWorkspace("A");
    useApiStore.setState({ collections: [] });
    hold("api_load_tree");
    const pending = useApiStore.getState().reloadTree();
    await release("api_load_tree");
    await pending;
    expect(useApiStore.getState().collections[0]?.id).toBe("col-A");
  });

  it("drops the first visit's initial load after A → B → A", async () => {
    hold("api_load_tree");
    const first = useApiStore.getState().setWorkspace("A");
    // Let `init` reach the held tree read.
    await new Promise((r) => setTimeout(r, 0));
    holding.delete("api_load_tree");

    await useApiStore.getState().setWorkspace("B");
    await useApiStore.getState().setWorkspace("A");
    useApiStore.setState({ collections: [{ id: "col-A2" } as never] });

    await release("api_load_tree");
    await first;
    expect(useApiStore.getState().collections[0]?.id).toBe("col-A2");
  });
});

describe("a request tab's unsaved state", () => {
  const row = {
    id: "r1",
    collection_id: "c1",
    folder_id: null,
    name: "Prod",
    protocol: "http" as const,
    method: "POST",
    url: "https://example.test/search",
    spec: JSON.stringify({ protocol: "http", method: "POST", url: "https://example.test/search" }),
    sort_order: 0,
    created_at: "",
    updated_at: "",
  };
  const tab = { requestId: "r1", name: "Prod" };

  it("is unsaved after an edit, and saved again once the edit is undone", () => {
    const opened = parseSpec(row);
    expect(requestDirty([row], { ...tab, draft: { ...opened, url: "https://example.test/other" } })).toBe(true);
    expect(requestDirty([row], { ...tab, draft: { ...opened, url: row.url } })).toBe(false);
    expect(requestDirty([row], { ...tab, name: "Prod 2", draft: opened })).toBe(true);
  });

  it("is always unsaved on a scratch tab, which has no row to agree with", () => {
    expect(requestDirty([row], { requestId: null, name: "", draft: parseSpec(row) })).toBe(true);
  });

  it("compares JSON-shaped values, with undefined keys as absent", () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameValue({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameValue([], {})).toBe(false);
  });
});

/** Walking the tree used to leave one settings tab behind per folder clicked (user report,
 * 2026-11-30): a click now opens a preview that the next click replaces. */
describe("a settings tab opened from the tree", () => {
  const folder = (id: string) =>
    ({ id, collection_id: "c-1", parent_id: null, name: id, description: "", auth: "", pre_script: "", post_script: "", variables: "[]" }) as never;

  beforeEach(() => {
    useApiStore.setState({
      collections: [{ id: "c-1", name: "c", description: "", auth: "", pre_script: "", post_script: "", variables: "[]" } as never],
      folders: [folder("f-1"), folder("f-2"), folder("f-3")],
      openTabs: [],
      entityTabs: [],
      tabOrder: ["req"],
      activeTabId: null,
    });
  });

  const names = () => useApiStore.getState().entityTabs.map((tab) => tab.entityId);

  it("is replaced, in its slot, by the next folder clicked", () => {
    const store = useApiStore.getState();
    store.openEntityTab("folder", "f-1", { preview: true });
    const second = store.openEntityTab("folder", "f-2", { preview: true });
    expect(names()).toEqual(["f-2"]);
    expect(useApiStore.getState().tabOrder).toEqual(["req", second]);
    expect(useApiStore.getState().activeTabId).toBe(second);
  });

  it("stays once it is edited, double-clicked or opened on purpose", () => {
    const store = useApiStore.getState();
    const first = store.openEntityTab("folder", "f-1", { preview: true })!;
    store.updateEntityDraft(first, { description: "typed" });
    store.openEntityTab("folder", "f-2", { preview: true });
    expect(names()).toEqual(["f-1", "f-2"]);

    const second = useApiStore.getState().entityTabs[1].id;
    store.keepEntityTab(second);
    store.openEntityTab("folder", "f-3", { preview: true });
    expect(names()).toEqual(["f-1", "f-2", "f-3"]);

    // The menu's «Configuración» on a row already showing as a preview keeps that tab.
    store.openEntityTab("folder", "f-3");
    expect(useApiStore.getState().entityTabs[2].preview).toBeUndefined();
    store.openEntityTab("collection", "c-1", { preview: true });
    expect(names()).toEqual(["f-1", "f-2", "f-3", "c-1"]);
  });
});

describe("the tab strip", () => {
  const order = () => useApiStore.getState().tabOrder;
  const three = async () => {
    await useApiStore.getState().setWorkspace("tabs");
    const store = useApiStore.getState();
    return [store.openScratchTab(), store.openScratchTab(), store.openScratchTab()];
  };

  it("moves a tab to a slot counted before the move", async () => {
    const [a, b, c] = await three();
    useApiStore.getState().moveTab(a, 3);
    expect(order()).toEqual([b, c, a]);
    useApiStore.getState().moveTab(a, 0);
    expect(order()).toEqual([a, b, c]);
    useApiStore.getState().moveTab(b, 2);
    expect(order()).toEqual([a, b, c]);
  });

  it("closes several and keeps the focus on one that stays", async () => {
    const [a, b, c] = await three();
    useApiStore.getState().closeTabs([b, c]);
    expect(order()).toEqual([a]);
    expect(useApiStore.getState().activeTabId).toBe(a);
  });

  it("reopens the last one closed, with its draft, where it was", async () => {
    const [a, b, c] = await three();
    useApiStore.getState().updateDraft(b, { url: "https://x" });
    useApiStore.getState().closeTab(b);
    expect(useApiStore.getState().reopenClosedTab()).toBe(true);
    const back = order()[1];
    expect(order()).toEqual([a, back, c]);
    expect(useApiStore.getState().openTabs.find((tab) => tab.id === back)?.draft.url).toBe("https://x");
    expect(useApiStore.getState().activeTabId).toBe(back);
    expect(useApiStore.getState().reopenClosedTab()).toBe(false);
  });

  it("shows past sends in one tab until something is edited in it", async () => {
    await three();
    const { openHistoryTab, updateDraft } = useApiStore.getState();
    const spec = useApiStore.getState().openTabs[0].draft;
    const entry = (name: string) => ({ name, at: "2026-12-22T10:00:00Z", requestId: null });
    openHistoryTab(entry("one"), spec);
    const second = openHistoryTab(entry("two"), spec);
    expect(order()).toHaveLength(4);
    updateDraft(second, { url: "https://edited" });
    openHistoryTab(entry("three"), spec);
    expect(order()).toHaveLength(5);
    expect(useApiStore.getState().openTabs.map((tab) => tab.name)).toContain("two");
  });
});
