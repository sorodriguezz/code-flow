import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { parseSavedPrompts, promptName, savedPromptsKey, upsertPrompt, type SavedPrompt } from "../lib/savedPrompts";

/**
 * The saved prompts of each workspace (`lib/savedPrompts`), read when a chat's `/` menu first needs
 * them and re-read when another window changes them.
 */
interface SavedPromptsState {
  byWorkspace: Record<string, SavedPrompt[]>;
  ensureLoaded: (workspaceId: string) => void;
  /** Saves `text` under `name`. `false` when the name is unusable (empty, or an app command's). */
  save: (workspaceId: string, name: string, text: string) => boolean;
  remove: (workspaceId: string, name: string) => void;
}

const loading = new Set<string>();

function read(workspaceId: string): void {
  void getSetting(savedPromptsKey(workspaceId))
    .then((json) => useSavedPromptsStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: parseSavedPrompts(json) } })))
    .catch(() => {});
}

function write(workspaceId: string, list: SavedPrompt[]): void {
  useSavedPromptsStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: list } }));
  void setSetting(savedPromptsKey(workspaceId), JSON.stringify(list)).catch(() => {});
}

export const EMPTY_PROMPTS: SavedPrompt[] = [];

export const useSavedPromptsStore = create<SavedPromptsState>((_set, get) => ({
  byWorkspace: {},

  ensureLoaded: (workspaceId) => {
    if (loading.has(workspaceId)) return;
    loading.add(workspaceId);
    read(workspaceId);
  },

  save: (workspaceId, name, text) => {
    const clean = promptName(name);
    if (!clean || !text.trim()) return false;
    write(workspaceId, upsertPrompt(get().byWorkspace[workspaceId] ?? [], { name: clean, text: text.trim(), savedAt: Date.now() }));
    return true;
  },

  remove: (workspaceId, name) => {
    write(workspaceId, (get().byWorkspace[workspaceId] ?? []).filter((prompt) => prompt.name !== name));
  },
}));

watchSettings(
  (key) => key.startsWith("chat_prompts:"),
  () => {
    for (const workspaceId of loading) read(workspaceId);
  },
);
