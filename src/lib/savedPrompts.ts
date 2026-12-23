/**
 * Saved prompts: text the user asks often, kept per workspace and offered in the chats' `/` menu.
 *
 * A prompt is not a skill and not a command. Picking one puts its text in the composer, where it
 * is read, changed and sent like anything typed — nothing is told to the engine behind the user's
 * back, and nothing is sent until they press Enter. They live in one settings row per workspace
 * (`chat_prompts:<workspace>`): they describe how a person uses the chat, like the console's
 * snippets, and a settings row reaches every window and every backup without a table of its own.
 */
export interface SavedPrompt {
  /** One token, lowercase — what is typed after the `/`. */
  name: string;
  text: string;
  savedAt: number;
}

/** A workspace keeps a list short enough to scan in the menu. */
export const MAX_SAVED_PROMPTS = 60;
const MAX_NAME = 40;

/** The slash names the app answers itself: a prompt with one of these could never be picked by
 *  typing it, since Enter runs the command. */
const RESERVED = new Set(["new", "export", "branch", "continue", "compact", "caveman", "clear", "move", "alternatives"]);

export const savedPromptsKey = (workspaceId: string) => `chat_prompts:${workspaceId}`;

/**
 * The name a prompt is saved under, from what the user typed: lowercase, accents folded, spaces
 * and punctuation as single dashes. `null` when nothing usable is left or the name is a command's.
 */
export function promptName(raw: string): string | null {
  const name = raw
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME)
    .replace(/-+$/, "");
  return name && !RESERVED.has(name) ? name : null;
}

/** A name suggested for `text`: its first few words. */
export function suggestPromptName(text: string): string {
  return promptName(text.trim().split(/\s+/).slice(0, 4).join(" ")) ?? "";
}

/** The stored row read back. Anything malformed is dropped rather than shown broken. */
export function parseSavedPrompts(json: string | null | undefined): SavedPrompt[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    if (!Array.isArray(value)) return [];
    const out: SavedPrompt[] = [];
    for (const entry of value as { name?: unknown; text?: unknown; savedAt?: unknown }[]) {
      const name = typeof entry?.name === "string" ? promptName(entry.name) : null;
      if (!name || typeof entry.text !== "string" || !entry.text.trim() || out.some((p) => p.name === name)) continue;
      out.push({ name, text: entry.text, savedAt: typeof entry.savedAt === "number" ? entry.savedAt : 0 });
    }
    return out.slice(0, MAX_SAVED_PROMPTS);
  } catch {
    return [];
  }
}

/** `list` with `prompt` saved: a prompt of the same name is replaced, and the newest comes first. */
export function upsertPrompt(list: readonly SavedPrompt[], prompt: SavedPrompt): SavedPrompt[] {
  return [prompt, ...list.filter((p) => p.name !== prompt.name)].slice(0, MAX_SAVED_PROMPTS);
}

/** `name`, or its first variant (`name-2`, `name-3`…) no prompt of `list` has. */
export function freePromptName(list: readonly SavedPrompt[], name: string): string {
  const taken = new Set(list.map((p) => p.name));
  if (!taken.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const next = `${name.slice(0, MAX_NAME - 4).replace(/-+$/, "")}-${n}`;
    if (!taken.has(next)) return next;
  }
}

/** `list` with the prompt called `from` changed, in its place — put back first if it was deleted
 *  meanwhile. `null` when another prompt has the new name. */
export function editPrompt(list: readonly SavedPrompt[], from: string, prompt: SavedPrompt): SavedPrompt[] | null {
  if (prompt.name !== from && list.some((p) => p.name === prompt.name)) return null;
  return list.some((p) => p.name === from) ? list.map((p) => (p.name === from ? prompt : p)) : upsertPrompt(list, prompt);
}

/** The prompts whose name holds `query` (what was typed after the `/`), names that start with it first. */
export function matchPrompts(list: readonly SavedPrompt[], query: string): SavedPrompt[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...list];
  const hits = list.filter((p) => p.name.includes(needle));
  return [...hits.filter((p) => p.name.startsWith(needle)), ...hits.filter((p) => !p.name.startsWith(needle))];
}
