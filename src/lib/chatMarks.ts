/**
 * Pinned and archived chats of the assistant panel — the repository chats and the workspace's own,
 * in one place.
 *
 * Kept as one settings row per workspace (`assistant_chat_marks:<workspace>`) rather than as columns:
 * a repository chat has no row of its own to carry them (its conversations are the turns of
 * `activity_log`, grouped), and one list that orders both kinds needs one answer for both. A mark
 * is a preference about a list, never part of the conversation: nothing here reaches a model.
 */
export interface ChatMarks {
  /** Conversation id → when it was pinned. */
  pinned: Record<string, number>;
  /** Conversation id → when it was archived. */
  archived: Record<string, number>;
}

export const EMPTY_MARKS: ChatMarks = { pinned: {}, archived: {} };

/** How many of each are remembered. Past it the oldest mark goes: a list, not an archive of ids. */
export const MAX_MARKS = 400;

export const chatMarksKey = (workspaceId: string) => `assistant_chat_marks:${workspaceId}`;
export const CHAT_MARKS_PREFIX = "assistant_chat_marks:";

function stamps(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [id, at] of Object.entries(raw as Record<string, unknown>)) {
    if (id && typeof at === "number" && Number.isFinite(at)) out[id] = at;
  }
  return out;
}

/** What a stored row says. Anything unreadable is no marks, never a broken list. */
export function parseChatMarks(raw: string | null): ChatMarks {
  if (!raw) return EMPTY_MARKS;
  try {
    const parsed = JSON.parse(raw) as { pinned?: unknown; archived?: unknown } | null;
    if (!parsed || typeof parsed !== "object") return EMPTY_MARKS;
    return { pinned: stamps(parsed.pinned), archived: stamps(parsed.archived) };
  } catch {
    return EMPTY_MARKS;
  }
}

function capped(record: Record<string, number>): Record<string, number> {
  const entries = Object.entries(record);
  if (entries.length <= MAX_MARKS) return record;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_MARKS));
}

function withMark(record: Record<string, number>, id: string, on: boolean, now: number): Record<string, number> {
  if (on) return capped({ ...record, [id]: now });
  if (!(id in record)) return record;
  const { [id]: _gone, ...rest } = record;
  return rest;
}

/** Pins or unpins. Pinning something archived brings it back: «keep at hand» and «not now» are opposites. */
export function setPinned(marks: ChatMarks, id: string, on: boolean, now: number): ChatMarks {
  return {
    pinned: withMark(marks.pinned, id, on, now),
    archived: on ? withMark(marks.archived, id, false, now) : marks.archived,
  };
}

/** Archives or brings back. Archiving unpins, for the same reason. */
export function setArchived(marks: ChatMarks, id: string, on: boolean, now: number): ChatMarks {
  return {
    archived: withMark(marks.archived, id, on, now),
    pinned: on ? withMark(marks.pinned, id, false, now) : marks.pinned,
  };
}

/** Drops every mark of a conversation that no longer exists. */
export function forgetMarks(marks: ChatMarks, id: string): ChatMarks {
  if (!(id in marks.pinned) && !(id in marks.archived)) return marks;
  return { pinned: withMark(marks.pinned, id, false, 0), archived: withMark(marks.archived, id, false, 0) };
}

/**
 * A list split by its marks: the pinned rows (most recently pinned first), then the rest in the
 * order given, with the archived ones left out — unless `withArchived`, which is what a search or
 * «Ver archivados» asks for. `idOf` answers `null` for a row that cannot be marked (a review, an
 * analysis): those are always in `rest`.
 */
export function splitByMarks<T>(
  rows: readonly T[],
  idOf: (row: T) => string | null,
  marks: ChatMarks,
  withArchived: boolean,
): { pinned: T[]; rest: T[]; archived: number } {
  const pinned: T[] = [];
  const rest: T[] = [];
  let archived = 0;
  for (const row of rows) {
    const id = idOf(row);
    if (id && id in marks.archived) {
      archived += 1;
      if (withArchived) rest.push(row);
      continue;
    }
    if (id && id in marks.pinned) pinned.push(row);
    else rest.push(row);
  }
  pinned.sort((a, b) => (marks.pinned[idOf(b) ?? ""] ?? 0) - (marks.pinned[idOf(a) ?? ""] ?? 0));
  return { pinned, rest, archived };
}
