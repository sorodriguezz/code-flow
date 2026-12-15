import { create } from "zustand";
import { chatShellRun, chatShellStop, onChatShellOutput, type ChatShellResult } from "../lib/tauri/chatShell";

/**
 * The commands the assistant's chats are running for the user — `!`, `/test`, `/run`, `/diff`,
 * `/status`, a `/goal`'s check — per composer (the tab's key), so the strip above the box can show
 * each one live with a Stop, and the repository a workspace chat's `!` goes to (`/repo`).
 *
 * A run is the composer's until it ends; what it printed is then attached to the next question by
 * whoever started it, and the run leaves the strip.
 */
export interface ShellRun {
  id: string;
  /** What is shown: the command as typed, or the command's name (`/test`). */
  label: string;
  command: string;
  repoName: string;
  repoPath: string;
  startedAt: number;
  /** The last few lines printed, for the strip. */
  tail: string;
}

/** What the strip shows of a run's output: its last lines. */
const TAIL_CHARS = 1_600;

interface ChatShellState {
  runs: Record<string, ShellRun[]>;
  /** The repository a workspace chat's `!` runs in, by tab — set by `/repo` or the chip's menu. */
  target: Record<string, string>;
  setTarget: (tabKey: string, repoId: string | null) => void;
  /** Runs `command` for `tabKey`'s composer and resolves with how it ended. */
  run: (tabKey: string, opts: { label: string; command: string; repoName: string; repoPath: string }) => Promise<ChatShellResult>;
  stop: (runId: string) => void;
}

let listening: Promise<unknown> | null = null;

function ensureListening(): void {
  if (listening) return;
  listening = onChatShellOutput(({ runId, chunk }) => {
    useChatShellStore.setState((s) => {
      for (const [key, list] of Object.entries(s.runs)) {
        const at = list.findIndex((run) => run.id === runId);
        if (at === -1) continue;
        const next = list.slice();
        next[at] = { ...list[at], tail: (list[at].tail + chunk).slice(-TAIL_CHARS) };
        return { runs: { ...s.runs, [key]: next } };
      }
      return s;
    });
  }).catch(() => {
    listening = null;
  });
}

export const useChatShellStore = create<ChatShellState>((set) => ({
  runs: {},
  target: {},
  setTarget: (tabKey, repoId) =>
    set((s) => {
      const target = { ...s.target };
      if (repoId) target[tabKey] = repoId;
      else delete target[tabKey];
      return { target };
    }),
  run: async (tabKey, { label, command, repoName, repoPath }) => {
    ensureListening();
    const id = `sh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const run: ShellRun = { id, label, command, repoName, repoPath, startedAt: Date.now(), tail: "" };
    set((s) => ({ runs: { ...s.runs, [tabKey]: [...(s.runs[tabKey] ?? []), run] } }));
    try {
      return await chatShellRun(id, repoPath, command);
    } finally {
      set((s) => ({ runs: { ...s.runs, [tabKey]: (s.runs[tabKey] ?? []).filter((r) => r.id !== id) } }));
    }
  },
  stop: (runId) => void chatShellStop(runId).catch(() => {}),
}));

const NO_RUNS: ShellRun[] = [];

export function useShellRuns(tabKey: string): ShellRun[] {
  return useChatShellStore((s) => s.runs[tabKey] ?? NO_RUNS);
}
