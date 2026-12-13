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
import { notify } from "./notificationStore";
import { settingsButton, settingsOnScreen } from "../lib/notifyGaps";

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
      // An update over every repository can run for minutes; its counts used to be dropped when the
      // pane had moved to another workspace meanwhile. Filed either way — quietly when the pane that
      // shows them is still on screen for this workspace.
      const here = () => get().workspaceId === ws && settingsOnScreen();
      const key = `reindex:${ws}`;
      try {
        const done = await knowledgeReindex(ws);
        const summary = sumRefreshed(done.map(([, r]) => r));
        if (get().workspaceId === ws) set({ lastReindex: { workspaceId: ws, ...summary } });
        notify({
          source: "models",
          workspaceId: ws,
          titleKey: "notifications.gaps.reindexDone",
          params: { added: summary.added, updated: summary.updated, removed: summary.removed },
          status: "success",
          key,
          actions: [settingsButton("claude", "knowledge")],
          seenHere: here(),
        });
      } catch (e) {
        notify({ source: "models", workspaceId: ws, titleKey: "notifications.gaps.reindexFailed", detail: localExecErrorText(e), status: "error", key, actions: [settingsButton("claude", "knowledge")], seenHere: here() });
        if (here()) pushErrorToast(localExecErrorText(e));
      }
      await again();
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
    download: async (id) => {
      const ws = get().workspaceId;
      const label = get().overview?.embedModels.find((m) => m.id === id)?.label ?? id;
      const base = { source: "models" as const, workspaceId: ws, detail: label, key: `modelDownload:${id}`, actions: [settingsButton("claude", "knowledge")] };
      // Filed rather than toasted: an embedding model is hundreds of megabytes, and the pane it
      // started in is usually closed by the time it ends.
      try {
        await knowledgeDownloadModel(id, ws);
        notify({ ...base, titleKey: "notifications.gaps.modelDownloaded", status: "success", seenHere: settingsOnScreen() });
      } catch (e) {
        if (!String(e).includes("cancelled")) notify({ ...base, titleKey: "notifications.gaps.modelDownloadFailed", detail: `${label} — ${localExecErrorText(e)}`, status: "error", seenHere: settingsOnScreen() });
      }
      await again();
    },
    cancelDownload: (id) => guard(() => knowledgeCancelDownload(id)),
    removeModel: (id) => guard(() => knowledgeDeleteModel(id)),
  };
});
