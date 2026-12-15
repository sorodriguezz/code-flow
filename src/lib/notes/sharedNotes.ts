/**
 * The file a note is shared in — what a teammate imports into their own CodeFlow.
 *
 * **Light on purpose.** A shared note carries its title, its text, its tags and, for each of its
 * meetings, the transcript as text. Nothing that ties it to the sender's data travels: no relations
 * to other notes (a `[[link]]` becomes the plain words it showed), no book, no audio, no speakers'
 * saved voices, no ids. What arrives is a note that stands on its own.
 *
 * Pure, so it is tested; `noteShare.ts` is the dialog half.
 */
import type { ImportedMarkdown } from "./importMarkdown";

export const SHARED_NOTES_EXTENSION = "cfnote";
const FORMAT = "codeflow-notes";
const VERSION = 1;

export interface SharedMeeting {
  /** When it started, ISO — `""` if not known. */
  startedAt: string;
  /** Who said what, Markdown, no heading. */
  transcript: string;
}

export interface SharedNote {
  title: string;
  content: string;
  tags: string[];
  meetings: SharedMeeting[];
}

interface SharedFile {
  format: typeof FORMAT;
  version: number;
  notes: SharedNote[];
}

const NOTE_LINK = /\[\[([^\]\n]+)\]\]/g;

/** `[[Title]]` → `Title`, `[[Title|shown]]` → `shown`, `[[Title#Part]]` → `Title`: the words stay, the
 *  link to a note the reader does not have goes. */
export function unlinkNotes(content: string): string {
  return content.replace(NOTE_LINK, (_, inner: string) => {
    const [target, shown] = inner.split("|");
    return (shown ?? target.split("#")[0]).trim();
  });
}

/** A transcript exported as Markdown, without the heading it was written with. */
export function transcriptBody(markdown: string): string {
  return markdown.replace(/^# [^\n]*\n+(?:_[^\n]*_\n+)?/, "").trim();
}

export function packSharedNotes(notes: SharedNote[]): string {
  const file: SharedFile = {
    format: FORMAT,
    version: VERSION,
    notes: notes.map((note) => ({
      title: note.title,
      content: unlinkNotes(note.content),
      tags: note.tags,
      meetings: note.meetings.filter((m) => m.transcript.trim()),
    })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Reads a shared file into notes ready to be written: each meeting's transcript goes under its own
 * heading at the end of the note. `null` when the text is not such a file.
 */
export function unpackSharedNotes(
  text: string,
  labels: { transcript: string; when: (iso: string) => string },
): ImportedMarkdown[] | null {
  let file: Partial<SharedFile>;
  try {
    file = JSON.parse(text) as Partial<SharedFile>;
  } catch {
    return null;
  }
  if (!file || file.format !== FORMAT || !Array.isArray(file.notes)) return null;
  return file.notes
    .filter((n): n is SharedNote => !!n && typeof n.title === "string" && typeof n.content === "string")
    .map((note) => {
      const meetings = (Array.isArray(note.meetings) ? note.meetings : []).filter((m) => m && typeof m.transcript === "string" && m.transcript.trim());
      const sections = meetings.map((m) => {
        const when = m.startedAt ? labels.when(m.startedAt) : "";
        return `## ${labels.transcript}${when ? ` · ${when}` : ""}\n\n${m.transcript.trim()}`;
      });
      const content = [note.content.trimEnd(), ...sections].filter(Boolean).join("\n\n---\n\n");
      const tags = Array.isArray(note.tags) ? note.tags.filter((tag): tag is string => typeof tag === "string") : [];
      return { title: note.title, content: `${content}\n`, tags };
    });
}
