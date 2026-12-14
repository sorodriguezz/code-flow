import { describe, expect, it, vi } from "vitest";

type Handler = (event: { payload: unknown }) => void;
const heard: Handler[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: Handler) => {
    if (name === "app:changed") heard.push(handler);
    return () => {};
  },
}));

const { isForWorkspace, onAppChanged } = await import("./appChanges");

describe("appChanges", () => {
  it("hands each change to the apps of its area, with one listener for all of them", async () => {
    const api = vi.fn();
    const remote = vi.fn();
    onAppChanged("api", api);
    onAppChanged("remote", remote);
    await Promise.resolve();
    expect(heard).toHaveLength(1);
    heard[0]({ payload: { area: "api", command: "api_create_request", workspaceId: "w" } });
    expect(api).toHaveBeenCalledWith({ area: "api", command: "api_create_request", workspaceId: "w" });
    expect(remote).not.toHaveBeenCalled();
  });

  it("one app failing does not keep the next from hearing it", () => {
    const after = vi.fn();
    onAppChanged("notes", () => {
      throw new Error("boom");
    });
    onAppChanged("notes", after);
    heard[0]({ payload: { area: "notes", command: "x" } });
    expect(after).toHaveBeenCalledOnce();
  });

  it("takes a change without a workspace as the one on screen, and none when nothing is loaded", () => {
    expect(isForWorkspace({ area: "a", command: "c", workspaceId: "w" }, "w")).toBe(true);
    expect(isForWorkspace({ area: "a", command: "c", workspaceId: "other" }, "w")).toBe(false);
    expect(isForWorkspace({ area: "a", command: "c", workspaceId: null }, "w")).toBe(true);
    expect(isForWorkspace({ area: "a", command: "c" }, null)).toBe(false);
  });
});
