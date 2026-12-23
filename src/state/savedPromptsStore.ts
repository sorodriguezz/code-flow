import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { MAX_SAVED_PROMPTS, editPrompt, freePromptName, parseSavedPrompts, promptName, savedPromptsKey, upsertPrompt, type SavedPrompt } from "../lib/savedPrompts";

/** How a change ended: `badName` (empty, or an app command's), `taken` (another prompt has that
 *  name), `full` (no room for one more) and `failed` (the row could not be read or written). */
export type PromptOutcome = "ok" | "badName" | "taken" | "full" | "failed";

/**
 * The saved prompts of each workspace (`lib/savedPrompts`), read when a chat first needs them and
 * re-read when another window changes them.
 *
 * Every change starts from the row as it is stored, never from what this window holds: a window that
 * had not read the list yet used to write its one new prompt over all the others.
 */
interface SavedPromptsState {
  byWorkspace: Record<string, SavedPrompt[]>;
  ensureLoaded: (workspaceId: string) => void;
  /** Saves `text` under `name`. A name in use is `taken` unless `replace` says to write over it. */
  save: (workspaceId: string, name: string, text: string, replace?: boolean) => Promise<PromptOutcome>;
  /** Saves `text` under `name`, or under the first free variant of it. The name used, or how it failed. */
  saveNew: (workspaceId: string, name: string, text: string) => Promise<{ outcome: PromptOutcome; name: string }>;
  /** Changes a prompt's name, text or both, in its place in the list. */
  edit: (workspaceId: string, from: string, name: string, text: string) => Promise<PromptOutcome>;
  /** Deletes a prompt; what it answers is what `restore` needs to put it back. `null`: nothing deleted. */
  remove: (workspaceId: string, name: string) => Promise<{ prompt: SavedPrompt; index: number } | null>;
  restore: (workspaceId: string, removed: { prompt: SavedPrompt; index: number }) => Promise<PromptOutcome>;
}

const wanted = new Set<string>();
/** Reads and changes of one window, one after the other, so no read lands on top of a newer write. */
let line: Promise<unknown> = Promise.resolve();
function inLine<T>(job: () => Promise<T>): Promise<T> {
  const next = line.then(job);
  line = next.catch(() => {});
  return next;
}

const show = (workspaceId: string, list: SavedPrompt[]) =>
  useSavedPromptsStore.setState((s) => ({ byWorkspace: { ...s.byWorkspace, [workspaceId]: list } }));

const stored = async (workspaceId: string) => parseSavedPrompts(await getSetting(savedPromptsKey(workspaceId)));

function read(workspaceId: string): void {
  void inLine(async () => show(workspaceId, await stored(workspaceId))).catch(() => wanted.delete(workspaceId));
}

function change(workspaceId: string, next: (list: SavedPrompt[]) => SavedPrompt[] | PromptOutcome): Promise<PromptOutcome> {
  wanted.add(workspaceId);
  return inLine(async () => {
    const list = next(await stored(workspaceId));
    if (typeof list === "string") return list;
    await setSetting(savedPromptsKey(workspaceId), JSON.stringify(list));
    show(workspaceId, list);
    return "ok" as const;
  }).catch(() => "failed" as const);
}

export const EMPTY_PROMPTS: SavedPrompt[] = [];

export const useSavedPromptsStore = create<SavedPromptsState>(() => ({
  byWorkspace: {},

  ensureLoaded: (workspaceId) => {
    if (wanted.has(workspaceId)) return;
    wanted.add(workspaceId);
    read(workspaceId);
  },

  save: async (workspaceId, name, text, replace = false) => {
    const clean = promptName(name);
    if (!clean || !text.trim()) return "badName";
    return change(workspaceId, (list) => {
      const exists = list.some((p) => p.name === clean);
      if (exists && !replace) return "taken";
      if (!exists && list.length >= MAX_SAVED_PROMPTS) return "full";
      return upsertPrompt(list, { name: clean, text: text.trim(), savedAt: Date.now() });
    });
  },

  saveNew: async (workspaceId, name, text) => {
    let used = promptName(name) ?? "";
    if (!used || !text.trim()) return { outcome: "badName", name: used };
    const outcome = await change(workspaceId, (list) => {
      if (list.length >= MAX_SAVED_PROMPTS) return "full";
      used = freePromptName(list, used);
      return upsertPrompt(list, { name: used, text: text.trim(), savedAt: Date.now() });
    });
    return { outcome, name: used };
  },

  edit: async (workspaceId, from, name, text) => {
    const clean = promptName(name);
    if (!clean || !text.trim()) return "badName";
    return change(workspaceId, (list) => editPrompt(list, from, { name: clean, text: text.trim(), savedAt: Date.now() }) ?? "taken");
  },

  remove: async (workspaceId, name) => {
    let removed: { prompt: SavedPrompt; index: number } | null = null;
    const outcome = await change(workspaceId, (list) => {
      const index = list.findIndex((p) => p.name === name);
      if (index >= 0) removed = { prompt: list[index], index };
      return list.filter((p) => p.name !== name);
    });
    return outcome === "ok" ? removed : null;
  },

  restore: (workspaceId, { prompt, index }) =>
    change(workspaceId, (list) => {
      if (list.some((p) => p.name === prompt.name)) return "taken";
      if (list.length >= MAX_SAVED_PROMPTS) return "full";
      return [...list.slice(0, index), prompt, ...list.slice(index)];
    }),
}));

watchSettings(
  (key) => key.startsWith("chat_prompts:"),
  () => {
    for (const workspaceId of wanted) read(workspaceId);
  },
);
