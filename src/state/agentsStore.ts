import { create } from "zustand";
import type { ChatAttachment } from "../lib/tauri/chatCommands";
import {
  createAgentTask,
  deleteAgentProject,
  deleteAgentTask,
  deleteChatConversation,
  getChatConversation,
  isRepoBusy,
  listAgentProjects,
  listAgentTasks,
  listWorkspaceAgents,
  deleteWorkspaceAgent,
  notifyStateChange,
  renameAgentTask,
  sendChatMessage,
  setAgentTaskGroup,
  setAgentTaskArchived,
  setAgentTaskPinned,
  setAgentTaskPlanning,
  setAgentTaskProject,
  updateAgentTaskRun,
  upsertAgentProject,
  REPO_BUSY_MARKER,
} from "../lib/tauri/commands";
import { notifyTurnSettled } from "./agentEvents";
import { isCancellation, newRunId, snapshotTrace, useAiRunStore, type AiRunAbout } from "./aiRunStore";
import type { ChatMessage } from "./chatStore";
import { parseTrace, traceIdOf } from "../lib/turnTrace";
import { translate } from "./languageStore";
import { deleteWithUndo } from "../lib/undoableDelete";
import { pushErrorToast, useToastStore } from "./toastStore";
import { notify } from "./notificationStore";
import { useUiStore, viewShown } from "./uiStore";
import { WINDOW } from "../lib/windowIdentity";
import { useWorkspaceStore } from "./workspaceStore";
import type { AgentDraft, AgentProject, AgentTask, AgentTaskStatus, WorkspaceAgent } from "../types/domain";
import { reorderWorkspaceAgents, saveWorkspaceAgent } from "../lib/tauri/crewCommands";
import { listen } from "@tauri-apps/api/event";
import { registerIslandApp } from "../lib/islandSync";

/** The repository name the backend put after its busy marker, for the "not now" message. */
function busyRepoName(error: string): string {
  const at = error.indexOf(REPO_BUSY_MARKER);
  return at < 0 ? "" : error.slice(at + REPO_BUSY_MARKER.length).replace(/"$/, "").trim();
}

/** The same name, for a refusal decided here rather than by the backend. Empty if the workspace's
 * repositories are not loaded — the sentence still reads without it, and this is a toast, not a
 * reason to hold the refusal back. */
function repoNameOf(workspaceId: string | null, projectId: string): string {
  if (!workspaceId) return "";
  const projects = useWorkspaceStore.getState().projectsByWorkspace[workspaceId] ?? [];
  return projects.find((project) => project.id === projectId)?.name ?? "";
}

/** How a turn ended, for whoever asked for it. `busy` means it never ran at all. */
export type TurnOutcome =
  | { kind: "ok"; text: string; model: string | null; createdAt: string }
  | { kind: "error"; message: string; busy: boolean }
  | { kind: "cancelled" };

/** How much of the goal names the task until the user renames it. Long enough to tell two apart,
 * short enough for a list row. */
const TITLE_MAX = 64;

export function taskTitleFrom(goal: string): string {
  const oneLine = goal.replace(/\s+/g, " ").trim();
  return oneLine.length > TITLE_MAX ? `${oneLine.slice(0, TITLE_MAX)}…` : oneLine;
}

/** An agent that can actually run: enabled, and pointed at both a provider and a model.
 *
 * The model half is not a nicety — the backend only takes the agent's routing when *both* are
 * non-blank (only then does it call `load_ai_config_as`), so an agent missing one silently runs on the normal chat
 * routing instead. Offering it would mean the picker naming one engine while another answers. */
export function isRunnableAgent(agent: WorkspaceAgent): boolean {
  return agent.enabled && agent.provider.trim() !== "" && agent.model.trim() !== "";
}

/** The live half of a task: everything that only exists while the app is running. The persisted
 * half is the `AgentTask` row; these two are keyed by the same task id. */
export interface AgentTaskLive {
  messages: ChatMessage[];
  /** The engine's own resume token from the last reply — what carries the CLI's context forward. */
  sessionId: string | null;
  runId: string | null;
  runStartedAt: number | null;
  sending: boolean;
  /** Whether the transcript has been read back from disk yet. */
  loaded: boolean;
}

const EMPTY_LIVE: AgentTaskLive = {
  messages: [],
  sessionId: null,
  runId: null,
  runStartedAt: null,
  sending: false,
  loaded: false,
};

/**
 * How many task transcripts stay in memory.
 *
 * `live` only ever grew: a workspace switch keeps the turns still in flight and drops the rest,
 * but browsing thirty tasks inside one workspace left thirty full transcripts — every message of
 * every turn, each carrying the process trace that produced it.
 *
 * Collapsing one is safe *only* because `select` already reads a transcript back from
 * `activity_log` when `loaded` is false, and puts the engine's resume token back with it. That is
 * the same path a task opened for the first time takes, so a collapsed task reopens identically —
 * see `evictableLive` for the three cases where it would not.
 */
const MAX_LIVE_TASKS = 5;

/** Task ids in the order their transcript was last opened, oldest first. Bookkeeping rather than
 * state — nothing renders it. */
let recentTasks: string[] = [];

function touchTask(taskId: string): void {
  recentTasks = recentTasks.filter((id) => id !== taskId);
  recentTasks.push(taskId);
}

/**
 * Whether a transcript can be put back on disk without losing anything.
 *
 * A turn in flight keeps its entry for the reason `setWorkspace` gives: the spinner, the stop
 * button, the one-run-per-repository guard and `settle`'s landing place all live in it. A *stopped*
 * turn keeps its entry because the backend never writes one — the muted "stopped" note and the
 * question above it exist nowhere else. And an entry with turns on screen but nothing loaded from
 * disk is one whose row has not been read yet; collapsing it would be collapsing the optimistic
 * copy of a question that has not been recorded.
 */
function evictableLive(entry: AgentTaskLive): boolean {
  return entry.loaded && !entry.sending && !entry.messages.some((m) => m.isCancelled);
}

/** Which tab of the list panel is showing. `tree` is the folders-and-pins arrangement of work in
 * progress and the only one that draws a chain as a chain; `status` is a flat cut across it; and
 * `templates` is not work at all, but the saved plans work gets started from — a tab rather than a
 * fourth section of the tree, which is where they sat collapsed and unnoticed. */
/** `board` is the status cut drawn as a kanban across the middle column. */
export type TaskGrouping = "tree" | "status" | "board" | "templates";

/** The order `list_agent_projects` returns — the user's own arrangement, name as the tie-break.
 * Local edits are re-sorted through it so a renamed folder sits where the next load will put it. */
function compareProjects(a: AgentProject, b: AgentProject): number {
  if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

/** Tree nodes the list shows expanded before the user has said anything about them.
 *
 * `open` records decisions, not state, so an untouched section has no entry at all — and without
 * this the first click on one of these would write `true` and look like nothing happened. */
export const OPEN_BY_DEFAULT = new Set(["sec:projects", "sec:pinned", "sec:tasks"]);

interface AgentsState {
  workspaceId: string | null;
  tasks: AgentTask[];
  roster: WorkspaceAgent[];
  /** The workspace's task folders. Configuration, so it loads with the workspace. */
  projects: AgentProject[];
  live: Record<string, AgentTaskLive>;
  selectedId: string | null;
  groupBy: TaskGrouping;
  /** Which tree nodes are open, by key (`sec:projects`, `proj:<id>`, `chain:<id>`). View state:
   * it follows the question being asked, so it is not persisted. */
  open: Record<string, boolean>;
  query: string;
  /** Whether the roster rail is open. A view state, so it lives here rather than in `uiStore` —
   * nothing outside this view needs to open it. */
  rosterOpen: boolean;
  /** Archived tasks are in the list instead of the live ones. View state, like `groupBy`. */
  showArchived: boolean;
  loading: boolean;
  /**
   * A follow-up the backend refused because the repository was taken, by task id — handed back so
   * the composer can put it where the user typed it.
   *
   * The composer empties itself the moment a send is accepted, and a refusal from the backend's
   * lease arrives only after that, withdrawing the optimistic bubble. With nowhere to go the text
   * was simply gone. Kept here rather than in the composer because the composer may not be on
   * screen when the refusal lands — the user can have opened another task in the meantime.
   */
  bounced: Record<string, string>;
  /** Takes (and forgets) the text a refused follow-up left behind for a task. */
  takeBounced: (taskId: string) => string | null;

  setWorkspace: (id: string | null) => Promise<void>;
  reloadRoster: () => Promise<void>;
  /** Creates (`id: null`) or saves an agent with every field the roster editor has. */
  saveAgent: (draft: AgentDraft) => Promise<WorkspaceAgent>;
  /** Deletes an agent. Tasks it ran keep their copy of its name and routing. */
  removeAgent: (id: string) => Promise<void>;
  /** A copy of an agent, with everything — effort included — and a numbered name. */
  duplicateAgent: (id: string) => Promise<WorkspaceAgent | null>;
  /** Saves the roster's order as the ids are listed. */
  reorderAgents: (ids: string[]) => Promise<void>;
  /** A turn the backend's team runner started (`runId`) or finished (`null`) on a task: shows it
   *  live, then reads the transcript and the row back when it ends. */
  markRunnerTurn: (taskId: string, runId: string | null) => void;
  /** Re-reads the task list for the workspace already loaded, keeping the selection and every
   *  live turn exactly where they are.
   *
   *  Deliberately not `setWorkspace(currentId)`: that call early-returns on an unchanged id, and
   *  the path that would defeat the early return also clears `selectedId`. This exists for the
   *  case where the rows changed underneath a view nobody navigated — a phone editing the same
   *  database (see `state:invalidate` in `App.tsx`). */
  reloadTasks: () => Promise<void>;
  /** Creates a folder when `id` is absent, edits it otherwise. Rejects with the backend's reason —
   * `agents.projectNameRequired` for a blank name — which the dialog renders translated. */
  saveProject: (input: { id?: string; name: string; description: string; color: string }) => Promise<void>;
  /**
   * Deletes a folder. The work filed in it survives, unfiled.
   *
   * It only unfiles the *tasks*: chains live in `chainStore`, which may depend on this store and
   * not the reverse, so the caller runs `chainStore.forgetProject(id)` once this resolves.
   */
  removeProject: (id: string) => Promise<void>;
  setGroupBy: (grouping: TaskGrouping) => void;
  setQuery: (query: string) => void;
  toggleRoster: () => void;
  toggleOpen: (key: string) => void;
  select: (taskId: string | null) => Promise<void>;
  /** Reads a task's transcript back from disk if it is not in memory, **without** selecting it —
   *  for a surface that shows several at once (the «Worktrees» grid). */
  ensureLoaded: (taskId: string) => Promise<void>;
  create: (input: {
    projectId: string;
    agent: WorkspaceAgent;
    goal: string;
    agentProjectId?: string;
    /** Run in a worktree of its own, so it never shares files with another task. */
    worktree?: boolean;
    /** The race this task is part of — see `AgentTask.batch_id`. */
    batch?: string;
  }) => Promise<AgentTask>;
  /** Adds a task created outside this store (a chain step). Unlike `create` it does **not** touch
   * `selectedId`: a background step must not yank the detail pane out from under the user. */
  adopt: (task: AgentTask) => void;
  /** Drops tasks the store no longer owns, **without deleting anything**. For rows the backend has
   * already removed — a chain deleted takes its step tasks with it — where calling `remove` would
   * mean a second delete of something that is gone. */
  forget: (taskIds: string[]) => void;
  /** Starts a turn unless one of its guards refuses it, and says which: `true` when the turn was
   * dispatched. A caller that empties a box on send must only do so for a `true`. */
  /** `files` are staged with `chatStore` under the task's conversation id (`repoChatAttach*`). */
  send: (taskId: string, message: string, files?: ChatAttachment[]) => boolean;
  /** `send` without its guards, for a caller that has already decided. Always settles. */
  runTurn: (
    taskId: string,
    message: string,
    opts?: {
      runId?: string;
      /** What the status bar should call this run. Defaults to the task; a chain passes its own,
       * so a ten-step plan reads as one thing rather than as whichever step is mid-turn. */
      about?: AiRunAbout;
      /** The row, for a task this store does not hold.
       *
       * `tasks` is the *loaded workspace's* list, and the chain scheduler now runs steps on behalf
       * of a phone that may be pointed somewhere else entirely — see `chainStore.pump`. Adopting
       * such a row to make this lookup succeed would put a task in the tree whose repository is not
       * in the workspace the tree is drawn for, so it is handed over instead. Everything downstream
       * already copes: `settle` falls back to exactly this copy when the row is absent, which is the
       * case a workspace switch mid-turn has always produced. */
      task?: AgentTask;
      onSettle?: (outcome: TurnOutcome) => void;
      /** Files staged for this turn, sent by id. */
      files?: ChatAttachment[];
    },
  ) => Promise<void>;
  stop: (taskId: string) => Promise<void>;
  setModel: (taskId: string, model: string) => Promise<void>;
  setProject: (taskId: string, projectId: string) => Promise<void>;
  /** Files the task under an `AgentProject`, or unfiles it with `""`. Not `setProject`, which is
   * the repository the turns run in. */
  setTaskGroup: (taskId: string, agentProjectId: string) => Promise<void>;
  setTaskPinned: (taskId: string, pinned: boolean) => Promise<void>;
  /** Priority (0 none … 3 high), due date (`YYYY-MM-DD` or `""`) and labels. */
  setPlanning: (taskId: string, planning: { priority?: number; dueDate?: string; labels?: string[] }) => Promise<void>;
  setArchived: (taskId: string, archived: boolean) => Promise<void>;
  setShowArchived: (show: boolean) => void;
  setStatus: (taskId: string, status: AgentTaskStatus) => Promise<void>;
  rename: (taskId: string, title: string) => Promise<void>;
  remove: (taskId: string) => Promise<void>;
  /** Deletes a task with an Undo card instead of a confirmation: hidden at once, gone for real after the window. */
  removeWithUndo: (taskId: string) => void;
  /** The task currently running in `projectId`, if any — the one-agent-per-repository guard. */
  runningInProject: (projectId: string, exceptTaskId?: string) => AgentTask | null;
  liveFor: (taskId: string | null) => AgentTaskLive;
}

/**
 * The agent console's state: the workspace's task list, its agent roster, and the live half of
 * every task that has been opened this session.
 *
 * Deliberately *not* built on `chatStore`, even though a turn goes through the same backend
 * command. That store is keyed by "which conversation is this project showing", which is the
 * question the AI panel asks; a task is not a project's current conversation and must not become
 * one, or opening a task would move the panel out from under whatever the user was reading.
 */
export const useAgentsStore = create<AgentsState>((set, get) => ({
  workspaceId: null,
  tasks: [],
  roster: [],
  projects: [],
  live: {},
  selectedId: null,
  groupBy: "tree",
  open: {},
  query: "",
  rosterOpen: false,
  showArchived: false,
  loading: false,
  bounced: {},

  takeBounced: (taskId) => {
    const text = get().bounced[taskId];
    if (text === undefined) return null;
    set((s) => {
      const { [taskId]: _taken, ...bounced } = s.bounced;
      return { bounced };
    });
    return text;
  },

  setWorkspace: async (id) => {
    if (get().workspaceId === id) return;
    // Entries for turns still in flight are kept, everything else is dropped. Task ids are UUIDs,
    // so nothing collides across workspaces — and a run does not stop just because the user looked
    // at another workspace. Throwing its entry away would take the spinner, the stop button and
    // the one-run-per-repository guard with it, and would leave `settle` with nowhere to file the
    // reply when it lands.
    set((s) => ({
      workspaceId: id,
      tasks: [],
      roster: [],
      projects: [],
      live: Object.fromEntries(Object.entries(s.live).filter(([, entry]) => entry.sending)),
      selectedId: null,
      open: {},
      query: "",
      loading: id !== null,
    }));
    if (!id) return;
    const [tasks, roster, projects] = await Promise.all([
      listAgentTasks(id).catch(() => [] as AgentTask[]),
      listWorkspaceAgents(id).catch(() => [] as WorkspaceAgent[]),
      listAgentProjects(id).catch(() => [] as AgentProject[]),
    ]);
    set((s) => {
      if (s.workspaceId !== id) return s;
      // A row still marked `running` with nothing live behind it was written by a session that was
      // killed mid-turn: there is no process there any more, and leaving it would show a spinner
      // that never resolves. One whose run *is* still in flight is left alone.
      const settled = tasks.map((task) =>
        task.status === "running" && !s.live[task.id]?.sending ? { ...task, status: "idle" as const } : task,
      );
      for (const task of tasks) {
        if (task.status === "running" && !s.live[task.id]?.sending) {
          void updateAgentTaskRun(task.id, "idle", task.model, task.turns, "");
        }
      }
      return { tasks: settled, roster, projects, loading: false };
    });
  },

  reloadRoster: async () => {
    const id = get().workspaceId;
    if (!id) return;
    const roster = await listWorkspaceAgents(id).catch(() => [] as WorkspaceAgent[]);
    set((s) => (s.workspaceId === id ? { roster } : s));
  },

  saveAgent: async (draft) => {
    const saved = await saveWorkspaceAgent(draft);
    set((s) => {
      if (s.workspaceId !== saved.workspace_id) return s;
      const exists = s.roster.some((agent) => agent.id === saved.id);
      return { roster: exists ? s.roster.map((agent) => (agent.id === saved.id ? saved : agent)) : [...s.roster, saved] };
    });
    return saved;
  },

  removeAgent: async (id) => {
    set((s) => ({ roster: s.roster.filter((agent) => agent.id !== id) }));
    await deleteWorkspaceAgent(id);
  },

  duplicateAgent: async (id) => {
    const source = get().roster.find((agent) => agent.id === id);
    if (!source) return null;
    const taken = get().roster.map((agent) => agent.name.toLowerCase());
    let name = `${source.name} 2`;
    for (let n = 3; taken.includes(name.toLowerCase()); n++) name = `${source.name} ${n}`;
    return get().saveAgent({ ...draftOf(source), id: null, name });
  },

  markRunnerTurn: (taskId, runId) => {
    if (runId) {
      set((s) => ({
        live: { ...s.live, [taskId]: { ...(s.live[taskId] ?? EMPTY_LIVE), sending: true, runId, runStartedAt: Date.now() } },
        tasks: s.tasks.map((task) => (task.id === taskId ? { ...task, status: "running" as const } : task)),
      }));
      return;
    }
    const wasLoaded = get().live[taskId]?.loaded ?? false;
    set((s) => ({
      live: { ...s.live, [taskId]: { ...(s.live[taskId] ?? EMPTY_LIVE), sending: false, runId: null, runStartedAt: null, loaded: false } },
    }));
    void get().reloadTasks();
    if (wasLoaded) void get().ensureLoaded(taskId);
  },

  reorderAgents: async (ids) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return;
    set((s) => {
      const byId = new Map(s.roster.map((agent) => [agent.id, agent]));
      const ordered = ids.map((id) => byId.get(id)).filter((agent): agent is WorkspaceAgent => Boolean(agent));
      const rest = s.roster.filter((agent) => !ids.includes(agent.id));
      return { roster: [...ordered, ...rest].map((agent, index) => ({ ...agent, sort_order: index })) };
    });
    await reorderWorkspaceAgents(workspaceId, ids);
  },

  reloadTasks: async () => {
    const id = get().workspaceId;
    if (!id) return;
    const tasks = await listAgentTasks(id).catch(() => [] as AgentTask[]);
    // The workspace check is the same guard every async load here uses: the user may have moved on
    // while this was in flight, and writing rows from the old workspace over the new ones is the
    // bug it prevents. `live` is untouched on purpose — a turn in flight belongs to this session,
    // not to the database.
    set((s) => (s.workspaceId === id ? { tasks } : s));
  },

  // Written on the backend first, unlike every other write here: a new folder's id and its place
  // in the order are the backend's to decide, and a blank name is its to refuse.
  saveProject: async ({ id, name, description, color }) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) return;
    const saved = await upsertAgentProject(id ?? null, workspaceId, name, description, color);
    set((s) => {
      if (s.workspaceId !== workspaceId) return s;
      const others = s.projects.filter((project) => project.id !== saved.id);
      return { projects: [...others, saved].sort(compareProjects) };
    });
  },

  removeProject: async (id) => {
    set((s) => ({
      projects: s.projects.filter((project) => project.id !== id),
      // The rows on disk are unfiled by the delete itself; this is only the copy on screen.
      tasks: s.tasks.map((task) => (task.agent_project_id === id ? { ...task, agent_project_id: "" } : task)),
    }));
    await deleteAgentProject(id);
  },

  // The board is drawn in the middle column, which shows one thing: choosing it puts the open task
  // away, or the board would never be seen.
  setGroupBy: (groupBy) => set(groupBy === "board" ? { groupBy, selectedId: null } : { groupBy }),
  setShowArchived: (showArchived) => set({ showArchived }),
  setQuery: (query) => set({ query }),
  toggleRoster: () => set((s) => ({ rosterOpen: !s.rosterOpen })),
  toggleOpen: (key) =>
    set((s) => ({ open: { ...s.open, [key]: !(s.open[key] ?? OPEN_BY_DEFAULT.has(key)) } })),

  liveFor: (taskId) => (taskId ? (get().live[taskId] ?? EMPTY_LIVE) : EMPTY_LIVE),

  select: async (taskId) => {
    set({ selectedId: taskId });
    if (!taskId) return;
    touchTask(taskId);
    pruneLive();
    await get().ensureLoaded(taskId);
  },

  ensureLoaded: async (taskId) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task || get().live[taskId]?.loaded) return;
    // Mark it loaded up front so a second click while the read is in flight doesn't start another.
    set((s) => ({ live: { ...s.live, [taskId]: { ...(s.live[taskId] ?? EMPTY_LIVE), loaded: true } } }));

    // Read without traces: a long task's transcript carried every turn's (up to ~600 KB each) just
    // to draw bubbles that show none of them. A turn keeps its `traceId` and fetches the one trace
    // its disclosure is opened on — see `lib/turnTrace.ts`.
    const entries = await getChatConversation(task.project_id, task.conversation_id).catch(() => []);
    // One stored row is one exchange, so both halves carry its timestamp — the question was never
    // recorded separately, and splitting hairs there would mean inventing a time.
    const messages: ChatMessage[] = entries.flatMap((entry) => [
      { role: "user" as const, content: entry.question, createdAt: entry.created_at },
      {
        role: "assistant" as const,
        content: entry.answer,
        responseTimeMs: entry.response_time_ms ?? undefined,
        createdAt: entry.created_at,
        provider: entry.provider ?? undefined,
        model: entry.model ?? undefined,
        engineVersion: entry.engine_version ?? undefined,
        isError: entry.is_error,
        trace: parseTrace(entry.trace),
        traceId: traceIdOf(entry.trace, entry.id),
      },
    ]);
    const engineSession = entries.reduce<string | null>((last, e) => e.engine_session_id ?? last, null);
    set((s) => {
      const current = s.live[taskId] ?? EMPTY_LIVE;
      // Re-checked after the await: a turn could have been started while the read was in flight,
      // and the freshly loaded copy would clobber its optimistic message.
      if (current.sending || current.messages.length > 0) return s;
      return { live: { ...s.live, [taskId]: { ...current, messages, sessionId: engineSession, loaded: true } } };
    });
  },

  create: async ({ projectId, agent, goal, agentProjectId, worktree, batch }) => {
    const workspaceId = get().workspaceId;
    if (!workspaceId) throw new Error("no workspace");
    const task = await createAgentTask(
      workspaceId,
      projectId,
      agent.id,
      agent.name,
      agent.provider,
      agent.model,
      agent.prompt,
      goal,
      taskTitleFrom(goal),
      agentProjectId ?? "",
      agent.account_id ?? null,
      worktree ?? false,
      batch ?? null,
    );
    // Newest first, matching the backend's ordering so the list doesn't reshuffle on next load.
    set((s) => ({
      tasks: [task, ...s.tasks],
      selectedId: task.id,
      live: { ...s.live, [task.id]: { ...EMPTY_LIVE, loaded: true } },
    }));
    touchTask(task.id);
    return task;
  },

  runningInProject: (projectId, exceptTaskId) => {
    const { tasks, live } = get();
    // A task with a worktree of its own shares no files with anyone, so it neither waits nor makes
    // anyone wait — that is what the worktree is for.
    if (exceptTaskId && tasks.find((task) => task.id === exceptTaskId)?.worktree_path) return null;
    return (
      tasks.find(
        (task) =>
          task.project_id === projectId &&
          task.id !== exceptTaskId &&
          !task.worktree_path &&
          (live[task.id]?.sending ?? false),
      ) ?? null
    );
  },

  forget: (taskIds) =>
    set((s) => {
      const gone = new Set(taskIds);
      if (!s.tasks.some((task) => gone.has(task.id))) return s;
      const live = { ...s.live };
      for (const id of gone) delete live[id];
      return {
        tasks: s.tasks.filter((task) => !gone.has(task.id)),
        live,
        selectedId: s.selectedId && gone.has(s.selectedId) ? null : s.selectedId,
      };
    }),

  adopt: (task) =>
    set((s) => {
      if (s.tasks.some((candidate) => candidate.id === task.id)) return s;
      touchTask(task.id);
      return {
        tasks: [task, ...s.tasks],
        live: { ...s.live, [task.id]: { ...EMPTY_LIVE, loaded: true } },
      };
    }),

  send: (taskId, message, files) => {
    const trimmed = message.trim();
    if (!trimmed) return false;
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) return false;
    // Already running: the composer is showing a spinner and a Stop button, so the refusal is on
    // screen already and does not need saying twice.
    if ((get().live[taskId] ?? EMPTY_LIVE).sending) return false;
    // One agent at a time per repository. Two runs on one working copy would edit the same files
    // with independent restore points and race over the skills directory the app syncs in.
    // The backend takes a real lease on the folder, which is what actually enforces this; refusing
    // here as well is what keeps the user from watching a send bounce.
    //
    // A fresh read, so it can refuse a send the composer's own check waved through — that one is a
    // subscribed selector a render behind. And it has to say so: the dialog that creates a task
    // sends its goal through here and then closes, so a silent refusal left a task that looked
    // started and had never run, with nothing on screen to say why.
    if (get().runningInProject(task.project_id, taskId)) {
      pushErrorToast(translate("agents.busyInRepo", { name: repoNameOf(get().workspaceId, task.project_id) }));
      return false;
    }
    // Whether this is a follow-up: the opening turn of a task has its goal on screen and a Run
    // button when it did not go, so only a follow-up has text that would otherwise be lost.
    const followUp = (get().live[taskId]?.messages.length ?? 0) > 0 || task.turns > 0;
    // Losing the race to the backend's lease is rare but real — another window of this app, or a
    // chain that claimed the folder a moment ago. It is not a failure and the turn never ran, so
    // it is said once, quietly, rather than filed in the transcript — and the text goes back to
    // the composer it was typed in.
    void get().runTurn(taskId, trimmed, {
      files,
      onSettle: (outcome) => {
        if (outcome.kind === "error" && outcome.busy) {
          pushErrorToast(translate("agents.busyInRepo", { name: busyRepoName(outcome.message) }));
          if (followUp) set((s) => ({ bounced: { ...s.bounced, [taskId]: trimmed } }));
        }
      },
    });
    return true;
  },

  /**
   * The turn itself, with none of `send`'s guards.
   *
   * **It always settles**: exactly one `onSettle` fires for every call, and the returned promise
   * never rejects. That is the contract the chain scheduler is built on — a silent early return
   * here would leave a step marked `running` on disk with nothing left to finish it.
   */
  runTurn: async (taskId, message, opts) => {
    const trimmed = message.trim();
    const task = get().tasks.find((candidate) => candidate.id === taskId) ?? opts?.task;
    if (!task || !trimmed) {
      opts?.onSettle?.({ kind: "error", message: "task not found", busy: false });
      return;
    }
    const current = get().live[taskId] ?? EMPTY_LIVE;
    // A step of a chain: `chainStore.pump` hands its own description, pointing at the chain.
    const chainStep = opts?.about?.target?.select?.kind === "chain";

    const runId = opts?.runId ?? newRunId("agent");
    // A turn is the strongest possible "I am using this task", so it counts for the memory cap's
    // recency — a chain step's task included, which is never `select`ed at all.
    touchTask(taskId);
    // Before the invoke, or the first lines the engine prints have nowhere to land.
    //
    // The description is the caller's when it has one and the task's otherwise: a chain step *is* a
    // task turn, but the status bar should offer the plan rather than the one step of it that
    // happens to be mid-flight — see `chainStore.pump`.
    useAiRunStore.getState().start(
      runId,
      opts?.about ?? {
        kindKey: "agents.liveKindAgent",
        detail: task.title || task.goal,
        workspaceId: task.workspace_id,
        target: { view: "agents", projectId: task.project_id, select: { kind: "agentTask", id: taskId } },
      },
    );
    const startedAt = Date.now();

    set((s) => ({
      live: {
        ...s.live,
        [taskId]: {
          ...current,
          // Stamped client-side: the turn isn't persisted until the reply lands, and the question
          // was asked now, not whenever the engine finishes answering it.
          messages: [
            ...current.messages,
            {
              role: "user",
              content: trimmed,
              createdAt: new Date().toISOString(),
              ...(opts?.files?.length ? { attachments: opts.files } : {}),
            },
          ],
          sending: true,
          runId,
          runStartedAt: startedAt,
          loaded: true,
        },
      },
      tasks: s.tasks.map((candidate) =>
        candidate.id === taskId ? { ...candidate, status: "running" as const } : candidate,
      ),
    }));

    /** Writes the outcome into *this* task, wherever the user happens to be looking. The selection
     * is never touched here — moving the pane out from under someone because a background answer
     * arrived is the whole reason this is fire-and-forget.
     *
     * `patchRow` is handed the row as it is **now**, not the copy captured when the turn started.
     * A turn takes minutes, and the row can move underneath it: picking a different model from the
     * composer mid-run writes to the row, and patching from the stale copy would quietly put the
     * old model back — on screen and on disk. The same read decides what is persisted, so the two
     * can't disagree. */
    const settle = (
      patchLive: (live: AgentTaskLive) => AgentTaskLive,
      patchRow: (row: AgentTask) => AgentTask,
    ) => {
      let persisted: AgentTask | null = null;
      set((s) => {
        const currentLive = s.live[taskId];
        // No live entry means the task was deleted while it ran; there is nothing to file under.
        if (!currentLive) return s;
        // The row being absent is *not* the same thing: `setWorkspace` empties `tasks` while
        // deliberately keeping the turns still in flight, so a reply landing after the user
        // switched workspace finds a live entry and no row. It still has to settle — bailing here
        // left the entry `sending` forever, which kept the spinner up, held this repository's only
        // slot until a restart, and never recorded the turn. The copy captured when the turn
        // started is the right fallback in exactly that case: the row is off-screen, so nothing
        // could have edited it in the meantime.
        const currentRow = s.tasks.find((candidate) => candidate.id === taskId);
        persisted = patchRow(currentRow ?? task);
        return {
          live: { ...s.live, [taskId]: patchLive(currentLive) },
          tasks: currentRow
            ? s.tasks.map((candidate) => (candidate.id === taskId ? persisted! : candidate))
            : s.tasks,
        };
      });
      if (persisted) {
        const row: AgentTask = persisted;
        void updateAgentTaskRun(taskId, row.status, row.model, row.turns, row.last_error);
      }
    };

    await sendChatMessage(task.project_id, trimmed, current.sessionId, task.conversation_id, runId, {
      id: task.agent_id,
      provider: task.provider,
      model: task.model,
      prompt: task.prompt,
      // The agent's account preference, copied onto the task with its provider and model. Null is
      // automatic — the task's workspace default, then the provider's.
      account: task.account_id ?? null,
    }, undefined, undefined, opts?.files?.length ? opts.files.map((f) => f.id) : undefined, task.effort || null)
      .then((reply) => {
        // The live log is already in memory and formatted; attaching it to the message is what
        // keeps "what did it actually do?" answerable after the run ends. A copy, never the
        // store's own array — see `snapshotTrace`.
        const trace = snapshotTrace(runId);
        settle(
          (live) => ({
            ...live,
            messages: [
              ...live.messages,
              {
                role: "assistant",
                content: reply.text,
                responseTimeMs: reply.response_time_ms,
                createdAt: reply.created_at,
                provider: reply.provider,
                model: reply.model ?? undefined,
                engineVersion: reply.engine_version ?? undefined,
                trace: trace.length > 0 ? trace : undefined,
              },
            ],
            sessionId: reply.session_id,
            sending: false,
            runId: null,
            runStartedAt: null,
          }),
          (row) => ({
            ...row,
            status: "idle",
            // The engine reports what it actually ran on; a blank reply means it never said, so
            // whatever the row points at now stands.
            model: reply.model ?? row.model,
            turns: row.turns + 1,
            last_error: "",
            updated_at: reply.created_at,
          }),
        );
        opts?.onSettle?.({
          kind: "ok",
          text: reply.text,
          model: reply.model,
          createdAt: reply.created_at,
        });
        // A task turn is a chat turn: it is persisted into the task's own conversation, which is
        // what the mobile client's Chat tab reads. Nothing about it moves a byte on disk, so this
        // emit is the only thing that tells a phone the transcript grew.
        notifyStateChange("chat", task.project_id, task.conversation_id);
        // The reason this whole panel exists: an agent turn is the longest-running thing the app
        // does, and the user is usually somewhere else by the time it lands. Not for a chain's step:
        // a ten-step plan filed ten rows plus its own; the chain says when it ends, fails or waits.
        if (!chainStep) notify({
          source: "agents",
          titleKey: "notifications.agentDone",
          // The task's own workspace, not the one on screen when the reply lands. `task` was
          // captured before the invoke and — for a chain step run on a phone's behalf — may not even
          // be from the loaded workspace, which is precisely the case the stamp exists for. The
          // repository rides along on the target as well: it is what `enterWorkspace` recovers the
          // workspace from when the stamp is stale, and what brings the right repo to the front.
          workspaceId: task.workspace_id,
          target: {
            view: "agents",
            projectId: task.project_id,
            select: { kind: "agentTask", id: taskId },
          },
          status: "success",
          detail: task.title,
          seenHere: taskOnScreen(get, taskId),
        });
      })
      .catch((e: unknown) => {
        const cancelled = isCancellation(e);
        const trace = snapshotTrace(runId);

        // The repository was already taken, so this turn never reached an engine: nothing was
        // recorded, nothing was edited, no restore point was taken. Treating it as a failure would
        // put a red bubble in the transcript for something that did not happen — so the optimistic
        // question is rolled back instead and the caller decides how to say "not now".
        if (isRepoBusy(e)) {
          set((s) => {
            const entry = s.live[taskId];
            if (!entry) return s;
            return {
              live: {
                ...s.live,
                [taskId]: {
                  ...entry,
                  messages: entry.messages.slice(0, -1),
                  sending: false,
                  runId: null,
                  runStartedAt: null,
                },
              },
              tasks: s.tasks.map((candidate) =>
                candidate.id === taskId ? { ...candidate, status: task.status } : candidate,
              ),
            };
          });
          opts?.onSettle?.({ kind: "error", message: String(e), busy: true });
          return;
        }

        const status: AgentTaskStatus = cancelled ? "cancelled" : "error";
        const lastError = cancelled ? "" : String(e);
        settle(
          (live) => ({
            ...live,
            // The failure joins the transcript rather than sitting in a banner the next message
            // would wipe. Raw text is kept so the bubble can still re-derive a quota link.
            messages: [
              ...live.messages,
              cancelled
                ? { role: "assistant", content: "", isCancelled: true, createdAt: new Date().toISOString(), trace: trace.length > 0 ? trace : undefined }
                : { role: "assistant", content: String(e), isError: true, createdAt: new Date().toISOString(), trace: trace.length > 0 ? trace : undefined },
            ],
            sending: false,
            runId: null,
            runStartedAt: null,
          }),
          // A failed turn still counts: the backend records it in `activity_log` before returning
          // the error, so the transcript has a row filed under this task's project. Leaving `turns`
          // at zero would keep the repository selector unlocked and let the task be pointed
          // somewhere else, orphaning what was already written. A *stopped* turn is never written
          // to disk, so that one really is a non-event.
          (row) => ({
            ...row,
            status,
            turns: cancelled ? row.turns : row.turns + 1,
            last_error: lastError,
          }),
        );
        opts?.onSettle?.(
          cancelled ? { kind: "cancelled" } : { kind: "error", message: String(e), busy: false },
        );
        // Same rule as everywhere else: a stopped turn is the user's own doing, not news. A chain's
        // step is the chain's to report — it fails or pauses, and says so.
        if (!cancelled && !chainStep) {
          notify({
            source: "agents",
            titleKey: "notifications.agentFailed",
            // Same stamp and same target as the success path above: a failure is if anything more
            // likely to be read from somewhere else, and it is no use naming a task the user cannot
            // get back to.
            workspaceId: task.workspace_id,
            target: {
              view: "agents",
              projectId: task.project_id,
              select: { kind: "agentTask", id: taskId },
            },
            status: "error",
            detail: task.title,
          });
        }
      })
      .finally(() => {
        useAiRunStore.getState().finish(runId);
        // After the state is written, never before: a listener asking "is this repository free
        // now?" has to get the answer from after the run.
        notifyTurnSettled(task.project_id);
      });
  },

  stop: async (taskId) => {
    const runId = get().live[taskId]?.runId;
    if (!runId) return;
    await useAiRunStore.getState().cancel(runId);
  },

  setModel: async (taskId, model) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.model === model) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, model } : candidate)),
    }));
    await updateAgentTaskRun(taskId, task.status, model, task.turns, task.last_error);
  },

  setProject: async (taskId, projectId) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    // The backend refuses this once the task has turns; refusing it here too keeps the select from
    // showing a repository the row never moved to.
    if (!task || task.turns > 0 || task.project_id === projectId) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) =>
        candidate.id === taskId ? { ...candidate, project_id: projectId } : candidate,
      ),
    }));
    await setAgentTaskProject(taskId, projectId);
  },

  // Filing and pinning leave `updated_at` where it is, on both sides: the list is ordered by it,
  // and neither is work done on the task.
  setTaskGroup: async (taskId, agentProjectId) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.agent_project_id === agentProjectId) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) =>
        candidate.id === taskId ? { ...candidate, agent_project_id: agentProjectId } : candidate,
      ),
    }));
    await setAgentTaskGroup(taskId, agentProjectId);
  },

  setPlanning: async (taskId, planning) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) return;
    const next = {
      priority: planning.priority ?? task.priority ?? 0,
      due_date: planning.dueDate ?? task.due_date ?? "",
      labels: planning.labels ?? task.labels ?? [],
    };
    set((s) => ({ tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, ...next } : candidate)) }));
    try {
      await setAgentTaskPlanning(taskId, next.priority, next.due_date, next.labels);
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  setArchived: async (taskId, archived) => {
    set((s) => ({
      tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, archived } : candidate)),
      // An archived task leaves the list, so it leaves the middle column too.
      selectedId: archived && s.selectedId === taskId ? null : s.selectedId,
    }));
    try {
      await setAgentTaskArchived(taskId, archived);
    } catch (e) {
      pushErrorToast(String(e));
    }
  },

  setTaskPinned: async (taskId, pinned) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task || task.pinned === pinned) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, pinned } : candidate)),
    }));
    await setAgentTaskPinned(taskId, pinned);
    // The one domain with no reader on the other side yet — the mobile client has no task screen,
    // and this window skips its own origin. Emitted anyway because the *inbound* half already
    // exists: `set_agent_task_pinned` is in the phone's allowlist and raises exactly this, so
    // leaving the desktop silent would make the two directions disagree about what a pin is.
    notifyStateChange("tasks");
  },

  setStatus: async (taskId, status) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, status } : candidate)),
    }));
    await updateAgentTaskRun(taskId, status, task.model, task.turns, task.last_error);
  },

  rename: async (taskId, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    set((s) => ({
      tasks: s.tasks.map((candidate) => (candidate.id === taskId ? { ...candidate, title: trimmed } : candidate)),
    }));
    await renameAgentTask(taskId, trimmed);
  },

  remove: async (taskId) => {
    const task = get().tasks.find((candidate) => candidate.id === taskId);
    if (!task) return;
    // Stop it first. The live entry is the only place the run id exists, so dropping the task
    // while its turn is in flight would strand an engine that is still editing the working copy —
    // with no stop button left anywhere, and no longer counting against the one-run-per-repository
    // guard, so the next task in that repo could start on top of it.
    const runId = get().live[taskId]?.runId;
    if (runId) await useAiRunStore.getState().cancel(runId);
    set((s) => {
      const { [taskId]: _dropped, ...live } = s.live;
      return {
        tasks: s.tasks.filter((candidate) => candidate.id !== taskId),
        live,
        selectedId: s.selectedId === taskId ? null : s.selectedId,
      };
    });
    const left = await deleteAgentTask(taskId);
    // Its worktree still had changes nobody committed: the folder stays, and the user hears where.
    if (left) useToastStore.getState().pushToast(translate("agents.worktreeLeft", { path: left }), "info");
    // The turns live in `activity_log`, which only cascades on project delete — without this the
    // task's transcript would outlive it and surface as an orphan conversation in the AI panel.
    await deleteChatConversation(task.project_id, task.conversation_id).catch(() => undefined);
  },

  removeWithUndo: (taskId) => {
    const at = get().tasks.findIndex((candidate) => candidate.id === taskId);
    const task = get().tasks[at];
    if (!task) return;
    const wasSelected = get().selectedId === taskId;
    // A run still going is stopped **now**, not when the window closes: an agent must not keep editing a
    // working copy behind a task the person has just deleted.
    const runId = get().live[taskId]?.runId;
    if (runId) void useAiRunStore.getState().cancel(runId);
    deleteWithUndo({
      message: translate("agents.taskDeleted", { name: task.title }),
      hide: () =>
        set((s) => ({
          tasks: s.tasks.filter((candidate) => candidate.id !== taskId),
          selectedId: s.selectedId === taskId ? null : s.selectedId,
        })),
      restore: () =>
        set((s) => {
          if (s.tasks.some((candidate) => candidate.id === taskId)) return {};
          const tasks = [...s.tasks];
          tasks.splice(Math.min(at, tasks.length), 0, task);
          return { tasks, selectedId: wasSelected ? taskId : s.selectedId };
        }),
      // The task is no longer in the list, so the real deletion goes by what was kept.
      commit: async () => {
        const left = await deleteAgentTask(taskId);
        // Its worktree still had changes nobody committed: the folder stays, and the user hears where.
        if (left) useToastStore.getState().pushToast(translate("agents.worktreeLeft", { path: left }), "info");
        await deleteChatConversation(task.project_id, task.conversation_id).catch(() => undefined);
      },
    });
  },
}));

/**
 * Puts the least recently opened transcripts back on disk, keeping `MAX_LIVE_TASKS` of them.
 *
 * The entry is dropped rather than blanked: `select` treats a missing entry and one with
 * `loaded: false` identically (`get().live[taskId]?.loaded` is falsy either way) and re-reads the
 * conversation, and `liveFor` already answers `EMPTY_LIVE` for anything absent — so dropping the
 * key costs nothing and frees the object with it.
 */
function pruneLive(): void {
  const { live, selectedId } = useAgentsStore.getState();
  const ids = Object.keys(live);
  // Ids of tasks that have since been deleted would otherwise sit in the list for ever.
  recentTasks = recentTasks.filter((id) => live[id] !== undefined);
  if (ids.length <= MAX_LIVE_TASKS) return;

  const gone = new Set<string>();
  for (const id of recentTasks) {
    if (ids.length - gone.size <= MAX_LIVE_TASKS) break;
    // The task on screen is never collapsed, whatever its place in the order — `select` touches it
    // before this runs, so this only guards a selection made some other way.
    if (id === selectedId) continue;
    if (evictableLive(live[id])) gone.add(id);
  }
  if (gone.size === 0) return;
  recentTasks = recentTasks.filter((id) => !gone.has(id));
  // Read and write are one synchronous stretch, so nothing can have started sending in between —
  // `gone` is still true of the state being replaced.
  useAgentsStore.setState((s) => {
    const next: Record<string, AgentTaskLive> = {};
    for (const id of Object.keys(s.live)) {
      if (!gone.has(id)) next[id] = s.live[id];
    }
    return { live: next };
  });
}

/** Tasks and agents the island added while Agentes was out, read again on the way back — see
 *  `lib/islandSync`. Through `setWorkspace`, which keeps the turns still in flight. */
registerIslandApp(["agents"], {
  isLoaded: () => useAgentsStore.getState().workspaceId !== null,
  reload: async () => {
    const { workspaceId: id, selectedId: selected } = useAgentsStore.getState();
    await useAgentsStore.getState().setWorkspace(null);
    await useAgentsStore.getState().setWorkspace(id);
    if (selected && useAgentsStore.getState().tasks.some((task) => task.id === selected)) useAgentsStore.setState({ selectedId: selected });
  },
});


/** An agent as the editor's draft — every field, so a save never drops one (the old duplicate lost
 * the effort). */
export function draftOf(agent: WorkspaceAgent): AgentDraft {
  return {
    id: agent.id,
    workspace_id: agent.workspace_id,
    name: agent.name,
    role: agent.role,
    provider: agent.provider,
    model: agent.model,
    prompt: agent.prompt,
    enabled: agent.enabled,
    account_id: agent.account_id ?? null,
    effort: agent.effort ?? "",
    icon: agent.icon ?? "",
    color: agent.color ?? "",
    edits: agent.edits ?? true,
    repos: agent.repos ?? [],
    run_in: agent.run_in ?? "headless",
    max_parallel: agent.max_parallel ?? 1,
    model_ladder: agent.model_ladder ?? [],
    template_id: agent.template_id ?? "",
    template_version: agent.template_version ?? 0,
    overrides: agent.overrides ?? [],
    perms: agent.perms ?? [],
    voice: agent.voice ?? null,
    call_model: agent.call_model ?? "",
    face: agent.face ?? "",
  };
}

// Another window (an Agents island, a second main window after a restore) saved the roster.
if (typeof window !== "undefined") {
  void listen<{ workspaceId: string }>("crew:roster", (event) => {
    if (event.payload.workspaceId === useAgentsStore.getState().workspaceId) void useAgentsStore.getState().reloadRoster();
  }).catch(() => undefined);
}

/**
 * Whether a task's transcript is what the user is looking at: the window on screen, the Agents view
 * (or its own window) showing, and that task the one selected.
 */
function taskOnScreen(get: () => AgentsState, taskId: string): boolean {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return false;
  if (get().selectedId !== taskId) return false;
  if (WINDOW.satellite) return WINDOW.satellite.kind === "app" && WINDOW.satellite.refId === "agents";
  const ui = useUiStore.getState();
  return viewShown(ui, "agents") && !ui.settingsOpen;
}
