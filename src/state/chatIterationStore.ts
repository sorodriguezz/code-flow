import { create } from "zustand";
import type { PlanState } from "../lib/chatPlan";
import { commentsKey, parseComments, type TurnComment } from "../lib/turnComments";
import {
  ITERATION_DEFAULTS_KEY,
  chatDecisionAdd,
  chatDecisionEdit,
  chatDecisionRemove,
  chatIterationGet,
  chatIterationSave,
  onChatIterationChanged,
  type ChatDecision,
  type ChatIteration,
  type DecisionSource,
  type IterationPrefs,
} from "../lib/tauri/iterationCommands";
import { setSetting } from "../lib/tauri/commands";
import { pushErrorToast } from "./toastStore";

const NO_ITERATION: ChatIteration = { decisions: [], plans: {}, prefs: { planSteps: true, alternatives: false, decisions: true } };
export const NO_COMMENTS: readonly TurnComment[] = [];

interface ChatIterationState {
  /** What each open chat keeps beside its transcript, by conversation. Absent until it is read. */
  byConversation: Record<string, ChatIteration>;
  /** Comments on changed lines not sent yet, by conversation: this machine's draft (localStorage). */
  comments: Record<string, readonly TurnComment[]>;
  load: (conversationId: string) => Promise<void>;
  setPlan: (conversationId: string, key: string, state: PlanState) => void;
  setPrefs: (conversationId: string, prefs: IterationPrefs) => void;
  /** «Usar en chats nuevos». */
  saveDefaults: (prefs: IterationPrefs) => Promise<boolean>;
  addDecision: (conversationId: string, text: string, source: DecisionSource) => Promise<boolean>;
  editDecision: (conversationId: string, id: string, text: string) => Promise<void>;
  removeDecision: (conversationId: string, id: string) => Promise<void>;
  setComments: (conversationId: string, comments: readonly TurnComment[]) => void;
}

/** Bumped by every local change of a conversation: a read that started before it is stale. */
const versions = new Map<string, number>();
/** Saves still on their way, by conversation; the event each one raises is this window's own. */
const saving = new Map<string, number>();
const bump = (id: string) => versions.set(id, (versions.get(id) ?? 0) + 1);

let listening = false;

function readComments(conversationId: string): readonly TurnComment[] {
  try {
    return parseComments(localStorage.getItem(commentsKey(conversationId)));
  } catch {
    return NO_COMMENTS;
  }
}

/**
 * What the assistant's two chats keep to be iterated on (`chat_iteration.rs`): the decisions, what
 * was done to each plan and the «Iterar» switches — one row per conversation, shared by every window
 * — and the comments on changed lines, which are a draft of this machine's.
 */
export const useChatIterationStore = create<ChatIterationState>((set, get) => {
  const patch = (id: string, change: (was: ChatIteration) => ChatIteration) => {
    bump(id);
    set((s) => ({ byConversation: { ...s.byConversation, [id]: change(s.byConversation[id] ?? NO_ITERATION) } }));
  };
  const save = async (id: string, change: Parameters<typeof chatIterationSave>[1]) => {
    saving.set(id, (saving.get(id) ?? 0) + 1);
    let failed = false;
    try {
      await chatIterationSave(id, change);
    } catch (error) {
      failed = true;
      pushErrorToast(String(error));
    } finally {
      saving.set(id, (saving.get(id) ?? 1) - 1);
    }
    // What is on screen was not kept: show what is.
    if (failed) await get().load(id);
  };
  const decided = (id: string, decisions: ChatDecision[]) => patch(id, (was) => ({ ...was, decisions }));

  return {
    byConversation: {},
    comments: {},

    load: async (id) => {
      if (!listening) {
        listening = true;
        void onChatIterationChanged((changed) => {
          if (get().byConversation[changed] && !saving.get(changed)) void get().load(changed);
        }).catch(() => {
          listening = false;
        });
      }
      if (!get().comments[id]) set((s) => ({ comments: { ...s.comments, [id]: readComments(id) } }));
      const version = versions.get(id) ?? 0;
      try {
        const read = await chatIterationGet(id);
        if ((versions.get(id) ?? 0) === version) set((s) => ({ byConversation: { ...s.byConversation, [id]: read } }));
      } catch (error) {
        console.warn("chat iteration not read", error);
      }
    },

    setPlan: (id, key, state) => {
      patch(id, (was) => ({ ...was, plans: { ...was.plans, [key]: state } }));
      void save(id, { plans: get().byConversation[id].plans });
    },
    setPrefs: (id, prefs) => {
      patch(id, (was) => ({ ...was, prefs }));
      void save(id, { prefs });
    },
    saveDefaults: async (prefs) => {
      try {
        await setSetting(ITERATION_DEFAULTS_KEY, JSON.stringify(prefs));
        return true;
      } catch (error) {
        pushErrorToast(String(error));
        return false;
      }
    },

    addDecision: async (id, text, source) => {
      try {
        decided(id, await chatDecisionAdd(id, text, source));
        return true;
      } catch (error) {
        pushErrorToast(String(error));
        return false;
      }
    },
    editDecision: async (id, decision, text) => {
      try {
        decided(id, await chatDecisionEdit(id, decision, text));
      } catch (error) {
        pushErrorToast(String(error));
      }
    },
    removeDecision: async (id, decision) => {
      try {
        decided(id, await chatDecisionRemove(id, decision));
      } catch (error) {
        pushErrorToast(String(error));
      }
    },

    setComments: (id, comments) => {
      set((s) => ({ comments: { ...s.comments, [id]: comments } }));
      try {
        if (comments.length > 0) localStorage.setItem(commentsKey(id), JSON.stringify(comments));
        else localStorage.removeItem(commentsKey(id));
      } catch {
        // Blocked storage: the draft lasts this session.
      }
    },
  };
});

export { NO_ITERATION };
