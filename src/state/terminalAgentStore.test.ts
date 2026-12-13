import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalAgent } from "../types/domain";

/**
 * What a terminal's agent files when its turn ends out of sight: under the terminal's own
 * repository and workspace (not whichever one is in front), and — stopped to ask — as a row waiting
 * on the user until it goes on.
 */

const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  resolve: vi.fn(),
  listener: undefined as ((agent: TerminalAgent) => void) | undefined,
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => [] }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {} }));
vi.mock("../lib/tauri/events", async (original) => ({
  ...(await original<typeof import("../lib/tauri/events")>()),
  onTerminalAgent: async (callback: (agent: TerminalAgent) => void) => {
    mocks.listener = callback;
    return () => {};
  },
}));
vi.mock("./notificationStore", () => ({
  notify: mocks.notify,
  resolveNotification: mocks.resolve,
  registerNotificationAction: () => () => {},
  followNotification: async () => {},
}));

const { startTerminalAgents } = await import("./terminalAgentStore");
const { useWorkspaceStore } = await import("./workspaceStore");
const { useTerminalStore } = await import("./terminalStore");

function agent(state: TerminalAgent["state"], over: Partial<TerminalAgent> = {}): TerminalAgent {
  return { session_id: "s1", agent: "claude", state, kind: null, summary: "", prompt: "fix it", reply: "", cwd: "/work/api/src", since: 0, turn: 0, ...over };
}

beforeEach(() => {
  mocks.notify.mockClear();
  mocks.resolve.mockClear();
  useWorkspaceStore.setState({
    activeWorkspaceId: "ws-front",
    projectsByWorkspace: { "ws-api": [{ id: "p-api", workspace_id: "ws-api", local_path: "/work/api" }] },
  } as never);
  useTerminalStore.setState({ byProject: {} } as never);
  startTerminalAgents();
});

describe("terminal agents", () => {
  it("files a finished turn under the terminal's own repository, as the terminal's", async () => {
    await Promise.resolve();
    mocks.listener?.(agent("working"));
    mocks.listener?.(agent("done"));
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({
      source: "terminal",
      workspaceId: "ws-api",
      status: "success",
      target: { view: "agents", projectId: "p-api" },
    }));
  });

  it("files a turn stopped to ask as waiting on the user, settled when it goes on", async () => {
    await Promise.resolve();
    mocks.listener?.(agent("working", { session_id: "s2" }));
    mocks.listener?.(agent("blocked", { session_id: "s2" }));
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ status: "action", key: "terminalAsk:s2" }));
    mocks.listener?.(agent("working", { session_id: "s2" }));
    expect(mocks.resolve).toHaveBeenCalledWith("terminalAsk:s2");
  });
});
