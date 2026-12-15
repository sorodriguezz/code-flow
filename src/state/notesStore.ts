import { scopeAfter } from "../lib/scopeAfter";
import { listen } from "@tauri-apps/api/event";
import { create, type StoreApi } from "zustand";
import {
  notesCountLinks,
  notesCreateBook,
  notesCreateNote,
  notesCreateTemplate,
  notesDeleteBook,
  notesDeleteNote,
  notesDeleteTemplate,
  notesDuplicateNote,
  notesEmptyTrash,
  notesGetNote,
  notesListTrash,
  notesLoadTree,
  notesMoveBook,
  notesMoveNote,
  notesPullFile,
  notesPurgeNote,
  notesRenameBook,
  notesReorderBooks,
  notesReorderNotes,
  notesRestoreNote,
  notesRewriteLinks,
  notesSaveNote,
  notesSaveToRepo,
  notesSearch,
  notesMoveBookToWorkspace,
  notesSetBookColor,
  notesSetBookScope,
  notesSetPinned,
  notesUnlinkFile,
  notesUpdateTemplate,
} from "../lib/tauri/notesCommands";
import { onRepoFsChanged } from "../lib/tauri/events";
import { describePath, isChangedOnDisk } from "../lib/editorFiles";
import { serializeTags, parseTags } from "../lib/notes/tags";
import { builtInTemplates, LATER_BUILT_INS, toTemplate } from "../lib/notes/templates";
import { descendantIds } from "../lib/notes/tree";
import { dayBookName, findDayBook, findMonthBook, monthBookName, monthGroups } from "../lib/notes/filing";
import type { ImportedMarkdown } from "../lib/notes/importMarkdown";
import { notifyUnsavedChanged, registerUnsavedProvider } from "../lib/unsavedWork";
import { chooseAction, confirmAction } from "./confirmStore";
import { translate, useLanguageStore } from "./languageStore";
import { pushErrorToast, pushSuccessToast, useToastStore } from "./toastStore";
import { useAiRunStore } from "./aiRunStore";
import { useWorkspaceStore } from "./workspaceStore";
import { isLinkedNote } from "../types/notes";
import type {
  Note,
  NoteDraft,
  NoteBookRow,
  NoteFileVersion,
  NoteGalleryView,
  NoteMetaRow,
  NoteRow,
  NoteSearchHit,
  NoteSort,
  NoteTemplate,
  NoteTemplateRow,
  NoteTrashRow,
  NoteViewMode,
} from "../types/notes";
import { registerIslandApp } from "../lib/islandSync";

/**
 * What `flush` reports about the open draft once it is done: `"saved"` when nothing it holds is
 * missing from SQLite (or there is no draft), `"pending"` when it is still dirty — the write failed,
 * the file moved under it, or the user out-typed `MAX_FLUSH_PASSES`.
 *
 * A result rather than a throw because every caller has already been told whatever there was to
 * tell (the toast, the conflict question); what they need is the one bit that decides whether the
 * draft may be replaced. Before this existed `flush` resolved the same way for both, and every
 * caller took that as "saved" and dropped the only copy of the text.
 */
export type FlushResult = "saved" | "pending";

/**
 * An unsaved draft that had to leave the editor before its save landed — see `parked`.
 *
 * `version` is decided when it is parked, because the retry may run from another workspace where
 * the note's metadata (and so whether it mirrors a file at all) is no longer in memory.
 */
export interface ParkedNote {
  workspaceId: string | null;
  draft: NoteDraft;
  version: NoteFileVersion | null;
}

/**
 * The Notes workspace's state.
 *
 * Scoped per workspace like `remoteStore` and `dbStore`, for the plainest reason of the three: a
 * note is writing *about* the work — a decision, a runbook, a meeting — and none of it stops being
 * relevant when you click a different repository.
 *
 * Four things are worth knowing before reading it.
 *
 * 1. **`notes` holds no bodies.** It is `NoteMeta`: title, excerpt, tags, counts. The workspace's
 *    entire note list lives here at once, which is only affordable *because* the bodies don't.
 *    Bodies arrive one at a time through `openNote` and live in `bodies`, which is capped. This is
 *    the frontend half of the rule `db/note_queries.rs` states; breaking either half breaks it.
 *
 * 2. **The editor writes to `draft`, not to `notes`.** A keystroke updates one small object; a
 *    debounce later, `flush` writes it to SQLite and folds the returned metadata back into
 *    `notes`. Typing therefore costs a `set` on a four-field object rather than a rewrite of a
 *    four-hundred-element array, and "unsaved" is a fact the status bar can state rather than
 *    guess.
 *
 * 3. **Search is two searches.** Titles and tags are filtered here, synchronously, on the
 *    keystroke — the metadata is already in memory, so there is nothing to wait for. Bodies are
 *    searched in SQLite behind a debounce, because they are the one thing this store does not
 *    hold. `bodyHits` is that second answer arriving late, and `filterNotes` unions the two.
 *
 * 4. **Filing and writing are different acts.** Moving a note between books deliberately does
 *    not touch `updated_at` (see `note_queries::move_note`), so an afternoon of tidying doesn't
 *    read as an afternoon of writing in the "recent" ordering.
 *
 * 5. **The list's order is the user's, not the clock's.** `sort` defaults to `"manual"`, which is
 *    the `sort_order` column and is written by exactly one thing: a drag. The four other orderings
 *    are still there to switch to, but none of them can be the default, because the most obvious
 *    candidate — last edited — reorders itself *while you are typing*: every autosave lifts the
 *    open note over the others and the sidebar you were reading rearranges under the cursor. See
 *    `dropNote`.
 */

/** How long after the last keystroke the draft is written. Long enough that a sentence is one
 *  write, short enough that a user who alt-tabs away mid-thought has already been saved. */
const AUTOSAVE_MS = 800;

/** How long after the last keystroke the *body* search runs. Longer than the autosave because it
 *  is a table scan and its answer is additive — the title matches are already on screen. */
const SEARCH_DEBOUNCE_MS = 220;

/**
 * How many note bodies are kept in memory at once.
 *
 * A bound rather than a policy for its own sake: without one, a session spent reading through a
 * large workspace ends with every note's body resident, which is precisely the state the whole
 * metadata/body split exists to avoid. Thirty is far more than the handful anyone moves between in
 * a sitting, and the eviction is least-recently-opened.
 */
const BODY_CACHE_LIMIT = 30;

/**
 * How many times `flush` will re-read the draft and write again before giving up.
 *
 * Each pass exists to catch an edit typed during the previous pass's round trip. Two would cover
 * any realistic case; four is the bound that makes "a very fast typist during a very slow write"
 * still terminate rather than loop, and the draft stays dirty afterwards so the next debounce
 * finishes the job.
 */
const MAX_FLUSH_PASSES = 4;

/**
 * Where the per-workspace preferences live.
 *
 * `app_settings` in the database, through `getSetting`/`setSetting` — **not** `localStorage`, which
 * was the first thing this reached for and was wrong for two reasons. `remoteStore` sets the
 * precedent (see `loadCollapsed` there), and following it is not merely tidiness: `app_settings` is
 * in `snapshot::CORE_TABLES`, so these travel with a backup and land on the restored machine.
 * An open-book arrangement built up over months is exactly the kind of small thing whose loss
 * on a reinstall is annoying out of proportion to its size.
 *
 * The writes are fire-and-forget. A preference that fails to persist is worth no toast — the
 * setting is already applied on screen, and the cost of the failure is re-making it next launch.
 */
/**
 * The books the user has opened — **not** the ones they closed, which is what this used to store.
 *
 * The inversion is the whole point: a tree whose default is "closed" cannot be expressed as a list
 * of exceptions to "open". A workspace of thirty books that all unfold on first launch is a wall of
 * note titles with the books lost inside it; closed, it is a shelf, and opening one is the gesture
 * that says which one you are working in.
 *
 * A different settings key from the old `notes_collapsed_books:*`, deliberately: the stored value
 * means the opposite now, and reading the old one under the new meaning would open exactly the
 * books the user had shut.
 */
const expandedKey = (workspaceId: string) => `notes_expanded_books:${workspaceId}`;
const viewKey = (workspaceId: string) => `notes_view_mode:${workspaceId}`;
const sortKey = (workspaceId: string) => `notes_sort:${workspaceId}`;
const galleryViewKey = (workspaceId: string) => `notes_gallery_view:${workspaceId}`;
/** Whether the six shipped templates have been written into this workspace yet. Not "whether
 *  `templates` is empty" — a workspace someone has deleted every template from must stay empty,
 *  not have the starters reappear on the next launch. */
const templatesSeededKey = (workspaceId: string) => `notes_templates_seeded:${workspaceId}`;
/** Whether a built-in that shipped later (`LATER_BUILT_INS`) has reached this workspace. */
const templateAddedKey = (workspaceId: string, id: string) => `notes_template_added:${workspaceId}:${id}`;

async function loadPref(key: string): Promise<string | null> {
  const { getSetting } = await import("../lib/tauri/commands");
  try {
    return (await getSetting(key)) ?? null;
  } catch {
    return null;
  }
}

async function savePref(key: string, value: string): Promise<void> {
  const { setSetting } = await import("../lib/tauri/commands");
  await setSetting(key, value).catch(() => {});
}

/** A stored row as the UI holds it — the one place `tags` stops being JSON. */
function toNote(row: NoteMetaRow): Note {
  return { ...row, tags: parseTags(row.tags) };
}

function parseList(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * An AI write against one note: the run while it is in flight, and its answer afterwards.
 *
 * **Why this lives in the store rather than in the panel that starts it.** It used to be three
 * `useState`s inside `NoteAiPanel`, and everything wrong with that followed from the panel being
 * the shortest-lived thing in the feature. It unmounts when the note is closed, when the view is
 * switched to preview-only, when the workspace changes — and the run does not. A closed panel left
 * a model burning tokens with no Stop button anywhere in the app, and the Markdown it eventually
 * produced had nowhere to go, so it was dropped on the floor while the notification cheerfully
 * said the note had been written.
 *
 * Keyed by note id, and never a single `runId` slot: four notes may be writing at once, which is
 * the entire point, and one flag would both refuse the second run and draw the first one's Stop
 * button over every other note in every other workspace.
 */
interface NoteAiRun {
  runId: string;
  /**
   * The workspace this run belongs to, stamped when it starts and never re-read from whatever is
   * active when it lands. That is the difference between "the note it was written for" and
   * "wherever the user happened to be standing a minute later" — and the second answer is wrong
   * exactly in the case this field exists for.
   */
  workspaceId: string;
  startedAt: number;
  status: "running" | "ready" | "failed";
  /** What the engine wrote, kept only when it could not be inserted — see `parkAi`. */
  markdown?: string;
  error?: string;
}

interface NotesState {
  workspaceId: string | null;
  loading: boolean;

  notes: Note[];
  books: NoteBookRow[];
  templates: NoteTemplate[];

  /** The open note, or `null` for the gallery. */
  activeId: string | null;
  /** What the editor is editing. `null` while a body is still in flight. */
  draft: NoteDraft | null;
  /** Bodies by note id, capped at `BODY_CACHE_LIMIT`. See the header. */
  bodies: Record<string, string>;
  /** Note ids in the order they were last opened, oldest first — the cache's eviction order. */
  bodyOrder: string[];
  /** A body is being fetched. Distinct from `loading`, which is the whole workspace. */
  openingId: string | null;
  /** A save is in flight. Shown, because a note is a document and "did that save?" is a fair
   *  question to be able to answer without opening it again. */
  saving: boolean;
  /** When the open note was last written, ISO. `null` before the first save of a session. */
  savedAt: string | null;

  /**
   * The AI writes, by note id — running ones and answers waiting to be inserted.
   *
   * Deliberately **not** cleared by `setWorkspace`; see `clearedWorkspaceState`.
   */
  aiByNote: Record<string, NoteAiRun>;

  /** Filter over the whole workspace. Session state — a search is something you are doing. */
  query: string;
  /** Notes whose *body* matched `query`, by id. The backend's half of the search. */
  bodyHits: Record<string, NoteSearchHit>;
  /** Tags a note must carry to show, ANDed. AND rather than OR because picking two tags is
   *  narrowing; the search box is already the "either" tool. */
  tagFilter: string[];
  /** Show only the notes carrying no tags at all.
   *
   * Its own flag rather than a reserved entry in `tagFilter`, because it is not a tag: no string
   * could stand for it without colliding with a tag someone is free to create, and it ANDs with
   * nothing — see `toggleTag`, where the two clear each other. It earns a place beside the tags
   * because it answers the question the tag list provokes: a list of everything filed tells you
   * nothing about what is still loose. */
  untaggedOnly: boolean;
  /** The book the gallery is showing the inside of. `null` is the shelf — the books themselves. */
  bookFilter: string | null;
  sort: NoteSort;

  /** Book ids the user has opened. Persisted, and closed is the default — see `expandedKey`. */
  expanded: string[];
  /** How the editor splits its space. Persisted for the same reason. */
  viewMode: NoteViewMode;
  /** Cards or rows, in the gallery. Persisted for the same reason. */
  galleryView: NoteGalleryView;
  /** The outline panel's visibility. */
  outlineOpen: boolean;

  /** Whether the main area shows the trash rather than the gallery. Session state, like a search. */
  trashOpen: boolean;
  /** The trash as last read, `null` until the trash is opened — it is read on demand, never with
   *  the tree, because nothing else on screen needs it. */
  trash: NoteTrashRow[] | null;

  /**
   * For each note that mirrors a file of a working tree, the version of that file it last read or
   * wrote — what its next save is checked against (`notesSaveNote`). `null` for a file that could
   * not be read when the note opened: the next save recreates it, unless something appeared there.
   */
  fileVersions: Record<string, NoteFileVersion | null>;
  /**
   * The open note, while its last save was refused because its file changed on disk (a pull, a
   * checkout, another editor) and the person has not yet said whether to reload or overwrite.
   */
  fileConflict: string | null;
  /** Why the open note's file could not be read when it opened, or `""`. */
  fileError: string;
  /**
   * Drafts whose save had not landed when something replaced them — a workspace switch, opening
   * another note, closing, a new note — keyed by note id.
   *
   * A workspace switch cannot be refused (the workspace store has already moved on, and this store
   * following it is what keeps the two in step), so "keep the draft" has to mean somewhere other
   * than the editor. Every `flush` retries these before the open draft, quietly — the failure was
   * already toasted once — and `openNote` hands one back as the open draft, still dirty, so the
   * editor shows the unsaved text rather than the row's older copy. Returning to the workspace
   * reopens it on its own. The quit guard lists them, so quitting cannot drop them either.
   *
   * Deliberately absent from `clearedWorkspaceState`, like `aiByNote` and for the same reason: it
   * exists to outlive the view it was typed in.
   */
  parked: Record<string, ParkedNote>;

  /**
   * Points the whole workspace at `workspaceId`, dropping everything the outgoing one had on
   * screen. `null` — the state a deleted workspace leaves behind — empties it and loads nothing.
   *
   * Called on mount through `ensureNotesStoreLoaded` and, for every switch after that, from the
   * subscription at the bottom of this file.
   */
  setWorkspace: (workspaceId: string | null) => Promise<void>;
  refresh: () => Promise<void>;

  setQuery: (query: string) => void;
  toggleTag: (tag: string) => void;
  toggleUntagged: () => void;
  clearTags: () => void;
  setBookFilter: (bookId: string | null) => void;
  setSort: (sort: NoteSort) => void;
  setViewMode: (mode: NoteViewMode) => void;
  setGalleryView: (view: NoteGalleryView) => void;
  toggleOutline: () => void;
  toggleBook: (bookId: string) => void;
  expandBook: (bookId: string) => void;

  openNote: (id: string) => Promise<void>;
  closeNote: () => Promise<void>;
  /**
   * Another writer changed `noteId` (a flow's Note node): the list re-reads, and an open note takes
   * the change — replaced when it has no unsaved edits; when it has, what was added at the end is
   * carried onto them, since that node only ever creates a note or appends to one.
   */
  noteChangedElsewhere: (noteId: string | null) => Promise<void>;
  /** Edits the open note. The only write path the editor uses. */
  editDraft: (patch: Partial<Pick<NoteDraft, "title" | "content" | "tags">>) => void;
  /**
   * Writes the draft now, if it is dirty. Called on close, on switch, and on the debounce.
   *
   * For a note that mirrors a file, a write refused because the file changed on disk is asked about
   * (`interactive`, the default) — reload or overwrite; the quit guard passes `false` and leaves the
   * draft unsaved instead. `force` is the "overwrite" answer.
   */
  flush: (options?: { interactive?: boolean; force?: boolean }) => Promise<FlushResult>;

  /**
   * Re-reads the open note's file when it mirrors one — on a change in the working tree. A clean
   * draft only: unsaved edits are the person's, and the next save is what settles the two.
   */
  syncFromDisk: (id: string) => Promise<void>;
  /** The answer to a refused save (`fileConflict`): take the file's copy, or write over it. */
  resolveFileConflict: (answer: "reload" | "overwrite") => Promise<void>;
  /** Asks again about the open note's refused save — the status bar's file chip, after a Cancel. */
  reviewFileConflict: () => Promise<void>;
  /**
   * "Save in a repository": writes the note as a Markdown file in `.codeflow/notes/` of one of the
   * workspace's repositories, and from then on every save writes it. See `notesSaveToRepo`.
   */
  saveToRepo: (id: string, projectId: string) => Promise<void>;
  /** Cuts the note loose from its file; both keep what they have. */
  unlinkFromRepo: (id: string) => Promise<void>;

  /**
   * Registers an AI write against `noteId`, and refuses a second one on the same note.
   *
   * `false` is "not started" and the caller must not go on to invoke anything — either that note is
   * already writing, or the store has since been pointed at a different workspace than the one the
   * caller stamped. The guard is per note rather than store-wide on purpose: notes in four
   * different books, or four different workspaces, may all be writing at once.
   *
   * `workspaceId` is passed in rather than read here so the caller's stamp and this entry cannot
   * disagree. It is the value the run's status-bar row and its notification are filed under, and it
   * is captured before the first `await` — which is the only moment at which "where this belongs"
   * is still knowable.
   */
  beginAi: (noteId: string, runId: string, workspaceId: string) => boolean;
  /**
   * The engine answered, and the answer could not be put into the note — the editor has moved on to
   * a different note, or to a different workspace altogether.
   *
   * Kept rather than dropped, and that is the whole difference between "your text is waiting in
   * that note" and a minute of model time thrown away in silence. The notification is the route
   * back to the note; this is what is there when the user arrives.
   */
  parkAi: (noteId: string, runId: string, markdown: string) => void;
  /** The run failed. Recorded rather than only toasted, because the toast is shown wherever the
   *  user is standing and the failure belongs to a note they may not be looking at. */
  failAi: (noteId: string, runId: string, error: string) => void;
  /** Forgets the run: its text landed, it was cancelled, or the user threw the parked answer away.
   *  Addressed by `runId` so a stale handler cannot delete a newer run's entry. */
  clearAi: (noteId: string, runId: string) => void;

  /**
   * Writes a new note into `bookId`.
   *
   * `null` means "wherever is sensible", not "nowhere": `resolveBook` picks the book the gallery is
   * showing, else the first one, and makes one if the workspace has none. Every note has a book —
   * see `db/note_queries.rs::create_note` — so the alternative to choosing one here would be a
   * dialog in front of the fastest action in the app.
   */
  createNote: (bookId: string | null, template?: NoteTemplate) => Promise<string | null>;
  deleteNote: (id: string) => Promise<void>;
  duplicateNote: (id: string) => Promise<string | null>;
  togglePinned: (id: string) => Promise<void>;
  moveNote: (id: string, bookId: string) => Promise<void>;
  /**
   * What a drop on a note does: file it into `bookId`, and place it next to `anchor` in that book.
   *
   * One action rather than a move followed by a reorder from the UI, because the two writes have to
   * agree — a note that changed book and was then ordered against the *old* book's list would land
   * somewhere nobody dropped it. `anchor` of `null` is "no particular place": appended, which is
   * what a drop across the middle of a book row means and what filing has always done.
   */
  dropNote: (
    id: string,
    bookId: string,
    anchor: { id: string; after: boolean } | null,
  ) => Promise<void>;

  createBook: (parentId: string | null, name: string) => Promise<string | null>;
  /** The book of `date`'s month inside `parentId` («Noviembre 2026»), made when missing — where a
   *  dated note is filed (`lib/notes/filing`). */
  monthBook: (parentId: string, date?: Date) => Promise<string | null>;
  /** The book of `date`'s day inside a month's book (`monthBook`), made when missing. */
  dayBook: (monthId: string, date?: Date) => Promise<string | null>;
  /** Moves the notes sitting directly in `bookId` into a book per month inside it, by when each was
   *  written. Answers with how many moved. */
  organizeBookByMonth: (bookId: string) => Promise<number>;
  renameBook: (id: string, name: string) => Promise<void>;
  setBookColor: (id: string, color: string) => Promise<void>;
  /** Puts a book — subtree and notes included — on every workspace's shelf, or takes it back off. */
  /** With `workspaces`, onto those shelves only — see `db::scope_shares`. */
  setBookScope: (id: string, global: boolean, workspaces?: string[] | null) => Promise<void>;
  /** «Reuniones»: meetings in this book (and books inside it) stay on this computer. */
  setBookLocalOnly: (id: string, localOnly: boolean) => Promise<void>;
  /** Moves a book and everything under it to another workspace. Not optimistic: the book leaves
   *  the visible set, so there is nothing to patch — the tree is reloaded instead. */
  moveBookToWorkspace: (id: string, workspaceId: string) => Promise<void>;
  moveBook: (id: string, parentId: string | null) => Promise<void>;
  /** The books' half of `dropNote`. Refuses, silently, to put a book inside its own subtree. */
  dropBook: (
    id: string,
    parentId: string | null,
    anchor: { id: string; after: boolean } | null,
  ) => Promise<void>;
  /** Deletes the book and its subbooks, and moves every note inside them to the trash. Confirm
   *  before calling — the message says how many notes are moving. */
  deleteBook: (id: string) => Promise<void>;

  openTrash: () => Promise<void>;
  closeTrash: () => void;
  /** Takes a note out of the trash — into its book, or the workspace's first one when that is gone. */
  restoreFromTrash: (id: string) => Promise<void>;
  /** Deletes one trashed note for good, history included. Confirm before calling. */
  purgeFromTrash: (id: string) => Promise<void>;
  /** Empties the trash this workspace sees, for good. Confirm before calling. */
  emptyTrash: () => Promise<void>;

  /**
   * A note's title just changed from `oldTitle` to `newTitle`: if other notes link to the old one,
   * ask — once, with the count — whether to point them at the new title, and do it in one write.
   *
   * Links resolve by title, so without this a rename breaks every `[[link]]` to the note in
   * silence. Called when the title field is left, not per keystroke: "Ret", "Retr", "Retro" are
   * not three renames.
   */
  offerLinkRewrite: (noteId: string, oldTitle: string, newTitle: string) => Promise<void>;

  /** Writes Markdown files in as notes of `bookId` (`null`: wherever `createNote` would put one).
   *  Answers with how many were created. */
  importMarkdown: (bookId: string | null, files: ImportedMarkdown[]) => Promise<number>;
  /** A whole vault (Obsidian) or export (Notion): a book named `name`, its folders as books inside
   *  it, each note filed where its file was. Resolves to the notes made. */
  importVault: (name: string, notes: (ImportedMarkdown & { folders: string[] })[]) => Promise<number>;
  /** Today's note — `YYYY-MM-DD` in the «Diario» book — opened, made first if there is none. */
  openDailyNote: () => Promise<void>;

  /** Saves a template from explicit content, so both callers — "save this note as a template" and
   *  "duplicate a built-in into mine" — go through one action rather than two shapes of the same
   *  write. */
  createTemplate: (
    name: string,
    description: string,
    icon: string,
    content: string,
    tags: string[],
  ) => Promise<void>;
  updateTemplate: (row: NoteTemplateRow) => Promise<void>;
  deleteTemplate: (id: string) => Promise<void>;
}

/** The pending autosave, if any. Outside the store: a timer is not state anything renders. */
let saveTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The write currently in progress, so a second `flush()` joins it instead of racing it.
 *
 * Outside the store for the same reason the timer is: nothing renders from it. It matters because
 * `flush` is called from four places — the debounce, `openNote`, `closeNote` and the view's
 * unmount — and two of them can easily fire in the same tick.
 */
let pendingFlush: Promise<void> | null = null;
/** The pending body search. Same reasoning. */
let searchTimer: ReturnType<typeof setTimeout> | undefined;
/** In-flight `setWorkspace`, so two mounts in the same tick don't both load the tree. */
let pendingLoad: { workspaceId: string; promise: Promise<void> } | null = null;
/**
 * The search whose answer is still welcome.
 *
 * A body search is a table scan behind a debounce, so a slow one can land after the user has typed
 * on and a *newer* one has already answered. Without this, that stale result would replace the
 * fresh one and the panel would show hits for a query nobody has on screen.
 */
let searchToken = 0;

/**
 * Everything on screen that belongs to the workspace being left.
 *
 * One definition rather than two literals, because `setWorkspace` has two ways out — it loads the
 * incoming workspace, or it empties the view because there is no incoming workspace — and a field
 * cleared in one path and forgotten in the other is exactly how the new workspace ends up wearing
 * the old one's state. Which is the bug this whole area exists to prevent.
 *
 * **`aiByNote` is deliberately absent, and its absence is the point.** Everything listed here is
 * dropped because it is what the outgoing workspace had on screen — but a generation still in
 * flight, or an answer that arrived while the user was reading something else, is not on screen and
 * does not belong to the screen. It belongs to the note it was started on. Clearing it by symmetry
 * with its neighbours would destroy the one piece of state that exists precisely to outlive the
 * view: the model would keep running with nothing left anywhere to receive it, its status-bar row
 * would lose the Stop button that is now the only one, and the Markdown it eventually produced
 * would be dropped while its notification still claimed the note had been written. Note ids are
 * UUIDs, so an entry carried across can never be picked up by a note in the incoming workspace —
 * and each one carries its own `workspaceId` anyway, which is what the editor checks before it
 * inserts anything.
 */
function clearedWorkspaceState(): Partial<NotesState> {
  return {
    notes: [],
    books: [],
    templates: [],
    activeId: null,
    draft: null,
    bodies: {},
    bodyOrder: [],
    openingId: null,
    savedAt: null,
    query: "",
    bodyHits: {},
    tagFilter: [],
    untaggedOnly: false,
    bookFilter: null,
    // Back to the defaults; the stored values arrive with the tree, when there is one.
    expanded: [],
    viewMode: "split",
    galleryView: "grid",
    sort: "manual",
    trashOpen: false,
    trash: null,
    fileVersions: {},
    fileConflict: null,
    fileError: "",
  };
}

/**
 * Stops any generation still writing into the notes named here.
 *
 * Deleting a note is a decision about the work as well as about the row. Dropping the `aiByNote`
 * entry on its own left the engine running against a document that could no longer receive a word
 * of it — tokens spent on nothing, and then a "note written" notification pointing at a note the
 * user had deleted. Cancelling sends the panel's own handler down its `isCancellation` branch, so
 * nothing is toasted and nothing is filed: the run simply stops, which is what deleting meant.
 */
function stopNoteAiRuns(runs: Record<string, NoteAiRun>, noteIds: Iterable<string>): void {
  for (const noteId of noteIds) {
    const run = runs[noteId];
    if (run?.status === "running") void useAiRunStore.getState().cancel(run.runId);
  }
}

/** What `flush` tells its caller — read off the draft, which is the only thing that knows. */
function openDraftResult(get: () => NotesState): FlushResult {
  return get().draft?.dirty ? "pending" : "saved";
}

/**
 * Moves the open draft into `parked` if it is still unsaved, for a caller about to replace it.
 *
 * Keyed by note id, so parking the same note twice keeps the newer copy. The draft itself is left
 * in place — the caller is about to overwrite it, and one that then fails (a create that errors)
 * keeps showing it; `drainParked` drops a parked copy whose note is open again, since the open one
 * is that copy or newer.
 */
function parkOpenDraft(get: () => NotesState, set: StoreApi<NotesState>["setState"]): void {
  const { draft, workspaceId, fileVersions, notes } = get();
  if (!draft?.dirty) return;
  const linked = isLinkedNote(notes.find((n) => n.id === draft.id));
  set((state) => ({
    parked: {
      ...state.parked,
      [draft.id]: {
        workspaceId,
        draft: { ...draft },
        version: linked ? (fileVersions[draft.id] ?? null) : null,
      },
    },
  }));
}

/** The parked copy of `id`, taken out of `parked` — the caller is making it the open draft. */
function takeParked(
  get: () => NotesState,
  set: StoreApi<NotesState>["setState"],
  id: string,
): ParkedNote | undefined {
  const entry = get().parked[id];
  if (!entry) return undefined;
  set((state) => {
    const parked = { ...state.parked };
    delete parked[id];
    return { parked };
  });
  return entry;
}

/** Reopens a draft parked in `workspaceId`, if nothing else is open and its note is still listed. */
function offerParked(get: () => NotesState, workspaceId: string): void {
  if (get().activeId !== null) return;
  const listed = new Set(get().notes.map((n) => n.id));
  const id = Object.keys(get().parked).find(
    (key) => get().parked[key].workspaceId === workspaceId && listed.has(key),
  );
  if (id) void get().openNote(id);
}

/**
 * Retries every parked draft once, quietly.
 *
 * Quietly because each one was toasted when its save first failed, and a backend that is still
 * failing would otherwise toast on every autosave of whatever is open now. A draft that lands is
 * dropped from `parked` and, when its workspace is the one on screen, folded into the list the way
 * `flush` folds the open note; one that fails again simply stays. A note deleted meanwhile
 * (`meta: null`) has nowhere to go, the same answer `flush` gives the open draft.
 */
async function drainParked(
  get: () => NotesState,
  set: StoreApi<NotesState>["setState"],
): Promise<void> {
  const drop = (id: string, entry: ParkedNote) =>
    set((state) => {
      // Only the copy this pass wrote: one parked again meanwhile is newer and still owed.
      if (state.parked[id] !== entry) return {};
      const parked = { ...state.parked };
      delete parked[id];
      return { parked };
    });
  for (const [id, entry] of Object.entries(get().parked)) {
    if (get().draft?.id === id) {
      drop(id, entry);
      continue;
    }
    try {
      const { draft } = entry;
      const answer = await notesSaveNote(
        id,
        draft.title,
        draft.content,
        serializeTags(draft.tags),
        entry.version,
        false,
      );
      if (get().parked[id] !== entry) continue;
      drop(id, entry);
      const meta = answer.meta;
      if (!meta || get().workspaceId !== entry.workspaceId) continue;
      const note = toNote(meta);
      const version = answer.version;
      set((state) => ({
        notes: withSavedMeta(state.notes, note),
        fileVersions: version ? { ...state.fileVersions, [id]: version } : state.fileVersions,
        ...cacheBody(state, id, draft.content),
      }));
    } catch {
      // Stays parked; the next flush, or reopening the note, is the retry.
    }
  }
}

/**
 * `notes` with a save's answer folded in — **only the fields a save owns.** `save_note` re-reads the
 * whole row, so its answer also carries `pinned` and `book_id` as they were when *it* ran — and a pin
 * or a drag issued while the write was in flight would be rolled back on screen while the database
 * kept it. Merging the five columns the save actually wrote leaves the optimistic ones alone.
 */
function withSavedMeta(notes: Note[], note: Note): Note[] {
  return notes.map((existing) =>
    existing.id === note.id
      ? {
          ...existing,
          title: note.title,
          excerpt: note.excerpt,
          tags: note.tags,
          word_count: note.word_count,
          updated_at: note.updated_at,
        }
      : existing,
  );
}

/** Stops the meeting recording into one of `noteIds`, if there is one. Read lazily: the meetings
 *  store files its notes through this one. */
async function stopRecordingInto(noteIds: string[]): Promise<void> {
  const { useMeetingsStore } = await import("./meetingsStore");
  const recording = useMeetingsStore.getState().status?.recording;
  if (recording && noteIds.includes(recording.noteId)) await useMeetingsStore.getState().stop(recording.meetingId);
}

export const useNotesStore = create<NotesState>((set, get) => ({
  workspaceId: null,
  loading: false,
  notes: [],
  books: [],
  templates: [],
  activeId: null,
  draft: null,
  bodies: {},
  bodyOrder: [],
  openingId: null,
  saving: false,
  savedAt: null,
  aiByNote: {},
  query: "",
  bodyHits: {},
  tagFilter: [],
  untaggedOnly: false,
  bookFilter: null,
  sort: "manual",
  expanded: [],
  viewMode: "split",
  galleryView: "grid",
  outlineOpen: false,
  trashOpen: false,
  trash: null,
  fileVersions: {},
  fileConflict: null,
  fileError: "",
  parked: {},

  setWorkspace: async (workspaceId) => {
    if (pendingLoad?.workspaceId === workspaceId) return pendingLoad.promise;
    if (get().workspaceId === workspaceId && !get().loading) return;

    // The outgoing workspace's unsaved draft, written before anything is dropped. A note is a
    // document: losing the last sentence to a workspace switch is data loss, not a stale cache.
    // When the write did not land the draft is parked under the workspace it belongs to rather than
    // cleared with the rest — the switch itself cannot be refused, see `parked`.
    if ((await get().flush()) === "pending") parkOpenDraft(get, set);

    // Any body search still pending against the *outgoing* workspace. Without both lines a
    // debounced search fires after the switch, reads the new `workspaceId` at call time, and scans
    // the wrong workspace for a query the user cleared — and `searchToken` would still match, so
    // the hits would be accepted.
    if (searchTimer) clearTimeout(searchTimer);
    searchToken++;

    // No workspace to load — what a deleted workspace leaves behind. The view empties rather than
    // keeping the notes of the one that is gone, and nothing is fetched.
    if (!workspaceId) {
      // Dropped along with the state it was going to fill. Leaving it would strand the workspace it
      // names: coming back to that same one is a `pendingLoad?.workspaceId === workspaceId` hit on
      // the first line above, which hands back a promise whose own guard now sees a different
      // `workspaceId` and writes nothing — an empty view that no further switch repairs.
      pendingLoad = null;
      set({ workspaceId: null, loading: false, ...clearedWorkspaceState() });
      return;
    }

    const promise = (async () => {
      // Cleared eagerly rather than on arrival, so a switch never shows the previous workspace's
      // notes under the new workspace's name.
      set({ workspaceId, loading: true, ...clearedWorkspaceState() });
      try {
        // In parallel with the tree rather than before it: five settings reads and one tree read
        // are independent, and serialising them would put four extra round trips in front of the
        // first paint.
        const [tree, expanded, viewMode, galleryView, sort, templatesSeeded] = await Promise.all([
          notesLoadTree(workspaceId),
          loadPref(expandedKey(workspaceId)),
          loadPref(viewKey(workspaceId)),
          loadPref(galleryViewKey(workspaceId)),
          loadPref(sortKey(workspaceId)),
          loadPref(templatesSeededKey(workspaceId)),
        ]);
        // The user may have switched again while all that was in flight.
        if (get().workspaceId !== workspaceId) return;
        set({
          notes: tree.notes.map(toNote),
          books: tree.books,
          templates: tree.templates.map(toTemplate),
          expanded: parseList(expanded),
          viewMode: (viewMode as NoteViewMode | null) ?? "split",
          galleryView: galleryView === "list" || galleryView === "graph" ? galleryView : "grid",
          sort: (sort as NoteSort | null) ?? "manual",
        });
        // A draft left here unsaved on the way out comes back as the open note, still dirty, so
        // the first thing on screen is the text the person was writing — and its autosave retries.
        offerParked(get, workspaceId);

        /**
         * The six shipped templates, written in as ordinary rows the first time this workspace is
         * ever opened — once, tracked by the flag above rather than by "the list is empty", so
         * deleting all six stays deleted instead of them reappearing on the next launch. From here
         * on a seeded template is a row like any other: `updateTemplate` and `deleteTemplate` work
         * on it exactly as they do on one the user wrote.
         *
         * Sequential rather than `Promise.all`: six calls, once, ever, isn't worth the concurrency,
         * and it keeps `sort_order` (assigned by the backend in insertion order) in the curated
         * order `BUILT_INS` lists rather than whatever order six racing writes happened to land in.
         */
        if (templatesSeeded !== "1") {
          const seeded: NoteTemplateRow[] = [];
          for (const template of builtInTemplates()) {
            try {
              seeded.push(
                await notesCreateTemplate(
                  workspaceId,
                  template.name,
                  template.description,
                  template.icon,
                  template.content,
                  serializeTags(template.tags),
                ),
              );
            } catch {
              // Silent, like the rest of this block's writes: a workspace that ends up with five
              // starters instead of six isn't worth a toast about, and the one failure mode here —
              // a broken database — is one every other action in this load is already reporting.
            }
          }
          await savePref(templatesSeededKey(workspaceId), "1");
          // The seed above wrote every built-in there is today, the later ones among them.
          for (const id of LATER_BUILT_INS) await savePref(templateAddedKey(workspaceId, id), "1");
          if (seeded.length > 0 && get().workspaceId === workspaceId) {
            set((state) => ({ templates: [...state.templates, ...seeded.map(toTemplate)] }));
          }
        } else {
          // A workspace seeded before a built-in existed gets it now, once — see `LATER_BUILT_INS`.
          for (const id of LATER_BUILT_INS) {
            if ((await loadPref(templateAddedKey(workspaceId, id))) === "1") continue;
            const template = builtInTemplates().find((candidate) => candidate.id === `builtin:${id}`);
            try {
              if (template) {
                const row = await notesCreateTemplate(workspaceId, template.name, template.description, template.icon, template.content, serializeTags(template.tags));
                if (get().workspaceId === workspaceId) set((state) => ({ templates: [...state.templates, toTemplate(row)] }));
              }
              await savePref(templateAddedKey(workspaceId, id), "1");
            } catch {
              // Tried again the next time the workspace opens.
            }
          }
        }
      } catch (error) {
        pushErrorToast(String(error));
      } finally {
        // Guarded on the workspace still being this one, the way `dbStore` does it. A switch made
        // while this load was in flight has its own load running: clearing the flag unconditionally
        // would report *that* one finished, and the view would draw the empty tree it has so far as
        // though it were the whole workspace.
        if (get().workspaceId === workspaceId) set({ loading: false });
      }
    })();

    pendingLoad = { workspaceId, promise };
    try {
      await promise;
    } finally {
      if (pendingLoad?.workspaceId === workspaceId) pendingLoad = null;
    }
  },

  refresh: async () => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    try {
      const tree = await notesLoadTree(workspaceId);
      set({
        notes: tree.notes.map(toNote),
        books: tree.books,
        templates: tree.templates.map(toTemplate),
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  // ---------- filters ----------

  setQuery: (query) => {
    set({ query });
    if (searchTimer) clearTimeout(searchTimer);
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      // One character matches most bodies in a workspace, which is a scan whose answer is noise.
      // The title/tag filter still runs — it is synchronous and reads what is already here.
      searchToken++;
      set({ bodyHits: {} });
      return;
    }
    const token = ++searchToken;
    searchTimer = setTimeout(() => {
      const { workspaceId } = get();
      if (!workspaceId) return;
      void notesSearch(workspaceId, trimmed)
        .then((hits) => {
          if (token !== searchToken) return;
          set({ bodyHits: Object.fromEntries(hits.map((hit) => [hit.id, hit])) });
        })
        // Silent: a failed body search leaves the title matches on screen, which is a degraded
        // answer rather than a broken one, and a toast per keystroke would be worse than the miss.
        .catch(() => {});
    }, SEARCH_DEBOUNCE_MS);
  },

  // Picking a tag drops "untagged", and vice versa below: the two are contradictory by definition,
  // and a filter pair that can be set to match nothing is a filter pair that will be.
  toggleTag: (tag) =>
    set((state) => ({
      untaggedOnly: false,
      tagFilter: state.tagFilter.includes(tag)
        ? state.tagFilter.filter((t) => t !== tag)
        : [...state.tagFilter, tag],
    })),

  toggleUntagged: () =>
    set((state) => ({ untaggedOnly: !state.untaggedOnly, tagFilter: [] })),

  clearTags: () => set({ tagFilter: [], untaggedOnly: false }),
  setBookFilter: (bookId) => set({ bookFilter: bookId }),

  setSort: (sort) => {
    const { workspaceId } = get();
    if (workspaceId) void savePref(sortKey(workspaceId), sort);
    set({ sort });
  },

  setViewMode: (mode) => {
    const { workspaceId } = get();
    if (workspaceId) void savePref(viewKey(workspaceId), mode);
    set({ viewMode: mode });
  },

  setGalleryView: (view) => {
    const { workspaceId } = get();
    if (workspaceId) void savePref(galleryViewKey(workspaceId), view);
    set({ galleryView: view });
  },

  toggleOutline: () => set((state) => ({ outlineOpen: !state.outlineOpen })),

  toggleBook: (bookId) => {
    const { workspaceId, expanded } = get();
    const next = expanded.includes(bookId)
      ? expanded.filter((id) => id !== bookId)
      : [...expanded, bookId];
    if (workspaceId) void savePref(expandedKey(workspaceId), JSON.stringify(next));
    set({ expanded: next });
  },

  expandBook: (bookId) => {
    const { workspaceId, expanded } = get();
    if (expanded.includes(bookId)) return;
    const next = [...expanded, bookId];
    if (workspaceId) void savePref(expandedKey(workspaceId), JSON.stringify(next));
    set({ expanded: next });
  },

  // ---------- the open note ----------

  openNote: async (id) => {
    if (get().trashOpen) set({ trashOpen: false });
    if (get().activeId === id) return;
    // The outgoing note first, and awaited: opening B before A's last sentence has been written
    // would race the two saves. Quietly, because a refused file write is asked about just below,
    // where the answer can still keep the note open.
    await get().flush({ interactive: false });
    if (!(await settledBeforeLeaving(get))) return;
    parkOpenDraft(get, set);

    // A draft parked unsaved is the newest text this note has, newer than the row and the file —
    // so it is what opens, still dirty, checked on save against the version it was typed over.
    const parkedCopy = takeParked(get, set, id);
    if (parkedCopy) {
      set((state) => ({
        activeId: id,
        draft: { ...parkedCopy.draft, dirty: true },
        savedAt: null,
        fileError: "",
        fileVersions: parkedCopy.version
          ? { ...state.fileVersions, [id]: parkedCopy.version }
          : state.fileVersions,
      }));
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => void get().flush(), AUTOSAVE_MS);
      return;
    }

    // A note that mirrors a file opens from the file, never from the cache: the working tree is
    // where its latest text is, and a body cached before a pull would reopen as it was.
    const linked = isLinkedNote(get().notes.find((n) => n.id === id));
    const cached = linked ? undefined : get().bodies[id];
    if (cached !== undefined) {
      set((state) => ({
        activeId: id,
        draft: draftFor(state.notes, id, cached),
        savedAt: null,
        fileError: "",
        bodyOrder: touch(state.bodyOrder, id),
      }));
      return;
    }

    set({ activeId: id, draft: null, openingId: id, savedAt: null, fileError: "" });
    try {
      let row: NoteRow | null;
      if (linked) {
        const sync = await notesPullFile(id);
        row = sync.row;
        if (get().activeId === id) {
          set((state) => ({
            fileVersions: { ...state.fileVersions, [id]: sync.version },
            fileError: sync.file_error,
          }));
        }
      } else {
        row = await notesGetNote(id);
      }
      // The user may have clicked on to a third note while this was in flight, or the note may
      // have been deleted from another window. Either way this answer is no longer the question.
      if (get().activeId !== id) return;
      if (!row) {
        set({ activeId: null, draft: null, notes: get().notes.filter((n) => n.id !== id) });
        return;
      }
      const opened = row;
      set((state) => ({
        draft: {
          id,
          title: opened.title,
          content: opened.content,
          tags: parseTags(opened.tags),
          dirty: false,
        },
        // A pull that changed the body also changed what the list shows of it.
        notes: linked ? withBodyMeta(state.notes, opened) : state.notes,
        ...cacheBody(state, id, opened.content),
      }));
    } catch (error) {
      pushErrorToast(String(error));
      set({ activeId: null, draft: null });
    } finally {
      if (get().openingId === id) set({ openingId: null });
    }
  },

  syncFromDisk: async (id) => {
    const { draft, activeId } = get();
    // Only the open note, and only while it is clean — see the action's comment.
    if (activeId !== id || !draft || draft.id !== id || draft.dirty) return;
    if (!isLinkedNote(get().notes.find((n) => n.id === id))) return;
    try {
      const sync = await notesPullFile(id);
      // Re-checked after the round trip: typing can have started, or the note changed, meanwhile.
      // Writing here then would be a reload over an edit.
      const open = get().draft;
      if (get().activeId !== id || !open || open.id !== id || open.dirty) return;
      set((state) => ({
        fileVersions: { ...state.fileVersions, [id]: sync.version },
        fileError: sync.file_error,
      }));
      const row = sync.row;
      if (!row || row.content === open.content) return;
      set((state) => ({
        draft: { ...open, content: row.content, dirty: false },
        notes: withBodyMeta(state.notes, row),
        ...cacheBody(state, id, row.content),
      }));
    } catch {
      // Silent: this runs off a watcher that fires for every file in the repository.
    }
  },

  resolveFileConflict: async (answer) => {
    const id = get().fileConflict;
    const draft = get().draft;
    if (!id || !draft || draft.id !== id) return;
    if (pendingFlush) await pendingFlush;
    if (answer === "overwrite") {
      set({ draft: { ...draft, dirty: true } });
      await get().flush({ force: true });
      return;
    }
    // "Reload from disk": the unsaved edit goes, on purpose — the file's copy wins. The row already
    // holds it (the row is saved before the file), so it is in the note's history from here on.
    try {
      set({ draft: { ...draft, dirty: false } });
      const sync = await notesPullFile(id);
      const current = get().draft;
      if (!sync.row || current?.id !== id) return;
      const row = sync.row;
      set((state) => ({
        draft: { ...current, content: row.content, dirty: false },
        notes: withBodyMeta(state.notes, row),
        fileVersions: { ...state.fileVersions, [id]: sync.version },
        fileError: sync.file_error,
        fileConflict: null,
        ...cacheBody(state, id, row.content),
      }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  reviewFileConflict: async () => {
    const id = get().fileConflict;
    if (id && get().activeId === id) await askFileConflict(get, id);
  },

  saveToRepo: async (id, projectId) => {
    // The file is written from the row, so the row has to hold what is on screen first.
    if (get().activeId === id) await get().flush();
    try {
      const saved = await notesSaveToRepo(id, projectId);
      const meta = saved.meta;
      if (!meta) return;
      set((state) => ({
        notes: state.notes.map((note) =>
          note.id === meta.id
            ? { ...note, origin_project_id: meta.origin_project_id, origin_path: meta.origin_path }
            : note,
        ),
        // What the next save of this note is checked against — the file was just written.
        fileVersions: { ...state.fileVersions, [meta.id]: saved.version },
      }));
      pushSuccessToast(translate("repoSync.saved", { path: meta.origin_path }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  unlinkFromRepo: async (id) => {
    try {
      const meta = await notesUnlinkFile(id);
      if (!meta) return;
      set((state) => {
        const fileVersions = { ...state.fileVersions };
        delete fileVersions[id];
        return {
          notes: state.notes.map((note) =>
            note.id === id ? { ...note, origin_project_id: "", origin_path: "" } : note,
          ),
          fileVersions,
          fileConflict: state.fileConflict === id ? null : state.fileConflict,
          fileError: state.activeId === id ? "" : state.fileError,
        };
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  noteChangedElsewhere: async (noteId) => {
    const before = noteId ? get().bodies[noteId] : undefined;
    await get().refresh();
    if (!noteId) return;
    if (get().activeId !== noteId) {
      // A cached body would reopen as it was before the change.
      set((state) => {
        const bodies = { ...state.bodies };
        delete bodies[noteId];
        return { bodies, bodyOrder: state.bodyOrder.filter((id) => id !== noteId) };
      });
      return;
    }
    // Through the file for a note that mirrors one: the flow wrote the file as well, and the version
    // this window holds for it is now the one before — the next save would be refused over a
    // change that was never anybody else's.
    let fetched: NoteRow | null;
    if (isLinkedNote(get().notes.find((n) => n.id === noteId))) {
      const sync = await notesPullFile(noteId).catch(() => null);
      fetched = sync?.row ?? null;
      if (sync && get().activeId === noteId) {
        set((state) => ({ fileVersions: { ...state.fileVersions, [noteId]: sync.version } }));
      }
    } else {
      fetched = await notesGetNote(noteId).catch(() => null);
    }
    const row = fetched;
    const draft = get().draft;
    if (!row || !draft || get().activeId !== noteId) return;
    if (!draft.dirty) {
      set((state) => ({
        draft: { ...draft, title: row.title, content: row.content, tags: parseTags(row.tags) },
        ...cacheBody(state, noteId, row.content),
      }));
      return;
    }
    const base = (before ?? "").trimEnd();
    const added = before !== undefined && row.content.startsWith(base) ? row.content.slice(base.length) : "";
    set((state) => ({
      draft: added ? { ...draft, content: draft.content.trimEnd() + added } : draft,
      ...cacheBody(state, noteId, row.content),
    }));
  },

  closeNote: async () => {
    await get().flush({ interactive: false });
    if (!(await settledBeforeLeaving(get))) return;
    parkOpenDraft(get, set);
    set({ activeId: null, draft: null, savedAt: null, fileError: "" });
  },

  editDraft: (patch) => {
    const { draft } = get();
    if (!draft) return;
    set({ draft: { ...draft, ...patch, dirty: true } });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void get().flush(), AUTOSAVE_MS);
  },

  flush: async (options = {}) => {
    const { interactive = true, force = false } = options;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
    }
    // A second caller joins the write already under way rather than starting a parallel one. Two
    // concurrent `notes_save_note` calls for the same row would be a last-writer-wins race over
    // the same content, and the loop below already guarantees the newest draft is the one that
    // ends up written — so joining is both safer and less work. The joiner reads the outcome off
    // the draft like the caller that started it does, so both are told the same thing.
    if (pendingFlush) {
      await pendingFlush;
      return openDraftResult(get);
    }

    // Set when this run is the one that found the file moved — asked about once it is over.
    let refused: string | null = null;
    const run = (async () => {
      // Parked drafts first: each is older than anything the editor holds now, so writing them
      // after the open draft could put an older copy of the same note back over a newer one.
      // Skipped outright when there are none, so the open draft is still read in the same tick
      // `flush` was called in, as it always has been.
      if (Object.keys(get().parked).length > 0) await drainParked(get, set);

      // **A loop, not a single write, and this is the whole point of the function.**
      //
      // Every caller that awaits `flush()` goes on to *replace* the draft — `openNote` swaps in
      // the next note's, `setWorkspace` clears it. A keystroke landing during the round trip
      // re-dirties the draft behind the await, so a single-shot flush would resolve, the caller
      // would drop that edit, and it would never have reached SQLite. One extra pass costs a
      // round trip nobody waits on; not having it loses the last thing the user typed.
      for (let pass = 0; pass < MAX_FLUSH_PASSES; pass++) {
        const draft = get().draft;
        if (!draft?.dirty) return;

        // Marked clean *before* the await, so a keystroke arriving mid-save sets it again and the
        // next pass picks that up. Clearing it afterwards would swallow exactly that edit.
        set({ draft: { ...draft, dirty: false }, saving: true });
        try {
          const linked = isLinkedNote(get().notes.find((n) => n.id === draft.id));
          const answer = await notesSaveNote(
            draft.id,
            draft.title,
            draft.content,
            serializeTags(draft.tags),
            linked ? (get().fileVersions[draft.id] ?? null) : null,
            // Only on the first pass: an edit typed while the overwrite was in flight is saved
            // over the file it just wrote, checked like any other.
            force && pass === 0,
          );
          if (answer.version) {
            const version = answer.version;
            set((state) => ({
              fileVersions: { ...state.fileVersions, [draft.id]: version },
              fileConflict: state.fileConflict === draft.id ? null : state.fileConflict,
            }));
          }
          const saved = answer.meta;
          if (!saved) {
            // Deleted from elsewhere while it was being edited. The editor closes rather than
            // re-creating a row the user removed.
            set((state) => ({
              notes: state.notes.filter((n) => n.id !== draft.id),
              activeId: state.activeId === draft.id ? null : state.activeId,
              draft: state.draft?.id === draft.id ? null : state.draft,
            }));
            return;
          }
          const note = toNote(saved);
          set((state) => ({
            notes: withSavedMeta(state.notes, note),
            savedAt: note.updated_at,
            ...cacheBody(state, draft.id, draft.content),
          }));
        } catch (error) {
          // Put back, so the next debounce or the next close tries again rather than losing the
          // edit — but only if the note that failed is still the one open. Marking `state.draft`
          // blindly would flag a *different* note as unsaved when the user had already moved on,
          // and the next flush would rewrite a note nobody edited.
          set((state) =>
            state.draft?.id === draft.id ? { draft: { ...state.draft, dirty: true } } : {},
          );
          if (isChangedOnDisk(error)) {
            // The note's file moved under it — a pull, another editor. The row is saved (it is
            // written before the file); the file is not, and that is the person's call. Asked once:
            // until it is answered, later saves stay quiet about the same conflict.
            if (get().fileConflict !== draft.id) refused = draft.id;
            set({ fileConflict: draft.id });
            return;
          }
          pushErrorToast(String(error));
          // Not retried in this loop: a failing backend would spin here, and the user has been
          // told. The next debounce or the next close is the retry.
          return;
        } finally {
          set({ saving: false });
        }
      }
    })();

    pendingFlush = run;
    try {
      await run;
    } finally {
      if (pendingFlush === run) pendingFlush = null;
    }
    // Outside the write, so the answer's own save ("overwrite") is not waiting on this one. Not
    // awaited: the debounce that got here has nobody waiting on it. Leaving the note — the one
    // caller that must wait for the answer — flushes quietly and asks through `settledBeforeLeaving`.
    if (refused && interactive) void askFileConflict(get, refused);
    return openDraftResult(get);
  },

  // ---------- the AI writes ----------

  beginAi: (noteId, runId, workspaceId) => {
    const state = get();
    // Nothing may start against a workspace this store has already left. Cheap, and it is the half
    // of the guard that can be checked synchronously — the other half, the one that matters, is on
    // the way back in, where the answer has to prove it is still landing where it started.
    if (state.workspaceId !== workspaceId) return false;
    if (state.aiByNote[noteId]?.status === "running") return false;
    set({
      aiByNote: {
        ...state.aiByNote,
        // A settled entry for this note — a failure the user has read, an answer they discarded —
        // is replaced rather than protected: they asked for a new one, on this note, just now.
        [noteId]: { runId, workspaceId, startedAt: Date.now(), status: "running" as const },
      },
    });
    return true;
  },

  parkAi: (noteId, runId, markdown) =>
    set((state) =>
      // Addressed by id, and only while this run is still the one that owns the note's slot. A
      // second generation started on the same note while this one was in flight has taken it over,
      // and overwriting it would replace the answer the user is waiting on with a stale one.
      state.aiByNote[noteId]?.runId !== runId
        ? {}
        : {
            aiByNote: {
              ...state.aiByNote,
              [noteId]: {
                ...state.aiByNote[noteId],
                status: "ready" as const,
                markdown,
                error: undefined,
              },
            },
          },
    ),

  failAi: (noteId, runId, error) =>
    set((state) =>
      state.aiByNote[noteId]?.runId !== runId
        ? {}
        : {
            aiByNote: {
              ...state.aiByNote,
              [noteId]: {
                ...state.aiByNote[noteId],
                status: "failed" as const,
                markdown: undefined,
                error,
              },
            },
          },
    ),

  clearAi: (noteId, runId) =>
    set((state) => {
      if (state.aiByNote[noteId]?.runId !== runId) return {};
      const { [noteId]: _done, ...aiByNote } = state.aiByNote;
      return { aiByNote };
    }),

  // ---------- notes ----------

  createNote: async (bookId, template) => {
    const { workspaceId } = get();
    if (!workspaceId) return null;
    // Parked when it did not land: the new note takes the editor either way.
    if ((await get().flush()) === "pending") parkOpenDraft(get, set);
    const title = template ? template.name : translate("notes.untitled");
    const content = template?.content ?? "";
    const tags = template?.tags ?? [];
    try {
      const book = bookId ?? (await resolveBook(get, translate("notes.defaultBook")));
      if (!book) return null;
      const row = await notesCreateNote(workspaceId, book, title, content, serializeTags(tags));
      const note = toNote(row);
      set((state) => ({
        notes: [note, ...state.notes],
        activeId: note.id,
        draft: { id: note.id, title, content, tags: note.tags, dirty: false },
        savedAt: note.updated_at,
        trashOpen: false,
        ...cacheBody(state, note.id, content),
      }));
      // A note created into a closed book must be visible, or the button appears to do nothing
      // at all — which, with books closed by default, is now the ordinary case rather than a
      // corner of it.
      get().expandBook(book);
      return note.id;
    } catch (error) {
      pushErrorToast(String(error));
      return null;
    }
  },

  deleteNote: async (id) => {
    stopNoteAiRuns(get().aiByNote, [id]);
    // A meeting recording into it stops first, kept like any stopped one: left running, it would
    // go on recording into a note in the trash, and its bar would open a note that is not there.
    await stopRecordingInto([id]);
    try {
      // Into the trash, history and all — see `note_queries::trash_note`. Which is why there is no
      // confirmation in front of this any more: it is undone from the trash.
      await notesDeleteNote(id);
      set((state) => {
        const bodies = { ...state.bodies };
        delete bodies[id];
        // The one place an `aiByNote` entry is dropped without its run having settled: there is no
        // longer a note to insert into, so a parked answer could never be offered again and a
        // running one has nowhere to land. The run itself was stopped above — see
        // `stopNoteAiRuns` — because leaving it going is not a neutral choice.
        const aiByNote = { ...state.aiByNote };
        delete aiByNote[id];
        // A parked copy goes with the note, for the reason the draft below does.
        const parked = { ...state.parked };
        delete parked[id];
        return {
          parked,
          notes: state.notes.filter((n) => n.id !== id),
          bodies,
          aiByNote,
          bodyOrder: state.bodyOrder.filter((bodyId) => bodyId !== id),
          activeId: state.activeId === id ? null : state.activeId,
          // Dropped without flushing: the row is in the trash, where a write cannot reach it, and
          // an edit arriving after the delete is not one the user meant to keep.
          draft: state.draft?.id === id ? null : state.draft,
          // Stale the moment a note arrives in it; read again when it is next opened.
          trash: null,
        };
      });
      useToastStore.getState().pushToast(translate("notes.movedToTrash"), "info");
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  duplicateNote: async (id) => {
    // The copy is made from the row, so any unsaved edit has to be in it first.
    if (get().draft?.id === id) await get().flush();
    const source = get().notes.find((n) => n.id === id);
    if (!source) return null;
    try {
      const row = await notesDuplicateNote(
        id,
        translate("notes.copyOf", { name: source.title || translate("notes.untitled") }),
      );
      if (!row) return null;
      const note = toNote(row);
      set((state) => ({ notes: [note, ...state.notes] }));
      // **Placed next to the original, not at the end of the book.** `duplicate_note` appends,
      // which under the hand-made order puts the copy at the bottom of a list that may be long and
      // a book that may be shut — so the one action whose whole point is "another one of these"
      // was the one action with nothing to show for it. Best-effort and silent: a copy that exists
      // but sits in the wrong place is not worth a toast, and the row is there either way.
      void placeAfter(get, set, note, source);
      if (note.book_id) get().expandBook(note.book_id);
      return note.id;
    } catch (error) {
      pushErrorToast(String(error));
      return null;
    }
  },

  togglePinned: async (id) => {
    const note = get().notes.find((n) => n.id === id);
    if (!note) return;
    const pinned = !note.pinned;
    // Optimistic: a pin is one boolean and the row is on screen under the cursor, so waiting a
    // round trip to redraw the icon is the only thing the user would notice.
    set((state) => ({
      notes: state.notes.map((n) => (n.id === id ? { ...n, pinned } : n)),
    }));
    try {
      await notesSetPinned(id, pinned);
    } catch (error) {
      set((state) => ({
        notes: state.notes.map((n) => (n.id === id ? { ...n, pinned: !pinned } : n)),
      }));
      pushErrorToast(String(error));
    }
  },

  moveNote: async (id, bookId) => {
    try {
      const row = await notesMoveNote(id, bookId);
      if (!row) {
        set((state) => ({ notes: state.notes.filter((n) => n.id !== id) }));
        return;
      }
      const note = toNote(row);
      set((state) => ({ notes: state.notes.map((n) => (n.id === id ? note : n)) }));
      get().expandBook(bookId);
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  dropNote: async (id, bookId, anchor) => {
    const state = get();
    const moving = state.notes.find((n) => n.id === id);
    // Dropped on its own edge: the gesture has an obvious meaning and it is "nothing". Guarded
    // here rather than in the caller so no drop path can miss it — the note is about to be pulled
    // out of `siblings`, and an anchor that went with it would silently become "append".
    if (!moving || anchor?.id === id) return;
    const changedBook = moving.book_id !== bookId;

    /**
     * **A drop with no anchor is a move, and must not renumber anything.**
     *
     * This is the difference between "put it in that book" and "put it there", and conflating them
     * loses data. The renumbering below writes the destination's whole list from the order that is
     * *on screen* — which is only the user's arrangement while the sort is `manual`. Run it for a
     * filing drop made while sorting by title, and the book's hand-made order is overwritten with
     * an alphabetical one, silently, with the view still showing titles so nothing appears to
     * happen at all. `move_note` already appends the arriving note correctly and touches no
     * sibling, so filing has nothing to gain from the reorder and everything to lose.
     *
     * And a filing drop onto the book a note is already in is simply nothing — the old
     * `fromBookId === target` guard, restored where no drop path can miss it.
     */
    if (!anchor) {
      if (changedBook) await get().moveNote(id, bookId);
      return;
    }

    /**
     * The destination book's whole list, **unfiltered and in the order it is shown right now**.
     *
     * Unfiltered because a search hides rows without moving them: reordering the four notes a
     * query left on screen must not renumber the book as if the other thirty had gone away. In
     * today's order rather than in `sort_order`, because the user may be looking at the list by
     * title or by length — and what they mean by dropping here is "put it there, in *this* list".
     * Writing the positions from what they saw is what makes the switch to `manual` below keep the
     * arrangement they were looking at, with the one note moved. That is only defensible because
     * an anchored drop is an explicit request for a position; see the guard above for why the
     * unanchored one is not.
     */
    const current = filterNotes(state.notes, {
      query: "",
      bodyHits: {},
      tagFilter: [],
      bookId,
      sort: state.sort,
    });
    const siblings = current.filter((n) => n.id !== id);

    const at = siblings.findIndex((n) => n.id === anchor.id);
    const insertAt = at < 0 ? siblings.length : anchor.after ? at + 1 : at;
    const next = [...siblings.slice(0, insertAt), moving, ...siblings.slice(insertAt)];
    const positions = new Map(next.map((note, index) => [note.id, index]));

    // Nothing to write: dropped back where it already was. Compared against the *result* rather
    // than against the target, because "before the note below me" and "after the note above me"
    // are both ways of spelling the place a note is already in.
    if (!changedBook && next.every((note, index) => current[index]?.id === note.id)) return;

    // Optimistic and in one `set`, so the row never blinks through an intermediate list — the
    // reason `remoteStore.dropHost` does the same. Only `sort_order` and `book_id` are touched, so
    // a save in flight for any of these notes still folds its own five columns back in afterwards.
    set({
      notes: state.notes.map((note) => {
        const position = positions.get(note.id);
        if (position === undefined) return note;
        if (note.id === id) return { ...note, book_id: bookId, sort_order: position };
        return note.sort_order === position ? note : { ...note, sort_order: position };
      }),
    });
    // An arrangement that isn't the ordering on screen is an arrangement nobody can see. Reached
    // only from the anchored path, because filing a note into a book is not a request to stop
    // sorting by title.
    if (state.sort !== "manual") get().setSort("manual");
    get().expandBook(bookId);

    try {
      // The move first: `notes_reorder_notes` writes positions, and the other order would leave a
      // window in which the note is numbered against a book it has not joined yet.
      if (changedBook) {
        const row = await notesMoveNote(id, bookId);
        if (!row) {
          // Deleted from another window while it was being dragged.
          set((current) => ({ notes: current.notes.filter((n) => n.id !== id) }));
          return;
        }
      }
      await notesReorderNotes(next.map((note) => note.id));
    } catch (error) {
      pushErrorToast(String(error));
      // The optimistic list is now a guess about a write that failed. Re-read rather than unwound:
      // the drop touched every sibling's position, and the database is the shorter way back.
      void get().refresh();
    }
  },

  // ---------- books ----------

  createBook: async (parentId, name) => {
    const { workspaceId } = get();
    if (!workspaceId) return null;
    try {
      const row = await notesCreateBook(workspaceId, parentId, name, "");
      set((state) => ({ books: [...state.books, row] }));
      if (parentId) get().expandBook(parentId);
      return row.id;
    } catch (error) {
      pushErrorToast(String(error));
      return null;
    }
  },

  monthBook: async (parentId, date = new Date()) => {
    const existing = findMonthBook(get().books, parentId, date);
    if (existing) return existing.id;
    return get().createBook(parentId, monthBookName(date, filingLanguage()));
  },

  dayBook: async (monthId, date = new Date()) => {
    const existing = findDayBook(get().books, monthId, date);
    if (existing) return existing.id;
    return get().createBook(monthId, dayBookName(date, filingLanguage()));
  },

  organizeBookByMonth: async (bookId) => {
    await get().flush();
    let moved = 0;
    for (const group of monthGroups(get().notes, bookId, filingLanguage())) {
      const book = await get().monthBook(bookId, group.date);
      if (!book) break;
      for (const noteId of group.noteIds) {
        await get().moveNote(noteId, book);
        moved += 1;
      }
    }
    return moved;
  },

  renameBook: async (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const previous = get().books;
    set({ books: previous.map((f) => (f.id === id ? { ...f, name: trimmed } : f)) });
    try {
      await notesRenameBook(id, trimmed);
    } catch (error) {
      set({ books: previous });
      pushErrorToast(String(error));
    }
  },

  setBookColor: async (id, color) => {
    const previous = get().books;
    set({ books: previous.map((f) => (f.id === id ? { ...f, color } : f)) });
    try {
      await notesSetBookColor(id, color);
    } catch (error) {
      set({ books: previous });
      pushErrorToast(String(error));
    }
  },

  setBookLocalOnly: async (id, localOnly) => {
    const previous = get().books;
    set({ books: previous.map((book) => (book.id === id ? { ...book, local_only: localOnly } : book)) });
    try {
      const { meetingsSetBookLocalOnly } = await import("../lib/tauri/meetingsCommands");
      await meetingsSetBookLocalOnly(id, localOnly);
    } catch (error) {
      set({ books: previous });
      pushErrorToast(String(error));
    }
  },

  setBookScope: async (id, global, workspaces = null) => {
    const previousBooks = get().books;
    const previousNotes = get().notes;
    // The whole subtree, and the notes in it — the same reach `set_book_scope` has in SQL. A
    // half-patched tree would show a global book with workspace-only children for as long as the
    // round trip takes, which is exactly the state the backend goes out of its way to prevent.
    const subtree = descendantIds(previousBooks, id);
    const home = previousBooks.find((book) => book.id === id)?.workspace_id ?? "";
    const scope = scopeAfter(global, workspaces, home);
    set({
      books: previousBooks.map((book) => (subtree.has(book.id) ? { ...book, scope } : book)),
      notes: previousNotes.map((note) =>
        note.book_id && subtree.has(note.book_id) ? { ...note, scope } : note,
      ),
    });
    try {
      await notesSetBookScope(id, global, workspaces);
    } catch (error) {
      set({ books: previousBooks, notes: previousNotes });
      pushErrorToast(String(error));
    }
  },

  moveBookToWorkspace: async (id, workspaceId) => {
    // Whatever is being typed goes to disk first: the note may be inside the book that is about to
    // leave this workspace, and `refresh` would drop the draft on the floor.
    await get().flush();
    try {
      await notesMoveBookToWorkspace(id, workspaceId);
      await get().refresh();
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  moveBook: async (id, parentId) => {
    try {
      const moved = await notesMoveBook(id, parentId);
      // `false` is the backend refusing to put a book inside its own subtree. Silent: the drag
      // simply doesn't land, which is what a rejected drop looks like everywhere else.
      if (!moved) return;
      set((state) => ({
        books: state.books.map((f) => (f.id === id ? { ...f, parent_id: parentId } : f)),
      }));
      if (parentId) get().expandBook(parentId);
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  dropBook: async (id, parentId, anchor) => {
    const state = get();
    const moving = state.books.find((f) => f.id === id);
    if (!moving || anchor?.id === id) return;
    // A book inside its own subtree is a ring of rows that is unreachable from the root — the
    // backend refuses it too (`move_book` returns false), but refusing here means the drop simply
    // doesn't land instead of landing and being taken back.
    if (parentId && descendantIds(state.books, id).has(parentId)) return;
    const changedParent = moving.parent_id !== parentId;

    // A drop with no anchor is a move — and onto the parent it already has, it is nothing. Same
    // reasoning as `dropNote`'s: `move_book` appends the arriving book and touches no sibling, so
    // renumbering the destination would be a rewrite nobody asked for.
    if (!anchor) {
      if (changedParent) await get().moveBook(id, parentId);
      return;
    }

    // The destination's children in the order the tree draws them — `buildBookTree`'s ordering,
    // which is the only one books have.
    const current = state.books
      .filter((f) => f.parent_id === parentId)
      .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
    const siblings = current.filter((f) => f.id !== id);

    const at = siblings.findIndex((f) => f.id === anchor.id);
    const insertAt = at < 0 ? siblings.length : anchor.after ? at + 1 : at;
    const next = [...siblings.slice(0, insertAt), moving, ...siblings.slice(insertAt)];
    const positions = new Map(next.map((book, index) => [book.id, index]));

    if (!changedParent && next.every((book, index) => current[index]?.id === book.id)) return;

    set({
      books: state.books.map((book) => {
        const position = positions.get(book.id);
        if (position === undefined) return book;
        if (book.id === id) return { ...book, parent_id: parentId, sort_order: position };
        return book.sort_order === position ? book : { ...book, sort_order: position };
      }),
    });
    if (parentId) get().expandBook(parentId);

    try {
      if (changedParent) {
        // `false` is the backend refusing the same cycle the guard above catches. Reaching it means
        // this window's `books` disagreed with the database, so re-read rather than argue.
        if (!(await notesMoveBook(id, parentId))) {
          void get().refresh();
          return;
        }
      }
      await notesReorderBooks(next.map((book) => book.id));
    } catch (error) {
      pushErrorToast(String(error));
      void get().refresh();
    }
  },

  deleteBook: async (id) => {
    // Read before the delete: afterwards the rows are gone and there is no way to ask which books
    // were under this one.
    const doomed = descendantIds(get().books, id);
    // And the notes inside them, read now for the same reason — `refresh` below is what drops the
    // rows, and by then nothing can say which notes the book held. This is the *other* way a note
    // stops existing, so it needs `deleteNote`'s line as well: an `aiByNote` entry is offered by
    // opening the note it belongs to, so one whose note has been deleted can never be offered
    // again and would sit in the map for the rest of the session.
    const doomedNotes = get().notes.filter(
      (note) => note.book_id !== null && doomed.has(note.book_id),
    );
    stopNoteAiRuns(get().aiByNote, doomedNotes.map((note) => note.id));
    await stopRecordingInto(doomedNotes.map((note) => note.id));
    try {
      await notesDeleteBook(id);
      // Everything written inside goes to the trash with it. Re-read rather than patched locally,
      // because working out which notes were in which descendant book is exactly what the query
      // just did.
      await get().refresh();
      set((state) => {
        const aiByNote = { ...state.aiByNote };
        for (const note of doomedNotes) delete aiByNote[note.id];
        return {
          // The gallery may have been standing inside the book that just went, or inside one of its
          // subbooks. Either way it is now looking at a shelf that no longer has that book on it.
          bookFilter: state.bookFilter && doomed.has(state.bookFilter) ? null : state.bookFilter,
          // And the editor may have had one of the deleted notes open. `refresh` has already
          // dropped it from `notes`; this drops the draft that would otherwise be written back on
          // the next debounce and re-create a note the user deleted.
          activeId: state.notes.some((note) => note.id === state.activeId) ? state.activeId : null,
          draft: state.notes.some((note) => note.id === state.draft?.id) ? state.draft : null,
          aiByNote,
          trash: null,
        };
      });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  // ---------- trash ----------

  openTrash: async () => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    // The open note is closed rather than left behind the trash: its draft is written first, the
    // same as every other way of leaving a note.
    if (get().activeId !== null) await get().closeNote();
    set({ trashOpen: true });
    try {
      const trash = await notesListTrash(workspaceId);
      if (get().workspaceId === workspaceId) set({ trash });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  closeTrash: () => set({ trashOpen: false }),

  restoreFromTrash: async (id) => {
    const { workspaceId } = get();
    try {
      const row = await notesRestoreNote(id, translate("notes.restoredBook"));
      set((state) => ({ trash: state.trash?.filter((entry) => entry.id !== id) ?? null }));
      if (!row) return;
      // The tree, not just the row: a note whose book was deleted may have been given a new one.
      if (get().workspaceId === workspaceId) await get().refresh();
      if (row.book_id) get().expandBook(row.book_id);
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  purgeFromTrash: async (id) => {
    try {
      await notesPurgeNote(id);
      set((state) => ({ trash: state.trash?.filter((entry) => entry.id !== id) ?? null }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  emptyTrash: async () => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    try {
      await notesEmptyTrash(workspaceId);
      if (get().workspaceId === workspaceId) set({ trash: [] });
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  // ---------- renaming ----------

  offerLinkRewrite: async (noteId, oldTitle, newTitle) => {
    const workspaceId = get().workspaceId;
    const before = oldTitle.trim();
    const after = newTitle.trim();
    if (!workspaceId || !before || !after || before === after) return;
    // A title a link cannot carry is not offered: `]]` would close the link and `|` start its label.
    if (after.includes("]]") || after.includes("|")) return;
    // Another note still answers to the old title, so the links still resolve — to that note. Pointing
    // them at this one would change what they mean rather than repair them.
    if (get().notes.some((note) => note.id !== noteId && foldTitle(note.title) === foldTitle(before))) return;
    try {
      const count = await notesCountLinks(workspaceId, before, noteId);
      if (count === 0) return;
      const ok = await confirmAction(
        translate("notes.rewriteLinksConfirm", { count, from: before, to: after }),
        false,
        translate("notes.rewriteLinks"),
      );
      if (!ok || get().workspaceId !== workspaceId) return;
      const rows = await notesRewriteLinks(workspaceId, before, after, noteId);
      const changed = new Map(rows.map((row) => [row.id, toNote(row)]));
      set((state) => {
        // Their bodies changed under the cache: dropped, so the next open reads the new text.
        const bodies = { ...state.bodies };
        for (const id of changed.keys()) delete bodies[id];
        return {
          notes: state.notes.map((note) => changed.get(note.id) ?? note),
          bodies,
          bodyOrder: state.bodyOrder.filter((id) => !changed.has(id)),
        };
      });
      useToastStore
        .getState()
        .pushToast(translate("notes.linksRewritten", { count: rows.length }), "success");
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  // ---------- import ----------

  importMarkdown: async (bookId, files) => {
    const { workspaceId } = get();
    if (!workspaceId || files.length === 0) return 0;
    await get().flush();
    const book = bookId ?? (await resolveBook(get, translate("notes.defaultBook")));
    if (!book) return 0;
    const created: Note[] = [];
    // One at a time: the backend appends each note to its book, and racing writes would leave the
    // order to whichever landed first rather than the order the files were picked in.
    for (const file of files) {
      try {
        const row = await notesCreateNote(
          workspaceId,
          book,
          file.title,
          file.content,
          serializeTags(file.tags),
        );
        created.push(toNote(row));
      } catch (error) {
        pushErrorToast(String(error));
      }
    }
    if (created.length > 0 && get().workspaceId === workspaceId) {
      set((state) => ({ notes: [...created, ...state.notes] }));
      get().expandBook(book);
    }
    return created.length;
  },

  importVault: async (name, files) => {
    const { workspaceId } = get();
    if (!workspaceId || files.length === 0) return 0;
    await get().flush();
    const root = await get().createBook(null, name.trim() || translate("notes.importedVault"));
    if (!root) return 0;
    // One book per folder path, made the first time a note needs it.
    const bookOf = new Map<string, string>([["", root]]);
    const ensure = async (folders: string[]): Promise<string | null> => {
      let parent = root;
      for (let depth = 1; depth <= folders.length; depth++) {
        const key = folders.slice(0, depth).join("/");
        const known = bookOf.get(key);
        if (known) {
          parent = known;
          continue;
        }
        const made = await get().createBook(parent, folders[depth - 1]);
        if (!made) return null;
        bookOf.set(key, made);
        parent = made;
      }
      return parent;
    };
    const created: Note[] = [];
    for (const file of files) {
      const book = await ensure(file.folders);
      if (!book) continue;
      try {
        const row = await notesCreateNote(workspaceId, book, file.title, file.content, serializeTags(file.tags));
        created.push(toNote(row));
      } catch (error) {
        pushErrorToast(String(error));
      }
    }
    if (created.length > 0 && get().workspaceId === workspaceId) {
      set((state) => ({ notes: [...created, ...state.notes] }));
      get().expandBook(root);
    }
    return created.length;
  },

  openDailyNote: async () => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    await get().flush();
    const now = new Date();
    const title = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const existing = get().notes.find((note) => note.title.trim() === title);
    if (existing) {
      await get().openNote(existing.id);
      return;
    }
    const bookName = translate("notes.dailyBook");
    const journal =
      get().books.find((candidate) => !candidate.parent_id && candidate.name.trim().toLowerCase() === bookName.toLowerCase())?.id ??
      (await get().createBook(null, bookName));
    // Filed by month inside it, so a year of days is twelve books and not one list.
    const book = journal && ((await get().monthBook(journal, now)) ?? journal);
    if (!book) return;
    try {
      const weekday = now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
      const row = await notesCreateNote(workspaceId, book, title, `# ${weekday}\n\n`, serializeTags([translate("notes.dailyTag")]));
      const note = toNote(row);
      set((state) => ({ notes: [note, ...state.notes] }));
      get().expandBook(book);
      await get().openNote(note.id);
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  // ---------- templates ----------

  createTemplate: async (name, description, icon, content, tags) => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    try {
      const row = await notesCreateTemplate(
        workspaceId,
        name,
        description,
        icon,
        content,
        serializeTags(tags),
      );
      set((state) => ({ templates: [...state.templates, toTemplate(row)] }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  updateTemplate: async (row) => {
    try {
      await notesUpdateTemplate(row);
      set((state) => ({
        templates: state.templates.map((t) => (t.id === row.id ? toTemplate(row) : t)),
      }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },

  deleteTemplate: async (id) => {
    try {
      await notesDeleteTemplate(id);
      set((state) => ({ templates: state.templates.filter((t) => t.id !== id) }));
    } catch (error) {
      pushErrorToast(String(error));
    }
  },
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The book a new note goes into when the caller didn't name one — the "+" in the sidebar header,
 * the empty state's button, a template picked from the strip.
 *
 * Every note has a book, so this cannot answer "none"; the question is only which. It reads down
 * from the most specific thing the user is looking at: the book the gallery is showing, then the
 * book the open note is in, then the first book on the shelf. A workspace with no books at all gets
 * one, because the alternative is a dialog in front of the fastest action in the app — and "make me
 * a book to put this in" is what pressing new-note in an empty workspace means anyway.
 *
 * `null` comes back only when even that failed, which is a backend error the caller has been told
 * about; there is nothing sensible to write into.
 */
/** The language a month's book is named in: the one on screen. */
const filingLanguage = () => (useLanguageStore.getState().language === "en" ? "en" : "es");

async function resolveBook(get: () => NotesState, defaultName: string): Promise<string | null> {
  const state = get();
  if (state.bookFilter && state.books.some((book) => book.id === state.bookFilter)) {
    return state.bookFilter;
  }
  const active = state.notes.find((note) => note.id === state.activeId);
  if (active?.book_id) return active.book_id;
  const first = state.books
    .filter((book) => !book.parent_id)
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name))[0];
  if (first) return first.id;
  return state.createBook(null, defaultName);
}

/**
 * Moves `note` to sit immediately after `after` in their book's stored order.
 *
 * Written against `sort_order` rather than against whatever the view is sorted by — unlike a drag,
 * which is a statement about the list on screen, this is a statement about the copy belonging next
 * to its original, and it is true in every ordering. It therefore never switches the sort mode
 * either: duplicating a note is not a request to stop sorting by title.
 */
async function placeAfter(
  get: () => NotesState,
  set: (partial: Partial<NotesState>) => void,
  note: Note,
  after: Note,
): Promise<void> {
  const state = get();
  const siblings = state.notes
    .filter((n) => n.book_id === note.book_id && n.id !== note.id)
    .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at));
  const at = siblings.findIndex((n) => n.id === after.id);
  if (at < 0) return;
  const next = [...siblings.slice(0, at + 1), note, ...siblings.slice(at + 1)];
  const positions = new Map(next.map((n, index) => [n.id, index]));
  set({
    notes: state.notes.map((n) => {
      const position = positions.get(n.id);
      if (position === undefined || n.sort_order === position) return n;
      return { ...n, sort_order: position };
    }),
  });
  // Silent: the copy exists and is on screen either way, and the cost of the failure is that it
  // sits at the bottom of the book rather than under its original.
  await notesReorderNotes(next.map((n) => n.id)).catch(() => {});
}

function draftFor(notes: Note[], id: string, content: string): NoteDraft | null {
  const note = notes.find((n) => n.id === id);
  if (!note) return null;
  return { id, title: note.title, content, tags: note.tags, dirty: false };
}

/** `id` moved to the most-recent end of the cache's order. */
function touch(order: string[], id: string): string[] {
  const without = order.filter((existing) => existing !== id);
  without.push(id);
  return without;
}

/** The body cached, with the least-recently-opened evicted once past the cap. */
function cacheBody(
  state: Pick<NotesState, "bodies" | "bodyOrder">,
  id: string,
  content: string,
): Pick<NotesState, "bodies" | "bodyOrder"> {
  const order = touch(state.bodyOrder, id);
  const bodies = { ...state.bodies, [id]: content };
  while (order.length > BODY_CACHE_LIMIT) {
    const evicted = order.shift();
    if (evicted) delete bodies[evicted];
  }
  return { bodies, bodyOrder: order };
}

/**
 * The list with one note's body-derived fields taken from `row` — what a pull from its file changed:
 * the excerpt, the word count and `updated_at`. Nothing else, for the reason `flush` merges only the
 * columns a save wrote.
 */
function withBodyMeta(notes: Note[], row: NoteRow): Note[] {
  return notes.map((note) =>
    note.id === row.id
      ? { ...note, excerpt: row.excerpt, word_count: row.word_count, updated_at: row.updated_at }
      : note,
  );
}

/**
 * "The file changed on disk since you opened it" — the editor's question in the editor's words:
 * take the file's copy, or write over it. Cancel leaves both as they are, and the next save asks
 * nothing new until the person answers (see `fileConflict`).
 */
async function askFileConflict(get: () => NotesState, id: string): Promise<void> {
  const note = get().notes.find((n) => n.id === id);
  const name = note?.origin_path ? describePath(note.origin_path).name : (note?.title ?? "");
  const answer = await chooseAction({
    message: translate("editor.diskConflict", { name }),
    danger: true,
    choices: [
      { id: "reload", label: translate("editor.diskReload") },
      { id: "overwrite", label: translate("editor.diskOverwrite"), variant: "danger" as const },
    ],
  });
  // Answered after the person moved on: there is nothing on screen left to apply it to.
  if (get().activeId !== id || get().fileConflict !== id) return;
  if (answer === "reload" || answer === "overwrite") await get().resolveFileConflict(answer);
}

/**
 * Whether the open note may be left. A refused save still waiting for its answer is asked about
 * first, because leaving would lose the edit: the row holds it, but the next open reads the file and
 * brings the row up to date with that. Cancelled, the note stays open; reloaded or overwritten, the
 * edit's fate was the person's choice.
 */
async function settledBeforeLeaving(get: () => NotesState): Promise<boolean> {
  const { draft, fileConflict } = get();
  if (!draft || fileConflict !== draft.id) return true;
  await askFileConflict(get, draft.id);
  return get().fileConflict !== draft.id;
}

/** Loads the notes of whichever workspace is active. Mirrors `ensureRemoteStoreLoaded`; called
 *  from `App` on workspace change and from the view on mount. */
export function ensureNotesStoreLoaded(): Promise<void> {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
  if (workspaceId === null) return Promise.resolve();
  return useNotesStore.getState().setWorkspace(workspaceId);
}

/**
 * A note belongs to the workspace it was written in, so switching workspace swaps the whole shelf.
 *
 * At module scope, beside the subscriptions `docsStore`, `chainStore` and `workItemReviewStore`
 * each keep — and *not* as one more line in `App`'s switch effect, which is where this used to
 * live. The difference is not style. A store whose workspace lifecycle is wired up in `App` is a
 * store that can be shipped with it forgotten, and that is not hypothetical: `diagramsStore` was
 * added months after this one and never got its line, so its drawings stayed on the workspace they
 * were first opened in and every drawing made afterwards was filed there too. Keeping the rule in
 * the file that owns `workspaceId` is what makes it impossible to add the next such store without
 * it.
 *
 * The guard is the one `App` used to carry, and it earns its place: a store that has never loaded
 * has nothing to show from the wrong workspace and nothing to tear down, so switching it here would
 * only re-introduce an eager load — the whole reason this module is behind a lazy import. `loading`
 * covers the sliver where a first load is in flight but has not written `workspaceId` yet.
 */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId === previous.activeWorkspaceId) return;
  const { workspaceId, loading } = useNotesStore.getState();
  if (workspaceId === null && !loading) return;
  void useNotesStore.getState().setWorkspace(state.activeWorkspaceId);
});

/** While Notes is in an island the island owns the shelf; this window's copy is dropped and read
 *  again on the way back — see `lib/islandSync`. */
registerIslandApp(["notes"], {
  isLoaded: () => useNotesStore.getState().workspaceId !== null || useNotesStore.getState().loading,
  flush: async () => {
    await useNotesStore.getState().flush({ interactive: false });
  },
  release: () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchToken++;
    pendingLoad = null;
    useNotesStore.setState({ workspaceId: null, loading: false, ...clearedWorkspaceState() });
  },
  reload: () => {
    pendingLoad = null;
    useNotesStore.setState({ workspaceId: null, loading: false });
    return ensureNotesStoreLoaded();
  },
});

/**
 * What the open note holds that SQLite does not have yet — asked by the quit guard
 * (`lib/unsavedWork.ts`) before the process ends.
 *
 * The autosave runs `AUTOSAVE_MS` after the last keystroke, so a quit inside that window used to
 * end the process with the last words only in the webview. A save **in flight** counts as unsaved
 * too: `flush` marks the draft clean before its write lands, and a quit in between would otherwise
 * be told there was nothing to keep. `saveAll` is `flush`, run until the draft is clean or a pass
 * fails; it never asks anything, per the registry's contract.
 */
function unsavedNote(state: NotesState): { label: string } | null {
  const { draft } = state;
  if (!draft || !(draft.dirty || state.saving)) return null;
  return { label: draft.title.trim() || translate("notes.untitled") };
}

/** The open draft and every parked one, as the quit guard names them. */
function unsavedNotes(state: NotesState): { label: string }[] {
  const open = unsavedNote(state);
  const parked = Object.entries(state.parked)
    .filter(([id]) => id !== state.draft?.id)
    .map(([, entry]) => ({ label: entry.draft.title.trim() || translate("notes.untitled") }));
  return open ? [open, ...parked] : parked;
}

registerUnsavedProvider({
  id: "notes",
  unsaved: () =>
    unsavedNotes(useNotesStore.getState()).map((item) => ({ ...item, detail: translate("notes.title") })),
  saveAll: async () => {
    for (let pass = 0; pass < MAX_FLUSH_PASSES; pass++) {
      // Quietly: a note whose file moved on disk is reported as unsaved — which keeps the app open
      // with the draft intact — rather than asked about inside the quit's own question. Each pass
      // also retries the parked drafts (`drainParked`).
      await useNotesStore.getState().flush({ interactive: false });
      if (unsavedNotes(useNotesStore.getState()).length === 0) return [];
    }
    return unsavedNotes(useNotesStore.getState()).map((item) => item.label);
  },
  discard: () => {
    // Nothing is journalled; the only thing to stop is a debounced write racing the exit.
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
  },
});

// Told when the answer to "is anything unsaved?" flips — not per keystroke, which is what a
// satellite window's report to the main one costs.
useNotesStore.subscribe((state, previous) => {
  const now = unsavedNote(state) ? state.draft?.id : null;
  const before = unsavedNote(previous) ? previous.draft?.id : null;
  if (now !== before || state.parked !== previous.parked) notifyUnsavedChanged();
});

/**
 * The notes the list should show, filtered and ordered.
 *
 * A plain function over the store's own arrays rather than a selector, because it takes the
 * caller's `bookId` — the sidebar tree wants the whole workspace's surviving notes so it can
 * place them under their books, while the gallery wants one book's. Both want the same filter
 * and the same sort, and having two of either is how they drift apart.
 *
 * Callers memoise it on the four inputs it reads. It is a couple of passes over an array of a few
 * hundred, which is cheap — but it runs on every keystroke of the search box, and cheap per
 * keystroke is still worth not paying twice per render.
 */
/** Lower case, accents dropped — «Configuración» and «configuracion» are one word to the search. */
function foldForSearch(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A search box's words, folded; what is not a letter or a digit separates them. */
export function searchWords(query: string): string[] {
  return [...new Set(foldForSearch(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

export function filterNotes(
  notes: Note[],
  options: {
    query: string;
    bodyHits: Record<string, NoteSearchHit>;
    tagFilter: string[];
    /** Optional so the callers that never offer the filter don't have to pass `false`. */
    untaggedOnly?: boolean;
    bookId?: string | null;
    sort: NoteSort;
  },
): Note[] {
  // Words, folded like the backend's search (`note_queries::search_notes`): every word somewhere in
  // the title and tags, in any order, accents and case ignored.
  const words = searchWords(options.query);
  const needle = options.query.trim().toLowerCase();
  const filtered = notes.filter((note) => {
    if (options.bookId !== undefined && note.book_id !== options.bookId) return false;
    if (options.untaggedOnly && note.tags.length > 0) return false;
    // AND across tags — see `tagFilter`'s comment.
    if (options.tagFilter.some((tag) => !note.tags.includes(tag))) return false;
    if (!needle) return true;
    const haystack = foldForSearch(`${note.title} ${note.tags.join(" ")}`);
    return (
      (words.length > 0 ? words.every((word) => haystack.includes(word)) : haystack.includes(needle)) ||
      // The backend's half: this note's *body* matched, which nothing here could have known.
      options.bodyHits[note.id] !== undefined
    );
  });

  // Pinned first in every ordering, `manual` included. A pin is a statement about importance, and
  // an ordering that buries a pinned note under a freshly-typed one ignores it — while under a
  // hand-made order it stays predictable, because a note dragged above the pinned block simply
  // lands at the top of the unpinned one, which is as close as it can get.
  return filtered.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    switch (options.sort) {
      case "manual":
        // Ties are real: a note whose book was deleted keeps the position it held inside it (see
        // the table's `ON DELETE SET NULL`), so two notes can arrive at the root sharing a number.
        // Creation order breaks them, which is the order they were appended in to begin with.
        return a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at);
      case "created":
        return b.created_at.localeCompare(a.created_at);
      case "title":
        return (a.title || "").localeCompare(b.title || "");
      case "words":
        return b.word_count - a.word_count;
      default:
        return b.updated_at.localeCompare(a.updated_at);
    }
  });
}

/**
 * A title as it is compared when resolving a `[[reference]]`.
 *
 * Case- and accent-folded, whitespace collapsed. Nobody retypes a title exactly, and a reference
 * that fails because someone wrote `[[configuracion]]` for a note called "Configuración" is a
 * reference that taught the user the feature is unreliable. `NFD` + stripping combining marks is
 * the standard way to fold accents without a table.
 */
function foldTitle(title: string): string {
  return title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * Resolves `[[Title]]` against **the whole workspace**, not the book the note sits in.
 *
 * That is the point of the feature as asked for: a reference finds its note whether that note is
 * loose at the root or filed three books deep. It is affordable precisely because of the
 * metadata/body split — every note's title is already in memory, so this is a lookup rather than a
 * query, and the preview can resolve a hundred links without touching the database.
 *
 * Ambiguity is resolved by recency: two notes sharing a title is a real thing that happens (two
 * meetings called "Retro"), and the most recently edited is the better guess. The `title` returned
 * is the note's own, so a reference written in different casing still shows the reader which note
 * it actually points at.
 */
export function resolveNoteLink(
  notes: Note[],
  title: string,
): { id: string; title: string } | null {
  const wanted = foldTitle(title);
  if (!wanted) return null;
  let best: Note | null = null;
  for (const note of notes) {
    if (foldTitle(note.title) !== wanted) continue;
    if (!best || note.updated_at > best.updated_at) best = note;
  }
  return best ? { id: best.id, title: best.title } : null;
}

/**
 * Notes whose title `query` could be completing, best first — what the editor offers after `[[`.
 *
 * Prefix matches lead, because that is what someone typing a title is doing; substring matches
 * follow so a half-remembered middle word still finds it.
 */
export function suggestNoteLinks(notes: Note[], query: string, limit = 12): Note[] {
  const wanted = foldTitle(query);
  const scored: { note: Note; rank: number }[] = [];
  for (const note of notes) {
    if (!note.title) continue;
    const folded = foldTitle(note.title);
    const rank = !wanted ? 2 : folded.startsWith(wanted) ? 0 : folded.includes(wanted) ? 1 : -1;
    if (rank < 0) continue;
    scored.push({ note, rank });
  }
  scored.sort(
    (a, b) => a.rank - b.rank || b.note.updated_at.localeCompare(a.note.updated_at),
  );
  return scored.slice(0, limit).map((entry) => entry.note);
}

/** A flow, an agent or a chat's model wrote a note of this workspace — see `noteChangedElsewhere`.
 *  Without a workspace (a model's call made outside one) it is taken as this one's: re-reading the
 *  shelf costs one query, and missing it leaves the note out of sight until a workspace switch. */
void listen<{ workspaceId?: string | null; noteId?: string | null }>("notes:changed", ({ payload }) => {
  const state = useNotesStore.getState();
  if (!state.workspaceId) return;
  if (!payload.workspaceId || payload.workspaceId === state.workspaceId) void state.noteChangedElsewhere(payload.noteId ?? null);
});

// The working tree changed: an open note that mirrors a file there re-reads it, when it is clean.
// `catch` for the reason the diagrams store gives — outside Tauri `listen` rejects at import time.
void onRepoFsChanged(() => {
  const { activeId } = useNotesStore.getState();
  if (activeId) void useNotesStore.getState().syncFromDisk(activeId);
}).catch(() => {});
