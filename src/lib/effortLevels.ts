import type { TranslationKey } from "./i18n/translations";

/**
 * The reasoning levels by the names the CLIs use, weakest first — the same scale as `EFFORT_SCALE`
 * in `ai.rs`, which is what decides the order a level is fitted down along.
 */
export const EFFORT_SCALE = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;

/** The four offered where a model's own steps are not known yet (`effort::NEUTRAL`). */
export const NEUTRAL_EFFORTS = ["low", "medium", "high", "max"];

const rank = (level: string) => (EFFORT_SCALE as readonly string[]).indexOf(level);

/**
 * The step a model runs `wanted` at: itself if it has it, else its strongest one below, else its
 * weakest — `fit_effort` in `ai.rs`, so the dial shows the level the turn will actually run at.
 * `""` stays `""` (the CLI's own setting); `null` when the model has no steps.
 */
export function fitEffort(wanted: string, levels: readonly string[]): string | null {
  if (!wanted) return "";
  if (levels.length === 0) return null;
  if (levels.includes(wanted)) return wanted;
  const at = rank(wanted);
  if (at < 0) return null;
  const below = [...levels].filter((level) => rank(level) >= 0 && rank(level) <= at).sort((a, b) => rank(a) - rank(b));
  return below.length > 0 ? below[below.length - 1] : levels[0];
}

/** What a level is called on screen. */
export const EFFORT_LABEL: Record<string, TranslationKey> = {
  "": "chat.effortDefault",
  minimal: "chat.effortMinimal",
  low: "chat.effortLow",
  medium: "chat.effortMedium",
  high: "chat.effortHigh",
  xhigh: "chat.effortXhigh",
  max: "chat.effortMax",
  ultra: "chat.effortUltra",
};

/** The line under a level's name in the dial. */
export const EFFORT_HINT: Record<string, TranslationKey> = {
  "": "chat.effortHintDefault",
  minimal: "chat.effortHintMinimal",
  low: "chat.effortHintLow",
  medium: "chat.effortHintMedium",
  high: "chat.effortHintHigh",
  xhigh: "chat.effortHintXhigh",
  max: "chat.effortHintMax",
  ultra: "chat.effortHintUltra",
};
