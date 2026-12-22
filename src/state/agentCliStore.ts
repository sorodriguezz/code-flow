import { create } from "zustand";
import { agentCliAnswer, agentCliFocus, agentCliSecretAnswer } from "../lib/tauri/commands";
import {
  announceAskIsland,
  claimAgentCliAsk,
  onAgentCliAnswered,
  onAgentCliAsk,
  onAgentCliAskClaimed,
  onAskIslandReady,
  onAgentCliDone,
  onAgentCliNotify,
  onAgentCliOpen,
  onAgentCliReview,
  type AgentCliAsk,
} from "../lib/tauri/events";
import { CLAIM_GRACE_MS, asksForMain, forgottenBy, heldByIsland, isForIsland } from "../lib/askRouting";
import { parseChatIslandRef } from "../lib/chatIslandSync";
import { WINDOW } from "../lib/windowIdentity";
import { useWindowStore } from "./windowStore";
import { onBrowserShow } from "../lib/tauri/browserCommands";
import { openInCodeFlow } from "../lib/webPreview";
import { focusEditorOn } from "../lib/editorIslands";
import { taskForCwd } from "../lib/agents/terminalTask";
import { isMainWindow } from "../lib/windowIdentity";
import { useAgentsStore } from "./agentsStore";
import { useTaskReviewStore } from "./taskReviewStore";
import { useToastStore } from "./toastStore";
import { useUiStore } from "./uiStore";
import { useWorkspaceStore } from "./workspaceStore";
import { translate } from "./languageStore";
import { listen } from "@tauri-apps/api/event";
import {
  ASK_KEY_PREFIX,
  notify,
  followNotification,
  registerNotificationAction,
  resolveNotification,
  useNotificationStore,
  type NotificationAction,
  type NotificationSource,
  type NotificationTarget,
} from "./notificationStore";
import type { TranslationKey } from "../lib/i18n/translations";

/**
 * The window's half of `cf` — the command an agent runs inside one of this app's shells.
 *
 * What arrives from the endpoint (`src-tauri/src/agentcli.rs`), and the one thing that goes back:
 *
 * - `notify` becomes a line in the app, wherever the user is; `done` the same, said as an agent
 *   finishing (its card on the rail turns Done on the backend's side).
 * - `ask` becomes a question in front of them, as a notice that waits (its card, its row in «Te
 *   necesitan»); the dialog opens only when the user asks to see it whole («Ver»): Yes or No is the exit code, what they typed is what
 *   `cf ask` prints. The same queue carries `choose` (one of several answers), the guard's
 *   destructive commands, and every use of a saved credential (`secret`, `db`, `http`) — see
 *   `AgentAskModal`. Questions queue — several agents can ask at once (a race is several of them)
 *   and each shell is blocked on its own, so a second one must never take the first one's place.
 * - `review` opens the diff of the task that owns the folder the agent is standing in — the same
 *   match the terminal's own menu makes, so "my worktree" means one thing everywhere.
 * - `open` puts a project's file on screen in the editor, at a line; `browser:show` (an agent's
 *   `browser_open`) a page, where `lib/webPreview` says it goes.
 * - and what the window has in focus goes the other way, so `cf status` can answer.
 *
 * One subscription set, in the main window only: the events reach every window because the endpoint
 * has no business knowing which one is the console.
 *
 * The one exception is a question of a chat that lives in a window of its own (a chat island): that
 * window listens for its own conversation's questions and shows them, and the main window leaves
 * them to it — taking them back if the window never takes one or closes. See `lib/askRouting`.
 */

interface AgentCliState {
  /** The questions `cf ask` is waiting on that this window shows, oldest first. */
  asks: AgentCliAsk[];
  /**
   * The question the dialog has open in the main window, by id — only the one the user opened from
   * its notice («Ver»). The notice is where a question is answered there: a dialog that took the
   * window by itself put a second copy of the same question over whatever the user was doing. A
   * chat's own window has no notices, so there the dialog still opens by itself (see `onScreen`).
   */
  viewing: string | null;
  init: () => void;
  /** Answers the question on screen. `yes` is what `cf` exits 0 on; `always` is "allow in this
   *  terminal" where the question offered it. */
  answer: (yes: boolean, text: string, always?: boolean) => void;
  /** Opens the dialog on one question: its whole command, a note, its options. */
  view: (id: string) => void;
  /** Closes the dialog without deciding: the notice keeps waiting. */
  closeView: () => void;
  /** Answers one question by id, wherever it is in the queue — a notification's button, which may
   *  be pressed for a question that is not the one on screen. Never "always": that choice is the
   *  dialog's checkbox, read with the command in front of the user. */
  answerById: (id: string, yes: boolean) => void;
  /** Hands over the secrets a question asked for, one per field. */
  answerSecret: (id: string, values: string[], keep: SecretKeep) => void;
}

/** How long a typed secret is kept: this use, this chat (in memory), or the Llavero as well. */
export type SecretKeep = "once" | "chat" | "vault";

/** The chats of this window with their box for secrets mounted, and whether each can be seen. */
const secretBoxes = new Map<string, Set<() => boolean>>();

/** A chat's composer saying it shows its own questions about secrets (`SecretBox`). */
export function registerSecretBox(conversationId: string, visible: () => boolean): () => void {
  const boxes = secretBoxes.get(conversationId) ?? new Set();
  boxes.add(visible);
  secretBoxes.set(conversationId, boxes);
  return () => {
    boxes.delete(visible);
    if (boxes.size === 0) secretBoxes.delete(conversationId);
  };
}

/** Whether the question is on screen over its own chat's composer. */
function inItsChat(ask: AgentCliAsk): boolean {
  if (ask.kind !== "secret" || !ask.chat) return false;
  return [...(secretBoxes.get(ask.chat.conversationId) ?? [])].some((visible) => visible());
}

/** Files the question's notice — at once, or once its chat is no longer what the user is looking at:
 *  the box is already in front of them, and a notice would say the same thing twice. */
function fileWhenUnseen(ask: AgentCliAsk): void {
  const since = Date.now();
  const seen = () => inItsChat(ask) && document.hasFocus();
  if (!seen()) {
    fileAsk(ask, since);
    return;
  }
  const timer = setInterval(() => {
    const waiting = pending.some((one) => one.id === ask.id);
    if (waiting && seen()) return;
    clearInterval(timer);
    if (waiting) fileAsk(ask, since);
  }, 1000);
}

let started = false;

/** Every question still waiting that this window knows of, oldest first. `asks` is the part of it
 *  this window shows. */
let pending: AgentCliAsk[] = [];
/** Questions a chat's own window said it has on screen. */
const claimed = new Set<string>();
/** Questions the main window has given a chat's own window its time to take. */
const waited = new Set<string>();

/** The conversations that are in a window of their own right now. */
function islandConversations(): Set<string> {
  const held = new Set<string>();
  for (const satellite of useWindowStore.getState().satellites) {
    if (satellite.kind !== "chat") continue;
    const ref = parseChatIslandRef(satellite.ref_id);
    if (ref) held.add(ref.conversationId);
  }
  return held;
}

/** The conversation this window holds, when it is a chat island. */
function ownConversation(): string | null {
  return WINDOW.satellite?.kind === "chat" ? (parseChatIslandRef(WINDOW.satellite.refId)?.conversationId ?? null) : null;
}

/** Puts on screen what this window shows of `pending`. */
function refresh(): void {
  const shown = isMainWindow() ? asksForMain(pending, islandConversations(), claimed, waited) : pending;
  const before = useAgentCliStore.getState().asks;
  if (shown.length === before.length && shown.every((ask, index) => ask === before[index])) return;
  useAgentCliStore.setState({ asks: shown });
}

function settle(id: string): void {
  pending = pending.filter((ask) => ask.id !== id);
  claimed.delete(id);
  waited.delete(id);
  if (useAgentCliStore.getState().viewing === id) useAgentCliStore.setState({ viewing: null });
  refresh();
}

/** The question the dialog shows in this window, if any: in the main window the one opened from
 *  its notice, in a chat's own window the oldest of its own. */
export function onScreen(state: Pick<AgentCliState, "asks" | "viewing">): AgentCliAsk | null {
  // A secret is asked over the chat's own composer, not in a dialog on top of it.
  if (!isMainWindow()) return state.asks.find((ask) => !inItsChat(ask)) ?? null;
  return state.viewing ? (state.asks.find((ask) => ask.id === state.viewing) ?? null) : null;
}

// ------------------------------------------------------------------------------- notifications
//
// A question is also a row in «Te necesitan»: the dialog only reaches someone looking at this
// window, and a shell blocked on a question nobody saw used to time out in silence ten minutes
// later. Filed by the main window only — every window hears `agentcli:ask`.

/** How long `cf ask` waits before giving up (`ASK_TIMEOUT` in `agentcli.rs`). */
const ASK_TIMEOUT_MS = 10 * 60_000;
/** How long before that the user is warned once more. */
const ASK_WARN_BEFORE_MS = 2 * 60_000;
/** Timers of the "about to expire" warning, by question id. */
const expiring = new Map<string, ReturnType<typeof setTimeout>>();

const askKey = (id: string) => `${ASK_KEY_PREFIX}${id}`;
const expiringKey = (id: string) => `askExpiring:${id}`;

/** Where the question can be read in context: the chat whose turn asked, or the task whose folder
 *  the shell is in. */
function askTarget(ask: AgentCliAsk): NotificationTarget | undefined {
  const chat = ask.chat;
  if (chat?.kind === "repo" && chat.projectId) {
    return { openAiPanel: true, projectId: chat.projectId, select: { kind: "chatConversation", id: chat.conversationId } };
  }
  if (chat?.kind === "workspace") {
    return { openAiPanel: true, select: { kind: "workspaceChat", id: `${chat.workspaceId}::${chat.conversationId}` } };
  }
  if (chat?.kind === "chat") return { view: "chat", select: { kind: "chatAppConversation", id: chat.conversationId } };
  const task = ask.cwd ? taskForCwd(useAgentsStore.getState().tasks, ask.cwd) : null;
  return task ? { view: "agents", select: { kind: "agentTask", id: task.id } } : undefined;
}

/** The dialog's own titles, so the row and the dialog say the same thing. */
const ASK_TITLE: Record<AgentCliAsk["kind"], TranslationKey> = {
  ask: "agentcli.askTitle",
  choose: "agentcli.chooseTitle",
  guard: "agentcli.guardTitle",
  secret: "agentcli.secretTitle",
  db: "agentcli.dbTitle",
  http: "agentcli.httpTitle",
  tool: "agentcli.toolTitle",
};

/** The command, statement or question, cut to what a row and a system banner can show. */
function askDetail(ask: AgentCliAsk): string {
  const parts = [ask.fields?.length ? ask.fields.map((field) => field.label).join(", ") : ask.question, ask.detail].map((part) => (part ?? "").trim()).filter(Boolean);
  const text = parts.join(" — ").replace(/\s+/g, " ");
  return text.length > 240 ? `${text.slice(0, 239)}…` : text;
}

function askSource(ask: AgentCliAsk): NotificationSource {
  if (!ask.chat) return "agents";
  return ask.chat.kind === "chat" ? "chatApp" : "chat";
}

function askActions(ask: AgentCliAsk, target: NotificationTarget | undefined): NotificationAction[] {
  const actions: NotificationAction[] = [];
  // A secret has to be typed: the notice can only refuse it, and «Ver» opens where to type it.
  if (ask.fields?.length) {
    return [
      { id: "agentcliShow", labelKey: "chat.secret.write", primary: true, data: { id: ask.id } },
      { id: "agentcliDeny", labelKey: "agentcli.deny", data: { id: ask.id } },
    ];
  }
  // A choice needs one of its options, and a typed one at that: only the dialog can take it.
  if (ask.kind !== "choose") {
    const approval = ask.kind !== "ask";
    // Saved credentials are used from the desk only; a phone may answer a question, a tool use or
    // the guard (see `notification_act` in `remotectl/dispatch.rs`).
    const phone = ask.kind === "ask" || ask.kind === "tool" || ask.kind === "guard";
    actions.push(
      {
        id: "agentcliAllow",
        labelKey: approval ? "agentcli.allow" : "agentcli.yes",
        primary: true,
        danger: ask.kind === "guard",
        data: { id: ask.id },
        phone: phone ? { kind: "agentcliAsk", id: ask.id, approve: true } : undefined,
      },
      {
        id: "agentcliDeny",
        labelKey: approval ? "agentcli.deny" : "agentcli.no",
        data: { id: ask.id },
        phone: phone ? { kind: "agentcliAsk", id: ask.id, approve: false } : undefined,
      },
    );
  }
  if (target || ask.chat) actions.push({ id: "agentcliShow", labelKey: "notifications.needs.open", primary: ask.kind === "choose", data: { id: ask.id } });
  return actions;
}

function workspaceOfAsk(ask: AgentCliAsk): string | null {
  if (ask.chat) return ask.chat.workspaceId;
  const task = ask.cwd ? taskForCwd(useAgentsStore.getState().tasks, ask.cwd) : null;
  return task?.workspace_id ?? useWorkspaceStore.getState().activeWorkspaceId;
}

function fileAsk(ask: AgentCliAsk, since = Date.now()): void {
  const target = askTarget(ask);
  const deadline = since + ASK_TIMEOUT_MS;
  notify({
    source: askSource(ask),
    workspaceId: workspaceOfAsk(ask),
    titleKey: ask.fields?.length ? "chat.secret.noticeTitle" : (ASK_TITLE[ask.kind] ?? ASK_TITLE.ask),
    detail: askDetail(ask),
    status: "action",
    key: askKey(ask.id),
    target,
    actions: askActions(ask, target),
    deadline,
  });
  expiring.set(
    ask.id,
    setTimeout(() => {
      expiring.delete(ask.id);
      if (!pending.some((candidate) => candidate.id === ask.id)) return;
      notify({
        source: askSource(ask),
        workspaceId: workspaceOfAsk(ask),
        titleKey: "notifications.needs.askExpiring",
        detail: askDetail(ask),
        status: "warning",
        key: expiringKey(ask.id),
        target,
      });
    }, Math.max(0, deadline - ASK_WARN_BEFORE_MS - Date.now())),
  );
}

/** The question stopped waiting: its row leaves «Te necesitan», and a warning that it was about to
 *  expire — moot now — goes with it. */
function settleAskRow(id: string, expired: boolean): void {
  const timer = expiring.get(id);
  if (timer !== undefined) clearTimeout(timer);
  expiring.delete(id);
  resolveNotification(askKey(id), expired ? "expired" : "done");
  const notifications = useNotificationStore.getState();
  const warned = notifications.items.find((item) => item.key === expiringKey(id));
  if (warned && !expired) notifications.remove(warned.id);
}

let askActionsRegistered = false;

function registerAskActions(): void {
  if (askActionsRegistered) return;
  askActionsRegistered = true;
  registerNotificationAction("agentcliAllow", (_item, action) => {
    if (action.data?.id) useAgentCliStore.getState().answerById(action.data.id, true);
  });
  registerNotificationAction("agentcliDeny", (_item, action) => {
    if (action.data?.id) useAgentCliStore.getState().answerById(action.data.id, false);
  });
  // «Ver»: the whole question. A chat in a window of its own shows it there, so that window is the
  // one to bring up; anywhere else the dialog opens on it. Going to the chat is «Ir».
  registerNotificationAction("agentcliShow", async (item, action) => {
    const ask = pending.find((candidate) => candidate.id === action.data?.id);
    const conversation = ask?.chat?.conversationId;
    const island = conversation
      ? useWindowStore.getState().satellites.find((satellite) => satellite.kind === "chat" && parseChatIslandRef(satellite.ref_id)?.conversationId === conversation)
      : undefined;
    if (island && claimed.has(ask!.id)) {
      await useWindowStore.getState().focus(island.label);
      return;
    }
    if (ask) useAgentCliStore.getState().view(ask.id);
    else if (item.target) await followNotification(item);
  });
}

/** The Llavero was locked when an agent needed one of its entries (`agentcli/vault.rs`). One row
 *  for however many agents were turned away; it leaves when the Llavero opens. */
async function watchVault(): Promise<void> {
  // One left from the previous run asked on behalf of an agent that is gone with it.
  resolveNotification("vaultLocked");
  const { useVaultStore } = await import("./vaultStore");
  void listen<{ entry: string; cwd: string; workspaceId: string | null }>("agentcli:vault-locked", (event) => {
    notify({
      source: "agents",
      workspaceId: event.payload.workspaceId ?? useWorkspaceStore.getState().activeWorkspaceId,
      titleKey: "notifications.needs.vaultLocked",
      detail: event.payload.entry,
      status: "action",
      key: "vaultLocked",
      target: { view: "vault" },
      actions: [{ id: "follow", labelKey: "notifications.needs.unlock", primary: true }],
    });
  });
  useVaultStore.subscribe((state, previous) => {
    if (state.unlocked && !previous.unlocked) resolveNotification("vaultLocked");
  });
}

export const useAgentCliStore = create<AgentCliState>((set, get) => ({
  asks: [],
  viewing: null,

  init: () => {
    if (started) return;
    if (!isMainWindow()) {
      // A chat in a window of its own shows its own conversation's questions, and nothing else of
      // `cf`: every other subscription belongs to the main window.
      const conversation = ownConversation();
      if (!conversation) return;
      started = true;
      void onAgentCliAsk((ask) => {
        if (!isForIsland(ask, conversation)) return;
        pending = [...pending, { ...ask, kind: ask.kind ?? "ask" }];
        refresh();
        // Said to the main window, which otherwise shows it itself after a moment.
        void claimAgentCliAsk(ask.id).catch(() => undefined);
        // The question is here: so is the window, not behind the one the backend raised.
        void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setFocus()).catch(() => undefined);
      });
      void onAgentCliAnswered(settle);
      // This page knows of no question yet: one a page before it took (the window reloaded) is the
      // main window's again.
      void announceAskIsland(conversation).catch(() => undefined);
      return;
    }
    started = true;

    void onAgentCliNotify((text) => {
      // The agent's own words, said as the agent: a line from a process the user started, not an
      // event of the app's.
      useToastStore.getState().pushToast(text, "info");
    });

    void onAgentCliDone(({ text }) => {
      const said = text.trim();
      useToastStore.getState().pushToast(said ? translate("agentcli.doneWith", { text: said }) : translate("agentcli.done"), "info");
    });

    registerAskActions();
    void watchVault();
    void listen<{ label: string; saved: boolean }>("agentcli:secret-saved", ({ payload }) => {
      useToastStore.getState().pushToast(translate(payload.saved ? "chat.secret.saved" : "chat.secret.notSaved", { label: payload.label }), payload.saved ? "success" : "error");
    });

    void onAgentCliAsk((ask) => {
      const normal = { ...ask, kind: ask.kind ?? "ask" };
      pending = [...pending, normal];
      fileWhenUnseen(normal);
      // A chat's own window gets a moment to take its question; if it does not, it is shown here.
      if (heldByIsland(ask, islandConversations())) {
        window.setTimeout(() => {
          waited.add(ask.id);
          refresh();
        }, CLAIM_GRACE_MS);
      } else {
        // Shown here from the start, and it stays: a window its chat moves to afterwards never
        // heard of it, so leaving it to that window would leave it nowhere.
        waited.add(ask.id);
      }
      refresh();
    });
    // Said by the backend just before `answered` when nobody answered in time.
    const expired = new Set<string>();
    void listen<string>("agentcli:expired", (event) => {
      const id = event.payload;
      expired.add(id);
      const ask = pending.find((candidate) => candidate.id === id);
      settleAskRow(id, true);
      notify({
        source: ask ? askSource(ask) : "agents",
        workspaceId: ask ? workspaceOfAsk(ask) : useWorkspaceStore.getState().activeWorkspaceId,
        titleKey: "notifications.needs.askExpired",
        detail: ask ? askDetail(ask) : undefined,
        status: "warning",
        key: `askExpired:${id}`,
        target: ask ? askTarget(ask) : undefined,
      });
    });
    void onAgentCliAnswered((id) => {
      if (!expired.delete(id)) settleAskRow(id, false);
      settle(id);
    });
    // A chat's window whose page started over has forgotten what it had on screen.
    void onAskIslandReady((conversationId) => {
      for (const id of forgottenBy(pending, conversationId)) {
        claimed.delete(id);
        waited.add(id);
      }
      refresh();
    });
    void onAgentCliAskClaimed((id) => {
      claimed.add(id);
      refresh();
    });
    // A chat's window opened or closed: what it held is shown here again, or left to it.
    useWindowStore.subscribe((state, previous) => {
      if (state.satellites !== previous.satellites) refresh();
    });

    void onAgentCliOpen(({ projectId, path, line }) => {
      void focusEditorOn(projectId).then(() => useUiStore.getState().openInEditor(path, line ?? undefined));
    });

    // An agent's `browser_open` (`browser_tools.rs`): a page put in front of the user, by the same
    // rule as a link.
    void onBrowserShow(({ url }) => openInCodeFlow(url));

    void onAgentCliReview((cwd) => {
      const task = taskForCwd(useAgentsStore.getState().tasks, cwd);
      if (!task) return;
      // The request first — the pane reads it as it lands on the task — then the two moves that put
      // that pane on screen. See `taskReviewStore.openRequest`.
      useTaskReviewStore.getState().requestTab(task.id, "review");
      void useAgentsStore.getState().select(task.id);
      useUiStore.getState().setActiveView("agents");
    });

    // What `cf status` answers. Pushed on change rather than asked for, because the endpoint has no
    // way into the renderer: a subscription per store, each firing only when its own value moves.
    const report = () => {
      const workspace = useWorkspaceStore.getState();
      const agents = useAgentsStore.getState();
      const task = agents.tasks.find((candidate) => candidate.id === agents.selectedId) ?? null;
      void agentCliFocus(
        workspace.activeWorkspaceId ?? "",
        workspace.activeProject()?.name ?? "",
        task?.title ?? "",
      ).catch(() => undefined);
    };
    report();
    useWorkspaceStore.subscribe((state, previous) => {
      if (state.activeWorkspaceId !== previous.activeWorkspaceId || state.activeProjectId !== previous.activeProjectId) {
        report();
      }
    });
    useAgentsStore.subscribe((state, previous) => {
      if (state.selectedId !== previous.selectedId) report();
    });
  },

  answer: (yes, text, always = false) => {
    const open = onScreen(get());
    if (!open) return;
    settle(open.id);
    void agentCliAnswer(open.id, yes, text, always && open.always).catch(() => undefined);
  },

  view: (id) => {
    if (pending.some((ask) => ask.id === id)) set({ viewing: id });
  },

  closeView: () => set({ viewing: null }),

  answerById: (id, yes) => {
    if (!pending.some((ask) => ask.id === id)) return;
    settle(id);
    void agentCliAnswer(id, yes, "", false).catch(() => undefined);
  },

  answerSecret: (id, values, keep) => {
    if (!pending.some((ask) => ask.id === id)) return;
    settle(id);
    void agentCliSecretAnswer(id, values, keep).catch(() => undefined);
  },
}));

/** Starts the subscriptions from the app shell. Safe to call more than once — see `init`. */
export function startAgentCli(): void {
  useAgentCliStore.getState().init();
}
