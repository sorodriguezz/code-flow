import { create } from "zustand";
import { translate, useLanguageStore } from "./languageStore";
import { usePreferencesStore } from "./preferencesStore";
import { onNativeNotificationAction, requestAttention, sendNativeNotification, setAttentionBadge } from "../lib/nativeNotify";
import { decideDelivery, trimHistory, type Delivery, type NotificationLevel } from "../lib/notificationPolicy";
import { focusActive, startFocusWatch } from "../lib/notificationFocus";
import { remotectlPublishNotifications } from "../lib/tauri/commands";
import { isMainWindow, MAIN_LABEL } from "../lib/windowIdentity";
import { onWindowMessage, sendTo } from "../lib/windowBus";
import type { HostingProvider } from "../lib/vcsProviders";
import { useUiStore, type MainView, type StoriesMode, viewShown } from "./uiStore";
import { useWorkspaceStore } from "./workspaceStore";
import type { TranslationKey } from "../lib/i18n/translations";
import { teamChatIdOf } from "../types/team";

export type { NotificationLevel } from "../lib/notificationPolicy";

/**
 * Where a notification came from, named as the menu the user would go to for more.
 *
 * A closed set rather than a free string: every entry has to name its origin in the panel, and a
 * new source must add its label here instead of quietly rendering a blank chip.
 */
export type NotificationSource =
  | "git"
  | "stories"
  | "agents"
  | "review"
  | "changes"
  | "docs"
  | "chat"
  /** The chat workspace, which is a different thing from the assistant panel above and is muted
   *  separately. They used to share `chat`, so turning off the panel's notifications also turned
   *  off the ones from a full-window conversation the user may have left running on purpose —
   *  which is the opposite of what someone reaching for that switch is asking for. */
  | "chatApp"
  | "editor"
  | "notes"
  | "diagrams"
  /** The SQL console's assistant. Its own source rather than being folded into `editor`: the
   *  Databases workspace is a separate place with its own workspace-scoped state, and a row that
   *  says "editor" would send the reader looking in the wrong one. */
  | "db"
  /** Something a paired phone or tablet did. Its own source rather than being filed under the
   *  feature it touched, because *where it came from* is the interesting part: a commit you made
   *  is not news, and the same commit arriving from a device in your pocket is. */
  | "remote"
  /** A pipeline that finished while the user was elsewhere. Its own source rather than `git`:
   *  a build breaking is not something the repository did, it is something a host did to it,
   *  and the menu the row sends you to is the Pipelines tab. */
  | "ci"
  /** A review of the Revisor tab — build, tests, SonarQube — that finished. Its own source: a gate that
   *  failed is neither a host's pipeline nor the assistant's opinion, and the row opens the Revisor. */
  | "reviewer"
  /** A flow that failed, finished after a long while, or told the user something with its Notify
   *  node. Its own source: a flow is the user's automation, and its noise is muted separately. */
  | "flows"
  /** A command in a dock terminal that ran a long while and finished out of sight — needs the
   *  shell integration's marks to know a command ended at all. */
  | "terminal"
  | "integrations"
  /** Container jobs (pull, build, compose) and containers that stop on their own. */
  | "containers"
  /** Dev services that crash or keep restarting. */
  | "services"
  /** The Design app's AI: screens generated, visual reviews. */
  | "design"
  /** Local models: downloads, the knowledge index, training and evaluations. */
  | "models"
  /** Automatic backups failing and recovering, manual backups and imports. Its own source so that
   *  muting the integrations' noise can never hide that backups have stopped. */
  | "backups"
  /** CodeFlow itself: an update ready to restart into, a failed download, a generated skill. */
  | "app";

/**
 * The menu each source is called in the rest of the app.
 *
 * Deliberately reuses the tab bar's own keys instead of introducing parallel names: the panel says
 * "Especificación" because that is what the menu says, and renaming the menu renames this with it.
 */
export const NOTIFICATION_SOURCE_LABEL: Record<NotificationSource, TranslationKey> = {
  git: "tabbar.scopeRepository",
  stories: "tabbar.stories",
  agents: "tabbar.agents",
  review: "stories.tabReview",
  changes: "tabbar.changes",
  docs: "stories.wiki",
  chat: "notifications.sourceChat",
  chatApp: "tabbar.chat",
  editor: "tabbar.editor",
  notes: "tabbar.notes",
  diagrams: "tabbar.diagrams",
  db: "tabbar.databases",
  remote: "remote.title",
  ci: "tabbar.pipelines",
  reviewer: "tabbar.reviewer",
  flows: "tabbar.flows",
  terminal: "terminal.title",
  integrations: "settings.integrationsTitle",
  containers: "tabbar.containers",
  services: "notifications.sourceServices",
  design: "tabbar.design",
  models: "notifications.sourceModels",
  backups: "notifications.sourceBackups",
  app: "notifications.sourceApp",
};

/**
 * Where a notification takes you when you follow it.
 *
 * A description of a destination rather than a callback, so the panel is the only place that knows
 * how to navigate and the twenty `notify` call sites do not each grow a copy of that knowledge.
 * `select` is the thing to open once the view is showing — the store that owns it does the
 * selecting, because only it knows how to load a row it may not be holding yet.
 */
export interface NotificationTarget {
  /** Opens the credential's provider in Settings. */
  integration?: HostingProvider;
  /**
   * The view to bring up — when the thing has one.
   *
   * Optional because the assistant's own work does not. Its panel is a rail over whichever view is
   * showing (see `openAiPanel`), so a finished review, a reply that landed, or a fix it proposed is
   * reached by opening the rail — naming a view as well would take the screen the user was on away
   * to give nothing back.
   */
  view?: MainView;
  /** Which sub-tab, for the stories section's three. */
  storiesMode?: StoriesMode;
  /** Opens the assistant panel alongside the view. The chat is not a view of its own — it is a
   *  rail over whichever one is showing — so "go to the answer" means opening the rail. */
  openAiPanel?: boolean;
  /**
   * The project the work belonged to, brought to the front before anything else opens.
   *
   * The assistant panel reads its chat, its Activity and its findings from whichever project is
   * *active*, so opening it for a review that ran in another repository without this lands on the
   * right rail showing the wrong project's history. Absent for work that belongs to no repository
   * here — a pull request reviewed from a link is filed under the workspace instead.
   */
  projectId?: string;
  select?: {
    kind:
      | "batch"
      | "agentTask"
      | "chain"
      | "docPage"
      | "note"
      | "diagram"
      | "reviewSession"
      | "chatConversation"
      /** A conversation in the chat workspace. Its own kind rather than reusing the one above:
       *  that one addresses the assistant panel's chat, which is keyed by project and lives in a
       *  different store. A conversation here usually has no project at all. */
      | "chatAppConversation"
      /** A workspace chat of the assistant panel: `${workspaceId}::${conversationId}`. */
      | "workspaceChat"
      | "job"
      /** One finding of a review or an analysis: `${jobId}::${findingId}`. Opens the document the
       *  finding is in, with the finding open — where a "resolve with AI" result is read. */
      | "finding"
      /** A project's pull request: `${projectId}::${prId}`. For work on a PR that is not a run of
       *  its own, like a fix to one of its comment threads. */
      | "pullRequest"
      /** `${projectId}:${provider}:${runId}` — a run number alone is ambiguous across
       *  repositories exactly as a PR number is. See `runKey` in `ciStore`. */
      | "pipelineRun"
      /** A team run in the Agents view's live space. */
      | "teamRun"
      /** A conversation with a team, by its chat id. It is a floating window over whichever view
       *  is on screen, so it names no view: going to it takes nothing away. */
      | "teamChat";
    id: string;
  };
}

export interface AppNotification {
  id: string;
  source: NotificationSource;
  /**
   * The workspace the work belonged to.
   *
   * The panel lists every workspace's entries and names this one on each row, rather than hiding
   * the ones that aren't the active workspace's (it can be narrowed to the active one by hand).
   * Following the row crosses back over — see [`followNotification`]. `null` only for work that
   * started before a workspace was chosen, or that belongs to none.
   */
  workspaceId: string | null;
  /** Where to go. Absent when the work has nowhere to come back to. */
  target?: NotificationTarget;
  /**
   * What happened, as a key translated at render time rather than a finished string, so a list
   * built before a language switch does not come back half in the other language.
   */
  titleKey: TranslationKey;
  /** Interpolation for `titleKey`. */
  params?: Record<string, string | number>;
  /** The thing it acted on — a branch, a batch title, a task name. User data, never translated. */
  detail?: string;
  /**
   * How much it matters. `action` is the one that changes behaviour everywhere: a row that is
   * waiting on the user — an approval, a gate, a question. It is never swallowed by focus mode or a
   * muted source, it is not cleared by "mark all read" or "clear", and it stays until whoever owns
   * it calls [`resolveNotification`] with its `key`.
   */
  status: NotificationLevel;
  /** When it happened — for a regrouped row, the latest time. */
  finishedAt: number;
  seen: boolean;
  /**
   * Identity across repeats. A row pushed with the key of one already in the list replaces it and
   * bumps `count` instead of stacking a copy — new commits upstream, a flaky pipeline, the third
   * answer in a row. For an `action` row the key is also how it is resolved, and a repeat of a
   * pending one updates it silently: the thing is still the same thing waiting.
   */
  key?: string;
  /** How many times this key has happened; 1 for a row without one. */
  count: number;
  /** Buttons on the row, its card and — where `phone` is set — on a paired phone. */
  actions?: NotificationAction[];
  /** An `action` row that is no longer waiting: answered, withdrawn or expired. */
  resolvedAt?: number;
  /** Why it stopped waiting, when that is worth saying ("expired"). */
  outcome?: "done" | "expired";
  /** When an `action` row stops waiting on its own (an approval the agent gives up on). */
  deadline?: number;
}

/**
 * A button on a notification.
 *
 * A description, not a callback: rows are saved, handed between windows and published to phones,
 * none of which a closure survives. `id` names a handler registered with
 * [`registerNotificationAction`] by the module that owns the thing; `follow` is built in.
 */
export interface NotificationAction {
  id: string;
  labelKey: TranslationKey;
  params?: Record<string, string | number>;
  primary?: boolean;
  danger?: boolean;
  /** What the handler needs (an ask id, a run id). */
  data?: Record<string, string>;
  /**
   * What a paired phone runs for this button (`notification_act` in `remotectl/dispatch.rs`). Only
   * on what a phone may decide: never a saved credential being used, never a multiple choice.
   */
  phone?: PhoneAction;
}

export interface PhoneAction {
  kind: "agentcliAsk" | "chainGate" | "teamGate";
  id: string;
  approve: boolean;
  /** `teamGate`: the gate the phone was shown — the engine refuses if the run has moved on. */
  gate?: string;
}

/**
 * What a caller supplies; the store stamps the rest.
 *
 * `workspaceId` is required and nullable: `null` is the honest answer for work that belongs to no
 * workspace; forgetting is what is no longer possible.
 */
export type NotificationInput = Omit<AppNotification, "id" | "finishedAt" | "seen" | "count" | "resolvedAt" | "outcome"> & {
  /**
   * The caller knows the user is looking at the thing right now — the answer is on screen, the
   * command ran in the pane they are typing in. Recorded already read, without a card, a sound or
   * a banner. Ignored for `action` rows, which wait for an answer whoever is looking.
   */
  seenHere?: boolean;
  /** Set by `notify` in a satellite window: whether that window was on screen. Internal. */
  originVisible?: boolean;
  /** The settings' test button: delivered as a finished job would be, whatever the source's
   *  mute and card preferences say — a test that a preference can silence proves nothing. */
  test?: boolean;
};

interface NotificationState {
  /** Newest first, which is the order the panel renders. */
  items: AppNotification[];
  /** The bell's panel is open: arrivals show up in it instead of as cards. Set by the bell. */
  panelOpen: boolean;
  setPanelOpen: (open: boolean) => void;
  push: (input: NotificationInput) => void;
  remove: (id: string) => void;
  /** Removes everything that is not waiting on the user, and returns it — for "undo". */
  clear: () => AppNotification[];
  /** Puts back what `clear` returned. */
  restore: (items: AppNotification[]) => void;
  markSeen: (id: string) => void;
  markAllSeen: () => void;
  resolve: (key: string, outcome?: "done" | "expired") => void;
  reconcile: (prefix: string, liveKeys: readonly string[]) => void;
}

/** Pending `action` rows — the count the Dock shows and the bell paints in the accent. */
export const pendingActions = (items: readonly AppNotification[]): AppNotification[] =>
  items.filter((item) => item.status === "action" && item.resolvedAt === undefined);

const STORAGE_KEY = "cf.notifications.v2";

/**
 * Asks from the agent CLI die with the process that asked; a saved one that is still "waiting" after
 * a restart is waiting on nothing. Their keys start with this.
 */
export const ASK_KEY_PREFIX = "ask:";

function loadSaved(): AppNotification[] {
  if (typeof localStorage === "undefined" || !isMainWindow()) return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppNotification[];
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const items = parsed
      .filter((item) => item && typeof item.id === "string" && typeof item.titleKey === "string")
      .map((item) => {
        const normal = { ...item, count: item.count ?? 1 };
        // The process that asked is gone: the question is no longer waiting on anything.
        if (normal.status === "action" && normal.resolvedAt === undefined && normal.key?.startsWith(ASK_KEY_PREFIX)) {
          return { ...normal, resolvedAt: now, outcome: "expired" as const, seen: true, actions: undefined };
        }
        return normal;
      });
    return trimHistory(items, now);
  } catch {
    return [];
  }
}

/**
 * The notification centre: what happened while the user was elsewhere, and what is waiting on them.
 *
 * Kept for a week (or the last 200 rows) across restarts, in the main window's local storage — this
 * is "what happened while I was away", which a restart in the middle of a long run should not wipe.
 * Rows waiting on the user are never trimmed.
 *
 * How each row reaches the user is not decided here but in `decideDelivery`; this store records,
 * regroups and resolves, and tells the bell, the cards and the voice what to do.
 */
export const useNotificationStore = create<NotificationState>((set, get) => ({
  items: loadSaved(),
  panelOpen: false,

  setPanelOpen: (open) => set({ panelOpen: open }),

  push: (input) => fileRow(input),

  remove: (id) => set((s) => ({ items: s.items.filter((n) => n.id !== id) })),

  clear: () => {
    const removed = get().items.filter((n) => !(n.status === "action" && n.resolvedAt === undefined));
    set((s) => ({ items: s.items.filter((n) => n.status === "action" && n.resolvedAt === undefined) }));
    return removed;
  },

  restore: (items) =>
    set((s) => {
      const have = new Set(s.items.map((n) => n.id));
      const merged = [...s.items, ...items.filter((n) => !have.has(n.id))].sort((a, b) => b.finishedAt - a.finishedAt);
      return { items: trimHistory(merged, Date.now()) };
    }),

  markSeen: (id) =>
    set((s) => (s.items.some((n) => n.id === id && !n.seen) ? { items: s.items.map((n) => (n.id === id ? { ...n, seen: true } : n)) } : s)),

  markAllSeen: () =>
    set((s) => (s.items.some((n) => !n.seen) ? { items: s.items.map((n) => ({ ...n, seen: true })) } : s)),

  resolve: (key, outcome = "done") =>
    set((s) => {
      if (!s.items.some((n) => n.key === key && n.status === "action" && n.resolvedAt === undefined)) return s;
      const now = Date.now();
      return {
        items: s.items.map((n) =>
          n.key === key && n.status === "action" && n.resolvedAt === undefined
            ? { ...n, resolvedAt: now, outcome, seen: true, actions: undefined }
            : n,
        ),
      };
    }),

  reconcile: (prefix, liveKeys) =>
    set((s) => {
      const live = new Set(liveKeys);
      const stale = (n: AppNotification) =>
        n.status === "action" && n.resolvedAt === undefined && !!n.key?.startsWith(prefix) && !live.has(n.key);
      if (!s.items.some(stale)) return s;
      const now = Date.now();
      return { items: s.items.map((n) => (stale(n) ? { ...n, resolvedAt: now, outcome: "done" as const, seen: true, actions: undefined } : n)) };
    }),
}));

/** One arrival, and how it was delivered — what the cards, the bell's sound and the voice follow. */
export interface Announcement {
  item: AppNotification;
  delivery: Delivery;
}

const announced = new Set<(announcement: Announcement) => void>();
const pushed = new Set<(item: AppNotification) => void>();

/** Hears every arrival with its delivery — the cards (`card`) and the bell (`sound`). */
export function onNotificationAnnounced(listener: (announcement: Announcement) => void): () => void {
  announced.add(listener);
  return () => announced.delete(listener);
}

/**
 * Hears the arrivals that may be read aloud — how the voice says a notification without this store
 * knowing there is a voice (`speechStore` registers itself; importing it here would be a cycle).
 * Not called for rows recorded quietly: seen on screen, or during focus mode.
 */
export function onNotificationPushed(listener: (item: AppNotification) => void): () => void {
  pushed.add(listener);
  return () => pushed.delete(listener);
}

/**
 * Whether the user is already looking at where this leads: the app on screen, the row's view the
 * one showing, and the work not the assistant's (the assistant's panel is a rail over any view, so
 * its view says nothing). Only for good news and information — a failure in the view being looked
 * at still gets its card, since looking at a list is not reading every row of it.
 */
function lookingAtTarget(input: NotificationInput, appVisible: boolean): boolean {
  if (!appVisible || typeof document === "undefined" || document.hidden) return false;
  if (input.status !== "success" && input.status !== "info") return false;
  const target = input.target;
  if (!target?.view || target.openAiPanel) return false;
  const ui = useUiStore.getState();
  return !ui.settingsOpen && target.view !== undefined && viewShown(ui, target.view);
}

function fileRow(input: NotificationInput): void {
  const prefs = usePreferencesStore.getState();
  const isAction = input.status === "action";
  // A muted source is not recorded at all, so the badge agrees with the list it opens — except for
  // what is waiting on the user, which muting a source must never lose.
  if (!isAction && !input.test && prefs.mutedNotificationSources.includes(input.source)) return;

  const state = useNotificationStore.getState();
  const now = Date.now();
  const previous = input.key ? state.items.find((n) => n.key === input.key) : undefined;
  const { seenHere, originVisible, test, ...fields } = input;

  // The same thing, still waiting: refreshed in place, not announced again.
  if (previous && isAction && previous.status === "action" && previous.resolvedAt === undefined) {
    useNotificationStore.setState({
      items: state.items.map((n) => (n.id === previous.id ? { ...n, ...fields, id: n.id, count: n.count, seen: n.seen, finishedAt: n.finishedAt } : n)),
    });
    return;
  }

  const appVisible = (typeof document !== "undefined" && !document.hidden) || originVisible === true;
  const delivery = decideDelivery({
    level: input.status,
    appVisible,
    panelOpen: state.panelOpen,
    focus: focusActive(),
    seenHere: Boolean(seenHere) || lookingAtTarget(input, appVisible),
    cardless: !test && prefs.cardlessNotificationSources.includes(input.source),
    silent: !test && prefs.silentNotificationSources.includes(input.source),
    soundEnabled: prefs.notificationSoundEnabled,
    nativeEnabled: prefs.nativeNotificationsEnabled,
    nativeOnlyBackground: prefs.nativeNotificationsOnlyBackground,
    nativeMuted: !test && prefs.nativeMutedNotificationSources.includes(input.source),
  });

  const regrouped = previous && !(previous.status === "action" && previous.resolvedAt !== undefined && isAction);
  const item: AppNotification = {
    ...fields,
    id: `${now}-${Math.random().toString(36).slice(2)}`,
    finishedAt: now,
    seen: delivery.seen,
    count: regrouped ? previous.count + 1 : 1,
  };
  const rest = previous ? state.items.filter((n) => n.id !== previous.id) : state.items;
  useNotificationStore.setState({ items: trimHistory([item, ...rest], now) });

  if (delivery.native) raiseNative(item);
  if (delivery.attention) void requestAttention();
  // After the write: a listener that reads the store sees the row it is being told about.
  queueMicrotask(() => {
    for (const listener of announced) listener({ item, delivery });
    if (delivery.speak) for (const listener of pushed) listener(item);
  });
}

/** The title a row is shown with, in the current language. */
export const notificationTitle = (item: AppNotification): string => translate(item.titleKey, item.params);

/**
 * The operating system's own notification for a row, with its buttons where the platform has them.
 * Fire and forget: a platform without a notification service, or a user who said no, is silence —
 * the bell already has the row.
 */
function raiseNative(item: AppNotification): void {
  const actions = (item.actions ?? []).slice(0, 3).map((action) => ({ id: action.id, title: translate(action.labelKey, action.params) }));
  sendNativeNotification(item.id, notificationTitle(item), item.detail ?? "", actions);
}

/**
 * Report something that happened, from anywhere — stores, plain modules, event handlers.
 *
 * Say what happened and, when you know it, that the user saw it happen (`seenHere`); how loudly it
 * is announced is decided centrally (`decideDelivery`). Do not also push a toast for the same event:
 * the card *is* the toast. A toast is for the immediate answer to something the user just did — and
 * then the notification goes with `seenHere: true`, so the record exists without a second card.
 */
export function notify(input: NotificationInput): void {
  if (!isMainWindow() && inTauri()) {
    const forwarded: NotificationInput = { ...input, originVisible: typeof document !== "undefined" && !document.hidden };
    sendTo(MAIN_LABEL, { kind: "notification", input: forwarded }).catch(() => fileHere(forwarded));
    return;
  }
  fileHere(input);
}

/**
 * The thing an `action` row was waiting on is settled — answered here, on the phone, from the
 * system's notification, or withdrawn. Takes it out of «Te necesitan», off the Dock's count and off
 * screen. Safe to call for a key nobody filed.
 */
export function resolveNotification(key: string, outcome: "done" | "expired" = "done"): void {
  if (!isMainWindow() && inTauri()) {
    sendTo(MAIN_LABEL, { kind: "notification-resolve", key, outcome }).catch(() => undefined);
    return;
  }
  useNotificationStore.getState().resolve(key, outcome);
}

/**
 * Resolves every pending row whose key starts with `prefix` and is not among `liveKeys` — for the
 * owner of a kind of wait to call when it learns the full list (on load, after a refresh), so a
 * gate that was settled while nobody was listening does not wait in the bell forever.
 */
export function reconcileNotifications(prefix: string, liveKeys: readonly string[]): void {
  if (!isMainWindow() && inTauri()) return;
  useNotificationStore.getState().reconcile(prefix, liveKeys);
}

type ActionHandler = (item: AppNotification, action: NotificationAction) => void | Promise<void>;
/**
 * The registry lives behind a hoisted function, not a module-level `const`: owners register at
 * module load (`repoStore`, the chains), and an import cycle back into this module can reach
 * `registerNotificationAction` before this module's body has run — a `const` would still be in its
 * temporal dead zone there and throw.
 */
function actionHandlers(): Map<string, ActionHandler> {
  const holder = actionHandlers as typeof actionHandlers & { map?: Map<string, ActionHandler> };
  return (holder.map ??= new Map());
}

/**
 * Registers what a button does, under the `id` its `NotificationAction`s carry. Registered by the
 * module that owns the thing (the agent CLI's asks, the chains' gates), in the main window.
 */
export function registerNotificationAction(id: string, handler: ActionHandler): () => void {
  actionHandlers().set(id, handler);
  return () => {
    if (actionHandlers().get(id) === handler) actionHandlers().delete(id);
  };
}

/** Runs a row's button: marks the row read, then the handler — or, with none, follows the row. */
export async function runNotificationAction(item: AppNotification, action: NotificationAction): Promise<void> {
  useNotificationStore.getState().markSeen(item.id);
  const handler = action.id === "follow" ? undefined : actionHandlers().get(action.id);
  if (handler) await handler(item, action);
  else await followNotification(item);
}

/** Files and announces a row in this window. */
function fileHere(input: NotificationInput): void {
  markAssistantUnread(input);
  useNotificationStore.getState().push(input);
}

function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * A result that landed in the assistant, filed as unread on the tab it belongs to — unless that tab
 * is the one on screen. Deliberately before the mute check in `push`: muting the notification centre
 * is about the list and the sound, not about losing track of which conversation has an answer.
 */
function markAssistantUnread(input: NotificationInput): void {
  const target = input.target;
  if (!target?.openAiPanel || !target.select || input.status === "info" || input.status === "action") return;
  const { select } = target;
  const status = input.status === "error" || input.status === "warning" ? "error" : "success";
  void import("../lib/aiPanelNav").then(({ tabKeyForSelect }) => {
    const key = tabKeyForSelect(select);
    if (key) void import("./aiPanelStore").then(({ useAiPanelStore }) =>
      useAiPanelStore.getState().markUnread(key, { status, workspaceId: input.workspaceId }),
    );
  });
}

/**
 * Brings the notification's workspace — and, when the work belonged to one, its repository — to the
 * front, with the data behind it already loaded.
 *
 * The owning store is loaded *before* the sidebar flips, which is the opposite of the obvious order
 * and the only one that works. Every `setWorkspace` returns the instant its id already matches, and
 * several of them are already following the active workspace on their own — `chainStore` and
 * `docsStore` subscribe to it at module scope, and the agent and story views reload on theirs. Call
 * after the switch and you get an instant return from a load somebody else started and nobody can
 * await, so `select` runs against a list that is still empty and silently selects nothing. Loading
 * first makes every one of those later calls the no-op it looks like.
 *
 * The cost is a beat where the view still on screen is showing the destination workspace's data
 * while the sidebar still names the current one. It reads as loading, it is bounded by the fetch,
 * and it ends consistent — which is more than the other order can say.
 */
async function enterWorkspace(stampedWorkspaceId: string | null, target: NotificationTarget): Promise<void> {
  const workspaces = useWorkspaceStore.getState();
  // A project knows which workspace it is in, and that outranks the one stamped on the row: the
  // stamp is "wherever the user was standing when this finished", which for work that outlives the
  // screen it was started from is somewhere else entirely — and a right project under a wrong
  // workspace selects an id that resolves to nothing, landing the panel on no project at all.
  //
  // A **chain** is the exception, and it is the one destination where the project cannot answer.
  // A chain is filed under its *primary* repository's workspace — that is the join
  // `list_agent_chains` uses, and `chainStore.refresh` refuses a chain that list does not hold —
  // while `target.projectId` names the repository of the step it is on, which on a multi-repo plan
  // is a different one and, after that repository is moved between workspaces, a different
  // *workspace*. Resolving through the project would then cross into a workspace the chain cannot
  // be opened in and land on an empty pane. The caller's stamp is the authoritative answer there:
  // it comes from the same join the list does. The project is still focused below, which is
  // correct — it is where the work is about to happen, and it is inside this workspace whenever the
  // two agree.
  const chainTarget = target.select?.kind === "chain";
  const ownWorkspaceId =
    !chainTarget && target.projectId ? workspaces.workspaceOfProject(target.projectId) : null;
  const workspaceId = ownWorkspaceId ?? stampedWorkspaceId;
  if (!workspaceId) return;
  const crossing = workspaceId !== workspaces.activeWorkspaceId;
  // A workspace deleted since the run finished. The panel hides the button in that case, so this
  // is the unreachable path — it throws rather than carrying on, because carrying on would open
  // the destination view in the *current* workspace and look like it worked.
  if (crossing && !workspaces.workspaces.some((w) => w.id === workspaceId)) {
    throw new Error(translate("notifications.workspaceGone"));
  }

  if (crossing) {
    switch (target.select?.kind) {
      case "batch": {
        const { useStoriesStore } = await import("./storiesStore");
        await useStoriesStore.getState().setWorkspace(workspaceId);
        break;
      }
      case "agentTask": {
        const { useAgentsStore } = await import("./agentsStore");
        await useAgentsStore.getState().setWorkspace(workspaceId);
        break;
      }
      case "teamRun": {
        const { useTeamStore } = await import("./teamStore");
        await useTeamStore.getState().load(workspaceId);
        break;
      }
      case "chain": {
        const { useChainStore } = await import("./chainStore");
        await useChainStore.getState().setWorkspace(workspaceId);
        break;
      }
      case "docPage": {
        const { useDocsStore } = await import("./docsStore");
        await useDocsStore.getState().setWorkspace(workspaceId);
        break;
      }
      case "note": {
        const { useNotesStore } = await import("./notesStore");
        await useNotesStore.getState().setWorkspace(workspaceId);
        break;
      }
      case "diagram": {
        const { useDiagramsStore } = await import("./diagramsStore");
        await useDiagramsStore.getState().setWorkspace(workspaceId);
        break;
      }
      // `reviewSession` is absent on purpose. Every case above belongs to a store with a
      // `setWorkspace` that can be pre-loaded, which is what the note above is about. The review
      // store has none — it follows the workspace through a subscription, and its `loadHistory`
      // reads whichever workspace is *active*. Pre-loading here would list the old one; `openById`
      // does its own load, after the switch below, which is the only order that works.
      //
      // `chatConversation`, `job`, `finding` and `pullRequest` are absent for the opposite reason:
      // none is filed per workspace. The chat loads its own conversation on demand, the job list
      // holds every bucket this session touched, and a pull request is fetched by its project — so
      // there is nothing to pre-load for any of them.
    }
  }

  // The project comes last, and through `focusProject` rather than the pair of calls it looks like:
  // it is the one that *awaits* the destination's project list before selecting out of it, where
  // `setActiveWorkspace` fires that load and moves on. Selecting a project the list hasn't got yet
  // sets an id nothing resolves, and the panel this was opening lands on no project at all.
  if (target.projectId) {
    await workspaces.focusProject(workspaceId, target.projectId);
  } else if (crossing) {
    workspaces.setActiveWorkspace(workspaceId);
  }
}

/**
 * Puts a finished assistant run back on screen: the pull request it reviewed, the link session it
 * ran without a repository, or the analysis it produced.
 *
 * This is the same landing the panel's own Activity list performs when the run is clicked there —
 * arrived at from the other end. The job is looked up across every bucket rather than asked for by
 * one: a run filed under a project and one filed under a workspace (a PR reviewed from a link,
 * which belongs to no repository here) are the same row to the user, and the id is unique either
 * way, so carrying the bucket through the notification would only be a second thing to keep true.
 */
async function showJobInAiPanel(jobId: string, finding?: string | null): Promise<void> {
  const { openJobById } = await import("../lib/aiPanelNav");
  await openJobById(jobId, finding);
}

/**
 * Follows a notification to the thing it is about, crossing into its workspace when it belongs to
 * another one.
 *
 * Opens the workspace, the view, the sub-tab under it, and then the row itself — four steps because
 * "where the wiki page finished" is not a place until all of them have happened, and landing on the
 * right tab with nothing selected is landing the user in front of the list they were trying to skip.
 *
 * The selection is delegated to the store that owns it, and imported where it is used rather than
 * at the top of the file: `storiesStore` and the rest already depend on this module for `notify`,
 * and importing them back at module scope would close the cycle.
 */
export async function followNotification(notification: AppNotification): Promise<void> {
  // Following is reading: the row it came from stops counting as unread, wherever it was followed
  // from — the panel, a card, the system's notification, Codi.
  useNotificationStore.getState().markSeen(notification.id);
  const { target } = notification;
  if (!target) return;
  await followTarget(notification.workspaceId, target);
}

/**
 * The same landing, addressed directly rather than through a notification.
 *
 * Split out because "go to where this is" is not only something a *finished* run asks for: the
 * status bar's live-agent list wants it for work that is still running, and building a fake
 * notification to reach it would mean pushing a row into the notification centre as a side effect
 * of clicking one.
 *
 * `workspaceId` is where the work belongs, and may be `null` for something that was started before
 * a workspace was chosen — a target naming a `projectId` recovers it either way, since a project
 * knows which workspace it is in.
 */
export async function followTarget(
  workspaceId: string | null,
  target: NotificationTarget,
): Promise<void> {
  if (target.integration) {
    useUiStore.getState().openSettingsAt("azure", target.integration);
    return;
  }
  await enterWorkspace(workspaceId, target);

  const ui = useUiStore.getState();
  // No view is a destination in itself for the assistant's own work — see `NotificationTarget.view`.
  if (target.view === "stories") ui.openStories(target.storiesMode ?? "batches");
  else if (target.view) ui.setActiveView(target.view);
  if (target.openAiPanel) ui.openAiPanel();

  if (!target.select) return;
  const { kind, id } = target.select;
  if (kind === "batch") {
    const { useStoriesStore } = await import("./storiesStore");
    await useStoriesStore.getState().select(id);
  } else if (kind === "agentTask") {
    const { useAgentsStore } = await import("./agentsStore");
    await useAgentsStore.getState().select(id);
    // A team's chat is a floating window, not a task to select: unfold it. So is a conversation
    // with one agent — a task with no goal.
    const task = useAgentsStore.getState().tasks.find((candidate) => candidate.id === id);
    const chatId = task ? teamChatIdOf(task) : null;
    if (chatId) {
      const { openTeamChatWindow } = await import("./teamChatStore");
      await openTeamChatWindow(chatId);
    } else if (task) {
      const { isAgentChat, openAgentChat } = await import("../lib/agents/talk");
      if (isAgentChat(task)) openAgentChat(task);
    }
  } else if (kind === "teamChat") {
    const { openTeamChatWindow } = await import("./teamChatStore");
    await openTeamChatWindow(id);
  } else if (kind === "teamRun") {
    const [{ useTeamStore }, { useCrewStore }] = await Promise.all([import("./teamStore"), import("../components/crew/crewStore")]);
    useCrewStore.getState().setSpace("en-vivo");
    await useTeamStore.getState().select(id);
  } else if (kind === "chain") {
    const { useChainStore } = await import("./chainStore");
    await useChainStore.getState().select(id);
  } else if (kind === "docPage") {
    const { useDocsStore } = await import("./docsStore");
    // Awaited, because `select` now persists the document being left before it opens another one.
    // Firing it and moving on would let this function resolve — and the view re-render onto the new
    // document — with the previous one's save still in flight, which is the same lost-keystroke
    // race the save was added to close.
    await useDocsStore.getState().select(id);
  } else if (kind === "note") {
    // The load is awaited first even though `openNote` fetches its own body, and that is not
    // belt-and-braces: `NotesView`'s mount effect runs the same load, and a first load clears
    // `activeId` before it fills the tree (see `setWorkspace`) — so opening the note before that
    // finished would have it blanked a beat later by the view arriving. It is the same in-flight
    // promise either way, so awaiting it here costs nothing and lands after the reset instead of
    // under it.
    const { ensureNotesStoreLoaded, useNotesStore } = await import("./notesStore");
    await ensureNotesStoreLoaded();
    // `openNote` rather than a plain id write: the tree holds metadata only, so the body has to be
    // fetched before the editor has anything to show. Deleted since the run finished is its own
    // case there — it drops the row and lands on the gallery instead of on an empty editor.
    await useNotesStore.getState().openNote(id);
  } else if (kind === "diagram") {
    // This branch is the one that was missing. `"diagram"` has been a legal `select.kind` since the
    // Diagrams AI panel started filing notifications with it, and every one of them opened the
    // gallery with nothing selected — the target was accepted by the type and then quietly ignored
    // here, which is the failure mode a closed union is supposed to prevent and does not, because
    // an `if/else` chain has no exhaustiveness check.
    const { ensureDiagramsStoreLoaded, useDiagramsStore } = await import("./diagramsStore");
    // Same ordering as notes: the view's own mount effect loads the tree and a first load clears
    // `activeId` on its way through, so opening the diagram before that settles would have it
    // blanked a beat later by the view arriving.
    await ensureDiagramsStoreLoaded();
    await useDiagramsStore.getState().openDiagram(id);
  } else if (kind === "reviewSession") {
    const { useWorkItemReviewStore } = await import("./workItemReviewStore");
    await useWorkItemReviewStore.getState().openById(id);
  } else if (kind === "chatConversation") {
    // A conversation is filed under its repository, so without one there is nothing to open — only
    // the panel, which was already opened above. Its own tab: nothing else has to be cleared.
    if (!target.projectId) return;
    const { openChat } = await import("../lib/aiPanelNav");
    await openChat(target.projectId, id);
  } else if (kind === "chatAppConversation") {
    // No project needed, and that is the whole difference from the branch above: a conversation in
    // this workspace addresses itself by its own id and usually belongs to no repository at all.
    const { useConversationStore } = await import("./conversationStore");
    await useConversationStore.getState().open(id);
  } else if (kind === "workspaceChat") {
    const [workspaceId, conversationId] = id.split("::");
    if (!workspaceId || !conversationId) return;
    const { openWorkspaceChat } = await import("../lib/aiPanelNav");
    openWorkspaceChat(workspaceId, { conversationId });
  } else if (kind === "job") {
    await showJobInAiPanel(id);
  } else if (kind === "finding") {
    const [jobId, findingId] = id.split("::");
    await showJobInAiPanel(jobId, findingId || null);
  } else if (kind === "pullRequest") {
    const [projectId, prNumber] = id.split("::");
    const prId = Number(prNumber);
    if (!projectId || !Number.isFinite(prId)) return;
    const [{ usePrStore }, { useAiPanelStore }] = await Promise.all([import("./prStore"), import("./aiPanelStore")]);
    const pr = await usePrStore.getState().ensureProjectPr(projectId, prId);
    if (pr) useAiPanelStore.getState().open({ kind: "pr", projectId, pr });
  } else if (kind === "pipelineRun") {
    // The view is already opening (the target names it); this only has to put the right run
    // under the cursor. The store re-reads it rather than trusting a snapshot: a run that was
    // running when the notification was pushed has moved on by the time anyone follows it.
    const { useCiStore } = await import("./ciStore");
    await useCiStore.getState().openByKey(id);
  } else {
    // The exhaustiveness check this chain did not have.
    //
    // `"diagram"` sat in the union for the whole life of the Diagrams AI panel with no branch to
    // match it, and nothing said so: an `if/else` chain over a closed union falls off the end in
    // silence, and the only symptom was a notification that opened the gallery and selected
    // nothing. Assigning the narrowed `kind` to `never` turns the next such omission into a
    // compile error at the moment the union grows.
    const unhandled: never = kind;
    void unhandled;
  }
}

/**
 * Hands the list to paired phones, whenever it changes (`list_notifications` in
 * `src-tauri/src/remotectl/dispatch.rs`).
 *
 * Rendered in this window's language, because the phone's own string table has none of these keys;
 * republished when the language changes. A row waiting on the user carries the buttons a phone may
 * press (`PhoneAction`): the backend runs them only if they are in the list published here, so a
 * phone cannot invent an approval for something the desktop never showed it.
 */
function publishToPhones(): void {
  remotectlPublishNotifications(
    useNotificationStore.getState().items.slice(0, 100).map((item) => ({
      id: item.id,
      source: translate(NOTIFICATION_SOURCE_LABEL[item.source]),
      title: translate(item.titleKey, item.params),
      detail: item.detail ?? null,
      status: item.status,
      finishedAt: item.finishedAt,
      workspaceId: item.workspaceId,
      count: item.count,
      resolved: item.resolvedAt !== undefined,
      actions:
        item.status === "action" && item.resolvedAt === undefined
          ? (item.actions ?? []).flatMap((action) =>
              action.phone ? [{ label: translate(action.labelKey, action.params), ...action.phone }] : [],
            )
          : [],
    })),
  );
}

if (isMainWindow() && inTauri()) {
  // A floating window's work, announced where the bell, the cards and the sound are — see `notify`.
  onWindowMessage((message) => {
    if (message.kind === "notification") fileHere(message.input);
    else if (message.kind === "notification-resolve") useNotificationStore.getState().resolve(message.key, message.outcome);
  });

  // A press on the system's notification: the window is already brought forward by the backend.
  // `tap` is the notification itself — go where it leads; anything else is one of its buttons.
  onNativeNotificationAction(({ id, action }) => {
    const item = useNotificationStore.getState().items.find((n) => n.id === id);
    if (!item) return;
    const button = action === "tap" ? undefined : item.actions?.find((candidate) => candidate.id === action);
    const run = button ? runNotificationAction(item, button) : followNotification(item);
    void run.catch((e: unknown) => console.warn("notification action failed", e));
  });

  startFocusWatch();

  let pending: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(pending);
    pending = setTimeout(publishToPhones, 250);
  };
  let saving: ReturnType<typeof setTimeout> | undefined;
  let badge = -1;
  useNotificationStore.subscribe((state, previous) => {
    if (state.items === previous.items) return;
    schedule();
    // Saved a beat later, once per burst: a run of jobs finishing together is one write.
    clearTimeout(saving);
    saving = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(useNotificationStore.getState().items));
      } catch {
        // A full or unavailable storage loses the history, not the app.
      }
    }, 400);
    const waiting = pendingActions(state.items).length;
    if (waiting !== badge) {
      badge = waiting;
      setAttentionBadge(waiting);
    }
  });
  const waiting = pendingActions(useNotificationStore.getState().items).length;
  badge = waiting;
  setAttentionBadge(waiting);
  useLanguageStore.subscribe(schedule);
  schedule();
}
