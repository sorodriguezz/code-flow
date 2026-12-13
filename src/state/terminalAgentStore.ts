import { create } from "zustand";
import { terminalAgentStates } from "../lib/tauri/commands";
import { onTerminalAgent } from "../lib/tauri/events";
import { AI_PROVIDERS } from "../lib/aiProviders";
import { isMainWindow } from "../lib/windowIdentity";
import {
  followNotification,
  notify,
  registerNotificationAction,
  resolveNotification,
  type NotificationAction,
} from "./notificationStore";
import { useTerminalStore } from "./terminalStore";
import { useWorkspaceStore } from "./workspaceStore";
import type { TerminalAgent } from "../types/domain";

/**
 * The agents running in the app's terminals, as the backend reads them (`agentstatus.rs`): one
 * snapshot per pty session, kept current by `terminal:agent`.
 *
 * Also the two things the rail needs that the backend cannot know:
 *
 * - **What the user has seen.** `seenAt` is when each session was last on screen; a line is unread
 *   while its turn started after that. Session-scoped, like the sessions themselves — a restart
 *   starts every shell afresh, so there is nothing to carry over.
 * - **What is on screen now** (`visible`), so a turn that ends where the user is looking does not
 *   also raise a notification about itself.
 */

interface TerminalAgentStoreState {
  agents: Record<string, TerminalAgent>;
  seenAt: Record<string, number>;
  /** Sessions whose card is the open one. */
  visible: string[];
  init: () => void;
  /** Marks these sessions seen, now. */
  ack: (sessions: readonly string[]) => void;
  setVisible: (sessions: readonly string[]) => void;
}

let started = false;

function agentLabel(provider: string | null): string {
  const found = AI_PROVIDERS.find((candidate) => candidate.id === provider);
  return found?.label ?? provider ?? "Agent";
}

export const useTerminalAgentStore = create<TerminalAgentStoreState>((set, get) => ({
  agents: {},
  seenAt: {},
  visible: [],

  init: () => {
    if (started) return;
    started = true;
    void terminalAgentStates()
      .then((list) => set((s) => ({ agents: { ...Object.fromEntries(list.map((agent) => [agent.session_id, agent])), ...s.agents } })))
      .catch(() => undefined);
    void onTerminalAgent((agent) => {
      const previous = get().agents[agent.session_id];
      set((s) => {
        const { [agent.session_id]: _old, ...rest } = s.agents;
        return { agents: agent.state ? { ...rest, [agent.session_id]: agent } : rest };
      });
      if (previous?.state === "working" && agent.state && agent.state !== "working") announce(agent);
      // It went on (or the shell is gone): the question it stopped on is no longer waiting.
      if (previous?.state === "blocked" && agent.state !== "blocked" && isMainWindow()) {
        resolveNotification(terminalAskKey(agent.session_id));
      }
    });
  },

  ack: (sessions) => {
    if (sessions.length === 0) return;
    const now = Date.now();
    set((s) => ({ seenAt: { ...s.seenAt, ...Object.fromEntries(sessions.map((id) => [id, now])) } }));
  },

  setVisible: (sessions) => {
    const current = get().visible;
    if (current.length === sessions.length && current.every((id, at) => id === sessions[at])) return;
    set({ visible: [...sessions] });
  },
}));

export const terminalAskKey = (sessionId: string) => `terminalAsk:${sessionId}`;

/**
 * «Open terminal»: brings a dock shell back on screen. A notification target cannot name a dock pane
 * (the dock is a panel over every view, not a view), so this button does what following cannot:
 * the repository forward, the dock shown, the shell focused.
 */
const TERMINAL_OPEN_ACTION = "terminal.open";

export function terminalOpenAction(projectId: string, sessionId: string): NotificationAction {
  return { id: TERMINAL_OPEN_ACTION, labelKey: "notifications.terminalOpen", primary: true, data: { projectId, sessionId } };
}

if (isMainWindow()) {
  registerNotificationAction(TERMINAL_OPEN_ACTION, async (item, action) => {
    await followNotification(item);
    const { projectId, sessionId } = action.data ?? {};
    if (!projectId) return;
    const terminals = useTerminalStore.getState();
    terminals.setDockProject(projectId);
    if (sessionId && terminals.byProject[projectId]?.tabs.some((tab) => tab.id === sessionId)) terminals.focus(projectId, sessionId);
    terminals.showDock("terminal");
  });
}

/**
 * Where a terminal belongs: a dock shell is filed under its repository; any other (a worktree's,
 * in the Agents view) is matched to the repository its folder is inside. The workspace follows the
 * repository — not whichever one is in front when the turn ends.
 */
function terminalHome(agent: TerminalAgent): { projectId?: string; workspaceId: string | null; dock: boolean } {
  const workspaces = useWorkspaceStore.getState();
  for (const [projectId, terminals] of Object.entries(useTerminalStore.getState().byProject)) {
    if (terminals.tabs.some((tab) => tab.id === agent.session_id)) {
      return { projectId, workspaceId: workspaces.workspaceOfProject(projectId) ?? workspaces.activeWorkspaceId, dock: true };
    }
  }
  const cwd = agent.cwd.replace(/[\\/]+$/, "");
  let best: { id: string; workspace_id: string; local_path: string } | null = null;
  for (const projects of Object.values(workspaces.projectsByWorkspace)) {
    for (const project of projects) {
      const root = project.local_path.replace(/[\\/]+$/, "");
      const inside = cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}\\`);
      if (inside && (!best || root.length > best.local_path.length)) best = { ...project, local_path: root };
    }
  }
  if (best) return { projectId: best.id, workspaceId: best.workspace_id, dock: false };
  return { workspaceId: workspaces.activeWorkspaceId, dock: false };
}

/** A turn that ended — finished, failed or stopped to ask — where the user is not looking. */
function announce(agent: TerminalAgent): void {
  // Once per machine, not once per window: every window follows the agents, only the main one tells.
  if (!isMainWindow()) return;
  const watching = useTerminalAgentStore.getState().visible.includes(agent.session_id) && !document.hidden;
  if (watching) return;
  const name = agentLabel(agent.agent);
  const home = terminalHome(agent);
  const blocked = agent.state === "blocked";
  notify({
    source: "terminal",
    workspaceId: home.workspaceId,
    // A dock shell has no view of its own — the dock is a panel over whichever view shows — so its
    // repository is brought forward and the view left as it is; a worktree's opens the Agents view.
    target: home.dock ? { projectId: home.projectId } : { view: "agents", projectId: home.projectId },
    titleKey: blocked ? "notifications.terminalAgentAsks" : agent.state === "error" ? "notifications.terminalAgentFailed" : "notifications.terminalAgentDone",
    params: { name },
    // Stopped to ask is waiting on the user until it goes on (resolved in `init`).
    status: agent.state === "error" ? "error" : blocked ? "action" : "success",
    key: blocked ? terminalAskKey(agent.session_id) : undefined,
    actions:
      home.dock && home.projectId
        ? [terminalOpenAction(home.projectId, agent.session_id)]
        : blocked
          ? [{ id: "follow", labelKey: "notifications.go", primary: true }]
          : undefined,
    detail: (agent.prompt || agent.summary || agent.reply).slice(0, 160) || undefined,
  });
}

/** Starts following the terminals' agents from the app shell. Safe to call more than once. */
export function startTerminalAgents(): void {
  useTerminalAgentStore.getState().init();
}
