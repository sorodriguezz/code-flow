import { create } from "zustand";
import { onAgentCliCreated, type AgentCliCreated } from "../lib/tauri/events";
import { isMainWindow } from "../lib/windowIdentity";
import { aiMemoryDelete } from "../lib/tauri/memoryCommands";
import { deleteAgentTask } from "../lib/tauri/commands";
import { pushErrorToast } from "./toastStore";
import { useAgentsStore } from "./agentsStore";
import { useUiStore } from "./uiStore";
import { notify, registerNotificationAction, resolveNotification } from "./notificationStore";
import { useWorkspaceStore } from "./workspaceStore";

/** What an agent made through `cf`, as a card the person can open or take back. */
export interface CreatedCard extends AgentCliCreated {
  /** The card's own key: the same row announced twice is still one card. */
  key: string;
}

interface CreatedCardsState {
  cards: CreatedCard[];
  init: () => void;
  open: (card: CreatedCard) => void;
  undo: (card: CreatedCard) => Promise<void>;
  dismiss: (key: string) => void;
}

/** More than this on screen is a wall, not a notice: the oldest give way. */
const MAX_CARDS = 4;

let started = false;

export function cardKey(created: AgentCliCreated): string {
  return `${created.kind}:${created.id}`;
}

/** The cards after `created` arrives: replaces its twin, newest last, oldest dropped past the cap. */
export function withCard(cards: CreatedCard[], created: AgentCliCreated): CreatedCard[] {
  const key = cardKey(created);
  return [...cards.filter((card) => card.key !== key), { ...created, key }].slice(-MAX_CARDS);
}

/** The notification row of a memory an agent proposed — waiting on Keep or Discard. */
export const memoryProposalKey = (id: string) => `memoryProposal:${id}`;
const KEEP_ACTION = "memoryProposal.keep";
const DISCARD_ACTION = "memoryProposal.discard";

/**
 * A memory an agent saved is a proposal until the person keeps it or throws it away — a question,
 * so it is filed as a row that waits («Te necesitan»), with both answers on it and on the system's
 * banner, rather than as a card that could scroll off with nobody having answered. A task stays a
 * card: it is already there to open, and nothing waits on it.
 */
function proposeMemory(created: AgentCliCreated) {
  const key = memoryProposalKey(created.id);
  notify({
    source: "agents",
    workspaceId: useWorkspaceStore.getState().activeWorkspaceId,
    titleKey: "notifications.gaps.memoryProposed",
    detail: created.title,
    status: "action",
    key,
    actions: [
      { id: KEEP_ACTION, labelKey: "notifications.gaps.memoryKeep", primary: true, data: { id: created.id } },
      { id: DISCARD_ACTION, labelKey: "notifications.gaps.memoryDiscard", danger: true, data: { id: created.id } },
    ],
  });
}

export const useCreatedCardsStore = create<CreatedCardsState>((set, get) => ({
  cards: [],

  init: () => {
    if (started || !isMainWindow()) return;
    started = true;
    void onAgentCliCreated((created) => {
      if (created.kind === "memory") proposeMemory(created);
      else set((s) => ({ cards: withCard(s.cards, created) }));
    });
  },

  open: (card) => {
    if (card.kind === "task") {
      void useAgentsStore.getState().select(card.id);
      useUiStore.getState().setActiveView("agents");
    } else {
      useUiStore.getState().openSettings("claude");
      resolveNotification(memoryProposalKey(card.id));
    }
    get().dismiss(card.key);
  },

  // A task goes through the same delete the console's own menu uses, so its worktree is dealt with
  // the way it always is; a memory is simply removed — it was only ever a proposal.
  undo: async (card) => {
    try {
      if (card.kind === "task") await deleteAgentTask(card.id);
      else await aiMemoryDelete(card.id);
      if (card.kind === "task") void useAgentsStore.getState().reloadTasks();
      else resolveNotification(memoryProposalKey(card.id));
      get().dismiss(card.key);
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  dismiss: (key) => set((s) => ({ cards: s.cards.filter((card) => card.key !== key) })),
}));

if (isMainWindow()) {
  // Keeping it is the default the memory already has — it was saved when proposed; the answer only
  // settles the question.
  registerNotificationAction(KEEP_ACTION, (item, action) => {
    resolveNotification(item.key ?? memoryProposalKey(action.data?.id ?? ""));
  });
  registerNotificationAction(DISCARD_ACTION, async (_item, action) => {
    const id = action.data?.id;
    if (!id) return;
    await useCreatedCardsStore.getState().undo({ kind: "memory", id, title: "", key: `memory:${id}` });
  });
}
