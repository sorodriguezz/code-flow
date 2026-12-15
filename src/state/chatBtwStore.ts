import { create } from "zustand";
import { chatSideQuestion } from "../lib/tauri/chatShell";
import { cancelAiRun } from "../lib/tauri/commands";

/** One `/btw`: the question, and its answer once it comes. */
export interface BtwEntry {
  id: string;
  question: string;
  status: "running" | "done" | "failed" | "stopped";
  answer: string;
  startedAt: number;
}

interface AskArgs {
  question: string;
  /** The conversation's end, as the chat shows it — what the question is asked against. */
  context: string;
  provider: string | null;
  model: string | null;
  workspaceId: string | null;
}

interface BtwState {
  byTab: Record<string, BtwEntry[]>;
  ask: (tabKey: string, args: AskArgs) => void;
  stop: (tabKey: string, id: string) => void;
  dismiss: (tabKey: string, id: string) => void;
}

/** How many side answers a chat keeps on screen; the oldest goes when another is asked. */
const KEEP = 3;

/**
 * `/btw` — questions on the side of an assistant chat (`useChatPrefixes`).
 *
 * Each one is a run of its own (`chat_side_question`) on the conversation's engine and model, with
 * the conversation as context: it is answered while a turn may still be running, and neither the
 * question nor the answer is written to the conversation. The answer stays above the box, by tab,
 * until it is closed — this window only; nothing here is persisted.
 */
export const useChatBtwStore = create<BtwState>((set, get) => {
  const patch = (tabKey: string, id: string, change: Partial<BtwEntry>) =>
    set((s) => ({ byTab: { ...s.byTab, [tabKey]: (s.byTab[tabKey] ?? []).map((e) => (e.id === id ? { ...e, ...change } : e)) } }));
  return {
    byTab: {},
    ask: (tabKey, args) => {
      const id = crypto.randomUUID();
      const entry: BtwEntry = { id, question: args.question, status: "running", answer: "", startedAt: Date.now() };
      set((s) => ({ byTab: { ...s.byTab, [tabKey]: [...(s.byTab[tabKey] ?? []), entry].slice(-KEEP) } }));
      chatSideQuestion({ ...args, runId: id })
        .then((answer) => {
          if (get().byTab[tabKey]?.find((e) => e.id === id)?.status !== "running") return;
          patch(tabKey, id, { status: "done", answer });
        })
        .catch((e: unknown) => {
          if (get().byTab[tabKey]?.find((e2) => e2.id === id)?.status !== "running") return;
          patch(tabKey, id, { status: "failed", answer: String(e) });
        });
    },
    stop: (tabKey, id) => {
      void cancelAiRun(id).catch(() => false);
      patch(tabKey, id, { status: "stopped" });
    },
    dismiss: (tabKey, id) => {
      const entry = get().byTab[tabKey]?.find((e) => e.id === id);
      if (entry?.status === "running") void cancelAiRun(id).catch(() => false);
      set((s) => ({ byTab: { ...s.byTab, [tabKey]: (s.byTab[tabKey] ?? []).filter((e) => e.id !== id) } }));
    },
  };
});

/** The conversation as context for a side question: its last messages, speaker by speaker. */
export function btwContext(messages: readonly { role: string; content: string }[], last = 30): string {
  return messages
    .slice(-last)
    .filter((m) => m.content.trim())
    .map((m) => `${m.role === "user" ? "Usuario" : m.role === "assistant" ? "Asistente" : m.role}: ${m.content.trim()}`)
    .join("\n\n");
}
