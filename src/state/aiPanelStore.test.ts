import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestSummary } from "../types/domain";

/**
 * The assistant's navigation: one door (`open`), tabs per workspace, and a persistence that can
 * never replace what is on disk with the few tabs opened before it was read.
 *
 * Pinned because every failure here is one the user described as "it bugs out, information gets
 * lost, things overlap": a duplicate tab, a blank chat that multiplies, a restored strip that loses
 * its tabs to the first one opened this session.
 */

let settings: Record<string, string> = {};
let written: Record<string, string> = {};
let releaseReads: (() => void) | null = null;

function pr(id: number, title = `PR ${id}`): PullRequestSummary {
  return {
    id,
    title,
    description: "",
    status: "open",
    source_branch: `feature/${id}`,
    target_branch: "main",
    author: "ana",
    created_at: "2026-09-23T10:00:00Z",
    url: `https://git.example.com/acme/web/pull/${id}`,
    provider: "github",
  };
}

async function boot(opts: { holdReads?: boolean } = {}) {
  vi.resetModules();
  vi.useFakeTimers();
  const gate = opts.holdReads ? new Promise<void>((resolve) => (releaseReads = resolve)) : Promise.resolve();
  vi.doMock("@tauri-apps/api/core", () => ({
    invoke: async (name: string, args: { key: string; value?: string }) => {
      if (name === "get_setting") {
        await gate;
        return settings[args.key] ?? null;
      }
      if (name === "set_setting") {
        written[args.key] = args.value ?? "";
        return undefined;
      }
      return null;
    },
  }));
  const workspace = await import("./workspaceStore");
  workspace.useWorkspaceStore.setState({
    activeWorkspaceId: "ws-1",
    activeProjectId: "p-1",
    projectsByWorkspace: {
      "ws-1": [{ id: "p-1", workspace_id: "ws-1", name: "web" } as never],
      "ws-2": [{ id: "p-2", workspace_id: "ws-2", name: "api" } as never],
    },
  });
  const ui = await import("./uiStore");
  const panel = await import("./aiPanelStore");
  return { panel, ui, workspace };
}

beforeEach(() => {
  settings = {};
  written = {};
  releaseReads = null;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("open", () => {
  it("focuses what is already open instead of duplicating it", async () => {
    const { panel } = await boot();
    const first = panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(42) });
    const second = panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(42, "renamed") });
    const s = panel.useAiPanelStore.getState();
    expect(first).toBe(second);
    expect(s.tabsByWorkspace["ws-1"]).toHaveLength(1);
    expect(s.activeByWorkspace["ws-1"]).toBe(first);
    // The newer snapshot wins: what the caller knows now is fresher than what the tab was opened with.
    const tab = s.tabsByWorkspace["ws-1"][0];
    expect(tab.kind === "pr" && tab.pr.title).toBe("renamed");
  });

  it("keeps one blank chat per repository rather than piling them up", async () => {
    const { panel } = await boot();
    const a = panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1" });
    const b = panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1" });
    expect(a).toBe(b);
    panel.useAiPanelStore.getState().markChatStarted(a);
    const c = panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1" });
    expect(c).not.toBe(a);
    expect(panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"]).toHaveLength(2);
  });

  it("opens a blank chat on an id the caller minted (a subchat)", async () => {
    const { panel } = await boot();
    const key = panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1", conversationId: "conv-sub", fresh: true });
    const tab = panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"][0];
    expect(key).toBe("chat:conv-sub");
    expect(tab.kind === "chat" && tab.fresh).toBe(true);
  });

  it("hands a chat to the interceptor (a chat island) instead of opening a tab", async () => {
    const { panel } = await boot();
    const taken: string[] = [];
    panel.registerOpenInterceptor((target) => {
      if (target.conversationId === "held") {
        taken.push(target.conversationId);
        return true;
      }
      return false;
    });
    panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1", conversationId: "held" });
    expect(taken).toEqual(["held"]);
    expect(panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"] ?? []).toHaveLength(0);
    panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1", conversationId: "other" });
    expect(panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"]).toHaveLength(1);
    panel.registerOpenInterceptor(null);
  });

  it("files a tab under its own project's workspace, not the one on screen", async () => {
    const { panel } = await boot();
    const key = panel.useAiPanelStore.getState().open({ kind: "analysis", projectId: "p-2" });
    const s = panel.useAiPanelStore.getState();
    expect(s.tabsByWorkspace["ws-2"]?.map((t) => t.key)).toEqual([key]);
    expect(s.tabsByWorkspace["ws-1"] ?? []).toHaveLength(0);
  });

  it("opens a finding in the document it belongs to", async () => {
    const { panel } = await boot();
    const key = panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(7), finding: "F-003" });
    const view = panel.useAiPanelStore.getState().view[key];
    expect(view.segment).toBe("findings");
    expect(view.expanded?.["F-003"]).toBe(true);
  });

  it("opens the panel when it focuses, and leaves it alone when it does not", async () => {
    const { panel, ui } = await boot();
    ui.useUiStore.setState({ aiPanelOpen: false });
    panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(1) }, { focus: false });
    expect(ui.useUiStore.getState().aiPanelOpen).toBe(false);
    panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(2) });
    expect(ui.useUiStore.getState().aiPanelOpen).toBe(true);
  });
});

describe("close and the tab cap", () => {
  it("lands on the neighbour when the tab on screen closes, and never closes the Inbox", async () => {
    const { panel } = await boot();
    const store = panel.useAiPanelStore.getState();
    const a = store.open({ kind: "pr", projectId: "p-1", pr: pr(1) });
    const b = store.open({ kind: "pr", projectId: "p-1", pr: pr(2) });
    panel.useAiPanelStore.getState().close(b);
    expect(panel.useAiPanelStore.getState().activeByWorkspace["ws-1"]).toBe(a);
    panel.useAiPanelStore.getState().close(a);
    expect(panel.useAiPanelStore.getState().activeByWorkspace["ws-1"]).toBe(panel.INBOX_KEY);
    panel.useAiPanelStore.getState().close(panel.INBOX_KEY);
    expect(panel.useAiPanelStore.getState().activeByWorkspace["ws-1"]).toBe(panel.INBOX_KEY);
  });

  it("drops the least recently used idle tab past the cap, but never one holding a draft", async () => {
    const { panel } = await boot();
    const keys: string[] = [];
    for (let id = 1; id <= panel.MAX_TABS; id++) {
      vi.advanceTimersByTime(10);
      keys.push(panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(id) }));
    }
    // The oldest has unsent text: it must survive; the next oldest goes instead.
    panel.useAiPanelStore.getState().setDraft(keys[0], "half a reply");
    vi.advanceTimersByTime(10);
    panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(99) });
    const open = panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"].map((t) => t.key);
    expect(open).toHaveLength(panel.MAX_TABS);
    expect(open).toContain(keys[0]);
    expect(open).not.toContain(keys[1]);
  });
});

describe("unread", () => {
  it("is not filed for the tab on screen, and clears when its tab is opened", async () => {
    const { panel, ui } = await boot();
    ui.useUiStore.setState({ aiPanelOpen: true });
    const shown = panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(1) });
    panel.useAiPanelStore.getState().markUnread(shown, { status: "success", workspaceId: "ws-1" });
    expect(panel.useAiPanelStore.getState().unread[shown]).toBeUndefined();

    const elsewhere = panel.chatTabKey("conv-x");
    panel.useAiPanelStore.getState().markUnread(elsewhere, { status: "error", workspaceId: "ws-1" });
    expect(panel.useAiPanelStore.getState().unread[elsewhere]?.status).toBe("error");
    panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1", conversationId: "conv-x" });
    expect(panel.useAiPanelStore.getState().unread[elsewhere]).toBeUndefined();
  });

  it("clears when its tab is closed unread, so the Inbox badge does not stay behind", async () => {
    const { panel } = await boot();
    const store = panel.useAiPanelStore;
    const key = store.getState().open({ kind: "chat", projectId: "p-1", conversationId: "conv-y" }, { focus: false });
    store.getState().markUnread(key, { status: "success", workspaceId: "ws-1" });
    expect(store.getState().unread[key]).toBeDefined();
    store.getState().close(key, "ws-1");
    expect(store.getState().unread[key]).toBeUndefined();
  });
});

describe("persistence", () => {
  it("merges the saved tabs under the ones opened before the read landed, and writes both", async () => {
    settings["ai_panel_ws-1"] = JSON.stringify({
      tabs: [
        { kind: "pr", key: "pr:p-1:5", projectId: "p-1", prId: 5, pr: pr(5) },
        { kind: "analysis", key: "analysis:p-1", projectId: "p-1", jobId: null },
      ],
      active: "analysis:p-1",
      unread: {},
    });
    const { panel } = await boot({ holdReads: true });
    // Opened while the disk read is still pending — the moment the old stores lost their lists.
    const fresh = panel.useAiPanelStore.getState().open({ kind: "pr", projectId: "p-1", pr: pr(8) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(written["ai_panel_ws-1"]).toBeUndefined();

    releaseReads?.();
    await vi.advanceTimersByTimeAsync(1000);
    const saved = JSON.parse(written["ai_panel_ws-1"]) as { tabs: { key: string }[]; active: string };
    expect(saved.tabs.map((t) => t.key)).toEqual(["pr:p-1:5", "analysis:p-1", fresh]);
    // What was opened this session is what is on screen.
    expect(saved.active).toBe(fresh);
  });

  it("does not bring back a blank chat nobody wrote in", async () => {
    const { panel } = await boot();
    const blank = panel.useAiPanelStore.getState().open({ kind: "chat", projectId: "p-1" });
    await vi.advanceTimersByTimeAsync(1000);
    const saved = JSON.parse(written["ai_panel_ws-1"]) as { tabs: { key: string }[] };
    expect(saved.tabs.map((t) => t.key)).not.toContain(blank);
  });
});

describe("workspace chat tabs", () => {
  it("lives in the workspace it names, keeps one blank per workspace, and a chain gets its own", async () => {
    const { panel } = await boot();
    const open = panel.useAiPanelStore.getState().open;
    const a = open({ kind: "wsChat", workspaceId: "ws-2" });
    const b = open({ kind: "wsChat", workspaceId: "ws-2" });
    expect(a).toBe(b);
    expect(a.startsWith("wschat:")).toBe(true);
    const forChain = open({ kind: "wsChat", workspaceId: "ws-2", focusChainId: "chain-1" });
    expect(forChain).not.toBe(a);
    const tabs = panel.useAiPanelStore.getState().tabsByWorkspace["ws-2"];
    expect(tabs.map((t) => t.key)).toEqual([a, forChain]);
    const chainTab = tabs[1];
    expect(chainTab.kind === "wsChat" && chainTab.focusChainId).toBe("chain-1");
    expect(panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"] ?? []).toHaveLength(0);
  });

  it("reopens a conversation from its history in the same tab", async () => {
    const { panel } = await boot();
    const open = panel.useAiPanelStore.getState().open;
    const first = open({ kind: "wsChat", workspaceId: "ws-1", conversationId: "c-1" });
    const again = open({ kind: "wsChat", workspaceId: "ws-1", conversationId: "c-1" });
    expect(first).toBe(again);
    expect(first).toBe(panel.wsChatTabKey("c-1"));
    expect(panel.useAiPanelStore.getState().tabsByWorkspace["ws-1"]).toHaveLength(1);
  });

  it("is restored with the strip, unless nobody wrote in it", async () => {
    const { panel } = await boot();
    const open = panel.useAiPanelStore.getState().open;
    const blank = open({ kind: "wsChat", workspaceId: "ws-1" });
    const used = open({ kind: "wsChat", workspaceId: "ws-1", conversationId: "c-9" });
    await vi.advanceTimersByTimeAsync(1000);
    const saved = JSON.parse(written["ai_panel_ws-1"]) as { tabs: { key: string }[] };
    expect(saved.tabs.map((t) => t.key)).toEqual([used]);
    expect(saved.tabs.map((t) => t.key)).not.toContain(blank);
  });
});

describe("the tab cap", () => {
  it("never closes a tab that is running or holds queued messages", async () => {
    const { panel } = await boot();
    const busy = new Set<string>();
    panel.registerTabBusyProbe((tab) => busy.has(tab.key));
    const store = panel.useAiPanelStore;
    const keys: string[] = [];
    for (let i = 1; i <= panel.MAX_TABS; i++) {
      keys.push(store.getState().open({ kind: "pr", projectId: "p-1", pr: pr(i) }, { focus: false }));
    }
    busy.add(keys[0]);
    // The oldest tab is busy, so the cap takes the next-oldest idle one instead.
    store.getState().open({ kind: "pr", projectId: "p-1", pr: pr(100) });
    const open = store.getState().tabsByWorkspace["ws-1"].map((tab) => tab.key);
    expect(open).toContain(keys[0]);
    expect(open).not.toContain(keys[1]);
    expect(open).toHaveLength(panel.MAX_TABS);
  });

  it("leaves a pinned chat's tab out of the count and never closes it", async () => {
    const { panel } = await boot();
    const pinned = new Set<string>();
    panel.registerTabPinnedProbe((tab) => pinned.has(tab.key));
    const store = panel.useAiPanelStore;
    const keys: string[] = [];
    for (let i = 1; i <= panel.MAX_TABS; i++) {
      vi.advanceTimersByTime(10);
      keys.push(store.getState().open({ kind: "pr", projectId: "p-1", pr: pr(i) }, { focus: false }));
    }
    pinned.add(keys[0]);
    // Eight tabs that count and one that does not: nothing closes.
    vi.advanceTimersByTime(10);
    store.getState().open({ kind: "pr", projectId: "p-1", pr: pr(100) });
    expect(store.getState().tabsByWorkspace["ws-1"]).toHaveLength(panel.MAX_TABS + 1);
    // One more is over the limit: the oldest that is not pinned goes.
    vi.advanceTimersByTime(10);
    store.getState().open({ kind: "pr", projectId: "p-1", pr: pr(101) });
    const open = store.getState().tabsByWorkspace["ws-1"].map((tab) => tab.key);
    expect(open).toHaveLength(panel.MAX_TABS + 1);
    expect(open).toContain(keys[0]);
    expect(open).not.toContain(keys[1]);
  });

  it("keeps the newest tabs and every pinned one when restoring", async () => {
    const { panel } = await boot();
    panel.registerTabPinnedProbe((tab) => tab.key === "pr:p-1:1");
    const tabs = Array.from({ length: panel.MAX_TABS + 3 }, (_, i) => ({ kind: "pr" as const, key: `pr:p-1:${i + 1}`, projectId: "p-1", prId: i + 1, pr: pr(i + 1) }));
    const kept = panel.capTabs(tabs).map((tab) => tab.key);
    expect(kept).toHaveLength(panel.MAX_TABS + 1);
    expect(kept[0]).toBe("pr:p-1:1");
    expect(kept).not.toContain("pr:p-1:2");
    expect(kept).not.toContain("pr:p-1:3");
  });
});
