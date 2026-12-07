import { create } from "zustand";
import { getSettings, setSetting } from "../lib/tauri/commands";
import { translate } from "./languageStore";
import { pushErrorToast } from "./toastStore";
import { arrangeProfile, profileById, type WorkProfileId } from "../lib/workProfiles";

export type LayoutKey =
  | "sidebarWidth"
  | "graphDiffWidth"
  | "changesListWidth"
  | "settingsNavWidth"
  | "editorTreeWidth"
  | "editorChangesWidth"
  | "editorPanelHeight"
  | "graphColRefs"
  | "graphColAuthor"
  | "graphColHash"
  | "graphColDate"
  | "graphColMessage"
  | "aiPanelWidth"
  | "terminalPanelHeight"
  | "apiSidebarWidth"
  | "apiSnippetWidth"
  | "apiResponseHeight"
  | "dbSidebarWidth"
  | "dbResultHeight"
  | "dbAiWidth"
  | "agentsListWidth"
  | "agentsRosterWidth"
  | "storiesListWidth"
  | "storiesRailWidth"
  | "wikiListWidth"
  | "wikiPublishWidth"
  | "huReviewSourceWidth"
  | "huReviewStoryHeight"
  | "huReviewPublishWidth"
  | "huReviewDraftDescWidth"
  | "huReviewDraftCriteriaWidth"
  | "remoteSidebarWidth"
  | "remoteDetailsWidth"
  | "remoteSftpLocalWidth"
  | "notesSidebarWidth"
  | "notesOutlineWidth"
  | "diagramsSidebarWidth"
  | "flowsSidebarWidth"
  | "architectureSidebarWidth"
  | "architectureEditorWidth"
  | "architecturePanelWidth"
  | "vaultSidebarWidth"
  | "chatSidebarWidth"
  | "dbmlEditorWidth"
  | "dbmlInspectorWidth"
  | "dbmlConsoleHeight"
  | "pipelinesListWidth"
  | "toolboxListWidth"
  | "pipelinesGraphHeight"
  | "servicesListWidth"
  | "containersListWidth"
  | "kubeTopologySideWidth"
  | "designLayersWidth"
  | "designSideWidth";

const STORAGE_KEYS: Record<LayoutKey, string> = {
  sidebarWidth: "layout_sidebar_width",
  graphDiffWidth: "layout_graph_diff_width",
  changesListWidth: "layout_changes_list_width",
  settingsNavWidth: "layout_settings_nav_width",
  editorTreeWidth: "layout_editor_tree_width",
  editorChangesWidth: "layout_editor_changes_width",
  editorPanelHeight: "layout_editor_panel_height",
  graphColRefs: "layout_graph_col_refs",
  graphColAuthor: "layout_graph_col_author",
  graphColHash: "layout_graph_col_hash",
  graphColDate: "layout_graph_col_date",
  graphColMessage: "layout_graph_col_message",
  aiPanelWidth: "layout_ai_panel_width",
  terminalPanelHeight: "layout_terminal_panel_height",
  apiSidebarWidth: "layout_api_sidebar_width",
  apiSnippetWidth: "layout_api_snippet_width",
  apiResponseHeight: "layout_api_response_height",
  dbSidebarWidth: "layout_db_sidebar_width",
  dbResultHeight: "layout_db_result_height",
  dbAiWidth: "layout_db_ai_width",
  agentsListWidth: "layout_agents_list_width",
  agentsRosterWidth: "layout_agents_roster_width",
  storiesListWidth: "layout_stories_list_width",
  storiesRailWidth: "layout_stories_rail_width",
  wikiListWidth: "layout_wiki_list_width",
  wikiPublishWidth: "layout_wiki_publish_width",
  huReviewSourceWidth: "layout_hu_review_source_width",
  huReviewStoryHeight: "layout_hu_review_story_height",
  huReviewPublishWidth: "layout_hu_review_publish_width",
  huReviewDraftDescWidth: "layout_hu_review_draft_desc_width",
  huReviewDraftCriteriaWidth: "layout_hu_review_draft_criteria_width",
  remoteSidebarWidth: "layout_remote_sidebar_width",
  remoteDetailsWidth: "layout_remote_details_width",
  remoteSftpLocalWidth: "layout_remote_sftp_local_width",
  notesSidebarWidth: "layout_notes_sidebar_width",
  notesOutlineWidth: "layout_notes_outline_width",
  diagramsSidebarWidth: "layout_diagrams_sidebar_width",
  flowsSidebarWidth: "layout_flows_sidebar_width",
  architectureSidebarWidth: "layout_architecture_sidebar_width",
  architectureEditorWidth: "layout_architecture_editor_width",
  architecturePanelWidth: "layout_architecture_panel_width",
  vaultSidebarWidth: "layout_vault_sidebar_width",
  chatSidebarWidth: "layout_chat_sidebar_width",
  dbmlEditorWidth: "layout_dbml_editor_width",
  dbmlInspectorWidth: "layout_dbml_inspector_width",
  dbmlConsoleHeight: "layout_dbml_console_height",
  pipelinesListWidth: "layout_pipelines_list_width",
  toolboxListWidth: "layout_toolbox_list_width",
  pipelinesGraphHeight: "layout_pipelines_graph_height",
  servicesListWidth: "layout_services_list_width",
  containersListWidth: "layout_containers_list_width",
  kubeTopologySideWidth: "layout_kube_topology_side_width",
  designLayersWidth: "layout_design_layers_width",
  designSideWidth: "layout_design_side_width",
};

export const LAYOUT_DEFAULTS: Record<LayoutKey, number> = {
  sidebarWidth: 256,
  graphDiffWidth: 440,
  changesListWidth: 288,
  settingsNavWidth: 208,
  editorTreeWidth: 260,
  editorChangesWidth: 300,
  // The Problems / results panel under the editor groups.
  editorPanelHeight: 220,
  graphColRefs: 200,
  graphColAuthor: 130,
  graphColHash: 70,
  graphColDate: 70,
  graphColMessage: 360,
  // A findings document needs the room: at 340 its header and action bar left the findings a sliver.
  aiPanelWidth: 440,
  terminalPanelHeight: 260,
  apiSidebarWidth: 288,
  apiSnippetWidth: 420,
  apiResponseHeight: 320,
  dbSidebarWidth: 300,
  dbResultHeight: 340,
  // The console assistant, which is a column beside the query rather than a bar above it. Wider
  // than the AI panel's 340 because what it holds is a conversation *and* the SQL it proposes:
  // a statement wrapped at 340px is unreadable, and reading the statement is the point.
  dbAiWidth: 380,
  agentsListWidth: 320,
  agentsRosterWidth: 300,
  storiesListWidth: 300,
  // Wider than the agent roster: this rail holds four dependent dropdowns whose values are Azure
  // paths ("Proyecto\Área\Subárea"), which are unreadable truncated.
  storiesRailWidth: 320,
  wikiListWidth: 260,
  wikiPublishWidth: 280,
  // The review board's outer columns. Only these two are stored: the middle one is what the other
  // two leave, so giving it a width of its own would mean three numbers that have to keep adding
  // up to the window — and a window resize would have to arbitrate between them.
  huReviewSourceWidth: 360,
  // How far the Story tab's read-only blocks scroll before the pane does. Stored because how much
  // of a description is worth seeing at once is a property of the descriptions a team writes, not
  // of the app — and re-dragging it on every work item would make it worth nothing.
  huReviewStoryHeight: 288,
  huReviewPublishWidth: 304,
  // The draft board's first two columns; the tasks pane takes whatever is left, for the same
  // reason the review's middle pane does — three stored widths would have to keep adding up to
  // the window, and a window resize would have to arbitrate between them.
  huReviewDraftDescWidth: 420,
  huReviewDraftCriteriaWidth: 460,
  // Wider than the database explorer's: a host row carries three hover actions to the right of
  // its name, and at 300 the name is what gets truncated to make room for them.
  remoteSidebarWidth: 260,
  // Wider than the host tree: this one holds label-and-control rows, and at the tree's width the
  // control column is narrower than the values it has to show.
  remoteDetailsWidth: 340,
  // Only the *local* half is stored; the remote one takes what is left, for the reason the review
  // board's middle column does — two stored widths would have to keep adding up to the window.
  remoteSftpLocalWidth: 420,
  // Wider than the host tree, and for the opposite reason: this one nests. A note four folders
  // deep starts 64px in before its title does, so the width that leaves a readable title at depth
  // four is the width that has to be the default.
  notesSidebarWidth: 288,
  // Narrow on purpose. The outline is headings, and a heading long enough to need more than this
  // is one the note should have shortened — widening the rail to fit it would take the room from
  // the prose, which is the thing being read.
  notesOutlineWidth: 220,
  // The notes sidebar's width, and deliberately the same number: it is the same tree of the same
  // shape at the same indent, and two workspaces whose sidebars start eight pixels apart look
  // misaligned rather than distinct.
  diagramsSidebarWidth: 288,
  // Narrower than the diagrams' tree: a flow row is a glyph and a name, and the canvas wants the room.
  flowsSidebarWidth: 248,
  // Arquitectura's list is titles only, and the canvas, the JSON and a lens panel share the rest.
  architectureSidebarWidth: 220,
  architectureEditorWidth: 380,
  architecturePanelWidth: 330,
  vaultSidebarWidth: 300,
  // The conversation list, and narrow on purpose. A row here is a title and a timestamp, and the
  // titles are auto-generated from the first message truncated at 60 characters — so past roughly
  // this width the column stops showing more title and starts showing more whitespace, taken from
  // the reading column, which is the thing the screen exists for.
  chatSidebarWidth: 280,
  // Wide enough for a column line with its settings — `id integer [pk, increment]` — without
  // wrapping, which is what the schema editor is read in.
  dbmlEditorWidth: 380,
  // Narrow, because what it holds is a column list: a name, a type chip and up to two badges. Wider
  // than this and the badges drift away from the names they mark; the seam is there for the schema
  // that has a `varchar` long enough to need it.
  dbmlInspectorWidth: 236,
  // The SQL console under the grid. Tall enough on a 13" screen to hold a four-line query *and*
  // the first rows of what it returned without dragging anything: a console you have to resize
  // before you can read your own result is one people stop opening.
  dbmlConsoleHeight: 300,
  // Wider than a plain list needs, because each row carries three things a CI list is read for:
  // the workflow's name, the branch, and the strip showing how many jobs ran at once.
  pipelinesListWidth: 292,
  toolboxListWidth: 244,
  // The graph, above the log. Tall enough for four job cards stacked in one stage — which is the
  // shape this pane exists to be able to draw — before it starts scrolling.
  pipelinesGraphHeight: 268,
  // The bottom panel's list, beside the console. Narrower than a full-height sidebar would be —
  // this column sits under the editor, so every pixel it takes is one the console loses — but wide
  // enough for a name, a status dot and a port chip before the hover actions arrive on top.
  servicesListWidth: 210,
  // The Contenedores tree: a runtime, its sections and rows that carry a name, a status and a port —
  // three levels of indent deep, so wider than the services' list.
  containersListWidth: 280,
  // Kubernetes topology: the problems, or the picked node, beside the canvas.
  kubeTopologySideWidth: 270,
  // Diseño's two panels beside the canvas: the layers tree on the left, and the Inspector / Tokens /
  // IA column on the right. The widths they had when they were fixed, so nothing moves until dragged.
  designLayersWidth: 240,
  designSideWidth: 300,
};

/**
 * Persisted layout booleans, kept beside the sizes rather than in `uiStore`.
 *
 * `uiStore` is session state, which is right for something opened and shut several times an hour —
 * the AI panel, the command palette. A pane collapsed down to its icons is the opposite: it is a
 * decision made once about how much room that pane deserves, and having to make it again at every
 * launch is the whole reason it needs to be remembered.
 *
 * `sidebarCollapsed` moved here from `uiStore` when the sidebar stopped disappearing entirely and
 * started collapsing to a rail of project chips.
 *
 * The settings nav's own fold used to be one of these and is not any more: the user wants the
 * Settings window to open with its nav folded to icons every time, so unfolding it lasts one opening
 * and lives in `SettingsView`. (Its old `layout_settings_nav_collapsed` row may still sit in
 * `app_settings`; nothing reads it.)
 */
export type LayoutFlag = "sidebarCollapsed" | "notesTagsByCount";

const FLAG_STORAGE_KEYS: Record<LayoutFlag, string> = {
  sidebarCollapsed: "layout_sidebar_collapsed",
  notesTagsByCount: "layout_notes_tags_by_count",
};

const FLAG_DEFAULTS: Record<LayoutFlag, boolean> = {
  sidebarCollapsed: false,
  // Alphabetical by default. Frequency reads as unsorted in a young workspace, where most tags have
  // been used once and the order is really "whatever the tie-break said" — a name is always
  // findable. The toggle is there for the workspace that has outgrown that.
  notesTagsByCount: false,
};

/**
 * The order the app rail's icons are in, as a JSON array of that rail's own keys.
 *
 * Here rather than in a store of its own for the reason the flags are here: it is persisted layout,
 * decided once and expected to survive a relaunch, and this store already makes exactly one
 * round-trip for every such value. A second store would be a second `getSettings` on the launch
 * path to carry one row.
 *
 * A single row rather than a column-per-app, because what is stored is a *sequence* — the rail's
 * own reading of it (`ordered` in `AppRail`) is what turns it back into positions, and it treats an
 * app the list has never heard of, or one it names that no longer exists, as an ordinary case.
 * Being in `app_settings` is also what puts it in the backup: that table travels whole.
 */
const RAIL_ORDER_KEY = "layout_app_rail_order";
/**
 * The rail apps put away, as a JSON array of the same keys. Beside the order rather than inside it:
 * the order says where an app goes when it shows, and survives hiding it and bringing it back.
 * The tray's «Apps» list reads this row too (`tray.rs`), so the two leave out the same apps.
 */
const RAIL_HIDDEN_KEY = "layout_app_rail_hidden";
/**
 * The side panels folded to a bar (see `CollapsiblePanel`), by the `LayoutKey` of their width. One
 * list rather than a flag per panel: folding is the same gesture on every explorer that has it.
 */
const COLLAPSED_PANELS_KEY = "layout_collapsed_panels";
const REPO_TAB_ORDER_KEY = "layout_repo_tab_order";

/** Tolerant on purpose: a corrupt or hand-edited row means "no preference", not a rail that fails
 *  to render. Non-strings are dropped rather than trusted onward as keys. */
function parseOrder(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((key): key is string => typeof key === "string");
  } catch {
    return [];
  }
}

/**
 * One write in flight per settings row, and the newest value waiting behind it.
 *
 * The three writers below update the store first and persist after, which is right for a drag — but
 * `setSetting` calls for the same row are not ordered by the IPC layer, so two quick changes (a flag
 * toggled twice, a rail rearranged twice) could land on disk in the opposite order and come back
 * after a relaunch as the value the user had already undone. Chaining per row is what makes "last
 * value wins on disk" true; coalescing the waiting value is what keeps a burst from becoming a queue.
 */
const writes = new Map<string, { pending: string | null }>();

/** Persists `value` under `row` after whatever is already being written there. */
function persist(row: string, value: string): void {
  const inFlight = writes.get(row);
  if (inFlight) {
    // Overwritten rather than appended: only the last value of a burst needs to reach the disk.
    inFlight.pending = value;
    return;
  }
  const entry = { pending: null as string | null };
  writes.set(row, entry);
  void (async () => {
    let next: string | null = value;
    while (next !== null) {
      try {
        await setSetting(row, next);
      } catch (error) {
        // The optimistic change stays on screen — undoing a drag the user just made would be worse
        // than the miss — but it will not survive a relaunch, and saying so is the difference
        // between a layout that "forgets" and one that told you it could not be saved.
        pushErrorToast(translate("layout.saveFailed", { error: String(error) }));
      }
      next = entry.pending;
      entry.pending = null;
    }
    writes.delete(row);
  })();
}

interface LayoutState {
  sizes: Record<LayoutKey, number>;
  flags: Record<LayoutFlag, boolean>;
  /** Empty means "nobody has rearranged the rail", which is not the same as "no apps" — the rail
   *  falls back to its declared order rather than to nothing. */
  railOrder: string[];
  /** Rail apps put away under «Más». Nothing is uninstalled: every other way in still opens them. */
  railHidden: string[];
  /** Panels folded to a bar, by the `LayoutKey` of their width. */
  collapsedPanels: LayoutKey[];
  setPanelCollapsed: (key: LayoutKey, collapsed: boolean) => void;
  /** Repository navigation order, including temporarily hidden tabs. */
  repoTabOrder: string[];
  init: () => Promise<void>;
  /** Live update while dragging — cheap, no disk write. */
  setSize: (key: LayoutKey, value: number) => void;
  /** Called once on drag end to persist the final value. */
  commitSize: (key: LayoutKey, value: number) => void;
  /** Flips a flag and persists it in the same breath — there is no drag to wait for. */
  toggleFlag: (key: LayoutFlag) => void;
  /** Called once when an icon is dropped, for the same reason `commitSize` is: the rail previews
   *  the new order locally while the pointer is down, so this is one write per gesture. */
  setRailOrder: (order: string[]) => void;
  /** Puts rail apps away, or brings them back. */
  setRailHidden: (hidden: string[]) => void;
  /** Shows or puts away one rail app. */
  setRailAppHidden: (key: string, hidden: boolean) => void;
  /** Arranges the rail the way a work profile does: its order and what it puts away, in one go. */
  applyWorkProfile: (id: WorkProfileId) => void;
  setRepoTabOrder: (order: string[]) => void;
}

export const useLayoutStore = create<LayoutState>((set) => ({
  sizes: { ...LAYOUT_DEFAULTS },
  flags: { ...FLAG_DEFAULTS },
  railOrder: [],
  railHidden: [],
  repoTabOrder: [],
  collapsedPanels: [],

  // Every stored size and flag in ONE round-trip. This used to be 33 `getSetting` calls plus 2 more
  // for the flags, wrapped in `Promise.all` — which bought nothing: `get_setting` takes the database
  // mutex per key, so the Rust end queued all 35 behind the same lock while the window waited. The
  // whole block is 35 statically-known keys, so it is one `getSettings`.
  //
  // Absence still means "default", exactly as before: `getSetting` answered `null` for an unset key,
  // `getSettings` simply omits it, and `?? null` puts the two back on the same footing — so a size
  // stored as "" still falls through to `LAYOUT_DEFAULTS` and a flag stored as "" is still `false`
  // rather than its default.
  init: async () => {
    const sizeKeys = Object.keys(STORAGE_KEYS) as LayoutKey[];
    const flagKeys = Object.keys(FLAG_STORAGE_KEYS) as LayoutFlag[];
    // One `.catch` for the batch where there used to be one per key. A failure here is the database
    // being unreachable, which failed every individual read too — so the outcome is the same it has
    // always been: the whole layout comes up on its defaults instead of blocking the launch.
    const stored = await getSettings([
      ...sizeKeys.map((key) => STORAGE_KEYS[key]),
      ...flagKeys.map((key) => FLAG_STORAGE_KEYS[key]),
      RAIL_ORDER_KEY,
      RAIL_HIDDEN_KEY,
      REPO_TAB_ORDER_KEY,
      COLLAPSED_PANELS_KEY,
    ]).catch(() => ({}) as Record<string, string>);

    const sizes = {} as Record<LayoutKey, number>;
    for (const key of sizeKeys) {
      const raw = stored[STORAGE_KEYS[key]] ?? null;
      const num = raw ? Number(raw) : NaN;
      sizes[key] = Number.isFinite(num) ? num : LAYOUT_DEFAULTS[key];
    }
    const flags = {} as Record<LayoutFlag, boolean>;
    for (const key of flagKeys) {
      const raw = stored[FLAG_STORAGE_KEYS[key]] ?? null;
      flags[key] = raw === null ? FLAG_DEFAULTS[key] : raw === "1";
    }
    set({
      sizes,
      flags,
      railOrder: parseOrder(stored[RAIL_ORDER_KEY] ?? null),
      railHidden: parseOrder(stored[RAIL_HIDDEN_KEY] ?? null),
      collapsedPanels: parseOrder(stored[COLLAPSED_PANELS_KEY] ?? null).filter(
        (key): key is LayoutKey => key in STORAGE_KEYS,
      ),
      repoTabOrder: parseOrder(stored[REPO_TAB_ORDER_KEY] ?? null),
    });
  },

  setSize: (key, value) => set((s) => ({ sizes: { ...s.sizes, [key]: value } })),

  commitSize: (key, value) => {
    persist(STORAGE_KEYS[key], String(Math.round(value)));
  },

  toggleFlag: (key) =>
    set((s) => {
      const next = !s.flags[key];
      persist(FLAG_STORAGE_KEYS[key], next ? "1" : "0");
      return { flags: { ...s.flags, [key]: next } };
    }),

  setPanelCollapsed: (key, collapsed) =>
    set((s) => {
      const has = s.collapsedPanels.includes(key);
      if (has === collapsed) return {};
      const next = collapsed ? [...s.collapsedPanels, key] : s.collapsedPanels.filter((entry) => entry !== key);
      persist(COLLAPSED_PANELS_KEY, JSON.stringify(next));
      return { collapsedPanels: next };
    }),

  setRailOrder: (order) => {
    persist(RAIL_ORDER_KEY, JSON.stringify(order));
    set({ railOrder: order });
  },
  setRailHidden: (hidden) => {
    const next = [...new Set(hidden)];
    persist(RAIL_HIDDEN_KEY, JSON.stringify(next));
    set({ railHidden: next });
  },
  setRailAppHidden: (key, hidden) =>
    set((s) => {
      const has = s.railHidden.includes(key);
      if (has === hidden) return {};
      const next = hidden ? [...s.railHidden, key] : s.railHidden.filter((entry) => entry !== key);
      persist(RAIL_HIDDEN_KEY, JSON.stringify(next));
      return { railHidden: next };
    }),
  applyWorkProfile: (id) => {
    const profile = profileById(id);
    if (!profile) return;
    const rail = arrangeProfile(profile);
    // The whole rail is written, shown apps first: the order then says where a put-away app goes
    // the day it is brought back, instead of leaving that to whatever was stored before.
    const order = [...rail.visible, ...rail.hidden];
    persist(RAIL_ORDER_KEY, JSON.stringify(order));
    persist(RAIL_HIDDEN_KEY, JSON.stringify(rail.hidden));
    set({ railOrder: order, railHidden: rail.hidden });
  },
  setRepoTabOrder: (order) => {
    persist(REPO_TAB_ORDER_KEY, JSON.stringify(order));
    set({ repoTabOrder: order });
  },
}));
