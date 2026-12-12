import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import type { EslintCounts } from "../lib/eslint";

const FIX_ON_SAVE_KEY = "editor_eslint_fix_on_save";

/**
 * The repository's ESLint as the editor sees it: whether a save applies its fixes, and what it last
 * said about each open file — for the chip in the Editor's status line (`EslintStatusItem`).
 *
 * **Fix on save is on unless turned off.** Unlike "format on save" it can only ever do something in
 * a repository that ships ESLint (`useEslint` asks nobody else), and there the project has already
 * decided its rules: applying the fixes it marks as safe is what its own `lint --fix` would do.
 *
 * Files are keyed by their model's URI (`uri.toString()`); the status line parses its model path into
 * the same spelling before it looks one up.
 */
export type EslintFileState =
  | ({ state: "linted" } & EslintCounts)
  | { state: "running" }
  | { state: "error"; message: string };

interface EslintState {
  fixOnSave: boolean;
  /** Repositories (by path) known to have no ESLint — the chip stays away for their files. */
  unavailable: Record<string, true>;
  files: Record<string, EslintFileState>;
  init: () => Promise<void>;
  setFixOnSave: (on: boolean) => Promise<void>;
  setFile: (fileKey: string, state: EslintFileState | null) => void;
  setUnavailable: (repoPath: string, unavailable: boolean) => void;
}

let loading: Promise<void> | null = null;

export const useEslintStore = create<EslintState>((set) => ({
  fixOnSave: true,
  unavailable: {},
  files: {},

  init: () =>
    (loading ??= getSettings([FIX_ON_SAVE_KEY])
      .then((stored) => set({ fixOnSave: stored[FIX_ON_SAVE_KEY] !== "false" }))
      .catch(() => undefined)),

  setFixOnSave: async (on) => {
    set({ fixOnSave: on });
    await setSetting(FIX_ON_SAVE_KEY, String(on));
  },

  setFile: (fileKey, state) =>
    set((current) => {
      if (state === null) {
        if (!(fileKey in current.files)) return current;
        const files = { ...current.files };
        delete files[fileKey];
        return { files };
      }
      return { files: { ...current.files, [fileKey]: state } };
    }),

  setUnavailable: (repoPath, unavailable) =>
    set((current) => {
      if (!!current.unavailable[repoPath] === unavailable) return current;
      const next = { ...current.unavailable };
      if (unavailable) next[repoPath] = true;
      else delete next[repoPath];
      return { unavailable: next };
    }),
}));

// Chosen in Settings, which only the main window has; a repository window's editor saves too.
watchSettings([FIX_ON_SAVE_KEY], () => {
  loading = null;
  return useEslintStore.getState().init();
});
