import { create } from "zustand";
import {
  knowledgeAddFolder,
  knowledgeCancelDownload,
  knowledgeDeleteModel,
  knowledgeDownloadModel,
  knowledgeOverview,
  knowledgeClear,
  knowledgeReindex,
  knowledgeRemoveFolder,
  knowledgeSetCloud,
  knowledgeSetCodeVectors,
  knowledgeSetReferenceVectors,
  knowledgeSetEmbedModel,
  knowledgeUpdateFolder,
  type KnowledgeOverview,
  type KnowledgeRefreshed,
} from "../lib/tauri/knowledgeCommands";
import { onLocalAiDownload, type LocalAiDownloadEvent } from "../lib/tauri/events";
import { localExecErrorText } from "./localExecStore";
import { pushErrorToast } from "./toastStore";

/**
 * Settings › Knowledge: one workspace's view of the knowledge index. Re-read after every action and
 * when the pane opens; downloads report on `localai:download` like every other model.
 *
 * The workspace a load was for is kept with its answer, so an answer for a workspace the user has
 * since left is dropped rather than drawn under the wrong one (the run-isolation rule).
 */
interface KnowledgeStore {
  workspaceId: string | null;
  overview: KnowledgeOverview | null;
  loadFailed: boolean;
  reindexing: boolean;
  /** What the last «Actualizar índice» did, summed over every repository and folder — the pane says
   *  it, so an update that changed three files does not read as "it did nothing" or "it started over". */
  lastReindex: (ReindexSummary & { workspaceId: string }) | null;
  progress: Record<string, LocalAiDownloadEvent>;
  load: (workspaceId: string, refresh?: boolean) => Promise<void>;
  reindex: () => Promise<void>;
  /** Empties the workspace's part of the index; the next search rebuilds it. */
  clear: () => Promise<void>;
  setCloud: (allowed: boolean) => Promise<void>;
  /** Code files get vectors too (on) or lose theirs (off). */
  setCodeVectors: (enabled: boolean) => Promise<void>;
  setReferenceVectors: (enabled: boolean) => Promise<void>;
  addFolder: (path: string, localOnly: boolean) => Promise<void>;
  updateFolder: (id: string, patch: { localOnly?: boolean; enabled?: boolean }) => Promise<void>;
  removeFolder: (id: string) => Promise<void>;
  useModel: (id: string | null) => Promise<void>;
  download: (id: string) => Promise<void>;
  cancelDownload: (id: string) => Promise<void>;
  removeModel: (id: string) => Promise<void>;
}

export interface ReindexSummary {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
}

/** One update's counts over all its collections. */
export function sumRefreshed(list: readonly KnowledgeRefreshed[]): ReindexSummary {
  return list.reduce<ReindexSummary>(
    (sum, r) => ({ added: sum.added + r.added, updated: sum.updated + r.updated, removed: sum.removed + r.removed, unchanged: sum.unchanged + r.unchanged }),
    { added: 0, updated: 0, removed: 0, unchanged: 0 },
  );
}

let subscribed = false;

export const useKnowledgeStore = create<KnowledgeStore>((set, get) => {
  const overviews = new Map<string, KnowledgeOverview>();
  const pending = new Map<string, Promise<KnowledgeOverview>>();
  const again = async () => {
    const ws = get().workspaceId;
    if (ws) await get().load(ws, true);
  };
  const guard = async (work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (e) {
      pushErrorToast(localExecErrorText(e));
    }
    await again();
  };
  return {
    workspaceId: null,
    overview: null,
    loadFailed: false,
    reindexing: false,
    lastReindex: null,
    progress: {},

    load: async (workspaceId, refresh = false) => {
      if (!subscribed) {
        subscribed = true;
        void onLocalAiDownload((event) => {
          set((s) => ({ progress: { ...s.progress, [event.model_id]: event } }));
          if (event.phase === "done" || event.phase === "failed") void again();
        });
      }
      set((s) => ({
        workspaceId,
        overview: s.workspaceId === workspaceId ? s.overview : (overviews.get(workspaceId) ?? null),
        loadFailed: false,
      }));
      const existing = pending.get(workspaceId);
      if (existing && !refresh) {
        await existing.catch(() => {});
        return;
      }
      const request = knowledgeOverview(workspaceId);
      pending.set(workspaceId, request);
      try {
        const overview = await request;
        if (pending.get(workspaceId) !== request) return;
        overviews.set(workspaceId, overview);
        if (get().workspaceId === workspaceId) set({ overview });
      } catch {
        if (pending.get(workspaceId) === request && get().workspaceId === workspaceId) set({ loadFailed: true });
      } finally {
        if (pending.get(workspaceId) === request) pending.delete(workspaceId);
      }
    },

    reindex: async () => {
      const ws = get().workspaceId;
      if (!ws) return;
      set({ reindexing: true, lastReindex: null });
      await guard(async () => {
        const done = await knowledgeReindex(ws);
        if (get().workspaceId === ws) set({ lastReindex: { workspaceId: ws, ...sumRefreshed(done.map(([, r]) => r)) } });
      });
      set({ reindexing: false });
    },

    clear: async () => {
      const ws = get().workspaceId;
      if (!ws) return;
      set({ reindexing: true });
      await guard(() => knowledgeClear(ws));
      set({ reindexing: false });
    },

    setCloud: async (allowed) => {
      const ws = get().workspaceId;
      if (!ws) return;
      set((s) => (s.overview ? { overview: { ...s.overview, cloudAllowed: allowed } } : {}));
      await guard(() => knowledgeSetCloud(ws, allowed));
    },

    setCodeVectors: async (enabled) => {
      const ws = get().workspaceId;
      if (!ws) return;
      set((s) => (s.overview ? { overview: { ...s.overview, codeVectors: enabled } } : {}));
      await guard(() => knowledgeSetCodeVectors(enabled, ws));
    },

    setReferenceVectors: async (enabled) => {
      const ws = get().workspaceId;
      if (!ws) return;
      set((s) => (s.overview ? { overview: { ...s.overview, referenceVectors: enabled } } : {}));
      await guard(() => knowledgeSetReferenceVectors(enabled, ws));
    },

    addFolder: async (path, localOnly) => {
      const ws = get().workspaceId;
      if (!ws) return;
      await guard(() => knowledgeAddFolder(ws, path, localOnly));
    },

    updateFolder: (id, patch) => guard(() => knowledgeUpdateFolder(id, patch)),
    removeFolder: (id) => guard(() => knowledgeRemoveFolder(id)),
    useModel: (id) => guard(() => knowledgeSetEmbedModel(id, get().workspaceId)),
    download: (id) => guard(() => knowledgeDownloadModel(id, get().workspaceId)),
    cancelDownload: (id) => guard(() => knowledgeCancelDownload(id)),
    removeModel: (id) => guard(() => knowledgeDeleteModel(id)),
  };
});
