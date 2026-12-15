import { open, save } from "@tauri-apps/plugin-dialog";
import { writeFileBytes } from "../tauri/commands";
import { notesGetNote, notesReadImport } from "../tauri/notesCommands";
import { meetingsDetail, meetingsForNote } from "../tauri/meetingsCommands";
import { transcriptFile } from "../../components/notes/meetings/transcriptExport";
import { exportFileStem } from "./exportNotes";
import { packSharedNotes, SHARED_NOTES_EXTENSION, transcriptBody, unpackSharedNotes, type SharedMeeting, type SharedNote } from "./sharedNotes";
import { translate, useLanguageStore } from "../../state/languageStore";
import { useNotesStore } from "../../state/notesStore";
import { pushErrorToast, useToastStore } from "../../state/toastStore";

/**
 * Sharing notes with a teammate: a `.cfnote` file they import into their own CodeFlow. The dialog
 * half of `sharedNotes.ts`, which says what goes in the file (and what never does).
 */

const FILTER = { name: "CodeFlow", extensions: [SHARED_NOTES_EXTENSION] };

/** Each meeting of a note that has words, as text. A meeting still recording, or never
 *  transcribed, has nothing to share yet and is left out. */
async function meetingsOf(noteId: string, title: string): Promise<SharedMeeting[]> {
  const out: SharedMeeting[] = [];
  const meetings = await meetingsForNote(noteId).catch(() => []);
  for (const meeting of meetings) {
    if (meeting.status === "recording" || meeting.status === "paused") continue;
    const detail = await meetingsDetail(meeting.id).catch(() => null);
    if (!detail || detail.lines.length === 0) continue;
    const markdown = transcriptFile("md", { title, when: "", lines: detail.lines, speakers: detail.speakers, kind: meeting.kind });
    const transcript = transcriptBody(markdown);
    if (transcript) out.push({ startedAt: meeting.startedAt, transcript });
  }
  return out;
}

function tagsOf(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
  } catch {
    return [];
  }
}

/** Writes `noteIds` — with their meetings' transcripts — to a file the user picks. */
export async function shareNotes(noteIds: string[]): Promise<void> {
  if (noteIds.length === 0) return;
  try {
    // What is on screen is what is shared: the open note's draft is written first.
    await useNotesStore.getState().flush();
    const notes: SharedNote[] = [];
    for (const id of noteIds) {
      const row = await notesGetNote(id);
      if (!row) continue;
      notes.push({ title: row.title, content: row.content, tags: tagsOf(row.tags), meetings: await meetingsOf(row.id, row.title) });
    }
    if (notes.length === 0) return;
    const untitled = translate("notes.untitled");
    const path = await save({ defaultPath: `${exportFileStem(notes[0].title, untitled)}.${SHARED_NOTES_EXTENSION}`, filters: [FILTER] });
    if (!path) return;
    await writeFileBytes(path, new TextEncoder().encode(packSharedNotes(notes)));
    const meetings = notes.reduce((n, note) => n + note.meetings.length, 0);
    useToastStore
      .getState()
      .pushToast(meetings > 0 ? translate("notes.share.savedWithMeetings", { n: meetings }) : translate("notes.share.saved"), "success");
  } catch (error) {
    pushErrorToast(String(error));
  }
}

/** Reads `.cfnote` files a teammate shared, as new notes of `bookId` (`null`: where a new note goes). */
export async function importSharedNotes(bookId: string | null = null): Promise<void> {
  try {
    const picked = await open({ multiple: true, filters: [FILTER] });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    if (paths.length === 0) return;
    const language = useLanguageStore.getState().language;
    const labels = {
      transcript: translate("notes.share.transcript"),
      when: (iso: string) => {
        const date = new Date(iso);
        return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(language, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
      },
    };
    const files = [];
    for (const path of paths) {
      const notes = unpackSharedNotes(await notesReadImport(path), labels);
      if (notes) files.push(...notes);
      else pushErrorToast(translate("notes.share.notAFile", { name: path.split(/[\\/]/).pop() ?? path }));
    }
    const created = await useNotesStore.getState().importMarkdown(bookId, files);
    if (created > 0) useToastStore.getState().pushToast(translate("notes.imported", { n: created }), "success");
  } catch (error) {
    pushErrorToast(String(error));
  }
}
