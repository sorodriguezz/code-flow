import { describe, expect, it, vi } from "vitest";
import { knowledgeOverview, knowledgeReindex, type KnowledgeOverview } from "../lib/tauri/knowledgeCommands";
import { useKnowledgeStore } from "./knowledgeStore";
import { notify } from "./notificationStore";

vi.mock("../lib/tauri/knowledgeCommands", () => ({ knowledgeOverview: vi.fn(), knowledgeReindex: vi.fn() }));
vi.mock("../lib/tauri/events", () => ({ onLocalAiDownload: vi.fn() }));
vi.mock("./localExecStore", () => ({ localExecErrorText: String }));
vi.mock("./toastStore", () => ({ pushErrorToast: vi.fn() }));
vi.mock("./notificationStore", () => ({ notify: vi.fn() }));
vi.mock("../lib/notifyGaps", () => ({ settingsOnScreen: () => false, settingsButton: (section: string, tab?: string) => ({ id: "settings.open", labelKey: "notifications.gaps.openSettingsPane", data: { section, tab } }) }));

const overview = (pendingVectors: number): KnowledgeOverview => ({
  cloudAllowed: true,
  embedModels: [],
  embedSetting: null,
  space: null,
  embeddingModel: null,
  codeVectors: true,
  referenceVectors: true,
  uncheckedVectors: 0,
  compacting: false,
  pendingVectors,
  repos: [],
  folders: [],
  sources: [],
});

describe("workspace knowledge loading", () => {
  it("shares pending reads and shows the cached workspace on return", async () => {
    const read = vi.mocked(knowledgeOverview);
    read.mockReset();
    read.mockResolvedValueOnce(overview(1)).mockResolvedValueOnce(overview(2)).mockResolvedValueOnce(overview(3));
    const { load } = useKnowledgeStore.getState();

    await Promise.all([load("first"), load("first")]);
    expect(read).toHaveBeenCalledTimes(1);
    await load("second");
    expect(useKnowledgeStore.getState().overview?.pendingVectors).toBe(2);

    const returning = load("first");
    expect(useKnowledgeStore.getState().overview?.pendingVectors).toBe(1);
    await returning;
    expect(useKnowledgeStore.getState().overview?.pendingVectors).toBe(3);
  });

  it("ignores a superseded response and recovers after a failed load", async () => {
    const read = vi.mocked(knowledgeOverview);
    read.mockReset();
    let finishFirst!: (result: KnowledgeOverview) => void;
    read.mockReturnValueOnce(new Promise((resolve) => { finishFirst = resolve; }));
    read.mockRejectedValueOnce(new Error("Index temporarily unavailable"));
    read.mockResolvedValueOnce(overview(4));
    const { load } = useKnowledgeStore.getState();

    const original = load("retry");
    await load("retry", true);
    expect(useKnowledgeStore.getState().loadFailed).toBe(true);
    await load("retry");
    expect(useKnowledgeStore.getState().loadFailed).toBe(false);
    finishFirst(overview(9));
    await original;
    expect(useKnowledgeStore.getState().overview?.pendingVectors).toBe(4);
  });
});

describe("an index update", () => {
  it("is filed with its counts even when the pane moved to another workspace meanwhile", async () => {
    vi.mocked(knowledgeOverview).mockReset().mockResolvedValue(overview(0));
    let finish!: (value: Awaited<ReturnType<typeof knowledgeReindex>>) => void;
    vi.mocked(knowledgeReindex).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const store = useKnowledgeStore.getState();
    await store.load("ws-a");
    const running = useKnowledgeStore.getState().reindex();
    await useKnowledgeStore.getState().load("ws-b");
    finish([["repo", { added: 2, updated: 1, removed: 0, unchanged: 5 } as never]]);
    await running;

    expect(useKnowledgeStore.getState().lastReindex).toBeNull();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ source: "models", workspaceId: "ws-a", status: "success", key: "reindex:ws-a", params: { added: 2, updated: 1, removed: 0 } }),
    );
  });
});
