import { create } from "zustand";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { PROVIDER_MODELS } from "../lib/aiProviders";

/**
 * «Pausar antes de agotar la sesión» — the options behind `session_guard.rs`, Claude and Codex only
 * (user, 2026-12-11).
 *
 * The backend reads `enabled` and `threshold` itself, from the same setting, and pauses a heavy
 * model's chat turn when its account's five-hour session reaches the threshold. `target` is only the
 * frontend's: the lighter model the pause banner offers. Every field defaults, so no setting at all
 * reads as **off** (user, 2026-12-11), at 90 %, proposing the provider's own lighter model.
 */
export type GuardProvider = "claude" | "codex";

export const GUARD_PROVIDERS: readonly GuardProvider[] = ["claude", "codex"];

export interface GuardSettings {
  enabled: boolean;
  /** 1–100: the share of the five-hour session at which a heavy model's turn is paused. */
  threshold: number;
  /** The model the banner proposes instead (an id from `PROVIDER_MODELS`). */
  target: string;
}

export const GUARD_THRESHOLDS = [80, 85, 90, 95] as const;

/** The lighter models each provider can propose, the default first. Codex's is the mid one, Terra
 *  (user, 2026-12-11: «terra que es el mediano»). */
export const GUARD_TARGETS: Record<GuardProvider, readonly string[]> = {
  claude: ["claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-5.6-terra", "gpt-5.5"],
};

/** The heavy families, for the settings' chips — what `isHeavyModel` matches. */
export const GUARD_HEAVY_LABELS: Record<GuardProvider, readonly string[]> = {
  claude: ["Opus", "Fable"],
  codex: ["GPT-5.6 Sol"],
};

const DEFAULTS: Record<GuardProvider, GuardSettings> = {
  claude: { enabled: false, threshold: 90, target: GUARD_TARGETS.claude[0] },
  codex: { enabled: false, threshold: 90, target: GUARD_TARGETS.codex[0] },
};

const key = (provider: GuardProvider) => `session_guard.${provider}`;
/** Conversations carried on with the lighter model after such a pause: conversation key → the heavy
 *  model it was on, so the composer can say why and offer it back. */
const SWITCHED_KEY = "session_guard.switched";

export function isGuardProvider(provider: string): provider is GuardProvider {
  return provider === "claude" || provider === "codex";
}

/** Mirrors `session_guard::is_heavy`: matched on the family, so the next Opus is covered too. */
export function isHeavyModel(provider: string, model: string | null | undefined): boolean {
  const id = (model ?? "").toLowerCase();
  if (provider === "claude") return id.includes("opus") || id.includes("fable");
  if (provider === "codex") return id.includes("-sol");
  return false;
}

/** A model's name as the pickers show it, or the id itself for one the catalogue does not list. */
export function guardModelLabel(provider: string, model: string): string {
  const base = model.split("[")[0];
  return (PROVIDER_MODELS[provider] ?? []).find((m) => m.id === base || base.startsWith(`${m.id}-`))?.label ?? model;
}

function parse(provider: GuardProvider, raw: string | null): GuardSettings {
  const base = DEFAULTS[provider];
  if (!raw) return base;
  try {
    const value = JSON.parse(raw) as Partial<GuardSettings>;
    return {
      enabled: typeof value.enabled === "boolean" ? value.enabled : base.enabled,
      threshold: typeof value.threshold === "number" && value.threshold > 0 && value.threshold <= 100 ? value.threshold : base.threshold,
      target: typeof value.target === "string" && value.target ? value.target : base.target,
    };
  } catch {
    return base;
  }
}

interface SessionGuardState {
  settings: Record<GuardProvider, GuardSettings>;
  /** Conversation key → the heavy model it was switched away from. */
  switched: Record<string, string>;
  loaded: boolean;
  load: () => Promise<void>;
  update: (provider: GuardProvider, patch: Partial<GuardSettings>) => Promise<void>;
  /** Records (or, with `null`, forgets) that a conversation went on with the lighter model. */
  setSwitched: (conversationKey: string, heavyModel: string | null) => Promise<void>;
  /** Which provider's card Settings › Límites del plan opens expanded (from «Opciones…»). */
  expand: GuardProvider | null;
  setExpand: (provider: GuardProvider | null) => void;
}

export const useSessionGuardStore = create<SessionGuardState>((set, get) => ({
  settings: { ...DEFAULTS },
  switched: {},
  loaded: false,
  expand: null,

  load: async () => {
    const [claude, codex, switched] = await Promise.all([
      getSetting(key("claude")).catch(() => null),
      getSetting(key("codex")).catch(() => null),
      getSetting(SWITCHED_KEY).catch(() => null),
    ]);
    let map: Record<string, string> = {};
    try {
      map = switched ? (JSON.parse(switched) as Record<string, string>) : {};
    } catch {
      map = {};
    }
    set({ settings: { claude: parse("claude", claude), codex: parse("codex", codex) }, switched: map, loaded: true });
  },

  update: async (provider, patch) => {
    const next = { ...get().settings[provider], ...patch };
    set((s) => ({ settings: { ...s.settings, [provider]: next } }));
    await setSetting(key(provider), JSON.stringify(next));
  },

  setSwitched: async (conversationKey, heavyModel) => {
    const next = { ...get().switched };
    if (heavyModel) next[conversationKey] = heavyModel;
    else delete next[conversationKey];
    set({ switched: next });
    await setSetting(SWITCHED_KEY, JSON.stringify(next));
  },

  setExpand: (provider) => set({ expand: provider }),
}));
