import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** A decision taken in a chat of the assistant (`src-tauri/src/chat_iteration.rs`). */
export interface ChatDecision {
  id: string;
  text: string;
  source: DecisionSource | "";
  /** RFC 3339. */
  at: string;
}

export type DecisionSource = "question" | "alternative" | "selection" | "manual" | "ai";

/** The «Iterar» switches, in the row under the box. */
export interface IterationPrefs {
  planSteps: boolean;
  alternatives: boolean;
  decisions: boolean;
}

export interface ChatIteration {
  decisions: ChatDecision[];
  /** Plan key → `PlanState` (`lib/chatPlan`), read back with `readPlanState`. */
  plans: Record<string, unknown>;
  prefs: IterationPrefs;
}

/** The setting a new chat's switches start from. */
export const ITERATION_DEFAULTS_KEY = "chat_iteration_defaults";

export const chatIterationGet = (conversationId: string) => invoke<ChatIteration>("chat_iteration_get", { conversationId });
export const chatIterationSave = (conversationId: string, change: { plans?: Record<string, unknown>; prefs?: IterationPrefs }) =>
  invoke<void>("chat_iteration_save", { conversationId, plans: change.plans ?? null, prefs: change.prefs ?? null });
export const chatDecisionAdd = (conversationId: string, text: string, source: DecisionSource) =>
  invoke<ChatDecision[]>("chat_decision_add", { conversationId, text, source });
export const chatDecisionEdit = (conversationId: string, id: string, text: string) =>
  invoke<ChatDecision[]>("chat_decision_edit", { conversationId, id, text });
export const chatDecisionRemove = (conversationId: string, id: string) =>
  invoke<ChatDecision[]>("chat_decision_remove", { conversationId, id });

/** A chat's decisions, plans or switches changed — here, in another window, or by a model. */
export const onChatIterationChanged = (handler: (conversationId: string) => void): Promise<UnlistenFn> =>
  listen<string>("chat-iteration:changed", (event) => handler(event.payload));
