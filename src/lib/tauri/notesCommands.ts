import type { PrepProposal, PrepSource } from "../notes/prepMerge";
import { invoke } from "./invoke";
import type {
  DocVersion,
  NoteBookRow,
  NoteFileVersion,
  NoteMetaRow,
  NoteRow,
  NoteSaved,
  NoteRelation,
  NoteSearchHit,
  NoteSync,
  NoteTemplateRow,
  NoteTrashRow,
  NotesWorkspaceTree,
} from "../../types/notes";

/**
 * IPC surface for the Notes workspace.
 *
 * Kept out of `commands.ts` for the reason `remoteCommands.ts` and `dbCommands.ts` are: nothing
 * here touches git or takes a repository path. What it takes instead is a `workspaceId` on the two
 * calls that read or create — a note belongs to the workspace, not to whichever repository happens
 * to be selected. Anything addressed by its own id doesn't need one.
 *
 * **`notesGetNote` is the only call that returns a body.** Everything else — the tree, every
 * mutation's return value — deals in metadata. That is not an accident of the API: the whole
 * design rests on the note list never carrying megabytes of Markdown, so a second command that
 * returns `content` in bulk would quietly undo it. See `db/note_queries.rs`.
 *
 * **Two calls answer with a value rather than an error where a failure would be ordinary.**
 * `notesSaveNote` (its `meta`) and `notesMoveNote` return `null` when the note has been deleted underneath the
 * caller, and `notesMoveBook` returns `false` when a drop would have put a book inside its own
 * subtree. All three are things a second window or a stray drag makes happen; a rejected promise
 * would put a toast on screen for a user who did nothing wrong.
 */

// ---------- load ----------

export const notesLoadTree = (workspaceId: string) =>
  invoke<NotesWorkspaceTree>("notes_load_tree", { workspaceId });

/** One note's body. `null` if it has been deleted. */
export const notesGetNote = (id: string) => invoke<NoteRow | null>("notes_get_note", { id });

// ---------- notes ----------

/** `bookId` is required: every note lives in a book. See `db/note_queries.rs::create_note`. */
export const notesCreateNote = (
  workspaceId: string,
  bookId: string,
  title: string,
  content: string,
  tags: string,
) => invoke<NoteMetaRow>("notes_create_note", { workspaceId, bookId, title, content, tags });

/**
 * The autosave path. `meta` is `null` when the note was deleted while it was being edited.
 *
 * A note that mirrors a file writes the file too, over `expected` — the version it last read or
 * wrote — and is refused with `changed-on-disk:` when the file moved since (`isChangedOnDisk`);
 * `force` is the person's "overwrite" once asked. `version` in the answer is what the next save is
 * checked against.
 */
export const notesSaveNote = (
  id: string,
  title: string,
  content: string,
  tags: string,
  expected: NoteFileVersion | null = null,
  force = false,
) => invoke<NoteSaved>("notes_save_note", { id, title, content, tags, expected, force });

// ---------- the repository bridge ----------

/**
 * Re-reads a note's file into it — the read half of the bridge, called on open and when the working
 * tree changes. Safe on a note with no file, which comes back untouched. A file that could not be
 * read is `file_error`, not a rejection: the note still opens on what it last had.
 */
export const notesPullFile = (id: string) => invoke<NoteSync>("notes_pull_file", { id });

/**
 * "Send to Notes": files a Markdown file of a working tree as a note that mirrors it — in the
 * repository's own book, made on first use — and answers with it. Idempotent on the file. The title
 * and tags are the caller's (read from front matter); the body is the file, exactly.
 */
export const notesLinkFile = (
  workspaceId: string,
  projectId: string,
  relPath: string,
  title: string,
  tags: string,
) => invoke<NoteSync>("notes_link_file", { workspaceId, projectId, relPath, title, tags });

/**
 * "Save in a repository": writes a note as `.codeflow/notes/<name>.md` in one of the workspace's
 * repositories and ties the two, so every save from then on writes the file.
 */
export const notesSaveToRepo = (id: string, projectId: string) =>
  invoke<NoteSaved>("notes_save_to_repo", { id, projectId });

/** Cuts a note loose from its file, keeping both. */
export const notesUnlinkFile = (id: string) =>
  invoke<NoteMetaRow | null>("notes_unlink_file", { id });

/** Refiles a note into another book. There is no "out of every book" — see `notesCreateNote`. */
export const notesMoveNote = (id: string, bookId: string) =>
  invoke<NoteMetaRow | null>("notes_move_note", { id, bookId });

/**
 * Writes one book's note order — `ids` is that book's whole list, in the order the user arranged it.
 *
 * Positions are per book, so this is always called with the notes of a single book (or of the root).
 * A drag that crossed books calls `notesMoveNote` first: the positions have to be written against
 * the list the note has already joined. See `notesStore.dropNote`.
 */
export const notesReorderNotes = (ids: string[]) =>
  invoke<void>("notes_reorder_notes", { ids });

export const notesSetPinned = (id: string, pinned: boolean) =>
  invoke<void>("notes_set_pinned", { id, pinned });

/** Moves a note to the trash, history and all. See the trash calls below. */
export const notesDeleteNote = (id: string) => invoke<void>("notes_delete_note", { id });

// ---------- trash ----------

/** The trash this workspace sees: its own trashed notes and the global ones, newest first. */
export const notesListTrash = (workspaceId: string) =>
  invoke<NoteTrashRow[]>("notes_list_trash", { workspaceId });

/** Takes a note out of the trash. `fallbackBookName` names the book made for it when its own is
 *  gone and the workspace has none. `null` when it was no longer in the trash. */
export const notesRestoreNote = (id: string, fallbackBookName: string) =>
  invoke<NoteMetaRow | null>("notes_restore_note", { id, fallbackBookName });

/** Deletes one trashed note for good, history included. `false` if it was not in the trash. */
export const notesPurgeNote = (id: string) => invoke<boolean>("notes_purge_note", { id });

/** Empties the trash this workspace sees, for good. Answers with how many notes went. */
export const notesEmptyTrash = (workspaceId: string) =>
  invoke<number>("notes_empty_trash", { workspaceId });

// ---------- renaming ----------

/** Reads a Markdown file picked in a dialog, for "Import Markdown". Capped at 5 MB, UTF-8 only. */
export const notesReadImport = (path: string) => invoke<string>("notes_read_import", { path });

/** How many other notes link to `title` with a `[[link]]`. */
export const notesCountLinks = (workspaceId: string, title: string, excludeId: string) =>
  invoke<number>("notes_count_links", { workspaceId, title, excludeId });

/** Points every `[[oldTitle]]` in the workspace's other notes at `newTitle`, in one transaction.
 *  Answers with the notes it rewrote. */
export const notesRewriteLinks = (
  workspaceId: string,
  oldTitle: string,
  newTitle: string,
  excludeId: string,
) => invoke<NoteMetaRow[]>("notes_rewrite_links", { workspaceId, oldTitle, newTitle, excludeId });

/** `title` is passed in because "Copy of …" is translated and Rust has no language. */
export const notesDuplicateNote = (id: string, title: string) =>
  invoke<NoteMetaRow | null>("notes_duplicate_note", { id, title });

// ---------- books ----------

export const notesCreateBook = (
  workspaceId: string,
  parentId: string | null,
  name: string,
  color: string,
) => invoke<NoteBookRow>("notes_create_book", { workspaceId, parentId, name, color });

export const notesRenameBook = (id: string, name: string) =>
  invoke<void>("notes_rename_book", { id, name });

export const notesSetBookColor = (id: string, color: string) =>
  invoke<void>("notes_set_book_color", { id, color });

/** `false` means the drop was refused: it would have put the book inside its own subtree. */
export const notesMoveBook = (id: string, parentId: string | null) =>
  invoke<boolean>("notes_move_book", { id, parentId });

/** The books' half of `notesReorderNotes`: one parent's children, in their new order. */
export const notesReorderBooks = (ids: string[]) =>
  invoke<void>("notes_reorder_books", { ids });

/** Removes the book, its subbooks **and every note in them**. Confirm before calling. */
export const notesDeleteBook = (id: string) => invoke<void>("notes_delete_book", { id });

// ---------- templates ----------

export const notesCreateTemplate = (
  workspaceId: string,
  name: string,
  description: string,
  icon: string,
  content: string,
  tags: string,
) =>
  invoke<NoteTemplateRow>("notes_create_template", {
    workspaceId,
    name,
    description,
    icon,
    content,
    tags,
  });

export const notesUpdateTemplate = (row: NoteTemplateRow) =>
  invoke<void>("notes_update_template", { row });

export const notesDeleteTemplate = (id: string) => invoke<void>("notes_delete_template", { id });

// ---------- search ----------

/**
 * Notes whose **body** contains `query`.
 *
 * Titles and tags are not searched here and must not be: the store already holds every note's
 * metadata, so it filters those itself on the keystroke with no round trip. This call exists for
 * the one thing the frontend cannot do — look inside bodies it never loaded — and the two results
 * are merged in `notesStore`'s `filterNotes`.
 */
export const notesSearch = (workspaceId: string, query: string) =>
  invoke<NoteSearchHit[]>("notes_search", { workspaceId, query });

/**
 * The notes that link *to* this one.
 *
 * The reverse of `[[Title]]`, which has resolved forwards for a while: standing in a note and
 * asking what points at it had no answer, so the note graph could only be walked one way. Read in
 * Rust because it looks inside bodies the frontend never loads — the same reason `notesSearch`
 * exists.
 */
export const notesBacklinks = (workspaceId: string, title: string, excludeId: string) =>
  invoke<NoteSearchHit[]>("notes_backlinks", { workspaceId, title, excludeId });

// ---------- version history ----------

/**
 * One note's past versions, newest first and without their bodies.
 *
 * Notes autosave, and until this existed a select-all and a keystroke was final once the editor
 * session ended — the two authored-content workspaces were the only ones in the app with no undo
 * that outlives the session. See `version_queries` for the throttle and the cap.
 */
export const notesListVersions = (id: string) => invoke<DocVersion[]>("notes_list_versions", { id });

/** One version's full text — read when the reader opens it, not with the list. */
export const notesVersionContent = (versionId: string) =>
  invoke<string | null>("notes_version_content", { versionId });

/** Drops one saved version of a note. See `diagramsDeleteVersion` — one table, one set of rules. */
export const notesDeleteVersion = (versionId: string) =>
  invoke<void>("notes_delete_version", { versionId });

/** Drops every saved version of a note. The note itself is untouched. */
export const notesClearVersions = (id: string) => invoke<void>("notes_clear_versions", { id });

// ---------- writing with AI ----------

/**
 * Markdown to drop into the open note.
 *
 * No engine argument: this runs on whatever Settings → AI → model per task routes the `notes` task
 * to, the same as every other AI action in the app. `selection` may be empty — that is "write
 * something here" rather than "replace this". `runId` puts it in the AI run log and makes it
 * cancellable.
 */
export const notesWriteWithAi = (args: {
  title: string;
  content: string;
  selection: string;
  instruction: string;
  runId?: string;
  /** The note's workspace, so its default AI account applies. */
  workspaceId?: string | null;
}) =>
  invoke<string>("notes_write_with_ai", {
    title: args.title,
    content: args.content,
    selection: args.selection,
    instruction: args.instruction,
    runId: args.runId ?? null,
    workspaceId: args.workspaceId ?? null,
  });

// ---------- scope ----------

/** Puts a book — and its subtree, and the notes in it — on every workspace's shelf, or takes it
 *  back off. */
export const notesSetBookScope = (id: string, global: boolean, workspaces: string[] | null = null) =>
  invoke<void>("notes_set_book_scope", { id, global, workspaces });

/** Moves a book and everything under it to another workspace, and files it there rather than
 *  leaving it global. It lands at the root of its new home. */
export const notesMoveBookToWorkspace = (id: string, workspaceId: string) =>
  invoke<void>("notes_move_book_to_workspace", { id, workspaceId });

/** Every note and the `[[links]]` between them, for the graph view. Reads every body once. */
export const notesGraph = (workspaceId: string) =>
  invoke<{
    nodes: { id: string; title: string; book_id: string }[];
    edges: [string, string][];
    /** `[later, earlier, kind]` for each pair of related notes. */
    relations?: [string, string, string][];
  }>("notes_graph", { workspaceId });

// ---------- related notes ----------

/** The notes this one is related to, on the shelf of `workspaceId`. */
export const notesListRelations = (noteId: string, workspaceId: string | null) =>
  invoke<NoteRelation[]>("notes_list_relations", { noteId, workspaceId });

/**
 * Compares a note with the rest and links the ones about the same thing; with `ai`, a model then
 * says which it continues, what was settled since and what is still open. Without `force` the
 * comparison is skipped while nothing was written since the last one.
 */
export const notesRelate = (args: { noteId: string; ai: boolean; force?: boolean; language?: string; runId?: string; workspaceId?: string | null }) =>
  invoke<{ relations: NoteRelation[]; engine: string; nothing: boolean }>("notes_relate", args);

/**
 * «Preparar reunión»: the earlier notes and meetings that speak of `topic`, and what a model says to
 * know, ask and decide from them. Writes nothing — `lib/notes/prepMerge` puts it in the note.
 * `nothing`: no earlier note speaks of it, and no model was asked.
 */
export const notesPrepareMeeting = (args: { noteId: string; topic: string; language?: string; runId?: string; workspaceId?: string | null }) =>
  invoke<{ proposal: PrepProposal; sources: PrepSource[]; engine: string; nothing: boolean }>("notes_prepare_meeting", args);

/** Links two notes by hand. */
export const notesAddRelation = (noteId: string, otherId: string) => invoke<void>("notes_add_relation", { noteId, otherId });

/** Separates two related notes; the pair is not offered again. */
export const notesRemoveRelation = (noteId: string, otherId: string) => invoke<void>("notes_remove_relation", { noteId, otherId });

/** Every Markdown file under a folder (an Obsidian vault) or inside a `.zip` (a Notion export). */
export const notesReadVault = (path: string) => invoke<{ dir: string; name: string; content: string }[]>("notes_read_vault", { path });

/** Markdown as a Word document at `path`. */
export const notesExportDocx = (path: string, markdown: string) => invoke<void>("notes_export_docx", { path, markdown });
