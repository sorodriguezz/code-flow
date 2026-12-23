/**
 * Comments on the lines a chat turn changed, kept as a draft until they are sent together as the
 * next message — the review a colleague would leave on a pull request, before there is one.
 */
export interface TurnComment {
  id: string;
  checkpointId: string;
  repoPath: string;
  /** The repository's name, said in the message when the chat spans several. */
  repo?: string;
  path: string;
  /** Which side the lines are on: what the turn wrote, or what it took out. */
  side: "new" | "old";
  /** 1-based, inclusive. */
  from: number;
  to: number;
  /** The lines as they were when commented: what the comment is about, whatever the file is now. */
  code: string;
  text: string;
}

const PREFIX = "cf-turn-comments:";
const MAX_QUOTED_LINES = 30;

export const commentsKey = (conversationId: string) => `${PREFIX}${conversationId}`;

export function parseComments(raw: string | null): TurnComment[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (c): c is TurnComment =>
        !!c &&
        typeof c === "object" &&
        ["id", "checkpointId", "repoPath", "path", "code", "text"].every((k) => typeof (c as Record<string, unknown>)[k] === "string") &&
        typeof c.from === "number" &&
        typeof c.to === "number" &&
        (c.side === "new" || c.side === "old"),
    );
  } catch {
    return [];
  }
}

const linesOf = (text: string) => text.split(/\r\n|\r|\n/);

/**
 * Whether the commented lines are no longer where they were: `current` is the file on the comment's
 * side now (`null`, it is gone). The comment keeps its quoted code either way — the mark only tells
 * the user, and the model, that the line numbers may not match.
 */
export function isStale(comment: TurnComment, current: string | null): boolean {
  if (current === null) return true;
  return linesOf(current).slice(comment.from - 1, comment.to).join("\n") !== comment.code;
}

const lineLabel = (comment: TurnComment) => (comment.from === comment.to ? `${comment.from}` : `${comment.from}-${comment.to}`);

/** A fence longer than any run of backticks in the code it holds. */
function fenceFor(code: string): string {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** The message a review goes as: file and line, the code it is about, and what the user said. */
export function commentsMessage(
  comments: readonly TurnComment[],
  say: { intro: string; removed: string; stale: string },
  stale: ReadonlySet<string> = new Set(),
): string {
  const ordered = [...comments].sort((a, b) => a.repoPath.localeCompare(b.repoPath) || a.path.localeCompare(b.path) || a.from - b.from);
  const blocks = ordered.map((comment, i) => {
    const lines = linesOf(comment.code);
    const quoted = lines.length > MAX_QUOTED_LINES ? [...lines.slice(0, MAX_QUOTED_LINES), "…"].join("\n") : comment.code;
    const fence = fenceFor(quoted);
    const where = `${comment.repo ? `${comment.repo}/` : ""}${comment.path}:${lineLabel(comment)}`;
    const notes = [comment.side === "old" ? say.removed : "", stale.has(comment.id) ? say.stale : ""].filter(Boolean).join(", ");
    return `${i + 1}. \`${where}\`${notes ? ` (${notes})` : ""}\n${fence}\n${quoted}\n${fence}\n${comment.text.trim()}`;
  });
  return `${say.intro}\n\n${blocks.join("\n\n")}`;
}
