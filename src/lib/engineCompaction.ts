import { compactTokens } from "./usageFormat";

/**
 * The engine's own compaction in a turn — Claude summarising its session, by `/compact` or because
 * it filled (`compact_boundary` in its stream; `ai::EngineCompaction` on the Rust side). The context
 * after it is `postTokens`: the transcript above still shows every turn, but the session no longer
 * holds them, which is why the meter reads the engine's figure and not the transcript's.
 */
export interface EngineCompaction {
  /** `"manual"` (a `/compact`) or `"auto"` (the session filled). */
  trigger: string;
  preTokens?: number | null;
  postTokens?: number | null;
}

/** A stored compaction (the JSON the row holds) or one already parsed; `undefined` when absent or
 *  malformed. */
export function parseEngineCompaction(raw: string | EngineCompaction | null | undefined): EngineCompaction | undefined {
  if (!raw) return undefined;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.trigger !== "string") return undefined;
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
  return { trigger: v.trigger, preTokens: count(v.preTokens), postTokens: count(v.postTokens) };
}

/** `152k → 9.1k`, or `null` when the engine did not say both figures. */
export function compactionFigures(compaction: EngineCompaction): string | null {
  const { preTokens, postTokens } = compaction;
  if (preTokens == null || postTokens == null) return null;
  return `${compactTokens(preTokens)} → ${compactTokens(postTokens)}`;
}

/**
 * What an estimate of the session should count: the turns from the latest engine compaction on, and
 * the tokens the engine said it kept there (`base`). Without one, every turn given and `base` 0.
 *
 * The compacting turn's own answer is kept: after an automatic compaction the answer was written
 * *after* it, on top of what was kept. Only for a session that is still alive (`resumes`): a fresh
 * session is handed the transcript again, not the engine's summary.
 */
export function sinceEngineCompaction<T extends { engineCompaction?: EngineCompaction }>(
  messages: readonly T[],
  resumes: boolean,
): { messages: readonly T[]; base: number } {
  if (!resumes) return { messages, base: 0 };
  for (let i = messages.length - 1; i >= 0; i--) {
    const compaction = messages[i].engineCompaction;
    if (compaction) return { messages: messages.slice(i), base: compaction.postTokens ?? 0 };
  }
  return { messages, base: 0 };
}
