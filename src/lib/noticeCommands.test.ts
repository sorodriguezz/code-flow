import { beforeEach, describe, expect, it, vi } from "vitest";

const run = vi.fn(async () => {});
const follow = vi.fn(async () => {});
let items: unknown[] = [];

vi.mock("../state/languageStore", () => ({ translate: (key: string) => key }));
vi.mock("../state/notificationStore", () => ({
  useNotificationStore: { getState: () => ({ items }) },
  pendingActions: (rows: { status: string; resolvedAt?: number }[]) => rows.filter((r) => r.status === "action" && r.resolvedAt === undefined),
  runNotificationAction: run,
  followNotification: follow,
}));

import { answerWaitingNotice, dismissAllNotices, onNoticeCommand, openLastNotice } from "./noticeCommands";
import { useToastStore } from "../state/toastStore";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const ask = (id: string, finishedAt: number) => ({
  id,
  status: "action",
  finishedAt,
  actions: [
    { id: "allow", labelKey: "a", primary: true },
    { id: "follow", labelKey: "b" },
    { id: "deny", labelKey: "c", danger: true },
  ],
});

describe("notice commands", () => {
  beforeEach(() => {
    run.mockClear();
    follow.mockClear();
    useToastStore.setState({ toasts: [] });
  });

  it("approves the newest question with its main button, and rejects with the dangerous one", async () => {
    items = [ask("old", 1), ask("new", 2), { id: "done", status: "success", finishedAt: 3 }];
    answerWaitingNotice(true);
    await flush();
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: "new" }), expect.objectContaining({ id: "allow" }));
    answerWaitingNotice(false);
    await flush();
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ id: "new" }), expect.objectContaining({ id: "deny" }));
  });

  it("says so when nothing waits, instead of doing something else", async () => {
    items = [{ id: "done", status: "success", finishedAt: 3 }];
    answerWaitingNotice(true);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.slice(-1)[0]?.message).toBe("notifications.keysNothingWaiting");
  });

  it("opens the newest notification that goes somewhere", async () => {
    items = [
      { id: "a", status: "success", finishedAt: 5 },
      { id: "b", status: "success", finishedAt: 4, target: { kind: "chat" } },
      { id: "c", status: "success", finishedAt: 1, target: { kind: "chat" } },
    ];
    openLastNotice();
    await flush();
    expect(follow).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
  });

  it("closes every toast and tells the bell's cards", () => {
    useToastStore.getState().pushToast("uno", "info");
    useToastStore.getState().pushToast("dos", "success");
    const heard = vi.fn();
    const off = onNoticeCommand(heard);
    dismissAllNotices();
    off();
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(heard).toHaveBeenCalledWith("dismissAll");
  });
});
