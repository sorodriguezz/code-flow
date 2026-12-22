/**
 * What a chat turn said after its first answer, while the work it left in the background ran
 * (`src-tauri/src/follow_ups.rs`). It is all one stored reply; marks — HTML comments, as the ones of
 * `lib/chatSteer` — keep apart the pieces: a message of the user's, a process that ended, another
 * answer, and how the wait ended when it was cut short.
 */

export type TaskEnd = "ok" | "failed" | "stopped";

export type FollowUpPart =
  /** The next of the messages the question carries (`splitSteers`), read after the first answer. */
  | { kind: "user" }
  | { kind: "task"; status: TaskEnd; seconds: number; label: string }
  | { kind: "answer"; text: string }
  /** The limit on silence, a stop, or a later answer that failed — with what it says. */
  | { kind: "limit" | "stopped" | "failed"; text: string };

const OPENS = "<!-- cf:";
const MARK = /<!-- cf:(user|next|limit|stopped|failed|task (ok|failed|stopped) (\d+) (.*?)) ?-->/g;

export const hasFollowUps = (content: string): boolean => content.includes(OPENS) && content.search(MARK) !== -1;

/** The first answer, and everything after it in order. */
export function splitFollowUps(content: string): { answer: string; parts: FollowUpPart[] } {
  if (!content.includes(OPENS)) return { answer: content, parts: [] };
  const parts: FollowUpPart[] = [];
  let answer: string | null = null;
  let from = 0;
  let next: "answer" | "limit" | "stopped" | "failed" = "answer";
  const take = (text: string) => {
    const said = text.trim();
    if (answer === null) answer = said;
    else if (said || next !== "answer") parts.push({ kind: next, text: said });
    next = "answer";
  };
  for (const mark of content.matchAll(MARK)) {
    take(content.slice(from, mark.index));
    from = mark.index + mark[0].length;
    const [name] = mark[1].split(" ");
    if (name === "user") parts.push({ kind: "user" });
    else if (name === "task") parts.push({ kind: "task", status: mark[2] as TaskEnd, seconds: Number(mark[3]), label: mark[4].trim() });
    else if (name === "limit" || name === "stopped" || name === "failed") next = name;
  }
  if (from === 0) return { answer: content, parts: [] };
  take(content.slice(from));
  return { answer: answer ?? "", parts };
}

/** How many of the question's messages were answered in `content` on their own: they are drawn
 *  there, before their answer, and not under the question. */
export function laterMessages(content: string | undefined): number {
  return content && content.includes(OPENS) ? splitFollowUps(content).parts.filter((part) => part.kind === "user").length : 0;
}

/** The reply as plain text, for the clipboard, the voice, an export or a phone. */
export function plainReply(content: string): string {
  if (!content.includes(OPENS)) return content;
  const { answer, parts } = splitFollowUps(content);
  return [answer, ...parts.map((part) => ("text" in part ? part.text : ""))].filter(Boolean).join("\n\n");
}

/** A reply still being written: what it already said, and the piece after the last mark. */
export function splitWriting(content: string): { said: string; writing: string } {
  const at = content.lastIndexOf(OPENS);
  const end = at === -1 ? -1 : content.indexOf("-->", at);
  return end === -1 ? { said: "", writing: content } : { said: content.slice(0, end + 3), writing: content.slice(end + 3).trimStart() };
}

/** The processes a limit note names: each its own line, in backquotes (`background_limit_message`). */
export const stoppedNames = (note: string): string[] => [...note.matchAll(/^- `([^`]+)`/gm)].map((m) => m[1]);
