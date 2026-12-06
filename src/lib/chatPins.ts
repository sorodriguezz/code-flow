/**
 * A chat's pinned context: a file, a note or a few lines of instructions fixed to one conversation,
 * so they are not pasted into every question.
 *
 * Kept as one settings row per conversation (`chat_pins:<conversation>`), which is where the
 * backend reads them when a turn starts (`context::pinned`): each pin is told to an engine session
 * once, and again only when what it says changed. What a pin brings is decided there, not here — a
 * file is read from a repository the turn reaches, a note under the notes' own rules — so this
 * holds only what the user chose: a path, a note's id, their words.
 */
export type ChatPin =
  | { kind: "file"; path: string; projectId?: string }
  | { kind: "note"; noteId: string; title: string }
  | { kind: "text"; text: string };

/** As the backend caps them (`context::pinned::MAX_PINS`, `TEXT_CHARS`). */
export const MAX_PINS = 8;
export const PIN_TEXT_CHARS = 4_000;

export const CHAT_PINS_PREFIX = "chat_pins:";
export const chatPinsKey = (conversationId: string) => `${CHAT_PINS_PREFIX}${conversationId}`;

/** A repository-relative path as a pin keeps it, or `null` for one that is absolute or climbs out. */
export function cleanPinPath(path: string): string | null {
  const clean = path.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!clean || clean.startsWith("/") || clean.startsWith("~") || /^[A-Za-z]:/.test(clean)) return null;
  if (clean.split("/").some((part) => part === ".." || part === "")) return null;
  return clean;
}

function readPin(raw: unknown): ChatPin | null {
  if (!raw || typeof raw !== "object") return null;
  const pin = raw as Record<string, unknown>;
  if (pin.kind === "file" && typeof pin.path === "string") {
    const path = cleanPinPath(pin.path);
    if (!path) return null;
    return typeof pin.projectId === "string" && pin.projectId ? { kind: "file", path, projectId: pin.projectId } : { kind: "file", path };
  }
  if (pin.kind === "note" && typeof pin.noteId === "string" && pin.noteId.trim()) {
    return { kind: "note", noteId: pin.noteId.trim(), title: typeof pin.title === "string" ? pin.title : "" };
  }
  if (pin.kind === "text" && typeof pin.text === "string" && pin.text.trim()) {
    return { kind: "text", text: pin.text.trim().slice(0, PIN_TEXT_CHARS) };
  }
  return null;
}

/** What a stored row says. Anything unreadable is no pins. */
export function parseChatPins(raw: string | null): ChatPin[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(readPin).filter((pin): pin is ChatPin => pin !== null).slice(0, MAX_PINS);
  } catch {
    return [];
  }
}

/** Whether two pins fix the same thing. Instructions are one slot: any two text pins are the same. */
export function samePin(a: ChatPin, b: ChatPin): boolean {
  if (a.kind === "file" && b.kind === "file") return a.path === b.path && (a.projectId ?? "") === (b.projectId ?? "");
  if (a.kind === "note" && b.kind === "note") return a.noteId === b.noteId;
  return a.kind === "text" && b.kind === "text";
}

/**
 * `pins` with `pin` added. A pin already there is replaced where it stands (new instructions take
 * the old ones' place, a renamed note its title); `null` when the pin is empty or the chat is full.
 */
export function addPin(pins: readonly ChatPin[], pin: ChatPin): ChatPin[] | null {
  const clean = readPin(pin);
  if (!clean) return null;
  const at = pins.findIndex((existing) => samePin(existing, clean));
  if (at >= 0) return pins.map((existing, index) => (index === at ? clean : existing));
  return pins.length >= MAX_PINS ? null : [...pins, clean];
}

export function removePin(pins: readonly ChatPin[], index: number): ChatPin[] {
  return pins.filter((_, at) => at !== index);
}

/** A pin in a few words, for its chip: a file's name (with `repo` in front when given), a note's
 *  title, the first line of the instructions. */
export function pinLabel(pin: ChatPin, repo?: string | null): string {
  if (pin.kind === "file") {
    const name = pin.path.split("/").pop() ?? pin.path;
    return repo ? `${repo}/${name}` : name;
  }
  if (pin.kind === "note") return pin.title.trim() || pin.noteId;
  const first = pin.text.split("\n")[0].trim();
  return first.length > 40 ? `${first.slice(0, 40)}…` : first;
}
