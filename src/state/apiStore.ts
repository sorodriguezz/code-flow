import { scopeAfter } from "../lib/scopeAfter";
import { create } from "zustand";
import { isForWorkspace, onAppChanged } from "../lib/appChanges";
import {
  apiAddHistory,
  apiClearCookies,
  apiClearHistory,
  apiCreateCollection,
  apiCreateEnvironment,
  apiCreateFolder,
  apiCreateRequest,
  apiDeleteCollection,
  apiDeleteCookie,
  apiDeleteEnvironment,
  apiDeleteFolder,
  apiDeleteHistory,
  apiDeleteRequest,
  apiDuplicateCollection,
  apiMoveCollectionToWorkspace,
  apiSetCollectionScope,
  apiDuplicateEnvironment,
  apiDuplicateRequest,
  apiListCookies,
  apiListEnvironments,
  apiListHistoryMeta,
  apiLoadOpenTabs,
  apiLoadSettings,
  apiLoadTree,
  apiMoveNode,
  apiReorderCollections,
  apiSaveOpenTabs,
  apiSaveSettings,
  apiSealStoredSecrets,
  apiStreamDisconnect,
  apiUpdateCollection,
  apiUpdateEnvironment,
  apiUpdateFolder,
  apiUpdateRequest,
  apiUpsertCookie,
} from "../lib/tauri/apiCommands";
import { getSetting, setSetting } from "../lib/tauri/commands";
import { watchSettings } from "../lib/settingsSync";
// Deliberately NOT a static import of `lib/monacoSetup`. This store is reached from `App.tsx`, so
// anything it imports is in the entry chunk — and monaco-editor is 4 MB of it. The one place that
// needs the namespace is `disposeTabModels`, which resolves it with a dynamic `import()`; see the
// note there for why that costs nothing.
import { translations, type TranslationKey } from "../lib/i18n/translations";
import { pushErrorToast } from "./toastStore";
import { useLanguageStore } from "./languageStore";
import { DEFAULT_GRPC_CALL, useApiRuntimeStore, type GrpcCallState } from "./apiRuntimeStore";
import { useApiModalStore } from "./apiModalStore";
import { useWorkspaceStore } from "./workspaceStore";
import { defaultApiSettings, defaultAuth, defaultRequestSpec } from "../types/api";
import type {
  ApiResponse,
  ApiCollection,
  ApiCookie,
  ApiEnvironment,
  ApiFolder,
  ApiHistoryEntry,
  ApiProtocol,
  ApiRequestRow,
  ApiRequestSpec,
  ApiSettings,
  ApiVariable,
  AuthConfig,
  SavedExample,
  VariableScope,
} from "../types/api";
import { resolve, type VariableContext } from "../lib/api/variables";
import { historySecrets } from "../lib/api/historySecrets";
import { flushAuthoredScripts } from "../lib/api/scriptTrust";
import {
  refreshOAuth2Token,
  resolveOAuth2,
  shouldRefreshOAuth2,
  tokenNetworkOptions,
  type OAuth2Token,
} from "../lib/api/auth";
import { registerIslandApp } from "../lib/islandSync";

/** Global on purpose: timeouts, proxy and certificates are transport configuration, not content. */
const SETTINGS_KEY = "api_settings";

/**
 * Which environment is selected and which requests are open *are* content, so they are stored
 * per workspace — a shared key would put another workspace's tabs back on screen right after
 * the switch that was supposed to leave them behind.
 */
export const activeEnvironmentKey = (workspaceId: string) => `api_active_environment:${workspaceId}`;
// The open tabs live under `api_open_tabs:<workspace>`, a key only the backend builds now — it is
// read and written through `apiLoadOpenTabs`/`apiSaveOpenTabs`, which seal the drafts' credentials.

/**
 * One editor tab in the builder. `requestId: null` is a scratch request — it exists only here
 * and in the persisted tab list until the user saves it into a collection, which is what makes
 * "type a URL, hit Send" work without creating anything.
 */
export interface ApiTab {
  id: string;
  requestId: string | null;
  draft: ApiRequestSpec;
  name: string;
  dirty: boolean;
  /** Where `saveTab` files a scratch request; carried so the save needs no extra argument. */
  collectionId: string | null;
  folderId: string | null;
  /**
   * The row's `updated_at` at the moment this tab last agreed with it — on open, and on every
   * save. What makes "the row changed underneath me" answerable at all: the draft has been edited,
   * so it cannot be compared against anything, but this can.
   */
  rowUpdatedAt?: string;
  /**
   * A teammate's change landed on this request while the tab held unsaved edits.
   *
   * Not the same thing as the conflicts in `collabStore`, which are two *saved* versions the sync
   * layer froze. This one is a draft that only exists here, so no amount of backend bookkeeping
   * could have seen it — and without the flag the next save would quietly overwrite the change
   * that arrived, which is the one outcome collaboration must never produce silently.
   */
  staleAgainst?: string;
  /**
   * A past send being looked at. The next one opened from the history takes this tab's place, the
   * way a folder's preview does; it stays once something is edited in it or it is kept on purpose.
   */
  preview?: boolean;
  /** Which send of the history this tab shows, and the saved request it was of, if it still is one. */
  fromHistory?: { at: string; requestId: string | null };
}

/** A tab that was closed, whole, and where it sat — what «Reabrir» puts back. */
type ClosedTab = { index: number } & ({ kind: "request"; tab: ApiTab } | { kind: "entity"; tab: ApiEntityTab });

/** How many closed tabs can be brought back. */
const CLOSED_TABS_MAX = 20;

/**
 * The editable state of a collection or folder open in a tab.
 *
 * Not the `ApiCollection`/`ApiFolder` row itself: those also carry ids, timestamps and tree
 * position, none of which this screen edits, and a draft holding them would have to be reconciled
 * field by field on save. What is here is exactly what the settings view writes back.
 */
export interface EntityDraft {
  description: string;
  auth: AuthConfig;
  preScript: string;
  postScript: string;
  /** Collections only — a folder has no variable scope of its own, so it stays empty there. */
  variables: ApiVariable[];
}

/**
 * A collection or folder open for editing, alongside the request tabs.
 *
 * Kept in its own list rather than as a variant of `ApiTab`: most of the API client reads
 * `tab.draft` as a request spec, and a union would force every one of those call sites to narrow
 * for a case it has nothing to say about. The two lists share one id space, one `tabOrder` and one
 * `activeTabId` — so a component that looks the active id up in `openTabs` simply finds nothing
 * while a settings tab is focused, which is the state it already renders for.
 */
export interface ApiEntityTab {
  id: string;
  kind: "collection" | "folder";
  /** The row this tab edits. */
  entityId: string;
  /** The collection it lives in — itself, for a collection. Scopes the variable context. */
  collectionId: string;
  /**
   * The row's name. Deliberately outside `draft`: renaming happens in the tree, not here, so the
   * tab label follows the row even while the settings below it hold unsaved edits.
   */
  name: string;
  dirty: boolean;
  draft: EntityDraft;
  /**
   * A tab opened by clicking the row in the tree, there to be looked at on the way past. The next
   * row clicked takes this tab's place instead of adding another, so walking the tree leaves one
   * tab behind, not one per folder. It stops being a preview — and stays — when something is
   * edited in it, when it is double-clicked in the strip, or when it is opened on purpose.
   */
  preview?: boolean;
}

/** Persisted shape of `api_open_tabs`. Versioned so a later change can be migrated, not guessed. */
interface PersistedTabs {
  version: 2;
  tabs: ApiTab[];
  entityTabs: ApiEntityTab[];
  /** Both kinds, in the order they sit in the strip. */
  order: string[];
  activeTabId: string | null;
}

/** What version 1 wrote, before collections and folders could be opened: request tabs only. */
interface PersistedTabsV1 {
  version: 1;
  tabs: ApiTab[];
  activeTabId: string | null;
}

interface ApiState {
  /** Whose data is in the store right now; `null` until the first load. */
  workspaceId: string | null;
  collections: ApiCollection[];
  folders: ApiFolder[];
  requests: ApiRequestRow[];
  environments: ApiEnvironment[];
  /** `null` = "No environment"; the Globals row is always in scope and is never this id. */
  activeEnvironmentId: string | null;
  history: ApiHistoryEntry[];
  cookies: ApiCookie[];
  settings: ApiSettings;
  openTabs: ApiTab[];
  /** Collections and folders open for editing; see `ApiEntityTab` for why they are a second list. */
  entityTabs: ApiEntityTab[];
  /** Every open tab's id, both kinds, in strip order — the only place that order lives. */
  tabOrder: string[];
  activeTabId: string | null;
  /** Closed in this session, newest last. In memory only: a draft can hold credentials. */
  closedTabs: ClosedTab[];
  loading: boolean;

  init: (workspaceId: string) => Promise<void>;
  /**
   * Points the whole API client at another workspace: tears the current one down (live
   * connections included), then loads the new one. A no-op when the workspace is unchanged.
   */
  setWorkspace: (workspaceId: string) => Promise<void>;

  reloadTree: () => Promise<void>;
  reloadEnvironments: () => Promise<void>;
  reloadHistory: () => Promise<void>;
  reloadCookies: () => Promise<void>;

  createCollection: (name: string) => Promise<ApiCollection | null>;
  updateCollection: (collection: ApiCollection) => Promise<void>;
  /** Flips a collection's pin, which is what floats it to the top of the explorer. */
  toggleCollectionPinned: (id: string) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
  duplicateCollection: (id: string) => Promise<void>;
  /** Puts a collection on every workspace's shelf, or takes it back off. */
  /** With `workspaces`, onto those shelves only — see `db::scope_shares`. */
  setCollectionScope: (id: string, global: boolean, workspaces?: string[] | null) => Promise<void>;
  /** Moves a collection to another workspace and files it there. */
  moveCollectionToWorkspace: (id: string, workspaceId: string) => Promise<void>;
  reorderCollections: (ids: string[]) => Promise<void>;

  createFolder: (collectionId: string, parentId: string | null, name: string) => Promise<ApiFolder | null>;
  updateFolder: (folder: ApiFolder) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;

  createRequest: (
    collectionId: string,
    folderId: string | null,
    name: string,
    spec: ApiRequestSpec,
  ) => Promise<ApiRequestRow | null>;
  updateRequest: (request: ApiRequestRow) => Promise<void>;
  deleteRequest: (id: string) => Promise<void>;
  duplicateRequest: (id: string) => Promise<void>;
  moveNode: (
    kind: "folder" | "request",
    id: string,
    collectionId: string,
    parentId: string | null,
    index: number,
  ) => Promise<void>;

  createEnvironment: (name: string) => Promise<ApiEnvironment | null>;
  updateEnvironment: (environment: ApiEnvironment) => Promise<void>;
  deleteEnvironment: (id: string) => Promise<void>;
  duplicateEnvironment: (id: string) => Promise<void>;
  setActiveEnvironment: (id: string | null) => void;
  /** «Proteger»: while it is active, a request that writes asks before it is sent. */
  setEnvironmentProtected: (id: string, on: boolean) => Promise<void>;
  /** Writes one variable's `currentValue`, creating the row if the scope doesn't define it yet. */
  setVariable: (scope: VariableScope, key: string, value: string, collectionId?: string | null, secret?: boolean) => Promise<void>;

  addHistory: (entry: ApiHistoryEntry) => Promise<void>;
  deleteHistory: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;

  upsertCookie: (cookie: ApiCookie) => Promise<void>;
  deleteCookie: (id: string) => Promise<void>;
  clearCookies: () => Promise<void>;

  updateSettings: (patch: Partial<ApiSettings>) => Promise<void>;

  openRequest: (requestId: string) => void;
  openScratchTab: (protocol?: ApiProtocol, target?: { collectionId: string; folderId: string | null }) => string;
  /**
   * A throwaway copy of an open request tab — Postman's "Duplicate Tab".
   *
   * The copy is a *scratch* request: it belongs to no collection until the user saves it, which is
   * the whole point. Forking a saved request to try three different headers against it should cost
   * nothing on disk and leave the original exactly as it was, so the clone deliberately drops the
   * source's `requestId` **and** its `collectionId` — carrying the latter would file the copy on
   * the very next ⌘S without ever asking where it should go.
   *
   * Returns the new tab's id, or `null` when `tabId` is not a request tab (a collection's or
   * folder's settings tab has no spec to copy, and duplicating a row's settings would mean
   * duplicating the row).
   */
  cloneTab: (tabId: string) => string | null;
  /**
   * Opens a collection or folder's settings, or focuses the tab already showing them.
   *
   * Returns the tab id, or `null` when the row is gone — the tree can race a delete from a
   * teammate's pull.
   */
  /** `preview` is the tree row's click: see `ApiEntityTab.preview`. Anything else opens a tab that stays. */
  openEntityTab: (kind: "collection" | "folder", entityId: string, opts?: { preview?: boolean }) => string | null;
  /** Turns a preview tab into one that stays. */
  keepEntityTab: (tabId: string) => void;
  updateEntityDraft: (tabId: string, patch: Partial<EntityDraft>) => void;
  /** Writes the draft back to the row. The only way auth, scripts or variables reach a parent. */
  saveEntityTab: (tabId: string) => Promise<void>;
  closeTab: (tabId: string) => void;
  /** Closes several at once, keeping the focus where it is while that tab survives. */
  closeTabs: (tabIds: string[]) => void;
  /** Puts back the tab closed last, where it was. `false` when there is none. */
  reopenClosedTab: () => boolean;
  /** Moves a tab to a slot of the strip (`0` = first), counted before the move. */
  moveTab: (tabId: string, index: number) => void;
  /** Shows a past send in the history's one preview tab, opening it if there is none. */
  openHistoryTab: (
    entry: { name: string; at: string; requestId: string | null },
    draft: ApiRequestSpec,
  ) => string;
  /** Turns a history preview into a tab that stays. */
  keepTab: (tabId: string) => void;
  setActiveTab: (tabId: string) => void;
  renameTab: (tabId: string, name: string) => void;
  updateDraft: (tabId: string, patch: Partial<ApiRequestSpec>) => void;
  /**
   * Replaces a saved request's example list, in the row and in any tab that has it open.
   *
   * Examples aren't an edit in progress the way the URL or the body are — the tree reads them
   * off the row, so an example that only existed in a draft would be saved into a request the
   * user can't see it under. Capturing or dropping one is therefore its own little save, and it
   * deliberately leaves the tab's other unsaved edits exactly as unsaved as they were.
   *
   * Scratch tabs have no row to write to; their examples ride along in the draft until `saveTab`
   * files the request.
   */
  setRequestExamples: (requestId: string, examples: SavedExample[]) => Promise<void>;
  saveTab: (
    tabId: string,
    target?: { collectionId: string; folderId: string | null },
  ) => Promise<ApiRequestRow | null>;

  /**
   * Brings the open tabs back in line with the tree after a pull.
   *
   * A tab holds its own copy of a request; nothing about reloading the tree touches it. Left alone,
   * an open tab shows the version it was opened with for as long as it stays open — and saving it
   * writes that stale copy back over whatever arrived, with no conflict raised, because the sync
   * layer compares saved rows and the divergence here was never saved.
   *
   * So: a clean tab simply follows its row, because a clean tab *is* a view of that row and has
   * nothing of its own to lose. A dirty one is never touched — it is flagged, and the choice is
   * the user's.
   */
  adoptRemoteChanges: () => void;
  /** Drops this tab's unsaved edits and shows the version that arrived. */
  takeRemoteVersion: (tabId: string) => void;
  /** Keeps the unsaved edits; the next save deliberately overwrites what arrived. */
  keepLocalVersion: (tabId: string) => void;

  variableContext: (collectionId: string | null) => VariableContext;
  effectiveAuthChain: (requestId: string) => (AuthConfig | null)[];
  /** Same walk as `effectiveAuthChain` but rooted in the tab's unsaved draft. */
  authChainForTab: (tabId: string) => (AuthConfig | null)[];
  /**
   * Refreshes the OAuth 2 token a send is about to use when it is missing or (nearly) expired and a
   * refresh token is on hand, writing the new one back where that auth lives. Resolves to an error
   * message for the console, or `null` — a failed refresh never stops the send; the server's 401
   * then says the rest.
   */
  refreshExpiredOAuth2: (
    target: { tabId: string } | { requestId: string },
    ctx: VariableContext,
  ) => Promise<string | null>;
}

/**
 * The load in flight, and the workspace it belongs to.
 *
 * `init()` reloads the entire tree, so it must run once per workspace — but four entry points
 * can be the first to need the data (the API view, the API section of Settings, a
 * command-palette action that opens a request, and the workspace effect in `App`), and none of
 * them can know whether it got there first. Handing every caller the same promise is what keeps
 * that from becoming two concurrent loads; keying it by workspace is what keeps a *switch* from
 * being mistaken for one of those duplicate calls and ignored. A module-level latch is the only
 * place that outlives all four; a ref in any component would be re-created by StrictMode.
 */
let pendingLoad: { workspaceId: string; promise: Promise<void> } | null = null;

/**
 * Which hydration of the store an answer belongs to — bumped by every `init` and every island
 * release/reload, i.e. every time `workspaceId` is (re)assigned.
 *
 * A refresh captures it with the workspace before its first await and drops the answer if either has
 * moved. The workspace alone is not enough: A → B → A puts `workspaceId` back to the value a slow
 * answer from the *first* visit to A was asked under, so it would pass — and paint a tree, history or
 * cookie jar read before whatever the second visit has since loaded or written. Same idea as
 * `searchToken` in `notesStore`.
 */
let loadGeneration = 0;

/** A check for "is this still the context the call started in", taken before the first await. */
function captureContext(workspaceId: string): () => boolean {
  const generation = loadGeneration;
  return () => generation === loadGeneration && useApiStore.getState().workspaceId === workspaceId;
}

/** Resolves once the active workspace's tree, environments, history and cookies are in the store. */
export function ensureApiStoreLoaded(): Promise<void> {
  const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
  // Nothing to scope the data to yet — `App` calls `setWorkspace` as soon as there is one.
  if (workspaceId === null) return Promise.resolve();
  useApiRuntimeStore.getState().init();
  // Imported lazily to keep the cycle (watcher → store → watcher) out of module evaluation: the
  // watcher only touches the store from inside its own functions, all of which run after this.
  void import("../lib/api/sync").then((m) => m.startSyncWatcher());
  return useApiStore.getState().setWorkspace(workspaceId);
}

export const useApiStore = create<ApiState>((set, get) => ({
  workspaceId: null,
  collections: [],
  folders: [],
  requests: [],
  environments: [],
  activeEnvironmentId: null,
  history: [],
  cookies: [],
  settings: defaultApiSettings(),
  openTabs: [],
  entityTabs: [],
  tabOrder: [],
  activeTabId: null,
  closedTabs: [],
  loading: false,

  init: async (workspaceId) => {
    // Set before the first await: everything that persists (the open tabs, the active
    // environment) keys off it, and those writes can land while the load is still running.
    set({ workspaceId, loading: true });
    loadGeneration++;
    const current = captureContext(workspaceId);
    try {
      // Settings and tabs come back through the commands that put their credentials back — a
      // certificate's passphrase and an open draft's token live in the OS credential store now, and
      // the rows only name them (see `db::api_secrets`).
      const [rawSettings, rawEnvironment, rawTabs] = await Promise.all([
        apiLoadSettings().catch(() => null),
        getSetting(activeEnvironmentKey(workspaceId)).catch(() => null),
        apiLoadOpenTabs(workspaceId).catch(() => null),
      ]);

      // Merged over the defaults rather than used as-is, so a field added in a later version
      // arrives populated on an install whose stored blob predates it.
      const stored = parseJson<StoredSettings>(rawSettings, {});
      const migrated = migrateSettings(stored);
      const settings = migrated ?? { ...defaultApiSettings(), ...stored };
      // A migration that only lived in memory would run again on every launch — and would be undone
      // the moment any other setting was written back over it.
      if (migrated !== null) void apiSaveSettings(JSON.stringify(migrated)).catch(() => {});

      const [tree, environments, history, cookies] = await Promise.all([
        apiLoadTree(workspaceId),
        apiListEnvironments(workspaceId),
        apiListHistoryMeta(workspaceId, settings.historyLimit),
        apiListCookies(workspaceId),
      ]);

      // Two switches in quick succession leave two loads in flight; the one whose workspace is
      // no longer selected must not be the one that gets to publish its data — nor, after A → B → A,
      // the first visit's load landing on top of the second's.
      if (!current()) return;

      const restored = parseJson<PersistedTabs | PersistedTabsV1 | null>(rawTabs, null);
      const openTabs =
        restored?.version === 1 || restored?.version === 2 ? restored.tabs.map(rehydrateTab) : [];
      // A collection or folder that was deleted while this workspace was closed leaves a tab with
      // nothing to edit, so the restore drops it rather than waiting for the first save to fail.
      const entityTabs =
        restored?.version === 2
          ? restored.entityTabs.filter(
              (tab) =>
                (tab.kind === "collection" ? tree.collections : tree.folders).some(
                  (row) => row.id === tab.entityId,
                ),
            )
          : [];
      const tabOrder = orderedTabIds(restored?.version === 2 ? restored.order : [], openTabs, entityTabs);
      const activeTabId =
        tabOrder.find((id) => id === restored?.activeTabId) ?? tabOrder[0] ?? null;

      set({
        collections: tree.collections,
        folders: tree.folders,
        requests: tree.requests,
        environments,
        activeEnvironmentId:
          rawEnvironment && environments.some((e) => e.id === rawEnvironment) ? rawEnvironment : null,
        history,
        cookies,
        settings,
        openTabs,
        entityTabs,
        tabOrder,
        activeTabId,
      });
      // The tabs were restored from disk and the tree was just read: a request one of them points
      // at may well have moved on since it was persisted.
      get().adoptRemoteChanges();
      // In the background, and only once per install in practice: whatever an earlier version stored
      // in the clear moves into the OS credential store. Nothing on screen changes — what was loaded
      // above already holds the real values either way.
      void apiSealStoredSecrets().catch(() => {});
    } catch (e) {
      // A failure of a load nobody is waiting for any more is not worth interrupting the new one.
      if (current()) pushErrorToast(String(e));
    } finally {
      if (current()) set({ loading: false });
    }
  },

  setWorkspace: async (workspaceId) => {
    if (pendingLoad?.workspaceId === workspaceId) return pendingLoad.promise;

    // Flush what the debounce still owes the outgoing workspace — and cancel it, because from
    // here on `persistTabs` writes under the incoming workspace's key.
    persistTabs(get);
    for (const tab of get().openTabs) releaseTab(tab.id);
    // The runner and the export sheet are opened against one collection id, and that collection
    // belongs to the workspace being left — staying open would leave them pointed at a row the
    // store is about to drop.
    useApiModalStore.getState().closeApiModal();
    // Cleared rather than left to be overwritten by `init`: for the length of the load the view
    // would otherwise still be showing the workspace the user just left.
    set({
      collections: [],
      folders: [],
      requests: [],
      environments: [],
      activeEnvironmentId: null,
      history: [],
      cookies: [],
      openTabs: [],
      entityTabs: [],
      tabOrder: [],
      activeTabId: null,
      closedTabs: [],
    });

    const promise = get().init(workspaceId).then(async () => {
      // Conflicts are scoped to a workspace and paint its tabs; carrying the old workspace's list
      // across a switch would mark requests that aren't even on screen.
      const { useCollabStore } = await import("./collabStore");
      await useCollabStore.getState().refresh();
    });
    pendingLoad = { workspaceId, promise };
    return promise;
  },

  // ---------- refreshes ----------

  // Every call below is scoped to `workspaceId`; before the first `init` there is none, and no
  // workspace to file a write under, so each one is a no-op rather than a guess.
  //
  // Each also drops its answer when the context it was asked in has gone — see `loadGeneration`: a
  // reload started in workspace A that lands after a switch to B would otherwise leave the store
  // saying B while holding A's rows, and every write after that would be filed under B.
  reloadTree: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    const current = captureContext(workspaceId);
    const tree = await apiLoadTree(workspaceId);
    if (!current()) return;
    set({ collections: tree.collections, folders: tree.folders, requests: tree.requests });
    // The rows an open settings tab edits were just replaced wholesale — including, on an import
    // or a deep duplicate, by rows that no longer exist.
    syncEntityTabs(set, get);
  },

  reloadEnvironments: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    const current = captureContext(workspaceId);
    const environments = await apiListEnvironments(workspaceId);
    if (!current()) return;
    set({ environments });
  },

  reloadHistory: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    const current = captureContext(workspaceId);
    const history = await apiListHistoryMeta(workspaceId, get().settings.historyLimit);
    if (!current()) return;
    set({ history });
  },

  reloadCookies: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    const current = captureContext(workspaceId);
    const cookies = await apiListCookies(workspaceId);
    if (!current()) return;
    set({ cookies });
  },

  // ---------- collections ----------

  createCollection: async (name) => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return null;
    return guarded(async () => {
      const collection = await apiCreateCollection(workspaceId, name);
      set((s) => ({ collections: [...s.collections, collection] }));
      return collection;
    });
  },

  toggleCollectionPinned: async (id) => {
    const collection = get().collections.find((c) => c.id === id);
    if (!collection) return;
    await get().updateCollection({ ...collection, pinned: !collection.pinned });
  },

  updateCollection: async (collection) => {
    const previousName = get().collections.find((c) => c.id === collection.id)?.name;
    await guarded(async () => {
      await apiUpdateCollection(collection);
      set((s) => ({
        collections: s.collections.map((c) => (c.id === collection.id ? collection : c)),
      }));
    });
    // Catches the rename done in the tree and the collection variables a script wrote, both of
    // which land here and would otherwise leave an open settings tab showing the old row.
    syncEntityTabs(set, get);
    // The share carries its own display name — it is what a guest sees while accepting an
    // invitation, before the collection exists on their machine. Best-effort: a rename is not worth
    // failing over a project that happens to be unreachable, and the next round corrects it.
    if (previousName !== undefined && previousName !== collection.name) {
      void renameShareIfShared(collection.id, collection.name);
    }
  },

  deleteCollection: async (id) => {
    await guarded(async () => {
      // For a guest the backend leaves the share and deletes only this copy (see
      // `api_delete_collection`), so the share list changes too — re-read below.
      await apiDeleteCollection(id);
      // The cascade is in SQLite; mirroring it here avoids a full tree reload for a delete.
      const orphaned = get()
        .requests.filter((r) => r.collection_id === id)
        .map((r) => r.id);
      set((s) => ({
        collections: s.collections.filter((c) => c.id !== id),
        folders: s.folders.filter((f) => f.collection_id !== id),
        requests: s.requests.filter((r) => r.collection_id !== id),
      }));
      detachTabs(set, get, orphaned);
      // The cascade took the collection's folders too, so their settings tabs go as well.
      syncEntityTabs(set, get);
      const { useCollabStore } = await import("./collabStore");
      if (useCollabStore.getState().shareFor(id)) await useCollabStore.getState().refresh();
    });
  },

  duplicateCollection: async (id) => {
    await guarded(async () => {
      await apiDuplicateCollection(id);
      // A deep copy creates folders and requests too, so only a full reload is truthful.
      await get().reloadTree();
    });
  },

  setCollectionScope: async (id, global, workspaces = null) => {
    const previous = get().collections;
    set({
      collections: previous.map((c) =>
        c.id === id ? { ...c, scope: scopeAfter(global, workspaces, c.workspace_id) } : c,
      ),
    });
    try {
      await apiSetCollectionScope(id, global, workspaces);
    } catch (error) {
      set({ collections: previous });
      pushErrorToast(String(error));
    }
  },

  moveCollectionToWorkspace: async (id, workspaceId) => {
    await guarded(async () => {
      await apiMoveCollectionToWorkspace(id, workspaceId);
      // The collection leaves the visible set along with its folders and requests, so only a full
      // reload is truthful — the same reason `duplicateCollection` reloads rather than patching.
      await get().reloadTree();
      // The share row's workspace moved with it. The collaboration panel reads that column, so it
      // is showing a stale answer until it is asked again. Imported here rather than at the top of
      // the file for the reason the workspace switch above gives: `collabStore` imports this one.
      const { useCollabStore } = await import("./collabStore");
      void useCollabStore.getState().refresh();
    });
  },

  reorderCollections: async (ids) => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    const previous = get().collections;
    set({ collections: sortByIds(previous, ids) });
    try {
      await apiReorderCollections(workspaceId, ids);
    } catch (e) {
      set({ collections: previous });
      pushErrorToast(String(e));
    }
  },

  // ---------- folders ----------

  createFolder: async (collectionId, parentId, name) =>
    guarded(async () => {
      const folder = await apiCreateFolder(collectionId, parentId, name);
      set((s) => ({ folders: [...s.folders, folder] }));
      return folder;
    }),

  updateFolder: async (folder) => {
    await guarded(async () => {
      await apiUpdateFolder(folder);
      set((s) => ({ folders: s.folders.map((f) => (f.id === folder.id ? folder : f)) }));
    });
    syncEntityTabs(set, get);
  },

  deleteFolder: async (id) => {
    await guarded(async () => {
      await apiDeleteFolder(id);
      const removed = descendantFolderIds(get().folders, id);
      const orphaned = get()
        .requests.filter((r) => r.folder_id !== null && removed.has(r.folder_id))
        .map((r) => r.id);
      set((s) => ({
        folders: s.folders.filter((f) => !removed.has(f.id)),
        requests: s.requests.filter((r) => r.folder_id === null || !removed.has(r.folder_id)),
      }));
      detachTabs(set, get, orphaned);
      syncEntityTabs(set, get);
    });
  },

  // ---------- requests ----------

  createRequest: async (collectionId, folderId, name, spec) =>
    guarded(async () => {
      const request = await apiCreateRequest(
        collectionId,
        folderId,
        name,
        spec.protocol,
        JSON.stringify(spec),
      );
      set((s) => ({ requests: [...s.requests, request] }));
      return request;
    }),

  updateRequest: async (request) => {
    await guarded(async () => {
      const stampedAt = await apiUpdateRequest(request);
      const saved: ApiRequestRow = { ...request, updated_at: stampedAt };
      set((s) => ({
        requests: s.requests.map((r) => (r.id === saved.id ? saved : r)),
        // A rename or an example captured from the tree is still this machine writing the row, so
        // every tab showing it moves to the new version rather than reporting a remote change.
        openTabs: s.openTabs.map((t) =>
          t.requestId === saved.id ? { ...t, rowUpdatedAt: stampedAt } : t,
        ),
      }));
    });
  },

  deleteRequest: async (id) => {
    await guarded(async () => {
      await apiDeleteRequest(id);
      set((s) => ({ requests: s.requests.filter((r) => r.id !== id) }));
      detachTabs(set, get, [id]);
    });
  },

  duplicateRequest: async (id) => {
    await guarded(async () => {
      const copy = await apiDuplicateRequest(id);
      set((s) => ({ requests: [...s.requests, copy] }));
    });
  },

  moveNode: async (kind, id, collectionId, parentId, index) => {
    const previous = { folders: get().folders, requests: get().requests };
    // Applied before the round trip on purpose: a drop that snaps back for 40ms and then lands
    // reads as a bug, so the tree commits immediately and only rolls back on a real failure.
    set(
      kind === "folder"
        ? moveFolderLocally(previous, id, collectionId, parentId, index)
        : { requests: moveRequestLocally(previous.requests, id, collectionId, parentId, index) },
    );
    try {
      const moved = await apiMoveNode(kind, id, collectionId, parentId, index);
      // The move stamped every row it touched so it can travel to a shared collection's members.
      // Those stamps are this machine's own write: the rows take them, and so does every open tab
      // that agreed with the row until now — otherwise the next tree reload would read our own drag
      // as somebody else's edit and flag a tab with unsaved changes as stale.
      const folders = new Set(moved.folders);
      const requests = new Set(moved.requests);
      set((s) => {
        const before = new Map(s.requests.map((r) => [r.id, r.updated_at]));
        return {
          folders: s.folders.map((f) => (folders.has(f.id) ? { ...f, updated_at: moved.stamp } : f)),
          requests: s.requests.map((r) => (requests.has(r.id) ? { ...r, updated_at: moved.stamp } : r)),
          openTabs: s.openTabs.map((t) =>
            t.requestId !== null &&
            requests.has(t.requestId) &&
            t.rowUpdatedAt !== undefined &&
            t.rowUpdatedAt === before.get(t.requestId)
              ? { ...t, rowUpdatedAt: moved.stamp }
              : t,
          ),
        };
      });
    } catch (e) {
      set(previous);
      pushErrorToast(String(e));
      await get().reloadTree().catch(() => {});
    }
  },

  // ---------- environments ----------

  createEnvironment: async (name) => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return null;
    return guarded(async () => {
      const environment = await apiCreateEnvironment(workspaceId, name);
      set((s) => ({ environments: [...s.environments, environment] }));
      return environment;
    });
  },

  updateEnvironment: async (environment) => {
    await guarded(async () => {
      await apiUpdateEnvironment(environment);
      set((s) => ({
        environments: s.environments.map((e) => (e.id === environment.id ? environment : e)),
      }));
    });
  },

  deleteEnvironment: async (id) => {
    await guarded(async () => {
      await apiDeleteEnvironment(id);
      set((s) => ({ environments: s.environments.filter((e) => e.id !== id) }));
      if (get().activeEnvironmentId === id) get().setActiveEnvironment(null);
    });
  },

  duplicateEnvironment: async (id) => {
    await guarded(async () => {
      const copy = await apiDuplicateEnvironment(id);
      set((s) => ({ environments: [...s.environments, copy] }));
    });
  },

  setActiveEnvironment: (id) => {
    const workspaceId = get().workspaceId;
    set({ activeEnvironmentId: id });
    if (workspaceId === null) return;
    void setSetting(activeEnvironmentKey(workspaceId), id ?? "").catch(() => {});
  },

  setEnvironmentProtected: async (id, on) => {
    const environment = get().environments.find((e) => e.id === id);
    if (environment) await get().updateEnvironment({ ...environment, protected: on });
  },

  setVariable: async (scope, key, value, collectionId, secret = false) => {
    if (scope === "collection") {
      const collection = get().collections.find((c) => c.id === collectionId);
      if (!collection) return;
      const variables = upsertVariable(parseVariables(collection.variables), key, value, secret);
      await get().updateCollection({ ...collection, variables: JSON.stringify(variables) });
      return;
    }
    const { environments, activeEnvironmentId } = get();
    const target =
      scope === "global"
        ? environments.find((e) => e.is_global)
        : environments.find((e) => e.id === activeEnvironmentId);
    if (!target) return;
    const variables = upsertVariable(parseVariables(target.variables), key, value, secret);
    await get().updateEnvironment({ ...target, variables: JSON.stringify(variables) });
  },

  // ---------- history ----------

  addHistory: async (entry) => {
    await guarded(async () => {
      // Stored without its credentials (see `api_add_history`), and kept here as stored: a replay
      // from memory must not show a token that a replay from disk would not.
      const stored = await apiAddHistory(entry, historySecrets(get()));
      // Only the newest three rows keep their snapshot in memory; older ones are stripped down to
      // the metadata the list actually draws (name, method, url, status, duration, size).
      //
      // A snapshot is `JSON.stringify({ request, response })` with the response body clipped at
      // `HISTORY_BODY_LIMIT` — up to ~200 KB of text, ~400 KB of V8 heap, plus every saved example
      // of the request it was sent from. `historyLimit` defaults to 500, so a session spent
      // hammering a chatty endpoint accumulated up to a hundred megabytes of response text that
      // nothing on screen renders. `apiListHistoryMeta` was written specifically to avoid loading
      // these, and this put them straight back for every send made this session.
      //
      // Three rather than none because `HistoryList.restore` documents a real property: reopening
      // a send you just made costs no round trip. Nothing is lost past the third — the blob was
      // written to disk by `apiAddHistory` on the line above, and `restore` already falls back to
      // `apiGetHistorySnapshot` for any row whose in-memory copy is empty, which is how every row
      // from a previous session is reopened today.
      set((s) => ({
        history: [
          stored,
          ...s.history.map((h, i) => (i < 2 || h.snapshot === "" ? h : { ...h, snapshot: "" })),
        ].slice(0, s.settings.historyLimit),
      }));
    });
  },

  deleteHistory: async (id) => {
    await guarded(async () => {
      await apiDeleteHistory(id);
      set((s) => ({ history: s.history.filter((h) => h.id !== id) }));
    });
  },

  clearHistory: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    await guarded(async () => {
      await apiClearHistory(workspaceId);
      set({ history: [] });
    });
  },

  // ---------- cookies ----------

  upsertCookie: async (cookie) => {
    await guarded(async () => {
      await apiUpsertCookie(cookie);
      set((s) => {
        const index = s.cookies.findIndex(
          (c) => c.domain === cookie.domain && c.path === cookie.path && c.name === cookie.name,
        );
        if (index < 0) return { cookies: [...s.cookies, cookie] };
        const cookies = [...s.cookies];
        cookies[index] = cookie;
        return { cookies };
      });
    });
  },

  deleteCookie: async (id) => {
    await guarded(async () => {
      await apiDeleteCookie(id);
      set((s) => ({ cookies: s.cookies.filter((c) => c.id !== id) }));
    });
  },

  clearCookies: async () => {
    const workspaceId = get().workspaceId;
    if (workspaceId === null) return;
    await guarded(async () => {
      await apiClearCookies(workspaceId);
      set({ cookies: [] });
    });
  },

  // ---------- settings ----------

  updateSettings: async (patch) => {
    const settings = { ...get().settings, ...patch };
    set({ settings });
    await apiSaveSettings(JSON.stringify(settings)).catch((e) => pushErrorToast(String(e)));
  },

  // ---------- tabs ----------

  openRequest: (requestId) => {
    const existing = get().openTabs.find((tab) => tab.requestId === requestId);
    if (existing) {
      get().setActiveTab(existing.id);
      return;
    }
    const row = get().requests.find((r) => r.id === requestId);
    if (!row) return;
    const tab: ApiTab = {
      id: newId(),
      requestId,
      draft: parseSpec(row),
      name: row.name,
      dirty: false,
      collectionId: row.collection_id,
      folderId: row.folder_id,
      rowUpdatedAt: row.updated_at,
    };
    set((s) => ({ openTabs: [...s.openTabs, tab], tabOrder: [...s.tabOrder, tab.id], activeTabId: tab.id }));
    persistTabs(get);
  },

  openScratchTab: (protocol = "http", target) => {
    const tab: ApiTab = {
      id: newId(),
      requestId: null,
      draft: defaultRequestSpec(protocol),
      name: "",
      dirty: false,
      collectionId: target?.collectionId ?? null,
      folderId: target?.folderId ?? null,
    };
    set((s) => ({ openTabs: [...s.openTabs, tab], tabOrder: [...s.tabOrder, tab.id], activeTabId: tab.id }));
    persistTabs(get);
    return tab.id;
  },

  cloneTab: (tabId) => {
    const source = get().openTabs.find((tab) => tab.id === tabId);
    if (!source) return null;
    const clone: ApiTab = {
      id: newId(),
      // The three fields that make it temporary — see the interface for why `collectionId` goes
      // too, and not just `requestId`.
      requestId: null,
      collectionId: null,
      folderId: null,
      // A deep copy, not a spread. `ApiRequestSpec` is nested several levels down — headers,
      // params, body, auth, the four per-protocol blocks, examples — and a shallow copy would
      // leave the clone editing the *same* arrays as the tab it came from, so typing a header
      // into one would appear in both. The JSON round trip rather than `structuredClone` because
      // a spec is exactly what `saveTab` stringifies into the row: anything a round trip would
      // lose was never going to be persisted either.
      draft: JSON.parse(JSON.stringify(source.draft)) as ApiRequestSpec,
      name: copyName(source.name),
      // Dirty from birth: nothing about this tab is on disk, so the unsaved dot is simply true.
      dirty: true,
      // `rowUpdatedAt` and `staleAgainst` are left off on purpose. Both answer "has the row moved
      // underneath me", and a scratch tab has no row to have moved — copying the source's stamps
      // would have the clone claim to be in step with a request it is not a view of.
    };
    set((s) => {
      const at = s.tabOrder.indexOf(tabId);
      const tabOrder = [...s.tabOrder];
      // Right next to what it came from, the way every editor opens a duplicate. Appending would
      // put it at the far end of a strip that scrolls — out of sight of the gesture that made it,
      // even though `RequestTabs` would then scroll it back into view.
      tabOrder.splice(at < 0 ? tabOrder.length : at + 1, 0, clone.id);
      return { openTabs: [...s.openTabs, clone], tabOrder, activeTabId: clone.id };
    });
    persistTabs(get);
    return clone.id;
  },

  openEntityTab: (kind, entityId, opts) => {
    const preview = opts?.preview === true;
    const existing = get().entityTabs.find((tab) => tab.kind === kind && tab.entityId === entityId);
    if (existing) {
      if (!preview && existing.preview) get().keepEntityTab(existing.id);
      get().setActiveTab(existing.id);
      return existing.id;
    }
    const fresh = readEntity(get(), kind, entityId);
    if (fresh === null) return null;
    const tab: ApiEntityTab = { id: newId(), kind, entityId, dirty: false, ...fresh, ...(preview ? { preview } : {}) };
    // The preview already on the strip gives up its slot, so the new one appears where the eye
    // already is rather than at the far end. One with edits is never a preview (editing keeps it),
    // but it is checked anyway: replacing it would throw those edits away.
    const replaced = preview ? get().entityTabs.find((entry) => entry.preview && !entry.dirty) : undefined;
    if (replaced) {
      set((s) => ({
        entityTabs: s.entityTabs.map((entry) => (entry.id === replaced.id ? tab : entry)),
        tabOrder: s.tabOrder.map((id) => (id === replaced.id ? tab.id : id)),
        activeTabId: tab.id,
      }));
      persistTabs(get);
      releaseTab(replaced.id);
      return tab.id;
    }
    set((s) => ({
      entityTabs: [...s.entityTabs, tab],
      tabOrder: [...s.tabOrder, tab.id],
      activeTabId: tab.id,
    }));
    persistTabs(get);
    return tab.id;
  },

  keepEntityTab: (tabId) => {
    if (!get().entityTabs.some((tab) => tab.id === tabId && tab.preview)) return;
    set((s) => ({
      entityTabs: s.entityTabs.map((tab) => (tab.id === tabId ? { ...tab, preview: undefined } : tab)),
    }));
    persistTabs(get);
  },

  updateEntityDraft: (tabId, patch) => {
    set((s) => ({
      entityTabs: s.entityTabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        const draft = { ...tab.draft, ...patch };
        // Typing in a preview keeps it: the next click in the tree must not take the edits away.
        return { ...tab, draft, dirty: entityDirty(s, tab, draft), preview: undefined };
      }),
    }));
    schedulePersistTabs(get);
  },

  saveEntityTab: async (tabId) => {
    const tab = get().entityTabs.find((entry) => entry.id === tabId);
    if (!tab) return;
    // A script typed here is trusted from the keystroke for this session and written down a moment
    // later; a save is the moment not to leave that to the debounce. See `lib/api/scriptTrust.ts`.
    void flushAuthoredScripts().catch(() => {});
    const { description, auth, preScript, postScript, variables } = tab.draft;
    // An `inherit` at this level configures nothing, which is exactly what the empty string means
    // in the column — writing the config out would make the level a decision the chain stops at.
    const authJson = auth.type === "inherit" ? "" : JSON.stringify(auth);

    if (tab.kind === "collection") {
      const collection = get().collections.find((c) => c.id === tab.entityId);
      if (!collection) return;
      await get().updateCollection({
        ...collection,
        description,
        auth: authJson,
        pre_script: preScript,
        post_script: postScript,
        variables: JSON.stringify(variables),
      });
    } else {
      const folder = get().folders.find((f) => f.id === tab.entityId);
      if (!folder) return;
      await get().updateFolder({
        ...folder,
        description,
        auth: authJson,
        pre_script: preScript,
        post_script: postScript,
      });
    }

    set((s) => ({
      entityTabs: s.entityTabs.map((entry) =>
        // Identity, not `id` alone: anything typed while the write was in flight replaced the
        // draft object, and clearing the flag then would mark those keystrokes saved without
        // them ever having been written.
        entry.id === tabId ? { ...entry, dirty: entityDirty(s, entry, entry.draft) } : entry,
      ),
    }));
    persistTabs(get);
  },

  closeTab: (tabId) => get().closeTabs([tabId]),

  closeTabs: (tabIds) => {
    const { openTabs, entityTabs, tabOrder: before, activeTabId } = get();
    const closing = new Set(tabIds.filter((id) => before.includes(id)));
    if (closing.size === 0) return;
    const tabOrder = before.filter((id) => !closing.has(id));
    // Focus the neighbour that visually takes the closed tab's place, browser-style.
    const successor =
      activeTabId !== null && closing.has(activeTabId)
        ? (before.slice(before.indexOf(activeTabId)).find((id) => !closing.has(id)) ?? tabOrder[tabOrder.length - 1] ?? null)
        : activeTabId;
    const closed: ClosedTab[] = [];
    before.forEach((id, index) => {
      if (!closing.has(id)) return;
      const request = openTabs.find((tab) => tab.id === id);
      const entity = entityTabs.find((tab) => tab.id === id);
      if (request) closed.push({ index, kind: "request", tab: request });
      else if (entity) closed.push({ index, kind: "entity", tab: entity });
    });
    set((s) => ({
      openTabs: openTabs.filter((tab) => !closing.has(tab.id)),
      entityTabs: entityTabs.filter((tab) => !closing.has(tab.id)),
      tabOrder,
      activeTabId: successor,
      closedTabs: [...s.closedTabs, ...closed].slice(-CLOSED_TABS_MAX),
    }));
    persistTabs(get);
    for (const id of closing) releaseTab(id);
  },

  reopenClosedTab: () => {
    for (;;) {
      const { closedTabs, openTabs, entityTabs, requests } = get();
      const last = closedTabs[closedTabs.length - 1];
      if (!last) return false;
      set({ closedTabs: closedTabs.slice(0, -1) });
      // Opened again some other way since: going to it is what was asked for.
      const already =
        last.kind === "entity"
          ? entityTabs.find((tab) => tab.kind === last.tab.kind && tab.entityId === last.tab.entityId)
          : openTabs.find((tab) => last.tab.requestId !== null && tab.requestId === last.tab.requestId);
      if (already) {
        get().setActiveTab(already.id);
        return true;
      }
      // Its collection or folder was deleted: there is nothing left to edit, so the one before it.
      if (last.kind === "entity" && readEntity(get(), last.tab.kind, last.tab.entityId) === null) continue;
      const id = newId();
      const at = Math.min(last.index, get().tabOrder.length);
      set((s) => {
        const tabOrder = [...s.tabOrder];
        tabOrder.splice(at, 0, id);
        if (last.kind === "entity") {
          return { entityTabs: [...s.entityTabs, { ...last.tab, id, preview: undefined }], tabOrder, activeTabId: id };
        }
        const gone = last.tab.requestId !== null && !requests.some((r) => r.id === last.tab.requestId);
        const tab: ApiTab = gone
          ? { ...last.tab, id, requestId: null, collectionId: null, folderId: null, dirty: true }
          : { ...last.tab, id };
        return { openTabs: [...s.openTabs, tab], tabOrder, activeTabId: id };
      });
      // A clean tab is a view of its row, which may have moved on while it was closed.
      get().adoptRemoteChanges();
      persistTabs(get);
      return true;
    }
  },

  moveTab: (tabId, index) => {
    const { tabOrder } = get();
    const from = tabOrder.indexOf(tabId);
    if (from < 0) return;
    const next = tabOrder.filter((id) => id !== tabId);
    // Taking the tab out first shifts every later slot down by one.
    next.splice(Math.max(0, Math.min(index > from ? index - 1 : index, next.length)), 0, tabId);
    if (next.every((id, at) => id === tabOrder[at])) return;
    set({ tabOrder: next });
    persistTabs(get);
  },

  openHistoryTab: (entry, draft) => {
    const tab: ApiTab = {
      id: newId(),
      requestId: null,
      draft: { ...defaultRequestSpec(draft.protocol), ...draft },
      name: entry.name,
      // Nothing of the user's is in it yet: closing it, or opening the next one, loses nothing.
      dirty: false,
      collectionId: null,
      folderId: null,
      preview: true,
      fromHistory: { at: entry.at, requestId: entry.requestId },
    };
    const replaced = get().openTabs.find((open) => open.preview && !open.dirty);
    set((s) => ({
      openTabs: replaced ? s.openTabs.map((open) => (open.id === replaced.id ? tab : open)) : [...s.openTabs, tab],
      tabOrder: replaced ? s.tabOrder.map((id) => (id === replaced.id ? tab.id : id)) : [...s.tabOrder, tab.id],
      activeTabId: tab.id,
    }));
    persistTabs(get);
    if (replaced) releaseTab(replaced.id);
    return tab.id;
  },

  keepTab: (tabId) => {
    if (!get().openTabs.some((tab) => tab.id === tabId && tab.preview)) return;
    set((s) => ({
      openTabs: s.openTabs.map((tab) => (tab.id === tabId ? { ...tab, preview: undefined, dirty: true } : tab)),
    }));
    persistTabs(get);
  },

  setActiveTab: (tabId) => {
    if (get().activeTabId === tabId) return;
    set({ activeTabId: tabId });
    persistTabs(get);
  },

  renameTab: (tabId, name) => {
    set((s) => ({
      openTabs: s.openTabs.map((tab) => (tab.id === tabId ? { ...tab, name, preview: undefined, dirty: requestDirty(s.requests, { ...tab, name }) } : tab)),
    }));
    schedulePersistTabs(get);
  },

  updateDraft: (tabId, patch) => {
    set((s) => ({
      openTabs: s.openTabs.map((tab) => {
        if (tab.id !== tabId) return tab;
        // Editing a preview keeps it: the next one opened must not take the edits away.
        const next = { ...tab, draft: { ...tab.draft, ...patch }, preview: undefined };
        return { ...next, dirty: requestDirty(s.requests, next) };
      }),
    }));
    schedulePersistTabs(get);
  },

  setRequestExamples: async (requestId, examples) => {
    const row = get().requests.find((r) => r.id === requestId);
    if (!row) return;
    // Patched onto the *stored* spec, not the draft: whatever the user is editing in the tab
    // stays out of the row until they actually save it.
    const updated: ApiRequestRow = {
      ...row,
      spec: JSON.stringify({ ...parseSpec(row), examples }),
    };
    await get().updateRequest(updated);
    set((s) => ({
      openTabs: s.openTabs.map((tab) =>
        tab.requestId === requestId ? { ...tab, draft: { ...tab.draft, examples } } : tab,
      ),
    }));
    persistTabs(get);
  },

  saveTab: async (tabId, target) => {
    const tab = get().openTabs.find((t) => t.id === tabId);
    if (!tab) return null;
    // Same as `saveEntityTab`: what the editor authored is written down as trusted now, not later.
    void flushAuthoredScripts().catch(() => {});
    const spec = JSON.stringify(tab.draft);

    return guarded(async () => {
      if (tab.requestId) {
        const row = get().requests.find((r) => r.id === tab.requestId);
        if (!row) return null;
        const updated: ApiRequestRow = {
          ...row,
          name: tab.name || row.name,
          protocol: tab.draft.protocol,
          method: tab.draft.method,
          url: tab.draft.url,
          spec,
        };
        // The stamp comes back from the write: keeping the tab on a timestamp the row does not
        // actually have would make its own save look like somebody else's change one tick later.
        const stampedAt = await apiUpdateRequest(updated);
        const saved: ApiRequestRow = { ...updated, updated_at: stampedAt };
        set((s) => ({
          requests: s.requests.map((r) => (r.id === saved.id ? saved : r)),
          openTabs: s.openTabs.map((t) =>
            t.id === tabId
              ? // Against the row just written: whatever was typed while the write was in flight
                // is still unsaved, and says so.
                { ...t, dirty: requestDirty([saved], t), rowUpdatedAt: stampedAt, staleAgainst: undefined }
              : t,
          ),
        }));
        persistTabs(get);
        return saved;
      }

      const collectionId = target?.collectionId ?? tab.collectionId;
      // A scratch tab with nowhere to go isn't an error: it's the UI's cue to open the
      // "Save to collection" picker and call back with a target.
      if (!collectionId) return null;
      const folderId = target ? target.folderId : tab.folderId;
      const created = await apiCreateRequest(
        collectionId,
        folderId,
        tab.name || translate("api.untitledRequest"),
        tab.draft.protocol,
        spec,
      );
      set((s) => ({
        requests: [...s.requests, created],
        openTabs: s.openTabs.map((t) =>
          t.id === tabId
            ? {
                ...t,
                requestId: created.id,
                name: created.name,
                dirty: false,
                collectionId,
                folderId,
                rowUpdatedAt: created.updated_at,
                staleAgainst: undefined,
                preview: undefined,
                fromHistory: undefined,
              }
            : t,
        ),
      }));
      persistTabs(get);
      return created;
    });
  },

  adoptRemoteChanges: () => {
    const { openTabs, requests } = get();
    let touched = false;

    const next = openTabs.map((tab) => {
      if (tab.requestId === null) return tab;
      const row = requests.find((r) => r.id === tab.requestId);

      // Deleted by whoever else has it. The draft is the user's only copy now, so the tab becomes
      // a scratch one rather than closing — the same trade `detachTabs` makes for a local delete.
      if (!row) {
        touched = true;
        return { ...tab, requestId: null, collectionId: null, folderId: null, dirty: true };
      }

      // Nothing moved, or this machine is the one that moved it.
      if (tab.rowUpdatedAt === undefined || row.updated_at === tab.rowUpdatedAt) return tab;

      if (tab.dirty) {
        // Already flagged against this exact version — re-flagging would only churn the render.
        if (tab.staleAgainst === row.updated_at) return tab;
        touched = true;
        return { ...tab, staleAgainst: row.updated_at };
      }

      // Clean: the tab is a view of the row, so it follows it. Compared before replacing, because
      // an identical draft swapped for an identical draft is a re-render of the whole builder for
      // nothing — and that is what a heartbeat would turn into a flicker.
      const incoming = parseSpec(row);
      if (JSON.stringify(incoming) === JSON.stringify(tab.draft) && row.name === tab.name) {
        return { ...tab, rowUpdatedAt: row.updated_at };
      }
      touched = true;
      return {
        ...tab,
        draft: incoming,
        name: row.name,
        collectionId: row.collection_id,
        folderId: row.folder_id,
        rowUpdatedAt: row.updated_at,
        staleAgainst: undefined,
      };
    });

    if (touched) {
      set({ openTabs: next });
      persistTabs(get);
    }
    // Outside the guard: the settings tabs have their own idea of what changed, and a pull that
    // only touched a collection's auth leaves `touched` false here.
    syncEntityTabs(set, get);
  },

  takeRemoteVersion: (tabId) => {
    const tab = get().openTabs.find((t) => t.id === tabId);
    const row = tab?.requestId ? get().requests.find((r) => r.id === tab.requestId) : undefined;
    if (!tab || !row) return;
    set((s) => ({
      openTabs: s.openTabs.map((t) =>
        t.id === tabId
          ? {
              ...t,
              draft: parseSpec(row),
              name: row.name,
              dirty: false,
              rowUpdatedAt: row.updated_at,
              staleAgainst: undefined,
            }
          : t,
      ),
    }));
    persistTabs(get);
  },

  keepLocalVersion: (tabId) => {
    const row = (() => {
      const tab = get().openTabs.find((t) => t.id === tabId);
      return tab?.requestId ? get().requests.find((r) => r.id === tab.requestId) : undefined;
    })();
    if (!row) return;
    // Moving to the incoming version *without* taking its content is the whole point: the tab keeps
    // its edits, and the next save is understood as deliberately replacing what arrived rather than
    // as a fresh collision to ask about again.
    set((s) => ({
      openTabs: s.openTabs.map((t) =>
        t.id === tabId ? { ...t, rowUpdatedAt: row.updated_at, staleAgainst: undefined } : t,
      ),
    }));
    persistTabs(get);
  },

  // ---------- scope assembly ----------

  variableContext: (collectionId) => {
    const { environments, activeEnvironmentId, collections } = get();
    const environment = environments.find((e) => e.id === activeEnvironmentId && !e.is_global);
    const globals = environments.find((e) => e.is_global);
    const collection = collections.find((c) => c.id === collectionId);
    return {
      local: {},
      data: {},
      environment: parseVariables(environment?.variables),
      collection: parseVariables(collection?.variables),
      global: parseVariables(globals?.variables),
      collectionId,
    };
  },

  effectiveAuthChain: (requestId) => {
    const row = get().requests.find((r) => r.id === requestId);
    if (!row) return [];
    return [parseSpec(row).auth, ...ancestorAuth(get, row.collection_id, row.folder_id)];
  },

  authChainForTab: (tabId) => {
    const tab = get().openTabs.find((t) => t.id === tabId);
    if (!tab) return [];
    return [tab.draft.auth, ...ancestorAuth(get, tab.collectionId, tab.folderId)];
  },

  refreshExpiredOAuth2: async (target, ctx) => {
    const owner = authOwners(get(), target).find((entry) => entry.auth !== null && entry.auth.type !== "inherit");
    if (!owner || owner.auth === null || owner.auth.type !== "oauth2") return null;
    const auth = owner.auth;
    const resolved = resolveOAuth2(auth.oauth2, (text) => resolve(text, ctx));
    if (!shouldRefreshOAuth2(resolved)) return null;

    // One refresh per owner at a time: two tabs sending under the same collection's auth must not
    // both spend the refresh token — providers that rotate it revoke the family on reuse.
    const key = `${owner.kind}:${owner.id}`;
    let flight = refreshesInFlight.get(key);
    if (!flight) {
      flight = refreshOAuth2Token(resolved, tokenNetworkOptions(get().settings)).finally(() =>
        refreshesInFlight.delete(key),
      );
      refreshesInFlight.set(key, flight);
    }
    let token: OAuth2Token;
    try {
      token = await flight;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }

    const withToken = (config: AuthConfig): AuthConfig =>
      config.type !== "oauth2"
        ? config
        : {
            ...config,
            oauth2: {
              ...config.oauth2,
              accessToken: token.accessToken,
              // Unchanged means the response carried none; keep what was stored, template and all.
              refreshToken:
                token.refreshToken === resolved.refreshToken ? config.oauth2.refreshToken : token.refreshToken,
              expiresAt: token.expiresAt,
            },
          };

    // Written back where the auth lives, the way "Get New Access Token" would have: into the tab's
    // draft for a request's own auth, into the saved row for a runner's request, a folder or the
    // collection.
    switch (owner.kind) {
      case "draft":
        get().updateDraft(owner.id, { auth: withToken(auth) });
        break;
      case "request": {
        const row = get().requests.find((r) => r.id === owner.id);
        if (!row) break;
        await get().updateRequest({ ...row, spec: JSON.stringify({ ...parseSpec(row), auth: withToken(auth) }) });
        // A tab showing this request carries the token too, so its next save doesn't put the old
        // one back.
        set((s) => ({
          openTabs: s.openTabs.map((tab) =>
            tab.requestId === owner.id ? { ...tab, draft: { ...tab.draft, auth: withToken(tab.draft.auth) } } : tab,
          ),
        }));
        break;
      }
      case "folder": {
        const folder = get().folders.find((f) => f.id === owner.id);
        if (folder) await get().updateFolder({ ...folder, auth: JSON.stringify(withToken(auth)) });
        break;
      }
      case "collection": {
        const collection = get().collections.find((c) => c.id === owner.id);
        if (collection) await get().updateCollection({ ...collection, auth: JSON.stringify(withToken(auth)) });
        break;
      }
    }
    return null;
  },
}));

/** Refreshes in progress, by the owner of the auth being refreshed. */
const refreshesInFlight = new Map<string, Promise<OAuth2Token>>();

interface AuthOwner {
  kind: "draft" | "request" | "folder" | "collection";
  /** The tab id for `draft`, otherwise the row id. */
  id: string;
  auth: AuthConfig | null;
}

/**
 * The auth chain with who holds each level — request (or its tab's draft), folders innermost first,
 * then the collection. The same walk as `ancestorAuth`; kept beside it so the two stay one order.
 */
function authOwners(state: ApiState, target: { tabId: string } | { requestId: string }): AuthOwner[] {
  let head: AuthOwner;
  let collectionId: string | null;
  let folderId: string | null;
  if ("tabId" in target) {
    const tab = state.openTabs.find((t) => t.id === target.tabId);
    if (!tab) return [];
    head = { kind: "draft", id: tab.id, auth: tab.draft.auth };
    collectionId = tab.collectionId;
    folderId = tab.folderId;
  } else {
    const row = state.requests.find((r) => r.id === target.requestId);
    if (!row) return [];
    head = { kind: "request", id: row.id, auth: parseSpec(row).auth };
    collectionId = row.collection_id;
    folderId = row.folder_id;
  }
  const owners: AuthOwner[] = [head];
  const seen = new Set<string>();
  let current = folderId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const folder = state.folders.find((f) => f.id === current);
    if (!folder) break;
    owners.push({ kind: "folder", id: folder.id, auth: parseAuth(folder.auth) });
    current = folder.parent_id;
  }
  const collection = state.collections.find((c) => c.id === collectionId);
  if (collection) owners.push({ kind: "collection", id: collection.id, auth: parseAuth(collection.auth) });
  return owners;
}

/** Keeps a shared collection's remote label in step with a local rename, silently. */
async function renameShareIfShared(collectionId: string, name: string) {
  const { useCollabStore } = await import("./collabStore");
  const share = useCollabStore.getState().shareFor(collectionId);
  if (share === null) return;
  // The share's own project, not the settings default. A guest has no default — so this used to
  // return here and leave the label everyone else reads stuck on the name it was shared under.
  const url = share.project_url.trim();
  if (url === "") return;
  const { supabaseRenameShare } = await import("../lib/tauri/apiCommands");
  await supabaseRenameShare(url, collectionId, name).catch(() => {});
  await useCollabStore.getState().refresh();
}

// ---------------------------------------------------------------------------
// Tab persistence
// ---------------------------------------------------------------------------

/**
 * Draft edits arrive per keystroke, and `api_open_tabs` carries the whole workbench — writing it
 * on every one would mean a SQLite round trip per character. Structural changes (open, close,
 * focus, save) write straight through; edits coalesce into a trailing write.
 */
const PERSIST_DEBOUNCE_MS = 600;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * What a duplicate is called.
 *
 * The suffix is **not** translated, and that is deliberate: `db::api_queries::duplicate_request`
 * builds the same `"{name} copy"` in Rust for the tree's own Duplicate, and translating it here
 * would make the two ways of copying a request disagree about what the copy is named — in Spanish
 * only, which is the kind of difference nobody would think to look for.
 *
 * An unnamed tab stays unnamed rather than becoming "copy": the strip renders an empty name as
 * "Untitled request", and a tab called "copy" of nothing says less than that does.
 */
function copyName(name: string): string {
  return name ? `${name} copy` : "";
}

function persistTabs(get: () => ApiState): Promise<void> {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const { workspaceId, openTabs, entityTabs, tabOrder, activeTabId } = get();
  if (workspaceId === null) return Promise.resolve();
  const payload: PersistedTabs = {
    version: 2,
    tabs: openTabs,
    entityTabs,
    order: tabOrder,
    activeTabId,
  };
  // Through the command that moves each draft's credentials into the OS credential store: a tab
  // holds the same token its request does, and an unsaved one may hold a token nothing else does.
  return apiSaveOpenTabs(workspaceId, JSON.stringify(payload)).then(
    () => {},
    () => {},
  );
}

function schedulePersistTabs(get: () => ApiState) {
  if (persistTimer !== null) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistTabs(get);
  }, PERSIST_DEBOUNCE_MS);
}

/**
 * Everything a tab owns outside this store: its live socket, its runtime buffers and its Monaco
 * models.
 *
 * A tab is the last owner of all three; whether it goes away because the user closed it or because
 * the workspace it belonged to was left behind, skipping this keeps the connection open and the
 * response body in memory for the rest of the session.
 */
function releaseTab(tabId: string) {
  const runtime = useApiRuntimeStore.getState();
  const connection = runtime.connections[tabId];
  if (connection) void apiStreamDisconnect(connection.id).catch(() => {});
  runtime.disposeTab(tabId);
  disposeTabModels(tabId);
}

/**
 * The URI schemes whose models an API tab owns. Every one of these paths is built from a tab id by
 * one of the request panels:
 *
 *   `cf-api:/body/<tab>`                        BodyPanel
 *   `cf-api:/graphql/<tab>.graphql`             GraphqlPanel (and `<tab>.variables.json`)
 *   `cf-api-auth:/<tab>/jwt-<kind>.json`        AuthPanel / EntitySettingsView
 *   `cf-api-script:/<tab>/<kind>.js`            ScriptsPanel
 *   `inmemory://api-response/<tab>/pretty|raw`  ResponsePanel
 *   `inmemory://api-snippet/<tab>`              CodeSnippetPanel
 *
 * `cf-editor:` is deliberately absent, and so is `cf-db:`: the file editor sweeps its own models
 * against the set of files *it* has open, and under the keep-mounted policy it and the DB explorer
 * are alive at the same time as this view. Disposing another owner's live model does not fail
 * here — it fails the next time that owner touches it, somewhere else entirely.
 */
const TAB_MODEL_SCHEMES = new Set(["cf-api", "cf-api-auth", "cf-api-script", "inmemory"]);

/**
 * Disposes the models a closed tab left behind.
 *
 * They are not collected on their own. `@monaco-editor/react` creates a model per `path` and only
 * ever disposes the one an editor is still holding when it unmounts — so of a tab's six-odd
 * buffers, the panel that happened to be on screen at close is the only one that goes away, and
 * everything the user tabbed *through* (the body, the two GraphQL buffers, both script buffers,
 * the other body rendering) stays live for the rest of the session.
 *
 * Two guards, and both are load-bearing:
 *
 *  1. **Deferred a turn.** `closeTab` calls this straight after `set()`, and React has not
 *     re-rendered yet — the panels are still mounted, still holding these models. Disposing one
 *     under a live editor throws on its next layout, not here.
 *  2. **Never an attached model.** Whatever is still on screen after that turn belongs to an
 *     editor that outlived the close (a tab strip mid-animation, a panel React kept), and the
 *     library disposes its own current model at unmount anyway.
 */
function disposeTabModels(tabId: string) {
  setTimeout(() => {
    // Resolved here rather than imported at the top of the file, which is what keeps monaco-editor
    // out of the entry chunk (see the note where that import used to be). It costs nothing at
    // runtime: reaching this line means an API tab existed, which means `ApiView`'s chunk — and
    // monaco with it — is already resolved, so this is a module-cache hit. The `await` adds one
    // microtask to a callback that is already a turn late by design.
    void import("../lib/monacoSetup").then(({ monaco }) => {
      const attached = new Set(
        monaco.editor.getEditors().map((editor) => editor.getModel()?.uri.toString() ?? ""),
      );
      for (const model of monaco.editor.getModels()) {
        if (!TAB_MODEL_SCHEMES.has(model.uri.scheme)) continue;
        if (!pathOwnedBy(model.uri.path, tabId)) continue;
        if (attached.has(model.uri.toString())) continue;
        model.dispose();
      }
    });
  }, 0);
}

/**
 * Whether a model URI's path was built from this tab id.
 *
 * Segment-wise rather than `includes`, so one tab id can never match another's path, and with the
 * `<tab>.graphql` / `<tab>.variables.json` stems allowed as a prefix. Tab ids are `tab-<base36>-
 * <base36>` (see `newId`), so they contain neither `/` nor `.` and the split is unambiguous.
 */
function pathOwnedBy(path: string, tabId: string): boolean {
  return path
    .split("/")
    .some((segment) => segment === tabId || segment.startsWith(`${tabId}.`));
}

/**
 * The stored settings blob, which is whatever shape the version that wrote it used — including
 * fields this one has since dropped.
 */
export type StoredSettings = Partial<ApiSettings> & {
  syncCursors?: unknown;
  supabaseUrl?: string;
  supabaseReady?: boolean;
  supabaseCheckedAt?: string;
};

/**
 * Brings a settings blob written by an earlier version up to the current shape, or returns `null`
 * when there is nothing to do.
 *
 * Two migrations, applied in order, because an install that has been here since before the
 * collaboration rework needs both.
 *
 * 1. `syncCursors` — a per-workspace cursor map that the collection-shaped sync replaced with a
 *    column in `api_shared_collections`. Its presence means the blob predates the rework, and
 *    therefore that its `syncAuto: false` is the *old default*, not a choice anyone made. Merged
 *    over the new defaults it silently left background sync off, which for a collaboration feature
 *    means edits that never reach anyone, with nothing on screen to say why.
 * 2. `supabaseUrl` — the single project, from before this machine could be on several. It becomes
 *    the first entry of the list, carrying its verdict with it, so the connection every existing
 *    share points at is still named on screen after the upgrade. An empty one migrates to an empty
 *    list rather than to a nameless entry: never having set a project up is the normal state for
 *    someone who only ever accepted invitations.
 */
export function migrateSettings(stored: StoredSettings): ApiSettings | null {
  let blob = stored;
  let migrated = false;

  if ("syncCursors" in blob) {
    const { syncCursors: _retired, ...rest } = blob;
    blob = { ...rest, syncAuto: defaultApiSettings().syncAuto };
    migrated = true;
  }

  if ("supabaseUrl" in blob) {
    const { supabaseUrl, supabaseReady, supabaseCheckedAt, ...rest } = blob;
    const url = (supabaseUrl ?? "").trim();
    blob = {
      ...rest,
      supabaseProjects:
        url === ""
          ? []
          : [{ url, ready: supabaseReady ?? false, checkedAt: supabaseCheckedAt ?? "" }],
    };
    migrated = true;
  }

  return migrated ? { ...defaultApiSettings(), ...blob } : null;
}

/** A tab written by an older version can be missing spec fields the editor now reads. */
function rehydrateTab(tab: ApiTab): ApiTab {
  return { ...tab, draft: { ...defaultRequestSpec(tab.draft?.protocol ?? "http"), ...tab.draft } };
}

/**
 * The strip order, repaired against the tabs that actually survived the restore.
 *
 * The stored order is authoritative for the tabs it still names; anything it has lost (a v1 blob,
 * which has no order at all) falls in behind it. Without the second half a tab would exist in the
 * store and render nowhere, which reads as data loss.
 */
function orderedTabIds(stored: string[], tabs: ApiTab[], entityTabs: ApiEntityTab[]): string[] {
  const live = new Set<string>([...tabs.map((t) => t.id), ...entityTabs.map((t) => t.id)]);
  const order = stored.filter((id) => live.has(id));
  const placed = new Set(order);
  for (const id of live) if (!placed.has(id)) order.push(id);
  return order;
}

/**
 * The current settings of a collection or folder, in the shape a tab edits them in.
 *
 * The auth default differs by kind on purpose. A folder sits under something, so "nothing
 * configured here" is `inherit` — keep looking upwards. A collection is the top of the chain, so
 * the same empty column means `none`: there is nothing above it to inherit from, and offering the
 * word would promise a lookup that cannot happen.
 */
function readEntity(
  state: ApiState,
  kind: "collection" | "folder",
  entityId: string,
): { name: string; collectionId: string; draft: EntityDraft } | null {
  if (kind === "collection") {
    const row = state.collections.find((c) => c.id === entityId);
    if (!row) return null;
    const stored = parseAuth(row.auth);
    return {
      name: row.name,
      collectionId: row.id,
      draft: {
        description: row.description,
        // An `inherit` here can only have come from an import that carried one; folded into
        // `none` so the type picker never shows a value it doesn't offer.
        auth: stored === null || stored.type === "inherit" ? defaultAuth("none") : stored,
        preScript: row.pre_script,
        postScript: row.post_script,
        variables: parseVariables(row.variables),
      },
    };
  }
  const row = state.folders.find((f) => f.id === entityId);
  if (!row) return null;
  return {
    name: row.name,
    collectionId: row.collection_id,
    draft: {
      description: row.description,
      auth: parseAuth(row.auth) ?? defaultAuth("inherit"),
      preScript: row.pre_script,
      postScript: row.post_script,
      // A folder has no variable scope of its own; the tab never shows the panel.
      variables: [],
    },
  };
}

/**
 * Brings the open settings tabs back in line with the tree.
 *
 * Same contract as `adoptRemoteChanges` has for requests, with one difference: the name is not
 * part of the draft, so it follows the row even on a dirty tab — renaming happens in the tree, and
 * a tab still labelled with the old name after a rename looks like a second, stale copy.
 *
 * A tab whose row is gone is closed rather than detached. There is no scratch equivalent of a
 * collection to fall back to, and a draft with nothing to save into is not worth keeping on screen.
 */
function syncEntityTabs(set: (partial: Partial<ApiState>) => void, get: () => ApiState) {
  if (get().entityTabs.length === 0) return;

  // Removal first, and through `closeTab`, so the strip order and the focused tab are picked by
  // the one function that knows how — then the refresh below only sees survivors.
  for (const tab of get().entityTabs) {
    if (readEntity(get(), tab.kind, tab.entityId) === null) get().closeTab(tab.id);
  }

  let touched = false;
  const next = get().entityTabs.map((tab) => {
    const fresh = readEntity(get(), tab.kind, tab.entityId);
    if (fresh === null) return tab;
    if (tab.dirty) {
      if (tab.name === fresh.name) return tab;
      touched = true;
      return { ...tab, name: fresh.name };
    }
    // Compared before replacing: an identical draft swapped for an identical draft re-renders the
    // whole settings view for nothing, which a sync heartbeat would turn into a flicker.
    if (tab.name === fresh.name && JSON.stringify(tab.draft) === JSON.stringify(fresh.draft)) {
      return tab;
    }
    touched = true;
    return { ...tab, name: fresh.name, collectionId: fresh.collectionId, draft: fresh.draft };
  });

  if (!touched) return;
  set({ entityTabs: next });
  persistTabs(get);
}

/**
 * Turns the tabs of deleted requests back into scratch tabs instead of closing them: the user's
 * unsaved edits are in the draft, and silently discarding them on a delete elsewhere in the tree
 * is the kind of data loss nobody forgives.
 */
function detachTabs(
  set: (partial: Partial<ApiState>) => void,
  get: () => ApiState,
  deletedRequestIds: string[],
) {
  const gone = new Set(deletedRequestIds);
  const affected = get().openTabs.some((tab) => tab.requestId !== null && gone.has(tab.requestId));
  if (!affected) return;
  set({
    openTabs: get().openTabs.map((tab) =>
      tab.requestId !== null && gone.has(tab.requestId)
        ? { ...tab, requestId: null, collectionId: null, folderId: null, dirty: true }
        : tab,
    ),
  });
  persistTabs(get);
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

function moveRequestLocally(
  requests: ApiRequestRow[],
  id: string,
  collectionId: string,
  parentId: string | null,
  index: number,
): ApiRequestRow[] {
  const moving = requests.find((r) => r.id === id);
  if (!moving) return requests;
  const others = requests.filter((r) => r.id !== id);
  const moved: ApiRequestRow = { ...moving, collection_id: collectionId, folder_id: parentId };
  const siblings = others
    .filter((r) => r.collection_id === collectionId && r.folder_id === parentId)
    .sort((a, b) => a.sort_order - b.sort_order);
  siblings.splice(clamp(index, siblings.length), 0, moved);
  return renumber([...others, moved], siblings);
}

function moveFolderLocally(
  tree: { folders: ApiFolder[]; requests: ApiRequestRow[] },
  id: string,
  collectionId: string,
  parentId: string | null,
  index: number,
): { folders: ApiFolder[]; requests: ApiRequestRow[] } {
  const moving = tree.folders.find((f) => f.id === id);
  if (!moving) return tree;
  const others = tree.folders.filter((f) => f.id !== id);
  const moved: ApiFolder = { ...moving, collection_id: collectionId, parent_id: parentId };
  const siblings = others
    .filter((f) => f.collection_id === collectionId && f.parent_id === parentId)
    .sort((a, b) => a.sort_order - b.sort_order);
  siblings.splice(clamp(index, siblings.length), 0, moved);

  let folders = renumber([...others, moved], siblings);
  let requests = tree.requests;
  // Dragging a folder across collections takes its whole subtree with it; without this the
  // moved children would keep pointing at the old collection until the next reload.
  if (moving.collection_id !== collectionId) {
    const subtree = descendantFolderIds(folders, id);
    folders = folders.map((f) => (subtree.has(f.id) ? { ...f, collection_id: collectionId } : f));
    requests = requests.map((r) =>
      r.folder_id !== null && subtree.has(r.folder_id) ? { ...r, collection_id: collectionId } : r,
    );
  }
  return { folders, requests };
}

/** Rewrites `sort_order` for the destination's children only; everything else keeps its own. */
function renumber<T extends { id: string; sort_order: number }>(all: T[], ordered: T[]): T[] {
  const positions = new Map(ordered.map((item, position) => [item.id, position]));
  return all.map((item) => {
    const position = positions.get(item.id);
    return position === undefined ? item : { ...item, sort_order: position };
  });
}

function clamp(index: number, length: number): number {
  return Math.max(0, Math.min(index, length));
}

/** `id` itself plus every folder beneath it. */
function descendantFolderIds(folders: ApiFolder[], id: string): Set<string> {
  const found = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parent_id !== null && found.has(folder.parent_id) && !found.has(folder.id)) {
        found.add(folder.id);
        grew = true;
      }
    }
  }
  return found;
}

/** Anything `ids` doesn't mention keeps its relative order at the end, as the backend does. */
function sortByIds<T extends { id: string; sort_order: number }>(items: T[], ids: string[]): T[] {
  const position = new Map(ids.map((id, index) => [id, index]));
  const rank = (item: T) => position.get(item.id) ?? Number.MAX_SAFE_INTEGER;
  return [...items]
    .sort((a, b) => rank(a) - rank(b))
    .map((item, index) => ({ ...item, sort_order: index }));
}

/** Request auth first, then each folder up to the root, then the collection. */
function ancestorAuth(
  get: () => ApiState,
  collectionId: string | null,
  folderId: string | null,
): (AuthConfig | null)[] {
  const { folders, collections } = get();
  return ancestorAuthIn(folders, collections, collectionId, folderId);
}

/**
 * The auth a request inherits — its folders' innermost first, then its collection's — from any
 * tree, not only the one this store holds: a flow runs requests of a workspace that may not be the
 * one the API tab has open (`lib/api/savedRequest.ts`).
 */
export function ancestorAuthIn(
  folders: ApiFolder[],
  collections: ApiCollection[],
  collectionId: string | null,
  folderId: string | null,
): (AuthConfig | null)[] {
  const chain: (AuthConfig | null)[] = [];
  const seen = new Set<string>();
  let current = folderId;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const folder = folders.find((f) => f.id === current);
    if (!folder) break;
    chain.push(parseAuth(folder.auth));
    current = folder.parent_id;
  }
  const collection = collections.find((c) => c.id === collectionId);
  chain.push(collection ? parseAuth(collection.auth) : null);
  return chain;
}

// ---------------------------------------------------------------------------
// JSON blobs
// ---------------------------------------------------------------------------

/**
 * Whether a request tab holds anything its row does not — its draft or its name compared with what
 * is saved, not a flag set by the first keystroke. A flag stayed up after an edit was undone, and
 * the tab kept asking to be saved with nothing to save (user report, 2026-11-18). A scratch tab has
 * no row to agree with: anything in it is unsaved, which is what being edited at all means here.
 */
export function requestDirty(requests: ApiRequestRow[], tab: Pick<ApiTab, "requestId" | "name" | "draft">): boolean {
  if (!tab.requestId) return true;
  const row = requests.find((r) => r.id === tab.requestId);
  if (!row) return true;
  return (tab.name || row.name) !== row.name || !sameValue(tab.draft, savedSpec(row));
}

/** [`requestDirty`] for a collection or folder tab, against its row as `readEntity` reads it. */
function entityDirty(state: ApiState, tab: ApiEntityTab, draft: EntityDraft): boolean {
  const saved = readEntity(state, tab.kind, tab.entityId);
  return saved === null || !sameValue(draft, saved.draft);
}

/** The parsed spec of a row, once per row object: the dirty check runs on every keystroke, and a
 *  row is replaced, never mutated, when it changes. */
const SAVED_SPECS = new WeakMap<ApiRequestRow, ApiRequestSpec>();
function savedSpec(row: ApiRequestRow): ApiRequestSpec {
  let spec = SAVED_SPECS.get(row);
  if (!spec) {
    spec = parseSpec(row);
    SAVED_SPECS.set(row, spec);
  }
  return spec;
}

/** Structural equality for JSON-shaped values. A key holding `undefined` counts as absent, the way
 *  it does once the draft is written as JSON. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((item, i) => sameValue(item, other[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!sameValue(left[key], right[key])) return false;
  }
  return true;
}

/** A row whose `spec` is corrupt still opens, as an empty request of its protocol. */
export function parseSpec(row: ApiRequestRow): ApiRequestSpec {
  const fallback = defaultRequestSpec(row.protocol);
  return { ...fallback, ...parseJson<Partial<ApiRequestSpec>>(row.spec, {}) };
}

export function parseAuth(json: string): AuthConfig | null {
  return parseJson<AuthConfig | null>(json, null);
}

export function parseVariables(json: string | undefined): ApiVariable[] {
  const parsed = parseJson<ApiVariable[]>(json ?? null, []);
  return Array.isArray(parsed) ? parsed : [];
}

function upsertVariable(variables: ApiVariable[], key: string, value: string, secret = false): ApiVariable[] {
  const index = variables.findIndex((variable) => variable.key === key);
  if (index < 0) {
    return [
      ...variables,
      {
        id: newId(),
        key,
        initialValue: "",
        currentValue: value,
        secret,
        enabled: true,
        description: "",
      },
    ];
  }
  const next = [...variables];
  // One already secret stays so, whatever the caller knows of the new value.
  next[index] = { ...next[index], currentValue: value, enabled: true, secret: next[index].secret || secret };
  return next;
}

export function parseJson<T>(raw: string | null, fallback: T): T {
  if (raw === null || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

/** Same lookup `useT()` does, minus the hook — a store isn't a component. */
function translate(key: TranslationKey): string {
  const language = useLanguageStore.getState().language;
  return translations[language][key] ?? translations.en[key] ?? key;
}

/** Every store action funnels its failure into one toast; nothing here is worth a modal. */
async function guarded<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (e) {
    pushErrorToast(String(e));
    return null;
  }
}

function newId(): string {
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The collections, environments, history and cookies belong to the workspace, so a switch swaps
 * them — and takes the previous workspace's live WebSocket and MQTT connections and open request
 * tabs down with them, which is teardown this store owns.
 *
 * # Why this is in the store and not in `App`
 *
 * It *was* in `App`, in one effect that switched this store, `dbStore` and `remoteStore` together — and an effect in `App` runs
 * in the **main window only**. A satellite holds its own workspace and picks it from its own title
 * bar (see `SatelliteApp`), so a detached API client window changed workspace and then went on
 * showing — and writing to — the one it was opened in. Nothing announced that: the tree simply did
 * not change, which reads as "the collections are global" rather than as a bug.
 *
 * `notesStore` and `diagramsStore` had already moved their copy of this rule into their own files
 * for the neighbouring reason — a rule kept in `App` is a rule the next store gets shipped without —
 * and the same move fixes both problems at once, because a subscription lives in whichever webview
 * loaded the store rather than in the one window that renders `App`.
 *
 * # The guard
 *
 * The one `App` carried, and it earns its place: a store that has never hydrated has nothing to show
 * from the wrong workspace and nothing to tear down, so switching it here would re-introduce the
 * eager load the lazy view exists to avoid — three full tree loads and about seventeen IPC round
 * trips in front of the first frame, for views the user may never open at all. `workspaceId` is the
 * store's own record of having hydrated (every `init` sets it before its first await); `loading`
 * covers the sliver where a first load is in flight but has not written it yet.
 *
 * A null workspace is skipped rather than switched to, exactly as `App` skipped it: `setWorkspace`
 * takes an id, and there is no tree to load without one.
 */
useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeWorkspaceId === previous.activeWorkspaceId) return;
  if (state.activeWorkspaceId === null) return;
  const { workspaceId, loading } = useApiStore.getState();
  if (workspaceId === null && !loading) return;
  void useApiStore.getState().setWorkspace(state.activeWorkspaceId);
});

/** While the API client is in an island the island owns its tree and tabs; this window's copy stops
 *  persisting, lets go of its tabs and is read again on the way back — see `lib/islandSync`. */
/**
 * A chat's model changed the API client (`lib/appChanges`): the part it changed is read again —
 * collections, folders and requests, the environments, or the cookies. Sending a request changes
 * none of them, so it reads nothing (its history entry arrives the way a send from here does).
 */
onAppChanged("api", (change) => {
  const state = useApiStore.getState();
  if (!isForWorkspace(change, state.workspaceId)) return;
  const { command } = change;
  if (/environment/.test(command)) void state.reloadEnvironments().catch(() => {});
  else if (/cookie/.test(command)) void state.reloadCookies().catch(() => {});
  else if (/history/.test(command)) void state.reloadHistory().catch(() => {});
  else if (API_TREE_WRITE.test(command)) void state.reloadTree().catch(() => {});
});
const API_TREE_WRITE = /^api_(create|update|delete|duplicate|move|reorder|import|resolve_conflict|set_collection_scope)/;

registerIslandApp(["api:requests"], {
  isLoaded: () => useApiStore.getState().workspaceId !== null || useApiStore.getState().loading,
  flush: () => persistTabs(useApiStore.getState),
  release: () => {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = null;
    for (const tab of useApiStore.getState().openTabs) releaseTab(tab.id);
    useApiModalStore.getState().closeApiModal();
    pendingLoad = null;
    loadGeneration++;
    useApiStore.setState({
      workspaceId: null,
      loading: false,
      openTabs: [],
      entityTabs: [],
      tabOrder: [],
      activeTabId: null,
      closedTabs: [],
    });
  },
  reload: () => {
    pendingLoad = null;
    loadGeneration++;
    useApiStore.setState({ workspaceId: null, loading: false });
    return ensureApiStoreLoaded();
  },
  handoff: {
    key: "api:runtime",
    snapshot: snapshotApiRuntime,
    adopt: (data) => adoptApiRuntime(data as ApiRuntimeHandoff),
  },
});

/**
 * What the API client's tabs hold only in memory (`apiRuntimeStore`) — the response that just came
 * back above all — carried across to the window that takes the client over. See `lib/islandSync`.
 *
 * Not carried: what is in flight. A send, a socket or a gRPC call belongs to the window that started
 * it, and that window lets go of its tabs (`releaseTab`) as the client leaves — a live connection
 * comes over as its transcript, closed, to be connected again here.
 */
interface ApiRuntimeHandoff {
  workspaceId: string;
  responses: Record<string, ApiResponse>;
  exampleViews: ApiRuntimeSlice["exampleViews"];
  tabView: ApiRuntimeSlice["tabView"];
  messages: ApiRuntimeSlice["messages"];
  grpcServices: ApiRuntimeSlice["grpcServices"];
  graphqlSchemas: ApiRuntimeSlice["graphqlSchemas"];
  grpcCalls: Record<string, { response: GrpcCallState["response"]; error: string | null }>;
  consoleLines: ApiRuntimeSlice["consoleLines"];
  runnerReport: ApiRuntimeSlice["runnerReport"];
}
type ApiRuntimeSlice = ReturnType<typeof useApiRuntimeStore.getState>;

function pickTabs<T>(record: Record<string, T>, ids: Set<string>, keep: (value: T) => boolean = () => true): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, value] of Object.entries(record)) if (ids.has(id) && keep(value)) out[id] = value;
  return out;
}

function snapshotApiRuntime(): ApiRuntimeHandoff | null {
  const { workspaceId, openTabs } = useApiStore.getState();
  if (!workspaceId) return null;
  const ids = new Set(openTabs.map((tab) => tab.id));
  const rt = useApiRuntimeStore.getState();
  const grpcCalls: ApiRuntimeHandoff["grpcCalls"] = {};
  for (const [id, call] of Object.entries(rt.grpcCalls)) {
    if (ids.has(id) && (call.response || call.error)) grpcCalls[id] = { response: call.response, error: call.error };
  }
  const snap: ApiRuntimeHandoff = {
    workspaceId,
    responses: pickTabs(rt.responses, ids, (r) => r !== null) as Record<string, ApiResponse>,
    exampleViews: pickTabs(rt.exampleViews, ids),
    tabView: pickTabs(rt.tabView, ids),
    messages: pickTabs(rt.messages, ids, (list) => list.length > 0),
    grpcServices: pickTabs(rt.grpcServices, ids),
    graphqlSchemas: pickTabs(rt.graphqlSchemas, ids),
    grpcCalls,
    consoleLines: rt.consoleLines,
    runnerReport: rt.runnerReport,
  };
  const empty =
    [snap.responses, snap.exampleViews, snap.tabView, snap.messages, snap.grpcServices, snap.graphqlSchemas, grpcCalls].every(
      (record) => Object.keys(record).length === 0,
    ) &&
    snap.consoleLines.length === 0 &&
    snap.runnerReport === null;
  return empty ? null : snap;
}

async function adoptApiRuntime(snap: ApiRuntimeHandoff | null): Promise<void> {
  if (!snap || snap.workspaceId !== useWorkspaceStore.getState().activeWorkspaceId) return;
  await ensureApiStoreLoaded();
  const { workspaceId, openTabs } = useApiStore.getState();
  // Switched elsewhere while loading: these answers belong to tabs that are not on screen.
  if (workspaceId !== snap.workspaceId) return;
  const ids = new Set(openTabs.map((tab) => tab.id));
  useApiRuntimeStore.setState((rt) => {
    const grpcCalls = { ...rt.grpcCalls };
    for (const [id, call] of Object.entries(pickTabs(snap.grpcCalls, ids))) {
      // A call this window has started since is newer than the one handed over.
      if (!rt.grpcCalls[id]?.callId) grpcCalls[id] = { ...DEFAULT_GRPC_CALL, ...rt.grpcCalls[id], ...call };
    }
    return {
      // This window's own wins wherever it has one: anything here is newer than the snapshot.
      responses: { ...pickTabs(snap.responses, ids), ...pickTabs(rt.responses, ids, (r) => r !== null), ...omitIds(rt.responses, ids) },
      exampleViews: { ...pickTabs(snap.exampleViews, ids), ...rt.exampleViews },
      tabView: { ...pickTabs(snap.tabView, ids), ...rt.tabView },
      messages: { ...pickTabs(snap.messages, ids), ...pickTabs(rt.messages, ids, (list) => list.length > 0), ...omitIds(rt.messages, ids) },
      grpcServices: { ...pickTabs(snap.grpcServices, ids), ...rt.grpcServices },
      graphqlSchemas: { ...pickTabs(snap.graphqlSchemas, ids), ...rt.graphqlSchemas },
      grpcCalls,
      consoleLines: rt.consoleLines.length > 0 ? rt.consoleLines : snap.consoleLines,
      runnerReport: rt.runnerReport ?? snap.runnerReport,
    };
  });
}

/** The entries of `record` for ids outside `ids` — left exactly as they were. */
function omitIds<T>(record: Record<string, T>, ids: Set<string>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [id, value] of Object.entries(record)) if (!ids.has(id)) out[id] = value;
  return out;
}

/**
 * Network, proxy and certificates are edited in two places — the client's own settings, in
 * whichever window holds the API app, and Settings › API in the main one — and requests are sent
 * with this window's copy. A detached client kept sending through a proxy Settings had since removed.
 *
 * Only once this window has loaded the store: before that there is nothing to keep current, and
 * `init` will read the row anyway. Merged over the defaults exactly as `init` does.
 */
watchSettings([SETTINGS_KEY], async () => {
  const { workspaceId, loading } = useApiStore.getState();
  if (workspaceId === null && !loading) return;
  // A failed read keeps what is in memory: falling back to the defaults would drop a working proxy
  // on a hiccup, which is worse than being one edit behind.
  const raw = await apiLoadSettings().catch(() => undefined);
  if (raw === undefined) return;
  const stored = parseJson<StoredSettings>(raw, {});
  useApiStore.setState({ settings: migrateSettings(stored) ?? { ...defaultApiSettings(), ...stored } });
});
