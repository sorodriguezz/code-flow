/**
 * The chat composers' «Subagentes» selector: whether the engine may start sub-agents at all, the
 * model they get when nothing names one, and how many may run at once, for one conversation. The
 * backend applies it per engine (`subagent_gate.rs`): Claude through its hook, Codex with `-c`
 * overrides, OpenCode in its inline config and Grok through its variables. What Claude's leaves
 * unchosen is Settings' (`claude_subagent_model`, `claude_subagent_max`); the others have no setting.
 *
 * - `model`: `inherit` is the main agent's model; anything else is a model of `modelProvider`
 *   (none: Claude, what was saved before the others had a choice). A conversation that moves to
 *   another provider keeps the rest of its choice and leaves that model behind.
 * - `max`: `0` is no limit; a number is the limit.
 * - `off`: no sub-agents at all.
 */
export interface ChatSubagents {
  model?: string;
  modelProvider?: string;
  max?: number;
  off?: boolean;
}

/** Claude's aliases, the only models its sub-agents can be given by name. */
export const CLAUDE_SUBAGENT_MODELS = ["haiku", "sonnet", "opus"] as const;

export const SUBAGENT_MAX_CHOICES = [0, 1, 2, 3, 4, 6, 8] as const;

/** What each engine lets CodeFlow decide about its sub-agents — checked against each CLI on
 * 2026-12-10. An engine missing here (agy) has nothing to decide, and shows no selector.
 * - `model: "aliases"`: Claude's three; `"provider"`: the provider's own model list; `false`: none.
 * - `settings`: what it leaves unchosen comes from Settings (Claude's alone). */
export interface SubagentCaps {
  off: boolean;
  max: boolean;
  model: "aliases" | "provider" | false;
  settings: boolean;
}

const CAPS: Record<string, SubagentCaps> = {
  claude: { off: true, max: true, model: "aliases", settings: true },
  // `agents.enabled`, `agents.max_concurrent_threads_per_session`, `agents.default_subagent_model`.
  codex: { off: true, max: true, model: "provider", settings: false },
  // `permission.subagent: deny` and each shipped agent's `model`; opencode has no limit to set.
  opencode: { off: true, max: false, model: "provider", settings: false },
  // `GROK_SUBAGENTS=0` and `GROK_MAX_CONCURRENT_SUBAGENTS`; its model only in its own config.
  grok: { off: true, max: true, model: false, settings: false },
};

export function subagentCaps(provider: string): SubagentCaps | null {
  return CAPS[provider] ?? null;
}

const MODEL_ID = /^[A-Za-z0-9._:/@[\]-]{1,200}$/;

export function isSubagentMaxChoice(value: unknown): value is number {
  return typeof value === "number" && (SUBAGENT_MAX_CHOICES as readonly number[]).includes(value);
}

/** The provider a stored `model` belongs to. */
export function modelOwner(choice: ChatSubagents | undefined): string {
  return choice?.modelProvider || "claude";
}

/** A stored choice, kept only in what it says that is still valid; `null` when nothing is left. */
export function parseChatSubagents(value: unknown): ChatSubagents | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const choice: ChatSubagents = {};
  const provider = typeof raw.modelProvider === "string" && raw.modelProvider ? raw.modelProvider : undefined;
  if (typeof raw.model === "string" && MODEL_ID.test(raw.model)) {
    const claude = !provider || provider === "claude";
    if (raw.model === "inherit" || !claude || (CLAUDE_SUBAGENT_MODELS as readonly string[]).includes(raw.model)) {
      choice.model = raw.model;
      if (provider && provider !== "claude") choice.modelProvider = provider;
    }
  }
  if (isSubagentMaxChoice(raw.max)) choice.max = raw.max;
  if (raw.off === true) choice.off = true;
  return hasChoice(choice) ? choice : null;
}

export function hasChoice(choice: ChatSubagents | undefined): choice is ChatSubagents {
  return choice?.model !== undefined || choice?.max !== undefined || choice?.off === true;
}

/** What the selector shows of a choice on `provider`: its model only when it is one of that
 * provider's, its limit and «off» only where the engine has them. */
export function choiceOn(choice: ChatSubagents | undefined, provider: string): ChatSubagents {
  const caps = subagentCaps(provider);
  if (!choice || !caps) return {};
  return {
    model: caps.model && modelOwner(choice) === provider ? choice.model : undefined,
    modelProvider: caps.model && modelOwner(choice) === provider ? choice.modelProvider : undefined,
    max: caps.max ? choice.max : undefined,
    off: caps.off && choice.off ? true : undefined,
  };
}

/** What a turn sends as `subagents`: nothing when the conversation chose nothing. The backend
 * applies the model only to the provider it belongs to. */
export function subagentsArg(choice: ChatSubagents | undefined): ChatSubagents | null {
  if (!hasChoice(choice)) return null;
  return { model: choice.model, modelProvider: choice.modelProvider, max: choice.max, off: choice.off };
}
