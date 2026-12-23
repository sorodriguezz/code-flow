import { create } from "zustand";
import {
  REPO_BUSY_MARKER,
  WIKI_CONFLICT_MARKER,
  createDocPage,
  deleteDocPage,
  generateDocPage,
  getDocPage,
  importWikiPage,
  isRepoBusy,
  listDocPages,
  publishDocPage,
  reloadDocPageFromWiki,
  setDocPageContent,
  setDocPageTarget,
  setDocPageTitle,
} from "../lib/tauri/commands";
import { chooseAction } from "./confirmStore";
import { parseClaudeError } from "../lib/claudeError";
import { isCancellation, newRunId, useAiRunStore } from "./aiRunStore";
import { translate } from "./languageStore";
import { pushErrorToast, useToastStore } from "./toastStore";
import { notify } from "./notificationStore";
import { useUiStore } from "./uiStore";
import { viewOnScreen } from "../lib/notifyOnScreen";
import { useWorkspaceStore } from "./workspaceStore";
import { offerUndo, removeWithUndo } from "../components/stories/shared/undo";
import type { SaveState } from "../components/stories/shared/SaveStatus";
import type { DocPage, DocScope } from "../types/domain";

/**
 * Technical documentation the workspace generates about itself.
 *
 * Two scopes, and they answer different questions rather than the same one at different zoom
 * levels. A **repository** document is grounded in one checkout and says how to run, configure and
 * deploy that one thing — environment variables, local setup, integrations, database. A
 * **workspace** document is a synthesis over several of them and says how they fit together and
 * what they solve as a system; it is written from the repository documents rather than from code,
 * because no single engine run can see two checkouts (see `synthesize_workspace_doc` in Rust).
 *
 * Documents are persisted from the moment they are created — before anything is generated — so a
 * generation that fails or is stopped leaves a row to retry from rather than making the user set
 * the whole thing up again.
 */

/** What the next generation of one document reads: the composer above the editor, per document. */
export interface DocComposer {
  /** Which repositories the generation reads. Only the workspace scope's picker fills this — a
   *  repository document takes its subject from the row, so that scope never consults it. */
  projectIds: string[];
  /** Free-text steer for the generation ("documenta solo el módulo de pagos"). */
  instructions: string;
  useContext: boolean;
}

/** A generation in flight: what Stop cancels, and where the work belongs. */
interface DocRun {
  runId: string;
  /**
   * The workspace the document was in when the run started.
   *
   * Stamped here rather than read back at completion time, because by then it may be the answer to
   * a different question: the user switches workspace while a document is being written, and
   * "which workspace is active" has stopped meaning "which workspace is this run writing into".
   * Every write the run makes afterwards is checked against this value.
   */
  workspaceId: string;
  startedAt: number;
}

/**
 * What a document whose composer has not been touched reads.
 *
 * One shared object rather than a fresh literal per call: components select this straight out of
 * the store, and a new object on every render is a new snapshot as far as `useSyncExternalStore` is
 * concerned — which is a render loop, not a default.
 */
export const NO_DOC_PARAMS: DocComposer = { projectIds: [], instructions: "", useContext: false };

interface DocsState {
  /**
   * Every document of the workspace, **body included**.
   *
   * `list_doc_pages` projects the whole row, so opening this view holds the full markdown of every
   * document at once when the list only ever renders titles, scope and status. Making it lazy needs
   * `list_doc_pages` to stop selecting `content`, and `select` to fetch one body through
   * `getDocPage` (the `get_doc_page` command, registered and already used here to re-read the one
   * row a failed generation touched). Only the first half is missing — but dropping `content` from
   * the list today would blank the editor, `publish` and the `save` short-circuit that compares the
   * draft against it.
   *
   * And a hydrate-after-select would not be enough on its own, which is the part that is easy to
   * get wrong: `WikiDetail` renders `draft ?? page.content`, straight into
   * `MarkdownEditor` with no loading state, and the editor keeps an undo history keyed by
   * `page.id`. A body that arrives as `""` and is replaced a tick later is an *edit* as far as that
   * history is concerned, so the user could undo back to an empty document and save it over their
   * page. Whoever makes this lazy has to give the editor a "loading" state for a page whose body is
   * not in yet — the store cannot do it alone.
   */
  pages: DocPage[];
  selectedId: string | null;
  loading: boolean;
  /** Why the list could not be read; `""` when it was. An empty list only means "none" without it. */
  loadError: string;

  /**
   * What each document's composer holds, keyed by document id.
   *
   * Per document rather than one composer for the whole screen, and the repository list is the
   * reason it has to be. Ticking two repositories for an architecture document, switching to a
   * workspace where those ids mean nothing and pressing Generate used to send the *first*
   * workspace's checkouts into a run whose prompt templates, contexts and skills all came from the
   * *second* — and `sync_skills_into_project` then copies the second workspace's enabled skills
   * into the first one's working tree and deletes the ones it has disabled. Nothing on screen said
   * so: the picker draws a blank label for an id it cannot find, and the "at least one repository"
   * guard is a length check, which the foreign ids passed.
   *
   * A document whose composer nobody has touched has no entry; readers fall back to
   * `NO_DOC_PARAMS`.
   */
  paramsByDoc: Record<string, DocComposer>;
  /**
   * Generations in flight, keyed by the document each one is writing.
   *
   * Never one `runId` for the whole store, which is what it used to be: a single generation then
   * drew the thinking orb over every other document, locked every editor read-only — and
   * `MarkdownEditor` turns a read-only buffer into a preview, so the other documents lost their
   * edit pane outright — and redrew every Generate button as a Stop that cancelled somebody else's
   * run. Across workspaces too, because there is one store and it outlives the switch.
   */
  runByDoc: Record<string, DocRun>;
  publishing: boolean;

  /**
   * The open document's body as it is being typed, until it is written a moment later. `null` when
   * there is nothing unsaved, and the editor then shows what the row holds.
   *
   * Always about `selectedId` — closing a document or opening another writes it first and then
   * drops it (see `select`), so there is never a draft floating about that belongs to a page
   * nobody is looking at.
   */
  draft: string | null;
  saving: boolean;
  /** The last write did not land: the text is still here, and only here. */
  saveError: boolean;
  /** Titles changed on screen and not written yet, by document. */
  pendingTitles: Record<string, string>;
  /**
   * What a document said before it was replaced whole — written by the AI, or brought from the wiki.
   * What «Volver al mío» goes back to. In memory: it is an undo, not a version history.
   */
  previousByDoc: Record<string, string>;

  /** The workspace whose pages are loaded. Held so a switch can be told from a remount: the view
   *  calls `setWorkspace` every time it mounts, and only a real change should close what is open. */
  workspaceId: string | null;
  setWorkspace: (workspaceId: string | null) => Promise<void>;
  /** Reads the list again, keeping what is open and what is being typed. */
  reload: () => Promise<void>;
  /** Saves whatever is unsaved in the document being left, then opens the other one. */
  select: (id: string | null) => Promise<void>;
  toggleProject: (docId: string, projectId: string) => void;
  setInstructions: (docId: string, instructions: string) => void;
  setUseContext: (docId: string, useContext: boolean) => void;

  /** Resolves to the new document, or `null` when it could not be created — already said. */
  create: (scope: DocScope, title: string, projectId?: string) => Promise<string | null>;
  /** Brings a page that already exists in the wiki in as a document, target included. Throws on a
   *  path that does not resolve — the caller is a form and shows it in place. */
  importFromWiki: (input: {
    scope: DocScope;
    projectId?: string;
    org: string;
    project: string;
    wikiId: string;
    wikiName: string;
    path: string;
    title?: string;
  }) => Promise<string>;
  /** Changes the title at once and writes it when the typing stops. A blank one is not a title and
   *  changes nothing. */
  rename: (id: string, title: string) => void;
  editDraft: (content: string) => void;
  /**
   * Writes everything not written yet — the open document's text, any title — and waits for it.
   *
   * Answers **whether the buffer is safe to leave behind**: `false` only when the host refused and
   * the text is still only in memory, which is what lets `select` stay where it is instead of
   * dropping it. Writes go one after another, so a call during another's write waits its turn.
   *
   * `quiet` for the autosave: the header already says it failed and offers to try again, and a
   * card per pause in the typing would say it again and again.
   */
  save: (options?: { quiet?: boolean }) => Promise<boolean>;
  /** Removes a document, offering it back. */
  remove: (id: string) => Promise<void>;
  /** Points a document at a wiki page. Resolves to whether it was stored. */
  setTarget: (input: {
    id: string;
    org: string;
    project: string;
    wikiId: string;
    wikiName: string;
    pagePath: string;
    seenEtag?: string;
  }) => Promise<boolean>;

  /** Writes one document, named by id rather than "the open one": the run outlives the selection
   *  and, more to the point, the workspace the selection lives in. */
  generate: (docId: string) => Promise<void>;
  stop: (docId: string) => Promise<void>;
  /**
   * Publishes the open document — only over the wiki page version it was read from. When the page
   * changed since (`WIKI_CONFLICT_MARKER`), the user picks: keep editing, reload the page as the wiki
   * holds it now (their local edits go), or overwrite it (`overwrite`, the second call).
   */
  publish: (options?: { id?: string; overwrite?: boolean }) => Promise<void>;
  /** Replaces a document's body with the wiki's current page — the "reload" answer to a conflict. */
  reloadFromWiki: (docId: string) => Promise<void>;
  /** «Volver al mío»: back to what the document said before it was replaced whole. */
  restorePrevious: (docId: string) => Promise<void>;
  dismissPrevious: (docId: string) => void;
}

/** How long after the last keystroke it is written. */
export const DOC_SAVE_MS = 800;

let bodyTimer: ReturnType<typeof setTimeout> | undefined;
let titleTimer: ReturnType<typeof setTimeout> | undefined;
/** The write in flight, if any. One at a time: two bodies racing could land in the wrong order. */
let writing: Promise<unknown> | null = null;

/** What the header says about the open document. */
export function docSaveState(state: DocsState): SaveState {
  if (state.saveError) return "error";
  const page = state.pages.find((p) => p.id === state.selectedId);
  const dirty = Boolean(page && ((state.draft !== null && state.draft !== page.content) || page.id in state.pendingTitles));
  return dirty || state.saving ? "saving" : "saved";
}

export const useDocsStore = create<DocsState>((set, get) => ({
  pages: [],
  workspaceId: null,
  selectedId: null,
  loading: false,
  loadError: "",
  paramsByDoc: {},
  runByDoc: {},
  publishing: false,
  draft: null,
  saving: false,
  saveError: false,
  pendingTitles: {},
  previousByDoc: {},

  setWorkspace: async (workspaceId) => {
    if (get().workspaceId === workspaceId) {
      // Coming back to a list that failed to load is asking for it again.
      if (workspaceId && get().loadError) await get().reload();
      return;
    }

    // What is being left, read while the store still points at it. Both are needed after the swap
    // below, and neither can be looked up afterwards — that is the whole reason they are captured.
    const leaving = get();
    const openPage = leaving.pages.find((p) => p.id === leaving.selectedId);
    const openDraft = leaving.draft;
    const openTitles = leaving.pendingTitles;
    clearTimeout(bodyTimer);
    clearTimeout(titleTimer);

    // The swap is committed *synchronously*, before either await, and the ordering is the point.
    // The old shape wrote `workspaceId` only after the save, so between the two the store said
    // "workspace B" while `pages` still held A's documents — and `removeWorkspace` drives
    // `A → null → workspaces[0]` in one go, which raced through that window and could leave the
    // store parked on `workspaceId: null` with an empty list and nothing left to repair it.
    //
    // `runByDoc` is deliberately absent: run ids and document ids are UUIDs, nothing collides
    // across workspaces, and a generation must not stop being tracked because the user looked
    // somewhere else — that is exactly the run this whole design exists for. `paramsByDoc` is the
    // opposite case and is dropped, because it is keyed by documents that are going away and its
    // repository ids only mean anything inside the workspace they were ticked in.
    set({
      workspaceId,
      pages: [],
      selectedId: null,
      draft: null,
      paramsByDoc: {},
      pendingTitles: {},
      previousByDoc: {},
      saveError: false,
      loadError: "",
      loading: Boolean(workspaceId),
    });

    // The editor's buffer is the one thing on this screen that lives only in memory, and a
    // workspace switch used to throw it away without asking. Written against the page it was typed
    // into rather than through `save()`, which would look the page up through a `selectedId` that
    // no longer exists. Silent because the user did not press save — they changed workspace, and a
    // toast about a page they are no longer looking at is noise.
    await persistDraft(openPage, openDraft, openTitles);

    if (!workspaceId) return;
    try {
      const pages = await listDocPages(workspaceId);
      // Only if this is still the load the store is waiting for — a second switch while this one
      // was in flight would otherwise list the workspace the user has already left.
      //
      // Nothing is opened: the screen with no document open is a real state — no publish panel, no
      // editor — and auto-opening the newest page would mean the user could close a document and
      // have it come back the next time this view was mounted.
      set((s) => (s.workspaceId === workspaceId ? { pages, loading: false } : {}));
    } catch (e: unknown) {
      // Guarded like the success arm: another switch may have overtaken this load, and clearing
      // its `loading` would draw an empty list as if it had finished. Said where the list is, with
      // a way to try again, rather than in a card that goes away.
      set((s) => (s.workspaceId === workspaceId ? { loading: false, loadError: String(e) } : {}));
    }
  },

  reload: async () => {
    const { workspaceId } = get();
    if (!workspaceId) return;
    try {
      const pages = await listDocPages(workspaceId);
      set((s) => {
        if (s.workspaceId !== workspaceId) return {};
        const gone = s.selectedId !== null && !pages.some((p) => p.id === s.selectedId);
        return {
          // A title still on its way out is newer than the row that was just read.
          pages: pages.map((p) => (p.id in s.pendingTitles ? { ...p, title: s.pendingTitles[p.id] } : p)),
          loading: false,
          loadError: "",
          ...(gone ? { selectedId: null, draft: null } : {}),
        };
      });
    } catch (e: unknown) {
      set((s) => (s.workspaceId === workspaceId ? { loading: false, loadError: String(e) } : {}));
    }
  },

  // Re-selecting the open document keeps its draft; anything else is leaving it behind — and
  // leaving it behind now means writing it, not discarding it. The notification centre and the
  // status bar both land here without passing the view's confirm dialog, so a document opened from
  // a finished run used to take the unsaved paragraph of whatever was open with it.
  select: async (id) => {
    const { selectedId, workspaceId } = get();
    if (selectedId === id) return;
    // A save that did not land leaves the paragraph in memory and nowhere else, so this stays put
    // rather than opening the other document over it. Replacing the confirm dialog with an
    // automatic save only improves on it while the save actually happens — silently discarding the
    // text because the host refused the write is the one outcome the dialog could never produce.
    // The failure has already been said in a toast; the document simply does not change.
    if (!(await get().save())) return;
    // Written by somebody else since the list was read — the chat, another window — and opened from
    // a link or a notification.
    if (id && !get().loading && !get().pages.some((p) => p.id === id)) await get().reload();
    // Rule B, and the reason `select` had to grow an await to obey it: the save is a round trip to
    // the host, and a workspace switch landing inside it has already emptied `pages` and cleared
    // the selection. Writing this id on top of that would leave the store pointing at a document
    // the new workspace does not hold — no editor, no publish panel, and a `save` that silently
    // finds nothing the next time the user presses Mod+S.
    set((s) => (s.workspaceId === workspaceId ? { selectedId: id, draft: null, saveError: false } : {}));
  },
  setInstructions: (docId, instructions) => set((s) => patchParams(s, docId, { instructions })),
  setUseContext: (docId, useContext) => set((s) => patchParams(s, docId, { useContext })),
  toggleProject: (docId, projectId) =>
    set((s) => {
      const picked = (s.paramsByDoc[docId] ?? NO_DOC_PARAMS).projectIds;
      return patchParams(s, docId, {
        projectIds: picked.includes(projectId)
          ? picked.filter((id) => id !== projectId)
          : [...picked, projectId],
      });
    }),

  create: async (scope, title, projectId) => {
    // The store's own workspace, not the active one. The two are the same nearly always and
    // divergent exactly when it matters: `pages` and `workspaceId` are written together, while
    // `activeWorkspaceId` has already moved on by the time this store hears about the switch.
    const workspaceId = get().workspaceId;
    if (!workspaceId) {
      pushErrorToast(translate("docs.noWorkspace"));
      return null;
    }
    // The new document opens over the current one, so what is being typed there goes first.
    if (!(await get().save())) return null;
    try {
      const page = await createDocPage({ workspaceId, projectId, scope, title });
      // Only into the list it was created for. A row prepended after a switch would sit in another
      // workspace's list, be opened by the `selectedId` below, and publish from there.
      set((s) =>
        s.workspaceId !== workspaceId ? {} : { pages: [page, ...s.pages], selectedId: page.id, draft: null },
      );
      return page.id;
    } catch (e: unknown) {
      pushErrorToast(String(e));
      return null;
    }
  },

  importFromWiki: async (input) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) throw new Error(translate("docs.noWorkspace"));
    if (!(await get().save())) throw new Error(translate("spec.saveFailed"));
    // Not caught here on purpose: the failures worth reporting — a path that is not a page, a wiki
    // the PAT cannot read — are answers to what the user just typed, and belong in the form that
    // asked rather than in a toast that outlives it.
    const page = await importWikiPage({ workspaceId, ...input });
    set((s) =>
      s.workspaceId !== workspaceId ? {} : { pages: [page, ...s.pages], selectedId: page.id, draft: null },
    );
    return page.id;
  },

  rename: (id, title) => {
    const next = title.trim();
    if (!next || !get().pages.some((p) => p.id === id && p.title !== next)) return;
    set((s) => ({
      pages: s.pages.map((p) => (p.id === id ? { ...p, title: next } : p)),
      pendingTitles: { ...s.pendingTitles, [id]: next },
    }));
    clearTimeout(titleTimer);
    titleTimer = setTimeout(() => void get().save({ quiet: true }), DOC_SAVE_MS);
  },

  editDraft: (content) => {
    set({ draft: content });
    clearTimeout(bodyTimer);
    bodyTimer = setTimeout(() => void get().save({ quiet: true }), DOC_SAVE_MS);
  },

  save: async (options) => {
    clearTimeout(bodyTimer);
    clearTimeout(titleTimer);
    // Around again after each write: what was typed while one was in flight is unsaved too, and the
    // caller may be about to drop the buffer.
    for (;;) {
      while (writing) await writing.catch(() => {});
      const s = get();
      const page = s.pages.find((p) => p.id === s.selectedId);
      const content = page && s.draft !== null && s.draft !== page.content ? s.draft : null;
      const [titled, title] = Object.entries(s.pendingTitles)[0] ?? [];
      if (content === null && titled === undefined) {
        set({ saving: false, saveError: false, ...(s.draft !== null && page ? { draft: null } : {}) });
        return true;
      }
      set({ saving: true });
      const write = titled !== undefined ? setDocPageTitle(titled, title) : setDocPageContent(page!.id, content!);
      writing = write;
      try {
        await write;
      } catch (e: unknown) {
        set({ saving: false, saveError: true });
        if (!options?.quiet) pushErrorToast(String(e));
        return false;
      } finally {
        writing = null;
      }
      set((state) => {
        if (titled !== undefined) {
          // Unless it was typed over while this one was being written.
          if (state.pendingTitles[titled] !== title) return {};
          const { [titled]: _written, ...pendingTitles } = state.pendingTitles;
          return { pendingTitles };
        }
        return {
          pages: state.pages.map((p) => (p.id === page!.id ? withBody(p, content!) : p)),
          draft: state.draft === content ? null : state.draft,
        };
      });
    }
  },

  remove: async (id) => {
    const page = get().pages.find((p) => p.id === id);
    if (!page) return;
    // First, so the copy that is offered back has the last paragraph in it.
    if (!(await get().save())) return;
    await get().stop(id);
    const wasOpen = get().selectedId === id;
    await removeWithUndo({
      kind: "doc",
      id,
      message: translate("wiki.removed", { title: page.title }),
      remove: async () => {
        await deleteDocPage(id);
        set((s) => {
          const open = s.selectedId === id;
          return {
            pages: s.pages.filter((p) => p.id !== id),
            selectedId: open ? null : s.selectedId,
            draft: open ? null : s.draft,
          };
        });
      },
      restored: async () => {
        await get().reload();
        if (wasOpen && get().selectedId === null) await get().select(id);
      },
    });
  },

  setTarget: async (input) => {
    try {
      const row = await setDocPageTarget(input);
      set((s) => ({
        pages: s.pages.map((p) =>
          p.id === input.id
            ? {
                ...p,
                ado_org: input.org,
                ado_project: input.project,
                wiki_id: input.wikiId,
                wiki_name: input.wikiName,
                page_path: input.pagePath,
                wiki_state: row.wiki_state,
              }
            : p,
        ),
      }));
      return true;
    } catch (e: unknown) {
      pushErrorToast(String(e));
      return false;
    }
  },

  generate: async (docId) => {
    const s = get();
    const page = s.pages.find((p) => p.id === docId);
    const workspaceId = s.workspaceId;
    // Per document, never store-wide: a second run for *this* document would fight the first one
    // over the same row, but a run on another document is exactly what is meant to be possible.
    if (!page || !workspaceId || s.runByDoc[docId]) return;
    // `pages` and `workspaceId` are written together so they cannot normally disagree — but the row
    // carries its own workspace and this is the one place where sending the wrong pair would have
    // the backend read one workspace's checkouts under another's prompts and skills.
    if (page.workspace_id !== workspaceId) return;

    // A repository document is about the repository it was created for; the picker only steers the
    // workspace scope. Reading it from the row rather than from the picker is what stops a document
    // titled "Checkout API" from being regenerated against whatever happens to be ticked.
    const params = s.paramsByDoc[docId] ?? NO_DOC_PARAMS;
    const picked = page.scope === "repo" ? (page.project_id ? [page.project_id] : []) : params.projectIds;
    // Defence in depth against a repository id that outlived the workspace it belongs to. The
    // composer is per document and cleared on every switch, so this should already be empty rather
    // than foreign — but the consequence of being wrong here is `sync_skills_into_project` writing
    // one workspace's skills into another workspace's working tree, which is worth two lines.
    // Only filtered when the list is actually known: an unloaded workspace would otherwise refuse
    // every generation instead of the one thing this is looking for.
    const owned = useWorkspaceStore.getState().projectsByWorkspace[workspaceId];
    const projectIds = owned ? picked.filter((id) => owned.some((p) => p.id === id)) : picked;
    if (projectIds.length === 0) {
      pushErrorToast(translate("docs.pickReposFirst"));
      return;
    }

    // Everything the completion handlers are allowed to know, captured before the first await. Not
    // `activeWorkspaceId` and not "the selected document" — both of those are questions about where
    // the user is standing, and this run has to keep working after they walk away.
    const runWorkspaceId = page.workspace_id;
    const title = page.title;
    const target = {
      view: "stories" as const,
      storiesMode: "wiki" as const,
      // Brings the document's repository to the front before the wiki opens, so a run followed
      // from another workspace lands on the right project as well as the right page.
      projectId: page.project_id ?? undefined,
      select: { kind: "docPage" as const, id: docId },
    };

    const runId = newRunId("docs");
    useAiRunStore.getState().start(runId, {
      kindKey: "agents.liveKindDocs",
      detail: title,
      target,
      workspaceId: runWorkspaceId,
    });
    set((state) => ({
      runByDoc: { ...state.runByDoc, [docId]: { runId, workspaceId: runWorkspaceId, startedAt: Date.now() } },
      pages: state.pages.map((p) => (p.id === docId ? { ...p, status: "generating" } : p)),
    }));

    try {
      // Written before the run starts, never dropped: a run that is stopped or fails leaves the
      // document as it was, and what was just typed is part of how it was.
      if (get().selectedId === docId && !(await get().save({ quiet: true }))) {
        throw new Error(translate("spec.saveFailed"));
      }
      const before = get().pages.find((p) => p.id === docId)?.content ?? page.content;
      const result = await generateDocPage({
        workspaceId: runWorkspaceId,
        docId,
        scope: page.scope,
        projectIds,
        instructions: params.instructions,
        useContext: params.useContext,
        runId,
      });
      // Proves it is still landing where it started before it writes. The store may be pointed at
      // another workspace by now, and `pages` would then be that workspace's documents; the row may
      // also have been deleted while the model was writing. Either way the generated text is not
      // written anywhere — the notification below is what carries it back.
      set((state) =>
        state.workspaceId !== runWorkspaceId || !state.pages.some((p) => p.id === docId)
          ? {}
          : {
              draft: state.selectedId === docId ? null : state.draft,
              previousByDoc: before.trim() ? { ...state.previousByDoc, [docId]: before } : state.previousByDoc,
              pages: state.pages.map((p) =>
                p.id === docId
                  ? {
                      ...withBody(p, result.content),
                      last_error: "",
                      engine: result.engine,
                      model: result.model,
                      version: result.version,
                    }
                  : p,
              ),
            },
      );
      // A toast is about the workspace you are standing in. For a run the user has walked away
      // from, the correctly-stamped notification below is the channel — a toast there announces
      // something that happened somewhere they cannot see, over a screen about something else.
      // Reading the active workspace is fine here precisely because this decides nothing about
      // where the write lands; the guard above already did that.
      //
      // And one card, not two: the notification's own card says it wherever the user is; on the
      // document itself the text appearing is the news, and the row is only a record. (It used to
      // add a toast on top in the same workspace.)
      notify({
        source: "docs",
        titleKey: "notifications.docsGenerated",
        target,
        status: "success",
        detail: title,
        workspaceId: runWorkspaceId,
        seenHere: docOnScreen(get, docId, runWorkspaceId),
      });
    } catch (e: unknown) {
      // Another run already holds one of these repositories' working copies — one engine per
      // checkout, enforced by a real lease in Rust, and the lease is taken before the row is
      // touched. The run never started, so this is retry-later rather than failure: the document is
      // not marked `error` and nothing is filed in the notification centre, the reload below takes
      // the optimistic "generating" back off, and the reason is said once — in the repository's own
      // name, where the user used to be shown the raw `REPO_BUSY::` marker instead.
      // Toasts follow the same rule as the success one above: they belong to the workspace the
      // reader is standing in. A red banner thrown over workspace B about a document in workspace A
      // interrupts work it says nothing useful about — the notification, filed under A and
      // clickable back into it, is the channel for a run the user has walked away from.
      const watching = useWorkspaceStore.getState().activeWorkspaceId === runWorkspaceId;
      if (isRepoBusy(e)) {
        if (watching) pushErrorToast(translate("agents.busyInRepo", { name: busyRepoName(String(e)) }));
      } else if (!isCancellation(e)) {
        // A stopped run is not news — see the same guard in `storiesStore`. One card: the toast on
        // the document itself (the row then only records it), the row's own card anywhere else.
        const seen = docOnScreen(get, docId, runWorkspaceId);
        if (seen) pushErrorToast(parseClaudeError(String(e)).message);
        notify({
          source: "docs",
          titleKey: "notifications.docsGenerateFailed",
          target,
          status: "error",
          detail: title,
          workspaceId: runWorkspaceId,
          seenHere: seen,
        });
      }
      // The row's own status was already written by the backend; re-reading it is what keeps a
      // failed run's error message on screen instead of a stale "generating".
      //
      // A plain reload rather than `setWorkspace(workspaceId)`, which is what used to be here: that
      // call re-pointed the *whole store* at the workspace the run had started in, so a failure
      // arriving after the user moved on repopulated the wiki with workspace A's documents while
      // every other pane in the app said B. Nothing here may steer the store — it only refreshes
      // the list it started from, and only while that is still the list on screen.
      //
      // The one row the run touched, by id — not the whole list: nothing else changed, and a list
      // re-read is the full markdown of every document of the workspace again.
      if (get().workspaceId === runWorkspaceId) {
        const row = await getDocPage(docId).catch(() => undefined);
        if (row !== undefined) {
          set((state) =>
            state.workspaceId !== runWorkspaceId
              ? {}
              : {
                  pages: row
                    ? state.pages.map((p) => (p.id === docId ? row : p))
                    : state.pages.filter((p) => p.id !== docId),
                },
          );
        }
      }
    } finally {
      useAiRunStore.getState().finish(runId);
      set((state) => {
        // This document's entry, and only if it is still this run's. A second generation started
        // after a stop would otherwise be deregistered by the first one's `finally` — the button
        // would go back to Generate with a model still writing behind it.
        if (state.runByDoc[docId]?.runId !== runId) return {};
        const { [docId]: _done, ...runByDoc } = state.runByDoc;
        return { runByDoc };
      });
    }
  },

  stop: async (docId) => {
    const run = get().runByDoc[docId];
    if (run) await useAiRunStore.getState().cancel(run.runId);
  },

  publish: async (options) => {
    const id = options?.id ?? get().selectedId;
    // What travels to the wiki is the stored body, read back in Rust from the row — so an unsaved
    // draft has to land first, or the user watches their newest paragraph not arrive. A save that
    // failed already said so; publishing the older text over it would be the wrong repair.
    if (!(await get().save())) return;
    const s = get();
    const page = s.pages.find((p) => p.id === id);
    if (!page || s.publishing) return;
    set({ publishing: true });
    let conflict = false;
    try {
      const published = await publishDocPage(page.id, options?.overwrite ?? false);
      set((state) => ({
        pages: state.pages.map((p) =>
          p.id === page.id
            ? {
                ...p,
                published_at: new Date().toISOString(),
                published_url: published.url,
                // Not when it was typed into while it travelled.
                wiki_state: p.content === page.content ? "current" : "behind",
                last_error: "",
                status: "ready",
              }
            : p,
        ),
      }));
      useToastStore
        .getState()
        .pushToast(translate(published.updated ? "docs.updatedOnWiki" : "docs.createdOnWiki"), "success");
    } catch (e: unknown) {
      conflict = String(e).includes(WIKI_CONFLICT_MARKER);
      if (!conflict) pushErrorToast(String(e));
    } finally {
      set({ publishing: false });
    }
    if (!conflict) return;

    // Somebody changed the page since this document was read from it (or it was already there when
    // this one was never read from it at all). Nothing was written; the user decides what happens
    // to their edit and to theirs. "Keep editing" is first because it is the one that loses nothing.
    const choice = await chooseAction({
      message: translate("docs.publishConflict"),
      choices: [
        { id: "keep", label: translate("docs.conflictKeepEditing"), variant: "primary" },
        { id: "reload", label: translate("docs.conflictReload"), variant: "secondary" },
        { id: "overwrite", label: translate("docs.conflictOverwrite"), variant: "danger" },
      ],
      danger: true,
    });
    if (choice === "overwrite") await get().publish({ id: page.id, overwrite: true });
    else if (choice === "reload") await get().reloadFromWiki(page.id);
  },

  reloadFromWiki: async (docId) => {
    const workspaceId = get().workspaceId;
    try {
      if (get().selectedId === docId && !(await get().save())) return;
      const before = get().pages.find((p) => p.id === docId)?.content ?? "";
      const row = await reloadDocPageFromWiki(docId);
      set((state) =>
        state.workspaceId !== workspaceId
          ? {}
          : {
              pages: state.pages.map((p) => (p.id === docId ? row : p)),
              draft: state.selectedId === docId ? null : state.draft,
              previousByDoc:
                before.trim() && before !== row.content
                  ? { ...state.previousByDoc, [docId]: before }
                  : state.previousByDoc,
            },
      );
      useToastStore.getState().pushToast(translate("docs.reloadedFromWiki"), "success");
    } catch (e: unknown) {
      pushErrorToast(String(e));
    }
  },

  restorePrevious: async (docId) => {
    const previous = get().previousByDoc[docId];
    if (previous === undefined || !(await get().save())) return;
    const put = async (content: string) => {
      await setDocPageContent(docId, content);
      set((s) => ({
        pages: s.pages.map((p) => (p.id === docId ? withBody(p, content) : p)),
        draft: s.selectedId === docId ? null : s.draft,
      }));
    };
    const replaced = get().pages.find((p) => p.id === docId)?.content ?? "";
    try {
      await put(previous);
      get().dismissPrevious(docId);
      offerUndo(translate("wiki.backToMine"), () => put(replaced));
    } catch (e: unknown) {
      pushErrorToast(String(e));
    }
  },
  dismissPrevious: (docId) =>
    set((s) => {
      const { [docId]: _gone, ...previousByDoc } = s.previousByDoc;
      return { previousByDoc };
    }),
}));

/** A row whose body was just written: what the wiki has is no longer what it says. */
function withBody(page: DocPage, content: string): DocPage {
  if (page.content === content) return { ...page, status: "ready" };
  return {
    ...page,
    content,
    status: "ready",
    wiki_state: page.wiki_state && "behind",
    updated_at: new Date().toISOString(),
  };
}

/** One document's composer, changed a field at a time and defaulted on first touch. */
function patchParams(
  state: DocsState,
  docId: string,
  patch: Partial<DocComposer>,
): Pick<DocsState, "paramsByDoc"> {
  const current = state.paramsByDoc[docId] ?? NO_DOC_PARAMS;
  return { paramsByDoc: { ...state.paramsByDoc, [docId]: { ...current, ...patch } } };
}

/**
 * An unsaved draft written straight to the page it was typed into.
 *
 * `save()` finds its page through `selectedId`, which is precisely what a workspace switch has to
 * change before it can load anything — so the switch captures the page and the text first and
 * writes them through here instead. Failures are reported and swallowed: the switch is already
 * happening, and there is no screen left to retry on.
 */
async function persistDraft(page: DocPage | undefined, draft: string | null, titles: Record<string, string>): Promise<void> {
  // After the write in flight, if there is one, or the older text could land last.
  while (writing) await writing.catch(() => {});
  const report = (e: unknown) => pushErrorToast(String(e));
  for (const [id, title] of Object.entries(titles)) await setDocPageTitle(id, title).catch(report);
  if (!page || draft === null || draft === page.content) return;
  await setDocPageContent(page.id, draft).catch(report);
}

/** The repository named in the backend's busy marker — `REPO_BUSY::api-gateway`, occasionally with
 *  the trailing quote of the JSON error it travelled in. Same shape as `agentsStore`'s. */
function busyRepoName(error: string): string {
  const at = error.indexOf(REPO_BUSY_MARKER);
  return at < 0 ? "" : error.slice(at + REPO_BUSY_MARKER.length).replace(/"$/, "").trim();
}

/**
 * A document belongs to the workspace it was written in, so switching workspace puts it down.
 *
 * At module scope rather than in the view's effect, for the reason `chainStore` does the same: the
 * wiki is one sub-tab of three and unmounts as soon as the user looks at another, so an effect
 * would not run for the case that matters — the page left open, the tab changed, the workspace
 * changed, and an editor buffer still only in memory. `setWorkspace` writes it before it lets go.
 */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId !== previous.activeWorkspaceId) {
    void useDocsStore.getState().setWorkspace(state.activeWorkspaceId);
  }
});

/** The document is the one open in the wiki on screen, in the workspace it ran in. */
function docOnScreen(get: () => DocsState, docId: string, workspaceId: string | null): boolean {
  const state = get();
  if (state.selectedId !== docId || state.workspaceId !== workspaceId) return false;
  return viewOnScreen("stories") && useUiStore.getState().storiesMode === "wiki";
}
