import { isAgentTask } from "./agentLog";

/**
 * The processes a chat's run left in the background, read off Claude Code's own output
 * (2.1.355): what each one is, how it ended, and whether the turn already answered and only waits
 * for them. The tray over the composer (`BackgroundDock`) and the live turn draw from it.
 */

export type BackgroundStatus = "running" | "ok" | "failed" | "stopped";

export interface BackgroundTask {
  id: string;
  label: string;
  command: string | null;
  /** A sub-agent rather than a shell. */
  agent: boolean;
  startedAt: number;
  endedAt: number | null;
  status: BackgroundStatus;
  /** The last lines it printed (a shell), or the step it is on (a sub-agent). */
  tail: string;
}

export interface BackgroundState {
  tasks: BackgroundTask[];
  /** Answers finished so far. */
  answers: number;
  /** The turn answered and only waits: nothing is being written, and a message is read at once. */
  settled: boolean;
  /** It settled at least once: what comes after is told apart from the first answer. */
  followed: boolean;
  answeredAt: number | null;
  /** When the turn after the last answer began. */
  turnAt: number | null;
  /** Messages the model read after the first answer. */
  read: number;
  /** Last sign of life, of the run or of one of its processes. */
  signalAt: number;
  /** The user's own wait without news, in seconds; `null`, as long as it takes; absent, the setting's. */
  limitSecs?: number | null;
  /** Commands started in the background, by the call that started them. */
  commands: Record<string, string>;
}

const NOTHING: BackgroundState = {
  tasks: [],
  answers: 0,
  settled: false,
  followed: false,
  answeredAt: null,
  turnAt: null,
  read: 0,
  signalAt: 0,
  commands: {},
};

const ENDS: Record<string, BackgroundStatus> = {
  completed: "ok",
  failed: "failed",
  error: "failed",
  killed: "stopped",
  stopped: "stopped",
  cancelled: "stopped",
};

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === "string" ? value : "");

export const runningTasks = (state: BackgroundState | undefined): BackgroundTask[] => state?.tasks.filter((task) => task.status === "running") ?? [];

function withTask(state: BackgroundState, id: string, change: Partial<BackgroundTask>, at: number): BackgroundState {
  if (!state.tasks.some((task) => task.id === id)) {
    const fresh: BackgroundTask = { id, label: "", command: null, agent: false, startedAt: at, endedAt: null, status: "running", tail: "", ...change };
    return { ...state, tasks: [...state.tasks, fresh] };
  }
  return { ...state, tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...change } : task)) };
}

const TOLD = ['"task_', '"background_tasks_changed"', '"init"', '"result"', '"isReplay"', '"run_in_background"'];

/** `state` after one raw line of the run's output — the same object when the line says nothing. */
export function readBackground(state: BackgroundState | undefined, raw: string, at: number): BackgroundState | undefined {
  if (!TOLD.some((tag) => raw.includes(tag))) return state;
  let event: unknown;
  try {
    event = JSON.parse(raw.trim());
  } catch {
    return state;
  }
  if (!isFields(event)) return state;
  const now = state ?? { ...NOTHING, signalAt: at };
  if (event.type === "result") {
    if (event.is_error === true) return state;
    const settled = now.followed || runningTasks(now).length > 0;
    return { ...now, answers: now.answers + 1, settled, followed: settled, answeredAt: now.answeredAt ?? at };
  }
  if (event.type === "user") {
    // The CLI echoes its own notes to the model too; those carry an `origin`.
    if (event.isReplay !== true || event.origin !== undefined || now.answers === 0) return state;
    return { ...now, read: now.read + 1 };
  }
  if (event.type === "assistant") {
    const message = isFields(event.message) ? event.message : {};
    let commands = now.commands;
    for (const block of Array.isArray(message.content) ? message.content.filter(isFields) : []) {
      const input = isFields(block.input) ? block.input : {};
      if (block.type === "tool_use" && input.run_in_background === true && text(input.command)) {
        commands = { ...commands, [text(block.id)]: text(input.command) };
      }
    }
    return commands === now.commands ? state : { ...now, commands };
  }
  if (event.type !== "system") return state;
  const id = text(event.task_id);
  switch (event.subtype) {
    case "init":
      return now.answers > 0 ? { ...now, settled: false, turnAt: at } : state;
    case "background_tasks_changed": {
      if (!Array.isArray(event.tasks)) return state;
      const listed = event.tasks.filter(isFields);
      let next = now;
      for (const task of listed) {
        if (!now.tasks.some((known) => known.id === task.task_id)) {
          next = withTask(next, text(task.task_id), { label: text(task.description), agent: isAgentTask(task) }, at);
        }
      }
      // One the CLI no longer lists is over, however it ended.
      const gone = next.tasks.filter((task) => task.status === "running" && !listed.some((live) => live.task_id === task.id));
      for (const task of gone) next = withTask(next, task.id, { status: "ok", endedAt: at }, at);
      return next === now ? state : next;
    }
    case "task_started":
      if (!id || event.is_backgrounded !== true) return state;
      return withTask(now, id, { label: text(event.description), agent: isAgentTask(event), command: now.commands[text(event.tool_use_id)] ?? (text(event.command) || null) }, at);
    case "task_progress":
      if (!now.tasks.some((task) => task.id === id) || !text(event.description)) return state;
      return withTask(now, id, { tail: text(event.description) }, at);
    case "task_updated":
    case "task_notification": {
      const status = ENDS[text(event.subtype === "task_updated" && isFields(event.patch) ? event.patch.status : event.status)];
      const known = now.tasks.find((task) => task.id === id);
      if (!status || !known || known.status === status) return state;
      return withTask(now, id, { status, endedAt: known.endedAt ?? at }, at);
    }
    default:
      return state;
  }
}

/** New output of one of them: the run is alive. */
export function readTail(state: BackgroundState, id: string, tail: string, at: number): BackgroundState {
  return state.tasks.some((task) => task.id === id) ? { ...withTask(state, id, { tail }, at), signalAt: at } : state;
}

export const lastLine = (task: BackgroundTask): string => task.tail.trimEnd().split("\n").pop()?.trim() ?? "";

/** Silence that is worth a word. */
export const QUIET_SECS = 240;
/** The end of the wait, when the tray asks whether to go on. */
const LAST_CALL_SECS = 300;
/** Three times the setting while a process is out — mirrors `SUBAGENT_IDLE_FACTOR` in `ai_runs.rs`. */
const FACTOR = 3;

export interface BackgroundWait {
  quiet: number;
  /** The setting's wait and the one in force, in seconds; `null` for none. */
  base: number | null;
  limit: number | null;
  left: number | null;
  /** How long the last call lasts, and whether it is now. */
  lastCall: number;
  last: boolean;
}

export function waitOf(state: BackgroundState, idleLimitSecs: number | null, now: number): BackgroundWait {
  const base = idleLimitSecs === null ? null : idleLimitSecs * FACTOR;
  const limit = base === null ? null : state.limitSecs === undefined ? base : state.limitSecs;
  const quiet = Math.max(0, Math.floor((now - state.signalAt) / 1000));
  const left = limit === null ? null : Math.max(0, limit - quiet);
  // A short limit keeps most of itself quiet.
  const lastCall = Math.min(LAST_CALL_SECS, (limit ?? Infinity) / 4);
  return { quiet, base, limit, left, lastCall, last: left !== null && left <= lastCall && runningTasks(state).length > 0 };
}

/** «40 s», «19 min», «1 h 5 min» — the same in both languages. */
export function span(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 === 0 ? `${minutes / 60} h` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** `m:ss`, or `h:mm:ss` from an hour on. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  return whole < 3600 ? `${Math.floor(whole / 60)}:${pad(whole % 60)}` : `${Math.floor(whole / 3600)}:${pad(Math.floor((whole % 3600) / 60))}:${pad(whole % 60)}`;
}
