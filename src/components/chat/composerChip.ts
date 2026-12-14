import { AlignLeft, Brain } from "lucide-react";

export const ReasoningIcon = Brain;
export const AnswerLengthIcon = AlignLeft;
export const COMPOSER_ICON = { size: 14, strokeWidth: 1.8, "aria-hidden": true } as const;
const TRIGGER = "flex shrink-0 items-center gap-1 rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const COMPACT = "h-6 px-1.5 text-[11px]";
const REGULAR = "h-[26px] px-2 text-[12px]";
const MUTED = "text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]";
const ACTIVE = "bg-[var(--cf-accent-soft)] text-[var(--cf-accent)]";
const WARNING = "bg-[color-mix(in_oklab,var(--cf-warning)_14%,transparent)] text-[var(--cf-warning)]";

export function composerTrigger(active: boolean, compact = true, warning = false) {
  const size = compact ? COMPACT : REGULAR;
  const tone = warning ? WARNING : active ? ACTIVE : MUTED;
  return `${TRIGGER} ${size} ${tone}`;
}

/**
 * A composer chip's word, beside its icon: shown only where the row has room for every chip's word
 * at once. Each chip used to drop its word at its own width, so a row that was a little narrow
 * wrapped onto two lines with some chips worded and some not. Needs an `@container` row.
 */
export const COMPOSER_CHIP_LABEL = "hidden @[46rem]:inline";
