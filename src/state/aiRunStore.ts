import { create } from "zustand";
import { cancelAiRun, pauseAiRun } from "../lib/tauri/commands";
import { broadcast } from "../lib/windowBus";
import {
  onAiBackground,
  onAiBackgroundWait,
  onAiDone,
  onAiCompacting,
  onAiEngine,
  onAiOutputBatch,
  type AiEngineEvent,
  type AiOutputBatchEvent,
} from "../lib/tauri/events";
import { compactionSignal, trackSubagents, type SubagentState } from "../lib/agentLog";
import { readBackground, readTail, runningTasks, type BackgroundState } from "../lib/backgroundTasks";
import { newLaneReader, readRunLine, type LaneMark, type LaneReader } from "../lib/subagentLanes";
// Types only, so neither of these is a module this one depends on at runtime — `notificationStore`
// in particular reaches back into half the app, and importing it for real here would close a cycle.
import type { TranslationKey } from "../lib/i18n/translations";
import type { NotificationTarget } from "./notificationStore";

/** Only the tail is kept: a long agent run emits thousands of lines and nobody scrolls back
 * through them live — the full transcript is whatever the CLI itself writes to its own logs. */
const MAX_LINES = 400;

/** How many runs keep a live buffer.
 *
 * `MAX_LINES` bounds one run; nothing used to bound the *number* of runs. Every id is unique
 * (`newRunId` mints a UUID), so the "cleared when the same id starts again" the old comment
 * promised could never fire, and `clear()` has no callers — a session that reviewed forty pull
 * requests kept forty 400-line buffers alive until the window was closed.
 *
 * Eight is enough that everything the UI can have on screen at once is still here: only a *running*
 * run renders from this store (see every `AiRunLog runId=` call site — each one is gated on
 * running/sending/generating), and a finished one renders from the copy taken by `snapshotTrace`. */
const MAX_RUNS = 8;

/** How much of a run's log travels with the message that kept it.
 *
 * Matches `ai_runs.rs::MAX_TRACE_LINES` on purpose: that is what the backend writes to
 * `activity_log`, so a trace read back tomorrow shows exactly what the live one showed today. It
 * is the *copy* rather than the number that matters here — holding the store's own array pinned
 * the whole buffer and made evicting it free nothing at all. */
const MAX_TRACE_LINES = 300;

export interface AiRunLine {
  stream: "stdout" | "stderr";
  text: string;
  /** When the window received it (ms since the epoch) — what the trace's durations are measured from.
   *  Absent on lines that were not stamped (a persisted trace). */
  at?: number;
  /** The sub-agent lanes this line speaks of (`lib/subagentLanes`) — Claude Code's only. */
  lanes?: LaneMark[];
}

/** What is doing the work on a run: the engine's display name and, when one was forced, the model
 * id. An empty `model` means the CLI is choosing for itself — shown as the engine alone rather than
 * as an invented model name. */
export interface AiRunEngine {
  /** Stable provider id — `"claude"`, `"gemini"`, `"codex"`… For the brand mark and for anything
   *  that needs to look the provider up; `engine` is the label to print. Empty for a run whose
   *  engine banner predates this field, which is only ever a run already in flight across a
   *  reload — `ProviderGlyph` falls back on its own for an id it does not know. */
  providerId: string;
  engine: string;
  model: string;
  /** Seconds of silence the backend's watchdog allows before stopping the run (`null`: off, or a
   *  backend that does not say). What a quiet card counts down to. */
  idleLimitSecs: number | null;
  /** The added account the run uses; `null` for the CLI's own. */
  accountId: string | null;
}

/**
 * What a run *is*, for anything that lists runs rather than renders one.
 *
 * Every model execution in this app goes through [`AiRunState.start`] — a turn, a review, a wiki
 * page, an inline edit — so that call is the one place where "an engine is running" can be known
 * without each feature reporting itself separately. This is what it reports.
 *
 * The kind is a **key**, not a sentence: a run started before a language switch would otherwise
 * still be labelled in the old one for as long as it lasts, and the longest runs here are minutes.
 */
export interface AiRunAbout {
  kindKey: TranslationKey;
  /** What it is acting on — a task's title, a pull request, a file name. User data, so it is the
   * one part that is never translated. */
  detail: string;
  /**
   * Where to go to watch it, in the notification centre's own vocabulary — which is what makes
   * following a *running* run and following a finished one the same landing.
   *
   * Absent only for a run that genuinely has nowhere to be shown. "The user is looking at it right
   * now" is **not** one of those cases: they are looking at it *until they switch workspace*, and a
   * run that outlives that switch is precisely the one that needs a way back.
   */
  target?: NotificationTarget;
  /**
   * The workspace the work belongs to — **required**, so a target can cross back into it and so
   * the status bar can say where each run is living.
   *
   * Not optional, and that is the whole point of this field. It used to be, and eleven of the
   * thirteen call sites simply left it out; the status bar then fell back to "wherever the user is
   * standing now", which is the one answer that is wrong exactly when it matters — for the run that
   * outlived the screen it was started from. A run genuinely outside every workspace (an inline
   * edit in a file opened from disk, a turn driven from a paired phone) passes an explicit `null`,
   * which the bar renders as such rather than guessing.
   */
  workspaceId: string | null;
}

interface AiRunState {
  /** Live output per run id. Entries survive the run ending so a finished job can still show
   * what it printed; the oldest *settled* ones are dropped once more than `MAX_RUNS` have
   * accumulated (see `start`), or explicitly. */
  linesByRun: Record<string, AiRunLine[]>;
  /** Engine + model per run id, as announced by the backend when the run starts.
   *
   * Deliberately **not** capped along with the rest: the SQL console names the engine on the
   * *answer*, long after the run settled (`SqlConsolePanel` → `RunEngineChip`), so evicting this
   * would quietly blank a chip that is still on screen. Two short strings per run is a few hundred
   * bytes — the buffers next door are four hundred lines each, and they are the actual leak. */
  engineByRun: Record<string, AiRunEngine>;
  /** The sub-agents each run has started and not heard back from, by task id — read off the same
   *  output batches as the lines (see `trackSubagents`). Gone when the run settles. */
  subagentsByRun: Record<string, Record<string, SubagentState>>;
  /** Runs compacting their conversation right now — the CLI's own (`compactionSignal`) or CodeFlow's
   *  ahead of the turn (`onAiCompacting`). Gone when the run settles. */
  compactingByRun: Record<string, boolean>;
  /** The processes each run left in the background, and whether it already answered and only waits
   *  for them (`lib/backgroundTasks`). Gone when the run settles. */
  backgroundByRun: Record<string, BackgroundState>;
  /** What each run is, for the status bar's list of everything in flight. Written by `start` and
   * evicted with the buffers; a run with no entry still counts as running, it is just unnamed. */
  aboutByRun: Record<string, AiRunAbout>;
  /** Runs the UI believes are in flight — set on start, cleared on finish. */
  active: Record<string, boolean>;
  /** Ids the user asked to stop, so the UI can show "stopping…" until the process actually dies
   * and can tell an intentional stop apart from a crash when the error arrives. */
  cancelling: Record<string, boolean>;
  /** Subscribes to the backend's output events. Idempotent — safe to call from an effect. */
  init: () => void;
  /** `about` is optional so a run can never fail to register for want of a description — an
   * unnamed row in the status bar is a worse answer than a named one and a much better answer than
   * a model running with nothing on screen to say so. */
  start: (runId: string, about?: AiRunAbout) => void;
  finish: (runId: string) => void;
  /**
   * Registers a run that began in **another window**, so this one lists it too.
   *
   * The status bar lives in the main window; a review launched from a detached API client, or a
   * turn started in a repository window, is a model running on this machine and has to show up
   * there or the bar is lying by omission. It is the same run either way — the process is in Rust,
   * and `ai:output-batch` already reaches every window — so adopting it gives a real row: named,
   * filling with output, with a working stop button.
   *
   * Identical to [`start`] but for the announcement, which is exactly what must not happen: a
   * window echoing what it was told would put the two into a loop.
   */
  adopt: (runId: string, about?: AiRunAbout) => void;
  cancel: (runId: string) => Promise<void>;
  /** «Pausar»: {@link cancel}, keeping what a chat turn needs to carry on (`chat_pause.rs`). */
  pause: (runId: string) => Promise<void>;
  /** [`finish`] without the announcement — what the other windows call when they are told. */
  settle: (runId: string) => void;
  /** The body of [`start`], shared with [`adopt`]. Not for direct use: a run that begins here must
   *  go through `start` so the other windows hear about it. */
  register: (runId: string, about?: AiRunAbout) => void;
  clear: (runId: string) => void;
  linesFor: (runId: string) => AiRunLine[];
}

const EMPTY_LINES: AiRunLine[] = [];
const NO_SUBAGENTS: Record<string, SubagentState> = {};

/**
 * Whether [`init`] has already run, and the handles to undo it.
 *
 * Three separate `listen` calls, and all three belong here. Only the first one used to be kept,
 * which meant `unlisten` claimed to detach the subscription while two others carried on — harmless
 * today because nothing tears this store down, and precisely the kind of thing that is not
 * harmless the first time something does.
 *
 * `subscribed` is a flag rather than "is the array non-empty" because the array fills
 * asynchronously: the guard has to hold from the first synchronous line of `init`, or a second
 * call in the same tick (React StrictMode mounting effects twice) registers everything twice.
 */
let subscribed = false;
const offs: (() => void)[] = [];

/** Run ids in the order they started, oldest first — the eviction order for `start`. Bookkeeping
 * rather than state: nothing renders it, so putting it in the store would only make every run
 * start re-render every subscriber. */
let recentRuns: string[] = [];

/** What reading each run's lines has to remember about its sub-agents (`LaneReader`). Bookkeeping
 *  like `recentRuns`: dropped with the run's buffers. */
const laneReaders = new Map<string, LaneReader>();

/** Drops the keys `gone` names, or hands back the same object when there is nothing to drop —
 * so an ordinary run start still costs exactly the one spread it always did. */
function without<T>(map: Record<string, T>, gone: Set<string>): Record<string, T> {
  if (gone.size === 0) return map;
  const next: Record<string, T> = {};
  for (const key of Object.keys(map)) {
    if (!gone.has(key)) next[key] = map[key];
  }
  return next;
}

/** What an agent says in a call with its team is a run of a second, one per sentence spoken, and
 *  the call's own room shows who is thinking: listing each here would bury the runs that are
 *  somebody's work. */
const isCallLine = (runId: string): boolean => runId.startsWith("team-call-");

export const useAiRunStore = create<AiRunState>((set, get) => ({
  linesByRun: {},
  engineByRun: {},
  subagentsByRun: {},
  compactingByRun: {},
  backgroundByRun: {},
  aboutByRun: {},
  active: {},
  cancelling: {},

  /**
   * Subscribes to the backend's run events. Idempotent.
   *
   * # This must be called at boot, not only from `start`
   *
   * It used to be reached from exactly one place — `start`, below — which was sound while every
   * run in the app began with a local `start` call. A run kicked off from a paired phone does not:
   * the command is invoked over HTTP and the engine events are the *only* thing this window ever
   * hears about it. With the subscription deferred until the first local run, a desktop that had
   * been open all morning without running anything itself was not listening at all, so a phone
   * could drive an engine against this machine's working copy with nothing on screen to say so.
   *
   * Called from `App`'s boot effect for that reason. Costs two `listen` registrations on a window
   * that may never use them, which is the correct trade against silently missing every remote run.
   */
  init: () => {
    if (subscribed) return;
    // Set before the listeners resolve so a second call in the same tick (React StrictMode
    // mounting effects twice) can't register a duplicate subscription.
    subscribed = true;
    // The batched event and not the per-line `ai:output`: a busy agentic turn prints 20-60 lines a
    // second, and the old subscription paid one IPC callback, one zustand `set` and one full array
    // copy *per line* — sixty renders a second of a list nobody can read at that rate. The backend
    // coalesces on a ~100ms tick (`ai_runs.rs::BATCH_INTERVAL`) and carries the identical lines in
    // the identical order, so what lands in the log is byte-for-byte what the per-line path put
    // there; only the number of renders changed. The tail is safe too: the partial batch is flushed
    // from a `Drop` guard *inside* `scoped_with_trace`, before the command returns and therefore
    // before any caller can emit "this run is done" — cancellation and crashes included.
    void onAiOutputBatch((event: AiOutputBatchEvent) => {
      if (isCallLine(event.run_id)) return;
      // Structured agent events become readable lines here rather than in the component, so the
      // stored log is what the user actually saw — and the noise never takes up a slot. Done for
      // the whole batch first so the `set` below is a single, plain append.
      const added: AiRunLine[] = [];
      const stamp = Date.now();
      const logged = get().linesByRun[event.run_id];
      let last = logged?.[logged.length - 1]?.text;
      const openBefore = get().subagentsByRun[event.run_id] ?? NO_SUBAGENTS;
      let open = openBefore;
      let reader = laneReaders.get(event.run_id);
      if (!reader) {
        reader = newLaneReader();
        laneReaders.set(event.run_id, reader);
      }
      let compacting: boolean | null = null;
      const backgroundBefore = get().backgroundByRun[event.run_id];
      let background: BackgroundState | undefined = backgroundBefore;
      for (const entry of event.lines) {
        open = trackSubagents(open, entry.line);
        background = readBackground(background, entry.line, stamp);
        compacting = compactionSignal(entry.line) ?? compacting;
        const line = readRunLine(reader, entry.stream, entry.line, last);
        if (line === null) continue;
        added.push({ ...line, at: stamp });
        // A line that only marks a lane's end prints nothing, and is not what the next repeats.
        if (line.text) last = line.text;
      }
      // Anything printed is a sign of life — kept only while a process is out, which is all it is for.
      if (background && runningTasks(background).length > 0 && stamp - background.signalAt >= 1000) {
        background = { ...background, signalAt: stamp };
      }
      if (background && background !== backgroundBefore) {
        const next = background;
        set((s) => ({ backgroundByRun: { ...s.backgroundByRun, [event.run_id]: next } }));
      }
      if (open !== openBefore) {
        set((s) => ({ subagentsByRun: { ...s.subagentsByRun, [event.run_id]: open } }));
      }
      if (compacting !== null && Boolean(get().compactingByRun[event.run_id]) !== compacting) {
        set((s) => ({ compactingByRun: { ...s.compactingByRun, [event.run_id]: compacting } }));
      }
      // A batch of nothing but filtered noise must not re-render every subscriber of this store.
      if (added.length === 0) return;
      set((s) => {
        const previous = s.linesByRun[event.run_id] ?? EMPTY_LINES;
        const next = [...previous, ...added];
        return {
          linesByRun: {
            ...s.linesByRun,
            // `MAX_LINES` applied once for the batch rather than once per line: the tail kept is
            // the same either way, since trimming is idempotent on a growing array.
            [event.run_id]: next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next,
          },
        };
      });
    }).then((off) => {
      offs.push(off);
    });
    // Announced once per run, before its first line: which engine and model are doing the work.
    void onAiEngine((event: AiEngineEvent) => {
      if (isCallLine(event.run_id)) return;
      set((s) => {
        const engineByRun = {
          ...s.engineByRun,
          [event.run_id]: {
            providerId: event.provider,
            engine: event.engine,
            model: event.model,
            idleLimitSecs: event.idle_limit_secs ?? null,
            accountId: event.account_id ?? null,
          },
        };
        // A run this window never started.
        //
        // `active` is written by `start`, and `start` is called by whoever invoked the command —
        // which, for a turn kicked off from a paired phone, is nobody here. The engine banner is
        // the first this window hears of it, so it is where the run gets registered; otherwise the
        // status bar would sit empty while a model ran against this machine's working copy, which
        // is exactly the thing that panel exists to prevent.
        //
        // Named as remote rather than left unnamed: `aboutByRun` being absent is a supported state
        // (the panel falls back to "unknown"), but "somebody's phone started this" is the single
        // most useful thing to say about a run you did not start yourself.
        if (s.active[event.run_id]) {
          return { engineByRun };
        }
        // Into the eviction order too, which registering by hand used to skip: `recentRuns` is
        // what `start` walks to free old buffers, so a run that never enters it is a buffer the cap
        // can never reclaim. Appended rather than run through `start` because `start` clears
        // `engineByRun` for the id — which is the very thing this event is delivering.
        if (!recentRuns.includes(event.run_id)) recentRuns.push(event.run_id);
        return {
          engineByRun,
          active: { ...s.active, [event.run_id]: true },
          aboutByRun: {
            ...s.aboutByRun,
            [event.run_id]: {
              kindKey: "agents.liveKindRemote" as const,
              detail: event.model ? `${event.engine} · ${event.model}` : event.engine,
              // Genuinely unknown rather than "wherever we are standing": the engine banner does
              // not carry one, and the phone that started this may well have been driving another
              // workspace. An explicit null makes the bar say "no workspace" instead of putting a
              // name on a row it cannot vouch for.
              workspaceId: null,
            },
          },
        };
      });
    }).then((off) => {
      offs.push(off);
    });
    // The counterpart. Harmless for a run this window started — `finish` is idempotent and its own
    // caller is about to call it anyway — and load-bearing for one it did not, which has no
    // promise here to resolve. See `onAiDone`.
    void onAiDone((event) => {
      set((s) => (s.active[event.run_id] ? { active: { ...s.active, [event.run_id]: false } } : s));
    }).then((off) => {
      offs.push(off);
    });
    const onBackground = (runId: string, change: (state: BackgroundState) => BackgroundState) =>
      set((s) => {
        const state = s.backgroundByRun[runId];
        return state ? { backgroundByRun: { ...s.backgroundByRun, [runId]: change(state) } } : s;
      });
    void onAiBackground((event) => onBackground(event.run_id, (state) => readTail(state, event.task_id, event.tail, Date.now()))).then((off) => {
      offs.push(off);
    });
    void onAiBackgroundWait((event) =>
      onBackground(event.run_id, (state) => ({ ...state, limitSecs: event.limit_secs, signalAt: event.restarted ? Date.now() : state.signalAt })),
    ).then((off) => {
      offs.push(off);
    });
    void onAiCompacting(({ run_id, active }) => {
      if (Boolean(get().compactingByRun[run_id]) === active) return;
      set((s) => ({ compactingByRun: { ...s.compactingByRun, [run_id]: active } }));
    }).then((off) => {
      offs.push(off);
    });
  },

  start: (runId, about) => {
    // Every other window hears about it, and the main window is the one that must: its status bar
    // is the only place in the app that claims to list everything running. Before the local
    // bookkeeping rather than after, so a slow `set` cannot delay the announcement.
    broadcast({ kind: "run-started", runId, about: about ?? null });
    get().register(runId, about);
  },

  adopt: (runId, about) => get().register(runId, about),

  register: (runId, about) => {
    // Subscribing here (rather than leaving it to whatever renders the log) guarantees the
    // listener is attached before the process can print its first line.
    get().init();
    set((s) => {
      // Old buffers are freed *here* and never in `finish`. Every caller settles the same way —
      // the trace is snapshotted in a `.then()` and `finish` is called from a sibling `.finally()`
      // — so freeing on finish would race the snapshot for the run that just ended. Freeing when
      // the *next* run starts is ordered behind every one of those by construction.
      recentRuns = recentRuns.filter((id) => id !== runId);
      recentRuns.push(runId);
      const gone = new Set<string>();
      for (const id of recentRuns) {
        if (recentRuns.length - gone.size <= MAX_RUNS) break;
        // The run being started is the one id the cap can never reclaim — it is about to be
        // rewritten below anyway, and dropping it from the order would leave it unreclaimable
        // later. Reachable only with more than `MAX_RUNS` turns genuinely in flight at once.
        if (id === runId) continue;
        // A run still in flight keeps its buffer whatever the cap says: it is the one thing this
        // store is on screen for, and `chainStore` reads `active` to decide whether a step's work
        // is still ours to watch. Dropping a settled id from `active` is safe — the reads all treat
        // absent as false, which is what `finish` left there anyway.
        if (!s.active[id]) gone.add(id);
      }
      if (gone.size > 0) recentRuns = recentRuns.filter((id) => !gone.has(id));
      for (const id of gone) laneReaders.delete(id);
      // A run id reused starts reading its sub-agents afresh, with its lines.
      laneReaders.delete(runId);

      // The engine is dropped along with the lines: routing can have changed since, and a stale
      // name on a fresh run is worse than no name at all. The backend re-announces immediately.
      const { [runId]: _previousEngine, ...engineByRun } = s.engineByRun;
      // Written before the process exists, so the status bar names the run from the frame it
      // starts rather than from whenever the engine gets round to announcing itself.
      const aboutByRun = without(s.aboutByRun, gone);
      const { [runId]: _previousSubagents, ...subagentsByRun } = without(s.subagentsByRun, gone);
      const { [runId]: _previousBackground, ...backgroundByRun } = without(s.backgroundByRun, gone);
      return {
        linesByRun: { ...without(s.linesByRun, gone), [runId]: [] },
        engineByRun,
        subagentsByRun,
        backgroundByRun,
        aboutByRun: about ? { ...aboutByRun, [runId]: about } : aboutByRun,
        active: { ...without(s.active, gone), [runId]: true },
        cancelling: { ...without(s.cancelling, gone), [runId]: false },
      };
    });
  },

  finish: (runId) => {
    broadcast({ kind: "run-finished", runId });
    get().settle(runId);
  },

  settle: (runId) =>
    set((s) => {
      // A run that is over has no sub-agent left working for it, whatever its last batch said.
      const { [runId]: _ended, ...subagentsByRun } = s.subagentsByRun;
      const { [runId]: _compacted, ...compactingByRun } = s.compactingByRun;
      const { [runId]: _waited, ...backgroundByRun } = s.backgroundByRun;
      return {
        backgroundByRun,
        compactingByRun,
        active: { ...s.active, [runId]: false },
        cancelling: { ...s.cancelling, [runId]: false },
        subagentsByRun,
      };
    }),

  cancel: async (runId) => {
    set((s) => ({ cancelling: { ...s.cancelling, [runId]: true } }));
    // The backend answering `false` just means the run finished on its own in the meantime; the
    // caller's promise is about to resolve with a real reply, so nothing to report here.
    await cancelAiRun(runId).catch(() => false);
  },

  pause: async (runId) => {
    set((s) => ({ cancelling: { ...s.cancelling, [runId]: true } }));
    await pauseAiRun(runId).catch(() => false);
  },

  clear: (runId) =>
    set((s) => {
      const { [runId]: _dropped, ...rest } = s.linesByRun;
      laneReaders.delete(runId);
      return { linesByRun: rest };
    }),

  linesFor: (runId) => get().linesByRun[runId] ?? EMPTY_LINES,
}));

/**
 * The run's log, **copied** out of the store, to keep with the message it produced.
 *
 * Never store what `linesFor` hands back: that array is the store's own, so a transcript holding
 * it pinned the live buffer of every run the session had ever seen — and evicting `linesByRun`
 * would then free precisely nothing. The copy is bounded to what the backend persists, so the
 * trace on screen now and the one read back from `activity_log` tomorrow are the same trace.
 */
export function snapshotTrace(runId: string): AiRunLine[] {
  const lines = useAiRunStore.getState().linesByRun[runId] ?? EMPTY_LINES;
  return lines.length > MAX_TRACE_LINES ? lines.slice(-MAX_TRACE_LINES) : lines.slice();
}

/** Whether a chat's turn already answered and is only kept open by the processes it left: the chat
 *  is free to go on, so its composer sends instead of stopping. */
export const useRunSettled = (runId: string | null | undefined): boolean =>
  useAiRunStore((s) => (runId ? (s.backgroundByRun[runId]?.settled ?? false) : false));

/** Mints an id for a run. Prefixed so a stray id is recognizable in logs. */
export function newRunId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** True when an error came from the user pressing stop rather than from a genuine failure. The
 * marker is produced by the backend (`ai_runs::CANCELLED_MARKER`). */
export const CANCELLED_MARKER = "RUN_CANCELLED::";

export function isCancellation(error: unknown): boolean {
  return String(error).includes(CANCELLED_MARKER);
}
