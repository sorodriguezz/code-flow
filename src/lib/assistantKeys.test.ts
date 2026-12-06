import { describe, expect, it, vi } from "vitest";

vi.mock("./aiPanelNav", () => ({ FOCUS_CHAT_EVENT: "focus", openNewChat: vi.fn(), openWorkspaceChat: vi.fn() }));
vi.mock("../state/aiPanelStore", () => ({ INBOX_KEY: "inbox", NO_WORKSPACE: "__none__", useAiPanelStore: { getState: () => ({}) } }));
vi.mock("../state/uiStore", () => ({ useUiStore: { getState: () => ({}) } }));
vi.mock("../state/workspaceStore", () => ({ useWorkspaceStore: { getState: () => ({}) } }));

import { activeChatTab, stepTab } from "./assistantKeys";

const tabs = [
  { key: "chat:a", kind: "chat" as const },
  { key: "pr:1", kind: "pr" as const },
  { key: "wschat:b", kind: "wsChat" as const },
];

describe("stepTab", () => {
  it("walks the strip forward from the Inbox and wraps", () => {
    expect(stepTab(tabs, "inbox", 1)).toBe("chat:a");
    expect(stepTab(tabs, "chat:a", 1)).toBe("pr:1");
    expect(stepTab(tabs, "wschat:b", 1)).toBe("inbox");
  });

  it("walks backward and wraps", () => {
    expect(stepTab(tabs, "inbox", -1)).toBe("wschat:b");
    expect(stepTab(tabs, "pr:1", -1)).toBe("chat:a");
  });

  it("starts from the Inbox when the active tab is gone", () => {
    expect(stepTab(tabs, "chat:closed", 1)).toBe("chat:a");
    expect(stepTab([], "inbox", 1)).toBe("inbox");
  });
});

describe("activeChatTab", () => {
  it("answers only for a chat on screen", () => {
    expect(activeChatTab(tabs, "chat:a")?.key).toBe("chat:a");
    expect(activeChatTab(tabs, "wschat:b")?.key).toBe("wschat:b");
    expect(activeChatTab(tabs, "pr:1")).toBeNull();
    expect(activeChatTab(tabs, "inbox")).toBeNull();
    expect(activeChatTab(tabs, undefined)).toBeNull();
  });
});
