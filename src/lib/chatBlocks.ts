import { alternativesText, splitAlternatives } from "./chatAlternatives";
import { planText, splitPlan } from "./chatPlan";

/**
 * The structured blocks an answer may end with — the plan and the alternatives — turned into text
 * anybody can read. For what shows an answer without the cards: the exported file, the phone, the
 * voice, the clipboard. JSON never reaches a reader.
 */
export function readableBlocks(text: string): string {
  if (!text.includes("```")) return text;
  const { text: withoutPlan, plan } = splitPlan(text);
  const { text: rest, alternatives } = splitAlternatives(withoutPlan);
  if (!plan && !alternatives) return text;
  return [rest, alternatives ? alternativesText(alternatives) : "", plan ? planText(plan) : ""].filter((part) => part.trim()).join("\n\n");
}

/** An answer still being written, without the block it has begun: half a JSON is noise on screen,
 *  and the card takes its place when the answer lands. */
export function hideOpenBlock(text: string): string {
  const at = text.search(/```(?:plan|alternativas|alternatives)[^\S\n]*(?:\n|$)/i);
  return at < 0 ? text : text.slice(0, at).trimEnd();
}
