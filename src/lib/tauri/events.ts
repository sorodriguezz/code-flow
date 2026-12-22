import { emit, listen } from "@tauri-apps/api/event";
import type { AskChat } from "../askRouting";
import type { GitProgressEvent, GitRemoteProgressEvent, TerminalAgent } from "../../types/domain";
import type {
  StreamMessage as ApiStreamMessage,
  StreamStatusEvent as ApiStreamStatusEvent,
} from "../../types/api";
import type { DbDriverProgress } from "../../types/database";
import type { StackFrame } from "./commands";
import { WINDOW } from "../windowIdentity";
import type { EvalEvent } from "./evalsCommands";
import type { LearningEvent } from "./learningCommands";

export const onGitProgress = (handler: (event: GitProgressEvent) => void) =>
  listen<GitProgressEvent>("git:progress", (e) => handler(e.payload));

/** Progress of a running fetch/pull/push, parsed — see `GitRemoteProgressEvent`. */
export const onGitRemoteProgress = (handler: (event: GitRemoteProgressEvent) => void) =>
  listen<GitRemoteProgressEvent>("git:remote-progress", (e) => handler(e.payload));

export interface TerminalOutputEvent {
  id: string;
  data: string;
  /** This chunk's position in its session, from 1 — what lets a pane that replayed a history kept
   *  elsewhere skip the chunks already in it. See `TerminalPane`'s `backlog`. */
  seq?: number;
}

export const onTerminalOutput = (handler: (event: TerminalOutputEvent) => void) =>
  listen<TerminalOutputEvent>("terminal:output", (e) => handler(e.payload));

export const onTerminalExit = (handler: (event: { id: string; code?: number | null }) => void) =>
  listen<{ id: string; code?: number | null }>("terminal:exit", (e) => handler(e.payload));

/** An agent in a terminal changed what it is doing — see `TerminalAgent`. */
export const onTerminalAgent = (handler: (agent: TerminalAgent) => void) =>
  listen<TerminalAgent>("terminal:agent", (e) => handler(e.payload));

/** How far along a file transfer is. `total` covers the *whole* transfer, not the current file —
 *  a folder of two hundred files gets one bar that fills once. */
export interface RemoteTransferEvent {
  id: string;
  name: string;
  done: number;
  total: number;
  file_index: number;
  files: number;
}

/** An engine being followed (`containersWatch`): something happened in it, or its stream ended. */
export interface ContainersWatchEvent {
  runtime: string;
  context: string | null;
}

export const onContainersChanged = (handler: (event: ContainersWatchEvent) => void) =>
  listen<ContainersWatchEvent>("containers:changed", (e) => handler(e.payload));

export const onContainersWatchEnded = (handler: (event: ContainersWatchEvent) => void) =>
  listen<ContainersWatchEvent>("containers:watch-ended", (e) => handler(e.payload));

export const onRemoteTransfer = (handler: (event: RemoteTransferEvent) => void) =>
  listen<RemoteTransferEvent>("remote:transfer", (e) => handler(e.payload));

/** How a model download is going. One event carries every phase — see `localai::download::Phase`. */
export interface LocalAiDownloadEvent {
  model_id: string;
  phase: "downloading" | "verifying" | "done" | "failed" | "cancelled";
  done: number;
  total: number;
  /** Only on `failed`, and already a sentence a person can act on. */
  error?: string;
}

export const onLocalAiDownload = (handler: (event: LocalAiDownloadEvent) => void) =>
  listen<LocalAiDownloadEvent>("localai:download", (e) => handler(e.payload));

/** A bench run's progress and outcome. See `commands/evals_cmd.rs`. */
export const onAiEval = (handler: (event: EvalEvent) => void) => listen<EvalEvent>("ai:eval", (e) => handler(e.payload));

/** Fine-tuning: the environment's install, a training run's lines and progress, an adapter's evaluation. */
export const onAiLearning = (handler: (event: LearningEvent) => void) =>
  listen<LearningEvent>("ai:learning", (e) => handler(e.payload));

/** A database driver's download — its files, or the Java runtime first. See `datasource/drivers.rs`. */
export const onDbDriverDownload = (handler: (event: DbDriverProgress) => void) =>
  listen<DbDriverProgress>("db:driver-download", (e) => handler(e.payload));

/** Every move the local completion engine makes: off → warming → ready, or a failure.
 *  Mirrors `localai::engine::Status`, which serializes with `#[serde(tag = "kind")]`. */
export type LocalAiEngineEvent =
  | { kind: "off" }
  | { kind: "starting"; model_id: string }
  | { kind: "ready"; model_id: string }
  | { kind: "failed"; message: string };

export const onLocalAiEngine = (handler: (event: LocalAiEngineEvent) => void) =>
  listen<LocalAiEngineEvent>("localai:engine", (e) => handler(e.payload));

/** The hybrid task's executor — the second, bundled `llama-server`. Same payload as the completion
 *  engine's; see `localai::executor`. */
export const onLocalExecEngine = (handler: (event: LocalAiEngineEvent) => void) =>
  listen<LocalAiEngineEvent>("localai:executor", (e) => handler(e.payload));

/**
 * `git_meta` says whether anything under `.git` changed (or what changed is unknown). `false` means
 * only working-tree files did: the status is stale, the commits, branches, stashes and remotes are
 * not. Absent on an event that predates the field, which is read as `true`.
 */
export interface RepoFsChangedEvent {
  repo_path: string;
  git_meta?: boolean;
}
export const onRepoFsChanged = (handler: (event: RepoFsChangedEvent) => void) =>
  listen<RepoFsChangedEvent>("repo:fs-changed", (e) => handler(e.payload));

/**
 * The `origin` a change made in this window carries.
 *
 * Must match `DESKTOP_ORIGIN` in `src-tauri/src/remotectl/bridge.rs`. Each client skips the frames
 * whose origin is itself: the desktop skips this one, a phone skips its own device id. Without that
 * both ends act on their own echo — the phone refetching what it just drew, and this window
 * reloading a store over the write that is still settling into it.
 */
export const DESKTOP_ORIGIN = "desktop";

/**
 * The `origin` this window's own changes carry — `window_origin` in `remotectl/bridge.rs`.
 *
 * The main window keeps [`DESKTOP_ORIGIN`]; a satellite is `desktop:<label>`. Every desktop window
 * used to stamp the same "desktop", so the main window took a detached window's change for its own
 * echo and dropped it.
 */
export const WINDOW_ORIGIN = WINDOW.main ? DESKTOP_ORIGIN : `${DESKTOP_ORIGIN}:${WINDOW.label}`;

/** Whether a `state:invalidate` frame is this window's own change coming back. */
export const isOwnOrigin = (origin: string | undefined) => origin === WINDOW_ORIGIN;

/** Which slice of in-memory state somebody else just made stale, and who made it so. */
export interface StateInvalidateEvent {
  /** Absent when the action changed nothing that any store holds — opening a terminal, say. The
   *  event still arrives, because `action` is worth announcing on its own.
   *
   *  `remote` is the odd one out and has no `Invalidate` variant behind it: it is not "your copy of
   *  something is stale", it is a *setting* being pushed to the phones on the channel they are
   *  already reading. This window ignores it — it changed the setting, so it has the answer. */
  domain?: "repo" | "chains" | "tasks" | "reviews" | "chat" | "workspaces" | "remote";
  /** Who caused it: a remote device's id, or [`DESKTOP_ORIGIN`] for this window's own changes.
   *  Present so each client can ignore the echo of its own action. */
  origin?: string;
  /** What that device calls itself, for the notification centre. Absent for a desktop change —
   *  the person who made it is sitting in front of the window. */
  device?: string;
  /** A `remote.action.*` translation key naming what was done, when it is worth telling the user
   *  about. Absent for the many calls that are not — staging a file, a keystroke. */
  action?: string;
  /** Which project the call named, when it named one. Job history and chat transcripts are both
   *  stored per project, so the domain alone cannot say what to re-read. */
  project?: string;
  /** Which conversation a `chat` change belongs to. A project holds dozens, and the domain alone
   *  cannot say whether the transcript on screen is the one that moved. */
  conversation?: string;
  /** Which chain a `chains` change moved, and the workspace that chain belongs to.
   *
   *  Both, because this window is the thing that actually *advances* a chain — the executor is
   *  `chainStore.ts` — and it holds one workspace at a time. The id says what to advance; the
   *  workspace says whether reloading the list already in memory would even find it. A gate
   *  approved from a phone pointed at another workspace used to reload a list the chain is not in
   *  and then look for queued chains in it, so nothing ran and the plan sat there.
   *
   *  Absent on a `chains` frame from a client too old to send them, which the reader treats as
   *  "pump whatever is queued here" — the behaviour it had before they existed. */
  chain?: string;
  workspace?: string;
  /** The job id a review or an analysis filed its output under, so the notification it raises can
   *  open that result instead of only mentioning it. */
  job?: string;
  /** Present, and `"error"`, only when the action *failed* and still left something durable — a
   *  review or an analysis that errored writes its `job_history` row either way. Absent means the
   *  action succeeded, which is what every emitter used to imply by saying nothing. */
  status?: "error";
  /** The new value of the shell grant, on a `remote` frame. Pushed rather than left to be polled:
   *  a phone learns this once, at bootstrap, and re-probing for it is what used to unpair devices —
   *  see `remotectl_set_allow_terminal`. */
  allowTerminal?: boolean;
}

/**
 * A change this window did not make and could not otherwise find out about.
 *
 * It exists because two of the three ways state travels already worked and the third did not: a
 * phone that commits moves bytes on disk, so `repo:fs-changed` fires; a phone that cancels a run is
 * the same process, so `ai:output-batch` fires. But a phone that approves a chain gate writes SQLite
 * and touches nothing else — no watcher sees it, and the zustand copy of those rows would stay wrong
 * until the user navigated away and back.
 *
 * There are two emitters, and for a while there was only one. `remotectl/server.rs` raises it for
 * every mutating call a phone makes; `notifyStateChange` raises it for the same changes made *here*,
 * so a phone hears about them too. Anything that subscribes must therefore check [`DESKTOP_ORIGIN`]
 * before acting, or this window will reload its own stores on top of its own writes.
 *
 * The payload names a *domain* rather than carrying the new value, so the reload goes through the
 * same loader the view already uses. Sending the row itself would mean the backend knowing the
 * shape of every store, and would be wrong the moment two clients act at once.
 */
export const onStateInvalidate = (handler: (event: StateInvalidateEvent) => void) =>
  listen<StateInvalidateEvent>("state:invalidate", (e) => handler(e.payload));

export const onSkillsProgress = (handler: (event: { line: string }) => void) =>
  listen<{ line: string }>("skills:progress", (e) => handler(e.payload));

/**
 * The window coming back on screen after the close button put it in the background.
 *
 * Not the same event as the DOM's `focus`, and neither one covers the other. `focus` is alt-tab:
 * it fires often and says the webview is in front. This one is the tray restore, where the webview
 * never lost focus in the first place and so has none to regain — the emit in `tray.rs` is the
 * only signal that the app is on screen again. Anything that should happen "when the user comes
 * back" wants both.
 */
export const onAppForeground = (handler: () => void) => listen("app:foreground", () => handler());
/** The tray's «Apps» submenu asking for a rail app's island (`tray::OPEN_APP_EVENT`). Main window only. */
export const onTrayOpenApp = (handler: (key: string) => void) => listen<string>("tray:open-app", (event) => handler(event.payload));

/**
 * A backup starting and finishing, whether it was the button or the scheduler that started it.
 *
 * The settings panel follows this for two things at once: a "Back up now" it must not let you press
 * twice, and a scheduled run that would otherwise write a new timestamp underneath an open panel
 * still showing the old one. `false` is the cue to re-read the state, not just to re-enable.
 */
export const onBackupRunning = (handler: (running: boolean) => void) =>
  listen<boolean>("backup:running", (e) => handler(e.payload));

export interface AiOutputBatchEvent {
  run_id: string;
  lines: { stream: "stdout" | "stderr"; line: string }[];
}

/** A run's output lines, coalesced into ~100 ms batches.
 *
 * An agentic turn with `--output-format stream-json --verbose` emits 20-60 lines a second, and a
 * per-line subscription turns each one into an IPC message, a store write and a render. The batch
 * carries the identical lines in the identical order — the backend flushes any partial batch before
 * the run's completion event, so nothing can be lost or arrive out of order — but costs one render
 * per frame-ish instead of one per line. 100 ms is deliberately short enough to still read as live.
 */
export const onAiOutputBatch = (handler: (event: AiOutputBatchEvent) => void) =>
  listen<AiOutputBatchEvent>("ai:output-batch", (e) => handler(e.payload));

export interface AiChatDeltaEvent {
  runId: string;
  conversationId: string;
  /** The row the backend is going to persist this answer as. It is emitted from the first chunk
   *  onward, long before `chat_send` resolves and hands the same id back, which is precisely what
   *  lets a transcript know that the text it has been growing *is* the answer that just landed. */
  messageId: string;
  /** `thinking` is the model's reasoning, which belongs in the collapsible block and never in the
   *  answer bubble. Two streams rather than one tagged string because they interleave. */
  kind: "text" | "thinking";
  text: string;
}

/**
 * One fragment of a reply as it is being written.
 *
 * Three deliberate differences from `onAiOutputBatch`, all of which are the point of having a
 * second channel rather than a flag on the first one.
 *
 * It is **not batched**. The batching next door exists because an agentic turn prints 20-60 whole
 * log lines a second and rendering each one is wasted work nobody can read; here the fragments *are*
 * the reading experience, and a 100 ms coalescing window is exactly the stutter that makes a
 * typewriter look broken. The volume is comparable, but the cost is paid against something the user
 * is looking at letter by letter.
 *
 * It **bypasses the trace ring buffer** on the Rust side (`ai_runs::emit_delta`, not `emit_line`).
 * That buffer keeps the last 300 lines of a run and is what gets persisted with the message; routing
 * word fragments through it would leave every stored trace as the tail of the final sentence with
 * every tool call evicted.
 *
 * It is **not forwarded to paired phones**. `remotectl/bridge.rs` already dropped `ai:output` from
 * its forward list because per-line traffic over a phone's wifi costs more than it delivers, and
 * token granularity is strictly worse again.
 *
 * Only an engine that can actually emit intra-message deltas produces these — today that is Claude
 * alone, out of six. See `providerCapabilities` in `lib/aiProviders.ts`: for the other five the
 * transcript reveals the finished answer instead, through the same code path.
 */
export const onAiChatDelta = (handler: (event: AiChatDeltaEvent) => void) => {
  // One delivery a frame, not one a fragment. A model that types sends several fragments between
  // two frames, and every handler answers one with a store write, a commit and — in a transcript
  // pinned to its end — a layout; the screen showed one of them. Fragments of the same answer are
  // joined in the order they came, so what a handler appends is the same text in fewer pieces, and
  // nothing is held longer than the frame it would have been painted in.
  let queue: AiChatDeltaEvent[] = [];
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    frame = 0;
    timer = undefined;
    const batch = queue;
    queue = [];
    for (const event of batch) handler(event);
  };
  return listen<AiChatDeltaEvent>("ai:chat-delta", (e) => {
    const next = e.payload;
    const last = queue[queue.length - 1];
    if (last && last.runId === next.runId && last.conversationId === next.conversationId && last.messageId === next.messageId && last.kind === next.kind) {
      last.text += next.text;
    } else {
      queue.push({ ...next });
    }
    if (frame || timer) return;
    // A window that is not being drawn gets no frames: the timer is what delivers there.
    frame = requestAnimationFrame(flush);
    timer = setTimeout(flush, 120);
  });
};

/** A conversation named after its first question — `chat_title.rs`'s `ChatTitled`. */
export interface ChatTitledEvent {
  /** `"chat"`, the chat workspace, or `"panel"`, the assistant's repository chat. */
  surface: "chat" | "panel";
  conversationId: string;
  /** The repository a panel conversation is about; `null` in the chat workspace. */
  projectId: string | null;
  title: string;
}

/**
 * A title a model wrote from a conversation's first question, seconds after its first answer —
 * already filed by the backend, which only sends this when it replaced the automatic name (a
 * rename the user typed is never overwritten). Every window hears it, so each store renames its
 * own copy rather than re-reading the list.
 */
export const onChatTitled = (handler: (event: ChatTitledEvent) => void) =>
  listen<ChatTitledEvent>("chat:titled", (e) => handler(e.payload));

export interface AiEngineEvent {
  run_id: string;
  /** Stable provider id — `"claude"`, `"gemini"`, `"codex"`… What `ProviderGlyph` keys its brand
   *  mark off, and what `AI_PROVIDERS` is indexed by. Sent beside `engine` rather than instead of
   *  it: that one is the word a person reads and is allowed to be renamed. */
  provider: string;
  /** Display name of the engine — "Claude", "Codex", "Cline"… */
  engine: string;
  /** Model id forced for this run; empty when the CLI is picking its own default. */
  model: string;
  /** Seconds of silence the watchdog allows before stopping the run; `null` when it is off. Absent
   *  from a backend older than the field. */
  idle_limit_secs?: number | null;
  /** The added account the run uses; absent for the CLI's own account. */
  account_id?: string;
}

/** Which engine and model a run is using, announced as it starts — so "working…" can say what is
 * doing the work rather than leaving the user to guess from the settings screen. */
export const onAiEngine = (handler: (event: AiEngineEvent) => void) =>
  listen<AiEngineEvent>("ai:engine", (e) => handler(e.payload));

/**
 * A run finishing, announced by the run itself.
 *
 * Redundant for anything this window started — its `invoke` promise resolving says the same thing,
 * earlier. It exists for the runs this window did *not* start: a chat turn or a review kicked off
 * from a paired phone reaches the same engine through the same code, but there is no promise here
 * to resolve, so without this the desktop would show an agent working and never stop.
 *
 * Emitted after the run's final output batch, so a listener can treat it as final.
 */
export const onAiDone = (handler: (event: { run_id: string }) => void) =>
  listen<{ run_id: string }>("ai:done", (e) => handler(e.payload));

/** A turn compacting its conversation to fit the context window, or done with it — CodeFlow's own
 *  compaction ahead of a turn (`ai_runs::emit_compacting`). Claude Code's own arrives as `status`
 *  lines in the run's output instead; see `compactionSignal`. */
export const onAiCompacting = (handler: (event: { run_id: string; active: boolean }) => void) =>
  listen<{ run_id: string; active: boolean }>("ai:compacting", (e) => handler(e.payload));

/** New output of a process a chat's turn left in the background: its last lines. */
export const onAiBackground = (handler: (event: { run_id: string; task_id: string; tail: string }) => void) =>
  listen<{ run_id: string; task_id: string; tail: string }>("ai:background", (e) => handler(e.payload));

/** The wait on those processes changed: its limit in seconds (`null`, as long as it takes), and
 *  whether the count started again. */
export const onAiBackgroundWait = (handler: (event: { run_id: string; limit_secs: number | null; restarted: boolean }) => void) =>
  listen<{ run_id: string; limit_secs: number | null; restarted: boolean }>("ai:background-wait", (e) => handler(e.payload));

/** A chat turn that takes messages while it runs (`steer.rs`): it opened its mailbox, read one
 *  (`absorbed`, with its queue id and text), or stopped listening. */
export interface AiSteerEvent {
  run_id: string;
  status: "open" | "absorbed" | "closed";
  id?: string;
  text?: string;
  /** With `closed`: messages handed to the engine that it never confirmed reading. */
  uncertain?: string[];
}

export const onAiSteer = (handler: (event: AiSteerEvent) => void) =>
  listen<AiSteerEvent>("ai:steer", (e) => handler(e.payload));

export interface DebugPausedEvent {
  /** `breakpoint`, `step`, `exception`… */
  reason: string;
  frames: StackFrame[];
  /** The exception's message, for a stop on one. */
  description: string | null;
}

/** The program stopped: at a breakpoint, after a step, or on an exception. */
export const onDebugPaused = (handler: (event: DebugPausedEvent) => void) =>
  listen<DebugPausedEvent>("debug:paused", (e) => handler(e.payload));

export const onDebugResumed = (handler: () => void) => listen("debug:resumed", () => handler());

/** A line the debugged program printed, or a `console.*` call it made. */
export const onDebugOutput = (handler: (event: { kind: string; text: string }) => void) =>
  listen<{ kind: string; text: string }>("debug:output", (e) => handler(e.payload));

export const onDebugTerminated = (handler: () => void) => listen("debug:terminated", () => handler());

/** One frame of a live WebSocket/Socket.IO/MQTT connection. Routed by `connection_id`, not by
 * tab: the transport has no idea which tab opened the socket. */
export const onApiStreamMessage = (handler: (event: ApiStreamMessage) => void) =>
  listen<ApiStreamMessage>("api:stream-message", (e) => handler(e.payload));

export const onApiStreamStatus = (handler: (event: ApiStreamStatusEvent) => void) =>
  listen<ApiStreamStatusEvent>("api:stream-status", (e) => handler(e.payload));

/** A server's verdict on one file, pushed rather than asked for — which is why diagnostics are the
 *  one LSP feature that is an event and not a request. `uri` is a `file://` URI. */
export interface LspDiagnosticsEvent {
  session_id: string;
  uri: string;
  diagnostics: unknown[];
}

export const onLspDiagnostics = (handler: (event: LspDiagnosticsEvent) => void) =>
  listen<LspDiagnosticsEvent>("lsp:diagnostics", (e) => handler(e.payload));

/** The server's process ended — crashed, killed, or exited. Whatever was registered against it is
 *  now answering nothing. */
export const onLspExited = (handler: (event: { session_id: string }) => void) =>
  listen<{ session_id: string }>("lsp:exited", (e) => handler(e.payload));

/** Battery saving at Máximo closed a project's language servers after 5 min unasked — they start
 *  again on the next file typed in or opened (`lib/lsp/client` `wake`). */
export const onLspSlept = (handler: (event: { project_id: string }) => void) =>
  listen<{ project_id: string }>("lsp:slept", (e) => handler(e.payload));

/**
 * A server saying something it drew is stale and should be asked for again — the
 * `workspace/<feature>/refresh` requests: inlay hints (rust-analyzer sends this once it has finished
 * indexing, which is when its first real hints exist), semantic tokens and code lenses.
 */
export const onLspRefresh = (handler: (event: { session_id: string; what: string }) => void) =>
  listen<{ session_id: string; what: string }>("lsp:refresh", (e) => handler(e.payload));

/** A server asking the editor to make an edit (`workspace/applyEdit`) — the answer goes back through
 *  `lspRespond` with the same `id`. */
export const onLspApplyEdit = (
  handler: (event: { session_id: string; id: unknown; params: { label?: string; edit?: unknown } }) => void,
) =>
  listen<{ session_id: string; id: unknown; params: { label?: string; edit?: unknown } }>("lsp:applyEdit", (e) =>
    handler(e.payload),
  );

/** A question `cf` is waiting on — see `src-tauri/src/agentcli.rs`. */
export interface AgentCliAsk {
  id: string;
  /** `ask` (yes or no), `choose` (one of `options`), `guard` (a destructive command), or a saved
   *  credential about to be used: `secret`, `db`, `http`. */
  kind: "ask" | "choose" | "guard" | "secret" | "db" | "http" | "tool";
  question: string;
  /** The folder `cf` ran in. */
  cwd: string;
  /** `choose`: the answers to pick from. */
  options?: string[];
  /** The exact command, SQL or request being approved, shown verbatim. */
  detail?: string;
  /** Offer "allow in this terminal" — never for the guard or a Llavero entry. */
  always: boolean;
  /** `secret`: the values the user has to type, when nobody saved them (`agentcli::vault::Wanted`). */
  fields?: { name: string; label: string; create: boolean; typed: boolean }[];
  /** `secret`: about values typed for this chat rather than a Llavero entry. */
  fresh?: boolean;
  /** The chat whose turn asked, when it is a chat's question (`agentcli::origin`): the dialog names
   *  it and is shown where that chat is (`lib/askRouting`). */
  chat?: AskChat;
}

/** `cf open`: a file of a project, relative to its folder, and the line to show. */
export interface AgentCliOpen {
  projectId: string;
  path: string;
  line: number | null;
}

/** `cf done`: the agent's last word, and the folder it ran in. */
export interface AgentCliDone {
  text: string;
  cwd: string;
}

export const onAgentCliNotify = (handler: (text: string) => void) =>
  listen<string>("agentcli:notify", (e) => handler(e.payload));

/** Something an agent made through `cf`: a draft task or a proposed memory. */
export interface AgentCliCreated {
  kind: "task" | "memory";
  id: string;
  title: string;
}

export const onAgentCliCreated = (handler: (created: AgentCliCreated) => void) =>
  listen<AgentCliCreated>("agentcli:created", (e) => handler(e.payload));

export const onAgentCliAsk = (handler: (ask: AgentCliAsk) => void) =>
  listen<AgentCliAsk>("agentcli:ask", (e) => handler(e.payload));

/** A question stopped waiting — answered in some window, or timed out: its id. */
export const onAgentCliAnswered = (handler: (id: string) => void) =>
  listen<string>("agentcli:answered", (e) => handler(e.payload));

/** A chat's own window saying it has a question on screen, so the main window leaves it there. */
const ASK_CLAIMED = "agentcli:claimed";
export const claimAgentCliAsk = (id: string) => emit(ASK_CLAIMED, id);
export const onAgentCliAskClaimed = (handler: (id: string) => void) =>
  listen<string>(ASK_CLAIMED, (e) => handler(e.payload));

/** A chat's own window saying its page has just started: whatever a page before it held of that
 *  conversation's questions is forgotten, so the main window shows them again. */
const ASK_ISLAND_READY = "agentcli:island-ready";
export const announceAskIsland = (conversationId: string) => emit(ASK_ISLAND_READY, conversationId);
export const onAskIslandReady = (handler: (conversationId: string) => void) =>
  listen<string>(ASK_ISLAND_READY, (e) => handler(e.payload));

/** The folder `cf review` was run in. */
export const onAgentCliReview = (handler: (cwd: string) => void) =>
  listen<string>("agentcli:review", (e) => handler(e.payload));

export const onAgentCliOpen = (handler: (open: AgentCliOpen) => void) =>
  listen<AgentCliOpen>("agentcli:open", (e) => handler(e.payload));

export const onAgentCliDone = (handler: (done: AgentCliDone) => void) =>
  listen<AgentCliDone>("agentcli:done", (e) => handler(e.payload));
