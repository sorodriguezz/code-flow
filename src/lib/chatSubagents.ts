/**
 * The chat composers' «Subagentes» selector: the model Claude's sub-agents get when nothing names
 * one, and how many may run at once, for one conversation. What it leaves unchosen is Settings'
 * (`claude_subagent_model`, `claude_subagent_max`); the backend applies it (`subagent_gate.rs`).
 *
 * - `model`: `inherit` is the main agent's model whatever Settings say; an alias is the default for
 *   sub-agents whose call or definition names none.
 * - `max`: `0` is no limit whatever Settings say; a number is the limit.
 */
export type SubagentModelChoice = "inherit" | "haiku" | "sonnet" | "opus";

export const SUBAGENT_MODEL_CHOICES: SubagentModelChoice[] = ["inherit", "haiku", "sonnet", "opus"];

export const SUBAGENT_MAX_CHOICES = [0, 1, 2, 3, 4, 6, 8] as const;

export interface ChatSubagents {
  model?: SubagentModelChoice;
  max?: number;
}

/** Only Claude runs its sub-agents through CodeFlow's gate. */
export const SUBAGENTS_PROVIDER = "claude";

export function isSubagentModelChoice(value: unknown): value is SubagentModelChoice {
  return typeof value === "string" && (SUBAGENT_MODEL_CHOICES as string[]).includes(value);
}

export function isSubagentMaxChoice(value: unknown): value is number {
  return typeof value === "number" && (SUBAGENT_MAX_CHOICES as readonly number[]).includes(value);
}

/** A stored choice, kept only in what it says that is still valid; `null` when nothing is left. */
export function parseChatSubagents(value: unknown): ChatSubagents | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const choice: ChatSubagents = {};
  if (isSubagentModelChoice(raw.model)) choice.model = raw.model;
  if (isSubagentMaxChoice(raw.max)) choice.max = raw.max;
  return hasChoice(choice) ? choice : null;
}

export function hasChoice(choice: ChatSubagents | undefined): choice is ChatSubagents {
  return choice?.model !== undefined || choice?.max !== undefined;
}

/** What a turn sends as `subagents`: nothing when the conversation chose nothing. */
export function subagentsArg(choice: ChatSubagents | undefined): ChatSubagents | null {
  return hasChoice(choice) ? { model: choice.model, max: choice.max } : null;
}
