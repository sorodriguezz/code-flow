import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
import { SHORTCUT_BY_ID, SHORTCUT_COMMANDS, type ShortcutCommand, type ShortcutId } from "../lib/shortcuts";
import type { Binding, DefaultBinding } from "../lib/shortcutTypes";
import { isMac } from "../lib/platform";

const KEY = "keybindings";

const VALID_IDS = new Set<string>(SHORTCUT_COMMANDS.map((c) => c.id));

/**
 * Ids that were renamed, old → new, so a binding the user set under the old name keeps working.
 * Empty today: 3.0.13 changed *defaults*, which need no migration (only deltas are stored), and kept
 * every id. The map is here so the next rename is one line rather than a lost setting.
 */
const RENAMED_IDS: Record<string, ShortcutId> = {};

/**
 * What the user changed, per command. Absent → the shipped default. An array → exactly these keys
 * (one or more; a key may be a sequence). `null` → the user cleared it, which is different from never
 * having touched it.
 */
export type BindingOverrides = Partial<Record<ShortcutId, Binding[] | null>>;

interface ShortcutsState {
  /** Only the deltas from the defaults are persisted, so improved defaults in a later release
   * reach users who never customized that particular action. */
  overrides: BindingOverrides;
  /** The command whose row is currently capturing keystrokes, if any. While this is set the
   * global handler stands down so the recorder can see chords that are already bound. */
  recordingId: ShortcutId | null;
  init: () => Promise<void>;
  /** Sets a command's keys. A single binding is accepted for the callers that only ever set one. */
  setBinding: (id: ShortcutId, bindings: Binding | readonly Binding[] | null) => Promise<void>;
  /** Several commands at once, in one write — what "take this key from the other command" needs. */
  setBindings: (changes: Partial<Record<ShortcutId, readonly Binding[] | null>>) => Promise<void>;
  resetBinding: (id: ShortcutId) => Promise<void>;
  /** Puts every command of one group back on its defaults. */
  resetGroup: (group: string) => Promise<void>;
  resetAll: () => Promise<void>;
  setRecording: (id: ShortcutId | null) => void;
}

/**
 * Reads the stored overrides, whatever release wrote them.
 *
 * Before 3.0.13 a value was one chord string; now it is an array. Both are read. Ids from a newer or
 * older build are dropped one by one rather than letting a stale entry throw away the whole file,
 * and a renamed id is carried to its new name.
 */
export function parseOverrides(raw: string | null): BindingOverrides {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: BindingOverrides = {};
    for (const [stored, value] of Object.entries(parsed as Record<string, unknown>)) {
      const id = (RENAMED_IDS[stored] ?? stored) as ShortcutId;
      if (!VALID_IDS.has(id)) continue;
      if (value === null) out[id] = null;
      else if (typeof value === "string" && value.length > 0) out[id] = [value];
      else if (Array.isArray(value)) {
        const list = value.filter((v): v is string => typeof v === "string" && v.length > 0);
        out[id] = list.length > 0 ? list : null;
      }
    }
    return out;
  } catch {
    return {};
  }
}

async function persist(overrides: BindingOverrides): Promise<void> {
  await setSetting(KEY, JSON.stringify(overrides));
}

function normalise(bindings: Binding | readonly Binding[] | null): Binding[] | null {
  if (bindings === null) return null;
  const list = (typeof bindings === "string" ? [bindings] : [...bindings]).filter((b) => b.length > 0);
  return list.length > 0 ? Array.from(new Set(list)) : null;
}

export const useShortcutsStore = create<ShortcutsState>((set, get) => ({
  overrides: {},
  recordingId: null,

  init: async () => {
    const raw = await getSetting(KEY).catch(() => null);
    set({ overrides: parseOverrides(raw) });
  },

  setBinding: async (id, bindings) => {
    await get().setBindings({ [id]: normalise(bindings) } as Partial<Record<ShortcutId, Binding[] | null>>);
  },

  setBindings: async (changes) => {
    const overrides: BindingOverrides = { ...get().overrides };
    for (const [id, bindings] of Object.entries(changes) as [ShortcutId, readonly Binding[] | null][]) {
      const next = normalise(bindings ?? null);
      // Setting a command back to exactly its defaults is the same as never having changed it —
      // stored as "absent", so a better default in a later release still reaches it.
      const command = SHORTCUT_BY_ID.get(id);
      const defaults = command ? defaultBindings(command) : [];
      if (next && next.length === defaults.length && next.every((b, i) => b === defaults[i])) delete overrides[id];
      else overrides[id] = next;
    }
    set({ overrides });
    await persist(overrides);
  },

  resetBinding: async (id) => {
    const { [id]: _removed, ...rest } = get().overrides;
    set({ overrides: rest });
    await persist(rest);
  },

  resetGroup: async (group) => {
    const rest: BindingOverrides = { ...get().overrides };
    for (const command of SHORTCUT_COMMANDS) if (command.group === group) delete rest[command.id];
    set({ overrides: rest });
    await persist(rest);
  },

  resetAll: async () => {
    set({ overrides: {} });
    await persist({});
  },

  setRecording: (id) => set({ recordingId: id }),
}));

/** A shipped default, resolved for one platform. */
export function resolveDefault(value: DefaultBinding, mac: boolean = isMac()): Binding[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") return value ? [value] : [];
  if (Array.isArray(value)) return (value as readonly Binding[]).filter(Boolean);
  const platform = mac ? (value as { mac?: unknown }).mac : (value as { win?: unknown }).win;
  return resolveDefault((platform ?? null) as DefaultBinding, mac);
}

/** A command's shipped keys on this platform. */
export function defaultBindings(command: Pick<ShortcutCommand, "defaultChord">, mac: boolean = isMac()): Binding[] {
  return resolveDefault(command.defaultChord, mac);
}

/** Every key a command has: the user's when they changed it, the shipped ones otherwise. */
export function bindingsFor(id: ShortcutId, overrides: BindingOverrides): Binding[] {
  if (id in overrides) return overrides[id] ?? [];
  const command = SHORTCUT_BY_ID.get(id);
  return command ? defaultBindings(command) : [];
}

/** The *first* key a command has — what a tooltip or a menu shows — or `null` when it has none. */
export function bindingFor(id: ShortcutId, overrides: BindingOverrides): Binding | null {
  return bindingsFor(id, overrides)[0] ?? null;
}

/**
 * Every active binding, keyed by binding. Kept for the callers that only need "is this key taken,
 * and by whom" — the dispatcher itself works from scopes (`shortcutDispatcher`). A key used by two
 * commands lists the first.
 */
export function activeChords(overrides: BindingOverrides): Map<Binding, ShortcutId> {
  const map = new Map<Binding, ShortcutId>();
  for (const command of SHORTCUT_COMMANDS) {
    for (const binding of bindingsFor(command.id, overrides)) if (!map.has(binding)) map.set(binding, command.id);
  }
  return map;
}

// Rebound in Settings, and the chords a satellite binds (`useRemoteActionShortcuts`, the editor's own)
// read these overrides. See `lib/settingsSync`.
watchSettings([KEY], () => useShortcutsStore.getState().init());
