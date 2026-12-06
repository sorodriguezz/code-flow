import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import type { QualityFinding, QualityOverview, QualityRun, QualitySource } from "../types/quality";
import { qualityFindings, qualityHistory, qualityLatest } from "../lib/tauri/qualityCommands";

/**
 * «Estado del commit»: what was verified on each repository in view. A view asks for its repository;
 * `quality:changed` — a check finished here, in a chat or in another window — reloads the ones
 * being shown.
 */

/** A repository's overview is kept per branch asked for: the view's (the one checked out) under
 *  `""`, the pull request form's under the branch it is about to open. */
const keyOf = (projectId: string, branch: string | null) => `${projectId}\u0000${branch ?? ""}`;

interface QualityState {
  overviews: Record<string, QualityOverview>;
  loading: Record<string, boolean>;
  /** What each run found, by run id — loaded when a run is opened. */
  findings: Record<string, QualityFinding[]>;
  /** A source's kept runs, by `project\0source`. */
  histories: Record<string, QualityRun[]>;
  load: (projectId: string, branch?: string | null) => Promise<void>;
  loadFindings: (runId: string, projectId: string) => Promise<void>;
  loadHistory: (projectId: string, source: QualitySource) => Promise<void>;
  /** A check finished for `projectId`: what is on screen about it is read again. */
  refresh: (projectId: string, source: QualitySource | null) => void;
}

const asked = new Map<string, number>();
let serial = 0;

export const overviewOf = (state: QualityState, projectId: string, branch: string | null = null): QualityOverview | undefined => state.overviews[keyOf(projectId, branch)];
export const historyOf = (state: QualityState, projectId: string, source: QualitySource): QualityRun[] | undefined => state.histories[`${projectId}\u0000${source}`];

export const useQualityStore = create<QualityState>((set, get) => ({
  overviews: {},
  loading: {},
  findings: {},
  histories: {},

  load: async (projectId, branch = null) => {
    const key = keyOf(projectId, branch);
    const turn = ++serial;
    asked.set(key, turn);
    set((s) => ({ loading: { ...s.loading, [key]: true } }));
    try {
      const overview = await qualityLatest(projectId, branch);
      if (asked.get(key) !== turn) return;
      set((s) => ({ overviews: { ...s.overviews, [key]: overview }, loading: { ...s.loading, [key]: false } }));
    } catch {
      // A repository that is gone, or whose folder is not one: nothing verified, not an error.
      if (asked.get(key) !== turn) return;
      set((s) => ({ overviews: { ...s.overviews, [key]: { branch: branch ?? "", sha: "", runs: [] } }, loading: { ...s.loading, [key]: false } }));
    }
  },

  loadFindings: async (runId, projectId) => {
    if (get().findings[runId]) return;
    try {
      const found = await qualityFindings(runId, projectId);
      set((s) => ({ findings: { ...s.findings, [runId]: found } }));
    } catch {
      // The run was let go while it was on screen (only so many are kept): nothing to list.
      set((s) => ({ findings: { ...s.findings, [runId]: [] } }));
    }
  },

  loadHistory: async (projectId, source) => {
    try {
      const runs = await qualityHistory(projectId, source);
      set((s) => ({ histories: { ...s.histories, [`${projectId}\u0000${source}`]: runs } }));
    } catch {
      set((s) => ({ histories: { ...s.histories, [`${projectId}\u0000${source}`]: [] } }));
    }
  },

  refresh: (projectId, source) => {
    const state = get();
    for (const key of Object.keys(state.overviews)) {
      const [project, branch] = key.split("\u0000");
      if (project === projectId) void state.load(project, branch || null);
    }
    for (const key of Object.keys(state.histories)) {
      const [project, kept] = key.split("\u0000");
      if (project === projectId && (!source || kept === source)) void state.loadHistory(project, kept as QualitySource);
    }
  },
}));

let watching: Promise<() => void> | null = null;

/** Follows `quality:changed` for as long as the app runs. Safe to call from several places. */
export function watchQuality(): void {
  watching ??= listen<{ projectId?: string; source?: QualitySource }>("quality:changed", (event) => {
    const projectId = event.payload?.projectId;
    if (projectId) useQualityStore.getState().refresh(projectId, event.payload?.source ?? null);
  });
}
