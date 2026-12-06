import { flattenSteers } from "./chatSteer";

/**
 * ↑/↓ in an empty composer: the questions already asked in this chat, walked like a shell's
 * history. Pure, so both panel chats (and their tests) read the same rules.
 *
 * A walk is only a walk while the box still shows what the walk put there: the moment the text is
 * edited, the arrows are the caret's again — a recalled question being rewritten must not be
 * replaced by the one before it on the next ↑.
 */

/** The questions of a transcript, oldest first: no slash commands (they are actions, not prompts),
 *  no blanks, and a question asked twice in a row only once. */
export function askedQuestions(messages: readonly { role: string; content: string }[]): string[] {
  const out: string[] = [];
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = flattenSteers(message.content).trim();
    if (!text || text.startsWith("/")) continue;
    if (out[out.length - 1] !== text) out.push(text);
  }
  return out;
}

export interface HistoryWalk {
  /** Index into the history of the question in the box, `null` when the box is the user's own. */
  at: number | null;
  /** What the box should hold. */
  text: string;
}

/**
 * One arrow press. `null` when the key is not history's to take: the box holds text the walk did
 * not put there, or there is nowhere further to go that way.
 *
 * `up` from an empty box starts at the newest question; `down` past the newest empties the box.
 */
export function stepHistory(history: readonly string[], at: number | null, draft: string, direction: "up" | "down"): HistoryWalk | null {
  const walking = at !== null && at >= 0 && at < history.length && history[at] === draft;
  if (!walking) {
    if (draft !== "" || direction === "down" || history.length === 0) return null;
    return { at: history.length - 1, text: history[history.length - 1] };
  }
  if (direction === "up") {
    if (at === 0) return null;
    return { at: at - 1, text: history[at - 1] };
  }
  if (at === history.length - 1) return { at: null, text: "" };
  return { at: at + 1, text: history[at + 1] };
}
