import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Where a window opens: the workspace it was opened from, then its own last one, then the main
 * window's — and the first in the list only when none of those still exists.
 *
 * Pinned because the failure is quiet: an app window that opens on the wrong workspace looks like a
 * perfectly working window showing somebody else's collections.
 */

const WORKSPACES = [
  { id: "ws-a", name: "A" },
  { id: "ws-b", name: "B" },
  { id: "ws-c", name: "C" },
];
const PROJECTS: Record<string, { id: string; workspace_id: string }[]> = {
  "ws-a": [{ id: "p-a1", workspace_id: "ws-a" }],
  "ws-b": [
    { id: "p-b1", workspace_id: "ws-b" },
    { id: "p-b2", workspace_id: "ws-b" },
  ],
  "ws-c": [{ id: "p-c1", workspace_id: "ws-c" }],
};

type Identity = { label: string; main: boolean; openedIn: string | null };

async function boot(identity: Identity, settings: Record<string, string>) {
  vi.resetModules();
  const written: Record<string, string> = {};
  vi.doMock("../lib/windowIdentity", () => ({
    WINDOW: { ...identity, satellite: identity.main ? null : { kind: "app", refId: "notes" } },
    isMainWindow: () => identity.main,
  }));
  vi.doMock("@tauri-apps/api/core", () => ({
    invoke: (name: string, args: Record<string, string>) => {
      switch (name) {
        case "list_workspaces":
          return Promise.resolve(WORKSPACES);
        case "list_projects":
          // Copies, as the backend hands back: every read is new objects for the same rows.
          return Promise.resolve((PROJECTS[args.workspaceId] ?? []).map((project) => ({ ...project })));
        case "get_setting":
          return Promise.resolve(settings[args.key] ?? null);
        case "set_setting":
          written[args.key] = args.value;
          return Promise.resolve(null);
        default:
          return Promise.resolve(null);
      }
    },
  }));
  const { useWorkspaceStore } = await import("./workspaceStore");
  await useWorkspaceStore.getState().loadWorkspaces();
  const { activeWorkspaceId, activeProjectId } = useWorkspaceStore.getState();
  return { activeWorkspaceId, activeProjectId, written };
}

const NOTES = "sat-app-notes";

describe("where a window opens", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("an app window opens on the workspace it was opened from, whatever it held last time", async () => {
    const result = await boot(
      { label: NOTES, main: false, openedIn: "ws-b" },
      {
        [`last_active_workspace_id:${NOTES}`]: "ws-a",
        last_active_workspace_id: "ws-b",
        last_active_project_id: "p-b2",
      },
    );
    expect(result.activeWorkspaceId).toBe("ws-b");
    // And on the opener's repository, which is in that workspace.
    expect(result.activeProjectId).toBe("p-b2");
    // Recorded, so a tray restore brings it back here and not to the week-old one.
    expect(result.written[`last_active_workspace_id:${NOTES}`]).toBe("ws-b");
  });

  it("a restored window goes back to the workspace it recorded", async () => {
    const result = await boot(
      { label: NOTES, main: false, openedIn: null },
      { [`last_active_workspace_id:${NOTES}`]: "ws-c", last_active_workspace_id: "ws-b" },
    );
    expect(result.activeWorkspaceId).toBe("ws-c");
    expect(result.written).toEqual({});
  });

  it("a recorded workspace that was deleted falls back to the main window's, not the first", async () => {
    const result = await boot(
      { label: NOTES, main: false, openedIn: null },
      { [`last_active_workspace_id:${NOTES}`]: "ws-deleted", last_active_workspace_id: "ws-c" },
    );
    expect(result.activeWorkspaceId).toBe("ws-c");
  });

  it("an opener that no longer exists is skipped like any other stale id", async () => {
    const result = await boot(
      { label: NOTES, main: false, openedIn: "ws-deleted" },
      { [`last_active_workspace_id:${NOTES}`]: "ws-b" },
    );
    expect(result.activeWorkspaceId).toBe("ws-b");
    expect(result.written).toEqual({});
  });

  it("the main window keeps reading its own key", async () => {
    const result = await boot(
      { label: "main", main: true, openedIn: null },
      { last_active_workspace_id: "ws-c", [`last_active_workspace_id:${NOTES}`]: "ws-a" },
    );
    expect(result.activeWorkspaceId).toBe("ws-c");
    expect(result.activeProjectId).toBe("p-c1");
  });

  it("nothing recorded anywhere is the one case that lands on the first workspace", async () => {
    const result = await boot({ label: NOTES, main: false, openedIn: null }, {});
    expect(result.activeWorkspaceId).toBe("ws-a");
  });
});

/**
 * A switch to a workspace whose repositories are already loaded lands on one in the same update.
 *
 * Pinned because the gap is invisible in the state a test usually reads: `activeProjectId` ends up
 * right either way, but while it was `null` the main column unmounted every repository view and
 * mounted them all again — the stall people felt on every workspace switch.
 */
describe("switching workspace", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  async function main() {
    await boot({ label: "main", main: true, openedIn: null }, { last_active_workspace_id: "ws-b" });
    const { useWorkspaceStore } = await import("./workspaceStore");
    return useWorkspaceStore;
  }

  it("back to a loaded workspace, its last picked repository is active at once", async () => {
    const store = await main();
    store.getState().setActiveProject("p-b2");
    await store.getState().loadProjects("ws-a");
    store.getState().setActiveWorkspace("ws-a");
    expect(store.getState().activeProjectId).toBe("p-a1");

    store.getState().setActiveWorkspace("ws-b");
    expect(store.getState().activeProjectId).toBe("p-b2");
  });

  it("after boot every workspace is ready, so even a first switch lands at once", async () => {
    const store = await main();
    await vi.waitFor(() => expect(store.getState().projectsByWorkspace["ws-c"]).toBeDefined());
    store.getState().setActiveWorkspace("ws-c");
    expect(store.getState().activeProjectId).toBe("p-c1");
  });

  it("a satellite does not read ahead: a workspace it never loaded still waits for its list", async () => {
    await boot({ label: NOTES, main: false, openedIn: "ws-b" }, {});
    const { useWorkspaceStore: store } = await import("./workspaceStore");
    store.getState().setActiveWorkspace("ws-c");
    expect(store.getState().activeProjectId).toBeNull();
    await vi.waitFor(() => expect(store.getState().activeProjectId).toBe("p-c1"));
  });

  it("a re-read that changed nothing hands back the very same rows", async () => {
    const store = await main();
    const before = store.getState().projectsByWorkspace["ws-b"];
    const active = store.getState().activeProject();
    await store.getState().loadProjects("ws-b");
    expect(store.getState().projectsByWorkspace["ws-b"]).toBe(before);
    expect(store.getState().activeProject()).toBe(active);
  });

  it("focusing a repository of a loaded workspace never passes through no repository", async () => {
    const store = await main();
    await store.getState().loadProjects("ws-a");
    const seen: Array<string | null> = [];
    const stop = store.subscribe((state) => seen.push(state.activeProjectId));
    await store.getState().focusProject("ws-a", "p-a1");
    stop();
    expect(seen).not.toContain(null);
    expect(store.getState().activeProjectId).toBe("p-a1");
  });
});
