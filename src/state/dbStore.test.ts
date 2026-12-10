import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbDataTab } from "./dbStore";

/**
 * A data tab's foreign keys — what the grid's "open the related row" arrows are drawn from. They
 * used to be asked for only when a tab was opened, so a tab restored after a restart or a reload
 * had none, and its arrows were gone for good (user report: "perdí la redirección que había").
 */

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

const { useDbStore, DEFAULT_DATA_UI, byEnvironment } = await import("./dbStore");
const { EMPTY_QUERY_OPTIONS } = await import("../types/database");

const FK = { column: "profesional_id", ref_schema: "public", ref_table: "profesionales", ref_column: "id" };
const NODE = { kind: "table" as const, database: "app", schema: "public", name: "citas" };

/** A data tab as `rehydrateTab` builds it at start-up: nothing loaded, no columns, no keys. */
function restoredTab(id: string): DbDataTab {
  return {
    id,
    kind: "data",
    connectionId: "c1",
    node: NODE,
    name: "citas",
    offset: 0,
    limit: 100,
    filter: "",
    filterDraft: "",
    options: EMPTY_QUERY_OPTIONS,
    optionsDraft: EMPTY_QUERY_OPTIONS,
    sort: [],
    loading: false,
    runId: null,
    countRunId: null,
    result: null,
    total: null,
    columns: [],
    foreignKeys: [],
    pending: {},
    deleted: [],
    inserted: [],
    replaced: {},
    insertedDocs: [],
    error: null,
    ui: DEFAULT_DATA_UI,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const tab = (id: string) => useDbStore.getState().tabs.find((entry) => entry.id === id) as DbDataTab;
const asked = () => calls.filter((name) => name === "db_foreign_keys").length;

beforeEach(() => {
  calls = [];
  handlers = {
    db_table_data: () => ({
      statement: "SELECT * FROM public.citas",
      columns: [{ name: "profesional_id", type_name: "int4" }],
      rows: [["5"]],
      duration_ms: 1,
    }),
    db_children: () => [{ kind: "column", name: "profesional_id" }],
    db_row_count: () => 1,
    db_foreign_keys: () => [FK],
    db_connected: () => [],
  };
  useDbStore.setState({ tabs: [], activeTabId: null });
});

describe("a data tab's foreign keys", () => {
  it("are asked for when a restored tab first loads", async () => {
    useDbStore.setState({ tabs: [restoredTab("t1")], activeTabId: "t1" });

    await useDbStore.getState().loadData("t1");
    await settle();

    expect(tab("t1").foreignKeys).toEqual([FK]);
    expect(asked()).toBe(1);
  });

  it("are not asked for again on the next page", async () => {
    useDbStore.setState({ tabs: [restoredTab("t1")], activeTabId: "t1" });
    await useDbStore.getState().loadData("t1");
    await settle();

    await useDbStore.getState().loadData("t1");
    await settle();

    expect(asked()).toBe(1);
  });

  it("are asked for once when a tab is opened", async () => {
    useDbStore.getState().openData("c1", NODE, "citas");
    for (let i = 0; i < 5; i++) await settle();

    const opened = useDbStore.getState().tabs.find((entry) => entry.kind === "data") as DbDataTab;
    expect(opened.foreignKeys).toEqual([FK]);
    expect(asked()).toBe(1);
  });

  it("leave the rows alone when the catalog refuses them", async () => {
    handlers.db_foreign_keys = () => {
      throw new Error("permission denied for pg_constraint");
    };
    useDbStore.setState({ tabs: [restoredTab("t1")], activeTabId: "t1" });

    await useDbStore.getState().loadData("t1");
    await settle();

    expect(tab("t1").foreignKeys).toEqual([]);
    expect(tab("t1").result?.rows).toEqual([["5"]]);
    expect(tab("t1").error).toBeNull();
  });
});

/** The strip's tabs move by drag, as the editor's do (user request, 2026-11-30). */
describe("moveTab", () => {
  const order = () => useDbStore.getState().tabs.map((tab) => tab.id);

  beforeEach(() => {
    useDbStore.setState({ tabs: ["a", "b", "c", "d"].map(restoredTab), activeTabId: "a" });
  });

  it("drops a tab into the gap it was let go over, in either direction", () => {
    useDbStore.getState().moveTab("a", 3); // between c and d
    expect(order()).toEqual(["b", "c", "a", "d"]);
    useDbStore.getState().moveTab("d", 0); // before the first
    expect(order()).toEqual(["d", "b", "c", "a"]);
    useDbStore.getState().moveTab("b", 4); // after the last
    expect(order()).toEqual(["d", "c", "a", "b"]);
  });

  it("leaves the strip alone for the gaps either side of the tab, or an unknown tab", () => {
    useDbStore.getState().moveTab("b", 1);
    useDbStore.getState().moveTab("b", 2);
    useDbStore.getState().moveTab("zz", 0);
    expect(order()).toEqual(["a", "b", "c", "d"]);
    expect(useDbStore.getState().activeTabId).toBe("a");
  });
});

/**
 * Re-scoping or moving a connection from the tree. The commands behind these answer nothing (a
 * Rust `()`, which arrives as `null`), and the store read that empty answer as a failure: a share
 * was put back the moment it was drawn and a moved connection stayed on the shelf it had left,
 * until the window was closed and opened again (user report, 2026-12-09, in an island).
 */
describe("a connection's scope and workspace", () => {
  const ROW = {
    id: "c1",
    workspace_id: "w1",
    name: "REDIS SALUD",
    group_name: "",
    kind: "redis" as const,
    spec: "{}",
    color: "",
    sort_order: 0,
    created_at: "",
    updated_at: "",
    scope: "workspace" as const,
  };
  const GROUP = { id: "g1", workspace_id: "w1", name: "Salud", sort_order: 0, created_at: "", scope: "workspace" as const };
  const scopeOf = () => useDbStore.getState().connections[0]?.scope;

  beforeEach(() => {
    useDbStore.setState({ workspaceId: "w1", connections: [ROW], groups: [] });
  });

  it("keeps a share the backend accepted", async () => {
    await useDbStore.getState().setConnectionScope("c1", true, ["w1", "w2"]);
    expect(scopeOf()).toBe("shared");
    await useDbStore.getState().setConnectionScope("c1", true);
    expect(scopeOf()).toBe("global");
    await useDbStore.getState().setConnectionScope("c1", false);
    expect(scopeOf()).toBe("workspace");
  });

  it("puts the scope back when the backend refuses it", async () => {
    handlers.db_set_connection_scope = () => {
      throw new Error("locked");
    };
    await useDbStore.getState().setConnectionScope("c1", true, ["w1", "w2"]);
    expect(scopeOf()).toBe("workspace");
  });

  it("keeps a group's share, members included", async () => {
    const member = { ...ROW, group_name: "Salud" };
    useDbStore.setState({ connections: [member], groups: [GROUP] });
    await useDbStore.getState().setGroupScope("Salud", true, ["w1", "w2"]);
    expect(useDbStore.getState().groups[0]?.scope).toBe("shared");
    expect(scopeOf()).toBe("shared");
  });

  it("reads the tree again once a connection has moved to another workspace", async () => {
    handlers.db_load_tree = () => ({ connections: [], groups: [], consoles: [] });
    handlers.db_list_history = () => [];
    await useDbStore.getState().moveConnectionToWorkspace("c1", "w2");
    await settle();
    expect(calls).toContain("db_load_tree");
    expect(useDbStore.getState().connections).toEqual([]);
  });
});

/**
 * The explorer draws each list by environment — Sin entorno, DEV, TEST, PROD — instead of in the
 * order the connections were created (user's ask, 2026-12-09).
 */
describe("connections by environment", () => {
  const row = (id: string, environment: string, group_name = "") => ({
    id,
    workspace_id: "w1",
    name: id,
    group_name,
    kind: "postgres" as const,
    spec: JSON.stringify(environment ? { environment } : {}),
    color: "",
    sort_order: 0,
    created_at: "",
    updated_at: "",
    scope: "workspace" as const,
  });
  const ids = (rows: { id: string }[]) => rows.map((entry) => entry.id);

  it("puts unmarked first and production last, keeping each section's own order", () => {
    const rows = [row("p1", "prod"), row("d1", "dev"), row("n1", ""), row("t1", "test"), row("d2", "dev")];
    const sections = byEnvironment(rows);
    expect(sections.map(([environment]) => environment)).toEqual(["", "dev", "test", "prod"]);
    expect(sections.map(([, members]) => ids(members))).toEqual([["n1"], ["d1", "d2"], ["t1"], ["p1"]]);
  });

  it("returns only the sections that hold something, and nothing for an empty list", () => {
    expect(byEnvironment([row("d1", "dev"), row("p1", "prod")]).map(([environment]) => environment)).toEqual([
      "dev",
      "prod",
    ]);
    expect(byEnvironment([])).toEqual([]);
  });

  it("files an environment it does not know, or a spec it cannot read, as unmarked", () => {
    const unreadable = { ...row("x1", ""), spec: "{" };
    const sections = byEnvironment([row("s1", "staging"), unreadable]);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.[0]).toBe("");
  });

  it("moves a connection past its neighbour in the same section, skipping the other sections", async () => {
    useDbStore.setState({
      workspaceId: "w1",
      connections: [row("d1", "dev"), row("p1", "prod"), row("d2", "dev")],
    });
    await useDbStore.getState().moveConnection("d2", -1);
    expect(ids(useDbStore.getState().connections)).toEqual(["d2", "p1", "d1"]);
  });

  it("does not move the first connection of a section up into the one above", async () => {
    useDbStore.setState({ workspaceId: "w1", connections: [row("d1", "dev"), row("p1", "prod")] });
    await useDbStore.getState().moveConnection("p1", -1);
    expect(ids(useDbStore.getState().connections)).toEqual(["d1", "p1"]);
  });
});
