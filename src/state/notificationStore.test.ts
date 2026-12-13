import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The notification centre's own bookkeeping: the same thing again regroups instead of piling up,
 * what waits on the user is refreshed silently and closed by `resolve` / `reconcile`, "clear" keeps
 * what is waiting and can be undone, and a muted source is not recorded — except what waits on an
 * answer, and the settings' test.
 */

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../lib/nativeNotify", () => ({
  sendNativeNotification: () => {},
  onNativeNotificationAction: () => () => {},
  setAttentionBadge: async () => {},
  requestAttention: async () => {},
}));

const { useNotificationStore, pendingActions } = await import("./notificationStore");
const { usePreferencesStore } = await import("./preferencesStore");

const push = (patch: Record<string, unknown> = {}) =>
  useNotificationStore.getState().push({
    source: "git",
    workspaceId: null,
    titleKey: "notifications.title",
    status: "success",
    ...patch,
  } as Parameters<ReturnType<typeof useNotificationStore.getState>["push"]>[0]);

const items = () => useNotificationStore.getState().items;

beforeEach(() => {
  useNotificationStore.setState({ items: [], panelOpen: false });
  usePreferencesStore.setState({ mutedNotificationSources: [], cardlessNotificationSources: [], nativeMutedNotificationSources: [] });
});

describe("notificationStore", () => {
  it("the same key regroups into one row with a count", () => {
    push({ key: "fetch:r1" });
    push({ key: "fetch:r1" });
    push({ key: "fetch:r2" });
    expect(items()).toHaveLength(2);
    expect(items().find((n) => n.key === "fetch:r1")?.count).toBe(2);
  });

  it("a pending action filed again is refreshed in place, then resolved", () => {
    push({ key: "gate:1", status: "action", detail: "first" });
    push({ key: "gate:1", status: "action", detail: "second" });
    expect(items()).toHaveLength(1);
    expect(items()[0]).toMatchObject({ detail: "second", count: 1 });
    expect(pendingActions(items())).toHaveLength(1);

    useNotificationStore.getState().resolve("gate:1");
    expect(pendingActions(items())).toHaveLength(0);
    expect(items()[0]).toMatchObject({ outcome: "done", seen: true });
  });

  it("reconcile closes the actions of a prefix that are no longer live", () => {
    push({ key: "ask:a", status: "action" });
    push({ key: "ask:b", status: "action" });
    push({ key: "gate:c", status: "action" });
    useNotificationStore.getState().reconcile("ask:", ["ask:b"]);
    expect(pendingActions(items()).map((n) => n.key).sort()).toEqual(["ask:b", "gate:c"]);
  });

  it("clear keeps what is waiting and can be undone", () => {
    push({ key: "x" });
    push({ key: "gate:1", status: "action" });
    const removed = useNotificationStore.getState().clear();
    expect(items().map((n) => n.key)).toEqual(["gate:1"]);
    useNotificationStore.getState().restore(removed);
    expect(items().map((n) => n.key).sort()).toEqual(["gate:1", "x"]);
  });

  it("a muted source is not recorded, except an action or the settings' test", () => {
    usePreferencesStore.setState({ mutedNotificationSources: ["git"] });
    push({ key: "quiet" });
    push({ key: "waiting", status: "action" });
    push({ key: "test", test: true });
    expect(items().map((n) => n.key).sort()).toEqual(["test", "waiting"]);
  });
});
