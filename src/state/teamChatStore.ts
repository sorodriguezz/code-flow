import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { teamChatCancel, teamChatDelete, teamChatOpen, teamChatSend, teamChatState } from "../lib/tauri/teamCommands";
import type { ChatAttachment } from "../lib/tauri/chatCommands";
import { teamChatIdOf, type TeamChatState } from "../types/team";
import { useAgentsStore } from "./agentsStore";
import { useAiRunStore } from "./aiRunStore";
import { useChatStore } from "./chatStore";
import { pushErrorToast } from "./toastStore";
import { translate } from "./languageStore";
import { notify } from "./notificationStore";
import { askMain, teamChatOnScreen, useTeamChatWindowStore } from "./teamChatWindowStore";
import { splitAttachmentNote } from "../lib/attachmentNote";
import { onWindowMessage } from "../lib/windowBus";
import { isMainWindow, MAIN_LABEL } from "../lib/windowIdentity";

export const teamChatBusy = (state: TeamChatState | undefined) => state?.chat.status === "running" || state?.chat.status === "cancelling";

/** The chats whose turn was sent from this window: the one that says so when it ends, so a turn
 *  watched from two windows is announced once. */
const awaited = new Set<string>();

/** The chats this window is deleting: it tidies up after them itself, in its own order. */
const deleting = new Set<string>();

/** Drops what this window holds of a conversation that no longer exists: its state, and the tasks
 *  that stood for it among the agents' — the lead's and each member's. */
function forget(chatId: string): void {
  awaited.delete(chatId);
  const state = useTeamChatStore.getState().states[chatId];
  if (state?.chat.activeRunId) useAiRunStore.getState().settle(state.chat.activeRunId);
  useTeamChatStore.setState((s) => {
    if (!(chatId in s.states)) return s;
    const { [chatId]: _gone, ...states } = s.states;
    return { states };
  });
  useAgentsStore.setState((s) => {
    const gone = s.tasks.filter((task) => teamChatIdOf(task) === chatId).map((task) => task.id);
    if (gone.length === 0) return s;
    const live = { ...s.live };
    for (const id of gone) delete live[id];
    return { tasks: s.tasks.filter((task) => !gone.includes(task.id)), live, selectedId: s.selectedId && gone.includes(s.selectedId) ? null : s.selectedId };
  });
}

/** Unfolds the floating window of `chatId`, reading the conversation first when this window has
 *  not seen it — the window is the team's, and only the conversation says which team that is. */
export async function openTeamChatWindow(chatId: string): Promise<void> {
  if (!useTeamChatStore.getState().states[chatId]) await useTeamChatStore.getState().refresh(chatId);
  const state = useTeamChatStore.getState().states[chatId];
  if (state) useTeamChatWindowStore.getState().open(chatId, state.chat.teamId, { workspaceId: state.chat.workspaceId, title: state.chat.teamName });
}

/**
 * A turn ended. Seen happening, that is all there is to say; otherwise its window's chip is
 * marked and the bell keeps a row, whose card says it where the user is now and leads to the
 * conversation's window.
 *
 * The chip, the bell and the user's other work are the main window's: a turn sent from a floating
 * window is announced there, told whether its own window was showing it.
 */
function announce(state: TeamChatState): void {
  const { chat } = state;
  const failed = chat.status === "error" || Boolean(chat.error);
  if (!isMainWindow()) return askMain({ do: "ended", chatId: chat.id, how: failed ? "error" : "done", seen: teamChatOnScreen(chat.id) });
  if (teamChatOnScreen(chat.id)) return;
  tell(state, failed);
}

/** Says a turn nobody saw end has ended: the chip and the bell. */
function tell(state: TeamChatState, failed: boolean): void {
  const { chat } = state;
  useTeamChatWindowStore.getState().markUnread(chat.id, failed ? "error" : "done");
  const titleKey = failed ? "notifications.teamChatFailed" : "notifications.teamChatDone";
  const asked = [...state.messages].reverse().find((message) => message.role === "user");
  const detail = asked ? splitAttachmentNote(asked.content).text.trim().split("\n")[0].slice(0, 120) : undefined;
  // The notification's card is the toast it used to come with (two cards for one turn), and its
  // button is the way back the toast offered.
  notify({
    source: "agents",
    titleKey,
    params: { team: chat.teamName },
    workspaceId: chat.workspaceId,
    target: { select: { kind: "teamChat", id: chat.id } },
    status: failed ? "error" : "success",
    detail,
    key: `teamChatReply:${chat.id}`,
    actions: [{ id: "follow", labelKey: "notifications.openTeamChat", primary: true }],
  });
}

/** The last refresh failure said per chat — the pane polls every few seconds while it runs. */
const refreshFailures = new Map<string, string>();

interface TeamChatStore {
  states: Record<string, TeamChatState>;
  accept: (state: TeamChatState) => void;
  open: (teamId: string, projectId: string | null, fresh?: boolean) => Promise<string>;
  refresh: (chatId: string) => Promise<void>;
  send: (chatId: string, text: string, files?: ChatAttachment[]) => boolean;
  cancel: (chatId: string) => Promise<void>;
  /** Deletes the conversation for good. Its window turns to `next` — another of the team's — or
   *  closes. Resolves to whether it was deleted: the team answering it is a refusal, said in a toast. */
  remove: (chatId: string, next?: string) => Promise<boolean>;
}

export const useTeamChatStore = create<TeamChatStore>((set, get) => ({
  states: {},
  accept: (state) => {
    const { chat, task } = state;
    const previous = get().states[chat.id];
    if (previous && previous.chat.revision > chat.revision) return;
    set((s) => ({ states: { ...s.states, [chat.id]: state } }));
    // A team chat occupies the repository for the whole exchange, including handoffs between
    // members. Keep the ordinary task guards and the dock informed in every window.
    const agents = useAgentsStore.getState();
    const inWorkspace = agents.workspaceId === chat.workspaceId;
    if (inWorkspace || agents.live[task.id]) {
      if (inWorkspace && !agents.tasks.some((t) => t.id === task.id)) agents.adopt(task);
      useAgentsStore.setState((s) => {
        const old = s.live[task.id];
        return {
          tasks: s.tasks.map((t) => t.id === task.id ? { ...task, status: teamChatBusy(state) ? "running" : task.status } : t),
          live: { ...s.live, [task.id]: {
            messages: old?.messages ?? [], sessionId: old?.sessionId ?? null, loaded: old?.loaded ?? false,
            sending: teamChatBusy(state), runId: chat.activeRunId || null,
            runStartedAt: chat.activeRunId === previous?.chat.activeRunId ? old?.runStartedAt ?? Date.now() : Date.now(),
          } },
        };
      });
    }
    if (chat.activeRunId && !useAiRunStore.getState().active[chat.activeRunId]) {
      useAiRunStore.getState().adopt(chat.activeRunId, {
        kindKey: "agents.liveKindAgent", workspaceId: chat.workspaceId,
        detail: `${chat.teamName} · ${chat.members.find((m) => m.id === chat.activeMemberId)?.name ?? ""}`,
        target: { select: { kind: "teamChat", id: chat.id } },
      });
    }
    if (previous?.chat.activeRunId && previous.chat.activeRunId !== chat.activeRunId) useAiRunStore.getState().settle(previous.chat.activeRunId);
    if (awaited.has(chat.id) && previous && teamChatBusy(previous) && !teamChatBusy(state)) {
      awaited.delete(chat.id);
      // One the user stopped needs no telling.
      if (previous.chat.status !== "cancelling") announce(state);
    }
  },
  open: async (teamId, projectId, fresh) => {
    const state = await teamChatOpen(teamId, projectId, fresh);
    get().accept(state);
    return state.chat.id;
  },
  refresh: async (chatId) => {
    try {
      get().accept(await teamChatState(chatId));
      refreshFailures.delete(chatId);
    } catch (error) {
      // Said once per distinct reason: the poll would otherwise repeat the same toast every tick.
      const message = String(error);
      if (refreshFailures.get(chatId) === message) return;
      refreshFailures.set(chatId, message);
      pushErrorToast(message);
    }
  },
  send: (chatId, text, files) => {
    const state = get().states[chatId];
    if (!state || !text.trim() || teamChatBusy(state)) return false;
    if (useAgentsStore.getState().runningInProject(state.chat.projectId, state.task.id)) {
      pushErrorToast(translate("agents.busyInRepo", { name: state.chat.projectName }));
      return false;
    }
    get().accept({ ...state, chat: { ...state.chat, status: "running", error: "" } });
    awaited.add(chatId);
    void teamChatSend(chatId, text.trim(), files?.map((file) => file.id)).then((next) => get().accept(next)).catch((error: unknown) => {
      // Refused before it began: said right here, below, and not as a turn that ended.
      awaited.delete(chatId);
      get().accept({ ...state, chat: { ...state.chat, status: "error", error: String(error) } });
      useAgentsStore.setState((s) => ({ bounced: { ...s.bounced, [state.task.id]: text } }));
      if (files?.length) useChatStore.setState((s) => ({ attachments: { ...s.attachments, [state.task.conversation_id]: [...(s.attachments[state.task.conversation_id] ?? []), ...files] } }));
      pushErrorToast(String(error));
    });
    return true;
  },
  cancel: async (chatId) => {
    const state = get().states[chatId];
    if (state) get().accept({ ...state, chat: { ...state.chat, status: "cancelling" } });
    await teamChatCancel(chatId).catch((error: unknown) => pushErrorToast(String(error)));
    await get().refresh(chatId);
  },
  remove: async (chatId, next) => {
    deleting.add(chatId);
    try {
      await teamChatDelete(chatId);
      // The next conversation is read before the window turns to it, so it never shows a blank.
      if (next && !get().states[next]) await get().refresh(next);
      useTeamChatWindowStore.getState().drop(chatId, next && get().states[next] ? next : undefined);
      forget(chatId);
      return true;
    } catch (error) {
      pushErrorToast(String(error));
      return false;
    } finally {
      deleting.delete(chatId);
    }
  },
}));

if (typeof window !== "undefined") {
  // A turn that ended in a floating window with nobody looking at it: said here, where the bell is.
  if (isMainWindow()) {
    onWindowMessage((message) => {
      if (message.kind !== "float" || message.to !== MAIN_LABEL || message.action.do !== "ended" || message.action.seen) return;
      const { chatId, how } = message.action;
      const state = useTeamChatStore.getState().states[chatId];
      // A team's conversation is told whole; an agent's lights its chip — its task says the rest.
      if (state) tell(state, how === "error");
      else useTeamChatWindowStore.getState().markUnread(chatId, how);
    });
  }
  void listen<{ chatId: string }>("team-chat:changed", (event) => void useTeamChatStore.getState().refresh(event.payload.chatId));
  // Deleted from another window: this one lets go of it too.
  void listen<{ chatId: string }>("team-chat:deleted", (event) => {
    const { chatId } = event.payload;
    if (deleting.has(chatId)) return;
    forget(chatId);
    // Whoever deleted it says what its window does — turn to another of the team's conversations,
    // or close — and says it to the main window, which holds the windows. Only if that never
    // comes (the window that deleted it went away mid-way) is a window left on a conversation that
    // is gone, and then it closes.
    if (isMainWindow()) window.setTimeout(() => useTeamChatWindowStore.getState().drop(chatId), 2000);
  });
}
